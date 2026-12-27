/**
 * Card N1 (contract proposals/multi-node.md §10): a node's name, the lease on a take, its renewal and loss, `node_lost`, and what the queues do
 * with none of it in force. Two fake daemons share one fake Firestore with real preconditions; no program, no network, no account.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { configSchema } from "../src/config/schema.ts";
import { ProgramRequests } from "../src/programs/requests.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { LEASE_MS, LEASE_REFUSAL_MEMORY_MS, Leases, NODE_LOST_AFTER_MS, NodeLostSweep, RENEW_AFTER_MS } from "../src/seats/bridge/lease.ts";
import { heartbeatGone, SeatRequests } from "../src/seats/bridge/requests.ts";
import { VideoRequests } from "../src/seats/bridge/video.ts";
import { configYaml } from "./helpers.ts";

const T0 = Date.parse("2026-12-20T17:00:00Z");
const REQ = "users/o/bridge/v1/requests";
const iso = (ms: number) => new Date(ms).toISOString();

/** A Firestore shared by every fake daemon: real update times and preconditions, a mask merges, no mask replaces, a Date reads back as an ISO string. */
class SharedStore {
  docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  writes: { path: string; data: Record<string, unknown>; options: { mask?: readonly string[]; updateTime?: string } }[] = [];
  gets: string[] = [];
  #n = 0;
  /** A refusal for a write, as Firestore's answer. */
  refuse?: (path: string, data: Record<string, unknown>) => Error | undefined;
  /** Runs after a read answers, before the caller sees it (another writer getting in). */
  afterGet?: (path: string) => void;
  open(id: string, data: Record<string, unknown> = {}) {
    this.docs.set(`${REQ}/${id}`, { data: { status: "open", route: "seat", body: { site: "claude-code", input: [{ role: "user", content: "hi" }] }, ...data }, updateTime: `u${++this.#n}` });
  }
  data(id: string): Record<string, unknown> {
    return this.docs.get(`${REQ}/${id}`)!.data;
  }
  set(id: string, patch: Record<string, unknown>) {
    const d = this.docs.get(`${REQ}/${id}`)!;
    this.docs.set(`${REQ}/${id}`, { data: { ...d.data, ...patch }, updateTime: `u${++this.#n}` });
  }
  async where(parent: string, collection: string, field: string, value: unknown, limit: number) {
    return [...this.docs.entries()].filter(([p, d]) => p.startsWith(`${parent}/${collection}/`) && !p.slice(`${parent}/${collection}/`.length).includes("/") && d.data[field] === value).slice(0, limit).map(([path, d]) => ({ path, data: { ...d.data }, updateTime: d.updateTime }));
  }
  async get(path: string) {
    this.gets.push(path);
    const d = this.docs.get(path);
    const out = d ? { path, data: { ...d.data }, updateTime: d.updateTime } : null;
    this.afterGet?.(path);
    return out;
  }
  async patch(path: string, data: Record<string, unknown>, options: { mask?: readonly string[]; updateTime?: string } = {}) {
    this.writes.push({ path, data, options });
    const refused = this.refuse?.(path, data);
    if (refused) throw refused;
    const d = this.docs.get(path);
    if (options.updateTime && d?.updateTime !== options.updateTime) return null;
    const stored = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
    const next = options.mask && d ? { ...d.data, ...stored } : stored;
    const updateTime = `u${++this.#n}`;
    this.docs.set(path, { data: next, updateTime });
    return { path, data: next, updateTime };
  }
}

const ok = (text = "an answer"): TurnResult => ({ ok: true, text, finish: "stop", by: { surface: "claude-code", model: "m", effort: "high", tools: [], permissions: "plan" }, usage: { inputTokens: 1 }, trace: [], artifacts: [], cleanup: () => undefined });
const crashed = (): TurnResult => ({ ok: false, error: "unavailable", kind: "crash", detail: "the request was cancelled", trace: [], by: null });
const forbidden = () => new BridgeError("firestore", 403, "PERMISSION_DENIED");
const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
};
const real = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One fake daemon: its node name, its clock, its leases and a program queue whose turn the test supplies. */
function daemon(store: SharedStore, node: string, turn: (r: ProgramRequest) => Promise<TurnResult>, over: { clock?: { now: number }; leases?: boolean; events?: { level: string; type: string; msg: string }[] } = {}) {
  const clock = over.clock ?? { now: T0 };
  const events = over.events ?? [];
  const timers: (() => void)[] = [];
  const leases = over.leases === false ? undefined : new Leases({ node, record: (e) => events.push(e), now: () => clock.now });
  const asked: ProgramRequest[] = [];
  const requests = new ProgramRequests({
    session: () => ({ store: store as never, owner: "o" }),
    taking: () => true,
    surfaces: () => ["claude-code", "codex", "hermes"],
    maxInFlight: () => 6,
    turn: async (r) => (asked.push(r), turn(r)),
    record: (e) => events.push(e),
    now: () => clock.now,
    setTimeout: (fn) => (timers.push(fn), {}),
    sleep: async () => undefined,
    ...(leases ? { leases } : {}),
  });
  /** Run the re-read timers queued so far, and wait for what they started. */
  const tick = async () => {
    for (const fn of timers.splice(0)) fn();
    await settle();
  };
  return { requests, events, asked, clock, tick, leases };
}

