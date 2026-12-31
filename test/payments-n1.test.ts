/**
 * Card N1 (operator's ruling, 15 December 2026): hermes runs on Nous plan credit only. The billing page's three rows are read as a
 * division of the credit; the gate closes hermes while the plan's own credit is $3.00 or less, or no division was read in two hours; the
 * page is read after a hermes turn and hourly while it is in use; the Payments row says what is left and that the top-up is untouched.
 * Fixtures and a scripted call only: no provider, no Chrome, no program. Made-up figures: $32.65 in all, $4.25 top-up,
 * $28.40 subscription, $1.60 spent this period.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { BrowseStream } from "../src/browse/stream.ts";
import { parseConfig } from "../src/config/load.ts";
import { paymentsSchema } from "../src/config/schema.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import { buildOverview } from "../src/payments/overview.ts";
import { KEYSCAN, PageReader, PLAN_CREDIT_PAGE_ID, pagePrompt, readingFrom } from "../src/payments/pages.ts";
import { nodeLabel, PLAN_CREDIT_FLOOR_USD, PLAN_CREDIT_FRESH_MS, PLAN_CREDIT_READS_FIRST_NOTE, PLAN_CREDIT_WAIT_MS, planCreditVerdict, planCreditWords, planSignedOutWords, signedOutHere } from "../src/payments/plan-credit.ts";
import { allPages, pageProvider } from "../src/payments/providers.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { overReason, Placement, type PlacementDeps } from "../src/programs/placement.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { ProgramRequest, TurnResult } from "../src/programs/types.ts";
import { Store } from "../src/store/index.ts";
import { keyCards, planCreditWords as viewWords } from "../src/ui/payments-view.js";
import { configYaml } from "./helpers.ts";

const NOUS = allPages().find((p) => p.id === "nous:billing")!;
const NOW = Date.parse("2026-12-15T20:00:00.000Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** The billing page's text, laid out as the page is, with made-up amounts (no secrets, no address). */
const BILLING = "BALANCE BREAKDOWN | Billing | $32.65 | Top-up credits | $4.25 | Subscription credits | $28.40 | Renews Dec 20, 2026 | Spent this period | $1.60 | View detailed usage";
const SPLIT = { subscriptionUsd: 28.40, topupUsd: 4.25, spentPeriodUsd: 1.60 };
const when = { at: new Date(NOW), zone: "America/New_York" };

describe("reading the split from the billing page", () => {
  it("names the page's three rows as a read of the Nous billing page, with its balance still read", () => {
    expect(NOUS.reads).toEqual(["balance", "split", "renewal"]);
    expect(pageProvider(NOUS)).toBe("nous");
    const prompt = pagePrompt(NOUS);
    expect(prompt).toContain("subscription credits");
    expect(prompt).toContain("top-up credits");
    expect(prompt).toContain("spent this period");
  });

  it("keeps the page's figures: $28.40 plan credit, $4.25 top-up, $1.60 spent, beside the $32.65 balance", () => {
    const got = readingFrom({ code: "ok", balanceUsd: 32.65, split: SPLIT }, NOUS, when);
    expect(got).toEqual({ reading: expect.objectContaining({ code: "ok", balanceUsd: 32.65, split: SPLIT }) });
  });

  it("keeps a split only with both halves, drops a figure that is not a plain amount, and keeps none for a page that does not read it", () => {
    expect(readingFrom({ code: "ok", balanceUsd: 32.65, split: { subscriptionUsd: 28.40 } }, NOUS, when)).toMatchObject({ reading: { split: null, balanceUsd: 32.65 } });
    expect(readingFrom({ code: "ok", split: { topupUsd: 4.25 } }, NOUS, when)).toMatchObject({ reading: { code: "not_on_page", split: null } });
    expect(readingFrom({ code: "ok", split: { subscriptionUsd: -2, topupUsd: 4.25 } }, NOUS, when)).toMatchObject({ reading: { split: null } });
    expect(readingFrom({ code: "ok", split: { subscriptionUsd: "28.40", topupUsd: 4.25 } }, NOUS, when)).toMatchObject({ reading: { split: null } });
    // Without the spend row the split still stands; the spend is optional.
    expect(readingFrom({ code: "ok", split: { subscriptionUsd: 28.40, topupUsd: 4.25 } }, NOUS, when)).toMatchObject({ reading: { split: { subscriptionUsd: 28.40, topupUsd: 4.25, spentPeriodUsd: null } } });
    const other = allPages().find((p) => p.id === "anthropic:console-billing")!;
    expect(readingFrom({ code: "ok", balanceUsd: 5, split: SPLIT }, other, when)).toMatchObject({ reading: { split: null } });
  });
});

