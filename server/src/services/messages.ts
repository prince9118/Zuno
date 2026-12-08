import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../db";
import { badRequest, forbidden, notFound } from "../errors";
import * as storage from "../storage";
import { assertMember } from "./conversations";
import { messageInclude } from "./messageShape";
import { verifyAttachment, type Attachment } from "./uploads";

/** How long after sending a message its sender can still change the text. */
export const EDIT_WINDOW_MS = 15 * 60_000;

export type SendInput = {
  conversationId: string;
  clientMsgId: string;
  body: string;
  attachment?: Attachment;
  replyToId?: string;
};

/**
 * Stores a message and gives it the next seq in its conversation.
 *
 * Idempotent: if this sender already sent a message with the same clientMsgId
 * (a retry after a dropped connection), the stored message is returned and
 * `duplicate` is true. Nothing is stored twice.
 */
export async function sendMessage(senderId: string, input: SendInput) {
  const { joinedSeq } = await assertMember(senderId, input.conversationId);

  const existing = await findByClientId(senderId, input.clientMsgId);
  if (existing) return { message: existing, duplicate: true };

  if (!input.body && !input.attachment) throw badRequest("A message needs text or an attachment");
  if (input.replyToId) {
    // Only a message you can see, in this conversation, that still exists.
    const original = await prisma.message.findFirst({
      where: { id: input.replyToId, conversationId: input.conversationId, seq: { gt: joinedSeq } },
    });
    if (!original) throw notFound("Message");
    if (original.kind !== "TEXT" || original.deletedAt) throw badRequest("You can't reply to this message");
  }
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
          replyToId: input.replyToId,
          senderId,
          seq,
        },
        include: messageInclude,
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
    include: messageInclude,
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
    include: messageInclude,
  });
}

// ---- changes to existing messages: edit, delete, react ----------------------
//
// New messages are found by seq ("send me everything after 41"). A change to an
// old message has no new seq, so a device that was offline would never hear of
// it. Each change therefore takes the next number from a second counter,
// Conversation.lastChangeSeq, and stamps it on the message. A client keeps the
// highest change number it has applied and, after reconnecting, asks for every
// message that changed after it (GET .../messages?changedAfter=N).

/** Thrown inside a change transaction when there turns out to be nothing to do. */
const NO_CHANGE = Symbol("no change");

/**
 * Runs `write` in a transaction with the next change number. Taking the number
 * first locks the conversation row, so changes to one conversation happen one
 * at a time, in the order of their numbers. If `write` reports that nothing
 * changed, the transaction is rolled back and the number is not used.
 */
async function applyChange(
  conversationId: string,
  messageId: string,
  write: (tx: Prisma.TransactionClient, changeSeq: number) => Promise<boolean>,
) {
  let changed = true;
  try {
    await prisma.$transaction(async (tx) => {
      const { lastChangeSeq } = await tx.conversation.update({
        where: { id: conversationId },
        data: { lastChangeSeq: { increment: 1 } },
        select: { lastChangeSeq: true },
      });
      if (!(await write(tx, lastChangeSeq))) throw NO_CHANGE;
    });
  } catch (err) {
    if (err !== NO_CHANGE) throw err;
    changed = false;
  }
  const message = await prisma.message.findUniqueOrThrow({ where: { id: messageId }, include: messageInclude });
  return { message, changed };
}

/** A message the user can see, for a change. Messages from before they joined don't exist for them. */
async function visibleMessage(userId: string, conversationId: string, messageId: string) {
  const { joinedSeq } = await assertMember(userId, conversationId);
  const message = await prisma.message.findFirst({ where: { id: messageId, conversationId } });
  if (!message || message.seq <= joinedSeq) throw notFound("Message");
  return message;
}

/** Checks that apply to editing and deleting: your own, user-written message, not deleted yet. */
async function ownMessage(userId: string, conversationId: string, messageId: string) {
  const message = await visibleMessage(userId, conversationId, messageId);
  if (message.senderId !== userId) throw forbidden("You can only change your own messages");
  if (message.kind !== "TEXT") throw badRequest("This message can't be changed");
  if (message.deletedAt) throw badRequest("This message was deleted");
  return message;
}

export async function editMessage(userId: string, conversationId: string, messageId: string, body: string) {
  const message = await ownMessage(userId, conversationId, messageId);
  if (Date.now() - message.createdAt.getTime() > EDIT_WINDOW_MS) {
    throw forbidden("Messages can only be edited in the first 15 minutes");
  }
  // A photo's caption can be removed; a text message can't become empty.
  if (!body && !message.attachment) throw badRequest("A message needs text or an attachment");

  return applyChange(conversationId, messageId, async (tx, changeSeq) => {
    // The conditions are checked again here, where they can't change under us:
    // the message may have been deleted from another tab in the meantime.
    const { count } = await tx.message.updateMany({
      where: { id: messageId, deletedAt: null, body: { not: body } },
      data: { body, editedAt: new Date(), changeSeq },
    });
    return count > 0;
  });
}

/**
 * Deletes a message for everyone. The row stays as a "This message was
 * deleted" placeholder: seqs stay gap-free and replies still have something to
 * point at. The text, the file and the reactions are removed.
 */
export async function deleteMessage(userId: string, conversationId: string, messageId: string) {
  const message = await ownMessage(userId, conversationId, messageId);

  const result = await applyChange(conversationId, messageId, async (tx, changeSeq) => {
    const { count } = await tx.message.updateMany({
      where: { id: messageId, deletedAt: null },
      data: { deletedAt: new Date(), body: "", attachment: Prisma.DbNull, changeSeq },
    });
    if (count > 0) await tx.reaction.deleteMany({ where: { messageId } });
    return count > 0;
  });

  // The file goes too, but only once the delete is committed: if the
  // transaction had failed, the message would still point at it.
  const attachment = message.attachment as { key?: string } | null;
  if (result.changed && attachment?.key && storage.storageEnabled) await storage.remove(attachment.key);
  return result;
}

/** Sets your reaction to a message, replacing any earlier one; null removes it. */
export async function reactToMessage(userId: string, conversationId: string, messageId: string, emoji: string | null) {
  const message = await visibleMessage(userId, conversationId, messageId);
  if (message.kind !== "TEXT" || message.deletedAt) throw badRequest("You can't react to this message");

  return applyChange(conversationId, messageId, async (tx, changeSeq) => {
    const key = { messageId_userId: { messageId, userId } };
    const current = await tx.reaction.findUnique({ where: key });
    if ((current?.emoji ?? null) === emoji) return false;
    if (emoji) {
      await tx.reaction.upsert({ where: key, create: { messageId, userId, emoji }, update: { emoji } });
    } else {
      await tx.reaction.delete({ where: key });
    }
    // Only if it wasn't deleted meanwhile; otherwise roll the reaction back too.
    const { count } = await tx.message.updateMany({ where: { id: messageId, deletedAt: null }, data: { changeSeq } });
    return count > 0;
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
