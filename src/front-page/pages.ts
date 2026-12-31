/**
 * The pages, plan 6ad784c (29 October 2026): the front page is one of several,
 * each a list of sources read by the same machinery — capture, editor, files,
 * archive index, mirror — and served at its own path. /localnews is the second.
 *
 * **Settings.** A page has its id, path, label, hour and sources (and may say
 * `enabled`); everything else is the front page's block: model, key, redaction,
 * retention, publishing, time zone, thinking budget and byte caps. `front_page`
 * itself is the page `front` at /frontpage (`pagesOf`).
 *
 * **Ids.** `front` is the front page's; another page's id is its path without
 * the slash (/localnews is localnews), which the loader holds.
 *
 * **Files.** The front page's stay where they are, under the front-page
 * directory; another page's are under `<front-page>/<page>/` (`pageDir`), which
 * a page id that starts with a letter keeps apart from the day directories.
 *
 * **One run at a time.** Most reads share the anon profile's pacing, so the
 * pages' runners share one RunQueue, and the clock is here: each minute the
 * pages are ticked in order, so a shared hour runs the front page first and the
 * rest in the list's order, one after another; the catch-up likewise.
 *
 * **Built when asked for.** A page's parts are made the first time it is asked
 * for, so a page added by a config reload is served and scheduled without a
 * restart; one removed is no longer listed, ticked or served.
 */
import { ownZone } from "../config/zone.ts";
import { join } from "node:path";
import { FRONT_PAGE_JOB, pageJobName } from "../holds/jobs.ts";
import type { ResolvedConfig } from "../config/load.ts";
import type { FrontPageConfig } from "../config/schema.ts";
import type { RecordedEvent, Registry } from "../registry/index.ts";
import type { SecretResolver } from "../secrets/index.ts";
import type { Store } from "../store/index.ts";
import type { FrontPageDeps, PageSummary } from "../api/front-page.ts";
import { dayIn, FrontPageFiles, sortedFrom } from "./files.ts";
import { FrontPagePublisher, type PublishWriter } from "./publish.ts";
import { FrontPageRestorer } from "./restore.ts";
import { CATCH_UP_DELAY_MS, FrontPageRunner, RunQueue, type Backfilled, type RunnerDeps } from "./runner.ts";
import { SourceAnswerer, SourceAsker, type AnswerablePage, type MadeSource, type SourcePairStore } from "./source-pair.ts";
import type { Sorter } from "./sorter.ts";
import { FRONT_AI, olderWords, pageSorting, sortingOf, type SortingTrouble } from "./sorting-trouble.ts";
import { OnePageEditor, type makeOnePage, type TasteTitles } from "./one-page.ts";

export const FRONT = "front";
const TICK_MS = 60_000;

/** A page as the daemon runs it: its own fields, and the front page's block with its sources and hour. */
export interface PageEntry {
  id: string;
  path: string;
  label: string;
  block: FrontPageConfig;
}

/** Every page, the front page first; none without a front_page block, whose settings they take. */
export function pagesOf(config: Pick<ResolvedConfig, "front_page" | "pages">): PageEntry[] {
  const front = config.front_page;
  if (!front) return [];
  return [
    { id: FRONT, path: "/frontpage", label: "Front page", block: front },
    ...(config.pages ?? []).map((page) => ({
      id: page.id,
      path: page.path,
      label: page.label,
      block: { ...front, enabled: page.enabled ?? front.enabled, hour: page.hour ?? front.hour, sources: page.sources },
    })),
  ];
}

/** Where a page's days are: the front page's directory itself, or a directory in it named for the page. */
export function pageDir(root: string, page: string): string {
  return page === FRONT ? root : join(root, page);
}

