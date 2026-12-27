/**
 * M34: the hosted mirror works out "compared to my last visit" and "compared
 * to a date" itself (hosting/compare.js), from what the daemon published. The
 * seam is between that and the daemon's own route: both must say the same
 * thing about the same page. So each case here builds the page the daemon
 * would answer and the one the mirror would show, from the publisher's own
 * documents, and holds them equal.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";
import { FrontPageFiles, type Capture, type Output } from "../src/front-page/files.ts";
import { FrontPagePublisher, type PublishedDoc } from "../src/front-page/publish.ts";
import { frontPageSources, type FrontPageDeps, type FrontReference } from "../src/api/front-page.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { compared, openingDay, recordLoad } from "../hosting/compare.js";

const BLOCK = {
  enabled: true,
  hour: 5,
  timezone: "America/New_York",
  sources: [
    { id: "alpha", label: "Alpha", profile: "alpha", url: "https://alpha.example.test/" },
    { id: "bravo", label: "Bravo", profile: "bravo", url: "https://bravo.example.test/" },
  ],
} as unknown as FrontPageConfig;

const A = (path: string) => `https://alpha.example.test/${path}`;

let root: string;
let store: Store;
let files: FrontPageFiles;
let docs: PublishedDoc[];

/**
 * A read of a source on a day at a time: every link but the last a story; the
 * narrative weaves the first two and the last, which the stories leave out.
 */
function seed(source: string, day: string, at: string, urls: string[]) {
  const links = urls.map((url, i) => ({ n: i + 1, url, text: `story ${i + 1}` }));
  const capture: Capture = {
    source,
    url: `https://${source}.example.test/`,
    finalUrl: `https://${source}.example.test/`,
    title: source,
    capturedAt: at,
    text: links.map((l) => `⟦${l.n}⟧ ${l.text}`).join(" "),
    links,
    bytes: 20,
    truncated: false,
    scroll: { steps: 2, settled: true },
  };
  const output: Output = {
    source,
    model: "m",
    thinkingBudget: 0,
    generatedAt: at,
    articles: links.slice(0, -1).map((l) => ({ n: l.n, line: "" })),
    drudge: { splash: links.slice(0, 1).map((l) => ({ n: l.n, headline: l.text })), rows: [links.slice(1, 3).map((l) => ({ n: l.n, headline: l.text }))], singles: [] },
    narrative: { paragraphs: [[{ text: "Lead. " }, ...[...links.slice(0, 2), ...links.slice(-1)].map((l) => ({ n: l.n, text: l.text }))]] },
    storyLinks: links.length,
    links,
  };
  files.writeCapture(day, capture);
  files.writeOutput(day, output);
  store.indexFrontPageCapture(day, source, links, at);
}

const deps = () => ({ files, store, block: () => BLOCK }) as unknown as FrontPageDeps;

/** What the daemon's route answers for a source on a day. */
const daemon = (day: string, reference: FrontReference, source = "alpha") => frontPageSources(deps(), BLOCK, day, reference).find((s) => s.id === source)!;

