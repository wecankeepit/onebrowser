/**
 * Card PA1 (27 December 2026): the AI that sorts the pages' stories can't be used: one failing thing in plain words, said once, the page's own line, no further call, and a Refresh that goes
 * on from what was read. No site is opened and no model asked: the capture is made up, and the editor's own `fetch` is a stand-in that answers as Google did.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerPagesRoutes } from "../src/api/front-page.ts";
import { parseConfig, type ResolvedConfig } from "../src/config/load.ts";
import { Failing } from "../src/failing/index.ts";
import { plainWhy } from "../src/failing/names.ts";
import type { CaptureOutcome } from "../src/front-page/capture.ts";
import type { Capture } from "../src/front-page/files.ts";
import { callGemini, organise } from "../src/front-page/model.ts";
import { FrontPages } from "../src/front-page/pages.ts";
import { pageSorting, sortingOf, type SortRun } from "../src/front-page/sorting-trouble.ts";
import { accountRefusal } from "../src/model/refusal.ts";
import type { Notification } from "../src/notify/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 5:00 AM in Baltimore, the pages' hour. */
const FIVE = Date.UTC(2026, 11, 26, 10, 0, 0);
const NINE = FIVE + 4 * 60 * MINUTE;
const iso = (ms: number) => new Date(ms).toISOString();
const DEPLETED = "Your prepayment credits are depleted. Please go to AI Studio at https://elsewhere.example.test/pay to manage your project and billing.";
const WHY = "its prepaid credit at Google is used up";
const HELP = "Add credit there, then press Refresh on the page";

type Answer = { status: number; error?: object };
const src = (id: string) => ({ id, label: id.toUpperCase(), profile: id === "bravo" ? "p-bravo" : "anon", url: `https://${id}.example.test/` });
const captureOf = (source: string, day: string): Capture => ({
  source, url: `https://${source}.example.test/`, finalUrl: `https://${source}.example.test/`, title: source, capturedAt: iso(Date.now()), text: `⟦1⟧ A bridge opens in ${source}`,
  links: [{ n: 1, url: `https://${source}.example.test/${day}`, text: `A bridge opens in ${source}` }], bytes: 20, truncated: false, scroll: { steps: 1, settled: true },
});
const SORTED = JSON.stringify({ articles: [{ n: 1, line: "" }], drudge: { splash: [{ n: 1, headline: "BRIDGE OPENS" }], rows: [], singles: [] }, narrative: { paragraphs: [] } });
const google = (answer: Answer): typeof fetch => async () =>
  new Response(JSON.stringify(answer.status === 200 ? { candidates: [{ content: { parts: [{ text: SORTED }] }, finishReason: "STOP" }] } : { error: answer.error ?? { message: "The model is overloaded." } }), { status: answer.status });

let root: string;
const stores: Store[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pa1-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIVE);
});
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  rmSync(root, { recursive: true, force: true });
});

