/**
 * The bridge's seat requests that only onebrowser's own code may work (`driver: "code"`, contract proposals/gemini-by-code.md §3): how the field is read, who
 * takes one and when, a take that loses to its sender's withdrawal, one that is seen late, and what a `group` beside it does. A fake Firestore with real
 * preconditions and a stand-in for the runner: no site, no Chrome, no account.
 */
import { describe, expect, it } from "vitest";
import { seatCandidatesFrom, seatCheckFrom, seatRequestFrom } from "../src/api/seats.ts";
import { BrowseRunner } from "../src/browse/run.ts";
import { browseSchema } from "../src/config/schema.ts";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { Leases } from "../src/seats/bridge/lease.ts";
import { CODE_LATE_MS, openedLately, SeatRequests } from "../src/seats/bridge/requests.ts";
import type { SeatTurnRequest } from "../src/seats/turn.ts";

const T0 = Date.parse("2026-12-28T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const INPUT = [{ role: "user", content: "hello" }];
const BODY = { site: "gemini.google.com", mode: "chat", input: INPUT, driver: "code" };
const PATH = "users/o/bridge/v1/requests/r1";
const REFUSED = { status: "error", error: { code: "unavailable", detail: { kind: "code", sent: false } } };

/** One request on a fake store: every write has the document's update time to meet. */
class OneRequest {
  data: Record<string, unknown>;
  writes: Record<string, unknown>[] = [];
  looks = 0;
  #n = 1;
  /** Runs once the query has answered: another writer getting in before the take. */
  afterLook?: () => void;
  refuse?: () => Error;
  constructor(body: Record<string, unknown> = BODY, over: Record<string, unknown> = { openedAt: iso(T0 - 5_000) }) {
    this.data = { status: "open", route: "seat", body, ...over };
  }
  set(patch: Record<string, unknown>) {
    this.data = { ...this.data, ...patch };
    this.#n++;
  }
  async where(_parent: string, _collection: string, _field: string, value: unknown) {
    this.looks++;
    const found = this.data["status"] === value ? [{ path: PATH, data: { ...this.data }, updateTime: `u${this.#n}` }] : [];
    this.afterLook?.();
    return found;
  }
  async get(path: string) {
    return { path, data: { ...this.data }, updateTime: `u${this.#n}` };
  }
  async patch(path: string, data: Record<string, unknown>, options: { updateTime?: string } = {}) {
    if (path !== PATH) return { path, data, updateTime: "i" };
    this.writes.push(data);
    if (this.refuse) throw this.refuse();
    if (options.updateTime !== undefined && options.updateTime !== `u${this.#n}`) return null;
    this.set(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));
    return { path, data: this.data, updateTime: `u${this.#n}` };
  }
}

const ANSWER = { ok: true, turnId: 1, response: { text: "x", by: { site: "gemini.google.com", mode: "chat", modelLabel: null, names: null, effort: null, tools: [], label: "Hydrogen", driver: "code" }, artifacts: [], finish: "stop", reply: { chars: 1, fnv: 1 } }, input: { chars: 5, fnv: 1, rawDiffers: false }, trace: [] };
const NO = { ok: false, turnId: null, error: "unavailable", kind: "code", detail: "why", message: "Why.", sent: false, trace: [] };

function computer(store: OneRequest, node: string, over: { answer?: unknown; clock?: { now: number }; elsewhere?: boolean; busy?: () => boolean; chrome?: boolean } = {}) {
  const clock = over.clock ?? { now: T0 };
  const asked: SeatTurnRequest[] = [];
  const events: { type: string; msg: string }[] = [];
  const requests = new SeatRequests({
    session: () => ({ store: store as never, owner: "o" }),
    taking: () => true,
    chromeRunning: async () => over.chrome ?? true,
    ...(over.elsewhere ? { elsewhere: (site) => site === "gemini.google.com" } : {}),
    ...(over.busy ? { busy: over.busy } : {}),
    turn: (async (request: SeatTurnRequest) => (asked.push(request), over.answer ?? ANSWER)) as never,
    record: (event) => events.push(event),
    now: () => clock.now,
    setTimeout: () => ({}),
    sleep: async () => undefined,
    leases: new Leases({ node, record: (event) => events.push(event), now: () => clock.now }),
  });
  return { requests, asked, events };
}

