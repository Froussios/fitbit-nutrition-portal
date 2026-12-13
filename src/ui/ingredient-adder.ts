import { defaultAmount } from "../core/amount-text";
import { foodLabel, nutrientsForAmount, type FoodItem } from "../core/food";
import { expandMeal, type SavedMeal } from "../core/meal";
import { batchProfile, type PrepIngredient } from "../core/prep";
import { toBaseAmount, type Measurable } from "../core/units";
import { describeError, logger } from "../debug/log";
import type { FoodCatalog } from "../food/catalog";
import { createAmountField } from "./amount-field";
import { el, errorMessage } from "./dom";
import { createFoodCombobox, type ComboExtra } from "./food-combobox";
import { field } from "./form-fields";
import { energyLabel, fmtEnergy } from "./format";

const log = logger("ingredients");

/** While typing, at most this many saved meals come before the food search hits. */
const MAX_MEAL_HITS = 2;
/**
 * A saved meal is measured in servings: one is the meal as saved. The serving is modelled as a portion of 1 g, so
 * toBaseAmount gives the number of servings. That is safe only because of `portionsOnly`: without it, a typed `g`
 * would be read as grams and taken as that many servings.
 */
export const SERVINGS: Measurable = { basis: "g", portions: [{ name: "serving", amount: 1, unit: "g" }], portionsOnly: true };

/** The saved meals that match what was typed, as rows above the food search hits. */
export function savedMealRows(meals: readonly SavedMeal[], query: string, choose: (meal: SavedMeal) => void): ComboExtra[] {
  const q = query.trim().toLowerCase();
  return meals
    .filter((m) => m.name.toLowerCase().includes(q))
    .slice(0, MAX_MEAL_HITS)
    .map((m) => ({
      name: m.name,
      detail: `${fmtEnergy(batchProfile(m.ingredients).energyKcal)} ${energyLabel()}`,
      tag: "Saved meal",
      sub: `${m.ingredients.length} ${m.ingredients.length === 1 ? "ingredient" : "ingredients"}`,
      choose: () => choose(m),
    }));
}

export interface IngredientAdderOptions {
  readonly catalog: FoodCatalog;
  /** Prefix for the fields' IDs. */
  readonly id: string;
  /** What the search field says when empty. */
  readonly placeholder: string;
  /** Saved meals to offer in the search. Each is added as its ingredients, not as a link to the meal. */
  readonly meals?: () => readonly SavedMeal[];
  /**
   * Adds the ingredients, or says why they can't be added. `from` is the saved meal they came from, and how many
   * servings of it.
   */
  readonly onAdd: (ingredients: PrepIngredient[], from?: { readonly meal: SavedMeal; readonly servings: number }) => string | undefined;
  /** What the folded fields are opened with: "Add an ingredient" unless this says otherwise. */
  readonly summary?: string;
  /** What is said once something is added: "Added Rice." unless this says otherwise. */
  readonly added?: (ingredients: readonly PrepIngredient[], from?: SavedMeal) => string;
  /**
   * Starts folded behind "Add an ingredient", for where adding is not the usual path, as when logging a saved meal:
   * the fields would otherwise take more room than the ingredients. It stays open while ingredients are added, and
   * reset() folds it again.
   */
  readonly folded?: boolean;
}

export interface IngredientAdder {
  readonly element: HTMLElement;
  /** Starts the search afresh, so that nothing half-chosen is carried over, and folds it if it folds. */
  reset(): void;
  /** Unfolds the fields, for where adding is the next step. */
  unfold(): void;
  readonly input: HTMLInputElement;
}

/**
 * Finds one ingredient in the food catalogue and adds it at the amount given, or a saved meal, which adds all its
 * ingredients scaled to the servings given. Custom foods can't be ingredients yet: they can't be loaded again.
 */
