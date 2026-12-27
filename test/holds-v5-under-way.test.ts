/**
 * Card V5 (contract multi-node §11, §12): work under way asks its hold again, and work that never asked does. The seat readings, bmoreTGIF's
 * mirror, the feeds' pass, a front-page run and the engine probe. Fakes only: no site, no model, no Firestore. The pacing wait is in
 * pacing.test.ts, the twin's left requests in bmoretgif-requests.test.ts, the daily test in seats-daily.test.ts, the make's browse calls in
 * bmoretgif-assemble.test.ts.
 */
import type { PublishWriter } from "../src/front-page/publish.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BMORETGIF_JOB, BmoretgifMirror, gatedMirror, MIRROR_HELD_RETRY_MS } from "../src/bmoretgif/mirror.ts";
import { parseConfig } from "../src/config/load.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { loadEngines, setGoogleSearchProfile, engineIds } from "../src/engines/index.ts";
import { FeedPoller, type FeedToPoll } from "../src/feeds/poll.ts";
import { FeedScheduler, feedsFrom } from "../src/feeds/schedule.ts";
import type { Capture } from "../src/front-page/files.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import type { PublishedDoc } from "../src/front-page/publish.ts";
import { pageAdapter } from "../src/holds/job-adapters.ts";
import { SeatsReadingGate } from "../src/holds/seats-reading-job.ts";
import { Registry } from "../src/registry/index.ts";
import { dueEngine, PROBE_EVERY_MS, scheduleUnseen } from "../src/schedule/engine-probe.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import { SEAT_SITES, type SeatSite } from "../src/seats/catalog.ts";
import { SeatReader, type ReadOutcome, type SeatReaderDeps } from "../src/seats/read.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const probed: string[] = [];
vi.mock("../src/schedule/engine-probe.ts", async (original) => ({
  ...(await original<typeof import("../src/schedule/engine-probe.ts")>()),
  probeEngine: async (_registry: unknown, id: string) => (probed.push(id), { engine: id }),
}));

describe("a seats reading not asked for by hand", () => {
  const NOW = Date.parse("2026-12-23T12:00:00Z");
  function setup(mine: Set<string>, during: (site: SeatSite) => void = () => {}) {
    const read: SeatSite[] = [];
    const config = { holds: { enabled: true, identities: ["job-seats-reading"] }, seats: { read_every_days: 1 } } as never;
    const reader = new SeatReader({ config: () => ({}) as never, makeRunning: () => false, record: () => {} } as unknown as SeatReaderDeps);
    reader.read = async (site) => (read.push(site), during(site), { site, ok: false, why: "a fake" } as ReadOutcome);
    const gate = new SeatsReadingGate({ node: "mini", config: () => config, gate: () => (mine.has("job") ? null : "job-seats-reading: held by linuxbox"), holds: () => ({ usable: () => true }), now: () => NOW });
    gate.wrap(reader);
    return { reader, gate, read };
  }
  const run = async (begun: ReturnType<SeatReader["start"]>) => ("started" in begun ? begun.started : begun.refused);

  it("is refused where the job is another node's, as a turn's own asking is; by hand it goes on", async () => {
    const { reader, gate, read } = setup(new Set());
    expect(await run(reader.start(["claude.ai"]))).toBe("elsewhere");
    expect(read).toEqual([]);
    expect([...gate.marks()]).toEqual([]);
    await run(reader.start(["claude.ai"], true));
    expect(read).toEqual(["claude.ai"]);
  });

  it("asks before each site: the job lost under a run stops the later sites, which are not marked read", async () => {
    const mine = new Set(["job"]);
    const { reader, gate, read } = setup(mine, () => void mine.delete("job"));
    const outcomes = (await run(reader.start(SEAT_SITES))) as ReadOutcome[];
    expect(read).toEqual([SEAT_SITES[0]]);
    expect(outcomes.map((o) => (o.ok ? "" : o.why))).toEqual(["a fake", "another machine reads this site now", "another machine reads this site now"]);
    expect([...gate.marks().keys()]).toEqual([SEAT_SITES[0]]);
  });
});

