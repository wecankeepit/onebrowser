/**
 * M30 (e): the front page's routes and the page itself. The routes run in
 * Fastify through `inject`, behind the real token hook; the page runs in jsdom
 * against a stubbed fetch. Nothing reads a site or calls a model.
 */
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { frontSource, inOrder, type FrontSource } from "../src/api/front-page.ts";
import { FrontPageFiles, type Capture, type Output } from "../src/front-page/files.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import type { RunStatus } from "../src/front-page/runner.ts";
import { TEST_QUIET_FILE } from "./helpers.ts";
import { SecretResolver } from "../src/secrets/index.ts";

const capture = (day: string, links = [1, 2, 3]): Capture => ({
  source: "nytimes",
  url: "https://www.nytimes.com/",
  finalUrl: "https://www.nytimes.com/",
  title: "NYT",
  capturedAt: `${day}T09:03:00.000Z`,
  text: "…",
  links: links.map((n) => ({ n, url: `https://www.nytimes.com/${day}/story-${n}.html`, text: `Story ${n} as the page wrote it` })),
  bytes: 1,
  truncated: false,
  scroll: { steps: 1, settled: true },
});
const output = (): Output => ({
  source: "nytimes",
  model: "gemini-2.5-flash",
  thinkingBudget: 1024,
  generatedAt: "x",
  narrative: {
    paragraphs: [[{ text: "The Times leads with " }, { n: 1, text: "the first story" }, { text: " and " }, { n: 9, text: "one it lacks" }, { text: "." }]],
  },
  articles: [
    { n: 2, line: "The second story, in a sentence." },
    { n: 9, line: "A number the capture never had." },
    { n: 1, line: "The first story, in a sentence." },
  ],
  drudge: {
    splash: [{ n: 1, headline: "COUNCIL VOTES" }],
    rows: [[{ n: 2, headline: "Harbour Back" }, { n: 3, headline: "Comet Seen" }]],
    singles: [{ n: 3, headline: "comet seen again", rank: "lower" }],
  },
});
const run = (state: string, reason: string | null = null) =>
  ({ id: 1, source: "nytimes", day: "2026-10-04", started_at: "", finished_at: "", state, reason, woke: false }) as never;

describe("the sources' order", () => {
  it("is the owner's seeded order in a fresh store, and replaced whole when saved", () => {
    const store = new Store(":memory:");
    expect(store.frontPageOrder()).toEqual(["baltimorebanner", "washingtonpost", "nytimes", "theatlantic", "newyorker", "theverge", "wired"]);
    store.setFrontPageOrder(["wired", "nytimes"]);
    expect(store.frontPageOrder()).toEqual(["wired", "nytimes"]);
    store.close();
  });

  it("puts the named sources first, in their order, and the rest after in the block's, ignoring names the block lacks", () => {
    const sources = ["a", "b", "c", "d"].map((id) => ({ id }));
    expect(inOrder(sources, ["c", "gone", "a"]).map((s) => s.id)).toEqual(["c", "a", "b", "d"]);
    expect(inOrder(sources, []).map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("one source, as the page gets it", () => {
  it("is ok today, every address looked up in the capture, a number it lacks dropped", () => {
    const out = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), {
      day: "2026-10-04",
      output: output(),
      capture: capture("2026-10-04"),
    });
    expect(out).toMatchObject({ state: "ok", reason: null, stale: false, outputDay: "2026-10-04", readAt: "2026-10-04T09:03:00.000Z" });
    expect(out.articles.map((a) => a.n)).toEqual([2, 1]);
    expect(out.articles[0]).toEqual({
      n: 2,
      line: "The second story, in a sentence.",
      url: "https://www.nytimes.com/2026-10-04/story-2.html",
      text: "Story 2 as the page wrote it",
      // No previous capture was given, so nothing can be called new or old.
      fresh: null,
    });
    expect(out.drudge.splash[0]!.url).toBe("https://www.nytimes.com/2026-10-04/story-1.html");
    expect(out.drudge.rows[0]!.map((r) => r.n)).toEqual([2, 3]);
    expect(out.drudge.singles[0]).toMatchObject({ n: 3, rank: "lower" });
  });

  it("reads an archived output's own links when its capture is gone", () => {
    const out = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), {
      day: "2026-10-04",
      output: { ...output(), links: capture("2026-10-04").links },
      capture: null,
    });
    expect(out.articles.map((a) => a.url)).toEqual(["https://www.nytimes.com/2026-10-04/story-2.html", "https://www.nytimes.com/2026-10-04/story-1.html"]);
  });

  it("says why it was not read today, and shows yesterday's page, dated, with yesterday's addresses", () => {
    const out = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("walled", "a captcha on nytimes.com"), {
      day: "2026-10-03",
      output: output(),
      capture: capture("2026-10-03"),
    });
    expect(out).toMatchObject({ state: "walled", reason: "a captcha on nytimes.com", stale: true, outputDay: "2026-10-03" });
    expect(out.articles[0]!.url).toBe("https://www.nytimes.com/2026-10-03/story-2.html");
  });

  it("gives the narrative its addresses from the capture, leaves a number it lacks as words, and counts what it wove", () => {
    const out = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), { day: "2026-10-04", output: output(), capture: capture("2026-10-04") });
    expect(out.narrative).toEqual([
      [
        { text: "The Times leads with " },
        { n: 1, url: "https://www.nytimes.com/2026-10-04/story-1.html", text: "the first story", fresh: null },
        { text: " and " },
        { text: "one it lacks" },
        { text: "." },
      ],
    ]);
    expect(out.woven).toBe(1);
    const older = { ...output() };
    delete older.narrative;
    expect(frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), { day: "2026-10-04", output: older, capture: capture("2026-10-04") })).toMatchObject({ narrative: [], woven: 0 });
  });

  it("lets the page send a source's links through /via, except a Google surface's, which stay direct (M35)", () => {
    const latest = { day: "2026-10-04", output: output(), capture: capture("2026-10-04") };
    expect(frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), latest).throughVia).toBe(true);
    expect(frontSource({ id: "youtube", label: "YouTube", google_surface: "youtube" }, "2026-10-04", run("ok"), latest).throughVia).toBe(false);
  });

  it("marks every linked entry, in all three formats, fresh against the previous capture, or null with none", () => {
    const yesterday = capture("2026-10-04");
    yesterday.links = [1, 3].map((n) => ({ n, url: `https://www.nytimes.com/2026-10-04/story-${n}.html`, text: "x" }));
    const latest = { day: "2026-10-04", output: output(), capture: capture("2026-10-04") };
    const out = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), latest, new Set(yesterday.links.map((l) => l.url)));
    expect(out.articles.map((a) => [a.n, a.fresh])).toEqual([[2, true], [1, false]]);
    expect(out.drudge.splash.map((d) => [d.n, d.fresh])).toEqual([[1, false]]);
    expect(out.drudge.rows[0]!.map((d) => [d.n, d.fresh])).toEqual([[2, true], [3, false]]);
    expect(out.narrative[0]!.filter((s) => "n" in s).map((s) => ("fresh" in s ? s.fresh : "?"))).toEqual([false]);
    const none = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), latest, null);
    expect(none.articles.every((a) => a.fresh === null)).toBe(true);
    expect(none.newSinceYesterday).toBeNull();
  });

  it("counts its stories, and the ones whose address the previous capture did not have", () => {
    const yesterday = capture("2026-10-04");
    // Yesterday linked story-1 and story-3 under today's addresses; story-2 is new.
    yesterday.links = [1, 3].map((n) => ({ n, url: `https://www.nytimes.com/2026-10-04/story-${n}.html`, text: "x" }));
    const out = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), { day: "2026-10-04", output: output(), capture: capture("2026-10-04") }, new Set(yesterday.links.map((l) => l.url)));
    expect(out).toMatchObject({ stories: 2, newSinceYesterday: 1 });
    const first = frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("ok"), { day: "2026-10-04", output: output(), capture: capture("2026-10-04") }, null);
    expect(first).toMatchObject({ stories: 2, newSinceYesterday: null });
  });

  it("is not_read before anything was attempted today, running while it is, and empty when nothing was ever read", () => {
    expect(frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", null, null)).toMatchObject({
      state: "not_read",
      reason: "not read yet today",
      outputDay: null,
      articles: [],
    });
    expect(frontSource({ id: "nytimes", label: "NYT" }, "2026-10-04", run("running"), null).state).toBe("running");
  });
});

const TOKEN = "test-token-exampleccccccccccccccccc";

