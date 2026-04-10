# Local Workflow ── 訂閱制 ChatGPT 小說轉影片管線

> ⚠️ **TOS 警語**：本子系統依賴 ChatGPT 訂閱（Plus / Pro / Business）的 Codex OAuth token。
> ChatGPT 訂閱僅供**個人使用**，**不得**將本子系統作為對外 SaaS 後端代呼模型，否則違反 OpenAI 使用條款。

## 架構

```
Toonflow 主系統 (port 10588)        ← 不變
                                      
local_workflow 子系統 (port 10589)  ← 本資料夾
        ↓ HTTP
openai-oauth proxy (port 10531)     ← npx openai-oauth
        ↓ 用 ~/.codex/auth.json 的 OAuth token
chatgpt.com/backend-api/codex/responses
```

關鍵發現：**不需要 spawn `codex exec` child process**。
[`truelove4044/openai-oauth`](https://github.com/truelove4044/openai-oauth) 提供一個本地 OpenAI 相容代理，
重用 Codex CLI 的 OAuth token，暴露 `/v1/chat/completions`、`/v1/responses`、`/v1/models`，
**支援 streaming、tool calling、reasoning**。

這意味著我們可以**直接用 Vercel AI SDK**（Toonflow 已內建 `@ai-sdk/openai-compatible`），
agent loop 幾乎可以照抄 Toonflow 主系統的 `src/agents/scriptAgent/index.ts` 設計，
不需要做 XML action 路由的權宜之計。

## 與主系統的關係

本資料夾是 Toonflow 內的**獨立子系統**，與 `src/agents/`、`src/utils/ai.ts`、`src/lib/initDB.ts` 等既有程式碼**完全不共用**。
- 獨立 Express server（預設 port 10589）
- 獨立 SQLite (`data/codex-flow.db`)
- 獨立 oss 目錄 (`data/codex-flow-oss/`)
- 不掛 JWT 中介層
- 唯一的重用：**直接讀取 `data/skills/*.md`** 作為 agent prompt（不複製、不修改）

## 啟動

### 1. 安裝並登入 Codex CLI（一次性）

```bash
# 安裝（任選其一）
npm i -g @openai/codex

# 走 ChatGPT OAuth（瀏覽器登入）— token 存到 ~/.codex/auth.json
codex login
```

### 2. 啟動 OAuth 代理（每次使用前）

可由子系統 `server.ts` 自動 spawn，也可手動啟動：

```bash
npx openai-oauth
# → OpenAI-compatible endpoint ready at http://127.0.0.1:10531/v1
```

### 3. 啟動子系統

```bash
yarn dev:codex   # 對應 package.json 內的 "tsx local_workflow/server.ts"
```

預設監聽 `http://localhost:10589`。

## 元件對應

| 層 | 檔案 | 職責 |
|---|---|---|
| **OAuth 代理管理** | `codex/auth.ts` | 確認 `~/.codex/auth.json` 存在；自動 spawn / 連線 `openai-oauth` 代理 |
| **LLM 客戶端** | `codex/client.ts` | 用 `createOpenAICompatible` 指向 `http://127.0.0.1:10531/v1`，包成 `LlmClient` |
| **Agent 迴圈** | `agents/loop.ts` | Vercel AI SDK `streamText` + tool calling，照抄 Toonflow ScriptAgent 設計 |
| **解析器** | `agents/parser.ts` | 從執行層輸出抽 `<storySkeleton>` / `<scriptItem>` 等 XML（與 Toonflow 同約定） |
| **Skill 載入** | `skills/loader.ts` | 直接讀 `data/skills/*.md`，**不注入任何修改** |
| **資料庫** | `db/schema.ts` | `cf_` 前綴表，獨立 SQLite |
| **HTTP** | `routes/*.ts` | `/api/cf/*` 端點 |
| **WebSocket** | `routes/chat.ts` | agent 對話串流 |
| **重試** | `utils/rateLimit.ts` | HTTP 429 / 訂閱限額退避 |

詳細設計見 plan: `C:\Users\Nick\.claude\plans\quiet-foraging-marble.md`
