import type { AiState } from "../ai/amount-ai";
import { el } from "./dom";

const STORAGE_KEY = "foodDiary.chatEngine";
/** The on-device chat's old tickbox (DR-50): "on" carries over as Chrome's model; its "off" predates Claude, so it isn't read. */
const LEGACY_KEY = "foodDiary.chat";

/** What runs the chat: Claude on the connector's Worker (DR-69), Chrome's on-device model (DR-41), or nothing. */
export type ChatEngine = "off" | "claude" | "device";

const ABOUT =
  "Which model runs the Chat beside the diary. Claude reads and changes the diary and searches the web; the model built into Chrome is experimental, too small to work well, and needs “Use AI processing of input”.";

export interface ChatSetting {
  /** The choice, for the settings panel. Kept for the life of the page. */
  readonly element: HTMLElement;
  /** What runs the chat now: the saved choice, or off where that choice can't run here. */
  engine(): ChatEngine;
  /** Whether there is a chat at all. */
  isOn(): boolean;
  /** `listener` runs when the user changes the choice. */
  onChange(listener: () => void): void;
}

function readStored(storage: Pick<Storage, "getItem"> | undefined): ChatEngine | undefined {
  try {
    const v = storage?.getItem(STORAGE_KEY);
    if (v === "off" || v === "claude" || v === "device") return v;
    if (storage?.getItem(LEGACY_KEY) === "on") return "device";
  } catch {
    // Storage blocked: the default.
  }
  return undefined;
}

/**
 * The choice of what runs the Chat (DR-50, DR-69), kept on each device. Claude by default where the build has it,
 * otherwise off. The on-device model is offered as before, and counts as off where Chrome can't run it.
 */
export function createChatSetting(
  ai: { getState(): AiState; onChange(listener: () => void): void },
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  opts: { readonly claude?: boolean } = {},
): ChatSetting {
  const claude = Boolean(opts.claude);
  let chosen: ChatEngine = readStored(storage) ?? (claude ? "claude" : "off");
  if (chosen === "claude" && !claude) chosen = "off";
  const listeners: (() => void)[] = [];
  const option = (value: ChatEngine, text: string) => el("option", { value, selected: chosen === value }, text);
  const deviceOption = option("device", "Chrome's model (experimental)");
  const select = el(
    "select",
    {
      "aria-label": "Chat",
      onchange: () => {
        chosen = select.value as ChatEngine;
        try {
          storage?.setItem(STORAGE_KEY, chosen);
        } catch {
          // Storage blocked: the choice lasts until the page is reloaded.
        }
        for (const listener of listeners) listener();
      },
    },
    option("off", "Off"),
    ...(claude ? [option("claude", "Claude")] : []),
    deviceOption,
  );
  select.value = chosen;
  const label = el("label", { class: "energy-setting chat-setting", title: ABOUT }, "Chat", select);

  const show = () => {
    const unsupported = ai.getState().kind === "unsupported";
    deviceOption.disabled = unsupported && chosen !== "device";
    deviceOption.title = unsupported ? "The model built into Chrome can't run in this browser or on this computer." : "";
  };
  ai.onChange(show);
  show();

  const engine = (): ChatEngine => (chosen === "device" && ai.getState().kind === "unsupported" ? "off" : chosen);
  return {
    element: el("div", { class: "ai-control" }, label),
    engine,
    isOn: () => engine() !== "off",
    onChange(listener) {
      listeners.push(listener);
    },
  };
}
