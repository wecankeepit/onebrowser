/**
 * Card S1c: the calendar's cells are kept, and a publish rebuilds only the days whose output or index changed, with the same document each way
 * (hash-equal, as fix A's units are).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarDays, type FrontPageDeps } from "../src/api/front-page.ts";
import { CalendarCells, previousIndexed } from "../src/front-page/calendar-cells.ts";
import { FrontPageFiles, type Capture, type Output } from "../src/front-page/files.ts";
import { FrontPagePublisher, type PublishedDoc } from "../src/front-page/publish.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { Store } from "../src/store/index.ts";

const SOURCES = ["alpha", "bravo", "charlie"];
const BLOCK = {
  enabled: true,
  hour: 5,
  timezone: "America/New_York",
  sources: SOURCES.map((id) => ({ id, label: id, profile: id, url: `https://${id}.example.test/` })),
} as unknown as FrontPageConfig;

const capture = (source: string, day: string, urls: string[]): Capture => ({
  source,
  url: `https://${source}.example.test/`,
  finalUrl: `https://${source}.example.test/`,
  title: source,
  capturedAt: `${day}T09:00:00.000Z`,
  text: "x",
  links: urls.map((url, i) => ({ n: i + 1, url, text: `story ${i + 1}` })),
  bytes: 1,
  truncated: false,
  scroll: { steps: 2, settled: true },
});
const output = (source: string, n: number, links?: Capture["links"]): Output => ({
  source,
  model: "m",
  thinkingBudget: 0,
  generatedAt: "x",
  articles: Array.from({ length: n }, (_, i) => ({ n: i + 1, line: "" })),
  drudge: { splash: [], rows: [], singles: [] },
  narrative: { paragraphs: [] },
  storyLinks: n,
  ...(links ? { links } : {}),
});

/** 40 days from 2026-09-01, three sources, each day's stories mostly the previous day's plus one or two new. Charlie skips every third day. */
const DAYS = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10));
const TODAY = DAYS[DAYS.length - 1]!;
const urlsOf = (source: string, i: number) => [`https://${source}.example.test/s${i}`, `https://${source}.example.test/s${i + 1}`, `https://${source}.example.test/n${i}`];

let root: string;
let store: Store;
let files: FrontPageFiles;

function seed(source: string, day: string, urls: string[], withLinks = true): void {
  const c = capture(source, day, urls);
  files.writeCapture(day, c);
  files.writeOutput(day, output(source, urls.length, withLinks ? c.links : undefined));
  store.indexFrontPageCapture(day, source, c.links, c.capturedAt);
}

const deps = () => ({ files, store, block: () => BLOCK }) as unknown as FrontPageDeps;
const FROM = "2026-08-01";
const days = (options: Parameters<typeof calendarDays>[4] = {}) => calendarDays(deps(), SOURCES, FROM, TODAY, options);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "calendar-cells-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  DAYS.forEach((day, i) => {
    for (const source of SOURCES) {
      if (source === "charlie" && i % 3 === 0) continue;
      // Bravo's outputs lack their links half the time, so the capture is consulted for them.
      seed(source, day, urlsOf(source, i), !(source === "bravo" && i % 2 === 0));
    }
  });
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the previous indexed day, from one pass over the index", () => {
  it("is what frontPageIndexedBefore answers, for every source and day", () => {
    const summary = store.frontPageIndexSummary();
    for (const source of SOURCES) {
      for (const day of [...DAYS, "2026-08-15", "2027-01-01"]) {
        expect(previousIndexed(summary, source, day), `${source} ${day}`).toBe(store.frontPageIndexedBefore(source, day));
      }
    }
  });
});