describe("the node name in config (card N1)", () => {
  it("is mini by default, and 1 to 24 of a-z, 0-9 and - or refused", () => {
    expect(parseConfig(configYaml()).node).toBe("mini");
    expect(parseConfig(`node: linux-box-1\n${configYaml()}`).node).toBe("linux-box-1");
    for (const bad of ["", "Mini", "a_b", "x".repeat(25), "a b"]) expect(() => configSchema.parse({ node: bad, version: 1 })).toThrow();
    expect(configSchema.shape.node.parse("a".repeat(24))).toBe("a".repeat(24));
  });
});

describe("the take and its lease: two daemons, one request (card N1)", () => {
  it("is taken once, by whichever daemon's write lands first, and carries the worker and a lease of 90 s", async () => {
    const store = new SharedStore();
    store.open("r1");
    const a = daemon(store, "mini", async () => ok());
    const b = daemon(store, "box", async () => ok());
    await Promise.all([a.requests.poll(), b.requests.poll()]);
    await settle();
    expect(a.asked.length + b.asked.length).toBe(1);
    const took = store.writes.filter((w) => w.data["status"] === "working");
    expect(took).toHaveLength(2);
    const winner = a.asked.length ? "mini" : "box";
    const loser = winner === "mini" ? b : a;
    expect(store.data("r1")["status"]).toBe("done");
    expect(store.data("r1")["worker"]).toBe(winner);
    expect(took[0]!.data["leaseUntil"]).toEqual(new Date(T0 + LEASE_MS));
    expect(took[0]!.options.mask).toEqual(["status", "startedAt", "updatedAt", "worker", "leaseUntil"]);
    expect(loser.events.map((e) => e.type)).toContain("bridge.request_skipped");
    expect(loser.asked).toHaveLength(0);
  });

  it("is left alone by a daemon of another node when the request names a node, and taken by the one it names", async () => {
    const store = new SharedStore();
    store.open("named", { node: "box" });
    store.open("free");
    const a = daemon(store, "mini", async () => ok());
    await a.requests.poll();
    await settle();
    expect(a.asked.map((r) => r.requestId)).toEqual(["free"]);
    expect(store.data("named")["status"]).toBe("open");
    const b = daemon(store, "box", async () => ok());
    await b.requests.poll();
    await settle();
    expect(b.asked.map((r) => r.requestId)).toEqual(["named"]);
    expect(store.data("named")["worker"]).toBe("box");
  });
});

