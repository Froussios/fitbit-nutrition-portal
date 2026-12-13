import { amountAi } from "../ai/amount-ai";
import { defaultAmount } from "../core/amount-text";
import { nutrientsForAmount, type FoodItem } from "../core/food";
import { kjToKcal } from "../core/nutrients";
import { byName, expandMeal, tooManyIngredients, type SavedMeal } from "../core/meal";
import type { QuickNote } from "../core/note";
import { batchProfile, FRACTION_EPSILON, leftOf, parseFraction, portionProfile, type Prep, type PrepIngredient } from "../core/prep";
import { addCivilDays, civilDate, formatShortDate, onCivilDate, toDateTimeLocalValue } from "../core/time";
import type { BaseUnit } from "../core/units";
import { MEAL_TYPES, type LogDraft } from "../health/mapping";
import type { MealType } from "../health/types";
import type { FoodCatalog } from "../food/catalog";
import { describeError, logger } from "../debug/log";
import { createAmountField } from "./amount-field";
import { glyph, mealGlyph } from "./glyphs";
import { el, errorMessage, replaceChildren, singleTabStop } from "./dom";
import { infoTip } from "./info-tip";
import { createFoodCombobox, type ComboExtra } from "./food-combobox";
import { field } from "./form-fields";
import { energyLabel, fmtEnergy, madeAgo, percent, summary } from "./format";
import { createIngredientAdder } from "./ingredient-adder";
import { createIngredientList } from "./ingredient-list";
import { clockTime, noteDay, noteLabel, noteThumb } from "./note-card";

const log = logger("log-form");

/** Where the search looks, kept on this device. */
const SOURCES_KEY = "foodDiary.searchSources";
/** While typing, at most this many meal preps come before the food search hits, which keep most of the list. */
const MAX_PREP_HITS = 2;
/** The same for saved meals. */
const MAX_MEAL_HITS = 2;
/** Under an empty search, at most this many saved meals, by name. The search finds the rest. */
export const MAX_MEALS_ON_HAND = 8;

/** What came of eating or discarding a prep. */
export interface PrepOutcome {
  readonly text: string;
  readonly error: boolean;
  /** The portion counts as eaten, even if something went wrong: the form is cleared, so that trying again can't eat it twice. */
  readonly eaten?: boolean;
  /** Offered after a discard, to bring the prep back. */
  readonly undo?: () => Promise<PrepOutcome>;
}

export interface LogFormPrepActions {
  /** A null fraction eats the rest. */
  eat(prep: Prep, fraction: number | null, mealType: MealType | undefined, time: Date): Promise<PrepOutcome>;
  discard(prep: Prep): Promise<PrepOutcome>;
}

export interface LogFormPrepState {
  /** False on a site without the meal prep API: the form then searches foods only. */
  readonly available: boolean;
  /** Preps with some left that are not discarded. */
  readonly preps: readonly Prep[];
  /** Preps with an action under way. */
  readonly busy: ReadonlySet<string>;
}

export interface LogFormMealState {
  /** False on a site whose API has no saved meals: the form then doesn't offer them. */
  readonly available: boolean;
  readonly meals: readonly SavedMeal[];
}

/** Logs a saved meal as one entry under its name, with the ingredients as changed for this entry. Throws why it failed. */
export type LogMeal = (meal: SavedMeal, ingredients: readonly PrepIngredient[], mealType: MealType | undefined, time: Date) => Promise<void>;

export interface LogFormNoteState {
  /** False on a site whose API has no quick notes: the search then offers none. */
  readonly available: boolean;
  /** The notes waiting, for the other notes of the day shown beside the one being logged. */
  readonly notes: readonly QuickNote[];
  /** Photos loaded so far, by note. */
  readonly photos: ReadonlyMap<string, string>;
}

/** Thrown by LogNote when some of the entries were logged before one failed: those are taken off the list. */
export class NoteLogError extends Error {
  override name = "NoteLogError";
  constructor(
    message: string,
    /** How many of the entries, from the first, are in the diary. */
    readonly logged: number,
  ) {
    super(message);
  }
}

export interface LogFormNoteActions {
  /**
   * Logs each entry as its own diary entry, then deletes the note. A saved meal is one entry under its name. Throws why
   * it failed, as a NoteLogError if some entries were logged first.
   */
  log(note: QuickNote, entries: readonly PrepIngredient[], mealType: MealType | undefined, time: Date): Promise<void>;
  /** Keeps what was typed in the search as a quick note, at the form's time. */
  save(text: string, mealType: MealType | undefined, time: Date): Promise<PrepOutcome>;
}

export interface LogForm {
  readonly element: HTMLElement;
  /** Blocks submitting while the browser is offline; what the user entered stays in the form. */
  setOffline(offline: boolean): void;
  /** Shows the preview again, after the energy unit changes. */
  refreshPreview(): void;
  /** Moves an untouched time to the default again, after the viewed day changes. */
  refreshTime(): void;
  /** The user's meal preps, as last listed. */
  setPreps(state: LogFormPrepState): void;
  /** Picks a prep, as if it was chosen in the search, and puts the focus on its portion. */
  choosePrep(prep: Prep): void;
  /** The user's saved meals, as last listed. */
  setMeals(state: LogFormMealState): void;
  /** Picks a saved meal, as if it was chosen in the search. */
  chooseMeal(meal: SavedMeal): void;
  /** The user's quick notes, as last listed. */
  setNotes(state: LogFormNoteState): void;
  /** Logs a quick note: the note is pinned above its entries, at its time and meal, until it is logged or closed. */
  chooseNote(note: QuickNote): void;
}

interface Sources {
  foods: boolean;
  preps: boolean;
  meals: boolean;
}

