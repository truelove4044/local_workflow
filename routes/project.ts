// /api/cf/project routes

import { Router } from "express";
import { db } from "../db/db";

const router = Router();

/** 建立專案 */
router.post("/", async (req, res) => {
  const { name, intro, type, artStyle, videoRatio } = req.body ?? {};
  if (!name) {
    return res.status(400).json({ message: "name 必填" });
  }
  const [id] = await db().table("cf_project").insert({
    name,
    intro: intro ?? "",
    type: type ?? "",
    artStyle: artStyle ?? "",
    videoRatio: videoRatio ?? "16:9",
    createTime: Date.now(),
  });
  res.json({ id });
});

/** 列出所有專案 */
router.get("/", async (_req, res) => {
  const rows = await db().table("cf_project").orderBy("createTime", "desc");
  res.json(rows);
});

/** 取得單一專案詳情 */
router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  const project = await db().table("cf_project").where("id", id).first();
  if (!project) return res.status(404).json({ message: "project not found" });
  const novelChapters = await db()
    .table("cf_novel")
    .where("projectId", id)
    .select("chapterIndex");
  const scriptCount = await db().table("cf_script").where("projectId", id).count<{ c: number }[]>({ c: "*" });
  res.json({
    ...project,
    chapterCount: novelChapters.length,
    scriptCount: scriptCount[0]?.c ?? 0,
  });
});

/** 刪除專案（連同所有關聯資料） */
router.delete("/:id", async (req, res) => {
  const id = Number(req.params.id);
  await db().transaction(async (trx) => {
    await trx.table("cf_message").where("projectId", id).del();
    await trx.table("cf_storyboard").where("projectId", id).del();
    await trx.table("cf_script").where("projectId", id).del();
    await trx.table("cf_novel").where("projectId", id).del();
    await trx.table("cf_project").where("id", id).del();
  });
  res.json({ ok: true });
});

/** 上傳/設定原著文本：body.chapters = [{ chapterIndex, content }] */
router.post("/:id/novel", async (req, res) => {
  const projectId = Number(req.params.id);
  const chapters = Array.isArray(req.body?.chapters) ? req.body.chapters : [];
  await db().transaction(async (trx) => {
    await trx.table("cf_novel").where("projectId", projectId).del();
    if (chapters.length > 0) {
      await trx.table("cf_novel").insert(
        chapters.map((c: { chapterIndex: number; content: string }) => ({
          projectId,
          chapterIndex: c.chapterIndex,
          content: c.content ?? "",
        })),
      );
    }
  });
  res.json({ ok: true, count: chapters.length });
});

export default router;
