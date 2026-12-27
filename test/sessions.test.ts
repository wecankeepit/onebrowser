import { describe, expect, it, beforeEach } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { grantSession, closeSession, sessionUrls } from "../src/api/sessions.ts";
import { SessionRegistry, VIOLATION_LIMIT } from "../src/sessions/index.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const ADDRESS = { bindAddress: "100.101.102.103", port: 7700 };
const CALLER = "100.101.102.150";

let registry: Registry;

function running(profile: string) {
  registry.attach({
    profile: registry.profile(profile),
    state: "running",
    pid: 1,
    memMb: 1,
    browser: { isConnected: () => true },
    crashLooped: false,
    on() {},
  } as unknown as ChromeSupervisor);
}

beforeEach(() => {
  registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: ADDRESS.bindAddress,
    port: ADDRESS.port,
      quietFile: TEST_QUIET_FILE,
  });
  running("anon");
  running("nytimes");
});

const grant = (url: string, profile?: string) =>
  grantSession(registry, { url, profile, caller: CALLER }, ADDRESS);

describe("granting a session", () => {
  it("resolves the profile and hands back a URL pointing at the proxy", () => {
    const outcome = grant("https://www.nytimes.com/section/world");
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({
      profile: "nytimes",
      cdp_url: expect.stringMatching(/^ws:\/\/100\.101\.102\.103:7700\/api\/cdp\/nytimes\?session=s_/),
    });
    // Never Chrome's own port: headed Chrome only listens on loopback, and the
    // proxy is where the session is counted.
    expect(JSON.stringify(outcome.body)).not.toContain("7711");
  });

  it("counts the session and records the grant", () => {
    const outcome = grant("https://www.nytimes.com/");
    const status = registry.status();
    const nytimes = status.profiles.find((p) => p.id === "nytimes")!;
    expect(nytimes.sessions).toEqual({ active: 1, today: 1 });
    expect(status.events[0]).toMatchObject({ type: "session.granted", profile: "nytimes" });
    expect(status.events[0]!.msg).toContain(CALLER);
    expect(outcome.ok).toBe(true);
  });

  it("counts only consumer sessions, not the daemon's own visits", () => {
    // Section 6: a search or a keep-alive visit is a navigation, not a session.
    registry.recordNavigation("anon");
    const before = registry.status().profiles.find((p) => p.id === "anon")!;
    expect(before.sessions).toEqual({ active: 0, today: 0 });
    expect(before.navigations_today).toBe(1);

    grant("https://example.com/");
    const after = registry.status().profiles.find((p) => p.id === "anon")!;
    expect(after.sessions).toEqual({ active: 1, today: 1 });
  });

  it("sends an unclaimed URL to anon", () => {
    expect(grant("https://example.com/").body).toMatchObject({ profile: "anon" });
  });

  it("sends a Google URL to anon", () => {
    expect(grant("https://www.google.com/search?q=x").body).toMatchObject({ profile: "anon" });
  });

  it("rejects a body whose url is not usable", () => {
    const outcome = grant("about:blank");
    expect(outcome.status).toBe(400);
  });
});

describe("the profile hint is validated, never trusted", () => {
  it("403s when the hint disagrees with resolution", () => {
    const outcome = grant("https://www.nytimes.com/", "anon");
    expect(outcome.status).toBe(403);
    expect(outcome.body).toMatchObject({ error: "class_boundary" });
    expect(String((outcome.body as Record<string, unknown>).detail)).toContain('served by "nytimes"');
  });

  it("403s for a Google URL asked for on a subs profile, auth hosts included", () => {
    for (const url of [
      "https://www.google.com/search?q=x",
      "https://accounts.google.com/signin",
      "https://www.youtube.com/",
    ]) {
      const outcome = grant(url, "nytimes");
      expect(outcome.status, url).toBe(403);
      expect(String((outcome.body as Record<string, unknown>).detail)).toContain("Google-owned");
    }
  });

  it("counts a refused grant against the profile whose boundary was tested", () => {
    grant("https://www.nytimes.com/", "anon");
    const status = registry.status();
    expect(status.profiles.find((p) => p.id === "anon")!.denials_today).toBe(1);
    expect(status.profiles.find((p) => p.id === "nytimes")!.denials_today).toBe(0);
    expect(status.events[0]).toMatchObject({ type: "policy.denied", profile: "anon" });
  });

  it("still counts the denial when the hint names no real profile", () => {
    const outcome = grant("https://www.nytimes.com/", "does-not-exist");
    expect(outcome.status).toBe(403);
    expect(registry.status().profiles.find((p) => p.id === "nytimes")!.denials_today).toBe(1);
  });

  it("accepts a hint that agrees with resolution", () => {
    expect(grant("https://www.nytimes.com/", "nytimes").status).toBe(200);
  });
});

