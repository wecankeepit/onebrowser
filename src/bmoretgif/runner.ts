/**
 * bmoreTGIF's runtime, M40 (23 October 2026): when a weekend's issue is
 * assembled, one at a time, each attempt recorded.
 *
 * The issue is the weekly "<site> YYYYMMDD": the
 * nearest upcoming weekend's one-weekend happenings, one per page. The
 * assembly itself (capture, extraction, collation, `issue.json`) is worker
 * two's `assemble(weekend)`, given to the runner, so the schedule and the store
 * stand and test on their own.
 *
 * **When.** On demand only (the owner, 25 October, plan 40e2dc3): a make
 * is started for a weekend through `POST /api/bmoretgif/assemble` or a twin
 * request. The Friday schedule and its catch-up are retired; the block's
 * `enabled` and `hour` are no longer read.
 *
 * **Which weekend.** `weekendFor` in ./weekend.ts, worker two's and shared:
 * Friday to Sunday, the coming one from Monday to Thursday and the one in
 * progress from Friday to Sunday.
 */
import type { Registry } from "../registry/index.ts";
import { weekendFor, type Weekend } from "./weekend.ts";

/**
 * What the runner reads from the `bmoretgif:` block. The block's schema is
 * worker two's (sources and their shape); these are the fields the schedule
 * turns on.
 */
export interface BmoretgifSchedule {
  enabled: boolean;
  /** Local hour, 0–23, of the Friday run. */
  hour: number;
  /** IANA time zone the weekend and the hour are in. */
  timezone: string;
}

/** What an assembly says it did, kept on the run's row. Never a secret. */
export interface AssembleResult {
  counts: Record<string, unknown>;
  /**
   * Why the run is set aside (plans 65eb0a4, 769d35a): it covered fewer
   * sources than the weekend's last ok run, or the cadence refused it too many
   * reads; its staging is not promoted, so issue.json, and so the mirror, keep
   * the good one.
   */
  degraded?: string;
}

/**
 * What a run is asked to do (plans 289b728, d4ec37c): which weekend (any,
 * a past one redone), which sources (null for all), and whether pictures are
 * finished now or later. Absent, a run is today's: the coming weekend, every
 * source, pictures now. Every make re-reads its sources (plan 40e2dc3), so
 * there is no "fresh" to ask for.
 */
export interface RunOptions {
  friday?: string;
  sources?: readonly string[] | null;
  pictures?: "now" | "later";
  /** Who asked (plan 3d9f028); "manager" when absent. */
  startedBy?: StartedBy;
  /** A recording make (plan ae7e658): no model call without a kept answer; set aside, never the issue. */
  kept?: "only";
}

/**
 * Who started a make, or a hold (plan 3d9f028), so Review can say so: the
 * manager's token calls, the owner's Make button on the page, or a twin
 * request through Firestore. Kept on the run's row (migration 038).
 */
export const STARTED_BY = ["manager", "operator:page", "operator:twin"] as const;
export type StartedBy = (typeof STARTED_BY)[number];

/** A request body's `by`: one of STARTED_BY, "manager" when left out, or why not in words for a 400. */
export function startedByFrom(asked: unknown): { startedBy: StartedBy } | { error: string } {
  if (asked === undefined || asked === null) return { startedBy: "manager" };
  if (typeof asked !== "string" || !(STARTED_BY as readonly string[]).includes(asked)) return { error: `"by" must be one of ${STARTED_BY.map((by) => `"${by}"`).join(", ")}` };
  return { startedBy: asked as StartedBy };
}

/** What the assembly is told: the options settled, the draft's id (its run's) when it reads some sources only, and where to say its stage. */
export interface AssembleOptions {
  sources: readonly string[] | null;
  pictures: "now" | "later";
  draft: number | null;
  /** The make's run, whose folder its outputs are staged in (plan 769d35a). */
  runId?: number;
  /** Where the make is (plan 316f530): the stage, and how far through it when that is known. */
  progress?: (name: StageName, done?: number | null, total?: number | null) => void;
  /** A recording make (plan ae7e658), as RunOptions.kept. */
  kept?: "only";
  /**
   * The curator order as it stood when the make started (plan 70d0de9): every source id of the block, first to last,
   * which collation reads as the curator rank. A change while the make runs is the next make's.
   */
  curatorRank?: readonly string[];
  /** The owner's starred sources as the make started (29 October 2026), in the block's order: collation's `starredSources`. */
  starredSources?: readonly string[];
}

/** A make's stages, in order (plan 316f530). */
export type StageName = "read" | "decide" | "compose" | "lay out";
export interface RunStage {
  name: StageName;
  done: number | null;
  total: number | null;
}

export type Assemble = (weekend: Weekend, options?: AssembleOptions) => Promise<AssembleResult>;

