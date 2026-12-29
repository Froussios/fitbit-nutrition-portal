// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatItem, ChatList, ChatWrite, ClaudeChatApi } from "../src/ai/claude-chat";
import type { DiaryEntry } from "../src/health/mapping";
import { createClaudeChatPanel, type ClaudeChatHost } from "../src/ui/claude-chat-panel";

const write: ChatWrite = { tool: "log_food", entryId: "a-1", food: "Rolled oats (40 g)", day: "2026-12-29", note: "You said you had oats" };

function fakeApi(items: ChatItem[]): ClaudeChatApi {
  const list: ChatList = { chats: [], spentToday: 0.012, capUsd: 0.05, available: true };
  return {
    list: vi.fn(async () => list),
    load: vi.fn(async () => []),
    remove: vi.fn(async () => undefined),
    send: vi.fn(async (_id: string, _text: string, onItem: (i: ChatItem) => void) => {
      for (const i of items) onItem(i);
      return { spentToday: 0.02, capUsd: 0.05 };
    }),
  } as unknown as ClaudeChatApi;
}

function hostWith(undo: ClaudeChatHost["undo"]): ClaudeChatHost & { days: string[] } {
  const days: string[] = [];
  return { today: () => "2026-12-29", undo, written: (d) => days.push(d), days };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => document.body.replaceChildren());

describe("the Claude chat panel", () => {
  it("shows the reply and a card for each write, which can undo a log", async () => {
    const undo = vi.fn(async () => undefined);
    const host = hostWith(undo);
    const panel = createClaudeChatPanel(fakeApi([{ kind: "user", text: "had oats" }, { kind: "write", write }, { kind: "assistant", text: "Logged 40 g of oats." }]), host);
    document.body.append(panel.element);
    panel.open();
    const input = panel.element.querySelector("textarea")!;
    input.value = "had oats";
    panel.element.querySelector("form")!.requestSubmit();
    await flush();
    await flush();
    const card = panel.element.querySelector(".claude-chat-write")!;
    expect(card.textContent).toContain("Logged: Rolled oats (40 g)");
    expect(card.textContent).toContain("You said you had oats");
    expect(host.days).toEqual(["2026-12-29"]);
    expect(panel.element.querySelector(".claude-chat-spend")!.textContent).toMatch(/^Today: \d\.\dc of 5\.0c$/);
    card.querySelector("button")!.click();
    await flush();
    expect(undo).toHaveBeenCalledWith(write);
    expect(card.textContent).toContain("Undone");
  });

  it("opens a new chat about a diary entry, with the entry in the message box", async () => {
    const api = fakeApi([]);
    const panel = createClaudeChatPanel(api, hostWith(async () => undefined));
    document.body.append(panel.element);
    const about = { displayName: "Rolled oats", amount: "40 g", mealType: "BREAKFAST", day: "2026-12-29", start: new Date(2026, 11, 29, 8, 5), point: {} } as unknown as DiaryEntry;
    panel.open(about);
    await flush();
    const input = panel.element.querySelector("textarea")!;
    expect(input.value).toMatch(/^About Rolled oats · 40 g · Breakfast · Today, 8:05 am: $/);
    expect(api.load).not.toHaveBeenCalled();
  });

  it("offers no undo for a change or delete", async () => {
    const panel = createClaudeChatPanel(fakeApi([{ kind: "write", write: { ...write, tool: "delete_entry" } }]), hostWith(async () => undefined));
    panel.open();
    panel.element.querySelector("textarea")!.value = "delete it";
    panel.element.querySelector("form")!.requestSubmit();
    await flush();
    await flush();
    const card = panel.element.querySelector(".claude-chat-write")!;
    expect(card.textContent).toContain("Deleted");
    expect(card.querySelector("button")).toBeNull();
  });
});
