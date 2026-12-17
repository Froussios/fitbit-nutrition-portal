import { readdirSync, readFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthError, GoogleKeys, verifyIdToken } from "../server/auth";
import type { D1Database, D1PreparedStatement, D1Result } from "../server/d1";
import { MAX_BODY, MAX_NOTE_BODY, handle, type Env } from "../server/handler";
import { MAX_DAY_CHOICES, MAX_NOTE_BYTES, MAX_USER_BYTES, ROW_OVERHEAD } from "../server/store";
import { MAX_NOTE_PHOTO, MAX_NOTE_TEXT, type QuickNote } from "../src/core/note";
import type { SavedMeal } from "../src/core/meal";
import { KEEP_ENDED_MS, MAX_FOOD_ID, MAX_INGREDIENTS, MAX_LABEL, MAX_NAME, MAX_UNIT, type Prep } from "../src/core/prep";
import { NUTRIENT_KEYS } from "../src/core/nutrients";

/** D1's interface over a real SQLite database, with the real migration: D1 is SQLite. */
function localD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(new URL("../migrations/", import.meta.url)).sort()) db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  const statement = (query: string, values: SQLInputValue[] = []): D1PreparedStatement => ({
    bind: (...v) => statement(query, v.map((x) => (x === undefined ? null : x)) as SQLInputValue[]),
    first: async <T>() => (db.prepare(query).get(...values) as T | undefined) ?? null,
    all: async <T>() => ({ results: db.prepare(query).all(...values) as T[], meta: { changes: 0 } }) as D1Result<T>,
    run: async () => ({ results: [], meta: { changes: Number(db.prepare(query).run(...values).changes) } }),
  });
  return {
    prepare: (q) => statement(q),
    batch: async (statements) => {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const s of statements) results.push(await s.run());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

const CLIENT = "client.apps.googleusercontent.com";
const ORIGIN = "https://froussios.github.io";
const NOW = 1_800_000_000_000;
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };
const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

function idToken(claims: Record<string, unknown> = {}, opts: { kid?: string; key?: typeof privateKey; alg?: string } = {}): string {
  const head = `${part({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1" })}.${part({ iss: "https://accounts.google.com", aud: CLIENT, sub: "alice", iat: NOW / 1000, exp: NOW / 1000 + 3600, ...claims })}`;
  return `${head}.${sign("RSA-SHA256", Buffer.from(head), opts.key ?? privateKey).toString("base64url")}`;
}

let cryptoKey: CryptoKey;
const keys = async (kid: string) => (kid === "k1" ? cryptoKey : undefined);

describe("verifyIdToken", () => {
  beforeEach(async () => {
    cryptoKey ??= await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  });
  const verify = (token: string, now = NOW) => verifyIdToken(token, { clientIds: [CLIENT], now, keys });

  it("returns the user of a token Google signed for this app", async () => {
    await expect(verify(idToken())).resolves.toBe("alice");
  });

  it.each([
    ["another app's token", idToken({ aud: "another-app" })],
    ["the wrong issuer", idToken({ iss: "https://example.com" })],
    ["an expired token", idToken({ exp: NOW / 1000 - 120 })],
    ["a token issued in the future", idToken({ iat: NOW / 1000 + 600 })],
    ["a token with no user", idToken({ sub: "" })],
    ["a token signed by someone else", idToken({}, { key: other.privateKey })],
    ["a token with an unknown key", idToken({}, { kid: "k2" })],
    ["an unsigned token", idToken({}, { alg: "none" })],
    ["a forged claim", (() => { const [h, , s] = idToken().split("."); return `${h}.${part({ iss: "https://accounts.google.com", aud: CLIENT, sub: "mallory", exp: NOW / 1000 + 3600 })}.${s}`; })()],
    ["something that is not a token", "not-a-token"],
  ])("refuses %s", async (_name, token) => {
    await expect(verify(token)).rejects.toBeInstanceOf(AuthError);
  });

  it("allows a minute of clock difference", async () => {
    await expect(verify(idToken({ exp: NOW / 1000 - 30 }))).resolves.toBe("alice");
  });
});

