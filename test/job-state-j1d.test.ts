/**
 * Card J1d (contract proposals/multi-node.md sections 12.6, 13.4): a run-once job's control state on the shared store. A fake of bloomwinnow's Firestore
 * that refuses what the `jobs/{name}` rule refuses (a writer that does not hold `job-<name>` now, a client `updatedAt`, over 100 keys, a secret-named key,
 * a name over 28 characters) carries two nodes' services; the adapters are tried on real stores. Nothing here touches a real service.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { bmoretgifAdapter, feedsAdapter, pageAdapter } from "../src/holds/job-adapters.ts";
import { checkState, JOB_STATE_MAX_KEYS, JOB_WRITE_EVERY_MS, JobStates, type JobAdapter } from "../src/holds/job-state.ts";
import type { PageEntry } from "../src/front-page/pages.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { Store } from "../src/store/index.ts";
import type { HoldsFirestore } from "../src/holds/store.ts";
import type { FirestoreDocument } from "../src/seats/bridge/firestore.ts";
import { baseConfig, yaml } from "./helpers.ts";

const NOW = Date.parse("2026-12-22T17:00:00Z");

class RuleDenied extends Error {}
/** The jobs rule: the writer holds `job-<name>` now, `node` is the writer, `updatedAt` the server's time, at most 100 keys, no secret-named key, a name of 28 or fewer. */
class FakeJobsFirestore {
  readonly docs = new Map<string, { data: Record<string, any>; updateTime: string }>();
  readonly holders = new Map<string, string>();
  readonly down = new Set<string>();
  readonly writes: { node: string; name: string }[] = [];
  readonly reads: { node: string; name: string }[] = [];
  #v = 0;
  readonly now: () => number;
  constructor(now: () => number) {
    this.now = now;
  }
  client(node: string): HoldsFirestore {
    const self = this;
    return {
      async get(path: string): Promise<FirestoreDocument | null> {
        if (self.down.has(node)) throw new Error("unreachable");
        self.reads.push({ node, name: path.split("/").at(-1)! });
        const d = self.docs.get(path);
        return d ? { path, data: structuredClone(d.data), updateTime: d.updateTime } : null;
      },
      async commit(path, data, options = {}) {
        if (self.down.has(node)) throw new Error("unreachable");
        const name = path.split("/").at(-1)!;
        if (name.length > 28) throw new RuleDenied("name over 28");
        if (self.holders.get(`job-${name}`) !== node) throw new RuleDenied("the writer must hold job-<name> now");
        if (data["node"] !== node) throw new RuleDenied("node must be the writer");
        if ("updatedAt" in data || !options.serverTimestamps?.includes("updatedAt")) throw new RuleDenied("updatedAt is the server's time");
        if (options.mask || options.updateTime || options.exists !== undefined) throw new RuleDenied("a whole write, no precondition");
        const state = data["state"] as Record<string, unknown>;
        if (!state || typeof state !== "object" || Array.isArray(state)) throw new RuleDenied("state is a map");
        if (Object.keys(state).length > 100) throw new RuleDenied("over 100 keys");
        if (Object.keys(state).some((k) => /^(token|apiKey|password|cookie|refreshToken)$/i.test(k))) throw new RuleDenied("a secret-named key");
        const updateTime = `v${++self.#v}`;
        self.docs.set(path, { data: { node, state: JSON.parse(JSON.stringify(state)), updatedAt: new Date(self.now()).toISOString() }, updateTime });
        self.writes.push({ node, name });
        return { updateTime };
      },
    };
  }
}

/** A hold manager's answers: which identities this node governs and which it holds usably. */
function holds(governs: string[], usable: Set<string>, document: Set<string> = usable) {
  return { governs: (id: string) => governs.includes(id), usable: (id: string) => usable.has(id), holdsDocument: (id: string) => document.has(id) };
}

