/**
 * Payments card P3: the Nous Plus tile gets a monthly bar like the other plans' rows. The month's allowance is what the billing page gives ("provided this period",
 * else plan credit left + spent while some is left), never kept as a constant; it resets on the renewal day the page states, never a guessed one. Fixtures only.
 */
import { describe, expect, it } from "vitest";
import { buildOverview, type OverviewInput } from "../src/payments/overview.ts";
import type { SubscriptionView } from "../src/payments/service.ts";
import { Store } from "../src/store/index.ts";
import { fallbackLine, planRows } from "../src/ui/payments-view.js";

const NOW = new Date("2026-12-18T15:00:00Z");
const TOTALS = { monthlyUsd: 0, priced: 0, unpriced: 0, balanceUsd: 0, balanceAccounts: 0, meteredUsd: 0, meteredAccounts: 0, runwayDays: null, shortestRunwayDays: null };
const plus = { id: "np", provider: "nous", providerName: "Nous", plan: "Nous Plus", priceUsd: 20, interval: "month", perMonthUsd: 20, renewDay: null, surfaces: ["hermes"], note: "", allowance: { out: false, note: "" } } as unknown as SubscriptionView;
const name = (id: string) => id;
const credit = (at: string, subscriptionUsd = 23.10, spentPeriodUsd: number | null = 6.90) => ({ nous: { subscriptionUsd, topupUsd: 4.25, spentPeriodUsd, at } });
const view = (over: Partial<OverviewInput> = {}) => {
  const ov = buildOverview({ now: NOW, accounts: [], subscriptions: [plus], totals: TOTALS, unproven: [], allowance: {}, ...over });
  return { ov, row: planRows(ov, name, NOW.getTime())[0]! };
};
const renewal = (day: string | null) => ({ states: [], latest: { np: { plan: null, renewsOn: day, usage: null, at: "2026-12-18T14:55:00.000Z" } }, thirtyDays: {} });

describe("the plan's credit gone and top-up spent", () => {
  const spent = (grantedUsd: number | null, subscriptionUsd = 0, spentPeriodUsd = 61.5) => ({ nous: { subscriptionUsd, topupUsd: 40.25, spentPeriodUsd, grantedUsd, at: "2026-12-18T14:55:00.000Z" } });

  it("measures the plan against what it gave, with the top-up apart and the spending nowhere", () => {
    const { ov, row } = view({ planCredit: spent(20), allowance: { hermes: { out: true } } });
    expect(ov.plans[0]!.planCredit).toMatchObject({ month: { ofUsd: 20, usedPercent: 100 } });
    expect(row.windows[0]).toMatchObject({ used: 100, sub: "$0.00 of $20.00 left" });
    expect(row.monthlyNote).toBe("hermes stops at $3.00 left; top-up credit $40.25, which onebrowser never spends");
    expect(row.note).toEqual({ tone: "warn", text: "out of allowance" });
  });

  it("names no allowance where the page doesn't state it and none is left: the spending is not the allowance", () => {
    const { ov, row } = view({ planCredit: spent(null) });
    expect(ov.plans[0]!.planCredit).toMatchObject({ month: { ofUsd: null, usedPercent: 100 } });
    expect(row.windows[0]).toMatchObject({ used: 100, sub: "$0.00 left" });
    expect(row.monthlyNote).not.toContain("61.50");
  });

  it("goes by what the plan gave where some is left too, whoever spent the top-up", () => {
    expect(view({ planCredit: spent(20, 5, 30) }).row.windows[0]).toMatchObject({ used: 75, sub: "$5.00 of $20.00 left" });
    // Carried over: never "$30.00 of $20.00".
    expect(view({ planCredit: spent(20, 30, 0) }).row.windows[0]).toMatchObject({ used: 0, sub: "$30.00 of $30.00 left" });
  });

  it("is kept in the store and read back; a reading without it says null", () => {
    const store = new Store(":memory:");
    const row = { provider: "nous", at: "2026-12-18T14:55:00.000Z", subscriptionUsd: 0, topupUsd: 40.25, spentPeriodUsd: 61.5 };
    store.addPlanCreditReading({ ...row, grantedUsd: 20 });
    expect(store.latestPlanCredit("nous")).toEqual({ ...row, grantedUsd: 20 });
    store.addPlanCreditReading({ ...row, at: "2026-12-18T15:56:00.000Z" });
    expect(store.latestPlanCredit("nous")!.grantedUsd).toBeNull();
    store.close();
  });
});

