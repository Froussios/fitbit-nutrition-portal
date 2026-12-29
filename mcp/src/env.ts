/** The Worker's bindings and settings (wrangler.jsonc, plus secrets set with `wrangler secret put`). */

/** The parts of a KV namespace this Worker uses, so its modules can be tested without the Workers runtime. */
export interface KvStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: { name: string }[]; list_complete: boolean; cursor?: string }>;
}

export interface Env {
  /** Grants, tokens and clients (the OAuth library), plus this Worker's own records (store.ts). */
  OAUTH_KV: KvStore;
  /** This Worker's public address, such as https://diary-mcp.example.com: Claude's tokens are for its /mcp. */
  PUBLIC_URL: string;
  /** The app's Google OAuth Web client ID: the same one the diary app signs in with, so both can edit each other's entries. */
  GOOGLE_CLIENT_ID: string;
  /** Secret. That client's secret. */
  GOOGLE_CLIENT_SECRET: string;
  /** Secret. At least 32 random characters: signs the setup page's short sign-in cookie. */
  COOKIE_KEY: string;
  /**
   * Google account IDs (the ID token's `sub`) allowed to connect, comma-separated. Empty: nobody. The setup page shows
   * a person their ID when it isn't on the list, so the owner can add it.
   */
  ALLOWED_SUBS: string;
  /** Where the public food index is (the Pages project), ending in a slash. */
  FOOD_INDEX_URL: string;
  /** Country whose generic foods come first in search, ISO 3166-1 alpha-2. */
  HOME_COUNTRY?: string;
  /** Used when the browser that connected Claude didn't say its time zone. */
  DEFAULT_TIME_ZONE?: string;
  /** Secret, optional. The Anthropic API key the in-app chat runs on (DR-69). Without it the chat says it isn't set up. */
  ANTHROPIC_API_KEY?: string;
  /** Where the diary app runs, comma-separated: the only browser origins the chat answers. */
  CHAT_ORIGINS?: string;
  /** US dollars each person's chat may spend a day, such as "0.05". */
  CHAT_DAILY_CAP_USD?: string;
}

/** Google account IDs on the allow list. */
export function allowedSubs(env: Pick<Env, "ALLOWED_SUBS">): Set<string> {
  return new Set(
    (env.ALLOWED_SUBS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
