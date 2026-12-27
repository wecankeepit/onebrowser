/**
 * Card NR1 (24 December 2026): a source marked `refuses_here` (the site refuses this machine) is never opened from it, by any way: a run, a catch-up, a
 * Refresh press, a standby's visit, an ask of the other machine. It is passed over with no run row, and the page says so in plain words where it stands.
 * Made-up data throughout; the capture is a stand-in that records every address it is asked to open.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { frontPageSources, registerPagesRoutes } from "../src/api/front-page.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigError } from "../src/config/errors.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import type { PublishWriter } from "../src/front-page/publish.ts";
import type { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const NOW = new Date("2026-10-29T09:00:30Z");
const DAY = "2026-10-29";
const src = (id: string, profile = "anon", more: Record<string, unknown> = {}) => ({ id, label: id, profile, url: `https://${id}.example/`, ...more });
const make = (more: Record<string, unknown>): FrontPageConfig =>
  parseConfig(configYaml((d: any) => (d.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: [src("alpha"), src("bravo"), src("gamma", "nytimes", { url: "https://www.nytimes.com/", ...more })] }))).front_page!;
/** gamma is the Times: marked on the node it refuses, plain on the one that reads it. */
const marked = make({ refuses_here: true });
const plain = make({});

let hosted: Map<string, Record<string, unknown>>;
let writes: string[];
/** How long after `NOW` it is. */
let later = 0;
let readFails: boolean;
let dirs: string[];

interface Node {
  block: FrontPageConfig;
  name: string;
  store: Store;
  pages: FrontPages;
  visits: string[];
  events: { type: string; msg?: string }[];
  blocked: Set<string>;
  /** The pools (source ids) each one page was made from. */
  onePages: string[][];
}

function node(name: string, blocked: string[], others: string[] = [], mark = true, standby = false): Node {
  const root = mkdtempSync(join(tmpdir(), `hb3-${name}-`));
  dirs.push(root);
  const store = new Store(":memory:");
  const visits: string[] = [];
  const events: { type: string; msg?: string }[] = [];
  const blockedSet = new Set(blocked);
  const onePages: string[][] = [];
  const writer: PublishWriter = {
    write: async (docs) => {
      for (const doc of docs) {
        writes.push(`${name} ${doc.path}`);
        hosted.set(doc.path, doc.data);
      }
    },
    read: async (path) => {
      if (readFails) throw new Error("UNAVAILABLE");
      return hosted.get(path) ?? null;
    },
  };
  const pages = new FrontPages({
    registry: { store, record: (e: { type: string }) => events.push(e) } as unknown as Registry,
    secrets: { resolve: async () => "k" },
    root,
    config: () => ({ front_page: mark ? marked : plain, pages: [] }),
    writer: async () => writer,
    record: (e) => events.push(e as never),
    now: () => new Date(NOW.getTime() + later),
    jobBlocked: () => null,
    makeOnePage: (async (input: { used: string[]; day: string }) => {
      onePages.push([...input.used]);
      return {
        page: { day: input.day, generatedAt: NOW.toISOString(), model: "m", pool: 1, sources: input.used, missing: [], taste: { sampled: 0, of: null, why: "t" }, splash: [], picks: [] },
        usage: {},
        latencyMs: 1,
        dropped: 0,
        inputBytes: 1,
      };
    }) as never,
    identityBlocked: (profile) => blockedSet.has(profile),
    node: () => name,
    others: () => others,
    ...(standby ? { standbyRead: () => ({ kind: "visit", holder: "mini" }) } : {}),
    capture: (async (_deps: unknown, _block: unknown, source: { id: string }, day: string) => {
      visits.push(source.id);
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
          capturedAt: `${day}T09:00:00.000Z`,
          text: "x",
          bytes: 1,
          truncated: false,
          scroll: { steps: 0, settled: true },
          links: [{ n: 1, url: `https://${source.id}.example/${day}/1`, text: "one" }],
        },
      };
    }) as never,
    organise: (async (input: { capture: { source: string } }) => ({
      output: { source: input.capture.source, model: "m", thinkingBudget: 1, generatedAt: "x", articles: [{ n: 1, line: `${input.capture.source} says` }], drudge: { splash: [], rows: [], singles: [] } },
      usage: { promptTokens: 1, outputTokens: 1, thinkingTokens: 1 },
      latencyMs: 1,
      dropped: 0,
      shapeBent: 0,
      narrativeCoverage: 0,
      backgroundBytes: 0,
    })) as never,
  });
  return { name, block: mark ? marked : plain, store, pages, visits, events, blocked: blockedSet, onePages };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const docsOf = (day: string) => [...hosted.keys()].filter((path) => path.startsWith(`days/${day}/sources/`)).sort();
