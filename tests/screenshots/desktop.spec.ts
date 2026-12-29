import { expect, test, type Page } from "@playwright/test";
import { fakeBackend } from "./fake-backend";

/**
 * The app on desktop, its target (DR-23): the header and the chat. Each test checks the layout first, which holds on
 * any system, then compares a screenshot, which catches what the checks don't describe.
 */

test.beforeEach(async ({ page }) => {
  await fakeBackend(page);
  await page.goto("/");
  await expect(page.locator(".diary-card tbody tr").first()).toBeVisible();
  await expect(page.locator(".day-delta")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
});

/** Pairs of the header's visible parts that overlap each other: the name, each of the day bar's controls, each button. */
async function headerOverlaps(page: Page): Promise<string[]> {
  return page.locator(".top").evaluate((top) => {
    const parts = [...top.querySelectorAll("h1, .day-nav > *, .week-strip-slot button, .day-refresh, .account > *")].filter((e) => {
      const r = e.getBoundingClientRect();
      return getComputedStyle(e).display !== "none" && r.width > 0 && r.height > 0;
    });
    // A part holds the parts inside it (the week strip holds its days): only parts side by side are compared.
    const out: string[] = [];
    const name = (e: Element) => `${e.tagName.toLowerCase()}.${[...e.classList].join(".")} "${(e.textContent ?? "").trim().slice(0, 20)}"`;
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const a = parts[i]!;
        const b = parts[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        const r = a.getBoundingClientRect();
        const s = b.getBoundingClientRect();
        if (r.left < s.right - 1 && s.left < r.right - 1 && r.top < s.bottom - 1 && s.top < r.bottom - 1) out.push(`${name(a)} overlaps ${name(b)}`);
      }
    }
    return out;
  });
}

test("the header: nothing in it overlaps, with the Chat button in it", async ({ page }) => {
  await expect(page.locator(".top .chat-toggle")).toHaveText("Chat");
  expect(await headerOverlaps(page)).toEqual([]);
  await expect(page.locator(".top")).toHaveScreenshot("header.png");
});

test("one Chat button, whichever model runs it", async ({ page }) => {
  await expect(page.locator(".top button.chat-toggle")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Claude", exact: true })).toHaveCount(0);
});

test("opening the chat slides the page aside without laying it out again", async ({ page }) => {
  const main = page.locator("main");
  const before = (await main.boundingBox())!;
  const headerBefore = (await page.locator(".top").boundingBox())!;
  await page.locator(".top .chat-toggle").click();
  const panel = page.locator(".chat-panel:not([hidden])");
  await expect(panel).toBeVisible();
  // Once the slide has ended, the page has its width and height, and its header is as it was.
  await expect.poll(async () => (await main.boundingBox())!.x).toBeLessThanOrEqual(before.x);
  await page.waitForTimeout(400);
  const after = (await main.boundingBox())!;
  expect(after.width).toBeCloseTo(before.width, 0);
  expect((await page.locator(".top").boundingBox())!.height).toBeCloseTo(headerBefore.height, 0);
  expect(after.x).toBeGreaterThanOrEqual(0);
  // Where the screen has room, the page clears the panel.
  const p = (await panel.boundingBox())!;
  const room = page.viewportSize()!.width - p.width;
  if (room >= before.width + 16) expect(after.x + after.width).toBeLessThanOrEqual(p.x);
  expect(await headerOverlaps(page)).toEqual([]);
  await expect(page).toHaveScreenshot("chat-open.png");
});

test("a chat with Claude: its reply, and a card for what it logged", async ({ page }) => {
  await page.locator(".top .chat-toggle").click();
  const panel = page.locator(".chat-panel:not([hidden])");
  await panel.locator("textarea").fill("I had a banana");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(panel.locator(".claude-chat-write")).toContainText("Logged: Banana, raw (120 g)");
  await expect(panel.locator(".msg-assistant").last()).toContainText("Logged a medium banana");
  await page.waitForTimeout(400);
  await expect(panel).toHaveScreenshot("chat-reply.png");
});
