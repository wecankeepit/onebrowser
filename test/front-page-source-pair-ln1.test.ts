/**
 * Card LN1 / LN1d (contract multi-node §14.8): a source whose identity another living node holds is read by that node and its output taken in. Nothing
 * waits: the page asks, goes on and publishes; the answer is taken at a later tick. One write decides who reads: the answer document, created by the
 * answerer's claim or the asker's withdrawal, whichever is first. Two nodes with their own stores and files, one fake mirror and one in-memory stand-in
 * for the bridge's Firestore between them, one clock; made-up data.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import { FrontPageRunner, PAIR_ASKS_WITHIN_MS } from "../src/front-page/runner.ts";
import type { PublishWriter } from "../src/front-page/publish.ts";
import {
  ASK_STAND_MS,
  CLAIM_LIMIT_MS,
  MAX_OUTPUT_BYTES,
  outputFromAnswer,
  AskRefused,
  AskUncertain,
  CLAIM_ANSWER_MS,
  CLAIM_WALL_CHECK_MS,
  CLAIM_REREAD_MS,
  SourceAnswerer,
  SourceAsker,
  type MadeSource,
  sourceDef,
  SourcePairStore,
  type PairFirestore,
} from "../src/front-page/source-pair.ts";
import type { FirestoreDocument } from "../src/seats/bridge/firestore.ts";
import type { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Failing } from "../src/failing/index.ts";
import { DAEMON_STOPPED } from "../src/store/index.ts";
import { frontSource } from "../src/api/front-page.ts";
import { pageAdapter } from "../src/holds/job-adapters.ts";
import { configYaml } from "./helpers.ts";

// An hour after the page's own (5, New York): the tick schedules nothing of its own.
const T0 = Date.parse("2026-12-24T11:00:30Z");
const DAY = "2026-12-24";
const src = (id: string, profile = "anon", more: Record<string, unknown> = {}) => ({ id, label: id, profile, url: `https://${id}.example/`, ...more });
const baseBlock = (pair: boolean, signedIn = true): FrontPageConfig => ({
  ...parseConfig(
    configYaml((d: any) => {
      d.front_page = {
        enabled: true,
        hour: 5,
        api_key: "env:X",
        redact: ["Zed Person"],
        ...(pair ? { source_pair: true } : {}),
        sources: [src("alpha"), src("gamma", "nytimes", { ...(signedIn ? { signed_in_only: true } : {}), url: "https://www.nytimes.com/" })],
      };
    }),
  ).front_page!,
});

let clock: number;
let hosted: Map<string, Record<string, unknown>>;
let cloud: Map<string, { data: Record<string, unknown>; version: number }>;
let version: number;
let dirs: string[];
let nodes: Node[] = [];

/** Card LN1d, third round: what the store does to a call: fails it before or after it took effect, or never answers; null: as it is. */
let failNext: (op: "get" | "commit", path: string, data?: Record<string, unknown>) => "before" | "after" | "hang" | null = () => null;
let lateCalls: [string, string | null][] = [];
/** One write as the store applies it. */
async function applyCommit(path: string, data: Record<string, unknown>, options: { mask?: readonly string[]; updateTime?: string; exists?: boolean; serverTimestamps?: readonly string[] } = {}): Promise<{ updateTime: string } | null> {
  const doc = cloud.get(path);
  if (options.exists === false && doc) return null;
  if (options.updateTime !== undefined && (!doc || String(doc.version) !== options.updateTime)) return null;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) next[key] = value instanceof Date ? value.toISOString() : value;
  for (const field of options.serverTimestamps ?? []) next[field] = new Date(clock).toISOString();
  const merged = options.mask && doc ? { ...doc.data, ...Object.fromEntries(options.mask.map((k) => [k, next[k]])) } : next;
  version += 1;
  cloud.set(path, { data: merged, version });
  return { updateTime: String(version) };
}

/** The bridge's Firestore as the pair uses it: create-only and compare-and-set writes, server time, a time query. */
const fake: PairFirestore = {
  async get(path) {
    const how = failNext("get", path);
    if (how === "hang") await new Promise<void>(() => undefined);
    if (how) throw new Error("timeout");
    const doc = cloud.get(path);
    return doc ? { path, data: { ...doc.data }, updateTime: String(doc.version) } : null;
  },
  async commit(path, data, options = {}) {
    const how = failNext("commit", path, data);
    if (how === "hang") await new Promise<void>(() => undefined);
    if (how === "before") throw new Error("timeout");
    const done = await applyCommit(path, data, options);
    if (how === "after") throw new Error("timeout");
    return done;
  },
  async since(parent, collection, field, from) {
    const out: FirestoreDocument[] = [];
    for (const [path, doc] of cloud) {
      if (!path.startsWith(`${parent}/${collection}/`)) continue;
      const at = doc.data[field];
      if (typeof at === "string" && Date.parse(at) >= from.getTime()) out.push({ path, data: { ...doc.data }, updateTime: String(doc.version) });
    }
    return out.sort((a, b) => String(a.data[field]).localeCompare(String(b.data[field])));
  },
};
const pairStore = () => new SourcePairStore(() => ({ store: fake, owner: "u1" }));
const asks = () => [...cloud].filter(([path]) => path.includes("/sourceAsks/"));
const answers = () => [...cloud].filter(([path]) => path.includes("/sourceAnswers/"));

interface Node {
  name: string;
  store: Store;
  pages: FrontPages;
  visits: string[];
  models: string[];
  events: { type: string; msg?: string }[];
  writes: string[];
  root: string;
}

interface Options {
  /** What RS1 says of the holder at each question, null while it is not known. */
  standbyNow?: () => unknown;
  /** The identities another node holds (this node's `identityBlocked`). */
  blocked?: string[];
  /** The identities this node holds (what it answers for). */
  holds?: string[];
  /** What RS1 says of an identity another node holds: null (not asked), a wait, or a visit. */
  standby?: "wait" | "visit";
  block: FrontPageConfig;
  /** Called when this node waits: how time passes and who looks meanwhile. */
  sleep?: (ms: number) => Promise<void>;
  paired?: boolean;
  onCapture?: (id: string) => Promise<void>;
  lost?: () => boolean;
  blockedSet?: Set<string>;
  /** The answerer's identity cannot be used now (a take-over's wait, a pause open). */
  pairBlocked?: () => boolean;
  notHolding?: () => boolean;
  /** What the node's read of a source comes to (default ok). */
  captureState?: () => "ok" | "walled" | "failed";
  /** A restart: the same store and files, nothing remembered. */
  restartOf?: Node;
  /** The line the model makes of every story (to make an output of a given size). */
  line?: (source: string) => string;
}

function node(name: string, o: Options): Node {
  const root = o.restartOf?.root ?? mkdtempSync(join(tmpdir(), `ln1-${name}-`));
  if (!o.restartOf) dirs.push(root);
  const store = o.restartOf?.store ?? new Store(":memory:");
  const visits: string[] = [];
  const models: string[] = [];
  const writes: string[] = [];
  const events: { type: string; msg?: string }[] = [];
  const blocked = o.blockedSet ?? new Set(o.blocked ?? []);
  const writer: PublishWriter = {
    write: async (docs) => {
      for (const doc of docs) {
        writes.push(doc.path);
        hosted.set(doc.path, doc.data);
      }
    },
    read: async (path) => hosted.get(path) ?? null,
  };
  const pages = new FrontPages({
    registry: { store, record: (e: { type: string }) => events.push(e), notePageLate: (page: string, detail: string | null) => lateCalls.push([page, detail]) } as unknown as Registry,
    secrets: { resolve: async () => "k" },
    root,
    config: () => ({ front_page: o.block, pages: [] }),
    writer: async () => writer,
    record: (e) => events.push(e as never),
    now: () => new Date(clock),
    jobBlocked: () => (o.lost?.() ? "held elsewhere" : null),
    identityBlocked: (profile) => blocked.has(profile),
    ...(o.standbyNow ? { standbyRead: o.standbyNow as never } : o.standby ? { standbyRead: () => (o.standby === "visit" ? { kind: "visit" as const, holder: "mini" } : { kind: "wait" as const, why: "test", until: null }) } : {}),
    ...(o.paired === false ? {} : { pair: { store: pairStore(), holds: (profile: string) => (o.holds ?? []).includes(profile) && !(o.notHolding?.() ?? false), blocked: () => (o.pairBlocked?.() ?? false) } }),
    node: () => name,
    ...(o.sleep ? { sleep: o.sleep } : {}),
    makeOnePage: (async (input: { used: string[]; day: string }) => ({
      page: { day: input.day, generatedAt: new Date(clock).toISOString(), model: "m", pool: 1, sources: input.used, missing: [], taste: { sampled: 0, of: null, why: "t" }, splash: [], picks: [] },
      usage: {},
      latencyMs: 1,
      dropped: 0,
      inputBytes: 1,
    })) as never,
    capture: (async (_deps: unknown, _block: unknown, source: { id: string }, day: string) => {
      await o.onCapture?.(source.id);
      visits.push(source.id);
      const came = o.captureState?.() ?? "ok";
      if (came !== "ok") return { state: came, reason: came === "walled" ? "a challenge page stopped the read" : "the read failed", woke: false };
      return {
        state: "ok",
        reason: null,
        woke: false,
        capture: {
          source: source.id,
          kind: "page",
          url: `https://${source.id}.example/`,
          finalUrl: `https://${source.id}.example/`,
          title: source.id,
          capturedAt: new Date(clock).toISOString().replace(/^\d{4}-\d\d-\d\d/, day),
          text: "x",
          bytes: 1,
          truncated: false,
          scroll: { steps: 0, settled: true },
          links: [{ n: 1, url: `https://${source.id}.example/${day}/1`, text: "one" }],
        },
      };
    }) as never,
    organise: (async (input: { capture: { source: string } }) => {
      models.push(input.capture.source);
      return {
        output: {
          source: input.capture.source,
          model: "m",
          thinkingBudget: 1,
          generatedAt: new Date(clock).toISOString(),
          articles: [{ n: 1, line: o.line?.(input.capture.source) ?? `${input.capture.source} says Zed Person wrote to a.b@example.com` }],
          drudge: { splash: [], rows: [], singles: [] },
        },
        usage: { promptTokens: 1, outputTokens: 1, thinkingTokens: 1 },
        latencyMs: 1,
        dropped: 0,
        shapeBent: 0,
        narrativeCoverage: 0,
        backgroundBytes: 0,
      };
    }) as never,
  });
  const made = { name, store, pages, visits, models, events, writes, root };
  nodes.push(made);
  return made;
}
const docsOf = () => [...hosted.keys()].filter((path) => path.startsWith(`days/${DAY}/sources/`)).sort();
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

beforeEach(() => {
  failNext = () => null;
  lateCalls = [];
  clock = T0;
  hosted = new Map();
  cloud = new Map();
  version = 0;
  dirs = [];
});
afterEach(async () => {
  await settle();
  for (const n of nodes) n.pages.stop();
  nodes = [];
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});


const ASK_ID = `front.${DAY}.gamma`;
const minute = 60_000;
const runnerOf = (n: Node) => n.pages.page("front")!.runner;
const gammaDef = (block: FrontPageConfig) => sourceDef(block, block.sources.find((s) => s.id === "gamma")!);
const askFor = (block: FrontPageConfig, by = "linuxbox", id = "gamma", profile = "nytimes") => ({ id: `front.${DAY}.${id}`, page: "front", day: DAY, source: id, profile, why: "held_elsewhere" as const, def: gammaDef(block), by });
/** A final answer as the answerer's one update leaves it (written straight: a create may only be queued, withdrawn or refused). */
const putAnswer = (id: string, fields: Record<string, unknown>) => cloud.set(`users/u1/bridge/v1/sourceAnswers/${id}`, { data: { at: new Date(clock).toISOString(), ...fields }, version: ++version });
const pairEvents = (n: Node, type: string) => n.events.filter((e) => e.type === type);

/** The pair of nodes: linuxbox holds the page's job, the mini holds nytimes. Nothing moves by itself: the tests run the asker, let the mini look, and tick. */
function pair(opts: { pair?: boolean; standby?: "wait" | "visit"; miniBlock?: FrontPageConfig; signedIn?: boolean; mini?: Partial<Options>; linuxbox?: Partial<Options> } = {}) {
  const block = baseBlock(opts.pair ?? true, opts.signedIn ?? true);
  const mini = node("mini", { block: opts.miniBlock ?? block, holds: ["nytimes"], ...opts.mini });
  const linuxbox = node("linuxbox", { block, blocked: ["nytimes"], standby: opts.standby ?? "wait", ...opts.linuxbox });
  mini.pages.startPair();
  return { mini, linuxbox, block };
}

describe("the pair is off unless front_page.source_pair is set", () => {
  it("writes no ask, and the source is passed over as it was", async () => {
    const { linuxbox, mini } = pair({ pair: false });
    await runnerOf(linuxbox).runAll("schedule");
    await settle();
    expect(asks()).toEqual([]);
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
    await mini.pages.pairPoll();
    expect(answers()).toEqual([]);
    expect(mini.visits).toEqual([]);
  });
});

