/**
 * Card L1c (worker three's rv16 on L1b): once pacing has let a request through, the wall gate reads the wall as it
 * stands then, not as the request peeked it before waiting. A wall another request met meanwhile refuses this one
 * (the second of two queued searches no longer walks into it), one resolved meanwhile does not, and only a request
 * that took the ladder's probe is a probe to the breaker. Each of the three routes, the episode route on a tapesearch
 * profile of the test's own. Nothing navigates: a request let through meets a browser with no page.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { wallGateAfterPacing } from "../src/challenge/recipe-wall.ts";
import { runFetch } from "../src/consumers/googlong/fetch-page.ts";
import { runEngine } from "../src/consumers/googlong/fetch.ts";
import { runEpisode } from "../src/consumers/googlong/episode.ts";
import type { EngineRecipe } from "../src/engines/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const HOUR = 3_600_000;
const SITE = "https://www.example.com/x";
const EPISODE = "https://www.tapesearch.com/episode/e/abcdef123";
let store: Store;
let registry: Registry;

beforeEach(() => {
  store = new Store(":memory:");
  registry = new Registry({
    config: parseConfig(configYaml((doc: any) => doc.profiles.push({ id: "tapesearch", class: "subs", cdp_port: 7743, domains: ["tapesearch.com"] }))),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
});

const raise = (profile: string, url: string) =>
  registry.raiseChallenge({ profile, kind: "captcha", url, title: "", reason: "a wall", during: "session" });

/** A profile that is up with a browser that has no page; `onWake` runs where the request waits (after its peek). */
function upAndPageless(onWake: () => void = () => {}) {
  const r = registry as unknown as { ensureAwake: () => Promise<void>; supervisor: () => unknown };
  r.ensureAwake = async () => onWake();
  r.supervisor = () => ({ browser: { contexts: () => { throw new Error("a test browser has no page"); } } });
}

describe("the gate after pacing (card L1c)", () => {
  it("lets a request with no wall through, not as a probe", () => {
    expect(wallGateAfterPacing(registry, "anon", SITE)).toEqual({ refused: null, probing: false });
  });

  it("refuses on a wall standing now, takes a due probe, and passes a wall resolved meanwhile, not as a probe", () => {
    const met = raise("anon", SITE);
    const fresh = wallGateAfterPacing(registry, "anon", SITE);
    expect(fresh.refused?.error).toMatchObject({ code: "challenge" });
    expect(fresh.refused!.error.retryAfterSec).toBeGreaterThan(3590);
    store.noteWallProbe(met.id, 0, new Date(Date.now() - 2 * HOUR));
    expect(wallGateAfterPacing(registry, "anon", SITE)).toEqual({ refused: null, probing: true, tried: registry.store.openChallenges("anon")[0]!.id });
    expect(registry.store.challenge(met.id)!.probes).toBe(1);
    registry.resolveChallengeAs(met.id, "auto");
    expect(wallGateAfterPacing(registry, "anon", SITE)).toEqual({ refused: null, probing: false });
  });

  it("keeps to its profile", () => {
    raise("nytimes", "https://www.nytimes.com/x");
    expect(wallGateAfterPacing(registry, "anon", "https://www.nytimes.com/x")).toEqual({ refused: null, probing: false });
  });
});

describe("a wall met by another request while this one waited (card L1c)", () => {
  it("refuses a fetch without navigating", async () => {
    upAndPageless(() => void raise("anon", SITE));
    const answer = (await runFetch(registry, { url: SITE })) as { error: { code: string; retryAfterSec: number } };
    expect(answer.error.code).toBe("challenge");
    expect(answer.error.retryAfterSec).toBeGreaterThan(3590);
  });

  it("refuses an engine request without navigating", async () => {
    const recipe = {
      id: "fixture",
      engine: "fixture",
      profile: "anon",
      describe: "a fixture engine",
      cadence: { minGapMs: 0, jitterMs: 0, perHour: 100, perDay: 100 },
      url: () => "https://www.example.com/search?q=x",
      parser: "(() => ({ sawContainer: true, results: [] }))()",
    } as unknown as EngineRecipe;
    upAndPageless(() => void raise("anon", SITE));
    const answer = (await runEngine(registry, recipe, { q: "x", page: 1, gl: null, hl: null, params: {} } as never)) as { error: { code: string } };
    expect(answer.error.code).toBe("challenge");
  });

  it("refuses an episode without navigating", async () => {
    upAndPageless(() => void raise("tapesearch", EPISODE));
    const answer = (await runEpisode(registry, { url: EPISODE })) as { error: { code: string } };
    expect(answer.error.code).toBe("challenge");
  });
});

describe("the episode route's probe (card L1c)", () => {
  it("leaves the ladder where it was when pacing refuses the probe", async () => {
    const met = raise("tapesearch", EPISODE);
    store.noteWallProbe(met.id, 0, new Date(Date.now() - 2 * HOUR));
    upAndPageless();
    const site = registry.domainPacer("tapesearch", EPISODE)!;
    for (let i = 0; i < 60; i += 1) site.record(Date.now() - 1000 * (60 - i));
    const answer = (await runEpisode(registry, { url: EPISODE })) as { error: { code: string } };
    expect(answer.error.code).toBe("rate_limited");
    expect(registry.store.challenge(met.id)!.probes).toBe(0);
  });
});