describe("the monthly bar", () => {
  it("is 23% used for $23.10 left and $6.90 spent: the month's grant is left + spent, $30.00", () => {
    const { ov, row } = view({ planCredit: credit("2026-12-18T14:55:00.000Z") });
    expect(ov.plans[0]!.allowance).toMatchObject({ source: "page", at: "2026-12-18T14:55:00.000Z", stale: false, windows: [{ window: "monthly", usedPercent: 23, resetsAt: null }] });
    expect(row.windows).toEqual([{ name: "monthly", used: 23, words: "23% used", resetsAt: null, tone: "ok", sub: "$23.10 of $30.00 left" }]);
    // One grey line under it; the P1c credit line is gone, and so is "no usage meter on its page".
    expect(row.monthlyNote).toBe("hermes stops at $3.00 left; top-up credit $4.25, which onebrowser never spends");
    expect(row.credit).toBe("");
    expect(row.note).toBeNull();
    // The Read now button stays.
    expect(row.readPageId).toBe("nous:billing");
  });

  it("derives the grant from every reading, whatever it is, and rounds the percent", () => {
    expect(view({ planCredit: credit("2026-12-18T14:55:00.000Z", 3.01, 26.99) }).row.windows[0]).toMatchObject({ used: 90, sub: "$3.01 of $30.00 left" });
    expect(view({ planCredit: credit("2026-12-18T14:55:00.000Z", 40, 10) }).row.windows[0]).toMatchObject({ used: 20, sub: "$40.00 of $50.00 left" });
    // A grant of nothing, or a negative spend, has no bar.
    expect(view({ planCredit: credit("2026-12-18T14:55:00.000Z", 0, 0) }).ov.plans[0]!.allowance).toBeUndefined();
    expect(view({ planCredit: credit("2026-12-18T14:55:00.000Z", 5, -1) }).ov.plans[0]!.allowance).toBeUndefined();
  });

  it("resets on the renewal day the page states, and shows no reset line where none is stated", () => {
    const stated = view({ planCredit: credit("2026-12-18T14:55:00.000Z"), pages: renewal("2026-12-20") });
    expect(stated.ov.plans[0]!.allowance!.windows[0]!.resetsAt).toBe("2026-12-20");
    expect(stated.row.windows[0]).toMatchObject({ resetsAt: null, sub: "$23.10 of $30.00 left · resets Dec 20" });
    // A day already past is not a reset.
    expect(view({ planCredit: credit("2026-12-18T14:55:00.000Z"), pages: renewal("2026-12-12") }).row.windows[0]!.sub).toBe("$23.10 of $30.00 left");
    expect(view({ planCredit: credit("2026-12-18T14:55:00.000Z"), pages: renewal(null) }).row.windows[0]!.sub).toBe("$23.10 of $30.00 left");
  });

  it("leaves the tile as it is today without the spend row: no bar, the P1c credit line, the old note", () => {
    const { ov, row } = view({ planCredit: credit("2026-12-18T14:55:00.000Z", 23.10, null) });
    expect(ov.plans[0]!.allowance).toBeUndefined();
    expect(row.windows).toEqual([]);
    expect(row.monthlyNote).toBe("");
    expect(row.credit).toBe("plan credit $23.10, read 5 min ago");
    expect(view({}).ov.plans[0]!.allowance).toBeUndefined();
  });

  it("marks the bar stale by the two-hour rule, and keeps the waiting-for-a-read note beside it", () => {
    const fresh = view({ planCredit: credit("2026-12-18T13:00:00.000Z"), allowance: { hermes: { out: false } } });
    expect(fresh.ov.plans[0]!.allowance!.stale).toBe(false);
    const stale = view({ planCredit: credit("2026-12-18T12:59:00.000Z"), allowance: { hermes: { out: true } } });
    expect(stale.ov.plans[0]!.allowance!.stale).toBe(true);
    expect(stale.row.stale).toBe(true);
    expect(stale.row.windows).toHaveLength(1);
    expect(stale.row.note!.text).toBe("plan credit $23.10 when last read (2 h ago); not read since, so hermes waits for a read");
    expect(stale.row.credit).toBe("");
  });

  it("drops 'no usage meter on its page' once the tile has one, and keeps it where it has none", () => {
    const pages = (usageRenewal: string | null) => ({ states: [{ id: "nous:subscription", provider: "nous", kind: "plan" as const, label: "Nous subscription", applies: true, code: "ok", held: false, reads: ["plan", "renewal", "usage"] }], latest: { np: { plan: "Plus", renewsOn: usageRenewal, usage: null, at: "2026-12-18T14:55:00.000Z" } }, thirtyDays: {} });
    expect(view({ pages: pages(null), planCredit: credit("2026-12-18T14:55:00.000Z", 23.10, null) }).row.note).toEqual({ tone: "grey", text: "no usage meter on its page" });
    expect(view({ pages: pages(null), planCredit: credit("2026-12-18T14:55:00.000Z") }).row.note).toBeNull();
  });

  it("keeps 'out of allowance' beside the bar for a fresh credit at the floor", () => {
    const low = view({ planCredit: credit("2026-12-18T14:50:00.000Z", 3, 27), allowance: { hermes: { out: true } } });
    expect(low.row.windows[0]).toMatchObject({ used: 90 });
    expect(low.row.note).toEqual({ tone: "warn", text: "out of allowance" });
  });

  it("counts Nous as read in headroom and the fallback line, and as the tightest window where it is", () => {
    const { ov } = view({ planCredit: credit("2026-12-18T14:55:00.000Z") });
    expect(ov.top.headroom).toEqual({ read: 1, of: 1, tightest: { subscriptionId: "np", window: "monthly", leftPercent: 77 } });
    expect(fallbackLine(ov)).toEqual([{ id: "np", name: "Nous Plus", read: true }]);
    const none = view({}).ov;
    expect(none.top.headroom).toEqual({ read: 0, of: 1 });
    expect(fallbackLine(none)[0]!.read).toBe(false);
  });

  it("is only for a plan whose provider has a verdict page", () => {
    const other = { ...plus, id: "gp", provider: "google", plan: "Google AI Pro", surfaces: ["gemini"] } as unknown as SubscriptionView;
    const ov = buildOverview({ now: NOW, accounts: [], subscriptions: [other], totals: TOTALS, unproven: [], allowance: {}, planCredit: { google: { subscriptionUsd: 1, topupUsd: 1, spentPeriodUsd: 1, at: "2026-12-18T14:55:00.000Z" } } });
    expect(ov.plans[0]!.allowance).toBeUndefined();
  });
});
