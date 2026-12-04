import { prisma } from "../db";
import { isConnected, sendToUsers } from "./connections";

/**
 * Online / "last seen" tracking.
 *
 * A user is online while they have at least one open socket. Going offline is
 * announced only after a grace period: refreshing the page closes the socket
 * and opens a new one a second later, and without the grace period every
 * refresh would flash "last seen just now" to everyone.
 *
 * State comes from the in-memory connection registry, which is exact for a
 * single server process. With several processes, no single one knows who is
 * online; that is when this moves to Redis (keys with a TTL refreshed by the
 * heartbeat), together with Pub/Sub for delivery.
 *
 * Only people who share a conversation with a user are told about their
 * presence.
 */

let graceMs = 5_000;
const pendingOffline = new Map<string, ReturnType<typeof setTimeout>>();

export function configurePresence(options: { offlineGraceMs?: number }) {
  if (options.offlineGraceMs !== undefined) graceMs = options.offlineGraceMs;
}

export function isOnline(userId: string) {
  // During the grace period the user still counts as online.
  return isConnected(userId) || pendingOffline.has(userId);
}

/** Call after a socket authenticates. `first` = the user had no other socket. */
export async function userConnected(userId: string, first: boolean) {
  const pending = pendingOffline.get(userId);
  if (pending) {
    // Back within the grace period: to everyone else they never left.
    clearTimeout(pending);
    pendingOffline.delete(userId);
    return;
  }
  if (first) await announce(userId, { online: true, lastSeenAt: null });
}

/** Call after a socket closes. `last` = the user has no sockets left. */
export function userDisconnected(userId: string, last: boolean) {
  if (!last) return;
  const timer = setTimeout(async () => {
    pendingOffline.delete(userId);
    if (isConnected(userId)) return;
    const { lastSeenAt } = await prisma.user.update({
      where: { id: userId },
      data: { lastSeenAt: new Date() },
      select: { lastSeenAt: true },
    });
    await announce(userId, { online: false, lastSeenAt });
  }, graceMs);
  pendingOffline.set(userId, timer);
}

async function announce(userId: string, state: { online: boolean; lastSeenAt: Date | null }) {
  sendToUsers(await contactsOf(userId), { type: "presence", userId, ...state });
}

/** Everyone who shares at least one conversation with this user. */
async function contactsOf(userId: string) {
  const rows = await prisma.conversationMember.findMany({
    where: { userId: { not: userId }, conversation: { members: { some: { userId } } } },
    select: { userId: true },
    distinct: ["userId"],
  });
  return rows.map((r) => r.userId);
}
