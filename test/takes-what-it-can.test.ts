/**
 * Three computers and one list of open requests: each takes only what it can answer, no more than it runs at once while another has room, and one that is to
 * take last does. Where nobody can answer, the sender hears it at the first look, in the words of before. Stand-ins only: no program, no network, no account.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { answersOf, otherComputers, Others, OTHERS_KEPT_MS } from "../src/programs/others.ts";
import { LEFT_FOR_ABLE_MS, LEFT_FOR_OTHER_MS, ProgramRequests, TAKES_LAST_MS, type ProgramRequestDeps } from "../src/programs/requests.ts";
import { ProgramService, SIGNED_OUT_TRIED_AGAIN_MS } from "../src/programs/service.ts";
import { Leases } from "../src/seats/bridge/lease.ts";
import { POLL_IDLE_MS } from "../src/seats/bridge/index.ts";
import { Store } from "../src/store/index.ts";

const T0 = Date.parse("2026-12-27T15:00:00Z");
const settled = () => new Promise<void>((done) => setTimeout(done, 2));

/** The requests as the paired service keeps them, each with a version a write has to name. */
class Requests {
  readonly docs = new Map<string, { data: Record<string, unknown>; version: number }>();
  add(id: string, body: Record<string, unknown>, more: Record<string, unknown> = {}): void {
    this.docs.set(`users/o/bridge/v1/requests/${id}`, { data: { status: "open", route: "seat", body: { input: [{ role: "user", content: "hi" }], ...body }, ...more }, version: 1 });
  }
  /** A write of the sender's. */
  set(id: string, data: Record<string, unknown>): void {
    const d = this.docs.get(`users/o/bridge/v1/requests/${id}`)!;
    Object.assign(d.data, data);
    d.version++;
  }
  of(id: string): Record<string, unknown> {
    return this.docs.get(`users/o/bridge/v1/requests/${id}`)!.data;
  }
  async where(_parent: string, _collection: string, _field: string, value: unknown) {
    return [...this.docs].filter(([, d]) => d.data["status"] === value).map(([path, d]) => ({ path, data: { ...d.data }, updateTime: String(d.version) }));
  }
  async get(path: string) {
    const d = this.docs.get(path);
    return d ? { path, data: { ...d.data }, updateTime: String(d.version) } : null;
  }
  async patch(path: string, data: Record<string, unknown>, options: { updateTime?: string } = {}) {
    const d = this.docs.get(path)!;
    if (options.updateTime !== undefined && options.updateTime !== String(d.version)) return null;
    Object.assign(d.data, Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));
    d.version++;
    return { path, data: { ...d.data }, updateTime: String(d.version) };
  }
}

interface Computer {
  can: string[];
  skips: boolean;
  atOnce: number;
  last: boolean;
  taking: boolean;
  asleep: boolean;
  old: boolean;
  requests: ProgramRequests;
  /** It lends the service no tools (`programs.cloud_may_use_tools` isn't true). */
  answersOnly?: boolean;
  /** Its heartbeat as last written. */
  beat: Record<string, unknown> | null;
  reads: number;
  events: { type: string; msg: string }[];
  finish: () => Promise<void>;
}

/** The house: every computer with claude-code and codex switched on in its settings. `look(name)` is one look of that computer at the open requests. */
function house(names: readonly string[], settings: Record<string, Partial<Computer>> = {}) {
  const clock = { now: T0 };
  const store = new Requests();
  const all: Record<string, Computer> = {};
  for (const name of names) {
    const waiting: (() => void)[] = [];
    const c = { can: ["claude-code", "codex"], skips: true, atOnce: 2, last: false, taking: true, asleep: false, old: false, beat: null, reads: 0, events: [], ...settings[name] } as unknown as Computer;
    c.finish = async () => {
      for (const done of waiting.splice(0)) done();
      await settled();
    };
    const others = new Others({
      nodes: () => names.filter((other) => other !== name),
      heartbeat: async (other) => (c.reads++, all[other]!.beat),
      now: () => clock.now,
    });
    const deps: ProgramRequestDeps = {
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => c.taking,
      surfaces: () => ["claude-code", "codex"],
      answers: () => c.can,
      maySkipPermissions: () => c.skips,
      answersOnly: () => c.answersOnly === true,
      lentTools: ["web search"],
      atOnce: () => c.atOnce,
      maxInFlight: () => c.atOnce * 2,
      takesLast: () => c.last,
      others: () => others.list(),
      // What the service answers today for a program that isn't there or is signed out, else an answer once the test says so.
      turn: async (request) => {
        if (!c.can.includes(request.surface)) return { ok: false, error: "auth_required", detail: `${request.surface} is not signed in to its plan on this machine`, trace: [], by: null };
        await new Promise<void>((done) => waiting.push(done));
        return { ok: true, text: `from ${name}`, finish: "stop", by: { surface: request.surface, model: null } as never, usage: null as never, trace: [], artifacts: [], cleanup: () => undefined };
      },
      record: (event) => c.events.push(event),
      now: () => clock.now,
      setTimeout: () => ({}),
      leases: new Leases({ node: name, record: () => undefined, now: () => clock.now, groupsShared: () => true }),
    };
    c.requests = new ProgramRequests(deps);
    all[name] = c;
  }
  const beat = () => {
    for (const c of Object.values(all)) if (!c.asleep) c.beat = { lastSeen: new Date(clock.now).toISOString(), ...(c.old ? {} : c.requests.heartbeat()) };
  };
  beat();
  return {
    clock, store, all, beat,
    look: async (name: string) => {
      await all[name]!.requests.poll();
      await settled();
    },
    /** Time goes by with everybody awake still beating. */
    wait: (ms: number) => {
      clock.now += ms;
      beat();
    },
    by: (id: string) => ({ status: store.of(id)["status"], worker: store.of(id)["worker"] }),
  };
}
const THREE = ["mini", "desk", "laptop"] as const;

