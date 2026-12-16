// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalFoodCatalog } from "../src/food/catalog";
import { createFoodCombobox } from "../src/ui/food-combobox";
import { phoneSearch, RAISED_CLASS, type PhoneSearch } from "../src/ui/phone-search";

/** A field with its dropdown, as the food search lays them out, and whether it is on a phone. */
function setup(onPhone = true) {
  const input = document.createElement("input");
  const list = document.createElement("ul");
  list.hidden = true;
  const box = document.createElement("div");
  box.append(input, list);
  document.body.append(box);
  const scroll = page();
  const phone = { on: onPhone };
  const search = phoneSearch(box, input, list, { phone: () => phone.on });
  return { input, list, box, scroll, phone, search };
}

/**
 * A page 3000px tall on an 800px screen, scrolled to `y`: `scroll` records each place the page is scrolled to, and the
 * field sits 200px down the screen until the page moves.
 */
function page(y = 0, fieldAt = 200) {
  let at = y;
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => at);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(3000);
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(((o: ScrollToOptions) => (at = o.top ?? at)) as typeof window.scrollTo);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { top: this.tagName === "DIV" ? fieldAt + y - at : 0 } as DOMRect;
  });
  /** Where the page was scrolled to, in order. */
  const places = () => scroll.mock.calls.map(([o]) => (o as ScrollToOptions).top!);
  return Object.assign(scroll, { places, moveField: (to: number) => (fieldAt = to) });
}

/** Lets the page glide for `ms`, frame by frame. */
const glideFor = (ms = 1000) => vi.advanceTimersByTime(ms);

const tap = (input: HTMLElement, pointerType = "touch") => input.dispatchEvent(new PointerEvent("pointerdown", { pointerType, bubbles: true }));

let searches: PhoneSearch[] = [];
const track = <T extends { search: PhoneSearch }>(t: T): T => (searches.push(t.search), t);

