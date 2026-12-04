import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/requireAuth";
import { attachmentSchema, createUpload } from "../services/uploads";

const router = Router();
router.use(requireAuth);

const uploadSchema = attachmentSchema.pick({ name: true, contentType: true, size: true }).extend({
  conversationId: z.uuid(),
});

// Step 1 of an upload: returns a presigned URL to PUT the file to.
router.post("/", async (req, res) => {
  res.status(201).json(await createUpload(res.locals.userId, uploadSchema.parse(req.body)));
});

export default router;