describe("a request this computer can't answer", () => {
  it("is left for one that can, which answers it", async () => {
    const h = house(THREE, { laptop: { can: [] }, mini: { can: ["codex"] } });
    h.store.add("r1", { site: "claude-code" });
    await h.look("laptop");
    await h.look("mini");
    expect(h.by("r1")).toEqual({ status: "open", worker: undefined });
    expect(h.all["laptop"]!.events).toEqual([{ level: "info", type: "bridge.request_left", msg: "a program request for claude-code is left for another computer that can answer it: its program isn't installed or signed in here" }]);
    await h.look("laptop");
    expect(h.all["laptop"]!.events).toHaveLength(1);
    await h.look("desk");
    await h.all["desk"]!.finish();
    expect(h.store.of("r1")).toMatchObject({ status: "done", worker: "desk", response: { text: "from desk" } });
  });

  it.each(THREE)("is answered at the first look, in the words of before, where none of the three can: %s looks first", async (first) => {
    const h = house(THREE, { mini: { can: [] }, desk: { can: ["codex"] }, laptop: { can: [] } });
    h.store.add("r1", { site: "claude-code" });
    await h.look(first);
    expect(h.store.of("r1")).toMatchObject({ status: "error", worker: first, error: { code: "auth_required", message: "claude-code is not signed in to its plan on this machine" } });
  });

  it("names tools, where this computer lends none: left for one that lends them, else refused at once by name", async () => {
    const h = house(THREE, { laptop: { answersOnly: true } });
    h.store.add("r1", { site: "claude-code", tools: ["shell"] });
    h.store.add("r2", { site: "claude-code", tools: ["web search"] });
    await h.look("laptop");
    expect(h.by("r1")).toEqual({ status: "open", worker: undefined });
    expect(h.by("r2")).toEqual({ status: "working", worker: "laptop" });
    await h.look("mini");
    expect(h.by("r1")).toEqual({ status: "working", worker: "mini" });
    const alone = house(THREE, { mini: { answersOnly: true }, desk: { answersOnly: true }, laptop: { answersOnly: true } });
    alone.store.add("r1", { site: "claude-code", tools: ["shell"] });
    await alone.look("desk");
    expect(alone.store.of("r1")).toMatchObject({ status: "error", worker: "desk", error: { code: "invalid", message: expect.stringContaining('"shell"') } });
  });

  it("is a level that skips a program's checks, too: left for one whose settings allow it, else refused at once in the same words", async () => {
    const h = house(THREE, { mini: { skips: false }, desk: { skips: true }, laptop: { skips: false } });
    h.store.add("r1", { site: "claude-code", permissions: "bypassPermissions" });
    await h.look("laptop");
    await h.look("mini");
    expect(h.by("r1").status).toBe("open");
    await h.look("desk");
    expect(h.by("r1")).toEqual({ status: "working", worker: "desk" });

    const none = house(THREE, { mini: { skips: false }, desk: { skips: false }, laptop: { skips: false } });
    none.store.add("r1", { site: "claude-code", permissions: "bypassPermissions" });
    await none.look("laptop");
    expect(none.store.of("r1")).toMatchObject({ status: "error", worker: "laptop", error: { code: "invalid" } });
    expect((none.store.of("r1")["error"] as { message: string }).message).toContain("programs.cloud_may_skip_permissions: true");
  });

  it("with several candidates is taken where one of them can be answered", async () => {
    const h = house(THREE, { laptop: { can: ["codex"] } });
    h.store.add("r1", { candidates: [{ site: "claude-code", sub: "a", model: "default" }, { site: "codex", sub: "b", model: "default" }] });
    await h.look("laptop");
    expect(h.by("r1").worker).toBe("laptop");
  });

  it("isn't left for one that is asleep, takes nothing, can't be read or is of an older build", async () => {
    for (const other of [{ asleep: true }, { taking: false }, { old: true }]) {
      const h = house(["desk", "laptop"], { laptop: { can: [] }, desk: other });
      h.store.add("r1", { site: "claude-code" });
      await h.look("laptop");
      expect(h.by("r1"), JSON.stringify(other)).toEqual({ status: "error", worker: "laptop" });
    }
  });

  it("waits while the one that can has no room, and is answered here once that one has had room for its time and still hasn't taken it", async () => {
    const h = house(["desk", "laptop"], { laptop: { can: [] }, desk: { atOnce: 1 } });
    h.store.add("r0", { site: "codex" });
    await h.look("desk");
    h.beat();
    h.store.add("r1", { site: "claude-code" });
    for (let i = 0; i < 10; i++) {
      await h.look("laptop");
      expect(h.by("r1").status).toBe("open");
      h.wait(60_000);
    }
    await h.all["desk"]!.finish();
    h.wait(OTHERS_KEPT_MS);
    await h.look("laptop");
    h.wait(LEFT_FOR_ABLE_MS - 1);
    await h.look("laptop");
    expect(h.by("r1").status).toBe("open");
    h.wait(1);
    await h.look("laptop");
    expect(h.by("r1")).toEqual({ status: "error", worker: "laptop" });
  });

  it.each(["expired", "cancelled"])("left while the ones that can are full ends when its sender ends it (%s), as before, and nothing of it is kept", async (ended) => {
    const h = house(["desk", "laptop"], { laptop: { can: [] }, desk: { atOnce: 1 } });
    h.store.add("r0", { site: "codex" });
    await h.look("desk");
    h.beat();
    h.store.add("r1", { site: "claude-code" });
    await h.look("laptop");
    h.wait(60_000);
    // The sender's own deadline: the paired service writes this on a request nobody has taken.
    h.store.set("r1", { status: ended, finishedAt: "the sender's" });
    await h.all["desk"]!.finish();
    h.wait(OTHERS_KEPT_MS);
    for (const name of ["laptop", "desk", "laptop"]) await h.look(name);
    expect(h.store.of("r1")).toMatchObject({ status: ended, finishedAt: "the sender's" });
    expect(h.by("r1").worker).toBe(undefined);
    expect(h.all["laptop"]!.requests.leaving()).toBe(0);
    expect(h.all["laptop"]!.events.filter((e) => e.type !== "bridge.request_left")).toEqual([]);
  });

  it("is still this one's where it names this computer, and where there is no other", async () => {
    const h = house(THREE, { laptop: { can: [] } });
    h.store.add("r1", { site: "claude-code" }, { node: "laptop" });
    await h.look("laptop");
    expect(h.by("r1")).toEqual({ status: "error", worker: "laptop" });
    const alone = house(["laptop"], { laptop: { can: [] } });
    alone.store.add("r1", { site: "claude-code" });
    await alone.look("laptop");
    expect(alone.by("r1")).toEqual({ status: "error", worker: "laptop" });
  });
});