export function createIngredientAdder(opts: IngredientAdderOptions): IngredientAdder {
  let food: FoodItem | undefined;
  let meal: SavedMeal | undefined;
  let loading: string | undefined;
  let choice = 0;

  const amount = createAmountField({ id: `${opts.id}-qty`, unitId: `${opts.id}-unit`, placeholder: "e.g. 100 g", onChange: () => refresh() });
  const addButton = el("button", { type: "button" }, "Add");
  const status = el("p", { class: "status", role: "status" });

  const say = (text: string, error = false) => {
    status.textContent = text;
    status.classList.toggle("error", error);
  };

  const refresh = () => {
    addButton.disabled = !(food || meal) || amount.read().state !== "ok";
    if (loading) say(`Loading ${loading}…`);
  };

  const forget = () => {
    choice++;
    food = undefined;
    meal = undefined;
    loading = undefined;
  };

  const mealRows = (query: string): ComboExtra[] =>
    savedMealRows(opts.meals?.() ?? [], query, (m) => {
      forget();
      meal = m;
      say("");
      combobox.showChoice(m.name);
      amount.clear();
      amount.show(SERVINGS, defaultAmount);
      refresh();
      amount.input.focus();
    });

  const combobox = createFoodCombobox(opts.catalog, {
    id: `${opts.id}-food`,
    ...(opts.meals ? { extras: mealRows } : {}),
    onChoose: (hit) => {
      forget();
      const mine = choice;
      loading = hit.summary.name;
      amount.clear();
      refresh();
      amount.input.focus();
      opts.catalog.get(hit.summary.ref).then(
        (loaded) => {
          if (mine !== choice) return;
          loading = undefined;
          food = loaded;
          if (loaded) {
            say("");
            amount.show(loaded, defaultAmount);
          } else say("That food is no longer in the catalogue. Search again.", true);
          refresh();
        },
        (e: unknown) => {
          if (mine !== choice) return;
          loading = undefined;
          log.error("Loading an ingredient failed", describeError(e));
          say(`Could not load ${hit.summary.name}: ${errorMessage(e)}`, true);
          refresh();
        },
      );
    },
    onCustom: () => {
      forget();
      say("Custom foods can't be ingredients yet. Search for the food instead.", true);
      refresh();
    },
    onEdit: () => {
      forget();
      say("");
      amount.hideUnits();
      refresh();
    },
  });
  combobox.input.placeholder = opts.placeholder;

  /** Empties the fields, leaving them open: after an ingredient is added, another may follow. */
  function clear() {
    forget();
    combobox.reset();
    amount.clear();
    amount.hideUnits();
    refresh();
  }

  // Inside the log form, Enter would otherwise log the meal. In the search it only chooses from the list.
  combobox.input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") ev.preventDefault();
  });
  // Enter in the amount adds the ingredient.
  amount.input.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    addButton.click();
  });

  addButton.addEventListener("click", () => {
    amount.settle();
    const read = amount.read();
    if (read.state !== "ok" || !(food || meal)) return;
    let ingredients: PrepIngredient[];
    let added: string;
    let servings = 1;
    if (meal) {
      servings = toBaseAmount(SERVINGS, read.quantity, read.unit);
      ingredients = expandMeal(meal, servings);
      added = `Added ${ingredients.length} ${ingredients.length === 1 ? "ingredient" : "ingredients"} from ${meal.name}.`;
    } else {
      const f = food!;
      ingredients = [{ ref: f.ref, label: foodLabel(f), quantity: read.quantity, unit: read.unit, profile: nutrientsForAmount(f, read.quantity, read.unit) }];
      added = `Added ${f.name}.`;
    }
    if (opts.added) added = opts.added(ingredients, meal);
    const problem = opts.onAdd(ingredients, meal && { meal, servings });
    if (problem) return say(problem, true);
    clear();
    say(added);
    combobox.input.focus();
  });

  const label = opts.folded ? (opts.meals ? "Food or saved meal" : "Food") : "Add an ingredient";
  const fields = [
    el("div", { class: "field" }, el("span", {}, el("label", { for: `${opts.id}-food` }, label)), combobox.element),
    el("div", { class: "row" }, field("Amount", amount.input), field("Unit", amount.unitSelect), el("div", { class: "field add-field" }, el("span", { "aria-hidden": "true" }, " "), addButton)),
    amount.note,
    status,
  ];
  let element: HTMLElement;
  let fold = () => {};
  let unfold = () => {};
  if (opts.folded) {
    const details = el("details", { class: "ingredient-adder folded" }, el("summary", {}, opts.summary ?? "Add an ingredient"), ...fields);
    // Opening it is asking to add one, so the search is ready to type into.
    details.addEventListener("toggle", () => {
      if (details.open) combobox.input.focus();
    });
    fold = () => {
      details.open = false;
    };
    unfold = () => {
      details.open = true;
    };
    element = details;
  } else element = el("div", { class: "ingredient-adder" }, ...fields);

  refresh();
  return {
    element,
    reset() {
      clear();
      say("");
      fold();
    },
    unfold: () => unfold(),
    input: combobox.input,
  };
}
