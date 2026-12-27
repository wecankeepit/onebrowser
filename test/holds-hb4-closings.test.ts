/**
 * Card HB4, the three closings (24 December 2026; the manager's rulings on the second look): (1) a source the other machine read on its own identity whose
 * page never came counts as not read here, though it was passed over for that identity; (2) a copy that cannot be read although the line is up is given
 * up on after four hours, and the line's own hours stand still; the attention row stands until each source given up on has a read of its own, with the
 * true reason; (3) the one page waits while the day is owed a source and is made again once when sources come in after it, two model calls a day at most.
 * One node with its own store and files and a fake mirror; made-up data throughout.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import type { PublishWriter } from "../src/front-page/publish.ts";
import { OnePageEditor } from "../src/front-page/one-page.ts";
import { FrontPageFiles } from "../src/front-page/files.ts";
import { UNREAD_GIVE_UP_MS } from "../src/front-page/restore.ts";
import type { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

// 7 o'clock in New York: the page's hour is past, so a tick schedules nothing of its own.
const NOW = new Date("2026-10-29T11:00:30Z");
const DAY = "2026-10-29";
const src = (id: string, profile = "anon", more: Record<string, unknown> = {}) => ({ id, label: id, profile, url: `https://${id}.example/`, ...more });
const block: FrontPageConfig = {
  ...parseConfig(configYaml((d: any) => (d.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: [src("alpha"), src("bravo"), src("gamma", "nytimes", { signed_in_only: true, url: "https://www.nytimes.com/" }), src("delta", "nytimes", { url: "https://www.nytimes.com/section/world" })] }))).front_page!,
};

let hosted: Map<string, Record<string, unknown>>;
let writes: string[];
/** How long after `NOW` it is. */
let later = 0;
/** How the published copy cannot be read: not at all, or the store (an error that is not the line's), or this machine's own line. */
let readFails: "no" | "store" | "line";
let dirs: string[];
let lateCalls: [string, string | null][];
/** The config has no front page any more; the mirror is off here. */
let pagesOut = false;
let mirrorOff = false;
/** The other machine is using the profile: no standby's visit now. */
let visitsRefused = false;
/** The one page's model call never answers. */
let hangOnePage = false;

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
      if (readFails === "store") throw new Error("7 PERMISSION_DENIED: Missing or insufficient permissions");
      if (readFails === "line") throw Object.assign(new Error("getaddrinfo ENOTFOUND firestore.example"), { code: "ENOTFOUND" });
      return hosted.get(path) ?? null;
    },
  };
  const pages = new FrontPages({
    registry: { store, record: (e: { type: string }) => events.push(e), notePageLate: (page: string, detail: string | null) => lateCalls.push([page, detail]) } as unknown as Registry,
    secrets: { resolve: async () => "k" },
    root,
    config: () => ({ front_page: pagesOut ? null : block, pages: [] }),
    writer: async () => (mirrorOff ? { off: "off here" } : writer),
    record: (e) => events.push(e as never),
    now: () => new Date(NOW.getTime() + later),
    jobBlocked: () => null,
    makeOnePage: (async (input: { used: string[]; day: string }) => {
      onePages.push([...input.used]);
      if (hangOnePage) await new Promise<void>(() => undefined);
      return {
        page: { day: input.day, generatedAt: NOW.toISOString(), model: "m", pool: 1, sources: input.used, missing: [], taste: { sampled: 0, of: null, why: "t" }, splash: [], picks: [] },
        usage: {},
        latencyMs: 1,
        dropped: 0,
        inputBytes: 1,
      };
    }) as never,
    identityBlocked: (profile) => blockedSet.has(profile),
    // The other machine is alive and holds what is blocked: its listing may be visited as a standby's, a sign-in one not.
    standbyRead: (profile) => (blockedSet.has(profile) && !visitsRefused ? { kind: "visit" as const, holder: "linuxbox" } : null),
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
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const MIN = 60_000;
const HOUR = 60 * MIN;

beforeEach(() => {
  hosted = new Map();
  writes = [];
  readFails = "no";
  later = 0;
  dirs = [];
  lateCalls = [];
  hangOnePage = false;
  pagesOut = false;
  mirrorOff = false;
  visitsRefused = false;
});
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A row as the other machine's state imports it: it read the source well, on its own identity. */
function ranElsewhere(n: Node, source: string) {
  const at = new Date(NOW.getTime()).toISOString();
  const id = n.store.startFrontPageRun(source, DAY, at, "m");
  n.store.finishFrontPageRun(id, { state: "skipped", reason: `ran on linuxbox: ok at ${at}`, woke: false, finished_at: at });
}
/** Ticks, a few minutes at a time, to `to` minutes after `NOW`, the work each starts being let end. */
async function ticksTo(n: Node, to: number, step = 5) {
  const runner = n.pages.page("front")!.runner;
  for (; later < to * MIN; later += step * MIN) {
    await runner.tick();
    await settle();
  }
}
const gaveUp = (n: Node) => n.events.filter((e) => e.type === "front_page.restore_gave_up");
const lateNow = () => lateCalls.at(-1)?.[1] ?? null;

describe("closing 1: a source the other machine read on its own identity and whose page never came", () => {
  it("counts as not read here though it was passed over for that identity: given up on once, read as a standby's visit where RS1 allows, passed over where it needs the sign-in", async () => {
    const mini = node("mini", ["nytimes"]);
    for (const source of ["delta", "gamma"]) {
      ranElsewhere(mini, source);
      mini.pages.page("front")!.runner.notePassedOver(DAY, [source]);
    }
    // alpha and bravo came from the published copy, as outputs here.
    const parts = mini.pages.page("front")!;
    for (const source of ["alpha", "bravo"]) {
      parts.files.writeOutput(DAY, { source, model: "the published copy", thinkingBudget: 1, generatedAt: NOW.toISOString(), articles: [], drudge: { splash: [], rows: [], singles: [] } });
      const id = mini.store.startFrontPageRun(source, DAY, NOW.toISOString(), null);
      mini.store.finishFrontPageRun(id, { state: "ok", reason: "restored from the published copy", woke: false, finished_at: NOW.toISOString() });
    }
    await ticksTo(mini, 100);
    expect(gaveUp(mini)).toEqual([]);
    expect(mini.visits).toEqual([]);
    await ticksTo(mini, 150);
    // Once; delta is visited as the standby, gamma (sign-in) is passed over, and the row stands for it.
    expect(gaveUp(mini)).toHaveLength(1);
    expect(mini.visits).toEqual(["delta"]);
    expect(mini.store.latestFrontPageRun("delta", DAY)?.reason).toMatch(/as the standby/);
    expect(mini.pages.page("front")!.runner.passedOver(DAY)).toEqual(["gamma"]);
    // delta was read; of gamma it says why it is missing, and no longer that this machine is making it.
    expect(lateNow()).toContain("and has not published them. gamma is missing today: the sign-in for it is on the other machine.");
    expect(lateNow()).not.toContain("is making");
    expect(gaveUp(mini)[0]!.msg).toContain("this machine reads delta now, once; gamma needs a sign-in the other machine has, and is missing here");
    await ticksTo(mini, 300);
    expect(gaveUp(mini)).toHaveLength(1);
    expect(mini.visits).toEqual(["delta"]);
    // The identity comes here: gamma is read, and the row goes.
    mini.blocked.clear();
    await ticksTo(mini, 330);
    expect(mini.visits).toContain("gamma");
    expect(lateNow()).toBeNull();
  }, 60_000);
});

describe("closing 2: a copy that cannot be read although the line is up", () => {
  async function aloneMissing(mode: "store" | "line") {
    const mini = node("mini", []);
    ranElsewhere(mini, "alpha");
    await ticksTo(mini, 5);
    readFails = mode;
    return mini;
  }

  it("is given up on after four hours of that, and the missing part is made here; the row names the true reason and stands until it is made", async () => {
    const mini = await aloneMissing("store");
    await ticksTo(mini, 4 * 60 - 20);
    expect(gaveUp(mini)).toEqual([]);
    expect(mini.visits).toEqual([]);
    await ticksTo(mini, 4 * 60 + 40);
    expect(gaveUp(mini)).toHaveLength(1);
    expect(mini.visits).toContain("alpha");
    const said = lateCalls.map(([, detail]) => detail).find((d) => d !== null)!;
    expect(said).toMatch(/the published copy of it could not be read here for four hours \(.*(Missing or insufficient permissions|permission)/i);
    expect(UNREAD_GIVE_UP_MS).toBe(4 * HOUR);
    // Made here: the row is gone.
    expect(lateNow()).toBeNull();
    expect(gaveUp(mini)[0]!.msg).toMatch(/for alpha could not be read here for four hours \(/);
    expect(said).not.toContain("has not published");
  }, 60_000);

  it("time in which this machine's own line is out stands still", async () => {
    const mini = await aloneMissing("line");
    await ticksTo(mini, 6 * 60);
    expect([gaveUp(mini), mini.visits]).toEqual([[], []]);
    // The line is back and the copy is readable but still lacks it: the usual two hours of tries, then it is made.
    readFails = "no";
    await ticksTo(mini, 6 * 60 + 100);
    expect(gaveUp(mini)).toEqual([]);
    await ticksTo(mini, 6 * 60 + 150);
    expect(gaveUp(mini)).toHaveLength(1);
    expect(mini.visits).toContain("alpha");
  }, 60_000);

  it("a line that is out in between is not counted: the four hours are of the store's own failing", async () => {
    const mini = await aloneMissing("store");
    await ticksTo(mini, 3 * 60);
    readFails = "line";
    await ticksTo(mini, 5 * 60);
    readFails = "store";
    // Under three hours before the cut and one since do not make the four, whatever the clock says.
    await ticksTo(mini, 6 * 60);
    expect(gaveUp(mini)).toEqual([]);
    await ticksTo(mini, 7 * 60);
    expect(gaveUp(mini)).toHaveLength(1);
  }, 120_000);
});

/** The other three sources are here, read by this machine. */
function readHere(n: Node, ...sources: string[]) {
  for (const source of sources) {
    n.pages.page("front")!.files.writeOutput(DAY, { source, model: "m", thinkingBudget: 1, generatedAt: NOW.toISOString(), articles: [{ n: 1, line: "x" }], drudge: { splash: [], rows: [], singles: [] }, links: [{ n: 1, url: "https://x.example/1", text: "x" }] } as never);
    const id = n.store.startFrontPageRun(source, DAY, NOW.toISOString(), "m");
    n.store.finishFrontPageRun(id, { state: "ok", reason: null, woke: false, finished_at: NOW.toISOString() });
  }
}

describe("the row of a source given up on, on lw-b6 (the second look's findings)", () => {
  /** gamma needs the sign-in the other machine has: given up on, passed over here, and the row stands. */
  async function gammaMissing() {
    const mini = node("mini", ["nytimes"]);
    readHere(mini, "alpha", "bravo", "delta");
    ranElsewhere(mini, "gamma");
    await ticksTo(mini, 150);
    expect(gaveUp(mini)).toHaveLength(1);
    expect(mini.visits).toEqual([]);
    expect(lateNow()).toBe("The other machine began 1 of the 4 sources of today's page and has not published it. gamma is missing today: the sign-in for it is on the other machine. Nothing for you to do.");
    return mini;
  }

  it("a Refresh of that one source takes it off", async () => {
    const mini = await gammaMissing();
    mini.blocked.clear();
    await mini.pages.page("front")!.runner.runAll("refresh", "gamma");
    await settle();
    expect(mini.store.latestFrontPageRun("gamma", DAY)?.state).toBe("ok");
    expect(lateNow()).toBeNull();
  }, 60_000);

  it("a Refresh of another source doesn't", async () => {
    const mini = await gammaMissing();
    await mini.pages.page("front")!.runner.runAll("refresh", "alpha");
    await settle();
    expect(lateNow()).toContain("gamma is missing today");
  }, 60_000);

  it("goes at the next tick when the page is switched off or taken out of the config, and at midnight", async () => {
    for (const how of ["off", "out", "midnight"] as const) {
      later = 0;
      lateCalls = [];
      const mini = await gammaMissing();
      const was = { enabled: block.enabled, sources: block.sources };
      try {
        if (how === "off") (block as { enabled: boolean }).enabled = false;
        if (how === "out") pagesOut = true;
        if (how === "midnight") later = 17.2 * HOUR;
        await mini.pages.tick();
        await settle();
        expect(lateNow(), how).toBeNull();
      } finally {
        (block as { enabled: boolean }).enabled = was.enabled;
        pagesOut = false;
      }
    }
  }, 60_000);

  it("a source a visit would do for, while the other machine is using the profile, is said so, and not to need the sign-in", async () => {
    const mini = node("mini", ["nytimes"]);
    readHere(mini, "alpha", "bravo", "gamma");
    ranElsewhere(mini, "delta");
    visitsRefused = true;
    await ticksTo(mini, 150);
    expect(mini.visits).toEqual([]);
    expect(lateNow()).toContain("delta is still missing: the other machine is using the profile it is read with.");
    // Before this machine's own run for the day has ended, nothing is known of it yet: the first notice says that it is being made.
    const first = lateCalls.map(([, words]) => words).find(Boolean);
    expect(first).toContain("This machine is making it now.");
    expect(first).not.toContain("still missing");
  }, 60_000);

  it("a mirror this machine doesn't read is no \"has not published\"", async () => {
    mirrorOff = true;
    const mini = node("mini", []);
    readHere(mini, "bravo", "gamma", "delta");
    ranElsewhere(mini, "alpha");
    await ticksTo(mini, 160);
    expect(gaveUp(mini)[0]!.msg).toContain("could not be read here for two hours (reading it is switched off on this machine); this machine reads it now, once");
    expect(lateCalls.map(([, d]) => d).join()).not.toContain("has not published");
  }, 60_000);
});

describe("time asleep is no time of looking", () => {
  it("five hours of sleep between two failing looks don't make the four hours", async () => {
    const mini = node("mini", []);
    ranElsewhere(mini, "alpha");
    await ticksTo(mini, 5);
    readFails = "store";
    await ticksTo(mini, 20);
    later += 5 * HOUR;
    await ticksTo(mini, 20 + 5 * 60 + 180);
    expect(gaveUp(mini)).toEqual([]);
    await ticksTo(mini, 20 + 5 * 60 + 270);
    expect(gaveUp(mini)).toHaveLength(1);
  }, 120_000);
});

describe("jobBusy", () => {
  it("is true while the one page is being made, as well as while a run or a publish goes", async () => {
    hangOnePage = true;
    const mini = node("mini", []);
    expect(mini.pages.jobBusy("front-page")).toBe(false);
    mini.pages.page("front")!.files.writeOutput(DAY, { source: "alpha", model: "m", thinkingBudget: 1, generatedAt: NOW.toISOString(), articles: [{ n: 1, line: "x" }], drudge: { splash: [], rows: [], singles: [] }, links: [{ n: 1, url: "https://alpha.example/1", text: "x" }] });
    void mini.pages.page("front")!.onePage!.build("refresh");
    await settle();
    expect(mini.onePages).toHaveLength(1);
    expect(mini.pages.jobBusy("front-page")).toBe(true);
    // Card AR1: the same moment, asked of every page: the weekly reset of `anon` waits for it.
    expect(mini.pages.anyBusy()).toBe(true);
  });

  it("anyBusy (card AR1) is false with nothing going", () => {
    expect(node("mini", []).pages.anyBusy()).toBe(false);
  });
});

describe("closing 3, as the page wires it", () => {
  it("is not made from a part of the pool while the day is owed a source, and is made when the two hours are over, from what is there (two model calls at most)", async () => {
    const mini = node("mini", []);
    const parts = mini.pages.page("front")!;
    ranElsewhere(mini, "alpha");
    for (const source of ["bravo"]) {
      parts.files.writeOutput(DAY, { source, model: "m", thinkingBudget: 1, generatedAt: NOW.toISOString(), articles: [{ n: 1, line: "x" }], drudge: { splash: [], rows: [], singles: [] }, links: [{ n: 1, url: "https://bravo.example/1", text: "x" }] });
      const id = mini.store.startFrontPageRun(source, DAY, NOW.toISOString(), "m");
      mini.store.finishFrontPageRun(id, { state: "ok", reason: null, woke: false, finished_at: NOW.toISOString() });
    }
    for (; later < 100 * MIN; later += 5 * MIN) {
      await mini.pages.tick();
      await settle();
    }
    expect(mini.onePages).toEqual([]);
    expect(mini.visits).toEqual([]);
    for (; later < 160 * MIN; later += 5 * MIN) {
      await mini.pages.tick();
      await settle();
    }
    expect(mini.visits).toContain("alpha");
    expect(mini.onePages.length).toBeGreaterThan(0);
    expect(mini.onePages.length).toBeLessThanOrEqual(2);
    expect(mini.onePages.at(-1)).toEqual(expect.arrayContaining(["alpha", "bravo"]));
  }, 60_000);
});

describe("closing 3: the one page", () => {
  function editor(opts: { ready?: () => boolean; capped?: () => boolean } = {}) {
    const root = mkdtempSync(join(tmpdir(), "hb4c-op-"));
    dirs.push(root);
    const files = new FrontPageFiles(root);
    const store = new Store(":memory:");
    const calls: string[] = [];
    let release: (() => void) | null = null;
    let hold = false;
    let failing = false;
    const edit = new OnePageEditor({
      registry: { store, record: () => undefined } as never,
      files,
      secrets: { resolve: async () => "k" },
      block: () => block,
      order: () => block.sources.map((s) => s.id),
      now: () => new Date(NOW.getTime() + later),
      ...(opts.ready ? { ready: opts.ready } : {}),
      ...(opts.capped ? { capped: opts.capped } : {}),
      make: (async (input: { used: string[]; day: string }) => {
        calls.push(input.used.join(","));
        if (hold) await new Promise<void>((resolve) => (release = resolve));
        if (failing) throw new Error("the model did not answer");
        return { page: { day: input.day, generatedAt: NOW.toISOString(), model: "m", pool: 1, sources: input.used, missing: [], taste: { sampled: 0, of: null, why: "t" }, splash: [], picks: [] }, usage: {}, latencyMs: 1, dropped: 0, inputBytes: 1 };
      }) as never,
    });
    const give = (source: string) => files.writeOutput(DAY, { source, model: "m", thinkingBudget: 1, generatedAt: NOW.toISOString(), articles: [{ n: 1, line: "x" }], drudge: { splash: [], rows: [], singles: [] }, links: [{ n: 1, url: `https://${source}.example/1`, text: "x" }] });
    return { edit, files, calls, give, hold: (on: boolean) => (hold = on), fail: (on: boolean) => (failing = on), release: () => release?.() };
  }

  it("waits while the day is owed a source: neither the daily question nor a run's builds one; it is made when nothing is owed", async () => {
    let owed = true;
    const { edit, give, calls } = editor({ ready: () => !owed });
    give("alpha");
    expect(edit.due(false)).toBe(false);
    expect(await edit.build("after a run")).toBe(false);
    expect(calls).toEqual([]);
    // A Refresh by the owner is the owner's own and is made.
    expect(await edit.build("refresh")).toBe(true);
    expect(calls).toHaveLength(1);
    owed = false;
    expect(await edit.build("after a run")).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("once made, it is made again a single time when sources come in; two model calls a day on such a day, whatever asks", async () => {
    const { edit, give, calls, files } = editor({ capped: () => true });
    give("alpha");
    expect(edit.due(false)).toBe(true);
    await settle();
    expect(calls).toEqual(["alpha"]);
    expect(files.readOnePage(DAY)).toBeTruthy();
    // Sources came in from the published copy: one more, at the next daily question; a second telling does not make a third.
    give("bravo");
    edit.restored();
    edit.restored();
    expect(edit.due(false)).toBe(true);
    await settle();
    expect(calls).toEqual(["alpha", "alpha,bravo"]);
    expect(edit.due(false)).toBe(false);
    edit.restored();
    expect(edit.due(false)).toBe(false);
    expect(await edit.build("after a run")).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("sources that come in while it is being made are in one more, once after it", async () => {
    const { edit, give, calls, hold, release } = editor({ capped: () => true });
    give("alpha");
    hold(true);
    const first = edit.build("daily");
    await settle();
    give("bravo");
    edit.restored();
    edit.restored();
    hold(false);
    release();
    await first;
    await settle();
    expect(calls).toEqual(["alpha", "alpha,bravo"]);
  });

  it("a build that could not begin because the day was owed something is remembered: made once when nothing is owed", async () => {
    // Sources came in while it was being made, and one more was still owed when it ended; or a whole run ended then.
    for (const how of ["while it is made", "a run's end"] as const) {
      let owed = false;
      const { edit, give, calls, hold, release } = editor({ capped: () => true, ready: () => !owed });
      give("alpha");
      hold(how === "while it is made");
      const first = edit.build("daily");
      await settle();
      owed = true;
      give("bravo");
      if (how === "while it is made") edit.restored();
      hold(false);
      release();
      await first;
      if (how === "a run's end") expect(await edit.build("after a run")).toBe(false);
      expect(edit.due(false), how).toBe(false);
      expect(calls).toEqual(["alpha"]);
      owed = false;
      expect(edit.due(false), how).toBe(true);
      await settle();
      expect(calls).toEqual(["alpha", "alpha,bravo"]);
      expect(edit.due(false)).toBe(false);
    }
  });

  it("one that failed and sources that come in after it: tried once more, and no third time", async () => {
    const { edit, give, calls, files, fail } = editor({ capped: () => true });
    give("alpha");
    fail(true);
    expect(edit.due(false)).toBe(true);
    await settle();
    expect(files.readOnePage(DAY)).toBeNull();
    expect(edit.due(false)).toBe(false);
    fail(false);
    give("bravo");
    edit.restored();
    expect(edit.due(false)).toBe(true);
    await settle();
    expect(calls).toEqual(["alpha", "alpha,bravo"]);
    edit.restored();
    expect(edit.due(false)).toBe(false);
  });

  it("on an ordinary day nothing is capped: each whole run makes it again as it did", async () => {
    const { edit, give, calls } = editor();
    give("alpha");
    for (let i = 0; i < 3; i++) await edit.build("after a run");
    expect(calls).toHaveLength(3);
  });
});
