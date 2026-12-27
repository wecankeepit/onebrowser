/**
 * M13's rule, tested where it can be tested without a screen.
 *
 * The parts that need real windows live in test/parked-window.e2e.test.ts and
 * the headed acceptance run. What is here is the reasoning: which bundle a
 * binary belongs to, where a window should be placed, and — the important one
 * — that the guard hands focus back exactly when it should and stays out of
 * the way when it should not.
 */
import { describe, expect, it } from "vitest";
import { bundleFor } from "../src/chrome/launch.ts";
import { placementRect, TUCK_STRIP, type Screen } from "../src/chrome/window.ts";
import { withFocusGuard, type FocusEvent, type Front } from "../src/policy/focus.ts";
import { FocusMonitor } from "../src/policy/focus-monitor.ts";

const screens: Screen[] = [
  { index: 0, left: 0, top: 0, width: 2560, height: 1440, isMain: true },
  { index: 1, left: -2560, top: 0, width: 2560, height: 1440, isMain: false },
];

describe("which application to launch", () => {
  it("finds the bundle around the binary the daemon already resolved", () => {
    expect(bundleFor("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")).toBe(
      "/Applications/Google Chrome.app",
    );
  });

  it("has no bundle for a bare binary, which is how other platforms opt out", () => {
    expect(bundleFor("/usr/bin/chromium")).toBeNull();
  });

  /**
   * The reason the bundle is derived rather than named: `open -a "Google
   * Chrome"` lets Launch Services pick, and on a machine with two Chromes the
   * profile directory would follow it to the wrong one.
   */
  it("keeps whichever Chrome was resolved, even an unusual one", () => {
    expect(bundleFor("/Users/x/Applications/Chrome Beta.app/Contents/MacOS/Google Chrome Beta")).toBe(
      "/Users/x/Applications/Chrome Beta.app",
    );
  });
});

