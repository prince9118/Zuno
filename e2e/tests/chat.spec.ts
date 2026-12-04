import { expect, test } from "@playwright/test";
import { bubble, chatItem, expectNoErrors, runId, send, signUp, startDirectChat } from "./helpers";

test("two people chat: unread badge, typing, ticks, offline outbox and catch-up", async ({ browser }) => {
  const id = runId();
  const [alice, bob] = await Promise.all([signUp(browser, "Alice", id), signUp(browser, "Bob", id)]);

  await test.step("a new chat shows up for bob with an unread badge", async () => {
    await startDirectChat(alice, bob);
    await send(alice, "Hey Bob");
    await expect(chatItem(bob, "Alice").locator(".badge")).toHaveText("1");
  });

  await test.step("bob sees alice typing in his chat list", async () => {
    await alice.page.getByPlaceholder("Type a message").pressSequentially("are you", { delay: 30 });
    await expect(bob.page.locator(".preview.typing")).toBeVisible({ timeout: 3000 });
    await alice.page.getByPlaceholder("Type a message").fill("");
  });

  await test.step("ticks: delivered while bob hasn't opened it, read once he does", async () => {
    await expect(bubble(alice, "Hey Bob").locator(".tick-delivered")).toBeVisible();
    await chatItem(bob, "Alice").click();
    await expect(bubble(bob, "Hey Bob")).toBeVisible();
    await expect(bubble(alice, "Hey Bob").locator(".tick-read")).toBeVisible();
    await expect(chatItem(bob, "Alice").locator(".badge")).toHaveCount(0);
  });

  await test.step("a multi-line reply arrives live", async () => {
    await bob.page.getByPlaceholder("Type a message").fill("Hi Alice!\nSecond line");
    await bob.page.getByTitle("Send").click();
    await expect(bubble(alice, "Second line")).toBeVisible();
  });

  await test.step("offline: the message waits, then sends once, and missed messages arrive", async () => {
    await alice.ctx.setOffline(true);
    await expect(alice.page.getByText(/Offline|Connecting/)).toBeVisible({ timeout: 10_000 });
    await send(alice, "sent while offline");
    await expect(alice.page.locator(".bubble.pending", { hasText: "sent while offline" })).toBeVisible();

    await send(bob, "did you get this?");
    await expect(bob.page.locator(".bubble.sent", { hasText: "did you get this?" })).toBeVisible();

    await alice.ctx.setOffline(false);
    await expect(alice.page.getByText("Connected")).toBeVisible({ timeout: 20_000 });
    await expect(bubble(bob, "sent while offline")).toHaveCount(1);
    await expect(bubble(alice, "did you get this?")).toBeVisible();
  });

  await test.step("a refresh keeps the session and the history", async () => {
    await bob.page.reload();
    await expect(bob.page.getByText("Connected")).toBeVisible();
    await chatItem(bob, "Alice").click();
    await expect(bubble(bob, "Hey Bob")).toBeVisible();
  });

  await test.step("phone layout shows one pane at a time", async () => {
    await bob.page.setViewportSize({ width: 390, height: 760 });
    await expect(bob.page.locator(".sidebar")).toBeHidden();
    await bob.page.locator(".back").click();
    await expect(bob.page.locator(".sidebar")).toBeVisible();
  });

  expectNoErrors(alice, bob);
});
