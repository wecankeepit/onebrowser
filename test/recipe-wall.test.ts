import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { meetRecipeWall, wallKind, withoutQuery } from "../src/challenge/recipe-wall.ts";
import { WALL_LADDER_SEC } from "../src/challenge/ladder.ts";
import { runFetch } from "../src/consumers/googlong/fetch-page.ts";
import { runEngine } from "../src/consumers/googlong/fetch.ts";
import type { EngineRecipe } from "../src/engines/index.ts";
import type { EngineWall } from "../src/engines/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const RESULTS = "https://www.google.com/search?q=a+private+query&hl=en#top";
const VERIFYING: EngineWall = { code: "challenge", message: 'Google served a "Verifying your request" check instead of results', retryAfterSec: 900 };
const HOUR = 3_600_000;
let store: Store;
let registry: Registry;

beforeEach(() => {
  store = new Store(":memory:");
  registry = new Registry({
    config: parseConfig(configYaml()),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
});

const meet = (wall: EngineWall, probe = false, url = RESULTS) => meetRecipeWall(registry, { profile: "anon", url, wall, during: "session", probe });
const open = () => registry.store.openChallenges("anon");

describe("a recipe's wall on the ladder (card L1b)", () => {
  it("maps a wait-out wall to a row's kind, and consent or a sign-in to none", () => {
    expect(wallKind("challenge")).toBe("captcha");
    expect(wallKind("rate_limited")).toBe("rate_limit");
    expect(wallKind("consent")).toBeNull();
    expect(wallKind("auth_required")).toBeNull();
  });

  it("raises a row with the landed origin and path, never the query, and answers the recipe's code with an hour", () => {
    const { envelope } = meet(VERIFYING);
    expect(envelope.error).toMatchObject({ code: "challenge", message: VERIFYING.message });
    expect(envelope.error.retryAfterSec).toBeGreaterThan(3590);
    expect(envelope.error.retryAfterSec).toBeLessThanOrEqual(3600);
    expect(open()).toHaveLength(1);
    expect(open()[0]).toMatchObject({ kind: "captcha", url: "https://www.google.com/search" });
    expect(withoutQuery(RESULTS)).toBe("https://www.google.com/search");
    expect(JSON.stringify(registry.store.recentEvents(50))).not.toContain("private");
  });

  it("answers a rate limit in its own code, on a rate_limit row; consent with no row, as before", () => {
    expect(meet({ code: "rate_limited", message: "scholar rate limit", retryAfterSec: 900 }, false, "https://scholar.archive.org/search?q=x").envelope.error.code).toBe("rate_limited");
    expect(open().map((c) => c.kind)).toEqual(["rate_limit"]);
    expect(meet({ code: "consent", message: "Google served a consent wall" }).envelope.error).toEqual({ code: "consent", message: "Google served a consent wall" });
    expect(open()).toHaveLength(1);
  });

  it("answers six hours when the first probe meets it again, a day after the second", () => {
    const first = meet(VERIFYING);
    const id = open()[0]!.id;
    expect(first.envelope.error.retryAfterSec).toBeGreaterThan(3590);
    store.noteWallProbe(id, 1, new Date());
    expect(meet(VERIFYING, true).envelope.error.retryAfterSec).toBe(21_600);
    store.noteWallProbe(id, WALL_LADDER_SEC.length, new Date());
    expect(meet(VERIFYING, true).envelope.error.retryAfterSec).toBe(86_400);
    expect(open()).toHaveLength(1);
  });

  it("feeds the breaker as the classifier's walls do, but not from the ladder's own probe", () => {
    const sites = ["https://a.example.com/x?q=1", "https://b.example.com/x", "https://c.example.com/x"];
    expect(meet(VERIFYING, true, sites[0]).tripped).toBe(false);
    expect(meet(VERIFYING, true, sites[1]).tripped).toBe(false);
    expect(meet(VERIFYING, true, sites[2]).tripped).toBe(false);
    expect(meet(VERIFYING, false, "https://d.example.com/x").tripped).toBe(false);
    expect(meet(VERIFYING, false, "https://e.example.com/x").tripped).toBe(false);
    expect(meet(VERIFYING, false, "https://f.example.com/x").tripped).toBe(true);
  });

  it("keeps a row on its own profile: a wall on one profile gates that profile's site alone", () => {
    meet(VERIFYING);
    expect(registry.store.openChallenges("nytimes")).toHaveLength(0);
  });
});

describe("a challenge's URL in text (card L1b)", () => {
  it("prints origin and path in the detected event for every raiser; the classifier's row keeps its full URL", () => {
    const sorry = "https://www.google.com/sorry/index?continue=https://www.google.com/search%3Fq%3Da%2Bsecret%2Bsearch&q=EgQ";
    const page = "https://www.example.org/article/1?utm=private-campaign#comments";
    registry.recordInterstitial({ profile: "anon", kind: "rate_limit", url: sorry, reason: "a /sorry/ page saying unusual traffic", during: "session" });
    registry.recordInterstitial({ profile: "anon", kind: "captcha", url: page, reason: "a bot check", during: "session" });
    const detected = registry.store.recentEvents(50).filter((e) => e.type === "challenge.detected").map((e) => e.msg);
    expect(detected).toHaveLength(2);
    expect(detected.join(" ")).not.toMatch(/secret|private-campaign|continue=|comments|\?/);
    expect(detected.some((m) => m.includes("(https://www.google.com/sorry/index)"))).toBe(true);
    expect(detected.some((m) => m.includes("(https://www.example.org/article/1)"))).toBe(true);
    expect(open().map((c) => c.url).sort()).toEqual([page, sorry].sort());
  });
});

describe("the probe taken after pacing (card L1b)", () => {
  it("leaves the ladder where it was when pacing refuses the probe", async () => {
    const met = registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.example.com/x", title: "", reason: "a wall", during: "session" });
    // A probe is due: the wall was met over an hour ago.
    store.noteWallProbe(met.id, 0, new Date(Date.now() - 2 * HOUR));
    // The site's hour is spent, so pacing refuses before any navigation.
    const site = registry.domainPacer("anon", "https://www.example.com/")!;
    for (let i = 0; i < 60; i += 1) site.record(Date.now() - 1000 * (60 - i));
    // A profile that is up, with a browser that has no page: nothing here can navigate.
    const r = registry as unknown as { ensureAwake: () => Promise<void>; supervisor: () => unknown };
    r.ensureAwake = async () => undefined;
    r.supervisor = () => ({ browser: { contexts: () => { throw new Error("a test browser has no page"); } } });
    const answer = (await runFetch(registry, { url: "https://www.example.com/x" })) as { error: { code: string } };
    expect(answer.error.code).toBe("rate_limited");
    expect(registry.store.challenge(met.id)!.probes).toBe(0);
  });

  it("refuses a request whose probe another request took while it waited on pacing, without navigating", async () => {
    const met = registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.example.com/x", title: "", reason: "a wall", during: "session" });
    store.noteWallProbe(met.id, 0, new Date(Date.now() - 2 * HOUR));
    const r = registry as unknown as { ensureAwake: () => Promise<void>; supervisor: () => unknown; takeWallProbe: () => unknown };
    r.ensureAwake = async () => undefined;
    r.supervisor = () => ({ browser: { contexts: () => { throw new Error("a test browser has no page"); } } });
    // What the race leaves: by the time pacing let this one through, the probe was spent.
    r.takeWallProbe = () => ({ take: false, retryAfterSec: 21_600, ownerMustLook: false });
    const answer = (await runFetch(registry, { url: "https://www.example.com/x" })) as { error: { code: string; retryAfterSec: number } };
    expect(answer.error).toMatchObject({ code: "challenge", retryAfterSec: 21_600 });
  });
});

describe("the probe taken after pacing, on an engine (card L1b)", () => {
  const recipe = {
    id: "fixture",
    engine: "fixture",
    profile: "anon",
    describe: "a fixture engine on a walled site",
    cadence: { minGapMs: 0, jitterMs: 0, perHour: 100, perDay: 100 },
    url: () => "https://www.example.com/search?q=x",
    parser: "(() => ({ sawContainer: true, results: [] }))()",
  } as unknown as EngineRecipe;
  const ask = { q: "x", page: 1, gl: null, hl: null, params: {} } as never;
  const upAndPageless = () => {
    const r = registry as unknown as { ensureAwake: () => Promise<void>; supervisor: () => unknown };
    r.ensureAwake = async () => undefined;
    r.supervisor = () => ({ browser: { contexts: () => { throw new Error("a test browser has no page"); } } });
  };

  it("leaves the ladder where it was when pacing refuses the probe", async () => {
    const met = registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.example.com/x", title: "", reason: "a wall", during: "session" });
    store.noteWallProbe(met.id, 0, new Date(Date.now() - 2 * HOUR));
    upAndPageless();
    const site = registry.domainPacer("anon", "https://www.example.com/")!;
    for (let i = 0; i < 60; i += 1) site.record(Date.now() - 1000 * (60 - i));
    const answer = (await runEngine(registry, recipe, ask)) as { error: { code: string } };
    expect(answer.error.code).toBe("rate_limited");
    expect(registry.store.challenge(met.id)!.probes).toBe(0);
  });

  it("refuses a request whose probe was spent while it waited, without navigating", async () => {
    const met = registry.raiseChallenge({ profile: "anon", kind: "captcha", url: "https://www.example.com/x", title: "", reason: "a wall", during: "session" });
    store.noteWallProbe(met.id, 0, new Date(Date.now() - 2 * HOUR));
    upAndPageless();
    (registry as unknown as { takeWallProbe: () => unknown }).takeWallProbe = () => ({ take: false, retryAfterSec: 21_600, ownerMustLook: false });
    const answer = (await runEngine(registry, recipe, ask)) as { error: { code: string; retryAfterSec: number } };
    expect(answer.error).toMatchObject({ code: "challenge", retryAfterSec: 21_600 });
  });
});

describe("two config rules by name (card L1b)", () => {
  const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };
  const withSearch = (over: Record<string, unknown>) => configYaml((doc: any) => doc.profiles.push({ ...SEARCH, ...over }));

  it("refuses reset on the search profile, by name", () => {
    expect(() => parseConfig(withSearch({ reset: { every: "7d", on_breaker_trip: true } }))).toThrow(/google_product: search profile carries no reset/);
    expect(() => parseConfig(withSearch({}))).not.toThrow();
  });

  it("refuses a looser override of a recipe except on the search profile; a tighter one anywhere", () => {
    const loose = { pacing: { engines: { google: { min_interval_ms: 5000, jitter_ms: 7000, max_per_hour: 240, max_per_day: 1500 } } } };
    expect(() => parseConfig(withSearch(loose))).not.toThrow();
    expect(() => parseConfig(configYaml((doc: any) => (doc.profiles[1].pacing = loose.pacing)))).toThrow(/looser than google's own cadence/);
    expect(() => parseConfig(configYaml((doc: any) => (doc.profiles[0].pacing = { engines: { google: { min_interval_ms: 3000 } } })))).toThrow(/looser than google's/);
    expect(() => parseConfig(configYaml((doc: any) => (doc.profiles[0].pacing = { engines: { google: { jitter_ms: 1000 } } })))).toThrow(/looser than google's/);
    // Each part of "looser" alone: the gap with the upper gap kept, the hour, the day.
    expect(() => parseConfig(configYaml((doc: any) => (doc.profiles[0].pacing = { engines: { google: { min_interval_ms: 3000, jitter_ms: 5000 } } })))).toThrow(/looser than google's/);
    expect(() => parseConfig(configYaml((doc: any) => (doc.profiles[0].pacing = { engines: { google: { max_per_hour: 41 } } })))).toThrow(/looser than google's/);
    expect(() => parseConfig(configYaml((doc: any) => (doc.profiles[0].pacing = { engines: { google: { max_per_day: 301 } } })))).toThrow(/looser than google's/);
    expect(() => parseConfig(configYaml((doc: any) => (doc.profiles[1].pacing = { engines: { google: { max_per_hour: 20, min_interval_ms: 8000 } } })))).not.toThrow();
  });
});
