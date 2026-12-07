import type { ChatMessage, Conversation, Member, Message, SystemMeta } from "./types";
import { INLINE_IMAGE_TYPES } from "./uploads";

/**
 * Merges server messages into a conversation's list.
 *
 * - Stored messages are kept unique by id, so seeing one twice (live event and
 *   catch-up overlapping) is harmless.
 * - A server message replaces the pending copy with the same clientMsgId: this
 *   is how "sending..." turns into "sent".
 * - Stored messages are sorted by seq; pending ones stay at the bottom in the
 *   order they were written.
 */
export function mergeMessages(list: ChatMessage[], incoming: Message[]): ChatMessage[] {
  if (incoming.length === 0) return list;

  const byId = new Map<string, Message & { status: "sent" }>();
  const acked = new Set<string>();
  for (const m of list) if (m.status === "sent") byId.set(m.id, m);
  for (const m of incoming) {
    byId.set(m.id, { ...m, status: "sent" });
    acked.add(m.clientMsgId);
  }

  const sent = [...byId.values()].sort((a, b) => a.seq - b.seq);
  const pending = list.filter((m) => m.status !== "sent" && !acked.has(m.clientMsgId));
  return [...sent, ...pending];
}

export function highestSeq(list: ChatMessage[]): number {
  let max = 0;
  for (const m of list) if (m.status === "sent" && m.seq > max) max = m.seq;
  return max;
}

/**
 * The highest seq up to which we hold every message, with no gaps, counting
 * from the oldest message loaded.
 *
 * Catch-up must start from here, not from highestSeq: our own resent message
 * can be acked (say seq 4) before we fetch what others sent while we were
 * offline (seq 3). Asking for "after 4" would skip seq 3 forever.
 */
export function contiguousSeq(list: ChatMessage[]): number {
  let last: number | undefined;
  for (const m of list) {
    if (m.status !== "sent") continue;
    if (last !== undefined && m.seq !== last + 1) break;
    last = m.seq;
  }
  return last ?? 0;
}

export function lowestSeq(list: ChatMessage[]): number | undefined {
  for (const m of list) if (m.status === "sent") return m.seq; // list is sorted
  return undefined;
}

export type Tick = "pending" | "failed" | "sent" | "delivered" | "read";

/**
 * The tick shown on your own message. In a group it turns blue only once every
 * other member has read it, so it uses the lowest marker among them.
 */
/**
 * How far every other member has got: a message is delivered (or read) for
 * everyone once its seq is at or below the lowest marker. Computed once per
 * conversation, not once per message, so large groups stay cheap.
 */
export type ReceiptFloor = { read: number; delivered: number } | null;

export function receiptFloor(conversation: Conversation, myId: string): ReceiptFloor {
  let read = Infinity;
  let delivered = Infinity;
  for (const m of conversation.members) {
    if (m.id === myId) continue;
    if (m.lastReadSeq < read) read = m.lastReadSeq;
    if (m.lastDeliveredSeq < delivered) delivered = m.lastDeliveredSeq;
  }
  return read === Infinity ? null : { read, delivered };
}

export function tickAt(message: ChatMessage, floor: ReceiptFloor): Tick {
  if (message.status !== "sent") return message.status;
  if (!floor) return "sent";
  if (floor.read >= message.seq) return "read";
  if (floor.delivered >= message.seq) return "delivered";
  return "sent";
}

export function tickFor(message: ChatMessage, conversation: Conversation, myId: string): Tick {
  return tickAt(message, receiptFloor(conversation, myId));
}

/**
 * Derived, never stored: a stored counter that gets "+1" on each new message
 * drifts as soon as the same message is counted twice (live event plus a fresh
 * summary from the server). Two numbers that only move forward cannot drift.
 */
export function unreadCount(conversation: Conversation, myId: string): number {
  const mine = conversation.members.find((m) => m.id === myId);
  return mine ? Math.max(0, conversation.lastSeq - mine.lastReadSeq) : 0;
}

