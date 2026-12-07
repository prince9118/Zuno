import { describe, expect, test } from "bun:test";
import { contiguousSeq, highestSeq, lowestSeq, mergeConversation, mergeMessages, messageText, previewText, systemText, tickFor, unreadCount } from "./messages";
import type { ChatMessage, Conversation, Message } from "./types";

const msg = (seq: number, clientMsgId = `c${seq}`): Message => ({
  id: `m${seq}`,
  conversationId: "conv",
  senderId: "me",
  seq,
  clientMsgId,
  kind: "TEXT",
  body: `message ${seq}`,
  attachment: null,
  meta: null,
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
    online: false,
    lastSeenAt: null,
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
      { id: "me", email: "me@x", name: "me", online: true, lastSeenAt: null, role: "MEMBER", lastDeliveredSeq: myRead, lastReadSeq: myRead },
      { id: "bob", email: "bob@x", name: "bob", online: false, lastSeenAt: null, role: "MEMBER", lastDeliveredSeq: 0, lastReadSeq: 0 },
    ],
  });

  test("is the gap between the newest message and what I've read", () => {
    expect(unreadCount(conv(5, 2), "me")).toBe(3);
    expect(unreadCount(conv(5, 5), "me")).toBe(0);
  });
});

describe("system messages", () => {
  const members = [
    { id: "me", email: "me@x", name: "Me", online: true, lastSeenAt: null, role: "ADMIN" as const, lastDeliveredSeq: 0, lastReadSeq: 0 },
    { id: "bob", email: "bob@x", name: "Bob", online: false, lastSeenAt: null, role: "MEMBER" as const, lastDeliveredSeq: 0, lastReadSeq: 0 },
  ];
  const sys = (senderId: string, meta: any): Message & { meta: any } => ({ ...msg(1), senderId, kind: "SYSTEM", meta });

  test("uses You for yourself and current names for members", () => {
    expect(systemText(sys("me", { action: "added", userIds: ["bob"], names: {} }), members, "me")).toBe("You added Bob");
    expect(systemText(sys("bob", { action: "renamed", title: "Trip", names: {} }), members, "me")).toBe('Bob renamed the group to "Trip"');
  });

  test("falls back to the snapshot for people no longer in the chat", () => {
    const meta = { action: "removed", userIds: ["cat", "dan"], names: { cat: "Cat", dan: "Dan" } };
    expect(systemText(sys("me", meta), members, "me")).toBe("You removed Cat and Dan");
    expect(systemText(sys("eve", { action: "left", names: { eve: "Eve" } }), members, "me")).toBe("Eve left");
  });

  test("chat list previews show system text, and sender names in groups", () => {
    const base: Conversation = { id: "c", type: "GROUP", title: "T", lastSeq: 1, updatedAt: "", members, lastMessage: null };
    expect(previewText({ ...base, lastMessage: sys("bob", { action: "left", names: {} }) }, "me")).toBe("Bob left");
    expect(previewText({ ...base, lastMessage: { ...msg(2), senderId: "bob", body: "hi" } }, "me")).toBe("Bob: hi");
    expect(previewText({ ...base, type: "DIRECT", lastMessage: { ...msg(2), senderId: "bob", body: "hi" } }, "me")).toBe("hi");
  });
});

describe("mergeConversation", () => {
  const member = (id: string, read: number, extra = {}) => ({
    id, email: `${id}@x`, name: id, online: false, lastSeenAt: null, role: "MEMBER" as const,
    lastDeliveredSeq: read, lastReadSeq: read, ...extra,
  });
  const conv = (lastSeq: number, members: ReturnType<typeof member>[], title = "T"): Conversation => ({
    id: "c", type: "GROUP", title, lastSeq, updatedAt: "", lastMessage: null, members,
  });

  test("an older snapshot cannot move read markers backwards (no unread badge on an open chat)", () => {
    const local = conv(5, [member("me", 5)]);
    const staleSnapshot = conv(5, [member("me", 4)]);
    expect(unreadCount(mergeConversation(local, staleSnapshot), "me")).toBe(0);
  });

  test("the snapshot still wins for title, members and presence", () => {
    const local = conv(5, [member("me", 5), member("bob", 2)], "Old");
    const snapshot = conv(6, [member("me", 3), member("cat", 0, { online: true })], "New");
    const merged = mergeConversation(local, snapshot);
    expect(merged.title).toBe("New");
    expect(merged.lastSeq).toBe(6);
    expect(merged.members.map((m) => m.id)).toEqual(["me", "cat"]);
    expect(merged.members[0].lastReadSeq).toBe(5);
    expect(merged.members[1].online).toBe(true);
  });
});

describe("messageText", () => {
  const photo = { key: "k", name: "cat.png", contentType: "image/png", size: 10 };
  const pdf = { key: "k", name: "report.pdf", contentType: "application/pdf", size: 10 };
  test("labels photos and files, keeping a caption", () => {
    expect(messageText({ body: "hi", attachment: null })).toBe("hi");
    expect(messageText({ body: "", attachment: photo })).toBe("📷 Photo");
    expect(messageText({ body: "look", attachment: photo })).toBe("📷 look");
    expect(messageText({ body: "see this", attachment: pdf })).toBe("📎 report.pdf");
    expect(messageText({ body: "", attachment: pdf })).toBe("📎 report.pdf");
  });
});