describe("the routes", () => {
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let block: FrontPageConfig | null;
  let status: RunStatus;
  const runs: string[] = [];
  let store: Store;
  let filesRef: FrontPageFiles;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "front-routes-"));
    const configFile = join(dir, "profiles.yaml");
    copyFileSync("config/profiles.example.yaml", configFile);
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    const files = new FrontPageFiles(join(dir, "front-page"));
    filesRef = files;
    files.writeCapture("2026-10-04", capture("2026-10-04"));
    files.writeOutput("2026-10-04", output());
    store.finishFrontPageRun(store.startFrontPageRun("nytimes", "2026-10-04", "x", "gemini-2.5-flash"), {
      state: "ok",
      finished_at: "y",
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
    block = { ...configStore.current.config.front_page!, enabled: true };
    status = { running: false, why: null, startedAt: null, current: null, sources: [] };
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      frontPage: {
        runner: {
          get status() {
            return status;
          },
          runAll: async (why, only) => {
            runs.push(only ? `${why}:${only}` : why);
            return { started: true };
          },
        },
        files,
        store,
        block: () => block,
        now: () => new Date("2026-10-04T10:00:00Z"),
        // A stand-in for worker one's bitsin predicate: offered to whoever this header names.
        openModes: (request) => ({ bitsin: request.headers["x-test-bitsin"] === "offered" }),
      },
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (method: "GET" | "POST", url: string, token: string | null = TOKEN) =>
    app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {} });

  it("wants the token, like every other /api route", async () => {
    expect((await call("GET", "/api/front", null)).statusCode).toBe(401);
    expect((await call("POST", "/api/front/refresh", null)).statusCode).toBe(401);
  });

  it("answers the page: today, every source in the block's order, read or not", async () => {
    const response = await call("GET", "/api/front");
    expect(response.statusCode).toBe(200);
    const body = response.json() as { day: string; enabled: boolean; sources: FrontSource[] };
    expect(body.day).toBe("2026-10-04");
    // In the owner's order (migration 026's seed), not the block's.
    expect(body.sources.map((s) => s.id)).toEqual(["baltimorebanner", "washingtonpost", "nytimes", "theatlantic", "newyorker", "theverge", "wired"]);
    const nytimes = body.sources.find((s) => s.id === "nytimes")!;
    expect(nytimes).toMatchObject({ state: "ok", label: "The New York Times" });
    expect(nytimes.articles[0]!.url).toBe("https://www.nytimes.com/2026-10-04/story-2.html");
    expect(body.sources.find((s) => s.id === "theverge")).toMatchObject({ state: "not_read", articles: [], stories: 0, newSinceYesterday: null });
    // No capture before today's for nytimes, so nothing to call new.
    expect(nytimes).toMatchObject({ stories: 2, newSinceYesterday: null });
  });

  it("keeps the owner's order for the sources: the seeded default, a new one saved whole, a bad one refused", async () => {
    expect((await call("GET", "/api/front/order")).json()).toEqual({
      order: ["baltimorebanner", "washingtonpost", "nytimes", "theatlantic", "newyorker", "theverge", "wired"],
    });
    const put = (order: unknown) =>
      app.inject({ method: "PUT", url: "/api/front/order", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, payload: { order } });
    // Two named; the rest keep their places after them, in the block's order.
    const saved = await put(["wired", "nytimes"]);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().order).toEqual(["wired", "nytimes", "theverge", "theatlantic", "washingtonpost", "newyorker", "baltimorebanner"]);
    expect(((await call("GET", "/api/front")).json() as { sources: { id: string }[] }).sources.slice(0, 2).map((s) => s.id)).toEqual(["wired", "nytimes"]);
    for (const bad of [["wired", "wired"], ["nosuch"], "wired", [3]]) {
      expect((await put(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await app.inject({ method: "PUT", url: "/api/front/order", payload: { order: [] } })).statusCode).toBe(401);
    await put(["baltimorebanner", "washingtonpost", "nytimes", "theatlantic", "newyorker", "theverge", "wired"]);
  });

  it("starts a run on Refresh, refuses one while a run is going, and refuses when the block is off", async () => {
    expect((await call("POST", "/api/front/refresh")).statusCode).toBe(202);
    expect(runs).toEqual(["refresh"]);
    status = { ...status, running: true };
    expect((await call("POST", "/api/front/refresh")).json()).toMatchObject({ error: "busy" });
    status = { ...status, running: false };
    block = { ...block!, enabled: false };
    const off = await call("POST", "/api/front/refresh");
    expect(off.statusCode).toBe(409);
    expect(off.json()).toMatchObject({ error: "not_enabled" });
    expect(runs).toEqual(["refresh"]);
    block = { ...block!, enabled: true };
  });

  it("re-reads one named source, and refuses a name the block does not have", async () => {
    const one = await app.inject({
      method: "POST",
      url: "/api/front/refresh",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      payload: { source: "wired" },
    });
    expect(one.statusCode).toBe(202);
    expect(one.json()).toEqual({ started: true, source: "wired" });
    expect(runs.at(-1)).toBe("refresh:wired");
    const bad = await app.inject({
      method: "POST",
      url: "/api/front/refresh",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      payload: { source: "nosuch" },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/must be one of nytimes, theverge/);
  });

  it("says what is new from the archive's index, after the earlier capture itself is gone", async () => {
    // The day before, indexed only: no capture file for it exists in this test.
    store.indexFrontPageCapture("2026-10-03", "nytimes", [{ n: 1, url: "https://www.nytimes.com/2026-10-04/story-1.html" }], "2026-10-03T09:00:00.000Z");
    const body = (await call("GET", "/api/front")).json() as { sources: FrontSource[] };
    const nytimes = body.sources.find((s) => s.id === "nytimes")!;
    expect(nytimes.newSinceYesterday).toBe(1);
    expect(nytimes.articles.map((a) => [a.n, a.fresh])).toEqual([[2, true], [1, false]]);
  });

  /** M31: the archive's day view and calendar. */
  it("opens an earlier day read-only, and refuses a bad or future day", async () => {
    filesRef.writeOutput("2026-10-03", { ...output(), links: capture("2026-10-03").links });
    const day = (await call("GET", "/api/front?day=2026-10-03")).json() as { day: string; today: string; readOnly: boolean; sources: FrontSource[] };
    expect(day).toMatchObject({ day: "2026-10-03", today: "2026-10-04", readOnly: true });
    const nytimes = day.sources.find((s) => s.id === "nytimes")!;
    // The day's own output and its own links — no capture of the 3rd exists here.
    expect(nytimes.outputDay).toBe("2026-10-03");
    expect(nytimes.articles[0]!.url).toBe("https://www.nytimes.com/2026-10-03/story-2.html");
    expect((await call("GET", "/api/front")).json()).toMatchObject({ day: "2026-10-04", readOnly: false });
    expect((await call("GET", "/api/front?day=2026-13-99x")).statusCode).toBe(400);
    expect((await call("GET", "/api/front?day=2026-10-05")).statusCode).toBe(400);
  });

  it("answers the calendar: each day's stories, and how many were new against the read before", async () => {
    const response = await call("GET", "/api/front/calendar");
    expect(response.statusCode).toBe(200);
    const body = response.json() as { from: string; to: string; today: string; days: { day: string; stories: number; new: number }[] };
    expect(body).toMatchObject({ to: "2026-10-04", today: "2026-10-04" });
    expect(body.from < "2025-10-05").toBe(true);
    const fourth = body.days.find((d) => d.day === "2026-10-04")!;
    const third = body.days.find((d) => d.day === "2026-10-03")!;
    expect(third).toEqual({ day: "2026-10-03", stories: 2, new: 0 });
    // The 4th against the 3rd's index (story-1 of the 4th's addresses): story-2 new.
    expect(fourth).toMatchObject({ stories: 2, new: 1 });
    expect((await call("GET", "/api/front/calendar?from=nope")).statusCode).toBe(400);
  });

  /** M38: the optional open modes, per request, from the bitsin predicate. */
  it("offers bitsin only to a request the predicate admits, and says so on every answer", async () => {
    expect((await call("GET", "/api/front")).json()).toMatchObject({ openModes: { bitsin: false } });
    const admitted = await app.inject({ method: "GET", url: "/api/front", headers: { authorization: `Bearer ${TOKEN}`, "x-test-bitsin": "offered" } });
    expect(admitted.json()).toMatchObject({ openModes: { bitsin: true } });
    // A day view is asked the same question.
    const day = await app.inject({ method: "GET", url: "/api/front?day=2026-10-03", headers: { authorization: `Bearer ${TOKEN}`, "x-test-bitsin": "offered" } });
    expect(day.json()).toMatchObject({ readOnly: true, openModes: { bitsin: true } });
  });

  /** M31: "New compared to". */
  it("compares with yesterday by default, a chosen date when asked, and refuses anything else", async () => {
    const plain = (await call("GET", "/api/front")).json() as { reference: unknown; nextRunAt: string };
    expect(plain.reference).toEqual({ kind: "yesterday" });
    // now() is 10:00 UTC on the 4th, 06:00 in New York: the picked date would last until tomorrow's 05:00.
    expect(plain.nextRunAt).toBe("2026-10-05T09:00:00.000Z");
    const dated = (await call("GET", "/api/front?compare=2026-10-03")).json() as { reference: unknown; sources: FrontSource[] };
    expect(dated.reference).toEqual({ kind: "date", day: "2026-10-03" });
    // The 3rd's index holds story-1 of the 4th's addresses: story-2 is new against it.
    expect(dated.sources.find((s) => s.id === "nytimes")!.newSinceYesterday).toBe(1);
    for (const bad of ["tomorrow", "2026-10-04", "2026-10-09"]) {
      expect((await call("GET", `/api/front?compare=${bad}`)).statusCode, bad).toBe(400);
    }
  });

  it("compares with this device's last visit, from first sightings, and records a visit only for today's page", async () => {
    const device = "phone-test-0001";
    // The device's earlier visit, at 08:00 on the 4th.
    store.recordFrontPageLoad(device, "2026-10-04T08:00:00.000Z");
    // story-2 first seen after that visit; story-1 seen days before.
    store.indexFrontPageCapture("2026-10-02", "nytimes", [{ n: 1, url: "https://www.nytimes.com/2026-10-04/story-1.html" }], "2026-10-02T09:00:00.000Z");
    store.indexFrontPageCapture("2026-10-04", "nytimes", [{ n: 2, url: "https://www.nytimes.com/2026-10-04/story-2.html" }], "2026-10-04T09:30:00.000Z");
    const response = await app.inject({
      method: "GET",
      url: "/api/front?compare=last-visit",
      headers: { authorization: `Bearer ${TOKEN}`, "x-onebrowser-device": device },
    });
    const body = response.json() as { reference: { kind: string; at: string | null }; sources: FrontSource[] };
    // now() is 10:00, two hours after the last load: a new visit, compared with the 08:00 one.
    expect(body.reference).toEqual({ kind: "last-visit", at: "2026-10-04T08:00:00.000Z" });
    const nytimes = body.sources.find((s) => s.id === "nytimes")!;
    expect(nytimes.articles.map((a) => [a.n, a.fresh])).toEqual([[2, true], [1, false]]);
    // A day view reads the comparison but records nothing.
    const before = store.frontPageVisitBefore(device);
    await app.inject({ method: "GET", url: "/api/front?day=2026-10-03", headers: { authorization: `Bearer ${TOKEN}`, "x-onebrowser-device": device } });
    expect(store.frontPageVisitBefore(device)).toBe(before);
    // A device with no earlier visit has nothing to compare with.
    const first = (await app.inject({ method: "GET", url: "/api/front?compare=last-visit", headers: { authorization: `Bearer ${TOKEN}`, "x-onebrowser-device": "desk-test-0002" } })).json() as { reference: unknown; sources: FrontSource[] };
    expect(first.reference).toEqual({ kind: "last-visit", at: null });
    expect(first.sources.find((s) => s.id === "nytimes")!.newSinceYesterday).toBeNull();
    // A header that is not an opaque id is ignored, not stored.
    await app.inject({ method: "GET", url: "/api/front", headers: { authorization: `Bearer ${TOKEN}`, "x-onebrowser-device": "<script>" } });
    expect(store.frontPageVisitBefore("<script>")).toBeNull();
  });

  /** 6 October 2026: "N new over the past 24 hours" — each source says when its reference was. */
  it("says when each source's reference was: the compared read's time, or the visit's", async () => {
    // A read of nytimes on 30 September, as the index saw it; no capture is kept for that day.
    store.indexFrontPageCapture("2026-09-30", "nytimes", [{ n: 1, url: "https://www.nytimes.com/2026-09-30/story-9.html" }], "2026-09-30T09:05:00.000Z");
    const yesterday = (await call("GET", "/api/front")).json() as { sources: FrontSource[] };
    const nyt = yesterday.sources.find((s) => s.id === "nytimes")!;
    expect(nyt.readAt).toBe("2026-10-04T09:03:00.000Z");
    // The latest earlier day with an index is the reference; its time is its latest first sighting.
    expect(nyt.referenceAt).toBe(store.frontPageReadAt("nytimes", store.frontPageIndexedBefore("nytimes", "2026-10-04")!));
    expect(nyt.referenceAt).not.toBeNull();
    const dated = (await call("GET", "/api/front?compare=2026-09-30")).json() as { sources: FrontSource[] };
    expect(dated.sources.find((s) => s.id === "nytimes")!.referenceAt).toBe("2026-09-30T09:05:00.000Z");
    // A source with nothing to compare with has no reference time.
    expect(dated.sources.find((s) => s.id === "wired")!.referenceAt).toBeNull();
    const device = "phone-span-0001";
    store.recordFrontPageLoad(device, "2026-10-04T06:00:00.000Z");
    const visited = (await app.inject({ method: "GET", url: "/api/front?compare=last-visit", headers: { authorization: `Bearer ${TOKEN}`, "x-onebrowser-device": device } })).json() as { sources: FrontSource[] };
    expect(visited.sources.find((s) => s.id === "nytimes")!.referenceAt).toBe("2026-10-04T06:00:00.000Z");
  });

  it("reports progress on /status, and is 404 without a block", async () => {
    status = { running: true, why: "refresh", startedAt: "t", current: "theverge", sources: [{ id: "nytimes", state: "ok" }, { id: "theverge", state: "running" }] };
    expect((await call("GET", "/api/front/status")).json()).toMatchObject({ running: true, current: "theverge" });
    status = { running: false, why: null, startedAt: null, current: null, sources: [] };
    const saved = block;
    block = null;
    expect((await call("GET", "/api/front")).statusCode).toBe(404);
    block = saved;
  });
});

/* ---------- the page ---------- */

const HTML = readFileSync("src/ui/front.html", "utf8");
const APP = readFileSync("src/ui/front.js", "utf8");
const HOSTED_HTML = readFileSync("hosting/index.html", "utf8");
let dom: JSDOM;
const asked: { path: string; method: string }[] = [];
const orderPuts: string[][] = [];
const sorterPosts: unknown[] = [];
const devices: string[] = [];
let orderOffline = false;

const linked = (n: number, extra: Record<string, unknown>) => ({ n, url: `https://www.example.test/story-${n}`, text: `Story ${n}`, ...extra });
function sourceOf(over: Partial<FrontSource> = {}): FrontSource {
  return {
    id: "example",
    label: "The Daily Example",
    state: "ok",
    reason: null,
    readAt: "2026-10-04T09:03:00.000Z",
    outputDay: "2026-10-04",
    stale: false,
    stories: 2,
    storyLinks: null,
    referenceAt: null,
    newSinceYesterday: 1,
    woven: 2,
    // Direct, so the layout cases read the publisher's own addresses; the via cases turn it on.
    throughVia: false,
    narrative: [
      [
        { text: "The Daily Example leads with " },
        { n: 1, url: "https://www.example.test/story-1", text: "the council's vote tonight" },
        { text: ", and reports that " },
        { n: 2, url: "https://www.example.test/story-2", text: "the harbour reopens" },
        { text: "." },
      ],
    ] as never,
    articles: [linked(1, { line: "The council votes tonight." }) as never, linked(2, { line: "The harbour reopens." }) as never],
    drudge: {
      splash: [linked(1, { headline: "COUNCIL SHOWDOWN" }) as never],
      rows: [[linked(2, { headline: "Harbour Back" }) as never, linked(3, { headline: "Comet Seen" }) as never]],
      singles: [linked(4, { headline: "quiet streets", rank: "lower" }) as never],
    },
    ...over,
  };
}

/** The stub daemon's next run: ahead of the real clock, which the page's lapse check reads. */
const NEXT_RUN_AT = new Date(Date.now() + 6 * 3_600_000).toISOString();

