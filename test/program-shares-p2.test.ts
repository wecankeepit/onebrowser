/**
 * Card P2 (the manager's, 23 December 2026; contract multi-node §13.3): the shares of an account two nodes take. Another node's share is used only
 * while that node has been gone for as long as a hold takes to expire (117 s by its own heartbeat), goes back when it returns, and across both nodes the
 * turns never pass the account's measured figure, the hand-back included. A peer that cannot be read is not gone.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { ProgramPool } from "../src/programs/pool.ts";
import { effectiveLimit, OWN_BEAT_MAX_MS, PEER_GONE_MS, PEER_READ_EVERY_MS, PEER_READ_FRESH_MS, PeerWatch, type PeerSource } from "../src/programs/shares.ts";
import { ProgramService } from "../src/programs/service.ts";
import { HOLD_MS, CLOCK_MARGIN_MS } from "../src/holds/document.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const T0 = Date.parse("2026-12-23T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const beat = (at: number, shares?: Record<string, { running: number; borrowed?: number; limit?: number }>) => ({ lastSeen: iso(at), ...(shares ? { programShares: shares } : {}) });

/** A watch whose heartbeats a test writes, and whose reads it times itself. */
function rig(initial: Record<string, Record<string, unknown> | null> = {}) {
  let now = T0;
  const docs = new Map<string, Record<string, unknown> | null>(Object.entries(initial));
  const failing = new Set<string>();
  const watch = new PeerWatch({
    read: async (node) => {
      if (failing.has(node)) throw new Error("unreachable");
      return docs.get(node) ?? null;
    },
    peers: () => ["linuxbox", "mini"],
    now: () => now,
  });
  return {
    watch,
    docs,
    failing,
    at: () => now,
    advance: (ms: number) => void (now += ms),
    set: (node: string, doc: Record<string, unknown> | null) => void docs.set(node, doc),
  };
}

describe("when a peer counts as gone", () => {
  it("is a hold's life plus the clock margin: 117 s, the time after which §11 lets another node take its identities", () => {
    expect(PEER_GONE_MS).toBe(HOLD_MS + CLOCK_MARGIN_MS);
    expect(PEER_GONE_MS).toBe(117_000);
  });

  it("is alive just under that age and gone at it, by the heartbeat's own lastSeen", async () => {
    const r = rig({ linuxbox: beat(T0 - (PEER_GONE_MS - 1)) });
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("alive");
    r.set("linuxbox", beat(T0 - PEER_GONE_MS));
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("gone");
  });

  it("is unread where nothing was read, stale where the read failed or the time cannot be read, absent only where a read found no document at all", async () => {
    const r = rig({ linuxbox: beat(T0 - 10 * PEER_GONE_MS), mini: null });
    expect(r.watch.look("linuxbox", r.at()).status).toBe("unread");
    expect(r.watch.look("linuxbox", r.at()).readAt).toBeNull();
    r.advance(24 * 3_600_000);
    expect(r.watch.look("linuxbox", r.at()).status).toBe("unread"); // no time-out: a day without a read is still unread
    r.failing.add("linuxbox");
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("unread"); // the read failed
    r.failing.clear();
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("gone");
    expect(r.watch.look("linuxbox", r.at()).readAt).toBe(r.at());
    expect(r.watch.look("mini", r.at()).status).toBe("absent"); // the read succeeded and there is no document: a peer that has never beaten has borrowed nothing
    r.set("mini", { lastSeen: "not a time" });
    await r.watch.tick();
    expect(r.watch.look("mini", r.at()).status).toBe("stale"); // a document is there and says nothing this node can read: wait
    r.set("mini", {});
    await r.watch.tick();
    expect(r.watch.look("mini", r.at()).status).toBe("stale");
  });

  it("judges the heartbeat's age at the time of the read, and a read older than two missed ones says nothing, for as long as it is old (no time-out)", async () => {
    const r = rig({ linuxbox: beat(T0 - 500_000) });
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("gone");
    r.failing.add("linuxbox");
    r.advance(PEER_READ_FRESH_MS);
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("gone"); // exactly at the limit of a fresh read
    r.advance(1);
    expect(r.watch.look("linuxbox", r.at()).status).toBe("stale");
    r.advance(7 * 24 * 3_600_000);
    expect(r.watch.look("linuxbox", r.at()).status).toBe("stale");
    r.failing.clear();
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("gone");
    // A clock that went backwards past the reading is not a fresh reading either.
    expect(r.watch.look("linuxbox", r.at() - 1).status).toBe("stale");
  });

  it("judges a heartbeat's age at the time it was read, so a peer read alive is not called gone by the clock alone before it is read again", async () => {
    const r = rig({ linuxbox: beat(T0 - (PEER_GONE_MS - 17_000)) });
    await r.watch.tick();
    r.advance(PEER_READ_EVERY_MS * 2);
    expect(r.watch.look("linuxbox", r.at()).status).toBe("alive");
    r.set("linuxbox", beat(T0 - (PEER_GONE_MS - 17_000)));
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("gone"); // the same document, read again: that is what it says now
  });

  it("is unread for a new process until its first read, however long that takes", async () => {
    const r = rig({ linuxbox: beat(T0) });
    expect(r.watch.look("linuxbox", r.at()).status).toBe("unread");
    r.failing.add("linuxbox");
    await r.watch.tick();
    r.advance(10 * 3_600_000);
    expect(r.watch.look("linuxbox", r.at()).status).toBe("unread");
    r.failing.clear();
    r.set("linuxbox", beat(r.at()));
    await r.watch.tick();
    expect(r.watch.look("linuxbox", r.at()).status).toBe("alive");
  });

  it("stamps a reading with the time the read STARTED: a slow read that returns after a write says nothing of that write", async () => {
    let now = T0;
    let release: () => void = () => undefined;
    const watch = new PeerWatch({ read: () => new Promise((resolve) => (release = () => resolve(beat(T0 - 500_000)))), peers: () => ["linuxbox"], now: () => now });
    const round = watch.tick();
    now += 5_000; // a write is acknowledged now, the read still out
    release();
    await round;
    now += 1_000;
    expect(watch.look("linuxbox", now)).toMatchObject({ status: "gone", readAt: T0 });
  });

  it("a round called while another is out is a new round that starts after the call, and calls made meanwhile share it", async () => {
    let now = T0;
    const started: number[] = [];
    const releases: (() => void)[] = [];
    const watch = new PeerWatch({ read: () => new Promise((resolve) => (started.push(now), releases.push(() => resolve(beat(now))))), peers: () => ["linuxbox"], now: () => now });
    const first = watch.tick();
    now += 3_000;
    const second = watch.tick();
    const third = watch.tick();
    expect(started).toEqual([T0]); // the second has not begun: the first is out
    releases[0]!();
    await first;
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual([T0, T0 + 3_000]); // one more, begun after the call, for both
    releases[1]!();
    await Promise.all([second, third]);
    expect(watch.look("linuxbox", now).readAt).toBe(T0 + 3_000);
    expect(started).toHaveLength(2);
  });

  it("does not keep a node the config no longer names", async () => {
    let named = ["linuxbox"];
    const r = rig({ linuxbox: beat(T0 - 500_000) });
    const watch = new PeerWatch({ read: async () => r.docs.get("linuxbox") ?? null, peers: () => named, now: r.at });
    await watch.tick();
    expect(watch.look("linuxbox", r.at()).status).toBe("gone");
    named = [];
    await watch.tick();
    expect(watch.look("linuxbox", r.at()).status).not.toBe("gone");
  });

  it("reads a peer's running count and borrowed share only as whole numbers a surface says", async () => {
    const r = rig({ linuxbox: beat(T0, { codex: { running: 2, borrowed: 1 }, "claude-code": { running: -1 }, antigravity: { running: 1.5 }, opencode: { running: 1_001 }, hermes: { running: 3, borrowed: -2 } }) });
    await r.watch.tick();
    const look = r.watch.look("linuxbox", r.at());
    expect(look.running("codex")).toBe(2);
    expect(look.borrowed("codex")).toBe(1);
    expect(look.running("claude-code")).toBeUndefined();
    expect(look.running("antigravity")).toBeUndefined();
    expect(look.running("opencode")).toBeUndefined();
    expect(look.running("hermes")).toBe(3);
    expect(look.borrowed("hermes")).toBeUndefined();
    expect(look.running("nothing")).toBeUndefined();
  });

  it("reads every PEER_READ_EVERY_MS, within a fresh read's life", () => {
    expect(PEER_READ_EVERY_MS).toBe(30_000);
    expect(PEER_READ_FRESH_MS).toBeGreaterThanOrEqual(2 * PEER_READ_EVERY_MS);
  });
});

