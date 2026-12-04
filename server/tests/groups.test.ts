import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../src/db";
import { sendMsg, startServer, type TestServer } from "./helpers";

let t: TestServer;

beforeAll(async () => {
  t = await startServer();
});

afterAll(async () => {
  await t.stop();
  await prisma.$disconnect();
});

const members = async (user: Parameters<TestServer["api"]>[0], id: string) =>
  (await t.json(user, `/conversations/${id}`)).conversation.members as { id: string; role: string }[];

describe("creating groups", () => {
  test("creator is admin, others are members, and the timeline starts with 'created'", async () => {
    const [alice, bob, cat] = await Promise.all([t.register("alice"), t.register("bob"), t.register("cat")]);
    const id = await t.createGroup(alice, "Weekend", [bob, cat]);

    const { conversation } = await t.json(bob, `/conversations/${id}`);
    expect(conversation).toMatchObject({ type: "GROUP", title: "Weekend", lastSeq: 1, unreadCount: 1 });
    const roles = Object.fromEntries(conversation.members.map((m: any) => [m.id, m.role]));
    expect(roles).toEqual({ [alice.id]: "ADMIN", [bob.id]: "MEMBER", [cat.id]: "MEMBER" });

    const { messages } = await t.json(bob, `/conversations/${id}/messages`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ kind: "SYSTEM", seq: 1, senderId: alice.id, meta: { action: "created", title: "Weekend" } });
  });

  test("online members hear about the new group immediately", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const b = await t.connect(bob);
    const id = await t.createGroup(alice, "Surprise", [bob]);
    const event = await b.waitFor((e) => e.type === "message.new");
    expect(event.message).toMatchObject({ conversationId: id, kind: "SYSTEM" });
    await b.close();
  });

  test("rejects a group with nobody else in it, or with unknown users", async () => {
    const alice = await t.register("alice");
    const solo = await t.api(alice, "/conversations/group", {
      method: "POST",
      body: JSON.stringify({ title: "Me", memberIds: [alice.id] }),
    });
    expect(solo.status).toBe(400);
    const ghost = await t.api(alice, "/conversations/group", {
      method: "POST",
      body: JSON.stringify({ title: "Ghosts", memberIds: [crypto.randomUUID()] }),
    });
    expect(ghost.status).toBe(404);
  });
});

describe("messaging in groups", () => {
  test("a message reaches every member, and turns read only when all have read it", async () => {
    const [alice, bob, cat] = await Promise.all([t.register("alice"), t.register("bob"), t.register("cat")]);
    const id = await t.createGroup(alice, "Team", [bob, cat]);
    const [a, b, c] = await Promise.all([t.connect(alice), t.connect(bob), t.connect(cat)]);

    a.send(sendMsg(id, "hello team"));
    const [fromB, fromC] = await Promise.all([
      b.waitFor((e) => e.type === "message.new" && e.message.body === "hello team"),
      c.waitFor((e) => e.type === "message.new" && e.message.body === "hello team"),
    ]);
    expect(fromB.message.seq).toBe(2);
    expect(fromC.message.seq).toBe(2);

    b.send({ type: "message.read", conversationId: id, seq: 2 });
    await a.waitFor((e) => e.type === "receipt" && e.userId === bob.id && e.kind === "read");
    const after = await members(alice, id);
    const marker = (uid: string) => (after.find((m) => m.id === uid) as any).lastReadSeq;
    expect(marker(bob.id)).toBe(2);
    expect(marker(cat.id)).toBeLessThan(2); // cat hasn't read: the sender's tick stays grey

    await Promise.all([a.close(), b.close(), c.close()]);
  });
});

