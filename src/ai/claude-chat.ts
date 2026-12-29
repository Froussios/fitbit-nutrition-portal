/**
 * The app's side of the Sonnet chat (DR-69): its API on the Claude connector's Worker (mcp/src/chat-http.ts).
 * Chats are kept there, per Google account, so they outlast signing out and follow the person to other devices.
 */

/** A write the chat made, for its card. */
export interface ChatWrite {
  readonly tool: string;
  readonly entryId: string;
  readonly replaced?: string;
  readonly food: string;
  readonly day: string;
  readonly note: string;
}

export type ChatItem =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "assistant"; readonly text: string; readonly sources?: readonly { url: string; title: string }[] }
  | { readonly kind: "activity"; readonly text: string }
  | { readonly kind: "write"; readonly write: ChatWrite }
  | { readonly kind: "notice"; readonly text: string };

export interface ChatSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: number;
}

export interface ChatList {
  readonly chats: ChatSummary[];
  readonly spentToday: number;
  readonly capUsd: number;
  /** Whether the Worker has an API key. */
  readonly available: boolean;
}

export class ChatApiError extends Error {
  override name = "ChatApiError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface ChatTokens {
  idToken(): string;
  accessToken(): Promise<string>;
}

/** A new chat's ID, which the app picks so the first message can start it. */
export function newChatId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Splits a stream of JSON lines into objects, as they arrive. */
export async function* jsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield JSON.parse(line);
    }
    if (done) break;
  }
  if (buffer.trim()) yield JSON.parse(buffer);
}

export class ClaudeChatApi {
  constructor(
    /** The Worker's address, ending in a slash. */
    private readonly base: string,
    private readonly tokens: ChatTokens,
    private readonly zone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async call(path: string, init: RequestInit = {}, withAccess = false): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${this.tokens.idToken()}`);
    if (withAccess) headers.set("x-google-access-token", await this.tokens.accessToken());
    const res = await this.fetchImpl(new URL(path, this.base).href, { ...init, headers });
    if (!res.ok) {
      let message = `The chat answered HTTP ${res.status}.`;
      try {
        const body = (await res.json()) as { error?: unknown };
        if (typeof body.error === "string") message = body.error;
      } catch {
        // Not JSON: keep the status.
      }
      throw new ChatApiError(message, res.status);
    }
    return res;
  }

  async list(): Promise<ChatList> {
    return (await (await this.call(`chat/chats?zone=${encodeURIComponent(this.zone())}`)).json()) as ChatList;
  }

  async load(id: string): Promise<ChatItem[]> {
    return ((await (await this.call(`chat/chats/${id}`)).json()) as { view: ChatItem[] }).view;
  }

  async remove(id: string): Promise<void> {
    await this.call(`chat/chats/${id}`, { method: "DELETE" });
  }

  /** Sends a message and hands each thing that happens to `onItem`, as it happens. Resolves to today's spending. */
  async send(id: string, text: string, onItem: (item: ChatItem) => void, signal?: AbortSignal): Promise<{ spentToday: number; capUsd: number } | undefined> {
    const res = await this.call(
      `chat/chats/${id}/messages`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, zone: this.zone() }), ...(signal ? { signal } : {}) },
      true,
    );
    if (!res.body) return undefined;
    let end: { spentToday: number; capUsd: number } | undefined;
    for await (const item of jsonLines(res.body)) {
      const i = item as ChatItem | { kind: "done"; spentToday: number; capUsd: number };
      if (i.kind === "done") end = { spentToday: i.spentToday, capUsd: i.capUsd };
      else onItem(i);
    }
    return end;
  }
}
