import { describe, expect, it } from "vitest";
import { ACCOUNT, NODES, SHARES, sim } from "./helpers/p2-handshake-sim.ts";

describe("two real services on one account of 4, write then read (contract multi-node §14.5)", () => {
  it("settle at 3 and 1 from a cold start, with nothing started before each has written and read", async () => {
    const s = sim(200);
    await s.run(130, "start");
    expect(s.running("mini")).toBe(3);
    expect(s.running("linuxbox")).toBe(1);
    expect(s.published("mini")).toBe(3);
    expect(s.published("linuxbox")).toBe(1);
    expect(s.catalogs).toEqual({ mini: 3, linuxbox: 1 });
  });

  for (const turn of [45, 200, 5_000]) {
    it(`a node that sleeps 10 minutes in the same process finds the account whole when it wakes, ${turn} s turns, and never passes it`, async () => {
      for (const sleeper of NODES) {
        const other = sleeper === "mini" ? "linuxbox" : "mini";
        const s = sim(turn);
        await s.run(130, "warm-up");
        s.sleep(sleeper);
        await s.run(600, `${sleeper} asleep, ${turn} s turns`);
        s.wake(sleeper);
        await s.run(400, `${sleeper} awake, ${turn} s turns`);
        // Asleep, the other node borrowed (a gone peer); after waking the shares are back as they were, once the borrower's turns have ended.
        if (turn < 5_000) {
          expect(s.nodes[other].svc.share("codex").value, `${sleeper} woke, ${turn} s`).toBe(SHARES[other]);
          expect(s.nodes[sleeper].svc.share("codex").value).toBe(SHARES[sleeper]);
          expect(s.catalogs[sleeper]).toBe(SHARES[sleeper]);
          expect(s.catalogs[other]).toBe(SHARES[other]);
          expect(s.total()).toBe(ACCOUNT);
        } else {
          // Turns of 5,000 s outlast the test: the node that woke starts nothing while the borrower's turns count against the account, and says so.
          expect(s.nodes[sleeper].svc.share("codex").value, `${sleeper} woke, ${turn} s`).toBeLessThanOrEqual(SHARES[sleeper]);
          expect(s.running(other)).toBe(ACCOUNT);
        }
      }
    });
  }

  it("a node cut off for 100 to 200 s, in steps of a second, with the two timers offset, never passes the account, and goes back to its share after", async () => {
    for (const cutNode of NODES) {
      for (let outage = 100; outage <= 200; outage++) {
        const s = sim(60);
        await s.run(100, `warm-up ${cutNode} ${outage}`);
        s.cut(cutNode, true);
        await s.run(outage, `${cutNode} cut ${outage} s`);
        s.cut(cutNode, false);
        await s.run(330, `${cutNode} back after ${outage} s`);
        expect(s.nodes.mini.svc.share("codex").value, `${cutNode} ${outage}`).toBe(3);
        expect(s.nodes.linuxbox.svc.share("codex").value, `${cutNode} ${outage}`).toBe(1);
        expect(s.total(), `${cutNode} ${outage}`).toBe(4);
      }
    }
  }, 300_000);

  it("the same with the other node cut, and the first node's timers moved (every third offset of each)", async () => {
    for (let beat = 0; beat < 30; beat += 3) {
      for (let read = 0; read < 30; read += 3) {
        const s = sim(60, { timers: { mini: { beat, read }, linuxbox: { beat: 11, read: 19 } }, readLatency: 2, writeLatency: 2 });
        const label = `mini beats at :${beat}, reads at :${read}`;
        await s.run(70, `warm-up, ${label}`);
        s.cut("linuxbox", true);
        await s.run(130, `linuxbox cut, ${label}`);
        s.cut("linuxbox", false);
        await s.run(150, `linuxbox back, ${label}`);
        expect(s.total(), label).toBe(ACCOUNT);
      }
    }
  }, 600_000);

  it("a node whose reads fail for good starts nothing new and keeps nothing it borrowed, and the other node, which cannot be read either, does the same", async () => {
    const s = sim(60);
    await s.run(130, "warm-up");
    for (let i = 0; i < 600; i++) s.failRead.add(s.second() + 1 + i);
    await s.run(600, "reads fail");
    expect(s.nodes.mini.svc.share("codex")).toMatchObject({ value: 0, waiting: true });
    expect(s.nodes.linuxbox.svc.share("codex")).toMatchObject({ value: 0, waiting: true });
    expect(s.total()).toBe(0);
  });
});
