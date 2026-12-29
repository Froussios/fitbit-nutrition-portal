import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakeBackend } from "./fake-backend";

/**
 * The app on a phone (DR-23: not a target, but the basics must look normal). Each test checks the layout first, which
 * holds on any system, then compares a screenshot, which catches what the checks don't describe.
 */

test.beforeEach(async ({ page }) => {
  await fakeBackend(page);
  await page.goto("/");
  // The diary has loaded, and the totals card has its figures.
  await expect(page.locator(".diary-card tbody tr").first()).toBeVisible();
  await expect(page.locator(".day-delta")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
});

/** Opens the Saved meals tab, once the meals have loaded. */
async function savedMeals(page: Page): Promise<Locator> {
  await page.locator("#tab-meals").click();
  const panel = page.locator("#panel-meals");
  await expect(panel.locator(".meal").first()).toBeVisible();
  return panel;
}

interface LayoutProblem {
  readonly what: string;
  readonly problem: string;
}

/**
 * What doesn't look normal inside `root`: anything that makes the page scroll sideways or sticks out of the screen
 * (outside a box that scrolls on purpose, such as the diary table), and text squeezed narrower than it needs, as
 * when a name gets a sliver of a grid and wraps a word or two to a line.
 */
async function layoutProblems(root: Locator): Promise<LayoutProblem[]> {
  return root.evaluate((rootEl) => {
    const problems: { what: string; problem: string }[] = [];
    const viewport = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > viewport + 1) {
      problems.push({ what: "page", problem: `scrolls sideways: ${document.documentElement.scrollWidth}px wide on a ${viewport}px screen` });
    }
    const describe = (e: Element) => {
      const text = (e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
      const cls = e.getAttribute("class");
      return `<${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${cls ? `.${cls.split(" ").join(".")}` : ""}>${text ? ` "${text}"` : ""}`;
    };
    const visible = (e: Element) => {
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      // Either side may be 0: a name squeezed to no width at all, its letters stacked one a line, is the worst case.
      return s.visibility !== "hidden" && s.display !== "none" && (r.width > 0 || r.height > 0) && !e.closest(".visually-hidden");
    };
    const inScroller = (e: Element) => {
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true;
      }
      return false;
    };
    // Text is measured as the page sets it, in a hidden span with the element's font: a canvas would leave out its
    // numeric variant (tabular figures, which differ in width from the default ones) and its letter spacing.
    const probe = document.createElement("span");
    probe.style.cssText = "position: absolute; visibility: hidden; white-space: pre; left: 0; top: 0";
    document.body.append(probe);
    const measure = (text: string, s: CSSStyleDeclaration) => {
      for (const p of ["fontFamily", "fontSize", "fontStyle", "fontWeight", "fontStretch", "fontVariantNumeric", "fontFeatureSettings", "fontVariationSettings", "letterSpacing"] as const) probe.style[p] = s[p];
      probe.textContent = text;
      return probe.getBoundingClientRect().width;
    };
    const ownText = (e: Element) =>
      [...e.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent ?? "")
        .join("")
        .replace(/\s+/g, " ")
        .trim();

    for (const e of rootEl.querySelectorAll("*")) {
      if (!visible(e) || e.closest("svg")) continue;
      const r = e.getBoundingClientRect();
      if ((r.right > viewport + 1 || r.left < -1) && !inScroller(e)) {
        problems.push({ what: describe(e), problem: `sticks out of the screen (${Math.round(r.left)}px to ${Math.round(r.right)}px of ${viewport}px)` });
      }
      const text = ownText(e);
      if (text.length < 2) continue;
      const s = getComputedStyle(e);
      if (s.display === "inline") continue;
      // The room the text needs: all of it on one line, or 8em when it is longer, so that a few words fit a line.
      const needed = Math.min(measure(text, s), 8 * parseFloat(s.fontSize));
      const room = e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
      if (room + 1 < needed) {
        problems.push({ what: describe(e), problem: `squeezed: ${Math.round(room)}px wide for text that needs ${Math.round(needed)}px` });
      }
    }
    probe.remove();
    return problems;
  });
}

test("the diary page", async ({ page }) => {
  expect(await layoutProblems(page.locator("main"))).toEqual([]);
  await expect(page).toHaveScreenshot("diary-page.png", { fullPage: true });
});

test("the saved meals tab", async ({ page }) => {
  const panel = await savedMeals(page);
  await panel.locator(".meal-ingredients summary").first().click();
  expect(await layoutProblems(page.locator(".entry-card"))).toEqual([]);
  await expect(page.locator(".entry-card")).toHaveScreenshot("saved-meals.png");
});

