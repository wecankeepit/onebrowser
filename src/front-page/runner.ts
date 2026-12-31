/**
 * The front page's run, M30: every source in the block's order, one at a time,
 * each read and then edited, each attempt recorded.
 *
 * **Sources never block each other.** A wall, a failed read, a model error or
 * a missing key ends that source's turn with its reason, and the next source
 * starts; the page shows "not read today: <reason>" with the last good output.
 *
 * **One run at a time.** A Refresh while a run is going is refused rather than
 * queued: the run in progress will reach every source anyway.
 *
 * **When.** At the block's hour in its time zone, once a day; and once at
 * start, ten minutes after it, if the block is enabled and nothing has been
 * attempted today and the hour has passed — so a restart never adds seven wakes
 * to the relaunch burst, and a daemon down at 05:00 still reads the day.
 *
 * **Several pages, one at a time** (plan 6ad784c). Each page has a runner, and
 * the pages' runners share a `RunQueue`: a page whose turn comes while another
 * runs waits, queued, since most reads share the anon profile's pacing.
 * FrontPages (pages.ts) owns the clock then, ticking the pages in order.
 */
import { otherMachineWords } from "../policy/closed-here.ts";
import { DAEMON_STOPPED } from "../store/index.ts";
import { BackfillMarker, PRUNED } from "./backfill-marker.ts";
import { nextTurn } from "../loop-turn.ts";
import type { Registry } from "../registry/index.ts";
import type { FrontPageConfig, FrontPageSource } from "../config/schema.ts";
import type { SecretResolver } from "../secrets/index.ts";
import { captureSource, type CaptureState } from "./capture.ts";
import { reachOf } from "../policy/reach.ts";
import { accountRefusal } from "../model/refusal.ts";
import { ModelError, organise } from "./model.ts";
import { FRONT_AI, NOT_SORTED } from "./sorting-trouble.ts";
import { NobodySorts, type ProgramSorter } from "./sorter.ts";
import { YOUTUBE_FRAMING } from "./youtube.ts";
import { ASK_STAND_MS, AskRefused, AskUncertain, CLAIM_LIMIT_MS, outputFromAnswer, type Answer, type AskState, type FailWhy, type SourceAsker, refusedByRules } from "./source-pair.ts";
import { dayIn, hourIn, linksFor, sortedFrom, type Capture, type FrontPageFiles } from "./files.ts";

/** The reason of a source read for somebody who asked for the headlines unsorted. */
const CHOSEN = "you asked for the headlines unsorted";

/** Card HB4: how the row of a source begins that another node read and whose page never came here: it is read here, once. */
const NEVER_CAME = "its page never came here";
const neverCame = (run: { reason: string | null } | null): boolean => run?.reason?.startsWith(NEVER_CAME) === true;

export const CATCH_UP_DELAY_MS = 10 * 60_000;
const TICK_MS = 60_000;

export type SourceState = "pending" | "running" | CaptureState;

/** The pages' runs, one after another (plan 6ad784c): each job starts when every job queued before it has ended. */
export class RunQueue {
  #tail: Promise<void> = Promise.resolve();
  #pending = 0;

  /** A job is queued or running. */
  get busy(): boolean {
    return this.#pending > 0;
  }

  run<T>(job: () => Promise<T>): Promise<T> {
    this.#pending += 1;
    const result = this.#tail.then(job).finally(() => {
      this.#pending -= 1;
    });
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export interface RunStatus {
  running: boolean;
  /** Waiting for another page's run to end (plan 6ad784c); the runner always says, a stand-in may not. */
  queued?: boolean;
  why: RunReason | null;
  startedAt: string | null;
  current: string | null;
  sources: { id: string; state: SourceState }[];
}

/** `pair`: card LN1, one source read for another node that asked for it (a manual kind: it does not need the job). */
/** `kept`: only what was read earlier today and nobody could sort then; it opens no site. */
export type RunReason = "schedule" | "refresh" | "catch-up" | "pair" | "kept";

/** What `start` backfilled: index rows added and outputs given their links, or why it stopped. */
export interface Backfilled {
  indexed: number | null;
  linked: number | null;
  error: string | null;
  /** Card S1b: how long each part of the backfill took (ms), and how many captures (day × source) it walked, so a slow start names what dominates it. */
  indexMs?: number;
  linkMs?: number;
  captures?: number;
  /** Card S1c: of those captures, how many the backfill read and how many the marker let it skip. */
  walked?: number;
  skipped?: number;
  /**
   * Card W1c: where the backfill's time went (ms; the index pass and the links pass together): the index summary (sqlite, a source at a time), the
   * directory listings, the stamps (stat), and the captures and outputs read and indexed; and the longest single step of any of those, which is the
   * longest the loop could have been held by it (a step is one source's summary, one day's listing or stamps, or one capture read and indexed).
   */
  summaryMs?: number;
  listMs?: number;
  statMs?: number;
  walkMs?: number;
  longestMs?: number;
}

/** Card W1c: the backfill's accumulating clock; see `Backfilled`. */
export interface BackfillTiming {
  summaryMs: number;
  listMs: number;
  statMs: number;
  walkMs: number;
  longestMs: number;
}

/** A step of the backfill, added to one of the timing's parts and to its longest. A missing timing times nothing. */
function timer(timing?: BackfillTiming) {
  return async <T>(part: "summaryMs" | "listMs" | "statMs" | "walkMs", step: () => Promise<T>): Promise<T> => {
    if (!timing) return step();
    const started = performance.now();
    try {
      return await step();
    } finally {
      const took = performance.now() - started;
      timing[part] += took;
      if (took > timing.longestMs) timing.longestMs = took;
    }
  };
}

export interface RunnerDeps {
  registry: Registry;
  files: FrontPageFiles;
  secrets: Pick<SecretResolver, "resolve">;
  /** The block as it stands now: read at each run, so a config reload takes. */
  block: () => FrontPageConfig | null;
  capture?: typeof captureSource;
  organise?: typeof organise;
  /** Card NU8: who sorts where the block names no key; nothing is read before the person's yes, or before they ask for the headlines unsorted. */
  sorter?: Pick<ProgramSorter, "call" | "agreed" | "stopped" | "atOnce" | "plain" | "reads" | "able" | "fresh">;
  now?: () => Date;
  /**
   * After a run, whatever it read (M34: the hosted mirror publishes then).
   * Called and not awaited, its errors its own: nothing after a run may hold
   * the run up or fail it.
   */
  afterRun?: (day: string, whole: boolean) => void;
  /** Shared with the other pages' runners, so no two pages run at once (plan 6ad784c). */
  queue?: RunQueue;
  /** The page's id, said in its start's event; the front page's when absent. */
  page?: string;
  /**
   * Card J1a: why this node does not run the page now (another node holds its `job-<name>`), or null; read at each tick and catch-up.
   * Absent, never blocked. A blocked tick runs nothing and marks nothing, so the page's hour is still its own when the hold comes here.
   */
  jobBlocked?: () => string | null;
  /** Card J1a: whether a source's identity (its profile) is held by another node; such a source is passed over, with no run row. */
  identityBlocked?: (profile: string) => boolean;
  /**
   * Card J1c: a node that has no model key is not an error. Where this answers true, a source whose key cannot be resolved is read and indexed and
   * the run ends `skipped` (an info line), no model called. Where it does not (the mini: its key is lost, which is a failure), nothing changes.
   */
  keyOptional?: () => boolean;
  /**
   * Card RS1: whether a listing on an identity another living node holds may be read here now as a standby's visit (the holds' `standbyRead`), or why not.
   * Absent, never: a source on such an identity is passed over as before.
   */
  standbyRead?: (identity: string) => { kind: "visit"; holder: string } | { kind: "wait"; why: string; until: number | null } | null;
  /** This node's name, for the run row and the event. */
  node?: () => string;
  /** Card NR1: the other nodes' names (the holds' peers, this node left out), for what the page says of a source that refuses this machine. */
  others?: () => string[];
  /** Overridden in tests. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Card FI1: what a node that takes the job lacks (the index, the order, yesterday's page) is read from the published copy once, before its first run;
   * and a source with no capture of its own before today is given the published page's lines as background.
   */
  restorer?: { ensure(): Promise<void>; background(source: string): Capture | null; completed?(): boolean; owedDay?(): string | null; gaveUp?(): { why: string | null; hours: 2 | 4 }; owe?(): void; tryAgain?(missing: readonly string[]): boolean; settle?(): void; dayOver?(missing: readonly string[]): void };
  /**
   * Card LN1: a source whose identity another living node holds is asked of that node (`front_page.source_pair`), and its output taken in. Absent or
   * not enabled: never, and every source is as it was.
   */
  pair?: SourceAsker;
}

/** Card LN1d: what a look at an ask came to (see `#pairLook`). */
type PairLook = "wait" | "free" | "walled" | "imported";
/** Card LN1d: a failed look at an ask is said at most this often for one source. */
const PAIR_WARN_EVERY_MS = 30 * 60_000;
/** Card LN1e: a source whose ask the rules refused is asked once more an hour on (and at each Refresh by the owner): a refusal that was a passing one does not hold for the day. */
export const ASK_REFUSED_RETRY_MS = 60 * 60_000;
/** Card LN1d (third round): all the asks of a run are written at once, and the run waits at most this long for all of them together. */
export const PAIR_ASKS_WITHIN_MS = 8_000;

/** Card RS1: the holder used the identity a moment ago: waited out when it is no more than this, else the source is passed over. */
export const STANDBY_GAP_PATIENCE_MS = 2 * 60_000;

/** Card FP1b: how long after a source whose request never left this machine the one second try is made, the same day. */
export const RETRY_AFTER_MS = 15 * 60_000;

export class FrontPageRunner {
  readonly #deps: RunnerDeps;
  #status: RunStatus = { running: false, queued: false, why: null, startedAt: null, current: null, sources: [] };
  #lastScheduledDay: string | null = null;
  #timers: NodeJS.Timeout[] = [];
  /** When `start` ran; the tick waits out the catch-up's delay after it too. */
  #startedAt: number | null = null;
  /** Card J1a: a tick or catch-up found the page held elsewhere since the last run here, so the first one that finds it ours catches the day up. */
  #wasBlocked = false;
  /**
   * Cards V5 and V5b: the days whose whole run began here and has not ended, by the job's hold lost under it or by the daemon stopping. On disk, so a
   * restart takes today's up again; none of them is published until it is whole. `elsewhere`: another node ran that day, so it is not taken up here.
   */
  #unfinished: Record<string, "open" | "elsewhere">;

  constructor(deps: RunnerDeps) {
    this.#deps = deps;
    this.#unfinished = deps.files.readUnfinished();
  }

  /** Card FP1: the sources of one day passed over with no run row because their identity was held elsewhere or in a takeover's wait (this process only). */
  #waiting: { day: string; ids: Set<string> } | null = null;

  /**
   * Card FP1b: sources whose attempt of the day failed with nothing having left this machine (the name never looked up, no network: `reachOf`; or a model call that
   * never got out), and when each may be tried once more. A row of the attempt stays (it counts as an attempt, as before); the second try is a row of its own.
   * Never for a reset, a timeout, a TLS error or any answer from a site: those are `ambiguous` and stay as they were. This process only: a restart forgets it.
   */
  readonly #retries = new Map<string, { day: string; at: number; kind: "read" | "model" }>();
  /** `day|source` of every second try planned: one a day, whatever it ends in. */
  readonly #retried = new Set<string>();

