import type { ChatMessage, Conversation, Message } from "./types";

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
export function tickFor(message: ChatMessage, conversation: Conversation, myId: string): Tick {
  if (message.status !== "sent") return message.status;
  const others = conversation.members.filter((m) => m.id !== myId);
  if (others.length === 0) return "sent";
  const minRead = Math.min(...others.map((m) => m.lastReadSeq));
  const minDelivered = Math.min(...others.map((m) => m.lastDeliveredSeq));
  if (minRead >= message.seq) return "read";
  if (minDelivered >= message.seq) return "delivered";
  return "sent";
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
