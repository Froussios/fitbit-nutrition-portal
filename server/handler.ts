/**
 * The meal prep and saved meal API (DR-24), served by a Pages Function at /api/* on the food index's site.
 *
 *   GET    /api/preps                      the user's preps and their portions
 *   PUT    /api/preps/:id                  create a prep, or replace its name and ingredients; 409 if out of room
 *   PATCH  /api/preps/:id                  { discarded: boolean }
 *   POST   /api/preps/:id/portions         reserve { id, fraction | null, entryId, eatenAt }; 409 if too much
 *   PATCH  /api/portions/:id               { entryId }: the diary entry exists
 *   DELETE /api/portions/:id               give a portion back
 *   GET    /api/meals                      the user's saved meals
 *   PUT    /api/meals/:id                  create a saved meal, or replace its name and ingredients; 409 if out of room
 *   DELETE /api/meals/:id                  delete a saved meal
 *   GET    /api/notes                      the user's quick notes, without their photos
 *   GET    /api/notes/:id/photo            { photo }: the note's photo as a data URL, or null
 *   PUT    /api/notes/:id                  create a quick note, or replace it; 409 if out of room
 *   DELETE /api/notes/:id                  delete a quick note (it was logged or dismissed)
 *   GET    /api/days                       { days: [{ day, counts }] }: the user's word on which days count (DR-66)
 *   PUT    /api/days/:day                  { counts: boolean } for a YYYY-MM-DD day; 409 if out of room
 *   DELETE /api/days/:day                  back to the rule for the day
 *
 * Every request carries a Google ID token, and the user is whoever it names. Nothing in the
 * request can choose another user.
 */

import { MEAL_ID } from "../src/core/meal";
import { MAX_NOTE_PHOTO, MAX_NOTE_TEXT, NOTE_ID, NOTE_MEALS, PHOTO_DATA_URL } from "../src/core/note";
import { ENTRY_ID, FRACTION_EPSILON, MAX_NAME, PORTION_ID, PREP_ID, checkIngredients } from "../src/core/prep";
import { AuthError, GoogleKeys, verifyIdToken, type KeyLookup } from "./auth";
import type { D1Database } from "./d1";
import { DayChoiceStore, MAX_DAY_CHOICES, MAX_NOTE_BYTES, MAX_USER_BYTES, MealStore, NoteStore, PrepStore } from "./store";

export interface Env {
  readonly DB: D1Database;
  /** Comma-separated OAuth client IDs whose ID tokens are accepted. */
  readonly GOOGLE_CLIENT_IDS: string;
  /** Comma-separated origins allowed to call the API. */
  readonly ALLOWED_ORIGINS: string;
}

export interface Deps {
  readonly keys: KeyLookup;
  readonly now: () => number;
}

/**
 * The largest request body read, in bytes. The largest valid one is about 137 KB: a prep with MAX_INGREDIENTS ingredients
 * whose every field is at its limit and written in 3-byte characters (a test checks it fits).
 */
export const MAX_BODY = 160 * 1024;
/** The largest quick note body read: a photo at MAX_NOTE_PHOTO and text at MAX_NOTE_TEXT in 3-byte characters, with room to spare. */
export const MAX_NOTE_BODY = MAX_NOTE_PHOTO + 8 * 1024;
/** Shared by every request this Function instance serves, so that Google's keys are fetched rarely. */
const googleKeys = new GoogleKeys();
const defaults: Deps = { keys: googleKeys.lookup, now: Date.now };

/** A real YYYY-MM-DD day. */
function isCivilDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const list = (value: string) => value.split(",").map((s) => s.trim()).filter(Boolean);

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin || !list(env.ALLOWED_ORIGINS).includes(origin)) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, PUT, PATCH, POST, DELETE",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

function reply(request: Request, env: Env, status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request, env), "Cache-Control": "no-store", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
  });
}

/** The body's bytes, refusing it with 413 once it is over `limit`. Stops reading there, whatever Content-Length said. */
async function readBytes(request: Request, limit: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("Content-Length"));
  if (declared > limit) throw new HttpError(413, "The request is too large.");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, "The request is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return bytes;
}