  #mark(day: string, state: "open" | "elsewhere" | null): void {
    if ((this.#unfinished[day] ?? null) === state) return;
    const { [day]: _was, ...rest } = this.#unfinished;
    this.#unfinished = state === null ? rest : { ...rest, [day]: state };
    this.#deps.files.writeUnfinished(this.#unfinished);
  }

  /** Card V5b: the days that are not whole here: the mirror leaves them out. */
  unfinishedDays(): ReadonlySet<string> {
    return new Set(Object.keys(this.#unfinished));
  }

  get status(): RunStatus {
    return { ...this.#status, sources: this.#status.sources.map((s) => ({ ...s })) };
  }

  #now(): Date {
    return (this.#deps.now ?? (() => new Date()))();
  }

  /**
   * Run every source, in order. Resolves when the run ends; `started` is false
   * when one was already going or queued, or there is no block. With a queue,
   * the run waits for the other pages' first. `goesOn`: the day's sorted sources
   * are left as they are, and only what is missing is read.
   */
  async runAll(why: RunReason, only?: string, goesOn = false): Promise<{ started: boolean }> {
    // Nobody waits for most runs: what one cannot finish is said here and ends nothing else.
    try {
      if (!this.#runnable(only)) return { started: false };
      if (this.#status.running || this.#status.queued) {
        if (goesOn && this.#status.running) this.#onceMore = true;
        return { started: false };
      }
      const queue = this.#deps.queue;
      if (!queue) return await this.#run(why, only, goesOn);
      this.#status = { ...this.#status, queued: true };
      return await queue.run(() => {
        this.#status = { ...this.#status, queued: false };
        return this.#run(why, only, goesOn);
      });
    } catch (error) {
      this.#deps.registry.record({ level: "warn", type: "front_page.run_broke", msg: `a run (${why}) broke: ${error instanceof Error ? error.message.slice(0, 160) : "unknown"}` });
      return { started: true };
    }
  }

  #sorter(block: FrontPageConfig): RunnerDeps["sorter"] {
    return block.api_key === undefined ? this.#deps.sorter : undefined;
  }

  /** Card NU8: this run found no program that may sort: the sources after it are read and kept, and nobody is asked for them. */
  #spent: string | null = null;
  /** A yes, or the wish for the headlines unsorted, that came while a run was going: what that one leaves is taken up right after it. */
  #onceMore = false;

  /** Card PA1: this run's key can't be used at all, and why, as the row of the source it was met at says it: no other source is sent with it. */
  #refused: string | null = null;
  /** The sources this run read after that, or with nobody to sort them, and left unsorted. */
  #unsorted = 0;

  /**
   * Card PA1: a source this day left unsorted, for the key or for a program at its limit, whose page is kept here: sorting it opens nothing, so it doesn't matter who may visit the site now,
   * nor that a standby's one visit of the day is used up.
   */
  #kept(left: Readonly<Record<string, "read" | "sort">>, source: FrontPageSource, day: string): boolean {
    return left[source.id] === "sort" && source.refuses_here !== true && this.#deps.files.readCapture(day, source.id) !== null;
  }

  /** The sources of the day that were read here and that nobody could sort: sorting them now opens no site. Not one with a second visit due, nor one another computer is asked for. */
  #toSort(block: FrontPageConfig, day: string): FrontPageSource[] {
    const left = this.#deps.files.readLeft(day);
    return block.sources.filter((s) => this.#kept(left, s, day) && !this.#retryDue(s.id, day) && this.#pair.get(this.#pairKey(day, s.id)) !== "wait");
  }

  /** The sources being read and sorted now that had nothing unsorted to show before: the page keeps their older stories until they are done. */
  readonly #inWork = new Set<string>();

  sortingFirst(source: string): boolean {
    return this.#inWork.has(source);
  }

  #runnable(only: string | undefined): boolean {
    const block = this.#deps.block();
    if (block && this.#sorter(block)?.reads === false) return false;
    return Boolean(block && (only === undefined || block.sources.some((s) => s.id === only)));
  }

  async #run(why: RunReason, only?: string, missing = false): Promise<{ started: boolean }> {
    // Read again at its turn: a reload while it waited takes.
    const block = this.#deps.block();
    if (!block) return { started: false };
    // One named source, for a re-read after a fix; every source otherwise.
    const day = dayIn(block.timezone, this.#now());
    const sources = why === "kept" ? this.#toSort(block, day) : only === undefined ? block.sources : block.sources.filter((s) => s.id === only);
    if (sources.length === 0) return { started: false };
    this.#status = {
      running: true,
      queued: false,
      why,
      startedAt: this.#now().toISOString(),
      current: null,
      sources: sources.map((s) => ({ id: s.id, state: "pending" })),
    };
    let stopped = false;
    try {
      this.#deps.files.prune(day, block.retention_days, block.archive_days);
      // Card FI1: a node that took the job with less than the last holder had reads what was published, once, before its first read.
      await this.#deps.restorer?.ensure();
      let apiKey: string | null = null;
      let keyProblem: string | null = null;
      const sorter = this.#sorter(block);
      const sorting = new Set<Promise<void>>();
      this.#spent = null;
      this.#refused = null;
      this.#unsorted = 0;
      if (block.api_key === undefined) keyProblem = "no key for the model is named in the settings";
      else {
        try {
          apiKey = await this.#deps.secrets.resolve(block.api_key);
        } catch (error) {
          keyProblem = `the model's key is not available (${(error as Error).name})`;
        }
      }
      // Card V5: the job can be lost under a run. A run by hand on a node that did not hold it when it began goes on as before.
      const lost = (): boolean => this.#deps.jobBlocked?.() != null;
      const watched = (why !== "refresh" && why !== "pair") || !lost();
      const whole = only === undefined;
      const ranToday = (source: FrontPageSource) => {
        // Card FP1b: a source whose first attempt never left this machine and whose second try is due has not been read.
        if (this.#retryDue(source.id, day)) return null;
        const run = this.#deps.registry.store.latestFrontPageRun(source.id, day);
        // Card V5b: the source the daemon stopped on was not read.
        return run?.reason === DAEMON_STOPPED || neverCame(run) ? null : run;
      };
      // The catch-up after a stopped run reads only the sources the day has no run of; with none left it only publishes.
      const resume = why === "catch-up" && this.#unfinished[day] === "open";
      // Card NU8: and a Refresh, or a new yes, after a reading nobody could sort to its end goes on with what that one left; from the front only once nothing is left.
      // Card PA1: with a key too, after the key or its account could not be used.
      const left = whole && why === "refresh" ? this.#deps.files.readLeft(day) : {};
      // One that another computer reads is not waited for: it would keep every Refresh of the day from beginning at the front.
      // One read today and not sorted is not opened again by the day's other runs either, but sorted from what was kept.
      const keptToday = whole && sorter ? this.#deps.files.readLeft(day) : left;
      // Unsorted, what is kept waits for nobody: only one not tried yet today is left, and with none a Refresh reads all of them again. One that was tried and failed isn't: it would keep every Refresh from the others.
      const isLeft = (s: FrontPageSource): boolean =>
        sorter?.plain ? why === "refresh" && whole && !this.#blocked(s) && (left[s.id] === "read" || ranToday(s) === null) : left[s.id] !== undefined && (!this.#blocked(s) || this.#kept(left, s, day));
      const goesOn = Boolean(sorter && whole && missing) || sources.some(isLeft);
      // Those left come first, then those that failed; a day's sorted ones are not paid for again.
      const inTurn = goesOn ? sources.toSorted((a, b) => Number(left[b.id] !== undefined) - Number(left[a.id] !== undefined)) : sources;
      // Written before the first source is read, so a daemon that stops in the middle finds it.
      if (whole && this.#unfinished[day] === undefined && !sources.every(ranToday)) this.#mark(day, "open");
      // Card LN1: the asks for the sources another node can read are written first, so that node reads while this one reads its own. Nothing waits for it.
      this.#retryRefused(day, sources, why === "refresh");
      // Unsorted was asked for: another computer, which would have its own program sort the page, is not asked.
      const asked = sorter?.plain || why === "kept" ? new Set<string>() : await this.#pairAsks(block, sources, day, ranToday);
      // Card FP1: passed over, and waiting: no run row (it would count as attempted), only this mark, so a later tick takes it.
      const passOver = (id: string): void => {
        this.#set(id, "skipped");
        this.#waiting = { day, ids: new Set([...(this.#waiting?.day === day ? this.#waiting.ids : []), id]) };
      };
      for (const source of inTurn) {
        // Card NU8: the next page is opened while the last ones are sorted, two at most.
        while (sorter && sorting.size > 0 && sorting.size >= sorter.atOnce) await Promise.race(sorting);
        const made = resume || (goesOn && left[source.id] === undefined) ? ranToday(source) : null;
        if (made && (resume || made.state === "ok")) {
          this.#set(source.id, made.state as SourceState);
          continue;
        }
        if (watched && lost()) {
          stopped = true;
          break;
        }
        // Card J1a: a source on an identity another node holds is passed over, quietly: no run row, no event, never a failed run.
        let standby: string | null = null;
        if (this.#blocked(source) && !this.#kept(keptToday, source, day)) {
          // Card LN1: the node that holds it may be reading it for this one: the answer taken if it is in; else the source is passed over and taken later.
          if (asked.has(source.id)) {
            const got = await this.#pairLook(block, source, day, false);
            if (got === "imported") {
              this.#set(source.id, "ok");
              this.#deps.files.setLeft(day, source.id, null);
              continue;
            }
            if (got === "wait" || got === "walled") {
              passOver(source.id);
              continue;
            }
          }
          // Card RS1: unless the node that holds it may be visited as a standby: its listing, once a day.
          const visit = await this.#standbyVisit(source, day);
          if (visit === null) {
            passOver(source.id);
            continue;
          }
          standby = visit === "own" ? null : visit.holder;
        } else if (why !== "kept" && this.#deps.pair?.enabled() && (this.#pair.get(this.#pairKey(day, source.id)) === "wait" || (this.#waiting?.day === day && this.#waiting.ids.has(source.id)))) {
          // Card LN1d: a source that was asked of another node is read here only where the withdrawal was won (or no ask stands); an answer that is there is taken.
          const got = await this.#pairLook(block, source, day, true);
          if (got === "imported") {
            this.#set(source.id, "ok");
            this.#deps.files.setLeft(day, source.id, null);
            continue;
          }
          if (got === "wait") {
            passOver(source.id);
            continue;
          }
        }
        this.#status.current = source.id;
        this.#set(source.id, "running");
        // Card FP1b: the second try is taken here, whichever run reads the source (a manual one too); a model call that never got out is made again from the saved capture, not by a second visit.
        // Pressed for from the front, it is opened again also where it is kept; not by a standby, whose one visit of the day is made.
        const again = why === "refresh" && !goesOn && (standby !== null || !this.#blocked(source));
        const retry = this.#retryDue(source.id, day) ? this.#retries.get(source.id)!.kind : keptToday[source.id] === "sort" && !again ? "sort" : null;
        this.#retries.delete(source.id);
        if (!sorter) {
          this.#deps.files.setLeft(day, source.id, null);
          this.#set(source.id, await this.#marked(source.id, day, () => this.#runOne(block, source, day, apiKey, keyProblem, standby, retry)));
          continue;
        }
        // Asked at each source: the yes can be given or taken back while the run is going.
        const unsorted = sorter.stopped ?? this.#spent;
        if (unsorted !== null) {
          this.#set(source.id, sorter.reads ? await this.#readOnly(block, source, day, sorter.plain ? CHOSEN : unsorted, standby, retry, again && sorter.plain) : this.#leftOut(block, source, day, unsorted));
          continue;
        }
        // Taken off the list as its turn comes; where nobody can sort it after all it goes back on.
        this.#deps.files.setLeft(day, source.id, null);
        await new Promise<void>((read) => {
          const whole: Promise<void> = this.#marked(source.id, day, () => this.#runOne(block, source, day, null, null, standby, retry, read))
            .catch((): CaptureState => "failed")
            .then((state) => {
              this.#set(source.id, state);
              sorting.delete(whole);
              read();
            });
          sorting.add(whole);
        });
      }
      await Promise.all(sorting);
      // Card V5: lost during the last source: the run is read but not published, which is as unfinished as one that stopped earlier.
      if (watched && lost()) stopped = true;
      if (stopped) {
        for (const entry of this.#status.sources) if (entry.state === "pending") entry.state = "skipped";
        // As a blocked tick: the first tick that finds the job here again catches the day up. No run row, no event.
        this.#wasBlocked = true;
      } else if (whole) {
        this.#mark(day, null);
        this.#lateRunEnded = true;
      }
      // After every read, a single source's Refresh included.
      this.#lateLook(day);
      if (this.#unsorted > 0) {
        const sources = `${this.#unsorted} ${sorter ? "" : "more "}${this.#unsorted === 1 ? "source was" : "sources were"}`;
        const why = !sorter ? "the model's key or its account can't be used" : sorter.plain ? "the headlines are shown unsorted, as asked" : `nobody can sort now (${this.#spent ?? "the yes was taken back"})`;
        const then = !sorter ? "a Refresh goes on from what was read" : "a later run sorts from what was read";
        this.#deps.registry.record({ level: sorter?.plain ? "info" : "warn", type: "front_page.not_sorted", msg: `${this.#deps.page ?? "front"}: ${why}, so ${sources} read and not sorted, with no further call; ${then}` });
      }
    } finally {
      this.#status = { ...this.#status, running: false, current: null };
      try {
        // Whole: every source read, not one named source's re-read (the one page's rule, 24 November 2026).
        // Card V5: a stopped run publishes nothing.
        if (!stopped) this.#deps.afterRun?.(day, only === undefined);
        // Card LN1e: a source read here for another node while the job was held there is published by nobody (the mirror is the job holder's); where the other machine did not take
        // the answer (it gave the read up at its time, the answer was `failed`), this machine's own good output is the day's the moment the job comes here: `#publishOwnLate`.
        if (why === "pair" && this.#deps.jobBlocked?.() != null) this.#ownLate.add(day);
      } catch {
        /* the mirror's problem, said by the mirror; never the run's */
      }
      // Card PA1: the list of failing things hears of it now, and as soon as a run sorts again; not at the next hour's look.
      const { failing } = this.#deps.registry;
      if (failing && (this.#refused !== null || failing.names("page-model", FRONT_AI))) {
        try {
          failing.look();
        } catch {
          /* looked at again within the hour */
        }
      }
    }
    if (this.#onceMore) {
      this.#onceMore = false;
      void this.runAll("refresh", undefined, true);
    }
    return { started: true };
  }

  /** What this runner knows of an ask, by day and source: `wait` (it stands, the source is not read here), `free` (this node may read it), `walled`, `imported`. */
  readonly #pair = new Map<string, PairLook>();
  readonly #pairSaid = new Set<string>();
  /** When this runner first saw a node's claim on a source, by its own clock: the claim is given up for dead `CLAIM_LIMIT_MS` after, by elapsed time, never by comparing clocks. */
  readonly #claimSeen = new Map<string, number>();

  /**
   * Card LN1d, for the page: what to say of a source this node has no read of, where an ask for it stands or was used today, in plain words; null where
   * there is none. One ask a source and day, a Refresh included: a second press asks nothing more.
   */
  pairNote(source: string, day: string): string | null {
    const look = this.#pair.get(this.#pairKey(day, source));
    if (this.#askRefused.has(this.#pairKey(day, source))) return null;
    if (this.#askLost.has(this.#pairKey(day, source))) return "its ask could not be known in two hours, so it was not read today";
    if (look === "wait") return "the other machine is reading it for this page";
    if (look === "free" || look === "walled") return "the other machine reads it; it was asked today and is next read tomorrow";
    return null;
  }
  readonly #pairWarned = new Map<string, number>();
  /** Card LN1d (third round): when this runner first tried to write the ask of a source whose create was not confirmed; the ask is then looked for at each tick, and given up as unknowable after two hours. */
  readonly #askTried = new Map<string, number>();
  /** The asks given up as unknowable: the source is missing that day, and its run row says why. */
  readonly #askLost = new Set<string>();
  /** Card LN1d (fourth round): the asks the rules refused: no ask, nothing more is asked for the source that day, and it goes as it goes without the pair. */
  readonly #askRefused = new Set<string>();
  /** Card LN1e: when each refusal was met, by this node's clock: the refusal is no ask for an hour, and then (or at the owner's Refresh) the source is asked of once more. */
  readonly #refusedAt = new Map<string, number>();
  /** Card LN1e: the days on which this node read a source for another node and could not publish it (the job was held there). */
  readonly #ownLate = new Set<string>();
  /** The day whose failure of the look for the standing asks was said (`#pairRecover`): once a day. */
  #recoverSaid: string | null = null;
  /** The day the refusal was said: once a day, with every source it was about at that moment. */
  #refusedSaid: string | null = null;
  /** The day whose asks, standing from before a start, were looked for once; and the sources whose look is done. */
  #pairRecovered: string | null = null;
  readonly #pairLooked = new Set<string>();

  #pairKey(day: string, source: string): string {
    return `${this.#deps.page ?? "front"}|${day}|${source}`;
  }

  /** An event of the pair, said once for the ask (a finished ask is looked at no more, and said no more). */
  #pairSay(key: string, event: { level: "info" | "warn"; profile: string; type: string; msg: string }): void {
    if (this.#pairSaid.has(key)) return;
    this.#pairSaid.add(key);
    this.#deps.registry.record(event);
  }

  /**
   * Card LN1: the asks of a run. A source passed over for its identity gets an ask where another living node holds the identity (`standbyRead` is not
   * null: it names the holder), the source has no run today (as the run's own rule counts one) and is not a PDF. A failure of the bridge is no ask, never
   * a failed run. Returns the ids with an ask that is not finished.
   */
  async #pairAsks(block: FrontPageConfig, sources: readonly FrontPageSource[], day: string, ranToday: (source: FrontPageSource) => unknown): Promise<Set<string>> {
    const asked = new Set<string>();
    const pair = this.#deps.pair;
    if (!pair?.enabled()) return asked;
    const page = this.#deps.page ?? "front";
    const wanted = sources.filter((source) => {
      if (source.read === "latest-pdf" || !this.#blocked(source) || this.#deps.standbyRead?.(source.profile) == null) return false;
      if (ranToday(source) != null) return false;
      const known = this.#pair.get(this.#pairKey(day, source.id));
      return (known === undefined || known === "wait") && !this.#askRefused.has(this.#pairKey(day, source.id));
    });
    if (wanted.length === 0) return asked;
    // Card LN1d (third round): all the asks at once, and the run waits for all of them together at most PAIR_ASKS_WITHIN_MS (one by one, a hanging store cost 8 s a source).
    const tried = new Set<string>();
    const got = new Map<string, AskState | Error>();
    const all = Promise.all(
      wanted.map(async (source) => {
        try {
          got.set(source.id, await pair.ensure(page, day, source, block, () => void tried.add(source.id)));
        } catch (error) {
          got.set(source.id, error as Error);
        }
      }),
    );
    let cancel = (): void => undefined;
    const within = this.#deps.sleep
      ? this.#deps.sleep(PAIR_ASKS_WITHIN_MS)
      : new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, PAIR_ASKS_WITHIN_MS);
          timer.unref?.();
          cancel = () => clearTimeout(timer);
        });
    await Promise.race([all, within]);
    cancel();
    const refused: FrontPageSource[] = [];
    let refusal = "";
    for (const source of wanted) {
      const key = this.#pairKey(day, source.id);
      const result = got.get(source.id);
      // Once a create was tried, the ask may be there whatever the answers said: wait, and look for it at the ticks. Before that, no ask was made: the source goes its own course.
      const unsure = (why: string): void => {
        if (!this.#askTried.has(key)) this.#askTried.set(key, this.#now().getTime());
        this.#pair.set(key, "wait");
        asked.add(source.id);
        this.#pairWarn(key, source, `the ask was tried and could not be confirmed (${why}); looked for again at the ticks`);
      };
      if (result === undefined) {
        if (tried.has(source.id)) unsure(`no answer in ${PAIR_ASKS_WITHIN_MS / 1000} seconds`);
        else this.#pairWarn(key, source, `the ask could not be made (no answer in ${PAIR_ASKS_WITHIN_MS / 1000} seconds)`);
      } else if (result instanceof AskRefused) {
        this.#askTried.delete(key);
        this.#refuse(key);
        refused.push(source);
        refusal = result.message;
      } else if (result instanceof Error) {
        if (result instanceof AskUncertain || tried.has(source.id)) unsure(result.message);
        else this.#pairWarn(key, source, `the ask could not be made: ${result.message}`);
      } else if (result.kind === "none") {
        if (tried.has(source.id)) unsure("it was not there after the write");
      } else {
        this.#askTried.delete(key);
        asked.add(source.id);
      }
    }
    if (refused.length > 0) this.#sayRefused(day, refused, refusal);
    return asked;
  }

  /** Card LN1e: a refusal met now. */
  #refuse(key: string): void {
    this.#askRefused.add(key);
    this.#refusedAt.set(key, this.#now().getTime());
  }

  /**
   * Card LN1e: the sources of this run whose ask the rules refused an hour or more ago, or whose run is the owner's Refresh, are asked once more: the refusal was no verdict on the
   * day. One that is refused again is no ask for another hour and is not said again (one warning a day); one that goes through stands from then, and the source comes in at a later
   * tick as usual. A source read another way meanwhile is not asked for (`#pairAsks` leaves out the sources with a run today).
   */
  #retryRefused(day: string, sources: readonly FrontPageSource[], refresh: boolean): void {
    const at = this.#now().getTime();
    for (const source of sources) {
      const key = this.#pairKey(day, source.id);
      const since = this.#refusedAt.get(key);
      if (since === undefined || !(refresh || at - since >= ASK_REFUSED_RETRY_MS)) continue;
      this.#askRefused.delete(key);
      this.#refusedAt.delete(key);
    }
  }

  /** Card LN1d (fourth round): the rules' refusal, one warning a day and page, not one a source. */
  #sayRefused(day: string, sources: readonly FrontPageSource[], refusal: string): void {
    if (this.#refusedSaid === day) return;
    this.#refusedSaid = day;
    this.#deps.registry.record({ level: "warn", type: "front_page.pair_failed", msg: `the rules refuse the ask (${refusal}), so no source is asked of the other machine; read as without it today: ${sources.map((s) => s.id).join(", ")}` });
  }

  /** A warning of the pair about one source's ask, at most every PAIR_WARN_EVERY_MS. */
  #pairWarn(key: string, source: FrontPageSource, what: string): void {
    const at = this.#now().getTime();
    if (at - (this.#pairWarned.get(key) ?? 0) < PAIR_WARN_EVERY_MS) return;
    this.#pairWarned.set(key, at);
    this.#deps.registry.record({ level: "warn", profile: source.profile, type: "front_page.pair_failed", msg: `${source.id}: ${what}` });
  }

  /**
   * Card LN1d (third round): the ask was tried and, two hours on, still cannot be known: nothing is read on a guess (the other machine may be reading it). The
   * source is missing that day, and its run row says why.
   */
  #askUnknown(source: FrontPageSource, day: string, key: string): PairLook {
    const { registry } = this.#deps;
    const at = this.#now().toISOString();
    const reason = "the ask for it was tried and could not be known in two hours; not read on a guess";
    const id = registry.store.startFrontPageRun(source.id, day, at, null, reason);
    registry.store.finishFrontPageRun(id, { state: "failed", reason, woke: false, finished_at: at, model: null });
    this.#pairSay(key, { level: "warn", profile: source.profile, type: "front_page.pair_over", msg: `${source.id}: ${reason}` });
    this.#askTried.delete(key);
    this.#askLost.add(key);
    this.#pair.set(key, "walled");
    return "walled";
  }

  /**
   * Card LN1d, for card QF1: the answering node read the source and the read ended in a wall, a sign-in or a failure. The asker leaves the source (a
   * wall stops that site) and writes the end as a run row of its own, from the fixed word and the node's name, never the node's text: the job's holder
   * is the node that names a page's sources when they fail, and without a row of its own a source that fails through the pair every day was named
   * by nobody.
   */
  #pairEnded(source: FrontPageSource, day: string, node: string, word: FailWhy): void {
    const { registry } = this.#deps;
    const at = this.#now().toISOString();
    const reason =
      word === "wall" ? `a challenge page stopped the read on ${node}` : word === "sign_in" ? `signed out on ${node}` : word === "too_large" ? `the page made on ${node} was too large to send` : `the read on ${node} failed`;
    const id = registry.store.startFrontPageRun(source.id, day, at, null, reason);
    registry.store.finishFrontPageRun(id, { state: word === "failed" || word === "too_large" ? "failed" : "walled", reason, woke: false, finished_at: at, model: null });
  }

  /**
   * Card LN1d: where the ask for a source stands, and what that lets this node do. `imported`: the answer was in and is the day's output. `wait`: the ask
   * stands or a node is reading; the source is not read here. `free`: no node will read it (the asker's withdrawal was won, or the ask ended without an
   * output): this node's own course as it was. `walled`: the answering node met a wall or a sign-in; the source is left. A failed look is no answer: `wait`,
   * looked at again. An ask that has ended is looked at no more. `own`: the identity is usable here, so an ask with no node on it is withdrawn at once.
   */
  async #pairLook(block: FrontPageConfig, source: FrontPageSource, day: string, own: boolean, tick = false): Promise<PairLook> {
    const pair = this.#deps.pair;
    const key = this.#pairKey(day, source.id);
    const known = this.#pair.get(key);
    if (known !== undefined && known !== "wait") return known;
    if (!pair || this.#askRefused.has(key)) return "free";
    // A node that no longer holds the page's job imports nothing, withdraws nothing and reads nothing for it (the job's state goes over as usual); and a
    // day that is over is not read for.
    if (this.#deps.jobBlocked?.() != null) return "wait";
    if (day !== dayIn(block.timezone, this.#now())) return "walled";
    // Card LN1d (fourth round): a doubt whether the ask was made is settled at the ticks; a run does not wait for it, source by source.
    const doubt = this.#askTried.get(key);
    if (doubt !== undefined && !tick) return "wait";
    const page = this.#deps.page ?? "front";
    const settle = (look: PairLook): PairLook => {
      this.#pair.set(key, look);
      return look;
    };
    try {
      // In doubt, the same create again, while its two hours last: it is there, or it stands from now.
      let state = doubt !== undefined && this.#now().getTime() - doubt < ASK_STAND_MS ? await pair.ensure(page, day, source, block) : await pair.state(page, day, source.id);
      if ((state.kind === "open" && !state.queued && own) || state.kind === "stood") {
        if (state.kind === "stood" && !state.ours) {
          // Another node's ask whose time is up: the rules let no claim in now, so nothing is read for it.
          this.#pairSay(key, { level: "info", profile: source.profile, type: "front_page.pair_over", msg: `${source.id}: the ask stood its time with no answer; read here` });
          return settle("free");
        }
        if ((await pair.release(page, day, source.id)) === "won") {
          this.#pairSay(key, {
            level: "info",
            profile: source.profile,
            type: "front_page.pair_over",
            msg: state.kind === "stood" ? `${source.id}: no node took the ask in its time; given up, read here` : `${source.id}: the identity came here; the ask given up, read here`,
          });
          return settle("free");
        }
        state = await pair.state(page, day, source.id);
      }
      if (state.kind !== "none") this.#askTried.delete(key);
      switch (state.kind) {
        case "none": {
          // Card LN1d (third round): an ask whose create was tried is not "no ask": it is looked for at each tick, and after two hours unknown, the source is missing.
          const tried = this.#askTried.get(key);
          if (tried !== undefined) {
            if (this.#now().getTime() - tried < ASK_STAND_MS) {
              this.#pair.set(key, "wait");
              return "wait";
            }
            return this.#askUnknown(source, day, key);
          }
          return known === "wait" ? settle("free") : "free";
        }
        case "done":
          if (this.#importAnswer(block, source, day, state.answer)) return settle("imported");
          return settle("free");
        case "open": {
          this.#pair.set(key, "wait");
          if (!state.queued) return "wait";
          // A claim: waited for 30 minutes of this node's own time from the first sight of it, then taken for the claimant's death.
          const first = this.#claimSeen.get(key) ?? this.#now().getTime();
          this.#claimSeen.set(key, first);
          if (this.#now().getTime() - first < CLAIM_LIMIT_MS) return "wait";
          this.#pairSay(key, { level: "info", profile: source.profile, type: "front_page.pair_over", msg: `${source.id}: ${state.node ?? "the other node"} took it and did not finish in ${CLAIM_LIMIT_MS / 60_000} minutes; read here` });
          return settle("free");
        }
        case "stood":
          this.#pair.set(key, "wait");
          return "wait";
        case "over":
          this.#pairSay(key, { level: "info", profile: source.profile, type: "front_page.pair_over", msg: `${source.id}: ${state.why}` });
          if (state.ended) {
            this.#pairEnded(source, day, state.ended.node, state.ended.word);
            return settle("walled");
          }
          return settle("free");
      }
    } catch (error) {
      const at = this.#now().getTime();
      if (error instanceof AskRefused) {
        this.#askTried.delete(key);
        this.#refuse(key);
        this.#sayRefused(day, [source], error.message);
        return settle("free");
      }
      // An ask that was tried and cannot be looked at for two hours either: unknown, and not read on a guess.
      const tried = this.#askTried.get(key);
      if (tried !== undefined && at - tried >= ASK_STAND_MS) return this.#askUnknown(source, day, key);
      if (at - (this.#pairWarned.get(key) ?? 0) >= PAIR_WARN_EVERY_MS) {
        this.#pairWarned.set(key, at);
        this.#deps.registry.record({ level: "warn", profile: source.profile, type: "front_page.pair_failed", msg: `${source.id}: the ask could not be looked at, again at the next tick: ${(error as Error).message}` });
      }
      this.#pair.set(key, "wait");
      return "wait";
    }
  }

  /**
   * Card LN1: an answer taken in as the day's output of the source, as the restorer takes a published copy in: the output (the node that made it and
   * its model named in `model`), the index rows from the output's own links, a run row `ok` that says where it was made. The redact list is applied
   * again here. False where the answer is not an output of this source (nothing is written).
   */
  #importAnswer(block: FrontPageConfig, source: FrontPageSource, day: string, answer: Answer): boolean {
    const { registry, files } = this.#deps;
    const output = outputFromAnswer(answer.output, source.id, block.redact, answer.node);
    if (!output) {
      registry.record({ level: "warn", profile: source.profile, type: "front_page.pair_failed", msg: `${source.id}: ${answer.node} sent an output that is not this source's; read another way` });
      return false;
    }
    const at = this.#now().toISOString();
    const capturedAt = answer.capturedAt ?? output.generatedAt;
    files.writeOutput(day, output);
    registry.store.indexFrontPageCapture(day, source.id, output.links ?? [], capturedAt);
    const id = registry.store.startFrontPageRun(source.id, day, at, output.model, `made on ${answer.node} at ${capturedAt}`);
    registry.store.finishFrontPageRun(id, { state: "ok", reason: `made on ${answer.node} at ${capturedAt}`, woke: false, finished_at: at, model: output.model });
    registry.record({ level: "info", profile: source.profile, type: "front_page.pair_taken", msg: `${source.id}: made on ${answer.node} at ${capturedAt}, ${output.articles.length} stories; read there, not here` });
    return true;
  }

  /**
   * Card LN1d (third round): a restart forgets which sources were asked of another node. At the first ticks after a start, once a day, the asks that stand for
   * today are looked for, for each source with no read of its own that another living node holds the identity of; none is written. A source with an ask is waited for as
   * if this run had made it, and its answer taken by `#pairLate`. Where the look could not be made (the bridge not paired yet), it is made at the next tick.
   */
  async #pairRecover(block: FrontPageConfig, day: string): Promise<void> {
    const pair = this.#deps.pair;
    if (this.#pairRecovered === day || !pair?.enabled() || this.#status.running || this.#status.queued) return;
    const page = this.#deps.page ?? "front";
    let unknown = false;
    for (const source of block.sources) {
      if (source.read === "latest-pdf" || !this.#blocked(source)) continue;
      const key = this.#pairKey(day, source.id);
      if (this.#attemptOfAny(source.id, day) || this.#pair.has(key) || this.#pairLooked.has(key) || this.#askRefused.has(key)) continue;
      // Card LN1d (fourth round): who holds the identity isn't known yet (its document not read since the start): the day isn't looked at until it is.
      if (this.#deps.standbyRead?.(source.profile) == null) {
        unknown = true;
        continue;
      }
      let stands: boolean;
      try {
        stands = (await pair.state(page, day, source.id)).kind !== "none";
      } catch (error) {
        // The rules let nothing of the pair be read: no ask of this node's can stand, and the look isn't made again each minute.
        if (!refusedByRules(error)) throw error;
        this.#sayRecoverFailed(day, "the rules refused the look (403)");
        stands = false;
      }
      if (stands) {
        // Waited for from here on, whatever the next source's look comes to.
        this.#pair.set(key, "wait");
        this.#waiting = { day, ids: new Set([...(this.#waiting?.day === day ? this.#waiting.ids : []), source.id]) };
      }
      this.#pairLooked.add(key);
    }
    if (!unknown) this.#pairRecovered = day;
  }

  /**
   * Card LN1e: the look for the asks that stand from before a start failed (or the rules refused it): said once a day, with the kind of failure and no text from the answer. The look
   * is made again at the next tick, as it was.
   */
  #sayRecoverFailed(day: string, kind: string): void {
    if (this.#recoverSaid === day) return;
    this.#recoverSaid = day;
    this.#deps.registry.record({ level: "warn", type: "front_page.pair_failed", msg: `the asks standing from before the start could not be looked for (${kind}); looked for again at the ticks` });
  }

  /** A run row of the source today that counts as an attempt (the run's own rule, as `ranToday` has it). */
  #attemptOfAny(id: string, day: string): boolean {
    return this.attemptOf(id, day) !== null;
  }

  /**
   * Card LN1d: the sources passed over for an ask that stands: looked at by each tick, never waited for. An answer that is in is taken as the day's output
   * (even where the identity has come over meanwhile) and the day is published again; where the ask has ended or been withdrawn the source goes on as
   * `#resumeWaiting` has it. Not while the day is not whole here (HB3), nor while a run is going.
   */
  async #pairLate(block: FrontPageConfig, day: string): Promise<boolean> {
    const pair = this.#deps.pair;
    // A day that is over: asks of it that never finished are left, and said once.
    for (const [key, look] of [...this.#pair]) {
      const [page, was, source] = key.split("|");
      if (look !== "wait" || was === day || page !== (this.#deps.page ?? "front")) continue;
      this.#pair.delete(key);
      this.#claimSeen.delete(key);
      this.#askTried.delete(key);
      this.#deps.registry.record({ level: "info", type: "front_page.pair_over", msg: `${source}: the day ${was} ended with the other machine's read of it not in; left, nothing read for a day gone` });
    }
    if (!pair?.enabled() || this.#waiting === null || this.#waiting.day !== day || this.#status.running || this.#status.queued) return false;
    if (this.#dayNotWhole(block, day) !== null) return false;
    let took = false;
    for (const source of block.sources) {
      if (!this.#waiting.ids.has(source.id) || !this.#notRead(source.id, day)) continue;
      const known = this.#pair.get(this.#pairKey(day, source.id));
      if (known !== undefined && known !== "wait") continue;
      const own = !this.#blocked(source);
      if ((await this.#pairLook(block, source, day, own, true)) === "imported") {
        this.#waiting.ids.delete(source.id);
        took = true;
      }
    }
    // Card HB4 with LN1d: an answer taken at a tick goes through no run, so the row of the sources the other machine owes (`page:late:`) is looked at here.
    if (took) {
      this.#lateLook(day);
      this.#deps.afterRun?.(day, this.#waiting.ids.size === 0);
    }
    return took;
  }

  /**
   * Card LN1: one source read here for a node that asked, by the page's own run of that source (its pacing, counts and walls, its own model call). The run
   * goes through the queue, after any page running now. `claim` is called inside the queue's slot, right before the read: nothing is read where it says no
   * (`claimed: false`). The run row is this node's, as any read of the source is.
   */
  async readFor(source: string, claim?: () => Promise<boolean>, already?: () => boolean, open?: () => boolean): Promise<{ started: boolean; claimed: boolean }> {
    const block = this.#deps.block();
    // The answer to another computer is a sorted page: with nobody to sort it here, no site is opened for it.
    if (!this.#runnable(source) || (block && this.#sorter(block)?.agreed() === false)) return { started: false, claimed: true };
    const go = async (): Promise<{ started: boolean; claimed: boolean }> => {
      if (claim && !(await claim())) return { started: false, claimed: false };
      // Card LN1d (third round): asked again inside the slot, once the run of this source that stood before it has ended: a source read today is not read a second time.
      if (already?.()) return { started: true, claimed: true };
      // Card LN1e: the claim's time is over (the machine slept between the claim and here): nothing is opened, and no run row says it was tried.
      if (open && !open()) return { started: false, claimed: true };
      return { ...(await this.#run("pair", source)), claimed: true };
    };
    const queue = this.#deps.queue;
    return queue ? queue.run(go) : go();
  }

  /**
   * Card RS1 (contract multi-node §14.1): a source whose identity another living node holds may be read here as a standby's visit: its listing only, a
   * page job's read only, once a day, not for a source that needs the sign-in, not while a pause of the identity is open or the holder's counts cannot
   * be read, and not within the identity's gap of the holder's last use (waited out when short). `own`: the identity came back while waiting, read as
   * any source. null: passed over (and waiting, as card FP1 says).
   */
  async #standbyVisit(source: FrontPageSource, day: string): Promise<{ holder: string } | "own" | null> {
    // Card NR1: a source that refuses this machine is not visited from it, as a standby either.
    if (source.signed_in_only === true || source.read === "latest-pdf" || source.refuses_here === true) return null;
    let decision = this.#deps.standbyRead?.(source.profile) ?? null;
    if (decision?.kind === "wait" && decision.until !== null) {
      const wait = decision.until - this.#now().getTime();
      if (wait > 0 && wait <= STANDBY_GAP_PATIENCE_MS) {
        await (this.#deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(wait + 50);
        // The identity can have come back while this waited: then it is read as any source is.
        if (!this.#blocked(source)) return "own";
        decision = this.#deps.standbyRead?.(source.profile) ?? null;
      }
    }
    if (decision?.kind !== "visit") return null;
    if (this.#deps.registry.store.frontPageStandbyReads(source.id, day) > 0) return null;
    return { holder: decision.holder };
  }

  #set(id: string, state: SourceState): void {
    const entry = this.#status.sources.find((s) => s.id === id);
    if (entry) entry.state = state;
  }

  /**
   * A source's turn with nobody to sort it (contract program-seats §35): it is read and kept, for the page to show its own headlines and for a later run to sort. One visit a day is
   * all it gets for that: what was read or sorted earlier today is not opened again, but at a press of Refresh by somebody who asked for the headlines unsorted (`again`).
   */
  async #readOnly(block: FrontPageConfig, source: FrontPageSource, day: string, why: string, standby: string | null, retry: "read" | "model" | "sort" | null, again: boolean): Promise<SourceState> {
    const { files } = this.#deps;
    const sorted = files.readOutput(day, source.id) !== null;
    const kept = files.readCapture(day, source.id);
    if (!again) {
      if (sorted && !kept?.unsorted) return why === CHOSEN ? "ok" : this.#leftOut(block, source, day, why);
      // Read today, and it had no story link: that row stands, and there is nothing to show or sort.
      if (kept?.links.length === 0) return "failed";
    }
    // Where the reading fails, what was kept before it is still there to be sorted; with nothing kept, a wall met now is this source's own end.
    files.setLeft(day, source.id, kept && kept.links.length > 0 && (!sorted || kept.unsorted) ? "sort" : null);
    const open = again || !kept;
    return this.#runOne(block, source, day, null, null, open ? standby : null, open ? (retry === "read" ? retry : null) : "sort", undefined, why);
  }

  /** Card NU8: a source this run doesn't open: the yes was taken back, or it was sorted earlier today and stands. Its row says why, and the page keeps the stories it has. */
  #leftOut(block: FrontPageConfig, source: FrontPageSource, day: string, why: string): SourceState {
    const { registry, files } = this.#deps;
    if (files.readLeft(day)[source.id] === undefined) files.setLeft(day, source.id, "read");
    if (registry.store.latestFrontPageRun(source.id, day)?.state === "ok" && files.readOutput(day, source.id)) return "ok";
    const id = registry.store.startFrontPageRun(source.id, day, this.#now().toISOString(), block.model, null);
    registry.store.finishFrontPageRun(id, { state: "failed", reason: why, woke: false, finished_at: this.#now().toISOString() });
    return "failed";
  }

  /** `read` with the source marked as being read and sorted; not one that showed its own headlines already, which goes on showing them. */
  async #marked(source: string, day: string, read: () => Promise<CaptureState>): Promise<CaptureState> {
    const before = this.#deps.files.readCapture(day, source);
    const output = this.#deps.files.readOutput(day, source);
    if (before === null || (output && sortedFrom(output, before) === before.capturedAt)) this.#inWork.add(source);
    try {
      return await read();
    } finally {
      this.#inWork.delete(source);
    }
  }

  async #runOne(
    block: FrontPageConfig,
    source: FrontPageSource,
    day: string,
    apiKey: string | null,
    keyProblem: string | null,
    standby: string | null = null,
    /** `sort`: this reading opened it and nobody could sort it (card NU8); its capture is taken, as for the model's second try. */
    retry: "read" | "model" | "sort" | null = null,
    /** Card NU8: told once the page is read, for a run whose sorting goes on beside the next one. */
    onRead?: () => void,
    /** Why nobody sorts it: it is read and kept, and nobody is asked. */
    unsorted: string | null = null,
  ): Promise<CaptureState> {
    const { registry, files } = this.#deps;
    // Card NR1: the last guard. Every way here has asked `#blocked` first; a source that refuses this machine is never opened, and no run row says it was tried.
    if (source.refuses_here === true) return "skipped";
    // Card RS1: the row says so from its start to its end, and one event, so a second try on the day is never made.
    // Card FP1b: and a row of the one second try says that it is one.
    const marks = [standby === null ? null : `read by ${this.#deps.node?.() ?? "this node"} as the standby`, retry === null || retry === "sort" ? null : "second try, the first never left this machine"].filter((m): m is string => m !== null);
    const mark = marks.length === 0 ? null : marks.join("; ");
    const tag = (reason: string | null): string | null => (mark === null ? reason : reason ? `${reason} (${mark})` : mark);
    const id = registry.store.startFrontPageRun(source.id, day, this.#now().toISOString(), block.model, mark);
    if (mark !== null) {
      registry.record({ level: "info", profile: source.profile, type: "front_page.standby_read", msg: `${source.id}: ${mark}; ${standby} holds ${source.profile}` });
    }
    const finish = (state: Exclude<CaptureState, "ok">, reason: string, woke: boolean, extra: object = {}, quiet = false): CaptureState => {
      registry.store.finishFrontPageRun(id, { state, reason: tag(reason), woke, finished_at: this.#now().toISOString(), ...extra });
      if (quiet) return state;
      registry.record({
        level: state === "skipped" ? "info" : "warn",
        profile: source.profile,
        type: "front_page.failed",
        msg: `${source.id}: ${state}: ${reason}`,
      });
      return state;
    };

    // Card FP1b: the model's second try reads the day's saved capture: the site is not visited again.
    const before = files.readCapture(day, source.id);
    const saved = retry === "model" || retry === "sort" ? before : null;
    const captured =
      saved !== null
        ? { state: "ok" as const, reason: null, capture: saved, woke: false }
        : await (this.#deps.capture ?? captureSource)({ registry, files }, block, source, day, standby === null ? {} : { standby: true });
    if (captured.state !== "ok" || !captured.capture) {
      // A page that came without one story link was written over the day's earlier reading, which is the one worth keeping.
      if (captured.capture && before && before.links.length > 0) files.writeCapture(day, before);
      const state = finish(captured.state === "ok" ? "failed" : captured.state, captured.reason ?? "no capture", captured.woke);
      // Card FP1b: a read that failed with no request having left this machine is tried once more, later the same day. A wall, a pace, an answer, a reset or a timeout is not.
      if (captured.state === "failed" && reachOf(captured.reason ?? "") === "never_reached") this.#planRetry(source, day, "read");
      return state;
    }
    const capture = captured.capture;
    // M31: the archive's index of what this read saw, whatever the model makes of it.
    registry.store.indexFrontPageCapture(day, source.id, capture.links, capture.capturedAt);
    const measured = { input_bytes: capture.bytes };
    const sorter = this.#sorter(block);
    onRead?.();
    if (unsorted !== null) {
      this.#unsorted += 1;
      const sorted = saved === null ? files.readOutput(day, source.id) : null;
      if (sorted) files.writeCapture(day, { ...capture, unsorted: before ? sortedFrom(sorted, before) : sorted.generatedAt });
      files.setLeft(day, source.id, "sort");
      return finish(unsorted === CHOSEN ? "skipped" : "failed", `${NOT_SORTED}${unsorted}`, captured.woke, measured, true);
    }
    // Card PA1: no key here, or refused for its key or account a moment ago: the page is read and kept, and nobody is asked for it.
    if (!sorter && this.#refused !== null) {
      this.#unsorted += 1;
      files.setLeft(day, source.id, "sort");
      return finish("failed", this.#refused, captured.woke, measured, true);
    }
    if (!apiKey && !sorter) {
      const problem = keyProblem ?? "the model's key is not available";
      if (this.#deps.keyOptional?.()) return finish("skipped", `${problem}; read and indexed here, nothing was sent to a model`, captured.woke, measured);
      this.#refused = problem;
      files.setLeft(day, source.id, "sort");
      return finish("failed", problem, captured.woke, measured);
    }

    try {
      const edited = await (this.#deps.organise ?? organise)({
        ...(sorter ? { caller: (input) => sorter.call(input) } : apiKey !== null ? { apiKey } : {}),
        model: block.model,
        thinkingBudget: block.thinking_budget,
        label: source.label,
        capture,
        yesterday: this.#yesterday(source.id, day),
        backgroundBytes: block.background_bytes,
        ...(source.google_surface === "youtube" ? { framing: YOUTUBE_FRAMING } : {}),
        ...(source.language ? { language: source.language } : {}),
        now: () => this.#now(),
      });
      // The output carries its own links, so the archive outlives the capture (M31).
      files.writeOutput(day, { ...edited.output, links: linksFor(edited.output, capture) });
      registry.store.finishFrontPageRun(id, {
        state: "ok",
        reason: tag(edited.dropped > 0 ? `${edited.dropped} entries the page did not have were dropped` : null),
        woke: captured.woke,
        finished_at: this.#now().toISOString(),
        input_bytes: capture.bytes,
        background_bytes: edited.backgroundBytes,
        prompt_tokens: edited.usage.promptTokens,
        output_tokens: edited.usage.outputTokens,
        thinking_tokens: edited.usage.thinkingTokens,
        latency_ms: edited.latencyMs,
        model: sorter ? edited.output.model : block.model,
        shape_bent: edited.shapeBent,
        narrative_coverage: edited.narrativeCoverage,
      });
      registry.record({
        level: "info",
        profile: source.profile,
        type: "front_page.read",
        msg:
          `${source.id}: ${edited.output.articles.length} stories from ${capture.links.length} links; ` +
          `${edited.usage.promptTokens ?? "?"} in, ${edited.usage.outputTokens ?? "?"} out, ` +
          `${edited.usage.thinkingTokens ?? "?"} thinking tokens; ${edited.latencyMs} ms; ` +
          `narrative wove ${Math.round(edited.narrativeCoverage * 100)}%`,
      });
      return "ok";
    } catch (error) {
      if (error instanceof NobodySorts) {
        this.#spent = error.message;
        files.setLeft(day, source.id, "sort");
        return finish("failed", `${NOT_SORTED}${error.message}`, captured.woke, measured);
      }
      const reason = error instanceof ModelError ? `model: ${error.message}` : `model: ${(error as Error).message}`;
      if (!sorter && error instanceof ModelError && accountRefusal(error.message) !== null) {
        this.#refused = reason;
        files.setLeft(day, source.id, "sort");
      }
      // A program whose answer couldn't be used is asked once more by itself (`#sortKept`), from what was kept; after that at a Refresh.
      if (sorter && error instanceof ModelError) files.setLeft(day, source.id, "sort");
      const state = finish("failed", reason, captured.woke, measured);
      // Card FP1b: a model call that never got out (no name lookup, no network) is made again once, later the same day, from the capture just saved.
      if (error instanceof ModelError && error.reach === "never_reached") this.#planRetry(source, day, "model");
      return state;
    }
  }

  /** Card FP1b: the second try of a source, once a day, the first one never having left this machine. */
  #planRetry(source: FrontPageSource, day: string, kind: "read" | "model"): void {
    const key = `${day}|${source.id}`;
    if (this.#retried.has(key)) return;
    for (const old of this.#retried) if (!old.startsWith(`${day}|`)) this.#retried.delete(old);
    this.#retried.add(key);
    this.#retries.set(source.id, { day, at: this.#now().getTime() + RETRY_AFTER_MS, kind });
    this.#deps.registry.record({
      level: "info",
      profile: source.profile,
      type: "front_page.retry_planned",
      msg: `${source.id}: its ${kind === "read" ? "request" : "model call"} never left this machine (no name lookup, no network), so it is tried once more in ${RETRY_AFTER_MS / 60_000} minutes, today only`,
    });
  }

  #retryDue(id: string, day: string, now: Date = this.#now()): boolean {
    const retry = this.#retries.get(id);
    return retry !== undefined && retry.day === day && retry.at <= now.getTime();
  }

  /**
   * Card FP1b: the day's second tries that are due, with their identity usable: the day is resumed as a stopped run is, so only the sources with no finished
   * attempt (and those tries) are read, then the whole day is published. Not while a run is going or queued, nor on a day another node ran. A try that is due
   * after the day has gone is dropped.
   */
  #resumeRetries(block: FrontPageConfig, day: string, now: Date): boolean {
    for (const [id, retry] of this.#retries) if (retry.day !== day) this.#retries.delete(id);
    if (this.#retries.size === 0 || this.#status.running || this.#status.queued || this.#unfinished[day] === "elsewhere") return false;
    const ready = block.sources.filter((s) => this.#retryDue(s.id, day, now) && !this.#blocked(s));
    if (ready.length === 0) return false;
    this.#mark(day, "open");
    this.#deps.registry.record({
      level: "info",
      type: "front_page.retry",
      msg: `${this.#deps.page ?? "front"}: ${ready.map((s) => s.id).join(", ")} failed this morning before anything left this machine, and are tried once more now`,
    });
    void this.runAll("catch-up");
    return true;
  }

  /** The most recent capture of this source before today: the model's background. */
  #yesterday(source: string, day: string): Capture | null {
    const own = this.#deps.files.latestCaptureBefore(source, day);
    const published = this.#deps.restorer?.background(source) ?? null;
    // Card PG1: the later of the two; a capture of its own from before an absence no longer shadows the page another node published since.
    if (own && published && published.capturedAt.slice(0, 10) > own.day) return published;
    return own?.capture ?? published;
  }

  /** Card V5: a day a whole run is reading now, or was stopped on: not told to the next holder as run (the job's state leaves it out). */
  unfinished(day: string): boolean {
    return this.#unfinished[day] === "open";
  }

  /** Card V5: another node's state tells of the day's run, so a run stopped here is not taken up again. */
  dayRanElsewhere(day: string): void {
    if (this.#unfinished[day] === "open") this.#mark(day, "elsewhere");
  }

  /**
   * Card TS1 (second round): the job's state read at a take-over was not written by the node that held the job before, so it cannot name what that node passed over for its identity (it could not read
   * the state itself, and made and published the page from the sources it could read). Once the restore of what it published is done and the page's hour has passed, the sources of the day with no run row
   * and no output here are counted as passed over, as if the state had named them: they wait for their identity as any passed-over source does (pauses and walls hold as always).
   */
  inferPassedOver(day: string): void {
    const block = this.#deps.block();
    if (block && day === dayIn(block.timezone, this.#now())) this.#inferFor = day;
  }

  #inferFor: string | null = null;

  #inferWaiting(block: FrontPageConfig, day: string, now: Date): void {
    if (this.#inferFor === null) return;
    if (this.#inferFor !== day) {
      this.#inferFor = null;
      return;
    }
    if (hourIn(block.timezone, now) < block.hour) return;
    const restorer = this.#deps.restorer;
    if (restorer?.completed && !restorer.completed()) return;
    // A run is going or queued: its own rows say what it reads; asked again at the next tick.
    if (this.#status.running || this.#status.queued) return;
    this.#inferFor = null;
    // With no run row and no output of today here at all, nothing of the day is known to have been made elsewhere: the day's ordinary run (the hour's, or the catch-up's) reads every source, and
    // counting them all as passed over would make a resumption of it (the third round of card TS1; the manager's case of 25 December).
    if (!block.sources.some((s) => this.#deps.registry.store.latestFrontPageRun(s.id, day) !== null || this.#deps.files.readOutput(day, s.id))) return;
    // Some of the day was made, here or elsewhere: the hour's scheduled run was made, and is not made again on top of the resumption (the resume path does not set this itself).
    this.#lastScheduledDay = day;
    const ids = block.sources.filter((s) => this.#notRead(s.id, day) && !this.#deps.files.readOutput(day, s.id)).map((s) => s.id);
    if (ids.length === 0) return;
    this.notePassedOver(day, ids);
    this.#deps.registry.record({
      level: "info",
      type: "front_page.passed_over_inferred",
      msg: `${this.#deps.page ?? "front"}: the state the last holder left was not written by it, and ${ids.join(", ")} ${ids.length === 1 ? "has" : "have"} no run and no output here after the restore: counted as passed over: read here once this machine can use what it needs, or by a machine that can read ${ids.length === 1 ? "it" : "them"}`,
    });
  }

  /** Card J1d: today's scheduled run was made by another node (its state was read at a takeover): this one does not make it again at the hour. */
  noteScheduled(day: string): void {
    this.#lastScheduledDay = day;
  }

  /** Card HB3: the sources of `day` this node passed over for their identity and has no run row of: the job's state names them for the next holder. */
  passedOver(day: string): string[] {
    if (this.#waiting === null || this.#waiting.day !== day) return [];
    return [...this.#waiting.ids].filter((id) => this.#notRead(id, day)).sort();
  }

  /**
   * Card LN1d (third round): this node's own read of a source today, as its newest run row (any state), where the read counts as an attempt: not one the daemon's
   * stop cut off, not one whose request never left this machine, not one whose second try is due. Null where there is none. Answers for another node are made from it.
   */
  attemptOf(id: string, day: string): { state: string; reason: string | null } | null {
    if (this.#retryDue(id, day)) return null;
    const run = this.#deps.registry.store.latestFrontPageRun(id, day);
    return run === null || run.reason === DAEMON_STOPPED || neverCame(run) ? null : run;
  }

  #notRead(id: string, day: string): boolean {
    const run = this.#deps.registry.store.latestFrontPageRun(id, day);
    return run === null || neverCame(run);
  }

  /** Card PG2: a source passed over on another node that this node can read now and has no run row of: the day is not whole yet, a read is coming. */
  readableWaiting(day: string): boolean {
    const block = this.#deps.block();
    if (!block || this.#waiting === null || this.#waiting.day !== day) return false;
    return block.sources.some((s) => this.#waiting!.ids.has(s.id) && this.#notRead(s.id, day) && !this.#blocked(s));
  }

  /**
   * Card HB3: the node that held the job passed these sources of `day` over; this node may be the one that can use their identity. Only today's are kept
   * (a day gone has no page to complete), and only ids the page has. An older build's state names none.
   */
  notePassedOver(day: string, ids: readonly string[]): void {
    const block = this.#deps.block();
    if (!block || day !== dayIn(block.timezone, this.#now())) return;
    const known = new Set(block.sources.map((s) => s.id));
    const wanted = ids.filter((id) => known.has(id));
    if (wanted.length === 0) return;
    this.#waiting = { day, ids: new Set([...(this.#waiting?.day === day ? this.#waiting.ids : []), ...wanted]) };
    this.#fromState = day;
  }

  /** Card J1a: held by another node; remembered, so the day is caught up when the hold comes here. Nothing is written or said. */
  #jobBlocked(): boolean {
    if (this.#deps.jobBlocked?.() == null) return false;
    this.#wasBlocked = true;
    this.#notLate();
    return true;
  }

  /** Card HB4: the day whose missing sources this node is making itself; it stands under Attention until they are made. */
  #late: string | null = null;
  /** Closing 2: the sources given up on that day, whose own read the row waits for. */
  #lateIds: ReadonlySet<string> = new Set();

  /** Why the day was given up on, the row's first sentence; and whether this machine's own run for it has ended. */
  #lateWhy = "";
  #lateRunEnded = false;

  /**
   * Closing 2: the row stands from the give-up until each of those sources has a read of its own (or the day is over, the job went, or the page was
   * switched off), and says of those that are left why they are.
   */
  #lateLook(day: string): void {
    if (this.#late !== day) return;
    const block = this.#deps.block();
    const left = block?.sources.filter((s) => this.#lateIds.has(s.id) && this.#notRead(s.id, day)) ?? [];
    if (left.length === 0) return this.#notLate();
    this.#deps.registry.notePageLate?.(this.#deps.page ?? "front", this.#lateWords(left));
  }

  /** A source that needs a sign-in the other machine has: nobody here can read it, by a standby's visit neither (card RS1). */
  #signInElsewhere(source: FrontPageSource): boolean {
    return (source.signed_in_only === true || source.read === "latest-pdf") && this.#deps.identityBlocked?.(source.profile) === true;
  }

  /**
   * Card NR1: whether this node does not read the source now: another node holds its identity, or the site refuses this machine (`refuses_here`; then
   * whoever holds the identity). Every place that would open the source's address asks this first; `#runOne` is the one that opens it.
   */
  #blocked(source: Pick<FrontPageSource, "profile" | "refuses_here">): boolean {
    return source.refuses_here === true || (this.#deps.identityBlocked?.(source.profile) ?? false);
  }

  /**
   * Card NR1, for the page: what to say, in place of the reason, of a source that refuses this machine (it is marked), or of one whose read today ended with
   * a 403 of the site's own (`unknown`: the only kind that has no other cause); null otherwise. Nothing is said of another machine where the mark is not there.
   */
  refusalNote(source: Pick<FrontPageSource, "refuses_here">, run: { state: string; reason: string | null } | null): string | null {
    const self = this.#deps.node?.() ?? "this machine";
    if (source.refuses_here === true) {
      const others = (this.#deps.others?.() ?? []).filter((name) => name !== self);
      const who = otherMachineWords(others) ?? "another machine";
      return `This site doesn't let ${self} in. ${who.charAt(0).toUpperCase()}${who.slice(1)} reads it when it's on.`;
    }
    if (run && (run.state === "walled" || run.state === "failed") && /HTTP 403, not otherwise classified|^unknown is open on /.test(run.reason ?? "")) return `This site refused ${self} today (403).`;
    return null;
  }

  #lateWords(left: readonly FrontPageSource[]): string {
    const named = (sources: readonly FrontPageSource[]): string => {
      const labels = sources.map((s) => s.label);
      return labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
    };
    const signIn = left.filter((s) => this.#signInElsewhere(s));
    // Card NR1: the site refuses this machine: nobody here reads it, and the page says so at its place.
    const refuses = left.filter((s) => s.refuses_here === true && !signIn.includes(s));
    // Passed over by this machine's run although a visit would do: the other machine is using the profile, or today's one visit was made.
    const held = left.filter((s) => !signIn.includes(s) && !refuses.includes(s) && this.#lateRunEnded && this.#deps.identityBlocked?.(s.profile) === true);
    const making = left.filter((s) => !signIn.includes(s) && !refuses.includes(s) && !held.includes(s));
    return [
      this.#lateWhy,
      making.length ? `This machine is making ${making.length < this.#lateIds.size ? named(making) : making.length === 1 ? "it" : "them"} now.` : "",
      signIn.length ? `${named(signIn)} ${signIn.length === 1 ? "is" : "are"} missing today: the sign-in for ${signIn.length === 1 ? "it" : "them"} is on the other machine.` : "",
      refuses.length ? `${named(refuses)} ${refuses.length === 1 ? "does" : "do"} not let this machine in: ${refuses.length === 1 ? "it is" : "they are"} read on the other machine.` : "",
      held.length ? `${named(held)} ${held.length === 1 ? "is" : "are"} still missing: the other machine is using the profile ${held.length === 1 ? "it is" : "they are"} read with.` : "",
      "Nothing for you to do.",
    ].filter(Boolean).join(" ");
  }

  #notLate(): void {
    if (this.#late === null) return;
    this.#late = null;
    this.#lateIds = new Set();
    this.#lateRunEnded = false;
    this.#deps.registry.notePageLate?.(this.#deps.page ?? "front", null);
  }

  /**
   * The daily tick's question: is it the hour, and has today's scheduled run
   * not happened? Exported through `tick` for the tests.
   */
  async tick(): Promise<boolean> {
    const block = this.#deps.block();
    if (!block?.enabled) {
      this.#notLate();
      return false;
    }
    if (this.#jobBlocked()) return false;
    // Card J1a: the hold came here after the page's hour (a takeover): what the catch-up asks of a daemon that started late is asked now.
    if (this.#wasBlocked) {
      this.#wasBlocked = false;
      return this.catchUp();
    }
    const now = this.#now();
    // Card HB4: what the last holder made of today and isn't here yet (its publish came after the restore, or the copy couldn't be read) is asked for again.
    if (this.#restoreAgain(block, dayIn(block.timezone, now))) return true;
    // A daemon that starts inside the hour leaves it to the catch-up, after its delay.
    if (this.#startedAt !== null && now.getTime() - this.#startedAt < CATCH_UP_DELAY_MS) return false;
    const day = dayIn(block.timezone, now);
    // Card LN1d (third round): after a start, the asks that stand for today are looked for once, so an answer that came after this node's run is taken.
    await this.#pairRecover(block, day).catch((error) => this.#sayRecoverFailed(day, kindOf(error)));
    // Card LN1: an answer that came after the run is taken in before anything is read again.
    if (await this.#pairLate(block, day).catch(() => false)) return false;
    // Card LN1e: the job has come here, and a read made here for the other machine never reached the page: it is the day's now, and the day is published again, once, when it is whole here.
    for (const late of [...this.#ownLate]) if (late !== day) this.#ownLate.delete(late);
    if (this.#ownLate.has(day) && !this.#status.running && !this.#status.queued && this.#dayNotWhole(block, day) === null) {
      this.#ownLate.delete(day);
      this.#deps.afterRun?.(day, false);
    }
    // Card FP1: sources passed over while their identity was in a takeover's wait are read once it is usable.
    if (this.#resumeWaiting(block, day, now)) return true;
    // Card FP1b: the one second try of a source whose request never left this machine.
    if (this.#resumeRetries(block, day, now)) return true;
    if (hourIn(block.timezone, now) !== block.hour || this.#lastScheduledDay === day) return this.#sortKept(block, day, now);
    this.#lastScheduledDay = day;
    void this.runAll("schedule");
    return true;
  }

  /** The day whose kept pages were tried since their program was last seen unable to sort: they aren't tried again before that has passed once more. */
  #keptTried: string | null = null;

  /**
   * Once a program with the yes can sort again (its allowance is back, somebody signed in), what was read today and left unsorted is sorted by itself, from what was kept; no site is
   * opened. Once for each such return: a program that stops again in the middle is asked again only after it was seen unable, and then able. Not before the page's hour, whose own run
   * takes what was kept, nor where the day isn't whole here.
   */
  async #sortKept(block: FrontPageConfig, day: string, now: Date): Promise<boolean> {
    const sorter = this.#sorter(block);
    const idle = () => !this.#status.running && !this.#status.queued;
    if (!sorter || sorter.plain || !sorter.reads || !idle() || this.#unfinished[day] !== undefined || hourIn(block.timezone, now) < block.hour) return false;
    const kept = this.#toSort(block, day);
    if (kept.length === 0) {
      this.#keptTried = null;
      return false;
    }
    await sorter.fresh();
    if (!sorter.able) {
      this.#keptTried = null;
      return false;
    }
    if (this.#keptTried === day || !idle() || this.#dayNotWhole(block, day) !== null) return false;
    this.#keptTried = day;
    this.#deps.registry.record({ level: "info", type: "front_page.sorted_later", msg: `${this.#deps.page ?? "front"}: the stories can be sorted again; ${kept.map((s) => s.id).join(", ")} from what was read earlier today, no site is opened` });
    void this.runAll("kept");
    return true;
  }

  /**
   * Card FP1 (CP1 gap): a source passed over because its identity was held elsewhere or still in a takeover's wait leaves no run row (one would count
   * as an attempt), so the day's catch-up, which asks only whether the day has *an* attempt, never took it. This runner remembers such a source as
   * *waiting* for the day. When one has its identity usable now and still no run, the day is resumed the way a stopped run is: only the sources with no
   * run are read, then the whole day is published. A source whose identity stays with another node is left, as before, and asked about at each tick;
   * nothing is written for it. Not while a run is going or queued, nor before the page's hour, nor on a day another node ran. Kept in memory: a restart
   * forgets it (and so goes back to the old behaviour for that day).
   */
  #resumeWaiting(block: FrontPageConfig, day: string, now: Date): boolean {
    this.#inferWaiting(block, day, now);
    if (this.#waiting === null || this.#waiting.day !== day || this.#waiting.ids.size === 0) return false;
    if (this.#status.running || this.#status.queued || this.#unfinished[day] === "elsewhere" || hourIn(block.timezone, now) < block.hour) return false;
    const waiting = block.sources.filter((s) => this.#waiting!.ids.has(s.id) && this.#notRead(s.id, day));
    // Card LN1d: a source an ask stands for is not read here (its answer is taken by `#pairLate`); one whose ask ended with no output and whose identity
    // is still elsewhere is read only as RS1's standby visit would, if it may.
    const ready = waiting.filter((s) => {
      const phase = this.#pair.get(this.#pairKey(day, s.id));
      if (phase === "wait") return false;
      if (!this.#blocked(s)) return true;
      // Card LN1e: the rules refused its ask an hour ago or more: the run asks once more (and says nothing more of it if it is refused again).
      const refusedAt = this.#refusedAt.get(this.#pairKey(day, s.id));
      if (refusedAt !== undefined && now.getTime() - refusedAt >= ASK_REFUSED_RETRY_MS && this.#deps.pair?.enabled() && s.read !== "latest-pdf" && this.#deps.standbyRead?.(s.profile) != null) return true;
      return phase === "free" && s.signed_in_only !== true && s.refuses_here !== true && s.read !== "latest-pdf" && this.#deps.standbyRead?.(s.profile)?.kind === "visit" && this.#deps.registry.store.frontPageStandbyReads(s.id, day) === 0;
    });
    if (ready.length === 0) return false;
    // Card HB3: the day's other sources must be here before the day is published again: the restore of the published copy completed, and an output
    // for each source another node ran well. Otherwise nothing is read or published; asked again at the next tick.
    const held = this.#dayNotWhole(block, day);
    if (held !== null) {
      if (this.#heldSaid !== `${day} ${held}`) {
        this.#heldSaid = `${day} ${held}`;
        this.#deps.registry.record({ level: "info", type: "front_page.resume_held", msg: `${this.#deps.page ?? "front"}: ${ready.map((s) => s.id).join(", ")} can be read, but the day is not whole here yet (${held}); nothing is read or published until it is` });
      }
      // The restore is tried again by the tick (card HB4), whether or not a source waits here.
      return false;
    }
    this.#mark(day, "open");
    this.#deps.registry.record({
      level: "info",
      type: "front_page.resumed",
      msg: `${this.#deps.page ?? "front"}: ${ready.map((s) => s.id).join(", ")} had no run today (the identity was held elsewhere or in a takeover's wait) and can be read now`,
    });
    void this.runAll("catch-up");
    return true;
  }

  /**
   * Card HB4, at each tick: what the last holder made of the day and isn't here yet is asked for again; once the tries are used up (two hours in which the
   * published copy could be read and did not have it), this node makes what is missing itself, once: a page in the morning is worth a second visit (the
   * owner, by the manager's ruling of 23 December). What is here from the published copy stays; walls, pauses and sign-ins hold as in any run.
   */
  #restoreAgain(block: FrontPageConfig, today: string): boolean {
    const restorer = this.#deps.restorer;
    if (!restorer?.owedDay || !restorer.tryAgain) return false;
    if (this.#late !== null && this.#late !== today) this.#notLate();
    const owed = restorer.owedDay();
    if (owed !== null && owed !== today) restorer.dayOver?.(this.#withoutOutput(block, owed));
    const missing = this.#withoutOutput(block, today);
    const running = this.#status.running || this.#status.queued === true;
    // A restart forgets what is owed; the rows of the day don't.
    if (restorer.owedDay() === null && missing.length > 0 && !running) restorer.owe?.();
    if (restorer.owedDay() === null || !restorer.tryAgain(missing) || running) return false;
    restorer.settle?.();
    // Nothing more is waited for, so what was passed over for its identity isn't held back either.
    this.#fromState = null;
    if (missing.length === 0) return false;
    const { registry } = this.#deps;
    for (const id of missing) {
      const run = registry.store.latestFrontPageRun(id, today)!;
      registry.store.finishFrontPageRun(run.id, { state: "skipped", reason: `${NEVER_CAME} (${run.reason ?? "read here"})`, woke: false, finished_at: this.#now().toISOString() });
    }
    this.#mark(today, "open");
    const page = this.#deps.page ?? "front";
    const { why, hours } = restorer.gaveUp?.() ?? { why: null, hours: 2 as const };
    const gone = block.sources.filter((s) => missing.includes(s.id));
    const signIn = gone.filter((s) => this.#signInElsewhere(s)).map((s) => s.id);
    const here = gone.map((s) => s.id).filter((id) => !signIn.includes(id));
    const long = hours === 4 ? "four hours" : "two hours";
    registry.record({
      level: "warn",
      type: "front_page.restore_gave_up",
      msg:
        `${page}: the other machine's page of ${today} for ${missing.join(", ")} ${why === null ? `has not come in ${long}` : `could not be read here for ${long} (${why})`}` +
        (here.length ? `; this machine reads ${here.length === missing.length ? (here.length === 1 ? "it" : "them") : here.join(", ")} now, once` : "") +
        (signIn.length ? `; ${signIn.join(", ")} ${signIn.length === 1 ? "needs a sign-in" : "need sign-ins"} the other machine has, and ${signIn.length === 1 ? "is" : "are"} missing here` : ""),
    });
    this.#late = today;
    this.#lateIds = new Set(missing);
    this.#lateRunEnded = false;
    const it = missing.length === 1 ? "it" : "them";
    this.#lateWhy =
      `The other machine began ${block.sources.length === missing.length ? "today's page" : `${missing.length} of the ${block.sources.length} sources of today's page`}` +
      (why === null ? ` and has not published ${it}.` : `, and the published copy of ${it} could not be read here for ${long} (${why}).`);
    this.#lateLook(today);
    void this.runAll("catch-up");
    return true;
  }

  #heldSaid: string | null = null;
  /** Card HB3: the day whose waiting sources came from another node's state (their resume waits for the restore). */
  #fromState: string | null = null;

  /** Card HB3: why the day is not whole here (null when it is): the restore not completed, or a source another node ran well with no output here. */
  #dayNotWhole(block: FrontPageConfig, day: string): string | null {
    const restorer = this.#deps.restorer;
    if (this.#fromState === day && restorer?.completed && !restorer.completed()) return "the published copy has not been restored";
    const missing = this.#withoutOutput(block, day)[0];
    return missing === undefined ? null : `${missing} has no output here`;
  }

  /** The sources of `day` that were read well, here or by another node, and have no output here. */
  #withoutOutput(block: FrontPageConfig, day: string): string[] {
    const { store } = this.#deps.registry;
    return block.sources.flatMap((source) => {
      // Closing 1: a source passed over here for its identity counts too where the other machine read it well and its page never came: the run row says so.
      const run = store.latestFrontPageRun(source.id, day);
      const ranWell = run?.state === "ok" || (run?.state === "skipped" && /^ran on \S+: ok at /.test(run.reason ?? ""));
      return ranWell && !this.#deps.files.readOutput(day, source.id) ? [source.id] : [];
    });
  }

  /** The start's question, ten minutes in: enabled, past the hour, and nothing attempted today. */
  async catchUp(): Promise<boolean> {
    const block = this.#deps.block();
    if (!block?.enabled) return false;
    if (this.#jobBlocked()) return false;
    const now = this.#now();
    const day = dayIn(block.timezone, now);
    if (hourIn(block.timezone, now) < block.hour) return false;
    // Card PG1: what another node made of the day is read in first (days rebuilt as outputs and read), so that it is not read a second time here.
    await this.#deps.restorer?.ensure();
    if (this.#jobBlocked()) return false;
    // Card V5: a day this node's own run was stopped on has been attempted and not finished.
    const stopped = this.#unfinished[day] === "open" && !this.#status.running && !this.#status.queued;
    if (!stopped && this.#deps.registry.store.frontPageAttempted(day, block.sources.map((s) => s.id))) {
      this.#lastScheduledDay = day;
      // Card FP1: attempted, but not every source: the ones passed over with no row wait for their identity.
      return this.#resumeWaiting(block, day, now);
    }
    this.#lastScheduledDay = day;
    void this.runAll("catch-up");
    return true;
  }

  /**
   * Index every capture still on disk, M31: history from before the index
   * existed, and anything a stopped run left unindexed. Idempotent — the
   * store keeps each address's first sighting — so a second start adds nothing.
   * Returns how many rows were new.
   *
   * Card W1c: asynchronous, and never one long block of the event loop. The file questions (the days, each day's sources, each capture's stamp) go to
   * the thread pool, a day's stamps together; the index's summary is read a source at a time with a turn of the loop between; a capture walked is read
   * the same way and indexed (one short transaction) with a turn after it. At kick120 and kick121 the same pass, synchronous, held the loop 10 s on a
   * cold disk (the first page paid for the summary's scan of the whole table).
   */
  async backfillIndex(marker?: BackfillMarker, walked?: { walked: number; skipped: number }, timing?: BackfillTiming): Promise<number> {
    const { files, registry } = this.#deps;
    const lap = timer(timing);
    // Card S1c: with a marker, a capture whose file is as it was when walked, and whose source and day the index has rows for, is not read again.
    const summary = marker ? await this.#indexSummary(lap) : null;
    let added = 0;
    const days = await lap("listMs", () => files.daysAsync());
    for (const day of days) {
      const sources = await lap("listMs", () => files.sourcesOnAsync(day));
      const stamps = marker ? await lap("statMs", () => Promise.all(sources.map((source) => files.stampAsync(day, source, "capture.json")))) : [];
      for (const [i, source] of sources.entries()) {
        const key = BackfillMarker.key(day, source);
        const stamp = marker ? (stamps[i] ?? null) : null;
        // Card S1d: a capture the retention pruned (no capture.json, index rows kept) is marked `PRUNED`, so it is not read again; one stat says it is
        // still gone. A source and day the index has no rows for (a restored store) is never marked, so it is looked at every start.
        const indexed = summary?.get(source)?.has(day) === true;
        const was = stamp ?? PRUNED;
        if (marker && indexed && marker.index.get(key) === was) {
          if (walked) walked.skipped += 1;
          continue;
        }
        const capture = await lap("walkMs", () => files.readCaptureAsync(day, source));
        if (walked) walked.walked += 1;
        if (!capture) {
          if (marker && !stamp && indexed) marker.markIndex(key, PRUNED);
          continue;
        }
        await lap("walkMs", async () => {
          added += registry.store.indexFrontPageCapture(day, source, capture.links, capture.capturedAt);
        });
        await nextTurn();
        if (marker && stamp) marker.markIndex(key, stamp);
      }
    }
    return added;
  }

  /** The index's days per source, a source at a time (one range of `front_page_index_source_day` each), the loop turning between. */
  async #indexSummary(lap: ReturnType<typeof timer>): Promise<Map<string, Map<string, { count: number; lastAt: string }>>> {
    const { store } = this.#deps.registry;
    const out = new Map<string, Map<string, { count: number; lastAt: string }>>();
    const sources = await lap("summaryMs", async () => store.frontPageIndexSources());
    for (const source of sources) {
      await lap("summaryMs", async () => void out.set(source, store.frontPageIndexSummaryOf(source)));
      await nextTurn();
    }
    return out;
  }

  /**
   * Give every output still beside its capture the links its numbers use,
   * M31: the outputs written before they carried them. Idempotent: an output
   * that has links is left alone. Returns how many were completed.
   */
  async backfillOutputLinks(marker?: BackfillMarker, timing?: BackfillTiming): Promise<number> {
    const { files } = this.#deps;
    const lap = timer(timing);
    let completed = 0;
    const days = await lap("listMs", () => files.daysAsync());
    for (const day of days) {
      const sources = await lap("listMs", () => files.sourcesOnAsync(day));
      const stamps = marker ? await lap("statMs", () => Promise.all(sources.map((source) => files.stampAsync(day, source, "output.json")))) : [];
      for (const [i, source] of sources.entries()) {
        const key = BackfillMarker.key(day, source);
        const stamp = marker ? (stamps[i] ?? null) : null;
        if (marker && stamp && marker.links.get(key) === stamp) continue;
        const output = await lap("walkMs", () => files.readOutputAsync(day, source));
        if (output?.links) {
          if (marker && stamp) marker.markLinks(key, stamp);
          continue;
        }
        const capture = output ? await lap("walkMs", () => files.readCaptureAsync(day, source)) : null;
        if (!output || !capture) continue;
        files.writeOutput(day, { ...output, links: linksFor(output, capture) });
        completed += 1;
        await nextTurn();
        const written = marker ? await files.stampAsync(day, source, "output.json") : null;
        if (marker && written) marker.markLinks(key, written);
      }
    }
    return completed;
  }

  /**
   * Start the clock: abandoned rows closed, the index backfilled, the catch-up
   * after its delay, a tick a minute. The backfill says what it did, in the
   * events and to the caller for the log — a start that backfills silently
   * leaves no way to tell a no-op from one that never ran.
   */
  async start(options: { clock?: boolean; abandon?: boolean } = {}): Promise<Backfilled> {
    this.#startedAt = this.#now().getTime();
    const { registry } = this.#deps;
    // FrontPages closes abandoned rows once for every page, and owns the clock (plan 6ad784c).
    if (options.abandon ?? true) registry.store.abandonFrontPageRuns(this.#now().toISOString());
    let backfilled: Backfilled;
    try {
      // Card S1c: what an earlier start walked is marked, and not read again (backfill-marker.ts); the marker is kept even when this walk stops.
      const marker = new BackfillMarker(this.#deps.files.dir);
      const walked = { walked: 0, skipped: 0 };
      const timing: BackfillTiming = { summaryMs: 0, listMs: 0, statMs: 0, walkMs: 0, longestMs: 0 };
      const t0 = performance.now();
      let indexed: number;
      let linked: number;
      let t1: number;
      let t2: number;
      try {
        indexed = await this.backfillIndex(marker, walked, timing);
        t1 = performance.now();
        linked = await this.backfillOutputLinks(marker, timing);
        t2 = performance.now();
      } finally {
        marker.save();
      }
      backfilled = {
        indexed,
        linked,
        error: null,
        indexMs: Math.round(t1 - t0),
        linkMs: Math.round(t2 - t1),
        captures: walked.walked + walked.skipped,
        walked: walked.walked,
        skipped: walked.skipped,
        summaryMs: Math.round(timing.summaryMs),
        listMs: Math.round(timing.listMs),
        statMs: Math.round(timing.statMs),
        walkMs: Math.round(timing.walkMs),
        longestMs: Math.round(timing.longestMs),
      };
      registry.record({
        level: "info",
        type: "front_page.backfilled",
        msg: `${this.#pageSaid()}index: ${indexed} rows added; outputs: ${linked} given their links`,
      });
    } catch (error) {
      /* a broken file is not a reason to stop the clock; the next start tries again */
      backfilled = { indexed: null, linked: null, error: (error as Error).message };
      registry.record({ level: "warn", type: "front_page.backfilled", msg: `${this.#pageSaid()}stopped: ${backfilled.error}` });
    }
    if (options.clock === false) return backfilled;
    const catchUp = setTimeout(() => void this.catchUp(), CATCH_UP_DELAY_MS);
    const tick = setInterval(() => void this.tick(), TICK_MS);
    catchUp.unref?.();
    tick.unref?.();
    this.#timers.push(catchUp, tick);
    return backfilled;
  }

  #pageSaid(): string {
    const page = this.#deps.page;
    return page && page !== "front" ? `page ${page}: ` : "";
  }

  stop(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
  }
}

/** Card LN1e: the kind of a failure, never its text: a status the call named, else the error's own name. */
function kindOf(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && Number.isFinite(status)) return `status ${status}`;
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : "an error";
}
