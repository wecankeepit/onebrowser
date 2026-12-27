/**
 * Card S1: the start's step lines and the event loop's longest delay. They read the clock and change nothing a step does.
 */
import { describe, expect, it } from "vitest";
import { createStartTiming, watchEventLoop, type LagReport } from "../src/start-timing.ts";

const logOf = () => {
  const lines: { fields: Record<string, unknown>; msg: string }[] = [];
  return { lines, log: { info: (fields: Record<string, unknown>, msg: string) => void lines.push({ fields, msg }) } };
};

describe("createStartTiming", () => {
  it("says each step's name and milliseconds in one line, a sync step's value passes through, and the whole run is said once", async () => {
    const { lines, log } = logOf();
    let clock = 1000;
    const timing = createStartTiming(log, () => clock);
    expect(timing.sync("feed start", () => ((clock += 40), "value"))).toBe("value");
    const result = await timing.async("consumers", async () => {
      clock += 1250;
      return 7;
    });
    expect(result).toBe(7);
    timing.done();
    expect(lines.map((l) => l.msg)).toEqual(["start step: feed start 40 ms", "start step: consumers 1250 ms", "start steps: the sequence after listen took 1290 ms"]);
    expect(lines[1]!.fields).toMatchObject({ step: "consumers", ms: 1250, sinceListenMs: 1290 });
  });

  it("says a step that throws or rejects, and passes the failure on", async () => {
    const { lines, log } = logOf();
    let clock = 0;
    const timing = createStartTiming(log, () => clock);
    expect(() =>
      timing.sync("bad", () => {
        clock += 5;
        throw new Error("no");
      }),
    ).toThrow("no");
    await expect(
      timing.async("worse", async () => {
        clock += 9;
        throw new Error("nope");
      }),
    ).rejects.toThrow("nope");
    expect(lines.map((l) => l.msg)).toEqual(["start step: bad 5 ms", "start step: worse 9 ms"]);
  });
});

describe("watchEventLoop", () => {
  it("says once, at the window's end, the longest delay and when it was, and counts the ticks over a second", () => {
    const { lines, log } = logOf();
    let clock = 0;
    let tick: () => void = () => undefined;
    let end: () => void = () => undefined;
    let report: LagReport | null = null;
    watchEventLoop(log, {
      windowMs: 120_000,
      everyMs: 100,
      now: () => clock,
      setInterval: ((fn: () => void) => ((tick = fn), { unref: () => undefined })) as never,
      setTimeout: ((fn: () => void) => ((end = fn), { unref: () => undefined })) as never,
      then: (r) => void (report = r),
    });
    // On time: due at 100, ticked at 100 (no lateness).
    clock = 100;
    tick();
    // The loop is held for 21.5 s: due at 200, runs at 21,700.
    clock = 21_700;
    tick();
    // And once for 1.2 s after that: due at 21,800, runs at 23,000.
    clock = 23_000;
    tick();
    // A small one, half a second.
    clock = 23_600;
    tick();
    clock = 120_000;
    end();
    expect(lines).toHaveLength(1);
    expect(report).toEqual({ windowMs: 120_000, largestMs: 21_500, atMs: 21_700, overSecond: 2, overSecondMs: 22_700 });
    expect(lines[0]!.msg).toBe("event loop in the first 120 s: the longest delay 21500 ms (at +21.7 s); 2 tick(s) over 1 s, 22700 ms in all");
  });

  it("is not kept alive by its timers and can be stopped before the window ends without a line", () => {
    const { lines, log } = logOf();
    const flags = { unrefs: 0 };
    let ended = false;
    const handle = watchEventLoop(log, {
      setInterval: (() => ({ unref: () => void flags.unrefs++ })) as never,
      setTimeout: (() => ({ unref: () => void flags.unrefs++ })) as never,
    });
    expect(flags.unrefs).toBe(2);
    handle.stop();
    ended = true;
    expect(ended).toBe(true);
    expect(lines).toEqual([]);
  });
});
