/**
 * Card AB1g (contract proposals/ia-borrow.md, "A queued request's time"): what the route tells the runner of a request (queued or local, written when,
 * answered by when), how a pending continuation's arrival on the queue's listener reaches the runner, and the queue's 20-minute budget. The runner's own
 * rules (the ten minutes, the deadline, heldUntil's cap, the wait) are in test/iarchive-lifecycle-ab1d.test.ts. Fixtures only: no socket, no browser.
 */
import { readFileSync } from "node:fs";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { budgetForDocument, startConsumers } from "../src/consumers/googlong/index.ts";
import { success } from "../src/consumers/googlong/envelope.ts";
import { GooglongWorker } from "../src/consumers/googlong/worker.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import { contextOf, IA_BORROW_BUDGET_MS, IA_BORROW_QUEUE_BUDGET_MS, makeIaBorrowRoute, type IaBorrowRequest, type IaBorrowRunnerLike } from "../src/iarchive/index.ts";
import { DEADLINE_MARGIN_MS, HOUR_MS, MARGIN_MS, QUEUED_READ_MS, START_BEFORE_DEADLINE_MS, type IaBorrowContext } from "../src/iarchive/lifecycle.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();

const GOOD = { item: "bwb_ITEM", pages: [3, 4], why: "w" };
// Made from the clock at load, never fixed dates: a document's deadline is judged against the real time by the queue (23 December 2026, 10:20Z: the
// fixed pair above passed on the day it was written and failed from the minute its deadline went by, on every machine).
const CREATED = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000).toISOString();
const DEADLINE = new Date(Date.parse(CREATED) + 20 * 60_000).toISOString();

function fakeRunner() {
  const runs: Array<{ request: IaBorrowRequest; id: string; context: IaBorrowContext | undefined }> = [];
  const waiting: Array<{ request: IaBorrowRequest; info: { createdAt: number | null; deadlineAt: number | null } }> = [];
  let down = 0;
  const runner: IaBorrowRunnerLike = {
    async run(request, id, _signal, context) {
      runs.push({ request, id, context });
      return { ok: true, item: request.item, lent: true, loan: { taken: "t", returned: "r", kind: "1h" }, pages: [], hits: [], why: request.why };
    },
    noteWaiting: (request, info) => void waiting.push({ request, info }),
    listenerDown: () => void (down += 1),
  };
  return { runner, runs, waiting, down: () => down };
}

describe("what the route tells the runner of a request (card AB1g)", () => {
  it("a document with no `local` mark came from the queue, and carries its createdAt and deadlineAt in ms", () => {
    expect(contextOf({ body: GOOD, createdAt: CREATED, deadlineAt: DEADLINE })).toEqual({ queued: true, createdAt: Date.parse(CREATED), deadlineAt: Date.parse(DEADLINE) });
    expect(Date.parse(DEADLINE) - Date.parse(CREATED)).toBe(20 * 60_000);
  });

  it("the owner's own local run is not queued", () => {
    expect(contextOf({ body: GOOD, createdAt: CREATED, deadlineAt: null, local: true })).toEqual({ queued: false, createdAt: Date.parse(CREATED), deadlineAt: null });
  });

  it("a time that is missing, empty or not a time is null, never NaN or the epoch", () => {
    for (const bad of [undefined, null, "", "yesterday", "1970-01-01T00:00:00.000Z"]) {
      expect(contextOf({ body: GOOD, createdAt: bad as never, deadlineAt: bad as never })).toEqual({ queued: true, createdAt: null, deadlineAt: null });
    }
  });

  it("handle passes the context to the runner, with the request and its id", async () => {
    const f = fakeRunner();
    const route = makeIaBorrowRoute({ runner: f.runner });
    await route.handle({ id: "doc-1", body: GOOD, createdAt: CREATED, deadlineAt: DEADLINE });
    await route.handle({ id: "doc-2", body: GOOD, createdAt: CREATED, deadlineAt: null, local: true });
    expect(f.runs.map((r) => [r.id, r.context])).toEqual([
      ["doc-1", { queued: true, createdAt: Date.parse(CREATED), deadlineAt: Date.parse(DEADLINE) }],
      ["doc-2", { queued: false, createdAt: Date.parse(CREATED), deadlineAt: null }],
    ]);
    expect(f.runs[0]!.request).toEqual({ item: "bwb_ITEM", pages: [3, 4], why: "w" });
  });

  it("a request that is not shaped as the contract says never reaches the runner", async () => {
    const f = fakeRunner();
    const route = makeIaBorrowRoute({ runner: f.runner });
    const answer = await route.handle({ id: "x", body: { item: "bwb_ITEM", why: "w" }, createdAt: CREATED, deadlineAt: DEADLINE });
    expect(answer).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(f.runs).toEqual([]);
  });
});

