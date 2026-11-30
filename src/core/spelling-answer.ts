/**
 * What an on-device model is asked about a food search, and how its answer is checked (DR-52). It only offers a
 * "Did you mean": the user decides, because a misspelling may be what they want to log.
 */

import { editDistance } from "./amount-answer";

/** Sent once per session. Brands and words that are already right come back as they are. */
export const SPELLING_INSTRUCTIONS: readonly { readonly role: "system" | "user" | "assistant"; readonly content: string }[] = [
  {
    role: "system",
    content:
      "You fix spelling mistakes in a search for a food or drink. Correct only words that are misspelt. " +
      "Keep the words, their order, brand names and abbreviations as typed. Never replace a food with another one. " +
      "If nothing is misspelt, give the text back unchanged.",
  },
  { role: "user", content: '"cappucino"' },
  { role: "assistant", content: '{"corrected":"cappuccino"}' },
  { role: "user", content: '"bannana bread"' },
  { role: "assistant", content: '{"corrected":"banana bread"}' },
  { role: "user", content: '"weet bix"' },
  { role: "assistant", content: '{"corrected":"weet bix"}' },
  { role: "user", content: '"choc chip cookie"' },
  { role: "assistant", content: '{"corrected":"choc chip cookie"}' },
];

export const spellingPrompt = (text: string): string => JSON.stringify(text.trim());

export const SPELLING_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: { corrected: { type: "string" } },
  required: ["corrected"],
  additionalProperties: false,
};

const clean = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * The model's correction of `text`, or undefined when there is none to offer: unchanged but for case and spaces, or
 * too far from what was typed to be a typing mistake ("coke" is not "cola"). `answer` is whatever the model returned.
 */
export function checkSpelling(text: string, answer: unknown): string | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const { corrected } = answer as Record<string, unknown>;
  if (typeof corrected !== "string") return undefined;
  const typed = clean(text);
  const fixed = clean(corrected);
  if (!fixed || fixed === typed) return undefined;
  return editDistance(typed, fixed) <= Math.floor(typed.length / 3) ? fixed : undefined;
}
