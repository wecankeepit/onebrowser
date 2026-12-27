/**
 * §4.8 `fetch` — one named page, read whole.
 *
 * Every route before this one is a *results page*: a query in, ranked items
 * out. This is the other shape. The caller names a page, this reads it, and the
 * payload is the body plus the circumstances of retrieval — `finalUrl` and
 * `fetchedAt` are part of the answer rather than metadata, because a citation
 * that cannot be re-checked at a stated time is not grounding.
 *
 * It follows no links of its own. One URL in, one page out, one navigation.
 *
 * ## What is reused, and why none of it is rewritten here
 *
 * This is the via fetcher's job wearing a different envelope, so it calls the
 * same guards rather than growing its own:
 *
 *   refuse / refuseAddress   loopback, link-local, RFC 1918, CGNAT and the
 *                            daemon itself, before anything opens and again
 *                            once Chrome has resolved the name
 *   decideNavigation         the class boundary
 *   pendingChallengeFor      the walled-domain gate
 *   acquireAll               all three pacing levers, slowest wins
 *   classify                 the challenge classifier
 *
 * A second implementation of any of those is how they drift apart, and the one
 * that drifts is always the one nobody is looking at.
 *
 * ## Completeness, which is the reason `settle` and `requireMarkers` exist
 *
 * A profile page returns its top card until it is scrolled — no history, no
 * dates — and *nothing in the response says so*: not the status, not the
 * length, not the timing. That is worse than a `challenge`, which at least
 * looks like a failure. A silently partial page looks like a complete record of
 * a person with no career. So the caller says what completeness means for the
 * page it asked for, and a marker still missing after settling is `incomplete`,
 * never a 200 with partial text.
 *
 * ## Every wait is a share of what is left, not a constant beside it
 *
 * The budget is measured from the claim and each wait inside takes a share of
 * the *remaining* time. Two waits given the same constant is how a route wins
 * its own race by a millisecond and makes the classification the inner wait
 * existed to produce unreachable — 8 September 2026, results wait and route
 * budget both ten seconds, eleven engine requests lost to it. The contract
 * writes that rule down; this is the file that has to keep it.
 */
import { noteStoppedWall } from "../../challenge/check-gate.ts";
import { openBackgroundPage } from "../../chrome/background-page.ts";
import { bytesOf, watchImages } from "../../via/print.ts";
import { GOOGLE_ACCOUNT_HOSTS, GOOGLE_SSO_HOSTS, GOOGLE_SURFACE_HOSTS, isGoogleAccountHost, isGoogleSsoHost, isSearchProfile, SEARCH_PROFILE_PRIVATE, type GoogleSurface } from "../../policy/google-domains.ts";
import { hostOfUrl, hasChallengeForm, SESSION_CHECK_HOST, SESSION_REST_SEC, sessionRest, sessionRestRefusal } from "../../challenge/session-check.ts";
import { classify, factsOf, hasPasswordField, isInterstitial, matchesAnyGlob } from "../../challenge/classify.ts";
import { pendingChallengeFor } from "../../challenge/pending.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../../policy/enforce.ts";
import { acquireAll, PacedError } from "../../policy/pacing.ts";
import { domainMatches, hostKeys, registrableOf } from "../../policy/resolve.ts";
import { refuse, refuseAddress, refusalReason } from "../../via/guard.ts";
import { onBreakerTrip } from "../../api/search.ts";
import { pathOf, type Registry } from "../../registry/index.ts";
import type { ResolvedProfile } from "../../config/load.ts";
import type { Lever } from "../../policy/pacing.ts";
import { failure, statusFailure, type Envelope } from "./envelope.ts";
import { PACING_PATIENCE_MS } from "./worker.ts";
import { wallRetryAfterSec, wallState, wallWords } from "../../challenge/ladder.ts";
import { wallGateAfterPacing } from "../../challenge/recipe-wall.ts";
import { claimedDomains } from "../../config/load.ts";

export type Settle = "load" | "idle" | "scroll";
export type Capture = "text" | "title" | "html";

/**
 * §4.8: per settle mode, because only the scroll pass needs the long one.
 *
 * Worst-case occupancy under the declared cadence is 4×45 + 8×20 = 340 s, under
 * a tenth of the hour. That figure is in the contract so nobody has to derive
 * it, and these three numbers are what it is derived from.
 */
export const SETTLE_BUDGET_MS: Readonly<Record<Settle, number>> = {
  load: 10_000,
  idle: 20_000,
  scroll: 45_000,
};

export const FETCH_CADENCE = {
  min_interval_ms: 3_000,
  jitter_ms: 0,
  max_per_hour: 120,
  max_per_day: 600,
} as const;

/**
 * And at most twenty of those an hour may scroll, two hundred a day (card L1; it was four and a hundred). Twenty, not
 * the forty a third of 120 would be, for the occupancy below: at 45 s each, forty would hold anon's one in-flight slot
 * for half of every hour.
 *
 * **A rate limit on a route with a long budget is an occupancy limit, and the
 * two multiply.** The first draft of §4.8 declared 20 an hour against a 45 s
 * budget, which permits 900 seconds — a quarter of every hour holding the one
 * in-flight slot on `anonymous`, refusing every googlong search that arrived.
 * That was never the intent and was not costed.
 */
export const SCROLL_CADENCE = {
  min_interval_ms: 0,
  jitter_ms: 0,
  max_per_hour: 20,
  max_per_day: 200,
} as const;

export const DEFAULT_MAX_BYTES = 512_000;
/** §1.2's whole-response ceiling, which no field may talk its way past. */
export const RESPONSE_CEILING_BYTES = 900_000;

/**
 * What is left of the budget, measured from the claim.
 *
 * Passed to every wait so that none of them can be set beside the budget
 * instead of inside it. `share` takes a fraction of what remains rather than a
 * constant, which is what makes "the inner wait ends before the outer one" true
 * by construction.
 */
export class Deadline {
  readonly at: number;
  constructor(budgetMs: number, from = Date.now()) {
    this.at = from + budgetMs;
  }
  remaining(now = Date.now()): number {
    return Math.max(0, this.at - now);
  }
  expired(now = Date.now()): boolean {
    return this.remaining(now) <= 0;
  }
  /** A fraction of what is left, floored at zero and never the whole of it. */
  share(fraction: number, now = Date.now()): number {
    return Math.floor(this.remaining(now) * Math.min(Math.max(fraction, 0), 0.9));
  }
}

export interface FetchRequest {
  url: string;
  profile: string;
  settle: Settle;
  capture: Capture[];
  requireMarkers: string[];
  maxBytes: number;
}

const SETTLES: readonly string[] = ["load", "idle", "scroll"];
const CAPTURES: readonly string[] = ["text", "title", "html"];

/**
 * Read a request body, or say exactly what is wrong with it.
 *
 * `bad_request` rather than a best effort: a consumer that sent
 * `settle: "scrol"` wants to hear about the typo, not to be quietly given
 * something else and to believe the page was read that way.
 */