describe("where a window is parked", () => {
  it("defaults to the display that is not the main one", () => {
    const rect = placementRect({ mode: "tiled" }, screens)!;
    expect(rect.left).toBeGreaterThanOrEqual(-2560);
    expect(rect.left).toBeLessThan(0);
  });

  it("takes an explicit rect over anything it would have worked out", () => {
    const rect = { left: 10, top: 20, width: 300, height: 400 };
    expect(placementRect({ display: 0, rect }, screens)).toEqual(rect);
  });

  /**
   * Tiled, not cascaded. The owner sat down at the mini and saw three
   * overlapping windows all titled about:blank; two of them were most of the
   * way behind the third. Side by side, each profile has a column to itself.
   */
  it("gives each profile its own column rather than overlapping them", () => {
    const a = placementRect({ mode: "tiled" }, screens, 0, 3)!;
    const b = placementRect({ mode: "tiled" }, screens, 1, 3)!;
    const c = placementRect({ mode: "tiled" }, screens, 2, 3)!;
    expect(a.left + a.width).toBeLessThanOrEqual(b.left);
    expect(b.left + b.width).toBeLessThanOrEqual(c.left);
    expect(a.top).toBe(b.top);
  });

  it("fills the display rather than leaving a strip of it unused", () => {
    const first = placementRect({ mode: "tiled" }, screens, 0, 3)!;
    const last = placementRect({ mode: "tiled" }, screens, 2, 3)!;
    const spanned = last.left + last.width - first.left;
    expect(spanned).toBeGreaterThan(screens[1]!.width * 0.8);
  });

  /** Enough profiles and columns stop being readable, so they become rows. */
  it("stacks into rows when there are too many to sit side by side", () => {
    const many = 8;
    const a = placementRect({ mode: "tiled" }, screens, 0, many)!;
    const later = placementRect({ mode: "tiled" }, screens, many - 1, many)!;
    expect(later.top).toBeGreaterThan(a.top);
    expect(a.width).toBeGreaterThanOrEqual(520);
  });

  it("gives a single profile the whole tile", () => {
    const only = placementRect({ mode: "tiled" }, screens, 0, 1)!;
    expect(only.width).toBeGreaterThan(screens[1]!.width * 0.8);
  });

  it("stays inside the display it was given", () => {
    const rect = placementRect({ mode: "tiled", display: 1 }, screens, 2, 3)!;
    expect(rect.left + rect.width).toBeLessThanOrEqual(-2560 + 2560);
    expect(rect.top + rect.height).toBeLessThanOrEqual(1440);
  });

  it("places nothing when it does not know where the screens are", () => {
    expect(placementRect(undefined, [])).toBeNull();
  });

  /**
   * Tucking, and why it is the default.
   *
   * The owner wants the screen back and expects many more profiles than
   * three. Shrinking the windows was rejected and rightly — the window is the
   * viewport a site sees, a thumbnail hands it a phone layout, and an
   * outer/inner mismatch from emulation is a bot signal. So a tucked window
   * keeps its full size and slides off the bottom-right corner until only its
   * title bar shows, which is enough because the title carries the profile,
   * its state and what it is doing.
   */
  it("tucks by default, leaving a title bar on screen and the rest off it", () => {
    const rect = placementRect(undefined, screens, 2, 3)!;
    const bottom = screens[1]!.top + screens[1]!.height;
    expect(rect.top).toBeLessThan(bottom);
    expect(rect.top + rect.height).toBeGreaterThan(bottom);
    expect(bottom - rect.top).toBeLessThanOrEqual(TUCK_STRIP);
  });

  it("keeps every title readable by stepping the stack", () => {
    const tops = [0, 1, 2].map((i) => placementRect(undefined, screens, i, 3)!.top);
    expect(tops[0]).toBeLessThan(tops[1]!);
    expect(tops[1]).toBeLessThan(tops[2]!);
    expect(tops[1]! - tops[0]!).toBe(TUCK_STRIP);
  });

  it("gives a tucked window a full window's size, not a tile's", () => {
    const tucked = placementRect(undefined, screens, 0, 3)!;
    const tiled = placementRect({ mode: "tiled" }, screens, 0, 3)!;
    expect(tucked.width).toBeGreaterThan(tiled.width);
    expect(tucked.width).toBe(1100);
  });

  it("stays on the parked display rather than sliding onto the other one", () => {
    const rect = placementRect(undefined, screens, 0, 3)!;
    expect(rect.left).toBeGreaterThanOrEqual(screens[1]!.left);
    expect(rect.left + rect.width).toBeLessThanOrEqual(screens[1]!.left + screens[1]!.width);
  });

  it("falls back rather than failing when the named display is gone", () => {
    // The owner unplugged the second monitor; a window still has to land.
    expect(placementRect({ display: 7 }, [screens[0]!])).not.toBeNull();
  });
});

/** A guard wired to canned answers, so the decision is what is under test. */
function harness(sequence: Array<Front | null>, daemonPids: number[]) {
  const events: FocusEvent[] = [];
  const activated: number[] = [];
  let call = 0;
  return {
    events,
    activated,
    deps: {
      daemonPids: () => daemonPids,
      emit: (event: FocusEvent) => events.push(event),
      now: async () => sequence[Math.min(call++, sequence.length - 1)] ?? null,
      activate: async (pid: number) => {
        activated.push(pid);
        return true;
      },
    },
  };
}

const app = (pid: number, name: string): Front => ({ pid, name, bundle: `x.${name}` });

