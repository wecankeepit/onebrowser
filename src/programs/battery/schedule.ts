/**
 * When the hermes battery runs, and the daemon's own running of it (card H8, contract program-seats §27 and §27.1). onebrowser decides; no
 * client asks. A listed model is measured when it enters the owner's list, when its listed rates or the battery's id change, and
 * otherwise when its last complete run is 30 days old; one model at a time, only while hermes is idle, and only on a fresh plan-credit
 * verdict that says there is credit (the daemon turns a hermes turn away otherwise). A run that came out incomplete is tried again no
 * sooner than six hours after it ended.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BatteryRunRow, Store } from "../../store/index.ts";
import type { ProgramRequest, TurnResult } from "../types.ts";
import { BATTERY_ID } from "./items.ts";
import { ratesStand, runBattery, type BatteryRunResult, type Measured, type Rates } from "./run.ts";

export const BATTERY_INTERVAL_MS = 30 * 24 * 3_600_000;
export const BATTERY_RETRY_MS = 6 * 3_600_000;
/** How often the daemon looks for a model that is due. */
export const BATTERY_TICK_MS = 5 * 60_000;
/** How long after the daemon starts before it first looks. */
export const BATTERY_FIRST_TICK_MS = 2 * 60_000;

export type DueWhy = "new" | "price" | "age";

export type BatteryStore = Pick<Store, "startBatteryRun" | "addBatteryTurn" | "finishBatteryRun" | "failRunningBatteryRuns" | "batteryRuns" | "batteryComplete" | "batteryLowestVolumes" | "setBatterySkip" | "clearBatterySkip">;

/** Why a model is due now, or null: from its runs on this battery id, its listed rates and the time. */
export function dueWhy(rates: Rates | undefined, runs: { latest: BatteryRunRow | null; complete: BatteryRunRow | null }, now: number): DueWhy | null {
  // A model with no listed rates cannot be costed, so it is not measured.
  if (!rates) return null;
  if (runs.latest?.status === "running") return null;
  if (runs.latest && runs.latest.status !== "complete" && runs.latest.finishedAt && now - Date.parse(runs.latest.finishedAt) < BATTERY_RETRY_MS) return null;
  const done = runs.complete;
  if (!done) return "new";
  // Card BT1: a cache read before the one the figures were costed from is older, not changed.
  if (!ratesStand(rates, done)) return "price";
  const at = Date.parse((done.figures as Partial<Measured> | null)?.at ?? done.finishedAt ?? "");
  if (!Number.isFinite(at) || now - at >= BATTERY_INTERVAL_MS) return "age";
  return null;
}

/**
 * The listed models that are due, in ascending order of listed input price, then output price (card H8b, §27.1 cost-bounded passes: the cheapest is
 * measured first, so the bar a dearer model must clear is set before it is asked); ties in the owner's order.
 */
export function pickDue(models: readonly string[], rates: ReadonlyMap<string, Rates>, runsOf: (model: string) => { latest: BatteryRunRow | null; complete: BatteryRunRow | null }, now: number): { model: string; why: DueWhy }[] {
  return models
    .map((model, order) => ({ model, order, why: dueWhy(rates.get(model), runsOf(model), now), rate: rates.get(model) }))
    .filter((d): d is { model: string; order: number; why: DueWhy; rate: Rates } => d.why !== null && d.rate !== undefined)
    .sort((a, b) => a.rate.input - b.rate.input || a.rate.output - b.rate.output || a.order - b.order)
    .map(({ model, why }) => ({ model, why }));
}

export interface ItemVolumes {
  item: string;
  size: string;
  uncached: number;
  cached: number;
  output: number;
}

/** §27.1 step 3: a model is equally cheap as the best when its mean is within this much of it, for the two standard errors. */
export const margin = (a: number, b: number): number => 2 * Math.sqrt(a * a + b * b);

/**
 * Card H8b: a model's cost per full-size turn at the lowest token volumes any measured model used (per item, per kind of token), priced at its own
 * listed rates: the least it could cost. Null where the volumes hold no full-size item.
 */
export function projectedFullMean(volumes: readonly ItemVolumes[], rates: Rates): number | null {
  const full = volumes.filter((v) => v.size === "full");
  if (full.length === 0) return null;
  return full.reduce((sum, v) => sum + v.uncached * rates.input + v.cached * (rates.cacheRead ?? rates.input) + v.output * rates.output, 0) / full.length;
}