export function fetchRequestFrom(body: Record<string, unknown>): FetchRequest | Envelope {
  const url = typeof body["url"] === "string" ? body["url"].trim() : "";
  if (!url) return failure("bad_request", 'the body must carry "url"');

  const profile = typeof body["profile"] === "string" && body["profile"].trim()
    ? body["profile"].trim()
    : "anonymous";

  const settle = body["settle"] === undefined ? "idle" : body["settle"];
  if (typeof settle !== "string" || !SETTLES.includes(settle)) {
    return failure("bad_request", `settle must be one of ${SETTLES.join(", ")}`);
  }

  let capture: Capture[] = ["text", "title"];
  if (body["capture"] !== undefined) {
    if (!Array.isArray(body["capture"])) return failure("bad_request", "capture must be an array");
    for (const item of body["capture"]) {
      if (typeof item !== "string" || !CAPTURES.includes(item)) {
        return failure("bad_request", `capture may contain only ${CAPTURES.join(", ")}`);
      }
    }
    capture = [...new Set(body["capture"] as Capture[])];
    if (capture.length === 0) return failure("bad_request", "capture must name at least one of text, title, html");
  }

  let requireMarkers: string[] = [];
  if (body["requireMarkers"] !== undefined) {
    if (!Array.isArray(body["requireMarkers"])) {
      return failure("bad_request", "requireMarkers must be an array of strings");
    }
    for (const item of body["requireMarkers"]) {
      if (typeof item !== "string") return failure("bad_request", "requireMarkers must be an array of strings");
    }
    requireMarkers = (body["requireMarkers"] as string[]).map((m) => m.trim()).filter(Boolean);
  }

  let maxBytes = DEFAULT_MAX_BYTES;
  if (body["maxBytes"] !== undefined) {
    if (typeof body["maxBytes"] !== "number" || !Number.isInteger(body["maxBytes"]) || body["maxBytes"] < 1) {
      return failure("bad_request", "maxBytes must be a positive integer");
    }
    maxBytes = Math.min(body["maxBytes"], RESPONSE_CEILING_BYTES);
  }

  return { url, profile, settle: settle as Settle, capture, requireMarkers, maxBytes };
}

/**
 * Cut a string to a UTF-8 **byte** ceiling without splitting a character.
 *
 * §1.2 is explicit that the bound is on encoded bytes and not on characters,
 * and that every producer measures it with `Buffer.byteLength`. The reason is
 * in the contract: `raw` at 800 000 *characters* is 0.76 MiB of Latin and
 * 2.29 MiB of CJK, so a Chinese page passed its own check and then failed the
 * 1 MiB Firestore write.
 *
 * Cutting a buffer mid-character would produce U+FFFD, so the tail is trimmed
 * back to a boundary — a replacement character in a citation is a corruption
 * of the evidence, not a rounding error.
 */
export function capBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.byteLength <= maxBytes) return { text, truncated: false };

  let end = maxBytes;
  // Back off a continuation byte (10xxxxxx) to the start of its character.
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1;
  return { text: buffer.subarray(0, end).toString("utf8"), truncated: true };
}

/** Which required markers the settled page does not show. */
export function missingMarkers(text: string, markers: readonly string[]): string[] {
  return markers.filter((marker) => !text.includes(marker));
}

/**
 * The page a scroll pass sees, narrowed to what scrolling needs.
 *
 * Narrow on purpose: it is what makes "scrolling never navigates" testable
 * without a browser, and this type is the promise. There is no `goto` here and
 * there must not be one — a scroll that re-navigated would spend a navigation
 * per step against the site's hourly share while the count said one.
 */
export interface Scrollable {
  evaluate(expression: string): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}

/**
 * The page's height, whichever element carries it. YouTube's body reports 0
 * (5 October 2026: the home feed read stopped at its first 27 items, because
 * scrolling to the body's height went nowhere and the height "never grew"), so
 * the document's is taken too.
 */
const PAGE_HEIGHT = "Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0)";

/** How far down we managed to get, and whether the page stopped growing. */
export interface ScrollResult {
  steps: number;
  settled: boolean;
}

/**
 * Scroll to the bottom at something like a human cadence, forcing lazy
 * sections to load, and stop when the page stops growing or the budget does.
 *
 * Each pause is a share of what is left rather than a constant, so a slow page
 * cannot make the pass outlive the budget it was given.
 */
export async function scrollToBottom(
  page: Scrollable,
  deadline: Deadline,
  maxSteps = 40,
  /**
   * M32, for a page that never ends (YouTube's home feed): stop as soon as this
   * expression is true, and otherwise only after two scrolls in a row add
   * nothing, since an infinite feed can pause for one.
   */
  until?: string,
): Promise<ScrollResult> {
  let steps = 0;
  let lastHeight = -1;
  let still = 0;

  while (steps < maxSteps && !deadline.expired()) {
    if (until && (await page.evaluate(until))) return { steps, settled: true };
    const height = Number(await page.evaluate(PAGE_HEIGHT));
    if (height === lastHeight) {
      still += 1;
      if (!until || still >= 2) return { steps, settled: true };
    } else {
      still = 0;
    }
    lastHeight = height;

    await page.evaluate(`window.scrollTo(0, ${PAGE_HEIGHT})`);
    steps += 1;

    // A tenth of what is left, bounded: enough for a lazy section to arrive,
    // never enough for one slow page to consume the whole budget.
    const pause = Math.min(Math.max(deadline.share(0.1), 150), 1_500);
    if (pause <= 0) break;
    await page.waitForTimeout(pause);
  }

  return { steps, settled: false };
}

/** A route cadence: what one caller's reads may come to, on one profile. */
export interface Cadence {
  min_interval_ms: number;
  jitter_ms: number;
  max_per_hour: number;
  max_per_day: number;
}

/**
 * A caller's own route levers, 23 October 2026: `<key>:fetch` and
 * `<key>:scroll` on the profile in place of the consumers' `fetch` and
 * `fetch:scroll`, so a daemon module that reads as the owner (bmoreTGIF's
 * weekly pass) neither spends the consumers' guard nor is starved by it. The
 * site's limiter, the profile's runaway guard and a profile's own tightening
 * of the fetch cadence still apply, unchanged.
 */
export interface CallerCadence {
  key: string;
  fetch: Cadence;
  scroll: Cadence;
}

/** At most this many pictures are read back from one page, and none larger than this. */
export const PAGE_PICTURES_MAX = 40;
export const PAGE_PICTURE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * A page's own pictures, read back from the browser that loaded them, M40
 * (23 October 2026). bmoreart answers 403 to a picture asked for from
 * anywhere but its own page, so a curator's pictures can only be had from
 * the tab that showed them: `Network.getResponseBody` on that tab, as the
 * bitsin print path reads its images. `select` names the pictures, by the
 * caller's own numbers, from what `extract` returned.
 */
export interface PicturesOption {
  select: (extracted: unknown) => readonly { n: number; url: string }[];
  max?: number;
  maxBytes?: number;
}

