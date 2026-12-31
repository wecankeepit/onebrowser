/**
 * What the Payments page and the profile document are made from (payments card P2): the subscriptions from config with
 * their allowances, the pay-per-use accounts (the Keychain's and the daemon's own `.env` keys), each one's `usable`, and
 * the hourly provider checks.
 *
 * **No value leaves this module's callers in readable form.** A key is read, from the Keychain or `.env`, for its
 * fingerprint or its check call and dropped; the views carry the fingerprint and the check's short word. The `.env` keys
 * are listed as accounts with `source: "env"`: their value is never moved or shown, they are `shared: false`, and they
 * cannot be switched on until the owner enters the same key in the form (the entered account's fingerprint then
 * matches, and the row says so).
 */
import { groupByBilling } from "./billing.ts";
import type { PaymentsConfig } from "../config/schema.ts";
import { AccountError, type PaygAccount, type PaygAccounts } from "./accounts.ts";
import { checkKey, hasCheck, madeUpKey, type CheckFetch, type CheckResult } from "./check.ts";
import { fingerprintOf, type KeyStore, type PaygProvider } from "./key-store.ts";
import type { SealView, Sealer } from "./seal.ts";
import type { Spend } from "./spend.ts";
import { builtInPlanOrder, BUILT_IN_CROWD_MAX, checkScheme, publishedScheme, SchemeRefused, type SchemeHeld } from "./scheme.ts";
import { catalogIdOf, keysUrlOf, pageUrlOf, perMonthUsd, PROVIDERS, companyName, providerName, publishedKind, readSpecOf, sameProvider } from "./providers.ts";
import type { ChatLog, ChatSnapshot } from "./chat.ts";
import { buildOverview, type Overview, type ProgramLogin } from "./overview.ts";
import type { PlanRefresh } from "./plan-refresh.ts";
import { spendDay } from "./spend.ts";
import { currentSpend, PRINT_RE, publishedSpend } from "./carried.ts";
import { SPEND_CHOICES, type PlanAllowances, type SpendChoice } from "./allowance.ts";
import type { PageReader } from "./pages.ts";
import { readKey, type PaygReadings, type ReadResult } from "./readings.ts";
import type { CarriedPayments } from "./carried.ts";
import type { PaygMeter, PaygReadingRow, PromoCredit, Store } from "../store/index.ts";
import { nextRenewal, type PaygSubscriptions } from "./subscriptions.ts";

/** The daemon's own keys in `.env`, listed with the owner's. */
export const ENV_KEYS: readonly { name: string; id: string; provider: PaygProvider; kind: "inference" | "search" | "media"; label: string }[] = [
  { name: "GEMINI_API_KEY", id: "env-gemini", provider: "google", kind: "inference", label: "Gemini (the daemon's own, .env)" },
  { name: "NOUS_API_KEY", id: "env-nous", provider: "nous", kind: "inference", label: "Nous (the daemon's own, .env)" },
  // A Places lookup, never inference (the manager's amendment, plan c4fba87); no check call.
  { name: "MAPS_API_KEY", id: "env-maps", provider: "other:google-maps-places", kind: "search", label: "Google Maps Places (the daemon's own, .env)" },
];

/** A check is made at most this often per account, besides the one on entry. */
export const CHECK_EVERY_MS = 3_600_000;
/** How often the accounts are looked at for one that is due. */
export const CHECK_SWEEP_MS = 5 * 60_000;
/**
 * Every check is proved to refuse a made-up key (card P2e): at boot, and again after this long. Nous's models list answered
 * ok to any key (measured 2026-12-08), so an "ok" from a check means nothing until its provider has been seen to say no to
 * a key no one holds. A proof that could not be made (the provider unreachable) is tried again after PROOF_RETRY_MS.
 */
export const PROOF_EVERY_MS = 24 * 3_600_000;
export const PROOF_RETRY_MS = 5 * 60_000;
/** The profile is written again after this long though nothing changed, so its `readAt` stays under a day old. */
export const PROFILE_REPUSH_MS = 12 * 3_600_000;
/** How long a published entry read back for an account with no fingerprint is held before the document is looked at again. */
const KEPT_LOOK_EVERY_MS = 10 * 60_000;

export interface AccountView extends Omit<PaygAccount, "provider"> {
  provider: PaygProvider;
  /** Card HG1: the catalog entry the provider is to every lookup (`other:HeyGen` is `heygen`; a catalog id is itself); null where the catalog has none. For the page, which holds no copy of the rule. */
  catalogId: string | null;
  /** `keychain`: entered on the form. `env`: the daemon's own key in `.env`, never moved or shown. */
  source: "keychain" | "env";
  usable: boolean;
  /** Card P4: today's spend has reached the daily cap; `usable` is then false, and the reason is the cap. */
  capped: boolean;
  /** Today's spend (New York's day): the larger of the provider's own figure and bloomwinnow's reports. */
  spentTodayUsd: number;
  /** For an `env` account: the Keychain account that holds the same key (equal fingerprint), if the owner has entered it. */
  enteredAs: string | null;
  /** For an `env` account: the variable's name. */
  envName?: string;
  /** The latest reading from the provider's own API (card D1), or null while none was made. */
  reading: ReadingView | null;
  /** Card P3: whether a sealed copy is in bloomwinnow's cloud, waiting, off or failed (never anything of the key). */
  sealed: SealView;
  /** The balance to count: the reading's, else the check's credit. Null while neither says. */
  balanceUsd: number | null;
  /** Card P4: the month cap the owner gave this entry for bloomwinnow, in dollars; null where none. */
  capPerMonthUsd: number | null;
  /** Card P4: this month's spend (New York's month): the larger of what the provider states and bloomwinnow's reports; null where neither is known, never 0 for unknown. */
  spentMonthUsd: number | null;
  /** The month's metered spend as the provider states it, null where it does not. */
  spentThisMonthUsd: number | null;
  /** Average dollars a day over the last seven days and the days the balance lasts at that; null without two balance readings. */
  dailySpendUsd: number | null;
  runwayDays: number | null;
  /** Card PD1: what the balance dropped by in the last 24 hours; null without a runway. The week's average above can hide a day far over it. */
  lastDayUsd: number | null;
}

/** A reading as the page sees it: the numbers and the note, never an answer of the provider's. */
export interface ReadingView {
  at: string;
  ok: boolean;
  code: string | null;
  balanceUsd: number | null;
  spentUsd: number | null;
  period: "day" | "month" | null;
  spentTodayUsd: number | null;
  usageNote: string | null;
  /** Usage meters as data (OpenCode Go's rolling, weekly and monthly); null where none. */
  meters: PaygMeter[] | null;
  /** Promotional credits a console page states (card D2 promo); absent where none. */
  promo?: PromoCredit[];
  /** Where it came from: the provider's own API, or its account page read in the owner's Chrome (card D2). Absent only in older fixtures: read as `api`. */
  source?: "api" | "page" | "console";
  /** Card PD1: when it was last checked, which is later than `at` while the value has not changed (a row is kept only on a change). Absent in older fixtures: read as `at`. */
  checkedAt?: string;
  /** Card PD1: for a page's reading, the pages the figures the card shows are read from, each with when that figure was last seen on it; empty for a reading made with the key. */
  pages?: { pageId: string; figure: "balance" | "spent"; checkedAt: string }[];
}

