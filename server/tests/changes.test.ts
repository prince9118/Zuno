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

/** Sends a message over the socket and returns the stored message from the ack. */
async function send(client: Client, conversationId: string, body: string, extra: object = {}) {
  const event = { ...sendMsg(conversationId, body), ...extra };
  client.send(event);
  const ack = await client.waitFor((e) => e.type === "message.ack" && e.clientMsgId === event.clientMsgId);
  return ack.message;
}

async function pair() {
  const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
  const id = await t.openDirect(alice, bob);
  const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);
  return { alice, bob, id, a, b, close: () => Promise.all([a.close(), b.close()]) };
}

/** A response body, untyped: these tests check its shape themselves. */
const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

const edit = (user: TestUser, id: string, messageId: string, body: string) =>
  t.api(user, `/conversations/${id}/messages/${messageId}`, { method: "PATCH", body: JSON.stringify({ body }) });
const remove = (user: TestUser, id: string, messageId: string) =>
  t.api(user, `/conversations/${id}/messages/${messageId}`, { method: "DELETE" });
const react = (user: TestUser, id: string, messageId: string, emoji: string | null) =>
  t.api(user, `/conversations/${id}/messages/${messageId}/reaction`, {
    method: emoji ? "PUT" : "DELETE",
    ...(emoji && { body: JSON.stringify({ emoji }) }),
  });

describe("replies", () => {
  test("a reply carries a preview of the message it answers", async () => {
    const { id, a, b, close } = await pair();
    const original = await send(a, id, "dinner at 8?");
    const reply = await send(b, id, "yes!", { replyToId: original.id });
    expect(reply.replyToId).toBe(original.id);
    expect(reply.replyTo).toMatchObject({ id: original.id, body: "dinner at 8?" });
    const received = await a.waitFor((e) => e.type === "message.new" && e.message.id === reply.id);
    expect(received.message.replyTo.body).toBe("dinner at 8?");
    await close();
  });

  test("you can't reply to a message from another conversation", async () => {
    const { id, a, close } = await pair();
    const other = await pair();
    const elsewhere = await send(other.a, other.id, "secret");
    const event = { ...sendMsg(id, "quoting you"), replyToId: elsewhere.id };
    a.send(event);
    const error = await a.waitFor((e) => e.type === "error" && e.ref === event.clientMsgId);
    expect(error.code).toBe("not_found");
    await Promise.all([close(), other.close()]);
  });

  test("someone added later doesn't see the quoted text of older messages", async () => {
    const [alice, bob, carol] = await Promise.all([t.register("alice"), t.register("bob"), t.register("carol")]);
    const id = await t.createGroup(alice, "Trip", [bob]);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);
    const before = await send(a, id, "only for the two of us");
    await t.json(alice, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [carol.id] }) });
    await send(b, id, "agreed", { replyToId: before.id });

    const { messages } = await t.json(carol, `/conversations/${id}/messages`);
    const reply = messages.find((m: any) => m.body === "agreed");
    expect(reply.replyTo).toMatchObject({ unavailable: true, body: "" });
    // Bob, who was there, still sees it.
    const forBob = (await t.json(bob, `/conversations/${id}/messages`)).messages.find((m: any) => m.body === "agreed");
    expect(forBob.replyTo.body).toBe("only for the two of us");
    await Promise.all([a.close(), b.close()]);
  });
});

test("changes to older history aren't sent to someone added later", async () => {
  const [alice, bob, carol] = await Promise.all([t.register("alice"), t.register("bob"), t.register("carol")]);
  const id = await t.createGroup(alice, "Plans", [bob]);
  const a = await t.connect(alice);
  const old = await send(a, id, "before carol");
  await t.json(alice, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [carol.id] }) });
  const c = await t.connect(carol);

  await edit(alice, id, old.id, "still before carol");
  await Bun.sleep(100);
  expect(c.events.some((e) => e.type === "message.updated")).toBe(false);

  // Her catch-up finds nothing to show, but tells her how far it has checked.
  const changes = await t.json(carol, `/conversations/${id}/messages?changedAfter=0`);
  expect(changes).toEqual({ messages: [], lastChangeSeq: 1 });
  await Promise.all([a.close(), c.close()]);
});

