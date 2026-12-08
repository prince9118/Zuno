import { prisma } from "../db";
import { notFound } from "../errors";
import { forViewer, messageInclude } from "./messageShape";

export const SEARCH_LIMIT = 30;

/**
 * Prisma passes "contains" text into the LIKE pattern as it is, so % and _
 * would act as wildcards: "50%" would also find "50 percent". Escaping them
 * (and the escape character itself) makes them match literally.
 */
export const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/**
 * Finds messages containing `q`, newest first, in every conversation the user
 * is in (or one, with `conversationId`).
 *
 * The same visibility rules as reading a chat: only conversations you are a
 * member of, only messages from after you joined, and never deleted or system
 * messages. "contains" becomes ILIKE '%q%', which the trigram index on
 * Message.body serves (see schema.prisma).
 */
export async function searchMessages(userId: string, q: string, conversationId?: string) {
  const memberships = await prisma.conversationMember.findMany({
    where: { userId, ...(conversationId && { conversationId }) },
    select: { conversationId: true, joinedSeq: true },
  });
  if (conversationId && memberships.length === 0) throw notFound("Conversation");
  if (memberships.length === 0) return [];

  const joinedSeq = new Map(memberships.map((m) => [m.conversationId, m.joinedSeq]));
  const messages = await prisma.message.findMany({
    where: {
      OR: memberships.map((m) => ({ conversationId: m.conversationId, seq: { gt: m.joinedSeq } })),
      kind: "TEXT",
      deletedAt: null,
      body: { contains: escapeLike(q), mode: "insensitive" },
    },
    orderBy: { createdAt: "desc" },
    take: SEARCH_LIMIT,
    include: messageInclude,
  });
  return messages.map((m) => forViewer(m, joinedSeq.get(m.conversationId)!));
}
