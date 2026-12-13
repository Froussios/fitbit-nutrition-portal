/**
 * Time-zone arithmetic for the diary's owner, done with Intl. A Worker runs in UTC, so the app's helpers that read the
 * local zone (utcOffsetDuration, onCivilDate) would put every entry on UTC time. The zone comes from the person's
 * browser when they connect Claude, and is kept with the grant.
 */

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, f);
  }
  return f;
}

/** Whether `zone` is an IANA time zone this runtime knows. */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || zone.length === 0 || zone.length > 64) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

export interface WallClock {
  readonly day: string;
  readonly hours: number;
  readonly minutes: number;
  readonly seconds: number;
}

/** The wall clock in `zone` at `at`. */
export function wallClock(at: Date, zone: string): WallClock {
  const parts: Record<string, string> = {};
  for (const p of formatter(zone).formatToParts(at)) parts[p.type] = p.value;
  return {
    day: `${parts["year"]}-${parts["month"]}-${parts["day"]}`,
    hours: Number(parts["hour"]),
    minutes: Number(parts["minute"]),
    seconds: Number(parts["second"]),
  };
}

/** The zone's offset from UTC at `at`, in whole seconds (east positive). */
export function offsetSeconds(at: Date, zone: string): number {
  const c = wallClock(at, zone);
  const [y, m, d] = c.day.split("-").map(Number) as [number, number, number];
  const asUtc = Date.UTC(y, m - 1, d, c.hours, c.minutes, c.seconds);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 1000);
}

/** The offset as the API's duration string ("39600s"). */
export function offsetDuration(at: Date, zone: string): string {
  const s = offsetSeconds(at, zone);
  return `${s === 0 ? 0 : s}s`;
}

/** Today's date in `zone`, YYYY-MM-DD. */
export function todayIn(zone: string, now: Date = new Date()): string {
  return wallClock(now, zone).day;
}

/**
 * The moment that reads `hours:minutes:seconds` on `day` in `zone`. A time skipped by a clock change moves forward with
 * it; a time that happens twice is the first of the two.
 */
export function zonedInstant(day: string, hours: number, minutes: number, seconds: number, zone: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d, hours, minutes, seconds);
  // Two passes settle it, as an offset can only change once near a given moment.
  let guess = naive - offsetSeconds(new Date(naive), zone) * 1000;
  guess = naive - offsetSeconds(new Date(guess), zone) * 1000;
  const early = naive - offsetSeconds(new Date(guess - 3 * 3600_000), zone) * 1000;
  // The earlier reading of a repeated hour, when it also reads right.
  if (early < guess && sameClock(new Date(early), day, hours, minutes, zone)) return new Date(early);
  return new Date(guess);
}

function sameClock(at: Date, day: string, hours: number, minutes: number, zone: string): boolean {
  const c = wallClock(at, zone);
  return c.day === day && c.hours === hours && c.minutes === minutes;
}

/** "HH:MM" from a wall clock. */
export function clockText(c: Pick<WallClock, "hours" | "minutes">): string {
  return `${pad(c.hours)}:${pad(c.minutes)}`;
}