describe("a grouped request stays with the mini (card G1)", () => {
  const grouped = { site: "codex", group: "council-1", input: [{ role: "user", content: "hi" }] };

  it("is taken by the mini, grouped or not", async () => {
    const store = new SharedStore();
    store.open("g", { body: grouped });
    store.open("u");
    const mini = daemon(store, "mini", async () => ok());
    await mini.requests.poll();
    await settle();
    expect(mini.asked.map((r) => r.requestId).sort()).toEqual(["g", "u"]);
    expect(mini.events.map((e) => e.type)).not.toContain("bridge.group_left");
  });

  it("is left by another node, which takes the ungrouped one, and then the mini takes the grouped one; the event comes once", async () => {
    const store = new SharedStore();
    store.open("g1", { body: grouped });
    store.open("g2", { body: { ...grouped, group: "council-2" } });
    store.open("u");
    const box = daemon(store, "linuxbox", async () => ok());
    await box.requests.poll();
    await box.requests.poll();
    await settle();
    expect(box.asked.map((r) => r.requestId)).toEqual(["u"]);
    expect(store.data("g1")["status"]).toBe("open");
    expect(store.data("g2")["status"]).toBe("open");
    expect(box.events.filter((e) => e.type === "bridge.group_left")).toHaveLength(1);
    expect(store.writes.filter((w) => w.path.endsWith("/g1") || w.path.endsWith("/g2"))).toHaveLength(0);
    const mini = daemon(store, "mini", async () => ok());
    await mini.requests.poll();
    await settle();
    expect(mini.asked.map((r) => r.requestId).sort()).toEqual(["g1", "g2"]);
    expect(store.data("g1")["worker"]).toBe("mini");
  });

  it("is taken where it is addressed: a grouped request naming linuxbox is taken by linuxbox and left by the mini", async () => {
    const store = new SharedStore();
    store.open("named", { node: "linuxbox", body: grouped });
    const mini = daemon(store, "mini", async () => ok());
    await mini.requests.poll();
    await settle();
    expect(mini.asked).toHaveLength(0);
    const box = daemon(store, "linuxbox", async () => ok());
    await box.requests.poll();
    await settle();
    expect(box.asked.map((r) => r.requestId)).toEqual(["named"]);
    expect(store.data("named")["worker"]).toBe("linuxbox");
    expect(box.events.map((e) => e.type)).not.toContain("bridge.group_left");
  });

  it("excepts a long-run check, and treats an empty or odd group as no group", () => {
    const box = new Leases({ node: "linuxbox", record: () => undefined });
    expect(box.mine({ body: { check: { run: "r" }, group: "g" } })).toBe(true);
    expect(box.mine({ body: { site: "codex", group: "" } })).toBe(true);
    expect(box.mine({ body: { site: "codex", group: 3 } })).toBe(true);
    expect(box.mine({ body: "text" })).toBe(true);
    expect(box.mine({ body: { site: "codex", group: "g" } })).toBe(false);
    expect(box.mine({ node: "linuxbox", body: { site: "codex", group: "g" } })).toBe(true);
    expect(box.mine({ node: "mini", body: { site: "codex", group: "g" } })).toBe(false);
  });
});

describe("renewal in the 10 s re-read (card N1)", () => {
  it("renews at 20 s on the read's update time, not at 10 s, and a cancel written meanwhile is not overwritten", async () => {
    const store = new SharedStore();
    store.open("r1");
    let release!: (r: TurnResult) => void;
    const a = daemon(store, "mini", () => new Promise<TurnResult>((resolve) => (release = resolve)));
    await a.requests.poll();
    await settle();
    expect(store.data("r1")["status"]).toBe("working");
    const renewals = () => store.writes.filter((w) => w.options.mask?.join() === "leaseUntil,updatedAt");
    a.clock.now = T0 + 10_000;
    await a.tick();
    expect(renewals()).toHaveLength(0);
    a.clock.now = T0 + RENEW_AFTER_MS + 1_000;
    await a.tick();
    expect(renewals()).toHaveLength(1);
    expect(renewals()[0]!.data["leaseUntil"]).toEqual(new Date(T0 + RENEW_AFTER_MS + 1_000 + LEASE_MS));
    expect(renewals()[0]!.options.updateTime).toMatch(/^u\d+$/);
    // bloomwinnow cancels between the read and the renewal: the precondition keeps the renewal from overwriting it.
    store.afterGet = () => {
      store.afterGet = undefined;
      store.set("r1", { status: "cancelled" });
    };
    a.clock.now = T0 + 2 * RENEW_AFTER_MS + 2_000;
    await a.tick();
    expect(store.data("r1")["status"]).toBe("cancelled");
    release(ok());
    await settle();
    expect(store.data("r1")["status"]).toBe("cancelled");
    expect(a.events.map((e) => e.type)).toContain("bridge.request_closed");
  });

  it("tries again at the next read when a renewal fails, and the lease runs on to its own end meanwhile", async () => {
    const store = new SharedStore();
    store.open("r1");
    let release!: (r: TurnResult) => void;
    const a = daemon(store, "mini", () => new Promise<TurnResult>((resolve) => (release = resolve)));
    await a.requests.poll();
    await settle();
    let failing = true;
    store.refuse = (_p, data) => (failing && "leaseUntil" in data && !("status" in data) ? new BridgeError("firestore", 503) : undefined);
    a.clock.now = T0 + 25_000;
    await a.tick();
    expect(a.events.map((e) => e.type)).not.toContain("bridge.lease_lost");
    failing = false;
    a.clock.now = T0 + 35_000;
    await a.tick();
    expect(store.data("r1")["leaseUntil"]).toBe(iso(T0 + 35_000 + LEASE_MS));
    release(ok());
    await settle();
    expect(store.data("r1")["status"]).toBe("done");
  });
});

