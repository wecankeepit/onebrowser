/**
 * Card SP1b (contract proposals/ia-save.md): the held-open `ia_save` route, against a fake Save Page Now 2 server on 127.0.0.1 (the daemon's own
 * client goes over a real socket, so the headers and the form body are what the Archive would be sent). No archive.org address, no key and no
 * browser is touched: the keys are made-up strings that the tests then look for in every answer and event.
 */
import { ARCHIVE_GAP_MS } from "../src/home-archive/index.ts";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { PacedError } from "../src/policy/pacing.ts";
import { SpnClient } from "../src/ia-save/client.ts";
import { POLL_GAP_MS, makeIaSaveRoute, memoryLedger, nextLocalMidnight, SAVE_GAP_MS, SAVES_PER_DAY, SaveBudget, SaveStopped, URL_PER_DAY, type SaveStep } from "../src/ia-save/route.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 22, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const ACCESS = "ACCESSkey1234abcd";
const SECRET = "EXAMPLeey5678efgh";
const JOB = "ac58789b-f3ca-48d0-9ea6-1d1225e98695";
const ok = { status: "success", job_id: JOB, original_url: "https://example.com/final", timestamp: "20261222120005", duration_sec: 6.2 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => vi.useRealTimers());

interface Sent {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}
type Answer = { status?: number; json?: unknown; headers?: Record<string, string> };

