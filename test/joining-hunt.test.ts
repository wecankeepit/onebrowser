/** Random runs over computers that join, leave and are taken away (test/helpers/joining-hunt.ts). A failure names its run; `joiningHunt(run)` alone gives the same one again. */
import { describe, expect, it } from "vitest";
import { joiningHunt } from "./helpers/joining-hunt.ts";

describe("the search", () => {
  it("finds no turn over the figure, nobody in a list without a yes, and all in order at the end", async () => {
    let joined = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const { broken, joined: more } = await joiningHunt(seed);
      expect(broken).toBeNull();
      joined += more;
    }
    // It did look at something.
    expect(joined).toBeGreaterThan(500);
  }, 240_000);
});
