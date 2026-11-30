import { AMOUNT_INSTRUCTIONS, amountPrompt, amountSchema, checkAnswer } from "../core/amount-answer";
import { checkSpelling, SPELLING_INSTRUCTIONS, SPELLING_SCHEMA, spellingPrompt } from "../core/spelling-answer";
import type { Measurable } from "../core/units";
import { describeError, logger } from "../debug/log";

const log = logger("ai");

const STORAGE_KEY = "foodDiary.aiInput";
/** The model can take a while to wake up, and an amount nobody can see being read is not worth waiting longer for. */
const ANSWER_TIMEOUT_MS = 15_000;

/** The parts of the browser's Prompt API this app uses. */
type Availability = "unavailable" | "downloadable" | "downloading" | "available";

interface ModelSession {
  clone(options?: { signal?: AbortSignal }): Promise<ModelSession>;
  prompt(text: string, options?: { responseConstraint?: unknown; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}

export interface LanguageModelApi {
  availability(options: unknown): Promise<Availability>;
  create(options: unknown): Promise<ModelSession>;
}

const ENGLISH = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

/**
 * - `unsupported`: this browser or computer cannot run a model.
 * - `off`: the user has not asked for it. The model is never used, even if it is installed.
 * - `missing`: asked for, but the model has gone. Downloading needs a click, so the user has to tick the box again.
 * - `downloading`: `progress` says how far, from 0 to 1.
 * - `ready`: on, and will be used.
 * - `failed`: the last attempt to start the model failed.
 */
export type AiState =
  | { readonly kind: "unsupported" | "off" | "missing" | "ready" | "failed" }
  | { readonly kind: "downloading"; readonly progress: number };

export interface Interpretation {
  readonly quantity: number;
  /** No `unit` means the text names none. */
  readonly unit?: string;
}

export interface AmountInterpreter {
  isOn(): boolean;
  /** "refused" when the answer failed the checks, so that asking again is pointless. "no-answer" when the model failed, timed out or was cancelled. Never rejects. */
  interpret(text: string, food: Measurable, signal: AbortSignal): Promise<Interpretation | "refused" | "no-answer">;
}

export interface Speller {
  isOn(): boolean;
  /** A correction of the spelling to suggest, or undefined when there is none, or the model failed or was cancelled. Never rejects. */
  spell(text: string, signal: AbortSignal): Promise<string | undefined>;
}

export interface AmountAi extends AmountInterpreter, Speller {
  /** Finds out what this browser can do. */
  start(): Promise<void>;
  getState(): AiState;
  /** Must run directly from the user's click, because starting a download needs one. */
  turnOn(): void;
  turnOff(): void;
  onChange(listener: () => void): void;
}

function readStored(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

/** Waits for `promise`, but no longer than `signal` allows. Readings share the model's start, so it cannot take any one reading's signal. */
function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    promise.then(resolve, reject);
  });
}

