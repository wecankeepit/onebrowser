/**
 * Card lw-restart-turns (26 December 2026): a restart was called safe while a codex turn of three minutes ran. Running turns and taken requests are named, a
 * waiting restart leaves new requests to the other machine, and a stop tells who waits. Stand-ins only: no program, no network, no account.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { failure, success, type Envelope } from "../src/consumers/googlong/envelope.ts";
import { GooglongWorker, nodeLostWords } from "../src/consumers/googlong/worker.ts";
import { ActivityLog } from "../src/policy/activity.ts";
import { LEFT_FOR_OTHER_MS, ProgramRequests } from "../src/programs/requests.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Registry, RESTART_QUIET_MS, RESTART_WAITS_MS } from "../src/registry/index.ts";
import { LAST_ANSWERS_MS, Leases } from "../src/seats/bridge/lease.ts";
import { Store } from "../src/store/index.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { configYaml } from "./helpers.ts";
import { PATH, QUEUES, real, taken } from "./helpers/one-request.ts";

afterEach(() => vi.useRealTimers());

function registry(): Registry {
  return new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0",
    build: "test",
    startedAt: new Date(Date.now() - 3_600_000),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: join(tmpdir(), "restart-turns-no-such-file"),
  });
}

describe("a restart and what runs", () => {
  it("names a turn and a taken request by kind and seconds, and is safe the moment they end", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-26T12:22:46Z") });
    const r = registry();
    expect(r.restartSafety()).toMatchObject({ safe: true, busy: [] });
    const turn = r.underWay("program turn codex");
    vi.advanceTimersByTime(196_000);
    const request = r.underWay("program request");
    expect(r.restartSafety()).toMatchObject({ safe: false, busy: ["program turn codex (196s)", "program request (0s)"] });
    turn();
    request();
    expect(r.restartSafety()).toMatchObject({ safe: true, busy: [] });
  });

  it("does not count them against a program's update round, which counts its own program's turns", () => {
    const r = registry();
    r.underWay("program turn codex");
    expect(r.restartSafety(undefined, undefined, { turns: false })).toMatchObject({ safe: true });
    for (const file of ["main.ts", "main-programs.ts"]) {
      expect(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8")).toContain("registry.restartSafety(undefined, undefined, { turns: false });");
    }
  });

  it("lights no panel and starts no quiet minute", () => {
    const log = new ActivityLog();
    const id = log.begin("program turn codex", "work", "work");
    expect(log.busy()).toBe(false);
    log.end(id);
    expect([log.busy(), log.lastEndedAt, log.drivesQuietFor(RESTART_QUIET_MS)]).toEqual([false, null, true]);
  });

  it("waits only while it asks: 15 s after its last word it has given up", () => {
    vi.useFakeTimers();
    const r = registry();
    expect(r.restartSafety().restart_waits).toBe(false);
    r.noteRestartWaits();
    vi.advanceTimersByTime(RESTART_WAITS_MS - 1);
    expect(r.restartSafety().restart_waits).toBe(true);
    vi.advanceTimersByTime(1);
    expect(r.restartSafety().restart_waits).toBe(false);
  });

  it("a program's turn is named from its taking in to its end, whatever the end", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-turns-"));
    const named: string[] = [];
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { claude-code: { enabled: true, binary: ${process.execPath} } }\n`).programs;
    const service = new ProgramService({
      config: () => config, store: new Store(":memory:"), root, env: () => ({ PATH: "/usr/bin", HOME: root }), home: root, record: () => undefined,
      underWay: (label) => (named.push(label), () => void named.push("ended")),
      spawn: (() => { throw new Error("nothing starts here"); }) as never,
    });
    expect(await service.turn({ requestId: "r1", surface: "claude-code", tools: ["none"], input: [{ role: "user", content: "a private word" }], files: [] })).toMatchObject({ ok: false });
    expect(named).toEqual(["program turn claude-code", "ended"]);
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });
});

describe.each(QUEUES)("a request taken from the bridge: %s", (queue) => {
  const words = { programs: "program request", seats: "seat request", video: "video request" }[queue];

  it("is named until it is answered", async () => {
    const q = await taken(queue);
    expect(q.lines).toEqual([words]);
    q.finish();
    await real(20);
    expect(q.lines).toEqual([]);
  });

  it("is answered node_lost at a stop, and its turn's own end writes nothing more", async () => {
    const q = await taken(queue);
    await q.leases.leave();
    expect(q.store.doc!.data).toMatchObject({ status: "error", error: { code: "node_lost" }, worker: "mini" });
    q.finish();
    await real(20);
    expect(q.store.answers).toHaveLength(1);
    expect(q.types()).toContain("bridge.node_lost_written");
    expect(q.types()).not.toContain("bridge.lease_lost");
  });

  it("whose answer is being written at a stop is waited for", async () => {
    const q = await taken(queue);
    q.store.delay.answer = 40;
    q.finish();
    await real(10);
    await q.leases.leave();
    expect(q.store.doc!.data["status"]).toBe("done");
    expect(q.store.answers).toHaveLength(1);
  });

  it("holds a stop no longer than its limit", async () => {
    const q = await taken(queue);
    q.store.get = () => new Promise(() => undefined);
    const began = Date.now();
    await q.leases.leave(50);
    expect(Date.now() - began).toBeLessThan(1_000);
    expect(LAST_ANSWERS_MS).toBe(3_000);
  });

  it("closed by its sender is left as it is at a stop", async () => {
    const q = await taken(queue);
    q.store.set({ status: "cancelled" });
    await q.leases.leave();
    expect(q.store.doc!.data["status"]).toBe("cancelled");
    expect(q.store.answers).toEqual([]);
  });

  it("is not taken once the stop has begun", async () => {
    const q = await taken(queue);
    await q.leases.leave();
    const doc = { path: PATH, data: { status: "open" }, updateTime: q.store.doc!.updateTime };
    expect(await q.leases.take(q.store as never, doc)).toEqual({ taken: null, lease: null });
  });
});

describe("a program request while a restart waits", () => {
  function poll(over: { only?: boolean; node?: string; shared?: boolean; data?: Record<string, unknown> } = {}) {
    const clock = { now: 1_000_000 };
    const state = { waits: true };
    const took: string[] = [];
    const record = () => undefined;
    const leases = new Leases({ node: over.node ?? "mini", record, now: () => clock.now, only: () => over.only ?? false, groupsShared: () => over.shared ?? false });
    const input = [{ role: "user", content: "hi" }];
    const doc = { path: PATH, updateTime: "u1", data: { status: "open", route: "seat", body: { site: "codex", input }, ...over.data } };
    const requests = new ProgramRequests({
      session: () => ({ store: { where: async () => (took.length ? [] : [doc]), patch: async () => (took.push("taken"), null) } as never, owner: "o" }),
      taking: () => true, surfaces: () => ["codex"], maxInFlight: () => 1, turn: async () => { throw new Error("not reached"); }, record, now: () => clock.now, leases,
      restartWaits: () => state.waits,
    });
    return { clock, state, took, poll: async () => (await requests.poll(), await real(1), took.length) };
  }
  const grouped = { body: { site: "codex", group: "g", input: [] } };

  it("is left for the other machine, for half a minute, and taken at once when the restart has given up", async () => {
    const q = poll();
    expect(await q.poll()).toBe(0);
    q.clock.now += LEFT_FOR_OTHER_MS - 1;
    expect(await q.poll()).toBe(0);
    q.clock.now += 1;
    expect(await q.poll()).toBe(1);
    const again = poll();
    expect(await again.poll()).toBe(0);
    again.state.waits = false;
    expect(await again.poll()).toBe(1);
  });

  it("is taken at once where no other machine may: it names this one, or is grouped and the groups aren't shared", async () => {
    expect(await poll({ data: { node: "mini" } }).poll()).toBe(1);
    expect(await poll({ data: grouped }).poll()).toBe(1);
    expect(await poll({ data: grouped, shared: true }).poll()).toBe(0);
  });

  it("stays open on an only computer until after the restart", async () => {
    const q = poll({ only: true });
    q.clock.now += 0;
    expect(await q.poll()).toBe(0);
    q.clock.now += 10 * LEFT_FOR_OTHER_MS;
    expect(await q.poll()).toBe(0);
  });
});

describe("a claimed request of a client's queue", () => {
  function machine(store: FakeRequestStore) {
    const lines: string[] = [];
    const lost: string[] = [];
    const ends: ((e: Envelope) => void)[] = [];
    const signals: AbortSignal[] = [];
    const worker = new GooglongWorker({
      store, logger: pino({ level: "silent" }), worker: "a", budgetMs: 60_000,
      handle: (_d, signal) => new Promise((end) => (ends.push(end), signals.push(signal))),
      onLost: (what, request) => void lost.push(`${what} ${request.id}`),
      underWay: (label) => (lines.push(label), () => void lines.splice(lines.indexOf(label), 1)),
    });
    worker.start();
    return { worker, lines, lost, ends, signals };
  }

  it("is named by its route until it is answered, and a route in odd words is not repeated", async () => {
    const store = new FakeRequestStore();
    const m = machine(store);
    store.add({ id: "r1", route: "home_job" });
    store.add({ id: "r2", route: "Tell nobody: 1234" });
    await real(5);
    expect(m.lines).toEqual(["queue request home_job", "queue request of another kind"]);
    for (const end of m.ends) end(success("google", { results: [] }));
    await real(5);
    expect(m.lines).toEqual([]);
    m.worker.stop();
  });

  it("is answered node_lost at a stop, its work ended, and nothing more is claimed or written", async () => {
    const store = new FakeRequestStore();
    const m = machine(store);
    store.add({ id: "r1", route: "seat" });
    await real(5);
    await m.worker.leave();
    expect(store.answerFor("r1")).toEqual(failure("node_lost", nodeLostWords("seat")));
    expect(m.signals[0]!.aborted).toBe(true);
    expect(m.lost).toEqual(["closed r1"]);
    m.ends[0]!(success("google", { results: [] }));
    store.add({ id: "r2", route: "seat" });
    await real(5);
    expect(store.finished).toHaveLength(1);
    expect(store.documents.get("r2")!.status).toBe("pending");
    m.worker.stop();
  });

  it("whose answer is being written at a stop is waited for", async () => {
    const store = new FakeRequestStore();
    const finish = store.finishIfOurs.bind(store);
    // The answer's write is the slow one: a second write would overtake it.
    let first = true;
    store.finishIfOurs = async (...args) => {
      if (first) (first = false), await real(30);
      return finish(...args);
    };
    const m = machine(store);
    store.add({ id: "r1", route: "search" });
    await real(5);
    m.ends[0]!(success("google", { results: [] }));
    await real(5);
    await m.worker.leave();
    expect(store.answerFor("r1")).toMatchObject({ ok: true });
    expect(m.lost).toEqual([]);
    m.worker.stop();
  });
});

it("the daemon tells them before it ends any turn, in both its shapes", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  const programs = readFileSync(new URL("../src/main-programs.ts", import.meta.url), "utf8");
  expect(main.indexOf("const told = Promise.allSettled([leases.leave(), consumers?.leave()]);")).toBeGreaterThan(0);
  for (const [text, told] of [[main, "await told;"], [programs, "await leases.leave();"]] as const) {
    expect(text.indexOf(told)).toBeGreaterThan(0);
    expect(text.indexOf(told)).toBeLessThan(text.indexOf("await programs.close();"));
  }
});
