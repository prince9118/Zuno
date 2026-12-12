import { describe, expect, test } from "bun:test";
import { applyChanges, canEdit, contiguousSeq, isMuted, sortChats, formatDuration, groupReactions, receiptsFor, snippet, toWaveform, highestSeq, lowestSeq, mergeConversation, mergeMessages, messageText, previewText, systemText, tickFor, unreadCount } from "./messages";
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
  replyToId: null,
  replyTo: null,
  editedAt: null,
  deletedAt: null,
  changeSeq: 0,
  reactions: [],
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

describe("changes to messages", () => {
  const edited = (seq: number, changeSeq: number, body: string): Message => ({ ...msg(seq), body, changeSeq });
  const bodies = (list: ChatMessage[]) => list.map((m) => m.body);

  test("a newer version replaces the one held", () => {
    const list = mergeMessages([], [msg(1), msg(2)]);
    expect(bodies(applyChanges(list, [edited(2, 1, "fixed typo")]))).toEqual(["message 1", "fixed typo"]);
  });

  test("an older version never brings old text back", () => {
    // The edit event arrived first, then a page of history fetched before it.
    let list = mergeMessages([], [edited(1, 3, "final")]);
    list = mergeMessages(list, [edited(1, 2, "earlier edit"), msg(2)]);
    expect(bodies(list)).toEqual(["final", "message 2"]);
    expect(applyChanges(list, [edited(1, 1, "first edit")])).toBe(list);
  });

  test("changes to messages that aren't loaded are ignored", () => {
    const list = mergeMessages([], [msg(5)]);
    expect(applyChanges(list, [edited(2, 1, "old message")])).toBe(list);
  });

  test("a deleted message is summarised as deleted", () => {
    expect(messageText({ body: "", attachment: null, deletedAt: "2026-01-01" })).toBe("🚫 This message was deleted");
  });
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
    joinedSeq: 0,
  });
  const conv = (members: ReturnType<typeof member>[]): Conversation => ({
    id: "conv",
    type: "GROUP",
    title: null,
    lastSeq: 10,
    lastChangeSeq: 0, pinnedAt: null, mutedUntil: null, archived: false,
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
    lastChangeSeq: 0, pinnedAt: null, mutedUntil: null, archived: false,
    updatedAt: "",
    lastMessage: null,
    members: [
      { id: "me", email: "me@x", name: "me", online: true, lastSeenAt: null, role: "MEMBER", lastDeliveredSeq: myRead, lastReadSeq: myRead, joinedSeq: 0 },
      { id: "bob", email: "bob@x", name: "bob", online: false, lastSeenAt: null, role: "MEMBER", lastDeliveredSeq: 0, lastReadSeq: 0, joinedSeq: 0 },
    ],
  });

  test("is the gap between the newest message and what I've read", () => {
    expect(unreadCount(conv(5, 2), "me")).toBe(3);
    expect(unreadCount(conv(5, 5), "me")).toBe(0);
  });
});

describe("system messages", () => {
  const members = [
    { id: "me", email: "me@x", name: "Me", online: true, lastSeenAt: null, role: "ADMIN" as const, lastDeliveredSeq: 0, lastReadSeq: 0, joinedSeq: 0 },
    { id: "bob", email: "bob@x", name: "Bob", online: false, lastSeenAt: null, role: "MEMBER" as const, lastDeliveredSeq: 0, lastReadSeq: 0, joinedSeq: 0 },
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
    const base: Conversation = { id: "c", type: "GROUP", title: "T", lastSeq: 1, lastChangeSeq: 0, pinnedAt: null, mutedUntil: null, archived: false, updatedAt: "", members, lastMessage: null };
    expect(previewText({ ...base, lastMessage: sys("bob", { action: "left", names: {} }) }, "me")).toBe("Bob left");
    expect(previewText({ ...base, lastMessage: { ...msg(2), senderId: "bob", body: "hi" } }, "me")).toBe("Bob: hi");
    expect(previewText({ ...base, type: "DIRECT", lastMessage: { ...msg(2), senderId: "bob", body: "hi" } }, "me")).toBe("hi");
  });
});