function adapter(name: string, over: Partial<JobAdapter> & { state?: () => Record<string, unknown> } = {}): JobAdapter & { imported: Record<string, unknown>[] } {
  const imported: Record<string, unknown>[] = [];
  return {
    name,
    staleAfterMs: () => 36 * 3_600_000,
    export: over.state ?? (() => ({ n: 1 })),
    import: over.import ?? ((state) => (imported.push(state), { applied: 2, words: "two marks" })),
    imported,
  };
}

function service(fs: FakeJobsFirestore, node: string, usable: Set<string>, adapters: JobAdapter[], clock: { now: number }, over: { enabled?: boolean; paired?: boolean; governs?: string[]; document?: Set<string> } = {}) {
  const events: { level: string; type: string; msg: string }[] = [];
  const s = new JobStates({
    node,
    session: () => (over.paired === false ? null : { store: fs.client(node), owner: "owner" }),
    holds: () => holds(over.governs ?? adapters.map((a) => `job-${a.name}`), usable, over.document),
    enabled: () => over.enabled ?? true,
    adapters: () => adapters,
    record: (e) => events.push(e),
    now: () => clock.now,
  });
  return { s, events };
}

describe("the job state service (card J1d)", () => {
  it("lets the holder write a changed state, at most once a minute, and nothing when it did not change; a standby neither reads nor writes", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-feeds", "mini");
    let n = 1;
    const feeds = adapter("feeds", { state: () => ({ n }) });
    const mini = service(fs, "mini", new Set(["job-feeds"]), [feeds], clock);
    const box = service(fs, "linuxbox", new Set(), [adapter("feeds")], clock);
    await mini.s.tick();
    await box.s.tick();
    expect(fs.writes).toEqual([{ node: "mini", name: "feeds" }]);
    expect(fs.docs.get("users/owner/bridge/v1/jobs/feeds")!.data).toMatchObject({ node: "mini", state: { n: 1 }, updatedAt: new Date(NOW).toISOString() });
    expect(fs.reads.filter((r) => r.node === "linuxbox")).toEqual([]);
    // Unchanged: nothing. Changed within a minute: nothing yet. Changed and a minute on: written.
    clock.now += 5_000;
    await mini.s.tick();
    n = 2;
    await mini.s.tick();
    expect(fs.writes).toHaveLength(1);
    clock.now += JOB_WRITE_EVERY_MS;
    await mini.s.tick();
    expect(fs.writes).toHaveLength(2);
    expect(fs.docs.get("users/owner/bridge/v1/jobs/feeds")!.data["state"]).toEqual({ n: 2 });
  });

  it("writes only while the hold document names this node: a solo node that is 'going on' before it has read the document writes nothing, then one write once it holds (J1e)", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    const usable = new Set(["job-feeds"]);
    const document = new Set<string>();
    const a = adapter("feeds", { state: () => ({ marks: 1 }) });
    const box = service(fs, "mini", usable, [a], clock, { document });
    // Governed and usable (R1b's going-on), the document has no holder yet: the rule would refuse, so nothing is sent.
    await box.s.tick();
    expect(fs.docs.size).toBe(0);
    expect(box.events.filter((e) => e.type === "job.state_unreachable")).toEqual([]);
    // Taken: the document names this node; the next tick writes once.
    fs.holders.set("job-feeds", "mini");
    document.add("job-feeds");
    clock.now += 5_000;
    await box.s.tick();
    expect(fs.docs.size).toBe(1);
    await box.s.tick();
    expect(fs.docs.size).toBe(1);
  });

  it("keeps a taking-over node's job gate shut until it has read the last holder's state once, then imports it and says so, and reads again only at the next term", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-feeds", "mini");
    const mini = service(fs, "mini", new Set(["job-feeds"]), [adapter("feeds", { state: () => ({ marks: ["a", "b"] }) })], clock);
    await mini.s.tick();
    // linuxbox takes the hold over: usable, but it has not read yet.
    fs.holders.set("job-feeds", "linuxbox");
    clock.now += 10_000;
    const usable = new Set(["job-feeds"]);
    const a = adapter("feeds");
    const box = service(fs, "linuxbox", usable, [a], clock);
    expect(box.s.pending("feeds")).toBe("job-feeds: reading the state the last holder left");
    await box.s.tick();
    expect(box.s.pending("feeds")).toBeNull();
    expect(a.imported).toEqual([{ marks: ["a", "b"] }]);
    expect(box.events.find((e) => e.type === "job.state_imported")).toMatchObject({ level: "info", msg: expect.stringContaining("read: 2 marks moved forward (two marks)") });
    await box.s.tick();
    expect(a.imported).toHaveLength(1);
    // The hold goes away and comes back: read again.
    usable.clear();
    await box.s.tick();
    expect(box.s.pending("feeds")).toBeNull();
    usable.add("job-feeds");
    expect(box.s.pending("feeds")).not.toBeNull();
    await box.s.tick();
    expect(a.imported).toHaveLength(2);
  });

  it("says a missing copy, a stale copy and an unreachable store aloud, and lets the job go on in each", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-feeds", "linuxbox");
    // Missing.
    const a = adapter("feeds");
    const box = service(fs, "linuxbox", new Set(["job-feeds"]), [a], clock);
    await box.s.tick();
    expect(box.events.map((e) => [e.level, e.type])).toEqual([["info", "job.state_missing"]]);
    expect(box.s.pending("feeds")).toBeNull();
    // Stale: a copy 40 h old is said, and what moves forward is still taken.
    fs.docs.set("users/owner/bridge/v1/jobs/front-page", { data: { node: "mini", state: { runs: {} }, updatedAt: new Date(NOW - 40 * 3_600_000).toISOString() }, updateTime: "v0" });
    fs.holders.set("job-front-page", "linuxbox");
    const b = adapter("front-page");
    const second = service(fs, "linuxbox", new Set(["job-front-page"]), [b], clock);
    await second.s.tick();
    expect(second.events.find((e) => e.type === "job.state_stale")).toMatchObject({ level: "warn", msg: expect.stringContaining("40 h old (more than 36 h)") });
    expect(b.imported).toHaveLength(1);
    // Unreachable: said once a minute, the job goes on.
    fs.down.add("linuxbox");
    const c = adapter("bmoretgif");
    fs.holders.set("job-bmoretgif", "linuxbox");
    const third = service(fs, "linuxbox", new Set(["job-bmoretgif"]), [c], clock);
    await third.s.tick();
    // The read and the write both fail; one line a minute says it.
    expect(third.events.map((e) => e.type)).toEqual(["job.state_unreachable"]);
    expect(third.events[0]!.level).toBe("warn");
    expect(third.s.pending("bmoretgif")).toBeNull();
    expect(c.imported).toEqual([]);
  });

  it("is off with the flag off, with no job-* identity governed here, and with the bridge unpaired (said), and never touches the store", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-feeds", "mini");
    const off = service(fs, "mini", new Set(["job-feeds"]), [adapter("feeds")], clock, { enabled: false });
    await off.s.tick();
    expect(off.s.pending("feeds")).toBeNull();
    const ungoverned = service(fs, "mini", new Set(), [adapter("feeds")], clock, { governs: ["anon"] });
    await ungoverned.s.tick();
    expect(ungoverned.s.pending("feeds")).toBeNull();
    const unpaired = service(fs, "mini", new Set(["job-feeds"]), [adapter("feeds")], clock, { paired: false });
    await unpaired.s.tick();
    expect(unpaired.events).toEqual([expect.objectContaining({ type: "job.state_unreachable", level: "warn" })]);
    expect(unpaired.s.pending("feeds")).toBeNull();
    expect(fs.reads).toEqual([]);
    expect(fs.writes).toEqual([]);
  });

  it("never writes what the rule refuses: a secret-named key, over a hundred keys, a name over 28 characters; and says so", async () => {
    expect(checkState({ token: 1 })).toMatch(/named like a secret/);
    expect(checkState(Object.fromEntries(Array.from({ length: JOB_STATE_MAX_KEYS + 1 }, (_, i) => [`k${i}`, i])))).toMatch(/101 top-level keys/);
    expect(checkState({ feeds: {}, runs: {} })).toBeNull();
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    for (const name of ["feeds", "front-page", "a".repeat(29)]) fs.holders.set(`job-${name}`, "mini");
    const bad = adapter("feeds", { state: () => ({ apiKey: "x" }) });
    const long = adapter("a".repeat(29));
    const s = service(fs, "mini", new Set(["job-feeds", `job-${"a".repeat(29)}`]), [bad, long], clock);
    await s.s.tick();
    expect(fs.writes).toEqual([]);
    expect(s.events.filter((e) => e.type === "job.state_unreachable").map((e) => e.msg)).toEqual([expect.stringContaining("a top-level key named like a secret (apiKey)")]);
    // The fake itself refuses a writer that does not hold the job, and a client updatedAt (so the service's write shape is the rule's).
    const direct = fs.client("linuxbox");
    await expect(direct.commit("users/owner/bridge/v1/jobs/feeds", { node: "linuxbox", state: {} }, { serverTimestamps: ["updatedAt"] })).rejects.toThrow(/must hold/);
    await expect(fs.client("mini").commit("users/owner/bridge/v1/jobs/feeds", { node: "mini", state: {}, updatedAt: new Date() }, { serverTimestamps: ["updatedAt"] })).rejects.toThrow(/server's time/);
  });

  it("says a failed write once a minute and tries it again", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-feeds", "mini");
    const mini = service(fs, "mini", new Set(["job-feeds"]), [adapter("feeds")], clock);
    await mini.s.tick();
    expect(fs.writes).toHaveLength(1);
    fs.holders.set("job-feeds", "elsewhere");
    let n = 5;
    const again = service(fs, "mini", new Set(["job-feeds"]), [adapter("feeds", { state: () => ({ n }) })], clock);
    await again.s.tick();
    expect(again.events.find((e) => e.type === "job.state_unreachable")).toMatchObject({ level: "warn", msg: expect.stringContaining("could not be written") });
    fs.holders.set("job-feeds", "mini");
    clock.now += JOB_WRITE_EVERY_MS + 1;
    await again.s.tick();
    expect(fs.docs.get("users/owner/bridge/v1/jobs/feeds")!.data["state"]).toEqual({ n: 5 });
    void n;
  });
});

