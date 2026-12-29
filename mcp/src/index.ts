/**
 * The food diary's MCP server for Claude: a Cloudflare Worker. The OAuth library is Claude's authorization server
 * (tokens, grants, clients, discovery documents); web.ts is the consent page and Google's callback; mcp.ts answers
 * Claude's requests at /mcp, which the library lets through only with a valid access token.
 */

import { OAuthError, OAuthProvider, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import generics from "../../src/food/data/generics.json";
import { GoogleKeys } from "../../server/auth";
import { cacheServingUnits, cachedServingUnits, recordWrite, type ServingUnitIds } from "./store";
import { Diary } from "./diary";
import type { Env } from "./env";
import { genericIndex, makeCatalog } from "./catalog";
import type { GenericIndex } from "../../src/food/generic-search";
import { onTokenExchange, RefreshRefused, REFRESH_TOKEN_IDLE_TTL_S, REFRESH_TOKEN_TTL_S, ACCESS_TOKEN_TTL_S, type AccessProps, type GrantProps } from "./grant";
import { handleMcp } from "./mcp";
import { DIARY_SCOPE, handleWeb } from "./web";
import type { FoodCatalog } from "../../src/food/catalog";
import { HealthClient } from "../../src/health/client";
import { findServingUnits } from "../../src/health/mapping";
import { PrepApi } from "../../src/prep/api-client";
import { Kitchen } from "./kitchen";
import Anthropic from "@anthropic-ai/sdk";
import type { CreateMessage } from "./chat";
import { handleChat } from "./chat-http";
import type { ToolHost } from "./tools";

const keys = new GoogleKeys();
/** Built once per isolate and shared: it holds settled data only (catalog.ts). */
let genericFoods: { home: string | undefined; index: GenericIndex } | undefined;

/** A fresh catalogue for each request, over the shared generic index. */
function catalogFor(env: Env): FoodCatalog {
  const home = env.HOME_COUNTRY || undefined;
  if (!genericFoods || genericFoods.home !== home) genericFoods = { home, index: genericIndex(generics, home) };
  return makeCatalog({ indexUrl: env.FOOD_INDEX_URL, generics: genericFoods.index, ...(home ? { home } : {}) });
}

async function servingUnits(env: Env, health: HealthClient, sub: string): Promise<ServingUnitIds> {
  const cached = await cachedServingUnits(env.OAUTH_KV, sub);
  if (cached) return cached;
  try {
    const units = await health.listFoodMeasurementUnits({ maxPages: 20, stopWhen: (items) => Boolean(findServingUnits(items).g && findServingUnits(items).ml) });
    const found = findServingUnits(units);
    await cacheServingUnits(env.OAUTH_KV, sub, found);
    return found;
  } catch {
    // Without them an entry puts its amount in the name, as the app does.
    return {};
  }
}

/** The diary tools for one person, over their Google tokens. */
async function toolHost(env: Env, o: { sub: string; zone: string; accessToken: string; idToken: string | undefined }): Promise<ToolHost> {
  const health = new HealthClient(async () => o.accessToken);
  const diary = new Diary({ health, catalog: catalogFor(env), zone: o.zone, ownClientId: env.GOOGLE_CLIENT_ID, servingUnits: await servingUnits(env, health, o.sub) });
  // The meal prep API is served beside the food index (DR-24), and knows the person by their Google ID token.
  const idToken = o.idToken;
  const kitchen = idToken ? new Kitchen(new PrepApi(new URL("api/", env.FOOD_INDEX_URL).href, () => idToken), diary) : undefined;
  return {
    diary,
    ...(kitchen ? { kitchen } : {}),
    async record(write) {
      try {
        await recordWrite(env.OAUTH_KV, o.sub, { ...write, at: Date.now() });
      } catch {
        // The log is a convenience: the write itself has happened, and Claude reports it.
      }
    },
  };
}

const api = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props?: unknown }): Promise<Response> {
    const props = ctx.props as AccessProps;
    return handleMcp(request, () => toolHost(env, { sub: props.sub, zone: props.zone, accessToken: props.googleAccessToken, idToken: props.googleIdToken }));
  },
};

/** Claude for the in-app chat (DR-69), when the Worker has an API key. One client per key, kept for the isolate. */
let anthropic: { key: string; create: CreateMessage } | undefined;
function claudeFor(env: Env): CreateMessage | undefined {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) return undefined;
  if (anthropic?.key !== key) {
    const client = new Anthropic({ apiKey: key });
    anthropic = { key, create: (params) => client.beta.messages.create(params) };
  }
  return anthropic.create;
}

function makeProvider(publicUrl: string): OAuthProvider<Env> {
  const resource = new URL("/mcp", publicUrl).href;
  return new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: api as never,
  defaultHandler: {
    fetch: (request: Request, env: Env) => handleWeb(request, env, { helpers: (env as Env & { OAUTH_PROVIDER: never }).OAUTH_PROVIDER, keys: keys.lookup }),
  } as never,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  // No clientRegistrationEndpoint: clients are made only on the setup page, by an account on the allow list.
  scopesSupported: [DIARY_SCOPE],
  requiredScopes: [DIARY_SCOPE],
  resourceMetadata: { resource, resource_name: "Food diary" },
  accessTokenTTL: ACCESS_TOKEN_TTL_S,
  refreshTokenTTL: REFRESH_TOKEN_TTL_S,
  refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL_S,
  async tokenExchangeCallback(options: TokenExchangeCallbackOptions<Env>) {
    try {
      return await onTokenExchange(options.grantType, options.props as GrantProps, { clientId: options.env.GOOGLE_CLIENT_ID, clientSecret: options.env.GOOGLE_CLIENT_SECRET });
    } catch (e) {
      if (e instanceof RefreshRefused) {
        // invalid_grant ends the grant: the person connects again. A passing failure leaves it for Claude to retry.
        throw new OAuthError(e.permanent ? "invalid_grant" : "temporarily_unavailable", { description: e.message, statusCode: e.permanent ? 400 : 503 });
      }
      throw e;
    }
  },
  });
}

let provider: { url: string; instance: OAuthProvider<Env> } | undefined;

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // The resource is the Worker's public address, which only the settings know, so the provider is made on first use.
    if (!env.PUBLIC_URL) return Promise.resolve(new Response("PUBLIC_URL isn't set (mcp/README.md).", { status: 500 }));
    // The in-app chat signs in with the app's own Google tokens, not through Claude's OAuth.
    if (new URL(request.url).pathname.startsWith("/chat/")) {
      return handleChat(request, env, { keys: keys.lookup, create: claudeFor(env), host: (o) => toolHost(env, o), waitUntil: (p) => ctx.waitUntil(p) });
    }
    if (provider?.url !== env.PUBLIC_URL) provider = { url: env.PUBLIC_URL, instance: makeProvider(env.PUBLIC_URL) };
    return provider.instance.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
