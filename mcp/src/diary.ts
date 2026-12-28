/**
 * The diary as Claude reaches it: the app's own mapping code (src/health/mapping.ts), with the owner's time zone
 * applied, since the Worker runs in UTC. Writes follow the app's rules: an edit is a copy written first, then the
 * original deleted (DR-22), and every entry Claude writes has an `a-` ID (DR-60).
 */

import { readAmount } from "../../src/core/amount-text";
import { canReload, type FoodItem, type FoodRef } from "../../src/core/food";
import type { NutrientProfile } from "../../src/core/nutrients";
import { copiedEntryId, entryStep, newEntryId } from "../../src/core/ids";
import { isCivilDate } from "../../src/core/day-url";
import { selectableUnits, type BaseUnit, type Measurable } from "../../src/core/units";
import type { FoodCatalog } from "../../src/food/catalog";
import { HealthApiError, type HealthClient } from "../../src/health/client";
import {
  AS_LOGGED,
  AS_LOGGED_UNIT,
  asLoggedMeasure,
  basicMeasure,
  buildNutritionLogPoint,
  buildPortionPoint,
  byTime,
  canConvertLogged,
  editedNutritionLogPoint,
  entryTime,
  isLoggedAmount,
  loggedAmount,
  stepAfterEdit,
  toDiaryEntries,
  toDiaryEntry,
  type AmountEdit,
  type DiaryContext,
  type DiaryEntry,
  type EntryEdit,
} from "../../src/health/mapping";
import type { DataPoint, MealType, NutritionLog } from "../../src/health/types";
import type { ServingUnitIds } from "./store";
import { offsetDuration, todayIn, wallClock, zonedInstant } from "./zone";

/** A problem with what Claude asked, told back to it as a tool error. */
export class DiaryRefusal extends Error {
  override name = "DiaryRefusal";
}

export interface DiaryDeps {
  readonly health: HealthClient;
  readonly catalog: FoodCatalog;
  /** The owner's IANA time zone. */
  readonly zone: string;
  /** The app's Google client ID: entries written with it are the app's, and can be changed. */
  readonly ownClientId: string;
  readonly servingUnits: ServingUnitIds;
  readonly now?: () => Date;
}

/** "HH:MM", 24-hour. */
export function parseClock(text: string): { hours: number; minutes: number } | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return undefined;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  return hours < 24 && minutes < 60 ? { hours, minutes } : undefined;
}

/** The units the rules accept for a measure, as Claude should write them. */
export function unitList(measure: Measurable): string {
  const units = [...selectableUnits(measure).map((u) => u.key), ...measure.portions.map((p) => (p.name === AS_LOGGED ? `× ${AS_LOGGED}` : p.name))];
  return units.join(", ");
}

/** Reads an amount Claude wrote, with the app's rules (DR-25). `shownUnit` is what a bare number means; "" asks for a unit. */
export function readClaudeAmount(text: string, measure: Measurable, shownUnit: string): { quantity: number; unit: string } {
  const read = readAmount(text, shownUnit, measure, { settled: true });
  if (read.state === "ok") return { quantity: read.quantity, unit: read.unit };
  const why = read.state === "problem" ? read.message : "The amount is not complete.";
  throw new DiaryRefusal(`The amount "${text}" can't be used: ${why} Units for this food: ${unitList(measure)}.`);
}

/** Why Claude can't change or delete this entry, if it can't. */
export function cannotChange(e: DiaryEntry, what: "change" | "delete"): string | undefined {
  if (!e.own) return `This entry was logged by ${e.sourceLabel ?? "another app"}, and Google only lets the app that logged an entry ${what} it.`;
  // A share is changed from its batch, never as an entry. Deleting one gives its portion back (delete_entry, Kitchen).
  if (e.ref?.source === "prep" && what === "change") return "This entry is a share of a meal prep, so it can't be changed. Delete it, which gives the portion back to the prep, and log the share again.";
  return undefined;
}

