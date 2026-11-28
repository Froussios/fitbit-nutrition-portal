/**
 * A signed-in session and fake answers from Google Health and the meal prep API, so that the screenshot tests run the
 * real app with a diary in it. Nothing here reaches the network: every request to Google is answered or refused.
 */

import type { Page } from "@playwright/test";
import type { SavedMeal } from "../../src/core/meal";
import type { Prep, PrepIngredient } from "../../src/core/prep";
import type { DataPoint, MealType } from "../../src/health/types";

export const CLIENT_ID = "screenshot-tests.apps.googleusercontent.com";
/** The day the tests are set on, a Thursday, at lunchtime in Sydney (AEDT, UTC+11). */
export const TODAY = "2026-11-19";
export const NOW = new Date("2026-11-19T13:05:00+11:00");
const OFFSET = "+11:00";
const OFFSET_SECONDS = "39600s";

const UNIT_G = "users/me/dataTypes/food-measurement-unit/dataPoints/g";
const UNIT_ML = "users/me/dataTypes/food-measurement-unit/dataPoints/ml";

interface Food {
  readonly name: string;
  readonly kcal: number;
  readonly protein: number;
  readonly carbs: number;
  readonly fat: number;
}

/** An entry on `day` at `time` (HH:MM, Sydney). This app's own when `id` is one of its IDs, else the Google Health app's. */
function entry(day: string, time: string, mealType: MealType, food: Food, opts: { id?: string; amount?: number; unit?: "g" | "ml" } = {}): DataPoint {
  const start = new Date(`${day}T${time}:00${OFFSET}`);
  const end = new Date(start.getTime() + 60_000);
  const id = opts.id ?? `gh-${day}-${time.replace(":", "")}-${food.name.length}`;
  return {
    name: `users/me/dataTypes/nutrition-log/dataPoints/${id}`,
    dataSource: opts.id
      ? { application: { googleWebClientId: CLIENT_ID } }
      : { application: { googleWebClientId: "other-client", packageName: "com.google.fitbit" } },
    nutritionLog: {
      interval: { startTime: start.toISOString(), endTime: end.toISOString(), startUtcOffset: OFFSET_SECONDS, endUtcOffset: OFFSET_SECONDS },
      foodDisplayName: food.name,
      mealType,
      energy: { kcal: food.kcal, userProvidedUnit: "KILOCALORIE" },
      totalFat: { grams: food.fat },
      totalCarbohydrate: { grams: food.carbs },
      nutrients: [{ nutrient: "PROTEIN", quantity: { grams: food.protein } }],
      ...(opts.amount ? { serving: { foodMeasurementUnit: opts.unit === "ml" ? UNIT_ML : UNIT_G, amount: opts.amount } } : {}),
    },
  } as DataPoint;
}

/** One of this app's IDs (core/ids.ts): logged at `now`, with `code` for the food's source and `food` for its ID. */
const ownId = (now: Date, code: string, food: string) => `e-${now.getTime().toString(36)}-ab12-${code}-${food}`;

const OATS: Food = { name: "Rolled oats", kcal: 186, protein: 6, carbs: 29, fat: 4.3 };
const MILK: Food = { name: "Full cream milk", kcal: 163, protein: 8.3, carbs: 12, fat: 8.8 };
const COFFEE: Food = { name: "Flat white, large, full cream milk", kcal: 160, protein: 9, carbs: 12, fat: 8 };
const BOWL: Food = { name: "Chicken burrito bowl", kcal: 690, protein: 48, carbs: 76, fat: 19 };
const BANANA: Food = { name: "Banana", kcal: 105, protein: 1.3, carbs: 27, fat: 0.4 };
const CURRY: Food = { name: "Chicken curry (1/4)", kcal: 520, protein: 38, carbs: 44, fat: 21 };
const TOAST: Food = { name: "Sourdough toast with butter and Vegemite", kcal: 290, protein: 9, carbs: 41, fat: 10 };

