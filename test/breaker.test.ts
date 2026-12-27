import { describe, expect, it } from "vitest";
import { Breaker } from "../src/policy/breaker.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const config = (over: Partial<{ trip_after: number; within_minutes: number; cooldown_minutes: number }> = {}) => ({
  trip_after: 3,
  within_minutes: 30,
  cooldown_minutes: 180,
  ...over,
});

describe("a closed breaker", () => {
  it("starts closed and says so", () => {
    expect(new Breaker(config()).status()).toEqual({ state: "closed", until: null });
  });

  it("tolerates fewer interstitials than the limit", () => {
    const breaker = new Breaker(config());
    expect(breaker.record()).toBeNull();
    expect(breaker.record()).toBeNull();
    expect(breaker.status().state).toBe("closed");
  });

  it("forgets interstitials that fall out of the window", () => {
    const now = Date.now();
    const breaker = new Breaker(config({ within_minutes: 10 }));
    breaker.record(now - 20 * 60_000);
    breaker.record(now - 15 * 60_000);
    expect(breaker.record(now)).toBeNull();
    expect(breaker.countInWindow(now)).toBe(1);
  });
});

describe("tripping", () => {
  it("opens on the interstitial that reaches the limit, and only announces it once", () => {
    const now = Date.now();
    const breaker = new Breaker(config({ trip_after: 3, cooldown_minutes: 180 }));
    expect(breaker.record(now)).toBeNull();
    expect(breaker.record(now)).toBeNull();
    expect(breaker.record(now)).toBe("tripped");
    // Later interstitials do not re-announce a breaker that is already open.
    expect(breaker.record(now)).toBeNull();

    const status = breaker.status(now);
    expect(status.state).toBe("open");
    expect(new Date(status.until!).getTime()).toBe(now + 180 * 60_000);
  });

  it("stays open for the whole cooldown and closes itself after it", () => {
    const now = Date.now();
    const breaker = new Breaker(config({ trip_after: 1, cooldown_minutes: 60 }));
    breaker.record(now);

    expect(breaker.isOpen(now + 59 * 60_000)).toBe(true);
    expect(breaker.closeIfElapsed(now + 59 * 60_000)).toBeNull();

    expect(breaker.closeIfElapsed(now + 61 * 60_000)).toBe("closed");
    expect(breaker.status(now + 61 * 60_000).state).toBe("closed");
    expect(breaker.closeIfElapsed(now + 62 * 60_000)).toBeNull();
  });
});

describe("closing early", () => {
  it("clears the window too, so it does not reopen on stale counts", () => {
    const now = Date.now();
    const breaker = new Breaker(config({ trip_after: 3 }));
    for (let i = 0; i < 3; i++) breaker.record(now);
    expect(breaker.close(now)).toBe("closed");
    expect(breaker.countInWindow(now)).toBe(0);

    // Three fresh interstitials are needed again, not one.
    expect(breaker.record(now)).toBeNull();
    expect(breaker.record(now)).toBeNull();
    expect(breaker.record(now)).toBe("tripped");
  });

  it("does nothing when the breaker is already closed", () => {
    expect(new Breaker(config()).close()).toBeNull();
  });
});

describe("config changes", () => {
  it("takes new limits without losing its history", () => {
    const now = Date.now();
    const breaker = new Breaker(config({ trip_after: 5 }));
    breaker.record(now);
    breaker.record(now);
    breaker.update(config({ trip_after: 3 }));
    expect(breaker.record(now)).toBe("tripped");
  });
});

/**
 * Opening the live view on a wall must not trip the breaker, 16 September 2026.
 *
 * The owner opened the live view on `anon`'s Condé Nast captcha. The
 * challenge's tab was gone, so the live view navigated back to the challenge
 * URL — deliberately, because showing them the wall is the whole purpose of
 * opening that view. The navigation watch saw a captcha page and recorded an
 * interstitial; three of those in half an hour tripped the breaker, and `anon`
 * was **reset and rested for three hours because somebody looked at a wall they
 * were trying to clear.** `anon` serves googlong, so the cost was every
 * consumer request for three hours.
 *
 * The same shape as the focus guard taking the keyboard back while the owner
 * typed a password: a mechanism built to protect the daemon from itself, firing
 * against the person trying to help it.
 *
 * `recordInterstitial` already had the concept — its `probe` flag is for "the
 * daemon checking on a wall it already knew about", and its comment says the
 * caller is the one who knows. The trouble is that the caller that *knows* (the
 * live view) and the caller that *sees* (the watch) are different objects. So
 * the live view announces the navigation first.
 */