async function readBody(request: Request, limit = MAX_BODY): Promise<Record<string, unknown>> {
  const bytes = await readBytes(request, limit);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError(400, "The request is not JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HttpError(400, "The request is not an object.");
  return value as Record<string, unknown>;
}

/** A save refused because the user's preps and saved meals would take more than MAX_USER_BYTES (#91). */
const full = () =>
  new HttpError(409, `There's no room to save this: your preps and saved meals are using all ${MAX_USER_BYTES / 1024 / 1024} MB of space. Delete a saved meal, or make this one smaller.`, {
    limit: MAX_USER_BYTES,
  });

/** A note refused because the user's quick notes would take more than MAX_NOTE_BYTES. */
const notesFull = () =>
  new HttpError(409, `There's no room for this note: your quick notes are using all ${MAX_NOTE_BYTES / 1024 / 1024} MB of space. Log or dismiss some of them first.`, {
    limit: MAX_NOTE_BYTES,
  });

const isTime = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e14;

async function userOf(request: Request, env: Env, deps: Deps): Promise<string> {
  const token = /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token) throw new HttpError(401, "Sign in first.");
  try {
    return await verifyIdToken(token, { clientIds: list(env.GOOGLE_CLIENT_IDS), now: deps.now(), keys: deps.keys });
  } catch (e) {
    if (e instanceof AuthError) throw new HttpError(401, "Sign in again.");
    throw e;
  }
}