const readingView = (r: PaygReadingRow): ReadingView => ({ at: r.at, ok: r.ok, code: r.code, balanceUsd: r.balanceUsd, spentUsd: r.spentUsd, period: r.period, spentTodayUsd: r.spentTodayUsd, usageNote: r.usageNote, meters: r.meters, ...(r.promo && r.promo.length ? { promo: r.promo } : {}) });

export interface SubscriptionView {
  id: string;
  provider: string;
  providerName: string;
  plan: string;
  /** What the owner pays per `interval`, null while the owner has not said. */
  priceUsd: number | null;
  interval: "month" | "year";
  /** The same spread over a month (a yearly plan over twelve); null while the price is unknown. */
  perMonthUsd: number | null;
  renewDay: number | null;
  /** The next renewal, YYYY-MM-DD, for a monthly plan with a renewal day. */
  renews?: string;
  surfaces: string[];
  note: string;
  /** `readAt` (card PY2): when the newest reading behind it was made; absent where no reading's time is known. */
  allowance: { out: boolean; until?: string; note: string; readAt?: string };
}

/** What the page shows at the head: the month's flat fees and the prepay balances providers report. */
export interface Totals {
  /** Subscriptions a month, yearly plans spread; plans with no price are counted in `unpriced`, not guessed. */
  monthlyUsd: number;
  priced: number;
  unpriced: number;
  /** Prepay balances the providers state (openrouter, deepseek), summed, and how many accounts reported one. */
  balanceUsd: number;
  balanceAccounts: number;
  /** Spend this month the providers state (OpenRouter), summed, and how many accounts stated one (card D1). */
  meteredUsd: number;
  meteredAccounts: number;
  /** Over the accounts that have a runway: their balances over their average daily spends, and the shortest single runway; null with none. */
  runwayDays: number | null;
  shortestRunwayDays: number | null;
}

/** The probe route answers this: a check without storing anything. */
export interface ProbeResult {
  /** `ok`, a check's failure word, or `unchecked` for a provider with no check call. */
  word: string;
  balanceUsd?: number;
}

/** A probe is held to this many a minute. */
export const PROBES_PER_MINUTE = 10;

/** An allowance reading kept for a surface: from the heartbeat's `surfaces.<id>.allowance`. */
export type Readings = Record<string, { out: boolean; until?: string; readAt?: string }>;

/** Card PY2: when a surface's allowance was last read: its newest window's time, or the refusal that marked it out. Nothing where neither is known. */
export function readAtOf(allowance: { out: boolean; windows?: readonly { readAt?: string }[] }, refusedAt: string | null): { readAt?: string } {
  const at = [...(allowance.windows ?? []).map((w) => w.readAt), allowance.out ? refusedAt : null].filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t))).map((t) => new Date(t).toISOString()).sort().pop();
  return at ? { readAt: at } : {};
}

export interface PaymentsDeps {
  /** Card PC2: this machine's name, for the notices that are about it. Unset, as before it. */
  node?: () => string;
  /** Card P4: false on a node that stands in for the mini: it takes no plans from its config. */
  importsConfig?: () => boolean;
  /** Card P4: whether payments is a job that moves between nodes (`job-payments` named). Unset, the profile is as before it. */
  travels?: () => boolean;
  /** Card P4: the published profile document; throws where it cannot be read. Looked at only for an account no fingerprint is known for. */
  published?: () => Promise<Record<string, unknown> | null>;
  accounts: PaygAccounts;
  /** The Keychain, read for a check only. */
  keys: KeyStore;
  /** The daemon's `.env` resolver: `resolve("env:NAME")` for a fingerprint or a check. */
  secrets: { resolve(ref: string): Promise<string>; presence(names: readonly string[]): Promise<Record<string, boolean>> };
  /** Only for the one-time import of `payments.subscriptions`. */
  config: () => PaymentsConfig | null;
  subscriptions: PaygSubscriptions;
  /** The allowance readings onebrowser keeps (program surfaces), by surface id. */
  readings: () => Readings;
  /** Each program surface's login mark (card O1), by surface; without it a plan has no program line. */
  programs?: () => Readonly<Record<string, ProgramLogin>>;
  /** What the providers' own APIs say about the accounts, over time (card D1); without it no reading is made. */
  ledger?: PaygReadings;
  /** The chat's log (card C1): onebrowser writes in it first when something new needs the owner. */
  chat?: ChatLog;
  /** Account pages read in the owner's Chrome (card D2): the overview's renewal dates, usage meters and page needs come from it. */
  pages?: PageReader;
  /** The plans' Refresh buttons; without it no plan has one. */
  refresh?: Pick<PlanRefresh, "views">;
  /** Plan allowance windows and the spend choices (card D3b). */
  allowances?: PlanAllowances;
  /** Card P3: the sealed copies' record and pass; without it every key reads as not sealed. */
  sealer?: Sealer;
  /** Card P4: the spend bloomwinnow reports, and the daily cap it enforces; without it today's spend is only what a provider states. */
  spend?: Spend;
  /** Card P4: the store that keeps the owner's saved fallback scheme and month caps; without it neither exists. */
  store?: Store;
  fetch: CheckFetch;
  record?: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  now?: () => number;
  /** Card P4 (multi-node §14.3): why this node makes no proof or check now (`job-payments` is not held here); absent, it does. */
  blocked?: () => string | null;
  /** Card P4: caps and spend an earlier holder of the job reported; none of it loosens this node's own. */
  carried?: CarriedPayments;
}

interface EnvState {
  fingerprint: string | null;
  at: number;
  check: { at: number; result: CheckResult } | null;
  /**
   * PY1: since when this node has known this key: when it was first seen by this process (the process's own start, since a change while the daemon was
   * down cannot be told), or when this node saw it change. A check carried from another node counts for the key only if it was made at or after this.
   */
  since: number;
}

export function allowanceOf(surfaces: readonly string[], readings: Readings): SubscriptionView["allowance"] {
  if (surfaces.length === 0) return { out: false, note: "no surfaces listed for this plan" };
  const known = surfaces.filter((s) => readings[s]);
  const unknown = surfaces.filter((s) => !readings[s]);
  const outs = known.filter((s) => readings[s]!.out);
  const untils = outs.map((s) => readings[s]!.until).filter((u): u is string => !!u).sort();
  const parts: string[] = [];
  for (const s of known) parts.push(readings[s]!.out ? `${s}: out${readings[s]!.until ? ` until ${readings[s]!.until}` : ""}` : `${s}: ok`);
  if (unknown.length) parts.push(`no reading kept for ${unknown.join(", ")}`);
  const until = untils.length ? untils[untils.length - 1] : undefined;
  const readAt = known.map((s) => readings[s]!.readAt).filter((t): t is string => !!t).sort().pop();
  return { out: outs.length > 0, ...(until ? { until } : {}), note: parts.join("; "), ...(readAt ? { readAt } : {}) };
}

