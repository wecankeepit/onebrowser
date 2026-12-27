import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decideNavigation, isInternalUrl, type EnforcedProfile, NO_DAEMON_ORIGIN } from "../src/policy/enforce.ts";
import type { ProfileFacts } from "../src/policy/resolve.ts";

const PROFILES: ProfileFacts[] = [
  { id: "anon", class: "anon", domains: [], enabled: true },
  { id: "nytimes", class: "subs", domains: ["nytimes.com"], enabled: true },
  { id: "ft", class: "subs", domains: ["ft.com"], enabled: true },
];

const anon: EnforcedProfile = { ...PROFILES[0]!, google_sso: { enabled: true } };
const nytimes: EnforcedProfile = { ...PROFILES[1]!, google_sso: { enabled: true } };
const noSso: EnforcedProfile = { ...PROFILES[1]!, google_sso: { enabled: false } };

const decide = (url: string, profile: EnforcedProfile) =>
  decideNavigation(url, profile, PROFILES, NO_DAEMON_ORIGIN);

describe("isInternalUrl", () => {
  it("covers the schemes the daemon and Chrome use themselves", () => {
    for (const url of ["about:blank", "chrome://newtab", "devtools://devtools/x", "data:,x"]) {
      expect(isInternalUrl(url), url).toBe(true);
    }
    expect(isInternalUrl("https://nytimes.com/")).toBe(false);
  });
});

describe("a subs profile", () => {
  it("may navigate its own domains", () => {
    expect(decide("https://www.nytimes.com/section/world", nytimes)).toMatchObject({
      allowed: true,
      reason: "own_domain",
    });
  });

  it("may not navigate to Google", () => {
    for (const url of [
      "https://www.google.com/search?q=x",
      "https://www.youtube.com/",
      "https://mail.google.com/",
      "https://google.co.uk/",
    ]) {
      const decision = decide(url, nytimes);
      expect(decision.allowed, url).toBe(false);
      expect(decision.allowed === false && decision.reason).toBe("google_on_subs");
    }
  });

  it("may pass through the Google auth hosts when google_sso is enabled", () => {
    for (const url of [
      "https://accounts.google.com/o/oauth2/auth?client_id=x",
      "https://accounts.youtube.com/x",
      "https://oauth2.googleapis.com/token",
      "https://apis.google.com/js/api.js",
      "https://ssl.gstatic.com/accounts/x.png",
    ]) {
      expect(decide(url, nytimes), url).toMatchObject({ allowed: true, reason: "sso" });
    }
  });

  it("may not pass through them when google_sso is disabled", () => {
    const decision = decide("https://accounts.google.com/signin", noSso);
    expect(decision).toMatchObject({ allowed: false, reason: "google_on_subs" });
    expect(decision.allowed === false && decision.detail).toMatch(/google_sso is disabled/);
  });

  it("may not navigate to another subs profile's domain", () => {
    const decision = decide("https://www.ft.com/myft", nytimes);
    expect(decision).toMatchObject({ allowed: false, reason: "claimed_by_other" });
    expect(decision.allowed === false && decision.detail).toContain('claimed by profile "ft"');
  });

  it("may navigate to a domain nobody has claimed", () => {
    // Section 7 names two violations and this is neither. A login flow that
    // passes through an identity provider or a CDN has to work.
    expect(decide("https://cdn.example.com/x.html", nytimes)).toMatchObject({
      allowed: true,
      reason: "unclaimed",
    });
  });
});

describe("the anon profile", () => {
  it("may navigate to Google, which is the point of it", () => {
    expect(decide("https://www.google.com/search?q=x", anon)).toMatchObject({
      allowed: true,
      reason: "google_on_anon",
    });
  });

  it("may not navigate to a domain a subs profile has claimed", () => {
    const decision = decide("https://www.nytimes.com/", anon);
    expect(decision).toMatchObject({ allowed: false, reason: "claimed_by_other" });
    expect(decision.allowed === false && decision.detail).toContain('claimed by profile "nytimes"');
  });

  it("may navigate anywhere else", () => {
    expect(decide("https://example.com/", anon)).toMatchObject({ allowed: true });
  });
});

