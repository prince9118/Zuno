import { notifyOfflineMembers } from "../services/push";
import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { verifyToken } from "../auth";
import { HttpError } from "../errors";
import { getMemberIds } from "../services/conversations";
import { markReceipt, sendMessage } from "../services/messages";
import type { Hub } from "./hub";
import { clientEvent, type ClientEvent } from "./protocol";

const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 30_000;
const MAX_FRAME_BYTES = 16 * 1024;

// Token bucket: a burst of 20 events, refilled at 10 per second.
const RATE_CAPACITY = 20;
const RATE_PER_SEC = 10;

type Conn = {
  id: string;
  ws: WebSocket;
  userId: string | null;
  alive: boolean;
  tokens: number;
  lastRefill: number;
  // Frames from one socket are handled one at a time, in arrival order.
  // Without this, two quick sends could be stored in the wrong order.
  queue: Promise<void>;
};

export function attachRealtime(server: Server, hub: Hub) {
  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: MAX_FRAME_BYTES });
  const conns = new Set<Conn>();

  // Heartbeat: a socket can die without a close frame (phone loses signal,
  // laptop sleeps). Ping everyone; whoever didn't answer the last ping is gone.
  // Live connections also refresh their presence entry, so connections of a
  // crashed instance expire instead of staying "online" forever.
  const heartbeat = setInterval(() => {
    for (const c of conns) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
      if (c.userId) hub.presence.refresh(c.userId, c.id).catch(() => {});
    }
  }, HEARTBEAT_MS);
  wss.on("close", () => clearInterval(heartbeat));

  wss.on("connection", (ws) => {
    const conn: Conn = {
      id: crypto.randomUUID(),
      ws,
      userId: null,
      alive: true,
      tokens: RATE_CAPACITY,
      lastRefill: Date.now(),
      queue: Promise.resolve(),
    };
    conns.add(conn);

    const authTimer = setTimeout(() => {
      if (!conn.userId) ws.close(4001, "Authentication timeout");
    }, AUTH_TIMEOUT_MS);

    ws.on("pong", () => (conn.alive = true));

    ws.on("message", (raw) => {
      conn.queue = conn.queue.then(() => handleFrame(hub, conn, raw.toString()));
    });

    ws.on("close", () => {
      clearTimeout(authTimer);
      conns.delete(conn);
      if (conn.userId) {
        hub.removeSocket(conn.userId, conn.id);
        hub.presence.disconnected(conn.userId, conn.id).catch((err) => console.error(err));
      }
    });
  });

  return wss;
}

async function handleFrame(hub: Hub, conn: Conn, raw: string) {
  const { ws } = conn;

  let event: ClientEvent;
  try {
    event = clientEvent.parse(JSON.parse(raw));
  } catch {
    return hub.send(ws, { type: "error", code: "bad_event", message: "Invalid event" });
  }

  if (!conn.userId) {
    if (event.type !== "auth") return ws.close(4001, "Authenticate first");
    try {
      conn.userId = await verifyToken(event.token);
    } catch {
      return ws.close(4001, "Invalid token");
    }
    hub.addSocket(conn.userId, conn.id, ws);
    hub.send(ws, { type: "auth.ok", userId: conn.userId });
    return hub.presence.connected(conn.userId, conn.id);
  }

  // Answered before rate limiting: a busy client must still be able to tell
  // that its connection is alive.
  if (event.type === "ping") return hub.send(ws, { type: "pong" });

  if (!takeToken(conn)) {
    return hub.send(ws, { type: "error", code: "rate_limited", message: "Slow down", ref: refOf(event) });
  }

  try {
    await handleEvent(hub, conn, event);
  } catch (err) {
    if (err instanceof HttpError) {
      return hub.send(ws, { type: "error", code: err.code, message: err.message, ref: refOf(event) });
    }
    console.error(err);
    hub.send(ws, { type: "error", code: "internal", message: "Something went wrong", ref: refOf(event) });
  }
}

async function handleEvent(hub: Hub, conn: Conn, event: ClientEvent) {
  const userId = conn.userId!;
  const { ws } = conn;

  switch (event.type) {
    case "auth":
      return hub.send(ws, { type: "error", code: "already_authenticated", message: "Already authenticated" });

    case "ping":
      return; // answered in handleFrame

    case "message.send": {
      const { message, duplicate } = await sendMessage(userId, event);
      hub.send(ws, { type: "message.ack", clientMsgId: event.clientMsgId, message });
      // A retry was already delivered the first time; don't deliver it again.
      if (!duplicate) {
        const members = await getMemberIds(event.conversationId);
        // Everyone in the chat, including the sender's other tabs and devices.
        hub.sendToUsers(members, { type: "message.new", message }, conn.id);
        void notifyOfflineMembers(hub, message, members);
      }
      return;
    }

    case "message.delivered":
    case "message.read": {
      const kind = event.type === "message.read" ? "read" : "delivered";
      const seq = await markReceipt(userId, event.conversationId, event.seq, kind);
      if (seq === null) return;
      const members = await getMemberIds(event.conversationId);
      hub.sendToUsers(members, { type: "receipt", kind, conversationId: event.conversationId, userId, seq }, conn.id);
      return;
    }

    case "typing": {
      // Typing is never stored. Check membership, then pass it on.
      const members = await getMemberIds(event.conversationId);
      if (!members.includes(userId)) throw new HttpError(404, "Conversation not found", "not_found");
      hub.sendToUsers(
        members.filter((id) => id !== userId),
        { type: "typing", conversationId: event.conversationId, userId },
      );
      return;
    }
  }
}

function takeToken(conn: Conn) {
  const now = Date.now();
  conn.tokens = Math.min(RATE_CAPACITY, conn.tokens + ((now - conn.lastRefill) / 1000) * RATE_PER_SEC);
  conn.lastRefill = now;
  if (conn.tokens < 1) return false;
  conn.tokens -= 1;
  return true;
}

// Lets the client match an error to the message it tried to send.
const refOf = (event: ClientEvent) => ("clientMsgId" in event ? event.clientMsgId : undefined);
