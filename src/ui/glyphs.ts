/**
 * Line glyphs that stand in for labels (DR-55): a meal is a time of day (sunrise, sun, moon, an apple for a snack), and
 * the energy eaten and burnt are a fork and a flame. Each is drawn in `currentColor`, so its colour comes from CSS, and
 * is hidden from assistive technology: whatever shows one also names what it stands for, in text or an accessible name.
 */

import { mealGroup, type MealGroup } from "../core/dashboard";

const SVG_NS = "http://www.w3.org/2000/svg";

const PATHS = {
  sunrise: "M3 18h18M7 18a5 5 0 0 1 10 0M12 6v3M5.2 10.2l1.6 1.6M18.8 10.2l-1.6 1.6M8 21h8",
  sun: "M12 8a4 4 0 1 1 0 8a4 4 0 1 1 0-8zM12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8",
  moon: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z",
  apple: "M12 8.2c-1.6-1.2-6.5-1.6-6.5 3.6 0 4.2 2.8 8.7 4.8 8.7.9 0 1.1-.5 1.7-.5s.8.5 1.7.5c2 0 4.8-4.5 4.8-8.7 0-5.2-4.9-4.8-6.5-3.6zM12 8.2c0-2.2 1-3.7 2.8-4.4",
  // No meal, or one the log form doesn't offer: an open circle, a time of day left blank.
  none: "M12 4.5a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15z",
  fork: "M7 3v5.5a2.5 2.5 0 0 0 5 0V3M9.5 3v18M16.5 21V3c-2 1.5-3 4-3 7.5h3",
  flame: "M12 21c-3.6 0-6-2.6-6-5.8 0-3.9 3.6-5.7 3.9-10.2 2.1 1.6 3.4 3.4 3.6 5.6 1-.7 1.6-1.7 1.8-2.9 1.9 1.9 2.7 4.5 2.7 7.4 0 3.3-2.4 5.9-6 5.9z",
  chevronLeft: "M14.5 6l-6 6 6 6",
  chevronRight: "M9.5 6l6 6-6 6",
  pot: "M4.5 10.5h15v4a5 5 0 0 1-5 5h-5a5 5 0 0 1-5-5zM2.5 10.5h2M19.5 10.5h2M9.5 7.5c0-1.2 1.2-1.3 1.2-2.5M13.5 7.5c0-1.2 1.2-1.3 1.2-2.5",
  bookmark: "M7 3.5h10v17l-5-3.6-5 3.6z",
  leaf: "M5 19c0-8.3 5.7-14 14-14 0 8.3-5.7 14-14 14zM5 19l7.5-7.5",
  plus: "M12 5v14M5 12h14",
  search: "M11 4.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13zM16 16l4.5 4.5",
  // A quick note (#164): a page with a folded corner and two lines of writing.
  note: "M6 3.5h8.5l3.5 3.5v13.5H6zM14.5 3.5V7H18M9 11.5h6M9 15h4",
  camera: "M4 8h3l1.5-2.5h7L17 8h3v11H4zM12 10.5a3.5 3.5 0 1 1 0 7a3.5 3.5 0 1 1 0-7z",
  // The chat: a speech bubble.
  chat: "M5 5.5h14v10H10l-4 3.5v-3.5H5z",
  cross: "M6.5 6.5l11 11M17.5 6.5l-11 11",
} as const;

export type GlyphName = keyof typeof PATHS;

export function glyph(name: GlyphName, className = "glyph"): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", PATHS[name]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

const MEAL_GLYPHS: Record<MealGroup, GlyphName> = { breakfast: "sunrise", lunch: "sun", dinner: "moon", snacks: "apple", other: "none" };

/** The glyph of a meal group, as the dashboard groups meals (DR-38). */
export function mealGroupGlyph(group: MealGroup): SVGElement {
  return glyph(MEAL_GLYPHS[group], `glyph meal-glyph meal-glyph-${group}`);
}

/** The glyph of a Google Health meal type: snack times (`BEFORE_LUNCH`...) take the snack's apple, and no meal an open circle. */
export function mealGlyph(mealType: string): SVGElement {
  return mealGroupGlyph(mealGroup(mealType));
}