describe("the field", () => {
  it("is read as it stands, on a turn and on a check, and is absent from a request without it", () => {
    expect(seatRequestFrom(BODY, T0)).toMatchObject({ driver: "code" });
    expect(seatCheckFrom({ check: { run: "abc" }, driver: "code" }, "bridge", T0)).toMatchObject({ driver: "code" });
    const { driver: _d, ...plain } = BODY;
    expect(seatRequestFrom(plain, T0)).not.toHaveProperty("driver");
  });

  it("is refused by name with any other value, and beside candidates", () => {
    for (const driver of ["claude", "", "CODE", true, null, 1]) {
      expect(seatRequestFrom({ ...BODY, driver }, T0), String(driver)).toBe('"driver" must be "code"');
      expect(seatCheckFrom({ check: { run: "abc" }, driver }, "bridge", T0)).toBe('"driver" must be "code"');
      expect(seatCandidatesFrom({ ...BODY, driver, candidates: [{ site: "gemini.google.com", sub: "google-ai-pro", model: "default" }] }, T0)).toBe('"driver" must be "code"');
    }
    const both = { ...BODY, candidates: [{ site: "gemini.google.com", sub: "google-ai-pro", model: "default" }] };
    for (const read of [seatCandidatesFrom(both, T0), seatRequestFrom(both, T0)]) expect(read).toBe('"driver": "code" goes with one "site", not with "candidates"');
  });
});

describe("who takes it", () => {
  it("the computer that holds the site alone, whether its code can work it or not; its answer is the runner's", async () => {
    for (const [answer, end] of [[ANSWER, { status: "done", response: { by: { driver: "code", label: "Hydrogen" } } }], [NO, REFUSED]] as const) {
      const store = new OneRequest();
      const other = computer(store, "box", { elsewhere: true });
      await other.requests.poll();
      expect(other.asked).toEqual([]);
      expect(store.writes).toEqual([]);
      const holder = computer(store, "mini", { answer });
      await holder.requests.poll();
      expect(holder.asked).toMatchObject([{ driver: "code", site: "gemini.google.com", fromBridge: true }]);
      expect(store.data).toMatchObject(end);
    }
  });

  it("with no computer that holds it nobody writes, however long it stands: its sender withdraws it", async () => {
    const clock = { now: T0 + 10 * 60_000 };
    const store = new OneRequest();
    for (const node of ["mini", "box"]) await computer(store, node, { elsewhere: true, clock }).requests.poll();
    await computer(store, "mini", { chrome: false, clock }).requests.poll();
    expect(store.writes).toEqual([]);
    expect(store.data["status"]).toBe("open");
  });

  it("is left untaken while the runner is busy, and one without the field is taken as before", async () => {
    let busy = true;
    const store = new OneRequest();
    const c = computer(store, "mini", { busy: () => busy });
    await c.requests.poll();
    expect(store.writes).toEqual([]);
    busy = false;
    await c.requests.poll();
    expect(store.data["status"]).toBe("done");
    const { driver: _d, ...plain } = BODY;
    // Opened long ago, and with a runner that is busy: neither matters to it.
    const old = new OneRequest(plain, {});
    const d = computer(old, "mini", { busy: () => true });
    await d.requests.poll();
    expect(d.asked).toHaveLength(1);
    expect(old.data["status"]).toBe("done");
  });

  it("writes nothing where its take loses to the withdrawal: on the update time, and where the rules refuse the write", async () => {
    const store = new OneRequest();
    store.afterLook = () => store.set({ status: "cancelled" });
    const c = computer(store, "mini");
    await c.requests.poll();
    expect(c.asked).toEqual([]);
    expect(store.data).not.toHaveProperty("startedAt");
    expect(store.data["status"]).toBe("cancelled");
    expect(store.writes.every((w) => w["status"] === "working")).toBe(true);
    expect(c.events.map((e) => e.type)).toEqual(["bridge.request_skipped"]);

    const ruled = new OneRequest();
    ruled.refuse = () => new BridgeError("firestore", 403, "PERMISSION_DENIED");
    const r = computer(ruled, "mini");
    await r.requests.poll();
    expect(r.asked).toEqual([]);
    expect(ruled.writes.every((w) => w["status"] === "working")).toBe(true);
    expect(ruled.data["status"]).toBe("open");
  });

  it("is worked by one of two that both look, and the other writes nothing", async () => {
    const store = new OneRequest();
    const [a, b] = [computer(store, "mini"), computer(store, "box")];
    await Promise.all([a.requests.poll(), b.requests.poll()]);
    expect(a.asked.length + b.asked.length).toBe(1);
    expect(store.writes.filter((w) => "finishedAt" in w)).toHaveLength(1);
  });
});

