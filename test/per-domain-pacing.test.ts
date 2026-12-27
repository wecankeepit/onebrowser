/**
 * The per-site limiter, M16.
 *
 * Three levers pace a navigation and the slowest decides: the recipe's measured
 * cadence, the site's own limiter, and the profile's runaway guard. This file
 * is about the middle one, which is the only one a site can observe.
 *
 * The shape it replaces: one ceiling of forty an hour across the totality of
 * non-Google domains. That was invisible to any single site — nothing stopped a
 * loop against one small site except a budget shared with everything else — and
 * it metered the owner's own reading, four to seven seconds a page, which is
 * what kept a reading proxy from being able to become a browsing proxy.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { acquireAll, PacedError } from "../src/policy/pacing.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

let registry: Registry;

beforeEach(() => {
  registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
});

/** How the fetchers ask: every lever that applies to this URL, slowest wins. */
const levers = (url: string) => registry.leversFor("anon", url);

describe("what counts as one site", () => {
  it("is the registrable domain, the same thing the resolver means by it", () => {
    const a = registry.domainPacer("anon", "https://www.nytimes.com/a");
    const b = registry.domainPacer("anon", "https://cooking.nytimes.com/b");
    expect(a).toBe(b);
  });

  it("is a different site for a different registrable domain", () => {
    expect(registry.domainPacer("anon", "https://a.example.com/")).not.toBe(
      registry.domainPacer("anon", "https://b.example.org/"),
    );
  });

  it("is nothing at all for a URL with no site to be polite to", () => {
    expect(registry.domainPacer("anon", "about:blank")).toBeNull();
    expect(registry.domainPacer("anon", "")).toBeNull();
  });

  /**
   * The daemon's own origin stays exempt. The navigation watch drops the idle
   * page before it reaches the counter — but pacing exists to keep the daemon
   * from looking like a robot to a *site*, and loopback is not a site, so the
   * rule is stated here too. The last time it was not, a page refreshing itself
   * every ten seconds burned every profile's day in about seven minutes.
   */
  it("is nothing for the daemon's own origin, or any bare address", () => {
    for (const url of [
      "http://127.0.0.1:7700/ui/idle?profile=anon",
      "http://[::1]:7700/ui/",
      "http://100.64.0.1:7700/via/",
    ]) {
      expect(registry.domainPacer("anon", url), url).toBeNull();
    }
  });

  it("counts nothing against a site for a navigation to the daemon", () => {
    registry.recordNavigation("anon", "http://127.0.0.1:7700/ui/idle?profile=anon");
    expect(registry.status().profiles[0]!.pacing.sites_this_hour).toBe(0);
    expect(registry.status().profiles[0]!.pacing.site_next_allowed_at).toBeNull();
  });
});

describe("refusing early rather than queueing", () => {
  it("refuses when the site's gap is further off than the caller will wait", async () => {
    await acquireAll(levers("https://www.example.com/one"), 3_000);
    // The gap is 2 s and the caller will hold for 1 s: an answer now beats a
    // request that hangs, which is contract section 3.
    await expect(acquireAll(levers("https://www.example.com/two"), 1_000)).rejects.toBeInstanceOf(PacedError);
  });

  it("names the site in the refusal, not the profile", async () => {
    await acquireAll(levers("https://www.example.com/one"), 3_000);
    await expect(acquireAll(levers("https://www.example.com/two"), 0)).rejects.toMatchObject({
      lever: "example.com",
    });
  });

  it("refuses on the site's hourly cap once the hour is spent", async () => {
    const site = registry.domainPacer("anon", "https://www.example.com/")!;
    const max = registry.profile("anon")!.pacing.per_domain.max_per_hour;
    const now = Date.now();
    for (let i = 0; i < max; i++) site.record(now - i * 10);

    await expect(acquireAll(levers("https://www.example.com/x"), 3_000)).rejects.toBeInstanceOf(PacedError);
  });

  it("reserves nothing when it refuses", async () => {
    const profile = registry.pacer("anon");
    await acquireAll(levers("https://www.example.com/one"), 3_000);
    await expect(acquireAll(levers("https://www.example.com/two"), 0)).rejects.toBeInstanceOf(PacedError);
    // A request that was refused must not have advanced anybody's clock: the
    // profile's guard is still where it was.
    expect(profile.nextAllowedAtIso()).toBeNull();
  });
});

