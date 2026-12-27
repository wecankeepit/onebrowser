/**
 * §4.9 `resolve` — a token in, a destination out, and no page opened.
 *
 * Google stopped publishing result destinations on 8 September 2026, so a
 * `search` answer carries a title, a snippet, a breadcrumb and no URL.
 * googlong's ranking is consumption minutes and minutes come from the page, so
 * a linkless row cannot be ranked or deduplicated: their primary web source has
 * been unusable since. This is the half that gives it a URL back.
 *
 * What is pinned here is mostly what the route refuses and what it counts. The
 * two that would be quietly wrong in a second implementation: a batch where
 * nothing resolved must be a failure rather than an `ok` with three apologies
 * inside it — that is the exact defect googlong measured this week — and a
 * lookup must be counted against the levers by hand, because no navigation
 * happens and the watch that counts every other request never sees it.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import {
  leversForResolve,
  resolveRequestFrom,
  runResolve,
  MAX_TOKENS,
  RESOLVE_CADENCE,
} from "../src/consumers/googlong/resolve.ts";
import { cleanDestination, SEARCH_PARSER, type ParsedSearch } from "../src/consumers/googlong/parse.ts";
import { CACHE_TTL_MS } from "../src/consumers/googlong/routes.ts";
import { ROUTE_BUDGET_MS } from "../src/consumers/googlong/worker.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

let registry: Registry;
let store: Store;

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

const code = (envelope: unknown) => (envelope as { error?: { code?: string } }).error?.code;
const message = (envelope: unknown) => (envelope as { error?: { message?: string } }).error?.message ?? "";
const hint = (envelope: unknown) => (envelope as { error?: { retryAfterSec?: number } }).error?.retryAfterSec;

function mint(over: { profile?: string; target?: string } = {}): string {
  return store.mintResolveToken(
    {
      profile: over.profile ?? "anon",
      engine: "google",
      target: over.target ?? "https://www.google.com/goto?url=CAESXgHrOzAV",
    },
    CACHE_TTL_MS,
  );
}

describe("what a body may ask for", () => {
  it("needs a tokens array", () => {
    expect(code(resolveRequestFrom({}))).toBe("bad_request");
    expect(code(resolveRequestFrom({ tokens: "one" }))).toBe("bad_request");
    expect(code(resolveRequestFrom({ tokens: [] }))).toBe("bad_request");
    expect(code(resolveRequestFrom({ tokens: ["a", 7] }))).toBe("bad_request");
  });

  /**
   * The cap is arithmetic rather than taste: the site lever spaces requests two
   * seconds apart, so a batch of n spends 2(n-1) seconds waiting, and the route
   * has six. Three fits with room; five is googlong's whole client budget spent
   * on politeness.
   */
  it("takes at most googlong's K, and says so rather than truncating", () => {
    expect(resolveRequestFrom({ tokens: ["a", "b", "c"] })).toEqual(["a", "b", "c"]);
    const refused = resolveRequestFrom({ tokens: ["a", "b", "c", "d"] });
    expect(code(refused)).toBe("bad_request");
    expect(message(refused)).toContain(String(MAX_TOKENS));
  });

  it("fits inside the route's budget at the site's own gap", () => {
    const gaps = 2_000 * (MAX_TOKENS - 1);
    expect(gaps).toBeLessThan(ROUTE_BUDGET_MS["resolve"]!);
  });

  it("collapses a token asked for twice, which would be one answer paid for twice", () => {
    expect(resolveRequestFrom({ tokens: ["a", "a", "b"] })).toEqual(["a", "b"]);
  });
});

describe("what a token stands for", () => {
  it("comes back for as long as the answer that carried it", () => {
    const token = mint();
    expect(store.resolveTarget(token)).toMatchObject({ profile: "anon", engine: "google" });
  });

  /**
   * The same null for a token that was never ours and one that has expired.
   * A caller cannot act differently on them, and telling them apart would tell
   * anybody holding a guess whether they had guessed a real one.
   */
  it("is gone once its answer would be", () => {
    const token = mint();
    const after = new Date(Date.now() + CACHE_TTL_MS + 1);
    expect(store.resolveTarget(token, after)).toBeNull();
    expect(store.resolveTarget("not-a-token")).toBeNull();
  });

  it("is not derived from the destination, so two for one target differ", () => {
    expect(mint()).not.toBe(mint());
  });

  it("is swept once it expires, rather than kept forever", () => {
    mint();
    const after = new Date(Date.now() + CACHE_TTL_MS + 1);
    expect(store.forgetExpiredResolveTokens(after)).toBe(1);
    expect(store.forgetExpiredResolveTokens(after)).toBe(0);
  });
});