export async function handle(request: Request, env: Env, deps: Deps = defaults): Promise<Response> {
  if (request.method === "OPTIONS") return reply(request, env, 204);
  try {
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    const user = await userOf(request, env, deps);
    const store = new PrepStore(env.DB);
    const now = deps.now();
    const method = request.method;
    let m: RegExpExecArray | null;

    if (path === "/api/preps" && method === "GET") return reply(request, env, 200, { preps: await store.list(user, now) });

    if ((m = /^\/api\/preps\/([^/]+)$/.exec(path))) {
      const id = m[1]!;
      if (!PREP_ID.test(id)) throw new HttpError(400, "Bad prep ID.");
      if (method === "PUT") {
        const body = await readBody(request);
        const name = typeof body["name"] === "string" ? body["name"].trim() : "";
        if (!name || name.length > MAX_NAME) throw new HttpError(400, `A prep needs a name of up to ${MAX_NAME} characters.`);
        let ingredients;
        try {
          ingredients = checkIngredients(body["ingredients"]);
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Bad ingredients.");
        }
        if (!(await store.save(user, id, name, ingredients, now))) throw full();
        return reply(request, env, 204);
      }
      if (method === "PATCH") {
        const { discarded } = await readBody(request);
        if (typeof discarded !== "boolean") throw new HttpError(400, "Say whether the prep is discarded.");
        if (!(await store.setDiscarded(user, id, discarded, now))) throw new HttpError(404, "No such prep.");
        return reply(request, env, 204);
      }
    }

    if ((m = /^\/api\/preps\/([^/]+)\/portions$/.exec(path)) && method === "POST") {
      const prepId = m[1]!;
      const { id, fraction, entryId, eatenAt } = await readBody(request);
      if (!PREP_ID.test(prepId) || typeof id !== "string" || !PORTION_ID.test(id)) throw new HttpError(400, "Bad prep or portion ID.");
      if (fraction !== null && (typeof fraction !== "number" || !(fraction > FRACTION_EPSILON) || fraction > 1)) throw new HttpError(400, "A portion is more than 0 and at most the whole batch.");
      if (entryId !== null && (typeof entryId !== "string" || !ENTRY_ID.test(entryId))) throw new HttpError(400, "Bad entry ID.");
      if (!isTime(eatenAt)) throw new HttpError(400, "Bad time.");
      const result = await store.reserve(user, prepId, { id, fraction, entryId, eatenAt }, now);
      if (result.kind === "no-prep") throw new HttpError(404, "No such prep, or it was discarded.");
      if (result.kind === "too-much") throw new HttpError(409, "That is more than is left.", { left: result.left });
      return reply(request, env, 201, { portion: result.portion });
    }

    if ((m = /^\/api\/portions\/([^/]+)$/.exec(path))) {
      const id = m[1]!;
      if (!PORTION_ID.test(id)) throw new HttpError(400, "Bad portion ID.");
      if (method === "PATCH") {
        const { entryId } = await readBody(request);
        if (typeof entryId !== "string" || !ENTRY_ID.test(entryId)) throw new HttpError(400, "Bad entry ID.");
        if (!(await store.confirm(user, id, entryId))) throw new HttpError(404, "No such portion.");
        return reply(request, env, 204);
      }
      if (method === "DELETE") {
        await store.remove(user, id);
        return reply(request, env, 204);
      }
    }

    if (path === "/api/meals" && method === "GET") return reply(request, env, 200, { meals: await new MealStore(env.DB).list(user) });

    if ((m = /^\/api\/meals\/([^/]+)$/.exec(path))) {
      const id = m[1]!;
      if (!MEAL_ID.test(id)) throw new HttpError(400, "Bad meal ID.");
      const meals = new MealStore(env.DB);
      if (method === "PUT") {
        const body = await readBody(request);
        const name = typeof body["name"] === "string" ? body["name"].trim() : "";
        if (!name || name.length > MAX_NAME) throw new HttpError(400, `A meal needs a name of up to ${MAX_NAME} characters.`);
        let ingredients;
        try {
          ingredients = checkIngredients(body["ingredients"], "meal");
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : "Bad ingredients.");
        }
        if (!(await meals.save(user, id, name, ingredients, now))) throw full();
        return reply(request, env, 204);
      }
      if (method === "DELETE") {
        await meals.remove(user, id);
        return reply(request, env, 204);
      }
    }

    if (path === "/api/notes" && method === "GET") return reply(request, env, 200, { notes: await new NoteStore(env.DB).list(user) });

    if ((m = /^\/api\/notes\/([^/]+)\/photo$/.exec(path)) && method === "GET") {
      const id = m[1]!;
      if (!NOTE_ID.test(id)) throw new HttpError(400, "Bad note ID.");
      const photo = await new NoteStore(env.DB).photo(user, id);
      if (photo === undefined) throw new HttpError(404, "No such note.");
      return reply(request, env, 200, { photo });
    }

    if ((m = /^\/api\/notes\/([^/]+)$/.exec(path))) {
      const id = m[1]!;
      if (!NOTE_ID.test(id)) throw new HttpError(400, "Bad note ID.");
      const notes = new NoteStore(env.DB);
      if (method === "PUT") {
        const body = await readBody(request, MAX_NOTE_BODY);
        const text = typeof body["text"] === "string" ? body["text"].trim() : undefined;
        const photo = body["photo"] ?? null;
        const mealType = body["mealType"] ?? null;
        if (text === undefined || text.length > MAX_NOTE_TEXT) throw new HttpError(400, `A note's text is up to ${MAX_NOTE_TEXT} characters.`);
        if (photo !== null && (typeof photo !== "string" || photo.length > MAX_NOTE_PHOTO || !PHOTO_DATA_URL.test(photo))) throw new HttpError(400, "A note's photo is a JPEG data URL.");
        if (!text && photo === null) throw new HttpError(400, "A note needs text or a photo.");
        if (!isTime(body["time"])) throw new HttpError(400, "Bad time.");
        if (mealType !== null && !NOTE_MEALS.some((t) => t === mealType)) throw new HttpError(400, "Bad meal.");
        if (!(await notes.save(user, id, { text, photo, time: body["time"], mealType: mealType as (typeof NOTE_MEALS)[number] | null }, now))) throw notesFull();
        return reply(request, env, 204);
      }
      if (method === "DELETE") {
        await notes.remove(user, id);
        return reply(request, env, 204);
      }
    }

    if (path === "/api/days" && method === "GET") return reply(request, env, 200, { days: await new DayChoiceStore(env.DB).list(user) });

    if ((m = /^\/api\/days\/([^/]+)$/.exec(path))) {
      const day = m[1]!;
      if (!isCivilDay(day)) throw new HttpError(400, "Bad day: it is YYYY-MM-DD.");
      const choices = new DayChoiceStore(env.DB);
      if (method === "PUT") {
        const body = await readBody(request, MAX_BODY);
        if (typeof body["counts"] !== "boolean") throw new HttpError(400, "Say whether the day counts: { counts: true | false }.");
        if (!(await choices.save(user, day, body["counts"], now))) throw new HttpError(409, `There's no room for this: you've chosen for ${MAX_DAY_CHOICES} days already.`);
        return reply(request, env, 204);
      }
      if (method === "DELETE") {
        await choices.remove(user, day);
        return reply(request, env, 204);
      }
    }

    throw new HttpError(404, "No such endpoint.");
  } catch (e) {
    if (e instanceof HttpError) return reply(request, env, e.status, { error: e.message, ...e.extra });
    // Never echo internal errors: they could contain request data.
    console.error("meal API error", e instanceof Error ? e.name : "unknown");
    return reply(request, env, 500, { error: "Something went wrong." });
  }
}
