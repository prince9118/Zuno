import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/requireAuth";
import { sendToUsers } from "../realtime/connections";
import type { WireMessage } from "../realtime/protocol";
import {
  findOrCreateDirect,
  getConversationSummary,
  getMessages,
  listConversations,
} from "../services/conversations";
import { addMembers, createGroup, MAX_GROUP_MEMBERS, removeMember, renameGroup } from "../services/groups";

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

const title = z.string().trim().min(1).max(100);
const userIds = z.array(z.uuid()).min(1).max(MAX_GROUP_MEMBERS);


/**
 * After a group change: everyone still in the group refreshes the conversation
 * and receives the system message; anyone removed is told so.
 */
function notifyGroupChange(conversationId: string, memberIds: string[], message: WireMessage | null, removedId?: string) {
  sendToUsers(memberIds, { type: "conversation.updated", conversationId });
  if (message) sendToUsers(memberIds, { type: "message.new", message });
  if (removedId) sendToUsers([removedId], { type: "conversation.removed", conversationId });
}

router.post("/group", async (req, res) => {
  const input = z.object({ title, memberIds: userIds }).parse(req.body);
  const { conversationId, message, memberIds } = await createGroup(res.locals.userId, input);
  // Tell the other members a new chat exists; the creator gets the response.
  sendToUsers(memberIds.filter((id) => id !== res.locals.userId), { type: "message.new", message });
  res.status(201).json({ conversation: await getConversationSummary(res.locals.userId, conversationId) });
});

router.patch("/:id", async (req, res) => {
  const body = z.object({ title }).parse(req.body);
  const { message, memberIds } = await renameGroup(res.locals.userId, req.params.id, body.title);
  notifyGroupChange(req.params.id, memberIds, message);
  res.json({ conversation: await getConversationSummary(res.locals.userId, req.params.id) });
});

router.post("/:id/members", async (req, res) => {
  const body = z.object({ userIds }).parse(req.body);
  const { message, memberIds } = await addMembers(res.locals.userId, req.params.id, body.userIds);
  notifyGroupChange(req.params.id, memberIds, message);
  res.json({ conversation: await getConversationSummary(res.locals.userId, req.params.id) });
});

// Removing yourself means leaving the group.
router.delete("/:id/members/:userId", async (req, res) => {
  const { message, memberIds, removedId } = await removeMember(res.locals.userId, req.params.id, req.params.userId);
  notifyGroupChange(req.params.id, memberIds, message, removedId);
  res.status(204).end();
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
