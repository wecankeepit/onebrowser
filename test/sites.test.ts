/**
 * A profile whose sites share one session, M22.
 *
 * The owner signs into 55 sites with Google. Giving each a profile would be
 * 55 Chromes and 55 copies of one identity, so a `login: google` profile is one
 * browser with a section per site: the browser-shaped things stay on the
 * profile — port, class, breaker, reset, the runaway pacer, `idle_after`,
 * whether its Chrome may sleep — and the site-shaped things move into `sites`.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { claimedDomains, parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { resolveProfile } from "../src/policy/resolve.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../src/policy/enforce.ts";
import { servesUrl } from "../src/consumers/googlong/fetch-page.ts";
import { permittedDomains } from "../src/tls/ca.ts";
import { Store } from "../src/store/index.ts";
import { Registry } from "../src/registry/index.ts";
import { accountPageFor, googleLapseFor } from "../src/keepalive/google-lapse.ts";
import { configYaml, TEST_QUIET_FILE, yaml } from "./helpers.ts";
import { absent } from "./docs-here.ts";

function withSites(mutate: (doc: any) => void = () => {}): string {
  return configYaml((doc) => {
    doc.profiles.push({
      id: "google",
      class: "subs",
      cdp_port: 7717,
      login: "google",
      domains: ["myaccount.google.com.invalid"],
      secrets: { account_email: "env:GOOGLE_EMAIL" },
      sites: [
        {
          id: "runpod",
          domains: ["runpod.io"],
          keepalive: { every: "5d", url: "https://www.runpod.io/console/home", calibrated: false },
        },
        {
          id: "figma",
          domains: ["figma.com"],
          keepalive: { every: "3d", url: "https://www.figma.com/files" },
        },
      ],
    });
    mutate(doc);
  });
}

const google = (text = withSites()): ResolvedProfile =>
  parseConfig(text).profiles.find((p) => p.id === "google")!;

const problems = (text: string): string[] => {
  try {
    parseConfig(text);
    return [];
  } catch (error) {
    return (error as { problems?: Array<{ message: string }> }).problems?.map((p) => p.message) ?? [
      (error as Error).message,
    ];
  }
};

describe("what a site carries and what it does not", () => {
  it("resolves each site with its own schedule and calibration", () => {
    const sites = google().class === "subs" ? (google() as never as { sites: any[] }).sites : [];
    expect(sites.map((s) => s.id)).toEqual(["runpod", "figma"]);
    expect(sites[0]!.keepalive.every_ms).toBe(5 * 24 * 60 * 60_000);
    // `calibrated: false` survives, which is what keeps a site nobody has
    // signed into yet from answering "signed in" on an absence.
    expect(sites[0]!.keepalive.calibrated).toBe(false);
    expect(sites[1]!.keepalive.calibrated).toBe(true);
  });

  /**
   * A site has no Chrome. The schema has no `cdp_port`, no breaker and no
   * `sleep` on purpose — fields that look as though it did would invite
   * somebody to try to sleep a site, and sleeping is per browser.
   */
  it("refuses a site that tries to carry a browser's fields", () => {
    expect(problems(withSites((doc) => {
      doc.profiles.at(-1).sites[0].cdp_port = 7718;
    })).join(" ")).toMatch(/unrecognized|cdp_port/i);
    expect(problems(withSites((doc) => {
      doc.profiles.at(-1).sites[0].sleep = "never";
    })).join(" ")).toMatch(/unrecognized|sleep/i);
  });
});

/**
 * One question — who claims this domain — with one answer.
 *
 * A site's domains are claimed by its profile in exactly the sense the
 * profile's own are. A second list would be a second answer, and the M19
 * `enabled` defect is what that costs: one fact assembled by hand in several
 * places drifts, and the drift shows up as a permission that silently is not
 * there.
 */