test("editing a saved meal", async ({ page }) => {
  const panel = await savedMeals(page);
  await panel.locator(".meal").filter({ hasText: "Chicken burrito bowl" }).getByRole("button", { name: "Edit" }).click();
  await expect(panel.locator(".prep-builder")).toBeVisible();
  expect(await layoutProblems(page.locator(".entry-card"))).toEqual([]);
  await expect(page.locator(".entry-card")).toHaveScreenshot("edit-saved-meal.png");
});

test("the meal prep tab", async ({ page }) => {
  await page.locator("#tab-prep").click();
  await expect(page.locator("#panel-prep .prep").first()).toBeVisible();
  expect(await layoutProblems(page.locator(".entry-card"))).toEqual([]);
  await expect(page.locator(".entry-card")).toHaveScreenshot("meal-prep.png");
});

test("logging a saved meal", async ({ page }) => {
  const panel = await savedMeals(page);
  await panel.locator(".meal").filter({ hasText: "Chicken burrito bowl" }).getByRole("button", { name: "Log" }).click();
  const form = page.locator("#panel-log");
  await expect(form.locator(".meal-fields")).toBeVisible();
  // One amount changed and one ingredient left out, as when adjusting the meal for one entry.
  await form.getByLabel("Rice, white, boiled, amount in g").fill("150");
  await form.getByRole("button", { name: "Leave out Cheddar cheese, grated" }).click();
  expect(await layoutProblems(page.locator(".entry-card"))).toEqual([]);
  await expect(page.locator(".entry-card")).toHaveScreenshot("log-saved-meal.png");
});

test("adding an ingredient to a saved meal as it is logged", async ({ page }) => {
  const panel = await savedMeals(page);
  await panel.locator(".meal").filter({ hasText: "Chicken burrito bowl" }).getByRole("button", { name: "Log" }).click();
  const form = page.locator("#panel-log");
  // Folded until asked for: most meals are logged as saved.
  await expect(form.locator("#meal-add-food")).toBeHidden();
  await form.getByText("Add an ingredient", { exact: true }).click();
  await expect(form.locator("#meal-add-food")).toBeFocused();
  expect(await layoutProblems(page.locator(".entry-card"))).toEqual([]);
  await expect(page.locator(".entry-card")).toHaveScreenshot("log-saved-meal-add.png");
});

test("logging a food", async ({ page }) => {
  const food = page.locator("#food");
  await food.fill("oats");
  await page.locator(".opt").filter({ hasText: "Rolled oats" }).first().click();
  await expect(page.locator("#qty")).toBeVisible();
  await page.locator("#qty").fill("60 g");
  expect(await layoutProblems(page.locator(".log-area"))).toEqual([]);
  await expect(page.locator(".log-area")).toHaveScreenshot("log-food.png");
});

test("searching for a food", async ({ page }) => {
  // Generic foods whose serving labels are long: the name keeps its room, and the serving wraps beside it.
  await page.locator("#food").fill("turkey drumstick");
  const list = page.getByRole("listbox", { name: "Matching foods" });
  await expect(list.locator(".opt").filter({ hasText: "1 small drumstick" }).first()).toBeVisible();
  expect(await layoutProblems(list)).toEqual([]);
  // The list hangs below the form, over the diary: the screen as a whole shows it.
  await expect(page).toHaveScreenshot("search-food.png");
});

test("tapping into the food search raises it to the top, past the header (DR-61)", async ({ page }) => {
  const food = page.locator("#food");
  const combo = page.locator(".log-area .combo").first();
  // Focus that the app moves to the field leaves the page where it is.
  await food.focus();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await food.blur();

  await food.tap();
  await expect(food).toBeFocused();
  // The header scrolls away with the page, and the page's scroll padding leaves 8px above the field.
  await expect.poll(async () => (await combo.boundingBox())!.y).toBeLessThanOrEqual(10);
  expect((await combo.boundingBox())!.y).toBeGreaterThanOrEqual(7);
  const header = (await page.locator(".top").boundingBox())!;
  expect(header.y + header.height).toBeLessThanOrEqual(0);

  await food.fill("turkey drumstick");
  const list = page.getByRole("listbox", { name: "Matching foods" });
  await expect(list.locator(".opt").first()).toBeVisible();
  expect(await layoutProblems(list)).toEqual([]);
  // The list ends within the screen, where the keyboard would leave it.
  const box = (await list.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);

  // Once the search loses focus, the header is back at the top.
  await food.blur();
  await expect.poll(async () => (await page.locator(".top").boundingBox())!.y).toBe(0);
});

