/**
 * Card AB1d (contract proposals/ia-borrow.md): the loan lifecycle against a fake reader. The fake is "the Archive" (whether a loan is open) and the page
 * a reader shows of it (it shows a loan only after a reload unless `live`, as the real page does). Nothing here reaches a page or archive.org.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { acquireAll, Pacer, PacedError, HeldElsewhereError } from "../src/policy/pacing.ts";
import { IArchiveBudget, IArchiveStopped, makeIaBorrowRoute, parseIaBorrowRequest, type IaBorrowRequest } from "../src/iarchive/index.ts";
import { storeLoanLedger } from "../src/iarchive/ledger.ts";
import { ANSWER_WRITE_MS, DEADLINE_MARGIN_MS, HELD_MS, HOUR_MS, IaBorrowRunner, LAPSE_GRACE_MS, LAST_LEAF_MS, MARGIN_MS, MAX_ANSWER_BYTES, MAX_STOP_PASSES, QUEUED_READ_MS, RETURN_MS, START_BEFORE_DEADLINE_MS, SWEEP_EVERY_MS, SWEEP_WAKES, type BudgetLike, type IaBorrowContext, type IdentityRefusal, type LifecycleDeps, type MetadataVerdict, type Reader } from "../src/iarchive/lifecycle.ts";
import { type Control } from "../src/iarchive/loan.ts";
import { reachVerdict } from "../src/iarchive/probe.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

/** The answer's fixed part as the runner measures it (every field, `next` and `heldUntil` at their longest), for tests that set a byte bound. */
const skeletonBytes = (why = "a test") =>
  Buffer.byteLength(JSON.stringify({ ok: true, item: "bwb_ITEM", lent: true, loan: { taken: new Date(0).toISOString(), returned: new Date(0).toISOString(), kind: "1h", heldUntil: new Date(0).toISOString() }, pages: [], hits: [], why, next: 9_999_999 }));
const PLANT = "ZEBRAFISH-7731 the lantern keeper counted nine stairs before the tide";
const control = (label: string, n: number): Control => ({ label, where: "actions", x: 10 + n, y: 20, disabled: false });
// The label as measured on the live page (runs 5 and 7): the bare "Borrow", which opens the one-hour loan; no code or fake relies on the longer wording alone.
const BORROW = control("Borrow", 1);
const RETURN = control("Return now", 2);
// Measured, run 7: button id `timer-counter`, class `hide`, text "0:59 - 3518 0:59 minutes left" (the timer-countdown element itself had empty text).
const TIMER_OK = [{ tag: "button", id: "timer-counter", class: "hide", text: "0:59 - 3518 0:59 minutes left" }];

/** The Archive's side: which items are on loan. */
class Archive {
  loaned = new Set<string>();
  /** When each loan ends (epoch ms), as its timer would say; absent for a loan the test only added to `loaned`. */
  ends = new Map<string, number>();
  clock: { now: number } | null = null;
  /** A return press that does nothing (a stuck page). */
  stuck = false;
}

class FakeReader implements Reader {
  shownLoaned = false;
  opened: string | null = null;
  reloads = 0;
  clicks: string[] = [];
  closed = 0;
  leafCalls: number[] = [];
  refuse: ((label: string) => boolean) | null = null;
  signedIn: "signed_in" | "signed_out" | "unknown" = "signed_in";
  timerOf: () => unknown = () => {
    const end = this.opened ? this.archive.ends.get(this.opened) : undefined;
    if (end === undefined || !this.archive.clock) return TIMER_OK;
    const left = Math.max(1, Math.round((end - this.archive.clock.now) / 1000));
    return [{ tag: "button", id: "timer-counter", class: "hide", text: `0:59 - ${left} 0:59 minutes left` }];
  };
  leafOf: (leaf: number) => { text: string; via: "layer" | "ocr" } | null = (leaf) => ({ text: `${PLANT} (leaf ${leaf})`, via: "layer" });
  searchOf: () => { status: number; body: string } = () => ({ status: 200, body: JSON.stringify({ q: "x", indexed: true, matches: [{ text: `a {{{lantern}}} keeper. ${PLANT}`, par: [{ page: 7 }] }] }) });
  throwOnLeaf: (leaf: number) => boolean = () => false;
  readonly archive: Archive;
  readonly opts: { live?: boolean; leaves?: number | null };
  constructor(archive: Archive, opts: { live?: boolean; leaves?: number | null } = {}) {
    this.archive = archive;
    this.opts = opts;
  }
  #sync() {
    this.shownLoaned = this.opened !== null && this.archive.loaned.has(this.opened);
  }
  async open(item: string) {
    this.opened = item;
    this.#sync();
    return { signedIn: this.signedIn };
  }
  async controls(): Promise<Control[]> {
    return this.shownLoaned ? [RETURN] : [BORROW];
  }
  async click(point: { x: number; y: number; label: string }) {
    if (this.refuse?.(point.label)) return false;
    this.clicks.push(point.label);
    const item = this.opened!;
    if (point.label === BORROW.label) {
      this.archive.loaned.add(item);
      if (this.archive.clock) this.archive.ends.set(item, this.archive.clock.now + 3_518_000);
    }
    else if (point.label === RETURN.label && !this.archive.stuck) this.archive.loaned.delete(item);
    if (this.opts.live) this.#sync();
  }
  async timer() {
    return this.timerOf();
  }
  async reload() {
    this.reloads += 1;
    this.#sync();
  }
  /** The reader's place: it holds the containers around it, as probe 9's did (place n9, containers 7..12). */
  pos = 2;
  flips: string[] = [];
  flipRefused = false;
  flipStuck = false;
  flipCost = 0;
  clock: { now: number } | null = null;
  get #last() {
    return (this.opts.leaves ?? 40) - 1;
  }
  async place() {
    const held: number[] = [];
    for (let n = this.pos - 2; n <= this.pos + 3; n++) if (n >= 0 && n <= this.#last) held.push(n);
    return { index: this.pos, held };
  }
  async flip(direction: "next" | "prev") {
    if (this.flipRefused) return false;
    this.flips.push(direction);
    if (this.clock) this.clock.now += this.flipCost;
    if (this.flipStuck) return true;
    const to = this.pos + (direction === "next" ? 2 : -2);
    if (to >= 0 && to <= this.#last) this.pos = to;
    return true;
  }
  async read(leaf: number) {
    this.leafCalls.push(leaf);
    if (this.throwOnLeaf(leaf)) throw new Error(`reader failed on: ${PLANT}`);
    return this.leafOf(leaf);
  }
  async search() {
    return this.searchOf();
  }
  close() {
    this.closed += 1;
  }
}

class FakeBudget implements BudgetLike {
  calls: Array<{ kind: string; ignoreStop: boolean }> = [];
  stopped = false;
  failOn: ((n: number, kind: string) => Error | null) | null = null;
  async step(kind: "loan" | "page", _max?: number, options: { ignoreStop?: boolean } = {}) {
    const ignoreStop = options.ignoreStop === true;
    // A scripted failure models the budget refusing: a step that ignores the stop (a request's own return) is not refused by it.
    const failure = ignoreStop ? null : this.failOn?.(this.calls.length, kind);
    if (failure) throw failure;
    if (this.stopped && !ignoreStop) throw new IArchiveStopped(Date.now() + 3_600_000, "a stop");
    this.calls.push({ kind, ignoreStop });
    return 0;
  }
  count(kind: string) {
    return this.calls.filter((c) => c.kind === kind).length;
  }
}

interface Rig {
  runner: IaBorrowRunner;
  store: Store;
  archive: Archive;
  budget: FakeBudget;
  readers: FakeReader[];
  events: Array<{ level: string; type: string; msg: string }>;
  clock: { now: number };
  scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }>;
  stop: { until: number };
  limited: number;
  setup: (reader: FakeReader) => void;
  metadata: { verdict: MetadataVerdict; imagecount: number | null };
  refusal: { now: IdentityRefusal | null };
  viewBusy: { seconds: number };
  rows: () => ReturnType<Store["iaLoans"]>;
  /** Card SI1: the `since` of each visit whose page showed the profile signed in. */
  signedInSeen: number[];
}

const START = new Date(2026, 11, 22, 12, 0, 0).getTime();

function rig(opts: { live?: boolean; leaves?: number | null; maxAnswerBytes?: number; store?: Store; archive?: Archive; clock?: { now: number } } = {}): Rig {
  const store = opts.store ?? new Store(":memory:");
  const archive = opts.archive ?? new Archive();
  const budget = new FakeBudget();
  const readers: FakeReader[] = [];
  const events: Rig["events"] = [];
  const clock = opts.clock ?? { now: START };
  archive.clock = clock;
  const scheduled: Rig["scheduled"] = [];
  const stop = { until: 0 };
  const metadata = { verdict: "restricted" as MetadataVerdict, imagecount: opts.leaves === undefined ? 40 : opts.leaves };
  const refusal = { now: null as IdentityRefusal | null };
  const viewBusy = { seconds: 0 };
  const signedInSeen: number[] = [];
  const state = { limited: 0, setup: (_: FakeReader) => {} };
  const deps: LifecycleDeps = {
    reader: () => {
      const reader = new FakeReader(archive, { live: opts.live ?? true, leaves: opts.leaves });
      state.setup(reader);
      readers.push(reader);
      return reader;
    },
    budget,
    ledger: storeLoanLedger(store),
    metadata: async () => ({ verdict: metadata.verdict, imagecount: metadata.imagecount }),
    identityRefusal: () => refusal.now,
    viewBusySeconds: () => viewBusy.seconds,
    stoppedUntil: () => (stop.until > clock.now ? stop.until : 0),
    onRateLimited: () => void (state.limited += 1),
    record: (event) => void events.push(event),
    signedInSeen: (since) => void signedInSeen.push(since),
    now: () => clock.now,
    sleep: async (ms) => void (clock.now += ms),
    schedule: (fn, ms) => {
      const entry = { fn, ms, cancelled: false };
      scheduled.push(entry);
      return () => void (entry.cancelled = true);
    },
    ...(opts.maxAnswerBytes ? { maxAnswerBytes: opts.maxAnswerBytes } : {}),
  };
  const runner = new IaBorrowRunner(deps);
  return {
    runner, store, archive, budget, readers, events, clock, scheduled, stop,
    get limited() { return state.limited; },
    set setup(fn: (reader: FakeReader) => void) { state.setup = fn; },
    metadata,
    refusal,
    viewBusy,
    signedInSeen,
    rows: () => store.iaLoans(),
  } as unknown as Rig;
}

const ask = (over: Partial<IaBorrowRequest> = {}): IaBorrowRequest => ({ item: "bwb_ITEM", pages: [0, 1, 2], why: "a test", ...over });
const ok = (answer: unknown) => answer as Extract<Awaited<ReturnType<IaBorrowRunner["run"]>>, { ok: true }>;
const err = (answer: unknown) => (answer as { ok: false; error: { code: string; detail?: string; retryAfterSec?: number; message: string } }).error;

