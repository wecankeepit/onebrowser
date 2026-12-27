/**
 * M30 (d): the run — sources in order, one at a time, never blocking each
 * other, each attempt recorded — and its clock. Capture and model are faked;
 * the store is real (in memory), the files real (in a temporary directory).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";
import { FrontPageFiles, type Capture } from "../src/front-page/files.ts";
import { CATCH_UP_DELAY_MS, FrontPageRunner } from "../src/front-page/runner.ts";
import { ModelError } from "../src/front-page/model.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import type { Registry } from "../src/registry/index.ts";
import type { CaptureOutcome } from "../src/front-page/capture.ts";

const SOURCES = ["alpha", "bravo", "charlie"].map((id) => ({ id, label: id.toUpperCase(), profile: `p-${id}`, url: `https://${id}.example.test/` }));
const block = (over: Partial<FrontPageConfig> = {}): FrontPageConfig =>
  ({
    enabled: true,
    hour: 5,
    timezone: "America/New_York",
    model: "gemini-2.5-flash",
    api_key: "env:GEMINI_API_KEY",
    thinking_budget: 1024,
    max_input_bytes: 300_000,
    background_bytes: 60_000,
    retention_days: 7,
    redact: [],
    sources: SOURCES,
    ...over,
  }) as FrontPageConfig;

const captureOf = (source: string, day = "2026-10-04"): Capture => ({
  source,
  url: `https://${source}.example.test/`,
  finalUrl: `https://${source}.example.test/`,
  title: source,
  capturedAt: `${day}T09:00:00.000Z`,
  text: `${day} ⟦1⟧ story`,
  links: [{ n: 1, url: `https://${source}.example.test/2026/10/04/a-b-c`, text: "story" }],
  bytes: 20,
  truncated: false,
  scroll: { steps: 2, settled: true },
});

let root: string;
let store: Store;
let files: FrontPageFiles;
let events: { type: string; msg: string }[];
let registry: Registry;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "front-runner-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  events = [];
  registry = { store, record: (e: { type: string; msg: string }) => events.push(e) } as unknown as Registry;
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const AT_SIX = new Date("2026-10-04T10:00:00Z"); // 06:00 in New York
const secrets = { resolve: async () => "zz-key" };

function runner(over: { capture?: (source: string) => CaptureOutcome | Promise<CaptureOutcome>; organise?: (label: string, yesterday: Capture | null) => unknown; now?: () => Date; block?: FrontPageConfig | null; secrets?: { resolve: () => Promise<string> }; keyOptional?: () => boolean } = {}) {
  const order: string[] = [];
  const background: (string | null)[] = [];
  const r = new FrontPageRunner({
    registry,
    files,
    secrets: over.secrets ?? secrets,
    ...(over.keyOptional ? { keyOptional: over.keyOptional } : {}),
    block: () => (over.block === undefined ? block() : over.block),
    now: over.now ?? (() => AT_SIX),
    capture: (async (_deps: unknown, _block: unknown, source: { id: string }, day: string) => {
      order.push(source.id);
      const outcome = await (over.capture ?? ((id: string) => ({ state: "ok", reason: null, capture: captureOf(id, day), woke: id === "alpha" })))(source.id);
      if (outcome.capture) files.writeCapture(day, outcome.capture);
      return outcome;
    }) as never,
    organise: (async (input: { label: string; capture: Capture; yesterday: Capture | null }) => {
      background.push(input.yesterday ? input.yesterday.capturedAt.slice(0, 10) : null);
      const custom = over.organise?.(input.label, input.yesterday);
      if (custom instanceof Error) throw custom;
      return {
        output: { source: input.capture.source, model: "gemini-2.5-flash", thinkingBudget: 1024, generatedAt: "x", articles: [{ n: 1, line: "a line" }], drudge: { splash: [], rows: [], singles: [] } },
        usage: { promptTokens: 1000, outputTokens: 100, thinkingTokens: 50 },
        latencyMs: 1234,
        dropped: 0,
        shapeBent: input.label === "ALPHA" ? 2 : 0,
        narrativeCoverage: 0.75,
        backgroundBytes: 10,
      };
    }) as never,
  });
  return { r, order, background };
}

describe("a run", () => {
  it("reads every source in the block's order, one after another, and records each attempt with what it measured", async () => {
    const { r, order } = runner();
    expect(await r.runAll("refresh")).toEqual({ started: true });
    expect(order).toEqual(["alpha", "bravo", "charlie"]);
    expect(store.latestFrontPageRun("alpha", "2026-10-04")).toMatchObject({
      state: "ok",
      woke: true,
      input_bytes: 20,
      prompt_tokens: 1000,
      output_tokens: 100,
      thinking_tokens: 50,
      latency_ms: 1234,
      model: "gemini-2.5-flash",
      shape_bent: 2,
      narrative_coverage: 0.75,
    });
    expect(store.latestFrontPageRun("bravo", "2026-10-04")).toMatchObject({ state: "ok", woke: false });
    expect(files.readOutput("2026-10-04", "charlie")!.articles).toHaveLength(1);
    expect(events.filter((e) => e.type === "front_page.read")).toHaveLength(3);
    expect(r.status).toMatchObject({ running: false, current: null, sources: SOURCES.map((s) => ({ id: s.id, state: "ok" })) });
  });

  it("does not let a walled, failed or model-failed source stop the ones after it", async () => {
    const { r, order } = runner({
      capture: (id) =>
        id === "alpha"
          ? { state: "walled", reason: "a captcha on alpha", capture: null, woke: true }
          : { state: "ok", reason: null, capture: captureOf(id), woke: false },
      organise: (label) => (label === "BRAVO" ? new ModelError("the model answered HTTP 500") : undefined),
    });
    await r.runAll("schedule");
    expect(order).toEqual(["alpha", "bravo", "charlie"]);
    expect(store.latestFrontPageRun("alpha", "2026-10-04")).toMatchObject({ state: "walled", reason: "a captcha on alpha", woke: true });
    expect(store.latestFrontPageRun("bravo", "2026-10-04")).toMatchObject({ state: "failed", reason: "model: the model answered HTTP 500", input_bytes: 20 });
    expect(store.latestFrontPageRun("charlie", "2026-10-04")).toMatchObject({ state: "ok" });
    expect(events.filter((e) => e.type === "front_page.failed").map((e) => e.msg)).toEqual([
      "alpha: walled: a captcha on alpha",
      "bravo: failed: model: the model answered HTTP 500",
    ]);
  });

  it("fails every source with the reason, and never prints the key, when the key cannot be had", async () => {
    const { r } = runner({ secrets: { resolve: async () => { const e = new Error("zz-secret-detail"); e.name = "SecretError"; throw e; } } });
    await r.runAll("refresh");
    for (const s of SOURCES) {
      expect(store.latestFrontPageRun(s.id, "2026-10-04")).toMatchObject({ state: "failed", reason: "the model's key is not available (SecretError)" });
    }
    expect(JSON.stringify(events)).not.toContain("zz-secret-detail");
  });

  it("on a node that may go without the key (card J1c): reads and indexes every source, calls no model, and ends each `skipped` with an info line", async () => {
    const resolve = async () => {
      const e = new Error("zz-secret-detail");
      e.name = "SecretError";
      throw e;
    };
    const { r, background } = runner({ secrets: { resolve }, keyOptional: () => true });
    await r.runAll("refresh");
    expect(background).toEqual([]);
    for (const s of SOURCES) {
      expect(store.latestFrontPageRun(s.id, "2026-10-04")).toMatchObject({ state: "skipped", reason: "the model's key is not available (SecretError); read and indexed here, nothing was sent to a model", input_bytes: 20 });
      expect(files.readCapture("2026-10-04", s.id)).not.toBeNull();
      expect(files.readOutput("2026-10-04", s.id)).toBeNull();
      expect(store.frontPageIndexDays(s.id)).toEqual(["2026-10-04"]);
    }
    expect(events.filter((e) => e.type === "front_page.failed").map((e) => (e as { level?: string }).level)).toEqual(SOURCES.map(() => "info"));
    expect(JSON.stringify(events)).not.toContain("zz-secret-detail");
  });

  it("gives the model the most recent earlier capture of the same source as yesterday", async () => {
    files.writeCapture("2026-10-02", captureOf("alpha", "2026-10-02"));
    files.writeCapture("2026-10-03", captureOf("bravo", "2026-10-03"));
    const { r, background } = runner();
    await r.runAll("refresh");
    expect(background).toEqual(["2026-10-02", "2026-10-03", null]);
  });

  it("reads one named source alone, and starts nothing for a name the block does not have", async () => {
    const { r, order } = runner();
    expect(await r.runAll("refresh", "bravo")).toEqual({ started: true });
    expect(order).toEqual(["bravo"]);
    expect(r.status.sources).toEqual([{ id: "bravo", state: "ok" }]);
    expect(await r.runAll("refresh", "nosuch")).toEqual({ started: false });
    expect(order).toEqual(["bravo"]);
  });

  it("is one at a time: a second run while one is going is refused, not queued", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { r, order } = runner({
      capture: async (id) => {
        if (id === "alpha") await gate;
        return { state: "ok", reason: null, capture: captureOf(id), woke: false };
      },
    });
    const first = r.runAll("refresh");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(r.status).toMatchObject({ running: true, current: "alpha", why: "refresh" });
    expect(await r.runAll("refresh")).toEqual({ started: false });
    release();
    await first;
    expect(order).toEqual(["alpha", "bravo", "charlie"]);
  });

  it("prunes captures past the retention before it starts, and keeps outputs", async () => {
    files.writeCapture("2026-09-20", captureOf("alpha", "2026-09-20"));
    files.writeOutput("2026-09-20", { source: "alpha", model: "m", thinkingBudget: 0, generatedAt: "x", articles: [], drudge: { splash: [], rows: [], singles: [] } });
    await runner().r.runAll("refresh");
    // The old capture is gone; its output stays as the archive.
    expect(files.readCapture("2026-09-20", "alpha")).toBeNull();
    expect(files.readOutput("2026-09-20", "alpha")).not.toBeNull();
  });
});

describe("the clock", () => {
  it("runs at the block's hour in its zone, once that day", async () => {
    let now = new Date("2026-10-04T09:00:00Z"); // 05:00 in New York
    const { r, order } = runner({ now: () => now });
    expect(await r.tick()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(["alpha", "bravo", "charlie"]);
    now = new Date("2026-10-04T09:30:00Z");
    expect(await r.tick()).toBe(false);
    now = new Date("2026-10-04T13:00:00Z"); // 09:00: not the hour
    expect(await r.tick()).toBe(false);
  });

  it("does nothing when the block is off or absent", async () => {
    const at5 = () => new Date("2026-10-04T09:00:00Z");
    expect(await runner({ now: at5, block: block({ enabled: false }) }).r.tick()).toBe(false);
    expect(await runner({ now: at5, block: null }).r.tick()).toBe(false);
    expect(await runner({ now: at5, block: block({ enabled: false }) }).r.catchUp()).toBe(false);
  });

  it("catches up once on a late start, only when nothing was attempted today and the hour has passed", async () => {
    const early = runner({ now: () => new Date("2026-10-04T07:00:00Z") }); // 03:00
    expect(await early.r.catchUp()).toBe(false);

    store.startFrontPageRun("alpha", "2026-10-04", "2026-10-04T09:00:00.000Z", null);
    expect(await runner().r.catchUp()).toBe(false);
  });

  it("catches up when the day has nothing, and the tick does not run it twice", async () => {
    const { r, order } = runner();
    expect(await r.catchUp()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toHaveLength(3);
  });

  it("leaves a start inside the hour to the catch-up: the tick waits out the delay after start", async () => {
    let now = new Date("2026-10-04T09:00:30Z");
    const { r, order } = runner({ now: () => now });
    await r.start();
    expect(await r.tick()).toBe(false);
    now = new Date(now.getTime() + CATCH_UP_DELAY_MS + 1_000);
    expect(await r.tick()).toBe(true);
    r.stop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toHaveLength(3);
  });

  /** Task 4, 4 October 2026: the morning after replaces today as latest and keeps today as yesterday. */
  it("makes the next morning's 05:00 run the latest, and today's capture its yesterday, keeping both", async () => {
    let now = AT_SIX; // 4 October, 06:00 New York: today's run
    const { r, background } = runner({ now: () => now });
    await r.runAll("refresh");
    expect(files.latestOutput("alpha", "2026-10-04")!.day).toBe("2026-10-04");

    now = new Date("2026-10-05T09:00:00Z"); // 5 October, 05:00 New York
    expect(await r.tick()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The 5th's run was given the 4th's capture as yesterday, for every source.
    expect(background.slice(3)).toEqual(["2026-10-04", "2026-10-04", "2026-10-04"]);
    for (const s of SOURCES) {
      expect(files.latestOutput(s.id, "2026-10-05")!.day, s.id).toBe("2026-10-05");
      expect(files.latestCaptureBefore(s.id, "2026-10-05")!.day, s.id).toBe("2026-10-04");
      expect(store.latestFrontPageRun(s.id, "2026-10-05"), s.id).toMatchObject({ state: "ok" });
    }
    // Both days kept: seven days' retention.
    expect(files.days()).toEqual(["2026-10-05", "2026-10-04"]);
  });

  /** M31: the archive's index. */
  it("indexes every capture it reads, even when the model then fails", async () => {
    const { r } = runner({ organise: (label) => (label === "BRAVO" ? new ModelError("the model answered HTTP 500") : undefined) });
    await r.runAll("refresh");
    for (const s of SOURCES) expect(store.frontPageIndexed(s.id, "2026-10-04").size, s.id).toBe(1);
  });

  it("backfills the index from the captures on disk at start, and a second start adds nothing", async () => {
    files.writeCapture("2026-10-02", captureOf("alpha", "2026-10-02"));
    files.writeCapture("2026-10-03", captureOf("bravo", "2026-10-03"));
    const { r } = runner();
    // The start says what it did, to the caller for the log and in the events.
    const started = await r.start();
    expect(started).toMatchObject({ indexed: 2, linked: 0, error: null, captures: 2 });
    // Card S1b: the start says how long each part of the backfill took, for the start-up log line.
    expect(Number.isInteger(started.indexMs) && started.indexMs! >= 0).toBe(true);
    expect(Number.isInteger(started.linkMs) && started.linkMs! >= 0).toBe(true);
    r.stop();
    expect(events.find((e) => e.type === "front_page.backfilled")).toMatchObject({
      level: "info",
      msg: "index: 2 rows added; outputs: 0 given their links",
    });
    expect(await r.start()).toMatchObject({ indexed: 0, linked: 0, error: null, captures: 2 });
    r.stop();
    expect(await r.backfillIndex()).toBe(0);
    expect(store.frontPageIndexed("alpha", "2026-10-02").size).toBe(1);
    expect(store.frontPageIndexedBefore("bravo", "2026-10-04")).toBe("2026-10-03");
  });

  it("writes each output with the links its numbers use, and completes older outputs once", async () => {
    const { r } = runner();
    await r.runAll("refresh");
    expect(files.readOutput("2026-10-04", "alpha")!.links).toEqual([{ n: 1, url: "https://alpha.example.test/2026/10/04/a-b-c", text: "story" }]);
    files.writeCapture("2026-10-03", captureOf("bravo", "2026-10-03"));
    files.writeOutput("2026-10-03", { source: "bravo", model: "m", thinkingBudget: 0, generatedAt: "x", articles: [{ n: 1, line: "l" }], drudge: { splash: [], rows: [], singles: [] } });
    expect(await r.backfillOutputLinks()).toBe(1);
    expect(await r.backfillOutputLinks()).toBe(0);
    expect(files.readOutput("2026-10-03", "bravo")!.links).toHaveLength(1);
  });

  /** M34: the mirror publishes after a run; nothing it does can hold the run up or fail it. */
  it("calls afterRun with the day once a run ends, and a throwing one does not fail the run", async () => {
    const days: string[] = [];
    const withHook = new FrontPageRunner({
      registry,
      files,
      secrets,
      block,
      now: () => AT_SIX,
      capture: (async () => ({ state: "skipped", reason: "x", capture: null, woke: false })) as never,
      afterRun: (day) => {
        days.push(day);
        throw new Error("the mirror's own problem");
      },
    });
    expect(await withHook.runAll("refresh")).toEqual({ started: true });
    expect(days).toEqual(["2026-10-04"]);
  });

  it("closes an attempt a stopped daemon left running when it starts", async () => {
    store.startFrontPageRun("alpha", "2026-10-04", "2026-10-04T09:00:00.000Z", null);
    const { r } = runner();
    await r.start();
    r.stop();
    expect(store.latestFrontPageRun("alpha", "2026-10-04")).toMatchObject({ state: "failed" });
  });
});
