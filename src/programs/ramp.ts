/**
 * Card K1 (contract program-seats §28): the concurrency ramp's rules, apart from the process that runs them (scripts/concurrency-ramp.mjs), so
 * a fixture test can drive them with fake programs.
 *
 * Per surface, k identical tiny turns are started together (k = 2, 3, 4; opencode only 2, 3). A step HOLDS when every turn ends ok with a
 * non-empty answer and memory pressure stays normal for the whole step, every sample of it READ. A surface stops at its first step that does not hold; its
 * figure is the largest step that held, never below 1. Then mixed steps of 4, 5 and 6 turns at once run across the surfaces, each surface
 * within its own figure; the total is the largest that held, and stays 3 (declared) when nothing above 3 holds.
 *
 * Three outcomes are not a failure and not a pass: a step that was `disturbed` (a hermes turn or battery run of the daemon's own was in flight
 * while hermes ran in the daemon's home: the step proves nothing), one that was `unmeasured` (card RP1: at least one sample's memory pressure
 * could not be read: the step proves nothing about memory) and one that was `not_run` (the machine would not go quiet, or the turn budget was
 * spent). Each stops that surface with no figure.
 *
 * Card RP1: a pressure that cannot be read is PRESSURE_UNKNOWN (pool.ts), never normal. A reader that throws or answers no level is unknown;
 * the wait for quiet waits on it like on pressure above normal and ends with its own words; a step that sampled it is `unmeasured`, never `held`.
 * It is named apart from `disturbed` because nothing disturbed the step: the instrument could not see. A turn that failed is still `failed`.
 * A swap figure that cannot be read is absent from the sample, never 0.
 */
import { PRESSURE_UNKNOWN } from "./pool.ts";


export const RAMP_SURFACES = ["claude-code", "codex", "opencode", "hermes", "antigravity"] as const;
export type RampSurface = (typeof RAMP_SURFACES)[number];

/** §28: the steps a surface is asked for. opencode (OpenCode Go at 72% of its month on 2026-12-18) takes 2 and 3 only. */
export const SURFACE_STEPS: Readonly<Record<RampSurface, readonly number[]>> = {
  "claude-code": [2, 3, 4],
  codex: [2, 3, 4],
  opencode: [2, 3],
  hermes: [2, 3, 4],
  antigravity: [2, 3, 4],
};
/** §28: the mixed totals. */
export const MIXED_STEPS = [4, 5, 6] as const;
/** §28: at most about 60 turns in a run. */
export const TURN_BUDGET = 60;
/** The total stays here, declared, when no mixed step above it holds. */
export const TOTAL_FLOOR = 3;
/** macOS's `kern.memorystatus_vm_pressure_level` for normal. */
export const PRESSURE_NORMAL = 1;

/** The turns a run would take at most (a surface that fails early takes fewer). */
export function plannedTurns(surfaces: readonly RampSurface[]): { perSurface: Record<string, { steps: number[]; turns: number }>; mixed: { steps: number[]; turns: number }; total: number } {
  const perSurface: Record<string, { steps: number[]; turns: number }> = {};
  for (const s of surfaces) perSurface[s] = { steps: [...SURFACE_STEPS[s]], turns: SURFACE_STEPS[s].reduce((a, b) => a + b, 0) };
  const mixed = { steps: [...MIXED_STEPS], turns: MIXED_STEPS.reduce((a, b) => a + b, 0) };
  return { perSurface, mixed, total: Object.values(perSurface).reduce((a, b) => a + b.turns, 0) + mixed.turns };
}

/** What one tiny turn came to. */
export interface TurnOutcome {
  surface: string;
  ok: boolean;
  /** The refusal, rate limit, throttle, busy or crash kind when it did not end ok; "empty" for an ok turn with no answer. */
  error?: string;
  detail?: string;
  seconds: number;
  /** How long the pool held the turn before it started, ms. */
  waitedMs?: number;
  replyChars: number;
}

export interface PressureSample {
  /** Seconds since the step began. */
  t: number;
  level: number;
  /** Absent where it could not be read. */
  swapUsedMb?: number;
  /** The daemon's own program turns running now (program_turns rows with outcome running), by surface, read only. */
  daemon: Record<string, number>;
  /** The daemon's hermes battery runs running now. */
  battery: number;
}

