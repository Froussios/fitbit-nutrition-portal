/**
 * What a grant to Claude carries, encrypted by the OAuth library under Claude's own token: the Google account, the
 * owner's time zone and Google's tokens. Each access token gets only Google's access and ID tokens, never the refresh token.
 */

import { GoogleGrantGone, refreshTokens, type GoogleClient, type GoogleTokens } from "./google";

/** Kept with the grant, and replaced each time Claude refreshes. */
export interface GrantProps {
  readonly sub: string;
  readonly zone: string;
  readonly google: GoogleTokens;
}

/** Given to the MCP endpoint with each access token. */
export interface AccessProps {
  readonly sub: string;
  readonly zone: string;
  readonly googleAccessToken: string;
  /** For the meal prep and saved meal API. Missing in grants made before it was kept, until Claude next refreshes. */
  readonly googleIdToken?: string;
}

/** Claude's tokens. Its access token never outlives Google's, which lasts an hour. */
export const ACCESS_TOKEN_TTL_S = 55 * 60;
/** Lifetime of a connection: it ends after 30 days unused, and after 180 days whatever happens (design doc, open item). */
export const REFRESH_TOKEN_IDLE_TTL_S = 30 * 24 * 3600;
export const REFRESH_TOKEN_TTL_S = 180 * 24 * 3600;
/** Google's token is refreshed when less than this is left of it. */
const MARGIN_S = 5 * 60;

export function accessTtl(google: GoogleTokens, now: number): number {
  const left = Math.floor((google.expiresAt - now) / 1000) - 60;
  return Math.max(60, Math.min(ACCESS_TOKEN_TTL_S, left));
}

export function accessProps(props: GrantProps): AccessProps {
  return { sub: props.sub, zone: props.zone, googleAccessToken: props.google.accessToken, ...(props.google.idToken ? { googleIdToken: props.google.idToken } : {}) };
}

/** Why Claude's refresh was refused: the connection has ended for good, or Google is briefly unavailable. */
export class RefreshRefused extends Error {
  constructor(
    readonly permanent: boolean,
    message: string,
  ) {
    super(message);
  }
}

export interface Exchange {
  readonly newProps?: GrantProps;
  readonly accessTokenProps: AccessProps;
  readonly accessTokenTTL: number;
}

/**
 * Runs when Claude trades a code or a refresh token. On a refresh, Google's access token is refreshed with it, so
 * every new access token Claude gets comes with a fresh Google one.
 */
export async function onTokenExchange(grantType: string, props: GrantProps, google: GoogleClient, now: number = Date.now()): Promise<Exchange> {
  if (grantType !== "refresh_token" || props.google.expiresAt - now > MARGIN_S * 1000 + ACCESS_TOKEN_TTL_S * 1000) {
    // A new connection, or Google's token still has longer than Claude's would.
    return { accessTokenProps: accessProps(props), accessTokenTTL: accessTtl(props.google, now) };
  }
  if (!props.google.refreshToken) throw new RefreshRefused(true, "No Google refresh token: connect again.");
  let fresh: GoogleTokens;
  try {
    fresh = await refreshTokens(google, props.google.refreshToken, now);
  } catch (e) {
    if (e instanceof GoogleGrantGone) throw new RefreshRefused(true, "Google ended access to the diary: connect again.");
    throw new RefreshRefused(false, "Google is not answering. Try again shortly.");
  }
  const newProps: GrantProps = { ...props, google: fresh };
  return { newProps, accessTokenProps: accessProps(newProps), accessTokenTTL: accessTtl(fresh, now) };
}
