// HTTP 層級的訂閱限額退避
//
// 因為改用 openai-oauth 本地代理（HTTP），rate limit 體現為 429 回應或代理回傳的特定錯誤訊息。
// 退避策略：base * factor^attempt + 隨機 jitter，超過 maxRetries 直接 rethrow。

import { LlmError } from "../codex/types";
import { log } from "./logger";

export interface RetryOptions {
  maxRetries?: number;     // 預設 3
  baseBackoffMs?: number;  // 預設 5000
  factor?: number;         // 預設 2
}

export interface Retry {
  run<T>(fn: () => Promise<T>, isRetryable?: (err: unknown) => boolean): Promise<T>;
}

/** 預設的可重試判斷：LlmError(rate_limited) 或 HTTP 5xx */
function defaultIsRetryable(err: unknown): boolean {
  if (err instanceof LlmError) {
    return err.kind === "rate_limited";
  }
  // 辨識帶有 status 屬性的 HTTP 錯誤（fetch / axios 等）
  const status = (err as Record<string, unknown>)?.status;
  if (typeof status === "number") {
    return status === 429 || (status >= 500 && status < 600);
  }
  // 辨識錯誤訊息中包含 429 / 5xx 的情況
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes("429") || msg.includes("too many requests");
}

/** 計算退避時間（毫秒），含隨機 jitter（±25%） */
function backoffMs(base: number, factor: number, attempt: number): number {
  const delay = base * Math.pow(factor, attempt);
  const jitter = delay * 0.25 * (Math.random() * 2 - 1); // -25% ~ +25%
  return Math.max(0, delay + jitter);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createRetry(opts: RetryOptions = {}): Retry {
  const maxRetries = opts.maxRetries ?? 3;
  const baseBackoffMs = opts.baseBackoffMs ?? 5000;
  const factor = opts.factor ?? 2;

  return {
    async run<T>(fn: () => Promise<T>, isRetryable?: (err: unknown) => boolean): Promise<T> {
      const check = isRetryable ?? defaultIsRetryable;

      for (let attempt = 0; ; attempt++) {
        try {
          return await fn();
        } catch (err) {
          if (attempt >= maxRetries || !check(err)) {
            throw err;
          }
          const waitMs = backoffMs(baseBackoffMs, factor, attempt);
          log.warn(
            `[retry] 第 ${attempt + 1}/${maxRetries} 次重試，等待 ${Math.round(waitMs)}ms...`,
            err instanceof Error ? err.message : err,
          );
          await sleep(waitMs);
        }
      }
    },
  };
}