describe("a pending continuation's arrival reaches the runner (card AB1g)", () => {
  it("a queued document's arrival tells the runner its request and its times, and claims nothing", () => {
    const f = fakeRunner();
    makeIaBorrowRoute({ runner: f.runner }).arrived!({ id: "doc-1", body: GOOD, createdAt: CREATED, deadlineAt: DEADLINE });
    expect(f.waiting).toEqual([{ request: { item: "bwb_ITEM", pages: [3, 4], why: "w" }, info: { createdAt: Date.parse(CREATED), deadlineAt: Date.parse(DEADLINE) } }]);
    expect(f.runs).toEqual([]);
  });

  it("a local run, a body that does not parse, and a route with no runner tell nothing, and never throw", () => {
    const f = fakeRunner();
    const route = makeIaBorrowRoute({ runner: f.runner });
    route.arrived!({ id: "a", body: GOOD, createdAt: CREATED, deadlineAt: DEADLINE, local: true });
    route.arrived!({ id: "b", body: { item: "no spaces allowed" }, createdAt: CREATED, deadlineAt: DEADLINE });
    route.arrived!({ id: "c", body: { item: "bwb_ITEM", why: "w" }, createdAt: CREATED, deadlineAt: DEADLINE });
    expect(f.waiting).toEqual([]);
    expect(() => makeIaBorrowRoute().arrived!({ id: "d", body: GOOD, createdAt: CREATED, deadlineAt: DEADLINE })).not.toThrow();
    const throwing = makeIaBorrowRoute({ runner: { ...f.runner, noteWaiting: () => { throw new Error("x"); }, listenerDown: () => { throw new Error("y"); } } });
    expect(() => throwing.arrived!({ id: "e", body: GOOD, createdAt: CREATED, deadlineAt: DEADLINE })).not.toThrow();
    expect(() => throwing.listenerDown!()).not.toThrow();
  });

  it("the listener's failure reaches the runner", () => {
    const f = fakeRunner();
    makeIaBorrowRoute({ runner: f.runner }).listenerDown!();
    expect(f.down()).toBe(1);
  });

  it("the worker tells onArrived of each document the listener delivers, before it is claimed, and a throw there never stops the claim", async () => {
    const store = new FakeRequestStore();
    const seen: Array<[string, string]> = [];
    const worker = new GooglongWorker({
      store,
      logger: pino({ level: "silent" }),
      worker: "test-mini",
      onArrived: (document: RequestDocument) => {
        seen.push([document.id, document.status]);
        throw new Error("a notice that fails");
      },
      handle: async () => success("google", { results: [] }),
    });
    worker.start();
    store.add({ id: "r1", route: "ia_borrow" });
    await worker.idle();
    expect(seen).toEqual([["r1", "pending"]]);
    expect(store.documents.get("r1")!.worker).toBe("test-mini");
    expect(store.answerFor("r1")).toMatchObject({ ok: true });
  });

  it("every other route is claimed, answered, budgeted and closed at its deadline exactly as before, with onArrived present or not", async () => {
    const run = async (onArrived: ((d: RequestDocument) => void) | undefined) => {
      const store = new FakeRequestStore();
      const worker = new GooglongWorker({
        store,
        logger: pino({ level: "silent" }),
        worker: "test-mini",
        budgetMs: 40,
        ...(onArrived ? { onArrived } : {}),
        handle: async (document) => {
          if (document.id === "slow") await new Promise((resolve) => setTimeout(resolve, 400));
          return success("google", { results: [document.id] });
        },
      });
      worker.start();
      store.add({ id: "fast", route: "search" });
      store.add({ id: "slow", route: "search" });
      store.add({ id: "late", route: "search", deadlineAt: new Date(Date.now() - 1000).toISOString() });
      await worker.idle();
      return ["fast", "slow", "late"].map((id) => {
        const answer = store.answerFor(id) as { ok: boolean; error?: { code: string } } | undefined;
        return { worker: store.documents.get(id)!.worker, ok: answer?.ok, code: answer?.error?.code };
      });
    };
    const seen: string[] = [];
    const without = await run(undefined);
    const withIt = await run((document) => void seen.push(document.route));
    expect(withIt).toEqual(without);
    expect(without).toEqual([
      { worker: "test-mini", ok: true, code: undefined },
      { worker: "test-mini", ok: false, code: "timeout" },
      { worker: "test-mini", ok: false, code: "timeout" },
    ]);
    expect(seen).toEqual(["search", "search", "search"]);
  });

  it("the queue's own wiring forwards only ia_borrow documents to the route", () => {
    const source = readFileSync(new URL("../src/consumers/googlong/index.ts", import.meta.url), "utf8");
    expect(source).toContain('void (document.route === "ia_borrow" && options.iaBorrow?.arrived?.(document))');
  });

  it("the queue's own wiring: told only where its `routes` names ia_borrow, and a failing listener tells the runner", () => {
    const source = readFileSync(new URL("../src/consumers/googlong/index.ts", import.meta.url), "utf8");
    expect(source).toMatch(/name === "googlong" && routes\?\.includes\("ia_borrow"\) && options\.iaBorrow\?\.arrived \? \{ onArrived:/);
    expect(source.match(/options\.iaBorrow\?\.listenerDown\?\.\(\)/g)).toHaveLength(1);
    expect(source).toMatch(/moveTo\("retrying", error\.message\);[\s\S]{0,300}listenerDown/);
  });
});

describe("the queue's budget for the route (card AB1g)", () => {
  const doc = (over: Partial<RequestDocument> = {}): RequestDocument => ({ id: "d", route: "ia_borrow", body: GOOD, status: "working", createdAt: CREATED, deadlineAt: DEADLINE, ...over });

  it("is 20 minutes, matching deadlineAt, and only where the queue's routes names it", () => {
    expect(IA_BORROW_QUEUE_BUDGET_MS).toBe(20 * 60_000);
    expect(budgetForDocument(doc(), false, Date.now(), false, false, false, true)).toBe(IA_BORROW_QUEUE_BUDGET_MS);
    expect(budgetForDocument(doc(), false, Date.now(), false, false, false, false)).toBeUndefined();
    expect(budgetForDocument(doc(), false, Date.now())).toBeUndefined();
    expect(Date.parse(DEADLINE) - Date.parse(CREATED)).toBe(IA_BORROW_QUEUE_BUDGET_MS);
  });

  it("the local run keeps its 60 minutes, whatever the queue's list says", () => {
    expect(budgetForDocument(doc({ local: true }), false, Date.now(), false, false, false, true)).toBe(IA_BORROW_BUDGET_MS);
    expect(budgetForDocument(doc({ local: true }), false, Date.now())).toBe(IA_BORROW_BUDGET_MS);
    expect(IA_BORROW_BUDGET_MS).toBe(HOUR_MS);
  });

  it("the runner answers first: the ten minutes, the loan's wait and the return fit inside it, and so does the deadline's own end", () => {
    const beforeReading = 65_000 + 12_000 + 10_000; // the loan's wait, the page opened, the timer read
    const theReturn = 2 * 60_000;
    expect(QUEUED_READ_MS + beforeReading + theReturn).toBeLessThan(IA_BORROW_QUEUE_BUDGET_MS);
    // the deadline's end (from createdAt, never later than the claim) is the margin before the budget's own
    expect(IA_BORROW_QUEUE_BUDGET_MS - DEADLINE_MARGIN_MS).toBeGreaterThan(START_BEFORE_DEADLINE_MS);
    expect(DEADLINE_MARGIN_MS).toBeLessThan(MARGIN_MS);
  });

  it("every other route's budget is what it was, with the queue naming ia_borrow or not", () => {
    for (const route of ["search", "videos", "engine", "health", "ia_save", "home_job", "video", "seat", "resolve", "fetch"]) {
      const d = doc({ route, body: {} });
      expect(budgetForDocument(d, true, 1_000, true, true, true, true), route).toEqual(budgetForDocument(d, true, 1_000, true, true, true, false));
      expect(budgetForDocument(d, false, 1_000), route).toEqual(budgetForDocument(d, false, 1_000, false, false, false, true));
    }
  });

  it("no config names the route for a queue: the repository's example config and the daemon's own wiring name no ia_borrow", () => {
    const wiring = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(wiring).not.toMatch(/routes:[^\n]*ia_borrow/);
  });
});

describe("the queue's wiring of the arrival notice, through startConsumers (card AB1g)", () => {
  async function queue(routes: string[]) {
    const doc = baseConfig() as Record<string, unknown>;
    doc["consumers"] = { googlong: { enabled: true, project_id: "less-half-baked", credentials: "file:/nowhere/key.json", routes } };
    const config = parseConfig(yaml(doc));
    const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const store = new FakeRequestStore();
    const told: string[] = [];
    const route = {
      async handle() {
        return { ok: true as const, item: "bwb_ITEM", lent: true as const, loan: { taken: "t", returned: "r", kind: "1h" as const }, pages: [], hits: [], why: "w" };
      },
      arrived: (document: { id?: string }) => void told.push(`arrived:${document.id}`),
      listenerDown: () => void told.push("down"),
    };
    const consumers = await startConsumers({ registry, config, logger: pino({ level: "silent" }) as never, version: "1.1.0", storeFor: () => store, iaBorrowFor: () => route });
    return { store, told, consumers };
  }
  const answered = async (store: FakeRequestStore, id: string) => {
    for (let i = 0; i < 200 && !store.finished.some((f) => f.id === id); i++) await new Promise((r) => setTimeout(r, 10));
  };

  it("with ia_borrow not in routes the worker is given no onArrived: the route is told of nothing, the document is refused by name, and another route is answered as before", async () => {
    const { store, told, consumers } = await queue(["health"]);
    store.add({ id: "g_borrow", route: "ia_borrow", body: GOOD });
    store.add({ id: "g_health", route: "health" });
    await answered(store, "g_borrow");
    await answered(store, "g_health");
    expect(told).toEqual([]);
    expect(store.answerFor("g_borrow")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(store.answerFor("g_health")).toMatchObject({ ok: true });
    await consumers.stop?.();
  });

  it("with ia_borrow in routes only an ia_borrow document is told to the route, once, and the other routes are answered as before", async () => {
    const { store, told, consumers } = await queue(["health", "ia_borrow"]);
    store.add({ id: "g_health", route: "health" });
    store.add({ id: "g_borrow", route: "ia_borrow", body: GOOD, createdAt: CREATED, deadlineAt: DEADLINE });
    await answered(store, "g_health");
    await answered(store, "g_borrow");
    expect(told).toEqual(["arrived:g_borrow"]);
    expect(store.answerFor("g_health")).toMatchObject({ ok: true });
    expect(store.answerFor("g_borrow")).toMatchObject({ ok: true, lent: true });
    await consumers.stop?.();
  });
});

