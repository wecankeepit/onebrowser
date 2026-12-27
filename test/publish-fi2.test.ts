/**
 * Card FI2 (24 December 2026): where the published document cannot be read to be compared with ours, ours is not written (it may be older than what the other node has
 * there) and the publish is owed, so that PR1 makes it again. A document that is not there at all is no failed read: it goes out. A fake writer stands in for Firestore;
 * made-up data.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { FrontPageFiles, type Capture } from "../src/front-page/files.ts";
import { FrontPagePublisher, PUBLISH_RETRY_MS, type PublishWriter } from "../src/front-page/publish.ts";
import { Store } from "../src/store/index.ts";

const BLOCK = { enabled: true, hour: 5, timezone: "America/New_York", sources: [{ id: "alpha", label: "Alpha", profile: "alpha", url: "https://alpha.example.test/" }] } as unknown as FrontPageConfig;
const DAY = "2026-12-24";
const A = `https://alpha.example.test/${DAY}/a`;
const C = `https://alpha.example.test/${DAY}/c`;
const dayDoc = `days/${DAY}/sources/alpha`;
const indexDoc = `index/alpha__${DAY}`;

let root: string;
let store: Store;
let files: FrontPageFiles;
let hosted: Map<string, Record<string, unknown>>;
let writes: string[];
let events: { type: string; msg: string }[];
let failReads: Set<string>;
let clock: number;

const writer = (): PublishWriter => ({
  write: async (docs) => {
    for (const doc of docs) {
      writes.push(doc.path);
      hosted.set(doc.path, doc.data);
    }
  },
  read: async (path) => {
    if (failReads.has(path)) throw new Error("UNAVAILABLE");
    return hosted.get(path) ?? null;
  },
});
const publisher = () => new FrontPagePublisher({ page: { files, store, block: () => BLOCK }, writer: async () => writer(), record: (e) => void events.push(e as never), stateFile: join(root, "published.json"), now: () => new Date(clock), yieldToLoop: async () => undefined });

function seed(urls: string[], at: string) {
  const c: Capture = { source: "alpha", url: "https://alpha.example.test/", finalUrl: "https://alpha.example.test/", title: "alpha", capturedAt: at, text: urls.map((_, i) => `⟦${i + 1}⟧ story`).join(" "), links: urls.map((u, i) => ({ n: i + 1, url: u, text: `story ${i + 1}` })), bytes: 20, truncated: false, scroll: { steps: 1, settled: true } };
  files.writeCapture(DAY, c);
  files.writeOutput(DAY, { source: "alpha", model: "m", thinkingBudget: 0, generatedAt: "x", articles: urls.map((_, i) => ({ n: i + 1, line: `line ${i + 1}` })), links: c.links, drudge: { splash: [], rows: [], singles: [] }, narrative: { paragraphs: [] } } as never);
  store.indexFrontPageCapture(DAY, "alpha", c.links, at);
}
/** What the other node made from a read at `at`. */
function otherNode(urls: string[], at: string) {
  hosted.set(indexDoc, { source: "alpha", day: DAY, urls, readAt: at, publishedAt: "p" });
  hosted.set(dayDoc, { day: DAY, source: "alpha", page: JSON.stringify({ id: "alpha", readAt: at, articles: urls.map((u, i) => ({ n: i + 1, line: `other ${i + 1}`, url: u })), drudge: { splash: [], rows: [], singles: [] } }), firstSeen: JSON.stringify(Object.fromEntries(urls.map((u) => [u, at]))), publishedAt: "p" });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fi2-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  hosted = new Map();
  writes = [];
  events = [];
  failReads = new Set();
  clock = Date.parse(`${DAY}T20:00:00Z`);
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("a published document that cannot be read is not written over", () => {
  it("the other node's later read stays when the read fails once; ours is owed, and at the next try the later read still stands", async () => {
    seed([A], `${DAY}T09:00:00.000Z`);
    const p = publisher();
    otherNode([A, C], `${DAY}T17:40:00.000Z`);
    failReads = new Set([dayDoc, indexDoc]);
    const out = await p.publish("the job came here");
    expect(writes.filter((w) => w === dayDoc || w === indexDoc)).toEqual([]);
    expect(JSON.parse(hosted.get(dayDoc)!["page"] as string).articles[0].line).toBe("other 1");
    expect(out).toMatchObject({ owed: true });
    expect(p.owed()).toBe(true);
    expect(events.some((e) => e.type === "front_page.publish_failed" && /could not be read to compare/.test(e.msg))).toBe(true);
    failReads = new Set();
    clock += PUBLISH_RETRY_MS[0] + 1_000;
    const again = await p.tryOwed()!;
    expect(again).not.toHaveProperty("owed");
    expect(JSON.parse(hosted.get(dayDoc)!["page"] as string).articles[0].line).toBe("other 1");
    expect(hosted.get(indexDoc)).toMatchObject({ readAt: `${DAY}T17:40:00.000Z` });
    expect(p.owed()).toBe(false);
  });

  it("where ours is the later read, it waits for the next try and then goes out", async () => {
    seed([A, C], `${DAY}T18:30:00.000Z`);
    const p = publisher();
    otherNode([A], `${DAY}T08:00:00.000Z`);
    failReads = new Set([dayDoc, indexDoc]);
    await p.publish("the job came here");
    expect(writes.filter((w) => w === dayDoc || w === indexDoc)).toEqual([]);
    expect(hosted.get(indexDoc)).toMatchObject({ readAt: `${DAY}T08:00:00.000Z` });
    failReads = new Set();
    clock += PUBLISH_RETRY_MS[0] + 1_000;
    await p.tryOwed()!;
    expect(hosted.get(indexDoc)).toMatchObject({ urls: [A, C], readAt: `${DAY}T18:30:00.000Z` });
    expect(p.owed()).toBe(false);
  });

  it("a document that is not there at all is no failed read: a first publish goes out and is not owed", async () => {
    seed([A], `${DAY}T09:00:00.000Z`);
    const p = publisher();
    const out = await p.publish("the first");
    expect(writes).toEqual(expect.arrayContaining([dayDoc, indexDoc]));
    expect(out).not.toHaveProperty("owed");
    expect(p.owed()).toBe(false);
    expect(events.some((e) => e.type === "front_page.publish_failed")).toBe(false);
  });
});
