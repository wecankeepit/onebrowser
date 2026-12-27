/**
 * Payments card P1: the Nous card's false "about 0.5 days of balance left". A misread balance (the page's 30-day spend taken as
 * the balance) followed by the right one counted as money spent; two keys on one Nous account read one billing page and said it
 * twice; the card rounded 0.5 days to "1 days". Fixtures and fakes only: no provider is called, every key is made up.
 */
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { billingKey, groupByBilling } from "../src/payments/billing.ts";
import { MemoryKeyStore } from "../src/payments/key-store.ts";
import { buildOverview } from "../src/payments/overview.ts";
import { isJump, PaygReadings } from "../src/payments/readings.ts";
import { Payments, type AccountView } from "../src/payments/service.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { Store } from "../src/store/index.ts";
import { keyCards } from "../src/ui/payments-view.js";
import { refusingStrangers } from "./payments-fakes.ts";

const NOW = new Date("2026-12-14T11:00:00Z");

/** The Nous page's readings as the live store has them: the misread, the correction, a top-up, two quiet days. */
const SERIES: [string, number][] = [
  ["2026-12-09T23:49:17.594Z", 52.6],
  ["2026-12-10T00:10:20.237Z", -0.02],
  ["2026-12-11T10:34:18.761Z", -0.02],
  ["2026-12-12T10:34:53.318Z", 6.17],
  ["2026-12-13T10:35:03.992Z", 6.12],
  ["2026-12-14T10:35:50.679Z", 6.12],
];

function setup(config: () => unknown = () => null) {
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  let n = 0;
  const accounts = new PaygAccounts({ store, keys, newId: (p) => `${p}-${++n}`, onKey: () => {} });
  const ledger = new PaygReadings(store);
  const service = new Payments({
    accounts,
    keys,
    secrets: { resolve: async () => { throw new Error("no"); }, presence: async (names) => Object.fromEntries(names.map((x) => [x, false])) },
    subscriptions: new PaygSubscriptions({ store, now: () => NOW }),
    config: config as () => null,
    readings: () => ({}),
    ledger,
    fetch: refusingStrangers(async () => ({ status: 200, json: async () => ({}) })),
    now: () => NOW.getTime(),
  });
  return { store, accounts, ledger, service };
}

const viewInput = (accounts: AccountView[], totals: Awaited<ReturnType<Payments["totals"]>>) => ({ now: NOW, accounts, subscriptions: [], totals, unproven: [], allowance: {} });

