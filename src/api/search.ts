/**
 * `POST /api/search`, plan section 7.
 *
 * One Google query on the anon profile through the daemon's own CDP
 * connection, fully under the daemon's pacing, returning the result page's
 * final URL and HTML. Consumers that only want search results use this instead
 * of raw CDP. Parsing the page is the consumer's job; onebrowser returns it.
 *
 * This is the one place pacing is enforced exactly rather than observed: the
 * request either waits for its slot or is refused.
 */
import type { Registry } from "../registry/index.ts";
import { googleSearchProfileId } from "../engines/index.ts";
import { acquireAll, PacedError } from "../policy/pacing.ts";
import { classify, isInterstitial } from "../challenge/classify.ts";
import { openBackgroundPage } from "../chrome/background-page.ts";

/** Section 10: wait for the slot, or refuse if the wait is longer than this. */
export const MAX_PACING_WAIT_MS = 30_000;
export const NAVIGATION_TIMEOUT_MS = 30_000;

export class BreakerOpenError extends Error {
  readonly until: string | null;

  constructor(until: string | null) {
    super(`the breaker for this profile is open until ${until}`);
    this.name = "BreakerOpenError";
    this.until = until;
  }
}

/**
 * Card G2c: POST /api/search answers with the results page's HTML, which on the signed-in search profile carries the
 * account's name and address; refused there.
 */
export class SearchProfileRawError extends Error {
  constructor() {
    super("POST /api/search answers with a raw page, and the Google search profile's pages carry the account's name and address; use the engine route");
    this.name = "SearchProfileRawError";
  }
}

export class ProfileUnavailableError extends Error {
  readonly state: string;

  constructor(state: string, profile = "anon") {
    super(`the ${profile} profile is ${state}`);
    this.name = "ProfileUnavailableError";
    this.state = state;
  }
}

export interface SearchResult {
  profile: string;
  query: string;
  /** Where the browser ended up, which is not always where it was sent. */
  url: string;
  html: string;
  waited_ms: number;
  took_ms: number;
}

/**
 * Section 10: on a trip, an `anon` profile with `reset.on_breaker_trip` is
 * reset. Wired here rather than in the registry because resetting is a
 * supervisor action and the registry does not drive Chrome.
 */
export async function onBreakerTrip(registry: Registry, profileId: string): Promise<void> {
  const profile = registry.profile(profileId);
  if (!profile || profile.class !== "anon" || !profile.reset?.on_breaker_trip) return;
  /**
   * Card AR1: not in the middle of a page run (it would cut the run off), and not on a machine that does not hold the profile. The request that met the wall is itself on the activity line
   * and ends anyway; what is not asked is only the reset. A page run going makes the weekly reset due, so that the maintenance tick takes it at the next quiet moment; the event below says why, and the
   * maintenance tick reads it back (also after a restart) to give that reset the trigger "breaker". **Known and left as it is:** a second client request on the same profile, not a page run, can still be cut
   * off by a trip, as before this card (nothing marks a request as working beyond its own drive).
   * A standby (the profile is held by another machine) resets nothing and makes nothing due; nothing after this call counts on the reset having happened (the breaker's cooldown and the request's answer are
   * the callers' own, and the wall's record was made before it).
   */
  const heldOff = registry.resetHeldOff(profileId);
  if (heldOff !== null) {
    if (registry.holds?.useBlocked(profileId)) {
      registry.record({ level: "info", profile: profileId, type: "profile.reset_waiting", msg: `a breaker tripped on ${profileId}; ${heldOff}, so it is not reset here` });
      return;
    }
    const state = registry.store.resetState(profileId);
    registry.store.setResetState({ profile: profileId, last_at: state.last_at, last_trigger: state.last_trigger, next_at: new Date().toISOString() });
    registry.record({ level: "info", profile: profileId, type: "profile.reset_waiting", msg: `a reset of ${profileId} after a breaker trip waits: ${heldOff}; it is due at the next quiet moment, as a breaker reset` });
    return;
  }
  const { resetProfile } = await import("./actions.ts");
  const result = await resetProfile(registry, profileId, "breaker");
  if (result.status !== 200) {
    registry.record({
      level: "error",
      profile: profileId,
      type: "profile.reset_failed",
      msg: `reset after a breaker trip failed: ${JSON.stringify(result.body)}`,
    });
  }
}

