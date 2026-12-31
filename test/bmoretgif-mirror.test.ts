/**
 * M40: bmoreTGIF on the hosted mirror. A fake writer stands in for Firestore,
 * as M34's tests do; what is pinned is what is written, that a republish
 * overwrites and deletes what it no longer has, and that it never fails a run.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store/index.ts";
import { BmoretgifMirror, mergeMeta, MIRROR_EDIT_DEBOUNCE_MS } from "../src/bmoretgif/mirror.ts";
import { issueHash } from "../src/bmoretgif/preview.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { Registry } from "../src/registry/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { BATCH_MAX_BYTES, BATCH_MAX_WRITES, batchesOf, type PublishedDoc, type PublishWriter } from "../src/front-page/publish.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, 7)]);

let root: string;
let store: Store;
let written: PublishedDoc[][];
let removed: string[][];
let events: { type: string; level: string; msg: string }[];
let fail: Error | null;

const writer: PublishWriter = {
  async write(docs) {
    if (fail) throw fail;
    written.push([...docs]);
  },
  async remove(paths) {
    removed.push([...paths]);
  },
};

function weekend(friday: string, happenings: { id: string; picture?: number }[], extra: Record<string, unknown> = {}) {
  const folder = join(root, friday);
  mkdirSync(join(folder, "images"), { recursive: true });
  const issue = {
    weekend: { fri: friday },
    assembledAt: `${friday}T08:00:00.000Z`,
    sources: [],
    happenings: happenings.map((h) => {
      if (h.picture === undefined) return { id: h.id, title: h.id, image: null };
      const path = join(folder, "images", `${h.id}.jpg`);
      writeFileSync(path, jpeg(h.picture));
      return { id: h.id, title: h.id, image: { path, width: 800, height: 600, from: "primary", source: "primary" } };
    }),
    ...extra,
  };
  writeFileSync(join(folder, "issue.json"), JSON.stringify(issue));
}

function mirror(off?: string, extra: { yieldToLoop?: () => Promise<void>; slow?: (unit: string, ms: number) => void; slowMs?: number } = {}) {
  return new BmoretgifMirror({
    ...extra,
    dir: root,
    store,
    writer: async () => (off ? { off } : writer),
    record: (event) => events.push(event as never),
    stateFile: join(root, "mirror-published.json"),
    now: () => new Date("2026-10-23T12:00:00.000Z"),
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bmoretgif-mirror-"));
  store = new Store(":memory:");
  written = [];
  removed = [];
  events = [];
  fail = null;
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the bmoreTGIF mirror", () => {
  it("publishes every weekend with an issue, its pictures, and the meta, with no local paths", async () => {
    weekend("2026-10-16", [{ id: "early-show" }]);
    weekend("2026-10-23", [{ id: "get-the-led-out", picture: 2_000 }, { id: "no-picture" }], {
      excluded: [{ title: "A standing trivia night", reason: "standing" }],
    });
    mkdirSync(join(root, "2026-10-30")); // a folder with no issue yet
    mkdirSync(join(root, "archive"));
    const run = store.startBmoretgifRun("2026-10-23", "assemble", new Date(), "manager");
    store.finishBmoretgifRun(run, { state: "ok", counts: { happenings: 2 } }, new Date());

    const outcome = await mirror().publish("at start");
    expect(outcome).toEqual({ written: 4, unchanged: 0, removed: 0, dropped: 0 });
    const docs = Object.fromEntries(written.flat().map((doc) => [doc.path, doc.data]));
    expect(Object.keys(docs).sort()).toEqual(["bmoretgif/2026-10-16", "bmoretgif/2026-10-23", "bmoretgif/2026-10-23/pictures/get-the-led-out", "bmoretgif/meta"]);
    expect(docs["bmoretgif/meta"]).toEqual({
      latest: "2026-10-23",
      fridays: ["2026-10-23", "2026-10-16"],
      latestRun: { id: run, friday: "2026-10-23", state: "ok", finished: expect.any(String), read: null, sources: null, reason: null, startedBy: "manager" },
      publishedAt: "2026-10-23T12:00:00.000Z",
    });

    const friday = docs["bmoretgif/2026-10-23"]!;
    expect(friday).toMatchObject({ friday: "2026-10-23", counts: { happenings: 2 }, runId: run, startedBy: "manager", pictures: ["get-the-led-out"] });
    expect(friday.issue).not.toContain(root);
    const issue = JSON.parse(friday.issue as string);
    expect(issue.happenings[0].image).toEqual({ width: 800, height: 600 });
    expect(issue.excluded).toEqual([{ title: "A standing trivia night", reason: "standing" }]);
    expect(docs["bmoretgif/2026-10-16"]).toMatchObject({ counts: null, runId: null, startedBy: null, pictures: [] });

    const picture = docs["bmoretgif/2026-10-23/pictures/get-the-led-out"]!;
    expect(picture).toMatchObject({ contentType: "image/jpeg", width: 800, height: 600 });
    expect(Buffer.from(picture.base64 as string, "base64")).toEqual(jpeg(2_000));
    expect(events).toEqual([
      { level: "info", type: "bmoretgif.mirrored", msg: "4 documents written, 0 unchanged, 0 removed (at start); 2 weekends" },
    ]);
  });

  it("writes only what changed, and a republished weekend overwrites and deletes the pictures it lost", async () => {
    weekend("2026-10-23", [{ id: "a", picture: 100 }, { id: "b", picture: 100 }]);
    await mirror().publish("at start");
    written = [];
    events = [];
    expect(await mirror().publish("again")).toEqual({ written: 0, unchanged: 4, removed: 0, dropped: 0 });
    expect(written).toEqual([]);
    expect(events).toEqual([{ level: "info", type: "bmoretgif.mirrored", msg: "0 documents written, 4 unchanged, 0 removed (again); 0 weekends" }]);

    weekend("2026-10-23", [{ id: "a", picture: 100 }, { id: "c" }]);
    expect(await mirror().publish("after an assembly")).toEqual({ written: 1, unchanged: 2, removed: 1, dropped: 0 });
    expect(written.flat().map((doc) => doc.path)).toEqual(["bmoretgif/2026-10-23"]);
    expect(removed).toEqual([["bmoretgif/2026-10-23/pictures/b"]]);
  });

  it("leaves out a picture over the document cap, and counts it", async () => {
    weekend("2026-10-23", [{ id: "huge", picture: 700_000 }, { id: "fine", picture: 100 }]);
    const outcome = await mirror().publish("at start");
    expect(outcome.dropped).toBe(1);
    expect(written.flat().map((doc) => doc.path)).not.toContain("bmoretgif/2026-10-23/pictures/huge");
    expect(written.flat().find((doc) => doc.path === "bmoretgif/2026-10-23")!.data.pictures).toEqual(["fine"]);
    expect(events[0]!.msg).toMatch(/1 picture\(s\) over the cap left out$/);
  });

  it("is quiet when the mirror is off, and a failed write is a warning the next pass retries", async () => {
    weekend("2026-10-23", [{ id: "a" }]);
    expect(await mirror("front_page.publish.enabled is false").publish("at start")).toMatchObject({ written: 0, skipped: "front_page.publish.enabled is false" });
    expect(events).toEqual([]);

    fail = new Error("PERMISSION_DENIED");
    expect((await mirror().publish("after an assembly")).written).toBe(0);
    expect(events).toEqual([{ level: "warn", type: "bmoretgif.mirror_failed", msg: "2 documents not published (after an assembly): PERMISSION_DENIED" }]);
    fail = null;
    expect((await mirror().publish("after an assembly")).written).toBe(2);
  });
});

describe("a large weekend's writes", () => {
  it("are split into commits under Firestore's 10 MiB and 500 writes, in order, nothing lost", async () => {
    // Issue 9's shape: 76 documents, most of them pictures, refused whole as one batch over 10 MiB.
    weekend("2026-10-23", Array.from({ length: 30 }, (_, i) => ({ id: `happening-${i}`, picture: 600_000 })));
    const { docs } = await mirror().documents();
    const batches = batchesOf(docs);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      const bytes = batch.reduce((sum, doc) => sum + Buffer.byteLength(doc.path) + Buffer.byteLength(JSON.stringify(doc.data)), 0);
      expect(bytes).toBeLessThanOrEqual(BATCH_MAX_BYTES);
      expect(batch.length).toBeLessThanOrEqual(BATCH_MAX_WRITES);
    }
    expect(batches.flat().map((doc) => doc.path)).toEqual(docs.map((doc) => doc.path));
    // By count as well: 900 small documents are three batches.
    const small = Array.from({ length: 900 }, (_, i) => ({ path: `x/${i}`, data: { n: i } }));
    expect(batchesOf(small).map((batch) => batch.length)).toEqual([400, 400, 100]);
    expect(batchesOf([])).toEqual([]);
  });
});

describe("Publish's preview on the twin (plan 316f530)", () => {
  it("publishes the newest preview's pages and its summary, drops a page over the cap, and removes pages a newer preview no longer has", async () => {
    weekend("2026-10-23", [{ id: "a" }]);
    const page = (n: number, k: number, bytes: number) => {
      const folder = join(root, "2026-10-23", "preview", String(n));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `page-${String(k).padStart(3, "0")}.jpg`), jpeg(bytes));
    };
    const meta = (n: number, pages: number) =>
      writeFileSync(join(root, "2026-10-23", "preview", String(n), "meta.json"), JSON.stringify({ friday: "2026-10-23", n, at: "2026-10-25T12:00:00.000Z", docId: `doc${n}`, issueHash: "stale", pages, images: 0, imagesDropped: 0, imageBytes: 0, published: null }));
    page(1, 1, 100);
    page(1, 2, 100);
    page(1, 3, 800_000); // over the cap once base64'd
    meta(1, 3);
    await mirror().publish("preview");
    const docs = Object.fromEntries(written.flat().map((doc) => [doc.path, doc.data]));
    expect(Object.keys(docs).filter((p) => p.includes("/preview/")).sort()).toEqual(["bmoretgif/2026-10-23/preview/1", "bmoretgif/2026-10-23/preview/2"]);
    expect(docs["bmoretgif/2026-10-23/preview/1"]).toMatchObject({ n: 1, k: 1, contentType: "image/jpeg" });
    expect(Buffer.from(docs["bmoretgif/2026-10-23/preview/2"]!.base64 as string, "base64")).toEqual(jpeg(100));
    // The issue it was made from has changed since ("stale" is no hash of it): not current.
    // Its cards' pages unknown: a preview before them, and one whose third page was left out besides.
    expect(docs["bmoretgif/2026-10-23"]!.preview).toEqual({ n: 1, at: "2026-10-25T12:00:00.000Z", pages: 2, current: false, published: null, cards: null });
    // A newer preview of one page: page 2 goes.
    page(2, 1, 120);
    meta(2, 1);
    written = [];
    await mirror().publish("preview");
    expect(removed.flat()).toContain("bmoretgif/2026-10-23/preview/2");
    expect(written.flat().find((d) => d.path === "bmoretgif/2026-10-23/preview/1")!.data).toMatchObject({ n: 2, k: 1 });
  });

  /** Plan c36a8a1: the hosted copy's Publish filters a preview's pages by its cards, as the mini's does. */
  it("carries each card's page when every page is shown, and none when a page was left out", async () => {
    weekend("2026-10-23", [{ id: "a" }]);
    const folder = join(root, "2026-10-23", "preview", "1");
    mkdirSync(folder, { recursive: true });
    const cards = [{ page: 2, id: "a" }];
    const meta = (pages: number) => writeFileSync(join(folder, "meta.json"), JSON.stringify({ friday: "2026-10-23", n: 1, at: "2026-10-25T12:00:00.000Z", docId: "doc1", issueHash: "stale", pages, images: 0, imagesDropped: 0, imageBytes: 0, published: null, cards }));
    for (const k of [1, 2]) writeFileSync(join(folder, `page-00${k}.jpg`), jpeg(100));
    meta(2);
    await mirror().publish("preview");
    const summary = () => written.flat().filter((d) => d.path === "bmoretgif/2026-10-23").at(-1)!.data.preview;
    expect(summary()).toMatchObject({ pages: 2, cards });
    writeFileSync(join(folder, "page-003.jpg"), jpeg(800_000));
    meta(3);
    await mirror().publish("preview");
    expect(summary()).toMatchObject({ pages: 2, cards: null });
  });
});

