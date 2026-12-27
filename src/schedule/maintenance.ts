/**
 * The two things that happen on a clock rather than in response to a request:
 * closing a breaker whose cooldown has elapsed, and resetting the `anon`
 * profile on its schedule.
 *
 * Like the keep-alive scheduler, this checks what is due rather than holding a
 * timer per profile, so a config reload or a restart cannot strand one. And
 * like keep-alive, a profile seen for the first time is *scheduled* rather than
 * acted on, so starting the daemon never wipes a profile as a side effect.
 */
import { holdsTheCheck } from "../challenge/check-gate.ts";
import { resetProfile } from "../api/actions.ts";
import { runEngine } from "../consumers/googlong/fetch.ts";
import { engineFor } from "../engines/index.ts";
import { dueEngine, probeEngine, scheduleUnseen, type ProbeOutcome, probeParams } from "./engine-probe.ts";
import { ABANDON_AFTER_MS, oneOffOnAnon } from "../registry/index.ts";
import type { StoreBackup } from "../store/backup.ts";
import type { Logger } from "../logging.ts";
import type { Registry } from "../registry/index.ts";
import type { Challenge } from "../store/index.ts";
import { maySleep } from "../chrome/sleep.ts";
import { parseDuration } from "../config/duration.ts";

export interface MaintenanceOptions {
  registry: Registry;
  logger: Logger;
  tickMs?: number;
  /** The store's daily copy; absent, none (the daemon passes storeBackupDir's, so a test never writes to the drive). */
  backup?: StoreBackup;
}

export interface MaintenanceTick {
  breakers_closed: string[];
  profiles_reset: string[];
  challenges_abandoned: string[];
  /** Of those, the ones the daemon acknowledged too: a one-off read's on anon (plan 29 October 2026). */
  challenges_acknowledged: string[];
  /** Rows of pacing history older than a day, deleted on this tick. */
  pacer_rows_pruned: number;
  /**
   * Expired consumer cache rows and expired §4.9 resolve tokens, deleted on
   * this tick.
   *
   * `forgetExpiredResponses` had existed since M9 with no caller, so the
   * response cache was swept by nothing: a row is ignored once it is past its
   * lifetime and then kept forever. Adding a second table with the same
   * lifetime and the same unswept fate is what made it worth noticing.
   */
  consumer_rows_forgotten: number;
  /** Challenge ids whose notification had been waiting for quiet to end. */
  deferred_notified: string[];
  /** The engine checked on this tick, if one was due. */
  engine_probed: ProbeOutcome | null;
  /** Profiles put to sleep on this tick for having been idle long enough. */
  profiles_slept: string[];
  /** The store's daily backup, when this tick took it or tried to: the file, or why not. */
  store_backup: string | null;
}

/**
 * How long a Chrome that nobody asked for is left up, M21's grace rule.
 *
 * Ten minutes rather than a minute: a restart is often followed within seconds
 * by the owner looking at the dashboard and pressing something, and sleeping
 * nine profiles out from under that would make the daemon feel broken even
 * though every one of them would wake in under a second.
 */
export const GRACE_MS = 10 * 60_000;

/**
 * Card SL1: how long a "no" of the sleep check holds, per profile.
 *
 * A profile whose jar says `session_cookies` (and which no sleep can verify, since the verdict refuses the sleep) was
 * asked again at every tick once its window had passed: one CDP read, one event and one store write a minute for as long
 * as the Chrome stayed up (`bcpl`, 832 reads in 33 hours on the mini, 25 December 2026). The answer does not change
 * without a cause the daemon can see, so it is asked again at once after one (a visit, a restart, a sleep) and
 * otherwise after this long. It changes nothing about what may sleep.
 */
export const ASK_AGAIN_MS = 30 * 60_000;

/** Card AR1: how long a due reset may wait before it is said once. */
export const RESET_WAIT_TOLD_MS = 60 * 60_000;

