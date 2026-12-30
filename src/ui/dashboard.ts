/**
 * The dashboard: the 7 days ending on the viewed day, each day's macronutrients and each day's energy by meal (DR-38).
 * The day itself is summed up in the card beside the log, so that it is seen at every entry (DR-47, DR-55). With the
 * activity scope, the calories burnt are set against the energy eaten: in that card's race, today's projected to
 * midnight (DR-62), and as a line on each day's column (DR-46). The card beside the log shows more as it grows taller
 * with the log card: the race and the macronutrients' shares, then the meals' legend, then the week (DR-49).
 */

import { averageBurnt, averageEnergy, byMealGroup, dailyTotals, dayBurnt, macroEnergy, MACROS, MEAL_GROUPS, totals, type DashboardEntry, type DayBurnt, type DayTotals, type HourlyKcal, type Macro, type MealGroup, type Totals } from "../core/dashboard";
import { canChoose, dayCount, dayCounts, leftOutReason, type CountRules, type DayCount } from "../core/day-count";
import { kcalToKj } from "../core/nutrients";
import { addCivilDays, formatCivilDate } from "../core/time";
import { formatNumber } from "../core/units";
import { signed, stackedColumns, type Column, type Series } from "./charts";
import { el } from "./dom";
import { glyph, mealGroupGlyph } from "./glyphs";
import { getEnergyUnit } from "./energy-unit";
import { energyLabel, fmtEnergy } from "./format";

const MACRO_NAMES: Record<Macro, string> = { protein: "Protein", carbohydrates: "Carbs", fat: "Fat" };
const MEAL_NAMES: Record<MealGroup, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snacks: "Snacks", other: "Other" };

export const MACRO_SERIES: readonly Series[] = MACROS.map((m) => ({ key: m, name: MACRO_NAMES[m], color: `--macro-${m}` }));
export const MEAL_SERIES: readonly Series[] = MEAL_GROUPS.map((g) => ({ key: g, name: MEAL_NAMES[g], color: `--meal-${g}`, glyph: () => mealGroupGlyph(g) }));

export interface DashboardOptions {
  /** The day the diary shows (YYYY-MM-DD). */
  readonly day: string;
  readonly today: string;
  /** The entries of `day`, or undefined while they load. */
  readonly dayEntries: readonly DashboardEntry[] | undefined;
  /** The entries of the 7 days ending on `day`, or undefined while they load or when they failed. */
  readonly weekEntries: readonly DashboardEntry[] | undefined;
  /** Said in place of the week's charts when there are no entries for it. */
  readonly weekStatus: string;
  /**
   * Calories burnt (kcal by YYYY-MM-DD) over the 7 days ending on `day`, today's only so far. Undefined leaves them out:
   * the activity scope was not granted, or they are loading or failed.
   */
  readonly burnt?: ReadonlyMap<string, number>;
  /**
   * The active share of `burnt` (kcal by YYYY-MM-DD), for the totals card's split into BMR and activity; undefined
   * leaves the split out.
   */
  readonly activeBurnt?: ReadonlyMap<string, number>;
  /** The active calories by hour over the 7 days ending today, for today's projection (DR-64); undefined falls back to the daily one. */
  readonly hourlyActive?: HourlyKcal;
  /** Said under the week's summary when the calories burnt could not be loaded. */
  readonly burntStatus?: string;
  /** The user's own word on whether a day counts towards averages (DR-66), by YYYY-MM-DD. */
  readonly choices?: ReadonlyMap<string, boolean>;
  /**
   * The calories burnt that decide which days count (DR-66), so that every view sets a day against the same usual day:
   * all those loaded so far, not only the viewed week's. Defaults to `burnt`.
   */
  readonly countBurnt?: ReadonlyMap<string, number>;
  /** Sets the user's word on a day: true counts it, false leaves it out, undefined goes back to the rule. */
  readonly onChoose?: (day: string, counts: boolean | undefined) => void;
}