export interface PagePicture {
  n: number;
  url: string;
  contentType: string;
  base64: string;
  bytes: number;
}

export interface FetchPageOptions {
  /** The caller's own route levers; the consumers' when absent. See CallerCadence. */
  cadence?: CallerCadence;
  /** Internal only, M40: return the selected pictures' bytes from this tab. No route passes it. */
  pictures?: PicturesOption;
  /**
   * How a challenge this fetch raises is recorded. `investigation` means the
   * daemon was sent to look at the site deliberately: the wall is still
   * recorded and still gates, and the owner's phone stays quiet.
   */
  during?: "investigation" | "assembly";
  /** Overridden in tests; the route's own budget otherwise. */
  budgetMs?: number;
  /**
   * Card v3: the queue's own profile list, where it has one. A profile outside it, the default included, is refused
   * in the words of one that is not reachable, so whether it exists is not said.
   */
  profileAllowed?: (profileId: string) => boolean;
  patienceMs?: number;
  /**
   * Card WL2: whether what was extracted is what the reader came for. Only a reader that can say so closes a wall by reading its page; without
   * this, a read closes none.
   */
  readWell?: (extracted: unknown) => boolean;
  /**
   * Card RS1: a page job's read of a listing on an identity another living node holds, made as a standby's visit (contract multi-node §14.1): the
   * pacers space it as any read and the navigation is counted for the holder, but the hold's refusal is let past. Only the front page's runner passes it.
   */
  standby?: boolean;
  /**
   * Named hosts the address guard should exempt — not a class, not a range.
   *
   * Test-only, and the same affordance `/via` has for the same reason: the
   * end-to-end fixture is served from a `*.localhost` name, which is precisely
   * what the guard refuses, and a test that turned the guard off would be
   * testing a daemon nobody runs. **No route passes it**, and the unit tests
   * pin that a real request still refuses loopback and `.localhost`.
   */
  allowHosts?: readonly string[];
  /** Test-only, and separate so the post-resolution address check stays provable. */
  allowAddresses?: readonly string[];
  /**
   * Internal only, M30: an expression evaluated on the settled page before its
   * tab closes, returned as `extracted`. The front page uses it to read the
   * page's text and its story links in one look. **No route passes it**: a
   * consumer's body cannot reach these options.
   */
  extract?: string;
  /** Internal only, M32: the scroll's stop (see `scrollToBottom`). No route passes it. */
  scrollUntil?: string;
  /**
   * Internal only, M32: the one Google consumer surface this read may open —
   * the front page's read of the owner's YouTube home page, on a
   * `login: google` profile. It grants the tab this read opens, and only that
   * tab, those hosts, until it closes. **No route passes it**, and the consumer
   * door (`fetchPage`) refuses a URL outside the profile's domains before it
   * would matter.
   */
  googleSurface?: GoogleSurface;
}

/**
 * The levers a fetch clears: its own cadence, the scroll sub-limit when it is
 * scrolling, the site's limiter, and the profile's runaway guard last.
 *
 * Last matters — `acquireAll` orders the whole decision through the final
 * lever's queue, and the profile's pacer is the one every request on that
 * profile shares.
 */
/**
 * A sign-in wall on a profile that is *supposed* to be signed in is a lapsed
 * session, and the owner is the only one who can fix it, M19.
 *
 * **Section 9 already decides this and there is no class check here.** Its
 * login rule is "the final URL matches one of the profile's `login_urls`", or
 * "a password field on a page that was not asked for as a login page **and the
 * profile is `subs`**" — so `classify` says `login` on a subscription profile
 * and says nothing at all on `anonymous`, which has no `login_urls` and is not
 * `subs`. The two behaviours M19 asked for fall out of one existing rule.
 *
 * The first draft did have a class check, keyed on `redirectedToSignIn`, and it
 * was wrong in a way that mattered: it fired only when the site *moved* the
 * visitor. A site that serves its sign-in form in place, at the URL that was
 * asked for, is equally signed out — §9 says `login` for that page and the
 * redirect rule says nothing — so a silently signed-out identity profile would
 * have answered `ok` carrying a login form. That is the same failure as
 * everything else this week, on the profile that can least afford it.
 *
 * `login` reaches the phone — `canBeCleared` is true for it — and a person in
 * the live view fixes it in the time it takes to sign in.
 */
export function noteLapsedSession(
  registry: Registry,
  profile: { id: string },
  requested: string,
  finalUrl: string,
  title: string,
  reason: string,
  during: "investigation" | "assembly" | undefined = undefined,
): void {
  registry.raiseChallenge({
    profile: profile.id,
    kind: "login",
    url: finalUrl,
    title,
    reason: `${profile.id} is signed out: ${reason} (asked for ${requested})`,
    during: during ?? "session",
  });
}

/**
 * Did the site send a signed-out visitor to a sign-in wall instead of the page?/**
 * Did the site send a signed-out visitor to a sign-in wall instead of the page?
 *
 * ## Why this is not the classifier's existing login rule
 *
 * Section 9 already recognises a password prompt on a page that was not asked
 * for as one — but only on a `subs` profile, where it means a session lapsed.
 * §4.8 runs on `anonymous`, which is signed in to nothing, so that rule cannot
 * fire and a sign-in wall came back as an ordinary page. Widening the rule to
 * every class would misread any site with a login box in the corner of its
 * homepage.
 *
 * **The redirect is what makes it safe.** A page that carries a password field
 * and is the page that was asked for is a page with a login form on it. A page
 * that carries a password field and is *not* the page that was asked for is the
 * site refusing a signed-out visitor. Measured on 13 September 2026:
 *
 *     asked for  https://www.linkedin.com/feed/
 *     landed on  https://www.linkedin.com/login/?session_redirect=…%2Ffeed%2F
 *     two password fields, and the body begins "Sign in / New to LinkedIn?"
 *
 * ## Why it matters more than the error message it replaces
 *
 * node2bio saw `upstream: page.content: Unable to retrieve content because the
 * page is navigating`, which put a site saying "sign in" in the same bucket as
 * a broken recipe of ours. Settling through the redirect fixes the message —
 * and on its own would have made things **worse**, because the route then
 * answers `ok` with the sign-in page's text as though it were the profile. That
 * is the failure this week has been about in every other place: an `ok` that a
 * consumer cannot tell from an answer.
 */
export function redirectedToSignIn(requested: string, finalUrl: string, html: string): boolean {
  if (!hasPasswordField(html)) return false;
  try {
    const from = new URL(requested);
    const to = new URL(finalUrl);
    const samePage =
      from.host === to.host && (pathOf(from.href) ?? from.pathname) === (pathOf(to.href) ?? to.pathname);
    return !samePage;
  } catch {
    // Cannot tell whether it moved, so do not claim that it did.
    return false;
  }
}