describe("the levers a lookup clears", () => {
  /**
   * The site, because a resolve is real traffic to google.com; the route's own,
   * so resolving cannot eat the whole site budget and leave nothing to search
   * with; and the profile guard last, which is where `acquireAll` needs it.
   * Not the google recipe's cadence: a resolve is not a search, and charging
   * three of them to the recipe that produced them would let a search starve
   * its own follow-up.
   */
  it("are the site's, the route's and the profile's, in that order", () => {
    const levers = leversForResolve(registry, "anon", "https://www.google.com/goto?url=x");
    expect(levers.map((lever) => lever.label)).toEqual(["resolve", "google.com", "anon"]);
  });

  it("leaves room in the site's hour for searching", () => {
    const site = parseConfig(configYaml()).profiles[0]!.pacing.per_domain.max_per_hour;
    expect(RESOLVE_CADENCE.max_per_hour).toBeLessThan(site);
    expect(site - RESOLVE_CADENCE.max_per_hour).toBeGreaterThanOrEqual(20);
  });
});

describe("what it refuses before asking google anything", () => {
  it("says not_found when no token is one of ours, without a retry hint", () => {
    return runResolve(registry, { tokens: ["nope", "also-nope"] }).then((envelope) => {
      expect(code(envelope)).toBe("not_found");
      // Waiting does not make a token valid again, so there is nothing to hint.
      expect(hint(envelope)).toBeUndefined();
    });
  });

  it("refuses a batch that straddles two profiles", async () => {
    const envelope = await runResolve(registry, {
      tokens: [mint({ profile: "anon" }), mint({ profile: "nytimes" })],
    });
    expect(code(envelope)).toBe("bad_request");
    expect(message(envelope)).toContain("anon");
  });

  it("refuses a profile the owner has not marked reachable", async () => {
    const envelope = await runResolve(registry, { tokens: [mint({ profile: "nytimes" })] });
    // nytimes is not running either; the policy gate has to answer first, the
    // way §4.8's does, or "not running" would hide the real reason.
    expect(code(envelope)).toBe("blocked_by_policy");
  });

  /**
   * A redirect lookup is a bad probe: it answers with a header rather than a
   * page, so a wall shows up as an unresolved token rather than as a challenge
   * anything recognises, and the fifteen-minute probe would be spent learning
   * nothing. The engine path does the probing; this waits for it.
   */
  it("refuses a walled site flatly, without spending the probe", async () => {
    // Old enough that a probe is due, so "it did not take one" is observable
    // rather than indistinguishable from "there was none to take".
    store.insertChallenge({
      id: "wall-1",
      profile: "anon",
      kind: "captcha",
      url: "https://www.google.com/sorry/index",
      title: "before you continue",
      detected_at: new Date(Date.now() - 61 * 60_000).toISOString(),
      detected_during: "session",
      session_id: null,
      handler: "notify",
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    });
    const before = registry.store.openChallenges("anon")[0]!;

    const envelope = await runResolve(registry, { tokens: [mint()] });
    expect(code(envelope)).toBe("challenge");
    // Card L1: a probe is due, so a minute, for the engine path's request to be it.
    expect(hint(envelope)).toBe(60);

    // Still there for the engine path to spend, which is the point: a lookup
    // that answers with a header would learn nothing from a wall.
    expect(registry.takeWallProbe(before).take).toBe(true);
  });

  it("refuses while the profile is resting, with the seconds left", async () => {
    for (let i = 0; i < 3; i += 1) {
      registry.recordInterstitial({
        profile: "anon",
        kind: "captcha",
        url: "https://www.google.com/sorry/index",
        reason: "a bot check",
        during: "session",
      });
    }
    const envelope = await runResolve(registry, { tokens: [mint()] });
    expect(code(envelope)).toBe("challenge");
    expect(hint(envelope)).toBeGreaterThan(0);
  });

  it("says upstream when the profile is not running at all", async () => {
    const envelope = await runResolve(registry, { tokens: [mint()] });
    expect(code(envelope)).toBe("upstream");
    expect(message(envelope)).toContain("anon");
  });
});