describe("bmoreTGIF's mirror under `job-bmoretgif`", () => {
  let root: string;
  let store: Store;
  let written: PublishedDoc[];
  let events: unknown[];
  let held: string | null;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    root = mkdtempSync(join(tmpdir(), "v5-mirror-"));
    store = new Store(":memory:");
    written = [];
    events = [];
    held = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const weekend = (friday: string) => {
    mkdirSync(join(root, friday), { recursive: true });
    writeFileSync(join(root, friday, "issue.json"), JSON.stringify({ weekend: { fri: friday }, assembledAt: "x", sources: [], happenings: [] }));
  };
  const mirror = () =>
    new BmoretgifMirror({
      dir: root,
      store,
      writer: async () => ({ write: async (docs) => void written.push(...docs), remove: async () => {} }),
      record: (event) => events.push(event),
      stateFile: join(root, "state.json"),
      blocked: () => held,
      yieldToLoop: async () => {},
    });

  // Card V5's hookup in main.ts, as a function: the daemon builds the mirror with `gatedMirror(deps, jobGate)`, and the gate it asks is `job-bmoretgif`'s.
  it("asks the daemon's job gate for job-bmoretgif, and no other job, before each write, and writes where it says nothing", async () => {
    weekend("2026-12-18");
    const asked: string[] = [];
    let why: string | null = "job-bmoretgif: held by linuxbox";
    const m = gatedMirror(
      { dir: root, store, writer: async () => ({ write: async (docs) => void written.push(...docs), remove: async () => {} }), record: (event) => events.push(event), stateFile: join(root, "state.json"), yieldToLoop: async () => {} },
      (job) => (asked.push(job), job === BMORETGIF_JOB ? why : null),
    );
    expect(BMORETGIF_JOB).toBe("bmoretgif");
    expect(await m.publish("while held")).toMatchObject({ written: 0, skipped: "job-bmoretgif: held by linuxbox" });
    expect(written).toEqual([]);
    why = null;
    const done = await m.publish("once it is ours");
    expect(done.skipped).toBeUndefined();
    expect(done.written).toBeGreaterThan(0);
    expect(written.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(["bmoretgif"]));
  });

  it("writes nothing and says nothing on a node that does not hold the job, and a node that never published owes nothing", async () => {
    weekend("2026-12-18");
    held = "job-bmoretgif: held by mini";
    const standby = mirror();
    expect(await standby.publish("at start")).toMatchObject({ written: 0, skipped: held });
    expect(written).toEqual([]);
    expect(events).toEqual([]);
    held = null;
    await vi.advanceTimersByTimeAsync(MIRROR_HELD_RETRY_MS * 3);
    expect(written).toEqual([]);
  });

  it("makes a held-back pass once the job is back, writing only what changed here since this node last published", async () => {
    weekend("2026-12-18");
    const m = mirror();
    await m.publish("first");
    written = [];
    held = "job-bmoretgif: held by linuxbox";
    weekend("2026-12-25");
    await m.publish("after an edit");
    await vi.advanceTimersByTimeAsync(MIRROR_HELD_RETRY_MS);
    expect(written).toEqual([]);
    held = null;
    await vi.advanceTimersByTimeAsync(MIRROR_HELD_RETRY_MS);
    await vi.waitFor(() => expect(written.map((d) => d.path).sort()).toEqual(["bmoretgif/2026-12-25", "bmoretgif/meta"]));
  });
});

