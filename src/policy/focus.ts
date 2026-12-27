/**
 * The backstop: if something still steals the keyboard, give it back.
 *
 * M13 removes the known ways the daemon's Chrome becomes frontmost — it is
 * launched with `open -g`, it never creates a window after launch, and nothing
 * calls `Target.activateTarget` or `Page.bringToFront` outside a hand-off. But
 * "the known ways" is the load-bearing phrase. Chrome activates itself for
 * reasons that are not all under the daemon's control, and the failure is
 * silent and expensive: the owner types a sentence into a profile window
 * and only finds out where it went afterwards.
 *
 * So every operation that might activate Chrome runs inside this guard. It
 * records who was frontmost before, and afterwards, if the daemon's Chrome now
 * is and no hand-off asked for that, it hands focus back to whoever had it and
 * says so. `focus.guard_returned` is the point: each one is a place that still
 * grabs, named, so the list gets shorter instead of being assumed empty.
 *
 * Returning focus is deliberately not forced. If the app that had it has since
 * exited, the guard does nothing — the owner has moved on, and throwing
 * focus somewhere they did not choose is its own interruption.
 */
import { notBesideStuck } from "../run-within.ts";
import { fileURLToPath } from "node:url";

/** The helper with a limit that ends the wait: every page operation and every start of a Chrome waits for it. */
const run = notBesideStuck();
const ANSWER_MS = 4_000;

/** Built at install by `tools/focus`. */
// fileURLToPath, not `.pathname`: a URL keeps the space in "Application
// Support" as %20, and from a snapshot under the data directory that is a path
// that does not exist (4 October 2026). See test/helper-paths.test.ts.
export const FOCUS_HELPER = fileURLToPath(new URL("../../tools/focus/focus", import.meta.url));

export interface Front {
  pid: number;
  bundle: string;
  name: string;
}

export interface FocusEvent {
  level: "info" | "warn";
  type: "focus.guard_returned";
  msg: string;
  /**
   * Which of the daemon's Chromes was actually frontmost, M21.
   *
   * The check is `pids.includes(after.pid)` — **any** of the daemon's Chromes,
   * not the one this operation was driving. With five profiles running, "the
   * daemon's chrome is frontmost after starting wired" and "wired's chrome came
   * forward" are different sentences, and the message only ever said the
   * second. Naming the pid lets the caller say which profile it belongs to, and
   * settles whether a start raises its own window or merely finishes while a
   * sibling has the screen.
   */
  frontPid?: number;
}

export interface FocusDeps {
  /** Which pids belong to the daemon's Chromes. */
  daemonPids(): readonly number[];
  /**
   * The continuous record, when there is one. With it the guard can say when
   * inside the operation the grab started and what had the keyboard before,
   * which is the difference between naming a cause and naming a bystander.
   */
  monitor?: {
    grabDuring(from: number, to: number, pids: readonly number[]): {
      at: number;
      pid: number;
      previous: Front | null;
    } | null;
  };
  /** True while the owner has asked for a hand-off; the guard stands down. */
  handoffInProgress?(): boolean;
  emit?(event: FocusEvent): void;
  /**
   * Does this operation create a Chrome that does not exist yet, M21?
   *
   * The short-circuit below skips the guard when the daemon has no Chrome
   * running, on the reasoning that nothing of ours can be frontmost. That is
   * true when it is sampled and false by the end of a **start**, which is the
   * one operation whose whole job is to make a pid appear. On 15 September a
   * restart launched four Chromes in 1.5 seconds and the keyboard went with
   * them; the monitor handed it back 1.5 seconds later, twice, and nobody was
   * at the machine.
   */
  createsChrome?: boolean;
  /** Overridden in tests, which have no windows and no AppKit. */
  now?(): Promise<Front | null>;
  activate?(pid: number): Promise<boolean>;
}

