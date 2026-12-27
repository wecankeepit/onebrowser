/**
 * What everything waits for, asked of a program that never ends: who is in front, the memory pressure, and whether a Mac has Apple's developer tools. No real program is
 * started: the runner is a stand-in whose child takes no signal.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppleTools, NOT_THERE } from "../src/apple-tools.ts";
import { profileMemoryMb, profilePids } from "../src/chrome/stale.ts";
import { activatePid, frontmost, withFocusGuard, type Front } from "../src/policy/focus.ts";
import { PoolBusy, ProgramPool } from "../src/programs/pool.ts";
import { readSysctlPressure, sysctlText } from "../src/programs/pressure.ts";
import { notBesideStuck } from "../src/run-within.ts";

/** A runner whose programs never end by themselves; `end` lets the first one go. */
function unending() {
  const children: EventEmitter[] = [];
  const exec = (() => {
    const child = Object.assign(new EventEmitter(), { pid: 4321, exitCode: null, signalCode: null, kill: () => true, unref: () => undefined, stdin: null, stdout: null, stderr: null });
    children.push(child);
    return child;
  }) as unknown as NonNullable<Parameters<typeof notBesideStuck>[0]>;
  return { run: notBesideStuck(exec), started: () => children.length, end: () => children[0]!.emit("exit", null, "SIGKILL") };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a program asked again and again", () => {
  it("is not started beside one that was let go and hasn't ended, and is again once it has", async () => {
    const stuck = unending();
    const first = stuck.run("/bin/tool", [], { timeout: 1_000 }).then(() => "answered", (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toContain("did not answer in 1000 ms");
    await expect(stuck.run("/bin/tool", [], { timeout: 1_000 })).rejects.toThrow("has not ended yet");
    expect(stuck.started()).toBe(1);
    stuck.end();
    void stuck.run("/bin/tool", [], { timeout: 1_000 }).catch(() => undefined);
    expect(stuck.started()).toBe(2);
    await vi.advanceTimersByTimeAsync(5_000);
  });
});

describe("the figures on a profile's card, asked for every half minute", () => {
  it("are unknown while the list of processes doesn't come, and no other look is started beside the one that is stuck", async () => {
    const stuck = unending();
    const first = Promise.all([profileMemoryMb("/any/profile", stuck.run), vi.advanceTimersByTimeAsync(15_000)]);
    expect((await first)[0]).toBeNull();
    for (let i = 0; i < 5; i++) expect([await profileMemoryMb("/any/profile", stuck.run), await profilePids("/any/profile", stuck.run)]).toEqual([null, []]);
    expect(stuck.started()).toBe(1);
  });
});

describe("the guard around a page operation", () => {
  const terminal: Front = { pid: 7, bundle: "a.terminal", name: "Terminal" } as Front;

  it("lets the operation go on, gives its result and hands nothing back, where the helper never answers", async () => {
    const stuck = unending();
    const activate = vi.fn(async () => true);
    const operation = vi.fn(async () => "done");
    const result = withFocusGuard("navigate", operation, { daemonPids: () => [99], now: () => frontmost("/bin/focus", stuck.run), activate } as unknown as Parameters<typeof withFocusGuard>[2]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toBe("done");
    expect(operation).toHaveBeenCalledTimes(1);
    expect(activate).not.toHaveBeenCalled();
    expect(stuck.started()).toBe(1);
  });

  it("hands nothing back where only one of the two looks was answered", async () => {
    for (const looks of [[terminal, null], [null, { ...terminal, pid: 99 }]]) {
      const activate = vi.fn(async () => true);
      const answers = [...looks];
      const result = withFocusGuard("navigate", async () => "done", { daemonPids: () => [99], now: async () => answers.shift() ?? null, activate } as unknown as Parameters<typeof withFocusGuard>[2]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await result).toBe("done");
      expect(activate).not.toHaveBeenCalled();
    }
  });

  it("is told no where handing back gets no answer", async () => {
    const answer = activatePid(7, "/bin/focus", unending().run);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await answer).toBe(false);
  });
});

describe("a turn that waits while the memory is asked about", () => {
  it("is refused at its deadline though the reading never ends", async () => {
    const pool = new ProgramPool({ pressure: () => new Promise<number>(() => undefined) });
    const turns = [30_000, 60_000].map((ms) => pool.acquire("codex", { deadlineAt: Date.now() + ms }).then(() => "ran", (error: unknown) => error));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(pool.counts().waiting).toBe(2);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await turns[0]).toBeInstanceOf(PoolBusy);
    expect(pool.counts().waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await turns[1]).toBeInstanceOf(PoolBusy);
    expect(pool.counts()).toMatchObject({ running: 0, waiting: 0 });
  });

  it("goes by what a failed reading counts as, where sysctl never ends", async () => {
    const stuck = unending();
    const level = readSysctlPressure((name) => sysctlText(name, stuck.run));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await level).toBeNull();
    expect(await sysctlText("any", stuck.run)).toBeNull();
    expect(stuck.started()).toBe(1);
  });
});

describe("a Mac whose xcode-select never ends", () => {
  it("counts as one without the tools, asks no second time beside it, and holds nothing up", async () => {
    const stuck = unending();
    const apple = new AppleTools({
      platform: "darwin",
      isStandIn: () => true,
      toolsFolder: async () => (await stuck.run("/usr/bin/xcode-select", ["-p"], { timeout: 5_000 })).stdout,
      say: () => undefined,
    });
    expect(apple.instead("git", "/usr/bin/git")).toBe(`${NOT_THERE}/git`);
    const looked = apple.look();
    await vi.advanceTimersByTimeAsync(10_000);
    await looked;
    expect(apple.instead("python3", "/usr/bin/python3")).toBe(`${NOT_THERE}/python3`);
    await apple.look();
    expect(stuck.started()).toBe(1);
  });
});
