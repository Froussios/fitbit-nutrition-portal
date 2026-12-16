import type { DailyRollUpResponse, DailyRollupDataPoint, DataPoint, Identity, ListDataPointsResponse, Operation } from "./types";
import { addCivilDays, civilDate, civilDateOf, civilDateTime, nutritionDayFilter, nutritionDaysFilter } from "../core/time";
import { describeError, logger, truncate } from "../debug/log";

const log = logger("health-api");

export const HEALTH_API_BASE = "https://health.googleapis.com/v4";

export class HealthApiError extends Error {
  override name = "HealthApiError";
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly status?: string,
    readonly reasons: readonly string[] = [],
  ) {
    super(message);
  }

  /** The user has not signed in to the Google Health app yet (see docs/ARCHITECTURE.md). */
  get accountNotLinked(): boolean {
    return this.reasons.includes("ACCOUNT_NOT_LINKED") || /ACCOUNT_NOT_LINKED/.test(this.message);
  }

  /** The request got no answer: no connection, a CORS failure or a timeout. A write may still have arrived. */
  get connectionFailed(): boolean {
    return this.status === "NETWORK" || this.status === "TIMEOUT";
  }
}

export type TokenProvider = (opts?: { forceRefresh?: boolean }) => Promise<string>;

type Query = Record<string, string | number | undefined>;

export interface ListOptions {
  /** Requested page size; the server may return fewer. */
  readonly pageSize?: number;
  /** Stop after this many pages even if more remain. */
  readonly maxPages?: number;
  /** Stop as soon as this returns true for the items fetched so far. */
  readonly stopWhen?: (items: readonly DataPoint[]) => boolean;
}

/**
 * Minimal browser client for the Google Health API.
 * The API sends CORS headers for any origin, so no proxy is needed.
 */
export class HealthClient {
  /** Told after each request whether it got an answer. Any HTTP response counts, even an error. */
  onRequestDone?: (answered: boolean) => void;

  constructor(
    private readonly getToken: TokenProvider,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
    private readonly base: string = HEALTH_API_BASE,
    /** Covers the whole request, including reading the response body. */
    private readonly timeoutMs = 20_000,
  ) {}

  getIdentity(): Promise<Identity> {
    return this.request("GET", "users/me/identity");
  }

  /** All nutrition-log data points whose local start time falls on `date` (YYYY-MM-DD). */
  async listNutritionLogs(date: string): Promise<DataPoint[]> {
    return this.listAll("users/me/dataTypes/nutrition-log/dataPoints", { filter: nutritionDayFilter(date) });
  }

  /** Every nutrition log from civil date `first` to `last` (YYYY-MM-DD, both included), in one listing. */
  async listNutritionLogsBetween(first: string, last: string): Promise<DataPoint[]> {
    return this.listAll("users/me/dataTypes/nutrition-log/dataPoints", { filter: nutritionDaysFilter(first, last) });
  }

  /**
   * The newest nutrition logs this app wrote, newest first, in one request: however far
   * back `count` entries reach. Only this app's entries say which food they were.
   */
  listOwnRecentNutritionLogs(count: number): Promise<DataPoint[]> {
    return this.listAll("users/me/dataTypes/nutrition-log/dataPoints", { dataSourceFamily: "users/me/dataSourceFamilies/self-sources" }, { pageSize: count, stopWhen: () => true });
  }

  /**
   * Calories burnt (resting and active, from every source) on each civil day from `first` to `last`, both included,
   * keyed by YYYY-MM-DD. With `until`, the last day stops at that moment's local clock time instead of its end: what
   * was burnt so far today. A day with nothing recorded is left out. Needs the activity read scope (DR-46).
   * `total-calories` can only be rolled up, not listed, and over at most 14 days.
   */
  dailyCaloriesBurnt(first: string, last: string, until?: Date): Promise<Map<string, number>> {
    // No one burns nothing in a day: 0 is a day without data.
    return this.dailyKcal("total-calories", (p) => p.totalCalories?.kcalSum, first, last, until, (kcal) => kcal > 0);
  }

