/**
 * Card HR1: the holds while the line is bad. Two nodes and one fake of the project's Firestore (the rule included), on a clock that runs: every call takes
 * 0.1 s, a call made while its node's line is cut hangs until its own time limit (or fails at once), and a write that hangs may still land later.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Holds, READ_EVERY_MS, TICK_MS } from "../src/holds/manager.ts";
import { HOLD_CALL_TIMEOUT_MS, HoldsStore, type HoldsFirestore } from "../src/holds/store.ts";
import { TAKEOVER_EXTRA_MS, type HoldState } from "../src/holds/document.ts";
import { BridgeFirestore } from "../src/seats/bridge/firestore.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";

const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const NAMES = Array.from({ length: 30 }, (_, i) => `id-${String(i).padStart(2, "0")}`);
const HOLD = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const BEAT = (node: string) => `users/owner/bridge/v1/nodes/${node}/status/heartbeat`;
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** What a node's line does to a call, by the path and whether it writes: answered, no answer until the limit, an error at once; or a write that lands (after `ms`) with no answer. */
type Line = (path: string, write: boolean) => "ok" | "hang" | "fail" | { lands: number };

interface Node {
  name: string;
  holds: Holds;
  line: { is: Line };
  events: Array<{ at: number; type: string; msg: string }>;
  calls: Array<{ at: number; path: string; write: boolean }>;
  /** The most calls out at once, for one hold document. */
  most: number;
}

let fs: FakeFirestore;

function makeNode(name: string, options: { names?: string[]; prefer?: string; gapMs?: number; peers?: string[] } = {}): Node {
  const names = options.names ?? NAMES;
  const node: Node = { name, holds: null as never, line: { is: () => "ok" }, events: [], calls: [], most: 0 };
  const client = fs.client(name);
  const out = new Map<string, number>();
  async function call<T>(path: string, write: boolean, timeoutMs: number | undefined, does: () => Promise<T>): Promise<T> {
    node.calls.push({ at: Date.now(), path, write });
    out.set(path, (out.get(path) ?? 0) + 1);
    if (write) node.most = Math.max(node.most, out.get(path)!);
    try {
      const how = node.line.is(path, write);
      if (how === "fail") throw new Error("unreachable");
      if (how !== "ok") {
        if (typeof how === "object") setTimeout(() => void does().catch(() => undefined), how.lands);
        await sleep(timeoutMs ?? 20_000);
        throw new Error("unreachable");
      }
      await sleep(50);
      const answer = await does();
      await sleep(50);
      return answer;
    } finally {
      out.set(path, out.get(path)! - 1);
    }
  }
  const store: HoldsFirestore = {
    get: (path, o) => call(path, false, o?.timeoutMs, () => client.get(path)),
    commit: (path, data, o) => call(path, true, o?.timeoutMs, () => client.commit(path, data, o)),
  };
  const state: HoldState = { counts: {}, pauses: {}, breaker: null } as unknown as HoldState;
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
    prefer: () => (options.prefer ? Object.fromEntries(names.map((n) => [n, options.prefer!])) : {}),
    peers: () => options.peers ?? ["mini", "linuxbox"].filter((n) => n !== name),
    record: (event) => node.events.push({ at: Date.now() - BASE, type: event.type, msg: event.msg }),
  });
  return node;
}

/** Lets `ms` pass, a second at a time, with `each` after every second. */
async function pass(ms: number, each: () => void = () => {}): Promise<void> {
  for (let left = ms; left > 0; left -= 1000) {
    await vi.advanceTimersByTimeAsync(Math.min(1000, left));
    each();
  }
}
const beats = (name: string) => fs.setHeartbeat("owner", name, { lastSeen: new Date().toISOString() });
const heldBy = (node: Node, names = NAMES) => names.filter((n) => node.holds.held(n)).length;
const lost = (node: Node) => node.events.filter((e) => e.type === "holds.lost");