describe("a request, in order", () => {
  it("reads the pages and returns the loan: the answer's shape, the counts, the ledger", async () => {
    const r = rig();
    const answer = ok(await r.runner.run(ask(), "req-1"));
    expect(answer).toMatchObject({ ok: true, item: "bwb_ITEM", lent: true, why: "a test", loan: { kind: "1h" } });
    expect(typeof answer.loan.returned).toBe("string");
    expect(answer.loan).not.toHaveProperty("heldUntil");
    expect(answer.pages.map((p) => [p.n, p.via, p.lent])).toEqual([[0, "layer", true], [1, "layer", true], [2, "layer", true]]);
    expect(answer).not.toHaveProperty("next");
    expect(r.archive.loaned.size).toBe(0);
    // open, the loan, three leaves, the one reload that confirms the return
    // open, the loan, the return's click and the one reload that confirms it: the three leaves were all held by the reader, so no flip and no step
    expect(r.budget.calls.map((c) => c.kind)).toEqual(["page", "loan", "page", "page"]);
    expect(r.readers[0]!.flips).toEqual([]);
    expect(r.rows()).toMatchObject([{ item: "bwb_ITEM", request: "req-1", state: "returned" }]);
    expect(r.readers[0]!.closed).toBe(1);
  });

  it("a stale page (the label does not change until a reload) still borrows and returns, and confirms the return only after a reload (run 5)", async () => {
    const r = rig({ live: false });
    const answer = ok(await r.runner.run(ask({ pages: [0] }), "req-1"));
    expect(typeof answer.loan.returned).toBe("string");
    expect(r.archive.loaned.size).toBe(0);
    expect(r.readers[0]!.reloads).toBeGreaterThanOrEqual(2);
    expect(r.readers[0]!.clicks).toEqual(["Borrow", "Return now"]);
  });

  it("answers open_item for an item that is not restricted, with no page, no step and no row", async () => {
    const r = rig();
    r.metadata.verdict = "open";
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "open_item" });
    r.metadata.verdict = "missing";
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "bad_request" });
    r.metadata.verdict = "unreadable";
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "upstream", detail: "metadata" });
    expect(r.readers).toEqual([]);
    expect(r.budget.calls).toEqual([]);
    expect(r.rows()).toEqual([]);
  });

  it("not signed in: not_signed_in, no loan step, no row, the page closed", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.signedIn = "signed_out");
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "not_signed_in" });
    expect(r.budget.count("loan")).toBe(0);
    expect(r.rows()).toEqual([]);
    expect(r.readers[0]!.closed).toBe(1);
    expect(r.events.map((e) => e.type)).toContain("ia_borrow.not_signed_in");
  });

  // Card SI1: the page that shows the profile signed in is the proof a `login` card of the profile is closed on; nothing is said where it does not.
  it("a page that shows the profile signed in tells the daemon once, with the time the visit began; a signed-out page tells it nothing", async () => {
    const r = rig();
    ok(await r.runner.run(ask(), "req-1"));
    expect(r.signedInSeen).toEqual([START]);
    const out = rig();
    out.setup = (reader) => void (reader.signedIn = "signed_out");
    await out.runner.run(ask(), "req");
    expect(out.signedInSeen).toEqual([]);
    const unknown = rig();
    unknown.setup = (reader) => void (reader.signedIn = "unknown");
    await unknown.runner.run(ask(), "req");
    expect(unknown.signedInSeen).toEqual([]);
  });

  it("an open loan that is not ours is left alone: no_copy / already_open, no click, no loan step, no return", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_ITEM");
    r.setup = (reader) => void (reader.shownLoaned = true);
    const failed = err(await r.runner.run(ask(), "req"));
    expect(failed).toMatchObject({ code: "no_copy", detail: "already_open" });
    expect(r.readers[0]!.clicks).toEqual([]);
    expect(r.budget.count("loan")).toBe(0);
    expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
    expect(r.rows()).toEqual([]);
  });

  it("no 1-hour control: no_copy, no loan step, no row", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.controls = async () => [control("Join waitlist", 5)]);
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "no_copy" });
    expect(r.budget.count("loan")).toBe(0);
    expect(r.rows()).toEqual([]);
  });

  it("a timer that is unreadable, or over an hour, is no work: the loan is returned at once, loan_not_an_hour, no page read", async () => {
    for (const timer of [[], [{ text: "1:30 minutes left" }], [{ text: "nothing" }], [{ text: "0:59 - 7200 2:00 minutes left" }]]) {
      const r = rig();
      r.setup = (reader) => void (reader.timerOf = () => timer);
      expect(err(await r.runner.run(ask(), "req")), JSON.stringify(timer)).toMatchObject({ code: "no_copy", detail: "loan_not_an_hour" });
      expect(r.readers[0]!.leafCalls).toEqual([]);
      expect(r.archive.loaned.size).toBe(0);
      expect(r.rows()).toMatchObject([{ state: "returned" }]);
    }
  });

  it("a control that cannot be reached is not clicked, no loan is claimed, and the row is a clean end (the loan step was taken before the click)", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.refuse = () => true);
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "upstream", detail: "not_reachable" });
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ state: "not_taken" }]);
    expect(r.readers[0]!.reloads).toBe(0);
  });

  it("a search answers with hits, and a 200 with an error is upstream, never an empty success; a 429 stops the budget", async () => {
    let r = rig();
    const hit = ok(await r.runner.run({ item: "bwb_ITEM", search: "lantern", why: "w" }, "req"));
    expect(hit.hits).toEqual([{ page: 7, snippet: expect.stringContaining("lantern") }]);
    expect(hit.pages).toEqual([]);
    // open, the loan, the search, the return's click and its reload
    expect(r.budget.calls.map((c) => c.kind)).toEqual(["page", "loan", "page", "page", "page"]);
    r = rig();
    r.setup = (reader) => void (reader.searchOf = () => ({ status: 200, body: JSON.stringify({ error: `Traceback: ${PLANT}`, matches: [] }) }));
    const failed = err(await r.runner.run({ item: "bwb_ITEM", search: "x", why: "w" }, "req"));
    expect(failed).toMatchObject({ code: "upstream", detail: "search_failed" });
    expect(failed.message).not.toContain("ZEBRAFISH");
    expect(r.archive.loaned.size).toBe(0);
    r = rig();
    r.setup = (reader) => void (reader.searchOf = () => ({ status: 429, body: "" }));
    expect(err(await r.runner.run({ item: "bwb_ITEM", search: "x", why: "w" }, "req"))).toMatchObject({ code: "home_archive_stopped" });
    expect(r.limited).toBe(1);
    expect(r.archive.loaned.size).toBe(0);
  });

  it("pages: \"all\" reads every leaf the item says it has, and says so when it does not know", async () => {
    const r = rig({ leaves: 4 });
    expect(ok(await r.runner.run(ask({ pages: "all" }), "req")).pages.map((p) => p.n)).toEqual([0, 1, 2, 3]);
  });

  it("the leaf count is the metadata's imagecount, checked before any loan: a book that cannot be counted is never borrowed", async () => {
    for (const imagecount of [null, 0, -3, 2.5, Number.NaN]) {
      const r = rig();
      r.metadata.imagecount = imagecount;
      expect(err(await r.runner.run(ask({ pages: "all" }), "req")), String(imagecount)).toMatchObject({ code: "upstream", detail: "leaf_count_unknown" });
      expect(r.readers).toEqual([]);
      expect(r.budget.calls).toEqual([]);
      expect(r.rows()).toEqual([]);
    }
    // explicit leaves do not need a count
    const r = rig();
    r.metadata.imagecount = null;
    expect(ok(await r.runner.run(ask({ pages: [0] }), "req")).pages).toHaveLength(1);
  });

  it("a request is one at a time: a second is no_copy / busy with retryAfterSec", async () => {
    const r = rig();
    let release = () => {};
    r.setup = (reader) => void (reader.read = () => new Promise((resolve) => { release = () => resolve({ text: "x", via: "layer" }); }));
    const first = r.runner.run(ask({ pages: [0] }), "a");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(err(await r.runner.run(ask(), "b"))).toMatchObject({ code: "no_copy", detail: "busy", retryAfterSec: 30 });
    release();
    expect(ok(await first).ok).toBe(true);
  });

  it("the 60 s between loans, or the day's figure, is no_copy with retryAfterSec; the Archive's stop is home_archive_stopped", async () => {
    let r = rig();
    r.budget.failOn = (_n, kind) => (kind === "loan" ? new PacedError(new Date(Date.now() + 40_000).toISOString(), 40_000, "iarchive loan") : null);
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "no_copy", detail: "busy", retryAfterSec: 40 });
    expect(r.rows()).toEqual([]);
    r = rig();
    r.budget.failOn = (_n, kind) => (kind === "loan" ? new PacedError(new Date(Date.now() + 20 * HOUR_MS).toISOString(), 20 * HOUR_MS, "iarchive loan") : null);
    const spent = err(await r.runner.run(ask(), "req"));
    expect(spent.code).toBe("no_copy");
    expect(spent).not.toHaveProperty("detail");
    r = rig();
    r.budget.stopped = true;
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code: "home_archive_stopped" });
    expect(r.rows()).toEqual([]);
  });
});

describe("the return, on every exit", () => {
  it("a body that throws returns the loan and answers a named error whose words are not the reader's", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.throwOnLeaf = (leaf) => leaf === 1);
    const failed = err(await r.runner.run(ask(), "req"));
    expect(failed).toMatchObject({ code: "upstream", detail: "reader" });
    expect(JSON.stringify(failed)).not.toContain("ZEBRAFISH");
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ state: "returned" }]);
  });

  it("a cancel returns the loan and answers timeout", async () => {
    const r = rig();
    const controller = new AbortController();
    r.setup = (reader) => void (reader.leafOf = (leaf) => { if (leaf === 0) controller.abort(); return { text: "x", via: "layer" }; });
    expect(err(await r.runner.run(ask(), "req", controller.signal))).toMatchObject({ code: "timeout" });
    expect(r.archive.loaned.size).toBe(0);
  });

  it("a stop in the middle ends the request and the loan is still returned: its own click and the one reload that confirms it, past the stop, in one round", async () => {
    const r = rig();
    // the stop lands during the body (a 429 on a page), not before the loan
    r.budget.failOn = (_n, kind) => {
      if (kind !== "page" || r.readers[0]?.leafCalls.length !== 1) return null;
      r.stop.until = START + 10 * HOUR_MS;
      return new IArchiveStopped(Date.now() + 3_600_000, "a stop");
    };
    r.archive.loaned.clear();
    // leaf 0 is held; leaf 20 needs flips, and the first of them is refused by the stop
    const failed = err(await r.runner.run(ask({ pages: [0, 20] }), "req"));
    expect(failed).toMatchObject({ code: "home_archive_stopped" });
    expect(r.readers[0]!.leafCalls).toEqual([0]);
    expect(r.archive.loaned.size).toBe(0);
    // the return's click and the reload that confirms it: two steps, one round
    const returning = r.budget.calls.filter((c) => c.ignoreStop);
    expect(returning).toHaveLength(2);
    expect(r.readers[0]!.reloads).toBe(1);
    expect(r.rows()).toMatchObject([{ state: "returned" }]);
  });

  it("after a stop the request's own return is one round, not three, even when it cannot be confirmed (the sweep takes it from there)", async () => {
    const r = rig();
    r.budget.failOn = (_n, kind) => {
      if (kind !== "page" || r.readers[0]?.leafCalls.length !== 1) return null;
      r.stop.until = START + 10 * HOUR_MS;
      r.archive.stuck = true;
      return new IArchiveStopped(Date.now() + 3_600_000, "a stop");
    };
    expect(err(await r.runner.run(ask({ pages: [0, 20] }), "req"))).toMatchObject({ code: "home_archive_stopped" });
    expect(r.readers[0]!.reloads).toBe(1);
    expect(r.budget.calls.filter((c) => c.ignoreStop)).toHaveLength(2);
    expect(r.rows()).toMatchObject([{ state: "unconfirmed", loud: true }]);
  });

  it("a search's hits are cut at the answer's bytes, and the first hit is always kept", async () => {
    const r = rig({ maxAnswerBytes: 120 });
    const matches = Array.from({ length: 6 }, (_, i) => ({ text: `a {{{lantern}}} number ${i}`, par: [{ page: i }] }));
    r.setup = (reader) => void (reader.searchOf = () => ({ status: 200, body: JSON.stringify({ q: "x", indexed: true, matches }) }));
    const answer = ok(await r.runner.run({ item: "bwb_ITEM", search: "lantern", why: "w" }, "req"));
    expect(answer.hits.length).toBeGreaterThanOrEqual(1);
    expect(answer.hits.length).toBeLessThan(6);
  });

  it("a return that cannot be confirmed leaves the answer ok with returned false and no heldUntil, the row unconfirmed, one loud event", async () => {
    const r = rig();
    r.archive.stuck = true;
    const answer = ok(await r.runner.run(ask({ pages: [0] }), "req"));
    expect(answer.loan.returned).toBe(false);
    expect(answer.loan).not.toHaveProperty("heldUntil");
    expect(answer.pages).toHaveLength(1);
    expect(r.rows()).toMatchObject([{ state: "unconfirmed", loud: true }]);
    expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toHaveLength(1);
  });
});