/** The settings written for a new person have `anon` off (config/first.ts); a place added there is the only profile that is on. */
describe("with the anon profile off", () => {
  const off: ProfileFacts[] = PROFILES.map((one) => (one.class === "anon" ? { ...one, enabled: false } : one));
  const under = (url: string, profile: EnforcedProfile) => decideNavigation(url, profile, off, NO_DAEMON_ORIGIN);

  it("judges a navigation as with it on", () => {
    expect(under("https://www.nytimes.com/section/world", nytimes)).toMatchObject({ allowed: true, reason: "own_domain" });
    expect(under("https://example.org/", nytimes)).toMatchObject({ allowed: true });
  });

  it("still refuses a claimed domain to the others, the anon profile among them", () => {
    for (const profile of [{ ...anon, enabled: false }, { ...PROFILES[2]!, google_sso: { enabled: true } }]) {
      expect(under("https://www.nytimes.com/", profile), profile.id).toMatchObject({ allowed: false, reason: "claimed_by_other" });
    }
  });

  it("still lets a profile that is off claim nothing", () => {
    const resting = off.map((one) => (one.id === "ft" ? { ...one, enabled: false } : one));
    expect(decideNavigation("https://www.ft.com/", nytimes, resting, NO_DAEMON_ORIGIN)).toMatchObject({ allowed: true });
  });
});

describe("urls that are not navigations to a site", () => {
  it("are allowed, since the daemon itself uses them", () => {
    for (const url of ["about:blank", "chrome://newtab", "gibberish"]) {
      expect(decide(url, nytimes), url).toMatchObject({ allowed: true, reason: "internal" });
    }
  });
});

describe("loopback fixtures", () => {
  const fixtures: ProfileFacts[] = [
    { id: "anon", class: "anon", domains: [], enabled: true },
    { id: "sitea", class: "subs", domains: ["a.localhost"], enabled: true },
    { id: "siteb", class: "subs", domains: ["b.localhost"], enabled: true },
  ];
  const a: EnforcedProfile = { ...fixtures[1]!, google_sso: { enabled: true } };

  it("keeps two loopback fixtures apart", () => {
    expect(decideNavigation("http://a.localhost:8101/", a, fixtures, NO_DAEMON_ORIGIN)).toMatchObject({
      allowed: true,
      reason: "own_domain",
    });
    expect(decideNavigation("http://b.localhost:8102/", a, fixtures, NO_DAEMON_ORIGIN)).toMatchObject({
      allowed: false,
      reason: "claimed_by_other",
    });
  });
});

/**
 * The daemon's own origin, M13.
 *
 * The idle page is token-free so that a profile's window can say "pgcmls ·
 * signed in · idle" instead of "about:blank". Token-free is only safe while
 * nothing but the daemon can reach it, and "unclaimed hosts are allowed" — the
 * rule that makes login flows work — would otherwise hand the daemon's own web
 * surface to any CDP consumer that asked for it.
 */
