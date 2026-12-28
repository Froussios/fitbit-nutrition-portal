/**
 * Google sign-in for the Worker: the authorization-code flow with PKCE, as a confidential client (the app's Web client
 * and its secret). The Worker keeps the refresh token so Claude stays connected; the browser app never sees it.
 */

import { NUTRITION_READ_SCOPE, NUTRITION_WRITE_SCOPE, OPENID_SCOPE } from "../../src/config";
import { verifyIdToken, type KeyLookup } from "../../server/auth";

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** What connecting Claude asks Google for: the diary, and who the person is. Activity is left out: no tool needs it. */
export const DIARY_SCOPES = [OPENID_SCOPE, NUTRITION_READ_SCOPE, NUTRITION_WRITE_SCOPE] as const;
/** What signing in to the setup page asks for: only who the person is. */
export const IDENTITY_SCOPES = [OPENID_SCOPE] as const;

export interface GoogleClient {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetchImpl?: typeof fetch;
}

/** Google's tokens as the Worker keeps them. */
export interface GoogleTokens {
  readonly accessToken: string;
  /** Epoch ms. */
  readonly expiresAt: number;
  readonly refreshToken?: string;
  /**
   * Google's ID token, which proves who the person is to the meal prep and saved meal API (DR-24). It lasts as long as
   * the access token, and comes back with each refresh because the grant includes openid.
   */
  readonly idToken?: string;
}

/** Google refused the refresh token: it was revoked, or expired. The person has to connect again. */
export class GoogleGrantGone extends Error {
  override name = "GoogleGrantGone";
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** A PKCE verifier and its S256 challenge. */
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(48);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

/**
 * Google's consent screen. `offline` asks for a refresh token, and `prompt=consent` makes Google send one each time.
 * No `include_granted_scopes`: the grant must hold exactly what is asked for here.
 */
export function authorizeUrl(opts: { clientId: string; redirectUri: string; state: string; challenge: string; scopes: readonly string[]; offline: boolean }): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", opts.clientId);
  url.searchParams.set("redirect_uri", opts.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", opts.scopes.join(" "));
  url.searchParams.set("state", opts.state);
  url.searchParams.set("code_challenge", opts.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (opts.offline) {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
  } else {
    url.searchParams.set("prompt", "select_account");
  }
  return url.href;
}

interface TokenAnswer {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(client: GoogleClient, body: Record<string, string>): Promise<{ status: number; answer: TokenAnswer }> {
  const fetchImpl = client.fetchImpl ?? ((...a) => fetch(...a));
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...body }).toString(),
  });
  let answer: TokenAnswer = {};
  try {
    answer = (await res.json()) as TokenAnswer;
  } catch {
    // Not JSON: the status says enough.
  }
  return { status: res.status, answer };
}

export interface CodeExchange {
  readonly tokens: GoogleTokens;
  /** The Google account (ID token `sub`), checked against Google's keys. */
  readonly sub: string;
  /** The scopes Google actually granted. */
  readonly scopes: ReadonlySet<string>;
}

/** Trades the code from Google's redirect for tokens, and checks the ID token. */
export async function exchangeCode(
  client: GoogleClient,
  opts: { code: string; verifier: string; redirectUri: string; keys: KeyLookup; now?: number },
): Promise<CodeExchange> {
  const { status, answer } = await tokenRequest(client, { grant_type: "authorization_code", code: opts.code, code_verifier: opts.verifier, redirect_uri: opts.redirectUri });
  if (status !== 200 || !answer.access_token || !answer.id_token) {
    throw new Error(`Google did not complete the sign-in (${answer.error ?? status})`);
  }
  const now = opts.now ?? Date.now();
  const sub = await verifyIdToken(answer.id_token, { clientIds: [client.clientId], now, keys: opts.keys });
  return {
    tokens: {
      accessToken: answer.access_token,
      expiresAt: now + (answer.expires_in ?? 3600) * 1000,
      ...(answer.refresh_token ? { refreshToken: answer.refresh_token } : {}),
      idToken: answer.id_token,
    },
    sub,
    scopes: new Set((answer.scope ?? "").split(" ").filter(Boolean)),
  };
}

/** A new access token from the refresh token. Throws GoogleGrantGone when Google says the grant has ended. */
export async function refreshTokens(client: GoogleClient, refreshToken: string, now: number = Date.now()): Promise<GoogleTokens> {
  const { status, answer } = await tokenRequest(client, { grant_type: "refresh_token", refresh_token: refreshToken });
  if (answer.error === "invalid_grant" || answer.error === "unauthorized_client") throw new GoogleGrantGone(answer.error_description ?? answer.error);
  if (status !== 200 || !answer.access_token) throw new Error(`Google token refresh failed (${answer.error ?? status})`);
  return {
    accessToken: answer.access_token,
    expiresAt: now + (answer.expires_in ?? 3600) * 1000,
    // Google rarely sends a new one; when it does, it replaces the old.
    refreshToken: answer.refresh_token ?? refreshToken,
    // The old one ends with the old access token, so it is not kept.
    ...(answer.id_token ? { idToken: answer.id_token } : {}),
  };
}

/** Whether Google granted exactly the scopes asked for: no fewer (the tools would fail) and no more (DR-24's least access). */
export function exactScopes(granted: ReadonlySet<string>, asked: readonly string[]): boolean {
  // Google reports the openid scope as the userinfo scopes' short names or not at all, so it is left out of the comparison.
  const want = asked.filter((s) => s !== OPENID_SCOPE);
  const got = [...granted].filter((s) => s !== OPENID_SCOPE && s !== "https://www.googleapis.com/auth/userinfo.email" && s !== "https://www.googleapis.com/auth/userinfo.profile" && s !== "email" && s !== "profile");
  return want.length === got.length && want.every((s) => granted.has(s));
}
