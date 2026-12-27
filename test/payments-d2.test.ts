/**
 * Dashboard card D2 (plan 14:34 of 8 December 2026): account pages in the owner's Chrome. Fixtures and a scripted call only:
 * no provider, no Chrome and no model is touched; the real BrowseStream (the gate, the snippet rule, the host rule) judges each
 * scripted call, and every key, e-mail and card is made up.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { BrowseStream } from "../src/browse/stream.ts";
import { registerPaymentsRoutes } from "../src/api/payments.ts";
import { paymentsSchema } from "../src/config/schema.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PlanAllowances } from "../src/payments/allowance.ts";
import { buildOverview, type PagesInput } from "../src/payments/overview.ts";
import { labelledFigures } from "../src/payments/pages.ts";
import { keyCards, promoWords } from "../src/ui/payments-view.js";
import { ANSWER_CODES, callWord, figuresIn, KEYSCAN, PAGE_DISALLOW, PAGE_EFFORT, PAGE_READS, PAGE_STEPS, PAGE_TIMEOUT_MS, PAGE_TOOLS, PAGE_SCHEMA, PageReader, pagePrompt, readingFrom, resetsInstant, scanCount, unsafe } from "../src/payments/pages.ts";
import { allPages, balancePageOf, catalogIdOf, checkSpecOf, pageProvider, PROVIDERS, providersFitting } from "../src/payments/providers.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { redact } from "../src/payments/redact.ts";
import { Payments } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { refusingStrangers } from "./payments-fakes.ts";
import { absent } from "./docs-here.ts";

const DEVICE = "0b5e0000-0000-4000-8000-00000000b001";
const TAB = 401845874;
/** A key in the shape the redactor must catch, made up here and never real. */
const SHAPED = "sk-ant-api03-Zq8Lm2Vx9" + "ExaMplEd5Wf3Rj6Ky1Pg0Sa";
const CLAUDE = allPages().find((p) => p.id === "google:one-membership")!;
const USAGE = allPages().find((p) => p.id === "google:gemini-usage")!;
const CONSOLE = allPages().find((p) => p.id === "anthropic:console-billing")!;

const PAGE_TEXT = "Plan Max (5x) $100 per month. Your plan renews on December 20, 2026. Payment: Visa ending 4242. Current session 30% used, resets in 2 hr.";

/** The scan as the page runs it, over a fixture's text. */
const scan = (text: string): string => vm.runInNewContext(KEYSCAN, { document: pageOf(text) }) as string;
/** A page as the scan sees it: its text, and `replaceChildren`, which empties it as the DOM's does. */
const pageOf = (text: string) => {
  const body = { innerText: text, replaceChildren() { body.innerText = ""; } };
  return { body };
};

type Step = { tool: string; input?: Record<string, unknown>; result: string; error?: boolean };
const line = (event: object) => JSON.stringify(event);
const use = (id: string, tool: string, input: object) => line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: `mcp__claude-in-chrome__${tool}`, input }] } });
const result = (id: string, text: string, error = false) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...(error ? { is_error: true } : {}), content: [{ type: "text", text }] }] } });
const tabs = (url: string) => `Tab Context:\n- Executed on tabId: ${TAB}\n- Available tabs:\n  • tabId ${TAB}: "Page" ("${url}")`;

/** The steps of a clean visit to `url` showing `text`, then the steps a model would take after them. */
function visit(url: string, text: string, after: Step[] = [{ tool: "get_page_text", result: text }]): Step[] {
  return [
    { tool: "list_connected_browsers", result: JSON.stringify([{ deviceId: DEVICE, osPlatform: "macOS", isLocal: true, inUse: true }]) },
    { tool: "tabs_context_mcp", input: { createIfEmpty: true }, result: `{"availableTabs":[],"tabGroupId":1}` },
    { tool: "navigate", input: { tabId: TAB, url }, result: `Navigated to ${url} \n\n${tabs(url)}` },
    { tool: "javascript_tool", input: { action: "javascript_exec", text: KEYSCAN, tabId: TAB }, result: `${scan(text)}\n\n${tabs(url)}` },
    ...after,
    { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed tab." },
  ];
}

/** What the runner does with a call: the real stream's rules on each scripted line; stops at the first violation. */
function runScript(request: BrowseRequest, steps: Step[], answer: unknown): BrowseOutcome {
  const stream = new BrowseStream({ devices: [DEVICE], hosts: request.hosts ?? null, maxSteps: request.maxSteps, mode: "browse", ...request.rules });
  let violation: { kind: string; detail: string } | null = null;
  const fed: string[] = [];
  for (const [i, step] of steps.entries()) {
    const id = `toolu_${i}`;
    fed.push(step.tool);
    violation = stream.line(use(id, step.tool, step.input ?? {}));
    if (violation) break;
    violation = stream.line(result(id, step.result, step.error));
    if (violation) break;
  }
  return {
    ok: violation === null,
    failure: violation ? `${violation.kind}: ${violation.detail}` : null,
    answer: violation ? null : answer,
    steps: stream.summary.steps,
    ms: 900,
    effort: 1,
    model: "scripted",
    // for the tests: what the call tried
    actions: fed.map((tool) => ({ tool })),
  } as unknown as BrowseOutcome;
}

type Events = { level?: string; type: string; msg: string }[];

function harness(opts: { script?: (request: BrowseRequest) => BrowseOutcome | Promise<BrowseOutcome>; pages?: boolean | string[]; driverOk?: boolean; making?: boolean; settle?: (ms: number) => Promise<void> } = {}) {
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  const events: Events = [];
  const requests: BrowseRequest[] = [];
  let now = Date.parse("2026-12-08T10:45:00Z");
  let n = 0;
  const flags = { driverOk: opts.driverOk ?? true, making: opts.making ?? false, pages: opts.pages ?? false };
  const inner = async () => ({ status: 200, json: async () => ({}) });
  const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p.replace(/:/g, "")}-${++n}`, onKey: () => {} });
  const subscriptions = new PaygSubscriptions({ store, now: () => new Date(now) });
  const ledger = new PaygReadings(store);
  const config = () => paymentsSchema.parse({ pages: flags.pages });
  const calls = { driverSaid: [] as string[] };
  const reader = new PageReader({
    store,
    config,
    seats: () => null,
    browse: (request) => {
      requests.push(request);
      return opts.script ? Promise.resolve(opts.script(request)) : null;
    },
    makeRunning: () => flags.making,
    driver: () => (flags.driverOk ? { ok: true } : { ok: false, why: "allowance" }),
    driverSaid: (text) => (calls.driverSaid.push(text), /allowance/.test(text) ? { why: "allowance" } : null),
    subscriptions: () => subscriptions.list(),
    accounts: async () => (await service.accounts()).map((a) => ({ id: a.id, provider: a.provider })),
    ledger,
    allowances: new PlanAllowances(store),
    record: (e) => events.push(e),
    now: () => new Date(now),
    settle: opts.settle ?? (async () => undefined),
  });
  const service: Payments = new Payments({
    accounts,
    keys,
    secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
    subscriptions,
    config: () => null,
    readings: () => ({}),
    ledger,
    pages: reader,
    fetch: refusingStrangers(inner),
    record: (e) => events.push(e),
    now: () => now,
  });
  return { store, keys, events, requests, accounts, subscriptions, ledger, reader, service, flags, calls, advance: (ms: number) => (now += ms), at: () => new Date(now) };
}

/** A harness with a Google plan, so its two plan pages apply: they stand in for the Claude pages the catalog no longer holds (card claude-pages-out). */
function withPlan(opts: Parameters<typeof harness>[0] = {}) {
  const h = harness(opts);
  const plan = h.subscriptions.create({ provider: "google", plan: "Google AI Pro", priceUsd: 19.99, interval: "month" });
  return { ...h, plan };
}

const happy = (page = CLAUDE, text = PAGE_TEXT, answer: unknown = { code: "ok", plan: "Max (5x)", renewsOn: "2026-12-20", usage: [{ window: "Current session", percent: 30, basis: "used", resets: "2026-12-08T12:00:00Z" }] }) => (request: BrowseRequest) => runScript(request, visit(page.url, text), answer);

describe("the page list", () => {
  it("is catalog data: each page has its provider's own source, one address, and only billing, usage, plan or subscription pages", () => {
    const pages = allPages();
    expect(pages.map((p) => p.id).sort()).toEqual([
      "anthropic:console-billing", "anthropic:console-cost",
      "google:one-membership", "google:cloud-billing", "google:gemini-usage", "nous:subscription", "nous:billing", "opencode:console",
      "mistral:billing", "mistral:usage", "fal:billing", "fal:usage", "exa:billing",
      "openai:chatgpt-usage", "openai:chatgpt-billing", "openai:platform-billing", "openai:platform-analytics",
      "fireworks:billing", "fireworks:usage", "brave:dashboard", "brave:credits", "brave:subscription", "tinker:billing",
    ].sort());
    expect(new Set(pages.map((p) => p.id)).size).toBe(pages.length);
    for (const page of pages) {
      expect(page.id).toMatch(/^[a-z]+:[a-z-]+$/);
      expect(PROVIDERS.some((p) => p.id === pageProvider(page))).toBe(true);
      expect(page.url).toMatch(/^https:\/\/[a-z.-]+\/[A-Za-z0-9/_-]*$/);
      // A provider's own page read on anon, the owner's Chrome read by the manager (the four it gave no address for), or the owner's screenshot (Tinker's).
      expect(page.source).toMatch(/^(https:\/\/|read in a signed-in Chrome, 2026-12-0[89]$|the owner's screenshot of the page, 2026-12-26$)/);
      expect(page.reads.length).toBeGreaterThan(0);
      // Never a page that lists, creates or shows keys.
      expect(page.url).not.toMatch(/key|token|secret|credential/i);
      expect(page.url).toMatch(/billing|usage|cost|subscription|membership|settings|console|dashboard|credits|analytics/);
    }
    // Never a page that lists keys, and never the pages the manager ruled out.
    expect(pages.some((p) => /\/(keys|api-keys)\b|\/home$|\/codex\//.test(p.url))).toBe(false);
  });

  it("holds no claude.ai page: the extension refuses the Claude app's Settings under any permission (card claude-pages-out)", () => {
    expect(allPages().filter((p) => /claude\.ai/.test(p.url) || p.id.startsWith("anthropic:claude-"))).toEqual([]);
    expect(allPages().filter((p) => p.id.startsWith("anthropic:")).map((p) => p.id)).toEqual(["anthropic:console-billing", "anthropic:console-cost"]);
  });

  it("holds fal's two pages at the addresses the owner's Chrome showed, usage on the sidebar's own Usage page (card fal-usage-url)", () => {
    const fal = Object.fromEntries(allPages().filter((p) => p.id.startsWith("fal:")).map((p) => [p.id, [p.url, p.reads]]));
    expect(fal).toEqual({
      "fal:billing": ["https://fal.ai/dashboard/usage-billing/credits", ["balance"]],
      "fal:usage": ["https://fal.ai/dashboard/usage-billing", ["spent"]],
    });
  });

  it("holds each plan page to a provider with plans and each console page to one with keys or spend", () => {
    for (const p of allPages().filter((x) => x.kind === "plan")) expect(p.reads.every((r) => ["plan", "renewal", "usage", "extras"].includes(r))).toBe(true);
    for (const p of allPages().filter((x) => x.kind === "console")) expect(p.reads.every((r) => ["balance", "due", "spent", "promo", "split", "renewal"].includes(r))).toBe(true);
  });
});

describe("the scan", () => {
  it("fits one code the driver can copy, and answers a count only", () => {
    expect(KEYSCAN.length).toBeLessThan(1300);
    expect(scan("nothing to see")).toBe('{"keyscan":0}');
    expect(scan(`one ${SHAPED}`)).toBe('{"keyscan":1}');
    expect(scanCount('{"keyscan":0}')).toBe(0);
    expect(scanCount('{"keyscan":12}')).toBe(12);
    for (const bad of ["", "0", '{"keyscan":-1}', '{"keyscan":0,"text":"a"}', 'BLOCKED: query string data', '{"keyscan":"0"}']) expect(scanCount(bad)).toBeNull();
  });

  it("blanks the page in place when it finds a key, and leaves a clean page as it was", () => {
    const hit = pageOf(`your key ${SHAPED} here`);
    expect(vm.runInNewContext(KEYSCAN, { document: hit })).toBe('{"keyscan":1}');
    expect(hit.body.innerText).toBe("");
    const clean = pageOf("nothing to see");
    expect(vm.runInNewContext(KEYSCAN, { document: clean })).toBe('{"keyscan":0}');
    expect(clean.body.innerText).toBe("nothing to see");
  });

  it("flags every text the redactor does (never fewer), over made-up keys of every shape", () => {
    let s = 20261208 >>> 0;
    const random = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const HEX = "0123456789abcdef";
    const TOKEN = ALNUM + "_-";
    const gen = (a: string, n: number) => Array.from({ length: n }, () => a[Math.floor(random() * a.length)]).join("");
    const made = [
      ...Array.from({ length: 12 }, () => "sk-or-v1-" + gen(HEX, 64)), ...Array.from({ length: 12 }, () => "sk-proj-" + gen(TOKEN, 90)), ...Array.from({ length: 12 }, () => "sk-" + gen(ALNUM, 48)),
      ...Array.from({ length: 12 }, () => "sk-ant-api03-" + gen(TOKEN, 93)), ...Array.from({ length: 12 }, () => "AIza" + gen(TOKEN, 35)), ...Array.from({ length: 12 }, () => gen(TOKEN, 32)),
      ...Array.from({ length: 12 }, () => "fw_" + gen(ALNUM, 24)), ...Array.from({ length: 12 }, () => gen(HEX, 8) + "-" + gen(HEX, 4) + "-" + gen(HEX, 4) + "-" + gen(HEX, 4) + "-" + gen(HEX, 12) + ":" + gen(HEX, 32)),
      ...Array.from({ length: 12 }, () => "BSA" + gen(TOKEN, 28)), ...Array.from({ length: 12 }, () => gen(HEX, 20)), ...Array.from({ length: 12 }, () => gen(ALNUM, 32)),
    ];
    const missed: string[] = [];
    for (const key of made) {
      for (const text of [key, `my key is ${key}.`, `OPENAI_API_KEY=${key}`, `Authorization: Bearer ${key}`, `"${key}"`, `https://api.example.com/v1/models?api_key=${key}`, `Billing\n\nKey: ${key}\nCopy`]) {
        if (redact(text).keys.length > 0 && JSON.parse(scan(text)).keyscan === 0) missed.push(text.replace(key, "<KEY>"));
      }
    }
    expect(missed).toEqual([]);
    expect(scan("the [secret] is out")).toBe('{"keyscan":1}');
  });

  it("finds nothing in the words of a billing page", () => {
    const clean = [
      PAGE_TEXT, "Claude Max is $100 a month, renews on the 14th.", "OpenRouter credits: $24.50 left of $50.00; auto top-up at $5", "ChatGPT Plus renews 2026-12-21 for $20.00",
      "Nous Portal Super $100 (billed 2026-12-03T15:11:57.123Z)", "see https://claude.com/pricing and https://one.google.com/about/google-ai-plans/", "invoice #INV-2026-1208 for $20.00 paid 12/08/2026 by Visa ending 4242",
      "Prepaid balance: $12.34 (credit expires 2027-06-01)", "pay-as-you-go-plan-monthly-billing-statement", "Subscription: Claude Pro $20/mo; Google AI Plus $4.99/mo; OpenCode Go $10/mo",
    ];
    for (const text of clean) expect([text, scan(text)]).toEqual([text, '{"keyscan":0}']);
  });
});

