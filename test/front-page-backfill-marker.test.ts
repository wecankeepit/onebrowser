/**
 * Card S1c: a start's backfill walks only what is new since the last one, and leaves the index and the outputs exactly as a full walk does.
 */
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store/index.ts";
import { FrontPageFiles, type Capture, type Output } from "../src/front-page/files.ts";
import { BACKFILL_MARKER_NAME } from "../src/front-page/backfill-marker.ts";
import { FrontPageRunner } from "../src/front-page/runner.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import type { Registry } from "../src/registry/index.ts";

const SOURCES = ["alpha", "bravo", "charlie"].map((id) => ({ id, label: id.toUpperCase(), profile: `p-${id}`, url: `https://${id}.example.test/` }));
const BLOCK = { enabled: true, hour: 5, timezone: "America/New_York", sources: SOURCES, retention_days: 7, redact: [] } as unknown as FrontPageConfig;

const capture = (source: string, day: string, n: number): Capture => ({
  source,
  url: `https://${source}.example.test/`,
  finalUrl: `https://${source}.example.test/`,
  title: source,
  capturedAt: `${day}T09:00:00.000Z`,
  text: "x",
  links: Array.from({ length: n }, (_, i) => ({ n: i + 1, url: `https://${source}.example.test/${day}/${i}`, text: `s${i}` })),
  bytes: 1,
  truncated: false,
  scroll: { steps: 1, settled: true },
});
const output = (source: string, n: number): Output => ({
  source,
  model: "m",
  thinkingBudget: 0,
  generatedAt: "x",
  articles: Array.from({ length: n }, (_, i) => ({ n: i + 1, line: "" })),
  drudge: { splash: [], rows: [], singles: [] },
  narrative: { paragraphs: [] },
  storyLinks: n,
});

interface World {
  store: Store;
  files: FrontPageFiles;
  runner: FrontPageRunner;
}
let root: string;
const worlds: World[] = [];

function world(name: string): World {
  const store = new Store(":memory:");
  const files = new FrontPageFiles(join(root, name));
  const registry = { store, record: () => undefined } as unknown as Registry;
  const runner = new FrontPageRunner({ registry, files, secrets: { resolve: async () => "k" }, block: () => BLOCK, now: () => new Date("2026-10-30T10:00:00Z") } as never);
  const w = { store, files, runner };
  worlds.push(w);
  return w;
}

/** A capture on disk with no output (the older sort), or with an output that has no links yet (what the second backfill completes). */
function put(w: World, day: string, source: string, kind: "capture" | "unlinked"): void {
  w.files.writeCapture(day, capture(source, day, 3));
  if (kind === "unlinked") w.files.writeOutput(day, output(source, 3));
}

const rowsOf = (w: World) => w.store.frontPageIndexSummary();
const snapshot = (w: World) => ({
  index: [...rowsOf(w)].map(([source, days]) => [source, [...days]]),
  outputs: w.files.days().flatMap((day) => w.files.sourcesOn(day).map((source) => [day, source, JSON.stringify(w.files.readOutput(day, source))])),
});

beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "backfill-marker-"))));
afterEach(() => {
  for (const w of worlds.splice(0)) w.store.close();
  rmSync(root, { recursive: true, force: true });
});

const STAGE_ONE: [string, string, "capture" | "unlinked"][] = [
  ["2026-10-01", "alpha", "unlinked"],
  ["2026-10-01", "bravo", "capture"],
  ["2026-10-02", "alpha", "unlinked"],
  ["2026-10-02", "charlie", "capture"],
];
const STAGE_TWO: [string, string, "capture" | "unlinked"][] = [
  ["2026-10-03", "alpha", "unlinked"],
  ["2026-10-03", "bravo", "capture"],
];

