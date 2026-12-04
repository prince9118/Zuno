import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../src/db";
import { sendMsg, startServer, type TestServer } from "./helpers";

// Two complete server instances in one process, sharing nothing but Postgres
// and Redis: what a deployment behind a load balancer looks like. Users are
// deliberately connected to different instances.

const redisUrl = process.env.REDIS_URL;
const GRACE_MS = 300;
let a: TestServer;
let b: TestServer;

describe.skipIf(!redisUrl)("several server instances (Redis)", () => {
  beforeAll(async () => {
    [a, b] = await Promise.all([
      startServer({ redisUrl, offlineGraceMs: GRACE_MS }),
      startServer({ redisUrl, offlineGraceMs: GRACE_MS }),
    ]);
  });

  afterAll(async () => {
    await Promise.all([a.stop(), b.stop()]);
    await prisma.$disconnect();
  });

  test("a message sent on instance A reaches a recipient on instance B", async () => {
    const [alice, bob] = await Promise.all([a.register("alice"), a.register("bob")]);
    const id = await a.openDirect(alice, bob);
    const [onA, onB] = await Promise.all([a.connect(alice), b.connect(bob)]);

    onA.send(sendMsg(id, "across instances"));
    await onA.waitFor((e) => e.type === "message.ack");
    const got = await onB.waitFor((e) => e.type === "message.new");
    expect(got.message).toMatchObject({ body: "across instances", senderId: alice.id, seq: 1 });

    // Receipts travel back the other way.
    onB.send({ type: "message.read", conversationId: id, seq: 1 });
    expect(await onA.waitFor((e) => e.type === "receipt" && e.kind === "read")).toMatchObject({ userId: bob.id, seq: 1 });

    // So does typing.
    onB.send({ type: "typing", conversationId: id });
    await onA.waitFor((e) => e.type === "typing" && e.userId === bob.id);

    await Promise.all([onA.close(), onB.close()]);
  });

  test("one user with tabs on both instances gets messages in both, and the sender's other tab too", async () => {
    const [alice, bob] = await Promise.all([a.register("alice"), a.register("bob")]);
    const id = await a.openDirect(alice, bob);
    const [aliceA, aliceB, bobB] = await Promise.all([a.connect(alice), b.connect(alice), b.connect(bob)]);

    bobB.send(sendMsg(id, "to both tabs"));
    await Promise.all([
      aliceA.waitFor((e) => e.type === "message.new" && e.message.body === "to both tabs"),
      aliceB.waitFor((e) => e.type === "message.new" && e.message.body === "to both tabs"),
    ]);

    aliceA.send(sendMsg(id, "from tab A"));
    // Alice's tab on B sees her own message; the sending tab gets an ack, not a copy.
    await aliceB.waitFor((e) => e.type === "message.new" && e.message.body === "from tab A");
    await aliceA.waitFor((e) => e.type === "message.ack");
    expect(aliceA.events.filter((e) => e.type === "message.new" && e.message.body === "from tab A")).toHaveLength(0);

    await Promise.all([aliceA.close(), aliceB.close(), bobB.close()]);
  });

  test("presence is shared: online and offline are seen across instances", async () => {
    const [alice, bob] = await Promise.all([a.register("alice"), a.register("bob")]);
    const id = await a.openDirect(alice, bob);
    const onA = await a.connect(alice);

    const onB = await b.connect(bob);
    await onA.waitFor((e) => e.type === "presence" && e.userId === bob.id && e.online);
    // Instance A answers for a user connected only to B.
    const { conversation } = await a.json(alice, `/conversations/${id}`);
    expect(conversation.members.find((m: any) => m.id === bob.id).online).toBe(true);

    await onB.close();
    const offline = await onA.waitFor((e) => e.type === "presence" && e.userId === bob.id && !e.online, GRACE_MS + 2000);
    expect(offline.lastSeenAt).toBeTruthy();

    await onA.close();
  });

  test("closing a tab on one instance while another tab is open elsewhere keeps the user online", async () => {
    const [alice, bob] = await Promise.all([a.register("alice"), a.register("bob")]);
    await a.openDirect(alice, bob);
    const watcher = await a.connect(alice);
    const bobA = await a.connect(bob);
    const bobB = await b.connect(bob);
    await bobA.close();
    await Bun.sleep(GRACE_MS + 300);

    const updates = watcher.events.filter((e) => e.type === "presence" && e.userId === bob.id).map((e) => e.online);
    expect(updates).toEqual([true]);
    await Promise.all([watcher.close(), bobB.close()]);
  });

  test("connecting to both instances at the same moment announces online exactly once", async () => {
    const [alice, bob] = await Promise.all([a.register("alice"), a.register("bob")]);
    await a.openDirect(alice, bob);
    const watcher = await a.connect(alice);

    // Both instances add Bob's first connection concurrently. The atomic Redis
    // script means only one of them sees "this is his first connection".
    const [bobA, bobB] = await Promise.all([a.connect(bob), b.connect(bob)]);
    await Bun.sleep(300);
    expect(watcher.events.filter((e) => e.type === "presence" && e.userId === bob.id)).toHaveLength(1);

    await Promise.all([watcher.close(), bobA.close(), bobB.close()]);
  });

  test("a group change made through instance A reaches members connected to B", async () => {
    const [alice, bob, cat] = await Promise.all([a.register("alice"), a.register("bob"), a.register("cat")]);
    const id = await a.createGroup(alice, "Distributed", [bob]);
    const bobB = await b.connect(bob);

    await a.json(alice, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [cat.id] }) });
    await bobB.waitFor((e) => e.type === "conversation.updated" && e.conversationId === id);
    await bobB.waitFor((e) => e.type === "message.new" && e.message.meta?.action === "added");
    await bobB.close();
  });
});