beforeEach(() => {
  hosted = new Map();
  writes = [];
  readFails = false;
  later = 0;
  dirs = [];
});
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const runner = (n: Node) => n.pages.page("front")!.runner;
/** What the API's route is given for the page: the page's store, files and runner, and its block. */
const depsOf = (n: Node) => {
  const parts = n.pages.page("front")!;
  return { store: n.store, files: parts.files, runner: parts.runner, block: () => n.block } as never as Parameters<typeof frontPageSources>[0];
};
const sourcesOf = (n: Node, day = DAY) => frontPageSources(depsOf(n), n.block, day, { kind: "yesterday" });
const gamma = (n: Node) => sourcesOf(n).find((s) => s.id === "gamma")!;
const runsOf = (n: Node) => n.store.latestFrontPageRun("gamma", DAY);

describe("a source that refuses this machine", () => {
  it("is never opened, on any way: schedule, catch-up, standby (the identity held by the other node, a visit allowed) and a Refresh of it alone", async () => {
    for (const standby of [false, true]) {
      const lb = node("omarchy", standby ? ["nytimes"] : [], ["mini"], true, standby);
      await runner(lb).runAll("schedule");
      await runner(lb).runAll("catch-up");
      await runner(lb).runAll("refresh", "gamma");
      await runner(lb).runAll("pair", "gamma");
      await runner(lb).readFor("gamma");
      await settle();
      expect(lb.visits).toContain("alpha");
      expect(lb.visits).not.toContain("gamma");
      // Passed over as a held source is: no run row, no event of a failure, nothing in the failing notice.
      expect(runsOf(lb)).toBeNull();
      expect(lb.events.filter((e) => e.type === "front_page.failed" && e.msg?.startsWith("gamma"))).toEqual([]);
      expect(runner(lb).status.sources.find((s) => s.id === "gamma")?.state).toBe("skipped");
    }
  });

  it("is not opened by a tick that resumes the waiting sources, whether the identity is free or not", async () => {
    const lb = node("omarchy", [], ["mini"]);
    await runner(lb).runAll("schedule");
    await settle();
    for (let i = 0; i < 4; i++) {
      later = (i + 1) * 3_600_000;
      await runner(lb).tick();
      await settle();
    }
    expect(lb.visits.filter((id) => id === "gamma")).toEqual([]);
    expect(runsOf(lb)).toBeNull();
  });

  it("is left alone by a press of Refresh of it: 409 with the page's sentence; a press for the whole page reads the others and passes it over", async () => {
    const lb = node("omarchy", [], ["mini"]);
    const handlers = new Map<string, (request: any, reply: any) => any>();
    const app = { get: () => undefined, put: () => undefined, post: (path: string, h: (request: any, reply: any) => any) => handlers.set(path, h) };
    registerPagesRoutes(app as never, { list: () => lb.pages.list(), page: () => depsOf(lb) });
    const call = async (body: unknown) => {
      let status = 0;
      let sent: any = null;
      const rep: any = { code: (n: number) => ((status = n), rep), send: (b: unknown) => ((sent = b), rep) };
      await handlers.get("/api/pages/:page/refresh")!({ params: { page: "front" }, url: "/api/pages/front/refresh", body }, rep);
      return { status, sent };
    };
    const one = await call({ source: "gamma" });
    expect(one.status).toBe(409);
    expect(one.sent).toMatchObject({ error: "refuses_here" });
    expect(one.sent.message).toBe("This site doesn't let omarchy in. The other machine (mini) reads it when it's on.");
    await settle();
    expect(lb.visits).toEqual([]);
    expect((await call({})).status).toBe(202);
    await settle();
    expect(lb.visits.sort()).toEqual(["alpha", "bravo"]);
  });

  it("is passed over when the other machine's ask would answer it: the answerer does not read it for another node (refused, nothing opened)", async () => {
    const mini = node("omarchy", [], ["mini"]);
    await runner(mini).readFor("gamma", async () => true);
    expect(mini.visits).toEqual([]);
  });

  it("is said in plain words at its place: one other machine named, two as 'another machine', and a source read well is not touched", async () => {
    const one = node("omarchy", [], ["mini"]);
    await runner(one).runAll("schedule");
    await settle();
    expect(gamma(one)).toMatchObject({ state: "not_read", reason: "This site doesn't let omarchy in. The other machine (mini) reads it when it's on." });
    const two = node("omarchy", [], ["mini", "macbook"]);
    await runner(two).runAll("schedule");
    await settle();
    expect(gamma(two).reason).toBe("This site doesn't let omarchy in. Another machine reads it when it's on.");
    expect(sourcesOf(one).find((s) => s.id === "alpha")).toMatchObject({ state: "ok", reason: null });
  });

  it("keeps the mini's page: the node that has it marked publishes the others, leaves the mini's document of the source as it was, and lists it in its place", async () => {
    hosted.set(`days/${DAY}/sources/gamma`, { day: DAY, source: "gamma", page: "mini's page", firstSeen: "{}" });
    const lb = node("omarchy", [], ["mini"]);
    await runner(lb).runAll("schedule");
    await settle();
    expect(hosted.get(`days/${DAY}/sources/gamma`)).toEqual({ day: DAY, source: "gamma", page: "mini's page", firstSeen: "{}" });
    expect(writes).not.toContain(`omarchy days/${DAY}/sources/gamma`);
    expect((hosted.get("frontPage/meta") as any).order).toEqual(["alpha", "bravo", "gamma"]);
    expect((hosted.get("frontPage/meta") as any).sources.map((s: any) => s.id)).toEqual(["alpha", "bravo", "gamma"]);
  });

  it("is read as before by the node without the mark, which reads and publishes it when the job comes back", async () => {
    const mini = node("mini", [], ["omarchy"], false);
    await runner(mini).runAll("schedule");
    await settle();
    expect(mini.visits).toEqual(["alpha", "bravo", "gamma"]);
    expect(docsOf(DAY)).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/bravo`, `days/${DAY}/sources/gamma`]);
    expect(gamma(mini)).toMatchObject({ state: "ok", reason: null });
  });

  it("is the same on a single machine with no holds (no identity check, no peers): not opened, and the sentence says another machine", async () => {
    const solo = node("omarchy", [], []);
    await runner(solo).runAll("schedule");
    await settle();
    expect(solo.visits).toEqual(["alpha", "bravo"]);
    expect(gamma(solo).reason).toBe("This site doesn't let omarchy in. Another machine reads it when it's on.");
  });
});

describe("a read that ended with the site's own 403", () => {
  const finished = (n: Node, state: "walled" | "failed", reason: string) => {
    const id = n.store.startFrontPageRun("gamma", DAY, NOW.toISOString(), null);
    n.store.finishFrontPageRun(id, { state, reason, woke: false, finished_at: NOW.toISOString() });
  };
  it("says the site refused this machine today, and nothing of the other machine, where it is not marked; the repeat of a known wall says it too", () => {
    for (const reason of ["HTTP 403, not otherwise classified", "unknown is open on nytimes.com; not asking again yet"]) {
      const n = node("omarchy", [], ["mini"], false);
      finished(n, "walled", reason);
      expect(gamma(n)).toMatchObject({ state: "walled", reason: "This site refused omarchy today (403)." });
    }
  });
  it("leaves a check, a Cloudflare 403 and an ordinary failure as they are", () => {
    for (const [state, reason] of [["walled", "HTTP 403 served by Cloudflare"], ["walled", "captcha is open on nytimes.com; not asking again yet"], ["failed", "no story links were found on the page"]] as const) {
      const n = node("omarchy", [], ["mini"], false);
      finished(n, state, reason);
      expect(gamma(n).reason).toBe(reason);
    }
  });
});

describe("the line in the config", () => {
  it("is off by default, a boolean, and an older build (a strict block) would refuse it", () => {
    expect(plain.sources[2]!.refuses_here).toBeUndefined();
    expect(marked.sources[2]!.refuses_here).toBe(true);
    expect(() => make({ refuses_here: "yes" })).toThrow(ConfigError);
  });
});