describe("who claims a site's domain", () => {
  it("counts a site's domains among its profile's", () => {
    expect(claimedDomains(google())).toEqual(
      expect.arrayContaining(["myaccount.google.com.invalid", "runpod.io", "figma.com"]),
    );
  });

  it("routes a site's URL to the profile that holds the session", () => {
    const config = parseConfig(withSites());
    const decision = resolveProfile(
      "https://www.runpod.io/console/home",
      config.profiles.map((p) => ({
        id: p.id,
        class: p.class,
        domains: claimedDomains(p),
        enabled: p.enabled,
      })),
    );
    expect(decision).toMatchObject({ profile: "google", reason: "claimed" });
  });

  it("serves a site's URL from the profile, for a consumer fetch", () => {
    expect(servesUrl(google(), "https://www.figma.com/files")).toBe(true);
    expect(servesUrl(google(), "https://example.test/")).toBe(false);
  });

  /** And the CA's name constraints cover every host the daemon will front. */
  it("permits a site's domains in the CA", () => {
    expect(permittedDomains(parseConfig(withSites()).profiles)).toEqual(
      expect.arrayContaining(["runpod.io", "figma.com"]),
    );
  });
});

describe("two things may not claim one domain", () => {
  it("refuses two sites in one profile claiming the same registrable domain", () => {
    const said = problems(withSites((doc) => {
      doc.profiles.at(-1).sites[1].domains = ["runpod.io"];
    }));
    expect(said.join(" ")).toContain("already claimed");
  });

  it("refuses a site claiming a domain another profile already holds", () => {
    const said = problems(withSites((doc) => {
      doc.profiles.at(-1).sites[0].domains = ["nytimes.com"];
    }));
    expect(said.join(" ")).toContain("already claimed");
  });

  it("refuses two sites with the same id, which every event would then be ambiguous about", () => {
    const said = problems(withSites((doc) => {
      doc.profiles.at(-1).sites[1].id = "runpod";
    }));
    expect(said.join(" ")).toContain("duplicate site id");
  });

  it("refuses a site named after its own profile", () => {
    const said = problems(withSites((doc) => {
      doc.profiles.at(-1).sites[0].id = "google";
    }));
    expect(said.join(" ")).toContain("same id as its profile");
  });

  /**
   * Google's own hosts are the anon profile's, and a site may not take one.
   *
   * `google.com` rather than `accounts.google.com`: `isGoogleDomain` matches
   * registrable domains, which is what a `domains:` entry is, and that is the
   * entry somebody would actually write.
   */
  it("refuses a site claiming a Google domain", () => {
    const said = problems(withSites((doc) => {
      doc.profiles.at(-1).sites[0].domains = ["google.com"];
    }));
    expect(said.join(" ")).toContain("Google domain");
  });
});

/**
 * Politeness is already per site, and this says so rather than a comment
 * claiming it.
 *
 * The per-domain pacer is keyed on registrable domain, so two sites sharing one
 * Chrome are paced apart by the domains they use rather than by the browser
 * they share. Nothing was added to make that true; the test is here because
 * "nothing was added" is exactly the claim somebody would otherwise have to
 * take on trust.
 */
describe("per-site politeness", () => {
  it("gives each site its own per-domain budget, from one profile", () => {
    const config = parseConfig(withSites());
    const profile = config.profiles.find((p) => p.id === "google")!;
    const sites = (profile as never as { sites: any[] }).sites;
    // No override: each site inherits the profile's per-domain numbers, and the
    // pacer keys them on the domain, so they do not share a budget.
    expect(sites.every((s) => s.pacing === null)).toBe(true);
    expect(profile.pacing.per_domain.min_interval_ms).toBeGreaterThan(0);
  });

  it("lets one site be slower than its profile without touching the others", () => {
    const config = parseConfig(
      withSites((doc) => {
        doc.profiles.at(-1).sites[0].pacing = { max_per_day: 3 };
      }),
    );
    const sites = (config.profiles.find((p) => p.id === "google")! as never as { sites: any[] })
      .sites;
    expect(sites[0]!.pacing.max_per_day).toBe(3);
    // And keeps the rest of the profile's numbers rather than losing them to a
    // half-filled object.
    expect(sites[0]!.pacing.min_interval_ms).toBeGreaterThan(0);
    expect(sites[1]!.pacing).toBeNull();
  });
});