describe("the gate", () => {
  const read = (ms: number, subscriptionUsd: number) => ({ at: iso(ms), subscriptionUsd });

  it("lets hermes run on a fresh reading with more than $3.00 of plan credit, however small the top-up is", () => {
    expect(planCreditVerdict(read(NOW - 60_000, 28.40), NOW)).toEqual({ out: false });
    expect(planCreditVerdict(read(NOW - 60_000, 3.01), NOW)).toEqual({ out: false });
    expect(PLAN_CREDIT_FLOOR_USD).toBe(3);
  });

  it("keeps what the plan gave this period where the page says it", () => {
    expect(pagePrompt(NOUS)).toContain("split.grantedUsd");
    expect(readingFrom({ code: "ok", split: { ...SPLIT, grantedUsd: 22 } }, NOUS, when)).toMatchObject({ reading: { split: { ...SPLIT, grantedUsd: 22 } } });
    expect(readingFrom({ code: "ok", split: { ...SPLIT, grantedUsd: -1 } }, NOUS, when)).toEqual(expect.objectContaining({ reading: expect.objectContaining({ split: SPLIT }) }));
  });

  it("closes it at $3.00 or less, naming the figure and that the top-up is never spent", () => {
    expect(planCreditVerdict(read(NOW - 60_000, 2.99), NOW).out).toBe(true);
    const at3 = planCreditVerdict(read(NOW - 60_000, 3), NOW);
    expect(at3.out).toBe(true);
    expect(at3.note).toBe("hermes runs on Nous plan credit only, and $3.00 of it is left ($3.00 or less); the top-up credit is never spent");
    expect(planCreditVerdict(read(NOW - 60_000, 3.01), NOW)).toEqual({ out: false });
    // The old floor no longer lets it run.
    expect(planCreditVerdict(read(NOW - 60_000, 1.01), NOW).out).toBe(true);
    expect(planCreditVerdict(read(NOW - 60_000, 1.60), NOW).note).toContain("$1.60 of it is left");
    expect(planCreditVerdict(read(NOW - 60_000, -0.05), NOW).note).toContain("$0.00 of it is left");
  });

  it("closes it when no reading is younger than two hours, or none was ever read", () => {
    expect(PLAN_CREDIT_FRESH_MS).toBe(2 * HOUR);
    expect(planCreditVerdict(read(NOW - 2 * HOUR, 28.40), NOW)).toEqual({ out: false });
    const stale = planCreditVerdict(read(NOW - 2 * HOUR - 1, 28.40), NOW);
    expect(stale.out).toBe(true);
    expect(stale.note).toContain("has not been read in the last 2 hours");
    expect(planCreditVerdict(null, NOW).out).toBe(true);
  });
});

describe("the words on the Payments row", () => {
  it("says what is left and that the top-up is untouched", () => {
    expect(planCreditWords({ subscriptionUsd: 28.40, topupUsd: 4.25 })).toBe("plan credit $28.40 left, top-up $4.25 untouched");
    expect(viewWords({ subscriptionUsd: 28.40, topupUsd: 4.25 })).toBe("plan credit $28.40 left, top-up $4.25 untouched");
    expect(viewWords({ subscriptionUsd: 28.40, topupUsd: 4.25, stale: true })).toBe("plan credit $28.40 left, top-up $4.25 untouched (not read for over 2 hours)");
    expect(viewWords(undefined)).toBe("");
  });

  it("reaches the Nous key's line from the overview, and not another provider's", () => {
    const account = (id: string, provider: string) => ({ id, provider, label: provider, source: "keychain" as const, kind: "inference" as const, usable: true, capped: false, balanceUsd: null, spentThisMonthUsd: null, spentTodayUsd: 0, runwayDays: null, reading: null, verifiedOk: true, verifiedCode: null, fingerprint: "x", shared: false, capPerDayUsd: null, sealed: null });
    const base = { now: new Date(NOW), accounts: [account("nous-1", "nous"), account("other-1", "openrouter")] as never, subscriptions: [], totals: { monthlyUsd: 0, meteredUsd: 0, balanceUsd: 0 } as never, unproven: [], allowance: {} };
    const ov = buildOverview({ ...base, planCredit: { nous: { ...SPLIT, at: iso(NOW - 600_000) } } });
    const nous = ov.payg.find((p) => p.id === "nous-1")!;
    expect(nous.planCredit).toEqual({ ...SPLIT, at: iso(NOW - 600_000), stale: false });
    expect(ov.payg.find((p) => p.id === "other-1")!.planCredit).toBeUndefined();
    const cards = keyCards(ov, (p: string) => p);
    const line = [...cards.need, ...cards.read, ...cards.rest].flatMap((c: { lines: { id: string; planCredit: string }[] }) => c.lines).find((l: { id: string }) => l.id === "nous-1");
    expect(line?.planCredit).toBe("plan credit $28.40 left, top-up $4.25 untouched");
    const old = buildOverview({ ...base, planCredit: { nous: { ...SPLIT, at: iso(NOW - 3 * HOUR) } } });
    expect(old.payg.find((p) => p.id === "nous-1")!.planCredit!.stale).toBe(true);
    expect(buildOverview(base).payg.find((p) => p.id === "nous-1")!.planCredit).toBeUndefined();
  });
});