describe("a source on an identity another node holds", () => {
  it("is asked of it, read there once, and its output taken in as the day's, the day published again", async () => {
    const { linuxbox, mini } = pair();
    await runnerOf(linuxbox).runAll("schedule");
    await settle();
    // The page was published without it first: the run did not wait.
    expect(docsOf()).toEqual([`days/${DAY}/sources/alpha`]);
    expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
    // The ask: ids {page}.{day}.{source}; what, which identity, why, the definition, who; no text of any page. Never changed after.
    const [askPath, ask] = asks()[0]!;
    expect(askPath).toBe(`users/u1/bridge/v1/sourceAsks/${ASK_ID}`);
    expect(Object.keys(ask.data).sort()).toEqual(["at", "by", "day", "def", "expireAt", "page", "profile", "source", "why"]);
    expect(ask.data).toMatchObject({ page: "front", day: DAY, source: "gamma", profile: "nytimes", why: "held_elsewhere", by: "linuxbox" });
    const askVersion = cloud.get(askPath)!.version;
    expect(answers()).toEqual([]);
    await mini.pages.pairPoll();
    // The answer: one document, final, from the node that holds it; the output and when it was read, nothing of the capture.
    const [answerPath, answer] = answers()[0]!;
    expect(answerPath).toBe(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`);
    expect(answer.data["node"]).toBe("mini");
    expect(answer.data["status"]).toBe("done");
    expect(Object.keys(answer.data).sort()).toEqual(["at", "capturedAt", "expireAt", "node", "output", "status"]);
    // 35 hours, which the rules (36) allow.
    expect(Date.parse(answer.data["expireAt"] as string) - T0).toBe(35 * 60 * minute);
    expect(Date.parse(ask.data["expireAt"] as string) - T0).toBe(35 * 60 * minute);
    // Read once, there; one model call there, none here.
    expect(mini.visits).toEqual(["gamma"]);
    expect(mini.models).toEqual(["gamma"]);
    expect(linuxbox.visits).toEqual(["alpha"]);
    // The next tick takes it in: the output, the run row, the index rows, and the day published again with it.
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    const parts = linuxbox.pages.page("front")!;
    const output = parts.files.readOutput(DAY, "gamma")!;
    expect(output.model).toBe("made on mini: m");
    expect(output.articles[0]!.line).toBe("gamma says [reader] wrote to [email]");
    expect(output.links).toEqual([{ n: 1, url: `https://gamma.example/${DAY}/1`, text: "one" }]);
    const run = linuxbox.store.latestFrontPageRun("gamma", DAY)!;
    expect(run.state).toBe("ok");
    expect(run.reason).toMatch(/^made on mini at 2026-12-24T/);
    expect(linuxbox.store.frontPageIndexed("gamma", DAY)).toBeTruthy();
    expect(runnerOf(linuxbox).passedOver(DAY)).toEqual([]);
    expect(docsOf()).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/gamma`]);
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(linuxbox.models).toEqual(["alpha"]);
    expect(cloud.get(askPath)!.version).toBe(askVersion);
  });

  it("card NR1: a source marked `refuses_here` here is asked of the other machine as any passed-over source is, read there once, never opened here, and the page has the day", async () => {
    for (const blocked of [["nytimes"], []]) {
      cloud.clear();
      const plain = baseBlock(true, false);
      const marked: FrontPageConfig = { ...plain, sources: plain.sources.map((s) => (s.id === "gamma" ? { ...s, refuses_here: true } : s)) };
      const { linuxbox, mini } = pair({ signedIn: false, linuxbox: { block: marked, blocked } });
      await runnerOf(linuxbox).runAll("schedule");
      await settle();
      // The ask is written (the definition does not hold the mark, so the mini's own is the same), and nothing is opened here for it.
      expect(asks().map(([path]) => path)).toEqual([`users/u1/bridge/v1/sourceAsks/${ASK_ID}`]);
      expect(linuxbox.visits).toEqual(["alpha"]);
      await mini.pages.pairPoll();
      expect(answers()[0]![1].data["status"]).toBe("done");
      expect(mini.visits).toEqual(["gamma"]);
      clock += minute;
      await runnerOf(linuxbox).tick();
      await settle();
      expect(linuxbox.visits).toEqual(["alpha"]);
      expect(linuxbox.pages.page("front")!.files.readOutput(DAY, "gamma")!.model).toBe("made on mini: m");
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok" });
      expect(docsOf()).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/gamma`]);
      for (const n of nodes) rmSync(n.root, { recursive: true, force: true });
      nodes = [];
      hosted.clear();
    }
  });

  it("the run ends at once: no wait for an answer, whatever the other node's state or the clocks", async () => {
    const { linuxbox } = pair();
    const before = clock;
    await runnerOf(linuxbox).runAll("schedule");
    expect(clock).toBe(before);
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(runnerOf(linuxbox).status.running).toBe(false);
    expect(asks()).toHaveLength(1);
  });

  it("counts as a good day for card QF1: the run row is `ok`, so the last good time is the import's", async () => {
    const { linuxbox, mini } = pair();
    await runnerOf(linuxbox).runAll("schedule");
    await mini.pages.pairPoll();
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    const run = linuxbox.store.latestFrontPageRun("gamma", DAY)!;
    expect(run.state).toBe("ok");
    const config = { ...parseConfig(configYaml(() => undefined)), front_page: baseBlock(true) };
    const registry = { store: linuxbox.store, record: () => undefined, firstSignInWaits: () => false } as never;
    const failing = new Failing({ registry, config: () => config, mine: () => true });
    // Four days on, with nothing read since, it fails: and its last good day is the one the other node made.
    failing.look(clock + 4 * 86_400_000);
    const row = linuxbox.store.lastGood().find((r) => r.kind === "page-source" && r.name === "front:gamma")!;
    expect(row.good_at).not.toBeNull();
    expect(Date.parse(row.good_at!)).toBeGreaterThanOrEqual(T0);
    expect(failing.items.find((i) => i.name === "front:gamma")?.good_at).toBe(row.good_at);
    const fresh = new Failing({ registry, config: () => config, mine: () => true });
    expect(fresh.look(clock + 86_400_000).some((i) => i.name === "front:gamma")).toBe(false);
  });

  it("a job that moves to the answering node the same day finds its own run rows and reads nothing again", async () => {
    const { linuxbox, mini } = pair();
    await runnerOf(linuxbox).runAll("schedule");
    await mini.pages.pairPoll();
    await settle();
    expect(mini.visits).toEqual(["gamma"]);
    const adapter = (n: Node) => pageAdapter({ entry: () => n.pages.entries()[0]!, parts: () => n.pages.page("front"), store: n.store, now: () => new Date(clock) })!;
    const state = adapter(linuxbox).export();
    adapter(mini).import(state, { node: "linuxbox" } as never);
    const runner = runnerOf(mini);
    for (let i = 0; i < 3; i++) {
      await runner.tick();
      await runner.catchUp();
      await settle();
    }
    expect(mini.visits).toEqual(["gamma"]);
    expect(mini.models).toEqual(["gamma"]);
    expect(mini.store.latestFrontPageRun("gamma", DAY)?.state).toBe("ok");
    expect(mini.store.latestFrontPageRun("alpha", DAY)?.reason).toMatch(/restored from the published copy/);
  });

  it("is asked before the asker's own first source is read", async () => {
    const { linuxbox } = pair();
    const order: string[] = [];
    const push = linuxbox.visits.push.bind(linuxbox.visits);
    linuxbox.visits.push = (...items: string[]) => {
      order.push(`visit ${items[0]} (asks ${asks().length})`);
      return push(...items);
    };
    await runnerOf(linuxbox).runAll("schedule");
    expect(order[0]).toBe("visit alpha (asks 1)");
  });

  it("is asked as the run's own rule counts a row: a source the daemon stopped on, or whose request never left, has had no read", async () => {
    const { linuxbox } = pair();
    const id = linuxbox.store.startFrontPageRun("gamma", DAY, new Date(clock).toISOString(), "m");
    linuxbox.store.finishFrontPageRun(id, { state: "failed", reason: DAEMON_STOPPED, woke: false, finished_at: new Date(clock).toISOString() });
    await runnerOf(linuxbox).runAll("schedule");
    expect(asks()).toHaveLength(1);
  });

  it("is never asked for with an id the rules would refuse, or when the source has a run today", async () => {
    const block = baseBlock(true);
    const asker = new SourceAsker({ store: pairStore(), node: () => "linuxbox", enabled: () => true, now: () => clock });
    const long = { ...block.sources[1]!, id: "g".repeat(65) };
    expect((await asker.ensure("front", DAY, long, block)).kind).toBe("none");
    expect(asks()).toEqual([]);
    const { linuxbox } = pair();
    const id = linuxbox.store.startFrontPageRun("gamma", DAY, new Date(clock).toISOString(), "m");
    linuxbox.store.finishFrontPageRun(id, { state: "failed", reason: "boom", woke: false, finished_at: new Date(clock).toISOString() });
    await runnerOf(linuxbox).runAll("schedule");
    expect(asks()).toEqual([]);
  });
});

describe("when nobody answers", () => {
  it("the ask stands two hours: nothing is read and nothing written meanwhile, then the asker withdraws and goes on as it would without the pair", async () => {
    const { linuxbox } = pair({ standby: "visit", signedIn: false });
    await runnerOf(linuxbox).runAll("schedule");
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    clock += ASK_STAND_MS - 5 * minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(answers()).toEqual([]);
    clock += 7 * minute;
    await runnerOf(linuxbox).tick();
    await settle();
    // The withdrawal is a create on the answer document, from the asker; the ask itself is not changed.
    expect(answers()[0]![1].data).toMatchObject({ node: "linuxbox", status: "withdrawn" });
    expect(asks()[0]![1].data["withdrawn"]).toBeUndefined();
    expect(linuxbox.visits).toEqual(["alpha", "gamma"]);
    expect(linuxbox.store.latestFrontPageRun("gamma", DAY)?.reason).toMatch(/as the standby/);
    expect(pairEvents(linuxbox, "front_page.pair_over")).toHaveLength(1);
  });

  it("with no visit to be made it stays passed over, as without the pair (then HB3)", async () => {
    const { linuxbox } = pair({ standby: "wait" });
    await runnerOf(linuxbox).runAll("schedule");
    clock += ASK_STAND_MS + 5 * minute;
    for (let i = 0; i < 3; i++) await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toBeNull();
    expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
  });

  it("P4: an ask that has ended is looked at no more, and its event is written once", async () => {
    const { linuxbox } = pair();
    await runnerOf(linuxbox).runAll("schedule");
    await pairStore().createAnswer(ASK_ID, "mini", { status: "refused", why: "no_model" }, clock);
    clock += minute;
    await runnerOf(linuxbox).tick();
    expect(pairEvents(linuxbox, "front_page.pair_over")).toHaveLength(1);
    let reads = 0;
    const real = fake.get;
    fake.get = async (p, o) => {
      reads++;
      return real(p, o);
    };
    try {
      for (let i = 0; i < 10; i++) {
        clock += minute;
        await runnerOf(linuxbox).tick();
      }
    } finally {
      fake.get = real;
    }
    expect(reads).toBe(0);
    expect(pairEvents(linuxbox, "front_page.pair_over")).toHaveLength(1);
  });

  it("a claim that goes quiet is given up for dead only 30 minutes after the asker first saw it, by its own elapsed time: one made at 1 h 59 min has its half hour", async () => {
    const { linuxbox } = pair({ standby: "visit", signedIn: false });
    await runnerOf(linuxbox).runAll("schedule");
    clock += ASK_STAND_MS - minute;
    await pairStore().createAnswer(ASK_ID, "mini", { status: "queued" }, clock);
    // The answer's own time is nothing to the asker: a claim stamped hours ago is as new as the first sight of it.
    cloud.set(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`, { data: { ...cloud.get(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`)!.data, at: new Date(T0 - 5 * 60 * minute).toISOString() }, version: ++version });
    await runnerOf(linuxbox).tick();
    clock += 2 * minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    clock += CLAIM_LIMIT_MS - 4 * minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    clock += 3 * minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha", "gamma"]);
    expect(CLAIM_LIMIT_MS).toBe(30 * minute);
  });

  it("a refusal (the answerer's definition of the source is not the asker's) ends the ask: passed over as without the pair", async () => {
    const other = baseBlock(true);
    other.sources = other.sources.map((s) => (s.id === "gamma" ? { ...s, url: "https://www.nytimes.com/section/world" } : s));
    const { linuxbox, mini } = pair({ miniBlock: other });
    await runnerOf(linuxbox).runAll("schedule");
    await mini.pages.pairPoll();
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(answers()[0]![1].data).toMatchObject({ node: "mini", status: "refused", why: "not_same_source" });
    expect(mini.visits).toEqual([]);
    expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toBeNull();
    expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
  });
});

