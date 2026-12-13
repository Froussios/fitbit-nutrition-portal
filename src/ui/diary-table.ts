import { KCAL_PER_GRAM, MACROS } from "../core/dashboard";
import { sumProfiles } from "../core/nutrients";
import type { QuickNote } from "../core/note";
import { byMeal, isSavedMeal, mealLabel, type DiaryEntry } from "../health/mapping";
import type { MealType } from "../health/types";
import { MACRO_SERIES } from "./dashboard";
import { el } from "./dom";
import { glyph, mealGlyph } from "./glyphs";
import { clockTime, noteLabel, noteThumb } from "./note-card";
import { formatAmount } from "../core/units";
import { amountText, energyLabel, fmtEnergy, fmtGrams } from "./format";
import type { RowEditor } from "./row-editor";

export interface DiaryTableOptions {
  readonly entries: readonly DiaryEntry[];
  /** IDs written in this session that the API has not returned yet. */
  readonly pendingIds: ReadonlySet<string>;
  /** Entries deleted in this session: still shown, crossed out, with an Undo. They do not count towards the totals. */
  readonly deleted: readonly DiaryEntry[];
  /** The entries with a delete, undo or edit under way, by ID, each with the tag to show: disabled until it succeeds or fails. */
  readonly busy: ReadonlyMap<string, string>;
  /** These actions need a connection, so the buttons are disabled while the browser is offline. */
  readonly offline: boolean;
  /** The row being edited, whose cells hold the editor's own controls. Only one at a time. */
  readonly editing?: RowEditor;
  readonly onEdit: (entry: DiaryEntry) => void;
  readonly onDelete: (entry: DiaryEntry) => void;
  readonly onUndo: (entry: DiaryEntry) => void;
  /** Logs the same food, amount and meal again, today at the current time (DR-36). */
  readonly onRepeat: (entry: DiaryEntry) => void;
  /** Whether the day shown is today: only today's entries have a + button. */
  readonly today?: boolean;
  /** Adds the entry's step to its amount (DR-37). */
  readonly onIncrement?: (entry: DiaryEntry) => void;
  /** What an empty day says. */
  readonly emptyText?: string;
  /** Opens the chat about this entry (DR-41). Left out while the chat can't be used, and the rows then have no chat button. */
  readonly onAsk?: (entry: DiaryEntry) => void;
  /** The day's quick notes still waiting (#164): a row each, under its meal, counted in no total. */
  readonly notes?: DiaryNotes;
}

export interface DiaryNotes {
  readonly list: readonly QuickNote[];
  /** Photos loaded so far, by note. */
  readonly photos: ReadonlyMap<string, string>;
  /** Notes with an action under way. */
  readonly busy: ReadonlySet<string>;
  readonly onLog: (note: QuickNote) => void;
  readonly onDismiss: (note: QuickNote) => void;
}

/** A row of the table: an entry, or a note waiting to be logged, which sorts by its meal and time like an entry. */
type Row = { readonly kind: "entry"; readonly entry: DiaryEntry; readonly mealType: MealType; readonly start: Date; readonly id: string } | { readonly kind: "note"; readonly note: QuickNote; readonly mealType: MealType; readonly start: Date; readonly id: string };

const entryRow = (entry: DiaryEntry): Row => ({ kind: "entry", entry, mealType: entry.mealType, start: entry.start, id: entry.id });
const noteRow = (note: QuickNote): Row => ({ kind: "note", note, mealType: note.mealType ?? "MEAL_TYPE_UNSPECIFIED", start: new Date(note.time), id: `note-${note.id}` });

/**
 * A quick note in the diary: one slim dashed row across the table, under its meal, so that it is seen where it
 * belongs without taking an entry's room (DR-58). It says it is not counted; Log it opens it in the log form.
 */