describe("a feeds pass under way", () => {
  it("asks before each feed and leaves the rest due", async () => {
    const db = new DatabaseSync(":memory:");
    for (const migration of MIGRATIONS) db.exec(migration.sql);
    const feeds: FeedToPoll[] = ["a", "b", "c"].map((n) => ({ profile: "nytimes", url: `https://${n}.example/rss`, everyMs: 60_000 }));
    const polled: string[] = [];
    let blocked: string | null = null;
    const poller = new FeedPoller({ db });
    vi.spyOn(poller, "due").mockImplementation(() => feeds);
    vi.spyOn(poller, "pollOne").mockImplementation(async (feed) => {
      polled.push(feed.url);
      blocked = "job-feeds: held by linuxbox";
      return { url: feed.url, verdict: "fetched", status: 200, items: 0 };
    });
    const scheduler = new FeedScheduler({ db, config: () => ({ profiles: [] }) as never, poller, blocked: () => blocked });
    expect(feedsFrom({ profiles: [] } as never)).toEqual([]);
    expect(await scheduler.tick()).toHaveLength(1);
    expect(polled).toEqual(["https://a.example/rss"]);
    db.close();
  });
});

describe("a front-page run under `job-front-page`", () => {
  const AT_FIVE = new Date("2026-10-29T09:00:30Z");
  const DAY = "2026-10-29";
  const src = (id: string) => ({ id, label: id, profile: "anon", url: `https://${id}.example/` });
  const block: FrontPageConfig = { ...parseConfig(configYaml((d: any) => (d.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: [src("alpha"), src("bravo")] }))).front_page! };
  let root: string;
  let store: Store;
  let steps: string[];
  let events: { type: string }[];
  let held: string | null;
  let loseAt: string | null;
  let writers: number;
  let onePages: number;
  /** The mirror's paths written, where a test publishes for real; null, the mirror is off. */
  let wrote: string[] | null;
  /** The source whose read never ends: the daemon stops there. */
  let hangAt: string | null;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "v5-pages-"));
    store = new Store(":memory:");
    steps = [];
    events = [];
    held = null;
    loseAt = null;
    writers = 0;
    onePages = 0;
    wrote = null;
    hangAt = null;
  });
  afterEach(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const capture = (source: string, day: string): Capture => ({ source, kind: "page", url: `https://${source}.example/`, capturedAt: `${day}T09:00:00.000Z`, text: "x", bytes: 1, links: [] }) as never;
  const pagesHere = () =>
    new FrontPages({
      registry: { store, record: (e: { type: string }) => events.push(e) } as unknown as Registry,
      secrets: { resolve: async () => "k" },
      root,
      config: () => ({ front_page: block, pages: [] }),
      writer: async () => {
        // The mirror asked for to publish. The restore (card FI1) only reads, once, from a node that holds the job; it is not a publish.
        if (!new Error().stack?.includes("restore.ts")) writers += 1;
        return wrote ? { write: async (docs: readonly { path: string }[]) => void wrote!.push(...docs.map((doc) => doc.path)) } as PublishWriter : { off: "a test" };
      },
      record: (e) => events.push(e),
      now: () => AT_FIVE,
      jobBlocked: () => held,
      makeOnePage: (async () => {
        onePages += 1;
        throw new Error("not needed");
      }) as never,
      capture: (async (_deps: unknown, _block: unknown, source: { id: string }, day: string) => {
        steps.push(source.id);
        if (source.id === hangAt) await new Promise(() => undefined);
        if (source.id === loseAt) held = "job-front-page: held by linuxbox";
        return { state: "ok", reason: null, capture: capture(source.id, day), woke: false };
      }) as never,
      organise: (async (input: { capture: Capture }) => ({
        output: { source: input.capture.source, model: "m", thinkingBudget: 1, generatedAt: "x", articles: [], drudge: { splash: [], rows: [], singles: [] } },
        usage: { promptTokens: 1, outputTokens: 1, thinkingTokens: 1 },
        latencyMs: 1,
        dropped: 0,
        shapeBent: 0,
        narrativeCoverage: 0,
        backgroundBytes: 0,
      })) as never,
    });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  const exported = (pages: FrontPages) => pageAdapter({ entry: () => pages.entries()[0]!, parts: () => pages.page("front"), store, now: () => AT_FIVE })!.export() as { runs: Record<string, Record<string, unknown>> };

  it("stops before the next source, publishes nothing, and reads the rest once when the job is back", async () => {
    loseAt = "alpha";
    const pages = pagesHere();
    const runner = pages.page("front")!.runner;
    await runner.runAll("schedule");
    await settle();
    expect(steps).toEqual(["alpha"]);
    expect(store.latestFrontPageRun("bravo", DAY)).toBeNull();
    expect(events.filter((e) => e.type === "front_page.failed")).toEqual([]);
    expect(writers).toBe(0);
    expect(onePages).toBe(0);
    // The next holder is not told the day was run.
    expect(exported(pages).runs[DAY]).toBeUndefined();
    held = null;
    loseAt = null;
    expect(await runner.tick()).toBe(true);
    await settle();
    expect(steps).toEqual(["alpha", "bravo"]);
    expect(writers).toBeGreaterThan(0);
    expect(Object.keys(exported(pages).runs[DAY]!)).toEqual(["alpha", "bravo"]);
    expect(await runner.catchUp()).toBe(false);
  });

  it("lost during the last source, publishes only once the job is back, reading nothing again", async () => {
    loseAt = "bravo";
    const pages = pagesHere();
    const runner = pages.page("front")!.runner;
    await runner.runAll("schedule");
    await settle();
    expect(writers).toBe(0);
    held = null;
    loseAt = null;
    await runner.tick();
    await settle();
    expect(steps).toEqual(["alpha", "bravo"]);
    expect(writers).toBeGreaterThan(0);
  });

  it("is not taken up again where another node's state says the day was run", async () => {
    loseAt = "alpha";
    const pages = pagesHere();
    const runner = pages.page("front")!.runner;
    await runner.runAll("schedule");
    const adapter = pageAdapter({ entry: () => pages.entries()[0]!, parts: () => pages.page("front"), store, now: () => AT_FIVE })!;
    adapter.import({ runs: { [DAY]: { alpha: { s: "ok", at: `${DAY}T09:10:00.000Z` }, bravo: { s: "ok", at: `${DAY}T09:11:00.000Z` } } } }, { node: "linuxbox", updatedAt: null });
    held = null;
    loseAt = null;
    await runner.tick();
    await settle();
    expect(steps).toEqual(["alpha"]);
  });

  it("by hand on a node that did not hold the job when it began, reads every source and publishes nothing", async () => {
    held = "job-front-page: held by mini";
    await pagesHere().page("front")!.runner.runAll("refresh");
    await settle();
    expect(steps).toEqual(["alpha", "bravo"]);
    expect(writers).toBe(0);
    expect(onePages).toBe(0);
  });

  /** Card V5b: a daemon stopped in the middle, and the one that starts after it on the same files and store. */
  const ofDay = (day: string) => (wrote ?? []).filter((path) => path.includes(day));

  it("HB2: says the page's job is running while a run is under way, and not before or after; nothing is made for a page never asked for", async () => {
    hangAt = "bravo";
    const pages = pagesHere();
    expect(pages.jobRunning("front-page")).toBe(false);
    expect(pages.jobRunning("localnews")).toBe(false);
    const run = pages.page("front")!.runner.runAll("schedule");
    await settle();
    expect(pages.jobRunning("front-page")).toBe(true);
    expect(pages.jobRunning("localnews")).toBe(false);
    hangAt = null;
    void run;
  });

  it("a daemon stopped in the middle publishes nothing of the day at its next start, reads what is left once, then publishes the whole day", async () => {
    wrote = [];
    hangAt = "bravo";
    void pagesHere().page("front")!.runner.runAll("schedule");
    await settle();
    expect(steps).toEqual(["alpha", "bravo"]);
    // The next daemon.
    hangAt = null;
    const next = pagesHere();
    const runner = next.page("front")!.runner;
    store.abandonFrontPageRuns(AT_FIVE.toISOString());
    next.publishAll("at start");
    await settle();
    expect(writers).toBe(1);
    expect(ofDay(DAY)).toEqual([]);
    expect(exported(next).runs[DAY]).toBeUndefined();
    expect(await runner.catchUp()).toBe(true);
    await settle();
    expect(steps).toEqual(["alpha", "bravo", "bravo"]);
    expect(ofDay(DAY)).toEqual(expect.arrayContaining([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/bravo`]));
    expect(await runner.catchUp()).toBe(false);
    // And a start after a whole day is as it always was.
    expect(pagesHere().page("front")!.runner.unfinishedDays().size).toBe(0);
  });

  it("an earlier day left half read stays unpublished, and today's run is its own", async () => {
    wrote = [];
    const before = "2026-10-28";
    const pages = pagesHere();
    const { files } = pages.page("front")!;
    files.writeOutput(before, { source: "alpha", model: "m", thinkingBudget: 1, generatedAt: "x", articles: [], drudge: { splash: [], rows: [], singles: [] } } as never);
    files.writeUnfinished({ [before]: "open" });
    const next = pagesHere();
    await next.page("front")!.runner.runAll("schedule");
    await settle();
    expect(ofDay(DAY).length).toBeGreaterThan(0);
    expect(ofDay(before)).toEqual([]);
  });

  it("a day another node ran stays its own after a restart: not read again and not published over", async () => {
    wrote = [];
    loseAt = "alpha";
    const pages = pagesHere();
    await pages.page("front")!.runner.runAll("schedule");
    pages.page("front")!.runner.dayRanElsewhere(DAY);
    held = null;
    loseAt = null;
    const next = pagesHere();
    expect(await next.page("front")!.runner.catchUp()).toBe(false);
    next.publishAll("at start");
    await settle();
    expect(steps).toEqual(["alpha"]);
    expect(ofDay(DAY)).toEqual([]);
  });

  /** Card V6: after a restart the hold comes a moment later than the start's own publish does. */
  it("makes a start's publish once the job comes to this node, once, and never where this node has not published before", async () => {
    wrote = [];
    await pagesHere().page("front")!.runner.runAll("schedule");
    await settle();
    expect(ofDay(DAY).length).toBeGreaterThan(0);
    held = "job-front-page: held by mini";
    const next = pagesHere();
    const asked = vi.spyOn(next.page("front")!.publisher, "publish");
    next.publishAll("at start");
    await next.tick();
    expect(asked).not.toHaveBeenCalled();
    held = null;
    await next.tick();
    await next.tick();
    await settle();
    expect(asked.mock.calls.filter(([why]) => why.includes("held back"))).toHaveLength(1);
    expect(asked.mock.calls[0]![0]).toBe("at start, held back until this node had the job");
  });

  it("makes no held-back publish on a node that never published the page", async () => {
    held = "job-front-page: held by mini";
    const next = pagesHere();
    const asked = vi.spyOn(next.page("front")!.publisher, "publish");
    next.publishAll("at start");
    held = null;
    await next.tick();
    await settle();
    expect(asked.mock.calls.filter(([why]) => why.includes("held back"))).toEqual([]);
  });
});

describe("the engine probe", () => {
  afterEach(() => setGoogleSearchProfile("anon"));

  it("passes over an engine whose profile is another node's and probes the next due one", async () => {
    await loadEngines();
    setGoogleSearchProfile("gsearch");
    const registry = new Registry({ config: parseConfig(configYaml()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const now = Date.now();
    scheduleUnseen(registry, now);
    for (const id of engineIds()) if (id === "google" || id === "quodb") registry.store.setEngineHealth({ ...registry.store.engineHealth(id)!, checked_at: new Date(now - PROBE_EVERY_MS - 1000).toISOString() });
    expect(dueEngine(registry, now)).toBe("google");
    registry.holds = { useBlocked: (identity: string) => identity === "gsearch" } as never;
    probed.length = 0;
    await new MaintenanceScheduler({ registry, logger: pino({ level: "silent" }) }).tick(now);
    expect(probed).toEqual(["quodb"]);
  });
});
