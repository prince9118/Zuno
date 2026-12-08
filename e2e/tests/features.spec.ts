import { expect, test, type Locator } from "@playwright/test";
import { bubble, chatItem, expectNoErrors, runId, send, signUp, startDirectChat, type User } from "./helpers";

/** The row of a message, whose action bar shows on hover. */
const row = (u: User, text: string) => u.page.locator(".bubble-row", { has: bubble(u, text) });

async function action(u: User, text: string, name: "React" | "Reply" | "Edit" | "Delete"): Promise<Locator> {
  const r = row(u, text);
  await r.hover();
  const button = r.getByRole("button", { name, exact: true });
  await button.click();
  return r;
}

test("replies, reactions, edits and deletes, live and after being offline", async ({ browser }) => {
  const id = runId();
  const [alice, bob] = await Promise.all([signUp(browser, "Alice", id), signUp(browser, "Bob", id)]);
  await startDirectChat(alice, bob);
  await send(alice, "Dinner at 7?");
  await chatItem(bob, "Alice").click();
  await expect(bubble(bob, "Dinner at 7?")).toBeVisible();

  await test.step("bob replies to a message; both see the quote", async () => {
    await action(bob, "Dinner at 7?", "Reply");
    await expect(bob.page.locator(".composer-context")).toContainText("Replying to Alice");
    await send(bob, "Yes, see you there");
    await expect(bob.page.locator(".composer-context")).toHaveCount(0);
    await expect(bubble(alice, "Yes, see you there").locator(".quote")).toContainText("Dinner at 7?");
  });

  await test.step("tapping a quote jumps to the original", async () => {
    await bubble(alice, "Yes, see you there").locator(".quote").click();
    await expect(alice.page.locator(".message-item.flash", { hasText: "Dinner at 7?" })).toBeVisible();
  });

  await test.step("reactions: add, join in, remove", async () => {
    const r = await action(alice, "Yes, see you there", "React");
    await r.getByRole("menuitem", { name: "👍" }).click();
    const chipForBob = row(bob, "Yes, see you there").locator(".reaction", { hasText: "👍" });
    await expect(chipForBob).toBeVisible();

    await chipForBob.click(); // bob adds the same
    const chipForAlice = row(alice, "Yes, see you there").locator(".reaction", { hasText: "👍" });
    await expect(chipForAlice.locator(".reaction-count")).toHaveText("2");

    await chipForAlice.click(); // alice removes hers
    await expect(chipForBob.locator(".reaction-count")).toHaveCount(0);
    await expect(chipForBob).toHaveAttribute("aria-pressed", "true");
  });

  await test.step("alice edits her last message with the up arrow; the quote follows", async () => {
    await alice.page.getByPlaceholder("Type a message").click();
    await alice.page.keyboard.press("ArrowUp");
    const box = alice.page.getByPlaceholder("Edit your message");
    await expect(box).toHaveValue("Dinner at 7?");
    await box.fill("Dinner at 8?");
    await alice.page.keyboard.press("Enter");

    await expect(bubble(bob, "Dinner at 8?").locator(".edited")).toBeVisible();
    await expect(bubble(bob, "Yes, see you there").locator(".quote")).toContainText("Dinner at 8?");
  });

  await test.step("changes made while bob is offline reach him when he reconnects", async () => {
    await send(alice, "wrong chat, sorry");
    await expect(bubble(bob, "wrong chat, sorry")).toBeVisible();
    await bob.ctx.setOffline(true);
    await expect(bob.page.getByText(/Offline|Connecting/)).toBeVisible({ timeout: 10_000 });

    const r = await action(alice, "wrong chat, sorry", "Delete");
    await r.getByRole("button", { name: "Delete for everyone" }).click();
    await expect(alice.page.locator(".bubble.deleted")).toContainText("You deleted this message");

    await bob.ctx.setOffline(false);
    await expect(bob.page.getByText("Connected")).toBeVisible({ timeout: 20_000 });
    await expect(bob.page.locator(".bubble.deleted")).toContainText("This message was deleted");
    await expect(bubble(bob, "wrong chat, sorry")).toHaveCount(0);
  });

  await test.step("bob can't edit or delete alice's messages", async () => {
    // Alice's message, not Bob's reply that quotes it.
    const r = bob.page.locator(".bubble-row:not(.mine)", { has: bubble(bob, "Dinner at 8?") });
    await r.hover();
    await expect(r.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
    await expect(r.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(r.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  });

  expectNoErrors(alice, bob);
});
