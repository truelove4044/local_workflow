// ScriptAgent（Codex 版）
//
// 設計對照 src/agents/scriptAgent/index.ts，但：
//   - 不使用 Memory / resTool / Toonflow 主 socket 層
//   - 資料表用 cf_project / cf_novel / cf_script
//   - 串流透過 caller 傳入的 emit callback 吐出（給 routes/chat.ts 轉 socket.io）
//
// 三層結構：
//   decision  → script_agent_decision.md + tools(storySkeleton/adaptation/script/supervision)
//   execution → 對應的 script_execution_*.md，輸出 XML 內容後由 parser 抽出寫 DB
//   supervision → script_agent_supervision.md

import { tool } from "ai";
import { z } from "zod";
import { runAgent, type AgentLoopContext } from "./loop";
import { extractTag, extractAllTags, removeAllXmlTags } from "./parser";
import { loadSkill } from "../skills/loader";
import { db } from "../db/db";
import { log } from "../utils/logger";

/** 串流事件；caller 用 emit 接 socket.io */
export type ChatEmit = (evt: {
  kind: "chunk" | "section-start" | "section-end";
  role: string; // "assistant:decision" | "assistant:execution:*" | "assistant:supervision"
  name: string; // 顯示名稱，如「视频策划」「编剧」「编辑」
  content?: string;
}) => void;

export interface ScriptAgentContext extends AgentLoopContext {
  /** 使用者這次輸入的文字 */
  userText: string;
  /** 串流事件吐出（routes/chat.ts 接） */
  emit: ChatEmit;
}

/** 入口：跑一次 decision layer，內部會透過 tool 呼叫執行層與監督層 */
export async function runScriptAgent(ctx: ScriptAgentContext): Promise<void> {
  const { projectId, llm, modelName, userText, emit, abortSignal } = ctx;

  const system = await loadSkill("script_agent_decision.md");

  const projectData = await db()
    .table("cf_project")
    .where("id", projectId)
    .first();

  const novelData = await db()
    .table("cf_novel")
    .where("projectId", projectId)
    .select("chapterIndex");

  const projectInfo = [
    "## 项目信息",
    `小说名称：${projectData?.name ?? "未知"}`,
    `小说类型：${projectData?.type ?? "未知"}`,
    `小说简介：${projectData?.intro ?? "无"}`,
    `目标改编影视视觉手册|画风：${projectData?.artStyle ?? "无"}`,
    `目标改编视频画幅：${projectData?.videoRatio ?? "16:9"}`,
    `章节数量：${novelData.length}章`,
  ].join("\n");

  // 先寫入使用者訊息
  await db().table("cf_message").insert({
    projectId,
    role: "user",
    name: "",
    content: userText,
    createTime: Date.now(),
  });

  emit({ kind: "section-start", role: "assistant:decision", name: "视频策划" });

  let decisionFull = "";
  await runAgent({
    llm,
    modelName,
    system,
    messages: [
      { role: "assistant", content: projectInfo },
      { role: "user", content: userText },
    ],
    tools: buildScriptTools(ctx),
    abortSignal,
    onChunk: (c) => {
      decisionFull += c;
      emit({ kind: "chunk", role: "assistant:decision", name: "视频策划", content: c });
    },
  });

  emit({ kind: "section-end", role: "assistant:decision", name: "视频策划" });

  await db().table("cf_message").insert({
    projectId,
    role: "assistant:decision",
    name: "视频策划",
    content: removeAllXmlTags(decisionFull),
    createTime: Date.now(),
  });
}