describe("the daemon's own origin", () => {
  const daemon = { host: "127.0.0.1", port: 7700, idleTargetId: "idle-tab" };
  const anon = { id: "anon", class: "anon" as const, domains: [], enabled: true, google_sso: { enabled: true } };
  const facts = [anon];

  it("allows it in the tab the daemon said it was loading", () => {
    const d = decideNavigation("http://127.0.0.1:7700/ui/idle?profile=anon", anon, facts, {
      ...daemon,
      targetId: "idle-tab",
    });
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("daemon_idle_page");
  });

  it("refuses it in any other tab, which is what a consumer would be driving", () => {
    const d = decideNavigation("http://127.0.0.1:7700/ui/idle?profile=anon", anon, facts, {
      ...daemon,
      targetId: "some-consumer-tab",
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("daemon_origin");
  });

  it("refuses the rest of the daemon's surface even in the idle tab's window", () => {
    for (const url of ["http://127.0.0.1:7700/api/status", "http://localhost:7700/via/", "http://[::1]:7700/ui/"]) {
      const d = decideNavigation(url, anon, facts, { ...daemon, targetId: "some-consumer-tab" });
      expect(d.allowed, url).toBe(false);
    }
  });

  it("does not refuse an unrelated service that happens to be on loopback", () => {
    const d = decideNavigation("http://127.0.0.1:8080/", anon, facts, { ...daemon, targetId: "x" });
    expect(d.allowed).toBe(true);
  });

  /** Nothing is passed in the tests and paths that predate this; behave as before. */
  it("is inert when the caller does not say where the daemon is", () => {
    const d = decideNavigation("http://127.0.0.1:7700/ui/idle", anon, facts, NO_DAEMON_ORIGIN);
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("unclaimed");
  });
});

/**
 * **Every `decideNavigation` call in `src/api/` names the daemon origin.**
 *
 * The parameter used to be optional and `isDaemonOrigin` returned false
 * without it — **fail-open on a rule, and silent about it.** Two call sites
 * omitted it for months: `POST /api/profiles/:id/signin` and the live view's
 * address field. Neither was a hole, because the navigation watch refuses the
 * daemon's origin a moment later — **both were diagnostic ones**, answering
 * `allowed` and leaving the owner with a page that did not load and no
 * reason, which is the exact outcome both calls were added to prevent.
 *
 * **The parameter is required now**, so omitting it is a compile error and
 * this guard no longer has to catch that. What it still catches is the shape
 * the refactor made possible and did not forbid: a bare `null` written inline,
 * which passes the compiler and means the same fail-open thing the missing
 * argument meant. Declining to name an origin has to be *spelled* —
 * `NO_DAEMON_ORIGIN` — so that the next reader sees a decision rather than a
 * placeholder.
 *
 * A source assertion rather than a behavioural one because the fact is *what
 * the call site wrote*, and the next site to write `null` does not exist yet.
 *
 * **Scoped to `src/api/` deliberately.** The `via` and `googlong` fetchers
 * pass `NO_DAEMON_ORIGIN` and are covered a different way — they call
 * `refuse(target, daemonAddress, …)` first, which catches loopback,
 * `localhost` and the daemon's own names before `decideNavigation` is reached.
 * A blanket rule would fail on code that is already correct, and a guard that
 * cries wolf gets deleted.
 */
describe("the daemon origin is named at every decision in src/api", () => {
  /** The text of each `decideNavigation(…)` call, parentheses balanced. */
  function calls(source: string): string[] {
    const found: string[] = [];
    let at = source.indexOf("decideNavigation(");
    while (at !== -1) {
      let depth = 0;
      let i = source.indexOf("(", at);
      const start = i;
      for (; i < source.length; i += 1) {
        if (source[i] === "(") depth += 1;
        else if (source[i] === ")") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      found.push(source.slice(start, i + 1));
      at = source.indexOf("decideNavigation(", i);
    }
    return found;
  }

  it("names it at every site in src/api", () => {
    const dir = join(import.meta.dirname, "..", "src", "api");
    const offenders: string[] = [];
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".ts")) continue;
      const source = readFileSync(join(dir, entry), "utf8");
      for (const call of calls(source)) {
        if (!/daemon/i.test(call)) offenders.push(`${entry}: ${call.replace(/\s+/g, " ")}`);
      }
    }
    expect(offenders, "a navigation decision that cannot recognise our own origin").toEqual([]);
  });

  /** And the calls exist, so the walk above cannot pass by finding nothing. */
  it("finds the calls it is checking", () => {
    const dir = join(import.meta.dirname, "..", "src", "api");
    const total = readdirSync(dir)
      .filter((entry) => entry.endsWith(".ts"))
      .reduce((sum, entry) => sum + calls(readFileSync(join(dir, entry), "utf8")).length, 0);
    expect(total, "the guard found no calls at all, which is how a guard passes for ever").toBeGreaterThan(0);
  });
});
