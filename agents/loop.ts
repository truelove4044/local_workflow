// 通用 Agent 迴圈（使用 Vercel AI SDK + 真 tool calling）
//
// 設計參考 src/agents/scriptAgent/index.ts:62-77：
//   - 決策層用 streamText({ system, messages, tools })
//   - tools 內含 run_sub_agent_* / run_supervision_agent 等 tool，由 AI SDK 內部負責呼叫
//   - 執行層輸出夾 <storySkeleton> / <scriptItem> XML，由 parser 抽取後存進 cf_* 表
//
// 與 Toonflow 主系統的差異：
//   1. provider 換成 createLlmClient()（指向 openai-oauth 本地代理）
//   2. tools 改用本子系統自己的 cf_ 表寫入函數，不依賴 Toonflow 的 u.db / resTool
//   3. memory 子系統第一版簡化：只在記憶體保留 history，不接 ONNX 嵌入記憶
//
// 第一版刻意只做單輪 streamText，不自己寫 multi-step agent while loop——
// Toonflow 主系統本身也是單次 stream()，對齊即可。

import { streamText, type ModelMessage } from "ai";
import { LlmError } from "../codex/types";
import type { LlmClient } from "../codex/types";

export interface RunAgentOptions {
  llm: LlmClient;
  modelName: string; // 例如 "gpt-5.4-mini"，由 listModels() 取得後決定
  system: string;
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  /** ai sdk Tool 字典；型別放寬避免在介面層引入重型依賴，執行時由 streamText 驗證 */
  tools?: Record<string, unknown>;
  abortSignal?: AbortSignal;
  /** 每個文字片段到達時觸發，用於 socket.io 串流給前端 */
  onChunk?: (chunk: string) => void;
  /** 串流結束時觸發，拿到完整文字（給 parser + DB 寫入） */
  onFinish?: (fullText: string) => void | Promise<void>;
}

/**
 * 高層 Agent 上下文基底介面；scriptAgent / productionAgent 各自 extends 此介面
 * 加入串流 emit callback 等自己的欄位。
 */
export interface AgentLoopContext {
  projectId: number;
  llm: LlmClient;
  modelName: string;
  abortSignal?: AbortSignal;
}

/** 呼叫一次 LLM，回傳完整文字。錯誤統一包成 LlmError。 */
export async function runAgent(opts: RunAgentOptions): Promise<string> {
  const {
    llm,
    modelName,
    system,
    messages,
    tools,
    abortSignal,
    onChunk,
    onFinish,
  } = opts;

  let textStream: AsyncIterable<string>;
  try {
    const result = streamText({
      model: llm.model(modelName),
      system,
      messages: messages as ModelMessage[],
      tools: tools as Parameters<typeof streamText>[0]["tools"],
      abortSignal,
    });
    textStream = result.textStream;
  } catch (err) {
    throw mapLlmError(err);
  }

  let full = "";
  try {
    for await (const chunk of textStream) {
      full += chunk;
      onChunk?.(chunk);
    }
  } catch (err) {
    throw mapLlmError(err);
  }

  await onFinish?.(full);
  return full;
}

/** 把底層錯誤映射到 LlmErrorKind，保持與 codex/client.ts 一致的分類 */
function mapLlmError(err: unknown): Error {
  if (err instanceof LlmError) return err;
  const name = (err as Error)?.name;
  if (name === "AbortError") {
    return new LlmError("aborted", "使用者已取消", err);
  }
  const msg = (err as Error)?.message ?? String(err);
  if (/\b429\b|rate[_-]?limit/i.test(msg)) {
    return new LlmError("rate_limited", msg, err);
  }
  if (/ECONNREFUSED|fetch failed|ENOTFOUND/i.test(msg)) {
    return new LlmError("proxy_not_running", `代理連線失敗：${msg}`, err);
  }
  return new LlmError("unknown", msg, err);
}