/**
 * A `login: google` profile may read its own account page, M22.
 *
 * An amendment to the plan's "only anon serves Google", granted by the manager
 * and narrowed twice. That rule exists so Google's consumer surfaces — search
 * and YouTube above all — are only ever reached by a browser signed in to
 * nothing. A `login: google` profile is a browser signed in to Google by
 * definition, and the reason does not reach its own account page: visiting it
 * establishes nothing the profile's existence does not already establish.
 *
 * The first attempt at this was worse than a refusal. The loader accepted
 * `domains: [myaccount.google.com]` and the resolver handed the host to `anon`
 * anyway, so the claim parsed, showed on the card, and routed nowhere.
 */
describe("the one Google host a profile may claim", () => {
  const googleProfile = (mutate: (doc: any) => void = () => {}) =>
    configYaml((doc) => {
      doc.profiles.push({
        id: "google",
        class: "subs",
        cdp_port: 7718,
        login: "google",
        domains: ["myaccount.google.com"],
        google_sso: { clear_session_after_takeover: false },
        keepalive: { every: "1d", url: "https://myaccount.google.com/", calibrated: false },
        sites: [{ id: "runpod", domains: ["runpod.io"] }],
      });
      mutate(doc);
    });

  it("loads, and the resolver actually gives it that host", () => {
    const config = parseConfig(googleProfile());
    const facts = config.profiles.map((p) => ({
      id: p.id,
      class: p.class,
      domains: claimedDomains(p),
      enabled: p.enabled,
      ...(p.class === "subs" ? { login: p.login } : {}),
    }));
    expect(resolveProfile("https://myaccount.google.com/", facts)).toMatchObject({
      profile: "google",
      reason: "claimed",
    });
  });

  /**
   * And the enforcement check honours it, which is the half that decides
   * whether the keep-alive is allowed to load the page at all.
   */
  it("allows that profile to navigate there, and refuses one that did not claim it", () => {
    const profile = parseConfig(googleProfile()).profiles.find((p) => p.id === "google")!;
    const enforced = {
      id: profile.id,
      class: profile.class,
      domains: claimedDomains(profile),
      enabled: profile.enabled,
      google_sso: { enabled: true },
      login: "google" as const,
    };
    const others = [{ id: "anon", class: "anon" as const, domains: [], enabled: true }];
    expect(decideNavigation("https://myaccount.google.com/", enforced, others, NO_DAEMON_ORIGIN)).toMatchObject({
      allowed: true,
      reason: "google_account_page",
    });
    // Same host, a profile that does not claim it: still anon's.
    expect(
      decideNavigation(
        "https://myaccount.google.com/",
        { ...enforced, domains: ["runpod.io"] },
        others,
        NO_DAEMON_ORIGIN,
      ),
    ).toMatchObject({ allowed: false, reason: "google_on_subs" });
  });

  /**
   * An allowlist and not a pattern. `accounts.google.com` is a host a profile
   * passes *through* during SSO, not one it sits on, and it stays anon's.
   */
  it("refuses every other Google host, in words", () => {
    const said = problems(googleProfile((doc) => {
      doc.profiles.at(-1).domains = ["accounts.google.com"];
    }));
    expect(said.join(" ")).toContain("account page");
    expect(problems(googleProfile((doc) => {
      doc.profiles.at(-1).domains = ["google.com"];
    })).join(" ")).toContain("Google domain");
  });

  /**
   * And nothing is granted to a profile that signs in per site — in the loader
   * *and* in the resolver.
   *
   * The first version of the resolver checked only the claim, so a `login: site`
   * profile naming this host would have been routed here while the enforcement
   * check refused it `google_on_subs`. Two rules disagreeing about one host is
   * the shape this codebase keeps finding, so both places test it.
   */
  it("grants nothing to a login: site profile", () => {
    const said = problems(googleProfile((doc) => {
      doc.profiles.at(-1).login = "site";
    }));
    expect(said.join(" ")).toContain("only the anon profile may serve Google");

    // And even if such a config existed, the resolver would not route to it.
    expect(
      resolveProfile("https://myaccount.google.com/", [
        { id: "anon", class: "anon", domains: [], enabled: true },
        {
          id: "sneaky",
          class: "subs",
          domains: ["myaccount.google.com"],
          enabled: true,
          login: "site",
        },
      ]),
    ).toMatchObject({ profile: "anon", reason: "google" });
  });

  /**
   * The second rail, narrowed 3 October 2026. The owner withdrew "never
   * reachable by consumers"; what it protected -- a consumer handed the browser
   * that holds the owner's primary identity -- is now `grant_sessions: false`
   * required on a reachable `login: google` profile. (The other half, a fetch
   * never landing on a Google host, is in google-rails.test.ts.)
   */
  it("lets such a profile be reachable only if it grants no sessions", () => {
    const refused = problems(googleProfile((doc) => {
      doc.profiles.at(-1).reachable_by_consumers = true;
    }));
    expect(refused.join(" ")).toContain("grant_sessions: false");
    const allowed = problems(googleProfile((doc) => {
      doc.profiles.at(-1).reachable_by_consumers = true;
      doc.profiles.at(-1).grant_sessions = false;
    }));
    expect(allowed).toEqual([]);
  });
});