describe("one site being throttled says nothing about another", () => {
  it("lets a second site through while the first is over its hourly cap", async () => {
    const busy = registry.domainPacer("anon", "https://www.busy.example/")!;
    const max = registry.profile("anon")!.pacing.per_domain.max_per_hour;
    const now = Date.now();
    for (let i = 0; i < max; i++) busy.record(now - i * 10);

    await expect(acquireAll(levers("https://www.busy.example/x"), 3_000)).rejects.toBeInstanceOf(PacedError);
    expect(await acquireAll(levers("https://www.quiet.example/y"), 3_000)).toBe(0);
  });

  it("does not make a second site wait out the first site's gap", async () => {
    await acquireAll(levers("https://www.first.example/a"), 3_000);
    // No wait at all: the gap belongs to first.example, and the profile's
    // guard has no interval of its own any more.
    expect(await acquireAll(levers("https://www.second.example/b"), 3_000)).toBe(0);
  });
});

describe("whoever caused the navigation", () => {
  /**
   * The limiter is only worth having if everything is counted by it. A site
   * cannot tell an owner's reading from a consumer's fetch, so neither can
   * this.
   */
  it("counts an operator via read and a consumer request against one site", () => {
    registry.recordNavigation("anon", "https://www.example.com/read");
    registry.recordNavigation("anon", "https://www.example.com/fetched");
    expect(registry.domainPacer("anon", "https://example.com/")!.navigationsThisHour).toBe(2);
  });

  it("counts a navigation against the site and the profile both", () => {
    registry.recordNavigation("anon", "https://www.example.com/read");
    expect(registry.pacer("anon").navigationsThisHour).toBe(1);
    expect(registry.domainPacer("anon", "https://example.com/")!.navigationsThisHour).toBe(1);
  });
});

describe("the profile's ceiling, which is now a runaway guard", () => {
  it("does not space a navigation at all", () => {
    registry.recordNavigation("anon", "https://www.example.com/a");
    expect(registry.pacer("anon").nextAllowedAtIso()).toBeNull();
  });

  it("still trips, at its own number", async () => {
    const profile = registry.pacer("anon");
    const max = registry.profile("anon")!.pacing.max_per_hour;
    const now = Date.now();
    for (let i = 0; i < max; i++) profile.record(now - i * 10);

    // A fresh site, so the only lever that can refuse is the guard.
    await expect(acquireAll(levers("https://www.untouched.example/"), 3_000)).rejects.toMatchObject({
      lever: "anon",
    });
  });
});

describe("the status document", () => {
  it("reports the effective per-domain numbers rather than making them be derived", () => {
    expect(registry.status().profiles[0]!.pacing.per_domain).toEqual({
      min_interval_ms: 2000,
      max_per_hour: 60,
      max_per_day: 400,
    });
  });

  it("says how many sites the profile has touched this hour", () => {
    registry.recordNavigation("anon", "https://www.a.example/1");
    registry.recordNavigation("anon", "https://www.a.example/2");
    registry.recordNavigation("anon", "https://www.b.example/1");
    expect(registry.status().profiles[0]!.pacing.sites_this_hour).toBe(2);
  });
});