/** How far back a weekend may be redone, and how far ahead assembled (plan d4ec37c). */
export const RUN_WEEKS_BACK = 8;
export const RUN_WEEKS_AHEAD = 4;

/**
 * A run asked for, from the page's body or the twin's request, checked once
 * for both (plan d4ec37c): a Friday within RUN_WEEKS_BACK and
 * RUN_WEEKS_AHEAD of the coming one, sources null or 1 to 40 of the block's
 * (none twice), fresh a bool, pictures "now" or "later". The options, or why
 * not, in words for a 400 or a refused request.
 */
export function runOptionsFrom(
  asked: { friday?: unknown; sources?: unknown; fresh?: unknown; pictures?: unknown },
  context: { coming: Weekend; sources: readonly string[] },
): { options: RunOptions } | { error: string } {
  const friday = asked.friday ?? context.coming.fri;
  if (typeof friday !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(friday) || Number.isNaN(Date.parse(`${friday}T12:00:00Z`))) return { error: '"friday" must be a date, YYYY-MM-DD' };
  if (new Date(`${friday}T12:00:00Z`).getUTCDay() !== 5) return { error: `${friday} is not a Friday` };
  const weeks = (Date.parse(`${friday}T12:00:00Z`) - Date.parse(`${context.coming.fri}T12:00:00Z`)) / (7 * 86_400_000);
  if (weeks < -RUN_WEEKS_BACK || weeks > RUN_WEEKS_AHEAD) return { error: `${friday} is more than ${RUN_WEEKS_BACK} weeks back or ${RUN_WEEKS_AHEAD} ahead` };
  let sources: string[] | null = null;
  if (asked.sources !== undefined && asked.sources !== null) {
    if (!Array.isArray(asked.sources) || asked.sources.length === 0 || asked.sources.length > 40) return { error: '"sources" must be a list of 1 to 40 source ids, or left out for all' };
    const unknown = asked.sources.filter((id) => typeof id !== "string" || !context.sources.includes(id));
    if (unknown.length > 0) return { error: `not sources of the block: ${unknown.map(String).join(", ")}` };
    if (new Set(asked.sources).size !== asked.sources.length) return { error: '"sources" names a source twice' };
    sources = asked.sources as string[];
  }
  if (asked.pictures !== undefined && asked.pictures !== "now" && asked.pictures !== "later") return { error: '"pictures" must be "now" or "later"' };
  return { options: { friday, sources, pictures: (asked.pictures as "now" | "later" | undefined) ?? "now" } };
}