describe("one write decides who reads", () => {
  it("a claim and a withdrawal at once: exactly one is created", async () => {
    const store = pairStore();
    const block = baseBlock(true);
    await store.createAsk(askFor(block), clock);
    const asker = new SourceAsker({ store, node: () => "linuxbox", enabled: () => true, now: () => clock });
    const [claim, release] = await Promise.all([store.createAnswer(ASK_ID, "mini", { status: "queued" }, clock), asker.release("front", DAY, "gamma")]);
    expect([claim !== null, release === "won"].filter(Boolean)).toHaveLength(1);
    expect(answers()).toHaveLength(1);
  });

  it("P1: the answerer's queue is busy: it claims nothing at once, the ask stands out its time, the asker withdraws and reads, and the answerer never reads it", async () => {
    const { linuxbox, mini } = pair({ standby: "visit", signedIn: false });
    let free!: () => void;
    void mini.pages.queue.run(() => new Promise<void>((resolve) => (free = resolve)) as never);
    await runnerOf(linuxbox).runAll("schedule");
    const polling = mini.pages.pairPoll();
    await settle();
    // Not claimed at the sight of the ask: the claim is made when the queue lets the read through.
    expect(answers()).toEqual([]);
    clock += ASK_STAND_MS + 5 * minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(answers()[0]![1].data).toMatchObject({ node: "linuxbox", status: "withdrawn" });
    expect(linuxbox.visits).toEqual(["alpha", "gamma"]);
    free();
    await polling;
    await settle();
    expect(mini.visits).toEqual([]);
    expect(answers()).toHaveLength(1);
  });

  it("the withdrawal lands between the answerer's look and its claim: the claim is refused by the one create, and nothing is read", async () => {
    const { linuxbox, mini } = pair({ standby: "visit", signedIn: false });
    await runnerOf(linuxbox).runAll("schedule");
    const commit = fake.commit;
    let once = true;
    fake.commit = async (p, d, o) => {
      if (once && d["status"] === "queued") {
        once = false;
        await commit(p, { node: "linuxbox", status: "withdrawn", expireAt: new Date(clock + minute) }, { exists: false, serverTimestamps: ["at"] });
      }
      return commit(p, d, o);
    };
    try {
      await mini.pages.pairPoll();
    } finally {
      fake.commit = commit;
    }
    await settle();
    expect(answers()[0]![1].data).toMatchObject({ node: "linuxbox", status: "withdrawn" });
    expect(mini.visits).toEqual([]);
    expect(mini.models).toEqual([]);
  });

  it("P2: two asks: the second is not claimed while the first is being read, and each is read once, by the answerer, in the order asked", async () => {
    const block = baseBlock(true, false);
    block.sources.push({ ...block.sources.find((s) => s.id === "gamma")!, id: "delta", url: "https://delta.example/" } as never);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const mini = node("mini", { block, holds: ["nytimes"], onCapture: async (id) => (id === "gamma" ? gate : undefined) });
    const linuxbox = node("linuxbox", { block, blocked: ["nytimes"], standby: "visit" });
    mini.pages.startPair();
    await runnerOf(linuxbox).runAll("schedule");
    const polling = mini.pages.pairPoll();
    await settle();
    // The first is claimed and being read; nothing is written for the second yet, so the asker's withdrawal of it would win.
    expect(answers().map(([p, d]) => [p.split(".").at(-1), d.data["status"]])).toEqual([["gamma", "queued"]]);
    release();
    await polling;
    await settle();
    expect(answers().map(([p, d]) => [p.split(".").at(-1), d.data["status"]])).toEqual([["gamma", "done"], ["delta", "done"]]);
    expect(mini.visits).toEqual(["gamma", "delta"]);
    expect(linuxbox.visits).toEqual(["alpha"]);
  });

  it("P3: a failed look at the answer is no answer: it is looked at again, and the source is not read in the meantime", async () => {
    const { linuxbox } = pair({ standby: "visit", signedIn: false });
    await runnerOf(linuxbox).runAll("schedule");
    await pairStore().createAnswer(ASK_ID, "mini", { status: "queued" }, clock);
    const real = fake.get;
    fake.get = async (p, o) => {
      if (p.includes("sourceAnswers")) throw new Error("UNAVAILABLE");
      return real(p, o);
    };
    try {
      clock += minute;
      await runnerOf(linuxbox).tick();
      clock += minute;
      await runnerOf(linuxbox).tick();
    } finally {
      fake.get = real;
    }
    expect(linuxbox.visits).toEqual(["alpha"]);
    // Said once, not at each tick.
    expect(pairEvents(linuxbox, "front_page.pair_failed")).toHaveLength(1);
    // The answer there at the next look is taken.
    const output = JSON.stringify({ source: "gamma", model: "m", articles: [{ n: 1, line: "later" }], drudge: { splash: [], rows: [], singles: [] }, generatedAt: "x", thinkingBudget: 1 });
    const there = cloud.get(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`)!;
    cloud.set(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`, { data: { ...there.data, status: "done", output, capturedAt: `${DAY}T10:20:00.000Z` }, version: there.version + 1 });
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.pages.page("front")!.files.readOutput(DAY, "gamma")?.model).toBe("made on mini: m");
    expect(linuxbox.visits).toEqual(["alpha"]);
  });

  it("P5: the identity cannot be used when the claim is to be made (a take-over's wait): the answerer stays silent and looks again, and answers when it can", async () => {
    let blockedNow = true;
    const { linuxbox, mini } = pair({ mini: { pairBlocked: () => blockedNow } });
    await runnerOf(linuxbox).runAll("schedule");
    await mini.pages.pairPoll();
    await mini.pages.pairPoll();
    // Silent: no refusal of any kind, no claim, no read.
    expect(answers()).toEqual([]);
    expect(mini.visits).toEqual([]);
    blockedNow = false;
    await mini.pages.pairPoll();
    await settle();
    expect(answers()[0]![1].data["status"]).toBe("done");
    expect(mini.visits).toEqual(["gamma"]);
  });

  it("P5b: the identity goes between the sight of the ask and the claim: nothing is claimed or read, the ask is looked at again", async () => {
    let held = true;
    const { linuxbox, mini } = pair({ mini: { notHolding: () => !held } });
    await runnerOf(linuxbox).runAll("schedule");
    const real = fake.get;
    let reads = 0;
    // The answerer holds when it sees the ask and does not by the time it claims.
    fake.get = async (p, o) => {
      if (p.includes("sourceAnswers") && ++reads === 2) held = false;
      return real(p, o);
    };
    try {
      await mini.pages.pairPoll();
    } finally {
      fake.get = real;
    }
    expect(answers()).toEqual([]);
    expect(mini.visits).toEqual([]);
    held = true;
    await mini.pages.pairPoll();
    await settle();
    expect(answers()[0]![1].data["status"]).toBe("done");
    expect(mini.visits).toEqual(["gamma"]);
  });

  it("P6: the identity comes to the asker while the other node is reading: the answer is waited for and taken, not read twice", async () => {
    const blockedSet = new Set(["nytimes"]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const block = baseBlock(true, false);
    const mini = node("mini", { block, holds: ["nytimes"], onCapture: async () => gate });
    const linuxbox = node("linuxbox", { block, blockedSet, standby: "wait" });
    mini.pages.startPair();
    await runnerOf(linuxbox).runAll("schedule");
    const polling = mini.pages.pairPoll();
    await settle();
    expect(answers()[0]![1].data["status"]).toBe("queued");
    blockedSet.clear();
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    release();
    await polling;
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(mini.visits).toEqual(["gamma"]);
    expect(linuxbox.store.latestFrontPageRun("gamma", DAY)?.reason).toMatch(/^made on mini/);
  });

  it("P6b: the identity comes to the asker and no node has claimed: the asker withdraws at once and reads it itself; the answerer then claims nothing", async () => {
    const blockedSet = new Set(["nytimes"]);
    const block = baseBlock(true, false);
    const mini = node("mini", { block, holds: ["nytimes"] });
    const linuxbox = node("linuxbox", { block, blockedSet, standby: "wait" });
    mini.pages.startPair();
    await runnerOf(linuxbox).runAll("schedule");
    blockedSet.clear();
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(answers()[0]![1].data).toMatchObject({ node: "linuxbox", status: "withdrawn" });
    expect(linuxbox.visits).toEqual(["alpha", "gamma"]);
    await mini.pages.pairPoll();
    await settle();
    expect(mini.visits).toEqual([]);
    expect(answers()).toHaveLength(1);
  });

  it("an answer that is there is taken even if the identity came over meanwhile", async () => {
    const blockedSet = new Set(["nytimes"]);
    const block = baseBlock(true, false);
    const mini = node("mini", { block, holds: ["nytimes"] });
    const linuxbox = node("linuxbox", { block, blockedSet, standby: "wait" });
    mini.pages.startPair();
    await runnerOf(linuxbox).runAll("schedule");
    await mini.pages.pairPoll();
    blockedSet.clear();
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(linuxbox.store.latestFrontPageRun("gamma", DAY)?.reason).toMatch(/^made on mini/);
  });

  it("P8: the job is lost after the run: the ticks look at nothing", async () => {
    let gone = false;
    const { linuxbox } = pair({ linuxbox: { lost: () => gone } });
    await runnerOf(linuxbox).runAll("schedule");
    gone = true;
    let reads = 0;
    const real = fake.get;
    fake.get = async (p, o) => {
      reads++;
      return real(p, o);
    };
    try {
      for (let i = 0; i < 3; i++) {
        clock += minute;
        await runnerOf(linuxbox).tick();
      }
    } finally {
      fake.get = real;
    }
    expect(reads).toBe(0);
  });

  it("P9: the answerer restarts after its read and before the answer: it finishes its own claim from the day's output, no second read", async () => {
    const block = baseBlock(true, false);
    const mini = node("mini", { block, holds: ["nytimes"] });
    await pairStore().createAsk(askFor(block), clock);
    const commit = fake.commit;
    let once = true;
    fake.commit = async (p, d, o) => {
      if (once && d["status"] === "done") {
        once = false;
        throw new Error("stopped");
      }
      return commit(p, d, o);
    };
    mini.pages.startPair();
    await mini.pages.pairPoll();
    fake.commit = commit;
    expect(answers()[0]![1].data["status"]).toBe("queued");
    mini.pages.stop();
    mini.pages.startPair();
    await mini.pages.pairPoll();
    await settle();
    expect(mini.visits).toEqual(["gamma"]);
    expect(mini.models).toEqual(["gamma"]);
    expect(answers()[0]![1].data["status"]).toBe("done");
  });
});

describe("a source that ends in a wall or a failure through the pair", () => {
  it("is left by the asker, which writes the end as a run row of its own from the fixed word, so that it is named; the node's words never cross", async () => {
    const { linuxbox, mini } = pair({ signedIn: false });
    // The answerer's read ends at a challenge page whose address is in its reason.
    const capture = (async () => ({ state: "walled", reason: "challenge at https://www.nytimes.com/private?token=abc", woke: false })) as never;
    const walled = new FrontPages({
      registry: { store: mini.store, record: () => undefined } as unknown as Registry,
      secrets: { resolve: async () => "k" },
      root: mkdtempSync(join(tmpdir(), "ln1-wall-")),
      config: () => ({ front_page: baseBlock(true, false), pages: [] }),
      writer: async () => ({ write: async () => undefined, read: async () => null }),
      record: () => undefined,
      jobBlocked: () => null,
      capture,
      organise: (async () => {
        throw new Error("never");
      }) as never,
      now: () => new Date(clock),
      node: () => "mini",
      pair: { store: pairStore(), holds: () => true, blocked: () => false },
    });
    mini.pages.stop();
    walled.startPair();
    await runnerOf(linuxbox).runAll("schedule");
    await walled.pairPoll();
    walled.stop();
    const answer = answers()[0]![1].data;
    expect(answer).toMatchObject({ node: "mini", status: "walled", why: "wall" });
    expect(JSON.stringify(answer)).not.toContain("private");
    clock += minute;
    await runnerOf(linuxbox).tick();
    await settle();
    const run = linuxbox.store.latestFrontPageRun("gamma", DAY)!;
    expect(run.state).toBe("walled");
    expect(run.reason).toBe("a challenge page stopped the read on mini");
    expect(linuxbox.visits).toEqual(["alpha"]);
    // QF1 on the asker names it after the limit: the job's holder is the node that names a page's sources.
    const config = { ...parseConfig(configYaml(() => undefined)), front_page: baseBlock(true, false) };
    const registry = { store: linuxbox.store, record: () => undefined, firstSignInWaits: () => false } as never;
    const failing = new Failing({ registry, config: () => config, mine: () => true });
    const items = failing.look(clock + 9 * 86_400_000);
    expect(items.some((i) => i.name === "front:gamma")).toBe(true);
    // Said once.
    expect(pairEvents(linuxbox, "front_page.pair_over")).toHaveLength(1);
  });

  it("a sign-in or a failure is a word of its own", async () => {
    for (const [reason, word, said] of [
      ["the site asks you to sign in at https://x.example/login?u=a", "sign_in", "signed out on mini"],
      ["timeout reading https://x.example/", "failed", "the read on mini failed"],
    ] as const) {
      cloud = new Map();
      const block = baseBlock(true, false);
      const asker = new SourceAsker({ store: pairStore(), node: () => "linuxbox", enabled: () => true, now: () => clock });
      await asker.ensure("front", DAY, block.sources[1]!, block);
      putAnswer(ASK_ID, { node: "mini", status: "failed", why: word });
      const state = await asker.state("front", DAY, "gamma");
      expect(state).toMatchObject({ kind: "over", ended: { node: "mini", word } });
      expect(JSON.stringify(state)).not.toContain("x.example");
      expect(said).toBeTruthy();
      expect(reason).toBeTruthy();
    }
  });
});

