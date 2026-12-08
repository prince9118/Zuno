import type { Prisma } from "../../generated/prisma/client";

/**
 * What every message query loads with the message itself: its reactions and a
 * preview of the message it replies to. Used everywhere a message leaves the
 * server, so a client always gets the same shape.
 */
export const messageInclude = {
  reactions: { select: { userId: true, emoji: true }, orderBy: { createdAt: "asc" } },
  replyTo: { select: { id: true, seq: true, senderId: true, kind: true, body: true, attachment: true, deletedAt: true } },
} as const satisfies Prisma.MessageInclude;

type Loaded = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

/**
 * Hides the quoted text of a reply to a message from before the viewer joined.
 * People added to a group don't see older history, and a quote must not be a
 * way around that.
 */
export function forViewer<M extends Loaded>(message: M, joinedSeq: number): M {
  const quoted = message.replyTo;
  if (!quoted || quoted.seq > joinedSeq) return message;
  return { ...message, replyTo: { ...quoted, body: "", attachment: null, kind: "TEXT", unavailable: true } };
}