export function createAmountAi(api: LanguageModelApi | undefined, storage: Pick<Storage, "getItem" | "setItem"> | undefined): AmountAi {
  let state: AiState = { kind: api ? "off" : "unsupported" };
  let session: Promise<ModelSession> | undefined;
  /** Spelling has its own instructions, so its own session. Only opened once the model is ready. */
  let spelling: Promise<ModelSession> | undefined;
  /** Ends a download or start-up that the user has since turned off. */
  let starting: AbortController | undefined;
  const listeners: (() => void)[] = [];

  const setState = (next: AiState) => {
    // Progress is left out, or a download would fill the log.
    if (next.kind !== state.kind) log.info("AI setting", { state: next.kind });
    state = next;
    for (const listener of listeners) listener();
  };

  const store = (on: boolean) => {
    try {
      storage?.setItem(STORAGE_KEY, on ? "on" : "off");
    } catch {
      // Storage blocked: the choice lasts until the page is reloaded.
    }
  };

  const openSession = (): Promise<ModelSession> => {
    const controller = (starting = new AbortController());
    const opening = api!.create({
      ...ENGLISH,
      initialPrompts: AMOUNT_INSTRUCTIONS,
      signal: controller.signal,
      monitor(monitor: EventTarget) {
        monitor.addEventListener("downloadprogress", (event) => {
          if (controller === starting && state.kind === "downloading") setState({ kind: "downloading", progress: (event as Event & { loaded: number }).loaded });
        });
      },
    });
    session = opening;
    // A failed start must not be remembered, or every later reading would fail the same way.
    opening.catch(() => {
      if (session === opening) session = undefined;
    });
    return opening;
  };

  const turnOn = () => {
    if (!api) return;
    store(true);
    setState({ kind: "downloading", progress: 0 });
    const opening = openSession();
    const mine = starting;
    opening.then(
      () => {
        if (starting === mine) setState({ kind: "ready" });
      },
      (error: unknown) => {
        if (starting !== mine) return; // Turned off in the meantime, which aborts the start.
        log.warn("The on-device model could not start", describeError(error));
        store(false);
        setState({ kind: "failed" });
      },
    );
  };

  return {
    async start() {
      if (!api) return;
      let availability: Availability;
      try {
        availability = await api.availability(ENGLISH);
      } catch (error) {
        log.warn("Could not ask whether the on-device model is available", describeError(error));
        setState({ kind: "unsupported" });
        return;
      }
      log.info("On-device model", { availability });
      if (state.kind !== "off") return; // The user got there first.
      if (availability === "unavailable") setState({ kind: "unsupported" });
      else if (readStored(storage)) setState({ kind: availability === "available" ? "ready" : "missing" });
    },
    getState: () => state,
    turnOn,
    turnOff() {
      store(false);
      starting?.abort();
      starting = undefined;
      for (const closing of [session, spelling]) {
        closing?.then(
          (s) => s.destroy(),
          () => {},
        );
      }
      session = undefined;
      spelling = undefined;
      setState({ kind: "off" });
    },
    onChange(listener) {
      listeners.push(listener);
    },
    isOn: () => state.kind === "ready",
    async interpret(text, food, signal) {
      if (state.kind !== "ready" || signal.aborted) return "no-answer";
      const prompt = amountPrompt(text, food);
      const limited = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]);
      let reading: ModelSession | undefined;
      try {
        // A session remembers what it was asked, and one amount must have no bearing on the next.
        const base = await until(session ?? openSession(), limited);
        reading = await base.clone({ signal: limited });
        const reply = await reading.prompt(prompt, { responseConstraint: amountSchema(food), signal: limited });
        const check = checkAnswer(text, JSON.parse(reply), food);
        log.info("On-device model answered", { text, reply, check });
        return check.ok ? { quantity: check.quantity, ...(check.unit ? { unit: check.unit } : {}) } : "refused";
      } catch (error) {
        if (!signal.aborted) log.warn("The on-device model gave no usable answer", { text, error: describeError(error) });
        return "no-answer";
      } finally {
        reading?.destroy();
      }
    },
    async spell(text, signal) {
      if (state.kind !== "ready" || signal.aborted) return undefined;
      const limited = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]);
      let reading: ModelSession | undefined;
      try {
        if (!spelling) {
          const opening = (spelling = api!.create({ ...ENGLISH, initialPrompts: SPELLING_INSTRUCTIONS }));
          opening.catch(() => {
            if (spelling === opening) spelling = undefined;
          });
        }
        // Each search is asked afresh, with no memory of the last one.
        reading = await (await until(spelling, limited)).clone({ signal: limited });
        const reply = await reading.prompt(spellingPrompt(text), { responseConstraint: SPELLING_SCHEMA, signal: limited });
        const suggestion = checkSpelling(text, JSON.parse(reply));
        log.info("On-device model checked spelling", { text, reply, suggestion });
        return suggestion;
      } catch (error) {
        if (!signal.aborted) log.warn("The on-device model could not check spelling", { text, error: describeError(error) });
        return undefined;
      } finally {
        reading?.destroy();
      }
    },
  };
}

const browserApi = (globalThis as { LanguageModel?: LanguageModelApi }).LanguageModel;
const browserStorage = typeof localStorage === "undefined" ? undefined : localStorage;

/** The one model this page uses. */
export const amountAi: AmountAi = createAmountAi(browserApi, browserStorage);