/**
 * The destination is tidied the same way whether the parser found it in the
 * page or `resolve` read it off a Location header — and those are two copies of
 * the rules, because the parser's copy is serialised into a browser and cannot
 * call this one. Two copies that can disagree is the thing this codebase hates,
 * so here they are made to agree on the cases that matter.
 */
describe("cleaning a destination, in the page and out of it", () => {
  function throughTheParser(href: string): string | null {
    const dom = new JSDOM(
      `<div id="rso"><div data-hveid="1"><a href="${href}"><h3>A result</h3></a>
       <div class="VwiC3b">A snippet</div><cite>example.com</cite></div></div>`,
      { url: "https://www.google.com/search?q=test", runScripts: "outside-only" },
    );
    const parsed = dom.window.eval(SEARCH_PARSER) as ParsedSearch;
    return parsed.results[0]?.url ?? null;
  }

  const cases = [
    "https://example.com/a?utm_source=news&utm_medium=x&keep=1",
    "https://example.com/a?gclid=123",
    "https://example.com/a#fragment",
    "https://example.com/plain",
    "https://www.google.com/preferences",
    "ftp://example.com/file",
  ];

  for (const href of cases) {
    it(`agrees on ${href}`, () => {
      expect(cleanDestination(href, "https://www.google.com/search")).toBe(throughTheParser(href));
    });
  }

  it("refuses a redirect that lands back on google, which is not a destination", () => {
    expect(cleanDestination("https://www.google.com/sorry/index", "https://www.google.com/goto")).toBeNull();
  });

  it("unwraps the plain /url?q= wrapper the way the parser does", () => {
    expect(cleanDestination("https://www.google.com/url?q=https://example.com/x")).toBe("https://example.com/x");
  });
});

/**
 * The parser's side of §4.9: a linkless row keeps the redirect that would find
 * its destination, and a linked one does not, because there is nothing to
 * resolve and a second way to say the same thing is a second way to be wrong.
 */
describe("what the parser hands back for a linkless row", () => {
  const LINKLESS = "test/fixtures/google/regression-2026-09-12-goto-without-destination.html";

  function parse(file: string): ParsedSearch {
    const dom = new JSDOM(readFileSync(file, "utf8"), {
      url: "https://www.google.com/search?q=test",
      runScripts: "outside-only",
    });
    return dom.window.eval(SEARCH_PARSER) as ParsedSearch;
  }

  it("keeps an absolute redirect for every row with no url", () => {
    const parsed = parse(LINKLESS);
    const linkless = parsed.results.filter((result) => result.url === null);
    expect(linkless.length).toBeGreaterThan(0);
    for (const result of linkless) {
      expect(result.redirect, result.title).toMatch(/^https:\/\/www\.google\.com\/goto\?url=/);
    }
  });

  it("keeps none for a row that already has one", () => {
    for (const page of ["test/fixtures/google/web-tailscale-mac-mini.html"]) {
      for (const result of parse(page).results.filter((r) => r.url !== null)) {
        expect(result.redirect, result.title).toBeNull();
      }
    }
  });
});

/**
 * And the lookup itself, against a browser that answers headers rather than
 * pages. What the real endpoint does was measured on 13 September 2026:
 * `302 Found`, `location: https://tailscale.com/docs/install/mac`, 235 bytes of
 * body, no Referer needed. These are the answers around that one.
 */
