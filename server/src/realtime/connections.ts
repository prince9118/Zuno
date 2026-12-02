import type { WebSocket } from "ws";
import type { ServerEvent } from "./protocol";

/**
 * Which sockets belong to which user. A user can be connected from several
 * tabs or devices at once, so each user maps to a set of sockets.
 *
 * This lives in memory, so it only works with a single server process. To run
 * several instances, publish events through Redis Pub/Sub instead of looking
 * sockets up here (Phase 3).
 */
const byUser = new Map<string, Set<WebSocket>>();

export function addConnection(userId: string, ws: WebSocket) {
  let sockets = byUser.get(userId);
  if (!sockets) byUser.set(userId, (sockets = new Set()));
  sockets.add(ws);
}

export function removeConnection(userId: string, ws: WebSocket) {
  const sockets = byUser.get(userId);
  if (!sockets) return;
  sockets.delete(ws);
  if (sockets.size === 0) byUser.delete(userId);
}

export function send(ws: WebSocket, event: ServerEvent) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
}

/** Sends to every socket of every listed user, optionally skipping one socket. */
export function sendToUsers(userIds: string[], event: ServerEvent, except?: WebSocket) {
  const frame = JSON.stringify(event);
  for (const userId of userIds) {
    for (const ws of byUser.get(userId) ?? []) {
      if (ws !== except && ws.readyState === ws.OPEN) ws.send(frame);
    }
  }
}
