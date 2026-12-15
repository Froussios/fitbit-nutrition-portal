/**
 * The food search on a phone (DR-61). Tapping into the field raises it to the top of the screen, under the header, so
 * that its dropdown has the room between the field and the on-screen keyboard; and the dropdown is kept above the
 * keyboard, so that its last rows can be scrolled into sight. A desktop browser is left as it was.
 */

/** Whether the screen is phone-sized: the stylesheet's phone breakpoint (DR-23). */
export const phoneScreen = (): boolean => typeof matchMedia === "function" && matchMedia("(max-width: 600px)").matches;

/** A tap counts as the one that focused the field when the focus comes this soon after it. */
const TAP_MS = 2000;
/** After the field is raised, the keyboard opening within this long raises it again, in case the browser moved it. */
const KEYBOARD_MS = 1500;
/** The dropdown keeps at least this much height, about three rows, even when the keyboard leaves less. */
const MIN_ROOM = 140;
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
  /** The part of the page in sight, which the keyboard shrinks; absent in older browsers. */
  const visual = () => window.visualViewport ?? undefined;
  let watched: VisualViewport | undefined;

  const raise = () => {
    raisedAt = Date.now();
    // The page's scroll padding keeps the sticky header (DR-53) from covering the field.
    box.scrollIntoView({ block: "start", behavior: "instant" });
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
  const onBlur = () => {
    raisedAt = undefined;
    watched?.removeEventListener("resize", onResize);
    watched?.removeEventListener("scroll", onScroll);
    watched = undefined;
    window.removeEventListener("scroll", onScroll);
  };

  input.addEventListener("pointerdown", onPointerDown);
  input.addEventListener("pointercancel", forgetTap);
  input.addEventListener("click", forgetTap);
  input.addEventListener("focus", onFocus);
  input.addEventListener("blur", onBlur);

  return {
    fit,
    dispose() {
      onBlur();
      input.removeEventListener("pointerdown", onPointerDown);
      input.removeEventListener("pointercancel", forgetTap);
      input.removeEventListener("click", forgetTap);
      input.removeEventListener("focus", onFocus);
      input.removeEventListener("blur", onBlur);
    },
  };
}
