// Zuno service worker: receives push messages and shows notifications.
// It runs separately from the page and keeps working after the tab is closed.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Which chat each open tab is showing (sent by the page). The worker can be
// stopped at any time, which empties this map; then it just shows the
// notification, which is the safe default.
const activeChats = new Map();

self.addEventListener("message", (event) => {
  if (event.data?.type === "active-chat" && event.source) {
    activeChats.set(event.source.id, event.data.conversationId);
  }
});

self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data.json();
  } catch {
    return;
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Already looking at this chat: no need for a notification.
      const watching = windows.some(
        (w) => w.focused && w.visibilityState === "visible" && activeChats.get(w.id) === data.conversationId,
      );
      if (watching) return;
      await self.registration.showNotification(data.title, {
        body: data.body,
        tag: data.tag, // one notification per chat; a newer message replaces it
        renotify: true,
        icon: "/icon.svg",
        badge: "/icon.svg",
        data: { conversationId: data.conversationId },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const conversationId = event.notification.data?.conversationId;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows[0];
      if (open) {
        open.postMessage({ type: "open-chat", conversationId });
        // focus() can be refused (no user activation); the chat is open either way.
        await open.focus().catch(() => {});
        return;
      }
      await self.clients.openWindow(conversationId ? `/?chat=${encodeURIComponent(conversationId)}` : "/");
    })(),
  );
});
