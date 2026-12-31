/**
 * Payments card P1c, since 27 December 2026 the row's Refresh button: a page read shows what is happening. The page's own script (redact.js, payments-view.js, payments.js, joined as one
 * classic script) runs in jsdom against a stub daemon; the poll and give-up times are shortened in the joined text (the real ones are pinned in
 * payments-tiles.test.ts). No page is read, no daemon is called: fixtures only.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { buildOverview } from "../src/payments/overview.ts";
import type { SubscriptionView } from "../src/payments/service.ts";

const read = (file: string) => readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
const HTML = read("payments.html").replace(/<script[^>]*src=[^>]*><\/script>/g, "");
const flat = (text: string) => text.replace(/^import [^;]*;\n/gm, "").replace(/^export /gm, "");
const SCRIPT = (poll: number, giveUp: number) =>
  [flat(read("redact.js")), flat(read("payments-view.js")), "const figuresOf = figures, notesOf = notes;", flat(read("payments.js")).replace("const READ_POLL_MS = 5000;", `const READ_POLL_MS = ${poll};`).replace("const READ_GIVE_UP_MS = 3 * 60_000;", `const READ_GIVE_UP_MS = ${giveUp};`)].join("\n");

const NOW = new Date("2026-12-17T17:35:00Z");
const plus = { id: "np", provider: "nous", providerName: "Nous", plan: "Nous Plus", priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: null, surfaces: ["hermes"], note: "", allowance: { out: false, note: "" } } as unknown as SubscriptionView;
const TOTALS = { monthlyUsd: 20, priced: 1, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const overview = (credit?: { subscriptionUsd: number; at: string; spentPeriodUsd?: number | null }, pages: unknown = undefined) =>
  JSON.parse(JSON.stringify(buildOverview({ now: new Date(), accounts: [], subscriptions: [plus], planRefresh: { np: [{ how: "page", pageId: "nous:billing", pageLabel: "Nous billing", nextAt: null }] }, totals: TOTALS, unproven: [], allowance: {}, ...(credit ? { planCredit: { nous: { topupUsd: 4.25, spentPeriodUsd: null, ...credit } } } : {}), ...(pages ? { pages: pages as never } : {}) })));

const STARTED = { id: "np", how: "page", outcome: "started", page: "nous:billing", lastAt: "2026-12-17T10:20:00.000Z" };

let dom: JSDOM;
afterEach(() => dom?.window.close());

interface Stub {
  overview: () => unknown;
  pages: () => unknown;
  post: () => { status: number; body: unknown };
}
async function open(stub: Stub, poll = 20, giveUp = 400) {
  dom = new JSDOM(HTML, { url: "http://127.0.0.1:7700/ui/payments.html", pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  const dialog = window.document.getElementById("token-dialog") as HTMLDialogElement & { showModal: () => void; close: () => void };
  dialog.showModal = () => dialog.setAttribute("open", "");
  dialog.close = () => dialog.removeAttribute("open");
  const asked: string[] = [];
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string, init?: { method?: string }) => {
      const method = init?.method ?? "GET";
      asked.push(`${method} ${path}`);
      let answer: { status: number; body: unknown } = { status: 404, body: {} };
      if (method === "GET" && path === "/api/payments/overview") answer = { status: 200, body: stub.overview() };
      else if (method === "GET" && path === "/api/payments/pages") answer = { status: 200, body: { daily: false, pages: stub.pages() } };
      else if (method === "POST" && path === "/api/payments/subscriptions/np/refresh") answer = stub.post();
      else if (method === "GET" && path === "/api/payments/providers") answer = { status: 200, body: { providers: [] } };
      else if (method === "GET" && (path === "/api/payments/subscriptions")) answer = { status: 200, body: { subscriptions: [] } };
      else if (method === "GET" && path === "/api/payments/accounts") answer = { status: 200, body: { accounts: [] } };
      return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
    },
  });
  window.eval(SCRIPT(poll, giveUp));
  await sleep(window, 30);
  return { window, asked };
}
const sleep = (window: JSDOM["window"], ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
const tile = (window: JSDOM["window"]) => window.document.querySelector("#ov-plans .plan")!;

const state = (lastAt: string | null, code: string | null) => [{ id: "nous:billing", provider: "nous", providerName: "Nous", kind: "console", label: "Nous billing", reads: ["balance", "split"], applies: true, lastAt, code, held: false, heldWhy: null, nextReadNowAt: null }];

describe("Refresh on a page-read row, as the owner sees it", () => {
  it("is off and says what it is reading while it reads, polls without starting a read, then says the outcome and shows the credit", async () => {
    let lastAt: string | null = "2026-12-17T10:20:00.000Z";
    let code: string | null = "ok";
    let credit: { subscriptionUsd: number; at: string } | undefined = { subscriptionUsd: 19.60, at: "2026-12-17T10:20:00.000Z" };
    const { window, asked } = await open({ overview: () => overview(credit), pages: () => state(lastAt, code), post: () => ({ status: 202, body: STARTED }) });
    const button = () => tile(window).querySelector("button")!;
    expect(button().textContent).toBe("Refresh");
    expect(button().disabled).toBe(false);

    button().click();
    await sleep(window, 5);
    // At once: the button is off and names what it reads, since when, with the running clock.
    expect(button().disabled).toBe(true);
    expect(button().textContent).toMatch(/^Reading\u2026 \d:\d\d$/);
    await sleep(window, 60);
    expect(asked.filter((a) => a.startsWith("POST"))).toEqual(["POST /api/payments/subscriptions/np/refresh"]);
    expect(button().disabled).toBe(true);

    // The visit lands: its last time changes and the credit is read.
    lastAt = "2026-12-17T17:36:12.000Z";
    credit = { subscriptionUsd: 16.4, at: lastAt };
    await sleep(window, 120);
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe("Refresh");
    // It came in: the new figure says it, no other line does.
    expect(tile(window).querySelector(".refresh-said")).toBeNull();
    expect(window.document.querySelector("#ov-plans .plan .credit")!.textContent).toMatch(/^plan credit \$16\.40, read /);
    // The only POST was the press; everything else was a GET.
    expect(asked.filter((a) => a.startsWith("POST"))).toHaveLength(1);
    expect(asked.some((a) => a.startsWith("GET /api/payments/pages"))).toBe(true);
  });

  it("draws the monthly bar, its sub-line and the grey line, with the button beside them", async () => {
    const { window } = await open({ overview: () => overview({ subscriptionUsd: 23.10, spentPeriodUsd: 6.90, at: new Date().toISOString() }), pages: () => state("2026-12-17T10:20:00.000Z", "ok"), post: () => ({ status: 202, body: {} }) });
    const row = window.document.querySelector("#ov-plans .plan .win")!;
    expect(row.textContent).toContain("monthly");
    expect(row.textContent).toContain("23% used");
    expect(row.textContent).toContain("$23.10 of $30.00 left");
    expect(window.document.querySelector("#ov-plans .plan .why.monthly")!.textContent).toBe("hermes stops at $3.00 left; top-up credit $4.25, which onebrowser never spends");
    expect(window.document.querySelector("#ov-plans .plan .credit")).toBeNull();
    expect(tile(window).querySelector("button")!.textContent).toBe("Refresh");
  });

  it("says a failure with the overview's own fix", async () => {
    let lastAt: string | null = "2026-12-17T10:20:00.000Z";
    let code: string | null = "ok";
    const stateNow = () => state(lastAt, code).map((s) => ({ ...s, url: undefined }));
    const { window } = await open({
      overview: () => overview(undefined, { states: stateNow().map((s) => ({ ...s, url: "https://portal.nousresearch.com/billing" })), latest: {}, thirtyDays: {} }),
      pages: stateNow,
      post: () => ({ status: 202, body: STARTED }),
    });
    tile(window).querySelector("button")!.click();
    await sleep(window, 30);
    lastAt = "2026-12-17T17:36:12.000Z";
    code = "not_opened";
    await sleep(window, 120);
    const text = tile(window).querySelector(".refresh-said")!.textContent!;
    expect(text).toMatch(/Could not read at \d\d:\d\d:\d\d: the page did not open\./);
    expect(text).toContain("allow portal.nousresearch.com in the Claude extension's site permissions");
  });

  it("says so when three minutes pass with no result", async () => {
    const { window } = await open({ overview: () => overview(), pages: () => state("2026-12-17T10:20:00.000Z", "ok"), post: () => ({ status: 202, body: STARTED }) }, 20, 150);
    tile(window).querySelector("button")!.click();
    await sleep(window, 60);
    expect(tile(window).querySelector("button")!.disabled).toBe(true);
    await sleep(window, 250);
    expect(tile(window).querySelector("button")!.disabled).toBe(false);
    expect(tile(window).querySelector(".refresh-said")!.textContent).toBe("No result yet; the row will update when it lands");
  });

  it("keeps the route's own words for a refusal, and no poll starts", async () => {
    const { window, asked } = await open({ overview: () => overview(), pages: () => state("2026-12-17T10:20:00.000Z", "ok"), post: () => ({ status: 429, body: { error: "paced", message: "this page was read less than an hour ago; try again later" } }) });
    const looks = () => asked.filter((a) => a === "GET /api/payments/pages").length;
    const loaded = looks();
    tile(window).querySelector("button")!.click();
    await sleep(window, 80);
    expect(tile(window).querySelector("button")!.disabled).toBe(false);
    expect(tile(window).querySelector(".refresh-said")!.textContent).toBe("This page was read less than an hour ago; try again later");
    expect(looks()).toBe(loaded);
  });
});
