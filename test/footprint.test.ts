import { describe, expect, it } from "vitest";
import { footprintMb, profileFootprintMb } from "../src/chrome/stale.ts";

/**
 * Drive the real `profileFootprintMb`, with the two things that shell out
 * replaced — and record how the measuring one was called, because that is the
 * assertion.
 *
 * Not a reimplementation of the loop. A test that rebuilds the logic it checks
 * agrees with itself, and would not have noticed the very mistake this file is
 * named for.
 */
async function sum(
  pids: number[],
  perPid: (pid: number) => number | null,
): Promise<{ total: number | null; asked: number[][] }> {
  const asked: number[][] = [];
  const total = await profileFootprintMb(
    "/any/profile",
    async (pid) => {
      asked.push([pid]);
      return perPid(pid);
    },
    async () => pids,
  );
  return { total, asked };
}

describe("summing phys_footprint across a profile's processes", () => {
  /**
   * The synthetic two-process case the manager asked for. Two processes of 100
   * and 60 must come back as 160 — and the tool must have been asked twice,
   * once each, because that is the part that would silently break.
   */
  it("calls once per pid and adds the answers", async () => {
    const { total, asked } = await sum([11, 22], (pid) => (pid === 11 ? 100 : 60));
    expect(total).toBe(160);
    expect(asked).toEqual([[11], [22]]);
  });

  /**
   * And never one call with the list. This is the assertion the trap is about:
   * the tool answers for the *first* pid and ignores the rest, so a single call
   * with nine pids returns roughly a ninth of the truth and no error.
   */
  it("never passes more than one pid in a call", async () => {
    const { asked } = await sum([11, 22, 33], () => 100);
    for (const args of asked) {
      expect(args, "footprint does not aggregate; one pid per call").toHaveLength(1);
    }
    expect(asked).toHaveLength(3);
  });

  /**
   * What the trap would have looked like, so the shape is on the record rather
   * than only described. A run that asked once with every pid gets the first
   * process's number and nothing else.
   */
  it("would have under-reported by the number of processes, had it aggregated", async () => {
    // What one call with the whole list returns: the first process, only.
    const asIfAggregated = await sum([11], () => 107);
    const doneProperly = await sum(
      [11, 22, 33, 44, 55, 66, 77, 88],
      (pid) => (pid === 11 ? 107 : 42),
    );
    expect(asIfAggregated.total).toBe(107);
    expect(doneProperly.total).toBe(401);
    // Close to the 402 measured on wired, which is the point: the wrong answer
    // is not absurd, it is merely small.
    expect(asIfAggregated.total! / doneProperly.total!).toBeLessThan(0.3);
  });

  /**
   * And the parser against the real tool, on this process, so the units are
   * read from what `footprint` prints rather than from what I remember it
   * printing. Skipped where the tool is not installed, which is every machine
   * but a Mac.
   */
  it("reads a real phys_footprint off this very process", async () => {
    const mine = await footprintMb(process.pid);
    if (process.platform !== "darwin") {
      // Nowhere else has the tool; `null` is the honest answer and the card
      // shows "measuring…" for ever, which is true.
      expect(mine).toBeNull();
      return;
    }
    // On the machine this is for, a null means the parser stopped matching what
    // the tool prints — and returning early on null would let exactly that
    // become a test which passes by doing nothing.
    expect(mine, "phys_footprint did not parse; has the tool's output changed?").not.toBeNull();
    expect(mine!).toBeGreaterThan(0);
    expect(mine!).toBeLessThan(100_000);
  });

  it("is unknown, not a sum that is too small, where the tool gives no answer for one of them", async () => {
    const { total, asked } = await sum([11, 22, 33], (pid) => {
      if (pid === 22) throw new Error("did not answer");
      return 100;
    });
    expect(total).toBeNull();
    expect(asked).toEqual([[11], [22]]);
  });

  it("tells a process that is gone from a tool that gives no answer", async () => {
    const ends = (error: object) => async () => Promise.reject(Object.assign(new Error("no"), error));
    expect(await footprintMb(11, ends({ code: 1 }))).toBeNull();
    expect(await footprintMb(11, ends({ code: "ENOENT" }))).toBeNull();
    await expect(footprintMb(11, ends({ killed: true }))).rejects.toThrow("no");
  });

  /**
   * A process that has exited between listing and measuring is skipped, not
   * counted as zero — and a profile where every process has gone answers null
   * rather than 0, because "nothing running" and "running and using nothing"
   * are different and only one of them is possible.
   */
  it("skips a process that has gone, and says null when they all have", async () => {
    expect((await sum([11, 22], (pid) => (pid === 11 ? 100 : null))).total).toBe(100);
    expect((await sum([11, 22], () => null)).total).toBeNull();
    // And a profile with no processes at all is null, not zero: "not running"
    // and "running and using nothing" are different, and only one is possible.
    expect((await sum([], () => 100)).total).toBeNull();
  });
});