/** A fixed set of peers' looks for the pure rule. */
function looks(spec: Record<string, { status: "alive" | "gone" | "absent" | "unread" | "stale"; running?: number; borrowed?: number; readAt?: number }>): PeerSource {
  return {
    look: (node) => {
      const s = spec[node] ?? { status: "absent" as const };
      return { status: s.status, readAt: s.status === "unread" ? null : (s.readAt ?? T0), running: () => s.running, borrowed: () => s.borrowed };
    },
  };
}
const base = { surface: "codex", own: 3, account: 4, peers: { linuxbox: 1 }, now: T0 };

describe("the limit this node starts turns to", () => {
  it("is its own share where nothing is configured or the peer is alive or has never written a heartbeat (the old behaviour)", () => {
    expect(effectiveLimit({ ...base, peers: undefined, watch: looks({}) })).toEqual({ value: 3, borrowed: 0, from: [], capped: false, waiting: false, why: null, wanted: 0, shaken: true });
    expect(effectiveLimit({ ...base, peers: {}, watch: looks({}) }).value).toBe(3);
    expect(effectiveLimit({ ...base, account: undefined, watch: looks({ linuxbox: { status: "gone" } }) }).value).toBe(3);
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive" } }) })).toMatchObject({ value: 3, borrowed: 0 });
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "absent" } }) })).toMatchObject({ value: 3, borrowed: 0 });
    expect(effectiveLimit({ ...base, watch: looks({}) }).value).toBe(3); // a node that has never beaten
  });

  it("is the account's whole figure while the peer is gone", () => {
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "gone" } }) })).toEqual({ value: 4, borrowed: 1, from: ["linuxbox"], capped: false, waiting: false, why: null, wanted: 1, shaken: true });
    expect(effectiveLimit({ ...base, own: 1, peers: { mini: 3 }, watch: looks({ mini: { status: "gone" } }) })).toMatchObject({ value: 4, borrowed: 3, from: ["mini"] });
  });

  it("never passes the account's figure, whatever the shares add up to", () => {
    expect(effectiveLimit({ ...base, own: 3, peers: { linuxbox: 5 }, watch: looks({ linuxbox: { status: "gone" } }) })).toMatchObject({ value: 4, capped: false });
    expect(effectiveLimit({ ...base, own: 2, peers: { a: 2, b: 2 }, watch: looks({ a: { status: "gone" }, b: { status: "gone" } }) }).value).toBe(4);
  });

  it("borrows only from the peers that are gone when there are several", () => {
    const watch = looks({ a: { status: "gone" }, b: { status: "alive" } });
    expect(effectiveLimit({ ...base, own: 2, account: 6, peers: { a: 2, b: 2 }, watch })).toMatchObject({ value: 4, borrowed: 2, from: ["a"] });
  });

  it("counts a live peer's running turns against the account: the limit is the account less them, never above what the shares allow, never below 0", () => {
    // Steady state: the peer runs up to its share, so the cap is no cap.
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive", running: 1 } }) })).toMatchObject({ value: 3, capped: false });
    // A peer above its share (it was borrowing, and is back to its own limit with turns still running).
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive", running: 3 } }) })).toMatchObject({ value: 1, capped: true });
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive", running: 4 } }) })).toMatchObject({ value: 0, capped: true });
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive", running: 9 } }) }).value).toBe(0);
  });

  it("ignores the turns a gone peer last said: its turns stopped with its lease", () => {
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "gone", running: 3 } }) }).value).toBe(4);
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "absent", running: 3 } }) }).value).toBe(3);
  });

  it("starts nothing on a surface until a read of the peer has been made, and again while the last one is old: no time-out", () => {
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "unread" } }) })).toMatchObject({ value: 0, waiting: true, why: "unread" });
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "stale" } }) })).toMatchObject({ value: 0, waiting: true, why: "stale_look" });
  });

  it("starts nothing until this node's own heartbeat is acknowledged and every peer has been read after the write that ended a gap", () => {
    expect(effectiveLimit({ ...base, selfStale: true, watch: looks({ linuxbox: { status: "alive" } }) })).toMatchObject({ value: 0, waiting: true, why: "own_beat_stale" });
    const after = (readAt: number) => effectiveLimit({ ...base, shakeAfter: T0, watch: looks({ linuxbox: { status: "alive", readAt } }) });
    expect(after(T0)).toMatchObject({ value: 0, waiting: true, why: "handshake", shaken: false }); // read at the moment of the write is not after it
    expect(after(T0 - 5_000)).toMatchObject({ value: 0, why: "handshake" });
    expect(after(T0 + 1)).toMatchObject({ value: 3, waiting: false, why: null, shaken: true });
    expect(effectiveLimit({ ...base, shakeAfter: T0, watch: looks({ linuxbox: { status: "absent", readAt: T0 - 1 } }) })).toMatchObject({ value: 0, why: "handshake" });
  });

  it("borrows in two steps: the figure written first, then the peer read again and still gone; each step alone gives the own share", () => {
    const gone = (readAt: number) => looks({ linuxbox: { status: "gone", readAt } });
    // Wanted, not yet written: the own share runs and the heartbeat is to say 1.
    expect(effectiveLimit({ ...base, published: 0, watch: gone(T0) })).toMatchObject({ value: 3, borrowed: 0, wanted: 1, waiting: false, why: "unpublished" });
    // Written (acknowledged at T0+10 s) but the peer not read since: not yet.
    expect(effectiveLimit({ ...base, published: 1, publishedAt: T0 + 10_000, watch: gone(T0 + 10_000) })).toMatchObject({ value: 3, borrowed: 0, wanted: 1, why: "unconfirmed" });
    expect(effectiveLimit({ ...base, published: 1, publishedAt: T0 + 10_000, watch: gone(T0 + 5_000) })).toMatchObject({ value: 3, why: "unconfirmed" });
    // Read again after the acknowledgement and still gone: used.
    expect(effectiveLimit({ ...base, published: 1, publishedAt: T0 + 10_000, watch: gone(T0 + 10_001) })).toMatchObject({ value: 4, borrowed: 1, wanted: 1, why: null });
    // The second reading says it is back: nothing borrowed, nothing wanted.
    expect(effectiveLimit({ ...base, published: 1, publishedAt: T0 + 10_000, watch: looks({ linuxbox: { status: "alive", readAt: T0 + 20_000 } }) })).toMatchObject({ value: 3, borrowed: 0, wanted: 0 });
  });

  it("starts nothing on a surface while a live peer says it is still using this node's share, then runs as its own share allows", () => {
    const waiting = effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive", running: 4, borrowed: 3 } }) });
    expect(waiting).toMatchObject({ value: 0, waiting: true, why: "peer_borrowing" });
    const done = effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive", running: 4, borrowed: 0 } }) });
    expect(done).toMatchObject({ value: 0, waiting: false, capped: true }); // its turns still run: counted against the account
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive", running: 2, borrowed: 0 } }) })).toMatchObject({ value: 2, waiting: false });
    expect(effectiveLimit({ ...base, watch: looks({ linuxbox: { status: "alive" } }) })).toMatchObject({ value: 3, waiting: false });
  });
});

