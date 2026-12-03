import { describe, expect, test } from "bun:test";
import { contiguousSeq, highestSeq, lowestSeq, mergeMessages, tickFor, unreadCount } from "./messages";
import type { ChatMessage, Conversation, Message } from "./types";

const msg = (seq: number, clientMsgId = `c${seq}`): Message => ({
  id: `m${seq}`,
  conversationId: "conv",
  senderId: "me",
  seq,
  clientMsgId,
  body: `message ${seq}`,
  createdAt: new Date(seq * 1000).toISOString(),
});

const pending = (clientMsgId: string): ChatMessage => ({
  status: "pending",
  conversationId: "conv",
  senderId: "me",
  clientMsgId,
  body: "draft",
  createdAt: new Date().toISOString(),
});

describe("mergeMessages", () => {
  test("sorts by seq regardless of arrival order", () => {
    const list = mergeMessages([], [msg(3), msg(1), msg(2)]);
    expect(list.map((m) => (m.status === "sent" ? m.seq : -1))).toEqual([1, 2, 3]);
  });

  test("ignores messages it has already seen", () => {
    const list = mergeMessages(mergeMessages([], [msg(1), msg(2)]), [msg(2), msg(3)]);
    expect(list).toHaveLength(3);
  });

  test("an ack replaces the pending copy instead of adding a second bubble", () => {
    const list = mergeMessages([pending("abc")], [msg(1, "abc")]);
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("sent");
  });

  test("pending messages stay below stored ones", () => {
    const list = mergeMessages([pending("x")], [msg(1), msg(2)]);
    expect(list.map((m) => m.status)).toEqual(["sent", "sent", "pending"]);
  });

  test("highest and lowest seq skip pending messages", () => {
    const list = mergeMessages([pending("x")], [msg(4), msg(7)]);
    expect(highestSeq(list)).toBe(7);
    expect(lowestSeq(list)).toBe(4);
    expect(highestSeq([pending("y")])).toBe(0);
  });
});

describe("tickFor", () => {
  const member = (id: string, delivered: number, read: number) => ({
    id,
    email: `${id}@x`,
    name: id,
    role: "MEMBER" as const,
    lastDeliveredSeq: delivered,
    lastReadSeq: read,
  });
  const conv = (members: ReturnType<typeof member>[]): Conversation => ({
    id: "conv",
    type: "GROUP",
    title: null,
    lastSeq: 10,
    updatedAt: "",
    lastMessage: null,
    members,
  });
  const sent: ChatMessage = { ...msg(5), status: "sent" };

  test("goes sent → delivered → read as the other member's markers move", () => {
    expect(tickFor(sent, conv([member("me", 10, 10), member("bob", 4, 0)]), "me")).toBe("sent");
    expect(tickFor(sent, conv([member("me", 10, 10), member("bob", 5, 0)]), "me")).toBe("delivered");
    expect(tickFor(sent, conv([member("me", 10, 10), member("bob", 5, 5)]), "me")).toBe("read");
  });

  test("in a group, read only when every other member has read", () => {
    const c = conv([member("me", 10, 10), member("bob", 9, 9), member("cat", 9, 2)]);
    expect(tickFor(sent, c, "me")).toBe("delivered");
  });

  test("pending messages show the pending tick", () => {
    expect(tickFor(pending("p"), conv([member("me", 0, 0), member("bob", 0, 0)]), "me")).toBe("pending");
  });
});

describe("contiguousSeq", () => {
  test("stops before the first gap", () => {
    // We had 1–2, then our own resend was acked as 4 before 3 was fetched.
    expect(contiguousSeq(mergeMessages([], [msg(1), msg(2), msg(4)]))).toBe(2);
  });

  test("counts from the oldest loaded page, not from seq 1", () => {
    expect(contiguousSeq(mergeMessages([], [msg(51), msg(52), msg(53)]))).toBe(53);
  });

  test("ignores pending messages and handles an empty chat", () => {
    expect(contiguousSeq(mergeMessages([pending("p")], [msg(1), msg(2)]))).toBe(2);
    expect(contiguousSeq([])).toBe(0);
  });
});

describe("unreadCount", () => {
  const conv = (lastSeq: number, myRead: number): Conversation => ({
    id: "conv",
    type: "DIRECT",
    title: null,
    lastSeq,
    updatedAt: "",
    lastMessage: null,
    members: [
      { id: "me", email: "me@x", name: "me", role: "MEMBER", lastDeliveredSeq: myRead, lastReadSeq: myRead },
      { id: "bob", email: "bob@x", name: "bob", role: "MEMBER", lastDeliveredSeq: 0, lastReadSeq: 0 },
    ],
  });

  test("is the gap between the newest message and what I've read", () => {
    expect(unreadCount(conv(5, 2), "me")).toBe(3);
    expect(unreadCount(conv(5, 5), "me")).toBe(0);
  });
});
