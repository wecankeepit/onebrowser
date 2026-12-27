/**
 * Card FI1 (23 December 2026): a page made on the node that took the job over must not be poorer than the last holder's. A node with an empty index,
 * no saved order and no capture of yesterday reads the published copy once (restore.ts); a day document never goes out with a later first sighting of
 * an address than the published one has; and after a take-over the last days' documents are compared with the published ones. A fake writer stands in
 * for Firestore (one map of paths to data, every read counted); made-up data throughout.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";
import { FrontPageFiles, type Capture, type Output } from "../src/front-page/files.ts";
import { FrontPagePublisher, earlierFirstSeen, publishedStays, type PublishWriter } from "../src/front-page/publish.ts";
import { FrontPageRestorer, HANDED_OVER_DAYS, WINDOW_DAYS, linesOf } from "../src/front-page/restore.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";

const BLOCK = {
  enabled: true,
  hour: 5,
  timezone: "America/New_York",
  sources: [
    { id: "alpha", label: "Alpha", profile: "alpha", url: "https://alpha.example.test/" },
    { id: "bravo", label: "Bravo", profile: "bravo", url: "https://bravo.example.test/" },
  ],
} as unknown as FrontPageConfig;
const NOW = new Date("2026-10-06T14:00:00Z");
const TODAY = "2026-10-06";
const url = (source: string, day: string, n: string) => `https://${source}.example.test/${day}/${n}`;

let root: string;
let store: Store;
let files: FrontPageFiles;
let events: { type: string; level: string; msg: string }[];
let reads: string[];
let writes: string[];
/** The hosted copy: path to data. */
let hosted: Map<string, Record<string, unknown>>;

const writer = (): PublishWriter => ({
  write: async (docs) => {
    for (const doc of docs) {
      writes.push(doc.path);
      hosted.set(doc.path, doc.data);
    }
  },
  read: async (path) => (reads.push(path), hosted.get(path) ?? null),
});
const record = (event: unknown) => events.push(event as never);
const restorer = () => new FrontPageRestorer({ store, files, block: () => BLOCK, writer: async () => writer(), record, now: () => NOW });
const publisher = (extra: Partial<ConstructorParameters<typeof FrontPagePublisher>[0]> = {}) =>
  new FrontPagePublisher({ page: { files, store, block: () => BLOCK }, writer: async () => writer(), record, stateFile: join(root, "published.json"), now: () => NOW, ...extra });