/**
 * Two nodes on one account of 4 (the mini 3, linuxbox 1), each reading the other's heartbeat every 30 s and writing its own at once when its borrowed
 * share or running count changes. One second a step; a turn takes `turn` s; each node starts a turn whenever it is under its limit.
 */
function twoNodes(options: { turn?: number; account?: number; shares?: [number, number] } = {}) {
  const turn = options.turn ?? 200;
  const account = options.account ?? 4;
  const shares = options.shares ?? [3, 1];
  let clock = T0;
  const docs: Record<string, Record<string, unknown> | null> = { mini: null, linuxbox: null };
  const up: Record<string, boolean> = { mini: true, linuxbox: true };
  const cut: Record<string, boolean> = { mini: false, linuxbox: false };
  const names = ["mini", "linuxbox"] as const;
  const makeWatch = (name: string, other: string) =>
    new PeerWatch({
      read: async (peer) => {
        if (cut[name] || cut[peer]) throw new Error("no route");
        return docs[peer] ?? null;
      },
      peers: () => [other],
      now: () => clock,
    });
  const nodes = names.map((name, i) => {
    const other = names[1 - i]!;
    const node = {
      name,
      running: [] as number[],
      lastBorrowed: 0,
      lastRunning: 0,
      published: 0,
      watch: makeWatch(name, other),
      limit: () => effectiveLimit({ surface: "codex", own: shares[i]!, account, peers: { [other]: shares[1 - i]! }, watch: node.watch, now: clock }),
      publish() {
        if (cut[name]) return;
        const share = node.limit();
        docs[name] = beat(clock, { codex: { running: node.running.length, borrowed: share.borrowed, limit: share.value } });
        node.published = clock;
      },
    };
    return node;
  });
  const total = () => nodes.reduce((sum, n) => sum + n.running.length, 0);
  const peaks = { total: 0 };
  async function step(): Promise<void> {
    clock += 1000;
    for (const n of nodes) {
      if (!up[n.name]) continue;
      n.running = n.running.map((t) => t - 1).filter((t) => t > 0);
      if ((clock - T0) % PEER_READ_EVERY_MS === (n.name === "mini" ? 0 : 7_000)) await n.watch.tick();
      const share = n.limit();
      while (n.running.length < share.value) n.running.push(turn);
      // Written at once on a change of what the peer waits on, and at its beat otherwise.
      if (share.borrowed !== n.lastBorrowed || n.running.length !== n.lastRunning || clock - n.published >= 30_000) {
        n.lastBorrowed = share.borrowed;
        n.lastRunning = n.running.length;
        n.publish();
      }
    }
    peaks.total = Math.max(peaks.total, total());
  }
  return {
    nodes,
    step,
    total,
    peaks,
    up,
    cut,
    run: async (seconds: number) => {
      for (let s = 0; s < seconds; s++) await step();
    },
    stop: (name: "mini" | "linuxbox") => {
      up[name] = false;
      nodes.find((n) => n.name === name)!.running = [];
    },
    // A start is a new process: nothing read yet, no turn running.
    start: (name: "mini" | "linuxbox") => {
      up[name] = true;
      const node = nodes.find((n) => n.name === name)!;
      node.watch = makeWatch(name, name === "mini" ? "linuxbox" : "mini");
      node.running = [];
      node.lastBorrowed = 0;
      node.lastRunning = 0;
    },
    get: (name: "mini" | "linuxbox") => nodes.find((n) => n.name === name)!,
  };
}