export interface RampDeps {
  /** One tiny turn on `surface` through the real program-turn path, ended by `deadlineMs`. */
  turn(surface: RampSurface, requestId: string, deadlineMs: number): Promise<TurnOutcome>;
  /** Size the pool to the step: at most `per[surface]` turns on a surface, `total` in all. */
  setLimits(per: Readonly<Record<string, number>>, total: number): void;
  /** The machine's memory pressure level now (1 normal; a level it cannot read is PRESSURE_UNKNOWN or a throw, never 1), and the swap in use where it can be read. */
  pressure(): Promise<{ level: number; swapUsedMb?: number }>;
  /** The daemon's turns in flight, read only. */
  daemon(): { turns: Record<string, number>; battery: number };
  sleep(ms: number): Promise<void>;
  now(): number;
  say?(line: string): void;
}

export interface RampOptions {
  surfaces: readonly RampSurface[];
  /** How often pressure and the daemon's turns are sampled during a step. */
  sampleMs?: number;
  /** Rest between steps, ms. */
  gapMs?: number;
  /** A turn's deadline from its start, ms. */
  turnMs?: number;
  /** How long to wait for a quiet machine (pressure normal, and for hermes the daemon's hermes idle) before a step, ms. */
  quietMs?: number;
  /** How often to look again while waiting for quiet, ms. */
  lookMs?: number;
  budget?: number;
}

export interface StepResult {
  label: string;
  /** The turns per surface in this step. */
  turns: Record<string, number>;
  status: "held" | "failed" | "disturbed" | "unmeasured" | "not_run";
  /** Why it did not hold. */
  why?: string;
  outcomes: TurnOutcome[];
  seconds: number;
  /** The wall time per turn: mean, and slowest, seconds. */
  meanSeconds: number;
  maxSeconds: number;
  /** The highest pressure level READ, and the samples read at any other level than normal. */
  peakPressure: number;
  aboveNormalSamples: number;
  /** Samples whose pressure could not be read (kept in the trace as PRESSURE_UNKNOWN, and not counted above as a level). */
  unknownSamples: number;
  samples: number;
  /** The most daemon program turns seen running at once during the step, and by surface. */
  daemonMax: number;
  daemonBySurface: Record<string, number>;
  /** The daemon's hermes turns or battery runs seen during a step that ran hermes. */
  hermesOverlap: boolean;
  pressureTrace: PressureSample[];
}

export interface SurfaceResult {
  surface: RampSurface;
  steps: StepResult[];
  /** The largest step that held (never below 1); null when no step was judged (the first was disturbed or not run). */
  parallel: number | null;
  stoppedAt: number | null;
  stoppedBecause: StepResult["status"] | null;
}

export interface RampResult {
  startedAt: string;
  finishedAt: string;
  turnsRun: number;
  surfaces: SurfaceResult[];
  mixed: { steps: StepResult[]; stoppedBecause: StepResult["status"] | "unformable" | null };
  /** The total to publish: the largest mixed step that held, else 3 declared. */
  programTotal: { value: number; basis: "measured" | "declared" };
  /** What the manager would write into live config (never written here). */
  proposed: { programs: { parallel_total?: number; parallel_total_measured_at?: string }; surfaces: Record<string, { parallel: number; parallel_measured_at: string }> };
}

/** The turns of a mixed step of `total`: one to each surface in turn, none above its own figure. Null where the figures cannot make `total`. */
export function allocateMixed(total: number, caps: Readonly<Record<string, number>>): Record<string, number> | null {
  const names = Object.keys(caps);
  const out: Record<string, number> = Object.fromEntries(names.map((n) => [n, 0]));
  let left = total;
  while (left > 0) {
    let placed = false;
    for (const n of names) {
      if (left > 0 && out[n]! < caps[n]!) {
        out[n]!++;
        left--;
        placed = true;
      }
    }
    if (!placed) return null;
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v > 0));
}