/**
 * A sign-in wall served **at the address that was asked for**, M29.
 *
 * `redirectedToSignIn` keys on the URL moving, and says nothing when it does
 * not. Strava does not move it: `/athletes/<id>` answers 200 at that same
 * address with a page that is only a wall — "Log in to see Strava", "Sign up
 * with Google", "Use my email", no password field — and `fetch` answered
 * `ok: true` carrying it, a success that held nothing (29 September 2026).
 *
 * Two things together, read from the page and not from a list of sites:
 *
 * 1. **A heading that makes seeing the page conditional on signing in** — "log
 *    in / sign in / sign up / join … to see / view / continue / access / read".
 *    Not a "Log in" link in a menu, which every site has; not "sign in to get
 *    the best experience", which Pinterest lays over a profile it still shows.
 * 2. **A sign-in or register link whose parameters carry the requested
 *    address**: the site offering to sign the visitor in and bring them back
 *    *here*. A menu's "Log in" often carries a return address too, which is
 *    why this is the second condition and not the only one.
 *
 * Checked against every committed fixture — 62 real pages from 14 hosts,
 * search results, profiles, people searches, archives — before it was wired
 * in: the heading alone matched Strava's wall and nothing else.
 */
const GATE_HEADING =
  /\b(?:log ?in|sign ?in|sign ?up|join|create an account|register)\b[^.<]{0,40}?\bto (?:see|view|continue|access|read|keep reading)\b/i;
const SIGN_IN_PATH = /log.?in|sign.?(?:in|up)|register|join|auth/i;

function textOf(fragment: string): string {
  return fragment
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&rsquo;|&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function signInWallInPlace(requested: string, finalUrl: string, html: string): boolean {
  let asked: URL;
  try {
    asked = new URL(requested);
  } catch {
    return false;
  }
  const headings = [...html.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => textOf(m[2]!));
  if (!headings.some((heading) => GATE_HEADING.test(heading))) return false;

  const here = pathOf(asked.href) ?? asked.pathname;
  for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gis)) {
    let link: URL;
    try {
      link = new URL(match[2]!.replace(/&amp;/g, "&"), finalUrl);
    } catch {
      continue;
    }
    if (!SIGN_IN_PATH.test(link.pathname)) continue;
    for (const value of link.searchParams.values()) {
      try {
        const back = new URL(value);
        if (back.host === asked.host && (pathOf(back.href) ?? back.pathname) === here) return true;
      } catch {
        // Not an address; not a way back.
      }
    }
  }
  return false;
}

/**
 * The page as it finally came to rest, rather than as it was mid-flight./**
 * The page as it finally came to rest, rather than as it was mid-flight.
 *
 * node2bio fetched a LinkedIn profile on the anonymous profile and got
 * `upstream: page.content: Unable to retrieve content because the page is
 * navigating and changing the content`. The site redirects a signed-out visitor
 * to a sign-in wall; `goto` returned on the first document, the redirect was
 * still in flight when the page was read, and reading threw. So **a site saying
 * "sign in" arrived in the same bucket as a broken recipe of ours**, and those
 * want opposite actions from a person.
 *
 * Every site that gates a signed-out visitor behind a login does this, so it is
 * worth settling for properly rather than catching the message.
 *
 * Bounded by the deadline and by a count, because a page that redirects forever
 * is a real thing and waiting for it to stop is not a plan. When the count runs
 * out the error is allowed to escape and be reported as it always was.
 */
export async function readSettled(
  page: {
    url(): string;
    title(): Promise<string>;
    content(): Promise<string>;
    waitForLoadState(state: "domcontentloaded", options?: { timeout: number }): Promise<void>;
    locator(selector: string): { innerText(): Promise<string> };
  },
  deadline: Deadline,
  attempts = 3,
): Promise<{ finalUrl: string; title: string; html: string; text: string }> {
  let html = "";
  for (let attempt = 1; ; attempt += 1) {
    await page
      .waitForLoadState("domcontentloaded", { timeout: Math.max(deadline.share(0.2), 500) })
      .catch(() => undefined);
    try {
      html = await page.content();
      break;
    } catch (error) {
      // Only this one. Any other failure to read a page is a real failure and
      // retrying it would just spend the budget before saying so.
      const navigating = /navigating and changing the content/i.test((error as Error).message);
      if (!navigating || attempt >= attempts || deadline.expired()) throw error;
    }
  }

  // After the HTML, so all three describe the same document rather than the
  // one before the redirect and the one after it.
  return {
    finalUrl: page.url(),
    title: await page.title().catch(() => ""),
    html,
    text: await page
      .locator("body")
      .innerText()
      .catch(() => ""),
  };
}

export function leversForFetch(registry: Registry, profileId: string, url: string, settle: Settle, caller?: CallerCadence): Lever[] {
  /**
   * The route's cadence, tightened by the profile if it says so, M19.
   *
   * `social-linkedin` is three an hour and twenty a day rather than the route's
   * twelve and a hundred — node2bio asked for their own profile to be capped
   * rather than trusted, which is a good instinct to oblige. Merged over the
   * route's numbers rather than replacing them, so a profile that names only
   * the hourly figure keeps the route's gap.
   */
  const cadence = { ...(caller?.fetch ?? FETCH_CADENCE), ...(registry.profile(profileId)?.pacing.fetch ?? {}) };
  const levers = registry.leversFor(profileId, url, { id: caller ? `${caller.key}:fetch` : "fetch", pacing: cadence });
  if (settle !== "scroll") return levers;
  return [
    levers[0]!,
    caller
      ? { pacer: registry.enginePacer(profileId, `${caller.key}:scroll`, { ...caller.scroll }), label: `${caller.key} scrolling` }
      : { pacer: registry.enginePacer(profileId, "fetch:scroll", { ...SCROLL_CADENCE }), label: "fetch scrolling" },
    ...levers.slice(1),
  ];
}

/** The selected pictures' bytes as the tab loaded them, within the caps; and why the rest were not. */
async function readPictures(
  session: Parameters<typeof watchImages>[0],
  watched: ReturnType<typeof watchImages>,
  selected: readonly { n: number; url: string }[],
  caps: { max?: number; maxBytes?: number },
): Promise<{ pictures: PagePicture[]; missed: NonNullable<FetchSuccess["picturesMissed"]> }> {
  const max = caps.max ?? PAGE_PICTURES_MAX;
  const maxBytes = caps.maxBytes ?? PAGE_PICTURE_MAX_BYTES;
  const missed = { notLoaded: 0, notImage: 0, tooLarge: 0, overCount: Math.max(0, selected.length - max) };
  const pictures: PagePicture[] = [];
  for (const { n, url } of selected.slice(0, max)) {
    const got = await bytesOf(session, watched, url);
    if (!got) {
      missed.notLoaded += 1;
      continue;
    }
    if (!got.contentType.startsWith("image/")) {
      missed.notImage += 1;
      continue;
    }
    const bytes = Buffer.byteLength(got.base64, "base64");
    if (bytes > maxBytes) {
      missed.tooLarge += 1;
      continue;
    }
    pictures.push({ n, url, contentType: got.contentType, base64: got.base64, bytes });
  }
  return { pictures, missed };
}

