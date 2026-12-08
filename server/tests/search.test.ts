import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../src/db";
import { Client, sendMsg, startServer, type TestServer, type TestUser } from "./helpers";

let t: TestServer;

beforeAll(async () => {
  t = await startServer();
});

afterAll(async () => {
  await t.stop();
  await prisma.$disconnect();
});

async function send(client: Client, conversationId: string, body: string) {
  const event = sendMsg(conversationId, body);
  client.send(event);
  return (await client.waitFor((e) => e.type === "message.ack" && e.clientMsgId === event.clientMsgId)).message;
}

const search = async (user: TestUser, q: string, conversationId?: string) => {
  const params = new URLSearchParams({ q, ...(conversationId && { conversationId }) });
  return (await t.json(user, `/search/messages?${params}`)).messages as any[];
};

// A word no other test uses, so results only come from this test.
const word = () => `kiwi${crypto.randomUUID().slice(0, 8)}`;

describe("message search", () => {
  test("finds messages in all your chats, newest first, ignoring case", async () => {
    const [alice, bob, carol] = await Promise.all([t.register("alice"), t.register("bob"), t.register("carol")]);
    const [dm1, dm2] = await Promise.all([t.openDirect(alice, bob), t.openDirect(alice, carol)]);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);
    const w = word();

    await send(a, dm1, `buy ${w} please`);
    await send(b, dm1, "unrelated");
    await send(a, dm2, `${w.toUpperCase()} are ripe`);

    const results = await search(alice, w);
    expect(results.map((m) => m.conversationId)).toEqual([dm2, dm1]);
    expect(await search(alice, w, dm1)).toHaveLength(1);
    await Promise.all([a.close(), b.close()]);
  });

  test("never finds messages you can't read", async () => {
    const [alice, bob, eve, carol] = await Promise.all(["alice", "bob", "eve", "carol"].map((n) => t.register(n)));
    const group = await t.createGroup(alice, "Secret", [bob]);
    const a = await t.connect(alice);
    const w = word();
    await send(a, group, `before carol ${w}`);
    await t.json(alice, `/conversations/${group}/members`, { method: "POST", body: JSON.stringify({ userIds: [carol.id] }) });
    const after = await send(a, group, `after carol ${w}`);
    const gone = await send(a, group, `deleted ${w}`);
    await t.api(alice, `/conversations/${group}/messages/${gone.id}`, { method: "DELETE" });

    expect(await search(eve, w)).toEqual([]); // not a member
    expect((await search(carol, w)).map((m) => m.id)).toEqual([after.id]); // only after she joined
    expect((await search(bob, w)).map((m) => m.body)).toEqual([`after carol ${w}`, `before carol ${w}`]); // not deleted
    expect((await t.api(eve, `/search/messages?q=${w}&conversationId=${group}`)).status).toBe(404);
    await a.close();
  });

  test("% and _ are ordinary characters, and queries need two characters", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);
    const w = word();
    await send(a, id, `${w} 50% off`);
    await send(a, id, `${w} 50 percent`);

    expect((await search(alice, `${w} 50%`)).map((m) => m.body)).toEqual([`${w} 50% off`]);
    expect((await t.api(alice, "/search/messages?q=a")).status).toBe(400);
    await a.close();
  });
});

test("conversation members include when they joined, for 'seen by'", async () => {
  const [alice, bob, carol] = await Promise.all([t.register("alice"), t.register("bob"), t.register("carol")]);
  const group = await t.createGroup(alice, "Trip", [bob]);
  const a = await t.connect(alice);
  await send(a, group, "one");
  await t.json(alice, `/conversations/${group}/members`, { method: "POST", body: JSON.stringify({ userIds: [carol.id] }) });
  const { conversation } = await t.json(alice, `/conversations/${group}`);
  const joined = Object.fromEntries(conversation.members.map((m: any) => [m.name, m.joinedSeq]));
  // Seq 1 is "created the group", 2 is "one", 3 is "added Carol".
  expect(joined).toEqual({ alice: 0, bob: 0, carol: 2 });
  await a.close();
});