describe("two nodes on one account, the second one going away and returning", () => {
  it("each runs its own share, and together exactly the account, with both up", async () => {
    const sim = twoNodes();
    await sim.run(400);
    expect(sim.get("mini").running.length).toBe(3);
    expect(sim.get("linuxbox").running.length).toBe(1);
    expect(sim.peaks.total).toBe(4);
  });

  it("the node left alone takes the whole account figure once the other has been silent 117 s, and not before", async () => {
    const sim = twoNodes();
    await sim.run(60);
    sim.stop("mini");
    await sim.run(60); // 60 s of silence at most: nothing borrowed
    expect(sim.get("linuxbox").limit().value).toBe(1);
    await sim.run(240);
    expect(sim.get("linuxbox").limit().value).toBe(4);
    expect(sim.get("linuxbox").running.length).toBe(4);
    expect(sim.peaks.total).toBeLessThanOrEqual(4);
  });

  it("never passes the account across both nodes while the borrower hands the share back to a node that returns, the turns of both running throughout", async () => {
    for (const turn of [45, 200, 900]) {
      const sim = twoNodes({ turn });
      await sim.run(100);
      sim.stop("mini");
      await sim.run(400);
      expect(sim.get("linuxbox").running.length).toBeGreaterThan(1);
      sim.start("mini");
      await sim.run(900);
      expect(sim.peaks.total, `turn ${turn} s`).toBeLessThanOrEqual(4);
      expect(sim.get("linuxbox").limit().value).toBe(1);
      expect(sim.get("mini").limit().value).toBe(3);
      expect(sim.total()).toBe(4);
    }
  });

  it("holds a returning node back until the borrower has said it gave the share up, and then lets it run as its own share allows", async () => {
    const sim = twoNodes({ turn: 5_000 });
    await sim.run(100);
    sim.stop("mini");
    await sim.run(400);
    expect(sim.get("linuxbox").running.length).toBe(4);
    sim.start("mini");
    let waited = false;
    let ran = 0;
    for (let s = 0; s < 240; s++) {
      await sim.step();
      if (sim.get("mini").limit().waiting) waited = true;
      ran = Math.max(ran, sim.get("mini").running.length);
      expect(sim.total()).toBeLessThanOrEqual(4);
    }
    expect(waited).toBe(true);
    // The borrower's turns are 5,000 s long, so none ended: the returning node starts nothing until they do, and the total never passes 4.
    expect(ran).toBe(0);
  });

  it("a node that slept (its turns lost with their lease, its process kept, its last reading old) starts nothing on waking until it has read the borrower again, and the total never passes the account", async () => {
    for (const turn of [45, 200, 5_000]) {
      const sim = twoNodes({ turn });
      await sim.run(100);
      sim.stop("mini");
      await sim.run(300);
      expect(sim.get("linuxbox").limit().value).toBe(4);
      // Waking: the same process and the same watch, its reading of the other node 300 s old.
      sim.up["mini"] = true;
      expect(sim.get("mini").limit()).toMatchObject({ value: 0, waiting: true, why: "stale_look" });
      for (let s = 0; s < 200; s++) {
        await sim.step();
        expect(sim.total(), `turn ${turn} s, ${s} s after waking`).toBeLessThanOrEqual(4);
      }
      expect(sim.peaks.total, `turn ${turn} s`).toBeLessThanOrEqual(4);
    }
  });

  it("starts nothing on either side while the other cannot be read, however long, lets the turns that run finish, and runs again as the shares allow when it can be", async () => {
    const sim = twoNodes();
    await sim.run(100);
    sim.cut["linuxbox"] = true;
    await sim.run(600);
    expect(sim.get("linuxbox").limit()).toMatchObject({ value: 0, waiting: true });
    expect(sim.get("mini").limit()).toMatchObject({ value: 0, waiting: true });
    expect(sim.total()).toBe(0); // the turns that were running ended; nothing new started
    expect(sim.peaks.total).toBe(4);
    sim.cut["linuxbox"] = false;
    await sim.run(120);
    expect(sim.get("linuxbox").limit().value).toBe(1);
    expect(sim.get("mini").limit().value).toBe(3);
    expect(sim.total()).toBe(4);
    expect(sim.peaks.total).toBe(4);
  });

  it("with the split changed in config (linuxbox 3, the mini 1) the same rules hold", async () => {
    const sim = twoNodes({ shares: [1, 3] });
    await sim.run(100);
    expect(sim.get("mini").running.length).toBe(1);
    expect(sim.get("linuxbox").running.length).toBe(3);
    sim.stop("linuxbox");
    await sim.run(400);
    expect(sim.get("mini").limit().value).toBe(4);
    sim.start("linuxbox");
    await sim.run(900);
    expect(sim.peaks.total).toBeLessThanOrEqual(4);
    expect(sim.total()).toBe(4);
  });
});

