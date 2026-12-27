/**
 * Not walking into a wall we already know is there.
 *
 * scholar.archive.org raised a bot check on 9 September 2026 and the daemon
 * walked into it for two days: every googlong attempt re-navigated into the
 * check, spent a navigation from that site's hourly share and from the profile
 * guard, and came back with the answer it could have given for free.
 *
 * The rule has a sharp edge on the other side. A clean top-level navigation is
 * how a challenge gets *resolved*, so the refusal covers consumer and session
 * traffic and must never cover the owner's own live view or via read —
 * those are exactly how a person clears it. A gate that locked the owner
 * out of fixing the wall would be worse than the wall.
 *
 * Session grants were already refused for a walled site before this — see
 * "refusing a grant" in sessions.test.ts — so what was missing, and what is
 * here, is the consumer path.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { pendingChallengeFor } from "../src/challenge/pending.ts";
import { runEngine } from "../src/consumers/googlong/fetch.ts";
import { fetchVia } from "../src/via/fetch.ts";
import type { EngineRecipe } from "../src/engines/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

let registry: Registry;

const WALLED = "https://www.example.com/search?q=x";

/** A recipe pointed at the walled site. It is never run; that is the point. */
const recipe = {
  id: "fixture",
  engine: "fixture",
  profile: "anon",
  describe: "a fixture engine on a walled site",
  cadence: { minGapMs: 0, jitterMs: 0, perHour: 100, perDay: 100 },
  url: () => WALLED,
  parser: "(() => ({ sawContainer: true, results: [] }))()",
} as unknown as EngineRecipe;

const ask = { q: "x", page: 1, gl: null, hl: null, params: {} } as never;

function raiseWall(url = WALLED) {
  registry.raiseChallenge({
    profile: "anon",
    kind: "captcha",
    url,
    title: "Verify",
    reason: "a bot check outside a login form",
    during: "session",
  });
}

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

describe("which challenge blocks which URL", () => {
  it("blocks the site it was raised on, subdomains included", () => {
    raiseWall("https://www.example.com/verify");
    expect(pendingChallengeFor(registry, "anon", "https://api.example.com/x")).not.toBeNull();
  });

  it("leaves every other site alone", () => {
    raiseWall("https://www.example.com/verify");
    expect(pendingChallengeFor(registry, "anon", "https://elsewhere.example.org/x")).toBeNull();
  });

  it("blocks everything when the challenge names no page of its own", () => {
    raiseWall("");
    expect(pendingChallengeFor(registry, "anon", "https://anything.example.org/")).not.toBeNull();
  });

  it("stops blocking once the challenge is resolved", () => {
    const challenge = registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: WALLED,
      title: "Verify",
      reason: "a bot check",
      during: "session",
    });
    expect(pendingChallengeFor(registry, "anon", WALLED)).not.toBeNull();
    registry.resolveChallengeAs(challenge.id, "human");
    expect(pendingChallengeFor(registry, "anon", WALLED)).toBeNull();
  });
});

describe("a consumer asking for a walled site", () => {
  /**
   * There is no supervisor and no browser in this test, on purpose. The
   * refusal happens before either is reached, which is what "refused without
   * navigating" means: there is nothing here that could navigate.
   */
  it("is refused without a navigation, and told when to come back", async () => {
    raiseWall();
    const envelope = (await runEngine(registry, recipe, ask)) as {
      ok: boolean;
      error: { code: string; message: string; retryAfterSec: number };
    };

    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("challenge");
    // Card L1: the first rung of the ladder, an hour from the wall, less the moment since it was met.
    expect(envelope.error.retryAfterSec).toBeGreaterThan(3590);
    expect(envelope.error.retryAfterSec).toBeLessThanOrEqual(3600);
    expect(envelope.error.message).toContain("example.com");

    // Nothing was counted, because nothing was asked of the site.
    expect(registry.pacer("anon").navigationsThisHour).toBe(0);
    expect(registry.domainPacer("anon", WALLED)!.navigationsThisHour).toBe(0);
    expect(registry.status().profiles[0]!.navigations_today).toBe(0);
  });

  it("says the profile is not running when there is no wall, so the order is the only difference", async () => {
    const envelope = (await runEngine(registry, recipe, ask)) as {
      ok: boolean;
      error: { code: string };
    };
    expect(envelope.error.code).toBe("upstream");
  });

  it("is still refused for a different site on the same profile only if that site is walled", async () => {
    raiseWall("https://somewhere.else.example/verify");
    const envelope = (await runEngine(registry, recipe, ask)) as { error: { code: string } };
    // example.com is not the walled site, so the wall is not the reason.
    expect(envelope.error.code).toBe("upstream");
  });
});

