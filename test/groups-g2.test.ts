/**
 * Card G2 (contract proposals/multi-node.md section 13.2, 13.4): a placement group's rows on the shared store. Two nodes place seats of one group through
 * a fake of bloomwinnow's Firestore that refuses what its rule refuses (an ISO date, a client `updatedAt`, a rewritten or second row), so these also prove the
 * rule's shape. Nothing here touches a real service.
 */
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { baseOf, conflictIn, GROUP_MAX_ROWS, GroupsUnreachable, SharedGroups } from "../src/programs/groups.ts";
import { Placement, type PlacementDeps, type SurfaceState } from "../src/programs/placement.ts";
import type { Candidate, ProgramRequest, Surface, TurnResult } from "../src/programs/types.ts";
import { Leases } from "../src/seats/bridge/lease.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, yaml } from "./helpers.ts";
import { FakeGroupsFirestore } from "./helpers/fake-groups-firestore.ts";

const NOW = Date.parse("2026-12-22T16:00:00Z");
const HOUR = 3_600_000;
const INPUT = [{ role: "user" as const, content: "hello" }];
const cand = (site: Surface, sub: string, model?: string): Candidate => ({ site, sub, ...(model ? { model } : {}) });
const answer = (surface: Surface): TurnResult => ({ ok: true, text: "an answer", finish: "stop", by: { surface, model: null, effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: [], cleanup: () => undefined });
const HEALTHY: SurfaceState = { driver: { ok: true }, allowance: { out: false } };
const CATALOG = { models: [{ id: "claude-opus-5-5", efforts: ["low"] }, { id: "gpt-6-luna", efforts: ["low"] }, { id: "gemini-3-pro", efforts: ["low"] }], efforts: ["low"] };

const stores: Store[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});

/** One node: its own store and placement, over the shared fake. */
function node(fs: FakeGroupsFirestore, name: string, over: { on?: boolean; turn?: (r: ProgramRequest) => TurnResult | Promise<TurnResult>; now?: () => number; paired?: boolean } = {}) {
  const store = new Store(":memory:");
  stores.push(store);
  const events: { level: string; type: string; msg: string }[] = [];
  const asked: ProgramRequest[] = [];
  const now = over.now ?? (() => NOW);
  const groups = new SharedGroups({ session: () => (over.paired === false ? null : { store: fs.client(name), owner: "owner" }), node: name, now, sleep: async () => undefined });
  const deps: PlacementDeps = {
    on: () => true,
    state: () => HEALTHY,
    catalog: () => CATALOG,
    busy: () => false,
    turn: async (r) => (asked.push(r), (over.turn ?? ((x) => answer(x.surface)))(r)),
    store,
    groups: () => (over.on === false ? null : groups),
    record: (e) => events.push(e),
    now,
  };
  const placement = new Placement(deps);
  const place = (candidates: Candidate[], extra: Partial<ProgramRequest> = {}) => placement.place({ requestId: "r1", surface: candidates[0]!.site as Surface, candidates, tools: [], input: INPUT, files: [], group: "turn-1", ...extra });
  return { place, store, events, asked, groups };
}
const failed = (r: TurnResult) => {
  if (r.ok) throw new Error("expected a failure");
  return r;
};
const OPENAI = cand("codex", "openai", "gpt-6-luna");
const ANTHROPIC = cand("claude-code", "anthropic", "claude-opus-5-5");
const GOOGLE = cand("antigravity", "google", "gemini-3-pro");

