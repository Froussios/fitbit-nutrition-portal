import { describe, expect, it } from "vitest";
import { HealthApiError, HealthClient } from "../src/health/client";

const token = async () => "tok";
const respond = (status: number, body: string): typeof fetch => async () => new Response(body, { status });

describe("HealthClient errors", () => {
  it("includes the HTTP status, Google status and reason in the message", async () => {
    const body = JSON.stringify({
      error: { code: 403, message: "Google Health API has not been used in project 123", status: "PERMISSION_DENIED", details: [{ reason: "SERVICE_DISABLED" }] },
    });
    const err = await new HealthClient(token, respond(403, body)).getIdentity().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HealthApiError);
    expect((err as Error).message).toBe(
      "Google Health API has not been used in project 123 (HTTP 403, PERMISSION_DENIED, SERVICE_DISABLED; GET users/me/identity)",
    );
  });

  it("recognises ACCOUNT_NOT_LINKED", async () => {
    const body = JSON.stringify({ error: { code: 400, message: "x", status: "FAILED_PRECONDITION", details: [{ reason: "ACCOUNT_NOT_LINKED" }] } });
    const err = (await new HealthClient(token, respond(400, body)).getIdentity().catch((e: unknown) => e)) as HealthApiError;
    expect(err.accountNotLinked).toBe(true);
  });

  it("survives a non-JSON error body", async () => {
    const err = await new HealthClient(token, respond(404, "<html>Not Found</html>")).getIdentity().catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/^HTTP 404 from GET users\/me\/identity: <html>/);
  });

  it("times out instead of hanging", async () => {
    const never: typeof fetch = (_i, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const err = (await new HealthClient(token, never, undefined, 50).getIdentity().catch((e: unknown) => e)) as HealthApiError;
    expect(err.status).toBe("TIMEOUT");
  });

  it("times out when the response body stalls", async () => {
    const stallingBody: typeof fetch = async (_i, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"name":'));
            init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
          },
        }),
        { status: 200 },
      );
    const err = (await new HealthClient(token, stallingBody, undefined, 50).getIdentity().catch((e: unknown) => e)) as HealthApiError;
    expect(err.status).toBe("TIMEOUT");
  });

  it("asks the token provider for a fresh token on 401 and retries once", async () => {
    const tokens: string[] = [];
    const seen: (string | null)[] = [];
    const provider = async (o?: { forceRefresh?: boolean }) => {
      const t = o?.forceRefresh ? "fresh" : "stale";
      tokens.push(t);
      return t;
    };
    const fetchImpl: typeof fetch = async (_i, init) => {
      const auth = new Headers(init?.headers).get("Authorization");
      seen.push(auth);
      return auth === "Bearer fresh" ? new Response('{"name":"users/me/identity"}', { status: 200 }) : new Response("{}", { status: 401 });
    };
    await new HealthClient(provider, fetchImpl).getIdentity();
    expect(tokens).toEqual(["stale", "fresh"]);
    expect(seen).toEqual(["Bearer stale", "Bearer fresh"]);
  });

  it("propagates the provider's sign-in error on 401", async () => {
    class SignIn extends Error {}
    const provider = async (o?: { forceRefresh?: boolean }) => {
      if (o?.forceRefresh) throw new SignIn("sign in");
      return "stale";
    };
    const err = await new HealthClient(provider, respond(401, "{}")).getIdentity().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignIn);
  });

  it("reports network and CORS failures", async () => {
    const fail: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const err = (await new HealthClient(token, fail).getIdentity().catch((e: unknown) => e)) as HealthApiError;
    expect(err.status).toBe("NETWORK");
    expect(err.connectionFailed).toBe(true);
    expect(err.message).toContain("Failed to fetch");
  });
});

