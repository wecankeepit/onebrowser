/**
 * What the daemon is doing right now, in words a person can read.
 *
 * The owner asked to be able to tell, from the machine itself, whether the
 * daemon is working — and the honest answer had been three windows titled
 * `about:blank`. The idle pages answer it per profile; the awareness panel
 * answers it for the machine. Both read from here, so they cannot disagree,
 * which matters most in exactly the moment someone is standing at the keyboard
 * trying to work out which to believe.
 *
 * Everything that drives a page already passes through `registry.guardFocus` —
 * keepalive, refresh, search, the googlong engine and episode fetches, and the
 * reading proxy. That was built for M13's focus rule and it turns out to be the
 * one place that knows what is running and for how long, so activity is
 * recorded there rather than in six call sites that would drift apart.
 *
 * A live view is not a page drive and is tracked separately: it is the owner
 * watching, which is the other thing they would want the panel to say.
 *
 * Card lw-restart-turns, 26 December 2026: a program's or a seat's turn, and a request taken from a queue and not yet answered, are lines too
 * (kind `work`): a restart cut a codex turn of three minutes that nothing here named. They are no page drive: the panel says nothing of them, and
 * one that ends leaves nothing to be quiet about.
 */

export type ActivityKind = "drive" | "live" | "work";

export interface Activity {
  /** "engine google_videos", "refresh pgcmls", "reading nytimes.com". */
  label: string;
  profile: string;
  startedAt: number;
  kind: ActivityKind;
}

export interface ActivityLine {
  label: string;
  profile: string;
  /** Seconds elapsed, one decimal, as the panel and the idle page print it. */
  seconds: number;
  kind: ActivityKind;
}

/**
 * How long after the last thing ends the display should still say something.
 *
 * The owner asked for a panel that disappears when the daemon goes quiet.
 * Three seconds, because a burst of consumer work arrives as a string of short
 * runs and a panel that flickered between them would be worse than none.
 */
export const LINGER_MS = 3000;

export class ActivityLog {
  #running = new Map<number, Activity>();
  #next = 1;
  #lastEndedAt: number | null = null;
  /** The same, page drives only; a live view ending is not work finishing. */
  #lastDriveEndedAt: number | null = null;
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Returns the handle to pass back when the work finishes. */
  begin(label: string, profile: string, kind: Activity["kind"] = "drive"): number {
    const id = this.#next++;
    this.#running.set(id, { label, profile, startedAt: this.#now(), kind });
    return id;
  }

  end(id: number): void {
    const ended = this.#running.get(id);
    if (!ended) return;
    this.#running.delete(id);
    if (ended.kind === "work") return;
    this.#lastEndedAt = this.#now();
    if (ended.kind === "drive") this.#lastDriveEndedAt = this.#lastEndedAt;
  }

  /** Everything running, longest first, because that is the interesting one. */
  lines(profile?: string): ActivityLine[] {
    const now = this.#now();
    return [...this.#running.values()]
      .filter((a) => profile === undefined || a.profile === profile)
      .map((a) => ({
        label: a.label,
        profile: a.profile,
        seconds: Math.round(((now - a.startedAt) / 1000) * 10) / 10,
        kind: a.kind,
      }))
      .sort((a, b) => b.seconds - a.seconds);
  }

  /** True while a page is driven or watched, or recently was. */
  busy(): boolean {
    for (const activity of this.#running.values()) if (activity.kind !== "work") return true;
    return this.#lastEndedAt !== null && this.#now() - this.#lastEndedAt < LINGER_MS;
  }

  /** When the last thing finished, for "last activity" on an idle page. */
  get lastEndedAt(): number | null {
    return this.#lastEndedAt;
  }

  /**
   * Nothing running, and nothing has finished in the last `ms`.
   *
   * Restarting the daemon under a reader is the same interruption as a stolen
   * keystroke, and on 7 September 2026 it was worse than that: a restart landed
   * mid-article on the owner's phone, took the assets out from under the
   * page they were reading, and the fresh Chrome's first request to the site
   * was the article they tapped next — which came back 403 and cost an
   * afternoon of diagnosis. The daemon knows when it is busy; it should be
   * asked before it is stopped.
   */
  quietFor(ms: number, now = this.#now()): boolean {
    if (this.#running.size > 0) return false;
    return this.#lastEndedAt === null || now - this.#lastEndedAt >= ms;
  }

  /**
   * `quietFor`, counting page drives only, 3 October 2026.
   *
   * An open live view is a line here for as long as its socket lives, and a
   * phone tab left open held a restart for twenty minutes while nobody touched
   * it. Whether a live view is busy is a question about its input, which the
   * registry keeps (`Registry.restartSafety`); this answers the rest.
   */
  drivesQuietFor(ms: number, now = this.#now()): boolean {
    for (const activity of this.#running.values()) if (activity.kind === "drive") return false;
    return this.#lastDriveEndedAt === null || now - this.#lastDriveEndedAt >= ms;
  }

  /** When the last page drive finished, for "something finished Ns ago". */
  get lastDriveEndedAt(): number | null {
    return this.#lastDriveEndedAt;
  }
}

/** "fetching tapesearch · 2.1 s" — what the owner reads at a glance. */
export function describe(line: ActivityLine): string {
  const seconds = line.seconds.toFixed(1);
  return `${line.label} · ${seconds} s`;
}