function day(offset: number): string {
  const d = new Date(`${TODAY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

/** Today's diary: this app's entries (with an amount, and a saved meal), and two from the Google Health app. */
const DIARY: DataPoint[] = [
  entry(TODAY, "07:40", "BREAKFAST", OATS, { id: ownId(new Date("2026-11-19T07:41:00+11:00"), "smp", "oats"), amount: 50 }),
  entry(TODAY, "07:41", "BREAKFAST", MILK, { id: ownId(new Date("2026-11-19T07:42:00+11:00"), "smp", "milk-full-cream"), amount: 250, unit: "ml" }),
  entry(TODAY, "10:15", "SNACK", COFFEE),
  entry(TODAY, "12:30", "LUNCH", BOWL, { id: ownId(new Date("2026-11-19T12:31:00+11:00"), "meal", "bowl0001") }),
  entry(TODAY, "12:50", "LUNCH", BANANA),
  // The rest of the week, for the dashboard and the totals card.
  ...[-6, -5, -4, -3, -2, -1].flatMap((o, i) => [
    entry(day(o), "07:30", "BREAKFAST", TOAST),
    entry(day(o), "12:30", "LUNCH", i % 2 ? BOWL : CURRY, { id: ownId(new Date(`${day(o)}T12:31:00${OFFSET}`), "meal", "bowl0001") }),
    entry(day(o), "19:00", "DINNER", i % 3 ? CURRY : BOWL),
  ]),
];

const ing = (label: string, quantity: number, unit: string, kcal: number, protein: number, carbs: number, fat: number): PrepIngredient => ({
  ref: { source: "afcd", id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-") },
  label,
  quantity,
  unit,
  profile: { energyKcal: kcal, nutrients: { protein, carbohydrates: carbs, fat } },
});

export const MEALS: SavedMeal[] = [
  {
    id: "bowl0001",
    name: "Chicken burrito bowl",
    createdAt: Date.parse("2026-11-01T12:00:00Z"),
    updatedAt: Date.parse("2026-11-10T12:00:00Z"),
    ingredients: [
      ing("Rice, white, boiled", 180, "g", 234, 4.5, 52, 0.4),
      ing("Chicken breast, grilled, skinless", 120, "g", 198, 37, 0, 4.3),
      ing("Black beans, canned, drained (Woolworths)", 80, "g", 92, 6, 13, 0.4),
      ing("Avocado, Hass, raw", 50, "g", 80, 1, 0.5, 7.7),
      ing("Tomato salsa, mild", 2, "portion:tbsp", 20, 0.5, 4, 0.1),
      ing("Cheddar cheese, grated", 20, "g", 81, 5, 0, 6.7),
    ],
  },
  {
    id: "brek0001",
    name: "Weekday breakfast",
    createdAt: Date.parse("2026-11-01T12:00:00Z"),
    updatedAt: Date.parse("2026-11-01T12:00:00Z"),
    ingredients: [ing("Rolled oats", 50, "g", 186, 6, 29, 4.3), ing("Full cream milk", 250, "ml", 163, 8.3, 12, 8.8), ing("Blueberries", 60, "g", 34, 0.4, 8.7, 0.2)],
  },
];

export const PREPS: Prep[] = [
  {
    id: "chili001",
    name: "Chilli con carne",
    createdAt: NOW.getTime() - 2 * 86_400_000,
    updatedAt: NOW.getTime() - 2 * 86_400_000,
    discardedAt: null,
    ingredients: [ing("Beef mince, lean", 1000, "g", 1700, 210, 0, 95), ing("Kidney beans, canned", 800, "g", 720, 48, 104, 4)],
    portions: [{ id: "por00001", fraction: 0.25, entryId: "e-x-ab12-prep-chili001", state: "confirmed", eatenAt: NOW.getTime() - 86_400_000, createdAt: NOW.getTime() - 86_400_000 }],
  },
];

/** The date range of a nutrition log filter (`… >= "2026-11-13" AND … < "2026-11-20"`). */
function filterRange(filter: string | null): [string, string] | undefined {
  const dates = filter?.match(/\d{4}-\d{2}-\d{2}/g);
  return dates && dates.length >= 2 ? [dates[0]!, dates[1]!] : undefined;
}

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Signs the page in, fixes the clock, and answers every request to Google Health and the meal prep API. */
export async function fakeBackend(page: Page): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    ({ clientId, expiresAt }) => {
      const token = {
        accessToken: "fake-access-token",
        idToken: "fake-id-token",
        subject: "screenshot-user",
        expiresAt,
        scope: [
          "openid",
          "https://www.googleapis.com/auth/googlehealth.nutrition.readonly",
          "https://www.googleapis.com/auth/googlehealth.nutrition.writeonly",
          "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
        ].join(" "),
        clientId,
      };
      sessionStorage.setItem("foodDiary.token", JSON.stringify(token));
    },
    { clientId: CLIENT_ID, expiresAt: NOW.getTime() + 3_600_000 },
  );

  // Anything else from Google (sign-in, fonts) is refused, so a test can never depend on it.
  await page.route(/^https:\/\/([a-z0-9-]+\.)*(google|googleapis|gstatic)\.com\//, (route) => route.abort());

  await page.route("https://health.googleapis.com/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/v4\//, "");
    if (path === "users/me/identity") return route.fulfill(json({ name: "users/me/identity", healthUserId: "screenshot-user" }));
    if (path === "users/me/dataTypes/food-measurement-unit/dataPoints") {
      return route.fulfill(
        json({
          dataPoints: [
            { name: UNIT_G, foodMeasurementUnit: { displayName: "gram" } },
            { name: UNIT_ML, foodMeasurementUnit: { displayName: "milliliter" } },
          ],
        }),
      );
    }
    if (path === "users/me/dataTypes/nutrition-log/dataPoints" && route.request().method() === "GET") {
      const range = filterRange(url.searchParams.get("filter"));
      const points = range
        ? DIARY.filter((p) => {
            const d = new Date(p.nutritionLog!.interval.startTime).toLocaleDateString("sv-SE", { timeZone: "Australia/Sydney" });
            return d >= range[0] && d < range[1];
          })
        : DIARY.filter((p) => p.dataSource?.application?.googleWebClientId === CLIENT_ID);
      return route.fulfill(json({ dataPoints: points }));
    }
    if (path === "users/me/dataTypes/total-calories/dataPoints:dailyRollUp") {
      const days = [-6, -5, -4, -3, -2, -1, 0].map(day);
      return route.fulfill(
        json({
          rollupDataPoints: days.map((d, i) => {
            const [year, month, dd] = d.split("-").map(Number);
            return { civilStartTime: { date: { year, month, day: dd } }, totalCalories: { kcalSum: i === 6 ? 1450 : 2350 + (i % 3) * 120 } };
          }),
        }),
      );
    }
    return route.fulfill(json({ error: { code: 404, message: `Not faked: ${route.request().method()} ${path}` } }, 404));
  });

  await page.route("**/food-index/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/food-index\/api\//, "");
    if (!route.request().headers()["authorization"]) return route.fulfill(json({ error: "Sign in first." }, 401));
    if (path === "preps") return route.fulfill(json({ preps: PREPS }));
    if (path === "meals") return route.fulfill(json({ meals: MEALS }));
    return route.fulfill(json({ error: `Not faked: ${path}` }, 404));
  });
}
