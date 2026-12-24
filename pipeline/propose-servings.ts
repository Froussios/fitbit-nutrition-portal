/**
 * Asks a model, one food at a time, whether each generic food comes in natural units and how much they weigh:
 *
 *   npm run propose:servings -- [--out proposals.jsonl] [--limit N] [--ids afcd:F000091,...] [--shard 1/4]
 *                               [--concurrency 8] [--model claude-haiku-5-5]
 *   npm run propose:servings -- --merge proposals.jsonl [more.jsonl ...]
 *
 * Each food gets its own small agent: a `claude -p` run with a short prompt, web search and nothing else, answering
 * in JSON. Answers go to the JSONL file as they come, so a stopped run carries on where it left off; foods that
 * already have an entry in pipeline/generic-servings.json are not asked again. `--merge` checks the answers and
 * adds the usable ones to that file; `npm run build:generics` then applies them (docs/FOOD_SEARCH.md section 13.2).
 * Needs Claude Code signed in (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY). The "Generic servings" workflow runs it.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { GenericRow, GenericsFile } from "../src/food/generics-format";
import { formatOverrides, invalidOverride, overrideKey, type ServingOverride, type ServingOverridesFile } from "./serving-overrides";

const GENERICS = "src/food/data/generics.json";
const OVERRIDES = "pipeline/generic-servings.json";
const TIMEOUT_MS = 180_000;

const SYSTEM = `You add natural serving units to one food in a food diary's database.

A natural unit is a whole, countable item that people eat or count: one fruit or vegetable of a given size, an egg, a slice of bread or cheese, a biscuit, a bar, a fillet, a drumstick, a sausage, a bread roll, a muffin. Cups, spoons, weights, volumes and "1 serving" are NOT natural units. Foods eaten in uncountable amounts have none: flour, sugar, rice, milk, oil, juice, spices, sauces, spreads, soups, most mixed dishes and drinks.

If the food has natural units, give the typical sizes (small, medium, large where sizes vary; up to 4 servings). The grams are the weight of the food exactly as its name describes it: the edible part only (no core, stone, peel, shell or bone) unless the name says the part is included, and cooked weight for a cooked food. USDA portion weights for whole fruit, vegetables and eggs are already the edible part: do not take peel, stone or shell off them again. Do not repeat a serving the food already has.

Labels: lowercase, start with "1 ", name the unit, at most 40 characters, no weights in the label. Examples: "1 small apple", "1 medium apple", "1 large apple", "1 slice", "1 egg", "1 fillet".

Use what you know of reference portion data (USDA FoodData Central, FSANZ AUSNUT measures). Search the web only if you are unsure of the typical weight, at most twice. In "source", name your source in a few words; in "justification", say in one short sentence how you got the weights.`;

const SCHEMA = {
  type: "object",
  properties: {
    has_natural_units: { type: "boolean" },
    servings: {
      type: "array",
      items: { type: "object", properties: { label: { type: "string" }, grams: { type: "number" } }, required: ["label", "grams"] },
    },
    source: { type: "string" },
    justification: { type: "string" },
  },
  required: ["has_natural_units", "servings", "source", "justification"],
} as const;

const SOURCE_NAMES: Record<string, string> = { afcd: "Australian Food Composition Database (AFCD)", fndds: "USDA FNDDS" };

export interface Proposal {
  readonly key: string;
  readonly name: string;
  readonly by: string;
  readonly answer?: { has_natural_units: boolean; servings: { label: string; grams: number }[]; source: string; justification: string };
  readonly error?: string;
}

function prompt(row: GenericRow): string {
  const existing = row[7].length ? row[7].map(([l, g]) => `${l} (${g} g)`).join("; ") : "none";
  return `Food: "${row[2]}"\nFrom: ${SOURCE_NAMES[row[0]] ?? row[0]}\nNutrients are per 100 ${row[3]}.\nServings it already has: ${existing}`;
}

function ask(row: GenericRow, model: string): Promise<Proposal> {
  const base = { key: overrideKey(row), name: row[2], by: model };
  const args = [
    "-p", prompt(row),
    "--model", model,
    "--system-prompt", SYSTEM,
    "--tools", "WebSearch",
    "--allowedTools", "WebSearch",
    "--output-format", "json",
    "--json-schema", JSON.stringify(SCHEMA),
    "--no-session-persistence",
    "--disable-slash-commands",
    "--strict-mcp-config",
  ];
  return new Promise((resolve) => {
    const child = spawn("claude", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d));
    child.stderr.on("data", (d: Buffer) => (err += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(out) as { structured_output?: Proposal["answer"]; result?: string; is_error?: boolean };
        const answer = result.structured_output ?? (JSON.parse(result.result ?? "") as Proposal["answer"]);
        if (result.is_error || !answer || typeof answer.has_natural_units !== "boolean") throw new Error(out.slice(0, 300));
        resolve({ ...base, answer });
      } catch {
        resolve({ ...base, error: `exit ${code}: ${(err || out).slice(0, 300)}` });
      }
    });
  });
}

function readJsonl(path: string): Proposal[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Proposal);
}

function toOverride(p: Proposal): ServingOverride | undefined {
  if (!p.answer) return undefined;
  const a = p.answer;
  const servings = a.has_natural_units ? a.servings.map((s) => [s.label.trim().toLowerCase().slice(0, 60), Math.round(s.grams * 10) / 10] as const) : [];
  const why = `${a.source.trim()}: ${a.justification.trim()}`.replace(/\s+/g, " ").slice(0, 240);
  return { name: p.name, natural: a.has_natural_units, servings, why, by: p.by };
}

function merge(paths: readonly string[]): void {
  const file = JSON.parse(readFileSync(OVERRIDES, "utf8")) as ServingOverridesFile;
  const foods: Record<string, ServingOverride> = { ...file.foods };
  let added = 0;
  const rejected: string[] = [];
  let failed = 0;
  for (const p of paths.flatMap(readJsonl)) {
    if (foods[p.key]) continue;
    const o = toOverride(p);
    if (!o) {
      failed++;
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
  writeFileSync(OVERRIDES, formatOverrides({ ...file, foods }));
  for (const r of rejected) process.stderr.write(`rejected ${r}\n`);
  process.stdout.write(`${OVERRIDES}: added ${added}, rejected ${rejected.length}, unanswered ${failed}, ${Object.keys(foods).length} in all\n`);
}

async function propose(argv: readonly string[]): Promise<void> {
  const opt = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const out = opt("out") ?? "proposals.jsonl";
  const model = opt("model") ?? "claude-haiku-5-5";
  const concurrency = Number(opt("concurrency") ?? 8);
  const limit = Number(opt("limit") ?? Infinity);
  const ids = opt("ids")?.split(",").filter(Boolean);
  const [shard, shards] = (opt("shard") ?? "1/1").split("/").map(Number) as [number, number];

  const generics = JSON.parse(readFileSync(GENERICS, "utf8")) as GenericsFile;
  const overrides = JSON.parse(readFileSync(OVERRIDES, "utf8")) as ServingOverridesFile;
  const done = new Set(readJsonl(out).filter((p) => p.answer).map((p) => p.key));
  const todo = generics.foods
    .filter((row, i) => (ids ? ids.includes(overrideKey(row)) : i % shards === shard - 1))
    .filter((row) => !overrides.foods[overrideKey(row)] && !done.has(overrideKey(row)))
    .slice(0, limit);
  process.stdout.write(`Asking ${model} about ${todo.length} foods, ${concurrency} at a time\n`);

  let next = 0;
  let answered = 0;
  let failed = 0;
  const started = Date.now();
  const worker = async () => {
    while (next < todo.length) {
      const row = todo[next++]!;
      let p = await ask(row, model);
      if (p.error) p = await ask(row, model);
      appendFileSync(out, `${JSON.stringify(p)}\n`);
      if (p.error) {
        failed++;
        process.stderr.write(`${p.key}: ${p.error}\n`);
      } else answered++;
      if ((answered + failed) % 50 === 0) process.stdout.write(`${answered + failed}/${todo.length} in ${Math.round((Date.now() - started) / 1000)} s, ${failed} failed\n`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  process.stdout.write(`Done: ${answered} answered, ${failed} failed, in ${Math.round((Date.now() - started) / 1000)} s\n`);
}

const argv = process.argv.slice(2);
const run = argv[0] === "--merge" ? Promise.resolve(merge(argv.slice(1))) : propose(argv);
run.catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  process.exit(1);
});
