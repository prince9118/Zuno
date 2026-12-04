import webpush from "web-push";

/**
 * Web Push.
 *
 * A browser that allows notifications gives us a subscription: an endpoint at
 * its vendor's push service (Google, Mozilla, Apple) and two keys. To notify
 * it we POST an encrypted payload to that endpoint, signed with our VAPID key
 * so the push service knows the message really comes from us. Only the
 * browser can decrypt the payload; the push service just relays it.
 *
 * Generate keys once with `bunx web-push generate-vapid-keys`.
 */

const publicKey = process.env.VAPID_PUBLIC_KEY ?? "";
const privateKey = process.env.VAPID_PRIVATE_KEY ?? "";
const subject = process.env.VAPID_SUBJECT || "mailto:admin@zuno.local";

export const pushEnabled = Boolean(publicKey && privateKey);
export const vapidPublicKey = publicKey;

if (pushEnabled) webpush.setVapidDetails(subject, publicKey, privateKey);

export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };

/** Sends one push. Resolves with the push service's status code. */
export type PushSender = (subscription: Subscription, payload: string) => Promise<number>;

const webPushSender: PushSender = async (subscription, payload) => {
  try {
    // TTL: how long the push service keeps it for a browser that is offline.
    const res = await webpush.sendNotification(subscription, payload, { TTL: 60 * 60 * 24, urgency: "high" });
    return res.statusCode;
  } catch (err) {
    // web-push throws for non-2xx answers; the status code is what matters.
    if (err instanceof webpush.WebPushError) return err.statusCode;
    throw err;
  }
};

let sender: PushSender = webPushSender;

/** Tests swap in a fake sender, since there is no real push service to talk to. */
export function setPushSender(next: PushSender | null) {
  sender = next ?? webPushSender;
}

/** True when pushes can go out: VAPID keys are set, or a test sender is installed. */
export function pushActive() {
  return pushEnabled || sender !== webPushSender;
}

export function sendPush(subscription: Subscription, payload: string) {
  return sender(subscription, payload);
}
