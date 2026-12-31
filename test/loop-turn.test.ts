/**
 * Card S1c: publishers that work in units share one line for the event loop, so two units never run in one loop iteration (kick117: a 1.7 s,
 * an 8.6 s and a 3.6 s unit ran back to back, each publisher having yielded to its own setImmediate, and the loop's longest delay was 15.0 s).
 */
import { describe, expect, it } from "vitest";
import { nextTurn, Stretches } from "../src/loop-turn.ts";

const spin = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

/** Three jobs, each with units of 4 ms, taking turns as given; a 1 ms timer pushes "T" whenever the loop gets to timers. */
async function run(turn: () => Promise<void>): Promise<string[]> {
  const seen: string[] = [];
  const timer = setInterval(() => seen.push("T"), 1);
  const job = async (name: string) => {
    for (let unit = 0; unit < 4; unit++) {
      await turn();
      spin(4);
      seen.push(name);
    }
  };
  await Promise.all([job("a"), job("b"), job("c")]);
  clearInterval(timer);
  return seen;
}

/** The longest run of units with no timer between them. */
const longestRun = (seen: string[]) => {
  let longest = 0;
  let current = 0;
  for (const entry of seen) {
    current = entry === "T" ? 0 : current + 1;
    longest = Math.max(longest, current);
  }
  return longest;
};

describe("the shared turn", () => {
  it("lets a timer run between any two units of any jobs", async () => {
    const seen = await run(nextTurn);
    expect(seen.filter((entry) => entry !== "T")).toHaveLength(12);
    expect(longestRun(seen)).toBe(1);
  });

  it("is what a plain setImmediate per job is not: those run three units in a row", async () => {
    const seen = await run(() => new Promise<void>((done) => setImmediate(done)));
    expect(longestRun(seen)).toBeGreaterThanOrEqual(3);
  });

  it("serves callers in the order they asked", async () => {
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4].map((n) => nextTurn().then(() => void order.push(n))));
    expect(order).toEqual([1, 2, 3, 4]);
  });
});

describe("a unit's stretches", () => {
  it("are the time between its waits, the longest of them, and never the waiting itself", async () => {
    const stretches = new Stretches();
    spin(5);
    await stretches.wait(() => new Promise((done) => setTimeout(done, 300)));
    spin(20);
    await stretches.wait(nextTurn);
    spin(5);
    const longest = stretches.take();
    expect(longest).toBeGreaterThanOrEqual(20);
    expect(longest).toBeLessThan(300);
    // The next unit's begin with it.
    expect(stretches.take()).toBeLessThan(20);
  });

  it("gives back what was waited for, and its failure", async () => {
    const stretches = new Stretches();
    expect(await stretches.wait(async () => "read")).toBe("read");
    await expect(stretches.wait(() => Promise.reject(new Error("gone")))).rejects.toThrow("gone");
  });
});