/** §4.8's success envelope: the body plus the circumstances of retrieval. */
export interface FetchSuccess {
  ok: true;
  engine: "fetch";
  fetchedAt: string;
  cached: boolean;
  finalUrl: string;
  status: number | null;
  title: string | null;
  text?: string;
  html?: string;
  /** What `FetchPageOptions.extract` returned; internal callers only. */
  extracted?: unknown;
  /** How the scroll went, beside an extraction; internal callers only. */
  scroll?: ScrollResult;
  /** M40: the pictures `FetchPageOptions.pictures` selected, as this tab loaded them; internal callers only. */
  pictures?: PagePicture[];
  /** And why the others were not returned: never loaded, not an image, over the size cap, over the count cap. */
  picturesMissed?: { notLoaded: number; notImage: number; tooLarge: number; overCount: number };
  warnings: string[];
}

/**
 * Guarded, M13: a navigation must not leave the daemon's Chrome holding the
 * owner's keyboard.
 */
export async function runFetch(
  registry: Registry,
  body: Record<string, unknown>,
  options: FetchPageOptions = {},
): Promise<Envelope> {
  const parsed = fetchRequestFrom(body);
  if ("ok" in parsed) return parsed;
  const request = parsed;

  /**
   * Whose identity is being asked for, decided before the URL is looked at.
   *
   * The refusal must not depend on where the consumer wants to point the
   * profile: "you may not use the owner's library card" is true of every
   * URL, and a check that consulted the target would invite the reading that
   * some targets are fine.
   */
  const profileId = request.profile === "anonymous" ? "anon" : request.profile;
  const profile = registry.profile(profileId);
  if (!profile || !profile.reachable_by_consumers || (options.profileAllowed && !options.profileAllowed(profileId))) {
    return failure(
      "blocked_by_policy",
      `"${request.profile}" is not a profile a consuming project may name`,
    );
  }

  /**
   * And then where it may be pointed, M19.
   *
   * A `subs` profile that names `domains` is scoped to them, and the scope is
   * enforced here rather than left to the class boundary — which would allow it.
   * `decideNavigation` denies a `subs` profile only Google and domains *another*
   * `subs` profile has claimed, and lets anything unclaimed through on purpose,
   * because a subscription login flow passes through identity providers and
   * CDNs nobody has claimed and blocking those would break the sessions it
   * exists to protect. That reasoning is about the owner driving their own
   * profile. It is not about a consumer naming it: `social-linkedin` reading an
   * arbitrary page is the owner's real name appearing somewhere nobody chose.
   *
   * `anonymous` has no `domains` and is unchanged — it may still be pointed
   * anywhere the address guard allows.
   */
  const googleHost = googleHostOf(request.url);
  if (googleHost) return failure("blocked_by_policy", googleRefusal(googleHost));

  if (profile.domains.length > 0 && !servesUrl(profile, request.url)) {
    return failure(
      "blocked_by_policy",
      `"${request.profile}" only reads ${profile.domains.join(", ")}`,
    );
  }

  /**
   * And not this profile's own sign-in page.
   *
   * §9 reads a sign-in page on a `subs` profile as a lapsed session, because
   * that is what it almost always is — so a consumer could raise a login
   * challenge, and ring the owner's phone, by naming one URL. The first
   * version of this was going to make the classification cleverer. Refusing at
   * the door is better: **a consuming project has no business fetching the
   * sign-in page of a profile it does not own**, so there is nothing legitimate
   * being taken away, and the surface is removed rather than reasoned about.
   *
   * The same shape as "a consumer may name `anonymous` and nothing else": say
   * no to the request, rather than deciding afterwards what it meant.
   */
  // Its sites' sign-in pages too: a shared-session profile signs into each of
  // them, and naming one would raise the same lapsed-session challenge.
  const signInPages = [
    ...profile.login_urls,
    ...(profile.class === "subs" ? profile.sites.flatMap((site) => site.login_urls) : []),
  ];
  if (matchesAnyGlob(signInPages, request.url)) {
    return failure("blocked_by_policy", `that is ${request.profile}'s sign-in page, not a page to read`);
  }

  return registry.guardFocus(`fetch ${registrableOf(request.url) ?? "a page"}`, profileId, () =>
    runFetchInner(registry, profile, request, options),
  );
}

/**
 * The owner's own read of a page on one of their profiles, M30.
 *
 * The same path as a consumer's §4.8 fetch — the address guard, navigation
 * policy, the challenge gate, waking, the breaker, the pacing levers, a
 * background tab, the Google rail, the settle, §9's classification and the
 * sign-in checks — without the two refusals that exist only because a
 * consumer is asking: whether the profile is reachable by consumers, and
 * whether the URL is one of its sign-in pages. The URL comes from the
 * owner's own config and is held inside the profile's domains at load.
 */
export async function readAsOperator(
  registry: Registry,
  profileId: string,
  url: string,
  settle: Settle,
  options: FetchPageOptions = {},
): Promise<Envelope> {
  const profile = registry.profile(profileId);
  if (!profile) return failure("blocked_by_policy", `there is no profile "${profileId}"`);
  // Card G2f: the owner's own read (the front page, bmoreTGIF) never opens the Google search profile.
  if (isSearchProfile(profile)) return failure("blocked_by_policy", SEARCH_PROFILE_PRIVATE);
  const request: FetchRequest = { url, profile: profileId, settle, capture: ["title"], requireMarkers: [], maxBytes: RESPONSE_CEILING_BYTES };
  return registry.guardFocus(`read ${registrableOf(url) ?? "a page"}`, profileId, () =>
    runFetchInner(registry, profile, request, options),
  );
}

/**
 * Is this URL inside the profile's own `domains`?
 *
 * Through `hostKeys` and `domainMatches`, which is what the resolver uses, so a
 * `domains` entry means here exactly what it means everywhere else — a
 * registrable domain covers its subdomains, an IP or a host:port matches
 * exactly. A URL that will not parse is not inside anything.
 */
/**
 * The Google sign-in or account host a URL is on, or null.
 *
 * The second rail that replaced M22's blanket one (3 October 2026): a consumer
 * fetch never lands on a Google sign-in host (`accounts.google.com` …) or the
 * account pages (`myaccount.google.com` …), on any profile. A `login: google`
 * profile may now be reachable by consumers, and on it both would open as the
 * owner — `decideNavigation` allows the first ("sso") and `servesUrl` the
 * second, so neither gate stood in the way. Refused at the door for the URL
 * asked for, and by the fetch's own route for a redirect that lands there.
 */
export function googleHostOf(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return isGoogleSsoHost(host) || isGoogleAccountHost(host) ? host : null;
  } catch {
    return null;
  }
}

function googleRefusal(host: string): string {
  return `${host} is a Google sign-in or account host, and a consumer fetch never lands on one`;
}

