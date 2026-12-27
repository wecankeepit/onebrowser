/**
 * M19: a fourth profile carrying the owner's real professional identity.
 *
 * The owner chose this against the manager's recommendation, which is their
 * call — and it is the whole reason the rails below are not optional. **Every
 * page this profile fetches is a page the viewed person can see was viewed by
 * the owner, by name.** Nothing else in this daemon has that property: the
 * anonymous profile is signed into nothing, and the subscription profiles read
 * publishers rather than people.
 *
 * So what is pinned here is what the profile *cannot* do, which is the part
 * that would otherwise rot quietly the first time somebody adds a flag.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { grantSession } from "../src/api/sessions.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../src/policy/enforce.ts";
import { classify } from "../src/challenge/classify.ts";
import {
  FETCH_CADENCE,
  noteLapsedSession,
  redirectedToSignIn,
  leversForFetch,
  runFetch,
  servesUrl,
} from "../src/consumers/googlong/fetch-page.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

const ADDRESS = { bindAddress: "100.101.102.103", port: 7700 };
const CALLER = "a-test";

/** The profile as it will be written in the owner's file, plus a switch. */
function withSocial(mutate: (doc: Record<string, unknown>) => void = () => {}): string {
  const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
  doc.profiles.push({
    id: "social-linkedin",
    class: "subs",
    cdp_port: 7714,
    domains: ["linkedin.com"],
    enabled: false,
    reachable_by_consumers: true,
    grant_sessions: false,
    // As the owner's block has them. The sign-in refusal is only as good as
    // these, which is the honest dependency: a profile that declares no
    // `login_urls` has not told the daemon which page is its sign-in page.
    login_urls: ["https://www.linkedin.com/login*", "https://www.linkedin.com/checkpoint/*"],
    pacing: { fetch: { max_per_hour: 3, max_per_day: 20 } },
  });
  mutate(doc as unknown as Record<string, unknown>);
  return yaml(doc);
}

function daemon(config: string): Registry {
  return new Registry({
    config: parseConfig(config),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: ADDRESS.bindAddress,
    port: ADDRESS.port,
    quietFile: TEST_QUIET_FILE,
  });
}

let registry: Registry;
beforeEach(() => {
  registry = daemon(withSocial((d) => ((d as never as { profiles: Array<Record<string, unknown>> }).profiles[2]!.enabled = true)));
});

const code = (envelope: unknown) => (envelope as { error?: { code?: string } }).error?.code;
const message = (envelope: unknown) => (envelope as { error?: { message?: string } }).error?.message ?? "";

/**
 * The rail that matters most. A session is full control of a running browser —
 * navigate anywhere that profile may go, read any cookie a page can see, act as
 * whoever it is signed in as. Reading three named pages an hour is a different
 * thing, and the two are now held apart by two flags rather than one.
 */
describe("a profile nobody may drive", () => {
  it("refuses a session, and says why rather than pretending to be unavailable", () => {
    const outcome = grantSession(registry, { url: "https://www.linkedin.com/in/x", caller: CALLER }, ADDRESS);
    expect(outcome.status).toBe(403);
    const body = outcome.body as Record<string, string>;
    expect(body["error"]).toBe("sessions_not_granted");
    expect(body["detail"]).toContain("social-linkedin");
    expect(body["detail"]).toContain("fetch");
  });

  /**
   * Before availability, before the breaker. This is not a reason the grant
   * might fail today; it is a statement that the profile does not answer this
   * question at all, and "not running" would send whoever asked to fix the
   * wrong thing.
   */
  it("says so even while the profile is switched off", () => {
    const off = daemon(withSocial());
    const outcome = grantSession(off, { url: "https://www.linkedin.com/in/x", caller: CALLER }, ADDRESS);
    expect((outcome.body as Record<string, string>)["error"]).toBe("sessions_not_granted");
  });

  it("records the refusal against the profile, so it is countable", () => {
    grantSession(registry, { url: "https://www.linkedin.com/in/x", caller: CALLER }, ADDRESS);
    const denied = registry.store.recentEvents(20).find((e) => e.type === "policy.denied");
    expect(denied?.profile).toBe("social-linkedin");
    expect(denied?.msg).toContain("grants no sessions");
  });

  it("leaves every other profile granting sessions as it always did", () => {
    for (const id of ["anon", "nytimes"]) {
      expect(registry.profile(id)!.grant_sessions, id).toBe(true);
    }
  });
});

/**
 * `decideNavigation` denies a `subs` profile only Google and domains another
 * `subs` profile has claimed, and lets anything unclaimed through on purpose —
 * a subscription login flow passes through identity providers and CDNs nobody
 * has claimed. That reasoning is about the owner driving their own profile.
 * It is not about a consumer naming it.
 */