function rig(verdict: () => { out: boolean; note?: string; readsFirst?: true } | null, extra: Partial<ConstructorParameters<typeof ProgramService>[0]> = {}) {
  const home = mkdtempSync(join(tmpdir(), "n1-home-"));
  const events: { level: string; type: string; msg: string }[] = [];
  const spawned: string[] = [];
  const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n      binary: /bin/true\n      models:\n        - { id: google/gemini-3.8-flash }\n`).programs;
  let now = NOW;
  const svc = new ProgramService({
    config: () => config,
    store: new Store(":memory:"),
    root: join(home, "program-work"),
    env: () => ({ PATH: process.env["PATH"], HOME: home }),
    home,
    record: (e) => events.push(e),
    executable: () => true,
    spawn: ((bin: string) => {
      spawned.push(bin);
      throw new Error("no program starts in this test");
    }) as never,
    look: async () => ({ code: 0, stdout: "nous", stderr: "" }),
    // The machine's own state must not decide a test: memory pressure is read from sysctl and the gateway's process table from the host unless given.
    pressure: () => 1,
    gateway: { alive: () => false, command: async () => null, signal: () => undefined, sleep: async () => undefined },
    planCredit: (surface) => (surface === "hermes" ? verdict() : null),
    lastTurnAt: () => null,
    now: () => now,
    ...extra,
  });
  const req = (id = "r1"): ProgramRequest => ({ requestId: id, surface: "hermes", model: "google/gemini-3.8-flash", tools: [], input: [{ role: "user", content: "x" }], files: [] });
  return { svc, events, spawned, req, tick: (ms: number) => (now += ms) };
}

describe("the service: hermes is out, passed over, and refused", () => {
  const OUT = { out: true, note: "hermes runs on Nous plan credit only, and $1.60 of it is left ($3.00 or less); the top-up credit is never spent" };

  it("says in the heartbeat that hermes's allowance is out, with the words and no reset time; other surfaces say nothing new", () => {
    const r = rig(() => OUT);
    const beat = r.svc.heartbeat();
    expect(beat["hermes"]!.allowance).toEqual({ out: true, note: OUT.note });
    expect(beat["claude-code"]!.allowance).toEqual({ out: false });
    const open = rig(() => ({ out: false }));
    expect(open.svc.heartbeat()["hermes"]!.allowance).toEqual({ out: false });
  });

  it("refuses a turn naming hermes as allowance before anything starts, and the refusal is passed over by placement", async () => {
    const r = rig(() => OUT);
    const answer = await r.svc.turn(r.req());
    expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "allowance", detail: OUT.note });
    expect("until" in (answer as object)).toBe(false);
    expect(r.spawned).toEqual([]);
    expect(overReason(answer)).toEqual({ reason: "allowance" });
    // A client that asks every few seconds is one event line a quarter hour.
    await r.svc.turn(r.req("r2"));
    expect(r.events.filter((e) => e.type === "program.allowance")).toEqual([{ level: "info", type: "program.allowance", msg: `hermes: turned away without a turn: ${OUT.note}` }]);
    r.tick(16 * 60_000);
    await r.svc.turn(r.req("r3"));
    expect(r.events.filter((e) => e.type === "program.allowance")).toHaveLength(2);

    // Placement reads the heartbeat's state: hermes is passed over as `allowance`, the next candidate runs.
    const placed: string[] = [];
    const deps: PlacementDeps = {
      on: () => true,
      state: (site) => r.svc.heartbeat()[site] ?? null,
      busy: () => false,
      turn: async (request) => {
        placed.push(request.surface);
        return { ok: true, text: "an answer", finish: "stop", by: { surface: request.surface, model: null, effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: [], cleanup: () => undefined } as TurnResult;
      },
      store: new Store(":memory:"),
      record: () => undefined,
      now: () => NOW,
    };
    const out = await new Placement(deps).place({ requestId: "p1", surface: "hermes", candidates: [{ site: "hermes", sub: "nous", model: "default" }, { site: "claude-code", sub: "claude", model: "default" }], tools: [], input: [{ role: "user", content: "x" }], files: [] } as ProgramRequest);
    expect(placed).toEqual(["claude-code"]);
    expect(out).toMatchObject({ ok: true, placement: { passedOver: [{ site: "hermes", reason: "allowance" }] } });
  });

  it("runs the turn once the plan credit is read and is over the floor, and notes the use for the page reader", async () => {
    let verdict: { out: boolean; note?: string } = OUT;
    const r = rig(() => verdict);
    expect(r.svc.usedAt("hermes")).toBeNull();
    await r.svc.turn(r.req());
    // Turned away, the ask still counts as use: the page is read so the next ask can run.
    expect(r.svc.usedAt("hermes")).toBe(NOW);
    verdict = { out: false };
    r.tick(5 * 60_000);
    await r.svc.turn(r.req("r2"));
    expect(r.spawned.length).toBeGreaterThan(0);
    expect(r.svc.usedAt("hermes")).toBe(NOW + 5 * 60_000);
  });
});

/* ---------- reading the page often while hermes is in use ---------- */

const DEVICE = "0b5e0000-0000-4000-8000-00000000b001";
const TAB = 401845874;
type Step = { tool: string; input?: Record<string, unknown>; result: string };
const use = (id: string, tool: string, input: object) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: `mcp__claude-in-chrome__${tool}`, input }] } });
const res = (id: string, text: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });
const tabs = (url: string) => `Tab Context:\n- Executed on tabId: ${TAB}\n- Available tabs:\n  • tabId ${TAB}: "Page" ("${url}")`;
const scan = (text: string): string => vm.runInNewContext(KEYSCAN, { document: { body: { innerText: text, replaceChildren() { this.innerText = ""; } } } }) as string;
const visit = (url: string, text: string): Step[] => [
  { tool: "list_connected_browsers", result: JSON.stringify([{ deviceId: DEVICE, osPlatform: "macOS", isLocal: true, inUse: true }]) },
  { tool: "tabs_context_mcp", input: { createIfEmpty: true }, result: `{"availableTabs":[],"tabGroupId":1}` },
  { tool: "navigate", input: { tabId: TAB, url }, result: `Navigated to ${url} \n\n${tabs(url)}` },
  { tool: "javascript_tool", input: { action: "javascript_exec", text: KEYSCAN, tabId: TAB }, result: `${scan(text)}\n\n${tabs(url)}` },
  { tool: "get_page_text", result: text },
  { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed tab." },
];
function run(request: BrowseRequest, steps: Step[], answer: unknown): BrowseOutcome {
  const stream = new BrowseStream({ devices: [DEVICE], hosts: request.hosts ?? null, maxSteps: request.maxSteps, mode: "browse", ...request.rules });
  let violation: { kind: string; detail: string } | null = null;
  for (const [i, step] of steps.entries()) {
    violation = stream.line(use(`t${i}`, step.tool, step.input ?? {})) ?? stream.line(res(`t${i}`, step.result));
    if (violation) break;
  }
  return { ok: violation === null, failure: violation ? `${violation.kind}: ${violation.detail}` : null, answer: violation ? null : answer, steps: stream.summary.steps, ms: 900, effort: 1, model: "scripted" } as unknown as BrowseOutcome;
}

function pages(opts: { used: () => number | null; answer?: unknown; node?: string } = { used: () => null }) {
  const store = new Store(":memory:");
  const events: { level: string; type: string; msg: string }[] = [];
  const visits: string[] = [];
  let now = NOW;
  const flags = { pages: true as boolean | string[], making: false, driverOk: true };
  const keys = new MemoryKeyStore();
  let n = 0;
  const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-${++n}`, onKey: () => {} });
  const subscriptions = new PaygSubscriptions({ store, now: () => new Date(now) });
  const ledger = new PaygReadings(store);
  const reader = new PageReader({
    store,
    config: () => paymentsSchema.parse({ pages: flags.pages }),
    seats: () => null,
    browse: (request) => {
      visits.push(iso(now));
      return Promise.resolve(run(request, visit(NOUS.url, BILLING), opts.answer ?? { code: "ok", balanceUsd: 32.65, split: SPLIT }));
    },
    makeRunning: () => flags.making,
    driver: () => (flags.driverOk ? { ok: true } : { ok: false, why: "allowance" }),
    subscriptions: () => subscriptions.list(),
    accounts: async () => (await accounts.list()).map((a) => ({ id: a.id, provider: a.provider })),
    ledger,
    allowances: new PlanAllowances(store),
    hermesUsedAt: opts.used,
    record: (e) => events.push(e),
    now: () => new Date(now),
    settle: async () => undefined,
    ...(opts.node !== undefined ? { node: () => opts.node } : {}),
  });
  return { store, reader, events, visits, ledger, accounts, flags, advance: (ms: number) => (now += ms), at: () => new Date(now) };
}

