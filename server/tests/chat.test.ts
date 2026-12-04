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

describe("direct conversations", () => {
  test("opening a DM twice, from either side, returns the same conversation", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const [first, second] = await Promise.all([t.openDirect(alice, bob), t.openDirect(bob, alice)]);
    expect(first).toBe(second);
  });

  test("non-members cannot read a conversation", async () => {
    const [alice, bob, eve] = await Promise.all([t.register("alice"), t.register("bob"), t.register("eve")]);
    const id = await t.openDirect(alice, bob);
    expect((await t.api(eve, `/conversations/${id}`)).status).toBe(404);
    expect((await t.api(eve, `/conversations/${id}/messages`)).status).toBe(404);
  });
});

describe("messaging over WebSocket", () => {
  test("unauthenticated sockets are closed", async () => {
    const ws = new WebSocket(t.wsUrl);
    await new Promise((r) => (ws.onopen = r));
    const closed = new Promise<CloseEvent>((r) => (ws.onclose = r));
    ws.send(JSON.stringify({ type: "typing", conversationId: crypto.randomUUID() }));
    expect((await closed).code).toBe(4001);
  });

  test("ping is answered with pong", async () => {
    const c = await t.connect(await t.register("pinger"));
    c.send({ type: "ping" });
    await c.waitFor((e) => e.type === "pong");
    c.close();
  });

  test("a sent message is acked to the sender and delivered to the recipient", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);

    const event = sendMsg(id, "hi bob");
    a.send(event);

    const ack = await a.waitFor((e) => e.type === "message.ack");
    expect(ack.clientMsgId).toBe(event.clientMsgId);
    expect(ack.message.seq).toBe(1);

    const received = await b.waitFor((e) => e.type === "message.new");
    expect(received.message).toMatchObject({ body: "hi bob", senderId: alice.id, seq: 1 });

    a.close();
    b.close();
  });

  test("retrying with the same clientMsgId does not store or deliver a duplicate", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);

    const event = sendMsg(id, "only once");
    a.send(event);
    a.send(event);
    await a.waitFor((e) => e.type === "message.ack" && a.events.filter((x) => x.type === "message.ack").length === 2);

    const acks = a.events.filter((e) => e.type === "message.ack");
    expect(acks[0].message.id).toBe(acks[1].message.id);
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(1);

    await Bun.sleep(100);
    expect(b.events.filter((e) => e.type === "message.new")).toHaveLength(1);

    a.close();
    b.close();
  });

  test("messages sent quickly keep their order", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);

    for (let i = 1; i <= 10; i++) a.send(sendMsg(id, `msg ${i}`));
    await a.waitFor((e) => e.type === "message.ack" && e.message.seq === 10);

    const res = await t.api(alice, `/conversations/${id}/messages`);
    const { messages } = (await res.json()) as { messages: { seq: number; body: string }[] };
    expect(messages.map((m) => m.body)).toEqual(Array.from({ length: 10 }, (_, i) => `msg ${i + 1}`));
    expect(messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    a.close();
  });

  test("delivered and read receipts reach the sender and update unread count", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);

    a.send(sendMsg(id, "one"));
    a.send(sendMsg(id, "two"));
    await b.waitFor((e) => e.type === "message.new" && e.message.seq === 2);

    const before = (await (await t.api(bob, `/conversations/${id}`)).json()) as any;
    expect(before.conversation.unreadCount).toBe(2);

    b.send({ type: "message.delivered", conversationId: id, seq: 2 });
    const delivered = await a.waitFor((e) => e.type === "receipt" && e.kind === "delivered");
    expect(delivered).toMatchObject({ userId: bob.id, seq: 2 });

    b.send({ type: "message.read", conversationId: id, seq: 2 });
    const read = await a.waitFor((e) => e.type === "receipt" && e.kind === "read");
    expect(read).toMatchObject({ userId: bob.id, seq: 2 });

    const after = (await (await t.api(bob, `/conversations/${id}`)).json()) as any;
    expect(after.conversation.unreadCount).toBe(0);

    a.close();
    b.close();
  });

  test("an outsider cannot send into someone else's conversation", async () => {
    const [alice, bob, eve] = await Promise.all([t.register("alice"), t.register("bob"), t.register("eve")]);
    const id = await t.openDirect(alice, bob);
    const e = await t.connect(eve);

    const event = sendMsg(id, "let me in");
    e.send(event);
    const error = await e.waitFor((x) => x.type === "error");
    expect(error).toMatchObject({ code: "not_found", ref: event.clientMsgId });
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(0);

    e.close();
  });
});

describe("history pagination", () => {
  test("before pages backwards, after catches up from a known seq", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);
    for (let i = 1; i <= 7; i++) a.send(sendMsg(id, `m${i}`));
    await a.waitFor((e) => e.type === "message.ack" && e.message.seq === 7);
    a.close();

    const seqs = async (q: string) =>
      ((await (await t.api(bob, `/conversations/${id}/messages?${q}`)).json()) as any).messages.map((m: any) => m.seq);

    expect(await seqs("limit=3")).toEqual([5, 6, 7]);
    expect(await seqs("limit=3&before=5")).toEqual([2, 3, 4]);
    expect(await seqs("after=4")).toEqual([5, 6, 7]);
  });
});
