import { prisma } from "../db";
import type { Hub, PresenceStore } from "./hub";

/**
 * Online / "last seen".
 *
 * A user is online while they have at least one connection on any instance.
 * Going offline is announced only after a grace period: refreshing the page
 * closes the socket and opens a new one a second later, and without the grace
 * period every refresh would flash "last seen just now" to everyone.
 *
 * Connection counts live in the PresenceStore (memory, or Redis when running
 * several instances). Grace timers live on the instance where the user's last
 * connection closed. If the user reconnects to a different instance during the
 * grace period, that instance announces them online again (harmless: they were
 * never shown offline), and the timer finds them connected and does nothing.
 *
 * Only people who share a conversation with a user are told about their
 * presence.
 */
export class Presence {
  private pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private hub: Hub,
    private store: PresenceStore,
    private graceMs: number,
  ) {}

  /** Call after a socket authenticates. */
  async connected(userId: string, connId: string) {
    const count = await this.store.add(userId, connId);
    const pending = this.pending.get(userId);
    if (pending) {
      // Back within the grace period: to everyone else they never left.
      clearTimeout(pending);
      this.pending.delete(userId);
      return;
    }
    if (count === 1) await this.announce(userId, { online: true, lastSeenAt: null });
  }

  /** Call after a socket closes. */
  async disconnected(userId: string, connId: string) {
    const count = await this.store.remove(userId, connId);
    if (count > 0) return;
    clearTimeout(this.pending.get(userId));
    const timer = setTimeout(async () => {
      this.pending.delete(userId);
      try {
        if ((await this.store.count(userId)) > 0) return;
        const { lastSeenAt } = await prisma.user.update({
          where: { id: userId },
          data: { lastSeenAt: new Date() },
          select: { lastSeenAt: true },
        });
        await this.announce(userId, { online: false, lastSeenAt });
      } catch (err) {
        console.error("presence: going offline failed", err);
      }
    }, this.graceMs);
    this.pending.set(userId, timer);
  }

  refresh(userId: string, connId: string) {
    return this.store.refresh(userId, connId);
  }

  /**
   * Users with an open connection right now, without the grace period that
   * onlineSet adds. Someone who just closed the tab should get a notification.
   */
  connectedSet(userIds: string[]) {
    return this.store.online(userIds);
  }

  /** Who of these users is online. Users in their grace period count as online. */
  async onlineSet(userIds: string[]) {
    const online = await this.store.online(userIds);
    for (const id of userIds) if (this.pending.has(id)) online.add(id);
    return online;
  }

  stop() {
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  private async announce(userId: string, state: { online: boolean; lastSeenAt: Date | null }) {
    this.hub.sendToUsers(await contactsOf(userId), { type: "presence", userId, ...state });
  }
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