describe("GoogleKeys", () => {
  it("fetches Google's keys once while Google says they are fresh, and again when a new key appears", async () => {
    let now = NOW;
    let calls = 0;
    const fetchKeys = (async () => {
      calls++;
      return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "Cache-Control": "public, max-age=3600" } });
    }) as typeof fetch;
    const g = new GoogleKeys(fetchKeys, () => now);
    expect(await g.lookup("k1")).toBeDefined();
    expect(await g.lookup("k1")).toBeDefined();
    expect(calls).toBe(1);
    expect(await g.lookup("unknown")).toBeUndefined();
    expect(calls).toBe(1); // a bad token can't make it fetch on every request
    now += 61_000;
    await g.lookup("unknown");
    expect(calls).toBe(2);
    now += 3_600_000;
    await g.lookup("k1");
    expect(calls).toBe(3);
  });
});

describe("meal prep API", () => {
  let env: Env;
  let now: number;
  const deps = () => ({ keys, now: () => now });
  const ingredients = [
    { ref: { source: "afcd", id: "f001" }, label: "Beef mince", quantity: 500, unit: "g", profile: { energyKcal: 1200, nutrients: { protein: 100, fat: 80 } } },
    { ref: { source: "manual", id: "custom" }, label: "Beans", quantity: 400, unit: "g", profile: { energyKcal: 360, nutrients: { protein: 24 } } },
  ];

  async function call(method: string, path: string, body?: unknown, opts: { user?: string; token?: string | null; origin?: string } = {}) {
    const headers: Record<string, string> = { Origin: opts.origin ?? ORIGIN };
    const token = opts.token === undefined ? idToken({ sub: opts.user ?? "alice", iat: now / 1000, exp: now / 1000 + 3600 }) : opts.token;
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await handle(new Request(`https://food-index.froussios.com${path}`, { method, headers, body: body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body) }), env, deps());
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined };
  }
  const preps = async (user = "alice") => ((await call("GET", "/api/preps", undefined, { user })).body!["preps"] as Prep[]);
  const reserve = (fraction: number | null, id: string, prepId = "chili001", user = "alice") =>
    call("POST", `/api/preps/${prepId}/portions`, { id, fraction, entryId: null, eatenAt: now }, { user });

  beforeEach(async () => {
    cryptoKey ??= await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    env = { DB: localD1(), GOOGLE_CLIENT_IDS: `${CLIENT}, other.apps.googleusercontent.com`, ALLOWED_ORIGINS: `${ORIGIN},http://localhost:5173` };
    now = NOW;
    expect((await call("PUT", "/api/preps/chili001", { name: "Chili", ingredients })).status).toBe(204);
  });

  it("stores a prep and returns it with nothing eaten", async () => {
    const [prep] = await preps();
    expect(prep).toMatchObject({ id: "chili001", name: "Chili", createdAt: NOW, discardedAt: null, portions: [] });
    expect(prep!.ingredients).toEqual(ingredients);
  });

  it("keeps each user's preps apart", async () => {
    expect(await preps("bob")).toEqual([]);
    expect((await reserve(0.5, "portion01", "chili001", "bob")).status).toBe(404);
    expect((await call("PATCH", "/api/preps/chili001", { discarded: true }, { user: "bob" })).status).toBe(404);
    // Bob may use the same prep ID; it's a different prep.
    expect((await call("PUT", "/api/preps/chili001", { name: "Bob's chili", ingredients }, { user: "bob" })).status).toBe(204);
    expect((await preps())[0]!.name).toBe("Chili");
    expect((await preps("bob"))[0]!.name).toBe("Bob's chili");
  });

  it("does not let a request name another user", async () => {
    await call("PUT", "/api/preps/chili001?user=bob", { name: "Chili", ingredients, user: "bob", userId: "bob" });
    expect(await preps("bob")).toEqual([]);
  });

  it("refuses requests without a valid ID token", async () => {
    expect((await call("GET", "/api/preps", undefined, { token: null })).status).toBe(401);
    expect((await call("GET", "/api/preps", undefined, { token: idToken({ aud: "another-app" }) })).status).toBe(401);
    expect((await call("GET", "/api/preps", undefined, { token: "an-access-token" })).status).toBe(401);
  });

  it("answers CORS only for the app's origins, and never caches", async () => {
    const ok = await call("GET", "/api/preps");
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
    const elsewhere = await call("GET", "/api/preps", undefined, { origin: "https://evil.example" });
    expect(elsewhere.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const preflight = await handle(new Request("https://food-index.froussios.com/api/preps", { method: "OPTIONS", headers: { Origin: "http://localhost:5173" } }), env, deps());
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
  });

  it("reserves portions until the batch is gone, then refuses with what is left", async () => {
    for (const id of ["portion01", "portion02", "portion03"]) expect((await reserve(1 / 3, id)).status).toBe(201);
    const refused = await reserve(0.01, "portion04");
    expect(refused.status).toBe(409);
    expect(refused.body!["left"]).toBe(0);
    expect((await preps())[0]!.portions.map((p) => p.state)).toEqual(["unconfirmed", "unconfirmed", "unconfirmed"]);
  });

  it("refuses a portion bigger than what is left, and says how much that is", async () => {
    await reserve(0.75, "portion01");
    const refused = await reserve(0.5, "portion02");
    expect(refused.status).toBe(409);
    expect(refused.body!["left"]).toBeCloseTo(0.25);
  });

  it("takes the rest when no fraction is given", async () => {
    await reserve(1 / 6, "portion01");
    const rest = await reserve(null, "portion02");
    expect(rest.status).toBe(201);
    expect((rest.body!["portion"] as { fraction: number }).fraction).toBeCloseTo(5 / 6);
    expect((await reserve(null, "portion03")).status).toBe(409);
  });

  // node:sqlite runs these one after another, so this checks the cap. That D1 can't interleave them rests on reserving being one statement.
  it("never takes more than the batch, however many requests are sent", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => reserve(0.25, `portion0${i}`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(4);
    expect((await preps())[0]!.portions.reduce((s, p) => s + p.fraction, 0)).toBeCloseTo(1);
  });

  it("returns the first reservation when the same portion is sent again", async () => {
    const first = await reserve(0.5, "portion01");
    const again = await reserve(0.5, "portion01");
    expect(again.status).toBe(201);
    expect(again.body!["portion"]).toEqual(first.body!["portion"]);
    expect((await preps())[0]!.portions).toHaveLength(1);
  });

  it("confirms a portion with its stored entry ID, and gives one back", async () => {
    await reserve(0.5, "portion01");
    expect((await call("PATCH", "/api/portions/portion01", { entryId: "e-abc-1234-prep-chili001" })).status).toBe(204);
    expect((await preps())[0]!.portions[0]).toMatchObject({ state: "confirmed", entryId: "e-abc-1234-prep-chili001" });
    expect((await call("DELETE", "/api/portions/portion01")).status).toBe(204);
    expect((await call("DELETE", "/api/portions/portion01")).status).toBe(204);
    expect((await preps())[0]!.portions).toEqual([]);
    expect((await call("PATCH", "/api/portions/portion01", { entryId: "e-abc-1234-prep-chili001" })).status).toBe(404);
  });

  it("can't touch another user's portion", async () => {
    await reserve(0.5, "portion01");
    expect((await call("PATCH", "/api/portions/portion01", { entryId: "e-x-1234-prep-chili001" }, { user: "bob" })).status).toBe(404);
    await call("DELETE", "/api/portions/portion01", undefined, { user: "bob" });
    expect((await preps())[0]!.portions).toHaveLength(1);
  });

  it("stops portions of a discarded prep, and brings it back", async () => {
    expect((await call("PATCH", "/api/preps/chili001", { discarded: true })).status).toBe(204);
    expect((await preps())[0]!.discardedAt).toBe(NOW);
    now += 5000;
    expect((await call("PATCH", "/api/preps/chili001", { discarded: true })).status).toBe(204);
    expect((await preps())[0]!.discardedAt).toBe(NOW); // discarding again keeps the first time
    expect((await reserve(0.5, "portion01")).status).toBe(404);
    expect((await call("PATCH", "/api/preps/chili001", { discarded: false })).status).toBe(204);
    expect((await reserve(0.5, "portion01")).status).toBe(201);
  });

  it("replaces the name and ingredients, keeping what was eaten", async () => {
    await reserve(0.5, "portion01");
    now += 1000;
    await call("PUT", "/api/preps/chili001", { name: "Chili con carne", ingredients: ingredients.slice(0, 1) });
    const [prep] = await preps();
    expect(prep).toMatchObject({ name: "Chili con carne", createdAt: NOW, updatedAt: NOW + 1000 });
    expect(prep!.ingredients).toHaveLength(1);
    expect(prep!.portions).toHaveLength(1);
  });

  it("deletes preps 30 days after they were finished or discarded, and keeps the rest", async () => {
    await call("PUT", "/api/preps/soup0001", { name: "Soup", ingredients });
    await call("PUT", "/api/preps/stew0001", { name: "Stew", ingredients });
    await reserve(null, "portion01");
    await call("PATCH", "/api/preps/soup0001", { discarded: true });
    await call("POST", "/api/preps/stew0001/portions", { id: "portion02", fraction: 0.5, entryId: null, eatenAt: now });
    now += KEEP_ENDED_MS - 1;
    expect((await preps()).map((p) => p.id)).toEqual(["chili001", "soup0001", "stew0001"]);
    now += 2;
    expect((await preps()).map((p) => p.id)).toEqual(["stew0001"]);
  });

  it.each([
    ["no name", { ingredients }],
    ["a long name", { name: "x".repeat(81), ingredients }],
    ["no ingredients", { name: "Chili", ingredients: [] }],
    ["an unknown nutrient", { name: "Chili", ingredients: [{ ...ingredients[0], profile: { energyKcal: 1, nutrients: { arsenic: 1 } } }] }],
    ["a negative amount", { name: "Chili", ingredients: [{ ...ingredients[0], quantity: -1 }] }],
    ["an unknown food source", { name: "Chili", ingredients: [{ ...ingredients[0], ref: { source: "web", id: "x" } }] }],
  ])("refuses a prep with %s", async (_name, body) => {
    expect((await call("PUT", "/api/preps/chili002", body)).status).toBe(400);
  });

  it.each([
    ["a bad prep ID", "PUT", "/api/preps/BAD!", { name: "Chili", ingredients }],
    ["a fraction over 1", "POST", "/api/preps/chili001/portions", { id: "portion01", fraction: 1.5, entryId: null, eatenAt: NOW }],
    ["a fraction of 0", "POST", "/api/preps/chili001/portions", { id: "portion01", fraction: 0, entryId: null, eatenAt: NOW }],
    ["a fraction too small to count", "POST", "/api/preps/chili001/portions", { id: "portion01", fraction: 1e-7, entryId: null, eatenAt: NOW }],
    ["a bad portion ID", "POST", "/api/preps/chili001/portions", { id: "x", fraction: 0.5, entryId: null, eatenAt: NOW }],
    ["no time", "POST", "/api/preps/chili001/portions", { id: "portion01", fraction: 0.5, entryId: null }],
    ["a body that is not JSON", "PATCH", "/api/preps/chili001", "{"],
  ])("refuses %s", async (_name, method, path, body) => {
    expect((await call(method, path, body)).status).toBe(400);
  });

  describe("request bodies", () => {
    /** A body of `chunks` pieces of `size` bytes, counting how many were read. */
    function streamed(chunks: number, size = 16 * 1024) {
      const state = { pulled: 0 };
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (state.pulled++ >= chunks) return c.close();
          c.enqueue(new Uint8Array(size).fill(0x20));
        },
      });
      return { body, state };
    }
    const send = (body: BodyInit, headers: Record<string, string> = {}) =>
      handle(
        new Request("https://food-index.froussios.com/api/preps/chili002", {
          method: "PUT",
          headers: { Authorization: `Bearer ${idToken()}`, "Content-Type": "application/json", ...headers },
          body,
          duplex: "half",
        } as RequestInit),
        env,
        deps(),
      );

    it("refuses a body that says it is too large without reading it", async () => {
      const { body, state } = streamed(100);
      expect((await send(body, { "Content-Length": String(MAX_BODY + 1) })).status).toBe(413);
      expect(state.pulled).toBeLessThanOrEqual(1);
    });

    it("stops reading a body with no length once it is too large", async () => {
      const { body, state } = streamed(1000);
      expect((await send(body)).status).toBe(413);
      expect(state.pulled * 16 * 1024).toBeLessThan(MAX_BODY + 3 * 16 * 1024);
    });

    it("counts bytes, not characters", async () => {
      const padding = "€".repeat(Math.ceil(MAX_BODY / 3)); // under MAX_BODY characters, over it in bytes
      expect(padding.length).toBeLessThan(MAX_BODY);
      expect((await call("PUT", "/api/preps/chili002", { name: "Chili", ingredients, padding })).status).toBe(413);
    });

    it("refuses a body that is not UTF-8", async () => {
      expect((await send(new Uint8Array([0x7b, 0xff, 0x7d]))).status).toBe(400);
    });

    it("accepts the largest valid prep, every field at its limit in 3-byte characters", async () => {
      const n = 1234567.8901234567;
      const widest = {
        ref: { source: "ausnut", id: "€".repeat(MAX_FOOD_ID) },
        label: "€".repeat(MAX_LABEL),
        quantity: n,
        unit: "€".repeat(MAX_UNIT),
        profile: { energyKcal: n, nutrients: Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, n])) },
      };
      const body = { name: "€".repeat(MAX_NAME), ingredients: Array(MAX_INGREDIENTS).fill(widest) };
      expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(MAX_BODY * 0.8); // the limit is not far above it
      expect((await call("PUT", "/api/preps/chili002", body)).status).toBe(204);
    });
  });

  describe("storage cap", () => {
    const big = Array.from({ length: MAX_INGREDIENTS }, (_, i) => ({
      ref: { source: "off", id: `93000000${i}` },
      label: `${"Long product name ".repeat(15)}${i}`,
      quantity: 100,
      unit: "g",
      profile: { energyKcal: 100, nutrients: { protein: 1 } },
    }));
    /** What a row counts for, as the store measures it. */
    const size = (name: string, ings: unknown) => Buffer.byteLength(name) + Buffer.byteLength(JSON.stringify(ings)) + ROW_OVERHEAD;
    const mealId = (n: number) => `meal${String(n).padStart(4, "0")}`;

    /** Fills alice's space with big meals, next to her chili; returns how many fit. */
    async function fill(): Promise<number> {
      let used = size("Chili", ingredients);
      let n = 0;
      while (used + size(`Meal ${n}`, big) <= MAX_USER_BYTES) {
        expect((await call("PUT", `/api/meals/${mealId(n)}`, { name: `Meal ${n}`, ingredients: big })).status).toBe(204);
        used += size(`Meal ${n}`, big);
        n++;
      }
      return n;
    }

    it("refuses a new meal or prep once the user's preps and meals together would be over the cap", async () => {
      const n = await fill();
      expect(n).toBeGreaterThan(10);
      const refused = await call("PUT", `/api/meals/${mealId(n)}`, { name: `Meal ${n}`, ingredients: big });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ limit: MAX_USER_BYTES, error: expect.stringContaining("no room") });
      expect((await call("PUT", "/api/preps/chili009", { name: "Chili", ingredients: big })).status).toBe(409);
      // Nothing was half-saved.
      expect((await call("GET", "/api/meals")).body!["meals"]).toHaveLength(n);
      expect(await preps()).toHaveLength(1);
    });

    it("counts each user's rows only for that user", async () => {
      await fill();
      expect((await call("PUT", "/api/meals/bowl0001", { name: "Bowl", ingredients: big }, { user: "bob" })).status).toBe(204);
    });

    it("still lets a full user replace a row without growing it, or shrink one, but not grow one", async () => {
      await fill();
      expect((await call("PUT", `/api/meals/${mealId(0)}`, { name: "Meal 0", ingredients: big })).status).toBe(204);
      expect((await call("PUT", "/api/preps/chili001", { name: "Chili", ingredients: big })).status).toBe(409);
      expect((await preps())[0]!.ingredients).toEqual(ingredients);
      expect((await call("PUT", `/api/meals/${mealId(1)}`, { name: "Small", ingredients })).status).toBe(204);
      // Shrinking that meal freed enough for the chili to grow.
      expect((await call("PUT", "/api/preps/chili001", { name: "Chili", ingredients: big })).status).toBe(204);
    });

    it("makes room again when a meal is deleted", async () => {
      const n = await fill();
      expect((await call("PUT", `/api/meals/${mealId(n)}`, { name: `Meal ${n}`, ingredients: big })).status).toBe(409);
      expect((await call("DELETE", `/api/meals/${mealId(0)}`)).status).toBe(204);
      expect((await call("PUT", `/api/meals/${mealId(n)}`, { name: `Meal ${n}`, ingredients: big })).status).toBe(204);
    });
  });

  describe("saved meals", () => {
    const meals = async (user = "alice") => ((await call("GET", "/api/meals", undefined, { user })).body!["meals"] as SavedMeal[]);

    it("stores a meal, replaces it, and deletes it", async () => {
      expect(await meals()).toEqual([]);
      expect((await call("PUT", "/api/meals/bowl0001", { name: " Burrito bowl ", ingredients })).status).toBe(204);
      expect(await meals()).toEqual([{ id: "bowl0001", name: "Burrito bowl", ingredients, createdAt: NOW, updatedAt: NOW }]);
      now += 1000;
      expect((await call("PUT", "/api/meals/bowl0001", { name: "Bowl", ingredients: ingredients.slice(0, 1) })).status).toBe(204);
      expect(await meals()).toMatchObject([{ name: "Bowl", ingredients: ingredients.slice(0, 1), createdAt: NOW, updatedAt: NOW + 1000 }]);
      expect((await call("DELETE", "/api/meals/bowl0001")).status).toBe(204);
      expect(await meals()).toEqual([]);
      // Deleting one that is gone is not an error, so a retry after a lost answer works.
      expect((await call("DELETE", "/api/meals/bowl0001")).status).toBe(204);
    });

    it("keeps each user's meals apart, and from their preps", async () => {
      await call("PUT", "/api/meals/bowl0001", { name: "Bowl", ingredients });
      expect(await meals("bob")).toEqual([]);
      await call("DELETE", "/api/meals/bowl0001", undefined, { user: "bob" });
      expect(await meals()).toHaveLength(1);
      expect((await preps()).map((p) => p.id)).toEqual(["chili001"]);
    });

    it("refuses requests without a valid ID token", async () => {
      expect((await call("GET", "/api/meals", undefined, { token: null })).status).toBe(401);
    });

    it.each([
      ["no name", { ingredients }],
      ["no ingredients", { name: "Bowl", ingredients: [] }],
      ["a meal prep as an ingredient", { name: "Bowl", ingredients: [{ ...ingredients[0], ref: { source: "prep", id: "chili001" } }] }],
      ["a saved meal as an ingredient", { name: "Bowl", ingredients: [{ ...ingredients[0], ref: { source: "meal", id: "bowl0002" } }] }],
    ])("refuses a meal with %s", async (_name, body) => {
      const res = await call("PUT", "/api/meals/bowl0001", body);
      expect(res.status).toBe(400);
      expect(String(res.body!["error"])).toMatch(/meal|Ingredient/);
    });

    it("refuses a bad meal ID", async () => {
      expect((await call("PUT", "/api/meals/BAD!", { name: "Bowl", ingredients })).status).toBe(400);
      expect((await call("PATCH", "/api/meals/bowl0001", { name: "Bowl" })).status).toBe(404);
    });
  });

  describe("quick notes", () => {
    const notes = async (user = "alice") => ((await call("GET", "/api/notes", undefined, { user })).body!["notes"] as QuickNote[]);
    const photo = (size = 100) => `data:image/jpeg;base64,${"A".repeat(size - "data:image/jpeg;base64,".length)}`;

    it("stores a note, lists it without its photo, returns the photo on its own, and deletes it", async () => {
      expect(await notes()).toEqual([]);
      const pic = photo();
      expect((await call("PUT", "/api/notes/note0001", { text: " half a ham sandwich ", photo: pic, time: NOW - 60_000, mealType: "LUNCH" })).status).toBe(204);
      expect(await notes()).toEqual([{ id: "note0001", text: "half a ham sandwich", time: NOW - 60_000, mealType: "LUNCH", hasPhoto: true, createdAt: NOW }]);
      expect((await call("GET", "/api/notes/note0001/photo")).body).toEqual({ photo: pic });
      expect((await call("DELETE", "/api/notes/note0001")).status).toBe(204);
      expect(await notes()).toEqual([]);
      expect((await call("GET", "/api/notes/note0001/photo")).status).toBe(404);
      expect((await call("DELETE", "/api/notes/note0001")).status).toBe(204);
    });

    it("keeps a note with text only, lists notes oldest first, and brings a deleted one back", async () => {
      await call("PUT", "/api/notes/note0002", { text: "2 biscuits", photo: null, time: NOW, mealType: null });
      await call("PUT", "/api/notes/note0001", { text: "flat white", time: NOW - 1000 });
      expect((await notes()).map((n) => [n.id, n.hasPhoto, n.mealType])).toEqual([["note0001", false, null], ["note0002", false, null]]);
      expect((await call("GET", "/api/notes/note0001/photo")).body).toEqual({ photo: null });
      await call("DELETE", "/api/notes/note0002");
      expect((await call("PUT", "/api/notes/note0002", { text: "2 biscuits", photo: null, time: NOW, mealType: null })).status).toBe(204);
      expect(await notes()).toHaveLength(2);
    });

    it("keeps each user's notes apart", async () => {
      await call("PUT", "/api/notes/note0001", { text: "flat white", time: NOW });
      expect(await notes("bob")).toEqual([]);
      expect((await call("GET", "/api/notes/note0001/photo", undefined, { user: "bob" })).status).toBe(404);
      await call("DELETE", "/api/notes/note0001", undefined, { user: "bob" });
      expect(await notes()).toHaveLength(1);
    });

    it("refuses requests without a valid ID token", async () => {
      expect((await call("GET", "/api/notes", undefined, { token: null })).status).toBe(401);
      expect((await call("PUT", "/api/notes/note0001", { text: "x", time: NOW }, { token: null })).status).toBe(401);
    });

    it.each([
      ["nothing in it", { text: " ", photo: null, time: NOW }],
      ["no text field", { photo: photo(), time: NOW }],
      ["text that is too long", { text: "x".repeat(MAX_NOTE_TEXT + 1), time: NOW }],
      ["a photo that is not a JPEG data URL", { text: "", photo: "data:image/png;base64,AAAA", time: NOW }],
      ["a photo that is a link", { text: "", photo: "https://example.com/a.jpg", time: NOW }],
      ["a photo that is too big", { text: "", photo: photo(MAX_NOTE_PHOTO + 4), time: NOW }],
      ["no time", { text: "x" }],
      ["a meal the form doesn't offer", { text: "x", time: NOW, mealType: "ANYTIME" }],
    ])("refuses a note with %s", async (_name, body) => {
      expect((await call("PUT", "/api/notes/note0001", body)).status).toBe(400);
    });

    it("refuses a bad note ID", async () => {
      expect((await call("PUT", "/api/notes/BAD!", { text: "x", time: NOW })).status).toBe(400);
      expect((await call("GET", "/api/notes/BAD!/photo")).status).toBe(400);
    });

    it("accepts the largest valid note, and refuses a larger body", async () => {
      const largest = { text: "€".repeat(MAX_NOTE_TEXT), photo: photo(MAX_NOTE_PHOTO), time: NOW, mealType: "DINNER" };
      expect(new TextEncoder().encode(JSON.stringify(largest)).length).toBeLessThanOrEqual(MAX_NOTE_BODY);
      expect((await call("PUT", "/api/notes/note0001", largest)).status).toBe(204);
      expect((await call("PUT", "/api/notes/note0002", JSON.stringify({ ...largest, pad: "x".repeat(MAX_NOTE_BODY) }))).status).toBe(413);
      // Other routes keep their own, smaller limit.
      expect(MAX_BODY).toBeLessThan(MAX_NOTE_BODY);
    });

    it("refuses a new note once the user's notes would be over their cap, apart from recipes", async () => {
      const pic = photo(MAX_NOTE_PHOTO);
      const fits = Math.floor(MAX_NOTE_BYTES / (MAX_NOTE_PHOTO + ROW_OVERHEAD));
      for (let i = 0; i < fits; i++) expect((await call("PUT", `/api/notes/note${String(i).padStart(4, "0")}`, { text: "", photo: pic, time: NOW })).status).toBe(204);
      const over = await call("PUT", "/api/notes/note9999", { text: "", photo: pic, time: NOW });
      expect(over.status).toBe(409);
      expect(over.body!["error"]).toMatch(/quick notes/);
      // Replacing one without growing it still works, and a recipe can still be saved.
      expect((await call("PUT", "/api/notes/note0000", { text: "", photo: pic, time: NOW + 1 })).status).toBe(204);
      expect((await call("PUT", "/api/meals/bowl0001", { name: "Bowl", ingredients })).status).toBe(204);
      expect((await call("PUT", "/api/notes/note9999", { text: "", photo: pic, time: NOW }, { user: "bob" })).status).toBe(204);
    });
  });

  describe("which days count (DR-66)", () => {
    const days = async (user = "alice") => (await call("GET", "/api/days", undefined, { user })).body!["days"];

    it("keeps the user's word on a day, changes it, and goes back to the rule", async () => {
      expect(await days()).toEqual([]);
      expect((await call("PUT", "/api/days/2026-12-13", { counts: true })).status).toBe(204);
      expect((await call("PUT", "/api/days/2026-12-07", { counts: false })).status).toBe(204);
      expect(await days()).toEqual([{ day: "2026-12-07", counts: false }, { day: "2026-12-13", counts: true }]);
      expect((await call("PUT", "/api/days/2026-12-13", { counts: false })).status).toBe(204);
      expect(await days()).toEqual([{ day: "2026-12-07", counts: false }, { day: "2026-12-13", counts: false }]);
      expect((await call("DELETE", "/api/days/2026-12-13")).status).toBe(204);
      expect((await call("DELETE", "/api/days/2026-12-13")).status).toBe(204);
      expect(await days()).toEqual([{ day: "2026-12-07", counts: false }]);
    });

    it("keeps each user's days apart, and refuses requests without a valid ID token", async () => {
      await call("PUT", "/api/days/2026-12-13", { counts: true });
      expect(await days("bob")).toEqual([]);
      await call("DELETE", "/api/days/2026-12-13", undefined, { user: "bob" });
      expect(await days()).toHaveLength(1);
      expect((await call("GET", "/api/days", undefined, { token: null })).status).toBe(401);
      expect((await call("PUT", "/api/days/2026-12-13", { counts: true }, { token: null })).status).toBe(401);
    });

    it.each(["2026-13-01", "2026-02-30", "20261213", "today", "2026-12-1"])("refuses the day %s", async (day) => {
      expect((await call("PUT", `/api/days/${day}`, { counts: true })).status).toBe(400);
    });

    it("refuses a body that doesn't say whether the day counts", async () => {
      expect((await call("PUT", "/api/days/2026-12-13", {})).status).toBe(400);
      expect((await call("PUT", "/api/days/2026-12-13", { counts: "yes" })).status).toBe(400);
    });

    it("refuses a new day past the cap, but still changes one it has", async () => {
      const day = (i: number) => new Date(Date.UTC(2000, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      for (let i = 0; i < MAX_DAY_CHOICES; i++) expect((await call("PUT", `/api/days/${day(i)}`, { counts: true })).status).toBe(204);
      expect((await call("PUT", `/api/days/${day(MAX_DAY_CHOICES)}`, { counts: true })).status).toBe(409);
      expect((await call("PUT", `/api/days/${day(0)}`, { counts: false })).status).toBe(204);
    }, 60_000);
  });

  it("answers 404 for anything else", async () => {
    expect((await call("GET", "/api/users")).status).toBe(404);
    expect((await call("DELETE", "/api/preps/chili001")).status).toBe(404);
  });
});

describe("GoogleKeys when Google's keys can't be fetched", () => {
  it("keeps using the keys it has, and waits before trying again", async () => {
    let now = NOW;
    let calls = 0;
    let up = true;
    const fetchKeys = (async () => {
      calls++;
      if (!up) throw new TypeError("network down");
      return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "Cache-Control": "max-age=60" } });
    }) as typeof fetch;
    const g = new GoogleKeys(fetchKeys, () => now);
    expect(await g.lookup("k1")).toBeDefined();
    up = false;
    now += 120_000;
    expect(await g.lookup("k1")).toBeDefined();
    expect(await g.lookup("k1")).toBeDefined();
    expect(calls).toBe(2);
    await expect(g.lookup("k2")).resolves.toBeUndefined();
    now += 61_000;
    await expect(g.lookup("k2")).rejects.toThrow("network down");
  });
});