describe("refusing a grant", () => {
  it("409s while the profile has an open challenge", () => {
    registry.store.insertChallenge({
      id: "ch_x",
      profile: "nytimes",
      kind: "login",
      url: "https://myaccount.nytimes.com/auth/login",
      title: "Log in",
      detected_at: new Date().toISOString(),
      detected_during: "keepalive",
      session_id: null,
      handler: "notify",
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    });
    const outcome = grant("https://www.nytimes.com/");
    expect(outcome.status).toBe(409);
    expect(outcome.body).toEqual({
      error: "challenge_pending",
      challenge_id: "ch_x",
      live_url: "/ui/live/nytimes",
    });
  });

  /**
   * These are from a real afternoon. Capturing a fixture from tapesearch.com on
   * the anonymous profile hit a Cloudflare check on auth.tapesearch.com, the
   * daemon raised a challenge, and the profile then refused a session for
   * anywhere at all — which would have taken the live consumer's Google
   * searches down with it if the consumer went through this path.
   */
  function challengeOn(profile: string, url: string, id = "ch_c") {
    registry.store.insertChallenge({
      id,
      profile,
      kind: "cf_challenge",
      url,
      title: "Just a moment...",
      detected_at: new Date().toISOString(),
      detected_during: "session",
      session_id: null,
      handler: "notify",
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    });
  }

  it("409s for the site the challenge was raised on", () => {
    challengeOn("anon", "https://auth.tapesearch.com/authorize?client_id=x");
    expect(grant("https://www.tapesearch.com/search?q=bach").status).toBe(409);
  });

  it("still serves every other site on the same profile", () => {
    challengeOn("anon", "https://auth.tapesearch.com/authorize?client_id=x");

    // The whole point: one wall on one site is not a reason to stop doing the
    // thing that was working.
    expect(grant("https://example.com/").status).toBe(200);
    expect(grant("https://www.google.com/search?q=x").status).toBe(200);
  });

  it("treats subdomains as one site, in both directions", () => {
    challengeOn("anon", "https://www.tapesearch.com/search");
    expect(grant("https://auth.tapesearch.com/authorize").status).toBe(409);
  });

  it("blocks everything when the challenge names no site it can be scoped to", () => {
    // challenges.url is NOT NULL, so this is not a null; it is a URL with no
    // registrable domain, which about:blank and a bare IP both are. There is
    // nothing to compare, so the old whole-profile behaviour is the safe one.
    challengeOn("anon", "about:blank");
    expect(grant("https://example.com/").status).toBe(409);
  });

  it("leaves the breaker gating the whole profile, as before", () => {
    // The division of labour: a single wall is scoped to its site, but a
    // profile being treated as a robot repeatedly is stopped everywhere. Three
    // is trip_after in the test config.
    for (let i = 0; i < 3; i += 1) {
      // "captcha", not "cf_challenge": isInterstitial counts rate_limit and
      // captcha only, so a Cloudflare check does not feed the breaker at all.
      registry.recordInterstitial({
        profile: "anon",
        kind: "captcha",
        url: `https://wall-${i}.example.com/`,
        reason: "a check",
      });
    }
    const outcome = grant("https://elsewhere.example.org/");
    expect(outcome.status).toBe(503);
    expect((outcome.body as { error: string }).error).toBe("breaker_open");
  });

  it("503s paced while the profile is over its runaway ceiling", () => {
    const pacer = registry.pacer("nytimes");
    const max = registry.profile("nytimes")!.pacing.max_per_hour;
    for (let i = 0; i < max; i++) pacer.record(Date.now() - i * 10);
    const outcome = grant("https://www.nytimes.com/");
    expect(outcome.status).toBe(503);
    expect((outcome.body as Record<string, unknown>).error).toBe("paced");
  });

  /**
   * M16: the cap a consumer will actually meet. The daemon cannot hold back the
   * navigations a granted session makes, so the site's share of the hour is
   * checked before the session exists rather than after.
   */
  it("503s paced while the site it asked for is over its hourly cap", () => {
    const site = registry.domainPacer("nytimes", "https://www.nytimes.com/")!;
    const max = registry.profile("nytimes")!.pacing.per_domain.max_per_hour;
    for (let i = 0; i < max; i++) site.record(Date.now() - i * 10);

    const outcome = grant("https://www.nytimes.com/");
    expect(outcome.status).toBe(503);
    expect((outcome.body as Record<string, unknown>).error).toBe("paced");
    // The profile itself is nowhere near its ceiling; only that site is full.
    expect(registry.pacer("nytimes").navigationsThisHour).toBe(0);
  });

  it("503s profile_unavailable with state disabled for a disabled profile", () => {
    const disabled = new Registry({
      config: parseConfig(configYaml((doc) => (doc.profiles[1].enabled = false))),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: ADDRESS.bindAddress,
      port: ADDRESS.port,
      quietFile: TEST_QUIET_FILE,
    });
    const outcome = grantSession(
      disabled,
      { url: "https://www.nytimes.com/", caller: CALLER },
      ADDRESS,
    );
    expect(outcome.status).toBe(503);
    expect(outcome.body).toEqual({ error: "profile_unavailable", state: "disabled" });
    expect(disabled.status().profiles.find((p) => p.id === "nytimes")!.state).toBe("disabled");
  });

  it("503s profile_unavailable when the profile is not running", () => {
    const bare = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: ADDRESS.bindAddress,
      port: ADDRESS.port,
      quietFile: TEST_QUIET_FILE,
    });
    const outcome = grantSession(bare, { url: "https://example.com/", caller: CALLER }, ADDRESS);
    expect(outcome.status).toBe(503);
    expect(outcome.body).toEqual({ error: "profile_unavailable", state: "stopped" });
  });
});