export function googleSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

/**
 * Guarded, M13: a navigation must not leave the daemon's Chrome holding the
 * owner's keyboard. The work is unchanged; see registry.guardFocus.
 */
export async function runSearch(
  registry: Registry, query: string
): Promise<SearchResult> {
  return registry.guardFocus("search", searchProfileOf(registry).id, () => runSearchInner(registry, query));
}

/**
 * Card G2b (b): the profile Google searching runs on, as the defaults line names it (anon, as before card G2, or the
 * search profile), never anon by itself once the line has moved.
 */
function searchProfileOf(registry: Registry): ReturnType<Registry["profile"]> & object {
  const id = googleSearchProfileId();
  const profile = registry.profile(id);
  if (!profile) throw new ProfileUnavailableError("not configured", id);
  if (profile.class === "subs" && profile.google_search === true) throw new SearchProfileRawError();
  return profile;
}

async function runSearchInner(registry: Registry, query: string): Promise<SearchResult> {
  const profile = searchProfileOf(registry);
  // anon may sleep (its idle_after, plan 9ec7901): a search wakes it rather than
  // failing, as every other path into it does. A wake that fails falls through
  // to the refusal below.
  await registry.ensureAwake(profile.id);
  const supervisor = registry.supervisor(profile.id);
  const browser = supervisor?.browser;
  if (!supervisor || !browser) {
    throw new ProfileUnavailableError(supervisor?.state ?? "stopped", profile.id);
  }

  // An open breaker means the profile is already being treated as a robot.
  // Asking again is the one thing that makes that worse.
  const breaker = registry.breakerState(profile.id);
  if (breaker.state === "open") throw new BreakerOpenError(breaker.until);

  let waited: number;
  try {
    // google.com's own limiter and the profile's runaway guard, slowest wins.
    waited = await acquireAll(registry.leversFor(profile.id, googleSearchUrl(query)), MAX_PACING_WAIT_MS);
  } catch (error) {
    if (error instanceof PacedError) {
      registry.record({
        level: "info",
        type: "policy.paced",
        profile: profile.id,
        msg: `refused a search, next slot for ${error.lever} at ${error.nextAllowedAt}`,
      });
    }
    throw error;
  }

  if (waited > 0) {
    registry.record({
      level: "info",
      type: "policy.pace_waited",
      profile: profile.id,
      msg: `waited ${waited}ms for the next allowed slot`,
    });
  }

  const startedAt = Date.now();
  // connectOverCDP attaches to the browser Chrome already has, so this opens a
  // real tab in the real window rather than an isolated context.
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await openBackgroundPage(browser, context);
  try {
    const response = await page.goto(googleSearchUrl(query), {
      waitUntil: "domcontentloaded",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    const url = page.url();
    const html = await page.content();
    const tookMs = Date.now() - startedAt;

    // The result page is where an interstitial shows up, and this is the one
    // place the daemon has both the final URL and the body.
    const classification = classify(
      {
        requested_url: googleSearchUrl(query),
        final_url: url,
        title: await page.title(),
        html,
        status: response?.status() ?? null,
        headers: response?.headers() ?? {},
      },
      { class: profile.class, login_urls: profile.login_urls },
    );
    if (classification && isInterstitial(classification.kind)) {
      const outcome = registry.recordInterstitial({
        profile: profile.id,
        kind: classification.kind,
        url,
        reason: classification.reason,
        during: "session",
      });
      if (outcome.tripped) await onBreakerTrip(registry, profile.id);
    }

    registry.record({
      level: "info",
      type: "search.completed",
      profile: profile.id,
      msg: `"${query}" in ${tookMs}ms${waited > 0 ? ` after waiting ${waited}ms` : ""}`,
    });

    return { profile: profile.id, query, url, html, waited_ms: waited, took_ms: tookMs };
  } catch (error) {
    registry.record({
      level: "warn",
      type: "search.failed",
      profile: profile.id,
      msg: `"${query}": ${(error as Error).message}`,
    });
    throw error;
  } finally {
    await page.close().catch(() => {
      /* the tab may already be gone */
    });
  }
}
