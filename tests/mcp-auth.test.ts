import { generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Env, KvStore } from "../mcp/src/env";
import { exactScopes, DIARY_SCOPES } from "../mcp/src/google";
import { onTokenExchange, RefreshRefused, ACCESS_TOKEN_TTL_S, type GrantProps } from "../mcp/src/grant";
import { seal, unseal } from "../mcp/src/session";
import { clientOwner, setClientOwner } from "../mcp/src/store";
import { handleWeb, sameOrigin } from "../mcp/src/web";

const CLIENT = "client.apps.googleusercontent.com";
const NOW = 1_800_000_000_000;
const KEY = "k".repeat(40);
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };
const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

function idToken(sub: string): string {
  const head = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: "https://accounts.google.com", aud: CLIENT, sub, iat: NOW / 1000, exp: NOW / 1000 + 3600 })}`;
  return `${head}.${sign("RSA-SHA256", Buffer.from(head), privateKey).toString("base64url")}`;
}

let cryptoKey: CryptoKey;
const keys = async (kid: string) => (kid === "k1" ? cryptoKey : undefined);
beforeAll(async () => {
  cryptoKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
});

class MemoryKv implements KvStore {
  readonly map = new Map<string, string>();
  async get(k: string) {
    return this.map.get(k) ?? null;
  }
  async put(k: string, v: string) {
    this.map.set(k, v);
  }
  async delete(k: string) {
    this.map.delete(k);
  }
  async list(o: { prefix?: string } = {}) {
    return { keys: [...this.map.keys()].filter((k) => k.startsWith(o.prefix ?? "")).sort().map((name) => ({ name })), list_complete: true };
  }
}

const authRequest: AuthRequest = { responseType: "code", clientId: "claude-1", redirectUri: "https://claude.ai/api/mcp/auth_callback", scope: ["diary"], state: "s1", issuer: "https://mcp.test" };

function env(kv: KvStore, allowed = "alice"): Env {
  return { OAUTH_KV: kv, PUBLIC_URL: "https://mcp.test", GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: "secret", COOKIE_KEY: KEY, ALLOWED_SUBS: allowed, FOOD_INDEX_URL: "https://index.test/" };
}

/** Google's token endpoint, answering for `sub` with `scope`. */
function googleToken(sub: string, scope: string, refresh = true): typeof fetch {
  return async () => Response.json({ access_token: "ga", expires_in: 3600, id_token: idToken(sub), scope, ...(refresh ? { refresh_token: "gr" } : {}) });
}

/** The library's helpers, as far as the callback uses them. */
function helpers(completed: unknown[]): OAuthHelpers {
  return {
    finishUpstream: async () => ({ request: authRequest, data: { verifier: "v", zone: "Australia/Sydney" }, headers: new Headers() }),
    completeAuthorization: async (o: unknown) => {
      completed.push(o);
      return { redirectTo: "https://claude.ai/api/mcp/auth_callback?code=c&state=s1" };
    },
  } as unknown as OAuthHelpers;
}

const callback = () => new Request("https://mcp.test/callback?state=upstream-handle&code=google-code");
const FULL = DIARY_SCOPES.join(" ");

describe("connecting Claude", () => {
  it("completes for the client's owner on the allow list, keeping Google's tokens in the grant", async () => {
    const kv = new MemoryKv();
    await setClientOwner(kv, "claude-1", "alice");
    const completed: { userId: string; props: GrantProps }[] = [];
    const res = await handleWeb(callback(), env(kv), { helpers: helpers(completed), keys, fetchImpl: googleToken("alice", FULL), now: () => NOW });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toMatch(/^https:\/\/claude\.ai\//);
    expect(completed[0]!.userId).toBe("alice");
    expect(completed[0]!.props).toMatchObject({ sub: "alice", zone: "Australia/Sydney", google: { accessToken: "ga", refreshToken: "gr" } });
  });

  it("refuses an account that isn't on the allow list, and shows it its ID", async () => {
    const kv = new MemoryKv();
    await setClientOwner(kv, "claude-1", "mallory");
    const completed: unknown[] = [];
    const res = await handleWeb(callback(), env(kv), { helpers: helpers(completed), keys, fetchImpl: googleToken("mallory", FULL), now: () => NOW });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("mallory");
    expect(completed).toHaveLength(0);
  });

  it("refuses an allowed account that didn't make the client (the confused deputy)", async () => {
    const kv = new MemoryKv();
    await setClientOwner(kv, "claude-1", "alice");
    const completed: unknown[] = [];
    const res = await handleWeb(callback(), env(kv, "alice,bob"), { helpers: helpers(completed), keys, fetchImpl: googleToken("bob", FULL), now: () => NOW });
    expect(res.status).toBe(403);
    expect(completed).toHaveLength(0);
  });

  it("refuses a grant without both diary scopes, or without a refresh token", async () => {
    const kv = new MemoryKv();
    await setClientOwner(kv, "claude-1", "alice");
    const completed: unknown[] = [];
    const readOnly = "openid https://www.googleapis.com/auth/googlehealth.nutrition.readonly";
    expect((await handleWeb(callback(), env(kv), { helpers: helpers(completed), keys, fetchImpl: googleToken("alice", readOnly), now: () => NOW })).status).toBe(403);
    expect((await handleWeb(callback(), env(kv), { helpers: helpers(completed), keys, fetchImpl: googleToken("alice", FULL, false), now: () => NOW })).status).toBe(403);
    expect(completed).toHaveLength(0);
  });

  it("shows a page with a way back when Google refuses the code, rather than failing", async () => {
    const kv = new MemoryKv();
    await setClientOwner(kv, "claude-1", "alice");
    const completed: { userId: string; props: GrantProps }[] = [];
    const refused = (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as typeof fetch;
    const res = await handleWeb(callback(), env(kv), { helpers: helpers(completed), keys, fetchImpl: refused, now: () => NOW });
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/Back to Claude/);
    expect(completed).toHaveLength(0);
  });

  it("compares scopes exactly, apart from sign-in ones", () => {
    expect(exactScopes(new Set(DIARY_SCOPES), DIARY_SCOPES)).toBe(true);
    expect(exactScopes(new Set([...DIARY_SCOPES, "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly"]), DIARY_SCOPES)).toBe(false);
  });

  it("refuses setup forms sent from another site", async () => {
    const kv = new MemoryKv();
    const req = new Request("https://mcp.test/setup/new-client", { method: "POST", headers: { Origin: "https://evil.example" } });
    const res = await handleWeb(req, env(kv), { helpers: helpers([]), keys });
    expect(res.status).toBe(403);
    expect(await clientOwner(kv, "anything")).toBeUndefined();
  });

  it("tells this site's form posts from other sites' ones", () => {
    const post = (headers: Record<string, string>) => new Request("https://mcp.test/setup/new-client", { method: "POST", headers });
    expect(sameOrigin(post({ Origin: "https://mcp.test" }))).toBe(true);
    expect(sameOrigin(post({ Origin: "https://evil.example", "Sec-Fetch-Site": "same-origin" }))).toBe(false);
    // A strict referrer policy makes browsers send Origin: null; Sec-Fetch-Site then decides.
    expect(sameOrigin(post({ Origin: "null", "Sec-Fetch-Site": "same-origin" }))).toBe(true);
    expect(sameOrigin(post({ Origin: "null", "Sec-Fetch-Site": "cross-site" }))).toBe(false);
    expect(sameOrigin(post({ Origin: "null" }))).toBe(false);
    expect(sameOrigin(post({}))).toBe(false);
  });

  it("keeps the referrer policy that lets the setup forms through", async () => {
    const res = await handleWeb(new Request("https://mcp.test/setup"), env(new MemoryKv()), { helpers: helpers([]), keys });
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(await res.text()).toContain('<meta name="referrer" content="same-origin">');
  });
});

describe("refreshing Claude's connection", () => {
  const props: GrantProps = { sub: "alice", zone: "UTC", google: { accessToken: "old", refreshToken: "gr", expiresAt: NOW + 4 * 60 * 1000 } };

  it("refreshes Google's token with Claude's, and gives the access token no refresh token", async () => {
    const google = { clientId: CLIENT, clientSecret: "s", fetchImpl: (async () => Response.json({ access_token: "new", expires_in: 3600 })) as typeof fetch };
    const r = await onTokenExchange("refresh_token", props, google, NOW);
    expect(r.accessTokenProps).toEqual({ sub: "alice", zone: "UTC", googleAccessToken: "new" });
    expect(r.newProps?.google.refreshToken).toBe("gr");
    expect(r.accessTokenTTL).toBe(ACCESS_TOKEN_TTL_S);
  });

  it("passes on the ID token Google sends with a refresh, for the meal prep API, and drops the old one", async () => {
    const google = { clientId: CLIENT, clientSecret: "s", fetchImpl: (async () => Response.json({ access_token: "new", expires_in: 3600, id_token: "idt" })) as typeof fetch };
    const withOld = { ...props, google: { ...props.google, idToken: "old-idt" } };
    const r = await onTokenExchange("refresh_token", withOld, google, NOW);
    expect(r.accessTokenProps).toEqual({ sub: "alice", zone: "UTC", googleAccessToken: "new", googleIdToken: "idt" });
    expect(r.newProps?.google.idToken).toBe("idt");
    const none = { clientId: CLIENT, clientSecret: "s", fetchImpl: (async () => Response.json({ access_token: "new", expires_in: 3600 })) as typeof fetch };
    expect((await onTokenExchange("refresh_token", withOld, none, NOW)).accessTokenProps.googleIdToken).toBeUndefined();
  });

  it("ends the connection when Google has ended its grant, and not when Google is briefly down", async () => {
    const gone = { clientId: CLIENT, clientSecret: "s", fetchImpl: (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as typeof fetch };
    await expect(onTokenExchange("refresh_token", props, gone, NOW)).rejects.toMatchObject({ permanent: true });
    const down = { clientId: CLIENT, clientSecret: "s", fetchImpl: (async () => new Response("x", { status: 503 })) as typeof fetch };
    const err = await onTokenExchange("refresh_token", props, down, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RefreshRefused);
    expect((err as RefreshRefused).permanent).toBe(false);
  });

  it("keeps Claude's first token no longer than Google's", async () => {
    const r = await onTokenExchange("authorization_code", { ...props, google: { ...props.google, expiresAt: NOW + 20 * 60 * 1000 } }, { clientId: CLIENT, clientSecret: "s" }, NOW);
    expect(r.accessTokenTTL).toBe(19 * 60);
  });
});

describe("setup cookies", () => {
  it("reads back what it signed, and nothing altered or expired", async () => {
    const value = await seal(KEY, { sub: "alice" }, 60_000, NOW);
    expect(await unseal(KEY, value, NOW)).toMatchObject({ sub: "alice" });
    expect(await unseal(KEY, value, NOW + 61_000)).toBeUndefined();
    const [body, sig] = value.split(".");
    const forged = `${Buffer.from(JSON.stringify({ sub: "mallory", exp: NOW + 60_000 })).toString("base64url")}.${sig}`;
    expect(await unseal(KEY, forged, NOW)).toBeUndefined();
    expect(await unseal("x".repeat(40), `${body}.${sig}`, NOW)).toBeUndefined();
  });
});