describe("a refusal that expires, so retryAfterSec is not a lie", () => {
  /**
   * A refusal that never lifted would strand the profile. `anon` has no
   * keep-alive, so consumer traffic is the only traffic it gets; if consumers
   * were refused forever, nothing would ever navigate cleanly enough to
   * resolve the challenge and a transient wall would become permanent.
   */
  it("lets one request through once the window has passed", () => {
    const challenge = registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: WALLED,
      title: "Verify",
      reason: "a bot check",
      during: "session",
    });

    expect(registry.takeWallProbe(challenge).take).toBe(false);
    const later = Date.now() + 3_601_000;
    expect(registry.takeWallProbe(challenge, later).take).toBe(true);
  });

  it("closes the window again behind that one request", () => {
    const challenge = registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: WALLED,
      title: "Verify",
      reason: "a bot check",
      during: "session",
    });

    const later = Date.now() + 3_601_000;
    expect(registry.takeWallProbe(challenge, later).take).toBe(true);
    // The probe restarts the clock; the next request waits its turn. Without
    // this the wall would be re-entered on every request after the first
    // window, which is the behaviour this whole gate exists to stop.
    const row = () => registry.store.challenge(challenge.id)!;
    expect(registry.takeWallProbe(row(), later + 1000).take).toBe(false);
    expect(registry.takeWallProbe(row(), later + 21_601_000).take).toBe(true);
  });
});

describe("the owner's own way in, which must stay open", () => {
  /**
   * A via read of the walled site is how a person gets to the check and
   * answers it. If this ever starts returning a challenge refusal, the daemon
   * has locked the owner out of fixing the thing only they can fix.
   */
  it("does not refuse a via read of a walled site", async () => {
    raiseWall();
    const result = await fetchVia(registry, registry.anon, WALLED, {
      daemonAddress: "127.0.0.1",
    });

    // The anon profile has no browser in this test, so the honest answer is
    // "not running" — what matters is that it is not "there is a wall here".
    expect(result.kind).toBe("unavailable");
    const reason = "reason" in result ? result.reason : "";
    expect(reason).not.toMatch(/captcha|not asking again/i);
  });

  it("keeps the challenge open and resolvable while it is being refused to consumers", async () => {
    const challenge = registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: WALLED,
      title: "Verify",
      reason: "a bot check",
      during: "session",
    });
    await runEngine(registry, recipe, ask);

    // The refusal changed nothing about the challenge; a person can still
    // clear it, and clearing it is what lets the consumer back in.
    expect(registry.store.openChallenges("anon")).toHaveLength(1);
    registry.resolveChallengeAs(challenge.id, "human");
    expect(pendingChallengeFor(registry, "anon", WALLED)).toBeNull();
  });
});

/**
 * What a probe costs the breaker, which before this was the same as what
 * running into a wall costs it.
 *
 * The arithmetic that made it matter: one probe per fifteen minutes is four an
 * hour, or two per rolling half hour, against a breaker that trips at three in
 * thirty minutes. A standing wall therefore sat permanently one interstitial
 * below tripping, leaving headroom of exactly one for every other site on the
 * profile. Nobody chose that; it fell out of two numbers — a probe window and
 * a breaker threshold — that had never been considered together.
 */
describe("what the breaker hears about a wall", () => {
  it("counts running into one", () => {
    registry.recordInterstitial({
      profile: "anon",
      kind: "captcha",
      url: WALLED,
      reason: "a bot check",
    });
    expect(registry.breaker("anon").countInWindow()).toBe(1);
  });

  it("does not count going back to look at the same one", () => {
    registry.recordInterstitial({ profile: "anon", kind: "captcha", url: WALLED, reason: "a bot check" });
    for (let i = 0; i < 5; i++) {
      registry.recordInterstitial({
        profile: "anon",
        kind: "captcha",
        url: WALLED,
        reason: "still there",
        probe: true,
      });
    }
    // Five more sightings of one standing wall, and the breaker heard once.
    expect(registry.breaker("anon").countInWindow()).toBe(1);
    expect(registry.breakerState("anon").state).toBe("closed");
  });

  /**
   * The narrow version of the rule, and why it is narrow. "One open challenge,
   * one interstitial" would have been simpler and would have meant the breaker
   * could no longer trip on a single site at all — only on three different
   * ones. Three /sorry/ pages from Google in ten minutes is a site saying three
   * times that this address looks like a robot, which is the case the breaker
   * was built for.
   */
  it("still trips when one site keeps saying no of its own accord", () => {
    const trips = registry.profile("anon")!.breaker.trip_after;
    for (let i = 0; i < trips; i++) {
      registry.recordInterstitial({
        profile: "anon",
        kind: "rate_limit",
        url: `https://www.google.com/sorry/index?n=${i}`,
        reason: "a /sorry/ page",
      });
    }
    expect(registry.breakerState("anon").state).toBe("open");
  });
});
