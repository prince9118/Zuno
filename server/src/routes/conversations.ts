import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/requireAuth";
import {
  findOrCreateDirect,
  getConversationSummary,
  getMessages,
  listConversations,
} from "../services/conversations";

const router = Router();
router.use(requireAuth);

router.get("/", async (_req, res) => {
  res.json({ conversations: await listConversations(res.locals.userId) });
});

const directSchema = z.object({ userId: z.uuid() });

// Opens the DM with a user, creating it the first time.
router.post("/direct", async (req, res) => {
  const { userId } = directSchema.parse(req.body);
  res.json({ conversation: await findOrCreateDirect(res.locals.userId, userId) });
});

router.get("/:id", async (req, res) => {
  res.json({ conversation: await getConversationSummary(res.locals.userId, req.params.id) });
});

const messagesQuery = z
  .object({
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((q) => q.before === undefined || q.after === undefined, {
    message: "Use either before or after, not both",
  });

router.get("/:id/messages", async (req, res) => {
  const query = messagesQuery.parse(req.query);
  res.json({ messages: await getMessages(res.locals.userId, req.params.id, query) });
});

export default router;