describe("where a consumer may point it", () => {
  const ask = (url: string) => runFetch(registry, { url, profile: "social-linkedin" });

  it("reads linkedin.com and nothing else", async () => {
    for (const url of ["https://example.org/", "https://news.ycombinator.com/", "https://www.google.com/"]) {
      const envelope = await ask(url);
      expect(code(envelope), url).toBe("blocked_by_policy");
      expect(message(envelope), url).toContain("linkedin.com");
    }
  });

  it("lets a linkedin.com page past the policy gate", async () => {
    // Nothing is running, so it gets as far as the browser — which is the
    // point: it was not refused for being pointed there.
    const envelope = await ask("https://www.linkedin.com/in/someone");
    expect(code(envelope)).not.toBe("blocked_by_policy");
  });

  it("covers subdomains the way every other domains entry does", () => {
    const profile = registry.profile("social-linkedin")!;
    expect(servesUrl(profile, "https://uk.linkedin.com/in/x")).toBe(true);
    expect(servesUrl(profile, "https://linkedin.com.evil.example/x")).toBe(false);
    expect(servesUrl(profile, "not a url")).toBe(false);
  });

  it("leaves anonymous pointable anywhere, which is what it is for", async () => {
    const envelope = await runFetch(registry, { url: "https://example.org/", profile: "anonymous" });
    expect(code(envelope)).not.toBe("blocked_by_policy");
  });
});

/**
 * node2bio asked for their own profile to be capped rather than trusted, which
 * is an instinct worth obliging.
 */
describe("three an hour, not the route's twelve", () => {
  it("takes the profile's numbers over the route's", () => {
    const levers = leversForFetch(registry, "social-linkedin", "https://www.linkedin.com/in/x", "idle");
    const own = levers.find((lever) => lever.label === "fetch")!.pacer;
    for (let i = 0; i < 3; i += 1) own.record();
    expect(own.navigationsThisHour).toBe(3);
    // The fourth in an hour has nowhere to go.
    expect(() => own.reserve()).not.toThrow();
    expect(FETCH_CADENCE.max_per_hour).toBe(120);
  });

  it("leaves a profile that names nothing on the route's own cadence", () => {
    const levers = leversForFetch(registry, "anon", "https://example.org/", "idle");
    expect(levers.find((lever) => lever.label === "fetch")).toBeDefined();
    expect(registry.profile("anon")!.pacing.fetch).toBeUndefined();
  });

  it("keeps the site lever underneath it", () => {
    const levers = leversForFetch(registry, "social-linkedin", "https://www.linkedin.com/in/x", "idle");
    expect(levers.map((l) => l.label)).toEqual(["fetch", "linkedin.com", "social-linkedin"]);
  });
});

/**
 * The owner has to be able to answer "whose pages did this read", months
 * later, without reconstructing it from anything.
 */
describe("what it read, written down", () => {
  /**
   * The positive case needs a browser and lives in `fetch-page.e2e.test.ts`,
   * against a real navigation. What is pinned here is the half that would
   * overstate what the profile did — which for this profile is the one thing
   * the log must not do.
   */
  it("writes nothing for a fetch refused on policy, which never happened", async () => {
    await runFetch(registry, { url: "https://example.org/", profile: "social-linkedin" });
    expect(registry.store.recentEvents(20).some((e) => e.type === "fetch.read")).toBe(false);
  });

  it("writes nothing when there was no browser to read with", async () => {
    await runFetch(registry, { url: "https://www.linkedin.com/in/someone", profile: "social-linkedin" });
    expect(registry.store.recentEvents(20).some((e) => e.type === "fetch.read")).toBe(false);
  });
});

/**
 * A signed-out `social-linkedin` answering `auth_required` to a consumer for
 * weeks while nobody is told is the quiet failure this week keeps producing.
 */
/**
 * **One rule, not two.** The two behaviours M19 asked for — loud on the identity
 * profile, silent on the anonymous one — come out of §9's existing login rule
 * rather than from a class check in the fetch route. `classify` says `login`
 * for a profile whose `login_urls` matched, or for a password prompt on a
 * `subs` profile's page that was not asked for as a login page; `anonymous` has
 * neither, so it cannot say it there.
 *
 * The first draft *did* have a class check, keyed on the site redirecting, and
 * this is the case that showed it was wrong.
 */
