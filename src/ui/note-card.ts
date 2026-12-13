import { byNoteTime, type QuickNote } from "../core/note";
import { civilDate, dayLabel } from "../core/time";
import { mealLabel } from "../health/mapping";
import { el, replaceChildren } from "./dom";
import { glyph } from "./glyphs";
import { infoTip } from "./info-tip";

/** A note's time on the clock, e.g. "12:40". */
export function clockTime(ms: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}

/** The civil day a note is about: the day of its time, where the user is. */
export const noteDay = (note: Pick<QuickNote, "time">): string => civilDate(new Date(note.time));

/** What a note says, or that it is a photo, for a note with none. */
export const noteLabel = (note: Pick<QuickNote, "text">): string => note.text || "Photo";

/**
 * A note's photo, small. Until it has loaded, a plain tile holds its place, so that the line doesn't move. Nothing for
 * a note without one. `onOpen` shows it larger.
 */
export function noteThumb(note: QuickNote, photo: string | undefined, className = "note-thumb"): HTMLElement | false {
  if (!note.hasPhoto) return false;
  return el("span", { class: className, "aria-hidden": "true" }, photo ? el("img", { src: photo, alt: "" }) : glyph("camera"));
}

export interface NoteCardState {
  readonly notes: readonly QuickNote[];
  readonly loading: boolean;
  readonly error: string;
  readonly offline: boolean;
  /** Notes dismissed in this session: still shown in place, with an undo. */
  readonly dismissed: readonly QuickNote[];
  readonly busy: ReadonlySet<string>;
  /** Why something failed, by note. */
  readonly messages: ReadonlyMap<string, { readonly text: string; readonly error: boolean }>;
  /** Photos loaded so far, by note, as data URLs. */
  readonly photos: ReadonlyMap<string, string>;
  readonly today: string;
}

export interface NoteCardActions {
  /** Open the capture sheet, for a note about now. */
  readonly onNew: () => void;
  /** Log the note: the log form takes over, with the note pinned above its entries. */
  readonly onLog: (note: QuickNote) => void;
  readonly onDismiss: (note: QuickNote) => void;
  readonly onRestore: (note: QuickNote) => void;
}

/**
 * The Notes tab (#164): every note still waiting, by day, oldest first, so that the one waiting longest is reached
 * first. Log it opens the log form with the note; Dismiss deletes it, with an undo while the page is open.
 */
export function createNoteCard(actions: NoteCardActions) {
  const list = el("div", { class: "note-list" });
  const status = el("p", { class: "status", role: "status" });
  const newButton = el("button", { type: "button", onclick: () => actions.onNew() }, glyph("note"), "Quick note");
  const element = el(
    "div",
    { class: "note-card" },
    el(
      "div",
      { class: "prep-card-head" },
      infoTip(
        "About quick notes",
        "A line or a photo of what you ate, kept to log properly later. A note counts for nothing until it is logged.",
        "Save one with Quick note, or from the search box with Save as a quick note (Ctrl Enter).",
        "Log it turns a note into diary entries, on the note's day and time unless you change them, and then deletes the note.",
      ),
      newButton,
    ),
    status,
    list,
  );

  function noteRow(note: QuickNote, s: NoteCardState, dismissed: boolean): HTMLElement {
    const busy = s.busy.has(note.id);
    const message = s.messages.get(note.id);
    if (dismissed) {
      return el(
        "div",
        { class: "note-item dismissed", "data-note": note.id },
        el("span", { class: "note-text" }, noteLabel(note)),
        el("span", { class: "note-meta" }, "Dismissed"),
        el("button", { type: "button", class: "link", disabled: busy || s.offline, onclick: () => actions.onRestore(note) }, "Undo"),
        message && el("p", { class: message.error ? "status error" : "status", role: message.error ? "alert" : "status" }, message.text),
      );
    }
    const when = [clockTime(note.time), note.mealType && mealLabel(note.mealType).toLowerCase()].filter(Boolean).join(", ");
    return el(
      "div",
      { class: "note-item", "data-note": note.id },
      noteThumb(note, s.photos.get(note.id)) || el("span", { class: "note-thumb text-only", "aria-hidden": "true" }, glyph("note")),
      el("div", { class: "note-body" }, el("p", { class: "note-text" }, noteLabel(note)), el("p", { class: "note-meta" }, when)),
      el("button", { type: "button", class: "primary", disabled: busy, onclick: () => actions.onLog(note) }, "Log it"),
      el(
        "button",
        { type: "button", class: "icon", disabled: busy || s.offline, "aria-label": `Dismiss the note ${noteLabel(note)}`, title: "Dismiss", onclick: () => actions.onDismiss(note) },
        glyph("cross"),
      ),
      message && el("p", { class: message.error ? "status error" : "status", role: message.error ? "alert" : "status" }, message.text),
    );
  }

  function update(next: NoteCardState) {
    newButton.disabled = next.offline;
    status.textContent = next.loading ? "Loading…" : next.error;
    status.classList.toggle("error", !next.loading && Boolean(next.error));
    const live = new Set(next.notes.map((n) => n.id));
    const rows = [...next.notes.map((note) => ({ note, dismissed: false })), ...next.dismissed.filter((n) => !live.has(n.id)).map((note) => ({ note, dismissed: true }))].sort((a, b) =>
      byNoteTime(a.note, b.note),
    );
    const days = new Map<string, typeof rows>();
    for (const r of rows) days.set(noteDay(r.note), [...(days.get(noteDay(r.note)) ?? []), r]);
    replaceChildren(
      list,
      rows.length === 0 && !next.loading
        ? el("p", { class: "empty" }, "No notes waiting.")
        : [...days].map(([day, dayRows]) =>
            el(
              "section",
              { class: "note-day", "data-day": day },
              el("h3", { class: day === next.today ? "today" : "" }, dayLabel(day, next.today)),
              ...dayRows.map((r) => noteRow(r.note, next, r.dismissed)),
            ),
          ),
    );
  }

  return { element, update };
}

export type NoteCard = ReturnType<typeof createNoteCard>;
