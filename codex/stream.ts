// ⚠️ 已過時 ⚠️
//
// 原本的設計是 spawn `codex exec --json` child process，自己解析 stream-json 事件。
// 改用 truelove4044/openai-oauth 本地代理 + Vercel AI SDK 後，串流由 Vercel AI SDK 的
// streamText() 直接處理（textStream / fullStream），不需要這層。
//
// 此檔案保留只是避免破壞 import 路徑；新程式碼不應該引用此檔。

export {};
