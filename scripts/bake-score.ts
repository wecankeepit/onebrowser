/**
 * Prints the bake-off's table (plans cd0de70, 0ff3058): each model's replayed calls held to Gemini's kept answers.
 *
 *   node scripts/bake-score.ts                     every bake file under the daemon's outputs, a column per model
 *   node scripts/bake-score.ts --since <ISO time>  only the calls kept or reused since then (run 28's)
 *   node scripts/bake-score.ts --gemini            Gemini's kept answers to the same calls as a column too: only
 *                                                  the calls a bake replayed, as a later make's are another model's
 *   node scripts/bake-score.ts --data <dir>        under another bmoretgif folder (a fixture, a copy)
 *
 * The bake leaves `<hash>.call.json` and `<hash>.bake.<provider>.<model>.json` beside each kept answer. Everything
 * it does is in src/bmoretgif/bake-score.ts; this file reads the files and prints. A kept answer is read as a file,
 * never through readOutput, which would mark it used.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cardBudget } from "../src/bmoretgif/card.ts";
import { quotedStart } from "../src/bmoretgif/check.ts";
import { BMORETGIF_DIR } from "../src/bmoretgif/files.ts";
import { type BakeRecord, type BakeStage, bakeFileName, bakeModel, bakeRecord, type KeptCall, readCheckCall, stageOf, scoreBlurb, scoreCheck, scoreTrailer, type SpotCheck, stageTable, type StageScore } from "../src/bmoretgif/bake-score.ts";
import type { CheckVerdicts } from "../src/bmoretgif/check.ts";
import type { Trailer } from "../src/bmoretgif/trailer.ts";

const args = process.argv.slice(2);
const option = (name: string): string | null => {
  const at = args.indexOf(name);
  return at >= 0 ? args.splice(at, 2)[1]! : null;
};
const root = option("--data") ?? BMORETGIF_DIR;
const since = option("--since");
const gemini = args.includes("--gemini");
const unknown = args.filter((a) => a !== "--gemini");
if (unknown.length) {
  console.error(`not an option: ${unknown.join(" ")}`);
  process.exit(1);
}

const kept = (hash: string): unknown => {
  if (!/^[0-9a-f]{64}$/.test(hash)) return undefined;
  try {
    return (JSON.parse(readFileSync(join(root, "outputs", hash.slice(0, 2), `${hash}.json`), "utf8")) as { value?: unknown }).value;
  } catch {
    return undefined;
  }
};

/** The owner's spot checks on run 26 (plan 80b1c83), on the same cards in the make the bake replays: its two genuine conflicts, and the cards read again. */
const SPOTS: SpotCheck[] = [
  {
    stage: "check",
    title: /^Off the Page/i,
    label: "Off the Page's times stay a flag",
    passes: (a, r) => {
      const v = a as CheckVerdicts;
      const call = readCheckCall(r.user ?? "");
      return !v.times.ok && !(call.weekend && quotedStart(v.times.quote, v.times.start, call.quotable, call.weekend));
    },
  },
  { stage: "check", title: /^Flip the House/i, label: "Flip the House's place stays a flag", passes: (a) => !(a as CheckVerdicts).place.ok },
  { stage: "blurb", title: /T4T ?fest/i, label: "T4Tfest's place is Peabody Heights", passes: (a) => /peabody heights/i.test(`${(a as { place: string | null }).place ?? ""} ${(a as { blurb: string }).blurb}`) },
  { stage: "blurb", title: /^Different Words for Happiness/i, label: "Different Words names Everyman", passes: (a) => /everyman/i.test((a as { blurb: string }).blurb) },
  { stage: "trailer", title: /^Different Words for Happiness/i, label: "Different Words keeps the production's video", passes: (a) => (a as Trailer).about === "happening" && /different words for happiness/i.test((a as Trailer).title ?? "") },
  { stage: "trailer", title: /T4T ?fest/i, label: "T4Tfest keeps bloody crying twinks", passes: (a) => /bloody crying twinks/i.test(`${(a as Trailer).title ?? ""} ${(a as Trailer).channel ?? ""} ${(a as Trailer).human ?? ""}`) },
];

const json = (path: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const byModel = new Map<string, BakeRecord[]>();
const add = (model: string, record: BakeRecord) => byModel.set(model, [...(byModel.get(model) ?? []), record]);
const outputs = join(root, "outputs");
const after = since ? Date.parse(since) : null;
for (const shard of readdirSync(outputs).filter((d) => /^[0-9a-f]{2}$/.test(d))) {
  const names = readdirSync(join(outputs, shard));
  for (const name of names.filter((n) => n.endsWith(".call.json"))) {
    const path = join(outputs, shard, name);
    if (after !== null && statSync(path).mtimeMs < after) continue;
    const call = json(path) as KeptCall | null;
    const stage = call ? stageOf(call) : null;
    if (!call || !stage) continue;
    const hash = name.slice(0, 64);
    const bakes = names.filter((n) => n.startsWith(`${hash}.bake.`));
    for (const baked of bakes) {
      const file = bakeFileName(baked);
      const body = json(join(outputs, shard, baked));
      if (file && body) add(bakeModel(file, body), bakeRecord(hash, stage, call, body));
    }
    // Plan fb2f68f: runs 29 and 30 kept Luna's answers beside run 28's, inside the same --since; only a replayed call's is Gemini's.
    const answer = gemini && bakes.length > 0 ? kept(hash) : undefined;
    if (answer !== undefined) add("gemini-2.5-flash", bakeRecord(hash, stage, call, { value: answer, usage: (answer as { usage?: unknown } | null)?.usage ?? null }));
  }
}
if (byModel.size === 0) {
  console.error(`no records: no bake files under ${join(root, "outputs")}${since ? ` since ${since}` : ""}`);
  process.exit(1);
}

const most = cardBudget(null).descriptionChars;
for (const stage of ["check", "blurb", "trailer"] as BakeStage[]) {
  const scores: { model: string; score: StageScore }[] = [];
  for (const [model, records] of byModel) {
    const mine = records.filter((r) => r.stage === stage);
    if (mine.length === 0) continue;
    scores.push({ model, score: stage === "check" ? scoreCheck(mine, kept, SPOTS) : stage === "blurb" ? scoreBlurb(mine, kept, SPOTS, most) : scoreTrailer(mine, kept, SPOTS) });
  }
  if (scores.length) console.log(`${stageTable(stage, scores)}\n`);
}
