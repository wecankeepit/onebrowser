/**
 * The `tapesearch/episode` route, contract section 4.5.
 *
 * One episode and its transcript, fetched from the signed-in tapesearch
 * profile. It differs from the engine routes in three ways that are worth
 * having in their own file rather than as branches in the handler:
 *
 *   - the consumer names a URL or an episode id, not a query, so there is
 *     nothing to type and no results container to wait for;
 *   - a transcript never changes, so it is cached for thirty days rather than
 *     the twenty-four hours a search answer gets;
 *   - the budget is fifteen seconds rather than six, because the page is large.
 */
import { noteStoppedWall } from "../../challenge/check-gate.ts";
import { classify, factsOf, isInterstitial } from "../../challenge/classify.ts";
import type { Registry } from "../../registry/index.ts";
import { acquireAll, PacedError } from "../../policy/pacing.ts";
import { onBreakerTrip } from "../../api/search.ts";
import { engineFor } from "../../engines/index.ts";
import { EPISODE_PARSER } from "../../engines/tapesearch-episode.ts";
import { failure, statusFailure, type Envelope } from "./envelope.ts";
import { PACING_PATIENCE_MS } from "./worker.ts";
import { wallRetryAfterSec, wallState, wallWords } from "../../challenge/ladder.ts";
import { wallGateAfterPacing } from "../../challenge/recipe-wall.ts";
import { pendingChallengeFor } from "../../challenge/pending.ts";
import { registrableOf } from "../../policy/resolve.ts";
import { openBackgroundPage } from "../../chrome/background-page.ts";

/** Section 4.5: a transcript never changes. */
export const EPISODE_CACHE_MS = 30 * 24 * 3_600_000;

const NAVIGATION_TIMEOUT_MS = 20_000;

/** An id is the tail of the URL; either identifies the same episode. */
export function episodeUrlFrom(body: Record<string, unknown>): string | Envelope {
  const url = typeof body["url"] === "string" ? body["url"].trim() : "";
  const id = typeof body["episodeId"] === "string" ? body["episodeId"].trim() : "";

  if (url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return failure("bad_request", `"${url}" is not a URL`);
    }
    // Section 7 would refuse it anyway; saying so here names the reason.
    if (!/(^|\.)tapesearch\.com$/i.test(parsed.hostname)) {
      return failure("bad_request", "url must be a tapesearch.com episode");
    }
    if (!parsed.pathname.startsWith("/episode/")) {
      return failure("bad_request", "url must be an episode page");
    }
    return `${parsed.origin}${parsed.pathname}`;
  }

  if (id) {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
      return failure("bad_request", `"${id}" is not an episode id`);
    }
    // The slug is decorative; Tapesearch resolves an episode by its id.
    return `https://www.tapesearch.com/episode/e/${id}`;
  }

  return failure("bad_request", 'the body must carry "url" or "episodeId"');
}

/**
 * Guarded, M13: a navigation must not leave the daemon's Chrome holding the
 * owner's keyboard. The work is unchanged; see registry.guardFocus.
 */
export async function runEpisode(
  registry: Registry,
  body: Record<string, unknown>,
  options: { patienceMs?: number } = {},
): Promise<Envelope> {
  return registry.guardFocus("tapesearch episode", "tapesearch", () => runEpisodeInner(registry, body, options));
}

