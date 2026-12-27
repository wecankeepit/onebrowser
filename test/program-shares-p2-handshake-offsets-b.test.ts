import { describe, expect, it } from "vitest";
import { ACCOUNT, sim } from "./helpers/p2-handshake-sim.ts";

describe("two real services on one account of 4, write then read (contract multi-node §14.5)", () => {
  it("every offset (the linuxbox beat :15 to :29, read :0 to :29) of the two nodes' read and beat timers over a 30-second round, in steps of a second, never passes the account through a cut and a hand-back", async () => {
    for (let beat = 15; beat < 30; beat++) {
      for (let read = 0; read < 30; read++) {
        const s = sim(60, { timers: { mini: { beat: 0, read: 7 }, linuxbox: { beat, read } } });
        const label = `linuxbox beats at :${beat}, reads at :${read}`;
        await s.run(70, `warm-up, ${label}`);
        s.cut("mini", true);
        await s.run(130, `mini cut, ${label}`);
        s.cut("mini", false);
        await s.run(150, `mini back, ${label}`);
        expect(s.total(), label).toBe(ACCOUNT);
      }
    }
  }, 600_000);
});
