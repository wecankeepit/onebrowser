import { newChallengeFrom } from "./walls.ts";
import { wallState } from "../challenge/ladder.ts";
import { loginLapse } from "../challenge/lapse.ts";
import { registrableOf } from "../policy/resolve.ts";
import { restSubject } from "../quiet/shared.ts";
import { startOfDay, startOfNextDay } from "../policy/pacing.ts";
import { dayStart as seatDayStart, nextDayStart as seatNextDayStart, SEAT_CLIENTS } from "../seats/turn-day.ts";
import { ENGINE_CADENCES } from "../engines/ids.ts";
import { engineFor, engineIds } from "../engines/index.ts";
import { dayKey, RUN_STARTING, type Challenge, type ChallengeKind } from "../store/index.ts";
import { DOWNLOADS_KEY, SITE_STOP_KEY, VIDEO_DAILY_LIMIT, VIDEO_MIN_GAP_MS } from "../consumers/abcd/video.ts";
import { samePage, WALL_READ_HERE, type Registry } from "../registry/index.ts";
/** Card CW1: a copy of a wall seen listed in the holder's hold document, once for each row. */
const WALL_LISTED = "holds.wall_listed";
/** Card CW1: what a node's own heartbeat says of an identity: when it was written and what it lists open; null where it cannot speak of it. */
export type OriginWords = (node: string) => { at: number; listed: HoldState["pauses"] } | null;
import { ARCHIVE_PAUSE_KEY, CDX_GAP_MS, HOME_ARCHIVE } from "../home-archive/index.ts";
import { PRIMARY_PAUSE_PREFIX, primaryPauseKey, primaryPacerKey } from "../home-archive/primary.ts";
import { ARTICLE_MAX_AGE_MS, carriedArticle, CLEARED_KEEP_MS, CLEARED_MAX, EMPTY_STATE, RUNS_MAX, type BreakerDoc, type ClearedDoc, type CountEntry, type HoldDocument, type HoldState, type OwedDoc, type Pause, type RefreshState, type SeatRunDoc } from "./document.ts";
import type { HoldStateAdapter } from "./manager.ts";
import { peerNodes } from "./peers.ts";
import { SEAT_IDENTITY } from "./seats-reading-job.ts";
import { nextDueTold, releaseCheckAfterLook, releaseVisitsAfterLook } from "../challenge/check-gate.ts";
import { farthestEnd, trustedEnd, warnWrongEnd, wrongEnd } from "../recipes/pass-end.ts";
import { clearedAt, HAND_OFF_CLEARED_PARAM, holdBegan, localHoldBegan, passNoticeSubject, renewalHeld } from "../recipes/renewal-hold.ts";
import { ENTITLEMENT_SOURCE, isEntitlementArticle } from "../recipes/entitlement-article.ts";
import { drivable as seatDrivable } from "../seats/read.ts";
import type { SeatSite } from "../seats/catalog.ts";
import { ownZone } from "../config/zone.ts";

export const ABCD_VIDEO = "abcd-video";
/** Card P3: the count key of a profile identity's recipe sign-in attempts, epoch ms. (The library pass's state is `refresh`: ./document.ts.) */
export const SIGN_IN_KEY = "route:sign_in";
/** Card P1c: a web seat's turns, one count key; the turns another node made, kept here under their own key (never published as this node's own). */
export const SEAT_COUNT_KEY = "route:seat";
export const SEAT_ADOPTED_KEY = "adopted:seat";
/** Card P1c: a site's own usage limit on a long run, held until the owner has looked (`seat_long_stops`). */
export const SEAT_LONG_KEY = "route:long";
const SEAT_OF: Readonly<Record<string, SeatSite>> = Object.fromEntries(Object.entries(SEAT_IDENTITY).map(([site, identity]) => [identity, site as SeatSite]));
const HOUR_MS = 3_600_000;
/** Card P3b: the owner's last input in a live view holds a release off this long after the view has closed. */
const INPUT_QUIET_MS = 2 * 60_000;
const KINDS: readonly ChallengeKind[] = ["login", "captcha", "rate_limit", "cf_challenge", "unknown"];

export interface VideoHold {
  seedLastStart(at: number): void;
}

export interface RegistryHoldStateOptions {
  registry: Registry;
  video?: () => VideoHold | null;
  now?: () => number;
  /** Card P3b: work on a profile the registry does not see (the `ia_borrow` runner's request, which opens its own tab). */
  busy?: (identity: string) => boolean;
}

/** A pacer's key for a count key of §11.5, and back. */
export function pacerKeyOf(identity: string, countKey: string): string | null {
  // Card H2: a listed primary host's count under the home address's identity (contract section 10.4).
  if (identity === HOME_ARCHIVE && countKey.startsWith("primary:")) return primaryPacerKey(countKey.slice("primary:".length));
  if (countKey === "profile") return identity;
  if (countKey.startsWith("engine:")) return `${identity}:${countKey.slice("engine:".length)}`;
  if (countKey.startsWith("domain:")) return `${identity}@${countKey.slice("domain:".length)}`;
  return null;
}

export function countKeyOf(identity: string, pacerKey: string): string | null {
  if (identity === HOME_ARCHIVE && pacerKey.startsWith(`${identity}@`)) return `primary:${pacerKey.slice(identity.length + 1)}`;
  if (pacerKey === identity) return "profile";
  if (pacerKey.startsWith(`${identity}:`)) return `engine:${pacerKey.slice(identity.length + 1)}`;
  if (pacerKey.startsWith(`${identity}@`)) return `domain:${pacerKey.slice(identity.length + 1)}`;
  return null;
}

const iso = (time: number): string => new Date(time).toISOString();

export class RegistryHoldState implements HoldStateAdapter {
  readonly #registry: Registry;
  readonly #video: () => VideoHold | null;
  readonly #now: () => number;
  readonly #busy: (identity: string) => boolean;
  readonly #runsCapSaid = new Set<SeatSite>();
  /** Card P1c (repair): whether a `signed_out` hold of each seat site stood when last looked at, so that its end is said once. */
  readonly #seatWasHeld = new Map<SeatSite, boolean>();

  constructor(options: RegistryHoldStateOptions) {
    this.#registry = options.registry;
    this.#video = options.video ?? (() => null);
    this.#now = options.now ?? Date.now;
    this.#busy = options.busy ?? (() => false);
  }

  siteProfile(identity: string): boolean {
    if (SEAT_OF[identity]) return true;
    return this.#registry.profile(identity)?.class === "subs";
  }

  /**
   * Card P3: this node's session on a site profile is signed out: a `login` wall of that profile is open in this node's own store. Card SO1: or it was, and
   * the card is gone (closed as abandoned after a day) or the last finished keep-alive said `login_required`, and nothing since has found it signed in
   * (`loginLapse`: this node's own rows only).
   */
  signedOut(identity: string): boolean {
    const seat = SEAT_OF[identity];
    if (seat) return this.#seatState(seat) === "out";
    if (!this.siteProfile(identity)) return false;
    return this.#registry.store.openChallenges(identity).some((row) => row.kind === "login") || loginLapse(this.#registry.store, this.#registry.profile(identity)) !== null;
  }

  /**
   * Card P3b: this node has seen its session on a site profile work, which the absence of a `login` wall does not say (a node that never signed in
   * has none either). The profile's own keep-alive (or a sign-in's run) last answered `ok`, within two of its intervals, on a calibrated marker,
   * and after the latest `login` wall it ever met. Anything less is doubt: no keep-alive or marker, and a library pass's profile, whose row is the
   * pass's state and may be the other node's.
   */
  signedIn(identity: string, now: number = this.#now()): boolean {
    const seat = SEAT_OF[identity];
    if (seat) return this.#seatState(seat, now) === "in";
    if (!this.siteProfile(identity) || this.signedOut(identity)) return false;
    const profile = this.#registry.profile(identity);
    if (profile?.class !== "subs" || profile.refresh || !profile.keepalive) return false;
    const keepalive = profile.keepalive;
    if (!keepalive.calibrated || !(keepalive.signed_in_when || keepalive.signed_out_when)) return false;
    const row = this.#registry.store.keepalive(identity);
    if (row.last_result !== "ok" || !row.last_at) return false;
    const seen = Date.parse(row.last_at);
    if (!(now - seen <= 2 * keepalive.every_ms)) return false;
    const wall = this.#registry.store.lastChallengeAt(identity, "login");
    return wall === null || Date.parse(wall) < seen;
  }