describe("HealthClient connection reporting", () => {
  function reports(fetchImpl: typeof fetch, getToken: () => Promise<string> = token, timeoutMs?: number) {
    const seen: boolean[] = [];
    const client = new HealthClient(getToken, fetchImpl, undefined, timeoutMs);
    client.onRequestDone = (answered) => seen.push(answered);
    return { client, seen };
  }

  it("reports an answer for any HTTP response, even an error", async () => {
    const ok = reports(respond(200, "{}"));
    await ok.client.getIdentity();
    expect(ok.seen).toEqual([true]);

    const failed = reports(respond(500, "{}"));
    const err = (await failed.client.getIdentity().catch((e: unknown) => e)) as HealthApiError;
    expect(err.connectionFailed).toBe(false);
    expect(failed.seen).toEqual([true]);
  });

  it("reports no answer when the network fails", async () => {
    const { client, seen } = reports(async () => {
      throw new TypeError("Failed to fetch");
    });
    await client.getIdentity().catch(() => undefined);
    expect(seen).toEqual([false]);
  });

  it("reports no answer on a timeout", async () => {
    const never: typeof fetch = (_i, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const { client, seen } = reports(never, token, 50);
    const err = (await client.getIdentity().catch((e: unknown) => e)) as HealthApiError;
    expect(err.connectionFailed).toBe(true);
    expect(seen).toEqual([false]);
  });

  it("says nothing about the connection when sign-in is needed", async () => {
    const { client, seen } = reports(respond(200, "{}"), async () => {
      throw new Error("sign in");
    });
    await client.getIdentity().catch(() => undefined);
    expect(seen).toEqual([]);
  });
});

describe("HealthClient paging", () => {
  /** A fake catalogue of `total` units served `perPage` at a time; records the requests. */
  function catalogue(total: number, perPage: number, named: Record<number, string>) {
    const requests: URL[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const end = Math.min(start + perPage, total);
      const dataPoints = Array.from({ length: end - start }, (_, i) => ({
        name: `u/${start + i}`,
        foodMeasurementUnit: { displayName: named[start + i] ?? `unit ${start + i}` },
      }));
      return new Response(JSON.stringify({ dataPoints, ...(end < total ? { nextPageToken: String(end) } : {}) }), { status: 200 });
    };
    return { requests, fetchImpl };
  }

  it("asks for large pages and stops as soon as stopWhen is satisfied", async () => {
    const { requests, fetchImpl } = catalogue(500, 25, { 30: "gram", 60: "milliliter" });
    const units = await new HealthClient(token, fetchImpl).listFoodMeasurementUnits({
      stopWhen: (items) => items.some((p) => p.foodMeasurementUnit?.displayName === "milliliter"),
    });
    expect(requests).toHaveLength(3);
    expect(requests[0]!.searchParams.get("pageSize")).toBe("1000");
    expect(units).toHaveLength(75);
  });

  it("stops at maxPages", async () => {
    const { requests, fetchImpl } = catalogue(500, 25, {});
    const units = await new HealthClient(token, fetchImpl).listFoodMeasurementUnits({ maxPages: 4 });
    expect(requests).toHaveLength(4);
    expect(units).toHaveLength(100);
  });

  it("reads every page when nothing limits it", async () => {
    const { requests, fetchImpl } = catalogue(60, 25, {});
    expect(await new HealthClient(token, fetchImpl).listFoodMeasurementUnits()).toHaveLength(60);
    expect(requests).toHaveLength(3);
  });
});

describe("HealthClient.listOwnRecentNutritionLogs", () => {
  it("makes one request for this app's newest entries, however many more there are", async () => {
    const requests: URL[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      requests.push(new URL(String(input)));
      return new Response(JSON.stringify({ dataPoints: [{ name: "a" }, { name: "b" }], nextPageToken: "more" }));
    };
    const points = await new HealthClient(token, fetchImpl).listOwnRecentNutritionLogs(300);
    expect(points).toHaveLength(2);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.pathname).toMatch(/users\/me\/dataTypes\/nutrition-log\/dataPoints$/);
    expect(requests[0]!.searchParams.get("pageSize")).toBe("300");
    expect(requests[0]!.searchParams.get("dataSourceFamily")).toBe("users/me/dataSourceFamilies/self-sources");
    expect(requests[0]!.searchParams.has("filter")).toBe(false);
  });
});

