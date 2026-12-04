import { api } from "./api";

/**
 * Push notifications, browser side.
 *
 *   1. Register a service worker (public/sw.js). It keeps running when the tab
 *      is closed, so it can receive pushes and show notifications.
 *   2. Ask the user for permission, then subscribe with the server's public
 *      VAPID key. The browser returns a subscription: an endpoint at its push
 *      service plus encryption keys.
 *   3. Send the subscription to our server, which pushes to it whenever a
 *      message arrives while this user has no open connection.
 */

export type PushState = "unsupported" | "unavailable" | "denied" | "off" | "on";

export const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

let registration: Promise<ServiceWorkerRegistration> | null = null;

export function registerServiceWorker() {
  if (!pushSupported()) return null;
  registration ??= navigator.serviceWorker.register("/sw.js");
  return registration;
}

async function currentSubscription() {
  const reg = await registerServiceWorker();
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return (await currentSubscription()) ? "on" : "off";
}

/** Must be called from a click: browsers only show the permission prompt for a user gesture. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  let publicKey: string;
  try {
    ({ publicKey } = await api.pushPublicKey());
  } catch {
    return "unavailable"; // the server has no VAPID keys
  }
  if ((await Notification.requestPermission()) !== "granted") return "denied";

  const reg = (await registerServiceWorker())!;
  const subscription =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) }));
  await api.subscribePush(subscription.toJSON());
  return "on";
}

export async function disablePush(): Promise<PushState> {
  const subscription = await currentSubscription();
  if (subscription) {
    await api.unsubscribePush(subscription.endpoint).catch(() => {});
    await subscription.unsubscribe();
  }
  return "off";
}

/**
 * On logout. Takes the token explicitly because logout clears it straight
 * away, and the next person to use this browser must not get this user's
 * notifications.
 */
export async function forgetPush(token: string | null) {
  const subscription = await currentSubscription().catch(() => null);
  if (!subscription) return;
  if (token) {
    await fetch("/api/push/subscriptions", {
      method: "DELETE",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }).catch(() => {});
  }
  await subscription.unsubscribe().catch(() => {});
}

/**
 * Lets the service worker know which chat is on screen, so it can skip the
 * notification for a message the user is already looking at.
 */
export function reportActiveChat(conversationId: string | null) {
  navigator.serviceWorker?.controller?.postMessage({ type: "active-chat", conversationId });
}

/** The service worker asks an open tab to show a chat when a notification is clicked. */
export function onOpenChat(handler: (conversationId: string) => void) {
  if (!pushSupported()) return () => {};
  const listener = (e: MessageEvent) => {
    if (e.data?.type === "open-chat" && typeof e.data.conversationId === "string") handler(e.data.conversationId);
  };
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
}

function base64UrlToBytes(value: string) {
  const base64 = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}
