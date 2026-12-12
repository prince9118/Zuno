import { expect, test, type Page } from "@playwright/test";
import { bubble, chatItem, expectNoErrors, runId, send, signUp, startDirectChat } from "./helpers";

const option = (page: Page, name: string | RegExp) => page.getByRole("menuitem", { name });
async function chatOption(page: Page, name: string | RegExp) {
  await page.getByTitle("Chat options").click();
  await option(page, name).click();
}

test("pin, mute and archive chats", async ({ browser }) => {
  const id = runId();
  const [alice, bob, cat] = await Promise.all(["Alice", "Bob", "Cat"].map((n) => signUp(browser, n, id)));
  await startDirectChat(alice, bob);
  await send(alice, "hi bob");
  await startDirectChat(alice, cat);
  await expect(alice.page.locator(".chat-header .title")).toHaveText("Cat");
  await send(alice, "hi cat");
  const names = () => alice.page.locator(".chat-list .chat-item .title").allTextContents();
  await expect.poll(names).toEqual(["Cat", "Bob"]);

  // Pin Bob: he moves to the top and shows a pin, even after newer activity elsewhere.
  await chatItem(alice, "Bob").click();
  await chatOption(alice.page, "Pin chat");
  await expect(chatItem(alice, "Bob").getByLabel("Pinned")).toBeVisible();
  await chatItem(alice, "Cat").click();
  await send(alice, "still there?");
  await expect.poll(names).toEqual(["Bob", "Cat"]);

  // Mute Cat: a muted icon, and her unread count turns grey.
  await chatOption(alice.page, "For 8 hours");
  await expect(chatItem(alice, "Cat").getByLabel("Muted")).toBeVisible();
  await chatItem(alice, "Bob").click();
  await chatItem(cat, "Alice").click();
  await send(cat, "yes!");
  await expect(chatItem(alice, "Cat").locator(".badge.quiet")).toHaveText("1");

  // Archive Bob: he leaves the list, stays archived when he writes, and comes back when unarchived.
  await chatOption(alice.page, "Archive chat");
  await expect(chatItem(alice, "Bob")).toHaveCount(0);
  await expect(alice.page.locator(".archived-row")).toContainText("Archived");
  await chatItem(bob, "Alice").click();
  await send(bob, "you there?");
  await expect(alice.page.locator(".archived-count.unread")).toHaveText("1");
  await expect(chatItem(alice, "Bob")).toHaveCount(0);
  await alice.page.locator(".archived-row").click();
  await chatItem(alice, "Bob").click();
  await expect(bubble(alice, "you there?")).toBeVisible();
  await chatOption(alice.page, "Unarchive chat");
  await alice.page.getByTitle("Back to chats").click();
  await expect(alice.page.locator(".archived-row")).toHaveCount(0);
  await expect(chatItem(alice, "Bob")).toBeVisible();
  // Archiving unpinned him.
  await expect(chatItem(alice, "Bob").getByLabel("Pinned")).toHaveCount(0);

  // Settings are Alice's alone; they survive a reload.
  await expect(cat.page.locator(".chat-item [aria-label='Muted']")).toHaveCount(0);
  await alice.page.reload();
  await expect(chatItem(alice, "Cat").getByLabel("Muted")).toBeVisible();
  expectNoErrors(alice, bob, cat);
});
