// 獨立 knex instance（完全與 src/utils/db.ts 分離）
//
// DB 檔固定位於 process.cwd()/data/codex-flow.db。
// 子系統只在 dev/CLI 跑，不處理 Electron userData 路徑。

import knex, { type Knex } from "knex";
import * as fs from "node:fs";
import * as path from "node:path";
import { applySchema } from "./schema";
import { log } from "../utils/logger";

let _db: Knex | null = null;

/** 子系統 DB 檔絕對路徑 */
export function getDbPath(): string {
  return path.join(process.cwd(), "data", "codex-flow.db");
}

/** 取得已初始化的 db instance；未初始化則拋錯 */
export function db(): Knex {
  if (!_db) throw new Error("codex-flow db 尚未初始化，請先呼叫 ensureDb()");
  return _db;
}

/** 冪等初始化：建目錄 → 建 knex 連線 → 套用 schema */
export async function ensureDb(): Promise<Knex> {
  if (_db) return _db;

  const file = getDbPath();
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  log.info("初始化 codex-flow SQLite:", file);
  _db = knex({
    client: "better-sqlite3",
    connection: { filename: file },
    useNullAsDefault: true,
  });

  await applySchema(_db);
  return _db;
}

/** 關閉 DB 連線（server shutdown 時呼叫） */
export async function closeDb(): Promise<void> {
  if (_db) {
    await _db.destroy();
    _db = null;
  }
}