describe("the adapters (card J1d)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "j1d-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const BLOCK = { hour: 5, timezone: "America/New_York", enabled: true, sources: [{ id: "alpha", label: "A", profile: "anon", url: "https://a.example.test/" }, { id: "bravo", label: "B", profile: "anon", url: "https://b.example.test/" }] } as unknown as FrontPageConfig;
  const entry: PageEntry = { id: "front", path: "/frontpage", label: "Front page", block: BLOCK };
  const AT = new Date("2026-12-22T17:00:00Z");

  function pageNode(store: Store) {
    const scheduled: string[] = [];
    const a = pageAdapter({ entry: () => entry, parts: () => ({ runner: { noteScheduled: (d: string) => scheduled.push(d) }, publisher: { publishedThrough: () => "2026-12-21" } }), store, now: () => AT })!;
    return { a, scheduled };
  }
  const ran = (store: Store, source: string, day: string, state: "ok" | "failed", at: string) => {
    const id = store.startFrontPageRun(source, day, at, "m");
    store.finishFrontPageRun(id, { state, reason: null, woke: false, finished_at: at });
  };

  it("front page: a take-over from another node asks for what that node made to be read from the published copy, and for its documents to be compared (card FI1)", () => {
    const told: string[] = [];
    const store = new Store(":memory:");
    const a = pageAdapter({
      entry: () => entry,
      parts: () => ({
        runner: { noteScheduled: () => {} },
        publisher: { publishedThrough: () => null, handedOver: () => void told.push("compare") },
        restorer: { again: () => void told.push("restore") },
      }),
      store,
      now: () => AT,
    })!;
    a.import({ runs: {}, publishedThrough: "2026-12-21" }, { node: "linuxbox", at: AT.toISOString() } as never);
    expect(told).toEqual(["restore", "compare"]);
  });

  it("front page: exports today's and yesterday's last run of each source and the day published through, and a taking-over node writes `skipped` rows for the ones it lacks, so today is not made again", () => {
    const mini = new Store(":memory:");
    ran(mini, "alpha", "2026-12-22", "ok", "2026-12-22T10:05:00.000Z");
    ran(mini, "bravo", "2026-12-22", "failed", "2026-12-22T10:06:00.000Z");
    ran(mini, "alpha", "2026-12-21", "ok", "2026-12-21T10:05:00.000Z");
    ran(mini, "alpha", "2026-12-18", "ok", "2026-12-18T10:05:00.000Z");
    const exported = pageNode(mini).a.export();
    expect(exported).toEqual({
      runs: { "2026-12-22": { alpha: { s: "ok", at: "2026-12-22T10:05:00.000Z" }, bravo: { s: "failed", at: "2026-12-22T10:06:00.000Z" } }, "2026-12-21": { alpha: { s: "ok", at: "2026-12-21T10:05:00.000Z" } } },
      publishedThrough: "2026-12-21",
    });
    expect(JSON.stringify(exported)).not.toMatch(/https?:|example/);

    const box = new Store(":memory:");
    expect(box.frontPageAttempted("2026-12-22")).toBe(false);
    // A run of its own already stands: forward only, it is not touched.
    ran(box, "bravo", "2026-12-22", "ok", "2026-12-22T11:00:00.000Z");
    const { a, scheduled } = pageNode(box);
    const taken = a.import(exported, { node: "mini", updatedAt: AT.getTime() });
    expect(taken.applied).toBe(2);
    expect(box.latestFrontPageRun("alpha", "2026-12-22")).toMatchObject({ state: "skipped", reason: "ran on mini: ok at 2026-12-22T10:05:00.000Z" });
    expect(box.latestFrontPageRun("bravo", "2026-12-22")).toMatchObject({ state: "ok" });
    expect(box.latestFrontPageRun("alpha", "2026-12-21")).toMatchObject({ state: "skipped" });
    expect(box.frontPageAttempted("2026-12-22", ["alpha", "bravo"])).toBe(true);
    expect(scheduled).toEqual(["2026-12-22"]);
    // Read again: nothing more to take.
    expect(a.import(exported, { node: "mini", updatedAt: AT.getTime() }).applied).toBe(0);
    mini.close();
    box.close();
  });

  it("feeds: keys by a hash of the address (no address in the state), and takes a later poll, never an earlier one", () => {
    const file = join(dir, "s.db");
    const store = new Store(file);
    const raw = new DatabaseSync(file);
    raw.prepare("INSERT INTO feed_poll_state (feed_url, profile, last_at, last_status, etag, next_at, consecutive_failures) VALUES (?, 'p', ?, 200, 'e1', ?, 0)").run("https://feeds.example.test/a.xml", "2026-12-22T09:00:00.000Z", "2026-12-22T17:00:00.000Z");
    raw.prepare("INSERT INTO feed_poll_state (feed_url, profile, last_at, next_at) VALUES (?, 'p', ?, ?)").run("https://feeds.example.test/b.xml", "2026-12-22T07:00:00.000Z", "2026-12-22T10:00:00.000Z");
    const config = () => ({ profiles: [] }) as never;
    const a = feedsAdapter({ store, config });
    const state = a.export() as { feeds: Record<string, any> };
    expect(Object.keys(state.feeds)).toHaveLength(2);
    expect(JSON.stringify(state)).not.toContain("example.test");
    expect(a.staleAfterMs()).toBe(48 * 3_600_000);

    const other = join(dir, "t.db");
    const box = new Store(other);
    const rawBox = new DatabaseSync(other);
    rawBox.prepare("INSERT INTO feed_poll_state (feed_url, profile, last_at, next_at) VALUES (?, 'p', ?, ?)").run("https://feeds.example.test/a.xml", "2026-12-22T08:00:00.000Z", "2026-12-22T12:00:00.000Z");
    rawBox.prepare("INSERT INTO feed_poll_state (feed_url, profile, last_at, next_at) VALUES (?, 'p', ?, ?)").run("https://feeds.example.test/b.xml", "2026-12-22T16:00:00.000Z", "2026-12-23T01:00:00.000Z");
    const mine = feedsAdapter({ store: box, config });
    expect(mine.import(state, { node: "mini", updatedAt: NOW }).applied).toBe(1);
    const rows = Object.fromEntries(box.feedPollRows().map((r) => [r.feed_url, r]));
    expect(rows["https://feeds.example.test/a.xml"]).toMatchObject({ last_at: "2026-12-22T09:00:00.000Z", etag: "e1", next_at: "2026-12-22T17:00:00.000Z", last_status: 200 });
    // b was polled later here than the copy says: untouched.
    expect(rows["https://feeds.example.test/b.xml"]).toMatchObject({ last_at: "2026-12-22T16:00:00.000Z", next_at: "2026-12-23T01:00:00.000Z" });
    raw.close();
    rawBox.close();
    store.close();
    box.close();
  });

  it("bmoreTGIF: exports its source settings and last run (no address), imports the settings when the copy is a later save, and never a run", () => {
    const mini = new Store(":memory:");
    mini.saveBmoretgifSources({ order: ["cal", "beat"], enabled: new Map([["cal", true], ["beat", false]]), starred: ["cal"] }, "operator:page", new Date("2026-12-22T09:00:00Z"));
    const id = mini.startBmoretgifRun("2026-12-25", "make", new Date("2026-12-22T09:30:00.000Z"), "manager");
    mini.finishBmoretgifRun(id, { state: "ok", docUrl: "https://docs.example.test/private" }, new Date("2026-12-22T09:50:00.000Z"));
    const exported = bmoretgifAdapter({ store: mini }).export();
    expect(exported).toMatchObject({ sources: { order: ["cal", "beat"], enabled: { cal: true, beat: false }, starred: ["cal"], savedAt: "2026-12-22T09:00:00.000Z", savedBy: "operator:page" }, run: { friday: "2026-12-25", state: "ok" } });
    expect(JSON.stringify(exported)).not.toContain("example.test");

    const box = new Store(":memory:");
    const a = bmoretgifAdapter({ store: box });
    expect(a.import(exported, { node: "mini", updatedAt: NOW }).applied).toBe(1);
    expect(box.bmoretgifSourceOrder()).toEqual(["cal", "beat"]);
    expect(box.bmoretgifSourceEnabled().get("beat")).toBe(false);
    expect(box.bmoretgifSourceStarred()).toEqual(["cal"]);
    expect(box.bmoretgifSourcesSaved()).toEqual({ at: "2026-12-22T09:00:00.000Z", by: "operator:page" });
    expect(box.latestBmoretgifRun()).toBeNull();
    // A later save here is not rewound.
    box.saveBmoretgifSources({ order: ["beat"] }, "operator:twin", new Date("2026-12-22T12:00:00Z"));
    expect(a.import(exported, { node: "mini", updatedAt: NOW }).applied).toBe(0);
    expect(box.bmoretgifSourceOrder()).toEqual(["beat"]);
    mini.close();
    box.close();
  });
});

