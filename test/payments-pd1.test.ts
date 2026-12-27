/**
 * Card PD1 (the manager's order of 23 December 2026, after the owner looked at the API keys section): every figure says how old it is, opening the page brings
 * the old ones up to date through the routes that already exist, the sealed line shows only a problem, and the runway does not hide a jump. The words of each state
 * are asserted whole. Fixtures and fakes only: no provider is called and every key is made up.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { buildOverview, type Overview, type OverviewInput } from "../src/payments/overview.ts";
import { consolePagesReading } from "../src/payments/providers.ts";
import { isJump, PaygReadings } from "../src/payments/readings.ts";
import type { AccountView, ReadingView } from "../src/payments/service.ts";
import { Store } from "../src/store/index.ts";
import { createRefresher, jumpWords, keyCards, noRefreshWords, readAtWords, refreshPlan, sealedDetail, sealedProblem } from "../src/ui/payments-view.js";

const NOW = new Date(2026, 11, 23, 14, 30, 0);
const T = NOW.getTime();
const minAgo = (m: number): string => new Date(T - m * 60_000).toISOString();
const hAgo = (h: number): string => minAgo(h * 60);

function account(over: Partial<AccountView> & { id: string; provider: string }): AccountView {
  return {
    label: over.id, fingerprint: "deadbeef", shared: true, capPerDayUsd: null, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
    verifiedAt: minAgo(5), verifiedOk: true, verifiedCode: null, creditLeftUsd: null, kind: "inference", source: "keychain", usable: true,
    spentTodayUsd: 0, enteredAs: null, reading: null, balanceUsd: null, spentThisMonthUsd: null, dailySpendUsd: null, runwayDays: null, lastDayUsd: null,
    sealed: { state: "sealed", at: hAgo(30), word: null }, ...over,
  } as AccountView;
}
const reading = (over: Partial<ReadingView> = {}): ReadingView => ({ at: minAgo(5), ok: true, code: null, balanceUsd: 10, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null, source: "api", ...over });
/** A page-read figure as the service gives it: the reading, and the pages the card's figure is read from, each with when it was last seen on it. */
const pageReading = (provider: string, checked: string, over: Partial<ReadingView> = {}, figure: "balance" | "spent" = "balance"): ReadingView =>
  reading({ source: "page", at: checked, checkedAt: checked, pages: [{ pageId: consolePagesReading(provider, figure)[0]!.id, figure, checkedAt: checked }], ...over });
