/**
 * Keep-alive, plan section 13.
 *
 * A subscription session that is never used quietly expires, and the owner
 * finds out at the worst moment. So each `subs` profile is visited on its own
 * interval through the daemon's own CDP connection: open a tab, go to the
 * configured URL, wait for load plus two seconds, classify what came back,
 * record the auth state, close the tab.
 *
 * The schedule is jittered by up to an hour so the visits do not land at the
 * same minute every day.
 */
import { closedHereDomain } from "../policy/closed-here.ts";
import type { KeepaliveResult } from "../api/status.ts";
import { classify, factsOf, matchesAnyGlob, type Classification, type PageSnapshot } from "../challenge/classify.ts";
import { capture as captureMarkers, describe as describeMarkers } from "./calibrate.ts";
import type { ResolvedProfile, ResolvedSite } from "../config/load.ts";
import { googleLapseFor, siteWallIsItsOwn } from "./google-lapse.ts";
import { captureSignIn, describeSignIn } from "./lapse-shape.ts";
import type { Logger } from "../logging.ts";
import type { Registry } from "../registry/index.ts";
import { runRefresh } from "../recipes/run.ts";
import { trustedEnd } from "../recipes/pass-end.ts";
import { checkGate, noteCheckTry, ownWalls, takeBackCheckTry, URGENT_BEFORE_END_MS, visitKey, waitForVisitWall, waitForWall, wallProbeStates } from "../challenge/check-gate.ts";
import { mustRunDuringQuiet } from "../quiet/index.ts";
import { isSearchProfile } from "../policy/google-domains.ts";
import type { SecretResolver } from "../secrets/index.ts";
import { openBackgroundPage } from "../chrome/background-page.ts";
import { asksForSignIn, type PlaceSeen } from "../places/saw.ts";

/** How long a client-rendered page gets to render before the probe gives up. */
export const WAIT_FOR_MS = 10_000;

/** Section 13: wait for load plus two seconds before classifying. */
export const SETTLE_MS = 2000;
export const NAVIGATION_TIMEOUT_MS = 30_000;
/** Section 13: up to an hour of jitter on the schedule. */
export const SCHEDULE_JITTER_MS = 60 * 60_000;

/** How long a signed-out marker gets to show on a page that has already arrived. */
const SIGNED_OUT_WAIT_MS = 4_000;

/**
 * A profile's or site's first visit comes this soon, plus the jitter, rather
 * than a whole interval after it is added (M32: Aeon's first look was five
 * days off, so its session could not be confirmed or earned until then).
 */
export const FIRST_VISIT_MS = 10 * 60_000;

/** Card KB1 (contract multi-node §14.1): a visit or refresh this late is overdue; overdue ones come one by one, this long after the last one ended. */
export const OVERDUE_MS = 10 * 60_000;
export const OVERDUE_GAP_MS = 3 * 60_000;
/** A refresh whose access runs out within this (about what a full round of overdue ones takes) is not held up. */
export const LAPSE_SOON_MS = URGENT_BEFORE_END_MS;

export class KeepaliveUnavailableError extends Error {
  readonly state: string;

  constructor(profile: string, state: string) {
    super(`profile ${profile} is ${state}`);
    this.name = "KeepaliveUnavailableError";
    this.state = state;
  }
}

/** Card CS1: the visit's address is a site this machine does not open through the profile (`sites_closed_here`): thrown before anything is woken or opened. */
export class KeepaliveClosedHereError extends Error {
  readonly site: string;
  constructor(profile: string, site: string) {
    super(`${site} is closed on this machine for profile ${profile}`);
    this.name = "KeepaliveClosedHereError";
    this.site = site;
  }
}

export class KeepaliveNotConfiguredError extends Error {
  constructor(profile: string) {
    super(`profile ${profile} has no keepalive block in profiles.yaml`);
    this.name = "KeepaliveNotConfiguredError";
  }
}

export interface KeepaliveVisit {
  profile: string;
  result: KeepaliveResult;
  url: string;
  title: string;
  status: number | null;
  challenge_id: string | null;
  took_ms: number;
  next_at: string;
  /** For a place added from the page: what on the visit asked for a sign-in (src/places/saw.ts). */
  seen?: PlaceSeen;
}

export interface VisitOptions {
  /**
   * Visit this site rather than the profile itself, M22.
   *
   * The visit is otherwise identical — the profile's Chrome, the profile's
   * pacing, the same classifier — and what changes is which URL is opened,
   * whose marker decides `ok`, and where the result is written. Passing the
   * site rather than branching inside keeps one code path: a site's keep-alive
   * and a profile's are the same visit asking about different things, and two
   * implementations of that would drift the way the candidate read nearly did.
   */
  site?: ResolvedSite;
  settleMs?: number;
  /** Overridable so a test does not wait ten real seconds to fail. */
  waitForMs?: number;
  random?: () => number;
  /** A look at the page as it came, before it is judged and closed; what it throws is dropped. */
  look?: (page: Awaited<ReturnType<typeof openBackgroundPage>>) => Promise<void>;
}

export function nextVisitAt(
  everyMs: number,
  now = Date.now(),
  random: () => number = Math.random,
): string {
  return new Date(now + everyMs + Math.floor(random() * SCHEDULE_JITTER_MS)).toISOString();
}

/**
 * One keep-alive visit. Records the outcome in the store either way, so a
 * failure is as visible on the dashboard as a success.
 */
/**
 * Guarded, M13: a navigation must not leave the daemon's Chrome holding the
 * owner's keyboard. The work is unchanged; see registry.guardFocus.
 */
/**
 * Where a site sends a visitor who is not signed in, beyond a profile's own login_urls (29 October 2026): Google's
 * account host signed out redirects to www.google.com/account/about/, which the policy refuses every profile but
 * anon, so the visit ended as a blocked navigation and never as the wall it was.
 */
export const SIGN_IN_LANDINGS = ["https://www.google.com/account/about*", "https://accounts.google.com/*"];

/**
 * Whether a keep-alive records what a signed-in marker might be (`keepalive.candidates`): while it is uncalibrated, and,
 * since card y3 (plan 869727b), while it has no `signed_in_when` of its own. aeon and substack are calibrated by a
 * `signed_out_when` alone, so their keep-alives answered "signed in" from an absence, which never verifies, and recorded
 * nothing that could become a marker.
 *
 * Never on the Google search profile (card G2, plan 81de816): its selectors are fixed in its block, and the rule for its
 * signed-in pages is the keep-alive's two counts and nothing more, held here in code rather than by when stage B lands.
 */
