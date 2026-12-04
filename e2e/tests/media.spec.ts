import { expect, test } from "@playwright/test";
import { bubble, chatItem, expectNoErrors, runId, signUp, startDirectChat } from "./helpers";
import { solidPng } from "./png";

test("photos and files: upload, preview, signed download", async ({ browser, request }) => {
  const id = runId();
  const [alice, bob] = await Promise.all([signUp(browser, "Alice", id), signUp(browser, "Bob", id)]);
  await startDirectChat(alice, bob);

  await test.step("alice sends a photo with a caption", async () => {
    await alice.page.getByPlaceholder("Type a message").fill("our flag");
    await alice.page.getByTestId("file-input").setInputFiles({ name: "flag.png", mimeType: "image/png", buffer: solidPng(40, 20, [220, 40, 40]) });
    await expect(bubble(alice, "our flag").locator(".attachment-image img")).toBeVisible();
    await expect(bubble(alice, "our flag").locator(".tick-sent, .tick-delivered, .tick-read")).toBeVisible();
  });

  await test.step("bob's list previews it, and the real image loads from a signed URL", async () => {
    await expect(chatItem(bob, "📷 Photo · our flag")).toBeVisible();
    await chatItem(bob, "Alice").click();
    const img = bubble(bob, "our flag").locator(".attachment-image img");
    await expect(img).toHaveAttribute("src", /X-Amz-Signature/);
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(40);
  });

  await test.step("bob sends a document; its link downloads the same bytes as an attachment", async () => {
    await bob.page.getByTestId("file-input").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 test") });
    const download = alice.page.locator(".attachment-file", { hasText: "notes.pdf" }).locator(".attachment-download");
    await expect(download).toBeVisible();
    const res = await request.get((await download.getAttribute("href"))!);
    expect(res.headers()["content-disposition"]).toBe('attachment; filename="notes.pdf"');
    expect(await res.text()).toBe("%PDF-1.4 test");
  });

  await test.step("an empty file is refused before uploading", async () => {
    await alice.page.getByTestId("file-input").setInputFiles({ name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) });
    await expect(alice.page.getByText("That file is empty. Tap to retry")).toBeVisible();
  });

  expectNoErrors(alice, bob);
});
