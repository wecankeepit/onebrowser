/**
 * Card SN1 (the manager's, 24 December 2026; contract multi-node §14.5a): the shares of an account that three nodes take. A share has one heir: the nodes stand in one
 * order (larger share first, then the name a to z), the first is heir to every other share and the second to the first's, and only an heir borrows, only while the owner
 * is gone. The lender waits for its heir only. With two nodes nothing changes (test/program-shares-p2.test.ts is the proof of that, word for word).
 *
 * Three real ProgramService instances, mini 2, linuxbox 1, macbook 1 on an account of 4, a turn of 200 s, one second a step. In every second of every case the turns
 * running never pass the account's figure, nor do the limits the heartbeats say; at the end of each case nobody runs below their own share less what their heir's
 * heartbeat says it still has from it.
 */
import { describe, expect, it } from "vitest";
import { effectiveLimit, heirOf, shareOrder, type PeerSource } from "../src/programs/shares.ts";
import { ACCOUNT, NODES, SHARES, T0, sim, type Name } from "./helpers/sn1-sim.ts";

const TURN = 200;
const SETTLE = 150;

async function settled(options: Parameters<typeof sim>[1] = {}) {
  const s = sim(TURN, options);
  await s.run(SETTLE, "all awake");
  return s;
}

describe("the order and the heir", () => {
  it("puts the larger share first, then the name a to z; the first is heir to every other share, the second to the first's", () => {
    const order = shareOrder({ mini: 2, macbook: 1, linuxbox: 1 });
    expect(order).toEqual(["mini", "linuxbox", "macbook"]);
    expect(heirOf(order, "linuxbox")).toBe("mini");
    expect(heirOf(order, "macbook")).toBe("mini");
    expect(heirOf(order, "mini")).toBe("linuxbox");
    expect(shareOrder({ b: 1, a: 1, c: 1 })).toEqual(["a", "b", "c"]);
    expect(heirOf(["only"], "only")).toBeNull();
  });
});

describe("the rule on three nodes, as a pure function", () => {
  const looks = (spec: Record<string, { status: "alive" | "gone"; running?: number; borrowed?: number; from?: Record<string, number>; shares?: Record<string, number> }>): PeerSource => ({
    look: (node) => {
      const s = spec[node] ?? { status: "alive" as const };
      return { status: s.status, readAt: T0, running: () => s.running, borrowed: () => s.borrowed, from: () => s.from, shares: () => s.shares };
    },
  });
  const all = { mini: 2, linuxbox: 1, macbook: 1 };
  const same = { shares: all };
  const input = (self: Name, watch: PeerSource) => ({ surface: "codex", own: SHARES[self], account: ACCOUNT, peers: Object.fromEntries(NODES.filter((n) => n !== self).map((n) => [n, SHARES[n]])), watch, now: T0, self });

  it("lets only the heir borrow: with macbook gone, mini does and linuxbox does not", () => {
    const watch = looks({ macbook: { status: "gone" }, mini: { status: "alive", ...same }, linuxbox: { status: "alive", ...same } });
    expect(effectiveLimit(input("mini", watch))).toMatchObject({ value: 3, borrowed: 1, from: ["macbook"], parts: { macbook: 1 } });
    expect(effectiveLimit(input("linuxbox", watch))).toMatchObject({ value: 1, borrowed: 0, from: [] });
  });

  it("makes the second node heir to the first's share only, so that a gone macbook's is unused when mini is gone too", () => {
    const watch = looks({ mini: { status: "gone" }, macbook: { status: "gone" }, linuxbox: { status: "alive", ...same } });
    expect(effectiveLimit(input("linuxbox", watch))).toMatchObject({ value: 3, borrowed: 2, from: ["mini"], parts: { mini: 2 } });
  });

  it("waits for the heir named in `from` only, and for an older build (borrowed, no `from`) as if it took from every node", () => {
    const named = looks({ linuxbox: { status: "alive", ...same, running: 2, borrowed: 1, from: { macbook: 1 } }, macbook: { status: "gone" } });
    expect(effectiveLimit(input("mini", named))).toMatchObject({ waiting: false, value: 2 });
    const mine = looks({ linuxbox: { status: "alive", ...same, running: 3, borrowed: 2, from: { mini: 2 } }, macbook: { status: "alive", ...same } });
    expect(effectiveLimit(input("mini", mine))).toMatchObject({ waiting: true, why: "peer_borrowing", value: 0 });
    const part = looks({ linuxbox: { status: "alive", ...same, running: 2, borrowed: 1, from: { mini: 1 } }, macbook: { status: "alive", ...same } });
    expect(effectiveLimit(input("mini", part))).toMatchObject({ waiting: false, value: 1 }); // its share less what the heir still has from it
    const older = looks({ linuxbox: { status: "alive", running: 2, borrowed: 1 }, macbook: { status: "alive", ...same } });
    expect(effectiveLimit(input("mini", older))).toMatchObject({ waiting: true, why: "peer_borrowing" });
  });

  it("borrows nothing while a living peer's shares differ or are not said, and says which", () => {
    const unlike = looks({ macbook: { status: "gone" }, linuxbox: { status: "alive", shares: { mini: 1, linuxbox: 1, macbook: 1 } } });
    expect(effectiveLimit(input("mini", unlike))).toMatchObject({ value: 2, borrowed: 0, wanted: 0, mismatch: ["linuxbox"], parts: {} });
    const none = looks({ macbook: { status: "gone" }, linuxbox: { status: "alive" } });
    expect(effectiveLimit(input("mini", none))).toMatchObject({ value: 2, borrowed: 0, mismatch: ["linuxbox"] });
  });
});

