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

/** Returns true when this is the user's first open socket (they just came online). */
export function addConnection(userId: string, ws: WebSocket): boolean {
  let sockets = byUser.get(userId);
  if (!sockets) byUser.set(userId, (sockets = new Set()));
  sockets.add(ws);
  return sockets.size === 1;
}

/** Returns true when that was the user's last open socket. */
export function removeConnection(userId: string, ws: WebSocket): boolean {
  const sockets = byUser.get(userId);
  if (!sockets) return false;
  sockets.delete(ws);
  if (sockets.size > 0) return false;
  byUser.delete(userId);
  return true;
}

export function isConnected(userId: string) {
  return byUser.has(userId);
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
