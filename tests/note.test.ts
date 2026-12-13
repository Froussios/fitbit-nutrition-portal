// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { buildNutritionLogPoint, toDiaryEntry } from "../src/health/mapping";
import { byNoteTime, guessMeal, MAX_NOTE_PHOTO, MAX_NOTE_TEXT, noteProblem, type QuickNote } from "../src/core/note";
import { renderDiaryTable } from "../src/ui/diary-table";
import { createNoteCard } from "../src/ui/note-card";

const note = (id: string, text: string, time: Date, extra: Partial<QuickNote> = {}): QuickNote => ({ id, text, time: time.getTime(), mealType: null, hasPhoto: false, createdAt: 0, ...extra });

describe("quick notes", () => {
  it("guesses the meal from the clock", () => {
    expect(guessMeal(new Date(2026, 10, 19, 7, 30))).toBe("BREAKFAST");
    expect(guessMeal(new Date(2026, 10, 19, 12, 40))).toBe("LUNCH");
    expect(guessMeal(new Date(2026, 10, 19, 19, 0))).toBe("DINNER");
    expect(guessMeal(new Date(2026, 10, 19, 15, 30))).toBe("SNACK");
    expect(guessMeal(new Date(2026, 10, 19, 23, 30))).toBe("SNACK");
  });

  it("needs text or a photo, each within its limit", () => {
    expect(noteProblem({ text: "flat white", photo: null })).toBeUndefined();
    expect(noteProblem({ text: "", photo: "data:image/jpeg;base64,AAAA" })).toBeUndefined();
    expect(noteProblem({ text: "  ", photo: null })).toMatch(/Write something/);
    expect(noteProblem({ text: "x".repeat(MAX_NOTE_TEXT + 1), photo: null })).toMatch(/up to/);
    expect(noteProblem({ text: "", photo: `data:image/jpeg;base64,${"A".repeat(MAX_NOTE_PHOTO)}` })).toMatch(/photo/);
    expect(noteProblem({ text: "", photo: "data:image/png;base64,AAAA" })).toMatch(/photo/);
  });

  it("orders notes oldest first", () => {
    const a = note("aaaaaaa1", "a", new Date(2026, 10, 19, 12));
    const b = note("bbbbbbb1", "b", new Date(2026, 10, 18, 12));
    expect([a, b].sort(byNoteTime).map((n) => n.id)).toEqual(["bbbbbbb1", "aaaaaaa1"]);
  });
});

describe("a note in the diary", () => {
  const entry = toDiaryEntry(
    buildNutritionLogPoint(
      { food: { ref: { source: "off", id: "1" }, name: "Banana", basis: "g", per100: { energyKcal: 90, nutrients: {} }, portions: [] }, quantity: 100, unit: "g", mealType: "LUNCH", time: new Date(2026, 10, 19, 12, 50) },
      { id: "e-abc-ab12-off-1", servingUnits: {} },
    ),
  )!;
  const render = (notes: QuickNote[], entries = [entry]) => {
    const onLog = vi.fn();
    const onDismiss = vi.fn();
    const table = renderDiaryTable({ entries, pendingIds: new Set(), deleted: [], busy: new Map(), offline: false, onEdit: vi.fn(), onDelete: vi.fn(), onUndo: vi.fn(), onRepeat: vi.fn(), notes: { list: notes, photos: new Map(), busy: new Set(), onLog, onDismiss } });
    document.body.replaceChildren(table);
    return { table, onLog, onDismiss };
  };

  it("is a row under its meal, counted in no total", () => {
    const n = note("note0001", "half a ham sandwich", new Date(2026, 10, 19, 12, 40), { mealType: "LUNCH" });
    const { table, onLog, onDismiss } = render([n]);
    const lunch = [...table.querySelectorAll("tbody")].find((b) => b.textContent?.includes("Lunch"))!;
    const rows = [...lunch.querySelectorAll("tr:not(.meal-head)")];
    // Sorted with the entries by time: the note at 12:40 comes before the banana at 12:50.
    expect(rows.map((r) => r.classList.contains("note-row"))).toEqual([true, false]);
    expect(rows[0]!.textContent).toContain("not counted");
    expect(table.querySelector("tfoot")!.textContent).toContain("Total (1 entry)");
    expect(table.querySelector("tfoot")!.textContent).toContain("90");
    rows[0]!.querySelector<HTMLButtonElement>("button.note-log")!.click();
    expect(onLog).toHaveBeenCalledWith(n);
    rows[0]!.querySelector<HTMLButtonElement>('button[aria-label^="Dismiss"]')!.click();
    expect(onDismiss).toHaveBeenCalledWith(n);
  });

  it("heads a meal of its own when the meal has no entries, with no figures, and shows on an empty day", () => {
    const { table } = render([note("note0001", "biscuits", new Date(2026, 10, 19, 15, 10), { mealType: "SNACK" })]);
    const snack = [...table.querySelectorAll("tbody")].find((b) => b.textContent?.includes("Snack"))!;
    expect(snack.querySelector(".meal-sum-energy")).toBeNull();
    const empty = render([note("note0001", "", new Date(2026, 10, 19, 15, 10), { hasPhoto: true })], []).table;
    expect(empty.querySelector("tr.note-row")?.textContent).toContain("Photo");
  });
});

describe("the Notes tab", () => {
  it("lists notes by day, oldest first, and a dismissed one with an undo", () => {
    const actions = { onNew: vi.fn(), onLog: vi.fn(), onDismiss: vi.fn(), onRestore: vi.fn() };
    const card = createNoteCard(actions);
    const older = note("note0001", "pho", new Date(2026, 10, 17, 13, 20));
    const today = note("note0002", "sandwich", new Date(2026, 10, 19, 12, 40));
    const gone = note("note0003", "coffee", new Date(2026, 10, 17, 9, 0));
    card.update({ notes: [today, older], loading: false, error: "", offline: false, dismissed: [gone], busy: new Set(), messages: new Map(), photos: new Map(), today: "2026-11-19" });
    const days = [...card.element.querySelectorAll(".note-day")];
    expect(days.map((d) => d.querySelector("h3")!.textContent)).toEqual(["Tuesday, 17 Nov 2026", "Today"]);
    expect([...days[0]!.querySelectorAll(".note-item")].map((i) => i.classList.contains("dismissed"))).toEqual([true, false]);
    [...days[0]!.querySelectorAll("button")].find((b) => b.textContent === "Undo")!.click();
    expect(actions.onRestore).toHaveBeenCalledWith(gone);
    [...days[1]!.querySelectorAll("button")].find((b) => b.textContent === "Log it")!.click();
    expect(actions.onLog).toHaveBeenCalledWith(today);
  });
});