function capture(source: string, day: string, urls: string[]): Capture {
  return {
    source,
    url: `https://${source}.example.test/`,
    finalUrl: `https://${source}.example.test/`,
    title: source,
    capturedAt: `${day}T09:00:00.000Z`,
    text: urls.map((_, i) => `⟦${i + 1}⟧ story ${i + 1}`).join(" "),
    links: urls.map((u, i) => ({ n: i + 1, url: u, text: `story ${i + 1}` })),
    bytes: 20,
    truncated: false,
    scroll: { steps: 1, settled: true },
  };
}
const output = (source: string, n: number): Output => ({
  source,
  model: "m",
  thinkingBudget: 0,
  generatedAt: "x",
  articles: Array.from({ length: n }, (_, i) => ({ n: i + 1, line: `line ${i + 1}` })),
  drudge: { splash: [], rows: [], singles: [] },
  narrative: { paragraphs: [] },
});
function seed(source: string, day: string, urls: string[]) {
  const c = capture(source, day, urls);
  files.writeCapture(day, c);
  files.writeOutput(day, { ...output(source, urls.length), links: c.links });
  store.indexFrontPageCapture(day, source, c.links, c.capturedAt);
}
/** What the last holder published for a source's day: the index, and the day's page with its sightings. */
function host(source: string, day: string, urls: string[], firstSeen: Record<string, string> = {}) {
  hosted.set(`index/${source}__${day}`, { source, day, urls, readAt: `${day}T08:00:00.000Z`, publishedAt: "p" });
  hosted.set(`days/${day}/sources/${source}`, {
    day,
    source,
    page: JSON.stringify({ id: source, readAt: `${day}T08:00:00.000Z`, articles: urls.map((u, i) => ({ n: i + 1, line: `${source} headline ${i + 1} of ${day}`, url: u })), drudge: { splash: [], rows: [], singles: [] } }),
    firstSeen: JSON.stringify(Object.fromEntries(urls.map((u) => [u, firstSeen[u] ?? `${day}T08:00:00.000Z`]))),
    publishedAt: "p",
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "front-fi1-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  events = [];
  reads = [];
  writes = [];
  hosted = new Map();
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("a node with an empty index reads the published copy once (restore)", () => {
  it("fills the index of the days it has none for, from the published documents, and says how many documents it read", async () => {
    host("alpha", "2026-10-05", [url("alpha", "2026-10-05", "a"), url("alpha", "2026-10-05", "b")]);
    host("alpha", "2026-10-04", [url("alpha", "2026-10-04", "z")]);
    host("bravo", "2026-10-05", [url("bravo", "2026-10-05", "x")]);
    await restorer().ensure();
    expect([...store.frontPageIndexed("alpha", "2026-10-05")].sort()).toEqual([url("alpha", "2026-10-05", "a"), url("alpha", "2026-10-05", "b")]);
    expect(store.frontPageIndexDays("alpha")).toEqual(["2026-10-04", "2026-10-05"]);
    expect(store.frontPageFirstSeen("alpha", [url("alpha", "2026-10-05", "a")]).get(url("alpha", "2026-10-05", "a"))).toBe("2026-10-05T08:00:00.000Z");
    // The days before it can compare with: yesterday's index is the one `frontPageIndexedBefore` finds.
    expect(store.frontPageIndexedBefore("alpha", TODAY)).toBe("2026-10-05");
    const said = events.filter((e) => e.type === "front_page.restored");
    expect(said).toHaveLength(1);
    expect(said[0]!.msg).toMatch(/3 index documents of 14 days \(4 addresses\)/);
    // Two sources x 14 days, the order, and each source's background (no capture of its own).
    expect(reads.filter((p) => p.startsWith("index/"))).toHaveLength(2 * WINDOW_DAYS);
    expect(said[0]!.msg).toContain(`${reads.length} documents read`);
  });

  it("reads a (source, day) it has an index for no more, and nothing again once it has restored", async () => {
    seed("alpha", "2026-10-05", [url("alpha", "2026-10-05", "mine")]);
    host("alpha", "2026-10-05", [url("alpha", "2026-10-05", "theirs")]);
    const r = restorer();
    await r.ensure();
    expect(reads).not.toContain("index/alpha__2026-10-05");
    expect([...store.frontPageIndexed("alpha", "2026-10-05")]).toEqual([url("alpha", "2026-10-05", "mine")]);
    const before = reads.length;
    await r.ensure();
    await r.ensure();
    expect(reads.length).toBe(before);
    expect(events.filter((e) => e.type === "front_page.restored")).toHaveLength(1);
  });

  it("never moves a first sighting later: the earlier of the published and the node's own wins, whichever day each came from", async () => {
    const shared = url("alpha", "x", "long-listed");
    // This node first saw the address today; the published copy saw it on the 1st.
    seed("alpha", TODAY, [shared]);
    host("alpha", "2026-10-01", [shared]);
    await restorer().ensure();
    expect(store.frontPageFirstSeen("alpha", [shared]).get(shared)).toBe("2026-10-01T08:00:00.000Z");
    // And a published sighting later than this node's own does not replace it.
    host("alpha", "2026-10-03", [url("alpha", "x", "own-earlier")]);
    store.restoreFrontPageIndex("2026-10-02", "alpha", [url("alpha", "x", "own-earlier")], "2026-10-02T07:00:00.000Z");
    store.restoreFrontPageIndex("2026-10-03", "alpha", [url("alpha", "x", "own-earlier")], "2026-10-03T09:00:00.000Z");
    expect(store.frontPageFirstSeen("alpha", [url("alpha", "x", "own-earlier")]).get(url("alpha", "x", "own-earlier"))).toBe("2026-10-02T07:00:00.000Z");
    expect(store.restoreFrontPageIndex("2026-10-02", "alpha", [url("alpha", "x", "own-earlier")], "2026-10-02T23:00:00.000Z")).toBe(0);
  });

  it("takes the published order on a node that has never published (its own is the store's seed), keeping only sources it has", async () => {
    hosted.set("frontPage/meta", { order: ["bravo", "gone", "alpha"] });
    const r = new FrontPageRestorer({ store, files, block: () => BLOCK, writer: async () => writer(), record, now: () => NOW, neverPublished: () => true });
    await r.ensure();
    expect(store.frontPageOrder()).toEqual(["bravo", "alpha"]);
    expect(events.find((e) => e.type === "front_page.restored")!.msg).toContain("order restored");
  });

  it("keeps the order of a node that has published, until a take-over from another node; then the published one is the one to go on with", async () => {
    store.setFrontPageOrder(["alpha", "bravo"]);
    hosted.set("frontPage/meta", { order: ["bravo", "alpha"] });
    const r = new FrontPageRestorer({ store, files, block: () => BLOCK, writer: async () => writer(), record, now: () => NOW, neverPublished: () => false });
    await r.ensure();
    expect(store.frontPageOrder()).toEqual(["alpha", "bravo"]);
    expect(reads).not.toContain("frontPage/meta");
    r.again();
    await r.ensure();
    expect(store.frontPageOrder()).toEqual(["bravo", "alpha"]);
    // The same again changes nothing, and a published meta with no usable order changes nothing.
    hosted.set("frontPage/meta", { order: ["unknown"] });
    r.again();
    await r.ensure();
    expect(store.frontPageOrder()).toEqual(["bravo", "alpha"]);
    expect(events.filter((e) => e.type === "front_page.restored").map((e) => /order (\w+( \w+)?)/.exec(e.msg)![1])).toEqual(["kept", "restored", "none published"]);
  });

  describe("card OR1: each page restores its own order, never another's", () => {
    const LOCAL = { ...BLOCK, sources: ["north", "south"].map((id) => ({ id, label: id, profile: id, url: `https://${id}.example.test/` })) } as unknown as FrontPageConfig;
    const page = (pageId: string, block: FrontPageConfig) => new FrontPageRestorer({ store, files, block: () => block, writer: async () => writer(), record, now: () => NOW, pageId });
    const orders = () => [store.frontPageOrder(), store.frontPageOrder("localnews")];
    beforeEach(() => {
      store.setFrontPageOrder(["bravo", "alpha"]);
      hosted.set("frontPage/meta", { order: ["bravo", "alpha"] });
      hosted.set("pages/localnews", { order: ["south", "north"] });
    });

    it("both pages taken over at once, as when the other machine stops, in either sequence, there and back", async () => {
      const [front, local] = [page("front", BLOCK), page("localnews", LOCAL)];
      for (const both of [[front, local], [local, front], [front, local]]) {
        for (const one of both) one.again();
        for (const one of both) await one.ensure();
        expect(orders()).toEqual([["bravo", "alpha"], ["south", "north"]]);
      }
      // What the other machine published for the front page since goes to the front page alone.
      hosted.set("frontPage/meta", { order: ["alpha", "bravo"] });
      front.again();
      await front.ensure();
      expect(orders()).toEqual([["alpha", "bravo"], ["south", "north"]]);
    });

    it("Local news alone: the front page's order stays, and Local news has the one published for it", async () => {
      const local = page("localnews", LOCAL);
      local.again();
      await local.ensure();
      expect(orders()).toEqual([["bravo", "alpha"], ["south", "north"]]);
    });

    it("Local news has another order here than the one the other machine published: the published one is the one to go on with", async () => {
      store.setFrontPageOrder(["north", "south"], "localnews");
      const local = page("localnews", LOCAL);
      local.again();
      await local.ensure();
      expect(orders()).toEqual([["bravo", "alpha"], ["south", "north"]]);
    });

    it("a page with no order of its own, here or published: neither gets one, and the front page's stays", async () => {
      hosted.set("pages/localnews", {});
      const local = page("localnews", LOCAL);
      local.again();
      await local.ensure();
      expect(orders()).toEqual([["bravo", "alpha"], []]);
      expect(events.at(-1)!.msg).toContain("order none published");
    });
  });

  it("gives a source with no capture of its own yesterday's published lines as background, and a source with a capture of its own none", async () => {
    seed("bravo", "2026-10-05", [url("bravo", "2026-10-05", "own")]);
    host("alpha", "2026-10-05", [url("alpha", "2026-10-05", "a")]);
    host("bravo", "2026-10-05", [url("bravo", "2026-10-05", "b")]);
    const r = restorer();
    await r.ensure();
    const background = r.background("alpha")!;
    expect(background.text).toBe("• alpha headline 1 of 2026-10-05");
    expect(background.source).toBe("alpha");
    expect(r.background("bravo")).toBeNull();
    expect(reads.filter((p) => p.startsWith("days/") && p.endsWith("/bravo"))).toEqual([]);
    // No page for yesterday: the day before's.
    hosted.delete("days/2026-10-05/sources/alpha");
    host("alpha", "2026-10-04", [url("alpha", "2026-10-04", "a")]);
    const again = restorer();
    await again.ensure();
    expect(again.background("alpha")!.text).toContain("of 2026-10-04");
  });

  it("restores nothing, reads nothing and says nothing where the mirror is off or cannot read; a failed read is one warning, never an exception", async () => {
    const off = new FrontPageRestorer({ store, files, block: () => BLOCK, writer: async () => ({ off: "a test" }), record, now: () => NOW });
    await off.ensure();
    const blind = new FrontPageRestorer({ store, files, block: () => BLOCK, writer: async () => ({ write: async () => {} }), record, now: () => NOW });
    await blind.ensure();
    expect(events).toEqual([]);
    const failing = new FrontPageRestorer({
      store,
      files,
      block: () => BLOCK,
      writer: async () => ({ write: async () => {}, read: async () => Promise.reject(new Error("UNAVAILABLE")) }),
      record,
      now: () => NOW,
    });
    await expect(failing.ensure()).resolves.toBeUndefined();
    expect(events.map((e) => [e.level, e.type])).toEqual([["warn", "front_page.restored"]]);
    expect(events[0]!.msg).toContain("UNAVAILABLE");
  });

  it("a capture of its own from before yesterday (an absence) does not shadow the published page of yesterday (card PG1)", async () => {
    seed("bravo", "2026-10-01", [url("bravo", "2026-10-01", "own")]);
    host("bravo", "2026-10-05", [url("bravo", "2026-10-05", "b")]);
    const r = restorer();
    await r.ensure();
    expect(r.background("bravo")!.text).toBe("• bravo headline 1 of 2026-10-05");
  });

  it("after a take-over from another node reads the last week again, only for what it lacks", async () => {
    const r = restorer();
    await r.ensure();
    reads = [];
    host("alpha", "2026-10-05", [url("alpha", "2026-10-05", "made-by-the-other")]);
    host("alpha", "2026-09-20", [url("alpha", "2026-09-20", "too-old")]);
    r.again();
    await r.ensure();
    expect(reads.filter((p) => p.startsWith("index/"))).toHaveLength(2 * HANDED_OVER_DAYS);
    expect(store.frontPageIndexDays("alpha")).toEqual(["2026-10-05"]);
  });
});

describe("a day document keeps the earlier sighting of each address (publish)", () => {
  it("merges what is published into the changed day document, per address the earlier wins, and writes the merged one", async () => {
    seed("alpha", TODAY, [url("alpha", "x", "a"), url("alpha", "x", "b")]);
    hosted.set(`days/${TODAY}/sources/alpha`, {
      day: TODAY,
      source: "alpha",
      page: "{}",
      firstSeen: JSON.stringify({ [url("alpha", "x", "a")]: "2026-09-01T00:00:00.000Z", [url("alpha", "x", "b")]: "2026-10-09T00:00:00.000Z" }),
    });
    await publisher().publish("test");
    const written = hosted.get(`days/${TODAY}/sources/alpha`)!;
    const seen = JSON.parse(written["firstSeen"] as string) as Record<string, string>;
    expect(seen[url("alpha", "x", "a")]).toBe("2026-09-01T00:00:00.000Z");
    // Its own is earlier than the published one for `b`: its own stays.
    expect(seen[url("alpha", "x", "b")]).toBe(`${TODAY}T09:00:00.000Z`);
    expect(events.filter((e) => e.type === "front_page.published")[0]!.msg).toMatch(/\d+ published documents read to compare/);
  });

  it("keeps the shape: the same fields, the same names", async () => {
    seed("alpha", TODAY, [url("alpha", "x", "a")]);
    await publisher().publish("test");
    expect(Object.keys(hosted.get(`days/${TODAY}/sources/alpha`)!).sort()).toEqual(["day", "firstSeen", "page", "publishedAt", "source"]);
    expect(Object.keys(hosted.get(`index/alpha__${TODAY}`)!).sort()).toEqual(["day", "publishedAt", "readAt", "source", "urls"]);
  });

  it("earlierFirstSeen: per address the earlier; null where either is not a map", () => {
    expect(earlierFirstSeen('{"a":"2","b":"1"}', '{"a":"1","c":"3"}')).toBe('{"a":"1","b":"1","c":"3"}');
    expect(earlierFirstSeen("nope", '{"a":"1"}')).toBeNull();
    expect(earlierFirstSeen('{"a":"1"}', undefined)).toBeNull();
    expect(earlierFirstSeen("[]", "{}")).toBeNull();
  });
});

describe("after a take-over the last days' documents are compared with the published ones (publish)", () => {
  async function published() {
    seed("alpha", TODAY, [url("alpha", "x", "a")]);
    seed("alpha", "2026-10-05", [url("alpha", "y", "a")]);
    seed("alpha", "2026-10-01", [url("alpha", "z", "a")]);
    const p = publisher();
    await p.publish("the mini's own");
    return p;
  }

  it("rewrites a document the other node left poorer, leaves an equal one, reads only the last three days, and does it once", async () => {
    const p = await published();
    expect(hosted.size).toBeGreaterThan(5);
    // The other node wrote today's alpha over the mini's, poorer; the mini's hash file still says it is as it wrote it.
    const mine = hosted.get(`days/${TODAY}/sources/alpha`)!;
    hosted.set(`days/${TODAY}/sources/alpha`, { ...mine, page: JSON.stringify({ poorer: true, readAt: `${TODAY}T08:00:00.000Z` }), firstSeen: JSON.stringify({ [url("alpha", "x", "a")]: "2026-10-06T13:59:00.000Z" }) });
    writes = [];
    await p.publish("nothing new");
    expect(writes).toEqual([]);
    reads = [];
    p.handedOver();
    await p.publish("after the hand-back");
    expect(writes.filter((w) => w.startsWith("days/"))).toEqual([`days/${TODAY}/sources/alpha`]);
    // The mini's page is back, with the earlier sighting of what the poorer document knew.
    expect(JSON.parse(hosted.get(`days/${TODAY}/sources/alpha`)!["page"] as string)).not.toMatchObject({ poorer: true });
    expect(JSON.parse(hosted.get(`days/${TODAY}/sources/alpha`)!["firstSeen"] as string)[url("alpha", "x", "a")]).toBe(`${TODAY}T09:00:00.000Z`);
    // 2026-10-01 is outside the three days: not read.
    expect(reads.filter((p) => p.includes("2026-10-01"))).toEqual([]);
    expect(reads.some((p) => p.includes("2026-10-05"))).toBe(true);
    // Said once, and not again.
    expect(events.filter((e) => e.type === "front_page.published").at(-1)!.msg).toMatch(/\d+ published documents read to compare/);
    reads = [];
    writes = [];
    await p.publish("again");
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("writes again a document the published copy does not have at all, and one with an index the other node changed", async () => {
    const p = await published();
    hosted.delete(`index/alpha__${TODAY}`);
    hosted.set("index/alpha__2026-10-05", { ...hosted.get("index/alpha__2026-10-05")!, urls: ["https://other.example.test/"] });
    writes = [];
    p.handedOver();
    await p.publish("hand-back");
    expect(writes.sort()).toEqual([`index/alpha__${TODAY}`, "index/alpha__2026-10-05"].sort());
    expect(hosted.get("index/alpha__2026-10-05")!["urls"]).toEqual([url("alpha", "y", "a")]);
  });

  it("is a no-op for a mirror that cannot read, and keeps the mark until it can", async () => {
    const p = await published();
    p.handedOver();
    const blind = new FrontPagePublisher({ page: { files, store, block: () => BLOCK }, writer: async () => ({ write: async () => {} }), record, stateFile: join(root, "published.json"), now: () => NOW });
    blind.handedOver();
    await expect(blind.publish("blind")).resolves.toMatchObject({ written: 0 });
  });
});

/** What another node made from a later read of the same source and day (17:40Z against this node's 09:00Z). */
function laterRead(source: string, day: string, urls: string[], firstSeen: Record<string, string> = {}, at = `${day}T17:40:00.000Z`) {
  hosted.set(`index/${source}__${day}`, { source, day, urls, readAt: at, publishedAt: "p" });
  hosted.set(`days/${day}/sources/${source}`, {
    day,
    source,
    page: JSON.stringify({ id: source, readAt: at, articles: urls.map((u, i) => ({ n: i + 1, line: `other node's line ${i + 1}`, url: u })), drudge: { splash: [], rows: [], singles: [] } }),
    firstSeen: JSON.stringify(Object.fromEntries(urls.map((u) => [u, firstSeen[u] ?? at]))),
    publishedAt: "p",
  });
}

describe("an older page never goes over a newer one (publish)", () => {
  const A = url("alpha", "x", "a");
  const B = url("alpha", "x", "b");
  const day = `days/${TODAY}/sources/alpha`;
  const index = `index/alpha__${TODAY}`;

  it("after a hand-back the other node's later read stays: the node's own last version is not put over it, page or index", async () => {
    seed("alpha", TODAY, [A]);
    const p = publisher();
    await p.publish("the mini's own, 09:00Z");
    // The other node refreshes the source at 17:40Z while this one is off; this one comes back with its 09:00Z version unchanged.
    laterRead("alpha", TODAY, [A, B], { [A]: `${TODAY}T10:00:00.000Z` });
    writes = [];
    p.handedOver();
    await p.publish("the hand-back");
    expect(writes.filter((w) => w !== day)).toEqual([]);
    // Only the first sighting is corrected where ours is earlier, in the page as published.
    expect(JSON.parse(hosted.get(day)!["page"] as string).articles[0].line).toBe("other node's line 1");
    expect(hosted.get(day)!["page"]).toBe(JSON.stringify({ id: "alpha", readAt: `${TODAY}T17:40:00.000Z`, articles: [{ n: 1, line: "other node's line 1", url: A }, { n: 2, line: "other node's line 2", url: B }], drudge: { splash: [], rows: [], singles: [] } }));
    const seen = JSON.parse(hosted.get(day)!["firstSeen"] as string) as Record<string, string>;
    expect(seen[A]).toBe(`${TODAY}T09:00:00.000Z`);
    expect(seen[B]).toBe(`${TODAY}T17:40:00.000Z`);
    expect(Object.keys(seen).sort()).toEqual([A, B].sort());
    expect(hosted.get(index)).toMatchObject({ urls: [A, B], readAt: `${TODAY}T17:40:00.000Z` });
    expect(events.filter((e) => e.type === "front_page.published").at(-1)!.msg).toMatch(/2 left as published \(a later read there\)/);
  });

  it("leaves a later read alone entirely where the first sightings agree, and writes nothing", async () => {
    seed("alpha", TODAY, [A]);
    const p = publisher();
    await p.publish("own");
    laterRead("alpha", TODAY, [A], { [A]: `${TODAY}T09:00:00.000Z` });
    writes = [];
    p.handedOver();
    await p.publish("hand-back");
    expect(writes).toEqual([]);
  });

  it("the other way: where the published one is from an earlier read, this node's is written", async () => {
    seed("alpha", TODAY, [A]);
    const p = publisher();
    await p.publish("own");
    laterRead("alpha", TODAY, [A, B], {}, `${TODAY}T06:00:00.000Z`);
    writes = [];
    p.handedOver();
    await p.publish("hand-back");
    expect(writes.sort()).toEqual([day, index].sort());
    expect(JSON.parse(hosted.get(day)!["page"] as string).readAt).toBe(`${TODAY}T09:00:00.000Z`);
    expect(hosted.get(index)).toMatchObject({ urls: [A], readAt: `${TODAY}T09:00:00.000Z` });
  });

  it("a changed document is held to the same rule: a read this node made earlier than the published one is not written, and not compared again", async () => {
    seed("alpha", TODAY, [A]);
    laterRead("alpha", TODAY, [A, B], { [A]: `${TODAY}T09:00:00.000Z` });
    const p = publisher();
    await p.publish("first publish, never published before");
    expect(writes.filter((w) => w.startsWith("days/") || w.startsWith("index/"))).toEqual([]);
    expect(JSON.parse(hosted.get(day)!["page"] as string).articles[0].line).toBe("other node's line 1");
    reads = [];
    writes = [];
    await p.publish("again");
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("a changed document from a later read than the published one is written, and so is one the published copy cannot date", async () => {
    seed("alpha", TODAY, [A]);
    hosted.set(day, { day: TODAY, source: "alpha", page: "{}", firstSeen: "{}", publishedAt: "p" });
    hosted.set(index, { source: "alpha", day: TODAY, urls: [B], publishedAt: "p" });
    await publisher().publish("first");
    expect(JSON.parse(hosted.get(day)!["page"] as string).readAt).toBe(`${TODAY}T09:00:00.000Z`);
    expect(hosted.get(index)).toMatchObject({ urls: [A] });
  });

  it("where every changed document is left as published, the state is still kept: nothing is read or written at the next publish", async () => {
    seed("alpha", TODAY, [A]);
    const p = publisher();
    await p.publish("own");
    // A newer read of its own at 09:30Z, while the published one is from 17:40Z.
    const again = { ...capture("alpha", TODAY, [A]), capturedAt: `${TODAY}T09:30:00.000Z` };
    files.writeCapture(TODAY, again);
    files.writeOutput(TODAY, { ...output("alpha", 1), links: again.links });
    store.indexFrontPageCapture(TODAY, "alpha", again.links, again.capturedAt);
    laterRead("alpha", TODAY, [A, B], { [A]: `${TODAY}T09:00:00.000Z` });
    writes = [];
    await p.publish("changed, but older");
    expect(writes).toEqual([]);
    reads = [];
    await p.publish("again");
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("publishedStays: the later read; undated leans by who built it", () => {
    const at = (iso: string | null) => ({ page: JSON.stringify({ readAt: iso }) });
    const d = "days/2026-10-06/sources/alpha";
    expect(publishedStays(d, at("2026-10-06T09:00:00.000Z"), at("2026-10-06T10:00:00.000Z"), "write")).toBe(true);
    expect(publishedStays(d, at("2026-10-06T10:00:00.000Z"), at("2026-10-06T10:00:00.000Z"), "leave")).toBe(false);
    expect(publishedStays(d, at("2026-10-06T10:00:00.000Z"), at(null), "write")).toBe(false);
    expect(publishedStays(d, at("2026-10-06T10:00:00.000Z"), at(null), "leave")).toBe(true);
    expect(publishedStays(d, at(null), at("2026-10-06T10:00:00.000Z"), "write")).toBe(true);
    expect(publishedStays("index/alpha__2026-10-06", { readAt: "2026-10-06T11:00:00.000Z" }, { readAt: "2026-10-06T10:00:00.000Z" }, "write")).toBe(false);
  });

  it("a document held unchanged is left as published where the published one cannot be dated", async () => {
    seed("alpha", TODAY, [A]);
    const p = publisher();
    await p.publish("own");
    hosted.set(day, { day: TODAY, source: "alpha", page: JSON.stringify({ poorer: true }), firstSeen: "{}", publishedAt: "p" });
    writes = [];
    p.handedOver();
    await p.publish("hand-back");
    expect(writes).toEqual([]);
  });
});

describe("the restore is done only when it was completed", () => {
  const failing = (until: () => boolean): (() => Promise<PublishWriter | { off: string }>) => async () => ({
    write: async () => {},
    read: async (path) => (until() ? Promise.reject(new Error("UNAVAILABLE")) : (reads.push(path), hosted.get(path) ?? null)),
  });
  let clock = NOW.getTime();
  const make = (writerOf: () => Promise<PublishWriter | { off: string }>) => new FrontPageRestorer({ store, files, block: () => BLOCK, writer: writerOf, record, now: () => new Date(clock) });
  beforeEach(() => {
    clock = NOW.getTime();
  });

  it("a failed read is tried again at the next call, said once an hour, and not tried again once it has been done", async () => {
    host("alpha", TODAY, [url("alpha", TODAY, "kept")]);
    let broken = true;
    const r = make(failing(() => broken));
    await r.ensure();
    await r.ensure();
    expect(events.filter((e) => e.level === "warn")).toHaveLength(1);
    expect(store.frontPageIndexDays("alpha")).toEqual([]);
    clock += 3_600_001;
    await r.ensure();
    expect(events.filter((e) => e.level === "warn")).toHaveLength(2);
    broken = false;
    await r.ensure();
    expect(store.frontPageIndexDays("alpha")).toEqual([TODAY]);
    expect(events.filter((e) => e.type === "front_page.restored" && e.level === "info")).toHaveLength(1);
    reads = [];
    await r.ensure();
    expect(reads).toEqual([]);
  });

  it("a mirror that is off, or cannot read, at that moment restores later when it can", async () => {
    host("alpha", TODAY, [url("alpha", TODAY, "kept")]);
    let writerNow: PublishWriter | { off: string } = { off: "switched off for an hour" };
    const r = make(async () => writerNow);
    await r.ensure();
    expect(events).toEqual([]);
    writerNow = { write: async () => {} };
    await r.ensure();
    expect(store.frontPageIndexDays("alpha")).toEqual([]);
    writerNow = writer();
    await r.ensure();
    expect(store.frontPageIndexDays("alpha")).toEqual([TODAY]);
  });

  it("callers that come while a read is under way wait for that one", async () => {
    host("alpha", TODAY, [url("alpha", TODAY, "kept")]);
    const r = restorer();
    await Promise.all([r.ensure(), r.ensure(), r.ensure()]);
    expect(events.filter((e) => e.type === "front_page.restored")).toHaveLength(1);
  });
});

describe("the card's pieces as the job's take-over calls them", () => {
  it("linesOf takes a published page's readable lines, its articles' first and Drudge headlines otherwise; nothing for an empty or broken one", () => {
    expect(linesOf(JSON.stringify({ articles: [{ line: "one" }, { line: " two " }, { line: "" }] }))).toBe("• one\n• two");
    expect(linesOf({ articles: [], drudge: { splash: [{ headline: "S" }], rows: [[{ headline: "R" }]], singles: [{ headline: "G" }] } })).toBe("• S\n• R\n• G");
    expect(linesOf("{")).toBeNull();
    expect(linesOf(JSON.stringify({ articles: [] }))).toBeNull();
    expect(linesOf(undefined)).toBeNull();
  });
});
