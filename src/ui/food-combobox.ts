import type { Speller } from "../ai/amount-ai";
import { countryName, flagEmoji, foodCountries, shownCountry, userCountry } from "../core/countries";
import { foodLabel, isGenericSource, SOURCE_TAGS } from "../core/food";
import type { FoodSummary } from "../core/food-summary";
import type { TextRun } from "../core/tokens";
import { formatMeasurementLabel } from "../core/units";
import type { FoodCatalog, FoodSearchHit } from "../food/catalog";
import { describeError, logger } from "../debug/log";
import { INITIAL, MIN_QUERY, fieldText, reduce, type ComboEvent, type ComboState } from "./combobox-state";
import { el, replaceChildren } from "./dom";
import { energyLabel, fmtEnergy } from "./format";
import { phoneSearch } from "./phone-search";
import { SearchController, type SearchUpdate } from "./search-controller";

const log = logger("search");

export interface FoodComboboxOptions {
  readonly id: string;
  /** A search hit was chosen. */
  onChoose(hit: FoodSearchHit): void;
  /** The "Custom food" row was chosen; `query` is what the user typed. */
  onCustom(query: string): void;
  /** The user changed the text, so any earlier choice no longer applies. */
  onEdit(): void;
  /** Rows offered above the food search hits for what the user typed, such as meal preps. */
  readonly extras?: (query: string) => readonly ComboExtra[];
  /** Whether to search the food catalogue and offer a custom food. Always, unless this says otherwise. */
  readonly searchFoods?: () => boolean;
  /** Suggests a spelling once the user stops typing (DR-52). Only offered, because a misspelling may be meant. */
  readonly speller?: Speller;
  /**
   * Offers to keep what was typed as a quick note (#164), in the last row and with Ctrl+Enter, for a food that can't
   * be found or can't wait. `query` is what the user typed, trimmed.
   */
  readonly onNote?: (query: string) => void;
  /** Whether onNote is offered now: always, unless this says otherwise. */
  readonly offersNote?: () => boolean;
}

/** A row that is not a food search hit, such as a meal prep. */
export interface ComboExtra {
  readonly name: string;
  /** On the right, e.g. "60% left". */
  readonly detail: string;
  /** Under the name, after `tag`. */
  readonly sub: string;
  /** What kind of row this is, e.g. "Meal prep". */
  readonly tag: string;
  choose(): void;
}

export interface FoodCombobox {
  readonly element: HTMLElement;
  readonly input: HTMLInputElement;
  /** Whether a choice (hit or custom) currently stands in the field. */
  readonly hasChoice: boolean;
  /** Empties the field and closes the list, for a fresh start. Doesn't call onEdit: the caller already knows. */
  reset(): void;
  /** Shows `text` in the field as the choice, for a choice made outside the list. Doesn't call any callback. */
  showChoice(text: string): void;
  /** Searches again, after what `extras` or `searchFoods` would answer has changed. */
  refresh(): void;
  /** Stops following the catalogue's changes, for a field that is being removed. */
  dispose(): void;
}

/** Shows a "Searching…" hint only when a search takes longer than this. */
const SLOW_MS = 300;
/** The spelling is checked when typing pauses this long, so the model is not asked about every keystroke. */
const SPELL_PAUSE_MS = 500;

/** The label written into the field for a hit, e.g. "Weet-Bix (Sanitarium)". */
export function hitLabel(hit: FoodSearchHit): string {
  return foodLabel(hit.summary);
}

function runs(parts: readonly TextRun[]): Node[] {
  return parts.map((r) => (r.match ? el("mark", {}, r.text) : document.createTextNode(r.text)));
}

const unitLabel = (s: FoodSummary) => `100 ${s.basis}`;

/** A chip on a product whose stated energy disagrees with its fat, carbs and protein (DR-42), or null. */
export function energyWarning(s: FoodSummary): HTMLElement | null {
  if (s.macroKcalPer100 === undefined) return null;
  const detail =
    `Its fat, carbs and protein add up to ${fmtEnergy(s.macroKcalPer100)} ${energyLabel()} / ${unitLabel(s)}, not ${fmtEnergy(s.kcalPer100)}. ` +
    "One of the values is probably wrong: check the pack before logging it.";
  return el(
    "span",
    { class: "opt-warning", title: detail },
    el("span", { "aria-hidden": "true" }, "⚠ "),
    "Energy doesn't add up",
    el("span", { class: "visually-hidden" }, `. ${detail}`),
  );
}