/**
 * Each site on its own schedule, M22.
 *
 * A site's visit is an ordinary keep-alive on the profile's Chrome; what makes
 * it a site's is which URL it opens, whose marker decides `ok`, and where the
 * result is written. One code path, not two — a site's keep-alive and a
 * profile's are the same visit asking different questions, and two
 * implementations of that would drift the way the candidate read nearly did.
 */
describe("a site's schedule and its result", () => {
  const store = () => new Store(":memory:");

  it("is scheduled on first sight rather than visited, like a profile's", () => {
    const s = store();
    const state = s.siteKeepalive("google", "runpod");
    expect(state).toMatchObject({ profile: "google", site: "runpod", next_at: null });
    // Absent reads as "never visited", which the scheduler turns into a first
    // appointment. Starting the daemon must not set every site going at once.
    expect(state.last_result).toBeNull();
  });

  /**
   * The separation that matters most. A profile's `last_result` answers "is
   * this browser's session alive"; a site's answers "is this site signed in".
   * Letting a site write the profile's row would mean one site being signed out
   * reads as the whole Google session being gone — the confusion the
   * one-challenge rule exists to prevent, arriving through the back door.
   */
  it("keeps a site's verdict out of the profile's row", () => {
    const s = store();
    s.setKeepalive({
      profile: "google",
      mode: "interval",
      last_at: "2026-09-15T20:00:00.000Z",
      last_result: "ok",
      next_at: "2026-09-17T20:00:00.000Z",
      expires_at: null,
    });
    s.setSiteKeepalive({
      profile: "google",
      site: "runpod",
      last_at: "2026-09-15T21:00:00.000Z",
      last_result: "login_required",
      next_at: "2026-09-20T21:00:00.000Z",
    });

    // The site lapsed; the Google session did not.
    expect(s.keepalive("google").last_result).toBe("ok");
    expect(s.siteKeepalive("google", "runpod").last_result).toBe("login_required");
  });

  it("keeps two sites on one profile apart", () => {
    const s = store();
    s.setSiteKeepalive({
      profile: "google",
      site: "runpod",
      last_at: null,
      last_result: "ok",
      next_at: "2026-09-20T00:00:00.000Z",
    });
    s.setSiteKeepalive({
      profile: "google",
      site: "figma",
      last_at: null,
      last_result: "unknown",
      next_at: "2026-09-18T00:00:00.000Z",
    });
    expect(s.siteKeepalives("google").map((r) => [r.site, r.last_result])).toEqual([
      ["figma", "unknown"],
      ["runpod", "ok"],
    ]);
    // And a site id that belongs to another profile is not this profile's.
    expect(s.siteKeepalives("other")).toEqual([]);
  });
});

