/**
 * Card HB3 (23 December 2026): a source one node passed over for its identity (wsj on bcpl, nytimes on pgcmls) is named in the page job's state; the node that
 * takes the job and can use the identity reads only it, once, after the day's other sources are here from the published copy, and publishes the day whole.
 * Two nodes with their own stores and files and one fake mirror between them; made-up data throughout.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import type { PublishWriter } from "../src/front-page/publish.ts";
import { pageAdapter } from "../src/holds/job-adapters.ts";
import type { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const NOW = new Date("2026-10-29T09:00:30Z");
const DAY = "2026-10-29";
const src = (id: string, profile = "anon", more: Record<string, unknown> = {}) => ({ id, label: id, profile, url: `https://${id}.example/`, ...more });
const block: FrontPageConfig = {
  ...parseConfig(configYaml((d: any) => (d.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: [src("alpha"), src("bravo"), src("gamma", "nytimes", { signed_in_only: true, url: "https://www.nytimes.com/" })] }))).front_page!,
};

let hosted: Map<string, Record<string, unknown>>;
let writes: string[];
/** How long after `NOW` it is. */
let later = 0;
let readFails: boolean;
let dirs: string[];

interface Node {
  name: string;
  store: Store;
  pages: FrontPages;
  visits: string[];
  events: { type: string; msg?: string }[];
  blocked: Set<string>;
  /** The pools (source ids) each one page was made from. */
  onePages: string[][];
}

function node(name: string, blocked: string[]): Node {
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
    config: () => ({ front_page: block, pages: [] }),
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
  return { name, store, pages, visits, events, blocked: blockedSet, onePages };
}
const adapter = (n: Node) => pageAdapter({ entry: () => n.pages.entries()[0]!, parts: () => n.pages.page("front"), store: n.store, now: () => NOW })!;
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

/** linuxbox runs the day with the identity of gamma held by the mini; returns it and the state it would hand over. */
async function linuxboxRan() {
  const linuxbox = node("linuxbox", ["nytimes"]);
  await linuxbox.pages.page("front")!.runner.runAll("schedule");
  await settle();
  return { linuxbox, state: adapter(linuxbox).export() as Record<string, any> };
}

