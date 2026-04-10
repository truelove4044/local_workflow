// /api/cf/script routes
//
// Agent 觸發走 Socket.IO /cf-chat，這裡只提供查詢端點。

import { Router } from "express";
import { db } from "../db/db";

const router = Router();

/** 列出某專案下所有劇本 */
router.get("/:projectId", async (req, res) => {
  const projectId = Number(req.params.projectId);
  const rows = await db()
    .table("cf_script")
    .where("projectId", projectId)
    .orderBy("episodeIndex", "asc");
  res.json(rows);
});

/** 取得單一劇本 */
router.get("/:projectId/:scriptId", async (req, res) => {
  const projectId = Number(req.params.projectId);
  const scriptId = Number(req.params.scriptId);
  const row = await db()
    .table("cf_script")
    .where({ projectId, id: scriptId })
    .first();
  if (!row) return res.status(404).json({ message: "script not found" });
  res.json(row);
});

export default router;
