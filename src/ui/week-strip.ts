/**
 * The week in the page header, as a way to choose the day (DR-55, beside DR-53's arrows, calendar and Today): seven days,
 * each a small column of the energy eaten with a line at the calories burnt, its weekday's initial and its date. A click
 * shows that day. The day shown is raised, and today carries a mark of its own wherever it is.
 *
 * The strip ends on today while the day shown is within the last 7 days, so that stepping through the week does not
 * move it; further back it ends on the day shown. Figures come from the week listings loaded so far (`eaten` and `burnt`,
 * by day): a day with none loaded has an empty column and says so.
 */

import { addCivilDays, formatCivilDate } from "../core/time";
import { el } from "./dom";
import { energyLabel, fmtEnergy } from "./format";

export interface WeekStripOptions {
  /** The day shown (YYYY-MM-DD). */
  readonly day: string;
  readonly today: string;
  /** Energy eaten in kcal by day, for the days loaded so far. */
  readonly eaten: ReadonlyMap<string, number>;
  /** Calories burnt in kcal by day, for the days loaded so far, with the activity scope only. */
  readonly burnt: ReadonlyMap<string, number>;
  readonly onPick: (day: string) => void;
}

/** The last day of the strip: today while `day` is in the 7 days ending on it, else `day` itself. */
export function stripEnd(day: string, today: string): string {
  return day >= addCivilDays(today, -6) ? today : day;
}

export function renderWeekStrip({ day, today, eaten, burnt, onPick }: WeekStripOptions): HTMLElement {
  const end = stripEnd(day, today);
  const days = Array.from({ length: 7 }, (_, i) => addCivilDays(end, i - 6));
  const top = Math.max(1, ...days.flatMap((d) => [eaten.get(d) ?? 0, burnt.get(d) ?? 0]));
  const pct = (kcal: number) => `${Math.min(100, (kcal / top) * 100).toFixed(1)}%`;
  return el(
    "ol",
    { class: "week-strip" },
    ...days.map((d) => {
      const written = formatCivilDate(d);
      const kcal = eaten.get(d);
      const out = burnt.get(d);
      const figures = kcal === undefined ? "not loaded yet" : [kcal > 0 ? `${fmtEnergy(kcal)} ${energyLabel()} eaten` : "nothing logged", out !== undefined && `${fmtEnergy(out)} ${energyLabel()} burnt`].filter(Boolean).join(", ");
      const label = `${written}${d === today ? ", today" : ""}: ${figures}`;
      return el(
        "li",
        {},
        el(
          "button",
          {
            type: "button",
            class: ["week-day", d === day && "shown", d === today && "today", kcal === undefined && "unknown"].filter(Boolean).join(" "),
            "aria-label": label,
            title: label,
            "aria-pressed": String(d === day),
            "aria-current": d === today ? "date" : undefined,
            onclick: () => onPick(d),
          },
          el(
            "span",
            { class: "week-plot", "aria-hidden": "true" },
            kcal !== undefined && kcal > 0 && el("span", { class: "week-bar", style: `height: ${pct(kcal)}` }),
            out !== undefined && el("span", { class: `week-burnt${d === today ? " partial" : ""}`, style: `bottom: ${pct(out)}` }),
          ),
          el("span", { class: "week-initial", "aria-hidden": "true" }, written.charAt(0)),
          el("span", { class: "week-date", "aria-hidden": "true" }, String(Number(d.slice(8)))),
        ),
      );
    }),
  );
}
