/**
 * Which days count towards an average over several days (DR-66). A day missing from the diary, or only partly logged,
 * would pull an average down, so it is left out:
 *
 * - A day with nothing logged never counts, nor one whose entries come to no energy (water, say): there is nothing to
 *   average, and the header's week, which knows only each day's energy, could not tell it apart from an empty day.
 * - Today never counts: it isn't over.
 * - Any other day counts when the energy eaten is at least half of the calories burnt that day (`LOGGED_SHARE`). Without
 *   that day's figure, the usual day's (the mean of the other past days' figures known) stands in; without any figure
 *   at all, every logged day counts, as nothing says it was only partly logged.
 * - The user can overrule the rule for any past day with entries, either way (`choices`). Forgetting to log is the
 *   usual reason for a short day, so the rule does the work and a choice is only ever a correction.
 */

/** The share of the calories burnt a day's energy eaten must reach for the day to count. */
export const LOGGED_SHARE = 0.5;

export type DayCount =
  | { readonly counts: true; readonly why: "logged" | "chosen" }
  | { readonly counts: false; readonly why: "empty" | "today" | "chosen" }
  /** Under `LOGGED_SHARE` of `burnt`, the day's own figure, or the usual day's when `usual`. */
  | { readonly counts: false; readonly why: "short"; readonly eaten: number; readonly burnt: number; readonly usual: boolean };

export interface CountRules {
  /** YYYY-MM-DD. */
  readonly today: string;
  /** Calories burnt in kcal by YYYY-MM-DD, as far as known. Today's is left out, being only what was burnt so far. */
  readonly burnt?: ReadonlyMap<string, number> | undefined;
  /** The user's own word on a day, by YYYY-MM-DD: true counts it, false leaves it out. */
  readonly choices?: ReadonlyMap<string, boolean> | undefined;
}

/** What a day's count needs to know of it. */
export interface DayFigures {
  readonly day: string;
  readonly energyKcal: number;
  /** How many entries it has: none makes it empty, whatever the energy. */
  readonly entries: number;
}

/** The mean calories burnt over the past days known: what a usual day burns. Undefined when none is known. */
export function usualBurnt(burnt: ReadonlyMap<string, number> | undefined, today: string): number | undefined {
  const known = [...(burnt ?? [])].filter(([d, kcal]) => d < today && kcal > 0).map(([, kcal]) => kcal);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : undefined;
}

/** Whether `day` counts, and why. `usual` is `usualBurnt`'s answer, passed in so that a range works it out once. */
export function dayCount(day: DayFigures, rules: CountRules, usual = usualBurnt(rules.burnt, rules.today)): DayCount {
  if (day.entries === 0 || !(day.energyKcal > 0)) return { counts: false, why: "empty" };
  if (day.day >= rules.today) return { counts: false, why: "today" };
  const chosen = rules.choices?.get(day.day);
  if (chosen !== undefined) return chosen ? { counts: true, why: "chosen" } : { counts: false, why: "chosen" };
  const own = rules.burnt?.get(day.day);
  const burnt = own !== undefined && own > 0 ? own : usual;
  if (burnt !== undefined && day.energyKcal < burnt * LOGGED_SHARE) return { counts: false, why: "short", eaten: day.energyKcal, burnt, usual: burnt !== own };
  return { counts: true, why: "logged" };
}

/** Each day's count, by YYYY-MM-DD. */
export function dayCounts(days: readonly DayFigures[], rules: CountRules): Map<string, DayCount> {
  const usual = usualBurnt(rules.burnt, rules.today);
  return new Map(days.map((d) => [d.day, dayCount(d, rules, usual)]));
}

/** Whether a day's count can be changed by the user: a past day with entries. */
export const canChoose = (count: DayCount): boolean => count.why !== "empty" && count.why !== "today";

/**
 * Why a day is left out, for a tooltip, or undefined when it counts. `energy` writes an amount of energy with its unit.
 */
export function leftOutReason(count: DayCount, energy: (kcal: number) => string): string | undefined {
  switch (count.why) {
    case "logged":
      return undefined;
    case "empty":
      return "Left out of averages: nothing logged";
    case "today":
      return "Left out of averages until the day is over";
    case "chosen":
      return count.counts ? undefined : "Left out of averages, as you chose";
    case "short":
      return `Left out of averages: ${energy(count.eaten)} eaten is under half of the ${energy(count.burnt)} ${count.usual ? "a usual day burns" : "burnt"}`;
  }
}