describe("the shared group (card G2)", () => {
  it("never lets two nodes place seats of one group on one vendor, however they run together", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini");
    const box = node(fs, "linuxbox");
    // Three seats of one council turn, all listing the same candidates in the same order, placed at the same time by two nodes.
    const [a, b, c] = await Promise.all([mini.place([OPENAI, ANTHROPIC, GOOGLE], { requestId: "a" }), box.place([OPENAI, ANTHROPIC, GOOGLE], { requestId: "b" }), mini.place([OPENAI, ANTHROPIC, GOOGLE], { requestId: "c" })]);
    const surfaces = [a, b, c].map((r) => (r as { placement: { surface: string } }).placement.surface);
    expect(new Set(surfaces).size).toBe(3);
    const rows = Object.values(fs.rows("turn-1"));
    expect(rows.map((r: any) => r.vendor).sort()).toEqual(["anthropic", "google", "openai"]);
    expect(new Set(rows.map((r: any) => r.node))).toEqual(new Set(["mini", "linuxbox"]));
    // A fourth has nowhere to go: every candidate is in conflict, and it is told so as before.
    const d = failed(await box.place([OPENAI, ANTHROPIC, GOOGLE], { requestId: "d" }));
    expect(d).toMatchObject({ error: "unavailable", placement: { passedOver: [{ site: "codex", reason: "group_provider" }, { site: "claude-code", reason: "group_provider" }, { site: "antigravity", reason: "group_provider" }] } });
  });

  it("reads the group once per request and writes once for the pick: one read, one write", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini");
    await mini.place([OPENAI], { requestId: "a" });
    expect(fs.reads).toHaveLength(1);
    expect(fs.writes).toHaveLength(1);
    // The rule's shape: one row, written under a mask, with the transforms; the local table is still the record.
    expect(fs.writes[0]!.mask).toEqual(["rows.`a`", "last", "expireAt"]);
    expect(fs.rows("turn-1")["a"]).toMatchObject({ requestId: "a", vendor: "openai", plan: "openai", node: "mini" });
    expect(mini.store.placementGroup("turn-1")).toMatchObject([{ requestId: "a", vendor: "openai", plan: "openai" }]);
    // A second request after it reads again (one read per placement), claims on that snapshot.
    await mini.place([ANTHROPIC], { requestId: "b" });
    expect(fs.reads).toHaveLength(2);
    expect(fs.writes).toHaveLength(2);
  });

  it("passes a candidate over for `group_provider` on the rows read, where another node's row holds its vendor or its plan", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    fs.seed("turn-1", { x: { vendor: "openai", plan: "openai", node: "linuxbox", placedAt: NOW - HOUR } });
    const mini = node(fs, "mini");
    const out = await mini.place([OPENAI, cand("opencode", "nous", "gpt-6-luna"), ANTHROPIC], { requestId: "a" });
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude-code", passedOver: [{ site: "codex", reason: "group_provider" }, { site: "opencode", reason: "group_provider" }] } });
  });

  it("decides on the window by `placedAt`, not by a row's presence: a day-old row is not a conflict, a released one is not", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    fs.seed("turn-1", {
      old: { vendor: "openai", plan: "openai", node: "linuxbox", placedAt: NOW - 25 * HOUR },
      gone: { vendor: "anthropic", plan: "anthropic", node: "linuxbox", placedAt: NOW - HOUR, releasedAt: NOW - HOUR / 2 },
    });
    const mini = node(fs, "mini");
    expect(await mini.place([OPENAI], { requestId: "a" })).toMatchObject({ ok: true, placement: { surface: "codex", passedOver: [] } });
    expect(await mini.place([ANTHROPIC], { requestId: "b" })).toMatchObject({ ok: true, placement: { surface: "claude-code", passedOver: [] } });
  });

  it("re-reads and re-checks when another node's write lands first, and passes the candidate over if that write now conflicts", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini");
    // The other node's row for openai lands between this node's read and its write.
    fs.interfere = () => fs.seed("turn-1", { x: { vendor: "openai", plan: "openai", node: "linuxbox", placedAt: NOW } });
    const out = await mini.place([OPENAI, ANTHROPIC], { requestId: "a" });
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude-code", passedOver: [{ site: "codex", reason: "group_provider" }] } });
    expect(Object.keys(fs.rows("turn-1")).sort()).toEqual(["a", "x"]);
    // A write that loses to one that does not conflict retries and lands.
    const fs2 = new FakeGroupsFirestore(() => NOW);
    const other = node(fs2, "mini");
    fs2.interfere = () => fs2.seed("turn-1", { x: { vendor: "google", plan: "google", node: "linuxbox", placedAt: NOW } });
    expect(await other.place([OPENAI], { requestId: "a" })).toMatchObject({ ok: true, placement: { surface: "codex", passedOver: [] } });
    expect(Object.keys(fs2.rows("turn-1")).sort()).toEqual(["a", "x"]);
  });

  it("gives up after five lost tries, unavailable, with nothing placed", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini");
    let n = 0;
    const churn = () => {
      fs.seed("turn-1", { [`x${++n}`]: { vendor: "google", plan: `p${n}`, node: "linuxbox", placedAt: NOW } });
      fs.interfere = churn;
    };
    fs.interfere = churn;
    const out = failed(await mini.place([OPENAI], { requestId: "a" }));
    expect(out).toMatchObject({ error: "unavailable", kind: "unavailable", placement: { passedOver: [] } });
    expect(out.error === "unavailable" && out.detail).toMatch(/kept changing under 5 tries.*nothing was placed/);
    expect(mini.asked).toEqual([]);
    expect(mini.store.placementGroup("turn-1")).toEqual([]);
    expect(mini.events.filter((e) => e.type === "program.group_unreachable")).toHaveLength(1);
  });

  it("with the shared store unreachable, takes no candidate and falls back to no local rows; the event is said once a minute", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    let clock = NOW;
    const mini = node(fs, "mini", { now: () => clock });
    // A local row of another request that would conflict: it is not what decides, and not what is relied on.
    mini.store.placeInGroup({ group: "turn-1", requestId: "other", vendor: "openai", plan: "openai" }, new Date(NOW));
    fs.down.add("mini");
    const out = failed(await mini.place([ANTHROPIC], { requestId: "a" }));
    expect(out).toMatchObject({ error: "unavailable", kind: "unavailable", placement: { passedOver: [] } });
    expect(out.error === "unavailable" && out.detail).toMatch(/could not be checked on the shared store.*nothing was placed/);
    expect(mini.asked).toEqual([]);
    expect(mini.store.placementGroup("turn-1")).toHaveLength(1);
    await mini.place([ANTHROPIC], { requestId: "b" });
    expect(mini.events.filter((e) => e.type === "program.group_unreachable")).toHaveLength(1);
    clock += 61_000;
    await mini.place([ANTHROPIC], { requestId: "c" });
    expect(mini.events.filter((e) => e.type === "program.group_unreachable")).toHaveLength(2);
    expect(mini.events.find((e) => e.type === "program.group_unreachable")).toMatchObject({ level: "warn" });
  });

  it("an unpaired bridge is the same: unavailable, nothing placed, no local fallback", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini", { paired: false });
    expect(failed(await mini.place([OPENAI], { requestId: "a" }))).toMatchObject({ error: "unavailable" });
    expect(mini.asked).toEqual([]);
  });

  it("never reads the local rows to decide while shared: a local row that would conflict does not pass a candidate over", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini");
    mini.store.placeInGroup({ group: "turn-1", requestId: "other", vendor: "openai", plan: "openai" }, new Date(NOW));
    expect(await mini.place([OPENAI], { requestId: "a" })).toMatchObject({ ok: true, placement: { surface: "codex", passedOver: [] } });
  });

  it("releases the shared row when a candidate ends before an answer, and the request's second placement takes its next key", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini", { turn: (r) => (r.surface === "codex" ? ({ ok: false, error: "unavailable", kind: "allowance", detail: "out", trace: [], by: null } as TurnResult) : answer(r.surface)) });
    const out = await mini.place([OPENAI, ANTHROPIC], { requestId: "a" });
    expect(out).toMatchObject({ ok: true, placement: { surface: "claude-code", passedOver: [{ site: "codex", reason: "allowance" }] } });
    const rows = fs.rows("turn-1");
    expect(Object.keys(rows).sort()).toEqual(["a", "a~2"]);
    expect(rows["a"]).toMatchObject({ vendor: "openai" });
    expect(typeof rows["a"].releasedAt).toBe("string");
    expect(rows["a~2"]).toMatchObject({ requestId: "a~2", vendor: "anthropic" });
    expect(rows["a~2"].releasedAt).toBeUndefined();
    // The released openai is free for a sibling on the other node; the request's own second row is not a conflict to itself.
    const box = node(fs, "linuxbox");
    expect(await box.place([OPENAI], { requestId: "b" })).toMatchObject({ ok: true, placement: { surface: "codex" } });
  });

  it("releases the row when the turn throws, and a failed release is said once a minute and leaves the row to age out", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini", {
      turn: async () => {
        fs.writeDown.add("mini");
        throw new Error("boom");
      },
    });
    await expect(mini.place([OPENAI], { requestId: "a" })).rejects.toThrow("boom");
    expect(mini.events.filter((e) => e.type === "program.group_release_failed")).toHaveLength(1);
    expect(mini.events[0]).toMatchObject({ level: "warn" });
    expect(fs.rows("turn-1")["a"].releasedAt).toBeUndefined();
    // The local row was released all the same.
    expect(mini.store.placementGroup("turn-1")[0]!.releasedAt).not.toBeNull();
    // Healthy again: a throw releases it, once.
    fs.writeDown.clear();
    const again = node(fs, "linuxbox", { turn: async () => { throw new Error("boom"); } });
    await expect(again.place([ANTHROPIC], { requestId: "b" })).rejects.toThrow("boom");
    expect(typeof fs.rows("turn-1")["b"].releasedAt).toBe("string");
  });

  it("refuses a group already at 64 rows, unavailable, and the 64th row is the last one written", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const rows: Record<string, { vendor: string | null; plan: string; node: string; placedAt: number; releasedAt: number }> = {};
    for (let i = 0; i < GROUP_MAX_ROWS - 1; i++) rows[`r${i}`] = { vendor: "x", plan: `p${i}`, node: "linuxbox", placedAt: NOW - HOUR, releasedAt: NOW - HOUR / 2 };
    fs.seed("turn-1", rows);
    const mini = node(fs, "mini");
    expect(await mini.place([OPENAI], { requestId: "last" })).toMatchObject({ ok: true });
    expect(Object.keys(fs.rows("turn-1"))).toHaveLength(GROUP_MAX_ROWS);
    const out = failed(await mini.place([ANTHROPIC], { requestId: "one-more" }));
    expect(out.error === "unavailable" && out.detail).toMatch(/already holds 64 rows/);
  });

  it("is off with no shared store asked for: local rows decide and no group document is read or written", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const mini = node(fs, "mini", { on: false });
    mini.store.placeInGroup({ group: "turn-1", requestId: "other", vendor: "openai", plan: "openai" }, new Date(NOW));
    expect(await mini.place([OPENAI, ANTHROPIC], { requestId: "a" })).toMatchObject({ ok: true, placement: { surface: "claude-code", passedOver: [{ site: "codex", reason: "group_provider" }] } });
    expect(fs.reads).toEqual([]);
    expect(fs.writes).toEqual([]);
    // A request with no group never reads one either way.
    const on = node(fs, "mini");
    await on.place([OPENAI], { requestId: "z", group: undefined as never });
    expect(fs.reads).toEqual([]);
  });
});

