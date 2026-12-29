/**
 * The Claude chat on the right of the page (DR-69): Claude Sonnet, run by the connector's Worker, reads the diary,
 * searches foods and the web, and logs, changes or deletes entries when asked. Each write shows as a card, and a log
 * can be undone from it. Chats are kept on the Worker, so they are there again after signing out or on another device.
 *
 * It sits where the on-device chat (DR-41) does and looks the same; the Chat setting picks which one the page has (DR-70).
 */

import { glyph } from "./glyphs";
import { ChatApiError, newChatId, type ChatItem, type ChatSummary, type ChatWrite, type ClaudeChatApi } from "../ai/claude-chat";
import { dayLabel } from "../core/time";
import type { DiaryEntry } from "../health/mapping";
import { entryLine } from "./chat-panel";
import { describeError, logger } from "../debug/log";
import { el } from "./dom";

const log = logger("claude-chat");

export interface ClaudeChatHost {
  today(): string;
  /** Undoes a log the chat made by deleting the entry. Resolves to why it failed, or undefined when it was undone. */
  undo(write: ChatWrite): Promise<string | undefined>;
  /** The chat wrote to `day`: the diary shows it again if that day is on screen. */
  written(day: string): void;
}

export interface ClaudeChatPanel {
  readonly element: HTMLElement;
  readonly toggle: HTMLElement;
  readonly isOpen: boolean;
  /** Opens the panel. With an entry, starts a new chat with a message about it ready to finish. */
  open(about?: DiaryEntry): void;
  close(): void;
  /** Forgets what is on screen, as on signing out. The chats themselves stay on the Worker. */
  reset(): void;
}

const INTRO = "Ask about your diary, or ask Claude to log, change or delete entries. Every change shows here, and a log can be undone. Claude can also search the web.";
const LOGGING_TOOLS = new Set(["log_food", "log_custom_food", "log_saved_meal", "log_meal_prep"]);

function writeTitle(tool: string): string {
  if (LOGGING_TOOLS.has(tool)) return "Logged";
  if (tool === "change_entry") return "Changed";
  if (tool === "delete_entry") return "Deleted";
  if (tool === "save_meal") return "Saved a meal";
  if (tool === "save_meal_prep") return "Saved a meal prep";
  return "Wrote";
}

function cents(usd: number): string {
  return `${(usd * 100).toFixed(usd * 100 < 10 ? 1 : 0)}c`;
}

