/**
 * What a provider's own API says about an account, over time (payments card D1): a balance, a spend, a usage meter.
 *
 * The call is catalog data (`read` in providers.ts): a read-only GET with the key in a header, as a check's is, and a named
 * parser that picks fields out of the JSON. **Nothing of the answer is kept but those fields**: each is checked to be a
 * number, or a word from a short list, or a date, and the note is made here from them, so no provider text, error message
 * or identifier reaches the store, an event or a log. A reading is made only after a check that passed (or said
 * `no_credit`), so only for a provider whose check is proven (service.ts), and `fetch` is injected: a test never calls one.
 *
 * Daemon code only: the key is read for the call and dropped.
 */
import type { PaygMeter, PaygReadingRow, PromoCredit, Store } from "../store/index.ts";
import { CHECK_TIMEOUT_MS, checkHeaders, type CheckFetch } from "./check.ts";
import { consolePagesReading, readSpecOf, type ReadParser } from "./providers.ts";

/** What a parser makes of an answer. */
export interface ParsedReading {
  balanceUsd: number | null;
  spentUsd: number | null;
  period: "day" | "month" | null;
  spentTodayUsd: number | null;
  usageNote: string | null;
  /** Usage meters as data (OpenCode Go); null where the provider states none. */
  meters: PaygMeter[] | null;
}

/** The words a reading that did not work can carry. */
export type ReadCode = "no_reading" | "unreadable" | "unavailable" | "network" | "no_cost_api";

export interface ReadResult extends ParsedReading {
  ok: boolean;
  code: ReadCode | null;
}

const NONE: ParsedReading = { balanceUsd: null, spentUsd: null, period: null, spentTodayUsd: null, usageNote: null, meters: null };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** A number, or a numeric string (DeepSeek and others send amounts as text); null for anything else. */
function amount(v: unknown): number | null {
  if (finite(v)) return v;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return null;
}
const cents = (n: number): number => Math.round(n * 100) / 100;
const usd = (n: number): string => `$${cents(n).toFixed(2)}`;
const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** An ISO time from a provider, re-made from the parsed date so only a date comes through; null when it is not one. */
function isoOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** The subscription tiers HeyGen's own schema lists (SubscriptionTier, developers.heygen.com, read on anon 2026-12-25): the only words of its answer a note may carry. */
const HEYGEN_PLANS = ["free", "starter", "creator", "pro", "team", "enterprise", "business_plus"];