describe("the rows (card G2)", () => {
  it("keys a later placement of one request `<id>~n` and reads it as the same request", () => {
    expect(baseOf("a~2")).toBe("a");
    expect(baseOf("a")).toBe("a");
    const rows = { "a~2": { key: "a~2", vendor: "openai", plan: "openai", node: "mini", placedAt: NOW, releasedAt: null } };
    expect(conflictIn(rows, "a", "openai", "openai", NOW - 24 * HOUR)).toBe(false);
    expect(conflictIn(rows, "b", "openai", "other-plan", NOW - 24 * HOUR)).toBe(true);
    expect(conflictIn(rows, "b", null, "other-plan", NOW - 24 * HOUR)).toBe(false);
    expect(conflictIn(rows, "b", null, "openai", NOW - 24 * HOUR)).toBe(true);
  });

  it("the fake refuses what the rule refuses: an ISO date, a client updatedAt, a rewritten row, a second row, a changed vendor", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const client = fs.client("mini");
    const path = "users/owner/bridge/v1/groups/g";
    const row = (over: Record<string, unknown> = {}) => ({ requestId: "a", vendor: "openai", plan: "openai", node: "mini", placedAt: new Date(NOW), ...over });
    const write = (data: Record<string, unknown>, mask: string[], over: Record<string, unknown> = {}) => client.commit(path, data, { mask, exists: false, serverTimestamps: ["updatedAt"], ...over });
    const expireAt = new Date(NOW + 24 * HOUR);
    await expect(write({ rows: { a: row({ placedAt: new Date(NOW).toISOString() }) }, last: "a", expireAt }, ["rows.`a`", "last", "expireAt"])).rejects.toThrow(/ISO string is refused/);
    await expect(write({ rows: { a: row() }, last: "a", expireAt, updatedAt: new Date(NOW) }, ["rows.`a`", "last", "expireAt"])).rejects.toThrow(/updatedAt is a server-time transform/);
    await expect(client.commit(path, { rows: { a: row() }, last: "a", expireAt }, { mask: ["rows.`a`", "last", "expireAt"], exists: false })).rejects.toThrow(/updatedAt/);
    await expect(write({ rows: { a: row({ node: "linuxbox" }) }, last: "a", expireAt }, ["rows.`a`", "last", "expireAt"])).rejects.toThrow(/writer/);
    await expect(write({ rows: { a: row(), b: row({ requestId: "b" }) }, last: "a", expireAt }, ["rows.`a`", "rows.`b`", "last", "expireAt"])).rejects.toThrow(/only the one row/);
    await expect(write({ rows: { a: row({ vendor: "x".repeat(41) }) }, last: "a", expireAt }, ["rows.`a`", "last", "expireAt"])).rejects.toThrow(/1-40/);
    await expect(write({ rows: { a: row() }, last: "a", expireAt: new Date(NOW + 26 * HOUR) }, ["rows.`a`", "last", "expireAt"])).rejects.toThrow(/25 h/);
    expect(await write({ rows: { a: row() }, last: "a", expireAt }, ["rows.`a`", "last", "expireAt"])).not.toBeNull();
    const version = fs.docs.get(path)!.updateTime;
    const again = { updateTime: version, exists: undefined as never };
    // A stored row is never rewritten, and its vendor never changes.
    await expect(client.commit(path, { rows: { a: row({ vendor: "google" }) }, last: "a" }, { mask: ["rows.`a`", "last"], updateTime: version, serverTimestamps: ["updatedAt"] })).rejects.toThrow(/never rewritten/);
    // A lost precondition is answered before any rule runs, so even a refused body is just null.
    expect(await client.commit(path, { rows: { a: row({ vendor: "google" }) }, last: "a" }, { mask: ["rows.`a`", "last"], updateTime: "stale", serverTimestamps: ["updatedAt"] })).toBeNull();
    void again;
  });

  it("its client carries other rows unchanged under the mask, and a release sets only releasedAt", async () => {
    const fs = new FakeGroupsFirestore(() => NOW);
    const groups = new SharedGroups({ session: () => ({ store: fs.client("mini"), owner: "owner" }), node: "mini", now: () => NOW, sleep: async () => undefined });
    fs.seed("g", { x: { vendor: "google", plan: "google", node: "linuxbox", placedAt: NOW - HOUR } });
    let snap = await groups.read("g");
    const got = await groups.claim("g", snap, { base: "a", vendor: "openai", plan: "openai" });
    if (!got.ok) throw new Error("claimed");
    expect(Object.keys(fs.rows("g")).sort()).toEqual(["a", "x"]);
    snap = await groups.release("g", got.snapshot, got.key);
    const stored = fs.rows("g");
    expect(stored["a"]).toMatchObject({ vendor: "openai", plan: "openai", node: "mini" });
    expect(typeof stored["a"].releasedAt).toBe("string");
    expect(stored["x"].releasedAt).toBeUndefined();
    // Released once: a second release is a no-op, and a missing row or document is a release already made.
    const writes = fs.writes.length;
    await groups.release("g", snap, "a");
    await groups.release("g", snap, "nope");
    expect(fs.writes).toHaveLength(writes);
    await expect(new SharedGroups({ session: () => null, node: "mini" }).read("g")).rejects.toBeInstanceOf(GroupsUnreachable);
  });
});

