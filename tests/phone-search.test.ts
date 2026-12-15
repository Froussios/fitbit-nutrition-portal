// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalFoodCatalog } from "../src/food/catalog";
import { createFoodCombobox } from "../src/ui/food-combobox";
import { phoneSearch, RAISED_CLASS, SLIDE_MS, type PhoneSearch } from "../src/ui/phone-search";

/** A field with its dropdown, as the food search lays them out, and whether it is on a phone. */
function setup(onPhone = true) {
  const input = document.createElement("input");
  const list = document.createElement("ul");
  list.hidden = true;
  const box = document.createElement("div");
  box.append(input, list);
  document.body.append(box);
  const scroll = vi.spyOn(box, "scrollIntoView").mockImplementation(() => {});
  const phone = { on: onPhone };
  const search = phoneSearch(box, input, list, { phone: () => phone.on });
  return { input, list, box, scroll, phone, search };
}

const tap = (input: HTMLElement, pointerType = "touch") => input.dispatchEvent(new PointerEvent("pointerdown", { pointerType, bubbles: true }));

let searches: PhoneSearch[] = [];
const track = <T extends { search: PhoneSearch }>(t: T): T => (searches.push(t.search), t);

beforeEach(() => {
  searches = [];
});
afterEach(() => {
  for (const s of searches) s.dispose();
  document.body.replaceChildren();
  document.documentElement.classList.remove(RAISED_CLASS);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("raising the food search on a phone", () => {
  it("raises the field to the top on the tap that focuses it", () => {
    const { input, scroll } = track(setup());
    tap(input);
    input.focus();
    expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "instant" });
  });

  it("slides the page up to its raised place, unless the user asks for less motion", () => {
    const { input, box } = track(setup());
    const top = vi.spyOn(box, "getBoundingClientRect").mockReturnValueOnce({ top: 200 } as DOMRect).mockReturnValue({ top: 8 } as DOMRect);
    const animate = vi.spyOn(document.body, "animate").mockImplementation(() => ({ cancel() {} }) as unknown as Animation);
    tap(input);
    input.focus();
    expect(top).toHaveBeenCalledTimes(2);
    expect(animate).toHaveBeenCalledWith([{ transform: "translateY(192px)" }, { transform: "none" }], { duration: SLIDE_MS, easing: "ease-out" });

    input.blur();
    animate.mockClear();
    top.mockReturnValueOnce({ top: 200 } as DOMRect);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    tap(input);
    input.focus();
    expect(animate).not.toHaveBeenCalled();
  });

  it("slides the header from where it stuck when the page was already scrolled, and stops the slide on blur", () => {
    const main = document.createElement("main");
    const header = document.createElement("header");
    header.className = "top";
    document.body.append(main);
    const { input, box } = track(setup());
    main.append(header, box);
    // Scrolled 500px down: the header stuck at the top; the raise moves the field up 192px and the header out of sight.
    vi.spyOn(box, "getBoundingClientRect").mockReturnValueOnce({ top: 200 } as DOMRect).mockReturnValue({ top: 8 } as DOMRect);
    vi.spyOn(header, "getBoundingClientRect").mockReturnValueOnce({ top: 0 } as DOMRect).mockReturnValue({ top: -692 } as DOMRect);
    const cancel = vi.fn();
    const pageSlide = vi.spyOn(main, "animate").mockImplementation(() => ({ cancel }) as unknown as Animation);
    const headerSlide = vi.spyOn(header, "animate").mockImplementation(() => ({ cancel }) as unknown as Animation);
    tap(input);
    input.focus();
    expect(pageSlide.mock.calls[0]![0]).toEqual([{ transform: "translateY(192px)" }, { transform: "none" }]);
    expect(headerSlide.mock.calls[0]![0]).toEqual([{ transform: "translateY(500px)" }, { transform: "none" }]);
    input.blur();
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("lets the header scroll away until the field loses focus, keeping the next field in sight", () => {
    const { input, box } = track(setup());
    const amount = document.createElement("input");
    box.after(amount);
    const amountScroll = vi.spyOn(amount, "scrollIntoView").mockImplementation(() => {});
    const root = document.documentElement.classList;
    tap(input);
    input.focus();
    expect(root.contains(RAISED_CLASS)).toBe(true);
    amount.focus();
    expect(root.contains(RAISED_CLASS)).toBe(false);
    expect(amountScroll).toHaveBeenCalledWith({ block: "nearest", behavior: "instant" });
  });

  it("keeps the header away while the user is in another app or tab", () => {
    const { input } = track(setup());
    tap(input);
    input.focus();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    input.blur();
    expect(document.documentElement.classList.contains(RAISED_CLASS)).toBe(true);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    input.focus();
    input.blur();
    expect(document.documentElement.classList.contains(RAISED_CLASS)).toBe(false);
  });

  it("brings the header back if the field doesn't get focus back on return to the page", async () => {
    const { input } = track(setup());
    tap(input);
    input.focus();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    input.blur();
    window.dispatchEvent(new Event("focus"));
    await new Promise((r) => setTimeout(r));
    expect(document.documentElement.classList.contains(RAISED_CLASS)).toBe(false);
  });

  it("leaves the page and the header where they are when the app moves focus to the field", () => {
    const { input, scroll } = track(setup());
    input.focus();
    expect(scroll).not.toHaveBeenCalled();
    expect(document.documentElement.classList.contains(RAISED_CLASS)).toBe(false);
  });

  it("leaves the page where it is for a tap on a field that already has focus, and for focus after it", () => {
    const { input, scroll } = track(setup());
    input.focus();
    tap(input);
    input.dispatchEvent(new MouseEvent("click"));
    input.blur();
    input.focus();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("leaves the page where it is when a touch scrolled the page instead of tapping", () => {
    const { input, scroll } = track(setup());
    tap(input);
    input.dispatchEvent(new PointerEvent("pointercancel", { pointerType: "touch" }));
    input.focus();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("does nothing for a mouse, or on a screen wider than a phone", () => {
    const mouse = track(setup());
    tap(mouse.input, "mouse");
    mouse.input.focus();
    expect(mouse.scroll).not.toHaveBeenCalled();

    const wide = track(setup(false));
    tap(wide.input);
    wide.input.focus();
    expect(wide.scroll).not.toHaveBeenCalled();
  });

  it("raises the field again on every tap that focuses it", () => {
    const { input, scroll } = track(setup());
    tap(input);
    input.focus();
    input.dispatchEvent(new MouseEvent("click"));
    input.blur();
    tap(input);
    input.focus();
    expect(scroll).toHaveBeenCalledTimes(2);
  });
});

describe("fitting the dropdown above the keyboard", () => {
  /** The keyboard covers the bottom of an 800px screen, so 450px are in sight. */
  function keyboardOpen() {
    vi.stubGlobal("visualViewport", { offsetTop: 0, height: 450, addEventListener() {}, removeEventListener() {} });
  }

  it("keeps the open list above the keyboard", () => {
    keyboardOpen();
    const { list, search } = track(setup());
    list.hidden = false;
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue({ top: 170 } as DOMRect);
    search.fit();
    expect(list.style.getPropertyValue("--combo-room")).toBe(`${450 - 170 - 8}px`);
  });

  it("raises the field again when the keyboard opens just after the tap, and not later", () => {
    const listeners: Record<string, () => void> = {};
    vi.stubGlobal("visualViewport", { offsetTop: 0, height: 450, addEventListener: (type: string, f: () => void) => (listeners[type] = f), removeEventListener() {} });
    vi.useFakeTimers();
    try {
      const { input, scroll } = track(setup());
      tap(input);
      input.focus();
      listeners["resize"]!();
      expect(scroll).toHaveBeenCalledTimes(2);
      // The user scrolling the page is never undone.
      listeners["scroll"]!();
      expect(scroll).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(2000);
      listeners["resize"]!();
      expect(scroll).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps about three rows when the keyboard leaves less", () => {
    keyboardOpen();
    const { list, search } = track(setup());
    list.hidden = false;
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue({ top: 400 } as DOMRect);
    search.fit();
    expect(list.style.getPropertyValue("--combo-room")).toBe("140px");
  });

  it("leaves the list's height to the stylesheet when it is closed, or off a phone", () => {
    const closed = track(setup());
    closed.list.style.setProperty("--combo-room", "200px");
    closed.search.fit();
    expect(closed.list.style.getPropertyValue("--combo-room")).toBe("");

    const wide = track(setup(false));
    wide.list.hidden = false;
    wide.search.fit();
    expect(wide.list.style.getPropertyValue("--combo-room")).toBe("");
  });
});

describe("the food search", () => {
  it("is raised on a phone when tapped", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 600px)" }));
    const combobox = createFoodCombobox(new LocalFoodCatalog([]), { id: "food", onChoose() {}, onCustom() {}, onEdit() {} });
    document.body.append(combobox.element);
    const scroll = vi.spyOn(combobox.element, "scrollIntoView").mockImplementation(() => {});
    tap(combobox.input);
    combobox.input.focus();
    expect(scroll).toHaveBeenCalledOnce();
    combobox.dispose();
  });
});