export class MaintenanceScheduler {
  #registry: Registry;
  #logger: Logger;
  #tickMs: number;
  #timer: NodeJS.Timeout | null = null;
  #running = false;
  #backup: StoreBackup | null;
  /** Card AR1: when each profile's due reset was first held off, and whether the one line has been said. */
  readonly #resetWaiting = new Map<string, { since: number; told: boolean }>();
  /** Card SL1: each profile's last "no" of the sleep check, with what the profile's clock and Chrome were when it was said. */
  readonly #refused = new Map<string, { at: number; lastActive: number; startedAt: number | null }>();

  constructor(options: MaintenanceOptions) {
    this.#registry = options.registry;
    this.#logger = options.logger;
    this.#tickMs = options.tickMs ?? 60_000;
    this.#backup = options.backup ?? null;
  }

  /** Card AR1: a due reset that is held off; one info line when it has waited more than an hour, and not again until it has run. */
  #resetWaits(profile: string, why: string, now: number): void {
    const wait = this.#resetWaiting.get(profile) ?? { since: now, told: false };
    this.#resetWaiting.set(profile, wait);
    if (wait.told || now - wait.since <= RESET_WAIT_TOLD_MS) return;
    wait.told = true;
    this.#registry.record({ level: "info", profile, type: "profile.reset_waiting", msg: `the scheduled reset has waited more than an hour: ${why}` });
  }

  /**
   * Sleep a profile that has been idle longer than it is allowed to be, M21.
   *
   * The order of these checks is the design, and every one of them is a way of
   * saying "not yet" rather than "no":
   *
   * 1. **`idle_after` must be set.** Absent means never, with no default, so
   *    this feature does nothing at all until the owner has the numbers and
   *    writes one. A timer that shipped with a guess would be sleeping profiles
   *    on the strength of the least-informed judgment anyone will ever make
   *    about them.
   * 2. **Already asleep, or not running.** Nothing to do.
   * 3. **Busy.** A granted session, work in flight, or an open challenge the
   *    owner may be answering in the live view. `busyForSleep` is the same
   *    check the route uses, so the button and the clock cannot disagree.
   * 4. **Idle long enough**, measured from `lastActiveAt` — and a profile with
   *    no evidence of use is *not* treated as idle since the beginning of time.
   *    It is left alone until something happens to it, because "we have not
   *    seen it used" and "it has not been used" are the same sentence in the
   *    dangerous direction.
   * 5. **`maySleep` says yes**, freshly, against a re-read of the jar. The
   *    route does this too, and for the same reason: a card's verdict can be
   *    minutes old and a sign-in since then is exactly the case where it is
   *    wrong.
   */
  async #sleepIfIdle(
    profile: { id: string; idle_after?: string; enabled: boolean },
    now: number,
    result: MaintenanceTick,
  ): Promise<void> {
    if (!profile.enabled || profile.idle_after === undefined) return;
    if (this.#registry.isSleeping(profile.id)) return;
    if (this.#registry.supervisor(profile.id)?.state !== "running") return;
    if (this.#registry.busyForSleep(profile.id, now)) return;

    const lastActive = this.#registry.lastActiveAt(profile.id);
    if (lastActive === null) return;
    const idleFor = now - lastActive;

    /**
     * The grace rule, M21, pulled forward from M23 and widened.
     *
     * A Chrome that is up because the **daemon** put it there — the boot loop,
     * or the profile's own keep-alive — and that nobody has asked for since,
     * does not get the full window. Ten minutes, and it goes back.
     *
     * Without this, the window is unreachable in practice. `lastActiveAt`
     * includes `supervisor.startedAt`, so every restart sets every profile's
     * clock to now; with windows of two and three hours and a restart every few
     * minutes, **no profile in this daemon's history had ever slept by timer**.
     * A daily keep-alive has the same shape for a different reason: one page
     * load would hold a browser up for three hours.
     *
     * It is safe for the reason the whole design is safe — anything that
     * actually wants the profile goes through `ensureAwake`, which marks it
     * `request` and takes it out of this branch, and which starts a sleeping
     * profile in the 0.6 seconds measured under a real consumer request. The
     * worst case of getting it wrong is a wake, not a failure.
     */
    /**
     * And a profile woken only to be looked at, M25.
     *
     * Same precondition as the daemon's own reasons and a different route to
     * it: nobody asked for work, nothing ran, nothing went anywhere. The
     * owner generated eight of these in one evening — open a view, look,
     * close it — and each held roughly 450 MB for three hours on a machine that
     * was swapping.
     *
     * `upForItsOwnReasons` stays false for `look`, deliberately: a live view is
     * the owner asking, not the daemon helping itself. The two are separate
     * questions with the same answer, and folding them would lose the reason
     * the sleep line prints.
     */
    const graceApplies =
      this.#registry.upForItsOwnReasons(profile.id) ||
      this.#registry.lookedAtAndNothingHappened(profile.id);
    const allowed = graceApplies
      ? Math.min(GRACE_MS, parseDuration(profile.idle_after))
      : parseDuration(profile.idle_after);
    if (idleFor < allowed) return;

    const resolved = this.#registry.profile(profile.id);
    if (!resolved) return;
    // Card SL1: a "no" holds for ASK_AGAIN_MS while nothing has happened to the profile. A visit moves `lastActiveAt`
    // and a restart or a wake moves it and `startedAt`, so either asks again at once; a sleep ends the entry below.
    const startedAt = this.#registry.supervisor(profile.id)?.startedAt ?? null;
    const held = this.#refused.get(profile.id);
    if (held && now >= held.at && now - held.at < ASK_AGAIN_MS && held.lastActive === lastActive && held.startedAt === startedAt) return;
    const shape = await this.#registry.readCookieShape(profile.id);
    const verdict = maySleep(resolved, shape);
    if (!verdict.may_sleep) {
      // A `null` shape is nobody having looked (the browser is not connected, or has no context at that moment): that is no "no" to remember. The causes that stay, at
      // most ASK_AGAIN_MS of memory each: a config edit of `sleep` or the domains, and a session cookie gone without a navigation.
      if (shape !== null) this.#refused.set(profile.id, { at: now, lastActive, startedAt });
      return;
    }
    this.#refused.delete(profile.id);
    /**
     * `nothing_loaded` is true only while the Chrome has still loaded nothing
     * (card y, plan d0132e2). The jar read above awaited; a keep-alive or a
     * request that navigated in between has set the session cookies the verdict
     * said were not there, so ask again before stopping it.
     */
    if (verdict.reason === "nothing_loaded" && this.#registry.navigatedSinceStart(profile.id)) return;

    // Read before sleeping: `sleepProfile` clears it, so that the next Chrome
    // is judged on its own.
    const upFor = this.#registry.wokenFor(profile.id);
    /**
     * Say which clause let it go early.
     *
     * A grace that fires silently is indistinguishable from a bug that stops a
     * profile before its time, and the owner is the only one who can check
     * the sentence against what they actually did — "woken to be looked at and
     * nothing happened" is something they either recognise or dispute.
     */
    const minutes = Math.round(idleFor / 60_000);
    const why =
      upFor === "boot" || upFor === "keepalive"
        ? `${minutes} minutes up for the daemon's own ${upFor === "boot" ? "restart" : "keep-alive"} and nothing asked for it`
        : upFor === "look" && graceApplies
          ? `${minutes} minutes: woken to be looked at and nothing happened — no keep-alive, no request, nowhere navigated`
          : `idle for ${minutes} minutes`;
    await this.#registry.sleepProfile(profile.id, why);
    result.profiles_slept.push(profile.id);
    this.#logger.info(
      {
        profile: profile.id,
        idle_minutes: Math.round(idleFor / 60_000),
        reason: verdict.reason,
        // Which of the two clocks ran out, because they mean different things:
        // a full window is a profile somebody used and stopped using, and a
        // grace is one nobody ever wanted.
        up_for: upFor ?? "unknown",
      },
      "slept an idle profile",
    );
  }

  start(): void {
    if (this.#timer) return;
    // Nobody waits for a tick: what one throws is said, and the next runs. Unsaid, it would end the daemon.
    const run = () => void this.tick().catch((error: unknown) => this.#logger.error({ err: error }, "the maintenance tick failed"));
    this.#timer = setInterval(run, this.#tickMs);
    this.#timer.unref?.();
    run();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Exposed so tests can drive the clock instead of waiting on it. */
  async tick(now = Date.now()): Promise<MaintenanceTick> {
    const result: MaintenanceTick = {
      breakers_closed: [],
      profiles_reset: [],
      challenges_abandoned: [],
      challenges_acknowledged: [],
      pacer_rows_pruned: 0,
      consumer_rows_forgotten: 0,
      deferred_notified: [],
      engine_probed: null,
      profiles_slept: [],
      store_backup: null,
    };
    if (this.#running) return result;
    this.#running = true;

    try {
      // Section 9: after a day with nobody dealing with it, the daemon stops
      // waiting. The attention row stays until the owner acknowledges it,
      // so giving up is visible rather than quiet.
      const cutoff = new Date(now - ABANDON_AFTER_MS).toISOString();
      for (const stale of this.#registry.store.staleChallenges(cutoff)) {
        // Card WR1: the wall that stops a pass's check stays until it is looked at or a good run closes it.
        if (holdsTheCheck(this.#registry, stale, now)) continue;
        this.#registry.store.resolveChallenge(stale.id, "abandoned", new Date(now));
        result.challenges_abandoned.push(stale.id);
        this.#registry.record({
          level: "warn",
          profile: stale.profile,
          type: "challenge.abandoned",
          msg: `${stale.id} went unresolved for 24 hours`,
        });
        /**
         * And acknowledged, when it was a one-off read's on the anonymous
         * profile (plan 29 October 2026): a make's read or an investigation.
         * Nobody signs in to anon and the daemon never answers a check, so no
         * press of the owner's could matter; it stays in the store and in
         * the events, and leaves the attention box. A subscription profile's
         * wall stays until the owner dismisses it.
         */
        // Since 30 October 2026 most are acknowledged on raise; this catches the rest (older rows, and any raised before
        // a read's announcement upgraded them).
        if (oneOffOnAnon(this.#registry, stale) && !stale.acknowledged_at) {
          this.#registry.store.acknowledgeChallenge(stale.id, new Date(now));
          result.challenges_acknowledged.push(stale.id);
          this.#registry.record({
            level: "info",
            profile: stale.profile,
            type: "attention.acknowledged",
            msg: `challenge ${stale.id} acknowledged by the daemon: ${stale.detected_during === "assembly" ? "a bmoreTGIF make's read" : "an investigation"} met it on anon, which nobody clears`,
          });
        }
      }

      for (const profile of this.#registry.config.profiles) {
        await this.#sleepIfIdle(profile, now, result);

        if (this.#registry.breaker(profile.id).closeIfElapsed(now) === "closed") {
          result.breakers_closed.push(profile.id);
          this.#registry.record({
            level: "info",
            profile: profile.id,
            type: "policy.breaker_closed",
            msg: "cooldown elapsed",
          });
        }

        if (profile.class !== "anon" || !profile.reset) continue;

        const state = this.#registry.store.resetState(profile.id);
        if (!state.next_at) {
          this.#registry.store.setResetState({
            profile: profile.id,
            last_at: state.last_at,
            last_trigger: state.last_trigger,
            next_at: new Date(now + profile.reset.every_ms).toISOString(),
          });
          continue;
        }
        if (new Date(state.next_at).getTime() > now) continue;

        // Card AR1: asked again at each tick, with the idle sleep's own list and the page run beside it.
        const why = this.#registry.resetHeldOff(profile.id, now) ?? this.#registry.busyForSleep(profile.id, now);
        if (why !== null) {
          this.#resetWaits(profile.id, why, now);
          continue;
        }
        this.#resetWaiting.delete(profile.id);

        // A reset that a breaker trip made due and a page run held off keeps its reason: the trip's own event, newer than the last reset, says so (it survives a restart).
        const tripped = this.#registry.store.eventsAfter("profile.reset_waiting", { since: state.last_at ?? "1970-01-01T00:00:00.000Z", like: `%reset of ${profile.id} after a breaker trip%` }).length > 0;
        const outcome = await resetProfile(this.#registry, profile.id, tripped ? "breaker" : "schedule");
        if (outcome.status === 200) {
          result.profiles_reset.push(profile.id);
          this.#logger.info({ profile: profile.id }, "scheduled reset");
        } else {
          this.#logger.error({ profile: profile.id, outcome }, "scheduled reset failed");
        }
      }

      /**
       * Pacing history older than a day is older than any limit looks at, so
       * it is deleted rather than kept. The table is append-only on a path
       * that runs whenever the daemon navigates; without this it would grow
       * for as long as the daemon lives.
       */
      result.pacer_rows_pruned = this.#registry.store.prunePacerHistory(now - 24 * 3_600_000);
      // Card DT1: a day in the seats' zone is up to 25 h long (the autumn change), and the times adopted from a document for it are kept as long as the day.
      this.#registry.store.pruneStandbyUse(now - 26 * 3_600_000);

      /**
       * And the two consumer-side tables with a stated lifetime: the response
       * cache the contract promises for twenty-four hours, and the §4.9 resolve
       * tokens minted alongside it. Both were already correct on read — an
       * expired row answers null — and neither was ever deleted, because
       * `forgetExpiredResponses` was written in M9 and never called from
       * anywhere. A courtesy with a stated lifetime should stop occupying the
       * disk when the lifetime ends.
       */
      const when = new Date(now);
      result.consumer_rows_forgotten =
        this.#registry.store.forgetExpiredResponses(when) +
        this.#registry.store.forgetExpiredResolveTokens(when);

      /**
       * And anything quiet mode held back, now that quiet has ended, and the notices that could not be sent (card LC2). Driven
       * from the tick rather than from a timer at the end of quiet, for the
       * same reason everything else here is: a restart or a config reload must
       * not be able to strand it.
       */
      result.deferred_notified = await this.#registry.flushDeferredNotifications(now);
      // Card RA1b: a wall a covered standby kept silent, once this node has held the identity for 15 minutes: an attempt or a notice, one wall a tick.
      await this.#registry.askSilentWalls(now);

      /**
       * And the store's daily copy to the other drive (30 October 2026), once a day after 04:00 while that drive is
       * mounted. Said when it is made and when it fails; a day the drive is away is skipped without a word.
       */
      const copied = this.#backup ? await this.#backup.runIfDue(this.#registry.store, now) : ({ state: "not_due" } as const);
      if (copied.state === "done") {
        result.store_backup = copied.file;
        this.#registry.record({
          level: "info",
          type: "store.backed_up",
          msg: `${copied.file}: ${Math.round(copied.bytes / 1_048_576)} MB in ${copied.ms} ms, checked${copied.removed.length > 0 ? `; removed ${copied.removed.join(", ")}` : ""}`,
        });
      } else if (copied.state === "failed") {
        result.store_backup = `failed: ${copied.reason}`;
        this.#registry.record({ level: "warn", type: "store.backup_failed", msg: `the store's daily copy failed, trying again in an hour: ${copied.reason}` });
      }

      // Card QF1: what hasn't worked for days, from rows alone. Nothing else on this tick waits for it or falls with it.
      await this.#registry.failing?.tick(now).catch((error: Error) => this.#logger.error({ err: error }, "the look at what hasn't worked for days failed"));

      /**
       * And one engine's weekly question, at most one per tick so that five
       * engines are five navigations spread over five minutes rather than a
       * burst. See schedule/engine-probe.ts.
       */
      // Card L3b: `maintenance.engine_probes: false` is a node that makes no search of its own (a second node's); the mini's default is true.
      const probing = this.#registry.config.maintenance.engine_probes;
      if (probing) scheduleUnseen(this.#registry, now);
      // Card R1: an engine's probe is a use of its profile, and only the holder uses it.
      const held = (id: string) => !this.#registry.holds?.useBlocked(engineFor(id)?.profile ?? "anon", now);
      const due = probing ? dueEngine(this.#registry, now, held) : null;
      if (due) {
        const outcome = await probeEngine(this.#registry, due, {
          run: async (registry, id) => {
            const recipe = engineFor(id)!;
            return runEngine(registry, recipe, {
              q: recipe.probe!,
              page: 1,
              gl: null,
              hl: null,
              // The same params the probe computed its target from, or the two
              // would disagree about what was asked. See `probeParams`.
              params: probeParams(recipe),
            } as never);
          },
        }, now);
        result.engine_probed = outcome;
      }
    } finally {
      this.#running = false;
    }

    return result;
  }
}
