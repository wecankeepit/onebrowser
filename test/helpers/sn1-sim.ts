import { expect } from "vitest";
import { parseConfig } from "../../src/config/load.ts";
import { PEER_GONE_MS } from "../../src/programs/shares.ts";
import { ProgramService } from "../../src/programs/service.ts";
import type { Slot } from "../../src/programs/pool.ts";
import { Store } from "../../src/store/index.ts";
import { configYaml } from "../helpers.ts";

export const T0 = Date.parse("2026-12-24T12:00:00Z");
export const ACCOUNT = 4;
export const LEASE_MS = 115_000;
export const NODES = ["mini", "linuxbox", "macbook"] as const;
export type Name = (typeof NODES)[number];
export const SHARES: Record<Name, number> = { mini: 2, linuxbox: 1, macbook: 1 };
const flush = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};

interface Options {
  /** Nodes that are an older build. */
  older?: Name[];
  /** What a node's config says every node's share is (default SHARES). */
  believes?: Partial<Record<Name, Record<Name, number>>>;
  /** Seconds a read returns the document as it was that long before (reader, then peer). */
  lag?: Partial<Record<Name, Partial<Record<Name, number>>>>;
}

interface SimNode {
  name: Name;
  svc: ProgramService;
  slots: { end: number; slot: Slot }[];
  asleep: boolean;
  lastAck: number;
  wantBeat: boolean;
  readAt: number | null;
  events: { type: string; msg: string }[];
  reads: { deliverAt: number; resolve: (doc: Record<string, unknown> | null) => void; snapshot: Record<string, unknown> | null }[];
  writes: { deliverAt: number; doc: Record<string, unknown> }[];
}