describe("a visit to the billing page keeps the split", () => {
  it("stores the division once for the provider, and the balance on the key as before", async () => {
    const h = pages();
    const a = await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    const b = await h.accounts.create({ provider: "nous", label: "Second", key: "MADEUP-n1_key_5555555555.xyz" });
    const done = await ((await h.reader.readNow(PLAN_CREDIT_PAGE_ID)) as { started: Promise<{ code: string; figures: number }> }).started;
    expect(done).toMatchObject({ code: "ok", figures: 2 });
    expect(h.store.latestPlanCredit("nous")).toEqual({ provider: "nous", grantedUsd: null, at: iso(NOW), ...SPLIT });
    expect(h.store.latestPlanCredit("openrouter")).toBeNull();
    expect(h.ledger.planCredit("nous")).toEqual({ ...SPLIT, grantedUsd: null, at: iso(NOW) });
    expect(h.store.latestPaygReading(a.id, "page")).toMatchObject({ balanceUsd: 32.65 });
    expect(h.store.latestPaygReading(b.id, "page")).toMatchObject({ balanceUsd: 32.65 });
    expect(JSON.stringify(h.events)).not.toContain("28.40");
  });

  // Card P3: the same page states when the subscription credits renew; the plan keeps that day, and a page that states none leaves it unset (never guessed).
  it("gives the plan the renewal day the billing page states, and none where it states none", async () => {
    const asked = async (answer: unknown) => {
      const h = pages({ used: () => null, answer });
      await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
      const plan = new PaygSubscriptions({ store: h.store, now: () => h.at() }).create({ provider: "nous", plan: "Nous Plus", priceUsd: 20, interval: "month", surfaces: ["hermes"] });
      await ((await h.reader.readNow(PLAN_CREDIT_PAGE_ID)) as { started: Promise<unknown> }).started;
      return { latest: h.reader.planReadings(h.at()).latest[plan.id], h };
    };
    const stated = await asked({ code: "ok", balanceUsd: 32.65, renewsOn: "2026-12-20", split: SPLIT });
    expect(stated.latest).toMatchObject({ renewsOn: "2026-12-20", usage: null });
    // The split and the key's balance are kept as before.
    expect(stated.h.store.latestPlanCredit("nous")).toEqual({ provider: "nous", grantedUsd: null, at: iso(NOW), ...SPLIT });
    const silent = await asked({ code: "ok", balanceUsd: 32.65, split: SPLIT });
    expect(silent.latest).toBeUndefined();
  });

  it("keeps no division from an answer that has none", async () => {
    const h = pages({ used: () => null, answer: { code: "ok", balanceUsd: 32.65 } });
    await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    await ((await h.reader.readNow(PLAN_CREDIT_PAGE_ID)) as { started: Promise<unknown> }).started;
    expect(h.store.latestPlanCredit("nous")).toBeNull();
  });
});

