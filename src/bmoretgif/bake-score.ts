/**
 * The bake-off's scoring (plan cd0de70): one stage's calls, replayed against another model, held to the answers
 * Gemini gave to the very same calls (kept by their hash), and to the material the call carried. Pure: the records
 * and the kept answers come in, numbers go out; scripts/bake-score.ts reads them off the disk and prints the table.
 *
 * A record is one replayed call: its stage, its hash (which finds Gemini's kept answer), the card, the call's own
 * words (the material a fix is held to is read back off them), the answer, its tokens and time, and the re-asks a
 * schema miss cost. A call the model refused or failed carries `error` and no answer.
 */
import { quotedStart, quotedVenue, validCheck, type CheckVerdicts } from "./check.ts";
import { blurbProblem, stockOpening, venueKey } from "./issue.ts";
import { pickTrailer, type Video } from "./trailer.ts";
import type { Weekend } from "./weekend.ts";

export type BakeStage = "check" | "blurb" | "trailer";

export interface BakeUsage {
  promptTokens?: number | null;
  outputTokens?: number | null;
  thinkingTokens?: number | null;
}

export interface BakeRecord {
  stage: BakeStage;
  hash: string;
  card?: string | null;
  system?: string;
  user?: string;
  /** How many pictures the call carried. */
  images?: number;
  answer: unknown;
  usage?: BakeUsage | null;
  ms?: number | null;
  schemaRetries?: number;
  error?: string | null;
}

/** Dollars per million tokens, in and out (thinking is billed as output). */
export interface Prices {
  in: number;
  out: number;
}

/** The Portal's prices on 26 October (plan cd0de70), and Gemini's for the reference. */
export const PRICES: Readonly<Record<string, Prices>> = {
  "openai/gpt-6-luna": { in: 0.1, out: 0.5 },
  "anthropic/claude-haiku-5.5": { in: 0.1, out: 0.5 },
  "qwen/qwen3.8-flash": { in: 0.15, out: 0.47 },
  "z-ai/glm-5.3-flash": { in: 0.12, out: 0.4 },
  "gemini-2.5-flash": { in: 0.3, out: 2.5 },
};

/** A spot check the owner made on a real card: the card by its title, and what a right answer does. */
export interface SpotCheck {
  stage: BakeStage;
  /** Matched against the card's title as the call names it. */
  title: RegExp;
  label: string;
  /** True when the answer passes; given the stage's parsed answer and the call. */
  passes: (answer: unknown, record: BakeRecord) => boolean;
}

export interface Ratio {
  n: number;
  of: number;
}

export interface Common {
  calls: number;
  answered: number;
  errors: number;
  /** Answers that are no answer by the stage's own test, after any re-ask. */
  schemaMisses: number;
  schemaRetries: number;
  /** Records whose hash found no kept answer: not scored against Gemini. */
  unreferenced: number;
  promptTokens: number;
  outputTokens: number;
  /** Calls whose tokens were not said. */
  untokened: number;
  ms: number[];
  spots: { label: string; passed: boolean | null }[];
}

export const CHECK_FIELDS = ["place", "times", "primary", "picture", "description", "duplicate"] as const;
export type CheckField = (typeof CHECK_FIELDS)[number];

export interface CheckScore extends Common {
  stage: "check";
  /** Per field: the same verdict as Gemini's; `strict` the times Gemini said ok and this said wrong, `lax` the other way. */
  fields: Record<CheckField, { same: number; of: number; strict: number; lax: number }>;
  /** Fixes given, and those the call's own material bears out, by kind. */
  fixes: Record<"times" | "place" | "primary" | "picture" | "duplicate", { given: number; matched: number; asGemini: number }>;
  /** Calls with pictures: the picture verdict as Gemini's, and reasons that say no picture was seen. */
  pictures: { calls: number; same: number; blind: number };
}

export interface BlurbScore extends Common {
  stage: "blurb";
  stock: number;
  chars: number[];
  over: number;
  /** People named, as Gemini's (Jaccard, summed), and names not found in the call's sources. */
  peopleJaccard: number;
  peopleInvented: number;
  peopleNamed: number;
  /** A place given; one the sources hold; one the same as Gemini's. */
  place: { given: number; quoted: number; asGemini: number };
  /** Of the calls whose title does not name the venue listed: blurbs that name it. */
  namesPlace: Ratio;
  /** Capitalised words the sources do not hold, summed, and blurbs with any. */
  unsupported: { words: number; blurbs: number };
}

