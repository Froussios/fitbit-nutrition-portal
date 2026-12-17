// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { mealGlyph } from "../src/ui/glyphs";
import { setEnergyUnit } from "../src/ui/energy-unit";
import { renderWeekStrip, stripEnd } from "../src/ui/week-strip";

const today = "2026-11-19";

describe("week in the header (DR-55)", () => {
  it("ends on today while the day shown is within the last 7 days, else on the day shown", () => {
    expect(stripEnd(today, today)).toBe(today);
    expect(stripEnd("2026-11-13", today)).toBe(today);
    expect(stripEnd("2026-11-12", today)).toBe("2026-11-12");
    expect(stripEnd("2026-10-31", today)).toBe("2026-10-31");
  });

  function strip(day: string, eaten = new Map<string, number>(), burnt = new Map<string, number>(), choices?: Map<string, boolean>) {
    const onPick = vi.fn();
    const view = renderWeekStrip({ day, today, eaten, burnt, ...(choices ? { choices } : {}), onPick });
    return { view, onPick, days: [...view.querySelectorAll<HTMLButtonElement>("button.week-day")] };
  }

  it("shows seven days, each its weekday's initial and its date, and marks the day shown and today apart", () => {
    const { days } = strip("2026-11-16");
    expect(days.map((d) => d.textContent)).toEqual(["F13", "S14", "S15", "M16", "T17", "W18", "T19"]);
    // The day shown is pressed; today is the current date, whichever day is shown.
    expect(days.map((d) => d.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "true", "false", "false", "false"]);
    expect(days.map((d) => d.getAttribute("aria-current"))).toEqual([null, null, null, null, null, null, "date"]);
    expect(days[3]!.classList.contains("shown")).toBe(true);
    expect(days[6]!.classList.contains("today")).toBe(true);
  });

  it("shows the day picked", () => {
    const { days, onPick } = strip(today);
    days[2]!.click();
    expect(onPick).toHaveBeenCalledWith("2026-11-15");
  });

  it("draws each day's energy eaten against the largest figure, with a line at the calories burnt, and names them", () => {
    setEnergyUnit("kcal");
    const eaten = new Map([
      ["2026-11-17", 1000],
      ["2026-11-18", 0],
      [today, 1304],
    ]);
    const burnt = new Map([
      ["2026-11-17", 2000],
      [today, 1450],
    ]);
    const { days } = strip(today, eaten, burnt);
    const bar = (i: number) => days[i]!.querySelector<HTMLElement>(".week-bar")?.style.height;
    const line = (i: number) => days[i]!.querySelector<HTMLElement>(".week-burnt");
    expect(bar(4)).toBe("50.0%");
    expect(line(4)!.style.bottom).toBe("100.0%");
    // Nothing eaten: no bar. Today's line is dashed, as it is still growing.
    expect(bar(5)).toBeUndefined();
    expect(line(6)!.classList.contains("partial")).toBe(true);
    expect(days[4]!.getAttribute("aria-label")).toBe("Tuesday, 17 Nov 2026: 1,000 kcal eaten, 2,000 kcal burnt");
    expect(days[5]!.getAttribute("aria-label")).toBe("Wednesday, 18 Nov 2026: nothing logged");
    expect(days[6]!.getAttribute("aria-label")).toBe("Thursday, 19 Nov 2026, today: 1,304 kcal eaten, 1,450 kcal burnt. Left out of averages until the day is over");
  });

  it("stripes the days left out of averages, and says why (DR-66)", () => {
    setEnergyUnit("kcal");
    const eaten = new Map([
      ["2026-11-16", 900],
      ["2026-11-17", 1000],
      ["2026-11-18", 0],
      [today, 1304],
    ]);
    const burnt = new Map([
      ["2026-11-16", 2000],
      ["2026-11-17", 2000],
    ]);
    const left = (choices?: Map<string, boolean>) => strip(today, eaten, burnt, choices).days.map((d) => d.classList.contains("left-out"));
    // The 16th is under half of its calories burnt; the 18th has nothing to stripe; today is not over.
    expect(left()).toEqual([false, false, false, true, false, false, true]);
    expect(strip(today, eaten, burnt).days[3]!.getAttribute("title")).toMatch(/\. Left out of averages: 900 kcal eaten is under half of the 2,000 kcal burnt$/);
    // The user's word overrules the rule, either way.
    expect(left(new Map([["2026-11-16", true], ["2026-11-17", false]]))).toEqual([false, false, false, false, true, false, true]);
  });

  it("says when a day's figures are not loaded yet, rather than showing it as empty", () => {
    const { days } = strip(today, new Map([[today, 500]]));
    expect(days[0]!.classList.contains("unknown")).toBe(true);
    expect(days[0]!.getAttribute("aria-label")).toBe("Friday, 13 Nov 2026: not loaded yet");
    expect(days[6]!.classList.contains("unknown")).toBe(false);
  });
});

describe("meal glyphs (DR-55)", () => {
  it("draws a meal as its time of day, snack times as a snack and no meal as an open circle", () => {
    const of = (mealType: string) => mealGlyph(mealType).getAttribute("class");
    expect(["BREAKFAST", "LUNCH", "DINNER", "SNACK", "BEFORE_DINNER", "MEAL_TYPE_UNSPECIFIED", "ANYTIME"].map(of)).toEqual([
      "glyph meal-glyph meal-glyph-breakfast",
      "glyph meal-glyph meal-glyph-lunch",
      "glyph meal-glyph meal-glyph-dinner",
      "glyph meal-glyph meal-glyph-snacks",
      "glyph meal-glyph meal-glyph-snacks",
      "glyph meal-glyph meal-glyph-other",
      "glyph meal-glyph meal-glyph-other",
    ]);
    expect(mealGlyph("LUNCH").getAttribute("aria-hidden")).toBe("true");
  });
});