/** The store as one page sees it: the order and the visits its own (migration 039); runs and the index are by source. */
export function pageStore(store: Store, page: string): FrontPageDeps["store"] {
  return {
    latestFrontPageRun: (source, day) => store.latestFrontPageRun(source, day),
    frontPageOrder: () => store.frontPageOrder(page),
    setFrontPageOrder: (sources) => store.setFrontPageOrder(sources, page),
    frontPageIndexed: (source, day) => store.frontPageIndexed(source, day),
    frontPageIndexedBefore: (source, day) => store.frontPageIndexedBefore(source, day),
    frontPageFirstSeen: (source, urls) => store.frontPageFirstSeen(source, urls),
    frontPageReadAt: (source, day) => store.frontPageReadAt(source, day),
    frontPageIndexDays: (source) => store.frontPageIndexDays(source),
    frontPageIndexSummary: () => store.frontPageIndexSummary(),
    frontPageIndexSummaryOf: (source) => store.frontPageIndexSummaryOf(source),
    recordFrontPageLoad: (device, at, gapMs) => store.recordFrontPageLoad(device, at, gapMs, page),
    frontPageVisitBefore: (device) => store.frontPageVisitBefore(device, page),
  };
}

export interface PageParts {
  files: FrontPageFiles;
  runner: FrontPageRunner;
  publisher: FrontPagePublisher;
  /** Card FI1: what a node that takes the job lacks, read from the published copy. */
  restorer: FrontPageRestorer;
  /** What the page's routes are given. */
  deps: FrontPageDeps;
  /** The one page across the sources (one-page.ts): the front page's only. */
  onePage?: OnePageEditor;
}

export interface FrontPagesDeps {
  registry: Registry;
  secrets: Pick<SecretResolver, "resolve">;
  /** The front-page directory. */
  root: string;
  config: () => Pick<ResolvedConfig, "front_page" | "pages">;
  /** The hosted mirror's writer, shared by every page. */
  writer: () => Promise<PublishWriter | { off: string }>;
  record: (event: RecordedEvent) => void;
  capture?: RunnerDeps["capture"];
  organise?: RunnerDeps["organise"];
  /** Card NU8: who sorts where the front page's block names no key. */
  sorter?: Sorter;
  now?: () => Date;
  /** The saved titles the one page is weighed against (one-page.ts); absent, it is made without them. */
  taste?: () => Promise<TasteTitles>;
  /** The one page's model call; a stand-in in tests, which never reach a model. */
  makeOnePage?: typeof makeOnePage;
  /** Card J1a: why this node does not run a page's job now (`front-page`, or a page's id), or null; absent, never blocked. */
  jobBlocked?: (job: string) => string | null;
  /** Card J1a: whether another node holds an identity (a source's profile): that source is passed over, quietly. */
  identityBlocked?: (identity: string) => boolean;
  /** Card NR1: see `RunnerDeps.others`. */
  others?: () => string[];
  /** Card J1c: see `RunnerDeps.keyOptional`. */
  keyOptional?: () => boolean;
  /** Card RS1: see `RunnerDeps.standbyRead`; and this node's name. */
  standbyRead?: RunnerDeps["standbyRead"];
  node?: () => string;
  sleep?: RunnerDeps["sleep"];
  /**
   * Card LN1: the pair of nodes over a source (`front_page.source_pair`): the store over the bridge's Firestore, whether this node holds an identity now,
   * and why a held one may not be used. Absent, no ask is made or answered.
   */
  pair?: { store: SourcePairStore; holds: (identity: string) => boolean; blocked: (identity: string) => boolean };
}

export class FrontPages {
  readonly #deps: FrontPagesDeps;
  readonly queue = new RunQueue();
  readonly #parts = new Map<string, PageParts>();
  #timers: NodeJS.Timeout[] = [];
  /** Card V6: pages whose publish at the start waits for this node to have their job, with the reason it was asked for. */
  readonly #owed = new Map<string, string>();
  #started = false;

  constructor(deps: FrontPagesDeps) {
    this.#deps = deps;
  }

  entries(): PageEntry[] {
    return pagesOf(this.#deps.config());
  }

  #entry(id: string): PageEntry | null {
    return this.entries().find((entry) => entry.id === id) ?? null;
  }

  /**
   * Card HB2: a run of the page whose job is `job-<job>` is going now (a hand-back of that job's hold waits for it). A page whose parts were never
   * made has no run; nothing is made here.
   */
  jobRunning(job: string): boolean {
    const parts = this.#parts.get(job === FRONT_PAGE_JOB ? FRONT : job);
    return parts !== undefined && parts.runner.status.running;
  }

