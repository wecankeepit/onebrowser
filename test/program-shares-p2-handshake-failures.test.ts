import { describe, expect, it } from "vitest";
import { sim } from "./helpers/p2-handshake-sim.ts";

describe("two real services on one account of 4, write then read (contract multi-node §14.5)", () => {
  it("a failed read, and a failed write, at each second of the 90 after a cut ends never pass the account, whichever node it is", async () => {
    for (const kind of ["read", "write"] as const) {
      for (const failing of [["mini", "linuxbox"], ["linuxbox", "mini"]] as const) {
        for (let k = 0; k <= 90; k++) {
          const s = sim(60);
          await s.run(70, "warm-up");
          s.cut(failing[0], true);
          await s.run(140, `${failing[0]} cut, ${kind} fails ${k}`);
          s.cut(failing[0], false);
          // One second of failure, at both nodes, k seconds after the cut ends.
          (kind === "read" ? s.failRead : s.failWrite).add(s.second() + k);
          await s.run(240, `${kind} fails ${k} s after ${failing[0]}'s cut`);
          expect(s.nodes.mini.svc.share("codex").value, `${kind} ${k}`).toBe(3);
          expect(s.nodes.linuxbox.svc.share("codex").value, `${kind} ${k}`).toBe(1);
        }
      }
    }
  }, 600_000);
});
