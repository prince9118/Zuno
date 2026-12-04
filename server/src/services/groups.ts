import { prisma } from "../db";
import { badRequest, forbidden, notFound } from "../errors";
import { assertMember } from "./conversations";
import { appendSystemMessage } from "./messages";

export const MAX_GROUP_MEMBERS = 100;

/**
 * Group management. Every change is written in one transaction together with
 * a SYSTEM message, so the member list and the timeline can never disagree.
 *
 * Each function returns what the caller needs to notify people: the system
 * message, who is a member now, and who was removed.
 */

async function assertGroupAdmin(userId: string, conversationId: string) {
  const member = await assertMember(userId, conversationId);
  const { type } = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { type: true },
  });
  if (type !== "GROUP") throw badRequest("This is not a group");
  if (member.role !== "ADMIN") throw forbidden("Only group admins can do this");
  return member;
}

async function assertUsersExist(userIds: string[]) {
  const found = await prisma.user.count({ where: { id: { in: userIds } } });
  if (found !== userIds.length) throw notFound("User");
}

async function memberIdsOf(conversationId: string) {
  const rows = await prisma.conversationMember.findMany({ where: { conversationId }, select: { userId: true } });
  return rows.map((r) => r.userId);
}

export async function createGroup(creatorId: string, input: { title: string; memberIds: string[] }) {
  const others = [...new Set(input.memberIds)].filter((id) => id !== creatorId);
  if (others.length === 0) throw badRequest("Add at least one other person");
  if (others.length + 1 > MAX_GROUP_MEMBERS) throw badRequest(`Groups can have at most ${MAX_GROUP_MEMBERS} members`);
  await assertUsersExist(others);

  const { conversation, message } = await prisma.$transaction(async (tx) => {
    const conversation = await tx.conversation.create({
      data: {
        type: "GROUP",
        title: input.title,
        members: {
          create: [{ userId: creatorId, role: "ADMIN" }, ...others.map((userId) => ({ userId }))],
        },
      },
    });
    const message = await appendSystemMessage(tx, conversation.id, creatorId, {
      action: "created",
      title: input.title,
    });
    return { conversation, message };
  });

  return { conversationId: conversation.id, message, memberIds: [creatorId, ...others] };
}

export async function addMembers(actorId: string, conversationId: string, userIds: string[]) {
  await assertGroupAdmin(actorId, conversationId);
  const current = new Set(await memberIdsOf(conversationId));
  const toAdd = [...new Set(userIds)].filter((id) => !current.has(id));
  if (toAdd.length === 0) throw badRequest("Everyone is already in the group");
  if (current.size + toAdd.length > MAX_GROUP_MEMBERS) {
    throw badRequest(`Groups can have at most ${MAX_GROUP_MEMBERS} members`);
  }
  await assertUsersExist(toAdd);

  const message = await prisma.$transaction(async (tx) => {
    const message = await appendSystemMessage(tx, conversationId, actorId, { action: "added", userIds: toAdd });
    // New members start just before the "added" message: they see it, but
    // nothing older, and their unread count starts at that one message.
    const before = message.seq - 1;
    await tx.conversationMember.createMany({
      data: toAdd.map((userId) => ({
        conversationId,
        userId,
        joinedSeq: before,
        lastDeliveredSeq: before,
        lastReadSeq: before,
      })),
    });
    return message;
  });

  return { message, memberIds: [...current, ...toAdd], addedIds: toAdd };
}

/** Removes a member. When actor and target are the same person, they are leaving. */
export async function removeMember(actorId: string, conversationId: string, targetId: string) {
  const leaving = actorId === targetId;
  if (leaving) {
    await assertMember(actorId, conversationId);
    const { type } = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { type: true } });
    if (type !== "GROUP") throw badRequest("You can only leave groups");
  } else {
    await assertGroupAdmin(actorId, conversationId);
    const target = await prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId: targetId } },
    });
    if (!target) throw notFound("Member");
  }

  const message = await prisma.$transaction(async (tx) => {
    // Written before the delete, so the person removed is still a member when
    // the message is created and their own marker is updated if they left.
    const message = await appendSystemMessage(
      tx,
      conversationId,
      actorId,
      leaving ? { action: "left" } : { action: "removed", userIds: [targetId] },
    );
    await tx.conversationMember.delete({ where: { conversationId_userId: { conversationId, userId: targetId } } });

    const remaining = await tx.conversationMember.findMany({ where: { conversationId }, orderBy: { joinedAt: "asc" } });
    if (remaining.length === 0) {
      await tx.conversation.delete({ where: { id: conversationId } });
      return null;
    }
    // A group must always have an admin. If the last one left, promote the
    // longest-standing member.
    if (!remaining.some((m) => m.role === "ADMIN")) {
      await tx.conversationMember.update({
        where: { conversationId_userId: { conversationId, userId: remaining[0].userId } },
        data: { role: "ADMIN" },
      });
    }
    return message;
  });

  return { message, memberIds: await memberIdsOf(conversationId), removedId: targetId };
}

export async function renameGroup(actorId: string, conversationId: string, title: string) {
  await assertGroupAdmin(actorId, conversationId);
  const message = await prisma.$transaction(async (tx) => {
    await tx.conversation.update({ where: { id: conversationId }, data: { title } });
    return appendSystemMessage(tx, conversationId, actorId, { action: "renamed", title });
  });
  return { message, memberIds: await memberIdsOf(conversationId) };
}