function noteTableRow(note: QuickNote, notes: DiaryNotes, offline: boolean): HTMLElement {
  const busy = notes.busy.has(note.id);
  const label = noteLabel(note);
  return el(
    "tr",
    { class: "note-row", "data-note-row": note.id },
    el(
      "td",
      { colspan: 7 },
      el(
        "div",
        { class: "note-line" },
        noteThumb(note, notes.photos.get(note.id)) || el("span", { class: "note-thumb text-only", "aria-hidden": "true" }, glyph("note")),
        el("span", { class: "note-body" }, el("span", { class: "note-text", title: label }, label), el("span", { class: "note-meta" }, `${clockTime(note.time)}, not counted`)),
        el("button", { type: "button", class: "primary note-log", disabled: busy, "aria-label": `Log the note ${label}`, onclick: () => notes.onLog(note) }, "Log it"),
        el("button", { type: "button", class: "icon", disabled: busy || offline, title: "Dismiss", "aria-label": `Dismiss the note ${label}`, onclick: () => notes.onDismiss(note) }, glyph("cross")),
      ),
    ),
  );
}

const SVG_NS = "http://www.w3.org/2000/svg";

function lockIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("fill-rule", "evenodd");
  path.setAttribute("d", "M8 1a4 4 0 0 0-4 4v2H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1h-1V5a4 4 0 0 0-4-4ZM5.5 7V5a2.5 2.5 0 0 1 5 0v2Z");
  svg.append(path);
  return svg;
}

function pencilIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", "M11.3 1.3a1.5 1.5 0 0 1 2.1 0l1.3 1.3a1.5 1.5 0 0 1 0 2.1l-1.2 1.2-3.4-3.4ZM9 3.6 12.4 7l-7.6 7.6-4 .8.8-4Z");
  svg.append(path);
  return svg;
}

/** A circling arrow around a plus: one more of this entry (the plus keeps it from reading as reload). */
function repeatIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.75");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", "M13.75 8A5.75 5.75 0 1 1 11.6 3.5M12 1.25V3.9H9.35M8 5.75v4.5M5.75 8h4.5");
  svg.append(path);
  return svg;
}

/** A speech bubble: ask the chat about this entry. */
function askIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", "M2.5 2A1.5 1.5 0 0 0 1 3.5v7A1.5 1.5 0 0 0 2.5 12H4v3l3.6-3h5.9a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 13.5 2Z");
  svg.append(path);
  return svg;
}

/**
 * Stands in for the delete button on an entry from another app, which the write scope does not cover.
 * A tap or a key opens the explanation, since a title alone never shows on a touch screen.
 */
function notOwnedMark(e: DiaryEntry): DocumentFragment {
  const note = e.sourceLabel ? `Logged by ${e.sourceLabel}, not this app, so it can't be changed here.` : "Logged by another app, so it can't be changed here.";
  const id = `not-owned-${e.id}`;
  const mark = document.createDocumentFragment();
  mark.append(
    el("button", { type: "button", class: "icon not-owned", "data-entry": e.id, title: note, "aria-label": `Why ${e.displayName} can't be changed`, popovertarget: id }, lockIcon()),
    el("div", { id, class: "not-owned-note", popover: "auto" }, note),
  );
  return mark;
}

/** What a row is going through, if anything. */
function rowTag(id: string, deleted: ReadonlySet<string>, busy: ReadonlyMap<string, string>, pending: ReadonlySet<string>): HTMLElement | undefined {
  const text = deleted.has(id) ? "deleted" : (busy.get(id) ?? (pending.has(id) ? "syncing" : undefined));
  return text ? el("span", { class: "tag" }, text) : undefined;
}

/**
 * The Amount cell outside the editor: the serving, a mark for a saved meal, which has no amount of its own (DR-44), or
 * "–" when the entry recorded none.
 */
function amountCell(e: DiaryEntry): HTMLElement | string {
  const text = amountText(e);
  return e.amount === undefined && isSavedMeal(e) ? el("span", { class: "from-meal", title: "Logged from a saved meal, as one entry with no amount of its own" }, text) : text;
}

