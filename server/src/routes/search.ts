import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/requireAuth";
import { searchMessages } from "../services/search";

const router = Router();
router.use(requireAuth);

const querySchema = z.object({
  q: z.string().trim().min(2).max(100),
  conversationId: z.uuid().optional(),
});

// Messages containing the text, newest first, across your chats (or one chat).
router.get("/messages", async (req, res) => {
  const { q, conversationId } = querySchema.parse(req.query);
  res.json({ messages: await searchMessages(res.locals.userId, q, conversationId) });
});

export default router;