describe("how often the page is read for hermes", () => {
  async function ready(used: () => number | null) {
    const h = pages({ used });
    await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    return h;
  }

  it("reads nothing while hermes has not been used, or not in the last day, or the switch is off", async () => {
    let used: number | null = null;
    const h = await ready(() => used);
    await h.reader.tickCredit(h.at());
    expect(h.visits).toEqual([]);
    used = NOW - 25 * HOUR;
    await h.reader.tickCredit(h.at());
    expect(h.visits).toEqual([]);
    used = NOW - 60_000;
    h.flags.pages = false;
    await h.reader.tickCredit(h.at());
    expect(h.visits).toEqual([]);
  });

  // Card NB1: `payments.pages` may list the pages a node opens; a node that is not the mini says the one it needs.
  it("with `pages: [nous:billing]` reads for hermes as with `true`, the hourly and the refresh both, and opens no other page", async () => {
    const h = await ready(() => NOW - 60_000);
    h.flags.pages = ["nous:billing"];
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(1);
    h.advance(3 * 3_600_000);
    expect(await h.reader.refreshCredit(1)).toBe(true);
    expect(h.visits).toHaveLength(2);
    expect(await h.reader.due(h.at())).toEqual([]);
  });

  it("with a list that leaves the billing page out reads nothing for hermes, neither after a turn nor on a turn's wait, and refuses the button for it", async () => {
    const h = await ready(() => NOW - 60_000);
    h.flags.pages = ["openai:chatgpt-usage"];
    await h.reader.tickCredit(h.at());
    expect(await h.reader.refreshCredit(1)).toBe(false);
    expect(h.visits).toEqual([]);
    expect(await h.reader.readNow(PLAN_CREDIT_PAGE_ID)).toEqual({ refused: "not_listed" });
    expect(h.visits).toEqual([]);
    // An empty list is the switch off: the button works, hermes reads nothing.
    h.flags.pages = [];
    await h.reader.tickCredit(h.at());
    expect(h.visits).toEqual([]);
    expect("started" in (await h.reader.readNow(PLAN_CREDIT_PAGE_ID))).toBe(true);
  });

  it("reads after a hermes turn, then not again for 20 minutes, then after the next turn, and hourly while it is in use", async () => {
    let used: number | null = NOW - 60_000;
    const h = await ready(() => used);
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(1);
    // A turn finishes 5 minutes later: too soon.
    h.advance(5 * 60_000);
    used = NOW + 4 * 60_000;
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(1);
    // The 20 minutes are up, and a turn has run since the visit.
    h.advance(16 * 60_000);
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(2);
    // No turn since: nothing at 40 minutes, the hourly read at an hour from the last good reading.
    h.advance(25 * 60_000);
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(2);
    h.advance(36 * 60_000);
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(3);
    expect(h.events.filter((e) => /plan credit/.test(e.msg)).map((e) => e.msg.replace(/^nous:billing: /, ""))).toEqual([
      "read for hermes's plan credit (hermes ran or was asked for since the last visit)",
      "read for hermes's plan credit (hermes ran or was asked for since the last visit)",
      "read for hermes's plan credit (the hourly read while hermes is in use)",
    ]);
  });

  it("waits for a make and for the driver, and never reads a page with no key to read it for", async () => {
    const h = await ready(() => NOW - 60_000);
    h.flags.making = true;
    await h.reader.tickCredit(h.at());
    h.flags.making = false;
    h.flags.driverOk = false;
    await h.reader.tickCredit(h.at());
    expect(h.visits).toEqual([]);
    const bare = pages({ used: () => NOW - 60_000 });
    await bare.reader.tickCredit(bare.at());
    expect(bare.visits).toEqual([]);
  });
});


/* ---------- card HC1: an old figure is read first, by the turn that waits for it ---------- */

describe("card HC1: the verdict on an old figure", () => {
  const read = (ms: number, subscriptionUsd: number) => ({ at: iso(ms), subscriptionUsd });
  it("offers hermes and reads first where the figure is above the floor, older than two hours, and the page can be read here", () => {
    expect(planCreditVerdict(read(NOW - 2 * HOUR - 1, 16.75), NOW, { canRead: true })).toEqual({ out: false, readsFirst: true, note: "reads its credit first, about 40 seconds" });
    expect(PLAN_CREDIT_READS_FIRST_NOTE).toBe("reads its credit first, about 40 seconds");
    expect(PLAN_CREDIT_WAIT_MS).toBe(120_000);
  });
  it("is closed as before where the page cannot be read here, where no figure was read, and where the last one is at or under the floor", () => {
    const stale = planCreditVerdict(read(NOW - 3 * HOUR, 16.75), NOW);
    expect(stale.out).toBe(true);
    expect(stale.note).toContain("has not been read in the last 2 hours");
    expect(planCreditVerdict(read(NOW - 3 * HOUR, 16.75), NOW, { canRead: false })).toEqual(stale);
    expect(planCreditVerdict(null, NOW, { canRead: true }).out).toBe(true);
    expect(planCreditVerdict(read(NOW - 3 * HOUR, 3), NOW, { canRead: true }).out).toBe(true);
    expect(planCreditVerdict(read(NOW - 3 * HOUR, 1.60), NOW, { canRead: true }).out).toBe(true);
    expect(planCreditVerdict({ at: "not a time", subscriptionUsd: 16.75 }, NOW, { canRead: true }).out).toBe(true);
  });
  it("leaves a fresh figure as it was: open above the floor, closed at or under it, whatever the page can do", () => {
    expect(planCreditVerdict(read(NOW - 60_000, 16.75), NOW, { canRead: true })).toEqual({ out: false });
    expect(planCreditVerdict(read(NOW - 60_000, 3), NOW, { canRead: true }).out).toBe(true);
  });
});