export interface Change {
  /** A new amount, in the rules' words ("150 g", "2 slice"); a bare number is in the unit the entry shows. */
  readonly amount?: string;
  /** "breakfast", "lunch", "dinner", "snack", or "none" for no meal. */
  readonly meal?: string;
  /** Move to this day (YYYY-MM-DD), at the same clock time unless `time` says. */
  readonly day?: string;
  /** "HH:MM" in the owner's zone. */
  readonly time?: string;
}

const MEALS: Readonly<Record<string, MealType | undefined>> = { breakfast: "BREAKFAST", lunch: "LUNCH", dinner: "DINNER", snack: "SNACK", none: undefined };

export function mealOf(meal: string | undefined): MealType | undefined {
  if (meal === undefined || meal === "") return undefined;
  const key = meal.trim().toLowerCase();
  if (!(key in MEALS)) throw new DiaryRefusal(`"${meal}" is not a meal. Use breakfast, lunch, dinner, snack or none.`);
  return MEALS[key];
}

export class Diary {
  private readonly unitNames = new Map<string, string>();

  constructor(private readonly deps: DiaryDeps) {
    // Names for the servings of entries written here: Google fills them in only when it lists them.
    if (deps.servingUnits.g) this.unitNames.set(deps.servingUnits.g, "gram");
    if (deps.servingUnits.ml) this.unitNames.set(deps.servingUnits.ml, "milliliter");
  }

