import { generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Env, KvStore } from "../mcp/src/env";
import { CAP_REACHED, CHAT_TOOLS, costOf, reportingWrites, requestFor, runTurn, userMessage, type CreateMessage } from "../mcp/src/chat";
import { capOf, handleChat, type ChatDeps } from "../mcp/src/chat-http";
import { deleteChat, listChats, loadChat, MAX_CHATS, saveChat, spentOn, titleOf, type ChatItem, type ChatWrite } from "../mcp/src/chat-store";
import type { ToolHost } from "../mcp/src/tools";
import { jsonLines } from "../src/ai/claude-chat";

const CLIENT = "client.apps.googleusercontent.com";
const NOW = new Date("2026-12-29T09:00:00Z");
const ORIGIN = "https://app.test";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };
const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

function idToken(sub: string): string {
  const t = NOW.getTime() / 1000;
  const head = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: "https://accounts.google.com", aud: CLIENT, sub, iat: t, exp: t + 3600 })}`;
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

function env(kv: KvStore, extra: Partial<Env> = {}): Env {
  return { OAUTH_KV: kv, PUBLIC_URL: "https://mcp.test", GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: "s", COOKIE_KEY: "k".repeat(40), ALLOWED_SUBS: "alice", FOOD_INDEX_URL: "https://index.test/", CHAT_ORIGINS: ORIGIN, CHAT_DAILY_CAP_USD: "0.05", DEFAULT_TIME_ZONE: "Australia/Sydney", ...extra };
}

const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: null };

function reply(content: unknown[], stop_reason: string): BetaMessage {
  return { id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-6", content, stop_reason, stop_sequence: null, usage } as unknown as BetaMessage;
}

/** Answers with each reply in turn, and keeps what it was asked. */
function scripted(...replies: BetaMessage[]): CreateMessage & { asked: MessageCreateParamsNonStreaming[] } {
  const asked: MessageCreateParamsNonStreaming[] = [];
  const fn = (async (params: MessageCreateParamsNonStreaming) => {
    asked.push(structuredClone(params));
    const next = replies.shift();
    if (!next) throw new Error("no more replies");
    return next;
  }) as CreateMessage & { asked: MessageCreateParamsNonStreaming[] };
  fn.asked = asked;
  return fn;
}

/** A host whose diary is never reached: the tests call tools that fail before using it. */
const host = { diary: {} as ToolHost["diary"], record: async () => undefined } as ToolHost;

describe("the chat's cost", () => {
  it("prices tokens and searches at Sonnet 5.6's rates", () => {
    expect(costOf({ input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: null })).toBeCloseTo(2);
    expect(costOf({ input_tokens: 0, output_tokens: 100_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: 2, web_fetch_requests: 0 } })).toBeCloseTo(1 + 0.1 + 0.02);
  });

  it("caps at 5 cents unless told otherwise", () => {
    expect(capOf({})).toBe(0.05);
    expect(capOf({ CHAT_DAILY_CAP_USD: "0.2" })).toBe(0.2);
    expect(capOf({ CHAT_DAILY_CAP_USD: "lots" })).toBe(0.05);
  });

  it("asks for low effort, caching, cleared old tool results and one web search a call", () => {
    const r = requestFor([]);
    expect(r.model).toBe("claude-sonnet-5-6");
    expect(r.output_config?.effort).toBe("low");
    expect(r.cache_control).toEqual({ type: "ephemeral" });
    expect(r.context_management?.edits?.[0]?.type).toBe("clear_tool_uses_20250919");
    expect(CHAT_TOOLS.at(-1)).toMatchObject({ type: "web_search_20260318", max_uses: 1 });
    expect(CHAT_TOOLS.map((t) => (t as { name?: string }).name)).toContain("log_food");
  });

  it("stamps each message with when it was sent, outside the system prompt", () => {
    const m = userMessage("hi", "Australia/Sydney", NOW);
    expect(m.content).toMatch(/^\[Tue, 2026-12-29, 20:00, Australia\/Sydney\]\nhi$/);
  });
});

describe("a turn", () => {
  it("runs the tools Claude calls, sends all their results back, and ends with its answer", async () => {
    const create = scripted(
      reply([{ type: "text", text: "Looking." }, { type: "tool_use", id: "t1", name: "search_food", input: { query: "" } }, { type: "tool_use", id: "t2", name: "nope", input: {} }], "tool_use"),
      reply([{ type: "text", text: "Done." }], "end_turn"),
    );
    const messages = [userMessage("find oats", "UTC", NOW)];
    const seen: ChatItem[] = [];
    let spent = 0;
    await runTurn({ create, messages, host, emit: (i) => seen.push(i), budgetLeft: () => 1 - spent, charge: async (u) => void (spent += u) });
    expect(seen.map((i) => i.kind)).toEqual(["assistant", "activity", "activity", "assistant"]);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const results = messages[2]!.content as { type: string; tool_use_id: string; is_error?: boolean }[];
    expect(results.map((r) => r.tool_use_id)).toEqual(["t1", "t2"]);
    expect(results[1]!.is_error).toBe(true);
    expect(spent).toBeCloseTo(2 * costOf(usage));
  });

  it("stops before calling Claude once today's cap is spent", async () => {
    const create = scripted();
    const seen: ChatItem[] = [];
    await runTurn({ create, messages: [userMessage("hi", "UTC", NOW)], host, emit: (i) => seen.push(i), budgetLeft: () => 0, charge: async () => undefined });
    expect(create.asked).toHaveLength(0);
    expect(seen).toEqual([{ kind: "notice", text: CAP_REACHED }]);
  });

  it("answers a tool call cut off by max_tokens with an error, so the chat can go on", async () => {
    const create = scripted(reply([{ type: "tool_use", id: "t1", name: "save_meal_prep", input: {} }], "max_tokens"));
    const messages = [userMessage("save my prep", "UTC", NOW)];
    const seen: ChatItem[] = [];
    await runTurn({ create, messages, host, emit: (i) => seen.push(i), budgetLeft: () => 1, charge: async () => undefined });
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[2]!.content).toEqual([{ type: "tool_result", tool_use_id: "t1", content: "Not run: the reply was cut off.", is_error: true }]);
    expect(seen.at(-1)?.kind).toBe("notice");
  });

  it("carries on after a paused turn, and saves after each step", async () => {
    const create = scripted(
      reply([{ type: "tool_use", id: "t1", name: "nope", input: {} }], "tool_use"),
      reply([{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } }], "pause_turn"),
      reply([{ type: "text", text: "Done." }], "end_turn"),
    );
    let saves = 0;
    await runTurn({ create, messages: [userMessage("q", "UTC", NOW)], host, emit: () => undefined, budgetLeft: () => 1, charge: async () => undefined, checkpoint: async () => void saves++ });
    expect(create.asked).toHaveLength(3);
    expect(saves).toBe(1);
  });

  it("drops a paused web search when the turn ends on it", async () => {
    const create = scripted(reply([{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } }], "pause_turn"));
    const messages = [userMessage("q", "UTC", NOW)];
    let left = 1;
    await runTurn({ create, messages, host, emit: () => undefined, budgetLeft: () => left, charge: async () => void (left = 0) });
    expect(messages.map((m) => m.role)).toEqual(["user"]);
  });

  it("stops before a step that would likely pass the cap", async () => {
    const create = scripted(reply([{ type: "tool_use", id: "t1", name: "nope", input: {} }], "tool_use"));
    const seen: ChatItem[] = [];
    let left = costOf(usage) * 1.5;
    await runTurn({ create, messages: [userMessage("q", "UTC", NOW)], host, emit: (i) => seen.push(i), budgetLeft: () => left, charge: async (u) => void (left -= u) });
    expect(create.asked).toHaveLength(1);
    expect(seen.at(-1)).toEqual({ kind: "notice", text: CAP_REACHED });
  });

  it("shows web searches and the sources Claude cites", async () => {
    const create = scripted(
      reply(
        [
          { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "big mac kcal" } },
          { type: "web_search_tool_result", tool_use_id: "s1", content: [] },
          { type: "text", text: "About 550 kcal.", citations: [{ type: "web_search_result_location", url: "https://x.test/bm", title: "Big Mac", cited_text: "550", encrypted_index: "e" }] },
        ],
        "end_turn",
      ),
    );
    const seen: ChatItem[] = [];
    await runTurn({ create, messages: [userMessage("q", "UTC", NOW)], host, emit: (i) => seen.push(i), budgetLeft: () => 1, charge: async () => undefined });
    expect(seen).toEqual([
      { kind: "activity", text: "Searched the web for “big mac kcal”" },
      { kind: "assistant", text: "About 550 kcal.", sources: [{ url: "https://x.test/bm", title: "Big Mac" }] },
    ]);
  });

  it("tells the person about every write, and still logs it", async () => {
    const logged: unknown[] = [];
    const writes: ChatWrite[] = [];
    const h = reportingWrites({ ...host, record: async (w) => void logged.push(w) }, (w) => writes.push(w));
    await h.record({ tool: "log_food", entryId: "a-1", food: "Oats", day: "2026-12-29", note: "said so" });
    expect(writes).toEqual([{ tool: "log_food", entryId: "a-1", food: "Oats", day: "2026-12-29", note: "said so" }]);
    expect(logged).toHaveLength(1);
  });
});

describe("the chat's records", () => {
  it("keeps the newest chats first and forgets the oldest past the limit", async () => {
    const kv = new MemoryKv();
    for (let i = 0; i <= MAX_CHATS; i++) await saveChat(kv, "alice", { id: `chat-${String(i).padStart(4, "0")}`, title: `${i}`, createdAt: i, updatedAt: i, messages: [], view: [] });
    const list = await listChats(kv, "alice");
    expect(list).toHaveLength(MAX_CHATS);
    expect(list[0]!.title).toBe(String(MAX_CHATS));
    expect(await loadChat(kv, "alice", "chat-0000")).toBeUndefined();
    expect(await listChats(kv, "bob")).toEqual([]);
    await deleteChat(kv, "alice", list[0]!.id);
    expect(await listChats(kv, "alice")).toHaveLength(MAX_CHATS - 1);
    expect(await loadChat(kv, "alice", list[0]!.id)).toBeUndefined();
  });

  it("titles a chat by its first message", () => {
    expect(titleOf("  log   two eggs ")).toBe("log two eggs");
    expect(titleOf("x".repeat(80))).toHaveLength(58);
  });
});

describe("the chat's API", () => {
  const deps = (create?: CreateMessage): ChatDeps => ({ keys, create, host: async () => host, now: () => NOW });
  const req = (path: string, init: RequestInit & { token?: string | null } = {}) => {
    const headers = new Headers(init.headers);
    headers.set("origin", ORIGIN);
    if (init.token !== null) headers.set("authorization", `Bearer ${init.token ?? idToken("alice")}`);
    return new Request(`https://mcp.test${path}`, { ...init, headers });
  };
  const post = (text: string) => req("/chat/chats/abcdef123456/messages", { method: "POST", body: JSON.stringify({ text, zone: "Australia/Sydney" }), headers: { "x-google-access-token": "at" } });

  it("refuses other sites, no sign-in and accounts not on the list", async () => {
    const kv = new MemoryKv();
    const other = new Request("https://mcp.test/chat/chats", { headers: { origin: "https://evil.test", authorization: `Bearer ${idToken("alice")}` } });
    expect((await handleChat(other, env(kv), deps())).status).toBe(403);
    expect((await handleChat(req("/chat/chats", { token: null }), env(kv), deps())).status).toBe(401);
    expect((await handleChat(req("/chat/chats", { token: idToken("mallory") }), env(kv), deps())).status).toBe(403);
    const ok = await handleChat(req("/chat/chats"), env(kv), deps());
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(await ok.json()).toEqual({ chats: [], spentToday: 0, capUsd: 0.05, available: false });
  });

  it("says the chat isn't set up without an API key", async () => {
    expect((await handleChat(post("hi"), env(new MemoryKv()), deps())).status).toBe(503);
  });

  it("streams a turn, keeps the chat and counts what it spent", async () => {
    const kv = new MemoryKv();
    const res = await handleChat(post("hello"), env(kv), deps(scripted(reply([{ type: "text", text: "Hi!" }], "end_turn"))));
    const lines: unknown[] = [];
    for await (const l of jsonLines(res.body!)) lines.push(l);
    expect(lines.slice(0, 2)).toEqual([
      { kind: "user", text: "hello" },
      { kind: "assistant", text: "Hi!" },
    ]);
    expect(lines[2]).toMatchObject({ kind: "done", capUsd: 0.05 });
    const chat = await loadChat(kv, "alice", "abcdef123456");
    expect(chat?.view).toHaveLength(2);
    expect(chat?.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(await spentOn(kv, "alice", "2026-12-29")).toBeCloseTo(costOf(usage));
    const again = await handleChat(req("/chat/chats/abcdef123456"), env(kv), deps());
    expect(((await again.json()) as { view: unknown[] }).view).toHaveLength(2);
  });

  it("refuses a message once the day's cap is spent", async () => {
    const kv = new MemoryKv();
    await kv.put("spend:alice:2026-12-29", "0.06");
    const res = await handleChat(post("hello"), env(kv), deps(scripted()));
    expect(res.status).toBe(429);
  });
});