describe("the calendar's cells", () => {
  it("give the same days cold, warm and without a cache", () => {
    const plain = days();
    expect(plain.length).toBe(DAYS.length);
    expect(plain.some((entry) => entry.new > 0)).toBe(true);
    const cells = new CalendarCells();
    const cold = days({ cells });
    expect(cells.computed).toBeGreaterThan(0);
    const computed = cells.computed;
    const warm = days({ cells });
    expect(cells.computed).toBe(computed);
    expect(JSON.stringify(cold)).toBe(JSON.stringify(plain));
    expect(JSON.stringify(warm)).toBe(JSON.stringify(plain));
  });

  it("read nothing when kept: no output read, no index loaded", () => {
    const cells = new CalendarCells();
    days({ cells });
    const read = vi.spyOn(files, "readOutput");
    const loaded = vi.spyOn(store, "frontPageIndexed");
    const before = vi.spyOn(store, "frontPageIndexedBefore");
    days({ cells });
    expect(read).not.toHaveBeenCalled();
    expect(loaded).not.toHaveBeenCalled();
    expect(before).not.toHaveBeenCalled();
  });

  it("rebuild only the day whose output was rewritten", () => {
    const cells = new CalendarCells();
    days({ cells });
    cells.save({ from: FROM, to: TODAY });
    seed("alpha", DAYS[20]!, [`https://alpha.example.test/s20`, "https://alpha.example.test/other1", "https://alpha.example.test/other2", "https://alpha.example.test/other3"]);
    const read = vi.spyOn(files, "readOutput");
    const warm = days({ cells });
    expect(cells.computed).toBeGreaterThanOrEqual(1);
    // The output rewritten for one source and day is one cell; its index grew, so the next day's cell (compared against it) is the other.
    expect(read.mock.calls.length).toBeLessThanOrEqual(2);
    expect(JSON.stringify(warm)).toBe(JSON.stringify(days()));
  });

  it("rebuild the next day's cell when an earlier day's index grew, and the answer follows it", () => {
    const cells = new CalendarCells();
    const first = days({ cells });
    cells.save({ from: FROM, to: TODAY });
    // More addresses indexed for alpha on DAYS[10] (as a refresh would): what DAYS[11] is compared against.
    store.indexFrontPageCapture(DAYS[10]!, "alpha", [{ n: 90, url: `https://alpha.example.test/s${11}` }, { n: 91, url: `https://alpha.example.test/n${11}` }], "2026-09-11T20:00:00.000Z");
    const warm = days({ cells });
    expect(cells.computed).toBe(1);
    expect(JSON.stringify(warm)).toBe(JSON.stringify(days()));
    expect(JSON.stringify(warm)).not.toBe(JSON.stringify(first));
  });

  it("are kept in a file across a restart, and a file that is damaged or of another version is only built again", () => {
    const file = join(root, "cells.json");
    const cells = new CalendarCells(file);
    const plain = days();
    days({ cells });
    cells.save({ from: FROM, to: TODAY });
    expect(existsSync(file)).toBe(true);
    const restarted = new CalendarCells(file);
    expect(JSON.stringify(days({ cells: restarted }))).toBe(JSON.stringify(plain));
    expect(restarted.computed).toBe(0);
    for (const bad of ["{not json", JSON.stringify({ version: 99, cells: {} }), JSON.stringify({ version: 1, cells: { "2026-09-01/alpha": { key: 1 } } })]) {
      writeFileSync(file, bad);
      const rebuilt = new CalendarCells(file);
      expect(JSON.stringify(days({ cells: rebuilt }))).toBe(JSON.stringify(plain));
      expect(rebuilt.computed).toBeGreaterThan(0);
    }
  });

  it("drop the cells that fell out of the window when saved", () => {
    const file = join(root, "cells.json");
    const cells = new CalendarCells(file);
    days({ cells });
    cells.save({ from: FROM, to: TODAY });
    const narrowed = new CalendarCells(file);
    narrowed.save({ from: DAYS[30]!, to: TODAY });
    const full = days({ cells: new CalendarCells(file) });
    expect(JSON.stringify(full)).toBe(JSON.stringify(days()));
  });
});

describe("the publisher's calendar document", () => {
  const hash = (doc: PublishedDoc) => createHash("sha256").update(JSON.stringify(doc.data)).digest("hex");
  function publisher(written: PublishedDoc[][], extra: { yieldToLoop?: () => Promise<void> } = {}) {
    return new FrontPagePublisher({
      ...extra,
      page: { files, store, block: () => BLOCK },
      writer: async () => ({ write: async (docs) => void written.push([...docs]) }),
      record: () => undefined,
      stateFile: join(root, "published.json"),
      now: () => new Date(`${TODAY}T14:00:00Z`),
    });
  }
  const calendarOf = (written: PublishedDoc[][]) => written.flat().find((doc) => doc.path === "frontPage/calendar")!;

  it("is hash-equal cold, from a restart's file, and with the file gone; a second publish writes nothing and computes no cell", async () => {
    const coldWritten: PublishedDoc[][] = [];
    const cold = publisher(coldWritten);
    await cold.publish("cold");
    expect(existsSync(join(root, "calendar-cells.json"))).toBe(true);
    const reference = hash(calendarOf(coldWritten));

    expect(await cold.publish("again")).toMatchObject({ written: 0 });

    // A restart: a new publisher, the published hashes forgotten (so every document is built and written again), the cells file kept.
    rmSync(join(root, "published.json"));
    const warmWritten: PublishedDoc[][] = [];
    const read = vi.spyOn(files, "readOutput");
    await publisher(warmWritten).publish("restart");
    expect(hash(calendarOf(warmWritten))).toBe(reference);
    // With the cells kept, outputs are read only for the days' pages (frontPageSources), not again for the calendar.
    const pagesReads = read.mock.calls.length;

    rmSync(join(root, "published.json"));
    rmSync(join(root, "calendar-cells.json"));
    const rebuilt: PublishedDoc[][] = [];
    read.mockClear();
    await publisher(rebuilt).publish("no cells");
    expect(hash(calendarOf(rebuilt))).toBe(reference);
    expect(read.mock.calls.length).toBeGreaterThan(pagesReads);
  });

  it("builds a cold calendar's cells in batches with a turn between, and a warm one in none", async () => {
    let turns = 0;
    const first = publisher([], { yieldToLoop: async () => void (turns += 1) });
    await first.publish("cold");
    const coldTurns = turns;
    // 40 days at 30 a batch: two batches' turns more than a warm publish has.
    rmSync(join(root, "published.json"));
    turns = 0;
    await publisher([], { yieldToLoop: async () => void (turns += 1) }).publish("warm");
    expect(coldTurns - turns).toBe(2);
  });
});
