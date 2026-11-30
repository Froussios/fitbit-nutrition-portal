// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { FoodItem } from "../src/core/food";
import { newEntryId } from "../src/core/ids";
import { buildNutritionLogPoint, buildPortionPoint, toDiaryEntry, type DiaryEntry } from "../src/health/mapping";
import { amountText } from "../src/ui/format";
import { renderDiaryTable, type DiaryTableOptions } from "../src/ui/diary-table";

const UNIT_G = "users/me/dataTypes/food-measurement-unit/dataPoints/g";
const oats: FoodItem = {
  ref: { source: "off", id: "123" },
  name: "Oats",
  basis: "g",
  per100: { energyKcal: 400, nutrients: { protein: 10, fat: 5, carbohydrates: 60 } },
  portions: [],
};

function entry(id = "e-abc-ab12-off-123"): DiaryEntry {
  const point = buildNutritionLogPoint({ food: oats, quantity: 40, unit: "g", time: new Date("2026-11-07T01:00:00Z") }, { id, servingUnits: { g: UNIT_G } });
  return toDiaryEntry(point, { unitNames: new Map([[UNIT_G, "gram"]]) })!;
}

function render(e: DiaryEntry, options: Partial<DiaryTableOptions> = {}) {
  const onEdit = vi.fn();
  const onRepeat = vi.fn();
  const table = renderDiaryTable({ entries: [e], pendingIds: new Set(), deleted: [], busy: new Map(), offline: false, onEdit, onDelete: vi.fn(), onUndo: vi.fn(), onRepeat, ...options });
  document.body.replaceChildren(table);
  // The first entry's row, under its meal's heading (DR-55).
  const row = table.querySelector("tbody tr:not(.meal-head)")!;
  return { onEdit, onRepeat, row };
}

const dblclick = (target: Element) => target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

