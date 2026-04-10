// 子系統資料表 schema（cf_ 前綴）
//
// 設計原則：只取 Toonflow 對應表的最小必要欄位，不抄整個欄位清單。
// 不與主系統 o_* 表共用，避免任何耦合。

import type { Knex } from "knex";

/** 冪等建表：表已存在則略過，不做破壞性遷移 */
export async function applySchema(db: Knex): Promise<void> {
  if (!(await db.schema.hasTable("cf_project"))) {
    await db.schema.createTable("cf_project", (t) => {
      t.increments("id").primary();
      t.string("name").notNullable().defaultTo("");
      t.text("intro").notNullable().defaultTo("");
      t.string("type").notNullable().defaultTo("");
      t.text("artStyle").notNullable().defaultTo("");
      t.string("videoRatio").notNullable().defaultTo("16:9");
      t.bigInteger("createTime").notNullable();
    });
  }

  if (!(await db.schema.hasTable("cf_novel"))) {
    await db.schema.createTable("cf_novel", (t) => {
      t.increments("id").primary();
      t.integer("projectId").notNullable().index();
      t.integer("chapterIndex").notNullable();
      t.text("content").notNullable().defaultTo("");
    });
  }

  if (!(await db.schema.hasTable("cf_script"))) {
    await db.schema.createTable("cf_script", (t) => {
      t.increments("id").primary();
      t.integer("projectId").notNullable().index();
      t.integer("episodeIndex").notNullable().defaultTo(0);
      t.string("name").notNullable().defaultTo("");
      t.text("content").notNullable().defaultTo("");
      t.bigInteger("createTime").notNullable();
    });
  }

  if (!(await db.schema.hasTable("cf_storyboard"))) {
    await db.schema.createTable("cf_storyboard", (t) => {
      t.increments("id").primary();
      t.integer("projectId").notNullable().index();
      t.integer("scriptId").notNullable().index();
      t.integer("frameIndex").notNullable().defaultTo(0);
      t.text("prompt").notNullable().defaultTo("");
      t.text("content").notNullable().defaultTo("");
    });
  }

  if (!(await db.schema.hasTable("cf_message"))) {
    await db.schema.createTable("cf_message", (t) => {
      t.increments("id").primary();
      t.integer("projectId").notNullable().index();
      /** "user" | "assistant" | "assistant:decision" | "assistant:execution:*" | "assistant:supervision" | "system" */
      t.string("role").notNullable();
      /** 顯示名稱，如「编剧」「编辑」 */
      t.string("name").notNullable().defaultTo("");
      t.text("content").notNullable().defaultTo("");
      t.bigInteger("createTime").notNullable();
    });
  }
}
