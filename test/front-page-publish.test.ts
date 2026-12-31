/**
 * M34: the front page's hosted mirror, published to Firestore. A fake writer
 * stands in for Firestore; what is pinned is what is written, when, and that
 * it is the daemon's own page and nothing more.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store/index.ts";
import { FrontPageFiles, type Capture, type Output } from "../src/front-page/files.ts";
import { FrontPagePublisher, type PublishedDoc } from "../src/front-page/publish.ts";
import { frontPageSources, type FrontPageDeps } from "../src/api/front-page.ts";
import { parseConfig } from "../src/config/load.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { baseConfig, yaml } from "./helpers.ts";

const BLOCK = {
  enabled: true,
  hour: 5,
  timezone: "America/New_York",
  sources: [
    { id: "alpha", label: "Alpha", profile: "alpha", url: "https://alpha.example.test/" },
    { id: "bravo", label: "Bravo", profile: "bravo", url: "https://bravo.example.test/" },
  ],
} as unknown as FrontPageConfig;

const capture = (source: string, day: string, urls: string[]): Capture => ({
  source,
  url: `https://${source}.example.test/`,
  finalUrl: `https://${source}.example.test/`,
  title: source,
  capturedAt: `${day}T09:00:00.000Z`,
  text: `CAPTURE-ONLY-WORDS ${urls.map((_, i) => `⟦${i + 1}⟧ story ${i + 1}`).join(" ")}`,
  links: urls.map((url, i) => ({ n: i + 1, url, text: `story ${i + 1}` })),
  bytes: 20,
  truncated: false,
  scroll: { steps: 2, settled: true },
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

let root: string;
let store: Store;
let files: FrontPageFiles;
let written: PublishedDoc[][];
let events: { type: string; level: string; msg: string }[];
let now: Date;

function seed(source: string, day: string, urls: string[]) {
  const c = capture(source, day, urls);
  files.writeCapture(day, c);
  files.writeOutput(day, { ...output(source, urls.length), links: c.links });
  store.indexFrontPageCapture(day, source, c.links, c.capturedAt);
}

function publisher(writer: "fake" | "none" | "fails" = "fake", extra: { yieldToLoop?: () => Promise<void>; slow?: (unit: string, ms: number) => void; slowMs?: number; pauseAfterMs?: number; pause?: () => Promise<void>; unfinished?: () => ReadonlySet<string>; read?: (path: string) => Promise<Record<string, unknown> | null> } = {}) {
  const { read, ...rest } = extra;
  return new FrontPagePublisher({
    ...rest,
    page: { files, store, block: () => BLOCK },
    writer: async () =>
      writer === "none"
        ? { off: "front_page.publish.enabled is false" }
        : {
            write: async (docs) => {
              if (writer === "fails") throw new Error("PERMISSION_DENIED");
              written.push([...docs]);
            },
            ...(read ? { read } : {}),
          },
    record: (event) => events.push(event as never),
    stateFile: join(root, "published.json"),
    now: () => now,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "front-publish-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  written = [];
  events = [];
  now = new Date("2026-10-06T14:00:00Z");
  seed("alpha", "2026-10-05", ["https://alpha.example.test/2026/10/05/a", "https://alpha.example.test/2026/10/05/b"]);
  seed("alpha", "2026-10-06", ["https://alpha.example.test/2026/10/05/b", "https://alpha.example.test/2026/10/06/c"]);
  seed("bravo", "2026-10-06", ["https://bravo.example.test/2026/10/06/x"]);
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the mirror's documents", () => {
  it("are the daemon's own page per source and day, the calendar, the order, and the index, and nothing of the capture", async () => {
    const out = await publisher().publish("test");
    const docs = written.flat();
    const paths = docs.map((d) => d.path).sort();
    expect(paths).toEqual([
      "days/2026-10-05/sources/alpha",
      "days/2026-10-06/sources/alpha",
      "days/2026-10-06/sources/bravo",
      "frontPage/calendar",
      "frontPage/meta",
      "index/alpha__2026-10-05",
      "index/alpha__2026-10-06",
      "index/bravo__2026-10-06",
    ]);
    expect(out).toEqual({ written: 8, unchanged: 0 });
    // The page is what GET /api/front?day= answers, compared with yesterday.
    const alpha = docs.find((d) => d.path === "days/2026-10-06/sources/alpha")!;
    const deps = { files, store, block: () => BLOCK } as unknown as FrontPageDeps;
    const expected = frontPageSources(deps, BLOCK, "2026-10-06", { kind: "yesterday" }).find((s) => s.id === "alpha");
    expect(JSON.parse(alpha.data["page"] as string)).toEqual(expected);
    expect(JSON.parse(alpha.data["page"] as string).newSinceYesterday).toBe(1);
    // Each link's first sighting, for "compared to my last visit" on the hosted page.
    expect(JSON.parse(alpha.data["firstSeen"] as string)).toEqual({
      "https://alpha.example.test/2026/10/05/b": "2026-10-05T09:00:00.000Z",
      "https://alpha.example.test/2026/10/06/c": "2026-10-06T09:00:00.000Z",
    });
    expect(docs.find((d) => d.path === "index/alpha__2026-10-05")!.data).toMatchObject({ urls: expect.arrayContaining(["https://alpha.example.test/2026/10/05/a"]), readAt: "2026-10-05T09:00:00.000Z" });
    expect(docs.find((d) => d.path === "frontPage/meta")!.data).toMatchObject({ order: ["alpha", "bravo"], today: "2026-10-06", sources: [{ id: "alpha", label: "Alpha" }, { id: "bravo", label: "Bravo" }] });
    // Nothing the page does not show: the capture's own words never leave.
    expect(JSON.stringify(docs)).not.toContain("CAPTURE-ONLY-WORDS");
    expect(events).toEqual([expect.objectContaining({ level: "info", type: "front_page.published", msg: expect.stringMatching(/^8 documents written, 0 unchanged \(test\); 2 days of pages$/) })]);
  });

  it("never carries the one page or its `why`: a day with a one page beside the sources lists exactly the documents it listed without it, and nothing of it (card TS1: the contract's one exception is the page's own)", async () => {
    const without = JSON.stringify(publisher().documents());
    expect(without.length).toBeGreaterThan(100);
    files.writeOnePage("2026-10-06", {
      day: "2026-10-06",
      model: "m",
      taste: { sampled: 40, of: 300, sample: true },
      splash: [{ k: 1, headline: "PLANTED-HEADLINE", why: "PLANTED-WHY it resembles nytimes.com: Saved One" }],
      picks: [{ k: 2, headline: "PLANTED-PICK", why: "PLANTED-WHY-TWO", rank: "title" }],
    });
    expect(files.readOnePage("2026-10-06")).not.toBeNull();
    const withIt = JSON.stringify(publisher().documents());
    expect(withIt).toBe(without);
    expect(withIt).not.toMatch(/PLANTED|one-page|onePage|"why"|saved articles|Saved One/);
    // and what is written is the same
    await publisher().publish("with");
    expect(JSON.stringify(written.flat())).not.toMatch(/PLANTED|one-page|onePage|"why"|Saved One/);
  });

  it("writes only what changed: nothing again, and one source's day after a new read of it", async () => {
    const p = publisher();
    await p.publish("first");
    written = [];
    events = [];
    expect(await p.publish("after a run")).toEqual({ written: 0, unchanged: 8 });
    expect(written).toEqual([]);
    // Nothing written is still a publish that ran, and says so.
    expect(events).toEqual([expect.objectContaining({ level: "info", type: "front_page.published", msg: "0 documents written, 8 unchanged (after a run); 0 days of pages" })]);
    seed("bravo", "2026-10-06", ["https://bravo.example.test/2026/10/06/x", "https://bravo.example.test/2026/10/06/y"]);
    const out = await p.publish("after a run");
    expect(written.flat().map((d) => d.path).sort()).toEqual(["days/2026-10-06/sources/bravo", "frontPage/calendar", "index/bravo__2026-10-06"]);
    expect(out.written).toBe(3);
  });
});

describe("a node that has only some days (card J1c)", () => {
  const PUBLISHED = {
    from: "2025-10-01",
    to: "2026-10-06",
    today: "2026-10-06",
    days: [
      { day: "2026-10-03", stories: 40, new: 12 },
      { day: "2026-10-04", stories: 38, new: 9 },
      { day: "2026-10-05", stories: 30, new: 7 },
      { day: "2026-10-06", stories: 99, new: 50 },
    ],
  };
  /** A fresh node: only today's outputs on its disk, and none of the earlier days. */
  function freshNode() {
    store.close();
    rmSync(join(root, "front-page"), { recursive: true, force: true });
    store = new Store(":memory:");
    files = new FrontPageFiles(join(root, "front-page"));
    seed("alpha", "2026-10-06", ["https://alpha.example.test/2026/10/06/c"]);
  }
  const calendarOf = () => written.flat().find((d) => d.path === "frontPage/calendar")?.data as { from: string; days: { day: string; stories: number; new: number }[] } | undefined;

  it("publishes today's source docs and merges the calendar: the earlier days stay, today is added, a day's count never goes down", async () => {
    freshNode();
    const reads: string[] = [];
    await publisher("fake", { read: async (path) => (reads.push(path), PUBLISHED) }).publish("a standby's first");
    expect(written.flat().map((d) => d.path).filter((p) => p.startsWith("days/"))).toEqual(["days/2026-10-06/sources/alpha"]);
    // The calendar, the list of sources (card HB4), and the changed day document and its index (card FI1: the later read and the earlier sightings are kept).
    expect(reads).toEqual(["frontPage/calendar", "frontPage/meta", "index/alpha__2026-10-06", "days/2026-10-06/sources/alpha"]);
    const calendar = calendarOf()!;
    expect(calendar.days.map((d) => d.day)).toEqual(["2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06"]);
    expect(calendar.days.find((d) => d.day === "2026-10-06")).toMatchObject({ stories: 99, new: 50 });
    // The window starts at the earlier of the two: this node's own 371 days back (2025-09-30) and the published one's.
    expect(calendar.from).toBe("2025-09-30");
  });

  it("adds a day the published calendar does not have yet, and raises a day this node counts higher", async () => {
    freshNode();
    seed("bravo", "2026-10-06", ["https://bravo.example.test/2026/10/06/x"]);
    await publisher("fake", { read: async () => ({ ...PUBLISHED, days: [PUBLISHED.days[0]!, { day: "2026-10-06", stories: 1, new: 0 }] }) }).publish("x");
    const days = calendarOf()!.days;
    expect(days.map((d) => d.day)).toEqual(["2026-10-03", "2026-10-06"]);
    expect(days[1]!.stories).toBe(2);
  });

  it("where the node has every published day, writes what it built, as before; and with no published calendar too", async () => {
    // The beforeEach archive has 10-05 and 10-06; the published one has only those. bravo has an output for both, so no source is missing here (card HB4 keeps a
    // published count that is larger only where one is).
    seed("bravo", "2026-10-05", ["https://bravo.example.test/2026/10/05/x"]);
    await publisher("fake", { read: async () => ({ from: "2026-10-05", to: "2026-10-06", days: [{ day: "2026-10-05", stories: 99, new: 99 }] }) }).publish("full");
    expect(calendarOf()!.days).toEqual([{ day: "2026-10-05", stories: 3, new: 0 }, { day: "2026-10-06", stories: 3, new: expect.any(Number) }]);
    written = [];
    store.close();
    store = new Store(":memory:");
    const fresh = mkdtempSync(join(tmpdir(), "front-publish-b-"));
    files = new FrontPageFiles(join(fresh, "front-page"));
    seed("alpha", "2026-10-06", ["https://alpha.example.test/2026/10/06/c"]);
    await publisher("fake", { read: async () => null }).publish("first ever");
    expect(calendarOf()!.days).toEqual([{ day: "2026-10-06", stories: 1, new: 0 }]);
    rmSync(fresh, { recursive: true, force: true });
  });

  it("writes no calendar where the published one cannot be read, and says so; nor a day or an index document (card FI2); the others still go", async () => {
    freshNode();
    await publisher("fake", {
      read: async () => {
        throw new Error("UNAVAILABLE");
      },
    }).publish("blind");
    expect(calendarOf()).toBeUndefined();
    // Card FI2: a day or index document whose published copy could not be read is not written either (it may be older than what is there): it is owed and made again.
    expect(written.flat().map((d) => d.path)).not.toContain("days/2026-10-06/sources/alpha");
    expect(written.flat().map((d) => d.path)).not.toContain("index/alpha__2026-10-06");
    expect(events.filter((e) => e.level === "warn").map((e) => e.msg)).toEqual([
      expect.stringContaining("the calendar was not written (blind): the published one could not be read (UNAVAILABLE)"),
      expect.stringContaining("the list of sources was not written (blind): the published one could not be read (UNAVAILABLE)"),
      expect.stringContaining("index/alpha__2026-10-06 was not written (blind): the published one could not be read to compare it (UNAVAILABLE)"),
      expect.stringContaining("days/2026-10-06/sources/alpha was not written (blind): the published one could not be read to compare it (UNAVAILABLE)"),
    ]);
  });

  it("keeps the merged calendar's hash, so the next publish with nothing new writes nothing and reads again only because the local one differs", async () => {
    freshNode();
    let reads = 0;
    const p = publisher("fake", { read: async () => (reads++, PUBLISHED) });
    await p.publish("one");
    written = [];
    expect(await p.publish("two")).toMatchObject({ written: 0 });
    expect(written).toEqual([]);
    // The first publish read the calendar, the list of sources, the day document and its index; the second, only the calendar.
    expect(reads).toBe(5);
  });
});

