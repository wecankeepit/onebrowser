/**
 * Card S1: where a start's time goes. Each step after the server listens says its name and its milliseconds in one log line, and the event loop's
 * longest delay in the first two minutes is said once. A start that logs nothing for half a minute (kick112 to kick115: the daemon was busy, not idle,
 * between "listening" and its first answers) can then be read from the log. Nothing here changes what a step does or its order; it reads the clock.
 */
export interface TimingLog {
  info: (fields: Record<string, unknown>, msg: string) => void;
}

export interface StartTiming {
  /** A step that returns at once: its work is done when `fn` returns. */
  sync: <T>(name: string, fn: () => T) => T;
  /** A step that is awaited, or a promise a step started: its ms is from the call to the promise settling. */
  async: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  /** The whole run of steps, said once. */
  done: () => void;
}

export interface LagReport {
  windowMs: number;
  /** The longest an interval's tick came after it was due, and how long into the window that was. */
  largestMs: number;
  atMs: number;
  /** Ticks more than a second late, and their lateness added up. */
  overSecond: number;
  overSecondMs: number;
}

export function createStartTiming(log: TimingLog, now: () => number = () => performance.now()): StartTiming {
  const began = now();
  const said = (name: string, ms: number): void => log.info({ step: name, ms, sinceListenMs: Math.round(now() - began) }, `start step: ${name} ${ms} ms`);
  const elapsed = (from: number): number => Math.round(now() - from);
  return {
    sync(name, fn) {
      const from = now();
      try {
        return fn();
      } finally {
        said(name, elapsed(from));
      }
    },
    async(name, fn) {
      const from = now();
      return fn().finally(() => said(name, elapsed(from)));
    },
    done() {
      log.info({ step: "all", ms: elapsed(began) }, `start steps: the sequence after listen took ${elapsed(began)} ms`);
    },
  };
}

/**
 * The event loop's lateness, measured by an interval of `everyMs` that is due every `everyMs`: each tick's lateness is how long the loop was held.
 * One line at the end of `windowMs`, and the report to `then`. The timers do not keep the process alive.
 */
export function watchEventLoop(
  log: TimingLog,
  options: { windowMs?: number; everyMs?: number; now?: () => number; setInterval?: typeof setInterval; setTimeout?: typeof setTimeout; then?: (report: LagReport) => void } = {},
): { stop: () => void } {
  const windowMs = options.windowMs ?? 120_000;
  const everyMs = options.everyMs ?? 100;
  const now = options.now ?? (() => performance.now());
  const began = now();
  let due = began + everyMs;
  let largest = 0;
  let largestAt = 0;
  let over = 0;
  let overMs = 0;
  const tick = setIntervalOf(options)(() => {
    const at = now();
    const late = Math.max(0, at - due);
    due = at + everyMs;
    if (late > largest) {
      largest = late;
      largestAt = at - began;
    }
    if (late > 1000) {
      over += 1;
      overMs += late;
    }
  }, everyMs);
  tick.unref?.();
  const report = (): void => {
    clearInterval(tick);
    const result: LagReport = { windowMs, largestMs: Math.round(largest), atMs: Math.round(largestAt), overSecond: over, overSecondMs: Math.round(overMs) };
    log.info(
      { eventLoop: result },
      `event loop in the first ${Math.round(windowMs / 1000)} s: the longest delay ${result.largestMs} ms (at +${(result.atMs / 1000).toFixed(1)} s); ${over} tick(s) over 1 s, ${result.overSecondMs} ms in all`,
    );
    options.then?.(result);
  };
  const end = (options.setTimeout ?? setTimeout)(report, windowMs);
  end.unref?.();
  return {
    stop: () => {
      clearInterval(tick);
      clearTimeout(end);
    },
  };
}

const setIntervalOf = (options: { setInterval?: typeof setInterval }): typeof setInterval => options.setInterval ?? setInterval;