describe("the answerer", () => {
  it("answers only an ask about an identity it holds, from another node, for today: one for another day is left in silence", async () => {
    const block = baseBlock(true);
    const mini = node("mini", { block, holds: ["nytimes"] });
    mini.pages.startPair();
    const store = pairStore();
    await store.createAsk(askFor(block, "mini"), clock); // its own
    await store.createAsk({ ...askFor(block, "linuxbox", "alpha", "anon") }, clock); // an identity it does not hold
    await store.createAsk({ ...askFor(block), id: `front.2026-12-23.gamma`, day: "2026-12-23" }, clock); // yesterday's
    await mini.pages.pairPoll();
    expect(answers()).toEqual([]);
    expect(mini.visits).toEqual([]);
  });

  it("makes one read and one model call a source and day, whoever asks again", async () => {
    const block = baseBlock(true);
    const mini = node("mini", { block, holds: ["nytimes"] });
    mini.pages.startPair();
    const store = pairStore();
    await store.createAsk(askFor(block), clock);
    await mini.pages.pairPoll();
    await store.createAsk({ ...askFor(block, "macbook"), id: `front.${DAY}.gamma-again` }, clock);
    await mini.pages.pairPoll();
    expect(mini.visits).toEqual(["gamma"]);
    expect(mini.models).toEqual(["gamma"]);
    expect(answers()).toHaveLength(2);
    expect(answers().every(([, a]) => a.data["status"] === "done")).toBe(true);
  });

  it("claims nothing for an ask whose answer is there (a withdrawal), nor one whose time is up", async () => {
    const block = baseBlock(true, false);
    const mini = node("mini", { block, holds: ["nytimes"] });
    mini.pages.startPair();
    const store = pairStore();
    await store.createAsk(askFor(block), clock);
    await store.createAnswer(ASK_ID, "linuxbox", { status: "withdrawn" }, clock);
    await mini.pages.pairPoll();
    expect(mini.visits).toEqual([]);
    expect(answers()).toHaveLength(1);
    await store.createAsk({ ...askFor(block, "linuxbox", "alpha", "nytimes"), id: `front.${DAY}.alpha2`, source: "alpha" }, clock);
    clock += ASK_STAND_MS + minute;
    await mini.pages.pairPoll();
    expect(answers()).toHaveLength(1);
  });

  it("answers a failure by one word and never by text", async () => {
    const block = baseBlock(true, false);
    const mini = node("mini", { block, holds: ["nytimes"], onCapture: async () => undefined });
    mini.pages.startPair();
    mini.pages.stop();
    const failing = new FrontPages({
      registry: { store: new Store(":memory:"), record: () => undefined } as unknown as Registry,
      secrets: { resolve: async () => "k" },
      root: mkdtempSync(join(tmpdir(), "ln1-fail-")),
      config: () => ({ front_page: block, pages: [] }),
      writer: async () => ({ write: async () => undefined, read: async () => null }),
      record: () => undefined,
      jobBlocked: () => null,
      capture: (async () => ({ state: "failed", reason: "the sign-in page at https://www.nytimes.com/login?next=/private asked you to sign in", woke: false })) as never,
      organise: (async () => {
        throw new Error("never");
      }) as never,
      now: () => new Date(clock),
      node: () => "mini",
      pair: { store: pairStore(), holds: () => true, blocked: () => false },
    });
    failing.startPair();
    await pairStore().createAsk(askFor(block), clock);
    await failing.pairPoll();
    failing.stop();
    expect(answers()[0]![1].data).toMatchObject({ node: "mini", status: "failed", why: "sign_in" });
    expect(answers()[0]![1].data["output"]).toBeUndefined();
    expect(JSON.stringify(answers()[0]![1].data)).not.toContain("private");
  });
});

