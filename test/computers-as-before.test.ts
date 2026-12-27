/**
 * Settings that divide the programs by hand (`parallel_account`, `parallel_peers`) go first, so for the two computers that have them nothing may change with the one
 * list of computers (docs/joining.md, piece 1): not one figure, not one heartbeat field, not the order in which a share is lent. Two real services with settings of the
 * same shape as those two computers', values made up, go through 40 minutes in which each sleeps once; what each says and allows is written down every second. **The sums below
 * were taken on the build before the list came in (`bb623082`)**, so this file fails where a figure moves at any second.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { ProgramService, type ProgramServiceDeps } from "../src/programs/service.ts";
import type { Slot } from "../src/programs/pool.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const SURFACES = ["claude-code", "codex", "opencode", "hermes", "antigravity"] as const;
const T0 = Date.parse("2026-12-26T12:00:00Z");

/** A computer's settings: its own shares, and the other's, over accounts of 4 (opencode: 3). */
const settings = (node: string, other: string, own: number, theirs: number, opencode: readonly [number, number]) =>
  configYaml((doc) => {
    doc.node = node;
    doc.holds = { enabled: true, identities: ["anon"], prefer: { anon: "first" }, peers: { [other]: ["anon"] } };
    const by = (parallel: number, account: number, peer: number) => ({ enabled: true, parallel, parallel_account: account, parallel_peers: { [other]: peer } });
    doc.programs = {
      enabled: true,
      parallel_total: 6,
      surfaces: {
        "claude-code": by(own, 4, theirs),
        codex: by(own, 4, theirs),
        opencode: { ...by(opencode[0], 3, opencode[1]), models: [{ id: "opencode-go/made-up" }] },
        hermes: by(own, 4, theirs),
        antigravity: by(own, 4, theirs),
      },
    };
  });

interface One {
  name: string;
  svc: ProgramService;
  slots: { end: number; surface: string; slot: Slot }[];
  asleep: boolean;
  wantBeat: boolean;
  events: string[];
}

async function day(extra: Partial<ProgramServiceDeps> | Record<string, unknown>) {
  let clock = T0;
  const beats = new Map<string, Record<string, unknown>>();
  const make = (name: string, yaml: string): One => {
    const { programs } = parseConfig(yaml);
    const one: One = { name, svc: null as never, slots: [], asleep: false, wantBeat: false, events: [] };
    one.svc = new ProgramService({
      config: () => programs,
      store: new Store(":memory:"),
      root: "/nonexistent/as-before",
      env: () => ({ PATH: "/nonexistent" }),
      home: "/nonexistent",
      self: () => name,
      // Whether this computer's program caches can be read is said on a Mac only and has nothing to do with the shares.
      record: (event) => void (event.type !== "program.cache_unreadable" && one.events.push(`${event.type} ${event.msg}`)),
      now: () => clock,
      pressure: () => 1,
      peerHeartbeat: async (node) => beats.get(node) ?? null,
      onSharesChange: () => void (one.wantBeat = true),
      ...extra,
    } as ProgramServiceDeps);
    return one;
  };
  const first = make("first", settings("first", "second", 3, 1, [2, 1]));
  const second = make("second", settings("second", "first", 1, 3, [1, 2]));
  const both = [first, second];
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  const trace = createHash("sha256");
  const shown: Record<string, unknown> = {};
  const at = (label: string) => void (shown[label] = Object.fromEntries(both.map((one) => [one.name, SURFACES.map((s) => one.svc.share(s).value).join(" ")])));

  for (let t = 1; t <= 2_400; t++) {
    clock += 1000;
    // The second sleeps and wakes with its turns lent, then the first does.
    if (t === 300) second.asleep = true;
    if (t === 900) second.asleep = false;
    if (t === 1_300) first.asleep = true;
    if (t === 1_800) first.asleep = false;
    for (const one of both) {
      one.slots = one.slots.filter((turn) => {
        if (turn.end > clock) return true;
        turn.slot.release();
        return false;
      });
      if (one.asleep) continue;
      const mine = one === first ? 0 : 11;
      if (t % 30 === mine + 7) await one.svc.readPeers();
      if (t % 30 === mine || one.wantBeat) {
        one.wantBeat = false;
        const doc = { lastSeen: new Date(clock).toISOString(), ...one.svc.shareFields() };
        beats.set(one.name, doc);
        one.svc.heartbeatWritten(doc);
        await one.svc.readPeers();
      }
      await flush();
      for (const [i, surface] of SURFACES.entries()) {
        if ((t + i * 7) % 20 !== 0) continue;
        const abort = new AbortController();
        let got: Slot | null = null;
        one.svc.pool().acquire(surface, { deadlineAt: clock + 60_000, signal: abort.signal }).then((slot) => (got = slot), () => undefined);
        await flush();
        if (got) one.slots.push({ end: clock + 90_000 + i * 20_000, surface, slot: got });
        else abort.abort();
        await flush();
      }
      trace.update(JSON.stringify([t, one.name, SURFACES.map((s) => one.svc.share(s)), one.svc.shareFields(), one.svc.waitingShares(), one.svc.capacity(), one.svc.pool().counts(), one.svc.catalog("codex")?.parallel ?? null]));
    }
    if (t === 290) at("both awake");
    if (t === 890) at("the second asleep");
    if (t === 1_290) at("both again");
    if (t === 1_790) at("the first asleep");
    if (t === 2_400) at("at the end");
  }
  const events = createHash("sha256").update(JSON.stringify(both.map((one) => one.events))).digest("hex");
  return { said: { trace: trace.digest("hex"), events, shown, count: both.map((one) => one.events.length) }, lines: both.map((one) => one.events) };
}

const BEFORE = {
  trace: "f06287b121ec46619ba9a68f520a802aaa278b807a43b9d99e848394c52aaae0",
  events: "44f04de8072e6355edb653ee9d1e971da0a0111d1a13d84f415a47d28faa6f48",
  count: [31, 31],
  shown: {
    "both awake": { first: "3 3 2 3 3", second: "1 1 1 1 1" },
    "the second asleep": { first: "4 4 3 4 4", second: "0 0 0 0 0" },
    "both again": { first: "3 3 2 3 3", second: "1 1 1 1 1" },
    "the first asleep": { first: "0 0 0 0 0", second: "4 4 3 4 4" },
    "at the end": { first: "3 3 2 3 3", second: "1 1 1 1 1" },
  },
};

describe("two computers whose settings divide the programs by hand", () => {
  it("say and allow at every second what they did before there was a list", async () => {
    expect((await day({ computers: { list: () => [], load: () => null, save: () => undefined } })).said).toEqual(BEFORE);
  }, 30_000);

  it("have the same figures and lend in the same order with the list in their settings too", async () => {
    // The list's own word is told at once, so the first round is over some seconds sooner, and one "no heartbeat yet" isn't said. Everything after it comes in the same order.
    const without = await day({ computers: { list: () => [], load: () => null, save: () => undefined } });
    const withList = await day({ computers: { list: () => ["first", "second"], load: () => null, save: () => undefined } });
    const order = (lines: string[][]) => lines.map((one) => one.filter((line) => !line.startsWith("program.share_peer_absent")));
    expect(withList.said.shown).toEqual(BEFORE.shown);
    expect(order(withList.lines)).toEqual(order(without.lines));
  }, 30_000);
});
