/**
 * Card RL1 (contract multi-node §11.5): a node that prefers another takes what that node released at a stop after 45 s, not after 120 s of silence; and
 * nothing else got easier. Two nodes and one fake of the project's Firestore (the rule included), on a clock that runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS, TAKEOVER_EXTRA_MS, type HoldDocument, type HoldState } from "../src/holds/document.ts";
import { Holds, RELEASE_TAKE_MS, RESTART_GRACE_MS, TICK_MS, releasedAt } from "../src/holds/manager.ts";
import { HoldsStore, type HoldsFirestore } from "../src/holds/store.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";

const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const NAMES = Array.from({ length: 24 }, (_, i) => `id-${String(i).padStart(2, "0")}`);
const ONE = ["id-00"];
const HOLD = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;

let fs: FakeFirestore;
interface Node {
  holds: Holds;
  events: Array<{ at: number; type: string; msg: string }>;
  reads: string[];
  /** While true, this node cannot read a heartbeat. */
  deaf: boolean;
}

function makeNode(name: string, options: { names?: string[]; gapMs?: number; usedAt?: number } = {}): Node {
  const names = options.names ?? ONE;
  const client = fs.client(name);
  const node: Node = { holds: null as never, events: [], reads: [], deaf: false };
  const store: HoldsFirestore = {
    get: (path) => {
      node.reads.push(path);
      return node.deaf && path.includes("/nodes/") ? Promise.reject(new Error("unreachable")) : client.get(path);
    },
    commit: (path, data, o) => client.commit(path, data, o),
  };
  const counts = options.usedAt === undefined ? {} : { profile: { hour: [options.usedAt], day: 1, dayStart: BASE - 12 * 3_600_000 } };
  const state = { counts, pauses: {}, breaker: null } as unknown as HoldState;
  node.holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store, owner: "owner" })),
    state: {
      snapshot: () => structuredClone(state),
      seed: () => undefined,
      minGapMs: () => options.gapMs ?? 0,
      mergeStandby: () => undefined,
      siteProfile: () => false,
      signedOut: () => false,
      signedIn: () => true,
      inUse: () => false,
      standbyUse: () => ({}),
    },
    identities: () => names,
    prefer: () => Object.fromEntries(names.map((n) => [n, "mini"])),
    peers: () => ["mini", "linuxbox"].filter((n) => n !== name),
    record: (event) => node.events.push({ at: Date.now() - BASE, type: event.type, msg: event.msg }),
  });
  return node;
}

const beat = () => fs.setHeartbeat("owner", "mini", { lastSeen: new Date().toISOString() });
const now = () => Date.now() - BASE;
const held = (node: Node, names = ONE) => names.filter((n) => node.holds.held(n)).length;

/** Lets `ms` pass, a second at a time. `beats`: the mini writes its heartbeat every 30 s. */
async function pass(ms: number, each: () => void = () => {}, beats = false): Promise<void> {
  for (let left = ms; left > 0; left -= 1000) {
    if (beats && now() % 30_000 === 0) beat();
    await vi.advanceTimersByTimeAsync(1000);
    each();
  }
}

/** Both nodes up for five minutes, the mini holding everything; then the mini lets go, by a stop or for a restart, and its last beat is `lastBeatMs` after that. */
async function letGo(names: string[], options: { restart?: boolean; lastBeatMs?: number; usedAt?: number; gapMs?: number } = {}): Promise<{ linuxbox: Node; at: number }> {
  const mini = makeNode("mini", { names, ...(options.usedAt === undefined ? {} : { usedAt: options.usedAt }) });
  const linuxbox = makeNode("linuxbox", { names, gapMs: options.gapMs ?? 0 });
  beat();
  mini.holds.start();
  await pass(3_000);
  linuxbox.holds.start();
  await pass(297_000, () => {}, true);
  expect(held(mini, names)).toBe(names.length);
  mini.holds.stop();
  beat();
  await mini.holds.releaseAll({ restart: options.restart ?? false });
  const at = now();
  if (options.lastBeatMs) {
    await pass(options.lastBeatMs);
    beat();
  }
  return { linuxbox, at };
}