describe("a reloaded config", () => {
  it("keeps each site's history and moves its limits across", () => {
    registry.recordNavigation("anon", "https://www.example.com/a");
    const before = registry.domainPacer("anon", "https://www.example.com/")!;

    registry.updateConfig(
      parseConfig(configYaml((doc) => (doc.defaults.pacing.per_domain.max_per_hour = 7))),
    );

    const after = registry.domainPacer("anon", "https://www.example.com/")!;
    expect(after).toBe(before);
    expect(after.navigationsThisHour).toBe(1);
    expect(registry.status().profiles[0]!.pacing.per_domain.max_per_hour).toBe(7);
  });

  it("keeps an engine's history too, which pruning on the whole key used to throw away", () => {
    const engine = registry.enginePacer("anon", "google", {
      min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300,
    });
    engine.record();

    registry.updateConfig(parseConfig(configYaml()));

    expect(registry.enginePacer("anon", "google", {
      min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300,
    }).navigationsThisHour).toBe(1);
  });

  it("drops the sites of a profile that is gone", () => {
    registry.recordNavigation("nytimes", "https://www.nytimes.com/a");
    expect(registry.domainPacer("nytimes", "https://www.nytimes.com/")!.navigationsThisHour).toBe(1);

    registry.updateConfig(parseConfig(configYaml((doc) => doc.profiles.splice(1, 1))));

    // Gone with the profile, rather than left behind holding an hour of history
    // for a profile that no longer exists.
    expect(registry.domainPacer("nytimes", "https://www.nytimes.com/")).toBeNull();
  });
});

/**
 * The lever that had never counted anything.
 *
 * `recordNavigation` is driven by the watch, which sees a URL and cannot know
 * which recipe asked for it, so it records the profile pacer and the site
 * pacer and stops. Every engine lever — the google recipe's forty an hour,
 * ia_scholar's twenty, §4.8 `fetch`'s twelve and its four scrolling ones — was
 * reserved by `acquireAll` and then never recorded, so its history stayed empty
 * and its hourly and daily caps could not be reached. The gap and the jitter
 * worked, because those come from `reserve`. The caps were decorative.
 *
 * Found on 13 September 2026 from the daemon's own pacer history: after four
 * hundred searches there was no `anon:google` row in it at all.
 */
describe("counting the levers no watch can count", () => {
  const cadence = { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 40, max_per_day: 300 };
  const url = "https://www.google.com/search?q=x";

  it("records the engine's slot and leaves the other two to the watch", () => {
    const levers = registry.leversFor("anon", url, { id: "google", pacing: cadence });
    registry.recordEngineSlots("anon", url, levers);

    expect(registry.enginePacer("anon", "google", cadence).navigationsThisHour).toBe(1);
    // These two are the watch's, and double-counting them would halve both.
    expect(registry.pacer("anon").navigationsThisHour).toBe(0);
    expect(registry.domainPacer("anon", url)!.navigationsThisHour).toBe(0);

    registry.recordNavigation("anon", url);
    expect(registry.pacer("anon").navigationsThisHour).toBe(1);
    expect(registry.domainPacer("anon", url)!.navigationsThisHour).toBe(1);
    expect(registry.enginePacer("anon", "google", cadence).navigationsThisHour).toBe(1);
  });

  it("makes the recipe's hourly cap reachable, which is the whole defect", () => {
    const levers = registry.leversFor("anon", url, { id: "google", pacing: cadence });
    for (let i = 0; i < cadence.max_per_hour; i += 1) registry.recordEngineSlots("anon", url, levers);
    expect(registry.enginePacer("anon", "google", cadence).navigationsThisHour).toBe(cadence.max_per_hour);
  });

  /**
   * Written as "which are already counted" rather than "which to count", so a
   * lever added later is counted by default. The failure being fixed here is a
   * lever nobody remembered to count.
   */
  it("counts a lever it has never seen before", () => {
    const extra = registry.enginePacer("anon", "fetch:scroll", cadence);
    const levers = [
      { pacer: extra, label: "fetch scrolling" },
      ...registry.leversFor("anon", url, { id: "fetch", pacing: cadence }),
    ];
    registry.recordEngineSlots("anon", url, levers);
    expect(extra.navigationsThisHour).toBe(1);
    expect(registry.enginePacer("anon", "fetch", cadence).navigationsThisHour).toBe(1);
  });

  it("survives a url with no site to be polite to", () => {
    const levers = registry.leversFor("anon", "about:blank", { id: "google", pacing: cadence });
    expect(() => registry.recordEngineSlots("anon", "about:blank", levers)).not.toThrow();
    expect(registry.enginePacer("anon", "google", cadence).navigationsThisHour).toBe(1);
  });
});
