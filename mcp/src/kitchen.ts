/**
 * Meal prep and saved meals as Claude reaches them: the app's own API client (src/prep/api-client.ts), signed in with
 * the grant's Google ID token, and the same steps the app takes (main.ts). A saved meal is logged as one entry under its
 * name (DR-29). A share of a prep is reserved first, then logged, then confirmed, so two devices can't eat more than the
 * batch between them (DR-24); deleting a share gives its portion back.
 */

import { foodLabel, nutrientsForAmount, type FoodItem } from "../../src/core/food";
import { byName, expandMeal, type SavedMeal } from "../../src/core/meal";
import {
  batchProfile,
  checkIngredients,
  formatFraction,
  leftOf,
  MAX_INGREDIENTS,
  MAX_NAME,
  parseFraction,
  portionName,
  portionOfEntry,
  portionProfile,
  PORTION_SUFFIX,
  randomId,
  type Prep,
  type PrepIngredient,
} from "../../src/core/prep";
import { PrepApiError, PrepApiMissingError, type PrepApi } from "../../src/prep/api-client";
import { HealthApiError } from "../../src/health/client";
import type { DiaryEntry } from "../../src/health/mapping";
import { Diary, DiaryRefusal, mealOf, readClaudeAmount } from "./diary";

/** The most servings of a saved meal one entry takes. */
export const MAX_SERVINGS = 20;

/** What an ingredient of a new meal or prep is, as Claude gives it. */
export interface IngredientAsked {
  readonly food: FoodItem;
  readonly amount: string;
}

/** The API's answer as Claude should hear it. */
function refusal(e: unknown, what: string): never {
  if (e instanceof PrepApiMissingError) throw new DiaryRefusal("The meal prep service isn't available.");
  if (e instanceof PrepApiError) {
    if (e.status === 401) throw new DiaryRefusal("The meal prep service didn't accept the sign-in. Try again in an hour, or disconnect and connect the food diary again in Claude's settings.");
    if (e.connectionFailed) throw new DiaryRefusal(`The meal prep service didn't answer while ${what}. It may still have happened: read again before trying again.`);
    throw new DiaryRefusal(`The meal prep service refused ${what}: ${e.message}`);
  }
  throw e;
}

/** The ingredient as one line: `Rolled oats (Uncle Tobys), 40 g`. */
export function ingredientText(i: PrepIngredient): string {
  const unit = i.unit.startsWith("portion:") ? ` × ${i.unit.slice("portion:".length)}` : ` ${i.unit}`;
  return `${i.label}, ${Math.round(i.quantity * 100) / 100}${unit}`;
}

/** What is left of a batch, e.g. `1/2 (50%)`, or `30%`. */
export function leftText(left: number): string {
  if (left <= 0) return "none";
  const text = formatFraction(left);
  return text === "all" || text.endsWith("%") ? text : `${text} (${Math.round(left * 100)}%)`;
}

export class Kitchen {
  constructor(
    private readonly api: PrepApi,
    private readonly diary: Diary,
  ) {}

  async meals(): Promise<SavedMeal[]> {
    let meals: SavedMeal[] | undefined;
    try {
      meals = await this.api.listMeals();
    } catch (e) {
      refusal(e, "reading the saved meals");
    }
    if (!meals) throw new DiaryRefusal("The meal prep service has no saved meals yet.");
    return [...meals].sort(byName);
  }

  async meal(id: string): Promise<SavedMeal> {
    const found = (await this.meals()).find((m) => m.id === id);
    if (!found) throw new DiaryRefusal(`There is no saved meal ${id}. Use get_saved_meals to see them.`);
    return found;
  }

  /** Every prep the API still keeps: the ones in use, and those finished or discarded in the last 30 days. */
  async preps(): Promise<Prep[]> {
    try {
      return await this.api.list();
    } catch (e) {
      return refusal(e, "reading the meal preps");
    }
  }

  async prep(id: string): Promise<Prep> {
    const found = (await this.preps()).find((p) => p.id === id);
    if (!found) throw new DiaryRefusal(`There is no meal prep ${id}. Use get_meal_preps to see them.`);
    return found;
  }

  /** Logs `servings` of a saved meal as one entry under its name, as the app does. */
  async logMeal(meal: SavedMeal, servings: number, opts: { day: string; time?: string; meal?: string }): Promise<DiaryEntry> {
    if (!(servings > 0) || servings > MAX_SERVINGS) throw new DiaryRefusal(`servings is more than 0 and at most ${MAX_SERVINGS}.`);
    const time = this.diary.logTime(opts.day, opts.time);
    // One serving is the meal as saved, under its own name. More or less says how many, since the entry has no amount.
    const name = servings === 1 ? meal.name : `${meal.name} (×${Math.round(servings * 100) / 100})`;
    const profile = batchProfile(expandMeal(meal, servings));
    return this.diary.logNamed(name, profile, this.diary.newId({ source: "meal", id: meal.id }), { time, ...(opts.meal ? { meal: opts.meal } : {}) });
  }

