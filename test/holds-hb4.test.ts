/**
 * Card HB4: a page's job that goes back to the machine it lives on while the other one is still making the day. The rehearsal of 23 December, shortened: made-up
 * machines, stores, pages and model; the daemon's own holds, job states, pages, runner, restorer and publisher, on one clock.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import { FrontPagePublisher, mergeCalendar, type PublishWriter } from "../src/front-page/publish.ts";
import { FrontPageFiles } from "../src/front-page/files.ts";
import { FrontPageRestorer, withOwn } from "../src/front-page/restore.ts";
import { handbackCapMs, pageJobBusy } from "../src/holds/handback-caps.ts";
import { pageAdapter } from "../src/holds/job-adapters.ts";
import { JobStates } from "../src/holds/job-state.ts";
import { jobBlock } from "../src/holds/jobs.ts";
import { Holds } from "../src/holds/manager.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const realImmediate = setImmediate;
const T = (s: string) => Date.parse(s);
const MIN = 60_000;
// [id, profile, signed_in_only]. Only the mini has nytimes in its list, and only the mini can use bcpl and pgcmls.
const FRONT: [string, string, boolean?][] = [["wsj", "bcpl", true], ["nytimes", "pgcmls", true], ["themorningnews", "anon"], ["theatlantic", "theatlantic"], ["wired", "wired"], ["aeon", "aeon"]];
const LOCAL: [string, string][] = [["jewishtimes", "jewishtimes"]];
const PROFILES = [...new Set([...FRONT, ...LOCAL].map((s) => s[1]))].filter((p) => p !== "anon");
const JOBS = ["job-front-page", "job-localnews"];
const IDS = ["anon", ...PROFILES, ...JOBS, "lx-own"];
/** The owner's saved order on the mini: not the config's. */
const ORDER = ["aeon", "wsj", "wired", "nytimes", "theatlantic", "themorningnews"];

