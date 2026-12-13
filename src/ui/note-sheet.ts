import { guessMeal, MAX_NOTE_TEXT, noteProblem, type NoteDraft } from "../core/note";
import { MEAL_TYPES } from "../health/mapping";
import type { MealType } from "../health/types";
import { describeError, logger } from "../debug/log";
import { el, errorMessage, replaceChildren } from "./dom";
import { glyph, mealGlyph } from "./glyphs";
import { clockTime } from "./note-card";
import { shrinkPhoto } from "./photo";

const log = logger("quick-note");

export interface NoteSheetOptions {
  /** Saves the note; throws why it failed, and the sheet then stays open with what was entered. */
  readonly onSave: (draft: NoteDraft) => Promise<void>;
}

/**
 * The quick note sheet (#164): a line of text, a photo, or both, and the meal, guessed from the clock. Made to be done
 * in a few seconds at the table, so it asks for nothing else: the note is about now, and is logged properly later. A
 * modal dialog, which a phone shows as a sheet from the bottom of the screen.
 */
export function createNoteSheet(opts: NoteSheetOptions) {
  let photo: string | null = null;
  let mealType: MealType | null = null;
  let opened = Date.now();
  let saving = false;

  const when = el("span", { class: "note-sheet-when" });
  const text = el("textarea", { id: "note-text", rows: 3, maxlength: MAX_NOTE_TEXT, placeholder: "What did you have?", autocomplete: "off" });
  const file = el("input", { id: "note-photo", type: "file", accept: "image/*", capture: "environment", class: "visually-hidden", tabindex: -1 });
  const photoButton = el("button", { type: "button", onclick: () => file.click() }, glyph("camera"), el("span", {}, "Take a photo"));
  const preview = el("div", { class: "note-sheet-photo", hidden: true });
  const status = el("p", { class: "status", role: "status" });
  const save = el("button", { type: "submit", class: "primary" }, "Save note");
  const mealButtons = MEAL_TYPES.map(({ value, label }) =>
    el(
      "button",
      {
        type: "button",
        class: "meal-choice",
        title: label,
        "aria-label": label,
        onclick: () => {
          mealType = mealType === value ? null : value;
          syncMeal();
        },
      },
      mealGlyph(value),
    ),
  );
  const syncMeal = () => mealButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(MEAL_TYPES[i]!.value === mealType)));

  const form = el(
    "form",
    { class: "note-sheet-form", method: "dialog", novalidate: true },
    el(
      "div",
      { class: "note-sheet-head" },
      el("h2", {}, "Quick note"),
      when,
      el("button", { type: "button", class: "icon", "aria-label": "Close", title: "Close", onclick: () => close() }, glyph("cross")),
    ),
    el("label", { for: "note-text", class: "visually-hidden" }, "What you ate"),
    text,
    el("div", { class: "note-sheet-photo-row" }, preview, photoButton, file),
    el("fieldset", { class: "meal-picker note-sheet-meal" }, el("legend", { class: "visually-hidden" }, "Meal"), ...mealButtons),
    status,
    el("div", { class: "actions" }, save),
  );
  const element = el("dialog", { class: "note-sheet", "aria-labelledby": "note-sheet-title" }, form);
  form.querySelector("h2")!.id = "note-sheet-title";

  const say = (message: string, error = false) => {
    status.textContent = message;
    status.classList.toggle("error", error);
  };

  const showPhoto = () => {
    preview.hidden = !photo;
    replaceChildren(
      preview,
      photo && el("img", { src: photo, alt: "The photo for this note" }),
      photo &&
        el(
          "button",
          {
            type: "button",
            class: "icon",
            "aria-label": "Remove the photo",
            title: "Remove the photo",
            onclick: () => {
              photo = null;
              showPhoto();
              photoButton.focus();
            },
          },
          glyph("cross"),
        ),
    );
    photoButton.lastElementChild!.textContent = photo ? "Another photo" : "Take a photo";
  };

  file.addEventListener("change", () => {
    const chosen = file.files?.[0];
    file.value = "";
    if (!chosen) return;
    say("Getting the photo ready…");
    shrinkPhoto(chosen).then(
      (url) => {
        photo = url;
        say("");
        showPhoto();
      },
      (e: unknown) => {
        log.warn("The photo could not be used", describeError(e));
        say(`The photo could not be used: ${errorMessage(e)}`, true);
      },
    );
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void submit();
  });
  // Ctrl+Enter in the text saves, as it does in the search.
  text.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      void submit();
    }
  });

  async function submit() {
    if (saving) return;
    const draft: NoteDraft = { text: text.value.trim(), photo, time: opened, mealType };
    const problem = noteProblem(draft);
    if (problem) {
      say(problem, true);
      text.focus();
      return;
    }
    saving = true;
    save.disabled = true;
    say("Saving…");
    try {
      await opts.onSave(draft);
      close();
    } catch (e) {
      say(errorMessage(e), true);
    } finally {
      saving = false;
      save.disabled = false;
    }
  }

  function open() {
    opened = Date.now();
    when.textContent = `Today, ${clockTime(opened)}`;
    text.value = "";
    photo = null;
    mealType = guessMeal(new Date(opened));
    syncMeal();
    showPhoto();
    say("");
    if (!element.isConnected) document.body.append(element);
    element.showModal();
    text.focus();
  }

  function close() {
    if (element.open) element.close();
  }

  return { element, open, close };
}

export type NoteSheet = ReturnType<typeof createNoteSheet>;
