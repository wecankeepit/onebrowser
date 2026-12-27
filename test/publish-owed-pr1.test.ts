/**
 * Card PR1 (24 December 2026): a publish of a page that failed, in whole or in part, is owed and made again, by whichever machine has the page's job, over a hand-over and a restart.
 * Made-up machines, stores, pages and model; the daemon's own holds, job states, pages, runner, restorer and publisher, on one clock (the harness of `holds-hb4.test.ts`).
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import { FrontPagePublisher, type PublishWriter } from "../src/front-page/publish.ts";
import { FrontPageFiles } from "../src/front-page/files.ts";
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
/** "<node> <source>" whose page does not come. */
let failing = "";
/** Every write to the mirror, one that failed too. */
let tries: { at: number; node: string; docs: number }[] = [];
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
  failing = "";
  tries = [];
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
/** `kept`: a restart, the same folder and store. */
function makeNode(name: "mini" | "linuxbox", kept?: { root: string; store: Store }) {
  const root = kept?.root ?? mkdtempSync(join(tmpdir(), `pr1-${name}-`));
  if (!kept) dirs.push(root);
  const doc = baseConfig() as any;
  doc.node = name;
  const anon = { ...doc.profiles[0], pacing: { min_interval_ms: 20_000, jitter_ms: 10_000 } };
  doc.profiles = [anon, ...PROFILES.map((id, i) => ({ id, class: "subs", cdp_port: 7730 + i, domains: [...FRONT, ...LOCAL].filter((s) => s[1] === id).map((s) => `${s[0]}.example`) }))];
  const s = (list: [string, string, boolean?][]) => list.map(([id, profile, si]) => ({ id, label: id, profile, url: `https://${id}.example/`, ...(si ? { signed_in_only: true } : {}) }));
  doc.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: s(FRONT.filter(([id]) => name === "mini" || id !== "nytimes")) };
  doc.pages = [{ id: "localnews", path: "/localnews", label: "Local news", sources: s(LOCAL) }];
  doc.holds = { enabled: true, identities: IDS, prefer: Object.fromEntries(IDS.filter((i) => i !== "lx-own").map((i) => [i, "mini"])), peers: [name === "mini" ? "linuxbox" : "mini"] };
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: kept?.store ?? new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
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
    write: async (docs) => { await sleep(name === "linuxbox" ? publishMs : 500); tries.push({ at: Date.now(), node: name, docs: docs.length }); if (mirrorDown === name) throw new Error("UNAVAILABLE"); for (const d of docs) hosted.set(d.path, structuredClone(d.data)); },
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
      if (failing === `${name} ${source.id}`) return { state: "failed", reason: "no page", woke: false, capture: null };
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


const FEW = { timezone: "America/New_York", hour: 5, sources: [{ id: "wsj", label: "WSJ" }] };
const EV = (n: Node, from = 0) => n.events.filter((e) => e.at >= from && /^front_page\.publish/.test(e.type) && !/page localnews/.test(e.msg));
const debtFile = (n: Node) => join(n.root, "front-page", "publish-owed.json");
const by = (source: string) => { const d = hosted.get(`days/2026-12-25/sources/${source}`); return d ? (/(mini|linuxbox) 2026-12-25/.exec(d["page"])?.[1] ?? "?") : null; };
/** The morning of the 25th, everything on the mini but wired, which linuxbox holds. */
async function morning(history22 = true) {
  vi.setSystemTime(T("2026-12-25T09:50:00Z"));
  const mini = makeNode("mini");
  const linuxbox = makeNode("linuxbox");
  if (history22) history(mini, 22, 24);
  history(linuxbox, 23, 23, 17);
  mini.store.setFrontPageOrder(ORDER);
  for (const n of [mini, linuxbox]) n.prefer["wired"] = "linuxbox";
  await settled(Promise.all([mini.start(), linuxbox.start()]));
  return { mini, linuxbox };
}
const at = (iso: string) => T(`2026-12-25T${iso}Z`);