beforeEach(() => {
  vi.useFakeTimers({ now: BASE });
  fs = new FakeFirestore();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("a preferred node that stopped on purpose (card RL1)", () => {
  it("its 24 holds are taken 45 to 60 s after it let them go, a last beat 5 s after the release or none", async () => {
    for (const lastBeatMs of [0, 5_000]) {
      fs = new FakeFirestore();
      const { linuxbox, at } = await letGo(NAMES, { lastBeatMs });
      const seen: number[] = [];
      await pass(70_000, () => {
        while (seen.length < held(linuxbox, NAMES)) seen.push(now() - at);
      });
      expect(seen).toHaveLength(24);
      expect(seen[0]!).toBeGreaterThanOrEqual(RELEASE_TAKE_MS);
      expect(seen.at(-1)!).toBeLessThanOrEqual(60_000);
      expect(linuxbox.events.filter((e) => e.type === "holds.taken")).toHaveLength(24);
      linuxbox.holds.stop();
    }
  });

  it("the taker keeps them while the stopped node's last beat is still under 120 s old, and gives them back only after 60 s of new beats", async () => {
    const { linuxbox } = await letGo(ONE, { lastBeatMs: 5_000 });
    await pass(400_000, () => {
      if (linuxbox.events.some((e) => e.type === "holds.taken")) expect(held(linuxbox)).toBe(1);
    });
    expect(held(linuxbox)).toBe(1);
    const back = makeNode("mini");
    const from = now();
    beat();
    back.holds.start();
    let gave: number | null = null;
    await pass(200_000, () => void (gave ??= held(linuxbox) === 0 ? now() - from : null), true);
    expect(gave!).toBeGreaterThanOrEqual(60_000);
    expect(held(back)).toBe(1);
    expect(linuxbox.events.filter((e) => e.type === "holds.taken")).toHaveLength(1);
    expect(linuxbox.events.filter((e) => e.type === "holds.released")).toHaveLength(1);
    linuxbox.holds.stop();
    back.holds.stop();
  });

  it("a restart of 27 s keeps everything", async () => {
    const { linuxbox } = await letGo(NAMES, { restart: true });
    await pass(27_000);
    const back = makeNode("mini", { names: NAMES });
    beat();
    back.holds.start();
    await pass(300_000, () => expect(held(linuxbox, NAMES)).toBe(0), true);
    expect(held(back, NAMES)).toBe(24);
    linuxbox.holds.stop();
    back.holds.stop();
  });

  it("a restart of 60 s goes over and back once, and never has two holders", async () => {
    const { linuxbox } = await letGo(ONE, { restart: true });
    await pass(60_000);
    expect(held(linuxbox)).toBe(1);
    const back = makeNode("mini");
    beat();
    back.holds.start();
    await pass(400_000, () => expect(held(linuxbox) + held(back)).toBeLessThanOrEqual(1), true);
    expect(held(back)).toBe(1);
    expect(linuxbox.events.filter((e) => e.type === "holds.taken")).toHaveLength(1);
    expect(back.events.filter((e) => e.type === "holds.taken")).toHaveLength(1);
    linuxbox.holds.stop();
    back.holds.stop();
  });

  it("the wait before use after such a take stays the one of a released hold: at once when idle, the gap and 30 s when just used", async () => {
    for (const recent of [false, true]) {
      fs = new FakeFirestore();
      const start = Date.now();
      const { linuxbox } = await letGo(ONE, { gapMs: 20_000, usedAt: recent ? start + 290_000 : start - 3_000_000 });
      let took: number | null = null;
      let usable: number | null = null;
      await pass(150_000, () => {
        took ??= held(linuxbox) === 1 ? now() : null;
        usable ??= linuxbox.holds.usable("id-00") ? now() : null;
      });
      expect(took).not.toBeNull();
      if (recent) expect(usable! - took!).toBeGreaterThanOrEqual(20_000 + TAKEOVER_EXTRA_MS - 1000);
      else expect(usable).toBe(took);
      linuxbox.holds.stop();
    }
  });
});

describe("what did not get easier (card RL1)", () => {
  /** When linuxbox took it, measured from the mini's last beat. */
  async function tookAfter(linuxbox: Node, lastBeat: number): Promise<number> {
    let took: number | null = null;
    await pass(300_000, () => void (took ??= held(linuxbox) === 1 ? now() - lastBeat : null));
    linuxbox.holds.stop();
    return took!;
  }

  it("a beat 15 s after the release says the node lives: the 120 s of silence, and the document is not read any more often for it", async () => {
    const { linuxbox } = await letGo(ONE, { lastBeatMs: 15_000 });
    const lastBeat = now();
    await pass(35_000);
    const from = linuxbox.reads.length;
    await pass(60_000);
    expect(linuxbox.reads.slice(from).filter((path) => path === HOLD("id-00")).length).toBeLessThanOrEqual(3);
    expect(held(linuxbox)).toBe(0);
    expect((await tookAfter(linuxbox, lastBeat))!).toBeGreaterThan(120_000);
  });

  it("a hold that ran out with no release waits for the 120 s", async () => {
    const mini = makeNode("mini");
    const linuxbox = makeNode("linuxbox");
    beat();
    mini.holds.start();
    await pass(3_000);
    linuxbox.holds.start();
    await pass(117_000, () => {}, true);
    // Killed: no release, no more beats.
    mini.holds.stop();
    beat();
    expect(await tookAfter(linuxbox, now())).toBeGreaterThan(120_000);
  });

  it("a node that lives and gives one hold up goes on beating, and it is not taken for stopped", async () => {
    const { linuxbox } = await letGo(ONE);
    await pass(200_000, () => expect(held(linuxbox)).toBe(0), true);
    linuxbox.holds.stop();
  });

  it("a heartbeat that cannot be read takes nothing, and the next one that can does", async () => {
    const { linuxbox } = await letGo(ONE);
    await pass(RELEASE_TAKE_MS - 2 * TICK_MS);
    linuxbox.deaf = true;
    await pass(40_000);
    expect(held(linuxbox)).toBe(0);
    linuxbox.deaf = false;
    await pass(TICK_MS + 1000);
    expect(held(linuxbox)).toBe(1);
    linuxbox.holds.stop();
  });
});

describe("when a release was made (card RL1)", () => {
  const doc = (holdUntil: number, updatedAt: number | null) => ({ holder: "mini", holdUntil, updatedAt }) as HoldDocument;

  it("a stop's is its holdUntil, a restart's 30 s before it, and a hold taken or renewed is none", () => {
    expect(releasedAt(doc(1_000_000, 1_000_200))).toBe(1_000_000);
    expect(releasedAt(doc(1_000_000 + RESTART_GRACE_MS, 1_000_200))).toBe(1_000_000);
    expect(releasedAt(doc(1_000_000 + HOLD_MS, 1_000_200))).toBeNull();
    expect(releasedAt(doc(1_000_000, null))).toBeNull();
  });

  it("a restart's that lands 20 s late is read as a stop's, 30 s later than it was; a stop's that lands late stays a stop's", () => {
    expect(releasedAt(doc(1_000_000 + RESTART_GRACE_MS, 1_020_000))).toBe(1_000_000 + RESTART_GRACE_MS);
    expect(releasedAt(doc(1_000_000, 1_020_000))).toBe(1_000_000);
  });
});

describe("the way back (card RL1)", () => {
  /** The mini stopped, linuxbox took over, the mini starts `phase` ms later than a round number: how long nobody held it on the way back, and the mini's reads. */
  async function wayBack(phase: number): Promise<{ unheld: number; reads: number[] }> {
    fs = new FakeFirestore();
    const { linuxbox } = await letGo(ONE);
    await pass(180_000 + phase);
    expect(held(linuxbox)).toBe(1);
    const back = makeNode("mini");
    const from = now();
    beat();
    back.holds.start();
    let gave: number | null = null;
    let took: number | null = null;
    const reads: number[] = [];
    let seen = 0;
    await pass(
      200_000,
      () => {
        const n = back.reads.filter((path) => path === HOLD("id-00")).length;
        if (n > seen) reads.push(now() - from);
        seen = n;
        gave ??= held(linuxbox) === 0 ? now() : null;
        took ??= held(back) === 1 ? now() : null;
        // A daemon beats at its start and 30 s after its last beat (src/seats/bridge/index.ts), not at round times of the clock.
        if ((now() - from) % 30_000 === 0) beat();
      },
    );
    linuxbox.holds.stop();
    back.holds.stop();
    return { unheld: took! - gave!, reads };
  }

  it("a hand-back is found by one look more, between the looks at 60 and 90 s: nobody holds it for 15 s at most in nearly every case, and the rhythm stays", async () => {
    const all: number[] = [];
    for (let phase = 0; phase < 30_000; phase += 3_000) {
      const { unheld, reads } = await wayBack(phase);
      all.push(unheld);
      const looks = reads.map((at) => Math.round((at - reads[0]!) / 5_000) * 5);
      expect(looks.filter((s) => s % 30 !== 0), `phase ${phase}: ${looks}`).toEqual(looks.at(-1)! >= 75 ? [75] : []);
    }
    if (process.env["RL1_SAY"]) console.log("unheld", all.join(" "));
    expect(all.filter((ms) => ms <= 16_000).length).toBeGreaterThanOrEqual(9);
    expect(Math.max(...all)).toBeLessThanOrEqual(31_000);
  });
});