/** The best published cost per full-size turn: the lowest `bySize.full.costPerTurn` among complete runs costed at the listed rates now with every check right. */
export function bestPublished(complete: readonly BatteryRunRow[], rates: ReadonlyMap<string, Rates>): { model: string; mean: number; se: number } | null {
  let best: { model: string; mean: number; se: number } | null = null;
  for (const run of complete) {
    const r = rates.get(run.model);
    const f = run.figures as Partial<Measured> | null;
    if (!r || !f?.bySize?.full || !ratesStand(r, run) || f.right !== f.of) continue;
    const c = f.bySize.full.costPerTurn;
    if (!best || c.mean < best.mean) best = { model: run.model, mean: c.mean, se: c.se };
  }
  return best;
}

/**
 * Card H8b (§27.1): whether a model cannot win at its listed price: its projected cost per full-size turn is above the best published one plus the
 * step-3 margin, the projection's se taken as the best's own. Not skipped (so: run it) where there is nothing to project from or to compare with.
 */
export function cannotWin(volumes: readonly ItemVolumes[], rates: Rates, best: { mean: number; se: number } | null): { skip: boolean; projected: number | null } {
  const projected = projectedFullMean(volumes, rates);
  if (projected === null || best === null) return { skip: false, projected };
  return { skip: projected - best.mean > margin(best.se, best.se), projected };
}

export interface BatteryEvent {
  level: "info" | "warn";
  type: string;
  msg: string;
}

export interface BatterySchedulerDeps {
  /** The config's switch (`programs.surfaces.hermes.battery`) and the hermes surface being on. */
  enabled: () => boolean;
  /** The hermes models the owner lists. */
  models: () => string[];
  /** Their listed rates, from hermes's cache. */
  rates: () => Map<string, Rates>;
  /** The plan-credit verdict now (planCreditVerdict): out where the credit is spent or its last reading is over two hours old. */
  verdict: () => { out: boolean; note?: string } | null;
  /** Marks hermes as asked for, so the billing page is read again (tickCredit reads while hermes is in use). */
  wantCredit: () => void;
  /** True while any program turn runs or waits. */
  busy: () => boolean;
  /**
   * Card BT1: why this machine does not measure now, or null where it does (the gate of `job-seats-reading`: one machine measures, and the figures go with that job's state).
   * Absent: it measures, as before.
   */
  blocked?: () => string | null;
  turn: (request: ProgramRequest) => Promise<TurnResult>;
  store: BatteryStore;
  /** A folder for the sheets of a run, `<data>/battery-work`. */
  work: string;
  record: (event: BatteryEvent) => void;
  now?: () => number;
}

export class BatteryScheduler {
  readonly #deps: BatterySchedulerDeps;
  #timer: ReturnType<typeof setInterval> | null = null;
  #first: ReturnType<typeof setTimeout> | null = null;
  #running: string | null = null;
  #stopped = false;
  #waitSaid = 0;