export function sim(turn: number, options: Options = {}) {
  let clock = T0;
  const heartbeats: Record<Name, Record<string, unknown> | null> = { mini: null, linuxbox: null, macbook: null };
  const history: Record<Name, { at: number; doc: Record<string, unknown> }[]> = { mini: [], linuxbox: [], macbook: [] };
  const second = () => Math.round((clock - T0) / 1000);
  const nodes = {} as Record<Name, SimNode>;
  const timers: Record<Name, { beat: number; read: number }> = { mini: { beat: 0, read: 7 }, linuxbox: { beat: 11, read: 19 }, macbook: { beat: 23, read: 3 } };
  const snapshot = (reader: Name, peer: Name) => {
    const lag = (options.lag?.[reader]?.[peer] ?? 0) * 1000;
    if (lag === 0) return heartbeats[peer];
    const older = history[peer].filter((h) => h.at <= clock - lag);
    return older.length ? older[older.length - 1]!.doc : null;
  };
  const make = (name: Name): SimNode => {
    const shares = options.believes?.[name] ?? SHARES;
    const others = NODES.filter((n) => n !== name);
    const config = parseConfig(
      `${configYaml()}\nprograms:\n  enabled: true\n  parallel: 3\n  parallel_total: ${ACCOUNT}\n  surfaces:\n    codex:\n      parallel: ${shares[name]}\n      parallel_account: ${ACCOUNT}\n      parallel_peers: { ${others.map((o) => `${o}: ${shares[o]}`).join(", ")} }\n`,
    ).programs;
    const node: SimNode = { name, svc: null as never, slots: [], asleep: false, lastAck: clock, wantBeat: false, readAt: null, events: [], reads: [], writes: [] };
    node.svc = new ProgramService({
      config: () => config,
      store: new Store(":memory:"),
      root: "/nonexistent/sn1-sim",
      env: () => ({ PATH: process.env["PATH"] }),
      home: "/nonexistent",
      record: (event: { type: string; msg: string }) => void node.events.push({ type: event.type, msg: event.msg }),
      now: () => clock,
      pressure: () => 1,
      ...(options.older?.includes(name) ? {} : { self: () => name }),
      peerHeartbeat: (peer) =>
        new Promise((resolve) => {
          node.reads.push({ deliverAt: second() + 1, resolve, snapshot: snapshot(name, peer as Name) });
        }),
      onSharesChange: () => void (node.wantBeat = true),
    });
    return node;
  };
  for (const name of NODES) nodes[name] = make(name);

  function send(node: SimNode): void {
    const doc = { lastSeen: new Date(clock).toISOString(), ...node.svc.shareFields() };
    node.writes.push({ deliverAt: second() + 1, doc });
  }

  /** What a node's last heartbeat publishes while it counts as being there: a heartbeat 117 s old is a node that is gone, and publishes nothing. */
  const doc = (name: Name) => {
    const d = heartbeats[name];
    return d && clock - Date.parse(String(d["lastSeen"])) < PEER_GONE_MS ? ((d["programShares"] as { codex?: Record<string, unknown> } | undefined)?.codex ?? null) : null;
  };
  const published = (name: Name) => (doc(name)?.["limit"] as number | undefined) ?? 0;
  const running = (name: Name) => nodes[name].slots.length;
  const total = () => NODES.reduce((sum, name) => sum + running(name), 0);

  async function step(): Promise<void> {
    clock += 1000;
    for (const name of NODES) {
      const node = nodes[name];
      const lost = clock - node.lastAck >= LEASE_MS;
      node.slots = node.slots.filter((t) => {
        if (t.end <= clock || lost) {
          t.slot.release();
          return false;
        }
        return true;
      });
      if (node.asleep) continue;
      for (const read of node.reads.filter((r) => r.deliverAt <= second())) {
        node.reads.splice(node.reads.indexOf(read), 1);
        read.resolve(read.snapshot);
      }
      for (const write of node.writes.filter((w) => w.deliverAt <= second())) {
        node.writes.splice(node.writes.indexOf(write), 1);
        heartbeats[name] = write.doc;
        history[name].push({ at: clock, doc: write.doc });
        node.lastAck = clock;
        node.svc.heartbeatWritten(write.doc);
        node.readAt = second() + 1;
      }
      await flush();
      if (second() % 30 === timers[name].read || node.readAt === second()) {
        node.readAt = null;
        void node.svc.readPeers();
      }
      if (second() % 30 === timers[name].beat || node.wantBeat) {
        node.wantBeat = false;
        send(node);
      }
      await flush();
      for (let tries = 0; tries < 8; tries++) {
        const abort = new AbortController();
        let got: Slot | null = null;
        node.svc.pool().acquire("codex", { deadlineAt: clock + 60_000, signal: abort.signal }).then((slot) => (got = slot), () => undefined);
        await flush();
        if (!got) {
          abort.abort();
          await flush();
          break;
        }
        node.slots.push({ end: clock + turn * 1000, slot: got });
        if (node.wantBeat) {
          node.wantBeat = false;
          send(node);
        }
      }
    }
  }

  /** The most a node's own share allows it less what its heir's heartbeat says it still has from it (the heir to a share is the first node in the order that is not its owner). */
  const floor = (name: Name): number => {
    const order = [...NODES].sort((a, b) => SHARES[b] - SHARES[a] || (a < b ? -1 : 1));
    const heir = order.find((n) => n !== name)!;
    const from = (doc(heir)?.["from"] as Record<string, number> | undefined) ?? {};
    return Math.max(0, SHARES[name] - (from[name] ?? 0));
  };

  const MEANT = new Set(["own_beat_stale", "handshake", "unread", "stale_look"]);
  const violations: string[] = [];
  function checkFloor(): void {
    for (const name of NODES) {
      const node = nodes[name];
      if (node.asleep || options.older?.includes(name)) continue;
      const result = node.svc.share("codex");
      if (result.waiting && result.why && MEANT.has(result.why)) continue;
      // Measured against the node's own config: its own share and its own order, which differ from the others' when `believes` gives it other figures. Where it believes other
      // shares it borrows nothing, but its own share goes on, so any living node saying it holds some of it counts, not only the heir its config names.
      const mine = options.believes?.[name] ?? SHARES;
      const order = [...NODES].sort((a, b) => mine[b] - mine[a] || (a < b ? -1 : 1));
      const heirs = options.believes?.[name] ? NODES.filter((n) => n !== name) : [order.find((n) => n !== name)!];
      // An older-build heir is the one excuse that stays: it says no `from`, and its lender waits.
      if (!options.believes?.[name] && (!doc(heirs[0]!) || options.older?.includes(heirs[0]!))) continue;
      let most = 0;
      for (const heir of heirs) {
        if (!doc(heir) || options.older?.includes(heir)) continue;
        for (const h of history[heir].filter((h) => h.at > clock - 40_000)) {
          most = Math.max(most, (h.doc["programShares"] as { codex?: { from?: Record<string, number> } } | undefined)?.codex?.from?.[name] ?? 0);
        }
      }
      const floor = Math.max(0, mine[name] - most);
      if (result.value < floor) violations.push(`second ${second()}: ${name} may start ${result.value}, its floor is ${floor} (why ${result.why ?? "none"}, capped ${result.capped}, waiting ${result.waiting})`);
    }
  }

  return {
    nodes,
    violations,
    checkFloor,
    step,
    total,
    running,
    published,
    doc,
    floor,
    second,
    /** Steps, checking at every second that the account is never passed, by turns running and by what the heartbeats published. */
    run: async (seconds: number, label: string) => {
      for (let i = 0; i < seconds; i++) {
        await step();
        checkFloor();
        expect(violations, `${label}: floor at second ${second()}`).toEqual([]);
        expect(total(), `${label}: turns running at second ${second()}`).toBeLessThanOrEqual(ACCOUNT);
        // The figures the heartbeats say are checked unless a node reads another's document late (a node that went to sleep says its last figure for 117 s).
        if (!options.lag) expect(NODES.reduce((sum, n) => sum + published(n), 0), `${label}: figures published at second ${second()}`).toBeLessThanOrEqual(ACCOUNT);
      }
    },
    sleep: (name: Name) => void (nodes[name].asleep = true),
    wake: (name: Name) => void (nodes[name].asleep = false),
  };
}