describe("when it does not publish", () => {
  it("says once why the mirror is off, not once per run, and writes nothing", async () => {
    const p = publisher("none");
    expect(await p.publish("at start")).toMatchObject({ written: 0, skipped: "front_page.publish.enabled is false" });
    await p.publish("after a run");
    await p.publish("after a run");
    expect(written).toEqual([]);
    expect(events).toEqual([expect.objectContaining({ level: "info", type: "front_page.publish_off", msg: "the hosted mirror is not published: front_page.publish.enabled is false" })]);
  });

  it("says so in a warn event when Firestore refuses, and tries everything again next time", async () => {
    await publisher("fails").publish("after a run");
    expect(events).toEqual([expect.objectContaining({ level: "warn", type: "front_page.publish_failed", msg: expect.stringMatching(/^8 documents not published \(after a run\): PERMISSION_DENIED$/) })]);
    expect(await publisher().publish("retry")).toMatchObject({ written: 8 });
  });
});

describe("the config", () => {
  const withPublish = (publish: Record<string, unknown>) => {
    const doc = baseConfig() as Record<string, any>;
    doc["front_page"] = { api_key: "env:GEMINI_API_KEY", sources: [{ id: "nytimes", label: "NYT", profile: "nytimes", url: "https://www.nytimes.com/" }], publish };
    return yaml(doc);
  };

  it("takes a publish block with the key's path named through .env, off by default, and refuses a literal", () => {
    expect(parseConfig(withPublish({ project: "onebrowser", key_file: "env:FIREBASE_SERVICE_ACCOUNT_FILE" })).front_page!.publish).toEqual({
      enabled: false,
      project: "onebrowser",
      key_file: "env:FIREBASE_SERVICE_ACCOUNT_FILE",
    });
    expect(() => parseConfig(withPublish({ enabled: true, project: "onebrowser", key_file: "value:/Users/x/key.json" }))).toThrow(/key file is named through \.env/);
    expect(() => parseConfig(withPublish({ project: "Not A Project", key_file: "env:X" }))).toThrow(/Firebase project id/);
  });
});

