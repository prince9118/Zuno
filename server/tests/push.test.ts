import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../src/db";
import { setPushSender, type Subscription } from "../src/push";
import { sendMsg, startServer, type TestServer, type TestUser } from "./helpers";

// There is no real push service in tests, so a fake sender records what would
// have been sent and answers with whatever status the test wants.

let t: TestServer;
let sent: { endpoint: string; payload: any }[] = [];
let statusFor: (endpoint: string) => number = () => 201;

beforeAll(async () => {
  t = await startServer();
  setPushSender(async (sub: Subscription, payload: string) => {
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    return statusFor(sub.endpoint);
  });
});

afterEach(() => {
  sent = [];
  statusFor = () => 201;
});

afterAll(async () => {
  setPushSender(null);
  await t.stop();
  await prisma.$disconnect();
});

const endpoint = () => `https://push.example.test/${crypto.randomUUID()}`;
const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };

async function subscribe(user: TestUser, url = endpoint()) {
  const res = await t.api(user, "/push/subscriptions", { method: "POST", body: JSON.stringify({ endpoint: url, keys }) });
  expect(res.status).toBe(204);
  return url;
}

/** Push is sent after the message is delivered; give it a moment. */
async function waitForPushes(count: number, ms = 2000) {
  const end = Date.now() + ms;
  while (sent.length < count && Date.now() < end) await Bun.sleep(20);
  await Bun.sleep(100); // and make sure nothing extra arrives
  return sent;
}

describe("push notifications", () => {
  test("a member with no open connection gets a notification; the sender does not", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const bobsPhone = await subscribe(bob);
    await subscribe(alice);

    const a = await t.connect(alice);
    a.send(sendMsg(id, "are you there?"));
    await a.waitFor((e) => e.type === "message.ack");

    const pushes = await waitForPushes(1);
    expect(pushes).toHaveLength(1);
    expect(pushes[0].endpoint).toBe(bobsPhone);
    expect(pushes[0].payload).toMatchObject({ title: "alice", body: "are you there?", conversationId: id, tag: id });
    await a.close();
  });

  test("a member who muted the chat is not notified", async () => {
    const [alice, bob, carol] = await Promise.all([t.register("alice"), t.register("bob"), t.register("carol")]);
    const group = await t.createGroup(alice, "Loud", [bob, carol]);
    await subscribe(bob);
    const carolsPhone = await subscribe(carol);
    const res = await t.api(bob, `/conversations/${group}/settings`, { method: "PATCH", body: JSON.stringify({ mute: "1w" }) });
    expect(res.status).toBe(200);

    const a = await t.connect(alice);
    a.send(sendMsg(group, "anyone?"));
    await a.waitFor((e) => e.type === "message.ack");
    const pushes = await waitForPushes(1);
    expect(pushes.map((p) => p.endpoint)).toEqual([carolsPhone]);
    await a.close();
  });

  test("nobody is notified when everyone has the app open", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    await subscribe(bob);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);
    a.send(sendMsg(id, "hi"));
    await b.waitFor((e) => e.type === "message.new");
    expect(await waitForPushes(1, 300)).toHaveLength(0);
    await Promise.all([a.close(), b.close()]);
  });

  test("group notifications name the group and the sender, and long text is cut", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.createGroup(alice, "Trip", [bob]);
    await subscribe(bob);
    const a = await t.connect(alice);
    a.send(sendMsg(id, "x".repeat(500)));
    await a.waitFor((e) => e.type === "message.ack");
    const [push] = await waitForPushes(1);
    expect(push.payload.title).toBe("Trip");
    expect(push.payload.body.startsWith("alice: xxx")).toBe(true);
    expect(push.payload.body.length).toBeLessThan(140);
    await a.close();
  });

  test("subscriptions the push service says are gone are deleted", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const dead = await subscribe(bob);
    const alive = await subscribe(bob);
    statusFor = (e) => (e === dead ? 410 : 201);

    const a = await t.connect(alice);
    a.send(sendMsg(id, "hello"));
    await a.waitFor((e) => e.type === "message.ack");
    await waitForPushes(2);

    const left = await prisma.pushSubscription.findMany({ where: { userId: bob.id } });
    expect(left.map((s) => s.endpoint)).toEqual([alive]);
    await a.close();
  });

  test("a browser belongs to whoever subscribed last, and unsubscribing stops notifications", async () => {
    const [alice, bob, cat] = await Promise.all([t.register("alice"), t.register("bob"), t.register("cat")]);
    const id = await t.openDirect(alice, bob);
    // Bob used this browser, then Cat logged in on it.
    const shared = await subscribe(bob);
    await subscribe(cat, shared);

    const a = await t.connect(alice);
    a.send(sendMsg(id, "for bob only"));
    await a.waitFor((e) => e.type === "message.ack");
    expect(await waitForPushes(1, 300)).toHaveLength(0);

    // Bob subscribes on another browser, then turns notifications off there.
    const mine = await subscribe(bob);
    const res = await t.api(bob, "/push/subscriptions", { method: "DELETE", body: JSON.stringify({ endpoint: mine }) });
    expect(res.status).toBe(204);
    a.send(sendMsg(id, "still nothing"));
    await a.waitFor((e) => e.type === "message.ack" && e.message.body === "still nothing");
    expect(await waitForPushes(1, 300)).toHaveLength(0);
    await a.close();
  });

  test("a push service failure does not affect sending", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    await subscribe(bob);
    statusFor = () => {
      throw new Error("push service down");
    };
    const a = await t.connect(alice);
    a.send(sendMsg(id, "works anyway"));
    const ack = await a.waitFor((e) => e.type === "message.ack");
    expect(ack.message.body).toBe("works anyway");
    await a.close();
  });

  test("subscriptions are validated", async () => {
    const alice = await t.register("alice");
    const res = await t.api(alice, "/push/subscriptions", { method: "POST", body: JSON.stringify({ endpoint: "not a url", keys }) });
    expect(res.status).toBe(400);
  });
});