describe("card HC1: a turn waits for one reading of its own", () => {
  const READS = { out: false, readsFirst: true as const, note: PLAN_CREDIT_READS_FIRST_NOTE };
  /** A verdict that is old until `read()` is called, then what the new figure says. */
  function reading(after: { out: boolean; note?: string }) {
    let fresh = false;
    const calls: number[] = [];
    let release: (ok: boolean) => void = () => undefined;
    return {
      verdict: () => (fresh ? after : READS),
      refresh: () => {
        calls.push(Date.now());
        return new Promise<boolean>((done) => {
          release = (ok) => {
            fresh = ok;
            done(ok);
          };
        });
      },
      calls,
      finish: (ok: boolean) => release(ok),
    };
  }

  it("says in the heartbeat that hermes is offered, with the words, and readsFirst", () => {
    const r = rig(() => READS);
    expect(r.svc.heartbeat()["hermes"]!.allowance).toEqual({ out: false, note: PLAN_CREDIT_READS_FIRST_NOTE, readsFirst: true });
    expect(r.svc.heartbeat()["claude-code"]!.allowance).toEqual({ out: false });
  });

  it("two turns arriving on an old figure share one reading, then both run on it", async () => {
    const reader = reading({ out: false });
    const r = rig(reader.verdict, { refreshCredit: reader.refresh });
    const first = r.svc.turn(r.req("a"));
    const second = r.svc.turn(r.req("b"));
    await new Promise((done) => setTimeout(done, 20));
    expect(reader.calls).toHaveLength(1);
    expect(r.spawned).toEqual([]);
    reader.finish(true);
    await Promise.allSettled([first, second]);
    expect(r.spawned.length).toBeGreaterThan(0);
    expect(r.events.filter((e) => /waits for its plan credit/.test(e.msg))).toHaveLength(1);
  });

  it("never runs on the old figure: a reading that failed refuses the turn with allowance words, nothing starts, and placement passes it over", async () => {
    const reader = reading({ out: false });
    const r = rig(reader.verdict, { refreshCredit: reader.refresh });
    const turn = r.svc.turn(r.req());
    await new Promise((done) => setTimeout(done, 10));
    reader.finish(false);
    const answer = await turn;
    expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "allowance", detail: expect.stringContaining("could not be read just now") });
    expect(r.spawned).toEqual([]);
    expect(overReason(answer)).toEqual({ reason: "allowance" });
    // No refresh dependency at all (a node that cannot read the page): the same refusal, at once.
    const none = rig(() => READS);
    expect(await none.svc.turn(none.req())).toMatchObject({ ok: false, kind: "allowance" });
    expect(none.spawned).toEqual([]);
  });

  it("never runs on the old figure even when the reader says it read: the verdict is asked again, and a figure still old refuses the turn", async () => {
    const r = rig(() => READS, { refreshCredit: async () => true });
    expect(await r.svc.turn(r.req())).toMatchObject({ ok: false, kind: "allowance", detail: expect.stringContaining("could not be read just now") });
    expect(r.spawned).toEqual([]);
  });

  it("is refused with today's words where the new figure is at or under the floor", async () => {
    const reader = reading({ out: true, note: "hermes runs on Nous plan credit only, and $2.10 of it is left ($3.00 or less); the top-up credit is never spent" });
    const r = rig(reader.verdict, { refreshCredit: reader.refresh });
    const turn = r.svc.turn(r.req());
    await new Promise((done) => setTimeout(done, 10));
    reader.finish(true);
    expect(await turn).toMatchObject({ ok: false, kind: "allowance", detail: expect.stringContaining("$2.10 of it is left") });
    expect(r.spawned).toEqual([]);
  });

  it("waits at most two minutes, and a turn cancelled while it waits stops at once", async () => {
    vi.useFakeTimers();
    try {
      const reader = reading({ out: false });
      const r = rig(reader.verdict, { refreshCredit: reader.refresh });
      const long = r.svc.turn(r.req("long"));
      await vi.advanceTimersByTimeAsync(PLAN_CREDIT_WAIT_MS - 1_000);
      let settled = false;
      void long.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await long).toMatchObject({ ok: false, kind: "allowance", detail: expect.stringContaining("could not be read just now") });
      let cancelled = false;
      const other = r.svc.turn({ ...r.req("gone"), cancelled: () => cancelled });
      await vi.advanceTimersByTimeAsync(2_000);
      cancelled = true;
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await other).toMatchObject({ ok: false, kind: "allowance" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not asked at all while the figure is fresh", async () => {
    const calls: string[] = [];
    const r = rig(() => ({ out: false }), { refreshCredit: async () => (calls.push("read"), true) });
    await r.svc.turn(r.req());
    expect(calls).toEqual([]);
  });
});

describe("card HC1: placement never chooses hermes on an old figure by itself", () => {
  const stateOf = (readsFirst: boolean): Record<string, any> => ({ hermes: { driver: { ok: true }, allowance: { out: false, ...(readsFirst ? { readsFirst: true as const } : {}) } }, "claude-code": { driver: { ok: true }, allowance: { out: false } } });
  function place(candidates: { site: "hermes" | "claude-code"; sub: string; model: string }[], readsFirst: boolean) {
    const placed: string[] = [];
    const deps: PlacementDeps = {
      on: () => true,
      state: (site) => stateOf(readsFirst)[site] ?? null,
      busy: () => false,
      turn: async (request) => {
        placed.push(request.surface);
        return { ok: true, text: "an answer", finish: "stop", by: { surface: request.surface, model: null, effort: null, tools: [], permissions: "default" }, usage: {}, trace: [], artifacts: [], cleanup: () => undefined } as TurnResult;
      },
      store: new Store(":memory:"),
      record: () => undefined,
      now: () => NOW,
    };
    return new Placement(deps).place({ requestId: "p1", surface: candidates[0]!.site, candidates, tools: [], input: [{ role: "user", content: "x" }], files: [] } as never).then((out) => ({ out, placed }));
  }
  it("passes it over in a list with another surface, and runs it where the request names it alone, or where its figure is not old", async () => {
    const mixed = [{ site: "hermes" as const, sub: "nous", model: "default" }, { site: "claude-code" as const, sub: "claude", model: "default" }];
    const old = await place(mixed, true);
    expect(old.placed).toEqual(["claude-code"]);
    expect(old.out).toMatchObject({ placement: { passedOver: [{ site: "hermes", reason: "allowance" }] } });
    expect((await place([mixed[0]!], true)).placed).toEqual(["hermes"]);
    expect((await place(mixed, false)).placed).toEqual(["hermes"]);
  });
});

