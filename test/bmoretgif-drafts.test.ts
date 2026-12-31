/**
 * A run over some of a weekend's sources is a draft, M40 (plans 289b728 and
 * d4ec37c, 25 October 2026): the owner starts a run for any weekend, past
 * ones redone, with some sources, pictures now or later (every make re-reads); a run
 * over some sources is kept beside the issue as a draft, never the issue,
 * never mirrored. Pinned here: the options checked once for the page and the
 * twin; the runner's draft; the assembly's chosen sources and draft files;
 * the routes.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { forgetIdentities } from "../src/api/identity.ts";
import { BmoretgifRunner, runOptionsFrom, weekendOf, type AssembleOptions } from "../src/bmoretgif/runner.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import { captureHash, capturingAssemble, draftDir, draftFiles } from "../src/bmoretgif/assemble.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** The anon Chrome's poster, as the finish route asks for it: the real one unless a test makes its own. */
const posters = vi.hoisted(() => ({ profiles: [] as string[], make: null as null | ((words: { title: string; acts: string[] }) => Promise<{ base64: string; width: number; height: number } | null>) }));
vi.mock("../src/bmoretgif/poster.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/bmoretgif/poster.ts")>();
  return {
    ...real,
    chromePoster: (registry: Parameters<typeof real.chromePoster>[0], profile: string) => {
      posters.profiles.push(profile);
      return posters.make ?? real.chromePoster(registry, profile);
    },
  };
});

const TZ = "America/New_York";
const NOW = () => new Date("2026-10-21T12:00:00-04:00");
const FRIDAY = "2026-10-23";
const SOURCES = [
  { id: "bmoreart", label: "BmoreArt", profile: "anon", url: "https://bmoreart.com/events", kind: "page" },
  { id: "banner", label: "The Banner", profile: "nytimes", url: "https://www.thebanner.com/culture/things-to-do", kind: "article-list" },
  { id: "feed", label: "A feed", profile: "anon", url: "https://feed.example/rss", kind: "page" },
];
const IDS = SOURCES.map((s) => s.id);

let dir: string;
let store: Store;
let registry: Registry;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-drafts-"));
  store = new Store(":memory:");
  const config = parseConfig(configYaml((doc: any) => (doc.bmoretgif = { timezone: TZ, sources: SOURCES })));
  registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const schedule = () => ({ enabled: true, hour: 4, timezone: TZ });

describe("the run asked for", () => {
  const coming = weekendOf(FRIDAY);
  const check = (asked: Record<string, unknown>) => runOptionsFrom(asked, { coming, sources: IDS });

  it("is today's run when nothing is asked, and takes a weekend back or ahead, some sources, pictures later; a `fresh` is ignored", () => {
    expect(check({})).toEqual({ options: { friday: FRIDAY, sources: null, pictures: "now" } });
    expect(check({ friday: "2026-09-04", sources: ["feed", "bmoreart"], fresh: true, pictures: "later" })).toEqual({
      options: { friday: "2026-09-04", sources: ["feed", "bmoreart"], pictures: "later" },
    });
    expect(check({ friday: "2026-11-20", sources: null })).toMatchObject({ options: { friday: "2026-11-20", sources: null } });
    expect(weekendOf("2026-10-30")).toEqual({ fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" });
  });

  it("refuses, in words, what it cannot run", () => {
    for (const [asked, why] of [
      [{ friday: "Friday" }, /must be a date/],
      [{ friday: "2026-10-24" }, /not a Friday/],
      [{ friday: "2026-08-21" }, /more than 8 weeks back/],
      [{ friday: "2026-11-27" }, /4 ahead/],
      [{ sources: [] }, /1 to 40/],
      [{ sources: "bmoreart" }, /1 to 40/],
      [{ sources: ["bmoreart", "nowhere"] }, /not sources of the block: nowhere/],
      [{ sources: ["feed", "feed"] }, /twice/],
      [{ pictures: "never" }, /"now" or "later"/],
    ] as const) {
      expect(check(asked as Record<string, unknown>), JSON.stringify(asked)).toMatchObject({ error: expect.stringMatching(why) });
    }
  });
});

describe("the runner's draft", () => {
  function runner(seen: AssembleOptions[], after: string[] = []) {
    return new BmoretgifRunner({
      registry,
      schedule,
      now: NOW,
      sources: () => IDS,
      assemble: async (_weekend, options) => (seen.push(options!), { counts: { read: options?.sources?.length ?? 3 } }),
      afterRun: (friday) => after.push(friday),
    });
  }

  it("keeps a run over some sources as a draft: its own state and row, an event, no mirror pass", async () => {
    const seen: AssembleOptions[] = [];
    const after: string[] = [];
    const r = runner(seen, after);
    const started = await r.run("assemble", { sources: ["feed", "bmoreart"], pictures: "later" });
    expect(started).toEqual({ started: true, friday: FRIDAY, runId: 1 });
    expect(seen).toEqual([{ sources: ["feed", "bmoreart"], pictures: "later", draft: 1, progress: expect.any(Function), runId: expect.any(Number) }]);
    expect(store.latestBmoretgifRun(FRIDAY)).toMatchObject({ id: 1, state: "draft", counts: { read: 2 } });
    expect(store.latestOkBmoretgifRun(FRIDAY)).toBeNull();
    expect(store.bmoretgifDraftsOn(FRIDAY)).toEqual([{ run_id: 1, friday: FRIDAY, sources: ["feed", "bmoreart"], fresh: true, pictures: "later", made_at: expect.any(String), promoted_at: null }]);
    expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.drafted")!.msg).toMatch(/^2026-10-23 \(assemble\): draft 1 of feed, bmoreart; 2 read, \d+ s$/);
    expect(after).toEqual([]);
    // A draft is no attempt at the issue: the catch-up still runs the weekend.
    expect(store.bmoretgifAttempted(FRIDAY)).toBe(false);
  });

  it("runs every source named as a full run, and a past weekend asked for", async () => {
    const seen: AssembleOptions[] = [];
    const after: string[] = [];
    const r = runner(seen, after);
    await r.run("assemble", { sources: ["feed", "banner", "bmoreart"] });
    await r.run("assemble", { friday: "2026-10-09" });
    expect(seen).toEqual([
      { sources: null, pictures: "now", draft: null, progress: expect.any(Function), runId: expect.any(Number) },
      { sources: null, pictures: "now", draft: null, progress: expect.any(Function), runId: expect.any(Number) },
    ]);
    expect(store.latestOkBmoretgifRun(FRIDAY)).toMatchObject({ state: "ok" });
    expect(store.latestOkBmoretgifRun("2026-10-09")).toMatchObject({ friday: "2026-10-09", state: "ok" });
    expect(after).toEqual([FRIDAY, "2026-10-09"]);
    expect(store.bmoretgifDraftsOn(FRIDAY)).toEqual([]);
  });

  it("names the running run's row in its status", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => (await gate, { counts: {} }) });
    const running = r.run("assemble", { sources: ["feed"] });
    expect(r.status).toMatchObject({ running: true, friday: FRIDAY, runId: 1 });
    release();
    await running;
    expect(r.status).toMatchObject({ running: false, runId: null });
  });
});