describe("moving by flips (probe 9: a flip is two leaves and no page load; a leaf opened by its address did not move the reader)", () => {
  it("a far leaf costs one page step a flip, two leaves a flip, and only held leaves are read", async () => {
    const r = rig();
    const answer = ok(await r.runner.run(ask({ pages: [11] }), "req"));
    // the reader starts at place 2 holding 0..5: 11 needs 3 flips (place 8 holds 6..11)
    expect(r.readers[0]!.flips).toEqual(["next", "next", "next"]);
    expect(r.budget.calls.map((c) => c.kind)).toEqual(["page", "loan", "page", "page", "page", "page", "page"]);
    expect(answer.pages.map((p) => p.n)).toEqual([11]);
    expect(r.readers[0]!.leafCalls).toEqual([11]);
  });

  it("goes backwards by flips as well, and reads the leaves in the order asked", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.pos = 20);
    const answer = ok(await r.runner.run(ask({ pages: [1, 2] }), "req"));
    expect(r.readers[0]!.flips.every((f) => f === "prev")).toBe(true);
    expect(r.readers[0]!.flips).toHaveLength(9);
    expect(answer.pages.map((p) => p.n)).toEqual([1, 2]);
  });

  it("a flip that does not move the place stops with next and does not loop; the loan is returned, not held", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.flipStuck = true);
    const answer = ok(await r.runner.run(ask({ pages: [1, 30] }), "req"));
    expect(answer.pages.map((p) => p.n)).toEqual([1]);
    expect(answer.next).toBe(30);
    expect(r.readers[0]!.flips).toEqual(["next"]);
    expect(answer.loan).not.toHaveProperty("heldUntil");
    expect(typeof answer.loan.returned).toBe("string");
    expect(r.archive.loaned.size).toBe(0);
    expect(r.runner.holding).toBe(false);
  });

  it("the end of the book is the same stop; nothing read is an upstream error, not an empty ok with the leaf asked for as next", async () => {
    let r = rig({ leaves: 10 });
    const partial = ok(await r.runner.run(ask({ pages: [8, 12] }), "req"));
    expect(partial.pages.map((p) => p.n)).toEqual([8]);
    expect(partial.next).toBe(12);
    r = rig();
    r.setup = (reader) => void (reader.flipStuck = true);
    expect(err(await r.runner.run(ask({ pages: [30] }), "req"))).toMatchObject({ code: "upstream", detail: "flip_stuck" });
    expect(r.archive.loaned.size).toBe(0);
  });

  it("a flip control that cannot be reached is not clicked, and ends the same way", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.flipRefused = true);
    expect(err(await r.runner.run(ask({ pages: [30] }), "req"))).toMatchObject({ code: "upstream", detail: "flip_stuck" });
    expect(r.readers[0]!.flips).toEqual([]);
    expect(r.archive.loaned.size).toBe(0);
  });

  it("a far first leaf that cannot be reached inside the hour less five minutes is a timeout / too_far with the loan returned", async () => {
    const r = rig({ leaves: 400 });
    r.setup = (reader) => { reader.clock = r.clock; reader.flipCost = 5 * 60_000; };
    expect(err(await r.runner.run(ask({ pages: [380] }), "req"))).toMatchObject({ code: "timeout", detail: "too_far" });
    expect(r.readers[0]!.flips.length).toBeLessThanOrEqual(11);
    expect(r.archive.loaned.size).toBe(0);
  });

  it("a whole book is about half as many flips as leaves, each one counted at the page gap", async () => {
    const r = rig({ leaves: 40, maxAnswerBytes: 10_000_000 });
    const answer = ok(await r.runner.run(ask({ pages: "all" }), "req"));
    expect(answer.pages).toHaveLength(40);
    expect(r.readers[0]!.flips).toHaveLength(17);
    expect(r.budget.count("page")).toBe(1 + 17 + 2);
  });
});

describe("his live view (AB1f1: a new request waits, a loan held carries on)", () => {
  it("a new request with his view in use answers no_copy / busy with retryAfterSec before anything is read, opened or counted", async () => {
    const r = rig();
    r.viewBusy.seconds = 120;
    const answer = await r.runner.run(ask(), "req");
    expect(err(answer)).toMatchObject({ code: "no_copy", detail: "busy", retryAfterSec: 120 });
    expect(r.readers).toHaveLength(0);
    expect(r.budget.count("loan")).toBe(0);
    expect(r.budget.count("page")).toBe(0);
    expect(r.rows()).toEqual([]);
    expect(r.archive.loaned.size).toBe(0);
    // the view closes: the same request goes through
    r.viewBusy.seconds = 0;
    expect(ok(await r.runner.run(ask(), "req-2")).pages).toHaveLength(3);
  });

  it("a continuation, and a loan already held, carry on and return it while his view is in use", async () => {
    const r = rig({ maxAnswerBytes: skeletonBytes() + Buffer.byteLength(JSON.stringify({ n: 0, text: `${PLANT} (leaf 0)`, via: "layer", lent: true })) * 2 + 4 });
    const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
    expect(first.next).toBeDefined();
    r.viewBusy.seconds = 120;
    const second = ok(await r.runner.run(ask({ pages: [first.next!, first.next! + 1] }), "req-2"));
    expect(second.pages[0]!.n).toBe(first.next);
    expect(r.budget.count("loan")).toBe(1);
    // a new request for another item is refused, and the held loan is not touched by it
    const other = await r.runner.run(ask({ item: "bwb_OTHER" }), "req-3");
    expect(err(other)).toMatchObject({ code: "no_copy", detail: "busy" });
  });

  it("viewBusySeconds is a required dependency: no default, no optional call", () => {
    const source = readFileSync(new URL("../src/iarchive/lifecycle.ts", import.meta.url), "utf8");
    expect(source).toMatch(/^\s+viewBusySeconds: \(\) => number;$/m);
    expect(source).not.toMatch(/viewBusySeconds\?\./);
  });
});

describe("AB1f2 (8): the sweep and the ten-minute return wait while his live view has recent input", () => {
  const small = () => skeletonBytes() + Buffer.byteLength(JSON.stringify({ n: 0, text: `${PLANT} (leaf 0)`, via: "layer", lent: true })) * 2 + 4;

  it("a sweep skips the row: nothing opened, no wake spent, not loud; when his view is quiet the next sweep returns the loan with all its wakes", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - 60_000, r.clock.now - 60_000 + HOUR_MS);
    r.archive.ends.set("bwb_LEFT", r.clock.now - 60_000 + HOUR_MS);
    r.viewBusy.seconds = 120;
    for (let n = 0; n < 6; n++) {
      await r.runner.sweep();
      r.clock.now += SWEEP_EVERY_MS;
    }
    expect(r.readers).toEqual([]);
    expect(r.budget.calls).toEqual([]);
    expect(r.rows()).toMatchObject([{ state: "open", wakes: 0, lastWake: 0, loud: false }]);
    expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toEqual([]);
    r.viewBusy.seconds = 0;
    await r.runner.sweep();
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ state: "returned", wakes: 1 }]);
  });

  it("the hour's lapse is the bound: a view that stays in use does not keep the row open past it", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - 60_000, r.clock.now - 60_000 + HOUR_MS);
    r.viewBusy.seconds = 120;
    await r.runner.sweep();
    r.clock.now += HOUR_MS + LAPSE_GRACE_MS;
    await r.runner.sweep();
    expect(r.rows()).toMatchObject([{ state: "lapsed", wakes: 0 }]);
    expect(r.readers).toEqual([]);
  });

  it("the ten-minute return presses nothing while his view is in use: the row is unconfirmed (not loud) and the sweep returns it once he is done", async () => {
    const r = rig({ maxAnswerBytes: small() });
    const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
    expect(first.next).toBeDefined();
    r.viewBusy.seconds = 120;
    r.clock.now += HELD_MS;
    r.scheduled[0]!.fn();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
    expect(r.readers[0]!.clicks.filter((c) => c === "Return now")).toEqual([]);
    expect(r.rows()).toMatchObject([{ state: "unconfirmed", loud: false }]);
    expect(r.runner.holding).toBe(false);
    r.viewBusy.seconds = 0;
    await r.runner.sweep();
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ state: "returned" }]);
  });

  it("a request's own return does not wait: a continuation finishing while his view is in use returns its loan", async () => {
    const r = rig({ maxAnswerBytes: small() });
    const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
    r.viewBusy.seconds = 120;
    const second = ok(await r.runner.run(ask({ pages: [first.next!] }), "req-2"));
    expect(typeof second.loan.returned).toBe("string");
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ state: "returned" }]);
  });
});

describe("a continuation", () => {
  const small = (lines = 2) => skeletonBytes() + Buffer.byteLength(JSON.stringify({ n: 0, text: `${PLANT} (leaf 0)`, via: "layer", lent: true })) * lines + 4;

  it("ends with next when the bytes run out, and keeps the loan ten minutes: held, heldUntil, returned false, nothing returned yet", async () => {
    const r = rig({ maxAnswerBytes: small() });
    const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4] }), "req"));
    expect(answer.pages.map((p) => p.n)).toEqual([0, 1]);
    expect(answer.next).toBe(2);
    expect(answer.loan).toMatchObject({ returned: false, kind: "1h", heldUntil: new Date(START + HELD_MS + (r.clock.now - START - 0)).toISOString().length ? expect.any(String) : "" });
    expect(Date.parse(answer.loan.heldUntil!)).toBeGreaterThan(START);
    expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
    expect(r.rows()).toMatchObject([{ state: "held", nextLeaf: 2 }]);
    expect(r.readers[0]!.closed).toBe(0);
    expect(r.runner.holding).toBe(true);
  });

  it("a request for the same item whose pages start at next, inside ten minutes, takes no new loan and no new page: the loan step is not touched", async () => {
    const r = rig({ maxAnswerBytes: small(3) });
    const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
    expect(first.next).toBeDefined();
    const loansBefore = r.budget.count("loan");
    const opensBefore = r.readers.length;
    r.clock.now += 5 * 60_000;
    const second = ok(await r.runner.run(ask({ pages: [first.next!, first.next! + 1] }), "req-2"));
    expect(r.budget.count("loan")).toBe(loansBefore);
    expect(r.readers.length).toBe(opensBefore);
    expect(second.loan.taken).toBe(first.loan.taken);
    expect(second.pages[0]!.n).toBe(first.next);
    expect(typeof second.loan.returned === "string" || second.loan.heldUntil !== undefined).toBe(true);
  });

  it("finishing a continuation returns the loan and the row", async () => {
    const r = rig({ maxAnswerBytes: small(3) });
    const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
    ok(await r.runner.run(ask({ pages: [first.next!] }), "req-2"));
    expect(r.archive.loaned.size).toBe(0);
    expect(r.runner.holding).toBe(false);
    expect(r.rows()).toMatchObject([{ state: "returned" }]);
  });

  it.each([
    ["another item", { item: "bwb_OTHER", pages: [2] }, 0],
    ["other leaves", { pages: [5] }, 0],
    ["a list that does not start at next", { pages: [3, 2] }, 0],
    ["a search", { search: "lantern", pages: undefined }, 0],
    ["pages: all", { pages: "all" as const }, 0],
    ["after ten minutes", { pages: [2] }, 11 * 60_000],
  ])("%s returns the held loan first and takes a new, counted one", async (_name, request, later) => {
    const r = rig({ maxAnswerBytes: small(2) });
    await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1");
    expect(r.runner.holding).toBe(true);
    const loans = r.budget.count("loan");
    r.clock.now += later;
    await r.runner.run({ ...ask({ pages: [2] }), ...request } as IaBorrowRequest, "req-2");
    expect(r.budget.count("loan")).toBe(loans + 1);
    expect(r.rows()[0]).toMatchObject({ state: "returned" });
    expect(r.rows()).toHaveLength(2);
  });

  it("a timer that no longer reads at the continuation is a new loan, not a continuation", async () => {
    const r = rig({ maxAnswerBytes: small(2) });
    await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1");
    r.readers[0]!.timerOf = () => [];
    const loans = r.budget.count("loan");
    await r.runner.run(ask({ pages: [2] }), "req-2");
    expect(r.budget.count("loan")).toBe(loans + 1);
  });

  it("ten minutes with no request returns the held loan by itself, and the next request is a new loan", async () => {
    const r = rig({ maxAnswerBytes: small(2) });
    await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1");
    expect(r.scheduled).toHaveLength(1);
    expect(r.scheduled[0]!.ms).toBe(HELD_MS);
    r.scheduled[0]!.fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.archive.loaned.size).toBe(0);
    expect(r.runner.holding).toBe(false);
    expect(r.rows()).toMatchObject([{ state: "returned" }]);
    expect(r.events.map((e) => e.type)).toContain("ia_borrow.held_returned");
  });

  it("a request that ends at the loan's hour less five minutes ends with next and returns the loan (a continuation would be a new loan)", async () => {
    const r = rig();
    r.setup = (reader) => void (reader.leafOf = (leaf) => { r.clock.now += 56 * 60_000; return { text: `${PLANT} (leaf ${leaf})`, via: "layer" }; });
    const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req"));
    expect(answer.pages.map((p) => p.n)).toEqual([0]);
    expect(answer.next).toBe(1);
    expect(answer.loan).not.toHaveProperty("heldUntil");
    expect(typeof answer.loan.returned).toBe("string");
    expect(r.archive.loaned.size).toBe(0);
  });
});