describe("HealthClient.dailyCaloriesBurnt (DR-46)", () => {
  const civil = (year: number, month: number, day: number) => ({ date: { year, month, day }, time: {} });
  const capture = (pages: unknown[]) => {
    const calls: { url: URL; method?: string; body: unknown }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: new URL(String(input)), method: init?.method, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(pages[calls.length - 1] ?? {}), { status: 200 });
    };
    return { calls, client: new HealthClient(token, fetchImpl) };
  };

  it("rolls up whole civil days for a past range, keyed by date, leaving out days without data", async () => {
    const { calls, client } = capture([
      {
        rollupDataPoints: [
          { civilStartTime: civil(2026, 11, 12), totalCalories: { kcalSum: 2410.6 } },
          { civilStartTime: civil(2026, 11, 13), totalCalories: {} },
          { civilStartTime: civil(2026, 11, 14), totalCalories: { kcalSum: 0 } },
          { civilStartTime: civil(2026, 11, 18), totalCalories: { kcalSum: 2205 } },
        ],
      },
    ]);
    const burnt = await client.dailyCaloriesBurnt("2026-11-12", "2026-11-18");
    expect([...burnt]).toEqual([
      ["2026-11-12", 2410.6],
      ["2026-11-18", 2205],
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/v4/users/me/dataTypes/total-calories/dataPoints:dailyRollUp");
    // The end is excluded: midnight after the last day.
    expect(calls[0]!.body).toEqual({ range: { start: civil(2026, 11, 12), end: civil(2026, 11, 19) }, windowSizeDays: 1 });
  });

  it("stops today's window at the local time given, for what was burnt so far", async () => {
    const { calls, client } = capture([{ rollupDataPoints: [] }]);
    await client.dailyCaloriesBurnt("2026-11-13", "2026-11-19", new Date(2026, 10, 19, 14, 5, 30));
    expect((calls[0]!.body as { range: unknown }).range).toEqual({ start: civil(2026, 11, 13), end: { date: { year: 2026, month: 11, day: 19 }, time: { hours: 14, minutes: 5, seconds: 30 } } });
  });

  it("follows page tokens with the same range", async () => {
    const { calls, client } = capture([
      { rollupDataPoints: [{ civilStartTime: civil(2026, 11, 1), totalCalories: { kcalSum: 2000 } }], nextPageToken: "p2" },
      { rollupDataPoints: [{ civilStartTime: civil(2026, 11, 2), totalCalories: { kcalSum: 2100 } }] },
    ]);
    const burnt = await client.dailyCaloriesBurnt("2026-11-01", "2026-11-02");
    expect(burnt.size).toBe(2);
    expect((calls[1]!.body as { pageToken?: string }).pageToken).toBe("p2");
    expect((calls[1]!.body as { range: unknown }).range).toEqual((calls[0]!.body as { range: unknown }).range);
  });
  it("rolls up the active share by local hour for today's projection (DR-64)", async () => {
    const at = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
    const { calls, client } = capture([
      {
        rollupDataPoints: [
          { startTime: at(18, 7), endTime: at(18, 8), activeEnergyBurned: { kcalSum: 120 } },
          { startTime: at(19, 0), endTime: at(19, 1), activeEnergyBurned: { kcalSum: 0 } },
          { startTime: at(19, 9), endTime: at(19, 10), activeEnergyBurned: {} },
        ],
        nextPageToken: "p2",
      },
      { rollupDataPoints: [{ startTime: at(19, 10), endTime: at(19, 11), activeEnergyBurned: { kcalSum: 45.5 } }] },
    ]);
    const start = new Date(2026, 10, 13);
    const end = new Date(2026, 10, 19, 10, 30);
    const hourly = await client.hourlyActiveCaloriesBurnt(start, end);
    expect(hourly.get("2026-11-18")?.[7]).toBe(120);
    expect(hourly.get("2026-11-19")?.[0]).toBe(0);
    expect(hourly.get("2026-11-19")?.[9]).toBeUndefined();
    expect(hourly.get("2026-11-19")?.[10]).toBe(45.5);
    expect(calls[0]!.url.pathname).toBe("/v4/users/me/dataTypes/active-energy-burned/dataPoints:rollUp");
    expect(calls[0]!.body).toEqual({ range: { startTime: start.toISOString(), endTime: end.toISOString() }, windowSize: "3600s" });
    expect((calls[1]!.body as { pageToken?: string }).pageToken).toBe("p2");
  });

  it("adds up a local hour that comes twice, at the end of daylight saving", async () => {
    // Two windows an hour apart that the local clock gives the same hour, whatever this machine's time zone.
    const first = new Date(2026, 3, 5, 2);
    const second = new Date(first.getTime() + 3_600_000);
    const { client } = capture([
      {
        rollupDataPoints: [
          { startTime: first.toISOString(), activeEnergyBurned: { kcalSum: 10 } },
          { startTime: second.toISOString(), activeEnergyBurned: { kcalSum: 15 } },
        ],
      },
    ]);
    const hourly = await client.hourlyActiveCaloriesBurnt(new Date(2026, 3, 5), new Date(2026, 3, 6));
    const day = hourly.get("2026-04-05")!;
    if (second.getHours() === first.getHours()) expect(day[first.getHours()]).toBe(25);
    else expect([day[first.getHours()], day[second.getHours()]]).toEqual([10, 15]);
  });

  it("rolls up the active share the same way, keeping a day with none (DR-62)", async () => {
    const { calls, client } = capture([
      {
        rollupDataPoints: [
          { civilStartTime: civil(2026, 11, 18), activeEnergyBurned: { kcalSum: 612.5 } },
          { civilStartTime: civil(2026, 11, 19), activeEnergyBurned: { kcalSum: 0 } },
          { civilStartTime: civil(2026, 11, 17), activeEnergyBurned: {} },
        ],
      },
    ]);
    const active = await client.dailyActiveCaloriesBurnt("2026-11-17", "2026-11-19");
    expect([...active]).toEqual([
      ["2026-11-18", 612.5],
      ["2026-11-19", 0],
    ]);
    expect(calls[0]!.url.pathname).toBe("/v4/users/me/dataTypes/active-energy-burned/dataPoints:dailyRollUp");
  });
});
