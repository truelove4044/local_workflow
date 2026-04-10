// LLM 客戶端層的型別定義
//
// 因為使用 truelove4044/openai-oauth 本地代理 + Vercel AI SDK，這裡的介面薄薄一層即可：
// 主要負責把「baseURL + model name」抽象成可被 agents/loop.ts 使用的 client。

import type { LanguageModel } from "ai";

/** OAuth 代理連線設定 */
export interface OAuthProxyConfig {
  /** 預設 http://127.0.0.1:10531/v1 */
  baseURL: string;
  /** OAuth 代理不需要 API key，但 OpenAI SDK 介面要求提供，這裡放固定值 */
  apiKey: string;
}

/** LLM 錯誤分類 */
export type LlmErrorKind =
  | "proxy_not_running"   // openai-oauth 代理沒在跑
  | "not_logged_in"       // ~/.codex/auth.json 不存在或已失效
  | "rate_limited"        // ChatGPT 訂閱限額（HTTP 429）
  | "model_not_supported" // 該模型不在 codex 後端可用清單
  | "aborted"             // 使用者主動取消
  | "unknown";

export class LlmError extends Error {
  constructor(
    public kind: LlmErrorKind,
    message: string,
    public cause?: unknown,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

/** LlmClient：agents/loop.ts 只依賴此介面，方便測試 mock */
export interface LlmClient {
  /** 取得 Vercel AI SDK 的 LanguageModel 實例（餵給 streamText / generateText） */
  model(name: string): LanguageModel;
  /** 列出代理回報的可用模型 */
  listModels(): Promise<string[]>;
}