const PARSERS: Record<ReadParser, (body: unknown) => ParsedReading | null> = {
  // {data: {usage, usage_daily, usage_weekly, usage_monthly, limit, limit_remaining, ...}}: credits, UTC windows.
  openrouter(body) {
    const data = record(record(body)?.["data"]);
    if (!data) return null;
    const remaining = amount(data["limit_remaining"]);
    const month = amount(data["usage_monthly"]);
    const day = amount(data["usage_daily"]);
    const week = amount(data["usage_weekly"]);
    if (remaining === null && month === null && day === null) return null;
    const parts: string[] = [];
    if (week !== null) parts.push(`this week ${usd(week)}`);
    const limit = amount(data["limit"]);
    if (limit !== null) parts.push(`limit ${usd(limit)}`);
    return { balanceUsd: remaining === null ? null : cents(remaining), spentUsd: month === null ? null : cents(month), period: month === null ? null : "month", spentTodayUsd: day === null ? null : cents(day), usageNote: parts.length ? parts.join("; ") : null, meters: null };
  },

  // {is_available, balance_infos: [{currency, total_balance, granted_balance, topped_up_balance}]}
  deepseek(body) {
    const infos = record(body)?.["balance_infos"];
    if (!Array.isArray(infos)) return null;
    const entry = infos.map(record).find((i) => i?.["currency"] === "USD");
    const total = amount(entry?.["total_balance"]);
    if (total === null) return null;
    const granted = amount(entry?.["granted_balance"]);
    return { ...NONE, balanceUsd: cents(total), usageNote: granted !== null && granted > 0 ? `of which granted ${usd(granted)}` : null };
  },

  // {code, data: {available_balance, voucher_balance, cash_balance}, status}
  moonshot(body) {
    const data = record(record(body)?.["data"]);
    const available = amount(data?.["available_balance"]);
    if (available === null) return null;
    const voucher = amount(data?.["voucher_balance"]);
    const cash = amount(data?.["cash_balance"]);
    const parts: string[] = [];
    if (cash !== null) parts.push(`cash ${usd(cash)}`);
    if (voucher !== null && voucher > 0) parts.push(`voucher ${usd(voucher)}`);
    return { ...NONE, balanceUsd: cents(Math.max(0, available)), usageNote: parts.length ? parts.join("; ") : null };
  },

  // {stripe_balance (negative: credit left; positive: owed), recent (usage since the last invoice), limit}
  deepinfra(body) {
    const b = record(body);
    const stripe = amount(b?.["stripe_balance"]);
    if (stripe === null) return null;
    const recent = amount(b?.["recent"]);
    const limit = amount(b?.["limit"]);
    const parts: string[] = [];
    if (stripe > 0) parts.push(`owes ${usd(stripe)}`);
    if (recent !== null) parts.push(`${usd(recent)} used since the last invoice`);
    if (limit !== null && limit > 0) parts.push(`spend limit ${usd(limit)}`);
    return { ...NONE, balanceUsd: cents(Math.max(0, -stripe)), usageNote: parts.length ? parts.join("; ") : null };
  },

  // {usage: {rolling|weekly|monthly: {status: "ok"|"rate-limited", percent: 0..100 used, resetsAt}}}: no money in it.
  "opencode-go"(body) {
    const usage = record(record(body)?.["usage"]);
    if (!usage) return null;
    const parts: string[] = [];
    const meters: PaygMeter[] = [];
    for (const name of ["rolling", "weekly", "monthly"] as const) {
      const meter = record(usage[name]);
      const percent = amount(meter?.["percent"]);
      if (!meter || percent === null || percent < 0 || percent > 100) continue;
      const resets = isoOf(meter["resetsAt"]);
      meters.push({ window: name, percent: Math.round(percent), resetsAt: resets });
      parts.push(`${name} ${Math.round(percent)}% used${meter["status"] === "rate-limited" ? " (rate-limited)" : ""}${resets ? `, resets ${resets}` : ""}`);
    }
    return parts.length ? { ...NONE, usageNote: parts.join("; "), meters } : null;
  },
  // Card HG1: GET /v3/users/me, {data: {username, email, first_name, last_name, billing_type, wallet, subscription, usage_based}}. Only the billing fields are read: the name and
  // e-mail are never looked at. `billing_type` says which object is filled. Credits are never dollars: they go in the note as a count. Every word in the note is one of this
  // function's own, or a number, or a date it re-made, or a plan from HeyGen's published list: nothing the answer says reaches the store as text.
  // A usage-based account's `spending_current_usd` is kept as `spentUsd` with no `period`: the answer says nothing of what span it covers (a billing cycle, a month, all time), and a
  // period set by guess would be taken as this month's spend by the totals and the runway.
  heygen: (body) => {
    const data = record(record(body)?.["data"]);
    const type = data?.["billing_type"];
    const count = (v: unknown): number | null => (finite(v) && v >= 0 ? cents(v) : null);
    if (type === "wallet") {
      const wallet = record(data?.["wallet"]);
      const left = finite(wallet?.["remaining_balance"]) ? wallet["remaining_balance"] : null;
      if (left === null) return null;
      if (wallet?.["currency"] === "usd") return { ...NONE, balanceUsd: Math.max(0, cents(left)) };
      if (wallet?.["currency"] === "credits") return { ...NONE, usageNote: `${count(left) ?? 0} credits left` };
      return null;
    }
    if (type === "subscription") {
      const sub = record(data?.["subscription"]);
      const credits = record(sub?.["credits"]);
      const plan = HEYGEN_PLANS.includes(sub?.["plan"] as string) ? (sub?.["plan"] as string) : null;
      const pool = (name: string, label: string): string | null => {
        const p = record(credits?.[name]);
        const left = count(p?.["remaining"]);
        if (left === null) return null;
        const reset = isoOf(p?.["resets_at"]);
        return `${label} ${left} credits${reset ? `, resets ${reset}` : ""}`;
      };
      const parts = [plan ? `plan ${plan}` : null, pool("premium_credits", "premium"), pool("add_on_credits", "add-on")].filter((x): x is string => x !== null);
      return parts.length > (plan ? 1 : 0) ? { ...NONE, usageNote: parts.join("; ") } : null;
    }
    if (type === "usage_based") {
      const u = record(data?.["usage_based"]);
      const spent = count(u?.["spending_current_usd"]);
      const cap = count(u?.["spending_cap_usd"]);
      const included = count(u?.["included_credits"]);
      const left = count(u?.["remaining_credits"]);
      if (spent === null && cap === null && included === null && left === null) return null;
      const parts = [spent !== null ? `spent ${usd(spent)}` : null, cap !== null ? `spend cap ${usd(cap)}` : null, included !== null ? `included ${included} credits` : null, left !== null ? `${left} credits left` : null].filter((x): x is string => x !== null);
      return { ...NONE, spentUsd: spent, usageNote: parts.length ? parts.join("; ") : null };
    }
    return null;
  },
};