beforeEach(() => {
  vi.useFakeTimers({ now: BASE });
  fs = new FakeFirestore();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("a cut in the line (card HR1)", () => {
  it("of 60 s, with all 30 identities held, loses none: calls that hang and calls that fail, wherever in the renewals' round it falls", async () => {
    for (const how of ["hang", "fail"] as const) {
      for (let phase = 0; phase < 45; phase += 4) {
        fs = new FakeFirestore();
        const node = makeNode("linuxbox");
        // Taken one after another over 45 s, so the renewals are spread over their round as they are on a machine.
        node.line.is = (path) => (Date.now() - BASE < 1500 * Number(path.slice(-2)) ? "fail" : "ok");
        node.holds.start();
        await pass(95_000 + phase * 1000);
        expect(heldBy(node)).toBe(30);
        node.line.is = () => how;
        let least = 30;
        await pass(60_000, () => void (least = Math.min(least, heldBy(node))));
        node.line.is = () => "ok";
        await pass(30_000, () => void (least = Math.min(least, heldBy(node))));
        node.holds.stop();
        expect(least, `${how}, phase ${phase}`).toBe(30);
        expect(lost(node), `${how}, phase ${phase}`).toEqual([]);
        expect(node.most).toBe(1);
      }
    }
  });

  it("on one identity's document alone costs that one: the other 29 are written as if nothing were wrong", async () => {
    const node = makeNode("linuxbox");
    node.holds.start();
    await pass(50_000);
    const from = fs.writes.length;
    node.line.is = (path) => (path === HOLD("id-07") ? "hang" : "ok");
    await pass(300_000);
    node.holds.stop();
    for (const name of NAMES.filter((n) => n !== "id-07")) {
      const times = fs.writes.slice(from).filter((w) => w.path === HOLD(name)).map((w) => w.at);
      expect(times.length, name).toBeGreaterThanOrEqual(6);
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!, name).toBeLessThanOrEqual(46_000);
    }
    expect(lost(node).map((e) => e.msg.split(":")[0])).toEqual(["id-07"]);
    expect(node.most).toBe(1);
  });
});

describe("a write whose answer never came (card HR1)", () => {
  const ONE = ["id-00"];

  it("a renewal that landed all the same: the next try finds this node's own name and goes on, no conflict, no 30 s", async () => {
    const node = makeNode("linuxbox", { names: ONE });
    node.holds.start();
    await pass(39_000);
    let cut = 1;
    node.line.is = (_path, write) => (write && cut-- > 0 ? { lands: 1000 } : "ok");
    await pass(80_000, () => expect(node.holds.usable("id-00")).toBe(true));
    const writes = fs.writes.map((w) => w.at - BASE);
    // The take, the renewal that landed unanswered (tried at 45 s at the latest), and the next, a tick after its limit.
    expect(writes[2]! - writes[1]!).toBeLessThanOrEqual(HOLD_CALL_TIMEOUT_MS + TICK_MS + 1000);
    expect(lost(node)).toEqual([]);
  });

  it("a takeover that landed all the same still owes the takeover's wait, and is known at the next tick", async () => {
    const mini = makeNode("mini", { names: ONE, gapMs: 20_000 });
    mini.holds.start();
    await pass(10_000);
    mini.holds.stop();
    const linuxbox = makeNode("linuxbox", { names: ONE, gapMs: 20_000 });
    let cut = 1;
    linuxbox.line.is = (_path, write) => (write && cut-- > 0 ? { lands: 500 } : "ok");
    linuxbox.holds.start();
    let known: number | null = null;
    let used: number | null = null;
    await pass(260_000, () => {
      if (known === null && linuxbox.holds.held("id-00")) known = Date.now();
      if (used === null && linuxbox.holds.usable("id-00")) used = Date.now();
    });
    const landed = fs.writes.find((w) => w.node === "linuxbox")!.at;
    expect(known! - landed).toBeLessThanOrEqual(HOLD_CALL_TIMEOUT_MS + TICK_MS + 2000);
    expect(known! - landed).toBeLessThan(READ_EVERY_MS);
    // From the end of the mini's hold: its gap and the 30 s, as for a take that was answered.
    const ended = fs.writes.filter((w) => w.node === "mini").at(-1)!.at + 115_000;
    expect(used! - ended).toBeGreaterThanOrEqual(20_000 + TAKEOVER_EXTRA_MS - 1000);
    expect(linuxbox.events.find((e) => e.type === "holds.taken")!.msg).toMatch(/from mini/);
  });

  it("a release after a renewal that landed unanswered still gives the hold up at once", async () => {
    const node = makeNode("linuxbox", { names: ONE });
    node.holds.start();
    await pass(39_000);
    let cut = 1;
    node.line.is = (_path, write) => (write && cut-- > 0 ? { lands: 500 } : "ok");
    await pass(10_000);
    node.holds.stop();
    const released = node.holds.release("id-00");
    await pass(12_000);
    await released;
    expect(Date.parse(String(fs.docs.get(HOLD("id-00"))!.data["holdUntil"]))).toBeLessThanOrEqual(BASE + 50_000);
  });
});

describe("two nodes (card HR1)", () => {
  it("never two usable holders at any second, with either line cut and writes landing late; and the hold is not left lying", async () => {
    const names = NAMES.slice(0, 6);
    // A fixed run of numbers, so a failure is the same failure again.
    let seed = 20261223;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 24; round++) {
      fs = new FakeFirestore();
      const prefer = round % 2 === 0 ? "mini" : undefined;
      const nodes = [makeNode("mini", { names, gapMs: 5_000, ...(prefer ? { prefer } : {}) }), makeNode("linuxbox", { names, gapMs: 5_000, ...(prefer ? { prefer } : {}) })];
      const cutUntil = new Map(nodes.map((n) => [n.name, 0]));
      let idle = 0;
      let both: string | null = null;
      const each = () => {
        for (const node of nodes) if (cutUntil.get(node.name)! <= Date.now() && (Date.now() - BASE) % 30_000 < 1000) beats(node.name);
        const users = names.map((name) => nodes.filter((n) => n.holds.usable(name)).length);
        if (users.some((n) => n > 1)) both ??= `round ${round}, second ${(Date.now() - BASE) / 1000}`;
        idle = users.some((n) => n === 0) ? idle + 1 : 0;
      };
      nodes.forEach((n) => beats(n.name));
      nodes[0]!.holds.start();
      await pass(1000 + random(4000), each);
      nodes[1]!.holds.start();
      await pass(60_000, each);
      for (let k = 0; k < 3; k++) {
        const node = nodes[random(2)]!;
        cutUntil.set(node.name, Date.now() + (20 + random(160)) * 1000);
        const late = random(3);
        node.line.is = (_path, write) => (cutUntil.get(node.name)! <= Date.now() ? "ok" : write && late > 0 ? { lands: late === 1 ? 2000 : 1000 * (10 + random(100)) } : random(2) ? "hang" : "fail");
        await pass((60 + random(150)) * 1000, each);
      }
      // Every line whole again: within four minutes each identity is some node's to use.
      cutUntil.forEach((_, name) => cutUntil.set(name, 0));
      await pass(240_000, each);
      nodes.forEach((n) => n.holds.stop());
      expect(both).toBeNull();
      expect(idle, `round ${round}`).toBe(0);
      expect(Math.max(...nodes.map((n) => n.most))).toBe(1);
      vi.clearAllTimers();
    }
  });

  it("a peer's heartbeat is read once a pass, whatever the number of identities: twice a minute by a standby of 30, not sixty times", async () => {
    beats("mini");
    const mini = makeNode("mini", { prefer: "mini" });
    const linuxbox = makeNode("linuxbox", { prefer: "mini" });
    mini.holds.start();
    await pass(2000);
    linuxbox.holds.start();
    await pass(60_000, () => beats("mini"));
    const from = Date.now();
    await pass(600_000, () => [beats("mini"), beats("linuxbox")]);
    const reads = (node: Node, path: string) => node.calls.filter((c) => !c.write && c.at >= from && c.path === path);
    // Ten minutes: a look every 30 s, and the names' look once a minute, in the same pass or its own.
    expect(reads(linuxbox, BEAT("mini")).length).toBeLessThanOrEqual(30);
    // The holder's read before its renewals: the 30 fall in one or two passes of each round of 40 to 45 s, and never twice in one pass.
    const times = reads(mini, BEAT("linuxbox")).map((c) => c.at);
    expect(times.length).toBeLessThanOrEqual(45);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(TICK_MS - 1000);
    mini.holds.stop();
    linuxbox.holds.stop();
  });
});