/** The weekend of a Friday, YYYY-MM-DD: that day and the two after it. */
export function weekendOf(friday: string): Weekend {
  const day = (n: number) => new Date(Date.parse(`${friday}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  return { fri: friday, sat: day(1), sun: day(2) };
}

/** "twin": asked for from the twin, through Firestore (requests.ts). "pictures": an issue's or draft's image stage, after (finishPictures). */
export type RunWhy = "schedule" | "catch-up" | "assemble" | "twin" | "pictures" | "preview" | "web";

export interface BmoretgifStatus {
  running: boolean;
  why: RunWhy | null;
  friday: string | null;
  startedAt: string | null;
  /** The running run's row (a draft's id when it is one); what a twin request is answered with. */
  runId?: number | null;
  /** Where it is (plan 316f530); null idle or before its first stage. */
  stage?: RunStage | null;
  /** Who started it (plan 3d9f028); null idle. */
  startedBy?: StartedBy | null;
}

export interface BmoretgifDeps {
  registry: Registry;
  /** The block as it stands now, read at each decision so a config reload takes. */
  schedule: () => BmoretgifSchedule | null;
  assemble: Assemble;
  /**
   * Why an assembly may not start now: a source profile's open breaker, "anon
   * is resting until …" (plan 65eb0a4). Null, or absent, when none is open.
   */
  resting?: () => string | null;
  /**
   * Card BT1a: why a make over these sources may not start on this node, `identity_elsewhere: …`: a source it would read in a browser sits on
   * an identity this node does not hold (§11), and a make would drive this node's own Chrome beside the holder's. Null, or absent, when none.
   */
  elsewhere?: (sources: readonly string[]) => string | null;
  /** After an assembled or degraded run: the hosted mirror's publish. Never awaited, never fails the run. */
  afterRun?: (friday: string) => void;
  /** The block's source ids, in order: a run naming all of them is a full run, not a draft. */
  sources?: () => readonly string[];
  /**
   * The ticked ones (29 October 2026, the Make tab's defaults), in the block's order: what a make that names no
   * sources reads, and a full make still. Absent, every source.
   */
  enabled?: () => readonly string[];
  /** Why a full make may not start now: the day's read budget would starve it (plan 769d35a). Null, or absent, when it fits. */
  budget?: () => { message: string; freesAt: string } | null;
  /** The curator order now (plan 70d0de9), read once as a make starts; absent, a make carries none. */
  curatorRank?: () => readonly string[];
  /** The starred sources now, read once as a make starts; absent, a make carries none. */
  starred?: () => readonly string[];
  now?: () => Date;
}


export class BmoretgifRunner {
  readonly #deps: BmoretgifDeps;
  #status: BmoretgifStatus = { running: false, why: null, friday: null, startedAt: null, runId: null, stage: null, startedBy: null };

  constructor(deps: BmoretgifDeps) {
    this.#deps = deps;
  }

  get status(): BmoretgifStatus {
    return { ...this.#status };
  }

  #now(): Date {
    return (this.#deps.now ?? (() => new Date()))();
  }

  /** Why a make over these sources may not start for the day's read budget, or null; a draft reads too little to ask (plan 769d35a). */
  budget(sources: readonly string[] | null): { message: string; freesAt: string } | null {
    return this.isDraft(sources) ? null : (this.#deps.budget?.() ?? null);
  }

  /**
   * Whether a run over these sources is a draft: some of the block's, not all. Naming every one is a full run, and
   * so is naming exactly the ticked ones, which is what naming none reads.
   */
  isDraft(sources: readonly string[] | null): boolean {
    if (!sources) return false;
    const asked = new Set(sources);
    const same = (ids: readonly string[]) => asked.size === ids.length && ids.every((id) => asked.has(id));
    return !same(this.sources()) && !same(this.enabled());
  }

  /** The ticked source ids, in the block's order; every source when none is saved off. */
  enabled(): readonly string[] {
    return this.#deps.enabled?.() ?? this.sources();
  }

  /** The block's source ids, in order. */
  sources(): readonly string[] {
    return this.#deps.sources?.() ?? [];
  }

  /**
   * Why an assembly may not start now (a resting source profile; card BT1a: an identity held elsewhere for a source it would read), or null.
   * `sources` is what the make names: none reads the ticked ones, as `run` does.
   */
  resting(sources: readonly string[] | null = null): string | null {
    return this.#deps.resting?.() ?? this.#deps.elsewhere?.(this.reading(sources)) ?? null;
  }

  /** The source ids a make naming these reads: the named ones, else the ticked ones (every one when all are). */
  reading(named: readonly string[] | null): string[] {
    if (named) return [...new Set(named)];
    const enabled = this.enabled();
    return enabled.length < this.sources().length ? [...enabled] : [...this.sources()];
  }

  /** The weekend an assembly now would be for, or null without a block. */
  weekend(): Weekend | null {
    const schedule = this.#deps.schedule();
    return schedule ? weekendFor(this.#now(), schedule.timezone) : null;
  }

  /**
   * Assemble a weekend: the nearest upcoming one, or the one `options.friday`
   * names. Resolves when the assembly ends; `started` is false when one is
   * already going or there is no block. Nothing thrown by `assemble` escapes:
   * it ends the run as failed, with its message as the reason. A run over
   * some of the sources is a draft (plan d4ec37c): kept beside the issue,
   * never mirrored, no degraded comparison.
   */
  async run(why: RunWhy, options: RunOptions = {}): Promise<{ started: boolean; friday: string | null; resting?: string; budget?: string; runId?: number }> {
    const schedule = this.#deps.schedule();
    if (!schedule || this.#status.running) return { started: false, friday: this.#status.friday };
    const weekend = options.friday ? weekendOf(options.friday) : weekendFor(this.#now(), schedule.timezone);
    const sources = this.isDraft(options.sources ?? null) ? [...new Set(options.sources!)] : null;
    // A full make reads what it named, or the ticked sources; null is the whole block, as before.
    const named = options.sources ? [...new Set(options.sources)] : null;
    const enabled = this.enabled();
    const reads = sources ?? (named && named.length < this.sources().length ? named : !named && enabled.length < this.sources().length ? [...enabled] : null);
    const { registry } = this.#deps;
    // A resting profile would read nothing but refusals, and a run of refusals is a worse issue than none.
    const resting = this.resting(options.sources ?? null);
    if (resting) {
      if (why !== "assemble") registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${weekend.fri} (${why}): not assembled: ${resting}` });
      return { started: false, friday: weekend.fri, resting };
    }
    const budget = this.budget(options.sources ?? null);
    if (budget) return { started: false, friday: weekend.fri, budget: budget.message };
    const startedBy = options.startedBy ?? "manager";
    const id = registry.store.startBmoretgifRun(weekend.fri, why, this.#now(), startedBy);
    this.#status = { running: true, why, friday: weekend.fri, startedAt: this.#now().toISOString(), runId: id, stage: null, startedBy };
    const began = this.#now().getTime();
    const pictures = options.pictures ?? "now";
    // Taken now: the make keeps the order it started with.
    const curatorRank = this.#deps.curatorRank?.();
    const starredSources = this.#deps.starred?.();
    const progress = (name: StageName, done: number | null = null, total: number | null = null) => {
      if (this.#status.runId === id) this.#status = { ...this.#status, stage: { name, done, total } };
    };
    try {
      const result = await this.#deps.assemble(weekend, { sources: reads, pictures, draft: sources ? id : null, runId: id, progress, ...(options.kept ? { kept: options.kept } : {}), ...(curatorRank ? { curatorRank: [...curatorRank] } : {}), ...(starredSources ? { starredSources: [...starredSources] } : {}) });
      if (sources) {
        registry.store.finishBmoretgifRun(id, { state: "draft", counts: result.counts }, this.#now());
        registry.store.addBmoretgifDraft({ run_id: id, friday: weekend.fri, sources, fresh: true, pictures }, this.#now());
        registry.record({
          level: "info",
          type: "bmoretgif.drafted",
          msg: `${weekend.fri} (${why}): draft ${id} of ${sources.join(", ")}; ${summarise(result.counts)}, ${Math.round((this.#now().getTime() - began) / 1000)} s`,
        });
        return { started: true, friday: weekend.fri, runId: id };
      }
      if (result.degraded) {
        registry.store.finishBmoretgifRun(id, { state: "degraded", reason: result.degraded, counts: result.counts }, this.#now());
        registry.record({
          level: "warn",
          type: "bmoretgif.degraded",
          msg: `${weekend.fri} (${why}): ${result.degraded}; ${summarise(result.counts)}, ${Math.round((this.#now().getTime() - began) / 1000)} s`,
        });
        // issue.json is untouched, so the mirror's pass after it changes only its meta's latestRun (plan 87860cc).
        try {
          this.#deps.afterRun?.(weekend.fri);
        } catch {
          // As below: not the run's to fail.
        }
        return { started: true, friday: weekend.fri, runId: id };
      }
      registry.store.finishBmoretgifRun(id, { state: "ok", counts: result.counts }, this.#now());
      registry.record({
        level: "info",
        type: "bmoretgif.assembled",
        msg: `${weekend.fri} (${why}): ${summarise(result.counts)}, ${Math.round((this.#now().getTime() - began) / 1000)} s`,
      });
      try {
        this.#deps.afterRun?.(weekend.fri);
      } catch {
        // The run is assembled; what follows it is not the run's to fail.
      }
    } catch (error) {
      const reason = (error as Error).message || String(error);
      registry.store.finishBmoretgifRun(id, { state: "failed", reason }, this.#now());
      registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${weekend.fri} (${why}): ${reason}` });
    } finally {
      this.#status = { running: false, why: null, friday: null, startedAt: null, runId: null, stage: null, startedBy: null };
    }
    return { started: true, friday: weekend.fri, runId: id };
  }

  /**
   * Work on a weekend that must not overlap an assembly (plan 289b728: an
   * image stage finished after), held as a run is: the status says running,
   * so an assembly, a twin request or another hold is refused meanwhile.
   * False, and `work` not called, when something is already running.
   */
  hold(why: RunWhy, friday: string, work: () => Promise<void>, stage: StageName = "compose", startedBy: StartedBy = "manager"): { started: false } | { started: true; done: Promise<void> } {
    if (this.#status.running) return { started: false };
    this.#status = { running: true, why, friday, startedAt: this.#now().toISOString(), runId: null, stage: { name: stage, done: null, total: null }, startedBy };
    const done = (async () => {
      try {
        await work();
      } finally {
        this.#status = { running: false, why: null, friday: null, startedAt: null, runId: null, stage: null, startedBy: null };
      }
    })();
    return { started: true, done };
  }

  /** At start: runs left running by the last daemon closed as abandoned. Nothing is scheduled (plan 40e2dc3). */
  start(): void {
    const abandoned = this.#deps.registry.store.abandonBmoretgifRuns(this.#now());
    if (abandoned > 0) {
      this.#deps.registry.record({
        level: "info",
        type: "bmoretgif.failed",
        msg: `${abandoned} assembly(ies) left running by the last daemon, marked abandoned`,
      });
    }
  }

  /** Nothing to stop: no timers since the schedule was retired. */
  stop(): void {}
}

/**
 * "3 sources, 41 listings, 12 happenings": the counts as words, in their
 * order, numbers only; and the first host that challenged, when one did.
 */
function summarise(counts: Record<string, unknown>): string {
  const parts = Object.entries(counts)
    .filter(([, value]) => typeof value === "number")
    .map(([key, value]) => `${value} ${key}`);
  if (typeof counts.firstChallengedHost === "string") parts.push(`first challenged by ${counts.firstChallengedHost}`);
  return parts.length > 0 ? parts.join(", ") : "no counts";
}