  /**
   * The active share of the calories burnt (energy burnt by activity, without the basal metabolic rate) on each civil
   * day from `first` to `last`, as `dailyCaloriesBurnt` gives the total; total − active is the BMR's share (DR-62).
   * A quiet day can burn nothing active, so 0 is kept.
   */
  dailyActiveCaloriesBurnt(first: string, last: string, until?: Date): Promise<Map<string, number>> {
    return this.dailyKcal("active-energy-burned", (p) => p.activeEnergyBurned?.kcalSum, first, last, until, (kcal) => kcal >= 0);
  }

  /**
   * The active calories burnt in each local clock hour from `start` (a local midnight) to `end`, keyed by civil date,
   * each day an array by hour (0–23) with a gap for an hour that has no data (DR-63). From a physical-time roll-up in
   * one-hour windows; at most 90 days.
   */
  async hourlyActiveCaloriesBurnt(start: Date, end: Date): Promise<Map<string, (number | undefined)[]>> {
    const out = new Map<string, (number | undefined)[]>();
    let pageToken: string | undefined;
    do {
      const page: DailyRollUpResponse = await this.request("POST", "users/me/dataTypes/active-energy-burned/dataPoints:rollUp", {
        body: { range: { startTime: start.toISOString(), endTime: end.toISOString() }, windowSize: "3600s", ...(pageToken ? { pageToken } : {}) },
      });
      for (const point of page.rollupDataPoints ?? []) {
        const kcal = point.activeEnergyBurned?.kcalSum;
        if (!point.startTime || kcal === undefined) continue;
        const at = new Date(point.startTime);
        const day = civilDate(at);
        const hours = out.get(day) ?? [];
        // A clock change can give a local hour twice: both count.
        hours[at.getHours()] = (hours[at.getHours()] ?? 0) + kcal;
        out.set(day, hours);
      }
      pageToken = page.nextPageToken || undefined;
    } while (pageToken);
    return out;
  }

  private async dailyKcal(
    dataType: string,
    value: (point: DailyRollupDataPoint) => number | undefined,
    first: string,
    last: string,
    until: Date | undefined,
    keep: (kcal: number) => boolean,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const range = { start: civilDateTime(first), end: until ? civilDateTime(last, until) : civilDateTime(addCivilDays(last, 1)) };
    let pageToken: string | undefined;
    do {
      const page: DailyRollUpResponse = await this.request("POST", `users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`, {
        body: { range, windowSizeDays: 1, ...(pageToken ? { pageToken } : {}) },
      });
      for (const point of page.rollupDataPoints ?? []) {
        const kcal = value(point);
        if (point.civilStartTime && kcal !== undefined && keep(kcal)) out.set(civilDateOf(point.civilStartTime), kcal);
      }
      pageToken = page.nextPageToken || undefined;
    } while (pageToken);
    return out;
  }

  createNutritionLog(point: DataPoint): Promise<Operation> {
    return this.request("POST", "users/me/dataTypes/nutrition-log/dataPoints", { body: point });
  }

  /** Deletes are only possible through batchDelete; a plain DELETE returns 404. */
  deleteNutritionLogs(names: readonly string[]): Promise<Operation> {
    return this.request("POST", "users/me/dataTypes/nutrition-log/dataPoints:batchDelete", { body: { names } });
  }

  /**
   * Google's food measurement units. This is the whole shared catalogue
   * (thousands of units, about 25 per page), so callers should stop early.
   */
  listFoodMeasurementUnits(opts: ListOptions = {}): Promise<DataPoint[]> {
    return this.listAll("users/me/dataTypes/food-measurement-unit/dataPoints", {}, { pageSize: 1000, ...opts });
  }

  private async listAll(path: string, query: Query, opts: ListOptions = {}): Promise<DataPoint[]> {
    const out: DataPoint[] = [];
    let pageToken: string | undefined;
    let pages = 0;
    do {
      const page: ListDataPointsResponse = await this.request("GET", path, {
        query: { ...query, pageSize: opts.pageSize, pageToken },
      });
      out.push(...(page.dataPoints ?? []));
      pages++;
      pageToken = page.nextPageToken || undefined;
      if (pageToken && opts.stopWhen?.(out)) {
        log.debug(`${path}: stopped after ${pages} page(s), ${out.length} items: found what was needed`);
        break;
      }
      if (pageToken && opts.maxPages !== undefined && pages >= opts.maxPages) {
        log.warn(`${path}: stopped at the limit of ${opts.maxPages} page(s), ${out.length} items; more remain`);
        break;
      }
    } while (pageToken);
    return out;
  }