describe("managing members", () => {
  test("added members see the 'added' message but no earlier history", async () => {
    const [alice, bob, dan] = await Promise.all([t.register("alice"), t.register("bob"), t.register("dan")]);
    const id = await t.createGroup(alice, "Book club", [bob]);
    const a = await t.connect(alice);
    a.send(sendMsg(id, "secret from before dan"));
    await a.waitFor((e) => e.type === "message.ack");

    const d = await t.connect(dan);
    await t.json(alice, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [dan.id] }) });
    await d.waitFor((e) => e.type === "message.new" && e.message.meta?.action === "added");

    const { messages } = await t.json(dan, `/conversations/${id}/messages`);
    expect(messages.map((m: any) => m.meta?.action ?? m.body)).toEqual(["added"]);
    // Catch-up from 0 must not leak older messages either.
    const caughtUp = await t.json(dan, `/conversations/${id}/messages?after=0`);
    expect(caughtUp.messages).toHaveLength(1);

    const { conversation } = await t.json(dan, `/conversations/${id}`);
    expect(conversation.unreadCount).toBe(1);

    await Promise.all([a.close(), d.close()]);
  });

  test("only admins can add, remove or rename", async () => {
    const [alice, bob, cat] = await Promise.all([t.register("alice"), t.register("bob"), t.register("cat")]);
    const id = await t.createGroup(alice, "Rules", [bob]);

    const add = await t.api(bob, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [cat.id] }) });
    const rename = await t.api(bob, `/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ title: "Mine" }) });
    const kick = await t.api(bob, `/conversations/${id}/members/${alice.id}`, { method: "DELETE" });
    expect([add.status, rename.status, kick.status]).toEqual([403, 403, 403]);
  });

  test("outsiders cannot manage a group they are not in", async () => {
    const [alice, bob, eve] = await Promise.all([t.register("alice"), t.register("bob"), t.register("eve")]);
    const id = await t.createGroup(alice, "Private", [bob]);
    const res = await t.api(eve, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [eve.id] }) });
    expect(res.status).toBe(404);
  });

  test("a removed member is told, loses access, and can no longer send", async () => {
    const [alice, bob, cat] = await Promise.all([t.register("alice"), t.register("bob"), t.register("cat")]);
    const id = await t.createGroup(alice, "Shrinking", [bob, cat]);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);

    const res = await t.api(alice, `/conversations/${id}/members/${bob.id}`, { method: "DELETE" });
    expect(res.status).toBe(204);
    await b.waitFor((e) => e.type === "conversation.removed" && e.conversationId === id);
    const notice = await a.waitFor((e) => e.type === "message.new" && e.message.meta?.action === "removed");
    expect(notice.message.meta.userIds).toEqual([bob.id]);
    // Bob is no longer a member, so clients need his name from the message itself.
    expect(notice.message.meta.names[bob.id]).toBe("bob");

    expect((await t.api(bob, `/conversations/${id}`)).status).toBe(404);
    b.send(sendMsg(id, "can I still post?"));
    expect((await b.waitFor((e) => e.type === "error")).code).toBe("not_found");

    await Promise.all([a.close(), b.close()]);
  });

  test("when the last admin leaves, the longest-standing member becomes admin", async () => {
    const [alice, bob, cat] = await Promise.all([t.register("alice"), t.register("bob"), t.register("cat")]);
    const id = await t.createGroup(alice, "Handover", [bob, cat]);

    const res = await t.api(alice, `/conversations/${id}/members/${alice.id}`, { method: "DELETE" });
    expect(res.status).toBe(204);

    const after = await members(bob, id);
    expect(after.map((m) => m.id).sort()).toEqual([bob.id, cat.id].sort());
    expect(after.filter((m) => m.role === "ADMIN")).toHaveLength(1);

    const { messages } = await t.json(bob, `/conversations/${id}/messages`);
    expect(messages.at(-1)).toMatchObject({ kind: "SYSTEM", senderId: alice.id, meta: { action: "left" } });
  });

  test("the group is deleted when its last member leaves", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.createGroup(alice, "Fading", [bob]);
    await t.api(bob, `/conversations/${id}/members/${bob.id}`, { method: "DELETE" });
    await t.api(alice, `/conversations/${id}/members/${alice.id}`, { method: "DELETE" });
    expect(await prisma.conversation.findUnique({ where: { id } })).toBeNull();
  });

  test("renaming updates the title and tells every member", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.createGroup(alice, "Old name", [bob]);
    const b = await t.connect(bob);

    const { conversation } = await t.json(alice, `/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ title: "New name" }) });
    expect(conversation.title).toBe("New name");
    await b.waitFor((e) => e.type === "conversation.updated" && e.conversationId === id);
    await b.waitFor((e) => e.type === "message.new" && e.message.meta?.action === "renamed");
    await b.close();
  });

  test("direct chats cannot be turned into groups", async () => {
    const [alice, bob, cat] = await Promise.all([t.register("alice"), t.register("bob"), t.register("cat")]);
    const id = await t.openDirect(alice, bob);
    const res = await t.api(alice, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [cat.id] }) });
    expect(res.status).toBe(400);
  });
});
