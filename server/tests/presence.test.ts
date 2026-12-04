import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../src/db";
import { startServer, type TestServer } from "./helpers";

const GRACE_MS = 300;
let t: TestServer;

beforeAll(async () => {
  t = await startServer({ offlineGraceMs: GRACE_MS });
});

afterAll(async () => {
  await t.stop();
  await prisma.$disconnect();
});

const presenceOf = (events: any[], userId: string) => events.filter((e) => e.type === "presence" && e.userId === userId);

describe("presence", () => {
  test("contacts see you come online and go offline with a last-seen time", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    await t.openDirect(alice, bob);
    const b = await t.connect(bob);

    const a = await t.connect(alice);
    expect(await b.waitFor((e) => e.type === "presence" && e.userId === alice.id)).toMatchObject({ online: true });

    const before = Date.now();
    await a.close();
    const offline = await b.waitFor((e) => e.type === "presence" && e.userId === alice.id && !e.online, GRACE_MS + 2000);
    expect(new Date(offline.lastSeenAt).getTime()).toBeGreaterThanOrEqual(before - 1000);

    // The chat summary agrees.
    const { conversation } = await t.json(bob, `/conversations/${(await t.openDirect(bob, alice))}`);
    const member = conversation.members.find((m: any) => m.id === alice.id);
    expect(member.online).toBe(false);
    expect(member.lastSeenAt).toBe(offline.lastSeenAt);

    await b.close();
  });

  test("reconnecting within the grace period (a page refresh) is invisible to others", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    await t.openDirect(alice, bob);
    const b = await t.connect(bob);
    const a1 = await t.connect(alice);
    await b.waitFor((e) => e.type === "presence" && e.userId === alice.id && e.online);

    await a1.close();
    const a2 = await t.connect(alice);
    await Bun.sleep(GRACE_MS + 300);

    expect(presenceOf(b.events, alice.id).map((e) => e.online)).toEqual([true]);
    await Promise.all([a2.close(), b.close()]);
  });

  test("a second tab does not announce anything; closing one of two tabs keeps you online", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    await t.openDirect(alice, bob);
    const b = await t.connect(bob);
    const tab1 = await t.connect(alice);
    const tab2 = await t.connect(alice);
    await tab1.close();
    await Bun.sleep(GRACE_MS + 300);

    expect(presenceOf(b.events, alice.id).map((e) => e.online)).toEqual([true]);
    await Promise.all([tab2.close(), b.close()]);
  });

  test("people you share no conversation with are not told", async () => {
    const [alice, stranger] = await Promise.all([t.register("alice"), t.register("stranger")]);
    const s = await t.connect(stranger);
    const a = await t.connect(alice);
    await Bun.sleep(200);
    expect(presenceOf(s.events, alice.id)).toHaveLength(0);
    await Promise.all([a.close(), s.close()]);
  });

  test("online members show as online in conversation summaries", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const b = await t.connect(bob);
    const { conversation } = await t.json(alice, `/conversations/${id}`);
    expect(conversation.members.find((m: any) => m.id === bob.id).online).toBe(true);
    await b.close();
  });
});