  get catalog(): FoodCatalog {
    return this.deps.catalog;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  today(): string {
    return todayIn(this.deps.zone, this.now());
  }

  /** The owner's day at a moment. */
  dayOf(at: Date): string {
    return todayIn(this.deps.zone, at);
  }

  context(): DiaryContext {
    return { ownClientId: this.deps.ownClientId, unitNames: this.unitNames };
  }

  /** A day Claude named: today, yesterday or YYYY-MM-DD, and never after today, as the diary has nothing there. */
  day(text: string | undefined): string {
    const today = this.today();
    const t = (text ?? "today").trim().toLowerCase();
    const yesterday = zonedYesterday(today);
    const day = t === "" || t === "today" ? today : t === "yesterday" ? yesterday : t;
    if (!isCivilDate(day)) throw new DiaryRefusal(`"${text}" is not a day. Use today, yesterday or YYYY-MM-DD.`);
    if (day > today) throw new DiaryRefusal(`${day} is after today (${today} where the diary's owner is), and the diary has nothing after today.`);
    return day;
  }

  async entriesOn(day: string): Promise<DiaryEntry[]> {
    const points = await this.deps.health.listNutritionLogs(day);
    for (const p of points) {
      const s = p.nutritionLog?.serving;
      if (s?.foodMeasurementUnit && s.foodMeasurementUnitDisplayName) this.unitNames.set(s.foodMeasurementUnit, s.foodMeasurementUnitDisplayName);
    }
    return toDiaryEntries(points, this.context()).sort(byTime);
  }

  /** The entry with this ID on `day`, as it is now. */
  async entry(day: string, id: string): Promise<DiaryEntry> {
    const entries = await this.entriesOn(day);
    const found = entries.find((e) => e.id === id);
    if (!found) throw new DiaryRefusal(`There is no entry ${id} on ${day}. Use get_day to see that day's entries.`);
    return found;
  }

  /** When an entry logged now for `day` was eaten: `time` if given, else now today, or the same clock time on an earlier day. */
  logTime(day: string, time: string | undefined): Date {
    const zone = this.deps.zone;
    if (time) {
      const clock = parseClock(time);
      if (!clock) throw new DiaryRefusal(`"${time}" is not a time. Use HH:MM on a 24-hour clock.`);
      return zonedInstant(day, clock.hours, clock.minutes, 0, zone);
    }
    const now = this.now();
    if (day === this.today()) return now;
    const c = wallClock(now, zone);
    return zonedInstant(day, c.hours, c.minutes, c.seconds, zone);
  }

  /** Logs `amount` of a catalogue food. */
  async logFood(food: FoodItem, amount: string, opts: { day: string; time?: string; meal?: string }): Promise<DiaryEntry> {
    // The rules read the amount, and a bare number is refused: the unit is never decided for the person (DR-25).
    const { quantity, unit } = readClaudeAmount(amount, food, "");
    const mealType = mealOf(opts.meal);
    const time = this.logTime(opts.day, opts.time);
    const point = buildNutritionLogPoint(
      { food, quantity, unit, ...(mealType ? { mealType } : {}), time },
      { id: newEntryId(food.ref, this.now().getTime(), undefined, undefined, "assistant"), servingUnits: this.servingUnits() },
    );
    return this.write(this.inZone(point));
  }

  /**
   * Logs one entry under `name` with these nutrients and no amount of its own: a saved meal or a meal prep share
   * (`buildPortionPoint`, as the app logs them). `id` is the entry's ID, chosen first so that a share can be reserved
   * under it.
   */
  async logNamed(name: string, profile: NutrientProfile, id: string, opts: { time: Date; meal?: string }): Promise<DiaryEntry> {
    const mealType = mealOf(opts.meal);
    return this.write(this.inZone(buildPortionPoint({ name, profile, mealType, time: opts.time }, id)));
  }

  /** A new ID for an entry Claude logs of `ref`. */
  newId(ref: FoodRef): string {
    return newEntryId(ref, this.now().getTime(), undefined, undefined, "assistant");
  }

  /** Changes an entry: writes the changed copy, then deletes the original. Returns the copy. */
  async change(entry: DiaryEntry, change: Change): Promise<{ entry: DiaryEntry; originalLeft: boolean }> {
    const refused = cannotChange(entry, "change");
    if (refused) throw new DiaryRefusal(refused);
    const log = entry.point.nutritionLog;
    if (!log) throw new DiaryRefusal(`${entry.displayName} has nothing to change.`);
    const edit: { mealType?: MealType; amount?: AmountEdit } = {};
    let changed = false;
    if (change.amount !== undefined && change.amount.trim() !== "") {
      const amount = await this.amountEdit(entry, log, change.amount);
      if (amount) {
        edit.amount = amount;
        changed = true;
      }
    }
    // An edit always says the meal: left out, it means no meal (EntryEdit.mealType).
    const meal0 = entry.mealType === "MEAL_TYPE_UNSPECIFIED" ? undefined : entry.mealType;
    const meal = change.meal !== undefined && change.meal !== "" ? mealOf(change.meal) : meal0;
    if (meal) edit.mealType = meal;
    if (meal !== meal0) changed = true;
    const moved = this.movedInterval(entry, log, change);
    if (moved) changed = true;
    if (!changed) throw new DiaryRefusal("That is how the entry already is, so there is nothing to change.");

    const step = stepAfterEdit(log, edit.amount, entryStep(entry.id), this.unitNames);
    const id = copiedEntryId(entry.id, this.now().getTime(), undefined, step, "assistant");
    const point = editedNutritionLogPoint(log, edit as EntryEdit, { id, servingUnits: this.servingUnits(), unitNames: this.unitNames });
    if (moved) point.nutritionLog!.interval = moved;
    const written = await this.write(point);
    const originalLeft = !(await this.deleteQuietly(entry));
    return { entry: written, originalLeft };
  }

  async remove(entry: DiaryEntry): Promise<void> {
    const refused = cannotChange(entry, "delete");
    if (refused) throw new DiaryRefusal(refused);
    const op = await this.deps.health.deleteNutritionLogs([entry.name]);
    if (op.error) throw new Error(op.error.message ?? "Google Health refused the delete.");
  }

  private servingUnits(): Partial<Record<BaseUnit, string>> {
    return { ...(this.deps.servingUnits.g ? { g: this.deps.servingUnits.g } : {}), ...(this.deps.servingUnits.ml ? { ml: this.deps.servingUnits.ml } : {}) };
  }

  /** The point with its offsets in the owner's zone. The mapping code reads the runtime's zone, which here is UTC. */
  private inZone(point: DataPoint): DataPoint {
    const interval = point.nutritionLog?.interval;
    if (!interval) return point;
    interval.startUtcOffset = offsetDuration(new Date(interval.startTime), this.deps.zone);
    interval.endUtcOffset = offsetDuration(new Date(interval.endTime), this.deps.zone);
    return point;
  }

  /** The entry's interval moved to another day or clock time, or undefined when it stays. */
  private movedInterval(entry: DiaryEntry, log: NutritionLog, change: Change): NutritionLog["interval"] | undefined {
    const newDay = change.day !== undefined && change.day !== "" ? this.day(change.day) : entry.day;
    let clock: { hours: number; minutes: number } = entryTime(log.interval);
    if (change.time !== undefined && change.time !== "") {
      const c = parseClock(change.time);
      if (!c) throw new DiaryRefusal(`"${change.time}" is not a time. Use HH:MM on a 24-hour clock.`);
      clock = c;
    }
    const old = entryTime(log.interval);
    if (newDay === entry.day && clock.hours === old.hours && clock.minutes === old.minutes) return undefined;
    const start = new Date(log.interval.startTime);
    const length = Date.parse(log.interval.endTime) - start.getTime();
    const moved = zonedInstant(newDay, clock.hours, clock.minutes, start.getUTCSeconds(), this.deps.zone);
    const end = new Date(moved.getTime() + length);
    return { startTime: moved.toISOString(), endTime: end.toISOString(), startUtcOffset: offsetDuration(moved, this.deps.zone), endUtcOffset: offsetDuration(end, this.deps.zone) };
  }

  /** The food that measures an entry, as the row editor finds it: its record if it converts the logged amount, else the logged units. */
  private async measureOf(entry: DiaryEntry, log: NutritionLog): Promise<{ measure: Measurable; food?: FoodItem }> {
    const logged = loggedAmount(log, this.unitNames);
    if (entry.ref && canReload(entry.ref.source)) {
      try {
        const found = await this.deps.catalog.get(entry.ref);
        if (found && (!logged || canConvertLogged(found, logged))) return { measure: found, food: found };
      } catch {
        // Without the record, the logged values are scaled, as in the row editor.
      }
    }
    return { measure: logged ? basicMeasure(logged.unit) : asLoggedMeasure() };
  }

  private async amountEdit(entry: DiaryEntry, log: NutritionLog, text: string): Promise<AmountEdit | undefined> {
    const logged = loggedAmount(log, this.unitNames);
    const { measure, food } = await this.measureOf(entry, log);
    // A bare number is in the unit the entry shows, as in the row editor.
    const amount = readClaudeAmount(text, measure, logged?.unit ?? AS_LOGGED_UNIT);
    if (logged && isLoggedAmount(logged, measure, amount.quantity, amount.unit)) return undefined;
    if (amount.unit === AS_LOGGED_UNIT && amount.quantity === 1) return undefined;
    return { ...amount, ...(food ? { food } : {}) };
  }

  private async write(point: DataPoint): Promise<DiaryEntry> {
    const op = await this.deps.health.createNutritionLog(point);
    if (op.error) throw new Error(op.error.message ?? "Google Health refused the entry.");
    const created: DataPoint = op.response?.nutritionLog ? { ...point, ...op.response } : point;
    const entry = toDiaryEntry(created, this.context());
    if (!entry) throw new Error("Google Health did not return the entry.");
    return entry;
  }

  /** Deletes an entry that has been replaced. False if it is still there, so the person can be told. */
  private async deleteQuietly(entry: DiaryEntry): Promise<boolean> {
    try {
      const op = await this.deps.health.deleteNutritionLogs([entry.name]);
      return !op.error;
    } catch (e) {
      if (e instanceof HealthApiError && e.httpStatus === 404) return true;
      return false;
    }
  }
}

function zonedYesterday(today: string): string {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}