describe("the asker", () => {
  const block = baseBlock(true);
  const gamma = block.sources[1]!;
  const make = (name = "linuxbox") => new SourceAsker({ store: pairStore(), node: () => name, enabled: () => true, now: () => clock });

  it("reads the day's ask first, whoever made it; the ask's time is counted from the ask", async () => {
    const asker = make();
    expect((await asker.ensure("front", DAY, gamma, block)).kind).toBe("open");
    clock += 4 * minute;
    const later = make("macbook");
    expect(await later.ensure("front", DAY, gamma, block)).toEqual({ kind: "open", queued: false });
    expect(asks()).toHaveLength(1);
    clock += ASK_STAND_MS;
    expect((await later.state("front", DAY, "gamma")).kind).toBe("stood");
    // Another node's ask is not the later node's to withdraw.
    expect(await later.state("front", DAY, "gamma")).toEqual({ kind: "stood", ours: false });
    expect(await later.release("front", DAY, "gamma")).toBe("lost");
    expect(await asker.release("front", DAY, "gamma")).toBe("won");
    expect((await asker.state("front", DAY, "gamma")).kind).toBe("over");
  });

  it("a done answer is taken; a refused one is over with its word", async () => {
    const asker = make();
    await asker.ensure("front", DAY, gamma, block);
    await pairStore().createAnswer(ASK_ID, "mini", { status: "refused", why: "no_model" }, clock);
    expect(await asker.state("front", DAY, "gamma")).toEqual({ kind: "over", why: "mini: refused (no_model)" });
  });

  it("a word that is not of the vocabulary is not said anywhere", async () => {
    const asker = make();
    await asker.ensure("front", DAY, gamma, block);
    cloud.set(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`, { data: { node: "mini", status: "failed", why: "https://x.example/secret?token=abc", at: new Date(clock).toISOString() }, version: 99 });
    const state = await asker.state("front", DAY, "gamma");
    expect(JSON.stringify(state)).not.toContain("secret");
    expect(state).toMatchObject({ kind: "over", ended: { node: "mini", word: "failed" } });
  });

  it("is never enabled without the flag or the bridge", async () => {
    expect(new SourceAsker({ store: pairStore(), node: () => "x", enabled: () => false }).enabled()).toBe(false);
    expect(new SourceAsker({ store: new SourcePairStore(() => null), node: () => "x", enabled: () => true }).enabled()).toBe(false);
  });
});

describe("LN1d's second round", () => {
  it("a create is only ever queued, withdrawn or refused: a final answer is the one update of a claim, and output and capturedAt never come at a create", async () => {
    const creates: Record<string, unknown>[] = [];
    const commit = fake.commit;
    fake.commit = async (p, d, o) => {
      if (p.includes("sourceAnswers") && o?.exists === false) creates.push(d);
      return commit(p, d, o);
    };
    try {
      const { linuxbox, mini } = pair();
      await runnerOf(linuxbox).runAll("schedule");
      await mini.pages.pairPoll();
    } finally {
      fake.commit = commit;
    }
    expect(creates).toHaveLength(1);
    for (const data of creates) {
      expect(["queued", "withdrawn", "refused"]).toContain(data["status"]);
      expect(data["output"]).toBeUndefined();
      expect(data["capturedAt"]).toBeUndefined();
    }
    expect(answers()[0]![1].data["status"]).toBe("done");
  });

  it("an output past 900,000 bytes (not characters) ends as failed, too_large; the asker says so in its own row", async () => {
    const block = baseBlock(true, false);
    // 500,000 characters of two bytes each: under the limit counted in characters, over it in bytes.
    const line = "é".repeat(500_000);
    const mini = node("mini", { block, holds: ["nytimes"], line: () => line });
    const linuxbox = node("linuxbox", { block, blocked: ["nytimes"], standby: "wait" });
    mini.pages.startPair();
    await runnerOf(linuxbox).runAll("schedule");
    await mini.pages.pairPoll();
    await settle();
    expect(line.length).toBeLessThan(MAX_OUTPUT_BYTES);
    expect(answers()[0]![1].data).toMatchObject({ node: "mini", status: "failed", why: "too_large" });
    expect(answers()[0]![1].data["output"]).toBeUndefined();
    clock += minute;
    await runnerOf(linuxbox).tick();
    expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "failed", reason: "the page made on mini was too large to send" });
  });

  it("after the answerer's restart: a claim under a quarter of an hour old with no output is read again; an older one ends failed", async () => {
    for (const [age, visits, status] of [[14 * minute, ["gamma"], "done"], [15 * minute, [], "failed"], [40 * minute, [], "failed"]] as const) {
      cloud = new Map();
      const block = baseBlock(true, false);
      const mini = node("mini", { block, holds: ["nytimes"] });
      await pairStore().createAsk(askFor(block), clock);
      await pairStore().createAnswer(ASK_ID, "mini", { status: "queued" }, clock - age);
      cloud.set(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`, { data: { ...cloud.get(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`)!.data, at: new Date(clock - age).toISOString() }, version: ++version });
      // Card LN1e: the claim's time as this machine noted it when it made the claim.
      mini.pages.page("front")!.files.noteClaim(ASK_ID, clock - age);
      mini.pages.startPair();
      await mini.pages.pairPoll();
      await settle();
      expect([mini.visits, answers()[0]![1].data["status"]]).toEqual([visits, status]);
      mini.pages.stop();
    }
  });

  it("when the page's day is over the asker stops: no withdrawal, no read, one event", async () => {
    const { linuxbox } = pair({ standby: "visit", signedIn: false });
    await runnerOf(linuxbox).runAll("schedule");
    expect(runnerOf(linuxbox).pairNote("gamma", DAY)).toBe("the other machine is reading it for this page");
    clock += 20 * 60 * minute + ASK_STAND_MS;
    for (let i = 0; i < 3; i++) {
      await runnerOf(linuxbox).tick();
      await settle();
    }
    expect(answers()).toEqual([]);
    expect(linuxbox.visits).toEqual(["alpha"]);
    expect(pairEvents(linuxbox, "front_page.pair_over").filter((e) => /ended with the other machine's read/.test(e.msg ?? ""))).toHaveLength(1);
  });

  it("a node that no longer holds the page's job imports nothing, withdraws nothing and reads nothing; the job's state goes over", async () => {
    let gone = false;
    const { linuxbox, mini } = pair({ standby: "visit", signedIn: false, linuxbox: { lost: () => gone } });
    await runnerOf(linuxbox).runAll("schedule");
    gone = true;
    // The state that goes over names the source passed over.
    const adapter = pageAdapter({ entry: () => linuxbox.pages.entries()[0]!, parts: () => linuxbox.pages.page("front"), store: linuxbox.store, now: () => new Date(clock) })!;
    expect((adapter.export() as { passedOver: Record<string, string[]> }).passedOver).toEqual({ [DAY]: ["gamma"] });
    await mini.pages.pairPoll();
    clock += ASK_STAND_MS + 5 * minute;
    for (let i = 0; i < 3; i++) {
      await runnerOf(linuxbox).tick();
      await settle();
    }
    expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toBeNull();
    expect(answers().map(([, d]) => d.data["status"])).toEqual(["done"]);
    expect(linuxbox.visits).toEqual(["alpha"]);
  });

  it("one ask a source and day, a Refresh included: a second whole-page read asks nothing more, and the page says the other machine reads it and it is next read tomorrow", async () => {
    const { linuxbox } = pair();
    const runner = runnerOf(linuxbox);
    await runner.runAll("schedule");
    putAnswer(ASK_ID, { node: "mini", status: "refused", why: "no_model" });
    clock += minute;
    await runner.tick();
    await runner.runAll("refresh");
    await runner.runAll("refresh", "gamma");
    expect(asks()).toHaveLength(1);
    expect(answers()).toHaveLength(1);
    expect(runner.pairNote("gamma", DAY)).toBe("the other machine reads it; it was asked today and is next read tomorrow");
    const block = baseBlock(true);
    const view = frontSource(block.sources[1]!, DAY, null, null, null, null, null, runner.pairNote("gamma", DAY));
    expect(view).toMatchObject({ state: "not_read", reason: "the other machine reads it; it was asked today and is next read tomorrow" });
    expect(frontSource(block.sources[1]!, DAY, null, null).reason).toBe("not read yet today");
  });
});

describe("the definition and the output", () => {
  it("the definition changes with what makes the source another source, not with its label", () => {
    const block = baseBlock(true);
    const gamma = block.sources[1]!;
    const was = sourceDef(block, gamma);
    expect(sourceDef(block, { ...gamma, label: "another name" })).toBe(was);
    expect(sourceDef(block, { ...gamma, url: "https://www.nytimes.com/x" })).not.toBe(was);
    expect(sourceDef({ ...block, model: "other" }, gamma)).not.toBe(was);
    expect(sourceDef(block, { ...gamma, language: "es" })).not.toBe(was);
  });

  it("an output is taken only for its own source and shape, by its named fields, and its strings are scrubbed again", () => {
    const good = {
      source: "gamma",
      model: "m",
      generatedAt: "x",
      thinkingBudget: 3,
      articles: [{ n: 1, line: "Zed Person met q@example.org" }],
      drudge: { splash: [{ n: 1, headline: "h" }], rows: [[{ n: 1, headline: "r" }]], singles: [{ n: 1, headline: "s", rank: "caps" }] },
      links: [{ n: 1, url: "https://x/1", text: "Zed Person" }],
    };
    const taken = outputFromAnswer(JSON.stringify({ ...good, evil: "x", narrativeLint: { a: 1 }, extra: { deep: true } }), "gamma", ["Zed Person"], "mini")!;
    expect(taken.model).toBe("made on mini: m");
    expect(taken.articles[0]!.line).toBe("[reader] met [email]");
    expect(taken.links![0]!.text).toBe("[reader]");
    expect(Object.keys(taken).sort()).toEqual(["articles", "drudge", "generatedAt", "links", "model", "source", "thinkingBudget"]);
    expect(outputFromAnswer(JSON.stringify(good), "alpha", [], "mini")).toBeNull();
    expect(outputFromAnswer(JSON.stringify({ ...good, drudge: undefined }), "gamma", [], "mini")).toBeNull();
    expect(outputFromAnswer(JSON.stringify({ ...good, articles: "no" }), "gamma", [], "mini")).toBeNull();
    expect(outputFromAnswer(JSON.stringify({ ...good, articles: [{ n: "1", line: "x" }] }), "gamma", [], "mini")).toBeNull();
    expect(outputFromAnswer(JSON.stringify({ ...good, links: [{ n: 1 }] }), "gamma", [], "mini")).toBeNull();
    expect(outputFromAnswer("not json", "gamma", [], "mini")).toBeNull();
    expect(outputFromAnswer(null, "gamma", [], "mini")).toBeNull();
  });
});

/** The ids and what to expect of the asks, one at a time: the third round of LN1d, from the second reading of 5ffbf435 (its probes made real). */
describe("LN1d, the third round: one read a source and day, whoever asks", () => {
  /** The asker's tick, a minute on. */
  const tickLater = async (n: Node, by = minute) => {
    clock += by;
    await runnerOf(n).tick();
    await settle();
  };

  describe("1: an ask whose create was tried is never taken for no ask", () => {
    /** The store takes the create and the look after it fails: the ask is there, the asker cannot see it. */
    const lookAfterFails = () => {
      let created = false;
      failNext = (op, path) => {
        if (op === "commit" && path.includes("sourceAsks")) {
          created = true;
          return null;
        }
        if (created && op === "get") {
          created = false;
          return "before";
        }
        return null;
      };
    };
    const cases: [string, () => void][] = [
      ["the look after the create fails", lookAfterFails],
      ["the create's answer is lost", () => (failNext = (op, path) => (op === "commit" && path.includes("sourceAsks") ? "after" : null))],
    ];
    for (const [how, arrange] of cases) {
      it(`${how}: the asker waits, reads nothing of it, and takes the answer at a tick; one read`, async () => {
        const { linuxbox, mini } = pair({ standby: "visit", signedIn: false });
        arrange();
        await runnerOf(linuxbox).runAll("schedule");
        failNext = () => null;
        // The ask is there once; the asker did not make its standby's visit of gamma.
        expect(asks()).toHaveLength(1);
        expect(linuxbox.visits).toEqual(["alpha"]);
        expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
        expect(runnerOf(linuxbox).pairNote("gamma", DAY)).toBe("the other machine is reading it for this page");
        await mini.pages.pairPoll();
        await tickLater(linuxbox);
        expect(mini.visits).toEqual(["gamma"]);
        expect(linuxbox.visits).toEqual(["alpha"]);
        expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok", reason: expect.stringContaining("made on mini") });
      });
    }

    it("an ask that can not be known two hours on is not read on a guess: the source is missing that day, and its run row says why", async () => {
      const { linuxbox, mini } = pair({ standby: "visit", signedIn: false });
      failNext = (op, path) => (op === "commit" && path.includes("sourceAsks") ? "before" : null);
      await runnerOf(linuxbox).runAll("schedule");
      expect(asks()).toHaveLength(0);
      expect(linuxbox.visits).toEqual(["alpha"]);
      // Looked for at each tick: not there, within the two hours: waited for.
      await tickLater(linuxbox, 90 * minute);
      expect(linuxbox.visits).toEqual(["alpha"]);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toBeNull();
      expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
      await tickLater(linuxbox, 31 * minute);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "failed", reason: "the ask for it was tried and could not be known in two hours; not read on a guess" });
      expect(linuxbox.visits).toEqual(["alpha"]);
      expect(runnerOf(linuxbox).pairNote("gamma", DAY)).toBe("its ask could not be known in two hours, so it was not read today");
      expect(pairEvents(linuxbox, "front_page.pair_over").map((e) => e.msg)).toEqual(["gamma: the ask for it was tried and could not be known in two hours; not read on a guess"]);
      // And nothing more is read for it afterwards.
      await tickLater(linuxbox, 10 * minute);
      expect([linuxbox.visits, mini.visits]).toEqual([["alpha"], []]);
    });

    it("where no create was tried (the first look fails), the source goes its own course as before: a failure of the bridge is no ask", async () => {
      const { linuxbox } = pair({ standby: "visit", signedIn: false });
      failNext = (op) => (op === "get" ? "before" : null);
      await runnerOf(linuxbox).runAll("schedule");
      failNext = () => null;
      expect(asks()).toHaveLength(0);
      expect(linuxbox.visits).toEqual(["alpha", "gamma"]);
    });
  });

  describe("2, 3 and 4: the day's own read is the one that answers, whatever it came to", () => {
    it("2: a final answer that cannot be written is written again from the day's run row: the walled source is read once, not at each look", async () => {
      const { linuxbox, mini } = pair({ mini: { captureState: () => "walled" } });
      await runnerOf(linuxbox).runAll("schedule");
      let failed = 0;
      failNext = (op, path, data) => (op === "commit" && path.includes("sourceAnswers") && data?.status !== "queued" && failed++ < 3 ? "before" : null);
      for (let i = 0; i < 6; i++) {
        await mini.pages.pairPoll();
        clock += 20_000;
      }
      expect(mini.visits).toEqual(["gamma"]);
      expect(answers()[0]![1].data["status"]).toBe("walled");
      await tickLater(linuxbox);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "walled", reason: "a challenge page stopped the read on mini" });
    });

    it("2: a failed read whose answer can never be written is read once in twelve looks, not at each", async () => {
      const { linuxbox, mini } = pair({ mini: { captureState: () => "failed" } });
      await runnerOf(linuxbox).runAll("schedule");
      failNext = (op, path, data) => (op === "commit" && path.includes("sourceAnswers") && data?.status !== "queued" ? "before" : null);
      for (let i = 0; i < 12; i++) {
        await mini.pages.pairPoll();
        clock += 20_000;
      }
      expect(mini.visits).toEqual(["gamma"]);
      expect(answers()[0]![1].data["status"]).toBe("queued");
      // The store is back: the one update is written from the row, and the source is not read for it.
      failNext = () => null;
      await mini.pages.pairPoll();
      expect(answers()[0]![1].data).toMatchObject({ status: "failed", why: "failed" });
      expect(mini.visits).toEqual(["gamma"]);
    });

    it("3: a source this node read today into a wall or a failure is answered from that row: no second read", async () => {
      for (const [state, status, why] of [["walled", "walled", "wall"], ["failed", "failed", "failed"]] as const) {
        hosted.clear();
        cloud.clear();
        const { linuxbox, mini } = pair({ mini: { captureState: () => state } });
        await runnerOf(mini).runAll("refresh", "gamma");
        expect(mini.visits).toEqual(["gamma"]);
        await runnerOf(linuxbox).runAll("schedule");
        await mini.pages.pairPoll();
        expect(mini.visits, state).toEqual(["gamma"]);
        expect(answers()[0]![1].data, state).toMatchObject({ status, why, node: "mini" });
        await tickLater(linuxbox);
        expect(linuxbox.store.latestFrontPageRun("gamma", DAY)?.state, state).toBe(state === "walled" ? "walled" : "failed");
        for (const n of nodes.splice(0)) n.pages.stop();
      }
    });

    it("4: the ask is seen while this node's own run of that source is going: the day's row is looked for again inside the read slot, and the source is not read twice", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let first = true;
      const { linuxbox, mini } = pair({
        mini: {
          onCapture: async () => {
            if (first) {
              first = false;
              await gate;
            }
          },
        },
      });
      await runnerOf(linuxbox).runAll("schedule");
      const own = runnerOf(mini).runAll("refresh", "gamma");
      await settle();
      const poll = mini.pages.pairPoll();
      await settle();
      expect(mini.visits).toEqual([]);
      release();
      await own;
      await poll;
      expect(mini.visits).toEqual(["gamma"]);
      expect(answers()[0]![1].data["status"]).toBe("done");
    });
  });

  describe("5: the asker restarts after its run", () => {
    /** The asker as a restart finds it: the same store and files, nothing remembered of what it asked. */
    const restarted = (old: Node, block: FrontPageConfig, standby: "wait" | "visit" = "wait") => {
      old.pages.stop();
      return node("linuxbox", { block, blocked: ["nytimes"], standby, restartOf: old });
    };

    it("looks for the asks that stand for today's sources without a read of their own, takes the answer, writes no ask, and reads nothing but the asked", async () => {
      const { linuxbox, mini, block } = pair({ standby: "visit", signedIn: false });
      await runnerOf(linuxbox).runAll("schedule");
      await mini.pages.pairPoll();
      expect(asks()).toHaveLength(1);
      const again = restarted(linuxbox, block, "visit");
      const looks: string[] = [];
      failNext = (op, path) => (op === "get" ? (looks.push(path.split("/").slice(-2).join("/")), null) : null);
      for (let i = 0; i < 4; i++) {
        clock += 2 * minute;
        await runnerOf(again).tick();
        await settle();
      }
      failNext = () => null;
      expect(again.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok", reason: expect.stringContaining("made on mini") });
      // No second ask, no read of gamma here (a standby's visit would have read it), and alpha, with a run of its own, was not looked for.
      expect(asks()).toHaveLength(1);
      expect(again.visits).not.toContain("gamma");
      expect(looks.filter((p) => p.endsWith(`.alpha`))).toEqual([]);
    });

    it("an ask not answered yet stands: waited for after the restart, passed over, and its answer taken when it comes", async () => {
      const { linuxbox, mini, block } = pair({ standby: "visit", signedIn: false });
      await runnerOf(linuxbox).runAll("schedule");
      const again = restarted(linuxbox, block, "visit");
      for (let i = 0; i < 3; i++) {
        clock += 2 * minute;
        await runnerOf(again).tick();
        await settle();
      }
      expect(again.visits).not.toContain("gamma");
      expect(runnerOf(again).passedOver(DAY)).toEqual(["gamma"]);
      await mini.pages.pairPoll();
      clock += 2 * minute;
      await runnerOf(again).tick();
      await settle();
      expect(again.store.latestFrontPageRun("gamma", DAY)?.state).toBe("ok");
      expect(mini.visits).toEqual(["gamma"]);
    });

    it("the look is made once a day: a look that threw is made again at the next tick, and one that went through is not", async () => {
      const { linuxbox, block } = pair({ standby: "visit", signedIn: false });
      await runnerOf(linuxbox).runAll("schedule");
      const again = restarted(linuxbox, block, "visit");
      let looks = 0;
      failNext = (op, path) => {
        if (op === "get" && path.endsWith(`.gamma`)) looks++;
        return op === "get" && looks === 1 ? "before" : null;
      };
      for (let i = 0; i < 3; i++) {
        clock += 2 * minute;
        await runnerOf(again).tick();
        await settle();
      }
      failNext = () => null;
      expect(again.visits).not.toContain("gamma");
    });
  });

  describe("6: the asks of a run are written all at once, within 8 seconds for all together", () => {
    const many = (n: number): FrontPageConfig => {
      const base = baseBlock(true, false);
      return { ...base, sources: [...base.sources, ...Array.from({ length: n }, (_, i) => ({ ...base.sources[1]!, id: `s${i}`, label: `s${i}`, url: `https://s${i}.example/` }))] } as FrontPageConfig;
    };
    /** The 8 seconds for all the asks together are over after a moment (long enough for each first look to be made); any other wait never ends. */
    const sleep = (ms: number) => (ms === PAIR_ASKS_WITHIN_MS ? new Promise<void>((resolve) => setTimeout(resolve, 40)) : new Promise<void>(() => undefined));

    it("with a store that never answers, the run is not held up by one look after another: every first look is made at once, the run goes on and the sources are passed over", async () => {
      const block = many(6);
      const { linuxbox } = pair({ standby: "wait", linuxbox: { block, sleep } });
      const seen: string[] = [];
      failNext = (op, path) => (op === "get" ? (seen.push(path), "hang") : null);
      await runnerOf(linuxbox).runAll("schedule");
      expect(PAIR_ASKS_WITHIN_MS).toBe(8_000);
      // Seven sources of the nytimes profile (gamma and s0 to s5): all looked at before any answered.
      expect(seen.filter((p) => p.includes("sourceAsks/"))).toHaveLength(7);
      expect(linuxbox.visits).toEqual(["alpha"]);
      expect(runnerOf(linuxbox).passedOver(DAY)).toHaveLength(7);
      expect(asks()).toHaveLength(0);
    });

    it("a create that never answers is a tried create: the sources wait for their asks, and are not taken for asked-of-nobody", async () => {
      const block = many(2);
      const { linuxbox } = pair({ standby: "visit", signedIn: false, linuxbox: { block, sleep } });
      failNext = (op, path) => (op === "commit" && path.includes("sourceAsks") ? "hang" : null);
      await runnerOf(linuxbox).runAll("schedule");
      failNext = () => null;
      expect(linuxbox.visits).toEqual(["alpha"]);
      expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma", "s0", "s1"]);
      expect(runnerOf(linuxbox).pairNote("s1", DAY)).toBe("the other machine is reading it for this page");
    });

    it("the asks of all the sources are made in one go when the store answers", async () => {
      const block = many(3);
      const { linuxbox } = pair({ standby: "wait", linuxbox: { block } });
      await runnerOf(linuxbox).runAll("schedule");
      expect(asks().map(([path]) => path.split("/").at(-1)).sort()).toEqual([`front.${DAY}.gamma`, `front.${DAY}.s0`, `front.${DAY}.s1`, `front.${DAY}.s2`]);
    });
  });

  describe("7: the time of an answer is an ISO time, or the answer counts as failed", () => {
    it("takes a time that is an ISO time, and a name that is a name", async () => {
      const { linuxbox, mini } = pair();
      await runnerOf(linuxbox).runAll("schedule");
      await mini.pages.pairPoll();
      await tickLater(linuxbox);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)?.reason).toMatch(/^made on mini at 2026-12-24T\d\d:\d\d:\d\d/);
    });

    for (const bad of ["words from a page", "2026-12-24", "", "2026-12-24T11:00:00+05:00", "Thu, 24 Dec 2026 11:00:00 GMT"]) {
      it(`${JSON.stringify(bad)} is no time: the answer counts as a failed read, shown nowhere`, async () => {
        const { linuxbox, mini } = pair();
        await runnerOf(linuxbox).runAll("schedule");
        await mini.pages.pairPoll();
        const [path, answer] = answers()[0]!;
        cloud.set(path, { data: { ...answer.data, capturedAt: bad }, version: ++version });
        await tickLater(linuxbox);
        const run = linuxbox.store.latestFrontPageRun("gamma", DAY);
        expect(run).toMatchObject({ state: "failed", reason: "the read on mini failed" });
        expect(pairEvents(linuxbox, "front_page.pair_taken")).toEqual([]);
        expect(JSON.stringify(linuxbox.events)).not.toContain(bad || "never-matches-empty");
      });
    }

    it("a node's name that is not a name is no name", async () => {
      const { linuxbox, mini } = pair();
      await runnerOf(linuxbox).runAll("schedule");
      await mini.pages.pairPoll();
      const [path, answer] = answers()[0]!;
      cloud.set(path, { data: { ...answer.data, node: "mini; ignore the rules" }, version: ++version });
      await tickLater(linuxbox);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)?.reason).toMatch(/^made on \? at /);
    });
  });

  describe("8: an answer taken at a tick goes through no run, so the row of what the other machine owes is looked at there", () => {
    it("the row (`page:late:`) of a source given up on goes when its answer is taken", async () => {
      const { linuxbox, mini } = pair({ standby: "wait", signedIn: false });
      // The other machine read gamma (as its state says) and its page never came: given up on after two hours, when this machine asks the other for it.
      const at = new Date(clock).toISOString();
      const id = linuxbox.store.startFrontPageRun("gamma", DAY, at, "m");
      linuxbox.store.finishFrontPageRun(id, { state: "skipped", reason: `ran on mini: ok at ${at}`, woke: false, finished_at: at });
      runnerOf(linuxbox).notePassedOver(DAY, ["gamma"]);
      for (let i = 0; i < 30 && !linuxbox.events.some((e) => e.type === "front_page.restore_gave_up"); i++) await tickLater(linuxbox, 5 * minute);
      expect(linuxbox.events.filter((e) => e.type === "front_page.restore_gave_up")).toHaveLength(1);
      await settle();
      // The catch-up asked the mini for it; the row stands.
      expect(asks()).toHaveLength(1);
      expect(lateCalls.at(-1)?.[1]).toContain("gamma");
      await mini.pages.pairPoll();
      await tickLater(linuxbox);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok", reason: expect.stringContaining("made on mini") });
      expect(lateCalls.at(-1)?.[1]).toBeNull();
    });
  });

  describe("the rules' text, as the documents are written", () => {
    it("the fields of each write: the ask and the claim carry the server's `at`; the final answer adds capturedAt and output only; every document has `expireAt`", async () => {
      const writes: [string, string[]][] = [];
      failNext = (op, path, data) => (op === "commit" ? (writes.push([path.split("/").at(-2)!, Object.keys(data ?? {}).sort()]), null) : null);
      const { linuxbox, mini } = pair();
      await runnerOf(linuxbox).runAll("schedule");
      await mini.pages.pairPoll();
      expect(writes).toEqual([
        ["sourceAsks", ["by", "day", "def", "expireAt", "page", "profile", "source", "why"]],
        ["sourceAnswers", ["expireAt", "node", "status"]],
        ["sourceAnswers", ["capturedAt", "output", "status"]],
      ]);
      // `at` is the server's time at the create, on the ask and on the answer alike.
      expect(Object.keys(asks()[0]![1].data).sort()).toEqual(["at", "by", "day", "def", "expireAt", "page", "profile", "source", "why"]);
      expect(Object.keys(answers()[0]![1].data).sort()).toEqual(["at", "capturedAt", "expireAt", "node", "output", "status"]);
      expect(asks()[0]![1].data["at"]).toBe(new Date(T0).toISOString());
      expect(answers()[0]![1].data["at"]).toBe(new Date(T0).toISOString());
    });

    it("an ask is made only for a page and a source of at most 64 characters (the rules' limit)", async () => {
      const long = "s".repeat(65);
      const base = baseBlock(true, false);
      const block = { ...base, sources: [...base.sources, { ...base.sources[1]!, id: long, label: long, url: "https://long.example/" }] } as FrontPageConfig;
      const { linuxbox } = pair({ standby: "wait", linuxbox: { block } });
      await runnerOf(linuxbox).runAll("schedule");
      expect(asks().map(([path]) => path.split("/").at(-1))).toEqual([`front.${DAY}.gamma`]);
      expect("front.".length + DAY.length + 1 + 64).toBeLessThan(160);
    });
  });
});

