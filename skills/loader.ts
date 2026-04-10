// Skill 提示詞載入器
//
// 直接從 Toonflow 主系統的 data/skills/ 目錄讀取 .md，不複製檔案、不修改內容。
//
// 使用 openai-oauth 本地代理 + Vercel AI SDK 後，真正的 tool calling 可用，
// 所以 prompt 完全照原樣讀，不再注入任何 ROUTER_INSTRUCTIONS。
//
// 不 cache：每次直接讀檔，方便邊改 prompt 邊驗證。

import * as fs from "node:fs/promises";
import * as path from "node:path";

/** 解析 data/skills 絕對路徑（非 Electron 模式；子系統只在 dev/CLI 跑） */
export function getSkillsDir(): string {
  return path.join(process.cwd(), "data", "skills");
}

/** 讀取單一 skill markdown；不 cache、不修改內容 */
export async function loadSkill(name: string): Promise<string> {
  const dir = getSkillsDir();
  const file = path.join(dir, name);
  try {
    return await fs.readFile(file, "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      throw new Error(
        `找不到 skill 檔案：${file}\n` +
          `請確認 Toonflow 主系統的 data/skills/ 目錄下有此檔案。`,
      );
    }
    throw err;
  }
}
