import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext, type Worker } from "@playwright/test";
import { bubble, chatItem, emailFor, expectNoErrors, registerOn, runId, send, signUp, watchErrors } from "./helpers";

// Uses the browser's real push service (Google's, for Chrome), so it needs an
// internet connection and VAPID keys in server/.env. Opt in with E2E_PUSH=1.
//
// Two browser quirks shape this test:
// - Chrome has no Push API in incognito, and Playwright's normal contexts are
//   incognito, so the person receiving pushes gets a persistent profile.
// - Headless Chrome doesn't display notifications, so the test records the
//   service worker's showNotification calls instead.

test.skip(!process.env.E2E_PUSH, "set E2E_PUSH=1 to run (needs internet and VAPID keys)");
test.setTimeout(180_000);

test("push notifications reach a closed app, open the chat, and stop after logout", async ({ browser, baseURL }) => {
  const id = runId();
  const alice = await signUp(browser, "Alice", id);

  const ctx: BrowserContext = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "zuno-push-")), {
    channel: "chrome",
    headless: true,
    baseURL,
  });
  await ctx.grantPermissions(["notifications"], { origin: baseURL! });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const errors: string[] = [];
  watchErrors(page, "Bob", errors);
  const bob = { name: "Bob", email: emailFor("Bob", id), ctx, page, errors };
  await registerOn(page, "Bob", bob.email);

  // Record notifications inside Bob's service worker.
  await page.evaluate(() => navigator.serviceWorker.ready);
  const worker: Worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    const sw = self as any;
    sw.__shown = [];
    const original = sw.registration.showNotification.bind(sw.registration);
    sw.registration.showNotification = (title: string, options: any) => {
      sw.__shown.push({ title, body: options.body, conversationId: options.data?.conversationId });
      return original(title, options);
    };
  });
  const shown = () => worker.evaluate(() => (self as any).__shown as { title: string; body: string; conversationId: string }[]);

  await test.step("bob turns notifications on", async () => {
    await page.getByTitle("New chat or group").click();
    await page.getByRole("menuitem", { name: "Turn on notifications" }).click();
    // Registering with the push service can take a while in a fresh profile.
    await expect(page.getByRole("menuitem", { name: "Turn off notifications" })).toBeVisible({ timeout: 90_000 });
    await page.getByTitle("Close").click();
  });

  await test.step("no notification while bob has the app open", async () => {
    await alice.page.getByTitle("New chat or group").click();
    await alice.page.getByRole("menuitem", { name: "New chat" }).click();
    await alice.page.getByPlaceholder("Search by name or email").fill(bob.email);
    await alice.page.locator(".panel-body .chat-item", { hasText: "Bob" }).click();
    await send(alice, "first, while bob is online");
    await expect(chatItem(bob, "first, while bob is online")).toBeVisible();
  });

  let conversationId = "";
  await test.step("bob closes the app; the next message arrives as a push", async () => {
    await page.goto("about:blank");
    await expect(alice.page.locator(".chat-header .subtitle")).toHaveText(/last seen/, { timeout: 15_000 });
    await send(alice, "are you there?");
    await expect.poll(shown, { timeout: 30_000 }).toHaveLength(1);
    const [n] = await shown();
    expect(n).toMatchObject({ title: "Alice", body: "are you there?" });
    conversationId = n.conversationId;
  });

  await test.step("opening the notification's link shows that chat", async () => {
    await page.goto(`/?chat=${conversationId}`);
    await expect(bubble(bob, "are you there?")).toBeVisible();
    expect(page.url()).not.toContain("?chat=");
  });

  await test.step("with the app open, a notification click switches to the chat", async () => {
    await page.goto("/");
    await expect(page.locator(".empty-state")).toBeVisible();
    await worker.evaluate((conversationId) => {
      const event: any = new Event("notificationclick");
      event.notification = { data: { conversationId }, close() {} };
      event.waitUntil = () => {};
      self.dispatchEvent(event);
    }, conversationId);
    await expect(bubble(bob, "are you there?")).toBeVisible();
  });

  await test.step("logout unsubscribes this browser", async () => {
    await page.getByTitle("Sign out").click();
    await expect(page.getByText("New here? Create an account")).toBeVisible();
    await expect
      .poll(() => page.evaluate(async () => !!(await (await navigator.serviceWorker.ready).pushManager.getSubscription())))
      .toBe(false);
    await send(alice, "after logout");
    await page.waitForTimeout(4000);
    expect(await shown()).toHaveLength(1);
  });

  expectNoErrors(alice, bob);
  await ctx.close();
});