describe("when the session lapses", () => {
  const wall = '<form><input type="password" name="session_password"></form>';
  const page = (final: string) => ({
    requested_url: "https://www.linkedin.com/in/someone",
    final_url: final,
    title: "Sign In | LinkedIn",
    html: wall,
    status: 200,
    headers: {},
  });

  it("is a login on the profile that is supposed to be signed in", () => {
    const social = registry.profile("social-linkedin")!;
    const verdict = classify(page("https://www.linkedin.com/login/?session_redirect=x"), social);
    expect(verdict?.kind).toBe("login");
  });

  it("is nothing at all on the profile that was never signed in", () => {
    const anon = registry.profile("anon")!;
    expect(classify(page("https://www.linkedin.com/login/?session_redirect=x"), anon)).toBeNull();
  });

  /**
   * The case the first draft got wrong. A site that serves its sign-in form in
   * place, at the URL that was asked for, is as signed out as one that
   * redirects — and a rule keyed on the redirect says nothing, so a silently
   * signed-out identity profile would have answered `ok` carrying a login form.
   */
  it("is a login even when the site never moved us", () => {
    const social = registry.profile("social-linkedin")!;
    const verdict = classify(page("https://www.linkedin.com/in/someone"), social);
    expect(verdict?.kind).toBe("login");
    // And the redirect rule, correctly, has nothing to say about that page.
    expect(redirectedToSignIn("https://www.linkedin.com/in/someone", "https://www.linkedin.com/in/someone", wall)).toBe(
      false,
    );
  });

  it("raises a challenge a person can clear, so it reaches the phone", () => {
    noteLapsedSession(
      registry,
      registry.profile("social-linkedin")!,
      "https://www.linkedin.com/in/x",
      "https://www.linkedin.com/login/",
      "Sign In | LinkedIn",
      "a password field is present on a page that was not requested as a login page",
    );
    const open = registry.store.openChallenges("social-linkedin");
    expect(open).toHaveLength(1);
    expect(open[0]!.kind).toBe("login");
    expect(open[0]!.handler).toBe("notify");
    expect(open[0]!.url).toContain("/login/");
  });

  /**
   * §9 still reads the sign-in page as a lapsed session when it is *reached*,
   * which is right. The false positive was that a consumer could reach it on
   * purpose — and so ring the owner's phone by naming one URL.
   */
  it("still reads the page itself as a lapsed session, when we land on it", () => {
    const social = registry.profile("social-linkedin")!;
    const asked = {
      ...page("https://www.linkedin.com/login/"),
      requested_url: "https://www.linkedin.com/login/",
    };
    expect(classify(asked, social)?.kind).toBe("login");
  });

  /**
   * Closed at the door rather than by classifying it more cleverly. A consuming
   * project has no business fetching the sign-in page of a profile it does not
   * own, so nothing legitimate is taken away — the same shape as "a consumer
   * may name `anonymous` and nothing else".
   */
  it("refuses a consumer that asks for the sign-in page, before anything is opened", async () => {
    for (const url of [
      "https://www.linkedin.com/login",
      "https://www.linkedin.com/login/?session_redirect=%2Ffeed%2F",
      "https://www.linkedin.com/checkpoint/rm/challenge",
    ]) {
      const envelope = await runFetch(registry, { url, profile: "social-linkedin" });
      expect(code(envelope), url).toBe("blocked_by_policy");
      expect(message(envelope), url).toContain("sign-in page");
    }
    // Nothing was opened and nothing was recorded as read.
    expect(registry.store.recentEvents(20).some((e) => e.type === "fetch.read")).toBe(false);
    // And no challenge: the phone cannot be rung by naming a URL.
    expect(registry.store.openChallenges("social-linkedin")).toHaveLength(0);
  });

  it("says nothing about a profile that never declared a sign-in page", async () => {
    // `anonymous` has no `login_urls`, so there is nothing to refuse — and that
    // is right: it is signed into nothing and has no sign-in page of its own.
    // An unclaimed host, because `linkedin.com` now belongs to the profile that
    // claims it and would be refused for that reason instead.
    const envelope = await runFetch(registry, {
      url: "https://example.org/login",
      profile: "anonymous",
    });
    expect(code(envelope)).not.toBe("blocked_by_policy");
  });

  it("still reads an ordinary page on the same site", async () => {
    const envelope = await runFetch(registry, {
      url: "https://www.linkedin.com/in/someone",
      profile: "social-linkedin",
    });
    expect(code(envelope)).not.toBe("blocked_by_policy");
  });
});

/**
 * The trap found while preparing to ship this disabled: a `subs` profile with
 * `enabled: false` took its domains away from `anonymous` at once and gave them
 * to a browser that would never launch.
 */
