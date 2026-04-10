// Socket.IO 命名空間 /cf-chat
//
// 客戶端事件：
//   "chat:start" { projectId, agent: "script"|"production", text, modelName? }
//   "chat:abort" { conversationId }
//
// 伺服器事件：
//   "chat:section-start" { conversationId, role, name }
//   "chat:chunk"         { conversationId, role, name, content }
//   "chat:section-end"   { conversationId, role, name }
//   "chat:complete"      { conversationId }
//   "chat:error"         { conversationId, kind, message }

import type { Server, Socket } from "socket.io";
import { runScriptAgent, type ChatEmit } from "../agents/scriptAgent";
import { runProductionAgent } from "../agents/productionAgent";
import { createLlmClient } from "../codex/client";
import { LlmError } from "../codex/types";
import { log } from "../utils/logger";

interface StartPayload {
  projectId: number;
  agent: "script" | "production";
  text: string;
  modelName?: string;
}

interface AbortPayload {
  conversationId: string;
}

/** 取得一個可用模型名稱；若 client 沒指定就挑預設優先順序 */
async function pickModel(preferred?: string): Promise<string> {
  const llm = createLlmClient();
  if (preferred) return preferred;
  const models = await llm.listModels();
  if (models.length === 0) {
    throw new LlmError("unknown", "openai-oauth 代理未回報任何可用模型");
  }
  const isCodexVariant = (m: string) => /codex/i.test(m);
  return (
    models.find((m) => m === "gpt-5.4-mini") ??
    models.find((m) => m === "gpt-5.4") ??
    models.find((m) => m.toLowerCase().startsWith("gpt-5") && !isCodexVariant(m)) ??
    models.find((m) => m.toLowerCase().startsWith("gpt-5")) ??
    models[0]
  );
}

export function registerChatNamespace(io: Server): void {
  const nsp = io.of("/cf-chat");
  nsp.on("connection", (socket: Socket) => {
    log.info("[cf-chat] client connected:", socket.id);

    /** 以 conversationId 儲存 AbortController，支援 chat:abort */
    const controllers = new Map<string, AbortController>();

    socket.on("chat:start", async (payload: StartPayload) => {
      const conversationId = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const controller = new AbortController();
      controllers.set(conversationId, controller);

      const emit: ChatEmit = (evt) => {
        if (evt.kind === "section-start") {
          socket.emit("chat:section-start", {
            conversationId,
            role: evt.role,
            name: evt.name,
          });
        } else if (evt.kind === "section-end") {
          socket.emit("chat:section-end", {
            conversationId,
            role: evt.role,
            name: evt.name,
          });
        } else {
          socket.emit("chat:chunk", {
            conversationId,
            role: evt.role,
            name: evt.name,
            content: evt.content ?? "",
          });
        }
      };

      try {
        const llm = createLlmClient();
        const modelName = await pickModel(payload.modelName);
        log.info(`[cf-chat] start ${payload.agent} agent, model=${modelName}, conv=${conversationId}`);

        if (payload.agent === "script") {
          await runScriptAgent({
            projectId: payload.projectId,
            llm,
            modelName,
            userText: payload.text,
            abortSignal: controller.signal,
            emit,
          });
        } else if (payload.agent === "production") {
          await runProductionAgent({
            projectId: payload.projectId,
            llm,
            modelName,
            userText: payload.text,
            abortSignal: controller.signal,
            emit,
          });
        } else {
          throw new Error(`未知 agent：${payload.agent}`);
        }

        socket.emit("chat:complete", { conversationId });
      } catch (err) {
        const kind = err instanceof LlmError ? err.kind : "unknown";
        const message = (err as Error)?.message ?? String(err);
        log.error(`[cf-chat] error in conv=${conversationId}:`, message);
        socket.emit("chat:error", { conversationId, kind, message });
      } finally {
        controllers.delete(conversationId);
      }
    });

    socket.on("chat:abort", (payload: AbortPayload) => {
      const ctrl = controllers.get(payload.conversationId);
      if (ctrl) {
        ctrl.abort();
        controllers.delete(payload.conversationId);
        log.info(`[cf-chat] aborted conv=${payload.conversationId}`);
      }
    });

    socket.on("disconnect", () => {
      // 斷線時把所有 in-flight 的 agent 取消掉
      for (const [id, ctrl] of controllers) {
        ctrl.abort();
        log.info(`[cf-chat] disconnect → abort conv=${id}`);
      }
      controllers.clear();
    });
  });
}