export async function runRamp(deps: RampDeps, options: RampOptions): Promise<RampResult> {
  const say = deps.say ?? (() => undefined);
  const sampleMs = options.sampleMs ?? 1_000;
  const gapMs = options.gapMs ?? 15_000;
  const turnMs = options.turnMs ?? 180_000;
  const quietMs = options.quietMs ?? 600_000;
  const lookMs = options.lookMs ?? 5_000;
  const budget = options.budget ?? TURN_BUDGET;
  const startedAt = new Date(deps.now()).toISOString();
  let turnsRun = 0;
  let serial = 0;

  /** One reading: a reader that throws, or answers no level, or one below 1, is PRESSURE_UNKNOWN, never normal; a swap figure that is no number is absent. */
  const read = async (): Promise<{ level: number; swapUsedMb?: number }> => {
    try {
      const p = await deps.pressure();
      const level = typeof p?.level === "number" && Number.isFinite(p.level) && p.level >= PRESSURE_NORMAL ? p.level : PRESSURE_UNKNOWN;
      const swap = p?.swapUsedMb;
      return { level, ...(typeof swap === "number" && Number.isFinite(swap) && swap >= 0 ? { swapUsedMb: swap } : {}) };
    } catch {
      return { level: PRESSURE_UNKNOWN };
    }
  };

  /** Waits for the step's conditions: pressure normal, and the daemon's hermes idle when hermes is in the step. False when they did not come in time. */
  const quiet = async (alloc: Readonly<Record<string, number>>): Promise<string | null> => {
    const until = deps.now() + quietMs;
    for (;;) {
      const level = (await read()).level;
      const daemon = deps.daemon();
      const hermesBusy = alloc["hermes"] !== undefined && ((daemon.turns["hermes"] ?? 0) > 0 || daemon.battery > 0);
      if (level <= PRESSURE_NORMAL && !hermesBusy) return null;
      if (deps.now() >= until) return level === PRESSURE_UNKNOWN ? "memory pressure could not be read for the wait (unknown, never taken for normal), so nothing is run: a step on an unmeasured machine proves nothing" : level > PRESSURE_NORMAL ? `memory pressure stayed above normal (level ${level}) for the wait` : "the daemon's hermes (a turn or a battery run) did not go idle for the wait";
      await deps.sleep(lookMs);
    }
  };

  const step = async (label: string, alloc: Readonly<Record<string, number>>): Promise<StepResult> => {
    const want = Object.values(alloc).reduce((a, b) => a + b, 0);
    const empty = (status: StepResult["status"], why: string): StepResult => ({ label, turns: { ...alloc }, status, why, outcomes: [], seconds: 0, meanSeconds: 0, maxSeconds: 0, peakPressure: 0, aboveNormalSamples: 0, unknownSamples: 0, samples: 0, daemonMax: 0, daemonBySurface: {}, hermesOverlap: false, pressureTrace: [] });
    if (turnsRun + want > budget) return empty("not_run", `the turn budget of ${budget} would be passed (${turnsRun} run, ${want} wanted)`);
    const waited = await quiet(alloc);
    if (waited) return empty("not_run", waited);
    deps.setLimits(alloc, want);
    const began = deps.now();
    const trace: PressureSample[] = [];
    let stop = false;
    const sample = async () => {
      const p = await read();
      const d = deps.daemon();
      trace.push({ t: Math.round(((deps.now() - began) / 1000) * 10) / 10, level: p.level, ...(p.swapUsedMb !== undefined ? { swapUsedMb: p.swapUsedMb } : {}), daemon: d.turns, battery: d.battery });
    };
    const sampler = (async () => {
      while (!stop) {
        await sample();
        if (!stop) await deps.sleep(sampleMs);
      }
    })();
    const deadlineMs = deps.now() + turnMs;
    const promises: Promise<TurnOutcome>[] = [];
    for (const [surface, n] of Object.entries(alloc)) {
      for (let i = 0; i < n; i++) {
        serial++;
        promises.push(deps.turn(surface as RampSurface, `ramp_${startedAt.replace(/\D/g, "")}_${serial}`, deadlineMs).catch((error: unknown): TurnOutcome => ({ surface, ok: false, error: "crash", detail: error instanceof Error ? error.message.slice(0, 200) : "the turn threw", seconds: (deps.now() - began) / 1000, replyChars: 0 })));
      }
    }
    turnsRun += want;
    const outcomes = await Promise.all(promises);
    stop = true;
    await sampler;
    await sample();
    const seconds = Math.round(((deps.now() - began) / 1000) * 10) / 10;
    const readable = trace.filter((s) => s.level !== PRESSURE_UNKNOWN);
    const unknown = trace.length - readable.length;
    const peak = readable.reduce((m, s) => Math.max(m, s.level), 0);
    const above = readable.filter((s) => s.level > PRESSURE_NORMAL).length;
    const daemonBySurface: Record<string, number> = {};
    for (const s of trace) for (const [k, v] of Object.entries(s.daemon)) daemonBySurface[k] = Math.max(daemonBySurface[k] ?? 0, v);
    const daemonMax = trace.reduce((m, s) => Math.max(m, Object.values(s.daemon).reduce((a, b) => a + b, 0)), 0);
    const hermesOverlap = alloc["hermes"] !== undefined && trace.some((s) => (s.daemon["hermes"] ?? 0) > 0 || s.battery > 0);
    const bad = outcomes.filter((o) => !o.ok);
    const times = outcomes.map((o) => o.seconds);
    const base = { label, turns: { ...alloc }, outcomes, seconds, meanSeconds: Math.round((times.reduce((a, b) => a + b, 0) / Math.max(1, times.length)) * 10) / 10, maxSeconds: Math.max(0, ...times), peakPressure: peak, aboveNormalSamples: above, unknownSamples: unknown, samples: trace.length, daemonMax, daemonBySurface, hermesOverlap, pressureTrace: trace };
    if (hermesOverlap) return { ...base, status: "disturbed", why: "the daemon ran a hermes turn or a battery run while this step ran hermes in the daemon's home; the step proves nothing" };
    if (bad.length) return { ...base, status: "failed", why: `${bad.length} of ${outcomes.length} turns did not end ok: ${[...new Set(bad.map((o) => `${o.surface} ${o.error ?? "failed"}`))].join(", ")}` };
    if (peak > PRESSURE_NORMAL) return { ...base, status: "failed", why: `memory pressure left normal (peak level ${peak}, ${above} of ${trace.length} samples above normal)` };
    if (unknown) return { ...base, status: "unmeasured", why: `memory pressure could not be read in ${unknown} of ${trace.length} samples (unknown, never taken for normal); the step proves nothing about memory` };
    return { ...base, status: "held" };
  };

  const report = (r: StepResult) => say(`${r.label}: ${r.status}${r.why ? ` (${r.why})` : ""}; ${r.outcomes.length} turns, mean ${r.meanSeconds} s, slowest ${r.maxSeconds} s, peak pressure ${r.peakPressure}${r.unknownSamples ? `, ${r.unknownSamples} unread` : ""}, daemon turns at once ${r.daemonMax}`);

  const surfaces: SurfaceResult[] = [];
  for (const surface of options.surfaces) {
    const result: SurfaceResult = { surface, steps: [], parallel: null, stoppedAt: null, stoppedBecause: null };
    surfaces.push(result);
    for (const k of SURFACE_STEPS[surface]) {
      const r = await step(`${surface} k=${k}`, { [surface]: k });
      result.steps.push(r);
      report(r);
      await deps.sleep(gapMs);
      if (r.status === "held") {
        result.parallel = k;
        continue;
      }
      result.stoppedAt = k;
      result.stoppedBecause = r.status;
      // A failure at the first step means 1 held trivially; a step not judged leaves no figure unless an earlier one held.
      if (r.status === "failed" && result.parallel === null) result.parallel = 1;
      break;
    }
  }

  // The mixed steps: only the surfaces with a figure, each within it.
  const caps: Record<string, number> = {};
  for (const s of surfaces) if (s.parallel !== null) caps[s.surface] = s.parallel;
  const mixed: RampResult["mixed"] = { steps: [], stoppedBecause: null };
  let best: number | null = null;
  for (const total of MIXED_STEPS) {
    const alloc = allocateMixed(total, caps);
    if (!alloc) {
      mixed.stoppedBecause = "unformable";
      say(`mixed total ${total}: cannot be made from the surfaces' figures (${JSON.stringify(caps)})`);
      break;
    }
    const r = await step(`mixed total=${total} ${JSON.stringify(alloc)}`, alloc);
    mixed.steps.push(r);
    report(r);
    await deps.sleep(gapMs);
    if (r.status !== "held") {
      mixed.stoppedBecause = r.status;
      break;
    }
    best = total;
  }
  const finishedAt = new Date(deps.now()).toISOString();
  const programTotal = best !== null && best > TOTAL_FLOOR ? { value: best, basis: "measured" as const } : { value: TOTAL_FLOOR, basis: "declared" as const };
  const proposed: RampResult["proposed"] = { programs: programTotal.basis === "measured" ? { parallel_total: programTotal.value, parallel_total_measured_at: finishedAt } : {}, surfaces: {} };
  for (const s of surfaces) if (s.parallel !== null) proposed.surfaces[s.surface] = { parallel: s.parallel, parallel_measured_at: finishedAt };
  return { startedAt, finishedAt, turnsRun, surfaces, mixed, programTotal, proposed };
}