function machine() {
  const front = { enabled: true, hour: 5, timezone: "America/New_York", model: "gemini-2.5-flash", api_key: "env:GEMINI_API_KEY", thinking_budget: 1024, max_input_bytes: 300_000, background_bytes: 60_000, retention_days: 7, archive_days: 365, redact: [], sources: ["alpha", "bravo", "charlie", "delta"].map(src) };
  const config = { ...parseConfig(yaml(baseConfig())), front_page: front, pages: [{ id: "localnews", path: "/localnews", label: "Local news", sources: [src("echo"), src("foxtrot")] }] } as unknown as ResolvedConfig;
  const store = new Store(":memory:");
  stores.push(store);
  const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Notification[] = [];
  vi.spyOn(registry, "notify").mockImplementation(async (_profile, notification) => (sent.push(notification), "sent"));
  const failing = new Failing({ registry, config: () => config, mine: () => true, startedAt: FIVE - 5 * DAY });
  registry.failing = failing;
  const state = { answer: (_label: string): Answer => ({ status: 200 }), site: (_id: string): CaptureOutcome | null => null, elsewhere: new Set<string>(), key: true };
  const opened: string[] = [];
  const asked: string[] = [];
  const onePages: string[] = [];
  const pages = new FrontPages({
    registry, root, config: () => config, writer: async () => ({ off: "a test" }), record: (e) => registry.record(e),
    secrets: { resolve: async () => { if (!state.key) throw new Error("no such name"); return "zz-key"; } },
    identityBlocked: (profile) => state.elsewhere.has(profile),
    makeOnePage: (async (input: { day: string }) => { onePages.push(input.day); throw new Error("a test"); }) as never,
    capture: (async (deps: { files: { writeCapture: (day: string, capture: Capture) => void } }, _block: unknown, source: { id: string }, day: string) => {
      opened.push(source.id);
      vi.setSystemTime(Date.now() + 10_000);
      const other = state.site(source.id);
      if (other) return other;
      const capture = captureOf(source.id, day);
      deps.files.writeCapture(day, capture);
      return { state: "ok", reason: null, capture, woke: false };
    }) as never,
    organise: (async (input: Parameters<typeof organise>[0]) => {
      asked.push(input.label);
      return organise({ ...input, fetch: google(state.answer(input.label)), retryWaitMs: 0 });
    }) as never,
  });
  type Handler = (request: unknown, reply: unknown) => unknown;
  const routes = new Map<string, Handler>();
  const add = (method: string) => (path: string, handler: Handler) => routes.set(`${method} ${path}`, handler);
  registerPagesRoutes({ get: add("GET"), post: add("POST"), put: add("PUT") } as never, { list: () => [], page: (id) => pages.page(id)?.deps ?? null });
  return {
    store, registry, failing, sent, state, opened, asked, onePages, pages,
    dropKey: () => {
      delete (config.front_page as { api_key?: string }).api_key;
    },
    run: async (at: number, why: "schedule" | "refresh" = "schedule", page?: string) => {
      vi.setSystemTime(at);
      for (const id of page ? [page] : ["front", "localnews"]) await pages.page(id)!.runner.runAll(why);
    },
    tick: async (at: number) => {
      vi.setSystemTime(at);
      await failing.tick(at);
    },
    shown: async (page = "front") => {
      let body: any;
      const reply = { code: () => reply, send: (b: unknown) => ((body = b), reply), header: () => reply };
      await routes.get("GET /api/pages/:page")!({ params: { page }, query: {}, headers: {}, url: `/api/pages/${page}` }, reply);
      return body as { sorting?: { lines: string[]; link: { url: string } | null }; sources: { id: string; reason: string | null; state: string; plain?: { links: { text: string; fresh: boolean | null }[] } }[] };
    },
    lines: () => failing.items.map((item) => `${item.label}: ${item.why}`),
    events: (type: string) => store.recentEvents(500).filter((e) => e.type === type).map((e) => e.msg),
  };
}