async function runEpisodeInner(
  registry: Registry,
  body: Record<string, unknown>,
  options: { patienceMs?: number } = {},
): Promise<Envelope> {
  const target = episodeUrlFrom(body);
  if (typeof target !== "string") return target;

  const recipe = engineFor("tapesearch");
  const profileId = recipe?.profile ?? "tapesearch";
  const profile = registry.profile(profileId);

  // A wall we already know about, checked before the browser is touched so
  // there is nothing to navigate with. See the note in fetch.ts.
  const walled = profile ? pendingChallengeFor(registry, profile.id, target) : null;
  /** Card L1c: whether this request took the ladder's probe; only then is a wall it meets not news to the breaker. */
  let probing = false;
  // Card L1: the wall's ladder (src/challenge/ladder.ts) says whether this request is its probe.
  // Card L1b: peeked here, no write; the probe is taken only once pacing has let the request through (below).
  const probe = walled ? wallState(walled, Date.now()) : null;
  if (walled && probe && !probe.take) {
    noteStoppedWall(registry, walled, probe);
    return failure("challenge", wallWords(walled.kind, registrableOf(walled.url) ?? profileId, probe), probe.retryAfterSec);
  }

  /**
   * A sleeping profile is started rather than refused, M21. Every caller waits
   * on one start; only a profile that cannot come up falls through.
   */
  if (profile) await registry.ensureAwake(profile.id);
  const browser = profile ? registry.supervisor(profile.id)?.browser : undefined;
  if (!profile || !browser) {
    return failure("upstream", `the ${profileId} profile is not running`);
  }

  const breaker = registry.breakerState(profile.id);
  if (breaker.state === "open") {
    const until = breaker.until ? new Date(breaker.until).getTime() : Date.now();
    return failure("challenge", "this profile is resting", Math.max(1, Math.round((until - Date.now()) / 1000)));
  }

  /**
   * Section 3: refused early rather than waited out. googlong is holding a
   * function instance open for this, and would rather have an error it can fall
   * back from than a request that hangs until its own timeout.
   *
   * This is the one agent route with no cadence of its own — it fetches a named
   * page rather than running a recipe — so before M16 the only thing bounding a
   * loop of episode fetches was the profile ceiling. Now tapesearch.com's own
   * limiter bounds it, which is what makes raising that ceiling safe. See the
   * arithmetic in docs/operations.md.
   */
  try {
    await acquireAll(registry.leversFor(profile.id, target), options.patienceMs ?? PACING_PATIENCE_MS);
    // Card L1b: the probe is taken now, after the breaker and pacing, so a request they refused never spends it; a
    // request that raced another to the same probe finds it taken and is refused here. Card L1c: the wall as it stands
    // now, not as peeked: one another request met while this one waited gates it too, and one resolved meanwhile
    // does not.
    const gate = wallGateAfterPacing(registry, profile.id, target);
    if (gate.refused) {
      return gate.refused;
    }
    probing = gate.probing;
  } catch (error) {
    if (error instanceof PacedError) {
      return failure(
        "rate_limited",
        `the next slot for ${error.lever} is at ${error.nextAllowedAt}`,
        Math.max(1, Math.round(error.waitMs / 1000)),
      );
    }
    return failure("upstream", (error as Error).message);
  }

  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await openBackgroundPage(browser, context);
  try {
    const response = await page.goto(target, {
      waitUntil: "domcontentloaded",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    // The page renders on the client like the rest of this site.
    await page
      .locator('[class*="Episode-module"][class*="episodeTitle"]')
      .first()
      .waitFor({ state: "visible", timeout: 12_000 })
      .catch(() => undefined);

    const landedOn = page.url();
    const html = await page.content();
    const title = await page.title().catch(() => "");
    const text = await page.locator("body").innerText().catch(() => "");

    const classification = classify(
      { requested_url: target, final_url: landedOn, title, html,
        status: response?.status() ?? null, headers: response?.headers() ?? {} },
      factsOf(profile),
    );
    if (classification && isInterstitial(classification.kind)) {
      const outcome = registry.recordInterstitial({
        profile: profile.id, kind: classification.kind, url: landedOn,
        reason: classification.reason, during: "session",
        // The one probe allowed through a wall we already knew about; see
        // recordInterstitial.
        probe: probing,
      });
      if (outcome.tripped) await onBreakerTrip(registry, profile.id);
      return failure("challenge", classification.reason, wallRetryAfterSec(pendingChallengeFor(registry, profile.id, landedOn), Date.now()));
    }

    // Signed out, Tapesearch shows the episode without its transcript. That is
    // a person's problem, not a retry's.
    if (/not searching transcripts/i.test(text) || classification?.kind === "login") {
      return failure("auth_required", "the tapesearch profile is signed out");
    }

    // What the server said, before anything is parsed. The same gap the engine
    // path had: an error page has no episode on it, and reporting that as
    // `parse_failed` tells googlong the markup drifted when the site was down.
    const refused = statusFailure(response?.status() ?? null, target);
    if (refused) return refused;

    const parsed = (await page.evaluate(EPISODE_PARSER)) as {
      sawContainer: boolean;
      episode?: unknown;
    };
    if (!parsed.sawContainer || !parsed.episode) {
      return failure("parse_failed", "this did not look like an episode page");
    }

    // Section 4.5's body is its own shape: one episode rather than results.
    return {
      ok: true,
      engine: "tapesearch",
      cached: false,
      episode: parsed.episode,
    } as unknown as Envelope;
  } catch (error) {
    return failure("upstream", (error as Error).message);
  } finally {
    await page.close().catch(() => undefined);
  }
}