/** Plans c36a8a1, e057b71: the hosted copy's day, time and distance filters on an issue made before cards carried them. */
describe("the mirrored issue's filled cards", () => {
  it("carries each card's starts read from its label and its coords from its stored place, the issue file untouched", async () => {
    const MAPS = "https://maps.google.test/?cid=7";
    weekend("2026-11-06", [{ id: "a" }, { id: "b" }], {});
    const file = join(root, "2026-11-06", "issue.json");
    const issue = JSON.parse(readFileSync(file, "utf8"));
    issue.happenings[0] = { ...issue.happenings[0], dayLabel: "Fri 6p (also Sat 9p)", place: { name: "Holy Frijoles", address: "908 W 36th St", mapsUrl: MAPS, inCity: true } };
    issue.happenings[1] = { ...issue.happenings[1], dayLabel: "Sat noon", starts: ["2026-11-07T12:00"], coords: { lat: 1, lng: 2 } };
    writeFileSync(file, JSON.stringify(issue));
    const before = readFileSync(file, "utf8");
    store.saveBmoretgifPlace({ address: "places:holy", state: "placed", matched_address: null, lat: 39.33, lon: -76.63, geoid: "24510", source: "places", name: "Holy Frijoles", formatted_address: "908 W 36th St, Baltimore, MD 21211, USA", google_place_id: "g7", maps_url: MAPS } as never);
    await mirror().publish("at start");
    const doc = JSON.parse(written.flat().find((d) => d.path === "bmoretgif/2026-11-06")!.data.issue as string);
    expect(doc.happenings[0]).toMatchObject({ starts: ["2026-11-06T18:00", "2026-11-07T21:00"], coords: { lat: 39.33, lng: -76.63 } });
    // A card that carries them keeps its own.
    expect(doc.happenings[1]).toMatchObject({ starts: ["2026-11-07T12:00"], coords: { lat: 1, lng: 2 } });
    expect(readFileSync(file, "utf8")).toBe(before);
    // Its document changed (a place stored since): written again by the next mirror, as at a restart's.
    store.saveBmoretgifPlace({ address: "places:holy", state: "placed", matched_address: null, lat: 39.34, lon: -76.63, geoid: "24510", source: "places", name: "Holy Frijoles", formatted_address: null, google_place_id: "g7", maps_url: MAPS } as never);
    written = [];
    const again = await mirror().publish("at start");
    expect(written.flat().map((d) => d.path)).toContain("bmoretgif/2026-11-06");
    expect(again.written).toBeGreaterThan(0);
  });
});