describe("the start's backfill with a marker", () => {
  it("walks only what is new, and leaves the index and the outputs as a full walk does", async () => {
    const marked = world("marked");
    const full = world("full");
    for (const [day, source, kind] of STAGE_ONE) put(marked, day, source, kind);
    expect(await marked.runner.start({ clock: false })).toMatchObject({ indexed: 12, linked: 2, walked: 4, skipped: 0 });
    expect(existsSync(join(marked.files.dir, BACKFILL_MARKER_NAME))).toBe(true);
    // A second start reads none of them.
    const read = vi.spyOn(marked.files, "readCaptureAsync");
    expect(await marked.runner.start({ clock: false })).toMatchObject({ indexed: 0, linked: 0, walked: 0, skipped: 4, captures: 4 });
    expect(read).not.toHaveBeenCalled();
    // Two more captures arrive: those are the only ones read.
    for (const [day, source, kind] of STAGE_TWO) put(marked, day, source, kind);
    read.mockClear();
    expect(await marked.runner.start({ clock: false })).toMatchObject({ indexed: 6, linked: 1, walked: 2, skipped: 4 });
    // The same data walked in full, once, with no marker at all.
    for (const [day, source, kind] of [...STAGE_ONE, ...STAGE_TWO]) put(full, day, source, kind);
    expect(await full.runner.backfillIndex()).toBe(18);
    expect(await full.runner.backfillOutputLinks()).toBe(3);
    expect(snapshot(marked)).toEqual(snapshot(full));
  });

  it("walks a capture again when its file changed, and when the index has lost its rows", async () => {
    const w = world("rewrite");
    put(w, "2026-10-01", "alpha", "unlinked");
    await w.runner.start({ clock: false });
    // The capture is rewritten with more links (a refresh): its stamp is new, so it is walked and the new addresses indexed.
    w.files.writeCapture("2026-10-01", capture("alpha", "2026-10-01", 5));
    expect(await w.runner.start({ clock: false })).toMatchObject({ indexed: 2, walked: 1, skipped: 0 });
    // The store is replaced by an empty one (a restore): the marker says walked, the index says otherwise, so it is walked.
    const fresh = new Store(":memory:");
    const registry = { store: fresh, record: () => undefined } as unknown as Registry;
    const again = new FrontPageRunner({ registry, files: w.files, secrets: { resolve: async () => "k" }, block: () => BLOCK, now: () => new Date("2026-10-30T10:00:00Z") } as never);
    expect(await again.start({ clock: false })).toMatchObject({ indexed: 5, walked: 1, skipped: 0 });
    fresh.close();
  });

  it("walks everything when the marker is missing, damaged or of another version, with the same result", async () => {
    const w = world("damaged");
    for (const [day, source, kind] of STAGE_ONE) put(w, day, source, kind);
    await w.runner.start({ clock: false });
    const before = JSON.stringify(snapshot(w));
    for (const bad of ["{nope", JSON.stringify({ version: 2, index: {}, links: {} })]) {
      writeFileSync(join(w.files.dir, BACKFILL_MARKER_NAME), bad);
      expect(await w.runner.start({ clock: false })).toMatchObject({ indexed: 0, linked: 0, walked: 4, skipped: 0 });
      expect(JSON.stringify(snapshot(w))).toBe(before);
    }
  });

  it("completes an output's links once, marks the output as written, and does not read it again", async () => {
    const w = world("links");
    put(w, "2026-10-01", "alpha", "unlinked");
    expect(await w.runner.start({ clock: false })).toMatchObject({ linked: 1 });
    const readOutput = vi.spyOn(w.files, "readOutputAsync");
    expect(await w.runner.start({ clock: false })).toMatchObject({ linked: 0 });
    expect(readOutput).not.toHaveBeenCalled();
    // Left in the past, an output touched later is read again and found complete.
    const file = join(w.files.dir, "2026-10-01", "alpha", "output.json");
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);
    expect(await w.runner.start({ clock: false })).toMatchObject({ linked: 0 });
    expect(readOutput).toHaveBeenCalledTimes(1);
  });
  it("marks a capture the retention pruned (file gone, index rows kept) and skips it from then on; a restored store, with no rows for it, is looked at every start (card S1d)", async () => {
    const w = world("pruned");
    put(w, "2026-10-01", "alpha", "unlinked");
    put(w, "2026-10-02", "bravo", "capture");
    expect(await w.runner.start({ clock: false })).toMatchObject({ indexed: 6, walked: 2, skipped: 0 });
    // Retention removes the old capture's file; the index keeps its rows.
    rmSync(join(w.files.dir, "2026-10-01", "alpha", "capture.json"));
    const read = vi.spyOn(w.files, "readCaptureAsync");
    // This start finds it gone and marks it (one read, which says null); the other is skipped as before.
    expect(await w.runner.start({ clock: false })).toMatchObject({ indexed: 0, walked: 1, skipped: 1 });
    expect(read).toHaveBeenCalledTimes(1);
    read.mockClear();
    // From then on neither is read.
    expect(await w.runner.start({ clock: false })).toMatchObject({ indexed: 0, walked: 0, skipped: 2, captures: 2 });
    expect(read).not.toHaveBeenCalled();
    // A capture file that comes back is a new stamp: it is walked, and its marker is the file's again.
    w.files.writeCapture("2026-10-01", capture("alpha", "2026-10-01", 4));
    expect(await w.runner.start({ clock: false })).toMatchObject({ indexed: 1, walked: 1, skipped: 1 });
    expect(await w.runner.start({ clock: false })).toMatchObject({ walked: 0, skipped: 2 });

    // A store restored with no rows for that source and day: the marker says pruned, the index says nothing, so it is looked at every start and
    // never marked (a capture that was lost with the store is not claimed as walked).
    rmSync(join(w.files.dir, "2026-10-01", "alpha", "capture.json"));
    await w.runner.start({ clock: false });
    const fresh = new Store(":memory:");
    const registry = { store: fresh, record: () => undefined } as unknown as Registry;
    const restored = new FrontPageRunner({ registry, files: w.files, secrets: { resolve: async () => "k" }, block: () => BLOCK, now: () => new Date("2026-10-30T10:00:00Z") } as never);
    expect(await restored.start({ clock: false })).toMatchObject({ walked: 2, skipped: 0 });
    expect(await restored.start({ clock: false })).toMatchObject({ walked: 1, skipped: 1 });
    expect(await restored.start({ clock: false })).toMatchObject({ walked: 1, skipped: 1 });
    fresh.close();
  });
});

