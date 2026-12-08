import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../db";
import { badRequest, notFound } from "../errors";
import { forViewer, messageInclude } from "./messageShape";

const userSelect = { id: true, email: true, name: true, lastSeenAt: true } as const;

/**
 * The single authorization check for conversations. Every route and every
 * WebSocket event that touches a conversation must go through this.
 *
 * Non-members get "not found" rather than "forbidden", so the response does not
 * reveal whether a conversation with that id exists.
 */
export async function assertMember(userId: string, conversationId: string) {
  const member = await prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
  });
  if (!member) throw notFound("Conversation");
  return member;
}

export async function getMemberIds(conversationId: string) {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

/**
 * Members who can see a message: those who joined before it was sent.
 * Edits and reactions go only to them, so a member added later doesn't learn
 * about history they aren't shown.
 */
export async function getMemberIdsWhoSee(conversationId: string, seq: number) {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId, joinedSeq: { lt: seq } },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

export async function findOrCreateDirect(userId: string, otherUserId: string) {
  if (userId === otherUserId) throw badRequest("Cannot start a chat with yourself");

  const other = await prisma.user.findUnique({ where: { id: otherUserId } });
  if (!other) throw notFound("User");

  const directKey = [userId, otherUserId].sort().join(":");

  const existing = await prisma.conversation.findUnique({ where: { directKey } });
  if (existing) return getConversationSummary(userId, existing.id);

  try {
    const created = await prisma.conversation.create({
      data: {
        type: "DIRECT",
        directKey,
        members: { create: [{ userId }, { userId: otherUserId }] },
      },
    });
    return getConversationSummary(userId, created.id);
  } catch (err) {
    // Both people opened the chat at the same moment. Prisma's upsert would not
    // help here: it also reads, then inserts. The unique directKey let only one
    // insert through, so load the winner.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const winner = await prisma.conversation.findUniqueOrThrow({ where: { directKey } });
      return getConversationSummary(userId, winner.id);
    }
    throw err;
  }
}

const summaryInclude = {
  conversation: {
    include: {
      members: { include: { user: { select: userSelect } } },
      messages: { orderBy: { seq: "desc" }, take: 1, include: messageInclude },
    },
  },
} as const;

type MembershipWithConversation = Prisma.ConversationMemberGetPayload<{
  include: typeof summaryInclude;
}>;

function toSummary(m: MembershipWithConversation) {
  const c = m.conversation;
  return {
    id: c.id,
    type: c.type,
    title: c.title,
    lastSeq: c.lastSeq,
    lastChangeSeq: c.lastChangeSeq,
    updatedAt: c.updatedAt,
    unreadCount: c.lastSeq - m.lastReadSeq,
    lastMessage: c.messages[0] ? forViewer(c.messages[0], m.joinedSeq) : null,
    members: c.members.map((mm) => ({
      ...mm.user,
      role: mm.role,
      lastDeliveredSeq: mm.lastDeliveredSeq,
      lastReadSeq: mm.lastReadSeq,
      // Messages up to here were sent before they joined: they never saw them,
      // so "seen by" must not count them for those messages.
      joinedSeq: mm.joinedSeq,
    })),
  };
}

export async function getConversationSummary(userId: string, conversationId: string) {
  const membership = await prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
    include: summaryInclude,
  });
  if (!membership) throw notFound("Conversation");
  return toSummary(membership);
}

/** The chat list: most recently active first. */
export async function listConversations(userId: string) {
  const memberships = await prisma.conversationMember.findMany({
    where: { userId },
    include: summaryInclude,
    orderBy: { conversation: { updatedAt: "desc" } },
  });
  return memberships.map(toSummary);
}

/**
 * Messages that changed after `changedAfter`, plus the conversation's change
 * number at the time of the query. Some changes are to messages this member
 * can't see, so the client can't rely on the numbers it receives to know it is
 * up to date: once it has read every page, it is up to date to `lastChangeSeq`.
 * Read before the messages, so every change up to it is in the result.
 */
export async function getChanges(userId: string, conversationId: string, changedAfter: number, limit: number) {
  await assertMember(userId, conversationId);
  const { lastChangeSeq } = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { lastChangeSeq: true },
  });
  const messages = await getMessages(userId, conversationId, { changedAfter, limit });
  return { messages, lastChangeSeq };
}

/**
 * Cursor pagination by seq.
 *  - `before`: older history (scrolling up). Returns the newest `limit` messages below it.
 *  - `after`:  catch-up after reconnecting. Returns messages above it, oldest first.
 *  - `changedAfter`: catch-up of edits, deletes and reactions. Returns messages
 *    whose change number is above it, in the order they changed.
 * Results are in ascending seq order, except for `changedAfter`.
 */
export async function getMessages(
  userId: string,
  conversationId: string,
  opts: { before?: number; after?: number; changedAfter?: number; limit: number },
) {
  // Members only see messages from after they joined.
  const { joinedSeq } = await assertMember(userId, conversationId);
  const visible = (list: Awaited<ReturnType<typeof page>>) => list.map((m) => forViewer(m, joinedSeq));
  const page = (where: Prisma.MessageWhereInput, orderBy: Prisma.MessageOrderByWithRelationInput) =>
    prisma.message.findMany({ where: { conversationId, ...where }, orderBy, take: opts.limit, include: messageInclude });

  if (opts.changedAfter !== undefined) {
    return visible(await page({ changeSeq: { gt: opts.changedAfter }, seq: { gt: joinedSeq } }, { changeSeq: "asc" }));
  }

  if (opts.after !== undefined) {
    return visible(await page({ seq: { gt: Math.max(opts.after, joinedSeq) } }, { seq: "asc" }));
  }

  const older = await page({ seq: { gt: joinedSeq, ...(opts.before !== undefined && { lt: opts.before }) } }, { seq: "desc" });
  return visible(older.reverse());
}