/** A scripted SPN2: answers by `METHOD path` from a queue; an unscripted call is a 500 and is recorded. */
async function spn(script: Record<string, Answer[]>) {
  const sent: Sent[] = [];
  const server: Server = createServer((request: IncomingMessage, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const path = (request.url ?? "").split("?")[0]!;
      sent.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers, body });
      const answer = script[`${request.method} ${path}`]?.shift() ?? { status: 500, json: { message: "unscripted" } };
      response.writeHead(answer.status ?? 200, { "content-type": "application/json", ...(answer.headers ?? {}) });
      response.end(JSON.stringify(answer.json ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { sent, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((resolve) => void server.close(() => resolve())) };
}

function registryWith(store = new Store(":memory:")) {
  const config = parseConfig(yaml(baseConfig() as any));
  return new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
}

const servers: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** The route over a fake server, with a budget that records its steps and moves the clock 5 s on a poll (so a run can end). */
async function rig(script: Record<string, Answer[]>, options: { keys?: boolean; maxRunMs?: number; registry?: Registry; signedIn?: string[] } = {}) {
  const server = await spn(script);
  servers.push(server);
  const registry = options.registry ?? registryWith();
  const events: Array<{ level: string; type: string; msg: string }> = [];
  const steps: SaveStep[] = [];
  let offset = 0;
  const ledger = memoryLedger();
  const client = new SpnClient({
    fetch: (url, init) => fetch(url, init as RequestInit) as never,
    keys: async () => (options.keys === false ? null : { access: ACCESS, secret: SECRET }),
    version: "0.1.0",
    baseUrl: server.baseUrl,
    timeoutMs: 5_000,
  });
  const route = makeIaSaveRoute({
    client,
    budget: {
      step: async (step) => {
        steps.push(step);
        if (step === "poll") at((offset += POLL_GAP_MS));
      },
    },
    archive: registry.homeArchive,
    ledger,
    hasKeys: async () => options.keys !== false,
    policy: () => ({ signedInDomains: options.signedIn ?? ["nytimes.com"], ownHosts: [] }),
    record: (event) => events.push(event),
    maxRunMs: options.maxRunMs ?? 130_000,
  });
  const run = (body: Record<string, unknown>, signal = new AbortController().signal, isCancelled?: () => Promise<boolean | null>) => route.handle({ body }, signal, isCancelled);
  return { run, sent: server.sent, events, steps, ledger, registry };
}

const URL1 = "https://example.com/article";
const ask = (url = URL1, extra: Record<string, unknown> = {}) => ({ url, why: "a cite", ...extra });
const everything = (value: unknown) => JSON.stringify(value);

describe("a capture, held open until the Archive has made it", () => {
  it("asks once with the fixed fields, polls until the status is a success, and answers with the Wayback URL", async () => {
    const { run, sent, steps, events } = await rig({
      "GET /save/status/user": [{ json: { available: 5, processing: 0 } }],
      "POST /save": [{ json: { url: URL1, job_id: JOB } }],
      [`GET /save/status/${JOB}`]: [{ json: { status: "pending", job_id: JOB, resources: [] } }, { json: { status: "pending", job_id: JOB } }, { json: ok }],
    });
    const answer = await run(ask(URL1, { fresh: 3_600 }));
    expect(answer).toEqual({
      ok: true,
      url: URL1,
      job_id: JOB,
      status: "success",
      capture: { timestamp: "20261222120005", wayback: "https://web.archive.org/web/20261222120005/https://example.com/final", final_url: "https://example.com/final" },
      cached: false,
      why: "a cite",
    });
    expect(steps).toEqual(["status", "capture", "poll", "poll", "poll"]);
    expect(sent.map((s) => `${s.method} ${s.url.split("?")[0]}`)).toEqual(["GET /save/status/user", "POST /save", `GET /save/status/${JOB}`, `GET /save/status/${JOB}`, `GET /save/status/${JOB}`]);
    const post = sent[1]!;
    expect(post.headers["authorization"]).toBe(`LOW ${ACCESS}:${SECRET}`);
    expect(post.headers["user-agent"]).toBe("onebrowser/0.1.0");
    expect([...new URLSearchParams(post.body).keys()].sort()).toEqual(["if_not_archived_within", "js_behavior_timeout", "skip_first_archive", "url"]);
    for (const name of ["capture_cookie", "use_user_agent", "target_username", "target_password", "capture_all", "capture_outlinks", "capture_screenshot"]) expect(post.body).not.toContain(name);
    expect(events.map((e) => e.type)).toEqual(["ia_save.captured"]);
    expect(everything([answer, events])).not.toMatch(new RegExp(`${ACCESS}|${SECRET}`));
  });

  it("answers a capture the Archive had recently as cached, with no polling", async () => {
    const { run, steps } = await rig({
      "GET /save/status/user": [{ json: { available: 5, processing: 0 } }],
      "POST /save": [{ json: ok }],
    });
    expect(await run(ask(URL1, { fresh: 86_400 }))).toMatchObject({ ok: true, cached: true, capture: { timestamp: "20261222120005" } });
    expect(steps).toEqual(["status", "capture"]);
  });

  it("when the run is spent answers `timeout` with the job id, and `{job_id}` resumes it without a new capture", async () => {
    const { run, sent } = await rig(
      {
        "GET /save/status/user": [{ json: { available: 5, processing: 1 } }],
        "POST /save": [{ json: { url: URL1, job_id: JOB } }],
        [`GET /save/status/${JOB}`]: [{ json: { status: "pending", job_id: JOB } }, { json: { status: "pending", job_id: JOB } }, { json: { status: "pending", job_id: JOB } }, { json: ok }],
      },
      { maxRunMs: 12_000 },
    );
    const first = await run(ask());
    expect(first).toMatchObject({ ok: false, error: { code: "timeout", job_id: JOB, retryAfterSec: 30 } });
    const posts = () => sent.filter((s) => s.method === "POST").length;
    expect(posts()).toBe(1);
    at(60_000);
    const resumed = await run({ job_id: JOB, why: "again" });
    expect(resumed).toMatchObject({ ok: true, url: "https://example.com/final", cached: false, why: "again", capture: { timestamp: "20261222120005" } });
    expect(posts()).toBe(1);
    expect(sent.filter((s) => s.url.includes("status/user"))).toHaveLength(1);
  });

  it("ends a held request that was cancelled or aborted, with the job id, and leaves the capture to go on", async () => {
    const script = () => ({
      "GET /save/status/user": [{ json: { available: 5, processing: 0 } }],
      "POST /save": [{ json: { url: URL1, job_id: JOB } }],
    });
    const a = await rig(script());
    expect(await a.run(ask(), new AbortController().signal, async () => true)).toMatchObject({ ok: false, error: { code: "timeout", job_id: JOB } });
    const controller = new AbortController();
    controller.abort();
    const b = await rig(script());
    expect(await b.run(ask(), controller.signal)).toMatchObject({ ok: false, error: { code: "timeout", job_id: JOB } });
    expect(b.sent.filter((s) => s.url.includes(`status/${JOB}`))).toHaveLength(0);
  });

  it("answers a job the Archive no longer holds as not_found", async () => {
    const { run } = await rig({ [`GET /save/status/${JOB}`]: [{ status: 404, json: { message: "no such job" } }] });
    expect(await run({ job_id: JOB, why: "w" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("refusals and the checks before any call", () => {
  it("refuses by name before taking a slot or sending anything, whatever the address", async () => {
    const { run, sent, steps } = await rig({});
    const cases: Array<[string, string]> = [
      ["http://localhost:7700/", "private_host"],
      ["https://www.nytimes.com/2026/x.html", "signed_in_site"],
      ["https://archive.org/details/x", "signed_in_site"],
      ["https://web.archive.org/web/2020/https://example.com/", "archive_host"],
      ["https://example.com/a?access_token=abc", "url_looks_private"],
      ["https://user:pw@example.com/", "bad_request"],
    ];
    for (const [url, code] of cases) expect(await run(ask(url)), url).toMatchObject({ ok: false, error: { code } });
    expect(await run({ why: "w" })).toMatchObject({ error: { code: "bad_request" } });
    expect(sent).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("answers not_enabled with no keys named, and sends nothing", async () => {
    const { run, sent, steps } = await rig({}, { keys: false });
    expect(await run(ask())).toMatchObject({ ok: false, error: { code: "not_enabled" } });
    expect(sent).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("waits when his account has no capture session free, and takes no capture slot", async () => {
    const { run, steps, sent } = await rig({ "GET /save/status/user": [{ json: { available: 0, processing: 8 } }] });
    expect(await run(ask())).toMatchObject({ ok: false, error: { code: "rate_limited", retryAfterSec: 30 } });
    expect(steps).toEqual(["status"]);
    expect(sent).toHaveLength(1);
  });

  it("allows the same address twice a day, refuses the third until tomorrow, and the next day it is allowed again", async () => {
    const { run, sent, ledger } = await rig({
      "GET /save/status/user": [...Array(4)].map(() => ({ json: { available: 5, processing: 0 } })),
      "POST /save": [...Array(4)].map(() => ({ json: ok })),
    });
    expect(await run(ask())).toMatchObject({ ok: true });
    at(60_000);
    expect(await run(ask(URL1 + "#top"))).toMatchObject({ ok: true });
    at(120_000);
    const third = await run(ask());
    expect(third).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect((third as any).error.retryAfterSec).toBe(Math.ceil((nextLocalMidnight(BASE + 120_000) - (BASE + 120_000)) / 1000));
    expect(sent.filter((s) => s.method === "POST")).toHaveLength(URL_PER_DAY);
    expect(await run(ask("https://example.com/other"))).toMatchObject({ ok: true });
    at(24 * 3_600_000 + 60_000);
    expect(await run(ask())).toMatchObject({ ok: true });
    expect(ledger.urlToday("https://example.com/article", BASE + 24 * 3_600_000 + 60_000)).toBe(1);
  });
});

describe("what the Archive's answers stop", () => {
  const user = { "GET /save/status/user": [{ json: { available: 5, processing: 0 } }] };

  it("an HTTP 429 stops the one budget, for the Archive's Retry-After where it is longer than the hour, and the next request is refused without a call", async () => {
    const { run, sent, registry } = await rig({ ...user, "POST /save": [{ status: 429, headers: { "retry-after": "7200" } }] });
    const answer = await run(ask());
    expect(answer).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect((answer as any).error.retryAfterSec).toBe(7_200);
    expect(registry.homeArchive.pausedUntil(Date.now())).toBe(BASE + 7_200_000);
    const calls = sent.length;
    expect(await run(ask("https://example.com/b"))).toMatchObject({ ok: false, error: { code: "rate_limited", retryAfterSec: 7_200 } });
    expect(sent).toHaveLength(calls);
  });

  it("three server errors in a row stop it; a success between them does not", async () => {
    const { run, registry } = await rig({ "GET /save/status/user": [{ status: 503 }, { status: 502 }, { json: { available: 5, processing: 0 } }, { status: 500 }, { status: 504 }, { status: 503 }] , "POST /save": [{ json: ok }] });
    expect(await run(ask("https://example.com/1"))).toMatchObject({ error: { code: "upstream" } });
    expect(await run(ask("https://example.com/2"))).toMatchObject({ error: { code: "upstream" } });
    expect(registry.homeArchive.pausedUntil(Date.now())).toBe(0);
    expect(await run(ask("https://example.com/3"))).toMatchObject({ ok: true });
    expect(await run(ask("https://example.com/4"))).toMatchObject({ error: { code: "upstream" } });
    expect(await run(ask("https://example.com/5"))).toMatchObject({ error: { code: "upstream" } });
    expect(registry.homeArchive.pausedUntil(Date.now())).toBe(0);
    expect(await run(ask("https://example.com/6"))).toMatchObject({ error: { code: "rate_limited" } });
    expect(registry.homeArchive.pausedUntil(Date.now())).toBeGreaterThan(Date.now());
  });

  it("a refused connection stops the budget", async () => {
    const registry = registryWith();
    // Nothing listens once the server is closed: the client sees a refused connection.
    const server = await spn({});
    const baseUrl = server.baseUrl;
    await server.close();
    const client = new SpnClient({ fetch: (url, init) => fetch(url, init as RequestInit) as never, keys: async () => ({ access: ACCESS, secret: SECRET }), version: "0.1.0", baseUrl, timeoutMs: 2_000 });
    const route = makeIaSaveRoute({ client, budget: { step: async () => {} }, archive: registry.homeArchive, ledger: memoryLedger(), hasKeys: async () => true, policy: () => ({ signedInDomains: [] }), record: () => {} });
    expect(await route.handle({ body: ask() }, new AbortController().signal)).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(registry.homeArchive.pausedUntil(Date.now())).toBeGreaterThan(Date.now());
  });

  it("the target host's own 429 waits that host 20 s and stops nothing else", async () => {
    const { run, registry, sent } = await rig({
      "GET /save/status/user": [...Array(3)].map(() => ({ json: { available: 5, processing: 0 } })),
      "POST /save": [{ json: { url: URL1, job_id: JOB } }, { json: ok }, { json: ok }],
      [`GET /save/status/${JOB}`]: [{ json: { status: "error", status_ext: "error:too-many-requests", job_id: JOB, message: "Too many requests" } }],
    });
    expect(await run(ask())).toMatchObject({ ok: false, error: { code: "rate_limited", retryAfterSec: 20 } });
    expect(registry.homeArchive.pausedUntil(Date.now())).toBe(0);
    const calls = sent.length;
    at(10_000);
    expect(await run(ask("https://example.com/other-page"))).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(sent).toHaveLength(calls);
    expect(await run(ask("https://elsewhere.example.org/x"))).toMatchObject({ ok: true });
    at(40_000);
    expect(await run(ask("https://example.com/later"))).toMatchObject({ ok: true });
  });

  it("a host that blocks the Archive is remembered, and refused by name the next time without a call", async () => {
    const { run, sent } = await rig({
      "GET /save/status/user": [{ json: { available: 5, processing: 0 } }],
      "POST /save": [{ json: { url: URL1, job_id: JOB } }],
      [`GET /save/status/${JOB}`]: [{ json: { status: "error", status_ext: "error:blocked-url", job_id: JOB, message: "blocked" } }],
    });
    expect(await run(ask())).toMatchObject({ ok: false, error: { code: "blocked_host" } });
    const calls = sent.length;
    expect(await run(ask("https://example.com/another"))).toMatchObject({ ok: false, error: { code: "blocked_host" } });
    expect(sent).toHaveLength(calls);
  });

  it("the day's bandwidth spent stops the route to local midnight, said once, and nothing else", async () => {
    const { run, events, sent, registry } = await rig({
      "GET /save/status/user": [{ json: { available: 5, processing: 0 } }],
      "POST /save": [{ json: { url: URL1, job_id: JOB } }],
      [`GET /save/status/${JOB}`]: [{ json: { status: "error", status_ext: "error:max-daily-bandwidth", job_id: JOB, message: "5 GB" } }],
    });
    const answer = await run(ask());
    expect(answer).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect((answer as any).error.retryAfterSec).toBe(Math.ceil((nextLocalMidnight(BASE + 5_000) - (BASE + 5_000)) / 1000));
    expect(events.filter((e) => e.type === "ia_save.day_stopped")).toHaveLength(1);
    const calls = sent.length;
    expect(await run(ask("https://example.com/b"))).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(sent).toHaveLength(calls);
    expect(registry.homeArchive.pausedUntil(Date.now())).toBe(0);
  });

  it("a 401 or 403 on the key stops the route and says so once; the key never appears", async () => {
    const { run, events, sent } = await rig({ "GET /save/status/user": [{ status: 401, json: { message: `bad key ${ACCESS}` } }] });
    const first = await run(ask());
    expect(first).toMatchObject({ ok: false, error: { code: "upstream" } });
    expect(await run(ask())).toMatchObject({ ok: false, error: { code: "not_enabled" } });
    expect(await run(ask("https://example.com/b"))).toMatchObject({ ok: false, error: { code: "not_enabled" } });
    expect(sent).toHaveLength(1);
    expect(events.filter((e) => e.type === "ia_save.keys_rejected")).toHaveLength(1);
    expect(everything([first, events])).not.toMatch(new RegExp(`${ACCESS}|${SECRET}`));
  });

  it("a capture the Archive could not make is upstream with its status_ext, and an unknown one is shown as it came", async () => {
    const { run } = await rig({
      "GET /save/status/user": [...Array(2)].map(() => ({ json: { available: 5, processing: 0 } })),
      "POST /save": [{ json: { url: URL1, job_id: JOB } }, { json: { url: URL1, job_id: "b".repeat(36) } }],
      [`GET /save/status/${JOB}`]: [{ json: { status: "error", status_ext: "error:invalid-host-resolution", job_id: JOB, message: "Couldn't resolve host" } }],
      [`GET /save/status/${"b".repeat(36)}`]: [{ json: { status: "error", status_ext: "error:something-new", job_id: "b" } }],
    });
    const a = await run(ask());
    expect(a).toMatchObject({ ok: false, error: { code: "upstream" } });
    expect((a as any).error.message).toContain("error:invalid-host-resolution");
    expect((await run(ask("https://example.com/c")) as any).error.message).toContain("error:something-new");
  });
});

describe("the figures, through the real pacers", () => {
  it("captures start 20 s apart, 300 a day, and every other call waits for the Archive budget's 10 s", async () => {
    const budget = new SaveBudget(registryWith());
    await budget.step("capture", 0);
    at(SAVE_GAP_MS - 1);
    const early = await budget.step("capture", 0).catch((e) => e);
    expect(early).toBeInstanceOf(PacedError);
    expect(Date.parse(early.nextAllowedAt)).toBe(BASE + SAVE_GAP_MS);
    at(SAVE_GAP_MS);
    await budget.step("capture", 0);
    at(SAVE_GAP_MS + ARCHIVE_GAP_MS - 1);
    expect(await budget.step("poll", 0).catch((e) => e)).toBeInstanceOf(PacedError);
    at(SAVE_GAP_MS + ARCHIVE_GAP_MS);
    await budget.step("poll", 0);
    at(SAVE_GAP_MS + 2 * ARCHIVE_GAP_MS);
    await expect(budget.step("poll", 0)).resolves.toBeUndefined();
    at(SAVE_GAP_MS + 3 * ARCHIVE_GAP_MS);
    await expect(budget.step("status", 0)).resolves.toBeUndefined();
  });

  it("the 301st capture of a day is refused to tomorrow", async () => {
    const budget = new SaveBudget(registryWith());
    for (let n = 0; n < SAVES_PER_DAY; n++) {
      at(n * (SAVE_GAP_MS + 1_000));
      await budget.step("capture", 0);
    }
    at(SAVES_PER_DAY * (SAVE_GAP_MS + 1_000));
    const spent = await budget.step("capture", 0).catch((e) => e);
    expect(spent).toBeInstanceOf(PacedError);
    expect(Date.parse(spent.nextAllowedAt)).toBeGreaterThan(BASE + 3_600_000);
  });

  it("every call is counted on the one Archive budget, and a stop refuses the next by name before it takes a slot", async () => {
    const registry = registryWith();
    const budget = new SaveBudget(registry);
    const base = registry.homeArchive.base();
    const before = base.navigationsToday;
    await budget.step("status", 0);
    at(ARCHIVE_GAP_MS);
    await budget.step("capture", 0);
    at(2 * ARCHIVE_GAP_MS);
    await budget.step("poll", 0);
    expect(base.navigationsToday - before).toBe(3);
    registry.homeArchive.told(429);
    at(3 * ARCHIVE_GAP_MS);
    const stopped = await budget.step("poll", 0).catch((e) => e);
    expect(stopped).toBeInstanceOf(SaveStopped);
    expect(stopped.until).toBeGreaterThan(Date.now());
    expect(base.navigationsToday - before).toBe(3);
  });
});
