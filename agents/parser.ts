// 從執行層 LLM 輸出抽取 XML 標籤
//
// 改用 openai-oauth + Vercel AI SDK 後可以用真 tool calling，
// 所以不再需要 parseAction（<action name="...">payload</action>）。
//
// 但執行層的內容輸出標籤仍然要解析，因為 Toonflow 既有 prompt 約定執行層用 XML 包內容：
//   - <storySkeleton>...</storySkeleton>
//   - <adaptationStrategy>...</adaptationStrategy>
//   - <scriptItem name="第1集">...</scriptItem><scriptItem name="第2集">...</scriptItem>
//   - 對應來源：src/agents/scriptAgent/index.ts:149,168,194
//
// removeAllXmlTags 三條 regex 直接對齊 src/agents/scriptAgent/index.ts:233-238。

/** 找第一個 <tag>content</tag>，回傳 trim 後的 content；無匹配則 null */
export function extractTag(text: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}(?:\\s+[^>]*)?>([\\s\\S]*?)</${tagName}>`);
  const m = text.match(re);
  return m ? m[1].trim() : null;
}

/** 找所有 <tag attr="v">content</tag>，回傳 { attrs, content } 陣列 */
export function extractAllTags(
  text: string,
  tagName: string,
): Array<{ attrs: Record<string, string>; content: string }> {
  const re = new RegExp(`<${tagName}((?:\\s+[^>]*)?)>([\\s\\S]*?)</${tagName}>`, "g");
  const out: Array<{ attrs: Record<string, string>; content: string }> = [];
  for (const m of text.matchAll(re)) {
    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z_][\w-]*)\s*=\s*"([^"]*)"/g;
    for (const am of (m[1] ?? "").matchAll(attrRe)) attrs[am[1]] = am[2];
    out.push({ attrs, content: m[2].trim() });
  }
  return out;
}

/** 移除所有 XML 標籤；邏輯對齊 src/agents/scriptAgent/index.ts:233-238 */
export function removeAllXmlTags(text: string): string {
  text = text.replace(/<([a-zA-Z][\w-]*)(\s+[^>]*)?>([\s\S]*?)<\/\1>/g, "");
  text = text.replace(/<([a-zA-Z][\w-]*)(\s+[^>]*)?\/>/g, "");
  text = text.replace(/<\/?[a-zA-Z][\w-]*(\s+[^>]*)?>/g, "");
  return text.trim();
}