describe("the browser's queue", () => {
  it("is held while a job runs in it or waits for it, and free after", async () => {
    const browse = new BrowseRunner({ config: () => browseSchema.parse({ devices: ["0b5e0000-0000-4000-8000-00000000b001"], binary: "claude", effort: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-sonnet-5-5" }])) }), deps: { record: () => undefined, appendPacerHistory: () => undefined, noteBrowseDevice: () => undefined } });
    expect(browse.held).toBe(false);
    let end!: () => void;
    const job = browse.exclusive(() => new Promise<void>((done) => (end = done)));
    expect(browse.held).toBe(true);
    await new Promise((done) => setImmediate(done));
    expect(browse.held).toBe(true);
    end();
    await job;
    expect(browse.held).toBe(false);
  });
});

describe("one seen late", () => {
  it("is refused more than 60 s after it was opened, or where its time is missing or can't be read; never worked", async () => {
    const late: Record<string, unknown>[] = [{ openedAt: iso(T0 - CODE_LATE_MS - 1) }, { createdAt: iso(T0 - CODE_LATE_MS - 1) }, { openedAt: iso(T0 - 90_000), createdAt: iso(T0) }, {}, { openedAt: "soon", createdAt: iso(T0) }, { openedAt: 5 }];
    for (const over of late) {
      const store = new OneRequest(BODY, over);
      const c = computer(store, "mini");
      await c.requests.poll();
      expect(c.asked, JSON.stringify(over)).toEqual([]);
      expect(store.data).toMatchObject(REFUSED);
      expect((store.data["error"] as { message: string }).message).toContain("nothing was sent");
    }
  });

  it("is worked up to then, by when it was opened and not when it was made", async () => {
    for (const over of [{ openedAt: iso(T0 - CODE_LATE_MS) }, { openedAt: iso(T0 - 1_000), createdAt: iso(T0 - 600_000) }, { createdAt: iso(T0 - 30_000) }, { openedAt: iso(T0 + 3_000) }]) {
      const store = new OneRequest(BODY, over);
      await computer(store, "mini").requests.poll();
      expect(store.data["status"], JSON.stringify(over)).toBe("done");
    }
    expect(openedLately({ openedAt: null, createdAt: iso(T0) }, T0)).toBe(true);
  });
});

describe("a group beside it", () => {
  const grouped = { ...BODY, group: "council-1" };

  it("counts as on any web request that names one site today: it is not read, so the turn is the runner's and not placement's, with or without the field", async () => {
    const { driver: _d, ...plain } = grouped;
    for (const body of [grouped, plain]) {
      const store = new OneRequest(body);
      const c = computer(store, "mini");
      await c.requests.poll();
      expect(store.data["status"]).toBe("done");
      expect(c.asked).toHaveLength(1);
      for (const key of ["group", "candidates"]) expect(c.asked[0]).not.toHaveProperty(key);
    }
  });

  it("is left by a computer that leaves every grouped request to the mini, as without the field", async () => {
    const store = new OneRequest(grouped);
    const box = computer(store, "box");
    await box.requests.poll();
    expect(box.asked).toEqual([]);
    expect(store.writes).toEqual([]);
  });
});
