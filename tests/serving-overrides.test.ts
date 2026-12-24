import { describe, expect, it } from "vitest";
import { applyServingOverrides, formatOverrides, invalidOverride, mergeProposals, needsAnswer, toOverride, type Proposal, type ServingOverride, type ServingOverridesFile } from "../pipeline/serving-overrides";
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

  const answer = (key: string, name: string, servings: { label: string; grams: number }[], natural = true): Proposal => ({
    key,
    name,
    by: "claude-haiku-5-5",
    answer: { has_natural_units: natural, servings, source: " USDA ", justification: "typical\n sizes" },
  });

  it("turns an answer into an entry: lowercase labels, grams to 0.1, no servings when not natural", () => {
    expect(toOverride(answer("afcd:F1", "Apple", [{ label: " 1 Medium Apple ", grams: 182.44 }]))).toEqual({ name: "Apple", natural: true, servings: [["1 medium apple", 182.4]], why: "USDA: typical sizes", by: "claude-haiku-5-5" });
    expect(toOverride(answer("afcd:F2", "Rice", [{ label: "1 grain", grams: 0.02 }], false))!.servings).toEqual([]);
    expect(toOverride({ key: "afcd:F3", name: "Pear", by: "m", error: "exit 1" })).toBeUndefined();
  });

  it("merges usable answers, keeps current entries and replaces those made under another name", () => {
    const start = file({ "afcd:F1": entry("Apple", [["1 apple", 180]]), "afcd:F2": entry("Pear, old name", [["1 pear", 170]]) });
    expect(needsAnswer(start, "afcd:F1", "Apple")).toBe(false);
    expect(needsAnswer(start, "afcd:F2", "Pear")).toBe(true);
    expect(needsAnswer(start, "afcd:F9", "Plum")).toBe(true);
    const { file: out, added, rejected, unanswered } = mergeProposals(start, [
      answer("afcd:F1", "Apple", [{ label: "1 huge apple", grams: 300 }]),
      answer("afcd:F2", "Pear", [{ label: "1 medium pear", grams: 178 }]),
      answer("afcd:F4", "Rice", [{ label: "1 cup", grams: 185 }]),
      { key: "afcd:F5", name: "Plum", by: "m", error: "timeout" },
    ]);
    expect(out.foods["afcd:F1"]!.servings).toEqual([["1 apple", 180]]);
    expect(out.foods["afcd:F2"]).toMatchObject({ name: "Pear", servings: [["1 medium pear", 178]] });
    expect(out.foods["afcd:F4"]).toBeUndefined();
    expect([added, rejected.length, unanswered]).toEqual([1, 1, 1]);
  });
});