beforeEach(() => {
  searches = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
});
afterEach(() => {
  for (const s of searches) s.dispose();
  document.body.replaceChildren();
  document.documentElement.classList.remove(RAISED_CLASS);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("raising the food search on a phone", () => {
  it("raises the field to the top on the tap that focuses it, gliding there from rest without going past", () => {
    const { input, scroll } = track(setup());
    tap(input);
    input.focus();
    glideFor();
    const places = scroll.places();
    // The field was 200px down: the page ends 192px down, so that it is 8px from the top.
    expect(places.at(-1)).toBe(192);
    expect(places.length).toBeGreaterThan(10);
    const steps = places.slice(1).map((y, i) => y - places[i]!);
    // Every step is forwards: nothing past the mark and back.
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...places)).toBe(192);
    // It sets off slowly, picks up speed, and slows down again into place.
    const fastest = steps.indexOf(Math.max(...steps));
    expect(steps[1]!).toBeLessThan(steps[fastest]!);
    expect(steps.at(-2)!).toBeLessThan(steps[fastest]!);
  });

  it("looks settled within half a second", () => {
    const { input, scroll } = track(setup());
    tap(input);
    input.focus();
    glideFor(400);
    expect(192 - scroll.places().at(-1)!).toBeLessThan(10);
  });

  it("jumps straight there when the user asks for less motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    const { input, scroll } = track(setup());
    tap(input);
    input.focus();
    expect(scroll.places()).toEqual([192]);
  });

  it("sends the header off from where it stuck when the page was already scrolled, and puts it back on blur", () => {
    const header = document.createElement("header");
    header.className = "top";
    document.body.append(header);
    const { input, scroll } = track(setup());
    // Scrolled 500px down, the field 200px down the screen: the header stuck at the top, its own place out of sight.
    window.scrollTo({ top: 500 });
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const raised = document.documentElement.classList.contains(RAISED_CLASS);
      return { top: this === header ? (raised ? -window.scrollY : 0) : 700 - window.scrollY } as DOMRect;
    });
    tap(input);
    input.focus();
    expect(header.style.transform).toBe("translateY(500px)");
    glideFor(100);
    const partway = Number(/translateY\((.+)px\)/.exec(header.style.transform)![1]);
    expect(partway).toBeGreaterThan(0);
    expect(partway).toBeLessThan(500);
    input.blur();
    expect(header.style.transform).toBe("");
    const moves = scroll.mock.calls.length;
    glideFor();
    expect(scroll.mock.calls.length).toBe(moves);
  });

  it("ends with the header in its own place once the page is there", () => {
    const header = document.createElement("header");
    header.className = "top";
    document.body.append(header);
    const { input, scroll } = track(setup());
    window.scrollTo({ top: 500 });
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const raised = document.documentElement.classList.contains(RAISED_CLASS);
      return { top: this === header ? (raised ? -window.scrollY : 0) : 700 - window.scrollY } as DOMRect;
    });
    tap(input);
    input.focus();
    glideFor();
    expect(scroll.places().at(-1)).toBe(692);
    expect(header.style.transform).toBe("");
  });

  it("stops gliding when the user touches the page, and the keyboard opening then leaves it where they have it", () => {
    const listeners: Record<string, () => void> = {};
    vi.stubGlobal("visualViewport", { offsetTop: 0, height: 450, addEventListener: (type: string, f: () => void) => (listeners[type] = f), removeEventListener() {} });
    const header = document.createElement("header");
    header.className = "top";
    document.body.append(header);
    const settle = vi.spyOn(header, "animate").mockImplementation(() => ({ cancel() {} }) as unknown as Animation);
    const { input, scroll } = track(setup());
    window.scrollTo({ top: 500 });
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const raised = document.documentElement.classList.contains(RAISED_CLASS);
      return { top: this === header ? (raised ? -window.scrollY : 0) : 700 - window.scrollY } as DOMRect;
    });
    tap(input);
    input.focus();
    glideFor(50);
    window.dispatchEvent(new Event("touchstart"));
    const moves = scroll.mock.calls.length;
    glideFor();
    scroll.moveField(260);
    listeners["resize"]!();
    glideFor();
    expect(scroll.mock.calls.length).toBe(moves);
    // The header settles into its own place instead of jumping there.
    expect(header.style.transform).toBe("");
    expect(settle).toHaveBeenCalledOnce();
    expect((settle.mock.calls[0]![0] as Keyframe[])[1]).toEqual({ transform: "none" });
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

  it("brings the header back if the field doesn't get focus back on return to the page", () => {
    const { input } = track(setup());
    tap(input);
    input.focus();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    input.blur();
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(1);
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
    glideFor();
    input.dispatchEvent(new MouseEvent("click"));
    input.blur();
    window.scrollTo({ top: 0 });
    scroll.mockClear();
    tap(input);
    input.focus();
    glideFor();
    expect(scroll.places().at(-1)).toBe(192);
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

  it("follows the field when the keyboard moves it just after the tap, without a jump, and not later", () => {
    const listeners: Record<string, () => void> = {};
    vi.stubGlobal("visualViewport", { offsetTop: 0, height: 450, addEventListener: (type: string, f: () => void) => (listeners[type] = f), removeEventListener() {} });
    const { input, scroll } = track(setup());
    tap(input);
    input.focus();
    glideFor(150);
    // The keyboard opens mid-glide and the page's layout moves the field 60px further down.
    scroll.moveField(260);
    listeners["resize"]!();
    glideFor();
    const places = scroll.places();
    expect(places.at(-1)).toBe(252);
    const steps = places.slice(1).map((y, i) => Math.abs(y - places[i]!));
    expect(Math.max(...steps)).toBeLessThan(40);
    // The user scrolling the page is never undone.
    const moves = scroll.mock.calls.length;
    listeners["scroll"]!();
    expect(scroll.mock.calls.length).toBe(moves);
    // Long after the tap, the keyboard opening leaves the page where it is.
    vi.advanceTimersByTime(2000);
    scroll.moveField(300);
    listeners["resize"]!();
    glideFor();
    expect(scroll.mock.calls.length).toBe(moves);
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
    const scroll = page();
    tap(combobox.input);
    combobox.input.focus();
    glideFor();
    expect(scroll.places().at(-1)).toBe(192);
    combobox.dispose();
  });
});
