import type { ClientEvent, ServerEvent } from "./types";

export type SocketStatus = "connecting" | "online" | "offline";

type Options = {
  getToken: () => string | null;
  onEvent: (event: ServerEvent) => void;
  onStatus: (status: SocketStatus) => void;
  /** Runs after every successful (re)authentication: resend and catch up here. */
  onReady: () => void;
  /** The server rejected the token; reconnecting would not help. */
  onAuthFailed: () => void;
};

const MIN_DELAY_MS = 500;
const MAX_DELAY_MS = 15_000;
const PING_EVERY_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;

/**
 * Keeps one authenticated WebSocket open, reconnecting when it drops.
 *
 * Reconnects use exponential backoff with jitter: wait 0.5s, 1s, 2s, 4s ... up
 * to 15s, each randomised. Without jitter, every client of a server that just
 * restarted would reconnect at exactly the same moment and knock it over again
 * (the "thundering herd").
 */
export class ChatSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private ready = false;
  private stopped = true;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private opts: Options) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    window.addEventListener("online", this.reconnectNow);
    window.addEventListener("offline", this.dropConnection);
    this.connect();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener("online", this.reconnectNow);
    window.removeEventListener("offline", this.dropConnection);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.stopHeartbeat();
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    ws?.close(1000);
  }

  /** Sends if authenticated. Returns false otherwise; the caller keeps the event for later. */
  send(event: ClientEvent): boolean {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(event));
    return true;
  }

  private connect() {
    const token = this.opts.getToken();
    if (this.stopped || !token) return;

    this.opts.onStatus("connecting");
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token }));

    ws.onmessage = (frame) => {
      const event = JSON.parse(String(frame.data)) as ServerEvent | { type: "pong" };
      if (event.type === "pong") {
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = null;
        return;
      }
      if (event.type === "auth.ok") {
        this.ready = true;
        this.attempt = 0;
        this.startHeartbeat();
        this.opts.onStatus("online");
        this.opts.onReady();
        return;
      }
      this.opts.onEvent(event);
    };

    ws.onclose = (e) => {
      if (this.ws !== ws) return; // a socket we already gave up on
      this.handleLost(e.code);
    };
  }

  /**
   * The connection is gone. Called from onclose, and also directly when we
   * decide a socket is dead: a socket on a dropped network can take minutes to
   * fire onclose, so we don't wait for it.
   */
  private handleLost(code?: number) {
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    this.stopHeartbeat();
    ws?.close();
    this.opts.onStatus("offline");
    if (code === 4001) return this.opts.onAuthFailed();
    this.scheduleReconnect();
  }

  /**
   * Detects "half-open" connections: Wi-Fi that's connected with no internet,
   * or a laptop waking from sleep. The socket looks open but nothing gets
   * through. If a ping gets no pong in time, treat the connection as dead.
   */
  private startHeartbeat() {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (!this.ws || this.pongTimer) return;
      this.ws.send(JSON.stringify({ type: "ping" }));
      this.pongTimer = setTimeout(() => this.handleLost(), PONG_TIMEOUT_MS);
    }, PING_EVERY_MS);
  }

  private stopHeartbeat() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pingTimer = this.pongTimer = null;
  }

  // The browser says the network is gone: don't wait for the socket to notice.
  private dropConnection = () => {
    if (this.ws) this.handleLost();
  };

  private scheduleReconnect() {
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const base = Math.min(MAX_DELAY_MS, MIN_DELAY_MS * 2 ** this.attempt++);
    const delay = base / 2 + Math.random() * (base / 2);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  // The browser says the network is back: skip the remaining backoff.
  private reconnectNow = () => {
    if (this.stopped || this.ws) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.attempt = 0;
    this.connect();
  };
}
