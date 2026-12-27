/**
 * Card JS1 (24 December 2026): a library pass whose renewal cannot start here must not run out in silence.
 *
 * On linuxbox the Journal's and the Times' renewals would never have started (nobody had run them there yet, card V7), and the scheduler passed them over without a
 * word. Here the machine that holds a pass asks, every few minutes and from facts it has already, whether the renewal could start: it opens no page, starts nothing and
 * changes no schedule. Where something stands in the way: one event (`refresh.passed_over`) per pass and reason, a line on the profile's card, and one notice per pass
 * when less than {@link NOTICE_BEFORE_MS} of it is left. That the notice was sent goes with the hold (`refresh.toldAt`), as a wall's does (card ON1).
 */
import type { ResolvedProfile } from "../config/load.ts";
import { passLabel } from "../failing/names.ts";
import { trustedEnd } from "./pass-end.ts";
import type { Registry } from "../registry/index.ts";
import { HAND_OFF_CLEARED_PARAM, passNoticeSubject, renewalHeld } from "./renewal-hold.ts";
import { ownZone } from "../config/zone.ts";

/** Early enough to act on: the notice goes when less than this is left of the pass. */
export const NOTICE_BEFORE_MS = 12 * 3_600_000;
/**
 * How long a renewal may be due without having been tried before that itself is said: past a queue of overdue runs, one every three minutes. Counted from this watch's
 * start where the time lies before it: a daemon that was down has had no turn yet. As long, something has to stand in the way of a pass whose end is not known here.
 */
export const LATE_MS = 3_600_000;
const EVERY_MS = 5 * 60_000;
/** A notice that could not be sent is tried again after this. */
const SEND_AGAIN_MS = 3_600_000;
/** The recipes whose renewal is made through the owner's own Chrome (`RecipeContext.browse`). */
const THROUGH_CHROME: ReadonlySet<string> = new Set(["bcpl-wsj"]);

export interface PassWatchDeps {
  registry: Registry;
  /** The owner's Chrome is open on this machine: looked at, never opened. */
  chromeRunning: () => Promise<boolean>;
  /** Whether the program that drives it can be used, as its last call left it. */
  driverState: () => { ok: true } | { ok: false; why: "signed_out" | "allowance"; until?: string };
  now?: () => number;
}

/** What stands in a renewal's way: `why` for the card and the event, `act` what the owner can do. */
interface Obstacle {
  why: string;
  act: string;
  /** The run that failed told the owner itself (`notifyOnce`), so this notice would be the second about one thing. */
  told?: boolean;
}

const when = (ms: number): string =>
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: ownZone() }).format(new Date(ms));

