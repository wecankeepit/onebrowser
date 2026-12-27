/**
 * Plan 6ad784c: the front page as one page of several (/localnews the second),
 * and two source options, `read: latest-pdf` and `language: es`. The config's
 * rules; the store's order and visits per page; the pages run one at a time,
 * front first; files, routes and the mirror's paths per page; the PDF read
 * (pdftotext for real where poppler is installed); and the editor's prompt and
 * checks for a printed issue and a translated page. Nothing reads a site or
 * calls a model.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { ConfigError } from "../src/config/errors.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { frontSource } from "../src/api/front-page.ts";
import { readerRoute } from "../src/api/identity.ts";
import { FrontPages, pageDir, pagesOf } from "../src/front-page/pages.ts";
import { RunQueue } from "../src/front-page/runner.ts";
import { pagePath } from "../src/front-page/publish.ts";
import { captureSource } from "../src/front-page/capture.ts";
import { headlineLike, issueOf, newestPdf, pdfExtracted, pdfText, uploadMonth } from "../src/front-page/pdf.ts";
import { organise, systemPrompt, userPrompt, validateOutput } from "../src/front-page/model.ts";
import { popplerBin } from "../src/bmoretgif/preview.ts";
import type { Capture, Output } from "../src/front-page/files.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const FRONT_PAGE = {
  enabled: true,
  hour: 5,
  api_key: "env:GEMINI_API_KEY",
  sources: [{ id: "nytimes", label: "The New York Times", profile: "nytimes", url: "https://www.nytimes.com/" }],
};
const LOCALNEWS = {
  id: "localnews",
  path: "/localnews",
  label: "Local news",
  sources: [
    { id: "sobopost-paper", label: "SoBo Post", profile: "anon", url: "https://sobopost.org/newspaper/", read: "latest-pdf" },
    { id: "latinopinion", label: "Latin Opinion Baltimore", profile: "anon", url: "https://latinopinionbaltimore.com/", language: "es" },
  ],
};
const withPages = (mutate: (doc: any) => void = () => {}) =>
  configYaml((doc) => {
    doc.front_page = structuredClone(FRONT_PAGE);
    doc.pages = [structuredClone(LOCALNEWS)];
    mutate(doc);
  });
const problems = (text: string): string[] => {
  try {
    parseConfig(text);
    return [];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.problems.map((p) => `${p.path}: ${p.message}`);
  }
};

describe("the pages in the config", () => {
  it("takes a page beside front_page, with the front page's settings and its own sources and hour", async () => {
    const config = parseConfig(withPages((doc) => (doc.pages[0].hour = 6)));
    expect(config.pages).toHaveLength(1);
    const [front, local] = pagesOf(config);
    expect(front).toMatchObject({ id: "front", path: "/frontpage", label: "Front page" });
    expect(front!.block).toBe(config.front_page);
    expect(local).toMatchObject({ id: "localnews", path: "/localnews", label: "Local news" });
    expect(local!.block).toMatchObject({ enabled: true, hour: 6, model: config.front_page!.model, timezone: "America/New_York", api_key: "env:GEMINI_API_KEY" });
    expect(local!.block.sources.map((s) => [s.id, s.read, s.language])).toEqual([
      ["sobopost-paper", "latest-pdf", undefined],
      ["latinopinion", undefined, "es"],
    ]);
    // A page that says nothing of its hour or enabled takes the front page's.
    const plain = pagesOf(parseConfig(withPages((doc) => (doc.front_page.enabled = false))))[1]!;
    expect(plain.block).toMatchObject({ hour: 5, enabled: false });
    expect(parseConfig(withPages((doc) => (doc.pages[0].enabled = true))).pages[0]!.enabled).toBe(true);
  });

  it("is no page at all without a front_page block, and an empty list by default", async () => {
    expect(parseConfig(configYaml()).pages).toEqual([]);
    expect(pagesOf(parseConfig(configYaml()))).toEqual([]);
    expect(problems(withPages((doc) => delete doc.front_page))).toEqual([expect.stringMatching(/^pages: a page takes its model, key and schedule from front_page/)]);
  });

  it("refuses ids and paths twice, /frontpage, front, a path not the id's, and a source id on two pages", async () => {
    expect(problems(withPages((doc) => doc.pages.push({ ...structuredClone(LOCALNEWS), sources: [{ id: "x", label: "X", profile: "anon", url: "https://x.example/" }] })))).toEqual([
      'pages.1.id: "localnews" is listed twice',
      "pages.1.path: /localnews is another page's",
    ]);
    expect(problems(withPages((doc) => (doc.pages[0].path = "/frontpage")))).toEqual([
      "pages.0.path: /frontpage is the front page's",
      "pages.0.path: page localnews is served at /localnews, so its path is /localnews",
    ]);
    expect(problems(withPages((doc) => (doc.pages[0].path = "/local")))).toEqual(["pages.0.path: page localnews is served at /localnews, so its path is /localnews"]);
    expect(problems(withPages((doc) => ((doc.pages[0].id = "front"), (doc.pages[0].path = "/front"))))).toEqual(["pages[0].id: front is the front page's own id"]);
    expect(problems(withPages((doc) => ((doc.pages[0].id = "2026-10-29"), (doc.pages[0].path = "/2026-10-29"))))[0]).toMatch(/^pages\[0\]\.id: must be a slug that starts with a letter/);
    expect(problems(withPages((doc) => (doc.pages[0].sources[1].id = "nytimes")))).toEqual(['pages.0.sources.1.id: "nytimes" is already a source of the front page']);
    expect(problems(withPages((doc) => (doc.pages[0].sources[1].id = "sobopost-paper")))).toEqual(['pages.0.sources.1.id: "sobopost-paper" is listed twice']);
  });

  it("holds a page's sources to the front page's rules: a known profile, and a url inside a subs profile's domains", async () => {
    expect(problems(withPages((doc) => (doc.pages[0].sources[0].profile = "nobody")))).toEqual(['pages.0.sources.0.profile: there is no profile "nobody"']);
    expect(problems(withPages((doc) => doc.pages[0].sources.push({ id: "wapo", label: "WaPo", profile: "nytimes", url: "https://www.washingtonpost.com/" })))).toEqual([
      "pages.0.sources.2.url: www.washingtonpost.com is not one of nytimes's domains (nytimes.com)",
    ]);
  });

  it("takes read: latest-pdf and language: es and nothing else, and a PDF source reads one page", async () => {
    expect(problems(withPages((doc) => (doc.pages[0].sources[0].read = "pdf")))[0]).toMatch(/^pages\[0\]\.sources\[0\]\.read:/);
    expect(problems(withPages((doc) => (doc.pages[0].sources[1].language = "fr")))[0]).toMatch(/^pages\[0\]\.sources\[1\]\.language:/);
    expect(problems(withPages((doc) => (doc.pages[0].sources[0].also = ["https://sobopost.org/"])))).toEqual([
      "pages.0.sources.0.read: a latest-pdf source reads one landing page for its newest PDF: no also, links or google_surface",
    ]);
    // The options are the front page's too.
    expect(parseConfig(withPages((doc) => (doc.front_page.sources[0].language = "es"))).front_page!.sources[0]!.language).toBe("es");
  });
});

describe("the store, per page (migration 039)", () => {
  it("keeps the front page's seeded order as page front's, and each page's order its own", async () => {
    const store = new Store(":memory:");
    try {
      expect(store.frontPageOrder()).toEqual(["baltimorebanner", "washingtonpost", "nytimes", "theatlantic", "newyorker", "theverge", "wired"]);
      expect(store.frontPageOrder("front")).toEqual(store.frontPageOrder());
      expect(store.frontPageOrder("localnews")).toEqual([]);
      store.setFrontPageOrder(["b", "a"], "localnews");
      expect(store.frontPageOrder("localnews")).toEqual(["b", "a"]);
      expect(store.frontPageOrder()[0]).toBe("baltimorebanner");
      store.setFrontPageOrder(["wired"]);
      expect(store.frontPageOrder("localnews")).toEqual(["b", "a"]);
    } finally {
      store.close();
    }
  });

  it("counts a device's visits per page", async () => {
    const store = new Store(":memory:");
    try {
      store.recordFrontPageLoad("device-1234", "2026-10-29T10:00:00.000Z");
      store.recordFrontPageLoad("device-1234", "2026-10-29T12:00:00.000Z");
      expect(store.frontPageVisitBefore("device-1234")).toBe("2026-10-29T10:00:00.000Z");
      expect(store.recordFrontPageLoad("device-1234", "2026-10-29T12:05:00.000Z", undefined, "localnews")).toEqual({ previousVisitAt: null });
      expect(store.frontPageVisitBefore("device-1234", "localnews")).toBeNull();
      expect(store.frontPageVisitBefore("device-1234")).toBe("2026-10-29T10:00:00.000Z");
    } finally {
      store.close();
    }
  });

  it("answers whether a page's sources were attempted on a day", async () => {
    const store = new Store(":memory:");
    try {
      store.startFrontPageRun("nytimes", "2026-10-29", "x", "m");
      expect(store.frontPageAttempted("2026-10-29")).toBe(true);
      expect(store.frontPageAttempted("2026-10-29", ["nytimes", "wired"])).toBe(true);
      expect(store.frontPageAttempted("2026-10-29", ["latinopinion"])).toBe(false);
      expect(store.frontPageAttempted("2026-10-29", [])).toBe(false);
    } finally {
      store.close();
    }
  });
});

describe("one run at a time across the pages", () => {
  it("queues a job behind the one running and says it is busy until both end", async () => {
    const queue = new RunQueue();
    const order: string[] = [];
    let release!: () => void;
    const first = queue.run(async () => {
      order.push("a start");
      await new Promise<void>((resolve) => (release = resolve));
      order.push("a end");
    });
    const second = queue.run(async () => void order.push("b"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(queue.busy).toBe(true);
    expect(order).toEqual(["a start"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["a start", "a end", "b"]);
    expect(queue.busy).toBe(false);
    // A job that fails holds nothing up.
    await expect(queue.run(async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await queue.run(async () => "after")).toBe("after");
  });
});

const AT_FIVE = new Date("2026-10-29T09:00:00Z"); // 05:00 in New York
const block = (sources: FrontPageConfig["sources"], over: Partial<FrontPageConfig> = {}): FrontPageConfig =>
  ({
    enabled: true,
    hour: 5,
    timezone: "America/New_York",
    model: "gemini-2.5-flash",
    api_key: "env:GEMINI_API_KEY",
    thinking_budget: 1024,
    max_input_bytes: 300_000,
    background_bytes: 60_000,
    retention_days: 7,
    redact: [],
    sources,
    ...over,
  }) as FrontPageConfig;
const src = (id: string, extra: object = {}) => ({ id, label: id.toUpperCase(), profile: "anon", url: `https://${id}.example.test/`, ...extra });
const captureOf = (source: string, day: string): Capture => ({
  source,
  url: `https://${source}.example.test/`,
  finalUrl: `https://${source}.example.test/`,
  title: source,
  capturedAt: `${day}T09:00:00.000Z`,
  text: `⟦1⟧ story`,
  links: [{ n: 1, url: `https://${source}.example.test/2026/10/29/a-b-c`, text: "story" }],
  bytes: 9,
  truncated: false,
  scroll: { steps: 1, settled: true },
});

describe("the pages, run", () => {
  let root: string;
  let store: Store;
  let events: { type: string; msg: string }[];
  /** The one page's model calls: a stand-in, so no test here reaches a model (rvF1 follow-up). */
  let onePageCalls: string[];
  /** Card RS1: the options each source's capture was asked with, and the sources whose read meets a wall. */
  let captureOptions: string[];
  let walledSources: Set<string>;
  /** Card FI1: what each source's model call was given as yesterday's page. */
  let backgrounds: string[];
  beforeEach(() => {
    captureOptions = [];
    walledSources = new Set();
    backgrounds = [];
    root = mkdtempSync(join(tmpdir(), "front-pages-"));
    store = new Store(":memory:");
    events = [];
    onePageCalls = [];
  });
  afterEach(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  function pagesWith(config: { front_page: FrontPageConfig | null; pages: any[] }, steps: string[], now = () => AT_FIVE, extra: Partial<ConstructorParameters<typeof FrontPages>[0]> = {}) {
    const registry = { store, record: (e: { type: string; msg: string }) => events.push(e) } as unknown as Registry;
    return new FrontPages({
      registry,
      secrets: { resolve: async () => "zz-key" },
      root,
      config: () => config,
      writer: async () => ({ off: "a test" }),
      record: (e) => events.push(e as never),
      now,
      ...extra,
      makeOnePage: async (input) => {
        onePageCalls.push(input.used.join(","));
        const story = input.stories[0]!;
        return {
          page: {
            day: input.day,
            generatedAt: input.now().toISOString(),
            model: input.model,
            pool: input.stories.length,
            sources: [...input.used],
            missing: [...input.missing],
            taste: { sampled: 0, of: null, why: "not_wired" },
            splash: [{ source: story.source, url: story.url, text: story.text, headline: "TOP" }],
            picks: [],
          },
          usage: { promptTokens: 1, outputTokens: 1, thinkingTokens: 1 },
          latencyMs: 1,
          dropped: 0,
          inputBytes: 1,
        };
      },
      capture: (async (_deps: unknown, _block: unknown, source: { id: string }, day: string, options?: { standby?: boolean }) => {
        steps.push(`${source.id} read`);
        captureOptions.push(`${source.id}:${JSON.stringify(options ?? {})}`);
        if (walledSources.has(source.id)) return { state: "walled", reason: "a check", capture: null, woke: false };
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { state: "ok", reason: null, capture: captureOf(source.id, day), woke: false };
      }) as never,
      organise: (async (input: { capture: Capture; yesterday?: Capture | null }) => {
        steps.push(`${input.capture.source} edited`);
        backgrounds.push(`${input.capture.source}:${input.yesterday?.text ?? "none"}`);
        return {
          output: { source: input.capture.source, model: "m", thinkingBudget: 1, generatedAt: "x", articles: [{ n: 1, line: "" }], drudge: { splash: [], rows: [], singles: [] } },
          usage: { promptTokens: 1, outputTokens: 1, thinkingTokens: 1 },
          latencyMs: 1,
          dropped: 0,
          shapeBent: 0,
          narrativeCoverage: 0,
          backgroundBytes: 0,
        };
      }) as never,
    });
  }
  const config = () => ({
    front_page: block([src("alpha"), src("bravo")]),
    pages: [{ id: "localnews", path: "/localnews", label: "Local news", sources: [src("charlie"), src("delta")] }],
  });

  it("runs only the pages whose job this node holds (card J1a)", async () => {
    const steps: string[] = [];
    const held: string | null = "job-front-page: held by mini";
    const asked: string[] = [];
    const pages = pagesWith(config(), steps, () => AT_FIVE, { jobBlocked: (job) => (asked.push(job), job === "localnews" ? null : held) });
    // At the hour, front page blocked, localnews not: only localnews runs.
    expect(await pages.tick()).toEqual(["localnews"]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(steps.filter((s) => s.endsWith("read"))).toEqual(["charlie read", "delta read"]);
    expect(asked).toContain("front-page");
  });

  it("gives the front page's runner a catch-up on its first tick after a takeover past the hour (card J1a)", async () => {
    const steps: string[] = [];
    let held: string | null = "job-front-page: held by mini";
    let now = new Date("2026-10-29T13:00:00Z"); // 09:00, past the hour
    const pages = pagesWith(config(), steps, () => now, { jobBlocked: (job) => (job === "front-page" ? held : null) });
    expect(await pages.page("front")!.runner.catchUp()).toBe(false);
    expect(await pages.page("front")!.runner.tick()).toBe(false);
    expect(steps).toEqual([]);
    held = null;
    now = new Date("2026-10-29T13:01:00Z");
    expect(await pages.page("front")!.runner.tick()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
    // Once: the next tick does not run it again.
    expect(await pages.page("front")!.runner.tick()).toBe(false);
  });

  it("writes no mirror from a node that does not hold the page's job, and writes it where it does (card J1a)", async () => {
    const writes: string[] = [];
    const blocked = new Set(["front-page"]);
    const make = (extra: Record<string, unknown>) =>
      pagesWith(config(), [], () => AT_FIVE, { writer: async () => (writes.push("writer"), { off: "a test" }), ...extra } as never);
    const standby = make({ jobBlocked: (job: string) => (blocked.has(job) ? `job-${job}: held by mini` : null) });
    standby.publishAll("at start");
    await new Promise((resolve) => setTimeout(resolve, 30));
    const standbyWrites = writes.length;
    const holder = make({ jobBlocked: () => null });
    holder.publishAll("at start");
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The standby asked the writer for localnews only; the holder for both pages.
    expect(writes.length - standbyWrites).toBeGreaterThan(standbyWrites);
  });

  it("passes a source over, quietly, when its identity is held by another node: no run row, no event, never a failed run (card J1a)", async () => {
    const steps: string[] = [];
    const own = { front_page: block([src("alpha"), src("bravo", { profile: "p-bravo" })]), pages: [] };
    const pages = pagesWith(own, steps, () => AT_FIVE, { identityBlocked: (identity) => identity === "p-bravo" });
    const front = pages.page("front")!;
    front.runner.stop();
    // The sources of `config()` name their own profiles; hold the second's.
    await front.runner.runAll("refresh");
    expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
    expect(front.runner.status.sources.map((s) => [s.id, s.state])).toEqual([["alpha", "ok"], ["bravo", "skipped"]]);
    expect(store.latestFrontPageRun("bravo", "2026-10-29")).toBeNull();
    expect(events.filter((e) => e.type === "front_page.failed")).toEqual([]);
  });

  describe("a source passed over while its identity was held elsewhere or in a takeover's wait is read once it is usable (card FP1)", () => {
    const setUp = async (blocked: { on: boolean }) => {
      const steps: string[] = [];
      const own = { front_page: block([src("alpha"), src("bravo", { profile: "p-bravo" })]), pages: [] };
      const now = { at: AT_FIVE };
      const pages = pagesWith(own, steps, () => now.at, { identityBlocked: (identity: string) => blocked.on && identity === "p-bravo" });
      const front = pages.page("front")!;
      front.runner.stop();
      // The day's whole run: alpha read, bravo passed over with no row.
      await front.runner.runAll("schedule");
      front.runner.noteScheduled("2026-10-29");
      return { steps, front, now, pages };
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

    it("while it stays blocked nothing is read or said at any tick or catch-up; once usable the day resumes with that source alone, and is whole", async () => {
      const blocked = { on: true };
      const { steps, front, now } = await setUp(blocked);
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")).toBeNull();
      for (let i = 1; i <= 3; i++) {
        now.at = new Date(AT_FIVE.getTime() + i * 60_000);
        expect(await front.runner.tick()).toBe(false);
      }
      expect(await front.runner.catchUp()).toBe(false);
      expect(events.filter((e) => e.type === "front_page.resumed")).toEqual([]);
      blocked.on = false;
      now.at = new Date(AT_FIVE.getTime() + 5 * 60_000);
      expect(await front.runner.tick()).toBe(true);
      await settle();
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")).not.toBeNull();
      expect(events.filter((e) => e.type === "front_page.resumed").map((e) => e.msg)).toEqual([expect.stringContaining("bravo had no run today")]);
      expect(front.runner.unfinishedDays().size).toBe(0);
      // Once: nothing is waiting now.
      now.at = new Date(AT_FIVE.getTime() + 6 * 60_000);
      expect(await front.runner.tick()).toBe(false);
      expect(await front.runner.catchUp()).toBe(false);
    });

    it("the catch-up of a node that took the job in the day's middle takes it too", async () => {
      const blocked = { on: true };
      const { steps, front, now } = await setUp(blocked);
      blocked.on = false;
      now.at = new Date(AT_FIVE.getTime() + 20 * 60_000);
      expect(await front.runner.catchUp()).toBe(true);
      await settle();
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
    });

    /** A front page of `n` sources, the profiles in `held` held elsewhere while `on`. */
    const make = (names: string[], held: string[], on: { v: boolean }, now: { at: Date }) => {
      const steps: string[] = [];
      const own = { front_page: block(names.map((n) => src(n, { profile: `p-${n}` }))), pages: [] };
      const pages = pagesWith(own, steps, () => now.at, { identityBlocked: (identity: string) => on.v && held.map((n) => `p-${n}`).includes(identity) });
      const front = pages.page("front")!;
      front.runner.stop();
      return { steps, front, pages };
    };

    it("two sources passed over in one run are both remembered, and the ones already read are not read again", async () => {
      const on = { v: true };
      const now = { at: AT_FIVE };
      const { steps, front } = make(["alpha", "bravo", "charlie"], ["bravo", "charlie"], on, now);
      await front.runner.runAll("schedule");
      front.runner.noteScheduled("2026-10-29");
      on.v = false;
      now.at = new Date(AT_FIVE.getTime() + 60_000);
      expect(await front.runner.tick()).toBe(true);
      await settle();
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read", "charlie read"]);
    });

    it("one of two waiting sources usable: it is read, the other waits on, and is read when its identity is usable", async () => {
      const held = ["bravo", "charlie"];
      const now = { at: AT_FIVE };
      const steps: string[] = [];
      const own = { front_page: block(["alpha", "bravo", "charlie"].map((n) => src(n, { profile: `p-${n}` }))), pages: [] };
      const pages = pagesWith(own, steps, () => now.at, { identityBlocked: (identity: string) => held.some((n) => `p-${n}` === identity) });
      const front = pages.page("front")!;
      front.runner.stop();
      await front.runner.runAll("schedule");
      front.runner.noteScheduled("2026-10-29");
      held.splice(held.indexOf("bravo"), 1);
      now.at = new Date(AT_FIVE.getTime() + 60_000);
      expect(await front.runner.tick()).toBe(true);
      await settle();
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
      now.at = new Date(AT_FIVE.getTime() + 120_000);
      expect(await front.runner.tick()).toBe(false);
      held.length = 0;
      now.at = new Date(AT_FIVE.getTime() + 180_000);
      expect(await front.runner.tick()).toBe(true);
      await settle();
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read", "charlie read"]);
    });

    it("a source read by hand meanwhile is not read again", async () => {
      const on = { v: true };
      const now = { at: AT_FIVE };
      const { steps, front } = make(["alpha", "bravo"], ["bravo"], on, now);
      await front.runner.runAll("schedule");
      front.runner.noteScheduled("2026-10-29");
      on.v = false;
      await front.runner.runAll("refresh", "bravo");
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
      now.at = new Date(AT_FIVE.getTime() + 60_000);
      expect(await front.runner.tick()).toBe(false);
      expect(events.filter((e) => e.type === "front_page.resumed")).toEqual([]);
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
    });

    it("what was waiting yesterday is not taken up today", async () => {
      const on = { v: true };
      const now = { at: AT_FIVE };
      const { steps, front } = make(["alpha", "bravo"], ["bravo"], on, now);
      await front.runner.runAll("schedule");
      front.runner.noteScheduled("2026-10-29");
      on.v = false;
      // The next day, past the hour: not its run (that is at the hour), and nothing waiting for it.
      now.at = new Date("2026-10-30T15:00:00Z");
      expect(await front.runner.tick()).toBe(false);
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
    });

    it("not before the page's hour", async () => {
      const on = { v: true };
      const now = { at: new Date("2026-10-29T07:00:00Z") }; // 03:00 in New York, before the hour
      const { steps, front } = make(["alpha", "bravo"], ["bravo"], on, now);
      await front.runner.runAll("refresh");
      on.v = false;
      now.at = new Date("2026-10-29T07:10:00Z");
      expect(await front.runner.tick()).toBe(false);
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
    });

    it("not while a run is going", async () => {
      const on = { v: true };
      const now = { at: AT_FIVE };
      const { front } = make(["alpha", "bravo"], ["bravo"], on, now);
      await front.runner.runAll("schedule");
      front.runner.noteScheduled("2026-10-29");
      on.v = false;
      const going = front.runner.runAll("refresh", "alpha");
      expect(front.runner.status.running || front.runner.status.queued).toBe(true);
      expect(await front.runner.tick()).toBe(false);
      expect(events.filter((e) => e.type === "front_page.resumed")).toEqual([]);
      await going;
    });

    it("not on a day another node ran", async () => {
      const on = { v: true };
      const now = { at: AT_FIVE };
      const first = make(["alpha", "bravo"], ["bravo"], on, now);
      first.front.deps.files.writeUnfinished({ "2026-10-29": "elsewhere" });
      const { steps, front } = make(["alpha", "bravo"], ["bravo"], on, now);
      await front.runner.runAll("refresh", "bravo");
      front.runner.noteScheduled("2026-10-29");
      on.v = false;
      now.at = new Date(AT_FIVE.getTime() + 60_000);
      expect(await front.runner.tick()).toBe(false);
      expect(steps).toEqual([]);
    });

    it("a day whose sources were all read is not resumed, and one with nothing passed over is left to the hour's run", async () => {
      const blocked = { on: false };
      const steps: string[] = [];
      const own = { front_page: block([src("alpha"), src("bravo", { profile: "p-bravo" })]), pages: [] };
      const now = { at: AT_FIVE };
      const pages = pagesWith(own, steps, () => now.at, { identityBlocked: (identity: string) => blocked.on && identity === "p-bravo" });
      const front = pages.page("front")!;
      front.runner.stop();
      expect(await front.runner.tick()).toBe(true);
      await settle();
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
    });
  });

  describe("a listing on an identity another node holds is read here as a standby's visit (card RS1)", () => {
    type Decision = { kind: "visit"; holder: string } | { kind: "wait"; why: string; until: number | null } | null;
    const VISIT: Decision = { kind: "visit", holder: "linuxbox" };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

    /** `bravo` is on an identity another node holds (`p-bravo`) while `held.on`; `held.decision` is what the holds say of a visit. */
    const setUp = (sources = [src("alpha"), src("bravo", { profile: "p-bravo" })], held: { on: boolean; decision: Decision; onSleep?: () => void } = { on: true, decision: VISIT }) => {
      const steps: string[] = [];
      const slept: number[] = [];
      const now = { at: AT_FIVE };
      const asked: string[] = [];
      const own = { front_page: block(sources as never), pages: [] };
      const pages = pagesWith(own, steps, () => now.at, {
        identityBlocked: (identity: string) => held.on && identity === "p-bravo",
        standbyRead: ((identity: string) => (asked.push(identity), identity === "p-bravo" ? held.decision : null)) as never,
        node: () => "mini",
        sleep: async (ms: number) => {
          slept.push(ms);
          held.onSleep?.();
        },
      } as never);
      const front = pages.page("front")!;
      front.runner.stop();
      return { steps, slept, now, asked, held, front, pages };
    };
    const standbyEvents = () => events.filter((e) => e.type === "front_page.standby_read");

    it("reads it with the profile's own pacing and counting, says so on the run row and in one event, and the published page is the page", async () => {
      const { steps, front } = setUp();
      await front.runner.runAll("schedule");
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
      expect(captureOptions).toEqual(["alpha:{}", 'bravo:{"standby":true}']);
      const row = store.latestFrontPageRun("bravo", "2026-10-29")!;
      expect(row).toMatchObject({ state: "ok", reason: "read by mini as the standby" });
      expect(store.latestFrontPageRun("alpha", "2026-10-29")!.reason).toBeNull();
      expect(standbyEvents().map((e) => e.msg)).toEqual(["bravo: read by mini as the standby; linuxbox holds p-bravo"]);
      expect(front.runner.status.sources.map((s) => [s.id, s.state])).toEqual([["alpha", "ok"], ["bravo", "ok"]]);
      expect(store.frontPageStandbyReads("bravo", "2026-10-29")).toBe(1);
      expect(store.frontPageStandbyReads("alpha", "2026-10-29")).toBe(0);
    });

    it("once a day: a second run the same day does not read it again, and it is left waiting as any passed-over source", async () => {
      const { steps, front } = setUp();
      await front.runner.runAll("schedule");
      await front.runner.runAll("refresh");
      expect(steps.filter((s) => s === "bravo read")).toEqual(["bravo read"]);
      expect(standbyEvents()).toHaveLength(1);
      expect(front.runner.status.sources.find((s) => s.id === "bravo")!.state).toBe("skipped");
      // The next day is its own.
      const nextDay = new Date(AT_FIVE.getTime() + 24 * 3_600_000);
      expect(store.frontPageStandbyReads("bravo", "2026-10-30")).toBe(0);
      expect(nextDay.getTime()).toBeGreaterThan(AT_FIVE.getTime());
    });

    it("a read that met a wall is not tried a second time that day, and the row says whose read it was", async () => {
      const { steps, front } = setUp();
      walledSources.add("bravo");
      await front.runner.runAll("schedule");
      await front.runner.runAll("refresh");
      expect(steps.filter((s) => s === "bravo read")).toHaveLength(1);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")).toMatchObject({ state: "walled", reason: "a check (read by mini as the standby)" });
      expect(store.frontPageStandbyReads("bravo", "2026-10-29")).toBe(1);
    });

    it("a source that needs the sign-in, and a PDF's, are left alone; so is one the holds say wait for (a pause open, the counts unread)", async () => {
      const { steps, front, asked } = setUp([src("alpha"), src("bravo", { profile: "p-bravo", signed_in_only: true })]);
      await front.runner.runAll("schedule");
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
      expect(asked).toEqual([]);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")).toBeNull();
      store.close();
      store = new Store(":memory:");
      const pdf = setUp([src("alpha"), src("bravo", { profile: "p-bravo", read: "latest-pdf" })]);
      await pdf.front.runner.runAll("schedule");
      expect(pdf.steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
      store.close();
      store = new Store(":memory:");
      const paused = setUp(undefined, { on: true, decision: { kind: "wait", why: "a pause is open here (domain:bravo.example.test)", until: null } });
      await paused.front.runner.runAll("schedule");
      expect(paused.steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
      expect(paused.slept).toEqual([]);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")).toBeNull();
      expect(standbyEvents()).toEqual([]);
    });

    it("passed over, it waits as card FP1 says, and is read as any source once the identity is usable here", async () => {
      const held = { on: true, decision: { kind: "wait", why: "a pause is open here (x)", until: null } as Decision };
      const { steps, front, now } = setUp(undefined, held);
      await front.runner.runAll("schedule");
      front.runner.noteScheduled("2026-10-29");
      held.on = false;
      now.at = new Date(AT_FIVE.getTime() + 5 * 60_000);
      expect(await front.runner.tick()).toBe(true);
      await settle();
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
      expect(captureOptions).toEqual(["alpha:{}", "bravo:{}"]);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")!.reason).toBeNull();
      expect(standbyEvents()).toEqual([]);
    });

    it("a take-over's wait (the identity is this node's but not yet usable) is not a standby's visit: the holds say nothing, and it waits", async () => {
      const { steps, front, asked } = setUp(undefined, { on: true, decision: null });
      await front.runner.runAll("schedule");
      expect(asked).toEqual(["p-bravo"]);
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")).toBeNull();
      expect(standbyEvents()).toEqual([]);
    });

    it("the holder's last use a moment ago: waits it out when short and then reads; when long, passes the source over without waiting", async () => {
      const at = AT_FIVE.getTime();
      const short = setUp(undefined, { on: true, decision: { kind: "wait", why: "gap", until: at + 5_000 }, onSleep: () => void 0 });
      short.held.onSleep = () => void (short.held.decision = VISIT);
      await short.front.runner.runAll("schedule");
      expect(short.slept).toEqual([5_050]);
      expect(short.steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
      expect(captureOptions).toEqual(["alpha:{}", 'bravo:{"standby":true}']);
      store.close();
      store = new Store(":memory:");
      captureOptions = [];
      const long = setUp(undefined, { on: true, decision: { kind: "wait", why: "gap", until: at + 10 * 60_000 } });
      await long.front.runner.runAll("schedule");
      expect(long.slept).toEqual([]);
      expect(long.steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read"]);
    });

    it("the identity back while it waited for the gap: read as any source, not as a standby", async () => {
      const at = AT_FIVE.getTime();
      const { steps, front, held } = setUp(undefined, { on: true, decision: { kind: "wait", why: "gap", until: at + 3_000 } });
      held.onSleep = () => void (held.on = false);
      await front.runner.runAll("schedule");
      expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read"]);
      expect(captureOptions).toEqual(["alpha:{}", "bravo:{}"]);
      expect(store.latestFrontPageRun("bravo", "2026-10-29")!.reason).toBeNull();
      expect(standbyEvents()).toEqual([]);
    });
  });

  it("a node that took the job with no capture of yesterday restores from the published copy before its first read, and gives the model that as background (card FI1)", async () => {
    const hosted = new Map<string, Record<string, unknown>>([
      ["days/2026-10-28/sources/alpha", { page: JSON.stringify({ articles: [{ line: "yesterday's first line" }] }) }],
      ["index/alpha__2026-10-28", { urls: ["https://alpha.example.test/old"], readAt: "2026-10-28T08:00:00.000Z" }],
    ]);
    const order: string[] = [];
    const steps: string[] = [];
    const own = { front_page: block([src("alpha"), src("bravo")]), pages: [] };
    const pages = pagesWith(own, steps, () => AT_FIVE, {
      writer: async () => ({
        write: async () => {},
        read: async (path: string) => (order.push(`read ${path}`), hosted.get(path) ?? null),
      }),
    } as never);
    const front = pages.page("front")!;
    front.runner.stop();
    await front.runner.runAll("schedule");
    expect(order.length).toBeGreaterThan(0);
    expect(steps[0]).toBe("alpha read");
    expect(backgrounds).toEqual(["alpha:• yesterday's first line", "bravo:none"]);
    expect(store.frontPageIndexDays("alpha")).toContain("2026-10-28");
    expect(events.filter((e) => e.type === "front_page.restored")).toHaveLength(1);
    // Once: a second run restores nothing more (the publisher's own reads of the changed documents it compares are not the restore's).
    expect(order.filter((r) => r.startsWith("read index/")).length).toBeGreaterThan(0);
    await front.runner.runAll("refresh");
    expect(events.filter((e) => e.type === "front_page.restored")).toHaveLength(1);
    // The runs' own publishes are not awaited by the runner: let them end before the store closes.
    const passes = () => order.length + events.filter((e) => e.type === "front_page.published").length;
    for (let seen = -1; seen !== passes(); ) {
      seen = passes();
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  });

  it("runs the pages due at one hour one after another, the front page first, never two at once", async () => {
    const steps: string[] = [];
    let now = AT_FIVE;
    const later = pagesWith(config(), steps, () => now);
    await later.start();
    try {
      // A tick inside the catch-up's delay after the start leaves the hour to the catch-up.
      expect(await later.tick()).toEqual([]);
      now = new Date(AT_FIVE.getTime() + 11 * 60_000);
      expect(await later.tick()).toEqual(["front", "localnews"]);
      expect(later.list().map((p) => [p.id, p.running, p.queued])).toEqual([
        ["front", true, false],
        ["localnews", false, true],
      ]);
      while (later.queue.busy) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(steps).toEqual(["alpha read", "alpha edited", "bravo read", "bravo edited", "charlie read", "charlie edited", "delta read", "delta edited"]);
      // Within the hour, not again.
      expect(await later.tick()).toEqual([]);
    } finally {
      later.stop();
    }
  });

  it("starts each page's runner once, whether the page was made before start() or by it, and once for a page made after (card S1d)", async () => {
    const started = () => events.filter((e) => e.type === "front_page.backfilled").map((e) => e.msg.split(":")[0]);
    // Made by start() itself: the localnews page used to start in its constructor-time path and again in the loop.
    const fresh = pagesWith(config(), []);
    const result = await fresh.start();
    try {
      expect(Object.keys(result).sort()).toEqual(["front", "localnews"]);
      expect(events.filter((e) => e.type === "front_page.backfilled")).toHaveLength(2);
    } finally {
      fresh.stop();
    }
    // Made before start(): once each.
    events.length = 0;
    const early = pagesWith(config(), []);
    early.page("front");
    early.page("localnews");
    expect(events.filter((e) => e.type === "front_page.backfilled")).toHaveLength(0);
    await early.start();
    try {
      expect(events.filter((e) => e.type === "front_page.backfilled")).toHaveLength(2);
      expect(new Set(started()).size).toBe(2);
    } finally {
      early.stop();
    }
    // Made after start() (a reload added it): started once, by the page's own creation.
    events.length = 0;
    const shared = { front_page: config().front_page, pages: [] as unknown[] };
    const live = pagesWith(shared as never, []);
    await live.start();
    try {
      expect(events.filter((e) => e.type === "front_page.backfilled")).toHaveLength(1);
      shared.pages = config().pages;
      live.page("localnews");
      // Its start is asynchronous now (card W1c): it says so when it has walked, not before page() returns.
      for (let i = 0; i < 50 && events.filter((e) => e.type === "front_page.backfilled").length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(events.filter((e) => e.type === "front_page.backfilled")).toHaveLength(2);
    } finally {
      live.stop();
    }
  });

  it("makes the one page after a whole run of the front page alone: not after one source's re-read, nor another page's run", async () => {
    const pages = pagesWith(config(), []);
    const settle = async () => {
      for (let i = 0; i < 20 && pages.front().onePage!.busy; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await pages.page("front")!.runner.runAll("refresh");
    await settle();
    expect(onePageCalls).toEqual(["alpha,bravo"]);
    expect(existsSync(join(root, "2026-10-29", "one-page.json"))).toBe(true);
    // Ruled 24 November 2026: whole-page runs only.
    await pages.page("front")!.runner.runAll("refresh", "alpha");
    await pages.page("localnews")!.runner.runAll("refresh");
    await settle();
    expect(onePageCalls).toEqual(["alpha,bravo"]);
    expect(pages.page("localnews")!.onePage).toBeUndefined();
  });

  it("leaves the daily one page to the tick only while nothing runs, and makes it once", async () => {
    // Past the hour, so the tick's only business is the one page.
    const pages = pagesWith(config(), [], () => new Date(AT_FIVE.getTime() + 2 * 3_600_000));
    // Today's outputs and no one page, as after a restart past 05:00; the front page's run in progress.
    await pages.page("front")!.runner.runAll("refresh", "alpha");
    rmSync(join(root, "2026-10-29", "one-page.json"), { force: true });
    const running = pages.page("front")!.runner.runAll("refresh", "bravo");
    expect(await pages.tick()).not.toContain("one-page");
    await running;
    expect(onePageCalls).toEqual([]);
    expect(await pages.tick()).toContain("one-page");
    while (pages.front().onePage!.busy) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(onePageCalls).toHaveLength(1);
    expect(await pages.tick()).not.toContain("one-page");
  });

  it("keeps the front page's files where they were and puts another page's in its own directory", async () => {
    const pages = pagesWith(config(), []);
    await pages.page("front")!.runner.runAll("refresh");
    await pages.page("localnews")!.runner.runAll("refresh");
    expect(existsSync(join(root, "2026-10-29", "alpha", "output.json"))).toBe(true);
    expect(existsSync(join(root, "localnews", "2026-10-29", "charlie", "output.json"))).toBe(true);
    expect(existsSync(join(root, "2026-10-29", "charlie"))).toBe(false);
    expect(pageDir(root, "front")).toBe(root);
    // The front page's day directories do not see the page's directory.
    expect(pages.page("front")!.files.days()).toEqual(["2026-10-29"]);
    expect(pages.page("localnews")!.files.days()).toEqual(["2026-10-29"]);
  });

  it("refuses a second run of a page while it is queued, and catches up each page on its own sources", async () => {
    const steps: string[] = [];
    const pages = pagesWith(config(), steps);
    const front = pages.page("front")!.runner.runAll("refresh");
    const local = pages.page("localnews")!.runner.runAll("refresh");
    expect(pages.page("localnews")!.runner.status.queued).toBe(true);
    expect(await pages.page("localnews")!.runner.runAll("refresh")).toEqual({ started: false });
    await Promise.all([front, local]);
    expect(steps.filter((s) => s.endsWith("read"))).toEqual(["alpha read", "bravo read", "charlie read", "delta read"]);

    // A day where only the front page was attempted: the catch-up reads the other page alone.
    store.startFrontPageRun("alpha", "2026-10-30", "x", "m");
    const nextDay = pagesWith(config(), (steps.length = 0, steps), () => new Date("2026-10-30T15:00:00Z"));
    expect(await nextDay.catchUp()).toEqual(["localnews"]);
    while (nextDay.queue.busy) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(steps.filter((s) => s.endsWith("read"))).toEqual(["charlie read", "delta read"]);
  });

  it("lists the pages, and serves a page added by a reload without a restart", async () => {
    const current = config();
    const pages = pagesWith(current, []);
    expect(pages.links()).toEqual([
      { id: "front", label: "Front page", path: "/frontpage" },
      { id: "localnews", label: "Local news", path: "/localnews" },
    ]);
    expect(pages.page("arts")).toBeNull();
    current.pages.push({ id: "arts", path: "/arts", label: "Arts", sources: [src("echo")] });
    expect(pages.page("arts")!.deps.block()!.sources.map((s) => s.id)).toEqual(["echo"]);
    current.pages.splice(0, 1);
    expect(pages.page("localnews")).toBeNull();
    expect(pages.list().map((p) => p.id)).toEqual(["front", "arts"]);
  });

  it("publishes another page's documents at its own paths, its meta listing the pages", async () => {
    const pages = pagesWith(config(), []);
    await pages.page("localnews")!.runner.runAll("refresh");
    const docs = pages.page("localnews")!.publisher.documents();
    expect(docs.map((d) => d.path)).toEqual([
      "pages/localnews",
      "pages/localnews/calendar/current",
      "pages/localnews/days/2026-10-29/sources/charlie",
      "pages/localnews/days/2026-10-29/sources/delta",
      "pages/localnews/index/charlie__2026-10-29",
      "pages/localnews/index/delta__2026-10-29",
    ]);
    expect(docs[0]!.data).toMatchObject({ order: ["charlie", "delta"], pages: pages.links() });
    // The front page's paths are its own, as before.
    expect(pages.page("front")!.publisher.documents().slice(0, 2).map((d) => d.path)).toEqual(["frontPage/meta", "frontPage/calendar"]);
    expect(pagePath(undefined, "days/x/sources/y")).toBe("days/x/sources/y");
    expect(pagePath("front", "frontPage/meta")).toBe("frontPage/meta");
  });
});

describe("the pages' routes", () => {
  const TOKEN = "t".repeat(43);
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;
  let pages: FrontPages;
  let started: string[];
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "front-pages-routes-"));
    const configFile = join(dir, "profiles.yaml");
    copyFileSync("config/profiles.example.yaml", configFile);
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const config = {
      front_page: block([src("alpha")]),
      pages: [{ id: "localnews", path: "/localnews", label: "Local news", sources: [src("charlie"), src("delta"), src("latin", { language: "es" })] }],
    };
    started = [];
    pages = new FrontPages({
      registry,
      secrets: { resolve: async () => "zz-key" },
      root: join(dir, "front-page"),
      config: () => config,
      writer: async () => ({ off: "a test" }),
      record: () => undefined,
      now: () => AT_FIVE,
      capture: (async (_d: unknown, _b: unknown, source: { id: string }) => {
        started.push(source.id);
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { state: "failed", reason: "a test", capture: null, woke: false };
      }) as never,
    });
    const local = pages.page("localnews")!;
    local.files.writeCapture("2026-10-29", captureOf("latin", "2026-10-29"));
    local.files.writeOutput("2026-10-29", {
      source: "latin",
      model: "m",
      thinkingBudget: 1,
      generatedAt: "x",
      articles: [{ n: 1, line: "The council votes on the budget." }],
      drudge: { splash: [], rows: [], singles: [] },
      translatedFrom: "es",
    } as Output);
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      frontPage: pages.front().deps,
      pages: { list: () => pages.list(), page: (id) => pages.page(id)?.deps ?? null },
    });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method: "GET" | "PUT" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}` }, ...(payload ? { payload } : {}) });
  const LINKS = [
    { id: "front", label: "Front page", path: "/frontpage" },
    { id: "localnews", label: "Local news", path: "/localnews" },
  ];

  it("lists the pages, and answers a page as /api/front answers, each with the pages", async () => {
    const list = (await call("GET", "/api/pages")).json() as { pages: { id: string; sources: string[] }[] };
    expect(list.pages.map((p) => [p.id, p.sources])).toEqual([
      ["front", ["alpha"]],
      ["localnews", ["charlie", "delta", "latin"]],
    ]);
    const front = (await call("GET", "/api/front")).json() as Record<string, unknown>;
    const local = (await call("GET", "/api/pages/localnews")).json() as Record<string, any>;
    // The one page is the front page's alone (24 November 2026); every other key is both's.
    expect(Object.keys(local).sort()).toEqual(Object.keys(front).filter((key) => key !== "onePage").sort());
    expect("onePage" in local).toBe(false);
    expect(front.pages).toEqual(LINKS);
    expect(local.pages).toEqual(LINKS);
    expect(local.sources.map((s: { id: string }) => s.id)).toEqual(["charlie", "delta", "latin"]);
    expect(local.sources[2]).toMatchObject({ id: "latin", translatedFrom: "Spanish", issue: null, throughVia: true, stories: 1 });
    expect((await call("GET", "/api/pages/front")).json()).toMatchObject({ sources: [{ id: "alpha" }], pages: LINKS });
    expect((await call("GET", "/api/pages/nowhere")).statusCode).toBe(404);
    expect((await call("GET", "/api/pages/localnews/calendar")).json()).toMatchObject({ pages: LINKS, days: [{ day: "2026-10-29", stories: 1 }] });
    expect((await call("GET", "/api/pages/localnews/status")).json()).toMatchObject({ running: false, queued: false, pages: LINKS });
  });

  it("lets a tailnet reader read a page as they read the front page, and nothing more", async () => {
    for (const path of ["/api/pages", "/api/pages/localnews", "/api/pages/localnews/calendar", "/api/pages/localnews/status", "/api/pages/front"]) {
      expect(readerRoute("GET", path), path).toBe(true);
    }
    for (const [method, path] of [
      ["PUT", "/api/pages/localnews/order"],
      ["GET", "/api/pages/localnews/order"],
      ["POST", "/api/pages/localnews/refresh"],
      ["POST", "/api/pages/localnews"],
      ["GET", "/api/pages/localnews/status/x"],
      ["GET", "/api/pagesx"],
    ] as const) {
      expect(readerRoute(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it("keeps each page's order its own", async () => {
    const put = await call("PUT", "/api/pages/localnews/order", { order: ["latin", "charlie"] });
    expect(put.json()).toEqual({ order: ["latin", "charlie", "delta"], pages: LINKS });
    expect((await call("PUT", "/api/pages/localnews/order", { order: ["alpha"] })).statusCode).toBe(400);
    expect(((await call("GET", "/api/pages/localnews")).json() as { sources: { id: string }[] }).sources.map((s) => s.id)).toEqual(["latin", "charlie", "delta"]);
    expect((await call("GET", "/api/front/order")).json()).toEqual({ order: ["alpha"], pages: LINKS });
    expect(store.frontPageOrder("localnews")).toEqual(["latin", "charlie"]);
  });

  it("queues a page's refresh behind another page's run, and refuses one already queued", async () => {
    expect((await call("POST", "/api/front/refresh")).json()).toEqual({ started: true, pages: LINKS });
    const queued = await call("POST", "/api/pages/localnews/refresh", { source: "latin" });
    expect(queued.statusCode).toBe(202);
    expect(queued.json()).toEqual({ started: true, source: "latin", queued: true, pages: LINKS });
    expect((await call("POST", "/api/pages/localnews/refresh")).json()).toMatchObject({ error: "busy" });
    expect((await call("GET", "/api/pages/localnews/status")).json()).toMatchObject({ queued: true });
    expect((await call("POST", "/api/pages/localnews/refresh", { source: "alpha" })).statusCode).toBe(400);
    while (pages.queue.busy) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(started).toEqual(["alpha", "latin"]);
  });
});

/** A small PDF with real text, page by page: pdftotext reads it as it reads a paper's. */
function textPdf(pages: string[][]): Buffer {
  const objs: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((lines, i) => {
    let y = 720;
    const stream = lines
      .map((line) => {
        const shown = line === "" ? "" : `BT /F1 12 Tf 72 ${y} Td (${line}) Tj ET`;
        y -= line === "" ? 30 : 14;
        return shown;
      })
      .filter(Boolean)
      .join("\n");
    objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objs[5 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let n = 1; n < objs.length; n++) {
    offsets[n] = out.length;
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const ISSUE = [
  ["SoBo Post", "August 2026", "", "Council votes on the ferry budget", "", "The council voted six to five on Tuesday to keep the ferry running through the winter months.", "Residents had asked for the vote."],
  ["Garden club plants forty trees", "", "Volunteers planted forty trees along Light Street on Saturday morning, the club said.", "", "Visit www.sobopost.org for more"],
];
const ISSUE_TEXT = [
  "SoBo Post\nAugust 2026\n\nCouncil votes on the ferry budget\n\nThe council voted six to five on Tuesday to keep the ferry running through the winter months.\nResidents had asked for the vote.\n\n",
  "Garden club plants forty trees\n\nVolunteers planted forty trees along Light Street on Saturday morning, the club said.\n\nVisit www.sobopost.org for more\n\n",
  "",
].join("\f");
const PDF_URL = "https://sobopost.org/wp-content/uploads/2026/08/sobo-post-august-2026.pdf";

describe("a source read from its newest PDF", () => {
  it("chooses the newest by the upload path's month, the first among equals, the first with no dates", async () => {
    const at = (path: string) => ({ url: `https://sobopost.org${path}`, text: path });
    expect(uploadMonth("https://sobopost.org/wp-content/uploads/2026/08/a.pdf")).toBe(202608);
    expect(uploadMonth("https://sobopost.org/files/a.pdf")).toBeNull();
    expect(newestPdf([at("/wp-content/uploads/2026/06/june.pdf"), at("/wp-content/uploads/2026/08/aug.pdf"), at("/wp-content/uploads/2025/12/dec.pdf")])!.text).toBe("/wp-content/uploads/2026/08/aug.pdf");
    expect(newestPdf([at("/wp-content/uploads/2026/08/one.pdf"), at("/wp-content/uploads/2026/08/two.pdf")])!.text).toBe("/wp-content/uploads/2026/08/one.pdf");
    expect(newestPdf([at("/a.pdf"), at("/b.pdf")])!.text).toBe("/a.pdf");
    expect(newestPdf([])).toBeNull();
  });

  it("names the issue by its masthead's date, else its file name", async () => {
    expect(issueOf(PDF_URL, ISSUE_TEXT)).toBe("August 2026");
    expect(issueOf("https://x.test/files/Issue%2012.pdf", "No date here\f")).toBe("Issue 12.pdf");
    // A date on a later page is not the masthead's.
    expect(issueOf("https://x.test/a.pdf", "Front\fMay 3, 2026")).toBe("a.pdf");
  });

  it("marks each headline-like paragraph with an address of its own at its page, and never a printed address", async () => {
    expect(headlineLike("Council votes on the ferry budget")).toBe(true);
    expect(headlineLike("Visit www.sobopost.org for more")).toBe(false);
    expect(headlineLike("The council voted, and then")).toBe(true);
    expect(headlineLike("The council voted, and then,")).toBe(false);
    expect(headlineLike("Residents had asked for the vote.")).toBe(false);
    expect(headlineLike("Volunteers planted forty trees along Light Street on Saturday morning, the club said, and the city thanked them warmly.")).toBe(false);
    const extracted = pdfExtracted(ISSUE_TEXT, PDF_URL, "SoBo Post");
    expect(extracted.links).toEqual([
      { n: 1, url: `${PDF_URL}#page=1&story=sobo-post-august-2026`, text: "SoBo Post August 2026" },
      { n: 2, url: `${PDF_URL}#page=1&story=council-votes-on-the-ferry-budget`, text: "Council votes on the ferry budget" },
      { n: 3, url: `${PDF_URL}#page=2&story=garden-club-plants-forty-trees`, text: "Garden club plants forty trees" },
    ]);
    expect(extracted.text).toBe(
      [
        "— page 1 —",
        "⟦1⟧ SoBo Post August 2026",
        "⟦2⟧ Council votes on the ferry budget",
        "The council voted six to five on Tuesday to keep the ferry running through the winter months. Residents had asked for the vote.",
        "— page 2 —",
        "⟦3⟧ Garden club plants forty trees",
        "Volunteers planted forty trees along Light Street on Saturday morning, the club said.",
        "Visit www.sobopost.org for more",
      ].join("\n"),
    );
    expect(extracted.finalUrl).toBe(PDF_URL);
  });

  it.runIf(existsSync(popplerBin("pdftotext")))("reads a PDF's text with poppler's pdftotext, page by page", async () => {
    const text = await pdfText(textPdf(ISSUE));
    expect(text).toBe(ISSUE_TEXT);
  });

  it("captures the newest PDF the landing page links, its text numbered, written as the day's capture", async () => {
    const root = mkdtempSync(join(tmpdir(), "front-pdf-"));
    const store = new Store(":memory:");
    try {
      const { FrontPageFiles } = await import("../src/front-page/files.ts");
      const files = new FrontPageFiles(root);
      const registry = { store, profile: () => ({ id: "anon", class: "anon", enabled: true }), supervisor: () => null } as unknown as Registry;
      const fetched: string[] = [];
      const read = async (_r: unknown, profile: string, url: string, settle: string, options: { extract?: string }) => {
        expect([profile, url, settle]).toEqual(["anon", "https://sobopost.org/newspaper/", "scroll"]);
        expect(options.extract).toContain("pdfs");
        return {
          ok: true,
          finalUrl: url,
          title: "Newspaper",
          warnings: [],
          extracted: {
            title: "Newspaper – SoBo Post",
            finalUrl: url,
            text: "",
            links: [],
            pdfs: [
              { url: "https://sobopost.org/wp-content/uploads/2026/07/sobo-post-july-2026.pdf", text: "July" },
              { url: PDF_URL, text: "August" },
            ],
          },
        };
      };
      const source = { id: "sobopost-paper", label: "SoBo Post", profile: "anon", url: "https://sobopost.org/newspaper/", read: "latest-pdf" as const };
      const outcome = await captureSource(
        {
          registry,
          files,
          read: read as never,
          now: () => AT_FIVE,
          fetchPdf: async (_r, _p, url) => (fetched.push(url), Buffer.from("%PDF-")),
          pdfText: async () => ISSUE_TEXT,
        },
        block([source]),
        source,
        "2026-10-29",
      );
      expect(fetched).toEqual([PDF_URL]);
      expect(outcome).toMatchObject({ state: "ok", reason: null, woke: false });
      expect(outcome.capture).toMatchObject({
        url: "https://sobopost.org/newspaper/",
        finalUrl: PDF_URL,
        title: "Newspaper – SoBo Post",
        pdf: { url: PDF_URL, issue: "August 2026", pages: 2 },
      });
      expect(outcome.capture!.links).toHaveLength(3);
      expect(files.readCapture("2026-10-29", "sobopost-paper")).toEqual(outcome.capture);

      // No PDF on the page, and a fetch that fails, each say so.
      const none = async () => ({ ok: true, finalUrl: "x", title: "", warnings: [], extracted: { title: "", finalUrl: "x", text: "", links: [], pdfs: [] } });
      expect(await captureSource({ registry, files, read: none as never }, block([source]), source, "2026-10-29")).toMatchObject({ state: "failed", reason: "the page links no PDF" });
      const broken = await captureSource(
        { registry, files, read: read as never, fetchPdf: async () => Promise.reject(new Error("the PDF answered HTTP 404")) },
        block([source]),
        source,
        "2026-10-29",
      );
      expect(broken).toMatchObject({ state: "failed", reason: "the PDF could not be read: the PDF answered HTTP 404" });
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the editor, for a printed issue and a translated page", () => {
  const pdfCapture = (): Capture => ({
    source: "sobopost-paper",
    url: "https://sobopost.org/newspaper/",
    finalUrl: PDF_URL,
    title: "SoBo Post",
    capturedAt: "2026-10-29T09:00:00.000Z",
    ...(() => {
      const e = pdfExtracted(ISSUE_TEXT, PDF_URL, "SoBo Post");
      return { text: e.text, links: e.links };
    })(),
    bytes: 1,
    truncated: false,
    scroll: { steps: 0, settled: true },
    pdf: { url: PDF_URL, issue: "August 2026", pages: 2 },
  });

  it("leaves a landing page's prompt as it was, and tells a printed issue and a translation apart", async () => {
    const plain = systemPrompt("The Daily Example");
    expect(plain).toContain("You are given today's landing page exactly as its signed-in reader");
    expect(plain).not.toMatch(/printed newspaper|translat|Spanish/);
    expect(systemPrompt("The Daily Example", undefined, {})).toBe(plain);

    const printed = systemPrompt("SoBo Post", undefined, { pdf: true });
    expect(printed).toContain("SoBo Post, a printed newspaper");
    expect(printed).toContain("A web address printed in\n  the paper is never a link and never a story.");
    expect(printed).toContain("the front page first, then the order of the pages");
    expect(printed).not.toContain("today's landing page exactly");

    const spanish = systemPrompt("Latin Opinion Baltimore", undefined, { language: "es" });
    expect(spanish).toContain("Today's page is in Spanish. Write every line, every Drudge headline and the whole narrative\nin English");
    expect(spanish).toContain("this wins over the rule for line below");

    expect(userPrompt(pdfCapture(), "").split("\n")[0]).toBe(`TODAY'S PAGE: the issue August 2026, 2 pages (${PDF_URL}, read 2026-10-29T09:00:00.000Z):`);
  });

  it("keeps a translated line, which its Spanish headline and dek could never stand behind word for word", async () => {
    const capture: Capture = {
      ...captureOf("latin", "2026-10-29"),
      text: "⟦1⟧ El concejo vota el presupuesto del ferry\nEl concejo votó seis a cinco el martes para mantener el ferry durante el invierno.",
      links: [{ n: 1, url: "https://latin.example.test/2026/10/29/el-concejo-vota", text: "El concejo vota el presupuesto del ferry" }],
    };
    const raw = { articles: [{ n: 1, line: "The council votes six to five to keep the ferry running through the winter." }], drudge: { splash: [], rows: [], singles: [] }, narrative: { paragraphs: [] } };
    const meta = { model: "m", thinkingBudget: 1, generatedAt: "x" };
    expect(validateOutput(raw, capture, meta).output.articles).toEqual([{ n: 1, line: "" }]);
    expect(validateOutput(raw, capture, { ...meta, translated: true }).output.articles).toEqual([{ n: 1, line: raw.articles[0]!.line }]);
  });

  it("sends the issue's prompt, and marks the output with its issue and the language it was translated from", async () => {
    const bodies: { systemInstruction: { parts: { text: string }[] }; contents: { parts: { text: string }[] }[] }[] = [];
    const answer = {
      articles: [{ n: 2, line: "The council voted six to five on Tuesday to keep the ferry running through the winter months." }],
      drudge: { splash: [{ n: 2, headline: "FERRY STAYS" }], rows: [], singles: [] },
      narrative: { paragraphs: [{ segments: [{ n: 2, text: "Council votes on the ferry budget" }, { text: ", narrowly." }] }] },
    };
    const fetch = (async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: {} }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const edited = await organise({ apiKey: "k", model: "m", thinkingBudget: 0, label: "SoBo Post", capture: pdfCapture(), yesterday: null, backgroundBytes: 0, fetch, language: "es" });
    expect(bodies[0]!.systemInstruction.parts[0]!.text).toContain("a printed newspaper");
    expect(bodies[0]!.systemInstruction.parts[0]!.text).toContain("in Spanish");
    expect(bodies[0]!.contents[0]!.parts[0]!.text).toContain("TODAY'S PAGE: the issue August 2026");
    expect(edited.output).toMatchObject({ issue: "August 2026", translatedFrom: "es", storyLinks: 3 });

    const plain = await organise({ apiKey: "k", model: "m", thinkingBudget: 0, label: "X", capture: { ...pdfCapture(), pdf: undefined } as Capture, yesterday: null, backgroundBytes: 0, fetch });
    expect(plain.output.issue).toBeUndefined();
    expect(plain.output.translatedFrom).toBeUndefined();
  });

  it("shows the page the issue and the translation, and sends a PDF's stories direct, never through /via", async () => {
    const output: Output = { source: "s", model: "m", thinkingBudget: 1, generatedAt: "x", articles: [], drudge: { splash: [], rows: [], singles: [] }, issue: "August 2026", translatedFrom: "es" };
    const shown = frontSource({ id: "s", label: "S", read: "latest-pdf" }, "2026-10-29", null, { day: "2026-10-29", output, capture: null });
    expect(shown).toMatchObject({ issue: "August 2026", translatedFrom: "Spanish", throughVia: false });
    expect(frontSource({ id: "s", label: "S" }, "2026-10-29", null, null)).toMatchObject({ issue: null, translatedFrom: null, throughVia: true });
  });
});
