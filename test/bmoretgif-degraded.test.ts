/**
 * A degraded run never replaces a good issue, M40 (plan 65eb0a4, 23 October
 * 2026): assembly 8 ran while anon's breaker was open, read 5 of 13 sources,
 * and its issue replaced issue 7 on the twin. Pinned here: the runner refuses
 * while a source profile rests; a run that reads fewer sources than the
 * weekend's last ok run is `degraded`, its issue staged and never promoted (plan 769d35a), with
 * issue.json and the mirror left alone; and a run's challenges are counted.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import { BmoretgifMirror } from "../src/bmoretgif/mirror.ts";
import { budgetRefusal, capturingAssemble, cleanMakes, elsewhereSource, MAKE_KEEP_MS, modelSetAside, ModelRefusals, restingSource } from "../src/bmoretgif/assemble.ts";
import { ModelError } from "../src/front-page/model.ts";
import { PlansOut } from "../src/bmoretgif/plans.ts";
import type { PublishedDoc } from "../src/front-page/publish.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TZ = "America/New_York";
const NOW = () => new Date("2026-10-21T12:00:00-04:00");
const SOURCES = [
  { id: "bmoreart", label: "BmoreArt", profile: "anon", url: "https://bmoreart.com/events", kind: "page" },
  { id: "banner", label: "The Banner", profile: "nytimes", url: "https://www.thebanner.com/culture/things-to-do", kind: "article-list" },
  { id: "feed", label: "A feed", profile: "anon", url: "https://feed.example/rss", kind: "page" },
];

let dir: string;
let store: Store;
let registry: Registry;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-degraded-"));
  store = new Store(":memory:");
  const config = parseConfig(configYaml((doc: any) => (doc.bmoretgif = { timezone: TZ, sources: SOURCES })));
  registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const schedule = () => ({ enabled: true, hour: 4, timezone: TZ });
const config = () => ({ ...registry.config, front_page: { api_key: "env:GEMINI_API_KEY" } }) as never;

describe("a resting source profile", () => {
  it("is named by its open breaker, and none is named when every breaker is closed", () => {
    const block = { sources: SOURCES } as never;
    const open = { breakerState: (p: string) => (p === "nytimes" ? { state: "open" as const, until: "2026-10-23T21:37:08.000Z" } : { state: "closed" as const, until: null }) };
    expect(restingSource(open, block)).toBe("nytimes is resting until 2026-10-23T21:37:08.000Z");
    expect(restingSource({ breakerState: () => ({ state: "closed", until: null }) }, block)).toBeNull();
    expect(restingSource(open, null)).toBeNull();
  });

  it("stops a run before it starts: no run row; a scheduled one says so", async () => {
    let assembled = 0;
    const runner = new BmoretgifRunner({ registry, schedule, now: NOW, resting: () => "anon is resting until 21:37Z", assemble: async () => ((assembled += 1), { counts: {} }) });
    expect(await runner.run("assemble")).toEqual({ started: false, friday: "2026-10-23", resting: "anon is resting until 21:37Z" });
    await runner.run("schedule");
    expect(assembled).toBe(0);
    expect(store.latestBmoretgifRun()).toBeNull();
    expect(store.recentEvents(5).map((e) => [e.type, e.msg])).toEqual([["bmoretgif.failed", "2026-10-23 (schedule): not assembled: anon is resting until 21:37Z"]]);
  });

  it("is a 409 on the owner's assemble", async () => {
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const runner = new BmoretgifRunner({ registry, schedule, now: NOW, resting: () => "anon is resting until 21:37Z", assemble: async () => ({ counts: {} }) });
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: "test-token-exampleddddddddddddddddd",
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir },
    });
    await app.ready();
    const response = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: { authorization: "Bearer test-token-exampleddddddddddddddddd" } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "resting", message: "anon is resting until 21:37Z" });
    await app.close();
  });
});

describe("a source whose identity another node holds (card BT1a)", () => {
  const FEEDS = [
    ...SOURCES,
    { id: "ics", label: "Calendar", profile: "anon", url: "https://cal.example/e.ics", kind: "ics" },
    { id: "rss", label: "Feed", profile: "anon", url: "https://feed.example/rss", kind: "rss" },
    { id: "mail", label: "Mail", profile: "anon", url: "https://mail.example/", kind: "newsletter" },
  ];
  const block = { sources: FEEDS } as never;
  const holds = (blocked: string[], peer: string[] = blocked, holder: string | null = "linuxbox") => ({ useBlocked: (id: string) => blocked.includes(id), peerHolds: (id: string) => peer.includes(id), holder: () => holder });
  const ALL = FEEDS.map((s) => s.id);

  it("names the identity, who holds it and the sources read in a browser on it; feeds, calendars and the newsletter on it are not asked", () => {
    expect(elsewhereSource(holds(["anon"]), block, ALL)).toBe("identity_elsewhere: anon is not usable on this node (linuxbox holds it) for bmoreart, feed");
    expect(elsewhereSource(holds(["anon", "nytimes"]), block, ALL)).toBe(
      "identity_elsewhere: anon is not usable on this node (linuxbox holds it) for bmoreart, feed; nytimes is not usable on this node (linuxbox holds it) for banner",
    );
    // Only feeds and the newsletter on the identity: no browser would be driven.
    expect(elsewhereSource(holds(["anon"]), block, ["ics", "rss", "mail"])).toBeNull();
  });

  it("asks only the sources the make reads, only identities this node cannot use, and says no holder where none holds it (a takeover wait)", () => {
    expect(elsewhereSource(holds(["anon"]), block, ["banner"])).toBeNull();
    expect(elsewhereSource(holds([]), block, ALL)).toBeNull();
    expect(elsewhereSource(holds(["nytimes"], []), block, ALL)).toBe("identity_elsewhere: nytimes is not usable on this node for banner");
    expect(elsewhereSource(null, block, ALL)).toBeNull();
    expect(elsewhereSource(undefined, null, ALL)).toBeNull();
  });

  it("stops a run before it starts, as a resting profile does: no run row, and a scheduled one says so", async () => {
    let assembled = 0;
    const asked: string[][] = [];
    const runner = new BmoretgifRunner({
      registry,
      schedule,
      now: NOW,
      sources: () => ALL,
      enabled: () => ["bmoreart", "ics"],
      elsewhere: (ids) => (asked.push([...ids]), ids.includes("bmoreart") ? "identity_elsewhere: anon is not usable on this node (linuxbox holds it) for bmoreart" : null),
      assemble: async () => ((assembled += 1), { counts: {} }),
    });
    expect(await runner.run("assemble")).toEqual({ started: false, friday: "2026-10-23", resting: "identity_elsewhere: anon is not usable on this node (linuxbox holds it) for bmoreart" });
    expect(asked).toEqual([["bmoreart", "ics"]]);
    await runner.run("schedule");
    expect(assembled).toBe(0);
    expect(store.latestBmoretgifRun()).toBeNull();
    expect(store.recentEvents(5).map((e) => e.msg)).toEqual(["2026-10-23 (schedule): not assembled: identity_elsewhere: anon is not usable on this node (linuxbox holds it) for bmoreart"]);
    // A make that names only sources on identities this node can use goes ahead; a full one asks every source.
    asked.length = 0;
    await runner.run("assemble", { sources: ["banner"] });
    expect(assembled).toBe(1);
    expect(asked).toEqual([["banner"]]);
    expect(runner.resting(null)).not.toBeNull();
    expect(asked.at(-1)).toEqual(["bmoreart", "ics"]);
    runner.resting(ALL);
    expect(asked.at(-1)).toEqual(ALL);
  });

  it("keeps the resting profile's words first, and asks nothing of a node that has no holds", () => {
    const runner = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => ALL, resting: () => "anon is resting until 21:37Z", elsewhere: () => "identity_elsewhere: x", assemble: async () => ({ counts: {} }) });
    expect(runner.resting()).toBe("anon is resting until 21:37Z");
    expect(new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => ALL, assemble: async () => ({ counts: {} }) }).resting()).toBeNull();
  });

  it("is a 409 on the owner's assemble, and one that names other sources than the held ones is not refused", async () => {
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const runner = new BmoretgifRunner({
      registry,
      schedule,
      now: NOW,
      sources: () => ALL,
      elsewhere: (ids) => (ids.includes("bmoreart") ? "identity_elsewhere: anon is not usable on this node (linuxbox holds it) for bmoreart" : null),
      assemble: async () => ({ counts: {} }),
    });
    const app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: "test-token-exampleddddddddddddddddd", version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, bmoretgif: { registry, runner, schedule, dir } });
    await app.ready();
    const response = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: { authorization: "Bearer test-token-exampleddddddddddddddddd" } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "resting", message: "identity_elsewhere: anon is not usable on this node (linuxbox holds it) for bmoreart" });
    const other = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: { authorization: "Bearer test-token-exampleddddddddddddddddd", "content-type": "application/json" }, payload: JSON.stringify({ sources: ["banner"] }) });
    expect(other.statusCode).not.toBe(409);
    await app.close();
  });
});

describe("a degraded run", () => {
  it("is kept as degraded with its reason and counts, says so, and is followed by the mirror's pass, for its meta", async () => {
    const after: string[] = [];
    const runner = new BmoretgifRunner({
      registry,
      schedule,
      now: NOW,
      assemble: async () => ({ counts: { read: 5, challenges: 3, firstChallengedHost: "my.onecause.com" }, degraded: "read 5 of 13 sources, fewer than run 7's 12" }),
      afterRun: (friday) => after.push(friday),
    });
    await runner.run("assemble");
    expect(store.latestBmoretgifRun("2026-10-23")).toMatchObject({ state: "degraded", reason: "read 5 of 13 sources, fewer than run 7's 12", counts: { read: 5 } });
    expect(store.latestOkBmoretgifRun("2026-10-23")).toBeNull();
    expect(after).toEqual(["2026-10-23"]);
    const [event] = store.recentEvents(5);
    expect(event).toMatchObject({ type: "bmoretgif.degraded", level: "warn" });
    expect(event!.msg).toMatch(/^2026-10-23 \(assemble\): read 5 of 13 sources, fewer than run 7's 12; 5 read, 3 challenges, first challenged by my\.onecause\.com, \d+ s$/);
  });
});

describe("the assembly's degraded decision", () => {
  /**
   * Captures that read the sources named; a collation that writes an issue and its collated issue through the files
   * it is given (the make's staging, plan 769d35a). Each make is a run, finished as the runner finishes it.
   */
  function assembleReading(read: readonly string[], files: BmoretgifFiles, during?: () => void, seen: Record<string, unknown>[] = [], empty: readonly string[] = [], extra: Record<string, number> = {}) {
    const make = capturingAssemble({
      registry,
      files,
      nav: store.bmoretgifNav(),
      config,
      secrets: { resolve: async () => "k" },
      plan: async () => Promise.reject(new Error("no model is asked here")),
      capture: async (_deps, source) =>
        empty.includes(source.id)
          ? // Capture's own union carries "empty" with worker two's change (plan 959bf6f); the assembly takes it first.
            { state: "empty" as never, reason: "no article for this weekend was found", capture: null, woke: false }
          : { state: read.includes(source.id) ? "ok" : "walled", reason: read.includes(source.id) ? null : "anon is resting", capture: null, woke: false },
      collate: async (deps, weekend) => {
        seen.push({ degraded: (deps as { degraded?: unknown }).degraded, staged: (deps as { staged?: unknown }).staged });
        during?.();
        const issue = { weekend, assembledAt: "now", sources: [], happenings: [{ id: `from-${read.length}` }] } as never;
        deps.files.writeCollated(weekend.fri, issue);
        deps.files.writeIssue(weekend.fri, issue);
        // Its pictures go to its own staging folder, never the weekend's images/.
        expect(deps.files.imagePath(weekend.fri, "x")).toContain(join("2026-10-23", "drafts"));
        return { issue: {} as never, counts: { listings: 0, happenings: 1, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false, ...extra } };
      },
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    return async (weekend: { fri: string; sat: string; sun: string }) => {
      const runId = store.startBmoretgifRun(weekend.fri, "assemble");
      const result = await make(weekend, { sources: null, pictures: "now", draft: null, runId });
      store.finishBmoretgifRun(runId, result.degraded ? { state: "degraded", reason: result.degraded, counts: result.counts } : { state: "ok", counts: result.counts });
      return { ...result, runId };
    };
  }
  const weekend = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
  const issueAt = (name: string) => JSON.parse(readFileSync(join(dir, "2026-10-23", name), "utf8")).happenings[0].id;

  it("writes issue.json when there is no ok run to compare, and when as many are read", async () => {
    const files = new BmoretgifFiles(dir);
    expect(await assembleReading(["bmoreart", "banner"], files)(weekend)).not.toHaveProperty("degraded");
    expect(issueAt("issue.json")).toBe("from-2");
    const run = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(run, { state: "ok", counts: { read: 2 } });
    expect(await assembleReading(["banner", "feed"], files)(weekend)).not.toHaveProperty("degraded");
    expect(existsSync(join(dir, "2026-10-23", "issue.degraded.json"))).toBe(false);
  });

  it("sets a make aside, staged and never promoted, when fewer sources are covered than the weekend's last ok run: issue.json stays", async () => {
    const files = new BmoretgifFiles(dir);
    await assembleReading(["bmoreart", "banner", "feed"], files)(weekend);
    const good = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(good, { state: "ok", counts: { read: 3 } });
    const result = await assembleReading(["banner"], files)(weekend);
    expect(result.degraded).toBe(`read 1, 0 empty and 0 carried of 3 sources, fewer than run ${good}'s 3`);
    expect(issueAt("issue.json")).toBe("from-3");
    expect(issueAt(join("drafts", String(result.runId), "issue.json"))).toBe("from-1");
    expect(result.counts).not.toHaveProperty("promoted");
  });

  it("counts a source read and found empty as read: no article this weekend is not a degraded run (plan 820a2ca)", async () => {
    const files = new BmoretgifFiles(dir);
    const good = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(good, { state: "ok", counts: { read: 3 } });
    const before = store.recentEvents(50).length;
    // Run 10's shape: two read, the newsletter read and empty, against a run that read all three.
    const ok = await assembleReading(["bmoreart", "banner"], files, undefined, [], ["feed"])(weekend);
    expect(ok).not.toHaveProperty("degraded");
    expect(ok.counts).toMatchObject({ read: 2, empty: 1, failed: 0, walled: 0 });
    const noted = store.recentEvents(50).slice(0, store.recentEvents(50).length - before).find((e) => e.type === "bmoretgif.source")!;
    expect(noted).toMatchObject({ level: "info", msg: "2026-10-23 feed: empty: no article for this weekend was found" });
    // Against a run that counted it empty too, the same; a walled source still degrades it.
    const alsoEmpty = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(alsoEmpty, { state: "ok", counts: { read: 2, empty: 1 } });
    expect(await assembleReading(["bmoreart"], files, undefined, [], ["feed"])(weekend)).toMatchObject({ degraded: `read 1, 1 empty and 0 carried of 3 sources, fewer than run ${alsoEmpty}'s 3` });
  });

  it("counts a source whose earlier listings are carried as covered: one failing, carried, is not a degraded run (plan 769d35a)", async () => {
    const files = new BmoretgifFiles(dir);
    const good = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(good, { state: "ok", counts: { read: 3 } });
    // Run 16's shape: banner answered 502 this make, but an earlier make of the weekend kept its listings.
    files.writeListings("2026-10-23", { source: "banner", kind: "page", extractedAt: "x", model: "m", usage: null, listings: [{ title: "a" }], dropped: {} } as never);
    const carried = await assembleReading(["bmoreart", "feed"], files)(weekend);
    expect(carried).not.toHaveProperty("degraded");
    expect(carried.counts).toMatchObject({ read: 2, walled: 1, carried: 1 });
    expect(issueAt("issue.json")).toBe("from-2");
    // Against a run that counted it carried too, the same; a source neither read nor carried still degrades it, and the reason names the carried.
    const alsoCarried = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(alsoCarried, { state: "ok", counts: { read: 2, carried: 1 } });
    expect(await assembleReading(["bmoreart"], files)(weekend)).toMatchObject({ degraded: `read 1, 0 empty and 1 carried (banner) of 3 sources, fewer than run ${alsoCarried}'s 3`, counts: { carried: 1 } });
  });

  it("stages every full make for collation, never as degraded: whether it is set aside is decided after", async () => {
    const files = new BmoretgifFiles(dir);
    const seen: Record<string, unknown>[] = [];
    await assembleReading(["bmoreart", "banner", "feed"], files, undefined, seen)(weekend);
    const good = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(good, { state: "ok", counts: { read: 3 } });
    await assembleReading(["banner"], files, undefined, seen)(weekend);
    expect(seen).toEqual([
      { degraded: false, staged: true },
      { degraded: false, staged: true },
    ]);
  });

  it("sets aside a paced make (run 20's shape): refused reads over a tenth of those attempted; the issue stays, the reason says so (plan 769d35a)", async () => {
    const files = new BmoretgifFiles(dir);
    await assembleReading(["bmoreart", "banner", "feed"], files)(weekend);
    expect(issueAt("issue.json")).toBe("from-3");
    // 120 reads made during the make, 45 + 17 + 35 refused.
    const made = () => {
      for (let i = 0; i < 120; i++) store.appendPacerHistory("anon:bmoretgif:fetch", Date.now());
    };
    const paced = await assembleReading(["bmoreart", "banner", "feed"], files, made, [], [], { primariesPaced: 45, curatorDetailsPaced: 17, trailerSearchesPaced: 35 })({ ...weekend });
    expect(paced.degraded).toBe("paced: the day's read budget is spent (97 reads refused)");
    expect(paced.counts).toMatchObject({ readsMade: 120, readsRefused: 97, readsAttempted: 217, full: true });
    expect(paced.counts).not.toHaveProperty("promoted");
    // Its staging is kept; the issue is the last good one.
    expect(issueAt(join("drafts", String(paced.runId), "issue.json"))).toBe("from-3");
    expect(store.latestBmoretgifRun("2026-10-23")).toMatchObject({ id: paced.runId, state: "degraded" });
    // A tenth or fewer refused: promoted.
    const few = await assembleReading(["bmoreart", "banner", "feed"], files, made, [], [], { primariesPaced: 12 })(weekend);
    expect(few).not.toHaveProperty("degraded");
    expect(few.counts).toMatchObject({ readsRefused: 12, promoted: true });
  });

  /**
   * Plan 2f92b11: run 27, the key's prepaid credits run out mid-run, its checks answered 402 on 88 of 90 cards, and
   * promoted over run 26 all the same. A model stage refused on over a tenth of its calls, or any billing answer, sets
   * the make aside; one `bmoretgif.model_refused` says so with the status and the project link, never the key.
   */
  it("sets aside a make the model refused (run 27's shape): the reason names the stage and the answer, said once, the key never", async () => {
    const files = new BmoretgifFiles(dir);
    await assembleReading(["bmoreart", "banner", "feed"], files)(weekend);
    const OUT = "no plan can answer now: Codex has used up its allowance until 2026-10-24T09:00:00.000Z; Claude Code needs you to sign in again";
    const make = capturingAssemble({
      registry,
      files,
      nav: store.bmoretgifNav(),
      config,
      secrets: { resolve: async () => "sekrit-key" },
      capture: async () => ({ state: "ok", reason: null, capture: null, woke: false }),
      plan: async () => {
        throw new PlansOut(OUT);
      },
      collate: async (deps, weekend) => {
        // 90 cards checked, each asked twice, all but 3 refused; the image model untouched.
        let unanswered = 0;
        for (let card = 0; card < 90; card++) {
          if (card < 3) continue;
          for (let attempt = 0; attempt < 2; attempt++) await deps.check!({ system: "s", user: "u", schema: {} } as never).catch(() => undefined);
          unanswered++;
        }
        const issue = { weekend, assembledAt: "now", sources: [], happenings: [{ id: "refused" }] } as never;
        deps.files.writeCollated(weekend.fri, issue);
        deps.files.writeIssue(weekend.fri, issue);
        return { issue: {} as never, counts: { listings: 0, happenings: 90, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false, checkCalls: 177, checkRetries: 87, checkUnanswered: unanswered, trailerCalls: 29, trailerCallsFailed: 0, imagesGenerated: 45, drawingsFallback: "failed 1" } };
      },
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    const runId = store.startBmoretgifRun(weekend.fri, "assemble");
    const result = await make(weekend, { sources: null, pictures: "now", draft: null, runId });
    expect(result.degraded).toBe(OUT);
    expect(result.counts).toMatchObject({ modelRefusals: expect.stringMatching(/^check .* 174$/), full: true });
    // What each model spent (plan cd0de70): the check pass's 174 calls no plan could answer.
    expect(result.counts.modelUsage).toEqual({ "check plans none": { calls: 174, failed: 174, fallbacks: 0, promptTokens: 0, outputTokens: 0, thinkingTokens: 0, latencyMs: expect.any(Number), schemaRetries: 0 } });
    expect(result.counts).not.toHaveProperty("promoted");
    // The issue is the last good one; the refused make's is staged.
    expect(issueAt("issue.json")).toBe("from-3");
    expect(issueAt(join("drafts", String(runId), "issue.json"))).toBe("refused");
    const said = store.recentEvents(50).filter((e) => e.type === "bmoretgif.model_refused");
    expect(said.map((e) => [e.level, e.msg])).toEqual([["warn", expect.stringContaining(`2026-10-23 (run ${runId}): ${OUT}; refused: check `)]]);
    expect(JSON.stringify(store.recentEvents(50))).not.toContain("sekrit-key");
  });

  /** Plan ae7e658: a recording make chooses no hop, extracts no page, answers from kept answers only, and is never the issue. */
  it("sets aside a kept-only make, whatever was kept, says none of it as refused, and makes no hop or extraction call", async () => {
    const files = new BmoretgifFiles(dir);
    await assembleReading(["bmoreart", "banner", "feed"], files)(weekend);
    const hops: string[] = [];
    let extracted = 0;
    let keptAsked: unknown;
    const make = capturingAssemble({
      registry,
      files,
      nav: store.bmoretgifNav(),
      config,
      secrets: { resolve: async () => "k" },
      plan: async () => Promise.reject(new Error("no model is asked here")),
      capture: async (deps, source) => {
        await deps.chooseHop({} as never).catch((error: Error) => hops.push(error.message));
        return { state: "ok", reason: null, capture: { source: source.id, kind: "page", url: "https://example.test", hops: [], capturedAt: "now", text: source.id } as never, woke: false };
      },
      extract: async () => ((extracted += 1), { listings: [] } as never),
      collate: async (deps, weekend) => {
        keptAsked = (deps as { kept?: unknown }).kept;
        const issue = { weekend, assembledAt: "now", sources: [], happenings: [{ id: "recorded" }] } as never;
        deps.files.writeCollated(weekend.fri, issue);
        deps.files.writeIssue(weekend.fri, issue);
        // Most checks not made: not a refusal.
        return { issue: {} as never, counts: { listings: 0, happenings: 90, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false, checkCalls: 0, checkRetries: 0, checkUnanswered: 80, outputsUnkept: 120 } };
      },
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    const runId = store.startBmoretgifRun(weekend.fri, "assemble");
    const result = await make(weekend, { sources: null, pictures: "now", draft: null, runId, kept: "only" });
    expect(keptAsked).toBe("only");
    expect(hops).toEqual(["a kept-only make chooses no hop", "a kept-only make chooses no hop", "a kept-only make chooses no hop"]);
    expect(extracted).toBe(0);
    expect(result.degraded).toBe("kept only: 120 model calls not made");
    expect(result.counts).not.toHaveProperty("promoted");
    expect(issueAt("issue.json")).toBe("from-3");
    expect(store.recentEvents(50).filter((e) => e.type === "bmoretgif.model_refused")).toEqual([]);
    expect(store.recentEvents(50).filter((e) => e.type === "bmoretgif.source").map((e) => e.msg)).toContain("2026-10-23 bmoreart: failed: read, but its listings could not be extracted: a kept-only make extracts nothing");
  });

  it("decides from the run's counts and the answers: a tenth or fewer refused is not set aside; any billing answer is; 429 only when sustained", () => {
    const none = new ModelRefusals();
    const counts = { happenings: 90, checkCalls: 100, checkRetries: 10, checkUnanswered: 9, blurbsMissing: 9, trailerCalls: 20, trailerCallsFailed: 2, imagesGenerated: 40, drawingsFallback: "unwired 2, failed 4" };
    expect(modelSetAside(counts, none)).toBeUndefined();
    // One more of each is over a tenth.
    expect(modelSetAside({ ...counts, checkUnanswered: 10, blurbsMissing: 10, trailerCallsFailed: 3, drawingsFallback: "failed 5" }, none)).toBe("the model refused 10 of 90 checks, 10 of 90 blurbs, 3 of 20 trailers, 5 of 45 drawings");
    // A single billing answer, on a stage under the share: the stage's refused calls and the answer.
    const billed = new ModelRefusals();
    billed.refused("picture", new ModelError("the image model answered HTTP 403: Billing account for project 1 is disabled"));
    expect(modelSetAside(counts, billed)).toBe("the model refused 1 picture call (403, billing)");
    // A 403 that is not billing is no billing answer; 429s are a quota answer from SUSTAINED_429 on.
    const tooMany = new ModelRefusals();
    tooMany.refused("collation", new ModelError("the model answered HTTP 403: Permission denied"));
    for (let i = 0; i < 4; i++) tooMany.refused("collation", new ModelError("the model answered HTTP 429: Resource has been exhausted (e.g. check quota)."));
    expect(modelSetAside(counts, tooMany)).toBeUndefined();
    tooMany.refused("collation", new ModelError("the model answered HTTP 429: Resource has been exhausted (e.g. check quota)."));
    expect(modelSetAside(counts, tooMany)).toBe("the model refused 6 collation calls (429, quota)");
    expect(tooMany.tally).toBe("collation 429 5, collation 403 1");
    // A throw with no status is counted by what kind of nothing came back, with the model's reason (plan 8413cf9).
    const network = new ModelRefusals();
    network.refused("blurb", new ModelError("the model could not be reached: fetch failed", true));
    expect(network.tally).toBe("blurb unreachable 1");
    expect(network.billing).toBeNull();
    const empty = new ModelRefusals();
    empty.refused("picture", new ModelError('the image model answered with no picture (IMAGE_SAFETY): words only, "I can\'t."'));
    empty.refused("picture", new ModelError("the image model answered with no picture (IMAGE_SAFETY)"));
    empty.refused("picture", new ModelError("the image model could not be reached: The operation was aborted due to timeout", true));
    empty.refused("blurb", new ModelError("the model answered with no words (blocked: PROHIBITED_CONTENT)"));
    empty.refused("blurb", new ModelError("the model did not answer within 60 s", true));
    empty.refused("collation", new ModelError("the model stopped early (MAX_TOKENS)"));
    empty.refused("collation", new ModelError("the model returned no answer"));
    empty.refused("check", new ModelError("the model's answer was not JSON"));
    expect(empty.tally).toBe(
      "picture no picture (IMAGE_SAFETY) 2, picture timeout 1, blurb no words (blocked: PROHIBITED_CONTENT) 1, blurb timeout 1, collation stopped early (MAX_TOKENS) 1, collation no answer 1, check unreadable answer 1",
    );
    expect(empty.of("picture")).toBe(3);
    // Each stage's first message, a key in it taken out: what its class was.
    empty.refused("check", new ModelError("the model answered HTTP 400: API key not valid: AIzaSyA0123456789ex" + "amplehijklmnopqrstuv"));
    expect(empty.first).toEqual({
      picture: 'the image model answered with no picture (IMAGE_SAFETY): words only, "I can\'t."',
      blurb: "the model answered with no words (blocked: PROHIBITED_CONTENT)",
      collation: "the model stopped early (MAX_TOKENS)",
      check: "the model's answer was not JSON",
    });
    const keyed = new ModelRefusals();
    keyed.refused("check", new ModelError("the model answered HTTP 400: API key not valid: AIzaSyA0123456789ex" + "amplehijklmnopqrstuv"));
    expect(keyed.first.check).toBe("the model answered HTTP 400: API key not valid: [key]");
  });

  it("counts the run's challenges on its source profiles, and the first one's host", async () => {
    const files = new BmoretgifFiles(dir);
    mkdirSync(join(dir, "2026-10-23"), { recursive: true });
    const challenge = (id: string, profile: string, url: string) =>
      store.insertChallenge({ id, profile, kind: "captcha", url, title: "t", detected_at: new Date().toISOString(), detected_during: "navigation", session_id: null, handler: "notify", resolved_at: null, resolution: null, resolve_seconds: null, acknowledged_at: null } as never);
    challenge("before", "anon", "https://earlier.example/");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await assembleReading(["bmoreart"], files, () => {
      challenge("c1", "anon", "https://my.onecause.com/shop/raffle");
      challenge("c2", "social-instagram", "https://www.instagram.com/p/x");
      challenge("c3", "anon", "https://www.opentable.com/booking");
    })(weekend);
    expect(result.counts).toMatchObject({ challenges: 2, firstChallengedHost: "my.onecause.com" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const quiet = await assembleReading(["bmoreart"], files)(weekend);
    expect(quiet.counts.challenges).toBe(0);
    expect(quiet.counts).not.toHaveProperty("firstChallengedHost");
  });
});

describe("a staged make (plan 769d35a)", () => {
  it("promotes itself with its kept registry input: the registry written with the sources it re-read, its cards given their rows", async () => {
    const files = new BmoretgifFiles(dir);
    const row = { sponsor_host: "a.example", title: "a", first_seen: "2026-10-23", last_seen: "2026-10-23", kind: "one-weekend" as const, primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "model", notes: null };
    const make = capturingAssemble({
      registry,
      files,
      nav: store.bmoretgifNav(),
      config,
      secrets: { resolve: async () => "k" },
      plan: async () => Promise.reject(new Error("no model is asked here")),
      capture: async () => ({ state: "walled", reason: "fixture", capture: null, woke: false }),
      collate: async (deps, weekend) => {
        // As worker two's staged collation will: the registry left alone, its input kept.
        deps.files.writeRegistryInput(weekend.fri, { set: [{ row, listings: [{ friday: weekend.fri, source: "bmoreart", url: "https://a.example/e", excerpt: null, start: null, end: null, evidence: "x" }] }], cards: [{ key: "2026-10-24-a", at: 0 }] });
        const issue = { weekend, assembledAt: "now", sources: [], happenings: [{ id: "2026-10-24-a", registryId: null }], excluded: [] } as never;
        // Its verdicts and titles, staged with it (the manager's ruling on run 46).
        deps.files.writeVerdicts(weekend.fri, { verdicts: [{ reason: "wrong-day", quote: "Every Thursday", detail: "listed by BmoreArt for a day it is not held: “Every Thursday”", listings: [{ source: "bmoreart", key: "b" }] }], titles: ["a"] });
        expect(files.readVerdicts(weekend.fri)).toBeNull();
        deps.files.writeCollated(weekend.fri, issue);
        deps.files.writeIssue(weekend.fri, issue);
        return { issue: {} as never, counts: { listings: 0, happenings: 1, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    // An earlier make's row of this Friday, listed by the same source and not in this one's set: left with none, deleted.
    const stale = store.addBmoretgifHappening({ ...row, sponsor_host: "b.example", title: "b" });
    store.addBmoretgifListing({ happening_id: stale, friday: "2026-10-23", source: "bmoreart", url: "https://b.example/e", excerpt: null, start: null, end: null, evidence: "x" });
    const runId = store.startBmoretgifRun("2026-10-23", "assemble");
    const result = await make({ fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" }, { sources: null, pictures: "now", draft: null, runId });
    expect(result.counts).toMatchObject({ promoted: true, registryHappenings: 1, full: true });
    // The promote's write counted as the make's (the manager's card on run 46): one listing written, one deleted, one row.
    expect(result.counts).toMatchObject({ registryListings: 1, registryDeleted: 1, registryOrphans: 1 });
    expect(store.bmoretgifHappening(stale)).toBeNull();
    // Promoted: its verdicts and titles the weekend's, for the next make to give again.
    expect(files.readVerdicts("2026-10-23")).toEqual({ verdicts: [{ reason: "wrong-day", quote: "Every Thursday", detail: "listed by BmoreArt for a day it is not held: “Every Thursday”", listings: [{ source: "bmoreart", key: "b" }] }], titles: ["a"] });
    const [listed] = store.bmoretgifListingsOn("2026-10-23");
    const issue = JSON.parse(readFileSync(join(dir, "2026-10-23", "issue.json"), "utf8"));
    expect(issue.happenings[0]).toMatchObject({ id: "2026-10-24-a", registryId: listed!.happening_id });
  });

  it("cleans up make folders over seven days old but the issue's and the one just made", () => {
    const now = Date.parse("2026-11-01T12:00:00Z");
    const at = (ms: number) => new Date(now - ms);
    const old = store.startBmoretgifRun("2026-10-23", "assemble", at(MAKE_KEEP_MS + 60_000));
    const issueRun = store.startBmoretgifRun("2026-10-23", "assemble", at(MAKE_KEEP_MS + 120_000));
    const recent = store.startBmoretgifRun("2026-10-23", "assemble", at(60_000));
    for (const id of [old, issueRun, recent, 999]) mkdirSync(join(dir, "2026-10-23", "drafts", String(id)), { recursive: true });
    expect(cleanMakes(store, dir, "2026-10-23", [issueRun], now)).toBe(1);
    // The unknown folder (no run of it) is left; the issue's and the recent one kept.
    expect(["old", "issueRun", "recent", "unknown"].filter((_, i) => existsSync(join(dir, "2026-10-23", "drafts", String([old, issueRun, recent, 999][i]))))).toEqual(["issueRun", "recent", "unknown"]);
    expect(cleanMakes(store, dir, "2026-10-30", [], now)).toBe(0);
  });
});

describe("the day's read budget, before a make (plan 769d35a)", () => {
  const spend = (n: number) => {
    const today = Date.now();
    for (let i = 0; i < n; i++) store.appendPacerHistory("anon:bmoretgif:fetch", today);
  };
  const lastFull = (attempted: number) => {
    const run = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(run, { state: "ok", counts: { full: true, readsAttempted: attempted } });
    return run;
  };

  it("refuses a full make when what is left of the day is fewer reads than the last full make attempted, and says when it frees", () => {
    expect(budgetRefusal(registry)).toBeNull();
    const run = lastFull(220);
    spend(4_800);
    const refused = budgetRefusal(registry)!;
    expect(refused.message).toBe(`the day's read budget has 200 reads left, fewer than the last full make's 220 (run ${run}); it frees at ${refused.freesAt}`);
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    expect(refused.freesAt).toBe(midnight.toISOString());
  });

  it("is a 409 on the owner's assemble and a refused twin request; a draft is not asked", async () => {
    lastFull(220);
    spend(4_900);
    const runner = new BmoretgifRunner({ registry, schedule, now: NOW, sources: () => SOURCES.map((s) => s.id), budget: () => budgetRefusal(registry), assemble: async () => ({ counts: {} }) });
    expect((await runner.run("assemble")).budget).toMatch(/^the day's read budget has 100 reads left/);
    expect(runner.budget(["feed"])).toBeNull();
    expect((await runner.run("assemble", { sources: ["feed"] })).started).toBe(true);
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: "test-token-exampleddddddddddddddddd", version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, bmoretgif: { registry, runner, schedule, dir } });
    await app.ready();
    try {
      const response = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: { authorization: "Bearer test-token-exampleddddddddddddddddd" } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: "budget", message: expect.stringMatching(/100 reads left/), freesAt: expect.any(String) });
    } finally {
      await app.close();
    }
  });
});

describe("what reads the weekend's good issue", () => {
  it("the mirror's meta says a run was set aside, and only the meta changes", async () => {
    mkdirSync(join(dir, "2026-10-23"), { recursive: true });
    writeFileSync(join(dir, "2026-10-23", "issue.json"), JSON.stringify({ weekend: { fri: "2026-10-23" }, sources: [], happenings: [] }));
    const ok = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(ok, { state: "ok", counts: { read: 12, sources: 13 } });
    const written: PublishedDoc[][] = [];
    const mirror = new BmoretgifMirror({ dir, store, writer: async () => ({ write: async (docs) => void written.push([...docs]) }), record: () => undefined, stateFile: join(dir, "m.json") });
    await mirror.publish("at start");
    expect(written[0]!.find((doc) => doc.path === "bmoretgif/meta")!.data.latestRun).toMatchObject({ id: ok, state: "ok", read: 12, sources: 13 });

    const worse = store.startBmoretgifRun("2026-10-23", "twin", new Date(), "operator:twin");
    // A run still going is not news.
    await mirror.publish("mid-run");
    expect(written).toHaveLength(1);
    store.finishBmoretgifRun(worse, { state: "degraded", reason: "read 5 of 13 sources, fewer than run 1's 12", counts: { read: 5, sources: 13 } });
    await mirror.publish("after an assembly");
    expect(written[1]!.map((doc) => doc.path)).toEqual(["bmoretgif/meta"]);
    expect(written[1]![0]!.data.latestRun).toEqual({
      id: worse,
      friday: "2026-10-23",
      state: "degraded",
      finished: expect.any(String),
      read: 5,
      sources: 13,
      reason: "read 5 of 13 sources, fewer than run 1's 12",
      startedBy: "operator:twin",
    });
  });

  it("the page names the run issue.json came from, beside a degraded latest", async () => {
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const runner = new BmoretgifRunner({ registry, schedule, now: NOW, assemble: async () => ({ counts: {} }) });
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: "test-token-exampleddddddddddddddddd",
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir },
    });
    await app.ready();
    const get = async () => (await app.inject({ method: "GET", url: "/api/bmoretgif", headers: { authorization: "Bearer test-token-exampleddddddddddddddddd" } })).json();
    expect((await get()).issueRun).toBeNull();
    const ok = store.startBmoretgifRun("2026-10-23", "assemble", new Date(), "operator:page");
    store.finishBmoretgifRun(ok, { state: "ok", counts: { read: 12, sources: 13 } });
    const worse = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(worse, { state: "degraded", reason: "fewer", counts: { read: 5, sources: 13 } });
    const body = await get();
    expect(body.latest).toMatchObject({ id: worse, state: "degraded" });
    // Who made the issue (plan 3d9f028), not who made the degraded run since; a run before the field says nothing.
    // With the run's whole counts (plan 70d0de9), for Review's "how this issue was made".
    expect(body.issueRun).toEqual({ id: ok, friday: "2026-10-23", finished: expect.any(String), read: 12, sources: 13, startedBy: "operator:page", counts: { read: 12, sources: 13 } });
    expect(body.latest).toMatchObject({ id: worse, started_by: null });
    await app.close();
  });

  it("the mirror takes its counts from the latest ok run, not a degraded one since", async () => {
    mkdirSync(join(dir, "2026-10-23"), { recursive: true });
    writeFileSync(join(dir, "2026-10-23", "issue.json"), JSON.stringify({ weekend: { fri: "2026-10-23" }, sources: [], happenings: [] }));
    const ok = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(ok, { state: "ok", counts: { read: 12 } });
    const worse = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(worse, { state: "degraded", reason: "fewer", counts: { read: 5 } });
    const written: PublishedDoc[] = [];
    const mirror = new BmoretgifMirror({ dir, store, writer: async () => ({ write: async (docs) => void written.push(...docs) }), record: () => undefined, stateFile: join(dir, "m.json") });
    await mirror.publish("at start");
    expect(written.find((doc) => doc.path === "bmoretgif/2026-10-23")!.data.counts).toEqual({ read: 12 });
  });
});