  /** Card TS1: this node has taken the front page's job (its gate is open: held here, and the last holder's state read or waited for); true where no gate is wired. */
  frontJobOpen(): boolean {
    return !this.#deps.jobBlocked?.(pageJobName(FRONT));
  }

  /** Card HB4: a run of the job's page is going, a publish of it, or the one page made after it: handed back between them, the next holder restores a day that isn't published yet. */
  jobBusy(job: string): boolean {
    const parts = this.#parts.get(job === FRONT_PAGE_JOB ? FRONT : job);
    return this.jobRunning(job) || parts?.publisher.busy === true || parts?.onePage?.busy === true;
  }

  /** Card AR1: a run, a publish or a one-page make of any page is going now (the whole length of a run, between two sources too): the weekly reset of `anon` waits for it. */
  anyBusy(): boolean {
    for (const parts of this.#parts.values()) if (parts.runner.status.running || parts.publisher.busy === true || parts.onePage?.busy === true) return true;
    return false;
  }

  /** Card PA1: what keeps the AI from sorting the pages' stories now, from every page's runs of the last month; null while it sorts. */
  #sortingTrouble(): SortingTrouble | null {
    // The key was taken out of the settings: what it met is over, and the programs that sort now say themselves what they need.
    if (this.entries().every((entry) => entry.block.api_key === undefined)) return null;
    const { store } = this.#deps.registry;
    const now = (this.#deps.now ?? (() => new Date()))().getTime();
    const since = new Date(now - 30 * 86_400_000).toISOString();
    const runs = this.entries().filter((entry) => entry.block.enabled).flatMap((entry) => entry.block.sources.filter((s) => s.refuses_here !== true).map((s) => store.frontPageRunsSince(s.id, since)));
    return sortingOf(runs, now, store.lastGood().find((row) => row.kind === "page-model" && row.name === FRONT_AI)?.good_at ?? null).trouble;
  }

  /** A page's parts, made the first time it is asked for; null for a page the config does not have. */
  page(id: string): PageParts | null {
    return this.#entry(id) ? this.#make(id) : null;
  }

  /** The front page's parts, whether or not the config has its block: /api/front answers its 404 itself, as it did. */
  front(): PageParts {
    return this.#make(FRONT);
  }

  #make(id: string): PageParts {
    const made = this.#parts.get(id);
    if (made) return made;
    const { registry, secrets, root, writer, record } = this.#deps;
    const block = () => this.#entry(id)?.block ?? null;
    const files = new FrontPageFiles(pageDir(root, id));
    const store = pageStore(registry.store, id);
    const restorer: FrontPageRestorer = new FrontPageRestorer({
      store: registry.store,
      files,
      block,
      writer,
      record,
      pageId: id,
      neverPublished: (): boolean => publisher.publishedThrough() === null,
      ...(this.#deps.now ? { now: this.#deps.now } : {}),
    });
    const publisher: FrontPagePublisher = new FrontPagePublisher({
      restorer,
      page: { files, store, block },
      refusalNote: (source, run) => runner.refusalNote(source, run),
      writer,
      record,
      stateFile: join(pageDir(root, id), "published.json"),
      pageId: id,
      unfinished: () => runner.unfinishedDays(),
      sorting: () => {
        const trouble = this.#sortingTrouble();
        return trouble && olderWords(trouble);
      },
      slow: (unit, ms) => record({ level: "info", type: "front_page.slow_unit", msg: `${id === FRONT ? "" : `page ${id}: `}publish unit "${unit}" held the event loop ${ms} ms` }),
      pages: () => this.links(),
      ...(this.#deps.now ? { now: this.#deps.now } : {}),
    });
    const said = id === FRONT ? "" : ` of page ${id}`;
    const today = (): string => dayIn(block()?.timezone ?? ownZone(), (this.#deps.now ?? (() => new Date()))());
    // The one page is the front page's alone (ruled 24 November 2026, for now).
    const onePage =
      id === FRONT
        ? new OnePageEditor({
            registry,
            files,
            secrets,
            block,
            order: () => store.frontPageOrder(),
            ...(this.#deps.taste ? { taste: this.#deps.taste } : {}),
            ...(this.#deps.makeOnePage ? { make: this.#deps.makeOnePage } : {}),
            ...(this.#deps.sorter ? { sorter: this.#deps.sorter } : {}),
            ...(this.#deps.now ? { now: this.#deps.now } : {}),
            // Card PG2: not while what another node made is still to be restored, nor while a source it passed over is to be read here.
            // Card HB4: nor while the day is owed a source the other machine read (the restore's tries run for two hours, then it is made from what is there).
            ready: () => !restorer.pending() && restorer.owedDay() === null && !runner.readableWaiting(today()),
            capped: () => restorer.handedOverDay() === today(),
          })
        : undefined;
    restorer.onRestored = () => onePage?.restored();
    const runner = new FrontPageRunner({
      restorer,
      registry,
      files,
      secrets,
      block,
      queue: this.queue,
      page: id,
      ...(this.#deps.jobBlocked ? { jobBlocked: () => this.#deps.jobBlocked!(pageJobName(id)) } : {}),
      ...(this.#deps.identityBlocked ? { identityBlocked: this.#deps.identityBlocked } : {}),
      ...(this.#deps.keyOptional ? { keyOptional: this.#deps.keyOptional } : {}),
      ...(this.#deps.standbyRead ? { standbyRead: this.#deps.standbyRead } : {}),
      ...(this.#deps.node ? { node: this.#deps.node } : {}),
      ...(this.#deps.others ? { others: this.#deps.others } : {}),
      ...(this.#deps.sleep ? { sleep: this.#deps.sleep } : {}),
      ...(this.#deps.pair ? { pair: this.#asker(this.#deps.pair.store) } : {}),
      afterRun: (_day, whole) => {
        // Card V5: the mirror and the one page are the job's holder's, as at the start (`publishAll`) and at the tick.
        if (this.#deps.jobBlocked?.(pageJobName(id))) return;
        void publisher.publish(`after a run${said}`);
        // A whole-page run changed the pool: the one page is made again from it. A single source's re-read does not
        // (ruled 24 November 2026); POST …/one-page makes it again when wanted.
        if (onePage && whole) void onePage.build("after a run");
      },
      ...(this.#deps.capture ? { capture: this.#deps.capture } : {}),
      ...(this.#deps.organise ? { organise: this.#deps.organise } : {}),
      ...(this.#deps.sorter ? { sorter: this.#deps.sorter } : {}),
      ...(this.#deps.now ? { now: this.#deps.now } : {}),
    });
    const parts: PageParts = {
      files,
      runner,
      publisher,
      restorer,
      deps: {
        runner,
        files,
        store,
        block,
        queue: this.queue,
        pages: () => this.links(),
        sorting: () => {
          const trouble = this.#sortingTrouble();
          return trouble && pageSorting(trouble);
        },
        ...(onePage ? { onePage } : {}),
        ...(this.#deps.sorter ? { sorter: this.#deps.sorter, turnsADay: () => this.turnsADay() } : {}),
        ...(this.#deps.now ? { now: this.#deps.now } : {}),
      },
      ...(onePage ? { onePage } : {}),
    };
    this.#parts.set(id, parts);
    // A page made after the start (a reload added it) backfills as the others did, and its clock is ours.
    if (this.#started) void runner.start({ clock: false, abandon: false });
    return parts;
  }

  /** Card LN1: the asker of the pages, which asks only while the front page's block has `source_pair`. */
  #asker(store: SourcePairStore): SourceAsker {
    return new SourceAsker({
      store,
      node: () => this.#deps.node?.() ?? "this node",
      enabled: () => this.#entry(FRONT)?.block.source_pair === true,
      ...(this.#deps.now ? { now: () => this.#deps.now!().getTime() } : {}),
    });
  }

  #answerer: SourceAnswerer | null = null;

  /**
   * Card LN1: starts the listener for other nodes' asks. A page is answered by this node's runner of the same page (its own read, pacing and model call);
   * a source made here today is answered from its output.
   */
  startPair(): void {
    const pair = this.#deps.pair;
    if (!pair || this.#answerer) return;
    this.#answerer = new SourceAnswerer({
      store: pair.store,
      node: () => this.#deps.node?.() ?? "this node",
      enabled: () => this.#entry(FRONT)?.block.source_pair === true,
      page: (id) => this.#answerable(id),
      holds: pair.holds,
      blocked: pair.blocked,
      record: (event) => this.#deps.record(event),
      ...(this.#deps.now ? { now: () => this.#deps.now!().getTime() } : {}),
    });
    this.#answerer.start();
  }

  /** Card LN1: the listener's poll, for the tests. */
  pairPoll(): Promise<void> {
    return this.#answerer?.pollOnce() ?? Promise.resolve();
  }

  #answerable(id: string): AnswerablePage | null {
    if (!this.#entry(id)) return null;
    const parts = this.page(id)!;
    const store = this.#deps.registry.store;
    const output = (source: string, day: string) => {
      const run = store.latestFrontPageRun(source, day);
      const made = run?.state === "ok" ? parts.files.readOutput(day, source) : null;
      if (!made || made.model.startsWith("made on ")) return null;
      const capture = parts.files.readCapture(day, source);
      return { output: JSON.stringify(made), capturedAt: capture ? sortedFrom(made, capture) : made.generatedAt, model: made.model };
    };
    // Card LN1d (third round): what this node's own read of the source today came to, whatever its state: the one read a source and day is answered from.
    const attempt = (source: string, day: string): Exclude<MadeSource, { state: "unclaimed" }> | null => {
      const run = parts.runner.attemptOf(source, day);
      if (!run) return null;
      if (run.state === "ok") {
        const made = output(source, day);
        return made ? { state: "ok", ...made } : null;
      }
      if (run.state === "walled") return { state: "walled", reason: run.reason ?? "a wall" };
      if (run.state === "skipped") return { state: "refused", why: "no_model" };
      return run.state === "failed" ? { state: "failed", reason: run.reason ?? "failed" } : null;
    };
    return {
      block: () => this.#entry(id)?.block ?? null,
      cached: attempt,
      claimedAt: (askId) => parts.files.readClaims(this.#deps.now ? this.#deps.now().getTime() : Date.now())[askId] ?? null,
      noteClaim: (askId, at) => parts.files.noteClaim(askId, at),
      make: async (source, day, claim, open): Promise<MadeSource> => {
        const read = await parts.runner.readFor(source, claim, () => attempt(source, day) !== null, open);
        if (!read.claimed) return { state: "unclaimed" };
        if (!read.started) return { state: "failed", reason: "the page was not ready to read it" };
        const run = store.latestFrontPageRun(source, day);
        const made = output(source, day);
        if (run?.state === "ok" && made) return { state: "ok", ...made };
        if (run?.state === "walled") return { state: "walled", reason: run.reason ?? "a wall" };
        if (run?.state === "skipped") return { state: "refused", why: "no_model" };
        return { state: "failed", reason: run?.reason ?? "no run row" };
      },
    };
  }

  /** Card NU8: the sorting turns of a day, for what the page asks: one a source of every page that is on, and one for the page across them. */
  turnsADay(): number {
    return this.entries().reduce((n, { id, block }) => n + (block.enabled ? block.sources.filter((s) => s.refuses_here !== true).length + (id === FRONT ? 1 : 0) : 0), 0);
  }

  /** Every page as each page's answers list them, the front page first: { id, label, path }. */
  links(): { id: string; label: string; path: string }[] {
    return this.entries().map((entry) => ({ id: entry.id, label: entry.label, path: entry.path }));
  }

  /** GET /api/pages: every page, the front page first. */
  list(): PageSummary[] {
    return this.entries().map((entry) => {
      const status = this.page(entry.id)?.runner.status;
      return {
        id: entry.id,
        path: entry.path,
        label: entry.label,
        enabled: entry.block.enabled,
        hour: entry.block.hour,
        timezone: entry.block.timezone,
        sources: entry.block.sources.map((source) => source.id),
        running: status?.running ?? false,
        queued: status?.queued ?? false,
      };
    });
  }

  /** The minute's tick, every page in order: each that is due queues behind those before it. */
  async tick(): Promise<string[]> {
    this.#payOwed();
    const due: string[] = [];
    for (const entry of this.entries()) {
      // Card PR1: a publish that failed is tried again by the machine that has the page's job; after a take-over not before what the other one made has been read in.
      const parts = this.#parts.get(entry.id);
      if (parts?.publisher.owed() && !this.#deps.jobBlocked?.(pageJobName(entry.id)) && !parts.restorer.pending()) void parts.publisher.tryOwed();
      if (await this.page(entry.id)?.runner.tick()) due.push(entry.id);
    }
    // A page taken out of the config is asked nothing any more; its runner takes its row off the dashboard (card HB4).
    for (const [id, parts] of this.#parts) if (!this.entries().some((entry) => entry.id === id)) await parts.runner.tick();
    // The one page, once a day when today has outputs and none was made (a daemon started after the run).
    const front = this.#parts.get(FRONT);
    if (front?.onePage && !this.#deps.jobBlocked?.(pageJobName(FRONT))) {
      const status = front.runner.status;
      if (front.onePage.due(status.running || Boolean(status.queued) || this.queue.busy)) due.push("one-page");
    }
    return due;
  }

  /**
   * Card V6: a start's publish that was held back, made once this node has the page's job: after a restart the hold comes a moment later than the
   * start does. Only where this node has published the page before; one that never has would write its own old days over the holder's newer ones.
   */
  #payOwed(): void {
    for (const [id, why] of [...this.#owed]) {
      if (this.#deps.jobBlocked?.(pageJobName(id))) continue;
      this.#owed.delete(id);
      const publisher = this.entries().some((entry) => entry.id === id) ? this.page(id)?.publisher : undefined;
      if (publisher && publisher.publishedThrough() !== null) void publisher.publish(`${why}, held back until this node had the job${id === FRONT ? "" : `, page ${id}`}`);
    }
  }

  /** The start's catch-up, every page in order. */
  async catchUp(): Promise<string[]> {
    const due: string[] = [];
    for (const entry of this.entries()) {
      if (await this.page(entry.id)?.runner.catchUp()) due.push(entry.id);
    }
    return due;
  }

  /**
   * Abandoned rows closed once, for every page; each page backfilled; the
   * catch-up after its delay and a tick a minute. What each page's backfill did,
   * by page, for the log.
   */
  async start(): Promise<Record<string, Backfilled>> {
    this.#deps.registry.store.abandonFrontPageRuns((this.#deps.now ?? (() => new Date()))().toISOString());
    const backfilled: Record<string, Backfilled> = {};
    // Card S1d: `#started` is set after the loop, not before: a page made by `page()` inside it would otherwise start its own runner in `#make` and
    // be started again here (every start walked a page made in the loop twice).
    for (const entry of this.entries()) {
      const parts = this.page(entry.id);
      if (parts) backfilled[entry.id] = await parts.runner.start({ clock: false, abandon: false });
    }
    this.#started = true;
    const catchUp = setTimeout(() => void this.catchUp(), CATCH_UP_DELAY_MS);
    const tick = setInterval(() => void this.tick(), TICK_MS);
    catchUp.unref?.();
    tick.unref?.();
    this.#timers.push(catchUp, tick);
    return backfilled;
  }

  /** Publish every page's mirror: at start, for anything not yet published. */
  publishAll(why: string, timed?: <T>(name: string, run: () => Promise<T>) => Promise<T>): void {
    for (const entry of this.entries()) {
      // Card J1a: the mirror is written by the node that holds the page's job, not by a standby.
      if (this.#deps.jobBlocked?.(pageJobName(entry.id))) {
        this.#owed.set(entry.id, why);
        continue;
      }
      this.#owed.delete(entry.id);
      const said = entry.id === FRONT ? why : `${why}, page ${entry.id}`;
      const publisher = this.page(entry.id)?.publisher;
      if (!publisher) continue;
      // Card S1: a start says how long each page's publish took, from the call to its settling.
      void (timed ? timed(`front page publish (${entry.id})`, () => publisher.publish(said)) : publisher.publish(said));
    }
  }

  stop(): void {
    this.#answerer?.stop();
    this.#answerer = null;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    for (const parts of this.#parts.values()) parts.runner.stop();
  }
}
