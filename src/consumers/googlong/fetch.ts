/**
 * Fetching an engine's results page and turning it into an envelope.
 *
 * This is the only part of the consumer that touches a browser, and it reuses
 * the daemon's own machinery rather than reimplementing any of it: the profile
 * the engine names, that profile's breaker, that profile's pacer, and the
 * section 9 classifier for interstitials. A consumer does not get its own way
 * around the rules — that is the point of the rules.
 *
 * Section 3: `rate_limited` is returned early rather than waited out. googlong
 * has an eight second client budget and cannot absorb a thirty second pacing
 * wait, so a slot more than three seconds away is refused at once with
 * retryAfterSec and googlong falls back to Serper. Refusing quickly is a
 * kindness; waiting silently is not.
 */
import { noteStoppedWall } from "../../challenge/check-gate.ts";
import { classify, factsOf, isInterstitial } from "../../challenge/classify.ts";
import type { Page } from "playwright-core";
import type { DriveStep, EngineRecipe, EngineRequest } from "../../engines/index.ts";
import { SETTLE_BOUND_MS } from "../../engines/index.ts";
import { saveDriftPage } from "./drift.ts";
import type { Registry } from "../../registry/index.ts";
import { acquireAll, PacedError } from "../../policy/pacing.ts";
import { onBreakerTrip } from "../../api/search.ts";
import { failure, statusFailure, success, type Envelope } from "./envelope.ts";
import { acceptsUnlinked, isUsableUnlinked, type ParsedResult } from "./parse.ts";
import { CACHE_TTL_MS } from "./routes.ts";
import { PACING_PATIENCE_MS, ROUTE_BUDGET_MS } from "./worker.ts";
import { wallRetryAfterSec, wallState, wallWords } from "../../challenge/ladder.ts";
import { meetRecipeWall, wallGateAfterPacing } from "../../challenge/recipe-wall.ts";
import { pendingChallengeFor } from "../../challenge/pending.ts";
import { hostOfUrl, sessionCheckAnswer, sessionRest, sessionRestRefusal } from "../../challenge/session-check.ts";
import { registrableOf } from "../../policy/resolve.ts";
import { pathOf } from "../../registry/index.ts";
import { openBackgroundPage } from "../../chrome/background-page.ts";
import { isGoogleSsoHost } from "../../policy/google-domains.ts";

/** A URL's hostname, or "" where it is not an address. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * Card G2: what a Google recipe answers while the search profile is signed out. A person's problem, never a retry's,
 * and never handed back to `anon` (the defaults line is the only switch).
 */
export const SEARCH_SIGNED_OUT = "the Google search profile is signed out; the owner signs it in from the live view, and Google searching waits until then";

/**
 * Card G2b (f): what a Google recipe answers while the line names the search profile and its sign-in marker has not
 * been measured: no search unsigned without notice. The home page keep-alive still runs.
 */
export const SEARCH_UNCALIBRATED = "the Google search profile's sign-in marker is not measured yet, so whether it is signed in cannot be told; Google searching waits until its keep-alive is calibrated";

/**
 * Cards G2, G2b (f) and G2c: the search profile refused before any request to Google: signed out by its keep-alive,
 * or its sign-in marker not yet measured. Null for every other profile. The engine path and `resolve` both ask it.
 */
export function searchProfileRefusal(registry: Registry, profile: ReturnType<Registry["profile"]>): Envelope | null {
  if (!profile || profile.class !== "subs" || profile.google_search !== true) return null;
  if (registry.store.keepalive(profile.id).last_result === "login_required") return failure("auth_required", SEARCH_SIGNED_OUT);
  if (!profile.keepalive?.calibrated) return failure("auth_required", SEARCH_UNCALIBRATED);
  return null;
}

/** Card G2c: why no raw page is handed over from the signed-in search profile. */
export const SEARCH_NO_RAW = "no raw page is given from the Google search profile: a signed-in Google page carries the account's name and address";

/** Card G2b (P2): a landed address as a challenge keeps it: its origin and path, never its query (queries hold names). */
export function originAndPath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "about:blank";
  }
}

/**
 * Card G2: the search profile's session gone: a login challenge (the owner's attention row and the live view's hand-off) at
 * the landed page's origin and path alone (card G2b, P2), and `auth_required`.
 */
export function searchSignedOut(registry: Registry, profileId: string, landed: string, reason: string): Envelope {
  registry.raiseChallenge({ profile: profileId, kind: "login", url: originAndPath(landed), title: "Sign in to the Google search profile", reason, during: "session" });
  return failure("auth_required", SEARCH_SIGNED_OUT);
}

/**
 * Card G2: whether a page the search profile landed on says its session is gone: a Google sign-in or "verify it's
 * you" page (the classifier's `login`), or the signed-out marker its keep-alive was calibrated with, counted on the
 * page (a selector, never a text read; uncalibrated, not consulted). The reason in our words, or null. Every other
 * profile: null.
 */
export async function searchSessionGone(
  profile: ReturnType<Registry["profile"]>,
  classified: string | null,
  count: (selector: string) => Promise<number>,
): Promise<string | null> {
  if (!profile || profile.class !== "subs" || profile.google_search !== true) return null;
  if (classified === "login") return "a Google results request landed on a sign-in page";
  const marker = profile.keepalive?.calibrated ? profile.keepalive.signed_out_when : null;
  if (marker && (await count(marker).catch(() => 0)) > 0) return "a Google results page showed the signed-out marker";
  return null;
}

const NAVIGATION_TIMEOUT_MS = 20_000;

