/**
 * Card KB1 (contract multi-node §14.1): a node back after a long absence checks its sign-ins before it is handed anything, and overdue visits come one by one.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import type { HoldState } from "../src/holds/document.ts";
import { Holds, TICK_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { AWAY_MS, RETRY_MS, Unchecked } from "../src/holds/unchecked.ts";
import { KeepaliveScheduler, LAPSE_SOON_MS, OVERDUE_GAP_MS, OVERDUE_MS } from "../src/keepalive/index.ts";
import { createLogger } from "../src/logging.ts";
import * as recipes from "../src/recipes/run.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, yaml } from "./helpers.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";

const BASE = new Date(2026, 11, 26, 12, 0, 0).getTime();
const HOUR = 3_600_000;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kb1-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

vi.mock("../src/recipes/run.ts", async (original) => ({ ...(await original<typeof import("../src/recipes/run.ts")>()) }));

describe("what a node has not checked since it came back", () => {
  let now: number;
  let candidates: string[];
  let rows: Record<string, { at: number | null; result: string | null }>;
  let blocked: Record<string, string>;
  let events: string[];
  const make = () =>
    new Unchecked({
      file: join(dir, "last-beat.json"),
      candidates: () => candidates,
      visited: (id) => rows[id] ?? { at: null, result: null },
      blocked: (id) => blocked[id] ?? null,
      record: (e) => void events.push(`${e.type} ${e.msg}`),
      now: () => now,
    });
  beforeEach(() => {
    now = BASE;
    candidates = ["wired", "newyorker"];
    rows = { wired: { at: BASE - 100 * HOUR, result: "ok" } };
    blocked = {};
    events = [];
  });

  it("a first start, a restart and an absence of 12 hours list nothing; a longer one lists every profile, over a restart too", () => {
    const first = make();
    expect(first.ids()).toEqual([]);
    first.beaten();
    now += AWAY_MS;
    const back = make();
    expect(back.ids()).toEqual([]);
    back.beaten();
    now += AWAY_MS + 1;
    expect(make().ids()).toEqual(["newyorker", "wired"]);
    now += 60_000;
    expect(make().ids()).toEqual(["newyorker", "wired"]);
    expect(events.filter((e) => e.startsWith("keepalive.back"))).toHaveLength(1);
  });

  it("a node that slept without a restart lists them in its first heartbeat after it", () => {
    const u = make();
    u.beaten();
    now += 3 * 24 * HOUR;
    expect(u.ids()).toEqual(["newyorker", "wired"]);
    u.beaten();
    expect(u.ids()).toEqual(["newyorker", "wired"]);
  });

  it("a file that cannot be read lists nothing and says so", () => {
    for (const text of ["{", "null", '{"at":"yesterday"}']) {
      events = [];
      writeFileSync(join(dir, "last-beat.json"), text);
      const u = make();
      expect(u.ids()).toEqual([]);
      expect(events[0]).toMatch(/^keepalive\.last_beat_unreadable/);
      u.beaten();
      now += AWAY_MS + 1;
      expect(u.ids()).toHaveLength(2);
    }
  });

  const away = () => {
    const u = make();
    u.beaten();
    now += 3 * 24 * HOUR;
    u.ids();
    return u;
  };

  it("an id leaves the list with a finished visit, signed in, signed out or not told; one the config dropped leaves too", () => {
    for (const result of ["ok", "login_required", "unknown"]) {
      rmSync(join(dir, "last-beat.json"), { force: true });
      const u = away();
      now += 1000;
      rows["wired"] = { at: now, result };
      expect(u.ids(), result).toEqual(["newyorker"]);
    }
    const u = away();
    candidates = ["wired"];
    expect(u.ids()).toEqual(["wired"]);
  });

  it("a visit that failed keeps it, is tried again after 30 minutes and then ever later, and is said once", () => {
    const u = away();
    expect(u.due("wired")).toBe(true);
    rows["wired"] = { at: (now += 1000), result: "error" };
    expect(u.due("wired")).toBe(false);
    now += RETRY_MS;
    expect(u.due("wired")).toBe(true);
    u.failed("wired", "no browser");
    now += RETRY_MS;
    expect(u.due("wired")).toBe(false);
    now += RETRY_MS;
    expect(u.due("wired")).toBe(true);
    expect(u.ids()).toContain("wired");
    expect(events.filter((e) => e.startsWith("keepalive.check_waits"))).toHaveLength(2);
  });

  it("one that cannot be visited stays, with its reason in one event and in the state; other profiles have no state", () => {
    const u = away();
    blocked["wired"] = "a wall is open here";
    for (let i = 0; i < 5; i++) expect(u.due("wired")).toBe(false);
    expect(events.filter((e) => e.startsWith("keepalive.check_waits"))).toEqual(["keepalive.check_waits wired: not checked since this node came back: a wall is open here"]);
    expect(u.state("wired")).toEqual({ why: "a wall is open here" });
    expect(u.state("newyorker")).toEqual({ why: null });
    expect(u.state("other")).toBeNull();
    expect(u.ids()).toContain("wired");
  });

  it("the file holds ids and times only, and is written at most every five minutes", () => {
    const u = make();
    u.beaten();
    const text = () => readFileSync(join(dir, "last-beat.json"), "utf8");
    const was = text();
    now += 60_000;
    u.beaten();
    expect(text()).toBe(was);
    now += 5 * 60_000;
    u.beaten();
    expect(text()).not.toBe(was);
    expect(existsSync(join(dir, "last-beat.json.next"))).toBe(false);
  });
});

describe("the holder waits for the check", () => {
  let fs: FakeFirestore;
  let out: boolean;
  let pauses: HoldState["pauses"];
  let events: string[];
  let box: Holds;
  const now = () => Date.now() - BASE;
  /** The mini's heartbeat, every 30 s. */
  const pass = async (ms: number, beat?: Record<string, unknown>) => {
    for (let left = ms; left > 0; left -= 1000) {
      if (beat && now() % 30_000 === 0) fs.setHeartbeat("owner", "mini", { lastSeen: new Date().toISOString(), signedOut: [], ...beat });
      await vi.advanceTimersByTimeAsync(1000);
    }
  };
  beforeEach(async () => {
    vi.useFakeTimers({ now: BASE });
    fs = new FakeFirestore();
    out = false;
    pauses = {};
    events = [];
    box = new Holds({
      node: "linuxbox",
      store: new HoldsStore(() => ({ store: fs.client("linuxbox"), owner: "owner" })),
      state: {
        snapshot: () => ({ counts: {}, pauses: structuredClone(pauses), breaker: null }) as unknown as HoldState,
        seed: () => undefined,
        minGapMs: () => 0,
        mergeStandby: () => undefined,
        siteProfile: (id) => id !== "job-x",
        signedOut: () => out,
        signedIn: () => !out,
        inUse: () => false,
        standbyUse: () => ({}),
      },
      identities: () => ["wired", "job-x"],
      prefer: () => ({ wired: "mini", "job-x": "mini" }),
      peers: () => ["mini"],
      record: (e) => void events.push(`${e.type} ${e.msg}`),
    });
    box.start();
    await pass(TICK_MS * 4);
    expect([box.held("wired"), box.held("job-x")]).toEqual([true, true]);
  });
  afterEach(() => box.stop());

  it("hands back nothing the returning node lists, however long; the job goes at once; then 60 s from leaving the list", async () => {
    await pass(30 * 60_000, { unchecked: ["wired", "job-x"] });
    expect([box.held("wired"), box.held("job-x")]).toEqual([true, false]);
    expect(events.filter((e) => e.startsWith("holds.handback_unchecked"))).toHaveLength(1);
    await pass(50_000, {});
    expect(box.held("wired")).toBe(true);
    await pass(90_000, {});
    expect(box.held("wired")).toBe(false);
  });

  it("an older build's heartbeat, without the field, gets it back as before", async () => {
    await pass(130_000, {});
    expect(box.held("wired")).toBe(false);
  });

  it("goes back all the same where this node is signed out of it, or has a wall open on it", async () => {
    pauses = { "wired:captcha": { kind: "captcha", until: null } } as never;
    await pass(130_000, { unchecked: ["wired"] });
    expect(box.held("wired")).toBe(false);
  });

  it("the same signed out here", async () => {
    out = true;
    await pass(130_000, { unchecked: ["wired"] });
    expect(box.held("wired")).toBe(false);
  });
});

