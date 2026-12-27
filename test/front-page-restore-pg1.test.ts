/**
 * Card PG1 (23 December 2026, CP2 finding 3): the mini comes back after three days and its own page must not be the one it made before: the days
 * the other node made are rebuilt as outputs from the published pages (no site visited), the day the other node read is not read a second time, and a
 * capture from before the absence does not shadow yesterday's published page as the model's background. Made-up data throughout.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";
import { FrontPageFiles, type Output } from "../src/front-page/files.ts";
import { FrontPagePublisher } from "../src/front-page/publish.ts";
import { FrontPageRestorer, HANDED_OVER_DAYS, OUTPUT_DAYS, outputFromPage } from "../src/front-page/restore.ts";
import { frontSource } from "../src/api/front-page.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import type { PublishWriter } from "../src/front-page/publish.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import type { Registry } from "../src/registry/index.ts";
import { configYaml } from "./helpers.ts";
import { parseConfig } from "../src/config/load.ts";

const BLOCK = {
  enabled: true,
  hour: 5,
  timezone: "America/New_York",
  sources: [
    { id: "alpha", label: "Alpha", profile: "alpha", url: "https://alpha.example.test/" },
    { id: "bravo", label: "Bravo", profile: "bravo", url: "https://bravo.example.test/" },
  ],
} as unknown as FrontPageConfig;
const NOW = new Date("2026-10-29T14:00:00Z");
const TODAY = "2026-10-29";
const DAYS = ["2026-10-29", "2026-10-28", "2026-10-27", "2026-10-26"];

let root: string;
let store: Store;
let files: FrontPageFiles;
let events: { type: string; level: string; msg: string }[];
let reads: string[];
let hosted: Map<string, Record<string, unknown>>;

const writer = (): PublishWriter => ({
  write: async () => {},
  read: async (path) => (reads.push(path), hosted.get(path) ?? null),
});
const record = (event: unknown) => events.push(event as never);
const restorer = (extra: { neverPublished?: () => boolean } = {}) =>
  new FrontPageRestorer({ store, files, block: () => BLOCK, writer: async () => writer(), record, now: () => NOW, ...extra });

/** A real output with links, a Drudge block, a narrative and a translation, as a node would have written it. */
function made(source: string, day: string): Output {
  return {
    source,
    model: "the model",
    thinkingBudget: 1024,
    generatedAt: `${day}T09:05:00.000Z`,
    articles: [
      { n: 1, line: `${source} one of ${day}` },
      { n: 3, line: `${source} three of ${day}` },
    ],
    drudge: {
      splash: [{ n: 1, headline: "SPLASH" }],
      rows: [[{ n: 3, headline: "Row one" }], [{ n: 1, headline: "Row two" }]],
      singles: [{ n: 3, headline: "single", rank: "lower" }],
    },
    narrative: { paragraphs: [[{ text: "It begins, " }, { n: 1, text: "with this" }, { text: "." }]] },
    links: [
      { n: 1, url: `https://${source}.example.test/${day}/1`, text: "one" },
      { n: 3, url: `https://${source}.example.test/${day}/3`, text: "three" },
    ],
    storyLinks: 12,
    translatedFrom: "es",
  };
}
/** What the other node published for a source's day: the page as it showed it, through the real frontSource. */
function host(source: string, day: string, output: Output | null = made(source, day)) {
  const page = frontSource({ id: source, label: source }, day, null, output ? { day, output, capture: null } : null, null, null, `${day}T09:00:00.000Z`);
  hosted.set(`days/${day}/sources/${source}`, { day, source, page: JSON.stringify(page), firstSeen: "{}", publishedAt: "p" });
  if (output?.links) hosted.set(`index/${source}__${day}`, { source, day, urls: output.links.map((l) => l.url), readAt: `${day}T09:00:00.000Z`, publishedAt: "p" });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "front-pg1-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  events = [];
  reads = [];
  hosted = new Map();
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("an output rebuilt from a published page", () => {
  it("shows the same page again through frontSource: lines, Drudge, narrative, links, story count and translation", () => {
    const original = made("alpha", "2026-10-28");
    const page = frontSource({ id: "alpha", label: "Alpha" }, "2026-10-28", null, { day: "2026-10-28", output: original, capture: null }, null, null, "2026-10-28T09:00:00.000Z");
    const rebuilt = outputFromPage(JSON.stringify(page), "alpha", "2026-10-28")!;
    expect(rebuilt).not.toBeNull();
    expect(rebuilt.articles).toEqual(original.articles);
    expect(rebuilt.drudge).toEqual(original.drudge);
    expect(rebuilt.narrative).toEqual(original.narrative);
    expect(rebuilt.links).toEqual(original.links);
    expect(rebuilt.storyLinks).toBe(12);
    expect(rebuilt.translatedFrom).toBe("es");
    const again = frontSource({ id: "alpha", label: "Alpha" }, "2026-10-28", null, { day: "2026-10-28", output: rebuilt, capture: null }, null, null, "2026-10-28T09:00:00.000Z");
    expect(again).toEqual(page);
  });

  it("is nothing for a page of another day's output, an empty page, or text that is not a page", () => {
    const page = frontSource({ id: "alpha", label: "Alpha" }, "2026-10-28", null, { day: "2026-10-27", output: made("alpha", "2026-10-27"), capture: null }, null, null, null);
    expect(outputFromPage(JSON.stringify(page), "alpha", "2026-10-28")).toBeNull();
    const empty = frontSource({ id: "alpha", label: "Alpha" }, "2026-10-28", null, null, null, null, null);
    expect(outputFromPage(JSON.stringify(empty), "alpha", "2026-10-28")).toBeNull();
    expect(outputFromPage("not json", "alpha", "2026-10-28")).toBeNull();
    expect(outputFromPage(null, "alpha", "2026-10-28")).toBeNull();
  });
});

describe("after a take-over the missing days are rebuilt from the published pages", () => {
  it("writes each missing day's output with an `ok` row, visits nothing, and reads each document once", async () => {
    // This node made 2026-10-26 itself, then was off: 27, 28 and today (29) are the other node's.
    files.writeOutput("2026-10-26", made("alpha", "2026-10-26"));
    for (const day of DAYS) for (const source of ["alpha", "bravo"]) host(source, day);
    const r = restorer();
    r.again();
    await r.ensure();
    for (const source of ["alpha", "bravo"]) {
      for (const day of DAYS.slice(0, 3)) {
        expect(files.readOutput(day, source)?.articles[0]?.line).toBe(`${source} one of ${day}`);
        expect(store.latestFrontPageRun(source, day)?.state).toBe("ok");
      }
    }
    // 2026-10-26 alpha is its own: not read, not written over; bravo's was missing and is rebuilt.
    expect(reads).not.toContain("days/2026-10-26/sources/alpha");
    expect(files.readOutput("2026-10-26", "alpha")?.model).toBe("the model");
    expect(files.readOutput("2026-10-26", "bravo")?.model).toBe("the published copy");
    expect(events.find((e) => e.type === "front_page.restored")?.msg).toMatch(/7 days of outputs rebuilt/);
    // The day is attempted for every source: the job's catch-up reads none of it.
    expect(store.frontPageAttempted(TODAY, ["alpha", "bravo"])).toBe(true);
    // Once: a second ensure reads nothing.
    reads = [];
    await r.ensure();
    expect(reads).toEqual([]);
    // No capture was made: nothing was visited.
    expect(files.readCapture(TODAY, "alpha")).toBeNull();
  });

  it("upgrades a `skipped` row the job's state imported, and leaves a day this node attempted itself", async () => {
    const skipped = store.startFrontPageRun("alpha", TODAY, "2026-10-29T09:01:00.000Z", null);
    store.finishFrontPageRun(skipped, { state: "skipped", reason: "ran on linuxbox: ok at 2026-10-29T09:01:00.000Z", woke: false, finished_at: "2026-10-29T09:01:00.000Z" });
    const failed = store.startFrontPageRun("bravo", TODAY, "2026-10-29T09:02:00.000Z", null);
    store.finishFrontPageRun(failed, { state: "failed", reason: "a wall", woke: false, finished_at: "2026-10-29T09:02:00.000Z" });
    host("alpha", TODAY);
    host("bravo", TODAY);
    const r = restorer();
    r.again();
    await r.ensure();
    expect(store.latestFrontPageRun("alpha", TODAY)).toMatchObject({ state: "ok" });
    expect(store.latestFrontPageRun("alpha", TODAY)?.reason).toContain("ran on linuxbox");
    expect(files.readOutput(TODAY, "alpha")).not.toBeNull();
    expect(store.latestFrontPageRun("bravo", TODAY)).toMatchObject({ state: "failed", reason: "a wall" });
    expect(files.readOutput(TODAY, "bravo")).toBeNull();
    expect(reads).not.toContain(`days/${TODAY}/sources/bravo`);
  });

  it("skips a day the published page did not read (another day's output), and a day with no page", async () => {
    const stale = frontSource({ id: "alpha", label: "Alpha" }, "2026-10-28", null, { day: "2026-10-27", output: made("alpha", "2026-10-27"), capture: null }, null, null, null);
    hosted.set("days/2026-10-28/sources/alpha", { day: "2026-10-28", source: "alpha", page: JSON.stringify(stale), firstSeen: "{}", publishedAt: "p" });
    const r = restorer();
    r.again();
    await r.ensure();
    expect(files.readOutput("2026-10-28", "alpha")).toBeNull();
    expect(store.latestFrontPageRun("alpha", "2026-10-28")).toBeNull();
  });

  it("rebuilds nothing on an ordinary start, where the job did not come from another node and this node has published", async () => {
    host("alpha", "2026-10-28");
    const r = restorer({ neverPublished: () => false });
    await r.ensure();
    expect(files.readOutput("2026-10-28", "alpha")).toBeNull();
    expect(store.latestFrontPageRun("alpha", "2026-10-28")).toBeNull();
  });

  it("rebuilds on a node that never published the page, and the windows are a week", async () => {
    expect(HANDED_OVER_DAYS).toBe(7);
    expect(OUTPUT_DAYS).toBe(7);
    host("alpha", "2026-10-28");
    const r = restorer({ neverPublished: () => true });
    await r.ensure();
    expect(files.readOutput("2026-10-28", "alpha")).not.toBeNull();
  });
});

describe("a rebuilt day is never published over the original", () => {
  it("through the real publisher after a take-over: no day page of a rebuilt output is written, and nothing written is poorer than what is published", async () => {
    files.writeOutput("2026-10-26", made("alpha", "2026-10-26"));
    for (const day of DAYS) for (const source of ["alpha", "bravo"]) host(source, day);
    const before = new Map([...hosted].map(([path, data]) => [path, JSON.stringify(data)]));
    const writes: string[] = [];
    const live = (): PublishWriter => ({
      write: async (docs) => {
        for (const doc of docs) {
          writes.push(doc.path);
          hosted.set(doc.path, doc.data);
        }
      },
      read: async (path) => (reads.push(path), hosted.get(path) ?? null),
    });
    const r = restorer();
    const publisher = new FrontPagePublisher({ page: { files, store, block: () => BLOCK }, writer: async () => live(), record, stateFile: join(root, "published.json"), now: () => NOW, restorer: r });
    r.again();
    publisher.handedOver();
    await publisher.publish("take-over");
    // The rebuilt days' pages: none written (the published page of each source and day is the original).
    for (const day of DAYS.slice(0, 3)) for (const source of ["alpha", "bravo"]) {
      expect(writes).not.toContain(`days/${day}/sources/${source}`);
      expect(JSON.stringify(hosted.get(`days/${day}/sources/${source}`))).toBe(before.get(`days/${day}/sources/${source}`));
    }
    // Whatever was written of a day or an index is not poorer: every published address is still there.
    for (const path of writes.filter((p) => p.startsWith("index/"))) {
      const was = JSON.parse(before.get(path) ?? "{}") as { urls?: string[] };
      const now = hosted.get(path) as { urls?: string[] };
      for (const url of was.urls ?? []) expect(now.urls).toContain(url);
    }
    expect(events.some((e) => e.type === "front_page.published" && /rebuilt pages left as published/.test(e.msg))).toBe(true);
    // A read made here afterwards (a real output) is a change and is written.
    files.writeOutput("2026-10-28", { ...made("alpha", "2026-10-28"), model: "a real model", articles: [{ n: 1, line: "read again here" }] });
    writes.length = 0;
    await publisher.publish("a later run");
    expect(writes).toContain("days/2026-10-28/sources/alpha");
  });
});

describe("the job's catch-up on the returning node reads nothing of a day the other node read", () => {
  const src = (id: string) => ({ id, label: id, profile: "anon", url: `https://${id}.example/` });
  const block: FrontPageConfig = { ...parseConfig(configYaml((d: any) => (d.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: [src("alpha"), src("bravo")] }))).front_page! };
  const pagesHere = (visits: string[]) =>
    new FrontPages({
      registry: { store, record: (e: { type: string }) => events.push(e as never) } as unknown as Registry,
      secrets: { resolve: async () => "k" },
      root,
      config: () => ({ front_page: block, pages: [] }),
      writer: async () => writer(),
      record: (e) => events.push(e as never),
      now: () => new Date("2026-10-29T09:00:30Z"),
      jobBlocked: () => null,
      capture: (async (_deps: unknown, _block: unknown, source: { id: string }) => {
        visits.push(source.id);
        return { state: "failed", reason: "a visit", capture: null, woke: false };
      }) as never,
    });

  it("restores first, then finds the day attempted: no visit", async () => {
    for (const source of ["alpha", "bravo"]) host(source, TODAY);
    const visits: string[] = [];
    const pages = pagesHere(visits);
    const parts = pages.page("front")!;
    parts.restorer.again();
    expect(await parts.runner.catchUp()).toBe(false);
    expect(visits).toEqual([]);
    expect(parts.files.readOutput(TODAY, "alpha")).not.toBeNull();
    expect(store.frontPageAttempted(TODAY, ["alpha", "bravo"])).toBe(true);
  });

  it("with nothing published for the day it reads as it always did", async () => {
    const visits: string[] = [];
    const parts = pagesHere(visits).page("front")!;
    parts.restorer.again();
    expect(await parts.runner.catchUp()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(visits.length).toBeGreaterThan(0);
  });
});