/**
 * How long a query-carrying URL gets to render before the recipe falls back to
 * typing. Generous against the 2.6 s Tapesearch actually takes, and short
 * enough that the fallback is not most of the budget.
 */
const DIRECT_URL_MS = 6_000;

export interface FetchOptions {
  /** How a challenge this run raises is recorded. See FetchPageOptions.during. */
  during?: "investigation";
  raw?: boolean;
  /** Overridable so a test does not have to wait real pacing. */
  patienceMs?: number;
  signal?: AbortSignal;
}

/**
 * How long to wait for results, which must always be less than the budget.
 *
 * It was `recipe.budgetMs ? max(10s, budget - 6s) : 10s`, and the fallback is
 * the bug: the engine route's budget is also ten seconds, so a recipe without
 * its own budget waited exactly as long as the consumer was prepared to wait.
 * The consumer always won that race by a millisecond or two, so the answer was
 * always `timeout` and the classification the wait exists to make — parse_failed
 * against upstream — was unreachable for those recipes. Eleven of them in one
 * afternoon: ia_scholar seven times, quodb six, always `timeout in 1000Xms`
 * followed by a late completion that had failed anyway.
 *
 * Deriving both from the same constant makes "the wait ends before the budget
 * does" true by construction rather than by two numbers happening to differ.
 */
export function resultsWaitMs(recipe: { budgetMs?: number }): number {
  const budget = recipe.budgetMs ?? ROUTE_BUDGET_MS["engine"]!;
  return Math.max(4_000, budget - DIRECT_URL_MS);
}

/**
 * What the route looked at on its way to an answer, and which look decided it.
 *
 * ## Why this exists
 *
 * On 13 September 2026 the same `ia_scholar` request answered `parse_failed` at
 * 02:36:49 and `challenge` at 02:38:22 — same URL, same daemon, ninety seconds
 * apart. The page is scholar.archive.org's ALTCHA check, the classifier
 * recognises it every time it is handed the page offline, and the log could not
 * say whether the classifier had been consulted and said nothing or had not
 * been consulted at all. Those are a control-flow answer and a page answer, and
 * they want completely different work.
 *
 * Rather than spending navigations walking back into a wall to reproduce
 * something that may be timing, the daemon keeps the evidence. The next natural
 * occurrence explains itself for free — which is the move that turned Google's
 * four days of zeros from a mystery into a dated break.
 *
 * ## Why only on a failure
 *
 * A success needs no explanation, and it cannot hide one: the classifier and
 * the status check both *end* the request when they decide, so an `ok` answer
 * is precisely an answer in which neither of them fired. Recording those too
 * would be one event per search saying nothing.
 */
interface Looked {
  /** Which look produced the answer. */
  step:
    | "wall gate"
    | "not running"
    | "breaker"
    | "pacing"
    | "navigation"
    | "drive"
    | "results wait"
    | "settle"
    | "classifier"
    | "recipe wall"
    | "status"
    | "parser"
    | "link filter"
    /** Card G2: the search profile signed out, before or after its navigation. */
    | "signed out"
    | "answered";
  /** What the section 9 classifier said, or why it was not asked. */
  classifier: string;
  /** What the recipe's own wall detector said, or why it was not asked. */
  wall: string;
  status: number | null;
  /** The path landed on. The query is left out: it carries the query asked. */
  landed: string;
}

function fresh(): Looked {
  return { step: "answered", classifier: "not reached", wall: "not reached", status: null, landed: "" };
}

/**
 * One line per failed engine answer, naming the deciding look and what each of
 * the others said. This is the line that would have settled the two opposite
 * answers above in the time it takes to read it.
 */
function noteDecision(
  registry: Registry,
  recipe: EngineRecipe,
  envelope: Envelope,
  looked: Looked,
): void {
  if ("ok" in envelope && envelope.ok) return;
  const code = (envelope as { error?: { code?: string } }).error?.code ?? "unknown";
  registry.record({
    level: "info",
    profile: recipe.profile,
    type: "engine.verdict",
    msg:
      `${recipe.id}: ${code} decided by the ${looked.step}; ` +
      `classifier=${looked.classifier} wall=${looked.wall} ` +
      `status=${looked.status ?? "?"} landed=${looked.landed || "?"}`,
  });
}

/**
 * Card g1 (25 November, vtour's first search): whether a page that answered nothing did so only because the caller
 * did not accept linkless rows. True where the recipe takes `accept_unlinked`, the caller did not send it, and every
 * row the parser counted came out whole (as many results as candidates), without a link and usable as a linkless
 * result. Then nothing failed to parse, and the page is not drift. A row that did not parse, or a stub, is not this.
 */
export function droppedForLinksOnly(
  recipe: Pick<EngineRecipe, "params">,
  parsed: { results: readonly unknown[]; candidates?: number },
  unlinkedOk: boolean,
): boolean {
  if (unlinkedOk || !recipe.params?.includes("accept_unlinked")) return false;
  const rows = parsed.results;
  if (rows.length === 0 || rows.length !== parsed.candidates) return false;
  return rows.every((row) => {
    const r = row as Partial<ParsedResult> | null;
    return !!r && typeof r === "object" && !r.url && typeof r.title === "string" && typeof r.snippet === "string" && isUsableUnlinked({ title: r.title, snippet: r.snippet });
  });
}

/**
 * Section 2's middle case, and card g1's split of it: a page whose counted rows all failed to come out. Null where it
 * is not that case (nothing counted, or something kept). Otherwise the look that decided it, whether the page is
 * kept as drift, and the words: the link filter's (no drift: the parser read every row) or the parser's (drift).
 */
