// OAuth 代理管理：確認 ~/.codex/auth.json 存在 + 啟動或連線 openai-oauth 代理
//
// 兩種模式：
//   A. 自動 spawn（預設）：子系統啟動時 spawn `npx -y openai-oauth` 在背景，子系統關閉時 kill
//   B. 外部模式（CODEX_FLOW_PROXY_EXTERNAL=1）：使用者已自行啟動，子系統只 ping 確認可達

import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { LlmError } from "./types";
import { log } from "../utils/logger";

const DEFAULT_BASE_URL = "http://127.0.0.1:10531/v1";
const PROXY_READY_TIMEOUT_MS = 30_000;

let _proxyHandle: ChildProcess | null = null;
let _ownsProxy = false;

/** 取得 Codex OAuth 憑證檔案路徑（跨平台） */
export function getCodexAuthPath(): string {
  return path.join(os.homedir(), ".codex", "auth.json");
}

/** 確認使用者已執行過 `codex login` */
export async function ensureCodexLoggedIn(): Promise<void> {
  const authPath = getCodexAuthPath();
  if (!fs.existsSync(authPath)) {
    throw new LlmError(
      "not_logged_in",
      `找不到 Codex OAuth 憑證：${authPath}\n` +
        `請先安裝並登入 Codex CLI：\n` +
        `  npm i -g @openai/codex\n` +
        `  codex login`,
    );
  }
  const stat = fs.statSync(authPath);
  if (stat.size === 0) {
    throw new LlmError(
      "not_logged_in",
      `Codex OAuth 憑證為空：${authPath}\n請重新執行 \`codex login\``,
    );
  }
  log.info("Codex OAuth 憑證確認:", authPath);
}

/** ping 代理 /models 端點，成功回 true */
async function pingProxy(baseURL: string, timeoutMs = 2000): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseURL}/models`, { signal: ctrl.signal });
      return res.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/** 確認代理運行中；不通則視模式自動 spawn 或拋錯 */
export async function ensureProxyRunning(baseURL: string = DEFAULT_BASE_URL): Promise<void> {
  if (await pingProxy(baseURL)) {
    log.info("openai-oauth 代理已在運行:", baseURL);
    return;
  }
  if (process.env.CODEX_FLOW_PROXY_EXTERNAL === "1") {
    throw new LlmError(
      "proxy_not_running",
      `openai-oauth 代理未啟動於 ${baseURL}\n` +
        `已設定 CODEX_FLOW_PROXY_EXTERNAL=1，請手動執行 \`npx openai-oauth\``,
    );
  }
  await spawnProxy(baseURL);
}

/** 自動啟動 npx openai-oauth；等 stdout 出現 ready 或主動 ping 成功為止 */
async function spawnProxy(baseURL: string): Promise<void> {
  log.info("正在自動啟動 openai-oauth 代理...");

  const isWin = process.platform === "win32";
  const proc = spawn("npx", ["-y", "openai-oauth"], {
    stdio: ["ignore", "pipe", "pipe"],
    shell: isWin, // Windows 上 npx 是 .cmd，需要 shell 解析
    windowsHide: true,
  });

  _proxyHandle = proc;
  _ownsProxy = true;

  proc.on("error", (err) => {
    log.error("openai-oauth 代理啟動錯誤:", err);
  });
  proc.on("exit", (code, signal) => {
    log.warn(`openai-oauth 代理已退出（exit=${code}, signal=${signal}）`);
    if (_proxyHandle === proc) _proxyHandle = null;
  });

  return await new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    proc.stdout?.on("data", (buf: Buffer) => {
      const s = buf.toString();
      log.debug("[proxy stdout]", s.trimEnd());
      if (/ready|listening/i.test(s)) {
        settle(() => {
          log.info("openai-oauth 代理已就緒:", baseURL);
          resolve();
        });
      }
    });
    proc.stderr?.on("data", (buf: Buffer) => {
      log.debug("[proxy stderr]", buf.toString().trimEnd());
    });

    proc.once("exit", (code) => {
      settle(() => {
        reject(
          new LlmError(
            "proxy_not_running",
            `openai-oauth 代理在啟動階段意外退出（exit=${code}）\n` +
              `請手動執行 \`npx openai-oauth\` 排查；若機器尚未安裝，npx 會在第一次執行時自動下載`,
          ),
        );
      });
    });

    setTimeout(async () => {
      if (settled) return;
      // 退路：可能沒輸出明確的 "ready"，但 port 已經通了
      if (await pingProxy(baseURL)) {
        settle(() => {
          log.info("openai-oauth 代理已就緒（透過 ping 確認）:", baseURL);
          resolve();
        });
      } else {
        settle(() => {
          reject(
            new LlmError(
              "proxy_not_running",
              `openai-oauth 代理啟動逾時（${PROXY_READY_TIMEOUT_MS / 1000} 秒）\n` +
                `請確認 \`npx openai-oauth\` 可手動執行`,
            ),
          );
        });
      }
    }, PROXY_READY_TIMEOUT_MS);
  });
}

/** 取得目前自動 spawn 的代理 process（外部模式回 null） */
export function getProxyHandle(): ChildProcess | null {
  return _proxyHandle;
}

/** 子系統 shutdown 時呼叫，清理自管的代理
 *
 * Windows 注意事項：spawn 出來的 npx 是 cmd wrapper，SIGTERM 只殺 wrapper，
 * 真正的 openai-oauth node process 仍會 listen port。必須用 taskkill /F /T 殺整個 tree。
 */
export async function shutdownProxy(): Promise<void> {
  if (!_proxyHandle || !_ownsProxy) return;
  log.info("正在關閉自管的 openai-oauth 代理...");
  const pid = _proxyHandle.pid;
  try {
    if (process.platform === "win32" && pid != null) {
      // 用 taskkill 殺整個 process tree（/T = tree、/F = force）
      const { spawnSync } = await import("node:child_process");
      const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
      });
      if (result.status !== 0) {
        log.warn(`taskkill 結束碼 ${result.status}：${result.stderr?.toString().trim() ?? ""}`);
      }
    } else {
      _proxyHandle.kill("SIGTERM");
    }
  } catch (err) {
    log.warn("關閉代理時發生錯誤:", err);
  }
  _proxyHandle = null;
  _ownsProxy = false;
}
