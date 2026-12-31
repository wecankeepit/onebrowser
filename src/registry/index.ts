/**
 * In-memory state per profile, plan section 2.
 *
 * The registry is the single place that knows what every profile is doing, and
 * `status()` is the only thing that renders the section 6 document. Everything
 * else — the supervisor, the pacer, the keep-alive scheduler, the search route
 * — reports into it.
 *
 * What is genuinely runtime lives here: the supervisor, the pacer, and how many
 * sessions are open right now. Everything the dashboard shows as a total or a
 * history lives in the store, so a daemon restart does not blank the numbers.
 */
import { ClosedNotes, closedHereDomain, type ClosedWay } from "../policy/closed-here.ts";
import { loginLapse } from "../challenge/lapse.ts";
import { HomeArchive, HOME_ARCHIVE, isArchiveUrl } from "../home-archive/index.ts";
import type { BrowseRunner } from "../browse/run.ts";
import { challengeAsk, otherAsk } from "../api/attention-ask.ts";
import { SHOWN_MS, type SignInEndRow } from "../programs/sign-in-end.ts";
import type { ChromeSupervisor } from "../chrome/supervisor.ts";
import type { ResolvedConfig, ResolvedProfile } from "../config/load.ts";
import type {
  AttentionItem,
  EventLevel,
  EventRow,
  ProfileStatus,
  StatusDocument,
} from "../api/status.ts";
import { Pacer, type Lever, type Limits } from "../policy/pacing.ts";
import type { PerDomainPacing } from "../config/schema.ts";
import { hostKeys, registrableOf } from "../policy/resolve.ts";
import { OwnLine } from "../policy/own-line.ts";
import { parkTabs, PARK_AFTER } from "../policy/park.ts";
import type { RunningHandoff } from "../chrome/handoff.ts";
import { activatePid, withFocusGuard } from "../policy/focus.ts";
import type { DaemonOrigin, SurfaceGrant } from "../policy/enforce.ts";
import { canBeCleared, describeChallenge, liveViewUrl, RECENT_WALL_MS, standbySilentSubject } from "../challenge/handler.ts";
import type { Failing } from "../failing/index.ts";
import { engineFor, engineIds } from "../engines/index.ts";
import { FocusMonitor } from "../policy/focus-monitor.ts";
import { ActivityLog } from "../policy/activity.ts";

/** How long the daemon must have been quiet before it is safe to stop. */
export const RESTART_QUIET_MS = 60_000;
/** Card lw-restart-turns: how long a restart that asked "may I?" counts as waiting: `scripts/safe-restart.sh` asks every 5 s, and one that gave up says nothing more. */
export const RESTART_WAITS_MS = 15_000;
/** How recent a live view's last input must be for the view to hold a restart. */
export const LIVE_VIEW_BUSY_MS = 2 * 60_000;
import { writeQuietFile } from "../quiet/index.ts";
import { pressNow, QUIET_NOTICE_AGE_MS, QUIET_NOTICE_WAIT_MS, QUIET_VISIT_AGE_MS, QUIET_VISIT_WAIT_MS, restSubject, type QuietPeers, type QuietPress } from "../quiet/shared.ts";
import { QUIET_FILE } from "../paths.ts";
import { Breaker, type BreakerStatus } from "../policy/breaker.ts";
import { releaseCheckAfterLook, releaseVisitsAfterLook } from "../challenge/check-gate.ts";
import { isInterstitial, isSorryPath, challengeId } from "../challenge/classify.ts";
import type { Holds } from "../holds/manager.ts";
import type { Unchecked } from "../holds/unchecked.ts";
import { SEAT_LONG_KEY, SIGN_IN_KEY } from "../holds/state.ts";
import { SEAT_IDENTITY } from "../holds/seats-reading-job.ts";
import { handlerFor, type ChallengeHandler } from "../challenge/handler.ts";
import { createLogger, type Logger } from "../logging.ts";
import { envFileMtimeMs, parseSecretRef, SecretResolver } from "../secrets/index.ts";
import { maySleep, shapeOf, type CookieShape } from "../chrome/sleep.ts";
import { DisabledNotifier, nextNoticeAt, sendFailure, type Notification, type Notifier } from "../notify/index.ts";
import { SessionRegistry } from "../sessions/index.ts";
import type {
  Challenge,
  DeferredNotification,
  ChallengeKind,
  CounterField,
  DetectedDuring,
  Resolution,
  Store,
} from "../store/index.ts";
import { claimedDomains } from "../config/load.ts";

/**
 * Why a profile's Chrome is running, M21's grace rule. `request` is the only
 * one that means somebody wanted **work**; see `Registry.#wokenFor`.
 *
 * `look` is a live view waking a profile to be looked at, M25. It is a distinct
 * intent, it is known at the moment of waking, and saying it there rather than
 * reconstructing it at close is what lets the existing ranking do the rest: a
 * keep-alive firing mid-view upgrades to `keepalive`, a consumer request to
 * `request`, and each then gets the window it should. A close-time
 * reconstruction would have to re-derive all of that from timestamps.
 *
 * On 16 September the owner opened views on profiles repeatedly and closed
 * them without navigating. Every one took the full three-hour window at roughly
 * 450 MB, on a machine that was already swapping, because the live view called
 * `ensureAwake` with its default of `request` — right for every other caller
 * and wrong for the one that is somebody asking to *look*.
 */
export type WakeReason = "boot" | "look" | "keepalive" | "request";
import { GOOGLE_SURFACE_HOSTS, isGoogleAccountHost, type GoogleSurface } from "../policy/google-domains.ts";
import { recipeIdentity, type RefreshResult } from "../recipes/index.ts";
import { wallState, withoutQuery, type WallState } from "../challenge/ladder.ts";

/** The last fifty rows, as promised by section 6. */
export const EVENT_TAIL = 50;

/**
 * Section 9: a resolution counts as human when a live view was open within this
 * window, and as auto otherwise.
 */
/**
 * How long a caller waits for a sleeping profile to come up before being told
 * the profile is not available. Chrome takes about half a second cold; this is
 * generous against that and still inside every route's budget.
 */
export const WAKE_TIMEOUT_MS = 15_000;

/**
 * Why a handed-off profile was not woken, 9 October 2026: the live view woke
 * bcpl ten seconds after Hand off and a second Chrome went for the directory
 * the owner's Chrome held. Every waker that says why it failed says this.
 */
export const HANDED_OFF_REASON = "handed off to the owner; press Done on the dashboard first";

/**
 * How often the focus guard may fire on one profile before it is the guard that
 * is wrong. Three in ten minutes is well above an accident and well below the
 * ten in three that went unnoticed.
 */
export const FOCUS_FIGHT_TIMES = 3;
export const FOCUS_FIGHT_WINDOW_MS = 10 * 60_000;

export const HUMAN_WINDOW_MS = 2 * 60_000;

/** Section 9: after this long with no resolution, the daemon gives up. */
export const ABANDON_AFTER_MS = 24 * 60 * 60_000;

/** Card P3c: how the record of an attempt reads that ended before it touched the site, for want of a name; and once the name has come. */
const NAMES_MISSING = "names missing";
const NAMES_ARRIVED = "names arrived";
const NOTHING_TYPED = "the connection failed before any page came and nothing was typed, so one more attempt follows";
export const SIGN_IN_AGAIN_MS = 15 * 60_000;

/**
 * Card G2 step three: sign-in recipes held to a number of attempts a day, beside the one attempt per lapse (which a
 * changed .env or a changed recipe re-arms). The Google search profile's: one a day, the owner's account being in
 * the owner's family group.
 */
export const SIGN_IN_DAILY_CAP: Readonly<Record<string, number>> = { "google-search-sign-in": 1 };

/**
 * Card GS2: the values a sign-in recipe does not start without. Where one is missing on this node no page is opened and the day's attempt stays unspent;
 * it is said once, by name, and the owner is asked as for any lapse. (Its own `optionalSecrets` let a run go as far as Google's home page.)
 */
export const SIGN_IN_NEEDS_VALUES: Readonly<Record<string, readonly string[]>> = { "google-search-sign-in": ["account_email", "account_password"] };
/** Card RA1b: what came of an attempt at a sign-in: it `worked` (or the wall was already resolved), the person was `asked` (the handler returned and was not covered by a standby), or `nothing` (a mark kept for a silent wall stays). */
export type SignInOutcome = "worked" | "asked" | "nothing";

/** Card RA1b: how long this node has held an identity, unbroken, before a wall a covered standby kept silent is dealt with (of 106 take-overs that ended on linuxbox since 20 December, 74 were over within it). */
export const SILENT_WALL_ASKED_AFTER_MS = 15 * 60_000;
const MIN_MS = 60_000;
/** Card GS2: how `challenge.sign_in_waits` begins when the recipe waits for the hold, not for a value. */
const WAITS_FOR_HOLD = "waits for the hold";

/**
 * How long an open challenge whose handler is `notify` keeps its profile from
 * sleeping (card y, plan d0132e2). Nobody is standing at a wall the daemon only
 * told the owner about: run 58's etix.com wall on anon (15:49Z, 10 November,
 * acknowledged the same millisecond) held 1,370 MB up for its whole day. Half an
 * hour leaves the live view time to be opened; the challenge stays open in the
 * record and is abandoned at ABANDON_AFTER_MS as before.
 */
export const NOTIFY_HOLDS_MS = 30 * 60_000;

/** A wall on the anonymous profile met by a make's read or an investigation: nobody's to clear. */
export function oneOffOnAnon(registry: Pick<Registry, "profile">, challenge: Pick<Challenge, "profile" | "detected_during">): boolean {
  return registry.profile(challenge.profile)?.class === "anon" && (challenge.detected_during === "assembly" || challenge.detected_during === "investigation");
}

/** The address an interstitial says it interrupted: Google's /sorry page's `continue`, when it is an http(s) URL. */
function interruptedBy(url: string): string[] {
  if (!isSorryPath(url)) return [];
  try {
    const target = new URL(url).searchParams.get("continue");
    return target && /^https?:\/\//i.test(target) ? [target] : [];
  } catch {
    return [];
  }
}

/** Why the daemon acknowledged a one-off read's wall on anon, for the event. */
function oneOffReason(challenge: Pick<Challenge, "detected_during">): string {
  return challenge.detected_during === "assembly" ? "a bmoreTGIF make's read" : "an investigation";
}

/** Just the part of the navigation watch the rest of the daemon asks about. */
export interface NavigationWatch {
  lastNavigatedAt(targetId: string): number | undefined;
}

export interface RecordedEvent {
  level: EventLevel;
  type: string;
  msg: string;
  profile?: string | null;
}

export interface RegistryOptions {
  config: ResolvedConfig;
  store: Store;
  version: string;
  startedAt: Date;
  bindAddress: string;
  port: number;
  /**
   * Where the quiet timestamp is written for everything that is not the daemon.
   * Tests point this somewhere harmless: writing the real one puts the
   * owner's machine into quiet mode, and their test suite refuses to run.
   */
  quietFile?: string;
  /** Card RV3b: how long a sign-in's gate waits for its count to be confirmed in the hold document, ms (default 10 s). */
  signInWriteWaitMs?: number;
  /** A short git hash, or "dev": what this daemon is running. */
  build?: string;
  /**
   * M20: where an autonomous sign-in writes its run log. Optional, and silent
   * when absent — a test that never triggers one should not have to supply a
   * logger, and a sign-in that happens without one still records its events
   * through `record`, which is where the owner reads them anyway.
   */
  logger?: Logger;
  /**
   * M20: when the credentials file was last written. Injectable because the
   * default reaches the repository's real `.env`, and a test whose result
   * depends on whether the developer happens to have one — and on what its
   * mtime is — is a test that says something different on every machine.
   */
  envMtime?: () => number | null;
  /** Card GS2: reads whether a recipe's values are here before it starts. The daemon's own by default; a test's stand-in otherwise. */
  signInValues?: Pick<SecretResolver, "resolve">;
  /** The hash of a recipe's module, for re-arming sign-in when it changes. */
  recipeIdentity?: (recipe: string) => string | null;
  /**
   * Where an engine's unreadable page is kept, once per engine per day; see
   * src/consumers/googlong/drift.ts. Absent means none is kept: only the
   * daemon passes one, so a test that drives a broken page writes nothing to
   * the owner's disk.
   */
  driftDir?: string;
}

/** Card WL1: how long after its start a node waits for the hold document of a walled identity before telling the owner of the wall (as GR1's `HOLD_UNKNOWN_MS`). */
const NOTICE_HOLD_READ_MS = 15_000;

export class Registry {
  readonly store: Store;
  /** Granted CDP sessions. In memory: a session cannot outlive its proxy. */
  readonly sessions = new SessionRegistry();

  #config: ResolvedConfig;
  #version: string;
  readonly #build: string;
  #startedAt: Date;
  #bindAddress: string;
  #port: number;

  readonly #ownedTargets = new Map<string, Set<string>>();
  /**
   * Overridable so a test cannot put the owner's machine into quiet mode —
   * which one did, on 6 September 2026, and the test suite then refused to run
   * because the guard was working.
   */
  readonly #quietFile: string;
  readonly #signInWriteWaitMs: number;
  /** See RegistryOptions.driftDir; null when no page is kept. */
  readonly driftDir: string | null;
  #supervisors = new Map<string, ChromeSupervisor>();
  #watchers = new Map<string, NavigationWatch>();
  #pacers = new Map<string, Pacer>();
  #breakers = new Map<string, Breaker>();
  /**
   * Crash-loop rows the owner has acknowledged, keyed by profile and by when
   * the loop started, so a fresh crash loop reappears rather than staying
   * silently dismissed.
   */
  #acknowledgedCrashLoops = new Map<string, string>();
  /** When a live view was last connected to a profile, for auto-resolution. */
  #liveViewSeen = new Map<string, number>();
  /** When each profile's live view last had input; see `noteLiveInput`. */
  #liveInputAt = new Map<string, number>();
  /** Live views open right now, per profile. Someone is looking at this. */
  #liveViewsOpen = new Map<string, number>();
  /** How many times one open challenge has been re-detected. */
  #wallRepeats = new Map<string, number>();
  /** A browser handed to the owner, per profile. Outlives one request. */
  #handoffs = new Map<string, RunningHandoff>();
  /** Challenges already parked, so one wall parks once. */
  #parked = new Set<string>();
  #notifier: Notifier = new DisabledNotifier();
  #logger: Logger;
  #envMtime: () => number | null;
  #signInValues: Pick<SecretResolver, "resolve">;
  #recipeIdentity: (recipe: string) => string | null;
  /**
   * Has the boot-time launch loop finished, M21?
   *
   * Until it has, a profile with no supervisor is one the daemon has not
   * reached. After it has, a profile with no supervisor is one that is not
   * running — the same absence, two meanings, and the status document has to
   * tell them apart because it is now answering during the gap.
   */
  #booted = false;

  /** When each profile's browser last loaded a page; see `navigatedSinceStart`. */
  readonly #lastNavigationAt = new Map<string, number>();
  /** When a live view last woke a profile purely to look at it, M25. */
  readonly #lookedAtSince = new Map<string, number>();

  /** Use that was not a navigation — a session letting go. See `lastActiveAt`. */
  readonly #lastActivityAt = new Map<string, number>();

  /** When each profile's last keep-alive ran; see `firstKeepaliveOfThisChrome`. */
  readonly #lastKeepaliveAt = new Map<string, number>();

  /** The `broken_since` each engine row was acknowledged against, M21. */
  readonly #acknowledgedEngines = new Map<string, string>();

  /** Card L1: each engine pacer's own limits before its profile's override, by pacer key, for a reload. */
  readonly #engineBase = new Map<string, Limits>();

  /** Profiles the owner stopped by hand, which nothing may start behind them. */
  readonly #stoppedByOperator = new Set<string>();

  /**
   * Navigations the daemon is making **to a wall it already knows about**, so
   * the sighting does not feed the breaker. See `noteProbeNavigation`.
   */
  readonly #probeNavigations = new Map<string, { url: string; until: number }>();
  /** Reads in flight that said what they are for, by profile (`noteReadNavigation`). */
  readonly #readNavigations = new Map<string, Set<{ url: string; during: DetectedDuring }>>();

  /**
   * Why each running Chrome is up, M21's grace rule.
   *
   * Three answers and only the last one means anybody wants it: `boot` is the
   * launch loop, `keepalive` is the profile visiting its own site to hold its
   * session open, and `request` is a person or a consuming project. The first
   * two put a Chrome up for the daemon's own reasons and leave it up for the
   * whole idle window — which on a 3h window and a restart every few minutes
   * means for ever.
   *
   * It cannot be read off `lastActiveAt`, and that is the point: that includes
   * `supervisor.startedAt`, so a profile that has just been started looks
   * freshly used, and the keep-alive's own visit is a navigation like any
   * other. Both of those are the daemon talking to itself and neither is use.
   */
  readonly #wokenFor = new Map<string, WakeReason>();

  /** The browse route's pinned browser, when a call last found it missing; cleared when one finds it (30 October 2026). */
  #browseDeviceAbsent: { since: string; detail: string; acknowledged: boolean } | null = null;

  /** A browse call's word on its pinned browser: missing (a row in the box, once per absence), or there again. */
  /**
   * A seat turn that did not put the site's page back as it found it (card r1, the manager's addition 2): a row for the
   * owner, per site, with what was found and what was left, until acknowledged or a later turn on the site restores.
   */
  noteSeatRestore(site: string, left: { found: string; left: string; words?: string } | null): void {
    if (!left) {
      this.#seatRestores.delete(site);
      return;
    }
    // Card ph2: a page as found that was not read has no model to name; its own words stand.
    this.#seatRestores.set(site, { since: new Date().toISOString(), detail: left.words ?? `it found the model button reading "${left.found}" and left it reading "${left.left}"`, acknowledged: false });
    this.record({ level: "warn", type: "seat.not_restored", msg: `${site}: ${this.#seatRestores.get(site)!.detail}` });
  }

  readonly #seatRestores = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /**
   * A catalog reading not stored because it would have made the site's catalog worse (card c1): a row per site until a
   * reading agrees or the manager accepts it.
   */
  noteSeatReading(site: string, why: string | null): void {
    if (!why) {
      this.#seatReadings.delete(site);
      return;
    }
    this.#seatReadings.set(site, { since: new Date().toISOString(), detail: why, acknowledged: false });
  }