describe("lease loss stops the turn and writes nothing (card N1)", () => {
  it("a lease that runs out with no renewal stops the turn through the cancel path, and no answer is written", async () => {
    const store = new SharedStore();
    store.open("r1");
    const a = daemon(store, "mini", async (r) => {
      while (!r.cancelled?.()) await real(5);
      return crashed();
    });
    await a.requests.poll();
    await settle();
    expect(a.asked).toHaveLength(1);
    a.clock.now = T0 + LEASE_MS + 1_000;
    await real(60);
    await settle();
    expect(store.data("r1")["status"]).toBe("working");
    expect(store.writes.filter((w) => w.path === `${REQ}/r1` && w.data["status"] !== "working")).toHaveLength(0);
    const lost = a.events.filter((e) => e.type === "bridge.lease_lost");
    expect(lost).toHaveLength(1);
    expect(lost[0]!.level).toBe("warn");
    expect(lost[0]!.msg).toContain("r1");
    expect(lost[0]!.msg).toContain("result discarded");
  });

  it("says for hermes that it stopped waiting and its agent may finish in the gateway", async () => {
    const store = new SharedStore();
    store.open("h1", { body: { site: "hermes", input: [{ role: "user", content: "hi" }] } });
    const a = daemon(store, "mini", async (r) => {
      while (!r.cancelled?.()) await real(5);
      return crashed();
    });
    await a.requests.poll();
    await settle();
    a.clock.now = T0 + LEASE_MS + 1_000;
    await real(60);
    await settle();
    expect(a.events.find((e) => e.type === "bridge.lease_lost")!.msg).toContain("stopped waiting, result discarded");
  });

  it("a re-read that finds the request taken from us (node_lost written by another) stops the turn and writes nothing", async () => {
    const store = new SharedStore();
    store.open("r1");
    const a = daemon(store, "mini", async (r) => {
      while (!r.cancelled?.()) await real(5);
      return crashed();
    });
    await a.requests.poll();
    await settle();
    store.set("r1", { status: "error", error: { code: "node_lost" } });
    a.clock.now = T0 + 11_000;
    await a.tick();
    await real(60);
    await settle();
    expect(store.data("r1")).toMatchObject({ status: "error", error: { code: "node_lost" } });
    expect(store.writes.filter((w) => w.data["status"] === "done")).toHaveLength(0);
    expect(a.events.map((e) => e.type)).toContain("bridge.lease_lost");
  });

  it("a late answer after node_lost writes nothing, whether the read before it or the write's precondition catches it", async () => {
    // (a) node_lost already there when the answer is about to be written: the read says so.
    const s1 = new SharedStore();
    s1.open("r1");
    let finish!: (r: TurnResult) => void;
    const a = daemon(s1, "mini", () => new Promise<TurnResult>((resolve) => (finish = resolve)));
    await a.requests.poll();
    await settle();
    s1.set("r1", { status: "error", error: { code: "node_lost" }, worker: "mini" });
    finish(ok());
    await settle();
    expect(s1.data("r1")).toMatchObject({ status: "error", error: { code: "node_lost" } });
    expect(s1.writes.filter((w) => w.data["status"] === "done")).toHaveLength(0);
    expect(a.events.filter((e) => e.type === "bridge.lease_lost")).toHaveLength(1);
    // (b) node_lost lands between that read and the write: the precondition refuses it.
    const s2 = new SharedStore();
    s2.open("r2");
    let finish2!: (r: TurnResult) => void;
    const b = daemon(s2, "mini", () => new Promise<TurnResult>((resolve) => (finish2 = resolve)));
    await b.requests.poll();
    await settle();
    s2.afterGet = () => {
      s2.afterGet = undefined;
      s2.set("r2", { status: "error", error: { code: "node_lost" } });
    };
    finish2(ok());
    await settle();
    expect(s2.data("r2")).toMatchObject({ status: "error", error: { code: "node_lost" } });
    expect(s2.writes.filter((w) => w.data["status"] === "done").length).toBe(1);
    expect(b.events.map((e) => e.type)).toContain("bridge.lease_lost");
    expect(b.events.map((e) => e.type)).not.toContain("bridge.request_done");
  });

  it("writes the answer on the guard read's update time when the lease holds", async () => {
    const store = new SharedStore();
    store.open("r1");
    const a = daemon(store, "mini", async () => ok("fine"));
    await a.requests.poll();
    await settle();
    const done = store.writes.find((w) => w.data["status"] === "done")!;
    expect(done.options.updateTime).toMatch(/^u\d+$/);
    expect((store.data("r1")["response"] as { text: string }).text).toBe("fine");
  });
});