/** What a check says while its provider has not been seen to refuse a made-up key: never ok, never usable. */
const UNPROVEN: CheckResult = { ok: false, code: "unproven", creditLeftUsd: null };

/** The entry check's outcome for an account just stored or replaced (card D3c follow-up): words of ours and codes, never the key. */
export interface KeyOutcome {
  /** `accepted`; `accepted_no_credit`; `refused` (unauthorized); `not_run` (the check could not run: its code says why). */
  result: "accepted" | "accepted_no_credit" | "refused" | "not_run";
  code: string | null;
  provider: string;
  providerName: string;
  /** The provider's own key page (a link for the owner), or null. */
  keysUrl: string | null;
  /** The provider's API states the account: its latest reading is good. */
  reading: boolean;
}

export class Payments {
  readonly #deps: PaymentsDeps;
  readonly #env = new Map<string, EnvState>();
  /** When this service was made: a key's first sight in this process counts from it (PY1). */
  readonly #born: number;
  /** The checks running now, by id: a second ask joins the one running (the entry check, then the route that waits for it). */
  readonly #checking = new Map<string, Promise<void>>();
  #probes: number[] = [];
  /** Each provider's proof: when it was made, whether the check refused a made-up key, and the word for why not. */
  readonly #proof = new Map<string, { at: number; proven: boolean; why: string }>();
  readonly #proving = new Map<string, Promise<boolean>>();
  #timer: NodeJS.Timeout | null = null;

  constructor(deps: PaymentsDeps) {
    this.#deps = deps;
    this.#born = deps.now ? deps.now() : Date.now();
  }