describe("mergeConversation", () => {
  const member = (id: string, read: number, extra = {}) => ({
    id, email: `${id}@x`, name: id, online: false, lastSeenAt: null, role: "MEMBER" as const,
    lastDeliveredSeq: read, lastReadSeq: read, joinedSeq: 0, ...extra,
  });
  const conv = (lastSeq: number, members: ReturnType<typeof member>[], title = "T"): Conversation => ({
    id: "c", type: "GROUP", title, lastSeq, lastChangeSeq: 0, pinnedAt: null, mutedUntil: null, archived: false, updatedAt: "", lastMessage: null, members,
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

describe("canEdit and groupReactions", () => {
  test("only your own text message, only for 15 minutes", () => {
    const m = { ...msg(1), status: "sent" as const, createdAt: new Date(0).toISOString() };
    expect(canEdit(m, "me", 14 * 60_000)).toBe(true);
    expect(canEdit(m, "me", 16 * 60_000)).toBe(false);
    expect(canEdit(m, "bob", 0)).toBe(false);
    expect(canEdit({ ...m, deletedAt: "x" }, "me", 0)).toBe(false);
  });

  test("groups reactions by emoji in first-use order", () => {
    const groups = groupReactions([
      { userId: "a", emoji: "👍" },
      { userId: "b", emoji: "😂" },
      { userId: "c", emoji: "👍" },
    ]);
    expect(groups).toEqual([
      { emoji: "👍", userIds: ["a", "c"] },
      { emoji: "😂", userIds: ["b"] },
    ]);
  });
});

describe("voice, search and seen-by helpers", () => {
  test("formatDuration rounds to whole seconds", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(59.6)).toBe("1:00");
    expect(formatDuration(75.4)).toBe("1:15");
  });

  test("a voice note is summarised with its length", () => {
    const voice = { name: "voice.webm", contentType: "audio/webm", duration: 12.2 };
    expect(messageText({ body: "", attachment: voice })).toBe("🎤 Voice message (0:12)");
    // An audio file without a recorded duration is just a file.
    expect(messageText({ body: "", attachment: { name: "song.mp3", contentType: "audio/mpeg" } })).toBe("📎 song.mp3");
  });

  test("toWaveform squeezes samples into bars scaled to the loudest", () => {
    const bars = toWaveform(Array.from({ length: 100 }, (_, i) => i / 100), 10);
    expect(bars).toHaveLength(10);
    expect(Math.max(...bars)).toBe(31);
    expect(bars[0]).toBeLessThan(bars[9]);
    expect(toWaveform([0.5, 0.25], 48)).toEqual([31, 16]);
    expect(toWaveform([])).toEqual([]);
  });

  test("snippet cuts around the first match", () => {
    const text = "We could meet at the station, or else at the old bakery near the river at eight";
    const { before, match, after } = snippet(text, "BAKERY", 10);
    expect(match).toBe("bakery");
    expect(before).toBe("…t the old ");
    expect(after.startsWith(" near the river")).toBe(true);
    expect(snippet("hello", "zzz").match).toBe("");
  });

  test("receiptsFor sorts members by how far they got, leaving out later joiners", () => {
    const m = (id: string, delivered: number, read: number, joinedSeq = 0) => ({
      id, email: `${id}@x`, name: id, online: false, lastSeenAt: null, role: "MEMBER" as const,
      lastDeliveredSeq: delivered, lastReadSeq: read, joinedSeq,
    });
    const conversation: Conversation = {
      id: "c", type: "GROUP", title: "T", lastSeq: 9, lastChangeSeq: 0, pinnedAt: null, mutedUntil: null, archived: false, updatedAt: "", lastMessage: null,
      members: [m("me", 9, 9), m("bob", 9, 5), m("cat", 5, 4), m("dan", 4, 4), m("eve", 9, 9, 6)],
    };
    const r = receiptsFor(conversation, 5, "me");
    expect(r.read.map((x) => x.id)).toEqual(["bob"]);
    expect(r.delivered.map((x) => x.id)).toEqual(["cat"]);
    expect(r.waiting.map((x) => x.id)).toEqual(["dan"]); // eve joined at 6, after message 5
  });
});

describe("pinned and muted chats", () => {
  const chat = (id: string, updatedAt: string, pinnedAt: string | null = null) => ({ id, updatedAt, pinnedAt });

  test("pinned chats come first, latest pin on top; the rest by activity", () => {
    const sorted = sortChats([
      chat("old", "2026-01-01"),
      chat("pinnedFirst", "2025-01-01", "2026-02-01"),
      chat("new", "2026-03-01"),
      chat("pinnedLast", "2025-01-01", "2026-02-05"),
    ]);
    expect(sorted.map((c) => c.id)).toEqual(["pinnedLast", "pinnedFirst", "new", "old"]);
  });

  test("muted only until mutedUntil", () => {
    const now = Date.parse("2026-06-01T12:00:00Z");
    expect(isMuted({ mutedUntil: null }, now)).toBe(false);
    expect(isMuted({ mutedUntil: "2026-06-01T13:00:00Z" }, now)).toBe(true);
    expect(isMuted({ mutedUntil: "2026-06-01T11:00:00Z" }, now)).toBe(false);
    expect(isMuted({ mutedUntil: "9999-12-31T00:00:00Z" }, now)).toBe(true);
  });
});