describe("a computer with its hands full", () => {
  it("leaves the next request for one that has room, for its time only", async () => {
    const h = house(THREE, { laptop: { atOnce: 1 } });
    h.store.add("r1", { site: "claude-code" });
    h.store.add("r2", { site: "claude-code" });
    await h.look("laptop");
    expect([h.by("r1").worker, h.by("r2").status]).toEqual(["laptop", "open"]);
    h.wait(LEFT_FOR_OTHER_MS);
    await h.look("laptop");
    expect(h.by("r2").worker).toBe("laptop");
  });

  it("takes it as before, up to twice what it runs at once, where nobody has room", async () => {
    const h = house(["desk", "laptop"], { laptop: { atOnce: 1 }, desk: { atOnce: 1 } });
    h.store.add("r0", { site: "codex" });
    await h.look("desk");
    h.beat();
    for (const id of ["r1", "r2", "r3"]) h.store.add(id, { site: "claude-code" });
    await h.look("laptop");
    expect(["r1", "r2", "r3"].map((id) => h.by(id).worker)).toEqual(["laptop", "laptop", undefined]);
  });
});

describe("a computer that takes last", () => {
  it("lets the others come first, and takes the request when none has", async () => {
    const h = house(THREE, { laptop: { last: true } });
    h.store.add("r1", { site: "claude-code" });
    await h.look("laptop");
    h.wait(TAKES_LAST_MS - 1);
    await h.look("laptop");
    expect(h.by("r1").status).toBe("open");
    h.wait(1);
    await h.look("laptop");
    expect(h.by("r1").worker).toBe("laptop");
    // Its time covers one whole look of the others.
    expect(TAKES_LAST_MS).toBeGreaterThan(POLL_IDLE_MS);
  });

  it("takes it at once where the others are asleep, can't answer it or are full", async () => {
    for (const others of [{ asleep: true, beat: null }, { can: ["codex"] }, { atOnce: 0 }]) {
      const h = house(THREE, { laptop: { last: true }, mini: others, desk: others });
      h.store.add("r1", { site: "claude-code" });
      await h.look("laptop");
      expect(h.by("r1").worker, JSON.stringify(others)).toBe("laptop");
    }
  });
});