  /**
   * Eats a share of a prep: reserves it, logs it, then confirms it (main.ts eatPortion). `share` is `1/6`, `25%`, `0.25`,
   * or `rest` for what is left. If Google refuses the entry, the share is given back.
   */
  async eat(prep: Prep, share: string, opts: { day: string; time?: string; meal?: string }): Promise<{ entry: DiaryEntry; left: number; confirmed: boolean }> {
    if (prep.discardedAt !== null) throw new DiaryRefusal(`${prep.name} was discarded. Bring it back in the diary app first.`);
    const left = leftOf(prep.portions);
    if (left === 0) throw new DiaryRefusal(`${prep.name} is finished: none is left.`);
    const rest = /^(rest|the rest|all|remaining)$/i.test(share.trim());
    const fraction = rest ? null : parseFraction(share);
    if (fraction === undefined) throw new DiaryRefusal(`"${share}" is not a share of the batch. Use a fraction of the whole batch, such as 1/6 or 25%, or "rest" for what is left. A weight can't be used: the ingredients don't add up to the cooked weight.`);
    if (fraction !== null && fraction > left + 1e-6) throw new DiaryRefusal(`Only ${leftText(left)} of ${prep.name} is left, less than ${share}.`);
    // The meal and time are checked before anything is reserved.
    mealOf(opts.meal);
    const time = this.diary.logTime(opts.day, opts.time);
    const entryId = this.diary.newId({ source: "prep", id: prep.id });
    const portionId = randomId(16);
    let portion;
    try {
      portion = await this.api.reserve(prep.id, { id: portionId, fraction, entryId, eatenAt: time.getTime() });
    } catch (e) {
      if (e instanceof PrepApiError && e.status === 409) throw new DiaryRefusal(e.left ? `Only ${leftText(e.left)} of ${prep.name} is left.` : `None of ${prep.name} is left.`);
      if (e instanceof PrepApiError && e.connectionFailed) throw new DiaryRefusal("The meal prep service didn't answer, so the share may have been taken. Nothing was logged. Read get_meal_preps before trying again.");
      return refusal(e, "taking the share");
    }
    let entry: DiaryEntry;
    try {
      entry = await this.diary.logNamed(portionName(prep.name, portion.fraction), portionProfile(prep.ingredients, portion.fraction), entryId, { time, ...(opts.meal ? { meal: opts.meal } : {}) });
    } catch (e) {
      // Only a clear refusal gives the share back: without an answer, the entry may exist.
      if (!(e instanceof HealthApiError && e.connectionFailed)) await this.api.remove(portionId).catch(() => undefined);
      throw e;
    }
    let confirmed = true;
    try {
      await this.api.confirm(portionId, entry.id);
    } catch {
      // It counts as eaten either way, and the app confirms it when it next finds the entry.
      confirmed = false;
    }
    return { entry, left: Math.max(0, left - portion.fraction), confirmed };
  }

  /**
   * Gives back the portion of a deleted share. False when no portion was found for it. `listed` holds the IDs of the
   * day's other entries, so that matching by name and time can't pick a portion whose own entry is still there.
   */
  async giveBack(entry: DiaryEntry, listed: ReadonlySet<string>): Promise<boolean> {
    const preps = await this.preps();
    const found = portionOfEntry(preps, { id: entry.id, foodDisplayName: entry.point.nutritionLog?.foodDisplayName, start: entry.start.getTime() }, listed);
    if (!found) return false;
    try {
      await this.api.remove(found.portion.id);
    } catch (e) {
      return refusal(e, "giving the share back");
    }
    return true;
  }

  /**
   * Whether an entry may be a share of a prep: logged as one, or one of this app's entries with no food reference (Google
   * may store an entry under its own ID) named like one. A saved meal never is, as in the app's giveBackDeleted.
   */
  static mayBeShare(entry: DiaryEntry): boolean {
    if (entry.ref?.source === "prep") return true;
    return entry.own && !entry.ref && PORTION_SUFFIX.test(entry.point.nutritionLog?.foodDisplayName ?? "");
  }

  /** Saves a new saved meal or prep from catalogue foods. Returns its ID. */
  async create(kind: "meal" | "prep", name: string, asked: readonly IngredientAsked[]): Promise<{ id: string; ingredients: PrepIngredient[] }> {
    const clean = name.trim();
    if (!clean || clean.length > MAX_NAME) throw new DiaryRefusal(`A name is 1 to ${MAX_NAME} characters.`);
    if (!asked.length || asked.length > MAX_INGREDIENTS) throw new DiaryRefusal(`A ${kind === "meal" ? "saved meal" : "prep"} has 1 to ${MAX_INGREDIENTS} ingredients.`);
    const built = asked.map(({ food, amount }) => ingredientOf(food, amount));
    let ingredients: PrepIngredient[];
    try {
      ingredients = checkIngredients(built, kind);
    } catch (e) {
      throw new DiaryRefusal(e instanceof Error ? e.message : "Those ingredients can't be saved.");
    }
    const existing = kind === "meal" ? await this.meals() : await this.preps();
    const inUse = (m: SavedMeal | Prep) => !("portions" in m) || (m.discardedAt === null && leftOf(m.portions) > 0);
    if (existing.some((m) => m.name.trim().toLowerCase() === clean.toLowerCase() && inUse(m))) {
      throw new DiaryRefusal(`There is already a ${kind === "meal" ? "saved meal" : "prep"} called ${clean}. Choose another name, or change that one in the diary app.`);
    }
    const id = randomId(12);
    try {
      if (kind === "meal") await this.api.saveMeal(id, clean, ingredients);
      else await this.api.save(id, clean, ingredients);
    } catch (e) {
      return refusal(e, `saving ${clean}`);
    }
    return { id, ingredients };
  }
}

/** An ingredient from a catalogue food and an amount in the rules' words, with its nutrients worked out now. */
export function ingredientOf(food: FoodItem, amount: string): PrepIngredient {
  const { quantity, unit } = readClaudeAmount(amount, food, "");
  return { ref: food.ref, label: foodLabel(food), quantity, unit, profile: nutrientsForAmount(food, quantity, unit) };
}