describe("the call's rules on the stream", () => {
  /** A request as the reader builds it. Its rules close over one visit's own state, so every script gets a fresh one. */
  const fresh = async (): Promise<BrowseRequest> => {
    let captured!: BrowseRequest;
    const h = withPlan({ script: (req) => ((captured = req), { ok: true, failure: null, answer: { code: "signed_out" }, steps: 0, ms: 1 } as unknown as BrowseOutcome) });
    await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<unknown> }).started;
    return captured;
  };

  // Card PD1: every open page asks for the same read when its figure is old; the reader makes one of them, and the others are refused in the route's own words.
  it("makes one read of a page when two pages ask at once, and refuses a second ask within the hour", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = withPlan({ script: () => gate.then(() => ({ ok: true, failure: null, answer: { code: "signed_out" }, steps: 0, ms: 1 }) as unknown as BrowseOutcome) as never });
    const [first, second] = await Promise.all([h.reader.readNow(CLAUDE.id), h.reader.readNow(CLAUDE.id)]);
    const results = [first, second].map((r) => ("started" in r ? "started" : r.refused)).sort();
    expect(results).toEqual(["reading", "started"]);
    release();
    await ("started" in first ? first : (second as { started: Promise<unknown> })).started;
    expect(h.requests).toHaveLength(1);
    expect(await h.reader.readNow(CLAUDE.id)).toEqual({ refused: "paced" });
    expect(h.requests).toHaveLength(1);
  });

  it("is built as the card says: one host, effort 1, about 15 steps, a few minutes, a private call, the scan the only code, and no picture tool", async () => {
    const h = withPlan({ script: happy() });
    const begun = await h.reader.readNow(CLAUDE.id);
    expect("started" in begun).toBe(true);
    await (begun as { started: Promise<unknown> }).started;
    const r = h.requests[0]!;
    expect(r).toMatchObject({ effort: PAGE_EFFORT, maxSteps: PAGE_STEPS, timeoutMs: PAGE_TIMEOUT_MS, private: true, hosts: ["one.google.com"] });
    expect(PAGE_EFFORT).toBe(1);
    expect(PAGE_STEPS).toBe(15);
    expect(r.rules!.snippets!.allowed()).toEqual(new Set([KEYSCAN]));
    expect(r.disallow).toEqual(PAGE_DISALLOW);
    for (const t of ["computer", "find", "read_page", "read_console_messages", "read_network_requests", "form_input"]) expect(r.disallow).toContain(`mcp__claude-in-chrome__${t}`);
    expect(PAGE_TOOLS).not.toContain("computer");
    expect(r.prompt).not.toMatch(/call computer/);
    expect(r.prompt).toContain(KEYSCAN);
    expect(r.prompt).toContain(CLAUDE.url);
    // The scan comes before the read in the words too, and no click or typing is asked for.
    expect(r.prompt.indexOf(KEYSCAN)).toBeLessThan(r.prompt.indexOf("get_page_text"));
    expect(r.prompt).toMatch(/Do not click, type, scroll/);
    expect(r.prompt).toMatch(/never sign in/);
    expect(pagePrompt(CONSOLE)).toContain("balanceUsd");
    expect(pagePrompt(CONSOLE)).not.toContain("renewsOn");
    // A spend is never a balance (23:49Z: nous:usage kept its 30-day Spend as balanceUsd): the guard is in the prompt of each page that asks for a balance, and in no other. The model's judgement is not tested here, only that it is told.
    const GUARD = "A figure labelled spend, spent, cost, usage or total used is never a balance; where the page states no balance, leave balanceUsd out";
    for (const page of allPages()) {
      if (page.reads.includes("balance")) expect(pagePrompt(page), page.id).toContain(GUARD);
      else expect(pagePrompt(page), page.id).not.toContain(GUARD);
    }
    expect(allPages().filter((p) => p.reads.includes("balance")).length).toBeGreaterThan(3);
    expect((PAGE_SCHEMA["properties"] as Record<string, { description: string }>)["balanceUsd"]!.description).toContain("never a figure labelled spend, spent, cost, usage or total used");
    expect(PAGE_READS).toEqual(["get_page_text"]);
    expect(ANSWER_CODES).toEqual(["ok", "signed_out", "challenge", "not_on_page"]);
  });

  it("refuses to read the page before the scan has answered 0, and ends the call there", async () => {
    const out = runScript(await fresh(), [...visit(CLAUDE.url, PAGE_TEXT).slice(0, 3), { tool: "get_page_text", result: PAGE_TEXT }], { code: "ok" });
    expect(out.ok).toBe(false);
    expect(out.failure).toBe("tool: get_page_text before the page scan found the page clean");
  });

  it("allows the read after a clean scan, once: a second read, or a read after a new address, needs a new scan", async () => {
    const second = runScript(await fresh(), visit(CLAUDE.url, PAGE_TEXT, [{ tool: "get_page_text", result: PAGE_TEXT }, { tool: "get_page_text", result: PAGE_TEXT }]), { code: "ok" });
    expect(second.failure).toBe("tool: get_page_text before the page scan found the page clean");
    const again = visit(CLAUDE.url, PAGE_TEXT, [
      { tool: "get_page_text", result: PAGE_TEXT },
      { tool: "javascript_tool", input: { action: "javascript_exec", text: KEYSCAN, tabId: TAB }, result: scan(PAGE_TEXT) },
      { tool: "get_page_text", result: PAGE_TEXT },
    ]);
    expect(runScript(await fresh(), again, { code: "ok" }).ok).toBe(true);
    const moved = visit(CLAUDE.url, PAGE_TEXT, [{ tool: "navigate", input: { tabId: TAB, url: CLAUDE.url }, result: `Navigated to ${CLAUDE.url} \n\n${tabs(CLAUDE.url)}` }, { tool: "get_page_text", result: PAGE_TEXT }]);
    expect(runScript(await fresh(), moved, { code: "ok" }).failure).toBe("tool: get_page_text before the page scan found the page clean");
  });

  it("allows no tool that shows the page by picture or tree, and no other code", async () => {
    for (const tool of ["computer", "read_page", "find", "read_console_messages", "read_network_requests", "gif_creator", "form_input"]) {
      const out = runScript(await fresh(), [...visit(CLAUDE.url, PAGE_TEXT).slice(0, 4), { tool, input: { action: "screenshot", tabId: TAB }, result: "x" }], { code: "ok" });
      expect(out.failure, tool).toMatch(/^tool: .* in a page read, which may use only/);
    }
    const other = runScript(await fresh(), [...visit(CLAUDE.url, PAGE_TEXT).slice(0, 3), { tool: "javascript_tool", input: { action: "javascript_exec", text: "document.title", tabId: TAB }, result: "x" }], { code: "ok" });
    expect(other.failure).toMatch(/^snippet: /);
  });

  it("ends the call at the next tool use after a scan above 0, whatever it is but closing the tab, so nothing is read or photographed", async () => {
    const keyed = `Your API key: ${SHAPED}`;
    for (const next of [{ tool: "get_page_text", result: keyed }, { tool: "computer", input: { action: "screenshot", tabId: TAB }, result: "img" }, { tool: "navigate", input: { tabId: TAB, url: CLAUDE.url }, result: "x" }, { tool: "javascript_tool", input: { action: "javascript_exec", text: KEYSCAN, tabId: TAB }, result: "{}" }]) {
      const out = runScript(await fresh(), [...visit(CLAUDE.url, keyed).slice(0, 4), next], { code: "ok", plan: "leaked" });
      expect(out.ok, next.tool).toBe(false);
      expect(out.answer).toBeNull();
    }
    const closing = runScript(await fresh(), [...visit(CLAUDE.url, keyed).slice(0, 4), { tool: "tabs_context_mcp", result: "{}" }, { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed" }], { code: "ok" });
    expect(closing.ok).toBe(true);
  });
});

describe("a visit", () => {
  it("reads a plan page into a plan reading for the provider's one plan, and an event with a count and a code only", async () => {
    const h = withPlan({ script: happy() });
    const begun = await h.reader.readNow(CLAUDE.id);
    const done = await (begun as { started: Promise<{ code: string; figures: number }> }).started;
    // The billing page's reads are the plan and its renewal: the usage the model gave is not kept from it.
    expect(done).toEqual({ page: CLAUDE.id, code: "ok", figures: 2 });
    expect(h.store.paygPlanReadings()).toEqual([{ pageId: CLAUDE.id, subscriptionId: h.plan.id, at: "2026-12-08T10:45:00.000Z", plan: "Max (5x)", renewsOn: "2026-12-20", usage: null, ok: true, code: "ok" }]);
    expect(h.store.paygPageState(CLAUDE.id)).toMatchObject({ code: "ok", heldAt: null });
    const said = h.events.filter((e) => e.type === "payments.page");
    expect(said).toEqual([{ level: "info", type: "payments.page", msg: "google:one-membership: ok; 2 figures kept; 6 steps, 900 ms; calls: list_connected_browsers, tabs_context_mcp, navigate, javascript_tool(keyscan=0), get_page_text, tabs_close_mcp, answer" }]);
    const text = JSON.stringify(h.events);
    for (const secret of ["Max (5x)", "2026-12-20", "claude.ai", "https://", "Visa", "4242"]) expect(text, secret).not.toContain(secret);
  });

  // Card nous-billing (plan 18:51): the balance, -$0.02, is on the billing page (no <main>); the usage page's own main text has only the 30-day "Spend".
  it("keeps a negative balance from Nous's billing page as negative, and gives no balance from the usage page's text alone (card nous-billing)", async () => {
    const NOUS = allPages().find((p) => p.id === "nous:billing")!;
    expect(allPages().some((p) => p.id === "nous:usage")).toBe(false);
    expect(NOUS).toMatchObject({ kind: "console", url: "https://portal.nousresearch.com/billing", reads: ["balance", "split", "renewal"], source: "read in a signed-in Chrome, 2026-12-09", label: "Nous billing" });
    expect(pageProvider(NOUS)).toBe("nous");
    const BILLING = "BALANCE BREAKDOWN | Billing | Manage subscription and top-up credits for this team. | -$0.02 | Subscription Credits \u00b7 Renews Dec 15, 2026 | SPENT THIS PERIOD | $50.45 | View detailed usage";
    expect(scan(BILLING)).toBe('{"keyscan":0}');
    const when = { at: new Date("2026-12-09T22:00:00Z"), zone: "America/New_York" };
    // The reader keeps the sign; the spend the model gives anyway, with a period or none, is not kept (the page's reads name only the balance).
    expect(readingFrom({ code: "ok", balanceUsd: -0.02, spentUsd: 50.45, period: "month" }, NOUS, when)).toEqual({ reading: { code: "ok", plan: null, renewsOn: null, usage: null, extras: null, promo: null, balanceUsd: -0.02, spentUsd: null, period: null, split: null } });
    expect(pagePrompt(NOUS)).toContain("balanceUsd");
    expect(pagePrompt(NOUS)).not.toContain("spentUsd");
    const h = harness({ script: (r) => runScript(r, visit(NOUS.url, BILLING), { code: "ok", balanceUsd: -0.02, spentUsd: 50.45, period: "month" }) });
    const a = await h.accounts.create({ provider: "nous", label: "Nous", key: "MADEUP-d2_key_4444444444.xyz" });
    const done = await ((await h.reader.readNow(NOUS.id)) as { started: Promise<{ code: string }> }).started;
    expect(done).toMatchObject({ code: "ok", figures: 1 });
    expect(h.store.latestPaygReading(a.id, "page")).toMatchObject({ source: "page", balanceUsd: -0.02, spentUsd: null, ok: true });
    // The usage page's main text alone states no balance. The reader never judges a page's words (the model does, and the prompt says only "leave out any figure
    // the page does not state"), so what is pinned is what it does with the answer such a page gives: a spend and no balance is not_on_page, nothing kept.
    const USAGE_MAIN = "Credit source $52.60 Spend 489.6M Input tokens";
    expect(scan(USAGE_MAIN)).toBe('{"keyscan":0}');
    expect(readingFrom({ code: "ok", spentUsd: 52.6, period: "month" }, NOUS, when)).toMatchObject({ reading: { code: "not_on_page", balanceUsd: null, spentUsd: null } });
    expect(readingFrom({ code: "not_on_page" }, NOUS, when)).toMatchObject({ reading: { code: "not_on_page", balanceUsd: null } });
  });

  it("reads a console page into a page reading of each of the provider's accounts, and the API's reading still leads", async () => {
    const calls: string[] = [];
    const h = harness({ script: (r) => runScript(r, visit(CONSOLE.url, "Credit balance $42.10"), { code: "ok", balanceUsd: 42.1 }) });
    const a = await h.accounts.create({ provider: "anthropic", label: "Claude API", key: "MADEUP-d2_key_example789.xyz" });
    const b = await h.accounts.create({ provider: "anthropic", label: "Second", key: "MADEUP-d2_key_example210.xyz" });
    h.accounts.create({ provider: "openrouter", label: "Other", key: "MADEUP-d2_key_5555555555.xyz" }).then(() => calls.push("x"), () => undefined);
    // An API reading that is good leads.
    h.store.addPaygReading({ accountId: a.id, at: "2026-12-08T09:00:00.000Z", balanceUsd: 7, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null, source: "api", ok: true, code: null });
    const done = await ((await h.reader.readNow(CONSOLE.id)) as { started: Promise<{ code: string }> }).started;
    expect(done).toMatchObject({ code: "ok", figures: 1 });
    expect(h.store.latestPaygReading(a.id, "page")).toMatchObject({ source: "page", balanceUsd: 42.1, ok: true });
    expect(h.store.latestPaygReading(b.id, "page")).toMatchObject({ source: "page", balanceUsd: 42.1 });
    expect(h.ledger.latest(a.id)).toMatchObject({ source: "api", balanceUsd: 7 });
    expect(h.ledger.latest(b.id)).toMatchObject({ source: "page", balanceUsd: 42.1 });
    expect(h.store.paygPlanReadings()).toEqual([]);
    // Card PD1: the visit marks the balance as seen on the page it read, for each account, and no spend: the page stated none.
    for (const id of [a.id, b.id]) {
      expect(h.ledger.seen(id, CONSOLE.id, "balance")).not.toBeNull();
      expect(h.ledger.seen(id, CONSOLE.id, "spent")).toBeNull();
    }
  });

  it("stops at a key on the page: key_on_page, held, nothing read, nothing stored, nothing of the page in the event", async () => {
    const keyed = `Billing\nAPI key: ${SHAPED}\nPlan Max $100`;
    const h = withPlan({ script: (r) => runScript(r, visit(CLAUDE.url, keyed), { code: "ok", plan: "Max leaked", renewsOn: "2026-12-20" }) });
    const done = await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string; figures: number }> }).started;
    expect(done).toEqual({ page: CLAUDE.id, code: "key_on_page", figures: 0 });
    expect(h.store.paygPlanReadings().map((r) => [r.ok, r.code, r.plan, r.renewsOn])).toEqual([[false, "key_on_page", null, null]]);
    expect(h.store.paygPageState(CLAUDE.id)).toMatchObject({ code: "key_on_page", heldWhy: "keys on the page" });
    expect(h.events.filter((e) => e.type === "payments.page")).toEqual([{ level: "warn", type: "payments.page", msg: "google:one-membership: key_on_page; the page is held; 5 steps, 900 ms; calls: list_connected_browsers, tabs_context_mcp, navigate, javascript_tool(keyscan=1); stopped: tool: get_page_text after the page scan found a key on the page" }]);
    expect(JSON.stringify(h.events)).not.toContain(SHAPED);
    // The call never read the page, and a held page is not visited again until it is released.
    expect(h.requests).toHaveLength(1);
    expect(await h.reader.readNow(CLAUDE.id)).toEqual({ refused: "held" });
    h.flags.pages = true;
    h.advance(86_400_000 * 2);
    expect(await h.reader.due(h.at())).not.toContain(CLAUDE.id);
    expect(h.reader.release(CLAUDE.id)).toBe(true);
    expect((await h.reader.pages()).find((p) => p.id === CLAUDE.id)!.held).toBe(false);
    expect(h.reader.release(CLAUDE.id)).toBe(false);
  });

  it("fails by name where the extension withheld the page's answer, and does not try another way", async () => {
    const h = withPlan({ script: (r) => runScript(r, visit(CLAUDE.url, PAGE_TEXT, [{ tool: "get_page_text", result: "BLOCKED: the page text holds data that looks like cookie or query string data" }]), { code: "ok", plan: "Max" }) });
    const done = await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started;
    expect(done.code).toBe("withheld");
    expect(h.store.paygPlanReadings().map((r) => [r.ok, r.code, r.plan])).toEqual([[false, "withheld", null]]);
    expect(h.requests).toHaveLength(1);
    // A scan answered with the notice is the same word, and the read after it never happens.
    const h2 = withPlan({ script: (r) => runScript(r, [...visit(CLAUDE.url, PAGE_TEXT).slice(0, 3), { tool: "javascript_tool", input: { action: "javascript_exec", text: KEYSCAN, tabId: TAB }, result: "[BLOCKED: output withheld]" }, { tool: "get_page_text", result: PAGE_TEXT }], { code: "ok", plan: "Max" }) });
    expect(((await ((await h2.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("withheld");
  });

  it("drops a reading whole where any string holds a key, an e-mail or a card, and counts it", async () => {
    for (const bad of [{ plan: `Max ${SHAPED}` }, { plan: "Max for example@example.com" }, { plan: "Max 4242 4242 4242 4242" }, { usage: [{ window: "Visa 4242424242424242", percent: 3 }] }, { plan: "see https://claude.ai/x" }]) {
      const h = withPlan({ script: (r) => runScript(r, visit(CLAUDE.url, PAGE_TEXT), { code: "ok", renewsOn: "2026-12-20", ...bad }) });
      const done = await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started;
      expect(done.code).toBe("dropped");
      expect(h.store.paygPlanReadings().map((r) => [r.ok, r.code, r.plan, r.renewsOn, r.usage])).toEqual([[false, "dropped", null, null, null]]);
      expect(JSON.stringify(h.events)).not.toMatch(/example\.com|4242|sk-ant/);
    }
  });

  it("is a reading when signed out, and never signs in; a visit sent to another host is `redirected`; a check holds the page", async () => {
    const h = withPlan({ script: (r) => runScript(r, [...visit(CLAUDE.url, "Sign in to continue").slice(0, 4), { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed" }], { code: "signed_out" }) });
    const done = await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started;
    expect(done.code).toBe("signed_out");
    expect(h.store.paygPlanReadings().map((r) => [r.ok, r.code])).toEqual([[false, "signed_out"]]);
    expect(h.store.paygPageState(CLAUDE.id)!.heldAt).toBeNull();
    const away = "https://login.example.org/signin";
    const g = harness({ script: (r) => runScript(r, [...visit(CLAUDE.url, "").slice(0, 2), { tool: "navigate", input: { tabId: TAB, url: CLAUDE.url }, result: `Navigated to ${away} \n\n${tabs(away)}` }], null) });
    g.subscriptions.create({ provider: "google", plan: "Google AI Pro", priceUsd: 19.99, interval: "month" });
    expect(((await ((await g.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("redirected");
    const c = withPlan({ script: (r) => runScript(r, [...visit(CLAUDE.url, "Verify you are human").slice(0, 4), { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed" }], { code: "challenge" }) });
    expect(((await ((await c.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("challenge");
    expect(c.store.paygPageState(CLAUDE.id)).toMatchObject({ code: "challenge", heldWhy: "a challenge" });
    expect(await c.reader.readNow(CLAUDE.id)).toEqual({ refused: "held" });
  });

  it("counts an answer of figures with no read of the page as not read, and an answer with no figure as not_on_page", async () => {
    const h = withPlan({ script: (r) => runScript(r, visit(CLAUDE.url, PAGE_TEXT, []), { code: "ok", plan: "Max (5x)" }) });
    expect(((await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("not_read");
    const n = withPlan({ script: happy(CLAUDE, PAGE_TEXT, { code: "ok" }) });
    expect(((await ((await n.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("not_on_page");
    expect(n.store.paygPlanReadings().map((r) => [r.ok, r.code])).toEqual([[false, "not_on_page"]]);
  });

  it("says in the event which tools the call used, in order, the scan's count and why one failed: names only (card D2, first Read now)", async () => {
    const ev = (h: ReturnType<typeof harness>) => h.events.filter((e) => e.type === "payments.page").map((e) => e.msg);
    const run = async (h: ReturnType<typeof withPlan>) => ((await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code;
    // A clean visit: every tool, the scan at 0, the read, the answer.
    const good = withPlan({ script: happy() });
    expect(await run(good)).toBe("ok");
    expect(ev(good)[0]).toMatch(/; calls: list_connected_browsers, tabs_context_mcp, navigate, javascript_tool\(keyscan=0\), get_page_text, tabs_close_mcp, answer$/);
    // An answer of figures with no read of the page: the trail shows the read missing.
    const skipped = withPlan({ script: (r) => runScript(r, visit(CLAUDE.url, PAGE_TEXT, []), { code: "ok", plan: "Max (5x)" }) });
    expect(await run(skipped)).toBe("not_read");
    // An answer with no scan and no read at all: not scanned.
    const unscanned = withPlan({ script: (r) => runScript(r, visit(CLAUDE.url, PAGE_TEXT, []).filter((x) => x.tool !== "javascript_tool"), { code: "ok", plan: "Max (5x)" }) });
    expect(await run(unscanned)).toBe("not_scanned");
    expect(ev(skipped)[0]).toMatch(/^google:one-membership: not_read; 5 steps, 900 ms; calls: list_connected_browsers, tabs_context_mcp, navigate, javascript_tool\(keyscan=0\), tabs_close_mcp, answer$/);
    // A navigate the extension refused, then an answer with no figure: not opened, and the trail says why in one word of ours.
    const refusedNav = withPlan({ script: (r) => runScript(r, [...visit(CLAUDE.url, "").slice(0, 2), { tool: "navigate", input: { tabId: TAB, url: CLAUDE.url }, result: "Permission needed: allow Claude to navigate to this site", error: true }, { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed" }], { code: "not_on_page" }) });
    expect(await run(refusedNav)).toBe("not_opened");
    const line = ev(refusedNav)[0]!;
    expect(line).toContain("calls: list_connected_browsers, tabs_context_mcp, navigate(permission), tabs_close_mcp, answer");
    expect(line).not.toContain("Permission needed");
    // A key found: the count is in the trail, and no word of the page.
    const hit = withPlan({ script: (r) => runScript(r, [...visit(CLAUDE.url, `a key ${SHAPED}`).slice(0, 4), { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed" }], { code: "ok" }) });
    expect(await run(hit)).toBe("key_on_page");
    expect(ev(hit)[0]).toContain("javascript_tool(keyscan=1), tabs_close_mcp, answer");
    expect(ev(hit)[0]).not.toContain(SHAPED);
    // A rule that stopped the call: its words (tools named, nothing of a page) and the calls before it.
    const broke = withPlan({ script: (r) => runScript(r, [...visit(CLAUDE.url, PAGE_TEXT).slice(0, 3), { tool: "get_page_text", result: PAGE_TEXT }], null) });
    expect(await run(broke)).toBe("refused");
    expect(ev(broke)[0]).toMatch(/calls: list_connected_browsers, tabs_context_mcp, navigate; stopped: tool: get_page_text before the page scan found the page clean$/);
    expect(callWord("get_page_text", null, true, "Request timed out")).toBe("get_page_text(timeout)");
    expect(callWord("javascript_tool", "withheld", false, "BLOCKED")).toBe("javascript_tool(withheld)");
  });

  it("names why a scan was unreadable in one fixed word, and how a navigate failed: permission or blocked (card D2, call trail)", async () => {
    const ev = (h: ReturnType<typeof harness>) => h.events.filter((e) => e.type === "payments.page").map((e) => e.msg);
    const run = async (h: ReturnType<typeof withPlan>) => ((await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code;
    const head = visit(CLAUDE.url, "").slice(0, 3);
    const scanWith = (text: string, error = false, input: Record<string, unknown> = { action: "javascript_exec", text: KEYSCAN, tabId: TAB }): Step[] => [...head, { tool: "javascript_tool", input, result: text, error }, { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed" }];
    // The scan's answer followed by the extension's own tab notes is the scan's answer (this was the seam of the first live reads).
    const noted = withPlan({ script: (r) => runScript(r, visit(CLAUDE.url, PAGE_TEXT), { code: "ok", plan: "Max (5x)" }) });
    expect(await run(noted)).toBe("ok");
    expect(ev(noted)[0]).toContain("javascript_tool(keyscan=0), get_page_text");
    // An answer that is not the count alone: mismatch. A tool that reported a failure: threw. A withheld notice: withheld. Never their text.
    const mismatch = withPlan({ script: (r) => runScript(r, scanWith(`{"keyscan":0,"x":"secret words"}\n\n${tabs(CLAUDE.url)}`), { code: "not_on_page" }) });
    expect(await run(mismatch)).toBe("scan_failed");
    expect(ev(mismatch)[0]).toContain("navigate, javascript_tool(mismatch), tabs_close_mcp");
    expect(ev(mismatch)[0]).not.toContain("secret words");
    const threw = withPlan({ script: (r) => runScript(r, scanWith("ReferenceError: document is gone", true), { code: "not_on_page" }) });
    expect(await run(threw)).toBe("scan_failed");
    expect(ev(threw)[0]).toContain("navigate, javascript_tool(threw), tabs_close_mcp");
    expect(ev(threw)[0]).not.toContain("ReferenceError");
    const held = withPlan({ script: (r) => runScript(r, scanWith(`BLOCKED: cookie/query string data\n\n${tabs(CLAUDE.url)}`), { code: "not_on_page" }) });
    expect(await run(held)).toBe("withheld");
    expect(ev(held)[0]).toContain("navigate, javascript_tool(withheld), tabs_close_mcp");
    // Code that is not the scan's own is refused before it runs: no result, so the trail names it.
    const altered = withPlan({ script: (r) => runScript(r, scanWith("{}", false, { action: "javascript_exec", text: `${KEYSCAN} `, tabId: TAB }), { code: "not_on_page" }) });
    expect(await run(altered)).toBe("scan_failed");
    expect(ev(altered)[0]).toMatch(/calls: list_connected_browsers, tabs_context_mcp, navigate, javascript_tool\(altered\); stopped: snippet: /);
    // A navigate the user can grant, and a site refused outright.
    expect(callWord("navigate", null, true, "Permission needed: allow Claude to navigate to this site")).toBe("navigate(permission)");
    expect(callWord("navigate", null, true, "Navigation to this site is blocked by policy")).toBe("navigate(blocked)");
    expect(callWord("navigate", null, true, "net::ERR_BLOCKED_BY_CLIENT")).toBe("navigate(blocked)");
    expect(callWord("navigate", null, true, "something else")).toBe("navigate(error)");
    // Card claude-pages-out: the extension's refusal of the Claude app's Settings says "permission" only to say that none helps, so it is blocked, never a permission to ask for.
    const SETTINGS = "its tab shows, or its URL leads to, the Claude app's Settings, Customize, or Plugins. \u2026 They are left to the user: Claude in Chrome cannot use them under any permission setting, so the same action there would be refused again.";
    expect(callWord("navigate", null, true, SETTINGS)).toBe("navigate(blocked)");
    expect(callWord("tabs_create_mcp", null, true, "left to the user")).toBe("tabs_create_mcp(blocked)");
    expect(callWord("navigate", null, true, "under any permission setting")).toBe("navigate(blocked)");
    // A permission the owner can grant is still one.
    expect(callWord("navigate", null, true, "Permission needed: allow Claude to use this site")).toBe("navigate(permission)");
  });

  it("takes the CLI's own refusal as the driver's state, and a rule broken as `refused`", async () => {
    const h = withPlan({ script: () => ({ ok: false, failure: "claude exited 1", answer: "something went wrong", steps: 0, ms: 5 }) as unknown as BrowseOutcome });
    expect(((await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("failed");
    const w = withPlan({ script: () => ({ ok: false, failure: "the call failed: error", answer: "your allowance is spent", steps: 0, ms: 5 }) as unknown as BrowseOutcome });
    expect(((await ((await w.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("driver_waiting");
  });
});

describe("what is kept of an answer", () => {
  const WHEN = { at: new Date("2026-12-08T22:00:00Z"), zone: "America/New_York" };
  const as = (page: typeof CLAUDE, answer: unknown) => readingFrom(answer, page, WHEN);

  it("keeps only the figures the page's reads name, as numbers and short text", () => {
    const answer = { code: "ok", plan: "Max (5x)", renewsOn: "2026-12-20", usage: [{ window: "Weekly", percent: 41.6, basis: "used", resets: "2026-12-12T00:00:00-05:00" }], balanceUsd: 12.345, spentUsd: 3, period: "month" };
    expect(as(CLAUDE, answer)).toEqual({ reading: { code: "ok", plan: "Max (5x)", renewsOn: "2026-12-20", usage: null, extras: null, promo: null, balanceUsd: null, spentUsd: null, period: null, split: null } });
    expect(as(USAGE, answer)).toEqual({ reading: { code: "ok", plan: null, renewsOn: null, usage: [{ window: "Weekly", percent: 42, resetsAt: "2026-12-12T05:00:00.000Z" }], extras: null, promo: null, balanceUsd: null, spentUsd: null, period: null, split: null } });
    expect(as(CONSOLE, answer)).toEqual({ reading: { code: "ok", plan: null, renewsOn: null, usage: null, extras: null, promo: null, balanceUsd: 12.35, spentUsd: null, period: null, split: null } });
    const spent = allPages().find((p) => p.id === "anthropic:console-cost")!;
    expect(as(spent, answer)).toMatchObject({ reading: { spentUsd: 3, period: "month", balanceUsd: null } });
    expect(as(spent, { code: "ok", spentUsd: 3 })).toMatchObject({ reading: { code: "not_on_page", spentUsd: null } });
    expect(figuresIn((as(CLAUDE, answer) as { reading: Parameters<typeof figuresIn>[0] }).reading)).toBe(2);
  });

  it("stores a meter as used whichever way the page states it, and drops a meter whose basis is not stated (card D2, first ok reading)", () => {
    const usage = (m: object[]) => (as(USAGE, { code: "ok", usage: m }) as { reading: { usage: { window: string; percent: number }[] | null } }).reading.usage;
    // chatgpt.com's page says percent LEFT: 100 left is 0 used, 90 left is 10 used.
    expect(usage([{ window: "5-hour limit", percent: 100, basis: "left" }, { window: "Weekly limit", percent: 90, basis: "left" }])).toEqual([
      { window: "5-hour limit", percent: 0, resetsAt: null },
      { window: "Weekly limit", percent: 10, resetsAt: null },
    ]);
    expect(usage([{ window: "Weekly", percent: 41, basis: "used" }])).toMatchObject([{ percent: 41 }]);
    // No basis, or a word that is neither: never guessed, the meter is dropped (and a reading with no other figure is not_on_page).
    expect(usage([{ window: "Weekly", percent: 41 }, { window: "Session", percent: 5, basis: "remaining" }, { window: "Day", percent: 7, basis: "used" }])).toMatchObject([{ window: "Day", percent: 7 }]);
    expect(as(USAGE, { code: "ok", usage: [{ window: "Weekly", percent: 41 }] })).toMatchObject({ reading: { code: "not_on_page", usage: null } });
    // The prompt and the schema ask for the basis and the page's own reset words.
    expect(PAGE_SCHEMA).toMatchObject({ properties: { usage: { items: { required: ["window", "percent", "basis"] } } } });
    expect(pagePrompt(USAGE)).toMatch(/basis, never guessed/);
  });

  it("reads a page's reset wording as an instant in the owner's zone, or null (card D2, first ok reading)", () => {
    const at = new Date("2026-12-08T22:00:00Z"); // Tue 17:00 in New York (EST, UTC-5)
    const r = (t: string) => resetsInstant(t, at, "America/New_York");
    expect(r("Resets in 3 hr 20 min")).toBe("2026-12-09T01:20:00.000Z");
    expect(r("Resets in 2 days")).toBe("2026-12-10T22:00:00.000Z");
    expect(r("Resets Mon 8:00 AM")).toBe("2026-12-14T13:00:00.000Z");
    expect(r("Usage limit resets Wednesday 9:30 PM")).toBe("2026-12-10T02:30:00.000Z");
    expect(r("Resets 8:00 PM")).toBe("2026-12-09T01:00:00.000Z");
    expect(r("Resets 8:00 AM")).toBe("2026-12-09T13:00:00.000Z");
    expect(r("Resets tomorrow at 6:00 AM")).toBe("2026-12-09T11:00:00.000Z");
    expect(r("Resets Dec 12, 8:00 AM")).toBe("2026-12-12T13:00:00.000Z");
    expect(r("Resets 3 Jan 7:00 PM")).toBe("2027-01-04T00:00:00.000Z");
    expect(r("2026-12-12T00:00:00-05:00")).toBe("2026-12-12T05:00:00.000Z");
    // A day with no clock time, a past ISO instant, words that are not a time, and over-long text are not instants.
    for (const bad of ["Resets Mon", "Resets Dec 12", "2026-12-01T00:00:00Z", "soon", "", "Resets 13:99", "x".repeat(61)]) expect(r(bad), bad).toBeNull();
    expect(resetsInstant(5, at, "America/New_York")).toBeNull();
    // Through a reading: the instant is stored, never the words.
    const got = readingFrom({ code: "ok", usage: [{ window: "Weekly limit", percent: 90, basis: "left", resets: "Resets Mon 8:00 AM" }] }, USAGE, { at, zone: "America/New_York" });
    expect(got).toMatchObject({ reading: { usage: [{ percent: 10, resetsAt: "2026-12-14T13:00:00.000Z" }] } });
  });

  it("keeps resets banked, credits and whether credits are on, only where the page's reads name them, and counts them as a figure (card D2 widened)", () => {
    const extras = { resetsBanked: 3, credits: 53, creditsUnit: "credits", creditsOn: false };
    expect(as(USAGE, { code: "ok", extras })).toEqual({ reading: { code: "ok", plan: null, renewsOn: null, usage: null, extras, promo: null, balanceUsd: null, spentUsd: null, period: null, split: null } });
    // A page whose reads do not name extras keeps none; a bad figure is dropped, the rest kept.
    expect(as(CLAUDE, { code: "ok", plan: "Max (5x)", extras })).toMatchObject({ reading: { extras: null } });
    expect(as(USAGE, { code: "ok", extras: { resetsBanked: -1, credits: "lots", creditsOn: "yes" } })).toMatchObject({ reading: { code: "not_on_page", extras: null } });
    // A balance is kept only with the unit the page states: dollars to the cent, a count whole; no unit, no balance.
    expect(as(USAGE, { code: "ok", extras: { credits: 4.256, creditsUnit: "usd" } })).toMatchObject({ reading: { extras: { credits: 4.26, creditsUnit: "usd" } } });
    expect(as(USAGE, { code: "ok", extras: { credits: 52.49, creditsUnit: "credits" } })).toMatchObject({ reading: { extras: { credits: 52, creditsUnit: "credits" } } });
    expect(as(USAGE, { code: "ok", extras: { credits: 52.49, resetsBanked: 2 } })).toMatchObject({ reading: { extras: { resetsBanked: 2 } } });
    expect((as(USAGE, { code: "ok", extras: { credits: 5, creditsUnit: "gbp" } }) as { reading: { code: string } }).reading.code).toBe("not_on_page");
    expect(as(USAGE, { code: "ok", extras: { resetsBanked: 1.5, credits: 12.345, creditsUnit: "usd", creditsOn: true } })).toMatchObject({ reading: { extras: { credits: 12.35, creditsOn: true } } });
    expect((as(USAGE, { code: "ok", extras: { resetsBanked: 0 } }) as { reading: Parameters<typeof figuresIn>[0] }).reading.extras).toEqual({ resetsBanked: 0 });
    expect(PAGE_SCHEMA).toMatchObject({ properties: { extras: { properties: { resetsBanked: { type: "integer" }, credits: { type: "number" }, creditsOn: { type: "boolean" } } } } });
    // The prompt asks only to read them, and says never to use, buy, toggle or redeem.
    expect(pagePrompt(USAGE)).toMatch(/extras\.resetsBanked.*Read them only; never use, buy, toggle or redeem any/);
    expect(pagePrompt(CLAUDE)).not.toContain("extras.resetsBanked");
  });

  // Card gemini-usage (plan 97912a0f; the owner's screenshot of gemini.google.com/usage, 2026-12-09, Tuesday 17:00 in New York).
  it("reads Gemini's usage page as the Claude usage page's windows: a current window and a weekly one, and extra usage off (card gemini-usage)", () => {
    const GEMINI = allPages().find((p) => p.id === "google:gemini-usage")!;
    expect(GEMINI).toMatchObject({ kind: "plan", url: "https://gemini.google.com/usage", reads: ["usage", "extras"], source: "read in a signed-in Chrome, 2026-12-09", label: "Gemini usage" });
    expect(pageProvider(GEMINI)).toBe("google");
    const text = "Usage limits Pro Current usage 0% used Resets at 8:23 PM Weekly limit 1% used Resets Dec 13 at 6:23 AM Extra usage Off";
    expect(scan(text)).toBe('{"keyscan":0}');
    const answer = { code: "ok", usage: [{ window: "Current usage", percent: 0, basis: "used", resets: "Resets at 8:23 PM" }, { window: "Weekly limit", percent: 1, basis: "used", resets: "Resets Dec 13 at 6:23 AM" }], extras: { creditsOn: false } };
    const got = readingFrom(answer, GEMINI, WHEN);
    expect(got).toEqual({ reading: { code: "ok", plan: null, renewsOn: null, usage: [{ window: "Current usage", percent: 0, resetsAt: "2026-12-09T01:23:00.000Z" }, { window: "Weekly limit", percent: 1, resetsAt: "2026-12-13T11:23:00.000Z" }], extras: { creditsOn: false }, promo: null, balanceUsd: null, spentUsd: null, period: null, split: null } });
    // The two meters are the figures; a switch's state is kept beside them, not counted as one.
    expect(figuresIn((got as { reading: Parameters<typeof figuresIn>[0] }).reading)).toBe(2);
    // The page asks for meters and extras, and for nothing it does not read.
    expect(pagePrompt(GEMINI)).toMatch(/basis, never guessed/);
    expect(pagePrompt(GEMINI)).toMatch(/extras\.resetsBanked.*Read them only; never use, buy, toggle or redeem any/);
    expect(pagePrompt(GEMINI)).not.toContain("balanceUsd");
  });

  it("drops what is out of shape: a long plan name, a bad date, a percent out of range, a window with odd characters, a code that is not the model's", () => {
    expect(as(CLAUDE, { code: "ok", plan: "x".repeat(61), renewsOn: "2026-02-30" })).toMatchObject({ reading: { code: "not_on_page", plan: null, renewsOn: null } });
    expect(as(USAGE, { code: "ok", usage: [{ window: "Weekly", percent: 120, basis: "used" }, { window: "a<b>", percent: 3, basis: "used" }, { window: "Session", percent: 3, basis: "used" }] })).toMatchObject({ reading: { usage: [{ window: "Session", percent: 3, resetsAt: null }] } });
    expect(as(CLAUDE, { code: "key_on_page" })).toEqual({ why: "unreadable" });
    expect(as(CLAUDE, "not json")).toEqual({ why: "unreadable" });
    expect(as(CLAUDE, [1])).toEqual({ why: "unreadable" });
    expect(as(CLAUDE, JSON.stringify({ code: "signed_out" }))).toMatchObject({ reading: { code: "signed_out" } });
  });

  it("says unsafe of each shape and of nothing else", () => {
    for (const text of [SHAPED, "a@b-co.example", "4242 4242 4242 4242", "4242-4242-4242-4242", "4242424242424242", "https://x.y/z", "[secret]"]) expect(unsafe(text), text).toBe(true);
    for (const text of ["Max (5x)", "Current session", "Weekly (all models)", "2026-12-20", "2026-12-08T12:00:00.000Z", "Claude Max", "$100"]) expect(unsafe(text), text).toBe(false);
  });
});

describe("pacing and the daily slot", () => {
  it("reads on the button at most once an hour, and refuses what it cannot read for", async () => {
    const h = withPlan({ script: happy() });
    await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<unknown> }).started;
    expect(await h.reader.readNow(CLAUDE.id)).toEqual({ refused: "paced" });
    h.advance(3_600_000 + 1);
    expect("started" in (await h.reader.readNow(CLAUDE.id))).toBe(true);
    await new Promise((go) => setTimeout(go, 5));
    expect(await h.reader.readNow("nope:page")).toEqual({ refused: "unknown_page" });
    // No account of the provider, no console page; no plan, no plan page.
    expect(await h.reader.readNow(CONSOLE.id)).toEqual({ refused: "nothing_to_read" });
    const bare = harness({ script: happy() });
    expect(await bare.reader.readNow(CLAUDE.id)).toEqual({ refused: "nothing_to_read" });
  });

  it("refuses while a make runs or the driver waits, and while one visit is running", async () => {
    const h = withPlan({ script: happy(), making: true });
    expect(await h.reader.readNow(CLAUDE.id)).toEqual({ refused: "make_running" });
    h.flags.making = false;
    h.flags.driverOk = false;
    expect(await h.reader.readNow(CLAUDE.id)).toEqual({ refused: "driver_waiting" });
    h.flags.driverOk = true;
    let finish: (() => void) | null = null;
    const slow = withPlan({ script: (r) => new Promise<BrowseOutcome>((go) => (finish = () => go(runScript(r, visit(CLAUDE.url, PAGE_TEXT), { code: "ok", plan: "Max" })))) as never });
    const first = await slow.reader.readNow(CLAUDE.id);
    expect("started" in first).toBe(true);
    expect(await slow.reader.readNow(USAGE.id)).toEqual({ refused: "reading" });
    finish!();
    await (first as { started: Promise<unknown> }).started;
  });

  it("is behind payments.pages: with it off there is no daily slot, and the button still works", async () => {
    expect(paymentsSchema.parse({}).pages).toBe(false);
    const h = withPlan({ script: happy() });
    expect(await h.reader.due(h.at())).toEqual([]);
    await h.reader.tick();
    expect(h.requests).toHaveLength(0);
    expect("started" in (await h.reader.readNow(CLAUDE.id))).toBe(true);
  });

  // Card NB1.
  it("with a list reads only the listed pages: the daily slot, the schedule's minute and the button", async () => {
    const h = withPlan({ pages: [USAGE.id], script: (r) => runScript(r, visit(`https://${r.hosts![0]}/x`, PAGE_TEXT), { code: "ok", plan: "Max", renewsOn: "2026-12-20" }) });
    expect(await h.reader.due(h.at())).toEqual([USAGE.id]);
    // The button for a page that is not listed is refused, whether or not the page applies; the listed one starts.
    expect(await h.reader.readNow(CLAUDE.id)).toEqual({ refused: "not_listed" });
    expect(await h.reader.refusal(CLAUDE.id, { manual: false })).toBe("not_listed");
    // Card PD1: the overview asks the reader the same question, so a page the button refuses is not read on opening either.
    expect([h.reader.listed(CLAUDE.id), h.reader.listed(USAGE.id)]).toEqual([false, true]);
    expect(await h.reader.refusal("no:such", { manual: true })).toBe("unknown_page");
    await h.reader.tick(h.at());
    expect(h.requests.length).toBeGreaterThan(0);
    for (const request of h.requests) expect(request.hosts![0]).toContain("gemini.google.com");
    expect(h.store.paygPageStates().map((s) => s.pageId)).toEqual([USAGE.id]);
    // An empty list is off: no slot, and the button works for any page.
    h.flags.pages = [];
    h.advance(86_400_000);
    expect(await h.reader.due(h.at())).toEqual([]);
    expect(await h.reader.refusal(CLAUDE.id, { manual: true })).toBeNull();
  });

  it("with it on, reads each applicable page once after 05:30 New York time, one at a time, and not again that day", async () => {
    const order: string[] = [];
    const h = withPlan({ pages: true, script: (r) => ((order.push(new URL(r.hosts![0]!.startsWith("http") ? r.hosts![0]! : `https://${r.hosts![0]}`).hostname)), runScript(r, visit(`https://${r.hosts![0]}/x`, PAGE_TEXT), { code: "ok", plan: "Max", renewsOn: "2026-12-20" })) });
    h.advance(-3_600_000 * 2);
    expect(await h.reader.due(h.at())).toEqual([]);
    h.advance(3_600_000 * 2);
    expect(await h.reader.due(h.at())).toEqual([CLAUDE.id, USAGE.id]);
    await h.reader.tick(h.at());
    // The usage page states none of its figures in this script, so it is read once more after its wait (card D3c).
    expect(order).toEqual(["one.google.com", "gemini.google.com", "gemini.google.com"]);
    expect(h.store.paygPageStates().map((s) => s.pageId).sort()).toEqual([CLAUDE.id, USAGE.id].sort());
    expect(await h.reader.due(h.at())).toEqual([]);
    h.advance(86_400_000);
    expect(await h.reader.due(h.at())).toEqual([CLAUDE.id, USAGE.id]);
    // Past the window it does not start.
    h.advance(3 * 3_600_000);
    expect(await h.reader.due(h.at())).toEqual([]);
  });

  it("skips the slot while the driver's allowance is spent or a make runs, and tries again when it can", async () => {
    const h = withPlan({ pages: true, script: happy() });
    h.flags.driverOk = false;
    await h.reader.tick(h.at());
    h.flags.driverOk = true;
    h.flags.making = true;
    await h.reader.tick(h.at());
    expect(h.requests).toHaveLength(0);
    h.flags.making = false;
    await h.reader.tick(h.at());
    expect(h.requests.length).toBeGreaterThan(0);
  });
});

describe("the overview", () => {
  const sub = (over: Partial<Parameters<typeof buildOverview>[0]["subscriptions"][number]> = {}) =>
    ({ id: "sub-1", provider: "anthropic", providerName: "Anthropic", plan: "Claude Max", priceUsd: 100, interval: "month", perMonthUsd: 100, renewDay: 20, surfaces: [], note: "", allowance: { out: false, note: "" }, ...over }) as Parameters<typeof buildOverview>[0]["subscriptions"][number];
  const totals = { monthlyUsd: 100, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
  const base = (pages: PagesInput | undefined, subs = [sub()]) => buildOverview({ now: new Date("2026-12-08T12:00:00Z"), accounts: [], subscriptions: subs, totals, unproven: [], allowance: {}, ...(pages ? { pages } : {}) });
  const state = (id: string, code: string | null, over: Record<string, unknown> = {}) => ({ id, provider: "anthropic", kind: "plan" as const, label: "Claude billing", applies: true, code, held: false, ...over });

  it("takes a plan's meters and renewal date from its page, the page's date only while it is not past, and the API's meters over a page's", () => {
    const latest = { "sub-1": { plan: "Max", renewsOn: "2026-12-12", usage: [{ window: "Weekly", percent: 85, resetsAt: "2026-12-12T00:00:00.000Z" }], at: "2026-12-08T10:00:00.000Z" } };
    const ov = base({ states: [], latest, thirtyDays: {} });
    expect(ov.plans[0]).toMatchObject({ renews: "2026-12-12", meters: [{ window: "Weekly", percent: 85, resetsAt: "2026-12-12T00:00:00.000Z", source: "page" }] });
    expect(ov.top.nextRenewal).toEqual({ subscriptionId: "sub-1", plan: "Claude Max", date: "2026-12-12" });
    expect(ov.needsYou.map((n) => n.id)).toEqual(["near_limit:sub-1:Weekly", "renewal_soon:sub-1"]);
    const past = base({ states: [], latest: { "sub-1": { ...latest["sub-1"]!, renewsOn: "2026-12-01" } }, thirtyDays: {} });
    expect(past.plans[0]!.renews).toBeNull();
    const none = base(undefined);
    expect(none.plans[0]!.meters).toEqual([]);
  });

  it("raises signed_out and challenge as act items and key_on_page as info, by provider and page, and not for a page nothing applies to", () => {
    const pages: PagesInput = { states: [state("google:one-membership", "signed_out"), state("google:gemini-usage", "redirected"), state("google:one-membership", "challenge", { provider: "google", label: "Google One membership" }), state("nous:subscription", "key_on_page", { provider: "nous", label: "Nous subscription" }), state("mistral:billing", "signed_out", { provider: "mistral", applies: false }), state("fal:billing", "ok")], latest: {}, thirtyDays: {} };
    const ov = base(pages, []);
    expect(ov.needsYou.map((n) => [n.id, n.kind, n.severity])).toEqual([
      ["signed_out:google:one-membership", "signed_out", "act"],
      ["signed_out:google:gemini-usage", "signed_out", "act"],
      ["challenge:google:one-membership", "challenge", "act"],
      ["key_on_page:nous:subscription", "key_on_page", "info"],
    ]);
    expect(ov.needsYou[0]!.text).toBe("Sign in to Anthropic in your Chrome: onebrowser could not read its Claude billing page.");
    expect(ov.needsYou[3]!.text).toBe("onebrowser does not read Nous Research's Nous subscription page because it shows keys.");
    // No figure, plan name or address in any of them.
    expect(JSON.stringify(ov.needsYou)).not.toMatch(/https?:|\$\d/);
  });

  it("says plan_unused only with 30 days of usage readings under 5%", () => {
    const at = (first: string, max: number): PagesInput => ({ states: [], latest: {}, thirtyDays: { "sub-1": { firstAt: first, maxPercent: max } } });
    expect(base(at("2026-11-01T00:00:00.000Z", 3)).needsYou.map((n) => n.id)).toEqual(["plan_unused:sub-1"]);
    expect(base(at("2026-11-01T00:00:00.000Z", 5)).needsYou).toEqual([]);
    expect(base(at("2026-11-20T00:00:00.000Z", 1)).needsYou).toEqual([]);
  });
});

describe("kept in the store", () => {
  // Card gemini-usage: the whole path for a Google AI Pro plan, the page's text and the model's answer to the stored allowance.
  it("keeps Gemini's two windows and extra usage off as the Google plan's allowance, read from its own page (card gemini-usage)", async () => {
    const answer = { code: "ok", usage: [{ window: "Current usage", percent: 0, basis: "used", resets: "Resets at 8:23 PM" }, { window: "Weekly limit", percent: 1, basis: "used", resets: "Resets Dec 13 at 6:23 AM" }], extras: { creditsOn: false } };
    const text = "Usage limits Pro Current usage 0% used Resets at 8:23 PM Weekly limit 1% used Resets Dec 13 at 6:23 AM Extra usage Off";
    const h = harness({ script: (r) => runScript(r, visit("https://gemini.google.com/usage", text), answer) });
    const plan = h.subscriptions.create({ provider: "google", plan: "Google AI Pro", priceUsd: 19.99, interval: "month" });
    const page = (await h.reader.pages()).find((p) => p.id === "google:gemini-usage")!;
    expect(page).toMatchObject({ applies: true, kind: "plan", reads: ["usage", "extras"] });
    await ((await h.reader.readNow("google:gemini-usage")) as { started: Promise<unknown> }).started;
    const stored = new PlanAllowances(h.store).latest()[plan.id]!;
    expect(stored).toMatchObject({ source: "page", ok: true, code: "ok", extras: { creditsOn: false } });
    expect(stored.windows.map((w) => [w.window, w.usedPercent])).toEqual([["Current usage", 0], ["Weekly limit", 1]]);
    expect(stored.windows.every((w) => typeof w.resetsAt === "string")).toBe(true);
  });


  it("keeps a usage page's windows and extras as the plan's allowance (source page), and the overview takes its extras beside a program's windows (card D2 widened)", async () => {
    const answer = { code: "ok", usage: [{ window: "Weekly limit", percent: 91, basis: "left", resets: "2026-12-14T08:00:00-05:00" }], extras: { resetsBanked: 3, creditsOn: false } };
    const h = withPlan({ script: (r) => runScript(r, visit(`https://${r.hosts![0]}/x`, PAGE_TEXT), answer) });
    await ((await h.reader.readNow(USAGE.id)) as { started: Promise<unknown> }).started;
    const stored = new PlanAllowances(h.store).latest()[h.plan.id]!;
    expect(stored).toMatchObject({ source: "page", ok: true, code: "ok", windows: [{ window: "Weekly limit", usedPercent: 9, resetsAt: "2026-12-14T13:00:00.000Z" }], extras: { resetsBanked: 3, creditsOn: false } });
    // A program's newer windows win the windows; the page's extras stay, from the newest that states them.
    new PlanAllowances(h.store).record({ subscriptionId: h.plan.id, at: new Date(h.at().getTime() + 60_000).toISOString(), source: "program", windows: [{ window: "Weekly limit", usedPercent: 10, resetsAt: "2026-12-14T13:00:00.000Z" }], extras: {}, ok: true, code: "ok" });
    const ov = buildOverview({ now: new Date(h.at().getTime() + 120_000), accounts: [], subscriptions: [{ id: h.plan.id, provider: "anthropic", providerName: "Anthropic", plan: "Max (5x)", priceUsd: 100, interval: "month", perMonthUsd: 100, renewDay: 20, surfaces: [], note: "", allowance: { out: false, note: "" } } as never], totals: { monthlyUsd: 100, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null }, unproven: [], allowance: {}, planAllowanceAll: new PlanAllowances(h.store).bySource() });
    expect(ov.plans[0]!.allowance).toMatchObject({ source: "program", windows: [{ usedPercent: 10 }], extras: { resetsBanked: 3, creditsOn: false } });
    const both = buildOverview({ now: new Date(h.at().getTime() + 120_000), accounts: [], subscriptions: [{ id: h.plan.id, provider: "anthropic", providerName: "Anthropic", plan: "Max (5x)", priceUsd: 100, interval: "month", perMonthUsd: 100, renewDay: 20, surfaces: [], note: "", allowance: { out: false, note: "" } } as never], totals: { monthlyUsd: 100, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null }, unproven: [], allowance: {}, planAllowance: { [h.plan.id]: stored }, pages: { states: [], latest: {}, thirtyDays: {} } });
    expect(both.plans[0]!.allowance).toMatchObject({ source: "page", extras: { resetsBanked: 3, creditsOn: false } });
  });

  it("lets the next good reading supersede an inverted one without rewriting it: the latest meters only, so near_limit clears (card D2, first ok reading)", async () => {
    let answer: unknown = { code: "ok", usage: [{ window: "5-hour limit", percent: 100, basis: "used" }, { window: "Weekly limit", percent: 89, basis: "used" }] };
    const h = withPlan({ script: (r) => runScript(r, visit(`https://${r.hosts![0]}/x`, PAGE_TEXT), answer) });
    await ((await h.reader.readNow(USAGE.id)) as { started: Promise<unknown> }).started;
    const rows = () => h.store.paygPlanReadings({ since: "2000-01-01T00:00:00.000Z", okOnly: true });
    const first = JSON.stringify(rows());
    const near = (usage: { window: string; percent: number; resetsAt: string | null }[] | null | undefined) => buildOverview({ now: h.at(), accounts: [], subscriptions: [{ id: h.plan.id, provider: "anthropic", providerName: "Anthropic", plan: "Claude Max", priceUsd: 100, interval: "month", perMonthUsd: 100, renewDay: 20, surfaces: [], note: "", allowance: { out: false, note: "" } } as never], totals: { monthlyUsd: 100, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null }, unproven: [], allowance: {}, pages: { states: [], latest: { [h.plan.id]: { plan: null, renewsOn: null, usage: usage ?? null, at: h.at().toISOString() } }, thirtyDays: {} } }).needsYou.filter((n) => n.kind === "near_limit").map((n) => n.id);
    expect(near(h.reader.planReadings(h.at()).latest[h.plan.id]?.usage)).toHaveLength(2);
    h.advance(3_600_000 + 1);
    answer = { code: "ok", usage: [{ window: "5-hour limit", percent: 100, basis: "left" }, { window: "Weekly limit", percent: 90, basis: "left" }] };
    await ((await h.reader.readNow(USAGE.id)) as { started: Promise<unknown> }).started;
    // The first row is kept as it was; the latest meters are the second reading's.
    expect(JSON.stringify(rows()).startsWith(first.slice(0, -1))).toBe(true);
    const latest = h.reader.planReadings(h.at()).latest[h.plan.id]!.usage!;
    expect(latest.map((m) => [m.window, m.percent])).toEqual([["5-hour limit", 0], ["Weekly limit", 10]]);
    expect(near(latest)).toEqual([]);
  });

  it("merges a plan's pages (billing and usage) into its latest good reading, and counts thirty days of usage", async () => {
    const h = withPlan({ script: (r) => runScript(r, visit(`https://${r.hosts![0]}/x`, PAGE_TEXT), r.prompt.includes("usage:") && !r.prompt.includes("renewsOn") ? { code: "ok", usage: [{ window: "Weekly", percent: 3, basis: "used" }] } : { code: "ok", plan: "Max (5x)", renewsOn: "2026-12-20" }) });
    await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<unknown> }).started;
    await ((await h.reader.readNow(USAGE.id)) as { started: Promise<unknown> }).started;
    const got = h.reader.planReadings(h.at());
    expect(got.latest[h.plan.id]).toMatchObject({ plan: "Max (5x)", renewsOn: "2026-12-20", usage: [{ window: "Weekly", percent: 3, resetsAt: null }] });
    expect(got.thirtyDays[h.plan.id]).toEqual({ firstAt: "2026-12-08T10:45:00.000Z", maxPercent: 3 });
    // A deleted plan takes its page readings with it.
    h.subscriptions.remove(h.plan.id);
    expect(h.store.paygPlanReadings({ subscriptionId: h.plan.id })).toEqual([]);
  });

  it("holds migration 062 in the lock file", () => {
    expect(readFileSync(new URL("./migrations.lock", import.meta.url), "utf8")).toContain("062-payg-plan-readings");
  });
});

describe("the routes", () => {
  async function app(opts: { here?: boolean; script?: Parameters<typeof harness>[0] } = {}) {
    const h = withPlan({ script: happy(), ...(opts.script ?? {}) });
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: h.accounts, view: h.service, subscriptions: h.subscriptions, pages: h.reader, pagesDaily: () => h.flags.pages === true }, async () => opts.here ?? true);
    return { server, h };
  }

  it("GET /api/payments/pages lists each page with its state and no address", async () => {
    const { server } = await app();
    const res = await server.inject({ method: "GET", url: "/api/payments/pages" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { daily: boolean; pages: { id: string; applies: boolean; held: boolean }[] };
    expect(body.daily).toBe(false);
    expect(body.pages.map((p) => p.id)).toEqual(allPages().map((p) => p.id));
    expect(body.pages.filter((p) => p.applies).map((p) => p.id)).toEqual([CLAUDE.id, USAGE.id]);
    expect(res.body).not.toMatch(/https?:\/\//);
  });

  it("POST /api/payments/pages/:id/read starts a visit for the owner only, answers 202, and 429s the second inside the hour", async () => {
    const { server, h } = await app();
    const res = await server.inject({ method: "POST", url: `/api/payments/pages/${encodeURIComponent(CLAUDE.id)}/read` });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ page: CLAUDE.id, started: true });
    await new Promise((go) => setTimeout(go, 20));
    expect(h.store.paygPageState(CLAUDE.id)).toMatchObject({ code: "ok" });
    const again = await server.inject({ method: "POST", url: `/api/payments/pages/${encodeURIComponent(CLAUDE.id)}/read` });
    expect(again.statusCode).toBe(429);
    expect(again.json()).toMatchObject({ error: "paced", message: "this page was read less than an hour ago; try again later" });
    expect((await server.inject({ method: "POST", url: "/api/payments/pages/ghost%3Apage/read" })).statusCode).toBe(404);
    const away = await app({ here: false });
    expect((await away.server.inject({ method: "POST", url: `/api/payments/pages/${encodeURIComponent(CLAUDE.id)}/read` })).statusCode).toBe(403);
    expect((await away.server.inject({ method: "POST", url: `/api/payments/pages/${encodeURIComponent(CLAUDE.id)}/release` })).statusCode).toBe(403);
    expect(away.h.requests).toHaveLength(0);
  });

  it("POST /api/payments/pages/:id/release clears a hold", async () => {
    const { server, h } = await app();
    h.store.notePaygPageVisit(CLAUDE.id, "2026-12-08T10:00:00.000Z", "key_on_page", "keys on the page");
    const res = await server.inject({ method: "POST", url: `/api/payments/pages/${encodeURIComponent(CLAUDE.id)}/release` });
    expect(res.json()).toEqual({ page: CLAUDE.id, released: true });
    expect(h.store.paygPageState(CLAUDE.id)!.heldAt).toBeNull();
  });

  it("is off with a fixed sentence where the daemon has no page reader", async () => {
    const h = harness();
    const server = Fastify();
    registerPaymentsRoutes(server, { accounts: h.accounts, view: h.service, subscriptions: h.subscriptions }, async () => true);
    expect((await server.inject({ method: "GET", url: "/api/payments/pages" })).statusCode).toBe(503);
    expect((await server.inject({ method: "POST", url: "/api/payments/pages/x/read" })).statusCode).toBe(503);
  });

  it("puts the overview's page items in GET /api/payments/overview", async () => {
    const { server, h } = await app();
    h.store.notePaygPageVisit(CLAUDE.id, "2026-12-08T10:00:00.000Z", "signed_out", null);
    const ov = (await server.inject({ method: "GET", url: "/api/payments/overview" })).json() as { needsYou: { id: string }[] };
    expect(ov.needsYou.map((n) => n.id)).toContain(`signed_out:${CLAUDE.id}`);
  });
});

describe("the page and the docs", () => {
  const html = readFileSync(new URL("../src/ui/payments.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
  const docs = absent("docs/api.md") ? "" : readFileSync(new URL("../docs/api.md", import.meta.url), "utf8");

  it("lists the pages with a Read now button each, by textContent only", () => {
    for (const id of ["pg-list", "pg-empty", "pg-hint"]) expect(html).toContain(`id="${id}"`);
    expect(js).toContain('"/api/payments/pages"');
    expect(js).toContain("Read now");
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it.skipIf(absent("docs/api.md"))("documents the routes, the event and the card", () => {
    expect(docs).toContain("card D2");
    for (const route of ["/api/payments/pages", "/api/payments/pages/:id/read", "/api/payments/pages/:id/release"]) expect(docs).toContain(route);
    expect(docs).toMatch(/`payments`[^\n]*`page`/);
  });
});


describe("a page that states none of its figures is read once more (card D3c, step 4)", () => {
  const started = async (h: ReturnType<typeof withPlan>, page = CLAUDE) => (await ((await h.reader.readNow(page.id)) as { started: Promise<{ code: string; figures: number }> }).started);
  const pageEvents = (h: ReturnType<typeof harness>) => h.events.filter((e) => e.type === "payments.page").map((e) => e.msg);

  it("waits five seconds and reads again behind a fresh scan, and the second read stands where it found the figures", async () => {
    const waits: number[] = [];
    let calls = 0;
    const h = withPlan({ settle: async (ms) => void waits.push(ms), script: (r) => runScript(r, visit(CLAUDE.url, PAGE_TEXT), ++calls === 1 ? { code: "not_on_page" } : { code: "ok", plan: "Max (5x)", renewsOn: "2026-12-20" }) });
    const done = await started(h);
    expect(done).toMatchObject({ code: "ok", figures: 2 });
    expect(calls).toBe(2);
    expect(waits).toEqual([5000]);
    expect(h.requests).toHaveLength(2);
    // Both calls are in the trail, each with its own scan before its read, and the wait between them.
    const [msg] = pageEvents(h);
    const one = "calls: list_connected_browsers, tabs_context_mcp, navigate, javascript_tool(keyscan=0), get_page_text, tabs_close_mcp, answer";
    expect(msg).toContain(`; ${one}; settled 5s, read again; ${one}`);
    expect(msg).toContain("12 steps, 1800 ms");
    expect(h.store.paygPageState(CLAUDE.id)).toMatchObject({ code: "ok" });
    expect(h.store.paygPlanReadings().map((r) => [r.ok, r.code])).toEqual([[true, "ok"]]);
  });

  it("reads again only once: a page that still states none stays not_on_page after two reads", async () => {
    let calls = 0;
    const h = withPlan({ script: (r) => (calls++, runScript(r, visit(CLAUDE.url, PAGE_TEXT), { code: "not_on_page" })) });
    expect((await started(h)).code).toBe("not_on_page");
    expect(calls).toBe(2);
  });

  it("does not read again a page that was never read clean (not read, not scanned, not opened) or whose first read was a failure", async () => {
    let calls = 0;
    const h = withPlan({ script: (r) => (calls++, runScript(r, visit(CLAUDE.url, PAGE_TEXT, []), { code: "not_on_page" })) });
    expect((await started(h)).code).toBe("not_read");
    expect(calls).toBe(1);
  });

  it("keeps the first reading when the second call fails, and takes the second where it found keys: the page is held", async () => {
    let calls = 0;
    const flaky = withPlan({ script: (r) => (++calls === 1 ? runScript(r, visit(CLAUDE.url, PAGE_TEXT), { code: "not_on_page" }) : ({ ok: false, failure: "the call failed: error", answer: null, steps: 1, ms: 10 } as unknown as BrowseOutcome)) });
    expect((await started(flaky)).code).toBe("not_on_page");
    let second = 0;
    const keyed = withPlan({ script: (r) => (++second === 1 ? runScript(r, visit(CLAUDE.url, PAGE_TEXT), { code: "not_on_page" }) : runScript(r, visit(CLAUDE.url, `Plan Max. Key ${SHAPED}`, []), { code: "ok" })) });
    expect((await started(keyed)).code).toBe("key_on_page");
    expect(keyed.store.paygPageState(CLAUDE.id)).toMatchObject({ code: "key_on_page", heldWhy: "keys on the page" });
  });

  it("does not read again while a make runs or the driver cannot run a call", async () => {
    let calls = 0;
    const h = withPlan({ script: (r) => (calls++, runScript(r, visit(CLAUDE.url, PAGE_TEXT), { code: "not_on_page" })) });
    h.flags.making = false;
    h.flags.driverOk = true;
    const first = (await h.reader.readNow(CLAUDE.id)) as { started: Promise<unknown> };
    h.flags.driverOk = false;
    await first.started;
    expect(calls).toBe(1);
  });
});

describe("settle first: a zero is seen twice (card D2, plan 79dfcd06)", () => {
  const CONSOLE_PAGE = allPages().find((p) => p.id === "anthropic:console-billing")!;
  const started = async (h: ReturnType<typeof harness>, page: { id: string }) => (await ((await h.reader.readNow(page.id)) as { started: Promise<{ code: string; figures: number }> }).started);
  const pageEvents = (h: ReturnType<typeof harness>) => h.events.filter((e) => e.type === "payments.page").map((e) => e.msg);

  it("is a plain synchronous code (the extension answers a promise with its own text, never its value), and allows no tool it did not before", async () => {
    expect(KEYSCAN.startsWith("(()=>{")).toBe(true);
    expect(KEYSCAN).not.toMatch(/async|await|setTimeout|Promise/);
    expect(typeof vm.runInNewContext(KEYSCAN, { document: pageOf(PAGE_TEXT) })).toBe("string");
    // `computer` stays refused outright, a wait included.
    const base = await (async () => { const h = withPlan({ script: happy() }); await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<unknown> }).started; return h.requests[0]!; })();
    const waiting = [...visit(CLAUDE.url, PAGE_TEXT).slice(0, 3), { tool: "computer", input: { action: "wait", duration: 5, tabId: TAB }, result: "x" }];
    expect(runScript(base, waiting, { code: "ok" }).failure).toMatch(/^tool: computer in a page read, which may use only/);
  });

  it("words the two stops truly: a key found, and a scan with no readable answer (not known to be clean)", async () => {
    // A request's rules hold the scan's state, so each run takes its own.
    const fresh = async () => { const h = withPlan({ script: happy() }); await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<unknown> }).started; return h.requests[0]!; };
    const found = [...visit(CLAUDE.url, `Plan ${SHAPED}`).slice(0, 4), { tool: "get_page_text", result: "x" }];
    expect(runScript(await fresh(), found, { code: "ok" }).failure).toBe("tool: get_page_text after the page scan found a key on the page");
    // The scan's answer is a promise's text, not the count: unreadable, and the page is not said to hold a key.
    const mismatch = visit(CLAUDE.url, PAGE_TEXT).map((step) => (step.tool === "javascript_tool" ? { ...step, result: `{}\n\n${tabs(CLAUDE.url)}` } : step));
    const out = runScript(await fresh(), [...mismatch.slice(0, 4), { tool: "get_page_text", result: "x" }], { code: "ok" });
    expect(out.failure).toBe("tool: get_page_text after the page scan gave no readable answer, so the page is not known to be clean");
    expect(out.failure).not.toContain("found a key");
    const closing = runScript(await fresh(), [...mismatch.slice(0, 4), { tool: "tabs_close_mcp", input: { tabId: TAB }, result: "Closed" }], { code: "not_on_page" });
    expect(closing.ok).toBe(true);
    const h = withPlan({ script: (r) => runScript(r, mismatch, { code: "ok", plan: "Max" }) });
    expect(((await ((await h.reader.readNow(CLAUDE.id)) as { started: Promise<{ code: string }> }).started)).code).toBe("scan_failed");
  });

  it("reads a console page's balance of exactly 0 again where the last kept figure was above 0, and the second answer stands", async () => {
    let calls = 0;
    const second = harness({
      script: (r) => runScript(r, visit(CONSOLE_PAGE.url, "Credit balance"), ++calls === 1 ? { code: "ok", balanceUsd: 0 } : { code: "ok", balanceUsd: 43.22 }),
    });
    const account = await second.accounts.create({ provider: "anthropic", label: "A", key: SHAPED });
    second.ledger.recordPage(account.id, { balanceUsd: 43.22, spentUsd: null, period: null }, new Date(second.at().getTime() - 86_400_000));
    expect(await started(second, CONSOLE_PAGE)).toMatchObject({ code: "ok", figures: 1 });
    expect(calls).toBe(2);
    expect(second.store.latestPaygReading(account.id, "page")).toMatchObject({ balanceUsd: 43.22 });
    expect(pageEvents(second)[0]).toContain("settled 5s, read again");
  });

  it("keeps a zero the second read confirms, and keeps none that it could not confirm", async () => {
    let calls = 0;
    const confirmed = harness({ script: (r) => (calls++, runScript(r, visit(CONSOLE_PAGE.url, "Credit balance"), { code: "ok", balanceUsd: 0 })) });
    const a = await confirmed.accounts.create({ provider: "anthropic", label: "A", key: SHAPED });
    confirmed.ledger.recordPage(a.id, { balanceUsd: 12, spentUsd: null, period: null }, new Date(confirmed.at().getTime() - 86_400_000));
    expect(await started(confirmed, CONSOLE_PAGE)).toMatchObject({ code: "ok" });
    expect(calls).toBe(2);
    expect(confirmed.store.latestPaygReading(a.id, "page")).toMatchObject({ balanceUsd: 0 });

    let n = 0;
    const flaky = harness({ script: (r) => (++n === 1 ? runScript(r, visit(CONSOLE_PAGE.url, "Credit balance"), { code: "ok", balanceUsd: 0 }) : ({ ok: false, failure: "the call failed: error", answer: null, steps: 1, ms: 5 } as unknown as BrowseOutcome)) });
    const b = await flaky.accounts.create({ provider: "anthropic", label: "B", key: SHAPED });
    flaky.ledger.recordPage(b.id, { balanceUsd: 12, spentUsd: null, period: null }, new Date(flaky.at().getTime() - 86_400_000));
    expect(await started(flaky, CONSOLE_PAGE)).toMatchObject({ code: "zero_unconfirmed", figures: 0 });
    expect(flaky.store.latestPaygReading(b.id, "page")).toMatchObject({ balanceUsd: 12 });
    expect(flaky.store.paygPageState(CONSOLE_PAGE.id)).toMatchObject({ code: "zero_unconfirmed" });
  });

  it("does not read a zero again where nothing above 0 was kept before, or a figure that is not 0", async () => {
    let calls = 0;
    const fresh = harness({ script: (r) => (calls++, runScript(r, visit(CONSOLE_PAGE.url, "Credit balance"), { code: "ok", balanceUsd: 0 })) });
    await fresh.accounts.create({ provider: "anthropic", label: "A", key: SHAPED });
    expect(await started(fresh, CONSOLE_PAGE)).toMatchObject({ code: "ok" });
    expect(calls).toBe(1);
    let more = 0;
    const nonzero = harness({ script: (r) => (more++, runScript(r, visit(CONSOLE_PAGE.url, "Credit balance"), { code: "ok", balanceUsd: 5 })) });
    const c = await nonzero.accounts.create({ provider: "anthropic", label: "C", key: SHAPED });
    nonzero.ledger.recordPage(c.id, { balanceUsd: 12, spentUsd: null, period: null }, new Date(nonzero.at().getTime() - 86_400_000));
    await started(nonzero, CONSOLE_PAGE);
    expect(more).toBe(1);
  });
});

describe("promotional credit on a console page (card D2 promo, plan 1b6edf34)", () => {
  const PROMO = { name: "API credit (Ultra)", remainingUsd: 200, ofUsd: 200, expiresAt: "2026-12-19" };
  const BILLING = "anthropic:console-billing";
  const answer = (promo: unknown) => ({ code: "ok", balanceUsd: 74.85, promo });

  it("is a fifth kind that only the Anthropic console billing page reads, with a schema of names, amounts and a day", () => {
    expect(allPages().filter((p) => p.reads.includes("promo")).map((p) => p.id)).toEqual([BILLING]);
    expect(CONSOLE.reads).toEqual(["balance", "promo"]);
    expect(pagePrompt(CONSOLE)).toContain("promo: its name, remainingUsd, ofUsd, and expiresAt");
    expect(pagePrompt(CONSOLE)).toContain("leave it out of balanceUsd");
    expect(pagePrompt(allPages().find((p) => p.id === "anthropic:console-cost")!)).not.toContain("promo");
    const schema = (PAGE_SCHEMA["properties"] as Record<string, { items?: { properties: Record<string, unknown>; additionalProperties: boolean } }>)["promo"]!;
    expect(Object.keys(schema.items!.properties).sort()).toEqual(["expiresAt", "name", "ofUsd", "remainingUsd"]);
    expect(schema.items!.additionalProperties).toBe(false);
  });

  it("keeps a credit's name, amounts and day, and drops what is not one (a key-shaped or address-shaped word drops the reading whole)", () => {
    const at = { at: new Date("2026-12-08T10:00:00Z"), zone: "America/New_York" };
    expect(readingFrom(answer([PROMO]), CONSOLE, at)).toMatchObject({ reading: { balanceUsd: 74.85, promo: [PROMO] } });
    expect(readingFrom(answer([{ name: "Credit", remainingUsd: 150.456, ofUsd: 200 }]), CONSOLE, at)).toMatchObject({ reading: { promo: [{ name: "Credit", remainingUsd: 150.46, ofUsd: 200, expiresAt: null }] } });
    // More left than there was, a negative, a missing amount, a day that is not one, and a name with odd marks: each is not kept.
    expect(readingFrom(answer([{ ...PROMO, remainingUsd: 300 }, { ...PROMO, remainingUsd: -1 }, { name: "x", ofUsd: 5 }, { ...PROMO, name: "<b>credit</b>" }]), CONSOLE, at)).toMatchObject({ reading: { code: "ok", promo: null, balanceUsd: 74.85 } });
    expect(readingFrom(answer([{ ...PROMO, expiresAt: "Dec 19" }]), CONSOLE, at)).toMatchObject({ reading: { promo: [{ expiresAt: null }] } });
    // A name that carries a key or an address drops the whole reading, never stored or quoted.
    expect(readingFrom(answer([{ ...PROMO, name: "sk-ant-api03-examplehijk" + "lmnopqrstuvwxyz0123456789" }]), CONSOLE, at)).toEqual({ why: "dropped" });
    expect(readingFrom(answer([{ ...PROMO, name: "someone@example.com" }]), CONSOLE, at)).toEqual({ why: "dropped" });
    // A page that does not read promo keeps none, and a promo alone is a figure.
    expect(readingFrom(answer([PROMO]), allPages().find((p) => p.id === "anthropic:console-cost")!, at)).toMatchObject({ reading: { promo: null } });
    expect(readingFrom({ code: "ok", promo: [PROMO] }, CONSOLE, at)).toMatchObject({ reading: { code: "ok", promo: [PROMO], balanceUsd: null } });
  });

  it("goes from the page to the account's reading and to the key card, beside the balance and never in it", async () => {
    const h = harness({ script: (r) => runScript(r, visit(CONSOLE.url, "Credit balance $74.85 API credit (Ultra) $200.00 of $200.00 remaining Expires Dec 19, 2026"), answer([PROMO])) });
    const a = await h.accounts.create({ provider: "anthropic", label: "Claude API", key: "MADEUP-xxxxo_key_0123456789.xyz" });
    const done = await ((await h.reader.readNow(BILLING)) as { started: Promise<{ code: string; figures: number }> }).started;
    expect(done).toMatchObject({ code: "ok", figures: 2 });
    expect(h.store.latestPaygReading(a.id, "page")).toMatchObject({ balanceUsd: 74.85, promo: [PROMO] });
    const ov = await h.service.overview();
    const item = ov.payg.find((p) => p.id === a.id)!;
    expect(item).toMatchObject({ balanceUsd: 74.85, promo: [PROMO] });
    // The top figure is the balance alone.
    expect(ov.top.prepaidUsd).toBe(74.85);
    // 11 days off: nothing to say yet.
    expect(ov.needsYou.filter((n) => n.kind === "promo_expiring")).toEqual([]);
    expect(keyCards(ov, (id) => id).read.flatMap((c) => c.lines).find((l) => l.id === a.id)!.promo).toBe("$200 promotional credit, expires Dec 19");
    // Nothing of a page's words but the figures reaches the events.
    expect(JSON.stringify(h.events)).not.toContain("Ultra");
  });

  it("keeps the last stated credit through the cost page's row, and clears it when the billing page states none", async () => {
    const h = harness();
    const a = await h.accounts.create({ provider: "anthropic", label: "Claude API", key: "MADEUP-xxxxo_key_0123456789.xyz" });
    const t = (min: number) => new Date(h.at().getTime() + min * 60_000);
    h.ledger.recordPage(a.id, { balanceUsd: 74.85, spentUsd: null, period: null, promo: [PROMO] }, t(0));
    // The cost page reads no promo: a row of its own, with the last stated list standing.
    h.ledger.recordPage(a.id, { balanceUsd: null, spentUsd: 0, period: "month" }, t(1));
    expect(h.store.latestPaygReading(a.id, "page")).toMatchObject({ spentUsd: 0, promo: [PROMO] });
    // The billing page, read again, states no credit: the list is cleared.
    h.ledger.recordPage(a.id, { balanceUsd: 74.85, spentUsd: null, period: null, promo: [] }, t(2));
    expect(h.store.latestPaygReading(a.id, "page")!.promo).toBeNull();
    expect((await h.service.overview()).payg.find((p) => p.id === a.id)!.promo).toBeUndefined();
  });

  it("tells him once, as information, when credit with something left expires within seven days", async () => {
    const h = harness();
    const a = await h.accounts.create({ provider: "anthropic", label: "Claude API", key: "MADEUP-xxxxo_key_0123456789.xyz" });
    let minute = 0;
    const save = (promo: unknown) => h.ledger.recordPage(a.id, { balanceUsd: 74.85, spentUsd: null, period: null, promo: promo as never }, new Date(h.at().getTime() + ++minute * 60_000));
    const items = async () => (await h.service.overview()).needsYou.filter((n) => n.kind === "promo_expiring");
    save([{ ...PROMO, expiresAt: "2026-12-12" }]);
    expect(await items()).toEqual([{ id: `promo_expiring:${a.id}:2026-12-12`, kind: "promo_expiring", severity: "info", text: "$200.00 of promotional credit on Claude API (API credit (Ultra)) expires in 4 days (2026-12-12), unused.", accountId: a.id, href: "https://platform.claude.com/settings/billing" }]);
    // Seven days is still inside; eight is not; used up, or past its day, says nothing.
    save([{ ...PROMO, expiresAt: "2026-12-15" }]);
    expect(await items()).toHaveLength(1);
    save([{ ...PROMO, expiresAt: "2026-12-16" }]);
    expect(await items()).toEqual([]);
    save([{ ...PROMO, remainingUsd: 0, expiresAt: "2026-12-12" }]);
    expect(await items()).toEqual([]);
    save([{ ...PROMO, expiresAt: "2026-12-01" }]);
    expect(await items()).toEqual([]);
    expect((await h.service.overview()).payg.find((p) => p.id === a.id)!.promo).toBeUndefined();
  });

  it("words a credit that is part used, and one with no day, and says nothing for none", () => {
    expect(promoWords([{ name: "x", remainingUsd: 150, ofUsd: 200, expiresAt: "2026-12-19" }])).toBe("$150 of $200 promotional credit, expires Dec 19");
    expect(promoWords([{ name: "x", remainingUsd: 12.5, ofUsd: 12.5, expiresAt: null }])).toBe("$12.50 promotional credit");
    expect(promoWords([PROMO, { name: "y", remainingUsd: 5, ofUsd: 5, expiresAt: "2027-01-02" }])).toBe("$200 promotional credit, expires Dec 19; $5 promotional credit, expires Jan 2");
    expect(promoWords(undefined)).toBe("");
    expect(promoWords([])).toBe("");
  });
});

describe("the scan and a model id (card keyscan-models, plan entry 17:48)", () => {
  const count = (code: string, text: string): number => (JSON.parse(vm.runInNewContext(code, { document: pageOf(text) }) as string) as { keyscan: number }).keyscan;
  // The ids on nous:usage's chart legend (plan 17:48), and the legend's truncated twin, a trailing hyphen included.
  const IDS = ["moonshotai/kimi-k3.1-pro", "google/gemini-3.8-flash", "deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-fl", "deepseek/deepseek-v4.1-", "anthropic/claude-opus-5.5", "google/gemini-4-neon", "openai/gpt-5-mini"];
  const NEGATIVES = [...IDS, `Usage by model\n${IDS.join("\n")}\nTotal $0.02`, `Models: ${IDS.join(", ")}.`];
  // Made-up keys of the shapes the branch must not let through: base64-ish with a slash, an sk- key with a slash, a provider/model shape that is not one.
  const POSITIVES = [
    "xY3k/9QzPmB2vLw8Rt5Yh7Nc4Dq", `key ${SHAPED}`, "sk-ant-api03-Zk2/Xq9wLmNb", "sk-abcdefgh/ijklmnop", "sk-proj-abcdefgh/ijklmnop",
    "acme/seccret-9f8e7d6c5b4a", "tgp/abcDef9Gh2Jk4Lm6Np8", "moonshotai/kimi-k3.1-pro9x",
    // Three parts, a version token of more than three digits, a run of more than eight digits, a consonant-only pair, mixed tokens of vowels and digits, version tokens in a word with no slash.
    "google/gemini-3/flash-4-exampled", "moonshotai/kimi-k12345-pro", "google/gemini-123456789012-xxxxh", "bcdfghjk/lmnpqrst-xvwz", "aE3o/iU4a-oE5u-Ai6e", "kimi-k3-audio-v4-beta-nova",
  ];

  it("does not count a provider/model word whose parts are words and short version tokens, nothing else", () => {
    for (const text of NEGATIVES) expect(count(KEYSCAN, text), text).toBe(0);
    for (const text of POSITIVES) expect(count(KEYSCAN, text), text).toBeGreaterThanOrEqual(1);
    // Every existing positive stays caught: the redactor-parity test above and these, in the same code.
    expect(scan(`one ${SHAPED}`)).toBe('{"keyscan":1}');
    // A model id beside a key counts the key alone.
    expect(count(KEYSCAN, `google/gemini-3.8-flash and ${SHAPED}`)).toBe(1);
    // A word that is not an id still counts where it did: an id with a digit-letter token (a size) is not a version token.
    expect(count(KEYSCAN, "meta/llama-3.3-70b-instruct")).toBeGreaterThanOrEqual(1);
  });

  it("is a synchronous code of the same length bound", () => {
    expect(KEYSCAN.length).toBeLessThan(1300);
    expect(KEYSCAN).not.toMatch(/async|await|setTimeout|Promise/);
  });

  it("catches each mutant of the new branch with these fixtures", () => {
    const ok = (code: string): boolean => NEGATIVES.every((t) => count(code, t) === 0) && POSITIVES.every((t) => count(code, t) >= 1);
    expect(ok(KEYSCAN)).toBe(true);
    const mutants: [string, string, string][] = [
      ["the branch removed", "||Q(w,1))return 0", ")return 0"],
      ["more than two parts allowed", 'u.split("/").length==2', 'u.split("/").length>=2'],
      ["no slash needed", '(m?u.split("/").length==2:p.length>1)', " p.length>0"],
      ["the version token's digits unbounded", "[A-Za-z]\\d{1,3}", "[A-Za-z]\\d+"],
      ["a version token of any alphanumerics", "[A-Za-z]\\d{1,3}", "[A-Za-z0-9]{1,4}"],
      ["a run of digits unbounded", "\\d{1,8}", "\\d+"],
      ["the vowel test dropped", "length/l.length>=.3", "length/l.length>=0"],
      ["the trailing hyphen not trimmed", 'v.replace(/[-_.]+$/,"")', "v"],
      ["version tokens allowed outside a slash word", "||m&&/^[A-Za-z]\\d{1,3}$/", "||/^[A-Za-z]\\d{1,3}$/"],
    ];
    for (const [name, from, to] of mutants) {
      expect(KEYSCAN, `${name}: the text to mutate is in the code`).toContain(from);
      const mutant = KEYSCAN.replace(from, to);
      expect(mutant, name).not.toBe(KEYSCAN);
      expect(ok(mutant), `mutant survives: ${name}`).toBe(false);
    }
  });
});

describe("Tinker's balance page (card w2-tinker)", () => {
  const TINKER = allPages().find((p) => p.id === "tinker:billing")!;
  // The page's own headings and words; every figure is made up.
  const CARDS = {
    balance: "Remaining credit balance\nCredit available to spend.\n$10.00\nAdd to balance",
    due: "Due this month\nUnpaid usage that will be billed at the end of the current month\n$0.00",
    reload: "Auto-reload settings\nAutomatically add credit when your balance falls below a threshold.\nEnable auto-reload",
    storage: "Checkpoint Storage Bytes\nFree\nCurrent\n100 GB\nPaid\nUnlimited\n$0.10 per GB-month\nAbout $0.15/month for the 1.5 GB you keep today",
  };
  const PAGE = ["Balance Payment methods History Credit grants Profile", CARDS.balance, CARDS.due, CARDS.reload, CARDS.storage].join("\n");
  const own = (text: string) => labelledFigures(text, TINKER.labelled!);

  async function read(text: string, answer: unknown, provider = "other:tinker") {
    const h = harness({ script: (request) => runScript(request, visit(TINKER.url, text), answer) });
    const account = await h.accounts.create({ provider, label: "Tinker", key: "MADEUP-tinker_key_555555.xyz" });
    const begun = await h.reader.readNow(TINKER.id);
    const done = await (begun as { started: Promise<{ code: string; figures: number }> }).started;
    await new Promise((settled) => setTimeout(settled, 0));
    return { h, account, done, row: h.store.latestPaygReading(account.id, "page") };
  }

  it("is one page, at the balance address, under the names the key may have been entered by", () => {
    expect(TINKER).toMatchObject({ kind: "console", url: "https://tinker.thinkingmachines.ai/billing/balance", reads: ["balance", "due"], label: "Tinker balance" });
    for (const id of ["tinker", "other:tinker", "other:Thinking Machines"]) expect(catalogIdOf(id), id).toBe("tinker");
    expect(checkSpecOf("other:tinker")).toBeNull();
    expect(providersFitting("MADEUP-tinker_key_555555.xyz").map((p) => p.id)).not.toContain("tinker");
    expect(balancePageOf("other:tinker")?.id).toBe("tinker:billing");
  });

  it("takes the balance and the amount due from under their own headings", () => {
    expect(own(PAGE)).toEqual({ figures: { balance: 10, due: 0 } });
    // The same words run together on one line, and larger figures.
    expect(own(PAGE.replace(/\n/g, " ").replace("$10.00", "$1,234.56").replace("$0.00", "$7.25"))).toEqual({ figures: { balance: 1234.56, due: 7.25 } });
  });

  it("never takes another card's price for a figure: where a card shows no amount, or two, the page states neither", () => {
    expect(own(PAGE.replace("$10.00\n", ""))).toEqual({ missing: ["Remaining credit balance"] });
    expect(own([CARDS.storage, CARDS.reload].join("\n"))).toEqual({ missing: ["Remaining credit balance", "Due this month"] });
    expect(own([CARDS.balance, "Due this month", CARDS.storage].join("\n"))).toEqual({ missing: ["Due this month"] });
    expect(own(PAGE.replace("$10.00", "$10.00\n$5.00"))).toEqual({ missing: ["Remaining credit balance"] });
  });

  it("keeps the page's figures for a key entered as another provider, whatever figures the model gave", async () => {
    const { h, account, done, row } = await read(PAGE, { code: "ok", balanceUsd: 0.1, dueUsd: 0.15 });
    expect(done).toMatchObject({ code: "ok", figures: 2 });
    expect(row).toMatchObject({ balanceUsd: 10, usageNote: "$0.00 due this month", ok: true });
    const overview = (await h.service.overview()) as unknown as { payg: { id: string; balanceUsd?: number; note?: string }[] };
    expect(overview.payg.find((p) => p.id === account.id)).toMatchObject({ balanceUsd: 10, note: "$0.00 due this month" });
  });

  it("keeps nothing where a heading is gone, and says which", async () => {
    const { h, done, row } = await read(PAGE.replace("Remaining credit balance", "Credit"), { code: "ok", balanceUsd: 10 });
    expect(done).toMatchObject({ code: "not_on_page", figures: 0 });
    expect(row).toBeFalsy();
    expect(h.events.map((e) => e.msg).join("\n")).toContain('not on the page: "Remaining credit balance"');
  });

  it("says the owner is signed out as the other account pages do, under the account's own name", async () => {
    const { h, account, done } = await read("Sign in to continue", { code: "signed_out" });
    expect(done).toMatchObject({ code: "signed_out" });
    const overview = (await h.service.overview()) as unknown as { payg: { id: string; channel: { reason?: string } }[] };
    expect(overview.payg.find((p) => p.id === account.id)?.channel.reason).toBe("signed_out");
  });
});