  /**
   * Card P1c (contract §14.2, §14.1): the web seats use the owner's own Chrome, not a profile, so what says this node is signed in to a site is its
   * own reading. Three states, not two:
   *   "out"    no reading of the site on this node has ever found its controls (it was never signed in here), or a `signed_out` hold of the site is in
   *            force (a turn was asked to sign in): the node says so, and does not take the seat's hold;
   *   "in"     the stored catalog is drivable and no such hold stands: the node says so;
   *   "unsure" signed in once, and the last reading went wrong (controls not found, a page that changed, Chrome busy): it says neither, §14.1's id in
   *            neither list, nothing is released on it, and it may take the hold, so that the daily reading, which runs only for a held seat, can repair
   *            the catalog. Only a reading finding the controls, or the end of the hold, leaves "out".
   * A `signed_out` hold ends by a good turn on the site or after its hour (`SITE_HOLD_MS`), never by anything that saw the owner sign in: the first reading
   * after the owner has signed in again is the daily one on a held seat, or the owner's own by hand; the event raised when the hold ends says so.
   */
  #seatState(site: SeatSite, now: number = this.#now()): "in" | "out" | "unsure" {
    const store = this.#registry.store;
    const held = store.seatSiteHolds(new Date(now)).some((hold) => hold.site === site && hold.kind === "signed_out");
    const state = held || store.seatControlsFoundAt(site) === null ? "out" : seatDrivable(store.seatCatalog(site)) ? "in" : "unsure";
    const was = this.#seatWasHeld.get(site) ?? false;
    if (was && !held) {
      this.#registry.record({
        level: "info",
        type: "holds.seat_signed_out_over",
        msg: `${site}: the sign-in hold is over (a good turn there, or its hour); nothing on this node saw a new sign-in, so this node says ${state === "out" ? "signed out still (no reading ever found the controls here)" : state === "in" ? "signed in (the last reading found the controls)" : "neither (the last reading did not find the controls)"} and may take the seat's hold; the daily reading of a held seat, or a reading by hand, is what finds the controls again`,
      });
    }
    this.#seatWasHeld.set(site, held);
    return state;
  }

  /** Card P1c: a web seat's hold is taken by any node but one signed out (never signed in here, or known signed out). Every other identity: as before. */
  mayTake(identity: string): boolean {
    const seat = SEAT_OF[identity];
    return seat ? this.#seatState(seat) !== "out" : true;
  }

  /**
   * Card P3b: something is going on on this profile that a release would cut off: a request or a run (every drive of a page is in the activity
   * log), a granted session, the owner's live view or a task lease, the owner's hand-off, a sign-in attempt, or a lent book not yet returned.
   */
  inUse(identity: string, now: number = this.#now()): boolean {
    const registry = this.#registry;
    return (
      registry.activity.lines(identity).length > 0 ||
      registry.activeSessions(identity) > 0 ||
      registry.handoff(identity) !== undefined ||
      registry.signInRunning(identity) ||
      registry.liveInputWithin(identity, INPUT_QUIET_MS, now) ||
      (identity === "iarchive" && registry.store.iaLoansOpen(now).length > 0) ||
      this.#busy(identity)
    );
  }

  /** Card R1j: a lent book is open on the Archive's account (a hand-back of `iarchive` waits for it, however long). */
  loanOpen(identity: string, now: number = this.#now()): boolean {
    return identity === "iarchive" && this.#registry.store.iaLoansOpen(now).length > 0;
  }

  /* ---------- reading ---------- */

  snapshot(identity: string, now: number = this.#now()): HoldState {
    const state = EMPTY_STATE();
    const seat = SEAT_OF[identity];
    // Card WL1: what this node has cleared of walls met elsewhere, and what it has read of other nodes' clearings, so the node that met the wall can read it
    // from whoever holds (contract §11.6b).
    const cleared = this.#registry.store.wallClearings(identity, now - CLEARED_KEEP_MS).slice(0, CLEARED_MAX).map(({ identity: _identity, ...rest }) => rest);
    if (cleared.length > 0) state.cleared = cleared;
    const failing = this.#registry.failing?.exported(identity) ?? [];
    if (failing.length > 0) state.failing = failing;
    if (seat) {
      this.#seatSnapshot(seat, state, now);
      return state;
    }
    if (identity === ABCD_VIDEO) this.#abcdCounts(state, now);
    else {
      // Card H1: the Archive's pacers are made on first use; a snapshot before any use (a restart) still reads their persisted history.
      if (identity === HOME_ARCHIVE) this.#homeArchivePacers();
      this.#pacerCounts(identity, state, now);
      this.#profileCounts(identity, state, now);
    }
    this.#pauses(identity, state, now);
    if (identity !== ABCD_VIDEO && this.#registry.profile(identity)) {
      const breaker = this.#registry.breaker(identity);
      const held = breaker.state(now);
      const openUntil = held.openUntil ? Date.parse(held.openUntil) : null;
      state.breaker = {
        trippedAt: openUntil === null ? null : openUntil - breaker.config.cooldown_minutes * 60_000,
        openUntil,
        interstitials: [...held.interstitials],
        ...(openUntil !== null ? this.#restNotice(identity, openUntil) : {}),
      };
    }
    return state;
  }

  /**
   * Card P1c (contract §14.2): a web seat. Its counts are the turns started on the site (this node's rows and the ones taken in from the last holder,
   * once each); its pauses the site's own limit and check (`seat_site_holds`: `challenge`, `allowance`) and the long runs' stop. A `signed_out` hold
   * is this node's own session and is not carried.
   */
  #seatSnapshot(site: SeatSite, state: HoldState, now: number): void {
    const store = this.#registry.store;
    const identity = SEAT_IDENTITY[site];
    const midnight = this.#seatDay(now).start;
    const times = this.#seatTimes(site, identity, midnight);
    if (times.length > 0) state.counts[SEAT_COUNT_KEY] = { hour: times.filter((at) => at >= now - HOUR_MS), day: times.length, dayStart: midnight };
    // Card DT1: and each client's share of them, by name, with its times (every one of them is also in the total above).
    for (const client of Object.keys(SEAT_CLIENTS)) {
      const own = this.#seatTimes(site, identity, midnight, client);
      if (own.length > 0) (state.turnsBy ??= {})[client] = own;
    }
    for (const hold of store.seatSiteHolds(new Date(now))) {
      if (hold.site !== site || hold.kind === "signed_out") continue;
      state.pauses[`seat:${hold.kind}`] = {
        until: hold.until ? Date.parse(hold.until) : null,
        reason: `${hold.kind} on ${site}`,
        ladderStep: 0,
        kind: hold.kind === "challenge" ? "captcha" : "rate_limit",
        detectedAt: Date.parse(hold.heldAt),
      };
    }
    const stop = store.seatLongStops().find((row) => row.site === site);
    if (stop) state.pauses[SEAT_LONG_KEY] = { until: null, reason: `long runs stopped on ${site}`, ladderStep: 0, kind: "rate_limit", detectedAt: Date.parse(stop.stoppedAt) };
    // Card P1d (§14.2a): the open runs and what is owed to the owner's account; always said (empty too), so that a reader can tell a holder that knows from an older build.
    state.runs = this.#openRuns(site);
    state.owed = this.#owed(site);
  }

  /** Card P1d: the site's open runs, at most RUNS_MAX (the oldest left out first, said once). */
  #openRuns(site: SeatSite): SeatRunDoc[] {
    const open = this.#registry.store.openSeatRuns(site);
    const kept = open.length > RUNS_MAX ? open.slice(open.length - RUNS_MAX) : open;
    if (kept.length < open.length && !this.#runsCapSaid.has(site)) {
      this.#runsCapSaid.add(site);
      this.#registry.record({ level: "warn", type: "holds.runs_capped", msg: `${SEAT_IDENTITY[site]}: ${open.length} open runs; the hold carries the newest ${RUNS_MAX}` });
    }
    return kept.map((run) => ({
      id: run.id,
      mode: run.mode,
      caller: run.caller,
      requestId: run.requestId,
      startedAt: Date.parse(run.startedAt),
      nextCheckAt: Date.parse(run.nextCheckAt),
      checks: run.checks,
      state: run.state === "timeout" ? "timeout" : "running",
      gateLen: run.gateLen,
      gateFnv: run.gateFnv,
      inputChars: run.inputChars,
      inputFnv: run.inputFnv,
      by: run.by,
      address: run.address,
      ...(run.endedWhy === RUN_STARTING ? { starting: true as const } : {}),
    }));
  }

  /** Card P1d: what this node owes the owner's account on the site: a model put-back, a product put-back, the switches it turned off. */
  #owed(site: SeatSite): OwedDoc {
    const store = this.#registry.store;
    const owed: OwedDoc = {};
    const restore = store.seatRestoreOwed(site);
    if (restore) owed.restore = { found: restore.found, mode: restore.mode, since: Date.parse(restore.owedSince) };
    const product = store.seatProductOwed(site);
    if (product) owed.product = { found: product.product, since: Date.parse(product.owedSince) };
    const switches = store.seatSwitchMarks().filter((mark) => mark.site === site).map((mark) => ({ switch: mark.name, markedAt: Date.parse(mark.markedAt) }));
    if (switches.length > 0) owed.switches = switches;
    return owed;
  }

  /**
   * Card P1d (§14.2a, the manager's ruling 1): a node follows the hold's document, not its own older rows. What this node has of the site that the document no
   * longer lists as open or owed is dropped (a run ended, `handed over`; a put-back cleared), unless it is newer than the document: a row made after the
   * document was written is a later fact of this node's own. Where the document says nothing of them (an older build's), nothing is touched.
   */
  reconcile(identity: string, doc: HoldDocument): void {
    const site = SEAT_OF[identity];
    // Card WL1: what the document records of clearings is kept (so that it is carried on), and closes this node's own old wall that it names.
    this.#takeClearings(identity, doc.cleared ?? [], this.#now());
    if (doc.failing) this.#registry.failing?.take(identity, doc.failing, this.#now());
    // Card AW1: a wall this node copied from the holder closes when the holder's own document stops listing it.
    if (!site) {
      if (doc.updatedAt !== null && doc.holder) this.clearedOnOrigin(identity, doc.holder, doc.pauses, doc.updatedAt, "hold document");
      this.#copiesByHolder(identity, doc);
      // Card ON1: what the holder says of notices this node owes.
      for (const [key, pause] of Object.entries(doc.pauses)) {
        this.#toldIn(identity, key, pause);
        // Card WR4: the owner's look at the holder's copy of a wall met here comes back to the wall.
        if (pause.metOn !== undefined && pause.metOn === this.#registry.config.node) this.#lookCameBack(identity, key, pause, this.#now());
      }
      if (identity !== ABCD_VIDEO) this.#restNoticeIn(identity, doc.breaker, this.#now(), false);
      return;
    }
    const store = this.#registry.store;
    // Card DT1: a document of a seat this node does not hold is read anyway; the turns it names count for the account here too.
    if (doc.holder !== this.#registry.config.node) this.#seatAdoptCounts(site, identity, doc, this.#now());
    const at = doc.updatedAt ?? 0;
    if (doc.runs) {
      const listed = new Set(doc.runs.map((run) => run.id));
      for (const run of store.openSeatRuns(site)) {
        if (!listed.has(run.id) && Date.parse(run.startedAt) <= at) store.updateSeatRun(run.id, { state: "failed", finishedAt: new Date(this.#now()).toISOString(), address: null, endedWhy: "handed over" });
      }
    }
    if (doc.owed) {
      const restore = store.seatRestoreOwed(site);
      if (restore && !doc.owed.restore && Date.parse(restore.owedSince) <= at) store.clearSeatRestore(site);
      const product = store.seatProductOwed(site);
      if (product && !doc.owed.product && Date.parse(product.owedSince) <= at) store.clearSeatProduct(site);
      const listed = new Set((doc.owed.switches ?? []).map((s) => s.switch));
      for (const mark of store.seatSwitchMarks()) {
        if (mark.site === site && !listed.has(mark.name) && Date.parse(mark.markedAt) <= at) store.clearSeatSwitch(site, mark.name);
      }
    }
  }

  /** Card P1d: the document's open runs and owed put-backs, taken in once each (an id or a first-found kept is never overwritten). */
  #adoptCarried(site: SeatSite, doc: HoldState): void {
    const store = this.#registry.store;
    for (const run of doc.runs ?? []) {
      const have = store.seatRun(run.id);
      if (have) {
        // Ruling 1: a node that takes the hold follows the document, not its own older rows: the run's state, checks, next check and address are the
        // document's, and a row `reconcile` ended as `handed over` (read from a document written before the run was in it) is opened again. Not a run this
        // node itself finished: one with a report, or an end other than `handed over`.
        const finished = have.reportChars !== null || (have.finishedAt !== null && !(have.state === "failed" && have.endedWhy === "handed over"));
        if (finished) continue;
        store.updateSeatRun(run.id, {
          state: run.state,
          checks: run.checks,
          nextCheckAt: new Date(run.nextCheckAt).toISOString(),
          ...(run.address !== null ? { address: run.address } : {}),
          finishedAt: run.state === "timeout" ? new Date(this.#now()).toISOString() : null,
          endedWhy: run.starting ? RUN_STARTING : null,
        });
        continue;
      }
      store.putSeatRun({
        id: run.id,
        site,
        mode: run.mode,
        caller: run.caller,
        requestId: run.requestId,
        startTurn: null,
        inputChars: run.inputChars,
        inputFnv: run.inputFnv,
        gateLen: run.gateLen,
        gateFnv: run.gateFnv,
        by: run.by,
        address: run.address,
        startedAt: new Date(run.startedAt).toISOString(),
        nextCheckAt: new Date(run.nextCheckAt).toISOString(),
        checks: run.checks,
        state: run.state,
        finishedAt: null,
        reportChars: null,
        reportFnv: null,
        endedWhy: run.starting ? RUN_STARTING : null,
      });
    }
    const owed = doc.owed;
    if (!owed) return;
    // Where this node and the document both owe a put-back and name a different value, the older is right: it is what the owner had, and the later one
    // was found after something had changed it. The row is replaced by the document's only where the document's is older.
    const restore = store.seatRestoreOwed(site);
    if (owed.restore && restore && restore.found !== owed.restore.found && owed.restore.since < Date.parse(restore.owedSince)) store.clearSeatRestore(site);
    // Card GL1: the same debt (the same time), to which the holder's turn has since added the thinking level it read.
    else if (owed.restore && restore && owed.restore.since === Date.parse(restore.owedSince)) store.levelSeatRestore(site, restore.found, owed.restore.found);
    if (owed.restore) store.oweSeatRestore(site, owed.restore.found, null, new Date(owed.restore.since), owed.restore.mode);
    const product = store.seatProductOwed(site);
    if (owed.product && product && product.product !== owed.product.found && owed.product.since < Date.parse(product.owedSince)) store.clearSeatProduct(site);
    if (owed.product) store.oweSeatProduct(site, owed.product.found, null, new Date(owed.product.since));
    for (const mark of owed.switches ?? []) {
      const have = store.seatSwitchMarks().find((m) => m.site === site && m.name === mark.switch);
      // A mark is a switch found on: one found earlier stands.
      if (!have || mark.markedAt < Date.parse(have.markedAt)) store.markSeatSwitch(site, mark.switch, new Date(mark.markedAt));
    }
  }

  /**
   * A site's turns since `since`: this node's rows and the adopted ones, each time once. Card DT1: with a client, only the turns its requests caused (this node's rows by
   * the client's request-id prefix, and the times adopted under that client).
   */
  #seatTimes(site: SeatSite, identity: string, since: number, client?: string): number[] {
    const store = this.#registry.store;
    if (client !== undefined) {
      const prefix = SEAT_CLIENTS[client];
      if (prefix === undefined) return [];
      return [...new Set([...store.seatTurnTimes(site, since, prefix), ...(store.standbyUse(identity, since)[`${SEAT_ADOPTED_KEY}:${client}`] ?? [])])].sort((a, b) => a - b);
    }
    return [...new Set([...store.seatTurnTimes(site, since), ...(store.standbyUse(identity, since)[SEAT_ADOPTED_KEY] ?? [])])].sort((a, b) => a - b);
  }

  /** Card DT1 (contract multi-node §14.2c): the day the seats' turns are counted in is the `seats` block's zone's, on every machine, not the process's. */
  #seatDay(now: number): { start: number; next: number } {
    const zone = this.#registry.config.seats?.timezone ?? ownZone();
    return { start: seatDayStart(zone, new Date(now)), next: seatNextDayStart(zone, new Date(now)) };
  }

  /**
   * Card P1c, and card DT1: the turns another holder's document says were started today, taken in, only ever adding, each time once: by the total (`route:seat`) and by
   * each client (`turns_by`). Also for the documents of the seats this node does not hold, which a standby reads anyway, so that the day's number over all the sites is the
   * account's on every machine. The counts only: a standby takes nothing else from a document.
   */
  #seatAdoptCounts(site: SeatSite, identity: string, doc: HoldState, now: number): void {
    const store = this.#registry.store;
    const midnight = this.#seatDay(now).start;
    // Card DT1: the day may be 25 h long (the autumn change): what is already held is looked for back to its start, or the first hour's times are added again at every read.
    const back = Math.min(midnight, now - 24 * HOUR_MS);
    const entry = doc.counts[SEAT_COUNT_KEY];
    if (entry) {
      const have = new Set(this.#seatTimes(site, identity, back));
      for (const at of entry.hour) {
        if (at >= now - 24 * HOUR_MS && !have.has(at)) {
          store.appendStandbyUse(identity, SEAT_ADOPTED_KEY, at);
          have.add(at);
        }
      }
      // Today's turns before the last hour are only counted: added at the start of the day, a millisecond apart, so the next adoption finds them there.
      if (entry.day > 0 && entry.dayStart > 0 && now < seatNextDayStart(this.#registry.config.seats?.timezone ?? ownZone(), new Date(entry.dayStart))) {
        const today = this.#seatTimes(site, identity, midnight).length;
        for (let i = 0; i < entry.day - today; i++) {
          let at = Math.max(entry.dayStart, midnight) + i;
          while (have.has(at)) at++;
          store.appendStandbyUse(identity, SEAT_ADOPTED_KEY, at);
          have.add(at);
        }
      }
    }
    for (const [client, times] of Object.entries(doc.turnsBy ?? {})) {
      if (SEAT_CLIENTS[client] === undefined) continue;
      const have = new Set(this.#seatTimes(site, identity, back, client));
      for (const at of times) {
        if (at >= midnight && at <= now + 5 * 60_000 && !have.has(at)) {
          store.appendStandbyUse(identity, `${SEAT_ADOPTED_KEY}:${client}`, at);
          have.add(at);
        }
      }
    }
  }

  /** Card P1c: what the last holder's document says of a web seat, taken in (only ever adding). */
  #seatAdopt(site: SeatSite, identity: string, doc: HoldState, now: number): void {
    const store = this.#registry.store;
    this.#seatAdoptCounts(site, identity, doc, now);
    const midnight = this.#seatDay(now).start;
    const open = new Set(store.seatSiteHolds(new Date(now)).filter((h) => h.site === site).map((h) => h.kind));
    for (const [key, pause] of Object.entries(doc.pauses)) {
      if (key === SEAT_LONG_KEY) {
        if (pause.until === null || pause.until > now) store.markSeatLongStop(site, new Date(pause.detectedAt ?? now));
        continue;
      }
      const kind = key === "seat:challenge" ? "challenge" : key === "seat:allowance" ? "allowance" : null;
      if (!kind || open.has(kind) || (pause.until !== null && pause.until <= now)) continue;
      store.holdSeatSite(site, kind, pause.until === null ? null : new Date(pause.until), new Date(pause.detectedAt ?? now));
      this.#registry.record({ level: "warn", profile: identity, type: "holds.pause_adopted", msg: `${identity}: ${pause.reason || "a stop"} was open on the other node and is open here too (${key})` });
    }
  }

  #pacerCounts(identity: string, state: HoldState, now: number): void {
    const midnight = startOfDay(now);
    const since = Math.min(midnight, now - HOUR_MS);
    const times = new Map<string, readonly number[]>(this.#registry.pacersOf(identity).map(({ key, pacer }) => [key, pacer.timestamps]));
    // Card HC3: a pacer is made on first use, so after a restart an engine's or a site's count was missing here until it was used again, and the node that took
    // over counted from its own lower figure (23 December 2026: `fetch` 20 there, 40 here). What the store has of today is told as well.
    for (const key of this.#registry.store.pacerKeysOf(identity, since)) if (!times.has(key)) times.set(key, this.#registry.store.pacerHistory(key, since));
    for (const [key, all] of times) {
      const countKey = countKeyOf(identity, key);
      if (!countKey) continue;
      const hour = all.filter((at) => at >= now - HOUR_MS);
      const day = all.filter((at) => at >= midnight).length;
      if (hour.length === 0 && day === 0) continue;
      state.counts[countKey] = { hour: [...hour], day, dayStart: midnight };
    }
  }

  /** Card P3: a site profile's recipe attempts (24 h) and its library pass's state. */
  #profileCounts(identity: string, state: HoldState, now: number): void {
    const profile = this.#registry.profile(identity);
    if (!profile) return;
    const attempts = this.#registry.store.standbyUse(identity, now - 24 * HOUR_MS)[SIGN_IN_KEY] ?? [];
    if (attempts.length > 0) state.counts[SIGN_IN_KEY] = { hour: attempts, day: attempts.length, dayStart: startOfDay(now) };
    if (profile.class !== "subs" || !profile.refresh) return;
    const pass = this.#registry.store.keepalive(identity);
    // Card LC4: a hold is told whatever the last run's result was, beside the last good run's times; card RF1: so is a hold about this node's own session (`local_held_since`),
    // the last good run's three times, no `heldSince`. After any other failed run the last good run's `ranAt` and `expiresAt` are told too, so a node taking the profile over
    // knows the pass's true end; its `nextDue` is the later of the good run's and the failed run's own planned next try (a wait of 6 h, LC3's 15 minutes), or the document
    // would carry a time already past and a take-over would try again at once.
    const hold = this.#registry.store.refreshHold(identity);
    const since = holdBegan(hold);
    const kept = renewalHeld(hold, profile.refresh.params[HAND_OFF_CLEARED_PARAM]);
    // Card WR1 (repair 7): the gate's own next time (a wall of this machine's) is not told: the time it replaced is.
    const passNext = nextDueTold(this.#registry, identity, pass.next_at, trustedEnd(profile, pass.expires_at, now), now);
    const own = passNext !== null && hold.next_due !== null && passNext > hold.next_due ? passNext : hold.next_due;
    const good =
      pass.last_result === "ok" ? { ran: pass.last_at, next: passNext, expires: trustedEnd(profile, pass.expires_at, now) } : { ran: hold.ran_at, next: kept ? hold.next_due : own, expires: trustedEnd(profile, hold.expires_at, now) };
    if (!good?.ran || !good.next) return;
    state.refresh = { ranAt: Date.parse(good.ran), nextDue: Date.parse(good.next), expiresAt: good.expires ? Date.parse(good.expires) : null };
    if (since !== null) {
      state.refresh.heldSince = since;
      const cleared = clearedAt(hold, profile.refresh.params[HAND_OFF_CLEARED_PARAM]);
      if (cleared !== null) state.refresh.heldClearedAt = cleared;
    }
    // Card WR3: a redeem was pressed after the last good run and nothing since has said whether it took.
    const pressed = this.#registry.store.redeemPressedAt(identity);
    if (pressed !== null && Date.parse(pressed) > state.refresh.ranAt) state.refresh.redeemPressedAt = Date.parse(pressed);
    // Card JS1: whether the owner has been told that this pass cannot be renewed.
    const told = state.refresh.expiresAt === null ? undefined : this.#registry.store.noticesTold().get(passNoticeSubject(identity, state.refresh.expiresAt));
    if (told !== undefined) state.refresh.toldAt = told;
    const article = this.#passArticle(identity, now);
    if (article) state.refresh.article = article;
  }

  /**
   * Card LS2 (contract §14.1): the one recent article address the pass's check was made with or would be, for a node with no front-page read of its own.
   * This node's own latest read of the entitlement source gives one (public address, no query, the site's own host); the newest of that and the one a
   * holder's document gave is kept, at most 7 days old. Only for a pass whose recipe is the WSJ's.
   */
  #passArticle(identity: string, now: number): { url: string; at: number } | null {
    const profile = this.#registry.profile(identity);
    if (profile?.class !== "subs" || profile.refresh?.recipe !== "bcpl-wsj") return null;
    const store = this.#registry.store;
    const day = store.frontPageIndexDays(ENTITLEMENT_SOURCE).at(-1);
    if (day) {
      const link = store.frontPageLinks(ENTITLEMENT_SOURCE, day).find(isEntitlementArticle);
      const readAt = store.frontPageReadAt(ENTITLEMENT_SOURCE, day);
      if (link && readAt) {
        let bare = link;
        try {
          const url = new URL(link);
          url.search = "";
          url.hash = "";
          bare = url.href;
        } catch {
          /* kept as it is: carriedArticle refuses it */
        }
        const own = carriedArticle({ url: bare, at: Date.parse(readAt) });
        if (own && this.#sameSite(own.url, profile.domains) && now - own.at <= ARTICLE_MAX_AGE_MS) store.setRefreshArticle(identity, own.url, own.at);
      }
    }
    const kept = store.refreshArticle(identity, now - ARTICLE_MAX_AGE_MS);
    return kept ? { url: kept.url, at: kept.seenAt } : null;
  }

  /** The address's host is one of the profile's own domains or under one. */
  #sameSite(url: string, domains: readonly string[]): boolean {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return domains.some((domain) => host === domain.toLowerCase() || host.endsWith(`.${domain.toLowerCase()}`));
    } catch {
      return false;
    }
  }

  #adoptRefresh(identity: string, pass: RefreshState): void {
    const profile = this.#registry.profile(identity);
    const { ranAt: ran, nextDue: next, expiresAt: toldEnd } = pass;
    if (profile?.class !== "subs" || !profile.refresh) return;
    // Card LS2: the document's article, if it may be carried and is this site's own and recent, whatever the pass's own state is.
    const now = this.#now();
    // Card WR1 (repair 12): an end further ahead than the pass's length allows is not adopted: it is "no end told".
    const expires = toldEnd !== null && wrongEnd(profile, toldEnd, now) ? null : toldEnd;
    if (toldEnd !== null && expires === null) warnWrongEnd(this.#registry, identity, toldEnd, "told by the other node", now);
    const farthest = farthestEnd(profile, now);
    const beyond = farthest === null ? null : iso(farthest);
    const carried = carriedArticle(pass.article);
    if (carried && profile.refresh.recipe === "bcpl-wsj" && this.#sameSite(carried.url, profile.domains) && now - carried.at <= ARTICLE_MAX_AGE_MS && carried.at <= now + 3_600_000) {
      this.#registry.store.setRefreshArticle(identity, carried.url, carried.at);
    }
    const store = this.#registry.store;
    // Card JS1: the notice about this very pass was sent by the last holder: not sent again here.
    if (pass.toldAt !== undefined && expires) store.noteNoticeTold(passNoticeSubject(identity, expires), new Date(Math.min(pass.toldAt, now)));
    if (pass.heldSince !== undefined) store.setRefreshHold(identity, { held_since: iso(Math.min(pass.heldSince, now)) });
    if (pass.heldClearedAt !== undefined && pass.heldClearedAt <= now + 60_000) store.setRefreshHold(identity, { cleared_at: iso(pass.heldClearedAt) });
    // A NEW pass made by the other node since this node's own hold began (its end lies later than the one known here) ends that hold: it was about the pass that is over, and
    // a fresh sign-in may carry the new one. The other node's checks of the same pass tell the same end and end nothing.
    const known = store.refreshHold(identity);
    // Card WR3: a good run since the press, or an end that has moved (over an hour later than the one known here), says the press took or is no longer in question; the document's own
    // word that one stands is taken only while it is later than the last good run known on either side.
    const pressedHere = store.redeemPressedAt(identity);
    // The end known here is the later of the hold row's and the keep-alive row's (a redemption raises both; a check of the other node's may have lowered neither).
    const knownEnds = [known.expires_at, store.keepalive(identity).expires_at].map((t) => trustedEnd(profile, t, now)).flatMap((t) => (t ? [Date.parse(t)] : [])).filter((t) => Number.isFinite(t));
    const movedEnd = expires !== null && knownEnds.length > 0 && expires > Math.max(...knownEnds) + 3_600_000;
    if (pressedHere !== null && (ran > Date.parse(pressedHere) || movedEnd)) store.clearRedeemPressed(identity);
    if (pass.redeemPressedAt !== undefined && pass.redeemPressedAt > ran && (known.ran_at === null || pass.redeemPressedAt > Date.parse(known.ran_at)) && !movedEnd) {
      store.setRedeemPressed(identity, iso(Math.min(pass.redeemPressedAt, now)));
    }
    const own = localHoldBegan(known);
    // Card WR1 (repair 6): compared with the end known when the hold began, not with the one a first telling of the new pass (with the old good run's time) has raised since.
    const heldFrom = trustedEnd(profile, store.localHeldEnd(identity) ?? known.expires_at, now);
    if (own !== null && ran > own && expires && heldFrom && expires > Date.parse(heldFrom) + 3_600_000) store.clearLocalRefreshHold(identity);
    // Card WR1 (the Linux worker's reading): a good check made elsewhere proves that the pass holds, not when it ends. A later end known here (the row's, or the one a redemption raised, beside the same `ran_at`) that is still
    // ahead is never lowered by an adopted one, in the row or in the document.
    const keptEnd = Math.max(...[known.expires_at, store.keepalive(identity).expires_at].map((t) => trustedEnd(profile, t, now)).map((t) => (t ? Date.parse(t) : Number.NaN)).filter((t) => Number.isFinite(t)), Number.NEGATIVE_INFINITY);
    const endMs = Number.isFinite(keptEnd) && keptEnd > now && (expires === null || keptEnd > expires) ? keptEnd : expires;
    store.setRefreshGood(identity, iso(ran), iso(next), endMs ? iso(endMs) : null);
    // Card RF1: the pass's end told by the document is this node's too, though a failed run of its own is later than the document's good one.
    // So is its planned next try, or this node would go by its own older one and try at once. A later good run of its own stands as it is.
    const here = store.keepalive(identity);
    if (here.last_at && Date.parse(here.last_at) >= ran) {
      // Card HO1: nor is that same last good run told back with a later next try: a hand-off began after it, or a run failed.
      if (here.last_result !== "ok" || Date.parse(here.last_at) === ran) store.raiseKeepaliveTimes(identity, iso(next), endMs ? iso(endMs) : null, beyond);
      return;
    }
    this.#registry.store.setKeepalive({ profile: identity, mode: "recipe", last_at: new Date(ran).toISOString(), last_result: "ok", next_at: new Date(next).toISOString(), expires_at: endMs ? new Date(endMs).toISOString() : null });
  }

  #homeArchivePacers(): void {
    const archive = this.#registry.homeArchive;
    archive.base();
    archive.kind("cdx");
    archive.kind("replay");
    // Card H2: and the primary hosts this node has a count, a stop or a robots answer for.
    for (const host of archive.primary.knownHosts()) archive.primary.pacer(host);
  }

  #abcdCounts(state: HoldState, now: number): void {
    const store = this.#registry.store;
    const day = dayKey(now);
    const starts = store
      .queryEvents({ type: "video.started", limit: 60 })
      .map((row) => Date.parse(row.at))
      .filter((at) => Number.isFinite(at) && at >= now - HOUR_MS)
      .sort((a, b) => a - b);
    const used = store.counters(DOWNLOADS_KEY, day).sessions_today;
    if (used > 0 || starts.length > 0) state.counts["route:abcd-video"] = { hour: starts, day: used, dayStart: startOfDay(now) };
  }

  #pauses(identity: string, state: HoldState, now: number): void {
    if (identity === HOME_ARCHIVE) {
      // Card H1: the one stop on archive.org; it has no wall rows, so it is the whole of this identity's pauses.
      const archive = this.#registry.homeArchive;
      const until = archive.pausedUntil(now);
      if (until > 0) state.pauses[ARCHIVE_PAUSE_KEY] = { until, reason: archive.pauseReason(now) ?? "stopped", ladderStep: 0, kind: "rate_limit" };
      else {
        // Card P1c (the H3 gap): a stop that is over is carried too (its end in the past, or 0 once an answer of another kind ended the memory), so the
        // node that takes the hold after it still stops for a day on the first request that is refused again.
        const over = archive.memory(now);
        if (over) state.pauses[ARCHIVE_PAUSE_KEY] = { until: over.until, reason: over.reason, ladderStep: 0, kind: "rate_limit" };
      }
      // Card H2: and each listed primary host's own stop, independent of the Archive's.
      for (const stop of archive.primary.stops(now)) state.pauses[primaryPauseKey(stop.host)] = { until: stop.until, reason: stop.reason, ladderStep: 0, kind: "rate_limit" };
      return;
    }
    const ownLogin = this.siteProfile(identity);
    // Card ON1 (contract multi-node §11.6e): which walls' notices are owed, and which were sent.
    const owing = new Map(this.#registry.store.deferredNotifications().map((owed) => [owed.challenge_id, Date.parse(owed.deferred_at)]));
    const told = this.#registry.store.noticesTold();
    for (const row of this.#registry.store.openChallenges(identity)) {
      if (ownLogin && row.kind === "login") continue;
      const site = registrableOf(row.url ?? "");
      const key = site ? `domain:${site}` : "profile";
      const since = owing.get(row.id);
      const sent = told.get(row.id);
      // Card ON1 (§11.6e): a wall the owner has acknowledged, on whichever machine, counts as told, from the time the owner did.
      const acknowledged = row.acknowledged_at ? Date.parse(row.acknowledged_at) : NaN;
      const wall = wallState(row, now);
      const until = wall.take ? now : wall.ownerMustLook ? null : now + wall.retryAfterSec * 1000;
      const origin = (row.url ?? "").split(/[?#]/)[0] ?? "";
      state.pauses[key] = {
        until,
        reason: `${row.kind} on ${site ?? identity}`,
        ladderStep: row.probes ?? 0,
        kind: row.kind,
        origin,
        detectedAt: Date.parse(row.detected_at),
        probedAt: row.probed_at ? Date.parse(row.probed_at) : null,
        lookedAt: row.looked_at ? Date.parse(row.looked_at) : null,
        // Card AW1: who met it: the node it was copied from, through however many, else this one.
        metOn: row.copied_from ?? this.#registry.config.node,
        ...(Number.isFinite(acknowledged)
          ? { toldAt: acknowledged }
          : since !== undefined && Number.isFinite(since)
            ? { owedSince: since }
            : sent !== undefined && Number.isFinite(sent)
              ? { toldAt: sent }
              : {}),
      };
    }
    if (identity === ABCD_VIDEO && this.#registry.store.counters(SITE_STOP_KEY, dayKey(now)).interstitials_today > 0) {
      const stop = state.pauses["domain:youtube.com"];
      state.pauses["domain:youtube.com"] = { ...(stop ?? { reason: "YouTube check", ladderStep: 0, kind: "captcha" }), until: startOfNextDay(now) };
    }
  }

  /** The largest gap this identity's own pacers keep between two navigations (jitter included), the figure a takeover waits out. */
  minGapMs(identity: string): number {
    if (identity === ABCD_VIDEO) return VIDEO_MIN_GAP_MS;
    if (identity === HOME_ARCHIVE) return CDX_GAP_MS;
    const profile = this.#registry.profile(identity);
    let gap = 0;
    if (profile) {
      gap = Math.max(gap, profile.pacing.min_interval_ms + profile.pacing.jitter_ms, profile.pacing.per_domain.min_interval_ms);
      for (const own of Object.values(profile.pacing.engines ?? {})) gap = Math.max(gap, (own.min_interval_ms ?? 0) + (own.jitter_ms ?? 0));
    }
    for (const id of engineIds()) {
      if (engineFor(id)?.profile !== identity) continue;
      const cadence = ENGINE_CADENCES[id];
      const own = profile?.pacing.engines?.[id];
      const base = cadence ? cadence.minGapMs + cadence.jitterMs : 0;
      gap = Math.max(gap, own ? (own.min_interval_ms ?? cadence?.minGapMs ?? 0) + (own.jitter_ms ?? cadence?.jitterMs ?? 0) : base);
    }
    return gap;
  }

  /* ---------- adopting ---------- */


  seed(identity: string, doc: HoldState, now: number = this.#now()): void {
    const seat = SEAT_OF[identity];
    if (seat) {
      this.#seatAdopt(seat, identity, doc, now);
      if ("holder" in doc) this.reconcile(identity, doc as HoldDocument);
      else this.#takeClearings(identity, doc.cleared ?? [], now);
      if (doc.failing) this.#registry.failing?.take(identity, doc.failing, now);
      this.#adoptCarried(seat, doc);
      return;
    }
    // Card P1c: the previous holder's ended Archive stop is ours to remember from here on.
    if (identity === HOME_ARCHIVE) {
      const over = doc.pauses[ARCHIVE_PAUSE_KEY];
      if (over && over.until !== null && over.until <= now) this.#registry.homeArchive.adoptMemory(over.until, over.reason);
    }
    this.#adoptCounts(identity, doc.counts, now, true);
    if (doc.refresh) this.#adoptRefresh(identity, doc.refresh);
    this.#takeClearings(identity, doc.cleared ?? [], now);
    if (doc.failing) this.#registry.failing?.take(identity, doc.failing, now);
    this.#adoptPauses(identity, doc.pauses, now);
    if (identity !== ABCD_VIDEO && this.#registry.profile(identity)) {
      this.#registry.breaker(identity).adopt({ openUntil: doc.breaker.openUntil ? new Date(doc.breaker.openUntil).toISOString() : null, interstitials: doc.breaker.interstitials }, now);
      this.#restNoticeIn(identity, doc.breaker, now, true);
    }
  }

  /** Card QM1 on ON1 (contract §11.6e): what the document says of the notice that the profile rests: owed since when, or sent when; neither where it went at once. */
  #restNotice(identity: string, openUntil: number): { owedSince?: number; toldAt?: number } {
    const store = this.#registry.store;
    const row = store.quietResting().find((one) => one.profile === identity);
    if (row) return { owedSince: Date.parse(row.at) };
    const told = store.noticesTold().get(restSubject(identity, openUntil));
    return told === undefined ? {} : { toldAt: told };
  }

  /**
   * Card QM1 on ON1 (§11.6e): a document says of the rest this node knows too (it ends at the same moment) that its notice was sent: it is owed here no more. `take` (this node takes
   * the identity over): one that is owed there and not sent is owed here from now on. A rest of this node's own that ends at another moment has its own notice.
   */
  #restNoticeIn(identity: string, breaker: BreakerDoc, now: number, take: boolean): void {
    const until = breaker.openUntil ?? null;
    if (until === null || until <= now || !this.#registry.profile(identity)) return;
    const own = this.#registry.breaker(identity).state(now).openUntil;
    if (!own || Date.parse(own) !== until) return;
    const store = this.#registry.store;
    const subject = restSubject(identity, until);
    const owed = store.quietResting().some((one) => one.profile === identity);
    const believed = (ms: number | undefined): ms is number => ms !== undefined && ms > 0 && ms <= now + 5 * 60_000;
    if (believed(breaker.toldAt)) {
      store.noteNoticeTold(subject, new Date(Math.min(breaker.toldAt, now)));
      if (!owed) return;
      store.clearResting(identity);
      this.#registry.record({ level: "info", profile: identity, type: "notify.told_elsewhere", msg: `${identity} is resting: the hold document says its notice was sent at ${new Date(breaker.toldAt).toISOString()}; not sent from here` });
      return;
    }
    if (!take || owed || !believed(breaker.owedSince) || store.noticesTold().has(subject)) return;
    store.oweResting(identity, 0, null, new Date(breaker.owedSince));
    this.#registry.record({ level: "info", profile: identity, type: "notify.owed_taken", msg: `${identity} is resting: the notice was owed since ${new Date(breaker.owedSince).toISOString()} and is owed here now` });
  }

  mergeStandby(identity: string, use: Record<string, number[]>, pauses: HoldState["pauses"], now: number = this.#now(), from?: string, origins?: OriginWords): void {
    // Card P1c: a web seat's standby makes no turns (every one is refused as used elsewhere); there is nothing of its to add.
    if (SEAT_OF[identity]) return;
    const counts: Record<string, CountEntry> = {};
    for (const [key, times] of Object.entries(use)) counts[key] = { hour: times, day: 0, dayStart: 0 };
    this.#adoptCounts(identity, counts, now, false);
    this.#adoptPauses(identity, pauses, now, from, origins);
  }

  #takeClearings(identity: string, records: readonly ClearedDoc[], now: number): void {
    const store = this.#registry.store;
    const node = this.#registry.config.node;
    const others = records.filter((r) => r.by !== node && r.at > 0 && r.at >= now - CLEARED_KEEP_MS && r.at <= now + 5 * 60_000);
    for (const record of others) store.noteWallClearing({ identity, metOn: record.metOn, wall: record.wall, detectedAt: record.detectedAt, at: record.at, how: record.how, by: record.by });
    if (others.length === 0) return;
    const site = SEAT_OF[identity];
    const said = (record: ClearedDoc): string => `cleared on ${record.by} at ${new Date(record.at).toISOString()} ${record.how === "look" ? "by the owner's look" : "by a probe that passed"}: its hold document records it`;
    if (site) {
      for (const hold of store.seatSiteHolds(new Date(now))) {
        if (hold.site !== site || hold.kind !== "challenge") continue;
        const heldAt = Date.parse(hold.heldAt);
        const record = others.find((r) => r.wall === "seat:challenge" && r.detectedAt === heldAt && r.at > heldAt && r.how === "look");
        if (!record) continue;
        store.clearSeatSiteHold(site, "challenge", new Date(now));
        this.#registry.record({ level: "info", profile: identity, type: "holds.wall_cleared", msg: `${identity}: the check on ${site} ${said(record)}` });
      }
      const stop = store.seatLongStops().find((row) => row.site === site);
      if (stop) {
        const stoppedAt = Date.parse(stop.stoppedAt);
        const record = others.find((r) => r.wall === SEAT_LONG_KEY && r.detectedAt === stoppedAt && r.at > stoppedAt && r.how === "look");
        if (record) {
          store.clearSeatLongStop(site);
          this.#registry.record({ level: "info", profile: identity, type: "holds.wall_cleared", msg: `${identity}: the long-run stop on ${site} ${said(record)}` });
        }
      }
      return;
    }
    for (const row of store.openChallenges(identity)) {
      // Card CW1: a copy closes on a record of the node it was copied from, written by that node itself (`metOn` and `by`: its own word, not a clearing of a copy
      // by another machine, which is nobody's word about the wall); a wall this node met itself on one that names this node. The same wall (key and `detected_at`), the same rule for a stop that waits for the owner's look. Never a `login` wall.
      if (row.kind === "login") continue;
      const origin = row.copied_from || node;
      const detected = Date.parse(row.detected_at);
      const probed = row.probed_at ? Date.parse(row.probed_at) : 0;
      if (!Number.isFinite(detected)) continue;
      const failed = Math.max(detected, Number.isFinite(probed) ? probed : 0);
      const site = registrableOf(row.url ?? "");
      const key = site ? `domain:${site}` : "profile";
      // §11.6: a stop that waits for the owner's look is ended only by it, never by a probe that passed on another machine.
      const wall = wallState(row, now);
      const needsLook = "ownerMustLook" in wall && wall.ownerMustLook;
      // Card CW1 (the second reading): a `look` is the owner's own and closes a copy whoever wrote it (as it does the original, §11.6: the owner's look on the holder's copy is the owner's look at the wall); a probe's record only from the node that met it.
      // Card WL3: and a wall this node met itself closes on a `look` alone: a `probe` is another machine's browser, not this node's (§11.6b).
      const record = others.find((r) => r.metOn === origin && (row.copied_from ? r.by === origin || r.how === "look" : r.how === "look") && r.wall === key && r.detectedAt === detected && r.at > failed && (!needsLook || r.how === "look"));
      if (!record) continue;
      this.#registry.resolveChallengeAs(row.id, "auto", said(record));
    }
  }

  /**
   * Card AW1 (23 December 2026): a wall copied from `from` closes when that node says it is gone. `listed` is what that node's own word lists as open now (its
   * hold document's pauses, or its fresh heartbeat's `standbyPauses` for the identity: absent is empty), `at` when that word was written. A row is closed only
   * if it was copied from that node, is older than the word (a wall that node met after writing it is not contradicted by it), and has not been met here
   * (raising it here clears the mark): `auto`, with the reason. Never a `login` wall (a site profile's are each node's own).
   */
  clearedOnOrigin(identity: string, from: string, listed: HoldState["pauses"], at: number, via: string): void {
    if (!(at > 0)) return;
    const store = this.#registry.store;
    for (const row of store.openChallenges(identity)) {
      if (row.copied_from !== from || row.kind === "login") continue;
      const detected = Date.parse(row.detected_at);
      if (!Number.isFinite(detected) || detected >= at) continue;
      const site = registrableOf(row.url ?? "");
      if ((site ? `domain:${site}` : "profile") in listed) continue;
      this.#registry.resolveChallengeAs(row.id, "auto", `cleared on ${from}: its ${via} no longer lists it`);
    }
  }

  /**
   * Card CW1 (docs/third-machine.md, fault 3): a copy of a wall met on a third node closes on the word of the node that holds the identity, as the copy
   * of the holder's own wall does (AW1), on every machine that has it, holder or not. The holder's document lists what it holds open; a copy this node has
   * seen it list (once, an event: `holds.wall_listed`) and that it no longer lists is gone there, and its origin's own word (which a standby does not read) is
   * not needed. Never a wall this node has not seen it list (it may not have taken it in yet), never a `login` wall, never one this node met itself, and only from
   * a document whose hold is still running. In doubt it stays.
   */
  #copiesByHolder(identity: string, doc: HoldDocument): void {
    if (!doc.holder || doc.holder === this.#registry.config.node || doc.holdUntil <= this.#now() || doc.countsUnread || doc.updatedAt === null) return;
    const store = this.#registry.store;
    for (const row of store.openChallenges(identity)) {
      if (!row.copied_from || row.copied_from === doc.holder || row.kind === "login") continue;
      const detected = Date.parse(row.detected_at);
      if (!Number.isFinite(detected)) continue;
      // A stop that waits for the owner's look is closed by a record only, never by what a document leaves out.
      const waiting = wallState(row, this.#now());
      if ("ownerMustLook" in waiting && waiting.ownerMustLook) continue;
      const mark = `${row.id}|${doc.holder}`;
      const site = registrableOf(row.url ?? "");
      const pause = doc.pauses[site ? `domain:${site}` : "profile"];
      const listed = pause !== undefined && (pause.detectedAt === undefined || pause.detectedAt === detected);
      // The same holder's, not another's: a holder that changed between has not listed it yet where its first document leaves it out.
      const seen = store.eventWords(identity, WALL_LISTED, row.detected_at, iso(this.#now() + 60_000)).some((msg) => msg.startsWith(`${row.id}: ${doc.holder}'s `));
      if (listed) {
        // Card CW1 (the second reading): "two documents in a row" starts again when any holder's document lists the wall in between.
        for (const key of [...this.#absent.keys()]) if (key.startsWith(`${row.id}|`)) this.#absent.delete(key);
        if (!seen) this.#registry.record({ level: "info", profile: identity, type: WALL_LISTED, msg: `${row.id}: ${doc.holder}'s hold document lists this copy of a wall met on ${row.copied_from}` });
        continue;
      }
      if (!seen) continue;
      // Two different documents in a row that leave it out (a later one than the first that did).
      const first = this.#absent.get(mark);
      if (first === undefined || !(doc.updatedAt > first)) {
        if (first === undefined) this.#absent.set(mark, doc.updatedAt);
        continue;
      }
      this.#absent.delete(mark);
      this.#registry.resolveChallengeAs(row.id, "auto", `cleared: the hold document of ${doc.holder} no longer lists this copy of a wall met on ${row.copied_from}`);
    }
  }

  /** Card CW1: for a copy and its holder, the `updatedAt` of the first document in a row that left it out. */
  readonly #absent = new Map<string, number>();

  /** `withDay`: also bring today's count up to the document's, where the document's day is still this node's day. */
  #adoptCounts(identity: string, counts: Record<string, CountEntry>, now: number, withDay: boolean): void {
    const registry = this.#registry;
    for (const [countKey, entry] of Object.entries(counts)) {
      if (identity === ABCD_VIDEO) {
        if (countKey === "route:abcd-video") this.#adoptVideo(entry, now, withDay);
        continue;
      }
      if (countKey === SIGN_IN_KEY) {
        const have = new Set(registry.store.standbyUse(identity, now - 24 * HOUR_MS)[SIGN_IN_KEY] ?? []);
        for (const at of entry.hour) if (at >= now - 24 * HOUR_MS && !have.has(at)) registry.store.appendStandbyUse(identity, SIGN_IN_KEY, at);
        continue;
      }
      const key = pacerKeyOf(identity, countKey);
      if (!key) continue;
      registry.mergeHistory(key, entry.hour);
      if (!withDay || entry.day <= 0 || entry.dayStart <= 0 || now >= startOfNextDay(entry.dayStart)) continue;
      // Today's navigations before the last hour are not listed, only counted: they are added at the start of the day, one millisecond apart so
      // that the next adoption of the same document finds them already there and adds nothing.
      const midnight = startOfDay(now);
      const have = registry.store.pacerHistory(key, midnight).length;
      const extra = entry.day - have;
      if (extra <= 0) continue;
      // Card HC2: each at a time no row has yet (a second adoption's rows are not the first one's: `mergeHistory` would take them for the same navigations
      // and add too few, and a hand-over would lower the count).
      const taken = new Set(registry.store.pacerHistory(key, now - 24 * HOUR_MS));
      const rows: number[] = [];
      for (let at = Math.max(entry.dayStart, midnight); rows.length < extra; at++) if (!taken.has(at)) rows.push(at);
      registry.mergeHistory(key, rows);
    }
  }

  #adoptVideo(entry: CountEntry, now: number, withDay: boolean): void {
    const store = this.#registry.store;
    const last = entry.hour.at(-1);
    if (last !== undefined) this.#video()?.seedLastStart(last);
    if (!withDay || entry.dayStart <= 0 || now >= startOfNextDay(entry.dayStart)) return;
    const used = store.counters(DOWNLOADS_KEY, dayKey(now)).sessions_today;
    const extra = Math.min(entry.day, VIDEO_DAILY_LIMIT) - used;
    if (extra > 0) store.increment(DOWNLOADS_KEY, "sessions_today", extra, dayKey(now));
  }

  /**
   * Card WR4 (contract multi-node §11.6): the owner's look at another node's COPY of a wall this node met counts here, as made here. The pause names this node as the one that met it
   * (`metOn`); this node has its own row for that very wall (same site, the same `detectedAt`: a look at a copy of an older wall never lands on a newer one); the look is later than the row's
   * own and its time has come (one from a clock that is ahead waits). The ladder then takes one try at once, as after a look made here, and what the gate put off (the pass's check, a visit) comes at the next tick. The
   * row stays open: only a page that comes through, or the owner's own answer here, closes it.
   */
  #lookCameBack(identity: string, key: string, pause: Pause, now: number): void {
    if (!pause.lookedAt || pause.detectedAt === undefined || !key.startsWith("domain:")) return;
    const site = key.slice("domain:".length);
    const store = this.#registry.store;
    const row = store.openChallenges(identity).find((own) => !own.copied_from && (registrableOf(own.url ?? "") ?? null) === site && Date.parse(own.detected_at) === pause.detectedAt);
    if (!row || (row.looked_at && pause.lookedAt <= Date.parse(row.looked_at))) return;
    // A look later than now (the other machine's clock is ahead) is not applied yet, and then with its own time, never clamped to now: clamped, it would be later than the row's own look at
    // every document until the clock caught up, and each time a try had been refused in between, the ladder would let another one go.
    if (pause.lookedAt > now) return;
    const at = pause.lookedAt;
    store.noteOwnerLooked(row.id, new Date(at));
    releaseCheckAfterLook(this.#registry, identity, now);
    releaseVisitsAfterLook(this.#registry, row, now);
    this.#registry.record({ level: "info", profile: identity, type: "holds.look_came_back", msg: `${row.id}: the owner's look at ${pause.metOn === undefined ? "the other node's" : "the"} copy of this wall (${site}) at ${new Date(at).toISOString()} counts here` });
  }

  /**
   * Card WR4: the time of this machine's last good page of that site, ms (0 when none is known): for a pass, its last good run (the row's, whichever node made it); for an ordinary
   * profile, the last good visit of its own keep-alive or of a site of its on that registrable domain. Pages read for clients are not counted (no record of them is kept per site).
   */
  #lastGoodPageAt(identity: string, site: string | null): number {
    const registry = this.#registry;
    const profile = registry.profile(identity);
    if (profile?.class !== "subs") return 0;
    const at = (row: { last_result: string | null; last_at: string | null }): number => (row.last_result === "ok" && row.last_at ? Date.parse(row.last_at) || 0 : 0);
    const times: number[] = [];
    if (profile.refresh) times.push(at(registry.store.keepalive(identity)));
    else if (profile.keepalive && site !== null && registrableOf(profile.keepalive.url) === site) times.push(at(registry.store.keepalive(identity)));
    for (const entry of profile.sites) {
      if (entry.keepalive && site !== null && registrableOf(entry.keepalive.url) === site) times.push(at(registry.store.siteKeepalive(identity, entry.id)));
    }
    return Math.max(0, ...times);
  }

  /** Card WL2 (contract §11.6c): a copy of this wall (the same node, moment and site) was closed here by a clean read of its page. Another `detected_at` is another wall. */
  #readHere(identity: string, from: string, detectedAt: string, site: string | null): boolean {
    const store = this.#registry.store;
    return store.closedCopies(identity, from, detectedAt).some((row) => {
      if ((registrableOf(row.url ?? "") ?? null) !== site || !row.resolved_at) return false;
      const closed = Date.parse(row.resolved_at);
      return store.eventWords(identity, WALL_READ_HERE, iso(closed - 60_000), iso(closed + 60_000)).some((msg) => msg.startsWith(`${row.id}:`));
    });
  }

  /**
   * Card WL2 (contract §11.6c): a wall taken in before the mark of card AW1 existed (migration 085) has none, so nothing closes it as a copy. It gets the
   * mark once, and only where it is certain: an open row, not `login`, taken in (`holds.pause_adopted`) after its `detected_at` and before the migration (a
   * later one had the mark, and lost it only by being met here), with no detection of its own at that moment, one peer, so that its name is certain, and no try made here,
   * or exactly one, during a run of a page source of that very address that ended `ok`. In doubt it stays as it is. Never by comparing times with the
   * other node's list: that would be as true of this node's own rows.
   */
  markOldCopies(): number {
    const { store, config } = this.#registry;
    const before = store.migrationAppliedAt("085-challenge-copied-from");
    const peers = peerNodes(config.holds.peers).filter((node) => node !== config.node);
    const peer = peers.length === 1 ? peers[0]! : null;
    if (!before || !peer) return 0;
    let marked = 0;
    for (const identity of config.holds.identities) {
      for (const row of store.openChallenges(identity)) {
        const detected = Date.parse(row.detected_at);
        if (row.copied_from || row.kind === "login" || !Number.isFinite(detected) || row.detected_at >= before) continue;
        const site = registrableOf(row.url ?? "");
        const key = site ? `domain:${site}` : "profile";
        if (!store.eventWords(identity, "holds.pause_adopted", row.detected_at, before).some((msg) => msg.endsWith(`(${key})`))) continue;
        if (store.eventWords(identity, "challenge.detected", iso(detected - 2_000), iso(detected + 2_000)).some((msg) => msg.includes(site ?? ""))) continue;
        if (!this.#triedOnlyWell(identity, row)) continue;
        // Once: a row marked before and met here since has lost the mark for good.
        if (store.eventWords(identity, "holds.wall_marked", row.detected_at, iso(this.#now() + 60_000)).some((msg) => msg.startsWith(`${row.id}:`))) continue;
        store.setCopiedFrom(row.id, peer);
        marked += 1;
        this.#registry.record({ level: "info", profile: identity, type: "holds.wall_marked", msg: `${row.id}: ${row.kind} on ${site ?? identity} was taken in from ${peer} before copies were marked, and is marked now` });
      }
    }
    return marked;
  }

  /** Card WL2: no try of this wall here, or one, made while a page source of that very address was being read by a run that ended `ok`. */
  #triedOnlyWell(identity: string, row: Challenge): boolean {
    if (row.looked_at) return false;
    if (!row.probed_at) return (row.probes ?? 0) === 0;
    if (row.probes !== 1) return false;
    const { store, config } = this.#registry;
    const at = iso(Date.parse(row.probed_at));
    const sources = [...(config.front_page?.sources ?? []), ...(config.pages ?? []).flatMap((page) => page.sources)];
    return sources.some((source) => source.profile === identity && samePage(source.url, row.url ?? "", { query: false }) && store.frontPageReadOkAt(source.id, at));
  }

  /**
   * Card CW1: this node knows that a copy another standby lists of a wall met on `pause.metOn` is no longer a wall: it had that very wall (the same node and
   * `detected_at`) and it was closed here; or a clearing's record names it (that node's own, later than the wall); or that node's own heartbeat, written after the
   * wall's `detected_at` and able to speak of this identity, no longer lists it. Otherwise it does not know, and the copy stands.
   */
  #knowsBetter(identity: string, key: string, pause: Pause, now: number, origins?: OriginWords): boolean {
    const met = pause.metOn;
    const detected = pause.detectedAt;
    if (met === undefined || detected === undefined || !Number.isFinite(detected)) return false;
    const store = this.#registry.store;
    if (store.closedCopies(identity, met, iso(detected)).length > 0) return true;
    if (store.wallClearings(identity, now - CLEARED_KEEP_MS).some((r) => r.metOn === met && r.by === met && r.wall === key && r.detectedAt === detected && r.at > detected)) return true;
    const word = origins?.(met);
    if (!word || !(word.at > detected)) return false;
    const there = word.listed[key];
    return there === undefined || (there.detectedAt !== undefined && there.detectedAt !== detected);
  }

  #adoptPauses(identity: string, pauses: Record<string, Pause>, now: number, from?: string, origins?: OriginWords): void {
    if (identity === HOME_ARCHIVE) {
      // Card H1: the other node's stop is ours as well, its later end kept; nothing else is a pause of this identity.
      const stop = pauses[ARCHIVE_PAUSE_KEY];
      if (stop && stop.until !== null) this.#registry.homeArchive.adoptPause(stop.until, stop.reason || "stopped on the other node");
      for (const [key, pause] of Object.entries(pauses)) {
        if (key.startsWith(PRIMARY_PAUSE_PREFIX) && pause.until !== null) this.#registry.homeArchive.primary.adopt(key.slice(PRIMARY_PAUSE_PREFIX.length), pause.until, pause.reason || "stopped on the other node");
      }
      return;
    }
    const store = this.#registry.store;
    const ownLogin = this.siteProfile(identity);
    // Card P3: on a site profile a `login` wall is its own node's: one read from the other is not taken in, and this node's own does not stand
    // for another kind of wall on the same site.
    const open = store.openChallenges(identity).filter((row) => !(ownLogin && row.kind === "login"));
    for (const [key, pause] of Object.entries(pauses)) {
      if (ownLogin && pause.kind === "login") continue;
      if (identity === ABCD_VIDEO && key === "domain:youtube.com" && pause.until !== null && pause.until > now) {
        if (store.counters(SITE_STOP_KEY, dayKey(now)).interstitials_today === 0) store.increment(SITE_STOP_KEY, "interstitials_today", 1, dayKey(now));
      }
      // Card AW1: a wall this node met itself comes back to it as another node's copy of it: never taken in again (its own row is its word).
      if (pause.metOn !== undefined && pause.metOn === this.#registry.config.node) {
        // Card ON1: but a notice of it that the document says was sent is not owed here any more.
        this.#toldIn(identity, key, pause);
        // Card WR4: the owner's look at that node's copy of this node's own wall comes back to the wall: that very wall (same `detectedAt`), a look later than the row's own, never a close.
        this.#lookCameBack(identity, key, pause, now);
        continue;
      }
      // Card CW1: a wall is taken in from a standby's heartbeat from the node that met it. A pause that names another node as the one that met it is that
      // standby's copy: it is skipped only where this node knows better (`#knowsBetter`), else it is the only word there is of a wall whose origin is off, and
      // it is taken in, once. It brought back, at every renewal, a wall closed here once the origin had cleared it. A pause with no `metOn` (an older
      // build's) cannot be told, and is taken as it was.
      if (from !== undefined && pause.metOn !== undefined && pause.metOn !== from && this.#knowsBetter(identity, key, pause, now, origins)) continue;
      const site = key.startsWith("domain:") ? key.slice("domain:".length) : null;
      const challenge: Challenge = newChallengeFrom(identity, pause, KINDS, pause.metOn);
      // Card WL2: that very wall was taken in before, and its own page has been read clean here since: it is the other node's alone. So it is not taken in again, and
      // it gives nothing to another row either: a refusal met here later is a new wall, whose ladder starts from the start.
      if (pause.metOn !== undefined && pause.detectedAt && this.#readHere(identity, pause.metOn, challenge.detected_at, site)) continue;
      const here = open.find((row) => (registrableOf(row.url ?? "") ?? null) === site);
      if (here) {
        // The same wall is already open here: only what is stricter comes across.
        if ((pause.ladderStep ?? 0) > (here.probes ?? 0) && pause.probedAt) store.noteWallProbe(here.id, pause.ladderStep, new Date(pause.probedAt));
        if (pause.lookedAt && (!here.looked_at || pause.lookedAt > Date.parse(here.looked_at))) store.noteOwnerLooked(here.id, new Date(pause.lookedAt));
        this.#toldIn(identity, key, pause);
        // Card ON1 (§11.6e): the copy was taken in before the notice was owed (the send was still being tried): if the pause is that very wall (the copy of what it names, the same moment),
        // with no owed row and not told or acknowledged here, the notice is taken in now. Never for another wall on the same site. Read again, it finds the row and does nothing more.
        if (pause.metOn !== undefined && here.copied_from === pause.metOn && pause.detectedAt !== undefined && Date.parse(here.detected_at) === pause.detectedAt && !here.acknowledged_at && store.deferredNotification(here.id) === null && !store.noticesTold().has(here.id)) {
          this.#takeNotice(here, pause, now);
        }
        continue;
      }
      // Card WR4: a wall detected before this machine's last good page of that site (for a pass: its last good run) is not a wall here: the page came through since. Taken in again, it would
      // bring back at every document a copy that a good check had just closed, while the origin's row stays open.
      if (pause.detectedAt !== undefined && pause.detectedAt <= this.#lastGoodPageAt(identity, site)) continue;
      store.insertChallenge(challenge);
      this.#takeNotice(challenge, pause, now);
      if (pause.ladderStep > 0 && pause.probedAt) store.noteWallProbe(challenge.id, pause.ladderStep, new Date(pause.probedAt));
      if (pause.lookedAt) store.noteOwnerLooked(challenge.id, new Date(pause.lookedAt));
      this.#registry.record({ level: "warn", profile: identity, type: "holds.pause_adopted", msg: `${identity}: ${pause.reason || "a stop"} was open on the other node and is open here too (${key})` });
    }
  }

  /**
   * Card ON1 (contract multi-node §11.6e): a wall taken in as this node's copy brings the notice with it. `toldAt`: the notice was sent, and this copy keeps that (its own snapshot
   * says so on). `owedSince` and no `toldAt`: the notice is owed, so this node owes it from now on, by the rules a notice has here (quiet hours, the wall still open, the waits after a
   * failed send): a row of the owed notices, with the time it was first owed. Neither: nothing is owed. A time that cannot be believed is not.
   */
  #takeNotice(copy: Challenge, pause: Pause, now: number): void {
    const store = this.#registry.store;
    const believed = (ms: number | undefined): ms is number => typeof ms === "number" && Number.isFinite(ms) && ms > 0 && ms <= now + 5 * 60_000;
    if (believed(pause.toldAt)) {
      store.noteNoticeTold(copy.id, new Date(pause.toldAt));
      return;
    }
    if (!believed(pause.owedSince)) return;
    store.deferNotification(copy.id, new Date(pause.owedSince));
    this.#registry.record({ level: "info", profile: copy.profile, type: "notify.owed_taken", msg: `${copy.id}: the notice of this wall (met on ${pause.metOn ?? "another node"}) was owed since ${new Date(pause.owedSince).toISOString()} and is owed here now` });
  }

  /**
   * Card ON1: a hold document names a wall this node owes a notice of, with `toldAt`: the notice was sent, so the row of it goes (the wall, key, `detectedAt` and the node that met it
   * the same). Never a wall it names with `owedSince` only, and never one the document does not name.
   */
  #toldIn(identity: string, key: string, pause: Pause): void {
    const toldAt = pause.toldAt;
    if (typeof toldAt !== "number" || !Number.isFinite(toldAt) || toldAt <= 0 || pause.detectedAt === undefined) return;
    const store = this.#registry.store;
    const node = this.#registry.config.node;
    for (const row of store.openChallenges(identity)) {
      if (row.kind === "login") continue;
      const site = registrableOf(row.url ?? "");
      if ((site ? `domain:${site}` : "profile") !== key || Date.parse(row.detected_at) !== pause.detectedAt) continue;
      if (pause.metOn !== undefined && pause.metOn !== (row.copied_from ?? node)) continue;
      if (store.deferredNotification(row.id) === null) continue;
      store.clearDeferredNotification(row.id);
      store.noteNoticeTold(row.id, new Date(Math.min(toldAt, this.#now())));
      this.#registry.record({ level: "info", profile: identity, type: "notify.told_elsewhere", msg: `${row.id}: the hold document says its notice was sent at ${new Date(toldAt).toISOString()}; not sent from here` });
    }
  }

  /* ---------- a standby's use, for the heartbeat ---------- */

  standbyUse(identity: string, now: number = this.#now()): Record<string, number[]> {
    const use = this.#registry.store.standbyUse(identity, now - 24 * HOUR_MS);
    // Card P1c: the turns taken in from a holder are not this node's own use, and are not said as such.
    for (const key of Object.keys(use)) if (key === SEAT_ADOPTED_KEY || key.startsWith(`${SEAT_ADOPTED_KEY}:`)) delete use[key];
    return use;
  }
}