/** Consecutive rows of the same meal, in the table's order: each meal is a tbody of its own, headed by its name and figures. */
function mealGroups(sorted: readonly Row[]): Row[][] {
  const groups: Row[][] = [];
  for (const e of sorted) {
    const last = groups.at(-1);
    if (last && last[0]!.mealType === e.mealType) last.push(e);
    else groups.push([e]);
  }
  return groups;
}

/** The energy each macronutrient gives, in kcal, by the Atwater factors, as on the dashboard's bar by macronutrient. */
function macroKcal(p: ReturnType<typeof sumProfiles>): number[] {
  return MACROS.map((m) => (p.nutrients[m] ?? 0) * KCAL_PER_GRAM[m]);
}

/** "Breakfast", "Before lunch", "No meal": the meal named on its own, as the heading of its entries. */
function mealName(e: Pick<DiaryEntry, "mealType">): string {
  const label = e.mealType === "MEAL_TYPE_UNSPECIFIED" ? "no meal" : mealLabel(e.mealType);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * A meal's heading, over its entries (DR-55, revising DR-48): the meal's glyph and name, its energy in the energy column,
 * and across Protein to Fat a slim bar of its protein, carbs and fat, each block as wide as the energy it gives. The bar
 * is as long as the meal's share of `largest`, the most any meal of the day has, so meals compare at a glance; its blocks
 * print nothing, and their tooltips and the bar's accessible name give the grams. A meal whose entries are all deleted
 * keeps its name, with no figures.
 */
function mealHead(first: Pick<DiaryEntry, "mealType">, live: readonly DiaryEntry[], sum: ReturnType<typeof sumProfiles>, largest: number): HTMLElement {
  const name = mealName(first);
  const head = el("th", { scope: "rowgroup", colspan: 2 }, el("span", { class: "meal-name" }, mealGlyph(first.mealType), name));
  if (live.length === 0) return el("tr", { class: "meal-head" }, head, el("td", { colspan: 5 }));
  const values = macroKcal(sum);
  const whole = values.reduce((a, b) => a + b, 0);
  const grams = MACROS.map((m) => fmtGrams(sum.nutrients[m] ?? 0));
  const energy = `${fmtEnergy(sum.energyKcal)} ${energyLabel()}`;
  const parts = MACRO_SERIES.flatMap((s, i) => (values[i]! > 0 ? [i] : []));
  const label = `${name}: ${energy}; ${MACRO_SERIES.map((s, i) => `${s.name.toLowerCase()} ${grams[i]}`).join(", ")}`;
  return el(
    "tr",
    { class: "meal-head" },
    head,
    el("td", { class: "num meal-sum-energy", title: energy }, fmtEnergy(sum.energyKcal)),
    el(
      "td",
      { colspan: 3 },
      whole > 0
        ? el(
            "div",
            { class: "meal-bar", role: "img", "aria-label": label, style: `width: ${Number(((whole / largest) * 100).toFixed(2))}%` },
            ...parts.map((i) =>
              el("div", { class: "meal-seg", style: `flex-grow: ${values[i]}; background: var(${MACRO_SERIES[i]!.color})`, title: `${MACRO_SERIES[i]!.name} ${grams[i]}` }),
            ),
          )
        : el("span", { class: "meal-none" }, "No protein, carbs or fat recorded"),
    ),
    el("td", {}),
  );
}

export function renderDiaryTable({ entries, pendingIds, deleted, busy, offline, editing, onEdit, onDelete, onUndo, onRepeat, today = false, onIncrement, emptyText = "Nothing logged today yet.", onAsk, notes }: DiaryTableOptions): HTMLElement {
  const noteList = notes?.list ?? [];
  if (entries.length === 0 && deleted.length === 0 && noteList.length === 0) {
    return el("p", { class: "empty" }, emptyText);
  }

  const total = sumProfiles(entries.map((e) => e.profile));
  const deletedIds = new Set(deleted.map((e) => e.id));
  // Each meal's rows, deleted ones and notes included, and the sum of its entries that count, which its stats show.
  const meals = mealGroups([...entries.map(entryRow), ...deleted.map(entryRow), ...noteList.map(noteRow)].sort(byMeal)).map((rows) => {
    const live = rows.flatMap((r) => (r.kind === "entry" && !deletedIds.has(r.id) ? [r.entry] : []));
    return { rows, live, sum: sumProfiles(live.map((e) => e.profile)) };
  });
  // The meal with the most energy from its macronutrients: its bar is the full width, and every other meal's is to scale.
  const largest = Math.max(0, ...meals.map(({ sum }) => macroKcal(sum).reduce((a, b) => a + b, 0)));
  // No time column: entries are grouped by meal, and a time that disagrees with its meal only confuses (DR-27). No meal
  // column either: each meal heads its own entries (DR-55). The macronutrients' headings are their colours, named for
  // assistive technology and in a tooltip.
  const head = [
    el("th", { scope: "col" }, el("span", { class: "visually-hidden" }, "Food")),
    el("th", { scope: "col", class: "num" }, el("span", { class: "visually-hidden" }, "Amount")),
    el("th", { scope: "col", class: "num" }, energyLabel()),
    ...MACRO_SERIES.map((s) => el("th", { scope: "col", class: "num", title: `${s.name}, g` }, el("span", { class: "macro-key", style: `background: var(${s.color})` }), el("span", { class: "visually-hidden" }, s.name), "g")),
    el("th", { scope: "col" }, el("span", { class: "visually-hidden" }, "Actions")),
  ];

  return el(
    "div",
    { class: "table-wrap" },
    el(
      "table",
      {},
      el("thead", {}, el("tr", {}, ...head)),
      ...meals.map(({ rows, live, sum }) =>
        el(
          "tbody",
          {},
          mealHead(rows[0]!, live, sum, largest),
          ...rows.map((row) => {
            if (row.kind === "note") return noteTableRow(row.note, notes!, offline);
            const e = row.entry;
            const editor = editing?.id === e.id ? editing : undefined;
            // Whether the row has an Edit button (a meal prep share is changed from its batch), and whether it is enabled.
            // A double-click on the row opens the editor under the same conditions.
            const hasEdit = e.own && !deletedIds.has(e.id) && e.ref?.source !== "prep";
            const canEdit = !offline && !busy.has(e.id) && !editing;
            const editable = hasEdit && canEdit;
            // On today's entries, + adds one more of what was logged (DR-37). It replaces the entry, like an edit.
            const step = today && onIncrement && !deletedIds.has(e.id) ? e.increment : undefined;
            const stepText = step && `${formatAmount(step.amount)} ${step.unit}`;
            const incrementButton =
              step &&
              el(
                "button",
                { type: "button", class: "icon increment", "data-entry-increment": e.id, title: offline ? "Changing needs a connection" : `Add ${stepText}`, "aria-label": `Add ${stepText} to ${e.displayName}`, "aria-busy": String(busy.has(e.id)), disabled: offline || busy.has(e.id), onclick: () => onIncrement?.(e) },
                `+${stepText}`,
              );
            // Any entry can be logged again, whichever app logged it, but a meal prep share would need a portion of its batch.
            const repeatButton =
              !deletedIds.has(e.id) &&
              e.ref?.source !== "prep" &&
              el(
                "button",
                { type: "button", class: "icon repeat", "data-entry-repeat": e.id, title: offline ? "Logging needs a connection" : "Log again today", "aria-label": `Log ${e.displayName} again today`, "aria-busy": String(busy.has(e.id)), disabled: offline || busy.has(e.id), onclick: () => onRepeat(e) },
                repeatIcon(),
              );
            // Any entry can be asked about, whichever app logged it: the chat says what it can't change.
            const askButton =
              onAsk &&
              !deletedIds.has(e.id) &&
              el(
                "button",
                { type: "button", class: "icon ask", "data-entry-ask": e.id, title: "Ask the chat about this entry", "aria-label": `Ask the chat about ${e.displayName}`, onclick: () => onAsk(e) },
                askIcon(),
              );
            return el(
              "tr",
              {
                class: [deletedIds.has(e.id) && "deleted", (pendingIds.has(e.id) || busy.has(e.id)) && "pending", editor && "editing"].filter(Boolean).join(" ") || undefined,
                // A double-click anywhere on the row but its buttons opens it for editing, like its Edit button.
                ondblclick: editable
                  ? (ev: Event) => {
                      if (ev.target instanceof Element && ev.target.closest("button, [popover]")) return;
                      // The double-click also selected a word, which would stay highlighted behind the editor.
                      window.getSelection()?.removeAllRanges();
                      onEdit(e);
                    }
                  : undefined,
              },
              // While editing, the meal and the day sit under the food's name, since the meal heads the rows rather than having a column.
              el("td", { class: "food" }, e.displayName, e.byAssistant ? el("span", { class: "by-assistant", title: "Logged by Claude" }, "Claude") : undefined, rowTag(e.id, deletedIds, busy, pendingIds), editor && el("div", { class: "when-edit" }, editor.meal, editor.day)),
              el("td", { class: "num" }, editor ? editor.amount : amountCell(e)),
              el("td", { class: "num" }, editor ? editor.energy : fmtEnergy(e.profile.energyKcal)),
              el("td", { class: "num" }, editor ? editor.protein : fmtGrams(e.profile.nutrients.protein)),
              el("td", { class: "num" }, editor ? editor.carbs : fmtGrams(e.profile.nutrients.carbohydrates)),
              el("td", { class: "num" }, editor ? editor.fat : fmtGrams(e.profile.nutrients.fat)),
              el(
                "td",
                {},
                el(
                  "div",
                  { class: "row-actions" },
                  editor
                    ? editor.actions
                    : // The write scope only covers entries this app created.
                      !e.own
                    ? [askButton, repeatButton, notOwnedMark(e)]
                    : deletedIds.has(e.id)
                      ? el(
                          "button",
                          { type: "button", class: "icon undo", "data-entry": e.id, title: offline ? "Undoing needs a connection" : "Undo delete (logs this entry again)", "aria-label": `Undo deleting ${e.displayName}`, "aria-busy": String(busy.has(e.id)), disabled: offline || busy.has(e.id), onclick: () => onUndo(e) },
                          // U+FE0E: as text, because some phones would otherwise draw this one as an emoji.
                          "↩\uFE0E",
                        )
                      : [
                          incrementButton,
                          askButton,
                          repeatButton,
                          hasEdit &&
                          el(
                            "button",
                            { type: "button", class: "icon edit", "data-entry-edit": e.id, title: offline ? "Editing needs a connection" : editing ? "Finish the edit you started first" : "Edit entry", "aria-label": `Edit ${e.displayName}`, disabled: !canEdit, onclick: () => onEdit(e) },
                            pencilIcon(),
                          ),
                          el(
                            "button",
                            { type: "button", class: "icon", "data-entry": e.id, title: offline ? "Deleting needs a connection" : "Delete entry", "aria-label": `Delete ${e.displayName}`, "aria-busy": String(busy.has(e.id)), disabled: offline || busy.has(e.id), onclick: () => onDelete(e) },
                            "✕",
                          ),
                        ],
                ),
              ),
            );
          }),
        ),
      ),
      el(
        "tfoot",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "row", colspan: 2 }, `Total (${entries.length} ${entries.length === 1 ? "entry" : "entries"})`),
          el("td", { class: "num" }, fmtEnergy(total.energyKcal)),
          el("td", { class: "num" }, fmtGrams(total.nutrients.protein)),
          el("td", { class: "num" }, fmtGrams(total.nutrients.carbohydrates)),
          el("td", { class: "num" }, fmtGrams(total.nutrients.fat)),
          el("td", {}),
        ),
      ),
    ),
  );
}