describe("three real nodes, one asleep", () => {
  it.each([
    ["mini", { mini: 0, linuxbox: 3, macbook: 1 }],
    ["linuxbox", { mini: 3, linuxbox: 0, macbook: 1 }],
    ["macbook", { mini: 3, linuxbox: 1, macbook: 0 }],
  ] as const)("%s asleep: the account is used whole by the heir and the others' own, and never passed (contract table, 'one heir' column)", async (sleeper, expected) => {
    const s = await settled();
    expect(NODES.map((n) => s.running(n))).toEqual([2, 1, 1]);
    s.sleep(sleeper);
    await s.run(TURN * 2 + 60, `${sleeper} asleep`);
    for (const n of NODES) expect(s.running(n), `${n} while ${sleeper} sleeps`).toBe(expected[n]);
    expect(s.total()).toBe(ACCOUNT);
  });

  it("the third returns while borrowed turns run: it waits for its heir, nothing passes the figure, and every node ends on its own share", async () => {
    const s = await settled();
    s.sleep("macbook");
    await s.run(TURN * 2, "macbook asleep");
    expect(s.running("mini")).toBe(3);
    s.wake("macbook");
    // Its first minutes: it may not start on a share its heir is still using, and mini's turn over it ends in time.
    let waited = 0;
    for (let i = 0; i < TURN * 2 + 120; i++) {
      await s.step();
      s.checkFloor();
      expect(s.violations, `floor at second ${s.second()}`).toEqual([]);
      expect(s.total(), `second ${s.second()}`).toBeLessThanOrEqual(ACCOUNT);
      if (s.running("macbook") === 0) waited++;
    }
    expect(waited).toBeGreaterThan(0);
    expect(NODES.map((n) => s.running(n))).toEqual([2, 1, 1]);
    for (const n of NODES) expect(s.running(n)).toBeGreaterThanOrEqual(s.floor(n));
  });

  it("two of three gone: the heir to both takes both; the second takes only the first's; the third alone keeps its own", async () => {
    let s = await settled();
    s.sleep("linuxbox");
    s.sleep("macbook");
    await s.run(TURN * 2 + 60, "mini alone");
    expect(s.running("mini")).toBe(4);

    s = await settled();
    s.sleep("mini");
    s.sleep("macbook");
    await s.run(TURN * 2 + 60, "linuxbox and not macbook");
    expect(s.running("linuxbox")).toBe(3);

    s = await settled();
    s.sleep("mini");
    s.sleep("linuxbox");
    await s.run(TURN * 2 + 60, "macbook alone");
    expect(s.running("macbook")).toBe(1);
  });

  it("the heir gone as well: the share stays unused, no second heir takes it", async () => {
    const s = await settled();
    // macbook's heir is mini; with both gone linuxbox does not stand in for it.
    s.sleep("mini");
    s.sleep("macbook");
    await s.run(TURN * 2 + 60, "mini and macbook asleep");
    expect(s.running("linuxbox")).toBe(3);
    expect(s.total()).toBe(3);
    expect(s.doc("linuxbox")?.["from"]).toEqual({ mini: 2 });
  });
});

describe("three real nodes, beliefs that differ", () => {
  it("two nodes read the third differently in the same minute: macbook asleep, linuxbox reads an old document of it (alive), mini reads it gone; only mini's heir share is used", async () => {
    const s = await settled({ lag: { linuxbox: { macbook: 25 } } });
    s.sleep("macbook");
    await s.run(TURN * 2 + 60, "different beliefs");
    expect(s.running("mini")).toBe(3);
    expect(s.running("linuxbox")).toBe(1);
  });

  it("and the other way round: mini is told an old document of macbook, linuxbox reads it gone", async () => {
    const s = await settled({ lag: { mini: { macbook: 25 } } });
    s.sleep("macbook");
    await s.run(TURN * 2 + 60, "different beliefs, the other way");
    expect(s.running("linuxbox")).toBe(1);
    expect(s.total()).toBeLessThanOrEqual(ACCOUNT);
  });

  it("shares that differ: a node whose config has another figure for mini's share, and nobody borrows on hearing it; own shares go on, and it is said", async () => {
    const s = await settled({ believes: { linuxbox: { mini: 1, linuxbox: 1, macbook: 1 } } });
    s.sleep("macbook");
    await s.run(TURN * 2 + 60, "shares differ");
    expect(s.running("mini")).toBe(2);
    expect(s.running("linuxbox")).toBe(1);
    const said = [...s.nodes.mini.events, ...s.nodes.linuxbox.events].filter((e) => e.type === "program.share_mismatch");
    expect(said.length).toBeGreaterThanOrEqual(2);
    expect(said.every((e) => /borrows nothing on it/.test(e.msg))).toBe(true);
  });

  it("one peer an older build: it takes every gone share and says no `from`, so its lender waits; nothing passes the figure", async () => {
    const s = await settled({ older: ["linuxbox"] });
    s.sleep("macbook");
    await s.run(TURN * 2 + 60, "one older build");
    expect(s.total()).toBeLessThanOrEqual(ACCOUNT);
    // The older node uses the gone share whole; mini does not take it too, and does not run on a share it knows to be borrowed from it.
    expect(s.running("linuxbox")).toBe(2);
    expect(s.running("mini")).toBeLessThanOrEqual(2);
  });
});