/**
 * One Google lapse is one challenge, and one sign-in clears every site, M22.
 *
 * Both halves are tested here because they are one rule, and because breaking
 * either half quietly restores the behaviour the rule exists to prevent: five
 * sites signed out by one lapse producing five rows, five notifications and
 * five hand-offs, or one hand-off leaving four of the five sitting on a stale
 * `login_required` for the rest of their intervals.
 */
describe("a lapse in the shared Google session", () => {
  const profile = google();
  const runpod = profile.class === "subs" ? profile.sites[0]! : (null as never);
  const figma = profile.class === "subs" ? profile.sites[1]! : (null as never);

  it("raises a site's login wall on the account page, not on the site", () => {
    const lapse = googleLapseFor(profile, runpod, "login")!;
    expect(lapse).not.toBeNull();
    expect(new URL(lapse.url).hostname).toBe("myaccount.google.com");
    // The site is named, because the owner should know which visit found it.
    expect(lapse.reason).toContain("runpod");
    expect(lapse.reason).toContain("every site on this profile");
  });

  /**
   * The collapsing itself, through the existing rule rather than a new one.
   *
   * Two sites on two registrable domains would be two rows under
   * `openWallFor`'s same-site test, which is correct for every other profile.
   * Both lapses naming the account page is what makes them one, so the
   * assertion is that the two URLs are the same site — the machinery already in
   * the registry does the rest.
   */
  it("gives every site's lapse the same URL, so the existing rule folds them", () => {
    const first = googleLapseFor(profile, runpod, "login")!;
    const second = googleLapseFor(profile, figma, "login")!;
    expect(new URL(first.url).hostname).toBe(new URL(second.url).hostname);
  });

  /**
   * And it does not name the account by address.
   *
   * The reason goes into the event store, the dashboard, the attention row and
   * a phone notification. The 15 September redaction defect was a selector
   * carrying the owner's identifier into exactly those places, and an
   * address here would be the same mistake with a better excuse. The key's name
   * identifies the account and points at the file that holds it.
   */
  it("names the account by its key rather than its address", () => {
    const lapse = googleLapseFor(profile, runpod, "login")!;
    expect(lapse.reason).toContain("env:GOOGLE_EMAIL");
    expect(lapse.reason).not.toMatch(/@/);
  });

  /**
   * Only a login wall, and only a site's.
   *
   * A Cloudflare check on one site is that site's problem, and filing it on the
   * account page would send the owner to Google to fix a wall on Reddit. The
   * profile's own keep-alive already lands on the account page, so its wall
   * needs none of this.
   */
  it("leaves every other wall where it was found", () => {
    expect(googleLapseFor(profile, runpod, "captcha")).toBeNull();
    expect(googleLapseFor(profile, runpod, "cf_challenge")).toBeNull();
    expect(googleLapseFor(profile, undefined, "login")).toBeNull();
    const ordinary = parseConfig(configYaml()).profiles.find((p) => p.id === "nytimes")!;
    expect(googleLapseFor(ordinary, runpod, "login")).toBeNull();
  });

  /**
   * The fall-back, which exists so the rule does not depend on config the
   * owner has not written yet. A `login: google` profile with no keep-alive
   * of its own still has somewhere to send a hand-off.
   */
  it("falls back to the account host when the profile has no keep-alive", () => {
    expect(new URL(accountPageFor(profile)).hostname).toBe("myaccount.google.com");
  });
});

/**
 * And the other half, against a real registry: one sign-in clears every site.
 *
 * The lapse rule only pays off if the resolution is as wide as the row was.
 * One row was raised for the shared session, so one hand-off has to answer for
 * every site the lapse signed out — otherwise the owner fixes Google once
 * and the card goes on saying "signed out" about four sites for the rest of
 * their intervals, which for a 5d site is five days of a true-looking lie.
 */
