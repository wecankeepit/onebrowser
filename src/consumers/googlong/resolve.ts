/**
 * Exchanging a token for the destination behind one linkless result, §4.9.
 *
 * Google stopped publishing result destinations on 8 September 2026. The page
 * carries `/goto?url=<opaque payload>` and resolves the payload server-side
 * when a person clicks, so `search` can return a title, a snippet and a
 * breadcrumb but no URL. googlong's whole product sorts on consumption minutes,
 * which come from fetching the page, so a linkless row cannot be ranked, cannot
 * be deduplicated against their nine other sources, and cannot be shown. Their
 * primary web source has been unusable for five days.
 *
 * This is the other half. `search` mints one token per linkless result;
 * `resolve` takes a small batch of them back and answers with the destinations.
 * The bound is theirs: at most K per search, chosen after fusion, only for the
 * rows that survived deduplication — so a search costs one navigation and a
 * handful of redirect lookups rather than one lookup per result.
 *
 * **It does not render the destination.** Measured on 13 September 2026 against
 * the real endpoint: a plain GET with redirects disabled answers
 * `302 Found`, `location: https://tailscale.com/docs/install/mac`, and a 235
 * byte body. No Referer is needed. The redirect's target is the entire answer,
 * so loading the page as well would be slower and more than anyone asked for.
 *
 * **What it costs the site, and why it lands where it does.** A resolve is real
 * traffic to google.com from the profile, so it takes a slot on the per-domain
 * lever exactly as a navigation does — 2 s apart, 60 an hour, 400 a day. It is
 * charged at full weight and not discounted for being small: how much Google
 * minds is Google's business, not ours to estimate. It does **not** touch the
 * google recipe's cadence, because it is not a search; charging three resolves
 * to the recipe that produced them would let a search starve its own follow-up
 * out of the engine's forty an hour. And it has one lever of its own, for the
 * single thing neither of the others says: that resolving must not consume the
 * whole site budget and leave nothing to search with.
 *
 *   googlong, at their stated volume — 15 searches a day, K = 3
 *     45 resolves a day against 200, and 60 requests a day to google.com
 *     against the site's 400. Nothing binds.
 *
 *   googlong's busiest measured hour — 32 searches
 *     32 + 96 wanted against the site's 60. The site lever binds, both
 *     searches and resolves are refused with the real seconds to the next
 *     slot, and their fallback carries the rest. That is the lever working.
 */
import { noteStoppedWall } from "../../challenge/check-gate.ts";
import type { Registry } from "../../registry/index.ts";
import { acquireAll, PacedError, type Lever } from "../../policy/pacing.ts";
import { failure, statusFailure, success, type Envelope, type ErrorCode } from "./envelope.ts";
import { cleanDestination } from "./parse.ts";
import { Deadline } from "./fetch-page.ts";
import { PACING_PATIENCE_MS, ROUTE_BUDGET_MS } from "./worker.ts";
import { WALL_LADDER_SEC, wallRetryAfterSec, wallState, wallWords } from "../../challenge/ladder.ts";
import { pendingChallengeFor } from "../../challenge/pending.ts";
import { registrableOf } from "../../policy/resolve.ts";
import { searchProfileRefusal } from "./fetch.ts";

/**
 * How many tokens one call may carry.
 *
 * Three, because three is what googlong resolves per search after fusion, and
 * because the binding constraint is arithmetic rather than taste: the site
 * lever spaces requests two seconds apart, and a batch of n therefore spends
 * 2(n-1) seconds waiting. At n = 3 that is four seconds inside a six second
 * budget against their eight second client budget. At n = 5 it is eight, which
 * is their whole budget spent on politeness.
 *
 * Raising it means either raising their budget or deciding that a 235 byte
 * redirect lookup should not be spaced like a page load. Both are decisions for
 * the two projects together, not for whichever of us edits this constant.
 */
export const MAX_TOKENS = 3;

/**
 * The route's own lever: resolving must not eat the whole site budget.
 *
 * google.com allows 60 an hour across everything. Without this, twenty batches
 * of three would take all sixty and every search would be refused by the
 * follow-ups to searches that already happened. Forty leaves twenty, which is
 * half of what the google recipe is allowed to ask for in an hour.
 *
 * No gap of its own. Spacing belongs to the lever that knows which site it is
 * spacing, and that is the per-domain one.
 */
export const RESOLVE_CADENCE = {
  min_interval_ms: 0,
  jitter_ms: 0,
  max_per_hour: 40,
  max_per_day: 200,
} as const;