  #now(): number {
    return this.#deps.now ? this.#deps.now() : Date.now();
  }

  /** Card P4: each surface's allowance: what an earlier holder heard and has not run out, then what this node hears itself. */
  #readings(): Readings {
    const now = this.#now();
    const before = Object.entries(this.#deps.carried?.state.allowances ?? {}).flatMap(([surface, a]) =>
      a.until !== null && Date.parse(a.until) <= now ? [] : [[surface, { out: a.out, ...(a.until ? { until: a.until } : {}) }] as const],
    );
    return { ...Object.fromEntries(before), ...this.#deps.readings() };
  }

  subscriptions(): SubscriptionView[] {
    const readings = this.#readings();
    const now = new Date(this.#now());
    return this.#deps.subscriptions.list().map((r) => ({
      id: r.id,
      provider: r.provider,
      // The company: a plan is not its paid API.
      providerName: companyName(r.provider),
      plan: r.plan,
      priceUsd: r.priceUsd,
      interval: r.interval,
      perMonthUsd: perMonthUsd(r.priceUsd, r.interval),
      renewDay: r.renewDay,
      ...(r.interval === "month" && r.renewDay ? { renews: nextRenewal(r.renewDay, now) } : {}),
      surfaces: r.surfaces,
      note: r.note,
      allowance: allowanceOf(r.surfaces, readings),
    }));
  }

  async totals(): Promise<Totals> {
    const subs = this.subscriptions();
    const accounts = await this.accounts();
    // Card P1: two keys on one provider account read one billing page and state one balance, counted once.
    const once = groupByBilling(accounts).map((g) => g[0]!);
    const reported = once.filter((a) => a.balanceUsd !== null);
    const metered = accounts.filter((a) => a.spentThisMonthUsd !== null);
    const lasting = once.filter((a) => a.runwayDays !== null && a.dailySpendUsd !== null && a.dailySpendUsd > 0 && a.balanceUsd !== null);
    const lastingSpend = lasting.reduce((sum, a) => sum + (a.dailySpendUsd ?? 0), 0);
    return {
      monthlyUsd: Math.round(subs.reduce((sum, s) => sum + (s.perMonthUsd ?? 0), 0) * 100) / 100,
      priced: subs.filter((s) => s.perMonthUsd !== null).length,
      unpriced: subs.filter((s) => s.perMonthUsd === null).length,
      balanceUsd: Math.round(reported.reduce((sum, a) => sum + (a.balanceUsd ?? 0), 0) * 100) / 100,
      balanceAccounts: reported.length,
      meteredUsd: Math.round(metered.reduce((sum, a) => sum + (a.spentThisMonthUsd ?? 0), 0) * 100) / 100,
      meteredAccounts: metered.length,
      runwayDays: lasting.length ? Math.round((lasting.reduce((sum, a) => sum + (a.balanceUsd ?? 0), 0) / lastingSpend) * 10) / 10 : null,
      shortestRunwayDays: lasting.length ? Math.min(...lasting.map((a) => a.runwayDays!)) : null,
    };
  }

  /**
   * The check call for a key the owner has not stored, answering the word and any balance and keeping nothing: no row,
   * no Keychain item, no event with a value. Ten a minute; the eleventh is `429 paced`.
   */
  async probe(provider: string, key: string): Promise<ProbeResult> {
    if (this.#deps.blocked?.()) return { word: "unchecked" };
    const now = this.#now();
    this.#probes = this.#probes.filter((t) => now - t < 60_000);
    if (this.#probes.length >= PROBES_PER_MINUTE) throw new AccountError(429, "paced", `at most ${PROBES_PER_MINUTE} probes a minute; try again shortly`);
    this.#probes.push(now);
    if (hasCheck(provider) && !(await this.proven(provider))) return { word: "unproven" };
    const result = await checkKey(provider, key, this.#deps.fetch);
    if (!result) return { word: "unchecked" };
    return { word: result.ok ? "ok" : (result.code ?? "unavailable"), ...(result.creditLeftUsd !== null ? { balanceUsd: result.creditLeftUsd } : {}) };
  }

  /** Every account, the owner's first, then the daemon's own `.env` keys that are present. */
  async accounts(): Promise<AccountView[]> {
    const own = this.#deps.accounts.list();
    const env = await this.#envAccounts(own);
    return [...own.map((a) => this.#view(a, "keychain", null)), ...env];
  }

  #view(account: PaygAccount, source: "keychain" | "env", enteredAs: string | null): AccountView {
    const now = new Date(this.#now());
    const ledger = this.#deps.ledger;
    // Spend today: the larger of what the provider states (OpenRouter's usage_daily) and what bloomwinnow's reports add up to (card P4).
    const spent = Math.max(ledger?.spentToday(account.id, now) ?? 0, this.#deps.spend?.spentTodayUsd(account.id) ?? 0);
    // At or over the day's cap the account is not usable, whatever else is true of it; nothing is deleted (a sealed copy stays).
    const monthStated = ledger?.spentThisMonth(account.id, now) ?? null;
    // Card P4: what earlier holders of the job reported spent is never counted down.
    const before = this.#deps.carried?.spent(account.id, spendDay(now));
    const today = Math.max(spent, before?.today ?? 0);
    const month = this.#monthSpent(account.id, monthStated);
    const spentMonth = month === null && (before?.month ?? null) === null ? null : Math.max(month ?? 0, before?.month ?? 0);
    const capped = account.capPerDayUsd !== null && today >= account.capPerDayUsd;
    const underCap = !capped;
    const credit = account.creditLeftUsd === null || account.creditLeftUsd > 0;
    const last = ledger?.latest(account.id) ?? null;
    const runway = ledger?.runway(account.id, now) ?? null;
    return {
      ...account,
      provider: account.provider,
      catalogId: catalogIdOf(account.provider),
      source,
      usable: account.verifiedOk === true && underCap && credit,
      capped,
      spentTodayUsd: today,
      enteredAs,
      sealed: this.#deps.sealer?.view(account, source) ?? (source === "env" ? { state: "local", at: null, word: null } : { state: account.shared ? "off" : "not_shared", at: null, word: null }),
      reading: last ? { ...readingView(last), source: last.source, checkedAt: ledger?.checkedAt(account.id, account.provider) ?? last.at, pages: ledger?.figurePages(account.id, account.provider) ?? [] } : null,
      balanceUsd: last?.ok && last.balanceUsd !== null ? last.balanceUsd : account.creditLeftUsd,
      spentThisMonthUsd: monthStated,
      capPerMonthUsd: this.#deps.store?.paygMonthCaps()[account.id] ?? null,
      spentMonthUsd: spentMonth,
      dailySpendUsd: runway ? runway.dailySpendUsd : null,
      runwayDays: runway ? runway.days : null,
      lastDayUsd: runway ? runway.lastDayUsd : null,
    };
  }

  /** This month's spend: the larger of the provider's own figure and bloomwinnow's reports; null where neither is known (reports off and no figure). */
  #monthSpent(id: string, stated: number | null): number | null {
    const reports = this.#deps.spend?.reading() ? this.#deps.spend.spentMonthUsd(id) : null;
    return reports === null && stated === null ? null : Math.max(reports ?? 0, stated ?? 0);
  }

  /** The `.env` keys this node has been seen to hold (set where the accounts are listed); a key with no check still travels. */
  readonly #envHere = new Set<string>();

  /**
   * Card P4 and PY1: each `.env` key this node holds, for the job's state: its last check here, or all null where it has made none (Maps has no
   * check at all). That a key exists travels with or without a check, so the next holder lists it. A key the last holder had and this node lacks
   * is not here: the state it was carried in keeps it.
   */
  envChecks(): Record<string, { at: string | null; ok: boolean | null; code: string | null; creditUsd: number | null }> {
    return Object.fromEntries(
      ENV_KEYS.flatMap((k) => {
        if (!this.#envHere.has(k.name)) return [];
        const check = this.#env.get(k.name)?.check;
        return [[k.id, check ? { at: new Date(check.at).toISOString(), ok: check.result.ok, code: check.result.code ?? null, creditUsd: check.result.creditLeftUsd } : { at: null, ok: null, code: null, creditUsd: null }] as const];
      }),
    );
  }

  /** An `.env` key's last check as this node knows it: its own, or the one an earlier holder carried; the newer of the two (PY1). */
  #envCheck(key: (typeof ENV_KEYS)[number]): { at: number; ok: boolean; code: CheckResult["code"]; creditUsd: number | null } | null {
    const own = this.#env.get(key.name)?.check;
    const mine = own ? { at: own.at, ok: own.result.ok, code: own.result.code ?? null, creditUsd: own.result.creditLeftUsd } : null;
    const before = this.#deps.carried?.state.env[key.id];
    const at = before?.checkAt ? Date.parse(before.checkAt) : NaN;
    // PY1: a check made before this node last saw the key change (or before this process knew the key) says nothing of it: one extra check, not a wrong claim.
    const theirs = before && before.ok !== null && Number.isFinite(at) && at >= (this.#env.get(key.name)?.since ?? this.#born) ? { at, ok: before.ok, code: (before.code as CheckResult["code"]) ?? null, creditUsd: before.creditUsd } : null;
    return mine && theirs ? (theirs.at > mine.at ? theirs : mine) : (mine ?? theirs);
  }

  async #envAccounts(own: readonly PaygAccount[]): Promise<AccountView[]> {
    const present = await this.#deps.secrets.presence(ENV_KEYS.map((k) => k.name));
    const out: AccountView[] = [];
    for (const key of ENV_KEYS) {
      if (!present[key.name]) {
        // Card P4: a key of the daemon's own that an earlier holder had and this node lacks is still listed, as it stood.
        const before = this.#deps.carried?.state.env[key.id];
        if (!before) continue;
        const at = new Date(this.#now()).toISOString();
        const account: PaygAccount = { id: key.id, provider: key.provider, label: key.label, fingerprint: "", shared: false, capPerDayUsd: null, createdAt: at, updatedAt: at, verifiedAt: before.checkAt, verifiedOk: before.ok, verifiedCode: before.code, creditLeftUsd: before.creditUsd, kind: key.kind, noKey: true };
        out.push({ ...this.#view(account, "env", null), envName: key.name });
        continue;
      }
      const state = await this.#envState(key.name);
      if (!state.fingerprint) {
        this.#envHere.delete(key.name);
        continue;
      }
      this.#envHere.add(key.name);
      const entered = own.find((a) => a.provider === key.provider && a.fingerprint === state.fingerprint) ?? null;
      // PY1: until this node has made its own check, the one an earlier holder carried stands (the newer of the two, always).
      const check = this.#envCheck(key);
      const now = new Date(this.#now()).toISOString();
      const account: PaygAccount = {
        id: key.id,
        provider: key.provider,
        label: key.label,
        fingerprint: state.fingerprint,
        shared: false,
        capPerDayUsd: null,
        createdAt: now,
        updatedAt: now,
        verifiedAt: check ? new Date(check.at).toISOString() : null,
        verifiedOk: check ? check.ok : null,
        verifiedCode: check?.code ?? null,
        creditLeftUsd: check?.creditUsd ?? null,
        kind: key.kind,
      };
      out.push({ ...this.#view(account, "env", entered?.id ?? null), envName: key.name });
    }
    return out;
  }

  /** The fingerprint of an `.env` key, worked out here and kept for a minute; the value is dropped at once. */
  async #envState(name: string): Promise<EnvState> {
    const held = this.#env.get(name);
    if (held && this.#now() - held.at < 60_000) return held;
    let fingerprint: string | null = null;
    try {
      fingerprint = fingerprintOf(await this.#deps.secrets.resolve(`env:${name}`));
    } catch {
      fingerprint = null;
    }
    // PY1: a key seen to change here is a new key: the check of the old one is dropped (the next sweep makes one), and no check made before this
    // moment, here or carried, stands for it. The first sight in this process counts from the process's start.
    const changed = held !== undefined && held.fingerprint !== null && fingerprint !== null && held.fingerprint !== fingerprint;
    const state: EnvState = { fingerprint, at: this.#now(), check: changed ? null : (held?.check ?? null), since: changed ? this.#now() : (held?.since ?? this.#born) };
    this.#env.set(name, state);
    return state;
  }

  /** Published entries kept for accounts no fingerprint is known for, and the accounts already warned of. */
  readonly #kept = new Map<string, { at: number; entry: Record<string, unknown> | null }>();
  readonly #keptSaid = new Set<string>();

  /**
   * The fingerprint an account is published with. A shared account is published with the key that was SEALED (this node's record or an earlier
   * holder's, the newer seal), so a new key's is never published before its copy is written; the copy is written first and the profile follows.
   * With no seal known, or unshared, this node's own. Undefined: no key here and none ever carried.
   */
  #printOf(a: AccountView): string | undefined {
    const record = this.#deps.store?.paygSealed().find((r) => r.accountId === a.id && PRINT_RE.test(r.fingerprint));
    const carried = this.#deps.carried?.sealedPrint(a.id);
    const sealed = record && (!carried || record.sealedAt >= carried.sealedAt) ? record.fingerprint : carried?.fingerprint;
    if (a.noKey) return sealed;
    return a.shared ? (sealed ?? a.fingerprint) : a.fingerprint;
  }

  /**
   * The published entry of an account no fingerprint is known for, left as it is: allowlisted fields only, spend left out (its reading time is not
   * known), and only ever tightened by what this node knows (sharing, usability, the caps). Null where nothing is published for it. An unreadable
   * document throws: no profile is written without the account.
   */
  async #keptEntry(a: AccountView): Promise<Record<string, unknown> | null> {
    const say = (msg: string) => {
      if (this.#keptSaid.has(a.id)) return;
      this.#keptSaid.add(a.id);
      this.#deps.record?.({ level: "warn", type: "payments.profile_entry_kept", msg: `account ${a.id}: ${msg}` });
    };
    let held = this.#kept.get(a.id);
    if (!held || this.#now() - held.at >= KEPT_LOOK_EVERY_MS) {
      let doc: Record<string, unknown> | null;
      try {
        if (!this.#deps.published) throw new Error("no reader");
        doc = await this.#deps.published();
      } catch {
        say("no fingerprint in the job's state and the published profile cannot be read; no profile is written");
        throw new Error("the published profile cannot be read");
      }
      const list = Array.isArray(doc?.["payg"]) ? (doc["payg"] as unknown[]) : [];
      const found = list.find((e): e is Record<string, unknown> => !!e && typeof e === "object" && (e as { id?: unknown }).id === a.id);
      held = { at: this.#now(), entry: found ?? null };
      this.#kept.set(a.id, held);
      say(found ? "no fingerprint in the job's state; its published entry is left as it is" : "no fingerprint in the job's state and nothing is published for it");
    }
    const e = held.entry;
    const print = e?.["fingerprint"];
    if (!e || typeof print !== "string" || !PRINT_RE.test(print)) return null;
    const cap = (e["cap"] ?? {}) as Record<string, unknown>;
    const tighter = (theirs: unknown, ours: number | null) => (typeof theirs !== "number" ? ours : ours === null ? theirs : Math.min(theirs, ours));
    return {
      id: a.id,
      provider: String(e["provider"]),
      kind: String(e["kind"]),
      label: String(e["label"]),
      fingerprint: print,
      shared: e["shared"] === true && a.shared,
      usable: e["usable"] === true && a.usable,
      cap: { perDayUsd: tighter(cap["perDayUsd"], a.capPerDayUsd), perMonthUsd: tighter(cap["perMonthUsd"], a.capPerMonthUsd) },
      verifiedAt: typeof e["verifiedAt"] === "string" ? e["verifiedAt"] : null,
    };
  }

  /** One account's entry in the profile. */
  async #entry(a: AccountView): Promise<Record<string, unknown> | null> {
    const travels = this.#deps.travels?.() ?? false;
    const print = travels || a.noKey ? this.#printOf(a) : a.fingerprint;
    if (!print) return this.#keptEntry(a);
    let cap: Record<string, unknown> = { perDayUsd: a.capPerDayUsd, spentTodayUsd: a.spentTodayUsd, perMonthUsd: a.capPerMonthUsd, spentMonthUsd: a.spentMonthUsd };
    // While the job moves between nodes a spend figure is published only if read in the current UTC day or month (contract §14.3): bloomwinnow
    // takes the larger of it and its own count. Our own `capped` and `usable` stay on New York's day.
    if (this.#deps.store) {
      const now = new Date(this.#now());
      const own = publishedSpend(this.#deps.store, this.#deps.ledger, a.id, now);
      const spend = !travels ? own : currentSpend(own, this.#deps.carried?.published(a.id) ?? null, now);
      // Card PY2: when they were read: today's figure's time where there is one (it is also in this month), else the month's.
      const spentAt = spend.utcDayAt ?? spend.utcMonthAt;
      if (travels) cap = { perDayUsd: a.capPerDayUsd, ...(spend.utcDayUsd === null ? {} : { spentTodayUsd: spend.utcDayUsd }), perMonthUsd: a.capPerMonthUsd, ...(spend.utcMonthUsd === null ? {} : { spentMonthUsd: spend.utcMonthUsd }) };
      if (spentAt !== null) cap["spentAt"] = spentAt;
    }
    return { id: a.id, provider: a.provider, kind: publishedKind(a.provider, a.kind), label: a.label, fingerprint: print, shared: a.shared, usable: a.usable, cap, verifiedAt: a.verifiedAt };
  }

  /** The profile's content (without `readAt`): subscriptions and every account, as proposals/payments-profile.md §2 and §8 give it. */
  async profile(): Promise<{ subscriptions: unknown[]; payg: unknown[]; scheme?: unknown }> {
    const accounts = await this.accounts();
    const scheme = this.#deps.store ? publishedScheme(this.#deps.store.paymentsScheme(), await this.#held()) : null;
    const payg: unknown[] = [];
    for (const account of accounts) {
      const entry = await this.#entry(account);
      if (entry) payg.push(entry);
    }
    return {
      subscriptions: this.subscriptions().map((s) => ({ id: s.id, provider: s.provider, plan: s.plan, priceUsd: s.priceUsd, interval: s.interval, surfaces: s.surfaces, allowance: s.allowance, ...(s.renews ? { renews: s.renews } : {}) })),
      payg,
      // Card P4: only what the owner saved with the owner's own press; before that, bloomwinnow keeps its built-in order.
      ...(scheme ? { scheme } : {}),
    };
  }

  /* ---------- the fallback scheme for bloomwinnow (card P4) ---------- */

  async #held(): Promise<SchemeHeld> {
    const accounts = await this.accounts();
    return { plans: this.subscriptions().map((s) => s.id), accounts: Object.fromEntries(accounts.map((a) => [a.id, { shared: a.shared && a.source === "keychain", label: a.label }])) };
  }

  /**
   * What the page draws: the saved scheme where the owner saved one, else bloomwinnow's built-in order (`set: false`, never published). Plans in order, the paid
   * entries in order with their month spend and cap, and the shared keys still on offer.
   */
  async schemeView(): Promise<{ set: boolean; setAt: string | null; crowdMax: number; plans: string[]; paid: { id: string; provider: string; label: string; usable: boolean; spentMonthUsd: number | null; capPerMonthUsd: number | null }[]; offered: { id: string; provider: string; label: string; usable: boolean; spentMonthUsd: number | null; capPerMonthUsd: number | null }[] }> {
    const store = this.#deps.store;
    if (!store) throw new AccountError(503, "no_store", "the order cannot be kept");
    const [held, accounts] = [await this.#held(), await this.accounts()];
    const subs = this.subscriptions();
    const saved = publishedScheme(store.paymentsScheme(), held);
    const row = (a: AccountView) => ({ id: a.id, provider: a.provider, label: a.label, usable: a.usable, spentMonthUsd: a.spentMonthUsd, capPerMonthUsd: a.capPerMonthUsd });
    const inOrder = saved ? saved.tiers.flatMap((t) => (t.kind === "sub" ? t.plans : [])) : [];
    // Plans bought since the owner saved are added at the end, so every plan is on the page.
    const plans = saved ? [...inOrder, ...subs.map((s) => s.id).filter((id) => !inOrder.includes(id))] : builtInPlanOrder(subs);
    const paidIds = saved ? saved.tiers.flatMap((t) => (t.kind === "paid" ? [t.entry] : [])) : [];
    const byId = new Map(accounts.map((a) => [a.id, a]));
    return {
      set: saved !== null,
      setAt: saved?.setAt ?? null,
      crowdMax: saved?.crowdMax ?? BUILT_IN_CROWD_MAX,
      plans,
      paid: paidIds.flatMap((id) => (byId.has(id) ? [row(byId.get(id)!)] : [])),
      offered: accounts.filter((a) => a.shared && a.source === "keychain" && !paidIds.includes(a.id)).map(row),
    };
  }

  /** The owner's Save press: validate the whole scheme, then keep it with its month caps. Throws a refusal in plain words; nothing is kept then. */
  async saveScheme(body: unknown): Promise<Awaited<ReturnType<Payments["schemeView"]>>> {
    const store = this.#deps.store;
    if (!store) throw new AccountError(503, "no_store", "the order cannot be kept");
    let checked;
    try {
      checked = checkScheme(body, await this.#held());
    } catch (error) {
      if (error instanceof SchemeRefused) throw new AccountError(400, error.code, error.message);
      throw error;
    }
    store.savePaymentsScheme({ tiers: checked.tiers, crowdMax: checked.crowdMax }, checked.caps, new Date(this.#now()).toISOString());
    this.#deps.record?.({ level: "info", type: "payments.scheme_saved", msg: `the fallback order for the paired service was saved: ${checked.tiers.length} tier${checked.tiers.length === 1 ? "" : "s"}, crowd ${checked.crowdMax}` });
    return this.schemeView();
  }

  /* ---------- checks ---------- */

  /** Check one account now (on entry), or an `.env` key by its id. Never throws; the result is recorded as a short word. */
  check(id: string): Promise<void> {
    if (this.#deps.blocked?.()) return Promise.resolve();
    const running = this.#checking.get(id);
    if (running) return running;
    const run = this.#check(id).finally(() => this.#checking.delete(id));
    this.#checking.set(id, run);
    return run;
  }

  async #check(id: string): Promise<void> {
    const env = ENV_KEYS.find((k) => k.id === id);
    if (env) {
      if (!hasCheck(env.provider)) return;
      let result: CheckResult | null;
      try {
        if (await this.proven(env.provider)) {
          const value = await this.#deps.secrets.resolve(`env:${env.name}`);
          result = await checkKey(env.provider, value, this.#deps.fetch);
          if (result) result = await this.#withReading(id, env.provider, value, result);
        } else result = UNPROVEN;
      } catch {
        return;
      }
      if (!result) return;
      const state = await this.#envState(env.name);
      state.check = { at: this.#now(), result };
      this.#noteCheck(id, env.provider, result);
      return;
    }
    let account: PaygAccount;
    try {
      account = this.#deps.accounts.get(id);
    } catch {
      return;
    }
    // Card P4: no key on this machine: the last check stands as the node that has the key made it.
    if (account.noKey || !hasCheck(account.provider)) return;
    let result: CheckResult | null;
    try {
      const value = await this.#deps.keys.get(id);
      if (value === null) result = { ok: false, code: "keychain", creditLeftUsd: null };
      else if (await this.proven(account.provider)) {
        result = await checkKey(account.provider, value, this.#deps.fetch);
        if (result) result = await this.#withReading(id, account.provider, value, result);
      } else result = UNPROVEN;
    } catch {
      result = { ok: false, code: "keychain", creditLeftUsd: null };
    }
    if (!result) return;
    this.#deps.accounts.recordCheck(id, result, new Date(this.#now()));
    this.#noteCheck(id, account.provider, result);
  }

  /**
   * After a check that passed (or said no credit), the provider's own reading of the account (card D1), kept when it changed.
   * Where the provider's balance is what lets a key be used at all (`gates`: Moonshot) and the check stated none, the balance
   * becomes the check's credit, so a key with nothing left is `no_credit`. A reading never makes a check fail otherwise.
   */
  async #withReading(id: string, provider: string, key: string, result: CheckResult): Promise<CheckResult> {
    const ledger = this.#deps.ledger;
    if (!ledger || (!result.ok && result.code !== "no_credit")) return result;
    let reading: ReadResult | null;
    try {
      reading = await readKey(provider, key, this.#deps.fetch);
    } catch {
      return result;
    }
    if (!reading) return result;
    try {
      if (ledger.record(id, reading, new Date(this.#now()))) {
        this.#deps.record?.({ level: reading.ok ? "info" : "warn", type: "payments.reading", msg: `account ${id} (${provider}): ${reading.ok ? "read" : reading.code}` });
      }
    } catch {
      // a reading that could not be kept is looked at again at the next check
    }
    const spec = readSpecOf(provider);
    const gates = spec !== null && !("none" in spec) && spec.gates === true;
    if (gates && result.ok && reading.ok && reading.balanceUsd !== null && result.creditLeftUsd === null) {
      return reading.balanceUsd <= 0 ? { ok: false, code: "no_credit", creditLeftUsd: reading.balanceUsd } : { ok: true, code: null, creditLeftUsd: reading.balanceUsd };
    }
    return result;
  }

  /**
   * What the owner chose for a provider whose API gives no spend through a key (card D3b): let onebrowser read the console, or a billing
   * export. Only a note kept in the store; nothing acts on it yet, and the overview says so.
   */
  async choose(provider: unknown, choice: unknown): Promise<{ provider: string; choice: SpendChoice }> {
    if (typeof provider !== "string" || !SPEND_CHOICES.includes(choice as SpendChoice)) throw new AccountError(400, "bad_choice", `give a provider and a choice, one of: ${SPEND_CHOICES.join(", ")}`);
    const accounts = await this.accounts();
    if (!accounts.some((a) => a.provider === provider && a.reading?.code === "no_cost_api")) throw new AccountError(400, "no_choice_to_make", "that provider's key gives a spend reading, or there is no key of it: there is nothing to choose");
    if (!this.#deps.allowances) throw new AccountError(503, "no_store", "the choice cannot be kept");
    this.#deps.allowances.choose(provider, choice as SpendChoice, new Date(this.#now()));
    return { provider, choice: choice as SpendChoice };
  }

  /** The integrated view (card D3): made from the store and the allowance readings onebrowser keeps; no provider is called. */
  async overview(): Promise<Overview> {
    const [accounts, totals] = [await this.accounts(), await this.totals()];
    const now = new Date(this.#now());
    const pages = this.#deps.pages;
    const states = pages ? await pages.pages() : [];
    const spendStrangers = this.#deps.spend?.unexplained(accounts.map((a) => a.id)) ?? [];
    const nousCredit = this.#deps.ledger?.planCredit("nous") ?? null;
    const built = buildOverview({ now, ...(this.#deps.node ? { node: this.#deps.node() } : {}), accounts, ...(spendStrangers.length ? { spendStrangers } : {}), subscriptions: this.subscriptions(), totals, unproven: this.unproven(), allowance: this.#readings(), ...(this.#deps.programs ? { programs: this.#deps.programs() } : {}), planAllowance: this.#deps.allowances?.latest() ?? {}, planAllowanceAll: this.#deps.allowances?.bySource() ?? {}, choices: this.#deps.allowances?.choices() ?? {}, ...(nousCredit ? { planCredit: { nous: nousCredit } } : {}), ...(pages ? { pages: { states: states.map((state) => ({ ...state, url: pageUrlOf(state.id) ?? undefined })), ...pages.planReadings(now) } } : {}), refresh: { blocked: this.#deps.blocked?.() ?? null, listed: (id: string) => pages?.listed(id) ?? false }, ...(this.#deps.refresh ? { planRefresh: this.#deps.refresh.views(accounts, states) } : {}) });
    return { ...built, keysSharedByDefault: this.#deps.config()?.keys_shared_by_default === true };
  }

  /** What the chat model is given (card C1): the overview and the accounts' settings, with no key, fingerprint or provider text. */
  async chatSnapshot(): Promise<ChatSnapshot> {
    const [overview, accounts] = [await this.overview(), await this.accounts()];
    return { overview, accounts: accounts.map((a) => ({ id: a.id, provider: a.provider, label: a.label, kind: a.kind, word: overview.payg.find((p) => p.id === a.id)?.word ?? "unchecked", capPerDayUsd: a.capPerDayUsd, shared: a.shared, source: a.source })) };
  }

  /** Card PC1: why this node does not run payments now (`job-payments` is held elsewhere, or the holds are not up), or null; the conversation is written only where it runs. */
  chatBlocked(): string | null {
    return this.#deps.blocked?.() ?? null;
  }

  /** Tell the chat of each new act item, and of each that is gone (card C1); how many of each. */
  async syncChat(): Promise<{ opened: number; resolved: number }> {
    if (!this.#deps.chat) return { opened: 0, resolved: 0 };
    // Card PC1 (contract multi-node §14.3a): only the holder adds to the conversation. A node that does not run payments now takes in what the holder wrote and says nothing of its own.
    if (this.#deps.blocked?.()) return { opened: 0, resolved: 0 };
    return this.#deps.chat.sync((await this.overview()).needsYou, this.#deps.node ? { node: this.#deps.node() } : {});
  }

  /**
   * Check one account now, at the owner's button (card C1): paced with the probe (ten a minute), and answered with the account as it
   * stands after. A provider's proof is not repeated for it. 404 for an id that is not an account.
   */
  async recheck(id: string): Promise<AccountView> {
    if (!(await this.accounts()).some((a) => a.id === id)) throw new AccountError(404, "no_such_account", "there is no such account");
    const now = this.#now();
    this.#probes = this.#probes.filter((t) => now - t < 60_000);
    if (this.#probes.length >= PROBES_PER_MINUTE) throw new AccountError(429, "paced", `at most ${PROBES_PER_MINUTE} checks a minute; try again shortly`);
    this.#probes.push(now);
    await this.check(id);
    return (await this.accounts()).find((a) => a.id === id)!;
  }

  /** The service's own clock, for a caller that must stamp something before a key is stored (the entry check's outcome compares against it). */
  clock(): Date {
    return new Date(this.#now());
  }

  /**
   * Card D3c follow-up: what the entry check said of an account just stored or replaced, in codes and numbers and never a key: waits for the check that
   * entry started (at most `waitMs`), then states whether the provider accepted it, why not, and whether a reading came in after `since`.
   */
  async keyOutcome(id: string, since: Date, waitMs = 25_000): Promise<KeyOutcome> {
    // The entry check is the one running, joined, never a second call to the provider; none running means it has finished (or never could run).
    const running = this.#checking.get(id) ?? Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = await Promise.race([running.then(() => true), new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), waitMs); })]);
    if (timer) clearTimeout(timer);
    const account = (await this.accounts()).find((a) => a.id === id);
    const provider = account?.provider ?? "";
    const base = { provider, providerName: providerName(provider), keysUrl: keysUrlOf(provider) };
    if (!account) return { ...base, result: "not_run", code: "missing", reading: false, keysUrl: null };
    if (!done) return { ...base, result: "not_run", code: "pending", reading: false };
    // The latest reading is good: the check just passed and the reading right after it was kept (an unchanged reading is not stored again, so its time is not tested).
    const reading = account.reading?.ok === true;
    // A check from before this key was stored says nothing of it.
    if (account.verifiedAt === null || Date.parse(account.verifiedAt) < since.getTime()) return { ...base, result: "not_run", code: hasCheck(provider) ? "unchecked" : "untestable", reading: false };
    if (account.verifiedOk === true) return { ...base, result: "accepted", code: null, reading };
    if (account.verifiedOk === false && account.verifiedCode === "unauthorized") return { ...base, result: "refused", code: "unauthorized", reading: false };
    if (account.verifiedOk === false && account.verifiedCode === "no_credit") return { ...base, result: "accepted_no_credit", code: "no_credit", reading };
    return { ...base, result: "not_run", code: account.verifiedCode ?? (hasCheck(provider) ? "unchecked" : "untestable"), reading: false };
  }

  /** What the providers' APIs said about an account (or all), oldest first (card D1). */
  readings(opts: { accountId?: string; since?: string; limit?: number } = {}): (ReadingView & { account: string })[] {
    return (this.#deps.ledger?.list(opts) ?? []).map((r) => ({ account: r.accountId, ...readingView(r) }));
  }

  #noteCheck(id: string, provider: string, result: CheckResult): void {
    this.#deps.record?.({ level: result.ok ? "info" : "warn", type: "payments.check", msg: `account ${id} (${provider}): ${result.ok ? "ok" : result.code}` });
  }

  /** Every account whose last check is over an hour old (or none yet), one after the other. */
  async sweep(): Promise<void> {
    if (this.#deps.blocked?.()) return;
    const now = this.#now();
    const due = (at: string | null) => at === null || now - Date.parse(at) >= CHECK_EVERY_MS;
    for (const account of this.#deps.accounts.list()) if (hasCheck(account.provider) && due(account.verifiedAt)) await this.check(account.id);
    for (const key of ENV_KEYS) {
      if (!hasCheck(key.provider)) continue;
      const present = (await this.#deps.secrets.presence([key.name]))[key.name];
      if (!present) continue;
      // PY1: an earlier holder's check counts as the last: a hand-over there and back makes no call that was not due.
      const last = this.#envCheck(key)?.at ?? null;
      if (last === null || now - last >= CHECK_EVERY_MS) await this.check(key.id);
    }
  }

  /**
   * Whether a provider's check has been seen to refuse a made-up key within the last day. The first call for a provider makes
   * the proof (one call, no key of anyone's); concurrent calls share it. A provider with no check has nothing to prove.
   */
  async proven(named: string, force = false): Promise<boolean> {
    if (!hasCheck(named)) return true;
    // Card HG1: a proof is of the catalog's check, whatever name the account carries (`other:HeyGen` is `heygen`), so it is made, kept and renewed once.
    const provider = catalogIdOf(named) ?? named;
    if (this.#deps.blocked?.()) return false;
    const held = this.#proof.get(provider);
    const age = held ? this.#now() - held.at : Infinity;
    if (!force && held && age < (held.proven ? PROOF_EVERY_MS : held.why === "unavailable" || held.why === "network" ? PROOF_RETRY_MS : PROOF_EVERY_MS)) return held.proven;
    const running = this.#proving.get(provider);
    if (running) return running;
    const run = this.#prove(provider).finally(() => this.#proving.delete(provider));
    this.#proving.set(provider, run);
    return run;
  }

  async #prove(provider: string): Promise<boolean> {
    const before = this.#proof.get(provider)?.proven;
    const result = await checkKey(provider, madeUpKey(provider), this.#deps.fetch);
    const proven = result?.code === "unauthorized";
    const why = proven ? "refused a made-up key" : result === null ? "no check" : result.ok ? "accepted a made-up key" : (result.code ?? "unavailable");
    this.#proof.set(provider, { at: this.#now(), proven, why });
    if (!proven) this.#deps.record?.({ level: "warn", type: "payments.proof", msg: `provider ${provider}: unproven (${why})` });
    // A change of state is carried to the accounts at once, not at their next hourly check.
    void this.#recheck(provider, proven, before);
    return proven;
  }

  /**
   * Check again, now, the accounts of a provider whose proof says they are wrong: an `ok` kept from before it was unproven, or an
   * `unproven` kept from before it was proven. They would otherwise wait for their hourly check.
   */
  async #recheck(provider: string, proven: boolean, before: boolean | undefined): Promise<void> {
    try {
      for (const account of this.#deps.accounts.list()) {
        if (!sameProvider(account.provider, provider)) continue;
        if (proven ? account.verifiedCode === "unproven" : account.verifiedCode !== "unproven") await this.check(account.id);
      }
      if (proven && before !== false) return;
      for (const key of ENV_KEYS) if (key.provider === provider && (await this.#deps.secrets.presence([key.name]))[key.name]) await this.check(key.id);
    } catch {
      // the next sweep looks again
    }
  }

  /** Prove every catalog check now; one event says how many held. Run at boot and then daily by the sweep. */
  async proveAll(): Promise<void> {
    if (this.#deps.blocked?.()) return;
    const ids = PROVIDERS.filter((p) => p.check !== null).map((p) => p.id);
    for (const id of ids) await this.proven(id, true);
    const bad = ids.filter((id) => !this.#proof.get(id)?.proven);
    this.#deps.record?.({ level: bad.length ? "warn" : "info", type: "payments.proof", msg: `${ids.length - bad.length} of ${ids.length} checks proved to refuse a made-up key${bad.length ? `; unproven: ${bad.join(", ")}` : ""}` });
  }

  /** The providers whose check is not proven, for the page and the totals: id and the word for why. */
  unproven(): { provider: string; why: string }[] {
    return [...this.#proof].filter(([, p]) => !p.proven).map(([provider, p]) => ({ provider, why: p.why }));
  }

  start(): void {
    if (this.#timer) return;
    // Card L3a: no `payments` block, no payments: the proof calls to every provider, the sweep of keys and the chat sync are the mini's, and a node
    // without the block (a scratch start, a Linux node) makes none of them. A change of the config takes a restart.
    if (!this.#deps.config()) return;
    // Config's plans, taken into the store once (the page is where they are kept after that). Card P4: not on a node that stands in for the mini,
    // whose plans come from the job's state: an import here would be newer than the mini's own entry and replace it.
    const configured = this.#deps.importsConfig?.() === false ? undefined : this.#deps.config()?.subscriptions;
    if (configured?.length) this.#deps.subscriptions.importConfig(configured);
    const run = () => void this.sweep().catch(() => undefined);
    // The checks are proved first (every provider with one, a call each), then looked at: a first look soon after boot, then
    // at the sweep's pace; each account is held to once an hour by `sweep`, each proof to once a day.
    setTimeout(() => void this.proveAll().catch(() => undefined), 5_000).unref();
    setTimeout(run, 30_000).unref();
    // Card C1: what needs the owner is told in the chat soon after boot, then at the sweep's pace.
    setTimeout(() => void this.syncChat().catch(() => undefined), 45_000).unref();
    this.#timer = setInterval(() => {
      void this.syncChat().catch(() => undefined);
      const stale = [...this.#proof.values()].some((p) => this.#now() - p.at >= PROOF_EVERY_MS);
      if (stale) void this.proveAll().catch(() => undefined);
      run();
    }, CHECK_SWEEP_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

export { AccountError };