describe("a source passed over for its identity", () => {
  it("is named in the job's state by day, ids only, and is absent from the day's page", async () => {
    const { linuxbox, state } = await linuxboxRan();
    expect(linuxbox.visits).toEqual(["alpha", "bravo"]);
    expect(state["passedOver"]).toEqual({ [DAY]: ["gamma"] });
    expect(docsOf(DAY)).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/bravo`]);
    // Nothing else of it in the state: no row for it.
    expect(Object.keys(state["runs"][DAY]).sort()).toEqual(["alpha", "bravo"]);
  });

  it("is read by the node that takes the job and holds the identity: only it, once, the rest from the published copy, the day published whole", async () => {
    const { state } = await linuxboxRan();
    const before = new Map([...hosted].map(([path, data]) => [path, JSON.stringify(data)]));
    writes = [];
    const mini = node("mini", []);
    adapter(mini).import(state, { node: "linuxbox" } as never);
    const runner = mini.pages.page("front")!.runner;
    // The restore of this take-over is not done yet: the first tick holds, and starts it.
    expect(await runner.tick()).toBe(false);
    expect(mini.visits).toEqual([]);
    await settle();
    expect(await runner.tick()).toBe(true);
    await settle();
    expect(mini.visits).toEqual(["gamma"]);
    expect(docsOf(DAY)).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/bravo`, `days/${DAY}/sources/gamma`]);
    // The pages the other node made stay as they were; only gamma's page is written (the day's calendar and the meta are merged, not the pages).
    for (const source of ["alpha", "bravo"]) {
      expect(writes).not.toContain(`mini days/${DAY}/sources/${source}`);
      expect(JSON.stringify(hosted.get(`days/${DAY}/sources/${source}`))).toBe(before.get(`days/${DAY}/sources/${source}`));
    }
    expect(writes).toContain(`mini days/${DAY}/sources/gamma`);
    // Their outputs are here, rebuilt, with no visit; and nothing is read a second time.
    const parts = mini.pages.page("front")!;
    expect(parts.files.readOutput(DAY, "alpha")?.model).toBe("the published copy");
    expect(parts.files.readOutput(DAY, "gamma")?.model).toBe("m");
    expect(await runner.tick()).toBe(false);
    expect(mini.visits).toEqual(["gamma"]);
    expect(mini.events.some((e) => e.type === "front_page.resumed")).toBe(true);
  });

  it("is not read, and nothing is published, while the published copy cannot be read", async () => {
    const { state } = await linuxboxRan();
    writes = [];
    readFails = true;
    const mini = node("mini", []);
    adapter(mini).import(state, { node: "linuxbox" } as never);
    const runner = mini.pages.page("front")!.runner;
    for (let i = 0; i < 3; i++) {
      expect(await runner.tick()).toBe(false);
      await settle();
    }
    expect(mini.visits).toEqual([]);
    expect(writes).toEqual([]);
    expect(mini.events.filter((e) => e.type === "front_page.resume_held")).toHaveLength(1);
    // And when it can be read again, the next try goes on (card HB4: a minute after the first, then at growing waits).
    readFails = false;
    later = 60_000;
    await runner.tick();
    await settle();
    expect(await runner.tick()).toBe(true);
    await settle();
    expect(mini.visits).toEqual(["gamma"]);
  });

  it("is not read while a source another node ran well has no output here (its published page is missing)", async () => {
    const { state } = await linuxboxRan();
    hosted.delete(`days/${DAY}/sources/alpha`);
    writes = [];
    const mini = node("mini", []);
    adapter(mini).import(state, { node: "linuxbox" } as never);
    const runner = mini.pages.page("front")!.runner;
    await runner.tick();
    await settle();
    expect(await runner.tick()).toBe(false);
    expect(mini.visits).toEqual([]);
    expect(writes).toEqual([]);
    expect(mini.events.filter((e) => e.type === "front_page.resume_held").map((e) => e.msg).join("\n")).toMatch(/alpha has no output here/);
  });

  it("waits while the new holder cannot use the identity either, and a state without the field (an older build) changes nothing", async () => {
    const { state } = await linuxboxRan();
    const blind = node("mini", ["nytimes"]);
    adapter(blind).import(state, { node: "linuxbox" } as never);
    await blind.pages.page("front")!.runner.tick();
    await settle();
    expect(await blind.pages.page("front")!.runner.tick()).toBe(false);
    expect(blind.visits).toEqual([]);

    const { passedOver: _gone, ...older } = state;
    const mini = node("mini", []);
    adapter(mini).import(older, { node: "linuxbox" } as never);
    await mini.pages.page("front")!.runner.tick();
    await settle();
    expect(await mini.pages.page("front")!.runner.tick()).toBe(false);
    expect(mini.visits).toEqual([]);
  });
});

describe("the one page after a take-over (card PG2)", () => {
  it("is made once from the rebuilt outputs, no visit, and not before the restore is done", async () => {
    const { state } = await linuxboxRan();
    const mini = node("mini", ["nytimes"]);
    // Its own read of one source today, with the restore of the take-over still owed: the pool would be a part of the day.
    adapter(mini).import(state, { node: "linuxbox" } as never);
    const parts = mini.pages.page("front")!;
    parts.files.writeOutput(DAY, { source: "alpha", model: "m", thinkingBudget: 0, generatedAt: "x", articles: [{ n: 1, line: "own" }], drudge: { splash: [], rows: [], singles: [] }, links: [{ n: 1, url: "https://alpha.example/own", text: "own" }] });
    await mini.pages.tick();
    expect(mini.onePages).toEqual([]);
    // The restore runs (the first run or publish asks for it; the tick's runner does here), and then the one page is made, once.
    await parts.restorer.ensure();
    expect(parts.restorer.pending()).toBe(false);
    await mini.pages.tick();
    await settle();
    expect(mini.onePages).toHaveLength(1);
    expect(mini.onePages[0]!.sort()).toEqual(["alpha", "bravo"]);
    await mini.pages.tick();
    await settle();
    expect(mini.onePages).toHaveLength(1);
    expect(mini.visits).toEqual([]);
  });

  it("waits while a source the other node passed over is to be read here, and the run that reads it makes the page", async () => {
    const { state } = await linuxboxRan();
    const mini = node("mini", []);
    adapter(mini).import(state, { node: "linuxbox" } as never);
    const parts = mini.pages.page("front")!;
    await parts.restorer.ensure();
    await mini.pages.tick();
    await settle();
    // The tick began the resume (gamma is readable here); the page was made once, after the run, from all three.
    expect(mini.visits).toEqual(["gamma"]);
    expect(mini.onePages).toHaveLength(1);
    expect(mini.onePages[0]!.sort()).toEqual(["alpha", "bravo", "gamma"]);
  });
});

