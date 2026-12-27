/**
 * The one page (one-page.ts, taste.ts, its route and its field on /api/front).
 * Nothing calls a model or Google: `fetch` and the Drive calls are stand-ins.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { onePageView, type FrontPageDeps, type FrontSource } from "../src/api/front-page.ts";
import { FrontPageFiles, type Output } from "../src/front-page/files.ts";
import {
  MAX_PICKS,
  ONE_PAGE_RUN,
  OnePageEditor,
  makeOnePage,
  poolOf,
  poolText,
  sample,
  savedTitle,
  grounded,
  withSourceBackups,
  PER_SOURCE_FLOOR,
  validateOnePage,
  type OnePage,
  type PoolStory,
} from "../src/front-page/one-page.ts";
import { savedTitles } from "../src/front-page/taste.ts";
import { ModelError } from "../src/front-page/model.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import { TEST_QUIET_FILE } from "./helpers.ts";

const DAY = "2026-10-04";
const TOKEN = "a-xxxx-token-long-enough";

function outputOf(source: string, ns: number[]): Output {
  return {
    source,
    model: "gemini-2.5-flash",
    thinkingBudget: 1024,
    generatedAt: "x",
    articles: ns.map((n) => ({ n, line: n === 1 ? "A dek for the first." : "" })),
    drudge: { splash: [], rows: [], singles: [] },
    links: ns.map((n) => ({ n, url: `https://${source}.example.test/${n}`, text: `${source} story ${n}` })),
  };
}

function story(k: number, source = "a"): PoolStory {
  return { k, source, label: source.toUpperCase(), url: `https://${source}.example.test/${k}`, text: `story ${k}`, line: "" };
}

/** A Gemini answer with this JSON in it. */
function answering(json: unknown, seen: { body?: string } = {}): typeof fetch {
  return (async (_url: string, init: { body: string }) => {
    seen.body = init.body;
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 },
      }),
      { status: 200 },
    );
  }) as never;
}

describe("the saved titles", () => {
  it("reads PrintFriendly's names as site and title", () => {
    expect(savedTitle("nytimes.com-The Title Here.pdf")).toBe("nytimes.com: The Title Here");
    expect(savedTitle("cdn.printfriendly.com-A Journey.pdf")).toBe("cdn.printfriendly.com: A Journey");
    expect(savedTitle("Majewski 2012 medical applications.pdf")).toBe("Majewski 2012 medical applications");
  });

  it("samples without repeats, at most what there is", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const picked = sample(items, 40);
    expect(new Set(picked).size).toBe(40);
    expect(sample([1, 2, 3], 40).sort()).toEqual([1, 2, 3]);
    // A fixed pick takes the first, then the swapped-in last.
    expect(sample(["a", "b", "c", "d"], 2, () => 0)).toEqual(["a", "d"]);
  });

  it("lists every PDF of the PrinterFriendly folder, and says why when it cannot", async () => {
    const queries: string[] = [];
    const api = () => ({
      driveFind: async (q: string) => (queries.push(q), [{ id: "folder1" }]),
      driveList: async (q: string) => (queries.push(q), [{ id: "f1", name: "wsj.com-One.pdf" }, { id: "f2", name: "x.org-Two.pdf" }]),
    });
    const got = await savedTitles({ config: () => ({}) as never, auth: async () => ({}) as never, api });
    expect(got).toEqual({ titles: ["wsj.com-One.pdf", "x.org-Two.pdf"] });
    expect(queries[0]).toContain("name = 'PrinterFriendly'");
    // The owner's own folder only (rvF1 C).
    expect(queries[0]).toContain("'me' in owners");
    expect(queries[1]).toContain("'folder1' in parents and mimeType = 'application/pdf'");

    const none = await savedTitles({ config: () => ({}) as never, auth: async () => ({}) as never, api: () => ({ driveFind: async () => [], driveList: async () => [] }) });
    expect(none).toEqual({ error: "no_folder" });
    // A fixed word for each cause, never the error's text, which can name a path here (rvF1 A).
    const noAuth = await savedTitles({ config: () => ({}) as never, auth: async () => { throw new Error("gog's OAuth client is not readable in /Users/someone/x"); } });
    expect(noAuth).toEqual({ error: "no_credentials" });
    const empty = await savedTitles({ config: () => ({}) as never, auth: async () => ({}) as never, api: () => ({ driveFind: async () => [{ id: "f" }], driveList: async () => [] }) });
    expect(empty).toEqual({ error: "empty_folder" });
    const failing = await savedTitles({
      config: () => ({}) as never,
      auth: async () => ({}) as never,
      api: () => ({ driveFind: async () => [{ id: "f" }], driveList: async () => { throw new Error("quota at /Users/someone"); } }),
    });
    expect(failing).toEqual({ error: "list_failed" });
  });
});