describe("the focus guard", () => {
  it("does nothing when the owner's app kept focus", async () => {
    const h = harness([app(1, "Terminal"), app(1, "Terminal")], [99]);
    await withFocusGuard("navigate", async () => undefined, h.deps);
    expect(h.activated).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("hands focus back when the daemon's chrome took it, and says which operation", async () => {
    const h = harness([app(1, "Terminal"), app(99, "Google Chrome")], [99]);
    await withFocusGuard("keepalive", async () => undefined, h.deps);
    expect(h.activated).toEqual([1]);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]!.type).toBe("focus.guard_returned");
    expect(h.events[0]!.msg).toContain("keepalive");
    expect(h.events[0]!.msg).toContain("Terminal");
  });

  /**
   * A hand-off is the owner asking for the browser. Taking focus away from
   * them mid-sign-in would be the guard causing the exact harm it prevents.
   */
  it("stands down during a hand-off", async () => {
    const h = harness([app(1, "Terminal"), app(99, "Google Chrome")], [99]);
    await withFocusGuard(
      "handoff",
      async () => undefined,
      { ...h.deps, handoffInProgress: () => true },
    );
    expect(h.activated).toEqual([]);
    expect(h.events).toEqual([]);
  });

  /**
   * Chrome was already frontmost before the operation. There is nowhere to
   * hand focus back to, and picking somewhere would be worse than saying so.
   */
  it("reports rather than guesses when chrome already had focus", async () => {
    const h = harness([app(99, "Google Chrome"), app(99, "Google Chrome")], [99]);
    await withFocusGuard("start", async () => undefined, h.deps);
    expect(h.activated).toEqual([]);
    expect(h.events[0]!.level).toBe("warn");
    expect(h.events[0]!.msg).toContain("nothing to hand it back to");
  });

  it("checks even when the operation threw, because a half-done navigation still activates", async () => {
    const h = harness([app(1, "Terminal"), app(99, "Google Chrome")], [99]);
    await expect(
      withFocusGuard("navigate", async () => {
        throw new Error("nav failed");
      }, h.deps),
    ).rejects.toThrow("nav failed");
    expect(h.activated).toEqual([1]);
  });

  it("returns the operation's value untouched", async () => {
    const h = harness([app(1, "Terminal"), app(1, "Terminal")], [99]);
    expect(await withFocusGuard("x", async () => "result", h.deps)).toBe("result");
  });

  /**
   * With no Chrome of our own, nothing of ours can be frontmost. Checking
   * anyway costs two AppKit round trips per operation and can find nothing.
   */
  it("does not look at all when the daemon runs no chrome", async () => {
    const h = harness([app(1, "Terminal"), app(1, "Terminal")], []);
    let looked = false;
    await withFocusGuard("navigate", async () => undefined, {
      ...h.deps,
      now: async () => {
        looked = true;
        return null;
      },
    });
    expect(looked).toBe(false);
  });

  /** No helper built, or a machine that cannot answer: the guard is not the
   * place to fail a navigation over. */
  it("is quiet when it cannot tell who is frontmost", async () => {
    const h = harness([null, null], [99]);
    await withFocusGuard("navigate", async () => undefined, h.deps);
    expect(h.events).toEqual([]);
  });
});

/**
 * The monitor, M13.
 *
 * The guard's first shape checked before and after an operation, which was
 * enough to hand the keyboard back but not enough to say who took it. Its one
 * clue — "engine google_videos took focus" — named the operation the guard was
 * inside, not necessarily the cause, and nothing reproduced the grab: not the
 * videos page against real Google, not any individual CDP or Playwright call,
 * not four rounds of Chrome churn, not seven idle minutes with every target
 * event logged. So the instrument got better instead of the guessing getting
 * longer.
 */