export function conversationTitle(conversation: Conversation, myId: string): string {
  if (conversation.title) return conversation.title;
  const others = conversation.members.filter((m) => m.id !== myId);
  return others.map((m) => m.name || m.email).join(", ") || "Just you";
}

export function isSystem(m: ChatMessage): m is Message & { status: "sent"; kind: "SYSTEM"; meta: SystemMeta } {
  return m.status === "sent" && m.kind === "SYSTEM" && m.meta !== null;
}

/**
 * Display name for a user mentioned in a system message: "You", their current
 * name if they are still in the chat, otherwise the snapshot stored in the
 * message (people who left or were removed).
 */
function nameFor(userId: string, meta: SystemMeta, members: Member[], myId: string) {
  if (userId === myId) return "You";
  const member = members.find((m) => m.id === userId);
  return member ? member.name || member.email : (meta.names[userId] ?? "Someone");
}

function joinNames(names: string[]) {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function systemText(message: Message & { meta: SystemMeta }, members: Member[], myId: string): string {
  const { meta } = message;
  const actor = nameFor(message.senderId, meta, members, myId);
  switch (meta.action) {
    case "created":
      return `${actor} created the group "${meta.title}"`;
    case "added":
      return `${actor} added ${joinNames(meta.userIds.map((id) => nameFor(id, meta, members, myId)))}`;
    case "removed":
      return `${actor} removed ${joinNames(meta.userIds.map((id) => nameFor(id, meta, members, myId)))}`;
    case "left":
      return `${actor} left`;
    case "renamed":
      return `${actor} renamed the group to "${meta.title}"`;
  }
}

/** One-line preview for the chat list. */
export function previewText(conversation: Conversation, myId: string): string {
  const last = conversation.lastMessage;
  if (!last) return "No messages yet";
  if (last.kind === "SYSTEM" && last.meta) return systemText({ ...last, meta: last.meta }, conversation.members, myId);
  const text = messageText(last);
  if (last.senderId === myId) return `You: ${text}`;
  if (conversation.type === "GROUP") {
    const sender = conversation.members.find((m) => m.id === last.senderId);
    return `${sender ? (sender.name || sender.email).split(" ")[0] : "Someone"}: ${text}`;
  }
  return text;
}

/** A one-line summary of a message's content, for the chat list. */
export function messageText(message: { body: string; attachment?: { name: string; contentType: string } | null }) {
  const a = message.attachment;
  if (!a) return message.body;
  // A photo's caption says more than "Photo"; a file is best known by its name.
  if (INLINE_IMAGE_TYPES.has(a.contentType)) return `📷 ${message.body || "Photo"}`;
  return `📎 ${a.name}`;
}

/** The other person in a direct chat. */
export function otherMember(conversation: Conversation, myId: string): Member | undefined {
  return conversation.type === "DIRECT" ? conversation.members.find((m) => m.id !== myId) : undefined;
}

/**
 * Combines a fresh server snapshot of a conversation with what we already hold.
 *
 * The snapshot wins for everything except values that only ever move forward:
 * seq and the delivered/read markers. A snapshot can be older than local state
 * (it was built before our own read receipt reached the server), and taking it
 * as-is would bring back an unread badge for a chat that is open on screen.
 */
export function mergeConversation(prev: Conversation | undefined, next: Conversation): Conversation {
  if (!prev) return next;
  const newer = (prev.lastMessage?.seq ?? 0) > (next.lastMessage?.seq ?? 0) ? prev.lastMessage : next.lastMessage;
  return {
    ...next,
    lastSeq: Math.max(prev.lastSeq, next.lastSeq),
    lastMessage: newer,
    updatedAt: newer === prev.lastMessage && prev.updatedAt > next.updatedAt ? prev.updatedAt : next.updatedAt,
    members: next.members.map((m) => {
      const old = prev.members.find((p) => p.id === m.id);
      return old
        ? {
            ...m,
            lastDeliveredSeq: Math.max(old.lastDeliveredSeq, m.lastDeliveredSeq),
            lastReadSeq: Math.max(old.lastReadSeq, m.lastReadSeq),
          }
        : m;
    }),
  };
}