describe("a loan left open: the sweep", () => {
  const seed = (r: Rig, item: string, state = "open", ago = 60_000) => {
    r.store.addIaLoan(item, "gone", r.clock.now - ago, r.clock.now - ago + HOUR_MS);
    r.archive.ends.set(item, r.clock.now - ago + HOUR_MS); // the loan's own timer ends with its row
    if (state !== "open") r.store.updateIaLoan(r.store.iaLoans().at(-1)!.id, { state });
  };

  it("returns a loan its own row says may be open (a crash, a restart), and confirms it after a reload", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    seed(r, "bwb_LEFT");
    await r.runner.sweep();
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ item: "bwb_LEFT", state: "returned", wakes: 1 }]);
    expect(r.readers[0]!.clicks).toEqual(["Return now"]);
    expect(r.budget.calls.every((c) => !c.ignoreStop)).toBe(true);
  });

  it("a held loan of a process that is gone is returned the same way, at once", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    seed(r, "bwb_LEFT", "held");
    await r.runner.sweep();
    expect(r.rows()).toMatchObject([{ state: "returned" }]);
  });

  it("finding nothing open is a clean end, not_taken, not a failure and not a loud event", async () => {
    const r = rig();
    seed(r, "bwb_NONE");
    await r.runner.sweep();
    expect(r.rows()).toMatchObject([{ state: "not_taken" }]);
    expect(r.events.filter((e) => e.level === "warn")).toEqual([]);
    expect(r.readers[0]!.clicks).toEqual([]);
  });

  it("touches only rows of its own: a loan he took himself is never returned, and no page is opened for it", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_HIS");
    await r.runner.sweep();
    expect(r.readers).toEqual([]);
    expect(r.archive.loaned.has("bwb_HIS")).toBe(true);
  });

  it("never takes a loan, whatever the page shows: with only a Borrow control on the row's item it clicks nothing", async () => {
    const r = rig();
    seed(r, "bwb_NONE");
    await r.runner.sweep();
    expect(r.readers.flatMap((reader) => reader.clicks)).toEqual([]);
    expect(r.budget.count("loan")).toBe(0);
  });

  it("waits out a stop of the budget: no page is opened, nothing is counted against the row", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    seed(r, "bwb_LEFT");
    r.stop.until = r.clock.now + HOUR_MS;
    await r.runner.sweep();
    expect(r.readers).toEqual([]);
    expect(r.rows()).toMatchObject([{ state: "open", wakes: 0 }]);
    r.stop.until = 0;
    r.budget.stopped = true; // the budget refuses by name while the stop is set: waited out, not counted
    r.stop.until = 0;
    await r.runner.sweep();
    expect(r.rows()).toMatchObject([{ state: "open", wakes: 0 }]);
  });

  it("at most three wakes a row, five minutes apart, one loud event for the row; then it waits for the lapse", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    r.archive.stuck = true;
    seed(r, "bwb_LEFT");
    await r.runner.sweep();
    await r.runner.sweep();
    expect(r.rows()[0]!.wakes).toBe(1);
    for (let n = 1; n < SWEEP_WAKES; n++) {
      r.clock.now += SWEEP_EVERY_MS;
      await r.runner.sweep();
    }
    expect(r.rows()[0]).toMatchObject({ wakes: SWEEP_WAKES, state: "unconfirmed" });
    const readers = r.readers.length;
    r.clock.now += SWEEP_EVERY_MS;
    await r.runner.sweep();
    expect(r.readers.length).toBe(readers);
    expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toHaveLength(1);
    r.clock.now += HOUR_MS + LAPSE_GRACE_MS;
    await r.runner.sweep();
    expect(r.rows()[0]).toMatchObject({ state: "lapsed" });
    expect(r.events.map((e) => e.type)).toContain("ia_borrow.loan_lapsed");
  });

  it("a profile that is signed out cannot return it: a wake is counted and the row is loud once", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    seed(r, "bwb_LEFT");
    r.setup = (reader) => void (reader.signedIn = "signed_out");
    await r.runner.sweep();
    expect(r.rows()[0]).toMatchObject({ state: "unconfirmed", wakes: 1, loud: true });
  });

  it("a new process over the same ledger finds what the old one left: a request killed after its click", async () => {
    const store = new Store(":memory:");
    const archive = new Archive();
    const clock = { now: START };
    const first = rig({ store, archive, clock });
    first.budget.failOn = (_n, kind) => (kind === "page" && first.readers[0]?.leafCalls.length === 1 ? new Error("killed") : null);
    // The first process dies without returning: model it as a ledger row and a loan the Archive still shows, with nothing else.
    store.addIaLoan("bwb_ITEM", "died", clock.now, clock.now + HOUR_MS);
    archive.loaned.add("bwb_ITEM");
    const second = rig({ store, archive, clock });
    await second.runner.sweep();
    expect(archive.loaned.size).toBe(0);
    expect(store.iaLoans()).toMatchObject([{ state: "returned" }]);
  });
});

describe("the restart gate", () => {
  it("holds while a ledger row is open, held or unconfirmed and not yet past its hour, and not for any end", () => {
    const doc = baseConfig() as any;
    const store = new Store(":memory:");
    const registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(Date.now() - 3_600_000), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const now = Date.now();
    expect(registry.restartSafety(0, now).busy.filter((b) => /lent loan/.test(b))).toEqual([]);
    const id = store.addIaLoan("bwb_X", "req", now, now + HOUR_MS);
    for (const state of ["open", "held", "unconfirmed"]) {
      store.updateIaLoan(id, { state });
      const answer = registry.restartSafety(0, now);
      expect(answer.busy.some((b) => /1 lent loan\(s\) may be open/.test(b)), state).toBe(true);
      expect(JSON.stringify(answer.busy)).not.toContain("bwb_X");
    }
    expect(registry.restartSafety(0, now + HOUR_MS + 1).busy.filter((b) => /lent loan/.test(b))).toEqual([]);
    for (const state of ["returned", "not_taken", "lapsed"]) {
      store.updateIaLoan(id, { state });
      expect(registry.restartSafety(0, now).busy.filter((b) => /lent loan/.test(b)), state).toEqual([]);
    }
  });
});

describe("the route, and the ledger's table", () => {
  it("with no runner the route checks the request and is not_enabled; with one it hands a checked request and the document's id to it", async () => {
    const off = makeIaBorrowRoute();
    expect(err(await off.handle({ body: { item: "bwb_X", pages: [0], why: "w" } }))).toMatchObject({ code: "not_enabled" });
    expect(err(await off.handle({ body: { item: "bad item", pages: [0], why: "w" } }))).toMatchObject({ code: "bad_request" });
    const seen: Array<[IaBorrowRequest, string]> = [];
    const on = makeIaBorrowRoute({ runner: { run: async (request, id) => (seen.push([request, id]), { ok: false as const, error: { code: "no_copy" as const, message: "m" } }) } });
    expect(err(await on.handle({ id: "doc-9", body: { item: "bwb_X", pages: [0], why: "w" } }))).toMatchObject({ code: "no_copy" });
    expect(err(await on.handle({ id: "doc-9", body: { item: "bwb_X", why: "w" } }))).toMatchObject({ code: "bad_request" });
    expect(seen).toEqual([[{ item: "bwb_X", pages: [0], why: "w" }, "doc-9"]]);
    expect(parseIaBorrowRequest({ item: "bwb_X", pages: [0], why: "w" })).toMatchObject({ item: "bwb_X" });
  });

  it("the table holds no text column: item, request, state, times and counts only; rows are updated, never deleted", () => {
    const store = new Store(":memory:");
    const id = store.addIaLoan("bwb_X", "req", 1, 2);
    store.updateIaLoan(id, { state: "held", heldUntil: 5, nextLeaf: 9, wakes: 2, lastWake: 3, loud: true, endedAt: 4, expiresAt: 8 });
    expect(store.iaLoans(["held"])).toEqual([{ id, item: "bwb_X", request: "req", state: "held", createdAt: 1, expiresAt: 8, heldUntil: 5, nextLeaf: 9, wakes: 2, lastWake: 3, loud: true, endedAt: 4 }]);
    expect(store.iaLoans(["open"])).toEqual([]);
    store.updateIaLoan(id, {});
    expect(store.iaLoans()).toHaveLength(1);
  });
});

describe("the loan step's clicks need the control's own label", () => {
  const at = (label: string) => ({ tag: "span", insideControl: true, controlLabel: label, viewport: { width: 1000, height: 800 } });
  it("exact: an overlay labelled 'Borrow for 14 days' over a 'Borrow' control is refused; equal labels pass, case and spacing apart", () => {
    expect(reachVerdict(at("Borrow for 14 days"), { x: 5, y: 5 }, { label: "Borrow", exact: true }).ok).toBe(false);
    expect(reachVerdict(at("Borrow"), { x: 5, y: 5 }, { label: "Borrow", exact: true }).ok).toBe(true);
    expect(reachVerdict(at("  borrow for 1 HOUR "), { x: 5, y: 5 }, { label: "Borrow for 1 hour", exact: true }).ok).toBe(true);
    expect(reachVerdict(at("  BORROW "), { x: 5, y: 5 }, { label: "Borrow", exact: true }).ok).toBe(true);
    expect(reachVerdict(at("Borrow for 1 hour"), { x: 5, y: 5 }, { label: "Borrow", exact: true }).ok).toBe(false);
    expect(reachVerdict(at("Return now"), { x: 5, y: 5 }, { label: "Borrow for 1 hour", exact: true }).ok).toBe(false);
    // the substring rule is kept for search and the flip
    expect(reachVerdict(at("Borrow for 14 days"), { x: 5, y: 5 }, { label: "Borrow" }).ok).toBe(true);
  });
  it("the probe's loan click also re-checks the label at the point with safeToReturn or loanVerdict", () => {
    const script = readFileSync(new URL("../scripts/ia-probe.mjs", import.meta.url), "utf8");
    expect(script).toContain("exact: true");
    expect(script).toMatch(/safeToReturn\(atPoint\) \|\| loanVerdict\(atPoint\)\.allow !== null/);
  });
});