describe("a publish that failed is made again", () => {
  it("the mirror down for the run's publish: tried after 5 and 10 minutes, said once when it fails and once when it is through, and nothing is written twice", async () => {
    const { mini } = await morning();
    await until("2026-12-25T10:01:00Z");
    mirrorDown = "mini";
    await until("2026-12-25T10:12:00Z");
    const first = tries.filter((t) => t.at > at("10:01:00") && t.node === "mini");
    const began = first[0]!.at;
    expect(first.length).toBeGreaterThan(0);
    expect(EV(mini, began).map((e) => e.type)).toEqual(["front_page.publish_failed"]);
    expect(mini.front().publisher.owed()).toBe(true);
    // What changes meanwhile goes too: it is what stands here at the try, not at the failure.
    const order = [...ORDER].reverse();
    mini.store.setFrontPageOrder(order);
    mirrorDown = "";
    await until("2026-12-25T11:30:00Z");
    expect(published()).toEqual([...ORDER].sort());
    expect(hosted.get("frontPage/meta")!["order"]).toEqual(order);
    const said = EV(mini, began);
    expect(said.map((e) => e.type)).toEqual(["front_page.publish_failed", "front_page.published"]);
    expect(said[1]!.msg).toMatch(/; it was owed since 2026-12-25T10:0\d:\d\d\.\d{3}Z \(\d failed\)$/);
    expect([mini.front().publisher.owed(), existsSync(debtFile(mini))]).toEqual([false, false]);
    // Local news failed too, and its lines name it.
    expect(mini.events.some((e) => e.type === "front_page.published" && /again, after one that failed, page localnews/.test(e.msg))).toBe(true);
    expect(tries.filter((t) => t.node === "mini" && t.at > said[1]!.at + 1000)).toEqual([]);
  }, 60_000);

  it("a source read on the machine that takes the job over, the mirror down for it just then: it is on the page some minutes later", async () => {
    const { mini, linuxbox } = await morning();
    failing = "mini wired";
    await until("2026-12-25T10:00:20Z");
    await settled(linuxbox.front().runner.readFor("wired"));
    await until("2026-12-25T10:12:00Z");
    expect(by("wired")).not.toBe("linuxbox");
    mirrorDown = "linuxbox";
    for (const n of [linuxbox, mini]) n.prefer["job-front-page"] = "linuxbox";
    await until("2026-12-25T10:20:00Z");
    expect([linuxbox.front().publisher.owed(), by("wired")]).toEqual([true, expect.not.stringMatching("linuxbox")]);
    mirrorDown = "";
    await until("2026-12-25T10:40:00Z");
    expect([linuxbox.front().publisher.owed(), by("wired")]).toEqual([false, "linuxbox"]);
    expect(hosted.get("frontPage/meta")!["order"]).toEqual(ORDER);
  }, 60_000);

  it("the job goes to the other machine while a publish is owed: that one tries, once the restore is done, and settles it", async () => {
    const { mini, linuxbox } = await morning();
    // linuxbox reads wired early, for the mini; the mini reads it a few minutes later and publishes that.
    await until("2026-12-25T10:00:20Z");
    await settled(linuxbox.front().runner.readFor("wired"));
    await until("2026-12-25T10:12:00Z");
    const wired = structuredClone(hosted.get("days/2026-12-25/sources/wired")!);
    expect(by("wired")).toBe("mini");
    expect(linuxbox.front().files.readOutput("2026-12-25", "wired")!.generatedAt < JSON.parse(wired["page"]).readAt).toBe(true);
    // The owner changes the order, and the mini's publish of it fails.
    mirrorDown = "mini";
    await settled(mini.front().runner.readFor("aeon"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(mini.front().publisher.owed()).toBe(true);
    await vi.advanceTimersByTimeAsync(90_000);
    expect((fs.docs.get("users/owner/bridge/v1/jobs/front-page")!.data as any).state.publishOwed).toBe(true);
    const t = Date.now();
    for (const n of [linuxbox, mini]) n.prefer["job-front-page"] = "linuxbox";
    await until("2026-12-25T10:30:00Z");
    expect(linuxbox.holds.usable("job-front-page")).toBe(true);
    const restored = linuxbox.events.find((e) => e.type === "front_page.restored" && e.at >= t)!;
    const through = EV(linuxbox, t);
    // The second is for linuxbox's own early read of wired (card LN1e), which owes nothing.
    expect(through.map((e) => [e.type, /it was owed since/.test(e.msg)])).toEqual([["front_page.published", true], ["front_page.published", false]]);
    expect(through[0]!.at).toBeGreaterThanOrEqual(restored.at);
    expect(through[0]!.msg).toMatch(/; it was owed since /);
    expect(linuxbox.front().publisher.owed()).toBe(false);
    expect((fs.docs.get("users/owner/bridge/v1/jobs/front-page")!.data as any).state).not.toHaveProperty("publishOwed");
    expect(hosted.get("frontPage/meta")!["order"]).toEqual(ORDER);
    // The page it took over, not its own older read from its store.
    expect(JSON.parse(hosted.get("days/2026-12-25/sources/wired")!["page"])).toEqual(JSON.parse(wired["page"]));
    // The machine that no longer has the job writes nothing, whatever it still owes.
    expect(tries.filter((x) => x.node === "mini" && x.at > t && x.docs > 0 && linuxbox.holds.usable("job-front-page") && x.at > restored.at)).toEqual([]);
  }, 60_000);

  it("the published copy can't be read when the job comes over: the owed publish waits for the restore, and no older page goes out meanwhile", async () => {
    const { mini, linuxbox } = await morning();
    await until("2026-12-25T10:00:20Z");
    await settled(linuxbox.front().runner.readFor("wired"));
    await until("2026-12-25T10:12:00Z");
    mirrorDown = "mini";
    await settled(mini.front().runner.readFor("aeon"));
    await vi.advanceTimersByTimeAsync(95_000);
    expect(mini.front().publisher.owed()).toBe(true);
    unreadable = "linuxbox";
    const t = Date.now();
    for (const n of [linuxbox, mini]) n.prefer["job-front-page"] = "linuxbox";
    await vi.advanceTimersByTimeAsync(7 * MIN);
    expect([linuxbox.holds.usable("job-front-page"), linuxbox.front().publisher.owed()]).toEqual([true, true]);
    expect(tries.filter((x) => x.node === "linuxbox" && x.at > t)).toEqual([]);
    unreadable = null;
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect([linuxbox.front().publisher.owed(), by("wired"), hosted.get("frontPage/meta")!["order"]]).toEqual([false, "mini", ORDER]);
  }, 60_000);

  it.each([[true, "has published the page before"], [false, "has never published it"]])("a restart while it is owed (a machine that %s: %s): it is on the page after the start, and is not said to fail a second time", async (before) => {
    if (!before) mirrorDown = "mini";
    const { mini } = await morning(before);
    await until("2026-12-25T10:01:00Z");
    mirrorDown = "mini";
    await until("2026-12-25T10:09:00Z");
    expect(mini.front().publisher.owed()).toBe(true);
    expect(published()).toEqual([]);
    mini.stop();
    nodes.splice(nodes.indexOf(mini), 1);
    await vi.advanceTimersByTimeAsync(15_000);
    const again = makeNode("mini", { root: mini.root, store: mini.store });
    again.prefer["wired"] = "linuxbox";
    expect(again.front().publisher.owed()).toBe(true);
    await settled(again.start());
    // Still down at the start: it stays owed, and is not said again.
    await vi.advanceTimersByTimeAsync(3 * MIN);
    expect(EV(again).filter((e) => e.type === "front_page.publish_failed")).toEqual([]);
    mirrorDown = "";
    await until("2026-12-25T11:15:00Z");
    expect(published()).toEqual([...ORDER].sort());
    expect(again.front().publisher.owed()).toBe(false);
  }, 60_000);
});

describe("the debt itself", () => {
  let clock = 0;
  type Down = { write: boolean; read: string | null; start?: boolean; off?: boolean };
  const depsOf = ({ root, there, down, events, writes }: { root: string; there: Map<string, any>; down: Down; events: { type: string; msg: string }[]; writes: number[] }): ConstructorParameters<typeof FrontPagePublisher>[0] => ({
    page: { files: new FrontPageFiles(join(root, "front-page")), store: new Store(":memory:"), block: () => FEW as never },
    stateFile: join(root, "published.json"),
    writer: async () => {
      if (down.start) throw new Error("no key");
      if (down.off) return { off: "switched off" };
      return {
        write: async (docs) => { writes.push(docs.length); if (down.write) throw new Error("UNAVAILABLE"); docs.forEach((d) => there.set(d.path, d.data)); },
        read: async (path) => { if (down.read !== null && path === down.read) throw new Error("UNAVAILABLE"); return there.get(path) ?? null; },
      };
    },
    record: (e) => void events.push(e as never),
    yieldToLoop: async () => undefined,
    now: () => new Date(clock),
  });
  const make = (root: string, there: Map<string, any>, down: Down, events: { type: string; msg: string }[], writes: number[] = []) => new FrontPagePublisher(depsOf({ root, there, down, events, writes }));
  const fresh = () => { const root = mkdtempSync(join(tmpdir(), "pr1-")); dirs.push(root); clock = T("2026-12-25T12:00:00Z"); return { root, there: new Map<string, any>(), events: [] as { type: string; msg: string }[], writes: [] as number[], down: { write: false, read: null as string | null, start: false, off: false } }; };

  it("waits 5, 10, 20 and then 30 minutes each time; one line at the start, one at the end", async () => {
    const f = fresh();
    f.down.write = true;
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    expect(p.tryOwed()).toBeNull();
    await p.publish("after a run");
    const waits: number[] = [];
    let last = clock;
    for (let i = 0, minutes = 0; i < 6 && minutes < 300; minutes++) {
      clock += MIN;
      const went = p.tryOwed();
      if (went === null) continue;
      await went;
      waits.push((clock - last) / MIN);
      last = clock;
      i += 1;
    }
    expect(waits).toEqual([5, 10, 20, 30, 30, 30]);
    f.down.write = false;
    clock += 30 * MIN;
    await p.tryOwed();
    expect(f.events.map((e) => e.type)).toEqual(["front_page.publish_failed", "front_page.published"]);
    expect(f.events[1]!.msg).toMatch(/\(again, after one that failed\).*; it was owed since 2026-12-25T12:00:00\.000Z \(7 failed\)$/);
    clock += 24 * 60 * MIN;
    expect(p.tryOwed()).toBeNull();
  });

  it.each([["the calendar", "frontPage/calendar"], ["the list of sources and their order", "frontPage/meta"]])("%s not written is a publish that failed in part: the rest goes, and it is owed", async (_what, path) => {
    const f = fresh();
    f.down.read = path;
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    expect(await p.publish("after a run")).toMatchObject({ owed: true });
    expect([f.there.has(path), f.there.size, p.owed()]).toEqual([false, 1, true]);
    f.down.read = null;
    clock += 5 * MIN;
    expect(await p.tryOwed()).not.toHaveProperty("owed");
    expect([f.there.has(path), p.owed()]).toEqual([true, false]);
  });

  it("the comparison after a take-over that could not be read is owed; a mirror that cannot start is; one that is switched off is not, and leaves a debt as it is", async () => {
    const f = fresh();
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    f.down.off = true;
    await p.publish("at start");
    expect(p.owed()).toBe(false);
    f.down.off = false;
    f.down.start = true;
    expect(await p.publish("at start")).toMatchObject({ owed: true, skipped: "no key" });
    f.down.start = false;
    f.down.off = true;
    await p.publish("after a run");
    expect(p.owed()).toBe(true);
    f.down.off = false;
    await p.publish("after a run");
    expect(p.owed()).toBe(false);
  });

  it("a throw in a publish ends nothing: it is said and owed like a failed one, also where the event can't be written, and the next try publishes", async () => {
    // The publisher's clock is the test's own; the process's real turns are what an unhandled rejection comes with.
    vi.useRealTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const f = fresh();
      const store = new Store(":memory:");
      const broken = vi.spyOn(store, "frontPageIndexDays").mockImplementationOnce(() => { throw new Error("disk I/O error"); });
      let noEvents = false;
      const p = new FrontPagePublisher({ ...depsOf(f), page: { files: new FrontPageFiles(join(f.root, "front-page")), store, block: () => FEW as never }, record: (e) => { if (noEvents) throw new Error("disk I/O error"); f.events.push(e as never); } });
      void p.publish("after a run");
      await vi.waitFor(() => expect(p.busy).toBe(false));
      expect(f.events).toEqual([expect.objectContaining({ level: "warn", type: "front_page.publish_failed", msg: "the publish stopped (after a run): disk I/O error" })]);
      expect(p.owed()).toBe(true);
      broken.mockImplementationOnce(() => { throw new Error("disk I/O error"); });
      clock += 5 * MIN;
      await p.tryOwed();
      expect([p.owed(), f.events.length]).toEqual([true, 1]);
      noEvents = true;
      broken.mockImplementationOnce(() => { throw new Error("disk I/O error"); });
      clock += 24 * 60 * MIN;
      void p.tryOwed();
      await vi.waitFor(() => expect(p.busy).toBe(false));
      expect([p.owed(), f.writes.length]).toEqual([true, 0]);
      noEvents = false;
      clock += 20 * MIN;
      await p.tryOwed();
      await new Promise((resolve) => setImmediate(resolve));
      expect([p.owed(), f.writes.length, f.events.at(-1)!.type]).toEqual([false, 1, "front_page.published"]);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("a mirror that stays broken is said again once a day, with since when and how many tries; over a restart too", async () => {
    const f = fresh();
    f.down.write = true;
    let p = make(f.root, f.there, f.down, f.events, f.writes);
    const start = clock;
    const said: number[] = [];
    await p.publish("after a run");
    for (let i = 0; i < 100; i++) {
      clock += 30 * MIN;
      if (i === 60) p = make(f.root, f.there, f.down, f.events, f.writes);
      const before = f.events.length;
      await p.tryOwed();
      if (f.events.length > before) said.push((clock - start) / (60 * MIN));
    }
    expect(said).toEqual([24, 48]);
    expect(f.events).toHaveLength(3);
    expect(f.events[1]!.msg).toMatch(/not published \(again, after one that failed\): UNAVAILABLE; it is owed since 2026-12-25T12:00:00\.000Z \(48 failed before\)$/);
  });

  it("a clock that was ahead when it was last said puts the next word off by a day at most", async () => {
    const f = fresh();
    f.down.write = true;
    writeFileSync(join(f.root, "publish-owed.json"), JSON.stringify({ since: clock, tries: 3, nextAt: clock, saidAt: clock + 30 * 24 * 60 * MIN }));
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    clock += 24 * 60 * MIN;
    await p.tryOwed();
    expect(f.events.map((e) => e.type)).toEqual(["front_page.publish_failed"]);
  });

  it("the comparison that can't be read says nothing at once, and says it after a day; a failure in between is said as the first", async () => {
    const f = fresh();
    const day = "2026-12-25";
    const files = new FrontPageFiles(join(f.root, "front-page"));
    files.writeCapture(day, captureOf("wsj", day, `${day}T10:00:00.000Z`) as never);
    files.writeOutput(day, outputOf("wsj", day, `${day}T10:00:00.000Z`, "mini") as never);
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    await p.publish("after a run");
    const warned = () => f.events.filter((e) => e.type === "front_page.publish_failed").map((e) => e.msg);
    p.handedOver();
    f.down.read = `days/${day}/sources/wsj`;
    await p.publish("again");
    expect([p.owed(), warned()]).toEqual([true, []]);
    f.down.start = true;
    clock += 5 * MIN;
    await p.tryOwed();
    expect(warned()).toEqual([expect.stringMatching(/^the mirror could not start: no key; it is owed since /)]);
    f.down.start = false;
    clock += 24 * 60 * MIN;
    await p.tryOwed();
    expect(warned()[1]).toMatch(/^a publish of the page has not gone in full; it is owed since .* \(2 failed before\)$/);
    expect(warned()).toHaveLength(2);
  });

  it("a try that goes in part ends nothing: the line of what went doesn't say it is through", async () => {
    const f = fresh();
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    f.down.write = true;
    await p.publish("after a run");
    f.down.write = false;
    f.down.read = "frontPage/calendar";
    clock += 5 * MIN;
    expect(await p.tryOwed()).toMatchObject({ owed: true });
    expect(f.events.at(-1)).toMatchObject({ type: "front_page.published", msg: expect.not.stringContaining("it was owed since") });
    expect(p.owed()).toBe(true);
  });

  it("a publish that is going is not joined by another; the comparison after a take-over that could not be read is owed", async () => {
    const f = fresh();
    const day = "2026-12-25";
    const files = new FrontPageFiles(join(f.root, "front-page"));
    const at = "2026-12-25T10:00:00.000Z";
    files.writeCapture(day, captureOf("wsj", day, at) as never);
    files.writeOutput(day, outputOf("wsj", day, at, "mini") as never);
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    p.owe();
    const going = p.publish("after a run");
    expect(p.tryOwed()).toBeNull();
    await going;
    expect(f.writes).toHaveLength(1);
    const doc = `days/${day}/sources/wsj`;
    expect(f.there.has(doc)).toBe(true);
    p.handedOver();
    f.down.read = doc;
    expect(await p.publish("again")).toMatchObject({ written: 0, owed: true });
    f.down.read = null;
    clock += 5 * MIN;
    await p.tryOwed();
    expect(p.owed()).toBe(false);
  });

  it("any other publish that goes in full settles it; the job's debt taken over is tried at once and its own failure is said here", async () => {
    const f = fresh();
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    p.owe();
    p.owe();
    f.down.write = true;
    await p.tryOwed();
    expect(f.events.map((e) => e.type)).toEqual(["front_page.publish_failed"]);
    f.down.write = false;
    await p.publish("after a run");
    expect([p.owed(), existsSync(join(f.root, "publish-owed.json"))]).toEqual([false, false]);
  });

  it("a file from a clock that was hours ahead puts the next try off by half an hour at most; one that cannot be read is no debt", async () => {
    const { writeFileSync } = await import("node:fs");
    const f = fresh();
    writeFileSync(join(f.root, "publish-owed.json"), JSON.stringify({ since: clock, tries: 2, nextAt: clock + 9 * 60 * MIN, said: true }));
    const p = make(f.root, f.there, f.down, f.events, f.writes);
    clock += 30 * MIN;
    const went = p.tryOwed();
    expect(went).not.toBeNull();
    await went;
    writeFileSync(join(f.root, "publish-owed.json"), "{");
    expect(make(f.root, f.there, f.down, f.events).owed()).toBe(false);
  });

  it("the job's state says it, only while it is owed; a state without the field, or with another value there, owes nothing", () => {
    let owed = true;
    const owe = vi.fn();
    const publisher = { publishedThrough: () => null, owed: () => owed, owe };
    const adapter = pageAdapter({ entry: () => ({ id: "front", block: FEW }) as never, parts: () => ({ runner: { noteScheduled: () => undefined }, publisher }) as never, store: new Store(":memory:"), now: () => new Date(T("2026-12-25T12:00:00Z")) })!;
    expect(adapter.export()).toMatchObject({ publishOwed: true });
    owed = false;
    expect(adapter.export()).not.toHaveProperty("publishOwed");
    for (const state of [{ runs: {} }, { runs: {}, publishOwed: "yes" }, { runs: {}, publishOwed: false }]) adapter.import(state, { node: "mini", updatedAt: null });
    expect(owe).not.toHaveBeenCalled();
    adapter.import({ runs: {}, publishOwed: true }, { node: "mini", updatedAt: null });
    expect(owe).toHaveBeenCalledTimes(1);
  });
});