describe("diary table double-click", () => {
  it("opens an entry this app logged for editing", () => {
    const e = entry();
    const { onEdit, row } = render(e);
    dblclick(row.querySelector("td.food")!);
    expect(onEdit).toHaveBeenCalledWith(e);
  });

  it("leaves double-clicks on the row's buttons to the buttons", () => {
    const { onEdit, row } = render(entry());
    dblclick(row.querySelector("button")!);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("does nothing where the Edit button is disabled or missing", () => {
    const e = entry();
    const cases: Partial<DiaryTableOptions>[] = [
      { offline: true },
      { busy: new Map([[e.id, "saving"]]) },
      { entries: [], deleted: [e] },
      { editing: { id: "other" } as DiaryTableOptions["editing"] },
    ];
    for (const options of cases) {
      const { onEdit, row } = render(e, options);
      dblclick(row.querySelector("td.food")!);
      expect(onEdit).not.toHaveBeenCalled();
    }
  });

  it("does nothing on a meal prep share, which has no Edit button", () => {
    const e: DiaryEntry = { ...entry(), ref: { source: "prep", id: "p1" } };
    const { onEdit, row } = render(e);
    expect(row.querySelector("[data-entry-edit]")).toBeNull();
    dblclick(row.querySelector("td.food")!);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("does nothing on an entry from another app", () => {
    const e = { ...entry(), own: false };
    const { onEdit, row } = render(e);
    dblclick(row.querySelector("td.food")!);
    expect(onEdit).not.toHaveBeenCalled();
  });
});

describe("diary table Log again button", () => {
  const repeatButton = (row: Element) => row.querySelector<HTMLButtonElement>("[data-entry-repeat]");

  it("logs an entry this app logged again, from beside its Edit and Delete", () => {
    const e = entry();
    const { onRepeat, row } = render(e);
    const buttons = [...row.querySelectorAll(".row-actions button")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Log Oats again today", "Edit Oats", "Delete Oats"]);
    repeatButton(row)!.click();
    expect(onRepeat).toHaveBeenCalledWith(e);
  });

  it("is offered on an entry from another app, beside its lock", () => {
    const e = { ...entry(), own: false };
    const { onRepeat, row } = render(e);
    expect(row.querySelector(".not-owned")).not.toBeNull();
    repeatButton(row)!.click();
    expect(onRepeat).toHaveBeenCalledWith(e);
  });

  it("is not offered on a deleted entry or a meal prep share", () => {
    const e = entry();
    expect(repeatButton(render(e, { entries: [], deleted: [e] }).row)).toBeNull();
    expect(repeatButton(render({ ...e, ref: { source: "prep", id: "p1" } }).row)).toBeNull();
  });

  it("is disabled offline and while the row is busy", () => {
    const e = entry();
    expect(repeatButton(render(e, { offline: true }).row)!.disabled).toBe(true);
    expect(repeatButton(render(e, { busy: new Map([[e.id, "logging again…"]]) }).row)!.disabled).toBe(true);
    expect(repeatButton(render(e).row)!.disabled).toBe(false);
  });
});

describe("diary table + button", () => {
  const plus = (row: Element) => row.querySelector<HTMLButtonElement>("[data-entry-increment]");

  it("shows on today's entries what it adds, first in the row, and adds it", () => {
    const e = entry();
    const onIncrement = vi.fn();
    const { row } = render(e, { today: true, onIncrement });
    const button = plus(row)!;
    expect(button.textContent).toBe("+40 g");
    expect(button.getAttribute("aria-label")).toBe(`Add 40 g to ${e.displayName}`);
    expect(row.querySelector(".row-actions button")).toBe(button);
    button.click();
    expect(onIncrement).toHaveBeenCalledWith(e);
  });

  it("is not on another day, another app's entry, or a deleted one", () => {
    const e = entry();
    const onIncrement = vi.fn();
    expect(plus(render(e, { onIncrement }).row)).toBeNull();
    expect(plus(render({ ...e, own: false, increment: undefined } as DiaryEntry, { today: true, onIncrement }).row)).toBeNull();
    expect(plus(render(e, { today: true, onIncrement, entries: [], deleted: [e] }).row)).toBeNull();
  });

  it("is disabled offline and while the row is busy", () => {
    const e = entry();
    expect(plus(render(e, { today: true, onIncrement: vi.fn(), offline: true }).row)!.disabled).toBe(true);
    expect(plus(render(e, { today: true, onIncrement: vi.fn(), busy: new Map([[e.id, "adding…"]]) }).row)!.disabled).toBe(true);
  });
});

describe("diary table Amount", () => {
  const amountCell = (row: Element) => row.querySelectorAll("td")[1]!;
  const savedMeal = () => {
    const id = newEntryId({ source: "meal", id: "m1" });
    const point = buildPortionPoint({ name: "Porridge", profile: { energyKcal: 300, nutrients: { protein: 10 } }, time: new Date("2026-11-07T01:00:00Z") }, id);
    return toDiaryEntry(point)!;
  };

  it("shows the serving an entry was logged with", () => {
    expect(amountCell(render(entry()).row).textContent).toBe("40 g");
  });

  it("marks a saved meal, which has no amount of its own, instead of showing it as missing", () => {
    const e = savedMeal();
    expect(e.amount).toBeUndefined();
    const mark = amountCell(render(e).row).querySelector(".from-meal")!;
    expect(mark.textContent).toBe("saved meal");
    expect(mark.getAttribute("title")).toContain("saved meal");
    expect(amountText(e)).toBe("saved meal");
  });

  it("still shows a dash for an entry that recorded no amount", () => {
    const e: DiaryEntry = { ...entry(), amount: undefined } as DiaryEntry;
    const prep: DiaryEntry = { ...e, ref: { source: "prep", id: "p1" } };
    for (const x of [e, prep, { ...e, own: false, ref: undefined } as DiaryEntry]) {
      const cell = amountCell(render(x).row);
      expect(cell.textContent).toBe("–");
      expect(cell.querySelector(".from-meal")).toBeNull();
      expect(amountText(x)).toBe("–");
    }
  });
});

describe("diary table meal headings", () => {
  const meal = (id: string, mealType: DiaryEntry["mealType"], protein: number, carbohydrates: number, fat: number, energyKcal = 300): DiaryEntry => ({
    ...entry(`e-abc-ab12-off-${id}`),
    mealType,
    profile: { energyKcal, nutrients: { protein, carbohydrates, fat } },
  });

  function table(entries: DiaryEntry[], deleted: DiaryEntry[] = []) {
    const t = renderDiaryTable({ entries, pendingIds: new Set(), deleted, busy: new Map(), offline: false, onEdit: vi.fn(), onDelete: vi.fn(), onUndo: vi.fn(), onRepeat: vi.fn() });
    document.body.replaceChildren(t);
    return t;
  }
  const heads = (t: HTMLElement) => [...t.querySelectorAll<HTMLTableRowElement>("tr.meal-head")];
  const share = (row: Element) => row.querySelector<HTMLElement>(".meal-bar")?.style.width;
  const named = (row: Element) => row.querySelector(".meal-name")?.textContent;

  it("heads each meal's entries with its glyph and name, its energy, and a bar under Protein to Fat", () => {
    const t = table([meal("1", "BREAKFAST", 10, 60, 5), meal("2", "LUNCH", 20, 30, 10, 400), meal("3", "BREAKFAST", 5, 10, 2, 100)]);
    const bodies = [...t.querySelectorAll("tbody")];
    expect(bodies).toHaveLength(2);
    // Breakfast's heading, then its two entries; lunch's heading, then its one.
    expect([...bodies[0]!.children].map((r) => r.classList.contains("meal-head"))).toEqual([true, false, false]);
    expect([...bodies[1]!.children].map((r) => r.classList.contains("meal-head"))).toEqual([true, false]);
    const [breakfast] = heads(t);
    const cells = [...breakfast!.children];
    // The name across Food and Amount, as the heading of its rows; the energy under the energy column; the bar under
    // Protein to Fat; nothing under the buttons.
    expect(cells.map((c) => c.getAttribute("colspan"))).toEqual(["2", null, "3", null]);
    expect(cells[0]!.tagName).toBe("TH");
    expect(cells[0]!.getAttribute("scope")).toBe("rowgroup");
    expect(cells[0]!.textContent).toBe("Breakfast");
    expect(cells[0]!.querySelector("svg.meal-glyph-breakfast")).not.toBeNull();
    expect(cells[1]!.textContent).toBe("400");
    expect(cells[1]!.getAttribute("title")).toBe("400 kcal");
    expect(cells[2]!.querySelector(".meal-bar")).not.toBeNull();
    // Nothing printed in the bar: the grams are in the blocks' tooltips.
    expect([...breakfast!.querySelectorAll(".meal-seg")].map((s) => s.textContent)).toEqual(["", "", ""]);
    expect([...breakfast!.querySelectorAll<HTMLElement>(".meal-seg")].map((s) => s.title)).toEqual(["Protein 15 g", "Carbs 70 g", "Fat 7 g"]);
    expect(breakfast!.querySelector(".meal-bar")!.getAttribute("aria-label")).toBe("Breakfast: 400 kcal; protein 15 g, carbs 70 g, fat 7 g");
  });

  it("has no Meal column: the table's columns are the food, its amount, energy, protein, carbs, fat and buttons", () => {
    const t = table([meal("1", "BREAKFAST", 10, 60, 5)]);
    expect([...t.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["Food", "Amount", "kcal", "Proteing", "Carbsg", "Fatg", "Actions"]);
    expect(t.querySelector("tbody tr:not(.meal-head)")!.children).toHaveLength(7);
  });

  it("scales each meal's macronutrient bar to the largest meal, which alone fills the width", () => {
    // Breakfast: 10 g protein, 60 g carbs, 5 g fat = 40 + 240 + 45 = 325 kcal. Lunch twice that, dinner a fifth of lunch.
    const t = table([meal("1", "BREAKFAST", 10, 60, 5), meal("2", "LUNCH", 20, 120, 10), meal("3", "DINNER", 8, 20, 2)]);
    expect(heads(t).map(share)).toEqual(["50%", "100%", "20%"]);
    const segments = [...heads(t)[0]!.querySelectorAll<HTMLElement>(".meal-seg")];
    expect(segments.map((s) => s.style.flexGrow)).toEqual(["40", "240", "45"]);
  });

  it("leaves deleted entries out of a meal's figures, and a meal with only deleted entries keeps its name with none", () => {
    const deleted = [meal("4", "LUNCH", 100, 100, 100), meal("5", "DINNER", 1, 1, 1)];
    const t = table([meal("1", "BREAKFAST", 10, 60, 5), meal("2", "LUNCH", 20, 120, 10)], deleted);
    expect(heads(t).map(named)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(heads(t).map(share)).toEqual(["50%", "100%", undefined]);
    expect(heads(t)[2]!.querySelector(".meal-sum-energy")).toBeNull();
    expect(t.querySelectorAll("tbody")).toHaveLength(3);
  });

  it("says when a meal recorded no macronutrients, without a bar", () => {
    const t = table([meal("1", "BREAKFAST", 10, 60, 5), { ...meal("2", "MEAL_TYPE_UNSPECIFIED", 0, 0, 0), profile: { energyKcal: 120, nutrients: {} } }]);
    const none = heads(t)[1]!;
    expect(named(none)).toBe("No meal");
    expect(none.querySelector("svg.meal-glyph-other")).not.toBeNull();
    expect(none.querySelector(".meal-bar")).toBeNull();
    expect(none.querySelector(".meal-none")!.textContent).toBe("No protein, carbs or fat recorded");
    expect(none.querySelector(".meal-sum-energy")!.textContent).toBe("120");
    expect(share(heads(t)[0]!)).toBe("100%");
  });
});

describe("diary table meal headings with meal types the API adds later", () => {
  it("keeps each unknown meal type's entries together, under one heading", () => {
    const at = (id: string, mealType: string, iso: string): DiaryEntry => ({ ...entry(`e-abc-ab12-off-${id}`), mealType: mealType as DiaryEntry["mealType"], start: new Date(iso) });
    const entries = [at("1", "BRUNCH", "2026-11-07T10:00:00Z"), at("2", "SUPPER", "2026-11-07T11:00:00Z"), at("3", "BRUNCH", "2026-11-07T12:00:00Z")];
    const t = renderDiaryTable({ entries, pendingIds: new Set(), deleted: [], busy: new Map(), offline: false, onEdit: vi.fn(), onDelete: vi.fn(), onUndo: vi.fn(), onRepeat: vi.fn() });
    expect(t.querySelectorAll("tbody")).toHaveLength(2);
    expect([...t.querySelectorAll(".meal-head .meal-name")].map((n) => n.textContent)).toEqual(["Brunch", "Supper"]);
  });
});
