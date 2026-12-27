/**
 * Card ML1 (contract proposals/program-seats.md §30, 24 December 2026): a level means a line at an effort ("GPT Astra, high") and moves to the newest version of
 * that line by itself. This file is the rule, with no I/O: one parser for a model's name (id or label), and the choice of the version a level runs on.
 *
 * **One parser.** `parseModel` reads a name's line and version: `gpt-6.3-astra` is the line `gpt-astra` at 6.3; `z-ai/glm-5.4` is `z-ai/glm-` at 5.4;
 * `claude-opus-5-6` and "Opus 5.6" are `claude-opus` and `opus` at 5.6 (an id is compared with ids, a label with labels); "6.3 Astra Light" is `astra-light` at 6.3.
 * Everything that is not the version stays in the line, so a date suffix, `:batch`, `:US`, `-pro`, `-flash`, `-free` is another line and is never picked by itself. A name whose
 * version cannot be read for certain (none, or two separate numbers, or a number over 999) is null: no move. A size (`120b`, `a35b`, `32k`) is part of the name, and a version with a
 * second part of ten or more (`grok-4.20`, which is older than `grok-4.7`) has no order that is certain, so it is null too (card ML1c, seen in hermes's list of 23 December 2026).
 */

export interface ParsedModel {
  /** Everything of the name but its version, lowercase. */
  line: string;
  /** The version's numbers, most significant first: 6.3 is [6, 3]. */
  version: number[];
}

/** A token of a name: letters, a version, letters (`v4.1`, `qwen3.8`, `m2.7`, `5.6`, `4o`). */
const TOKEN = /^([a-z]*)(\d+(?:\.\d+)*)([a-z]*)$/;
/** A size: a count of parameters (`20b`, `a35b`, `270m`, `1t`) or a context (`32k`). */
const SIZE = /^[ae]?\d+(?:\.\d+)?[bkmt]$/;

export function parseModel(name: string | null | undefined): ParsedModel | null {
  if (typeof name !== "string") return null;
  const lowered = name.trim().toLowerCase();
  if (lowered === "" || lowered.length > 200) return null;
  // `:batch`, `:US` and a path's `vendor/` stay in the line as they are.
  const colon = lowered.indexOf(":");
  const head = colon < 0 ? lowered : lowered.slice(0, colon);
  const tail = colon < 0 ? "" : lowered.slice(colon);
  const slash = head.lastIndexOf("/");
  const prefix = slash < 0 ? "" : head.slice(0, slash + 1);
  const words = (slash < 0 ? head : head.slice(slash + 1)).split(/[-_\s]+/).filter((w) => w !== "");
  if (words.length === 0) return null;
  const line: string[] = [];
  let version: number[] | null = null;
  // The run of purely numeric short words that form one version (`5-6`) is open while it can still grow.
  let growing = false;
  for (const word of words) {
    const m = SIZE.test(word) ? null : TOKEN.exec(word);
    if (!m) {
      line.push(word);
      growing = false;
      continue;
    }
    const [, before = "", digits = "", after = ""] = m;
    const parts = digits.split(".").map((d) => (d.length > 3 ? Number.NaN : Number(d)));
    // A number over 999 (a date, a build) is part of the line's name, not a version.
    if (parts.some((n) => !Number.isFinite(n))) {
      line.push(word);
      growing = false;
      continue;
    }
    const bare = before === "" && after === "";
    if (growing && bare && version !== null && !digits.includes(".") && version.length < 3) {
      version.push(...parts);
      continue;
    }
    if (version !== null) return null;
    version = parts;
    growing = bare && !digits.includes(".");
    if (before !== "") line.push(before);
    if (after !== "") line.push(after);
  }
  if (version === null || version.slice(1).some((n) => n >= 10)) return null;
  return { line: `${prefix}${line.join("-")}${tail}`, version };
}