/** A small flag for where the food is sold, with every listed country in its tooltip; null when none is known. */
export function countryFlag(s: FoodSummary, home: string | undefined = userCountry()): HTMLElement | null {
  const countries = foodCountries(s);
  const shown = shownCountry(countries, home);
  if (!shown) return null;
  const others = countries.filter((c) => c !== shown);
  const verb = isGenericSource(s.ref.source) ? "From" : "Sold in";
  const label = `${verb} ${[shown, ...others].map(countryName).join(", ")}`;
  return el(
    "span",
    { class: "opt-country", role: "img", title: label, "aria-label": label },
    el("span", { class: "opt-flag" }, flagEmoji(shown)),
    others.length ? ` +${others.length}` : null,
  );
}

/**
 * Search-as-you-type field with a dropdown of matches (docs/FOOD_SEARCH.md
 * section 3): WAI-ARIA editable combobox with list autocomplete.
 */
export function createFoodCombobox(catalog: FoodCatalog, opts: FoodComboboxOptions): FoodCombobox {
  const listId = `${opts.id}-list`;
  const input = el("input", {
    id: opts.id,
    type: "text",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    "aria-controls": listId,
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
    enterkeyhint: "search",
    placeholder: "Search foods, e.g. weet bix",
  });
  const list = el("ul", { id: listId, role: "listbox", class: "combo-list", hidden: true, "aria-label": "Matching foods" });
  const live = el("p", { class: "visually-hidden", "aria-live": "polite" });
  const suggestion = el("p", { class: "combo-suggestion", role: "status", hidden: true });
  // Under the field, so the list opens below it.
  const element = el("div", { class: "combo" }, input, suggestion, list, live);
  // Before the field's own focus handler, so that a tap raises the field before its dropdown opens and is fitted.
  const phone = phoneSearch(element, input, list);

  let state: ComboState = INITIAL;
  let hits: readonly FoodSearchHit[] = [];
  let extras: readonly ComboExtra[] = [];
  const foods = () => opts.searchFoods?.() ?? true;
  const notes = () => Boolean(opts.onNote) && (opts.offersNote?.() ?? true);
  const searchable = (text: string) => text.trim().length >= MIN_QUERY;
  let status: SearchUpdate["status"] = "idle";
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let hasChoice = false;
  let composing = false;

  const optionId = (row: number) => `${opts.id}-opt-${row}`;

  let spellTimer: ReturnType<typeof setTimeout> | undefined;
  let spelling: AbortController | undefined;

  const hideSuggestion = () => {
    clearTimeout(spellTimer);
    spelling?.abort();
    spelling = undefined;
    suggestion.hidden = true;
    replaceChildren(suggestion);
  };

  /** Searches for `text` as if the user had typed it. */
  const useSpelling = (text: string) => {
    input.value = text;
    input.focus();
    input.dispatchEvent(new Event("input"));
  };

  const checkSpelling = (text: string) => {
    hideSuggestion();
    const { speller } = opts;
    if (!speller?.isOn() || !foods() || !searchable(text) || !/\p{L}/u.test(text)) return;
    spellTimer = setTimeout(() => {
      const mine = (spelling = new AbortController());
      void speller.spell(text, mine.signal).then((fixed) => {
        if (mine !== spelling || !fixed) return; // The user has moved on, or it is spelt right.
        spelling = undefined;
        replaceChildren(
          suggestion,
          "Did you mean ",
          el("button", { type: "button", class: "link", onmousedown: (ev: Event) => ev.preventDefault(), onclick: () => useSpelling(fixed) }, fixed),
          "?",
        );
        suggestion.hidden = false;
      });
    }, SPELL_PAUSE_MS);
  };

  const render = () => {
    // Assign only on change, so the caret stays where the user is typing.
    const text = fieldText(state, (row) => (row < extras.length ? extras[row]!.name : hitLabel(hits[row - extras.length]!)));
    if (input.value !== text) input.value = text;
    const searchingFoods = foods();
    const show = state.open && (searchingFoods ? status !== "idle" : searchable(state.query));
    list.hidden = !show;
    phone.fit();
    input.setAttribute("aria-expanded", String(show));
    if (show && state.active >= 0) input.setAttribute("aria-activedescendant", optionId(state.active));
    else input.removeAttribute("aria-activedescendant");
    if (!show) return;

    const extraRows = extras.map((x, i) =>
      el(
        "li",
        { id: optionId(i), role: "option", class: "opt opt-extra", "aria-selected": String(i === state.active) },
        el("span", { class: "opt-name" }, x.name),
        el("span", { class: "opt-energy" }, x.detail),
        el("span", { class: "opt-sub" }, el("span", { class: "opt-kind" }, x.tag), x.sub ? ` · ${x.sub}` : null),
      ),
    );
    const rows: HTMLElement[] = hits.map((hit, j) => {
      const i = j + extras.length;
      const s = hit.summary;
      const maker = s.brand
        ? runs(hit.brand ?? [{ text: s.brand, match: false }])
        : [el("span", { class: "opt-nobrand" }, isGenericSource(s.ref.source) ? "Generic" : "No brand listed")];
      const sub = [
        ...maker,
        ...(s.packSize ? [document.createTextNode(` · ${formatMeasurementLabel(s.packSize)}`)] : []),
        el("span", { class: "opt-source", title: "Where this food's data comes from" }, SOURCE_TAGS[s.ref.source]),
        countryFlag(s),
        energyWarning(s),
      ];
      return el(
        "li",
        { id: optionId(i), role: "option", class: "opt", "aria-selected": String(i === state.active) },
        el("span", { class: "opt-name" }, ...runs(hit.name)),
        el("span", { class: "opt-energy" }, el("strong", {}, fmtEnergy(s.kcalPer100)), ` ${energyLabel()} / ${unitLabel(s)}`),
        el("span", { class: "opt-sub" }, ...sub),
        s.serving ? el("span", { class: "opt-serving" }, `${fmtEnergy(s.serving.kcal)} ${energyLabel()} / ${formatMeasurementLabel(s.serving.label)}`) : null,
      );
    });
    const custom = extras.length + hits.length;
    const noteRow = custom + (searchingFoods ? 1 : 0);
    const message = !searchingFoods
      ? extras.length === 0 && !notes()
        ? el("li", { class: "opt-note", role: "presentation" }, `No match for "${state.query.trim()}".`)
        : null
      : status === "error"
        ? el("li", { class: "opt-note error", role: "presentation" }, "Food search is unavailable right now.")
        : status === "searching" && hits.length === 0
          ? el("li", { class: "opt-note slow", role: "presentation" }, "Searching…")
          : status === "done" && hits.length === 0 && extras.length === 0
            ? el("li", { class: "opt-note", role: "presentation" }, `No match for "${state.query.trim()}".`)
            : null;
    replaceChildren(
      list,
      message,
      ...extraRows,
      ...rows,
      searchingFoods &&
        el(
          "li",
          { id: optionId(custom), role: "option", class: "opt opt-custom", "aria-selected": String(state.active === custom) },
          `+ Custom food "${state.query.trim()}"`,
        ),
      // Named in a few words, and its shortcut: a returning user needs no more (DR-58). The Notes tab's (i) says the rest.
      notes() &&
        el(
          "li",
          { id: optionId(noteRow), role: "option", class: "opt opt-note-save", "aria-selected": String(state.active === noteRow), "aria-keyshortcuts": "Control+Enter" },
          el("span", { class: "opt-name" }, "Save as a quick note"),
          el("kbd", { class: "opt-kbd", "aria-hidden": "true" }, "Ctrl Enter"),
        ),
      searchingFoods &&
        catalog.attributions?.length
        ? el(
            "li",
            { class: "opt-note attribution", role: "presentation" },
            ...catalog.attributions.flatMap((a, i) => [i > 0 ? " · " : null, el("a", { href: a.href, target: "_blank", rel: "noopener" }, a.text)]),
          )
        : null,
    );
    list.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" });
  };

  const dispatch = (e: ComboEvent) => {
    state = reduce(state, e);
    render();
  };

  const controller = new SearchController(catalog, (u) => {
    status = u.status;
    clearTimeout(slowTimer);
    element.classList.remove("searching");
    if (u.status === "searching") slowTimer = setTimeout(() => element.classList.add("searching"), SLOW_MS);
    if (u.status === "done") {
      hits = u.hits;
      live.textContent = hits.length === 0 ? "No results" : `${hits.length} results`;
    } else if (u.status === "idle" || u.status === "error") {
      hits = [];
    }
    if (u.status === "error") log.warn("Food search failed", { query: u.query, error: describeError(u.error) });
    dispatch({ type: "results", hits: extras.length + hits.length, custom: foods(), note: notes() });
  });

  /** Finds the extra rows for `text`, then searches the catalogue for it, which reports synchronously and so renders. */
  const search = (text: string) => {
    extras = searchable(text) ? (opts.extras?.(text) ?? []) : [];
    controller.setQuery(foods() ? text : "");
  };
  // Rows must not move under a row the user has already picked with the arrow keys: the next keystroke updates them.
  const unfollow = catalog.onChange?.(() => controller.invalidate(state.open && state.active < 0));

  const choose = (row: number) => {
    if (row < extras.length) {
      const extra = extras[row]!;
      hasChoice = true;
      hideSuggestion();
      dispatch({ type: "chosen", text: extra.name });
      extra.choose();
    } else if (row < extras.length + hits.length) {
      const hit = hits[row - extras.length]!;
      hasChoice = true;
      hideSuggestion();
      dispatch({ type: "chosen", text: hitLabel(hit) });
      opts.onChoose(hit);
    } else if (row === extras.length + hits.length && foods()) {
      const query = state.query.trim();
      hasChoice = true;
      hideSuggestion();
      dispatch({ type: "chosen", text: state.query });
      opts.onCustom(query);
    } else saveNote();
  };

  /** Hands what was typed to onNote, which keeps it as a quick note; the field is then empty for the next search. */
  const saveNote = () => {
    const query = state.query.trim();
    if (!opts.onNote || !notes() || !searchable(query)) return;
    hideSuggestion();
    dispatch({ type: "close" });
    opts.onNote(query);
  };

  input.addEventListener("compositionstart", () => (composing = true));
  input.addEventListener("compositionend", () => {
    composing = false;
    input.dispatchEvent(new Event("input"));
  });
  input.addEventListener("input", () => {
    if (composing) return;
    if (hasChoice) {
      hasChoice = false;
      opts.onEdit();
    }
    const text = input.value;
    state = reduce(state, { type: "input", text });
    search(text);
    checkSpelling(text);
  });
  input.addEventListener("focus", () => dispatch({ type: "focus" }));
  input.addEventListener("blur", () => dispatch({ type: "close" }));
  input.addEventListener("keydown", (ev) => {
    if (ev.isComposing) return;
    switch (ev.key) {
      case "ArrowDown":
        ev.preventDefault();
        if (!state.open && hits.length === 0 && extras.length === 0 && status === "idle") search(state.query);
        dispatch({ type: "down" });
        break;
      case "ArrowUp":
        if (state.open) ev.preventDefault();
        dispatch({ type: "up" });
        break;
      case "Enter":
        if ((ev.ctrlKey || ev.metaKey) && notes() && !hasChoice) {
          ev.preventDefault();
          saveNote();
        } else if (state.open && state.active >= 0) {
          ev.preventDefault();
          choose(state.active);
        } else if (state.open || !hasChoice) {
          // No row picked: never submit the form with a stale or missing food.
          ev.preventDefault();
        }
        break;
      case "Tab":
        if (state.open && state.active >= 0) choose(state.active);
        break;
      case "Escape":
        if (state.open || input.value) ev.preventDefault();
        if (!state.open && hasChoice) {
          hasChoice = false;
          opts.onEdit();
        }
        hideSuggestion();
        dispatch({ type: "escape" });
        if (!state.open && !state.query) search("");
        break;
    }
  });
  // Keep focus in the field while clicking a row, then choose it.
  list.addEventListener("mousedown", (ev) => ev.preventDefault());
  list.addEventListener("click", (ev) => {
    const li = (ev.target as Element).closest<HTMLElement>("li[role=option]");
    if (!li) return;
    const row = [...list.querySelectorAll("li[role=option]")].indexOf(li);
    if (row >= 0) choose(row);
  });

  return {
    element,
    input,
    get hasChoice() {
      return hasChoice;
    },
    reset() {
      hasChoice = false;
      input.value = "";
      hideSuggestion();
      state = reduce(state, { type: "input", text: "" });
      search("");
      dispatch({ type: "close" });
    },
    showChoice(text) {
      hasChoice = true;
      hideSuggestion();
      dispatch({ type: "chosen", text });
    },
    refresh() {
      if (!hasChoice) search(state.query);
    },
    dispose() {
      hideSuggestion();
      phone.dispose();
      unfollow?.();
    },
  };
}