describe("the assembly over the chosen sources", () => {
  function assemble(files: BmoretgifFiles, read: string[], seen: Record<string, unknown>[]) {
    return capturingAssemble({
      registry,
      files,
      nav: store.bmoretgifNav(),
      config: () => ({ ...registry.config, front_page: { api_key: "env:GEMINI_API_KEY" } }) as never,
      secrets: { resolve: async () => "k" },
      plan: async () => Promise.reject(new Error("no model is asked here")),
      capture: async (deps, source) => {
        read.push(`${source.id}${(deps as { fresh?: boolean }).fresh ? " fresh" : ""}`);
        return { state: "walled", reason: "fixture", capture: null, woke: false };
      },
      collate: async (deps, weekend) => {
        seen.push({ draft: (deps as { draft?: unknown }).draft, degraded: (deps as { degraded?: unknown }).degraded, pictures: (deps as { pictures?: unknown }).pictures, fresh: deps.fresh ?? false });
        deps.files.writeIssue(weekend.fri, { weekend, happenings: [{ id: "from-run" }] } as never);
        deps.files.writeCollated(weekend.fri, { weekend, happenings: [] } as never);
        writeFileSync(deps.files.imagePath(weekend.fri, "a-card", "images.degraded"), "picture");
        return { issue: {} as never, counts: { listings: 0, happenings: 1, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
  }

  it("reads only the draft's sources, every one fresh, and writes its outputs under its own folder, leaving the issue", async () => {
    const files = new BmoretgifFiles(dir);
    files.writeIssue(FRIDAY, { happenings: [{ id: "the-issue" }] } as never);
    store.finishBmoretgifRun(store.startBmoretgifRun(FRIDAY, "assemble"), { state: "ok", counts: { read: 3 } });
    const read: string[] = [];
    const seen: Record<string, unknown>[] = [];
    const result = await assemble(files, read, seen)(weekendOf(FRIDAY), { sources: ["feed", "bmoreart"], pictures: "later", draft: 7 });
    // In the block's order, each read again (plan 40e2dc3).
    expect(read).toEqual(["bmoreart fresh", "feed fresh"]);
    expect(result.counts).toMatchObject({ sources: 2, walled: 2 });
    // Fewer read than the last ok run, but a draft is compared with nothing.
    expect(result).not.toHaveProperty("degraded");
    // Collation is never fresh: model outputs are reused while their material is unchanged.
    expect(seen).toEqual([{ draft: 7, degraded: false, pictures: "later", fresh: false }]);
    const own = draftDir(dir, FRIDAY, 7);
    expect(JSON.parse(readFileSync(join(own, "issue.json"), "utf8")).happenings[0].id).toBe("from-run");
    expect(existsSync(join(own, "issue.collated.json"))).toBe(true);
    expect(readFileSync(join(own, "images", "a-card.jpg"), "utf8")).toBe("picture");
    expect(JSON.parse(readFileSync(join(dir, FRIDAY, "issue.json"), "utf8")).happenings[0].id).toBe("the-issue");
    expect(existsSync(join(dir, FRIDAY, "images.degraded"))).toBe(false);
  });

  it("is today's assembly without options: every source, the issue written", async () => {
    const files = new BmoretgifFiles(dir);
    const read: string[] = [];
    const seen: Record<string, unknown>[] = [];
    await assemble(files, read, seen)(weekendOf(FRIDAY));
    expect(read).toEqual(["bmoreart fresh", "banner fresh", "feed fresh"]);
    expect(seen).toEqual([{ draft: null, degraded: false, pictures: "now", fresh: false }]);
    expect(JSON.parse(readFileSync(join(dir, FRIDAY, "issue.json"), "utf8")).happenings[0].id).toBe("from-run");
  });

  it("reuses a reused capture's listings when they were made from it, and extracts again otherwise", async () => {
    const files = new BmoretgifFiles(dir);
    let extracted = 0;
    let reused = false;
    let text = "the page as it was";
    let capturedAt = "2026-10-21T15:00:00.000Z";
    const run = capturingAssemble({
      registry,
      files,
      nav: store.bmoretgifNav(),
      config: () => ({ ...registry.config, front_page: { api_key: "env:GEMINI_API_KEY" } }) as never,
      secrets: { resolve: async () => "k" },
      plan: async () => Promise.reject(new Error("no model is asked here")),
      capture: async (_deps, source) =>
        source.id === "feed"
          ? { state: "ok", reason: null, capture: { kind: "page", source: "feed", url: "https://feed.example/rss", finalUrl: "https://feed.example/rss", capturedAt, text, links: [], images: [], signature: { at: capturedAt } } as never, woke: false, ...(reused ? { reused: true as const } : {}) }
          : { state: "walled", reason: "fixture", capture: null, woke: false },
      extract: (async (captured: { source: string; capturedAt: string }) => {
        extracted++;
        const json = { listings: ["a", "b"].map((title) => ({ title, startDate: FRIDAY, links: [], images: [], sourceText: title })) };
        return { source: captured.source, kind: "page", listings: [{ title: "a" }, { title: "b" }], answer: { json, capturedAt: captured.capturedAt } };
      }) as never,
      collate: async () => ({ issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } }),
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    const first = await run(weekendOf(FRIDAY));
    expect([extracted, first.counts.reused, first.counts.listingsReused, first.counts.listed]).toEqual([1, 0, 0, 2]);
    expect((files.readListings(FRIDAY, "feed") as { captureHash?: string }).captureHash).toMatch(/^[0-9a-f]{32}$/);
    // The same capture, reused: its listings with it, no extraction.
    reused = true;
    const second = await run(weekendOf(FRIDAY));
    expect([extracted, second.counts.reused, second.counts.listingsReused, second.counts.extracted, second.counts.listed]).toEqual([1, 1, 1, 0, 2]);
    // A reused capture the listings were not made from: extracted again.
    text = "a newer page";
    const third = await run(weekendOf(FRIDAY));
    expect([extracted, third.counts.reused, third.counts.listingsReused]).toEqual([2, 1, 0]);
    // Every make re-reads (plan 40e2dc3): a page read again that says the same keeps its listings, whatever its read's time.
    reused = false;
    capturedAt = "2026-10-21T18:00:00.000Z";
    const fourth = await run(weekendOf(FRIDAY));
    expect([extracted, fourth.counts.reused, fourth.counts.listingsReused]).toEqual([2, 0, 1]);
  });

  it("judges a kept file again by today's rules: run 44's Showplace titles lose their full stop without a model call", async () => {
    const files = new BmoretgifFiles(dir);
    const capture = { kind: "page", source: "feed", url: "https://feed.example/rss", finalUrl: "https://feed.example/rss", capturedAt: "2026-10-30T04:08:09.301Z", text: "Horror Sip and Paint. Join us Friday at 7pm.\nBike Party.", links: [], images: [], signature: { at: "x" } };
    const answer = { json: { listings: [{ title: "Horror Sip and Paint.", startDate: FRIDAY, startTime: "19:00", links: [], images: [], sourceText: "Horror Sip and Paint. Join us Friday at 7pm." }] }, capturedAt: "2026-10-23T04:08:09.301Z" };
    // As run 44 kept it: judged before the title rule, its full stop kept and no titleStops found.
    const old = { source: "feed", kind: "page", extractedAt: "2026-10-23T04:08:09.304Z", model: "m", usage: null, listings: [{ title: "Horror Sip and Paint.", start: `${FRIDAY}T19:00` }], dropped: { outsideWeekend: 0, badDate: 0, unknownNumbers: 0, sourceTextReplaced: 0 }, found: { titleLinks: 0, picturesUnder: 0, picturesReassigned: 0, readDayRuns: 0 } };
    files.writeListings(FRIDAY, { ...old, answer, captureHash: captureHash(capture as never) } as never);
    let extracted = 0;
    const seen: string[][] = [];
    const run = capturingAssemble({
      registry,
      files,
      nav: store.bmoretgifNav(),
      config: () => ({ ...registry.config, front_page: { api_key: "env:GEMINI_API_KEY" } }) as never,
      secrets: { resolve: async () => "k" },
      plan: async () => Promise.reject(new Error("no model is asked here")),
      capture: async (_deps, source) => (source.id === "feed" ? { state: "ok", reason: null, capture: { ...capture, capturedAt: "2026-10-30T15:00:00.000Z" } as never, woke: false } : { state: "walled", reason: "fixture", capture: null, woke: false }),
      extract: (async (captured: { source: string; capturedAt: string }) => {
        extracted++;
        const json = { listings: [{ title: "Bike Party.", startDate: FRIDAY, links: [], images: [], sourceText: "Bike Party." }] };
        return { source: captured.source, kind: "page", listings: [{ title: "Bike Party" }], answer: { json, capturedAt: captured.capturedAt } };
      }) as never,
      collate: async (_deps, _weekend, inputs) => (seen.push(inputs.flatMap((input) => (input.listings?.listings ?? []).map((l) => l.title))), { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } }),
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    const first = await run(weekendOf(FRIDAY));
    expect([extracted, first.counts.listingsReused, first.counts.extracted]).toEqual([0, 1, 0]);
    expect(seen[0]).toEqual(["Horror Sip and Paint"]);
    const back = files.readListings(FRIDAY, "feed")!;
    // Written back judged: the clean title, the stop counted, the answer and the extraction's own time kept.
    expect(back.listings.map((l) => [l.title, l.start])).toEqual([["Horror Sip and Paint", `${FRIDAY}T19:00`]]);
    expect(back.found?.titleStops).toBe(1);
    expect([back.extractedAt, back.answer, (back as { captureHash?: string }).captureHash]).toEqual([old.extractedAt, answer, captureHash(capture as never)]);
    // A kept file with no answer to judge again, as every file before run 45: extracted again, once.
    const { answer: _gone, ...unanswered } = back;
    files.writeListings(FRIDAY, unanswered);
    const second = await run(weekendOf(FRIDAY));
    expect([extracted, second.counts.listingsReused, second.counts.extracted]).toEqual([1, 0, 1]);
    expect(seen[1]).toEqual(["Bike Party"]);
    const third = await run(weekendOf(FRIDAY));
    expect([extracted, third.counts.listingsReused, third.counts.extracted]).toEqual([1, 1, 0]);
    expect(seen[2]).toEqual(["Bike Party"]);
  });

  it("keeps a draft's files to its own Friday and folder, and shares the weekend's captures", () => {
    const files = new BmoretgifFiles(dir);
    const draft = draftFiles(files, FRIDAY, 3);
    expect(() => draft.writeIssue("2026-10-30", {} as never)).toThrow(/draft 3 is of 2026-10-23/);
    expect(() => draft.writeMaterial(FRIDAY, "Not A Key", {} as never)).toThrow(/not a card key/);
    draft.writeMaterial(FRIDAY, "2026-10-24-a", { title: "a" } as never);
    expect(draft.readMaterial(FRIDAY, "2026-10-24-a")).toEqual({ title: "a" });
    expect(files.readMaterial(FRIDAY, "2026-10-24-a")).toBeNull();
    expect(draft.imagePath(FRIDAY, "x", "candidates")).toBe(join(draftDir(dir, FRIDAY, 3), "candidates", "x.jpg"));
    // Captures are the weekend's, shared with the issue.
    expect(draft.root).toBe(files.root);
    expect(draft.weekends).toBeTypeOf("function");
  });
});

describe("the routes", () => {
  const TOKEN = "test-token-exampleddddddddddddddddd";
  const bearer = { authorization: `Bearer ${TOKEN}` };
  const reader = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "reader@example.com" };
  async function app(runner: BmoretgifRunner, extra: Record<string, unknown> = {}) {
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml((doc: any) => (doc.readers = ["reader@example.com"])));
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const built = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, bmoretgif: { registry, runner, schedule, dir, ...extra } });
    await built.ready();
    return built;
  }

  it("starts the run asked for: 202 with its row and whether it is a draft; 400 for what it cannot run, 415 for a form", async () => {
    const seen: AssembleOptions[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async (_w, options) => (seen.push(options!), await gate, { counts: {} }) });
    const a = await app(r);
    try {
      const post = (payload?: object) => a.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: bearer, ...(payload ? { payload } : {}) });
      expect((await post({ friday: "2026-10-24" })).json()).toMatchObject({ error: "bad_request", message: "2026-10-24 is not a Friday" });
      expect((await post({ sources: ["nowhere"] })).statusCode).toBe(400);
      const form = await a.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: { ...bearer, "content-type": "application/x-www-form-urlencoded" }, payload: "friday=2026-10-23" });
      expect(form.statusCode).toBe(415);
      const started = await post({ friday: "2026-10-16", sources: ["banner"], pictures: "later" });
      expect(started.statusCode).toBe(202);
      expect(started.json()).toEqual({ started: true, weekend: { fri: "2026-10-16", sat: "2026-10-17", sun: "2026-10-18" }, runId: 1, draft: true });
      expect(seen).toEqual([{ sources: ["banner"], pictures: "later", draft: 1, progress: expect.any(Function), runId: expect.any(Number) }]);
      expect((await post()).json()).toMatchObject({ error: "running" });
      release();
      await vi.waitFor(() => expect(r.status.running).toBe(false));
      // No body at all is today's run, as before.
      const today = await a.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: bearer });
      expect(today.json()).toMatchObject({ started: true, weekend: { fri: FRIDAY }, runId: 2, draft: false });
    } finally {
      release();
      await vi.waitFor(() => expect(r.status.running).toBe(false));
      await a.close();
    }
  });

  it("answers a weekend asked for: its latest run, its issue and the run that made it; 400 for a bad date; a reader's stripped", async () => {
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
    for (const friday of ["2026-10-16", FRIDAY]) {
      mkdirSync(join(dir, friday, "images"), { recursive: true });
      writeFileSync(join(dir, friday, "issue.json"), JSON.stringify({ friday, happenings: [{ id: `${friday}-a`, image: { path: join(dir, friday, "images", "a.jpg"), width: 10, height: 10 } }] }));
    }
    const past = store.startBmoretgifRun("2026-10-16", "assemble");
    store.finishBmoretgifRun(past, { state: "ok", counts: { read: 9 } });
    const set = store.startBmoretgifRun("2026-10-16", "assemble");
    store.finishBmoretgifRun(set, { state: "degraded", counts: { read: 2 } });
    store.finishBmoretgifRun(store.startBmoretgifRun(FRIDAY, "assemble"), { state: "ok", counts: { read: 13 } });
    const a = await app(r);
    try {
      const get = (url: string, headers: Record<string, string> = bearer) => a.inject({ method: "GET", url, headers });
      const asked = (await get("/api/bmoretgif?friday=2026-10-16")).json();
      expect(asked.latest).toMatchObject({ id: set, friday: "2026-10-16", state: "degraded" });
      expect(asked.issueRun).toMatchObject({ id: past, friday: "2026-10-16", read: 9 });
      expect(asked.issue.friday).toBe("2026-10-16");
      expect(asked.issue.happenings[0].image.path).toContain(dir);
      // No Friday: as before, the coming weekend's.
      expect((await get("/api/bmoretgif")).json()).toMatchObject({ latest: { friday: FRIDAY }, issue: { friday: FRIDAY } });
      // A weekend with nothing yet: no run, no issue.
      expect((await get("/api/bmoretgif?friday=2026-10-30")).json()).toMatchObject({ latest: null, issue: null, issueRun: null });
      for (const bad of ["Friday", "2026-13-40", "2026-1-1"]) expect((await get(`/api/bmoretgif?friday=${bad}`)).statusCode, bad).toBe(400);
      forgetIdentities();
      const reader_ = await get("/api/bmoretgif?friday=2026-10-16", reader);
      expect(reader_.statusCode).toBe(200);
      expect(reader_.json().issue.happenings[0].image).toEqual({ width: 10, height: 10 });
    } finally {
      await a.close();
    }
  });

  it("lists the block's sources for the run panel, each with its read address, home and kind, in the config's order until one is saved", async () => {
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
    const withHome = [{ ...SOURCES[0]!, home: "https://bmoreart.com/", curation: "Staff-moderated calendar." }, ...SOURCES.slice(1)];
    const a = await app(r, { sources: () => withHome });
    try {
      const response = await a.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer });
      // The config's values, unaltered (plan 70d0de9); no profile. Each ticked, never read: no files wired.
      const unread = { submit: null, enabled: true, starred: false, lastRead: null, lastReadHops: [], lastReadAt: null, lastReadRun: null };
      expect(response.json().sources).toEqual([
        { id: "bmoreart", label: "BmoreArt", url: "https://bmoreart.com/events", home: "https://bmoreart.com/", kind: "page", curation: "Staff-moderated calendar.", ...unread },
        { id: "banner", label: "The Banner", url: "https://www.thebanner.com/culture/things-to-do", home: null, kind: "article-list", curation: null, ...unread },
        { id: "feed", label: "A feed", url: "https://feed.example/rss", home: null, kind: "page", curation: null, ...unread },
      ]);
    } finally {
      await a.close();
    }
  });

  it("saves the curator order whole, lists the sources in it, and refuses what the block lacks or names twice, behind the token", async () => {
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
    const a = await app(r, { sources: () => SOURCES });
    try {
      const put = (payload: object, headers: Record<string, string> = bearer) => a.inject({ method: "PUT", url: "/api/bmoretgif/sources/order", headers, payload });
      // A source left out follows in the config's order.
      const saved = await put({ order: ["feed", "banner"] });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toEqual({ order: ["feed", "banner", "bmoreart"], enabled: ["bmoreart", "banner", "feed"], starred: [] });
      expect(store.bmoretgifSourceOrder()).toEqual(["feed", "banner"]);
      const listed = (await a.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer })).json().sources as { id: string }[];
      expect(listed.map((s) => s.id)).toEqual(["feed", "banner", "bmoreart"]);
      for (const order of [["nowhere"], ["feed", "feed"], "feed", [1]]) {
        const refused = await put({ order });
        expect(refused.statusCode, JSON.stringify(order)).toBe(400);
        expect(refused.json()).toMatchObject({ error: "bad_request", message: '"order" must list sources, each once, from bmoreart, banner, feed' });
      }
      expect((await put({ order: ["bmoreart"] }, {})).statusCode).toBe(401);
      expect(store.bmoretgifSourceOrder()).toEqual(["feed", "banner"]);
      // An order naming a source the block has since dropped keeps it out of the list.
      store.setBmoretgifSourceOrder(["gone", "banner"]);
      expect(((await a.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer })).json().sources as { id: string }[]).map((s) => s.id)).toEqual(["banner", "bmoreart", "feed"]);
    } finally {
      await a.close();
    }
  });

  it("carries the curator order a make started with into the assembly, whatever is saved while it runs", async () => {
    const seen: AssembleOptions[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let order = ["banner", "feed", "bmoreart"];
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, curatorRank: () => order, assemble: async (_w, options) => (seen.push(options!), await gate, { counts: {} }) });
    const running = r.run("assemble");
    await new Promise((resolve) => setImmediate(resolve));
    order = ["feed", "banner", "bmoreart"];
    expect(seen[0]!.curatorRank).toEqual(["banner", "feed", "bmoreart"]);
    release();
    await running;
    await r.run("assemble", { sources: ["feed"] });
    expect(seen[1]!.curatorRank).toEqual(["feed", "banner", "bmoreart"]);
    // Without the dep, a make carries none.
    const plain: AssembleOptions[] = [];
    await new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async (_w, options) => (plain.push(options!), { counts: {} }) }).run("assemble", { sources: ["feed"] });
    expect(plain[0]).not.toHaveProperty("curatorRank");
  });

  it("lists a weekend's drafts, reads one, and serves its pictures from its own folder only, to the owner only", async () => {
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: { read: 1 } }) });
    await r.run("assemble", { sources: ["feed"], startedBy: "operator:page" });
    const own = draftDir(dir, FRIDAY, 1);
    mkdirSync(join(own, "images"), { recursive: true });
    writeFileSync(join(own, "images", "2026-10-24-a.jpg"), "draft picture");
    writeFileSync(join(dir, "outside.jpg"), "outside");
    symlinkSync(join(dir, "outside.jpg"), join(own, "images", "escape.jpg"));
    writeFileSync(
      join(own, "issue.json"),
      JSON.stringify({ happenings: [{ id: "2026-10-24-a", image: { path: join(own, "images", "2026-10-24-a.jpg") } }, { id: "2026-10-24-b", image: { path: join(own, "images", "escape.jpg") } }, { id: "2026-10-24-c", image: { path: join(dir, "outside.jpg") } }] }),
    );
    const a = await app(r);
    try {
      const get = (url: string, headers: Record<string, string> = bearer) => a.inject({ method: "GET", url, headers });
      const listed = await get(`/api/bmoretgif/${FRIDAY}/drafts`);
      expect(listed.json()).toEqual({ friday: FRIDAY, drafts: [{ runId: 1, sources: ["feed"], fresh: true, pictures: "now", madeAt: expect.any(String), promotedAt: null, counts: { read: 1 }, startedBy: "operator:page", hasIssue: true }] });
      // The draft's own run's whole counts (plan 70d0de9).
      expect((await get(`/api/bmoretgif/${FRIDAY}/drafts/1`)).json()).toMatchObject({ draft: { runId: 1, sources: ["feed"], startedBy: "operator:page", counts: { read: 1 } }, issue: { happenings: [{ id: "2026-10-24-a" }, {}, {}] } });
      expect((await get(`/api/bmoretgif/${FRIDAY}/drafts/2`)).statusCode).toBe(404);
      expect((await get("/api/bmoretgif/2026-10-30/drafts/1")).statusCode).toBe(404);
      const picture = await get(`/api/bmoretgif/images/${FRIDAY}/drafts/1/2026-10-24-a.jpg`);
      expect([picture.statusCode, picture.headers["content-type"], picture.body]).toEqual([200, "image/jpeg", "draft picture"]);
      for (const file of ["2026-10-24-b.jpg", "2026-10-24-c.jpg", "2026-10-24-z.jpg", "..%2Fissue.json"]) {
        expect((await get(`/api/bmoretgif/images/${FRIDAY}/drafts/1/${file}`)).statusCode, file).toBe(404);
      }
      forgetIdentities();
      expect((await get(`/api/bmoretgif/${FRIDAY}/drafts`, reader)).statusCode).toBe(401);
      expect((await get(`/api/bmoretgif/images/${FRIDAY}/drafts/1/2026-10-24-a.jpg`, reader)).statusCode).toBe(401);
    } finally {
      await a.close();
    }
  });

  it("makes a draft the issue: its set in the registry, its cards given their rows, copied up with its material, the edits replayed, the mirror told", async () => {
    // The issue as the last full run left it, with a happening the draft does not have.
    const row = (host: string) => ({ sponsor_host: host, title: host, first_seen: FRIDAY, last_seen: FRIDAY, kind: "one-weekend" as const, primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "model", notes: null });
    const listing = (source: string) => ({ friday: FRIDAY, source, url: `https://${source}.example/e`, excerpt: null, start: `${FRIDAY}T20:00`, end: null, evidence: "x" });
    const [old] = store.replaceBmoretgifListingsOn(FRIDAY, [{ row: row("old.example"), listings: [listing("banner")] }]).ids;
    store.finishBmoretgifRun(store.startBmoretgifRun(FRIDAY, "assemble"), { state: "ok", counts: { read: 3 } });
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: { read: 1 } }) });
    await r.run("assemble", { sources: ["feed"] });
    const draftId = store.bmoretgifDraftsOn(FRIDAY)[0]!.run_id;
    // What the draft's collation kept, through its files.
    const files = new BmoretgifFiles(dir);
    const own = draftFiles(files, FRIDAY, draftId);
    const card = (id: string) => ({ id, registryId: null, title: id, start: "2026-10-24T19:00", dayLabel: "Sat 7p", image: { path: own.imagePath(FRIDAY, id), width: 10, height: 10, from: "primary", source: "primary" }, blurb: "x", sources: ["feed"], secondary: [], section: "one-weekend", row1: [] });
    const draftIssue = { weekend: weekendOf(FRIDAY), assembledAt: "now", sources: [], happenings: [card("2026-10-24-a"), card("2026-10-24-b")], excluded: [] };
    for (const h of draftIssue.happenings) writeFileSync(h.image.path, `picture ${h.id}`);
    mkdirSync(join(draftDir(dir, FRIDAY, draftId), "candidates"), { recursive: true });
    writeFileSync(join(draftDir(dir, FRIDAY, draftId), "candidates", "2026-10-24-a-0123456789ab.jpg"), "a candidate");
    own.writeCollated(FRIDAY, draftIssue as never);
    own.writeIssue(FRIDAY, draftIssue as never);
    own.writeMaterial(FRIDAY, "2026-10-24-a", { title: "a", texts: [], where: "", links: [], candidates: [] } as never);
    own.writeRegistryInput(FRIDAY, {
      set: [
        { row: row("a.example"), listings: [listing("feed")] },
        { row: row("b.example"), listings: [listing("feed")] },
      ],
      cards: [
        { key: "2026-10-24-a", at: 0 },
        { key: "2026-10-24-b", at: 1 },
      ],
    });
    // An edit the owner made on the issue: replayed on the promoted one, by its key.
    store.addBmoretgifEdit({ happening_id: null, friday: FRIDAY, card_key: "2026-10-24-b", kind: "exclude", before: {}, after: { excluded: true } });
    const mirrored: string[] = [];
    const a = await app(r, { files, mirror: (why: string) => mirrored.push(why) });
    try {
      const promote = (id: number) => a.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/drafts/${id}/promote`, headers: bearer });
      const response = await promote(draftId);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ friday: FRIDAY, runId: draftId, registryHappenings: 2 });
      // The registry: the draft's set; the old happening, no longer listed, is gone.
      expect(store.bmoretgifHappening(old!)).toBeNull();
      const ids = store.bmoretgifListingsOn(FRIDAY).map((l) => l.happening_id);
      expect(ids).toHaveLength(2);
      // Copied up with its rows; the edit replayed; its material the weekend's.
      const issue = JSON.parse(readFileSync(join(dir, FRIDAY, "issue.json"), "utf8"));
      expect(issue.happenings.map((h: { id: string; registryId: number }) => [h.id, h.registryId])).toEqual([["2026-10-24-a", ids[0]]]);
      expect(issue.excluded).toEqual([expect.objectContaining({ id: "2026-10-24-b", registryId: ids[1], reason: "operator" })]);
      expect(files.readCollated(FRIDAY)!.happenings.map((h) => h.registryId)).toEqual(ids);
      expect(files.readMaterial(FRIDAY, "2026-10-24-a")).toMatchObject({ title: "a" });
      // The draft is the issue's run now, and the mirror was told at once.
      expect(store.bmoretgifDraft(draftId)!.promoted_at).toEqual(expect.any(String));
      expect(store.latestOkBmoretgifRun(FRIDAY)).toMatchObject({ id: draftId, state: "ok" });
      // What the write did, in the run's counts beside the make's own (the manager's card on run 46): the old listing and its row gone.
      expect(store.latestOkBmoretgifRun(FRIDAY)!.counts).toEqual({ read: 1, registryListings: 2, registryDeleted: 1, registryOrphans: 1 });
      expect(mirrored).toEqual(["after a promote"]);
      expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.promoted")!.msg).toBe(`${FRIDAY}: draft ${draftId} (feed) is the issue; 2 happening(s) in the registry`);
      // Its pictures and candidates are served from the draft's folder.
      expect((await a.inject({ method: "GET", url: `/api/bmoretgif/images/${FRIDAY}/2026-10-24-a.jpg`, headers: bearer })).body).toBe("picture 2026-10-24-a");
      expect((await a.inject({ method: "GET", url: `/api/bmoretgif/images/${FRIDAY}/candidates/2026-10-24-a-0123456789ab.jpg`, headers: bearer })).body).toBe("a candidate");
      // Once only; nothing unknown.
      expect((await promote(draftId)).json()).toMatchObject({ error: "promoted" });
      expect((await promote(99)).statusCode).toBe(404);
    } finally {
      await a.close();
    }
  });

  /** Plan 8f7e06c: run 27 promoted over run 26 although the model refused it; 26, a full make kept staged, is promoted back. */
  it("promotes a full make back: its staging the issue, every later ok run of its Friday set aside, the issue line its", async () => {
    const files = new BmoretgifFiles(dir);
    const row = (host: string) => ({ sponsor_host: host, title: host, first_seen: FRIDAY, last_seen: FRIDAY, kind: "one-weekend" as const, primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "model", notes: null });
    const listing = { friday: FRIDAY, source: "feed", url: "https://feed.example/e", excerpt: null, start: `${FRIDAY}T20:00`, end: null, evidence: "x" };
    const staged = (runId: number, id: string) => {
      const own = draftFiles(files, FRIDAY, runId);
      const issue = { weekend: weekendOf(FRIDAY), assembledAt: "now", sources: [], happenings: [{ id, registryId: null, title: id, start: "2026-10-24T19:00", dayLabel: "Sat 7p", image: null, blurb: "x", sources: ["feed"], secondary: [], section: "one-weekend", row1: [] }], excluded: [] };
      own.writeCollated(FRIDAY, issue as never);
      own.writeIssue(FRIDAY, issue as never);
      own.writeRegistryInput(FRIDAY, { set: [{ row: row(`${id}.example`), listings: [listing] }], cards: [{ key: id, at: 0 }] });
    };
    // Run 1, a full make; run 2, a subset one (not full); run 3, a full make, the issue.
    const good = store.startBmoretgifRun(FRIDAY, "assemble");
    store.finishBmoretgifRun(good, { state: "ok", counts: { read: 3, full: true } });
    staged(good, "2026-10-24-good");
    const subset = store.startBmoretgifRun(FRIDAY, "assemble");
    store.finishBmoretgifRun(subset, { state: "ok", counts: { read: 3 } });
    const refused = store.startBmoretgifRun(FRIDAY, "assemble");
    store.finishBmoretgifRun(refused, { state: "ok", counts: { read: 3, full: true } });
    staged(refused, "2026-10-24-refused");
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
    const mirrored: string[] = [];
    const a = await app(r, { files, mirror: (why: string) => mirrored.push(why) });
    try {
      const promote = (id: number) => a.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/drafts/${id}/promote`, headers: bearer });
      // Not a draft and not a full make: nothing to promote.
      expect((await promote(subset)).json()).toEqual({ error: "not_found", message: `there is no draft or full make ${subset} of ${FRIDAY}` });
      // The issue's own run is the issue already.
      expect((await promote(refused)).json()).toEqual({ error: "promoted", message: `run ${refused} is the issue` });
      const response = await promote(good);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ friday: FRIDAY, runId: good, registryHappenings: 1, setAside: [subset, refused] });
      expect(JSON.parse(readFileSync(join(dir, FRIDAY, "issue.json"), "utf8")).happenings.map((h: { id: string }) => h.id)).toEqual(["2026-10-24-good"]);
      // The issue line, the mirror and latestRun read the weekend's latest ok run: run 1 now; the later ones set aside.
      expect(store.latestOkBmoretgifRun(FRIDAY)).toMatchObject({ id: good, state: "ok" });
      expect(store.latestBmoretgifRun(FRIDAY)).toMatchObject({ id: refused, state: "degraded", reason: `set aside: run ${good} promoted back over it` });
      expect(store.bmoretgifRunsOn(FRIDAY).find((run) => run.id === subset)).toMatchObject({ state: "degraded" });
      expect(mirrored).toEqual(["after a promote"]);
      expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.promoted")!.msg).toBe(`${FRIDAY}: run ${good} (a full make) is the issue; 1 happening(s) in the registry; set aside: run ${subset}, run ${refused}`);
      expect((await a.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer })).json()).toMatchObject({ issueRun: { id: good } });
      expect((await promote(good)).json()).toMatchObject({ error: "promoted" });
      // A make set aside may be promoted in its turn: it is ok again, and the one it was set aside for is not.
      expect((await promote(refused)).json()).toMatchObject({ runId: refused, setAside: [] });
      expect(store.latestOkBmoretgifRun(FRIDAY)).toMatchObject({ id: refused, state: "ok", reason: null });
    } finally {
      await a.close();
    }
  });

  it("refuses a draft that kept nothing to promote, and any promote while that Friday assembles", async () => {
    let release!: () => void;
    let gate: Promise<void> = Promise.resolve();
    const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => (await gate, { counts: {} }) });
    await r.run("assemble", { sources: ["feed"] });
    const a = await app(r, { files: new BmoretgifFiles(dir) });
    try {
      const promote = () => a.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/drafts/1/promote`, headers: bearer });
      expect((await promote()).json()).toMatchObject({ error: "not_promotable", message: "draft 1 kept no collated issue to promote (made before it could be)" });
      gate = new Promise((resolve) => (release = resolve));
      const running = r.run("assemble");
      expect((await promote()).json()).toMatchObject({ error: "running" });
      release();
      await running;
      expect(store.bmoretgifDraft(1)!.promoted_at).toBeNull();
    } finally {
      await a.close();
    }
  });

  describe("finishing pictures", () => {
    const later = (id: string) => ({ weekend: weekendOf(FRIDAY), assembledAt: "now", sources: [], pictureStage: "later", happenings: [{ id, registryId: null, title: id, start: "2026-10-24T19:00", dayLabel: "Sat 7p", image: null, blurb: "A short one.", sources: ["feed"], secondary: [], section: "one-weekend", row1: [] }], excluded: [] });
    const checked: string[] = [];
    function promptDeps(calls: string[], closed: { n: number }, gate: Promise<void> = Promise.resolve()) {
      return (friday: string) => ({
        // The check pass's call (ab33d9b): finishing re-checks the cards whose pictures it changed.
        check: async (call: { user: string }) => (checked.push(call.user.slice(0, 40)), { json: null, usage: { promptTokens: 7, outputTokens: 3, thinkingTokens: 0 } }),
        deps: {
          ask: async () => null,
          image: async (call: { prompt: string }) => (calls.push(call.prompt.slice(0, 20)), await gate, { mimeType: "image/png", base64: Buffer.from("drawn").toString("base64"), usage: { promptTokens: 1, outputTokens: 1 } }),
          reencode: async () => ({ base64: Buffer.from("a jpeg").toString("base64"), width: 1000, height: 750 }),
          files: new BmoretgifFiles(dir),
          friday,
        },
        close: async () => void closed.n++,
      });
    }

    it("finishes the issue's pictures held as a run, then the edits replayed and the mirror a minute behind; refuses one not waiting", async () => {
      const files = new BmoretgifFiles(dir);
      files.writeCollated(FRIDAY, later("2026-10-24-a") as never);
      files.writeIssue(FRIDAY, later("2026-10-24-a") as never);
      // Its material, which the check of its finished picture is asked against.
      files.writeMaterial(FRIDAY, "2026-10-24-a", { title: "2026-10-24-a", texts: ["A short one."], where: "Hall", links: [], candidates: [] } as never);
      store.finishBmoretgifRun(store.startBmoretgifRun(FRIDAY, "assemble"), { state: "ok", counts: {} });
      const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
      const calls: string[] = [];
      const closed = { n: 0 };
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const edited: (string | undefined)[] = [];
      const a = await app(r, { files, promptDeps: promptDeps(calls, closed, gate), edited: (why?: string) => edited.push(why) });
      try {
        const finish = (payload?: object) => a.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/finish-pictures`, headers: bearer, ...(payload ? { payload } : {}) });
        expect((await finish({ by: "someone" })).statusCode).toBe(400);
        const started = await finish({ by: "operator:page" });
        expect([started.statusCode, started.json()]).toEqual([202, { started: true, friday: FRIDAY, draft: null }]);
        // Held as a run: an assembly is refused meanwhile. Who asked is said (plan 3d9f028).
        expect(r.status).toMatchObject({ running: true, why: "pictures", friday: FRIDAY, startedBy: "operator:page" });
        expect((await a.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: bearer })).json()).toMatchObject({ error: "running" });
        expect((await finish()).json()).toMatchObject({ error: "running" });
        release();
        await vi.waitFor(() => expect(r.status.running).toBe(false));
        expect(calls).toHaveLength(1);
        expect(closed.n).toBe(1);
        // The drawn card's picture changed: the check pass asked on its own call, not through `ask`.
        expect(checked.length).toBeGreaterThan(0);
        expect(files.readCollated(FRIDAY)!.pictureStage).toBe("done");
        const issue = JSON.parse(readFileSync(join(dir, FRIDAY, "issue.json"), "utf8"));
        expect(issue.happenings[0].image).toMatchObject({ from: "generated", width: 1000 });
        expect(edited).toEqual(["pictures"]);
        expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.pictures_finished")!.msg).toMatch(/^2026-10-23 \(the issue\): .*1 imagesGenerated/);
        // Done now: not waiting.
        expect((await finish()).json()).toMatchObject({ error: "not_later" });
        expect((await finish({ draft: "x" })).statusCode).toBe(400);
      } finally {
        release();
        await a.close();
      }
    });

    it("posters a gig on the anon profile's Chrome, as an assembly does (plan 90d8eab)", async () => {
      const files = new BmoretgifFiles(dir);
      files.writeCollated(FRIDAY, later("2026-10-24-g") as never);
      files.writeIssue(FRIDAY, later("2026-10-24-g") as never);
      // Decided a gig at collation: its material carries the poster's acts.
      files.writeMaterial(FRIDAY, "2026-10-24-g", { title: "2026-10-24-g", texts: ["A short one."], where: "Hall", links: [], candidates: [], poster: { acts: ["The Band"] } } as never);
      store.finishBmoretgifRun(store.startBmoretgifRun(FRIDAY, "assemble"), { state: "ok", counts: {} });
      const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
      const drawn: string[] = [];
      const said: { title: string; acts: string[] }[] = [];
      posters.profiles.length = 0;
      posters.make = async (words) => (said.push(words), { base64: Buffer.from("a poster").toString("base64"), width: 1000, height: 750 });
      const a = await app(r, { files, promptDeps: promptDeps(drawn, { n: 0 }) });
      try {
        expect((await a.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/finish-pictures`, headers: bearer })).statusCode).toBe(202);
        await vi.waitFor(() => expect(r.status.running).toBe(false));
        expect(posters.profiles).toEqual(["anon"]);
        expect(said).toEqual([expect.objectContaining({ title: "2026-10-24-g", acts: ["The Band"] })]);
        // Postered, not drawn: the image model was not asked.
        expect(drawn).toEqual([]);
        const issue = JSON.parse(readFileSync(join(dir, FRIDAY, "issue.json"), "utf8"));
        expect(issue.happenings[0].image).toMatchObject({ from: "generated", source: "poster", width: 1000, height: 750 });
        expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.pictures_finished")!.msg).toMatch(/1 picturesPostered/);
      } finally {
        posters.make = null;
        await a.close();
      }
    });

    it("finishes a draft's pictures in its own folder, unmirrored; refuses a promoted or unknown draft", async () => {
      const r = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => IDS, assemble: async () => ({ counts: {} }) });
      await r.run("assemble", { sources: ["feed"], pictures: "later" });
      const files = new BmoretgifFiles(dir);
      const own = draftFiles(files, FRIDAY, 1);
      own.writeCollated(FRIDAY, later("2026-10-24-d") as never);
      own.writeIssue(FRIDAY, later("2026-10-24-d") as never);
      const edited: (string | undefined)[] = [];
      const a = await app(r, { files, promptDeps: promptDeps([], { n: 0 }), edited: (why?: string) => edited.push(why) });
      try {
        const finish = (payload: object) => a.inject({ method: "POST", url: `/api/bmoretgif/${FRIDAY}/finish-pictures`, headers: bearer, payload });
        expect((await finish({ draft: 1 })).json()).toEqual({ started: true, friday: FRIDAY, draft: 1 });
        await vi.waitFor(() => expect(r.status.running).toBe(false));
        expect(own.readCollated(FRIDAY)!.pictureStage).toBe("done");
        const draftIssue = own.readIssue(FRIDAY)!;
        expect(draftIssue.happenings[0]!.image!.path.startsWith(draftDir(dir, FRIDAY, 1))).toBe(true);
        expect(existsSync(join(dir, FRIDAY, "issue.json"))).toBe(false);
        expect(edited).toEqual([]);
        expect((await finish({ draft: 9 })).statusCode).toBe(404);
        store.promoteBmoretgifMake(1);
        expect((await finish({ draft: 1 })).json()).toMatchObject({ error: "promoted" });
      } finally {
        await a.close();
      }
    });
  });
});
