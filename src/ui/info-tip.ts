import { el } from "./dom";

const SVG_NS = "http://www.w3.org/2000/svg";

/** A circled "i", after Bootstrap Icons' info-circle (MIT). */
function infoIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const d of [
    "M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14m0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16",
    "m8.93 6.588-2.29.287-.082.38.45.083c.294.07.352.176.288.469l-.738 3.468c-.194.897.105 1.319.808 1.319.545 0 1.178-.252 1.465-.598l.088-.416c-.2.176-.492.246-.686.246-.275 0-.375-.193-.304-.533zM9 4.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0",
  ]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

let next = 0;

/** One short point of an explanation; false or undefined leaves it out. */
export type InfoPoint = string | false | undefined;

/** Puts an explanation in its note: one point as a line, several as a list, so a longer one is quick to scan. */
export function fillInfoNote(note: HTMLElement, points: readonly InfoPoint[]): void {
  const shown = points.filter((p): p is string => !!p);
  note.replaceChildren(shown.length === 1 ? el("p", {}, shown[0]) : el("ul", {}, shown.map((p) => el("li", {}, p))));
}

/**
 * An (i) button that opens an explanation in a popover, so that the explanation is not always on the page (DR-51).
 * A tap or a key opens it, and a tap outside or Escape closes it, since a title alone never shows on a touch screen.
 * Keep each point to one short sentence (DR-54).
 */
export function infoTip(label: string, ...points: InfoPoint[]): DocumentFragment {
  const id = `info-${++next}`;
  const note = el("div", { id, class: "info-note", popover: "auto" });
  fillInfoNote(note, points);
  const tip = document.createDocumentFragment();
  tip.append(el("button", { type: "button", class: "icon info", "aria-label": label, title: label, popovertarget: id }, infoIcon()), note);
  return tip;
}