describe("the runway skips a reading that a later reading corrected", () => {
  it("counts the misread drop as spend until the reading is voided, then not", () => {
    const store = new Store(":memory:");
    const ledger = new PaygReadings(store);
    for (const [at, balance] of SERIES) ledger.recordPage("nous", { balanceUsd: balance, spentUsd: null, period: null }, new Date(at));
    // As it was: $52.62 of "spend" in the window, about $11.84 a day, the card's "0.5 days".
    // The misread is of the 9th, outside the last 24 hours, and the drop of the 12th to the 13th ends before them: nothing was used in the last day (card PD1).
    expect(ledger.runway("nous", NOW)).toEqual({ dailySpendUsd: 11.84, lastDayUsd: 0, days: 0.5 });

    const misread = store.paygReadings({ accountId: "nous" })[0]!;
    expect(misread.balanceUsd).toBe(52.6);
    const match = { accountId: "nous", at: SERIES[0]![0], balanceUsd: 52.6 };
    expect(store.voidPaygReading(match, "page's 30-day spend read as balance", "2026-12-14T11:00:00.000Z")).toBe(1);
    // Marking twice changes nothing.
    expect(store.voidPaygReading(match, "again", "2026-12-14T12:00:00.000Z")).toBe(0);
    // The real spend is the 5 cents from the 12th: well over 100 days of balance.
    const runway = ledger.runway("nous", NOW)!;
    expect(runway.dailySpendUsd).toBe(0.01);
    expect(runway.days).toBeGreaterThan(100);
    expect(runway.lastDayUsd).toBe(0);
    expect(isJump(runway)).toBe(false);
    // Nothing was deleted: every reading is still listed, and `skipVoided` is the only view that leaves one out.
    expect(store.paygReadings({ accountId: "nous" })).toHaveLength(SERIES.length);
    expect(store.paygReadings({ accountId: "nous", skipVoided: true })).toHaveLength(SERIES.length - 1);
    // A void that matches no reading makes no mark.
    expect(store.voidPaygReading({ ...match, balanceUsd: 52.7 }, "none", "2026-12-14T11:00:00.000Z")).toBe(0);
  });

  it("a misread inside the last 24 hours is a jump until it is voided, and not after (card PD1)", () => {
    const store = new Store(":memory:");
    const ledger = new PaygReadings(store);
    const hAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
    // A balance of 60, the page's 30-day spend of 52.6 read as the balance 20 hours ago, the right balance an hour later and since.
    for (const [h, balance] of [[100, 60], [21, 60], [20, 7.4], [19, 60], [2, 59.9]] as const) ledger.recordPage("nous", { balanceUsd: balance, spentUsd: null, period: null }, new Date(hAgo(h)));
    const as = ledger.runway("nous", NOW)!;
    expect(as.lastDayUsd).toBeGreaterThan(50);
    expect(isJump(as)).toBe(true);
    const misread = store.paygReadings({ accountId: "nous" }).find((r) => r.balanceUsd === 7.4)!;
    expect(store.voidPaygReading({ accountId: "nous", at: misread.at, balanceUsd: 7.4 }, "page's 30-day spend read as balance", NOW.toISOString())).toBe(1);
    const after = ledger.runway("nous", NOW)!;
    // What is left is the 10 cents from 19 hours ago to 2 hours ago; neither figure counts the voided drop.
    expect(after.lastDayUsd).toBeLessThan(1);
    expect(isJump(after)).toBe(false);
    expect(after.dailySpendUsd).toBeLessThan(1);
  });
});