describe("what the computers say of themselves", () => {
  it("is asked for only when a request is about to be left, and then seldom", async () => {
    const h = house(THREE, { laptop: { can: ["codex"] } });
    h.store.add("r1", { site: "codex" });
    await h.look("laptop");
    expect(h.all["laptop"]!.reads).toBe(0);
    h.store.add("r2", { site: "claude-code" });
    await h.look("laptop");
    await h.look("laptop");
    expect(h.all["laptop"]!.reads).toBe(2);
    h.wait(OTHERS_KEPT_MS);
    await h.look("laptop");
    expect(h.all["laptop"]!.reads).toBe(4);
  });

  it("names programs, one yes or no, and a count; nothing while no request is taken", () => {
    const h = house(["laptop"], { laptop: { skips: false } });
    expect(h.all["laptop"]!.requests.heartbeat()).toEqual({ programRequests: { takes: ["claude-code", "codex"], skips: false, tools: true, room: 2 } });
    h.all["laptop"]!.taking = false;
    expect(h.all["laptop"]!.requests.heartbeat()).toEqual({});
  });

  it("is believed only in its own shape and while it is fresh", () => {
    const at = (more: Record<string, unknown>, age = 1_000) => answersOf({ lastSeen: new Date(T0 - age).toISOString(), ...more }, T0);
    expect(at({ programRequests: { takes: ["codex", 4], skips: "yes", room: -3 } })).toEqual({ takes: ["codex"], skips: false, tools: true, room: 0 });
    expect(at({ programRequests: { takes: ["codex"], skips: true, tools: false, room: 1 } })).toMatchObject({ tools: false });
    expect(at({ programRequests: { takes: ["codex"], skips: true, room: 1 } }, 90_000)).toBeNull();
    for (const said of [undefined, null, "all", { takes: "codex" }]) expect(at({ programRequests: said })).toBeNull();
    expect(answersOf(null, T0)).toBeNull();
  });

  it("comes from every computer the settings name, each once, and not from this one", () => {
    const config = parseConfig(`version: 1\nnode: desk\nholds: { peers: { mini: [], laptop: [] } }\nprograms:\n  enabled: true\n  surfaces: { codex: { parallel: 1, parallel_account: 4, parallel_peers: { mini: 2, attic: 1 } } }\n`);
    expect(otherComputers(config)).toEqual(["mini", "laptop", "attic"]);
  });
});

describe("whether a program counts", () => {
  it("does where it is there and isn't signed out; one without a look of its own is tried again after an hour", async () => {
    const root = mkdtempSync(join(tmpdir(), "takes-what-it-can-"));
    const clock = { now: T0 };
    const store = new Store(":memory:");
    const surfaces = `{ claude-code: { binary: ${process.execPath} }, codex: { binary: /no/such/program }, opencode: { enabled: true, binary: ${process.execPath} } }`;
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: ${surfaces}\n`).programs;
    const service = new ProgramService({
      config: () => config, store, root, env: () => ({ PATH: "/usr/bin", HOME: root }), home: root, record: () => undefined, now: () => clock.now,
      spawn: (() => { throw new Error("nothing starts here"); }) as never,
    });
    expect(service.answers()).toEqual(["claude-code", "opencode"]);
    const out = { allowanceOut: false, allowanceUntil: null, allowanceAt: null, signedOut: true };
    for (const surface of ["claude-code", "opencode"]) store.setProgramSurface({ surface, ...out }, new Date(T0));
    expect(service.answers()).toEqual([]);
    clock.now += SIGNED_OUT_TRIED_AGAIN_MS;
    expect(service.answers()).toEqual(["claude-code"]);
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });
});