const TOTALS = { monthlyUsd: 0, priced: 0, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const GATE = { blocked: null as string | null, listed: () => true };
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({ now: NOW, accounts: [], subscriptions: [], totals: TOTALS, unproven: [], allowance: {}, refresh: GATE, ...over });
const page = (id: string, over: Record<string, unknown> = {}) => ({ id, provider: id.split(":")[0]!, kind: "console" as const, label: id, applies: true, code: "ok", held: false, ...over });
const nameOf = (id: string): string => ({ moonshot: "Moonshot", deepseek: "DeepSeek", fireworks: "Fireworks", openai: "OpenAI", mistral: "Mistral" })[id] ?? id;
const item = (ov: Overview, id: string) => ov.payg.find((p) => p.id === id)!;
const line = (ov: Overview, id: string) => keyCards(ov, nameOf, T).read.concat(keyCards(ov, nameOf, T).need, keyCards(ov, nameOf, T).rest).flatMap((c) => c.lines).find((l) => l.id === id)!;

describe("how old a figure is (card PD1, point 2)", () => {
  it("says nothing within an hour, then 'read at 5:31 am' the same day and 'read 15 Dec' before", () => {
    expect(readAtWords(minAgo(59), T)).toBe("");
    expect(readAtWords(minAgo(60), T)).toBe("");
    expect(readAtWords(new Date(2026, 11, 23, 5, 31).toISOString(), T)).toBe("read at 5:31 am");
    expect(readAtWords(new Date(2026, 11, 23, 12, 5).toISOString(), T)).toBe("read at 12:05 pm");
    expect(readAtWords(new Date(2026, 11, 23, 0, 7).toISOString(), T)).toBe("read at 12:07 am");
    expect(readAtWords(new Date(2026, 11, 15, 17, 3).toISOString(), T)).toBe("read 15 Dec");
    expect(readAtWords(new Date(2026, 11, 22, 23, 50).toISOString(), T)).toBe("read 22 Dec");
    expect(readAtWords("", T)).toBe("");
    expect(readAtWords(undefined, T)).toBe("");
    expect(readAtWords("not a time", T)).toBe("");
  });

  it("is from the time it was last checked, not when the value last changed: the ledger remembers an unchanged check", () => {
    const store = new Store(":memory:");
    const ledger = new PaygReadings(store);
    const ok = { ok: true, code: null, balanceUsd: 3.5, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null } as const;
    // Moonshot's row says 04:12Z; it was checked at 19:04Z and had not changed.
    expect(ledger.record("moon", ok, new Date("2026-12-23T04:12:00Z"))).toBe(true);
    expect(ledger.checkedAt("moon")).toBe("2026-12-23T04:12:00.000Z");
    expect(ledger.record("moon", ok, new Date("2026-12-23T19:04:00Z"))).toBe(false);
    expect(ledger.latest("moon")!.at).toBe("2026-12-23T04:12:00.000Z");
    expect(ledger.checkedAt("moon")).toBe("2026-12-23T19:04:00.000Z");
    // A page's read is remembered the same way, and a key's read does not move a page's.
    ledger.recordPage("pg", { balanceUsd: 9, spentUsd: null, period: null }, new Date("2026-12-23T10:00:00Z"), "mistral:billing");
    expect(ledger.recordPage("pg", { balanceUsd: 9, spentUsd: null, period: null }, new Date("2026-12-23T11:00:00Z"), "mistral:billing")).toBe(false);
    expect(ledger.checkedAt("pg", "mistral")).toBe("2026-12-23T11:00:00.000Z");
    expect(ledger.checkedAt("nobody")).toBeNull();
  });

  it("reaches the overview and the card: an old figure carries its age, a fresh one none, and the details give the full time", () => {
    const checked = new Date(2026, 11, 23, 5, 31).toISOString();
    const ov = buildOverview(input({
      accounts: [
        account({ id: "old", provider: "moonshot", balanceUsd: 4, reading: reading({ at: new Date(2026, 11, 23, 4, 12).toISOString(), checkedAt: checked, balanceUsd: 4 }) }),
        account({ id: "new", provider: "deepseek", balanceUsd: 7, reading: reading({ at: minAgo(30), checkedAt: minAgo(3), balanceUsd: 7 }) }),
      ],
    }));
    expect(item(ov, "old").checkedAt).toBe(checked);
    expect(line(ov, "old")).toMatchObject({ status: "$4.00", age: "read at 5:31 am" });
    expect(line(ov, "old").details).toContain("last checked 5:31 am");
    expect(line(ov, "new")).toMatchObject({ status: "$7.00", age: "" });
    // An older fixture with no `checkedAt` says the row's time.
    const bare = buildOverview(input({ accounts: [account({ id: "x", provider: "moonshot", reading: reading({ at: hAgo(5) }) })] }));
    expect(item(bare, "x").checkedAt).toBe(hAgo(5));
    // A key with no reading has no age at all.
    expect(item(buildOverview(input({ accounts: [account({ id: "none", provider: "moonshot" })] })), "none")).not.toHaveProperty("checkedAt");
  });
});

describe("what can be refreshed from here, and why not (card PD1, points 1 and 2)", () => {
  const fromPage = (provider: string, over: Partial<ReadingView> = {}) => pageReading(provider, hAgo(5), over);

  it("a key-read figure is refreshed by a check, a page-read one by its page's read", () => {
    const ov = buildOverview(input({
      accounts: [account({ id: "k", provider: "moonshot", reading: reading() }), account({ id: "p", provider: "mistral", reading: fromPage("mistral") })],
      pages: { states: [page("mistral:billing")], latest: {}, thirtyDays: {} },
    }));
    expect(item(ov, "k").refresh).toEqual({ how: "check" });
    expect(item(ov, "p").refresh).toEqual({ how: "page", pages: [{ pageId: "mistral:billing", checkedAt: hAgo(5) }] });
    expect(item(ov, "k")).not.toHaveProperty("noRefresh");
  });

  it("says why not, by code and in words: signed out, held, no permission, not listed, another holder, no key here", () => {
    const states = [page("mistral:billing", { code: "signed_out" }), page("fireworks:billing", { held: true }), page("openai:platform-billing", { code: "not_opened" })];
    const accounts = [
      account({ id: "signed", provider: "mistral", reading: fromPage("mistral") }),
      account({ id: "held", provider: "fireworks", reading: fromPage("fireworks") }),
      account({ id: "shut", provider: "openai", reading: fromPage("openai") }),
      account({ id: "nokey", provider: "moonshot", noKey: true, reading: reading({ at: hAgo(5), checkedAt: hAgo(5) }) }),
    ];
    const ov = buildOverview(input({ accounts, pages: { states, latest: {}, thirtyDays: {} } }));
    expect(["signed", "held", "shut", "nokey"].map((id) => item(ov, id).noRefresh)).toEqual(["signed_out", "held", "permission", "no_key"]);
    for (const id of ["signed", "held", "shut", "nokey"]) expect(item(ov, id)).not.toHaveProperty("refresh");
    // The words, each whole; a figure over an hour old carries them.
    expect(line(ov, "signed").why).toBe("Mistral is signed out in Chrome: sign in there to update");
    expect(line(ov, "held").why).toBe("Fireworks's page is on hold, so this is not updating");
    expect(line(ov, "shut").why).toBe("OpenAI's page needs permission in the Claude extension: allow it there to update");
    expect(line(ov, "nokey").why).toBe("this machine has no key for Moonshot; the machine that has it keeps this current");
    expect(noRefreshWords("elsewhere", "Mistral")).toBe("another machine reads Mistral now, so it is kept current there");
    expect(noRefreshWords("not_listed", "Mistral")).toBe("this machine is set not to read Mistral's page");
    expect(noRefreshWords("no_page", "Mistral")).toBe("onebrowser has no page to update Mistral's figure from");
    expect(noRefreshWords("nothing", "Mistral")).toBe("");
  });

  it("another holder of job-payments: nothing is refreshed here, key or page; and a page the list leaves out is not read", () => {
    const states = [page("mistral:billing")];
    const accounts = [account({ id: "k", provider: "moonshot", reading: reading() }), account({ id: "p", provider: "mistral", reading: fromPage("mistral") })];
    const away = buildOverview(input({ accounts, pages: { states, latest: {}, thirtyDays: {} }, refresh: { blocked: "job-payments is held on linuxbox", listed: () => true } }));
    expect([item(away, "k").noRefresh, item(away, "p").noRefresh]).toEqual(["elsewhere", "elsewhere"]);
    expect(refreshPlan(away, { now: T + 7 * 3_600_000 })).toEqual({ checks: [], pages: [] });
    const unlisted = buildOverview(input({ accounts, pages: { states, latest: {}, thirtyDays: {} }, refresh: { blocked: null, listed: (id: string) => id !== "mistral:billing" } }));
    expect(item(unlisted, "p").noRefresh).toBe("not_listed");
    expect(item(unlisted, "k").refresh).toEqual({ how: "check" });
    // Nothing says a figure can be refreshed when the overview was built without the gate.
    const bare = buildOverview({ ...input({ accounts }), refresh: undefined });
    expect(item(bare, "k")).not.toHaveProperty("refresh");
    expect(item(bare, "k")).not.toHaveProperty("noRefresh");
  });

  it("says a held page by why it is held: a key on the page, a challenge, and only otherwise a plain hold", () => {
    const held = (code: string) => buildOverview(input({ accounts: [account({ id: "p", provider: "mistral", reading: fromPage("mistral") })], pages: { states: [page("mistral:billing", { held: true, code })], latest: {}, thirtyDays: {} } }));
    expect(line(held("key_on_page"), "p").why).toBe("Mistral's page showed a key, so onebrowser stopped reading it");
    expect(line(held("challenge"), "p").why).toBe("Mistral's page showed a check, so onebrowser stopped reading it until you have looked");
    expect(line(held("unreadable"), "p").why).toBe("Mistral's page is on hold, so this is not updating");
    expect(["key_on_page", "challenge", "unreadable"].map((c) => item(held(c), "p").noRefresh)).toEqual(["key_on_page", "challenge", "held"]);
    expect(JSON.stringify(["key_on_page", "challenge", "unreadable"].map((c) => line(held(c), "p").why))).not.toContain("failures");
  });

  it("a page that redirected is signed out too; the daemon's own key is never said to have a sealed problem", () => {
    const ov = buildOverview(input({
      accounts: [
        account({ id: "p", provider: "mistral", reading: fromPage("mistral") }),
        account({ id: "env", provider: "moonshot", source: "env", reading: reading(), sealed: { state: "waiting", at: null, word: null } }),
      ],
      pages: { states: [page("mistral:billing", { code: "redirected" })], latest: {}, thirtyDays: {} },
    }));
    expect(item(ov, "p").noRefresh).toBe("signed_out");
    expect(line(ov, "env").sealed).toBe("");
  });

  it("the why is said only once the figure is over an hour old", () => {
    const accounts = [account({ id: "p", provider: "mistral", reading: pageReading("mistral", minAgo(20)) })];
    const ov = buildOverview(input({ accounts, pages: { states: [page("mistral:billing", { code: "signed_out" })], latest: {}, thirtyDays: {} } }));
    expect(item(ov, "p").noRefresh).toBe("signed_out");
    expect(line(ov, "p")).toMatchObject({ age: "", why: "" });
  });
});

describe("opening the page refreshes what is old (card PD1, point 1)", () => {
  const states = [page("mistral:billing"), page("fireworks:billing")];
  const make = (accounts: AccountView[], gate = GATE) => buildOverview(input({ accounts, pages: { states, latest: {}, thirtyDays: {} }, refresh: gate }));
  const accounts = () => [
    account({ id: "k-old", provider: "moonshot", reading: reading({ at: hAgo(3), checkedAt: minAgo(11) }) }),
    account({ id: "k-new", provider: "deepseek", reading: reading({ at: hAgo(3), checkedAt: minAgo(9) }) }),
    account({ id: "p-old", provider: "mistral", reading: pageReading("mistral", minAgo(61)) }),
    account({ id: "p-new", provider: "fireworks", reading: pageReading("fireworks", minAgo(59)) }),
  ];

  it("plans a check for a key figure over ten minutes old and a page read for one over an hour old, never a younger one", () => {
    expect(refreshPlan(make(accounts()), { now: T })).toEqual({ checks: ["k-old"], pages: ["mistral:billing"] });
    expect(refreshPlan(make(accounts()), { now: T + 2 * 60_000 })).toEqual({ checks: ["k-old", "k-new"], pages: ["mistral:billing", "fireworks:billing"] });
    // Two keys that read one page make one read of it.
    const two = [...accounts(), account({ id: "p-old-2", provider: "mistral", reading: pageReading("mistral", minAgo(90)) })];
    expect(refreshPlan(make(two), { now: T }).pages).toEqual(["mistral:billing"]);
  });

  it("plans nothing while the page is hidden, for a held, signed-out or other-holder figure, or for one tried within its own interval", () => {
    expect(refreshPlan(make(accounts()), { now: T, visible: false })).toEqual({ checks: [], pages: [] });
    const stuck = make(accounts(), { blocked: "elsewhere", listed: () => true });
    expect(refreshPlan(stuck, { now: T })).toEqual({ checks: [], pages: [] });
    const heldOv = buildOverview(input({ accounts: accounts(), pages: { states: [page("mistral:billing", { held: true }), page("fireworks:billing", { code: "signed_out" })], latest: {}, thirtyDays: {} } }));
    expect(refreshPlan(heldOv, { now: T })).toEqual({ checks: ["k-old"], pages: [] });
    const attempted = new Map([["check:k-old", T - 5 * 60_000], ["page:mistral:billing", T - 30 * 60_000]]);
    expect(refreshPlan(make(accounts()), { now: T, attempted })).toEqual({ checks: [], pages: [] });
    expect(refreshPlan(make(accounts()), { now: T + 6 * 60_000, attempted }).checks).toEqual(["k-old", "k-new"]);
    expect(refreshPlan(make(accounts()), { now: T + 31 * 60_000, attempted }).pages).toEqual(["mistral:billing", "fireworks:billing"]);
  });

  it("asks one after the other, checks first, and says 'reading now' for exactly the keys being read", async () => {
    const log: string[] = [];
    const seen: string[][] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ov = make(accounts());
    const refresher = createRefresher({
      now: () => T,
      check: async (id: string) => void log.push(`check ${id}`),
      readPage: async (id: string) => {
        log.push(`start ${id}`);
        await gate;
        log.push(`end ${id}`);
      },
      onChange: () => seen.push([...refresher.busy()]),
    });
    const run = refresher.run(ov);
    await new Promise((r) => setTimeout(r, 5));
    expect(log).toEqual(["check k-old", "start mistral:billing"]);
    expect([...refresher.busy()]).toEqual(["p-old"]);
    expect(refresher.running).toBe(true);
    release();
    await run;
    expect(log).toEqual(["check k-old", "start mistral:billing", "end mistral:billing"]);
    expect([...refresher.busy()]).toEqual([]);
    expect(refresher.running).toBe(false);
    expect(seen).toContainEqual(["k-old"]);
  });

  it("two calls while one runs make one run; a second run later asks for nothing already tried", async () => {
    let asked = 0;
    let done = 0;
    const ov = make(accounts());
    const refresher = createRefresher({ now: () => T, check: async () => void asked++, readPage: async () => void asked++, onDone: () => void done++ });
    const a = refresher.run(ov);
    const b = refresher.run(ov);
    expect(b).toBe(a);
    await a;
    expect(asked).toBe(2);
    expect(done).toBe(1);
    await refresher.run(ov);
    expect(asked).toBe(2);
    expect(done).toBe(1);
  });

  it("a draw that finds nothing old schedules nothing and does not call onChange: the page draws from it and would otherwise ask without end", async () => {
    let changes = 0;
    const fresh = make([account({ id: "k", provider: "moonshot", reading: reading({ checkedAt: minAgo(2) }) })]);
    const refresher = createRefresher({ now: () => T, check: async () => undefined, readPage: async () => undefined, onChange: () => void changes++ });
    await refresher.run(fresh);
    await refresher.run(fresh);
    expect(changes).toBe(0);
    expect(refresher.running).toBe(false);
    // A draw caused by the run's own first step joins that run, and the run ends with one more draw that finds it done.
    const ov = make(accounts());
    const calls: string[] = [];
    const again: ReturnType<typeof createRefresher> = createRefresher({ now: () => T, check: async (id: string) => void calls.push(id), readPage: async (id: string) => void calls.push(id), onChange: () => void again.run(ov) });
    await again.run(ov);
    await new Promise((r) => setTimeout(r, 5));
    expect(calls).toEqual(["k-old", "mistral:billing"]);
  });

  it("stops between checks when the tab is hidden: the second old key is left for the next opening", async () => {
    const calls: string[] = [];
    let visible = true;
    const ov = make([account({ id: "a", provider: "moonshot", reading: reading({ checkedAt: hAgo(1) }) }), account({ id: "b", provider: "deepseek", reading: reading({ checkedAt: hAgo(1) }) })]);
    const refresher = createRefresher({ now: () => T, check: async (id: string) => { calls.push(id); visible = false; }, readPage: async () => undefined });
    await refresher.run(ov, () => visible);
    expect(calls).toEqual(["a"]);
    visible = true;
    await refresher.run(ov, () => visible);
    expect(calls).toEqual(["a", "b"]);
  });

  it("stops when the page is hidden midway, and goes on past a refusal; the route's pacing stops the checks and leaves them to the next opening", async () => {
    const log: string[] = [];
    let visible = true;
    const ov = make(accounts());
    const hiding = createRefresher({ now: () => T, check: async (id: string) => { log.push(id); visible = false; }, readPage: async (id: string) => void log.push(id) });
    await hiding.run(ov, () => visible);
    expect(log).toEqual(["k-old"]);
    const log2: string[] = [];
    const refused = createRefresher({ now: () => T, check: async () => Promise.reject(new Error("refused")), readPage: async (id: string) => { log2.push(id); throw Object.assign(new Error("paced"), { code: "paced" }); } });
    await refused.run(ov);
    expect(log2).toEqual(["mistral:billing"]);
    expect([...refused.busy()]).toEqual([]);
    const many = [account({ id: "a", provider: "moonshot", reading: reading({ checkedAt: hAgo(1) }) }), account({ id: "b", provider: "deepseek", reading: reading({ checkedAt: hAgo(1) }) })];
    const tried: string[] = [];
    const paced = createRefresher({ now: () => T, check: async (id: string) => { tried.push(id); throw Object.assign(new Error("at most 10 a minute"), { code: "paced" }); }, readPage: async () => undefined });
    await paced.run(make(many));
    expect(tried).toEqual(["a"]);
    // The pacing refusal is not held against the key: asked again at the next opening.
    await paced.run(make(many));
    expect(tried).toEqual(["a", "a"]);
  });
});

describe("a figure is refreshed from the page it was read on (card PD1, second fix)", () => {
  const HOUR = 3_600_000;
  const day = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 23, hh, mm));
  const NOWISH = new Date(Date.UTC(2026, 11, 23, 19, 40));
  /** An account as the service gives it, made from the ledger the way `#view` does. */
  function viewOf(ledger: PaygReadings, id: string, provider: string): AccountView {
    const row = ledger.latest(id)!;
    const month = row.period === "month" ? row.spentUsd : null;
    return account({
      id, provider, label: id, balanceUsd: row.balanceUsd, spentThisMonthUsd: month,
      reading: reading({ at: row.at, balanceUsd: row.balanceUsd, spentUsd: row.spentUsd, period: row.period, source: row.source, checkedAt: ledger.checkedAt(id, provider)!, pages: ledger.figurePages(id, provider) }),
    });
  }
  const overviewOf = (ledger: PaygReadings, id: string, provider: string, over: Partial<OverviewInput> = {}) =>
    buildOverview(input({ now: NOWISH, accounts: [viewOf(ledger, id, provider)], pages: { states: [page(`${provider}:billing`), page(`${provider}:usage`), page("anthropic:console-billing"), page("anthropic:console-cost")], latest: {}, thirtyDays: {} }, ...over }));
  const pagesOf = (ov: Overview, id: string) => (item(ov, id).refresh as { pages?: { pageId: string }[] } | undefined)?.pages?.map((p) => p.pageId);

  it("Anthropic: spend is on console-cost, balance on console-billing; each card refreshes the page that states what it shows", () => {
    const ledger = new PaygReadings(new Store(":memory:"));
    ledger.recordPage("spend", { balanceUsd: null, spentUsd: 12.5, period: "month" }, day(10), "anthropic:console-cost");
    ledger.recordPage("bal", { balanceUsd: 20, spentUsd: null, period: null }, day(11), "anthropic:console-billing");
    expect(ledger.figurePages("spend", "anthropic")).toEqual([{ pageId: "anthropic:console-cost", figure: "spent", checkedAt: day(10).toISOString() }]);
    expect(ledger.figurePages("bal", "anthropic")).toEqual([{ pageId: "anthropic:console-billing", figure: "balance", checkedAt: day(11).toISOString() }]);
    const ov = buildOverview(input({ now: NOWISH, accounts: [viewOf(ledger, "spend", "anthropic"), viewOf(ledger, "bal", "anthropic")], pages: { states: [page("anthropic:console-billing"), page("anthropic:console-cost")], latest: {}, thirtyDays: {} } }));
    expect(line(ov, "spend").status).toBe("$12.50 this month");
    expect(pagesOf(ov, "spend")).toEqual(["anthropic:console-cost"]);
    expect(pagesOf(ov, "bal")).toEqual(["anthropic:console-billing"]);
    expect(item(ov, "spend").checkedAt).toBe(day(10).toISOString());
  });

  it("Mistral: today's spend read on mistral:usage at 19:32Z is refreshed from usage, not billing; after a restart (nothing seen) the first page that states it", () => {
    const ledger = new PaygReadings(new Store(":memory:"));
    ledger.recordPage("m", { balanceUsd: 5, spentUsd: 3, period: "month" }, day(10), "mistral:billing");
    ledger.recordPage("m", { balanceUsd: null, spentUsd: 4, period: "month" }, day(19, 32), "mistral:usage");
    expect(ledger.figurePages("m", "mistral")).toEqual([{ pageId: "mistral:usage", figure: "spent", checkedAt: day(19, 32).toISOString() }]);
    const ov = overviewOf(ledger, "m", "mistral");
    expect(pagesOf(ov, "m")).toEqual(["mistral:usage"]);
    expect(item(ov, "m").checkedAt).toBe(day(19, 32).toISOString());
    // A fresh process has seen nothing: the row's own time, and the catalog's first page that states the figure (billing lists spent too).
    const store = new Store(":memory:");
    store.addPaygReading({ accountId: "m", at: day(19, 32).toISOString(), balanceUsd: null, spentUsd: 4, period: "month", spentTodayUsd: null, usageNote: null, meters: null, source: "page", ok: true, code: null });
    const fresh = new PaygReadings(store);
    expect(fresh.figurePages("m", "mistral")).toEqual([{ pageId: "mistral:billing", figure: "spent", checkedAt: day(19, 32).toISOString() }]);
  });

  it("fal: the balance from fal:billing, the spend from fal:usage", () => {
    const ledger = new PaygReadings(new Store(":memory:"));
    ledger.recordPage("bal", { balanceUsd: 7, spentUsd: null, period: null }, day(9), "fal:billing");
    ledger.recordPage("spend", { balanceUsd: null, spentUsd: 2, period: "month" }, day(9, 30), "fal:usage");
    expect(ledger.figurePages("bal", "fal").map((f) => f.pageId)).toEqual(["fal:billing"]);
    expect(ledger.figurePages("spend", "fal").map((f) => f.pageId)).toEqual(["fal:usage"]);
    const ov = buildOverview(input({ now: NOWISH, accounts: [viewOf(ledger, "bal", "fal"), viewOf(ledger, "spend", "fal")], pages: { states: [page("fal:billing"), page("fal:usage")], latest: {}, thirtyDays: {} } }));
    expect([pagesOf(ov, "bal"), pagesOf(ov, "spend")]).toEqual([["fal:billing"], ["fal:usage"]]);
  });

  it("reading the billing page leaves the spent figure's age alone, and a page moves only the figures it stated", () => {
    const ledger = new PaygReadings(new Store(":memory:"));
    ledger.recordPage("a", { balanceUsd: null, spentUsd: 12.5, period: "month" }, day(10), "anthropic:console-cost");
    ledger.recordPage("a", { balanceUsd: 20, spentUsd: null, period: null }, day(19), "anthropic:console-billing");
    expect(ledger.seen("a", "anthropic:console-cost", "spent")).toBe(day(10).toISOString());
    expect(ledger.seen("a", "anthropic:console-billing", "balance")).toBe(day(19).toISOString());
    expect(ledger.seen("a", "anthropic:console-billing", "spent")).toBeNull();
    expect(ledger.seen("a", "anthropic:console-cost", "balance")).toBeNull();
    // The same on Mistral, whose billing page also lists spend: a read that stated only the balance moves no spend time.
    ledger.recordPage("m", { balanceUsd: null, spentUsd: 4, period: "month" }, day(10), "mistral:usage");
    ledger.recordPage("m", { balanceUsd: 5, spentUsd: null, period: null }, day(19), "mistral:billing");
    expect(ledger.seen("m", "mistral:usage", "spent")).toBe(day(10).toISOString());
    expect(ledger.seen("m", "mistral:billing", "spent")).toBeNull();
    // A read of the other account's page, or of a provider with no such page, moves nothing here.
    ledger.recordPage("other", { balanceUsd: 1, spentUsd: 1, period: "month" }, day(19, 30), "anthropic:console-cost");
    expect(ledger.seen("a", "anthropic:console-cost", "spent")).toBe(day(10).toISOString());
  });

  it("a card that shows figures from two pages refreshes both, and its age is the older of the two", () => {
    const both = account({ id: "both", provider: "mistral", reading: reading({ source: "page", at: day(19).toISOString(), checkedAt: day(10).toISOString(), pages: [{ pageId: "mistral:billing", figure: "balance", checkedAt: day(19).toISOString() }, { pageId: "mistral:usage", figure: "spent", checkedAt: day(10).toISOString() }] }) });
    const ov = buildOverview(input({ now: NOWISH, accounts: [both], pages: { states: [page("mistral:billing"), page("mistral:usage")], latest: {}, thirtyDays: {} } }));
    expect(pagesOf(ov, "both")).toEqual(["mistral:billing", "mistral:usage"]);
    expect(item(ov, "both").checkedAt).toBe(day(10).toISOString());
    // Only the page whose figure is over an hour old is read.
    expect(refreshPlan(ov, { now: NOWISH.getTime() })).toEqual({ checks: [], pages: ["mistral:usage"] });
    expect(refreshPlan(ov, { now: NOWISH.getTime() + 2 * HOUR }).pages).toEqual(["mistral:billing", "mistral:usage"]);
    // The older of the two is the card's age.
    expect(line(ov, "both").age).toMatch(/^read (at |\d)/);
  });

  it("with two pages stuck for different reasons it says the first page's; a page reading with no page named says so", () => {
    const two = account({ id: "two", provider: "mistral", reading: reading({ source: "page", at: day(10).toISOString(), checkedAt: day(10).toISOString(), pages: [{ pageId: "mistral:billing", figure: "balance", checkedAt: day(10).toISOString() }, { pageId: "mistral:usage", figure: "spent", checkedAt: day(10).toISOString() }] }) });
    const ov = buildOverview(input({ now: NOWISH, accounts: [two], pages: { states: [page("mistral:billing", { held: true, code: "key_on_page" }), page("mistral:usage", { code: "signed_out" })], latest: {}, thirtyDays: {} } }));
    expect(item(ov, "two").noRefresh).toBe("key_on_page");
    expect(item(ov, "two")).not.toHaveProperty("refresh");
    const none = account({ id: "none", provider: "mistral", reading: reading({ source: "page", at: day(10).toISOString(), checkedAt: day(10).toISOString() }) });
    expect(item(buildOverview(input({ now: NOWISH, accounts: [none] })), "none").noRefresh).toBe("no_page");
  });

  it("says why not by the page the figure is read from: a signed-out or held spend page, with the balance page fine", () => {
    const ledger = new PaygReadings(new Store(":memory:"));
    ledger.recordPage("spend", { balanceUsd: null, spentUsd: 12.5, period: "month" }, day(10), "anthropic:console-cost");
    const stuck = (over: Record<string, unknown>) => buildOverview(input({ now: NOWISH, accounts: [viewOf(ledger, "spend", "anthropic")], pages: { states: [page("anthropic:console-billing"), page("anthropic:console-cost", over)], latest: {}, thirtyDays: {} } }));
    expect(item(stuck({ code: "signed_out" }), "spend").noRefresh).toBe("signed_out");
    expect(item(stuck({ code: "signed_out" }), "spend")).not.toHaveProperty("refresh");
    expect(item(stuck({ held: true, code: "key_on_page" }), "spend").noRefresh).toBe("key_on_page");
    expect(item(stuck({ code: "not_opened" }), "spend").noRefresh).toBe("permission");
    // The balance page being signed out says nothing of a spend figure read elsewhere.
    const fine = buildOverview(input({ now: NOWISH, accounts: [viewOf(ledger, "spend", "anthropic")], pages: { states: [page("anthropic:console-billing", { code: "signed_out" }), page("anthropic:console-cost")], latest: {}, thirtyDays: {} } }));
    expect(item(fine, "spend")).not.toHaveProperty("noRefresh");
    expect(pagesOf(fine, "spend")).toEqual(["anthropic:console-cost"]);
    // A page not listed here is not read, whatever the other page says.
    const unlisted = buildOverview(input({ now: NOWISH, accounts: [viewOf(ledger, "spend", "anthropic")], pages: { states: [page("anthropic:console-billing"), page("anthropic:console-cost")], latest: {}, thirtyDays: {} }, refresh: { blocked: null, listed: (id: string) => id !== "anthropic:console-cost" } }));
    expect(item(unlisted, "spend").noRefresh).toBe("not_listed");
  });
});