/** 組裝 decision 層可用的 tool 字典 */
function buildScriptTools(ctx: ScriptAgentContext) {
  const promptInput = z.object({
    prompt: z.string().describe("交给子Agent的任务简约描述，100字以内"),
  });

  const run_sub_agent_storySkeleton = tool({
    description: "运行执行subAgent来完成故事骨架相关任务",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("script_execution_skeleton.md");
      const formatPrompt =
        "\n你必须使用如下XML格式写入工作区：\n<storySkeleton>故事骨架内容</storySkeleton>";
      const full = await runExecutionAgent(ctx, {
        name: "编剧",
        role: "assistant:execution:storySkeleton",
        system: base + formatPrompt,
        userPrompt: prompt + formatPrompt,
      });
      const content = extractTag(full, "storySkeleton");
      if (content) {
        await db().table("cf_message").insert({
          projectId: ctx.projectId,
          role: "assistant:execution:storySkeleton",
          name: "编剧",
          content,
          createTime: Date.now(),
        });
      }
      return full;
    },
  });

  const run_sub_agent_adaptationStrategy = tool({
    description: "运行执行subAgent来完成改编策略相关任务",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("script_execution_adaptation.md");
      const formatPrompt =
        "\n你必须使用如下XML格式写入工作区：\n<adaptationStrategy>改编策略内容</adaptationStrategy>";
      const full = await runExecutionAgent(ctx, {
        name: "编剧",
        role: "assistant:execution:adaptationStrategy",
        system: base + formatPrompt,
        userPrompt: prompt + formatPrompt,
      });
      const content = extractTag(full, "adaptationStrategy");
      if (content) {
        await db().table("cf_message").insert({
          projectId: ctx.projectId,
          role: "assistant:execution:adaptationStrategy",
          name: "编剧",
          content,
          createTime: Date.now(),
        });
      }
      return full;
    },
  });

  const run_sub_agent_script = tool({
    description: "运行执行subAgent来完成剧本相关任务",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("script_execution_script.md");

      const scriptList = await db()
        .table("cf_script")
        .where("projectId", ctx.projectId)
        .select("id", "name");
      const novelData = await db()
        .table("cf_novel")
        .where("projectId", ctx.projectId)
        .select("chapterIndex");

      const scriptPrompt = [
        "## 可用剧本(ID:名称)",
        scriptList.map((s) => `${s.id}:${(s.name || "").replace(/[,:]/g, "")}`).join(","),
        "",
      ].join("\n");

      const formatPrompt =
        '\n你必须使用如下XML格式写入工作区：\n' +
        'XML不得添加任何额外标签<scriptItem name="剧本名称">剧本内容</scriptItem>' +
        '<scriptItem name="剧本名称">剧本内容</scriptItem>' +
        '<scriptItem name="剧本名称">剧本内容</scriptItem>';

      const full = await runExecutionAgent(ctx, {
        name: "编剧",
        role: "assistant:execution:script",
        system: base + formatPrompt,
        extraAssistant: scriptPrompt + `章节数量：${novelData.length}章`,
        userPrompt: prompt + formatPrompt,
      });

      // 抽出所有 scriptItem 寫入 cf_script
      const items = extractAllTags(full, "scriptItem");
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const name = it.attrs.name ?? `剧本${i + 1}`;
        await db().table("cf_script").insert({
          projectId: ctx.projectId,
          episodeIndex: i + 1,
          name,
          content: it.content,
          createTime: Date.now(),
        });
      }
      log.info(`scriptAgent: 寫入 ${items.length} 筆 cf_script`);
      return full;
    },
  });

  const run_supervision_agent = tool({
    description: "运行监督层subAgent执行独立任务，完成后返回结果",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("script_agent_supervision.md");
      return runExecutionAgent(ctx, {
        name: "编辑",
        role: "assistant:supervision",
        system: base,
        userPrompt: prompt,
      });
    },
  });

  return {
    run_sub_agent_storySkeleton,
    run_sub_agent_adaptationStrategy,
    run_sub_agent_script,
    run_supervision_agent,
  };
}

/** 共用執行層/監督層 runAgent 包裝：串流 + 寫 cf_message */
async function runExecutionAgent(
  ctx: ScriptAgentContext,
  opts: {
    name: string;
    role: string;
    system: string;
    userPrompt: string;
    extraAssistant?: string;
  },
): Promise<string> {
  ctx.emit({ kind: "section-start", role: opts.role, name: opts.name });

  const messages: Array<{ role: "user" | "assistant" | "system"; content: string }> = [];
  if (opts.extraAssistant) {
    messages.push({ role: "assistant", content: opts.extraAssistant });
  }
  messages.push({ role: "user", content: opts.userPrompt });

  const full = await runAgent({
    llm: ctx.llm,
    modelName: ctx.modelName,
    system: opts.system,
    messages,
    abortSignal: ctx.abortSignal,
    onChunk: (c) =>
      ctx.emit({ kind: "chunk", role: opts.role, name: opts.name, content: c }),
  });

  ctx.emit({ kind: "section-end", role: opts.role, name: opts.name });

  if (full.trim()) {
    await db().table("cf_message").insert({
      projectId: ctx.projectId,
      role: opts.role,
      name: opts.name,
      content: removeAllXmlTags(full),
      createTime: Date.now(),
    });
  }
  return full;
}
