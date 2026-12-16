/**
 * The food search on a phone (DR-61). Tapping into the field raises it to the top of the screen, the page gliding up on
 * a spring, and the header (the app's name and the day) goes away with the page until the field loses focus, so that
 * the dropdown has all the room between the field and the on-screen keyboard; and the dropdown is kept above the
 * keyboard, so that its last rows can be scrolled into sight. A desktop browser is left as it was.
 */

/** The page's header (DR-53), which scrolls away while a raised search has focus. */
const HEADER = "header.top";
/** On the page's root while a raised search has focus: the stylesheet then lets the header scroll away. */
export const RAISED_CLASS = "search-raised";

/** Whether the screen is phone-sized: the stylesheet's phone breakpoint (DR-23). */
export const phoneScreen = (): boolean => typeof matchMedia === "function" && matchMedia("(max-width: 600px)").matches;

/** A tap counts as the one that focused the field when the focus comes this soon after it. */
const TAP_MS = 2000;
/** After the field is raised, the keyboard moving it within this long sends the page after it to its new place. */
const KEYBOARD_MS = 1500;
/** The dropdown keeps at least this much height, about three rows, even when the keyboard leaves less. */
const MIN_ROOM = 140;
/**
 * How briskly the page glides to its raised place, per second: the rate of a critically damped spring. The page sets off
 * from rest, so it has some weight, and eases into place without going past it; it looks settled after about 0.4 s.
 */
export const SPRING_RATE = 14;
/** Space left above the raised field, if the stylesheet's scroll padding while raised (8px) can't be read. */
const TOP_GAP = 8;
/** How long the header takes to settle into its place when the user stops the glide. */
const SETTLE_MS = 200;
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

  /** The page's glide to the raised field, under way; it follows the field if the keyboard moves it. */
  let glide: Glide | undefined;

  const raise = () => {
    raisedAt = Date.now();
    raised = true;
    // The header stops sticking (DR-53) and goes back to its place at the top of the page, but is drawn where it stuck,
    // so that it leaves with the page instead of vanishing: `offset` is how far it has to go besides.
    const header = document.querySelector<HTMLElement>(HEADER);
    const stuck = header?.getBoundingClientRect().top ?? 0;
    document.documentElement.classList.add(RAISED_CLASS);
    const offset = header ? stuck - header.getBoundingClientRect().top : 0;
    glideTo(target(), header, offset);
  };

  /** Where the page is scrolled to with the field at the top of the screen, as far as the page goes. */
  const target = () => {
    const root = document.documentElement;
    const end = Math.max(0, root.scrollHeight - window.innerHeight);
    const gap = parseFloat(getComputedStyle(root).scrollPaddingTop);
    const top = Number.isFinite(gap) ? gap : TOP_GAP;
    return Math.min(Math.max(window.scrollY + box.getBoundingClientRect().top - top, 0), end);
  };

  /** Moves the page to `to`, gliding unless the user asks for less motion, with the header (if any) `offset` behind. */
  const glideTo = (to: number, header: HTMLElement | null = null, offset = 0) => {
    stop();
    const from = window.scrollY;
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (Math.abs(to - from) < 1 || still || typeof requestAnimationFrame !== "function") {
      window.scrollTo({ top: to, behavior: "instant" });
      return;
    }
    const g: Glide = { from, to, at: from, speed: 0, t0: performance.now(), d0: from - to, v0: 0, header, offset, shift: offset, frame: 0 };
    glide = g;
    place(g);
    g.frame = requestAnimationFrame(step);
    window.addEventListener("touchstart", interrupt, { passive: true });
    window.addEventListener("wheel", interrupt, { passive: true });
  };

  /** One frame of the glide: where a critically damped spring released at `t0` has got to by `now`. */
  const step = (now: number) => {
    const g = glide;
    if (!g) return;
    const w = SPRING_RATE;
    const t = Math.max(0, now - g.t0) / 1000;
    const fade = Math.exp(-w * t);
    const d = (g.d0 + (g.v0 + w * g.d0) * t) * fade;
    g.speed = (g.v0 - w * (g.v0 + w * g.d0) * t) * fade;
    g.at = g.to + d;
    if (Math.abs(d) < 0.5 && Math.abs(g.speed) < 10) {
      g.at = g.to;
      place(g);
      stop();
      return;
    }
    place(g);
    g.frame = requestAnimationFrame(step);
  };

  /** Draws the glide where it has got to: the page scrolled, and the header the rest of its way behind. */
  const place = (g: Glide) => {
    window.scrollTo({ top: g.at, behavior: "instant" });
    if (!g.header || g.offset === 0) return;
    const span = g.to - g.from;
    const done = Math.abs(span) < 1 ? 1 : Math.min(Math.max((g.at - g.from) / span, 0), 1);
    g.shift = done >= 1 ? 0 : (1 - done) * g.offset;
    g.header.style.transform = g.shift === 0 ? "" : `translateY(${g.shift}px)`;
  };

  /** The field has moved: the glide carries on towards its new place from where it is, at the speed it has. */
  const retarget = (to: number) => {
    const g = glide;
    if (!g) return glideTo(to);
    g.from = g.at;
    g.to = to;
    g.d0 = g.at - to;
    g.v0 = g.speed;
    g.t0 = performance.now();
    g.offset = g.shift;
  };

  /** Ends the glide where it is, as it arrived or the field lost focus; the header goes back to its place. */
  const stop = () => {
    const g = glide;
    if (!g) return;
    glide = undefined;
    cancelAnimationFrame(g.frame);
    if (g.header) g.header.style.transform = "";
    window.removeEventListener("touchstart", interrupt);
    window.removeEventListener("wheel", interrupt);
  };

  /**
   * The user has taken hold of the page mid-glide: it stays where they have it, the keyboard no longer moves it, and the
   * header settles into its own place quickly instead of jumping there.
   */
  const interrupt = () => {
    const g = glide;
    if (!g) return;
    raisedAt = undefined;
    stop();
    if (g.header && Math.abs(g.shift) >= 1 && typeof g.header.animate === "function") {
      g.header.animate([{ transform: `translateY(${g.shift}px)` }, { transform: "none" }], { duration: SETTLE_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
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
   * The keyboard has opened or closed. Just after a raise, it may have moved the field, or the browser may have moved the
   * page to show it: the glide goes on to the field's place from where it is. A field already in place stays put.
   */
  const onResize = () => {
    if (document.activeElement !== input) return;
    if (raisedAt !== undefined && Date.now() - raisedAt < KEYBOARD_MS) {
      const to = target();
      if (glide || Math.abs(to - window.scrollY) >= 1) retarget(to);
    }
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
    stop();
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

/** The page's glide: from and to where it scrolls, where it is and how fast, and the spring's start. */
interface Glide {
  from: number;
  to: number;
  at: number;
  speed: number;
  /** When the spring was released, its distance to go then and its speed. */
  t0: number;
  d0: number;
  v0: number;
  header: HTMLElement | null;
  /** How far the header is drawn behind its place when the glide sets off. */
  offset: number;
  /** How far behind its place the header is drawn now. */
  shift: number;
  frame: number;
}