describe("overdue visits, one by one", () => {
  const logger = createLogger({ level: "silent" });
  const ids = ["aa", "bb", "cc", "dd"];
  let registry: Registry;
  let scheduler: KeepaliveScheduler;
  const at = (ms: number) => vi.setSystemTime(BASE + ms);
  /** The profiles a tick set out to visit (no Chrome here: each says it could not start). */
  const visits = async () => {
    const before = registry.status().events.length;
    await scheduler.tick(Date.now());
    const all = registry.status().events;
    return all.slice(0, all.length - before).filter((e) => e.type === "keepalive.skipped").map((e) => e.profile);
  };
  const late = (id: string, ms: number) => registry.store.setKeepalive({ ...registry.store.keepalive(id), mode: "interval", next_at: new Date(Date.now() - ms).toISOString() });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: BASE });
    const base = baseConfig() as { profiles: object[] };
    const profiles = ids.map((id, i) => ({ id, class: "subs", enabled: true, cdp_port: 7750 + i, domains: [`${id}.example`], keepalive: { url: `https://${id}.example/`, every: "5d" } }));
    const config = parseConfig(yaml({ ...base, profiles: [...base.profiles, ...profiles] } as never));
    registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700 } as never);
    for (const p of registry.subsProfiles) registry.store.setKeepalive({ ...registry.store.keepalive(p.id), mode: "interval", next_at: new Date(BASE + 90 * 24 * HOUR).toISOString() });
    scheduler = new KeepaliveScheduler({ registry, logger, random: () => 0 });
  });

  it("the longest overdue first, three minutes apart, each once before any is tried again; one on time beside them", async () => {
    late("aa", 2 * HOUR);
    late("bb", 5 * HOUR);
    late("cc", 3 * HOUR);
    late("dd", 1000);
    expect((await visits()).sort()).toEqual(["bb", "dd"]);
    late("dd", -HOUR);
    at(60_000);
    expect(await visits()).toEqual([]);
    at(OVERDUE_GAP_MS);
    expect(await visits()).toEqual(["cc"]);
    at(2 * OVERDUE_GAP_MS);
    expect(await visits()).toEqual(["aa"]);
    at(3 * OVERDUE_GAP_MS);
    expect(await visits()).toEqual(["bb"]);
  });

  it("a refresh goes first, and one whose time does not move after its run lets the others have their turns", async () => {
    const run = vi.spyOn(recipes, "runRefresh").mockResolvedValue({ ok: false } as never);
    const pass = registry.profile("dd") as unknown as { refresh: unknown; keepalive: unknown };
    pass.refresh = { recipe: "pgcmls-nytimes", margin: "2h", margin_ms: 2 * HOUR, renews_here: true };
    late("dd", HOUR);
    late("aa", 5 * HOUR);
    late("bb", 4 * HOUR);
    const order: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      at(i * OVERDUE_GAP_MS);
      const calls = run.mock.calls.length;
      order.push(...(await visits()), ...(run.mock.calls.length > calls ? ["dd"] : []));
    }
    expect(order).toEqual(["dd", "aa", "bb", "dd"]);
    // One whose access runs out within the hour is not held up by the row.
    registry.store.setKeepalive({ ...registry.store.keepalive("dd"), expires_at: new Date(Date.now() + 30 * 60_000).toISOString() });
    const calls = run.mock.calls.length;
    await visits();
    expect(run.mock.calls.length).toBe(calls + 1);
  });

  it("ten minutes late is not overdue: those go as before, all in one round", async () => {
    for (const id of ids) late(id, OVERDUE_MS);
    expect(await visits()).toHaveLength(4);
  });

  it("a sign-in not checked is visited before its time, in the same one-by-one row, and one that cannot be visited holds nobody up", async () => {
    let now = BASE - 4 * 24 * HOUR;
    const blocked: Record<string, string> = { aa: "a wall is open here" };
    registry.unchecked = new Unchecked({ file: join(dir, "b.json"), candidates: () => ["aa", "bb", "cc"], visited: () => ({ at: null, result: null }), blocked: (id) => blocked[id] ?? null, record: () => undefined, now: () => now });
    registry.unchecked.beaten();
    now = BASE;
    expect(registry.unchecked.ids()).toEqual(["aa", "bb", "cc"]);
    expect(await visits()).toEqual(["bb"]);
    at((now = BASE + OVERDUE_GAP_MS) - BASE);
    expect(await visits()).toEqual(["cc"]);
    at((now = BASE + 2 * OVERDUE_GAP_MS) - BASE);
    expect(await visits()).toEqual([]);
    expect(registry.status().profiles.find((p) => p.id === "aa")!.keepalive!.check).toEqual({ why: "a wall is open here" });
    expect(registry.status().profiles.find((p) => p.id === "dd")!.keepalive).not.toHaveProperty("check");
  });

  it("the figures are the contract's", () => expect([OVERDUE_MS, OVERDUE_GAP_MS, LAPSE_SOON_MS, AWAY_MS]).toEqual([600_000, 180_000, 3_600_000, 43_200_000]));
});