describe("the bridge's client under the holds (card HR1)", () => {
  const client = (answer: (init: RequestInit) => Promise<Response>) => new BridgeFirestore({ projectId: "p", region: "r", idToken: async () => "t", fetch: ((_url: string, init: RequestInit) => answer(init)) as typeof fetch });

  it("an answer that breaks off is no answer: neither `no such document` nor `another write got there first`", async () => {
    const broken = () => new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{"fields":')), c.error(new Error("cut"))) }), { status: 200 });
    const store = client(async () => broken());
    await expect(store.get("a/b")).rejects.toThrow("unreachable");
    await expect(store.commit("a/b", { x: 1 })).rejects.toThrow("unreachable");
    // One that is whole and says nothing readable stays what it was.
    await expect(client(async () => new Response("", { status: 200 })).delete("a/b")).resolves.toBe(true);
  });

  it("the holds' calls carry their own, shorter limit to the request", async () => {
    const limits: number[] = [];
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (limits.push(ms), new AbortController().signal));
    const store = new HoldsStore(() => ({ store: client(async () => new Response("{}", { status: 404 })), owner: "o" }));
    await store.read("anon");
    await store.heartbeat("mini");
    await store.write("anon", { holder: "mini", holdUntil: BASE }, { version: null }).catch(() => undefined);
    await client(async () => new Response("{}", { status: 404 })).get("a/b");
    spy.mockRestore();
    expect(limits).toEqual([HOLD_CALL_TIMEOUT_MS, HOLD_CALL_TIMEOUT_MS, HOLD_CALL_TIMEOUT_MS, 20_000]);
  });
});

describe("who the hold was taken from (card TS1, second round)", () => {
  it("T1: a node that takes a hold over from another knows who held it; one that takes a free hold, or its own again, knows no one", async () => {
    const mini = makeNode("mini", { names: ["id-00"] });
    mini.holds.start();
    await pass(10_000);
    expect(mini.holds.held("id-00")).toBe(true);
    expect(mini.holds.tookFrom("id-00")).toBeNull();
    mini.holds.stop();
    const linuxbox = makeNode("linuxbox", { names: ["id-00"] });
    linuxbox.holds.start();
    await pass(260_000);
    expect(linuxbox.holds.held("id-00")).toBe(true);
    expect(linuxbox.events.find((e) => e.type === "holds.taken")).toBeDefined();
    expect(linuxbox.holds.tookFrom("id-00")).toBe("mini");
    expect(linuxbox.holds.tookFrom("never-named")).toBeNull();
    linuxbox.holds.stop();
  });
});

