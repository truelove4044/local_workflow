// ProductionAgent（Codex 版）
//
// 設計對照 src/agents/productionAgent/index.ts，但第一版刻意簡化：
//   - 不接 artSkills / productionSkills（原系統的 skill tools 體系）
//   - 不接 vendorConfig 取 imageModel / videoModel 訊息
//   - 不做圖像／影片真實生成，只跑文字階段（director plan / storyboard 相關）
//
// 三層結構：
//   decision  → production_agent_decision.md + 多個 sub-agent tool
//   execution → production_execution_*.md，輸出 XML 內容後由 parser 抽出寫 cf_storyboard
//   supervision → production_agent_supervision.md

import { tool } from "ai";
import { z } from "zod";
import { runAgent, type AgentLoopContext } from "./loop";
import { extractAllTags, extractTag, removeAllXmlTags } from "./parser";
import { loadSkill } from "../skills/loader";
import { db } from "../db/db";
import { log } from "../utils/logger";
import type { ChatEmit } from "./scriptAgent";

export interface ProductionAgentContext extends AgentLoopContext {
  userText: string;
  emit: ChatEmit;
}

/** 入口：跑 decision layer */
export async function runProductionAgent(ctx: ProductionAgentContext): Promise<void> {
  const { projectId, llm, modelName, userText, emit, abortSignal } = ctx;

  const system = await loadSkill("production_agent_decision.md");

  const projectData = await db()
    .table("cf_project")
    .where("id", projectId)
    .first();

  const projectInfo = [
    "## 项目信息",
    `小说名称：${projectData?.name ?? "未知"}`,
    `画风：${projectData?.artStyle ?? "无"}`,
    `视频画幅：${projectData?.videoRatio ?? "16:9"}`,
    "（本子系统第一版仅处理文字阶段，不做图像/视频生成）",
  ].join("\n");

  await db().table("cf_message").insert({
    projectId,
    role: "user",
    name: "",
    content: userText,
    createTime: Date.now(),
  });

  emit({ kind: "section-start", role: "assistant:decision", name: "执行导演" });

  let decisionFull = "";
  await runAgent({
    llm,
    modelName,
    system,
    messages: [
      { role: "assistant", content: projectInfo },
      { role: "user", content: userText },
    ],
    tools: buildProductionTools(ctx),
    abortSignal,
    onChunk: (c) => {
      decisionFull += c;
      emit({ kind: "chunk", role: "assistant:decision", name: "执行导演", content: c });
    },
  });

  emit({ kind: "section-end", role: "assistant:decision", name: "执行导演" });

  await db().table("cf_message").insert({
    projectId,
    role: "assistant:decision",
    name: "执行导演",
    content: removeAllXmlTags(decisionFull),
    createTime: Date.now(),
  });
}

function buildProductionTools(ctx: ProductionAgentContext) {
  const promptInput = z.object({
    prompt: z.string().describe("交给子Agent的任务简约描述，100字以内"),
  });

  const run_sub_agent_director_plan = tool({
    description: "运行执行subAgent来完成导演规划相关任务",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("production_execution_director_plan.md");
      const addPrompt =
        "\n你必须使用如下XML格式写入工作区：\n```\n<scriptPlan>内容</scriptPlan>\n```";
      const full = await runExecutionAgent(ctx, {
        name: "执行导演",
        role: "assistant:execution:directorPlan",
        system: base + addPrompt,
        userPrompt: prompt + addPrompt,
      });
      const content = extractTag(full, "scriptPlan");
      if (content) {
        await db().table("cf_message").insert({
          projectId: ctx.projectId,
          role: "assistant:execution:directorPlan",
          name: "执行导演",
          content,
          createTime: Date.now(),
        });
      }
      return full;
    },
  });

  const run_sub_agent_storyboard_gen = tool({
    description: "运行执行subAgent来完成分镜图生成相关任务（第一版仅输出文字描述，不实际生成图像）",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("production_execution_storyboard_gen.md");
      return runExecutionAgent(ctx, {
        name: "执行导演",
        role: "assistant:execution:storyboardGen",
        system: base,
        userPrompt: prompt,
      });
    },
  });

  const run_sub_agent_storyboard_panel = tool({
    description: "运行执行subAgent来完成分镜面板写入相关任务",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("production_execution_storyboard_panel.md");
      const addPrompt =
        "\n你必须使用如下XML格式写入工作区：\n```\n" +
        "<storyboardItem videoDesc='视频描述' prompt='提示词内容' track='分组' duration='视频推荐时间' associateAssetsIds='[该分镜所需的资产ID列表]'></storyboardItem>\n" +
        "```";
      const full = await runExecutionAgent(ctx, {
        name: "执行导演",
        role: "assistant:execution:storyboardPanel",
        system: base + addPrompt,
        userPrompt: prompt + addPrompt,
      });

      const items = extractAllTags(full, "storyboardItem");
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        await db().table("cf_storyboard").insert({
          projectId: ctx.projectId,
          scriptId: 0, // 第一版暫不關聯特定 script，後續可從 prompt 推斷
          frameIndex: i + 1,
          prompt: it.attrs.prompt ?? "",
          content: it.attrs.videoDesc ?? it.content,
        });
      }
      log.info(`productionAgent: 寫入 ${items.length} 筆 cf_storyboard`);
      return full;
    },
  });

  const run_sub_agent_storyboard_table = tool({
    description: "运行执行subAgent来完成分镜表构建相关任务",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("production_execution_storyboard_table.md");
      const addPrompt =
        "\n你必须使用如下XML格式写入工作区：\n```\n<storyboardTable>内容</storyboardTable>\n```";
      return runExecutionAgent(ctx, {
        name: "执行导演",
        role: "assistant:execution:storyboardTable",
        system: base + addPrompt,
        userPrompt: prompt + addPrompt,
      });
    },
  });

  const run_sub_agent_supervision = tool({
    description: "运行监督层subAgent执行独立任务，完成后返回结果",
    inputSchema: promptInput,
    execute: async ({ prompt }) => {
      const base = await loadSkill("production_agent_supervision.md");
      return runExecutionAgent(ctx, {
        name: "监制",
        role: "assistant:supervision",
        system: base,
        userPrompt: prompt,
      });
    },
  });

  return {
    run_sub_agent_director_plan,
    run_sub_agent_storyboard_gen,
    run_sub_agent_storyboard_panel,
    run_sub_agent_storyboard_table,
    run_sub_agent_supervision,
  };
}

async function runExecutionAgent(
  ctx: ProductionAgentContext,
  opts: { name: string; role: string; system: string; userPrompt: string },
): Promise<string> {
  ctx.emit({ kind: "section-start", role: opts.role, name: opts.name });

  const full = await runAgent({
    llm: ctx.llm,
    modelName: ctx.modelName,
    system: opts.system,
    messages: [{ role: "user", content: opts.userPrompt }],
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