/**
 * What one token's lookup is allowed to need before it is not worth starting.
 *
 * The site's two second gap plus room for the request itself. A batch stops
 * rather than starting a token it cannot finish, and says so — see `runResolve`.
 */
export const PER_TOKEN_MS = 2_600;

/** Redirects disabled, and short: this is one header, not a page. */
export const LOOKUP_TIMEOUT_MS = 8_000;

/** What happened to one token, in the order §4.9 lists them. */
export interface ResolvedToken {
  token: string;
  /** The destination, or null when this token did not produce one. */
  url: string | null;
  /** Absent on success; §3's code otherwise, so a caller can act per token. */
  error?: { code: ErrorCode; message: string; retryAfterSec?: number };
}

/** §4.9: validate a body into the tokens it names. */
export function resolveRequestFrom(body: Record<string, unknown>): string[] | Envelope {
  const given = body["tokens"];
  if (!Array.isArray(given)) return failure("bad_request", 'the body must carry a "tokens" array');
  if (given.length === 0) return failure("bad_request", '"tokens" must name at least one token');
  if (given.length > MAX_TOKENS) {
    return failure(
      "bad_request",
      `"tokens" may name at most ${MAX_TOKENS}; this one named ${given.length}`,
    );
  }
  const tokens: string[] = [];
  for (const token of given) {
    if (typeof token !== "string" || token.trim().length === 0) {
      return failure("bad_request", "every token must be a non-empty string");
    }
    // A token appearing twice would be two lookups for one answer, paid for
    // twice on the site lever. The caller gets one entry per token it sent.
    if (!tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

/** The levers one lookup has to clear. See the header for where each comes from. */
export function leversForResolve(registry: Registry, profileId: string, url: string): Lever[] {
  const levers = registry.leversFor(profileId, url);
  return [
    { pacer: registry.enginePacer(profileId, "resolve", { ...RESOLVE_CADENCE }), label: "resolve" },
    ...levers,
  ];
}

export interface ResolveOptions {
  /** Card v3: the queue's own profile list; a token minted on another profile is refused as one not reachable. */
  profileAllowed?: (profileId: string) => boolean;
  patienceMs?: number;
  budgetMs?: number;
  now?: () => number;
}

/**
 * Exchange up to §4.9's batch of tokens for destinations.
 *
 * No page is opened, so this does not claim the profile's one in-flight slot:
 * the rule that serialises navigation exists because two page loads on one
 * browser interfere, and a redirect lookup is an HTTP request beside them. What
 * bounds it is the levers, which is the right place.
 */
export async function runResolve(
  registry: Registry,
  body: Record<string, unknown>,
  options: ResolveOptions = {},
): Promise<Envelope> {
  const now = options.now ?? Date.now;
  const wanted = resolveRequestFrom(body);
  if (!Array.isArray(wanted)) return wanted;

  const known = wanted.map((token) => ({ token, row: registry.store.resolveTarget(token, new Date(now())) }));

  /**
   * Every token in one call must belong to one profile.
   *
   * The guards below — the breaker, the wall, the levers — are all per profile,
   * and a batch that straddled two would have to answer to two of each. Tokens
   * come from one search, so this is a bug on the caller's side rather than a
   * shape they might reasonably want.
   */
  const profiles = [...new Set(known.map((entry) => entry.row?.profile).filter(Boolean))] as string[];
  // Card L1 (worker three's rv13 on v3): a queue with a profile list is told nothing of a token minted elsewhere, not
  // even which profile, and before the mixed-profile message, which would name it.
  if (options.profileAllowed && profiles.some((id) => !options.profileAllowed!(id))) {
    return failure("blocked_by_policy", "not a token this queue may resolve");
  }
  if (profiles.length > 1) {
    return failure("bad_request", `these tokens come from ${profiles.join(" and ")}; ask for one profile at a time`);
  }

  /**
   * Nothing known. Not an error that looks like the site's fault: the tokens
   * expired, or they were never ours. `not_found` is what §4.9 says, and it
   * carries no retry hint because waiting does not make a token valid again.
   */
  if (profiles.length === 0) {
    return failure(
      "not_found",
      wanted.length === 1
        ? "that is not a token this daemon minted, or it has expired"
        : `none of these ${wanted.length} tokens is one this daemon minted, or they have expired`,
    );
  }

  const profileId = profiles[0]!;
  const profile = registry.profile(profileId);
  if (!profile) return failure("blocked_by_policy", `there is no ${profileId} profile`);

  /**
   * Card G2: once Google searching has moved to the search profile, a token minted on another profile (anon's, from
   * before the switch) is not one this daemon answers: resolving it would send that profile to Google's `/url`, a
   * results path it is refused. `not_found`, as an expired token is; they live a day.
   */
  const searchProfile = registry.allProfiles().find((p) => p.class === "subs" && p.google_search === true);
  if (searchProfile && profileId !== searchProfile.id) {
    return failure("not_found", "these tokens were minted before Google searching moved to its own profile; search again");
  }

  /**
   * §4.8's rule, and it applies here for the same reason: a consumer may only
   * reach a profile the owner has marked reachable. A token cannot exist
   * without a consumer request having already run on this profile, so this
   * cannot fail today — but the flag can be turned off between the search and
   * the click, and "it cannot happen" is not a reason to let it through if it
   * does.
   */
  // Card G2: the search profile is never consumer-reachable, yet its own tokens resolve there; a queue's own
  // `profiles` list (card v3) still bounds it.
  const isSearch = profile.class === "subs" && profile.google_search === true;
  if ((!profile.reachable_by_consumers && !isSearch) || (options.profileAllowed && !options.profileAllowed(profileId))) {
    return failure("blocked_by_policy", `the ${profileId} profile is not one a consumer may reach`);
  }
  // Card G2c: the search profile signed out, or its marker not yet measured, is refused here as in the engine path.
  const refusal = searchProfileRefusal(registry, profile);
  if (refusal) return refusal;

  const breaker = registry.breakerState(profileId);
  if (breaker.state === "open") {
    const until = breaker.until ? new Date(breaker.until).getTime() : now();
    return failure(
      "challenge",
      `the ${profileId} profile is resting after an interstitial`,
      Math.max(1, Math.round((until - now()) / 1000)),
    );
  }

  const first = known.find((entry) => entry.row)!.row!;
  /**
   * A wall we already know is there, the same gate the engine path uses — and
   * a flat refusal rather than a probe.
   *
   * `takeWallProbe` exists so one request every fifteen minutes goes through to
   * find out whether a check has lifted. A redirect lookup is a bad probe: it
   * answers with a header rather than a page, so a wall would show up as an
   * unresolved token rather than as a challenge the classifier recognises, and
   * the probe would be spent learning nothing. Let the engine path do the
   * probing; this waits for it.
   */
  const walled = pendingChallengeFor(registry, profileId, first.target);
  if (walled) {
    // Card L1: never a probe here; the seconds and the words are the wall's ladder's (src/challenge/ladder.ts).
    const at = now();
    const state = wallState(walled, at);
    noteStoppedWall(registry, walled, state);
    return failure(
      "challenge",
      wallWords(walled.kind, registrableOf(walled.url) ?? profileId, { ownerMustLook: !state.take && state.ownerMustLook }),
      wallRetryAfterSec(walled, at),
    );
  }

  /**
   * And only now the browser, because everything above is cheaper and more
   * actionable than "not running". The engine path puts its wall check before
   * this for the same reason: `challenge` with a retry tells a consumer what to
   * do, and `upstream` tells it to guess.
   */
  /**
   * A sleeping profile is started rather than refused, M21.
   *
   * Before start-on-demand this said "not running" and meant it. Once a profile
   * can be stopped to give the memory back, that answer would turn a healthy
   * profile into a failed request — so the wake happens here, every caller
   * waits on one start, and only a profile that genuinely cannot come up falls
   * through to the refusal below.
   */
  await registry.ensureAwake(profileId);
  const supervisor = registry.supervisor(profileId);
  const browser = supervisor?.browser;
  if (!browser) return failure("upstream", `the ${profileId} profile is not running`);

  const deadline = new Deadline(options.budgetMs ?? ROUTE_BUDGET_MS["resolve"]!, now());
  const api = (browser.contexts()[0] ?? (await browser.newContext())).request;
  const results: ResolvedToken[] = [];
  const warnings: string[] = [];
  /** Set when a lookup came back pointing at Google itself. See below. */
  let sawGoogle = false;

  for (const entry of known) {
    if (!entry.row) {
      results.push({
        token: entry.token,
        url: null,
        error: { code: "not_found", message: "this is not a token this daemon minted, or it has expired" },
      });
      continue;
    }

    /**
     * Stop rather than start what cannot finish.
     *
     * A batch of three spends four seconds on the site's two second gap alone,
     * and the budget is six. Rather than letting the last token be cut off by
     * the route timeout — which answers `timeout` and discards the two that
     * did resolve — the batch stops and says which ones it did not attempt,
     * with the seconds to ask again. Two destinations and one honest deferral
     * beats nothing at all.
     */
    if (results.length > 0 && deadline.remaining(now()) < PER_TOKEN_MS) {
      results.push({
        token: entry.token,
        url: null,
        error: {
          code: "rate_limited",
          message: "the batch ran out of budget before this token; ask for it again",
          retryAfterSec: Math.max(1, Math.round(PER_TOKEN_MS / 1000)),
        },
      });
      continue;
    }

    const levers = leversForResolve(registry, profileId, entry.row.target);
    try {
      await acquireAll(levers, options.patienceMs ?? PACING_PATIENCE_MS);
    } catch (error) {
      if (error instanceof PacedError) {
        results.push({
          token: entry.token,
          url: null,
          error: {
            code: "rate_limited",
            message: `the next slot for ${error.lever} is at ${error.nextAllowedAt}`,
            retryAfterSec: Math.max(1, Math.round(error.waitMs / 1000)),
          },
        });
        continue;
      }
      results.push({
        token: entry.token,
        url: null,
        error: { code: "upstream", message: (error as Error).message },
      });
      continue;
    }

    /**
     * Counted by hand, because nothing else will count it.
     *
     * Every other request this daemon makes is a top-level navigation, seen by
     * the watch and recorded there in one place. This one is an HTTP request
     * from the browser context, which the watch never sees — so without this
     * the levers would space requests and never count them, the hourly and
     * daily caps would never be reached, and the per-domain limiter would
     * quietly stop limiting. That is the exact defect the pacing header
     * describes, and this is where it would have happened next.
     *
     * Recorded before the request rather than after: a request that was sent
     * and failed was still sent, and Google saw it either way.
     */
    for (const lever of levers) lever.pacer.record(now());

    try {
      const response = await api.get(entry.row.target, {
        maxRedirects: 0,
        timeout: Math.min(LOOKUP_TIMEOUT_MS, Math.max(deadline.remaining(now()), 1_000)),
      });
      const status = response.status();
      const location = response.headers()["location"] ?? "";

      if (status >= 300 && status < 400 && location) {
        const url = cleanDestination(location, entry.row.target);
        if (url) {
          results.push({ token: entry.token, url });
          continue;
        }
        /**
         * Google redirected to Google. That is a consent page, a sorry page or
         * the wall — never a destination, because a result whose destination is
         * Google is not a result.
         *
         * Not fed to the breaker. The breaker counts interstitials the
         * classifier recognised on a page that was loaded, and nothing here was
         * loaded; inventing an interstitial from a header would let a single
         * header trip a profile out of service. The event says it happened, and
         * the next navigation is what finds out properly.
         */
        sawGoogle = true;
        registry.record({
          level: "warn",
          profile: profileId,
          type: "consumer.resolve_deflected",
          msg: `a resolve came back pointing at ${location.slice(0, 120)} rather than a destination`,
        });
        results.push({
          token: entry.token,
          url: null,
          error: {
            code: "challenge",
            message: "google answered this redirect with another google page",
            retryAfterSec: WALL_LADDER_SEC[0],
          },
        });
        continue;
      }

      const refused = statusFailure(status, "the redirect");
      if (refused) {
        results.push({ token: entry.token, url: null, error: refused.error });
        continue;
      }

      /**
       * A 200, or a 3xx with no Location. Google answered and did not redirect,
       * which means this payload no longer stands for anything — they expire on
       * Google's clock, not ours, and ours is only a promise about the cache.
       */
      results.push({
        token: entry.token,
        url: null,
        error: {
          code: "not_found",
          message: `the redirect answered ${status} without a destination; google no longer honours this payload`,
        },
      });
    } catch (error) {
      results.push({
        token: entry.token,
        url: null,
        error: { code: "upstream", message: (error as Error).message },
      });
    }
  }

  /**
   * And the lesson googlong paid for: **an `ok` envelope with nothing in it is
   * not an exception, so it never reaches their fallback.**
   *
   * A batch where every token failed is a failure, not a success with three
   * apologies inside it. It answers with the first token's own code and hint,
   * so a caller that reads nothing but `error.code` still does the right thing,
   * and the per-token detail is there for one that reads more.
   */
  const resolved = results.filter((result) => result.url !== null);
  if (resolved.length === 0) {
    const cause = results.find((result) => result.error)?.error;
    const code = sawGoogle ? "challenge" : (cause?.code ?? "upstream");
    return failure(
      code,
      `none of the ${results.length === 1 ? "token" : `${results.length} tokens`} resolved: ${cause?.message ?? "no reason recorded"}`,
      cause?.retryAfterSec,
    );
  }

  const failed = results.length - resolved.length;
  if (failed > 0) {
    warnings.push(
      `${failed} of ${results.length} tokens did not resolve; each one says why`,
    );
  }

  return success("google", { results, warnings });
}