describe("one day at a time, the loop given back between them (card S1, fix A)", () => {
  const hashOf = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 32);
  const stateFile = () => JSON.parse(readFileSync(join(root, "published.json"), "utf8")) as Record<string, string>;

  it("publishes the very documents documents() lists, and keeps the very hashes of them", async () => {
    const p = publisher();
    const listed = p.documents();
    await p.publish("test");
    expect(written.flat().map(({ path, data }) => ({ path, data: { ...data, publishedAt: undefined } }))).toEqual(listed.map(({ path, data }) => ({ path, data: { ...data, publishedAt: undefined } })));
    expect(Object.fromEntries(listed.map((doc) => [doc.path, hashOf(doc.data)]))).toEqual(stateFile());
    // The order is the one the documents were always in: the meta and the calendar, each day's sources (newest day first), then the index.
    expect(listed.map((doc) => doc.path)).toEqual([
      "frontPage/meta",
      "frontPage/calendar",
      "days/2026-10-06/sources/alpha",
      "days/2026-10-06/sources/bravo",
      "days/2026-10-05/sources/alpha",
      "index/alpha__2026-10-05",
      "index/alpha__2026-10-06",
      "index/bravo__2026-10-06",
    ]);
  });

  it("with a changed day and an unchanged one: writes exactly the changed documents, counts the rest unchanged, and keeps every hash right", async () => {
    const p = publisher();
    await p.publish("first");
    written = [];
    events = [];
    // 2026-10-06 changes (a new read of alpha); 2026-10-05 does not.
    seed("alpha", "2026-10-06", ["https://alpha.example.test/2026/10/06/new", "https://alpha.example.test/2026/10/06/c"]);
    const out = await p.publish("after a run");
    const paths = written.flat().map((doc) => doc.path).sort();
    expect(paths).toEqual(expect.arrayContaining(["days/2026-10-06/sources/alpha", "index/alpha__2026-10-06"]));
    expect(paths).not.toContain("days/2026-10-05/sources/alpha");
    expect(paths).not.toContain("index/alpha__2026-10-05");
    expect(paths).not.toContain("days/2026-10-06/sources/bravo");
    expect(out).toEqual({ written: paths.length, unchanged: 8 - paths.length });
    expect(events).toEqual([expect.objectContaining({ type: "front_page.published", msg: `${paths.length} documents written, ${8 - paths.length} unchanged (after a run); 1 day of pages` })]);
    expect(Object.fromEntries(p.documents().map((doc) => [doc.path, hashOf(doc.data)]))).toEqual(stateFile());
    // And nothing more the next time.
    written = [];
    expect(await p.publish("again")).toEqual({ written: 0, unchanged: 8 });
  });

  it("gives the loop back after every unit, and no stretch between two gives builds more than one day's pages", async () => {
    const run = vi.spyOn(store, "latestFrontPageRun");
    const seen: { built: number }[] = [];
    let yields = 0;
    const p = publisher("fake", {
      // However slow the machine is just now: no day is given back in its middle here.
      pauseAfterMs: 60_000,
      yieldToLoop: async () => {
        yields += 1;
        seen.push({ built: run.mock.calls.length });
      },
    });
    await p.publish("test");
    // The meta, the calendar, two days with pages (10-05, 10-06), and three source-days of index: seven units, seven yields (card S1b: the calendar is its own).
    // Card S1c: and one turn before the first, so the first waits its turn like the others, and one for the calendar's cells built cold (a batch of days): nine.
    expect(yields).toBe(9);
    // Pages built by each yield (its run is asked for once a page): none at the meta; the calendar's reads of the indexed sets build none either; two on 10-06, two on 10-05 (bravo's has no output); then the index, one source-day at a time.
    expect(seen.map((s) => s.built)).toEqual([0, 0, 0, 0, 2, 4, 4, 4, 4]);
    // A day is the most any stretch holds: at most the sources' pages of one day (two here); the three index units build no page.
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.built - seen[i - 1]!.built).toBeLessThanOrEqual(BLOCK.sources.length);
    }
  });

  it("a day that holds the loop too long gives it back in its middle, address by address, and the documents and hashes are the same", async () => {
    const listed = publisher().documents();
    const firstSeen = vi.spyOn(store, "frontPageFirstSeen");
    let before = 0;
    let most = 0;
    const p = publisher("fake", {
      pauseAfterMs: 0,
      pause: async () => undefined,
      yieldToLoop: async () => {
        most = Math.max(most, firstSeen.mock.calls.length - before);
        before = firstSeen.mock.calls.length;
      },
    });
    expect(p.documents()).toEqual(listed);
    before = firstSeen.mock.calls.length;
    await p.publish("test");
    expect(most).toBe(1);
    expect(written.flat().map(({ path, data }) => ({ path, data: { ...data, publishedAt: undefined } }))).toEqual(listed.map(({ path, data }) => ({ path, data: { ...data, publishedAt: undefined } })));
    expect(Object.fromEntries(listed.map((doc) => [doc.path, hashOf(doc.data)]))).toEqual(stateFile());
  });

  it("publishes the bytes it always did", () => {
    // Taken from the publisher as it was when it built each day in one stretch.
    expect(hashOf(publisher().documents())).toBe("1626b55a8318ab9eadc30ceec50c5b1e");
  });

  it("a run of the day that begins while the loop is given back: nothing of the day, and the other days as ever", async () => {
    const begun = new Set<string>();
    const firstSeen = vi.spyOn(store, "frontPageFirstSeen");
    await publisher("fake", {
      pauseAfterMs: 0,
      pause: async () => undefined,
      yieldToLoop: async () => {
        if (firstSeen.mock.calls.length > 0) begun.add("2026-10-06");
      },
      unfinished: () => new Set(begun),
    }).publish("test");
    expect(written.flat().map((doc) => doc.path).filter((path) => path.startsWith("days/"))).toEqual(["days/2026-10-05/sources/alpha"]);
  });

  it("pauses after each unit that held the loop over the threshold, and after none under it (card w2-start)", async () => {
    let pauses = 0;
    const units: string[] = [];
    const pause = async () => void (pauses += 1);
    await publisher("fake", { slowMs: 0, slow: (unit) => units.push(unit), pauseAfterMs: 0, pause }).publish("test");
    expect(pauses).toBe(units.length);
    expect(pauses).toBeGreaterThan(5);
    pauses = 0;
    await publisher("fake", { pauseAfterMs: 60_000, pause }).publish("again");
    expect(pauses).toBe(0);
  });

  it("names a unit that held the loop over the threshold, by name and ms, and none under it (card S1b)", async () => {
    const said: Array<[string, number]> = [];
    await publisher("fake", { slowMs: 0, pauseAfterMs: 60_000, slow: (unit, ms) => said.push([unit, ms]) }).publish("test");
    expect(said.map(([unit]) => unit)).toEqual(["meta", "calendar cells 2026-10-05..2026-10-06", "calendar", "day 2026-10-06", "day 2026-10-05", "index alpha 2026-10-05", "index alpha 2026-10-06", "index bravo 2026-10-06"]);
    expect(said.every(([, ms]) => Number.isInteger(ms) && ms >= 0)).toBe(true);
    const none: string[] = [];
    await publisher("fake", { slowMs: 60_000, slow: (unit) => none.push(unit) }).publish("again");
    expect(none).toEqual([]);
  });
});