describe("the pool with a limit that moves", () => {
  it("lets a waiting turn run when the limit rises, never cuts a running one when it falls, and tells an observer of each change", async () => {
    let limit = 1;
    let changes = 0;
    const pool = new ProgramPool({ perSurface: () => limit, total: 9, pressure: () => 1, onChange: () => void changes++, setTimer: (fn) => { void fn; return {}; } });
    const first = await pool.acquire("codex", { deadlineAt: Date.now() + 5_000 });
    expect(changes).toBe(1);
    let second: Awaited<ReturnType<typeof pool.acquire>> | null = null;
    void pool.acquire("codex", { deadlineAt: Date.now() + 60_000 }).then((slot) => (second = slot));
    await new Promise((r) => setTimeout(r, 20));
    expect(second).toBeNull();
    limit = 2;
    // The pool looks again at an event or its recheck; a release is one.
    first.release();
    await new Promise((r) => setTimeout(r, 20));
    expect(second).not.toBeNull();
    expect(changes).toBe(3);
    limit = 0;
    expect(pool.counts().running).toBe(1); // a limit lowered cuts nothing
    (second as unknown as { release(): void }).release();
    expect(changes).toBe(4);
  });

  it("is not stopped by an observer that throws", async () => {
    const pool = new ProgramPool({ perSurface: 2, total: 9, pressure: () => 1, onChange: () => { throw new Error("boom"); } });
    const slot = await pool.acquire("codex", { deadlineAt: Date.now() + 5_000 });
    slot.release();
    expect(pool.counts().running).toBe(0);
  });
});

describe("the config keys", () => {
  const yaml = (surfaces: string, extra = "") => `${configYaml()}\nprograms:\n  enabled: true\n  parallel: 3\n${extra}  surfaces:\n${surfaces}`;

  it("accepts a share of the account for the other node, whole beside this node's own, and a total while borrowing", () => {
    const config = parseConfig(yaml("    codex:\n      parallel: 3\n      parallel_account: 4\n      parallel_peers: { linuxbox: 1 }\n", "  parallel_total: 4\n  parallel_total_borrowed: 6\n")).programs!;
    expect(config.surfaces.codex?.parallel_peers).toEqual({ linuxbox: 1 });
    expect(config.parallel_total_borrowed).toBe(6);
  });

  it("refuses peers with no account figure, shares that add up to more than it, a bad node name and a borrowed total below the total", () => {
    expect(() => parseConfig(yaml("    codex:\n      parallel: 3\n      parallel_peers: { linuxbox: 1 }\n"))).toThrow(/parallel_account/);
    expect(() => parseConfig(yaml("    codex:\n      parallel: 3\n      parallel_account: 4\n      parallel_peers: { linuxbox: 2 }\n"))).toThrow(/come to 5, above parallel_account \(4\)/);
    expect(() => parseConfig(yaml("    codex:\n      parallel: 3\n      parallel_account: 4\n      parallel_peers: { Linux Box: 1 }\n"))).toThrow(/parallel_peers/);
    expect(() => parseConfig(yaml("    codex:\n      parallel: 3\n", "  parallel_total: 6\n  parallel_total_borrowed: 4\n"))).toThrow(/parallel_total_borrowed/);
  });

  it("changes nothing for a config without them", () => {
    const config = parseConfig(yaml("    codex:\n      parallel: 3\n      parallel_account: 4\n")).programs!;
    expect(config.surfaces.codex?.parallel_peers).toBeUndefined();
    expect(config.parallel_total_borrowed).toBeUndefined();
  });
});

