import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { hubOf } from "../context";
import { requireAuth } from "../middleware/requireAuth";
import type { Hub } from "../realtime/hub";
import type { WireMessage } from "../realtime/protocol";
import {
  findOrCreateDirect,
  getChanges,
  getConversationSummary,
  getMemberIdsWhoSee,
  getMessages,
  listConversations,
  updateSettings,
} from "../services/conversations";
import { deleteMessage, editMessage, reactToMessage } from "../services/messages";
import { addMembers, createGroup, MAX_GROUP_MEMBERS, removeMember, renameGroup } from "../services/groups";
import { attachmentDownload } from "../services/uploads";

const router = Router();
router.use(requireAuth);

type Summary = Awaited<ReturnType<typeof getConversationSummary>>;

/** Adds each member's live online status, which comes from the Hub, not the database. */
async function withPresence(hub: Hub, conversations: Summary[]) {
  const online = await hub.presence.onlineSet([...new Set(conversations.flatMap((c) => c.members.map((m) => m.id)))]);
  return conversations.map((c) => ({ ...c, members: c.members.map((m) => ({ ...m, online: online.has(m.id) })) }));
}

async function present(hub: Hub, conversation: Summary) {
  return (await withPresence(hub, [conversation]))[0];
}

router.get("/", async (req, res) => {
  res.json({ conversations: await withPresence(hubOf(req), await listConversations(res.locals.userId)) });
});

const directSchema = z.object({ userId: z.uuid() });

// Opens the DM with a user, creating it the first time.
router.post("/direct", async (req, res) => {
  const { userId } = directSchema.parse(req.body);
  res.json({ conversation: await present(hubOf(req), await findOrCreateDirect(res.locals.userId, userId)) });
});

const title = z.string().trim().min(1).max(100);
const userIds = z.array(z.uuid()).min(1).max(MAX_GROUP_MEMBERS);


/**
 * After a group change: everyone still in the group refreshes the conversation
 * and receives the system message; anyone removed is told so.
 */
function notifyGroupChange(
  hub: Hub,
  conversationId: string,
  memberIds: string[],
  message: WireMessage | null,
  removedId?: string,
) {
  hub.sendToUsers(memberIds, { type: "conversation.updated", conversationId });
  if (message) hub.sendToUsers(memberIds, { type: "message.new", message });
  if (removedId) hub.sendToUsers([removedId], { type: "conversation.removed", conversationId });
}

router.post("/group", async (req, res) => {
  const input = z.object({ title, memberIds: userIds }).parse(req.body);
  const { conversationId, message, memberIds } = await createGroup(res.locals.userId, input);
  // Tell the other members a new chat exists; the creator gets the response.
  hubOf(req).sendToUsers(memberIds.filter((id) => id !== res.locals.userId), { type: "message.new", message });
  res.status(201).json({ conversation: await present(hubOf(req), await getConversationSummary(res.locals.userId, conversationId)) });
});

router.patch("/:id", async (req, res) => {
  const body = z.object({ title }).parse(req.body);
  const { message, memberIds } = await renameGroup(res.locals.userId, req.params.id, body.title);
  notifyGroupChange(hubOf(req), req.params.id, memberIds, message);
  res.json({ conversation: await present(hubOf(req), await getConversationSummary(res.locals.userId, req.params.id)) });
});

router.post("/:id/members", async (req, res) => {
  const body = z.object({ userIds }).parse(req.body);
  const { message, memberIds } = await addMembers(res.locals.userId, req.params.id, body.userIds);
  notifyGroupChange(hubOf(req), req.params.id, memberIds, message);
  res.json({ conversation: await present(hubOf(req), await getConversationSummary(res.locals.userId, req.params.id)) });
});

// Removing yourself means leaving the group.
router.delete("/:id/members/:userId", async (req, res) => {
  const { message, memberIds, removedId } = await removeMember(res.locals.userId, req.params.id, req.params.userId);
  notifyGroupChange(hubOf(req), req.params.id, memberIds, message, removedId);
  res.status(204).end();
});

// Pin, mute or archive: this member's own view of the chat.
const settingsSchema = z
  .object({
    pinned: z.boolean().optional(),
    mute: z.enum(["8h", "1w", "always"]).nullable().optional(),
    archived: z.boolean().optional(),
  })
  .refine((s) => Object.values(s).some((v) => v !== undefined), { message: "Nothing to change" });

router.patch("/:id/settings", async (req, res) => {
  const settings = settingsSchema.parse(req.body);
  await updateSettings(res.locals.userId, req.params.id, settings);
  // The member's other tabs and devices fetch their copy again.
  hubOf(req).sendToUsers([res.locals.userId], { type: "conversation.updated", conversationId: req.params.id });
  res.json({ conversation: await present(hubOf(req), await getConversationSummary(res.locals.userId, req.params.id)) });
});

router.get("/:id", async (req, res) => {
  res.json({ conversation: await present(hubOf(req), await getConversationSummary(res.locals.userId, req.params.id)) });
});

const messagesQuery = z
  .object({
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().nonnegative().optional(),
    changedAfter: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((q) => [q.before, q.after, q.changedAfter].filter((v) => v !== undefined).length <= 1, {
    message: "Use only one of before, after and changedAfter",
  });

router.get("/:id/messages", async (req, res) => {
  const query = messagesQuery.parse(req.query);
  if (query.changedAfter !== undefined) {
    res.json(await getChanges(res.locals.userId, req.params.id, query.changedAfter, query.limit));
    return;
  }
  res.json({ messages: await getMessages(res.locals.userId, req.params.id, query) });
});

/**
 * Edits, deletes and reactions go over HTTP rather than the WebSocket: the
 * person making the change waits for the answer anyway, and HTTP gives them a
 * status code and an error message for free. Everyone else in the chat
 * (including the person's other tabs) hears about it as message.updated.
 */
async function respondWithChange(
  req: Request<{ id: string }>,
  res: Response,
  result: { message: WireMessage; changed: boolean },
) {
  if (result.changed) {
    const members = await getMemberIdsWhoSee(req.params.id, result.message.seq);
    hubOf(req).sendToUsers(members, { type: "message.updated", message: result.message });
  }
  res.json({ message: result.message });
}

const editSchema = z.object({ body: z.string().trim().max(4000) });
// Short: one emoji, possibly with skin tone and joiners, never a sentence.
const reactionSchema = z.object({ emoji: z.string().trim().min(1).max(16) });

router.patch("/:id/messages/:messageId", async (req, res) => {
  const { body } = editSchema.parse(req.body);
  await respondWithChange(req, res, await editMessage(res.locals.userId, req.params.id, req.params.messageId, body));
});

router.delete("/:id/messages/:messageId", async (req, res) => {
  await respondWithChange(req, res, await deleteMessage(res.locals.userId, req.params.id, req.params.messageId));
});

router.put("/:id/messages/:messageId/reaction", async (req, res) => {
  const { emoji } = reactionSchema.parse(req.body);
  await respondWithChange(req, res, await reactToMessage(res.locals.userId, req.params.id, req.params.messageId, emoji));
});

router.delete("/:id/messages/:messageId/reaction", async (req, res) => {
  await respondWithChange(req, res, await reactToMessage(res.locals.userId, req.params.id, req.params.messageId, null));
});

// A short-lived link to a message's image or file. Fetched by the client when
// it needs it, because <img src> cannot send an Authorization header.
router.get("/:id/messages/:messageId/attachment", async (req, res) => {
  res.json(await attachmentDownload(res.locals.userId, req.params.id, req.params.messageId));
});

export default router;