describe("a take the rules refuse for the lease fields (card N1, §10.8)", () => {
  const refuseLease = (_path: string, data: Record<string, unknown>) => ("worker" in data || "leaseUntil" in data ? forbidden() : undefined);

  it("is made again without them, said once, the turn runs as today, and the fields are not tried again for ten minutes", async () => {
    const store = new SharedStore();
    store.refuse = refuseLease;
    store.open("r1");
    const a = daemon(store, "mini", async () => ok());
    await a.requests.poll();
    await settle();
    expect(store.data("r1")["status"]).toBe("done");
    expect(store.data("r1")).not.toHaveProperty("worker");
    expect(store.data("r1")).not.toHaveProperty("leaseUntil");
    expect(a.events.filter((e) => e.type === "bridge.lease_unavailable")).toHaveLength(1);
    // The next request is taken without trying the fields again.
    store.open("r2");
    await a.requests.poll();
    await settle();
    expect(store.data("r2")["status"]).toBe("done");
    expect(store.writes.filter((w) => "worker" in w.data)).toHaveLength(1);
    // After the memory runs out, they are tried once more.
    store.open("r3");
    a.clock.now = T0 + LEASE_REFUSAL_MEMORY_MS + 1_000;
    await a.requests.poll();
    await settle();
    expect(store.writes.filter((w) => "worker" in w.data)).toHaveLength(2);
    expect(a.events.filter((e) => e.type === "bridge.lease_unavailable")).toHaveLength(2);
  });

  it("then writes exactly what a daemon with no leases writes: same takes, same answers, no extra read, no precondition on the answer", async () => {
    const run = async (withLeases: boolean, refuse: boolean) => {
      const store = new SharedStore();
      if (refuse) store.refuse = refuseLease;
      store.open("r1");
      const d = daemon(store, "mini", async () => ok(), { leases: withLeases });
      await d.requests.poll();
      await settle();
      const rows = store.writes.filter((w) => !("worker" in w.data)).map((w) => ({ path: w.path, keys: Object.keys(w.data), mask: w.options.mask, hasUpdateTime: w.options.updateTime !== undefined }));
      return { rows, gets: store.gets.length, final: Object.keys(store.data("r1")).sort() };
    };
    const before = await run(false, false);
    const after = await run(true, true);
    expect(after).toEqual(before);
    expect(after.rows.map((r) => r.keys[0])).toEqual(["status", "status"]);
    expect(after.rows[1]!.hasUpdateTime).toBe(false);
    expect(after.gets).toBe(0);
  });

  it("does not take it for a refusal that is not the lease's: a failing plain take is thrown as today", async () => {
    const store = new SharedStore();
    store.refuse = () => forbidden();
    store.open("r1");
    const a = daemon(store, "mini", async () => ok());
    await a.requests.poll();
    await settle();
    expect(a.events.map((e) => e.type)).not.toContain("bridge.lease_unavailable");
    expect(a.events.map((e) => e.type)).toContain("bridge.error");
    expect(a.asked).toHaveLength(0);
  });
});

