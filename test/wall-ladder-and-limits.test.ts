import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { runEngine } from "../src/consumers/googlong/fetch.ts";
import { runFetch } from "../src/consumers/googlong/fetch-page.ts";
import { FETCH_CADENCE, SCROLL_CADENCE } from "../src/consumers/googlong/fetch-page.ts";
import { WALL_LADDER_SEC, WALL_OWNER_SEC, wallState } from "../src/challenge/ladder.ts";
import type { EngineRecipe } from "../src/engines/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const WALLED = "https://www.example.com/search?q=x";
const HOUR = 3_600_000;
let store: Store;
let registry: Registry;

function registryOn(on: Store, mutate: (doc: any) => void = () => {}): Registry {
  return new Registry({
    config: parseConfig(configYaml(mutate)),
    store: on,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

function wall() {
  return registry.raiseChallenge({ profile: "anon", kind: "captcha", url: WALLED, title: "Verify", reason: "a bot check", during: "session" });
}

const row = (id: string) => registry.store.challenge(id)!;

beforeEach(() => {
  store = new Store(":memory:");
  registry = registryOn(store);
});

describe("the wall's ladder (card L1)", () => {
  it("lets one probe through an hour after the wall, one six hours after that, then none until he looks", () => {
    const met = wall();
    const t0 = new Date(met.detected_at).getTime();
    const first = registry.takeWallProbe(row(met.id), t0 + 1000);
    expect(first).toMatchObject({ take: false, ownerMustLook: false });
    expect((first as { retryAfterSec: number }).retryAfterSec).toBe(3599);
    expect(registry.takeWallProbe(row(met.id), t0 + HOUR).take).toBe(true);
    expect(row(met.id).probes).toBe(1);
    const second = registry.takeWallProbe(row(met.id), t0 + HOUR + 1000);
    expect((second as { retryAfterSec: number }).retryAfterSec).toBe(21_599);
    expect(registry.takeWallProbe(row(met.id), t0 + 7 * HOUR).take).toBe(true);
    const third = registry.takeWallProbe(row(met.id), t0 + 1000 * HOUR);
    expect(third).toEqual({ take: false, retryAfterSec: WALL_OWNER_SEC, ownerMustLook: true });
  });

  it("is kept on the row: a registry made again on the same store stands where the last one left it", () => {
    const met = wall();
    const t0 = new Date(met.detected_at).getTime();
    registry.takeWallProbe(row(met.id), t0 + HOUR);
    registry = registryOn(store);
    const after = registry.takeWallProbe(row(met.id), t0 + HOUR + 1000);
    expect(after).toMatchObject({ take: false });
    expect((after as { retryAfterSec: number }).retryAfterSec).toBe(21_599);
  });

  it("counts his own acknowledgement only: the daemon's neither lets a probe through nor starts the ladder again", () => {
    const met = wall();
    // Both probes spent a moment ago (the owner's press below is stamped with the real time).
    store.noteWallProbe(met.id, WALL_LADDER_SEC.length, new Date(Date.now() - 1000));
    // What #acknowledgeOneOff and the maintenance sweep do: acknowledged_at only.
    registry.store.acknowledgeChallenge(met.id, new Date());
    expect(registry.takeWallProbe(row(met.id), Date.now() + 1000)).toMatchObject({ take: false, ownerMustLook: true });
    // The owner's press: one probe at once, then the ladder from its first hour.
    expect(registry.acknowledgeAttention(met.id)).toBe(true);
    const lookedAt = new Date(row(met.id).looked_at!).getTime();
    expect(registry.takeWallProbe(row(met.id), lookedAt + 1).take).toBe(true);
    expect(row(met.id).probes).toBe(0);
    const again = registry.takeWallProbe(row(met.id), lookedAt + 1001);
    expect(again).toMatchObject({ take: false, ownerMustLook: false });
    expect((again as { retryAfterSec: number }).retryAfterSec).toBe(3599);
  });

  it("answers a consumer at the third stage with a day and words saying the owner must look, touching nothing", async () => {
    const met = wall();
    store.noteWallProbe(met.id, WALL_LADDER_SEC.length, new Date());
    const recipe = {
      id: "fixture",
      engine: "fixture",
      profile: "anon",
      describe: "a fixture engine on a walled site",
      cadence: { minGapMs: 0, jitterMs: 0, perHour: 100, perDay: 100 },
      url: () => WALLED,
      parser: "(() => ({ sawContainer: true, results: [] }))()",
    } as unknown as EngineRecipe;
    const envelope = (await runEngine(registry, recipe, { q: "x", page: 1, gl: null, hl: null, params: {} } as never)) as {
      error: { code: string; message: string; retryAfterSec: number };
    };
    expect(envelope.error).toMatchObject({ code: "challenge", retryAfterSec: 86_400 });
    expect(envelope.error.message).toMatch(/not asked again until the owner looks at it/);
    expect(row(met.id).probes).toBe(WALL_LADDER_SEC.length);
  });

  it("refuses a fetch of a walled site by the ladder's seconds, then by the owner's day, touching nothing", async () => {
    const met = wall();
    const refused = (await runFetch(registry, { url: WALLED })) as { error: { code: string; message: string; retryAfterSec: number } };
    expect(refused.error.code).toBe("challenge");
    expect(refused.error.retryAfterSec).toBeGreaterThan(3590);
    store.noteWallProbe(met.id, WALL_LADDER_SEC.length, new Date());
    const owner = (await runFetch(registry, { url: WALLED })) as { error: { code: string; message: string; retryAfterSec: number } };
    expect(owner.error).toMatchObject({ code: "challenge", retryAfterSec: 86_400 });
    expect(owner.error.message).toMatch(/until the owner looks at it/);
  });

  it("reads a row with no ladder columns as a wall just met", () => {
    const t0 = Date.parse("2026-11-25T12:00:00Z");
    expect(wallState({ detected_at: new Date(t0).toISOString() }, t0 + HOUR - 1)).toMatchObject({ take: false });
    expect(wallState({ detected_at: new Date(t0).toISOString() }, t0 + HOUR).take).toBe(true);
  });
});

describe("a recipe's cadence on one profile (card L1)", () => {
  const google = { min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300 };
  const withOverride = (doc: any) => {
    doc.profiles[1].pacing = { engines: { google: { min_interval_ms: 5000, max_per_hour: 2 } } };
  };

  it("takes the profile's figures over the recipe's there, and nowhere else", () => {
    registry = registryOn(store, withOverride);
    const own = registry.enginePacer("nytimes", "google", google);
    const anon = registry.enginePacer("anon", "google", google);
    const now = Date.now();
    own.record(now);
    anon.record(now);
    expect(own.nextAllowedAt(now) - now).toBe(5000);
    expect(anon.nextAllowedAt(now) - now).toBe(4000);
    own.record(now + 6000);
    anon.record(now + 6000);
    // Two an hour on its own profile: the third waits for the first to leave the hour; anon's forty do not.
    expect(own.nextAllowedAt(now + 12_000)).toBeGreaterThanOrEqual(now + HOUR);
    expect(anon.nextAllowedAt(now + 12_000)).toBeLessThanOrEqual(now + 12_000);
  });

  it("moves an existing pacer when a reload changes the override", () => {
    registry = registryOn(store);
    const own = registry.enginePacer("nytimes", "google", google);
    registry.updateConfig(parseConfig(configYaml(withOverride)));
    const now = Date.now();
    own.record(now);
    expect(own.nextAllowedAt(now) - now).toBe(5000);
    own.record(now + 6000);
    expect(own.nextAllowedAt(now + 12_000)).toBeGreaterThanOrEqual(now + HOUR);
  });

  it("refuses an engine no recipe has, by name, and the key on the daemon's defaults", () => {
    expect(() => parseConfig(configYaml((doc) => (doc.profiles[1].pacing = { engines: { gooogle: { max_per_hour: 1 } } })))).toThrow(
      /"gooogle" is no engine of this daemon's/,
    );
    expect(() => parseConfig(configYaml((doc) => (doc.defaults.pacing.engines = { google: { max_per_hour: 1 } })))).toThrow();
  });
});

describe("fetch's own figures (card L1)", () => {
  it("is a 3 s gap, 120 an hour and 600 a day, of which 20 an hour and 200 a day may scroll", () => {
    expect(FETCH_CADENCE).toEqual({ min_interval_ms: 3000, jitter_ms: 0, max_per_hour: 120, max_per_day: 600 });
    expect(SCROLL_CADENCE).toEqual({ min_interval_ms: 0, jitter_ms: 0, max_per_hour: 20, max_per_day: 200 });
  });
});
