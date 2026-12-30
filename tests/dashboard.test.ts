// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { averageBurnt, averageEnergy, byMealGroup, dailyTotals, dayBurnt, dayElapsed, macroEnergy, mealGroup, niceScale, projectedActive, projectedBurnt, totals, type DashboardEntry } from "../src/core/dashboard";
import { nutritionDaysFilter } from "../src/core/time";
import { stackedColumns } from "../src/ui/charts";
import { dayTotalsHeading, renderDashboard, renderDaySummary } from "../src/ui/dashboard";
import { setEnergyUnit } from "../src/ui/energy-unit";

/** An entry at local noon on `day`, so that it falls on that civil date in any time zone the tests run in. */
function entry(day: string, mealType: string, energyKcal: number, protein = 0, carbohydrates = 0, fat = 0): DashboardEntry {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return { start: new Date(y, m - 1, d, 12), day, mealType, profile: { energyKcal, nutrients: { protein, carbohydrates, fat } } };
}

describe("dashboard sums", () => {
  it("projects today's calories burnt to midnight: never less than a usual day, more once ahead of its pace", () => {
    expect(dayElapsed(new Date(2026, 10, 19, 18))).toBe(0.75);
    expect(projectedBurnt(1500, 0.75, 2400)).toBe(2400);
    expect(projectedBurnt(2000, 0.75, 2400)).toBe(2600);
    expect(projectedBurnt(2600, 1, 2400)).toBe(2600);
    expect(projectedBurnt(1500, 0.75, undefined)).toBeUndefined();
  });

  describe("today's activity, projected hour by hour (DR-64)", () => {
    /** A day of activity by hour: 20 kcal an hour, and `walk` kcal from 6 to 7 pm. */
    const usual = (walk: number) => Array.from({ length: 24 }, (_, h) => (h === 18 ? walk : 20));
    const hourly = (today: (number | undefined)[]) =>
      new Map<string, (number | undefined)[]>([
        ["2026-11-13", usual(300)],
        ["2026-11-14", usual(300)],
        ["2026-11-15", usual(0)],
        ["2026-11-16", usual(300)],
        ["2026-11-17", usual(900)],
        ["2026-11-18", usual(300)],
        ["2026-11-19", today],
      ]);
    const morning = Array.from({ length: 24 }, (_, h) => (h < 10 ? 20 : undefined));

    it("adds each hour left at its median over the 6 days before, so the evening walk is still to come", () => {
      // 10:30: 210 so far, the half of 10 o'clock left, then 12 quiet hours at 20 and 6 pm at the median 300.
      expect(projectedActive("2026-11-19", new Date(2026, 10, 19, 10, 30), hourly(morning.map((k, h) => (h === 10 ? 10 : k))))).toBe(210 + 10 + 12 * 20 + 300);
      // At 8 pm with the walk done, only the quiet hours are left.
      const evening = usual(250).map((k, h) => (h <= 20 ? k : undefined));
      expect(projectedActive("2026-11-19", new Date(2026, 10, 19, 20, 0), hourly(evening))).toBe(20 * 20 + 250 + 20 + 3 * 20);
    });

    it("counts hours after the last one with activity as still to come, since today's figure lags behind the last sync", () => {
      // At 1 pm, nothing synced since 9 am: 10 am to midnight are all projected.
      expect(projectedActive("2026-11-19", new Date(2026, 10, 19, 13), hourly(morning))).toBe(200 + 13 * 20 + 300);
    });

    it("has no projection without a day before with activity", () => {
      expect(projectedActive("2026-11-19", new Date(2026, 10, 19, 13), new Map([["2026-11-19", morning]]))).toBeUndefined();
    });

    it("projects today's burnt as a whole day's BMR plus the activity projected by hour", () => {
      const burnt = new Map([["2026-11-17", 2300], ["2026-11-18", 2500], ["2026-11-19", 900]]);
      const active = new Map([["2026-11-17", 600], ["2026-11-18", 800], ["2026-11-19", 200]]);
      const at = new Date(2026, 10, 19, 13);
      // A usual BMR of 1,700, and 200 + 13 × 20 + 300 = 760 active.
      expect(dayBurnt("2026-11-19", "2026-11-19", at, burnt, active, hourly(morning))).toEqual({ total: 2460, soFar: 900, basal: 1700, active: 760 });
      // Never less than what was burnt so far: 2,600 by 1 pm is ahead of 1,700 + 760.
      expect(dayBurnt("2026-11-19", "2026-11-19", at, new Map([...burnt, ["2026-11-19", 2600]]), active, hourly(morning))).toEqual({ total: 2600, soFar: 2600, basal: 1700, active: 900 });
      // Active calories above the total so far: the roll-ups disagree, so the daily projection.
      expect(dayBurnt("2026-11-19", "2026-11-19", at, burnt, new Map([...active, ["2026-11-19", 1000]]), hourly(morning))?.total).toBe(2400);
      // Without a usual BMR it falls back to the daily projection.
      expect(dayBurnt("2026-11-19", "2026-11-19", at, burnt, undefined, hourly(morning))).toEqual({ total: 2400, soFar: 900 });
    });
  });

  it("splits a day's calories burnt into BMR (total − active) and active, today's projected to midnight", () => {
    const burnt = new Map([["2026-11-17", 2300], ["2026-11-18", 2500], ["2026-11-19", 1500]]);
    const active = new Map([["2026-11-17", 600], ["2026-11-18", 800], ["2026-11-19", 300]]);
    const evening = new Date(2026, 10, 19, 18);
    expect(dayBurnt("2026-11-18", "2026-11-19", evening, burnt, active)).toEqual({ total: 2500, basal: 1700, active: 800 });
    expect(dayBurnt("2026-11-18", "2026-11-19", evening, burnt, undefined)).toEqual({ total: 2500 });
    // Today: 2,400 by midnight (a usual day), a usual BMR of 1,700, and activity the rest.
    expect(dayBurnt("2026-11-19", "2026-11-19", evening, burnt, active)).toEqual({ total: 2400, soFar: 1500, basal: 1700, active: 700 });
    // Activity is never less than so far: 1,000 active already leaves 1,400 for the BMR.
    expect(dayBurnt("2026-11-19", "2026-11-19", evening, burnt, new Map([...active, ["2026-11-19", 1000]]))).toEqual({ total: 2400, soFar: 1500, basal: 1400, active: 1000 });
    // Without a usual BMR, today's rate so far: 1,200 by 6 pm is 1,600 a day.
    expect(dayBurnt("2026-11-19", "2026-11-19", evening, burnt, new Map([["2026-11-19", 300]]))).toEqual({ total: 2400, soFar: 1500, basal: 1600, active: 800 });
    expect(dayBurnt("2026-11-16", "2026-11-19", evening, burnt, active)).toBeUndefined();
    // Before a quarter of the day has gone, today's rate swings too much to split by: the total alone.
    expect(dayBurnt("2026-11-19", "2026-11-19", new Date(2026, 10, 19, 3), new Map([...burnt, ["2026-11-19", 200]]), new Map([["2026-11-19", 20]]))).toEqual({ total: 2400, soFar: 200 });
  });

  it("adds up energy and macronutrients, counting a missing one as 0 g", () => {
    const t = totals([entry("2026-11-19", "LUNCH", 500, 30, 50, 20), { start: new Date(), day: "2026-11-19", mealType: "SNACK", profile: { energyKcal: 100, nutrients: {} } }]);
    expect(t).toEqual({ energyKcal: 600, grams: { protein: 30, carbohydrates: 50, fat: 20 }, count: 2 });
  });

  it("gives each macronutrient's energy by the Atwater factors", () => {
    expect(macroEnergy(totals([entry("2026-11-19", "LUNCH", 500, 10, 20, 10)]))).toEqual({ protein: 40, carbohydrates: 80, fat: 90 });
  });

  it("groups Google Health's snack times as snacks, and anything without a meal as other", () => {
    expect(["BREAKFAST", "LUNCH", "DINNER", "SNACK", "BEFORE_LUNCH", "AFTER_DINNER", "ANYTIME", "MEAL_TYPE_UNSPECIFIED", "BRUNCH"].map(mealGroup)).toEqual([
      "breakfast",
      "lunch",
      "dinner",
      "snacks",
      "snacks",
      "snacks",
      "other",
      "other",
      "other",
    ]);
  });

  it("totals every meal group, with zeros for the empty ones", () => {
    const meals = byMealGroup([entry("2026-11-19", "BREAKFAST", 300), entry("2026-11-19", "BREAKFAST", 100), entry("2026-11-19", "BEFORE_DINNER", 150)]);
    expect(meals.breakfast.energyKcal).toBe(400);
    expect(meals.snacks.energyKcal).toBe(150);
    expect(meals.lunch).toEqual({ energyKcal: 0, grams: { protein: 0, carbohydrates: 0, fat: 0 }, count: 0 });
  });

  it("splits a week into its 7 days, oldest first, leaving out entries outside it", () => {
    const days = dailyTotals([entry("2026-11-19", "LUNCH", 500), entry("2026-11-13", "DINNER", 700), entry("2026-11-12", "DINNER", 999), entry("2026-11-20", "DINNER", 999)], "2026-11-19");
    expect(days.map((d) => d.day)).toEqual(["2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"]);
    expect(days.map((d) => d.total.energyKcal)).toEqual([700, 0, 0, 0, 0, 0, 500]);
    expect(days[0]!.meals.dinner.energyKcal).toBe(700);
  });

  it("crosses a month and a year end", () => {
    expect(dailyTotals([], "2027-01-02").map((d) => d.day)).toEqual(["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("averages energy over the days with entries only", () => {
    expect(averageEnergy(dailyTotals([entry("2026-11-19", "LUNCH", 2000), entry("2026-11-17", "LUNCH", 1000)], "2026-11-19"))).toBe(1500);
    expect(averageEnergy(dailyTotals([], "2026-11-19"))).toBeUndefined();
  });

  it("averages calories burnt over the complete days with a figure, leaving out today's", () => {
    const burnt = new Map([
      ["2026-11-17", 2000],
      ["2026-11-18", 2400],
      ["2026-11-19", 900],
    ]);
    expect(averageBurnt(burnt, ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"], "2026-11-19")).toBe(2200);
    expect(averageBurnt(burnt, ["2026-11-19"], "2026-11-19")).toBeUndefined();
    // Viewing a past week, its last day is complete.
    expect(averageBurnt(burnt, ["2026-11-18", "2026-11-19"], "2026-11-25")).toBe(1650);
  });

  it("picks a round axis maximum", () => {
    expect(niceScale(173)).toEqual({ max: 200, step: 50 });
    expect(niceScale(0.3)).toEqual({ max: 0.3, step: 0.1 });
    expect(niceScale(2140)).toEqual({ max: 2500, step: 500 });
    expect(niceScale(100)).toEqual({ max: 100, step: 20 });
    expect(niceScale(101)).toEqual({ max: 125, step: 25 });
    expect(niceScale(0)).toEqual({ max: 4, step: 1 });
  });

  it("lists a range of days by civil start time", () => {
    expect(nutritionDaysFilter("2026-11-13", "2026-11-19")).toBe(
      'nutrition_log.interval.civil_start_time >= "2026-11-13" AND nutrition_log.interval.civil_start_time < "2026-11-20"',
    );
  });
});

describe("dashboard view", () => {
  const day = "2026-11-19";
  const dayEntries = [entry(day, "BREAKFAST", 400, 20, 50, 10), entry(day, "DINNER", 800, 40, 60, 30)];
  const week = [...dayEntries, entry("2026-11-15", "LUNCH", 600, 30, 40, 20)];

  it("leaves the day itself to the card beside the log, and charts the week (DR-55)", () => {
    setEnergyUnit("kcal");
    const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "" });
    expect(view.querySelector(".stat, .stats, .seg-bar, .dash-day")).toBeNull();
    expect(view.querySelectorAll(".chart.columns")).toHaveLength(2);
    expect(view.querySelector("h3")?.textContent).toBe("7 days to today");
  });

  it("marks today's column in every chart, wherever it falls in the week", () => {
    const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "" });
    for (const chart of view.querySelectorAll(".chart.columns")) {
      const today = [...chart.querySelectorAll(".chart-column")].map((c) => c.classList.contains("today"));
      expect(today).toEqual([false, false, false, false, false, false, true]);
      expect(chart.querySelectorAll(".chart-column.today circle.chart-today")).toHaveLength(1);
    }
    // Viewing a past week that ends before today: no column is today, and the day shown is still drawn as current.
    const past = renderDashboard({ day: "2026-11-15", today: day, dayEntries: [], weekEntries: [entry("2026-11-15", "LUNCH", 600, 30, 40, 20)], weekStatus: "" });
    expect(past.querySelector(".chart-column.today, .chart-today")).toBeNull();
    expect(past.querySelector(".chart-column.current .chart-day")?.textContent).toBe("Sun 15");
  });

  it("draws a column per day with a table of the same figures", () => {
    const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "" });
    const charts = view.querySelectorAll(".chart.columns");
    expect(charts).toHaveLength(2);
    expect(charts[0]!.querySelectorAll(".chart-column")).toHaveLength(7);
    // The 15th has one entry; the 19th, the day shown, is drawn as current.
    expect(charts[0]!.querySelectorAll(".chart-column")[2]!.getAttribute("aria-label")).toBe("Sunday, 15 Nov 2026: Protein 30 g, Carbs 40 g, Fat 20 g; total 90 g; 600 kcal logged");
    expect(charts[0]!.querySelector(".chart-column.current .chart-day")?.textContent).toBe("Thu 19");
    const rows = [...charts[1]!.querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent));
    expect(rows[6]).toEqual(["Thursday, 19 Nov 2026", "400 kcal", "0 kcal", "800 kcal", "0 kcal", "0 kcal", "1,200 kcal"]);
    // Today is left out of the average until it is over (DR-66), so the 15th alone makes it.
    expect(view.querySelector(".dash-summary")?.textContent).toBe("Ate an average of 600 kcal a day over 1 day.");
    expect(view.querySelector(".dash-summary")?.getAttribute("title")).toBe("Averaged over 1 day.\nThu 19: Left out of averages until the day is over\nNothing logged: Fri 13, Sat 14, Mon 16, Tue 17, Wed 18");
  });

  it("charts energy in kJ when that is the chosen unit", () => {
    setEnergyUnit("kj");
    const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "" });
    expect(view.querySelectorAll(".chart.columns")[1]!.querySelector(".chart-title")?.textContent).toBe("Energy per day by meal (kJ)");
    setEnergyUnit("kcal");
  });

  it("shows a tooltip for the hovered or focused day", () => {
    const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "" });
    const chart = view.querySelector(".chart.columns")!;
    const tip = chart.querySelector<HTMLElement>(".chart-tooltip")!;
    expect(tip.hidden).toBe(true);
    chart.querySelectorAll(".chart-column")[6]!.dispatchEvent(new Event("focus"));
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain("Thursday, 19 Nov 2026");
    expect(tip.textContent).toContain("60 g Protein");
    chart.querySelectorAll(".chart-column")[6]!.dispatchEvent(new Event("blur"));
    expect(tip.hidden).toBe(true);
  });

  it("says what is missing while the week loads, or why it could not be", () => {
    const loading = renderDashboard({ day, today: day, dayEntries: undefined, weekEntries: undefined, weekStatus: "" });
    expect([...loading.querySelectorAll(".status")].map((p) => p.textContent)).toEqual(["Loading…"]);
    const failed = renderDashboard({ day, today: day, dayEntries: [], weekEntries: undefined, weekStatus: "The week could not be loaded." });
    expect(failed.textContent).toContain("The week could not be loaded.");
  });

  describe("with calories burnt (DR-46)", () => {
    const burnt = new Map([
      ["2026-11-15", 2300],
      ["2026-11-18", 2500],
      [day, 1500],
    ]);

    it("signs each column's difference from its line, and says even when the figures as shown are equal", () => {
      const fmt = (v: number) => `${Math.round(v).toLocaleString("en")} kcal`;
      const chart = stackedColumns({
        title: "Energy",
        series: [{ key: "a", name: "A", color: "--meal-lunch" }],
        columns: [
          { label: "1", title: "Day 1", values: [2200] },
          { label: "2", title: "Day 2", values: [1999.6] },
          { label: "3", title: "Day 3", values: [0] },
        ],
        format: fmt,
        formatTotal: fmt,
        totalHeading: "Total",
        marker: { name: "Burnt", color: "--burnt", values: [2000, 2000.4, 1800], difference: { above: "surplus", below: "deficit", heading: "Difference" } },
      });
      expect([...chart.querySelectorAll(".chart-diff")].map((t) => [t.textContent, t.getAttribute("class")])).toEqual([
        ["+200", "chart-diff over"],
        ["0", "chart-diff"],
      ]);
      expect([...chart.querySelectorAll("tbody tr")].map((r) => r.lastElementChild?.textContent)).toEqual(["200 kcal surplus", "Even", "–"]);
    });

    it("draws a line on each day's energy column that has a figure, with the figure in the tooltip and the table", () => {
      const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "", burnt });
      const [macros, energy] = view.querySelectorAll(".chart.columns");
      expect(macros!.querySelectorAll(".chart-marker")).toHaveLength(0);
      expect(energy!.querySelectorAll(".chart-marker")).toHaveLength(3);
      // Only today's line is dashed: its figure is still growing.
      expect([...energy!.querySelectorAll(".chart-marker")].map((l) => l.classList.contains("partial"))).toEqual([false, false, true]);
      expect(energy!.querySelector(".chart-legend-marker")?.textContent).toBe("Burnt");
      const columns = energy!.querySelectorAll(".chart-column");
      expect(columns[6]!.getAttribute("aria-label")).toBe(
        "Thursday, 19 Nov 2026: Breakfast 400 kcal, Lunch 0 kcal, Dinner 800 kcal, Snacks 0 kcal, Other 0 kcal; total 1,200 kcal; Burnt 1,500 kcal; 300 kcal deficit; Left out of averages until the day is over",
      );
      // The axis reaches the highest line, 2,500, above every column.
      expect([...energy!.querySelectorAll(".chart-grid text")].map((t) => t.textContent).at(-1)).toBe("2,500");
      columns[2]!.dispatchEvent(new Event("focus"));
      expect(energy!.querySelector(".chart-tooltip")?.textContent).toContain("2,300 kcal Burnt");
      const rows = [...energy!.querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent).slice(-2));
      // The 18th has a figure but nothing logged, so it has no difference: an empty day is not a measured deficit.
      expect(rows).toEqual([
        ["–", "–"],
        ["–", "–"],
        ["2,300 kcal", "1,700 kcal deficit"],
        ["–", "–"],
        ["–", "–"],
        ["2,500 kcal", "–"],
        ["1,500 kcal", "300 kcal deficit"],
      ]);
      expect([...energy!.querySelectorAll("thead th")].slice(-2).map((th) => th.textContent)).toEqual(["Burnt", "Difference"]);
      // A signed figure above each day that has one; the macronutrient chart has none.
      expect([...energy!.querySelectorAll(".chart-diff")].map((t) => t.textContent)).toEqual(["−1,700", "−300"]);
      expect(macros!.querySelector(".chart-diff")).toBeNull();
      expect(energy!.querySelector(".chart-tooltip")?.textContent).toContain("1,700 kcal deficit");
      // The 15th is under half of its calories burnt and today is not over (DR-66): neither is striped out of a figure, but no day counts.
      expect([...columns].map((c) => c.classList.contains("left-out"))).toEqual([false, false, true, false, false, false, true]);
      expect(columns[2]!.querySelector(".chart-hatch")).not.toBeNull();
      expect(columns[2]!.getAttribute("aria-label")).toMatch(/; Left out of averages: 600 kcal eaten is under half of the 2,300 kcal burnt$/);
      expect(view.querySelector(".dash-summary")?.textContent).toBe("No complete day to average yet.");
    });

    it("charts calories burnt in kJ when that is the chosen unit", () => {
      setEnergyUnit("kj");
      const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "", burnt });
      const rows = [...view.querySelectorAll(".chart.columns")[1]!.querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent).slice(-2));
      // 5,021 kJ eaten, 6,276 kJ burnt: the difference is worked out in kJ from the figures as shown.
      expect(rows[6]).toEqual(["6,276 kJ", "1,255 kJ deficit"]);
      setEnergyUnit("kcal");
    });

    it("says what was burnt on a day with nothing logged, in the card beside the log", () => {
      const view = renderDaySummary({ day, today: day, dayEntries: [], burnt });
      expect(view.querySelector(".empty")?.textContent).toBe("Nothing logged today yet. 1,500 kcal burnt.");
    });

    it("leaves calories burnt out entirely without them, and says when they failed", () => {
      const view = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "" });
      expect(view.querySelector(".stat-note, .seg-marker, .seg-rest, .chart-marker, .chart-legend-marker")).toBeNull();
      expect(view.textContent).not.toContain("Burnt");
      expect([...view.querySelectorAll(".chart.columns")[1]!.querySelectorAll("thead th")].map((th) => th.textContent).at(-1)).toBe("Total");
      const failed = renderDashboard({ day, today: day, dayEntries, weekEntries: week, weekStatus: "", burntStatus: "Calories burnt could not be loaded." });
      expect(failed.textContent).toContain("Calories burnt could not be loaded.");
    });
  });

  describe("whether the day counts towards averages (DR-66)", () => {
    const past = "2026-11-20";
    const line = (view: HTMLElement) => view.querySelector<HTMLElement>(".day-count");

    it("says nothing on today or an empty day, which never count", () => {
      expect(line(renderDaySummary({ day, today: day, dayEntries, onChoose: () => {} }))).toBeNull();
      expect(line(renderDaySummary({ day, today: past, dayEntries: [], onChoose: () => {} }))).toBeNull();
    });

    it("offers to leave out a past day that counts, and to count one the rule leaves out, with the reason in a tooltip", () => {
      const chosen: [string, boolean | undefined][] = [];
      const onChoose = (d: string, counts: boolean | undefined) => chosen.push([d, counts]);
      const counted = line(renderDaySummary({ day, today: past, dayEntries, onChoose }))!;
      expect(counted.classList.contains("left-out")).toBe(false);
      expect(counted.textContent).toBe("Counts in averagesLeave out");
      counted.querySelector("button")!.click();
      const short = line(renderDaySummary({ day, today: past, dayEntries, burnt: new Map([[day, 3000]]), onChoose }))!;
      expect(short.classList.contains("left-out")).toBe(true);
      expect(short.textContent).toBe("Left out of averagesCount it");
      expect(short.getAttribute("title")).toBe("Left out of averages: 1,200 kcal eaten is under half of the 3,000 kcal burnt");
      short.querySelector("button")!.click();
      expect(chosen).toEqual([[day, false], [day, true]]);
    });

    it("undoes the user's own word, back to the rule", () => {
      let chosen: boolean | undefined | null = null;
      const view = renderDaySummary({ day, today: past, dayEntries, choices: new Map([[day, false]]), onChoose: (_d, c) => (chosen = c) });
      expect(line(view)!.textContent).toBe("Left out of averagesUndo");
      expect(line(view)!.getAttribute("title")).toBe("Left out of averages, as you chose");
      line(view)!.querySelector("button")!.click();
      expect(chosen).toBeUndefined();
    });

    it("has no button where the user's word can't be kept", () => {
      expect(line(renderDaySummary({ day, today: past, dayEntries }))!.querySelector("button")).toBeNull();
    });

    it("sets a day without its own calories burnt against the usual day of every figure loaded, in every view", () => {
      // The 15th has no figure of its own; the 10th and 11th, outside this week, make a usual day of 2,000 kcal.
      const countBurnt = new Map([["2026-11-10", 2000], ["2026-11-11", 2000]]);
      const view = renderDashboard({ day, today: past, dayEntries, weekEntries: week, weekStatus: "", countBurnt });
      expect(view.querySelectorAll(".chart.columns")[1]!.querySelectorAll(".chart-column")[2]!.getAttribute("aria-label")).toMatch(/600 kcal eaten is under half of the 2,000 kcal a usual day burns$/);
      const card = renderDaySummary({ day, today: past, dayEntries, weekEntries: week, countBurnt });
      expect([...card.querySelectorAll(".day-week-day")].map((d) => d.classList.contains("left-out"))).toEqual([false, false, true, false, false, false, false]);
    });

    it("averages the week over the days that count, as the user chose", () => {
      const view = renderDashboard({ day, today: past, dayEntries, weekEntries: week, weekStatus: "", choices: new Map([["2026-11-15", false]]) });
      expect(view.querySelector(".dash-summary")?.textContent).toBe("Ate an average of 1,200 kcal a day over 1 day.");
      const energy = view.querySelectorAll(".chart.columns")[1]!;
      expect(energy.querySelectorAll(".chart-column.left-out")).toHaveLength(1);
      expect(energy.querySelectorAll("pattern")).toHaveLength(1);
    });
  });

  describe("summary beside the log (DR-47, DR-49)", () => {
    const burnt = new Map([
      ["2026-11-15", 2300],
      ["2026-11-18", 2500],
      [day, 1500],
    ]);

    it("heads the card with the day, short enough for one line", () => {
      expect(dayTotalsHeading(day, day)).toBe("Today's totals");
      expect(dayTotalsHeading("2026-11-18", day)).toBe("Yesterday's totals");
      expect(dayTotalsHeading("2026-11-17", day)).toBe("Totals for Tue 17 Nov");
      expect(dayTotalsHeading("2025-12-31", day)).toBe("Totals for Wed 31 Dec 2025");
    });

    it("without calories burnt, leads with the energy eaten and fills the bar with it, by meal", () => {
      setEnergyUnit("kcal");
      const view = renderDaySummary({ day, today: day, dayEntries });
      expect(view.querySelector(".day-delta")?.textContent).toBe("1,200 kcal eaten");
      // Only the figure is large; its unit goes with the words after it.
      expect(view.querySelector(".day-delta strong")?.textContent).toBe("1,200");
      expect(view.querySelector(".race-track, .race-finish, .race-math")).toBeNull();
      const parts = [...view.querySelectorAll<HTMLElement>(".race-part")];
      expect(parts.map((p) => [p.style.left, p.style.width])).toEqual([["0%", "33.33333333333333%"], ["33.33333333333333%", "66.66666666666666%"]]);
      expect(view.querySelector(".race")?.getAttribute("aria-label")).toBe("Eaten 1,200 kcal");
    });

    // A past day's calories burnt are complete, so nothing is projected.
    const past = { day, today: "2026-11-20" };
    const sum = (view: HTMLElement) => [...view.querySelectorAll(".race-math dl > div")].map((d) => d.textContent);

    it("leads with the signed difference; the track is the calories burnt, filled by the energy eaten", () => {
      const view = renderDaySummary({ ...past, dayEntries, burnt });
      expect(view.querySelector(".day-delta")?.textContent).toBe("−300 kcal deficit");
      expect(view.querySelector(".day-delta strong")?.textContent).toBe("−300");
      // On one scale, the larger figure's: 1,200 eaten of 1,500 burnt, with the finish line at the track's end.
      expect(view.querySelector<HTMLElement>(".race-track")?.style.width).toBe("100%");
      expect([...view.querySelectorAll<HTMLElement>(".race-part")].map((p) => p.style.width)).toEqual([`${(400 / 1500) * 100}%`, `${(800 / 1500) * 100}%`]);
      expect(view.querySelector<HTMLElement>(".race-finish")?.style.left).toBe("100%");
      expect(view.querySelector(".race-projected, .race-over, .race-bmr")).toBeNull();
      expect(view.querySelector(".race")?.getAttribute("aria-label")).toBe("Eaten 1,200 kcal, burnt 1,500 kcal");
      // The sum is the bar's description for assistive technology.
      const math = view.querySelector(".race-math")!;
      expect(view.querySelector(".race")?.getAttribute("aria-describedby")).toBe(math.id);
      // Without the active share, the sum is eaten − burnt.
      expect(sum(view)).toEqual(["+ Eaten1,200 kcal", "− Burnt1,500 kcal", "= Deficit−300 kcal"]);
      expect(view.textContent).not.toContain("midnight");
    });

    it("after a surplus, colours what was eaten past the calories burnt", () => {
      const view = renderDaySummary({ ...past, dayEntries, burnt: new Map([[day, 1000]]) });
      expect(view.querySelector(".day-delta")?.textContent).toBe("+200 kcal surplus");
      expect(view.querySelector<HTMLElement>(".race-finish")?.style.left).toBe(`${(1000 / 1200) * 100}%`);
      // Dinner runs from 400 to 1,200: up to 1,000 in its colour, the 200 past it as the surplus.
      const parts = [...view.querySelectorAll<HTMLElement>(".race-part")];
      expect(parts.map((p) => p.className)).toEqual(["race-part", "race-part", "race-part race-over"]);
      expect(parts.map((p) => p.style.width)).toEqual([`${(400 / 1200) * 100}%`, `${(600 / 1200) * 100}%`, `${(200 / 1200) * 100}%`]);
      expect(sum(view)).toEqual(["+ Eaten1,200 kcal", "− Burnt1,000 kcal", "= Surplus+200 kcal"]);
      expect(view.querySelector(".race-math-sum")?.className).toBe("race-math-sum race-math-over");
    });

    it("sums eaten − BMR − active, the BMR being total − active, in figures that add up as shown", () => {
      const view = renderDaySummary({ ...past, dayEntries, burnt: new Map([[day, 1500.6]]), activeBurnt: new Map([[day, 400.4]]) });
      // 1,501 burnt as shown: 1,100 BMR and 401 active, not 400.
      expect(sum(view)).toEqual(["+ Eaten1,200 kcal", "− BMR1,100 kcal", "− Active401 kcal", "= Deficit−301 kcal"]);
      // Never the total and its parts together.
      expect(view.querySelector(".race-math")?.textContent).not.toContain("Burnt");
      // The BMR's mark: 1,100 of 1,500.6 along.
      expect(view.querySelector<HTMLElement>(".race-bmr")?.style.left).toMatch(/^73\.317/);
      expect(view.querySelector(".day-delta")?.textContent).toBe("−301 kcal deficit");
    });

    it("signs a surplus, and says even when the figures as shown are equal", () => {
      expect(renderDaySummary({ ...past, dayEntries, burnt: new Map([[day, 1000]]) }).querySelector(".day-delta")?.textContent).toBe("+200 kcal surplus");
      expect(renderDaySummary({ ...past, dayEntries, burnt: new Map([[day, 1200.4]]) }).querySelector(".day-delta")?.textContent).toBe("Even");
      // Worked out from the figures as shown: 1,199.6 and 1,200.4 both show as 1,200, so they are even, not 1 apart.
      const close = [{ ...dayEntries[0]!, profile: { energyKcal: 1199.6, nutrients: {} } }];
      const view = renderDaySummary({ ...past, dayEntries: close, burnt: new Map([[day, 1200.4]]) });
      expect(sum(view)).toEqual(["+ Eaten1,200 kcal", "− Burnt1,200 kcal", "= Even0 kcal"]);
      expect(view.querySelector(".day-delta")?.textContent).toBe("Even");
      // 1,200.4 and 1,500.6 show as 1,200 and 1,501: the headline says 301, not the raw 300.2 rounded to 300.
      expect(renderDaySummary({ ...past, dayEntries: [{ ...dayEntries[0]!, profile: { energyKcal: 1200.4, nutrients: {} } }], burnt: new Map([[day, 1500.6]]) }).querySelector(".day-delta")?.textContent).toBe("−301 kcal deficit");
      setEnergyUnit("kj");
      expect(renderDaySummary({ ...past, dayEntries, burnt }).querySelector(".day-delta")?.textContent).toBe("−1,255 kJ deficit");
      setEnergyUnit("kcal");
    });

    it("projects today's calories burnt to midnight, hatched on from now, and says so", () => {
      // 6 pm: a quarter of the day left. A usual day is 2,400 kcal (2,300 and 2,500): 1,500 + 600 = 2,100 is behind it.
      const evening = new Date(2026, 10, 19, 18);
      const view = renderDaySummary({ day, today: day, dayEntries, burnt, now: evening });
      expect(view.querySelector(".day-delta")?.textContent).toBe("−1,200 kcal deficit by midnight");
      expect(view.querySelector<HTMLElement>(".race-projected")?.style.left).toBe("62.5%");
      expect(view.querySelector(".race")?.getAttribute("aria-label")).toBe("Eaten 1,200 kcal, burnt about 2,400 kcal by midnight");
      expect(sum(view)).toEqual(["+ Eaten1,200 kcal", "− Burnt2,400 kcal", "= Deficit−1,200 kcal"]);
      expect(view.querySelector(".race-math p")?.textContent).toBe("Projected to midnight, 1,500 kcal burnt so far");
      // Without a complete day to go by, today's figure is what was burnt so far.
      const alone = renderDaySummary({ day, today: day, dayEntries, burnt: new Map([[day, 1500]]), now: evening });
      expect(alone.querySelector(".day-delta")?.textContent).toBe("−300 kcal deficit");
      expect(alone.querySelector(".race-projected, .race-math p")).toBeNull();
    });

    it("leaves the track empty when the entries have no energy", () => {
      const noEnergy = [{ ...dayEntries[0]!, profile: { energyKcal: 0, nutrients: {} } }];
      const view = renderDaySummary({ ...past, dayEntries: noEnergy, burnt });
      expect(view.querySelectorAll(".race-part")).toHaveLength(0);
      expect(view.querySelector<HTMLElement>(".race-track")?.style.width).toBe("100%");
    });

    it("gives each macronutrient's grams and share of the energy, with a bar of that share", () => {
      const view = renderDaySummary({ day, today: day, dayEntries });
      // 240 kcal of protein, 440 of carbs and 360 of fat.
      const rows = [...view.querySelectorAll(".day-macros li")];
      expect(rows.map((li) => li.textContent)).toEqual(["Protein60 g23%", "Carbs110 g42%", "Fat40 g35%"]);
      expect(rows[0]!.getAttribute("title")).toBe("Protein 60 g, 23% of the energy from protein, carbs and fat");
      expect(view.querySelector<HTMLElement>(".day-macro-bar > span")?.style.width).toMatch(/^23\.07/);
      const none = renderDaySummary({ day, today: day, dayEntries: [{ ...dayEntries[0]!, profile: { energyKcal: 300, nutrients: {} } }] });
      expect([...none.querySelectorAll(".day-macros li")].map((li) => li.textContent)).toEqual(["Protein0 g", "Carbs0 g", "Fat0 g"]);
    });

    it("has a legend of the four main meals, and Other only when it has some", () => {
      const legend = (view: HTMLElement) => [...view.querySelectorAll(".day-meals li")].map((li) => li.textContent);
      expect(legend(renderDaySummary({ day, today: day, dayEntries }))).toEqual(["Breakfast 400", "Lunch –", "Dinner 800", "Snacks –"]);
      expect(legend(renderDaySummary({ day, today: day, dayEntries: [...dayEntries, entry(day, "ANYTIME", 150)], burnt }))).toEqual(["Breakfast 400", "Lunch –", "Dinner 800", "Snacks –", "Other 150"]);
    });

    it("ends with the week: each day's energy eaten, a line at its calories burnt, and the signed difference", () => {
      expect(renderDaySummary({ day, today: day, dayEntries, burnt }).querySelector(".day-week")).toBeNull();
      const view = renderDaySummary({ day, today: day, dayEntries, weekEntries: week, burnt });
      const days = [...view.querySelectorAll(".day-week-day")];
      expect(days.map((d) => d.querySelector(".day-week-label")?.textContent)).toEqual(["Fri", "Sat", "Sun", "Mon", "Tue", "Wed", "Thu"]);
      expect(days.map((d) => d.classList.contains("current"))).toEqual([false, false, false, false, false, false, true]);
      // None on a day with nothing eaten, though it has calories burnt.
      expect(days.map((d) => d.querySelector(".day-week-diff")?.textContent ?? null)).toEqual([null, null, "−1,700", null, null, null, "−300"]);
      expect(days[5]!.querySelector(".day-week-burnt")).not.toBeNull();
      expect(days[5]!.getAttribute("aria-label")).toBe("Wednesday, 18 Nov 2026: nothing logged, 2,500 kcal burnt");
      expect(days[6]!.getAttribute("aria-label")).toBe("Thursday, 19 Nov 2026: 1,200 kcal eaten, 1,500 kcal burnt, 300 kcal deficit. Left out of averages until the day is over.");
      // The 15th, 600 kcal eaten against 2,300 burnt, and today are striped: left out of the average (DR-66).
      expect(days.map((d) => d.classList.contains("left-out"))).toEqual([false, false, true, false, false, false, true]);
      // Scaled to the week's largest figure, 2,500 kcal burnt; today's line is dashed, still growing.
      expect(days[6]!.querySelector<HTMLElement>(".day-week-bar")?.style.height).toBe("48%");
      expect(days[6]!.querySelector<HTMLElement>(".day-week-burnt")?.style.bottom).toBe("60%");
      expect(days.map((d) => d.querySelector(".day-week-burnt.partial") !== null)).toEqual([false, false, false, false, false, false, true]);
      // Today's difference is left out of the average, and so is the 15th's, being under half of its calories burnt.
      expect(view.querySelector(".day-week-head")?.textContent).toBe("Last 7 daysno complete day yet");
    });

    it("averages every complete day on a past day, and the energy eaten without calories burnt", () => {
      const past = renderDaySummary({ day, today: "2026-11-20", dayEntries, weekEntries: week, burnt });
      // The 19th counts once it is over; the 15th is under half of its calories burnt (DR-66).
      expect(past.querySelector(".day-week-head")?.textContent).toBe("7 days to Thu 19average −300 kcal a day");
      expect(past.querySelector(".day-week-burnt.partial")).toBeNull();
      const plain = renderDaySummary({ day, today: day, dayEntries, weekEntries: week });
      // Without calories burnt only empty days and today are left out.
      expect(plain.querySelector(".day-week-head")?.textContent).toBe("Last 7 daysaverage 600 kcal eaten a day");
      expect(plain.querySelectorAll(".day-week-burnt, .day-week-diff")).toHaveLength(0);
      setEnergyUnit("kj");
      const kj = renderDaySummary({ day, today: day, dayEntries, weekEntries: week, burnt });
      expect([...kj.querySelectorAll(".day-week-diff")].map((d) => d.textContent)).toEqual(["−7,113", "−1,255"]);
      setEnergyUnit("kcal");
    });

    it("says when nothing is logged or the day is loading", () => {
      expect(renderDaySummary({ day, today: day, dayEntries: [], burnt: new Map([[day, 900]]) }).textContent).toBe("Nothing logged today yet. 900 kcal burnt.");
      expect(renderDaySummary({ day, today: "2026-11-20", dayEntries: [] }).textContent).toBe("Nothing logged on this day.");
      expect(renderDaySummary({ day, today: day, dayEntries: undefined }).textContent).toBe("Loading…");
      const failed = renderDaySummary({ day, today: day, dayEntries: undefined, dayStatus: "The day could not be loaded." });
      expect(failed.textContent).toBe("The day could not be loaded.");
      expect(failed.querySelector(".status")?.classList.contains("error")).toBe(true);
    });
  });
});