describe("the meta with another node's weekends in it (card V6)", () => {
  let cloud: Map<string, Record<string, unknown>>;
  let reads: number;
  const shared: PublishWriter = {
    write: async (docs) => {
      written.push([...docs]);
      for (const doc of docs) cloud.set(doc.path, JSON.parse(JSON.stringify(doc.data)));
    },
    remove: async (paths) => paths.forEach((path) => cloud.delete(path)),
    read: async (path) => (reads++, cloud.get(path) ?? null),
  };
  const here = (name: string) => new BmoretgifMirror({ dir: root, store, writer: async () => shared, record: (event) => events.push(event as never), stateFile: join(root, `${name}.json`), now: () => new Date("2026-10-23T12:00:00.000Z") });
  const meta = () => cloud.get("bmoretgif/meta") as { latest: string; fridays: string[]; latestRun: Record<string, unknown> | null };
  const run = (friday: string, finished: string, id: number) => ({ id, friday, state: "ok", finished, read: null, sources: null, reason: null, startedBy: "schedule" });
  beforeEach(() => {
    cloud = new Map();
    reads = 0;
  });

  it("keeps the newer weekends another node published, and its last run", async () => {
    cloud.set("bmoretgif/meta", { latest: "2026-10-30", fridays: ["2026-10-30", "2026-10-16"], latestRun: run("2026-10-30", "2026-10-29T08:00:00.000Z", 7), publishedAt: "x" });
    weekend("2026-10-23", [{ id: "a" }]);
    store.finishBmoretgifRun(store.startBmoretgifRun("2026-10-23", "assemble", new Date(), "schedule"), { state: "ok", counts: { happenings: 1 } }, new Date());
    await here("one").publish("after a make");
    expect(meta()).toMatchObject({ latest: "2026-10-30", fridays: ["2026-10-30", "2026-10-23", "2026-10-16"], latestRun: { id: 7 } });
  });

  it("is written again when another node's list has replaced it, and not when only the order of its keys differs", async () => {
    weekend("2026-10-23", [{ id: "a" }]);
    const one = here("one");
    await one.publish("at start");
    const right = meta();
    cloud.set("bmoretgif/meta", Object.fromEntries(Object.entries(right).reverse()));
    written = [];
    expect((await one.publish("again")).written).toBe(0);
    cloud.set("bmoretgif/meta", { latest: "2026-10-16", fridays: ["2026-10-16"], latestRun: null });
    expect((await one.publish("again")).written).toBe(1);
    expect(meta().fridays).toEqual(["2026-10-23", "2026-10-16"]);
    expect(reads).toBe(3);
  });

  it("drops a weekend only where this node published it and has it no more", async () => {
    weekend("2026-10-16", [{ id: "a" }]);
    weekend("2026-10-23", [{ id: "a" }]);
    await here("one").publish("at start");
    rmSync(join(root, "2026-10-16"), { recursive: true });
    await here("two").publish("another node, which never had it");
    expect(meta().fridays).toEqual(["2026-10-23", "2026-10-16"]);
    await here("one").publish("the node that did");
    expect(meta().fridays).toEqual(["2026-10-23"]);
  });

  it("says the later of two nodes' runs of one weekend", () => {
    const own = { latest: "2026-10-23", fridays: ["2026-10-23"], latestRun: run("2026-10-23", "2026-10-22T08:00:00.000Z", 1) };
    const other = { latest: "2026-10-23", fridays: ["2026-10-23"], latestRun: run("2026-10-23", "2026-10-22T09:00:00.000Z", 2) };
    expect(mergeMeta(own, other, () => true)["latestRun"]).toMatchObject({ id: 2 });
    expect(mergeMeta(other, own, () => true)["latestRun"]).toMatchObject({ id: 2 });
    expect(mergeMeta(own, null, () => true)).toEqual(own);
  });

  it("publishes nothing when the published list cannot be read", async () => {
    weekend("2026-10-23", [{ id: "a" }]);
    const m = new BmoretgifMirror({ dir: root, store, writer: async () => ({ ...shared, read: async () => Promise.reject(new Error("unreachable")) }), record: (event) => events.push(event as never), stateFile: join(root, "s.json") });
    expect((await m.publish("at start")).written).toBe(0);
    expect(written).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "bmoretgif.mirror_failed", level: "warn" });
  });
});

