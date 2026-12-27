/**
 * The sweep list (24 December 2026, after KL1 stayed red through three batches because no card's own tests read the tree): every test file that lists a folder or reads a file of
 * the tree by name is in `test/sweep-tests.txt`, and nothing else is. A new such file fails here until its line is added, so a head's final check (`scripts/sweep-check.mjs`) cannot lack it.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, no types
import { listed, sweepers } from "../scripts/sweep-check.mjs";

describe("the sweep list", () => {
  it("L1: holds exactly the test files that read the tree", () => {
    const found = sweepers("test");
    const holds = listed("test/sweep-tests.txt");
    expect(found.filter((name: string) => !holds.includes(name)), "reads the tree, not in test/sweep-tests.txt").toEqual([]);
    expect(holds.filter((name: string) => !found.includes(name)), "in test/sweep-tests.txt, reads nothing of the tree").toEqual([]);
    expect(new Set(holds).size).toBe(holds.length);
  });

  it("L2: names no end-to-end file", () => {
    expect(listed("test/sweep-tests.txt").filter((name: string) => name.endsWith(".e2e"))).toEqual([]);
  });
});
