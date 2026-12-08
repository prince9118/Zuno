import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prisma } from "../src/db";
import { storageEnabled } from "../src/storage";
import { sendMsg, startServer, type TestServer, type TestUser } from "./helpers";

// Uploads go to the real S3-compatible storage from docker-compose.

let t: TestServer;

// A tiny valid PNG (1×1 pixel).
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

async function requestUpload(user: TestUser, conversationId: string, file: { name: string; contentType: string; size: number }) {
  return t.api(user, "/uploads", { method: "POST", body: JSON.stringify({ conversationId, ...file }) });
}

/** Steps 1 and 2: get a presigned URL and PUT the bytes straight to storage. */
async function upload(user: TestUser, conversationId: string, bytes: Uint8Array, name = "pixel.png", contentType = "image/png") {
  const res = await requestUpload(user, conversationId, { name, contentType, size: bytes.length });
  expect(res.status).toBe(201);
  const { key, url } = (await res.json()) as { key: string; url: string };
  const put = await fetch(url, { method: "PUT", body: bytes, headers: { "content-type": contentType } });
  expect(put.status).toBe(200);
  return { key, name, contentType, size: bytes.length };
}

describe.skipIf(!storageEnabled)("images and files", () => {
  beforeAll(async () => {
    t = await startServer();
  });

  afterAll(async () => {
    await t.stop();
    await prisma.$disconnect();
  });

  test("upload, send, receive and download a photo", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);

    const attachment = { ...(await upload(alice, id, PNG)), width: 1, height: 1 };
    a.send({ ...sendMsg(id, ""), attachment });
    const ack = await a.waitFor((e) => e.type === "message.ack" || e.type === "error");
    expect(ack.type).toBe("message.ack");

    const { message } = await b.waitFor((e) => e.type === "message.new");
    expect(message.body).toBe("");
    expect(message.attachment).toMatchObject({ name: "pixel.png", contentType: "image/png", size: PNG.length, width: 1 });

    const link = await t.json(bob, `/conversations/${id}/messages/${message.id}/attachment`);
    const downloaded = new Uint8Array(await (await fetch(link.url)).arrayBuffer());
    expect(downloaded).toEqual(PNG);

    await Promise.all([a.close(), b.close()]);
  });

  test("a voice note keeps its duration and waveform and streams inline", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);
    const sound = new Uint8Array(2048).fill(7); // the bytes don't matter to the server
    const uploaded = await upload(alice, id, sound, "voice.webm", "audio/webm");

    // Out-of-range waveform values are refused.
    a.send({ ...sendMsg(id, ""), attachment: { ...uploaded, duration: 3.4, waveform: [40] } });
    expect((await a.waitFor((e) => e.type === "error")).code).toBe("bad_event");

    const attachment = { ...uploaded, duration: 3.4, waveform: [0, 12, 31, 8] };
    a.send({ ...sendMsg(id, ""), attachment });
    const { message } = await a.waitFor((e) => e.type === "message.ack");
    expect(message.attachment).toMatchObject({ contentType: "audio/webm", duration: 3.4, waveform: [0, 12, 31, 8] });

    const link = await t.json(bob, `/conversations/${id}/messages/${message.id}/attachment`);
    const res = await fetch(link.url);
    expect(res.headers.get("content-disposition")).toBeNull();
    await a.close();
  });

  test("non-image files download as attachments instead of opening in the browser", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);
    const html = new TextEncoder().encode("<script>alert(1)</script>");
    const attachment = await upload(alice, id, html, "page.html", "text/html");
    a.send({ ...sendMsg(id, "see attached"), attachment });
    const { message } = await a.waitFor((e) => e.type === "message.ack");

    const link = await t.json(bob, `/conversations/${id}/messages/${message.id}/attachment`);
    const res = await fetch(link.url);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="page.html"');
    await a.close();
  });

  test("outsiders can neither upload into a chat nor download from it", async () => {
    const [alice, bob, eve] = await Promise.all([t.register("alice"), t.register("bob"), t.register("eve")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);
    a.send({ ...sendMsg(id, ""), attachment: await upload(alice, id, PNG) });
    const { message } = await a.waitFor((e) => e.type === "message.ack");

    expect((await requestUpload(eve, id, { name: "x.png", contentType: "image/png", size: 10 })).status).toBe(404);
    expect((await t.api(eve, `/conversations/${id}/messages/${message.id}/attachment`)).status).toBe(404);
    await a.close();
  });

  test("an upload larger than the limit is refused before any URL is issued", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const res = await requestUpload(alice, id, { name: "huge.png", contentType: "image/png", size: 11 * 1024 * 1024 });
    expect(res.status).toBe(400);
  });

  test("a file bigger than declared is caught when the message is sent, and deleted", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);

    // Ask for a URL for a 10-byte file, then upload much more with it.
    const res = await requestUpload(alice, id, { name: "small.png", contentType: "image/png", size: 10 });
    const { key, url } = (await res.json()) as { key: string; url: string };
    await fetch(url, { method: "PUT", body: new Uint8Array(5000), headers: { "content-type": "image/png" } });

    a.send({ ...sendMsg(id, ""), attachment: { key, name: "small.png", contentType: "image/png", size: 10 } });
    const error = await a.waitFor((e) => e.type === "error");
    expect(error.message).toMatch(/does not match/);
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(0);
    await a.close();
  });

  test("a file uploaded with a different type than declared is refused", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);
    const res = await requestUpload(alice, id, { name: "cat.png", contentType: "image/png", size: PNG.length });
    const { key, url } = (await res.json()) as { key: string; url: string };
    await fetch(url, { method: "PUT", body: PNG, headers: { "content-type": "text/html" } });

    a.send({ ...sendMsg(id, ""), attachment: { key, name: "cat.png", contentType: "image/png", size: PNG.length } });
    expect((await a.waitFor((e) => e.type === "error")).message).toMatch(/does not match/);
    await a.close();
  });

  test("attachments must be your own upload, for this conversation, and actually uploaded", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const other = await t.openDirect(alice, await t.register("cat"));
    const [a, b] = await Promise.all([t.connect(alice), t.connect(bob)]);

    // Alice's upload for another chat.
    const elsewhere = await upload(alice, other, PNG);
    a.send({ ...sendMsg(id, ""), attachment: elsewhere });
    expect((await a.waitFor((e) => e.type === "error")).message).toBe("Invalid attachment");

    // Bob reusing Alice's key in their shared chat.
    const alices = await upload(alice, id, PNG);
    b.send({ ...sendMsg(id, ""), attachment: alices });
    expect((await b.waitFor((e) => e.type === "error")).message).toBe("Invalid attachment");

    // A key that was issued but never uploaded to.
    const res = await requestUpload(alice, id, { name: "ghost.png", contentType: "image/png", size: 10 });
    const { key } = (await res.json()) as { key: string };
    a.events = [];
    a.send({ ...sendMsg(id, ""), attachment: { key, name: "ghost.png", contentType: "image/png", size: 10 } });
    expect((await a.waitFor((e) => e.type === "error")).message).toBe("The file was not uploaded");

    await Promise.all([a.close(), b.close()]);
  });

  test("people added to a group later cannot download files sent before they joined", async () => {
    const [alice, bob, dan] = await Promise.all([t.register("alice"), t.register("bob"), t.register("dan")]);
    const id = await t.createGroup(alice, "Photos", [bob]);
    const a = await t.connect(alice);
    a.send({ ...sendMsg(id, "old photo"), attachment: await upload(alice, id, PNG) });
    const { message } = await a.waitFor((e) => e.type === "message.ack");

    await t.json(alice, `/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ userIds: [dan.id] }) });
    expect((await t.api(dan, `/conversations/${id}/messages/${message.id}/attachment`)).status).toBe(404);
    expect((await t.api(bob, `/conversations/${id}/messages/${message.id}/attachment`)).status).toBe(200);
    await a.close();
  });

  test("a message needs text or an attachment", async () => {
    const [alice, bob] = await Promise.all([t.register("alice"), t.register("bob")]);
    const id = await t.openDirect(alice, bob);
    const a = await t.connect(alice);
    a.send(sendMsg(id, "   "));
    expect((await a.waitFor((e) => e.type === "error")).message).toMatch(/text or an attachment/);
    await a.close();
  });
});