describe("the budget's own return past a stop", () => {
  it("a step with ignoreStop passes a stop and is still counted; one without is refused by name", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(START);
      const doc = baseConfig() as any;
      doc.profiles.push({ id: "iarchive", class: "subs", cdp_port: 7712, domains: ["archive.org"], login: "google" });
      const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
      const budget = new IArchiveBudget(registry);
      registry.homeArchive.pause("a test stop");
      await expect(budget.step("page", 0)).rejects.toBeInstanceOf(IArchiveStopped);
      await budget.step("page", 0, { ignoreStop: true });
      vi.setSystemTime(START + 10 * 60_000);
      await expect(budget.step("page", 0)).rejects.toBeInstanceOf(IArchiveStopped);
      await budget.step("page", 0, { ignoreStop: true });
      // counted: the base's gap now runs from the second step, the stop still stands for everything else, and the gap still holds past a stop
      expect(registry.homeArchive.pausedUntil(Date.now())).toBeGreaterThan(Date.now());
      await expect(budget.step("page", 0, { ignoreStop: true })).rejects.toBeInstanceOf(PacedError);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("no page text is stored or logged (the mandatory test)", () => {
  let dir: string;
  let outputs: string[];
  const realWrite = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ab1d-"));
    outputs = [];
    process.stdout.write = ((chunk: unknown) => (outputs.push(String(chunk)), true)) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => (outputs.push(String(chunk)), true)) as typeof process.stderr.write;
  });
  afterEach(() => {
    process.stdout.write = realWrite.out;
    process.stderr.write = realWrite.err;
    rmSync(dir, { recursive: true, force: true });
  });

  /** Everything the daemon would keep: its events, its ledger, the raw database, every file in the folder, and what was printed. */
  function everythingKept(store: Store): string[] {
    const files: string[] = [];
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const path = join(folder, name);
        if (statSync(path).isDirectory()) walk(path);
        else files.push(readFileSync(path, "latin1"));
      }
    };
    walk(dir);
    return [JSON.stringify(store.recentEvents(10_000)), JSON.stringify(store.iaLoans()), ...files, ...outputs];
  }

  async function wholeLife(): Promise<{ answers: unknown[]; store: Store }> {
    const file = join(dir, "store.db");
    const store = new Store(file);
    mkdirSync(join(dir, "run"));
    const clock = { now: START };
    const archive = new Archive();
    const registry = new Registry({ config: parseConfig(yaml(baseConfig() as any)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const made = rig({ store, archive, clock, maxAnswerBytes: skeletonBytes() + 260 });
    // route the runner's events to the real registry (the store's events table), as the daemon does
    const events = made.events;
    const answers: unknown[] = [];
    const mirror = () => { for (const e of events.splice(0)) registry.record({ level: e.level as "info" | "warn", type: e.type, msg: e.msg }); };
    // 1. a full request with planted pages, then a continuation, 2. a body that throws with the sentence in its error, 3. a 429 search, 4. a stop,
    // 5. a stuck return and its sweep, 6. a crash and the sweep of a new runner.
    answers.push(await made.runner.run(ask({ pages: [0, 1, 2, 3] }), "r1"));
    mirror();
    answers.push(await made.runner.run(ask({ pages: [(answers[0] as { next: number }).next] }), "r2"));
    mirror();
    made.setup = (reader) => void (reader.throwOnLeaf = () => true);
    answers.push(await made.runner.run(ask(), "r3"));
    mirror();
    made.setup = (reader) => void (reader.searchOf = () => ({ status: 429, body: `limit ${PLANT}` }));
    answers.push(await made.runner.run({ item: "bwb_ITEM", search: PLANT, why: "w" }, "r4"));
    mirror();
    made.setup = (reader) => void (reader.searchOf = () => ({ status: 200, body: JSON.stringify({ error: PLANT, matches: [] }) }));
    answers.push(await made.runner.run({ item: "bwb_ITEM", search: "x", why: "w" }, "r5"));
    mirror();
    made.setup = () => {};
    archive.stuck = true;
    answers.push(await made.runner.run(ask({ pages: [0] }), "r6"));
    made.clock.now += SWEEP_EVERY_MS;
    await made.runner.sweep();
    mirror();
    archive.stuck = false;
    made.clock.now += SWEEP_EVERY_MS;
    const second = rig({ store, archive, clock });
    await second.runner.sweep();
    for (const e of second.events) registry.record({ level: e.level as "info" | "warn", type: e.type, msg: e.msg });
    return { answers, store };
  }

  it("the planted sentence is in the answers and nowhere else: not in events, the ledger, the database file, the folders, or anything printed", async () => {
    const { answers, store } = await wholeLife();
    // It does reach the client, in the answers that carry pages and hits.
    expect(JSON.stringify(answers)).toContain("ZEBRAFISH-7731");
    for (const kept of everythingKept(store)) {
      expect(kept).not.toContain("ZEBRAFISH");
      expect(kept).not.toContain("lantern keeper");
    }
    // the raw database and its journal, byte for byte
    for (const name of readdirSync(dir).filter((n) => statSync(join(dir, n)).isFile())) expect(readFileSync(join(dir, name)).includes(Buffer.from("ZEBRAFISH")), name).toBe(false);
  });
});

describe("the leaf, whole: empty, truncated, and the answer's size", () => {
  const room = (extra: number) => skeletonBytes() + extra;

  it("an empty leaf is never answered without empty: true, and a leaf with text never has it", async () => {
    const r = rig({ leaves: 8 });
    const texts = ["", "   \n ", "words", "", "x", "\u200b", "more", ""];
    r.setup = (reader) => void (reader.leafOf = (leaf) => ({ text: texts[leaf]!, via: "layer" }));
    const answer = ok(await r.runner.run(ask({ pages: "all" }), "req"));
    for (const page of answer.pages) {
      const blank = texts[page.n]!.trim() === "";
      expect(page.empty === true, `leaf ${page.n}`).toBe(blank);
      if (blank) expect(page).toMatchObject({ n: page.n, via: "layer", lent: true, empty: true });
    }
    expect(answer.pages.filter((p) => p.empty)).toHaveLength(4);
  });

  it("the bound is the whole answer's bytes, not the text's: multi-byte text counts for what it encodes to, and the real answer fits", async () => {
    const text = "é".repeat(100);
    const bound = room(900);
    const r = rig({ maxAnswerBytes: bound });
    r.setup = (reader) => void (reader.leafOf = () => ({ text, via: "layer" }));
    const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4] }), "req"));
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(bound);
    expect(answer.pages.length).toBeGreaterThan(0);
    expect(answer.pages.length).toBeLessThan(5);
    expect(answer.next).toBe(answer.pages.length);
    // counted as characters the same leaves would have fitted more: 100 characters are 200 bytes
    expect(Buffer.byteLength(JSON.stringify(answer.pages[0]))).toBeGreaterThan(200);
  });

  it("one leaf that alone exceeds the bound is cut and flagged truncated, and next always advances", async () => {
    const bound = room(300);
    const r = rig({ maxAnswerBytes: bound });
    r.setup = (reader) => void (reader.leafOf = (leaf) => ({ text: `${"ab".repeat(2_000)} ${leaf}`, via: "layer" }));
    const first = ok(await r.runner.run(ask({ pages: [0, 1, 2] }), "req"));
    expect(first.pages).toHaveLength(1);
    expect(first.pages[0]).toMatchObject({ n: 0, truncated: true, lent: true });
    expect(first.pages[0]!.text.length).toBeGreaterThan(0);
    expect(first.pages[0]!.text.length).toBeLessThan(4_000);
    expect(first.pages[0]).not.toHaveProperty("empty");
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(bound);
    expect(first.next).toBe(1);
    // the continuation advances, and a last leaf that is cut has no next
    const second = ok(await r.runner.run(ask({ pages: [first.next!] }), "req-2"));
    expect(second.pages[0]).toMatchObject({ n: 1, truncated: true });
    expect(second.next).toBeUndefined();
    // never half a character: cut text of 4-byte characters stays valid
    const emoji = rig({ maxAnswerBytes: bound });
    emoji.setup = (reader) => void (reader.leafOf = () => ({ text: "😀".repeat(500), via: "layer" }));
    const cut = ok(await emoji.runner.run(ask({ pages: [0] }), "req"));
    expect(cut.pages[0]!.truncated).toBe(true);
    expect(cut.pages[0]!.text).toBe("😀".repeat(cut.pages[0]!.text.length / 2));
  });

  it("an answer under the bound is never flagged truncated, and ours is under the contract's 900,000 by choice", async () => {
    expect(MAX_ANSWER_BYTES).toBeLessThan(900_000);
    const r = rig();
    const answer = ok(await r.runner.run(ask(), "req"));
    expect(answer.pages.some((p) => "truncated" in p)).toBe(false);
  });
});

describe("the opening in shared pacing code is pinned shut", () => {
  it("only the lifecycle's own return and the budget's own step pass ignoreStop or ignoreNotBefore, and nothing else in src/ does", () => {
    const root = new URL("../src/", import.meta.url).pathname;
    const hits: string[] = [];
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const path = join(folder, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith(".ts")) {
          const text = readFileSync(path, "utf8");
          // comment lines are not callers
          const code = text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
          if (/ignoreStop|ignoreNotBefore/.test(code)) hits.push(path.slice(root.length));
        }
      }
    };
    walk(root);
    expect(hits.sort()).toEqual(["iarchive/index.ts", "iarchive/lifecycle.ts", "policy/pacing.ts"]);
    const lifecycle = readFileSync(`${root}iarchive/lifecycle.ts`, "utf8");
    // the one place that passes it: the driver's reload, behind the session's two-pass cap, and only when the driver was built for a request's own return
    expect(lifecycle.match(/ignoreStop: true/g)).toHaveLength(1);
    expect(lifecycle).toMatch(/const pass = ignoreStop && this\.#deps\.stoppedUntil\(\) > now\(\) && session\.passes < MAX_STOP_PASSES;/);
    const budget = readFileSync(`${root}iarchive/index.ts`, "utf8");
    expect(budget.match(/ignoreNotBefore: true/g)).toHaveLength(1);
    expect(budget).toContain("options.ignoreStop ? { ignoreNotBefore: true } : {}");
    // the only `#driver(…, own)` that can pass the stop is a request's own giveBack; the sweep builds its driver with false
    expect(lifecycle).toMatch(/await returnStep\(this\.#driver\(session, own\), record, 3\);/);
    expect(lifecycle).toMatch(/await returnStep\(this\.#driver\(session, false, row\), record, 3\);/);
    expect(lifecycle).toMatch(/const own = options\.afterRequest !== false;/);
    expect(lifecycle).toMatch(/\{ afterRequest: false \}/);
    expect(MAX_STOP_PASSES).toBe(2);
  });

  const limits = { min_interval_ms: 5_000, jitter_ms: 0, max_per_hour: 100, max_per_day: 1_000 };

  it("by default every step is still refused during a stop; ignoreNotBefore leaves out the stop and nothing else", async () => {
    const stop = START + 3_600_000;
    const make = (over: Partial<typeof limits> = {}) => {
      const p = new Pacer({ ...limits, ...over }, { random: () => 0 });
      p.setNotBefore(() => stop);
      return p;
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(START);
      // default: refused
      await expect(acquireAll([{ pacer: make(), label: "base" }], 0)).rejects.toBeInstanceOf(PacedError);
      // past the stop: allowed, and counted (the next one is held by the gap)
      const gap = make();
      await acquireAll([{ pacer: gap, label: "base" }], 0, { ignoreNotBefore: true });
      gap.record(Date.now());
      await expect(acquireAll([{ pacer: gap, label: "base" }], 0, { ignoreNotBefore: true })).rejects.toMatchObject({ waitMs: 5_000 });
      // the hour cap still applies
      const hour = make({ max_per_hour: 1, min_interval_ms: 1 });
      hour.record(Date.now());
      vi.setSystemTime(START + 60_000);
      const refusedByHour = await acquireAll([{ pacer: hour, label: "base" }], 0, { ignoreNotBefore: true }).catch((e) => e);
      expect(refusedByHour).toBeInstanceOf(PacedError);
      expect(Date.parse(refusedByHour.nextAllowedAt)).toBe(START + 3_600_000);
      // the day's figure still applies
      vi.setSystemTime(START);
      const day = make({ max_per_day: 1, max_per_hour: 100, min_interval_ms: 1 });
      day.record(Date.now());
      vi.setSystemTime(START + 60_000);
      const refusedByDay = await acquireAll([{ pacer: day, label: "base" }], 10 * 3_600_000, { ignoreNotBefore: true }).catch((e) => e);
      expect(refusedByDay).toBeInstanceOf(PacedError);
      expect(Date.parse(refusedByDay.nextAllowedAt)).toBeGreaterThan(START + 60_000 + 3_600_000);
      // a hold this node does not have refuses it, stop or no stop
      const held = make();
      held.setGate(() => Date.now() + 120_000);
      await expect(acquireAll([{ pacer: held, label: "iarchive page" }], 0, { ignoreNotBefore: true })).rejects.toBeInstanceOf(HeldElsewhereError);
    } finally {
      vi.useRealTimers();
    }
  });

  it("through the budget: the real iarchive hold gate refuses a return step even past the Archive's stop", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(START);
      const doc = baseConfig() as any;
      doc.profiles.push({ id: "iarchive", class: "subs", cdp_port: 7712, domains: ["archive.org"], login: "google" });
      const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
      const budget = new IArchiveBudget(registry);
      registry.homeArchive.pause("a test stop");
      budget.pacer("page").setGate(() => Date.now() + 90_000);
      await expect(budget.step("page", 0, { ignoreStop: true })).rejects.toBeInstanceOf(HeldElsewhereError);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the identity's other refusals still refuse the return", () => {
  const cases: Array<[IdentityRefusal, string, string | undefined]> = [
    ["challenge", "challenge", "challenge"],
    ["breaker", "upstream", "breaker"],
    ["held", "upstream", "held_elsewhere"],
  ];

  it.each(cases)("%s: before a loan, no page is opened and nothing is counted", async (why, code, detail) => {
    const r = rig();
    r.refusal.now = why;
    expect(err(await r.runner.run(ask(), "req"))).toMatchObject({ code, detail });
    expect(r.readers).toEqual([]);
    expect(r.budget.calls).toEqual([]);
    expect(r.rows()).toEqual([]);
  });

  it.each(cases)("%s in the middle of a loan, even with the Archive's stop too: nothing is clicked, the row is unconfirmed with its loud event, no step goes past the stop", async (why, code, detail) => {
    const r = rig();
    r.budget.failOn = () => null;
    const clicksBefore = () => r.readers[0]!.clicks.length;
    let armed = false;
    r.setup = (reader) => {
      reader.leafOf = (leaf) => {
        if (leaf === 0 && !armed) {
          armed = true;
          r.refusal.now = why;
          r.stop.until = START + 10 * HOUR_MS; // the Archive's own stop as well: it must not make the return pass
        }
        return { text: "x", via: "layer" };
      };
    };
    const answer = await r.runner.run(ask({ pages: [0, 20] }), "req");
    expect(err(answer)).toMatchObject({ code, detail });
    expect(r.readers[0]!.clicks).toEqual(["Borrow"]);
    expect(clicksBefore()).toBe(1);
    expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
    expect(r.budget.calls.filter((c) => c.ignoreStop)).toEqual([]);
    expect(r.rows()).toMatchObject([{ state: "unconfirmed", loud: true }]);
    expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toHaveLength(1);
  });

  it.each(cases)("%s: the sweep opens nothing, spends no wake and leaves the row, says it loudly once, and returns the loan when it clears", async (why) => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - 60_000, r.clock.now - 60_000 + HOUR_MS);
    r.archive.ends.set("bwb_LEFT", r.clock.now - 60_000 + HOUR_MS);
    r.refusal.now = why;
    // a challenge that lasts longer than three wakes' worth of sweeps
    for (let n = 0; n < 6; n++) {
      await r.runner.sweep();
      r.clock.now += SWEEP_EVERY_MS;
    }
    expect(r.readers).toEqual([]);
    expect(r.rows()).toMatchObject([{ state: "open", wakes: 0, lastWake: 0, loud: true }]);
    expect(r.archive.loaned.has("bwb_LEFT")).toBe(true);
    expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toHaveLength(1);
    // the owner clears it inside the hour: the next sweep still has all its wakes
    r.refusal.now = null;
    await r.runner.sweep();
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ state: "returned", wakes: 1 }]);
    expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toHaveLength(1);
  });

  it("a refusal that outlasts the hour ends in the lapse, not in spent wakes", async () => {
    const r = rig();
    r.archive.loaned.add("bwb_LEFT");
    r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - 60_000, r.clock.now - 60_000 + HOUR_MS);
    r.refusal.now = "challenge";
    await r.runner.sweep();
    r.clock.now += HOUR_MS + LAPSE_GRACE_MS;
    await r.runner.sweep();
    expect(r.rows()).toMatchObject([{ state: "lapsed", wakes: 0 }]);
  });

  it("identityRefusal is a required dependency: no default, no optional call", () => {
    const source = readFileSync(new URL("../src/iarchive/lifecycle.ts", import.meta.url), "utf8");
    expect(source).toMatch(/^\s+identityRefusal: \(\) => IdentityRefusal \| null;$/m);
    expect(source).not.toMatch(/identityRefusal\?/);
    expect(source).not.toMatch(/identityRefusal\(\) \?\?/);
  });
});