describe("node_lost (card N1, §10.5)", () => {
  const sweeper = (store: SharedStore, clock: { now: number }, events: { level: string; type: string; msg: string }[] = []) => new NodeLostSweep({ session: () => ({ store: store as never, owner: "o" }), taking: () => true, record: (e) => events.push(e), now: () => clock.now });

  it("answers a request more than 60 s past its lease on the update time, and leaves one still inside the margin", async () => {
    const store = new SharedStore();
    store.open("late", { status: "working", worker: "box", leaseUntil: iso(T0 - NODE_LOST_AFTER_MS - 1_000) });
    store.open("near", { status: "working", worker: "box", leaseUntil: iso(T0 - 30_000) });
    const events: { level: string; type: string; msg: string }[] = [];
    expect(await sweeper(store, { now: T0 }, events).sweep()).toBe(1);
    expect(store.data("late")).toMatchObject({ status: "error", error: { code: "node_lost" } });
    expect(store.data("near")["status"]).toBe("working");
    const write = store.writes.find((w) => w.path === `${REQ}/late`)!;
    expect(write.options.updateTime).toMatch(/^u\d+$/);
    expect(events).toEqual([expect.objectContaining({ level: "info", type: "bridge.node_lost_written" })]);
    expect(events[0]!.msg).toContain("late");
  });

  it("never touches a request with no leaseUntil, however old: one the mini left working before this was live stays as it is", async () => {
    const store = new SharedStore();
    store.open("old", { status: "working", startedAt: iso(T0 - 6 * 3_600_000), updatedAt: iso(T0 - 6 * 3_600_000) });
    store.open("older", { status: "working", worker: "mini" });
    expect(await sweeper(store, { now: T0 }).sweep()).toBe(0);
    expect(store.writes).toHaveLength(0);
    expect(store.data("old")["status"]).toBe("working");
  });

  it("first writer wins: a request whose update time moved since the query is not overwritten, and two sweepers write it once", async () => {
    const store = new SharedStore();
    store.open("r1", { status: "working", worker: "box", leaseUntil: iso(T0 - 120_000) });
    const clock = { now: T0 };
    const one = sweeper(store, clock);
    const two = sweeper(store, clock);
    const [a, b] = await Promise.all([one.sweep(), two.sweep()]);
    expect(a + b).toBe(1);
    expect(store.data("r1")["status"]).toBe("error");
    // And a renewal that got in first leaves it alone: the lease moved, so it is no longer late.
    store.open("r2", { status: "working", worker: "box", leaseUntil: iso(T0 - 120_000) });
    const stale = await store.where("users/o/bridge/v1", "requests", "status", "working", 5);
    store.set("r2", { leaseUntil: iso(T0 + 60_000) });
    const wrote = await store.patch(stale[0]!.path, { status: "error" }, { mask: ["status"], updateTime: stale[0]!.updateTime });
    expect(wrote).toBeNull();
    expect(await sweeper(store, clock).sweep()).toBe(0);
    expect(store.data("r2")["status"]).toBe("working");
  });

  it("answers nothing while the bridge's take switch is off or it is not paired", async () => {
    const store = new SharedStore();
    store.open("late", { status: "working", leaseUntil: iso(T0 - 600_000) });
    expect(await new NodeLostSweep({ session: () => ({ store: store as never, owner: "o" }), taking: () => false, record: () => undefined, now: () => T0 }).sweep()).toBe(0);
    expect(await new NodeLostSweep({ session: () => null, taking: () => true, record: () => undefined, now: () => T0 }).sweep()).toBe(0);
    expect(store.writes).toHaveLength(0);
  });
});

