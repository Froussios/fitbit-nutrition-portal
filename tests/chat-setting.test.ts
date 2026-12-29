// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { AiState } from "../src/ai/amount-ai";
import { createChatSetting } from "../src/ui/chat-setting";

function ai(kind: AiState["kind"]) {
  let state = { kind } as AiState;
  const listeners: (() => void)[] = [];
  return {
    getState: () => state,
    onChange: (l: () => void) => listeners.push(l),
    set(k: AiState["kind"]) {
      state = { kind: k } as AiState;
      for (const l of listeners) l();
    },
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

const select = (element: HTMLElement) => element.querySelector("select")!;
const options = (element: HTMLElement) => [...select(element).options].map((o) => o.value);

/** Picks an engine as the user does: the browser sets the value, then says it changed. */
function choose(element: HTMLElement, value: string) {
  select(element).value = value;
  select(element).dispatchEvent(new Event("change"));
}

describe("chat setting", () => {
  it("is Claude by default where the build has it, and off where it doesn't", () => {
    const withClaude = createChatSetting(ai("ready"), memoryStorage(), { claude: true });
    expect(withClaude.engine()).toBe("claude");
    expect(options(withClaude.element)).toEqual(["off", "claude", "device"]);
    const without = createChatSetting(ai("ready"), memoryStorage());
    expect(without.engine()).toBe("off");
    expect(without.isOn()).toBe(false);
    expect(options(without.element)).toEqual(["off", "device"]);
  });

  it("remembers the choice on this device, and says when it changes", () => {
    const storage = memoryStorage();
    const setting = createChatSetting(ai("ready"), storage, { claude: true });
    const listener = vi.fn();
    setting.onChange(listener);
    choose(setting.element, "device");
    expect(setting.engine()).toBe("device");
    expect(storage.data.get("foodDiary.chatEngine")).toBe("device");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(createChatSetting(ai("ready"), storage, { claude: true }).engine()).toBe("device");
  });

  it("reads the old tickbox's on as the on-device model", () => {
    expect(createChatSetting(ai("ready"), memoryStorage({ "foodDiary.chat": "on" }), { claude: true }).engine()).toBe("device");
  });

  it("ignores the old tickbox's off, which predates Claude", () => {
    expect(createChatSetting(ai("ready"), memoryStorage({ "foodDiary.chat": "off" }), { claude: true }).engine()).toBe("claude");
  });

  it("falls back to off when Claude was saved but this build has no Claude", () => {
    expect(createChatSetting(ai("ready"), memoryStorage({ "foodDiary.chatEngine": "claude" })).engine()).toBe("off");
  });

  it("disables the on-device option where the model can't run", () => {
    const state = ai("ready");
    const setting = createChatSetting(state, memoryStorage(), { claude: true });
    const device = () => select(setting.element).querySelector<HTMLOptionElement>('option[value="device"]')!;
    expect(device().disabled).toBe(false);
    state.set("unsupported");
    expect(device().disabled).toBe(true);
  });

  it("counts as off where the model can't run, even if it was saved as on", () => {
    const state = ai("ready");
    const setting = createChatSetting(state, memoryStorage({ "foodDiary.chat": "on" }));
    expect(setting.isOn()).toBe(true);
    state.set("unsupported");
    expect(setting.isOn()).toBe(false);
  });

  it("works without storage, for the page's life", () => {
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    const setting = createChatSetting(ai("ready"), throwing, { claude: true });
    expect(setting.engine()).toBe("claude");
    choose(setting.element, "off");
    expect(setting.isOn()).toBe(false);
  });
});