describe("what a sign-in on the account page clears", () => {
  let registry: Registry;

  function siteRows(): Record<string, string | null> {
    const rows: Record<string, string | null> = {};
    for (const state of registry.store.siteKeepalives("google")) rows[state.site] = state.next_at;
    return rows;
  }

  function markSignedOut(site: string): void {
    registry.store.setSiteKeepalive({
      profile: "google",
      site,
      last_at: new Date().toISOString(),
      last_result: "login_required",
      // A long way off, which is the state the fix is about: the site would sit
      // here until its interval came round.
      next_at: new Date(Date.now() + 5 * 24 * 3600_000).toISOString(),
    });
  }

  beforeEach(() => {
    registry = new Registry({
      config: parseConfig(withSites()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
  });

  it("makes every signed-out site due now", () => {
    markSignedOut("runpod");
    markSignedOut("figma");
    const wall = registry.raiseChallenge({
      profile: "google",
      kind: "login",
      url: "https://myaccount.google.com/",
      reason: "the Google session has lapsed",
      during: "keepalive",
    });

    const before = siteRows();
    registry.resolveChallengeAs(wall.id, "human");
    const after = siteRows();

    for (const site of ["runpod", "figma"]) {
      expect(new Date(after[site]!).getTime(), site).toBeLessThan(
        new Date(before[site]!).getTime(),
      );
      expect(new Date(after[site]!).getTime(), site).toBeLessThanOrEqual(Date.now() + 1000);
    }
  });

  /**
   * Due, not `ok`.
   *
   * The sign-in is evidence about the Google session. Whether each site accepts
   * that session is a thing only that site's own visit can say, and writing
   * `ok` here would be the profile answering a question that belongs to the
   * site — the same confusion, in the same direction, that keeps a site's
   * `login_required` out of the profile's row.
   */
  it("does not declare the sites signed in on the profile's behalf", () => {
    markSignedOut("runpod");
    const wall = registry.raiseChallenge({
      profile: "google",
      kind: "login",
      url: "https://myaccount.google.com/",
      reason: "lapsed",
      during: "keepalive",
    });
    registry.resolveChallengeAs(wall.id, "human");
    expect(registry.store.siteKeepalive("google", "runpod").last_result).toBe("login_required");
  });

  /**
   * And it clears nothing when the wall was not the session's.
   *
   * A captcha on one of the sites, resolved, must not reschedule the others:
   * the Google session was never in question, and a rule that fired on any
   * resolution would be a rule that does something on every hand-off the
   * owner ever does.
   */
  it("leaves the sites alone when the resolved wall was not a Google lapse", () => {
    markSignedOut("runpod");
    const before = siteRows();
    const wall = registry.raiseChallenge({
      profile: "google",
      kind: "captcha",
      url: "https://www.figma.com/files",
      reason: "a bot check",
      during: "keepalive",
    });
    registry.resolveChallengeAs(wall.id, "human");
    expect(siteRows()).toEqual(before);

    // And a login wall on a site's own domain, which the lapse rule would never
    // have raised there, is not treated as one after the fact either.
    const onSite = registry.raiseChallenge({
      profile: "google",
      kind: "login",
      url: "https://www.figma.com/login",
      reason: "a sign-in page",
      during: "keepalive",
    });
    registry.resolveChallengeAs(onSite.id, "human");
    expect(siteRows()).toEqual(before);
  });

  /**
   * A bot check **on the account page itself**, which is the case the two
   * guards have to catch separately.
   *
   * Written after breaking each guard in turn and watching the suite stay
   * green: with a captcha on figma.com, the host check refuses it and the kind
   * check is never reached, so deleting the kind check changed nothing and no
   * test noticed. A wall on myaccount.google.com that is not a login wall is
   * the only shape that tells them apart — and it is a real shape, because
   * Google serves checks on its own pages.
   */
  it("clears nothing for a wall on the account page that is not a sign-in", () => {
    markSignedOut("runpod");
    const before = siteRows();
    const wall = registry.raiseChallenge({
      profile: "google",
      kind: "captcha",
      url: "https://myaccount.google.com/security",
      reason: "a bot check on the account page",
      during: "keepalive",
    });
    registry.resolveChallengeAs(wall.id, "human");
    expect(siteRows()).toEqual(before);
  });

  /**
   * And a site that was fine is left where it was.
   *
   * Also found by breaking it: with every site signed out, dropping the
   * `login_required` filter rescheduled exactly the same set, so the filter was
   * untested. A site sitting on `ok` has nothing to re-check — it never saw the
   * lapse — and pulling its visit forward would spend a navigation on the
   * owner's subscription to confirm something nothing had questioned.
   */
  it("leaves a site that never saw the lapse on its own schedule", () => {
    markSignedOut("runpod");
    registry.store.setSiteKeepalive({
      profile: "google",
      site: "figma",
      last_at: new Date().toISOString(),
      last_result: "ok",
      next_at: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
    });
    const before = siteRows();
    const wall = registry.raiseChallenge({
      profile: "google",
      kind: "login",
      url: "https://myaccount.google.com/",
      reason: "lapsed",
      during: "keepalive",
    });
    registry.resolveChallengeAs(wall.id, "human");
    const after = siteRows();
    expect(after["figma"], "figma was never signed out").toBe(before["figma"]);
    expect(new Date(after["runpod"]!).getTime()).toBeLessThan(
      new Date(before["runpod"]!).getTime(),
    );
  });
});

/**
 * The `login: google` example in docs/operations.md actually loads.
 *
 * A document that shows a config block is making a promise, and the way that
 * promise breaks is silent: the schema moves, the block stays, and the next
 * person to copy it gets a refusal with a path they have to decode. This reads
 * the block out of the document and parses it, so the two cannot drift.
 *
 * It also pins the three claims the section makes in prose, because those are
 * the ones a reader will act on: that a site may not carry a port, that such a
 * profile is reachable by consumers only with `grant_sessions: false`, and that
 * `clear_session_after_takeover: false` is required.
 */
describe.skipIf(absent("docs/operations.md"))("the config block printed in docs/operations.md", () => {
  const block = absent("docs/operations.md") ? "" : readFileSync("docs/operations.md", "utf8")
    .split("## One browser signed in to Google")[1]!
    .split("```yaml")[1]!
    .split("```")[0]!;

  const documented = (mutate: (site: any) => void = () => {}): string =>
    configYaml((doc: any) => {
      const parsed = parse(block) as any[];
      mutate(parsed[0]);
      doc.profiles.push(parsed[0]);
    });

  it("loads, with both of its sites", () => {
    const profile = parseConfig(documented()).profiles.find((p) => p.id === "google")!;
    expect(profile.class === "subs" && profile.login).toBe("google");
    expect(profile.class === "subs" && profile.sites.map((s) => s.id)).toEqual(["runpod", "figma"]);
    // And the account host really is claimed, rather than parsing and routing
    // nowhere — which is what the first version of this feature did.
    expect(claimedDomains(profile)).toContain("myaccount.google.com");
  });

  it("refuses a site given a port, as the section says", () => {
    expect(
      problems(documented((p) => (p.sites[0].cdp_port = 7799))).join(" "),
    ).toMatch(/cdp_port/);
  });

  it("refuses reachable without grant_sessions: false, and allows it with, as the section says", () => {
    expect(
      problems(documented((p) => (p.reachable_by_consumers = true))).join(" "),
    ).toMatch(/grant_sessions: false/);
    expect(
      problems(
        documented((p) => {
          p.reachable_by_consumers = true;
          p.grant_sessions = false;
        }),
      ),
    ).toEqual([]);
  });

  it("requires the clear_session_after_takeover the section says is required", () => {
    expect(
      problems(documented((p) => (p.google_sso.clear_session_after_takeover = true))).join(" "),
      // Matched on the words rather than the key: `problems()` keeps the
      // messages and drops the paths, and the key name lives in the path.
    ).toMatch(/clearing its Google session/);
  });
});
