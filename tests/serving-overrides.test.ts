import { describe, expect, it } from "vitest";
import { applyServingOverrides, formatOverrides, invalidOverride, type ServingOverride, type ServingOverridesFile } from "../pipeline/serving-overrides";
import type { GenericRow } from "../src/food/generics-format";

const row = (source: "afcd" | "fndds", id: string, name: string, portions: [string, number][] = []): GenericRow => [source, id, name, "g", 52, [], null, portions];
const entry = (name: string, servings: [string, number][], natural = servings.length > 0): ServingOverride => ({ name, natural, servings, why: "test", by: "manual" });
const file = (foods: Record<string, ServingOverride>): ServingOverridesFile => ({ about: "", foods });

describe("generic serving overrides", () => {
  it("adds servings after the source's own, leaving out labels the food already has", () => {
    const rows = [row("afcd", "F1", "Apple, raw"), row("fndds", "2", "Egg, raw", [["1 egg", 50]]), row("afcd", "F3", "Flour")];
    const { rows: out, applied, skipped } = applyServingOverrides(
      rows,
      file({
        "afcd:F1": entry("Apple, raw", [["1 small apple", 130], ["1 medium apple", 180]]),
        "fndds:2": entry("Egg, raw", [["1 Egg", 52], ["1 large egg", 58]]),
        "afcd:F3": entry("Flour", [], false),
      }),
    );
    expect(out[0]![7]).toEqual([["1 small apple", 130], ["1 medium apple", 180]]);
    expect(out[1]![7]).toEqual([["1 egg", 50], ["1 large egg", 58]]);
    expect(out[2]).toBe(rows[2]);
    expect(applied).toBe(2);
    expect(skipped).toEqual([]);
  });

  it("skips entries for foods that were renamed or are gone, and invalid ones", () => {
    const rows = [row("afcd", "F1", "Apple, fuji, raw"), row("afcd", "F2", "Pear, raw")];
    const { rows: out, applied, skipped } = applyServingOverrides(
      rows,
      file({
        "afcd:F1": entry("Apple, raw", [["1 medium apple", 180]]),
        "afcd:F2": entry("Pear, raw", [["1 pear", -1]]),
        "afcd:F9": entry("Plum, raw", [["1 plum", 60]]),
      }),
    );
    expect(out).toEqual(rows);
    expect(applied).toBe(0);
    expect(skipped).toHaveLength(3);
  });

  it("accepts only natural units", () => {
    expect(invalidOverride(entry("Apple", [["1 medium apple", 180]]))).toBeUndefined();
    expect(invalidOverride(entry("Rice", [["1 cup", 185]]))).toMatch(/measure/);
    expect(invalidOverride(entry("Rice", [["1 tbsp", 12]]))).toMatch(/measure/);
    expect(invalidOverride(entry("Rice", [["100 g", 100]]))).toMatch(/start with/);
    expect(invalidOverride(entry("Apple", [["1 apple", 180], ["1 Apple", 150]]))).toMatch(/label/);
    expect(invalidOverride({ ...entry("Flour", [["1 bag", 1000]]), natural: false })).toMatch(/without natural units/);
  });

  it("writes one food per line, sorted", () => {
    const text = formatOverrides(file({ "fndds:2": entry("Egg", []), "afcd:F1": entry("Apple", [["1 apple", 180]]) }));
    const lines = text.split("\n");
    expect(lines[2]).toMatch(/^"afcd:F1":/);
    expect(lines[3]).toMatch(/^"fndds:2":/);
    expect(JSON.parse(text).foods["afcd:F1"].servings).toEqual([["1 apple", 180]]);
  });
});
