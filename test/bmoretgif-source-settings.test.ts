/**
 * The Make tab's sources (29 October 2026, the owner's asks): what each was
 * last read as, its default tick, and the curator order, on the daemon's
 * route, in the mirror's meta, and saved from the twin through Firestore.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { BmoretgifRunner, weekendOf, type AssembleOptions } from "../src/bmoretgif/runner.ts";
import { BmoretgifFiles, type SourceCapture } from "../src/bmoretgif/files.ts";
import { capturingAssemble } from "../src/bmoretgif/assemble.ts";
import { BmoretgifMirror } from "../src/bmoretgif/mirror.ts";
import { SourcesRequests, type SourcesRequest } from "../src/bmoretgif/requests.ts";
import { enabledSources, listedSources, starredSources } from "../src/bmoretgif/source-settings.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TZ = "America/New_York";
const NOW = () => new Date("2026-10-21T12:00:00-04:00");
const FRIDAY = "2026-10-23";
const SOURCES = [
  { id: "bmoreart", label: "BmoreArt", profile: "anon", url: "https://bmoreart.com/events", kind: "page" },
  { id: "beat", label: "Baltimore Beat", profile: "anon", url: "https://baltimorebeat.com/category/arts/", kind: "article-list" },
  { id: "cal", label: "A calendar", profile: "anon", url: "https://cal.example/feed.ics", kind: "ics" },
];
const IDS = SOURCES.map((s) => s.id);
const TOKEN = "test-token-examplesssssssssssssssss";
const bearer = { authorization: `Bearer ${TOKEN}` };

let dir: string;
let store: Store;
let registry: Registry;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-sources-"));
  store = new Store(":memory:");
  const config = parseConfig(configYaml((doc: any) => (doc.bmoretgif = { timezone: TZ, sources: SOURCES })));
  registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const schedule = () => ({ enabled: true, hour: 4, timezone: TZ });

const page = (source: string, finalUrl: string, capturedAt: string, hops: string[] = [finalUrl]): SourceCapture =>
  ({ source, kind: "article-list", url: "seed", hops, finalUrl, title: "", capturedAt, text: "", links: [], images: [], bytes: 0, truncated: false, signature: {}, dated: true }) as never;

describe("what each source was last read as", () => {
  it("is its newest weekend's capture: a located page's address and hops, a calendar's feed, the run that read it; null never read", () => {
    const files = new BmoretgifFiles(dir);
    const run = store.startBmoretgifRun("2026-10-30", "assemble", new Date("2026-10-29T16:00:00Z"));
    files.writeCapture("2026-10-23", page("beat", "https://baltimorebeat.com/last-weeks-picks/", "2026-10-22T16:05:00Z"));
    files.writeCapture("2026-10-30", page("beat", "https://baltimorebeat.com/this-weeks-picks/", "2026-10-29T16:05:00Z", ["https://baltimorebeat.com/category/arts/", "https://baltimorebeat.com/this-weeks-picks/"]));
    files.writeCapture("2026-10-30", { source: "cal", kind: "ics", url: "https://cal.example/feed.ics", capturedAt: "2026-10-29T16:06:00Z", events: [] });
    const listed = listedSources(SOURCES, store, files);
    expect(listed.find((s) => s.id === "beat")).toMatchObject({
      lastRead: "https://baltimorebeat.com/this-weeks-picks/",
      lastReadHops: ["https://baltimorebeat.com/category/arts/", "https://baltimorebeat.com/this-weeks-picks/"],
      lastReadAt: "2026-10-29T16:05:00Z",
      lastReadRun: run,
    });
    expect(listed.find((s) => s.id === "cal")).toMatchObject({ lastRead: "https://cal.example/feed.ics", lastReadHops: [], lastReadRun: run });
    expect(listed.find((s) => s.id === "bmoreart")).toMatchObject({ lastRead: null, lastReadAt: null, lastReadRun: null });
    // Its curation sentence as the config gives it (the owner's ask, 30 October); null with none.
    expect(listed.find((s) => s.id === "bmoreart")!.curation).toBeNull();
    const curated = listedSources([{ ...SOURCES[0]!, curation: "Staff-moderated calendar: a named events manager reviews every submission." }], store, files);
    expect(curated[0]!.curation).toBe("Staff-moderated calendar: a named events manager reviews every submission.");
    // Its submit line likewise (plan 08259fa): null with none, else the config's value.
    expect(listed.find((s) => s.id === "bmoreart")!.submit).toBeNull();
    expect(listedSources([{ ...SOURCES[0]!, submit: "mailto:events@example.org" }], store, files)[0]!.submit).toBe("mailto:events@example.org");
    // Read again after a newer capture: the cache follows the file.
    files.writeCapture("2026-10-30", page("beat", "https://baltimorebeat.com/rewritten/", "2026-10-29T17:00:00Z"));
    expect(listedSources(SOURCES, store, files).find((s) => s.id === "beat")!.lastRead).toBe("https://baltimorebeat.com/rewritten/");
  });
});

describe("the route", () => {
  async function app(extra: Record<string, unknown> = {}) {
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const runner = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
    const built = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, bmoretgif: { registry, runner, schedule, dir, sources: () => SOURCES, ...extra } });
    await built.ready();
    return built;
  }

  it("saves the ticks, the order, or both, says both in force, lists each source's tick, and refuses what it cannot save", async () => {
    const mirrored: string[] = [];
    const a = await app({ mirror: (why: string) => mirrored.push(why) });
    try {
      const put = (payload: object) => a.inject({ method: "PUT", url: "/api/bmoretgif/sources/order", headers: bearer, payload });
      const ticks = await put({ enabled: ["cal", "bmoreart"] });
      expect(ticks.statusCode).toBe(200);
      expect(ticks.json()).toEqual({ order: IDS, enabled: ["bmoreart", "cal"], starred: [] });
      expect(store.bmoretgifSourcesSaved()).toMatchObject({ by: "page" });
      const both = await put({ order: ["cal", "beat"], enabled: ["beat"] });
      expect(both.json()).toEqual({ order: ["cal", "beat", "bmoreart"], enabled: ["beat"], starred: [] });
      // A star alone keeps the ticks; a tick alone keeps the stars; an empty list unstars every one.
      expect((await put({ starred: ["bmoreart", "cal"] })).json()).toEqual({ order: ["cal", "beat", "bmoreart"], enabled: ["beat"], starred: ["bmoreart", "cal"] });
      expect((await put({ enabled: ["beat", "cal"] })).json()).toMatchObject({ enabled: ["beat", "cal"], starred: ["bmoreart", "cal"] });
      const listed = (await a.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer })).json().sources as { id: string; enabled: boolean; starred: boolean }[];
      expect(listed.map((s) => [s.id, s.enabled, s.starred])).toEqual([["cal", true, true], ["beat", true, false], ["bmoreart", false, true]]);
      expect((await put({ starred: [] })).json()).toMatchObject({ enabled: ["beat", "cal"], starred: [] });
      expect(mirrored).toHaveLength(5);
      for (const [payload, why] of [
        [{}, /name "order", "enabled", "starred" or more than one/],
        [{ starred: ["nowhere"] }, /"starred" must list sources/],
        [{ enabled: [] }, /at least one/],
        [{ enabled: ["nowhere"] }, /"enabled" must list sources/],
        [{ enabled: ["beat", "beat"] }, /"enabled" must list sources/],
          [{ order: ["beat"], enabled: "beat" }, /"enabled" must list sources/],
      ] as const) {
        const refused = await put(payload);
        expect(refused.statusCode, JSON.stringify(payload)).toBe(400);
        expect(refused.json().message).toMatch(why);
      }
      // Refusals saved nothing.
      expect(enabledSources(SOURCES, store)).toEqual(["beat", "cal"]);
      expect(starredSources(SOURCES, store)).toEqual([]);
    } finally {
      await a.close();
    }
  });
});

describe("a make that names no sources", () => {
  function runner(seen: AssembleOptions[]) {
    return new BmoretgifRunner({
      registry,
      schedule,
      now: NOW,
      sources: () => IDS,
      enabled: () => enabledSources(SOURCES, store),
      starred: () => starredSources(SOURCES, store),
      assemble: async (_weekend, options) => (seen.push(options!), { counts: {} }),
    });
  }

  it("reads every source until one is unticked, then the ticked ones, as a full make; naming exactly those is full too", async () => {
    const seen: AssembleOptions[] = [];
    const r = runner(seen);
    await r.run("assemble");
    expect(seen.at(-1)).toMatchObject({ sources: null, draft: null });
    store.saveBmoretgifSources({ enabled: new Map([["bmoreart", true], ["beat", false], ["cal", true]]) }, "page");
    await r.run("assemble");
    expect(seen.at(-1)).toMatchObject({ sources: ["bmoreart", "cal"], pictures: "now", draft: null });
    expect(r.isDraft(["cal", "bmoreart"])).toBe(false);
    await r.run("assemble", { sources: ["cal", "bmoreart"] });
    expect(seen.at(-1)).toMatchObject({ sources: ["cal", "bmoreart"], draft: null });
    // Every source named reads every one, the unticked included; fewer than the ticked is a draft.
    await r.run("assemble", { sources: IDS });
    expect(seen.at(-1)).toMatchObject({ sources: null, draft: null });
    expect(r.isDraft(["cal"])).toBe(true);
    expect(store.recentBmoretgifRuns().map((run) => run.state)).not.toContain("draft");
  });

  it("carries the stars as the make started, in the block's order, to collation as starredSources", async () => {
    const seen: AssembleOptions[] = [];
    store.saveBmoretgifSources({ starred: ["cal", "beat"] }, "page");
    await runner(seen).run("assemble");
    expect(seen.at(-1)).toMatchObject({ starredSources: ["beat", "cal"] });
  });

  it("is not set aside for reading fewer sources than the last make, when it read every one it was given", async () => {
    store.finishBmoretgifRun(store.startBmoretgifRun(FRIDAY, "assemble"), { state: "ok", counts: { read: 3 } });
    const assemble = capturingAssemble({
      registry,
      files: new BmoretgifFiles(dir),
      nav: store.bmoretgifNav(),
      config: () => registry.config as never,
      secrets: { resolve: async () => "k" },
      plan: async () => Promise.reject(new Error("no model is asked here")),
      capture: async () => ({ state: "ok", reason: null, capture: null, woke: false }),
      collate: async () => ({ issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } }),
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    const result = await assemble(weekendOf(FRIDAY), { sources: ["bmoreart", "cal"], pictures: "now", draft: null });
    expect(result.counts).toMatchObject({ sources: 2, read: 2 });
    expect(result).not.toHaveProperty("degraded");
  });
});

describe("the twin's save", () => {
  function requests(jobBlocked?: () => string | null) {
    const answers: { at: string | null; status: string; message: string | null }[] = [];
    const applied: string[] = [];
    const handler = new SourcesRequests({
      store: { watch: () => () => undefined, answer: async (at, answer) => void answers.push({ at, ...answer }) },
      registry,
      sources: () => IDS,
      applied: () => void applied.push("mirror"),
      ...(jobBlocked ? { jobBlocked } : {}),
    });
    return { handler, answers, applied };
  }
  const ask = (over: Partial<SourcesRequest>): SourcesRequest => ({ order: ["cal", "beat", "bmoreart"], enabled: ["beat", "cal"], starred: ["beat"], at: "2026-10-29T21:00:00.000Z", by: "uid-1", status: null, ...over });

  it("is left alone, unanswered, by a node that does not hold `job-bmoretgif` (card J1a)", async () => {
    const { handler, answers, applied } = requests(() => "job-bmoretgif: held by mini");
    await handler.handle(ask({}));
    expect(answers).toEqual([]);
    expect(applied).toEqual([]);
    expect(store.bmoretgifSourcesSaved()).toBeNull();
  });

  it("offers a save left while the job was not this node's again once it is (card V5)", async () => {
    let held: string | null = "job-bmoretgif: not held by this node";
    const { handler, answers } = requests(() => held);
    await handler.handle(ask({}));
    handler.reoffer();
    expect(answers).toEqual([]);
    held = null;
    handler.reoffer();
    await vi.waitFor(() => expect(answers.map((a) => a.status)).toEqual(["applied"]));
    handler.stop();
  });

  it("applies the order and the ticks as the route would, stamped by its time and asker, and answers on its own save", async () => {
    const { handler, answers, applied } = requests();
    await handler.handle(ask({}));
    expect(store.bmoretgifSourceOrder()).toEqual(["cal", "beat", "bmoreart"]);
    expect(enabledSources(SOURCES, store)).toEqual(["beat", "cal"]);
    expect(starredSources(SOURCES, store)).toEqual(["beat"]);
    expect(store.bmoretgifSourcesSaved()).toEqual({ at: "2026-10-29T21:00:00.000Z", by: "twin:uid-1" });
    expect(answers).toEqual([{ at: "2026-10-29T21:00:00.000Z", status: "applied", message: null }]);
    expect(applied).toEqual(["mirror"]);
  });

  it("refuses one older than the last save, one it cannot check, and one with no time or asker; passes over one answered", async () => {
    const { handler, answers, applied } = requests();
    store.saveBmoretgifSources({ order: ["beat"] }, "page", new Date("2026-10-29T21:30:00.000Z"));
    await handler.handle(ask({}));
    await handler.handle(ask({ at: "2026-10-29T22:00:00.000Z", enabled: ["nowhere"] }));
    await handler.handle(ask({ at: null }));
    await handler.handle(ask({ at: "2026-10-29T22:00:00.000Z", by: null }));
    await handler.handle(ask({ at: "2026-10-29T22:00:00.000Z", status: "applied" }));
    await handler.handle(ask({ at: "2026-10-29T22:00:00.000Z", starred: undefined }));
    expect(answers.map((a) => [a.status, a.message])).toEqual([
      ["refused", "superseded: saved at 2026-10-29T21:30:00.000Z by page, not before this one"],
      ["refused", expect.stringMatching(/"enabled" must list sources/)],
      ["refused", "it carries no time it was made"],
      ["refused", "it carries no asker"],
      ["refused", "a save from the twin carries order, enabled and starred"],
    ]);
    expect(store.bmoretgifSourceOrder()).toEqual(["beat"]);
    expect(applied).toEqual([]);
  });
});

describe("the mirror's meta", () => {
  it("carries each source whole, the order in force and the ticked ids", async () => {
    mkdirSync(join(dir, FRIDAY), { recursive: true });
    writeFileSync(join(dir, FRIDAY, "issue.json"), JSON.stringify({ weekend: { fri: FRIDAY }, assembledAt: `${FRIDAY}T08:00:00.000Z`, sources: [], happenings: [] }));
    store.saveBmoretgifSources({ order: ["beat"], enabled: new Map([["bmoreart", false], ["beat", true], ["cal", true]]), starred: ["cal"] }, "page");
    const files = new BmoretgifFiles(dir);
    const mirror = new BmoretgifMirror({
      dir,
      store,
      writer: async () => ({ off: "test" }),
      record: () => undefined,
      stateFile: join(dir, "mirror-published.json"),
      sources: () => {
        const listed = listedSources(SOURCES, store, files);
        return { sources: listed, order: listed.map((s) => s.id), enabled: listed.filter((s) => s.enabled).map((s) => s.id), starred: starredSources(SOURCES, store) };
      },
    });
    const meta = (await mirror.documents()).docs.find((doc) => doc.path === "bmoretgif/meta")!.data as Record<string, unknown>;
    expect(meta.order).toEqual(["beat", "bmoreart", "cal"]);
    expect(meta.enabled).toEqual(["beat", "cal"]);
    expect(meta.starred).toEqual(["cal"]);
    expect((meta.sources as { id: string }[])[0]).toEqual({
      id: "beat",
      label: "Baltimore Beat",
      kind: "article-list",
      url: "https://baltimorebeat.com/category/arts/",
      home: null,
      curation: null,
      submit: null,
      enabled: true,
      starred: false,
      lastRead: null,
      lastReadHops: [],
      lastReadAt: null,
      lastReadRun: null,
    });
  });
});