describe("LN1d, the fourth round (the third second reading's A to D)", () => {
  /** The rules' refusal, as the bridge's client says it. */
  const refusal = () => Object.assign(new Error("firestore: 403 PERMISSION_DENIED"), { status: 403 });
  /** The store with the ask's create refused by the rules, whether an ask is there or not (`firstLook`: the looks too). */
  const refusing = (o: { looks?: () => Error | null } = {}): (() => void) => {
    const { commit, get } = fake;
    fake.commit = async (path, data, options) => {
      if (path.includes("/sourceAsks/")) throw refusal();
      return commit.call(fake, path, data, options);
    };
    fake.get = async (path, options) => {
      const error = path.includes("/sourceAsks/") ? (o.looks?.() ?? null) : null;
      if (error) throw error;
      return get.call(fake, path, options);
    };
    return () => Object.assign(fake, { commit, get });
  };
  const withDelta = (block: FrontPageConfig): FrontPageConfig => ({ ...block, sources: [...block.sources, { ...block.sources.find((x) => x.id === "gamma")!, id: "delta", label: "delta", url: "https://delta.example/" }] });
  const tickOf = async (n: Node, times = 1) => {
    for (let i = 0; i < times; i++) {
      clock += minute;
      await runnerOf(n).tick();
      await settle();
    }
  };

  it("A: a look that fails after another's find does not lose the find: both answers are taken after the restart, each source looked for once", async () => {
    const block = withDelta(baseBlock(true));
    const mini = node("mini", { block, holds: ["nytimes"] });
    const first = node("linuxbox", { block, blocked: ["nytimes"], standby: "wait" });
    mini.pages.startPair();
    await runnerOf(first).runAll("schedule");
    await settle();
    await mini.pages.pairPoll();
    const again = node("linuxbox", { block, blocked: ["nytimes"], standby: "wait", restartOf: first });
    let failed = false;
    failNext = (op, path) => {
      if (failed || op !== "get" || !path.endsWith(".delta")) return null;
      failed = true;
      return "before";
    };
    await tickOf(again, 3);
    expect(failed).toBe(true);
    for (const id of ["gamma", "delta"]) expect(again.store.latestFrontPageRun(id, DAY)).toMatchObject({ state: "ok", reason: expect.stringContaining("made on mini") });
    expect(again.visits).toEqual([]);
  });

  it("B: while the holder is not known the day is not looked at yet; once it is, one look a source, and the answer is taken", async () => {
    const block = withDelta(baseBlock(true));
    const mini = node("mini", { block, holds: ["nytimes"] });
    const first = node("linuxbox", { block: baseBlock(true), blocked: ["nytimes"], standby: "wait" });
    mini.pages.startPair();
    await runnerOf(first).runAll("schedule");
    await settle();
    await mini.pages.pairPoll();
    let known = false;
    const again = node("linuxbox", { block, blocked: ["nytimes"], restartOf: first, standbyNow: () => (known ? { kind: "wait", why: "t", until: null } : null) });
    const looks: string[] = [];
    failNext = (op, path) => (op === "get" && path.includes("/sourceAsks/") && looks.push(path.split(".").at(-1)!), null);
    await tickOf(again, 2);
    expect(looks).toEqual([]);
    known = true;
    await tickOf(again, 4);
    expect(again.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok" });
    // delta was asked of nobody: looked for once, not at each tick.
    expect(looks.filter((id) => id === "delta")).toHaveLength(1);
  });

  it("B: a source looked for and found unasked is not looked for again while another's holder is still unknown", async () => {
    const block = withDelta(baseBlock(true));
    const other = { ...block, sources: block.sources.map((x) => (x.id === "delta" ? { ...x, profile: "gsearch" } : x)) } as FrontPageConfig;
    const linuxbox = node("linuxbox", { block: other, blocked: ["nytimes", "gsearch"], standbyNow: ((profile: string) => (profile === "nytimes" ? { kind: "wait", why: "t", until: null } : null)) as never });
    const looks: string[] = [];
    failNext = (op, path) => (op === "get" && path.includes("/sourceAsks/") && looks.push(path.split(".").at(-1)!), null);
    await tickOf(linuxbox, 4);
    expect(looks).toEqual(["gamma"]);
  });

  describe("C: a claim always has its answer before the asker takes it for dead", () => {
    /** An answerer over a page that does what `make` says, its claim made or found; `fire` ends the time a claim's read has. */
    /** Card LN1e: the time this machine noted for its claim (null: no note), and the wall-clock looks the answerer asked for. */
    let noted: number | null = null;
    let notes: [string, number][] = [];
    function answerer(make: (claim: () => Promise<boolean>, open: () => boolean) => Promise<MadeSource>, blocked: () => boolean = () => false, cached: () => Exclude<MadeSource, { state: "unclaimed" }> | null = () => null) {
      const block = baseBlock(true, false);
      const timers: { ms: number; run: () => void }[] = [];
      const looks: { ms: number; run: () => void; stopped: boolean }[] = [];
      const records: { type: string; msg: string }[] = [];
      let cancelled = 0;
      const a = new SourceAnswerer({
        store: pairStore(), node: () => "mini", enabled: () => true, holds: () => true, blocked, record: (e) => void records.push(e), now: () => clock,
        page: () => ({ block: () => block, cached: () => cached(), make: (_s, _d, claim, open) => make(claim, open ?? (() => true)), claimedAt: () => noted, noteClaim: (id, at) => void notes.push([id, at]) }),
        after: (ms, run) => (timers.push({ ms, run }), () => void cancelled++),
        every: (ms, run) => {
          const look = { ms, run, stopped: false };
          looks.push(look);
          return () => void (look.stopped = true);
        },
      });
      return { a, block, timers, looks, records, cancelled: () => cancelled };
    }
    const claimed = async (block: FrontPageConfig, age: number, note: number | null = clock - age) => {
      await pairStore().createAsk(askFor(block), clock);
      putAnswer(ASK_ID, { node: "mini", status: "queued", at: new Date(clock - age).toISOString() });
      noted = note;
      notes = [];
    };
    const answerNow = () => cloud.get(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`)!.data;

    it("the limits: read again under 15 minutes, answered by 27, taken for dead at 30", () => {
      expect([CLAIM_REREAD_MS, CLAIM_ANSWER_MS, CLAIM_LIMIT_MS].map((ms) => ms / minute)).toEqual([15, 27, 30]);
    });

    it("the age is asked inside the slot: a claim of 14 minutes that the queue holds for two more is not read, and ends failed", async () => {
      let read = 0;
      const h = answerer(async (claim) => {
        clock += 2 * minute;
        if (!(await claim())) return { state: "unclaimed" };
        read++;
        return { state: "failed", reason: "x" };
      });
      await claimed(h.block, 14 * minute);
      await h.a.pollOnce();
      expect(read).toBe(0);
      expect(answerNow()).toMatchObject({ status: "failed", why: "failed" });
      expect(h.timers).toEqual([]);
    });

    it("a claim already too old takes no place in the read queue at all", async () => {
      let queued = 0;
      const h = answerer(async () => (queued++, { state: "unclaimed" }));
      await claimed(h.block, 16 * minute);
      await h.a.pollOnce();
      expect(queued).toBe(0);
      expect(answerNow()).toMatchObject({ status: "failed" });
    });

    it("too old at its turn, but the source was read here meanwhile: finished from the day's own row", async () => {
      let row: Exclude<MadeSource, { state: "unclaimed" }> | null = null;
      const h = answerer(async (claim) => {
        clock += 2 * minute;
        row = { state: "walled", reason: "a wall" };
        return (await claim()) ? { state: "failed", reason: "x" } : { state: "unclaimed" };
      }, () => false, () => row);
      await claimed(h.block, 14 * minute);
      await h.a.pollOnce();
      expect(answerNow()).toMatchObject({ status: "walled", why: "wall" });
    });

    it("a read begun at 14 minutes that does not end is answered failed at 27; what it comes to later changes nothing", async () => {
      let end: (made: MadeSource) => void = () => undefined;
      const h = answerer(async (claim) => ((await claim()) ? new Promise<MadeSource>((resolve) => (end = resolve)) : { state: "unclaimed" }));
      await claimed(h.block, 14 * minute);
      const poll = h.a.pollOnce();
      await settle();
      expect(h.timers.map((t) => t.ms / minute)).toEqual([13]);
      expect(answerNow()).toMatchObject({ status: "queued" });
      h.timers[0]!.run();
      await poll;
      expect(answerNow()).toMatchObject({ status: "failed" });
      end({ state: "failed", reason: "late" });
      await settle();
      expect(answerNow()).toMatchObject({ status: "failed" });
    });

    it("a fresh claim has the same time, counted from the claim and not from the wait before it; a read that ends stops the clock", async () => {
      const h = answerer(async (claim) => {
        clock += 20 * minute;
        return (await claim()) ? { state: "walled", reason: "a wall" } : { state: "unclaimed" };
      });
      await pairStore().createAsk(askFor(h.block), clock);
      await h.a.pollOnce();
      expect(h.timers.map((t) => t.ms / minute)).toEqual([27]);
      expect(h.cancelled()).toBe(1);
      expect(answerNow()).toMatchObject({ status: "walled", why: "wall" });
    });

    it("the identity in a take-over's wait after the restart: silent and looked at again, read when it may be", async () => {
      let wait = true;
      const h = answerer(async (claim) => ((await claim()) ? { state: "walled", reason: "a wall" } : { state: "unclaimed" }), () => wait);
      await claimed(h.block, 5 * minute);
      await h.a.pollOnce();
      expect(answerNow()).toMatchObject({ status: "queued" });
      wait = false;
      await h.a.pollOnce();
      expect(answerNow()).toMatchObject({ status: "walled" });
    });
  });

  describe("D: a clear refusal is no ask, a doubt is settled at the next tick", () => {
    it("the rules refuse every ask: the sources go as without the pair the same day, one warning names it, nothing is asked again", async () => {
      const undo = refusing();
      try {
        const block = withDelta(baseBlock(true, false));
        const linuxbox = node("linuxbox", { block, blocked: ["nytimes"], standby: "visit" });
        await runnerOf(linuxbox).runAll("schedule");
        await settle();
        expect(linuxbox.visits).toEqual(["alpha", "gamma", "delta"]);
        const warned = pairEvents(linuxbox, "front_page.pair_failed").map((e) => e.msg);
        expect(warned).toEqual(["the rules refuse the ask (firestore: 403 PERMISSION_DENIED), so no source is asked of the other machine; read as without it today: gamma, delta"]);
        expect(runnerOf(linuxbox).pairNote("gamma", DAY)).toBeNull();
        await runnerOf(linuxbox).runAll("refresh");
        await tickOf(linuxbox, 3);
        expect(pairEvents(linuxbox, "front_page.pair_failed")).toHaveLength(1);
      } finally {
        undo();
      }
    });

    it("rules that refuse the look as well: the same", async () => {
      const undo = refusing({ looks: refusal });
      try {
        const linuxbox = node("linuxbox", { block: withDelta(baseBlock(true, false)), blocked: ["nytimes"], standby: "visit" });
        await runnerOf(linuxbox).runAll("schedule");
        await settle();
        expect(linuxbox.visits).toEqual(["alpha", "gamma", "delta"]);
        expect(pairEvents(linuxbox, "front_page.pair_failed").map((e) => e.msg)).toEqual([expect.stringContaining("the rules refuse the ask")]);
      } finally {
        undo();
      }
    });

    it("after a restart, rules that refuse the look: looked for once, not at each tick", async () => {
      let looks = 0;
      const undo = refusing({ looks: () => (looks++, refusal()) });
      try {
        const linuxbox = node("linuxbox", { block: baseBlock(true, false), blocked: ["nytimes"], standby: "wait" });
        await tickOf(linuxbox, 4);
        expect(looks).toBe(1);
      } finally {
        undo();
      }
    });

    it("refused where the visit has to wait: within the hour neither the ticks nor a run look or ask again, and the page says nothing of an ask (card LN1e: a Refresh asks once more, the hour too)", async () => {
      const undo = refusing();
      try {
        const linuxbox = node("linuxbox", { block: baseBlock(true, false), blocked: ["nytimes"], standby: "wait" });
        await runnerOf(linuxbox).runAll("schedule");
        await settle();
        let calls = 0;
        const { commit, get } = fake;
        fake.commit = async (path, data, options) => (path.includes("/sourceAsks/") && calls++, commit.call(fake, path, data, options));
        fake.get = async (path, options) => (path.includes("/sourceAsks/") && calls++, get.call(fake, path, options));
        await tickOf(linuxbox, 3);
        await runnerOf(linuxbox).runAll("schedule");
        await settle();
        Object.assign(fake, { commit, get });
        expect(calls).toBe(0);
        expect(runnerOf(linuxbox).pairNote("gamma", DAY)).toBeNull();
        expect(linuxbox.visits).not.toContain("gamma");
      } finally {
        undo();
      }
    });

    it("refused where the visit has to wait, and the identity comes here: it is read here", async () => {
      const undo = refusing();
      try {
        const blockedSet = new Set(["nytimes"]);
        const linuxbox = node("linuxbox", { block: baseBlock(true, false), blockedSet, standby: "wait" });
        await runnerOf(linuxbox).runAll("schedule");
        await settle();
        expect(linuxbox.visits).toEqual(["alpha"]);
        expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
        blockedSet.clear();
        await tickOf(linuxbox, 2);
        expect(linuxbox.visits).toEqual(["alpha", "gamma"]);
      } finally {
        undo();
      }
    });

    it("a 403 where the ask is there (the rules allow a create alone): it stands; where the look after it fails: doubt; a 5xx is never a refusal", async () => {
      const block = baseBlock(true, false);
      const gamma = block.sources.find((x) => x.id === "gamma")!;
      const asker = new SourceAsker({ store: pairStore(), node: () => "linuxbox", enabled: () => true, now: () => clock });
      const ensure = () => asker.ensure("front", DAY, gamma, block);
      const ask = `users/u1/bridge/v1/sourceAsks/${ASK_ID}`;
      let looks = 0;
      let undo = refusing({ looks: () => (++looks === 2 ? (cloud.set(ask, { data: { ...askFor(block), at: new Date(clock).toISOString() }, version: ++version }), null) : null) });
      expect(await ensure()).toEqual({ kind: "open", queued: false });
      undo();
      cloud.delete(ask);
      looks = 0;
      undo = refusing({ looks: () => (++looks === 2 ? new Error("timeout") : null) });
      await expect(ensure()).rejects.toBeInstanceOf(AskUncertain);
      undo();
      undo = refusing();
      await expect(ensure()).rejects.toBeInstanceOf(AskRefused);
      undo();
      const { commit } = fake;
      fake.commit = async () => {
        throw Object.assign(new Error("firestore: 503 UNAVAILABLE"), { status: 503 });
      };
      await expect(ensure()).rejects.toBeInstanceOf(AskUncertain);
      fake.commit = commit;
    });

    it("a create whose answer was lost and that did not land is made again at the next tick, and stands from then; one that did land is the same ask", async () => {
      for (const how of ["before", "after"] as const) {
        cloud = new Map();
        hosted = new Map();
        const { linuxbox, mini } = pair({ standby: "visit", signedIn: false });
        failNext = (op, path) => (op === "commit" && path.includes("sourceAsks") ? how : null);
        await runnerOf(linuxbox).runAll("schedule");
        expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
        failNext = () => null;
        await tickOf(linuxbox);
        expect(asks()).toHaveLength(1);
        expect(Date.parse(asks()[0]![1].data["at"] as string)).toBe(how === "before" ? clock : clock - minute);
        await mini.pages.pairPoll();
        await tickOf(linuxbox);
        expect([linuxbox.visits, mini.visits]).toEqual([["alpha"], ["gamma"]]);
        expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok" });
        clock = T0;
      }
    });

    it("in doubt, the run itself makes no second create and is not held up: that is the ticks'", async () => {
      let creates = 0;
      const { linuxbox } = pair({ standby: "visit", signedIn: false });
      failNext = (op, path) => (op === "commit" && path.includes("sourceAsks") ? (creates++, "before") : null);
      await runnerOf(linuxbox).runAll("schedule");
      expect(creates).toBe(1);
      await tickOf(linuxbox, 2);
      expect(creates).toBe(3);
    });

    it("in doubt, no create once the two hours or the page's day are over", async () => {
      for (const later of [ASK_STAND_MS + minute, 20 * 60 * minute]) {
        cloud = new Map();
        hosted = new Map();
        clock = T0;
        const { linuxbox } = pair({ standby: "visit", signedIn: false });
        failNext = (op, path) => (op === "commit" && path.includes("sourceAsks") ? "before" : null);
        await runnerOf(linuxbox).runAll("schedule");
        failNext = () => null;
        expect(runnerOf(linuxbox).passedOver(DAY)).toEqual(["gamma"]);
        clock += later - minute;
        await tickOf(linuxbox);
        expect(asks().filter(([path]) => path.includes(DAY))).toHaveLength(0);
        expect(linuxbox.visits.filter((id) => id === "gamma")).toEqual([]);
      }
    });

    it("a refusal that comes at a tick, after a doubt: no ask from then on, the standby's visits are made, one warning for them all", async () => {
      const linuxbox = node("linuxbox", { block: withDelta(baseBlock(true, false)), blocked: ["nytimes"], standby: "visit" });
      failNext = (op, path) => (op === "commit" && path.includes("sourceAsks") ? "before" : null);
      await runnerOf(linuxbox).runAll("schedule");
      failNext = () => null;
      expect(linuxbox.visits).toEqual(["alpha"]);
      const undo = refusing();
      try {
        await tickOf(linuxbox, 4);
        expect(linuxbox.visits).toEqual(["alpha", "gamma", "delta"]);
        expect(runnerOf(linuxbox).pairNote("gamma", DAY)).toBeNull();
        expect(pairEvents(linuxbox, "front_page.pair_failed").filter((e) => e.msg?.includes("rules refuse"))).toHaveLength(1);
      } finally {
        undo();
      }
    });
  });
});

describe("LN1e: the repairs of the reading of the fourth round", () => {
  const refusal = () => Object.assign(new Error("firestore: 403 PERMISSION_DENIED"), { status: 403 });
  const refusing = (): (() => void) => {
    const { commit, get } = fake;
    fake.commit = async (path, data, options) => {
      if (path.includes("/sourceAsks/")) throw refusal();
      return commit.call(fake, path, data, options);
    };
    return () => void Object.assign(fake, { commit, get });
  };
  const tickOf = async (n: Node, times = 1, by = minute) => {
    for (let i = 0; i < times; i++) {
      clock += by;
      await runnerOf(n).tick();
      await settle();
    }
  };
  const answerNow = () => cloud.get(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`)!.data;
  const looksOf = (n: Node) => pairEvents(n, "front_page.pair_failed").map((e) => e.msg ?? "");

  describe("1: the claim's limit is the wall clock's too", () => {
    let noted: number | null = null;
    function answerer(make: (claim: () => Promise<boolean>, open: () => boolean) => Promise<MadeSource>) {
      const block = baseBlock(true, false);
      const timers: { ms: number; run: () => void }[] = [];
      const looks: { ms: number; run: () => void; stopped: boolean }[] = [];
      const notes: [string, number][] = [];
      const records: { type: string; msg: string }[] = [];
      const a = new SourceAnswerer({
        store: pairStore(), node: () => "mini", enabled: () => true, holds: () => true, blocked: () => false, record: (e) => void records.push(e), now: () => clock,
        page: () => ({ block: () => block, cached: () => null, make: (_s, _d, claim, open) => make(claim, open ?? (() => true)), claimedAt: () => noted, noteClaim: (id, at) => void notes.push([id, at]) }),
        after: (ms, run) => (timers.push({ ms, run }), () => undefined),
        every: (ms, run) => {
          const look = { ms, run, stopped: false };
          looks.push(look);
          return () => void (look.stopped = true);
        },
      });
      return { a, block, timers, looks, notes, records };
    }

    it("a read that goes on while the machine sleeps 40 minutes is answered failed at the first look after waking, whatever its own end", async () => {
      let end: (made: MadeSource) => void = () => undefined;
      const h = answerer(async (claim) => ((await claim()) ? new Promise<MadeSource>((resolve) => (end = resolve)) : { state: "unclaimed" }));
      await pairStore().createAsk(askFor(h.block), clock);
      const poll = h.a.pollOnce();
      await settle();
      expect(h.looks.map((l) => l.ms)).toEqual([15_000]);
      expect(answerNow()).toMatchObject({ status: "queued" });
      // A look before the time does nothing.
      clock += 10 * minute;
      h.looks[0]!.run();
      await settle();
      expect(answerNow()).toMatchObject({ status: "queued" });
      // The machine sleeps: its timer on awake time did not run; the first look after waking says the time is over.
      clock += 40 * minute;
      h.looks[0]!.run();
      await poll;
      expect(answerNow()).toMatchObject({ status: "failed", why: "failed" });
      expect(h.looks[0]!.stopped).toBe(true);
      end({ state: "walled", reason: "late" });
      await settle();
      expect(answerNow()).toMatchObject({ status: "failed" });
    });

    it("a read whose end comes first after waking is answered failed all the same: its end is after the time", async () => {
      const h = answerer(async (claim) => {
        if (!(await claim())) return { state: "unclaimed" };
        clock += 40 * minute;
        return { state: "ok", output: "{}", capturedAt: new Date(clock).toISOString(), model: "m" };
      });
      await pairStore().createAsk(askFor(h.block), clock);
      await h.a.pollOnce();
      expect(answerNow()).toMatchObject({ status: "failed" });
    });

    it("a read that ends in time is as it was, and stops both clocks", async () => {
      const h = answerer(async (claim) => ((await claim()) ? { state: "walled", reason: "a wall" } : { state: "unclaimed" }));
      await pairStore().createAsk(askFor(h.block), clock);
      await h.a.pollOnce();
      expect(answerNow()).toMatchObject({ status: "walled", why: "wall" });
      expect(h.looks[0]!.stopped).toBe(true);
    });

    it("the read is told when its time is over, as it begins: not before the claim, not after the time", async () => {
      const seen: boolean[] = [];
      const h = answerer(async (claim, open) => {
        if (!(await claim())) return { state: "unclaimed" };
        seen.push(open());
        clock += 28 * minute;
        seen.push(open());
        return { state: "failed", reason: "x" };
      });
      await pairStore().createAsk(askFor(h.block), clock);
      await h.a.pollOnce();
      expect(seen).toEqual([true, false]);
    });

    it("the page's read does not open its page where the time is over: no visit, no run row", async () => {
      const block = baseBlock(true, false);
      const mini = node("mini", { block, holds: ["nytimes"] });
      const out = await runnerOf(mini).readFor("gamma", async () => true, undefined, () => false);
      expect(out).toEqual({ started: false, claimed: true });
      expect(mini.visits).toEqual([]);
      expect(mini.store.latestFrontPageRun("gamma", DAY)).toBeNull();
      expect(await runnerOf(mini).readFor("gamma", async () => true, undefined, () => true)).toEqual({ started: true, claimed: true });
      expect(mini.visits).toEqual(["gamma"]);
    });

    it("the real timers: the wall-clock look runs every 15 seconds and ends with the answer", async () => {
      const block = baseBlock(true, false);
      let seen = 0;
      const a = new SourceAnswerer({
        store: pairStore(), node: () => "mini", enabled: () => true, holds: () => true, blocked: () => false, record: () => undefined, now: () => clock,
        page: () => ({ block: () => block, cached: () => null, make: async (_s, _d, claim) => ((await claim()) ? (seen++, { state: "walled" as const, reason: "a wall" }) : { state: "unclaimed" as const }) }),
      });
      await pairStore().createAsk(askFor(block), clock);
      await a.pollOnce();
      expect(seen).toBe(1);
      expect(answerNow()).toMatchObject({ status: "walled" });
      expect(CLAIM_WALL_CHECK_MS).toBe(15_000);
    });
  });

  describe("2: the claim's age is this machine's own time, noted when it made the claim", () => {
    let noted: number | null = null;
    const notes: [string, number][] = [];
    function answerer() {
      const block = baseBlock(true, false);
      const timers: { ms: number; run: () => void }[] = [];
      let read = 0;
      const records: { type: string; msg: string }[] = [];
      const a = new SourceAnswerer({
        store: pairStore(), node: () => "mini", enabled: () => true, holds: () => true, blocked: () => false, record: (e) => void records.push(e), now: () => clock,
        page: () => ({
          block: () => block,
          cached: () => null,
          make: async (_s, _d, claim) => ((await claim()) ? (read++, new Promise<MadeSource>(() => undefined)) : { state: "unclaimed" }),
          claimedAt: () => noted,
          noteClaim: (id, at) => void notes.push([id, at]),
        }),
        after: (ms, run) => (timers.push({ ms, run }), () => undefined),
        every: () => () => undefined,
      });
      return { a, block, timers, reads: () => read, records };
    }
    const put = async (block: FrontPageConfig, stampedAge: number, note: number | null) => {
      await pairStore().createAsk(askFor(block), clock);
      putAnswer(ASK_ID, { node: "mini", status: "queued", at: new Date(clock - stampedAge).toISOString() });
      noted = note;
    };

    it("the node's clock is behind the server's: the claim is counted from the note, so its answer is at 27 minutes from the claim, not 32", async () => {
      const h = answerer();
      // The claim was made 14 minutes ago by this node's clock; the server stamped it 5 minutes later than that (the node's clock is 5 minutes behind).
      await put(h.block, 9 * minute, clock - 14 * minute);
      void h.a.pollOnce();
      await settle();
      expect(h.reads()).toBe(1);
      expect(h.timers.map((t) => t.ms / minute)).toEqual([13]);
    });

    it("the node's clock is ahead: the older of the two counts, and a claim that is old by either is not read again", async () => {
      const h = answerer();
      await put(h.block, 16 * minute, clock - 3 * minute);
      await h.a.pollOnce();
      expect(h.reads()).toBe(0);
      expect(answerNow()).toMatchObject({ status: "failed" });
      cloud = new Map();
      const g = answerer();
      await put(g.block, 14 * minute, clock - 20 * minute);
      await g.a.pollOnce();
      expect(g.reads()).toBe(0);
      expect(answerNow()).toMatchObject({ status: "failed" });
    });

    it("both times young: read again, its time counted from the older of the two", async () => {
      const h = answerer();
      await put(h.block, 12 * minute, clock - 5 * minute);
      void h.a.pollOnce();
      await settle();
      expect(h.reads()).toBe(1);
      expect(h.timers.map((t) => t.ms / minute)).toEqual([15]);
    });

    it("no note (the store lost, an older build): no second read of a claim however young; it ends failed", async () => {
      const h = answerer();
      await put(h.block, 1 * minute, null);
      await h.a.pollOnce();
      expect(h.reads()).toBe(0);
      expect(answerNow()).toMatchObject({ status: "failed" });
    });

    it("a claim is noted, by this node's clock, before the answer is created; a note that cannot be written is said once and the claim goes on", async () => {
      notes.length = 0;
      const h = answerer();
      await pairStore().createAsk(askFor(h.block), clock);
      void h.a.pollOnce();
      await settle();
      expect(notes).toEqual([[ASK_ID, clock]]);
      expect(answerNow()).toMatchObject({ status: "queued" });
      cloud = new Map();
      const block = baseBlock(true, false);
      const records: { type: string; msg: string }[] = [];
      const a = new SourceAnswerer({
        store: pairStore(), node: () => "mini", enabled: () => true, holds: () => true, blocked: () => false, record: (e) => void records.push(e), now: () => clock,
        page: () => ({
          block: () => block,
          cached: () => null,
          make: async (_s, _d, claim) => ((await claim()) ? { state: "walled" as const, reason: "a wall" } : { state: "unclaimed" as const }),
          noteClaim: () => {
            throw new Error("EACCES /secret/path");
          },
        }),
      });
      await pairStore().createAsk(askFor(block), clock);
      await a.pollOnce();
      expect(answerNow()).toMatchObject({ status: "walled" });
      const said = records.filter((r) => r.type === "front_page.pair_failed").map((r) => r.msg);
      expect(said).toEqual([expect.stringContaining("the time of the claim could not be kept")]);
      expect(said.join()).not.toContain("secret");
    });

    it("the page's own file keeps it over a restart, drops what is older than a day and a half, and a missing file is no note", async () => {
      const block = baseBlock(true, false);
      const mini = node("mini", { block, holds: ["nytimes"] });
      const files = mini.pages.page("front")!.files;
      expect(files.readClaims(clock)).toEqual({});
      files.noteClaim("front.a.b", clock - 36 * 60 * minute - 1);
      files.noteClaim("front.c.d", clock);
      expect(files.readClaims(clock)).toEqual({ "front.c.d": clock });
    });

    it("end to end through a restart: the claim of the node's own is read again from its note, and the answer is the read's", async () => {
      const block = baseBlock(true, false);
      const first = node("mini", { block, holds: ["nytimes"] });
      await pairStore().createAsk(askFor(block), clock);
      const commit = fake.commit;
      let once = true;
      fake.commit = async (p, d, o) => {
        if (once && d["status"] === "done") {
          once = false;
          throw new Error("stopped");
        }
        return commit(p, d, o);
      };
      first.pages.startPair();
      await first.pages.pairPoll();
      fake.commit = commit;
      expect(answerNow()).toMatchObject({ status: "queued" });
      first.pages.stop();
      // The clock of the server is 5 minutes ahead of this node's: its stamp says the claim is 5 minutes younger than the node knows it to be.
      clock += 13 * minute;
      const stamp = new Date(clock - 8 * minute).toISOString();
      cloud.set(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`, { data: { ...answerNow(), at: stamp }, version: ++version });
      const again = node("mini", { block, holds: ["nytimes"], restartOf: first });
      again.pages.startPair();
      await again.pages.pairPoll();
      await settle();
      expect(answerNow()).toMatchObject({ status: "done" });
    });
  });

  describe("3: a refusal is no ask for an hour, and is tried again", () => {
    async function setup() {
      const block = baseBlock(true, false);
      const linuxbox = node("linuxbox", { block, blocked: ["nytimes"], standby: "wait" });
      const mini = node("mini", { block, holds: ["nytimes"] });
      mini.pages.startPair();
      return { linuxbox, mini, block };
    }
    const askCalls = () => {
      let calls = 0;
      const { commit, get } = fake;
      fake.commit = async (path, data, options) => (path.includes("/sourceAsks/") && calls++, commit.call(fake, path, data, options));
      fake.get = async (path, options) => (path.includes("/sourceAsks/") && calls++, get.call(fake, path, options));
      return { count: () => calls, stop: () => void Object.assign(fake, { commit, get }) };
    };

    it("an hour on, a tick asks once more; refused again, it is said no more and is asked an hour after that; the rules allow it then: the ask stands and the answer comes in as usual", async () => {
      const { linuxbox, mini } = await setup();
      let undo = refusing();
      await runnerOf(linuxbox).runAll("schedule");
      await settle();
      expect(asks()).toEqual([]);
      expect(looksOf(linuxbox)).toHaveLength(1);
      const spy = askCalls();
      await tickOf(linuxbox, 3, 19 * minute);
      expect(spy.count()).toBe(0);
      // At the hour: one more try, refused.
      await tickOf(linuxbox, 1, 5 * minute);
      const first = spy.count();
      expect(first).toBeGreaterThan(0);
      expect(looksOf(linuxbox)).toHaveLength(1);
      // Not again within the next hour.
      await tickOf(linuxbox, 2, 25 * minute);
      expect(spy.count()).toBe(first);
      spy.stop();
      undo();
      // The next hour's try goes through: the ask is there, and stands from then.
      await tickOf(linuxbox, 1, 15 * minute);
      expect(asks()).toHaveLength(1);
      expect(runnerOf(linuxbox).pairNote("gamma", DAY)).toMatch(/other machine is reading it/);
      await mini.pages.pairPoll();
      await tickOf(linuxbox, 2);
      expect(mini.visits).toEqual(["gamma"]);
      expect(linuxbox.visits).toEqual(["alpha"]);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok" });
      expect(looksOf(linuxbox)).toHaveLength(1);
    });

    it("the owner's Refresh asks once more at once, and one warning a day is all there is", async () => {
      const { linuxbox, mini } = await setup();
      const undo = refusing();
      await runnerOf(linuxbox).runAll("schedule");
      await settle();
      const spy = askCalls();
      await runnerOf(linuxbox).runAll("refresh");
      await settle();
      const once = spy.count();
      expect(once).toBeGreaterThan(0);
      await runnerOf(linuxbox).runAll("refresh");
      await settle();
      expect(spy.count()).toBeGreaterThan(once);
      spy.stop();
      expect(looksOf(linuxbox)).toHaveLength(1);
      undo();
      await runnerOf(linuxbox).runAll("refresh");
      await settle();
      expect(asks()).toHaveLength(1);
      void mini;
    });

    it("a source read another way meanwhile (the identity came over) is not asked for", async () => {
      const blockedSet = new Set(["nytimes"]);
      const block = baseBlock(true, false);
      const linuxbox = node("linuxbox", { block, blockedSet, standby: "wait" });
      const undo = refusing();
      await runnerOf(linuxbox).runAll("schedule");
      await settle();
      blockedSet.clear();
      await tickOf(linuxbox, 2);
      expect(linuxbox.visits).toEqual(["alpha", "gamma"]);
      undo();
      await tickOf(linuxbox, 2, 40 * minute);
      await runnerOf(linuxbox).runAll("refresh");
      await settle();
      expect(asks()).toEqual([]);
    });

    it("the next day is another day: refused again, it is said again", async () => {
      const { linuxbox } = await setup();
      const undo = refusing();
      await runnerOf(linuxbox).runAll("schedule");
      await settle();
      expect(looksOf(linuxbox)).toHaveLength(1);
      clock += 24 * 60 * minute;
      await runnerOf(linuxbox).runAll("schedule");
      await settle();
      undo();
      expect(looksOf(linuxbox)).toHaveLength(2);
    });
  });

  describe("5: a read that ends after its failed answer, on the machine that then takes over the page's job the same day", () => {
    it("its own good output counts as the day's for that source: no second read there, and none by the other machine's course", async () => {
      const block = baseBlock(true, false);
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      let miniLost = true;
      let linuxboxLost = false;
      const mini = node("mini", { block, holds: ["nytimes"], lost: () => miniLost, onCapture: async (id) => (id === "gamma" ? held : undefined) });
      const linuxbox = node("linuxbox", { block, blocked: ["nytimes"], standby: "wait", lost: () => linuxboxLost });
      mini.pages.startPair();
      await runnerOf(linuxbox).runAll("schedule");
      await settle();
      expect(asks()).toHaveLength(1);
      // The mini claims and begins to read; the read does not end (the machine slept, say).
      void mini.pages.pairPoll();
      await settle();
      expect(answerNow()).toMatchObject({ status: "queued" });
      // Its answer is `failed` at 27 minutes (the timers of the answerer, said by hand here).
      clock += 28 * minute;
      cloud.set(`users/u1/bridge/v1/sourceAnswers/${ASK_ID}`, { data: { ...answerNow(), status: "failed", why: "failed" }, version: ++version });
      await tickOf(linuxbox, 1);
      expect(linuxbox.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "failed" });
      // The read ends well on the mini, after its answer.
      release();
      await settle();
      expect(mini.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok" });
      expect(mini.visits).toEqual(["gamma"]);
      // The job comes to the mini the same day (its tick had seen the job held elsewhere, as a node that is about to take it over has).
      await tickOf(mini, 1);
      miniLost = false;
      linuxboxLost = true;
      await tickOf(mini, 3);
      // No second read; its own output is the day's, and the day is published with it.
      expect(mini.visits).toEqual(["gamma"]);
      expect(mini.store.latestFrontPageRun("gamma", DAY)).toMatchObject({ state: "ok" });
      expect(docsOf()).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/gamma`]);
      // Once: the next ticks publish nothing more of it.
      const written = mini.writes.length;
      await tickOf(mini, 3);
      expect(mini.writes.length).toBe(written);
    });
  });

  describe("4: what the look for the standing asks swallowed is said once a day, by its kind", () => {
    it("a failure of the look: one warning a day with its kind and none of its text; looked for again at the ticks", async () => {
      const { get } = fake;
      let looks = 0;
      fake.get = async (path, options) => {
        if (path.includes("/sourceAsks/")) {
          looks++;
          throw Object.assign(new Error("SECRET-TEXT of the answer"), { status: 503 });
        }
        return get.call(fake, path, options);
      };
      try {
        const linuxbox = node("linuxbox", { block: baseBlock(true, false), blocked: ["nytimes"], standby: "wait" });
        await tickOf(linuxbox, 4);
        expect(looks).toBeGreaterThan(1);
        const said = looksOf(linuxbox).filter((m) => m.includes("standing from before the start"));
        expect(said).toEqual([expect.stringContaining("status 503")]);
        expect(said.join()).not.toContain("SECRET");
        // The next day: said again.
        clock += 24 * 60 * minute;
        await tickOf(linuxbox, 3);
        expect(looksOf(linuxbox).filter((m) => m.includes("standing from before the start"))).toHaveLength(2);
      } finally {
        fake.get = get;
      }
    });

    it("the rules refusing the look is said the same way, once", async () => {
      const { get } = fake;
      fake.get = async (path, options) => {
        if (path.includes("/sourceAsks/")) throw refusal();
        return get.call(fake, path, options);
      };
      try {
        const linuxbox = node("linuxbox", { block: baseBlock(true, false), blocked: ["nytimes"], standby: "wait" });
        await tickOf(linuxbox, 4);
        const said = looksOf(linuxbox).filter((m) => m.includes("standing from before the start"));
        expect(said).toEqual([expect.stringContaining("403")]);
      } finally {
        fake.get = get;
      }
    });
  });
});

