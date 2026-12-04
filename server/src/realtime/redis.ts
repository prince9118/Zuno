import { RedisClient } from "bun";
import type { Bus, Envelope, PresenceStore } from "./hub";

/**
 * Redis implementations of the Bus and PresenceStore, for running several
 * server instances.
 *
 * Bus: one channel that every instance subscribes to. Each instance receives
 * every event and delivers only to its own sockets. Simple and correct for a
 * handful of instances; at large scale you would publish per user (or per
 * instance) so each instance only receives events it can deliver.
 */

const CHANNEL = "zuno:events";

export class RedisBus implements Bus {
  // A subscribed Redis connection can't run other commands, so publishing
  // needs a second connection.
  private pub: RedisClient;
  private sub: RedisClient;

  constructor(url: string) {
    this.pub = new RedisClient(url);
    this.sub = new RedisClient(url);
  }

  async publish(envelope: Envelope) {
    await this.pub.publish(CHANNEL, JSON.stringify(envelope));
  }

  async subscribe(handler: (envelope: Envelope) => void) {
    await this.sub.subscribe(CHANNEL, (message) => handler(JSON.parse(message)));
  }

  async close() {
    this.pub.close();
    this.sub.close();
  }
}

/**
 * Presence: one sorted set per user, holding their connection ids scored by
 * the time of the last heartbeat. A user is online if any entry is fresh.
 *
 * Instances refresh their connections on every heartbeat (30 s). If an
 * instance crashes, nobody removes its entries; they simply go stale after
 * STALE_MS, so its users drop offline within 90 seconds instead of staying
 * "online" forever.
 */
const STALE_MS = 90_000;
const key = (userId: string) => `zuno:presence:${userId}`;

// Lua scripts run atomically in Redis, so two instances adding the same
// user's first two connections at the same moment can't both see "1" (or
// both see "2" and never announce the user as online).
const ADD = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1] - ARGV[2])
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[2] * 2)
return redis.call('ZCARD', KEYS[1])`;

const REMOVE = `
redis.call('ZREM', KEYS[1], ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1] - ARGV[2])
return redis.call('ZCARD', KEYS[1])`;

export class RedisPresenceStore implements PresenceStore {
  private redis: RedisClient;

  constructor(url: string) {
    this.redis = new RedisClient(url);
  }

  private run(script: string, userId: string, connId: string) {
    return this.redis.send("EVAL", [script, "1", key(userId), String(Date.now()), String(STALE_MS), connId]) as Promise<number>;
  }

  add(userId: string, connId: string) {
    return this.run(ADD, userId, connId);
  }

  remove(userId: string, connId: string) {
    return this.run(REMOVE, userId, connId);
  }

  async count(userId: string) {
    return Number(await this.redis.send("ZCOUNT", [key(userId), String(Date.now() - STALE_MS), "+inf"]));
  }

  async refresh(userId: string, connId: string) {
    await this.run(ADD, userId, connId);
  }

  async online(userIds: string[]) {
    // Sent together; Bun pipelines concurrent commands on one connection.
    const counts = await Promise.all(userIds.map((id) => this.count(id)));
    return new Set(userIds.filter((_, i) => counts[i] > 0));
  }

  async close() {
    this.redis.close();
  }
}
