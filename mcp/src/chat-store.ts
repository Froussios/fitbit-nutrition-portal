/**
 * The Sonnet chat's records (DR-69), in the Worker's KV namespace under prefixes nothing else uses: each person's
 * chats, kept until they delete them, and what the chat has spent today, which the daily cap checks.
 */

import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { KvStore } from "./env";

/** Chats kept per person. Making one more forgets the one used longest ago. */
export const MAX_CHATS = 50;
/** A chat that isn't used for this long is forgotten. Each message keeps it for this long again. */
export const CHAT_TTL_S = 365 * 24 * 3600;
const SPEND_TTL_S = 3 * 24 * 3600;

/** A write the chat made, as its card shows it. The same as the connector's write log (store.ts), without the time. */
export interface ChatWrite {
  readonly tool: string;
  readonly entryId: string;
  readonly replaced?: string;
  readonly food: string;
  readonly day: string;
  readonly note: string;
}

export interface Source {
  readonly url: string;
  readonly title: string;
}

/** What the person sees of a chat, in order. The model's own record (`messages`) holds more: tool calls, thinking. */
export type ChatItem =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "assistant"; readonly text: string; readonly sources?: readonly Source[] }
  /** What the chat looked at, shown small. */
  | { readonly kind: "activity"; readonly text: string }
  | { readonly kind: "write"; readonly write: ChatWrite }
  /** Something that went wrong, or the cap, said by the app rather than by Claude. */
  | { readonly kind: "notice"; readonly text: string };

export interface ChatSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: number;
}

export interface StoredChat extends ChatSummary {
  readonly createdAt: number;
  /** The conversation as the API takes it back, every block as it came, so thinking and tool calls replay exactly. */
  readonly messages: BetaMessageParam[];
  readonly view: ChatItem[];
}

export function isChatId(id: string): boolean {
  return /^[a-z0-9-]{8,40}$/.test(id);
}

const chatKey = (sub: string, id: string) => `chat:${sub}:${id}`;
const indexKey = (sub: string) => `chatindex:${sub}`;

export async function listChats(kv: KvStore, sub: string): Promise<ChatSummary[]> {
  const raw = await kv.get(indexKey(sub));
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as ChatSummary[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function loadChat(kv: KvStore, sub: string, id: string): Promise<StoredChat | undefined> {
  const raw = await kv.get(chatKey(sub, id));
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as StoredChat;
  } catch {
    return undefined;
  }
}

/** Saves a chat and puts it first in the person's list. */
export async function saveChat(kv: KvStore, sub: string, chat: StoredChat): Promise<void> {
  await kv.put(chatKey(sub, chat.id), JSON.stringify(chat), { expirationTtl: CHAT_TTL_S });
  const list = (await listChats(kv, sub)).filter((c) => c.id !== chat.id);
  list.unshift({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt });
  for (const old of list.splice(MAX_CHATS)) await kv.delete(chatKey(sub, old.id));
  await kv.put(indexKey(sub), JSON.stringify(list), { expirationTtl: CHAT_TTL_S });
}

export async function deleteChat(kv: KvStore, sub: string, id: string): Promise<void> {
  await kv.delete(chatKey(sub, id));
  const list = (await listChats(kv, sub)).filter((c) => c.id !== id);
  await kv.put(indexKey(sub), JSON.stringify(list), { expirationTtl: CHAT_TTL_S });
}

/** A chat's title: the start of its first message. */
export function titleOf(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 60 ? `${t.slice(0, 57)}…` : t || "Chat";
}

const spendKey = (sub: string, day: string) => `spend:${sub}:${day}`;

/** US dollars the person's chat has spent on `day`. */
export async function spentOn(kv: KvStore, sub: string, day: string): Promise<number> {
  const n = Number((await kv.get(spendKey(sub, day))) ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Adds to a day's spending. A read and a write, not atomic, and KV is eventually consistent: two messages sent at once
 * from two tabs can both pass the cap, or one addition can be lost. Fine for a chat used by one person at a time.
 */
export async function addSpend(kv: KvStore, sub: string, day: string, usd: number): Promise<number> {
  const total = (await spentOn(kv, sub, day)) + usd;
  await kv.put(spendKey(sub, day), String(total), { expirationTtl: SPEND_TTL_S });
  return total;
}