/** Who is frontmost, or null if the helper is missing, didn't answer or said nothing useful. The guard then hands nothing back: better that than to the wrong program. */
export async function frontmost(helper = FOCUS_HELPER, ask = run, answerMs = ANSWER_MS): Promise<Front | null> {
  try {
    const { stdout } = await ask(helper, ["now"], { timeout: answerMs });
    const parsed = JSON.parse(stdout) as Front;
    return typeof parsed?.pid === "number" && parsed.pid > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/** Hand the keyboard back. False if the process is gone, or the helper is not built or didn't answer. One that didn't is killed, so it can't move the front later. */
export async function activatePid(pid: number, helper = FOCUS_HELPER, ask = run, answerMs = ANSWER_MS): Promise<boolean> {
  try {
    const { stdout } = await ask(helper, ["activate", String(pid)], { timeout: answerMs });
    return (JSON.parse(stdout) as { activated?: boolean }).activated === true;
  } catch {
    return false;
  }
}

/**
 * Run `operation` and make sure it did not leave the daemon's Chrome frontmost.
 *
 * The operation's result is returned untouched and its failure is not
 * swallowed — but the check still runs, because an operation that throws
 * halfway through a navigation is at least as likely to have activated
 * something as one that succeeds.
 */
export async function withFocusGuard<T>(
  label: string,
  operation: () => Promise<T>,
  deps: FocusDeps,
): Promise<T> {
  /**
   * With no Chrome of our own running, nothing of ours can be frontmost, so
   * there is nothing to check and no reason to shell out to AppKit twice. This
   * is not only an optimisation: it is what keeps the unit suite from spawning
   * a GUI helper sixty times, which it started doing the moment refreshes were
   * wrapped and which showed up as recipe-run going from 160 ms to 3.1 s.
   */
  if (deps.daemonPids().length === 0 && !deps.createsChrome) return operation();

  const now = deps.now ?? (() => frontmost());
  const activate = deps.activate ?? ((pid: number) => activatePid(pid));
  const startedAt = Date.now();
  const before = await now();

  try {
    return await operation();
  } finally {
    await check(label, before, startedAt, now, activate, deps);
  }
}

/** "2.1s into the operation", which is the part a bisect cannot tell you. */
function whenInside(grabAt: number, startedAt: number): string {
  return `${((grabAt - startedAt) / 1000).toFixed(1)}s in`;
}

async function check(
  label: string,
  before: Front | null,
  startedAt: number,
  now: () => Promise<Front | null>,
  activate: (pid: number) => Promise<boolean>,
  deps: FocusDeps,
): Promise<void> {
  if (deps.handoffInProgress?.()) return;

  const pids = deps.daemonPids();
  const after = await now();

  /**
   * A grab that happened and ended inside the operation leaves nothing for the
   * after-check to see, and that is exactly the case a before/after guard was
   * blind to. Report it even though there is nothing to hand back.
   */
  const grab = deps.monitor?.grabDuring(startedAt, Date.now(), pids) ?? null;
  if (grab && (!after || !pids.includes(after.pid))) {
    deps.emit?.({
      level: "warn",
      type: "focus.guard_returned",
      frontPid: grab.pid,
      msg:
        `${label} took focus ${whenInside(grab.at, startedAt)} and gave it up again` +
        (grab.previous ? `; ${grab.previous.name || grab.previous.pid} had it before` : ""),
    });
    return;
  }

  if (!after) return;
  if (!pids.includes(after.pid)) return;

  // It took focus. Whether we can give it back depends on there having been
  // something else to give it back to.
  if (!before || before.pid === after.pid) {
    deps.emit?.({
      level: "warn",
      type: "focus.guard_returned",
      msg: `${label} left the daemon's chrome frontmost and there was nothing to hand it back to`,
    });
    return;
  }

  const returned = await activate(before.pid);
  /**
   * When the grab started is the whole question. "took focus" names whatever
   * operation was running when the guard looked; "took focus 0.2s in" says it
   * was this one, and "took focus 9.4s in" says the same for a ten-second
   * navigation. Without it, an operation that merely finished while Chrome was
   * already frontmost reads exactly like the culprit.
   */
  // No monitor sample inside the operation is not "no grab": the monitor samples
  // every 500 ms and a launch's raise is visible for about a quarter of a second
  // before this check sees it (4 October 2026). Said, so the two read as one event.
  const when = grab ? ` ${whenInside(grab.at, startedAt)}` : ", seen at the end of the operation";
  deps.emit?.({
    level: returned ? "info" : "warn",
    type: "focus.guard_returned",
    frontPid: after.pid,
    msg: returned
      ? `${label} took focus${when}; handed it back to ${before.name || before.pid}`
      : `${label} took focus${when} and ${before.name || before.pid} would not take it back`,
  });
}