export function servesUrl(profile: ResolvedProfile, url: string): boolean {
  try {
    const keys = hostKeys(url);
    // Its sites' domains too, M22: a shared-session profile serves every site
    // it signs into, and a caller asking "does this profile serve this URL"
    // means the same thing either way. See `claimedDomains`.
    return claimedDomains(profile).some((domain) => domainMatches(domain, keys));
  } catch {
    return false;
  }
}

/**
 * What to tell the caller when Chrome says `ERR_BLOCKED_BY_CLIENT`.
 *
 * **Wording, not gating.** By the time this runs the navigation has already
 * failed and *our own* navigation watch is what failed it — the answer is
 * `blocked_by_policy` either way. All that is left is whether the caller is
 * told which rule refused them or only that some rule did.
 *
 * So the rule is asked again, about where the page actually **landed** rather
 * than where it was pointed, which is the case the route's own pre-check
 * cannot see: a URL that was allowed and then redirected somewhere that is
 * not. Its own words are used when it has any; when the chain left no URL to
 * ask about, the generic sentence is still a refusal, because the watch is the
 * only thing here that blocks a request.
 *
 * **The daemon origin is read here rather than passed in.** It used to be
 * `NO_DAEMON_ORIGIN` at the call site — defensible, since nothing here gates —
 * but a chain that lands on the daemon's own origin is exactly the case where
 * the specific sentence exists and the generic one is a shrug.
 *
 * It takes the `Registry` instead of the origin for a reason a test found: with
 * the origin as a parameter, every test that passes one proves this function
 * works and proves **nothing about the call site**, which is where the argument
 * was wrong. Reaching into the registry here is what makes the fix testable —
 * the decision is inside the thing under test rather than in its caller.
 */
export function blockedSentence(
  registry: Registry,
  profile: ResolvedProfile,
  requestUrl: string,
  landed: string | null | undefined,
): string {
  const generic = `the navigation from ${requestUrl} was refused by this daemon's class boundary`;
  /**
   * Plan 1742991: a page served only over plain http, which the boundary allows, is refused by Chrome's own
   * HTTPS-First interstitial with the same `ERR_BLOCKED_BY_CLIENT`; worded as ours, it was untrue. The boundary has
   * no http rule, so an allowed http page blocked by the client is Chrome's refusal, not ours.
   */
  const chromeRefusedHttp = (url: string) =>
    /^http:\/\//i.test(url) && decideNavigation(url, profile, registry.allProfiles(), registry.daemonOriginFor(profile.id)).allowed
      ? `Chrome's HTTPS-First mode refused ${url}: the site answers only over plain http (not this daemon's boundary)`
      : null;
  if (!landed || landed === "about:blank") return chromeRefusedHttp(requestUrl) ?? generic;
  const again = decideNavigation(landed, profile, registry.allProfiles(), registry.daemonOriginFor(profile.id));
  return again.allowed ? (chromeRefusedHttp(landed) ?? chromeRefusedHttp(requestUrl) ?? generic) : again.detail;
}

