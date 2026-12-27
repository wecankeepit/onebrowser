import { describe, expect, it } from "vitest";
import { acquireAll, HeldElsewhereError, PacedError, Pacer, startOfDay, startOfNextDay } from "../src/policy/pacing.ts";

const HOUR = 3_600_000;

const limits = (over: Partial<Parameters<typeof pacer>[0]> = {}) => ({
  min_interval_ms: 4000,
  jitter_ms: 3000,
  max_per_hour: 40,
  max_per_day: 300,
  ...over,
});

function pacer(
  pacing: {
    min_interval_ms: number;
    jitter_ms: number;
    max_per_hour: number;
    max_per_day: number;
  },
  random = () => 0,
) {
  return new Pacer(pacing, { random });
}

describe("the minimum interval", () => {
  it("is free before the first navigation", () => {
    const p = pacer(limits());
    expect(p.nextAllowedAtIso()).toBeNull();
  });

  it("holds the next navigation for min_interval plus jitter", () => {
    const now = Date.now();
    const p = pacer(limits(), () => 1);
    p.record(now);
    // jitter_ms is inclusive at the top, so the worst case is 4000 + 3000.
    expect(p.nextAllowedAt(now)).toBe(now + 7000);
  });

  it("applies no jitter when the roll is zero", () => {
    const now = Date.now();
    const p = pacer(limits());
    p.record(now);
    expect(p.nextAllowedAt(now)).toBe(now + 4000);
  });
});

describe("the hourly cap", () => {
  it("waits until the oldest navigation in the window falls out", () => {
    const now = Date.now();
    const p = pacer(limits({ max_per_hour: 3, min_interval_ms: 0, jitter_ms: 0 }));
    const first = now - 50 * 60_000;
    p.record(first);
    p.record(now - 40 * 60_000);
    p.record(now - 30 * 60_000);
    expect(p.navigationsThisHour).toBe(3);
    expect(p.nextAllowedAt(now)).toBe(first + HOUR);
  });

  it("is free again once the window has moved on", () => {
    const now = Date.now();
    const p = pacer(limits({ max_per_hour: 2, min_interval_ms: 0, jitter_ms: 0 }));
    p.record(now - 2 * HOUR);
    p.record(now - 90 * 60_000);
    expect(p.nextAllowedAt(now)).toBeLessThanOrEqual(now);
  });
});

describe("the daily cap", () => {
  it("waits for local midnight, matching the _today fields in the status document", () => {
    const now = Date.now();
    const p = pacer(limits({ max_per_day: 2, max_per_hour: 100, min_interval_ms: 0, jitter_ms: 0 }));
    p.record(startOfDay(now) + 60_000);
    p.record(startOfDay(now) + 120_000);
    expect(p.navigationsToday).toBe(2);
    expect(p.nextAllowedAt(now)).toBe(startOfNextDay(now));
  });
});

describe("reserve", () => {
  it("spaces the next navigation without counting one", () => {
    const now = Date.now();
    const p = pacer(limits({ min_interval_ms: 4000, jitter_ms: 0 }));
    p.reserve(now);
    expect(p.nextAllowedAt(now)).toBe(now + 4000);
    // The navigation has not happened yet, so nothing is counted.
    expect(p.navigationsToday).toBe(0);
    expect(p.navigationsThisHour).toBe(0);
  });

  it("is what record does on top of counting", () => {
    const now = Date.now();
    const p = pacer(limits({ min_interval_ms: 4000, jitter_ms: 0 }));
    p.record(now);
    expect(p.nextAllowedAt(now)).toBe(now + 4000);
    expect(p.navigationsToday).toBe(1);
  });
});