describe("the sealed line only for a problem (card PD1, point 3)", () => {
  it("nothing on the card while all is well, nothing for a key he did not share or the daemon's own", () => {
    for (const state of ["sealed", "not_shared", "removing", "no_key", "local"]) expect(sealedProblem({ state, at: hAgo(300), word: null }), state).toBe("");
    expect(sealedProblem(undefined)).toBe("");
  });

  it("a problem in plain words, with no age", () => {
    expect(sealedProblem({ state: "waiting", at: null, word: null })).toBe("the paired service doesn't have this key yet");
    expect(sealedProblem({ state: "failed", at: null, word: "box_refused" })).toBe("the paired service doesn't have this key yet (sealing failed: box refused)");
    expect(sealedProblem({ state: "off", at: null, word: null })).toBe("the paired service doesn't have this key: sealing is off on this machine");
    expect(sealedProblem({ state: "withdrawn", at: null, word: null })).toBe("the paired service's copy of this key was deleted because the key was unusable for a day");
  });

  it("the details say what bloomwinnow has, with no age", () => {
    expect(sealedDetail({ state: "sealed", at: hAgo(72), word: null })).toBe("the paired service has an encrypted copy of this key and can use it");
    expect(sealedDetail({ state: "not_shared", at: null, word: null })).toBe("not shared with the paired service");
    expect(sealedDetail({ state: "removing", at: null, word: null })).toBe("not shared with the paired service; its copy is being deleted");
    expect(sealedDetail({ state: "waiting", at: null, word: null })).toBe("the paired service doesn't have this key yet");
    expect(sealedDetail(undefined)).toBe("");
  });

  it("on the card: a sealed key shows no sealed line and has the sentence in its details; a waiting one shows the problem; the daemon's own key shows none", () => {
    const ov = buildOverview(input({
      accounts: [
        account({ id: "ok", provider: "moonshot", reading: reading(), sealed: { state: "sealed", at: hAgo(72), word: null } }),
        account({ id: "wait", provider: "deepseek", reading: reading(), sealed: { state: "waiting", at: null, word: null } }),
        account({ id: "env", provider: "mistral", source: "env", reading: reading(), sealed: { state: "local", at: null, word: null } }),
      ],
    }));
    expect(line(ov, "ok").sealed).toBe("");
    expect(line(ov, "ok").details).toContain("the paired service has an encrypted copy of this key and can use it");
    expect(JSON.stringify(line(ov, "ok"))).not.toMatch(/ago|days/);
    expect(line(ov, "wait").sealed).toBe("the paired service doesn't have this key yet");
    expect(line(ov, "env").sealed).toBe("");
    expect(line(ov, "env").details.join(" ")).not.toContain("the paired service has");
  });
});