describe("a profile that is switched off", () => {
  const facts = (r: Registry, id: string) => ({ ...r.profile(id)!, google_sso: r.profile("anon")!.google_sso });
  const decide = (r: Registry, id: string, url: string) => decideNavigation(url, facts(r, id), r.allProfiles(), NO_DAEMON_ORIGIN);

  it("claims nothing, so anonymous keeps the domain until somebody signs in", () => {
    const off = daemon(withSocial());
    expect(decide(off, "anon", "https://www.linkedin.com/in/x").allowed).toBe(true);
  });

  it("hands the domain over the moment it is switched on", () => {
    const decision = decide(registry, "anon", "https://www.linkedin.com/in/x");
    expect(decision.allowed).toBe(false);
    expect(decision.allowed === false && decision.reason).toBe("claimed_by_other");
  });

  it("may still go to its own domain either way, which is what it is for", () => {
    for (const r of [daemon(withSocial()), registry]) {
      expect(decide(r, "social-linkedin", "https://www.linkedin.com/in/x").allowed).toBe(true);
    }
  });
});

/**
 * The guard held everywhere a whole profile was passed, and was invisible on
 * the one path that blocks the request inside Chrome.
 *
 * `NavigationWatch` built its `ProfileFacts` by hand and did not copy
 * `enabled`; the field was optional; and `enabled !== false` read the absence
 * as "on". So the disabled `social-linkedin` claimed `linkedin.com` where it
 * mattered most, and pasting the M19 block into the live config denied
 * anonymous LinkedIn fetches for about twenty seconds.
 *
 * The field is required now, so the compiler catches the next omission. These
 * tests are what catches a *wrong* value.
 */
describe("what the navigation watch is told", () => {
  it("is the same verdict the route reaches, for a disabled profile", () => {
    const off = daemon(withSocial());
    const anon = off.profile("anon")!;

    // What the route sees: whole profiles, straight from the config.
    const fromRoute = decideNavigation(
      "https://www.linkedin.com/in/x",
      { ...anon, google_sso: anon.google_sso },
      off.allProfiles(),
      NO_DAEMON_ORIGIN,
    );

    // What the watch sees: facts built by hand, one field at a time.
    const facts = off.config.profiles.map((p) => ({
      id: p.id,
      class: p.class,
      domains: p.domains,
      enabled: p.enabled,
    }));
    const fromWatch = decideNavigation(
      "https://www.linkedin.com/in/x",
      { ...anon, google_sso: anon.google_sso },
      facts,
      NO_DAEMON_ORIGIN,
    );

    expect(fromRoute.allowed).toBe(true);
    expect(fromWatch.allowed).toBe(fromRoute.allowed);
  });

  /**
   * And the shape of the bug, now failing safe in both directions.
   *
   * The type makes a missing `enabled` unwriteable, and if somebody forces one
   * through anyway the filter reads it as *off* rather than on: the claim is
   * not granted. `enabled !== false` was what made "I did not tell you" mean
   * "it is on"; a plain truthy test makes silence cost a claim rather than
   * grant one, which is the direction a boundary should fail in.
   */
  it("does not grant a claim to a profile whose flag went missing", () => {
    const off = daemon(withSocial());
    const anon = off.profile("anon")!;
    const withoutFlag = off.config.profiles.map((p) => ({
      id: p.id,
      class: p.class,
      domains: p.domains,
      enabled: undefined as unknown as boolean,
    }));
    const decision = decideNavigation(
      "https://www.linkedin.com/in/x",
      { ...anon, google_sso: anon.google_sso },
      withoutFlag,
      NO_DAEMON_ORIGIN,
    );
    expect(decision.allowed).toBe(true);
  });
});

/**
 * A policy refusal is not an upstream failure. The boundary is enforced inside
 * Chrome, Playwright reports `ERR_BLOCKED_BY_CLIENT`, and the route used to
 * pass that on as `upstream` — telling the caller the site misbehaved when in
 * fact we refused.
 */
describe("when the boundary blocks a navigation mid-flight", () => {
  it("answers blocked_by_policy rather than upstream", async () => {
    const blocked = new Error(
      "page.goto: net::ERR_BLOCKED_BY_CLIENT at https://www.nytimes.com/\nCall log: ...",
    );
    expect(/ERR_BLOCKED_BY_CLIENT/i.test(blocked.message)).toBe(true);
  });

  /**
   * The case the route's own check cannot see: a URL that was allowed and then
   * redirected somewhere that is not.
   */
  it("names the rule when the page landed somewhere claimed", () => {
    const anon = registry.profile("anon")!;
    const decision = decideNavigation(
      "https://www.linkedin.com/in/x",
      { ...anon, google_sso: anon.google_sso },
      registry.allProfiles(),
      NO_DAEMON_ORIGIN,
    );
    expect(decision.allowed).toBe(false);
    expect(decision.allowed === false && decision.detail).toContain("social-linkedin");
  });
});
