/**
 * The Sonnet chat's HTTP API (DR-69), for the diary app at its own origin:
 *
 *   GET    /chat/chats                 the person's chats, newest first, and today's spending against the cap
 *   GET    /chat/chats/<id>            one chat, as the person sees it
 *   DELETE /chat/chats/<id>            forgets a chat
 *   POST   /chat/chats/<id>/messages   {text, zone}: sends a message, starting the chat if it is new, and streams
 *                                      what happens back as one JSON ChatItem a line, then {"kind":"done"}
 *
 * Every request carries the person's Google ID token as its bearer token, which says who they are. A message also
 * carries the Google access token the app holds, in X-Google-Access-Token, for the diary tools to use while the
 * message runs; it is never stored.
 */

import { AuthError, verifyIdToken, type KeyLookup } from "../../server/auth";
import { allowedSubs, type Env } from "./env";
import { CAP_REACHED, runTurn, reportingWrites, userMessage, type CreateMessage } from "./chat";
import { addSpend, deleteChat, isChatId, listChats, loadChat, saveChat, spentOn, titleOf, type ChatItem, type StoredChat } from "./chat-store";
import type { ToolHost } from "./tools";
import { isTimeZone, todayIn } from "./zone";

export const MAX_MESSAGE = 4000;
/** The cap when CHAT_DAILY_CAP_USD isn't set. */
export const DEFAULT_CAP_USD = 0.05;

export interface ChatDeps {
  readonly keys: KeyLookup;
  /** Claude, or undefined when the Worker has no API key. */
  readonly create: CreateMessage | undefined;
  /** The diary tools for a person, reaching Google with the given tokens. */
  readonly host: (o: { sub: string; zone: string; accessToken: string; idToken: string }) => Promise<ToolHost>;
  readonly now?: () => Date;
  /** Keeps the Worker running until a message's turn is saved, after the response has gone. */
  readonly waitUntil?: (work: Promise<unknown>) => void;
}

export function chatOrigins(env: Pick<Env, "CHAT_ORIGINS">): Set<string> {
  return new Set((env.CHAT_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

export function capOf(env: Pick<Env, "CHAT_DAILY_CAP_USD">): number {
  const n = Number(env.CHAT_DAILY_CAP_USD);
  return env.CHAT_DAILY_CAP_USD && Number.isFinite(n) && n >= 0 ? n : DEFAULT_CAP_USD;
}

function cors(origin: string | null, env: Env): Record<string, string> {
  if (!origin || !chatOrigins(env).has(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, DELETE",
    "access-control-allow-headers": "authorization, content-type, x-google-access-token",
    "access-control-max-age": "600",
    vary: "origin",
  };
}

export async function handleChat(request: Request, env: Env, deps: ChatDeps): Promise<Response> {
  const origin = request.headers.get("origin");
  const headers = cors(origin, env);
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
  // A browser at another site gets nothing; a request without an Origin is not a browser's and needs the token anyway.
  if (origin && !chatOrigins(env).has(origin)) return new Response("This origin can't use the chat.", { status: 403 });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

  const idToken = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!idToken) return json({ error: "Sign in again." }, 401);
  let sub: string;
  try {
    sub = await verifyIdToken(idToken, { clientIds: [env.GOOGLE_CLIENT_ID], now: (deps.now?.() ?? new Date()).getTime(), keys: deps.keys });
  } catch (e) {
    if (e instanceof AuthError) return json({ error: "Sign in again." }, 401);
    throw e;
  }
  if (!allowedSubs(env).has(sub)) return json({ error: "This Google account can't use the chat yet." }, 403);

  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  const kv = env.OAUTH_KV;
  const cap = capOf(env);
  const now = () => deps.now?.() ?? new Date();

  if (path === "/chat/chats" && request.method === "GET") {
    const zone = new URL(request.url).searchParams.get("zone");
    const day = todayIn(isTimeZone(zone) ? zone : (env.DEFAULT_TIME_ZONE ?? "UTC"), now());
    return json({ chats: await listChats(kv, sub), spentToday: await spentOn(kv, sub, day), capUsd: cap, available: Boolean(deps.create) });
  }

  const m = /^\/chat\/chats\/([^/]+)(\/messages)?$/.exec(path);
  if (!m || !isChatId(m[1]!)) return json({ error: "Not found." }, 404);
  const id = m[1]!;

  if (!m[2] && request.method === "GET") {
    const chat = await loadChat(kv, sub, id);
    return chat ? json({ id: chat.id, title: chat.title, view: chat.view }) : json({ error: "Not found." }, 404);
  }
  if (!m[2] && request.method === "DELETE") {
    await deleteChat(kv, sub, id);
    return new Response(null, { status: 204, headers });
  }
  if (!m[2] || request.method !== "POST") return json({ error: "Not found." }, 404);

  const create = deps.create;
  if (!create) return json({ error: "The chat isn't set up: the Worker has no Anthropic API key (mcp/README.md)." }, 503);
  const accessToken = request.headers.get("x-google-access-token");
  if (!accessToken) return json({ error: "Sign in again." }, 401);
  let body: { text?: unknown; zone?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "Send JSON." }, 400);
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > MAX_MESSAGE) return json({ error: `Write a message of up to ${MAX_MESSAGE} characters.` }, 400);
  const zone = isTimeZone(body.zone) ? body.zone : (env.DEFAULT_TIME_ZONE ?? "UTC");
  const day = todayIn(zone, now());

  let spent = await spentOn(kv, sub, day);
  if (spent >= cap) return json({ error: CAP_REACHED, capReached: true }, 429);

  const found = await loadChat(kv, sub, id);
  const at = now().getTime();
  const chat: StoredChat = found ?? { id, title: titleOf(text), createdAt: at, updatedAt: at, messages: [], view: [] };
  const host = await deps.host({ sub, zone, accessToken, idToken });

  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const encoder = new TextEncoder();
  const send = (item: ChatItem | { kind: "done"; spentToday: number; capUsd: number }) => void writer.write(encoder.encode(`${JSON.stringify(item)}\n`)).catch(() => undefined);
  const emit = (item: ChatItem) => {
    chat.view.push(item);
    send(item);
  };

  const work = (async () => {
    emit({ kind: "user", text });
    chat.messages.push(userMessage(text, zone, now()));
    try {
      await runTurn({
        create,
        messages: chat.messages,
        host: reportingWrites(host, (write) => emit({ kind: "write", write })),
        emit,
        budgetLeft: () => cap - spent,
        charge: async (usd) => {
          spent = await addSpend(kv, sub, day, usd);
        },
        // Cloudflare keeps a Worker only briefly after the browser goes, so each step is saved as it ends.
        checkpoint: () => saveChat(kv, sub, { ...chat, updatedAt: now().getTime() }),
      });
    } catch (e) {
      emit({ kind: "notice", text: `Something went wrong: ${e instanceof Error ? e.message.slice(0, 200) : "unknown error"}` });
    } finally {
      await saveChat(kv, sub, { ...chat, updatedAt: now().getTime() });
      send({ kind: "done", spentToday: spent, capUsd: cap });
      await writer.close().catch(() => undefined);
    }
  })();
  // The turn finishes, and is saved, even if the person closes the page.
  deps.waitUntil?.(work);
  return new Response(stream.readable, { headers: { ...headers, "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}