describe("the guard, with a continuous record to consult", () => {
  /**
   * The stub answers relative to the window it is given, so the assertions are
   * about the guard's reasoning rather than about how long a test took to run.
   * The window arithmetic itself is tested against FocusMonitor below.
   */
  const grabAfter = (ms: number, previous: Front | null) => ({
    grabDuring: (from: number) => ({ at: from + ms, pid: 99, previous }),
  });
  const noGrab = { grabDuring: () => null };

  /**
   * The monitor samples every 500 ms and a launch's raise is visible for about a
   * quarter of a second before the guard's own check sees it (4 October 2026),
   * so about half of them carry no time. Said, so they do not read as another
   * kind of event.
   */
  it("says it was seen at the end of the operation when the monitor has no sample", async () => {
    const h = harness([app(1, "Terminal"), app(99, "Google Chrome")], [99]);
    await withFocusGuard("starting wired", async () => undefined, { ...h.deps, monitor: noGrab });
    expect(h.events[0]!.msg).toBe("starting wired took focus, seen at the end of the operation; handed it back to Terminal");
  });

  it("says how far into the operation the keyboard was taken", async () => {
    const h = harness([app(1, "Terminal"), app(99, "Google Chrome")], [99]);
    await withFocusGuard("engine google_videos", async () => undefined, {
      ...h.deps,
      monitor: grabAfter(2100, app(1, "Terminal")),
    });
    expect(h.events[0]!.msg).toContain("took focus 2.1s in");
    expect(h.events[0]!.msg).toContain("handed it back to Terminal");
  });

  /**
   * The case a before/after guard is blind to: focus taken and given up again
   * inside one operation. Nothing to hand back, and worth saying anyway,
   * because it is the same grab happening.
   */
  it("reports a grab that ended before the operation did", async () => {
    const h = harness([app(1, "Terminal"), app(1, "Terminal")], [99]);
    await withFocusGuard("engine google_videos", async () => undefined, {
      ...h.deps,
      monitor: grabAfter(500, app(1, "Terminal")),
    });
    expect(h.events).toHaveLength(1);
    expect(h.events[0]!.msg).toContain("gave it up again");
    expect(h.events[0]!.msg).toContain("Terminal had it before");
    expect(h.activated).toEqual([]);
  });

  it("stays quiet when the record shows nothing of ours was ever frontmost", async () => {
    const h = harness([app(1, "Terminal"), app(1, "Terminal")], [99]);
    await withFocusGuard("keepalive", async () => undefined, { ...h.deps, monitor: noGrab });
    expect(h.events).toEqual([]);
  });

  it("works as before on a machine with no monitor", async () => {
    const h = harness([app(1, "Terminal"), app(99, "Google Chrome")], [99]);
    await withFocusGuard("refresh", async () => undefined, h.deps);
    expect(h.events[0]!.msg).toContain("handed it back");
    expect(h.events[0]!.msg).not.toMatch(/s in/);
  });
});

/** The window arithmetic, where a wall clock cannot make it flaky. */
describe("the continuous record", () => {
  const at = (t: number, pid: number, name: string) => ({ t, pid, name, bundle: "" });

  it("finds the first moment one of ours was frontmost inside the window", () => {
    const monitor = new FocusMonitor({ helper: "/nonexistent" });
    feed(monitor, [at(100, 1, "Terminal"), at(200, 99, "Chrome"), at(300, 99, "Chrome")]);
    const grab = monitor.grabDuring(0, 400, [99])!;
    expect(grab.at).toBe(200);
    expect(grab.previous?.name).toBe("Terminal");
  });

  it("ignores a grab outside the window it was asked about", () => {
    const monitor = new FocusMonitor({ helper: "/nonexistent" });
    feed(monitor, [at(100, 99, "Chrome"), at(500, 1, "Terminal")]);
    expect(monitor.grabDuring(200, 600, [99])).toBeNull();
  });

  it("has no previous when ours held the keyboard from the first sample", () => {
    const monitor = new FocusMonitor({ helper: "/nonexistent" });
    feed(monitor, [at(100, 99, "Chrome"), at(200, 99, "Chrome")]);
    expect(monitor.grabDuring(0, 300, [99])!.previous).toBeNull();
  });

  it("is not running when the helper is not there, and answers nothing rather than throwing", () => {
    const monitor = new FocusMonitor({ helper: "/nonexistent", onError: () => undefined });
    expect(monitor.grabDuring(0, Date.now(), [99])).toBeNull();
    expect(monitor.latest()).toBeNull();
    monitor.stop();
  });
});

/**
 * Put samples in without a helper process. `samples` hands back the live array,
 * so pushing to it is the same array the monitor reads — a liberty taken
 * knowingly, so that the window arithmetic can be tested against fixed numbers
 * rather than against how long a test happened to take.
 */
function feed(monitor: FocusMonitor, samples: Array<{ t: number; pid: number; name: string }>): void {
  const live = monitor.samples as Array<{ t: number; pid: number; name: string; bundle: string }>;
  for (const sample of samples) live.push({ ...sample, bundle: "" });
}

/**
 * A launch that has not been identified yet, M13.
 *
 * `open -g` hands back nothing, so the browser's pid is found by looking for
 * it. Until it is found the process is real but anonymous — and a Chrome the
 * daemon cannot name is a Chrome the focus guard cannot recognise as its own,
 * which is the guard silently not working. A headed run on 7 September 2026
 * found `supervisor.pid` null and the keepalive test failed on it; the guard
 * would have failed silently in the same window.
 */