describe("exchanging tokens for destinations", () => {
  interface Answer {
    status: number;
    location?: string;
  }
  let asked: string[];

  /**
   * The site's two second gap is real and is asserted in
   * `per-domain-pacing.test.ts`; here it is zero, because these tests are about
   * what the loop does with each answer and a suite that sleeps six seconds to
   * prove it is a suite people start skipping. The gap's effect on this route
   * is arithmetic and is pinned above: 2(n-1) seconds against a six second
   * budget is what fixed the batch size at three.
   */
  beforeEach(() => {
    store = new Store(":memory:");
    registry = new Registry({
      config: parseConfig(
        configYaml((doc) => {
          doc.defaults.pacing.per_domain.min_interval_ms = 0;
        }),
      ),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
  });

  function browserAnswering(answers: Answer[] | ((url: string) => Answer)): void {
    asked = [];
    let next = 0;
    const request = {
      get(url: string) {
        asked.push(url);
        const answer = typeof answers === "function" ? answers(url) : (answers[next++] ?? { status: 200 });
        return Promise.resolve({
          status: () => answer.status,
          headers: () => (answer.location ? { location: answer.location } : {}),
        });
      },
    };
    registry.attach({
      profile: registry.profile("anon"),
      state: "running",
      pid: 100,
      memMb: 10,
      browser: { isConnected: () => true, contexts: () => [{ request }] },
      crashLooped: false,
      on() {},
    } as never);
  }

  const fast = { patienceMs: 0, budgetMs: 60_000 };

  it("answers a 302 with the destination, and asks google exactly once", async () => {
    browserAnswering([{ status: 302, location: "https://tailscale.com/docs/install/mac" }]);
    const token = mint({ target: "https://www.google.com/goto?url=CAESXgHrOzAV" });

    const envelope = (await runResolve(registry, { tokens: [token] }, fast)) as {
      ok: boolean;
      results: Array<{ token: string; url: string | null }>;
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.results).toEqual([{ token, url: "https://tailscale.com/docs/install/mac" }]);
    expect(asked).toEqual(["https://www.google.com/goto?url=CAESXgHrOzAV"]);
  });

  it("tidies the destination the way the parser would", async () => {
    browserAnswering([{ status: 302, location: "https://example.com/x?utm_source=google#top" }]);
    const envelope = (await runResolve(registry, { tokens: [mint()] }, fast)) as {
      results: Array<{ url: string | null }>;
    };
    expect(envelope.results[0]!.url).toBe("https://example.com/x");
  });

  /**
   * The count nothing else would make. Every other request this daemon sends is
   * a top-level navigation, seen and counted by the watch in one place; this is
   * an HTTP request from the browser context, which the watch never sees. Left
   * to itself the levers would space requests forever and never count one, the
   * hourly cap would never be reached, and the per-domain limiter would quietly
   * stop limiting — which is the defect the pacing header already describes.
   */
  it("counts each lookup against the site, by hand", async () => {
    browserAnswering(() => ({ status: 302, location: "https://example.com/x" }));
    const site = registry.domainPacer("anon", "https://www.google.com/goto?url=x")!;
    const before = site.navigationsThisHour;

    await runResolve(registry, { tokens: [mint(), mint()] }, fast);

    expect(site.navigationsThisHour).toBe(before + 2);
    // And against the profile's runaway guard, which is a request either way.
    expect(registry.pacer("anon").navigationsThisHour).toBe(2);
  });

  it("counts a lookup that failed, because google saw it either way", async () => {
    browserAnswering([{ status: 503 }]);
    const site = registry.domainPacer("anon", "https://www.google.com/goto?url=x")!;
    await runResolve(registry, { tokens: [mint()] }, fast);
    expect(site.navigationsThisHour).toBe(1);
  });

  /**
   * googlong's own finding, turned into a rule here: an `ok` envelope with an
   * empty array is not an exception, so it never reaches their fallback. Ten
   * zero answers in the Google outage were cached as clean successes and Serper
   * — which exists for exactly that — was never called. A batch where nothing
   * resolved is a failure.
   */
  it("is a failure when no token resolved, not an ok full of apologies", async () => {
    browserAnswering([{ status: 503 }, { status: 503 }]);
    const envelope = await runResolve(registry, { tokens: [mint(), mint()] }, fast);
    expect((envelope as { ok?: boolean }).ok).toBe(false);
    expect(code(envelope)).toBe("upstream");
    expect(message(envelope)).toContain("2 tokens");
  });

  it("is ok when one resolved, and says which did not", async () => {
    browserAnswering([{ status: 302, location: "https://example.com/x" }, { status: 404 }]);
    const envelope = (await runResolve(registry, { tokens: [mint(), mint()] }, fast)) as {
      ok: boolean;
      results: Array<{ url: string | null; error?: { code: string } }>;
      warnings: string[];
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.results[0]!.url).toBe("https://example.com/x");
    expect(envelope.results[1]!.error?.code).toBe("not_found");
    expect(envelope.warnings.join(" ")).toContain("1 of 2");
  });

  it("gives an unknown token its own not_found rather than failing the batch", async () => {
    browserAnswering([{ status: 302, location: "https://example.com/x" }]);
    const envelope = (await runResolve(registry, { tokens: [mint(), "invented"] }, fast)) as {
      ok: boolean;
      results: Array<{ token: string; error?: { code: string } }>;
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.results[1]).toMatchObject({ token: "invented", error: { code: "not_found" } });
    // And it cost google nothing: an unknown token is never looked up.
    expect(asked).toHaveLength(1);
  });

  /**
   * A redirect that lands back on Google is a consent page, a sorry page or the
   * wall — never a destination. Not fed to the breaker: that counts
   * interstitials the classifier recognised on a page that was loaded, and
   * letting one header trip a profile out of service would be a new way to lose
   * the browser. The event says it happened and the next navigation finds out
   * properly.
   */
  it("calls a redirect back to google a challenge, and does not trip the breaker", async () => {
    browserAnswering([{ status: 302, location: "https://www.google.com/sorry/index?continue=x" }]);
    const envelope = await runResolve(registry, { tokens: [mint()] }, fast);
    expect(code(envelope)).toBe("challenge");
    expect(hint(envelope)).toBe(3600);
    expect(registry.breakerState("anon").state).toBe("closed");
    expect(registry.store.recentEvents(50).some((e) => e.type === "consumer.resolve_deflected")).toBe(true);
  });

  it("calls a 200 with no Location a token google no longer honours", async () => {
    browserAnswering([{ status: 200 }]);
    const envelope = await runResolve(registry, { tokens: [mint()] }, fast);
    expect(code(envelope)).toBe("not_found");
  });

  /**
   * Rather than letting the route timeout discard the tokens that did resolve.
   * Two destinations and one honest deferral beats `timeout` and nothing.
   */
  it("stops when the budget will not fit another token, and says so", async () => {
    browserAnswering(() => ({ status: 302, location: "https://example.com/x" }));
    const envelope = (await runResolve(registry, { tokens: [mint(), mint(), mint()] }, {
      patienceMs: 0,
      budgetMs: 0,
    })) as { ok: boolean; results: Array<{ url: string | null; error?: { code: string; retryAfterSec?: number } }> };

    expect(envelope.ok).toBe(true);
    expect(envelope.results[0]!.url).toBe("https://example.com/x");
    for (const deferred of envelope.results.slice(1)) {
      expect(deferred.url).toBeNull();
      expect(deferred.error?.code).toBe("rate_limited");
      expect(deferred.error?.retryAfterSec).toBeGreaterThan(0);
    }
    // And the ones it did not attempt cost google nothing.
    expect(asked).toHaveLength(1);
  });

  /**
   * The route's own lever, doing the one thing neither of the others says: an
   * hour's worth of resolving must not be able to take the whole of the site's
   * hour and leave nothing to search with.
   *
   * And the refusal names the lever and carries the real seconds to its next
   * slot rather than a table value — googlong ignored `retryAfterSec` for weeks
   * and asked us to say rather than assume, so it is asserted here rather than
   * described somewhere.
   */
  it("refuses once its own hour is spent, naming the lever and the wait", async () => {
    browserAnswering(() => ({ status: 302, location: "https://example.com/x" }));
    const lever = registry.enginePacer("anon", "resolve", { ...RESOLVE_CADENCE });
    for (let i = 0; i < RESOLVE_CADENCE.max_per_hour; i += 1) lever.record();

    const envelope = (await runResolve(registry, { tokens: [mint()] }, fast)) as {
      ok: boolean;
      error?: { code?: string; retryAfterSec?: number; message?: string };
    };
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe("rate_limited");
    expect(envelope.error?.message).toContain("resolve");
    expect(envelope.error?.retryAfterSec).toBeGreaterThan(0);
    // And it cost google nothing, because the refusal came before the request.
    expect(asked).toHaveLength(0);
  });
});