/** Each of `days`' count towards averages (DR-66). */
function countsOf(days: readonly DayTotals[], rules: CountRules): Map<string, DayCount> {
  return dayCounts(
    days.map((d) => ({ day: d.day, energyKcal: d.total.energyKcal, entries: d.total.count })),
    rules,
  );
}

/** "Over 3 days: left out Sun 13, under half of …" — the tooltip that says which days an average is over. */
function averageTip(days: readonly DayTotals[], counts: ReadonlyMap<string, DayCount>): string {
  const counted = days.filter((d) => counts.get(d.day)?.counts).length;
  const out = days.flatMap((d) => {
    const c = counts.get(d.day)!;
    return c.counts || c.why === "empty" ? [] : [`${shortDay(d.day)}: ${leftOutReason(c, energy)}`];
  });
  const empty = days.filter((d) => counts.get(d.day)?.why === "empty").map((d) => shortDay(d.day));
  return [
    `Averaged over ${counted === 1 ? "1 day" : `${counted} days`}.`,
    ...out,
    empty.length > 0 && `Nothing logged: ${empty.join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The colour of calories burnt in every chart: an ink line, apart from every series' fill. */
const BURNT_COLOR = "--burnt";

const grams = (g: number) => `${formatNumber(g, g < 10 ? 1 : 0)} g`;
/** Energy in the chosen unit, as a number to chart. */
const energyValue = (kcal: number) => (getEnergyUnit() === "kj" ? kcalToKj(kcal) : kcal);
const energy = (kcal: number) => `${fmtEnergy(kcal)} ${energyLabel()}`;
const energyShown = (value: number) => `${formatNumber(value, 0)} ${energyLabel()}`;


/** Civil date `day` in parts, as `formatCivilDate` writes it: "Thursday", "19", "Nov", "2026". */
function dateParts(day: string): { weekday: string; date: string; month: string; year: string } {
  const [weekday, rest] = formatCivilDate(day).split(", ") as [string, string];
  const [date, month, year] = rest.split(" ") as [string, string, string];
  return { weekday, date, month, year };
}

/** "Thu 19": a column's label. */
function shortDay(day: string): string {
  const { weekday, date } = dateParts(day);
  return `${weekday.slice(0, 3)} ${date}`;
}

function weekSection(day: string, today: string, entries: readonly DashboardEntry[] | undefined, status: string, burnt: ReadonlyMap<string, number> | undefined, burntStatus: string, countBurnt: ReadonlyMap<string, number> | undefined, choices: ReadonlyMap<string, boolean> | undefined): HTMLElement {
  const first = addCivilDays(day, -6);
  const heading = el("h3", {}, `7 days to ${day === today ? "today" : formatCivilDate(day)}`);
  if (!entries) return el("section", { class: "dash-week" }, heading, el("p", { class: "status" }, status || "Loading…"));
  const days = dailyTotals(entries, day, 7);
  // Empty, partly logged days and today are left out of the averages (DR-66); the charts stripe them.
  const counts = countsOf(days, { today, burnt: countBurnt ?? burnt, choices });
  const counted = days.filter((d) => counts.get(d.day)!.counts);
  const average = averageEnergy(counted);
  const logged = days.some((d) => d.total.count > 0);
  const burntAverage = burnt && averageBurnt(burnt, counted.map((d) => d.day), today);
  const column = (d: (typeof days)[number], values: number[], note?: string): Column => {
    const left = leftOutReason(counts.get(d.day)!, energy);
    return {
      label: shortDay(d.day),
      title: formatCivilDate(d.day),
      values,
      ...(note ? { note } : {}),
      current: d.day === day,
      today: d.day === today,
      // An empty day has nothing to stripe.
      ...(left && d.total.count > 0 ? { leftOut: left } : {}),
    };
  };
  return el(
    "section",
    { class: "dash-week" },
    heading,
    el(
      "p",
      { class: "hint dash-summary", title: logged ? averageTip(days, counts) : undefined },
      !logged
        ? `Nothing logged from ${formatCivilDate(first)}.`
        : average === undefined
          ? "No complete day to average yet."
          : `Ate an average of ${energy(average)} a day over ${counted.length === 1 ? "1 day" : `${counted.length} days`}.`,
      burntAverage !== undefined && ` Burnt ${energy(burntAverage)} a day.`,
    ),
    burntStatus && el("p", { class: "hint dash-summary" }, burntStatus),
    el(
      "div",
      { class: "dash-charts" },
      stackedColumns({
        title: "Macronutrients per day (g)",
        series: MACRO_SERIES,
        columns: days.map((d) => column(d, MACROS.map((m) => d.total.grams[m]), d.total.count ? `${energy(d.total.energyKcal)} logged` : "Nothing logged")),
        format: grams,
        formatTotal: grams,
        totalHeading: "Total",
      }),
      stackedColumns({
        title: `Energy per day by meal (${energyLabel()})`,
        series: MEAL_SERIES,
        columns: days.map((d) => column(d, MEAL_GROUPS.map((g) => energyValue(d.meals[g].energyKcal)))),
        format: energyShown,
        formatTotal: energyShown,
        totalHeading: "Total",
        ...(burnt
          ? {
              marker: {
                name: "Burnt",
                color: BURNT_COLOR,
                values: days.map((d) => {
                  const kcal = burnt.get(d.day);
                  return kcal === undefined ? undefined : energyValue(kcal);
                }),
                // Today's figure is still growing.
                partialFor: (i: number) => days[i]!.day === today,
                // Each day's surplus or deficit above its column (DR-46).
                difference: { above: "surplus", below: "deficit", heading: "Difference" },
              },
            }
          : {}),
      }),
    ),
  );
}

/** The heading of the card beside the log, short enough for one line there: "Today's totals", "Yesterday's totals" or "Totals for Tue 17 Nov". */
export function dayTotalsHeading(day: string, today: string): string {
  if (day === today) return "Today's totals";
  if (day === addCivilDays(today, -1)) return "Yesterday's totals";
  const { weekday, date, month, year } = dateParts(day);
  return `Totals for ${weekday.slice(0, 3)} ${date} ${month}${year === today.slice(0, 4) ? "" : ` ${year}`}`;
}

/** Eaten − burnt, from the two figures as shown in the chosen unit, so that it matches them as the reader sees them. */
function shownDifference(eatenKcal: number, burntKcal: number): number {
  return Math.round(energyValue(eatenKcal)) - Math.round(energyValue(burntKcal));
}

/**
 * "−340 kcal deficit" when more was burnt than eaten, "+200 kcal surplus" when less, or "Even" when both show the same
 * figure. Signed eaten − burnt, as each day's difference on the dashboard's energy chart (DR-46), so that the two read
 * apart at a glance (DR-49). Against today's projected calories burnt it says "by midnight" (DR-62).
 */
function balance(eatenKcal: number, burntKcal: number, projected: boolean): HTMLElement {
  const gap = shownDifference(eatenKcal, burntKcal);
  const when = projected ? " by midnight" : "";
  if (gap === 0) return el("p", { class: "day-delta" }, el("strong", {}, "Even"), when);
  // The unit goes with the words after the figure, so that the figure alone is large.
  return el("p", { class: "day-delta" }, el("strong", {}, signed(gap)), ` ${energyLabel()} ${gap < 0 ? "deficit" : "surplus"}${when}`);
}

/** Lays out a `race-math` row: what it is, after its sign in the sum, and its figure. */
const mathRow = (cls: string, sign: string, name: string, figure: string) =>
  el("div", { class: cls }, el("dt", {}, `${sign} ${name}`), el("dd", {}, figure, " ", el("span", { class: "race-math-unit" }, energyLabel())));

/**
 * The sum behind the headline, shown on hovering, focusing or tapping the bar (DR-62, DR-65): + eaten − BMR − active =
 * the balance, as arithmetic, in figures as shown so that they add up. The calories eaten and burnt are positive: the
 * sign before each name says what the sum does with them, so the calories burnt read as taken away, not as negative.
 * The balance is signed, as in the headline. Total calories burnt include the BMR, so without the split the sum is
 * + eaten − burnt; never the total and its parts together.
 */
function raceMath(id: string, eatenKcal: number, burnt: DayBurnt): HTMLElement {
  const shown = (kcal: number) => Math.round(energyValue(kcal));
  const eaten = shown(eatenKcal);
  const total = shown(burnt.total);
  const gap = eaten - total;
  const basal = burnt.basal !== undefined ? shown(burnt.basal) : undefined;
  return el(
    "div",
    { class: "race-math", role: "tooltip", id },
    el(
      "dl",
      {},
      mathRow("", "+", "Eaten", formatNumber(eaten, 0)),
      ...(basal !== undefined ? [mathRow("", "−", "BMR", formatNumber(basal, 0)), mathRow("", "−", "Active", formatNumber(total - basal, 0))] : [mathRow("", "−", "Burnt", formatNumber(total, 0))]),
      el("hr", {}),
      mathRow(`race-math-sum${gap > 0 ? " race-math-over" : ""}`, "=", gap === 0 ? "Even" : gap < 0 ? "Deficit" : "Surplus", signed(gap)),
    ),
    burnt.soFar !== undefined && el("p", {}, `Projected to midnight, ${energyShown(shown(burnt.soFar))} burnt so far`),
  );
}

/** Numbers each bar's sum, so that the bar can point to it for assistive technology. */
let raceCount = 0;

/**
 * The energy eaten racing the calories burnt, in one bar (DR-62). The track is as long as the day's calories burnt
 * (today's projected to midnight: solid to now, hatched on) and ends at a finish line; the energy eaten fills it in
 * its meals' colours, and whatever was eaten past the line takes the colour of a surplus. A small triangle under the
 * track marks where the BMR ends, so the rest up to the line is the active part. The scale is the larger of the two.
 * Without calories burnt, the energy eaten by meal fills the bar.
 */
function race(meals: Record<MealGroup, Totals>, eatenKcal: number, burnt: DayBurnt | undefined): HTMLElement {
  const mathId = `race-math-${++raceCount}`;
  const end = burnt?.total;
  const full = Math.max(eatenKcal, end ?? 0);
  const pct = (kcal: number) => `${full > 0 ? (kcal / full) * 100 : 0}%`;
  // Each meal's stretch of the bar, cut at the finish line: the rest is one stretch past it.
  const parts: HTMLElement[] = [];
  let at = 0;
  for (const m of MEAL_SERIES) {
    const kcal = meals[m.key as MealGroup].energyKcal;
    const inside = Math.max(Math.min(at + kcal, end ?? Infinity) - at, 0);
    if (inside > 0) parts.push(el("span", { class: "race-part", style: `left: ${pct(at)}; width: ${pct(inside)}; background: var(${m.color})` }));
    at += kcal;
  }
  if (end !== undefined && eatenKcal > end) parts.push(el("span", { class: "race-part race-over", style: `left: ${pct(end)}; width: ${pct(eatenKcal - end)}` }));
  const label = burnt
    ? `Eaten ${energy(eatenKcal)}, burnt ${burnt.soFar !== undefined ? `about ${energy(burnt.total)} by midnight` : energy(burnt.total)}`
    : `Eaten ${energy(eatenKcal)}`;
  return el(
    "div",
    {
      class: `race${burnt ? "" : " race-alone"}`,
      tabindex: burnt ? "0" : undefined,
      role: "img",
      "aria-label": label,
      // The sum is inside the image, so it is read as its description rather than as part of it.
      "aria-describedby": burnt ? mathId : undefined,
      title: burnt ? undefined : label,
    },
    el(
      "span",
      { class: "race-bar", "aria-hidden": "true" },
      el(
        "span",
        { class: "race-fill" },
        burnt &&
        el(
          "span",
          { class: "race-track", style: `width: ${pct(burnt.total)}` },
          burnt.soFar !== undefined && burnt.total > burnt.soFar && el("span", { class: "race-projected", style: `left: ${(burnt.soFar / burnt.total) * 100}%` }),
        ),
        ...parts,
      ),
      burnt && el("span", { class: "race-finish", style: `left: ${pct(burnt.total)}` }),
      // A softer mark under the track where the BMR ends: from it to the finish line is what activity burnt.
      burnt?.basal !== undefined && el("span", { class: "race-bmr", style: `left: ${pct(burnt.basal)}` }),
    ),
    burnt && raceMath(mathId, eatenKcal, burnt),
  );
}

/** Each macronutrient's grams and share of the energy from the three (DR-38's Atwater factors), with a bar of that share. */
function macroBars(t: Totals): HTMLElement {
  const fromMacros = macroEnergy(t);
  const whole = MACROS.reduce((a, m) => a + fromMacros[m], 0);
  return el(
    "ul",
    { class: "day-macros" },
    ...MACROS.map((m) => {
      const share = whole > 0 ? fromMacros[m] / whole : 0;
      const pct = whole > 0 ? `${Math.round(share * 100)}%` : "";
      return el(
        "li",
        { title: `${MACRO_NAMES[m]} ${grams(t.grams[m])}${pct && `, ${pct} of the energy from protein, carbs and fat`}` },
        el("span", { class: "day-macro-name" }, MACRO_NAMES[m]),
        el("strong", {}, grams(t.grams[m])),
        el("span", { class: "day-macro-share" }, pct),
        el("span", { class: "day-macro-bar", "aria-hidden": "true" }, el("span", { style: `width: ${share * 100}%; background: var(--macro-${m})` })),
      );
    }),
  );
}

/**
 * The eaten lane's legend: each meal's energy, the four main meals always (a dash for one with nothing yet) and Other
 * only when it has some.
 */
function mealLegend(meals: Record<MealGroup, Totals>): HTMLElement {
  return el(
    "ul",
    { class: "day-meals" },
    ...MEAL_SERIES.filter((s) => s.key !== "other" || meals.other.energyKcal > 0).map((s) => {
      const kcal = meals[s.key as MealGroup].energyKcal;
      // The meal's glyph in its colour names it; its name is in the tooltip and for assistive technology.
      return el(
        "li",
        { title: s.name, class: kcal > 0 ? undefined : "none" },
        el("span", { class: "chart-glyph", style: `color: var(${s.color})` }, mealGroupGlyph(s.key as MealGroup)),
        el("span", { class: "visually-hidden" }, `${s.name} `),
        el("strong", {}, kcal > 0 ? fmtEnergy(kcal) : "–"),
      );
    }),
  );
}

/**
 * The 7 days ending on `day`, small: a column of each day's energy eaten, a line at its calories burnt (dashed for
 * today, still growing) and its difference above it, signed as on the dashboard (DR-46). The heading gives the average
 * difference over the complete days with both figures, or the average eaten without calories burnt.
 */
function weekStrip(day: string, today: string, entries: readonly DashboardEntry[], burnt: ReadonlyMap<string, number> | undefined, countBurnt: ReadonlyMap<string, number> | undefined, choices: ReadonlyMap<string, boolean> | undefined): HTMLElement {
  const totalsByDay = dailyTotals(entries, day, 7);
  const counts = countsOf(totalsByDay, { today, burnt: countBurnt ?? burnt, choices });
  const days = totalsByDay.map((d) => {
    const eaten = d.total.energyKcal;
    const kcal = burnt?.get(d.day);
    const count = counts.get(d.day)!;
    // None on a day with nothing eaten: an empty day is not a measured difference. A day left out of the averages
    // keeps its own, as the dashboard's chart does; only the average leaves it out.
    return { ...d, eaten, burnt: kcal, count, diff: kcal !== undefined && eaten > 0 ? shownDifference(eaten, kcal) : undefined };
  });
  const top = Math.max(...days.flatMap((d) => [d.eaten, d.burnt ?? 0]));
  const counted = days.filter((d) => d.count.counts);
  const complete = counted.filter((d) => d.diff !== undefined);
  const averageEaten = averageEnergy(counted);
  const summary = complete.length
    ? `average ${signed(Math.round(complete.reduce((a, d) => a + d.diff!, 0) / complete.length))} ${energyLabel()} a day`
    : averageEaten !== undefined
      ? `average ${energy(averageEaten)} eaten a day`
      : days.some((d) => d.total.count > 0)
        ? "no complete day yet"
        : "nothing logged";
  const pct = (kcal: number) => `${top > 0 ? (kcal / top) * 100 : 0}%`;
  return el(
    "section",
    { class: "day-week", "aria-label": "The week" },
    el(
      "p",
      { class: "day-week-head" },
      el("strong", {}, day === today ? "Last 7 days" : `7 days to ${shortDay(day)}`),
      el("span", { title: days.some((d) => d.total.count > 0) ? averageTip(totalsByDay, counts) : undefined }, summary),
    ),
    el(
      "ol",
      { class: "day-week-days" },
      ...days.map((d) => {
        const left = d.total.count > 0 ? leftOutReason(d.count, energy) : undefined;
        const description = [
          `${formatCivilDate(d.day)}: ${d.total.count ? `${energy(d.eaten)} eaten` : "nothing logged"}`,
          d.burnt !== undefined && `${energy(d.burnt)} burnt`,
          d.diff !== undefined && (d.diff === 0 ? "even" : `${energyShown(Math.abs(d.diff))} ${d.diff < 0 ? "deficit" : "surplus"}`),
        ]
          .filter(Boolean)
          .join(", ");
        const label = left ? `${description}. ${left}.` : description;
        return el(
          "li",
          { class: `day-week-day${d.day === day ? " current" : ""}${left ? " left-out" : ""}`, role: "img", "aria-label": label, title: label },
          el(
            "span",
            { class: "day-week-plot" },
            d.eaten > 0 && el("span", { class: "day-week-bar", style: `height: ${pct(d.eaten)}` }),
            d.burnt !== undefined && el("span", { class: `day-week-burnt${d.day === today ? " partial" : ""}`, style: `bottom: ${pct(d.burnt)}` }),
            d.diff !== undefined && el("span", { class: "day-week-diff", style: `bottom: ${pct(Math.max(d.eaten, d.burnt!))}` }, signed(d.diff)),
          ),
          el("span", { class: "day-week-label" }, dateParts(d.day).weekday.slice(0, 3)),
        );
      }),
    ),
  );
}

/**
 * Whether the day counts towards averages (DR-66), with a button that overrules the rule, or undoes the user's own word.
 * The reason is in the tooltip. None on an empty day or today, which never count and have nothing to choose.
 */
function countLine(day: string, count: DayCount, chosen: boolean, onChoose: DashboardOptions["onChoose"]): HTMLElement | undefined {
  if (!canChoose(count)) return undefined;
  const reason = leftOutReason(count, energy);
  const button =
    onChoose &&
    el(
      "button",
      {
        type: "button",
        class: "link day-count-button",
        title: chosen ? "Go back to counting it by the rule" : count.counts ? "Leave this day out of averages" : "Count this day in averages",
        onclick: () => onChoose(day, chosen ? undefined : !count.counts),
      },
      chosen ? "Undo" : count.counts ? "Leave out" : "Count it",
    );
  return el(
    "p",
    { class: `day-count${count.counts ? "" : " left-out"}`, title: reason ?? (chosen ? "Counts in averages, as you chose" : "Counts in averages") },
    el("span", { class: "day-count-key", "aria-hidden": "true" }),
    el("span", {}, count.counts ? "Counts in averages" : "Left out of averages"),
    button,
  );
}

/**
 * The viewed day's totals for the card beside the log (DR-47, DR-49, DR-62). Always: the difference between the energy
 * eaten and the calories burnt, signed, today's against the calories burnt projected to midnight; the energy eaten
 * racing the calories burnt, in one bar, with the sum behind the difference on hover; and each macronutrient's grams
 * and share of the energy. The card is as tall as the log card makes it, so with more room its stylesheet also shows
 * each meal's energy, then the 7 days ending on the day. The dashboard below has the same day in full.
 */
export function renderDaySummary({
  day,
  today,
  dayEntries,
  weekEntries,
  burnt,
  activeBurnt,
  hourlyActive,
  choices,
  countBurnt,
  onChoose,
  dayStatus = "",
  now = new Date(),
}: Pick<DashboardOptions, "day" | "today" | "dayEntries" | "burnt" | "activeBurnt" | "hourlyActive" | "choices" | "countBurnt" | "onChoose"> & {
  /** The entries of the 7 days ending on `day`, for the week at the card's foot; undefined leaves it out. */
  readonly weekEntries?: readonly DashboardEntry[] | undefined;
  /** Said instead of "Loading…" while the day has no entries to show, e.g. that it could not be loaded. */
  readonly dayStatus?: string;
  /** The time now, for how much of today is left to project its calories burnt over. */
  readonly now?: Date;
}): HTMLElement {
  if (!dayEntries) return el("div", { class: "day-summary" }, el("p", { class: dayStatus ? "status error" : "status" }, dayStatus || "Loading…"));
  const kcal = burnt?.get(day);
  if (dayEntries.length === 0)
    return el(
      "div",
      { class: "day-summary" },
      el("p", { class: "empty" }, day === today ? "Nothing logged today yet." : "Nothing logged on this day.", kcal !== undefined && ` ${energy(kcal)} burnt.`),
    );
  const t = totals(dayEntries);
  const meals = byMealGroup(dayEntries);
  // Today's calories burnt are projected to midnight: a usual day's BMR plus activity hour by hour (DR-64), or at a
  // usual day's rate without the figures by hour (DR-62); another day's are complete.
  const out = burnt && dayBurnt(day, today, now, burnt, activeBurnt, hourlyActive);
  return el(
    "div",
    { class: "day-summary" },
    // The difference is the strongest figure (DR-47); the bar's sum gives eaten and burnt.
    out
      ? balance(t.energyKcal, out.total, out.soFar !== undefined)
      : el("p", { class: "day-delta" }, el("strong", {}, fmtEnergy(t.energyKcal)), ` ${energyLabel()} eaten`),
    race(meals, t.energyKcal, out),
    macroBars(t),
    mealLegend(meals),
    countLine(day, dayCount({ day, energyKcal: t.energyKcal, entries: dayEntries.length }, { today, burnt: countBurnt ?? burnt, choices }), choices?.has(day) ?? false, onChoose),
    // Without the week the dashboard below says why; the card just leaves it out.
    weekEntries && weekStrip(day, today, weekEntries, burnt, countBurnt, choices),
  );
}

export function renderDashboard({ day, today, weekEntries, weekStatus, burnt, burntStatus = "", choices, countBurnt }: DashboardOptions): HTMLElement {
  // The day itself is summed up in the card beside the log (DR-47, DR-49); the dashboard keeps the week (DR-55).
  return el("div", { class: "dashboard" }, weekSection(day, today, weekEntries, weekStatus, burnt, burntStatus, countBurnt, choices));
}