describe("the web seat queue (card N1)", () => {
  const seatBody = { route: "seat", body: { site: "claude.ai", mode: "chat", input: [{ role: "user", content: "hello" }], long: true, chat: "ordinary", tools: ["Deep research"] } };
  const plainBody = { route: "seat", body: { site: "claude.ai", mode: "chat", input: [{ role: "user", content: "hello" }] } };
  const answered = (text = "x") => ({ ok: true, turnId: 1, response: { text, by: { site: "claude.ai", mode: "chat", modelLabel: null, names: null, effort: null, tools: [], label: null }, artifacts: [], finish: "stop", reply: { chars: text.length, fnv: 1 } }, input: { chars: 5, fnv: 1, rawDiffers: false }, trace: [] });
  const seat = (store: SharedStore, node: string, answer: () => Promise<unknown>, clock = { now: T0 }, extra: Record<string, unknown> = {}) => {
    const events: { level: string; type: string; msg: string }[] = [];
    const timers: (() => void)[] = [];
    const leases = new Leases({ node, record: (e) => events.push(e), now: () => clock.now });
    const requests = new SeatRequests({
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => true,
      chromeRunning: async () => true,
      turn: (async () => answer()) as never,
      record: (e) => events.push(e),
      now: () => clock.now,
      setTimeout: (fn) => (timers.push(fn), {}),
      sleep: async () => undefined,
      leases,
      ...extra,
    });
    return { requests, events, clock, tick: async () => { for (const fn of timers.splice(0)) fn(); await settle(); } };
  };

  it("outlives a turn that throws: the break is said and the loop asks again", async () => {
    const store = new SharedStore();
    store.open("s1", seatBody);
    const s = seat(store, "mini", async () => Promise.reject(new TypeError("broke")));
    s.requests.start();
    await s.tick();
    expect(s.events.map((e) => e.msg)).toContain("the request poll broke: TypeError");
    let asked = 0;
    store.where = (async () => (asked++, [])) as never;
    await s.tick();
    expect(asked).toBeGreaterThan(0);
  });

  it("takes with a lease, and a `running` answer to a long start carries the node (only with the lease in force)", async () => {
    const store = new SharedStore();
    store.open("s1", seatBody);
    const s = seat(store, "mini", async () => ({ ok: true, status: "running", turnId: 9, run: "d".repeat(24), retryAfter: 30, trace: [] }));
    await s.requests.poll();
    await settle();
    expect(store.data("s1")).toMatchObject({ status: "running", run: "d".repeat(24), retryAfter: 30, node: "mini", worker: "mini" });
    // No lease in force (the rules refuse the fields): the same answer carries no node.
    const refused = new SharedStore();
    refused.refuse = (_p, data) => ("worker" in data || "leaseUntil" in data || "node" in data ? forbidden() : undefined);
    refused.open("s2", seatBody);
    const t = seat(refused, "mini", async () => ({ ok: true, status: "running", turnId: 9, run: "e".repeat(24), retryAfter: 30, trace: [] }));
    await t.requests.poll();
    await settle();
    expect(refused.data("s2")).toMatchObject({ status: "running", run: "e".repeat(24) });
    expect(refused.data("s2")).not.toHaveProperty("node");
  });

  it("does not take a request that names another node, and writes nothing after a lost lease", async () => {
    const store = new SharedStore();
    store.open("other", { ...seatBody, node: "box" });
    const s = seat(store, "mini", async () => answered());
    await s.requests.poll();
    await settle();
    expect(store.data("other")["status"]).toBe("open");
    store.open("lost", plainBody);
    const clock = { now: T0 };
    let wake!: () => void;
    const held = new Promise<void>((r) => (wake = r));
    const t = seat(store, "mini", async () => {
      await held;
      return answered();
    }, clock);
    const polling = t.requests.poll();
    await settle();
    clock.now = T0 + LEASE_MS + 5_000;
    wake();
    await polling;
    await settle();
    expect(store.data("lost")["status"]).toBe("working");
    expect(t.events.map((e) => e.type)).toContain("bridge.lease_lost");
  });
});