  private async request<T>(method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
    const url = new URL(`${this.base}/${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }

    const call = `${method} ${path}`;
    const query = Object.fromEntries(url.searchParams);
    const details = {
      ...(Object.keys(query).length ? { query } : {}),
      ...(opts.body !== undefined ? { body: opts.body } : {}),
    };
    log.debug(`→ ${call}`, Object.keys(details).length ? details : undefined);
    const started = performance.now();

    // One deadline for the whole exchange, including reading the body.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const send = (token: string) => {
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (opts.body !== undefined) headers["Content-Type"] = "application/json";
      return this.fetchImpl(url, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: controller.signal,
      });
    };

    let res: Response;
    let text: string;
    try {
      res = await send(await this.getToken());
      if (res.status === 401) {
        log.warn(`${call}: 401, the access token was rejected`, { body: truncate(await res.text()) });
        // Ask the provider for a fresh token. The current popup sign-in cannot refresh
        // silently and throws SignInRequiredError (the UI then asks for a click); a
        // refresh-token provider (milestone M3) would return a new token, and we retry once.
        res = await send(await this.getToken({ forceRefresh: true }));
      }
      text = await res.text();
    } catch (e) {
      const ms = Math.round(performance.now() - started);
      const error = controller.signal.aborted
        ? new HealthApiError(`Google Health did not answer within ${this.timeoutMs / 1000} s (${call}).`, 0, "TIMEOUT")
        : e instanceof TypeError
          ? // fetch rejects with a bare TypeError on network and CORS failures.
            new HealthApiError(`Could not reach Google Health (${e.message}; ${call}).`, 0, "NETWORK")
          : e;
      log.error(`✗ ${call} failed after ${ms} ms`, describeError(error));
      if (error instanceof HealthApiError) this.onRequestDone?.(false);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    const ms = Math.round(performance.now() - started);
    this.onRequestDone?.(true);

    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      log.error(`✗ ${call}: HTTP ${res.status} in ${ms} ms, response is not JSON`, { contentType: res.headers.get("content-type"), body: truncate(text) });
      // Proxies and some Google front ends answer errors with HTML.
      if (!res.ok) throw new HealthApiError(`HTTP ${res.status} from ${call}: ${text.slice(0, 200)}`, res.status);
      throw new HealthApiError(`Unreadable response from ${call}`, res.status);
    }
    if (!res.ok) {
      log.error(`✗ ${call}: HTTP ${res.status} in ${ms} ms`, json);
      throw toError(res.status, json, call);
    }
    log.info(`← ${call}: HTTP ${res.status} in ${ms} ms`, summarize(json));
    return json as T;
  }
}

/** Keeps successful responses readable in the log: counts for lists, the full object otherwise. */
function summarize(json: unknown): unknown {
  const page = json as { dataPoints?: unknown[]; rollupDataPoints?: unknown[]; nextPageToken?: string };
  if (Array.isArray(page.rollupDataPoints)) {
    return { rollupDataPoints: page.rollupDataPoints.length, nextPageToken: page.nextPageToken || undefined, first: page.rollupDataPoints[0] };
  }
  if (Array.isArray(page.dataPoints)) {
    return { dataPoints: page.dataPoints.length, nextPageToken: page.nextPageToken || undefined, first: page.dataPoints[0] };
  }
  return json;
}


function toError(httpStatus: number, json: unknown, call: string): HealthApiError {
  const err = (json as { error?: { message?: string; status?: string; details?: { reason?: string }[] } }).error;
  const reasons = (err?.details ?? []).flatMap((d) => (d.reason ? [d.reason] : []));
  const code = [err?.status, ...reasons].filter(Boolean).join(", ");
  const message = `${err?.message ?? "Request failed"} (HTTP ${httpStatus}${code ? `, ${code}` : ""}; ${call})`;
  return new HealthApiError(message, httpStatus, err?.status, reasons);
}
