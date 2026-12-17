import { describe, expect, it } from "vitest";
import { canChoose, dayCount, dayCounts, leftOutReason, LOGGED_SHARE, usualBurnt } from "../src/core/day-count";

const today = "2026-12-17";
const day = (d: string, energyKcal: number, entries = 1) => ({ day: d, energyKcal, entries });
const kcal = (v: number) => `${Math.round(v).toLocaleString("en")} kcal`;

describe("which days count towards averages (DR-66)", () => {
  it("never counts an empty day or today, even when the user chose to", () => {
    const choices = new Map([["2026-12-14", true], [today, true]]);
    expect(dayCount(day("2026-12-14", 0, 0), { today, choices })).toEqual({ counts: false, why: "empty" });
    expect(dayCount(day(today, 2500), { today, choices })).toEqual({ counts: false, why: "today" });
  });

  it("treats a day whose entries come to no energy as empty", () => {
    expect(dayCount(day("2026-12-14", 0, 2), { today, burnt: new Map([["2026-12-14", 2000]]) })).toEqual({ counts: false, why: "empty" });
    expect(dayCount(day("2026-12-14", 0, 2), { today })).toEqual({ counts: false, why: "empty" });
  });

  it("counts a past day with entries when there are no calories burnt to set it against", () => {
    expect(dayCount(day("2026-12-13", 100), { today })).toEqual({ counts: true, why: "logged" });
  });

  it("leaves out a day with under half of its calories burnt eaten", () => {
    const burnt = new Map([["2026-12-13", 2400], ["2026-12-16", 2400]]);
    expect(LOGGED_SHARE).toBe(0.5);
    expect(dayCount(day("2026-12-13", 949), { today, burnt })).toEqual({ counts: false, why: "short", eaten: 949, burnt: 2400, usual: false });
    expect(dayCount(day("2026-12-16", 1200), { today, burnt })).toEqual({ counts: true, why: "logged" });
  });

  it("sets a day without its own calories burnt against a usual day's, from past days only", () => {
    const burnt = new Map([["2026-12-10", 2000], ["2026-12-11", 3000], [today, 400]]);
    expect(usualBurnt(burnt, today)).toBe(2500);
    expect(usualBurnt(new Map([[today, 400]]), today)).toBeUndefined();
    expect(dayCount(day("2026-12-13", 1000), { today, burnt })).toEqual({ counts: false, why: "short", eaten: 1000, burnt: 2500, usual: true });
    expect(dayCount(day("2026-12-13", 1300), { today, burnt })).toEqual({ counts: true, why: "logged" });
  });

  it("goes by the user's word on a past day with entries, either way", () => {
    const burnt = new Map([["2026-12-13", 2400], ["2026-12-16", 2400]]);
    const choices = new Map([["2026-12-13", true], ["2026-12-16", false]]);
    const counts = dayCounts([day("2026-12-13", 949), day("2026-12-16", 2000)], { today, burnt, choices });
    expect(counts.get("2026-12-13")).toEqual({ counts: true, why: "chosen" });
    expect(counts.get("2026-12-16")).toEqual({ counts: false, why: "chosen" });
  });

  it("lets the user choose only on a past day with entries", () => {
    expect(canChoose({ counts: false, why: "empty" })).toBe(false);
    expect(canChoose({ counts: false, why: "today" })).toBe(false);
    expect(canChoose({ counts: true, why: "logged" })).toBe(true);
    expect(canChoose({ counts: false, why: "short", eaten: 1, burnt: 2, usual: false })).toBe(true);
  });

  it("says why a day is left out, and nothing for a day that counts", () => {
    expect(leftOutReason({ counts: true, why: "logged" }, kcal)).toBeUndefined();
    expect(leftOutReason({ counts: true, why: "chosen" }, kcal)).toBeUndefined();
    expect(leftOutReason({ counts: false, why: "empty" }, kcal)).toBe("Left out of averages: nothing logged");
    expect(leftOutReason({ counts: false, why: "today" }, kcal)).toBe("Left out of averages until the day is over");
    expect(leftOutReason({ counts: false, why: "chosen" }, kcal)).toBe("Left out of averages, as you chose");
    expect(leftOutReason({ counts: false, why: "short", eaten: 949, burnt: 2400, usual: false }, kcal)).toBe("Left out of averages: 949 kcal eaten is under half of the 2,400 kcal burnt");
    expect(leftOutReason({ counts: false, why: "short", eaten: 949, burnt: 2400, usual: true }, kcal)).toBe("Left out of averages: 949 kcal eaten is under half of the 2,400 kcal a usual day burns");
  });
});