export function emptyAnswer(
  recipe: Pick<EngineRecipe, "id" | "params">,
  parsed: { results: readonly unknown[]; candidates?: number },
  unlinkedOk: boolean,
  kept: number,
): { step: "link filter" | "parser"; drift: boolean; words: string } | null {
  const shown = parsed.candidates ?? 0;
  if (kept > 0 || shown === 0) return null;
  const s = shown === 1 ? "" : "s";
  if (droppedForLinksOnly(recipe, parsed, unlinkedOk)) {
    return { step: "link filter", drift: false, words: `${recipe.id}: the page showed ${shown} result${s}, none with a link; send params.accept_unlinked to take them (and resolve for destinations)` };
  }
  return { step: "parser", drift: true, words: `${recipe.id}: the page showed ${shown} result${s} and none could be read` };
}

/**
 * Keep the page a parser could not read, once per engine per day; see drift.ts.
 * Never fails the request it is part of: a full disk is not the site's fault.
 */
export function keepDrift(registry: Registry, recipe: EngineRecipe, html: string, landed?: string): void {
  if (!registry.driftDir) return;
  // Card G2b (e): never a page from a Google sign-in host, which can show the account's address.
  if (landed !== undefined && isGoogleSsoHost(hostOf(landed))) return;
  // Card G2d (worker three's rv18): never a page from the Google search profile, whose signed-in pages carry the
  // account's name and address, and the drift folder is read by our sessions. The miss is counted, nothing of the page.
  const on = registry.profile(recipe.profile);
  if (on?.class === "subs" && on.google_product === "search") {
    registry.record({ level: "info", profile: recipe.profile, type: "engine.drift_not_kept", msg: `${recipe.id}: its parser could not read the page, and no drift page is kept from the Google search profile` });
    return;
  }
  try {
    const saved = saveDriftPage(registry.driftDir, recipe.id, html);
    if (saved === null) return;
    registry.record({
      level: "info",
      profile: recipe.profile,
      type: "engine.drift_saved",
      // The path and nothing else: the page carries the owner and stays on disk.
      msg: `${recipe.id}: the page its parser could not read is at ${saved}`,
    });
  } catch (error) {
    registry.record({
      level: "warn",
      profile: recipe.profile,
      type: "engine.drift_saved",
      msg: `${recipe.id}: the page its parser could not read was not kept (${(error as NodeJS.ErrnoException).code ?? "error"})`,
    });
  }
}

/**
 * Guarded, M13: a navigation must not leave the daemon's Chrome holding the
 * owner's keyboard. The work is unchanged; see registry.guardFocus.
 */
export async function runEngine(
  registry: Registry,
  recipe: EngineRecipe,
  request: EngineRequest,
  options: FetchOptions = {},
): Promise<Envelope> {
  const looked = fresh();
  const envelope = await registry.guardFocus(
    `engine ${recipe.id ?? recipe.profile}`,
    recipe.profile,
    () => runEngineInner(registry, recipe, request, options, looked),
  );
  noteDecision(registry, recipe, envelope, looked);
  return envelope;
}