describe("the runway does not hide a jump (card PD1, point 4)", () => {
  it("is a jump when the last day is at least twice the week's daily average and at least a dollar", () => {
    expect(isJump({ dailySpendUsd: 2.85, lastDayUsd: 19.39 })).toBe(true);
    expect(isJump({ dailySpendUsd: 2.85, lastDayUsd: 5.7 })).toBe(true);
    expect(isJump({ dailySpendUsd: 2.85, lastDayUsd: 5.69 })).toBe(false);
    expect(isJump({ dailySpendUsd: 0.2, lastDayUsd: 0.9 })).toBe(false);
    expect(isJump({ dailySpendUsd: 0, lastDayUsd: 1 })).toBe(true);
    expect(isJump({ dailySpendUsd: 0, lastDayUsd: 0.99 })).toBe(false);
  });

  const rows = (list: [string, number][]) => {
    const store = new Store(":memory:");
    const ledger = new PaygReadings(store);
    for (const [at, balanceUsd] of list) ledger.record("deep", { ok: true, code: null, balanceUsd, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null }, new Date(at));
    return ledger.runway("deep", new Date("2026-12-23T19:30:00Z"));
  };

  it("the ledger's runway names the last day's drop beside the week's average (DeepSeek: $19.89 at 04:17Z, $0.50 at 19:18Z)", () => {
    const week = rows([["2026-12-17T00:00:00Z", 22.5], ["2026-12-22T19:30:00Z", 19.89], ["2026-12-23T19:18:00Z", 0.5]]);
    expect(week).toMatchObject({ lastDayUsd: 19.39 });
    expect(isJump(week!)).toBe(true);
    // A drop across the day's start counts for the share of its interval that lies in the day.
    expect(rows([["2026-12-22T10:00:00Z", 10], ["2026-12-23T19:18:00Z", 4]])!.lastDayUsd).toBeCloseTo(4.29, 2);
    // Steady spending is no jump; a top-up (a rise) is not use.
    const steady = rows([["2026-12-20T19:00:00Z", 20], ["2026-12-23T19:18:00Z", 12]]);
    expect(steady!.lastDayUsd).toBeCloseTo(2.63, 2);
    expect(isJump(steady!)).toBe(false);
    expect(rows([["2026-12-23T05:00:00Z", 2], ["2026-12-23T12:00:00Z", 50], ["2026-12-23T19:00:00Z", 49]])).toMatchObject({ lastDayUsd: 1 });
  });

  it("the card and the needs say the use beside the average, as use and not as a fault", () => {
    const ov = buildOverview(input({
      accounts: [account({ id: "deep", provider: "deepseek", label: "DeepSeek", balanceUsd: 0.5, runwayDays: 0.2, dailySpendUsd: 2.85, lastDayUsd: 19.39, reading: reading({ balanceUsd: 0.5 }) })],
    }));
    expect(item(ov, "deep").usedLastDayUsd).toBe(19.39);
    expect(line(ov, "deep").jump).toBe("$19.39 used in the last 24 hours");
    expect(line(ov, "deep").sub).toBe("about 0.2 days left");
    expect(ov.needsYou.find((n) => n.kind === "low_runway")!.text).toBe("DeepSeek: about 0.2 days of balance left at $2.85 a day over the week. $19.39 was used in the last 24 hours.");
    expect(jumpWords({ usedLastDayUsd: 19.39 })).toBe("$19.39 used in the last 24 hours");
    expect(jumpWords({})).toBe("");
  });

  it("an ordinary runway reads as it did", () => {
    const ov = buildOverview(input({
      accounts: [account({ id: "deep", provider: "deepseek", label: "DeepSeek", balanceUsd: 2, runwayDays: 1, dailySpendUsd: 2.85, lastDayUsd: 3, reading: reading({ balanceUsd: 2 }) })],
    }));
    expect(item(ov, "deep")).not.toHaveProperty("usedLastDayUsd");
    expect(line(ov, "deep").jump).toBe("");
    expect(ov.needsYou.find((n) => n.kind === "low_runway")!.text).toBe("DeepSeek: about 1 day of balance left at $2.85 a day.");
  });
});

