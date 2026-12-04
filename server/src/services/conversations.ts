import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../db";
import { badRequest, notFound } from "../errors";
import { isOnline } from "../realtime/presence";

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
      messages: { orderBy: { seq: "desc" }, take: 1 },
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
    updatedAt: c.updatedAt,
    unreadCount: c.lastSeq - m.lastReadSeq,
    lastMessage: c.messages[0] ?? null,
    members: c.members.map((mm) => ({
      ...mm.user,
      online: isOnline(mm.user.id),
      role: mm.role,
      lastDeliveredSeq: mm.lastDeliveredSeq,
      lastReadSeq: mm.lastReadSeq,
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
 * Cursor pagination by seq.
 *  - `before`: older history (scrolling up). Returns the newest `limit` messages below it.
 *  - `after`:  catch-up after reconnecting. Returns messages above it, oldest first.
 * Results are always returned in ascending seq order.
 */
export async function getMessages(
  userId: string,
  conversationId: string,
  opts: { before?: number; after?: number; limit: number },
) {
  // Members only see messages from after they joined.
  const { joinedSeq } = await assertMember(userId, conversationId);

  if (opts.after !== undefined) {
    return prisma.message.findMany({
      where: { conversationId, seq: { gt: Math.max(opts.after, joinedSeq) } },
      orderBy: { seq: "asc" },
      take: opts.limit,
    });
  }

  const page = await prisma.message.findMany({
    where: { conversationId, seq: { gt: joinedSeq, ...(opts.before !== undefined && { lt: opts.before }) } },
    orderBy: { seq: "desc" },
    take: opts.limit,
  });
  return page.reverse();
}