describe("a profile whose pid is not known yet", () => {
  it("is invisible to the guard, which is why start() waits for it", async () => {
    const h = harness([app(1, "Terminal"), app(99, "Google Chrome")], []);
    await withFocusGuard("engine google_videos", async () => undefined, h.deps);
    // No pids, so the frontmost Chrome is not recognised as ours and nothing
    // is said. This is the failure mode, pinned so it stays deliberate.
    expect(h.events).toEqual([]);
    expect(h.activated).toEqual([]);
  });
});

/**
 * Starting a Chrome is an operation too, M21.
 *
 * `guardFocus` wrapped every page drive and not the one thing that launches a
 * whole application. On 15 September a restart launched four Chromes in 1.5
 * seconds; the keyboard went with them, and the monitor handed it back 1.5
 * seconds later — twice — with nobody at the machine. That was tolerable when a
 * start meant a daemon restart. Profiles now sleep and wake many times a day.
 */
describe("a start that must not keep the keyboard", () => {
  const front = (pid: number, name: string): Front => ({ pid, name, bundle: "" });

  /**
   * The short-circuit that made this invisible. "No Chrome of ours is running,
   * so nothing of ours can be frontmost" is true when it is sampled and false
   * by the end of a start — which is the one operation whose job is to make a
   * pid appear. Without the flag the guard returns before the operation and
   * never looks again.
   */
  it("checks after a start even though no Chrome existed when it began", async () => {
    const events: FocusEvent[] = [];
    const activated: number[] = [];
    let pids: number[] = [];
    // Terminal has the keyboard; the Chrome we are about to launch takes it.
    const sequence = [front(1, "Terminal"), front(99, "Google Chrome")];

    await withFocusGuard(
      "starting nytimes",
      async () => {
        pids = [99];
      },
      {
        daemonPids: () => pids,
        createsChrome: true,
        now: async () => sequence.shift() ?? front(99, "Google Chrome"),
        activate: async (pid) => {
          activated.push(pid);
          return true;
        },
        emit: (event) => events.push(event),
      },
    );

    expect(activated).toEqual([1]);
    expect(events[0]!.msg).toContain("handed it back to Terminal");
  });

  /** And without the flag it still short-circuits, which every page drive wants. */
  it("still skips the check for an operation that cannot create a Chrome", async () => {
    const events: FocusEvent[] = [];
    let looked = false;
    await withFocusGuard("reading a page", async () => undefined, {
      daemonPids: () => [],
      now: async () => {
        looked = true;
        return front(1, "Terminal");
      },
      emit: (event) => events.push(event),
    });
    expect(looked).toBe(false);
    expect(events).toEqual([]);
  });

  /**
   * The acceptance shape the manager asked for: another application frontmost,
   * a profile started, and the keyboard still theirs afterwards. Zero, not
   * fewer — a start that takes focus and gives it back is what this replaces.
   */
  it("leaves the keyboard where it was when nothing of ours comes forward", async () => {
    const events: FocusEvent[] = [];
    const activated: number[] = [];
    await withFocusGuard("starting nytimes", async () => undefined, {
      daemonPids: () => [99],
      createsChrome: true,
      // Terminal before and after: the launch never came forward.
      now: async () => front(1, "Terminal"),
      activate: async (pid) => {
        activated.push(pid);
        return true;
      },
      emit: (event) => events.push(event),
    });
    expect(activated).toEqual([]);
    expect(events).toEqual([]);
  });
});

/**
 * The monitor handing focus back on its own, M13.
 *
 * The per-operation guard could only ever look while something was running, and
 * the measurements say that is not when this happens: the daemon's Chrome does
 * not take focus, it receives it when whatever had the keyboard goes away. That
 * can happen with nothing running at all, and did — a headed run reproduced it
 * twice at the same point, with the same window id, no new window, no dialog,
 * no popup, and no operation starting.
 */