async function open(
  page: { sources: FrontSource[]; enabled?: boolean; openModes?: { bitsin: boolean }; onePage?: unknown; sorter?: unknown; sorting?: unknown },
  refresh: { status: number; body: unknown } = { status: 202, body: { started: true } },
  storage: Record<string, string> = {},
  /** The hosted mirror's page (M34): its own HTML, and front.js's calls answered through frontPageBackend. */
  hosted = false,
) {
  asked.length = 0;
  dom = new JSDOM(hosted ? HOSTED_HTML : HTML, { url: hosted ? "https://mirror.example.test/" : "http://127.0.0.1:7700/ui/front.html", pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  window.localStorage.setItem("onebrowser.token", "a-token");
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  // The hosted page has no token dialog.
  const dialog = window.document.getElementById("token-dialog") as (HTMLDialogElement & { showModal: () => void; close: () => void }) | null;
  if (dialog) {
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => dialog.removeAttribute("open");
  }
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string, init: { method?: string; body?: string; headers?: Record<string, string> }) => {
      asked.push({ path, method: init?.method ?? "GET" });
      if (init?.headers?.["x-onebrowser-device"]) devices.push(init.headers["x-onebrowser-device"]);
      if (path === "/api/front/sorter") {
        sorterPosts.push(JSON.parse(String(init.body ?? "{}")));
        return { ok: true, status: 202, json: async () => ({}) };
      }
      if (path === "/api/front/refresh") return { ok: refresh.status < 300, status: refresh.status, json: async () => refresh.body };
      if (path === "/api/front/order") {
        orderPuts.push(JSON.parse(String((init as { body?: string }).body ?? "{}")).order);
        if (orderOffline) throw new Error("offline");
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (path === "/api/front/status") return { ok: true, status: 200, json: async () => ({ running: false, sources: [] }) };
      if (path.startsWith("/api/front/calendar")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ from: "2025-09-28", to: "2026-10-04", today: "2026-10-04", days: [{ day: "2026-10-03", stories: 100, new: 10 }, { day: "2026-10-04", stories: 50, new: 40 }] }),
        };
      }
      const askedDay = /day=(\d{4}-\d{2}-\d{2})/.exec(path)?.[1];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          day: askedDay ?? "2026-10-04",
          today: "2026-10-04",
          readOnly: Boolean(askedDay),
          reference: /compare=last-visit/.test(path) ? { kind: "last-visit", at: "2026-10-04T08:00:00.000Z" } : { kind: "yesterday" },
          nextRunAt: NEXT_RUN_AT,
          enabled: page.enabled ?? true,
          running: false,
          ...(page.openModes ? { openModes: page.openModes } : {}),
          ...(page.onePage !== undefined ? { onePage: page.onePage } : {}),
          ...(page.sorter !== undefined ? { sorter: page.sorter } : {}),
          ...(page.sorting !== undefined ? { sorting: page.sorting } : {}),
          sources: page.sources,
        }),
      };
    },
  });
  if (hosted) {
    const fetcher = (window as unknown as { fetch: (path: string, init: unknown) => Promise<unknown> }).fetch;
    (window as unknown as Record<string, unknown>)["frontPageBackend"] = (path: string, method = "GET", body?: unknown) =>
      fetcher(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  window.eval(APP);
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  return window;
}
afterEach(() => dom?.window.close());

describe("the AI that can't sort (card PA1)", () => {
  const sorting = { since: "2026-10-04T09:00:00.000Z", lines: ["The AI can't be used: no credit.", "No stories were sorted.", "Add credit, then press Refresh."], link: { text: "Open the page for this key", url: "https://pay.example.test/key" } };

  it("is said at the top, with the one link, and is gone with the trouble", async () => {
    const at = (await open({ sources: [sourceOf({ state: "failed", stale: true, reason: "not sorted today: the AI that sorts the stories couldn't be used" })], sorting })).document;
    const top = at.getElementById("sorting") as HTMLElement;
    expect(top.hidden).toBe(false);
    expect([...top.querySelectorAll("p")].map((p) => p.textContent)).toEqual([...sorting.lines, "Open the page for this key"]);
    expect(top.querySelector("a")!.getAttribute("href")).toBe("https://pay.example.test/key");
    expect(top.compareDocumentPosition(at.getElementById("sources")!) & 4).toBe(4);
    expect(at.body.textContent).toContain("not sorted today: the AI that sorts the stories couldn't be used");
    expect(at.body.textContent).not.toContain("not read today");
    expect(((await open({ sources: [sourceOf()] })).document.getElementById("sorting") as HTMLElement).hidden).toBe(true);
  });

  it("follows no address that isn't https, and is one line on the hosted copy", async () => {
    const odd = (await open({ sources: [sourceOf()], sorting: { ...sorting, link: { text: "x", url: "javascript:1" } } })).document;
    expect(odd.querySelector("#sorting a")).toBeNull();
    const hosted = (await open({ sources: [sourceOf()], sorting: { lines: ["No stories were sorted."], link: null } }, undefined, {}, true)).document;
    expect(hosted.getElementById("sorting")!.textContent).toBe("No stories were sorted.");
  });
});

describe("the yes for sorting (card NU8)", () => {
  const programs = [{ program: "claude-code", name: "Claude Code", company: "Anthropic", model: "m-1" }, { program: "codex", name: "Codex", company: "OpenAI", model: "m-2" }];
  it("asks once more, naming who sorts and what goes out, and sends nothing after a no; a question the browser hides is said", async () => {
    sorterPosts.length = 0;
    const window = await open({ sources: [sourceOf()], sorter: { state: "ask", programs, others: [], agreed: [], next: null, turns: 9, turns_most: 12 } });
    const questions: string[] = [];
    let answer = false;
    let takes = 80;
    Object.defineProperty(window, "confirm", { configurable: true, value: (q: string) => { questions.push(q); const until = Date.now() + takes; while (Date.now() < until); return answer; } });
    const press = async () => {
      ([...window.document.querySelectorAll("#sorter button")].find((b) => b.textContent === "Yes, sort with Claude Code") as HTMLButtonElement).click();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    };
    const hidden = window.document.getElementById("question-hidden")!;
    await press();
    expect(questions[0]).toMatch(/Let Claude Code sort your stories, on your own plan\?.*goes to Anthropic.*Codex \(OpenAI\) may go on/);
    expect(hidden.hidden).toBe(true);
    takes = 0;
    await press();
    expect(hidden.hidden).toBe(false);
    expect(sorterPosts).toEqual([]);
    answer = true;
    await press();
    expect(sorterPosts).toEqual([{ programs: ["claude-code", "codex"], models: { "claude-code": "m-1", codex: "m-2" } }]);
  });
});

describe("a source nobody sorted (contract program-seats §35)", () => {
  const plain = (count: number, fresh: (n: number) => boolean | null = (n) => n % 2 === 0) => ({
    readAt: "2026-10-04T09:03:00.000Z",
    referenceAt: "2026-10-03T09:03:00.000Z",
    links: Array.from({ length: count }, (_, i) => ({ n: i + 1, url: `https://www.example.test/own-${i + 1}`, text: `Own headline ${i + 1}`, fresh: fresh(i + 1) })),
  });
  const unsorted = (over: Partial<FrontSource> = {}) => sourceOf({ state: "failed", stale: true, outputDay: "2026-10-03", reason: "not sorted today: Claude Code has used up its allowance until Fri 9:00 PM", plain: plain(3), ...over });
  const texts = (at: Document) => [...at.querySelectorAll("#source-example ol.plain a")].map((a) => a.textContent);

  it("shows the site's own headlines in its order, in every format, and not the older sorted stories", async () => {
    for (const format of ["drudge", "articles", "narrative"]) {
      const at = (await open({ sources: [unsorted()] }, undefined, { "onebrowser.front.format": format })).document;
      expect(texts(at), format).toEqual(["Own headline 1", "Own headline 2", "Own headline 3"]);
      expect(at.querySelector("#source-example .unread")!.textContent).toBe("Not sorted yet: these are the site's own headlines, in its order. Last try: Claude Code has used up its allowance until Fri 9:00 PM");
      expect(at.querySelector("#source-example .read")!.textContent).toMatch(/^3 headlines · read .* · 1 new over the past 24 hours$/);
      expect(at.getElementById("sources")!.textContent).not.toMatch(/COUNCIL|council|not read today|Show all/);
    }
  });

  it("puts the site's words in as text and links only http(s) addresses", async () => {
    const odd = plain(2);
    Object.assign(odd.links[0]!, { text: "<img src=x>", url: "javascript:alert(1)" });
    const at = (await open({ sources: [unsorted({ plain: odd })] })).document;
    expect(at.querySelector("#source-example ol.plain img")).toBeNull();
    expect(at.querySelector("#source-example ol.plain li")!.textContent).toBe("<img src=x>");
    expect(texts(at)).toEqual(["Own headline 2"]);
  });

  it("shows the first forty and the rest at a press, also after a redraw", async () => {
    const window = await open({ sources: [unsorted({ plain: plain(52) })] });
    const at = window.document;
    expect(texts(at)).toHaveLength(40);
    const more = at.querySelector("#source-example .plain-more") as HTMLButtonElement;
    expect(more.textContent).toBe("Show all 52");
    more.click();
    expect(texts(at)).toHaveLength(52);
    expect(at.querySelector(".plain-more")).toBeNull();
    expect(at.activeElement!.textContent).toBe("Own headline 41");
    (at.getElementById("format-articles") as HTMLButtonElement).click();
    expect(texts(at)).toHaveLength(52);
  });

  it("New only and folding work as for any other source", async () => {
    const window = await open({ sources: [unsorted({ plain: plain(5) })] }, undefined, { "onebrowser.front.newOnly": "1" });
    const at = window.document;
    expect(texts(at)).toEqual(["Own headline 2", "Own headline 4"]);
    expect(at.querySelector("#source-example .read")!.textContent).toMatch(/^2 new of 5 over the past 24 hours · read /);
    (at.querySelector("#source-example .source-toggle") as HTMLButtonElement).click();
    expect((at.getElementById("body-example") as HTMLElement).hidden).toBe(true);
    const none = (await open({ sources: [unsorted({ plain: plain(5, () => false) })] }, undefined, { "onebrowser.front.newOnly": "1" })).document;
    expect(texts(none)).toEqual([]);
    expect(none.querySelector("#source-example .quiet")!.textContent).toBe("nothing new since the last read");
    const first = (await open({ sources: [unsorted({ plain: plain(2, () => null) })] }, undefined, { "onebrowser.front.newOnly": "1" })).document;
    expect(texts(first)).toHaveLength(2);
    expect(first.querySelector("#source-example .quiet")!.textContent).toBe("no earlier read to compare");
  });

  it("stands below the one page in the Drudge view, which names it as not sorted, and not as not read", async () => {
    const onePage = { day: "2026-10-04", generatedAt: "2026-10-04T09:20:00.000Z", model: "m", pageSize: 4, pool: 9, sources: ["a"], missing: ["example", "c"], taste: { sampled: 0, of: null }, making: false, splash: [{ source: "a", label: "Paper A", url: "https://a.example.test/1", text: "x", headline: "BIG ONE", fresh: true, throughVia: false }], picks: [] };
    const at = (await open({ sources: [sourceOf({ id: "a", label: "Paper A" }), unsorted(), sourceOf({ id: "c", label: "Paper C", state: "failed" })], onePage })).document;
    expect([...at.querySelectorAll("section.source")].map((s) => s.id)).toEqual(["source-one-page", "source-example"]);
    expect([...at.querySelectorAll("#source-one-page p.quiet")].map((p) => p.textContent)).toEqual(["Not in it, not read today: Paper C", "Not in it, not sorted yet: The Daily Example. Its own headlines are below."]);
  });

  it("is offered beside the question about the AI, and at a press asked for without another question; Stop reading ends it", async () => {
    const programs = [{ program: "claude-code", name: "Claude Code", company: "Anthropic", model: "m-1" }];
    const sorter = { state: "ask", programs, others: [], agreed: [], changed: [], plain: false, reads: false, next: null, turns: 9, turns_most: 12 };
    const buttons = (at: Document) => [...at.querySelectorAll("#sorter button")] as HTMLButtonElement[];
    const press = async (window: Awaited<ReturnType<typeof open>>, words: string) => {
      buttons(window.document).find((b) => b.textContent === words)!.click();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    };
    sorterPosts.length = 0;
    let window = await open({ sources: [sourceOf()], sorter });
    expect(buttons(window.document).map((b) => b.textContent)).toEqual(["Yes, sort with Claude Code", "Show the headlines unsorted"]);
    expect(window.document.getElementById("sorter")!.textContent).toContain("No page is read or sent before you say yes.");
    await press(window, "Show the headlines unsorted");
    expect(sorterPosts).toEqual([{ plain: true }]);
    // Where no program is there to ask about, it is offered too.
    window = await open({ sources: [sourceOf()], sorter: { ...sorter, state: "none", programs: [], next: { text: "Install Claude Code." } } });
    expect(buttons(window.document).map((b) => b.textContent)).toEqual(["Show the headlines unsorted"]);
    window = await open({ sources: [unsorted({ state: "skipped", reason: "not sorted today: you asked for the headlines unsorted" })], sorter: { ...sorter, plain: true, reads: true } });
    expect(window.document.querySelector("#source-example .unread")!.textContent).toBe("Not sorted yet: these are the site's own headlines, in its order.");
    expect(window.document.getElementById("sorter")!.textContent).toContain("the pages are read every day and when you press Refresh, and nothing of them goes to an AI.");
    // The question waits behind a press, with the yes in it.
    expect(window.document.querySelector("#sorter details")!.textContent).toContain("Nothing is sent to it before you say yes.");
    expect(buttons(window.document).map((b) => b.textContent)).toEqual(["Stop reading", "Yes, sort with Claude Code"]);
    await press(window, "Stop reading");
    expect(sorterPosts.at(-1)).toEqual({ stop: true });
    // A yes that can't be used just now: read all the same, and said.
    window = await open({ sources: [unsorted()], sorter: { ...sorter, agreed: ["Codex"], reads: true } });
    expect(window.document.getElementById("sorter")!.textContent).toContain("Until then the pages are read and shown unsorted.");
    expect(buttons(window.document).map((b) => b.textContent)).toEqual(["Yes, sort with Claude Code", "Stop sorting"]);
  });
});

/**
 * M38, the seam: with nothing injected, /api/front asks the daemon's own bitsin
 * predicate (worker one's `bitsinOpenFor`), which buildApp registers. On for the
 * token holder when the block and its url are there; off when the url is empty.
 */
describe("the bitsin gate, as /api/front asks it", () => {
  const BITSIN_TOKEN = "front-bitsin-token-exampleccccccccccccc";
  async function appWith(url: string) {
    const dir = mkdtempSync(join(tmpdir(), "front-bitsin-"));
    const configFile = join(dir, "profiles.yaml");
    copyFileSync("config/profiles.example.yaml", configFile);
    appendFileSync(configFile, `\nbitsin:\n  url: env:BITSIN_INGEST_URL\n  secret: env:BITSIN_INGEST_SECRET\n  readers:\n    - reader@example.test\n`);
    const envFile = join(dir, "env");
    writeFileSync(envFile, `BITSIN_INGEST_URL=${url}\nBITSIN_INGEST_SECRET=fixture-secret-not-real\n`, { mode: 0o600 });
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: BITSIN_TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      secrets: new SecretResolver({ envFile }),
      frontPage: {
        runner: { status: { running: false, why: null, startedAt: null, current: null, sources: [] }, runAll: async () => ({ started: true }) } as never,
        files: new FrontPageFiles(join(dir, "front-page")),
        store,
        block: () => ({ ...configStore.current.config.front_page!, enabled: true }),
      },
    });
    await app.ready();
    return { app, close: async () => (await app.close(), store.close(), rmSync(dir, { recursive: true, force: true })) };
  }
  const front = async (app: Awaited<ReturnType<typeof appWith>>["app"]) =>
    (await app.inject({ method: "GET", url: "/api/front", headers: { authorization: `Bearer ${BITSIN_TOKEN}` } })).json() as { openModes: { bitsin: boolean } };

  it("offers bitsin to the token holder when the block's url is set, and not when it is empty", async () => {
    const on = await appWith("https://bitsin.example.test/ingest");
    try {
      expect((await front(on.app)).openModes).toEqual({ bitsin: true });
    } finally {
      await on.close();
    }
    const off = await appWith("");
    try {
      expect((await front(off.app)).openModes).toEqual({ bitsin: false });
    } finally {
      await off.close();
    }
  });
});