describe("the service", () => {
  function service(surfaces: string, options: { extra?: string; heartbeat?: (node: string) => Promise<Record<string, unknown> | null> } = {}) {
    const events: { type: string; msg: string }[] = [];
    let now = T0;
    let changed = 0;
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  parallel: 3\n${options.extra ?? ""}  surfaces:\n${surfaces}`).programs;
    const svc = new ProgramService({
      config: () => config,
      store: new Store(":memory:"),
      root: "/nonexistent/p2-work",
      env: () => ({ PATH: process.env["PATH"] }),
      home: "/nonexistent",
      record: (event) => events.push(event),
      now: () => now,
      ...(options.heartbeat ? { peerHeartbeat: options.heartbeat } : {}),
      onSharesChange: () => void changed++,
    });
    // A heartbeat written: what the service last said in its heartbeat fields is now known to the peer (write, then read).
    const beatWritten = () => {
      const fields = svc.shareFields();
      svc.heartbeatWritten(fields);
      return fields;
    };
    const up = async () => {
      beatWritten();
      now += 1;
      await svc.readPeers();
    };
    return { svc, events, advance: (ms: number) => void (now += ms), now: () => now, changed: () => changed, beatWritten, up };
  }
  const CODEX = "    codex:\n      parallel: 3\n      parallel_account: 4\n      parallel_peers: { linuxbox: 1 }\n";

  it("with no peer configured is the old service: the figure is the config's, nothing is read or said, the heartbeat carries no shares", () => {
    const s = service("    codex:\n      parallel: 3\n      parallel_account: 4\n");
    expect(s.svc.share("codex")).toEqual({ value: 3, borrowed: 0, from: [], capped: false, waiting: false, why: null, wanted: 0, shaken: true });
    expect(s.svc.capacity().total).toBe(3);
    expect(s.svc.shareFields()).toEqual({});
    expect(s.events).toEqual([]);
    expect(s.svc.catalog("codex")?.parallel).toBe(3);
  });

  it("with no way to read the peer starts nothing, for as long as it takes: there is no time-out", async () => {
    const s = service(CODEX);
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true, why: "own_beat_stale" });
    await s.up();
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true, why: "handshake" });
    s.advance(24 * 3_600_000);
    s.beatWritten();
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true });
    expect(s.events.map((e) => e.type)).toEqual(["program.share_waiting"]);
    expect(s.events[0]!.msg).toMatch(/no turn starts here on it until/);
  });

  it("starts nothing until its own heartbeat is acknowledged and each peer read after that write; then runs as its own share allows", async () => {
    const s = service(CODEX, { heartbeat: async () => beat(T0) });
    await s.svc.readPeers(); // a read before the write does not count
    expect(s.svc.share("codex")).toMatchObject({ value: 0, why: "own_beat_stale" });
    s.advance(10);
    s.beatWritten();
    expect(s.svc.share("codex")).toMatchObject({ value: 0, why: "handshake" });
    s.advance(10);
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 3, waiting: false, why: null });
    expect(s.events.map((e) => e.type)).toEqual(["program.share_waiting", "program.share_waiting"]);
  });

  it("owes the handshake again after a gap of more than 60 s between acknowledged heartbeats, though no timer saw it, and not for a gap of exactly 60 s", async () => {
    const s = service(CODEX, { heartbeat: async () => beat(T0) });
    await s.up();
    expect(s.svc.share("codex").value).toBe(3);
    s.advance(OWN_BEAT_MAX_MS - 1);
    s.beatWritten();
    expect(s.svc.share("codex").value).toBe(3);
    s.advance(OWN_BEAT_MAX_MS + 1);
    expect(s.svc.share("codex")).toMatchObject({ value: 0, why: "own_beat_stale" }); // judged when asked, not by a timer
    s.beatWritten(); // the write that ends the gap: the peer is read after it
    expect(s.svc.share("codex")).toMatchObject({ value: 0, why: "handshake" });
    s.advance(1);
    await s.svc.readPeers();
    expect(s.svc.share("codex").value).toBe(3);
  });

  it("borrows in two steps: it says it wants the share, the heartbeat is acknowledged, the peer is read again, and only if that still says gone is the share used", async () => {
    let doc: Record<string, unknown> | null = beat(T0 - 10 * PEER_GONE_MS);
    const s = service(CODEX, { heartbeat: async () => doc });
    await s.up();
    // The peer is read as gone, and the share is wanted, not used.
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, why: "unpublished", wanted: 1 });
    expect(s.changed()).toBe(1);
    s.advance(1);
    expect(s.beatWritten()).toEqual({ programShares: { codex: { running: 0, limit: 3, borrowed: 1 } } });
    // Acknowledged, the peer not read since: still not used.
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, why: "unconfirmed", wanted: 1 });
    s.advance(1);
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 4, borrowed: 1, from: ["linuxbox"], why: null });
    s.svc.share("codex");
    expect(s.events.filter((e) => e.type === "program.share_borrowed")).toHaveLength(1);
    expect(s.events.find((e) => e.type === "program.share_borrowed")!.msg).toBe("codex: linuxbox has been gone for 117 s or more by its own heartbeat; this node now runs up to 4 turns at once (its own 3, the account's 4)");
    // The peer comes back; this node reads it at the next round, the borrowed part is given up, and the heartbeat that says so is the next write.
    doc = beat(T0 + 40_000, { codex: { running: 0, borrowed: 0 } });
    s.advance(30_000);
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, wanted: 0 });
    s.svc.share("codex");
    expect(s.events.map((e) => e.type).filter((t) => t !== "program.share_waiting")).toEqual(["program.share_borrowed", "program.share_returned"]);
    expect(s.events.at(-1)!.msg).toBe("codex: the borrowed share is given back; this node runs up to 3 turns at once");
    expect(s.beatWritten()).toEqual({ programShares: { codex: { running: 0, limit: 3, borrowed: 0 } } });
  });

  it("does not use a share when the second reading of the peer says it is back, and says in its next heartbeat that it wants none", async () => {
    let doc: Record<string, unknown> | null = beat(T0 - 10 * PEER_GONE_MS);
    const s = service(CODEX, { heartbeat: async () => doc });
    await s.up();
    s.svc.share("codex");
    s.advance(1);
    expect(s.beatWritten()).toMatchObject({ programShares: { codex: { borrowed: 1 } } });
    doc = beat(T0 + 20, { codex: { running: 1, borrowed: 0 } });
    s.advance(1);
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, wanted: 0 });
    expect(s.events.map((e) => e.type)).not.toContain("program.share_borrowed");
    expect(s.beatWritten()).toMatchObject({ programShares: { codex: { borrowed: 0, limit: 3 } } });
  });

  it("waits while the peer says it still uses this node's share, said once, and runs as its own share allows when the peer lets it go", async () => {
    let doc: Record<string, unknown> | null = beat(T0, { codex: { running: 4, borrowed: 3 } });
    const s = service(CODEX, { heartbeat: async () => doc });
    await s.up();
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true, why: "peer_borrowing" });
    s.svc.share("codex");
    expect(s.events.filter((e) => e.type === "program.share_waiting")).toHaveLength(1);
    doc = beat(T0, { codex: { running: 4, borrowed: 0 } });
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: false, capped: true });
    doc = beat(T0, { codex: { running: 1, borrowed: 0 } });
    await s.svc.readPeers();
    expect(s.svc.share("codex").value).toBe(3);
    expect(s.events.filter((e) => e.type === "program.share_waiting")).toHaveLength(2);
  });

  it("starts nothing when the peer cannot be read, even after it had borrowed, however long the reads fail, and no borrowed share outlives its reading", async () => {
    let fail = false;
    const s = service(CODEX, { heartbeat: async () => { if (fail) throw new Error("down"); return beat(T0 - 10 * PEER_GONE_MS); } });
    await s.up();
    s.svc.share("codex");
    s.advance(1);
    s.beatWritten();
    s.advance(1);
    await s.svc.readPeers();
    expect(s.svc.share("codex").value).toBe(4);
    fail = true;
    s.advance(PEER_READ_FRESH_MS + 1);
    s.beatWritten();
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true });
    s.advance(7 * 24 * 3_600_000);
    s.beatWritten();
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true });
    s.advance(1);
    await s.svc.readPeers(); // a failed read is no read
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true, why: "handshake" });
    expect(s.events.map((e) => e.type).filter((t) => t !== "program.share_waiting")).toEqual(["program.share_borrowed", "program.share_returned"]);
  });

  it("treats a peer that has never written a heartbeat document as having borrowed nothing: its own share, after the handshake", async () => {
    const s = service(CODEX, { heartbeat: async () => null });
    await s.up();
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, waiting: false });
    // A document whose time cannot be read is not that answer.
    const odd = service(CODEX, { heartbeat: async () => ({ lastSeen: "not a time" }) });
    await odd.up();
    expect(odd.svc.share("codex")).toMatchObject({ value: 0, waiting: true, why: "stale_look" });
  });

  it("ties the borrowed figure to the document that was acknowledged, not to what a later beat in flight said", async () => {
    const s = service(CODEX, { heartbeat: async () => beat(T0 - 10 * PEER_GONE_MS) });
    await s.up();
    const wants = s.svc.shareFields(); // beat A carries borrowed 1
    expect(wants).toMatchObject({ programShares: { codex: { borrowed: 1 } } });
    const none = { programShares: { codex: { running: 0, limit: 3, borrowed: 0 } } }; // beat B, built later, carries none
    s.advance(1);
    s.svc.heartbeatWritten(none); // B is acknowledged
    s.advance(1);
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, wanted: 1, why: "unpublished" }); // the acknowledged document said none
    s.advance(1);
    s.svc.heartbeatWritten(wants); // A's document is the one that stands now
    expect(s.svc.share("codex")).toMatchObject({ value: 3, why: "unconfirmed" });
    s.advance(1);
    await s.svc.readPeers();
    expect(s.svc.share("codex")).toMatchObject({ value: 4, borrowed: 1 });
    // A write that carries nothing about the surface withdraws it.
    s.advance(1);
    s.svc.heartbeatWritten({});
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, why: "unpublished" });
  });

  it("does not use a share on a reading that STARTED before the acknowledgement, though it returned after it", async () => {
    let doc: Record<string, unknown> | null = beat(T0 - 10 * PEER_GONE_MS);
    let hold: (() => void) | null = null;
    const s = service(CODEX, { heartbeat: () => (hold === null ? Promise.resolve(doc) : new Promise((resolve) => (hold = () => resolve(doc)))) });
    await s.up();
    s.svc.share("codex");
    const fields = s.svc.shareFields();
    hold = () => undefined; // the next read is held out
    s.advance(1);
    const slow = s.svc.readPeers(); // started before the write is acknowledged
    s.advance(1);
    s.svc.heartbeatWritten(fields);
    s.advance(1);
    hold!();
    await slow;
    expect(s.svc.share("codex")).toMatchObject({ value: 3, borrowed: 0, why: "unconfirmed" }); // the reading says gone, but it began before the write
  });

  it("a node that has just come back starts nothing on a reading that STARTED before its write was acknowledged, though it returned after it", async () => {
    let release: () => void = () => undefined;
    let slow = true;
    const s = service(CODEX, { heartbeat: () => (slow ? new Promise((resolve) => (release = () => resolve(beat(T0)))) : Promise.resolve(beat(T0))) });
    const reading = s.svc.readPeers(); // starts now, before the write
    s.advance(10);
    s.beatWritten(); // the write that ends the absence is acknowledged
    s.advance(10);
    release();
    await reading;
    expect(s.svc.share("codex")).toMatchObject({ value: 0, waiting: true, why: "handshake" });
    slow = false;
    s.advance(10);
    await s.svc.readPeers(); // a reading that started after the write
    expect(s.svc.share("codex")).toMatchObject({ value: 3, waiting: false });
  });

  it("reads again right after a write that begins a borrow or ends an absence, without waiting for the next round", async () => {
    let reads = 0;
    const root = mkdtempSync(join(tmpdir(), "p2-work-"));
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  parallel: 3\n  surfaces:\n${CODEX}`).programs;
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root, env: () => ({ PATH: process.env["PATH"] }), home: root, record: () => undefined, peerHeartbeat: async () => (reads++, beat(Date.now() - 10 * PEER_GONE_MS)) });
    svc.heartbeatWritten({}); // the first write of the process
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toBe(1);
    svc.share("codex");
    svc.heartbeatWritten(svc.shareFields()); // a write that names a borrow
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toBe(2);
    svc.heartbeatWritten(svc.shareFields()); // the same figure again: nothing new to confirm
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toBe(2);
    rmSync(root, { recursive: true, force: true });
  });

  it("says once, as a warning, that a peer has no heartbeat document at all, and keeps its own share", async () => {
    const s = service(CODEX, { heartbeat: async () => null });
    await s.up();
    s.svc.share("codex");
    s.svc.share("codex");
    const said = s.events.filter((e) => e.type === "program.share_peer_absent");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ level: "warn" });
    expect(said[0]!.msg).toBe("codex: linuxbox has no heartbeat document at all, so it has never run and can be using none of the share; this node keeps its own");
  });

  it("reads its peers from start, and tells the pool's changes to the heartbeat (the wiring is in the source)", async () => {
    const root = mkdtempSync(join(tmpdir(), "p2-work-"));
    const events: { type: string; msg: string }[] = [];
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  parallel: 3\n  surfaces:\n${CODEX}`).programs;
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root, env: () => ({ PATH: process.env["PATH"] }), home: root, record: (e) => events.push(e), peerHeartbeat: async () => beat(Date.now() - 10 * PEER_GONE_MS) });
    svc.heartbeatWritten({});
    await new Promise((r) => setTimeout(r, 5));
    svc.start();
    for (let i = 0; i < 100 && svc.share("codex").wanted !== 1; i++) await new Promise((r) => setTimeout(r, 10));
    expect(svc.share("codex").wanted).toBe(1);
    svc.heartbeatWritten(svc.shareFields());
    await new Promise((r) => setTimeout(r, 5));
    await svc.readPeers();
    expect(svc.share("codex").value).toBe(4);
    const source = readFileSync("src/programs/service.ts", "utf8");
    expect(source).toContain("onChange: () => { if (this.#peerNodes().length > 0) deps.onSharesChange?.(); }");
    rmSync(root, { recursive: true, force: true });
  });

  it("both daemons' mains tell the service when a heartbeat was written (write, then read), by the one signal the bridge gives after the write", () => {
    for (const file of ["src/main.ts", "src/main-programs.ts"]) {
      const source = readFileSync(file, "utf8");
      // Card KB1: the main daemon notes the time of the beat first.
      expect(source, file).toMatch(/heartbeatPushed: \(written\) => (\{\s+unchecked\?\.beaten\(\);\s+)?programs\.heartbeatWritten\(written\)[,;]/);
      expect(source, file).not.toContain("ownBeatAt");
      expect(source, file).toContain("waiting: () => programs.waitingShares() }"); // card SH2
    }
    expect(readFileSync("src/seats/bridge/index.ts", "utf8")).toContain("this.#deps.heartbeatPushed?.(heartbeat);");
  });

  it("publishes in the node's catalog what it may start now, not its configured share: its own share, the borrowed figure while it has it, and 0 while it waits", async () => {
    let doc: Record<string, unknown> | null = beat(T0, { codex: { running: 0, borrowed: 0 } });
    const s = service(CODEX, { heartbeat: async () => doc });
    expect(s.svc.waitingShares()).toEqual(["codex"]); // card SH2: what the bridge's watch asks
    expect(s.svc.catalog("codex")?.parallel).toBe(0);
    await s.up();
    expect(s.svc.waitingShares()).toEqual([]);
    expect(s.svc.catalog("codex")?.parallel).toBe(3);
    expect(s.svc.accountParallel("codex")).toBe(4); // the old catalog's figure is the account's, as before
    doc = beat(T0 - 10 * PEER_GONE_MS);
    s.advance(1);
    await s.svc.readPeers();
    s.svc.share("codex");
    expect(s.svc.catalog("codex")?.parallel).toBe(3); // wanted, not yet written
    s.beatWritten();
    expect(s.svc.catalog("codex")?.parallel).toBe(3); // written, not yet read again
    s.advance(1);
    await s.svc.readPeers();
    expect(s.svc.catalog("codex")?.parallel).toBe(4);
    doc = beat(T0 + 1_000, { codex: { running: 0, borrowed: 0 } });
    s.advance(30_000);
    await s.svc.readPeers();
    expect(s.svc.catalog("codex")?.parallel).toBe(3); // the peer is back: given up at once, before any heartbeat says so
    doc = beat(T0 + 1_000, { codex: { running: 1, borrowed: 3 } });
    s.advance(30_000);
    await s.svc.readPeers();
    expect(s.svc.catalog("codex")?.parallel).toBe(0); // the peer says it uses this node's share: nothing starts
  });

  it("lifts the total only where the config names a borrowed total, and only while a share is borrowed", async () => {
    const gone = service(CODEX, { extra: "  parallel_total: 3\n  parallel_total_borrowed: 5\n", heartbeat: async () => beat(T0 - 10 * PEER_GONE_MS) });
    await gone.up();
    gone.svc.share("codex");
    gone.beatWritten();
    gone.advance(1);
    await gone.svc.readPeers();
    expect(gone.svc.capacity().total).toBe(5);
    const plain = service(CODEX, { extra: "  parallel_total: 3\n", heartbeat: async () => beat(T0 - 10 * PEER_GONE_MS) });
    await plain.up();
    plain.svc.share("codex");
    plain.beatWritten();
    plain.advance(1);
    await plain.svc.readPeers();
    expect(plain.svc.share("codex").value).toBe(4);
    expect(plain.svc.capacity().total).toBe(3);
    const alive = service(CODEX, { extra: "  parallel_total: 3\n  parallel_total_borrowed: 5\n", heartbeat: async () => beat(T0) });
    await alive.up();
    expect(alive.svc.capacity().total).toBe(3);
  });
});