/** The parsers' names, for the test that every catalog reader has one. */
export const READ_PARSERS: readonly ReadParser[] = Object.keys(PARSERS) as ReadParser[];

/** Read an answer by a named parser; null when it holds nothing usable. Exported for tests. */
export function parseReading(parser: ReadParser, body: unknown): ParsedReading | null {
  try {
    return PARSERS[parser](body);
  } catch {
    return null;
  }
}

const failed = (code: ReadCode): ReadResult => ({ ...NONE, ok: false, code });

/**
 * One reading of an account's key. Null for a provider with no reader. A 401 or 403 after a check that passed is
 * `no_reading` (this key has no such meter: OpenCode's Zen key against Go's usage route), not a refused key.
 */
export async function readKey(provider: string, key: string, fetcher: CheckFetch): Promise<ReadResult | null> {
  const spec = readSpecOf(provider);
  if (!spec) return null;
  if ("none" in spec) return { ...NONE, ok: false, code: spec.none.code as ReadCode, usageNote: spec.none.note };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const response = await fetcher(spec.url, { method: "GET", headers: checkHeaders(spec, key), redirect: "manual", signal: controller.signal });
    if (response.status === 401 || response.status === 403) return failed("no_reading");
    if (response.status < 200 || response.status >= 300) return failed("unavailable");
    const parsed = parseReading(spec.parse, await response.json().catch(() => null));
    return parsed ? { ...parsed, ok: true, code: null } : failed("unreadable");
  } catch {
    return failed("network");
  } finally {
    clearTimeout(timer);
  }
}

/** A reading is kept again after this long though it has not changed, so a quiet account still shows it was looked at. */
export const READING_REPEAT_MS = 24 * 3_600_000;
/** The window the average daily spend is taken over. */
export const RUNWAY_WINDOW_MS = 7 * 24 * 3_600_000;

const sameReading = (a: PaygReadingRow, b: ParsedReading & { ok: boolean; code: string | null }): boolean =>
  a.ok === b.ok && a.code === b.code && a.balanceUsd === b.balanceUsd && a.spentUsd === b.spentUsd && a.period === b.period && a.spentTodayUsd === b.spentTodayUsd && a.usageNote === b.usageNote && JSON.stringify(a.meters) === JSON.stringify(b.meters);

/** What the readings say of how fast an account is spending and how long its balance lasts. */
export interface Runway {
  /** Average dollars a day over the last seven days, from the drops between balance readings (a rise is a top-up and is not counted). */
  dailySpendUsd: number;
  /** Card PD1: the dollars the balance dropped by in the last 24 hours, from the same readings; 0 where nothing dropped or fewer than two readings lie in it. */
  lastDayUsd: number;
  /** The latest balance divided by that; null while nothing was spent. */
  days: number | null;
}

/** Card PD1: a day's use that is this many times the week's daily average (and at least `JUMP_MIN_USD`) is a jump the average hides. */
export const JUMP_FACTOR = 2;
export const JUMP_MIN_USD = 1;
export const JUMP_WINDOW_MS = 24 * 3_600_000;

/** Card PD1: whether the last day's use stands well above the week's average, so the average must not be the only figure said. */
export const isJump = (r: Pick<Runway, "dailySpendUsd" | "lastDayUsd">): boolean => r.lastDayUsd >= JUMP_MIN_USD && r.lastDayUsd >= JUMP_FACTOR * r.dailySpendUsd;

export class PaygReadings {
  readonly #store: Store;
  /**
   * Card PD1: when each account's reading was last looked at, by account and source. `record` keeps a row only on a change (or after a day), so a row's time is when the
   * value last changed, not when it was last checked. This is kept in memory only: after a restart a figure shows its row's time until its next check, which is only ever the older time.
   */
  readonly #looked = new Map<string, string>();

