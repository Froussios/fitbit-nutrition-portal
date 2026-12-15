/**
 * The food search on a phone (DR-61). Tapping into the field raises it to the top of the screen, and the header (the
 * app's name and the day) scrolls away with the page until the field loses focus, so that the dropdown has all the room
 * between the field and the on-screen keyboard; and the dropdown is kept above the keyboard, so that its last rows can
 * be scrolled into sight. A desktop browser is left as it was.
 */

/** The page's header (DR-53), which scrolls away while a raised search has focus. */
const HEADER = "header.top";
/** On the page's root while a raised search has focus: the stylesheet then lets the header scroll away. */
export const RAISED_CLASS = "search-raised";

/** Whether the screen is phone-sized: the stylesheet's phone breakpoint (DR-23). */
export const phoneScreen = (): boolean => typeof matchMedia === "function" && matchMedia("(max-width: 600px)").matches;

/** A tap counts as the one that focused the field when the focus comes this soon after it. */
const TAP_MS = 2000;
/** After the field is raised, the keyboard opening within this long raises it again, in case the browser moved it. */
const KEYBOARD_MS = 1500;
/** The dropdown keeps at least this much height, about three rows, even when the keyboard leaves less. */
const MIN_ROOM = 140;
/** How long the page takes to slide up to its raised place: quick, so that it reads as a move, not a wait. */
export const SLIDE_MS = 180;
/** Space left between the dropdown and the keyboard. */
const GAP = 8;

export interface PhoneSearchOptions {
  /** Whether to act: on a phone-sized screen, unless this says otherwise. */
  readonly phone?: () => boolean;
}

export interface PhoneSearch {
  /** Fits the dropdown above the keyboard; call when it opens or its rows change. */
  fit(): void;
  dispose(): void;
}

/**
 * Raises `box` (the field and its dropdown) to the top on the tap that focuses `input`, and fits `list` above the
 * keyboard while it is open. Only a touch focuses with a raise: a field focused by the app, such as the next
 * ingredient's, or a tap on a field that already has focus, leaves the page where it is.
 */
export function phoneSearch(box: HTMLElement, input: HTMLInputElement, list: HTMLElement, opts: PhoneSearchOptions = {}): PhoneSearch {
  const phone = opts.phone ?? phoneScreen;
  let tappedAt: number | undefined;
  let raisedAt: number | undefined;
  /** Whether this field has raised itself and holds the header out of the way. */
  let raised = false;
  /** The part of the page in sight, which the keyboard shrinks; absent in older browsers. */
  const visual = () => window.visualViewport ?? undefined;
  let watched: VisualViewport | undefined;

  /** The slide under way, stopped if the field loses focus before it ends. */
  let slides: Animation[] = [];

  const raise = () => {
    raisedAt = Date.now();
    raised = true;
    const header = document.querySelector<HTMLElement>(HEADER);
    const headerBefore = header?.getBoundingClientRect().top ?? 0;
    const before = box.getBoundingClientRect().top;
    // The header stops sticking (DR-53), and the page's scroll padding shrinks to match, so the field goes to the top.
    document.documentElement.classList.add(RAISED_CLASS);
    box.scrollIntoView({ block: "start", behavior: "instant" });
    const distance = before - box.getBoundingClientRect().top;
    slide(distance, header, header ? headerBefore - header.getBoundingClientRect().top - distance : 0);
  };

  /**
   * The page jumps to its raised place at once, so that the browser's own handling of the keyboard sees it there, and
   * is then drawn sliding up the `distance` it moved: the header slides out of sight instead of vanishing. On a page
   * already scrolled, the header, which stuck at the top, has further to go than the rest: `headerExtra` more.
   */
  const slide = (distance: number, header: HTMLElement | null, headerExtra: number) => {
    const page = box.closest("main") ?? document.body;
    if (Math.abs(distance) < 1 || typeof page.animate !== "function") return;
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timing = { duration: SLIDE_MS, easing: "ease-out" };
    const from = (dy: number) => [{ transform: `translateY(${dy}px)` }, { transform: "none" }];
    slides = [page.animate(from(distance), timing)];
    if (header && Math.abs(headerExtra) >= 1 && page.contains(header)) slides.push(header.animate(from(headerExtra), timing));
  };

  const fit = () => {
    if (list.hidden || !phone()) {
      list.style.removeProperty("--combo-room");
      return;
    }
    // What is in sight ends where the visual viewport does: above the keyboard, where the browser shrinks only that.
    const viewport = visual();
    const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
    const room = Math.floor(bottom - list.getBoundingClientRect().top - GAP);
    list.style.setProperty("--combo-room", `${Math.max(room, MIN_ROOM)}px`);
  };

  /**
   * The keyboard has opened or closed. Opening just after a raise, the browser may have moved the field to show it: raise
   * again. A keyboard closing that soon finds the field already at the top, so the raise changes nothing.
   */
  const onResize = () => {
    if (document.activeElement !== input) return;
    if (raisedAt !== undefined && Date.now() - raisedAt < KEYBOARD_MS) box.scrollIntoView({ block: "start", behavior: "instant" });
    fit();
  };
  /** The page has moved under the field, as the user scrolled it: the list keeps to what is in sight. */
  const onScroll = () => {
    if (document.activeElement === input) fit();
  };

  const onPointerDown = (ev: PointerEvent) => {
    tappedAt = ev.pointerType === "mouse" ? undefined : Date.now();
  };
  const forgetTap = () => (tappedAt = undefined);
  const onFocus = () => {
    const tapped = tappedAt !== undefined && Date.now() - tappedAt < TAP_MS;
    tappedAt = undefined;
    if (tapped && phone()) raise();
    watched = visual();
    watched?.addEventListener("resize", onResize);
    watched?.addEventListener("scroll", onScroll);
    window.addEventListener("scroll", onScroll, { passive: true });
  };
  /** Puts the header back, and stops following the keyboard and the page. */
  const lower = () => {
    for (const a of slides) a.cancel();
    slides = [];
    if (raised) document.documentElement.classList.remove(RAISED_CLASS);
    raised = false;
    raisedAt = undefined;
    watched?.removeEventListener("resize", onResize);
    watched?.removeEventListener("scroll", onScroll);
    watched = undefined;
    window.removeEventListener("scroll", onScroll);
  };
  const onBlur = (ev: FocusEvent) => {
    // Switching to another app or tab: the field gets focus back on return, raised as it was, header still away. If
    // the browser gives focus to nothing on return, the header comes back then.
    if (raised && !document.hasFocus()) {
      window.addEventListener("focus", () => setTimeout(() => document.activeElement !== input && lower()), { once: true });
      return;
    }
    const wasRaised = raised;
    lower();
    // The header sticks again, over the top of the screen: the field that takes focus next, such as Amount, stays in sight.
    // After lower(), so that the scroll padding makes room for the header again.
    if (wasRaised && ev.relatedTarget instanceof HTMLElement) ev.relatedTarget.scrollIntoView({ block: "nearest", behavior: "instant" });
  };

  input.addEventListener("pointerdown", onPointerDown);
  input.addEventListener("pointercancel", forgetTap);
  input.addEventListener("click", forgetTap);
  input.addEventListener("focus", onFocus);
  input.addEventListener("blur", onBlur);

  return {
    fit,
    dispose() {
      lower();
      input.removeEventListener("pointerdown", onPointerDown);
      input.removeEventListener("pointercancel", forgetTap);
      input.removeEventListener("click", forgetTap);
      input.removeEventListener("focus", onFocus);
      input.removeEventListener("blur", onBlur);
    },
  };
}