describe("the flag (card G2)", () => {
  it("lifts card G1's rule only while `holds.groups_shared` says so, and the mini takes grouped requests either way", () => {
    const grouped = { body: { group: "turn-1" } };
    let shared = false;
    const box = new Leases({ node: "linuxbox", record: () => undefined, groupsShared: () => shared });
    expect(box.mine(grouped)).toBe(false);
    shared = true;
    expect(box.mine(grouped)).toBe(true);
    expect(new Leases({ node: "linuxbox", record: () => undefined }).mine(grouped)).toBe(false);
    expect(new Leases({ node: "mini", record: () => undefined }).mine(grouped)).toBe(true);
    // A request that names another node is still not ours.
    expect(box.mine({ ...grouped, node: "mini" })).toBe(false);
  });

  it("is off by default and refused at load on a node with no `seats.bridge`", () => {
    const doc = (more: (d: any) => void) => {
      const d: any = baseConfig();
      more(d);
      return yaml(d);
    };
    expect(parseConfig(doc(() => undefined)).holds.groups_shared).toBe(false);
    const bridge = { project_id: "bloomwinnow", api_key: "AIzaXXXX-not-a-real-key-0123456789", storage_bucket: "bloomwinnow.appspot.com" };
    expect(parseConfig(doc((d) => { d.node = "mini"; d.holds = { groups_shared: true }; d.seats = { bridge }; })).holds.groups_shared).toBe(true);
    expect(() => parseConfig(doc((d) => { d.holds = { groups_shared: true }; }))).toThrow(/holds\.groups_shared.*needs seats\.bridge/);
  });
});
