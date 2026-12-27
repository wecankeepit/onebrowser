/**
 * One run of the hermes battery on one model (card H8, contract program-seats §27 and §27.1): two rounds of the five items, ten turns,
 * through the daemon's own hermes seat (`turn`), one after another. Each turn is scored (score.ts) and costed from the tokens it reported
 * times the model's listed rates; the figures are the §27 `measured` object. A run whose four full-size turns did not all complete (a
 * reply came, with its tokens) publishes nothing: `figures` is null and the run is `incomplete`.
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { HERMES_MEASURING_TOOLS, type HermesRates } from "../hermes.ts";
import type { ProgramFileClaim, ProgramRequest, TurnResult, Usage } from "../types.ts";
import { BATTERY_ID, batteryItems, ROUNDS, type BatteryItem, type Size } from "./items.ts";
import { scoreReply } from "./score.ts";

/** The longest one battery turn may take; a turn that is not answered by then is timed out (wrong, and incomplete where full-size). */
export const BATTERY_TURN_MS = 15 * 60_000;

/** A model's listed rates, USD per token, as hermes's own cache lists them (hermes.ts `readHermesRates`). */
export type Rates = HermesRates;

/**
 * Card BT1: whether figures costed at `run`'s rates stand against this machine's rates. They do where the rates are the same, and where this machine's cache of them was read BEFORE
 * the one the figures were costed from (hermes refreshes its cache when it chooses: the mini's was 129 hours old on 23 December, so a node's cache may be days behind another's, and
 * a difference of rates then says "older", not "changed"). A cache read at or after the run's, with other rates, is a change.
 */
export function ratesStand(local: Pick<Rates, "input" | "output" | "readAt">, run: { input: number; output: number; ratesReadAt: string | null }): boolean {
  if (local.input === run.input && local.output === run.output) return true;
  const theirs = run.ratesReadAt === null ? NaN : Date.parse(run.ratesReadAt);
  const mine = Date.parse(local.readAt);
  return Number.isFinite(theirs) && Number.isFinite(mine) && mine < theirs;
}

/** §27.1: the turn's uncached input, cached input and output, each times its listed rate; the input rate where no cache rate is listed. Null where the turn reported no tokens. */
export function turnCost(usage: Usage | null | undefined, rates: Rates): number | null {
  if (!usage || usage.inputTokens === undefined || usage.outputTokens === undefined) return null;
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  return (usage.inputTokens - cached) * rates.input + cached * (rates.cacheRead ?? rates.input) + usage.outputTokens * rates.output;
}

export interface Stat {
  mean: number;
  se: number;
}

/** Mean and standard error of the mean (sample standard deviation over the square root of n); an se of 0 for one value. */
export function stat(values: readonly number[]): Stat {
  const n = values.length;
  if (n === 0) return { mean: 0, se: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { mean, se: 0 };
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  return { mean, se: Math.sqrt(variance / n) };
}

export interface BatteryTurn {
  round: number;
  item: string;
  size: Size;
  requestId: string;
  /** A reply with words came back and, where it was costed, its tokens. */
  complete: boolean;
  /** How the turn ended, in the daemon's words: `ok`, `deadline`, or the error's name (and kind). */
  ended: string;
  seconds: number;
  usage: Usage | null;
  costUsd: number | null;
  right: number;
  of: number;
  missed: string[];
  endedAt: string;
}

export interface Measured {
  battery: string;
  turns: number;
  right: number;
  of: number;
  costPerTurn: Stat;
  seconds: Stat;
  bySize: Record<Size, { turns: number; costPerTurn: Stat; seconds: Stat }>;
  at: string;
}

const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places;
const tidy = (s: Stat, places: number): Stat => ({ mean: round(s.mean, places), se: round(s.se, places) });

/** The §27 figures from a run's turns; null unless every full-size turn completed. */
export function figuresOf(turns: readonly BatteryTurn[], battery = BATTERY_ID): Measured | null {
  const full = turns.filter((t) => t.size === "full");
  if (full.length === 0 || full.some((t) => !t.complete || t.costUsd === null)) return null;
  const of = (size: Size | null) => {
    const own = size ? turns.filter((t) => t.size === size) : [...turns];
    const costed = own.filter((t) => t.costUsd !== null);
    return { turns: own.length, costPerTurn: tidy(stat(costed.map((t) => t.costUsd!)), 7), seconds: tidy(stat(own.map((t) => t.seconds)), 1) };
  };
  const all = of(null);
  return {
    battery,
    turns: turns.length,
    right: turns.reduce((n, t) => n + t.right, 0),
    of: turns.reduce((n, t) => n + t.of, 0),
    costPerTurn: all.costPerTurn,
    seconds: all.seconds,
    bySize: { small: of("small"), full: of("full") },
    at: turns[turns.length - 1]!.endedAt,
  };
}

export interface BatteryRunDeps {
  /** The daemon's hermes seat: `ProgramService.turn`. */
  turn: (request: ProgramRequest) => Promise<TurnResult>;
  /** A folder for this run's sheets, outside the repository; made, and removed when the run ends. */
  work: string;
  now?: () => number;
  /** Called after each turn, in order (the store keeps them). */
  onTurn?: (turn: BatteryTurn) => void;
  /** True where the run should stop before its next turn (the daemon is closing). */
  stopped?: () => boolean;
  /** Card BT1: asked before each turn too: the job that says which machine measures has passed to the other one; the run ends incomplete. */
  lost?: () => boolean;
  /** Test: the items (default: the battery's). */
  items?: () => BatteryItem[];
  /** Test: how many rounds (default 2). */
  rounds?: number;
}

export interface BatteryRunResult {
  status: "complete" | "incomplete";
  why: string | null;
  turns: BatteryTurn[];
  figures: Measured | null;
}

const claim = (n: number, name: string, data: Buffer, path: string): ProgramFileClaim => ({ n, name, mime: "image/png", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), path });

