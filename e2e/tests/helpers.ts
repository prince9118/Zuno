import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

export type User = { name: string; email: string; ctx: BrowserContext; page: Page; errors: string[] };

/** Unique per test run, so tests never collide with old data. */
export const runId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function emailFor(name: string, id: string) {
  return `${name.toLowerCase()}-${id}@zuno.test`;
}

const EXPECTED_WHEN_OFFLINE = /WebSocket connection to .* failed|ERR_INTERNET_DISCONNECTED/;

/** Collects page errors so a test can assert the app logged none. */
export function watchErrors(page: Page, name: string, errors: string[]) {
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => {
    // The browser itself logs failed connections while a test is offline.
    if (m.type() !== "error" || EXPECTED_WHEN_OFFLINE.test(m.text())) return;
    errors.push(`${name} console: ${m.text()}`);
  });
}

/** A new browser context (a separate person) that signs up and waits until connected. */
export async function signUp(browser: Browser, name: string, id: string): Promise<User> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors: string[] = [];
  watchErrors(page, name, errors);
  page.on("dialog", (d) => d.accept()); // "Remove … from the group?", "Leave this group?"
  await registerOn(page, name, emailFor(name, id));
  return { name, email: emailFor(name, id), ctx, page, errors };
}

export async function registerOn(page: Page, name: string, email: string) {
  await page.goto("/");
  await page.getByText("New here? Create an account").click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Connected")).toBeVisible();
}

export const chatItem = (u: User, text: string | RegExp) => u.page.locator(".chat-item", { hasText: text });
export const bubble = (u: User, text: string | RegExp) => u.page.locator(".bubble", { hasText: text });
export const systemMessage = (u: User, text: string) => u.page.locator(".system-message", { hasText: text });

export async function startDirectChat(from: User, to: User) {
  await from.page.getByTitle("New chat or group").click();
  await from.page.getByRole("menuitem", { name: "New chat" }).click();
  await from.page.getByPlaceholder("Search by name or email").fill(to.email);
  await from.page.locator(".panel-body .chat-item", { hasText: to.name }).click();
  await expect(from.page.getByPlaceholder("Type a message")).toBeVisible();
}

export async function send(u: User, text: string) {
  await u.page.getByPlaceholder("Type a message").fill(text);
  await u.page.keyboard.press("Enter");
}

export function expectNoErrors(...users: User[]) {
  expect(users.flatMap((u) => u.errors)).toEqual([]);
}