/**
 * Card W1c: the backfill never holds the event loop for long, warm or cold. At kick120 and kick121 the synchronous pass held it 10 s on a cold disk.
 * A timer runs through it: a start over many entries (a first walk, then a marked one) lets a 1 ms timer fire many times in between.
 */
describe("the start's backfill lets the event loop turn (card W1c)", () => {
  const DAYS = 150;
  const dayOf = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
  const ticksDuring = async <T>(run: () => Promise<T>): Promise<{ result: T; ticks: number; longestGapMs: number }> => {
    let ticks = 0;
    let last = performance.now();
    let longest = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      ticks += 1;
    }, 1);
    try {
      const result = await run();
      return { result, ticks, longestGapMs: longest };
    } finally {
      clearInterval(timer);
    }
  };

  it("runs a timer through a first walk and through a marked one over hundreds of captures, and the result is the full walk's", async () => {
    const w = world("many");
    const full = world("many-full");
    for (let i = 0; i < DAYS; i++) for (const source of ["alpha", "bravo"]) put(w, dayOf(i), source, i % 5 === 0 ? "unlinked" : "capture");
    for (let i = 0; i < DAYS; i++) for (const source of ["alpha", "bravo"]) put(full, dayOf(i), source, i % 5 === 0 ? "unlinked" : "capture");

    const first = await ticksDuring(() => w.runner.start({ clock: false }));
    expect(first.result).toMatchObject({ indexed: DAYS * 2 * 3, walked: DAYS * 2, skipped: 0, linked: (DAYS / 5) * 2 });
    expect(first.ticks).toBeGreaterThan(20);

    const second = await ticksDuring(() => w.runner.start({ clock: false }));
    expect(second.result).toMatchObject({ indexed: 0, linked: 0, walked: 0, skipped: DAYS * 2, captures: DAYS * 2 });
    expect(second.ticks).toBeGreaterThan(5);
    // Where the time went, from the run: every part is a whole number of ms and the longest step is no more than the whole.
    for (const part of ["summaryMs", "listMs", "statMs", "walkMs", "longestMs"] as const) expect(Number.isInteger(second.result[part]), part).toBe(true);
    expect(second.result.longestMs!).toBeLessThanOrEqual(second.result.indexMs! + second.result.linkMs!);

    // The same index and outputs as a walk with no marker (the existing equality, here over the larger tree).
    expect(await full.runner.backfillIndex()).toBe(DAYS * 2 * 3);
    expect(await full.runner.backfillOutputLinks()).toBe((DAYS / 5) * 2);
    expect(snapshot(w)).toEqual(snapshot(full));
  });

  it("the index summary read a source at a time is the whole summary", () => {
    const w = world("summary");
    for (const [day, source, kind] of [...STAGE_ONE, ...STAGE_TWO]) put(w, day, source, kind);
    for (const day of w.files.days()) for (const source of w.files.sourcesOn(day)) w.store.indexFrontPageCapture(day, source, w.files.readCapture(day, source)!.links, `${day}T09:00:00.000Z`);
    const whole = w.store.frontPageIndexSummary();
    const parts = new Map(w.store.frontPageIndexSources().map((source) => [source, w.store.frontPageIndexSummaryOf(source)]));
    expect(parts).toEqual(whole);
    expect([...parts.keys()]).toEqual(["alpha", "bravo", "charlie"]);
    expect(w.store.frontPageIndexSummaryOf("nobody").size).toBe(0);
    expect(new Store(":memory:").frontPageIndexSources()).toEqual([]);
  });

  it("the async file questions answer as the synchronous ones do", async () => {
    const w = world("async");
    for (const [day, source, kind] of [...STAGE_ONE, ...STAGE_TWO]) put(w, day, source, kind);
    expect(await w.files.daysAsync()).toEqual(w.files.days());
    for (const day of [...w.files.days(), "2026-12-31"]) {
      expect((await w.files.sourcesOnAsync(day)).sort()).toEqual(w.files.sourcesOn(day).sort());
      for (const source of ["alpha", "bravo", "charlie", "zulu"]) {
        for (const name of ["capture.json", "output.json"] as const) expect(await w.files.stampAsync(day, source, name), `${day} ${source} ${name}`).toBe(w.files.stamp(day, source, name));
        expect(await w.files.readCaptureAsync(day, source)).toEqual(w.files.readCapture(day, source));
        expect(await w.files.readOutputAsync(day, source)).toEqual(w.files.readOutput(day, source));
      }
    }
  });
});