let fs: FakeFirestore;
let hosted: Map<string, Record<string, any>>;
let dirs: string[];
let nodes: { stop: () => void }[];
/** Tunables per scenario. */
let captureMs = 45_000;
let publishMs = 500;
let netMs = 120;
let readMs = 60;
/** The mirror cannot be written by this node. */
let unreadable: string | null = null;
let mirrorDown = "";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate"] });
  fs = new FakeFirestore();
  hosted = new Map();
  dirs = [];
  nodes = [];
  captureMs = 45_000;
  publishMs = 500;
  netMs = 120;
  readMs = 60;
  unreadable = null;
  mirrorDown = "";
});
afterEach(() => {
  for (const n of nodes) n.stop();
  vi.useRealTimers();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (iso: string) => { const to = T(iso); while (Date.now() < to) await vi.advanceTimersByTimeAsync(Math.min(5000, to - Date.now())); };
/** Waits for work that reads real files, the clock going on in small steps meanwhile. */
const settled = async <X,>(p: Promise<X>) => { let done = false; void p.finally(() => (done = true)); while (!done) { await vi.advanceTimersByTimeAsync(20); await new Promise<void>((r) => realImmediate(() => r())); } return p; };

function links(source: string, day: string) {
  // One address on the page for good since 5 December, one of three days, two of the day.
  const d = Number(day.slice(8));
  return [`https://${source}.example/evergreen`, `https://${source}.example/run-${Math.floor(d / 3)}`, `https://${source}.example/${day}/1`, `https://${source}.example/${day}/2`].map((url, i) => ({ n: i + 1, url, text: `t${i}` }));
}
const captureOf = (source: string, day: string, at: string) => ({ source, kind: "page", url: `https://${source}.example/`, finalUrl: `https://${source}.example/`, title: source, capturedAt: at, text: "x", bytes: 1, truncated: false, scroll: { steps: 0, settled: true }, links: links(source, day) });
const outputOf = (source: string, day: string, at: string, by: string) => ({ source, model: "m", thinkingBudget: 1, generatedAt: at, articles: links(source, day).map((l) => ({ n: l.n, line: `${by} ${day} ${l.n}` })), drudge: { splash: [], rows: [], singles: [] }, links: links(source, day) });

type Node = ReturnType<typeof makeNode>;
function makeNode(name: "mini" | "linuxbox") {
  const root = mkdtempSync(join(tmpdir(), `reh-${name}-`));
  dirs.push(root);
  const doc = baseConfig() as any;
  doc.node = name;
  const anon = { ...doc.profiles[0], pacing: { min_interval_ms: 20_000, jitter_ms: 10_000 } };
  doc.profiles = [anon, ...PROFILES.map((id, i) => ({ id, class: "subs", cdp_port: 7730 + i, domains: [...FRONT, ...LOCAL].filter((s) => s[1] === id).map((s) => `${s[0]}.example`) }))];
  const s = (list: [string, string, boolean?][]) => list.map(([id, profile, si]) => ({ id, label: id, profile, url: `https://${id}.example/`, ...(si ? { signed_in_only: true } : {}) }));
  doc.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: s(FRONT.filter(([id]) => name === "mini" || id !== "nytimes")) };
  doc.pages = [{ id: "localnews", path: "/localnews", label: "Local news", sources: s(LOCAL) }];
  doc.holds = { enabled: true, identities: IDS, prefer: Object.fromEntries(IDS.filter((i) => i !== "lx-own").map((i) => [i, "mini"])), peers: [name === "mini" ? "linuxbox" : "mini"] };
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const store = registry.store;
  const prefer: Record<string, string> = { ...config.holds.prefer };
  const events: { at: number; type: string; msg: string; level: string }[] = [];
  const say = registry.record.bind(registry);
  registry.record = ((e: any) => { events.push({ at: Date.now(), type: e.type, msg: e.msg ?? "", level: e.level }); return say(e); }) as never;
  const visits: { at: number; source: string; standby: boolean }[] = [];
  const onePages: { at: number; day: string; used: string[] }[] = [];
  const raw = fs.client(name);
  const slow = {
    get: async (p: string) => { await sleep(netMs); return raw.get(p); },
    commit: async (p: string, d: any, o: any = {}) => {
      await sleep(netMs);
      const job = /\/jobs\/(.+)$/.exec(p);
      // Bloomwinnow's rule for a job's state: the writer holds the job's hold.
      if (job) {
        const hold = [...fs.docs].find(([k]) => k.endsWith(`/holds/job-${job[1]}`))?.[1].data as any;
        if (hold?.holder !== name) { throw new Error("rule denied"); }
      }
      return raw.commit(p, d, o);
    },
  };
  const holdsStore = new HoldsStore(() => ({ store: slow as never, owner: "owner" }));
  let holds: Holds; let jobStates: JobStates; let pages: FrontPages;
  const gate = (job: string) => jobBlock(registry.holds, job, name) ?? jobStates.pending(job);
  const writer: PublishWriter = {
    write: async (docs) => { await sleep(name === "linuxbox" ? publishMs : 500); if (mirrorDown === name) throw new Error("UNAVAILABLE"); for (const d of docs) hosted.set(d.path, structuredClone(d.data)); },
    read: async (p) => { await sleep(readMs); if (unreadable === name) throw new Error("UNAVAILABLE"); return structuredClone(hosted.get(p) ?? null); },
  };
  pages = new FrontPages({
    registry, secrets: { resolve: async () => "k" }, root, config: () => config, writer: async () => writer, record: (e) => registry.record(e), jobBlocked: gate,
    identityBlocked: (id) => registry.holds?.useBlocked(id) ?? false, standbyRead: (id) => registry.holds?.standbyRead(id) ?? null, node: () => name, keyOptional: () => name !== "mini",
    makeOnePage: (async (input: any) => { await sleep(60_000); onePages.push({ at: Date.now(), day: input.day, used: [...input.used] }); return { page: { day: input.day, generatedAt: new Date().toISOString(), model: "m", pool: 1, sources: input.used, missing: [], taste: { sampled: 0, of: null, why: "t" }, splash: [], picks: [] }, usage: {}, latencyMs: 1, dropped: 0, inputBytes: 1 }; }) as never,
    capture: (async (deps: any, _b: unknown, source: any, day: string, o: any) => {
      visits.push({ at: Date.now(), source: source.id, standby: o?.standby === true });
      registry.recordNavigation(source.profile, `https://${source.id}.example/`, Date.now());
      await sleep(captureMs);
      const capture = captureOf(source.id, day, new Date().toISOString());
      deps.files.writeCapture(day, capture);
      return { state: "ok", reason: null, woke: false, capture };
    }) as never,
    organise: (async (input: any) => { await sleep(8_000); const day = new Date().toISOString().slice(0, 10); return { output: { ...outputOf(input.capture.source, day, new Date().toISOString(), name), links: undefined }, usage: { promptTokens: 1, outputTokens: 1, thinkingTokens: 1 }, latencyMs: 1, dropped: 0, shapeBent: 0, narrativeCoverage: 0, backgroundBytes: 0 }; }) as never,
  });
  const state = new RegistryHoldState({ registry, busy: (id) => pageJobBusy(id, pages, jobStates) });
  holds = new Holds({ node: name, store: holdsStore, state, identities: () => config.holds.identities, prefer: () => prefer, peers: () => config.holds.peers, handbackCapMs, ready: () => true, record: (e) => registry.record(e) });
  registry.setHolds(holds);
  jobStates = new JobStates({ node: name, session: () => ({ store: slow as never, owner: "owner" }), holds: () => holds, enabled: () => true,
    adapters: () => pages.entries().map((entry) => pageAdapter({ entry: () => entry, parts: () => pages.page(entry.id) as never, store })!), record: (e) => registry.record(e) });
  const beat = () => fs.setHeartbeat("owner", name, { lastSeen: new Date().toISOString(), ...holds.heartbeatFields() });
  let timer: NodeJS.Timeout | null = null;
  const start = async () => {
    beat();
    timer = setInterval(beat, 30_000);
    holds.start();
    jobStates.start();
    await pages.start();
    pages.publishAll("at start");
  };
  const n = { name, root, registry, store, holds, jobStates, pages, events, visits, onePages, prefer, start, stop: () => { if (timer) clearInterval(timer); holds.stop(); jobStates.stop(); pages.stop(); }, front: () => pages.page("front")!, local: () => pages.page("localnews")! };
  nodes.push(n);
  return n;
}
function history(n: Node, from: number, to: number, hour = 10) {
  for (let d = from; d <= to; d++) {
    const day = `2026-12-${String(d).padStart(2, "0")}`;
    for (const [list, parts] of [[FRONT, n.front()], [LOCAL, n.local()]] as const) for (const [i, [id]] of list.entries()) {
      if (n.name === "linuxbox" && id === "nytimes") continue;
      const at = new Date(T(`${day}T${hour}:00:00Z`) + i * MIN).toISOString();
      parts.files.writeCapture(day, captureOf(id, day, at) as never);
      parts.files.writeOutput(day, outputOf(id, day, at, n.name) as never);
      n.store.indexFrontPageCapture(day, id, links(id, day), at);
      const run = n.store.startFrontPageRun(id, day, at, "m");
      n.store.finishFrontPageRun(run, { state: "ok", reason: null, woke: false, finished_at: at });
    }
  }
}

const front = (n: Node, day = "2026-12-25") => n.visits.filter((v) => v.at >= T(`${day}T10:00:00Z`) && FRONT.some((f) => f[0] === v.source)).map((v) => v.source);
const published = () => [...hosted.keys()].filter((p) => p.startsWith("days/2026-12-25/sources/")).map((p) => p.split("/").at(-1)!).sort();
const said = (n: Node, type: string) => n.events.filter((e) => e.type === type);

/** The morning of the 25th: the front page's job is on linuxbox, every other one on the mini, whose order is the owner's. */
async function morning() {
  vi.setSystemTime(T("2026-12-25T09:50:00Z"));
  const mini = makeNode("mini");
  const linuxbox = makeNode("linuxbox");
  history(mini, 22, 24);
  history(linuxbox, 23, 23, 17);
  mini.store.setFrontPageOrder(ORDER);
  hosted.set("frontPage/meta", { order: ORDER.filter((id) => id !== "nytimes") });
  for (const n of [mini, linuxbox]) n.prefer["job-front-page"] = "linuxbox";
  await settled(Promise.all([mini.start(), linuxbox.start()]));
  return { mini, linuxbox };
}
async function wayBack(mini: Node, linuxbox: Node) {
  mini.prefer["job-front-page"] = "mini";
  await vi.advanceTimersByTimeAsync(20_000);
  linuxbox.prefer["job-front-page"] = "mini";
}

describe("a page's job goes back while the other machine makes the day", () => {
  it.each([
    ["10:01:30", 500, 120], ["10:02:10", 500, 120], ["10:01:30", 90_000, 120], ["10:01:30", 500, 900], ["10:02:00", 100_000, 120],
    ["10:03:01", 100_000, 120], ["10:03:32", 100_000, 120], ["10:02:33", 500, 120], ["10:03:04", 500, 120], ["10:03:35", 500, 900],
  ])("asked for at %s, a publish of %i ms, %i ms to the store: read once, all of it published, the order as it was", async (at, publish, net) => {
    const { mini, linuxbox } = await morning();
    publishMs = publish;
    netMs = net;
    await until(`2026-12-25T${at}Z`);
    await wayBack(mini, linuxbox);
    await until("2026-12-25T10:20:00Z");
    expect({ linuxbox: front(linuxbox).sort(), mini: front(mini).sort() }).toEqual({ linuxbox: ["aeon", "theatlantic", "themorningnews", "wired"], mini: ["nytimes", "wsj"] });
    expect(published()).toEqual([...ORDER].sort());
    expect([mini.store.frontPageOrder(), hosted.get("frontPage/meta")!["order"]]).toEqual([ORDER, ORDER]);
    expect(mini.holds.usable("job-front-page")).toBe(true);
    // Nothing had to be asked for twice: the page was published before the job went back.
    expect(said(mini, "front_page.resume_held")).toEqual([]);
  }, 30_000);

  it("a publish that outlasts the wait: handed back after 45 minutes, and what comes later is still found", async () => {
    const { mini, linuxbox } = await morning();
    publishMs = 50 * MIN;
    await until("2026-12-25T10:01:30Z");
    await wayBack(mini, linuxbox);
    await until("2026-12-25T10:50:00Z");
    expect([mini.holds.usable("job-front-page"), front(mini), published(), said(mini, "front_page.resume_held").length]).toEqual([true, [], [], 1]);
    await until("2026-12-25T11:25:00Z");
    expect([front(mini).sort(), published(), front(linuxbox).length]).toEqual([["nytimes", "wsj"], [...ORDER].sort(), 4]);
    expect(said(mini, "front_page.restored").at(-1)!.msg).toMatch(/at try \d after the take-over: /);
  }, 30_000);

  /** linuxbox makes its part of the day and can't publish it; the job is back on the mini by 10:15. */
  async function neverPublished() {
    const both = await morning();
    mirrorDown = "linuxbox";
    await until("2026-12-25T10:01:30Z");
    await wayBack(both.mini, both.linuxbox);
    await until("2026-12-25T10:15:00Z");
    expect(both.mini.holds.usable("job-front-page")).toBe(true);
    return both;
  }
  const late = (n: Node) => n.registry.status().attention.filter((row) => row.type === "page");

  it("a page never published: after two hours of tries the mini makes it itself, once, and says so until it is made; the next day runs as ever", async () => {
    const { mini } = await neverPublished();
    await until("2026-12-25T12:00:00Z");
    expect([front(mini), said(mini, "front_page.restore_gave_up"), late(mini)]).toEqual([[], [], []]);
    while (late(mini).length === 0 && Date.now() < T("2026-12-25T12:20:00Z")) await vi.advanceTimersByTimeAsync(5_000);
    expect(said(mini, "front_page.restore_gave_up")).toMatchObject([{ level: "warn", msg: expect.stringMatching(/of 2026-12-25 for .*aeon.* has not come in two hours; this machine reads them now, once/) }]);
    expect(late(mini)).toMatchObject([{ id: "page:late:front", ask: expect.stringContaining("This machine is making them now. Nothing for you to do.") }]);
    await until("2026-12-25T13:30:00Z");
    expect(front(mini).sort()).toEqual([...ORDER].sort());
    expect([published(), late(mini)]).toEqual([[...ORDER].sort(), []]);
    expect(hosted.get("frontPage/calendar")!["days"].at(-1)).toMatchObject({ day: "2026-12-25", stories: 24 });
    expect(mini.onePages.at(-1)!.used.sort()).toEqual([...ORDER].sort());
    // The next day: its run at its hour and its publish, and nothing of the day before.
    await until("2026-12-26T09:59:00Z");
    expect(front(mini)).toHaveLength(6);
    await until("2026-12-26T10:20:00Z");
    expect(front(mini, "2026-12-26").sort()).toEqual([...ORDER].sort());
    expect([...hosted.keys()].filter((path) => path.startsWith("days/2026-12-26/sources/"))).toHaveLength(6);
    expect(said(mini, "front_page.restore_gave_up")).toHaveLength(1);
    // Two days of the two daemons in 5 s steps: 57 to 60 s on linuxbox, so a minute was no limit but a coin.
  }, 180_000);

  it("the one page waits for the owed day: none while the day is owed, and two at most", async () => {
    const { mini } = await neverPublished();
    await until("2026-12-25T11:59:00Z");
    expect(mini.onePages.filter((p) => p.day === "2026-12-25")).toEqual([]);
    await until("2026-12-25T14:00:00Z");
    const made = mini.onePages.filter((p) => p.day === "2026-12-25");
    expect(made.length).toBeGreaterThan(0);
    expect(made.length).toBeLessThanOrEqual(2);
    expect(made.at(-1)!.used.sort()).toEqual([...ORDER].sort());
  }, 60_000);

  it("a restart in the two hours: the day's rows say what is owed, and it is still made once", async () => {
    const { mini } = await neverPublished();
    // What a restart forgets: that a restore is owed.
    mini.front().restorer.settle();
    await until("2026-12-25T10:17:00Z");
    expect(mini.front().restorer.owedDay()).toBe("2026-12-25");
    await until("2026-12-25T13:30:00Z");
    mini.front().restorer.settle();
    await until("2026-12-25T16:30:00Z");
    expect([front(mini).sort(), said(mini, "front_page.restore_gave_up").length]).toEqual([[...ORDER].sort(), 1]);
  }, 60_000);

  it("only what is neither here nor published is read; what came from the published copy stays as it is", async () => {
    const { mini } = await neverPublished();
    // Two of the four were published after all, one of them while the mini waited.
    const doc = (source: string) => ({ day: "2026-12-25", source, page: JSON.stringify({ outputDay: "2026-12-25", readAt: "2026-12-25T10:05:00.000Z", articles: [{ n: 1, line: "linuxbox's", url: `https://${source}.example/a`, text: "a" }] }), firstSeen: "{}" });
    for (const source of ["aeon", "wired"]) hosted.set(`days/2026-12-25/sources/${source}`, doc(source));
    await until("2026-12-25T13:30:00Z");
    expect(front(mini).sort()).toEqual(["nytimes", "theatlantic", "themorningnews", "wsj"]);
    for (const source of ["aeon", "wired"]) expect(hosted.get(`days/2026-12-25/sources/${source}`)).toEqual(doc(source));
    expect(late(mini)).toEqual([]);
  }, 60_000);

  it("hours in which the published copy can't be read don't count, and the reason is kept", async () => {
    const { mini } = await neverPublished();
    unreadable = "mini";
    await until("2026-12-25T14:00:00Z");
    expect([front(mini), said(mini, "front_page.restore_gave_up")]).toEqual([[], []]);
    expect(said(mini, "front_page.restored").filter((e) => e.level === "warn").at(-1)!.msg).toMatch(/could not be read to restore from \(UNAVAILABLE\); it is tried again/);
    unreadable = null;
    await until("2026-12-25T15:00:00Z");
    expect(front(mini)).toEqual([]);
    await until("2026-12-25T17:00:00Z");
    expect([front(mini).length, published().length]).toEqual([6, 6]);
  }, 60_000);
});

describe("what the job's state owes", () => {
  it("until it is written as it stands; nothing where nothing would be written", async () => {
    let on = true, holder = true, paired = true, down = false;
    let state: Record<string, unknown> = { runs: 1 };
    const states = new JobStates({
      node: "linuxbox", enabled: () => on, record: () => undefined, now: () => Date.now(),
      session: () => (paired ? { store: { get: async () => null, commit: async () => { if (down) throw new Error("UNAVAILABLE"); } } as never, owner: "o" } : null),
      holds: () => ({ governs: () => true, usable: () => holder, holdsDocument: () => holder }) as never,
      adapters: () => [{ name: "front-page", staleAfterMs: () => 1, export: () => state, import: () => ({ applied: 0, words: "" }) }],
    });
    vi.setSystemTime(T("2026-12-25T10:00:00Z"));
    // Before the last holder's state was read nothing will be written: nothing to wait for.
    expect([states.owes("front-page"), states.owes("localnews")]).toEqual([false, false]);
    await states.tick();
    expect(states.owes("front-page")).toBe(false);
    state = { runs: 2 };
    down = true;
    vi.setSystemTime(T("2026-12-25T10:02:00Z"));
    await states.tick();
    expect(states.owes("front-page")).toBe(true);
    for (const off of [() => (on = false), () => (paired = false), () => (holder = false)]) {
      off();
      expect(states.owes("front-page")).toBe(false);
      on = paired = holder = true;
    }
    state = { apiKey: 1 };
    expect(states.owes("front-page")).toBe(false);
  });
});

describe("the order after a take-over", () => {
  it("a source the published order doesn't name keeps its place", () => {
    expect(withOwn(["a", "b", "d", "e"], ["a", "b", "x", "d", "e"])).toEqual(["a", "b", "x", "d", "e"]);
    // The other machine's order was changed meanwhile: it stands, and the third stays the third.
    expect(withOwn(["e", "d", "b", "a"], ["a", "b", "x", "d", "e"])).toEqual(["e", "d", "x", "b", "a"]);
    expect(withOwn(["a"], ["x", "a", "y"])).toEqual(["x", "a", "y"]);
    expect(withOwn(["a", "b"], [])).toEqual(["a", "b"]);
  });
});

describe("a restore on its own", () => {
  const block = { timezone: "America/New_York", sources: [{ id: "aeon", label: "Aeon", url: "https://aeon.example/" }] };
  const page = (line: string, readAt = "2026-12-25T10:05:00.000Z") => ({ page: JSON.stringify({ outputDay: "2026-12-25", readAt, articles: [{ n: 1, line, url: "https://aeon.example/a", text: "a" }] }) });
  function alone(read: (path: string) => Promise<Record<string, unknown> | null>) {
    const root = mkdtempSync(join(tmpdir(), "hb4-"));
    dirs.push(root);
    const store = new Store(":memory:");
    const files = new FrontPageFiles(root);
    const events: { type: string; msg: string }[] = [];
    const restorer = new FrontPageRestorer({ store, files, block: () => block as never, writer: async () => ({ write: async () => undefined, read }), record: (e) => void events.push(e as never), neverPublished: () => false });
    const ran = (state: string, reason: string | null) => store.finishFrontPageRun(store.startFrontPageRun("aeon", "2026-12-25", new Date().toISOString(), null), { state, reason, woke: false, finished_at: new Date().toISOString() } as never);
    return { store, files, events, restorer, ran, line: () => files.readOutput("2026-12-25", "aeon")?.articles[0]?.line };
  }
  const ELSEWHERE = "ran on linuxbox: ok at 2026-12-25T10:05:00.000Z";
  beforeEach(() => void vi.setSystemTime(T("2026-12-25T10:30:00Z")));

  it("a Refresh that ends while the copy is read stays", async () => {
    const it = alone(async (path) => {
      if (path !== "days/2026-12-25/sources/aeon") return null;
      if (it.line() === undefined) {
        it.files.writeOutput("2026-12-25", outputOf("aeon", "2026-12-25", new Date().toISOString(), "own") as never);
        it.ran("ok", null);
      }
      return page("published");
    });
    it.ran("skipped", ELSEWHERE);
    it.restorer.again();
    await it.restorer.ensure();
    expect([it.line(), it.store.latestFrontPageRun("aeon", "2026-12-25")]).toMatchObject(["own 2026-12-25 1", { state: "ok", reason: null }]);
  });

  it("the published order is taken once a take-over; one the owner sets afterwards stays, though the restore had failed and is tried again", async () => {
    let fails = true;
    const it = alone(async (path) => {
      if (path !== "frontPage/meta") return null;
      if (fails) throw new Error("UNAVAILABLE");
      return { order: ["wired", "aeon"] };
    });
    block.sources.push({ id: "wired", label: "Wired", url: "https://wired.example/" });
    try {
      it.store.setFrontPageOrder(["wired", "aeon"]);
      it.restorer.again();
      await it.restorer.ensure();
      it.store.setFrontPageOrder(["aeon", "wired"]);
      fails = false;
      await it.restorer.ensure();
      expect(it.store.frontPageOrder()).toEqual(["aeon", "wired"]);
      // And found owed after a restart, the order is not asked for at all.
      it.restorer.owe();
      await it.restorer.ensure();
      expect(it.store.frontPageOrder()).toEqual(["aeon", "wired"]);
    } finally {
      block.sources.pop();
    }
  });

  it("a second take-over ends the first one's restore: what that read is not written, and who waited for it waits for the new one", async () => {
    let first: ((data: Record<string, unknown>) => void) | null = null;
    const it = alone((path) => (path !== "days/2026-12-25/sources/aeon" ? Promise.resolve(null) : first === null ? new Promise((done) => (first = done)) : Promise.resolve(page("newer"))));
    it.ran("skipped", ELSEWHERE);
    it.restorer.again();
    const waited = it.restorer.ensure();
    for (let i = 0; i < 200 && first === null; i++) await Promise.resolve();
    it.restorer.again();
    first!(page("older"));
    await waited;
    expect([it.line(), it.restorer.completed()]).toEqual(["newer", true]);
    expect(it.events.filter((e) => e.type === "front_page.restored")).toHaveLength(1);
  });

  it("a day that ends with a page still missing is said once and left", async () => {
    const it = alone(async () => null);
    it.ran("skipped", ELSEWHERE);
    it.restorer.again();
    expect(it.restorer.owedDay()).toBe("2026-12-25");
    it.restorer.dayOver(["aeon"]);
    it.restorer.dayOver(["aeon"]);
    expect([it.restorer.owedDay(), it.events.map((e) => e.msg)]).toEqual([null, [expect.stringMatching(/^2026-12-25 ended before the other machine's page of aeon was here; that day is left as it is here$/)]]);
  });
});

describe("the published list of sources", () => {
  const FEW = { timezone: "America/New_York", hour: 5, sources: ["wsj", "aeon"].map((id) => ({ id, label: id.toUpperCase(), url: `https://${id}.example/` })) };
  const listed = (...ids: string[]) => ({ order: ids, sources: ids.map((id) => ({ id, label: `${id} there` })) });
  /** linuxbox's publish at 25 December 10:13, with what is published before it. */
  async function publishOver(before: Record<string, Record<string, unknown>>, fails = false) {
    vi.setSystemTime(T("2026-12-25T10:13:00Z"));
    const root = mkdtempSync(join(tmpdir(), "hb4-"));
    dirs.push(root);
    const there = new Map(Object.entries(before));
    const events: { type: string; msg: string }[] = [];
    const writes: string[] = [];
    const publisher = new FrontPagePublisher({
      page: { files: new FrontPageFiles(root), store: new Store(":memory:"), block: () => FEW as never },
      stateFile: join(root, "published.json"),
      writer: async () => ({
        write: async (docs) => void docs.forEach((d) => (writes.push(d.path), there.set(d.path, d.data))),
        read: async (path) => { if (fails && path === "frontPage/meta") throw new Error("UNAVAILABLE"); return there.get(path) ?? null; },
      }),
      record: (e) => void events.push(e as never),
      yieldToLoop: async () => undefined,
    });
    await publisher.publish("test");
    const first = [...writes];
    await publisher.publish("again");
    return { meta: there.get("frontPage/meta") as { order: string[]; sources: { id: string; label: string }[] }, first, again: writes.slice(first.length), events };
  }
  const page = (day: string, source: string) => ({ [`days/${day}/sources/${source}`]: { day, source, page: "{}" } });

  it("keeps a source only the other machine lists, at its place, while one of the last seven days has a page of it; written once", async () => {
    const out = await publishOver({ "frontPage/meta": listed("wsj", "nytimes", "aeon"), ...page("2026-12-19", "nytimes") });
    expect(out.meta.order).toEqual(["wsj", "nytimes", "aeon"]);
    expect(out.meta.sources).toEqual([{ id: "wsj", label: "WSJ" }, { id: "nytimes", label: "nytimes there" }, { id: "aeon", label: "AEON" }]);
    expect(out.first).toContain("frontPage/meta");
    expect(out.again).toEqual([]);
  });
  it("a kept source the published order does not name goes last, not to the front", async () => {
    const out = await publishOver({ "frontPage/meta": { order: ["wsj", "aeon"], sources: [{ id: "wsj", label: "w" }, { id: "nytimes", label: "nytimes there" }, { id: "aeon", label: "a" }] }, ...page("2026-12-19", "nytimes") });
    expect(out.meta.order).toEqual(["wsj", "aeon", "nytimes"]);
    expect(out.meta.sources.map((s) => s.id)).toEqual(["wsj", "aeon", "nytimes"]);
  });
  it("lets it go once its last page is older, and writes its own list where nothing is published", async () => {
    expect((await publishOver({ "frontPage/meta": listed("nytimes", "wsj", "aeon"), ...page("2026-12-18", "nytimes") })).meta.order).toEqual(["wsj", "aeon"]);
    expect((await publishOver({})).meta.order).toEqual(["wsj", "aeon"]);
  });
  it("is left as published, and said, when it can't be read", async () => {
    const out = await publishOver({ "frontPage/meta": listed("nytimes", "wsj", "aeon") }, true);
    expect([out.meta.order, out.first.includes("frontPage/meta")]).toEqual([["nytimes", "wsj", "aeon"], false]);
    expect(out.events.some((e) => e.type === "front_page.publish_failed" && /the list of sources was not written/.test(e.msg))).toBe(true);
  });
});

describe("the row of a page whose other half never came (its words follow what is left)", () => {
  it("is one row: its time and an acknowledgement stay while its words change, and a new one after it went is new", () => {
    const store = new Store(":memory:");
    const registry = new Registry({ config: parseConfig(yaml(baseConfig())), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const row = () => registry.status().attention.find((item) => item.id === "page:late:front");
    registry.notePageLate("front", "Two are missing.");
    const since = row()!.since;
    vi.setSystemTime(Date.now() + 60_000);
    registry.notePageLate("front", "One is missing.");
    expect(row()).toMatchObject({ since, detail: "One is missing." });
    registry.acknowledgeAttention("page:late:front");
    registry.notePageLate("front", "Another is missing.");
    expect(row()).toBeUndefined();
    registry.notePageLate("front", null);
    registry.notePageLate("front", "The next day.");
    expect(row()!.since).not.toBe(since);
  });
});

describe("the calendar of a day with a source missing here", () => {
  const day = (stories: number, fresh: number) => ({ day: "2026-12-25", stories, new: fresh });
  it("is never put at less than it is published at; a whole day is written as built", () => {
    const merged = (whole: boolean) => mergeCalendar({ days: [day(20, 9)] }, { days: [day(64, 5)] }, new Set(whole ? [] : ["2026-12-25"]))["days"];
    expect([merged(false), merged(true)]).toEqual([[day(64, 9)], [day(20, 9)]]);
  });
});
