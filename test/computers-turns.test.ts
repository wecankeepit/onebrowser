/** The rule by which a person's computers divide a program's turns (src/computers/turns.ts), by a random search over the real class. A long one: test/helpers/turns-hunt.ts. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { divide, GONE_MS, TurnShares, type TurnStore } from "../src/computers/turns.ts";
import { MAX_DEADLINE_MS } from "../src/programs/requests.ts";
import { hunt } from "./helpers/turns-hunt.ts";

const seeds = (n: number, from = 0) => Array.from({ length: n }, (_, i) => from + i);
async function first(runs: number[], options?: Parameters<typeof hunt>[1]) {
  for (const seed of runs) {
    const broken = await hunt(seed, options);
    if (broken) return broken;
  }
  return null;
}

describe("a program's turns among a person's computers", () => {
  it("are dealt out one by one in the list's order", () => {
    expect(divide(["a", "b"], 3)).toEqual({ a: 2, b: 1 });
    expect(divide(["a", "b", "c"], 2)).toEqual({ a: 1, b: 1, c: 0 });
    expect(divide(["a"], 4)).toEqual({ a: 4 });
  });

  it("of a removed computer count for as long as the longest a request lets one run", () => {
    // Raise one and the other has to follow, here and in the database's rule.
    const [, hours] = /gone \+ duration\.value\((\d+), 'h'\)/.exec(readFileSync("firestore.home.rules", "utf8"))!;
    expect(Number(hours) * 3_600_000).toBe(MAX_DEADLINE_MS);
    expect(GONE_MS).toBe(MAX_DEADLINE_MS + 2 * 60_000);
  });

  it("are never more than the figure, whatever happens to the computers, their disks, the network and the document", async () => {
    expect(await first(seeds(150))).toBeNull();
  }, 60_000);

  it("are all in use again after every trouble has ended", async () => {
    expect(await first(seeds(40, 1_000), { calm: 1_600 })).toBeNull();
  }, 60_000);

  it("say that the versions don't fit after five refused writes in a row, and no longer once there is nothing left to write", async () => {
    let doc: { version: string; data: { n: number; lost: number; rows: Record<string, unknown> } } | null = null;
    let refuse = false;
    let clock = 0;
    let taking: Record<string, number> = { codex: 4 };
    const store: TurnStore = {
      me: () => ({ id: "one", place: "c0" }),
      read: async () => structuredClone(doc),
      write: async (_version, { n, lost, mine }) => {
        if (refuse) throw new Error("403");
        doc = { version: String(n), data: { n, lost, rows: mine ? { one: mine } : {} } };
        return doc.version;
      },
    };
    const turns = new TurnShares({ self: () => "mini", list: () => ["mini", "study"], taking: () => taking, running: () => ({}), store, load: () => null, save: () => {}, record: () => {}, steady: () => clock, random: () => 1 });
    const looks = async (times: number) => {
      for (let i = 0; i < times; i++) {
        clock += 10 * 60_000;
        await turns.tick();
      }
    };
    await looks(6);
    expect(turns.limit("codex")).toBe(4);
    refuse = true;
    taking = { codex: 4, hermes: 2 };
    await looks(4);
    expect(turns.now()!.fits).toBe(true);
    await looks(1);
    expect(turns.now()!.fits).toBe(false);
    taking = { codex: 4 };
    await looks(1);
    expect(turns.now()).toMatchObject({ read: true, fits: true });
    expect(turns.limit("codex")).toBe(4);
  });

  it("would be more without the condition on each write, which this search finds", async () => {
    let over = 0;
    for (const seed of seeds(20)) if (await hunt(seed, { loose: true })) over++;
    expect(over).toBeGreaterThan(15);
  }, 60_000);
});