/** What the mirror shows: the published page, compared again with what was published beside it. */
function mirror(day: string, reference: FrontReference, source = "alpha") {
  const published = docs.find((d) => d.path === `days/${day}/sources/${source}`)!;
  const page = JSON.parse(published.data["page"] as string);
  const firstSeen = JSON.parse(published.data["firstSeen"] as string);
  const index = reference.kind === "date" ? (docs.find((d) => d.path === `index/${source}__${reference.day}`)?.data as { urls: string[]; readAt: string | null } | undefined) ?? null : null;
  return compared(page, reference, { firstSeen, index });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "hosting-compare-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  seed("alpha", "2026-10-03", "2026-10-03T09:00:00.000Z", [A("a"), A("b"), A("c")]);
  seed("alpha", "2026-10-04", "2026-10-04T09:00:00.000Z", [A("b"), A("c"), A("d")]);
  // The 5th: no read of alpha. The 6th: one new story, one back from the 3rd, and the 4th's.
  seed("alpha", "2026-10-06", "2026-10-06T09:00:00.000Z", [A("e"), A("a"), A("d"), A("c")]);
  seed("bravo", "2026-10-06", "2026-10-06T09:10:00.000Z", ["https://bravo.example.test/x"]);
  const written: PublishedDoc[][] = [];
  await new FrontPagePublisher({
    page: { files, store, block: () => BLOCK },
    writer: async () => ({ write: async (d) => void written.push([...d]) }),
    record: () => {},
    stateFile: join(root, "published.json"),
    now: () => new Date("2026-10-06T14:00:00Z"),
  }).publish("test");
  docs = written.flat();
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the mirror's comparisons are the daemon's", () => {
  it("compared to yesterday: the published page, as it is", () => {
    expect(mirror("2026-10-06", { kind: "yesterday" })).toEqual(daemon("2026-10-06", { kind: "yesterday" }));
    expect(daemon("2026-10-06", { kind: "yesterday" }).newSinceYesterday).toBe(2);
  });

  it("compared to a date: that day's read, and nothing compared on a day with none", () => {
    for (const day of ["2026-10-03", "2026-10-04", "2026-10-05"]) {
      const reference = { kind: "date" as const, day };
      expect(mirror("2026-10-06", reference), day).toEqual(daemon("2026-10-06", reference));
    }
    expect(mirror("2026-10-06", { kind: "date", day: "2026-10-03" }).newSinceYesterday).toBe(2);
    expect(mirror("2026-10-06", { kind: "date", day: "2026-10-03" }).referenceAt).toBe("2026-10-03T09:00:00.000Z");
    expect(mirror("2026-10-06", { kind: "date", day: "2026-10-05" }).newSinceYesterday).toBeNull();
    // An archived day compared with an earlier one, as the day view does.
    expect(mirror("2026-10-04", { kind: "date", day: "2026-10-03" })).toEqual(daemon("2026-10-04", { kind: "date", day: "2026-10-03" }));
  });

  it("compared to my last visit: before every read, between them, after them all, and with no visit yet", () => {
    for (const at of ["2026-10-01T00:00:00.000Z", "2026-10-03T12:00:00.000Z", "2026-10-04T09:00:00.000Z", "2026-10-06T12:00:00.000Z", null]) {
      const reference = { kind: "last-visit" as const, at };
      expect(mirror("2026-10-06", reference), String(at)).toEqual(daemon("2026-10-06", reference));
    }
    const between = mirror("2026-10-06", { kind: "last-visit", at: "2026-10-03T12:00:00.000Z" });
    expect(between.articles.map((a) => [a.url, a.fresh])).toEqual([
      [A("e"), true],
      [A("a"), false],
      [A("d"), true],
    ]);
    // The narrative's links are compared too, one the stories leave out among them: their first sightings are published beside the page.
    expect(between.narrative.flat().flatMap((s) => ("url" in s ? [[s.url, s.fresh]] : []))).toEqual([
      [A("e"), true],
      [A("a"), false],
      [A("c"), false],
    ]);
  });
});

describe("the reader's visits", () => {
  it("are kept the way the daemon keeps a device's: a load more than thirty minutes after the last starts a new visit", () => {
    const loads = ["2026-10-06T08:00:00.000Z", "2026-10-06T08:20:00.000Z", "2026-10-06T08:45:00.000Z", "2026-10-06T09:30:00.000Z", "2026-10-06T09:31:00.000Z", "2026-10-07T07:00:00.000Z"];
    let row: Parameters<typeof recordLoad>[0] = null;
    for (const at of loads) {
      const mine = recordLoad(row, at);
      expect(mine.previousVisitAt, at).toBe(store.recordFrontPageLoad("device-under-test", at).previousVisitAt);
      row = mine.row;
    }
    expect(row).toEqual({ lastLoadAt: "2026-10-07T07:00:00.000Z", lastVisitAt: "2026-10-07T07:00:00.000Z", previousVisitAt: "2026-10-06T09:30:00.000Z" });
  });
});

describe("the day the mirror opens on", () => {
  it("is the daemon's today once it is published, and the newest published day before then", () => {
    const days = [{ day: "2026-10-04" }, { day: "2026-10-06" }];
    expect(openingDay("2026-10-06", days)).toBe("2026-10-06");
    expect(openingDay("2026-10-07", days)).toBe("2026-10-06");
    expect(openingDay("2026-10-07", [])).toBe("2026-10-07");
  });
});
