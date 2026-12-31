/**
 * The Refresh buttons of the Payments page's plan rows (27 December 2026), and Google's two meters. Stand-ins only: no program is started (`look` and `spawn` are given),
 * no page is read, no Claude turn runs, and the page's own script runs in jsdom against a stub daemon.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { registerPaymentsRoutes } from "../src/api/payments.ts";
import type { BrowseRequest } from "../src/browse/run.ts";
import { parseConfig } from "../src/config/load.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import { agyReportFrom, limitReaders, readAgyLimits } from "../src/payments/limit-readers.ts";
import { buildOverview, fallbackOrder, type OverviewInput } from "../src/payments/overview.ts";
import { LIMITS_TURN, PlanRefresh, type PlanRefreshDeps } from "../src/payments/plan-refresh.ts";
import { type LimitReader, ProgramLimits } from "../src/payments/program-limits.ts";
import { companyName, pageSubject, PROVIDERS } from "../src/payments/providers.ts";
import type { AccountView, SubscriptionView } from "../src/payments/service.ts";
import { ProgramService } from "../src/programs/service.ts";
import { surfaceWindows } from "../src/programs/windows.ts";
import { Store } from "../src/store/index.ts";
import { planRows, refreshAllWords, resetPassed } from "../src/ui/payments-view.js";
import { configYaml } from "./helpers.ts";

const NOW = Date.parse("2026-12-27T19:00:00.000Z");
const iso = (ms: number) => new Date(NOW + ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

const bucket = (window: string, left: unknown, reset: unknown) => ({ name: `${window} Limit Remaining`, window, remaining_fraction: left, reset_time: reset });
/** The shape agy 1.5.25 was measured to answer with. */
const AGY = {
  status: "SUCCESS",
  command: { name: "usage", data: { groups: [
    { name: "Gemini Models", buckets: [bucket("weekly", 0.596, "2026-12-29T15:53:33Z"), bucket("5h", 0.29, "2026-12-27T22:34:21Z")] },
    { name: "Claude and GPT models", buckets: [bucket("weekly", 1, "2027-01-03T15:53:33Z"), bucket("5h", 0.5, "2026-12-27T23:00:00Z")] },
  ] } },
};
const AGY_WINDOWS = [
  { window: "5-hour limit", group: "Gemini models", usedPercent: 71, resetsAt: "2026-12-27T22:34:21.000Z" },
  { window: "Weekly limit", group: "Gemini models", usedPercent: 40, resetsAt: "2026-12-29T15:53:33.000Z" },
  { window: "5-hour limit", group: "Claude and GPT models", usedPercent: 50, resetsAt: "2026-12-27T23:00:00.000Z" },
  { window: "Weekly limit", group: "Claude and GPT models", usedPercent: 0, resetsAt: "2027-01-03T15:53:33.000Z" },
];