describe("AB1d3: a stop or a spent figure during a wake is waited out, not counted", () => {
  const seedOpen = (r: Rig) => {
    r.archive.loaned.add("bwb_LEFT");
    r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - 60_000, r.clock.now - 60_000 + HOUR_MS);
    r.archive.ends.set("bwb_LEFT", r.clock.now - 60_000 + HOUR_MS);
  };

  it.each([
    ["the Archive's stop", () => new IArchiveStopped(Date.now() + 3_600_000, "a stop")],
    ["a spent figure", () => new PacedError(new Date(Date.now() + 20 * HOUR_MS).toISOString(), 20 * HOUR_MS, "iarchive page")],
    ["a hold this node lost", () => new HeldElsewhereError(new Date(Date.now() + 60_000).toISOString(), 60_000, "iarchive page")],
  ])("%s refusing the return's click step: nothing is pressed, no wake is spent, no loud event", async (_name, error) => {
    const r = rig();
    seedOpen(r);
    // the open step is allowed; the next page step (the return click) is refused
    r.budget.failOn = (n) => (n >= 1 ? error() : null);
    await r.runner.sweep();
    expect(r.readers[0]!.clicks).toEqual([]);
    expect(r.archive.loaned.has("bwb_LEFT")).toBe(true);
    expect(r.rows()).toMatchObject([{ state: "open", wakes: 0, lastWake: 0, loud: false }]);
    expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toEqual([]);
    // and the next sweep tries again, with all its wakes
    r.budget.failOn = null;
    r.clock.now += SWEEP_EVERY_MS;
    await r.runner.sweep();
    expect(r.archive.loaned.size).toBe(0);
    expect(r.rows()).toMatchObject([{ state: "returned", wakes: 1 }]);
  });

  it("a stop that begins during round 1 ends the wake at round 2's start and is not counted either", async () => {
    const r = rig();
    seedOpen(r);
    r.archive.stuck = true;
    r.setup = (reader) => {
      const reload = reader.reload.bind(reader);
      reader.reload = async () => {
        await reload();
        r.stop.until = r.clock.now + 10 * HOUR_MS;
      };
    };
    await r.runner.sweep();
    expect(r.readers[0]!.reloads).toBe(1);
    expect(r.rows()).toMatchObject([{ state: "open", wakes: 0, loud: false }]);
  });

  it("a return that is stuck without any stop is a counted wake, as before", async () => {
    const r = rig();
    seedOpen(r);
    r.archive.stuck = true;
    await r.runner.sweep();
    expect(r.rows()).toMatchObject([{ state: "unconfirmed", wakes: 1, loud: true }]);
  });
});

describe("AB1d2: faults found in the read of fc39bb31", () => {
  const small = (lines = 2) => skeletonBytes() + Buffer.byteLength(JSON.stringify({ n: 0, text: `${PLANT} (leaf 0)`, via: "layer", lent: true })) * lines + 4;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

  describe("3: a leaf the reader did not hold stops with next, and is never read as empty", () => {
    it("a null read after some pages is an ok answer ending at that leaf, with the loan returned and not held", async () => {
      const r = rig();
      r.setup = (reader) => void (reader.read = async (leaf) => (leaf === 1 ? null : { text: `leaf ${leaf}`, via: "layer" }));
      const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2] }), "req"));
      expect(answer.pages.map((p) => p.n)).toEqual([0]);
      expect(answer.next).toBe(1);
      expect(answer.pages.some((p) => p.empty)).toBe(false);
      expect(answer.loan).not.toHaveProperty("heldUntil");
      expect(r.archive.loaned.size).toBe(0);
    });

    it("a null read of the first leaf is upstream / leaf_not_held, never a page of empty text", async () => {
      const r = rig();
      r.setup = (reader) => void (reader.read = async () => null);
      expect(err(await r.runner.run(ask({ pages: [0, 1] }), "req"))).toMatchObject({ code: "upstream", detail: "leaf_not_held" });
      expect(r.archive.loaned.size).toBe(0);
    });

    it("a read that finds a container with no words is still an empty leaf, marked", async () => {
      const r = rig();
      r.setup = (reader) => void (reader.leafOf = () => ({ text: "", via: "layer" }));
      expect(ok(await r.runner.run(ask({ pages: [0] }), "req")).pages).toEqual([{ n: 0, text: "", via: "layer", lent: true, empty: true }]);
    });
  });

  describe("4: a continuation claims the held loan before it reads the timer", () => {
    it("the ten-minute return firing during the timer read does nothing: the loan is still on while the request uses it, and it returns it itself", async () => {
      const r = rig({ maxAnswerBytes: small(2) });
      const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
      const held = r.scheduled[0]!;
      r.readers[0]!.timerOf = () => {
        held.fn(); // the ten minutes end while the timer is being read
        return TIMER_OK;
      };
      let onWhileReading: boolean[] = [];
      r.readers[0]!.leafOf = (leaf) => {
        onWhileReading.push(r.archive.loaned.has("bwb_ITEM"));
        return { text: `${PLANT} (leaf ${leaf})`, via: "layer" };
      };
      const second = ok(await r.runner.run(ask({ pages: [first.next!] }), "req-2"));
      await settle();
      expect(onWhileReading).toEqual([true]);
      expect(typeof second.loan.returned).toBe("string");
      expect(r.archive.loaned.size).toBe(0);
      expect(r.events.filter((e) => e.type === "ia_borrow.held_returned")).toEqual([]);
      expect(r.readers[0]!.clicks.filter((c) => c === "Return now")).toHaveLength(1);
    });

    it("a held loan whose timer no longer fits is returned (claimed first), and the request takes a new one", async () => {
      const r = rig({ maxAnswerBytes: small(2) });
      const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
      r.readers[0]!.timerOf = () => {
        r.scheduled[0]!.fn();
        return [{ text: "0:03 - 120 0:03 minutes left" }];
      };
      ok(await r.runner.run(ask({ pages: [first.next!] }), "req-2"));
      await settle();
      expect(r.rows().map((row) => row.state)).toEqual(["returned", "returned"]);
      // one return of the first loan, not two
      expect(r.readers[0]!.clicks.filter((c) => c === "Return now")).toHaveLength(1);
    });
  });

  describe("5: no click goes out unasked", () => {
    it("the ten-minute return during the Archive's stop clicks nothing and leaves the row for the sweep", async () => {
      const r = rig({ maxAnswerBytes: small(2) });
      await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1");
      r.stop.until = r.clock.now + HOUR_MS;
      r.budget.stopped = true;
      r.scheduled[0]!.fn();
      await settle();
      expect(r.readers[0]!.clicks.filter((c) => c === "Return now")).toEqual([]);
      expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
      expect(["open", "held", "unconfirmed"]).toContain(r.rows()[0]!.state);
      // waiting out a stop is not a fault: no loud event
      expect(r.rows()[0]!.loud).toBe(false);
      expect(r.events.filter((e) => e.type === "ia_borrow.loan_unreturned")).toEqual([]);
      // the stop ends: the sweep returns it
      r.stop.until = 0;
      r.budget.stopped = false;
      r.clock.now += SWEEP_EVERY_MS;
      await r.runner.sweep();
      expect(r.archive.loaned.size).toBe(0);
      expect(r.rows()).toMatchObject([{ state: "returned" }]);
    });

    it("a return click is preceded by its own page step, and a refused step means no click", async () => {
      const r = rig();
      let callsAtClick = -1;
      r.setup = (reader) => {
        const click = reader.click.bind(reader);
        reader.click = async (point) => {
          if (point.label === "Return now") callsAtClick = r.budget.calls.length;
          return click(point);
        };
      };
      await r.runner.run(ask({ pages: [0] }), "req");
      // open, loan, then the return's click step: the click came after three steps, and the reload that confirms it after a fourth
      expect(callsAtClick).toBe(3);
      expect(r.budget.calls.map((c) => c.kind)).toEqual(["page", "loan", "page", "page"]);
      // a step refused before the click: nothing is pressed
      const refused = rig();
      refused.budget.failOn = (_n, kind) => (kind === "page" && refused.readers[0]?.leafCalls.length === 1 ? new PacedError(new Date(Date.now() + 60_000).toISOString(), 60_000, "iarchive page") : null);
      refused.setup = (reader) => void (reader.flipStuck = false);
      await refused.runner.run(ask({ pages: [0, 20] }), "req");
      expect(refused.readers[0]!.clicks.filter((c) => c === "Return now")).toEqual([]);
      expect(refused.archive.loaned.has("bwb_ITEM")).toBe(true);
      expect(refused.rows()).toMatchObject([{ state: "unconfirmed" }]);
    });
  });

  describe("6: at most one round past a stop, whenever the stop began", () => {
    it("a stop that begins during round 1 lets round 2 through and not round 3", async () => {
      const r = rig();
      r.archive.stuck = true;
      r.setup = (reader) => {
        const reload = reader.reload.bind(reader);
        reader.reload = async () => {
          await reload();
          if (reader.reloads === 1) r.stop.until = r.clock.now + 10 * HOUR_MS; // the stop begins in round 1
        };
      };
      const answer = ok(await r.runner.run(ask({ pages: [0] }), "req"));
      expect(answer.loan.returned).toBe(false);
      expect(r.readers[0]!.reloads).toBe(2);
      expect(r.budget.calls.filter((c) => c.ignoreStop)).toHaveLength(2);
      expect(r.rows()).toMatchObject([{ state: "unconfirmed", loud: true }]);
    });

    it("rounds before any stop are the usual three", async () => {
      const r = rig();
      r.archive.stuck = true;
      await r.runner.run(ask({ pages: [0] }), "req");
      expect(r.readers[0]!.reloads).toBe(3);
      expect(r.budget.calls.filter((c) => c.ignoreStop)).toEqual([]);
    });
  });

  describe("7: one page at a time: the ten-minute return and a sweep never overlap", () => {
    it("a held return that falls due while a sweep wakes another row waits, then runs", async () => {
      const r = rig({ maxAnswerBytes: small(2) });
      await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1");
      const heldReader = r.readers[0]!;
      r.archive.loaned.add("bwb_LEFT");
      r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - 60_000, r.clock.now - 60_000 + HOUR_MS);
      let release = () => {};
      r.setup = (reader) => void (reader.open = (item: string) => new Promise((resolve) => { reader.opened = item; release = () => resolve({ signedIn: "signed_in" as const }); }));
      const sweeping = r.runner.sweep();
      await settle();
      const clicksBefore = heldReader.clicks.length;
      const callsBefore = r.budget.calls.length;
      r.scheduled[0]!.fn(); // the ten minutes fall due mid-sweep
      await settle();
      expect(heldReader.clicks.length).toBe(clicksBefore);
      expect(r.budget.calls.length).toBe(callsBefore);
      release();
      await sweeping;
      await settle();
      expect(r.archive.loaned.size).toBe(0);
      expect(r.rows().map((row) => row.state)).toEqual(["returned", "returned"]);
    });

    it("a sweep that starts while the held return runs does nothing", async () => {
      const r = rig({ maxAnswerBytes: small(2) });
      await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1");
      r.archive.loaned.add("bwb_LEFT");
      r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - 60_000, r.clock.now - 60_000 + HOUR_MS);
      let release = () => {};
      r.readers[0]!.controls = () => new Promise((resolve) => { release = () => resolve([RETURN]); });
      r.scheduled[0]!.fn();
      await settle();
      const readersBefore = r.readers.length;
      await r.runner.sweep();
      expect(r.readers.length).toBe(readersBefore);
      release();
      await settle();
    });
  });

  describe("8: the sweep returns only a loan that is ours", () => {
    /** A row made `minutesAgo` ago; the loan on the page ends when the row says unless the test says otherwise. */
  const seedAt = (r: Rig, minutesAgo: number, endsLater = 0) => {
    r.store.addIaLoan("bwb_LEFT", "gone", r.clock.now - minutesAgo * 60_000, r.clock.now - minutesAgo * 60_000 + HOUR_MS);
    r.archive.ends.set("bwb_LEFT", r.clock.now - minutesAgo * 60_000 + HOUR_MS + endsLater);
  };

    it("a loan whose timer ends more than three minutes after the row's expiry is his own: nothing is clicked and the row ends not_taken", async () => {
      const r = rig();
      r.archive.loaned.add("bwb_LEFT");
      seedAt(r, 20, 18 * 60_000); // the row's loan would have ended in 40 minutes; the timer says 58
      await r.runner.sweep();
      expect(r.readers[0]!.clicks).toEqual([]);
      expect(r.archive.loaned.has("bwb_LEFT")).toBe(true);
      expect(r.rows()).toMatchObject([{ state: "not_taken" }]);
      expect(r.events.filter((e) => e.level === "warn")).toEqual([]);
    });

    it("within three minutes it is ours and is returned", async () => {
      const r = rig();
      r.archive.loaned.add("bwb_LEFT");
      seedAt(r, 2);
      await r.runner.sweep();
      expect(r.archive.loaned.size).toBe(0);
      expect(r.rows()).toMatchObject([{ state: "returned" }]);
    });

    it("a timer that cannot be read is not guessed: nothing is clicked, the wake is counted and the row stays", async () => {
      const r = rig();
      r.archive.loaned.add("bwb_LEFT");
      seedAt(r, 2);
      r.setup = (reader) => void (reader.timerOf = () => []);
      await r.runner.sweep();
      expect(r.readers[0]!.clicks).toEqual([]);
      expect(r.archive.loaned.has("bwb_LEFT")).toBe(true);
      expect(r.rows()).toMatchObject([{ state: "unconfirmed", wakes: 1 }]);
    });

    it("a request records the loan's real end from its timer, so a later sweep can tell", async () => {
      const r = rig({ maxAnswerBytes: small(2) });
      await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req");
      // the timer said 3,518 s; the clock has moved only by the borrow's own settling
      expect(r.rows()[0]!.expiresAt - START).toBeGreaterThanOrEqual(3_518_000);
      // not the hour the row was first written with (3,600,000): the timer's own end
      expect(r.rows()[0]!.expiresAt - START).toBeLessThan(3_600_000);
    });
  });
});