async function runFetchInner(
  registry: Registry,
  profile: ResolvedProfile,
  request: FetchRequest,
  options: FetchPageOptions,
): Promise<Envelope> {
  const budget = options.budgetMs ?? SETTLE_BUDGET_MS[request.settle];
  const deadline = new Deadline(budget);

  // The same address guard `/via` uses, before anything opens: loopback,
  // link-local, RFC 1918, CGNAT — which is the tailnet — and the daemon itself.
  const refusal = refuse(request.url, registry.daemonAddresses(), options.allowHosts);
  if (refusal) {
    return failure("blocked_by_policy", `${refusalReason(refusal)}`);
  }

  const surface = options.googleSurface && profile.class === "subs" && profile.login === "google" ? options.googleSurface : null;
  const grant = surface ? { hosts: GOOGLE_SURFACE_HOSTS[surface] } : null;
  const decision = decideNavigation(request.url, profile, registry.allProfiles(), NO_DAEMON_ORIGIN, grant);
  if (!decision.allowed) {
    // Card CS1: a closed site is a visit not made: said once an hour, counted nowhere else, nothing woken (the wake is below).
    if (decision.reason === "closed_here") registry.noteClosed(profile.id, decision.domain ?? decision.host, "fetch");
    return failure("blocked_by_policy", decision.detail ?? "refused by policy");
  }

  const walled = pendingChallengeFor(registry, profile.id, request.url);
  /** Card L1c: whether this request took the ladder's probe; only then is a wall it meets not news to the breaker. */
  let probing = false;
  /** Card WL2: the wall whose try it was. */
  let tried: string | undefined;
  // Card L1: the wall's ladder (src/challenge/ladder.ts) says whether this request is its probe.
  // Card L1b: peeked here, no write; the probe is taken only once pacing has let the request through (below).
  const probe = walled ? wallState(walled, Date.now()) : null;
  if (walled && probe && !probe.take) {
    noteStoppedWall(registry, walled, probe);
    return failure("challenge", wallWords(walled.kind, registrableOf(walled.url) ?? profile.id, probe), probe.retryAfterSec);
  }

  // Card IS1: a host resting on a bot check is not visited by a fetch either (that would visit it again and lengthen the rest); no other host is refused.
  const resting = sessionRestRefusal(registry, request.url);
  if (resting) return resting;

  /**
   * A sleeping profile is started rather than refused, M21.
   *
   * Before start-on-demand this said "not running" and meant it. Once a profile
   * can be stopped to give the memory back, that answer would turn a healthy
   * profile into a failed request — so the wake happens here, every caller
   * waits on one start, and only a profile that genuinely cannot come up falls
   * through to the refusal below.
   */
  await registry.ensureAwake(profile.id);
  const supervisor = registry.supervisor(profile.id);
  const browser = supervisor?.browser;
  if (!browser) return failure("upstream", `the ${profile.id} profile is not running`);

  const breaker = registry.breakerState(profile.id);
  if (breaker.state === "open") {
    const until = breaker.until ? new Date(breaker.until).getTime() : Date.now();
    return failure("challenge", `${profile.id} is resting`, Math.max(1, Math.round((until - Date.now()) / 1000)));
  }

  const levers = leversForFetch(registry, profile.id, request.url, request.settle, options.cadence);
  try {
    await acquireAll(levers, options.patienceMs ?? PACING_PATIENCE_MS, options.standby ? { standby: true } : {});
    // And the route's own levers, which no watch will count. See
    // registry.recordEngineSlots: the scrolling lever in particular had never
    // counted a single fetch.
    registry.recordEngineSlots(profile.id, request.url, levers);
    // Card L1b: the probe is taken now, after the breaker and pacing, so a request they refused never spends it; a
    // request that raced another to the same probe finds it taken and is refused here. Card L1c: the wall as it stands
    // now, not as peeked: one another request met while this one waited gates it too, and one resolved meanwhile
    // does not.
    const gate = wallGateAfterPacing(registry, profile.id, request.url);
    if (gate.refused) {
      return gate.refused;
    }
    probing = gate.probing;
    tried = gate.tried;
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
  /**
   * In the background, never `newPage()`: a foreground tab activates Chrome,
   * and a consumer's read is not a reason to move the owner's keyboard to
   * the mini. See `chrome/background-page.ts` for the ten rows that showed it.
   */
  let page;
  try {
    page = await openBackgroundPage(browser, context);
  } catch (error) {
    return failure("upstream", `could not open a background tab: ${(error as Error).message}`);
  }
  const warnings: string[] = [];

  /**
   * The redirect half of the Google-host rail (see `googleHostOf`). The door
   * refuses a URL on a Google sign-in or account host; this refuses the page
   * *arriving* at one — a server redirect, or a script that sends the visitor
   * to sign in — so that nothing loads there as whoever this profile is.
   *
   * CDP's Fetch domain on this tab's own session, documents only, on those
   * hosts. Not Playwright's `page.route`: its handler sees only a navigation's
   * first request and never a redirect hop, so a 302 to accounts.google.com
   * went straight through it (measured, 3 October 2026 — the end-to-end test
   * caught it). Fetch pauses every hop. Every such document is failed, frame
   * or not; only the **main frame's** is remembered and refused by name, so a
   * page that merely embeds a Google prompt in an iframe still reads.
   * Subresources are untouched: a site's "Sign in with Google" script loads
   * from these hosts without taking the page anywhere.
   */
  let refusedGoogle: string | null = null;
  const tab = page;
  const guard = await context.newCDPSession(tab);
  // M32: this tab, and only this tab, may open the surface's hosts until it closes (see the finally below).
  let grantedTarget: string | null = null;
  if (surface) {
    grantedTarget = ((await guard.send("Target.getTargetInfo")) as { targetInfo: { targetId: string } }).targetInfo.targetId;
    registry.grantGoogleSurface(profile.id, grantedTarget, surface);
  }
  const mainFrame = ((await guard.send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } }).frameTree
    .frame.id;
  guard.on("Fetch.requestPaused", (event: { requestId: string; frameId: string; request: { url: string } }) => {
    if (event.frameId === mainFrame) refusedGoogle = googleHostOf(event.request.url);
    void guard.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => {});
  });
  // M40: the page's own pictures, read back from this tab after the extraction.
  const watched = options.pictures ? watchImages(guard) : null;
  if (watched) await guard.send("Network.enable", { maxTotalBufferSize: 64 * 1024 * 1024, maxResourceBufferSize: 24 * 1024 * 1024 });
  await guard.send("Fetch.enable", {
    patterns: [...GOOGLE_SSO_HOSTS, ...GOOGLE_ACCOUNT_HOSTS].map((host) => ({
      urlPattern: `*://${host}/*`,
      resourceType: "Document" as const,
      requestStage: "Request" as const,
    })),
  });

  // What this read is for, said to the navigation watch, which raises what it sees as "session" (registry).
  const withdraw = options.during ? registry.noteReadNavigation(profile.id, request.url, options.during) : null;
  try {
    /**
     * What this profile is about to read, written down, M19.
     *
     * The owner needs to answer "whose pages did this read" months later.
     * The events table is never pruned — the maintenance tick sweeps pacer
     * history, the response cache and §4.9's tokens, and deletes no events — so
     * this is the durable record rather than a second one beside it.
     *
     * **Immediately before the navigation, and nowhere earlier.** A request
     * refused for policy, for pacing, or because the browser is not running
     * read nothing, and a log that recorded those would overstate what the
     * profile did — which for this profile is the one thing the log must not
     * do. After this line, a page load is attempted and the site may see it,
     * whatever happens next.
     *
     * The URL is written whole. A registrable domain would answer "did it read
     * LinkedIn", which nobody needed to ask.
     */
    registry.record({
      level: "info",
      profile: profile.id,
      type: "fetch.read",
      msg: `${request.settle}: ${request.url}`,
    });

    /**
     * One navigation. Everything after this reads or scrolls the page it
     * landed on; nothing here navigates again, which is what keeps the pacing
     * count honest.
     */
    const response = await page.goto(request.url, {
      waitUntil: request.settle === "load" ? "load" : "domcontentloaded",
      timeout: Math.max(deadline.share(0.5), 2_000),
    });

    // The other end of the address guard, and what closes the DNS gap: Chrome
    // has resolved the name, so the connection's real address is a fact.
    const server = await response?.serverAddr().catch(() => null);
    const resolved = server?.ipAddress;
    if (resolved && !options.allowAddresses?.includes(resolved)) {
      const late = refuseAddress(resolved);
      if (late) return failure("blocked_by_policy", `${refusalReason(late)}`);
    }

    // Plan 1742991: a page read over plain http is said, by name, so the log shows every one (the anon profile only
    // reads them; Chrome tried https first and it did not answer).
    if (response && /^http:\/\//i.test(page.url())) {
      registry.record({ level: "info", profile: profile.id, type: "read.http", msg: `${page.url()}: read over plain http` });
    }

    /**
     * Did the server refuse before any of this is worth doing?
     *
     * The cheapest possible answer should be reachable without paying for the
     * expensive one first, and an error status is the cheapest answer there is.
     * Without this a 503 under `settle: "scroll"` waits for a network that will
     * never go quiet, then scrolls an error page forty times, then reports
     * `upstream` — forty-five seconds to relay a status line that arrived in
     * the first two hundred milliseconds, with the profile's one in-flight slot
     * held for all of it.
     *
     * This is the same fault the engine path had on 12 September, found there
     * first and written here a day later by the same author. Skipping the
     * settling is not skipping the classification: a 403 from Cloudflare is
     * still read and classified as a `challenge` below, because the status is
     * the *last* thing consulted rather than the first.
     */
    const refusedEarly = (response?.status() ?? 0) >= 400;

    if (!refusedEarly && (request.settle === "idle" || request.settle === "scroll")) {
      // A share of what is left, not a constant beside the budget.
      await page
        .waitForLoadState("networkidle", { timeout: Math.max(deadline.share(0.4), 1_000) })
        .catch(() => warnings.push("the network did not go quiet inside the budget"));
    }

    let scrollResult: ScrollResult | null = null;
    if (!refusedEarly && request.settle === "scroll") {
      const scrolled = await scrollToBottom(page, deadline, 40, options.scrollUntil);
      scrollResult = scrolled;
      if (!scrolled.settled) warnings.push(`scrolling stopped after ${scrolled.steps} steps`);
    }

    const { finalUrl, title, html, text } = await readSettled(page, deadline);

    // Section 9's rules before anything else is read from the page: a wall is
    // the daemon's business as well as the consumer's, and it feeds the breaker.
    const classification = classify(
      {
        requested_url: request.url,
        final_url: finalUrl,
        title,
        html,
        status: response?.status() ?? null,
        headers: response?.headers() ?? {},
      },
      factsOf(profile),
    );
    if (classification && isInterstitial(classification.kind)) {
      const outcome = registry.recordInterstitial({
        profile: profile.id,
        kind: classification.kind,
        url: finalUrl,
        reason: classification.reason,
        during: options.during ?? "session",
        probe: probing,
      });
      if (outcome.tripped) await onBreakerTrip(registry, profile.id);
      return failure("challenge", classification.reason, wallRetryAfterSec(pendingChallengeFor(registry, profile.id, finalUrl), Date.now()));
    }

    /**
     * Card IS1: scholar.archive.org's "Session Verification" page is a bot check, not the page asked for: `challenge`, the check's text is not the answer.
     * It starts no rest and writes no row or breaker count; the seconds are the engine's rest where one runs, else the first step's. Read off the form.
     */
    if (hostOfUrl(finalUrl) === SESSION_CHECK_HOST && hasChallengeForm(html)) {
      const seconds = sessionRest(registry).left(SESSION_CHECK_HOST) ?? SESSION_REST_SEC[0];
      return failure("challenge", `${SESSION_CHECK_HOST} answered with a bot check instead of the page`, seconds);
    }

    /**
     * A sign-in wall the site put in front of a signed-out visitor.
     *
     * `auth_required` rather than `upstream`, because those want opposite
     * actions from a person: one is a site's rule and the other is a bug of
     * ours. It carries no retry hint, deliberately — time does not fix it.
     *
     * **And it raises no challenge.** A `login` challenge here would put a row
     * in front of the owner asking them to sign this daemon into the site,
     * which is a decision about identity that nobody has taken and that no
     * consumer request may take on their behalf. The consumer is told the wall
     * is there; whether to stand behind it is not this route's question.
     */
    /**
     * A lapsed session on a profile that is supposed to have one, M19.
     *
     * §9's own login rule, consulted rather than re-implemented: it says `login`
     * only for a profile with `login_urls` that matched, or a password prompt on
     * a `subs` profile's page that was not asked for as a login page. It cannot
     * say it for `anonymous`, which has neither. So the two behaviours are one
     * rule: **loud on the identity profile, silent on the anonymous one**, and
     * there is no class check anywhere here.
     *
     * Above the redirect rule on purpose. A site that serves its sign-in form in
     * place is as signed out as one that redirects, and §9 sees both.
     */
    if (classification?.kind === "login") {
      noteLapsedSession(registry, profile, request.url, finalUrl, title, classification.reason, options.during);
      return failure("auth_required", `${request.url} needs a signed-in session; ${finalUrl} is a sign-in page`);
    }

    /**
     * And a site refusing a signed-out visitor, which §9 says nothing about
     * because there is no session here to have lapsed.
     *
     * `auth_required` rather than `upstream`, because those want opposite
     * actions from a person: one is a site's rule and the other is a bug of
     * ours. No retry hint — time does not fix it — and **no challenge**: a row
     * here would ask the owner to sign this daemon into somewhere it has no
     * business being, which is a decision about identity that a consumer
     * request must not be able to take by arriving.
     */
    if (redirectedToSignIn(request.url, finalUrl, html)) {
      return failure("auth_required", `${request.url} redirected to a sign-in page at ${finalUrl}`);
    }
    if (signInWallInPlace(request.url, finalUrl, html)) {
      return failure("auth_required", `${request.url} is a sign-in wall at its own address`);
    }

    // §3, from the one mapping every route shares. node2bio distinguishes
    // `not_found` from `upstream`, so the difference is made in one place.
    const status = response?.status() ?? null;
    const refused = statusFailure(status, request.url);
    if (refused) return refused;

    /**
     * Completeness, checked after settling and before anything is returned.
     *
     * Never a 200 with partial text: a silently partial page looks like a
     * complete record of a person with no career, and nothing in the response
     * would say otherwise.
     */
    const missing = missingMarkers(text, request.requireMarkers);
    if (missing.length > 0) {
      return failure(
        "incomplete",
        `settled on ${finalUrl} without ${missing.map((m) => JSON.stringify(m)).join(", ")}`,
      );
    }

    // The page tried to leave for a Google host after it loaded, and was stopped.
    if (refusedGoogle) return failure("blocked_by_policy", googleRefusal(refusedGoogle));

    const envelope: FetchSuccess = {
      ok: true,
      engine: "fetch",
      fetchedAt: new Date().toISOString(),
      cached: false,
      finalUrl,
      status,
      title: request.capture.includes("title") ? title : null,
      warnings,
    };

    if (request.capture.includes("text")) {
      const capped = capBytes(text, request.maxBytes);
      envelope.text = capped.text;
      if (capped.truncated) warnings.push(`text truncated at ${request.maxBytes} bytes`);
    }
    if (request.capture.includes("html")) {
      const capped = capBytes(html, Math.min(request.maxBytes, RESPONSE_CEILING_BYTES));
      envelope.html = capped.text;
      if (capped.truncated) warnings.push("html truncated");
    }

    // M30's front page reads its own shape from the settled page; see FetchPageOptions.extract.
    if (options.extract) {
      envelope.extracted = await page.evaluate(options.extract);
      if (scrollResult) envelope.scroll = scrollResult;
    }
    if (options.pictures && watched) {
      const read = await readPictures(guard, watched, options.pictures.select(envelope.extracted), options.pictures);
      envelope.pictures = read.pictures;
      envelope.picturesMissed = read.missed;
    }

    // Card WL2: this was the ladder's try, on the wall's own page, and the reader has what it came for.
    if (tried !== undefined && options.readWell?.(envelope.extracted) === true) {
      registry.wallPageReadClean({ profile: profile.id, tried, asked: request.url, landed: finalUrl, status, classified: classification !== null });
    }

    if (deadline.expired()) warnings.push("answered after the budget had run out");
    return envelope as unknown as Envelope;
  } catch (error) {
    const message = (error as Error).message;

    /**
     * A denial must arrive as a denial.
     *
     * The class boundary is enforced inside Chrome by the navigation watch,
     * which fails the request; Playwright reports `ERR_BLOCKED_BY_CLIENT`; and
     * this used to answer `upstream`, telling the caller the site misbehaved
     * when in fact **we** refused. `blocked_by_policy` already exists and is
     * exactly this.
     *
     * The route checks the boundary itself before navigating, so this is for
     * what that check cannot see: a URL that was allowed and then redirected
     * somewhere that is not. So the rule is asked again, about where the page
     * actually ended up, and its own words are used when it has any. When it
     * does not — a redirect chain that left no URL to ask about — the answer is
     * still a refusal, because the daemon's own watch is the only thing here
     * that blocks a request.
     */
    if (refusedGoogle) return failure("blocked_by_policy", googleRefusal(refusedGoogle));
    if (/ERR_BLOCKED_BY_CLIENT/i.test(message)) {
      return failure(
        "blocked_by_policy",
        blockedSentence(registry, profile, request.url, page.url()),
      );
    }

    if (/timeout/i.test(message)) return failure("timeout", `fetch: ${message}`);
    return failure("upstream", `fetch: ${message}`);
  } finally {
    withdraw?.();
    if (grantedTarget) registry.revokeGoogleSurface(grantedTarget);
    await page.close().catch(() => undefined);
  }
}