  readonly #seatReadings = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /** Card SO1: a site signed out in the owner's Chrome on this machine, confirmed (`src/seats/signed-out.ts`); null takes the row away. */
  noteSeatSignedOut(site: string, row: { since: string; detail: string } | null): void {
    if (row === null) this.#seatSignedOut.delete(site);
    else if (!this.#seatSignedOut.has(site)) this.#seatSignedOut.set(site, { ...row, acknowledged: false });
  }

  readonly #seatSignedOut = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /** Card SO2: Chrome on this machine has lost its sign-ins to several accounts at once (`src/seats/chrome-lost.ts`); null takes the row away. */
  /** A program's sign-in ending soon (src/programs/sign-in-end.ts): the row under Attention and the line under Accounts. Acknowledging hides the row, not the line. */
  noteSignInEnd(row: SignInEndRow | null): void {
    this.#signInEnd = row === null ? null : { ...row, acknowledged: this.#signInEnd?.ends_at === row.ends_at && this.#signInEnd.acknowledged };
  }
  #signInEnd: (SignInEndRow & { acknowledged: boolean }) | null = null;

  noteChromeLost(row: { since: string; detail: string } | null): void {
    if (row === null) this.#chromeLost = null;
    else if (!this.#chromeLost || this.#chromeLost.since !== row.since) this.#chromeLost = { ...row, acknowledged: false };
    else this.#chromeLost.detail = row.detail;
  }

  #chromeLost: { since: string; detail: string; acknowledged: boolean } | null = null;

  /**
   * A site's temporary chat with tools on that a seat turn cannot turn off (card x7): the labels as the menu showed them,
   * here only (a connector's name can be the owner's own), so the owner knows which to turn off; cleared when a
   * turn finds none. The same labels again keep the row's time.
   */
  noteSeatTools(site: string, labels: string[] | null, chat: "temporary" | "ordinary" = "temporary"): void {
    if (!labels || !labels.length) {
      this.#seatTools.delete(site);
      return;
    }
    // Card m1: true of what the gate does now: a turn that acts runs with it (h1a); one that does not is refused.
    // Card C5: the chat the turn used, named (an ordinary turn's row had said "a temporary chat").
    const detail = `${chat === "ordinary" ? "an ordinary" : "a temporary"} chat on ${site} has on: ${labels.join(", ")}; seat turns there that do not act are refused until it is turned off in the site's own menu`;
    if (this.#seatTools.get(site)?.detail === detail) return;
    this.#seatTools.set(site, { since: new Date().toISOString(), detail, acknowledged: false });
  }

  readonly #seatTools = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /**
   * Card a1: the owner's levels that do not hold against a site's catalog as published (a site renamed a model under
   * the owner's table): site, level and which part failed, no more; an event when it changes, the row cleared when all hold.
   */
  noteSeatRows(scope: string, detail: string | null): void {
    const before = this.#seatRows.get(scope);
    if (detail === null) {
      this.#seatRows.delete(scope);
      return;
    }
    if (before?.detail === detail) return;
    this.#seatRows.set(scope, { since: before?.since ?? new Date().toISOString(), detail, acknowledged: false });
  }

  /** Card TM1: `holds.prefer` here and on another node say different things (the words, or null when they agree or nothing can be compared). */
  notePrefer(peer: string, detail: string | null): void {
    const before = this.#preferRows.get(peer);
    if (detail === null) this.#preferRows.delete(peer);
    else if (before?.detail !== detail) this.#preferRows.set(peer, { since: before?.since ?? new Date().toISOString(), detail, acknowledged: false });
  }

  readonly #preferRows = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /** Card TM2: this config has no `node:` line and sections that are the mini's alone (the words), or null. Said once at the start; the row stands until the daemon starts with the line. */
  /** Card CS1: a refused visit to a closed site is said at most once an hour for each site and way (`policy.closed_here`), with a count. */
  readonly #closedNotes = new ClosedNotes((profile, msg) => void this.record({ level: "info", profile, type: "policy.closed_here", msg }));
  /** Card CS1: a visit that was not made because the site is closed here (the decision's domain), said at most once an hour for each site and way. */
  noteClosed(profileId: string, domain: string, way: ClosedWay): void {
    this.#closedNotes.note(profileId, domain, way);
  }
  /** Card CS1: the profile's closed site that covers `url`, or null; where it does, the way is counted for the hourly note and the caller refuses without opening anything. */
  closedHere(profileId: string, url: string, way: ClosedWay): string | null {
    const domain = closedHereDomain(this.profile(profileId)?.sites_closed_here, url);
    if (domain === null) return null;
    this.#closedNotes.note(profileId, domain, way);
    return domain;
  }
  #nodeMissing: { since: string; detail: string; acknowledged: boolean } | null = null;
  noteNodeMissing(detail: string | null): void {
    this.#nodeMissing = detail === null ? null : { since: new Date().toISOString(), detail, acknowledged: false };
  }

  noteSeatLevels(site: string, failures: readonly { level: number; part: string }[]): void {
    const before = this.#seatLevels.get(site);
    if (!failures.length) {
      if (before) {
        this.#seatLevels.delete(site);
        this.record({ level: "info", type: "seat.level_held", msg: `${site}: every configured level holds against its catalog again` });
      }
      return;
    }
    const many = failures.length > 1;
    const detail = `${site}: level${many ? "s" : ""} ${failures.map((f) => `${f.level} (${f.part})`).join(", ")} of the owner's table ${many ? "do" : "does"} not hold against its catalog; a request naming ${many ? "them" : "it"} is refused`;
    if (before?.detail === detail) return;
    this.#seatLevels.set(site, { since: new Date().toISOString(), detail, acknowledged: false, levels: failures.map((f) => f.level) });
    this.record({ level: "warn", type: "seat.level_unheld", msg: detail });
  }

  /** Card HB4: a page whose other half never came from the other machine, while this one makes it; null once it is made. */
  notePageLate(page: string, detail: string | null): void {
    const before = this.#pagesLate.get(page);
    if (detail === null) this.#pagesLate.delete(page);
    // Its words follow what is still missing; it is the same row, with its time and the owner's acknowledgement, until it goes.
    else this.#pagesLate.set(page, { since: before?.since ?? new Date().toISOString(), detail, acknowledged: before?.acknowledged ?? false });
  }

  readonly #pagesLate = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  readonly #seatLevels = new Map<string, { since: string; detail: string; acknowledged: boolean; levels: number[] }>();
  /** Card QT1: rows a site's reading names (gone, or model-like and not read), standing until they are back or 14 days have passed. */
  readonly #seatRows = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /** Card c1: a site's daily test that failed, its reasons (counts and kinds only); cleared by the next pass. */
  noteDailyTest(site: string, failure: string | null): void {
    if (!failure) {
      this.#seatDaily.delete(site);
      return;
    }
    const detail = `${site}'s daily test turn failed: ${failure}`;
    if (this.#seatDaily.get(site)?.detail === detail) return;
    this.#seatDaily.set(site, { since: new Date().toISOString(), detail, acknowledged: false });
  }

  readonly #seatDaily = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /**
   * Tabs of ours left open in the owner's Chrome after a call's or a turn's closing message (card F2), by the sites
   * they were on: counted until the owner acknowledges the row, having closed them.
   */
  noteTabsLeft(where: string, count: number, why?: string): void {
    if (count <= 0) return;
    const row = this.#tabsLeft.get(where);
    const total = (row && !row.acknowledged ? row.count : 0) + count;
    this.#tabsLeft.set(where, { since: row && !row.acknowledged ? row.since : new Date().toISOString(), count: total, acknowledged: false });
    // Card tb1: why, where the turn could tell (not called, refused with the group lost, out of time).
    this.record({ level: "warn", type: "browse.tabs_left", msg: `${count} tab(s) of ours left open in the owner's Chrome on ${where}${why ? `: ${why}` : ""}` });
  }

  readonly #tabsLeft = new Map<string, { since: string; count: number; acknowledged: boolean }>();

  /**
   * A folder a seat's image needs that the daemon may not use (card a1, plan a330465): "read" the download folder,
   * "trash" the Trash. Raised with the words for the owner, cleared with null.
   */
  noteSeatFolder(what: "read" | "trash", detail: string | null): void {
    if (!detail) {
      this.#seatFolders.delete(what);
      return;
    }
    if (this.#seatFolders.get(what)?.detail === detail) return;
    this.#seatFolders.set(what, { since: new Date().toISOString(), detail, acknowledged: false });
    this.record({ level: "warn", type: "seat.folder_refused", msg: detail });
  }

  readonly #seatFolders = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /**
   * Card v2: a queue's key that read its project's `(default)` database, where it is meant to reach only its own named
   * one: a row until a later scope check is refused, or the owner acknowledges it. Null clears it.
   */
  noteConsumerScope(name: string, detail: string | null): void {
    if (detail === null) {
      this.#consumerScopes.delete(name);
      return;
    }
    this.#consumerScopes.set(name, { since: new Date().toISOString(), detail, acknowledged: false });
  }

  readonly #consumerScopes = new Map<string, { since: string; detail: string; acknowledged: boolean }>();

  /** The bloomwinnow bridge's identity refused: "uid lost, pair again" (card t1), until a pairing or acknowledged. */
  noteBridgeLost(detail: string | null): void {
    if (!detail) {
      this.#bridgeLost = null;
      return;
    }
    this.#bridgeLost = { since: new Date().toISOString(), detail, acknowledged: false };
  }

  #bridgeLost: { since: string; detail: string; acknowledged: boolean } | null = null;

  noteBrowseDevice(absent: { detail: string } | null): void {
    // Card TH1: the last time a call did or did not reach the extension, for the list of what this machine lacks (a time, never a reason).
    const at = new Date().toISOString();
    if (!absent) {
      this.#browseDeviceAbsent = null;
      this.#extensionLook.reachedAt = at;
      return;
    }
    this.#extensionLook.lostAt = at;
    this.#browseDeviceAbsent ??= { since: at, detail: absent.detail, acknowledged: false };
  }

  #extensionLook: { reachedAt: string | null; lostAt: string | null } = { reachedAt: null, lostAt: null };

  /** Card TH1: when a browse call last found the extension's browser, and when one last did not; null where none has since this daemon started. */
  extensionLook(): { reachedAt: string | null; lostAt: string | null; lostSince: string | null } {
    return { ...this.#extensionLook, lostSince: this.#browseDeviceAbsent?.since ?? null };
  }

  /** The last focus return each profile's row was acknowledged against, M21. */
  readonly #acknowledgedFocusFights = new Map<string, string>();

  /** When a profile started crash looping, so the attention row has a `since`. */
  #crashLoopingSince = new Map<string, string>();
  #homeIp: string | null = null;
  /** The hour window a pace_exceeded was last logged in, per profile. */
  #paceExceededWindow = new Map<string, number>();

  constructor(options: RegistryOptions) {
    this.#config = options.config;
    this.store = options.store;
    this.#version = options.version;
    this.#build = options.build ?? "dev";
    this.#startedAt = options.startedAt;
    this.#bindAddress = options.bindAddress;
    this.#port = options.port;
    this.#quietFile = options.quietFile ?? QUIET_FILE;
    this.#signInWriteWaitMs = options.signInWriteWaitMs ?? 10_000;
    this.driftDir = options.driftDir ?? null;
    // Silent unless the daemon supplies its own; see RegistryOptions.logger.
    this.#logger = options.logger ?? createLogger({ level: "silent" });
    this.#envMtime = options.envMtime ?? envFileMtimeMs;
    this.#signInValues = options.signInValues ?? new SecretResolver();
    this.#recipeIdentity = options.recipeIdentity ?? recipeIdentity;
    for (const profile of options.config.profiles) this.pacer(profile.id);
    /**
     * The owner's Stops, from the store, before anything can wake a
     * profile (migration 029). A row for a profile no longer in the config is
     * dropped; a disabled one keeps its Stop, which is still an instruction.
     */
    for (const row of options.store.operatorStops()) {
      if (options.config.profiles.some((profile) => profile.id === row.profile)) this.#stoppedByOperator.add(row.profile);
      else options.store.clearOperatorStop(row.profile);
    }
  }

  get config(): ResolvedConfig {
    return this.#config;
  }

  /**
   * Adopt a reloaded config. The store has already validated it completely, so
   * this only has to move the runtime across: limits are updated in place so a
   * pacer keeps its history, and state for a profile that no longer exists is
   * dropped.
   */
  updateConfig(config: ResolvedConfig): void {
    this.#config = config;
    const ids = new Set(config.profiles.map((p) => p.id));

    /**
     * Pacer keys are not all profile ids: an engine's is `profile:engine` and a
     * domain's is `profile@site`.
     *
     * Pruning on the whole key deleted both on every config reload, so each
     * engine lost its hour of history and its cadence could be re-spent from
     * zero as often as the file was touched. True for as long as this code has
     * existed, and invisible: nothing errored, the daemon just kept working at
     * whatever rate the reloads allowed. Prune on the profile part.
     *
     * The general shape is at the top of policy/pacing.ts — a limiter that
     * stops limiting looks exactly like a limiter with nothing to do.
     */
    for (const key of [...this.#pacers.keys()]) {
      // Card H1: `home-archive` is an identity with no profile; its pacers are not pruned with a profile that is not in the config.
      if (identityOfPacerKey(key) === HOME_ARCHIVE) continue;
      if (!ids.has(profileOfPacerKey(key))) {
        this.#pacers.delete(key);
        this.#engineBase.delete(key);
      }
    }
    for (const id of [...this.#breakers.keys()]) {
      if (!ids.has(id)) this.#breakers.delete(id);
    }
    for (const profile of config.profiles) {
      const pacer = this.#pacers.get(profile.id);
      if (pacer) pacer.update(profile.pacing);
      else this.pacer(profile.id);

      // The domain limiters' numbers come from the config too, and they keep
      // their history the same way the profile's does.
      const prefix = `${profile.id}@`;
      for (const [key, existing] of this.#pacers) {
        if (key.startsWith(prefix)) existing.update(domainLimits(profile.pacing.per_domain));
      }
      // Card L1: an engine's pacer on this profile takes a changed override at once, its history kept.
      const enginePrefix = `${profile.id}:`;
      for (const [key, base] of this.#engineBase) {
        if (!key.startsWith(enginePrefix)) continue;
        this.#pacers.get(key)?.update(withEngineOverride(base, profile.pacing.engines?.[key.slice(enginePrefix.length)]));
      }

      const breaker = this.#breakers.get(profile.id);
      if (breaker) breaker.update(profile.breaker);
      else this.breaker(profile.id);
    }
  }

  profile(id: string): ResolvedProfile | undefined {
    return this.#config.profiles.find((p) => p.id === id);
  }

  /** The single anon profile, which the loader guarantees exists. */
  get anon(): ResolvedProfile {
    return this.#config.profiles.find((p) => p.class === "anon")!;
  }

  /** Every configured profile, for the rules that need to see all of them. */
  allProfiles(): ResolvedProfile[] {
    return [...this.#config.profiles];
  }

  get subsProfiles(): ResolvedProfile[] {
    return this.#config.profiles.filter((p) => p.class === "subs");
  }

  supervisor(id: string): ChromeSupervisor | undefined {
    return this.#supervisors.get(id);
  }

  /**
   * The pids of every Chrome the daemon runs, M13.
   *
   * The focus guard needs to know whether the application that just became
   * frontmost is one of ours or the owner's own Chrome — same bundle id,
   * completely different meaning — and a pid is the only thing that tells them
   * apart.
   */
  daemonPids(): number[] {
    const pids: number[] = [];
    for (const supervisor of this.#supervisors.values()) {
      if (supervisor.pid !== null) pids.push(supervisor.pid);
    }
    return pids;
  }

  /**
   * Card PU7: the version of the Chrome a profile of the daemon is running, as that browser says itself over the daemon's own connection (a protocol property: no page is opened or read,
   * and the search profile is never asked). Anonymous profiles first; null where no profile runs.
   */
  async runningChromeVersion(): Promise<string | null> {
    const ids = [...this.#config.profiles.filter((p) => p.class === "anon"), ...this.#config.profiles.filter((p) => p.class !== "anon" && !p.id.startsWith("gsearch"))].map((p) => p.id);
    for (const id of ids) {
      const supervisor = this.#supervisors.get(id);
      if (supervisor?.state !== "running" || !supervisor.browser) continue;
      try {
        const version = supervisor.browser.version();
        if (/^[0-9][0-9.]{0,30}$/.test(version)) return version;
      } catch {
        // the next one
      }
    }
    return null;
  }

  /** Which profile's Chrome this pid is, or null if it is not one of ours. */
  profileOfPid(pid: number): string | null {
    for (const [id, supervisor] of this.#supervisors) {
      if (supervisor.pid === pid) return id;
    }
    return null;
  }

  /**
   * Is the owner deliberately working in this window, M21?
   *
   * A live view **open** on the profile whose Chrome is frontmost. Open, not
   * "seen recently": the question is whether they are in it now, and a closed
   * live view from twenty minutes ago is not an answer to that.
   *
   * This exists because the focus monitor's only exemption was the hand-off
   * button, and the owner signed in through the live view instead — so for
   * three minutes the daemon took the keyboard off somebody typing a password.
   */
  operatorDriving(pid: number): boolean {
    const profile = this.profileOfPid(pid);
    return profile !== null && this.hasLiveView(profile);
  }

  /**
   * The tab each profile shows when it is doing nothing, M13.
   *
   * Recorded here rather than in the supervisor because the navigation watcher
   * is the thing that has to know, and it is built separately. Enforcement
   * refuses the daemon's own origin everywhere except this one tab.
   */
  #idleTargets = new Map<string, string>();

  /**
   * M32: the tabs that may open a Google consumer surface, by target id — only
   * ever the one a front-page read of the owner's YouTube home page opened,
   * granted before it navigates and revoked when it closes.
   */
  #surfaceGrants = new Map<string, { profileId: string; surface: GoogleSurface }>();

  grantGoogleSurface(profileId: string, targetId: string, surface: GoogleSurface): void {
    this.#surfaceGrants.set(targetId, { profileId, surface });
    // Both ends in the store, so a grant that outlived its read would show as one without a revocation.
    this.record({ level: "info", type: "front_page.surface_grant", profile: profileId, msg: `granted: one tab (${targetId}) may open ${surface} for a front-page read` });
  }

  revokeGoogleSurface(targetId: string): void {
    const grant = this.#surfaceGrants.get(targetId);
    if (!grant) return;
    this.#surfaceGrants.delete(targetId);
    this.record({ level: "info", type: "front_page.surface_grant", profile: grant.profileId, msg: `revoked: tab ${targetId} may no longer open ${grant.surface}` });
  }

  /** The grant this profile's tab holds, as `decideNavigation` takes it, or null. */
  googleSurfaceGrant(profileId: string, targetId: string | null | undefined): SurfaceGrant | null {
    const grant = targetId ? this.#surfaceGrants.get(targetId) : undefined;
    return grant && grant.profileId === profileId ? { hosts: GOOGLE_SURFACE_HOSTS[grant.surface] } : null;
  }

  /**
   * The continuous frontmost-application record, M13. Started by the daemon and
   * absent in tests, which have no windows; the guard degrades to before/after.
   */
  #focusMonitor: FocusMonitor | null = null;

  startFocusMonitor(monitor: FocusMonitor): void {
    this.#focusMonitor = monitor;
    monitor.attend({
      daemonPids: () => this.daemonPids(),
      handoffInProgress: () => this.handoffInProgress(),
      operatorDriving: (pid) => this.operatorDriving(pid),
      // The per-operation guard owns a window the daemon is using; this
      // monitor owns one that is frontmost for no reason. See `operationRunning`.
      operationRunning: (pid) => {
        const profile = this.profileOfPid(pid);
        return profile !== null && this.activity.lines(profile).length > 0;
      },
      activate: (pid) => activatePid(pid),
      emit: (event) => {
        /**
         * Named with the profile whose window it was, so the attention row
         * below can count them per profile. The monitor sees pids; only the
         * registry can say which Chrome that is.
         */
        const profile = event.pid === undefined ? null : this.profileOfPid(event.pid);
        /**
         * A different word from the per-operation guard's, M21, and the live
         * table is why.
         *
         * `guardFocus` records `focus.guard_returned` every time a page drive
         * takes focus for half a second and gives it straight back — routine,
         * unavoidable with headed Chrome, and it carries a profile. The
         * monitor's return is the other thing entirely: the daemon's Chrome
         * holding the keyboard for seconds while nothing was running, which is
         * what happened ten times while the owner typed a password.
         *
         * They shared a type until the attention row went looking for the
         * second kind and counted five of the first. Two rules, two facts, two
         * words.
         */
        this.record({
          level: event.level,
          type: "focus.taken_back",
          ...(profile ? { profile } : {}),
          msg: event.msg,
        });
      },
    });
    monitor.start();
  }

  stopFocusMonitor(): void {
    this.#focusMonitor?.stop();
    this.#focusMonitor = null;
  }

  setIdleTarget(profileId: string, targetId: string | null): void {
    if (targetId === null) this.#idleTargets.delete(profileId);
    else this.#idleTargets.set(profileId, targetId);
  }

  /**
   * **Never undefined, and the signature said otherwise for no reason.**
   *
   * It always returns an object. The `| undefined` cost nothing until
   * `decideNavigation`'s daemon argument became required, at which point two
   * call sites could not satisfy it — *a type that admits a value the function
   * cannot produce is a type that makes callers handle a case that does not
   * exist.*
   */
  daemonOriginFor(profileId: string): DaemonOrigin {
    return {
      host: "127.0.0.1",
      port: this.#config.daemon.port,
      idleTargetId: this.#idleTargets.get(profileId) ?? null,
    };
  }

  /** Card lw-restart-turns: work a restart would cut (a program's or a seat's turn, a request taken and not answered), named by its kind; returns what ends it. */
  underWay(label: string): () => void {
    const id = this.activity.begin(label, "work", "work");
    return () => this.activity.end(id);
  }

  #restartAskedAt = -Infinity;

  /** Card lw-restart-turns: a restart waits for the daemon to be quiet; said again at each of its asks. */
  noteRestartWaits(now = Date.now()): void {
    this.#restartAskedAt = now;
  }

  /** Whether a restart waits now: nothing is begun meanwhile that another machine can do as well. */
  restartWaits(now = Date.now()): boolean {
    return now - this.#restartAskedAt < RESTART_WAITS_MS;
  }

  /**
   * Whether it is safe to stop the daemon, and if not, what is going on.
   *
   * The rule, after a restart landed on the owner mid-article: never while a
   * via read, a granted session, a refresh or a consumer request is running or
   * has run in the last minute, nor while a live view is in use (below). Everything that drives a page
   * already passes through guardFocus, so the activity log knows; sessions and
   * hand-offs are asked for separately because they are somebody waiting rather
   * than something running.
   *
   * `turns: false` leaves the lines of kind `work` out, for a program's update round, which stops nothing and counts its own program's turns itself.
   */
  restartSafety(
    quietMs = RESTART_QUIET_MS,
    now = Date.now(),
    { turns = true }: { turns?: boolean } = {},
  ): { safe: boolean; busy: string[]; idle: string[]; restart_waits: boolean } {
    const lines = this.activity.lines();
    const busy = lines.filter((line) => line.kind !== "live" && (turns || line.kind !== "work")).map((line) => `${line.label} (${line.seconds}s)`);

    /**
     * A live view is busy while somebody is using it, 3 October 2026, not
     * while its socket is open. A phone tab the owner had forgotten held the
     * restart for twenty minutes with nobody at it. Input or a navigation the
     * viewer asked for in the last two minutes is somebody using it, whether
     * the view is still open or closed a moment ago; an open view without that
     * is named under `idle`, so whoever restarts knows a screen will drop, and
     * does not block.
     */
    const touched = new Set<string>();
    for (const [profile, at] of this.#liveInputAt) {
      if (now - at < LIVE_VIEW_BUSY_MS) {
        touched.add(profile);
        busy.push(`live view on ${profile}: input ${Math.round((now - at) / 1000)}s ago`);
      }
    }
    const idle = lines
      .filter((line) => line.kind === "live" && !touched.has(line.profile))
      .map((line) => {
        const at = this.#liveInputAt.get(line.profile);
        const last = at === undefined ? "no input since it opened" : `last input ${Math.round((now - at) / 1000)}s ago`;
        return `${line.label} (open ${Math.round(line.seconds)}s, ${last})`;
      });

    /**
     * A daemon that has just started cannot see what it interrupted.
     *
     * The activity log lives in memory, so a restart wipes it and the next
     * question gets "nothing is happening" — which is true of this process and
     * says nothing about the reader whose page went 503 a moment ago. Running
     * this check straight after a restart is exactly how a thrash begins, and
     * it did: the first time I asked, it said safe and I restarted again.
     */
    const upFor = Date.now() - this.#startedAt.getTime();
    if (upFor < quietMs) {
      busy.push(
        `the daemon started ${Math.round(upFor / 1000)}s ago and cannot see what was happening before`,
      );
    }
    if (!this.activity.drivesQuietFor(quietMs)) {
      const since = this.activity.lastDriveEndedAt;
      if (busy.length === 0 && since !== null) {
        busy.push(`something finished ${Math.round((Date.now() - since) / 1000)}s ago`);
      }
    }
    for (const profile of this.#config.profiles) {
      const open = this.activeSessions(profile.id);
      if (open > 0) busy.push(`${open} granted session(s) on ${profile.id}`);
    }
    if (this.#handoffs.size > 0) busy.push(`${this.#handoffs.size} hand-off(s) in progress`);
    // Card AB1d: a loan the \`ia_borrow\` route may have taken (a ledger row open, held or unconfirmed) is returned before a restart, or ends by itself at its
    // expiry, which is the latest this waits. Counts and a time only: no item, no text.
    const loans = this.store.iaLoansOpen(now);
    if (loans.length > 0) busy.push(`${loans.length} lent loan(s) may be open, the latest until ${new Date(Math.max(...loans.map((row) => row.expiresAt))).toISOString()}`);
    return { safe: busy.length === 0, busy, idle, restart_waits: this.restartWaits(now) };
  }

  /** True while any profile is in a hand-off; the focus guard stands down. */
  handoffInProgress(): boolean {
    return this.#handoffs.size > 0;
  }

  /**
   * Run something that drives a profile, and make sure it did not leave the
   * daemon's Chrome frontmost, M13.
   *
   * Every path that navigates goes through here — keepalive, refresh, search,
   * the googlong engine and episode fetches, and `/via/`. That is deliberately
   * broader than the paths known to activate: the acceptance run on
   * 7 September 2026 found the live anon profile frontmost for thirty-five
   * seconds around an engine request, and none of the individual operations
   * (newPage, goto, fill, click, press, screenshot) reproduced it in isolation.
   * Until that is understood, the guard covers everything that touches a page,
   * and `focus.guard_returned` names whichever one it catches.
   */
  /**
   * What the daemon is doing, for the idle pages and the awareness panel.
   *
   * Recorded in guardFocus because that is already the one place every page
   * drive passes through; six call sites recording it separately would drift.
   */
  readonly activity = new ActivityLog();

  /**
   * Start a profile's Chrome without leaving it holding the keyboard, M21.
   *
   * `guardFocus` wraps every operation that drives a page, and starting a
   * browser was not on that list — the one thing that launches a whole
   * application was the one thing unguarded. `open -g` stops the *application*
   * being activated at launch, and a window that comes forward a moment later,
   * when the first page finishes loading, is past that moment.
   *
   * What made it worth fixing rather than tolerating: the focus monitor was
   * already catching it and handing the keyboard back after its 1.5-second
   * grace, so the cost was a second and a half per start. That was fine when a
   * start meant a daemon restart. Profiles now sleep and wake many times a day,
   * and a wake that steals the keyboard for 1.5 seconds each time is the 6
   * September fault on a timer.
   *
   * `createsChrome` because the guard's own short-circuit — no daemon Chrome
   * running, so nothing of ours can be frontmost — is exactly wrong here.
   */
  startProfileChrome(profileId: string): Promise<void> {
    const supervisor = this.#supervisors.get(profileId);
    if (!supervisor) return Promise.resolve();
    return withFocusGuard(`starting ${profileId}`, () => supervisor.start(), {
      daemonPids: () => this.daemonPids(),
      handoffInProgress: () => this.handoffInProgress(),
      monitor: this.#focusMonitor ?? undefined,
      createsChrome: true,
      emit: ({ frontPid, ...event }) =>
        this.record({
          ...event,
          profile: profileId,
          /**
           * Whose window was actually forward, M21.
           *
           * The guard's check is "any daemon Chrome", so with five profiles
           * running "starting wired took focus" may mean a sibling's window was
           * on screen when wired's start finished. A headed harness with one
           * Chrome and no siblings raised zero times in 85 samples, twice, with
           * and without a window to restore — which makes misattribution the
           * likeliest reading and is worth being able to check rather than
           * argue about.
           */
          msg: this.#whoseWindow(event.msg, frontPid, profileId),
        }),
    });
  }

  /**
   * Append which profile's Chrome was frontmost, when it was not the obvious
   * one. See `FocusEvent.frontPid`.
   */
  #whoseWindow(msg: string, frontPid: number | undefined, profileId: string): string {
    if (frontPid === undefined) return msg;
    const whose = this.profileOfPid(frontPid);
    if (whose === null || whose === profileId) return msg;
    return `${msg} (the window forward was ${whose}'s, not ${profileId}'s)`;
  }

  guardFocus<T>(label: string, profileId: string, operation: () => Promise<T>): Promise<T> {
    const work = this.activity.begin(label, profileId);
    const done = () => this.activity.end(work);
    return withFocusGuard(label, () => operation().finally(done), {
      daemonPids: () => this.daemonPids(),
      handoffInProgress: () => this.handoffInProgress(),
      monitor: this.#focusMonitor ?? undefined,
      emit: ({ frontPid, ...event }) =>
        this.record({
          ...event,
          profile: profileId,
          msg: this.#whoseWindow(event.msg, frontPid, profileId),
        }),
    });
  }

  /**
   * The enforcement watch for a profile. The live view asks it which tab was
   * navigated most recently, since the watch is the only thing that knows.
   */
  attachWatcher(id: string, watcher: NavigationWatch): void {
    this.#watchers.set(id, watcher);
  }

  watcher(id: string): NavigationWatch | undefined {
    return this.#watchers.get(id);
  }


  /**
   * Attach a supervisor and follow it. State changes and lifecycle events reach
   * the dashboard through the same event tail as everything else.
   */
  attach(supervisor: ChromeSupervisor): void {
    const id = supervisor.profile.id;
    this.#supervisors.set(id, supervisor);
    supervisor.on("event", (event) => this.record({ ...event, profile: id }));
    supervisor.on("state", (state) => {
      if (supervisor.crashLooped && !this.#crashLoopingSince.has(id)) {
        this.#crashLoopingSince.set(id, new Date().toISOString());
      }
      if (!supervisor.crashLooped) this.#crashLoopingSince.delete(id);
      if (state === "running" || state === "stopped") return; // already evented
      this.record({
        level: state === "crashed" ? "warn" : "info",
        type: "profile.state",
        msg: `state is now ${state}`,
        profile: id,
      });
    });
  }

  /**
   * Build a pacer with its history reloaded, and persisting as it counts.
   *
   * Every pacer in the daemon comes from here, so "a rolling window survives a
   * restart" is one fact about one function rather than three call sites that
   * have to agree.
   */
  #makePacer(key: string, limits: Limits): Pacer {
    const pacer = new Pacer(limits, {
      history: this.store.pacerHistory(key, Date.now() - 24 * 3_600_000),
      onRecord: (at) => this.store.appendPacerHistory(key, at),
    });
    this.#pacers.set(key, pacer);
    this.#gate(key, pacer);
    return pacer;
  }

  /**
   * Card R1 (contract multi-node §11): the hold on the identity a pacer counts, which is the profile its key starts with (`gsearch`,
   * `gsearch:google`, `gsearch@nytimes.com`). Only while `holds.enabled` (a `Holds` was given); with none, no pacer has a gate and nothing changes.
   */
  #gate(key: string, pacer: Pacer): void {
    const holds = this.holds;
    if (!holds) return pacer.setGate(null);
    const identity = identityOfPacerKey(key);
    // Asked at each use, not once: a reloaded `holds.identities` takes effect on pacers that already exist.
    pacer.setGate((now) => (holds.governs(identity) ? holds.blockedUntil(identity, now) : null));
  }

  /** Card R1: the hold manager, given once at start when `holds.enabled`; every pacer made so far and after takes its gate from it. */
  holds: Holds | null = null;

  /** Card KB1: the sign-ins this node has not checked since it came back from a long absence; null with no holds. */
  unchecked: Unchecked | null = null;

  #working: ((profile: string) => boolean) | null = null;

  /** Card AR1: whether a page run (the front page, Local news, the pages beside them) is going on `profile`, between two of its reads too; given by `main.ts`. */
  setWorking(working: ((profile: string) => boolean) | null): void {
    this.#working = working;
  }

  /**
   * Card AR1: why a reset of `profileId` (it stops Chrome and removes the profile's folder) is not asked now, or null. This machine does not hold the identity (a standby: its due date stays, and
   * a take-over runs it at the next quiet moment), or a page run is going on it, which is busy for its whole length: `busyForSleep` sees each drive of a page, not the gaps between two sources.
   */
  resetHeldOff(profileId: string, now = Date.now()): string | null {
    if (this.holds?.useBlocked(profileId, now)) return `this machine does not hold ${profileId} now`;
    if (this.#working?.(profileId)) return `a page run is going on ${profileId}`;
    return null;
  }

  setHolds(holds: Holds | null): void {
    this.holds = holds;
    for (const [key, pacer] of this.#pacers) this.#gate(key, pacer);
  }

  /** Card R1: every pacer of one identity (profile) with its key, for the hold document. */
  pacersOf(profileId: string): Array<{ key: string; pacer: Pacer }> {
    const out: Array<{ key: string; pacer: Pacer }> = [];
    for (const [key, pacer] of this.#pacers) if (identityOfPacerKey(key) === profileId) out.push({ key, pacer });
    return out;
  }

  /** Card H1: a pacer of the `home-archive` identity (no profile behind it), with its history reloaded and persisting like every other. */
  identityPacer(key: string, limits: Limits): Pacer {
    return this.#pacers.get(key) ?? this.#makePacer(key, limits);
  }

  #homeArchive: HomeArchive | null = null;

  /** Card LC6: when this machine's own line certainly failed, as the bridge's calls told it. */
  readonly ownLine = new OwnLine();

  /** Card H1: the home address's one budget for archive.org (`src/home-archive`). */
  get homeArchive(): HomeArchive {
    this.#homeArchive ??= new HomeArchive({
      pacer: (key, limits) => this.identityPacer(key, limits),
      readPause: () => {
        const row = this.store.homeArchivePause();
        return row ? { until: row.until, reason: row.reason } : null;
      },
      writePause: (until, reason, at) => this.store.setHomeArchivePause(until, reason, at),
      readHandStop: () => this.store.homeArchiveHandStop(),
      writeHandStop: (until, reason, at) => this.store.setHomeArchiveHandStop(until, reason, at),
      notBefore: () => {
        const text = this.config.home_archive?.archive_not_before;
        const at = text ? Date.parse(text) : Number.NaN;
        return Number.isFinite(at) ? at : 0;
      },
      lineDown: (from, to) => this.ownLine.downBetween(from, to),
      readPauses: () => this.store.homePrimaryPauses().map((row) => ({ host: row.host, until: row.until, reason: row.reason })),
      writeHostPause: (host, until, reason, at) => this.store.setHomePrimaryPause(host, until, reason, at),
      readRobots: () => this.store.homePrimaryRobots(),
      writeRobots: (host, at, status) => this.store.setHomePrimaryRobots(host, at, status),
      record: (event) => this.record({ ...event, profile: HOME_ARCHIVE }),
      urgent: () => this.holds?.urgent(HOME_ARCHIVE),
    });
    return this.#homeArchive;
  }

  /**
   * Card R1: counted navigations another node made, added to this node's history for `key`: the store (so a pacer made later reads them) and the
   * live pacer if there is one. Deduplicated by time against what is already counted. Returns how many were new.
   */
  mergeHistory(key: string, times: readonly number[]): number {
    const since = Date.now() - 24 * 3_600_000;
    const wanted = times.filter((at) => Number.isFinite(at) && at >= since);
    // Card HC2: by how many of each time, not by the time alone: two navigations in one millisecond are two (the document lists both), and what is already
    // here is not added again.
    const known = new Map<number, number>();
    for (const at of this.store.pacerHistory(key, since)) known.set(at, (known.get(at) ?? 0) + 1);
    const fresh: number[] = [];
    for (const at of wanted) {
      const have = known.get(at) ?? 0;
      if (have > 0) known.set(at, have - 1);
      else fresh.push(at);
    }
    for (const at of fresh) this.store.appendPacerHistory(key, at);
    this.#pacers.get(key)?.merge(wanted);
    return fresh.length;
  }

  pacer(id: string): Pacer {
    const held = this.#pacers.get(id);
    if (held) return held;
    const profile = this.profile(id);
    if (!profile) throw new Error(`no such profile: ${id}`);
    return this.#makePacer(id, profile.pacing);
  }

  /**
   * A pacer for one engine on one profile, contract section 4.7.
   *
   * Engines differ in what they will tolerate, and the profile's caps are the
   * outer bound rather than the whole story: scholar.archive.org wants one
   * query every twelve seconds where Google is content with four, and both run
   * on the anonymous profile. So a request waits for BOTH — the engine's own
   * cadence and the profile's — and the slower one decides.
   *
   * Keyed by the pair, so two engines on one profile do not share a queue and
   * a slow engine cannot starve a fast one.
   */
  enginePacer(profileId: string, engineId: string, pacing: Limits): Pacer {
    const key = `${profileId}:${engineId}`;
    // Card L1: the profile's own cadence for this recipe, where its config names one, over the recipe's constant;
    // kept so a reload can apply a changed override to the pacer this made.
    this.#engineBase.set(key, pacing);
    return this.#pacers.get(key) ?? this.#makePacer(key, withEngineOverride(pacing, this.profile(profileId)?.pacing.engines?.[engineId]));
  }

  /**
   * A pacer for one site on one profile, M16. The lever that protects a site.
   *
   * "Site" is the registrable domain, the same thing it means to the resolver,
   * so `www.nytimes.com` and `cooking.nytimes.com` share one limiter — which is
   * right, because they share one operator of one site.
   *
   * Null when the URL has no site to speak of: `about:blank`, a data URL, a
   * bare address. Nothing to be polite to.
   */
  domainPacer(profileId: string, url: string): Pacer | null {
    /**
     * A bare address is not a site. `registrableOf` falls back to the host when
     * there is no registrable domain, which for the daemon's own idle page
     * would mean a limiter called `127.0.0.1`.
     *
     * The watch already exempts that page before it gets here — but the last
     * time loopback was treated as a site it took seven minutes to burn every
     * profile's day, so the rule is stated twice, in two places, on purpose.
     */
    const domain = siteOf(url);
    if (!domain) return null;
    const profile = this.profile(profileId);
    if (!profile) return null;

    const key = `${profileId}@${domain}`;
    return this.#pacers.get(key) ?? this.#makePacer(key, domainLimits(profile.pacing.per_domain));
  }

  /**
   * The levers a top-level navigation to `url` has to clear, slowest first in
   * the message and the profile's own pacer last.
   *
   * Last because `acquireAll` orders the whole decision through the final
   * lever's queue, and the profile's pacer is the one every call on that
   * profile shares.
   */
  leversFor(profileId: string, url: string, engine?: { id: string; pacing: Limits }): Lever[] {
    const levers: Lever[] = [];
    if (engine) levers.push({ pacer: this.enginePacer(profileId, engine.id, engine.pacing), label: engine.id });
    const domain = this.domainPacer(profileId, url);
    if (domain) levers.push({ pacer: domain, label: siteOf(url) ?? "that site" });
    // Card H1: a request to archive.org, from whatever route, also clears the one budget the home address has there.
    if (isArchiveUrl(url)) levers.push({ pacer: this.homeArchive.base(), label: HOME_ARCHIVE });
    levers.push({ pacer: this.pacer(profileId), label: profileId });
    return levers;
  }

  /**
   * Card VL1: why a request to `url` through this profile would be refused for the hold alone, asked before anything is woken or opened: when
   * to ask again, and the other machine that holds the identity now (null where none is known to: this node has not taken it over yet). Null
   * where no hold stands in the way. Reserves nothing.
   */
  heldElsewhere(profileId: string, url: string, now = Date.now()): { holder: string | null; until: number } | null {
    for (const lever of this.leversFor(profileId, url)) {
      const until = lever.pacer.blockedUntil(now);
      if (until === null) continue;
      const identity = lever.label === HOME_ARCHIVE ? HOME_ARCHIVE : profileId;
      return { holder: this.holds?.livingHolderDocument(identity, now)?.holder ?? null, until };
    }
    return null;
  }

  /* ---------- counters ---------- */

  /**
   * The levers a request has taken a slot from that nothing else will count.
   *
   * **The engine levers had never counted anything.** `recordNavigation` is
   * driven by the watch, which sees a URL and cannot know which recipe caused
   * it, so it records the profile pacer and the site pacer and stops. Every
   * other lever — the google recipe's forty an hour, ia_scholar's twenty,
   * §4.8 `fetch`'s twelve, its four scrolling ones — was reserved by
   * `acquireAll` and then never recorded, so its history stayed empty and its
   * hourly and daily caps could not be reached. The gap and the jitter worked,
   * because those come from `reserve`; the caps were decorative.
   *
   * Found on 13 September 2026 while working out where a §4.9 resolve should
   * land. A resolve opens no page, so nothing would ever count it and it had to
   * count itself — and the daemon's own history answered the obvious next
   * question: `anon:resolve` was the only engine-keyed row in it, with
   * `anon:google` absent after four hundred searches. This is the defect the
   * pacing header names, in the levers that most needed not to have it.
   *
   * Recorded on acquisition rather than on completion, and before the request
   * rather than after: a slot that was taken was taken, and a navigation that
   * failed still happened.
   */
  recordEngineSlots(profileId: string, url: string, levers: Lever[], now = Date.now()): void {
    /**
     * Everything except the two the watch will record when the page loads.
     * Expressed as "which ones are already counted" rather than "which ones to
     * count", so a lever added later is counted by default — the failure this
     * exists to fix is a lever nobody remembered to count.
     */
    const counted = new Set<Pacer>([this.pacer(profileId)]);
    const domain = this.domainPacer(profileId, url);
    if (domain) counted.add(domain);
    // Card H1: the base pacer of `home-archive` is counted by the navigation watch as well (`recordNavigation`).
    if (isArchiveUrl(url)) counted.add(this.homeArchive.base());
    for (const lever of levers) {
      if (!counted.has(lever.pacer)) lever.pacer.record(now);
    }
  }

  /**
   * A top-level navigation the watch observed. This is the one place a
   * navigation is counted: in the pacer's history and in `navigations_today`,
   * whoever caused it.
   */
  recordNavigation(profileId: string, url = "", now = Date.now()): void {
    const profile = this.profile(profileId);
    if (!profile) return;

    // When this profile's browser last loaded a page, M21. The cookie-shape
    // reading needs it: a jar read before the first navigation has no session
    // cookies because none have been set yet, not because none exist. See
    // `CookieShape.after_navigation`.
    this.#lastNavigationAt.set(profileId, now);

    const pacer = this.pacer(profileId);
    pacer.record(now);
    /**
     * And against the site, M16. Whoever caused it: a consumer route, an
     * owner via read, a granted session, a keep-alive, a refresh run. The
     * per-domain limiter is only worth having if everything is counted by it,
     * and this is the one place a navigation is counted.
     */
    this.domainPacer(profileId, url)?.record(now);
    if (isArchiveUrl(url)) this.homeArchive.base().record(now);
    this.store.increment(profileId, "navigations_today");
    // Card R1: a navigation on an identity this node does not hold (a standby's keep-alive visit) counts in the one figure: kept to be published.
    if (this.holds?.governs(profileId) && !this.holds.held(profileId, now)) {
      this.store.appendStandbyUse(profileId, "profile", now);
      const site = siteOf(url);
      if (site) this.store.appendStandbyUse(profileId, `domain:${site}`, now);
    }

    // Section 10: the daemon cannot hold a consumer's navigation back, so when
    // one goes over the rate it says so — once per hour window, not once per
    // navigation, or a busy consumer would bury the log in its own noise.
    const inHour = pacer.navigationsThisHour;
    if (inHour <= profile.pacing.max_per_hour) return;
    const window = Math.floor(now / 3_600_000);
    if (this.#paceExceededWindow.get(profileId) === window) return;
    this.#paceExceededWindow.set(profileId, window);
    this.record({
      level: "warn",
      profile: profileId,
      type: "policy.pace_exceeded",
      msg: `${inHour} navigations in the last hour, over max_per_hour of ${profile.pacing.max_per_hour}`,
    });
  }

  increment(profile: string, field: CounterField, by = 1): void {
    this.store.increment(profile, field, by);
  }

  /** A granted CDP session counts towards sessions.today the moment it exists. */
  countSessionGrant(profile: string): void {
    this.store.increment(profile, "sessions_today");
  }

  breaker(id: string): Breaker {
    const held = this.#breakers.get(id);
    if (held) return held;
    const profile = this.profile(id);
    if (!profile) throw new Error(`no such profile: ${id}`);
    /**
     * Reloaded, and persisting as it changes. An open breaker is the daemon
     * having decided a site is treating this profile as a robot; that decision
     * is about the owner's home address and outlives the process that made
     * it.
     */
    const breaker = new Breaker(profile.breaker, {
      state: this.store.loadBreaker(id),
      onChange: (state) => {
        this.store.saveBreaker(id, state);
        this.holds?.urgent(id);
      },
    });
    this.#breakers.set(id, breaker);
    return breaker;
  }

  breakerState(profile: string): BreakerStatus {
    return this.breaker(profile).status();
  }

  /**
   * An interstitial: the site has started treating this profile as a robot.
   * It is counted, stored as a challenge, and fed to the breaker. Returns the
   * challenge and whether this one tripped the breaker, so the caller can do
   * the one thing the registry cannot — reset the profile.
   */
  /**
   * Store a challenge, say so, and hand it to the profile's handler. Every
   * place that detects a challenge goes through here, so the handler cannot be
   * forgotten by one of them.
   */
  raiseChallenge(input: {
    profile: string;
    kind: ChallengeKind;
    url: string;
    title?: string;
    reason: string;
    during?: DetectedDuring;
    sessionId?: string | null;
  }): Challenge {
    /**
     * One wall is one challenge, whoever noticed it. A keep-alive visit and the
     * navigation watch both see the same page, and a page that is reloaded is
     * still the same thing standing in the way.
     *
     * Matched by registrable domain rather than by exact URL, which is not a
     * refinement but a fix. On 6 September 2026 the owner pressed Sign in on
     * tapesearch; the Cloudflare page reloaded itself every eighteen seconds,
     * each time with a fresh __cf_chl_rt_tk in the URL. Every reload therefore
     * looked like a new wall, and in six minutes it raised fifteen challenges
     * and sent fifteen notifications to their phone.
     *
     * A site that is showing the same kind of wall on the same site, to a
     * profile that has not got past the first one, is showing one wall.
     *
     * Searched across every open challenge, not just the oldest. The first
     * version of this fix compared against `pendingChallenge`, which is the
     * oldest open one — so when the owner pressed Sign in, the `login`
     * challenge sat at the front, every `cf_challenge` was compared against it,
     * the kinds never matched, and the reloads went on piling up behind it.
     * Fewer than before, because the notifications were being suppressed by
     * then, which is exactly what made it hard to notice.
     */
    const pressed = input.kind === "login" && input.during === "operator";
    if (pressed) this.store.noteFirstSignIn(input.profile, "pressed");
    const pending = this.openWallFor(input.profile, input.kind, input.url) ?? this.#signingInHere(input);
    if (pending) {
      /**
       * The same wall again. One row, but count the repeats: a page that keeps
       * re-serving a check is a page reloading itself, and the count is the
       * only place that shows up. See src/policy/park.ts.
       */
      const seen = (this.#wallRepeats.get(pending.id) ?? 1) + 1;
      this.#wallRepeats.set(pending.id, seen);
      // Card AW1: this node met the wall itself: it is no longer only a copy of another node's, and stays until it is answered here.
      if (pending.copied_from) this.store.clearCopiedFrom(pending.id);
      if (seen >= PARK_AFTER) void this.#parkProfile(input.profile, pending, seen);
      this.#retryRearmedSignIn(input.profile, pending, pressed);

      // A keep-alive visit knows why the page was opened and the watch does
      // not, so the more specific attribution wins when both see one wall.
      const during = this.#duringOf(input);
      if (during !== "session" && pending.detected_during === "session") {
        this.store.setDetectedDuring(pending.id, during);
        const upgraded = this.store.challenge(pending.id) ?? pending;
        return upgraded.acknowledged_at ? upgraded : this.#acknowledgeOneOff(upgraded);
      }
      return pending;
    }

    const profile = this.profile(input.profile);
    const handlerName = profile?.on_challenge ?? "notify";
    const challenge: Challenge = {
      id: challengeId(),
      profile: input.profile,
      kind: input.kind,
      url: input.url,
      title: input.title ?? "",
      detected_at: new Date().toISOString(),
      detected_during: this.#duringOf(input),
      session_id: input.sessionId ?? null,
      handler: handlerName,
      resolved_at: null,
      resolution: null,
      resolve_seconds: null,
      acknowledged_at: null,
    };
    this.store.insertChallenge(challenge);
    // Card R1: a wall pauses the identity for both nodes, so the hold document says so at once, not at the next tick.
    this.holds?.urgent(input.profile);

    /**
     * A login wall retires any sleep verification, M21.
     *
     * The verification says "the session that was here survived being
     * stopped". A `login` challenge says that session is gone, so the thing it
     * vouched for no longer exists — and a `verified` left standing would go on
     * granting sleep on the strength of a session that has lapsed. It is earned
     * again by the next wake that finds the marker.
     *
     * `login` only. A captcha or a rate limit is the site being difficult, not
     * the session being gone, and throwing away hard evidence because Cloudflare
     * had an opinion would be the overreaction that makes the field useless.
     */
    if (input.kind === "login") this.store.clearSleepVerified(input.profile);

    this.record({
      level: "warn",
      profile: input.profile,
      type: "challenge.detected",
      // Card L1b: the page's origin and path only; the query (a search's terms, /sorry/'s continue) stays out of text.
      msg: `${input.kind}: ${input.reason} (${withoutQuery(input.url)})`,
    });

    /**
     * A one-off read's wall on anon is acknowledged as it is raised (the manager's ruling, 30 October 2026): nobody
     * signs in to anon and the daemon answers nothing, so no press of the owner's could matter, and the box held
     * three such CAPTCHAs and an Etix 403 for a day each until the sweep gave up on them. Logged, counted in the
     * make's `challenges`, and not handed to the handler, so no phone rings; it stays open, gating the site, until
     * a clean read resolves it or the 24 h abandon does.
     */
    const oneOff = this.#acknowledgeOneOff(challenge);
    if (oneOff.acknowledged_at) return oneOff;

    // Card V7: a profile nobody has signed in on this node yet is not a lapse: its card says it waits for the owner, and nothing rings.
    if (input.kind === "login" && !pressed && this.firstSignInWaits(input.profile)) {
      this.record({ level: "info", profile: input.profile, type: "challenge.first_sign_in_waits", msg: "never signed in on this node: it waits for the owner's Sign in" });
      return challenge;
    }

    const handler = handlerFor(handlerName);
    if (!handler) {
      this.record({
        level: "error",
        profile: input.profile,
        type: "challenge.no_handler",
        msg: `no handler named "${handlerName}"`,
      });
      return challenge;
    }

    /**
     * M20: a lapsed session on a profile that can sign itself in gets one try
     * before a person is asked.
     *
     * Attempting is not a config choice — any `subs` profile naming both a
     * `sign_in` recipe and the secrets it needs will try, and a profile without
     * them reaches the handler exactly as before. The attempt notifies through
     * this same handler when it fails, so the fall-back is the existing path
     * rather than a second one.
     *
     * The cost of putting it here: the phone rings up to a run's length later
     * than it used to, in exchange for often not ringing at all.
     */
    if (this.#signInWouldHelp(profile, challenge, pressed)) {
      this.#startSignIn(profile as never, challenge, handler);
      return challenge;
    }
    if (input.kind === "login" && !pressed) this.#saySignInWaitsForHold(profile);

    void handler
      .handle(challenge, {
        profile: profile ?? this.anon,
        cdp: this.#supervisors.get(input.profile)?.cdp ?? null,
        notifier: this.#notifier,
        store: this.store,
        dashboardUrl: this.#config.daemon.dashboard_url,
        operatorWatching: this.hasLiveView(input.profile),
        standbyCovered: this.#standbyCovered(input.profile),
        ...this.#askQuiet(),
        record: (event) => this.record({ ...event, profile: input.profile }),
        resolve: (resolution) => {
          this.resolveChallengeAs(challenge.id, resolution);
        },
      })
      .catch((error: unknown) => {
        this.record({
          level: "error",
          profile: input.profile,
          type: "challenge.handler_failed",
          msg: `${handlerName}: ${(error as Error).message}`,
        });
      });

    return challenge;
  }

  takeWallProbe(challenge: Challenge, now = Date.now()): WallState {
    const state = wallState(challenge, now);
    if (!state.take) return state;
    // After the owner's look the ladder starts again: this probe is its first step's start, not a step.
    const probes = state.afterLook ? 0 : (challenge.probes ?? 0) + 1;
    this.store.noteWallProbe(challenge.id, probes, new Date(now));
    return state;
  }

  /**
   * Stop a tab that will not stop asking.
   *
   * The challenge stays open and the owner still hears about it once; what
   * ends is the request every eighteen seconds. The live view's L1 puts the
   * page back when they arrive, so parking costs them nothing.
   *
   * Suspended entirely while a live view is attached: if someone is looking at
   * the tab, taking it out from under them is worse than any number of
   * requests, and they are in a position to answer the wall themselves.
   *
   * And while a sign-in attempt runs on the profile (29 October 2026): the
   * recipe's own navigation re-detects the wall it is answering, and on the
   * Jewish Times the third sighting parked the recipe's tab mid-attempt, so it
   * "landed on blank". Not marked parked, so a sighting after it ends still is.
   */
  async #parkProfile(profileId: string, challenge: Challenge, seen: number): Promise<void> {
    if (this.hasLiveView(profileId)) return;
    if (this.#signingIn.has(profileId)) return;
    if (this.#parked.has(challenge.id)) return;
    this.#parked.add(challenge.id);

    const client = this.#supervisors.get(profileId)?.cdp;
    if (!client) return;

    try {
      const parked = await parkTabs(client);
      this.record({
        level: "warn",
        profile: profileId,
        type: "challenge.parked",
        msg:
          `${challenge.kind} on ${registrableOf(challenge.url) ?? "this site"} came back ` +
          `${seen} times; parked ${parked} tab(s) at about:blank. The challenge stays open ` +
          `and the live view will reopen the page.`,
      });
    } catch (error) {
      this.record({
        level: "error",
        profile: profileId,
        type: "challenge.park_failed",
        msg: `could not park the tab: ${(error as Error).message}`,
      });
    }
  }

  /**
   * Section 9: the detector seeing a clean top-level navigation on a profile
   * that had a challenge open means the challenge is over. It counts as human
   * when a live view was connected in the preceding two minutes, and as auto
   * otherwise.
   *
   * Only for the site it navigated to, though. A profile serves several
   * publishers, and a clean load of the library catalog says nothing about
   * whether the New York Times still wants a sign-in — which is exactly what
   * this did on 6 September 2026, closing an eight-hour-old nytimes.com
   * challenge because a catalog page loaded. Matching is by registrable domain,
   * the same rule the resolver uses to decide who serves a URL.
   *
   * A challenge with no URL of its own — a refresh that failed at a step rather
   * than at a page — is never closed here. A successful run closes those.
   *
   * Nor is a rehearsal, ever. A rehearsal is raised on a page that is perfectly
   * fine, which is the whole idea: the owner practises on a working page. So
   * the next clean navigation is not evidence that anything was fixed, and on
   * 6 September 2026 it closed the first rehearsal 186 milliseconds after it
   * was raised, before the owner's phone had finished buzzing. Only pressing
   * Done closes a rehearsal.
   */
  autoResolve(profile: string, url: string, status: number | null = null): Challenge | null {
    const here = registrableOf(url);
    if (!here) return null;

    /**
     * An error page is not evidence that the wall came down.
     *
     * On 12 September 2026 this retired an eight-and-a-half-hour-old bot check
     * on scholar.archive.org because a navigation there "completed cleanly" —
     * it had returned 503. The site was down; the check was very likely still
     * behind it; and the daemon went back to asking as if nothing had happened.
     *
     * The asymmetry is deliberate: **quick to raise a wall, slow to retire
     * one.** A wrongly-raised challenge costs an attention row the owner
     * dismisses. A wrongly-retired one walks straight back into the wall, which
     * is both rude to the site and how a profile earns a longer ban.
     *
     * An unknown status still resolves, which is the behaviour this has always
     * had. Not knowing is not the same as knowing it failed, and the navigation
     * watch usually does know.
     */
    if (status !== null && status >= 400) return null;

    /**
     * And loading the wall is not getting past the wall.
     *
     * On 13 September 2026 this retired a fourteen-hour-old bot check on
     * scholar.archive.org because a navigation there "completed cleanly" — it
     * had landed on `https://scholar.archive.org/verify?next=…` and returned
     * 200. **The daemon retired a bot check because it had successfully loaded
     * the bot check.** That was the third `auto` retirement of the same wall:
     * 12 September 00:51, 12 September 09:19, 13 September 02:30.
     *
     * The two fixes before this one were about how the daemon got to the page —
     * a profile reset losing state, an error status counting as clean. This one
     * is about what the page was, which is why it catches all three.
     *
     * Matched on the path rather than the whole URL, because the wall's URL
     * carries the query it interrupted: the three challenges above are
     * `/verify?next=<a different search each time>`, so a full-URL comparison
     * would have missed every one of them and the path catches every one.
     *
     * Per challenge rather than for the whole domain: landing on one wall's
     * page says nothing about a different wall open on the same site.
     */
    const landed = pathOf(url);

    const match = this.store
      .openChallenges(profile)
      .find(
        (open) =>
          registrableOf(open.url) === here &&
          open.detected_during !== "rehearsal" &&
          !(landed !== null && pathOf(open.url) === landed),
      );
    if (!match) return null;

    const resolution = this.liveViewSeenWithin(profile, HUMAN_WINDOW_MS) ? "human" : "auto";
    return this.#copyClosedByPage(this.resolveChallengeAs(match.id, resolution), "a page of its site came through here");
  }

  /**
   * A wall the classifier looked at and could not find, M22.
   *
   * Section 9's resolution rule, amended: **a keep-alive whose classification of
   * the challenge's own URL is "not a wall" retires the row as `auto`.**
   *
   * This cannot go through `autoResolve`, and the reason is the most important
   * line here. That function refuses a challenge whose path equals the one just
   * landed on, because of 13 September: it had retired a fourteen-hour-old bot
   * check on scholar.archive.org for the third time, having "completed cleanly"
   * on `/verify` — **the daemon retired a bot check because it had successfully
   * loaded the bot check.** A navigation completing says nothing about what is
   * on the page.
   *
   * A classification is not a navigation completing. The daemon read the page
   * and found no wall on it, which is the same question the row was raised on,
   * asked again and answered the other way. So the same-path guard is exactly
   * what has to be lifted — the same path is the point — and every other
   * caution stays: an error page is still evidence of nothing, a rehearsal is
   * still not retired, and it is still per challenge rather than per domain.
   *
   * The Verge and the Washington Post each had a row raised by a bug in the
   * captcha rule, and each kept gating its profile after the bug was fixed
   * because nothing retired what the navigation watch had never seen.
   */
  resolveIfNoLongerWalled(
    profile: string,
    url: string,
    status: number | null,
    /**
     * The URL the keep-alive was configured to visit.
     *
     * **This scoping is not caution, it is the fix.** Without it the amendment
     * recreates the 13 September defect exactly: scholar.archive.org's ALTCHA
     * page has a navigation and seventeen links, so on a direct visit to
     * `/verify` — same path in and out — the captcha rule classifies it as *not
     * a wall*, and this would then retire a live wall for the fourth time.
     * My own test caught it before it shipped.
     *
     * A keep-alive visits the page the owner named. If a wall stands at
     * *that* page and is gone, the row should go. A wall at a path the daemon
     * was only ever redirected to is a different fact, and no clean reading of
     * a different page is evidence about it.
     */
    intended: string,
  ): Challenge | null {
    const here = registrableOf(url);
    if (!here) return null;
    // Only the page this keep-alive meant to visit. See `intended`.
    if (pathOf(url) !== pathOf(intended)) return null;
    // An error page classifies as nothing and is evidence of nothing. See
    // `autoResolve`, whose guard this deliberately keeps.
    if (status !== null && status >= 400) return null;

    const landed = pathOf(url);
    if (landed === null) return null;

    const match = this.store
      .openChallenges(profile)
      .find(
        (open) =>
          registrableOf(open.url) === here &&
          open.detected_during !== "rehearsal" &&
          // The same path, which `autoResolve` refuses and this requires.
          pathOf(open.url) === landed,
      );
    if (!match) return null;

    this.record({
      level: "info",
      profile,
      type: "challenge.resolved",
      msg: `${match.kind} on ${landed}: the keep-alive read that page and found no wall on it`,
    });
    // Card WL3: closes this node's row only; no record for the node that met the wall (see `autoResolve`).
    return this.#copyClosedByPage(this.resolveChallengeAs(match.id, "auto"), "the keep-alive read its page and found no wall on it");
  }

  /**
   * Card WL3: a copy closed here by a page that came through. Said once, in the words `RegistryHoldState#readHere` looks for (as for WL2's clean read), so that the node
   * that met the wall, which goes on listing it until its own ladder or the owner's look ends it, does not give it back here at the next renewal.
   */
  #copyClosedByPage(closed: Challenge | null, how: string): Challenge | null {
    if (closed?.copied_from && closed.kind !== "login") {
      this.record({ level: "info", profile: closed.profile, type: "holds.wall_read_here", msg: `${closed.id}: ${closed.kind} on ${registrableOf(closed.url ?? "") ?? closed.profile}, met on ${closed.copied_from}, is not here: ${how}; it is not taken in from there again` });
    }
    return closed;
  }

  /**
   * Card WL2 (contract multi-node §11.6c): this node's own let-through try read the wall's own page, and it was fine.
   *
   * `autoResolve` leaves a row alone when the page landed on has the wall's own path (13 September: loading the check page is not getting past it), and
   * most sources ask for exactly the page the other node was refused on. So every good read used up a step of the ladder, and after two the site was shut
   * here for a wall only the other node had met; and a wall met here, gone since, was never closed by the try made to find that out ("finding it gone
   * resolves the row as before", ladder.ts). What closes it is therefore more than a navigation: the page asked for is the page landed on, the status is
   * known and under 400, the classifier found nothing, and the reader says its read ended well (the caller asks that before calling).
   *
   * No figure of the ladder changes: only a try it let through gets here. The site has one try at a time, taken on its oldest open row, which may be another
   * page's; so the row tried is named (`tried`: its own second try brings it to the owner's look, and it closes all the same), and any other row of this page
   * closes only if it is not itself waiting for that look. A site that refuses again afterwards is a new wall, with its own ladder from the start.
   *
   * Never a `login` wall, a rehearsal, a wall on a search engine's or recipe's site (its page is not its answer), or archive.org (its own stop). A copy closed here
   * is not recorded for the node that met it (`record` left out): its browser was refused, so it keeps its wall and its ladder. The event is what
   * `RegistryHoldState` reads so as not to take the same wall in again. A wall met here has no such event: the other node's copy closes when this one no
   * longer lists it (card AW1).
   */
  wallPageReadClean(input: { profile: string; tried: string; asked: string; landed: string; status: number | null; classified: boolean }): Challenge[] {
    if (input.classified || input.status === null || input.status >= 400) return [];
    if (!samePage(input.asked, input.landed)) return [];
    const closed: Challenge[] = [];
    const began = this.store.challenge(input.tried)?.probed_at ?? null;
    for (const row of this.store.openChallenges(input.profile)) {
      // Not the row tried: closed with it only if it is not waiting for the owner's look, and was not met while this page was being read.
      if (row.id !== input.tried) {
        const stands = wallState(row, Date.now());
        if ((!stands.take && stands.ownerMustLook) || began === null || row.detected_at > began) continue;
      }
      if (row.kind === "login" || row.detected_during === "rehearsal" || isArchiveUrl(row.url ?? "") || recipeSite(row.url ?? "")) continue;
      if (!samePage(row.url ?? "", input.landed, { query: false })) continue;
      const from = row.copied_from;
      const done = this.resolveChallengeAs(row.id, "auto", `the wall's own page was read here without it (HTTP ${input.status})`);
      if (!done) continue;
      closed.push(done);
      if (from) {
        this.record({ level: "info", profile: input.profile, type: "holds.wall_read_here", msg: `${row.id}: ${row.kind} on ${registrableOf(row.url ?? "") ?? input.profile}, met on ${from}, is not here: its own page was read clean; it is not taken in from there again` });
      }
    }
    return closed;
  }

  /**
   * Tabs a refresh run opened, by profile. The watch keeps enforcing policy and
   * counting navigations on them — a run's traffic is still the profile's
   * traffic — but it does not classify or raise on them.
   *
   * The recipe has its own classifier on that tab and reports what it finds
   * through the run result, so a second opinion from the watch is at best a
   * duplicate. At worst it is wrong: the recipe's first step is the library's
   * login page, which the watch dutifully raised as "this profile needs a
   * sign-in" on 6 September 2026, while the recipe was in the middle of
   * signing in.
   */
  ownTarget(profile: string, targetId: string): void {
    let owned = this.#ownedTargets.get(profile);
    if (!owned) this.#ownedTargets.set(profile, (owned = new Set()));
    owned.add(targetId);
  }

  releaseTarget(profile: string, targetId: string): void {
    const owned = this.#ownedTargets.get(profile);
    if (!owned) return;
    owned.delete(targetId);
    if (owned.size === 0) this.#ownedTargets.delete(profile);
  }

  ownsTarget(profile: string, targetId: string): boolean {
    return targetId !== "" && (this.#ownedTargets.get(profile)?.has(targetId) ?? false);
  }

  /**
   * Quiet mode, plan section 8. The store holds it; this is where the API and
   * the dashboard ask, and where the file that everything else reads is kept in
   * step with it.
   */
  /**
   * Every name and address this daemon answers on.
   *
   * The address guard refuses these as targets: asking the proxy to fetch
   * itself is a loop at best, and at worst it is asking it to fetch `/api`. It
   * lives here because two routes now need the same list — `/via` and §4.8
   * `fetch` — and two lists that are supposed to agree eventually do not.
   */
  daemonAddresses(): string[] {
    return [this.#bindAddress, this.#config.daemon.public_origin].filter(
      (value): value is string => Boolean(value),
    );
  }

  get quietUntil(): string | null {
    return this.store.quietUntil();
  }

  setQuiet(minutes: number | null): string | null {
    const press = pressNow(this.store.quietPress(), minutes, Date.now(), this.#config.node);
    this.store.setQuietUntil(press.until, new Date(press.askedAt), press.by);
    writeQuietFile(minutes === null ? null : press.until, this.#quietFile);
    this.record(
      minutes === null
        ? { level: "info", type: "quiet.ended", msg: "quiet ended by the owner" }
        : { level: "info", type: "quiet.started", msg: `quiet for ${minutes} minutes, until ${press.until}` },
    );
    // Card QM1: the other nodes are told now, not at the next heartbeat.
    this.quietPeers?.pressed();
    return minutes === null ? null : press.until;
  }

  /** Card QM1 (contract multi-node §14.9): the other nodes' presses; null where there is no other node. Set by the daemon. */
  quietPeers: QuietPeers | null = null;

  /** The other node quiet was pressed on; null where it is off or was pressed here. */
  #quietBy(): string | null {
    const by = this.quietUntil === null ? null : (this.store.quietPress()?.by ?? null);
    return by === this.#config.node ? null : by;
  }

  /** Card QM1: a press made on another node, newer than the one known here, counts from now on. */
  takeQuiet(press: QuietPress): void {
    const was = this.quietUntil;
    this.store.setQuietUntil(press.until, new Date(press.askedAt), press.by);
    const now = this.quietUntil;
    if (now === null && was === null) return;
    writeQuietFile(now, this.#quietFile);
    this.record(now === null ? { level: "info", type: "quiet.ended", msg: `quiet ended, pressed on ${press.by}` } : { level: "info", type: "quiet.started", msg: `quiet until ${now}, pressed on ${press.by}` });
  }

  #askQuiet(): { freshQuiet?: () => Promise<void> } {
    const peers = this.quietPeers;
    return peers ? { freshQuiet: () => peers.fresh(QUIET_NOTICE_AGE_MS, QUIET_NOTICE_WAIT_MS) } : {};
  }

  /** Card QM1: whether the phone may ring now: a press on another node a moment ago is asked for first, for 5 s at most. */
  async quietBeforeNotice(): Promise<boolean> {
    if (this.quietUntil === null && this.quietPeers) await this.quietPeers.fresh(QUIET_NOTICE_AGE_MS, QUIET_NOTICE_WAIT_MS);
    return this.quietUntil !== null;
  }

  /** Card QM1: before a visit that is due, and before the notices put off: a node that was away hears first what was pressed meanwhile, for 15 s at most. */
  async quietAfterAway(): Promise<void> {
    await this.quietPeers?.fresh(QUIET_VISIT_AGE_MS, QUIET_VISIT_WAIT_MS);
  }

  /** Close a challenge and say so. Every resolution path goes through here. */
  /**
   * Should this challenge be answered by a sign-in attempt rather than by a
   * person, M20?
   *
   * Every clause is a fact about configuration or about the durable record —
   * nothing here reads the page. A profile that has not been given credentials
   * and a recipe is unchanged by all of this.
   */
  #signInWouldHelp(profile: ResolvedProfile | undefined, challenge: Challenge, pressed = false, onlyAsking = false): boolean {
    if (!profile || profile.class !== "subs") return false;
    if (challenge.kind !== "login") return false;
    if (!profile.sign_in) return false;
    // Named credentials, not resolvable ones: whether .env actually holds them
    // is the run's problem to report, and reporting it is more useful than
    // silently declining to try.
    if (Object.keys(profile.secrets).length === 0) return false;
    // Card V7: a first sign-in on this node is typed only at the owner's own press, while the owner watches.
    if (!pressed && this.#neverSignedInHere(profile.id)) return false;
    if (!this.#holdAllowsSignIn(profile.id, challenge.id)) return false;
    // Card G2 step three: a recipe with a daily cap attempts no more than it in 24 hours, whatever re-arms the lapse.
    const cap = SIGN_IN_DAILY_CAP[profile.sign_in.recipe];
    if (cap !== undefined && this.#signInsSince(profile.id, Date.now() - 86_400_000) >= cap) return false;
    return this.signInAllowed(profile.id, Date.now(), onlyAsking);
  }

  /**
   * Card P3 (contract multi-node §14.1): under a hold the holder's recipe may try as before; a standby's only for a session of its own found signed
   * out (the `login` wall in hand) with no pause open, on the hold document as read or here. Only the recipe waits on this: the owner's own hand in the live
   * view does not. Card GS2: `gsearch`'s recipe is the holder's alone.
   */
  #holdAllowsSignIn(profileId: string, challengeId: string | undefined): boolean {
    const holds = this.holds;
    if (!holds?.governs(profileId) || holds.held(profileId)) return true;
    if (profileId === "gsearch") return false;
    if (!holds.known(profileId) || holds.pauseOpen(profileId) !== null) return false;
    // A site profile's other `login` walls are this node's signed-out session, not a pause. (With no wall in hand, as the sign-in route asks, any open
    // one still answers no, so the owner's press opens a tab.)
    const session = this.profile(profileId)?.class === "subs" && challengeId !== undefined;
    return this.store.openChallenges(profileId).every((open) => open.id === challengeId || (session && open.kind === "login"));
  }

  /**
   * Card RA1: this node is only the standby of a profile and the holder's session is good: the profile is governed by hold, this node does not hold it, the hold document has been read, and it
   * names another node whose hold is still running (`livingHolderDocument`: its `holdUntil` is ahead, which is the measure the take-over uses: a holder that stops renewing is taken over, and then
   * the lapse matters and rings), with no open pause (the holder's own failure). A wall this node meets then is an event, and the attention row stays, but the phone does not ring.
   */
  #standbyCovered(profileId: string): boolean {
    const holds = this.holds;
    if (!holds?.governs(profileId) || holds.held(profileId) || !holds.known(profileId)) return false;
    return holds.livingHolderDocument(profileId) !== null && holds.pauseOpen(profileId) === null;
  }

  /** Card RA1b: walls of the silent kind that were tried and came to nothing, and the time before which they are not tried again (in memory: a restart tries them at once, after its 15 minutes of hold). */
  #silentRetryAt = new Map<string, number>();

  /**
   * Card RA1b (second form, 24 December 2026): a wall that a covered standby kept silent (RA1) and that is still open has told the owner nothing. Once this node has held the identity
   * for `SILENT_WALL_ASKED_AFTER_MS` without a break (a take-over that ends sooner rings nothing and leaves the mark), the wall is dealt with, one wall a tick, from the maintenance tick:
   * where the profile's recipe would help (asked with `onlyAsking`, so no re-arm is used up by the question) it is started, and its failure asks the person itself; else the ordinary handler
   * is asked once (quiet hours, sending and owing as for any wall). So it is always an attempt or a notice, never neither. The mark goes only when something has come of it: the attempt `worked`, or the person was `asked` (by its failure, or by the handler
   * here, which returned and was not covered again); an attempt that came to nothing, or a handler that threw, leaves the mark and the wall is tried again after 15 minutes, except that
   * an attempt already given back since the wall was met is not tried again: the handler is asked. A wall told, acknowledged, resolved or that cannot be cleared needs neither: its mark goes. An attempt already running on the profile, or a live view open on it (they are looking), waits a tick.
   * Never throws. Returns the wall dealt with.
   */
  async askSilentWalls(now = Date.now()): Promise<string | null> {
    try {
      const marks = this.store.noticesTold();
      if (![...marks.keys()].some((subject) => subject.startsWith("standby-silent:"))) return null;
      for (const profile of this.#config.profiles) {
        const since = this.holds?.governs(profile.id) ? this.holds.heldSince(profile.id, now) : null;
        if (since === null || now - since < SILENT_WALL_ASKED_AFTER_MS) continue;
        for (const open of this.store.openChallenges(profile.id)) {
          const mark = standbySilentSubject(open.id);
          if (!marks.has(mark)) continue;
          const handler = handlerFor(open.handler);
          if (marks.has(open.id) || open.resolved_at || open.acknowledged_at || !canBeCleared(open.kind) || !handler) {
            this.store.forgetNoticeTold(mark);
            continue;
          }
          if (this.#signingIn.has(profile.id) || this.hasLiveView(profile.id)) continue;
          // A wall that was tried and came to nothing (a handler that threw, an attempt that did not begin) is tried again after 15 minutes at the earliest, so that it is not an error a minute.
          if ((this.#silentRetryAt.get(open.id) ?? 0) > now) continue;
          // An attempt already given back since this wall was met (the hold went before its first key, or its write did not come in time) is not tried again every 15 minutes: `gsearch` would open
          // Google's sign-in page each time. The wall goes to the handler, once. Read from the event, not from memory, so that it holds after a restart too.
          const givenBack = this.store.queryEvents({ profile: profile.id, type: "challenge.sign_in_refunded", limit: 5 }).some((e) => Date.parse(e.at) >= Date.parse(open.detected_at));
          if (!givenBack && this.#signInWouldHelp(profile, open, false, true)) {
            this.record({ level: "info", profile: profile.id, type: "notify.asked_after_take", msg: `${open.kind} on ${profile.id}: this machine has held it for ${Math.round((now - since) / MIN_MS)} minutes with the wall still open, and the owner was not told of it while another machine covered it; its sign-in recipe is started (a failure asks the owner)` });
            // The mark goes with what came of the attempt: `worked`, or `asked` (its failure rang through the handler, which was not covered). `nothing` (held back before the first key,
            // the hold lost while the values were read, the handler covered again or thrown inside it) leaves the mark and the wall is tried again after 15 minutes. A daemon stopped in
            // the middle leaves the mark too: the attempt is spent, so the handler is asked after the next 15 minutes of hold.
            void this.#startSignIn(profile as never, open, handler).then(
              (outcome) => {
                if (outcome === "nothing") this.#silentRetryAt.set(open.id, Date.now() + SILENT_WALL_ASKED_AFTER_MS);
                else this.store.forgetNoticeTold(mark);
              },
              () => void this.#silentRetryAt.set(open.id, Date.now() + SILENT_WALL_ASKED_AFTER_MS),
            );
            return open.id;
          }
          this.record({ level: "info", profile: profile.id, type: "notify.asked_after_take", msg: `${open.kind} on ${profile.id}: this machine has held it for ${Math.round((now - since) / MIN_MS)} minutes with the wall still open, and the owner was not told of it while another machine covered it; its notice is asked for now` });
          try {
            await handler.handle(open, {
              profile,
              cdp: this.#supervisors.get(profile.id)?.cdp ?? null,
              notifier: this.#notifier,
              store: this.store,
              dashboardUrl: this.#config.daemon.dashboard_url,
              operatorWatching: this.hasLiveView(profile.id),
              standbyCovered: false,
              ...this.#askQuiet(),
              record: (event) => this.record({ ...event, profile: profile.id }),
              resolve: (resolution) => {
                this.resolveChallengeAs(open.id, resolution);
              },
            });
            // After it returned: a handler that threw leaves the mark, and the wall is tried again after 15 minutes.
            this.store.forgetNoticeTold(mark);
          } catch (error) {
            this.#silentRetryAt.set(open.id, now + SILENT_WALL_ASKED_AFTER_MS);
            throw error;
          }
          return open.id;
        }
      }
      return null;
    } catch (error) {
      this.record({ level: "error", type: "challenge.handler_failed", msg: `the notice of a wall a covered standby kept silent: ${(error as Error).message}` });
      return null;
    }
  }

  /** Card GS2: the search profile's recipe is configured, and only the hold being another node's keeps it from this lapse: said once per wall. */
  #saySignInWaitsForHold(profile: ResolvedProfile | undefined): void {
    if (profile?.id !== "gsearch" || profile.class !== "subs" || !profile.sign_in || !this.holds?.governs(profile.id) || this.holds.held(profile.id)) return;
    this.record({
      level: "info",
      profile: profile.id,
      type: "challenge.sign_in_waits",
      msg: `${WAITS_FOR_HOLD}: ${profile.sign_in.recipe} runs only on the machine that holds ${profile.id}; it may try here once this machine holds it and is still signed out`,
    });
  }

  /**
   * Card RV3: the hold went to the other machine while this one read its values. No attempt is made or counted; the wall stays as one that waits for the hold (as at its
   * raising on a standby), said once per wall, and the owner is asked once, as for any wall on a standby. A hold that comes back lets `#holdCameFor` start it.
   */
  async #signInLostTheHold(profile: ResolvedProfile & { sign_in: { recipe: string } }, challenge: Challenge, handler: ChallengeHandler, how = "the hold moved while this machine was reading its values, so it did not start"): Promise<SignInOutcome> {
    const said = this.#signInWaitsSaid(challenge);
    if (said.some((msg) => msg.startsWith(WAITS_FOR_HOLD))) return "nothing";
    this.record({
      level: "info",
      profile: profile.id,
      type: "challenge.sign_in_waits",
      msg: `${WAITS_FOR_HOLD}: ${profile.sign_in.recipe} runs only on the machine that holds ${profile.id}; ${how}; it may try here once this machine holds it again and is still signed out`,
    });
    return said.length === 0 ? this.#askThePerson(profile, challenge, handler) : "nothing";
  }

  /** Card GS2: what `challenge.sign_in_waits` said on this profile since this wall came, newest first. */
  #signInWaitsSaid(open: Pick<Challenge, "profile" | "detected_at">): string[] {
    const since = Date.parse(open.detected_at);
    return this.store.queryEvents({ profile: open.profile, type: "challenge.sign_in_waits", limit: 20 }).filter((e) => Date.parse(e.at) >= since).map((e) => e.msg);
  }

  /** Card GS2: the hold this wall's recipe waited for is here now, and the owner is not at the page: the lapse's first attempt may start on the open wall. */
  #holdCameFor(open: Challenge): boolean {
    if (this.store.signInAttempt(open.profile) || !this.holds?.governs(open.profile) || !this.holds.held(open.profile) || this.hasLiveView(open.profile)) return false;
    return this.#signInWaitsSaid(open).some((msg) => msg.startsWith(WAITS_FOR_HOLD));
  }

  /**
   * Card GS2: the names of the values this profile's recipe does not start without and which cannot be read here: names, never a value. Each is asked of the
   * reader the run itself uses, so one that was sent from another machine and is gone from this one's key store counts as missing too.
   */
  async signInLacks(profileId: string): Promise<string[]> {
    const profile = this.profile(profileId);
    if (profile?.class !== "subs" || !profile.sign_in) return [];
    const lacks: string[] = [];
    for (const key of SIGN_IN_NEEDS_VALUES[profile.sign_in.recipe] ?? []) {
      const ref = profile.secrets[key];
      if (ref === undefined) {
        lacks.push(`${key} (not named in profiles.yaml)`);
        continue;
      }
      const here = await this.#signInValues.resolve(ref).then((value) => value !== "", () => false);
      if (here) continue;
      const parsed = parseSecretRef(ref);
      lacks.push(parsed.kind === "env" ? parsed.name : key);
    }
    return lacks;
  }

  /** Card G2: this profile's sign-in attempts started since `since` (ms), from its own events; under a hold, both nodes' (card P3). */
  #signInsSince(profileId: string, since: number): number {
    // Card RV3b: an attempt given back (the hold went before its first keystroke) is not one: its refund says when it started.
    const given = new Set(this.store.queryEvents({ profile: profileId, type: "challenge.sign_in_refunded", limit: 50 }).map((e) => /at=(\d+)/.exec(e.msg)?.[1]).filter((t): t is string => t !== undefined && Number(t) >= since));
    const here = Math.max(0, this.store.queryEvents({ profile: profileId, type: "challenge.sign_in_started", limit: 50 }).filter((e) => Date.parse(e.at) >= since).length - given.size);
    if (!this.holds?.governs(profileId)) return here;
    const shared = new Set([...(this.store.standbyUse(profileId, since)[SIGN_IN_KEY] ?? []), ...this.holds.documentTimes(profileId, SIGN_IN_KEY).filter((at) => at >= since)]);
    return Math.max(here, shared.size);
  }

  /**
   * Is autonomous sign-in permitted for this profile right now, M20?
   *
   * One attempt per lapse. The record is written before the attempt, so
   * `attempted` — a daemon that died partway through — blocks exactly as a
   * failure does: "we started and do not know" must not read as "we have not
   * started".
   *
   * Three things end a lapse, and the third is the one that stops this being a
   * silent permanent halt. A sign-in that works clears it. The owner
   * resolving a challenge themselves clears it. And **a change to `.env`'s
   * modification time** clears it, because the wrong-password case has no other
   * exit: the attempt fails, the challenge is abandoned by the timer rather
   * than resolved by anybody, the owner fixes the credential, and nothing
   * else would ever tell us. A stat is cheap, leaks nothing, and holds no
   * secret — which is why it is a timestamp rather than a hash.
   *
   * `onlyAsking` answers and changes nothing (card GS2): the sign-in route asked, which ended the lapse's record, and the open wall it then raised again
   * found none to re-arm, so the owner's press after a corrected value got neither the recipe nor a tab.
   */
  signInAllowed(profileId: string, now = Date.now(), onlyAsking = false): boolean {
    const record = this.store.signInAttempt(profileId);
    if (!record) return true;
    if (record.detail === NAMES_ARRIVED) {
      if (onlyAsking) return true;
      this.store.clearSignInAttempt(profileId);
      this.record({
        level: "info",
        profile: profileId,
        type: "challenge.sign_in_rearmed",
        msg: "the names its last attempt lacked are on this node now, so one sign-in attempt is warranted",
      });
      return true;
    }
    // Card RA1: an attempt that ended at a check (reCAPTCHA, a code, any challenge) is never re-armed by `.env`'s time or a recipe change: a challenge stops that site, and only the
    // owner's own sign-in or look ends it (13:37Z on 24 December 2026: a new key for another provider sent the standby's sign-in to Instagram's reCAPTCHA page).
    if (record.outcome === "checked") return false;
    const mtime = this.#envMtime();
    if (mtime !== null && record.env_mtime_ms !== null && mtime !== record.env_mtime_ms) {
      if (onlyAsking) return true;
      this.store.clearSignInAttempt(profileId);
      this.record({
        level: "info",
        profile: profileId,
        type: "challenge.sign_in_rearmed",
        msg: "the credentials file changed, so one more sign-in attempt is warranted",
      });
      return true;
    }
    /**
     * And a change to the recipe itself, 3 October 2026: Facebook's skeleton
     * spent the attempt by typing nothing, the real recipe replaced it, and
     * only touching .env let it try. A row from before the identity was
     * recorded (null) never re-arms on it.
     */
    const recipe = this.profile(profileId);
    const name = recipe?.class === "subs" ? recipe.sign_in?.recipe : undefined;
    const current = name ? this.#recipeIdentity(name) : null;
    // Only a name-and-version is compared: what an older build stored (a hash of the recipe's file) says nothing, as after going back to one and forward again.
    if (current !== null && record.recipe_identity?.includes("@") && current !== record.recipe_identity) {
      if (onlyAsking) return true;
      this.store.clearSignInAttempt(profileId);
      this.record({
        level: "info",
        profile: profileId,
        type: "challenge.sign_in_rearmed",
        msg: `the ${name} recipe has a new version since the last attempt, so one more sign-in attempt is warranted`,
      });
      return true;
    }
    // Card LC5: the lapse goes on and its record stays: the attempt that follows finds it, and so knows that it is the last. Not while the owner is at the page himself.
    return this.#nothingTyped(record) && now - Date.parse(record.attempted_at) >= SIGN_IN_AGAIN_MS && !this.hasLiveView(profileId);
  }

  /** Card LC5: the lapse's first attempt failed on the network with nothing typed, and its one more has not been made. */
  #nothingTyped(record: { outcome: string; detail: string | null } | null): boolean {
    return record?.outcome === "failed" && record.detail?.startsWith(NOTHING_TYPED) === true;
  }

  /**
   * Card V7: nobody has signed in to this profile on this node yet, as far as the node knows. Never true on the node the profile lives on
   * (`holds.prefer`; with no hold, the mini), whatever its records say: its profiles were all signed in before there was a record. Elsewhere a noted
   * success says otherwise, and so does this node's own last keep-alive (a library pass's row may be the other node's, so it says nothing).
   */
  #neverSignedInHere(profileId: string): boolean {
    const { holds, node } = this.#config;
    const home = holds.enabled && holds.identities.includes(profileId) ? holds.prefer[profileId] : undefined;
    if (home === undefined || home === node) return false;
    const profile = this.profile(profileId);
    if (profile?.class !== "subs") return false;
    if (this.store.firstSignIn(profileId).worked_at !== null) return false;
    return Boolean(profile.refresh) || this.store.keepalive(profileId).last_result !== "ok";
  }

  /**
   * Card V7: this profile waits for the owner's first sign-in on this node: never signed in here, not asked for yet, and with something the daemon
   * would otherwise do by itself. No keep-alive, site visit, library pass or recipe starts. After the owner's press the visits run (one is what sees that a
   * hand sign-in worked); a recipe and a library pass wait for the first success (`firstSignInUnproven`).
   */
  firstSignInWaits(profileId: string): boolean {
    const profile = this.profile(profileId);
    if (profile?.class !== "subs" || !(profile.keepalive || profile.refresh || profile.sign_in || profile.sites.length > 0)) return false;
    return this.firstSignInUnproven(profileId) && (Boolean(profile.refresh) || this.store.firstSignIn(profileId).pressed_at === null);
  }

  /** Card V7: never signed in here, pressed or not: nothing that types runs by itself. */
  firstSignInUnproven(profileId: string): boolean {
    return this.#neverSignedInHere(profileId);
  }

  /** Card P3c: names have come to this node other than through .env. A recipe whose last attempt lacked one may try once more; no other may. */
  secretsArrived(): void {
    for (const { id } of this.#config.profiles) {
      if (this.store.signInAttempt(id)?.detail?.startsWith(NAMES_MISSING)) this.store.noteSignInFailure(id, NAMES_ARRIVED);
    }
  }

  /**
   * Will this profile's sign-in recipe attempt a `login` challenge raised now?
   * The sign-in route asks, so it opens no tab of its own when the recipe's is
   * the one that will matter.
   */
  signInWillAttempt(profileId: string): boolean {
    const profile = this.profile(profileId);
    // Asked by the owner's own press alone (card V7).
    return this.#signInWouldHelp(profile, { kind: "login" } as Challenge, true, true);
  }

  /** The sign-in route's question: will the recipe open the page itself? Not where it lacks a value and so will not start (card GS2). */
  async signInWillOpenPage(profileId: string): Promise<boolean> {
    return this.signInWillAttempt(profileId) && (await this.signInLacks(profileId)).length === 0;
  }

  /**
   * Point the challenge at the page a recipe handed over on, 3 October 2026.
   * The live view opens on the challenge's page; without this it opened on the
   * login page the route had opened, while the step to finish sat in the
   * recipe's tab.
   */
  noteHandover(challengeId: string, result: RefreshResult): void {
    if (result.ok || !result.url) return;
    const open = this.store.challenge(challengeId);
    if (!open || open.resolved_at || open.url === result.url) return;
    this.store.repointChallenge(challengeId, result.url);
    this.record({
      level: "info",
      profile: open.profile,
      type: "challenge.repointed",
      // Card G2c (rv16): origin and path only; a Google sign-in stop carries continue=<the page it came from>.
      msg: `the live view now opens where the sign-in stopped: ${withoutQuery(result.url)}`,
    });
    // And a view already open follows, rather than waiting to be reconnected.
    for (const listener of this.#repointListeners) {
      try {
        listener(open.profile, result.url);
      } catch {
        // One view's trouble is not the hand-over's.
      }
    }
  }

  #repointListeners = new Set<(profile: string, url: string) => void>();

  /**
   * Told when a challenge is pointed at another page, 3 October 2026: twice
   * that night a live view was already open on the login tab when the recipe
   * handed over in another, and it stayed where it was. Returns the
   * unsubscribe; a live view calls it when it stops.
   */
  onChallengeRepointed(listener: (profile: string, url: string) => void): () => void {
    this.#repointListeners.add(listener);
    return () => this.#repointListeners.delete(listener);
  }

  /** Profiles with a sign-in attempt running now, so a wall it re-detects cannot start another. */
  #signingIn = new Set<string>();

  /** Whether a sign-in attempt is running on this profile now: what a test waits on, rather than a guessed sleep. */
  signInRunning(profileId: string): boolean {
    return this.#signingIn.has(profileId);
  }

  #startSignIn(
    profile: ResolvedProfile & { sign_in: { recipe: string; params: Readonly<Record<string, string>> } },
    challenge: Challenge,
    handler: ChallengeHandler,
  ): Promise<SignInOutcome> {
    this.#signingIn.add(profile.id);
    const ended = this.#attemptSignIn(profile, challenge, handler).finally(() => this.#signingIn.delete(profile.id));
    void ended.catch(() => undefined);
    return ended;
  }

  /**
   * A rearmed attempt on a wall that is still open, 9 October 2026.
   *
   * The rearm (`signInAllowed`: the credentials file or the recipe changed) was
   * only ever consulted for a new challenge row, and a wall re-detected on the
   * same site takes the open row instead. So Substack's, with its password now
   * set, could not try again while the wall it was rearmed for stayed open.
   * Here a re-detection asks too, only when an attempt was already spent on
   * this lapse: an open wall with no record is not where a first attempt
   * starts. One per rearm, because the attempt writes its record again at once.
   */
  #retryRearmedSignIn(profileId: string, open: Challenge, pressed: boolean): void {
    if (this.#signingIn.has(profileId)) return;
    // Card V7: a first sign-in here has had no attempt yet, and the owner's press is what it waited for.
    // Card GS2: nor has one that waited for the hold.
    if (!this.store.signInAttempt(profileId) && !(pressed && this.#neverSignedInHere(profileId)) && !this.#holdCameFor(open)) return;
    // Before the rearm is consumed, so a missing handler does not spend it.
    const handler = handlerFor(open.handler);
    if (!handler) return;
    const profile = this.profile(profileId);
    if (!this.#signInWouldHelp(profile, open, pressed)) return;
    this.#startSignIn(profile as never, open, handler);
  }

  /**
   * Run the profile's sign-in recipe once, then hand what is left to a person.
   *
   * The record goes in first. Everything after it is allowed to fail.
   */
  async #attemptSignIn(
    profile: ResolvedProfile & { sign_in: { recipe: string; params: Readonly<Record<string, string>> } },
    challenge: Challenge,
    handler: ChallengeHandler,
  ): Promise<SignInOutcome> {
    // Card GS2. Asked of the recipes it is about alone: every other's record below is written in the same turn as the wall, before anything can fail.
    const needs = SIGN_IN_NEEDS_VALUES[profile.sign_in.recipe] !== undefined;
    const lacks = needs ? await this.signInLacks(profile.id) : [];
    if (needs) {
      // Card RV3: the values were read asynchronously, so what was true when this attempt was chosen may not be now. Nothing is recorded or counted for an attempt
      // that is not made: the owner may have signed in by hand meanwhile (the wall is resolved), or the hold may have moved to the other machine.
      const now = this.store.challenge(challenge.id);
      if (now?.resolved_at) return "worked";
      if (!this.#holdAllowsSignIn(profile.id, challenge.id)) return this.#signInLostTheHold(profile, challenge, handler);
    }
    if (lacks.length > 0) return this.#signInLacksValues(profile, challenge, handler, lacks);

    // Card LC5: read before this attempt's own record replaces it.
    const second = this.#nothingTyped(this.store.signInAttempt(profile.id));
    this.store.recordSignInAttempt(
      profile.id,
      this.#envMtime(),
      new Date(),
      this.#recipeIdentity(profile.sign_in.recipe),
    );
    this.record({
      level: "info",
      profile: profile.id,
      type: "challenge.sign_in_started",
      msg: `${profile.sign_in.recipe} is attempting a sign-in before asking you${second ? ", once more: the first attempt failed on the network with nothing typed" : ""}`,
    });
    // Card P3: counted for both nodes: in the hold document by the holder, in a standby's heartbeat for the holder to add. Card RV3b: for a recipe that asks the hold again
    // right before its first keystroke, this goes with that keystroke (nothing of an attempt that is not made is published), or, where the run ends without reaching it
    // (Chrome would not start, a page would not load), when the run is over, as it always was; the local event is taken back only where the hold went before any keystroke.
    const startedAt = Date.now();
    const countAcross = (): void => {
      if (!this.holds?.governs(profile.id)) return;
      this.store.appendStandbyUse(profile.id, SIGN_IN_KEY, startedAt);
      this.holds.urgent(profile.id);
    };
    if (!needs) countAcross();
    let counted = false;
    let gateWhy = "the hold went after it was chosen and before anything was typed, so nothing was typed";
    const beforeTyping = needs
      ? async (): Promise<boolean> => {
          // Directly: once more, and where the renewal was only late, one round of the holds first.
          if (!this.#holdAllowsSignIn(profile.id, challenge.id)) {
            await this.holds?.tick().catch(() => undefined);
            if (!this.#holdAllowsSignIn(profile.id, challenge.id)) return false;
          }
          if (!counted) {
            // The manager's ruling (24 December): the count goes in first and is confirmed in the hold document, within a bound, before the keystroke; where it can't be, nothing is typed.
            counted = true;
            if (this.holds?.governs(profile.id)) {
              this.store.appendStandbyUse(profile.id, SIGN_IN_KEY, startedAt);
              let timer: ReturnType<typeof setTimeout> | undefined;
              const confirmed = await Promise.race([
                this.holds.writeNow(profile.id).catch(() => false),
                new Promise<boolean>((resolve) => {
                  timer = setTimeout(() => resolve(false), this.#signInWriteWaitMs);
                }),
              ]).finally(() => clearTimeout(timer));
              if (!confirmed) {
                this.store.forgetStandbyUse(profile.id, SIGN_IN_KEY, startedAt);
                gateWhy = "the attempt could not be written in the hold document in time, so nothing was typed";
                return false;
              }
            }
          }
          return true;
        }
      : undefined;

    let worked = false;
    let lastResult: RefreshResult | null = null;
    let untyped = false;
    try {
      const { runRefresh } = await import("../recipes/run.ts");
      const run = await runRefresh(this, profile, this.#logger, {
        recipe: profile.sign_in.recipe,
        respondingTo: challenge.id,
        ...(beforeTyping ? { beforeTyping } : {}),
      });
      if (run.heldBack) {
        // Card RV3b: nothing was typed and nothing is published: the lapse's attempt and the day's count are given back, and the wall waits for the hold as at its raising.
        this.store.clearSignInAttempt(profile.id);
        this.record({ level: "info", profile: profile.id, type: "challenge.sign_in_refunded", msg: `${profile.sign_in.recipe} ended before its first keystroke (${gateWhy}); the day's attempt is given back (started at=${startedAt})` });
        return this.#signInLostTheHold(profile, challenge, handler, gateWhy);
      }
      worked = run.ok;
      lastResult = run.result;
      untyped = run.untyped === true;
    } catch (error) {
      this.store.noteSignInFailure(profile.id, (error as Error).message);
      this.record({
        level: "error",
        profile: profile.id,
        type: "challenge.sign_in_failed",
        msg: `the sign-in attempt could not run: ${(error as Error).message}`,
      });
    }

    if (needs && !counted) countAcross();

    if (worked) {
      // `finish` already resolved the open challenges on a successful run; this
      // is the other half of the same fact.
      this.store.clearSignInAttempt(profile.id);
      return "worked";
    }

    if (lastResult) this.noteHandover(challenge.id, lastResult);
    // Card P3c: it ended before the site was asked anything. The lapse's one attempt is spent as before (a changed .env re-arms it), and marked, so that
    // names that come another way (the owner's keys from another node, card NK1) re-arm it too.
    if (lastResult && !lastResult.ok && "step" in lastResult && lastResult.step === "secrets") {
      this.store.noteSignInFailure(profile.id, `${NAMES_MISSING}: ${lastResult.detail}`);
    }
    if (untyped && !second && lastResult && !lastResult.ok) this.store.noteSignInFailure(profile.id, `${NOTHING_TYPED}: ${lastResult.detail}`);
    const record = this.store.signInAttempt(profile.id);
    if (record?.outcome === "attempted") {
      this.store.noteSignInFailure(profile.id, "the attempt ended without saying why");
    }

    return this.#askThePerson(profile, challenge, handler);
  }

  /**
   * Card GS2: not started for want of a value. Nothing is counted for the day (no `sign_in_started`, nothing in the hold document); the lapse's record says
   * which names, so that their coming re-arms it (card P3c). Said once per wall and list of names, and the owner is asked once per wall.
   */
  async #signInLacksValues(profile: ResolvedProfile & { sign_in: { recipe: string } }, challenge: Challenge, handler: ChallengeHandler, lacks: readonly string[]): Promise<SignInOutcome> {
    const what = `${lacks.join(" and ")} ${lacks.length === 1 ? "has" : "have"} no value on this machine`;
    this.store.recordSignInAttempt(profile.id, this.#envMtime(), new Date(), this.#recipeIdentity(profile.sign_in.recipe));
    this.store.noteSignInFailure(profile.id, `${NAMES_MISSING}: ${what}, so ${profile.sign_in.recipe} did not start (no page opened, the day's attempt unspent)`);
    const msg = `${profile.sign_in.recipe} did not start: ${what}; no page was opened and the day's attempt is unspent`;
    // A wall that waited for the hold went to the owner when it came.
    const said = this.#signInWaitsSaid(challenge);
    if (!said.includes(msg)) this.record({ level: "warn", profile: profile.id, type: "challenge.sign_in_waits", msg });
    return said.length === 0 ? this.#askThePerson(profile, challenge, handler) : "nothing";
  }

  /**
   * And now the person, through the handler this challenge would have reached
   * had there been nothing to try. One path to the phone, not two.
   */
  async #askThePerson(profile: ResolvedProfile, challenge: Challenge, handler: ChallengeHandler): Promise<SignInOutcome> {
    const open = this.store.challenge(challenge.id) ?? challenge;
    const covered = this.#standbyCovered(profile.id);
    let returned = false;
    await handler
      .handle(open, {
        profile,
        cdp: this.#supervisors.get(profile.id)?.cdp ?? null,
        notifier: this.#notifier,
        store: this.store,
        dashboardUrl: this.#config.daemon.dashboard_url,
        operatorWatching: this.hasLiveView(profile.id),
        standbyCovered: covered,
        ...this.#askQuiet(),
        record: (event) => this.record({ ...event, profile: profile.id }),
        resolve: (resolution) => {
          this.resolveChallengeAs(open.id, resolution);
        },
      })
      .then(() => void (returned = true))
      .catch((error: unknown) => {
        this.record({
          level: "error",
          profile: profile.id,
          type: "challenge.handler_failed",
          msg: `${open.handler}: ${(error as Error).message}`,
        });
      });
    // Asked only where the handler returned and a standby did not keep it silent again.
    return returned && !covered ? "asked" : "nothing";
  }

  /**
   * Profiles this daemon stopped to give the memory back, M21.
   *
   * Membership is what makes `sleeping` different from `stopped` on the card,
   * and it is the daemon's own record rather than something read off the
   * supervisor — the supervisor cannot know *why* it is not running.
   */
  #sleeping = new Set<string>();

  /**
   * One wake per profile, however many callers arrive at once.
   *
   * `supervisor.start()` returns immediately when the state is already
   * `starting`, which is right for it and wrong for a caller that is about to
   * use `browser`: the second request through would carry on with an undefined
   * browser while Chrome was still coming up. So the waiting happens here, and
   * everyone who asks while one is in flight waits on the same promise.
   */
  #waking = new Map<string, Promise<boolean>>();

  /**
   * Look at the shape of a profile's cookies and remember it, M21.
   *
   * **Cheap and read-only**: it opens nothing, navigates nowhere, touches no
   * page. It asks the running browser what cookies it holds on the profile's
   * own domains and records how many there are and how many go when Chrome
   * does. **No value outlives the call** — `shapeOf` returns facts rather than
   * cookies, so a caller cannot keep one either, and what reaches the store is
   * two integers.
   *
   * Null when the profile is not running, and it does not wake one: waking a
   * profile to ask whether it may sleep is a strange way to save memory.
   */
  /**
   * Has this profile's browser loaded a page since it started, M21?
   *
   * The whole question the cookie reading turns on. A navigation recorded
   * before the current Chrome started belongs to the previous one and says
   * nothing about this jar.
   */
  navigatedSinceStart(profileId: string): boolean {
    const startedAt = this.#supervisors.get(profileId)?.startedAt;
    if (startedAt === null || startedAt === undefined) return false;
    const last = this.#lastNavigationAt.get(profileId);
    return last !== undefined && last >= startedAt;
  }

  async readCookieShape(profileId: string): Promise<CookieShape | null> {
    const profile = this.profile(profileId);
    const browser = this.#supervisors.get(profileId)?.browser;
    if (!profile || !browser || !browser.isConnected()) return null;

    const context = browser.contexts()[0];
    if (!context) return null;

    const navigated = this.navigatedSinceStart(profileId);
    const cookies = await context.cookies().catch(() => []);
    const shape = shapeOf(
      cookies,
      profile.class === "subs" ? claimedDomains(profile) : [],
      new Date(),
      navigated,
    );
    this.store.recordSleepCheck(profileId, shape);
    this.record({
      level: "info",
      profile: profileId,
      type: "profile.cookies_read",
      // The circumstance is half the reading. A zero taken before the browser
      // had been anywhere is not the same fact as a zero taken after.
      msg:
        `${shape.total} cookies on its own sites, ${shape.session} of which go when Chrome does` +
        (navigated ? "" : " — but this browser has not loaded a page yet, so the count is not yet meaningful"),
    });
    /**
     * The fresh reading is about **counts**, and it carries the verification
     * forward rather than dropping it.
     *
     * This returned `verified_at: null`, and that one word was the whole of
     * M21's value for the owner's memory constraint. `maySleep` puts
     * `verified_at` above the jar deliberately and in both directions — the
     * experiment outranks a guess about which cookie holds the sign-in — but
     * the card reads the *stored* shape and the sleep route and the idle timer
     * both read *this* one, so the rule was right and two of its three callers
     * could not see the fact it turns on.
     *
     * What that looked like on 16 September, with the machine at 1.8 GB of swap
     * in use: seven profiles showing `verified` on their cards, every one
     * answering `409 stays_up / session_cookies` to the sleep route, and no
     * profile in the daemon's whole history having ever slept by timer. The
     * verification was in the store the entire time — `recordSleepCheck`'s
     * upsert never touched that column — and nothing read it back.
     *
     * Read from the store rather than kept from before the write, so there is
     * one source for this fact and it is the one the card uses.
     */
    return {
      checked_at: shape.checked_at,
      total: shape.total,
      session: shape.session,
      verified_at: this.store.sleepCheck(profileId)?.verified_at ?? null,
      after_navigation: navigated,
      // Read from the store like `verified_at`, for the same reason: the card
      // judges the stored shape and the route and the timer judge this one.
      keepalive_result: this.store.keepalive(profileId).last_result,
    };
  }

  /**
   * Put a profile to sleep: stop the Chrome, keep the session on disk.
   *
   * **Keeps what is on disk, which is not everything.** Measured on
   * 15 September 2026: a persistent cookie survives a sleep and a wake, and a
   * **session cookie does not** — it lives in memory and goes when Chrome does,
   * exactly as it would if the owner quit their own browser. A subscription
   * that holds its sign-in in a session cookie would be signed out by sleeping.
   *
   * That is a constraint on which profiles may ever sleep rather than a bug to
   * fix, and it wants deciding before an idle timer starts doing this on its
   * own. See `start-on-demand.e2e.test.ts`, which asserts both halves.
   */
  async sleepProfile(profileId: string, reason = "idle"): Promise<void> {
    const supervisor = this.#supervisors.get(profileId);
    if (!supervisor || supervisor.state === "stopped") return;
    this.#sleeping.add(profileId);
    // Whoever wanted this Chrome wanted *that* Chrome. The next one is judged
    // on its own, or the grace rule could never apply twice to one profile.
    this.#wokenFor.delete(profileId);
    this.#lookedAtSince.delete(profileId);
    // And on disk, so a restart does not hand the memory straight back. See
    // migration 018 and `restoreSleeping`.
    this.store.markSleeping(profileId, reason);
    this.store.increment(profileId, "sleeps_today");
    await supervisor.stop().catch(() => undefined);
    this.record({
      level: "info",
      profile: profileId,
      type: "profile.slept",
      msg: `stopped to give the memory back (${reason}); the session is kept and the next request wakes it`,
    });
  }

  /**
   * Why this profile must not be put to sleep right now, or null, M21.
   *
   * Separate from `maySleep`, and the difference is the whole point: that one
   * answers "is sleeping ever safe for this profile", a standing fact about
   * cookies and the owner's wishes. This one answers "is now a bad moment",
   * which is about work in flight and nothing else. A profile can be perfectly
   * safe to sleep and still be halfway through serving a request.
   *
   * Three things, all of them the daemon's own knowledge:
   * a granted session (somebody is driving that browser through CDP), work the
   * daemon started and has not finished, and an open challenge — a wall the
   * owner may be standing in front of in the live view, which stopping the
   * browser would take away from them mid-sign-in. A challenge whose handler
   * only notified holds for NOTIFY_HOLDS_MS from its detection, not for its day.
   */
  busyForSleep(profileId: string, now = Date.now()): string | null {
    const sessions = this.activeSessions(profileId);
    if (sessions > 0) return `${sessions} granted session(s) on ${profileId}`;
    /**
     * An open live view is in here, M24, and it took a wrong turn to notice.
     *
     * `liveViewAttached` begins an activity line — "live view · wired" — and
     * ends it on detach, so "somebody is watching this screen" is already one
     * of the things this refuses on. I had written a second counter for it
     * before checking, which would have been a parallel answer to a question
     * that already had one; the M19 lesson in `ProfileFacts.enabled` is that a
     * fact assembled in two places drifts, and the drift shows up as a
     * permission that silently is not there.
     */
    const running = this.activity.lines(profileId);
    if (running.length > 0) return `${running[0]!.label} is running on ${profileId}`;
    const holding = this.store
      .openChallenges(profileId)
      .some((challenge) => challenge.handler !== "notify" || now - Date.parse(challenge.detected_at) < NOTIFY_HOLDS_MS);
    if (holding) {
      return `a challenge is open on ${profileId}; stopping the browser would take it away mid-answer`;
    }
    return null;
  }

  /**
   * Stop the profile because the owner said so, M21.
   *
   * Distinct from `sleepProfile`, which stops the same Chrome for the opposite
   * reason. Sleeping is the daemon economising and the next request undoes it;
   * stopping is an instruction, and a consumer request arriving afterwards is
   * not permission to undo it. Before sleeping existed there was nothing to
   * confuse: nothing started a profile behind the owner's back. `ensureAwake`
   * is that something, and this is the flag that keeps it honest.
   *
   * In the store since 12 October 2026 (migration 029). It was in memory on
   * purpose, because a restart then started every enabled profile anyway; the
   * boot plan changed that, and a restart forgot the Stop and left the profile
   * merely sleeping, which any request wakes. Start, Restart, Reset and a
   * finished hand-off clear it, through `clearOperatorStop`.
   */
  async stopProfileForOperator(profileId: string): Promise<void> {
    this.#stoppedByOperator.add(profileId);
    this.store.markOperatorStop(profileId);
    this.#wokenFor.delete(profileId);
    this.#lookedAtSince.delete(profileId);
    // A sleeping profile has nothing running; its sleep is replaced by the Stop.
    this.#wake(profileId);
    const supervisor = this.#supervisors.get(profileId);
    if (supervisor && supervisor.state !== "stopped") await supervisor.stop().catch(() => undefined);
  }

  /** The owner started it again, so the daemon may too. */
  clearOperatorStop(profileId: string): void {
    this.#stoppedByOperator.delete(profileId);
    this.store.clearOperatorStop(profileId);
  }

  /** Did the owner stop this profile by hand? */
  stoppedByOperator(profileId: string): boolean {
    return this.#stoppedByOperator.has(profileId);
  }

  /**
   * When this profile was last doing something that counts, M21.
   *
   * The idle timer's whole input, so what counts is the design and not a
   * detail. Four things:
   *
   * - a navigation, which is every consumer request, recipe run, keep-alive and
   *   granted-session page load, counted in one place by `recordNavigation`.
   *   **The daemon's own idle page is not one** — `navigation-watch.ts` already
   *   refuses it as `daemon_idle_page`, which is why this can lean on
   *   navigations at all. A profile whose only traffic is the daemon telling
   *   itself the profile is idle has been idle the whole time.
   * - a live view being open on it, which is the owner looking.
   * - a granted session closing, because a session that held the browser for an
   *   hour without navigating still means somebody was using it, and the clock
   *   should start when they let go rather than before they started.
   * - the profile starting, so a freshly woken profile is not instantly idle
   *   again on the strength of a clock from before it was asleep.
   *
   * Null when none of those has happened this run, which the caller reads as
   * "no evidence of use", not as "idle since the beginning of time".
   */
  lastActiveAt(profileId: string): number | null {
    const times = [
      this.#lastNavigationAt.get(profileId),
      this.#lastActivityAt.get(profileId),
      this.#liveViewSeen.get(profileId),
      this.#supervisors.get(profileId)?.startedAt ?? undefined,
    ].filter((at): at is number => at !== undefined);
    return times.length === 0 ? null : Math.max(...times);
  }

  /**
   * Is this the first keep-alive since this Chrome started, M21?
   *
   * The condition on a sleep verification. A marker found on the **first** read
   * after a start proves the session came back from a dead process; a marker
   * found on the third proves only that it was there at some point since, and
   * anything in between — a sign-in recipe, the owner in the live view —
   * could have re-established it. Two readings that look identical and mean
   * different things, which is the distinction this area keeps losing.
   */
  firstKeepaliveOfThisChrome(profileId: string): boolean {
    const startedAt = this.#supervisors.get(profileId)?.startedAt;
    if (startedAt === null || startedAt === undefined) return false;
    const last = this.#lastKeepaliveAt.get(profileId);
    return last === undefined || last < startedAt;
  }

  /** A keep-alive visit has happened; see `firstKeepaliveOfThisChrome`. */
  noteKeepalive(profileId: string, at = Date.now()): void {
    this.#lastKeepaliveAt.set(profileId, at);
  }

  /** What this profile's Chrome started after: a stop, a crash, or nothing. */
  startedAfter(profileId: string): "stop" | "crash" | "first start" {
    return this.#supervisors.get(profileId)?.startedAfter ?? "first start";
  }

  /**
   * Something used this profile that was not a navigation; see `lastActiveAt`.
   * Today that is a granted session letting go.
   */
  noteActivity(profileId: string, at = Date.now()): void {
    this.#lastActivityAt.set(profileId, at);
  }

  /** No longer asleep, in memory and on disk together. */
  #wake(profileId: string): void {
    if (!this.#sleeping.delete(profileId)) return;
    this.store.clearSleeping(profileId);
  }

  /**
   * Put back the sleeping set a previous daemon left behind, M21.
   *
   * Called at boot before anything launches. A profile restored here is
   * registered and marked sleeping and **not started**: the memory the owner
   * gave back stays given back until a request, a recipe or its keep-alive tick
   * asks for it. On 15 September a restart relaunched three profiles the
   * owner had slept minutes earlier, which is the whole argument for this
   * living in the store rather than in memory.
   *
   * A profile that is no longer in the config, or has since been disabled, is
   * dropped rather than carried: sleeping is a state of a running profile.
   */
  restoreSleeping(): string[] {
    const restored: string[] = [];
    for (const row of this.store.sleepingProfiles()) {
      const profile = this.profile(row.profile);
      if (!profile?.enabled || this.#stoppedByOperator.has(row.profile)) {
        this.store.clearSleeping(row.profile);
        continue;
      }
      this.#sleeping.add(row.profile);
      restored.push(row.profile);
      this.record({
        level: "info",
        profile: row.profile,
        type: "profile.slept",
        msg: `still asleep from ${row.since} (${row.reason}); not launched, and the next request wakes it`,
      });
    }
    return restored;
  }

  /** The boot launch loop is done; absences mean "stopped" from here on. */
  markBooted(): void {
    this.#booted = true;
  }

  /**
   * Record who wanted this Chrome up, M21's grace rule.
   *
   * **Never downgrades.** A profile started by the boot loop and then asked for
   * by a consumer is in use, and a later keep-alive tick on the same Chrome
   * does not make it idle again — the ordering is `boot` < `keepalive` <
   * `request`, and only a new Chrome resets it.
   */
  noteWake(profileId: string, reason: WakeReason): void {
    const rank: Record<WakeReason, number> = { boot: 0, look: 1, keepalive: 2, request: 3 };
    const current = this.#wokenFor.get(profileId);
    if (current !== undefined && rank[current] >= rank[reason]) return;
    this.#wokenFor.set(profileId, reason);
    /**
     * When the looking started, for the third clause of the grace.
     *
     * Stamped here rather than at the live view, because this is where the
     * reason becomes true — and a profile already up for `boot` that somebody
     * then looks at upgrades to `look`, which is the moment that matters.
     */
    if (reason === "look") this.#lookedAtSince.set(profileId, Date.now());
  }

  /** Why this profile's Chrome is up, or null when nothing has said. */
  wokenFor(profileId: string): WakeReason | null {
    return this.#wokenFor.get(profileId) ?? null;
  }

  /**
   * Is this Chrome up only because the daemon put it there, M21?
   *
   * True for a profile the boot loop started or the keep-alive woke, with
   * nothing having asked for it since. That is the state the grace rule is
   * about: memory held for the daemon's own convenience, which on a 3h window
   * and a restart every few minutes is held for ever.
   */
  upForItsOwnReasons(profileId: string): boolean {
    const reason = this.#wokenFor.get(profileId);
    return reason === "boot" || reason === "keepalive";
  }

  /**
   * Woken to be looked at, and nothing happened, M25.
   *
   * The grace rule's own precondition, stated exactly: a Chrome that is up
   * because somebody opened a view on it, where no keep-alive ran, no consumer
   * asked for anything, and nothing navigated anywhere. Three clauses from
   * three different places, none of them re-deriving another:
   *
   *   1. the wake said `look` — the intent, recorded where every waker passes;
   *   2. nothing upgraded it — carried by the ranking, so there is nothing to
   *      check here: a keep-alive or a request would have moved it off `look`;
   *   3. nothing navigated since the looking started — `#lastNavigationAt`,
   *      which `recordNavigation` keeps at the one place a navigation is
   *      counted, whoever caused it.
   *
   * **A navigation is not a wake**, which is why clause 3 cannot be folded into
   * the vocabulary. Drive the view to a real site and nothing calls `noteWake`:
   * the reason stays `look` while the profile has just been somewhere and has
   * cookies settling, which is the state M21's blind-reading work exists to
   * protect. And clause 3 is already correct without further thought, because
   * `navigation-watch.ts` excludes the daemon's own idle page from counting —
   * so "navigated" already means "went somewhere real", consistently with
   * `LiveView.#isIdle`.
   */
  lookedAtAndNothingHappened(profileId: string): boolean {
    if (this.#wokenFor.get(profileId) !== "look") return false;
    const since = this.#lookedAtSince.get(profileId);
    if (since === undefined) return false;
    return (this.#lastNavigationAt.get(profileId) ?? 0) < since;
  }

  /**
   * Registered, watched, scheduled — and not started, M21.
   *
   * The boot counterpart of `sleepProfile`, for a profile whose verdict already
   * allows sleep and which has an idle window: starting it so the idle timer
   * can stop it again ten minutes later is a Chrome's worth of memory and two
   * process lifetimes spent to arrive where it began. The first request or
   * keep-alive tick starts it, in the 0.6 seconds measured under a real
   * consumer request on 15 September.
   *
   * Deliberately not `sleepProfile`: there is no supervisor to stop, no
   * `sleeps_today` to count — nothing was given back, because nothing was
   * taken — and the event says which of the two this was.
   */
  restAtBoot(profileId: string, detail: string): void {
    this.#sleeping.add(profileId);
    this.store.markSleeping(profileId, "not started; it was already safe to sleep");
    this.record({
      level: "info",
      profile: profileId,
      type: "profile.slept",
      msg: `not started at boot: ${detail}; the first request or keep-alive starts it`,
    });
  }

  /** The port the daemon is listening on; see `isIdlePageUrl`. */
  get port(): number {
    return this.#port;
  }

  /** Is this profile asleep rather than stopped? */
  isSleeping(profileId: string): boolean {
    return this.#sleeping.has(profileId) && this.#supervisors.get(profileId)?.state !== "running";
  }

  /**
   * Make sure a profile is running, starting it if it is asleep, M21.
   *
   * Returns false rather than throwing when it cannot: a profile the owner
   * disabled, one with no supervisor attached, or a start that did not come up
   * inside the budget. The caller then says what it would have said before.
   *
   * **Every caller waits on one start.** A profile that is already running
   * returns immediately and costs nothing, which is the common case and the
   * reason this can sit in front of every route without being felt.
   */
  async ensureAwake(
    profileId: string,
    timeoutMs = WAKE_TIMEOUT_MS,
    /**
     * Who wants it. The keep-alive says so about itself; everything else is a
     * request, because everything else is somebody asking for something.
     * Recorded at the one place every waker already passes through, rather
     * than at each caller, so a new caller cannot forget to say.
     */
    reason: WakeReason = "request",
  ): Promise<boolean> {
    const profile = this.profile(profileId);
    if (!profile?.enabled) return false;

    /**
     * Handed off, 9 October 2026: the owner's own Chrome holds the profile
     * directory, and a second Chrome on one directory is how a profile gets
     * corrupted. The 409 on Start, Restart, Keep-alive now and Sign in did not
     * cover a wake, so opening the live view started one. No spawn, no wake
     * noted; the caller says HANDED_OFF_REASON.
     */
    if (this.handoff(profileId)) return false;
    this.noteWake(profileId, reason);

    /**
     * The owner's Stop is an instruction, M21.
     *
     * Sleeping and stopping both leave a Chrome not running, and this is the
     * one place that difference has teeth: a consumer request wakes the first
     * and must not touch the second. The caller is told the profile is
     * unavailable, which is exactly what it was told before sleeping existed.
     */
    if (this.#stoppedByOperator.has(profileId)) return false;

    const supervisor = this.#supervisors.get(profileId);
    if (!supervisor) return false;
    if (awake(supervisor)) {
      // Awake and in use is not asleep, whatever it was a moment ago.
      this.#wake(profileId);
      return true;
    }

    const already = this.#waking.get(profileId);
    if (already) return already;

    const wake = (async () => {
      /**
       * Measured here, M21, which is where the consumer feels it.
       *
       * Not from `supervisor.start()` resolving and not from the process
       * appearing: from the moment a caller asked to the moment this function
       * hands back a browser they can use. That is the number that decides
       * whether sleeping is worth its cost, so it is the number the card shows.
       */
      const askedAt = Date.now();
      this.record({
        level: "info",
        profile: profileId,
        type: "profile.waking",
        msg: "a request needs this profile; starting it",
      });
      const woken = (ok: boolean): boolean => {
        const tookMs = Date.now() - askedAt;
        this.store.increment(profileId, ok ? "wakes_today" : "wake_failures_today");
        this.record({
          level: ok ? "info" : "warn",
          profile: profileId,
          type: "profile.woken",
          msg: ok
            ? `awake and usable ${(tookMs / 1000).toFixed(1)}s after the request arrived`
            : `still not usable ${(tookMs / 1000).toFixed(1)}s after the request arrived`,
        });
        return ok;
      };
      try {
        await this.startProfileChrome(profileId);
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (awake(supervisor)) {
            this.#wake(profileId);
            return woken(true);
          }
          if (supervisor.state === "crashed") return woken(false);
          await new Promise((r) => setTimeout(r, 100).unref?.());
        }
        return woken(false);
      } catch (error) {
        this.record({
          level: "error",
          profile: profileId,
          type: "profile.wake_failed",
          msg: (error as Error).message,
        });
        return false;
      } finally {
        this.#waking.delete(profileId);
      }
    })();

    this.#waking.set(profileId, wake);
    return wake;
  }

  /** Card WL1: the owner's look at a seat's check or long-run stop, here, recorded for the hold document (a record exists only for a look that happened). */
  #noteSeatClearing(site: string, wall: string, since: string | undefined): void {
    const identity = (SEAT_IDENTITY as Record<string, string | undefined>)[site];
    const detectedAt = since ? Date.parse(since) : NaN;
    if (!identity || !Number.isFinite(detectedAt)) return;
    this.store.noteWallClearing({ identity, metOn: "", wall, detectedAt, at: Date.now(), how: "look", by: this.config.node });
  }

  resolveChallengeAs(id: string, resolution: Resolution, detail?: string, options: { recheckSites?: boolean; record?: "look" } = {}): Challenge | null {
    // A wall that has been answered starts counting again from nothing: the
    // next one is a new event, not a continuation of this one.
    this.#wallRepeats.delete(id);
    this.#parked.delete(id);

    const resolved = this.store.resolveChallenge(id, resolution);
    if (!resolved) return null;
    // Card WR1: a wall closed (a look, a page through, a sign-in) releases the check the gate put off, once, and only that time.
    if (isInterstitial(resolved.kind) && !resolved.copied_from) {
      releaseCheckAfterLook(this, resolved.profile, Date.now());
      releaseVisitsAfterLook(this, resolved, Date.now());
    }

    if (options.record && resolved.copied_from && resolved.kind !== "login") {
      const site = registrableOf(resolved.url ?? "");
      const detectedAt = Date.parse(resolved.detected_at);
      if (Number.isFinite(detectedAt)) {
        this.store.noteWallClearing({ identity: resolved.profile, metOn: resolved.copied_from, wall: site ? `domain:${site}` : "profile", detectedAt, at: Date.now(), how: options.record, by: this.config.node });
      }
    }

    /**
     * M20: the owner dealt with it themselves, so autonomous sign-in may try
     * again on the next lapse.
     *
     * `human` only. **Abandonment deliberately does not clear it** — the timer
     * giving up after a day is not the owner acting, and treating it as one
     * would hand back an attempt nobody authorised. `auto` does not clear it
     * either: a clean navigation says the wall is gone, not that the credential
     * problem behind a failed sign-in was fixed.
     */
    if (resolution === "human") {
      this.store.clearSignInAttempt(resolved.profile);
      // Card V7: the owner says the owner signed in here. Not for a place added from the page (26 December 2026): there a card closed by hand says nothing
      // about the sign-in; a look that says ok does, or the person's own word on the place's row (src/places/daemon.ts).
      const closed = this.profile(resolved.profile);
      if (resolved.kind === "login" && !(closed?.class === "subs" && closed.place)) this.store.noteFirstSignIn(resolved.profile, "worked");
    }

    /**
     * A Google sign-in clears every site under it, M22.
     *
     * The other half of the one-challenge rule. One row was raised for the
     * shared session, so one resolution has to answer for every site the lapse
     * signed out — otherwise each of them sits on a stale `login_required`
     * until its own interval comes round, which for a 5d site is five days of
     * the card saying "signed out" about a session that is back.
     *
     * Only the sites that actually found the wall. A site that has not visited
     * since the lapse has nothing to re-check: it will visit on its own
     * schedule and find the session working, which is the answer anyway.
     */
    // Card GS1: a good check of the profile's own closing the card says nothing of the sites that found a wall: each is looked at on its own schedule.
    if (options.recheckSites !== false) this.#clearSitesAfterGoogleSignIn(resolved);

    this.record({
      level: "info",
      profile: resolved.profile,
      type: "challenge.resolved",
      msg: `${id} resolved ${resolution} after ${resolved.resolve_seconds}s${detail ? `: ${detail}` : ""}`,
    });
    return resolved;
  }

  /**
   * Re-schedule every site this profile's lapse had signed out.
   *
   * Scoped three ways, because each of them is a way this could clear
   * something it has no business clearing: the profile must sign in through
   * Google, the challenge must have been raised on a Google account host (which
   * is the only place the lapse rule raises one), and the site must be sitting
   * on `login_required`. A `captcha` on one of the sites, resolved, touches
   * nothing here.
   */
  #clearSitesAfterGoogleSignIn(resolved: Challenge): void {
    const profile = this.profile(resolved.profile);
    if (!profile || profile.class !== "subs" || profile.login !== "google") return;
    if (resolved.kind !== "login") return;
    try {
      if (!isGoogleAccountHost(new URL(resolved.url).hostname)) return;
    } catch {
      return;
    }

    const cleared: string[] = [];
    for (const state of this.store.siteKeepalives(resolved.profile)) {
      if (state.last_result !== "login_required") continue;
      // Due now rather than marked `ok`. The sign-in is evidence about the
      // Google session; whether each site accepts it is a thing only that
      // site's own visit can say, and saying `ok` here would be the profile
      // answering a question that belongs to the site.
      this.store.setSiteKeepalive({ ...state, next_at: new Date().toISOString() });
      cleared.push(state.site);
    }
    if (cleared.length === 0) return;

    this.record({
      level: "info",
      profile: resolved.profile,
      type: "keepalive.scheduled",
      msg:
        `the Google session was signed in again, so ${cleared.join(", ")} ` +
        `${cleared.length === 1 ? "is" : "are"} due now rather than waiting out ` +
        "an interval on a session that is back",
    });
  }

  /**
   * The open challenge that is already about this wall, if there is one.
   *
   * Same kind, same site. Named rather than inlined because two callers need
   * exactly the same answer: `raiseChallenge`, to avoid a second row, and
   * `recordInterstitial`, to avoid counting one wall twice.
   */
  /**
   * Card SC1 (23 December 2026): a login page the owner passes on the way is not a second wall.
   *
   * Three times that day on linuxbox, a step inside the owner's own take-over left a card behind: LinkedIn's "sign in with Google" box raised a
   * second `login` card for accounts.google.com while the first was open and the owner was signing in; the first closed with the sign-in, and the second
   * stayed (wired and newyorker did the same with id.condenast.com). A card on another site is "the same wall" for no rule above, and it was found by
   * the navigation watch, which cannot know a person is at the keyboard. Registry knows: a live view open on the profile, or a hand-off running, or the owner's
   * view seen in the last two minutes. While the owner is, and a `login` card of the profile is open, another `login` page is part of the owner's sign-in, and the open
   * card answers for it. Only `login` pages and only `login` cards: a captcha or a block raised in a take-over is a new thing, and a profile with no
   * card open raises one as before.
   */
  #signingInHere(input: { profile: string; kind: ChallengeKind; url: string; during?: DetectedDuring }): Challenge | undefined {
    if (input.kind !== "login" || input.during === "rehearsal") return undefined;
    const present = this.hasLiveView(input.profile) || this.handoff(input.profile) !== undefined || this.liveViewSeenWithin(input.profile, HUMAN_WINDOW_MS);
    if (!present) return undefined;
    const open = this.store.openChallenges(input.profile).find((row) => row.kind === "login" && row.detected_during !== "rehearsal");
    if (!open) return undefined;
    this.record({
      level: "info",
      profile: input.profile,
      type: "challenge.login_folded",
      msg: `a login page (${registrableOf(input.url) ?? "unknown host"}) while the owner is signing in: ${open.id} answers for it; no second card`,
    });
    return open;
  }

  /**
   * Card SC1: proof that the profile is signed in closes every `login` card of it that was raised before the proof, not only the one it was opened for.
   *
   * `auto`, with the proof named: nothing is closed in the owner's name here. Only `login` cards: a captcha or a block is never closed by it. `before` is when
   * the evidence was gathered (the visit's start), so a card raised since, by something that saw a page after the proof, stays. Returns the ids closed.
   */
  closeLoginCardsAfterProof(profile: string, proof: string, before: number = Date.now()): string[] {
    const closed: string[] = [];
    for (const open of this.store.openChallenges(profile)) {
      if (open.kind !== "login") continue;
      const raised = Date.parse(open.detected_at);
      if (Number.isFinite(raised) && raised > before) continue;
      if (this.resolveChallengeAs(open.id, "auto", `signed in: ${proof}`, { recheckSites: false })) closed.push(open.id);
    }
    return closed;
  }

  openWallFor(profile: string, kind: ChallengeKind, url: string): Challenge | undefined {
    return this.store
      .openChallenges(profile)
      .find((open) => open.kind === kind && (open.url === url || sameSite(open.url, url)));
  }

  /**
   * The next navigation to this URL is us going back to look, not us walking
   * into something, M22.
   *
   * On 16 September the owner opened the live view on `anon`'s Condé Nast
   * captcha. The challenge's tab was gone, so the live view navigated back to
   * the challenge URL — deliberately, because showing them the wall is the
   * whole purpose of opening that view. The navigation watch saw a captcha
   * page, recorded an interstitial, and three of those in half an hour tripped
   * the breaker: **`anon` was reset and rested for three hours because somebody
   * looked at a wall they were trying to clear.** `anon` is the profile that
   * serves googlong, so the cost was every consumer request for three hours.
   *
   * `recordInterstitial` already has a `probe` flag for exactly this — "the
   * daemon checking on a wall it already knew about" — and its comment is
   * explicit that the caller is the one who knows which it was. The live view
   * knows. The watch, which is what actually sees the navigation, does not and
   * cannot. So the live view says so here, just before it navigates, and the
   * watch's sighting is read as the probe it is.
   *
   * Matched by registrable domain, not exact URL, for the reason
   * `openWallFor` is: a challenge page rewrites its own URL on every reload,
   * which is how tapesearch produced fifteen notifications in six minutes.
   *
   * Short-lived, because a standing exemption would be a hole: it covers the
   * page load this announces and nothing after it.
   */
  noteProbeNavigation(profileId: string, url: string, ttlMs = 30_000): void {
    this.#probeNavigations.set(profileId, { url, until: Date.now() + ttlMs });
  }

  /**
   * A read says what it is for just before it navigates, and withdraws it when it is done (30 October 2026).
   *
   * The navigation watch raises every wall it sees as "session": it sees a profile's navigations, not who made them.
   * fetch-page's own raise carries the read's `during`, but only for an interstitial or a login; run 43's Etix 403
   * ("unknown") was raised by the watch alone, so a make's read stood as "session" and the abandon sweep, which
   * acknowledges only a make's or an investigation's wall on anon, would have left it in the box for good. The caller
   * that knows announces, and the watch's "session" sighting of that page, or of where it redirected on the same
   * site, is read as the read's, as `noteProbeNavigation` does for a probe.
   */
  noteReadNavigation(profileId: string, url: string, during: DetectedDuring): () => void {
    const noted = { url, during };
    const reads = this.#readNavigations.get(profileId) ?? new Set();
    reads.add(noted);
    this.#readNavigations.set(profileId, reads);
    return () => {
      reads.delete(noted);
      if (reads.size === 0 && this.#readNavigations.get(profileId) === reads) this.#readNavigations.delete(profileId);
    };
  }

  /** Acknowledge a one-off read's wall on anon now, and say so; anything else is returned as it was. */
  #acknowledgeOneOff(challenge: Challenge): Challenge {
    if (!oneOffOnAnon(this, challenge)) return challenge;
    const at = new Date();
    this.store.acknowledgeChallenge(challenge.id, at);
    this.record({
      level: "info",
      profile: challenge.profile,
      type: "attention.acknowledged",
      msg: `challenge ${challenge.id} acknowledged by the daemon on raise: ${oneOffReason(challenge)} met it on anon, which nobody clears`,
    });
    return { ...challenge, acknowledged_at: at.toISOString() };
  }

  /**
   * A raise's `during`: its own, unless it is the watch's "session" for a page a read in flight announced — that page,
   * where it redirected on the same site, or the page an interstitial on another site says it will continue to.
   *
   * The last since 30 October 2026: run 48's first YouTube trailer search was sent to Google's
   * `/sorry/index?continue=https://www.youtube.com/results…`, on google.com, which matched no announced youtube.com read,
   * so the watch's rate_limit stood as "session" and sat in the box though the make had announced the search. Google's
   * /sorry is the one such page measured; its `continue` names the address it interrupted.
   */
  #duringOf(input: { profile: string; url: string; during?: DetectedDuring }): DetectedDuring {
    const during = input.during ?? "session";
    if (during !== "session") return during;
    const seen = [input.url, ...interruptedBy(input.url)];
    for (const noted of this.#readNavigations.get(input.profile) ?? []) {
      if (seen.some((url) => noted.url === url || sameSite(noted.url, url))) return noted.during;
    }
    return during;
  }

  /** Was this sighting the navigation a probe was announced for? */
  #announcedAsProbe(profileId: string, url: string): boolean {
    const noted = this.#probeNavigations.get(profileId);
    if (!noted) return false;
    if (noted.until < Date.now()) {
      this.#probeNavigations.delete(profileId);
      return false;
    }
    return noted.url === url || sameSite(noted.url, url);
  }

  recordInterstitial(input: {
    profile: string;
    kind: ChallengeKind;
    url: string;
    title?: string;
    reason: string;
    during?: DetectedDuring;
    sessionId?: string | null;
    /**
     * True when this sighting is the daemon checking on a wall it already knew
     * about, rather than running into one. Such a sighting raises nothing new
     * and does not feed the breaker.
     */
    probe?: boolean;
  }): { challenge: Challenge; tripped: boolean } {
    /**
     * A deliberate look at a wall we had already decided to back off from is
     * not a site telling us something new.
     *
     * The daemon refuses consumer requests for a walled site without
     * navigating, and lets one probe per window through to find out whether
     * the wall has gone. Those probes were feeding the breaker: four an hour
     * is two per rolling half hour against a breaker that trips at three, so a
     * standing wall sat permanently one below the threshold and left headroom
     * of exactly one for every other site on the profile. Nobody chose that; it
     * fell out of two numbers that had never been considered together.
     *
     * **Narrower than "any re-detection", deliberately.** The obvious rule —
     * one open challenge, one interstitial — would mean the breaker could no
     * longer trip on a single site at all, only on three different ones. Three
     * `/sorry/` pages from Google in ten minutes is a site telling us three
     * times that this address looks like a robot, and that is the case the
     * breaker was built for. What is not signal is us going back to look at a
     * wall we already know about, so that is what is excluded, and it is the
     * caller who knows which it was.
     */
    const challenge = this.raiseChallenge(input);

    let tripped = false;
    // Either the caller said so, or it announced the navigation beforehand.
    // The second exists because the caller that *knows* and the caller that
    // *sees* are different objects: the live view navigates, the watch reports.
    const probe = input.probe === true || this.#announcedAsProbe(input.profile, input.url);
    if (isInterstitial(input.kind) && !probe) {
      this.increment(input.profile, "interstitials_today");
      const breaker = this.breaker(input.profile);
      if (breaker.record() === "tripped") {
        tripped = true;
        const status = breaker.status();
        this.record({
          level: "warn",
          profile: input.profile,
          type: "policy.breaker_tripped",
          msg: `${breaker.config.trip_after} interstitials within ${breaker.config.within_minutes} minutes, open until ${status.until}`,
        });
        // Section 10: the trip notifies once. The interstitials that led to it
        // may not have, which is the point — the owner hears when a profile
        // has stopped working, not each time a site says no.
        void this.#noticeResting(input.profile);
      }
    }

    return { challenge, tripped };
  }

  #restingNotice(profile: string, minutes: number): Notification {
    const { trip_after, within_minutes } = this.breaker(profile).config;
    return {
      title: `onebrowser: ${profile} is resting`,
      body: `${trip_after} interstitials within ${within_minutes} minutes. Not asking again for ${minutes} minutes.`,
      // The dashboard, not the live view. A resting profile is something to
      // look at rather than drive, the Close breaker action is on the
      // dashboard, and the attention row there links to the live view for
      // anyone who does want to look.
      url: this.#config.daemon.dashboard_url,
    };
  }

  /** Card QM1: put off by quiet like the other notices. */
  async #noticeResting(profile: string): Promise<void> {
    if (this.quietUntil === null && this.quietPeers) await this.quietBeforeNotice();
    if (this.quietUntil !== null) {
      this.store.oweResting(profile);
      this.record({ level: "info", profile, type: "notify.skipped", msg: `${profile} is resting: quiet until ${this.quietUntil}; deferred until then` });
      return;
    }
    await this.notify(profile, this.#restingNotice(profile, this.breaker(profile).config.cooldown_minutes));
  }

  /** Close a breaker early, at the owner's request. */
  closeBreaker(profile: string, reason = "closed by the owner"): boolean {
    if (this.breaker(profile).close() !== "closed") return false;
    this.record({
      level: "info",
      profile,
      type: "policy.breaker_closed",
      msg: reason,
    });
    return true;
  }

  /**
   * Acknowledge an attention row. A challenge keeps its acknowledgement in the
   * store; a crash loop is runtime state, so it is remembered here against the
   * moment the loop started.
   */
  acknowledgeAttention(id: string): boolean {
    /**
     * The button that did nothing, M21.
     *
     * The engine row renders an Acknowledge like every other row with that
     * action, and this method had no branch for it, so pressing it answered
     * 404 and the row stayed. Found while adding the focus row, which would
     * have been the second dead button on this list.
     *
     * Against `broken_since`, like the crash loop: an engine that breaks again
     * after being fixed is a new row, not the one they read.
     */
    if (id === "bridge:lost") {
      if (!this.#bridgeLost) return false;
      this.#bridgeLost.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: "the bridge's lost identity acknowledged" });
      return true;
    }
    if (id.startsWith("holds:prefer:")) {
      const row = this.#preferRows.get(id.slice("holds:prefer:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the row on where things live, here and on ${id.slice("holds:prefer:".length)}, acknowledged` });
      return true;
    }
    if (id === "config:node_missing") {
      if (!this.#nodeMissing) return false;
      this.#nodeMissing.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: "the row on the missing node line acknowledged" });
      return true;
    }
    if (id === "program:signin:claude-code") {
      if (!this.#signInEnd) return false;
      this.#signInEnd.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: "the row on Claude Code's sign-in ending acknowledged" });
      return true;
    }
    if (id === "chrome:lost") {
      if (!this.#chromeLost) return false;
      this.#chromeLost.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: "the row on Chrome's lost sign-ins acknowledged" });
      return true;
    }
    if (id.startsWith("seat:signedout:")) {
      const row = this.#seatSignedOut.get(id.slice("seat:signedout:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the signed-out row for ${id.slice("seat:signedout:".length)} acknowledged` });
      return true;
    }
    if (id.startsWith("seat:reading:")) {
      const row = this.#seatReadings.get(id.slice("seat:reading:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the seat reading row for ${id.slice("seat:reading:".length)} acknowledged` });
      return true;
    }
    if (id.startsWith("seat:folder:")) {
      const row = this.#seatFolders.get(id.slice("seat:folder:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the seat folder row for ${id.slice("seat:folder:".length)} acknowledged` });
      return true;
    }
    if (id.startsWith("consumer:scope:")) {
      const row = this.#consumerScopes.get(id.slice("consumer:scope:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the scope row for the ${id.slice("consumer:scope:".length)} queue acknowledged` });
      return true;
    }
    if (id.startsWith("tabs:left:")) {
      const row = this.#tabsLeft.get(id.slice("tabs:left:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the tabs-left row for ${id.slice("tabs:left:".length)} acknowledged` });
      return true;
    }
    if (id.startsWith("seat:daily:")) {
      const row = this.#seatDaily.get(id.slice("seat:daily:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the daily test row for ${id.slice("seat:daily:".length)} acknowledged` });
      return true;
    }
    if (id.startsWith("seat:rows:")) {
      const row = this.#seatRows.get(id.slice("seat:rows:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the catalog rows note for ${id.slice("seat:rows:".length)} acknowledged` });
      return true;
    }
    if (id.startsWith("page:late:")) {
      const row = this.#pagesLate.get(id.slice("page:late:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the row for the ${id.slice("page:late:".length)} page being made here acknowledged` });
      return true;
    }
    if (id.startsWith("seat:levels:")) {
      const row = this.#seatLevels.get(id.slice("seat:levels:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the seat levels row for ${id.slice("seat:levels:".length)} acknowledged` });
      return true;
    }
    if (id.startsWith("seat:tools:")) {
      const row = this.#seatTools.get(id.slice("seat:tools:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the seat tools row for ${id.slice("seat:tools:".length)} acknowledged` });
      return true;
    }
    // Card r2: the owner back for a site whose research showed its limit; long runs there may start again.
    if (id.startsWith("seat:long:")) {
      const site = id.slice("seat:long:".length);
      // Card WL1: the stop's own time, before it goes, for the record the hold document carries (contract §11.6b): this is the owner's own look, here.
      const stoppedAt = this.store.seatLongStops().find((row) => row.site === site)?.stoppedAt;
      if (!this.store.clearSeatLongStop(site)) return false;
      this.#noteSeatClearing(site, SEAT_LONG_KEY, stoppedAt);
      this.record({ level: "info", type: "attention.acknowledged", msg: `the long-run stop for ${site} acknowledged; long runs there may start again` });
      return true;
    }
    // Front door card F3: the owner's own look at a web site that showed a check; placement may use the site again. The hold is
    // marked cleared, never deleted; nothing of ours calls this.
    if (id.startsWith("seat:challenge:")) {
      const site = id.slice("seat:challenge:".length);
      const heldAt = this.store.seatSiteHolds().find((hold) => hold.site === site && hold.kind === "challenge")?.heldAt;
      if (!this.store.clearSeatSiteHold(site, "challenge")) return false;
      this.#noteSeatClearing(site, "seat:challenge", heldAt);
      this.record({ level: "info", type: "attention.acknowledged", msg: `the check on ${site} acknowledged; placement may use it again` });
      return true;
    }
    if (id.startsWith("seat:restore:")) {
      const row = this.#seatRestores.get(id.slice("seat:restore:".length));
      if (!row) return false;
      row.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: `the seat restore row for ${id.slice("seat:restore:".length)} acknowledged` });
      return true;
    }
    if (id === "browse:device") {
      if (!this.#browseDeviceAbsent) return false;
      this.#browseDeviceAbsent.acknowledged = true;
      this.record({ level: "info", type: "attention.acknowledged", msg: "the browse route's missing browser acknowledged" });
      return true;
    }

    if (id.startsWith("engine:")) {
      const engine = id.slice("engine:".length);
      const health = this.store.allEngineHealth().find((row) => row.engine === engine);
      if (!health?.broken_since) return false;
      this.#acknowledgedEngines.set(engine, health.broken_since);
      this.record({
        level: "info",
        profile: engineFor(engine)?.profile ?? "anon",
        type: "attention.acknowledged",
        msg: `${engine} parse failures acknowledged`,
      });
      return true;
    }

    if (id.startsWith("focus:")) {
      const profile = id.slice("focus:".length);
      const [noisy] = this.store
        .focusReturnsSince(new Date(Date.now() - FOCUS_FIGHT_WINDOW_MS).toISOString())
        .filter((row) => row.profile === profile);
      if (!noisy) return false;
      this.#acknowledgedFocusFights.set(profile, noisy.last_at);
      this.record({
        level: "info",
        profile,
        type: "attention.acknowledged",
        msg: `focus guard returns on ${profile} acknowledged`,
      });
      return true;
    }

    if (id.startsWith("crashloop:")) {
      const profile = id.slice("crashloop:".length);
      const since = this.#crashLoopingSince.get(profile);
      if (!since) return false;
      this.#acknowledgedCrashLoops.set(profile, since);
      this.record({
        level: "info",
        profile,
        type: "attention.acknowledged",
        msg: "crash loop acknowledged",
      });
      return true;
    }

    const challenge = this.store.challenge(id);
    if (!challenge) return false;
    this.store.acknowledgeChallenge(id);
    // Card L1: the owner's own look, the only acknowledgement the wall ladder counts; the next request probes at once.
    this.store.noteOwnerLooked(id);
    // Card WR1: the check the wall's gate put off comes at the next tick, once.
    releaseCheckAfterLook(this, challenge.profile, Date.now());
    if (isInterstitial(challenge.kind) && !challenge.copied_from) releaseVisitsAfterLook(this, challenge, Date.now());
    this.record({
      level: "info",
      profile: challenge.profile,
      type: "attention.acknowledged",
      msg: `challenge ${id} acknowledged`,
    });
    return true;
  }

  /**
   * Section 6: consumer sessions only. A search or a keep-alive visit is the
   * daemon's own work and shows up as a navigation, not as somebody holding a
   * browser.
   */
  activeSessions(profile: string): number {
    return this.sessions.activeCount(profile);
  }

  get notifier(): Notifier {
    return this.#notifier;
  }

  setNotifier(notifier: Notifier): void {
    this.#notifier = notifier;
  }

  /** The owner's-Chrome runner, for a recipe's hand-off (bcpl-wsj, 3 November 2026); absent in tests and before main sets it. */
  #browse: BrowseRunner | null = null;
  setBrowse(runner: BrowseRunner): void {
    this.#browse = runner;
  }
  get browse(): BrowseRunner | null {
    return this.#browse;
  }

  /**
   * The notices still owed, asked for at every maintenance tick: those quiet mode held back, now that quiet has ended, and (card LC2) those whose own
   * send failed, each at its next time.
   *
   * Of quiet's at most one, because the rule everywhere else is one buzz per unanswered
   * thing: if three walls went up while the owner was working, they want to
   * be told there is something to deal with, not told three times. The rest
   * are dropped once it is sent rather than kept waiting, because the first
   * notification takes them to the dashboard where all three are listed.
   *
   * A notice is discarded, not sent, if its challenge has since
   * been resolved or acknowledged. That is the whole reason for deferring rather than queueing
   * a push: an hour later, some of them are no longer true. An abandoned wall's is not sent either, but its row stays: it is
   * what says the owner was never told (`declinedBefore`).
   *
   * Card LC2: a row goes only after its send, and a failed send leaves it with a later time (`NOTICE_WAITS_MS`). A send that timed out may have arrived,
   * and is tried again all the same: a rare second buzz costs less than a wall nobody hears of. One failed send ends the pass, since the next would meet
   * the same line. Returns the walls whose notice was sent.
   */
  async flushDeferredNotifications(now = Date.now()): Promise<string[]> {
    if (this.store.quietUntil()) return [];
    // Card QM1: a node back after a while reads first what was pressed elsewhere meanwhile.
    if (this.quietPeers && (this.store.deferredNotifications().length > 0 || this.store.quietResting().length > 0)) {
      await this.quietPeers.fresh(QUIET_NOTICE_AGE_MS, QUIET_VISIT_WAIT_MS);
      if (this.store.quietUntil()) return [];
    }

    const owed: Array<{ row: DeferredNotification; challenge: Challenge }> = [];
    // Card WL1 (contract multi-node §14): a node just started has not yet read the hold document of an identity another node may have held meanwhile, which
    // may say its wall is gone (the owner cleared it there); the notice waits for that read, for at most the time a seat waits for its own (GR1).
    const holdsUnread = (profile: string): boolean => now - this.#startedAt.getTime() < NOTICE_HOLD_READ_MS && this.holds?.decided(profile) === false;
    for (const row of this.store.deferredNotifications()) {
      const challenge = this.store.challenge(row.challenge_id);
      if (challenge?.resolution === "abandoned" && !challenge.acknowledged_at) continue;
      if (!challenge || challenge.resolved_at || challenge.acknowledged_at || !canBeCleared(challenge.kind)) this.store.clearDeferredNotification(row.challenge_id);
      else if (holdsUnread(challenge.profile)) continue;
      else {
        // Card ON1 (contract multi-node §11.6e): whose notice it is.
        const duty = this.#noticeDuty(challenge, now);
        if (duty.kind === "told") {
          this.store.clearDeferredNotification(challenge.id);
          this.store.noteNoticeTold(challenge.id, new Date(Math.min(duty.at, now)));
          this.record({ level: "info", profile: challenge.profile, type: "notify.told_elsewhere", msg: `${challenge.id}: the hold document says its notice was sent at ${new Date(duty.at).toISOString()}; not sent from here` });
        } else if (duty.kind === "send") owed.push({ row, challenge });
      }
    }

    const sent: string[] = [];
    const done = new Set<string>();
    // Card ON1: the profiles whose hold document is to say what was sent; written all at once after the pass, not one after the other (a silent line made each write wait).
    const written = new Set<string>();
    let failed = false;
    const held = owed.filter(({ row }) => !row.unsent);
    // Quiet's rows are one notice between them, so they wait for the time its last failed send set on any of them.
    const heldNotBefore = Math.max(0, ...held.map(({ row }) => (row.next_at ? Date.parse(row.next_at) : 0)));
    for (const { row, challenge } of [...held.slice(0, heldNotBefore <= now ? 1 : 0), ...owed.filter(({ row }) => row.unsent)]) {
      if (done.has(challenge.id)) continue;
      if (row.unsent) {
        if (row.next_at && Date.parse(row.next_at) > now) continue;
        // They are looking at it, or the daemon is trying it: the next tick asks again.
        if (this.hasLiveView(challenge.profile) || this.#signingIn.has(challenge.profile)) continue;
      }
      const notification = describeChallenge(challenge, liveViewUrl(this.#config.daemon.dashboard_url, challenge.profile, challenge.id));
      try {
        await this.#notifier.send(notification);
      } catch (error) {
        this.store.noteUnsentNotification(challenge.id, row.tries + 1, nextNoticeAt(row.tries + 1, now));
        // Said at the first failure only (the handler said an unsent one's): a line that stays down is not news every hour.
        if (row.tries === 0) this.#noticeFailed(challenge.profile, notification, error);
        failed = true;
        break;
      }
      // One buzz per action: walls of one profile raised minutes apart are one thing happening (`recentlyWarned`), so this notice stands for them too.
      const covered = row.unsent
        ? owed.filter((other) => other.row.unsent && other.challenge.profile === challenge.profile && Math.abs(Date.parse(other.challenge.detected_at) - Date.parse(challenge.detected_at)) < RECENT_WALL_MS)
        : held;
      for (const one of [{ challenge }, ...covered]) {
        done.add(one.challenge.id);
        this.store.clearDeferredNotification(one.challenge.id);
        // Card ON1: a notice that stands for several walls counts for each.
        this.store.noteNoticeTold(one.challenge.id, new Date(now));
      }
      sent.push(challenge.id);
      this.#noticeSent(challenge.profile, notification);
      this.record({
        level: "info",
        profile: challenge.profile,
        type: "notify.deferred_sent",
        msg: row.unsent
          ? `${challenge.id}: its notice went after ${row.tries} failed ${row.tries === 1 ? "send" : "sends"}; the wall is still open`
          : `quiet ended; ${challenge.id} was raised during it and is still open`,
      });
      // Card ON1: the document says that it was sent (the row went only after the send, as LC2 has it); a hold this node does not have writes nothing.
      for (const one of [challenge, ...covered.map((other) => other.challenge)]) written.add(one.profile);
    }
    // One failed send ended the pass, the resting notice's too; what was sent before it is written all the same.
    if (!failed) await this.#flushResting(now, held.length, sent.some((id) => held.some(({ challenge }) => challenge.id === id)), holdsUnread, written);
    await Promise.all([...written].map((profile) => this.holds?.writeNow(profile, { spaced: true }).catch(() => false)));
    return sent;
  }

  /**
   * Card ON1 (contract multi-node §11.6e): whether a notice this node owes is its to send. The holder of the identity sends, a copy it took in included. A machine without the hold
   * leaves a copy to the holder, and, for a wall it met itself (a `login` wall of its own, a standby's visit), looks at the living holder's document: it names the wall with `toldAt`
   * (the notice was sent: nothing more is owed), with `owedSince` only (the holder will send it), or not at all, or there is no living holder, or the document names no node that met it as
   * this one (an older build's, or a login wall that is not in it): this node sends, as before this card. Where holds do not govern the identity it sends.
   */
  #noticeDuty(challenge: Challenge, now: number): { kind: "send" } | { kind: "leave" } | { kind: "told"; at: number } {
    const holds = this.holds;
    const profile = challenge.profile;
    if (!holds || !holds.governs(profile) || holds.held(profile, now)) return { kind: "send" };
    if (challenge.copied_from) return { kind: "leave" };
    const doc = holds.livingHolderDocument(profile, now);
    if (!doc) return { kind: "send" };
    const site = registrableOf(challenge.url ?? "");
    const pause = doc.pauses[site ? `domain:${site}` : "profile"];
    if (!pause || pause.detectedAt !== Date.parse(challenge.detected_at) || pause.metOn !== this.#config.node) return { kind: "send" };
    if (pause.toldAt !== undefined && pause.toldAt > 0) return { kind: "told", at: pause.toldAt };
    return pause.owedSince !== undefined && pause.owedSince > 0 ? { kind: "leave" } : { kind: "send" };
  }

  /**
   * Card QM1: a profile that began resting during quiet and still rests. Part of quiet's one notice: where a wall's went it stands for this too, and where one
   * is still owed this waits for it.
   */
  async #flushResting(now: number, walls: number, wallSent: boolean, unread: (profile: string) => boolean, written: Set<string>): Promise<void> {
    const owed = this.store.quietResting().filter(({ profile }) => {
      const until = this.profile(profile) ? this.breaker(profile).state(now).openUntil : null;
      if (until === null || Date.parse(until) <= now) {
        this.store.clearResting(profile);
        return false;
      }
      if (unread(profile)) return false;
      const duty = this.#restingDuty(profile, Date.parse(until), now);
      if (duty.kind === "told") {
        this.#restingTold(profile, new Date(Math.min(duty.at, now)));
        this.record({ level: "info", profile, type: "notify.told_elsewhere", msg: `${profile} is resting: the hold document says its notice was sent at ${new Date(duty.at).toISOString()}; not sent from here` });
      }
      return duty.kind === "send";
    });
    const first = owed[0];
    if (!first) return;
    if (!wallSent) {
      if (walls > 0 || (first.next_at && Date.parse(first.next_at) > now)) return;
      const { until } = this.breaker(first.profile).status(now);
      const minutes = Math.max(1, Math.ceil((Date.parse(until ?? "") - now) / 60_000) || 1);
      if ((await this.notify(first.profile, this.#restingNotice(first.profile, minutes), { failureSaid: first.tries > 0 })) === "failed") {
        this.store.oweResting(first.profile, first.tries + 1, nextNoticeAt(first.tries + 1, now));
        return;
      }
      this.record({ level: "info", profile: first.profile, type: "notify.deferred_sent", msg: `quiet ended; ${first.profile} began resting during it and still rests` });
    }
    for (const { profile } of owed) {
      this.#restingTold(profile, new Date(now));
      written.add(profile);
    }
  }

  /** The notice that a profile rests was sent, here or elsewhere: nothing is owed, and the time is kept for the hold's document. */
  #restingTold(profile: string, at: Date): void {
    const until = this.breaker(profile).state().openUntil;
    if (until) this.store.noteNoticeTold(restSubject(profile, Date.parse(until)), at);
    this.store.clearResting(profile);
  }

  /** Card ON1's rule (`#noticeDuty`) for the notice that a profile rests: the document names the rest by the moment it ends. */
  #restingDuty(profile: string, until: number, now: number): { kind: "send" } | { kind: "leave" } | { kind: "told"; at: number } {
    // None where this node holds it, where holds don't govern it, or where nobody living holds it.
    const breaker = this.holds?.livingHolderDocument(profile, now)?.breaker;
    if (!breaker || breaker.openUntil !== until) return { kind: "send" };
    if (breaker.toldAt !== undefined && breaker.toldAt > 0) return { kind: "told", at: breaker.toldAt };
    return breaker.owedSince !== undefined && breaker.owedSince > 0 ? { kind: "leave" } : { kind: "send" };
  }

  /**
   * Send one notification and say what happened to it, so the dashboard shows
   * what was sent — or what was suppressed — even if the phone missed it.
   */
  async notify(profile: string | null, notification: Notification, options: { /** A failure of the same notice is on record already: this try leaves none. */ failureSaid?: boolean } = {}): Promise<"sent" | "suppressed" | "failed"> {
    try {
      await this.#notifier.send(notification);
      if (this.#notifier.name !== "disabled" || !options.failureSaid) this.#noticeSent(profile, notification);
      return this.#notifier.name === "disabled" ? "suppressed" : "sent";
    } catch (error) {
      if (!options.failureSaid) this.#noticeFailed(profile, notification, error);
      return "failed";
    }
  }

  /** Card JS1: what stands in the way of a library pass's renewal on this machine (`src/recipes/pass-watch.ts`), for the profile's card; null clears it. */
  noteRenewalWaits(profileId: string, waits: { why: string; ends_at: string | null } | null): void {
    if (waits) this.#renewalWaits.set(profileId, waits);
    else this.#renewalWaits.delete(profileId);
  }

  readonly #renewalWaits = new Map<string, { why: string; ends_at: string | null }>();

  /** Card QF1: where a notice about no one profile lands. */
  get dashboardUrl(): string {
    return this.#config.daemon.dashboard_url;
  }

  /** Card QF1: what hasn't worked for days (`src/failing`); null until the daemon has made it. */
  failing: Failing | null = null;

  #noticeSent(profile: string | null, notification: Notification): void {
    this.record({
      level: "info",
      profile,
      type: this.#notifier.name === "disabled" ? "notify.suppressed" : "notify.sent",
      msg: notification.title,
    });
  }

  #noticeFailed(profile: string | null, notification: Notification, error: unknown): void {
    this.record({ level: "error", profile, type: "notify.failed", msg: `${notification.title}: ${sendFailure(error)}` });
  }

  /** Section 9: a live view open within two minutes makes a resolution human. */
  /**
   * A live view attached. Counted rather than flagged, because a second viewer
   * can join read-only and the first one leaving must not say nobody is here.
   */
  /** Live views, tracked so the panel can say the owner is watching. */
  #liveActivity = new Map<string, number[]>();

  liveViewAttached(profile: string): void {
    this.#liveViewsOpen.set(profile, (this.#liveViewsOpen.get(profile) ?? 0) + 1);
    const handles = this.#liveActivity.get(profile) ?? [];
    handles.push(this.activity.begin(`live view · ${profile}`, profile, "live"));
    this.#liveActivity.set(profile, handles);
    this.noteLiveView(profile);
  }

  liveViewDetached(profile: string): void {
    const open = (this.#liveViewsOpen.get(profile) ?? 1) - 1;
    if (open > 0) this.#liveViewsOpen.set(profile, open);
    else this.#liveViewsOpen.delete(profile);
    const handles = this.#liveActivity.get(profile);
    const handle = handles?.pop();
    if (handle !== undefined) this.activity.end(handle);
    if (handles && handles.length === 0) this.#liveActivity.delete(profile);
  }

  handoff(profile: string): RunningHandoff | undefined {
    const running = this.#handoffs.get(profile);
    // A browser the owner closed themselves is not a hand-off any more.
    if (running && !running.running()) {
      this.#handoffs.delete(profile);
      return undefined;
    }
    return running;
  }

  setHandoff(profile: string, running: RunningHandoff | null): void {
    if (running) this.#handoffs.set(profile, running);
    else this.#handoffs.delete(profile);
  }

  /** Is somebody looking at this profile right now? */
  hasLiveView(profile: string): boolean {
    return (this.#liveViewsOpen.get(profile) ?? 0) > 0;
  }

  noteLiveView(profile: string, at = Date.now()): void {
    this.#liveViewSeen.set(profile, at);
  }

  /**
   * The owner did something in a live view: input, or a page or tab they
   * asked for. Narrower than `noteLiveView`, which a view opening, closing or
   * rotating also touches; this is what makes a live view busy for a restart.
   */
  noteLiveInput(profile: string, at = Date.now()): void {
    this.#liveInputAt.set(profile, at);
  }

  /** Card AB1f1: has the owner's live view on this profile had input within `withinMs`? */
  liveInputWithin(profile: string, withinMs: number, now = Date.now()): boolean {
    const at = this.#liveInputAt.get(profile);
    return at !== undefined && now - at < withinMs;
  }

  liveViewSeenWithin(profile: string, withinMs: number, now = Date.now()): boolean {
    const at = this.#liveViewSeen.get(profile);
    return at !== undefined && now - at <= withinMs;
  }

  setHomeIp(ip: string | null): void {
    this.#homeIp = ip;
  }

  record(event: RecordedEvent): EventRow {
    return this.store.appendEvent(event);
  }

  get events(): EventRow[] {
    return this.store.recentEvents(EVENT_TAIL);
  }

  status(): StatusDocument {
    const now = Date.now();
    return {
      service: {
        version: this.#version,
        build: this.#build,
        started_at: this.#startedAt.toISOString(),
        uptime_s: Math.floor((now - this.#startedAt.getTime()) / 1000),
        bind: `${this.#bindAddress}:${this.#port}`,
        home_ip: this.#homeIp,
      },
      quiet_until: this.quietUntil,
      quiet_by: this.#quietBy(),
      quiet_elsewhere: this.quietPeers?.elsewhere() ?? [],
      attention: this.#attention(),
      not_working: [...(this.failing?.items ?? [])],
      accounts: this.#signInEnd ? [{ words: this.#signInEnd.words, command: this.#signInEnd.command }] : [],
      profiles: this.#config.profiles.map((profile) => this.#profileStatus(profile, now)),
      events: this.store.recentEvents(EVENT_TAIL),
    };
  }

  /**
   * Section 12 puts open challenges, open breakers, and crash-looped profiles in
   * one list, and section 6 discriminates them by `type`. The breaker itself
   * arrives in M5, so only two of the three can appear yet.
   */
  #attention(): AttentionItem[] {
    const items: Omit<AttentionItem, "ask" | "resolved_at" | "resolution" | "detected_during">[] = [];

    for (const challenge of this.store.attentionChallenges()) {
      items.push({
        id: challenge.id,
        type: "challenge",
        profile: challenge.profile,
        since: challenge.detected_at,
        /**
         * What this row is asking for, M22 — derived, not assumed.
         *
         * It was the constant `"takeover"` for every open challenge, and the
         * dashboard renders that as a **primary** button straight into the live
         * view. So a wall the daemon was *sent* to find — recorded on purpose,
         * wanted by nobody — was the loudest thing on the page, asking for an
         * action that cannot succeed. `anon`'s Condé Nast row is exactly that:
         * a bot check on an identity host for an account `anon` does not have.
         *
         * `detected_during` already records who asked, and `shouldNotify`
         * already acts on it — this is the same fact reaching the surface the
         * owner actually looks at.
         *
         * **And a challenge that is over cannot be taken over**, which the
         * first version of this missed by deriving the action from how the
         * challenge *started* and never from whether it had ended. The abandon
         * sweep gave up on `anon`'s Condé Nast wall at the 24-hour mark and
         * wrote `resolution: "abandoned"` — and the row went on offering the
         * owner a primary button to go and clear it. The daemon had worked
         * out the truth, written it down, and kept saying the old thing.
         *
         * `attentionChallenges` keeps abandoned rows on purpose — a wall we
         * backed off from stays visible, the 13 September lesson — so the fix
         * is the action, not the row. The test is `resolved_at`, not
         * `resolution === "abandoned"`: the question is *is this over*, and
         * deriving it from the one resolution that happens to survive the query
         * today would break the moment another one did.
         */
        action:
          challenge.resolved_at !== null || challenge.detected_during === "investigation"
            ? "acknowledge"
            : "takeover",
        kind: challenge.kind,
        url: challenge.url,
        /**
         * The link carries the challenge, M25, and that is what makes the
         * reopen safe to keep.
         *
         * Coming **from this row** is a request to be shown this wall; opening
         * the live view for any other reason is not, and until now the daemon
         * could not tell the two apart — so every connection to a profile with
         * an open challenge navigated it to that challenge's page.
         */
        live_url: `/ui/live/${encodeURIComponent(challenge.profile)}?challenge=${encodeURIComponent(challenge.id)}`,
        until: null,
      });
    }

    for (const profile of this.#config.profiles) {
      const status = this.breakerState(profile.id);
      if (status.state !== "open") continue;
      items.push({
        id: `breaker:${profile.id}`,
        type: "breaker",
        profile: profile.id,
        since: new Date().toISOString(),
        action: "close_breaker",
        kind: null,
        url: null,
        live_url: null,
        until: status.until,
      });
    }

    /**
     * An engine that can no longer read its own results page, M-after-the-fact.
     *
     * One row per engine and it stays until a check succeeds, so an engine
     * broken for a month is a row that has been open a month rather than a
     * fresh one every week saying nothing new.
     *
     * `acknowledge` rather than `takeover`: there is nothing to take over. The
     * owner cannot fix a parser, which is also why this does not ring the
     * phone — the rule there is that a buzz is for something a person could go
     * and clear. This row is for whoever maintains the parsers.
     */
    for (const health of this.store.allEngineHealth()) {
      if (!health.broken_since) continue;
      // Card QF1: the block "Not working" says it, and can't be read away.
      if (this.failing?.names("engine", health.engine)) continue;
      // Read and gone, until it breaks again. See `acknowledgeAttention`.
      if (this.#acknowledgedEngines.get(health.engine) === health.broken_since) continue;
      const recipe = engineFor(health.engine);
      items.push({
        id: `engine:${health.engine}`,
        type: "engine",
        profile: recipe?.profile ?? "anon",
        since: health.broken_since,
        action: "acknowledge",
        kind: null,
        url: null,
        live_url: null,
        until: null,
        ...(health.detail ? { detail: health.detail } : {}),
      });
    }

    /**
     * The focus guard fighting the owner, M21.
     *
     * It is supposed to fire when the daemon takes the keyboard by accident.
     * Firing again and again on one profile means it is taking it from somebody
     * who wants it — which is what happened on 15 September, ten times in three
     * minutes, while they signed in at the daemon's Chrome. **A rule firing
     * repeatedly against the owner is a defect signal**, and it belongs on
     * the dashboard rather than in ten identical log lines nobody reads.
     *
     * The row names the remedy, because the remedy is the thing nothing was
     * telling them.
     */
    for (const noisy of this.store.focusReturnsSince(
      new Date(Date.now() - FOCUS_FIGHT_WINDOW_MS).toISOString(),
    )) {
      if (noisy.times < FOCUS_FIGHT_TIMES) continue;
      // Acknowledged against the last return, so it stays gone until the guard
      // does it again — the crash-loop rule, for the same reason: a row you have
      // read and a row about something still happening are different rows.
      if (this.#acknowledgedFocusFights.get(noisy.profile) === noisy.last_at) continue;
      items.push({
        id: `focus:${noisy.profile}`,
        type: "focus",
        profile: noisy.profile,
        since: noisy.last_at,
        action: "acknowledge",
        kind: null,
        url: null,
        live_url: null,
        until: null,
        detail:
          `focus was taken back from you ${noisy.times} times on ${noisy.profile}. ` +
          "If you are signing in, press Hand off first — that is the path this daemon leaves alone.",
      });
    }

    // The bloomwinnow bridge's identity refused (card t1).
    if (this.#bridgeLost && !this.#bridgeLost.acknowledged) {
      items.push({ id: "bridge:lost", type: "bridge", profile: "bridge", since: this.#bridgeLost.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: this.#bridgeLost.detail });
    }

    // Card TM2: no `node:` line, and sections that are the mini's alone.
    if (this.#nodeMissing && !this.#nodeMissing.acknowledged) {
      items.push({ id: "config:node_missing", type: "bridge", profile: "config", since: this.#nodeMissing.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: this.#nodeMissing.detail });
    }

    // Card TM1: two machines' configs that disagree on where an identity lives.
    for (const [peer, row] of this.#preferRows) {
      if (row.acknowledged) continue;
      items.push({ id: `holds:prefer:${peer}`, type: "bridge", profile: peer, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // Card SO2: Chrome on this machine has lost its sign-ins to several accounts at once (one row; the sites' own rows stand beneath it).
    if (this.#chromeLost && !this.#chromeLost.acknowledged) {
      items.push({ id: "chrome:lost", type: "seat", profile: "chrome", since: this.#chromeLost.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: this.#chromeLost.detail });
    }

    // A program's sign-in ending within a week.
    if (this.#signInEnd && !this.#signInEnd.acknowledged) {
      const row = this.#signInEnd;
      items.push({ id: `program:signin:${row.program}`, type: "program", profile: row.program, since: new Date(Date.parse(row.ends_at) - SHOWN_MS).toISOString(), action: "acknowledge", kind: null, url: null, live_url: null, until: row.ends_at, detail: row.words });
    }

    // Card SO1: a site that has signed the owner out.
    for (const [site, row] of this.#seatSignedOut) {
      if (row.acknowledged) continue;
      items.push({ id: `seat:signedout:${site}`, type: "seat", profile: site.replace(/^account:/, ""), since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // A catalog reading not stored (card c1).
    for (const [site, row] of this.#seatReadings) {
      if (row.acknowledged) continue;
      items.push({ id: `seat:reading:${site}`, type: "seat", profile: site, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // A folder a seat's image needs that the daemon may not use (card a1).
    for (const [what, row] of this.#seatFolders) {
      if (row.acknowledged) continue;
      items.push({ id: `seat:folder:${what}`, type: "seat", profile: what, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // Card v2: a queue's key that could read its project's own (default) database.
    for (const [name, row] of this.#consumerScopes) {
      if (row.acknowledged) continue;
      items.push({ id: `consumer:scope:${name}`, type: "consumer", profile: name, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // Tabs of ours left open in the owner's Chrome (card F2).
    for (const [where, row] of this.#tabsLeft) {
      if (row.acknowledged) continue;
      items.push({ id: `tabs:left:${where}`, type: "browse", profile: where, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: `${row.count} tab(s) of ours left open in your Chrome on ${where}; close them, then acknowledge` });
    }

    // Card c1: a site's daily test turn that failed.
    for (const [site, row] of this.#seatDaily) {
      if (row.acknowledged || this.failing?.names("seat", site)) continue;
      items.push({ id: `seat:daily:${site}`, type: "seat", profile: site, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // Card HB4: a page whose other half never came from the other machine, being made here.
    for (const [page, row] of this.#pagesLate) {
      if (row.acknowledged) continue;
      items.push({ id: `page:late:${page}`, type: "page", profile: page, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // Card a1: a configured level that does not hold against a site's catalog.
    for (const [site, row] of this.#seatLevels) {
      if (row.acknowledged || row.levels.every((level) => this.failing?.names("level", `${site}:${level}`))) continue;
      items.push({ id: `seat:levels:${site}`, type: "seat", profile: site, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // Card QT1: rows a reading names, gone or model-like and not read.
    for (const [scope, row] of this.#seatRows) {
      if (row.acknowledged) continue;
      items.push({ id: `seat:rows:${scope}`, type: "seat", profile: scope, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // A site's temporary chat with tools on that a turn cannot turn off (card x7).
    for (const [site, row] of this.#seatTools) {
      if (row.acknowledged) continue;
      items.push({ id: `seat:tools:${site}`, type: "seat", profile: site, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // Card r2: a site's own limit met on a long run, held in the store until the owner acknowledges it.
    for (const stop of this.store.seatLongStops()) {
      items.push({ id: `seat:long:${stop.site}`, type: "seat", profile: stop.site, since: stop.stoppedAt, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: `${stop.site} showed its own usage limit on a long run; long runs there are refused until this is acknowledged` });
    }

    // Front door card F3: a web site that showed a check, passed over by placement until the owner has looked (AGENTS rule 5).
    for (const hold of this.store.seatSiteHolds()) {
      if (hold.kind !== "challenge") continue;
      items.push({ id: `seat:challenge:${hold.site}`, type: "seat", profile: hold.site, since: hold.heldAt, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: `${hold.site} showed a check; placement passes it over until the owner has looked` });
    }

    // A seat turn that left a site's page otherwise than it found it (card r1).
    for (const [site, row] of this.#seatRestores) {
      if (row.acknowledged) continue;
      items.push({ id: `seat:restore:${site}`, type: "seat", profile: site, since: row.since, action: "acknowledge", kind: null, url: null, live_url: null, until: null, detail: row.detail });
    }

    // The browse route's pinned browser, not connected when last looked for (30 October 2026).
    if (this.#browseDeviceAbsent && !this.#browseDeviceAbsent.acknowledged) {
      items.push({
        id: "browse:device",
        type: "browse",
        profile: "browse",
        since: this.#browseDeviceAbsent.since,
        action: "acknowledge",
        kind: null,
        url: null,
        live_url: null,
        until: null,
        detail: this.#browseDeviceAbsent.detail,
      });
    }

    for (const [id, supervisor] of this.#supervisors) {
      if (!supervisor.crashLooped) continue;
      const since = this.#crashLoopingSince.get(id) ?? new Date().toISOString();
      if (this.#acknowledgedCrashLoops.get(id) === since) continue;
      items.push({
        id: `crashloop:${id}`,
        type: "crashloop",
        profile: id,
        since,
        action: "acknowledge",
        kind: null,
        url: null,
        live_url: null,
        until: null,
      });
    }

    // Each row's sentence and, for a challenge, how it stands (plan 29 October 2026), from what the registry knows.
    return items.map((item) => this.#withAsk(item));
  }

  /** Card GS2: why this profile's recipe has not tried this lapse, for its row; null when it has, will, or has nothing to wait for. */
  #recipeWaits(profileId: string): "values" | "hold" | null {
    const profile = this.profile(profileId);
    if (profile?.class !== "subs" || !profile.sign_in) return null;
    if (SIGN_IN_NEEDS_VALUES[profile.sign_in.recipe] && this.store.signInAttempt(profileId)?.detail?.startsWith(NAMES_MISSING)) return "values";
    return profileId === "gsearch" && this.holds?.governs(profileId) && !this.holds.held(profileId) ? "hold" : null;
  }

  /** A row with its `ask` (api/attention-ask.ts words it) and a challenge's ending and reader; the facts are gathered here. */
  #withAsk(item: Omit<AttentionItem, "ask" | "resolved_at" | "resolution" | "detected_during">): AttentionItem {
    const row: AttentionItem = { ...item, ask: "", resolved_at: null, resolution: null, detected_during: null };
    if (item.type !== "challenge") return { ...row, ask: otherAsk(row, item.type === "engine" ? { engine: item.id.slice("engine:".length) } : {}) };
    const challenge = this.store.challenge(item.id);
    if (!challenge) return { ...row, ask: "Dismiss hides this row." };
    const profile = this.profile(item.profile);
    const recipe = profile?.class === "subs" ? (profile.sign_in?.recipe ?? null) : null;
    return {
      ...row,
      resolved_at: challenge.resolved_at,
      resolution: challenge.resolution,
      detected_during: challenge.detected_during,
      ask: challengeAsk(row, { challenge, profileClass: profile?.class ?? null, recipe, attempt: recipe ? this.store.signInAttempt(item.profile) : null, recipeWaits: this.#recipeWaits(item.profile) }),
    };
  }

  /**
   * What the per-site limiters are doing right now: how many sites this profile
   * has touched in the last hour, and the latest slot any of them is holding.
   * A `site_next_allowed_at` in the future means some site is being waited on,
   * not that the profile is.
   */
  #siteState(profileId: string, now: number): { sites_this_hour: number; site_next_allowed_at: string | null } {
    let sites = 0;
    let latest = 0;
    const prefix = `${profileId}@`;
    for (const [key, pacer] of this.#pacers) {
      if (!key.startsWith(prefix)) continue;
      if (pacer.navigationsThisHour > 0) sites += 1;
      latest = Math.max(latest, pacer.nextAllowedAt(now));
    }
    return {
      sites_this_hour: sites,
      site_next_allowed_at: latest > now ? new Date(latest).toISOString() : null,
    };
  }

  #profileStatus(profile: ResolvedProfile, now: number): ProfileStatus {
    const supervisor = this.#supervisors.get(profile.id);
    const counters = this.store.counters(profile.id);
    const pacer = this.pacer(profile.id);
    const pending = this.store.pendingChallenge(profile.id);

    const base: ProfileStatus = {
      id: profile.id,
      class: profile.class,
      // A disabled profile has no supervisor and is not "stopped", which would
      // suggest it could be started. One with no supervisor was never launched.
      state: profile.enabled
        ? this.#sleeping.has(profile.id) && supervisor?.state !== "running"
          ? "sleeping"
          : /**
             * No supervisor yet means the daemon has not got to this profile,
             * not that somebody stopped it, M21. The API now answers before the
             * launch loop runs, so this is a state a caller can actually see,
             * and "stopped" would be a lie that invites them to press Start.
             */
            (supervisor?.state ?? (this.#booted ? "stopped" : "starting"))
        : "disabled",
      pid: supervisor?.pid ?? null,
      cdp_port: profile.cdp_port,
      // Card L3b: how this profile's Chrome is started, null while it has no supervisor yet.
      headless: supervisor ? supervisor.headless : null,
      mem_mb: supervisor?.memMb ?? null,
      // The card reads this one; `mem_mb` stays for liveness. See M21.
      footprint_mb: supervisor?.footprintMb ?? null,
      // Filled by the per-profile egress probe, which is not built yet.
      egress_ip: null,
      auth: "n/a",
      auth_checked_at: null,
      sessions: { active: this.activeSessions(profile.id), today: counters.sessions_today },
      ...(counters.sleeps_today > 0 || counters.wakes_today > 0 || counters.wake_failures_today > 0
        ? {
            sleep_today: {
              sleeps: counters.sleeps_today,
              wakes: counters.wakes_today,
              wake_failures: counters.wake_failures_today,
            },
          }
        : {}),
      navigations_today: counters.navigations_today,
      denials_today: counters.denials_today,
      interstitials_today: counters.interstitials_today,
      breaker: this.breakerState(profile.id),
      pacing: {
        next_allowed_at: pacer.nextAllowedAtIso(now),
        per_domain: profile.pacing.per_domain,
        ...this.#siteState(profile.id, now),
      },
      reset: null,
      keepalive: null,
    };

    if (pending) base.pending_challenge = pending.id;

    /**
     * M21: whether this profile may sleep, and why, in words.
     *
     * **Before the anon early return**, which is where it was not: `maySleep`
     * has an answer for the anonymous profile — signed in to nothing, so
     * nothing to lose — and that is the profile the whole feature pays for. Its
     * card said nothing at all, which is the one card that most wants to say
     * "may sleep". Caught by reading the live status rather than by a test,
     * which is the point of reading it.
     */
    const shape = this.store.sleepCheck(profile.id);
    base.sleep = {
      ...maySleep(profile, shape),
      reading:
        shape === null || shape.after_navigation === null
          ? "not known"
          : shape.after_navigation
            ? "after a navigation"
            : "before any navigation",
    };

    if (profile.class === "anon") {
      if (profile.reset) {
        const reset = this.store.resetState(profile.id);
        base.reset = { last_at: reset.last_at, next_at: reset.next_at };
      }
      return base;
    }

    const keepalive = this.store.keepalive(profile.id);
    // Where the dashboard's Sign in button sends the owner. login_urls are
    // match patterns, so the trailing wildcard comes off: a pattern is for
    // recognising a page, and what a button needs is somewhere to go.
    const signin = profile.class === "subs" && profile.signin_url ? profile.signin_url : profile.login_urls[0]?.replace(/\*+$/, "");
    if (signin) base.signin_url = signin;
    // The owner has the browser. Read through `handoff()` rather than the
    // map, so a Chrome they closed themselves is not still reported as one.
    if (this.handoff(profile.id)) base.handoff = true;
    base.auth = authFromKeepalive(keepalive.last_result);
    base.auth_checked_at = keepalive.last_at;

    /**
     * M20: say in words that autonomous sign-in is stopped, rather than leaving
     * the owner to infer it from an absence of events.
     *
     * The record outlives the challenge it annotated — the abandon timer
     * retires that after a day — and after that nothing else speaks for it.
     */
    const attempt = profile.sign_in ? this.store.signInAttempt(profile.id) : null;
    if (attempt) {
      base.sign_in_stopped = {
        since: attempt.attempted_at,
        detail:
          attempt.outcome === "attempted"
            ? "a sign-in attempt was started and never finished; no further attempt will be made until you resolve its challenge or change .env"
            : (attempt.detail ??
              "the last sign-in attempt failed; no further attempt will be made until you resolve its challenge or change .env"),
      };
    }
    // Card JS1b: a pass this machine does not renew waits for no first press: the card says why in `renewal_waits`.
    if (this.firstSignInWaits(profile.id) && !(profile.refresh && !profile.refresh.renews_here)) base.first_sign_in = "waiting";
    const renewalWaits = this.#renewalWaits.get(profile.id);
    if (renewalWaits) base.renewal_waits = renewalWaits;
    // Card SO1: signed out, and no card to say so (an abandoned one is gone from attention).
    if (!this.store.openChallenges(profile.id).some((row) => row.kind === "login")) {
      const lapse = loginLapse(this.store, profile);
      if (lapse) base.signed_out = lapse;
    }
    base.sso_roundtrips_today = counters.sso_roundtrips_today;
    /**
     * A recipe profile has a schedule even without a keepalive block, because
     * the expiry the site reported is what schedules it.
     *
     * `mode` has always said which mechanism this is, but reading the document
     * on 7 September 2026 I went looking for a `refresh` field, found nothing,
     * and reported that the refresh was unconfigured — when in fact it was
     * right here under a name that belongs to the other mechanism. Naming the
     * recipe makes the line say what it is without anyone having to know that
     * `mode: "recipe"` means "this is the refresh".
     */
    const check = this.unchecked?.state(profile.id) ?? null;
    base.keepalive =
      profile.keepalive || profile.refresh
        ? {
            mode: profile.refresh ? "recipe" : "interval",
            recipe: profile.refresh?.recipe ?? null,
            every: profile.refresh ? profile.refresh.margin : profile.keepalive!.every,
            last_at: keepalive.last_at,
            last_result: keepalive.last_result,
            next_at: keepalive.next_at,
            expires_at: keepalive.expires_at,
            ...(check ? { check } : {}),
          }
        : null;

    /**
     * The sites under this profile, M22, each with its own row from the
     * separate table.
     *
     * Absent rather than empty for a profile with no sites, so nothing is added
     * to the ten cards that have none. Read from `site_keepalives` rather than
     * from the profile's own row, because those are different questions: the
     * profile's asks whether this browser's session is alive, a site's asks
     * whether that site is signed in.
     */
    if (profile.class === "subs" && profile.sites.length > 0) {
      base.sites = profile.sites.map((site) => {
        const row = this.store.siteKeepalive(profile.id, site.id);
        return {
          id: site.id,
          domains: site.domains,
          every: site.keepalive?.every ?? null,
          last_at: row.last_at,
          last_result: row.last_result,
          next_at: row.next_at,
          calibrated: site.keepalive?.calibrated ?? false,
        };
      });
    }

    return base;
  }
}

/**
 * Two URLs on the same registrable domain — the rule the live view already uses
 * to decide whether a page is still the challenge's page.
 *
 * Neither having a registrable domain means "not comparable", not "the same":
 * about:blank is not the same wall as another about:blank.
 */
/**
 * A URL's path, with one trailing slash ignored, or null if it has none to
 * speak of. `/verify` and `/verify/` are the same page; `/verify?next=a` and
 * `/verify?next=b` are the same page too, which is the whole point.
 */
/** Card WL2: the event that says a wall copied from another node is not here; its first word is the closed row's id. */
export const WALL_READ_HERE = "holds.wall_read_here";

/**
 * Card WL2: whether a search engine (a recipe) is asked on this site. Its wall says how the site answers a search, which no page read of the site answers.
 * A recipe that cannot name its page without a real request is passed by: such a page is never a page source's address.
 */
function recipeSite(url: string): boolean {
  const site = registrableOf(url);
  if (!site) return false;
  return engineIds().some((id) => {
    try {
      return registrableOf(engineFor(id)?.url({ q: "x", page: 1, params: {} }) ?? "") === site;
    } catch {
      return false;
    }
  });
}

/** Card WL2: the same host and path (a closing slash apart), and the same query unless told to leave it out (a wall's row may keep none). */
export function samePage(a: string, b: string, options: { query?: boolean } = {}): boolean {
  try {
    const [one, two] = [new URL(a), new URL(b)];
    return one.host === two.host && pathOf(a) === pathOf(b) && (options.query === false || one.search === two.search);
  } catch {
    return false;
  }
}

export function pathOf(url: string): string | null {
  try {
    const path = new URL(url).pathname;
    return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  } catch {
    return null;
  }
}

/**
 * Running, with a browser, **and that browser still connected**.
 *
 * The third clause is not belt and braces. `state === "running" && browser` was
 * true for a browser object left over from the Chrome that had just been
 * stopped: the caller got a handle, and `newContext()` on it threw "Target
 * page, context or browser has been closed". It passed when the file ran alone
 * and failed in the full suite, which is the signature of a race rather than a
 * bug in the test.
 *
 * "There is a browser" and "the browser works" are two facts, and only one of
 * them was being checked.
 */
function awake(supervisor: ChromeSupervisor): boolean {
  return (
    supervisor.state === "running" &&
    Boolean(supervisor.browser) &&
    supervisor.browser!.isConnected()
  );
}

export function sameSite(a: string, b: string): boolean {
  const left = registrableOf(a);
  return left !== null && left === registrableOf(b);
}

/** The keep-alive visit is the only thing that knows whether a profile is signed in. */
function authFromKeepalive(result: string | null): ProfileStatus["auth"] {
  if (result === "ok") return "signed_in";
  if (result === "login_required") return "login_required";
  return "unknown";
}

/**
 * The profile part of a pacer key. `anon` is a profile, `anon:google` is an
 * engine on it, `anon@nytimes.com` is a site on it — all three belong to `anon`
 * and all three go when it does.
 */
export function profileOfPacerKey(key: string): string {
  const cut = key.search(/[:@]/);
  return cut === -1 ? key : key.slice(0, cut);
}

/**
 * The site a URL belongs to, or null when it belongs to none: a bare address,
 * a non-http scheme, an empty string. Loopback and the tailnet are addresses.
 */
export function siteOf(url: string): string | null {
  try {
    const keys = hostKeys(url);
    return keys.is_ip ? null : keys.registrable ?? keys.host;
  } catch {
    return null;
  }
}

/**
 * Card L1: a recipe's limits with one profile's override of them merged over, field by field; the recipe's own where
 * the profile names none.
 */
export function withEngineOverride(base: Limits, override: Partial<Limits> | undefined): Limits {
  if (!override) return base;
  return {
    min_interval_ms: override.min_interval_ms ?? base.min_interval_ms,
    jitter_ms: override.jitter_ms ?? base.jitter_ms,
    max_per_hour: override.max_per_hour ?? base.max_per_hour,
    max_per_day: override.max_per_day ?? base.max_per_day,
  };
}

/** The per-domain limiter as a pacer's four numbers. No jitter, on purpose. */
export function domainLimits(per: PerDomainPacing): Limits {
  return {
    min_interval_ms: per.min_interval_ms,
    jitter_ms: 0,
    max_per_hour: per.max_per_hour,
    max_per_day: per.max_per_day,
  };
}


/** Card R1: the identity a pacer's key counts for, which is the profile id it starts with: `gsearch`, `gsearch:google`, `gsearch@nytimes.com`. */
export function identityOfPacerKey(key: string): string {
  const at = key.search(/[:@]/);
  return at < 0 ? key : key.slice(0, at);
}