/** A battery turn's request id begins with this, so the daemon reads its files from the run's own folder (`batteryFetchFileTo`). */
export const BATTERY_REQUEST_PREFIX = "battery_";

/** The turn's end in one word: what ran out, or was refused, where the answer is not simply ok. */
function endedWords(result: TurnResult): string {
  if (result.ok) return result.finish === "stop" ? "ok" : result.finish;
  return `${result.error}${"kind" in result && result.kind ? `:${result.kind}` : ""}`;
}

/** Stops the whole run, not just the turn: the seat or the plan is not there to ask, so no other turn would be answered either. */
function fatal(result: TurnResult): boolean {
  if (result.ok) return false;
  if (result.error === "auth_required") return true;
  return result.error === "unavailable" && result.kind !== "crash";
}

export async function runBattery(model: string, rates: Rates, runId: string, deps: BatteryRunDeps): Promise<BatteryRunResult> {
  const now = deps.now ?? Date.now;
  const items = (deps.items ?? batteryItems)();
  const dir = join(deps.work, runId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const turns: BatteryTurn[] = [];
  const done = (status: "complete" | "incomplete", why: string | null): BatteryRunResult => ({ status, why, turns, figures: status === "complete" ? figuresOf(turns) : null });
  try {
    // The sheets are drawn once and sent in each round, as they are: the same pixels every turn and every model.
    const claims = new Map<string, ProgramFileClaim[]>();
    for (const item of items) {
      const folder = join(dir, item.id);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      claims.set(item.id, item.sheets().map((sheet, i) => {
        const path = join(folder, sheet.name);
        writeFileSync(path, sheet.png, { mode: 0o600 });
        return claim(i + 1, sheet.name, sheet.png, path);
      }));
    }
    for (let r = 1; r <= (deps.rounds ?? ROUNDS); r++) {
      for (const item of items) {
        if (deps.stopped?.()) return done("incomplete", "the daemon is closing");
        if (deps.lost?.()) return done("incomplete", "the machine that measures changed");
        const requestId = `${BATTERY_REQUEST_PREFIX}${runId}_r${r}_${item.id}`;
        const began = now();
        const result = await deps.turn({ requestId, surface: "hermes", model, tools: [...HERMES_MEASURING_TOOLS], input: [{ role: "user", content: item.prompt }], files: claims.get(item.id)!, deadlineMs: began + BATTERY_TURN_MS });
        const ended = now();
        // The turn's own folder (its inbox copy of the sheets, whatever hermes wrote) is not needed past its reply.
        if (result.ok) result.cleanup();
        const text = result.ok && result.finish === "stop" ? result.text : null;
        const usage = result.ok ? result.usage : null;
        const costUsd = result.ok ? turnCost(usage, rates) : null;
        const scored = scoreReply(text, item.checks);
        const turn: BatteryTurn = { round: r, item: item.id, size: item.size, requestId, complete: !!text?.trim() && costUsd !== null, ended: endedWords(result), seconds: Math.round(((ended - began) / 1000) * 10) / 10, usage, costUsd, right: scored.right, of: scored.of, missed: scored.missed, endedAt: new Date(ended).toISOString() };
        turns.push(turn);
        deps.onTurn?.(turn);
        if (fatal(result)) return done("incomplete", `${turn.ended}: ${result.ok ? "" : result.detail}`.slice(0, 300));
        // A full-size turn that did not come back whole already decides the run: nothing is published, so the rest would only spend credit.
        if (item.size === "full" && !turn.complete) return done("incomplete", `a full-size turn did not complete (${turn.ended})`);
      }
    }
    return done("complete", null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The daemon's `fetchFileTo` for a battery turn: copies the claim's file (under `root` only) to the turn's inbox and answers its length and
 * sha256, so nothing is fetched from the bridge for a turn of ours. Throws for a path outside `root`.
 */
export function batteryFetchFileTo(root: string, claimed: { path: string }, dest: string): { bytes: number; sha256: string } {
  const from = resolve(claimed.path);
  if (!from.startsWith(resolve(root) + sep)) throw new Error("not a battery file");
  copyFileSync(from, dest);
  const data = readFileSync(dest);
  return { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
}
