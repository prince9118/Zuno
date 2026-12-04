import type { WebSocket } from "ws";
import { Presence } from "./presence";
import type { ServerEvent } from "./protocol";
import { RedisBus, RedisPresenceStore } from "./redis";

/**
 * The Hub is how the rest of the server talks to connected users.
 *
 * A server instance only holds its own sockets. With several instances behind
 * a load balancer, Alice may be connected to instance 1 and Bob to instance 2.
 * So every event goes through a Bus: each instance publishes events, every
 * instance receives all of them, and each delivers to the sockets it holds.
 *
 *   single process:   LocalBus + LocalPresenceStore (in memory)
 *   several:          RedisBus + RedisPresenceStore (see redis.ts)
 *
 * Nothing outside realtime/ knows which one is in use.
 */

/** One event addressed to some users, optionally skipping one connection. */
export type Envelope = { userIds: string[]; event: ServerEvent; exceptConnId?: string };

export interface Bus {
  publish(envelope: Envelope): Promise<void>;
  subscribe(handler: (envelope: Envelope) => void): Promise<void>;
  close(): Promise<void>;
}

/**
 * Which users are connected anywhere, counted by connection. add/remove return
 * how many connections the user has afterwards, and must be atomic, so that
 * exactly one instance sees the 0 → 1 and 1 → 0 transitions.
 */
export interface PresenceStore {
  add(userId: string, connId: string): Promise<number>;
  remove(userId: string, connId: string): Promise<number>;
  count(userId: string): Promise<number>;
  /** Called on every heartbeat, so crashed instances' connections expire. */
  refresh(userId: string, connId: string): Promise<void>;
  online(userIds: string[]): Promise<Set<string>>;
  close(): Promise<void>;
}

export class Hub {
  readonly presence: Presence;
  /** This instance's sockets: userId → connId → socket. */
  private local = new Map<string, Map<string, WebSocket>>();

  constructor(
    private bus: Bus,
    private store: PresenceStore,
    options: { offlineGraceMs?: number } = {},
  ) {
    this.presence = new Presence(this, store, options.offlineGraceMs ?? 5_000);
  }

  async start() {
    await this.bus.subscribe((envelope) => this.deliverLocal(envelope));
  }

  async close() {
    this.presence.stop();
    await this.bus.close();
    await this.store.close();
  }

  addSocket(userId: string, connId: string, ws: WebSocket) {
    let sockets = this.local.get(userId);
    if (!sockets) this.local.set(userId, (sockets = new Map()));
    sockets.set(connId, ws);
  }

  removeSocket(userId: string, connId: string) {
    const sockets = this.local.get(userId);
    sockets?.delete(connId);
    if (sockets?.size === 0) this.local.delete(userId);
  }

  /** Sends to every connection of every listed user, on every instance. */
  sendToUsers(userIds: string[], event: ServerEvent, exceptConnId?: string) {
    if (userIds.length === 0) return;
    this.bus.publish({ userIds, event, exceptConnId }).catch((err) => console.error("bus publish failed", err));
  }

  /** Sends directly to one socket on this instance. */
  send(ws: WebSocket, event: ServerEvent) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  }

  private deliverLocal({ userIds, event, exceptConnId }: Envelope) {
    let frame: string | undefined;
    for (const userId of userIds) {
      for (const [connId, ws] of this.local.get(userId) ?? []) {
        if (connId === exceptConnId || ws.readyState !== ws.OPEN) continue;
        ws.send((frame ??= JSON.stringify(event)));
      }
    }
  }
}

// ---- single-process implementations ---------------------------------------

export class LocalBus implements Bus {
  private handlers: ((e: Envelope) => void)[] = [];
  async publish(envelope: Envelope) {
    for (const handler of this.handlers) handler(envelope);
  }
  async subscribe(handler: (e: Envelope) => void) {
    this.handlers.push(handler);
  }
  async close() {
    this.handlers = [];
  }
}

export class LocalPresenceStore implements PresenceStore {
  private conns = new Map<string, Set<string>>();
  async add(userId: string, connId: string) {
    let set = this.conns.get(userId);
    if (!set) this.conns.set(userId, (set = new Set()));
    set.add(connId);
    return set.size;
  }
  async remove(userId: string, connId: string) {
    const set = this.conns.get(userId);
    set?.delete(connId);
    if (set?.size === 0) this.conns.delete(userId);
    return set?.size ?? 0;
  }
  async count(userId: string) {
    return this.conns.get(userId)?.size ?? 0;
  }
  async refresh() {}
  async online(userIds: string[]) {
    return new Set(userIds.filter((id) => this.conns.has(id)));
  }
  async close() {}
}

/** In memory for a single process, Redis when a URL is given (several processes). */
export async function createHub(options: { redisUrl?: string; offlineGraceMs?: number } = {}) {
  const hub = options.redisUrl
    ? new Hub(new RedisBus(options.redisUrl), new RedisPresenceStore(options.redisUrl), options)
    : new Hub(new LocalBus(), new LocalPresenceStore(), options);
  await hub.start();
  return hub;
}
