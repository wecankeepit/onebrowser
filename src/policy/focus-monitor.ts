/**
 * A continuous record of who was frontmost, so the guard can say *when*.
 *
 * The guard as first built checked before and after an operation. That was
 * enough to hand the keyboard back, and it produced the one clue there is —
 * "engine google_videos took focus" — but the clue is weaker than it reads. A
 * before/after check cannot tell the operation that *caused* the grab from the
 * operation that merely *finished* while Chrome happened to be frontmost, and
 * on 7 September 2026 the difference mattered: nothing reproduced the grab. Not
 * the videos page itself, twice, against real Google; not any of newPage, goto,
 * fill, click, press, screenshot, createTarget or setWindowBounds; not four
 * rounds of starting and killing Chromes the way the headed suite does; and not
 * the daemon sitting idle for seven minutes with every CDP target event logged.
 *
 * Guessing further would be guessing. So this keeps one `focus watch` child
 * running and remembers the last few minutes of samples, and the guard asks it
 * a better question: was one of ours frontmost at any point *during* this
 * operation, and if so, when did it start, and what had focus in the sample
 * immediately before that. The next occurrence pins itself.
 *
 * One child process, not one per check, because the previous shape spawned a
 * GUI helper twice per operation and put three seconds into the unit suite.
 */
import type { ChildProcess } from "node:child_process";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { FOCUS_HELPER, type Front } from "./focus.ts";

export interface Sample extends Front {
  /** Milliseconds since the epoch, from the helper. */
  t: number;
}

/**
 * How long an application that refused the keyboard is left alone, M21.
 *
 * Long enough that a refusing app is asked seven times an hour rather than
 * eighteen hundred, short enough that a refusal which clears — the app gets a
 * window back, the owner clicks something — is noticed within a minute.
 */
export const REFUSAL_COOLDOWN_MS = 60_000;

/** How often the helper reports. Fine enough to place a grab, cheap enough to leave running. */
export const SAMPLE_MS = 500;
/** How much history to keep: enough to cover any operation the daemon runs. */
export const HISTORY_MS = 10 * 60_000;
/** The helper is asked for a long run and restarted when it ends. */
export const RUN_SECONDS = 3600;

export interface Grab {
  /** When one of ours first became frontmost inside the window asked about. */
  at: number;
  pid: number;
  /** Who had it in the sample before — where focus should go back to. */
  previous: Front | null;
}

export interface WatchOptions {
  /** The daemon's Chromes, asked for on every sample. */
  daemonPids?: () => readonly number[];
  /** True while the owner asked for a hand-off; the monitor stands down. */
  handoffInProgress?: () => boolean;
  /**
   * Is the owner deliberately working in **this** window?
   *
   * The monitor had exactly one exemption — a hand-off — and on 15 September
   * 2026 the owner signed in to LinkedIn through the live view instead. For
   * three minutes the monitor saw "one of ours is frontmost and no hand-off is
   * running" and **took the keyboard off them ten times** while they were
   * typing a password. That is the 6 September incident's shape: a headed
   * window, a person typing, focus moving underneath them.
   *
   * The rule was right and its evidence was too narrow. A live view open on the
   * profile whose window is frontmost is the owner driving that window on
   * purpose, and is as good a signal as the hand-off button.
   *
   * Asked per pid rather than globally, so a live view open on one profile does
   * not excuse a different profile's Chrome taking the keyboard.
   */
  operatorDriving?: (pid: number) => boolean;
  /**
   * Is the daemon itself driving this profile right now, M21?
   *
   * The message this monitor prints has always said "while nothing was
   * running", and until now nothing checked it. So a keep-alive that
   * legitimately holds the window for fourteen seconds — LinkedIn's does — got
   * its keyboard taken away at 1.5 seconds by the monitor, in the middle of the
   * operation, while the per-operation guard was already holding the note of
   * who to give it back to and would have done so when the work finished.
   *
   * Two guards for one keyboard, and they were fighting. The division is:
   * `withFocusGuard` owns a window that is frontmost **because the daemon is
   * using it**, and this monitor owns one that is frontmost for no reason
   * anybody can name. That is the whole distinction, and the sentence in the
   * message was describing it before the code did.
   */
  operationRunning?: (pid: number) => boolean;
  /** Hand the keyboard back to this pid. */
  activate?: (pid: number) => Promise<boolean>;
  /** Say what happened. */
  emit?: (event: { level: "info" | "warn"; msg: string; pid?: number }) => void;
}

