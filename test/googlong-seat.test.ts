/**
 * googlong's `seat`, `seat_catalog` and `health.seats` (card g1, plan fbc9d20; contract §5.12): what googlong's
 * request may be, the deadline it runs to, the ceiling checked where the turn starts, `running` before the answer, and
 * the envelopes. Driven with a fake runner and a fake store: the turn itself is the seat runner's, tested there.
 */
import { describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { budgetForDocument, makeHandler, startGooglong } from "../src/consumers/googlong/index.ts";
import { ROUTE_BUDGET_MS } from "../src/consumers/googlong/worker.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { stringify } from "yaml";
import { catalogFrom } from "../src/seats/catalog.ts";
import type { StoredSeatCatalog } from "../src/store/index.ts";
import { answer as rawAnswer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import {
  catalogSites,
  ceilingReached,
  GOOGLONG_REQUEST_PREFIX,
  GOOGLONG_SEAT_CEILING,
  GOOGLONG_SEAT_DEADLINE_MS,
  runSeat,
  SEAT_BUDGET_SLACK_MS,
  seatBudgetMs,
  seatDeadline,
  seatEnvelope,
  seatTurnOf,
  type GooglongSeats,
  type GooglongSeatTurn,
} from "../src/consumers/googlong/seat.ts";
import type { RequestDocument, RequestStore } from "../src/consumers/googlong/requests.ts";
import type { SeatAnswer } from "../src/seats/turn.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const logger = pino({ level: "silent" });

const NOW = Date.parse("2026-11-17T18:00:00.000Z");
const CREATED = "2026-11-17T17:59:30.000Z";
const BODY = { site: "gemini.google.com", mode: "chat", modelLabel: "Quick answers", chat: "ordinary", step: "respond", acceptSiteSearch: true, input: [{ role: "user", content: "a brief" }] };
const doc = (body: Record<string, unknown> = BODY, over: Partial<RequestDocument> = {}): RequestDocument => ({ id: "seat_1", route: "seat", body, status: "working", createdAt: CREATED, deadlineAt: null, ...over });

const ANSWERED: SeatAnswer = {
  ok: true,
  turnId: 7,
  response: {
    text: "an answer",
    by: { site: "gemini.google.com", mode: "chat", modelLabel: "Quick answers", names: "3.8 Flash", effort: null, tools: ["search"], label: "Fast", chat: "ordinary", memory: "off", memorySaved: null },
    artifacts: [],
    finish: "stop",
    reply: { chars: 9, fnv: 1, from: "copy", rendered: { chars: 9, fnv: 1 } },
    media: { images: 0, downloads: 0, documents: 0 },
  },
  files: [{ name: "image-1.png", mime: "image/png", data: Buffer.from("bytes") }],
  input: { chars: 7, fnv: 2, rawDiffers: false },
  trace: [{ status: "opened", at: "2026-11-17T18:00:05.000Z" }, { status: "finished", at: "2026-11-17T18:03:00.000Z" }],
};

function seats(over: Partial<GooglongSeats> & { answer?: SeatAnswer; today?: number } = {}) {
  const asked: GooglongSeatTurn[] = [];
  const port: GooglongSeats = {
    turn: async (request) => {
      asked.push(request);
      request.onStatus?.("opened", "2026-11-17T18:00:05.000Z");
      request.onStatus?.("sent", "2026-11-17T18:01:00.000Z");
      return over.answer ?? ANSWERED;
    },
    catalog: async () => [{ site: "gemini.google.com", readAt: "2026-11-16T09:00:00.000Z", drivable: true, reason: null, byMode: [{ mode: "chat", drivable: true, reason: null }], catalog: { site: "gemini.google.com" } }],
    state: async () => ({ ready: true, busy: false, driver: { ok: true }, budget: { used: 12, limit: 30 } }),
    googlongToday: () => over.today ?? 0,
    taking: () => true,
    ceiling: () => GOOGLONG_SEAT_CEILING,
    ...over,
  };
  return { port, asked };
}

describe("the deadline googlong's turn runs to (contract §5.12)", () => {
  it("is the body's, else the document's, else 20 minutes from createdAt, and never past that", () => {
    const cap = Date.parse(CREATED) + GOOGLONG_SEAT_DEADLINE_MS;
    expect(GOOGLONG_SEAT_DEADLINE_MS).toBe(1_200_000);
    expect(seatDeadline(doc({ ...BODY, deadline_ms: NOW + 60_000 }), NOW)).toBe(NOW + 60_000);
    expect(seatDeadline(doc({ ...BODY, deadline_ms: cap + 1 }), NOW)).toBe(cap);
    expect(seatDeadline(doc(BODY, { deadlineAt: "2026-11-17T18:10:00.000Z" }), NOW)).toBe(Date.parse("2026-11-17T18:10:00.000Z"));
    expect(seatDeadline(doc(BODY, { deadlineAt: "2026-11-17T19:00:00.000Z" }), NOW)).toBe(cap);
    expect(seatDeadline(doc(), NOW)).toBe(cap);
    // An unreadable createdAt counts from now.
    expect(seatDeadline(doc(BODY, { createdAt: "not a time" }), NOW)).toBe(NOW + GOOGLONG_SEAT_DEADLINE_MS);
  });

  it("gives the worker the deadline plus the slack, so the runner answers first", () => {
    const cap = Date.parse(CREATED) + GOOGLONG_SEAT_DEADLINE_MS;
    expect(seatBudgetMs(doc(), NOW)).toBe(cap - NOW + SEAT_BUDGET_SLACK_MS);
    expect(seatBudgetMs(doc(BODY, { deadlineAt: "2026-11-17T17:00:00.000Z" }), NOW)).toBe(SEAT_BUDGET_SLACK_MS);
  });
});

describe("what googlong's request may be (contract §5.12)", () => {
  const port = seats().port;

  it("is the seat body, its id prefixed, waiting its turn, with the ceiling at its start", () => {
    const turn = seatTurnOf(doc(), port, NOW) as GooglongSeatTurn;
    expect(turn).toMatchObject({ site: "gemini.google.com", mode: "chat", modelLabel: "Quick answers", chat: "ordinary", step: "respond", acceptSiteSearch: true, requestId: `${GOOGLONG_REQUEST_PREFIX}seat_1`, links: true, takesNothing: true, waits: true, deadlineMs: Date.parse(CREATED) + GOOGLONG_SEAT_DEADLINE_MS });
    expect(turn.input).toEqual([{ role: "user", content: "a brief" }]);
    expect(turn.admit()).toBeNull();
  });

  it("refuses acting, files and any tool but search, invalid, before anything opens", () => {
    const refused = (body: Record<string, unknown>) => seatTurnOf(doc(body), port, NOW);
    expect(refused({ ...BODY, acting: true })).toMatchObject({ ok: false, error: { code: "invalid", message: expect.stringContaining("never carries acting"), detail: { sent: false } } });
    expect(refused({ ...BODY, files: [{ n: 1 }] })).toMatchObject({ ok: false, error: { code: "invalid", message: expect.stringContaining("carries no files") } });
    expect(refused({ ...BODY, site: "chatgpt.com", tools: ["Create image"] })).toMatchObject({ ok: false, error: { code: "invalid", message: expect.stringContaining('"Create image" is not a search tool') } });
    expect(refused({ ...BODY, site: "chatgpt.com", tools: ["Something new"] })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(refused({ ...BODY, site: "nowhere.example", tools: ["Web search"] })).toMatchObject({ ok: false, error: { code: "invalid", message: expect.stringContaining('"site" must be one of') } });
    // The seat route's own checks come first.
    expect(refused({ site: "gemini.google.com", mode: "chat" })).toMatchObject({ ok: false, error: { code: "invalid", message: '"input" must be a list of {role, content}' } });
  });

  it("takes acting false, an empty files list and the site's search tool", () => {
    expect(seatTurnOf(doc({ ...BODY, acting: false, files: [] }), port, NOW)).toMatchObject({ waits: true });
    expect(seatTurnOf(doc({ ...BODY, site: "chatgpt.com", tools: ["Web search"] }), port, NOW)).toMatchObject({ tools: ["Web search"] });
  });

  it("answers timeout, sent false, where the deadline has already passed", () => {
    // At the deadline itself is past it.
    expect(seatTurnOf(doc(BODY, { deadlineAt: new Date(NOW).toISOString() }), port, NOW)).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(seatTurnOf(doc(BODY, { deadlineAt: "2026-11-17T17:59:59.000Z" }), port, NOW)).toEqual({ ok: false, error: { code: "timeout", message: "the request's deadline passed before its turn could start", detail: { kind: "deadline", sent: false } } });
  });

  it("refuses at the turn's start once googlong's turns today reach the ceiling, in words naming the day's turn", () => {
    let today = 29;
    const counting = { ...port, googlongToday: () => today };
    const turn = seatTurnOf(doc(), counting, NOW) as GooglongSeatTurn;
    expect(turn.admit()).toBeNull();
    today = 30;
    expect(turn.admit()).toBe("the search client's 30 seat turns for today are used; the count starts again at midnight in the owner's time zone");
    expect(ceilingReached(5)).toContain("the search client's 5 seat turns");
  });
});

describe("the answer as googlong's document carries it (contract §5.12)", () => {
  it("done: the response, input and trace, and no bytes", () => {
    const envelope = seatEnvelope(ANSWERED);
    expect(envelope).toEqual({ ok: true, response: (ANSWERED as Extract<SeatAnswer, { ok: true; response: unknown }>).response, input: { chars: 7, fnv: 2, rawDiffers: false }, trace: ANSWERED.trace });
    expect(JSON.stringify(envelope)).not.toContain("bytes\"");
    expect(envelope).not.toHaveProperty("files");
  });

  it("error: §3's envelope around §5.3's object, retryAfterSec mirroring busy's retryAfter", () => {
    const busy: SeatAnswer = { ok: false, turnId: null, error: "rate_limited", detail: "a seat turn is already running", kind: "busy", message: "gemini.google.com: busy. Trying again in a few minutes can help.", retry: true, sent: false, retryAfter: 140.4, trace: [] } as SeatAnswer;
    expect(seatEnvelope(busy)).toEqual({ ok: false, error: { code: "rate_limited", message: "gemini.google.com: busy. Trying again in a few minutes can help.", detail: { kind: "busy", sent: false, retryAfter: 140.4 }, retry: true, retryAfterSec: 140 } });
    const plain: SeatAnswer = { ok: false, turnId: 3, error: "selection_not_shown", detail: "…", message: "m", trace: [] } as SeatAnswer;
    expect(seatEnvelope(plain)).toEqual({ ok: false, error: { code: "selection_not_shown", message: "m", detail: { sent: true } } });
    const file: SeatAnswer = { ok: false, turnId: null, error: "file_refused", detail: "…", kind: "type", message: "m", sent: false, n: 2, trace: [] } as SeatAnswer;
    expect(seatEnvelope(file)).toMatchObject({ error: { detail: { kind: "type", sent: false, n: 2 } } });
  });
});

describe("one seat document run (contract §5.12)", () => {
  it("is refused unavailable, not_configured, while the owner's switch is off, and runs nothing", async () => {
    const { port, asked } = seats({ taking: () => false });
    expect(await runSeat(doc(), port, null, NOW)).toMatchObject({ ok: false, error: { code: "unavailable", detail: { kind: "not_configured", sent: false } } });
    expect(asked).toEqual([]);
  });

  it("marks the document running once, at the first status, and only then answers", async () => {
    const order: string[] = [];
    const { port, asked } = seats();
    const marks: Date[] = [];
    const markRunning = async (at: Date) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      marks.push(at);
      order.push("running");
    };
    const envelope = await runSeat(doc(), port, markRunning, NOW);
    order.push("answered");
    expect(asked).toHaveLength(1);
    expect(marks).toEqual([new Date("2026-11-17T18:00:05.000Z")]);
    expect(order).toEqual(["running", "answered"]);
    expect(envelope).toMatchObject({ ok: true, response: { text: "an answer" } });
  });

  it("answers though the running mark fails, and without a store to mark", async () => {
    const { port } = seats();
    expect(await runSeat(doc(), port, async () => { throw new Error("firestore said no"); }, NOW)).toMatchObject({ ok: true });
    expect(await runSeat(doc(), port, null, NOW)).toMatchObject({ ok: true });
  });

  it("passes a refusal the runner gives as its own words", async () => {
    const answer: SeatAnswer = { ok: false, turnId: null, error: "rate_limited", detail: ceilingReached(30), kind: "ceiling", message: "googlong's 30 seat turns for today are used. Trying again after midnight in the owner's time zone can help.", sent: false, trace: [] } as SeatAnswer;
    const { port } = seats({ answer });
    expect(await runSeat(doc(), port, null, NOW)).toEqual({ ok: false, error: { code: "rate_limited", message: answer.ok ? "" : answer.message, detail: { kind: "ceiling", sent: false } } });
  });
});

describe("the handler's seat routes and health (contract §5.12)", () => {
  function build(port?: GooglongSeats, store?: RequestStore) {
    const config = parseConfig(yaml(baseConfig()));
    const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    return makeHandler({ registry, config, logger, version: "1.1.0", ...(port ? { seats: port } : {}), ...(store ? { store } : {}) });
  }
  const fresh = (route: string, body: Record<string, unknown> = BODY): RequestDocument => ({ id: "seat_9", route, body, status: "working", createdAt: new Date().toISOString(), deadlineAt: null });

  it("does not serve seat or seat_catalog without the seats, and health then has no seats", async () => {
    const handle = build();
    for (const route of ["seat", "seat_catalog"]) expect(await handle(fresh(route))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await handle(fresh("health", {}))).not.toHaveProperty("seats");
  });

  it("runs a seat, marking its document running through the store", async () => {
    const marked: [string, Date][] = [];
    const store = { markRunning: async (id: string, at: Date) => void marked.push([id, at]) } as unknown as RequestStore;
    const { port, asked } = seats();
    expect(await build(port, store)(fresh("seat"))).toMatchObject({ ok: true, response: { text: "an answer" } });
    expect(asked[0]).toMatchObject({ requestId: "googlong:seat_9", waits: true });
    expect(marked).toEqual([["seat_9", new Date("2026-11-17T18:00:05.000Z")]]);
  });

  it("answers seat_catalog with the sites, and health with seats", async () => {
    const { port } = seats({ today: 4 });
    const handle = build(port);
    expect(await handle(fresh("seat_catalog", {}))).toEqual({ ok: true, sites: await port.catalog() });
    expect(await handle(fresh("health", {}))).toMatchObject({ ok: true, seats: { taking: true, busy: false, driver: { ok: true }, budget: { used: 12, limit: 30 }, googlong: { used: 4, limit: 30 } } });
  });

  it("says taking false when the owner's switch is off or the runner is not ready", async () => {
    const off = seats({ taking: () => false }).port;
    expect(await build(off)(fresh("health", {}))).toMatchObject({ seats: { taking: false } });
    const notReady = seats({ state: async () => ({ ready: false, busy: true, driver: { ok: false, why: "allowance", until: "2026-11-17T19:00:00.000Z" }, budget: null }) }).port;
    expect(await build(notReady)(fresh("health", {}))).toMatchObject({ seats: { taking: false, busy: true, driver: { ok: false, why: "allowance" }, budget: null } });
  });
});

describe("a seat document through the consumer's own worker (contract §5.12)", () => {
  it("gives a seat its deadline plus slack, and every other document its route's or recipe's budget", () => {
    const seat = doc();
    expect(budgetForDocument(seat, true, NOW)).toBe(seatBudgetMs(seat, NOW));
    expect(budgetForDocument(seat, false, NOW)).toBeUndefined();
    expect(budgetForDocument({ ...doc({ engine: "tapesearch", q: "x" }), route: "engine" }, true, NOW)).toBe(20_000);
    expect(budgetForDocument({ ...doc({ q: "x" }), route: "search" }, true, NOW)).toBeUndefined();
    expect(ROUTE_BUDGET_MS["search"]).toBe(6_000);
  });

  it("lets a seat's turn outlast the 6 s a search gets, since its budget is its deadline", async () => {
    const store = new FakeRequestStore();
    const base = baseConfig() as Record<string, unknown>;
    base["consumers"] = { googlong: { enabled: true, project_id: "googlong", credentials: "file:/nowhere/googlong-sa.json", collection: "onebrowser/v1/requests" } };
    const config = parseConfig(stringify(base));
    const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const slow = seats({ turn: async () => { await new Promise((resolve) => setTimeout(resolve, ROUTE_BUDGET_MS["search"]! + 400)); return ANSWERED; } }).port;
    const started = await startGooglong({ registry, config, logger, version: "1.1.0", store, seats: slow });
    try {
      store.add({ id: "seat_slow", route: "seat", body: BODY, deadlineAt: null });
      await vi.waitFor(() => expect(store.answerFor("seat_slow")).toBeDefined(), { timeout: 10_000, interval: 200 });
      expect(store.answerFor("seat_slow")).toMatchObject({ ok: true });
    } finally {
      started?.stop();
    }
  }, 15_000);

  it("claims it, marks it running at its first status, and answers done after that", async () => {
    class Recording extends FakeRequestStore {
      readonly writes: string[] = [];
      async markRunning(id: string, _at: Date): Promise<void> {
        const document = this.documents.get(id);
        if (document) document.status = "running";
        this.writes.push(`running ${id}`);
      }
      override async finish(id: string, envelope: Parameters<FakeRequestStore["finish"]>[1], at: Date): Promise<void> {
        this.writes.push(`finish ${id}`);
        await super.finish(id, envelope, at);
      }
    }
    const store = new Recording();
    const base = baseConfig() as Record<string, unknown>;
    base["consumers"] = { googlong: { enabled: true, project_id: "googlong", credentials: "file:/nowhere/googlong-sa.json", collection: "onebrowser/v1/requests" } };
    const config = parseConfig(stringify(base));
    const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const { port, asked } = seats();
    const started = await startGooglong({ registry, config, logger, version: "1.1.0", store, seats: port });
    try {
      store.add({ id: "seat_e2e", route: "seat", body: BODY, deadlineAt: null });
      await vi.waitFor(() => expect(store.answerFor("seat_e2e")).toBeDefined(), { timeout: 5_000 });
      expect(asked[0]).toMatchObject({ requestId: "googlong:seat_e2e", waits: true });
      expect(store.writes).toEqual(["running seat_e2e", "finish seat_e2e"]);
      expect(store.documents.get("seat_e2e")?.status).toBe("done");
      expect(store.answerFor("seat_e2e")).toMatchObject({ ok: true, response: { text: "an answer" } });
    } finally {
      started?.stop();
    }
  });
});

describe("seat_catalog's sites and googlong's config (contract §5.12)", () => {
  const AT = "2026-11-16T09:00:00.000Z";
  const stored = (site: string): StoredSeatCatalog => ({
    site: site as StoredSeatCatalog["site"],
    readAt: AT,
    catalog: catalogFrom(fromSecondReading(rawAnswer(`second-${site}`)), AT, {})!.catalog,
    dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 },
    check: { box: true, send: true, modelButton: true, temporaryOn: false },
  });

  it("gives every site, read or not, its drivable state with Chrome's, the short modes, and the catalog with its limits", () => {
    const sites = catalogSites([stored("gemini.google.com")], true, { "gemini.google.com": { inputChars: 30_000 } });
    expect(sites.map((s) => s.site)).toEqual(["chatgpt.com", "gemini.google.com", "claude.ai"]);
    expect(sites[0]).toEqual({ site: "chatgpt.com", readAt: null, drivable: false, reason: "not read yet", byMode: [], catalog: null });
    const gemini = sites[1]!;
    expect(gemini).toMatchObject({ site: "gemini.google.com", readAt: AT, drivable: true, reason: null, catalog: { site: "gemini.google.com", limits: { inputChars: 30_000 } } });
    // Card t1b: gemini's Task is a turn mode (an acting respond only, which googlong never sends).
    expect(gemini.byMode).toEqual([{ mode: "chat", drivable: true, reason: null }, { mode: "task", drivable: true, reason: null }]);
    // The reading's check, its dropped counts and a refused reading are not googlong's.
    expect(Object.keys(gemini)).toEqual(["site", "readAt", "drivable", "reason", "byMode", "catalog"]);
  });

  it("says no site is drivable while the owner's Chrome is closed, and why", () => {
    const [, gemini] = catalogSites([stored("gemini.google.com")], false, null);
    expect(gemini).toMatchObject({ drivable: false, reason: "the owner's Chrome is not running", byMode: [{ mode: "chat", drivable: false, reason: "the owner's Chrome is not running" }, { mode: "task", drivable: false, reason: "the owner's Chrome is not running" }] });
  });

  it("reads consumers.googlong.seats: off and 30 by default, strict", () => {
    const withSeats = (seatsBlock: unknown) => {
      const base = baseConfig() as Record<string, unknown>;
      base["consumers"] = { googlong: { enabled: false, project_id: "googlong", credentials: "file:/nowhere/googlong-sa.json", ...(seatsBlock === undefined ? {} : { seats: seatsBlock }) } };
      return parseConfig(stringify(base)).consumers.googlong;
    };
    expect(withSeats(undefined)?.seats).toBeUndefined();
    expect(withSeats({})?.seats).toEqual({ take: false, daily_turns: 30 });
    expect(withSeats({ take: true, daily_turns: 12 })?.seats).toEqual({ take: true, daily_turns: 12 });
    expect(() => withSeats({ take: true, ceiling: 5 })).toThrow();
    expect(() => withSeats({ daily_turns: 0 })).toThrow();
  });
});

// Start-and-check: googlong's route never starts or checks a long run.
describe("a search client's request and long runs", () => {
  it("is refused invalid with long or check, before anything opens", () => {
    for (const extra of [{ long: true }, { check: { run: "a".repeat(24) } }]) {
      const doc = { id: "seat_l", createdAt: new Date().toISOString(), route: "seat", body: { site: "gemini.google.com", mode: "chat", chat: "ordinary", step: "respond", input: [{ role: "user", content: "hi" }], ...extra } } as never;
      expect(seatTurnOf(doc, { googlongToday: () => 0, ceiling: () => 30 })).toMatchObject({ ok: false, error: { code: "invalid" } });
    }
  });
});
