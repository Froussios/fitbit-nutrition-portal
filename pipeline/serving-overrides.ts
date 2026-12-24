import { isRescaledUnit } from "../src/core/portions";
import type { GenericRow } from "../src/food/generics-format";

/**
 * Serving sizes added to generic foods by hand or by a model (docs/FOOD_SEARCH.md section 13.2). The sources give
 * AFCD foods no portions at all, and some FNDDS foods none in natural units, so "1 medium apple" is missing. The
 * additions live in pipeline/generic-servings.json, apart from the generated file, so that every rebuild of
 * src/food/data/generics.json applies them again. Pure: `pipeline/build-generics.ts` reads and writes the files.
 */

export interface ServingOverride {
  /** The food's name when the entry was made: an entry for a renamed food is not applied, since the ID may now mean another food. */
  readonly name: string;
  /** Whether the food is eaten in countable units (a fruit, an egg, a slice), as opposed to by weight or measure. */
  readonly natural: boolean;
  /** Portions to add, as [label, grams of the food as its name describes it]. */
  readonly servings: readonly (readonly [label: string, grams: number])[];
  /** Where the sizes come from, in a few words. */
  readonly why: string;
  /** Who made the entry: a model ID, or "manual". */
  readonly by: string;
  /** Set once a person has checked the entry against a reference. */
  readonly checked?: boolean;
}

export interface ServingOverridesFile {
  readonly about: string;
  /** Keyed by `source:id`, as in "afcd:F000091". */
  readonly foods: Readonly<Record<string, ServingOverride>>;
}

export const overrideKey = (row: Pick<GenericRow, 0 | 1>) => `${row[0]}:${row[1]}`;

const MAX_LABEL = 60;
const MAX_GRAMS = 5000;
/** Household measures and plain amounts are not natural units: the sources list those where they apply. */
const MEASURE = /^1 (cups?|tablespoons?|tbsps?|teaspoons?|tsps?|fl oz|oz|ounces?|g|grams?|ml|millilitres?|milliliters?|serving)\b/i;

/** Why an entry can't be used, or undefined when it can. Checked when entries are added and again when they are applied. */
export function invalidOverride(o: ServingOverride): string | undefined {
  if (!o.name) return "no name";
  if (!o.natural && o.servings.length > 0) return "servings on a food without natural units";
  for (const [label, grams] of o.servings) {
    if (!/^1 \S/.test(label) || label.length > MAX_LABEL) return `label "${label}" must start with "1 " and be at most ${MAX_LABEL} characters`;
    if (MEASURE.test(label) || isRescaledUnit({ name: label, amount: grams, unit: "g" })) return `"${label}" is a measure, not a natural unit`;
    if (!Number.isFinite(grams) || grams <= 0 || grams > MAX_GRAMS) return `"${label}" weighs ${grams} g`;
  }
  const labels = o.servings.map(([l]) => l.toLowerCase());
  if (new Set(labels).size !== labels.length) return "two servings share a label";
  return undefined;
}

export interface AppliedOverrides {
  readonly rows: GenericRow[];
  /** Foods that gained at least one serving. */
  readonly applied: number;
  /** Entries whose food is gone or renamed, or that are invalid: left out, and worth a look after a source update. */
  readonly skipped: readonly string[];
}

/**
 * Adds each food's override servings after the source's own portions, leaving out any whose label the food already
 * has. Rows without an entry are returned as they are.
 */
export function applyServingOverrides(rows: readonly GenericRow[], file: ServingOverridesFile): AppliedOverrides {
  const skipped: string[] = [];
  const used = new Set<string>();
  let applied = 0;
  const out = rows.map((row): GenericRow => {
    const key = overrideKey(row);
    const o = file.foods[key];
    if (!o) return row;
    used.add(key);
    if (o.name !== row[2]) {
      skipped.push(`${key}: entry is for "${o.name}", the food is now "${row[2]}"`);
      return row;
    }
    const problem = invalidOverride(o);
    if (problem) {
      skipped.push(`${key}: ${problem}`);
      return row;
    }
    const have = new Set(row[7].map(([label]) => label.toLowerCase()));
    const added = o.servings.filter(([label]) => !have.has(label.toLowerCase()));
    if (added.length === 0) return row;
    applied++;
    const portions = [...row[7], ...added.map(([label, grams]) => [label, grams] as const)];
    return [row[0], row[1], row[2], row[3], row[4], row[5], row[6], portions];
  });
  for (const key of Object.keys(file.foods)) if (!used.has(key)) skipped.push(`${key}: no such food`);
  return { rows: out, applied, skipped };
}

/** The file as committed: one food per line, sorted, so that a diff shows each change on its own line. */
export function formatOverrides(file: ServingOverridesFile): string {
  const keys = Object.keys(file.foods).sort();
  const lines = keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(file.foods[k])}`);
  return `{"about":${JSON.stringify(file.about)},\n"foods":{\n${lines.join(",\n")}\n}}\n`;
}

/** One model answer, as `npm run propose:servings` writes it. */
export interface Proposal {
  readonly key: string;
  readonly name: string;
  readonly by: string;
  readonly answer?: { has_natural_units: boolean; servings: { label: string; grams: number }[]; source: string; justification: string };
  readonly error?: string;
}

export function toOverride(p: Proposal): ServingOverride | undefined {
  if (!p.answer) return undefined;
  const a = p.answer;
  const servings = a.has_natural_units ? a.servings.map((s) => [s.label.trim().toLowerCase().slice(0, MAX_LABEL), Math.round(s.grams * 10) / 10] as const) : [];
  const why = `${a.source.trim()}: ${a.justification.trim()}`.replace(/\s+/g, " ").slice(0, 240);
  return { name: p.name, natural: a.has_natural_units, servings, why, by: p.by };
}

/** Whether a food needs asking about: it has no entry, or its entry was made under another name. */
export const needsAnswer = (file: ServingOverridesFile, key: string, name: string) => file.foods[key]?.name !== name;

/** Adds the usable answers. An entry stays unless it was made for a food since renamed; answers that fail validation are left out. */
export function mergeProposals(file: ServingOverridesFile, proposals: readonly Proposal[]): { file: ServingOverridesFile; added: number; rejected: string[]; unanswered: number } {
  const foods: Record<string, ServingOverride> = { ...file.foods };
  let added = 0;
  let unanswered = 0;
  const rejected: string[] = [];
  for (const p of proposals) {
    if (!needsAnswer({ ...file, foods }, p.key, p.name)) continue;
    const o = toOverride(p);
    if (!o) {
      unanswered++;
      continue;
    }
    const problem = invalidOverride(o);
    if (problem) {
      rejected.push(`${p.key} ${p.name}: ${problem}`);
      continue;
    }
    foods[p.key] = o;
    added++;
  }
  return { file: { ...file, foods }, added, rejected, unanswered };
}