describe("acquire", () => {
  it("takes a free slot immediately", async () => {
    const p = pacer(limits({ min_interval_ms: 0, jitter_ms: 0 }));
    expect(await p.acquire(1000)).toBe(0);
  });

  it("reserves rather than counts, since the watch counts the navigation", async () => {
    const p = pacer(limits({ min_interval_ms: 50, jitter_ms: 0 }));
    await p.acquire(1000);
    expect(p.navigationsToday).toBe(0);
    expect(p.nextAllowedAtIso()).not.toBeNull();
  });

  it("waits for the slot and reports how long it waited", async () => {
    const p = pacer(limits({ min_interval_ms: 120, jitter_ms: 0 }));
    await p.acquire(1000);
    const startedAt = Date.now();
    const waited = await p.acquire(1000);
    expect(waited).toBeGreaterThan(0);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);
  });

  it("refuses rather than waiting longer than the caller allows", async () => {
    const p = pacer(limits({ min_interval_ms: 60_000, jitter_ms: 0 }));
    await p.acquire(1000);
    await expect(p.acquire(30_000)).rejects.toBeInstanceOf(PacedError);
    try {
      await p.acquire(30_000);
    } catch (error) {
      expect((error as PacedError).nextAllowedAt).toMatch(/^\d{4}-/);
      expect((error as PacedError).waitMs).toBeGreaterThan(30_000);
    }
  });

  it("serializes, so two callers cannot both decide the slot is free", async () => {
    const p = pacer(limits({ min_interval_ms: 80, jitter_ms: 0 }));
    const [first, second] = await Promise.all([p.acquire(5000), p.acquire(5000)]);
    // One of them went first and the other had to wait out the interval.
    expect(Math.min(first, second)).toBe(0);
    expect(Math.max(first, second)).toBeGreaterThan(0);
  });

  it("keeps working after a refusal", async () => {
    const p = pacer(limits({ min_interval_ms: 50, jitter_ms: 0 }));
    await p.acquire(1000);
    await expect(p.acquire(0)).rejects.toBeInstanceOf(PacedError);
    expect(await p.acquire(1000)).toBeGreaterThanOrEqual(0);
  });
});

describe("a hold lost while a request waits for its slot (card V5)", () => {
  const short = () => new Pacer({ min_interval_ms: 40, jitter_ms: 0, max_per_hour: 100, max_per_day: 100 });

  it("is asked again after the wait and refused as the gate refuses", async () => {
    const domain = short();
    const profile = short();
    let held = false;
    domain.setGate((now) => (held ? now + 30_000 : null));
    profile.reserve();
    const waiting = acquireAll([{ pacer: domain, label: "example.com" }, { pacer: profile, label: "anon" }], 1_000);
    setTimeout(() => (held = true), 5);
    const error = await waiting.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(HeldElsewhereError);
    expect((error as HeldElsewhereError).message).toMatch(/^held: example\.com is not this node's to use until /);
  });

  it("goes on where the hold is still this node's, or there is none", async () => {
    const gated = short();
    gated.setGate(() => null);
    gated.reserve();
    expect(await acquireAll([{ pacer: gated, label: "anon" }], 1_000)).toBeGreaterThan(0);
    const bare = short();
    bare.reserve();
    expect(await acquireAll([{ pacer: bare, label: "anon" }], 1_000)).toBeGreaterThan(0);
  });
});

describe("a slot given out while another request waits for its own", () => {
  const timed = () => new Pacer({ min_interval_ms: 200, jitter_ms: 0, max_per_hour: 1000, max_per_day: 1000 });
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

  it("is not given out again when the first one goes: three in a row never start together", async () => {
    const pacer = timed();
    const starts: number[] = [];
    const go = async () => {
      await pacer.acquire(2_000);
      starts.push(Date.now());
      pacer.record(Date.now());
    };
    await go();
    const second = go();
    await pause(120);
    const third = go();
    await pause(120);
    await Promise.all([second, third, go()]);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!, String(i)).toBeGreaterThanOrEqual(190);
  });

  it("and not used holds the next one back by that slot's own gap and no more: until one gap after it", () => {
    const pacer = timed();
    const now = Date.now();
    pacer.reserve(now + 200); // the first, waiting
    pacer.reserve(now + 400); // the second, given out and never used
    pacer.record(now + 200);
    expect(pacer.nextAllowedAt(now + 200)).toBe(now + 600);
    // The next one takes its place as usual: nothing adds up.
    pacer.record(now + 600);
    expect(pacer.nextAllowedAt(now + 600)).toBe(now + 800);
  });
});