/** M36: how a story opens, per device: the reader view through /via (the default), the mirror, or the publisher. */
describe("opening stories", () => {
  const story = (n: number) => `https://www.example.test/story-${n}`;
  const READER = (n: number) => `http://127.0.0.1:7700/via?url=${encodeURIComponent(story(n))}&view=reader`;
  const MIRROR = (n: number) => `http://127.0.0.1:7700/via?url=${encodeURIComponent(story(n))}`;
  const hrefs = (window: JSDOM["window"]) => [...window.document.querySelectorAll("#sources a")].map((a) => (a as HTMLAnchorElement).href);
  const pressed = (window: JSDOM["window"]) =>
    // The buttons a reader sees: bitsin is there only when offered.
    [...window.document.querySelectorAll("#open-mode button:not([hidden])")].map((b) => [b.textContent, b.getAttribute("aria-pressed")]);
  const choose = (window: JSDOM["window"], mode: string) => (window.document.querySelector(`#open-mode button[data-open="${mode}"]`) as HTMLButtonElement).click();

  it("defaults to the reader view through /via, in every format, still in a new tab with no referrer, from the Arrange line", async () => {
    const window = await open({ sources: [sourceOf({ throughVia: true })] });
    expect(window.document.querySelector(".stack-line #open-mode")).not.toBeNull();
    expect(window.document.getElementById("via")).toBeNull();
    expect(pressed(window)).toEqual([
      ["Onebrowser reader-mode", "true"],
      ["Onebrowser mirror", "false"],
      ["Original source", "false"],
    ]);
    expect(hrefs(window)).toEqual([READER(1), READER(2), READER(3), READER(4)]);
    for (const format of ["format-narrative", "format-articles"]) {
      (window.document.getElementById(format) as HTMLButtonElement).click();
      expect(hrefs(window), format).toEqual([READER(1), READER(2)]);
    }
    for (const a of window.document.querySelectorAll("#sources a")) {
      expect((a as HTMLAnchorElement).target).toBe("_blank");
      expect((a as HTMLAnchorElement).rel).toBe("noopener noreferrer");
    }
  });

  it("links the mirror and the original source when chosen, and keeps the choice only when it is not the default", async () => {
    const window = await open({ sources: [sourceOf({ throughVia: true })] });
    choose(window, "mirror");
    expect(hrefs(window)).toEqual([MIRROR(1), MIRROR(2), MIRROR(3), MIRROR(4)]);
    expect(window.localStorage.getItem("onebrowser.front.open")).toBe("mirror");
    choose(window, "direct");
    expect(hrefs(window)).toEqual([1, 2, 3, 4].map(story));
    expect(pressed(window).map(([, p]) => p)).toEqual(["false", "false", "true"]);
    expect(window.localStorage.getItem("onebrowser.front.open")).toBe("direct");
    choose(window, "reader");
    expect(hrefs(window)).toEqual([READER(1), READER(2), READER(3), READER(4)]);
    expect(window.localStorage.getItem("onebrowser.front.open") ?? "").toBe("");
  });

  it("starts in the mode this device chose", async () => {
    const window = await open({ sources: [sourceOf({ throughVia: true })] }, undefined, { "onebrowser.front.open": "mirror" });
    expect(pressed(window).map(([, p]) => p)).toEqual(["false", "true", "false"]);
    expect(hrefs(window)[0]).toBe(MIRROR(1));
  });

  it("carries M35's off over as the original source, once, and drops the old key", async () => {
    const window = await open({ sources: [sourceOf({ throughVia: true })] }, undefined, { "onebrowser.front.via": "off" });
    expect(hrefs(window)[0]).toBe(story(1));
    expect(window.localStorage.getItem("onebrowser.front.open")).toBe("direct");
    expect(window.localStorage.getItem("onebrowser.front.via")).toBeNull();
    // M35's on (nothing stored, or anything but "off") is simply the new default.
    const fresh = await open({ sources: [sourceOf({ throughVia: true })] }, undefined, { "onebrowser.front.via": "" });
    expect(hrefs(fresh)[0]).toBe(READER(1));
    expect(fresh.localStorage.getItem("onebrowser.front.via")).toBeNull();
  });

  it("leaves a source whose links cannot go through /via direct in every mode", async () => {
    const video = sourceOf({ id: "youtube", label: "YouTube", throughVia: false });
    const window = await open({ sources: [sourceOf({ throughVia: true }), video] });
    const first = (id: string) => (window.document.querySelector(`#source-${id} a`) as HTMLAnchorElement).href;
    for (const [mode, expected] of [["reader", READER(1)], ["mirror", MIRROR(1)], ["direct", story(1)]] as const) {
      choose(window, mode);
      expect(first("example"), mode).toBe(expected);
      expect(first("youtube"), mode).toBe(story(1));
    }
  });

  /** M38: bitsin, the fourth way, only where the daemon offers it to this reader. */
  it("offers bitsin only when the daemon does, and sends its stories through /via as view=bitsin", async () => {
    const BITSIN = (n: number) => `http://127.0.0.1:7700/via?url=${encodeURIComponent(story(n))}&view=bitsin`;
    const off = await open({ sources: [sourceOf({ throughVia: true })] });
    expect((off.document.querySelector('#open-mode button[data-open="bitsin"]') as HTMLButtonElement).hidden).toBe(true);
    const video = sourceOf({ id: "youtube", label: "YouTube", throughVia: false });
    const window = await open({ sources: [sourceOf({ throughVia: true }), video], openModes: { bitsin: true } });
    const button = window.document.querySelector('#open-mode button[data-open="bitsin"]') as HTMLButtonElement;
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("reading service");
    choose(window, "bitsin");
    expect(pressed(window).map(([, p]) => p)).toEqual(["false", "false", "false", "true"]);
    expect((window.document.querySelector("#source-example a") as HTMLAnchorElement).href).toBe(BITSIN(1));
    expect((window.document.querySelector("#source-youtube a") as HTMLAnchorElement).href).toBe(story(1));
    expect(window.localStorage.getItem("onebrowser.front.open")).toBe("bitsin");
  });

  it("falls back to the reader view on a device that chose bitsin where it is no longer offered, and keeps that", async () => {
    const window = await open({ sources: [sourceOf({ throughVia: true })] }, undefined, { "onebrowser.front.open": "bitsin" });
    expect(hrefs(window)[0]).toBe(READER(1));
    expect(pressed(window).map(([, p]) => p)).toEqual(["true", "false", "false"]);
    expect(window.localStorage.getItem("onebrowser.front.open") ?? "").toBe("");
    // Where it is still offered, the choice stands.
    const still = await open({ sources: [sourceOf({ throughVia: true })], openModes: { bitsin: true } }, undefined, { "onebrowser.front.open": "bitsin" });
    expect(hrefs(still)[0]).toContain("&view=bitsin");
  });

  it("is not offered on the hosted mirror, whose links go to the publishers", async () => {
    const window = await open({ sources: [sourceOf({ throughVia: true })], openModes: { bitsin: true } }, undefined, { "onebrowser.front.open": "bitsin" }, true);
    expect(window.document.getElementById("open-mode")).toBeNull();
    expect(window.document.getElementById("refresh")).toBeNull();
    expect(hrefs(window)).toEqual([1, 2, 3, 4].map(story));
  });
});