describe("a wall the daemon went back to look at on purpose", () => {
  function registryFor(): Registry {
    return new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
  }

  const wall = (registry: Registry, url: string) =>
    registry.recordInterstitial({
      profile: "anon",
      kind: "captcha",
      url,
      reason: "a bot check",
      during: "session",
    });

  it("does not feed the breaker when the navigation was announced", () => {
    const registry = registryFor();
    for (let i = 0; i < 5; i += 1) {
      registry.noteProbeNavigation("anon", "https://id.condenast.com/oidc/auth");
      expect(wall(registry, "https://id.condenast.com/oidc/auth").tripped).toBe(false);
    }
    expect(registry.breaker("anon").status().state).toBe("closed");
  });

  /**
   * And the challenge page that rewrites its own URL is still the same wall.
   * Cloudflare hangs a fresh token on every reload — the shape that produced
   * fifteen notifications in six minutes on tapesearch — so the match is by
   * registrable domain, exactly as `openWallFor` is.
   */
  it("covers the same site when the challenge rewrites its URL", () => {
    const registry = registryFor();
    registry.noteProbeNavigation("anon", "https://id.condenast.com/oidc/auth");
    expect(wall(registry, "https://id.condenast.com/oidc/auth?__cf_chl_rt_tk=abc").tripped).toBe(
      false,
    );
    expect(registry.breaker("anon").status().state).toBe("closed");
  });

  /**
   * The other direction, which is what keeps this from being a hole. Three
   * walls the daemon genuinely ran into still trip it — that is the case the
   * breaker was built for and nothing here may soften it.
   */
  it("still trips on walls nobody announced", () => {
    const registry = registryFor();
    expect(wall(registry, "https://a.example/one").tripped).toBe(false);
    expect(wall(registry, "https://b.example/two").tripped).toBe(false);
    expect(wall(registry, "https://c.example/three").tripped).toBe(true);
  });

  /**
   * An announcement covers **one** navigation's worth of time and one site, not
   * a standing exemption. A different site seen during the window is a wall the
   * daemon ran into, and it counts.
   */
  it("does not excuse a different site seen in the same window", () => {
    const registry = registryFor();
    registry.noteProbeNavigation("anon", "https://id.condenast.com/oidc/auth");
    expect(wall(registry, "https://a.example/one").tripped).toBe(false);
    expect(wall(registry, "https://b.example/two").tripped).toBe(false);
    expect(wall(registry, "https://c.example/three").tripped).toBe(true);
  });

  /** And it expires, so a view opened once cannot excuse a wall an hour later. */
  it("expires", () => {
    const registry = registryFor();
    registry.noteProbeNavigation("anon", "https://id.condenast.com/oidc/auth", -1);
    expect(wall(registry, "https://id.condenast.com/oidc/auth").tripped).toBe(false);
    expect(wall(registry, "https://id.condenast.com/oidc/auth").tripped).toBe(false);
    expect(wall(registry, "https://id.condenast.com/oidc/auth").tripped).toBe(true);
  });

  /** And it is per profile: announcing on one does not cover another. */
  it("does not leak across profiles", () => {
    const registry = registryFor();
    registry.noteProbeNavigation("nytimes", "https://id.condenast.com/oidc/auth");
    expect(wall(registry, "https://id.condenast.com/oidc/auth").tripped).toBe(false);
    expect(wall(registry, "https://id.condenast.com/oidc/auth").tripped).toBe(false);
    expect(wall(registry, "https://id.condenast.com/oidc/auth").tripped).toBe(true);
  });
});
