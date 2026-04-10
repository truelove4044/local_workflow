// 端對端驗證腳本
//
// 用法：
//   tsx local_workflow/scripts/try-llm.ts
//
// 流程：
//   1. 確認 ~/.codex/auth.json 存在
//   2. 確認（或自動啟動）openai-oauth 代理
//   3. 透過 LlmClient 列出可用模型
//   4. 用第一個合理的模型呼叫一次 generateText，輸出回應與用量

import { generateText } from "ai";
import { ensureCodexLoggedIn, ensureProxyRunning, shutdownProxy } from "../codex/auth";
import { createLlmClient } from "../codex/client";
import { LlmError } from "../codex/types";
import { log } from "../utils/logger";

async function main(): Promise<void> {
  log.info("步驟 1/4：檢查 Codex OAuth 憑證...");
  await ensureCodexLoggedIn();

  log.info("步驟 2/4：確認 openai-oauth 代理運行中...");
  await ensureProxyRunning();

  log.info("步驟 3/4：建立 LlmClient 並列出可用模型...");
  const llm = createLlmClient();
  const models = await llm.listModels();
  log.info("可用模型清單:", models);

  if (models.length === 0) {
    throw new Error("代理未回傳任何模型，請確認 OAuth 憑證有效");
  }

  // 優先順序（已實測代理回傳的 12 個型號）：
  //   1. gpt-5.4-mini       省 quota 又夠用，故事/腳本生成最佳預設
  //   2. gpt-5.4            主力大模型
  //   3. 任何非 codex 變體 (codex 變體偏向程式碼編輯，文本品質次之)
  //   4. 任何 gpt-5
  const isCodexVariant = (m: string) => /codex/i.test(m);
  const preferred =
    models.find((m) => m === "gpt-5.4-mini") ??
    models.find((m) => m === "gpt-5.4") ??
    models.find((m) => m.toLowerCase().startsWith("gpt-5") && !isCodexVariant(m)) ??
    models.find((m) => m.toLowerCase().startsWith("gpt-5")) ??
    models[0];

  log.info(`步驟 4/4：使用模型「${preferred}」進行 generateText 測試...`);

  const { text, usage } = await generateText({
    model: llm.model(preferred),
    prompt: "請用一句繁體中文介紹你自己，並說明你目前是透過哪個服務端在回應這句話。",
  });

  console.log("\n========== 模型回覆 ==========");
  console.log(text);
  console.log("========== 用量統計 ==========");
  console.log(usage);
  console.log("==============================\n");

  log.info("✅ 端對端驗證成功");
}

main()
  .catch((err: unknown) => {
    if (err instanceof LlmError) {
      log.error(`❌ 驗證失敗（${err.kind}）:`);
      log.error(err.message);
      if (err.cause) log.error("原因:", err.cause);
    } else {
      log.error("❌ 驗證失敗:", err);
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    await shutdownProxy();
  });