// Card AB1g (contract proposals/ia-borrow.md, "A queued request's time"): a queued request's ten minutes, its deadline, heldUntil's cap, and a continuation that
// waits in the queue. Fakes only: the fake reader's leaves cost the clock what the test says.
describe("a queued request's time (card AB1g)", () => {
  const queued = (over: Partial<IaBorrowContext> = {}): IaBorrowContext => ({ queued: true, createdAt: null, deadlineAt: null, ...over });
  const MIN = 60_000;
  /** Every leaf read costs the clock `ms`. */
  const leafCost = (r: Rig, ms: number) => void (r.setup = (reader) => void (reader.leafOf = (leaf) => { r.clock.now += ms; return { text: `${PLANT} (leaf ${leaf})`, via: "layer" }; }));
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  /** The first `n` leaves cost the clock `ms` each; leaf `n` costs `then`. */
  const leavesCost = (r: Rig, n: number, ms: number, then = 0) => void (r.setup = (reader) => void (reader.leafOf = (leaf) => { r.clock.now += leaf < n ? ms : leaf === n ? then : 0; return { text: `${PLANT} (leaf ${leaf})`, via: "layer" }; }));
  const small = (lines = 2) => skeletonBytes() + Buffer.byteLength(JSON.stringify({ n: 0, text: `${PLANT} (leaf 0)`, via: "layer", lent: true })) * lines + 4;

  describe("the ten minutes", () => {
    it("a queued request reads for at most ten minutes, then ends with next and holds the loan as the byte limit does", async () => {
      const r = rig();
      leafCost(r, 3 * MIN);
      const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }), "req", undefined, queued()));
      // read from the start: leaves 0 (0:00), 1 (3:00), 2 (6:00), 3 (9:00, still inside); at 12:00 the ten minutes are over
      expect(answer.pages.map((p) => p.n)).toEqual([0, 1, 2, 3]);
      expect(answer.next).toBe(4);
      expect(answer.loan).toMatchObject({ returned: false, kind: "1h" });
      expect(typeof answer.loan.heldUntil).toBe("string");
      expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
      expect(r.runner.holding).toBe(true);
      expect(r.rows()).toMatchObject([{ state: "held", nextLeaf: 4 }]);
    });

    it("the owner's own local run is not bound by it, and neither is a request run with no context", async () => {
      for (const context of [undefined, { queued: false, createdAt: null, deadlineAt: null }]) {
        const r = rig();
        leafCost(r, 3 * MIN);
        const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }), "req", undefined, context));
        expect(answer.pages).toHaveLength(10);
        expect(answer).not.toHaveProperty("next");
        expect(typeof answer.loan.returned).toBe("string");
      }
    });

    it("the ten minutes are counted from the start of the reading, so the loan's own wait does not spend them", () => {
      expect(QUEUED_READ_MS).toBe(10 * MIN);
      const source = readFileSync(new URL("../src/iarchive/lifecycle.ts", import.meta.url), "utf8");
      expect(source).toMatch(/context\.queued\) limits\.push\(\{ at: now\(\) \+ QUEUED_READ_MS/);
    });

    it("nothing read when the ten minutes run out is an error, as before, and the loan is returned", async () => {
      const r = rig();
      r.setup = (reader) => { reader.clock = r.clock; reader.flipCost = 11 * MIN; };
      const answer = await r.runner.run(ask({ pages: [30] }), "req", undefined, queued());
      expect(err(answer)).toMatchObject({ code: "timeout" });
      expect(r.archive.loaned.size).toBe(0);
      expect(r.runner.holding).toBe(false);
      expect(r.rows()).toMatchObject([{ state: "returned" }]);
    });
  });

  describe("the deadline", () => {
    it("its margin is the steps that can still follow, written out: the last leaf, the return, the answer's write", () => {
      expect(LAST_LEAF_MS).toBe(15_000);
      expect(RETURN_MS).toBe(20_000);
      expect(ANSWER_WRITE_MS).toBe(10_000);
      expect(DEADLINE_MARGIN_MS).toBe(LAST_LEAF_MS + RETURN_MS + ANSWER_WRITE_MS);
      expect(DEADLINE_MARGIN_MS).toBe(45_000);
      expect(START_BEFORE_DEADLINE_MS).toBe(2 * MIN);
    });

    it("ends with next at its deadline less the margin, in time to answer, holding the loan", async () => {
      const r = rig();
      leafCost(r, 2 * MIN);
      const deadlineAt = START + 10 * MIN;
      const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }), "req", undefined, queued({ deadlineAt })));
      // leaves at 0:00, 2:00, 4:00, 6:00, 8:00 (ends 10:00); the clock is past 9:15 before leaf 5
      expect(answer.pages.map((p) => p.n)).toEqual([0, 1, 2, 3, 4]);
      expect(answer.next).toBe(5);
      expect(typeof answer.loan.heldUntil).toBe("string");
      expect(r.runner.holding).toBe(true);
      // and the answer is made before the deadline would have the writer abandon it: the last leaf began before deadline less the margin
      const lastBegan = START + 8 * MIN;
      expect(lastBegan).toBeLessThan(deadlineAt - DEADLINE_MARGIN_MS);
    });

    it("applies to a request with no queue mark too, and the earlier of the deadline and the ten minutes wins", async () => {
      const early = rig();
      leafCost(early, 2 * MIN);
      const a = ok(await early.runner.run(ask({ pages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }), "req", undefined, queued({ deadlineAt: START + 6 * MIN })));
      expect(a.next).toBe(3);
      const local = rig();
      leafCost(local, 2 * MIN);
      const b = ok(await local.runner.run(ask({ pages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }), "req", undefined, { queued: false, createdAt: null, deadlineAt: START + 6 * MIN }));
      expect(b.next).toBe(3);
      const late = rig();
      leafCost(late, 3 * MIN);
      const c = ok(await late.runner.run(ask({ pages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }), "req", undefined, queued({ deadlineAt: START + 20 * MIN })));
      expect(c.next).toBe(4); // the ten minutes came first
    });

    it("a request with too little time before its deadline to take a loan takes none: no page, no step, no row", async () => {
      const r = rig();
      const answer = await r.runner.run(ask(), "req", undefined, queued({ deadlineAt: START + DEADLINE_MARGIN_MS + START_BEFORE_DEADLINE_MS - 1 }));
      expect(err(answer)).toMatchObject({ code: "timeout", detail: "deadline" });
      expect(r.readers).toEqual([]);
      expect(r.budget.calls).toEqual([]);
      expect(r.rows()).toEqual([]);
      const just = rig();
      ok(await just.runner.run(ask(), "req", undefined, queued({ deadlineAt: START + DEADLINE_MARGIN_MS + START_BEFORE_DEADLINE_MS })));
    });

    it("nothing read when the deadline's time runs out is an error, as before, and the loan is returned", async () => {
      const r = rig();
      r.setup = (reader) => { reader.clock = r.clock; reader.flipCost = 5 * MIN; };
      const answer = await r.runner.run(ask({ pages: [30] }), "req", undefined, queued({ deadlineAt: START + 10 * MIN }));
      expect(err(answer)).toMatchObject({ code: "timeout" });
      expect(r.archive.loaned.size).toBe(0);
      expect(r.rows()).toMatchObject([{ state: "returned" }]);
    });
  });

  describe("heldUntil", () => {
    it("counts from when the answer is made, not from when the read began", async () => {
      const r = rig({ maxAnswerBytes: small() });
      leafCost(r, 2 * MIN);
      const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4] }), "req"));
      expect(answer.next).toBe(2);
      expect(Date.parse(answer.loan.heldUntil!)).toBe(r.clock.now + HELD_MS);
      expect(r.scheduled[0]!.ms).toBe(HELD_MS);
    });

    it("is never later than the loan's hour less the margin", async () => {
      const r = rig({ maxAnswerBytes: small() });
      leavesCost(r, 2, 25 * MIN);
      const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4] }), "req"));
      const endsAt = r.archive.ends.get("bwb_ITEM")!; // the loan's own end, as its timer said
      expect(answer.next).toBe(2);
      expect(r.clock.now - START).toBeGreaterThanOrEqual(50 * MIN);
      expect(r.clock.now - START).toBeLessThan(51 * MIN);
      expect(Math.abs(Date.parse(answer.loan.heldUntil!) - (endsAt - MARGIN_MS))).toBeLessThanOrEqual(1_000);
      expect(Date.parse(answer.loan.heldUntil!)).toBeLessThan(r.clock.now + HELD_MS);
      expect(Math.abs(r.scheduled[0]!.ms - (endsAt - MARGIN_MS - r.clock.now))).toBeLessThanOrEqual(1_000);
      expect(r.rows()).toMatchObject([{ state: "held" }]);
    });

    it("with no time left to hold it, the loan is returned and the answer says so", async () => {
      const r = rig({ maxAnswerBytes: small() });
      // 53:00 when the third leaf is begun (before the hour less the margin, 53:38), and 54:00 when it has been read and found not to fit
      leavesCost(r, 2, 26.5 * MIN, MIN);
      const answer = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3, 4] }), "req"));
      expect(answer.next).toBe(2);
      expect(answer.loan).not.toHaveProperty("heldUntil");
      expect(typeof answer.loan.returned).toBe("string");
      expect(r.archive.loaned.size).toBe(0);
      expect(r.runner.holding).toBe(false);
    });
  });

  describe("a continuation that arrives at its document's createdAt", () => {
    const held = async (r: Rig) => ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));

    it("one written before heldUntil continues the held loan even when it is claimed after it", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const first = await held(r);
      const wrote = Date.parse(first.loan.heldUntil!) - 4 * MIN;
      r.clock.now = Date.parse(first.loan.heldUntil!) + 2 * MIN;
      const loans = r.budget.count("loan");
      const second = ok(await r.runner.run(ask({ pages: [first.next!] }), "req-2", undefined, queued({ createdAt: wrote })));
      expect(r.budget.count("loan")).toBe(loans);
      expect(second.loan.taken).toBe(first.loan.taken);
      expect(r.events.map((e) => e.type)).toContain("ia_borrow.continued");
    });

    it("one written at or after heldUntil is a new request with a new loan, counted", async () => {
      for (const after of [0, 1]) {
        const r = rig({ maxAnswerBytes: small(3) });
        const first = await held(r);
        const until = Date.parse(first.loan.heldUntil!);
        r.clock.now = until - 1;
        const loans = r.budget.count("loan");
        await r.runner.run(ask({ pages: [first.next!] }), "req-2", undefined, queued({ createdAt: until + after }));
        expect(r.budget.count("loan")).toBe(loans + 1);
      }
    });

    it("with no createdAt it arrives when it is asked: after heldUntil it is new, before it, a continuation", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const first = await held(r);
      r.clock.now = Date.parse(first.loan.heldUntil!) + 1;
      const loans = r.budget.count("loan");
      await r.runner.run(ask({ pages: [first.next!] }), "req-2", undefined, queued());
      expect(r.budget.count("loan")).toBe(loans + 1);
    });
  });

  describe("a continuation waiting in the queue keeps the loan", () => {
    const kept = async (r: Rig) => {
      const first = ok(await r.runner.run(ask({ pages: [0, 1, 2, 3] }), "req-1"));
      return { first, until: Date.parse(first.loan.heldUntil!), endsAt: r.archive.ends.get("bwb_ITEM")! };
    };
    const wait = (r: Rig, first: { next?: number }, createdAt: number | null, deadlineAt: number | null, over: Partial<IaBorrowRequest> = {}) =>
      r.runner.noteWaiting({ ...ask({ pages: [first.next!] }), ...over } as IaBorrowRequest, { createdAt, deadlineAt });
    const fire = async (r: Rig) => {
      const live = r.scheduled.filter((e) => !e.cancelled);
      live[live.length - 1]!.fn();
      await settle();
    };

    it("the held-loan timer does not return the loan while a continuation written before heldUntil is waiting, until that document's own deadline", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { first, until } = await kept(r);
      wait(r, first, until - 3 * MIN, until + 12 * MIN);
      r.clock.now = until;
      await fire(r);
      expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
      expect(r.runner.holding).toBe(true);
      expect(r.readers[0]!.clicks.filter((c) => c === "Return now")).toEqual([]);
      expect(r.events.map((e) => e.type)).toContain("ia_borrow.held_waiting");
      expect(r.rows()).toMatchObject([{ state: "held", heldUntil: until + 12 * MIN }]);
      // the next timer is for the end of that wait
      const next = r.scheduled.filter((e) => !e.cancelled).pop()!;
      expect(next.ms).toBe(12 * MIN);
      r.clock.now = until + 12 * MIN;
      await fire(r);
      expect(r.archive.loaned.size).toBe(0);
      expect(r.runner.holding).toBe(false);
      expect(r.rows()).toMatchObject([{ state: "returned" }]);
    });

    it("the wait never passes the loan's hour less the margin, with a late deadline or none", async () => {
      for (const deadlineAt of [START + 3 * HOUR_MS, null]) {
        const r = rig({ maxAnswerBytes: small(3) });
        const { first, until, endsAt } = await kept(r);
        wait(r, first, until - MIN, deadlineAt);
        r.clock.now = until;
        await fire(r);
        const next = r.scheduled.filter((e) => !e.cancelled).pop()!;
        expect(next.ms).toBe(endsAt - MARGIN_MS - until);
        r.clock.now = endsAt - MARGIN_MS;
        await fire(r);
        expect(r.archive.loaned.size).toBe(0);
      }
    });

    it("the waiting document, once claimed, continues the loan and cancels the wait", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { first, until } = await kept(r);
      wait(r, first, until - 2 * MIN, until + 12 * MIN);
      r.clock.now = until;
      await fire(r);
      const loans = r.budget.count("loan");
      const second = ok(await r.runner.run(ask({ pages: [first.next!] }), "req-2", undefined, queued({ createdAt: until - 2 * MIN })));
      expect(r.budget.count("loan")).toBe(loans);
      expect(second.loan.taken).toBe(first.loan.taken);
      expect(r.scheduled.filter((e) => !e.cancelled).length).toBeLessThanOrEqual(1);
    });

    it("only a continuation of THIS loan, written before heldUntil, is waited for", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { first, until } = await kept(r);
      wait(r, first, until - MIN, until + 12 * MIN, { item: "bwb_OTHER" });
      wait(r, first, until - MIN, until + 12 * MIN, { pages: [first.next! + 1] });
      wait(r, first, until - MIN, until + 12 * MIN, { pages: "all" });
      wait(r, first, until - MIN, until + 12 * MIN, { pages: undefined, search: "lantern" });
      wait(r, first, until, until + 12 * MIN);
      wait(r, first, until + MIN, until + 12 * MIN);
      wait(r, first, null, until + 12 * MIN);
      r.clock.now = until;
      await fire(r);
      expect(r.archive.loaned.size).toBe(0);
      expect(r.events.map((e) => e.type)).not.toContain("ia_borrow.held_waiting");
    });

    it("a notice for another item does not extend the hold", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { first, until } = await kept(r);
      wait(r, first, until - MIN, until + 12 * MIN, { item: "bwb_OTHER" });
      r.clock.now = until;
      await fire(r);
      expect(r.archive.loaned.size).toBe(0);
      expect(r.runner.holding).toBe(false);
      expect(r.events.map((e) => e.type)).not.toContain("ia_borrow.held_waiting");
    });

    it("a notice whose first leaf is not next does not extend the hold, and neither does a list that does not begin at next", async () => {
      for (const pages of [[3 + 1], [0], [4, 3]]) {
        const r = rig({ maxAnswerBytes: small(3) });
        const { first, until } = await kept(r);
        expect(first.next).toBe(3);
        wait(r, first, until - MIN, until + 12 * MIN, { pages });
        r.clock.now = until;
        await fire(r);
        expect(r.archive.loaned.size, JSON.stringify(pages)).toBe(0);
        expect(r.events.map((e) => e.type)).not.toContain("ia_borrow.held_waiting");
      }
    });

    it("two notices for the same continuation extend the hold once: one wait, one event, and the loan is returned when that wait ends", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { first, until } = await kept(r);
      wait(r, first, until - 3 * MIN, until + 12 * MIN);
      wait(r, first, until - 3 * MIN, until + 12 * MIN);
      r.clock.now = until;
      await fire(r);
      expect(r.events.filter((e) => e.type === "ia_borrow.held_waiting")).toHaveLength(1);
      const timers = r.scheduled.filter((e) => !e.cancelled);
      expect(timers.pop()!.ms).toBe(12 * MIN);
      // a third notice for it while it waits, then the end of the wait: returned, and no second wait
      wait(r, first, until - 3 * MIN, until + 12 * MIN);
      r.clock.now = until + 12 * MIN;
      await fire(r);
      expect(r.events.filter((e) => e.type === "ia_borrow.held_waiting")).toHaveLength(1);
      expect(r.archive.loaned.size).toBe(0);
      expect(r.runner.holding).toBe(false);
    });

    it("with the queue's listener down, nothing is waited for: no notice comes, the loan is returned at heldUntil", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { until } = await kept(r);
      r.clock.now = until;
      await fire(r);
      expect(r.archive.loaned.size).toBe(0);
      expect(r.rows()).toMatchObject([{ state: "returned" }]);
    });

    it("a listener that fails after a notice forgets it: before heldUntil the timer then returns the loan; after it, at once", async () => {
      const before = rig({ maxAnswerBytes: small(3) });
      const a = await kept(before);
      wait(before, a.first, a.until - MIN, a.until + 12 * MIN);
      before.runner.listenerDown();
      before.clock.now = a.until;
      await fire(before);
      expect(before.archive.loaned.size).toBe(0);
      const after = rig({ maxAnswerBytes: small(3) });
      const b = await kept(after);
      wait(after, b.first, b.until - MIN, b.until + 12 * MIN);
      after.clock.now = b.until;
      await fire(after);
      expect(after.archive.loaned.has("bwb_ITEM")).toBe(true);
      after.clock.now = b.until + 2 * MIN;
      after.runner.listenerDown();
      await settle();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(after.archive.loaned.size).toBe(0);
      expect(after.runner.holding).toBe(false);
    });

    it("a timer that fires while the page is busy, and a notice that arrives before the page is free, still keep the loan for the waiting continuation", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { first, until } = await kept(r);
      // the sweep has the page (another loan's row to look at); the held-loan timer fires inside it, and only then does the notice come
      r.store.addIaLoan("bwb_LEFT", "gone", START, START + HOUR_MS);
      r.setup = () => {
        r.clock.now = until;
        r.scheduled[0]!.fn();
        wait(r, first, until - MIN, until + 12 * MIN);
      };
      await r.runner.sweep();
      await settle();
      expect(r.archive.loaned.has("bwb_ITEM")).toBe(true);
      expect(r.runner.holding).toBe(true);
      expect(r.events.map((e) => e.type)).toContain("ia_borrow.held_waiting");
    });

    it("a notice that arrives after the timer has returned the loan changes nothing", async () => {
      const r = rig({ maxAnswerBytes: small(3) });
      const { first, until } = await kept(r);
      r.clock.now = until;
      await fire(r);
      expect(r.runner.holding).toBe(false);
      expect(() => wait(r, first, until - MIN, until + 12 * MIN)).not.toThrow();
      expect(r.scheduled).toHaveLength(1);
    });
  });
});