export interface TrailerScore extends Common {
  stage: "trailer";
  /** The video the code keeps from the answer: the same as from Gemini's (none counts), and those where both keep one. */
  pick: { same: number; of: number; bothSome: number; sameSome: number; onlyThis: number; onlyGemini: number };
  /** Confident matches, against Gemini's (by video and kind). */
  confident: { given: number; asGemini: number; gemini: number };
}

export type StageScore = CheckScore | BlurbScore | TrailerScore;

/* ---------- the files the bake leaves (plan ae7e658) ---------- */

/**
 * A kept call, `<hash>.call.json` beside its answer (files.ts's KeptCall, plan 0ff3058): its kind and stage, the
 * happening it was for, its words and schema, its pictures by their bytes' hash.
 */
export interface KeptCall {
  kind?: string;
  stage?: string | null;
  /** The happening it was for: files.ts writes `card`; plan 0ff3058 calls it the happening. */
  card?: string | null;
  happening?: string | null;
  system?: string | null;
  user?: string | null;
  schema?: { properties?: Record<string, unknown> } | null;
  /** Its pictures, by either name the call file has carried. */
  pictures?: readonly unknown[];
  images?: readonly unknown[];
}

/** The stage a kept call is, or null for one the bake-off does not score (the image model, the grounded calls, the rest). */
export function stageOf(call: KeptCall): BakeStage | null {
  const props = call.schema?.properties ?? {};
  if (call.stage === "check" || call.stage === "blurb" || call.stage === "trailer") return call.stage;
  if (call.kind === "check") return "check";
  // BLURB_SCHEMA is the only one with a blurb.
  if ("blurb" in props) return "blurb";
  if ("matches" in props && typeof call.user === "string" && call.user.startsWith("Happening: ") && call.user.includes("\nVideos:\n")) return "trailer";
  return null;
}

/** `<hash>.bake.<provider>.<model>.json`'s provider and model (bake.ts's bakeSlug writes a model's "/" as "~"), or null. */
export function bakeFileName(name: string): { hash: string; provider: string; model: string } | null {
  const hit = /^([0-9a-f]{64})\.bake\.([^.]+)\.(.+)\.json$/.exec(name);
  return hit ? { hash: hit[1]!, provider: hit[2]!, model: hit[3]!.replace(/~/g, "/") } : null;
}