  constructor(deps: BatterySchedulerDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** The model being measured now, if any. */
  get running(): string | null {
    return this.#running;
  }

  /** At boot: a run a stopped daemon left running is failed; looking starts shortly after and goes on every few minutes. */
  start(): void {
    const failed = this.#deps.store.failRunningBatteryRuns(new Date(this.#now()));
    // A run's sheets are removed when it ends; any run folder left is a stopped daemon's, and ours alone.
    if (existsSync(this.#deps.work)) for (const name of readdirSync(this.#deps.work)) rmSync(join(this.#deps.work, name), { recursive: true, force: true });
    if (failed > 0) this.#deps.record({ level: "warn", type: "program.battery", msg: `battery: ${failed} run${failed === 1 ? "" : "s"} the daemon stopped during ${failed === 1 ? "is" : "are"} marked incomplete` });
    this.#first = setTimeout(() => void this.tick(), BATTERY_FIRST_TICK_MS);
    this.#first.unref?.();
    this.#timer = setInterval(() => void this.tick(), BATTERY_TICK_MS);
    this.#timer.unref?.();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#first) clearTimeout(this.#first);
    if (this.#timer) clearInterval(this.#timer);
    this.#first = null;
    this.#timer = null;
  }

  /** One look: starts a run of the first due model if nothing stands in the way. Never throws. */
  async tick(): Promise<void> {
    if (this.#running || this.#stopped || !this.#deps.enabled()) return;
    // Card BT1: the other machine's to measure; nothing is looked at, nothing is said (its figures come with the job's state).
    if (this.#deps.blocked?.() != null) return;
    try {
      const now = this.#now();
      const rates = this.#deps.rates();
      // Card H8b: the cheapest due model first; one that cannot win at its listed price is not run (and says so once), and the next is looked at.
      // Every look judges again, so a changed price, measurement or battery id changes the verdict by itself.
      let due: { model: string; why: DueWhy } | undefined;
      for (const d of pickDue(this.#deps.models(), rates, (model) => this.#deps.store.batteryRuns("hermes", model, BATTERY_ID), now)) {
        const r = rates.get(d.model)!;
        const best = bestPublished(this.#deps.store.batteryComplete("hermes", BATTERY_ID), rates);
        const judged = cannotWin(this.#deps.store.batteryLowestVolumes("hermes", BATTERY_ID), r, best);
        if (judged.skip && best && judged.projected !== null) {
          const fresh = this.#deps.store.setBatterySkip({ surface: "hermes", model: d.model, battery: BATTERY_ID, input: r.input, output: r.output, projected: judged.projected, best: best.mean, bestSe: best.se, ratesReadAt: r.readAt }, new Date(now));
          if (fresh) this.#deps.record({ level: "info", type: "program.battery", msg: `battery ${BATTERY_ID}: ${d.model} is not run: at the lowest token volumes any measured model used it would cost $${judged.projected.toFixed(5)} a full-size turn, above ${best.model}'s $${best.mean.toFixed(5)} plus the margin $${margin(best.se, best.se).toFixed(5)}` });
          continue;
        }
        this.#deps.store.clearBatterySkip("hermes", d.model, BATTERY_ID);
        due = d;
        break;
      }
      if (!due) return;
      const verdict = this.#deps.verdict();
      if (verdict?.out) {
        this.#deps.wantCredit();
        if (now - this.#waitSaid >= 30 * 60_000) {
          this.#waitSaid = now;
          this.#deps.record({ level: "info", type: "program.battery", msg: `battery: ${due.model} is due (${due.why}) and waits for a fresh plan-credit verdict (${verdict.note ?? "out"})` });
        }
        return;
      }
      if (this.#deps.busy()) return;
      await this.measure(due.model, rates.get(due.model)!, due.why);
    } catch (error) {
      this.#deps.record({ level: "warn", type: "program.battery", msg: `battery: a look failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` });
    }
  }

  /** Runs the battery on one model and keeps the run; the result. */
  async measure(model: string, rates: Rates, why: string): Promise<BatteryRunResult> {
    this.#running = model;
    const { store } = this.#deps;
    const runId = store.startBatteryRun({ surface: "hermes", model, battery: BATTERY_ID, input: rates.input, output: rates.output, cacheRead: rates.cacheRead, ratesReadAt: rates.readAt }, new Date(this.#now()));
    this.#deps.record({ level: "info", type: "program.battery", msg: `battery ${BATTERY_ID}: run ${runId} on ${model} begins (${why})` });
    try {
      const result = await runBattery(model, rates, String(runId), {
        turn: this.#deps.turn,
        work: this.#deps.work,
        ...(this.#deps.now ? { now: this.#deps.now } : {}),
        stopped: () => this.#stopped,
        lost: () => this.#deps.blocked?.() != null,
        onTurn: (t) => store.addBatteryTurn(runId, { round: t.round, item: t.item, size: t.size, requestId: t.requestId, complete: t.complete, ended: t.ended, seconds: t.seconds, inputTokens: t.usage?.inputTokens ?? null, cachedTokens: t.usage?.cachedInputTokens ?? null, outputTokens: t.usage?.outputTokens ?? null, costUsd: t.costUsd, right: t.right, of: t.of, missed: t.missed, endedAt: t.endedAt }),
      });
      const right = result.turns.reduce((n, t) => n + t.right, 0);
      const of = result.turns.reduce((n, t) => n + t.of, 0);
      store.finishBatteryRun(runId, { status: result.status, why: result.why, right, of, figures: result.figures }, new Date(this.#now()));
      this.#deps.record({ level: result.status === "complete" ? "info" : "warn", type: "program.battery", msg: result.status === "complete" ? `battery ${BATTERY_ID}: run ${runId} on ${model} complete, ${right} of ${of} right, $${result.figures?.costPerTurn.mean.toFixed(5)} a turn, ${result.figures?.seconds.mean.toFixed(0)} s a turn` : `battery ${BATTERY_ID}: run ${runId} on ${model} incomplete after ${result.turns.length} turns: ${result.why ?? "no reason given"}` });
      return result;
    } catch (error) {
      const why_ = `the run failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
      store.finishBatteryRun(runId, { status: "incomplete", why: why_, right: 0, of: 0, figures: null }, new Date(this.#now()));
      this.#deps.record({ level: "warn", type: "program.battery", msg: `battery ${BATTERY_ID}: run ${runId} on ${model} ${why_}` });
      return { status: "incomplete", why: why_, turns: [], figures: null };
    } finally {
      this.#running = null;
    }
  }
}
