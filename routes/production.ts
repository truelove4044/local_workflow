// /api/cf/production routes
//
// Agent 觸發走 Socket.IO /cf-chat，這裡只提供查詢端點。

import { Router } from "express";
import { db } from "../db/db";

const router = Router();

/** 列出某專案下所有分鏡 */
router.get("/:projectId/storyboard", async (req, res) => {
  const projectId = Number(req.params.projectId);
  const rows = await db()
    .table("cf_storyboard")
    .where("projectId", projectId)
    .orderBy("frameIndex", "asc");
  res.json(rows);
});

/** 列出某專案下所有對話訊息（agent 歷程） */
router.get("/:projectId/messages", async (req, res) => {
  const projectId = Number(req.params.projectId);
  const rows = await db()
    .table("cf_message")
    .where("projectId", projectId)
    .orderBy("createTime", "asc");
  res.json(rows);
});

export default router;