describe("the flag (card J1d)", () => {
  const doc = (more: (d: any) => void) => {
    const d: any = baseConfig();
    more(d);
    return yaml(d);
  };
  it("is off by default and refused at load on a node with no `seats.bridge`", () => {
    expect(parseConfig(doc(() => undefined)).holds.jobs_state).toBe(false);
    const bridge = { project_id: "bloomwinnow", api_key: "AIzaXXXX-not-a-real-key-0123456789", storage_bucket: "bloomwinnow.appspot.com" };
    expect(parseConfig(doc((d) => { d.node = "mini"; d.holds = { jobs_state: true }; d.seats = { bridge }; })).holds.jobs_state).toBe(true);
    expect(() => parseConfig(doc((d) => { d.holds = { jobs_state: true }; }))).toThrow(/holds\.jobs_state.*needs seats\.bridge/);
  });
});

describe("the page jobs' state, second round of card TS1", () => {
  const PATH = "users/owner/bridge/v1/jobs/front-page";
  const MIN = 60_000;

  it("G1: a page that goes on unread after its five minutes does what needs no state, once: the restore asked again, the publish compared again; before the five minutes, and when the read came, nothing", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-front-page", "linuxbox");
    fs.down.add("linuxbox");
    const calls: string[] = [];
    const store = new Store(":memory:");
    const entry: PageEntry = { id: "front", path: "/frontpage", label: "Front page", block: { hour: 5, timezone: "America/New_York", enabled: true, sources: [] } as unknown as FrontPageConfig };
    const a = pageAdapter({
      entry: () => entry,
      parts: () => ({ runner: { noteScheduled: () => {} }, publisher: { publishedThrough: () => null, handedOver: () => void calls.push("handedOver") }, restorer: { again: () => void calls.push("again") } }),
      store,
      now: () => new Date(clock.now),
    })!;
    const box = service(fs, "linuxbox", new Set(["job-front-page"]), [a], clock);
    await box.s.tick();
    expect(box.s.pending("front-page", 5 * MIN)).toMatch(/reading the state/);
    expect(calls).toEqual([]);
    clock.now += 6 * MIN;
    await box.s.tick();
    expect(box.s.pending("front-page", 5 * MIN)).toBeNull();
    expect(calls).toEqual(["again", "handedOver"]);
    // once: asking again, and more ticks, do nothing more
    expect(box.s.pending("front-page", 5 * MIN)).toBeNull();
    clock.now += MIN;
    await box.s.tick();
    expect(calls).toEqual(["again", "handedOver"]);
  });

  it("G1b: a read that comes in time does not go on unread: the import does the same, once, and goesOn is not called", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-front-page", "linuxbox");
    fs.docs.set(PATH, { data: { node: "mini", state: { runs: {} }, updatedAt: new Date(NOW).toISOString() }, updateTime: "v0" });
    let goes = 0;
    const a = { ...adapter("front-page"), mustRead: true, goesOnAfterMs: 5 * MIN, goesOn: () => void goes++ };
    const box = service(fs, "linuxbox", new Set(["job-front-page"]), [a], clock);
    await box.s.tick();
    clock.now += 10 * MIN;
    await box.s.tick();
    expect(box.s.pending("front-page", 5 * MIN)).toBeNull();
    expect(goes).toBe(0);
  });

  it("G1c: a goesOn that throws changes nothing: the page goes on, and it is not asked again", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-front-page", "linuxbox");
    fs.down.add("linuxbox");
    let goes = 0;
    const a = { ...adapter("front-page"), mustRead: true, goesOnAfterMs: 5 * MIN, goesOn: () => { goes++; throw new Error("x"); } };
    const box = service(fs, "linuxbox", new Set(["job-front-page"]), [a], clock);
    await box.s.tick();
    clock.now += 6 * MIN;
    await box.s.tick();
    expect(box.s.pending("front-page", 5 * MIN)).toBeNull();
    expect(box.s.pending("front-page", 5 * MIN)).toBeNull();
    expect(goes).toBe(1);
  });

  it("G2: a document that is there and holds no state counts as an absent one for a page job, said once; the node goes on and its next write heals it", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-front-page", "linuxbox");
    for (const [i, bad] of [{}, { state: "text" }, { state: [] }, { state: null }].entries()) {
      fs.docs.set(PATH, { data: { node: "mini", ...bad, updatedAt: new Date(NOW).toISOString() }, updateTime: `v${i}` });
      const a = { ...adapter("front-page", { state: () => ({ runs: { d: 1 } }) }), mustRead: true, healsEmpty: true };
      const box = service(fs, "linuxbox", new Set(["job-front-page"]), [a], clock);
      await box.s.tick();
      await box.s.tick();
      expect(box.events.filter((e) => e.type === "job.state_empty"), JSON.stringify(bad)).toHaveLength(1);
      expect(box.s.pending("front-page", 5 * MIN)).toBeNull();
      expect(a.imported).toEqual([]);
      clock.now += 2 * JOB_WRITE_EVERY_MS;
      await box.s.tick();
      expect(fs.docs.get(PATH)!.data).toMatchObject({ node: "linuxbox", state: { runs: { d: 1 } } });
    }
  });

  it("G2b: an empty document is still waited for by a job that is not a page job (mustRead alone), as before", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-front-page", "linuxbox");
    fs.docs.set(PATH, { data: { node: "mini", updatedAt: new Date(NOW).toISOString() }, updateTime: "v0" });
    const a = { ...adapter("front-page"), mustRead: true };
    const box = service(fs, "linuxbox", new Set(["job-front-page"]), [a], clock);
    const before = fs.writes.length;
    await box.s.tick();
    clock.now += 2 * JOB_WRITE_EVERY_MS;
    await box.s.tick();
    expect(fs.writes.length).toBe(before);
    expect(box.events.some((e) => e.type === "job.state_empty")).toBe(false);
  });

  it("G3: a state of a version this build does not know (a number `v`, in the document or in the state) is not read and not written over, for a page job", async () => {
    for (const data of [{ node: "mini", v: 2, state: { runs: {} } }, { node: "mini", state: { v: 2, runs: {} } }]) {
      const clock = { now: NOW };
      const fs = new FakeJobsFirestore(() => clock.now);
      fs.holders.set("job-front-page", "linuxbox");
      fs.docs.set(PATH, { data: { ...data, updatedAt: new Date(NOW).toISOString() }, updateTime: "v0" });
      const a = { ...adapter("front-page", { state: () => ({ runs: { d: 1 } }) }), mustRead: true, healsEmpty: true };
      const box = service(fs, "linuxbox", new Set(["job-front-page"]), [a], clock);
      await box.s.tick();
      clock.now += 2 * JOB_WRITE_EVERY_MS;
      await box.s.tick();
      expect(a.imported).toEqual([]);
      expect(fs.writes).toEqual([]);
      expect(fs.docs.get(PATH)!.data["node"]).toBe("mini");
    }
  });

  it("G4: the import is told who held the job before this node took it (the hold manager's answer), and null where that is not known", async () => {
    for (const [last, want] of [["linuxbox", "linuxbox"], [null, null]] as const) {
      const clock = { now: NOW };
      const fs = new FakeJobsFirestore(() => clock.now);
      fs.holders.set("job-front-page", "mini");
      fs.docs.set(PATH, { data: { node: "mini", state: { runs: {} }, updatedAt: new Date(NOW).toISOString() }, updateTime: "v0" });
      const seen: unknown[] = [];
      const a = { ...adapter("front-page"), import: (_s: Record<string, unknown>, from: { lastHolder?: string | null }) => (seen.push(from.lastHolder), { applied: 0, words: "none" }) };
      const events: { level: string; type: string; msg: string }[] = [];
      const s = new JobStates({
        node: "mini",
        session: () => ({ store: fs.client("mini"), owner: "owner" }),
        holds: () => ({ ...holds(["job-front-page"], new Set(["job-front-page"])), tookFrom: () => last }),
        enabled: () => true,
        adapters: () => [a],
        record: (e) => events.push(e),
        now: () => clock.now,
      });
      await s.tick();
      expect(seen).toEqual([want]);
    }
  });

  it("G2c: an empty document skips the import, so what the import asks for without the state is asked here, once per term: the restore again, the publish compared", async () => {
    const clock = { now: NOW };
    const fs = new FakeJobsFirestore(() => clock.now);
    fs.holders.set("job-front-page", "linuxbox");
    fs.docs.set(PATH, { data: { node: "mini", updatedAt: new Date(NOW).toISOString() }, updateTime: "v0" });
    let goes = 0;
    const a = { ...adapter("front-page", { state: () => ({ runs: {} }) }), mustRead: true, healsEmpty: true, goesOnAfterMs: 5 * MIN, goesOn: () => void goes++ };
    const box = service(fs, "linuxbox", new Set(["job-front-page"]), [a], clock);
    await box.s.tick();
    expect(goes).toBe(1);
    await box.s.tick();
    clock.now += 10 * MIN;
    await box.s.tick();
    expect(goes).toBe(1);
    expect(a.imported).toEqual([]);
  });
});