describe("the monitor giving the keyboard back by itself", () => {
  /**
   * Timestamps hang off the real clock because the monitor discards samples
   * older than its history window — a fixture starting at t=1000 is 1970 and is
   * dropped before anything can decide about it. The *offsets* are what the
   * tests are about.
   */
  const base = Date.now();
  const at = (offset: number, pid: number, name: string) => ({ t: base + offset, pid, name, bundle: "" });

  function build(
    pids: number[],
    handoff = false,
    driving: { open: boolean } = { open: false },
    working: { running: boolean } = { running: false },
  ) {
    const activated: number[] = [];
    const events: Array<{ level: string; msg: string }> = [];
    const monitor = new FocusMonitor({ helper: "/nonexistent", onError: () => undefined });
    monitor.attend({
      daemonPids: () => pids,
      handoffInProgress: () => handoff,
      // A live view open on the profile that owns this pid. Read through an
      // object so a test can close it mid-run, which is the second half of the
      // exemption and the half that could quietly not work.
      operatorDriving: () => driving.open,
      // The daemon's own work on this profile, read through an object so a
      // test can end it mid-run.
      operationRunning: () => working.running,
      activate: async (pid) => {
        activated.push(pid);
        return true;
      },
      emit: (e) => events.push(e),
    });
    const feed = (...samples: Array<ReturnType<typeof at>>) => {
      for (const s of samples) monitor.feedForTest(`${JSON.stringify(s)}\n`);
    };
    return { monitor, activated, events, feed };
  }

  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("waits out a moment of it rather than fighting the window server", async () => {
    const { activated, feed } = build([99]);
    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
  });

  it("hands it back once it has been held past the grace period", async () => {
    const { activated, events, feed } = build([99]);
    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"), at(2500, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([1]);
    expect(events[0]!.msg).toContain("handed it back to Terminal");
    expect(events[0]!.msg).toContain("2.0s");
  });

  /** A hand-off is the owner in the browser on purpose. */
  it("stands down during a hand-off", async () => {
    const { activated, feed } = build([99], true);
    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"), at(3000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
  });

  it("says so rather than guessing when it has nowhere to hand the keyboard back to", async () => {
    const { activated, events, feed } = build([99]);
    feed(at(0, 99, "Google Chrome"), at(2000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
    expect(events[0]!.msg).toContain("nothing to hand it back to");
  });

  /**
   * The exemption, M21, tested by breaking it.
   *
   * On 15 September the owner walked over to the daemon's Chrome to sign in
   * to LinkedIn, and the guard took the keyboard back **ten times in three
   * minutes** while they typed a password. Every one of those returns was the
   * rule working exactly as written: nothing was running, the daemon's Chrome
   * was frontmost, so it handed the keyboard away.
   *
   * What the rule could not see is that a person had put it there. A live view
   * open on that profile is the daemon's own evidence of that, and it is the
   * only evidence it has — so this is the shape the incident had, and the
   * assertion is zero, not fewer.
   */
  it("does not take the keyboard back while a live view is open on that profile", async () => {
    const { activated, events, feed } = build([99], false, { open: true });
    // Frontmost, held far past the grace period, nothing running: every
    // condition the guard fires on.
    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"), at(20_000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
    expect(events).toEqual([]);
  });

  /**
   * And it is an exemption, not an off switch. The guard exists because the
   * daemon's Chrome really does end up with the keyboard by accident; closing
   * the live view has to put it back on duty, without needing a restart or a
   * fresh sample to un-stick it.
   */
  it("goes back on duty the moment the live view closes", async () => {
    const driving = { open: true };
    const { activated, feed } = build([99], false, driving);
    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"), at(20_000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);

    driving.open = false;
    // The hold timer was cleared while they were driving, so the clock starts
    // again from here rather than counting the time they spent signing in —
    // otherwise closing the live view would hand the keyboard away instantly.
    feed(at(20_500, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
    feed(at(23_000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([1]);
  });

  /**
   * Two guards, one keyboard, M21.
   *
   * The message this monitor prints has always said "while nothing was
   * running" and nothing checked it. LinkedIn's keep-alive holds the window for
   * fourteen seconds; the monitor took the keyboard away at 1.5, in the middle
   * of the operation, while the per-operation guard was already holding the
   * note of who to give it back to.
   *
   * The division of labour the sentence was describing before the code did:
   * `withFocusGuard` owns a window frontmost **because the daemon is using
   * it**, this monitor owns one frontmost for no reason anybody can name.
   */
  it("stands down while the daemon is driving that profile itself", async () => {
    const { activated, events, feed } = build([99], false, { open: false }, { running: true });
    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"), at(20_000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
    expect(events).toEqual([]);
  });

  /**
   * And takes over the moment the work stops, because a window still frontmost
   * after the operation ended is exactly this monitor's case. The hold clock
   * starts from there rather than counting the operation's time.
   */
  it("picks it up again once the work finishes", async () => {
    const working = { running: true };
    const { activated, feed } = build([99], false, { open: false }, working);
    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"), at(20_000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);

    working.running = false;
    feed(at(20_500, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
    feed(at(23_000, 99, "Google Chrome"));
    await settle();
    expect(activated).toEqual([1]);
  });

  /**
   * Two hundred refusals in seven minutes, 15 September 2026.
   *
   * The hold clock is cleared before each attempt, so a refusal starts it again
   * and nothing remembered that the last one had failed. Every two seconds, all
   * on one profile, every one of them "Google Chrome would not take it back" —
   * seven minutes of spawning an AppKit call at an application that had already
   * said no, and two hundred log rows saying the same sentence.
   *
   * The daemon cannot make another application take focus. What it can do is
   * stop asking.
   */
  it("stops asking an application that has refused the keyboard", async () => {
    const events: Array<{ level: string; msg: string }> = [];
    const attempts: number[] = [];
    const monitor = new FocusMonitor({ helper: "/nonexistent", onError: () => undefined });
    monitor.attend({
      daemonPids: () => [99],
      activate: async (pid) => {
        attempts.push(pid);
        return false; // Refuses, every time, as the owner's Chrome did.
      },
      emit: (e) => events.push(e),
    });
    const feed = (...samples: Array<ReturnType<typeof at>>) => {
      for (const s of samples) monitor.feedForTest(`${JSON.stringify(s)}\n`);
    };

    feed(at(0, 1, "Google Chrome"), at(500, 99, "Google Chrome"));
    // Eight chances to ask, spread over twelve seconds — the shape of the loop.
    for (let t = 2500; t <= 16_000; t += 2000) {
      feed(at(t, 99, "Google Chrome"));
      await settle();
    }

    expect(attempts, "it asked again after being refused").toEqual([1]);
    expect(events).toHaveLength(1);
    expect(events[0]!.msg).toContain("would not take it back");
    // And says it has stopped, so the single line is not read as a single failure.
    expect(events[0]!.msg).toContain("not asking it again");
  });

  /**
   * And it is a cooldown, not a giving-up. A refusal that clears — the app gets
   * a window back, the owner clicks something — is found by the next attempt
   * after the wait.
   */
  it("asks again once the cooldown has passed", async () => {
    const attempts: number[] = [];
    let refuse = true;
    const monitor = new FocusMonitor({ helper: "/nonexistent", onError: () => undefined });
    monitor.attend({
      daemonPids: () => [99],
      activate: async (pid) => {
        attempts.push(pid);
        return !refuse;
      },
      emit: () => undefined,
    });
    const feed = (...samples: Array<ReturnType<typeof at>>) => {
      for (const s of samples) monitor.feedForTest(`${JSON.stringify(s)}\n`);
    };

    feed(at(0, 1, "Terminal"), at(500, 99, "Google Chrome"), at(2500, 99, "Google Chrome"));
    await settle();
    expect(attempts).toEqual([1]);

    // Inside the cooldown: not asked.
    feed(at(30_000, 99, "Google Chrome"), at(32_000, 99, "Google Chrome"));
    await settle();
    expect(attempts).toEqual([1]);

    // Past it, and this time the application accepts.
    refuse = false;
    feed(at(70_000, 99, "Google Chrome"), at(72_000, 99, "Google Chrome"));
    await settle();
    expect(attempts).toEqual([1, 1]);
  });

  it("leaves the owner's own Chrome alone, which has the same bundle id and a different pid", async () => {
    const { activated, events, feed } = build([99]);
    feed(at(0, 1, "Terminal"), at(500, 2, "Google Chrome"), at(8000, 2, "Google Chrome"));
    await settle();
    expect(activated).toEqual([]);
    expect(events).toEqual([]);
  });
});
