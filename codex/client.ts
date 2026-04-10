// LLM 客戶端：用 @ai-sdk/openai-compatible 指向 openai-oauth 本地代理
//
// 為什麼這樣設計：
//   - truelove4044/openai-oauth 在 http://127.0.0.1:10531/v1 暴露 OpenAI 相容端點
//   - 重用 ~/.codex/auth.json 的 OAuth token（無需 API key）
//   - 支援 streaming + tool calling + reasoning，所以 Vercel AI SDK 直接吃

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { LlmError } from "./types";
import type { LlmClient, OAuthProxyConfig } from "./types";

const DEFAULT_BASE_URL = "http://127.0.0.1:10531/v1";

/** 建立 LlmClient；config 可省略，預設讀環境變數或固定值 */
export function createLlmClient(config?: Partial<OAuthProxyConfig>): LlmClient {
  const cfg: OAuthProxyConfig = {
    baseURL: config?.baseURL ?? process.env.OPENAI_OAUTH_BASE_URL ?? DEFAULT_BASE_URL,
    apiKey: config?.apiKey ?? "oauth", // 代理本身不檢查 key，但 OpenAI SDK 介面要求要有
  };

  const provider = createOpenAICompatible({
    name: "codex-oauth",
    baseURL: cfg.baseURL,
    apiKey: cfg.apiKey,
  });

  return {
    model: (name: string) => provider(name),

    async listModels(): Promise<string[]> {
      try {
        const res = await fetch(`${cfg.baseURL}/models`, {
          headers: { Authorization: `Bearer ${cfg.apiKey}` },
        });
        if (!res.ok) {
          if (res.status === 429) {
            throw new LlmError("rate_limited", "ChatGPT 訂閱限額（HTTP 429），請稍後再試");
          }
          if (res.status === 401 || res.status === 403) {
            throw new LlmError(
              "not_logged_in",
              `代理回傳 HTTP ${res.status}：OAuth 憑證可能已失效，請重新執行 \`codex login\``,
            );
          }
          throw new LlmError("unknown", `無法取得模型清單：HTTP ${res.status}`);
        }
        const json = (await res.json()) as { data?: Array<{ id: string }> };
        return (json.data ?? []).map((m) => m.id);
      } catch (err) {
        if (err instanceof LlmError) throw err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ECONNREFUSED" || code === "ENOTFOUND") {
          throw new LlmError(
            "proxy_not_running",
            `無法連線 openai-oauth 代理：${cfg.baseURL}\n請確認代理正在運行（可手動執行 \`npx openai-oauth\`）`,
            err,
          );
        }
        throw new LlmError("unknown", `查詢模型清單失敗：${(err as Error).message}`, err);
      }
    },
  };
}