/** The model a bake file answered for: the one it names (its slug is lower-cased), else the one its name gives. */
export function bakeModel(file: { model: string }, baked: Record<string, unknown>): string {
  return typeof baked["model"] === "string" && baked["model"] ? baked["model"] : file.model;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One replayed call as a record: the kept call's words, the bake file's answer, tokens, time, re-asks and error (the names plan 0ff3058 gives, or bake.ts's). */
export function bakeRecord(hash: string, stage: BakeStage, call: KeptCall, baked: Record<string, unknown>): BakeRecord {
  const usage = (baked["usage"] ?? null) as Record<string, unknown> | null;
  const retries = num(baked["schemaRetries"]) ?? (baked["schemaMiss"] === true ? 1 : 0);
  const error = typeof baked["error"] === "string" && baked["error"] ? baked["error"] : null;
  return {
    stage,
    hash,
    card: typeof call.card === "string" ? call.card : typeof call.happening === "string" ? call.happening : null,
    ...(typeof call.system === "string" ? { system: call.system } : {}),
    user: typeof call.user === "string" ? call.user : "",
    images: (call.pictures ?? call.images)?.length ?? 0,
    // A bake's `answer` (bake.ts's `json`); Gemini's kept answer, scored beside it, is a `value`.
    answer: error ? null : (baked["answer"] ?? baked["json"] ?? baked["value"] ?? null),
    usage: usage ? { promptTokens: num(usage["promptTokens"]), outputTokens: num(usage["outputTokens"]), thinkingTokens: num(usage["thinkingTokens"]) } : null,
    ms: num(baked["ms"]) ?? num(baked["latencyMs"]),
    schemaRetries: retries,
    error,
  };
}

/* ---------- reading the call back ---------- */

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

const addDay = (day: string, n: number) => {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
};

/** What a check call carried, read off its user words (checkPrompt's layout). */
export interface CheckCallRead {
  title: string | null;
  weekend: Weekend | null;
  links: number;
  /** Pictures shown besides picture 0; null when none was shown. */
  others: number | null;
  nearby: number;
  /** The material a start or a venue may be quoted from: everything after the nearby cards, and a search's words. */
  quotable: string[];
}

export function readCheckCall(user: string): CheckCallRead {
  const lines = user.split("\n");
  const weekend = /^The weekend: (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})\./m.exec(user);
  const title = /^The card: (.*)$/m.exec(user)?.[1] ?? null;
  const numbered = (heading: string): { count: number; end: number } => {
    const at = lines.indexOf(heading);
    if (at < 0) return { count: 0, end: -1 };
    let end = at + 1;
    let count = 0;
    while (end < lines.length && /^\d+\. /.test(lines[end]!)) {
      count++;
      end++;
    }
    return { count, end };
  };
  const links = numbered("Links found:");
  const nearby = numbered("Nearby cards:");
  const shown = lines.find((l) => l.startsWith("Pictures: "));
  const others = !shown || shown.startsWith("Pictures: none shown") ? null : /1 is another/.test(shown) ? 1 : Number(/1 to (\d+) are others/.exec(shown)?.[1] ?? 0);
  const searched = /^ {2}its start was found by a search, on \S+: "(.*)"$/m.exec(user)?.[1];
  const after = nearby.end >= 0 ? lines.slice(nearby.end).join("\n") : "";
  return {
    title,
    weekend: weekend ? { fri: weekend[1]!, sat: addDay(weekend[1]!, 1), sun: weekend[2]! } : null,
    links: links.count,
    others,
    nearby: nearby.count,
    quotable: [after, ...(searched ? [searched] : [])].filter(Boolean),
  };
}

/** A trailer call's happening, people and videos, read off its user words (trailerPrompt's layout). */
export function readTrailerCall(user: string): { title: string; people: string[]; videos: Video[] } {
  const title = /^Happening: (.*)$/m.exec(user)?.[1] ?? "";
  const people = (/^Its people: (.*)$/m.exec(user)?.[1] ?? "").split("; ").filter(Boolean);
  const videos: Video[] = [];
  for (const line of user.split("\n")) {
    const hit = /^(\d+)\. (.*) \(channel: (.*?); (?:(\d+) views|views unknown); (.*)\)$/.exec(line);
    if (!hit) continue;
    videos.push({ n: Number(hit[1]), url: `#${hit[1]}`, title: hit[2]!, channel: hit[3] === "-" ? null : hit[3]!, views: hit[4] === undefined ? null : Number(hit[4]), age: hit[5] === "age unknown" ? null : hit[5]! });
  }
  return { title, people, videos };
}

/** A blurb call's happening, the venue listed, and its sources' words. */
export function readBlurbCall(user: string): { title: string; venue: string | null; sources: string } {
  return {
    title: /^Happening: (.*)$/m.exec(user)?.[1] ?? "",
    venue: /^Venue as listed: (.*)$/m.exec(user)?.[1] ?? null,
    sources: user,
  };
}

/* ---------- the stages' own tests ---------- */

/** A check answer as its stage holds it: the call returns `{json, usage}`, a bare answer is taken as the json. */
export function checkAnswer(answer: unknown): CheckVerdicts | null {
  const a = answer as { json?: unknown } | null;
  return validCheck(a && typeof a === "object" && "json" in a ? a.json : answer);
}

export function blurbAnswer(answer: unknown): { blurb: string; people: string[]; place: string | null } | null {
  const a = answer as { blurb?: unknown; people?: unknown; place?: unknown } | null;
  const blurb = typeof a?.blurb === "string" ? a.blurb.replace(/\s+/g, " ").trim() : "";
  if (blurbProblem(blurb)) return null;
  const people = Array.isArray(a?.people) ? a.people.filter((p): p is string => typeof p === "string" && p.trim().length > 1).map((p) => p.trim()) : [];
  const place = typeof a?.place === "string" && a.place.trim() ? a.place.replace(/\s+/g, " ").trim() : null;
  return { blurb, people, place };
}

/** A trailer answer that is one: its matches a list, each numbered among the videos shown. */
export function trailerAnswer(answer: unknown, videos: readonly Video[]): { n: number; about: string; confident: boolean }[] | null {
  const matches = (answer as { matches?: unknown } | null)?.matches;
  if (!Array.isArray(matches)) return null;
  const numbers = new Set(videos.map((v) => v.n));
  const out: { n: number; about: string; confident: boolean }[] = [];
  for (const m of matches as Record<string, unknown>[]) {
    if (typeof m?.["n"] !== "number" || !numbers.has(m["n"])) return null;
    out.push({ n: m["n"], about: m["about"] === "person" ? "person" : "happening", confident: m["confident"] === true });
  }
  return out;
}

/* ---------- scoring ---------- */

const BLIND = /\b(no (?:image|picture|photo)s? (?:was |were |is |are )?(?:shown|provided|attached|visible|included|available)|(?:cannot|can't|can not|unable to) (?:see|view|access|inspect) (?:the |any )?(?:image|picture|photo)|without (?:seeing|viewing) (?:the |any )?(?:image|picture))/i;

function common(records: readonly BakeRecord[]): Common {
  return { calls: records.length, answered: 0, errors: 0, schemaMisses: 0, schemaRetries: 0, unreferenced: 0, promptTokens: 0, outputTokens: 0, untokened: 0, ms: [], spots: [] };
}

function tally(c: Common, r: BakeRecord): void {
  c.schemaRetries += r.schemaRetries ?? 0;
  if (typeof r.ms === "number") c.ms.push(r.ms);
  const usage = r.usage ?? ((r.answer as { usage?: BakeUsage } | null)?.usage ?? null);
  if (usage && typeof usage.promptTokens === "number") {
    c.promptTokens += usage.promptTokens;
    c.outputTokens += (usage.outputTokens ?? 0) + (usage.thinkingTokens ?? 0);
  } else if (!r.error) c.untokened++;
}

/** A spot check passes when any of its card's calls passes (a card may have had more than one: a search for its place, then for its people); null when none was replayed. */
function spotsFor(c: Common, spots: readonly SpotCheck[], stage: BakeStage, titleOf: (r: BakeRecord) => string, records: readonly BakeRecord[], parsed: (r: BakeRecord) => unknown): void {
  for (const spot of spots.filter((s) => s.stage === stage)) {
    const mine = records.filter((x) => spot.title.test(titleOf(x)));
    c.spots.push({
      label: spot.label,
      passed: mine.length === 0 ? null : mine.some((r) => {
        const answer = r.error ? null : parsed(r);
        return answer ? spot.passes(answer, r) : false;
      }),
    });
  }
}

export function scoreCheck(records: readonly BakeRecord[], kept: (hash: string) => unknown, spots: readonly SpotCheck[] = []): CheckScore {
  const s: CheckScore = {
    ...common(records),
    stage: "check",
    fields: Object.fromEntries(CHECK_FIELDS.map((f) => [f, { same: 0, of: 0, strict: 0, lax: 0 }])) as CheckScore["fields"],
    fixes: { times: { given: 0, matched: 0, asGemini: 0 }, place: { given: 0, matched: 0, asGemini: 0 }, primary: { given: 0, matched: 0, asGemini: 0 }, picture: { given: 0, matched: 0, asGemini: 0 }, duplicate: { given: 0, matched: 0, asGemini: 0 } },
    pictures: { calls: 0, same: 0, blind: 0 },
  };
  const wrong = (v: CheckVerdicts, f: CheckField) => (f === "duplicate" ? v.duplicate.same : !v[f].ok);
  for (const r of records) {
    tally(s, r);
    if (r.error) {
      s.errors++;
      continue;
    }
    const mine = checkAnswer(r.answer);
    if (!mine) {
      s.schemaMisses++;
      continue;
    }
    s.answered++;
    const call = readCheckCall(r.user ?? "");
    // The fixes, held to the call's own material, as collation holds them.
    const fix = (kind: keyof CheckScore["fixes"], given: boolean, matched: boolean, asGemini: boolean) => {
      if (!given) return;
      s.fixes[kind].given++;
      if (matched) s.fixes[kind].matched++;
      if (asGemini) s.fixes[kind].asGemini++;
    };
    const ref = kept(r.hash);
    const gemini = ref === undefined ? null : checkAnswer(ref);
    if (!gemini) s.unreferenced++;
    fix("times", !mine.times.ok && mine.times.start !== null, call.weekend !== null && quotedStart(mine.times.quote, mine.times.start, call.quotable, call.weekend), gemini?.times.start === mine.times.start);
    fix("place", !mine.place.ok && mine.place.venue !== null, quotedVenue(mine.place.venue, call.quotable), gemini?.place.venue != null && venueKey(gemini.place.venue) === venueKey(mine.place.venue));
    fix("primary", !mine.primary.ok && mine.primary.link !== null, mine.primary.link! >= 1 && mine.primary.link! <= call.links, gemini?.primary.link === mine.primary.link);
    fix("picture", !mine.picture.ok && mine.picture.candidate !== null, mine.picture.candidate! >= 1 && mine.picture.candidate! <= (call.others ?? 0), gemini?.picture.candidate === mine.picture.candidate);
    fix("duplicate", mine.duplicate.same && mine.duplicate.of !== null, mine.duplicate.of! >= 1 && mine.duplicate.of! <= call.nearby, gemini?.duplicate.of === mine.duplicate.of);
    if ((r.images ?? 0) > 0) {
      s.pictures.calls++;
      // A placeholder's own words quoted ("a 'no image available' box") are not the model saying it saw none.
      if (BLIND.test(mine.picture.reason.replace(/(["'])[^"']*\1|[‘“][^’”]*[’”]/g, ""))) s.pictures.blind++;
      if (gemini && gemini.picture.ok === mine.picture.ok) s.pictures.same++;
    }
    if (!gemini) continue;
    for (const f of CHECK_FIELDS) {
      const field = s.fields[f];
      field.of++;
      if (wrong(gemini, f) === wrong(mine, f)) field.same++;
      else if (wrong(mine, f)) field.strict++;
      else field.lax++;
    }
  }
  spotsFor(s, spots, "check", (r) => readCheckCall(r.user ?? "").title ?? r.card ?? "", records, (r) => checkAnswer(r.answer));
  return s;
}

/** Capitalised words of a blurb its sources do not hold (a sentence's first word aside): what may be invented. */
export function unsupportedWords(blurb: string, sources: string): string[] {
  const held = fold(sources);
  const out: string[] = [];
  for (const hit of blurb.matchAll(/(^|[.!?:]\s+|\s)([A-Z][\p{L}'’-]{2,})/gu)) {
    if (!/^\s+$/.test(hit[1]!)) continue;
    const word = fold(hit[2]!);
    if (word && !` ${held} `.includes(` ${word} `)) out.push(hit[2]!);
  }
  return [...new Set(out)];
}

const sameSet = (a: readonly string[], b: readonly string[]): number => {
  const [x, y] = [new Set(a.map(fold)), new Set(b.map(fold))];
  const union = new Set([...x, ...y]);
  if (union.size === 0) return 1;
  return [...x].filter((p) => y.has(p)).length / union.size;
};

export function scoreBlurb(records: readonly BakeRecord[], kept: (hash: string) => unknown, spots: readonly SpotCheck[] = [], most = Infinity): BlurbScore {
  const s: BlurbScore = { ...common(records), stage: "blurb", stock: 0, chars: [], over: 0, peopleJaccard: 0, peopleInvented: 0, peopleNamed: 0, place: { given: 0, quoted: 0, asGemini: 0 }, namesPlace: { n: 0, of: 0 }, unsupported: { words: 0, blurbs: 0 } };
  for (const r of records) {
    tally(s, r);
    if (r.error) {
      s.errors++;
      continue;
    }
    const mine = blurbAnswer(r.answer);
    if (!mine) {
      s.schemaMisses++;
      continue;
    }
    s.answered++;
    const call = readBlurbCall(r.user ?? "");
    if (stockOpening(mine.blurb)) s.stock++;
    s.chars.push(mine.blurb.length);
    if (mine.blurb.length > most) s.over++;
    const held = ` ${fold(call.sources)} `;
    s.peopleNamed += mine.people.length;
    s.peopleInvented += mine.people.filter((p) => !held.includes(` ${fold(p)} `)).length;
    if (mine.place) {
      s.place.given++;
      if (quotedVenue(mine.place, [call.sources])) s.place.quoted++;
    }
    const venue = call.venue ? venueKey(call.venue) : "";
    if (venue && !` ${venueKey(call.title)} `.includes(` ${venue} `)) {
      s.namesPlace.of++;
      const named = [call.venue!, mine.place].filter((p): p is string => Boolean(p)).map(venueKey);
      if (named.some((v) => v && ` ${venueKey(mine.blurb)} `.includes(` ${v} `))) s.namesPlace.n++;
    }
    const words = unsupportedWords(mine.blurb, call.sources);
    s.unsupported.words += words.length;
    if (words.length) s.unsupported.blurbs++;
    const gemini = blurbAnswer(kept(r.hash));
    if (!gemini) {
      s.unreferenced++;
      continue;
    }
    s.peopleJaccard += sameSet(mine.people, gemini.people);
    if (mine.place && gemini.place && venueKey(mine.place) === venueKey(gemini.place)) s.place.asGemini++;
  }
  spotsFor(s, spots, "blurb", (r) => readBlurbCall(r.user ?? "").title || (r.card ?? ""), records, (r) => blurbAnswer(r.answer));
  return s;
}

export function scoreTrailer(records: readonly BakeRecord[], kept: (hash: string) => unknown, spots: readonly SpotCheck[] = []): TrailerScore {
  const s: TrailerScore = { ...common(records), stage: "trailer", pick: { same: 0, of: 0, bothSome: 0, sameSome: 0, onlyThis: 0, onlyGemini: 0 }, confident: { given: 0, asGemini: 0, gemini: 0 } };
  for (const r of records) {
    tally(s, r);
    if (r.error) {
      s.errors++;
      continue;
    }
    const call = readTrailerCall(r.user ?? "");
    const mine = trailerAnswer(r.answer, call.videos);
    if (!mine) {
      s.schemaMisses++;
      continue;
    }
    s.answered++;
    const ref = kept(r.hash);
    const gemini = ref === undefined ? null : trailerAnswer(ref, call.videos);
    if (!gemini) {
      s.unreferenced++;
      continue;
    }
    const picked = (answer: unknown) => pickTrailer(answer, call.videos, call.people, call.title)?.url ?? null;
    const [a, b] = [picked(r.answer), picked(ref)];
    s.pick.of++;
    if (a === b) s.pick.same++;
    if (a && b) {
      s.pick.bothSome++;
      if (a === b) s.pick.sameSome++;
    } else if (a) s.pick.onlyThis++;
    else if (b) s.pick.onlyGemini++;
    const keys = (m: typeof mine) => new Set(m.filter((x) => x.confident).map((x) => `${x.n}:${x.about}`));
    const [k, g] = [keys(mine), keys(gemini)];
    s.confident.given += k.size;
    s.confident.gemini += g.size;
    s.confident.asGemini += [...k].filter((x) => g.has(x)).length;
  }
  spotsFor(s, spots, "trailer", (r) => readTrailerCall(r.user ?? "").title || (r.card ?? ""), records, (r) => {
    const call = readTrailerCall(r.user ?? "");
    return trailerAnswer(r.answer, call.videos) ? pickTrailer(r.answer, call.videos, call.people, call.title) ?? { none: true } : null;
  });
  return s;
}

/* ---------- the table ---------- */

const pct = (n: number, of: number) => (of === 0 ? "–" : `${Math.round((100 * n) / of)}% (${n}/${of})`);
const median = (xs: readonly number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/** Dollars for a stage's calls at a model's prices; null when its prices are not known or no call said its tokens. */
export function cost(score: Common, prices: Prices | undefined): number | null {
  if (!prices || score.calls - score.errors - score.untokened <= 0) return null;
  return (score.promptTokens * prices.in + score.outputTokens * prices.out) / 1e6;
}

/** One stage's rows, a column per model. */
export function stageTable(stage: BakeStage, scores: readonly { model: string; score: StageScore }[]): string {
  const rows: [string, (s: StageScore, model: string) => string][] = [
    ["calls answered", (s) => pct(s.answered, s.calls)],
    ["errors (refused, failed)", (s) => String(s.errors)],
    ["schema misses / re-asks", (s) => `${s.schemaMisses} / ${s.schemaRetries}`],
    ["not referenced", (s) => String(s.unreferenced)],
  ];
  if (stage === "check") {
    for (const f of CHECK_FIELDS) rows.push([`${f} as Gemini (stricter / laxer)`, (s) => {
      const x = (s as CheckScore).fields[f];
      return `${pct(x.same, x.of)} (${x.strict}/${x.lax})`;
    }]);
    for (const k of ["times", "place", "primary", "picture", "duplicate"] as const) rows.push([`${k} fixes: material / as Gemini`, (s) => {
      const x = (s as CheckScore).fixes[k];
      return x.given ? `${x.matched}/${x.given} · ${x.asGemini}/${x.given}` : "none";
    }]);
    rows.push(["pictures: verdict as Gemini", (s) => pct((s as CheckScore).pictures.same, (s as CheckScore).pictures.calls)]);
    rows.push(["pictures: said none seen", (s) => String((s as CheckScore).pictures.blind)]);
  }
  if (stage === "blurb") {
    rows.push(["stock openings", (s) => String((s as BlurbScore).stock)]);
    rows.push(["chars, median / over the card", (s) => `${median((s as BlurbScore).chars) ?? "–"} / ${(s as BlurbScore).over}`]);
    rows.push(["people as Gemini (mean Jaccard)", (s) => (s.answered - s.unreferenced > 0 ? `${Math.round((100 * (s as BlurbScore).peopleJaccard) / (s.answered - s.unreferenced))}%` : "–")]);
    rows.push(["people not in the sources", (s) => `${(s as BlurbScore).peopleInvented} of ${(s as BlurbScore).peopleNamed}`]);
    rows.push(["place: in the sources / as Gemini", (s) => `${pct((s as BlurbScore).place.quoted, (s as BlurbScore).place.given)} · ${(s as BlurbScore).place.asGemini}`]);
    rows.push(["names a place the title does not", (s) => pct((s as BlurbScore).namesPlace.n, (s as BlurbScore).namesPlace.of)]);
    rows.push(["capitalised words not in the sources (blurbs)", (s) => `${(s as BlurbScore).unsupported.words} (${(s as BlurbScore).unsupported.blurbs})`]);
  }
  if (stage === "trailer") {
    rows.push(["trailer kept as Gemini's (none counts)", (s) => pct((s as TrailerScore).pick.same, (s as TrailerScore).pick.of)]);
    rows.push(["both keep one: the same", (s) => pct((s as TrailerScore).pick.sameSome, (s as TrailerScore).pick.bothSome)]);
    rows.push(["kept where Gemini kept none / missed", (s) => `${(s as TrailerScore).pick.onlyThis} / ${(s as TrailerScore).pick.onlyGemini}`]);
    rows.push(["confident matches as Gemini's", (s) => `${(s as TrailerScore).confident.asGemini} of ${(s as TrailerScore).confident.given} (Gemini ${(s as TrailerScore).confident.gemini})`]);
  }
  rows.push(["tokens in / out", (s) => `${s.promptTokens} / ${s.outputTokens}${s.untokened ? ` (${s.untokened} unsaid)` : ""}`]);
  rows.push(["cost", (s, model) => {
    const c = cost(s, PRICES[model]);
    return c === null ? "–" : `$${c.toFixed(3)}`;
  }]);
  rows.push(["latency, median ms", (s) => String(median(s.ms) ?? "–")]);
  const labels = [...new Set(scores.flatMap(({ score }) => score.spots.map((x) => x.label)))];
  for (const label of labels) rows.push([`spot: ${label}`, (s) => {
    const x = s.spots.find((y) => y.label === label);
    return !x || x.passed === null ? "–" : x.passed ? "yes" : "no";
  }]);
  const head = `| ${stage} | ${scores.map((x) => x.model).join(" | ")} |\n|---|${scores.map(() => "---").join("|")}|`;
  return [head, ...rows.map(([label, cell]) => `| ${label} | ${scores.map(({ model, score }) => cell(score, model)).join(" | ")} |`)].join("\n");
}
