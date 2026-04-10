// 獨立 Express + Socket.IO server
//
// 啟動順序：
//   1. ensureCodexLoggedIn()   確認 ~/.codex/auth.json 存在
//   2. ensureProxyRunning()    檢查 / 自動 spawn npx openai-oauth (port 10531)
//   3. ensureDb()              migrate cf_* 表
//   4. 組 Express + Socket.IO → listen 10589
//   5. SIGINT → shutdownProxy() + server.close() + closeDb()
//
// 預設 port 10589；可由 CODEX_FLOW_PORT 覆寫。
// 不掛 JWT 中介層（與 Toonflow 主系統不同）。

import express from "express";
import http from "node:http";
import path from "node:path";
import { Server as IOServer } from "socket.io";

import { ensureCodexLoggedIn, ensureProxyRunning, shutdownProxy } from "./codex/auth";
import { ensureDb, closeDb } from "./db/db";
import projectRoutes from "./routes/project";
import scriptRoutes from "./routes/script";
import productionRoutes from "./routes/production";
import { registerChatNamespace } from "./routes/chat";
import { log } from "./utils/logger";

let _httpServer: http.Server | null = null;
let _shuttingDown = false;

export async function startCodexFlow(
  port: number = Number(process.env.CODEX_FLOW_PORT) || 10589,
): Promise<number> {
  log.info("=== codex-flow 子系統啟動 ===");

  log.info("[1/4] 檢查 Codex OAuth 憑證...");
  await ensureCodexLoggedIn();

  log.info("[2/4] 確認 openai-oauth 代理運行中...");
  await ensureProxyRunning();

  log.info("[3/4] 初始化 codex-flow SQLite...");
  await ensureDb();

  log.info("[4/4] 組裝 Express + Socket.IO...");
  const app = express();
  app.use(express.json({ limit: "100mb" }));

  // 測試面板靜態檔案
  app.use(express.static(path.resolve(__dirname, "public")));

  app.get("/api/cf/health", (_req, res) => {
    res.json({ ok: true, service: "codex-flow", port });
  });

  app.use("/api/cf/project", projectRoutes);
  app.use("/api/cf/script", scriptRoutes);
  app.use("/api/cf/production", productionRoutes);

  const server = http.createServer(app);
  const io = new IOServer(server, { cors: { origin: "*" } });
  registerChatNamespace(io);

  _httpServer = server;

  await new Promise<void>((resolve) => server.listen(port, resolve));
  log.info(`✅ codex-flow 子系統正在監聽 http://localhost:${port}`);

  installShutdownHandlers();
  return port;
}

export async function stopCodexFlow(): Promise<void> {
  if (_shuttingDown) return;
  _shuttingDown = true;

  log.info("正在停止 codex-flow 子系統...");
  if (_httpServer) {
    await new Promise<void>((resolve, reject) => {
      _httpServer!.close((err) => (err ? reject(err) : resolve()));
    });
    _httpServer = null;
  }
  await closeDb();
  await shutdownProxy();
  log.info("codex-flow 子系統已停止");
}

function installShutdownHandlers(): void {
  const onSignal = async (signal: string) => {
    log.info(`收到 ${signal}，開始優雅關閉...`);
    try {
      await stopCodexFlow();
    } catch (err) {
      log.error("關閉時發生錯誤:", err);
    } finally {
      process.exit(0);
    }
  };
  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));
}

if (require.main === module) {
  startCodexFlow().catch((err) => {
    log.error("[codex-flow] 啟動失敗:", err);
    process.exit(1);
  });
}