describe("closing a session", () => {
  it("closes it once and records it", () => {
    const outcome = grant("https://www.nytimes.com/");
    const id = String((outcome.body as { session_id: string }).session_id);

    expect(closeSession(registry, id)!.closed_at).not.toBeNull();
    expect(closeSession(registry, id)).toBeNull();
    expect(registry.status().profiles.find((p) => p.id === "nytimes")!.sessions.active).toBe(0);
    expect(registry.status().events[0]).toMatchObject({ type: "session.closed" });
  });
});

describe("SessionRegistry violations", () => {
  it("closes a session after three violations", () => {
    const sessions = new SessionRegistry();
    const session = sessions.create({ profile: "anon", url: "https://x.test/", caller: "1.2.3.4" });

    for (let i = 1; i < VIOLATION_LIMIT; i++) {
      expect(sessions.recordViolation("anon")).toMatchObject({ closed: false });
    }
    expect(sessions.recordViolation("anon")).toMatchObject({ closed: true });
    expect(sessions.open(session.id)).toBeUndefined();
    expect(sessions.get(session.id)!.closed_reason).toBe("violation_limit");
  });

  it("attributes a violation to the newest open session on that profile", () => {
    const sessions = new SessionRegistry();
    sessions.create({ profile: "anon", url: "https://x.test/", caller: "a" });
    const newer = sessions.create({ profile: "anon", url: "https://y.test/", caller: "b" });
    expect(sessions.recordViolation("anon")!.session.id).toBe(newer.id);
  });

  it("has nothing to attribute when no session is open", () => {
    expect(new SessionRegistry().recordViolation("anon")).toBeNull();
    expect(new SessionRegistry().currentSession("anon")).toBeUndefined();
  });

  it("names the newest open session without counting a violation against it", () => {
    const sessions = new SessionRegistry();
    sessions.create({ profile: "anon", url: "https://x.test/", caller: "a" });
    const newer = sessions.create({ profile: "anon", url: "https://y.test/", caller: "b" });

    expect(sessions.currentSession("anon")!.id).toBe(newer.id);
    expect(sessions.currentSession("anon")!.violations).toBe(0);
    // A closed session is not the current one.
    sessions.close(newer.id, "done");
    expect(sessions.currentSession("anon")!.violations).toBe(0);
    expect(sessions.currentSession("anon")!.caller).toBe("a");
  });
});

describe("sessionUrls", () => {
  it("offers both the section 7 ws form and an http form Playwright can use", () => {
    expect(sessionUrls(ADDRESS, "anon", "s_1")).toEqual({
      cdp_url: "ws://100.101.102.103:7700/api/cdp/anon?session=s_1",
      cdp_http_url: "http://100.101.102.103:7700/api/cdp/anon/s_1",
    });
  });
});
