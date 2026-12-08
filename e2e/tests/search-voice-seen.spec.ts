import { expect, test, type Page } from "@playwright/test";
import { bubble, chatItem, expectNoErrors, runId, send, signUp, startDirectChat, systemMessage, type User } from "./helpers";

// A fake microphone that plays a tone, with the permission prompt accepted.
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

/**
 * Sends many messages quickly over the app's own WebSocket, staying under the
 * server's rate limit, so there is more history than one page holds.
 */
async function sendMany(page: Page, conversationId: string, count: number) {
  await page.evaluate(
    async ({ conversationId, count }) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "auth", token: localStorage.getItem("zuno.token") }));
      for (let i = 1; i <= count; i++) {
        ws.send(JSON.stringify({ type: "message.send", conversationId, clientMsgId: crypto.randomUUID(), body: `filler ${i}` }));
        await new Promise((r) => setTimeout(r, 120));
      }
      await new Promise((r) => setTimeout(r, 500));
      ws.close();
    },
    { conversationId, count },
  );
}

async function pick(u: User, who: User) {
  await u.page.getByPlaceholder("Search by name or email").last().fill(who.email);
  await u.page.locator(".picker .chat-item", { hasText: who.name }).click();
}

test("search finds old messages, voice notes record and play, and 'seen by' follows reads", async ({ browser }) => {
  const id = runId();
  const [alice, bob, cat] = await Promise.all([signUp(browser, "Alice", id), signUp(browser, "Bob", id), signUp(browser, "Cat", id)]);
  const secret = `pineapple${id}`;

  await test.step("search finds a message older than the loaded page and jumps to it", async () => {
    await startDirectChat(alice, bob);
    await send(alice, `The code word is ${secret}, don't tell`);
    await expect(alice.page.locator(".bubble.sent", { hasText: secret })).toBeVisible();
    const conversationId = await alice.page.evaluate(async () => {
      const res = await fetch("/api/conversations", { headers: { authorization: `Bearer ${localStorage.getItem("zuno.token")}` } });
      return (await res.json()).conversations[0].id as string;
    });
    await sendMany(alice.page, conversationId, 55);
    await expect(chatItem(bob, "Alice")).toContainText("filler 55");

    await bob.page.getByLabel("Search chats and messages").fill(secret.slice(0, 12));
    const result = bob.page.locator(".search-results .chat-item", { hasText: "don't tell" });
    await expect(result.locator("mark")).toHaveText(secret.slice(0, 12));
    await result.click();
    await expect(bob.page.locator(".message-item.flash", { hasText: secret })).toBeVisible();
    await expect(bubble(bob, secret)).toBeInViewport();

    await bob.page.getByLabel("Search chats and messages").fill("zzzz-nothing");
    await expect(bob.page.getByText("No messages found")).toBeVisible();
    await bob.page.getByLabel("Search chats and messages").press("Escape");
  });

  await test.step("alice creates a group", async () => {
    await alice.page.getByTitle("New chat or group").click();
    await alice.page.getByRole("menuitem", { name: "New group" }).click();
    await alice.page.getByPlaceholder("Group name").fill("Weekend");
    await pick(alice, bob);
    await pick(alice, cat);
    await alice.page.getByRole("button", { name: /Create group \(3\)/ }).click();
    await expect(systemMessage(alice, 'You created the group "Weekend"')).toBeVisible();
    await chatItem(bob, "Weekend").click();
  });

  await test.step("'seen by' names who has read, and the info panel splits read from delivered", async () => {
    await send(alice, "Hike on Saturday?");
    await expect(alice.page.locator(".seen-by")).toHaveText("Seen by Bob");
    await alice.page.locator(".seen-by").click();
    const panel = alice.page.locator(".message-info");
    await expect(panel.locator(".receipt-group", { hasText: "Read by" })).toContainText("Bob");
    await expect(panel.locator(".receipt-group", { hasText: "Delivered to" })).toContainText("Cat");

    await chatItem(cat, "Weekend").click();
    await expect(alice.page.locator(".seen-by")).toHaveText("Seen by everyone");
    await expect(panel.locator(".receipt-group", { hasText: "Read by" })).toContainText("Cat");
    await expect(panel.locator(".receipt-group", { hasText: "Delivered to" })).toHaveCount(0);
    await panel.getByTitle("Close").click();
  });

  await test.step("a voice note records, sends and plays for the others", async () => {
    await alice.page.getByTitle("Record voice message").click();
    await expect(alice.page.locator(".recorder")).toBeVisible();
    await expect(alice.page.locator(".rec-levels span").first()).toBeVisible();
    await alice.page.waitForTimeout(1600);
    await alice.page.getByTitle("Send voice message").click();

    const note = bob.page.locator(".bubble .voice-note");
    await expect(note).toBeVisible();
    await expect(note.locator(".voice-time")).toHaveText(/0:0[1-3]/);
    await expect(chatItem(cat, "Weekend")).toContainText("🎤 Voice message");
    const play = note.getByRole("button", { name: "Play voice message" });
    await expect(play).toBeEnabled();
    await play.click();
    await expect(note).toHaveClass(/playing/, { timeout: 3000 });
  });

  await test.step("a too-short recording is not sent", async () => {
    await alice.page.getByTitle("Record voice message").click();
    await alice.page.getByTitle("Send voice message").click();
    await expect(alice.page.locator(".notice")).toContainText("Too short");
  });

  expectNoErrors(alice, bob, cat);
});
