import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app";
import { createHub } from "../src/realtime/hub";
import { attachRealtime } from "../src/realtime/server";

// Shared setup for end-to-end tests: a real HTTP server on a random port, real
// WebSocket clients and the real Postgres from docker-compose.

export type TestUser = { id: string; token: string; name: string };

/**
 * Starts a complete server instance with its own Hub. Pass redisUrl to start
 * several instances that share Redis, like a real multi-instance deployment.
 */
export async function startServer(options: { offlineGraceMs?: number; redisUrl?: string } = {}) {
  const hub = await createHub(options);
  const server = createServer(createApp(hub));
  attachRealtime(server, hub);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const host = `localhost:${(server.address() as AddressInfo).port}`;

  const t = {
    wsUrl: `ws://${host}/ws`,

    hub,

    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await hub.close();
    },

    async register(name: string): Promise<TestUser> {
      const res = await fetch(`http://${host}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: `${name}-${crypto.randomUUID()}@test.zuno`, password: "password123", name }),
      });
      const body = (await res.json()) as { user: { id: string }; token: string };
      return { id: body.user.id, token: body.token, name };
    },

    api(user: TestUser, path: string, init: RequestInit = {}) {
      return fetch(`http://${host}/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${user.token}`, ...init.headers },
      });
    },

    async json<T = any>(user: TestUser, path: string, init: RequestInit = {}): Promise<T> {
      const res = await t.api(user, path, init);
      if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
    },

    async openDirect(a: TestUser, b: TestUser): Promise<string> {
      const body = await t.json(a, "/conversations/direct", { method: "POST", body: JSON.stringify({ userId: b.id }) });
      return body.conversation.id;
    },

    async createGroup(creator: TestUser, title: string, members: TestUser[]): Promise<string> {
      const body = await t.json(creator, "/conversations/group", {
        method: "POST",
        body: JSON.stringify({ title, memberIds: members.map((m) => m.id) }),
      });
      return body.conversation.id;
    },

    connect: (user: TestUser) => Client.connect(t.wsUrl, user),
  };
  return t;
}

export type TestServer = Awaited<ReturnType<typeof startServer>>;

/** A WebSocket client that records every event, so tests can wait for one. */
export class Client {
  events: any[] = [];
  private waiters: { match: (e: any) => boolean; resolve: (e: any) => void }[] = [];

  private constructor(private ws: WebSocket) {
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data));
      this.events.push(e);
      this.waiters = this.waiters.filter((w) => (w.match(e) ? (w.resolve(e), false) : true));
    };
  }

  static async connect(url: string, user: TestUser) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    const client = new Client(ws);
    client.send({ type: "auth", token: user.token });
    await client.waitFor((e) => e.type === "auth.ok");
    return client;
  }

  send(event: object) {
    this.ws.send(JSON.stringify(event));
  }

  waitFor(match: (e: any) => boolean, timeoutMs = 2000): Promise<any> {
    const seen = this.events.find(match);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      this.waiters.push({ match, resolve });
      setTimeout(() => reject(new Error("Timed out waiting for event")), timeoutMs);
    });
  }

  close() {
    this.ws.close();
    return new Promise<void>((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) return resolve();
      this.ws.addEventListener("close", () => resolve(), { once: true });
    });
  }
}

export const sendMsg = (conversationId: string, body: string, clientMsgId: string = crypto.randomUUID()) => ({
  type: "message.send",
  conversationId,
  clientMsgId,
  body,
});