export function recordsCandidates(
  block: { calibrated: boolean; signed_in_when?: string | null },
  profile: { class?: string; google_product?: string },
): boolean {
  if (isSearchProfile(profile)) return false;
  return !block.calibrated || !block.signed_in_when;
}

/** A navigation the policy refused, read as a sign-in wall when it was on its way to a sign-in page; else null. */
export function deniedSignIn(blocked: readonly string[], loginUrls: readonly string[]): string | null {
  return blocked.find((url) => matchesAnyGlob([...SIGN_IN_LANDINGS, ...loginUrls], url)) ?? null;
}

/**
 * Card WR2: a navigation that never got to the site (no name for it, no network, or the policy refused the address itself) was no look at its wall. A timeout or any other ending
 * counts as the try: the site may have been what stalled it.
 */
export function neverReachedSite(message: string, blocked: readonly string[], target: string): boolean {
  if (/net::ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|PROXY_CONNECTION_FAILED|NETWORK_ACCESS_DENIED)/.test(message)) return true;
  return /ERR_BLOCKED_BY_CLIENT/.test(message) && blocked.length > 0 && blocked.every((url) => url === target);
}

export async function runKeepalive(
  registry: Registry,
  profile: ResolvedProfile,
  options: VisitOptions = {},
): Promise<KeepaliveVisit> {
  return registry.guardFocus(`keepalive ${profile.id}`, profile.id, () => runKeepaliveInner(registry, profile, options));
}