describe("a state the last holder did not write (card TS1, second round)", () => {
  /** What the mini wrote before it handed the job over: it had run nothing of today. */
  const minisOwn = () => adapter(node("mini", [])).export();
  /** Linuxbox took the page over before the hour, could not read the state, made and published the page from the sources it can read (gamma, on nytimes, it could not), and handed back; the mini reads its own old state at 10:30Z. */
  async function takenBack(blocked: string[] = [], lastHolder: string | null = "linuxbox", writer = "mini") {
    await linuxboxRan();
    writes = [];
    later = 90 * 60_000;
    const mini = node("mini", blocked);
    adapter(mini).import(minisOwn(), { node: writer, updatedAt: null, lastHolder });
    return mini;
  }
  const ticks = async (mini: Node, n = 4) => {
    for (let i = 0; i < n; i++) {
      await mini.pages.page("front")!.runner.tick();
      await settle();
    }
  };

  it("S2: the source linuxbox could not read has no run row and no output after the restore: it counts as passed over and is read, once, and only it; the day is published whole", async () => {
    const mini = await takenBack();
    await ticks(mini);
    expect(mini.visits).toEqual(["gamma"]);
    expect(docsOf(DAY)).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/bravo`, `days/${DAY}/sources/gamma`]);
    expect(writes).not.toContain(`mini days/${DAY}/sources/alpha`);
    expect(writes).toContain(`mini days/${DAY}/sources/gamma`);
    expect(mini.events.filter((e) => e.type === "front_page.passed_over_inferred").map((e) => e.msg)).toHaveLength(1);
    expect(mini.events.find((e) => e.type === "front_page.passed_over_inferred")!.msg).toMatch(/gamma has no run and no output here/);
    // The words fit a source this machine may never read (`refuses_here`) as well as one waiting for an identity: it says "or by a machine that can read it".
    expect(mini.events.find((e) => e.type === "front_page.passed_over_inferred")!.msg).toMatch(/or by a machine that can read it$/);
    // once: nothing is read again
    await ticks(mini, 2);
    expect(mini.visits).toEqual(["gamma"]);
  });

  it("S2b: before this repair, the same take-over read nothing (the day counted as attempted): the way it was when the last holder is not known", async () => {
    const mini = await takenBack([], null);
    await ticks(mini);
    expect(mini.visits).toEqual([]);
    expect(docsOf(DAY)).toEqual([`days/${DAY}/sources/alpha`, `days/${DAY}/sources/bravo`]);
  });

  it("S2c: a state the last holder did write works as today: nothing is counted as passed over from a state that names nothing", async () => {
    const mini = await takenBack([], "linuxbox", "linuxbox");
    await ticks(mini);
    expect(mini.visits).toEqual([]);
    expect(mini.events.some((e) => e.type === "front_page.passed_over_inferred")).toBe(false);
  });

  it("S2d: a wall or a held identity holds as always: the source is counted, and waits until its identity is usable here", async () => {
    const mini = await takenBack(["nytimes"]);
    await ticks(mini);
    expect(mini.visits).toEqual([]);
    expect(mini.events.some((e) => e.type === "front_page.passed_over_inferred")).toBe(true);
    mini.blocked.delete("nytimes");
    await ticks(mini);
    expect(mini.visits).toEqual(["gamma"]);
  });

  it("S2e: not before the restore is done, and then only the sources the published copy does not have: while its copy cannot be read nothing is counted or read; afterwards only gamma is named", async () => {
    await linuxboxRan();
    writes = [];
    later = 90 * 60_000;
    readFails = true;
    const mini = node("mini", []);
    adapter(mini).import(minisOwn(), { node: "mini", updatedAt: null, lastHolder: "linuxbox" });
    await ticks(mini, 3);
    expect(mini.visits).toEqual([]);
    expect(mini.events.some((e) => e.type === "front_page.passed_over_inferred")).toBe(false);
    readFails = false;
    later = 90 * 60_000 + 60_000;
    await ticks(mini, 5);
    const said = mini.events.filter((e) => e.type === "front_page.passed_over_inferred");
    expect(said).toHaveLength(1);
    expect(said[0]!.msg).toMatch(/: the state the last holder left was not written by it, and gamma has no run/);
    expect(mini.visits).toEqual(["gamma"]);
  });

  it("S2f: a take-over of the node's own hold again (no last holder) and a state written by an older holder that names the day (a source passed over there) are as before", async () => {
    const { state } = await linuxboxRan();
    writes = [];
    later = 90 * 60_000;
    const mini = node("mini", []);
    adapter(mini).import(state, { node: "linuxbox", updatedAt: null, lastHolder: "linuxbox" });
    await ticks(mini);
    expect(mini.visits).toEqual(["gamma"]);
    expect(mini.events.some((e) => e.type === "front_page.passed_over_inferred")).toBe(false);
  });

  it("S2g: not before the page's hour: nothing is counted at half past four, and at the hour it is", async () => {
    await linuxboxRan();
    writes = [];
    later = -30 * 60_000;
    const mini = node("mini", []);
    adapter(mini).import(minisOwn(), { node: "mini", updatedAt: null, lastHolder: "linuxbox" });
    await ticks(mini, 3);
    expect(mini.events.some((e) => e.type === "front_page.passed_over_inferred")).toBe(false);
    later = 90 * 60_000;
    await ticks(mini, 4);
    expect(mini.events.filter((e) => e.type === "front_page.passed_over_inferred")).toHaveLength(1);
    expect(mini.visits).toEqual(["gamma"]);
  });

  it("S3: the job comes back before the hour with a state the last holder did not write and nothing run today: the ordinary run at the hour reads everything once, is not a resumption, names no source as passed over, and is not started again", async () => {
    later = -10 * 60_000;
    const mini = node("mini", []);
    adapter(mini).import(minisOwn(), { node: "mini", updatedAt: null, lastHolder: "linuxbox" });
    await ticks(mini, 3);
    expect(mini.visits).toEqual([]);
    later = 0;
    await ticks(mini, 3);
    expect(mini.visits.sort()).toEqual(["alpha", "bravo", "gamma"]);
    expect(mini.events.some((e) => e.type === "front_page.passed_over_inferred")).toBe(false);
    expect(mini.events.some((e) => e.type === "front_page.resumed")).toBe(false);
    // the run is over; more ticks inside the hour do not start another
    later = 30_000;
    await ticks(mini, 4);
    expect(mini.visits).toHaveLength(3);
  });

  it("S3b: not while a run is going: the guess waits for it (the sources it has not read are not counted as passed over)", async () => {
    await linuxboxRan();
    later = 90 * 60_000;
    const mini = node("mini", []);
    adapter(mini).import(minisOwn(), { node: "mini", updatedAt: null, lastHolder: "linuxbox" });
    const runner = mini.pages.page("front")!.runner;
    await runner.tick();
    await settle();
    // a run of this node's own is queued or going: nothing is counted yet
    void runner.runAll("schedule");
    expect(runner.status.running || runner.status.queued).toBeTruthy();
    await runner.tick();
    expect(mini.events.some((e) => e.type === "front_page.passed_over_inferred")).toBe(false);
    await settle();
    await settle();
  });

  it("S3c: taken over inside the page's own hour, the guessed source is read once and the hour's scheduled run is not made on top of it", async () => {
    await linuxboxRan();
    writes = [];
    later = 20_000;
    const mini = node("mini", []);
    adapter(mini).import(minisOwn(), { node: "mini", updatedAt: null, lastHolder: "linuxbox" });
    // The restore of the published copy is done (a start's catch-up awaits it) before the first tick that can count anything.
    await mini.pages.page("front")!.restorer.ensure();
    await ticks(mini, 5);
    later = 40_000;
    await ticks(mini, 4);
    expect(mini.visits).toEqual(["gamma"]);
  });
});