describe("the page", () => {
  it("shows Drudge by default as drudgereport.com lays it out: the splash, the first in red, then three columns", async () => {
    const window = await open({ sources: [sourceOf()] });
    const doc = window.document;
    expect(doc.body.classList.contains("dg-page")).toBe(true);
    expect(doc.querySelector(".source-head h2")!.textContent).toBe("The Daily Example");
    const top = doc.querySelector(".dg-splash-top a") as HTMLAnchorElement;
    expect(top.textContent).toBe("COUNCIL SHOWDOWN");
    expect(top.classList.contains("dg-red")).toBe(true);
    expect(top.href).toBe("https://www.example.test/story-1");
    expect(top.rel).toBe("noopener noreferrer");
    // Below the fold: the rows' items, then the singles by rank, split by thirds into three columns.
    const columns = [...doc.querySelectorAll(".dg-grid > .dg-col")];
    expect(columns).toHaveLength(3);
    expect(columns[1]!.classList.contains("dg-col-center")).toBe(true);
    expect(columns.map((c) => [...c.querySelectorAll(".dg-item a")].map((a) => a.textContent))).toEqual([
      ["Harbour Back..."],
      ["Comet Seen..."],
      ["quiet streets..."],
    ]);
    expect(doc.getElementById("format-drudge")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("orders the singles by rank under the rows, splits by thirds rounding up, and keeps capitals without the dots", async () => {
    const window = await open({
      sources: [
        sourceOf({
          drudge: {
            splash: [],
            rows: [[linked(1, { headline: "Row One" }) as never, linked(2, { headline: "Row Two" }) as never]],
            singles: [
              linked(3, { headline: "a lower one", rank: "lower" }) as never,
              linked(4, { headline: "BIG ONE", rank: "caps" }) as never,
              linked(5, { headline: "A Title One", rank: "title" }) as never,
            ],
          },
        }),
      ],
    });
    const columns = [...window.document.querySelectorAll(".dg-col")].map((c) => [...c.querySelectorAll(".dg-item a")].map((a) => a.textContent));
    // Five below the fold: thirds of 2, 2 and 1.
    expect(columns).toEqual([["Row One...", "Row Two..."], ["BIG ONE", "A Title One..."], ["a lower one..."]]);
    expect(window.document.querySelector(".dg-caps")!.textContent).toBe("BIG ONE");
  });

  it("shows the narrative as prose with its stories linked, says how many it wove, and remembers the choice", async () => {
    const window = await open({ sources: [sourceOf()] });
    (window.document.getElementById("format-narrative") as HTMLButtonElement).click();
    const paragraph = window.document.querySelector(".narrative p")!;
    expect(paragraph.textContent).toBe("The Daily Example leads with the council's vote tonight, and reports that the harbour reopens.");
    expect([...paragraph.querySelectorAll("a")].map((a) => [a.textContent, (a as HTMLAnchorElement).href])).toEqual([
      ["the council's vote tonight", "https://www.example.test/story-1"],
      ["the harbour reopens", "https://www.example.test/story-2"],
    ]);
    expect(window.document.querySelector(".read")!.textContent).toMatch(/^2 of 2 stories woven · read [^·]+$/);
    expect(window.document.body.classList.contains("dg-page"), "the serif column, not Drudge's").toBe(false);
    expect(window.localStorage.getItem("onebrowser.front.format")).toBe("narrative");
    expect(window.document.getElementById("format-narrative")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("puts the narrative's words in as text, and links only http(s) addresses", async () => {
    const window = await open({
      sources: [
        sourceOf({
          narrative: [[{ text: '<img src=x onerror="alert(1)">' }, { n: 1, url: "javascript:alert(1)", text: "not a link" }]] as never,
        }),
      ],
    });
    window.localStorage.setItem("onebrowser.front.format", "narrative");
    (window.document.getElementById("format-narrative") as HTMLButtonElement).click();
    const paragraph = window.document.querySelector(".narrative p")!;
    expect(paragraph.querySelector("img")).toBeNull();
    expect(paragraph.querySelector("a")).toBeNull();
    expect(paragraph.textContent).toBe('<img src=x onerror="alert(1)">not a link');
  });

  /** 5 October 2026: "New only", in all three formats, on a crafted yesterday. */
  describe("New only", () => {
    const fresh = (n: number, isNew: boolean, extra: Record<string, unknown>) => linked(n, { fresh: isNew, ...extra }) as never;
    const crafted = () =>
      sourceOf({
        stories: 4,
        newSinceYesterday: 2,
        articles: [fresh(1, false, { line: "Old one." }), fresh(2, true, { line: "New one." }), fresh(3, true, { line: "New two." }), fresh(4, false, { line: "Old two." })],
        drudge: {
          splash: [fresh(1, false, { headline: "OLD SPLASH" }), fresh(2, true, { headline: "NEW SPLASH" })],
          rows: [[fresh(3, true, { headline: "New Row" }), fresh(4, false, { headline: "Old Row" })]],
          singles: [],
        },
        narrative: [
          [
            { text: "It leads with " },
            { n: 1, url: "https://www.example.test/story-1", text: "an old story", fresh: false },
            { text: ". Then " },
            { n: 2, url: "https://www.example.test/story-2", text: "a new one", fresh: true },
            { text: " beside " },
            { n: 4, url: "https://www.example.test/story-4", text: "an old one", fresh: false },
            { text: ". And a closing line." },
          ],
          [{ text: "Elsewhere, " }, { n: 3, url: "https://www.example.test/story-3", text: "a second new one", fresh: true }, { text: "." }],
        ] as never,
      });
    const turnOn = async (format: string) => {
      const window = await open({ sources: [crafted()] });
      (window.document.getElementById(`format-${format}`) as HTMLButtonElement).click();
      (window.document.getElementById("new-only") as HTMLButtonElement).click();
      return window;
    };

    it("shows only the new stories per article, says k new of n, and remembers the choice", async () => {
      const window = await turnOn("articles");
      expect([...window.document.querySelectorAll(".articles li p")].map((p) => p.textContent)).toEqual(["New one.", "New two."]);
      // No reference time on this source, so no span; the dropdown names the reference, the line does not.
      expect(window.document.querySelector(".read")!.textContent).toMatch(/^2 new of 4 · read [^·]+$/);
      expect(window.localStorage.getItem("onebrowser.front.newOnly")).toBe("1");
      expect(window.document.getElementById("new-only")!.getAttribute("aria-pressed")).toBe("true");
    });

    it("keeps Drudge's shape with the survivors", async () => {
      const window = await turnOn("drudge");
      expect([...window.document.querySelectorAll(".dg-splash a")].map((a) => a.textContent)).toEqual(["NEW SPLASH"]);
      expect([...window.document.querySelectorAll(".dg-item a")].map((a) => a.textContent)).toEqual(["New Row..."]);
      expect(window.document.querySelectorAll(".dg-col")).toHaveLength(3);
    });

    it("keeps the narrative's sentences that hold a new story, and their paragraph breaks", async () => {
      const window = await turnOn("narrative");
      const paragraphs = [...window.document.querySelectorAll(".narrative p")].map((p) => p.textContent);
      expect(paragraphs).toEqual(["Then a new one beside an old one.", "Elsewhere, a second new one."]);
    });

    it("shows everything for a source with no earlier read, and says so", async () => {
      const window = await open({ sources: [sourceOf({ newSinceYesterday: null })] });
      (window.document.getElementById("new-only") as HTMLButtonElement).click();
      expect(window.document.querySelector("section.source .quiet")!.textContent).toBe("no earlier read to compare");
      expect(window.document.querySelectorAll(".dg-splash a").length).toBeGreaterThan(0);
    });
  });

  /** The owner, 5 October 2026: the source stack. */
  describe("the source stack", () => {
    const three = () => [sourceOf({ id: "a", label: "Alpha" }), sourceOf({ id: "b", label: "Bravo" }), sourceOf({ id: "c", label: "Charlie" })];
    /** jsdom has no layout: give each row of the stack a height, top to bottom. */
    const layOut = (window: JSDOM["window"]) => {
      [...window.document.querySelectorAll("#stack li")].forEach((li) => {
        (li as HTMLElement).getBoundingClientRect = () => {
          const index = [...li.parentElement!.children].indexOf(li);
          return { top: index * 50, height: 50, bottom: index * 50 + 50, left: 0, right: 300, width: 300, x: 0, y: index * 50, toJSON() {} } as DOMRect;
        };
      });
    };
    const pointer = (window: JSDOM["window"], target: EventTarget, type: string, clientY: number, pointerType = "mouse") => {
      const event = new window.MouseEvent(type, { bubbles: true, clientY });
      Object.defineProperty(event, "pointerType", { value: pointerType });
      target.dispatchEvent(event);
    };
    const labels = (window: JSDOM["window"]) => [...window.document.querySelectorAll("#stack .stack-label")].map((l) => l.textContent);

    it("lists the sources with a handle each, in the page's order", async () => {
      const window = await open({ sources: three() });
      expect(labels(window)).toEqual(["Alpha", "Bravo", "Charlie"]);
      expect(window.document.querySelector("#stack .handle")!.getAttribute("aria-label")).toBe("Move Alpha");
    });

    it("moves a source by dragging its handle, reorders the page, and writes the order through to the daemon", async () => {
      orderPuts.length = 0;
      const window = await open({ sources: three() });
      layOut(window);
      const handle = window.document.querySelector('#stack li[data-id="a"] .handle')!;
      pointer(window, handle, "pointerdown", 25);
      pointer(window, window, "pointermove", 140);
      pointer(window, window, "pointerup", 140);
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      expect(labels(window)).toEqual(["Bravo", "Charlie", "Alpha"]);
      expect([...window.document.querySelectorAll("section.source h2")].map((h) => h.textContent)).toEqual(["Bravo", "Charlie", "Alpha"]);
      expect(orderPuts.at(-1)).toEqual(["b", "c", "a"]);
      expect(JSON.parse(window.localStorage.getItem("onebrowser.front.order")!)).toEqual(["b", "c", "a"]);
    });

    it("on a phone, drags only after a press and hold; a finger that moves at once is scrolling", async () => {
      orderPuts.length = 0;
      const window = await open({ sources: three() });
      layOut(window);
      const handle = () => window.document.querySelector('#stack li[data-id="a"] .handle')!;
      pointer(window, handle(), "pointerdown", 25, "touch");
      pointer(window, window, "pointermove", 140, "touch");
      pointer(window, window, "pointerup", 140, "touch");
      expect(labels(window)).toEqual(["Alpha", "Bravo", "Charlie"]);
      expect(orderPuts).toEqual([]);

      pointer(window, handle(), "pointerdown", 25, "touch");
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      pointer(window, window, "pointermove", 90, "touch");
      pointer(window, window, "pointerup", 90, "touch");
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      expect(labels(window)).toEqual(["Bravo", "Alpha", "Charlie"]);
      expect(orderPuts.at(-1)).toEqual(["b", "a", "c"]);
    });

    it("moves a focused handle with the arrow keys, keeping focus on it", async () => {
      orderPuts.length = 0;
      const window = await open({ sources: three() });
      const handle = window.document.querySelector('#stack li[data-id="c"] .handle') as HTMLButtonElement;
      handle.focus();
      handle.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      expect(labels(window)).toEqual(["Alpha", "Charlie", "Bravo"]);
      expect(window.document.activeElement?.closest("li")?.getAttribute("data-id")).toBe("c");
      expect(orderPuts.at(-1)).toEqual(["a", "c", "b"]);
    });

    it("keeps an order the daemon could not take, and sends it again on the next load", async () => {
      orderPuts.length = 0;
      orderOffline = true;
      let window = await open({ sources: three() });
      const handle = window.document.querySelector('#stack li[data-id="c"] .handle') as HTMLButtonElement;
      handle.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      expect(window.localStorage.getItem("onebrowser.front.orderPending")).toBe("1");
      const pending = window.localStorage.getItem("onebrowser.front.order")!;
      orderOffline = false;
      // A fresh load in the same browser: the daemon still has the old order, this browser the pending one.
      window = await open({ sources: three() }, undefined, { "onebrowser.front.order": pending, "onebrowser.front.orderPending": "1" });
      expect(labels(window)).toEqual(["Alpha", "Charlie", "Bravo"]);
      expect(orderPuts.at(-1)).toEqual(["a", "c", "b"]);
    });
  });

  /** M31: the calendar. */
  describe("the calendar", () => {
    const settle = (window: JSDOM["window"]) => new Promise((resolve) => window.setTimeout(resolve, 0));

    it("draws six weeks of days, today marked, each named with its stories and new ones, and a year strip", async () => {
      const window = await open({ sources: [sourceOf()] });
      await settle(window);
      const cells = [...window.document.querySelectorAll("#cal-grid button")];
      expect(cells).toHaveLength(42);
      const today = window.document.querySelector('#cal-grid button[data-day="2026-10-04"]')!;
      expect(today.classList.contains("today")).toBe(true);
      expect(today.getAttribute("aria-label")).toMatch(/October 4: 50 stories, 40 new$/);
      expect(window.document.querySelector('#cal-grid button[data-day="2026-10-03"]')!.className).toMatch(/l4/);
      expect(window.document.querySelectorAll("#cal-year span")).toHaveLength(53 * 7);
    });

    it("shades by new stories when asked, and remembers it", async () => {
      const window = await open({ sources: [sourceOf()] });
      await settle(window);
      (window.document.getElementById("shade-new") as HTMLButtonElement).click();
      expect(window.document.querySelector('#cal-grid button[data-day="2026-10-04"]')!.className).toMatch(/l4/);
      expect(window.localStorage.getItem("onebrowser.front.shade")).toBe("new");
    });

    it("opens a day read-only, with the day in the header and a way back to today", async () => {
      const window = await open({ sources: [sourceOf()] });
      await settle(window);
      (window.document.querySelector('#cal-grid button[data-day="2026-10-03"]') as HTMLButtonElement).click();
      await settle(window);
      await settle(window);
      expect(asked.some((a) => a.path === "/api/front?day=2026-10-03")).toBe(true);
      expect(window.document.getElementById("archive")!.hidden).toBe(false);
      expect(window.document.getElementById("archive-day")!.textContent).toMatch(/^Archive: Saturday, October 3, 2026$/);
      expect((window.document.getElementById("refresh") as HTMLButtonElement).disabled).toBe(true);
      (window.document.getElementById("back-today") as HTMLButtonElement).click();
      await settle(window);
      await settle(window);
      expect(window.document.getElementById("archive")!.hidden).toBe(true);
      expect((window.document.getElementById("refresh") as HTMLButtonElement).disabled).toBe(false);
    });

    it("moves through the days with the arrow keys, a week left and right, a day up and down", async () => {
      const window = await open({ sources: [sourceOf()] });
      await settle(window);
      const today = window.document.querySelector('#cal-grid button[data-day="2026-10-04"]') as HTMLButtonElement;
      today.focus();
      today.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      expect((window.document.activeElement as HTMLElement).dataset.day).toBe("2026-09-27");
      (window.document.activeElement as HTMLElement).dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      expect((window.document.activeElement as HTMLElement).dataset.day).toBe("2026-09-28");
      // Never into the future.
      const back = window.document.querySelector('#cal-grid button[data-day="2026-10-04"]') as HTMLButtonElement;
      back.focus();
      back.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      expect((window.document.activeElement as HTMLElement).dataset.day).toBe("2026-10-04");
    });

    /** M31 piece 4: the calendar is a popover under whatever opened it. */
    const popover = (window: JSDOM["window"]) => window.document.getElementById("calendar")!;
    const pick = (window: JSDOM["window"]) => {
      const select = window.document.getElementById("compare") as HTMLSelectElement;
      select.value = "pick";
      select.dispatchEvent(new window.Event("change"));
      return select;
    };

    it("compares with a chosen date: 'a date…' opens the calendar under it, and the day picked closes it and becomes the comparison", async () => {
      const window = await open({ sources: [sourceOf()] });
      await settle(window);
      expect(popover(window).hidden).toBe(true);
      pick(window);
      expect(popover(window).hidden).toBe(false);
      expect(window.document.getElementById("cal-mode")!.textContent).toBe("Pick a day to compare with.");
      expect(window.document.activeElement!.getAttribute("data-day")).toBe("2026-10-04");
      // Not the day shown, nor after it.
      (window.document.querySelector('#cal-grid button[data-day="2026-10-04"]') as HTMLButtonElement).click();
      expect(window.document.getElementById("cal-mode")!.textContent).toBe("Pick a day before the one shown.");
      (window.document.querySelector('#cal-grid button[data-day="2026-10-01"]') as HTMLButtonElement).click();
      expect(popover(window).hidden).toBe(true);
      await settle(window);
      await settle(window);
      expect(asked.some((a) => a.path === "/api/front?compare=2026-10-01")).toBe(true);
      expect(asked.some((a) => a.path.includes("day=2026-10-01"))).toBe(false);
      expect(window.localStorage.getItem("onebrowser.front.compare")).toBe("2026-10-01");
      // Until the next daily run, as the daemon said.
      expect(window.localStorage.getItem("onebrowser.front.compareUntil")).toBe(NEXT_RUN_AT);
      const select = window.document.getElementById("compare") as HTMLSelectElement;
      expect(select.value).toBe("2026-10-01");
      expect(select.selectedOptions[0]!.textContent).toBe("compared to Oct 1");
    });

    it("closes unchanged on Escape, focus back on the select, or on a press outside it", async () => {
      const window = await open({ sources: [sourceOf()] });
      await settle(window);
      const before = asked.length;
      const select = pick(window);
      window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(popover(window).hidden).toBe(true);
      expect(select.value).toBe("yesterday");
      expect(window.document.activeElement).toBe(select);
      pick(window);
      // A press inside does not close it; one outside does.
      popover(window).dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      expect(popover(window).hidden).toBe(false);
      window.document.querySelector("main")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      expect(popover(window).hidden).toBe(true);
      expect(select.value).toBe("yesterday");
      expect(asked.slice(before).filter((a) => a.path.startsWith("/api/front?"))).toEqual([]);
      expect(window.localStorage.getItem("onebrowser.front.compare")).toBeNull();
    });

    it("opens a past day from the date line: the only way to the archive's day view", async () => {
      const window = await open({ sources: [sourceOf()] });
      await settle(window);
      const dateline = window.document.getElementById("dateline") as HTMLButtonElement;
      expect(dateline.tagName).toBe("BUTTON");
      expect(dateline.textContent).toBe("Sunday, October 4, 2026");
      dateline.click();
      expect(popover(window).hidden).toBe(false);
      expect(dateline.getAttribute("aria-expanded")).toBe("true");
      expect(window.document.getElementById("cal-mode")!.textContent).toBe("Open a day, read-only.");
      (window.document.querySelector('#cal-grid button[data-day="2026-10-02"]') as HTMLButtonElement).click();
      expect(popover(window).hidden).toBe(true);
      expect(dateline.getAttribute("aria-expanded")).toBe("false");
      await settle(window);
      await settle(window);
      expect(asked.some((a) => a.path === "/api/front?day=2026-10-02")).toBe(true);
      expect(window.localStorage.getItem("onebrowser.front.compare")).toBeNull();
      // The Place selector and the margin layouts are gone.
      expect(window.document.getElementById("cal-place")).toBeNull();
      expect(window.document.body.classList.contains("cal-right")).toBe(false);
    });

    it("forgets a picked date at the next daily run, and keeps it until then", async () => {
      const lapsed = await open({ sources: [sourceOf()] }, undefined, { "onebrowser.front.compare": "2026-10-01", "onebrowser.front.compareUntil": "2026-10-04T09:00:00.000Z" });
      await settle(lapsed);
      expect(asked.some((a) => a.path === "/api/front")).toBe(true);
      expect(lapsed.localStorage.getItem("onebrowser.front.compare")).toBe("yesterday");
      asked.length = 0;
      const kept = await open({ sources: [sourceOf()] }, undefined, { "onebrowser.front.compare": "2026-10-01", "onebrowser.front.compareUntil": "2999-01-01T09:00:00.000Z" });
      await settle(kept);
      expect(asked.some((a) => a.path === "/api/front?compare=2026-10-01")).toBe(true);
    });

    it("compares with my last visit, sending this browser's own device id", async () => {
      const window = await open({ sources: [sourceOf()] });
      const select = window.document.getElementById("compare") as HTMLSelectElement;
      select.value = "last-visit";
      select.dispatchEvent(new window.Event("change"));
      await settle(window);
      expect(asked.some((a) => a.path === "/api/front?compare=last-visit")).toBe(true);
      const id = window.localStorage.getItem("onebrowser.front.device")!;
      expect(id).toMatch(/^[A-Za-z0-9-]{8,64}$/);
      expect(devices.at(-1)).toBe(id);
    });
  });

  /** 5 October 2026: the per-article list answers for the whole page, so it says how much of it. */
  it("says k of n stories in the per-article format when the page's story links are known, and n stories otherwise", async () => {
    const window = await open({ sources: [sourceOf({ stories: 165, storyLinks: 192, newSinceYesterday: 40, referenceAt: "2026-10-03T09:03:00.000Z" })] }, undefined, { "onebrowser.front.format": "articles" });
    expect(window.document.querySelector(".read")!.textContent).toMatch(/^165 of 192 stories · read [^·]+ · 40 new over the past 24 hours$/);
    const older = await open({ sources: [sourceOf({ stories: 20, storyLinks: null, newSinceYesterday: null })] }, undefined, { "onebrowser.front.format": "articles" });
    expect(older.document.querySelector(".read")!.textContent).toMatch(/^20 stories · read [^·]+$/);
    const drudge = await open({ sources: [sourceOf({ stories: 165, storyLinks: 192, newSinceYesterday: null })] }, undefined, { "onebrowser.front.format": "drudge" });
    expect(drudge.document.querySelector(".read")!.textContent).toMatch(/^\d+ of 165 stories curated · read/);
  });

  /** The owner, 5 October 2026: each source folds to its heading row, in all three views. */
  describe("folding a source", () => {
    const two = () => ({ sources: [sourceOf({ id: "alpha", label: "Alpha" }), sourceOf({ id: "bravo", label: "Bravo" })] });
    const section = (window: JSDOM["window"], id: string) => window.document.getElementById(`source-${id}`)!;
    const folded = (window: JSDOM["window"], id: string) => ({
      body: (section(window, id).querySelector(".source-body") as HTMLElement).hidden,
      expanded: section(window, id).querySelector(".source-toggle")!.getAttribute("aria-expanded"),
    });

    it("folds and opens from the heading row or its button, and leaves the other sources as they were", async () => {
      const window = await open(two());
      expect(folded(window, "alpha")).toEqual({ body: false, expanded: "true" });
      (section(window, "alpha").querySelector(".read") as HTMLElement).click();
      expect(folded(window, "alpha")).toEqual({ body: true, expanded: "false" });
      expect(section(window, "alpha").classList.contains("collapsed")).toBe(true);
      expect(folded(window, "bravo")).toEqual({ body: false, expanded: "true" });
      // The heading's button is the keyboard's control (Enter and Space press a button); one press, one toggle.
      (section(window, "alpha").querySelector(".source-toggle") as HTMLButtonElement).click();
      expect(folded(window, "alpha")).toEqual({ body: false, expanded: "true" });
      expect(section(window, "alpha").querySelector(".source-toggle")!.getAttribute("aria-controls")).toBe("body-alpha");
    });

    it("remembers a folded source across a reload, a change of format and the filters", async () => {
      const window = await open(two());
      (section(window, "bravo").querySelector(".source-toggle") as HTMLButtonElement).click();
      expect(JSON.parse(window.localStorage.getItem("onebrowser.front.collapsed")!)).toEqual(["bravo"]);
      for (const control of ["format-narrative", "new-only", "format-drudge"]) {
        (window.document.getElementById(control) as HTMLButtonElement).click();
        expect(folded(window, "bravo"), control).toEqual({ body: true, expanded: "false" });
        expect(folded(window, "alpha"), control).toEqual({ body: false, expanded: "true" });
      }
      const again = await open(two(), undefined, { "onebrowser.front.collapsed": JSON.stringify(["bravo"]) });
      expect(folded(again, "bravo")).toEqual({ body: true, expanded: "false" });
    });

    it("folds every section from the caret beside Arrange sources, or opens them all, and says which it will do", async () => {
      const window = await open(two());
      const caret = window.document.getElementById("fold-all") as HTMLButtonElement;
      expect(caret.getAttribute("aria-label")).toBe("Collapse all sources");
      expect(caret.dataset.folded).toBe("false");
      // One section folded by hand is "any open": the caret folds the rest.
      (section(window, "alpha").querySelector(".source-toggle") as HTMLButtonElement).click();
      expect(caret.getAttribute("aria-label")).toBe("Collapse all sources");
      caret.click();
      expect([folded(window, "alpha").body, folded(window, "bravo").body]).toEqual([true, true]);
      expect(caret.getAttribute("aria-label")).toBe("Expand all sources");
      expect(caret.dataset.folded).toBe("true");
      caret.click();
      expect([folded(window, "alpha").body, folded(window, "bravo").body]).toEqual([false, false]);
      expect(caret.getAttribute("aria-label")).toBe("Collapse all sources");
      // The same state as the per-section folds: folding both by hand turns the caret too.
      for (const id of ["alpha", "bravo"]) (section(window, id).querySelector(".source-toggle") as HTMLButtonElement).click();
      expect(caret.getAttribute("aria-label")).toBe("Expand all sources");
      expect(JSON.parse(window.localStorage.getItem("onebrowser.front.collapsed")!).sort()).toEqual(["alpha", "bravo"]);
    });

    it("collapses all and expands all from the Arrange sources panel", async () => {
      const window = await open(two());
      (window.document.getElementById("collapse-all") as HTMLButtonElement).click();
      expect([folded(window, "alpha").body, folded(window, "bravo").body]).toEqual([true, true]);
      (window.document.getElementById("expand-all") as HTMLButtonElement).click();
      expect([folded(window, "alpha").body, folded(window, "bravo").body]).toEqual([false, false]);
      expect(JSON.parse(window.localStorage.getItem("onebrowser.front.collapsed")!)).toEqual([]);
    });
  });

  it("says how many stories, when it was read, and how many are new over the span since the reference", async () => {
    const articles = { "onebrowser.front.format": "articles" };
    const window = await open({ sources: [sourceOf({ stories: 29, newSinceYesterday: 12, referenceAt: "2026-10-03T09:03:00.000Z" })] }, undefined, articles);
    expect(window.document.querySelector(".read")!.textContent).toMatch(/^29 stories · read [^·]+ · 12 new over the past 24 hours$/);
    const first = await open({ sources: [sourceOf({ stories: 1, newSinceYesterday: null })] }, undefined, articles);
    expect(first.document.querySelector(".read")!.textContent).toMatch(/^1 story · read [^·]+$/);
  });

  /** The owner, 6 October 2026: the Drudge page runs a selection, and says so as the narrative's line does. */
  it("counts the stories the Drudge page runs, each once, out of the list, and keeps the whole list's new count", async () => {
    const source = sourceOf({ stories: 81, newSinceYesterday: 3, readAt: "2026-10-04T09:09:00.000Z", referenceAt: "2026-10-04T00:09:00.000Z" });
    const runs = [...source.drudge.splash, ...source.drudge.rows.flat(), ...source.drudge.singles];
    const once = new Set(runs.map((item) => item.url)).size;
    const window = await open({ sources: [source] }, undefined, { "onebrowser.front.format": "drudge" });
    expect(window.document.querySelector(".read")!.textContent).toMatch(new RegExp(`^${once} of 81 stories curated · read [^·]+ · 3 new over the past 9 hours$`));
    // A story run twice (splash and a row) is counted once.
    const twice = sourceOf({ stories: 81, newSinceYesterday: null, drudge: { ...source.drudge, singles: [...source.drudge.singles, source.drudge.splash[0]!] as never } });
    const again = await open({ sources: [twice] }, undefined, { "onebrowser.front.format": "drudge" });
    expect(again.document.querySelector(".read")!.textContent).toMatch(new RegExp(`^${once} of 81 stories curated · read [^·]+$`));
    // Drawn again (every view, the day view included, draws the line the same way), it says the same.
    (again.document.getElementById("format-drudge") as HTMLButtonElement).click();
    expect(again.document.querySelector(".read")!.textContent).toMatch(/stories curated/);
  });

  /** The owner, 6 October 2026: the span is measured, from the reference to this source's read. */
  it("measures the span in whole hours below 48, and in days to one decimal from 48 on", async () => {
    const lineFor = async (referenceAt: string | null) => {
      const window = await open({ sources: [sourceOf({ stories: 9, newSinceYesterday: 3, readAt: "2026-10-04T09:00:00.000Z", referenceAt })] });
      return window.document.querySelector(".read")!.textContent!.split(" · ").at(-1);
    };
    expect(await lineFor("2026-10-04T08:00:00.000Z")).toBe("3 new over the past 1 hour");
    expect(await lineFor("2026-10-02T10:00:00.000Z")).toBe("3 new over the past 47 hours");
    expect(await lineFor("2026-10-02T09:00:00.000Z")).toBe("3 new over the past 2.0 days");
    expect(await lineFor("2026-10-01T04:12:00.000Z")).toBe("3 new over the past 3.2 days");
    // No reference time: the count without a span.
    expect(await lineFor(null)).toBe("3 new");
  });

  /** 6 October 2026: a story the page gave only a headline shows its headline alone. */
  it("shows a headline alone when its line is empty, and a line under it when there is one", async () => {
    const source = sourceOf();
    source.articles = [{ ...source.articles[0]!, line: "" }, source.articles[1]!];
    const window = await open({ sources: [source] }, undefined, { "onebrowser.front.format": "articles" });
    const items = [...window.document.querySelectorAll(".articles li")];
    expect(items.map((li) => li.querySelectorAll("p").length)).toEqual([0, 1]);
    expect(items[0]!.querySelector("a")!.textContent).toBe("Story 1");
  });

  it("toggles to per article — the page's own words linked, the model's line under each — and remembers it", async () => {
    let window = await open({ sources: [sourceOf()] });
    (window.document.getElementById("format-articles") as HTMLButtonElement).click();
    const items = [...window.document.querySelectorAll(".articles li")];
    expect(items.map((li) => li.querySelector("a")!.textContent)).toEqual(["Story 1", "Story 2"]);
    expect(items[0]!.querySelector("p")!.textContent).toBe("The council votes tonight.");
    expect(window.localStorage.getItem("onebrowser.front.format")).toBe("articles");
    expect(window.document.body.classList.contains("dg-page"), "per article keeps its own look").toBe(false);
    window = await open({ sources: [sourceOf()] });
    // A fresh jsdom has fresh storage; the toggle state is per browser, and this one starts on Drudge.
    expect(window.document.getElementById("format-drudge")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("says a source was not read today, why, and shows the last good page with its date", async () => {
    const window = await open({ sources: [sourceOf({ state: "walled", reason: "a captcha on example.test", stale: true, outputDay: "2026-10-03", readAt: "2026-10-03T09:03:00.000Z" })] });
    const note = window.document.querySelector(".unread")!.textContent!;
    expect(note).toContain("not read today: a captcha on example.test");
    expect(note).toContain("showing");
    expect(note).toContain("October 3");
    expect(window.document.querySelector(".dg-splash a")).not.toBeNull();
  });

  it("card NR1: a reason that is a sentence about the site stands alone, with no 'not read …' before it; any other reason keeps its prefix", async () => {
    for (const [state, reason] of [["not_read", "This site doesn't let omarchy in. The other machine (mini) reads it when it's on."], ["walled", "This site refused omarchy today (403)."]] as const) {
      const window = await open({ sources: [sourceOf({ state, reason, stale: true, outputDay: "2026-10-03", readAt: "2026-10-03T09:03:00.000Z" })] });
      const note = window.document.querySelector(".unread")!;
      expect(note.querySelector("strong")!.textContent).toBe(reason);
      expect(note.textContent).toContain("showing");
    }
    const window = await open({ sources: [sourceOf({ state: "not_read", reason: "the other machine is reading it for this page" })] });
    expect(window.document.querySelector(".unread strong")!.textContent).toBe("not read here: the other machine is reading it for this page");
  });

  it("puts the model's words in as text, never markup, and links only http(s) addresses", async () => {
    const window = await open({
      sources: [
        sourceOf({
          drudge: {
            splash: [linked(1, { headline: '<img src=x onerror="alert(1)">BREAKING' }) as never],
            rows: [[{ n: 2, url: "javascript:alert(1)", text: "x", headline: "Not A Link" } as never]],
            singles: [],
          },
        }),
      ],
    });
    const doc = window.document;
    expect(doc.querySelector(".dg-splash img")).toBeNull();
    expect(doc.querySelector(".dg-splash a")!.textContent).toBe('<img src=x onerror="alert(1)">BREAKING');
    expect(doc.querySelector(".dg-item a")).toBeNull();
    expect(doc.querySelector(".dg-item span")!.textContent).toBe("Not A Link...");
  });

  it("asks the daemon to refresh, and says so when the block is switched off", async () => {
    const window = await open({ sources: [sourceOf()] }, { status: 409, body: { error: "not_enabled" } });
    (window.document.getElementById("refresh") as HTMLButtonElement).click();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(asked.some((a) => a.path === "/api/front/refresh" && a.method === "POST")).toBe(true);
    expect(window.document.getElementById("note")!.textContent).toContain("switched off");
  });
});

/* ---------- the daemon's pages (plan 6ad784c) ---------- */

describe("the daemon's pages", () => {
  const PAGES = [
    { id: "front", label: "Front Page", path: "/frontpage" },
    { id: "localnews", label: "Local News", path: "/localnews" },
  ];
  const LOCAL = sourceOf({ id: "southbmore", label: "SouthBMore.com" });

  /** The page at `url`, the daemon (or the hosted mirror) knowing the pages it is told; every call recorded. */
  async function openAt(url: string, known: { pages?: readonly { id: string; label: string; path: string }[]; local?: boolean; parts?: string } = {}, storage: Record<string, string> = {}, hosted = false) {
    const calls: { path: string; method: string; body?: unknown }[] = [];
    dom = new JSDOM(hosted ? HOSTED_HTML : HTML, { url, pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    if (known.parts !== undefined) window.document.head.insertAdjacentHTML("beforeend", `<meta name="onebrowser-parts" content="${known.parts}">`);
    window.localStorage.setItem("onebrowser.token", "a-token");
    for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
    const pages = known.pages ?? PAGES;
    const fetcher = async (path: string, init: { method?: string; body?: string } = {}) => {
      calls.push({ path, method: init.method ?? "GET", ...(init.body ? { body: JSON.parse(init.body) } : {}) });
      const local = path.startsWith("/api/pages/localnews");
      if (path.startsWith("/api/pages/") && !(local && known.local !== false)) return { ok: false, status: 404, json: async () => ({ error: "not_found" }) };
      if (/\/(order)$/.test(path)) return { ok: true, status: 200, json: async () => ({}) };
      if (/\/status$/.test(path)) return { ok: true, status: 200, json: async () => ({ running: false, sources: [] }) };
      if (/\/calendar$/.test(path)) return { ok: true, status: 200, json: async () => ({ from: "2025-09-28", to: "2026-10-04", today: "2026-10-04", days: [] }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ day: "2026-10-04", today: "2026-10-04", readOnly: false, reference: { kind: "yesterday" }, nextRunAt: NEXT_RUN_AT, enabled: true, running: false, pages, sources: [local ? LOCAL : sourceOf()] }),
      };
    };
    Object.defineProperty(window, "fetch", { configurable: true, value: fetcher });
    if (hosted) (window as unknown as Record<string, unknown>)["frontPageBackend"] = (path: string, method = "GET", body?: unknown) => fetcher(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    window.eval(APP);
    for (let i = 0; i < 4; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
    return { window, calls };
  }
  const switchLine = (window: { document: Document }) => [...window.document.querySelectorAll("#pages > *")].map((n) => [n.tagName.toLowerCase(), n.textContent, n.getAttribute("href")]);

  it("shows another page from its own routes, named in the header, with a one-line switch to the front page", async () => {
    const { window, calls } = await openAt("http://127.0.0.1:7700/ui/front.html?page=localnews");
    expect(calls.map((c) => c.path)).toEqual(["/api/pages/localnews", "/api/pages/localnews/calendar"]);
    expect(window.document.querySelector(".masthead h1")!.textContent).toBe("Local News");
    expect(window.document.title).toBe("onebrowser · local news");
    expect(window.document.getElementById("pages")!.hidden).toBe(false);
    expect(switchLine(window)).toEqual([
      ["a", "Front Page", "front.html"],
      ["span", "Local News", null],
    ]);
    expect(window.document.getElementById("pages")!.textContent).toBe("Front Page · Local News");
    expect(window.document.getElementById("source-southbmore")).not.toBeNull();
  });

  it("asks nothing for a front page that isn't set up, and says so (card NU3)", async () => {
    const { window, calls } = await openAt("http://127.0.0.1:7700/ui/front.html", { parts: "" });
    expect(calls.filter((c) => c.path.startsWith("/api/front"))).toEqual([]);
    expect(window.document.getElementById("note")!.textContent).toContain("there is no front_page block");
    const set = await openAt("http://127.0.0.1:7700/ui/front.html", { parts: "front" });
    expect(set.calls.map((c) => c.path)).toEqual(["/api/front", "/api/front/calendar"]);
  });

  it("links the front page to each other page, and shows no switch where the daemon lists one page or none", async () => {
    const { window } = await openAt("http://127.0.0.1:7700/ui/front.html");
    expect(switchLine(window)).toEqual([
      ["span", "Front Page", null],
      ["a", "Local News", "front.html?page=localnews"],
    ]);
    expect(window.document.querySelector(".masthead h1")!.textContent).toBe("Front Page");
    const alone = await openAt("http://127.0.0.1:7700/ui/front.html", { pages: [PAGES[0]!] });
    expect(alone.window.document.getElementById("pages")!.hidden).toBe(true);
  });

  it("keeps each page's order, folds and comparison apart, the front page's keys untouched", async () => {
    const front = { "onebrowser.front.order": JSON.stringify(["example"]), "onebrowser.front.collapsed": JSON.stringify(["example"]), "onebrowser.front.compare": "last-visit" };
    const { window, calls } = await openAt("http://127.0.0.1:7700/ui/front.html?page=localnews", {}, front);
    // The front page's comparison is not this page's: yesterday here, nothing asked of the daemon.
    expect(calls[0]!.path).toBe("/api/pages/localnews");
    expect(window.localStorage.getItem("onebrowser.front.order:localnews")).toBe(JSON.stringify(["southbmore"]));
    (window.document.querySelector("#source-southbmore .source-toggle") as HTMLButtonElement).click();
    expect(window.localStorage.getItem("onebrowser.front.collapsed:localnews")).toBe(JSON.stringify(["southbmore"]));
    const select = window.document.getElementById("compare") as HTMLSelectElement;
    select.value = "last-visit";
    select.dispatchEvent(new window.Event("change"));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(window.localStorage.getItem("onebrowser.front.compare:localnews")).toBe("last-visit");
    expect(calls.at(-1)!.path).toBe("/api/pages/localnews?compare=last-visit");
    for (const [key, value] of Object.entries(front)) expect(window.localStorage.getItem(key)).toBe(value);
  });

  it("shows the front page, saying so, for a page the daemon does not have or does not list", async () => {
    for (const [url, known] of [
      ["http://127.0.0.1:7700/ui/front.html?page=nowhere", {}],
      ["http://127.0.0.1:7700/ui/front.html?page=localnews", { local: false }],
      ["http://127.0.0.1:7700/ui/front.html?page=localnews", { pages: [PAGES[0]!] }],
    ] as const) {
      const { window, calls } = await openAt(url, known);
      expect(calls.map((c) => c.path).slice(-2), url).toEqual(["/api/front", "/api/front/calendar"]);
      expect(window.document.getElementById("note")!.textContent).toMatch(/^There is no page "(nowhere|localnews)" here, so this is the front page\.$/);
      expect(window.document.querySelector(".masthead h1")!.textContent).toBe("Front Page");
      expect(window.document.getElementById("source-example")).not.toBeNull();
    }
  });

  it("on the hosted mirror, takes the page from its path and links each by its path", async () => {
    const { window, calls } = await openAt("https://mirror.example.test/localnews", {}, {}, true);
    expect(calls.map((c) => c.path)).toEqual(["/api/pages/localnews", "/api/pages/localnews/calendar"]);
    expect(switchLine(window)).toEqual([
      ["a", "Front Page", "/frontpage"],
      ["span", "Local News", null],
    ]);
    expect(window.document.title).toBe("Local News");
    // A path the daemon lists but cannot be one segment is never linked as given.
    const odd = await openAt("https://mirror.example.test/frontpage", { pages: [PAGES[0]!, { id: "localnews", label: "Local News", path: "//evil.test/x" }] }, {}, true);
    expect(odd.calls[0]!.path).toBe("/api/front");
    expect(switchLine(odd.window)[1]).toEqual(["a", "Local News", "/frontpage"]);
  });
});

/* ---------- the one page, as the page draws it ---------- */

describe("the one page, on the page", () => {
  const item = (n: number, source: string, extra: Record<string, unknown> = {}) => ({
    source,
    label: source === "a" ? "Paper A" : "Paper B",
    url: `https://www.example.test/${source}/${n}`,
    text: `The page's own words ${n}`,
    headline: `Headline ${n}`,
    why: `Why ${n} is here.`,
    fresh: true,
    throughVia: false,
    ...extra,
  });
  const onePage = (over: Record<string, unknown> = {}) => ({
    day: "2026-10-04",
    generatedAt: "2026-10-04T09:20:00.000Z",
    model: "gemini-2.5-flash",
    pageSize: 4,
    pool: 120,
    sources: ["a", "b"],
    missing: ["c"],
    taste: { sampled: 40, of: 523 },
    making: false,
    splash: [item(1, "a", { headline: "BIG ONE" })],
    picks: [item(2, "b", { rank: "title", fresh: false }), item(3, "a", { rank: "lower" }), item(4, "b", { rank: "caps" }), item(5, "a", { rank: "title" }), item(6, "b", { rank: "title" })],
    ...over,
  });
  const sources = () => [
    sourceOf({ id: "a", label: "Paper A", newSinceYesterday: 30 }),
    sourceOf({ id: "b", label: "Paper B", newSinceYesterday: 12 }),
    sourceOf({ id: "c", label: "Paper C", state: "failed" }),
  ];

  it("replaces the sources in Drudge: one section, a page's worth, by rank, each headline's publication after it", async () => {
    const window = await open({ sources: sources(), onePage: onePage() });
    const doc = window.document;
    expect([...doc.querySelectorAll("section.source")].map((s) => s.id)).toEqual(["source-one-page"]);
    expect(doc.querySelector(".dg-splash-top a")!.textContent).toBe("BIG ONE");
    // No line under a headline: its publication is in the pop-up (24 November 2026).
    expect(doc.querySelector(".dg-src")).toBeNull();
    expect((doc.querySelector(".dg-splash-top a") as HTMLAnchorElement).title).toBe("");
    // pageSize 4: the splash and three picks, the caps one first; the fourth and fifth picks wait below the page.
    const below = [...doc.querySelectorAll(".dg-grid .dg-item a")].map((a) => a.textContent);
    expect(below).toEqual(["Headline 4", "Headline 2...", "Headline 3..."]);

    const head = doc.querySelector("#source-one-page .read")!.textContent!;
    expect(head).toContain("4 of 120 stories from 2 sources");
    expect(head).toContain("weighed against 40 of 523 saved articles");
    expect(doc.querySelector("#source-one-page .quiet")!.textContent).toBe("Not in it, not read today: Paper C");
  });

  it("says that 300 is a sample where the taste is one another machine sent (card TS1), and says it of no other", async () => {
    const window = await open({ sources: sources(), onePage: onePage({ taste: { sampled: 40, of: 300, sample: true } }) });
    expect(window.document.querySelector("#source-one-page .read")!.textContent).toContain("weighed against 40 of 300 saved articles (a sample, sent here by another machine)");
    const own = await open({ sources: sources(), onePage: onePage() });
    expect(own.document.querySelector("#source-one-page .read")!.textContent).not.toContain("a sample");
  });

  it("opens a pop-up with the publication, its own headline and why, by hover, focus or a long press", async () => {
    const window = await open({ sources: sources(), onePage: onePage() });
    const doc = window.document;
    const link = doc.querySelector(".dg-grid .dg-item a") as HTMLAnchorElement;
    const popup = () => doc.getElementById("op-popup") as HTMLElement | null;
    link.dispatchEvent(new window.MouseEvent("mouseenter"));
    expect(popup()!.hidden).toBe(false);
    expect([...popup()!.children].map((c) => c.textContent)).toEqual(["Paper B", "The page's own words 4", "Why 4 is here."]);
    expect(link.getAttribute("aria-describedby")).toBe("op-popup");
    link.dispatchEvent(new window.MouseEvent("mouseleave"));
    expect(popup()!.hidden).toBe(true);
    // A mouse's right-click keeps the browser's menu.
    const right = new window.MouseEvent("contextmenu", { cancelable: true });
    link.dispatchEvent(right);
    expect(right.defaultPrevented).toBe(false);
    expect(popup()!.hidden).toBe(true);
    // A finger's long press (Android Chrome: touchstart, then contextmenu) opens the pop-up in place of the link menu.
    link.dispatchEvent(new window.Event("touchstart", { bubbles: true }));
    const press = new window.MouseEvent("contextmenu", { cancelable: true });
    link.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(popup()!.hidden).toBe(false);
    // A touch elsewhere puts it away.
    doc.body.dispatchEvent(new window.Event("touchstart", { bubbles: true }));
    expect(popup()!.hidden).toBe(true);
    link.dispatchEvent(new window.FocusEvent("focus"));
    expect(popup()!.hidden).toBe(false);
    link.dispatchEvent(new window.FocusEvent("blur"));
    expect(popup()!.hidden).toBe(true);
    // Escape closes it.
    link.dispatchEvent(new window.MouseEvent("mouseenter"));
    doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    expect(popup()!.hidden).toBe(true);
    // A touch on one headline does not take the menu from a right-click on another (rvF3).
    const other = doc.querySelectorAll(".dg-grid .dg-item a")[1] as HTMLAnchorElement;
    link.dispatchEvent(new window.Event("touchstart", { bubbles: true }));
    const elsewhere = new window.MouseEvent("contextmenu", { cancelable: true });
    other.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
  });

  it("closes the pop-up when the page redraws under it", async () => {
    const window = await open({ sources: sources(), onePage: onePage() });
    const doc = window.document;
    (doc.querySelector(".dg-grid .dg-item a") as HTMLAnchorElement).dispatchEvent(new window.MouseEvent("mouseenter"));
    expect(doc.getElementById("op-popup")!.hidden).toBe(false);
    // Any redraw: a format switched there and back.
    (doc.getElementById("format-articles") as HTMLButtonElement).click();
    expect(doc.getElementById("op-popup")!.hidden).toBe(true);
  });

  it("shows only the page's own new headlines under New only, with no refill, counted against the pool", async () => {
    const window = await open({ sources: sources(), onePage: onePage() }, undefined, { "onebrowser.front.newOnly": "1" });
    const doc = window.document;
    const below = [...doc.querySelectorAll(".dg-grid .dg-item a")].map((a) => a.textContent);
    // The page's own three below the splash are 2, 3 and 4; 2 is not new, and 5 and 6 below the page never come up.
    expect(below).toEqual(["Headline 4", "Headline 3..."]);
    expect(doc.querySelector("#source-one-page .read")!.textContent).toContain("3 of 120 stories from 2 sources");
  });

  it("shows at least one headline of every source, swapped in for the lowest-ranked of a source with more", async () => {
    const window = await open({
      sources: sources(),
      onePage: onePage({
        sources: ["a", "b", "c"],
        splash: [item(1, "a", { headline: "BIG ONE" })],
        picks: [
          item(2, "a", { rank: "title" }),
          item(3, "b", { rank: "title" }),
          item(4, "a", { rank: "title" }),
          item(5, "a", { rank: "title" }),
          item(6, "c", { rank: "title", label: "Paper C", fresh: false }),
          item(7, "c", { rank: "title", label: "Paper C" }),
        ],
      }),
    });
    const below = () => [...window.document.querySelectorAll(".dg-grid .dg-item a")].map((a) => a.textContent);
    // pageSize 4: the splash and three; c's best (6) replaces a's lowest-ranked (4), and the ranking's order holds.
    expect(below()).toEqual(["Headline 2...", "Headline 3...", "Headline 6..."]);
  });

  it("never takes a source's only headline to make room: the lowest-ranked of a source with more goes", async () => {
    const window = await open({
      sources: sources(),
      onePage: onePage({
        sources: ["a", "b", "c"],
        splash: [item(1, "a", { headline: "BIG ONE" })],
        picks: [item(2, "a", { rank: "title" }), item(4, "a", { rank: "title" }), item(3, "b", { rank: "title" }), item(6, "c", { rank: "title", label: "Paper C" })],
      }),
    });
    const below = [...window.document.querySelectorAll(".dg-grid .dg-item a")].map((a) => a.textContent);
    // b's 3 is the lowest-ranked on the page but b's only: a's 4 goes instead.
    expect(below).toEqual(["Headline 2...", "Headline 3...", "Headline 6..."]);
  });

  it("makes the every-source swap on the whole page first, then New only filters it", async () => {
    const window = await open(
      {
        sources: sources(),
        onePage: onePage({
          sources: ["a", "b", "c"],
          splash: [item(1, "a", { headline: "BIG ONE" })],
          picks: [item(2, "a", { rank: "title" }), item(3, "a", { rank: "title" }), item(4, "a", { rank: "title" }), item(5, "b", { rank: "title", fresh: false }), item(6, "c", { rank: "title", fresh: false }), item(7, "c", { rank: "title" })],
        }),
      },
      undefined,
      { "onebrowser.front.newOnly": "1" },
    );
    // The whole page: 1, then 2, 5 and 6 (b's and c's swapped in for a's 4 and 3); of those, 1 and 2 are new.
    const below = [...window.document.querySelectorAll(".dg-grid .dg-item a")].map((a) => a.textContent);
    expect(below).toEqual(["Headline 2..."]);
    expect(window.document.querySelector(".dg-splash-top a")!.textContent).toBe("BIG ONE");
  });

  it("leaves every other format, and a day with no one page, to the sources", async () => {
    let window = await open({ sources: sources(), onePage: null });
    expect([...window.document.querySelectorAll("section.source")].map((s) => s.id)).toEqual(["source-a", "source-b", "source-c"]);
    window = await open({ sources: sources(), onePage: onePage() }, undefined, { "onebrowser.front.format": "articles" });
    expect(window.document.getElementById("source-one-page")).toBeNull();
    expect(window.document.querySelectorAll("section.source")).toHaveLength(3);
  });
});