describe("a run whose model has no credit left", () => {
  it("is over once the settings name no key: no line, nothing at the top, no blame on the sources", async () => {
    const m = machine();
    m.state.answer = () => ({ status: 402, error: { message: DEPLETED } });
    await m.run(FIVE);
    await m.tick(NINE);
    expect(m.lines()).toHaveLength(1);
    expect((await m.shown()).sorting).toBeDefined();
    m.dropKey();
    await m.tick(NINE + 60 * 60_000);
    expect(m.lines()).toEqual([]);
    expect((await m.shown()).sorting).toBeUndefined();
  });

  it("is one failing thing the same morning, said once, with no further call; the next good run ends it", async () => {
    const m = machine();
    await m.run(FIVE - DAY);
    expect((await m.shown()).sorting).toBeUndefined();
    m.asked.length = m.opened.length = 0;
    m.state.answer = () => ({ status: 402, error: { message: DEPLETED } });
    await m.run(FIVE);
    // Every site was read once; the model was asked once by each page's run.
    expect(m.opened).toEqual(["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]);
    expect(m.asked).toEqual(["ALPHA", "ECHO"]);
    expect(m.lines()).toEqual([`The front page's AI: ${WHY}; no stories were sorted on 26 December. ${HELP}`]);
    expect(m.failing.items[0]).toMatchObject({ kind: "page-model", name: "front_page", said_at: null });
    for (const id of ["alpha", "delta", "foxtrot"]) expect(m.store.latestFrontPageRun(id, "2026-12-26")).toMatchObject({ state: "failed", reason: expect.stringContaining("HTTP 402") });
    expect(m.events("front_page.failed")).toHaveLength(2);
    expect(m.events("front_page.not_sorted").sort()).toEqual([
      "front: the model's key or its account can't be used, so 3 more sources were read and not sorted, with no further call; a Refresh goes on from what was read",
      "localnews: the model's key or its account can't be used, so 1 more source was read and not sorted, with no further call; a Refresh goes on from what was read",
    ]);
    // At nine, the same morning, once.
    await m.tick(FIVE + 60 * MINUTE);
    expect(m.sent).toEqual([]);
    await m.tick(NINE);
    expect(m.sent).toMatchObject([{ title: "1 thing stopped working", body: `The front page's AI: ${WHY}; no stories were sorted on 26 December. ${HELP}.` }]);
    // The next mornings: not again, and no source is blamed, on the fourth day either.
    for (let d = 1; d <= 4; d += 1) {
      await m.run(FIVE + d * DAY);
      await m.tick(NINE + d * DAY);
    }
    expect(m.sent).toHaveLength(1);
    expect(m.lines()).toEqual([`The front page's AI: ${WHY}; no stories have been sorted since 26 December. ${HELP}`]);
    expect(m.events("failing.began")).toHaveLength(1);
    m.state.answer = () => ({ status: 200 });
    await m.run(FIVE + 5 * DAY);
    expect(m.failing.items).toEqual([]);
    expect(m.events("failing.over")).toEqual(["The front page's AI: good again"]);
    expect((await m.shown()).sorting).toBeUndefined();
    // Another spell is said again.
    m.state.answer = () => ({ status: 402, error: { message: DEPLETED } });
    await m.run(FIVE + 6 * DAY);
    await m.tick(NINE + 6 * DAY);
    expect(m.sent).toHaveLength(2);
  });

  it("the page says it at its top on both pages, with the provider list's link and none of the model's words", async () => {
    const m = machine();
    await m.run(FIVE - DAY);
    m.state.answer = () => ({ status: 402, error: { message: DEPLETED } });
    await m.run(FIVE);
    for (const page of ["front", "localnews"]) {
      const shown = await m.shown(page);
      expect(shown.sorting).toMatchObject({
        lines: [
          "The AI that sorts these stories can't be used: its prepaid credit at Google is used up.",
          "No stories were sorted on 26 December: a source that was read and not sorted shows its site's own headlines.",
          "Add credit at Google, then press Refresh.",
        ],
        link: { text: "Open Google's page for this key", url: "https://aistudio.google.com/apikey" },
      });
      expect(new Set(shown.sources.map((s) => s.reason))).toEqual(new Set(["not sorted today: the AI that sorts the stories couldn't be used"]));
      expect(JSON.stringify(shown)).not.toContain("elsewhere.example.test");
      // Read, and nobody sorted them: their sites' own headlines, beside yesterday's stories, which the page then leaves out.
      for (const s of shown.sources) expect(s.plain!.links, s.id).toMatchObject([{ text: `A bridge opens in ${s.id}`, fresh: true }]);
    }
    expect(m.pages.page("front")!.publisher.documents().some((doc) => JSON.stringify(doc.data).includes('\\"plain\\"'))).toBe(false);
    // The hosted copy has the one sentence, and it goes with the trouble.
    const meta = () => m.pages.page("front")!.publisher.documents().find((doc) => doc.path === "frontPage/meta")!.data as { sorting?: string };
    expect(meta().sorting).toBe("No stories were sorted on 26 December, so this page shows older ones.");
    m.state.answer = () => ({ status: 200 });
    await m.run(NINE, "refresh");
    expect(meta()).not.toHaveProperty("sorting");
  });

  it("a Refresh after the credit is back sorts what was read and opens no site; the next one begins at the front", async () => {
    const m = machine();
    let calls = 0;
    m.state.answer = () => (++calls <= 1 ? { status: 200 } : { status: 402, error: { message: DEPLETED } });
    await m.run(FIVE, "schedule", "front");
    expect(m.lines()).toEqual([`The front page's AI: ${WHY}; not all stories were sorted on 26 December. ${HELP}`]);
    expect((await m.shown()).sorting!.lines[1]).toBe("Not all stories were sorted on 26 December: a source that was read and not sorted shows its site's own headlines.");
    // Pressed too early: asked once more, nothing opened, nothing forgotten.
    m.asked.length = m.opened.length = 0;
    await m.run(NINE, "refresh", "front");
    expect([m.opened, m.asked]).toEqual([[], ["BRAVO"]]);
    // One of them is another computer's to visit by now; its page is here already.
    m.state.elsewhere.add("p-bravo");
    m.state.answer = () => ({ status: 200 });
    m.asked.length = 0;
    await m.run(NINE + 60 * MINUTE, "refresh", "front");
    expect([m.opened, m.asked]).toEqual([[], ["BRAVO", "CHARLIE", "DELTA"]]);
    for (const id of ["alpha", "bravo", "charlie", "delta"]) expect(m.store.latestFrontPageRun(id, "2026-12-26")?.state).toBe("ok");
    expect(m.failing.items).toEqual([]);
    m.state.elsewhere.clear();
    await m.run(NINE + 120 * MINUTE, "refresh", "front");
    expect(m.opened).toEqual(["alpha", "bravo", "charlie", "delta"]);
  });

  it("met later in the day it is said that day, also after another notice", async () => {
    const m = machine();
    await m.run(FIVE);
    m.store.putLastGood({ kind: "backup", name: "store", identity: null, good_at: iso(FIVE - 9 * DAY), first_at: null, began_at: null, said_at: null });
    m.registry.record({ level: "error", type: "store.backup_failed", msg: "trying again in an hour: the disk is full" });
    await m.tick(NINE);
    expect(m.sent).toHaveLength(1);
    m.state.answer = () => ({ status: 402, error: { message: DEPLETED } });
    await m.run(NINE + 3 * 60 * MINUTE, "refresh");
    await m.tick(NINE + 4 * 60 * MINUTE);
    expect(m.sent.map((n) => n.body)).toEqual([expect.stringContaining("The daily copy"), expect.stringMatching(/^The front page's AI: .*\.$/)]);
  });

  it("a key that isn't here is said the same way, and what was read is kept for it", async () => {
    const m = machine();
    m.state.key = false;
    await m.run(FIVE);
    expect(m.lines()).toEqual(["The front page's AI: its key isn't on this computer; no stories were sorted on 26 December. Put the key on this computer, then press Refresh on the page"]);
    m.state.key = true;
    m.opened.length = 0;
    await m.run(NINE, "refresh");
    expect([m.opened, m.asked.length]).toEqual([[], 6]);
    expect(m.failing.items).toEqual([]);
  });
});

describe("what is not the model's account", () => {
  it("a site that answers 402 or 403 itself is still named, after its three days", async () => {
    const m = machine();
    await m.run(FIVE - DAY);
    m.state.site = (id) => (id === "alpha" ? { state: "failed", reason: "https://alpha.example.test/ answered 402", capture: null, woke: false } : id === "bravo" ? { state: "failed", reason: "https://bravo.example.test/ answered 403", capture: null, woke: false } : null);
    for (let d = 0; d < 4; d += 1) await m.run(FIVE + d * DAY);
    m.failing.look();
    expect(m.lines().sort()).toEqual(["ALPHA on the front page: the site refused (402)", "BRAVO on the front page: the site refused (403)"]);
    expect((await m.shown()).sorting).toBeUndefined();
  });

  it("one source's odd error doesn't stop the others, and is put down to the AI, not to the site", async () => {
    const m = machine();
    await m.run(FIVE - DAY);
    for (const [d, answer] of ([{ status: 500 }, { status: 400, error: { message: "Request too large" } }, { status: 429, error: { message: "You exceeded your current quota. Please retry in 34s." } }, { status: 403, error: { message: "flagged by moderation" } }] as Answer[]).entries()) {
      m.asked.length = 0;
      m.state.answer = (label) => (label === "BRAVO" ? answer : { status: 200 });
      await m.run(FIVE + d * DAY);
      expect(m.asked).toHaveLength(6);
      expect((await m.shown()).sorting).toBeUndefined();
      expect((await m.shown()).sources.filter((s) => s.plain).map((s) => s.id)).toEqual(["bravo"]);
    }
    m.failing.look();
    expect(m.lines()).toEqual(["BRAVO on the front page: the AI that sorts it refused (403)"]);
  });

  it("a model out of order for everybody is one thing too, once the run is over; every source is still tried", async () => {
    const m = machine();
    await m.run(FIVE - DAY);
    m.asked.length = 0;
    m.state.answer = () => ({ status: 503 });
    await m.run(FIVE);
    expect(m.asked).toHaveLength(6);
    expect(m.failing.look()).toEqual([]);
    await m.tick(FIVE + 120 * MINUTE);
    expect(m.lines()).toEqual(["The front page's AI: it was out of order at Google (503); no stories were sorted on 26 December"]);
    expect((await m.shown()).sorting).toMatchObject({ link: null });
  });
});

describe("the words an error is read by", () => {
  const said = (status: number, words = "") => accountRefusal(`the model answered HTTP ${status}${words ? `: ${words}` : ""}`);

  it("the account or the key, and nothing else", () => {
    expect([said(402), said(401), said(403, "Your API key was reported as leaked."), said(400, "API key not valid. Please pass a valid API key."), said(400, "API Key not found. Please pass a valid API key."), said(429, "Your prepayment credits are depleted."), said(429, "Your project has exceeded its monthly spending cap.")]).toEqual(["credit", "key", "key", "key", "key", "credit", "limit"]);
    expect([said(500), said(503, "credits"), said(429), said(429, "You exceeded your current quota, please check your plan and billing details. Please retry in 34s."), said(403), said(403, "flagged by moderation"), said(400, "schema"), said(404)]).toEqual(Array(8).fill(null));
    expect(accountRefusal("https://alpha.example.test/ answered 402")).toBeNull();
  });

  it("a 429 whose body names the day's quota says so, though its first words are a minute's", async () => {
    const quota = (id: string) => ({ message: `You exceeded your current quota, please check your plan and billing details. ${"More. ".repeat(60)}`, details: [{ violations: [{ quotaId: id }] }] });
    const call = (id: string) => callGemini({ apiKey: "zz", model: "m", thinkingBudget: 0, system: "s", user: "u", fetch: google({ status: 429, error: quota(id) }) }).catch((error: Error) => accountRefusal(error.message));
    expect(await call("GenerateRequestsPerDayPerProjectPerModel-FreeTier")).toBe("limit");
    expect(await call("GenerateRequestsPerMinutePerProjectPerModel-FreeTier")).toBeNull();
  });

  it("the reason of a source never says that the site refused where the AI did", () => {
    expect(plainWhy("model: the model answered HTTP 402: Your prepayment credits are depleted.")).toBe("the AI that sorts it refused (402)");
    expect(plainWhy("model: the model answered HTTP 503")).toBe("the AI that sorts it was out of order (503)");
    expect(plainWhy("model: the model's answer was not JSON")).toBe("the AI that sorts it gave no usable answer");
  });

  it("sorted by another machine since, it is over; one source read there for this one is not enough", () => {
    const run = (at: number, state: string, reason: string | null): SortRun => ({ at: iso(at), day: iso(at).slice(0, 10), state, reason });
    const bad = run(FIVE, "failed", "model: the model answered HTTP 402");
    expect(sortingOf([[run(NINE, "ok", `made on linuxbox at ${iso(NINE)}`), bad]], NINE).trouble).toMatchObject({ kind: "credit", why: "its credit at Google is used up" });
    expect(sortingOf([[run(NINE, "skipped", `ran on linuxbox: ok at ${iso(NINE)}`), bad]], NINE).trouble).toBeNull();
    expect(sortingOf([[bad]], NINE, iso(NINE)).trouble).toBeNull();
    expect(pageSorting(sortingOf([[run(FIVE, "failed", "model: the model answered HTTP 401")]], NINE).trouble!).link?.url).toBe("https://aistudio.google.com/apikey");
  });
});
