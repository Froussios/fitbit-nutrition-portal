/**
 * A signed-in session and fake answers from Google Health and the meal prep API, so that the screenshot tests run the
 * real app with a diary in it. Nothing here reaches the network: every request to Google is answered or refused.
 */

import type { Page } from "@playwright/test";
import type { SavedMeal } from "../../src/core/meal";
import type { QuickNote } from "../../src/core/note";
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

/** A drawn photo of a sandwich and a coffee, as a phone would send it once shrunk: a small JPEG. */
const SANDWICH_PHOTO = "data:image/jpeg;base64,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";

/** Quick notes waiting (#164): one about today's lunch, with a photo, and two from two days ago. */
export const NOTES: (QuickNote & { photo?: string })[] = [
  { id: "note0001", text: "pho, iced lemon tea", time: new Date(`${day(-2)}T13:20:00${OFFSET}`).getTime(), mealType: "LUNCH", hasPhoto: false, createdAt: 0 },
  { id: "note0002", text: "2 choc biscuits in the 3pm meeting", time: new Date(`${day(-2)}T15:10:00${OFFSET}`).getTime(), mealType: "SNACK", hasPhoto: false, createdAt: 0 },
  { id: "note0003", text: "half a ham sandwich, flat white", time: new Date(`${TODAY}T12:40:00${OFFSET}`).getTime(), mealType: "LUNCH", hasPhoto: true, createdAt: 0, photo: SANDWICH_PHOTO },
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

  // Entries logged on this page join its diary, as Google Health would list them.
  const diary = [...DIARY];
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
    if (path === "users/me/dataTypes/nutrition-log/dataPoints" && route.request().method() === "POST") {
      const point = { ...(route.request().postDataJSON() as DataPoint), dataSource: { application: { googleWebClientId: CLIENT_ID } } };
      diary.push(point);
      return route.fulfill(json({ name: "operations/fake", done: true, response: { "@type": "type.googleapis.com/DataPoint", ...point } }));
    }
    if (path === "users/me/dataTypes/nutrition-log/dataPoints" && route.request().method() === "GET") {
      const range = filterRange(url.searchParams.get("filter"));
      const points = range
        ? diary.filter((p) => {
            const d = new Date(p.nutritionLog!.interval.startTime).toLocaleDateString("sv-SE", { timeZone: "Australia/Sydney" });
            return d >= range[0] && d < range[1];
          })
        : diary.filter((p) => p.dataSource?.application?.googleWebClientId === CLIENT_ID);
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
    // The active share: a BMR of 1,700 kcal a day, so 1 pm's 1,450 is 1,450 − 920 = 530 active so far.
    if (path === "users/me/dataTypes/active-energy-burned/dataPoints:dailyRollUp") {
      const days = [-6, -5, -4, -3, -2, -1, 0].map(day);
      return route.fulfill(
        json({
          rollupDataPoints: days.map((d, i) => {
            const [year, month, dd] = d.split("-").map(Number);
            return { civilStartTime: { date: { year, month, day: dd } }, activeEnergyBurned: { kcalSum: i === 6 ? 530 : 650 + (i % 3) * 120 } };
          }),
        }),
      );
    }
    // The same by hour: 20 kcal an hour, and the rest of each day's active share at 7 am today and 6 pm before.
    if (path === "users/me/dataTypes/active-energy-burned/dataPoints:rollUp") {
      const { range } = route.request().postDataJSON() as { range: { startTime: string; endTime: string } };
      const days = [-6, -5, -4, -3, -2, -1, 0].map(day);
      const points = [];
      for (let t = Date.parse(range.startTime); t < Date.parse(range.endTime); t += 3_600_000) {
        // The page's clock is Sydney's (playwright.config.ts), whatever this machine's is.
        const local = new Date(t + parseInt(OFFSET_SECONDS, 10) * 1000);
        const i = days.indexOf(local.toISOString().slice(0, 10));
        if (i < 0) continue;
        const hour = local.getUTCHours();
        const extra = i === 6 ? (hour === 7 ? 270 : 0) : hour === 18 ? 650 + (i % 3) * 120 - 480 : 0;
        points.push({ startTime: new Date(t).toISOString(), endTime: new Date(t + 3_600_000).toISOString(), activeEnergyBurned: { kcalSum: 20 + extra } });
      }
      return route.fulfill(json({ rollupDataPoints: points }));
    }
    return route.fulfill(json({ error: { code: 404, message: `Not faked: ${route.request().method()} ${path}` } }, 404));
  });

  // The Claude chat (DR-69): no earlier chats, and a reply that logs one food.
  await page.route("https://chat.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    const cors = { "access-control-allow-origin": "*" };
    if (path === "/chat/chats") return route.fulfill({ ...json({ chats: [], spentToday: 0.012, capUsd: 0.05, available: true }), headers: cors });
    if (path.endsWith("/messages")) {
      const lines = [
        { kind: "user", text: "I had a banana" },
        { kind: "activity", text: "Searched foods for “banana”" },
        { kind: "write", write: { tool: "log_food", entryId: "a-1", food: "Banana, raw (120 g)", day: TODAY, note: "You said you had a banana: one medium, 120 g." } },
        { kind: "assistant", text: "Logged a medium banana, 120 g and 107 kcal, as a snack today." },
        { kind: "done", spentToday: 0.018, capUsd: 0.05 },
      ];
      return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/x-ndjson" }, body: lines.map((l) => JSON.stringify(l)).join("\n") + "\n" });
    }
    return route.fulfill({ ...json({ error: "Not faked" }, 404), headers: cors });
  });

  // Each page starts with the same notes; logging or dismissing one changes that page's only.
  let notes = [...NOTES];
  await page.route("**/food-index/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/food-index\/api\//, "");
    if (!route.request().headers()["authorization"]) return route.fulfill(json({ error: "Sign in first." }, 401));
    if (path === "preps") return route.fulfill(json({ preps: PREPS }));
    if (path === "meals") return route.fulfill(json({ meals: MEALS }));
    if (path === "notes") return route.fulfill(json({ notes: notes.map(({ photo: _photo, ...n }) => n) }));
    const photo = /^notes\/([a-z0-9]+)\/photo$/.exec(path);
    if (photo) return route.fulfill(json({ photo: notes.find((n) => n.id === photo[1])?.photo ?? null }));
    const note = /^notes\/([a-z0-9]+)$/.exec(path);
    if (note && route.request().method() === "DELETE") {
      notes = notes.filter((n) => n.id !== note[1]);
      return route.fulfill({ status: 204 });
    }
    if (note && route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { text: string; photo: string | null; time: number; mealType: QuickNote["mealType"] };
      notes = [...notes.filter((n) => n.id !== note[1]), { id: note[1]!, text: body.text, time: body.time, mealType: body.mealType, hasPhoto: Boolean(body.photo), createdAt: NOW.getTime(), ...(body.photo ? { photo: body.photo } : {}) }];
      return route.fulfill({ status: 204 });
    }
    return route.fulfill(json({ error: `Not faked: ${path}` }, 404));
  });
}