// Card P1d (contract §14.2a, bloomwinnow's answer of 23 December): a check addressed to a node that is gone is taken by the holder of the run's site,
// if it has the run, and its answer names the holder.
describe("a long run's check addressed to a gone node (card P1d)", () => {
  const RUN = "d".repeat(24);
  const check = { route: "seat", body: { check: { run: RUN } }, node: "box" };
  const running = async () => ({ ok: true, status: "running", turnId: 9, run: RUN, retryAfter: 30, trace: [] });
  const done = async () => ({ ok: true, status: "done", turnId: 9, run: RUN, state: "done", trace: [] });
  const seat = (store: SharedStore, gone: boolean | "throws", extra: Record<string, unknown> = {}, answer: () => Promise<unknown> = running, node = "mini") => {
    const events: { level: string; type: string; msg: string }[] = [];
    const asked: string[] = [];
    const reads: string[] = [];
    const requests = new SeatRequests({
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => true,
      chromeRunning: async () => true,
      turn: (async (r: { requestId?: string }) => (asked.push(r.requestId ?? ""), answer())) as never,
      record: (e) => events.push(e),
      now: () => T0,
      setTimeout: () => ({}),
      sleep: async () => undefined,
      leases: new Leases({ node, record: (e) => events.push(e), now: () => T0 }),
      nodeGone: async (n) => (reads.push(n), gone === "throws" ? Promise.reject(new Error("unreadable")) : gone),
      runSite: (run) => (run === RUN ? "claude.ai" : null),
      ...extra,
    });
    return { requests, events, asked, reads };
  };

  it("is taken by the holder when the node is gone, answered `running` and then `done` with the holder's node, and the take is the claim on `open`", async () => {
    const store = new SharedStore();
    store.open("c1", check);
    const s = seat(store, true);
    await s.requests.poll();
    await settle();
    expect(s.asked).toEqual(["c1"]);
    expect(store.data("c1")).toMatchObject({ status: "running", run: RUN, node: "mini", worker: "mini" });
    const took = store.writes.filter((w) => w.data["status"] === "working");
    expect(took).toHaveLength(1);
    // The answer a check ends on says who answered too.
    const second = new SharedStore();
    second.open("c2", check);
    const t = seat(second, true, {}, done);
    await t.requests.poll();
    await settle();
    expect(second.data("c2")).toMatchObject({ status: "done", node: "mini" });
  });

  it("is left open when the node is alive, unread or unreadable, when this node lacks the run, holds another's site, or has no way to tell; and a turn addressed to a gone node is not a check", async () => {
    for (const [label, gone, extra, body] of [
      ["alive", false, {}, check],
      ["unreadable", "throws", {}, check],
      ["no run here", true, { runSite: () => null }, check],
      ["site held elsewhere", true, { elsewhere: (site: string) => site === "claude.ai" }, check],
      ["not told", true, { nodeGone: undefined }, check],
      ["a turn, not a check", true, {}, { route: "seat", body: { site: "claude.ai", mode: "chat", input: [{ role: "user", content: "hello" }] }, node: "box" }],
    ] as const) {
      const store = new SharedStore();
      store.open("c", body);
      const s = seat(store, gone, extra);
      await s.requests.poll();
      await settle();
      expect(s.asked, label).toEqual([]);
      expect(store.data("c")["status"], label).toBe("open");
    }
  });

  it("asks a node's heartbeat once in a while, not at each poll", async () => {
    const store = new SharedStore();
    store.open("c", check);
    const s = seat(store, false);
    await s.requests.poll();
    await s.requests.poll();
    await s.requests.poll();
    expect(s.reads).toEqual(["box"]);
  });

  it("a heartbeat is gone from 117 s old; no document, or no time on it, is not gone", () => {
    const hb = (ago: number | null) => ({ lastSeen: ago === null ? "no" : new Date(T0 - ago).toISOString() });
    expect(heartbeatGone(null, T0)).toBe(false);
    expect(heartbeatGone(hb(null), T0)).toBe(false);
    expect(heartbeatGone(hb(116_999), T0)).toBe(false);
    expect(heartbeatGone(hb(117_000), T0)).toBe(true);
    expect(heartbeatGone({}, T0)).toBe(false);
  });
});

describe("the video queue (card N1)", () => {
  it("takes with a lease, aborts the job when the lease is lost, and writes nothing", async () => {
    const store = new SharedStore();
    store.open("v1", { route: "video", body: { url: "https://example.test/v" } });
    const clock = { now: T0 };
    const events: { level: string; type: string; msg: string }[] = [];
    const timers: (() => void)[] = [];
    let aborted = false;
    const requests = new VideoRequests({
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => true,
      route: { handle: (_d, signal) => new Promise((resolve) => signal.addEventListener("abort", () => ((aborted = true), resolve({ ok: false, error: { code: "timeout", message: "stopped" } } as never)), { once: true })) },
      record: (e) => events.push(e),
      now: () => clock.now,
      setTimeout: (fn) => (timers.push(fn), {}),
      sleep: async () => undefined,
      leases: new Leases({ node: "mini", record: (e) => events.push(e), now: () => clock.now }),
    });
    const polling = requests.poll();
    await settle();
    expect(store.data("v1")).toMatchObject({ status: "working", worker: "mini" });
    // Someone else answered node_lost; the next re-read finds the request no longer ours.
    store.set("v1", { status: "error", error: { code: "node_lost" } });
    clock.now = T0 + 11_000;
    timers.shift()!();
    await polling;
    await settle();
    expect(aborted).toBe(true);
    expect(store.data("v1")).toMatchObject({ status: "error", error: { code: "node_lost" } });
    expect(store.writes.filter((w) => w.path === `${REQ}/v1` && w.data["status"] === "done")).toHaveLength(0);
    expect(events.map((e) => e.type)).toContain("bridge.lease_lost");
  });

  it("leaves a video request that names another node", async () => {
    const store = new SharedStore();
    store.open("v2", { route: "video", body: {}, node: "box" });
    const requests = new VideoRequests({ session: () => ({ store: store as never, owner: "o" }), taking: () => true, route: { handle: async () => ({ ok: false, error: { code: "x", message: "x" } }) as never }, record: () => undefined, now: () => T0, leases: new Leases({ node: "mini", record: () => undefined }) });
    await requests.poll();
    await settle();
    expect(store.data("v2")["status"]).toBe("open");
  });
});
