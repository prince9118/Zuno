import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../src/db";
import { startServer, type TestServer, type TestUser } from "./helpers";

let t: TestServer;

beforeAll(async () => {
  t = await startServer();
});

afterAll(async () => {
  await t.stop();
  await prisma.$disconnect();
});

const settings = (user: TestUser, id: string, body: object) =>
  t.api(user, `/conversations/${id}/settings`, { method: "PATCH", body: JSON.stringify(body) });
const summary = async (user: TestUser, id: string) => (await t.json(user, `/conversations/${id}`)).conversation;

describe("pin, mute and archive", () => {
  test("are each member's own: the other member's view does not change", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);

    expect((await settings(alice, id, { pinned: true, mute: "8h" })).status).toBe(200);
    const mine = await summary(alice, id);
    expect(mine.pinnedAt).not.toBeNull();
    const hours = (new Date(mine.mutedUntil).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThanOrEqual(8);

    expect(await summary(bob, id)).toMatchObject({ pinnedAt: null, mutedUntil: null, archived: false });

    await settings(alice, id, { mute: null, pinned: false });
    expect(await summary(alice, id)).toMatchObject({ pinnedAt: null, mutedUntil: null });
  });

  test("muting always lasts; archiving unpins", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    await settings(alice, id, { pinned: true, mute: "always" });
    await settings(alice, id, { archived: true });
    const s = await summary(alice, id);
    expect(s).toMatchObject({ archived: true, pinnedAt: null });
    expect(new Date(s.mutedUntil).getUTCFullYear()).toBe(9999);
  });

  test("at most 3 pinned chats", async () => {
    const [alice, ...others] = await Promise.all(["alice", "b", "c", "d", "e"].map((n) => t.register(n)));
    const ids = await Promise.all(others.map((o) => t.openDirect(alice, o)));
    for (const id of ids.slice(0, 3)) expect((await settings(alice, id, { pinned: true })).status).toBe(200);
    const fourth = await settings(alice, ids[3], { pinned: true });
    expect(fourth.status).toBe(400);
    // Pinning one that is already pinned is fine (it moves to the top).
    expect((await settings(alice, ids[0], { pinned: true })).status).toBe(200);
  });

  test("only members can change them, and an empty change is rejected", async () => {
    const [alice, bob, eve] = await Promise.all([t.register("alice"), t.register("bob"), t.register("eve")]);
    const id = await t.openDirect(alice, bob);
    expect((await settings(eve, id, { pinned: true })).status).toBe(404);
    expect((await settings(alice, id, {})).status).toBe(400);
    expect((await settings(alice, id, { mute: "forever-ish" })).status).toBe(400);
  });

  test("your other tabs hear about it", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const [otherTab, b] = await Promise.all([t.connect(alice), t.connect(bob)]);
    await settings(alice, id, { archived: true });
    await otherTab.waitFor((e) => e.type === "conversation.updated" && e.conversationId === id);
    await Bun.sleep(150);
    expect(b.events.some((e: any) => e.type === "conversation.updated")).toBe(false);
    await Promise.all([otherTab.close(), b.close()]);
  });
});