  /** Card PD1: the figures a row shows on a key's card: its balance, else (the status line shows one) the spend it states. */
  static #shown(row: PaygReadingRow): ("balance" | "spent")[] {
    if (!row.ok) return [];
    return row.balanceUsd !== null ? ["balance"] : row.spentUsd !== null ? ["spent"] : [];
  }

  /** Card PD1: the page a figure is refreshed from: of the provider's console pages whose catalog entry says they state it, the one last seen to state it for this account, else the first. */
  #pageFor(accountId: string, provider: string, figure: "balance" | "spent"): { id: string; at: string | null } | null {
    const pages = consolePagesReading(provider, figure);
    if (!pages.length) return null;
    const seen = pages.map((p) => ({ id: p.id, at: this.#looked.get(`${accountId}|${p.id}|${figure}`) ?? null }));
    return seen.reduce((best, p) => (p.at !== null && (best.at === null || p.at > best.at) ? p : best), seen[0]!);
  }

  /**
   * Card PD1: the pages the figures a card shows are refreshed from, each with when that figure was last seen on it (the row's own time before this process saw it).
   * Empty for a reading made with the key (a check refreshes it) or one not good.
   */
  figurePages(accountId: string, provider: string): { pageId: string; figure: "balance" | "spent"; checkedAt: string }[] {
    const row = this.latest(accountId);
    if (!row || row.source === "api") return [];
    const out: { pageId: string; figure: "balance" | "spent"; checkedAt: string }[] = [];
    for (const figure of PaygReadings.#shown(row)) {
      const page = this.#pageFor(accountId, provider, figure);
      if (page && !out.some((o) => o.pageId === page.id)) out.push({ pageId: page.id, figure, checkedAt: page.at ?? row.at });
    }
    return out;
  }
  constructor(store: Store) {
    this.#store = store;
  }

  /** Keep a reading when it differs from the last one, or the last one is a day old. Whether one was stored. */
  record(accountId: string, result: ReadResult, at: Date): boolean {
    if (result.ok) this.#looked.set(`${accountId}:api`, at.toISOString());
    const last = this.#store.latestPaygReading(accountId, "api");
    if (last && sameReading(last, result) && at.getTime() - Date.parse(last.at) < READING_REPEAT_MS) return false;
    this.#store.addPaygReading({ accountId, at: at.toISOString(), balanceUsd: result.balanceUsd, spentUsd: result.spentUsd, period: result.period, spentTodayUsd: result.spentTodayUsd, usageNote: result.usageNote, meters: result.meters, source: "api", ok: result.ok, code: result.code });
    return true;
  }

  /**
   * A console page's reading (card D2): numbers only, source `page`, kept like an API reading (when it differs, or after a day).
   * It never replaces an API reading: `latest` prefers the API's while that is good.
   */
  recordPage(accountId: string, page: { balanceUsd: number | null; spentUsd: number | null; period: "day" | "month" | null; promo?: PromoCredit[]; note?: string }, at: Date, pageId = "page"): boolean {
    // Card PD1: a figure is seen on the page only when that page stated it: a read that stated no balance moves no balance's time.
    if (page.balanceUsd !== null) this.#looked.set(`${accountId}|${pageId}|balance`, at.toISOString());
    if (page.spentUsd !== null) this.#looked.set(`${accountId}|${pageId}|spent`, at.toISOString());
    const last = this.#store.latestPaygReading(accountId, "page");
    // Promotional credits (card D2 promo): a page that reads them states the whole list; one that does not leaves the last stated list standing, so the cost page's row never hides them.
    const promo = page.promo ?? last?.promo ?? null;
    // Card w2-tinker: what a page says besides its figures (the amount due), shown as the tile's note.
    const note = page.note ?? null;
    const same = last && last.ok && (last.usageNote ?? null) === note && last.balanceUsd === page.balanceUsd && last.spentUsd === page.spentUsd && last.period === page.period && JSON.stringify(last.promo ?? null) === JSON.stringify(promo);
    if (same && at.getTime() - Date.parse(last.at) < READING_REPEAT_MS) return false;
    this.#store.addPaygReading({ accountId, at: at.toISOString(), balanceUsd: page.balanceUsd, spentUsd: page.spentUsd, period: page.period, spentTodayUsd: null, usageNote: note, meters: null, promo: promo && promo.length ? promo : null, source: "page", ok: true, code: null });
    return true;
  }

  /** Card N1: a provider's newest plan-credit reading (its billing page's division of the credit), or null. */
  planCredit(provider: string): { subscriptionUsd: number; topupUsd: number; spentPeriodUsd: number | null; grantedUsd: number | null; at: string } | null {
    const row = this.#store.latestPlanCredit(provider);
    return row ? { subscriptionUsd: row.subscriptionUsd, topupUsd: row.topupUsd, spentPeriodUsd: row.spentPeriodUsd, grantedUsd: row.grantedUsd ?? null, at: row.at } : null;
  }

  /** The reading the view uses: the API's while it is good, else a good page reading, else the API's failure, else the page's. */
  latest(accountId: string): PaygReadingRow | null {
    const api = this.#store.latestPaygReading(accountId, "api");
    if (api?.ok) return api;
    const page = this.#store.latestPaygReading(accountId, "page");
    return page?.ok ? page : (api ?? page);
  }

  /** Card PD1: when a page was last seen to state a figure for an account in this process, or null. For the page's own reading and for tests. */
  seen(accountId: string, pageId: string, figure: "balance" | "spent"): string | null {
    return this.#looked.get(`${accountId}|${pageId}|${figure}`) ?? null;
  }

  /**
   * Card PD1: when the figure `latest` gives was last checked. A reading made with the key: the later of its row's time and the last good check. A page's: the older of
   * the times the figures the card shows were last seen on the pages that state them (a page that stated only the other figure moves nothing), else the row's time.
   */
  checkedAt(accountId: string, provider?: string): string | null {
    const row = this.latest(accountId);
    if (!row) return null;
    if (row.source === "api" || provider === undefined) {
      const seen = this.#looked.get(`${accountId}:api`);
      return seen && row.source === "api" && Date.parse(seen) > Date.parse(row.at) ? seen : row.at;
    }
    const times = this.figurePages(accountId, provider).map((f) => f.checkedAt);
    return times.length ? times.reduce((a, b) => (a < b ? a : b)) : row.at;
  }

  list(opts: { accountId?: string; since?: string; limit?: number } = {}): PaygReadingRow[] {
    return this.#store.paygReadings(opts);
  }

  /** Dollars spent today (UTC) as a provider states them, 0 when its latest reading is not of today or states none. */
  spentToday(accountId: string, now: Date): number {
    const last = this.latest(accountId);
    if (!last?.ok || last.spentTodayUsd === null) return 0;
    return last.at.slice(0, 10) === now.toISOString().slice(0, 10) ? last.spentTodayUsd : 0;
  }

  /** The month's metered spend as a provider states it, null when its latest reading is of an earlier month or states none. */
  spentThisMonth(accountId: string, now: Date): number | null {
    const last = this.latest(accountId);
    if (!last?.ok || last.period !== "month" || last.spentUsd === null) return null;
    return last.at.slice(0, 7) === now.toISOString().slice(0, 7) ? last.spentUsd : null;
  }

  /** The balance's runway from the last seven days of readings; null without two balance readings in them. */
  runway(accountId: string, now: Date): Runway | null {
    // Readings of one source: an API's balance and a page's are not compared with each other.
    const source = this.latest(accountId)?.source;
    // A reading a later one corrected (card P1: voided) is not a balance: the drop from it is no spend.
    const rows = this.#store.paygReadings({ accountId, since: new Date(now.getTime() - RUNWAY_WINDOW_MS).toISOString(), skipVoided: true }).filter((r) => r.ok && r.balanceUsd !== null && r.source === source);
    if (rows.length < 2) return null;
    const first = rows[0]!;
    const last = rows[rows.length - 1]!;
    const spanMs = Date.parse(last.at) - Date.parse(first.at);
    // Less than an hour apart says nothing of a rate.
    if (spanMs < 3_600_000) return null;
    let spent = 0;
    for (let i = 1; i < rows.length; i++) spent += Math.max(0, rows[i - 1]!.balanceUsd! - rows[i]!.balanceUsd!);
    // Readings over less than a day: what was spent in them is the day's, not a rate that goes on (one video five hours after the first reading read as 11.50 dollars a day).
    const dailySpendUsd = (spent / Math.max(spanMs, 86_400_000)) * 86_400_000;
    // The last day alone: each drop counts for the share of its interval that lies in the last 24 hours (a drop across the day's start is spread evenly over its interval).
    const dayStart = now.getTime() - JUMP_WINDOW_MS;
    let lastDay = 0;
    for (let i = 1; i < rows.length; i++) {
      const [t0, t1] = [Date.parse(rows[i - 1]!.at), Date.parse(rows[i]!.at)];
      if (t1 > t0) lastDay += (Math.max(0, rows[i - 1]!.balanceUsd! - rows[i]!.balanceUsd!) * Math.max(0, t1 - Math.max(t0, dayStart))) / (t1 - t0);
    }
    return { dailySpendUsd: cents(dailySpendUsd), lastDayUsd: cents(lastDay), days: dailySpendUsd > 0 ? Math.round((last.balanceUsd! / dailySpendUsd) * 10) / 10 : null };
  }
}