export function createClaudeChatPanel(api: ClaudeChatApi, host: ClaudeChatHost): ClaudeChatPanel {
  let open = false;
  let chatId: string | undefined;
  let chats: ChatSummary[] = [];
  let running: AbortController | undefined;
  /** Bumped whenever the chat on screen changes, so late answers for another one are dropped. */
  let generation = 0;

  const messages = el("div", { class: "chat-log", role: "log", "aria-live": "polite" });
  const picker = el("select", { class: "claude-chat-picker", "aria-label": "Earlier chats", onchange: () => void pick(picker.value) });
  const input = el("textarea", { class: "chat-input", rows: 3, placeholder: "Message", "aria-label": "Message to Claude" });
  const send = el("button", { type: "submit", class: "primary" }, "Send");
  const stop = el("button", { type: "button", hidden: true, onclick: () => running?.abort() }, "Stop");
  const status = el("p", { class: "chat-status", role: "status" });
  const spend = el("p", { class: "msg-note claude-chat-spend" });
  const form = el("form", { class: "chat-form" }, input, el("div", { class: "actions" }, send, stop), status, spend);
  const newChat = el("button", { type: "button", class: "link", onclick: () => startNew() }, "New chat");
  const deleteButton = el("button", { type: "button", class: "link", hidden: true, onclick: () => void removeChat() }, "Delete");
  const closeButton = el("button", { type: "button", class: "icon", "aria-label": "Close the chat", title: "Close the chat", onclick: () => close() }, "✕");
  const element = el(
    "aside",
    { class: "chat-panel claude-chat", "aria-label": "Chat", hidden: true },
    el("div", { class: "chat-head" }, el("h2", {}, "Chat"), newChat, deleteButton, closeButton),
    picker,
    messages,
    form,
  );
  const toggle = el("button", { type: "button", class: "chat-toggle", "aria-expanded": "false", title: "Chat", "aria-label": "Chat", onclick: () => (open ? close() : show()) }, glyph("chat"), el("span", { class: "chat-toggle-label", "aria-hidden": "true" }, "Chat"));

  const add = (node: HTMLElement) => {
    messages.append(node);
    messages.scrollTop = messages.scrollHeight;
  };

  const refresh = () => {
    send.hidden = Boolean(running);
    stop.hidden = !running;
    send.disabled = Boolean(running);
    deleteButton.hidden = !chatId || !chats.some((c) => c.id === chatId);
    picker.replaceChildren(
      el("option", { value: "" }, chats.length ? "Earlier chats…" : "No earlier chats"),
      ...chats.map((c) => el("option", { value: c.id, selected: c.id === chatId }, c.title)),
    );
    picker.hidden = !chats.length;
  };

  const showSpend = (spent: number, cap: number) => {
    spend.textContent = `Today: ${cents(spent)} of ${cents(cap)}`;
  };

  const writeCard = (w: ChatWrite): HTMLElement => {
    const note = el("p", { class: "msg-activity" }, w.note);
    const result = el("p", { class: "msg-activity", role: "status" });
    const card = el("div", { class: "msg msg-assistant claude-chat-write" }, el("strong", {}, `${writeTitle(w.tool)}: `), w.food, el("p", { class: "msg-activity" }, dayLabel(w.day, host.today())), note, result);
    if (LOGGING_TOOLS.has(w.tool)) {
      const undo = el("button", { type: "button", class: "link" }, "Undo");
      undo.addEventListener("click", async () => {
        undo.disabled = true;
        result.textContent = "Undoing…";
        const failed = await host.undo(w);
        result.textContent = failed ?? "Undone: the entry is deleted.";
        undo.hidden = !failed;
        undo.disabled = false;
        if (!failed) host.written(w.day);
      });
      card.append(undo);
    }
    return card;
  };

  const render = (item: ChatItem) => {
    switch (item.kind) {
      case "user":
        add(el("div", { class: "msg msg-user" }, item.text));
        break;
      case "assistant": {
        const bubble = el("div", { class: "msg msg-assistant" }, item.text);
        if (item.sources?.length) {
          bubble.append(el("p", { class: "msg-activity" }, "Sources: ", ...item.sources.filter((s) => /^https?:\/\//i.test(s.url)).flatMap((s, i) => [i ? ", " : "", el("a", { href: s.url, target: "_blank", rel: "noopener noreferrer" }, s.title)])));
        }
        add(bubble);
        break;
      }
      case "activity":
        add(el("p", { class: "msg-activity" }, item.text));
        break;
      case "write":
        add(writeCard(item.write));
        break;
      case "notice":
        add(el("p", { class: "msg-error", role: "alert" }, item.text));
        break;
    }
  };

  const intro = () => messages.replaceChildren(el("p", { class: "msg-note" }, INTRO));

  const failure = (e: unknown) => {
    log.warn("The Claude chat failed", describeError(e));
    return e instanceof ChatApiError ? e.message : "The chat couldn't be reached. Check your connection, then try again.";
  };

  const loadList = async () => {
    try {
      const list = await api.list();
      chats = list.chats;
      showSpend(list.spentToday, list.capUsd);
      if (!list.available) status.textContent = "The chat isn't set up yet: the Worker has no Anthropic API key.";
    } catch (e) {
      status.textContent = failure(e);
    }
    refresh();
  };

  const startNew = () => {
    running?.abort();
    generation++;
    chatId = undefined;
    status.textContent = "";
    intro();
    refresh();
    input.focus();
  };

  const pick = async (id: string) => {
    if (!id) return;
    running?.abort();
    const g = ++generation;
    chatId = id;
    messages.replaceChildren(el("p", { class: "msg-note" }, "Loading…"));
    refresh();
    try {
      const view = await api.load(id);
      if (g !== generation) return;
      messages.replaceChildren();
      for (const item of view) render(item);
    } catch (e) {
      if (g === generation) messages.replaceChildren(el("p", { class: "msg-error", role: "alert" }, failure(e)));
    }
  };

  const removeChat = async () => {
    const id = chatId;
    if (!id) return;
    try {
      await api.remove(id);
      chats = chats.filter((c) => c.id !== id);
      startNew();
    } catch (e) {
      status.textContent = failure(e);
    }
  };

  const submit = async (text: string) => {
    if (running) return;
    const id = (chatId ??= newChatId());
    const g = generation;
    if (!messages.querySelector(".msg")) messages.replaceChildren();
    input.value = "";
    const controller = (running = new AbortController());
    status.textContent = "Thinking…";
    refresh();
    try {
      const end = await api.send(
        id,
        text,
        (item) => {
          if (g !== generation) return;
          render(item);
          if (item.kind === "write") host.written(item.write.day);
        },
        controller.signal,
      );
      if (end) showSpend(end.spentToday, end.capUsd);
      if (g === generation) status.textContent = "";
    } catch (e) {
      if (g === generation) status.textContent = controller.signal.aborted ? "Stopped. Claude may still finish that message: open the chat again in a moment to see what it did." : failure(e);
    }
    if (running === controller) running = undefined;
    refresh();
    void loadList();
    input.focus();
  };

  const show = () => {
    open = true;
    element.hidden = false;
    document.body.classList.add("chat-open");
    toggle.setAttribute("aria-expanded", "true");
    void loadList();
    input.focus();
  };

  const close = () => {
    open = false;
    element.hidden = true;
    document.body.classList.remove("chat-open");
    toggle.setAttribute("aria-expanded", "false");
    if (toggle.isConnected) toggle.focus();
  };

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = input.value.trim();
    if (text) void submit(text);
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      form.requestSubmit();
    }
  });

  intro();
  refresh();

  return {
    element,
    toggle,
    get isOpen() {
      return open;
    },
    open(about) {
      show();
      if (about) {
        startNew();
        input.value = `About ${entryLine(about, host.today())}: `;
        input.setSelectionRange(input.value.length, input.value.length);
      }
    },
    close,
    reset() {
      running?.abort();
      generation++;
      chatId = undefined;
      chats = [];
      status.textContent = "";
      spend.textContent = "";
      intro();
      refresh();
      if (open) close();
    },
  };
}