describe("the pool", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "one-page-pool-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("is every source's whole list of the day, in the order given, numbered across them, an address once", () => {
    const files = new FrontPageFiles(join(dir, "fp"));
    files.writeOutput(DAY, outputOf("b", [3, 1]));
    const a = outputOf("a", [1, 2]);
    // The same address as b's 3: a wire story both carry is one story.
    a.links![1]!.url = "https://b.example.test/3";
    files.writeOutput(DAY, a);
    const pool = poolOf(files, [{ id: "b", label: "B" }, { id: "a", label: "A" }, { id: "c", label: "C" }], DAY);
    expect(pool.stories.map((s) => [s.k, s.source, s.url])).toEqual([
      [1, "b", "https://b.example.test/3"],
      [2, "b", "https://b.example.test/1"],
      [3, "a", "https://a.example.test/1"],
    ]);
    expect(pool.stories[1]!.line).toBe("A dek for the first.");
    expect(pool.sources).toEqual(["b", "a"]);
    expect(pool.missing).toEqual(["c"]);
  });

  it("keeps one story of a list however small the bytes, rather than none", () => {
    const one = poolText([story(1, "a")], new Map([["a", "A"]]), 10);
    expect(one.offered.map((s) => s.k)).toEqual([1]);
  });

  it("cuts the longest list's least important stories first when over the bytes", () => {
    const stories = [...[1, 2, 3, 4, 5, 6].map((k) => story(k, "a")), ...[7, 8].map((k) => story(k, "b"))];
    const labels = new Map([["a", "A"], ["b", "B"]]);
    const whole = poolText(stories, labels, 1_000_000);
    expect(whole.offered).toHaveLength(8);
    expect(whole.text).toContain("## A (6 stories, in its own order of importance)\n⟦1⟧ story 1");
    const cut = poolText(stories, labels, Buffer.byteLength(whole.text) - 10);
    expect(cut.offered.map((s) => s.k)).toEqual([1, 2, 3, 4, 5, 7, 8]);
    expect(cut.text).not.toContain("⟦6⟧");
  });
});

