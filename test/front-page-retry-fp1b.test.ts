/**
 * Card FP1b (the manager, 23 December 2026): a front page source whose attempt of the day failed with nothing having left this machine (the name never looked up, no
 * network; or a model call that never got out: `reachOf`) is tried once more, about 15 minutes later the same day. A reset, a timeout, a TLS error, any answer from a
 * site, a wall or a pace is not: no site gets a second visit. Capture and model are faked; the store is real (in memory), the files real (a temporary directory).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";
import { FrontPageFiles, type Capture } from "../src/front-page/files.ts";
import { FrontPageRunner, RETRY_AFTER_MS } from "../src/front-page/runner.ts";
import { callGemini, ModelError, organise } from "../src/front-page/model.ts";
import type { FrontPageConfig } from "../src/config/schema.ts";
import type { Registry } from "../src/registry/index.ts";
import type { CaptureOutcome } from "../src/front-page/capture.ts";

const SOURCES = ["alpha", "bravo", "charlie"].map((id) => ({ id, label: id.toUpperCase(), profile: `p-${id}`, url: `https://${id}.example.test/` }));
const block = (): FrontPageConfig =>
  ({ enabled: true, hour: 5, timezone: "America/New_York", model: "gemini-2.5-flash", api_key: "env:GEMINI_API_KEY", thinking_budget: 1024, max_input_bytes: 300_000, background_bytes: 60_000, retention_days: 7, redact: [], sources: SOURCES }) as FrontPageConfig;
const DAY = "2026-10-04";
const captureOf = (source: string): Capture => ({
  source, url: `https://${source}.example.test/`, finalUrl: `https://${source}.example.test/`, title: source, capturedAt: `${DAY}T09:00:00.000Z`, text: `${DAY} ⟦1⟧ story`,
  links: [{ n: 1, url: `https://${source}.example.test/2026/10/04/a-b-c`, text: "story" }], bytes: 20, truncated: false, scroll: { steps: 2, settled: true },
});
const AT_FIVE = new Date("2026-10-04T09:00:00Z"); // 05:00 in New York
const at = (minutes: number) => new Date(AT_FIVE.getTime() + minutes * 60_000);

let root: string;
let store: Store;
let files: FrontPageFiles;
let events: { type: string; msg: string }[];
let registry: Registry;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "front-retry-"));
  store = new Store(":memory:");
  files = new FrontPageFiles(join(root, "front-page"));
  events = [];
  registry = { store, record: (e: { type: string; msg: string }) => events.push(e) } as unknown as Registry;
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const NEVER = "fetch: page.goto: net::ERR_NAME_NOT_RESOLVED at https://alpha.example.test/";
const failed = (reason: string): CaptureOutcome => ({ state: "failed", reason, capture: null, woke: false });

function runner(over: { capture?: (id: string, attempt: number) => CaptureOutcome; organise?: (label: string, attempt: number) => Error | undefined; now?: () => Date; identityBlocked?: (profile: string) => boolean; jobBlocked?: () => string | null; scheduledDay?: string } = {}) {
  const reads: string[] = [];
  const models: string[] = [];
  const r = new FrontPageRunner({
    registry,
    files,
    secrets: { resolve: async () => "zz-key" },
    block: () => block(),
    now: over.now ?? (() => AT_FIVE),
    ...(over.identityBlocked ? { identityBlocked: over.identityBlocked } : {}),
    ...(over.jobBlocked ? { jobBlocked: over.jobBlocked } : {}),
    capture: (async (_deps: unknown, _block: unknown, source: { id: string }, day: string) => {
      reads.push(source.id);
      const outcome = (over.capture ?? ((id: string): CaptureOutcome => ({ state: "ok", reason: null, capture: captureOf(id), woke: false })))(source.id, reads.filter((x) => x === source.id).length);
      if (outcome.capture) files.writeCapture(day, outcome.capture);
      return outcome;
    }) as never,
    organise: (async (input: { label: string; capture: Capture }) => {
      models.push(input.label);
      const bad = over.organise?.(input.label, models.filter((x) => x === input.label).length);
      if (bad) throw bad;
      return {
        output: { source: input.capture.source, model: "gemini-2.5-flash", thinkingBudget: 1024, generatedAt: "x", articles: [{ n: 1, line: "a line" }], drudge: { splash: [], rows: [], singles: [] } },
        usage: { promptTokens: 1, outputTokens: 1, thinkingTokens: 1 }, latencyMs: 1, dropped: 0, shapeBent: 0, narrativeCoverage: 1, backgroundBytes: 1,
      };
    }) as never,
  });
  // The day's scheduled run is taken as made (by the run each test starts), so a tick answers only for the second tries.
  r.noteScheduled(over.scheduledDay ?? DAY);
  return { r, reads, models };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

describe("a request that never left this machine is tried once more (card FP1b)", () => {
  it("tries the source again 15 minutes later, the same day, and only that source", async () => {
    let now = AT_FIVE;
    const { r, reads } = runner({ now: () => now, capture: (id, n) => (id === "alpha" && n === 1 ? failed(NEVER) : { state: "ok", reason: null, capture: captureOf(id), woke: false }) });
    await r.runAll("schedule");
    expect(reads).toEqual(["alpha", "bravo", "charlie"]);
    expect(store.latestFrontPageRun("alpha", DAY)).toMatchObject({ state: "failed" });
    expect(events.filter((e) => e.type === "front_page.retry_planned").map((e) => e.msg)).toEqual([expect.stringMatching(/^alpha: its request never left this machine/)]);
    // Not before its time.
    now = at(RETRY_AFTER_MS / 60_000 - 1);
    expect(await r.tick()).toBe(false);
    now = at(RETRY_AFTER_MS / 60_000);
    expect(await r.tick()).toBe(true);
    await settle();
    expect(reads).toEqual(["alpha", "bravo", "charlie", "alpha"]);
    expect(store.latestFrontPageRun("alpha", DAY)).toMatchObject({ state: "ok" });
    expect(store.latestFrontPageRun("alpha", DAY)!.reason).toMatch(/second try, the first never left this machine/);
    expect(events.filter((e) => e.type === "front_page.retry")).toHaveLength(1);
    // The one second try is the last: nothing is due afterwards.
    now = at(60);
    expect(await r.tick()).toBe(false);
  });

  it("does not try a third time when the second also never left, and says nothing more", async () => {
    let now = AT_FIVE;
    const { r, reads } = runner({ now: () => now, capture: (id) => (id === "alpha" ? failed(NEVER) : { state: "ok", reason: null, capture: captureOf(id), woke: false }) });
    await r.runAll("schedule");
    now = at(15);
    expect(await r.tick()).toBe(true);
    await settle();
    expect(reads.filter((x) => x === "alpha")).toHaveLength(2);
    for (const m of [16, 30, 45, 120]) {
      now = at(m);
      expect(await r.tick()).toBe(false);
    }
    expect(reads.filter((x) => x === "alpha")).toHaveLength(2);
    expect(events.filter((e) => e.type === "front_page.retry_planned")).toHaveLength(1);
  });

  it("never for a reset, a timeout, a TLS error, a refusal, an answer, a wall, a pace or a failure that says nothing", async () => {
    const reasons: [string, CaptureOutcome][] = [
      ["reset", failed("fetch: page.goto: net::ERR_CONNECTION_RESET at https://alpha.example.test/")],
      ["timeout", failed("fetch: page.goto: Timeout 30000ms exceeded.")],
      ["TLS", failed("fetch: page.goto: net::ERR_SSL_PROTOCOL_ERROR at https://alpha.example.test/")],
      ["refused", failed("fetch: page.goto: net::ERR_CONNECTION_REFUSED at https://alpha.example.test/")],
      ["address unreachable", failed("fetch: page.goto: net::ERR_ADDRESS_UNREACHABLE at https://alpha.example.test/")],
      ["no story links", failed("no story links were found on the page")],
      ["no answer", failed("no answer")],
      ["a wall", { state: "walled", reason: "a captcha on alpha", capture: null, woke: false }],
      ["a wall quoting the name error", { state: "walled", reason: NEVER, capture: null, woke: false }],
      ["a pace", { state: "skipped", reason: `paced: ${NEVER}`, capture: null, woke: false }],
    ];
    for (const [name, outcome] of reasons) {
      events.length = 0;
      store.close();
      store = new Store(":memory:");
      registry = { store, record: (e: { type: string; msg: string }) => events.push(e) } as unknown as Registry;
      let now = AT_FIVE;
      const { r, reads } = runner({ now: () => now, capture: (id) => (id === "alpha" ? outcome : { state: "ok", reason: null, capture: captureOf(id), woke: false }) });
      await r.runAll("schedule");
      now = at(20);
      expect(await r.tick(), name).toBe(false);
      expect(reads.filter((x) => x === "alpha"), name).toHaveLength(1);
      expect(events.filter((e) => e.type.startsWith("front_page.retry")), name).toEqual([]);
    }
  });

  it("a model call that never got out is made again from the saved capture: the site is not visited again", async () => {
    let now = AT_FIVE;
    const { r, reads, models } = runner({ now: () => now, organise: (label, n) => (label === "BRAVO" && n === 1 ? new ModelError("the model could not be reached: fetch failed", true, "never_reached") : undefined) });
    await r.runAll("schedule");
    expect(store.latestFrontPageRun("bravo", DAY)).toMatchObject({ state: "failed" });
    expect(events.filter((e) => e.type === "front_page.retry_planned").map((e) => e.msg)).toEqual([expect.stringMatching(/^bravo: its model call never left this machine/)]);
    now = at(15);
    expect(await r.tick()).toBe(true);
    await settle();
    expect(reads).toEqual(["alpha", "bravo", "charlie"]);
    expect(models.filter((x) => x === "BRAVO")).toHaveLength(2);
    expect(models.filter((x) => x === "ALPHA")).toHaveLength(1);
    expect(store.latestFrontPageRun("bravo", DAY)).toMatchObject({ state: "ok" });
    expect(files.readOutput(DAY, "bravo")!.articles).toHaveLength(1);
  });

  it("a model call with an answer, or one that may have been heard (a timeout, a reset), is not made again", async () => {
    for (const error of [new ModelError("the model answered HTTP 500"), new ModelError("the model did not answer within 120 s", true), new ModelError("the model could not be reached: read ECONNRESET", true, "ambiguous"), new Error("anything else")]) {
      events.length = 0;
      store.close();
      store = new Store(":memory:");
      registry = { store, record: (e: { type: string; msg: string }) => events.push(e) } as unknown as Registry;
      let now = AT_FIVE;
      const { r, models } = runner({ now: () => now, organise: (label) => (label === "BRAVO" ? error : undefined) });
      await r.runAll("schedule");
      now = at(20);
      expect(await r.tick(), error.message).toBe(false);
      expect(models.filter((x) => x === "BRAVO")).toHaveLength(1);
      expect(events.filter((e) => e.type.startsWith("front_page.retry"))).toEqual([]);
    }
  });

  it("waits while the identity is held elsewhere or the job is, and goes when it can; a day gone drops it", async () => {
    let now = AT_FIVE;
    let held = false;
    let job: string | null = null;
    const { r, reads } = runner({ now: () => now, identityBlocked: (profile) => held && profile === "p-alpha", jobBlocked: () => job, capture: (id, n) => (id === "alpha" && n === 1 ? failed(NEVER) : { state: "ok", reason: null, capture: captureOf(id), woke: false }) });
    await r.runAll("schedule");
    held = true;
    now = at(20);
    expect(await r.tick()).toBe(false);
    held = false;
    job = "linuxbox";
    expect(await r.tick()).toBe(false);
    job = null;
    // The job coming back here is a catch-up first; either way alpha is read once more, not twice.
    await r.tick();
    await settle();
    await r.tick();
    await settle();
    expect(reads.filter((x) => x === "alpha")).toHaveLength(2);

    // A try that falls due after midnight in the page's zone is dropped, and the next day's own run is the day's first.
    events.length = 0;
    now = new Date("2026-10-05T03:50:00Z"); // 23:50 the 4th, New York
    const second = runner({ now: () => now, scheduledDay: "2026-10-05", capture: (id) => (id === "alpha" ? failed(NEVER) : { state: "ok", reason: null, capture: captureOf(id), woke: false }) });
    await second.r.runAll("refresh");
    expect(events.filter((e) => e.type === "front_page.retry_planned")).toHaveLength(1);
    now = new Date("2026-10-05T04:10:00Z"); // 00:10 the 5th
    expect(await second.r.tick()).toBe(false);
    expect(second.reads.filter((x) => x === "alpha")).toHaveLength(1);
  });
});

describe("yesterday's second try is not today's (card FP1b)", () => {
  it("a model retry left over from the 4th does not make a run of the 5th skip the site's read", async () => {
    let now = new Date("2026-10-05T03:50:00Z"); // 23:50 the 4th, New York
    const { r, reads, models } = runner({ now: () => now, scheduledDay: "2026-10-05", organise: (label, n) => (label === "BRAVO" && n === 1 ? new ModelError("the model could not be reached: fetch failed", true, "never_reached") : undefined) });
    await r.runAll("refresh");
    expect(events.filter((e) => e.type === "front_page.retry_planned")).toHaveLength(1);
    now = new Date("2026-10-05T10:00:00Z"); // 06:00 the 5th, past its 15 minutes
    await r.runAll("refresh");
    // The 5th's run reads every source from its site: bravo's saved capture is the 4th's, not used.
    expect(reads.filter((x) => x === "bravo")).toHaveLength(2);
    expect(models.filter((x) => x === "BRAVO")).toHaveLength(2);
    // And its row is an ordinary one, not marked as a second try.
    expect(store.latestFrontPageRun("bravo", "2026-10-05")).toMatchObject({ state: "ok", reason: null });
  });
});

describe("the model call says whether it never got out (card FP1b)", () => {
  const call = (fetch: typeof globalThis.fetch, timeoutMs?: number) => callGemini({ apiKey: "k", model: "m", thinkingBudget: 0, system: "s", user: "u", fetch, ...(timeoutMs ? { timeoutMs } : {}) }).catch((e: unknown) => e as ModelError);
  const coded = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
  it("never_reached for a name not found and no route; ambiguous for everything else", async () => {
    for (const code of ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH"]) expect(await call(async () => { throw coded(code); }), code).toMatchObject({ network: true, reach: "never_reached" });
    for (const code of ["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "CERT_HAS_EXPIRED", "EHOSTUNREACH"]) expect(await call(async () => { throw coded(code); }), code).toMatchObject({ network: true, reach: "ambiguous" });
    expect(await call(async () => new Response(JSON.stringify({ error: { message: "bad" } }), { status: 500 }))).toMatchObject({ network: false, reach: "ambiguous" });
  });
  it("keeps the verdict through its own one retry: two lookups that failed are still never_reached, one reset in between is not", async () => {
    const input = (fetch: typeof globalThis.fetch) => ({ apiKey: "k", model: "m", thinkingBudget: 0, label: "ALPHA", capture: captureOf("alpha"), yesterday: null, backgroundBytes: 10, fetch, retryWaitMs: 0 });
    const twice = await organise(input(async () => { throw coded("ENOTFOUND"); })).catch((e: unknown) => e as ModelError);
    expect(twice).toMatchObject({ reach: "never_reached", network: true });
    expect((twice as ModelError).message).toMatch(/after one retry/);
    let n = 0;
    const mixed = await organise(input(async () => { throw coded(++n === 1 ? "ENOTFOUND" : "ECONNRESET"); })).catch((e: unknown) => e as ModelError);
    expect(mixed).toMatchObject({ reach: "ambiguous", network: true });
  });
  it("a timeout of our own is ambiguous even where the error names the lookup", async () => {
    const slow = ((_url: string, init: { signal: AbortSignal }) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(coded("ENOTFOUND"))))) as unknown as typeof fetch;
    expect(await call(slow, 20)).toMatchObject({ network: true, reach: "ambiguous" });
  });
});