export class PassWatch {
  readonly #deps: PassWatchDeps;
  readonly #failedAt = new Map<string, number>();
  /** Since when something stands in the way of a pass with no known end, by profile. */
  readonly #endlessSince = new Map<string, number>();
  readonly #startedAt: number;
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(deps: PassWatchDeps) {
    this.#deps = deps;
    this.#startedAt = deps.now?.() ?? Date.now();
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.tick(), EVERY_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      for (const profile of this.#deps.registry.subsProfiles) {
        if (profile.class !== "subs" || !profile.refresh) continue;
        try {
          await this.#look(profile);
        } catch (error) {
          this.#deps.registry.record({ level: "warn", profile: profile.id, type: "refresh.watch_failed", msg: (error as Error).message });
        }
      }
    } finally {
      this.#running = false;
    }
  }

  async #look(profile: ResolvedProfile): Promise<void> {
    const { registry } = this.#deps;
    const { store } = registry;
    const now = this.#deps.now?.() ?? Date.now();
    // Only the machine that would renew it speaks.
    const obstacle = !profile.enabled || registry.holds?.useBlocked(profile.id, now) ? null : await this.#obstacle(profile, now);
    const endsAt = this.#endsAt(profile.id);
    if (!obstacle || endsAt !== null) this.#endlessSince.delete(profile.id);
    else if (!this.#endlessSince.has(profile.id)) this.#endlessSince.set(profile.id, now);
    registry.noteRenewalWaits(profile.id, obstacle ? { why: obstacle.why, ends_at: endsAt === null ? null : new Date(endsAt).toISOString() } : null);
    if (!obstacle) return;

    const nextAt = store.keepalive(profile.id).next_at;
    const due = nextAt !== null && Date.parse(nextAt) <= now;
    const near = endsAt !== null ? endsAt - now < NOTICE_BEFORE_MS : now - (this.#endlessSince.get(profile.id) ?? now) >= LATE_MS;
    if (!due && !near) return;
    const ends = endsAt === null ? "no end known" : `the pass ${endsAt > now ? "ends" : "ended"} ${new Date(endsAt).toISOString()}`;
    const msg = `${profile.class === "subs" ? profile.refresh?.recipe : ""} does not start here: ${obstacle.why}; ${ends}`;
    if (!store.queryEvents({ profile: profile.id, type: "refresh.passed_over", limit: 20 }).some((event) => event.msg === msg)) {
      registry.record({ level: "warn", profile: profile.id, type: "refresh.passed_over", msg });
    }
    if (near && !obstacle.told) await this.#tell(profile, obstacle, endsAt, now);
  }

  async #tell(profile: ResolvedProfile, obstacle: Obstacle, endsAt: number | null, now: number): Promise<void> {
    const { registry } = this.#deps;
    const subject = passNoticeSubject(profile.id, endsAt ?? 0);
    if (registry.store.noticesTold().has(subject) || now - (this.#failedAt.get(subject) ?? 0) < SEND_AGAIN_MS) return;
    // Quiet: nothing is kept; the next look asks again.
    if (await registry.quietBeforeNotice()) return;
    const label = passLabel(profile.class === "subs" ? (profile.refresh?.recipe ?? "") : "", profile.id, registry.config);
    const sent = await registry.notify(
      profile.id,
      {
        title: "onebrowser: a renewal needs a hand",
        body: `${label} can't start on ${registry.config.node}: ${obstacle.why}. ${endsAt === null ? "When the access ends is not known there" : `The access ${endsAt > now ? "ends" : "ended"} ${when(endsAt)}`}. ${obstacle.act}`,
        url: registry.dashboardUrl,
      },
      { failureSaid: this.#failedAt.has(subject) },
    );
    if (sent !== "sent") {
      this.#failedAt.set(subject, now);
      return;
    }
    this.#failedAt.delete(subject);
    registry.store.noteNoticeTold(subject, new Date(now));
    registry.holds?.urgent(profile.id);
  }

  /** The end of the last pass known here, the later of the run's own row and what the last holder's document gave; null where none is. */
  #endsAt(id: string): number | null {
    const { store } = this.#deps.registry;
    // Card WR1 (repair 13): an end that cannot be true is no end.
    const profile = this.#deps.registry.profile(id);
    const known = [store.keepalive(id).expires_at, store.refreshHold(id).expires_at].map((at) => Date.parse(trustedEnd(profile, at, Date.now()) ?? "")).filter(Number.isFinite);
    return known.length > 0 ? Math.max(...known) : null;
  }

  /**
   * Card JS1b: a used-up allowance comes back by itself, so it stands in the way only where it is not back when the renewal is made: at the next run, or, where that run
   * comes before the pass ends and so only checks it, at the end of the pass. A time not known is not in time; one that is known is, where nothing says when the renewal is.
   */
  #backInTime(id: string, until: string | undefined, now: number): boolean {
    const back = Date.parse(until ?? "");
    const needed = [Date.parse(this.#deps.registry.store.keepalive(id).next_at ?? ""), this.#endsAt(id) ?? NaN].filter(Number.isFinite);
    return needed.length > 0 ? back <= Math.max(now, ...needed) : Number.isFinite(back);
  }

  /** The next run has still to come (or has had no turn since it was due, or since this daemon started), and before the pass ends where its end is known. */
  #triesAgain(id: string, now: number): boolean {
    const next = Date.parse(this.#deps.registry.store.keepalive(id).next_at ?? "");
    return Number.isFinite(next) && now - Math.max(next, this.#startedAt) <= LATE_MS && next < (this.#endsAt(id) ?? Infinity);
  }

  async #obstacle(profile: ResolvedProfile, now: number): Promise<Obstacle | null> {
    if (profile.class !== "subs" || !profile.refresh) return null;
    const { registry } = this.#deps;
    const { store } = registry;
    const press = "Press Refresh now on its card on the dashboard.";
    if (store.operatorStops().some((row) => row.profile === profile.id)) return { why: "you stopped its profile", act: "Press Start on its card on the dashboard." };
    // Card JS1b: said in this machine's own config (`refresh.renews_here: false`): a press would start nothing, so none is asked for.
    if (!profile.refresh.renews_here) return { why: "this pass can't be renewed on this machine", act: "It is renewed when the other machine is back." };
    if (registry.firstSignInWaits(profile.id)) {
      // The Journal's pass is made through the owner's own Chrome: it must be open on that machine.
      const chrome = THROUGH_CHROME.has(profile.refresh.recipe) ? " Chrome must be open on that machine." : "";
      return { why: "it has never worked on this machine, so it waits for you to start it once", act: `${press}${chrome}` };
    }
    if (renewalHeld(store.refreshHold(profile.id), profile.refresh.params[HAND_OFF_CLEARED_PARAM])) {
      return { why: "the pass was made but did not reach this machine's own sign-in, and renewing is held until you say what to do", act: "Ask the onebrowser manager." };
    }
    if (THROUGH_CHROME.has(profile.refresh.recipe) && registry.config.browse) {
      if (registry.config.browse.devices.length === 0) return { why: "no Chrome of yours is set up for it on this machine", act: "Ask the onebrowser manager." };
      const driver = this.#deps.driverState();
      if (!driver.ok && driver.why === "signed_out") return { why: "Claude in your Chrome is signed out", act: "Sign in to the Claude extension in Chrome on that machine." };
      if (!driver.ok && !this.#backInTime(profile.id, driver.until, now)) {
        return { why: `Claude's allowance is used up${driver.until ? ` until ${when(Date.parse(driver.until))}` : ""}`, act: "It goes on by itself once there is allowance again." };
      }
      if (!(await this.#deps.chromeRunning())) return { why: "your Chrome is not open there", act: "Open Chrome on that machine and leave it open." };
    }
    // A wall on the profile has a card and a notice of its own.
    if (store.openChallenges(profile.id).length > 0) return null;
    const state = store.keepalive(profile.id);
    if (state.last_at !== null && state.last_result !== null && state.last_result !== "ok") {
      // One failed try with another before the end is the ordinary course.
      if (this.#triesAgain(profile.id, now)) return null;
      const told = store.newestEvent("notify.sent", { since: state.last_at, profile: profile.id }) !== null;
      return { why: "its last try did not go through", act: press, told };
    }
    if (state.next_at !== null && now - Math.max(Date.parse(state.next_at), this.#startedAt) > LATE_MS) return { why: `it was due ${when(Date.parse(state.next_at))} and has not started`, act: press };
    return null;
  }
}