/** How long one of ours may be frontmost before the monitor hands it back. */
export const RETURN_AFTER_MS = 1500;

export class FocusMonitor {
  #child: ChildProcess | null = null;
  #samples: Sample[] = [];
  #stopped = false;
  #buffer = "";
  readonly #helper: string;
  readonly #onError: ((error: Error) => void) | undefined;
  #watch: WatchOptions = {};
  #heldSince: number | null = null;
  /** Applications that refused the keyboard, and when. See the cooldown below. */
  readonly #refused = new Map<number, number>();
  #lastOther: Front | null = null;
  #returning = false;

  constructor(options: { helper?: string; onError?: (error: Error) => void } = {}) {
    this.#helper = options.helper ?? FOCUS_HELPER;
    this.#onError = options.onError;
  }

  /**
   * Watch continuously and hand the keyboard back, M13.
   *
   * The guard checks around an operation, which turned out not to be where the
   * problem lives. Measured on 7 September 2026: the daemon's Chrome does not
   * *take* focus — every operation was instrumented and none of them did — it
   * *receives* it, when whatever had the keyboard goes away and macOS activates
   * the next application it finds. A headed run reproduced that at the same
   * point twice, and it began at a moment no operation started: same window id,
   * no new window, no dialog, no popup, nothing created.
   *
   * There is nothing to prevent. A headed browser is an activatable
   * application, and an application cannot decline to be next in line. So the
   * remedy is to notice within a sample or two and give the keyboard back,
   * which is what the owner actually wants — and it covers the idle case the
   * per-operation guard never could, because nothing was running.
   */
  attend(options: WatchOptions): void {
    this.#watch = options;
  }

  /** True once samples are arriving; false on a machine with no helper built. */
  get running(): boolean {
    return this.#child !== null;
  }

  get samples(): readonly Sample[] {
    return this.#samples;
  }

