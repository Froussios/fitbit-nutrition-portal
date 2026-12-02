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
      "Keep every word, their order, brand names and abbreviations as typed. Never add, remove or reorder words, " +
      "and never replace a word or a food with another one, even to make the search broader or more common. " +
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
  { role: "user", content: '"domino\'s medium pizza"' },
  { role: "assistant", content: '{"corrected":"domino\'s medium pizza"}' },
  { role: "user", content: '"skinny lattte"' },
  { role: "assistant", content: '{"corrected":"skinny latte"}' },
];

export const spellingPrompt = (text: string): string => JSON.stringify(text.trim());

export const SPELLING_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: { corrected: { type: "string" } },
  required: ["corrected"],
  additionalProperties: false,
};

const clean = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/** Without the spaces and hyphens that may join or split words: "weet bix", "weetbix" and "weet-bix" are the same. */
const joined = (text: string) => text.replace(/[\s-]+/g, "");

/** Whether `fixed` is a typing mistake away from `typed`, one word: at most one edit per three letters typed. */
const isTypoOf = (typed: string, fixed: string) => editDistance(typed, fixed) <= Math.floor(typed.length / 3);

/**
 * The model's correction of `text`, or undefined when there is none to offer: unchanged but for case and spaces, or not
 * a fix of typing mistakes. A fix keeps every word in its order, each a typing mistake away from the one typed, so
 * `coke` cannot become `cola` nor "domino's medium pizza" "domino's pizza". Words may only be joined or split when
 * nothing else changes ("pea nut butter" for "peanut butter"). `answer` is whatever the model returned.
 */
export function checkSpelling(text: string, answer: unknown): string | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const { corrected } = answer as Record<string, unknown>;
  if (typeof corrected !== "string") return undefined;
  const typed = clean(text);
  const fixed = clean(corrected);
  if (!fixed || fixed === typed) return undefined;
  const typedWords = typed.split(" ");
  const fixedWords = fixed.split(" ");
  if (typedWords.length !== fixedWords.length) return joined(typed) === joined(fixed) ? fixed : undefined;
  return typedWords.every((word, i) => isTypoOf(word, fixedWords[i]!)) ? fixed : undefined;
}