test("an explanation opens from its (i) button", async ({ page }) => {
  await page.getByRole("button", { name: "About the dashboard" }).click();
  const note = page.locator(".info-note:popover-open");
  await expect(note).toBeVisible();
  await expect(note.locator("li")).toHaveCount(4);
  await expect(note).toContainText("7 days to it");
  const box = (await note.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expect(note).toHaveScreenshot("info-note.png");
  await page.keyboard.press("Escape");
  await expect(note).toBeHidden();
});

test("the notes tab", async ({ page }) => {
  // The tab counts every note waiting, filled, as work still to do (DR-58).
  await expect(page.locator("#tab-notes .count.waiting")).toHaveText("3");
  await page.locator("#tab-notes").click();
  const panel = page.locator("#panel-notes");
  await expect(panel.locator(".note-item")).toHaveCount(3);
  await expect(panel.locator(".note-thumb img")).toBeVisible();
  expect(await layoutProblems(page.locator(".entry-card"))).toEqual([]);
  await expect(page.locator(".entry-card")).toHaveScreenshot("notes.png");
});

test("a quick note waiting in the diary", async ({ page }) => {
  // Not counted in the day's totals, and says so beside them; in the diary, a slim row under its meal.
  await expect(page.locator(".note-chip")).toHaveText("1 not counted");
  const row = page.locator("tr.note-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("half a ham sandwich, flat white");
  await expect(row.locator(".note-thumb img")).toBeVisible();
  expect(await layoutProblems(page.locator(".diary-card"))).toEqual([]);
  await expect(page.locator(".diary-card")).toHaveScreenshot("diary-note.png");
});

test("logging a quick note", async ({ page }) => {
  await page.locator("tr.note-row").getByRole("button", { name: /^Log the note/ }).click();
  const form = page.locator("#panel-log");
  await expect(form.locator(".note-pin")).toContainText("half a ham sandwich, flat white");
  // The note's time and meal, unless they are changed.
  await expect(form.locator("#time")).toHaveValue("2026-11-19T12:40");
  await expect(form.locator("#meal-lunch")).toBeChecked();
  await expect(form.locator("#note-add-food")).toBeFocused();
  await form.locator("#note-add-food").fill("oats");
  await form.locator(".opt").filter({ hasText: "Rolled oats" }).first().click();
  await form.locator("#note-add-qty").fill("40 g");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form.locator(".note-fields .ingredients li")).toHaveCount(1);
  await expect(form.getByRole("button", { name: "Log and remove note" })).toBeVisible();
  expect(await layoutProblems(page.locator(".entry-card"))).toEqual([]);
  await expect(page.locator(".entry-card")).toHaveScreenshot("log-note.png");
});

test("saving a quick note from the search", async ({ page }) => {
  const food = page.locator("#food");
  await food.fill("pho from the stall");
  const row = page.getByRole("option", { name: /Save as a quick note/ });
  await expect(row).toBeVisible();
  expect(await layoutProblems(page.getByRole("listbox", { name: "Matching foods" }))).toEqual([]);
  await food.press("Control+Enter");
  await expect(page.locator("#panel-log .form-status")).toContainText("Quick note saved.");
  await expect(food).toHaveValue("");
  await expect(page.locator("#tab-notes .count.waiting")).toHaveText("4");
});

test("the quick note sheet", async ({ page }) => {
  await page.getByRole("button", { name: "Quick note" }).click();
  const sheet = page.locator("dialog.note-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator("#note-text")).toBeFocused();
  // The meal is guessed from the clock: 13:05 is lunch.
  await expect(sheet.getByRole("button", { name: "Lunch" })).toHaveAttribute("aria-pressed", "true");
  await sheet.locator("#note-text").fill("leftover pasta, a few spoons");
  expect(await layoutProblems(sheet)).toEqual([]);
  await expect(page).toHaveScreenshot("quick-note-sheet.png");
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator(".toast")).toContainText("Quick note saved");
});

test("the chat, open on a phone: over the diary, inside the screen", async ({ page }) => {
  await expect(page.locator(".top .chat-toggle")).toHaveCount(1);
  await page.locator(".top .chat-toggle").click();
  const panel = page.locator(".chat-panel:not([hidden])");
  await panel.locator("textarea").fill("I had a banana");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(panel.locator(".msg-assistant").last()).toContainText("Logged a medium banana");
  await page.waitForTimeout(400);
  const box = (await panel.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await expect(page).toHaveScreenshot("chat-open.png");
});