describe("card HC1: the page reader's one reading, now", () => {
  async function ready() {
    const h = pages({ used: () => null });
    await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    return h;
  }
  const FIGURE = () => 0;

  it("reads the page once, and says it was for a waiting turn; a second ask in the same minute finds the reading and reads nothing", async () => {
    const h = await ready();
    expect(await h.reader.refreshCredit()).toBe(true);
    expect(h.visits).toHaveLength(1);
    expect(h.events.map((e: { msg: string }) => e.msg)).toContain("nous:billing: read for a hermes turn waiting on its plan credit");
    expect(await h.reader.refreshCredit()).toBe(true);
    expect(h.visits).toHaveLength(1);
    // Three hours on, the figure is old: it reads again.
    h.advance(3 * HOUR);
    expect(await h.reader.refreshCredit()).toBe(true);
    expect(h.visits).toHaveLength(2);
    void FIGURE;
  });

  it("two asks at once make one visit", async () => {
    const h = await ready();
    const both = await Promise.all([h.reader.refreshCredit(), h.reader.refreshCredit()]);
    expect(both).toEqual([true, true]);
    expect(h.visits).toHaveLength(1);
  });

  it("reads nothing, and says false, with the switch off, a make running, the driver out, or no key to read it for", async () => {
    const h = await ready();
    h.flags.pages = false;
    expect(await h.reader.refreshCredit()).toBe(false);
    h.flags.pages = true;
    h.flags.making = true;
    expect(await h.reader.refreshCredit()).toBe(false);
    h.flags.making = false;
    h.flags.driverOk = false;
    expect(await h.reader.refreshCredit()).toBe(false);
    expect(h.visits).toEqual([]);
    const none = pages({ used: () => null });
    expect(await none.reader.refreshCredit()).toBe(false);
    expect(none.visits).toEqual([]);
  });

  it("says false where the visit stated no figure, and keeps the old one old", async () => {
    const h = pages({ used: () => null, answer: { code: "not_on_page" } });
    await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    expect(await h.reader.refreshCredit()).toBe(false);
  });
});


/* ---------- card NC1: the Nous page signed out in the owner's Chrome ---------- */

describe("card NC1: a signed-out Nous page is not visited again and again", () => {
  async function ready(used: () => number | null, answer: unknown = { code: "signed_out" }) {
    const opts = { used, answer };
    const h = pages(opts);
    await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    return { ...h, opts };
  }
  const code = (h: { store: Store }) => h.store.paygPageState(PLAN_CREDIT_PAGE_ID)?.code;

  it("after a visit that ended signed_out the page waits six hours, hermes or no hermes, then looks once more", async () => {
    let used: number | null = NOW - 60_000;
    const h = await ready(() => used);
    await h.reader.tickCredit(h.at());
    expect(code(h)).toBe("signed_out");
    expect(h.visits).toHaveLength(1);
    // Hermes runs again and again; every 25 minutes a turn has ended since the last visit.
    for (const minutes of [25, 50, 75, 120, 240, 359]) {
      const at = new Date(NOW + minutes * 60_000);
      used = at.getTime() - 60_000;
      await h.reader.tickCredit(at);
    }
    expect(h.visits).toHaveLength(1);
    const later = new Date(NOW + 6 * HOUR + 60_000);
    used = later.getTime() - 60_000;
    await h.reader.tickCredit(later);
    expect(h.visits).toHaveLength(2);
  });

  it("a good reading of the page, however it came, ends the wait at once", async () => {
    let used: number | null = NOW - 60_000;
    const h = await ready(() => used);
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(1);
    // The owner signed in; the owner's button an hour on reads the page and finds it good.
    h.opts.answer = { code: "ok", balanceUsd: 32.65, split: SPLIT };
    h.advance(61 * 60_000);
    const pressed = await h.reader.readNow(PLAN_CREDIT_PAGE_ID);
    expect("started" in pressed).toBe(true);
    if ("started" in pressed) await pressed.started;
    expect(code(h)).toBe("ok");
    expect(h.visits).toHaveLength(2);
    // Hermes ran since: the 20 minutes are up, nothing waits any longer.
    h.advance(21 * 60_000);
    used = h.at().getTime() - 60_000;
    await h.reader.tickCredit(h.at());
    expect(h.visits).toHaveLength(3);
  });

  it("a turn waiting on the page is refused at once within ten minutes of a signed-out visit, then makes one new try", async () => {
    const h = await ready(() => null);
    expect(await h.reader.refreshCredit()).toBe(false);
    expect(h.visits).toHaveLength(1);
    expect(code(h)).toBe("signed_out");
    h.advance(5 * 60_000);
    expect(await h.reader.refreshCredit()).toBe(false);
    expect(h.visits).toHaveLength(1);
    h.advance(6 * 60_000);
    expect(await h.reader.refreshCredit()).toBe(false);
    expect(h.visits).toHaveLength(2);
    // And once they have signed in, the next turn finds it good.
    h.advance(11 * 60_000);
    h.opts.answer = { code: "ok", balanceUsd: 32.65, split: SPLIT };
    expect(await h.reader.refreshCredit()).toBe(true);
    expect(h.visits).toHaveLength(3);
  });

  it("names the reason in the machine's words once the reading is old, and changes nothing else about the verdict", () => {
    const old = { at: iso(NOW - 3 * HOUR), subscriptionUsd: 16.75 };
    expect(planCreditVerdict(old, NOW, { signedOutIn: "mini" })).toEqual({ out: true, note: planSignedOutWords("mini") });
    expect(planSignedOutWords("mini")).toContain("signed out in the Chrome of mini");
    // Without the reason, or with a fresh figure, or at the floor, the words and the verdict are as they were.
    expect(planCreditVerdict(old, NOW, { signedOutIn: null }).note).toMatch(/has not been read in the last 2 hours/);
    expect(planCreditVerdict(null, NOW).note).toMatch(/has not been read in the last 2 hours/);
    expect(planCreditVerdict({ at: iso(NOW - 60_000), subscriptionUsd: 16.75 }, NOW, { signedOutIn: "mini" })).toEqual({ out: false });
    expect(planCreditVerdict({ at: iso(NOW - 60_000), subscriptionUsd: PLAN_CREDIT_FLOOR_USD }, NOW, { signedOutIn: "mini" }).note).toMatch(/\$3\.00 or less/);
    // An old figure above the floor on a node that reads the page is still offered, and still read first.
    expect(planCreditVerdict(old, NOW, { canRead: true, signedOutIn: "mini" })).toMatchObject({ out: false, readsFirst: true });
  });

  it("a turn that could not read the page says why in the refusal; the code and the kind are the same", async () => {
    const why = planSignedOutWords("mini");
    const reads = { out: false, readsFirst: true as const, note: PLAN_CREDIT_READS_FIRST_NOTE };
    const named = rig(() => reads, { refreshCredit: async () => false, creditWhy: () => why });
    const answer = await named.svc.turn(named.req());
    expect(answer).toMatchObject({ ok: false, error: "unavailable", kind: "allowance", detail: why });
    const plain = rig(() => reads, { refreshCredit: async () => false });
    expect(await plain.svc.turn(plain.req())).toMatchObject({ ok: false, error: "unavailable", kind: "allowance", detail: "hermes runs on Nous plan credit only, and the Nous billing page could not be read just now to say how much is left" });
    expect(overReason(answer)).toEqual({ reason: "allowance" });
    expect(named.spawned).toEqual([]);
  });
});