describe("Antigravity's own meter", () => {
  it("keeps names, percents and times, and drops a bucket with a missing or odd field", () => {
    expect(agyReportFrom(AGY)).toEqual({ windows: AGY_WINDOWS });
    const odd = (buckets: unknown[]) => agyReportFrom({ status: "SUCCESS", command: { data: { groups: [{ name: "Gemini Models", buckets }] } } });
    const good = bucket("5h", 0.29, "2026-12-27T22:34:21Z");
    for (const bad of [bucket("weekly", "0.5", "2026-12-29T15:53:33Z"), bucket("weekly", 1.2, "2026-12-29T15:53:33Z"), bucket("weekly", 0.5, undefined), bucket("weekly", 0.5, "soon"), bucket("daily", 0.5, "2026-12-29T15:53:33Z"), null, 7])
      expect(odd([bad, good])).toEqual({ windows: [AGY_WINDOWS[0]] });
    expect(odd([])).toBeNull();
    expect(agyReportFrom({ status: "ERROR" })).toBeNull();
    expect(agyReportFrom({ status: "SUCCESS" })).toBeNull();
  });

  it("turns a failure into a word, never the program's text", async () => {
    const answer = (code: number | null, stdout: string, stderr = "") => readAgyLimits(async () => ({ code, stdout, stderr }));
    expect(await answer(0, JSON.stringify(AGY))).toEqual({ ok: true, report: { windows: AGY_WINDOWS } });
    expect(await answer(1, "", 'unknown command "usage" for "agy"')).toEqual({ ok: false, why: "no_command" });
    expect(await answer(null, "")).toEqual({ ok: false, why: "timeout" });
    expect(await answer(1, "please sign in as someone@example.com")).toEqual({ ok: false, why: "error" });
    expect(await answer(0, JSON.stringify({ status: "SUCCESS" }))).toEqual({ ok: false, why: "no_windows" });
    expect(await readAgyLimits(async () => null)).toEqual({ ok: false, why: "updating" });
  });

  it("is asked in the environment the daemon's other calls have, with its own updates off and a time limit, and not beside an update", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"));
    const ran: { command: string; args: string[]; timeoutMs: number | undefined; update: string | undefined; running: number }[] = [];
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    antigravity: { enabled: true, binary: /made/up/agy }\n`).programs;
    const svc: ProgramService = new ProgramService({
      config: () => config, store: new Store(":memory:"), root: join(home, "work"), env: () => ({ PATH: "/usr/bin", HOME: home }), home, record: () => undefined,
      spawn: (() => { throw new Error("no program is started here"); }) as never,
      look: async (command, args, options) => (ran.push({ command, args, timeoutMs: options.timeoutMs, update: options.env["AGY_CLI_DISABLE_AUTO_UPDATE"], running: svc.running("antigravity") }), { code: 0, stdout: JSON.stringify(AGY), stderr: "" }),
    });
    const got = await readAgyLimits((...args) => svc.command(...args));
    expect(got.ok).toBe(true);
    // Counted as running while it runs, so an update waits for it; not after.
    expect(ran).toEqual([{ command: "/made/up/agy", args: ["usage", "--json"], timeoutMs: 20_000, update: "true", running: 1 }]);
    expect(svc.running("antigravity")).toBe(0);

    const at = (updating: boolean, binary = process.execPath) => limitReaders({ surfaces: () => ["antigravity"], binary: () => binary, updating: () => updating, lookAtSignIn: async () => undefined as never, command: async () => null }).filter((r) => r.ready()).map((r) => r.surface);
    expect(at(false)).toEqual(["antigravity"]);
    expect(at(true)).toEqual([]);
    expect(at(false, "/made/up/agy")).toEqual([]);
  });

  it("says once, not every hour, that an older version has no such command", async () => {
    const store = new Store(":memory:");
    const events: string[] = [];
    let now = NOW;
    let answer: Awaited<ReturnType<LimitReader["read"]>> = { ok: false, why: "no_command" };
    const limits = new ProgramLimits({ store, allowances: new PlanAllowances(store), on: () => true, now: () => new Date(now), record: (e) => events.push(`${e.level} ${e.msg}`), readers: () => [{ surface: "antigravity", ready: () => true, read: async () => answer }] });
    for (let i = 0; i < 3; i++, now += HOUR + 1) await limits.tick();
    expect(events).toEqual(["info antigravity: this version cannot say its limits"]);
    answer = { ok: false, why: "timeout" };
    await limits.tick();
    expect(events[1]).toBe("warn antigravity: not read (timeout)");
  });
});

const sub = (id: string, provider: string, plan: string, surfaces: string[] = []): SubscriptionView =>
  ({ id, provider, providerName: companyName(provider), plan, priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: null, surfaces, note: "", allowance: null }) as unknown as SubscriptionView;
const TOTALS = { monthlyUsd: 20, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const input = (over: Partial<OverviewInput>): OverviewInput => ({ now: new Date(NOW), accounts: [], subscriptions: [], totals: TOTALS, unproven: [], allowance: {}, ...over }) as OverviewInput;
const google = sub("gp", "google", "Google AI Pro", ["antigravity"]);
type Row = NonNullable<OverviewInput["planAllowanceAll"]>[string][number];
const row = (source: "program" | "page", at: string, windows: Row["windows"]): Row => ({ subscriptionId: "gp", at, source, windows, extras: {}, ok: true, code: "ok" });
const APP = [{ window: "current usage", usedPercent: 1, resetsAt: iso(-6 * HOUR) }, { window: "weekly", usedPercent: 0, resetsAt: iso(48 * HOUR) }];

describe("Google's row", () => {
  it("shows both meters side by side, each with its own name and age, and judges the plan by Antigravity's Gemini models", () => {
    const ov = buildOverview(input({ subscriptions: [google], planAllowanceAll: { gp: [row("page", iso(-8 * HOUR), APP), row("program", iso(-5 * MIN), AGY_WINDOWS)] } }));
    const a = ov.plans[0]!.allowance!;
    expect(a.parts!.map((p) => [p.name, p.at, p.source, p.windows.length])).toEqual([
      ["Gemini app", iso(-8 * HOUR), "page", 2],
      ["Antigravity \u00b7 Gemini models", iso(-5 * MIN), "program", 2],
      ["Antigravity \u00b7 Claude and GPT models", iso(-5 * MIN), "program", 2],
    ]);
    // What counts for programs.
    expect(a.windows.map((w) => w.usedPercent)).toEqual([71, 40]);
    const shown = planRows(ov, String, NOW)[0]!;
    expect(shown.read).toBe("");
    expect(shown.windows).toEqual([]);
    expect(shown.parts.map((p) => p.read)).toEqual(["read 8 h ago", "read 5 min ago", "read 5 min ago"]);
  });

  it("never lets the app's meter stand in for the programs' where Antigravity's was not read", () => {
    const only = buildOverview(input({ subscriptions: [google, sub("cx", "openai", "ChatGPT Plus", ["codex"])], planAllowanceAll: { gp: [row("page", iso(-MIN), APP)], cx: [{ ...row("program", iso(-MIN), [{ window: "Weekly limit", usedPercent: 90, resetsAt: iso(48 * HOUR) }]), subscriptionId: "cx" }] } }));
    expect(only.plans[0]!.allowance).toMatchObject({ windows: [], parts: [{ name: "Gemini app" }] });
    expect(fallbackOrder(only.plans, new Date(NOW))).toEqual(["cx", "gp"]);
  });

  it("gives each surface its own meter in the heartbeat", () => {
    const store = new Store(":memory:");
    const allowances = new PlanAllowances(store);
    store.insertPaygSubscription({ id: "gp", provider: "google", plan: "Google AI Pro", priceUsd: 20, interval: "month", renewDay: null, surfaces: ["antigravity"], note: "" });
    allowances.record(row("page", iso(-MIN), APP));
    allowances.record(row("program", iso(-5 * MIN), AGY_WINDOWS));
    const of = (surface: Parameters<typeof surfaceWindows>[1]) => surfaceWindows({ store, allowances }, surface, NOW).map((w) => `${w.name} ${w.usedPct}`);
    expect(of("antigravity").sort()).toEqual(["5-hour limit 71", "Weekly limit 40"]);
    expect(of("gemini.google.com")).toEqual(["weekly 0"]);
  });
});

describe("a window that has started again since it was read", () => {
  it("is grey and says so, with no figure of its own for now", () => {
    expect(resetPassed(iso(-1), NOW)).toBe(true);
    expect(resetPassed(iso(1), NOW)).toBe(false);
    expect(resetPassed("2026-12-27", NOW)).toBe(false);
    expect(resetPassed("2026-12-26", NOW)).toBe(true);
    for (const none of [null, undefined, "", "soon"]) expect(resetPassed(none, NOW)).toBe(false);
    const ov = buildOverview(input({ subscriptions: [google], planAllowanceAll: { gp: [row("page", iso(-8 * HOUR), APP)] } }));
    // And no warning rests on it.
    const full = (resetsAt: string) => buildOverview(input({ subscriptions: [google], pages: { states: [], thirtyDays: {}, latest: { gp: { at: iso(-MIN), usage: [{ window: "weekly", percent: 95, resetsAt }] } } } as never })).needsYou.map((n) => n.kind);
    expect(full(iso(HOUR))).toContain("near_limit");
    expect(full(iso(-1))).not.toContain("near_limit");
    expect(planRows(ov, String, NOW)[0]!.parts[0]!.windows).toEqual([
      { name: "current usage", used: 1, words: "was 1% used", resetsAt: null, tone: "old", sub: "reset since this was read" },
      { name: "weekly", used: 0, words: "0% used", resetsAt: iso(48 * HOUR), tone: "ok" },
    ]);
  });
});

describe("the API's name never stands for a subscription", () => {
  const both = PROVIDERS.filter((p) => ["plan", "console"].every((kind) => p.pages?.some((page) => page.kind === kind)));
  it("holds for every provider with both kinds of page", () => {
    expect(both.map((p) => p.id)).toContain("google");
    for (const p of both) {
      const page = (kind: string) => p.pages!.find((x) => x.kind === kind)!;
      expect(pageSubject(page("console"), [{ provider: p.id, plan: "Their Plan" }])).toBe(p.name);
      expect(pageSubject(page("plan"), [{ provider: p.id, plan: "Their Plan" }, { provider: "someone-else", plan: "Other" }])).toBe("Their Plan");
      for (const plans of [[], [{ provider: p.id, plan: "One" }, { provider: p.id, plan: "Two" }]]) {
        const name = pageSubject(page("plan"), plans);
        expect(name).toBe(companyName(p.id));
        expect(name).not.toMatch(/\(|API/);
      }
    }
    expect(companyName("google")).toBe("Google");
  });
});

const PLANS = [
  { id: "cx", provider: "openai", surfaces: ["codex"] },
  { id: "oc", provider: "opencode", surfaces: ["opencode"] },
  { id: "gp", provider: "google", surfaces: ["antigravity"] },
  { id: "np", provider: "nous", surfaces: ["hermes"] },
  { id: "cl", provider: "anthropic", surfaces: ["claude-code"] },
  { id: "br", provider: "brave", surfaces: [] },
];
const PAGE_AT = iso(-2 * HOUR);

function rig(over: Partial<PlanRefreshDeps> = {}) {
  const t = { now: NOW, asked: [] as string[], events: [] as string[], checkedAt: iso(-5 * HOUR), figure: null as { at: string; windows: Row["windows"] } | null, paced: new Set<string>(), program: { ok: true, report: { windows: [] } } as Awaited<ReturnType<LimitReader["read"]>> };
  const pageState = (id: string) => ({ id, applies: true, lastAt: PAGE_AT, nextReadNowAt: t.paced.has(id) ? iso(30 * MIN) : null });
  const deps: PlanRefreshDeps = {
    plans: () => PLANS,
    accounts: async () => [{ id: "k1", provider: "opencode", verifiedCode: null, reading: { at: iso(-9 * HOUR), checkedAt: t.checkedAt, ok: true, meters: [{ window: "rolling", percent: 3, resetsAt: null }] } }] as unknown as AccountView[],
    check: async (id) => { t.asked.push(`api ${id}`); t.checkedAt = new Date(t.now).toISOString(); },
    blocked: () => null,
    pages: {
      listed: () => true,
      pages: async () => ["google:gemini-usage", "nous:billing"].map(pageState) as never,
      readNow: async (id) => (t.paced.has(id) ? { refused: "paced" as const } : (t.asked.push(`page ${id}`), { started: Promise.resolve(null) })),
    },
    programs: { has: () => true, readNow: async (surface: string) => (t.asked.push(`program ${surface}`), t.program) } as never,
    allowances: { latest: () => (t.figure ? { cl: { subscriptionId: "cl", source: "program", ok: true, code: "ok", extras: {}, ...t.figure } } : {}) as never },
    asks: () => true,
    ask: (request: BrowseRequest) => { t.asked.push(`turn ${request.mode} ${request.effort}`); t.figure = { at: new Date(t.now).toISOString(), windows: [{ window: "five_hour", usedPercent: 9, resetsAt: iso(3 * HOUR) }] }; return Promise.resolve({ ok: true } as never); },
    driver: () => ({ ok: true }),
    record: (e) => t.events.push(`${e.type} ${e.msg}`),
    now: () => new Date(t.now),
    ...over,
  };
  return { t, refresh: new PlanRefresh(deps), deps };
}

describe("a plan's usage now", () => {
  it("has a source for each plan that has one, and none for the others", async () => {
    const { refresh, deps, t } = rig();
    t.paced.add("google:gemini-usage");
    expect(refresh.views(await deps.accounts(), await deps.pages.pages())).toEqual({
      cx: [{ how: "program", nextAt: null }],
      oc: [{ how: "api", nextAt: null }],
      gp: [{ how: "program", name: "Antigravity", nextAt: null }, { how: "page", name: "Gemini app", pageId: "google:gemini-usage", pageLabel: "Gemini usage", nextAt: iso(30 * MIN) }],
      np: [{ how: "page", pageId: "nous:billing", pageLabel: "Nous billing", nextAt: null }],
      cl: [{ how: "turn", nextAt: null }],
    });
    // Looking asks nothing.
    expect(t.asked).toEqual([]);
    expect((await refresh.refresh("br")).answer).toEqual({ outcome: "refused", why: "no_source" });
    expect((await refresh.refresh("nope")).answer).toEqual({ outcome: "refused", why: "no_such_plan" });
  });

  it("asks each plan's own source", async () => {
    const { refresh, t } = rig();
    expect(await refresh.refresh("cx")).toEqual({ how: "program", answer: { outcome: "read", at: iso(0) } });
    expect(await refresh.refresh("oc")).toEqual({ how: "api", answer: { outcome: "read", at: iso(0) } });
    expect(await refresh.refresh("np")).toEqual({ how: "page", answer: { outcome: "started", page: "nous:billing", lastAt: PAGE_AT } });
    expect((await refresh.refresh("gp", "program")).answer.outcome).toBe("read");
    expect((await refresh.refresh("gp", "page")).answer).toMatchObject({ outcome: "started", page: "google:gemini-usage" });
    expect(t.asked).toEqual(["program codex", "api k1", "page nous:billing", "program antigravity", "page google:gemini-usage"]);
    expect(t.events[0]).toBe("payments.refresh cx: the owner asked for its usage now (program): read");
  });

  it("asks once for presses that meet and for one within the minute", async () => {
    const { refresh, t } = rig();
    await Promise.all([refresh.refresh("cx"), refresh.refresh("cx"), refresh.refresh("np"), refresh.refresh("np")]);
    t.now += 59_000;
    expect((await refresh.refresh("cx")).answer).toEqual({ outcome: "read", at: iso(0) });
    expect(t.asked).toEqual(["program codex", "page nous:billing"]);
    t.now += 2_000;
    await refresh.refresh("cx");
    expect(t.asked.filter((a) => a === "program codex")).toHaveLength(2);
  });

  it("says Claude's figure is current while under ten minutes old, else asks one word", async () => {
    const { refresh, t } = rig();
    t.figure = { at: iso(-9 * MIN), windows: [{ window: "five_hour", usedPercent: 5, resetsAt: iso(HOUR) }] };
    expect((await refresh.refresh("cl")).answer).toEqual({ outcome: "current", at: iso(-9 * MIN) });
    expect(t.asked).toEqual([]);
    // Not where one of its limits has started again since, nor when older.
    t.figure = { at: iso(-9 * MIN), windows: [{ window: "five_hour", usedPercent: 5, resetsAt: iso(-MIN) }] };
    expect((await refresh.refresh("cl")).answer).toEqual({ outcome: "read", at: iso(0) });
    expect(t.asked).toEqual(["turn answer 1"]);
    expect(LIMITS_TURN).toMatchObject({ mode: "answer", private: true, maxSteps: 1 });
    const out = rig({ driver: () => ({ ok: false }) });
    expect((await out.refresh.refresh("cl")).answer).toEqual({ outcome: "refused", why: "driver_waiting" });
  });

  it("says in plain words why a program or an API gave nothing", async () => {
    const { refresh, t } = rig({ check: async () => undefined });
    t.program = { ok: false, why: "no_command" };
    expect((await refresh.refresh("gp", "program")).answer).toEqual({ outcome: "failed", why: "this version of Antigravity cannot say its usage" });
    expect((await refresh.refresh("oc")).answer).toMatchObject({ outcome: "failed", why: expect.stringMatching(/gave no usage figure$/) });
  });
});

describe("the route", () => {
  const server = (refresh: PlanRefresh | undefined, here = true) => {
    const app = Fastify();
    registerPaymentsRoutes(app, { accounts: {} as never, view: {} as never, ...(refresh ? { refresh } : {}) } as never, async () => here);
    return (id: string, payload: object = {}) => app.inject({ method: "POST", url: `/api/payments/subscriptions/${id}/refresh`, payload });
  };

  it("answers the owner in person only, and starts nothing for anyone else", async () => {
    const { refresh, t } = rig();
    expect((await server(refresh, false)("cx")).statusCode).toBe(403);
    expect(t.asked).toEqual([]);
    expect((await server(undefined)("cx")).statusCode).toBe(503);
  });

  it("answers a read, a start, a wait with its time, a failure and a plan that has no source", async () => {
    const { refresh, t } = rig();
    const post = server(refresh);
    const read = await post("cx");
    expect([read.statusCode, read.json()]).toEqual([200, { id: "cx", how: "program", outcome: "read", at: iso(0) }]);
    const started = await post("np");
    expect([started.statusCode, started.json()]).toEqual([202, { id: "np", how: "page", outcome: "started", page: "nous:billing", lastAt: PAGE_AT }]);
    t.paced.add("google:gemini-usage");
    const paced = await post("gp", { how: "page" });
    expect([paced.statusCode, paced.json()]).toMatchObject([429, { error: "paced", nextAt: iso(30 * MIN) }]);
    expect((await post("gp", { how: "program" })).statusCode).toBe(200);
    t.program = { ok: false, why: "timeout" };
    t.now += 2 * MIN;
    const failed = await post("cx");
    expect([failed.statusCode, failed.json()]).toEqual([502, { error: "not_read", message: "Codex did not answer in time" }]);
    expect((await post("br")).json().error).toBe("no_source");
    expect((await post("nope")).statusCode).toBe(404);
    expect((await post("gp", { how: 3 })).statusCode).toBe(400);
  });
});

// ---- The page ----

const file = (name: string) => readFileSync(new URL(`../src/ui/${name}`, import.meta.url), "utf8");
const flat = (text: string) => text.replace(/^import [^;]*;\n/gm, "").replace(/^export /gm, "");
const SCRIPT = [flat(file("redact.js")), flat(file("payments-view.js")), "const figuresOf = figures, notesOf = notes;", flat(file("payments.js")).replace("const READ_POLL_MS = 5000;", "const READ_POLL_MS = 15;")].join("\n");
let dom: JSDOM | undefined;
afterEach(() => dom?.window.close());

async function page(refreshes: Record<string, unknown>, answer: (id: string, how: string) => { status: number; body: unknown }) {
  dom = new JSDOM(file("payments.html").replace(/<script[^>]*src=[^>]*><\/script>/g, ""), { url: "http://127.0.0.1:7700/ui/payments.html", pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  const dialog = window.document.getElementById("token-dialog") as HTMLDialogElement;
  dialog.showModal = () => undefined;
  dialog.close = () => undefined;
  const posts: string[] = [];
  const lastAt: Record<string, string> = { "google:gemini-usage": "2026-12-27T01:00:00.000Z", "nous:billing": "2026-12-27T01:00:00.000Z" };
  let read = Date.now() - 8 * HOUR;
  const names: Record<string, [string, string, string[]]> = { cx: ["openai", "ChatGPT Plus", ["codex"]], gp: ["google", "Google AI Pro", ["antigravity"]], np: ["nous", "Nous Plus", ["hermes"]], br: ["brave", "Brave Search", []] };
  const overview = () => {
    const at = new Date(read).toISOString();
    const own = (id: string, source: "program" | "page", windows: Row["windows"]) => ({ ...row(source, at, windows), subscriptionId: id });
    const ahead = new Date(Date.now() + 40 * HOUR).toISOString();
    return buildOverview(input({
      now: new Date(), subscriptions: Object.entries(names).map(([id, [provider, plan, surfaces]]) => sub(id, provider, plan, surfaces)), planRefresh: refreshes as never,
      planAllowanceAll: { cx: [own("cx", "program", [{ window: "Weekly limit", usedPercent: 12, resetsAt: ahead }])], gp: [own("gp", "page", [{ window: "weekly", usedPercent: 0, resetsAt: ahead }]), own("gp", "program", AGY_WINDOWS.map((w) => ({ ...w, resetsAt: ahead })))], np: [own("np", "page", [{ window: "monthly", usedPercent: 20, resetsAt: ahead }])] },
    }));
  };
  Object.defineProperty(window, "fetch", { configurable: true, value: async (path: string, init?: { method?: string; body?: string }) => {
    let out: { status: number; body: unknown } = { status: 404, body: {} };
    const press = /subscriptions\/(\w+)\/refresh$/.exec(path);
    if (init?.method === "POST" && press) {
      const how = JSON.parse(init.body ?? "{}").how as string;
      posts.push(`${press[1]} ${how}`);
      out = answer(press[1]!, how);
      if (out.status === 200) read = Date.now();
    } else if (init?.method === "POST") posts.push(`other ${path}`);
    else if (path === "/api/payments/overview") out = { status: 200, body: JSON.parse(JSON.stringify(overview())) };
    else if (path === "/api/payments/pages") out = { status: 200, body: { daily: false, pages: Object.entries(lastAt).map(([id, at]) => ({ id, provider: id.split(":")[0], providerName: "Google (Gemini API)", about: "Google AI Pro", kind: "plan", label: id, reads: [], applies: true, lastAt: at, code: "ok", held: false, heldWhy: null, nextReadNowAt: null })) } };
    else if (path === "/api/payments/providers") out = { status: 200, body: { providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, plans: [] })) } };
    else if (path === "/api/payments/subscriptions") out = { status: 200, body: { subscriptions: [] } };
    else if (path === "/api/payments/accounts") out = { status: 200, body: { accounts: [] } };
    return { ok: out.status < 300, status: out.status, json: async () => out.body };
  } });
  window.eval(SCRIPT);
  const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
  await sleep(40);
  const plan = (name: string) => [...window.document.querySelectorAll("#ov-plans .plan")].find((n) => n.textContent!.includes(name))!;
  const land = (id: string) => { lastAt[id] = new Date().toISOString(); read = Date.now(); };
  return { window, posts, sleep, plan, land, all: window.document.getElementById("ov-refresh-all") as HTMLButtonElement, said: () => window.document.getElementById("ov-refresh-said")!.textContent };
}

const OK = (id: string, how: string) => ({ status: 200, body: { id, how, outcome: "read", at: new Date().toISOString() } });
const STARTED = (id: string, pageId: string) => ({ status: 202, body: { id, how: "page", outcome: "started", page: pageId, lastAt: "2026-12-27T01:00:00.000Z" } });
const GOOGLE = (nextAt: string | null) => [{ how: "program", name: "Antigravity", nextAt: null }, { how: "page", name: "Gemini app", pageId: "google:gemini-usage", pageLabel: "Gemini usage", nextAt }];

describe("the buttons", () => {
  it("stand one on each row that has a source, and opening the page presses none of them", async () => {
    const p = await page({ cx: [{ how: "program", nextAt: null }], gp: GOOGLE(null), np: [{ how: "page", pageId: "nous:billing", pageLabel: "Nous billing", nextAt: null }] }, OK);
    for (const name of ["ChatGPT Plus", "Google AI Pro", "Nous Plus"]) expect([...p.plan(name).querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Refresh"]);
    expect(p.plan("Nous Plus").querySelector(".when button")).not.toBeNull();
    expect(p.plan("Brave Search").querySelector("button")).toBeNull();
    expect(p.all.textContent).toBe("Refresh all");
    expect(p.posts.filter((x) => !x.startsWith("other"))).toEqual([]);
    // Point 6: the account pages name the plan.
    expect(p.window.document.body.textContent).toContain("Google AI Pro \u00b7 plan");
    expect(p.window.document.body.textContent).not.toContain("Google (Gemini API) \u00b7 plan");
  });

  it("asks Antigravity at once where the app's page is within its hour, and says only that part waits", async () => {
    const next = new Date(Date.now() + 30 * MIN).toISOString();
    const p = await page({ gp: GOOGLE(next), np: [{ how: "page", pageId: "nous:billing", pageLabel: "Nous billing", nextAt: next }] }, OK);
    const waits = p.plan("Nous Plus").querySelector("button")!;
    expect(waits.disabled).toBe(true);
    expect(waits.textContent).toMatch(/^again at \d{1,2}:\d\d [AP]M$/);
    p.plan("Google AI Pro").querySelector("button")!.click();
    expect(p.plan("Google AI Pro").querySelector("button")!.textContent).toMatch(/^Reading\u2026 0:0\d$/);
    await p.sleep(60);
    expect(p.posts).toEqual(["gp program"]);
    expect([...p.plan("Google AI Pro").querySelectorAll(".refresh-said")].map((n) => n.textContent)).toEqual([expect.stringMatching(/^Gemini app: again at \d{1,2}:\d\d [AP]M$/)]);
    expect(p.plan("Google AI Pro").textContent).toContain("read just now");
  });

  it("all: programs together, pages one after another, and at the end what was refreshed and what was not", async () => {
    const p = await page({ cx: [{ how: "program", nextAt: null }], gp: GOOGLE(null), np: [{ how: "page", pageId: "nous:billing", pageLabel: "Nous billing", nextAt: null }] }, (id, how) =>
      id === "cx" ? { status: 502, body: { error: "not_read", message: "Codex did not answer in time" } } : how === "page" ? STARTED(id, id === "gp" ? "google:gemini-usage" : "nous:billing") : OK(id, how));
    p.all.click();
    await p.sleep(60);
    expect([...p.posts].sort()).toHaveLength(3);
    expect(p.posts).toEqual(expect.arrayContaining(["cx program", "gp program"]));
    const first = p.posts.find((x) => x.endsWith(" page"))!;
    const ids = { gp: "google:gemini-usage", np: "nous:billing" } as Record<string, string>;
    expect(p.all.disabled).toBe(true);
    // The second page is asked for only once the first is over.
    p.land(ids[first.slice(0, 2)]!);
    await p.sleep(80);
    expect(p.posts.filter((x) => x.endsWith(" page"))).toHaveLength(2);
    p.land(ids[first.startsWith("gp") ? "np" : "gp"]!);
    await p.sleep(80);
    expect(p.all.disabled).toBe(false);
    expect(p.said()).toContain("Google AI Pro (Antigravity), Google AI Pro (Gemini app)");
    expect(p.said()).toContain("Not refreshed: ChatGPT Plus: Codex did not answer in time");
    expect(p.said()).toContain("Brave Search: nothing here can read it");
    expect(p.plan("ChatGPT Plus").querySelector(".refresh-said")!.textContent).toBe("Codex did not answer in time");
  });

  it("words the end of Refresh all", () => {
    expect(refreshAllWords([{ plan: "A", results: [{ result: "read", text: "" }] }, { plan: "B", results: [{ result: "current", text: "x" }] }, { plan: "C", results: [{ result: "wait", text: "again at 2:34 PM" }] }])).toBe("Refreshed: A. Already current: B. Not refreshed: C: again at 2:34 PM.");
  });
});