function readSources(): Sources {
  try {
    const saved = JSON.parse(localStorage.getItem(SOURCES_KEY) ?? "null") as Partial<Sources> | null;
    return { foods: saved?.foods !== false, preps: saved?.preps !== false, meals: saved?.meals !== false };
  } catch {
    return { foods: true, preps: true, meals: true };
  }
}

function saveSources(sources: Sources) {
  try {
    localStorage.setItem(SOURCES_KEY, JSON.stringify(sources));
  } catch {
    // Not kept: the next visit searches everything again.
  }
}

/**
 * Form for one diary entry. The food is found by searching the catalogue as you type (docs/FOOD_SEARCH.md), entered
 * as a custom food per 100 g / 100 ml, or is a portion of a meal prep (#55). Until something is chosen, only the
 * search shows, with the meal preps on hand under it. The fields then suit what was chosen: an amount and unit for a
 * food, or a share of the batch for a prep.
 */
export function createLogForm(
  catalog: FoodCatalog,
  onSubmit: (draft: LogDraft) => Promise<void>,
  defaultTime: () => Date = () => new Date(),
  prepActions?: LogFormPrepActions,
  logMeal?: LogMeal,
  noteActions?: LogFormNoteActions,
): LogForm {
  /** The chosen catalogue food, once its full nutrients have loaded. */
  let chosen: FoodItem | undefined;
  /** The custom-food row was chosen. */
  let custom = false;
  /** A chosen food whose nutrients are still loading. */
  let loading: string | undefined;
  /** The chosen meal prep. */
  let prep: Prep | undefined;
  /** The chosen saved meal, as it was when chosen or last listed. */
  let meal: SavedMeal | undefined;
  /** The quick note being logged. */
  let note: QuickNote | undefined;
  let choice = 0;
  let saving = false;
  let offline = false;
  let prepState: LogFormPrepState = { available: false, preps: [], busy: new Set() };
  let mealState: LogFormMealState = { available: false, meals: [] };
  let noteState: LogFormNoteState = { available: false, notes: [], photos: new Map() };
  const sources = readSources();
  /** What is searched now: meal preps and saved meals only where the site has them. */
  const searchesPreps = () => prepState.available && sources.preps;
  const searchesMeals = () => mealState.available && sources.meals;
  /** Foods, unless another source is on instead: one always stays on. */
  const searchesFoods = () => sources.foods || (!searchesPreps() && !searchesMeals());

  // Custom food fields, values per 100 g or 100 ml.
  const cName = el("input", { id: "c-name", type: "text", placeholder: "e.g. Homemade muesli", maxlength: 80 });
  const cBasis = el("select", { id: "c-basis" }, el("option", { value: "g" }, "per 100 g"), el("option", { value: "ml" }, "per 100 ml"));
  const cEnergy = numberInput("c-energy", "0", "1");
  const cEnergyUnit = el("select", { id: "c-energy-unit" }, el("option", { value: "kj" }, "kJ"), el("option", { value: "kcal" }, "kcal"));
  const cProtein = numberInput("c-protein", "0", "0.1");
  const cCarbs = numberInput("c-carbs", "0", "0.1");
  const cFat = numberInput("c-fat", "0", "0.1");
  const customFields = el(
    "fieldset",
    { class: "custom", hidden: true },
    el("legend", {}, "Custom food (values per 100)"),
    field("Name", cName),
    el("div", { class: "row" }, field("Basis", cBasis), field("Energy", cEnergy), field("Unit", cEnergyUnit)),
    el("div", { class: "row" }, field("Protein (g)", cProtein), field("Carbs (g)", cCarbs), field("Fat (g)", cFat)),
  );

  const amount = createAmountField({ id: "qty", unitId: "unit", placeholder: "e.g. 90 g", onChange: () => refreshPreview(), interpreter: amountAi });
  /** A food's amount, which a prep doesn't have. */
  const foodFields = el("div", {}, el("div", { class: "row" }, field("Amount", amount.input), field("Unit", amount.unitSelect)), amount.note);

  // A prep's fields: what is left of the batch, and how much of it to eat. A share, never a weight (docs/ARCHITECTURE.md section 4.5).
  const batchMeter = el("meter", { min: 0, max: 1 });
  const batchLeft = el("span", { class: "prep-left" });
  const batchAge = el("span", { class: "prep-age" });
  const portion = el("input", { id: "portion", type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "1/6, 25% or 0.25" });
  const eatRest = el("button", { type: "button", onclick: () => void eatPrep(true) }, "Eat the rest");
  const discard = el("button", { type: "button", onclick: () => void discardPrep() }, "Discard batch");
  const prepFields = el(
    "div",
    { class: "prep-fields", hidden: true },
    el("div", { class: "batch" }, el("span", {}, "Batch"), batchMeter, batchLeft, batchAge),
    el("div", { class: "row" }, el("div", { class: "field portion-field" }, el("span", {}, el("label", { for: "portion" }, "Portion")), portion)),
  );
  portion.addEventListener("input", () => refreshPreview());

  // A saved meal's fields: its ingredients, which can be changed for this entry only. The meal stays as saved.
  const ingredients = createIngredientList({ id: "log-meal-amount", mode: "adjust", onChange: () => refreshPreview() });
  const adder = createIngredientAdder({
    catalog,
    id: "meal-add",
    placeholder: "Search foods and saved meals, e.g. sour cream",
    meals: () => (mealState.available ? mealState.meals : []),
    // Most meals are logged as saved, so the list of ingredients shows and the fields to add one fold away.
    folded: true,
    onAdd: (added) => {
      const problem = tooManyIngredients(ingredients.size, added.length);
      if (problem) return problem;
      ingredients.add(added);
      refreshPreview();
      return undefined;
    },
  });
  const adjustedText = el("span", {});
  const adjusted = el(
    "p",
    { class: "adjusted", hidden: true },
    adjustedText,
    el("button", { type: "button", class: "link", onclick: () => resetMeal(true) }, "Reset to the saved meal"),
  );
  const mealFields = el(
    "div",
    { class: "meal-fields", hidden: true },
    el(
      "div",
      { class: "ingredients-head" },
      "Ingredients, for this entry",
      infoTip("About these ingredients", "Changes here are for this entry only.", "To change the saved meal itself, edit it in Saved meals."),
    ),
    ingredients.element,
    adder.element,
    adjusted,
  );

  // A quick note's fields (#164): the note pinned at the top, so that it stays in sight while its entries are made, and
  // the entries, each its own diary entry. Like a saved meal's ingredients, for familiarity, but a note is not a meal.
  const notePin = el("div", { class: "note-pin", hidden: true });
  const alsoNoted = el("p", { class: "also-noted", hidden: true });
  const noteEntries = createIngredientList({ id: "note-entry", mode: "edit", noun: "entry", onChange: () => (refreshPreview(), syncDay()) });
  const noteAdder = createIngredientAdder({
    catalog,
    id: "note-add",
    placeholder: "Search foods and saved meals",
    meals: () => (mealState.available ? mealState.meals : []),
    folded: true,
    summary: "Add an entry",
    added: (added, from) => `Added ${from ? from.name : (added[0]?.label ?? "it")}.`,
    // A saved meal is one entry under its name, as when it is logged on its own.
    onAdd: (added, from) => {
      const entries = from ? [mealEntry(from.meal, from.servings)] : added;
      const problem = tooManyIngredients(noteEntries.size, entries.length);
      if (problem) return problem.replace("A meal can have up to", "A note can have up to").replace("ingredients", "entries");
      noteEntries.add(entries);
      refreshPreview();
      syncDay();
      syncSubmit();
      return undefined;
    },
  });
  const noteFields = el(
    "div",
    { class: "note-fields", hidden: true },
    el(
      "div",
      { class: "ingredients-head" },
      "Entries from this note",
      infoTip("About these entries", "Each is its own diary entry. A saved meal is one entry under its name.", "Logging them deletes the note."),
    ),
    noteEntries.element,
    noteAdder.element,
  );

  /** Starts the chosen meal's ingredients again from the meal as saved. */
  const resetMeal = (focus = false) => {
    if (!meal) return;
    ingredients.set(meal.ingredients);
    adder.reset();
    refreshPreview();
    if (focus) combobox.input.focus();
  };

  // The meal as glyphs, a time of day each (DR-55): breakfast, lunch, dinner and snack, none picked at first (DR-17).
  // Radio buttons, so the arrow keys move between them; each is named, and the one chosen is also named beside them.
  // Nothing picked is no meal: clicking the one picked, or Space on it, unpicks it (DR-56).
  const mealChoices = MEAL_TYPES;
  /** The meal chosen before the click being handled: a click fires before the radio's change. */
  let mealBefore = "";
  /** The radio Space last unpicked: a browser may still click it on the key's release, which must not pick it. */
  let spaceUnpicked: HTMLInputElement | undefined;
  const unpick = (radio: HTMLInputElement) => {
    radio.checked = false;
    showMeal();
  };
  const mealRadios = mealChoices.map(({ value }) =>
    el("input", {
      type: "radio",
      name: "log-meal",
      id: `meal-${value.toLowerCase()}`,
      value,
      onclick: (e: Event) => {
        const radio = e.currentTarget as HTMLInputElement;
        if (radio === spaceUnpicked || radio.value === mealBefore) unpick(radio);
      },
      // Chromium fires no click for Space on a picked radio, so Space unpicks it here. Held down, its repeats do nothing.
      onkeydown: (e: Event) => {
        const radio = e.currentTarget as HTMLInputElement;
        const key = e as KeyboardEvent;
        if (key.key === " " && key.repeat && radio === spaceUnpicked) return e.preventDefault();
        spaceUnpicked = undefined;
        if (key.key !== " " || !radio.checked) return;
        e.preventDefault();
        spaceUnpicked = radio;
        unpick(radio);
      },
      // The next key or pointer press is not the one that unpicked it. (A timer is no good: Chromium runs input first.)
      onpointerdown: () => (spaceUnpicked = undefined),
      onblur: () => (spaceUnpicked = undefined),
      onchange: () => showMeal(),
    }),
  );
  const mealChosen = el("span", { class: "meal-chosen", "aria-hidden": "true" });
  const mealPicker = el(
    "fieldset",
    { id: "meal", class: "meal-picker" },
    el("legend", { class: "visually-hidden" }, "Meal"),
    ...mealChoices.map(({ value, label }, i) => el("label", { class: "meal-choice", title: label }, mealRadios[i]!, mealGlyph(value), el("span", { class: "visually-hidden" }, label))),
    mealChosen,
  );
  /** The meal chosen, or "" for no meal. */
  const mealValue = () => mealRadios.find((r) => r.checked)?.value ?? "";
  const showMeal = () => {
    mealBefore = mealValue();
    mealChosen.textContent = mealChoices.find((m) => m.value === mealBefore)?.label ?? "";
  };
  showMeal();
  const time = el("input", { id: "time", type: "datetime-local", value: toDateTimeLocalValue(defaultTime()), required: true });
  singleTabStop(time);
  const preview = el("p", { class: "preview", "aria-live": "polite" });
  const submitLabel = el("span", {}, "Log entry");
  /** Names the day the entry goes on, when it isn't today: logging on the wrong day is easy to miss. */
  const submitDay = el("span", { class: "submit-day", hidden: true });
  const submit = el("button", { type: "submit", class: "primary" }, submitLabel, submitDay);
  /** Next to a log button for another day: logs the entry for today instead, at the same clock time. */
  const submitToday = el("button", { type: "button", class: "primary", hidden: true, onclick: () => void logNow(todayTime()) }, "Log entry");
  const prepButtons = el("span", { class: "actions", hidden: true }, eatRest, discard);
  const status = el("p", { class: "status form-status", role: "status" });
  const offlineNote = el("p", { class: "status error", hidden: true }, "Logging needs a connection.");

  const sourceChips = {
    // Each source is its glyph (DR-55); its name stays for assistive technology and in a tooltip.
    foods: el("button", { type: "button", class: "chip source", title: "Search foods", onclick: () => toggleSource("foods") }, glyph("leaf"), el("span", { class: "chip-label visually-hidden" }, "Foods")),
    preps: el("button", { type: "button", class: "chip source", title: "Search meal preps", onclick: () => toggleSource("preps") }, glyph("pot"), el("span", { class: "chip-label visually-hidden" }, "Meal prep")),
    meals: el("button", { type: "button", class: "chip source", title: "Search saved meals", onclick: () => toggleSource("meals") }, glyph("bookmark"), el("span", { class: "chip-label visually-hidden" }, "Saved meals")),
  };
  const sourceBar = el("div", { class: "sources", role: "group", "aria-label": "Search in", hidden: true }, el("span", { class: "visually-hidden" }, "Search in"), sourceChips.foods, sourceChips.preps, sourceChips.meals);
  const onHandList = el("ul", {});
  const onHandPreps = el("div", { class: "on-hand-group" }, el("p", { class: "on-hand-head visually-hidden" }, "Meal prep on hand"), onHandList);
  const mealsOnHandList = el("ul", {});
  const onHandMeals = el("div", { class: "on-hand-group" }, el("p", { class: "on-hand-head visually-hidden" }, "Saved meals"), mealsOnHandList);
  const onHand = el("div", { class: "on-hand", hidden: true }, onHandPreps, onHandMeals);

  /** Everything after the search, shown once something is chosen. */
  const entryFields = el(
    "div",
    { class: "entry-fields", hidden: true },
    customFields,
    foodFields,
    prepFields,
    mealFields,
    noteFields,
    el("div", { class: "row when-row" }, mealPicker, field("Time", time)),
    preview,
    el("div", { class: "actions" }, submit, submitToday, prepButtons),
  );

  /** Changes when the search would find other preps, or show other amounts left. */
  const prepsKey = () => (searchesPreps() ? prepState.preps.map((p) => `${p.id}:${leftOf(p.portions)}:${p.name}`).join("|") : "");
  /** Changes when the search would find other saved meals, or show other values for them. */
  const mealsKey = () => (searchesMeals() ? mealState.meals.map((m) => `${m.id}:${m.updatedAt}:${m.name}`).join("|") : "");
  const prepBusy = () => (prep ? prepState.busy.has(prep.id) : false);

  const syncSubmit = () => {
    submit.disabled = submitToday.disabled = saving || offline || prepBusy();
    submit.classList.toggle("saving", saving);
    eatRest.disabled = discard.disabled = saving || offline || prepBusy();
    offlineNote.hidden = !offline;
  };

  const currentFood = (): FoodItem | undefined => {
    if (!custom) return chosen;
    const basis = cBasis.value as BaseUnit;
    const energy = Number(cEnergy.value) || 0;
    return {
      ref: { source: "manual", id: "custom" },
      name: cName.value.trim() || "Custom food",
      basis,
      per100: {
        energyKcal: cEnergyUnit.value === "kj" ? kjToKcal(energy) : energy,
        nutrients: { protein: Number(cProtein.value) || 0, carbohydrates: Number(cCarbs.value) || 0, fat: Number(cFat.value) || 0 },
      },
      portions: [],
    };
  };

  const refreshUnits = () => {
    const food = currentFood();
    if (food) amount.show(food, defaultAmount);
    else amount.hideUnits();
  };

  /** The share of the prep typed, or why it can't be eaten. */
  const readPortion = (p: Prep): { fraction: number } | { problem: string } => {
    const left = leftOf(p.portions);
    const fraction = parseFraction(portion.value);
    if (fraction === undefined) return { problem: "Enter a share of the batch, such as 1/6, 25% or 0.25." };
    if (fraction > left + FRACTION_EPSILON) return { problem: `Only ${percent(left)} is left.` };
    return { fraction };
  };

  /** Why the entry cannot be logged as entered, if anything. */
  const validationError = (): string | undefined => {
    const read = amount.read();
    if (read.state === "problem") return read.message;
    if (custom) {
      const values = [cEnergy, cProtein, cCarbs, cFat].map((i) => Number(i.value));
      if (values.some((v) => !Number.isFinite(v) || v < 0)) return "Custom food values must be numbers of 0 or more.";
    }
    return undefined;
  };

  const refreshPrepPreview = (p: Prep) => {
    const left = leftOf(p.portions);
    batchMeter.value = left;
    batchMeter.setAttribute("aria-label", `${percent(left)} of ${p.name} left`);
    batchAge.textContent = madeAgo(p.createdAt, Date.now());
    const read = portion.value.trim() ? readPortion(p) : undefined;
    if (read && "fraction" in read) {
      batchLeft.textContent = `${percent(left)} left, then ${percent(left - read.fraction)}`;
      preview.textContent = `≈ ${summary(portionProfile(p.ingredients, read.fraction))}`;
    } else {
      batchLeft.textContent = `${percent(left)} left`;
      preview.textContent = read ? read.problem : `The rest ≈ ${summary(portionProfile(p.ingredients, left))}`;
    }
    preview.classList.toggle("error", Boolean(read && "problem" in read));
  };

  const refreshMealPreview = () => {
    const read = ingredients.read();
    const changes = ingredients.changes();
    adjusted.hidden = changes === 0;
    if (meal) adjustedText.textContent = `${changes} ${changes === 1 ? "change" : "changes"} from the saved meal (${fmtEnergy(batchProfile(meal.ingredients).energyKcal)} ${energyLabel()}).`;
    preview.textContent = read.problem ?? (read.ingredients.length ? `≈ ${summary(batchProfile(read.ingredients))}` : "Add an ingredient, or reset to the saved meal.");
    preview.classList.toggle("error", Boolean(read.problem) || read.ingredients.length === 0);
  };

  const refreshNotePreview = () => {
    const read = noteEntries.read();
    preview.textContent = read.problem ?? (read.ingredients.length ? `≈ ${summary(batchProfile(read.ingredients))}` : "No entries yet.");
    preview.classList.toggle("error", Boolean(read.problem));
  };

  const refreshPreview = () => {
    if (prep) return refreshPrepPreview(prep);
    if (meal) return refreshMealPreview();
    if (note) return refreshNotePreview();
    const food = currentFood();
    try {
      if (!food) throw new Error(loading ? `Loading ${loading}…` : "Search for a food, or choose “Custom food”.");
      const invalid = validationError();
      if (invalid) throw new Error(invalid);
      const read = amount.read();
      preview.textContent = read.state === "ok" ? `≈ ${summary(nutrientsForAmount(food, read.quantity, read.unit))}` : "…";
      preview.classList.remove("error");
    } catch (e) {
      preview.textContent = errorMessage(e);
      preview.classList.add("error");
    }
  };

  // The time follows the clock (on the viewed day) until the user picks one, so a page left open logs at "now".
  let timeTouched = false;
  const chosenTime = () => (timeTouched ? new Date(time.value) : defaultTime());
  /** The chosen time's clock time, today. */
  const todayTime = () => {
    const when = chosenTime();
    return Number.isNaN(when.getTime()) ? when : onCivilDate(civilDate(new Date()), when);
  };

  /**
   * Marks the log button when the entry would go on another day than today (the viewed day, or a time typed for
   * another) and names that day briefly, beside a button for today: "Log for 9 Nov 2026" and "Log for today".
   */
  const syncDay = () => {
    const when = chosenTime();
    const today = civilDate(new Date());
    const day = Number.isNaN(when.getTime()) ? today : civilDate(when);
    const other = day !== today;
    // "entry" says nothing once the button names a day; a portion or a meal still says what is logged.
    const entries = noteEntries.size;
    const label = prep ? "Log portion" : meal ? "Log meal" : note ? (entries === 0 ? "Log entries" : `Log ${entries === 1 ? "1 entry" : `${entries} entries`}`) : other ? "Log" : "Log entry";
    submit.classList.toggle("other-day", other);
    submitLabel.textContent = label;
    submitDay.hidden = !other;
    submitDay.textContent = other ? ` for ${day === addCivilDays(today, -1) ? "yesterday" : formatShortDate(day)}` : "";
    submitToday.hidden = !other;
    submitToday.textContent = `${label} for today`;
  };
  time.addEventListener("input", () => {
    timeTouched = true;
    syncDay();
  });

  /** The time follows the clock again, on the viewed day. */
  const resetTime = () => {
    timeTouched = false;
    time.value = toDateTimeLocalValue(defaultTime());
    syncDay();
  };

  /** Shows the fields for what is chosen, or only the search and the preps on hand when nothing is. */
  const syncFields = () => {
    const hasChoice = Boolean(prep || meal || note || chosen || custom || loading);
    entryFields.hidden = !hasChoice;
    customFields.hidden = !custom;
    // Disabled controls are skipped by form validation, so stale custom values can't block other foods.
    customFields.disabled = !custom;
    foodFields.hidden = Boolean(prep || meal || note);
    prepFields.hidden = prepButtons.hidden = !prep;
    mealFields.hidden = !meal;
    // The note takes the search's place: its entries have their own search.
    noteFields.hidden = notePin.hidden = !note;
    foodField.hidden = Boolean(note);
    renderNote();
    syncDay();
    renderOnHand(hasChoice);
    syncSubmit();
  };

  /** The note pinned at the top, and the day's other notes on one line under it, for context such as a note made twice. */
  function renderNote() {
    if (!note) {
      replaceChildren(notePin);
      alsoNoted.hidden = true;
      return;
    }
    const n = note;
    const photo = noteState.photos.get(n.id);
    replaceChildren(
      notePin,
      noteThumb(n, photo, "note-photo"),
      el("div", { class: "note-body" }, el("p", { class: "note-text" }, noteLabel(n)), el("p", { class: "note-meta" }, `Quick note, ${clockTime(n.time)}`)),
      el("button", { type: "button", class: "icon", "aria-label": "Close the note", title: "Close", onclick: () => clearLogged() }, glyph("cross")),
    );
    const others = noteState.notes.filter((o) => o.id !== n.id && noteDay(o) === noteDay(n));
    alsoNoted.hidden = others.length === 0;
    replaceChildren(
      alsoNoted,
      el("span", { class: "also-head" }, "Also noted"),
      ...others.map((o) => el("span", { class: "also-item", title: noteLabel(o) }, el("span", { class: "also-time" }, clockTime(o.time)), " ", noteLabel(o))),
    );
  }

  const renderOnHand = (hasChoice = Boolean(prep || meal || note || chosen || custom || loading)) => {
    const empty = !hasChoice && !combobox.input.value.trim();
    const shown = searchesPreps() && empty ? prepState.preps : [];
    const meals = searchesMeals() && empty ? [...mealState.meals].sort(byName).slice(0, MAX_MEALS_ON_HAND) : [];
    onHand.hidden = shown.length === 0 && meals.length === 0;
    onHandPreps.hidden = shown.length === 0;
    onHandMeals.hidden = meals.length === 0;
    replaceChildren(
      mealsOnHandList,
      meals.map((m) =>
        el(
          "li",
          {},
          el(
            "button",
            { type: "button", class: "on-hand-item", onclick: () => chooseMeal(m) },
            glyph("bookmark"),
            el("span", { class: "on-hand-name" }, m.name),
            el("span", { class: "on-hand-detail" }, `${fmtEnergy(batchProfile(m.ingredients).energyKcal)} ${energyLabel()}`),
          ),
        ),
      ),
    );
    const now = Date.now();
    replaceChildren(
      onHandList,
      shown.map((p) =>
        el(
          "li",
          {},
          el(
            "button",
            { type: "button", class: "on-hand-item", onclick: () => choosePrep(p) },
            // How much of the batch is left, as a level (DR-55); the detail says it in words.
            el("span", { class: "level", "aria-hidden": "true", style: `--level: ${(leftOf(p.portions) * 100).toFixed(0)}%` }),
            el("span", { class: "on-hand-name" }, p.name),
            el("span", { class: "on-hand-detail" }, `${percent(leftOf(p.portions))} left · ${madeAgo(p.createdAt, now)}`),
          ),
        ),
      ),
    );
  };

  /** A new choice makes an earlier load error or "Logged" message stale. */
  const clearStatus = () => say("", false);

  function say(text: string, error: boolean, undo?: () => Promise<PrepOutcome>) {
    replaceChildren(status, text, undo && " ", undo && el("button", { type: "button", class: "link", onclick: () => void runUndo(undo) }, "Undo"));
    status.classList.toggle("error", error);
  }

  async function runUndo(undo: () => Promise<PrepOutcome>) {
    say("Bringing it back…", false);
    try {
      const outcome = await undo();
      say(outcome.text, outcome.error);
    } catch (e) {
      say(errorMessage(e), true);
    }
  }

  const refreshAll = () => {
    syncFields();
    refreshUnits();
    refreshPreview();
  };

  /** Forgets the note being logged. Its time and meal were the note's, so the form's go back to the clock and none. */
  const forgetNote = () => {
    if (!note) return;
    note = undefined;
    noteEntries.set([]);
    noteAdder.reset();
    timeTouched = false;
    time.value = toDateTimeLocalValue(defaultTime());
    for (const radio of mealRadios) radio.checked = false;
    showMeal();
  };

  /** Forgets the choice, leaving the search empty. */
  const clearChoice = () => {
    choice++;
    chosen = undefined;
    loading = undefined;
    custom = false;
    prep = undefined;
    meal = undefined;
    forgetNote();
    portion.value = "";
    combobox.reset();
    refreshAll();
  };

  /** Empties the custom food's fields, so the next custom food starts blank. Its energy unit stays, like the meal. */
  const clearCustom = () => {
    cName.value = "";
    cBasis.selectedIndex = 0;
    for (const input of [cEnergy, cProtein, cCarbs, cFat]) input.value = "0";
  };

  /** After an entry is logged: the form starts again from the search. The meal picked and the status stay (DR-17). */
  const clearLogged = () => {
    clearCustom();
    amount.clear();
    clearChoice();
  };

  function choosePrep(p: Prep) {
    clearStatus();
    choice++;
    chosen = undefined;
    loading = undefined;
    custom = false;
    meal = undefined;
    forgetNote();
    prep = p;
    portion.value = "";
    combobox.showChoice(p.name);
    refreshAll();
    portion.focus();
  }

  function chooseMeal(m: SavedMeal) {
    clearStatus();
    choice++;
    chosen = undefined;
    loading = undefined;
    custom = false;
    prep = undefined;
    forgetNote();
    portion.value = "";
    meal = m;
    combobox.showChoice(m.name);
    resetMeal();
    refreshAll();
    ingredients.element.querySelector("input")?.focus();
  }

  function chooseNote(n: QuickNote) {
    clearStatus();
    choice++;
    chosen = undefined;
    loading = undefined;
    custom = false;
    prep = undefined;
    meal = undefined;
    portion.value = "";
    forgetNote();
    combobox.reset();
    note = n;
    // The entries go on the note's day and time, and under its meal, unless the user changes them.
    timeTouched = true;
    time.value = toDateTimeLocalValue(new Date(n.time));
    for (const radio of mealRadios) radio.checked = radio.value === n.mealType;
    showMeal();
    refreshAll();
    noteAdder.unfold();
    noteAdder.input.focus();
  }

  /** Keeps what was typed in the search as a quick note, and empties the search for the next food. */
  async function saveNote(text: string) {
    if (!noteActions) return;
    combobox.reset();
    renderOnHand();
    say("Saving the note…", false);
    try {
      const outcome = await noteActions.save(text, (mealValue() || undefined) as MealType | undefined, chosenTime());
      say(outcome.text, outcome.error, outcome.undo);
      // Not kept: the text goes back in the search, so that nothing typed is lost.
      if (outcome.error && !combobox.input.value) {
        combobox.input.value = text;
        combobox.input.dispatchEvent(new Event("input"));
      }
    } catch (e) {
      say(errorMessage(e), true);
    }
  }

  const mealRows = (query: string): ComboExtra[] => {
    if (!searchesMeals()) return [];
    const q = query.trim().toLowerCase();
    return mealState.meals
      .filter((m) => m.name.toLowerCase().includes(q))
      .slice(0, MAX_MEAL_HITS)
      .map((m) => {
        const count = m.ingredients.length;
        return {
          name: m.name,
          detail: `${fmtEnergy(batchProfile(m.ingredients).energyKcal)} ${energyLabel()}`,
          tag: "Saved meal",
          sub: `${count} ${count === 1 ? "ingredient" : "ingredients"}`,
          choose: () => chooseMeal(m),
        };
      });
  };

  const prepRows = (query: string): ComboExtra[] => {
    if (!searchesPreps()) return [];
    const q = query.trim().toLowerCase();
    const now = Date.now();
    return prepState.preps
      .filter((p) => p.name.toLowerCase().includes(q))
      .slice(0, MAX_PREP_HITS)
      .map((p) => ({ name: p.name, detail: `${percent(leftOf(p.portions))} left`, tag: "Meal prep", sub: madeAgo(p.createdAt, now), choose: () => choosePrep(p) }));
  };

  const combobox = createFoodCombobox(catalog, {
    id: "food",
    extras: (query) => [...mealRows(query), ...prepRows(query)],
    searchFoods: searchesFoods,
    speller: amountAi,
    ...(noteActions ? { onNote: (text: string) => void saveNote(text), offersNote: () => noteState.available && !offline } : {}),
    onChoose: (hit) => {
      clearStatus();
      const mine = ++choice;
      chosen = undefined;
      custom = false;
      prep = undefined;
      meal = undefined;
      loading = hit.summary.name;
      amount.clear();
      refreshAll();
      amount.input.focus();
      catalog.get(hit.summary.ref).then(
        (food) => {
          if (mine !== choice) return; // the user moved on
          loading = undefined;
          chosen = food;
          if (!food) say("That food is no longer in the catalogue. Search again.", false);
          refreshAll();
        },
        (e: unknown) => {
          if (mine !== choice) return;
          loading = undefined;
          log.error("Loading the chosen food failed", describeError(e));
          say(`Could not load ${hit.summary.name}: ${errorMessage(e)}`, true);
          refreshAll();
        },
      );
    },
    onCustom: (query) => {
      clearStatus();
      choice++;
      chosen = undefined;
      loading = undefined;
      prep = undefined;
      meal = undefined;
      custom = true;
      if (query && !cName.value.trim()) cName.value = query;
      amount.clear();
      refreshAll();
      cName.focus();
    },
    onEdit: () => {
      clearStatus();
      choice++;
      chosen = undefined;
      loading = undefined;
      custom = false;
      prep = undefined;
      meal = undefined;
      refreshAll();
    },
  });
  // The sources sit in the search field, at its end (DR-55); the field's name is for assistive technology, the
  // placeholder says what to type.
  const foodField = el("div", { class: "field food-field" }, el("span", { class: "visually-hidden" }, el("label", { for: "food" }, "Food")), combobox.element, sourceBar);
  combobox.input.addEventListener("input", () => renderOnHand());
  customFields.addEventListener("input", () => {
    refreshUnits();
    refreshPreview();
  });

  const syncSources = () => {
    const offered = { foods: true, preps: prepState.available, meals: mealState.available };
    sourceBar.hidden = !offered.preps && !offered.meals;
    const on = (key: keyof Sources) => offered[key] && (key === "foods" ? searchesFoods() : key === "preps" ? searchesPreps() : searchesMeals());
    for (const key of ["foods", "preps", "meals"] as const) {
      const chip = sourceChips[key];
      chip.hidden = !offered[key];
      chip.setAttribute("aria-pressed", String(on(key)));
      // One source always stays on, or there would be nothing to search.
      chip.disabled = on(key) && (["foods", "preps", "meals"] as const).filter(on).length === 1;
    }
    const names = [searchesFoods() && "foods", searchesPreps() && "meal preps", searchesMeals() && "saved meals"].filter((n): n is string => Boolean(n));
    combobox.input.placeholder = names.length === 1 && names[0] === "foods" ? "Search foods, e.g. weet bix" : `Search ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}`;
  };

  function toggleSource(key: keyof Sources) {
    sources[key] = !sources[key];
    saveSources(sources);
    syncSources();
    renderOnHand();
    combobox.refresh();
  }

  async function eatPrep(rest: boolean, when = chosenTime()) {
    const p = prep;
    if (!p || !prepActions || saving || offline || prepBusy()) return;
    if (Number.isNaN(when.getTime())) return say("Enter a valid time.", true);
    let fraction: number | null = null;
    if (!rest) {
      const read = readPortion(p);
      if ("problem" in read) {
        say(read.problem, true);
        portion.focus();
        return;
      }
      fraction = read.fraction;
    }
    saving = true;
    syncSubmit();
    say("Saving to Google Health…", false);
    try {
      const outcome = await prepActions.eat(p, fraction, (mealValue() || undefined) as MealType | undefined, when);
      say(outcome.text, outcome.error);
      if (outcome.eaten) {
        // After an error the prep stays chosen, so the message keeps its context; the portion goes, so it isn't eaten twice.
        if (outcome.error) portion.value = "";
        else if (prep?.id === p.id) clearLogged();
        resetTime();
      }
    } catch (e) {
      say(errorMessage(e), true);
    } finally {
      saving = false;
      syncSubmit();
      refreshPreview();
    }
  }

  async function discardPrep() {
    const p = prep;
    if (!p || !prepActions || saving || offline || prepBusy()) return;
    saving = true;
    syncSubmit();
    try {
      const outcome = await prepActions.discard(p);
      if (!outcome.error) clearChoice();
      say(outcome.text, outcome.error, outcome.undo);
    } catch (e) {
      say(errorMessage(e), true);
    } finally {
      saving = false;
      syncSubmit();
    }
  }

  async function submitNote(when: Date) {
    const n = note;
    if (!n || !noteActions || saving || offline) return;
    const read = noteEntries.read();
    const invalid = read.problem ?? (read.ingredients.length === 0 ? "Add an entry first." : Number.isNaN(when.getTime()) ? "Enter a valid time." : undefined);
    if (invalid) return say(invalid, true);
    saving = true;
    syncSubmit();
    say("Saving to Google Health…", false);
    const count = read.ingredients.length;
    try {
      await noteActions.log(n, read.ingredients, (mealValue() || undefined) as MealType | undefined, when);
      say(`Logged ${count === 1 ? "1 entry" : `${count} entries`} from the note.`, false);
      if (note?.id === n.id) clearLogged();
    } catch (e) {
      // What is in the diary comes off the list, so that trying again doesn't log it twice.
      if (e instanceof NoteLogError && e.logged > 0 && note?.id === n.id) {
        noteEntries.set(read.ingredients.slice(e.logged));
        if (e.logged >= count) clearLogged();
        refreshAll();
      }
      say(errorMessage(e), true);
    } finally {
      saving = false;
      syncSubmit();
    }
  }

  async function submitMeal(when: Date) {
    const m = meal;
    if (!m || !logMeal || saving || offline) return;
    const read = ingredients.read();
    const invalid = read.problem ?? (read.ingredients.length === 0 ? "Add an ingredient, or reset to the saved meal." : Number.isNaN(when.getTime()) ? "Enter a valid time." : undefined);
    if (invalid) return say(invalid, true);
    saving = true;
    syncSubmit();
    say("Saving to Google Health…", false);
    try {
      await logMeal(m, read.ingredients, (mealValue() || undefined) as MealType | undefined, when);
      say(`Logged ${m.name}.`, false);
      if (meal?.id === m.id) clearLogged();
      resetTime();
    } catch (e) {
      say(errorMessage(e), true);
    } finally {
      saving = false;
      syncSubmit();
    }
  }

  const form = el(
    "form",
    // Every field is checked below: the browser's own check would stop Enter before the form can say why.
    { class: "log-form", novalidate: true },
    foodField,
    notePin,
    alsoNoted,
    onHand,
    entryFields,
    offlineNote,
    status,
  );

  // A page left open past midnight: today, and so the day named, has moved since the button was last marked.
  form.addEventListener("focusin", syncDay);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void logNow(chosenTime());
  });

  /** Logs what is chosen at `when`. */
  async function logNow(when: Date) {
    if (prep) return eatPrep(false, when);
    if (meal) return submitMeal(when);
    if (note) return submitNote(when);
    // Enter leaves the focus in the field, so the typed unit has not moved yet.
    amount.settle();
    const food = currentFood();
    const invalid = validationError() ?? (Number.isNaN(when.getTime()) ? "Enter a valid time." : undefined);
    const read = amount.read();
    if (food && !invalid && read.state === "typing") {
      // A model is reading the amount. Its answer only fills the fields, so logging it takes another Enter.
      clearStatus();
      return;
    }
    if (!food || invalid || read.state !== "ok") {
      say(invalid ?? (loading ? `Still loading ${loading}…` : "Search for a food first."), true);
      if (read.state === "problem" && read.inUnit) amount.unitSelect.focus();
      return;
    }
    saving = true;
    syncSubmit();
    say("Saving to Google Health…", false);
    const mine = choice;
    try {
      await onSubmit({ food, quantity: read.quantity, unit: read.unit, ...(mealValue() ? { mealType: mealValue() as MealType } : {}), time: when });
      say(`Logged ${food.name}.`, false);
      // Unless the user already moved on to another food while this one was saving.
      if (mine === choice) clearLogged();
      else amount.forgetTyping();
      resetTime();
    } catch (e) {
      say(errorMessage(e), true);
    } finally {
      saving = false;
      syncSubmit();
    }
  }

  syncSources();
  refreshAll();
  return {
    element: form,
    setOffline: (value) => {
      offline = value;
      syncSubmit();
    },
    refreshPreview: () => {
      ingredients.refresh();
      refreshPreview();
    },
    refreshTime: () => {
      if (!timeTouched) time.value = toDateTimeLocalValue(defaultTime());
      syncDay();
    },
    setPreps: (next) => {
      const before = prepsKey();
      prepState = next;
      if (prep) {
        const current = next.preps.find((p) => p.id === prep!.id);
        if (current) prep = current;
        else {
          // Finished or discarded, maybe on another device: there is nothing left to eat.
          const name = prep.name;
          const hadMessage = Boolean(status.textContent);
          clearChoice();
          if (!hadMessage) say(`Nothing is left of ${name}.`, false);
        }
      }
      syncSources();
      syncSubmit();
      // Called on every redraw of the app, so it leaves the food fields alone, and redraws only when the preps changed.
      if (prepsKey() !== before) {
        renderOnHand();
        combobox.refresh();
        if (prep) refreshPreview();
      }
    },
    choosePrep,
    setMeals: (next) => {
      const before = mealsKey();
      mealState = next;
      if (meal) {
        const current = next.available ? next.meals.find((m) => m.id === meal!.id) : undefined;
        if (!current) {
          // Deleted, maybe on another device.
          const name = meal.name;
          const hadMessage = Boolean(status.textContent);
          clearChoice();
          if (!hadMessage) say(`${name} is no longer a saved meal.`, false);
        } else if (current.updatedAt !== meal.updatedAt) {
          // Edited elsewhere: start from the new version, unless this entry has changes of its own.
          meal = current;
          if (ingredients.changes() === 0) resetMeal();
          else refreshPreview();
        }
      }
      syncSources();
      if (mealsKey() !== before) {
        renderOnHand();
        combobox.refresh();
      }
    },
    chooseMeal,
    setNotes: (next) => {
      const offered = noteState.available;
      noteState = next;
      // Logged, or dismissed elsewhere: unless this form is logging it right now, there is nothing left to log.
      if (note && !saving && next.available && !next.notes.some((n) => n.id === note!.id)) {
        const hadMessage = Boolean(status.textContent);
        clearChoice();
        if (!hadMessage) say("That note is no longer waiting.", false);
      }
      renderNote();
      // Called on every redraw of the app: the search is redrawn only when the quick note row comes or goes.
      if (next.available !== offered) combobox.refresh();
    },
    chooseNote,
  };
}

/** A saved meal as one of a note's entries: one row, under the meal's name, measured in servings. */
function mealEntry(meal: SavedMeal, servings: number): PrepIngredient {
  return { ref: { source: "meal", id: meal.id }, label: meal.name, quantity: servings, unit: "serving", profile: batchProfile(expandMeal(meal, servings)) };
}

function numberInput(id: string, min: string, step: string): HTMLInputElement {
  return el("input", { id, type: "number", min, step, value: "0", inputmode: "decimal" });
}