describe("editing", () => {
  test("the sender can edit; everyone gets the new text with a change number", async () => {
    const { alice, id, a, b, close } = await pair();
    const message = await send(a, id, "see you at 7");
    const res = await edit(alice, id, message.id, "see you at 8");
    expect(res.status).toBe(200);
    const { message: edited } = await json(res);
    expect(edited).toMatchObject({ body: "see you at 8", changeSeq: 1 });
    expect(edited.editedAt).not.toBeNull();

    const update = await b.waitFor((e) => e.type === "message.updated");
    expect(update.message).toMatchObject({ id: message.id, body: "see you at 8", changeSeq: 1 });
    await close();
  });

  test("only the sender, and only for 15 minutes", async () => {
    const { alice, bob, id, a, close } = await pair();
    const message = await send(a, id, "hello");
    expect((await edit(bob, id, message.id, "hijacked")).status).toBe(403);

    await prisma.message.update({ where: { id: message.id }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    expect((await edit(alice, id, message.id, "too late")).status).toBe(403);
    await close();
  });

  test("an edit that changes nothing uses no change number and tells no one", async () => {
    const { alice, id, a, b, close } = await pair();
    const message = await send(a, id, "same");
    const { message: after } = await json(edit(alice, id, message.id, "same"));
    expect(after.changeSeq).toBe(0);
    await Bun.sleep(100);
    expect(b.events.some((e) => e.type === "message.updated")).toBe(false);
    await close();
  });
});

describe("deleting", () => {
  test("deleting for everyone keeps a placeholder and clears text and reactions", async () => {
    const { alice, bob, id, a, b, close } = await pair();
    const message = await send(a, id, "oops, wrong chat");
    await react(bob, id, message.id, "😂");

    const res = await remove(alice, id, message.id);
    expect(res.status).toBe(200);
    const { message: deleted } = await json(res);
    expect(deleted).toMatchObject({ body: "", attachment: null, reactions: [], seq: message.seq });
    expect(deleted.deletedAt).not.toBeNull();
    await b.waitFor((e) => e.type === "message.updated" && e.message.deletedAt);

    // A deleted message can't be edited, reacted to or replied to.
    expect((await edit(alice, id, message.id, "back")).status).toBe(400);
    expect((await react(bob, id, message.id, "👍")).status).toBe(400);
    const event = { ...sendMsg(id, "what was that?"), replyToId: message.id };
    b.send(event);
    expect((await b.waitFor((e) => e.type === "error" && e.ref === event.clientMsgId)).code).toBe("bad_request");
    await close();
  });

  test("you can't delete someone else's message", async () => {
    const { bob, id, a, close } = await pair();
    const message = await send(a, id, "mine");
    expect((await remove(bob, id, message.id)).status).toBe(403);
    await close();
  });
});

describe("reactions", () => {
  test("one reaction per person: reacting again replaces it, and it can be removed", async () => {
    const { alice, bob, id, a, close } = await pair();
    const message = await send(a, id, "we won!");

    await react(bob, id, message.id, "👍");
    let { message: m } = await json(react(alice, id, message.id, "🎉"));
    expect(m.reactions).toEqual([
      { userId: bob.id, emoji: "👍" },
      { userId: alice.id, emoji: "🎉" },
    ]);

    ({ message: m } = await json(react(bob, id, message.id, "❤️")));
    expect(m.reactions).toContainEqual({ userId: bob.id, emoji: "❤️" });
    expect(m.reactions).toHaveLength(2);

    ({ message: m } = await json(react(bob, id, message.id, null)));
    expect(m.reactions).toEqual([{ userId: alice.id, emoji: "🎉" }]);
    expect(m.changeSeq).toBe(4);
    await close();
  });

  test("non-members can't react", async () => {
    const { id, a, close } = await pair();
    const eve = await t.register("eve");
    const message = await send(a, id, "private");
    expect((await react(eve, id, message.id, "👀")).status).toBe(404);
    await close();
  });
});

describe("catching up on changes", () => {
  test("changedAfter returns what changed while you were away, in the order it changed", async () => {
    const { alice, bob, id, a, close } = await pair();
    const first = await send(a, id, "one");
    const second = await send(a, id, "two");
    await send(a, id, "three (never changed)");

    await react(bob, id, second.id, "👍"); // change 1
    await edit(alice, id, first.id, "one, edited"); // change 2
    await remove(alice, id, second.id); // change 3

    const all = (await t.json(bob, `/conversations/${id}/messages?changedAfter=0`)).messages;
    // Each message once, in its latest state, ordered by its last change.
    expect(all.map((m: any) => [m.body, m.changeSeq])).toEqual([
      ["one, edited", 2],
      ["", 3],
    ]);

    const since2 = await t.json(bob, `/conversations/${id}/messages?changedAfter=2`);
    expect(since2.messages.map((m: any) => m.id)).toEqual([second.id]);
    expect(since2.lastChangeSeq).toBe(3);

    const conversation = (await t.json(bob, `/conversations/${id}`)).conversation;
    expect(conversation.lastChangeSeq).toBe(3);

    expect((await t.api(bob, `/conversations/${id}/messages?after=0&changedAfter=0`)).status).toBe(400);
    await close();
  });
});