describe("migration 068 seeds the one known void, and only that row", () => {
  it("marks the 52.6 reading of the two Nous accounts at that time, and leaves a like reading elsewhere alone", () => {
    const index = MIGRATIONS.findIndex((m) => m.name === "068-payg-reading-voids");
    expect(index).toBeGreaterThan(0);
    const db = new DatabaseSync(":memory:");
    for (const m of MIGRATIONS.slice(0, index)) db.exec(m.sql);
    const put = db.prepare("INSERT INTO payg_readings (account_id, at, balance_usd, source, ok) VALUES (?, ?, ?, 'page', 1)");
    put.run("nous-63c41639", "2026-12-09T23:49:17.594Z", 52.6); // 1: the misread
    put.run("env-nous", "2026-12-09T23:49:17.594Z", 52.6); // 2: the same, on the other key
    put.run("nous-63c41639", "2026-12-10T00:10:20.237Z", -0.02); // 3: the correction
    put.run("deepseek-1", "2026-12-09T23:49:17.594Z", 52.6); // 4: another account, same time and figure
    put.run("env-nous", "2026-12-09T23:49:17.594Z", 52.7); // 5: a different balance
    put.run("env-nous", "2026-12-09T23:50:00.000Z", 52.6); // 6: a different time
    db.exec(MIGRATIONS[index]!.sql);
    const voids = db.prepare("SELECT reading_id, why, at FROM payg_reading_voids ORDER BY reading_id").all() as { reading_id: number; why: string; at: string }[];
    expect(voids.map((v) => v.reading_id)).toEqual([1, 2]);
    expect(voids[0]!.why).toBe("page's 30-day spend read as balance; corrected at 2026-12-10T00:10:20Z");
    expect(voids[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // No reading was touched or removed.
    expect((db.prepare("SELECT COUNT(*) AS n FROM payg_readings").get() as { n: number }).n).toBe(6);
    db.close();
  });

  it("makes no void in a database without that reading", () => {
    const index = MIGRATIONS.findIndex((m) => m.name === "068-payg-reading-voids");
    const db = new DatabaseSync(":memory:");
    for (const m of MIGRATIONS.slice(0, index)) db.exec(m.sql);
    db.exec(MIGRATIONS[index]!.sql);
    expect((db.prepare("SELECT COUNT(*) AS n FROM payg_reading_voids").get() as { n: number }).n).toBe(0);
    db.close();
  });
});

describe("keys that read one billing page are one balance", () => {
  const view = (provider: string, at: string, balanceUsd: number | null, source: "api" | "page" = "page", ok = true) => ({ provider, reading: { at, ok, balanceUsd, source } });

  it("groups the same provider, page, time and balance, and nothing else", () => {
    const a = view("nous", "t1", 6.12);
    const b = view("nous", "t1", 6.12);
    expect(billingKey(a)).toBe(billingKey(b));
    expect(billingKey(a)).not.toBeNull();
    for (const other of [view("nous", "t2", 6.12), view("nous", "t1", 6.13), view("deepseek", "t1", 6.12)]) expect(billingKey(other)).not.toBe(billingKey(a));
    // An API reading, a failed one, one with no balance, or none at all is never grouped.
    for (const alone of [view("nous", "t1", 6.12, "api"), view("nous", "t1", 6.12, "page", false), view("nous", "t1", null), { provider: "nous", reading: null }]) expect(billingKey(alone)).toBeNull();
    const groups = groupByBilling([a, view("openrouter", "t1", 1, "api"), b, view("openrouter", "t1", 1, "api")]);
    expect(groups.map((g) => g.length)).toEqual([2, 1, 1]);
    expect(groups[0]).toEqual([a, b]);
  });

  it("counts the balance once in the totals and raises one low runway naming both keys", async () => {
    const t = setup();
    const keychain = await t.accounts.create({ provider: "nous", label: "Nous (keychain)", key: "MADEUP-p1_key_one_example789" });
    const second = await t.accounts.create({ provider: "nous", label: "Nous (.env)", key: "MADEUP-p1_key_two_example789" });
    const other = await t.accounts.create({ provider: "deepseek", label: "DS", key: "MADEUP-p1_key_xxxxe_0123456789" });
    // Both Nous accounts get every page reading (pages.ts does this); the series is a real drop this time: 20 -> 8 over four days.
    for (const [at, balance] of [["2026-12-10T10:00:00.000Z", 20], ["2026-12-14T10:00:00.000Z", 8]] as const) {
      for (const id of [keychain.id, second.id]) t.ledger.recordPage(id, { balanceUsd: balance, spentUsd: null, period: null }, new Date(at));
    }
    t.ledger.recordPage(other.id, { balanceUsd: 100, spentUsd: null, period: null }, new Date("2026-12-14T10:00:00.000Z"));
    const accounts = await t.service.accounts();
    const totals = await t.service.totals();
    // $3 a day, $8 left: 2.7 days. The two Nous accounts are one $8 balance, not $16.
    expect(accounts.find((a) => a.id === keychain.id)).toMatchObject({ balanceUsd: 8, dailySpendUsd: 3, runwayDays: 2.7 });
    expect(totals).toMatchObject({ balanceUsd: 108, balanceAccounts: 2, runwayDays: 2.7, shortestRunwayDays: 2.7 });

    const ov = buildOverview(viewInput(accounts, totals));
    const low = ov.needsYou.filter((n) => n.kind === "low_runway");
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({ id: `low_runway:${keychain.id}`, accountId: keychain.id, text: "Nous (keychain) and Nous (.env) read one billing page: about 2.7 days of balance left at $3.00 a day." });
    expect(ov.top.prepaidUsd).toBe(108);
  });

  it("raises a low runway for each key that has a balance of its own", async () => {
    const t = setup();
    const a = await t.accounts.create({ provider: "nous", label: "A", key: "MADEUP-p1_key_a_example789" });
    const b = await t.accounts.create({ provider: "nous", label: "B", key: "MADEUP-p1_key_b_example789" });
    for (const [id, first, last] of [[a.id, 20, 8], [b.id, 30, 12]] as const) {
      t.ledger.recordPage(id, { balanceUsd: first, spentUsd: null, period: null }, new Date("2026-12-10T10:00:00.000Z"));
      t.ledger.recordPage(id, { balanceUsd: last, spentUsd: null, period: null }, new Date("2026-12-14T10:00:00.000Z"));
    }
    const ov = buildOverview(viewInput(await t.service.accounts(), await t.service.totals()));
    expect(ov.needsYou.filter((n) => n.kind === "low_runway").map((n) => n.text)).toEqual(["A: about 2.7 days of balance left at $3.00 a day.", "B: about 2.7 days of balance left at $4.50 a day."]);
  });
});

describe("the key card says what the needs-you text says", () => {
  const sub = (runwayDays: number) => {
    const ov = buildOverview({
      now: NOW,
      accounts: [{ id: "n", provider: "nous", label: "Nous", fingerprint: "x", shared: true, capPerDayUsd: null, createdAt: "", updatedAt: "", verifiedAt: null, verifiedOk: true, verifiedCode: null, creditLeftUsd: null, kind: "inference", source: "keychain", usable: true, capped: false, spentTodayUsd: 0, enteredAs: null, reading: null, balanceUsd: 6, spentThisMonthUsd: null, dailySpendUsd: 12, runwayDays } as unknown as AccountView],
      subscriptions: [],
      totals: { monthlyUsd: 0, priced: 0, unpriced: 0, balanceUsd: 6, balanceAccounts: 1, meteredUsd: 0, meteredAccounts: 0, runwayDays, shortestRunwayDays: runwayDays },
      unproven: [],
      allowance: {},
    });
    const cards = keyCards(ov, (x: string) => x);
    const line = [...cards.need, ...cards.read, ...cards.rest].flatMap((c: { lines?: { sub: string }[] }) => c.lines ?? [])[0] as { sub: string };
    return { sub: line.sub, text: ov.needsYou.find((n) => n.kind === "low_runway")?.text };
  };

  it("shows 0.5 days as 0.5 days, 1 as one day, and a longer one as it is", () => {
    expect(sub(0.5)).toEqual({ sub: "about 0.5 days left", text: "Nous: about 0.5 days of balance left at $12.00 a day." });
    expect(sub(1)).toEqual({ sub: "about 1 day left", text: "Nous: about 1 day of balance left at $12.00 a day." });
    expect(sub(2.7).sub).toBe("about 2.7 days left");
  });
});

describe("what `shared` is for a key added without saying (card OS1)", () => {
  async function added(sharedByDefault: (() => boolean) | undefined, shared?: boolean) {
    const accounts = new PaygAccounts({ store: new Store(":memory:"), keys: new MemoryKeyStore(), newId: (p) => `${p}-1`, ...(sharedByDefault ? { sharedByDefault } : {}) });
    return (await accounts.create({ provider: "openai", label: "x", key: "not-a-real-key-000000000000", ...(shared === undefined ? {} : { shared }) })).shared;
  }

  it("is false without the setting", async () => {
    expect(await added(undefined)).toBe(false);
    expect(await added(() => false)).toBe(false);
  });

  it("is true with it, as before", async () => {
    expect(await added(() => true)).toBe(true);
  });

  it("is what the one adding says, whatever the setting", async () => {
    expect(await added(() => true, false)).toBe(false);
    expect(await added(() => false, true)).toBe(true);
  });
});

describe("the page's boxes follow the setting (card OS1)", () => {
  it("tells the page the setting, off unless set", async () => {
    expect((await setup().service.overview()).keysSharedByDefault).toBe(false);
    expect((await setup(() => ({ subscriptions: [], keys_shared_by_default: true })).service.overview()).keysSharedByDefault).toBe(true);
  });

  it("starts neither box ticked of itself", () => {
    expect(readFileSync(new URL("../src/ui/payments.html", import.meta.url), "utf8")).toContain('<input type="checkbox" id="add-shared" />');
    const page = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    expect(page).toContain('$("add-shared").defaultChecked = sharedByDefault;');
    expect(page).toContain('el("input", { type: "checkbox", checked: sharedByDefault })');
  });
});
