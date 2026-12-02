// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Speller } from "../src/ai/amount-ai";
import { checkSpelling } from "../src/core/spelling-answer";
import type { FoodItem } from "../src/core/food";
import { LocalFoodCatalog } from "../src/food/catalog";
import { createFoodCombobox } from "../src/ui/food-combobox";

describe("checking the model's spelling", () => {
  it("offers a correction close to what was typed", () => {
    expect(checkSpelling("cappucino", { corrected: "cappuccino" })).toBe("cappuccino");
    expect(checkSpelling("Bannana  bread", { corrected: "Banana bread" })).toBe("banana bread");
  });

  it("offers nothing when only case or spaces differ", () => {
    expect(checkSpelling("Weet Bix", { corrected: "weet  bix" })).toBeUndefined();
  });

  it("offers nothing too far from what was typed to be a typo", () => {
    expect(checkSpelling("coke", { corrected: "cola" })).toBeUndefined();
    expect(checkSpelling("cappucino", { corrected: "flat white" })).toBeUndefined();
  });

  it("offers nothing that adds, drops or reorders words", () => {
    expect(checkSpelling("domino's medium pizza", { corrected: "domino's pizza" })).toBeUndefined();
    expect(checkSpelling("domino's pizza", { corrected: "domino's medium pizza" })).toBeUndefined();
    expect(checkSpelling("pizza domino's", { corrected: "domino's pizza" })).toBeUndefined();
  });

  it("weighs each word on its own, so a short word cannot be swapped inside a long search", () => {
    expect(checkSpelling("diet coke with lemon", { corrected: "diet cola with lemon" })).toBeUndefined();
    expect(checkSpelling("bannana bread with buttr", { corrected: "banana bread with butter" })).toBe("banana bread with butter");
  });

  it("joins or splits words only when nothing else changes", () => {
    expect(checkSpelling("pea nut butter", { corrected: "peanut butter" })).toBe("peanut butter");
    expect(checkSpelling("weetbix", { corrected: "weet-bix" })).toBe("weet-bix");
    expect(checkSpelling("weet bix", { corrected: "weet-bix" })).toBe("weet-bix");
    expect(checkSpelling("large pizza", { corrected: "largepizzas" })).toBeUndefined();
  });

  it("offers nothing for a malformed answer", () => {
    expect(checkSpelling("cappucino", null)).toBeUndefined();
    expect(checkSpelling("cappucino", { corrected: 3 })).toBeUndefined();
    expect(checkSpelling("cappucino", { corrected: "" })).toBeUndefined();
  });
});

const food = (name: string): FoodItem => ({ ref: { source: "off", id: name }, name, basis: "g", per100: { energyKcal: 100, nutrients: {} }, portions: [] });

describe("Did you mean", () => {
  let speller: Speller & { spell: ReturnType<typeof vi.fn> };
  let on = true;

  beforeEach(() => {
    vi.useFakeTimers();
    on = true;
    speller = { isOn: () => on, spell: vi.fn(async (text: string) => (text === "cappucino" ? "cappuccino" : undefined)) };
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  function setUp() {
    const combo = createFoodCombobox(new LocalFoodCatalog([food("Cappucino cake"), food("Cappuccino")]), { id: "food", speller, onChoose: vi.fn(), onCustom: vi.fn(), onEdit: vi.fn() });
    document.body.append(combo.element);
    const suggestion = combo.element.querySelector<HTMLElement>(".combo-suggestion")!;
    const type = async (text: string) => {
      combo.input.focus();
      combo.input.value = text;
      combo.input.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(600);
    };
    return { combo, suggestion, type };
  }

  it("suggests a spelling once typing pauses, and searches for it when clicked", async () => {
    const { combo, suggestion, type } = setUp();
    await type("cappucino");
    expect(speller.spell).toHaveBeenCalledTimes(1);
    expect(suggestion.hidden).toBe(false);
    expect(suggestion.textContent).toBe("Did you mean cappuccino?");

    suggestion.querySelector("button")!.click();
    await vi.advanceTimersByTimeAsync(600);
    expect(combo.input.value).toBe("cappuccino");
    expect(suggestion.hidden).toBe(true);
  });

  it("asks only about the text the user stopped at", async () => {
    const { combo, type } = setUp();
    combo.input.value = "cap";
    combo.input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    await type("cappucino");
    expect(speller.spell.mock.calls.map((c) => c[0])).toEqual(["cappucino"]);
  });

  it("drops a suggestion for text the user has since changed", async () => {
    let answer!: (s: string) => void;
    speller.spell.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const { combo, suggestion, type } = setUp();
    await type("cappucino");
    combo.input.value = "cappucin";
    combo.input.dispatchEvent(new Event("input"));
    answer("cappuccino");
    await vi.advanceTimersByTimeAsync(0);
    expect(suggestion.hidden).toBe(true);
  });

  it("shows nothing when the spelling is right, and asks nothing with the AI off", async () => {
    const { suggestion, type } = setUp();
    await type("cappuccino");
    expect(suggestion.hidden).toBe(true);
    on = false;
    await type("cappucino");
    expect(speller.spell).toHaveBeenCalledTimes(1);
    expect(suggestion.hidden).toBe(true);
  });

  it("goes away on Escape", async () => {
    const { combo, suggestion, type } = setUp();
    await type("cappucino");
    combo.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(suggestion.hidden).toBe(true);
  });

  it("goes away once a food is chosen", async () => {
    const { combo, suggestion, type } = setUp();
    await type("cappucino");
    combo.input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    combo.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(suggestion.hidden).toBe(true);
  });
});