async function runKeepaliveInner(
  registry: Registry,
  profile: ResolvedProfile,
  options: VisitOptions = {},
): Promise<KeepaliveVisit> {
  /**
   * Whose keep-alive block this visit is asking about, M22.
   *
   * A site's or the profile's own. Everything below reads `block` rather than
   * `profile.keepalive`, so there is one visit and not two — the same page
   * handling, the same classifier, the same candidate read, the same marker
   * rules — differing only in which URL it opens and whose marker decides.
   */
  const block = options.site ? options.site.keepalive : profile.keepalive;
  const subject = options.site?.id ?? profile.id;

  if (profile.class !== "subs" || !block) {
    throw new KeepaliveNotConfiguredError(profile.id);
  }

  // Card CS1: a visit to a site this machine does not open is not made at all: nothing woken, counted or recorded but the hourly note.
  const closed = registry.closedHere(profile.id, block.url, "visit");
  if (closed !== null) throw new KeepaliveClosedHereError(profile.id, closed);

  /**
   * A sleeping profile is started for its keep-alive rather than skipped, M21.
   *
   * This one matters most of the three. A keep-alive exists to stop a session
   * lapsing; a profile that slept through its visits would lapse **quietly**,
   * and the first anyone heard would be a login wall days later. Giving the
   * memory back is worth a Chrome start every few days.
   */
  /**
   * Is this the first visit since this Chrome started, and what did that start
   * follow? Together they are the sleep-and-wake check, M21.
   *
   * It was "was it asleep" until the manager pointed out that a restart is the
   * same physics as a sleep: the process dies, its session cookies die with it,
   * the profile directory survives. Narrowing the evidence to sleeps meant a
   * profile with session cookies could never earn a verification, because it
   * could never be slept — a circle whose only escapes were sleeping something
   * on a guess, or a route that exists to take a risk.
   *
   * **First** matters. A marker found on the first read after a start proves
   * the session came back from a dead process; found on the third it proves
   * only that it was there at some point since, and anything in between — a
   * sign-in recipe, the owner in the live view — could have re-established
   * it. Two readings that look identical and mean different things.
   *
   * Read before `ensureAwake`, which is what changes both answers.
   */
  const firstOfThisChrome = registry.firstKeepaliveOfThisChrome(profile.id);
  const startedAfter = registry.startedAfter(profile.id);
  const wokenFromSleep = registry.isSleeping(profile.id);
  /**
   * The keep-alive says so about itself, M21's grace rule.
   *
   * A profile visiting its own site to hold a session open is the daemon
   * talking to itself, not somebody using the profile — and the visit is a
   * navigation, so nothing downstream could have told the two apart. On a daily
   * keep-alive and a 3h window that is three hours of a Chrome for one page
   * load.
   */
  await registry.ensureAwake(profile.id, undefined, "keepalive");
  registry.noteKeepalive(profile.id);
  const supervisor = registry.supervisor(profile.id);
  const browser = supervisor?.browser;
  if (!supervisor || !browser) {
    throw new KeepaliveUnavailableError(profile.id, supervisor?.state ?? "stopped");
  }

  const target = block.url;
  const startedAt = Date.now();
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await openBackgroundPage(browser, context);

  let snapshot: PageSnapshot;
  /** Set to the selector when the page never showed it; see below. */
  let didNotRender: string | null = null;
  /** How long the signed-in marker was waited for, M21; see the check below. */
  let markerWaitedMs = 0;
  /** What the header held when the marker did not appear. */
  let markerMissed: Awaited<ReturnType<typeof captureMarkers>> | null = null;
  /** How many elements the marker selector matched, with and without `:visible`. */
  let markerCounts: { asWritten: number; withoutVisible: number } | null = null;
  /** Null when the profile named no marker, so nothing was asked. */
  let sawSignedIn: boolean | null = null;
  /** Main-frame navigations the policy refused, in order: a redirect's target included. */
  const blocked: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame() && /ERR_BLOCKED_BY_CLIENT/.test(request.failure()?.errorText ?? "")) {
      blocked.push(request.url());
    }
  });
  // Card WR2: a visit is the ladder's try of this profile's own wall on the site it opens (by hand or scheduled alike: a hand visit is never held); one that never reached the site
  // takes the try back.
  const triesBefore = wallProbeStates(registry, profile.id, target);
  const wallTry = noteCheckTry(registry, profile.id, startedAt, target);
  try {
    const response = await page.goto(target, {
      waitUntil: "domcontentloaded",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    /**
     * On a client-rendered site the document that arrives is a shell, and
     * judging it is judging a page that has not happened yet. If the profile
     * says what a rendered page looks like, wait for it — and if it never
     * comes, say so rather than guessing.
     */
    if (block.wait_for) {
      try {
        await page
          .locator(block.wait_for)
          .first()
          .waitFor({ state: "visible", timeout: options.waitForMs ?? WAIT_FOR_MS });
      } catch {
        /**
         * It never rendered. That is usually a slow page and not a lost
         * session — but it is also exactly what a redirect to a login page
         * looks like, since the marker will never appear there either. So the
         * classifier still gets to speak: if it recognises a wall, that answer
         * stands. Only when it sees nothing to report does this become
         * `unknown`.
         *
         * Getting this backwards would have made wait_for a way to miss a real
         * logout, which is the one thing the keep-alive exists to catch.
         */
        didNotRender = block.wait_for;
      }
    }

    await page.waitForTimeout(options.settleMs ?? SETTLE_MS);

    /**
     * And what being signed in looks like, while there is still a page to ask.
     *
     * A separate question from `wait_for`, which only says the page arrived.
     * Conflating them is how a keep-alive comes to report `signed_in` when all
     * it knows is that no login wall appeared.
     */
    if (block.signed_in_when) {
      /**
       * Waited for, not asked once, M21.
       *
       * `isVisible()` answers instantly, which is the right question for a
       * server-rendered header and the wrong one for a header that arrives
       * after hydration. Wired's is server-rendered and never showed this;
       * LinkedIn's is not.
       *
       * `wait_for` two blocks up has waited ten seconds since it was written,
       * and this asked once — two questions about the same page with two
       * different amounts of patience. The marker is the harder of the two to
       * see and had the shorter wait.
       */
      const askedAt = Date.now();
      sawSignedIn = await page
        .locator(block.signed_in_when)
        .first()
        .waitFor({ state: "visible", timeout: options.waitForMs ?? WAIT_FOR_MS })
        .then(() => true)
        .catch(() => false);
      markerWaitedMs = Date.now() - askedAt;

      /**
       * And when it does not appear, what the page did hold.
       *
       * A marker that fails is either a lapsed session or a wrong selector, and
       * "did not appear" cannot tell those apart — which is exactly the
       * position the owner was in when a selector this daemon had handed
       * them failed on the page it came from. The candidate read is already the
       * thing that describes a header; running it here means the two can be
       * compared instead of argued about.
       */
      if (!sawSignedIn) {
        markerMissed = await captureMarkers({
          url: () => page.url(),
          evaluate: (script) => page.evaluate(script),
          count: (selector) => page.locator(selector).count(),
        }).catch(() => null);
        /**
         * And the same question in Playwright's own terms, M21.
         *
         * The candidate read and the marker check disagreed about LinkedIn's
         * header — the read found `button:text-is("Me"):visible` and the check
         * waited ten seconds for that exact selector and did not see it. Both
         * of the obvious explanations were wrong: it was not timing, because
         * the read runs milliseconds later in the same visit, and it was not a
         * div described as a button, because the read reported a real `button`.
         *
         * The remaining difference is the matching itself: the read is raw DOM
         * with its own visibility test, the check is Playwright's selector
         * engine. Asking my own reader twice cannot settle that. Counting
         * matches on both sides of `:visible` can, and it is the difference
         * between "the selector matches nothing" and "it matches something
         * Playwright will not call visible" — two different fixes.
         *
         * `count()` rather than a locator that waits: a selector that matches
         * nothing makes `.first()` wait out its whole timeout, which is how a
         * LinkedIn recipe once spent thirty seconds per attempt.
         */
        const bare = block.signed_in_when.replace(/:visible\s*$/, "");
        markerCounts = {
          asWritten: await page.locator(block.signed_in_when).count().catch(() => -1),
          withoutVisible: await page.locator(bare).count().catch(() => -1),
        };
      }
    }
    /**
     * And, while the profile has no marker of its own, what one might be, M21.
     *
     * Here rather than over `snapshot.html` because visibility is the point:
     * Wired's markup carries eleven "Sign In" strings, all of them i18n JSON
     * and none of them rendered. Only the live DOM tells those apart, and the
     * keep-alive's page is the only live DOM the daemon has on this site — the
     * via proxy strips scripts, so a via read shows no header at all.
     *
     * It records and nothing reads it. The verdict below is unchanged: an
     * uncalibrated profile still answers `unknown`, because a capture that
     * quietly became a calibration would be the probe marking its own homework.
     */
    if (recordsCandidates(block, profile)) {
      const found = await captureMarkers({
        url: () => page.url(),
        evaluate: (script) => page.evaluate(script),
        // Playwright's own answer, which is the language a selector is written
        // in. Without this the read proposes translations nobody checked.
        count: (selector) => page.locator(selector).count(),
      }).catch(() => null);
      if (found) {
        registry.record({
          level: "info",
          profile: profile.id,
          type: "keepalive.candidates",
          msg: describeMarkers(found, profile.id),
        });
      }
    }

    snapshot = {
      requested_url: target,
      final_url: page.url(),
      title: await page.title(),
      html: await page.content(),
      status: response?.status() ?? null,
      headers: response?.headers() ?? {},
    };
    await options.look?.(page).catch(() => {});
  } catch (error) {
    await page.close().catch(() => {});
    if (wallTry && neverReachedSite((error as Error).message, blocked, target)) takeBackCheckTry(registry, triesBefore);
    /**
     * Refused on its way to a sign-in page: the wall, not an error (29 October 2026). The google profile's
     * keep-alive, signed out, was redirected to www.google.com/account/about/ and the policy blocked it; the
     * owner got no row. A refused redirect anywhere else is still an error.
     */
    // Card CS1: a redirect onto a site this machine does not open is blocked, whatever else it looks like: never the wall of a sign-in page, here (even where the site's
    // sign-in address is among the profile's own), since the visit was ended by the config and not by the site.
    const closedLanding = blocked.find((url) => closedHereDomain(profile.sites_closed_here, url) !== null);
    const landing = deniedSignIn(blocked.filter((url) => closedHereDomain(profile.sites_closed_here, url) === null), profile.login_urls);
    if (landing) {
      const reason = `redirected to the sign-in page ${landing}, which this profile may not open, during keep-alive`;
      const challenge = registry.raiseChallenge({ profile: profile.id, kind: "login", url: landing, title: "", reason, during: "keepalive" });
      return finish(registry, profile, {
        result: "login_required",
        url: landing,
        title: "",
        status: null,
        challenge_id: challenge.id,
        took_ms: Date.now() - startedAt,
        message: reason,
        random: options.random,
        ...(options.site ? { site: options.site } : {}),
      });
    }
    return finish(registry, profile, {
      result: "error",
      url: target,
      title: "",
      status: null,
      challenge_id: null,
      took_ms: Date.now() - startedAt,
      message: closedLanding ? `blocked: the visit was redirected to ${closedLanding}, which sites_closed_here closes on this machine` : (error as Error).message,
      random: options.random,
      ...(options.site ? { site: options.site } : {}),
    });
  }

  /**
   * Classified **before** the page is closed, because one thing below needs the
   * live page and only when the answer is `login`.
   *
   * The first version of the sign-in read sat where the wall is raised, three
   * hundred lines down and forty lines after `page.close()`. Every call would
   * have thrown on a closed page, been swallowed by the `catch` that exists so
   * note-taking cannot fail a keep-alive, and recorded nothing — a feature that
   * is green, silent, and does not work. Nothing would ever have said so.
   */
  /**
   * A measured signed-out marker on the page is a sign-in wall, M32: Aeon's
   * public home signed out is the same page with a SIGN IN button, raises no
   * wall, and so never set off the recipe the profile names. Seen, it is the
   * classifier's own `login`, and everything downstream is the usual path.
   */
  const signedOutMarker = block?.signed_out_when ?? null;
  const signedOutSeen = signedOutMarker
    ? await page
        .locator(signedOutMarker)
        .first()
        .waitFor({ state: "visible", timeout: SIGNED_OUT_WAIT_MS })
        .then(() => true)
        .catch(() => false)
    : false;
  const classification: Classification | null = signedOutSeen
    ? { kind: "login", reason: `${signedOutMarker} is on the page, which it is only when signed out` }
    : classify(snapshot, factsOf(profile));

  /**
   * A place added from the page knows signed out by its sign-in form. With the form gone, a password box or a username field may be that form with new
   * names, or one that asks for the e-mail first: then the visit can't tell (docs/first-place.md). A page that can't be read for one can't be told either.
   */
  const place = profile.class === "subs" && profile.place === true && !options.site;
  const asks: PlaceSeen | null =
    place && signedOutMarker && !classification
      ? await asksForSignIn(page).then(
          (found): PlaceSeen | null => (found ? { box: true } : null),
          (): PlaceSeen => ({ unread: true }),
        )
      : null;
  // What made it a sign-in wall on a place, for the look after Done: the form, the sign-in address, or both.
  const wall: PlaceSeen | null =
    place && classification?.kind === "login"
      ? { ...(signedOutSeen ? { form: true as const } : {}), ...(matchesAnyGlob(profile.login_urls, snapshot.final_url) ? { address: true as const } : {}) }
      : null;

  /**
   * The lapse is the look, M22's replacement for the four investigations.
   *
   * The daemon is standing on this site's sign-in page right now, in a browser
   * that is genuinely signed out, having arrived the way a visitor does. That
   * is everything the investigations wanted — "plain form or bot check", which
   * decides whether this site can ever have a recipe — and the four could not
   * run, because every one of those login URLs is on a domain its own profile
   * claims and `anon` is refused `claimed_by_other`.
   *
   * It also takes the signed-out marker comparison owed for The Atlantic and
   * the Banner: a marker that matches on a page where the profile is
   * demonstrably signed out proves nothing, and this is the one moment such a
   * page is in front of the daemon.
   *
   * Only a `login` wall, because only that means "this is the sign-in page".
   * Nothing is typed and nothing is clicked; see lapse-shape.ts.
   */
  let signInShape: Awaited<ReturnType<typeof captureSignIn>> | null = null;
  let signInReadFailed: string | null = null;
  if (classification?.kind === "login") {
    signInShape = await captureSignIn(
      {
        url: () => page.url(),
        evaluate: (script) => page.evaluate(script),
        count: (selector) => page.locator(selector).count(),
      },
      block?.signed_in_when ?? null,
    ).catch((error: unknown) => {
      // **Said out loud.** A read that quietly returns nothing is how the
      // closed-page version would have survived: green, silent, useless. If
      // this ever stops working the log says so on the visit it failed.
      signInReadFailed = (error as Error).message;
      return null;
    });
  }

  await page.close().catch(() => {});

  /**
   * Nobody has signed into this profile yet, so nothing here can tell signed in
   * from signed out on this site.
   *
   * The visit still happened, which is the other half of a keep-alive's job.
   * What it must not do is *answer*: the default reading — no login wall seen,
   * therefore signed in — is exactly wrong on a site nobody has looked at, and
   * would report a healthy session for a profile that has never had one.
   *
   * A wall is still a wall, though. If the classifier recognised one, that is a
   * fact about the site that does not depend on calibration, and it goes
   * through the normal path below.
   */
  if (!block.calibrated && !classification) {
    return finish(registry, profile, {
      result: "unknown",
      url: snapshot.final_url,
      title: snapshot.title,
      status: snapshot.status,
      challenge_id: null,
      took_ms: Date.now() - startedAt,
      message:
        "the signed-in probe is not calibrated: nobody has signed into this profile yet, " +
        "so nothing here can tell signed in from signed out on this site",
      random: options.random,
      ...(options.site ? { site: options.site } : {}),
    });
  }

  // Before anything a clean reading does: nothing is closed and nothing counts as signed in on a visit that can't tell.
  if (asks) {
    return finish(registry, profile, {
      result: "unknown",
      url: snapshot.final_url,
      title: snapshot.title,
      status: snapshot.status,
      challenge_id: null,
      took_ms: Date.now() - startedAt,
      message: asks.box
        ? "the sign-in form is gone, but a password box or a username field is on the page, so this visit can't tell"
        : "the page couldn't be read for a sign-in form, so this visit can't tell",
      seen: asks,
      random: options.random,
    });
  }

  if (!classification && didNotRender) {
    return finish(registry, profile, {
      // The visit happened and the page never arrived, so there is nothing to
      // judge. Saying login_required here would wake the owner about a
      // session that is probably fine.
      result: "unknown",
      url: snapshot.final_url,
      title: snapshot.title,
      status: snapshot.status,
      challenge_id: null,
      took_ms: Date.now() - startedAt,
      message: `nothing matching ${didNotRender} appeared, so the page was not judged`,
      random: options.random,
      ...(options.site ? { site: options.site } : {}),
    });
  }

  if (!classification) {
    /**
     * And a wall that is no longer there comes down, M22 — an amendment to
     * section 9's resolution rule, granted by the manager:
     *
     * **A keep-alive whose classification of the challenge's own URL is "not a
     * wall" retires the row as `auto`.** It is a stronger fact than the
     * navigation-completed one `autoResolve` acts on elsewhere, because the
     * classifier looked and found nothing — and it is the same fact the row was
     * raised on, read the other way.
     *
     * **Not** through `autoResolve`, which refuses a challenge whose path is
     * the one just landed on — the 13 September fix, after it retired a bot
     * check three times for having successfully loaded the bot check. A
     * classification is not a navigation completing, so that guard is the one
     * thing lifted and every other caution stays. See
     * `resolveIfNoLongerWalled`.
     *
     * The Verge and the Washington Post each had a row raised by a bug in the
     * captcha rule, fixed in `ba8fc5f`, and each kept gating its profile after
     * the fix because nothing here retired what the watch had not seen.
     */
    registry.resolveIfNoLongerWalled(profile.id, snapshot.final_url, snapshot.status, target);

    /**
     * A marker the profile named and the page did not show. No wall either, so
     * this is not a logout anybody can point at — but it is **not** a signed-in
     * session, and saying `ok` here is the reading this field exists to stop.
     */
    if (sawSignedIn === false) {
      return finish(registry, profile, {
        result: "unknown",
        url: snapshot.final_url,
        title: snapshot.title,
        status: snapshot.status,
        challenge_id: null,
        took_ms: Date.now() - startedAt,
        message:
          `${block.signed_in_when} did not appear in ${(markerWaitedMs / 1000).toFixed(1)}s, ` +
          "so the session was not confirmed" +
          (markerCounts
            ? ` (it matched ${markerCounts.asWritten} elements as written, ` +
              `${markerCounts.withoutVisible} without :visible)`
            : "") +
          (markerMissed ? `; the header held ${describeMarkers(markerMissed, profile.id)}` : ""),
        random: options.random,
      ...(options.site ? { site: options.site } : {}),
      });
    }

    /**
     * The sleep-and-wake check, passed for real, M21.
     *
     * A profile that was asleep, was started for this visit, and shows its own
     * signed-in marker has just demonstrated the thing the cookie jar can only
     * guess at: the session survived being stopped. That evidence outranks the
     * jar in both directions — `wired` holds four session cookies and sleeps
     * safely; a profile with none might still lose its session somewhere the
     * cookies do not show.
     *
     * **Marker only.** `sawSignedIn === true` means a configured
     * `signed_in_when` was found. The other `ok` is the absence of a login
     * wall, which is a weaker fact and exactly the confusion this field exists
     * to avoid — a profile with no marker cannot be verified, it needs a marker
     * first, and its uncalibrated keep-alive is already recording candidates
     * for one.
     */
    if ((firstOfThisChrome || wokenFromSleep) && sawSignedIn === true) {
      registry.store.recordSleepVerified(profile.id);
      registry.record({
        level: "info",
        profile: profile.id,
        type: "profile.sleep_verified",
        // Which kind of start it followed, because the physics is the same and
        // the circumstance is not: a crash is a fact about the machine too.
        msg:
          `still signed in against its own marker on the first visit after a ${wokenFromSleep ? "sleep" : startedAfter}; ` +
          "the session survives a dead process, so sleeping is safe for this profile",
      });
    }

    return finish(registry, profile, {
      result: "ok",
      url: snapshot.final_url,
      title: snapshot.title,
      status: snapshot.status,
      challenge_id: null,
      took_ms: Date.now() - startedAt,
      // Said differently depending on what was actually established, because
      // "signed in" from an absence and "signed in" from a marker are two
      // different amounts of knowledge.
      message: sawSignedIn === true ? "signed in; the marker is there" : "signed in",
      random: options.random,
      ...(options.site ? { site: options.site } : {}),
    });
  }

  /**
   * A site's login wall on a Google profile is the session's, M22.
   *
   * Raised on the account page rather than on the site, so five sites signed
   * out by one lapse collapse into one row through the same-site rule that
   * already exists, and the hand-off opens the page that fixes all of them.
   * Null for everything else, which is every profile today.
   */
  const lapse = googleLapseFor(profile, options.site, classification.kind);

  // Recorded here rather than where it was read, so it sits beside the
  // challenge it explains in the event log.
  if (signInShape) {
    registry.record({
      level: "info",
      profile: profile.id,
      type: "keepalive.sign_in_shape",
      msg: describeSignIn(signInShape, options.site?.id ?? profile.id),
    });
  } else if (signInReadFailed) {
    registry.record({
      level: "warn",
      profile: profile.id,
      type: "keepalive.sign_in_shape",
      msg: `could not read the sign-in page's shape: ${signInReadFailed}`,
    });
  }

  // Card GS1: the profile's own last check was good and this is the site's own sign-in page: the site is signed out, the profile is not. No card.
  if (siteWallIsItsOwn(registry.store, profile, options.site, classification.kind, snapshot.final_url)) {
    return finish(registry, profile, {
      result: "login_required",
      url: snapshot.final_url,
      title: snapshot.title,
      status: snapshot.status,
      challenge_id: null,
      took_ms: Date.now() - startedAt,
      message: `${classification.reason}; ${options.site?.id}'s own sign-in page, and this profile's own last check was good, so no card is raised on the profile (the site is signed out)`,
      random: options.random,
      ...(options.site ? { site: options.site } : {}),
    });
  }

  const challenge = registry.raiseChallenge({
    profile: profile.id,
    kind: classification.kind,
    url: lapse ? lapse.url : snapshot.final_url,
    // The title belongs to the page that was actually visited, and saying so is
    // the only thing that keeps the row honest about where the wall was seen.
    title: lapse ? `${options.site?.id ?? "a site"} signed out` : snapshot.title,
    reason: lapse ? lapse.reason : `${classification.reason}, during keep-alive`,
    during: "keepalive",
  });

  return finish(registry, profile, {
    // Only a login wall means the session is gone. Anything else is a visit
    // that did not answer the question.
    result: classification.kind === "login" ? "login_required" : "error",
    url: snapshot.final_url,
    title: snapshot.title,
    status: snapshot.status,
    challenge_id: challenge.id,
    took_ms: Date.now() - startedAt,
    message: classification.reason,
    ...(wall ? { seen: wall } : {}),
    random: options.random,
    ...(options.site ? { site: options.site } : {}),
  });
}

export function finish(
  registry: Registry,
  profile: ResolvedProfile,
  outcome: {
    result: KeepaliveResult;
    url: string;
    title: string;
    status: number | null;
    challenge_id: string | null;
    took_ms: number;
    message: string;
    seen?: PlaceSeen;
    random?: () => number;
    /** M22: whose visit this was, when it was a site's rather than the profile's. */
    site?: ResolvedSite;
  },
): KeepaliveVisit {
  const site = outcome.site;
  const everyMs = site
    ? (site.keepalive?.every_ms ?? 0)
    : profile.class === "subs" && profile.keepalive
      ? profile.keepalive.every_ms
      : 0;
  const now = Date.now();
  const nextAt = nextVisitAt(everyMs, now, outcome.random);

  /**
   * A site's result goes in the site's row, M22.
   *
   * Never in the profile's. The profile's `last_result` answers "is this
   * browser's session alive", and letting a site overwrite it would mean one
   * site being signed out reads as the whole Google session being gone — which
   * is exactly the confusion the one-challenge rule exists to prevent, arriving
   * through the back door.
   */
  if (site) {
    registry.store.setSiteKeepalive({
      profile: profile.id,
      site: site.id,
      last_at: new Date(now).toISOString(),
      last_result: outcome.result,
      next_at: nextAt,
    });
  } else {
    registry.store.setKeepalive({
      profile: profile.id,
      mode: "interval",
      last_at: new Date(now).toISOString(),
      last_result: outcome.result,
      next_at: nextAt,
      expires_at: null,
    });
  }

  /**
   * A probe that says `ok` is the fact the sign-in record was waiting for, M21.
   *
   * The record exists to stop a second autonomous attempt until somebody knows
   * the profile is signed in again. A keep-alive answering `ok` **is** that
   * knowledge — better than the resolution of a challenge, which says only that
   * a page stopped looking like a wall.
   *
   * Only `ok`. `unknown` is the probe saying it could not tell, and clearing on
   * that would be reading an absence as a fact, which is the thing this record
   * was added to stop.
   */
  if (outcome.result === "ok") {
    registry.store.clearSignInAttempt(profile.id);
    // Card V7: a session of this profile works on this node.
    registry.store.noteFirstSignIn(profile.id, "worked", new Date(now));
    // Card SC1: the profile's own visit found it signed in, so the login cards raised before the visit (a second page the owner passed on the way) are answered too.
    if (!site) registry.closeLoginCardsAfterProof(profile.id, "a keep-alive found it signed in", now - Math.max(0, outcome.took_ms));
  }

  /**
   * And a visit that did not answer `ok` retires any sleep verification, M21.
   *
   * The verification says "the session that was here survived being stopped".
   * A keep-alive that came back `login_required`, `unknown` or `error` is
   * saying the session it vouched for is not the session now — and a stale
   * `verified` would go on granting sleep to a profile whose state nobody can
   * currently establish, which is precisely the reading this whole area exists
   * to refuse. It is earned again by the next wake that finds the marker.
   */
  if (outcome.result !== "ok") registry.store.clearSleepVerified(profile.id);

  registry.record({
    level: outcome.result === "ok" ? "info" : "warn",
    profile: profile.id,
    type: "keepalive.completed",
    msg: `${outcome.result} in ${outcome.took_ms}ms: ${outcome.message}`,
  });

  return {
    profile: profile.id,
    result: outcome.result,
    url: outcome.url,
    title: outcome.title,
    status: outcome.status,
    challenge_id: outcome.challenge_id,
    took_ms: outcome.took_ms,
    next_at: nextAt,
    ...(outcome.seen ? { seen: outcome.seen } : {}),
  };
}

export interface SchedulerOptions {
  registry: Registry;
  logger: Logger;
  /** How often the due list is checked, not how often a profile is visited. */
  tickMs?: number;
  random?: () => number;
  /** Injectable so a test does not need a real Keychain item. */
  resolver?: SecretResolver;
}

/**
 * Checks which profiles are due rather than holding one timer per profile, so
 * a config reload or a restart cannot leave a stale timer behind.
 */
export class KeepaliveScheduler {
  #registry: Registry;
  #logger: Logger;
  #tickMs: number;
  #random: () => number;
  #timer: NodeJS.Timeout | null = null;
  #running = new Set<string>();
  /** Card KB1: when the last overdue one ended, and when each still overdue was last tried, whatever came of it (it goes behind the others). */
  #overdueEndedAt = -Infinity;
  #tried = new Map<string, number>();
  #resolver: SecretResolver | undefined;

  constructor(options: SchedulerOptions) {
    this.#registry = options.registry;
    this.#logger = options.logger;
    this.#tickMs = options.tickMs ?? 60_000;
    this.#random = options.random ?? Math.random;
    this.#resolver = options.resolver;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.tick(), this.#tickMs);
    this.#timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /**
   * One site's turn, M22.
   *
   * The same three rules a profile's visit follows, for the same reasons: a
   * site seen for the first time is **scheduled** rather than visited, so
   * starting the daemon never sets every site going at once; quiet defers
   * rather than skips, so the visit happens rather than waiting for a later
   * tick to notice; and a site whose profile is already busy waits its turn,
   * because they share one Chrome.
   *
   * Returns whether it actually visited, so the caller can report what ran.
   */
  async #tickSite(
    profile: ResolvedProfile & { class: "subs" },
    site: ResolvedSite,
    now: number,
    turn: (key: string, nextAt: string) => boolean,
  ): Promise<boolean> {
    if (!site.keepalive) return false;
    // Card CS1: a site this machine does not open has no visits scheduled here, and its schedule is left as it is.
    if (closedHereDomain(profile.sites_closed_here, site.keepalive.url) !== null) return false;
    if (this.#running.has(profile.id)) return false;
    const key = `${profile.id}/${site.id}`;

    const state = this.#registry.store.siteKeepalive(profile.id, site.id);
    if (!state.next_at) {
      this.#registry.store.setSiteKeepalive({
        ...state,
        next_at: nextVisitAt(Math.min(site.keepalive.every_ms, FIRST_VISIT_MS), now, this.#random),
      });
      return false;
    }
    if (new Date(state.next_at).getTime() > now) return false;

    const quietUntil = this.#registry.store.quietUntil();
    if (quietUntil) {
      // A site has no expiry to race, so quiet always defers it. The
      // `mustRunDuringQuiet` exception exists for an entitlement that would
      // lapse, and a site's session lapsing is a sign-in rather than a loss.
      this.#registry.store.setSiteKeepalive({ ...state, next_at: quietUntil });
      this.#registry.record({
        level: "info",
        profile: profile.id,
        type: "keepalive.deferred",
        msg: `quiet until ${quietUntil}; ${site.id}'s visit waits`,
      });
      return false;
    }

    // Card WR2: this profile's own wall on THIS site is the ladder's business: the visit waits for its try, is that try, or stops after two until the owner looks. The profile's other
    // sites go on.
    const gate = checkGate(ownWalls(this.#registry, profile.id, site.keepalive.url), now, false);
    if (!gate.go) {
      waitForVisitWall(this.#registry, profile, visitKey(site), state.next_at, gate, now, (iso) => this.#registry.store.setSiteKeepalive({ ...state, next_at: iso }));
      return false;
    }
    if (!turn(key, state.next_at)) return false;
    this.#running.add(profile.id);
    try {
      const visit = await runKeepalive(this.#registry, profile, { random: this.#random, site });
      this.#logger.info(
        { profile: profile.id, site: site.id, result: visit.result },
        "site keep-alive visit",
      );
      return true;
    } catch (error) {
      this.#logger.warn({ profile: profile.id, site: site.id, err: error }, "site visit failed");
      this.#registry.record({
        level: "warn",
        profile: profile.id,
        type: "keepalive.skipped",
        msg: `${site.id}: ${(error as Error).message}`,
      });
      return false;
    } finally {
      this.#running.delete(profile.id);
    }
  }

  /**
   * Run whatever is due. A profile with a `refresh` block is re-earned by its
   * recipe; one with only `keepalive` is visited. Both are scheduled rather
   * than fired at startup, so starting the daemon never causes a burst.
   */
  async tick(now = Date.now()): Promise<string[]> {
    const ran: string[] = [];
    await this.#registry.quietAfterAway?.();
    const began = Date.now();
    const next = this.#nextOverdue(now);
    // Card KB1: one on time goes as ever; of the overdue ones only the one whose turn it is, and only when nothing else is running by now.
    let took = false;
    const turn = (key: string, nextAt: string, over = false): boolean => {
      if (!over && !(now - Date.parse(nextAt) > OVERDUE_MS)) return true;
      if (key !== next || took || this.#running.size > 0) return false;
      took = true;
      this.#tried.set(key, now);
      return true;
    };
    try {
      return await this.#run(now, ran, turn);
    } finally {
      if (took) this.#overdueEndedAt = now + (Date.now() - began);
    }
  }

  /**
   * Card KB1: the overdue visit or refresh whose turn it is, or null while the last one ended less than 3 minutes ago or something is running. Refreshes first,
   * then the longest overdue; one tried already and overdue still (it could not start, or its run is held) goes behind the others. Only what could run now is asked, so that none waits for one that cannot.
   */
  #nextOverdue(now: number): string | null {
    if (this.#running.size > 0 || now - this.#overdueEndedAt < OVERDUE_GAP_MS) return null;
    const store = this.#registry.store;
    const late: { key: string; refresh: boolean; at: number }[] = [];
    const add = (key: string, nextAt: string | null, refresh = false, over = false): void => {
      if (!nextAt) return;
      const at = Date.parse(nextAt);
      if (over || now - at > OVERDUE_MS) late.push({ key, refresh, at: Math.min(at, now) });
    };
    for (const profile of this.#registry.subsProfiles) {
      if (profile.class !== "subs" || this.#registry.holds?.keepaliveBlocked(profile.id, now) || this.#registry.firstSignInWaits(profile.id)) continue;
      for (const site of profile.sites) if (site.keepalive && closedHereDomain(profile.sites_closed_here, site.keepalive.url) === null) add(`${profile.id}/${site.id}`, store.siteKeepalive(profile.id, site.id).next_at);
      if (!profile.refresh && profile.keepalive && closedHereDomain(profile.sites_closed_here, profile.keepalive.url) !== null) continue;
      if (profile.refresh ? this.#registry.holds?.useBlocked(profile.id, now) || !profile.refresh.renews_here : !profile.keepalive) continue;
      add(profile.id, store.keepalive(profile.id).next_at, Boolean(profile.refresh), !profile.refresh && this.#registry.unchecked?.due(profile.id) === true);
    }
    for (const key of this.#tried.keys()) if (!late.some((l) => l.key === key)) this.#tried.delete(key);
    const tried = (key: string): number => this.#tried.get(key) ?? 0;
    late.sort((a, b) => tried(a.key) - tried(b.key) || Number(b.refresh) - Number(a.refresh) || a.at - b.at);
    return late[0]?.key ?? null;
  }

  async #run(now: number, ran: string[], turn: (key: string, nextAt: string, over?: boolean) => boolean): Promise<string[]> {
    for (const profile of this.#registry.subsProfiles) {
      if (profile.class !== "subs") continue;
      // Card R1: a standby's visit waits while the identity has an open pause on the other node, and until the hold document has been read.
      if (this.#registry.holds?.keepaliveBlocked(profile.id, now)) continue;
      // Card V7: never signed in on this node: it waits for the owner.
      if (this.#registry.firstSignInWaits(profile.id)) continue;

      // Each site on its own schedule, M22, before the profile's own. A site
      // visit is an ordinary keep-alive on the profile's Chrome; what makes it
      // a site's is which URL it visits and whose marker it checks.
      for (const site of profile.sites) {
        const visited = await this.#tickSite(profile, site, now, turn);
        if (visited) ran.push(`${profile.id}/${site.id}`);
      }

      const isRecipe = Boolean(profile.refresh);
      if (!isRecipe && !profile.keepalive) continue;
      // Card CS1: the profile's own visit to a closed site is not scheduled here (a pass's renewal is `refresh.renews_here: false`, as before).
      if (!isRecipe && closedHereDomain(profile.sites_closed_here, profile.keepalive!.url) !== null) continue;
      // Card JS1b: this machine makes no renewal of this pass: the schedule starts none (the sites above, and the holds, are as they were).
      if (profile.refresh && !profile.refresh.renews_here) continue;
      // Card P3 (contract multi-node §14.1): a library pass runs on the holder only, past its takeover wait. The schedule is left as it is: a node
      // that takes over adopts the last pass's state from the hold document and runs only if it is due.
      if (isRecipe && this.#registry.holds?.useBlocked(profile.id, now)) continue;
      if (this.#running.has(profile.id)) continue;

      const state = this.#registry.store.keepalive(profile.id);
      if (!state.next_at) {
        // Never run. A recipe with no reported expiry yet falls back to
        // keepalive.every, or to its own margin when there is no keepalive
        // block at all, which is the only interval the owner has named.
        const firstIn = profile.keepalive
          ? profile.keepalive.every_ms
          : (profile.refresh?.margin_ms ?? 0);
        this.#registry.store.setKeepalive({
          ...state,
          mode: isRecipe ? "recipe" : "interval",
          next_at: isRecipe
            ? new Date(now + firstIn).toISOString()
            : nextVisitAt(Math.min(firstIn, FIRST_VISIT_MS), now, this.#random),
        });
        continue;
      }
      // Card KB1: a sign-in not checked since this node came back is visited whatever its schedule says.
      const check = !isRecipe && this.#registry.unchecked?.due(profile.id) === true;
      if (!check && new Date(state.next_at).getTime() > now) continue;

      // Quiet mode: the owner has asked for their machine back. Scheduled
      // work waits — unless waiting would push it past the point of being
      // useful, which for an entitlement that expires is a lost subscription
      // rather than a late run.
      const quietUntil = this.#registry.store.quietUntil();
      let ranDuringQuiet = false;
      if (quietUntil) {
        const mustRun =
          isRecipe &&
          mustRunDuringQuiet(quietUntil, {
            expiresAt: trustedEnd(profile, state.expires_at, now),
            marginMs: profile.refresh?.margin_ms ?? 0,
            dueAt: state.next_at,
          });
        if (!mustRun) {
          // Deferred, not skipped: the schedule is pushed to the end of quiet
          // so it happens rather than waiting for the next tick to notice.
          this.#registry.store.setKeepalive({ ...state, next_at: quietUntil });
          this.#registry.record({
            level: "info",
            profile: profile.id,
            type: isRecipe ? "refresh.deferred" : "keepalive.deferred",
            msg: `quiet until ${quietUntil}; this run waits`,
          });
          continue;
        }
        ranDuringQuiet = true;
      }

      // Card WR1 (repair 13): an end that cannot be true is no end.
      const passEnd = isRecipe ? trustedEnd(profile, state.expires_at, now) : null;
      const left = passEnd ? Date.parse(passEnd) - now : Infinity;
      const lapses = left > 0 && left <= LAPSE_SOON_MS;
      // Card WR1: a wall of this node's own on the pass's site is the ladder's business: the check waits for its try, is that try, or stops after two.
      if (isRecipe) {
        const gate = checkGate(ownWalls(this.#registry, profile.id), now, left <= LAPSE_SOON_MS);
        if (!gate.go) {
          await waitForWall(this.#registry, profile, state, gate, now);
          continue;
        }
      }
      // Card WR2: the same for an ordinary keep-alive, for the site it opens (no urgency: no pass ends there).
      else if (profile.keepalive) {
        const gate = checkGate(ownWalls(this.#registry, profile.id, profile.keepalive.url), now, false);
        if (!gate.go) {
          waitForVisitWall(this.#registry, profile, visitKey(undefined), state.next_at, gate, now, (iso) => this.#registry.store.setKeepalive({ ...state, next_at: iso }));
          // Card KB1: a visit for a sign-in not checked since this node came back goes through the same gate (an own wall counts there too). Held, the sign-in stays unchecked, with the reason on
          // the dashboard; the list's own back-off (30 minutes, doubling to 12 hours) spares the gate the question at every tick, and the owner's look brings the visit forward as for any other.
          if (check) this.#registry.unchecked?.failed(profile.id, gate.stop ? "a wall stands on this site: asked twice, not again until the owner looks" : "a wall stands on this site: the visit waits for the ladder's try");
          continue;
        }
      }
      if (!ranDuringQuiet && !lapses && !turn(profile.id, state.next_at, check)) continue;

      this.#running.add(profile.id);
      try {
        if (isRecipe) {
          if (ranDuringQuiet) {
            this.#registry.record({
              level: "warn",
              profile: profile.id,
              type: "refresh.ran_during_quiet",
              msg:
                `quiet until ${quietUntil}, but waiting would have passed this profile's deadline; ` +
                "running rather than letting the access lapse",
            });
          }
          const run = await runRefresh(this.#registry, profile, this.#logger, {
            ...(this.#resolver ? { resolver: this.#resolver } : {}),
          });
          ran.push(profile.id);
          this.#logger.info({ profile: profile.id, ok: run.ok }, "refresh run");
        } else {
          const visit = await runKeepalive(this.#registry, profile, { random: this.#random });
          ran.push(profile.id);
          this.#logger.info({ profile: profile.id, result: visit.result }, "keep-alive visit");
        }
      } catch (error) {
        if (check) this.#registry.unchecked?.failed(profile.id, (error as Error).message);
        this.#logger.warn({ profile: profile.id, err: error }, "scheduled run could not start");
        this.#registry.record({
          level: "warn",
          profile: profile.id,
          type: isRecipe ? "refresh.skipped" : "keepalive.skipped",
          msg: (error as Error).message,
        });
      } finally {
        this.#running.delete(profile.id);
      }
    }
    return ran;
  }
}
