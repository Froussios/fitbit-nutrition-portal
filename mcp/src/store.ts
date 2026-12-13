/**
 * This Worker's own records, kept in the OAuth library's KV namespace under prefixes the library doesn't use:
 * who owns each Claude client, Google's unit IDs, and a log of what Claude wrote.
 */

import type { KvStore } from "./env";

const DAY_S = 24 * 3600;
/** How long the log of Claude's writes keeps each record. */
export const WRITE_LOG_TTL_S = 180 * DAY_S;
const UNITS_TTL_S = 30 * DAY_S;
/** Makes newer records list first: KV lists keys in order. */
const NEWEST_FIRST = 10 ** 13;

/** The Google account that made a Claude client on the setup page. Only that account can connect through it. */
export async function clientOwner(kv: KvStore, clientId: string): Promise<string | undefined> {
  return (await kv.get(`owner:${clientId}`)) ?? undefined;
}

export async function setClientOwner(kv: KvStore, clientId: string, sub: string): Promise<void> {
  await kv.put(`owner:${clientId}`, sub);
  await kv.put(`clients:${sub}:${clientId}`, String(Date.now()));
}

export async function forgetClient(kv: KvStore, clientId: string, sub: string): Promise<void> {
  await kv.delete(`owner:${clientId}`);
  await kv.delete(`clients:${sub}:${clientId}`);
}

/** The Claude clients an account made, oldest first, with when. */
export async function clientsOf(kv: KvStore, sub: string): Promise<{ clientId: string; createdAt: number }[]> {
  const prefix = `clients:${sub}:`;
  const { keys } = await kv.list({ prefix, limit: 100 });
  const out = await Promise.all(keys.map(async (k) => ({ clientId: k.name.slice(prefix.length), createdAt: Number((await kv.get(k.name)) ?? 0) })));
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/** Google's IDs for the gram and millilitre units, which a serving needs. The same for everyone, but read per account. */
export interface ServingUnitIds {
  readonly g?: string;
  readonly ml?: string;
}

export async function cachedServingUnits(kv: KvStore, sub: string): Promise<ServingUnitIds | undefined> {
  const raw = await kv.get(`units:${sub}`);
  if (!raw) return undefined;
  try {
    const u = JSON.parse(raw) as ServingUnitIds;
    return u.g && u.ml ? u : undefined;
  } catch {
    return undefined;
  }
}

export async function cacheServingUnits(kv: KvStore, sub: string, units: ServingUnitIds): Promise<void> {
  if (units.g && units.ml) await kv.put(`units:${sub}`, JSON.stringify(units), { expirationTtl: UNITS_TTL_S });
}

/** One write Claude made, as the setup page lists it. */
export interface WriteRecord {
  readonly at: number;
  readonly tool: string;
  /** The entry written, or deleted. */
  readonly entryId: string;
  /** For a change: the entry it replaced. */
  readonly replaced?: string;
  readonly food: string;
  readonly day: string;
  /** Claude's reason, as it gave it. */
  readonly note: string;
}

export async function recordWrite(kv: KvStore, sub: string, record: WriteRecord): Promise<void> {
  const key = `writes:${sub}:${String(NEWEST_FIRST - record.at).padStart(14, "0")}:${record.entryId}`;
  await kv.put(key, JSON.stringify(record), { expirationTtl: WRITE_LOG_TTL_S });
}

export async function recentWrites(kv: KvStore, sub: string, limit = 30): Promise<WriteRecord[]> {
  const { keys } = await kv.list({ prefix: `writes:${sub}:`, limit });
  const out: WriteRecord[] = [];
  for (const k of keys) {
    const raw = await kv.get(k.name);
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as WriteRecord);
    } catch {
      // A damaged record is left out.
    }
  }
  return out;
}