async function runEngineInner(
  registry: Registry,
  recipe: EngineRecipe,
  request: EngineRequest,
  options: FetchOptions,
  looked: Looked,
): Promise<Envelope> {
  const profile = registry.profile(recipe.profile);
  const target = recipe.url(request);

  /**
   * A wall we already know is there.
   *
   * Before M16's neighbour: every attempt re-navigated into the check, spent a
   * navigation from that site's hourly share and from the profile guard, and
   * came back with the answer it could have given for free. scholar.archive.org
   * raised its bot check on 9 September and was walked into for two days.
   *
   * Re-entering a check a site has just raised is the least polite thing this
   * daemon does, which matters more than the budget does.
   *
   * This is before the "is the profile running" check on purpose, and that is
   * also what makes the refusal testable: there is no browser involved, so
   * there is no navigation to record. `challenge` with a retry is a more
   * actionable answer than `upstream` when both are true.
   *
   * The refusal expires, because the answer carries `retryAfterSec` and a
   * refusal that never lifts makes that a lie — see `takeWallProbe`. One
   * request every fifteen minutes goes through to find out whether the wall is
   * still there. That is the difference between asking politely and not asking.
   */
  const walled = profile ? pendingChallengeFor(registry, profile.id, target) : null;
  /** Card L1c: whether this request took the ladder's probe; only then is a wall it meets not news to the breaker. */
  let probing = false;
  // Card L1: the wall's ladder (src/challenge/ladder.ts) says whether this request is its probe.
  // Card L1b: peeked here, no write; the probe is taken only once pacing has let the request through (below).
  const probe = walled ? wallState(walled, Date.now()) : null;
  if (walled && probe && !probe.take) {
    looked.step = "wall gate";
    noteStoppedWall(registry, walled, probe);
    return failure("challenge", wallWords(walled.kind, registrableOf(walled.url) ?? profile!.id, probe), probe.retryAfterSec);
  }

  /**
   * Card IS1: a host resting on a bot check it shows without a wall (scholar.archive.org's "Session Verification" page) is not asked, and the site
   * is not opened. No row and no breaker count stand behind it: the rest is the engine's own (src/challenge/session-check.ts), in memory.
   */
  const resting = sessionRestRefusal(registry, target);
  if (resting) {
    looked.step = "wall gate";
    looked.wall = "resting";
    return resting;
  }

  /**
   * An open breaker means this profile is already being treated as a robot.
   * Asking again is the one thing that makes that worse.
   *
   * Above the "is it running" check, beside the wall gate and for the same
   * reason: neither needs a browser, and `challenge` with the seconds left is
   * a more actionable answer than `upstream` when both are true. A profile that
   * is resting *and* not running — a restart during a cooldown — used to report
   * only the second. Found by the verdict line, which could not name the
   * breaker on a daemon with no browser because nothing ever reached it.
   */
  /**
   * Card G2: the Google search profile, known signed out by its keep-alive, is refused before any navigation: no
   * request to Google from a signed-out session, and no fall back to anon.
   */
  const searchProfile = profile?.class === "subs" && profile.google_search === true;
  // Card G2c: a consumer's raw page is refused there, before anything else is asked.
  if (searchProfile && options.raw) {
    looked.step = "signed out";
    return failure("bad_request", SEARCH_NO_RAW);
  }
  const refusal = searchProfileRefusal(registry, profile);
  if (refusal) {
    looked.step = "signed out";
    return refusal;
  }

  const breaker = registry.breakerState(recipe.profile);
  if (breaker.state === "open") {
    const until = breaker.until ? new Date(breaker.until).getTime() : Date.now();
    looked.step = "breaker";
    return failure(
      "challenge",
      `the ${recipe.profile} profile is resting after an interstitial`,
      Math.max(1, Math.round((until - Date.now()) / 1000)),
    );
  }

  /**
   * A sleeping profile is started rather than refused, M21. Every caller waits
   * on one start; only a profile that cannot come up falls through.
   */
  if (profile) await registry.ensureAwake(profile.id);
  const supervisor = profile ? registry.supervisor(profile.id) : undefined;
  const browser = supervisor?.browser;
  if (!profile || !browser) {
    looked.step = "not running";
    return failure("upstream", `the ${recipe.profile} profile is not running`);
  }

  /**
   * Three levers, all applying, the slowest deciding. Section 4.7 and M16.
   *
   *   the recipe's cadence   what this engine was measured to tolerate
   *   the site's limiter     what the domain tolerates from everyone at once
   *   the profile's guard    a runaway stop, not politeness
   *
   * The middle one is the reason two engines on the same site cannot add up to
   * more than that site should see, and the reason the profile's guard could
   * stop pretending to be a politeness rule.
   */
  const patience = options.patienceMs ?? PACING_PATIENCE_MS;
  const levers = registry.leversFor(profile.id, target, {
    id: recipe.id,
    pacing: {
      min_interval_ms: recipe.cadence.minGapMs,
      jitter_ms: recipe.cadence.jitterMs,
      max_per_hour: recipe.cadence.perHour,
      max_per_day: recipe.cadence.perDay,
    },
  });
  try {
    await acquireAll(levers, patience);
    /**
     * And count the recipe's own slot, which the watch cannot: it sees a URL
     * and has no way to know which recipe asked for it. Without this the
     * cadence's `perHour` and `perDay` were reserved and never recorded, so
     * they could not be reached — see `recordEngineSlots`.
     */
    registry.recordEngineSlots(profile.id, target, levers);
    // Card L1b: the probe is taken now, after the breaker and pacing, so a request they refused never spends it; a
    // request that raced another to the same probe finds it taken and is refused here. Card L1c: the wall as it stands
    // now, not as peeked: one another request met while this one waited gates it too, and one resolved meanwhile
    // does not.
    const gate = wallGateAfterPacing(registry, profile.id, target);
    if (gate.refused) {
      looked.step = "wall gate";
      return gate.refused;
    }
    probing = gate.probing;
  } catch (error) {
    if (error instanceof PacedError) {
      registry.record({
        level: "info",
        profile: profile.id,
        type: "policy.paced",
        msg: `refused a ${recipe.id} request, next slot for ${error.lever} at ${error.nextAllowedAt}`,
      });
      looked.step = "pacing";
      return failure(
        "rate_limited",
        `the next slot for ${error.lever} is at ${error.nextAllowedAt}`,
        Math.max(1, Math.round(error.waitMs / 1000)),
      );
    }
    looked.step = "pacing";
    return failure("upstream", (error as Error).message);
  }

  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await openBackgroundPage(browser, context);

  try {
    const response = await page.goto(target, {
      waitUntil: "domcontentloaded",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    /**
     * Did the server refuse before any of this is worth doing?
     *
     * Waiting fourteen seconds for a results container on a 503 is spending
     * the whole budget to learn what the status line said immediately. Worse,
     * the wait answers first — `upstream: nothing matching ul.results li
     * appeared` — which is the right code by accident and tells nobody that
     * the site was down.
     *
     * So an error status skips straight to reading and classifying the page.
     * It does not decide the answer here: a 403 from Cloudflare is a
     * `challenge` and a site's own rate-limit page is `rate_limited`, and both
     * are more useful than `upstream`. The classifier and the engine's wall get
     * their say below, and only what neither recognises falls through to the
     * status.
     */
    const refusedEarly = (response?.status() ?? 0) >= 400;
    looked.status = response?.status() ?? null;
    looked.landed = pathOf(page.url()) ?? "";

    /**
     * Typing is the fallback, not the first move.
     *
     * A recipe with both a query-carrying URL and a `drive` step gets the URL
     * tried first: Tapesearch answers `?query=` in about 2.6 s against 10.8 s
     * for loading the shell and typing. So wait briefly for results, and only
     * type if none arrive — which is what happens if a redesign stops the URL
     * working, and costs a slower request rather than a broken engine.
     */
    let needsDriving = Boolean(recipe.drive) && !refusedEarly;
    /** Set when the shell rendered and produced no rows — an empty result. */
    let emptyAlready = false;
    if (recipe.drive && recipe.waitFor && !refusedEarly && !recipe.drive.typeFirst && !recipe.drive.steps) {
      const sawResults = await page
        .locator(recipe.waitFor)
        .first()
        .waitFor({ state: "visible", timeout: DIRECT_URL_MS })
        .then(() => true)
        .catch(() => false);

      /**
       * No rows is an answer, not a failure — if the app rendered.
       *
       * This asked only "did results appear", so a query that legitimately
       * matched nothing looked exactly like a URL the site had stopped
       * honouring, and the fallback retyped it. On 8 September 2026 that made
       * `exact` unobservable through the queue: `?query="quokka zaragoza"`
       * returned 0 on the site, the absence of rows was read as a broken URL,
       * and the box was refilled with the unquoted query — 25 hits, from a
       * search nobody asked for. A fallback that can change the meaning of the
       * query is worse than no fallback.
       *
       * The shell is the recipe's own word for "the app rendered". If it is
       * there, the search ran and the answer is however many rows it found.
       */
      let appRendered = false;
      if (!sawResults && recipe.shell) {
        appRendered = await page
          .locator(recipe.shell)
          .first()
          .waitFor({ state: "visible", timeout: 2_000 })
          .then(() => true)
          .catch(() => false);
      }
      needsDriving = !sawResults && !appRendered;
      // The app is up and there are no rows: that is the site's answer.
      emptyAlready = !sawResults && appRendered;
    }

    // A client-rendered engine may ignore the query in the URL: the shell
    // arrives, and the results appear only once its own JavaScript has run the
    // search. Type it the way a person would. This is a query, never a secret.
    if (recipe.drive?.steps && needsDriving) {
      const refused = await runSteps(page, recipe.drive.steps, request);
      if (refused) {
        looked.step = "drive";
        return refused;
      }
    } else if (recipe.drive && needsDriving) {
      const boxes = driveBoxes(recipe, request);
      if (boxes.length === 0) {
        looked.step = "drive";
        return failure("upstream", "the recipe's form had nothing to type into it");
      }
      let last = page.locator(boxes[0]!.selector).first();
      for (const { selector, value } of boxes) {
        const box = page.locator(selector).first();
        // For the single box, the same query the URL would have carried, quotes
        // and all. Typing the raw one is how `exact` came to have no effect
        // through the queue.
        await box.fill(value, { timeout: 10_000 });

        // Read it back before submitting. A field that took something other
        // than what was typed is worth knowing about before the results are
        // blamed on the parser — the same discipline the login recipes use, for
        // the same reason, minus the part where the value cannot be printed.
        const got = await box.inputValue().catch(() => "");
        if (got !== value) {
          looked.step = "drive";
          return failure("upstream", `the box ${selector} holds ${JSON.stringify(got)} rather than what was typed`);
        }
        last = box;
      }

      if (recipe.drive.submit === "enter") await last.press("Enter");
      else await page.locator(recipe.drive.submit).first().click({ timeout: 10_000 });
    }

    /**
     * The app rendered and found nothing, which is an answer, not a wait.
     *
     * Measured on 8 September 2026 through the new run route: an exact search
     * that legitimately matched nothing took **20 008 ms** and came back
     * `timeout`, because the code spent DIRECT_URL_MS looking for rows, two
     * seconds confirming the shell, and then the *whole* results wait looking
     * again for rows it had already established were not coming — 6 + 2 + 14
     * against a 20 second budget. The same query unquoted answered in 1 388 ms.
     *
     * If the shell is up and no rows appeared in the settle window, the search
     * ran and returned nothing. Waiting longer cannot change that and can only
     * spend the budget the classification needs.
     */
    const answeredEmpty = recipe.waitFor !== undefined && !needsDriving && emptyAlready;

    if (recipe.waitFor && !answeredEmpty && !refusedEarly) {
      try {
        /**
         * Scaled to the recipe's own budget rather than fixed.
         *
         * This was a flat ten seconds, which quietly capped everything: giving
         * tapesearch a twenty second budget would have changed nothing, because
         * the wait would still have given up at ten and returned `upstream`
         * five seconds before the budget it was raised to. The margin leaves
         * room for the navigation and the drive step that come first.
         */
        const waitMs = resultsWaitMs(recipe);
        await page.locator(recipe.waitFor).first().waitFor({ state: "visible", timeout: waitMs });
      } catch {
        /**
         * Card G2b (rv14's P-minor: google_images' wait answered `upstream` on a sign-in or verify landing, before
         * anything asked whether the session was gone): on the search profile, a Google sign-in host or the
         * signed-out marker is `auth_required` with the owner's attention row, here as after the classifier.
         */
        const goneEarly = await searchSessionGone(profile, isGoogleSsoHost(hostOf(page.url())) ? "login" : null, (selector) => page.locator(selector).count());
        if (goneEarly) {
          looked.step = "signed out";
          return searchSignedOut(registry, profile!.id, page.url(), goneEarly);
        }
        /**
         * The results did not appear. Which failure that is depends on whether
         * anything appeared at all, and a consuming project acts on the
         * difference: googlong alerts on `parse_failed` as markup drift and
         * treats `upstream` as the site's problem.
         *
         * If the recipe cannot say what its shell looks like, the honest answer
         * is `upstream` — we do not know.
         */
        const shellRendered = recipe.shell
          ? await page
              .locator(recipe.shell)
              .first()
              .waitFor({ state: "visible", timeout: 2_000 })
              .then(() => true)
              .catch(() => false)
          : false;

        if (!shellRendered) {
          looked.step = "results wait";
          return failure("upstream", `nothing matching ${recipe.waitFor} appeared`);
        }

        /**
         * The app is there and the results are not. Rather than deciding what
         * that means, run the parser and let it say: a page it recognises with
         * nothing on it is an empty search, and a page it does not recognise is
         * drift. Guessing here would report "no results" as a broken parser, or
         * a broken parser as "no results", and the second is worse.
         */
      }
    }

    // See EngineRecipe.settleMs: started is not finished.
    if (recipe.settleMs !== undefined && !answeredEmpty && !refusedEarly) {
      if (!(await settleResults(page, recipe.parser, recipe.settleMs))) {
        looked.step = "settle";
        return failure("upstream", `${recipe.id}: the results were still changing after ${SETTLE_BOUND_MS} ms`);
      }
    }

    const landedOn = page.url();
    looked.landed = pathOf(landedOn) ?? "";
    const html = await page.content();
    const title = await page.title().catch(() => "");
    const text = await page
      .locator("body")
      .innerText()
      .catch(() => "");

    // Section 9's rules first: an interstitial is the daemon's business as well
    // as the consumer's, because it feeds the breaker.
    const classification = classify(
      {
        requested_url: target,
        final_url: landedOn,
        title,
        html,
        status: response?.status() ?? null,
        headers: response?.headers() ?? {},
      },
      factsOf(profile),
    );
    /**
     * Written down whether or not it decides. "The classifier said nothing" and
     * "the classifier was never asked" are the two readings the log could not
     * tell apart on 13 September, and they want different work.
     */
    looked.classifier = classification ? classification.kind : "none";
    if (classification && isInterstitial(classification.kind)) {
      const outcome = registry.recordInterstitial({
        profile: profile.id,
        kind: classification.kind,
        url: landedOn,
        reason: classification.reason,
        during: options.during ?? "session",
        // This request only got here because it was the one probe allowed
        // through a wall we already knew about; finding the wall still there
        // is not the site telling us anything new. See recordInterstitial.
        probe: probing,
      });
      if (outcome.tripped) await onBreakerTrip(registry, profile.id);
      looked.step = "classifier";
      return failure("challenge", classification.reason, wallRetryAfterSec(pendingChallengeFor(registry, profile.id, landedOn), Date.now()));
    }

    /**
     * Card G2: on the search profile, a Google sign-in or "verify it's you" page (the classifier's `login`), or the
     * signed-out marker its keep-alive was calibrated with, means the session is gone: a login challenge (the
     * owner's attention row and the live view's hand-off) and `auth_required`, no results and no fall back. The
     * marker is a selector counted on the page, never a text read; uncalibrated, it is not consulted.
     */
    const gone = await searchSessionGone(profile, classification?.kind ?? null, (selector) => page.locator(selector).count());
    if (gone) {
      looked.step = "signed out";
      return searchSignedOut(registry, profile.id, landedOn, gone);
    }

    // Then the engine's own refusal pages, which the classifier does not know
    // about: "Rate limit reached" is scholar.archive.org's, not Google's.
    const wall = recipe.wall?.({ url: landedOn, title, html, text });
    looked.wall = recipe.wall ? (wall ? wall.code : "none") : "none declared";
    if (wall?.rest) {
      // Card IS1: a check the engine rests on by itself: no row, no breaker count, no phone; the answer carries the rest's seconds and never the page.
      looked.step = "recipe wall";
      return sessionCheckAnswer(registry, wall, hostOfUrl(target) ?? hostOfUrl(landedOn) ?? recipe.id);
    }
    if (wall) {
      looked.step = "recipe wall";
      // Card L1b: a wall to wait out raises its row and goes through the ladder, as the classifier's do.
      const met = meetRecipeWall(registry, { profile: profile.id, url: landedOn, wall, during: options.during ?? "session", probe: probing });
      if (met.tripped) await onBreakerTrip(registry, profile.id);
      return met.envelope;
    }

    /**
     * And then what the server actually said, before anything is parsed.
     *
     * This was missing, and on 12 September 2026 a 503 from
     * scholar.archive.org came back as `parse_failed` — "the results container
     * was not where it should be" — which googlong alerts on as markup drift.
     * The container was absent because the page was an error page. A page that
     * never parsed because it was never the page is not a parser problem.
     *
     * After the classifier and the engine's own wall on purpose: a 403 from
     * Cloudflare is a `challenge`, which is more useful than `upstream`, and a
     * site's own rate-limit page is `rate_limited`. Only what neither of them
     * recognised falls through to the status.
     */
    const status = response?.status() ?? null;
    const refused = statusFailure(status, landedOn);
    // A declared status defers the refusal until the parser has looked; see
    // EngineRecipe.answersStatus.
    const deferred = refused !== null && mayBeAnAnswer(recipe, status);
    if (refused && !deferred) {
      looked.step = "status";
      return { ...refused, ...(options.raw ? { raw: html } : {}) } as Envelope;
    }

    const parsed = (await page.evaluate(recipe.parser)) as {
      sawContainer: boolean;
      results: unknown[];
      candidates?: number;
      refused?: string;
    };
    // The parser knows this page and says it is not an answer; see EngineRecipe.parser.
    if (typeof parsed.refused === "string") {
      looked.step = "parser";
      keepDrift(registry, recipe, html, landedOn);
      return {
        ...failure("parse_failed", `${recipe.id}: ${parsed.refused}`),
        ...(options.raw ? { raw: html } : {}),
      } as Envelope;
    }
    if (refused && deferred && !parsed.sawContainer) {
      // Declared, but not a page the parser knows: the status was the answer after all.
      looked.step = "status";
      return { ...refused, ...(options.raw ? { raw: html } : {}) } as Envelope;
    }

    /**
     * Section 2: a page we could not read is parse_failed, never an empty
     * success. googlong serves an empty success to a person as "nothing
     * found", which would be a silent hole in their results.
     *
     * Three cases, and the middle one is the one this cost four days to learn:
     *
     *   no container                      the page is not what we expected
     *   rows we believed were results,    the page had results and we could
     *     and none came out                 not read them
     *   no such rows                      the site genuinely found nothing
     *
     * Google stopped publishing result destinations on 8 September 2026, every
     * row was dropped for want of a URL, and `google/search` answered `ok`
     * with zero results for four days. The middle case is what says otherwise
     * on the first one.
     *
     * `candidates` is optional in the type so that a recipe written before this
     * still compiles; undefined means "this parser does not count", which is
     * the old behaviour rather than a false alarm.
     */
    if (!parsed.sawContainer) {
      looked.step = "parser";
      keepDrift(registry, recipe, html, landedOn);
      return {
        ...failure("parse_failed", `${recipe.id}: the results container was not where it should be`),
        ...(options.raw ? { raw: html } : {}),
      } as Envelope;
    }

    /**
     * What to do about results the page published no link for.
     *
     * Google stopped publishing destinations on 8 September 2026, so every
     * Google result is linkless now. A caller that needs links should hear
     * `parse_failed` — a page of results none of which can be followed is a
     * failure for them — and that is what happens unless they opt in.
     *
     * A caller that says `params.accept_unlinked` gets what the page actually
     * has: title, snippet, the breadcrumb in `displayedUrl`, and `url: null`.
     * Opt-in rather than a change of shape, so nothing anybody sends today
     * behaves differently and adoption costs one field.
     *
     * Dropping happens here rather than in the parser because the parser cannot
     * see the request, and because a row dropped here stays counted in
     * `candidates` — which is what makes "there were results and none had
     * links" different from "there were no results".
     */
    const unlinkedOk = acceptsUnlinked(request.params);
    const results = (parsed.results as ParsedResult[])
      .filter((result) => {
        if (result.url) return true;
        return unlinkedOk && isUsableUnlinked(result);
      })
      /**
       * Position is what the caller sees, so it counts what they were given —
       * and a linkless row gets its §4.9 token here.
       *
       * Minted only for the rows that survived the filter: a token for a result
       * the caller never saw is a row in a table nobody can ever exchange, and
       * minting one per navigation for the rows we drop would fill the table
       * with those and nothing else.
       *
       * `redirect` is deleted rather than left beside the token. It is the
       * thing the token stands in for, and a consumer holding it could ask
       * Google for any destination it liked on this daemon's address.
       */
      .map((result, index) => {
        const { redirect, ...rest } = result;
        const token =
          !rest.url && redirect
            ? registry.store.mintResolveToken(
                { profile: profile.id, engine: recipe.engine, target: redirect },
                CACHE_TTL_MS,
              )
            : undefined;
        return {
          ...rest,
          position: index + 1,
          ...(token === undefined ? {} : { resolveToken: token }),
        };
      });

    /**
     * Card g1: where every row read and only the link filter dropped them (the caller did not ask for linkless rows),
     * still `parse_failed`, so nothing a caller branches on changes, in words that say so; no drift page kept, since
     * the parser read it, and the verdict names the link filter. A row that truly failed keeps the parser's words and
     * the drift save.
     */
    const empty = emptyAnswer(recipe, parsed, unlinkedOk, results.length);
    if (empty) {
      looked.step = empty.step;
      if (empty.drift) keepDrift(registry, recipe, html, landedOn);
      return {
        ...failure("parse_failed", empty.words),
        ...(options.raw ? { raw: html } : {}),
      } as Envelope;
    }

    const warnings: string[] = [];
    if (results.length === 0) warnings.push("the engine returned no results");
    const unlinked = results.filter((result) => !result.url).length;
    if (unlinked > 0) {
      // Said out loud, because a caller that stores these should know which of
      // its records cannot be followed back to a page.
      warnings.push(`${unlinked} of ${results.length} results carry no link, as the page published none`);
    }

    // Card IS1: a results page was read: whatever rest the host was on is over.
    const resultsHost = hostOfUrl(target);
    if (resultsHost) sessionRest(registry).clear(resultsHost);

    return success(recipe.engine, {
      query: request.q,
      page: request.page,
      results,
      warnings,
      ...(options.raw ? { raw: html } : {}),
    });
  } catch (error) {
    looked.step = "navigation";
    return failure("upstream", `${recipe.id}: ${(error as Error).message}`);
  } finally {
    await page.close().catch(() => undefined);
  }
}

/**
 * Whether a refused status may still carry the site's answer, for this recipe.
 * Only a status the recipe declares; everything else keeps the route's rule.
 */
export function mayBeAnAnswer(
  recipe: { readonly answersStatus?: readonly number[] },
  status: number | null,
): boolean {
  return status !== null && (recipe.answersStatus ?? []).includes(status);
}

/**
 * What a recipe's drive types, and where: one box with the query, or several
 * boxes with the params the recipe names. A param the caller did not send is
 * left out rather than typed as an empty string.
 */
export function driveBoxes(
  recipe: Pick<EngineRecipe, "drive" | "queryFor">,
  request: EngineRequest,
): { selector: string; value: string }[] {
  const drive = recipe.drive;
  if (!drive) return [];
  if (drive.input) return [{ selector: drive.input, value: recipe.queryFor?.(request) ?? request.q }];
  return Object.entries(drive.fields ?? {})
    .map(([selector, param]) => ({ selector, value: request.params[param] ?? "" }))
    .filter((box) => box.value !== "");
}

/** How long one step of a portal's form may take, its wait included. */
export const DRIVE_STEP_MS = 10_000;

/**
 * Carry out a recipe's step list, in order, each step bounded on its own.
 * Returns a failure envelope naming the step that could not be done, or null.
 */
/**
 * Run the parser until its answer has held still for `quietMs`, within
 * SETTLE_BOUND_MS. False if it was still changing at the bound. The answer is
 * compared as the container, the count and each row's url and title: what a
 * caller would be handed.
 */
export async function settleResults(
  page: Pick<Page, "evaluate">,
  parser: string,
  quietMs: number,
  boundMs = SETTLE_BOUND_MS,
  pollMs = 100,
): Promise<boolean> {
  const answer = async () => {
    const parsed = (await page.evaluate(parser).catch(() => null)) as {
      sawContainer?: boolean;
      candidates?: number;
      results?: { url?: string | null; title?: string }[];
    } | null;
    if (!parsed) return "unreadable";
    return JSON.stringify([parsed.sawContainer, parsed.candidates, (parsed.results ?? []).map((r) => [r.url, r.title])]);
  };
  const started = Date.now();
  let last = await answer();
  let since = Date.now();
  while (Date.now() - since < quietMs) {
    if (Date.now() - started >= boundMs) return false;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const now = await answer();
    if (now !== last) {
      last = now;
      since = Date.now();
    }
  }
  return true;
}

async function runSteps(page: Page, steps: readonly DriveStep[], request: EngineRequest): Promise<Envelope | null> {
  for (const [index, step] of steps.entries()) {
    const which = `step ${index + 1}`;
    // Listen before acting, or a fast postback is over before anyone looks.
    const postback =
      step.waitFor === "postback"
        ? page
            .waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame(), timeout: DRIVE_STEP_MS })
            .then(() => true)
            .catch(() => false)
        : null;
    const prefix = step.response;
    const answered =
      prefix === undefined
        ? null
        : page
            .waitForResponse((response) => response.url().startsWith(prefix), { timeout: DRIVE_STEP_MS })
            .then(() => true)
            .catch(() => false);

    if ("select" in step) {
      const wanted = "value" in step ? step.value : request.params[step.param];
      if (wanted === undefined || wanted === "") continue;
      const box = page.locator(step.select).first();
      const option = await box
        .evaluate(
          (el, want) => {
            const options = [...(el as HTMLSelectElement).options];
            const hit = options.find(
              (o) => o.value === want || o.text.trim().toUpperCase() === String(want).trim().toUpperCase(),
            );
            return hit ? hit.value : null;
          },
          wanted,
          { timeout: DRIVE_STEP_MS },
        )
        .catch(() => null);
      if (option === null) return failure("upstream", `${which}: ${step.select} has no option ${JSON.stringify(wanted)}`);
      await box.selectOption({ value: option }, { timeout: DRIVE_STEP_MS });
    } else if ("fill" in step) {
      const value = request.params[step.param] ?? "";
      if (value === "") continue;
      const box = page.locator(step.fill).first();
      await box.fill(value, { timeout: DRIVE_STEP_MS });
      const got = await box.inputValue().catch(() => "");
      if (got !== value) return failure("upstream", `${which}: ${step.fill} holds ${JSON.stringify(got)} rather than what was typed`);
    } else if ("choose" in step) {
      const wanted = (request.params[step.param] ?? "").replace(/\s+/g, " ").trim();
      if (wanted === "") continue;
      const all = page.locator(step.choose);
      // The list may be drawn by the click before; give it the step's bound to appear.
      await all.first().waitFor({ state: "attached", timeout: DRIVE_STEP_MS }).catch(() => undefined);
      const texts = (await all.allTextContents()).map((text) => text.replace(/\s+/g, " ").trim());
      const hits = texts.flatMap((text, index) => (text === wanted ? [index] : []));
      if (hits.length !== 1) {
        const how = hits.length === 0 ? "no element" : `${hits.length} elements`;
        return failure("upstream", `${which}: ${step.choose} has ${how} whose text is ${JSON.stringify(wanted)}`);
      }
      await all.nth(hits[0]!).click({ timeout: DRIVE_STEP_MS });
    } else {
      await page.locator(step.click).first().click({ timeout: DRIVE_STEP_MS });
    }

    if (answered && !(await answered)) {
      return failure("upstream", `${which}: no response from ${prefix} within ${DRIVE_STEP_MS} ms`);
    }
    if (postback) {
      if (!(await postback)) return failure("upstream", `${which}: the page was not redrawn within ${DRIVE_STEP_MS} ms`);
      await page.waitForLoadState("domcontentloaded", { timeout: DRIVE_STEP_MS }).catch(() => {});
    } else if (step.waitFor) {
      const shown = await page
        .locator(step.waitFor)
        .first()
        .waitFor({ state: "visible", timeout: DRIVE_STEP_MS })
        .then(() => true)
        .catch(() => false);
      if (!shown) return failure("upstream", `${which}: ${step.waitFor} did not appear`);
    }
  }
  return null;
}