// The page itself, in jsdom against a stub daemon: opening it asks the check route for a key's old figure, shows "reading now…" while it runs, and asks nothing while the tab is hidden.
describe("the page opened (card PD1)", () => {
  const read = (file: string) => readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
  const HTML = read("payments.html").replace(/<script[^>]*src=[^>]*><\/script>/g, "");
  const flat = (text: string) => text.replace(/^import [^;]*;\n/gm, "").replace(/^export /gm, "");
  const SCRIPT = [flat(read("redact.js")), flat(read("payments-view.js")), "const figuresOf = figures, notesOf = notes;", flat(read("payments.js"))].join("\n");
  let dom: JSDOM;
  afterEach(() => dom?.window.close());

  async function open(opts: { hidden?: boolean; blocked?: string | null; stale?: boolean | "never" } = {}) {
    // The page runs on the real clock (jsdom's Date, and `now` below), so these ages are counted from it: from the fixed NOW above the reading
    // is a day or two old as soon as the real day moves on, and past the hours the page keeps a figure connected the check is not asked for.
    const realAgo = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString();
    // `stale`: a reading 60 hours old (over the 48 the channel stays connected), so the key is not connected and its card is in the rest list; "never": no reading at all.
    let checkedAt = opts.stale === true ? realAgo(60) : realAgo(2);
    let readAt = opts.stale === true ? realAgo(60) : realAgo(3);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const asked: string[] = [];
    const overview = () => JSON.parse(JSON.stringify(buildOverview({ ...input({ accounts: [account({ id: "k-old", provider: "moonshot", label: "Moonshot key", balanceUsd: 4, reading: opts.stale === "never" ? null : reading({ balanceUsd: 4, at: readAt, checkedAt }) })], refresh: { blocked: opts.blocked ?? null, listed: () => true } }), now: new Date() })));
    dom = new JSDOM(HTML, { url: "http://127.0.0.1:7700/ui/payments.html", pretendToBeVisual: true, runScripts: "outside-only" });
    const { window } = dom;
    const dialog = window.document.getElementById("token-dialog") as HTMLDialogElement & { showModal: () => void; close: () => void };
    dialog.showModal = () => dialog.setAttribute("open", "");
    dialog.close = () => dialog.removeAttribute("open");
    if (opts.hidden) Object.defineProperty(window.document, "hidden", { configurable: true, get: () => true });
    Object.defineProperty(window, "fetch", {
      configurable: true,
      value: async (path: string, init?: { method?: string }) => {
        const method = init?.method ?? "GET";
        asked.push(`${method} ${path}`);
        let body: unknown = {};
        let status = 404;
        if (method === "GET" && path === "/api/payments/overview") [status, body] = [200, overview()];
        else if (method === "GET" && path === "/api/payments/pages") [status, body] = [200, { daily: false, pages: [] }];
        else if (method === "GET" && path === "/api/payments/providers") [status, body] = [200, { providers: [] }];
        else if (method === "GET" && path === "/api/payments/subscriptions") [status, body] = [200, { subscriptions: [] }];
        else if (method === "GET" && path === "/api/payments/accounts") [status, body] = [200, { accounts: [] }];
        else if (method === "POST" && path === "/api/payments/accounts/k-old/check") {
          await held;
          checkedAt = new Date().toISOString();
          readAt = checkedAt;
          [status, body] = [200, { account: {} }];
        }
        return { ok: status < 300, status, json: async () => body };
      },
    });
    window.eval(SCRIPT);
    const wait = (ms: number) => new Promise((done) => window.setTimeout(done, ms));
    await wait(40);
    const text = () => window.document.querySelector("#ov-read, #ov-need")?.textContent ?? "";
    return { window, asked, release, wait, text };
  }

  it("asks the check route once for an old key figure, says 'reading now…' while it runs, then draws it fresh", async () => {
    const page = await open();
    expect(page.asked.filter((a) => a.startsWith("POST"))).toEqual(["POST /api/payments/accounts/k-old/check"]);
    expect(page.window.document.body.textContent).toContain("reading now\u2026");
    expect(page.window.document.body.textContent).not.toContain("read at");
    page.release();
    await page.wait(60);
    expect(page.window.document.body.textContent).not.toContain("reading now");
    expect(page.asked.filter((a) => a === "GET /api/payments/overview").length).toBeGreaterThanOrEqual(2);
    expect(page.asked.filter((a) => a.startsWith("POST"))).toHaveLength(1);
  });

  it("asks nothing while the tab is hidden, and nothing where another node holds the job; the old figure says when it was read", async () => {
    const hidden = await open({ hidden: true });
    expect(hidden.asked.filter((a) => a.startsWith("POST"))).toEqual([]);
    expect(hidden.window.document.body.textContent).toMatch(/read (at \d{1,2}:\d{2} (am|pm)|\d{1,2} [A-Z][a-z]{2})/);
    const away = await open({ blocked: "job-payments is held on linuxbox" });
    expect(away.asked.filter((a) => a.startsWith("POST"))).toEqual([]);
    expect(away.window.document.body.textContent).toContain("another machine reads moonshot now, so it is kept current there");
  });

  // Card PD2: a key whose reading is over 48 hours old is not connected, so its card is in the rest list; that list says the same two things the other cards say.
  const rest = (page: { window: { document: Document } }): string => page.window.document.getElementById("ov-rest")?.textContent ?? "";

  it("the rest list says 'reading now…' while an old key is read, and drops it from the list when it is read", async () => {
    const page = await open({ stale: true });
    expect(page.asked.filter((a) => a.startsWith("POST"))).toEqual(["POST /api/payments/accounts/k-old/check"]);
    expect(rest(page)).toContain("Moonshot key");
    expect(rest(page)).toContain("reading now\u2026");
    expect(rest(page)).not.toMatch(/read (at|\d)/);
    page.release();
    await page.wait(60);
    expect(rest(page)).not.toContain("reading now");
    expect(rest(page)).not.toContain("Moonshot key");
  });

  it("the rest list says when an old key was read, when nothing is asked", async () => {
    const hidden = await open({ stale: true, hidden: true });
    expect(hidden.asked.filter((a) => a.startsWith("POST"))).toEqual([]);
    expect(rest(hidden)).toContain("Moonshot key");
    expect(rest(hidden)).toMatch(/read (at \d{1,2}:\d{2} (am|pm)|\d{1,2} [A-Z][a-z]{2})/);
    expect(rest(hidden)).not.toContain("reading now");
  });

  it("the rest list says nothing of a read for a key that has never been read", async () => {
    const never = await open({ stale: "never" });
    expect(never.asked.filter((a) => a.startsWith("POST"))).toEqual([]);
    expect(rest(never)).toContain("Moonshot key");
    expect(rest(never)).not.toMatch(/reading now|read (at|\d)/);
  });
});