describe("card NC1, the Linux worker's reading: a signed-out visit another machine made is not this machine's", () => {
  const SIGNED_OUT_AT = iso(NOW - 60_000);
  const GOOD = { at: iso(NOW - 3 * HOUR) };

  it("names the machine only for a visit it made itself, newer than the last good reading", () => {
    const own = { code: "signed_out", lastAt: SIGNED_OUT_AT, node: "mini" };
    expect(signedOutHere(own, GOOD, undefined)).toBe("this machine"); // no node name: the mini, said as it was
    expect(signedOutHere(own, GOOD, "mini")).toBe("mini");
    expect(signedOutHere({ ...own, node: "linuxbox" }, GOOD, "mini")).toBeNull(); // another machine's visit
    expect(signedOutHere({ ...own, node: null }, GOOD, "mini")).toBeNull(); // nobody's own
    expect(signedOutHere({ ...own, code: "redirected" }, GOOD, "mini")).toBe("mini"); // sent to a sign-in of another host
    expect(signedOutHere({ ...own, code: "ok" }, GOOD, "mini")).toBeNull();
    expect(signedOutHere(own, { at: iso(NOW) }, "mini")).toBeNull(); // a later good reading
    expect(signedOutHere(null, null, "mini")).toBeNull();
    expect(nodeLabel(undefined)).toBe("mini");
    expect(nodeLabel("linuxbox")).toBe("linuxbox");
  });

  async function adopted(node: string | undefined, visitedBy: string | null, code = "signed_out") {
    const h = pages({ used: () => NOW - 60_000, node });
    await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    h.store.notePaygPageVisit(PLAN_CREDIT_PAGE_ID, SIGNED_OUT_AT, code, null, visitedBy);
    return h;
  }

  it("waits six hours after its own visit, and does not wait for one that was another machine's or nobody's: it reads at once", async () => {
    const own = await adopted("linuxbox", "linuxbox");
    await own.reader.tickCredit(own.at());
    expect(own.visits).toHaveLength(0); // its own signed-out visit a minute ago: waits
    for (const visitedBy of ["mini", null]) {
      const h = await adopted("linuxbox", visitedBy);
      h.advance(25 * 60_000);
      await h.reader.tickCredit(h.at());
      expect(h.visits, String(visitedBy)).toHaveLength(1); // not its own: the page is read by this machine
    }
  });

  it("counts a visit that was sent to another host as signed out, for the wait and for the turn", async () => {
    const waits = await adopted("mini", "mini", "redirected");
    waits.advance(25 * 60_000);
    await waits.reader.tickCredit(waits.at());
    expect(waits.visits).toHaveLength(0);
    const turn = await adopted("mini", "mini", "redirected");
    expect(await turn.reader.refreshCredit()).toBe(false);
    expect(turn.visits).toHaveLength(0); // refused at once, no visit
  });

  it("a turn waiting on the page is refused at once only after this machine's own signed-out visit, else it reads", async () => {
    const other = await adopted("linuxbox", "mini");
    expect(await other.reader.refreshCredit()).toBe(true); // not this machine's visit: it reads the page, which now answers well
    expect(other.visits).toHaveLength(1);
  });

  it("a visit this node makes records its name", async () => {
    const h = pages({ used: () => null, node: "linuxbox" });
    await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    await h.reader.refreshCredit();
    expect(h.store.paygPageState(PLAN_CREDIT_PAGE_ID)).toMatchObject({ node: "linuxbox", code: "ok" });
    const plain = pages({ used: () => null });
    await plain.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-n1_key_4444444444.xyz" });
    await plain.reader.refreshCredit();
    expect(plain.store.paygPageState(PLAN_CREDIT_PAGE_ID)).toMatchObject({ node: "mini" });
  });
});