describe("after the owner's edits", () => {
  it("passes once, a minute after the last of a burst", async () => {
    vi.useFakeTimers();
    try {
      weekend("2026-10-23", [{ id: "a" }]);
      const m = mirror();
      const whys: string[] = [];
      const publish = m.publish.bind(m);
      m.publish = (why: string) => (whys.push(why), publish(why));
      m.publishSoon("edit");
      await vi.advanceTimersByTimeAsync(MIRROR_EDIT_DEBOUNCE_MS - 1000);
      m.publishSoon("edit");
      await vi.advanceTimersByTimeAsync(MIRROR_EDIT_DEBOUNCE_MS - 1000);
      expect(whys).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(whys).toEqual(["edit"]);
      await vi.advanceTimersByTimeAsync(5 * MIRROR_EDIT_DEBOUNCE_MS);
      expect(whys).toEqual(["edit"]);
      vi.useRealTimers();
      await vi.waitFor(() => expect(events.some((e) => e.type === "bmoretgif.mirrored" && e.msg.includes("(edit)"))).toBe(true));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the runner's afterRun", () => {
  const registryOver = () =>
    new Registry({
      config: parseConfig(configYaml()),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
  const schedule = () => ({ enabled: true, hour: 4, timezone: "America/New_York" });
  const now = () => new Date("2026-10-21T12:00:00-04:00");

  it("follows an assembled run only, and cannot fail it", async () => {
    const after: string[] = [];
    const registry = registryOver();
    const ok = new BmoretgifRunner({ registry, schedule, now, assemble: async () => ({ counts: {} }), afterRun: (friday) => after.push(friday) });
    await ok.run("assemble");
    expect(after).toEqual(["2026-10-23"]);

    const failing = new BmoretgifRunner({ registry, schedule, now, assemble: async () => Promise.reject(new Error("no")), afterRun: (friday) => after.push(friday) });
    await failing.run("assemble");
    expect(after).toEqual(["2026-10-23"]);

    const throwing = new BmoretgifRunner({ registry, schedule, now, assemble: async () => ({ counts: {} }), afterRun: () => { throw new Error("mirror"); } });
    await throwing.run("assemble");
    expect(store.latestBmoretgifRun("2026-10-23")).toMatchObject({ state: "ok" });
  });
});

describe("one issue at a time, the loop given back between them (card S1, fix A)", () => {
  const hashOf = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 32);
  const stateFile = () => JSON.parse(readFileSync(join(root, "mirror-published.json"), "utf8")) as Record<string, string>;

  it("publishes the very documents documents() lists, with the very hashes; a changed weekend is written and an unchanged one is not", async () => {
    weekend("2026-10-16", [{ id: "a", picture: 100 }]);
    weekend("2026-10-23", [{ id: "b", picture: 200 }, { id: "c" }]);
    const m = mirror();
    const listed = (await m.documents()).docs;
    await m.publish("first");
    const strip = (docs: PublishedDoc[]) => docs.map(({ path, data }) => ({ path, data: { ...data, publishedAt: undefined } }));
    expect(strip(written.flat())).toEqual(strip(listed));
    expect(Object.fromEntries(listed.map((doc) => [doc.path, hashOf(doc.data)]))).toEqual(stateFile());
    // Fridays newest first, each with its pictures before it, the meta last: the order they were always in.
    expect(listed.map((doc) => doc.path)).toEqual([
      expect.stringMatching(/^bmoretgif\/2026-10-23\/pictures\//),
      "bmoretgif/2026-10-23",
      expect.stringMatching(/^bmoretgif\/2026-10-16\/pictures\//),
      "bmoretgif/2026-10-16",
      "bmoretgif/meta",
    ]);
    written = [];
    events = [];
    // 10-16's picture changes (its size), 10-23 does not; the issue documents and the meta do not either (their words are the same).
    weekend("2026-10-16", [{ id: "a", picture: 300 }]);
    const out = await m.publish("after an assembly");
    expect(written.flat().map((doc) => doc.path)).toEqual(["bmoretgif/2026-10-16/pictures/a"]);
    expect(out).toMatchObject({ written: 1, unchanged: 4, removed: 0 });
    expect(Object.fromEntries((await m.documents()).docs.map((doc) => [doc.path, hashOf(doc.data)]))).toEqual(stateFile());
  });

  it("gives the loop back after every issue and the meta: no stretch between two gives builds more than one weekend", async () => {
    weekend("2026-10-09", [{ id: "a", picture: 50 }]);
    weekend("2026-10-16", [{ id: "b", picture: 50 }]);
    weekend("2026-10-23", [{ id: "c", picture: 50 }]);
    let yields = 0;
    const m = mirror(undefined, { yieldToLoop: async () => void (yields += 1) });
    await m.publish("at start");
    // Three weekends and the meta, and the turn before the first (card S1c).
    expect(yields).toBe(5);
  });

  it("names a unit that held the loop over the threshold, by name and ms (card S1b)", async () => {
    weekend("2026-10-09", [{ id: "a", picture: 50 }]);
    weekend("2026-10-16", [{ id: "b", picture: 50 }]);
    const said: string[] = [];
    await mirror(undefined, { slowMs: 0, slow: (unit) => said.push(unit) }).publish("at start");
    expect(said).toEqual(["weekend 2026-10-16", "weekend 2026-10-09", "meta"]);
  });
});

describe("the loop turns while a weekend's pictures and pages are read", () => {
  const FRIDAY = "2026-10-23";
  const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
  const preview = (n: number, pages: number, extra: Record<string, unknown> = {}) => {
    const folder = join(root, FRIDAY, "preview", String(n));
    mkdirSync(folder, { recursive: true });
    for (let k = 1; k <= pages; k++) writeFileSync(join(folder, `page-00${k}.jpg`), jpeg(100 * n + k));
    writeFileSync(join(folder, "meta.json"), JSON.stringify({ friday: FRIDAY, n, at: "2026-10-22T12:00:00.000Z", docId: "d", issueHash: issueHash(root, FRIDAY), pages, images: 1, imagesDropped: 0, imageBytes: 1, cards: [{ page: 1, id: "a" }], published: null, ...extra }));
  };
  /** The issue as one version of it: its title and its pictures' size say which. */
  const version = (n: number) => weekend(FRIDAY, [{ id: "a", picture: 1_000 + n }, { id: "b", picture: 2_000 + n }], { title: `version ${n}` });
  const versionsIn = (docs: PublishedDoc[]) => {
    const size = (id: string) => Buffer.from(docs.find((d) => d.path.endsWith(`/pictures/${id}`))!.data.base64 as string, "base64").length - 4;
    const own = docs.find((d) => d.path === `bmoretgif/${FRIDAY}`)!.data;
    return { issue: (JSON.parse(own.issue as string) as { title: string }).title, a: size("a") - 1_000, b: size("b") - 2_000, current: (own.preview as { current: boolean } | null)?.current };
  };
  /** Something done while the loop is given back: the places' first batches are asked for after the files were read and before the documents are made. */
  const meanwhile = (change: (time: number) => void) => {
    const asked = store.bmoretgifPlacesWithCoordinates.bind(store);
    let times = 0;
    const spy = vi.spyOn(store, "bmoretgifPlacesWithCoordinates").mockImplementation((...args) => {
      if (args.length > 0) change(++times);
      return asked(...args);
    });
    return { spy, times: () => times };
  };

  it("publishes the bytes it always did", async () => {
    weekend("2026-10-16", [{ id: "early", picture: 50 }, { id: "words-only" }]);
    version(1);
    preview(1, 2);
    store.saveBmoretgifPlace({ address: "1 Example St", state: "matched", matched_address: null, lat: 39.3, lon: -76.6, geoid: null, source: "census" } as never);
    // Taken from the mirror as it was when it read each weekend in one stretch.
    expect(sha((await mirror().documents()).docs)).toBe("a60eee379085997101cea13a80b89775");
  });

  it("gives the loop back at every file", async () => {
    weekend(FRIDAY, Array.from({ length: 20 }, (_, i) => ({ id: `card-${i}`, picture: 100 })));
    preview(1, 5);
    let turns = 0;
    let going = true;
    const turn = () => {
      turns += 1;
      if (going) setImmediate(turn);
    };
    setImmediate(turn);
    await mirror().documents();
    going = false;
    expect(turns).toBeGreaterThanOrEqual(25);
  });

  it("an edit while the files are read: the weekend is read again, never half of each", async () => {
    version(1);
    preview(1, 1);
    const { times } = meanwhile((time) => {
      if (time === 1) version(2);
    });
    expect(versionsIn((await mirror().documents()).docs)).toEqual({ issue: "version 2", a: 2, b: 2, current: false });
    expect(times()).toBe(2);
  });

  it("a picture alone put in place of another, a new preview, and a file that went are noticed too", async () => {
    version(1);
    meanwhile((time) => {
      if (time === 1) writeFileSync(join(root, FRIDAY, "images", "a.jpg"), jpeg(1_007));
      if (time === 2) preview(1, 1);
    });
    const docs = (await mirror().documents()).docs;
    expect(versionsIn(docs)).toMatchObject({ a: 7, b: 1, current: true });
    vi.restoreAllMocks();
    meanwhile((time) => {
      if (time === 1) rmSync(join(root, FRIDAY, "images", "a.jpg"));
    });
    expect((await mirror().documents()).docs.map((d) => d.path)).toEqual([`bmoretgif/${FRIDAY}/pictures/b`, `bmoretgif/${FRIDAY}/preview/1`, `bmoretgif/${FRIDAY}`, "bmoretgif/meta"]);
  });

  it("a weekend that changes every time is read in one stretch in the end, and whole", async () => {
    version(0);
    const { times } = meanwhile((time) => version(time));
    expect(versionsIn((await mirror().documents()).docs)).toMatchObject({ issue: "version 2", a: 2, b: 2 });
    expect(times()).toBe(2);
  });

  it("a file that can't be used stops the pass with its own reason, as before", async () => {
    version(1);
    writeFileSync(join(root, FRIDAY, "images", "a.jpg"), "not a picture");
    expect(await mirror().publish("test")).toMatchObject({ written: 0, skipped: "nothing published (test): the image of a is not a JPEG" });
  });
});