/** Negative, zero or positive as `a` is older than, the same as, or newer than `b`; a missing number counts as 0 (6 is 6.0). */
export function compareVersion(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** A model a list holds, as the resolution needs it: its name, the efforts it lists (null: the list does not say), and its price per million tokens (null: none listed). */
export interface Listed {
  id: string;
  efforts: readonly string[] | null;
  price?: number | null;
}

/** Why a newer version of the line is not the one a level runs on. */
export type NewerWhy = "effort" | "refused" | "price" | "not_on_every_node";

export interface Resolution {
  /** The model the level runs on: the floor, or a newer version of its line. */
  model: string;
  /** The configured model, while the level runs on a newer one. */
  movedFrom?: string;
  /** The newest version of the line that was passed over, and why. */
  newer?: { model: string; why: NewerWhy };
}

export interface ResolveContext {
  /** This machine's own list. */
  own: readonly Listed[];
  /** Each other living machine's list of the same program (a machine that is not running does not count). */
  peers?: readonly (readonly Listed[])[];
  /** Models a turn was refused as unknown or not on the plan (by surface, kept by the caller). */
  refused?: ReadonlySet<string>;
}

/** One other machine's lists of a program: its catalog's `models`, and its `lines` (per level, what it could run by itself) where its build publishes them. */
export interface PeerList {
  models: readonly Listed[];
  lines?: Readonly<Record<string, readonly Listed[]>> | null;
}

/** A newer version above this many times the floor's price is not picked (contract §30). */
export const PRICE_LIMIT = 2;

/**
 * The model a level runs on: the newest version of the floor's line that this machine lists with the level's effort, that every living machine lists the same way, that is not
 * refused and, where prices are listed, costs at most twice the floor's. Never an older version than the floor. The newest version passed over (and the first reason it was) is
 * reported as `newer`, so that somebody sees it. A floor whose name has no readable version stays as it is.
 */
/**
 * What this machine could run for a level by itself, whatever the other machines list: the floor and the newer versions of its line that pass this machine's own checks (the effort,
 * the price, not refused). Published as the catalog's `lines`; the other machines resolve against it, so that neither waits for the other to list a version first.
 */
export function runnable(floor: string, effort: string | null, context: Pick<ResolveContext, "own" | "refused">): Listed[] {
  const parsed = parseModel(floor);
  const own = context.own.find((m) => m.id === floor);
  const out: Listed[] = [own ?? { id: floor, efforts: effort === null ? null : [effort] }];
  if (!parsed) return out;
  const basePrice = own?.price ?? null;
  const newer = context.own
    .map((m) => ({ m, p: parseModel(m.id) }))
    .filter((c): c is { m: Listed; p: ParsedModel } => c.p !== null && c.p.line === parsed.line && compareVersion(c.p.version, parsed.version) > 0)
    .sort((a, b) => compareVersion(b.p.version, a.p.version));
  for (const { m } of newer) if (blocked(m, effort, basePrice, { own: context.own, ...(context.refused ? { refused: context.refused } : {}) }) === null) out.push(m);
  return out;
}

export function resolveModel(floor: string, effort: string | null, context: ResolveContext): Resolution {
  const parsed = parseModel(floor);
  if (!parsed) return { model: floor };
  const own = new Map(context.own.map((m) => [m.id, m]));
  const base = own.get(floor);
  const basePrice = base?.price ?? null;
  const candidates = context.own
    .map((m) => ({ m, p: parseModel(m.id) }))
    .filter((c): c is { m: Listed; p: ParsedModel } => c.p !== null && c.p.line === parsed.line && compareVersion(c.p.version, parsed.version) > 0)
    .sort((a, b) => compareVersion(b.p.version, a.p.version));
  let passed: Resolution["newer"];
  for (const { m } of candidates) {
    const why = blocked(m, effort, basePrice, context);
    if (why === null) return { model: m.id, movedFrom: floor, ...(passed ? { newer: passed } : {}) };
    // The newest passed-over version is the one reported, the first reason it had.
    passed ??= { model: m.id, why };
  }
  return { model: floor, ...(passed ? { newer: passed } : {}) };
}

function blocked(m: Listed, effort: string | null, basePrice: number | null, context: ResolveContext): NewerWhy | null {
  if (context.refused?.has(m.id)) return "refused";
  if (effort !== null && !(m.efforts ?? []).includes(effort)) return "effort";
  for (const peer of context.peers ?? []) {
    const there = peer.find((p) => p.id === m.id);
    if (!there) return "not_on_every_node";
    if (effort !== null && !(there.efforts ?? []).includes(effort)) return "effort";
  }
  if (basePrice !== null && basePrice > 0 && m.price !== undefined && m.price !== null && m.price > basePrice * PRICE_LIMIT) return "price";
  return null;
}