  start(): void {
    if (this.#stopped || this.#child) return;
    let child: ChildProcess;
    try {
      child = spawn(this.#helper, ["watch", "--interval-ms", String(SAMPLE_MS), "--seconds", String(RUN_SECONDS)], {
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      this.#onError?.(error as Error);
      return;
    }
    this.#child = child;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.#ingest(chunk));
    child.once("error", (error) => {
      this.#onError?.(error);
      this.#child = null;
    });
    child.once("exit", () => {
      this.#child = null;
      // It was asked for an hour and the daemon runs for weeks.
      if (!this.#stopped) setTimeout(() => this.start(), 1000).unref?.();
    });
  }

  stop(): void {
    this.#stopped = true;
    this.#child?.kill("SIGTERM");
    this.#child = null;
  }

  /**
   * The parser, reachable by name so tests can drive it with fixed timestamps
   * instead of a real helper and a real clock. Nothing else calls it.
   */
  feedForTest(chunk: string): void {
    this.#ingest(chunk);
  }

  #ingest(chunk: string): void {
    this.#buffer += chunk;
    const lines = this.#buffer.split("\n");
    this.#buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("{")) continue;
      try {
        const sample = JSON.parse(line) as Sample;
        if (typeof sample.pid === "number") this.#samples.push(sample);
      } catch {
        // A truncated line is not worth a log entry; the next one will be whole.
      }
    }
    const cutoff = Date.now() - HISTORY_MS;
    while (this.#samples.length > 0 && this.#samples[0]!.t < cutoff) this.#samples.shift();
    void this.#consider();
  }

  /**
   * Decide whether the keyboard has been in the wrong place long enough.
   *
   * A grace period, because a moment of it is normal — a window closing, an
   * app quitting — and yanking focus back inside 100 ms would fight the window
   * server over something nobody noticed.
   */
  async #consider(): Promise<void> {
    const latest = this.#samples.at(-1);
    if (!latest || this.#returning) return;

    const pids = this.#watch.daemonPids?.() ?? [];
    const ours = pids.includes(latest.pid);
    if (!ours) {
      this.#heldSince = null;
      this.#lastOther = latest;
      return;
    }

    if (this.#watch.handoffInProgress?.()) {
      // The owner asked for the browser. Leave them in it.
      this.#heldSince = null;
      return;
    }

    /**
     * And the owner working in this window through the live view, which is
     * the same fact arrived at differently. See `operatorDriving`: the monitor
     * spent three minutes taking the keyboard off somebody signing in, because
     * the only evidence it accepted was a button they had not pressed.
     */
    if (this.#watch.operatorDriving?.(latest.pid)) {
      this.#heldSince = null;
      return;
    }

    /**
     * And the daemon's own work, which the per-operation guard already owns.
     *
     * This monitor exists for the case that guard cannot see: the window
     * frontmost with nothing running. When something *is* running, the guard
     * has the note of who had the keyboard before and hands it back when the
     * work ends — stepping in at 1.5 seconds only interrupts an operation and
     * takes the credit for a return that was coming anyway.
     */
    if (this.#watch.operationRunning?.(latest.pid)) {
      this.#heldSince = null;
      return;
    }

    this.#heldSince ??= latest.t;
    const heldSince = this.#heldSince;
    if (latest.t - heldSince < RETURN_AFTER_MS) return;

    const to = this.#lastOther;
    this.#heldSince = null;
    if (!to || !this.#watch.activate) {
      this.#watch.emit?.({
        level: "warn",
        msg: "the daemon's chrome has the keyboard and there is nothing to hand it back to",
      });
      return;
    }

    /**
     * An application that has refused the keyboard is not asked again for a
     * while, M21.
     *
     * On 15 September this loop ran **200 times in seven minutes** — every two
     * seconds, all on one profile, every one of them "Google Chrome would not
     * take it back". The hold clock is cleared before each attempt, so a
     * refusal simply starts it again, and nothing anywhere remembered that the
     * last attempt had failed. Seven minutes of spawning an AppKit activate
     * call at an application that had already said no, and two hundred log
     * rows saying the same sentence.
     *
     * The daemon cannot make another application take focus. What it can do is
     * stop asking, and say so once rather than two hundred times. If the
     * refusal clears on its own — the app gets a window back, the owner
     * clicks something — the next attempt after the cooldown finds out.
     */
    const refusedAt = this.#refused.get(to.pid);
    if (refusedAt !== undefined && latest.t - refusedAt < REFUSAL_COOLDOWN_MS) return;

    this.#returning = true;
    try {
      // How long *this* hold has lasted, not how long ago that pid first
      // appeared in ten minutes of history.
      const held = ((latest.t - heldSince) / 1000).toFixed(1);
      const ok = await this.#watch.activate(to.pid);
      if (ok) this.#refused.delete(to.pid);
      else this.#refused.set(to.pid, latest.t);
      this.#watch.emit?.({
        level: ok ? "info" : "warn",
        pid: latest.pid,
        msg: ok
          ? `the daemon's chrome had the keyboard for ${held}s while nothing was running; handed it back to ${to.name || to.pid}`
          : `the daemon's chrome has the keyboard and ${to.name || to.pid} would not take it back; ` +
            `not asking it again for ${Math.round(REFUSAL_COOLDOWN_MS / 1000)}s`,
      });
    } finally {
      this.#returning = false;
    }
  }

  /** Who is frontmost according to the most recent sample. */
  latest(): Front | null {
    return this.#samples.at(-1) ?? null;
  }

  /**
   * Did one of these pids hold the keyboard between `from` and `to`?
   *
   * Answers with the first moment it did and what had focus immediately before,
   * which together say whether the operation being asked about was the cause or
   * merely the thing that was running.
   */
  grabDuring(from: number, to: number, pids: readonly number[]): Grab | null {
    const wanted = new Set(pids);
    for (let i = 0; i < this.#samples.length; i += 1) {
      const sample = this.#samples[i]!;
      if (sample.t < from || sample.t > to) continue;
      if (!wanted.has(sample.pid)) continue;
      // Walk back to the last sample that was not one of ours; that is who the
      // keyboard belonged to, and how far back the grab really started.
      let previous: Front | null = null;
      for (let j = i - 1; j >= 0; j -= 1) {
        const earlier = this.#samples[j]!;
        if (!wanted.has(earlier.pid)) {
          previous = earlier;
          break;
        }
      }
      return { at: sample.t, pid: sample.pid, previous };
    }
    return null;
  }
}
