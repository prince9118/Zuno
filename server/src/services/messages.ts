import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../db";
import { badRequest } from "../errors";
import { assertMember } from "./conversations";
import { verifyAttachment, type Attachment } from "./uploads";

export type SendInput = { conversationId: string; clientMsgId: string; body: string; attachment?: Attachment };

/**
 * Stores a message and gives it the next seq in its conversation.
 *
 * Idempotent: if this sender already sent a message with the same clientMsgId
 * (a retry after a dropped connection), the stored message is returned and
 * `duplicate` is true. Nothing is stored twice.
 */
export async function sendMessage(senderId: string, input: SendInput) {
  await assertMember(senderId, input.conversationId);

  const existing = await findByClientId(senderId, input.clientMsgId);
  if (existing) return { message: existing, duplicate: true };

  if (!input.body && !input.attachment) throw badRequest("A message needs text or an attachment");
  if (input.attachment) await verifyAttachment(senderId, input.conversationId, input.attachment);

  try {
    const message = await prisma.$transaction(async (tx) => {
      // The increment is atomic and locks the conversation row until the
      // transaction commits, so concurrent senders get distinct seq values.
      const { lastSeq: seq } = await tx.conversation.update({
        where: { id: input.conversationId },
        data: { lastSeq: { increment: 1 } },
        select: { lastSeq: true },
      });

      const created = await tx.message.create({
        data: {
          conversationId: input.conversationId,
          clientMsgId: input.clientMsgId,
          body: input.body,
          attachment: input.attachment,
          senderId,
          seq,
        },
      });

      // Your own message is never unread for you.
      await tx.conversationMember.update({
        where: { conversationId_userId: { conversationId: input.conversationId, userId: senderId } },
        data: { lastDeliveredSeq: seq, lastReadSeq: seq },
      });

      return created;
    });
    return { message, duplicate: false };
  } catch (err) {
    // Two copies of the same retry raced past the check above; the unique
    // constraint on (senderId, clientMsgId) let only one in.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const winner = await findByClientId(senderId, input.clientMsgId);
      if (winner) return { message: winner, duplicate: true };
    }
    throw err;
  }
}

export type SystemMeta =
  | { action: "created"; title: string }
  | { action: "added" | "removed"; userIds: string[] }
  | { action: "left" }
  | { action: "renamed"; title: string };

/**
 * Appends a SYSTEM message ("Alice added Bob") inside an existing transaction.
 * It takes the next seq like any other message, so every member sees the
 * change at the same point in the conversation.
 */
export async function appendSystemMessage(
  tx: Prisma.TransactionClient,
  conversationId: string,
  actorId: string,
  meta: SystemMeta,
) {
  // Snapshot of the names involved. Clients prefer current names, but someone
  // who was removed or left is no longer in the member list, and "Alice removed
  // Bob" must still be able to say "Bob".
  const ids = [actorId, ...("userIds" in meta ? meta.userIds : [])];
  const users = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
  const names = Object.fromEntries(users.map((u) => [u.id, u.name || u.email]));

  const { lastSeq: seq } = await tx.conversation.update({
    where: { id: conversationId },
    data: { lastSeq: { increment: 1 } },
    select: { lastSeq: true },
  });
  const message = await tx.message.create({
    data: {
      conversationId,
      senderId: actorId,
      seq,
      clientMsgId: crypto.randomUUID(),
      kind: "SYSTEM",
      body: "",
      meta: { ...meta, names },
    },
  });
  // The actor has obviously seen their own change. (They may have just left,
  // in which case there is no membership row to update.)
  await tx.conversationMember.updateMany({
    where: { conversationId, userId: actorId },
    data: { lastDeliveredSeq: seq, lastReadSeq: seq },
  });
  return message;
}

function findByClientId(senderId: string, clientMsgId: string) {
  return prisma.message.findUnique({
    where: { senderId_clientMsgId: { senderId, clientMsgId } },
  });
}

export type ReceiptKind = "delivered" | "read";

/**
 * Moves a member's delivered or read marker forward to `seq`.
 * Markers only ever move forward, and reading implies delivery.
 * Returns the new seq, or null when nothing changed (no need to notify anyone).
 */
export async function markReceipt(
  userId: string,
  conversationId: string,
  seq: number,
  kind: ReceiptKind,
) {
  await assertMember(userId, conversationId);

  // Never let a client mark messages that don't exist yet.
  const { lastSeq } = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { lastSeq: true },
  });
  const target = Math.min(seq, lastSeq);
  const where = { conversationId, userId };

  const delivered = await prisma.conversationMember.updateMany({
    where: { ...where, lastDeliveredSeq: { lt: target } },
    data: { lastDeliveredSeq: target },
  });
  if (kind === "delivered") return delivered.count > 0 ? target : null;

  const read = await prisma.conversationMember.updateMany({
    where: { ...where, lastReadSeq: { lt: target } },
    data: { lastReadSeq: target },
  });
  return read.count > 0 ? target : null;
}
