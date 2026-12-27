import { expect } from "vitest";
import { parseConfig } from "../../src/config/load.ts";
import { PEER_GONE_MS } from "../../src/programs/shares.ts";
import { ProgramService } from "../../src/programs/service.ts";
import type { Slot } from "../../src/programs/pool.ts";
import { Store } from "../../src/store/index.ts";
import { configYaml } from "../helpers.ts";

export const T0 = Date.parse("2026-12-23T12:00:00Z");
export const ACCOUNT = 4;
export const LEASE_MS = 115_000;
export const NODES = ["mini", "linuxbox"] as const;
export type Name = (typeof NODES)[number];
export const SHARES: Record<Name, number> = { mini: 3, linuxbox: 1 };
/** The services only use promises: a few turns of the microtask queue let each settle. */
const flush = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};

interface Options {
  /** Seconds a read takes to return (its document is the one at its START), and a write to be acknowledged (the document lands with the acknowledgement). */
  readLatency?: number;
  writeLatency?: number;
  /** Where in each 30-second round a node reads and beats. */
  timers?: Record<Name, { beat: number; read: number }>;
}

interface SimNode {
  name: Name;
  svc: ProgramService;
  slots: { end: number; slot: Slot }[];
  alive: boolean;
  /** Asleep: nothing runs, nothing is read or written, the clock goes on. */
  asleep: boolean;
  /** Cut off from the store for reads and writes. */
  cut: boolean;
  lastAck: number;
  wantBeat: boolean;
  /** A read to start at this second (the round trip after an acknowledged write). */
  readAt: number | null;
  reads: { deliverAt: number; resolve: (doc: Record<string, unknown> | null) => void; reject: (error: Error) => void; snapshot: Record<string, unknown> | null }[];
  writes: { deliverAt: number; doc: Record<string, unknown> }[];
}

export function sim(turn: number, options: Options = {}) {
  let clock = T0;
  const readLatency = options.readLatency ?? 1;
  const writeLatency = options.writeLatency ?? 1;
  const timers = options.timers ?? { mini: { beat: 0, read: 7 }, linuxbox: { beat: 11, read: 19 } };
  const heartbeats: Record<Name, Record<string, unknown> | null> = { mini: null, linuxbox: null };
  const catalogs: Record<Name, number> = { mini: 0, linuxbox: 0 };
  const failRead = new Set<number>();
  const failWrite = new Set<number>();
  const second = () => Math.round((clock - T0) / 1000);
  const nodes = {} as Record<Name, SimNode>;
  const make = (name: Name, other: Name): SimNode => {
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  parallel: 3\n  parallel_total: ${ACCOUNT}\n  surfaces:\n    codex:\n      parallel: ${SHARES[name]}\n      parallel_account: ${ACCOUNT}\n      parallel_peers: { ${other}: ${SHARES[other]} }\n`).programs;
    const node: SimNode = { name, svc: null as never, slots: [], alive: true, asleep: false, cut: false, lastAck: clock, wantBeat: false, readAt: null, reads: [], writes: [] };
    node.svc = new ProgramService({
      config: () => config,
      store: new Store(":memory:"),
      root: "/nonexistent/p2-sim",
      env: () => ({ PATH: process.env["PATH"] }),
      home: "/nonexistent",
      record: () => undefined,
      now: () => clock,
      pressure: () => 1,
      // The document is read as it is when the read starts, and comes back after the latency.
      peerHeartbeat: () =>
        new Promise((resolve, reject) => {
          if (node.cut || failRead.has(second())) return reject(new Error("no route"));
          node.reads.push({ deliverAt: second() + readLatency, resolve, reject, snapshot: heartbeats[other] });
        }),
      onSharesChange: () => void (node.wantBeat = true),
    });
    return node;
  };
  nodes.mini = make("mini", "linuxbox");
  nodes.linuxbox = make("linuxbox", "mini");

  /** One heartbeat: the fields built now, sent; it lands, and is acknowledged, after the write latency, unless it is lost. */
  function send(node: SimNode): void {
    const fields = node.svc.shareFields();
    const doc = { lastSeen: new Date(clock).toISOString(), ...fields };
    if (node.cut || failWrite.has(second())) return;
    node.writes.push({ deliverAt: second() + writeLatency, doc });
  }

  /** What a node's last heartbeat publishes, while it counts as being there: a heartbeat 117 s old is a node that is gone, and publishes nothing. */
  const published = (name: Name) => {
    const doc = heartbeats[name];
    if (!doc || clock - Date.parse(String(doc["lastSeen"])) >= PEER_GONE_MS) return 0;
    return (doc["programShares"] as { codex?: { limit?: number } } | undefined)?.codex?.limit ?? 0;
  };
  const running = (name: Name) => nodes[name].slots.length;
  const total = () => running("mini") + running("linuxbox");

  async function step(): Promise<void> {
    clock += 1000;
    for (const name of NODES) {
      const node = nodes[name];
      if (!node.alive) continue;
      // Turns end with their time, and a node that has not been acknowledged for a lease has lost its turns (§4.3).
      const lost = clock - node.lastAck >= LEASE_MS;
      node.slots = node.slots.filter((t) => {
        if (t.end <= clock || lost) {
          t.slot.release();
          return false;
        }
        return true;
      });
      if (node.asleep) continue;
      // Reads come back (or fail if the node was cut meanwhile).
      for (const read of node.reads.filter((r) => r.deliverAt <= second())) {
        node.reads.splice(node.reads.indexOf(read), 1);
        if (node.cut) read.reject(new Error("no route"));
        else read.resolve(read.snapshot);
      }
      // Writes land and are acknowledged: the document is the peer's to read from now, and the service is told.
      for (const write of node.writes.filter((w) => w.deliverAt <= second())) {
        node.writes.splice(node.writes.indexOf(write), 1);
        if (node.cut) continue;
        heartbeats[name] = write.doc;
        node.lastAck = clock;
        node.svc.heartbeatWritten(write.doc);
        catalogs[name] = node.svc.catalog("codex")?.parallel ?? 0;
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
      // Turns start whenever the pool lets them.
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

  return {
    nodes,
    step,
    total,
    running,
    published,
    catalogs,
    second,
    failRead,
    failWrite,
    /** Steps, checking at every second that the account is never passed, by turns running and by what the heartbeats published. */
    run: async (seconds: number, label: string) => {
      for (let i = 0; i < seconds; i++) {
        await step();
        expect(total(), `${label}: turns running at second ${second()}`).toBeLessThanOrEqual(ACCOUNT);
        expect(published("mini") + published("linuxbox"), `${label}: figures published at second ${second()}`).toBeLessThanOrEqual(ACCOUNT);
      }
    },
    sleep: (name: Name) => void (nodes[name].asleep = true),
    wake: (name: Name) => void (nodes[name].asleep = false),
    cut: (name: Name, on: boolean) => void (nodes[name].cut = on),
  };
}