describe("the model's answer", () => {
  const stories = [1, 2, 3, 4].map((k) => story(k));
  const call = (over: Partial<Parameters<typeof makeOnePage>[0]>) =>
    makeOnePage({
      apiKey: "k",
      model: "m",
      day: DAY,
      stories,
      sources: [{ id: "a", label: "A" }],
      used: ["a"],
      missing: [],
      taste: { error: "not_wired" },
      maxInputBytes: 300_000,
      now: () => new Date(),
      retryWaitMs: 0,
      ...over,
    });

  it("holds a headline to its story: one sharing no word with it is put back to the story's own (rvF1 B)", () => {
    const s = { text: "Senate passes the farm bill", line: "After 14 months of talks." };
    expect(grounded("FARM BILL PASSES SENATE", s)).toBe(true);
    expect(grounded("FARM BILL SAILS THROUGH", s)).toBe(false);
    expect(grounded("14 MONTHS OF TALKS...", s)).toBe(true);
    // Half is not more than half.
    expect(grounded("14 MONTHS LATER...", s)).toBe(false);
    expect(grounded("nytimes.com: An unrelated saved title", s)).toBe(false);
    // One common word is not enough, the dek's included (worker two's rvF2 cases), and a number does not count alone.
    const budget = { text: "Senate passes the budget bill after a long night", line: "The vote was 51 to 49, with two members absent." };
    expect(grounded("wsj.com: The Year After the War", budget)).toBe(false);
    expect(grounded("theatlantic.com: Living With Less", budget)).toBe(false);
    expect(grounded("49 Ways to Sleep", budget)).toBe(false);
    expect(grounded("BUDGET PASSES SENATE 51-49", budget)).toBe(true);
    // Only words of four letters or more count: three short ones in common do not carry "more".
    expect(grounded("THE WAR AND MORE", { text: "The war and the end", line: "" })).toBe(false);
    expect(grounded("WAR!", { text: "War", line: "" })).toBe(false);
    const got = validateOnePage({ splash: [{ k: 1, headline: "SOMETHING ELSE ENTIRELY" }], picks: [{ k: 2, headline: "STORY TWO", rank: "caps" }] }, stories);
    expect(got.splash[0]!.headline).toBe("story 1");
    expect(got.picks[0]!.headline).toBe("STORY TWO");
    expect(got.replaced).toBe(1);
  });

  it("keeps at most two stories of one event, labels compared without case or punctuation, and five caps picks", () => {
    const many = Array.from({ length: 12 }, (_, i) => story(i + 1));
    const got = validateOnePage(
      {
        splash: [{ k: 1, headline: "STORY ONE", event: "Huang returns" }],
        picks: [
          { k: 2, headline: "story two", rank: "caps", event: "huang  returns!" },
          { k: 3, headline: "story three", rank: "caps", event: "HUANG RETURNS" },
          { k: 4, headline: "story four", rank: "caps", event: "" },
          { k: 5, headline: "story five", rank: "caps" },
          ...[6, 7, 8, 9].map((k) => ({ k, headline: `story ${k}`, rank: "caps", event: `event ${k}` })),
        ],
      },
      many,
    );
    expect(got.splash.map((s) => s.headline)).toEqual(["STORY ONE"]);
    // The model's reason is kept, cleaned and capped; none given, none kept.
    expect(validateOnePage({ splash: [{ k: 1, headline: "STORY ONE", why: "  Leads   three papers.  " }], picks: [] }, many).splash[0]!.why).toBe("Leads three papers.");
    expect("why" in validateOnePage({ splash: [{ k: 1, headline: "STORY ONE" }], picks: [] }, many).splash[0]!).toBe(false);
    // Capped at 200 characters (rvF3).
    expect(validateOnePage({ splash: [{ k: 1, headline: "STORY ONE", why: "w".repeat(500) }], picks: [] }, many).splash[0]!.why).toHaveLength(200);
    // Story 3 is a third on "huang returns"; an unlabelled story is an event of its own.
    expect(got.picks.map((p) => p.url.split("/").pop())).toEqual(["2", "4", "5", "6", "7", "8", "9"]);
    expect(got.sameEvent).toBe(1);
    expect(got.picks.map((p) => p.rank)).toEqual(["caps", "caps", "caps", "caps", "caps", "title", "title"]);
  });

  it("gives every source three entries: the model's first, then the source's own next stories after its list", () => {
    const offered = [story(1, "a"), story(2, "a"), story(3, "a"), story(4, "a"), story(5, "b"), story(6, "b"), story(7, "b"), story(8, "b")];
    const pick = (s: PoolStory) => ({ source: s.source, url: s.url, text: s.text, headline: s.text, rank: "caps" as const });
    // The model ran a's 2 and b's nothing.
    const got = withSourceBackups([pick(offered[1]!)], [], offered);
    expect(PER_SOURCE_FLOOR).toBe(3);
    expect(got.picks.map((p) => [p.url.split("/").pop(), p.rank])).toEqual([
      ["1", "title"],
      ["3", "title"],
      ["5", "title"],
      ["6", "title"],
      ["7", "title"],
    ]);
    expect(got.picks[0]!.headline).toBe("story 1");
    expect(got.picks[0]!.why).toBe("Added so every source appears: one of A's top stories today.");
    expect(got.added).toBe(5);
    expect(withSourceBackups([], offered.slice(0, 3).map(pick), offered.slice(0, 4)).added).toBe(0);
  });

  it("holds the answer to the stories the model was shown, not the whole pool", async () => {
    const pool = [story(1, "a"), story(2, "a"), story(3, "a")];
    const whole = poolText(pool, new Map([["a", "A"]]), 1_000_000).text;
    // Over by a little: story 3, the least important, is cut, and a pick of it is an invention.
    const made = await call({
      stories: pool,
      maxInputBytes: Buffer.byteLength(whole) - 5,
      fetch: answering({ splash: [{ k: 1, headline: "STORY ONE" }], picks: [{ k: 3, headline: "story 3", rank: "title" }] }),
    });
    // Story 3's pick is gone; story 2 follows as the source's own backup, never the cut story.
    expect(made.page.picks.map((p) => p.url.split("/").pop())).toEqual(["2"]);
    expect(made.page.sourceBackups).toBe(1);
    expect(made.page.pool).toBe(2);
    expect(made.dropped).toBe(1);
  });

  it("tries again once after a network failure, and never after an HTTP answer", async () => {
    let calls = 0;
    const refusing = (async () => (calls++, new Response(JSON.stringify({ error: { message: "rate" } }), { status: 429 }))) as never;
    await expect(call({ fetch: refusing })).rejects.toThrow("HTTP 429");
    expect(calls).toBe(1);
    calls = 0;
    const ok = answering({ splash: [{ k: 1, headline: "STORY ONE" }], picks: [] });
    const flaky = (async (url: string, init: never) => (++calls === 1 ? Promise.reject(new Error("socket hang up")) : ok(url, init))) as never;
    expect((await call({ fetch: flaky })).page.splash).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("keeps the numbers the pool has, each once, with a headline; three splash at most; rank defaulted", () => {
    const got = validateOnePage(
      {
        splash: [{ k: 1, headline: "BIG STORY" }, { k: 9, headline: "INVENTED" }, { k: 2, headline: "" }, { k: 3, headline: "STORY THREE" }],
        picks: [{ k: 1, headline: "story again", rank: "caps" }, { k: 2, headline: "story two", rank: "odd" }, { k: 4, headline: "story 4", rank: "lower" }],
      },
      stories,
    );
    // Story 3 was the splash's fourth entry, past the three kept.
    expect(got.splash.map((s) => s.headline)).toEqual(["BIG STORY"]);
    expect(got.picks.map((p) => [p.headline, p.rank])).toEqual([["story two", "title"], ["story 4", "lower"]]);
    expect(got.picks[0]).toMatchObject({ source: "a", url: "https://a.example.test/2", text: "story 2" });
    expect(got.dropped).toBe(3);
  });

  it("is a failure when nothing is left", () => {
    expect(() => validateOnePage({ splash: [{ k: 99, headline: "X" }], picks: [] }, stories)).toThrow("chose no story");
  });

  it("is asked for with the pool, the taste sample and the schema, and its picks capped", async () => {
    const seen: { body?: string } = {};
    const picks = Array.from({ length: MAX_PICKS + 5 }, (_, i) => ({ k: i + 2, headline: `p${i}`, rank: "title" }));
    const pool = Array.from({ length: MAX_PICKS + 10 }, (_, i) => story(i + 1));
    const made = await makeOnePage({
      apiKey: "k",
      model: "gemini-2.5-flash",
      day: DAY,
      stories: pool,
      sources: [{ id: "a", label: "Paper A" }],
      used: ["a"],
      missing: [],
      taste: { titles: ["nytimes.com-Saved One.pdf"] },
      maxInputBytes: 300_000,
      now: () => new Date("2026-10-04T09:20:00Z"),
      fetch: answering({ splash: [{ k: 1, headline: "TOP" }], picks }, seen),
    });
    expect(made.page.picks).toHaveLength(MAX_PICKS);
    expect(made.page.taste).toEqual({ sampled: 1, of: 1 });
    expect(made.page.pool).toBe(MAX_PICKS + 10);
    const body = JSON.parse(seen.body!) as { contents: { parts: { text: string }[] }[]; generationConfig: { responseSchema: { required: string[] } } };
    expect(body.contents[0]!.parts[0]!.text).toContain("- nytimes.com: Saved One");
    expect(body.contents[0]!.parts[0]!.text).toContain("## Paper A (");
    expect(body.generationConfig.responseSchema.required).toEqual(["splash", "picks"]);
    expect(JSON.stringify(body.generationConfig.responseSchema)).toContain('"required":["k","headline","rank","event","why"]');
    expect(JSON.stringify(body.generationConfig.responseSchema)).toContain('"required":["k","headline","event","why"]');
    expect(made.usage).toEqual({ promptTokens: 100, outputTokens: 20, thinkingTokens: 5 });
  });

  it("says the taste was a sample sent here (card TS1), and the log line says so; one read here says no such thing", async () => {
    const run = (taste: { titles: string[]; sample?: true }) =>
      makeOnePage({ apiKey: "k", model: "gemini-2.5-flash", day: DAY, stories: [story(1), story(2)], sources: [{ id: "a", label: "Paper A" }], used: ["a"], missing: [], taste, maxInputBytes: 300_000, now: () => new Date("2026-10-04T09:20:00Z"), fetch: answering({ splash: [{ k: 1, headline: "TOP" }], picks: [] }) });
    expect((await run({ titles: ["nytimes.com-Saved One.pdf"], sample: true })).page.taste).toEqual({ sampled: 1, of: 1, sample: true });
    expect((await run({ titles: ["nytimes.com-Saved One.pdf"] })).page.taste).toEqual({ sampled: 1, of: 1 });
  });

  it("is made without the taste when the folder could not be read, and says why", async () => {
    const seen: { body?: string } = {};
    const made = await makeOnePage({
      apiKey: "k",
      model: "m",
      day: DAY,
      stories,
      sources: [{ id: "a", label: "A" }],
      used: ["a"],
      missing: [],
      taste: { error: "no_folder" },
      maxInputBytes: 300_000,
      now: () => new Date(),
      fetch: answering({ splash: [{ k: 1, headline: "TOP" }], picks: [] }, seen),
    });
    expect(made.page.taste).toEqual({ sampled: 0, of: null, why: "no_folder" });
    expect(seen.body).toContain("not available today");
  });
});

describe("the editor", () => {
  let dir: string;
  let store: Store;
  let registry: Registry;
  let block: FrontPageConfig;
  const events: { type: string; msg: string }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "one-page-editor-"));
    const configFile = join(dir, "profiles.yaml");
    copyFileSync("config/profiles.example.yaml", configFile);
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    registry = new Registry({
      config: configStore.current.config,
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const record = registry.record.bind(registry);
    registry.record = ((event: { type: string; msg: string }) => (events.push(event), record(event as never))) as never;
    block = { ...configStore.current.config.front_page!, enabled: true, timezone: "UTC" };
  });
  afterAll(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const editor = (files: FrontPageFiles, over: Partial<ConstructorParameters<typeof OnePageEditor>[0]> = {}) =>
    new OnePageEditor({
      registry,
      files,
      secrets: { resolve: async () => "a-key" },
      block: () => block,
      order: () => [],
      taste: async () => ({ titles: ["a.com-One.pdf"] }),
      now: () => new Date(`${DAY}T12:00:00Z`),
      ...over,
    });

  it("writes the day's page, records the run and says what it made", async () => {
    const files = new FrontPageFiles(join(dir, "made"));
    const source = block.sources[0]!.id;
    files.writeOutput(DAY, outputOf(source, [1, 2]));
    const made = editor(files, {
      make: (input) =>
        makeOnePage({ ...input, fetch: answering({ splash: [{ k: 1, headline: "TOP STORY" }], picks: [{ k: 2, headline: "next story", rank: "title" }] }) }),
    });
    expect(await made.build("refresh")).toBe(true);
    const page = files.readOnePage<OnePage>(DAY)!;
    expect(page.splash[0]).toMatchObject({ source, headline: "TOP STORY" });
    expect(page.taste).toEqual({ sampled: 1, of: 1 });
    expect(page.missing).toEqual(block.sources.slice(1).map((s) => s.id));
    expect(store.latestFrontPageRun(ONE_PAGE_RUN, DAY)).toMatchObject({ state: "ok", prompt_tokens: 100 });
    expect(events.at(-1)).toMatchObject({ type: "front_page.one_page" });
    expect(events.at(-1)!.msg).toContain("refresh: 1 splash and 1 picks from 2 stories of 1 sources; taste 1 of 1 saved titles");
    // Pruned with the outputs.
    files.prune("2026-12-01", 7, 30);
    expect(existsSync(join(dir, "made", DAY, "one-page.json"))).toBe(false);
  });

  it("makes one more when asked while making, once however often asked, from the pool as it then stands (rvF1 E)", async () => {
    const files = new FrontPageFiles(join(dir, "again"));
    const source = block.sources[0]!.id;
    files.writeOutput(DAY, outputOf(source, [1]));
    let release: () => void = () => undefined;
    const pools: number[] = [];
    const queued = editor(files, {
      make: async (input) => {
        pools.push(input.stories.length);
        if (pools.length === 1) await new Promise<void>((resolve) => (release = resolve));
        return makeOnePage({ ...input, fetch: answering({ splash: [{ k: 1, headline: "STORY 1" }], picks: [] }) });
      },
    });
    const first = queued.build("refresh");
    await new Promise((resolve) => setTimeout(resolve, 5));
    // A run ends meanwhile, with a story more.
    files.writeOutput(DAY, outputOf(source, [1, 2]));
    expect(await queued.build("after a run")).toBe(false);
    expect(await queued.build("after a run")).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(pools).toEqual([1, 2]);
    expect(queued.busy).toBe(false);
  });

  it("says a taste that throws as list_failed and a failed write by its code, never their text (rvF2)", async () => {
    const files = new FrontPageFiles(join(dir, "words"));
    files.writeOutput(DAY, outputOf(block.sources[0]!.id, [1]));
    const made = editor(files, {
      taste: async () => {
        throw new Error("could not read /Users/someone/Library/x");
      },
      make: (input) => makeOnePage({ ...input, fetch: answering({ splash: [{ k: 1, headline: "STORY 1" }], picks: [] }) }),
    });
    expect(await made.build("refresh")).toBe(true);
    expect(files.readOnePage<OnePage>(DAY)!.taste).toEqual({ sampled: 0, of: null, why: "list_failed" });

    const unwritable = editor(files, {
      make: async () => {
        throw Object.assign(new Error("EACCES: permission denied, open '/Users/someone/front-page/x'"), { code: "EACCES" });
      },
    });
    expect(await unwritable.build("refresh")).toBe(false);
    expect(store.latestFrontPageRun(ONE_PAGE_RUN, DAY)).toMatchObject({ state: "failed", reason: "failed: EACCES" });
    expect(events.at(-1)!.msg).not.toContain("/Users/");
  });

  it("says the folder is empty, in its word, and makes the page without the taste", async () => {
    const files = new FrontPageFiles(join(dir, "emptyfolder"));
    files.writeOutput(DAY, outputOf(block.sources[0]!.id, [1]));
    const made = editor(files, {
      taste: async () => ({ titles: [] }),
      make: (input) => makeOnePage({ ...input, fetch: answering({ splash: [{ k: 1, headline: "STORY 1" }], picks: [] }) }),
    });
    expect(await made.build("refresh")).toBe(true);
    expect(files.readOnePage<OnePage>(DAY)!.taste).toEqual({ sampled: 0, of: null, why: "empty_folder" });
  });

  it("records a failure, never throws, and the daily check tries once a day", async () => {
    const files = new FrontPageFiles(join(dir, "failed"));
    files.writeOutput(DAY, outputOf(block.sources[0]!.id, [1]));
    let calls = 0;
    const failing = editor(files, {
      make: async () => {
        calls += 1;
        throw new ModelError("the model answered HTTP 429");
      },
    });
    expect(failing.due(true)).toBe(false);
    expect(failing.due(false)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toBe(1);
    expect(store.latestFrontPageRun(ONE_PAGE_RUN, DAY)).toMatchObject({ state: "failed", reason: "model: the model answered HTTP 429" });
    expect(events.at(-1)).toMatchObject({ type: "front_page.one_page_failed" });
    // Tried today: not again until tomorrow, however often the minute ticks.
    expect(failing.due(false)).toBe(false);
    // A store closed under it (the daemon stopping): the build resolves false, never rejects.
    const closed = new Store(":memory:");
    closed.close();
    const orphan = new OnePageEditor({
      registry: { store: closed, record: () => undefined } as never,
      files,
      secrets: { resolve: async () => "k" },
      block: () => block,
      order: () => [],
      now: () => new Date(`${DAY}T12:00:00Z`),
    });
    await expect(orphan.build("after a run")).resolves.toBe(false);
    expect(orphan.busy).toBe(false);
    // A day with no output is not due at all.
    const empty = editor(new FrontPageFiles(join(dir, "empty")));
    expect(empty.due(false)).toBe(false);
  });
});

describe("the one page on /api/front", () => {
  const sourceOf = (id: string, articles: { url: string; fresh: boolean | null }[], newSinceYesterday: number | null): FrontSource =>
    ({ id, label: id.toUpperCase(), throughVia: true, newSinceYesterday, articles }) as never;

  it("gives each headline its source's label and freshness, and drops a source the block lost", () => {
    const page: OnePage = {
      day: DAY,
      generatedAt: "g",
      model: "m",
      pool: 3,
      sources: ["a", "b"],
      missing: [],
      taste: { sampled: 1, of: 2 },
      splash: [{ source: "a", url: "u1", text: "t1", headline: "H1" }],
      picks: [
        { source: "b", url: "u2", text: "t2", headline: "H2", rank: "title" },
        { source: "gone", url: "u3", text: "t3", headline: "H3", rank: "title" },
        { source: "a", url: "u-redone", text: "t4", headline: "H4", rank: "lower" },
      ],
    };
    const view = onePageView(page, [sourceOf("a", [{ url: "u1", fresh: true }], 1), sourceOf("b", [{ url: "u2", fresh: null }], null)], false)!;
    expect(view.splash).toEqual([{ source: "a", url: "u1", text: "t1", headline: "H1", label: "A", fresh: true, throughVia: true }]);
    expect(view.picks.map((p) => [p.headline, p.fresh])).toEqual([["H2", null], ["H4", null]]);
    expect(view.pageSize).toBe(40);
    expect(onePageView(null, [], true)).toBeNull();
  });

  it("is in GET /api/front, and POST /api/front/one-page makes it again unless something is being made", async () => {
    const dir = mkdtempSync(join(tmpdir(), "one-page-routes-"));
    const configFile = join(dir, "profiles.yaml");
    copyFileSync("config/profiles.example.yaml", configFile);
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const store = new Store(":memory:");
    const files = new FrontPageFiles(join(dir, "fp"));
    const block = { ...configStore.current.config.front_page!, enabled: true };
    const source = block.sources[0]!.id;
    files.writeOutput(DAY, outputOf(source, [1]));
    files.writeOnePage(DAY, {
      day: DAY,
      generatedAt: "g",
      model: "m",
      pool: 1,
      sources: [source],
      missing: [],
      taste: { sampled: 0, of: null, why: "x" },
      splash: [{ source, url: `https://${source}.example.test/1`, text: "t", headline: "TOP" }],
      picks: [],
    });
    const registry = new Registry({
      config: configStore.current.config,
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const builds: string[] = [];
    let busy = false;
    let enabled = true;
    const status: { running: boolean; queued?: boolean; why: null; startedAt: null; current: null; sources: [] } = {
      running: false,
      queued: false,
      why: null,
      startedAt: null,
      current: null,
      sources: [],
    };
    const deps = {
      runner: { status, runAll: async () => ({ started: true }) },
      files,
      store,
      block: () => ({ ...block, enabled }),
      now: () => new Date(`${DAY}T10:00:00Z`),
      openModes: () => ({ bitsin: false }),
    };
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      // Another page: the same machinery, no one page.
      pages: { list: () => [], page: (id) => (id === "localnews" ? (deps as never) : null) },
      frontPage: {
        ...(deps as never as FrontPageDeps),
        onePage: {
          get busy() {
            return busy;
          },
          build: async (why) => (builds.push(why), true),
        },
      },
    });
    await app.ready();
    try {
      const call = (method: "GET" | "POST", url: string) => app.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}` } });
      const body = (await call("GET", "/api/front")).json() as { onePage: { splash: { headline: string; fresh: boolean | null }[]; making: boolean } };
      expect(body.onePage.splash).toEqual([expect.objectContaining({ headline: "TOP", fresh: null })]);
      expect(body.onePage.making).toBe(false);
      expect((await call("POST", "/api/front/one-page")).statusCode).toBe(202);
      expect(builds).toEqual(["refresh"]);
      busy = true;
      expect((await call("POST", "/api/front/one-page")).json()).toMatchObject({ error: "busy" });
      busy = false;
      status.running = true;
      expect((await call("POST", "/api/front/one-page")).statusCode).toBe(409);
      status.running = false;
      status.queued = true;
      expect((await call("POST", "/api/front/one-page")).statusCode).toBe(409);
      status.queued = false;
      enabled = false;
      expect((await call("POST", "/api/front/one-page")).json()).toMatchObject({ error: "not_enabled" });
      enabled = true;
      expect(builds).toEqual(["refresh"]);
      // The front page's alone: another page answers 404, and its body has no onePage.
      expect((await call("POST", "/api/pages/localnews/one-page")).statusCode).toBe(404);
      expect("onePage" in (await call("GET", "/api/pages/localnews")).json()).toBe(false);
    } finally {
      await app.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
