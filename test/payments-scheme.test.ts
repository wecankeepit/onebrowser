/**
 * Payments card P4 (proposals/payments-profile.md section 12): the fallback order the owner sets for bloomwinnow on the Payments page. Fixtures only: no
 * provider is called, every key is made up, the page runs in jsdom against a stub daemon.
 */
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { registerPaymentsRoutes } from "../src/api/payments.ts";
import { paymentsSchema } from "../src/config/schema.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { builtInPlanOrder } from "../src/payments/scheme.ts";
import { Payments } from "../src/payments/service.ts";
import { Spend } from "../src/payments/spend.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { Store } from "../src/store/index.ts";
import { moved, monthWords, schemeBody, schemeTag, tightestWords } from "../src/ui/payments-view.js";
import { refusingStrangers } from "./payments-fakes.ts";

const NOW = Date.parse("2026-12-20T17:00:00.000Z");

async function rig(opts: { spend?: boolean } = {}) {
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  const events: { type: string; msg: string }[] = [];
  let n = 0;
  const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-${++n}`, onKey: () => {} });
  const subscriptions = new PaygSubscriptions({ store, now: () => new Date(NOW) });
  const spend = new Spend({ store, config: () => paymentsSchema.parse({ spend: opts.spend ?? false }), record: (e) => events.push(e), now: () => NOW });
  const service = new Payments({
    accounts,
    keys,
    secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
    subscriptions,
    config: () => null,
    readings: () => ({}),
    ledger: new PaygReadings(store),
    spend,
    store,
    fetch: refusingStrangers(async () => ({ status: 200, json: async () => ({}) })),
    record: (e) => events.push(e),
    now: () => NOW,
  });
  const plan = (name: string, provider: string) => subscriptions.create({ provider, plan: name, priceUsd: 20, interval: "month", surfaces: [] });
  const key = (label: string, shared: boolean, tail: string) => accounts.create({ provider: "openrouter", label, key: `MADEUP-p4_key_${tail}_0123456789`, shared });
  const server = Fastify();
  registerPaymentsRoutes(server, { accounts, view: service, subscriptions }, async () => true);
  return { store, service, spend, events, plan, key, server, accounts };
}
const post = (t: Awaited<ReturnType<typeof rig>>, body: unknown) => t.server.inject({ method: "POST", url: "/api/payments/scheme", payload: body as object });

describe("the saved order and what refuses it", () => {
  it("refuses, in plain words, each way the scheme can be wrong, and keeps nothing", async () => {
    const t = await rig();
    const a = t.plan("ChatGPT Plus", "openai");
    const b = t.plan("Nous Plus", "nous");
    const shared = await t.key("Shared", true, "a");
    const hers = await t.key("Private", false, "b");
    const ok = { tiers: [{ kind: "sub", plans: [a.id, b.id] }, { kind: "paid", entry: shared.id, capPerMonthUsd: 12 }], crowdMax: 3 };
    const refused = async (body: unknown, code: string, words: RegExp) => {
      const r = await post(t, body);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ error: code });
      expect(r.json().message).toMatch(words);
    };
    await refused({ ...ok, tiers: [{ kind: "sub", plans: [a.id] }] }, "missing_plan", /left out of the order: every plan appears once/);
    await refused({ ...ok, tiers: [{ kind: "sub", plans: [a.id, a.id, b.id] }] }, "duplicate_plan", /listed twice/);
    await refused({ ...ok, tiers: [{ kind: "sub", plans: [a.id, b.id, "ghost"] }] }, "unknown_plan", /not one of your current plans/);
    await refused({ ...ok, tiers: [ok.tiers[0], { kind: "paid", entry: hers.id, capPerMonthUsd: 5 }] }, "not_shared", /Private is not shared with the cloud/);
    await refused({ ...ok, tiers: [ok.tiers[0], { kind: "paid", entry: "ghost", capPerMonthUsd: 5 }] }, "unknown_entry", /not one you hold/);
    await refused({ ...ok, tiers: [ok.tiers[0], ok.tiers[1], ok.tiers[1]] }, "duplicate_entry", /listed twice/);
    for (const cap of [0, -3, null, "9", Number.NaN]) await refused({ ...ok, tiers: [ok.tiers[0], { kind: "paid", entry: shared.id, capPerMonthUsd: cap }] }, "bad_cap", /month cap that is a number above 0/);
    for (const crowd of [0, 6, 2.5, "3", null]) await refused({ ...ok, crowdMax: crowd }, "bad_crowd_max", /whole number from 1 to 5/);
    await refused({ crowdMax: 3 }, "bad_scheme", /whole scheme/);
    await refused({ ...ok, tiers: [{ kind: "other" }] }, "bad_tier", /plan tier or a paid entry/);
    // Nothing was kept by any of them.
    expect(t.store.paymentsScheme()).toBeNull();
    expect(t.store.paygMonthCaps()).toEqual({});
    // And the good one is kept, with the crowd at either end.
    expect((await post(t, ok)).statusCode).toBe(200);
    expect((await post(t, { ...ok, crowdMax: 1 })).statusCode).toBe(200);
    expect((await post(t, { ...ok, crowdMax: 5 })).statusCode).toBe(200);
  });

  it("keeps the order and the caps on his Save, replaces them on the next, and says so in an event", async () => {
    const t = await rig();
    const a = t.plan("ChatGPT Plus", "openai");
    const b = t.plan("Nous Plus", "nous");
    const k1 = await t.key("One", true, "a");
    const k2 = await t.key("Two", true, "b");
    const first = await post(t, { tiers: [{ kind: "sub", plans: [b.id, a.id] }, { kind: "paid", entry: k1.id, capPerMonthUsd: 20 }, { kind: "paid", entry: k2.id, capPerMonthUsd: 7.5 }], crowdMax: 2 });
    expect(first.json()).toMatchObject({ set: true, setAt: new Date(NOW).toISOString(), crowdMax: 2, plans: [b.id, a.id], paid: [{ id: k1.id, capPerMonthUsd: 20 }, { id: k2.id, capPerMonthUsd: 7.5 }], offered: [] });
    expect(t.store.paygMonthCaps()).toEqual({ [k1.id]: 20, [k2.id]: 7.5 });
    await post(t, { tiers: [{ kind: "sub", plans: [a.id, b.id] }, { kind: "paid", entry: k2.id, capPerMonthUsd: 9 }], crowdMax: 4 });
    expect(t.store.paymentsScheme()).toEqual({ tiers: [{ kind: "sub", plans: [a.id, b.id] }, { kind: "paid", entry: k2.id }], crowdMax: 4, setAt: new Date(NOW).toISOString() });
    // The entry taken out has no cap any more; the one kept has the new one.
    expect(t.store.paygMonthCaps()).toEqual({ [k2.id]: 9 });
    const view = (await t.server.inject({ method: "GET", url: "/api/payments/scheme" })).json();
    expect(view).toMatchObject({ plans: [a.id, b.id], paid: [{ id: k2.id }], offered: [{ id: k1.id }] });
    expect(t.events.filter((e) => e.type === "payments.scheme_saved")).toHaveLength(2);
    expect(JSON.stringify(t.events)).not.toContain("MADEUP");
  });
});

describe("the profile", () => {
  it("has no scheme before his first Save, and the paired service's built-in order is only shown", async () => {
    const t = await rig();
    t.plan("Claude Ultra", "anthropic");
    t.plan("Google AI Pro", "google");
    t.plan("ChatGPT Plus", "openai");
    t.plan("Nous Plus", "nous");
    t.plan("OpenCode Go", "opencode");
    t.plan("Mystery", "other:x");
    const profile = await t.service.profile();
    expect(profile).not.toHaveProperty("scheme");
    expect(JSON.stringify(profile)).not.toContain("setBy");
    const view = (await t.server.inject({ method: "GET", url: "/api/payments/scheme" })).json();
    const names = new Map(t.service.subscriptions().map((s) => [s.id, s.plan]));
    expect(view).toMatchObject({ set: false, setAt: null, crowdMax: 3, paid: [] });
    expect(view.plans.map((id: string) => names.get(id))).toEqual(["ChatGPT Plus", "Nous Plus", "OpenCode Go", "Google AI Pro", "Claude Ultra", "Mystery"]);
    // Reading the page wrote nothing.
    expect(t.store.paymentsScheme()).toBeNull();
  });

  it("publishes the scheme after a Save, only for plans and shared entries that are still there", async () => {
    const t = await rig();
    const a = t.plan("ChatGPT Plus", "openai");
    const b = t.plan("Nous Plus", "nous");
    const k = await t.key("One", true, "a");
    await post(t, { tiers: [{ kind: "sub", plans: [b.id, a.id] }, { kind: "paid", entry: k.id, capPerMonthUsd: 10 }], crowdMax: 3 });
    const profile = await t.service.profile();
    expect(profile.scheme).toEqual({ tiers: [{ kind: "sub", plans: [b.id, a.id] }, { kind: "paid", entry: k.id }], crowdMax: 3, setAt: new Date(NOW).toISOString(), setBy: "operator" });
    // Un-shared since: the tier is no longer published (section 12), and the page puts it back on offer only when shared again.
    t.accounts.update(k.id, { shared: false });
    expect((await t.service.profile()).scheme).toMatchObject({ tiers: [{ kind: "sub", plans: [b.id, a.id] }] });
    // A plan the owner removed is dropped from the published order; the saved row is not rewritten.
    t.accounts.update(k.id, { shared: true });
    new PaygSubscriptions({ store: t.store }).remove(a.id);
    expect((await t.service.profile()).scheme).toMatchObject({ tiers: [{ kind: "sub", plans: [b.id] }, { kind: "paid", entry: k.id }] });
    expect(t.store.paymentsScheme()!.tiers[0]).toEqual({ kind: "sub", plans: [b.id, a.id] });
  });

  it("gives the month cap and the month's spend on each entry: null where unknown, never 0", async () => {
    const off = await rig({ spend: false });
    const k = await off.key("One", true, "a");
    const before = (await off.service.profile()).payg as { id: string; cap: Record<string, unknown> }[];
    expect(before.find((e) => e.id === k.id)!.cap).toEqual({ perDayUsd: null, spentTodayUsd: 0, perMonthUsd: null, spentMonthUsd: null });
    await post(off, { tiers: [{ kind: "paid", entry: k.id, capPerMonthUsd: 25 }], crowdMax: 3 });
    expect(((await off.service.profile()).payg as { id: string; cap: Record<string, unknown> }[]).find((e) => e.id === k.id)!.cap).toMatchObject({ perMonthUsd: 25, spentMonthUsd: null });
    expect(monthWords({ spentMonthUsd: null })).toBe("this month's spend is not known");

    // With bloomwinnow's reports read, the month is what it spent in New York's December, and nothing before the 1st.
    const on = await rig({ spend: true });
    const e = await on.key("One", true, "a");
    const put = (docId: string, day: string, usd: number) => on.store.addPaygSpend({ docId, at: `${day}T15:00:00.000Z`, day, accountId: e.id, provider: "openrouter", model: "m", inputTokens: 1, outputTokens: 1, costUsd: usd, costFrom: "provider", requestId: docId, step: "s" }, "2026-12-20T00:00:00.000Z");
    put("a", "2026-11-30", 50);
    put("b", "2026-12-02", 1.25);
    put("c", "2026-12-20", 0.5);
    const cap = (((await on.service.profile()).payg as { id: string; cap: Record<string, unknown> }[]).find((x) => x.id === e.id)!).cap;
    expect(cap).toMatchObject({ spentMonthUsd: 1.75, perMonthUsd: null, spentTodayUsd: 0.5 });
    // Reports read and none this month is a real zero.
    const quiet = await on.key("Quiet", true, "b");
    expect(((await on.service.profile()).payg as { id: string; cap: Record<string, unknown> }[]).find((x) => x.id === quiet.id)!.cap).toMatchObject({ spentMonthUsd: 0 });
  });
});

describe("the page's words", () => {
  it("tags the order, moves items, and builds what Save sends", () => {
    expect(schemeTag({ set: false, setAt: null })).toBe("not set by you \u00b7 the paired service's built-in order");
    expect(schemeTag({ set: true, setAt: new Date(NOW - 2 * 3_600_000).toISOString() }, NOW)).toBe("set by you 2 h ago");
    expect(moved(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moved(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
    expect(tightestWords({ allowance: { windows: [{ window: "weekly", usedPercent: 62.4 }, { window: "5h", usedPercent: 10 }] } })).toBe("tightest: weekly 62% used");
    expect(tightestWords(undefined)).toBe("allowance not read");
    expect(schemeBody(["a"], [{ id: "k", cap: "12.5" }, { id: "j", cap: " " }], "4")).toEqual({ tiers: [{ kind: "sub", plans: ["a"] }, { kind: "paid", entry: "k", capPerMonthUsd: 12.5 }, { kind: "paid", entry: "j", capPerMonthUsd: null }], crowdMax: 4 });
    expect(builtInPlanOrder([{ id: "1", plan: "Claude Ultra" }, { id: "2", plan: "chatgpt plus" }])).toEqual(["2", "1"]);
  });
});

const read = (file: string) => readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
const HTML = read("payments.html").replace(/<script[^>]*src=[^>]*><\/script>/g, "");
const flat = (text: string) => text.replace(/^import [^;]*;\n/gm, "").replace(/^export /gm, "");
const SCRIPT = [flat(read("redact.js")), flat(read("payments-view.js")), "const figuresOf = figures, notesOf = notes;", flat(read("payments.js"))].join("\n");

let dom: JSDOM;
afterEach(() => dom?.window.close());

describe("the page section, in jsdom against a stub daemon", () => {
  const plan = (id: string, name: string, provider: string, used?: number) => ({ id, provider, plan: name, priceUsd: 20, interval: "month", renews: null, meters: [], channel: { connected: false }, ...(used === undefined ? {} : { allowance: { at: "2026-12-20T16:00:00.000Z", source: "page", stale: false, extras: {}, windows: [{ window: "weekly", usedPercent: used, resetsAt: null }] } }) });
  const overview = { at: "2026-12-20T17:00:00.000Z", top: { connected: { n: 0, of: 2 }, headroom: { read: 0, of: 2 }, fallbackOrder: [], monthUsd: 0, plansUsd: 0, meteredUsd: 0, prepaidUsd: 0, shortestRunway: null, nextRenewal: null }, needsYou: [], plans: [plan("p1", "ChatGPT Plus", "openai", 62), plan("p2", "Nous Plus", "nous")], payg: [] };

  async function open(initial: Record<string, unknown>, saved: (body: Record<string, unknown>) => { status: number; body: unknown }) {
    dom = new JSDOM(HTML, { url: "http://127.0.0.1:7700/ui/payments.html", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    const dialog = window.document.getElementById("token-dialog") as HTMLDialogElement & { showModal: () => void; close: () => void };
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => dialog.removeAttribute("open");
    const posts: unknown[] = [];
    Object.defineProperty(window, "fetch", {
      configurable: true,
      value: async (path: string, init?: { method?: string; body?: string }) => {
        const method = init?.method ?? "GET";
        let answer: { status: number; body: unknown } = { status: 404, body: {} };
        if (method === "GET" && path === "/api/payments/overview") answer = { status: 200, body: overview };
        else if (method === "GET" && path === "/api/payments/scheme") answer = { status: 200, body: initial };
        else if (method === "POST" && path === "/api/payments/scheme") {
          const body = JSON.parse(init!.body!) as Record<string, unknown>;
          posts.push(body);
          answer = saved(body);
        } else if (method === "GET" && path === "/api/payments/providers") answer = { status: 200, body: { providers: [] } };
        else if (method === "GET" && path === "/api/payments/subscriptions") answer = { status: 200, body: { subscriptions: [] } };
        else if (method === "GET" && path === "/api/payments/accounts") answer = { status: 200, body: { accounts: [] } };
        else if (method === "GET" && path === "/api/payments/pages") answer = { status: 200, body: { daily: false, pages: [] } };
        return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
      },
    });
    window.eval(SCRIPT);
    await new Promise((resolve) => window.setTimeout(resolve, 40));
    return { window, posts };
  }
  const key = (id: string, label: string, over: Record<string, unknown> = {}) => ({ id, provider: "openrouter", label, usable: true, spentMonthUsd: 3.2, capPerMonthUsd: null, ...over });
  const builtIn = { set: false, setAt: null, crowdMax: 3, plans: ["p1", "p2"], paid: [], offered: [key("k1", "OR key"), key("k2", "Unread key", { spentMonthUsd: null })] };
  const names = (window: JSDOM["window"]) => [...window.document.querySelectorAll("#scheme-plans .sch-row .name")].map((n) => n.textContent);
  const wait = (window: JSDOM["window"], ms = 40) => new Promise((resolve) => window.setTimeout(resolve, ms));

  it("shows the built-in order tagged 'not set by you', reorders, adds a key with a cap, and saves exactly that", async () => {
    const { window, posts } = await open(builtIn, () => ({ status: 200, body: { set: true, setAt: "2026-12-20T17:00:30.000Z", crowdMax: 5, plans: ["p2", "p1"], paid: [key("k1", "OR key", { capPerMonthUsd: 12 })], offered: [builtIn.offered[1]] } }));
    const doc = window.document;
    expect(doc.getElementById("scheme")!.hidden).toBe(false);
    expect(doc.getElementById("scheme-tag")!.textContent).toBe("not set by you \u00b7 the paired service's built-in order");
    expect(names(window)).toEqual(["ChatGPT Plus", "Nous Plus"]);
    expect(doc.querySelector("#scheme-plans .sch-row .words")!.textContent).toBe("tightest: weekly 62% used");
    expect(doc.getElementById("scheme")!.textContent).toContain("Nothing is sent to the paired service until you save.");
    expect(doc.getElementById("scheme-paid-empty")!.hidden).toBe(false);
    // Up and down: the first has no up; moving the second up swaps them.
    const buttons = () => [...doc.querySelectorAll<HTMLButtonElement>("#scheme-plans .sch-row")].map((r) => [...r.querySelectorAll("button")]);
    expect(buttons()[0]![0]!.disabled).toBe(true);
    buttons()[1]![0]!.click();
    expect(names(window)).toEqual(["Nous Plus", "ChatGPT Plus"]);
    // A shared key is added with a cap, and its month spend is said (and an unread one says it is not known).
    (doc.getElementById("scheme-add") as HTMLSelectElement).value = "k1";
    doc.getElementById("scheme-add-go")!.click();
    const paid = doc.querySelector("#scheme-paid .sch-row")!;
    expect(paid.querySelector(".words")!.textContent).toBe("$3.20 spent this month");
    const cap = paid.querySelector("input.cap") as HTMLInputElement;
    cap.value = "12";
    cap.dispatchEvent(new window.Event("input"));
    expect([...(doc.getElementById("scheme-add") as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["Unread key"]);
    const crowd = doc.getElementById("scheme-crowd") as HTMLSelectElement;
    crowd.value = "5";
    crowd.dispatchEvent(new window.Event("change"));
    // Nothing has been sent yet.
    expect(posts).toEqual([]);
    doc.getElementById("scheme-save")!.click();
    await wait(window);
    expect(posts).toEqual([{ tiers: [{ kind: "sub", plans: ["p2", "p1"] }, { kind: "paid", entry: "k1", capPerMonthUsd: 12 }], crowdMax: 5 }]);
    expect(doc.getElementById("scheme-tag")!.textContent).toMatch(/^set by you /);
    expect(doc.getElementById("scheme-note")!.textContent).toMatch(/^Saved\./);
    expect(names(window)).toEqual(["Nous Plus", "ChatGPT Plus"]);
  });

  it("keeps an edit he has not saved when the page reloads its lists, and takes the daemon's answer once he has saved", async () => {
    const { window } = await open(builtIn, () => ({ status: 200, body: builtIn }));
    const doc = window.document;
    doc.querySelectorAll<HTMLButtonElement>("#scheme-plans .sch-row")[1]!.querySelectorAll("button")[0]!.click();
    expect(names(window)).toEqual(["Nous Plus", "ChatGPT Plus"]);
    await window.eval("load()");
    await wait(window);
    expect(names(window)).toEqual(["Nous Plus", "ChatGPT Plus"]);
    doc.getElementById("scheme-save")!.click();
    await wait(window);
    await window.eval("load()");
    await wait(window);
    expect(names(window)).toEqual(["ChatGPT Plus", "Nous Plus"]);
  });

  it("removes a key from the order, says an unknown spend is not known, and shows the refusal in the daemon's words", async () => {
    const saved = { ...builtIn, set: true, setAt: new Date(Date.now() - 3_600_000).toISOString(), plans: ["p1", "p2"], paid: [key("k2", "Unread key", { spentMonthUsd: null, capPerMonthUsd: 4 })], offered: [builtIn.offered[0]] };
    const { window, posts } = await open(saved, () => ({ status: 400, body: { error: "bad_cap", message: "Unread key: give a month cap that is a number above 0" } }));
    const doc = window.document;
    expect(doc.getElementById("scheme-tag")!.textContent).toBe("set by you 1 h ago");
    expect(doc.querySelector("#scheme-paid .sch-row .words")!.textContent).toBe("this month's spend is not known");
    expect((doc.querySelector("#scheme-paid input.cap") as HTMLInputElement).value).toBe("4");
    // A refusal: said as the daemon worded it, and the edit stays.
    const cap = doc.querySelector("#scheme-paid input.cap") as HTMLInputElement;
    cap.value = "";
    cap.dispatchEvent(new window.Event("input"));
    doc.getElementById("scheme-save")!.click();
    await wait(window);
    expect(posts).toEqual([{ tiers: [{ kind: "sub", plans: ["p1", "p2"] }, { kind: "paid", entry: "k2", capPerMonthUsd: null }], crowdMax: 3 }]);
    expect(doc.getElementById("scheme-note")!.textContent).toBe("Unread key: give a month cap that is a number above 0");
    expect(doc.getElementById("scheme-note")!.dataset.tone).toBe("bad");
    // Remove: the key goes back on offer.
    [...doc.querySelectorAll<HTMLButtonElement>("#scheme-paid .sch-row button.danger")][0]!.click();
    expect(doc.querySelectorAll("#scheme-paid .sch-row")).toHaveLength(0);
    expect([...(doc.getElementById("scheme-add") as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["OR key", "Unread key"]);
  });
});
