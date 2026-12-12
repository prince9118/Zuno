import { z } from "zod";
import { prisma } from "../db";
import { getMutedIds } from "./conversations";
import { pushActive, sendPush } from "../push";
import type { Hub } from "../realtime/hub";

export const subscriptionSchema = z.object({
  endpoint: z.url().max(1000),
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
});

/**
 * Saves a browser's subscription. A browser's endpoint is unique, so if
 * someone else was logged in on this browser before, it now belongs to this
 * user: the previous user must stop getting notifications here.
 */
export async function saveSubscription(userId: string, sub: z.infer<typeof subscriptionSchema>) {
  const data = { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth };
  await prisma.pushSubscription.upsert({
    where: { endpoint: sub.endpoint },
    create: { endpoint: sub.endpoint, ...data },
    update: data,
  });
}

export async function removeSubscription(userId: string, endpoint: string) {
  await prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
}

type NewMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  seq: number;
  kind: "TEXT" | "SYSTEM";
  body: string;
  attachment?: unknown;
};

const PREVIEW_CHARS = 120;

/** 75 → "1:15". */
function clock(seconds: number) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function preview(message: NewMessage) {
  const attachment = message.attachment as { name: string; contentType: string; duration?: number } | null | undefined;
  // Same wording as the chat list: a photo shows its caption, a file its name.
  const text = !attachment
    ? message.body
    : attachment.contentType.startsWith("image/")
      ? `📷 ${message.body || "Photo"}`
      : attachment.duration !== undefined
        ? `🎤 Voice message (${clock(attachment.duration)})`
        : `📎 ${attachment.name}`;
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1)}…` : text;
}

/**
 * Notifies the members of a conversation who have no open connection, on any
 * server instance. Someone with the app open already got the message over the
 * WebSocket and doesn't need a notification as well.
 *
 * Runs after the message is stored and delivered, and never throws: a push
 * service being slow or down must not affect messaging.
 */
export async function notifyOfflineMembers(hub: Hub, message: NewMessage, memberIds: string[]) {
  if (!pushActive() || message.kind !== "TEXT") return;
  try {
    // Nobody who muted the chat gets a notification.
    const muted = await getMutedIds(message.conversationId, memberIds);
    const recipients = memberIds.filter((id) => id !== message.senderId && !muted.has(id));
    const connected = await hub.presence.connectedSet(recipients);
    const offline = recipients.filter((id) => !connected.has(id));
    if (!offline.length) return;

    const [subscriptions, sender, conversation] = await Promise.all([
      prisma.pushSubscription.findMany({ where: { userId: { in: offline } } }),
      prisma.user.findUnique({ where: { id: message.senderId }, select: { name: true, email: true } }),
      prisma.conversation.findUnique({ where: { id: message.conversationId }, select: { type: true, title: true } }),
    ]);
    if (!subscriptions.length) return;

    const senderName = sender?.name || sender?.email || "Someone";
    const isGroup = conversation?.type === "GROUP";
    const payload = JSON.stringify({
      title: isGroup ? conversation?.title || "Group" : senderName,
      body: isGroup ? `${senderName}: ${preview(message)}` : preview(message),
      conversationId: message.conversationId,
      // One notification per chat: a newer message replaces the older one.
      tag: message.conversationId,
      seq: message.seq,
    });

    const gone: string[] = [];
    await Promise.all(
      subscriptions.map(async (s) => {
        try {
          const status = await sendPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
          // 404 / 410: the browser unsubscribed or the subscription expired.
          if (status === 404 || status === 410) gone.push(s.id);
        } catch (err) {
          console.warn("Push failed:", (err as Error).message);
        }
      }),
    );
    if (gone.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: gone } } });
  } catch (err) {
    console.error("Push notifications failed:", err);
  }
}
