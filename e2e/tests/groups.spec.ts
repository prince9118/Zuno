import { expect, test } from "@playwright/test";
import { bubble, chatItem, expectNoErrors, runId, send, signUp, systemMessage, type User } from "./helpers";

async function pick(u: User, who: User) {
  await u.page.getByPlaceholder("Search by name or email").last().fill(who.email);
  await u.page.locator(".picker .chat-item", { hasText: who.name }).click();
}

test("groups: create, read receipts, admin actions, rename, leave and presence", async ({ browser }) => {
  const id = runId();
  const [alice, bob, cat] = await Promise.all([signUp(browser, "Alice", id), signUp(browser, "Bob", id), signUp(browser, "Cat", id)]);

  await test.step("alice creates a group; everyone sees it", async () => {
    await alice.page.getByTitle("New chat or group").click();
    await alice.page.getByRole("menuitem", { name: "New group" }).click();
    await alice.page.getByPlaceholder("Group name").fill("Trip");
    await pick(alice, bob);
    await pick(alice, cat);
    await alice.page.getByRole("button", { name: /Create group \(3\)/ }).click();
    await expect(systemMessage(alice, 'You created the group "Trip"')).toBeVisible();
    await expect(chatItem(bob, "Trip").locator(".badge")).toHaveText("1");
    await expect(chatItem(bob, "Trip").getByText('Alice created the group "Trip"')).toBeVisible();
  });

  await test.step("messages show the sender, and typing names who is typing", async () => {
    await send(alice, "who's in?");
    await expect(chatItem(cat, "Trip").getByText("Alice: who's in?")).toBeVisible();
    await chatItem(cat, "Trip").click();
    await expect(bubble(cat, "who's in?").locator(".sender")).toHaveText("Alice");
    await cat.page.getByPlaceholder("Type a message").pressSequentially("me", { delay: 40 });
    await expect(alice.page.locator(".subtitle", { hasText: "Cat is typing…" })).toBeVisible();
    await cat.page.keyboard.press("Enter");
  });

  await test.step("the tick turns blue only when every member has read", async () => {
    await expect(bubble(alice, "who's in?").locator(".tick-delivered")).toBeVisible();
    await chatItem(bob, "Trip").click();
    await expect(bubble(alice, "who's in?").locator(".tick-read")).toBeVisible();
  });

  await test.step("the admin removes cat; the group disappears for cat", async () => {
    await alice.page.locator(".header-main").click();
    await alice.page.locator(".member-row", { hasText: "Cat" }).getByRole("button", { name: "Remove" }).click();
    await expect(systemMessage(bob, "Alice removed Cat")).toBeVisible();
    await expect(chatItem(cat, "Trip")).toHaveCount(0);
    await expect(chatItem(bob, "Trip").locator(".badge")).toHaveCount(0);
  });

  await test.step("non-admins get no admin controls", async () => {
    await bob.page.locator(".header-main").click();
    await expect(bob.page.getByText("Group info")).toBeVisible();
    await expect(bob.page.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
    await expect(bob.page.getByText("+ Add members")).toHaveCount(0);
  });

  await test.step("cat is added back but can't see older messages", async () => {
    await alice.page.getByText("+ Add members").click();
    await pick(alice, cat);
    await alice.page.getByRole("button", { name: /^Add 1$/ }).click();
    await chatItem(cat, "Trip").click();
    await expect(systemMessage(cat, "Alice added You")).toBeVisible();
    await expect(bubble(cat, "who's in?")).toHaveCount(0);
  });

  await test.step("rename and leave reach everyone", async () => {
    await alice.page.getByLabel("Group name").fill("Goa trip");
    await alice.page.getByRole("button", { name: "Save" }).click();
    await expect(systemMessage(cat, 'Alice renamed the group to "Goa trip"')).toBeVisible();
    await expect(chatItem(bob, "Goa trip")).toBeVisible();

    await bob.page.getByRole("button", { name: "Leave group" }).click();
    await expect(systemMessage(alice, "Bob left")).toBeVisible();
    await expect(chatItem(bob, "Goa trip")).toHaveCount(0);
  });

  await test.step("presence: online, then last seen after closing the app", async () => {
    await alice.page.getByTitle("Close").click();
    await alice.page.getByTitle("New chat or group").click();
    await alice.page.getByRole("menuitem", { name: "New chat" }).click();
    await alice.page.getByPlaceholder("Search by name or email").fill(cat.email);
    await alice.page.locator(".panel-body .chat-item", { hasText: "Cat" }).click();
    await expect(alice.page.locator(".chat-header .subtitle")).toHaveText("online");
    await cat.ctx.close();
    await expect(alice.page.locator(".chat-header .subtitle")).toHaveText(/last seen today at/, { timeout: 15_000 });
  });

  expectNoErrors(alice, bob);
});
