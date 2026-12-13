/**
 * Quick notes (#164): a line of unpolished text or a photo, filed when something is eaten and turned into diary entries
 * later. A note is not in the diary, so it counts for nothing until it is logged. Pure, and shared by the browser and
 * the API.
 */

import type { MealType } from "../health/types";

/** The same shape as a prep's or meal's ID. */
export const NOTE_ID = /^[a-z0-9]{8,16}$/;
/** The longest note text, in characters. A note is a line, not a recipe. */
export const MAX_NOTE_TEXT = 500;
/**
 * The longest photo, as a data URL, in characters: about 210 KB of JPEG. The browser shrinks a photo to fit (photo.ts),
 * which a phone photo does at 1024 pixels on its long side.
 */
export const MAX_NOTE_PHOTO = 280_000;
/** A JPEG data URL, which is all a note's photo may be. */
export const PHOTO_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
/** The meals a note can be filed under, as in the log form (DR-56). */
export const NOTE_MEALS: readonly MealType[] = ["BREAKFAST", "LUNCH", "DINNER", "SNACK"];

export interface QuickNote {
  readonly id: string;
  /** What the user wrote, trimmed. May be empty when there is a photo. */
  readonly text: string;
  /** When it was eaten, in ms: when the note was filed, unless the user changed it. Logging keeps it. */
  readonly time: number;
  readonly mealType: MealType | null;
  /** The photo is fetched on its own (PrepApi.notePhoto), so that the list stays small. */
  readonly hasPhoto: boolean;
  readonly createdAt: number;
}

/** What a note holds when it is saved: its photo too, as a data URL. */
export interface NoteDraft {
  readonly text: string;
  readonly photo: string | null;
  readonly time: number;
  readonly mealType: MealType | null;
}

/** The meal a note filed at `time` is most likely for, from the clock where the user is. */
export function guessMeal(time: Date): MealType {
  const minutes = time.getHours() * 60 + time.getMinutes();
  if (minutes >= 5 * 60 && minutes < 10 * 60 + 30) return "BREAKFAST";
  if (minutes >= 11 * 60 + 30 && minutes < 15 * 60) return "LUNCH";
  if (minutes >= 17 * 60 + 30 && minutes < 21 * 60 + 30) return "DINNER";
  return "SNACK";
}

/** Notes in the order they are shown: oldest first, so that the one waiting longest is reached first. */
export function byNoteTime(a: Pick<QuickNote, "time" | "id">, b: Pick<QuickNote, "time" | "id">): number {
  return a.time - b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Why a note can't be saved, if it can't. */
export function noteProblem(draft: Pick<NoteDraft, "text" | "photo">): string | undefined {
  if (!draft.text.trim() && !draft.photo) return "Write something or take a photo.";
  if (draft.text.trim().length > MAX_NOTE_TEXT) return `A note can be up to ${MAX_NOTE_TEXT} characters.`;
  if (draft.photo && (draft.photo.length > MAX_NOTE_PHOTO || !PHOTO_DATA_URL.test(draft.photo))) return "The photo could not be used.";
  return undefined;
}
