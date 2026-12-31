/**
 * The integrated view (payments card D3): one view model of what the owner pays for, how much of it is left and what needs
 * the owner, made from what the store already holds and nothing else: no provider is called to build it. The page draws it, and a later
 * card (C1, the chat) hands the same snapshot to its model, so it carries no key, no fingerprint and no provider text: only
 * words and numbers the daemon made.
 *
 * A pure function of its input (`buildOverview`), so it is tested on fixtures and any user's onebrowser can have it.
 */
import { groupByBilling } from "./billing.ts";
import { hasCheck } from "./check.ts";
import { catalogIdOf, companyName, GOOGLE_EXPORT_URL, keysUrlOf, keyTilePageOf, planTilePageOf, planVerdictPageOf, providerName, readSpecOf, sameProvider } from "./providers.ts";
import { isJump } from "./readings.ts";
import type { PlanRefreshSource } from "./plan-refresh.ts";
import { isGeminiGroup } from "../programs/windows.ts";
import { resetPassed } from "../ui/payments-view.js";
import type { SealView } from "./seal.ts";
import type { AccountView, Readings, SubscriptionView, Totals } from "./service.ts";
import type { AllowanceExtras, AllowanceWindow, PlanAllowanceRow } from "../store/index.ts";
import { PLAN_CREDIT_FLOOR_USD, PLAN_CREDIT_FRESH_MS, planCreditMonth, type PlanCreditMonth } from "./plan-credit.ts";

/** A runway under this many days is something to act on. */
export const LOW_RUNWAY_DAYS = 14;
/** A meter at this percent or more is near its limit. */
export const NEAR_LIMIT_PERCENT = 80;
/** A renewal within this many days is worth a line. */
export const RENEWAL_SOON_DAYS = 7;

/** A plan with under this percent of its allowance used over 30 days of readings is worth a line (card D2). */
export const PLAN_UNUSED_PERCENT = 5;

/** Heard from the account itself within this many hours is "connected" (card D3b). */
export const CONNECTED_HOURS = 48;
/** A plan's allowance reading older than this many hours is shown as stale (card D3b). */
export const STALE_HOURS = 24;

export type NeedKind = "permission" | "refused" | "no_credit" | "low_runway" | "near_limit" | "renewal_soon" | "unproven" | "untestable" | "no_reading" | "signed_out" | "program_signed_out" | "challenge" | "key_on_page" | "plan_unused" | "promo_expiring" | "unexplained";

export interface NeedsYou {
  /** Stable: the kind and what it is about, so a client can tell a new item from one it has seen. */
  id: string;
  kind: NeedKind;
  /** `act`: something the owner can do now. `info`: something the owner should know. */
  severity: "act" | "info";
  text: string;
  accountId?: string;
  subscriptionId?: string;
  /** Card D3c: the one address where the next step is done, opened in a new tab (a catalog page, a provider's key page); absent where there is none. */
  href?: string;
}

/** One meter of a plan: a program surface's allowance (out or not, no percent) or a provider's usage window (a percent). */
export interface PlanMeter {
  /** A program surface (`claude.ai`, `codex`), or... */
  surface?: string;
  /** ...a provider's usage window (`rolling`, `weekly`, `monthly`). */
  window?: string;
  /** How much is used, 0 to 100; null where the source says only whether the allowance is out. */
  percent: number | null;
  state?: "ok" | "out";
  /**
   * Card P2: the surface is out only because onebrowser has no fresh reading of the plan credit (hermes runs on Nous plan credit and waits for the billing page to be
   * read again), not because the credit is low. `creditUsd` and `at` are the last reading's plan credit and time; absent while the page was never read.
   */
  waitingForRead?: { creditUsd?: number; at?: string };
  resetsAt?: string;
  /** `program`: the allowance onebrowser keeps for a surface. `api`: a provider's own usage route. `page`: the provider's account page, read in the owner's Chrome (card D2). */
  source: "program" | "api" | "page";
}

/** A program's own sign-in as the daemon last marked it (card O1): from the program service, by surface; a program not installed is absent. */
export interface ProgramLogin {
  signedOut: boolean;
  /** When the mark last changed (ISO); present only while signed out. */
  since?: string;
  /** What the owner types in a terminal on the mini to sign it in; absent where the program has no such command (Antigravity). */
  signIn?: string;
}

/** A plan's program line (card O1): the plan's program surface and whether its login stands. */
export interface PlanProgram {
  surface: string;
  signedOut: boolean;
  since?: string;
}

export type ChannelReason = "refused" | "unproven" | "untestable" | "no_reader" | "no_cost_api" | "stale" | "signed_out" | "permission" | "challenge" | "held" | "not_read_yet" | "no_meter" | "no_key";

/**
 * Card D3b: whether onebrowser has an account-level channel to a key or a plan. Connected means it heard from the account itself in the
 * last 48 hours: an API reading, a program's meter, or a reading of the account page. A key that only passes its check is not connected.
 */
export interface Channel {
  connected: boolean;
  via?: "api" | "program" | "page";
  heardAt?: string;
  /** Why not (a word), and whose move it is: the owner's, or onebrowser's. */
  reason?: ChannelReason;
  move?: "you" | "onebrowser";
  /** One short sentence: what the move is. */
  fix?: string;
  /** Card D3c: the address where the move is done (a link that opens in a new tab). */
  href?: string;
  /** For a provider that gives no spend through a key: what the owner chose, once the owner has. */
  choice?: "console" | "export";
}

/** One of a plan's several meters, under its own name and with its own time. */
export interface AllowancePart {
  name: string;
  at: string;
  source: "program" | "page";
  windows: AllowanceWindow[];
  stale: boolean;
}

/** A plan's allowance as last read, window by window (card D3b). */
export interface PlanAllowance {
  at: string;
  source: "program" | "page";
  windows: AllowanceWindow[];
  extras: AllowanceExtras;
  /** Read more than 24 hours ago. */
  stale: boolean;
  /** Where the plan has several meters (Google: the Gemini app's and Antigravity's): each, for its row. `windows` are then those that count for programs, and may be none. */
  parts?: AllowancePart[];
}

export interface Overview {
  at: string;
  /** Card OS1: `payments.keys_shared_by_default`, for the boxes of the page's forms that add a key. */
  keysSharedByDefault?: boolean;
  top: {
    /** How many plans and keys onebrowser heard from in the last 48 hours, of how many it holds (card D3b). */
    connected: { n: number; of: number };
    /** Plans whose allowance has been read, of all plans, and the tightest window among them (card D3b). */
    headroom: { read: number; of: number; tightest?: { subscriptionId: string; window: string; leftPercent: number } };
    /** Plan ids, the plan with the most headroom per day until reset first, unread plans last. Shown only: nothing routes by it. */
    fallbackOrder: string[];
    /** Plans a month plus the metered spend this month. */
    monthUsd: number;
    plansUsd: number;
    meteredUsd: number;
    /** The sum of the latest balances the providers state. */
    prepaidUsd: number;
    shortestRunway: { accountId: string; days: number } | null;
    /** The next renewal of a plan with a renewal day; null until onebrowser reads dates (card D2) or the owner gave one. */
    nextRenewal: { subscriptionId: string; plan: string; date: string } | null;
  };
  needsYou: NeedsYou[];
  plans: { id: string; provider: string; plan: string; priceUsd: number | null; interval: "month" | "year"; renews: string | null; meters: PlanMeter[]; channel: Channel; allowance?: PlanAllowance; /** How its usage can be read now (`POST /api/payments/subscriptions/:id/refresh`); absent where it cannot. */ refresh?: PlanRefreshSource[]; program?: PlanProgram; /** Card P1: the provider's own page that explains this tile, opened by the owner in a new tab; absent where the catalog names none. */ pageUrl?: string; /** Card P1b: the page the tile's verdict is read from, which the owner may have read now (`POST /api/payments/pages/:id/read`); absent where no page states one. */ readPageId?: string; /** Card P1c: that page's name for the button's words ("Nous billing"). */ readPageLabel?: string; /** Card P1c: the plan credit last read from it (whenever there is a reading, fresh or stale): the tile shows it with its age. */ planCredit?: { subscriptionUsd: number; topupUsd: number; spentPeriodUsd: number | null; at: string; /** Where hermes stops (`PLAN_CREDIT_FLOOR_USD`). */ floorUsd: number; /** The plan's own month (`planCreditMonth`); absent where the reading doesn't say. */ month?: PlanCreditMonth } }[];
  payg: {
    id: string;
    provider: string;
    label: string;
    kind: "inference" | "search" | "media";
    /** `keychain`, or `env` for the daemon's own key in `.env`, which only the owner can remove, by hand. */
    source: "keychain" | "env";
    /** Card P4: no key on this machine; another node holds it. */
    noKey?: boolean;
    channel: Channel;
    /** `ok`, a check's failure word, `unchecked` before the first check, or `untestable` for a provider with no check. */
    word: string;
    usable: boolean;
    /** Card P4: why it is not usable, where that is the daily cap (`cap`); absent otherwise (the word says the rest). */
    reason?: "cap";
    balanceUsd?: number;
    spentMonthUsd?: number;
    spentTodayUsd?: number;
    runwayDays?: number;
    /** Card P1: the provider's own page that explains this tile (its console balance page, else its key page), opened by the owner in a new tab; absent where none. */
    pageUrl?: string;
    /** Why the latest reading failed, a short word (`no_cost_api`, `no_reading`, ...). */
    readingCode?: string;
    /** Card P3: whether a sealed copy is in bloomwinnow's cloud; a state and a time, never anything of the key. */
    sealed?: SealView;
    /** Card HG1: the provider's own words of what the key shows besides a balance (credits, plan, spend cap), made by the reader from numbers and dates only, with a time as a date in words; absent where the reading has none. */
    note?: string;
    /** Card PD1: when the figure was last checked (later than its reading's time while the value held still); absent without a reading. */
    checkedAt?: string;
    /** Card PD1: how this figure can be refreshed from this node now; absent where it cannot (`noRefresh` says why) or has no reading. */
    refresh?: Refresh;
    noRefresh?: NoRefresh;
    /** Card PD1: dollars the balance dropped by in the last 24 hours, only where that stands well above the week's daily average (a jump the average hides). */
    usedLastDayUsd?: number;
    /** Card D2 promo: promotional credit a console page states and that is not yet spent or expired. Kept out of `balanceUsd` and the top figure. */
    promo?: { name: string; remainingUsd: number; ofUsd: number; expiresAt: string | null }[];
    /** Card N1: the provider's credit as its billing page divides it (Nous: the plan's own credit left, and the top-up onebrowser never spends); `stale` once the reading is over two hours old. */
    planCredit?: { subscriptionUsd: number; topupUsd: number; spentPeriodUsd: number | null; at: string; stale: boolean };
  }[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Card HG1: a reading's note for the tile: each ISO time in it (a reset) said as a date in words, "1 Jan 2027" (UTC). */
export function noteWords(note: string): string {
  return note.replace(/\b(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, (_all, y: string, m: string, d: string) => `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`);
}

/**
 * Card HG1: the note a tile shows, or null for none. Moonshot's "cash $X" alone only repeats the balance the tile already shows (the reading keeps it, and the stored and carried
 * readings are compared by it, so the reading is left as it is); cash is said only beside a voucher.
 */
export function tileNote(note: string): string | null {
  return /^cash \$[\d,]+(\.\d+)?$/.test(note) ? null : noteWords(note);
}

/** Card HG1: the tile's `note` for an account: its reading's, where the reading worked, has a note and states no meters (those are shown as meters). */
function noteOf(a: AccountView): { note?: string } {
  const note = a.reading?.ok && a.reading.usageNote && !(a.reading.meters && a.reading.meters.length) ? tileNote(a.reading.usageNote) : null;
  return note === null ? {} : { note };
}

/** The promotional credits of an account that still count: something left and not past its day. Never part of the balance. */
function livePromo(a: AccountView, today: string): { name: string; remainingUsd: number; ofUsd: number; expiresAt: string | null }[] {
  return (a.reading?.promo ?? []).filter((c) => c.remainingUsd > 0 && (c.expiresAt === null || c.expiresAt >= today));
}

export interface OverviewInput {
  now: Date;
  /** Card PC2: this machine's name, for a notice that is about this machine (a program signed out here). Absent: the notice says "the mini" and has the id it had before. */
  node?: string;
  accounts: readonly AccountView[];
  /** Card P4: spend bloomwinnow reported for accounts onebrowser does not hold, the last week. */
  spendStrangers?: readonly { accountId: string; usd: number; calls: number; lastAt: string }[];
  subscriptions: readonly SubscriptionView[];
  totals: Totals;
  /** Providers whose check has not been seen to refuse a made-up key. */
  unproven: readonly { provider: string; why: string }[];
  /** The program surfaces' allowance readings, by surface. */
  allowance: Readings;
  /** What the account pages in the owner's Chrome last said (card D2); absent where none is read. */
  pages?: PagesInput;
  /** Each plan's newest allowance reading, by subscription id (card D3b); absent where none is kept. */
  planAllowance?: Readonly<Record<string, PlanAllowanceRow>>;
  /** Each plan's newest stored reading from each source; where given, it stands in place of `planAllowance` for the allowance (a page's extras beside a program's windows). */
  planAllowanceAll?: Readonly<Record<string, readonly PlanAllowanceRow[]>>;
  /** Each program surface's login mark (card O1), by surface; absent where programs are off. */
  programs?: Readonly<Record<string, ProgramLogin>>;
  /** What the owner chose for a provider that gives no spend through a key (card D3b), by provider. */
  choices?: Readonly<Record<string, { choice: "console" | "export"; at: string }>>;
  /** Card N1: each provider's newest plan-credit reading (the billing page's division of its credit), by provider. */
  planCredit?: Readonly<Record<string, { subscriptionUsd: number; topupUsd: number; spentPeriodUsd: number | null; grantedUsd?: number | null; at: string }>>;
  /**
   * Card PD1: what this node may refresh when the page is opened: `blocked` is why it does not read now (`job-payments` is held elsewhere), `listed` says whether
   * `payments.pages` lets it open a page. Absent: nothing says a figure can be refreshed here.
   */
  refresh?: { blocked: string | null; listed: (pageId: string) => boolean };
  /** The plans whose usage can be read now at the owner's press, by plan id (plan-refresh.ts). */
  planRefresh?: Readonly<Record<string, PlanRefreshSource[]>>;
}

/** Card PD1: how a key's figure can be brought up to date now: `check` calls the provider with the key; `page` reads its console page in Chrome. */
export type Refresh = { how: "check" } | { how: "page"; pages: { pageId: string; checkedAt: string }[] };
/** Card PD1: why a figure cannot be brought up to date from here, as a code the page puts in words. */
export type NoRefresh = "elsewhere" | "no_key" | "not_listed" | "held" | "key_on_page" | "challenge" | "signed_out" | "permission" | "no_page";

/** The account pages as the overview reads them: each page's last visit, each plan's latest good reading, and its thirty days. */
export interface PagesInput {
  states: readonly { id: string; provider: string; kind: "plan" | "console"; label: string; applies: boolean; code: string | null; held: boolean; url?: string; reads?: readonly string[] }[];
  latest: Readonly<Record<string, { plan: string | null; renewsOn: string | null; usage: { window: string; percent: number; resetsAt: string | null }[] | null; at: string }>>;
  thirtyDays: Readonly<Record<string, { firstAt: string; maxPercent: number }>>;
}

/** An address as the optional field of an item or a line, or nothing. */
const pageUrlOf = (url: string | null): { pageUrl: string } | Record<string, never> => (url ? { pageUrl: url } : {});
const hrefOf = (url: string | null | undefined): { href: string } | Record<string, never> => (url ? { href: url } : {});

const round1 = (n: number): number => Math.round(n * 10) / 10;
const usd = (n: number): string => `$${(Math.round(n * 100) / 100).toFixed(2)}`;

/** Card PD1: the last 24 hours' use where it stands well above the week's daily average, else null. */
function jumpOf(a: AccountView): number | null {
  return a.lastDayUsd !== null && a.dailySpendUsd !== null && isJump({ dailySpendUsd: a.dailySpendUsd, lastDayUsd: a.lastDayUsd }) ? a.lastDayUsd : null;
}

/**
 * Card PD1: how a key's figure may be refreshed from here, or why not. A figure read with the key is checked with the key (the check route); one read from a provider's
 * console page is read from the page that states it (`readNow`, which keeps its own once-an-hour limit, holds and refusals): the balance from a page whose catalog entry says
 * it reads `balance`, the month's spend from one that reads `spent`, each with its own time; a card that shows figures from two pages refreshes both. Nothing here loosens a
 * pacing figure: it names what the existing routes would accept, and the page asks them. A page that cannot be read says why by its own state, not the balance page's.
 */
function refreshOf(a: AccountView, input: OverviewInput): { refresh?: Refresh; noRefresh?: NoRefresh } {
  const gate = input.refresh;
  const reading = a.reading;
  if (!gate || !reading?.ok) return {};
  if (a.noKey) return { noRefresh: "no_key" };
  const fromPage = reading.source === "page" || reading.source === "console";
  if (!fromPage) {
    if (!readSpecOf(a.provider) || !hasCheck(a.provider)) return {};
    return gate.blocked ? { noRefresh: "elsewhere" } : { refresh: { how: "check" } };
  }
  const wanted = reading.pages ?? [];
  if (!wanted.length) return { noRefresh: "no_page" };
  if (gate.blocked) return { noRefresh: "elsewhere" };
  const pages: { pageId: string; checkedAt: string }[] = [];
  let why: NoRefresh | undefined;
  for (const { pageId, checkedAt } of wanted) {
    const state = input.pages?.states.find((p) => p.id === pageId);
    // A page is held for one of two reasons (`HOLDS` in pages.ts), each said by its own code: a key was visible on it, or a challenge stopped it.
    const stuck: NoRefresh | null = !gate.listed(pageId) ? "not_listed" : !state?.applies ? "no_page" : state.held ? (state.code === "key_on_page" ? "key_on_page" : state.code === "challenge" ? "challenge" : "held") : state.code === "signed_out" || state.code === "redirected" ? "signed_out" : state.code === "not_opened" ? "permission" : null;
    if (stuck) why ??= stuck;
    else pages.push({ pageId, checkedAt });
  }
  return { ...(pages.length ? { refresh: { how: "page" as const, pages } } : {}), ...(why ? { noRefresh: why } : {}) };
}

function wordOf(account: AccountView): string {
  if (!hasCheck(account.provider)) return "untestable";
  if (account.verifiedOk === null) return "unchecked";
  return account.verifiedOk ? "ok" : (account.verifiedCode ?? "failed");
}

/** The meters of a plan: its surfaces' allowance readings, and for a provider with usage windows, those. */
function metersFor(sub: SubscriptionView, input: OverviewInput): PlanMeter[] {
  const out: PlanMeter[] = [];
  for (const surface of sub.surfaces) {
    const reading = input.allowance[surface];
    if (!reading) continue;
    const credit = reading.out && surface === "hermes" && sub.provider === "nous" ? input.planCredit?.nous : undefined;
    const waiting = reading.out && surface === "hermes" && sub.provider === "nous" && (!credit || input.now.getTime() - Date.parse(credit.at) > PLAN_CREDIT_FRESH_MS);
    out.push({ surface, percent: reading.out ? 100 : null, state: reading.out ? "out" : "ok", ...(reading.out && reading.until ? { resetsAt: reading.until } : {}), ...(waiting ? { waitingForRead: credit ? { creditUsd: credit.subscriptionUsd, at: credit.at } : {} } : {}), source: "program" });
  }
  // A provider's own usage windows (OpenCode Go), from the latest reading of each account of that provider that has them.
  for (const a of input.accounts) {
    if (a.provider !== sub.provider || !a.reading?.ok || !a.reading.meters) continue;
    for (const m of a.reading.meters) out.push({ window: m.window, percent: m.percent, ...(m.resetsAt ? { resetsAt: m.resetsAt } : {}), source: "api" });
  }
  // The plan's account page, read in the owner's Chrome: only where its own API states no meters (the view prefers the API's).
  if (!out.some((m) => m.source === "api")) {
    // The app's own, said so where the plan has Antigravity's beside it.
    for (const m of input.pages?.latest[sub.id]?.usage ?? []) out.push({ window: twoMeters(sub) ? `Gemini app \u00b7 ${m.window}` : m.window, percent: m.percent, ...(m.resetsAt ? { resetsAt: m.resetsAt } : {}), source: "page" });
  }
  return out;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const youMove = (reason: ChannelReason, fix: string, href?: string): Channel => ({ connected: false, reason, move: "you", fix, ...(href ? { href } : {}) });
const ourMove = (reason: ChannelReason, fix: string): Channel => ({ connected: false, reason, move: "onebrowser", fix });

type PageStateIn = NonNullable<OverviewInput["pages"]>["states"][number];

/** The page of this provider and kind that says it is signed out (card D2): the owner's move, at that page's own address (card D3c). */
function signedOutPage(input: OverviewInput, provider: string, kind: "plan" | "console"): PageStateIn | undefined {
  return (input.pages?.states ?? []).find((p) => p.applies && sameProvider(p.provider, provider) && p.kind === kind && (p.code === "signed_out" || p.code === "redirected"));
}

/** The page the extension could not open (`not_opened`): the owner's move, in the Claude extension's site permissions for that site (card D3c). */
function notOpenedPage(input: OverviewInput, provider: string, kind: "plan" | "console"): PageStateIn | undefined {
  return (input.pages?.states ?? []).find((p) => p.applies && sameProvider(p.provider, provider) && p.kind === kind && p.code === "not_opened");
}
const hostOf = (url: string | undefined): string | null => {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
};
const permissionWords = (page: PageStateIn): string => {
  const host = hostOf(page.url);
  return host ? `allow ${host} in the Claude extension's site permissions` : "allow the site in the Claude extension's site permissions";
};

/** A plan's billing page from the catalog (the plan page that reads its renewal): where its renewal is seen and changed (card D3c). */
function billingPageOf(sub: SubscriptionView, input: OverviewInput): string | undefined {
  return (input.pages?.states ?? []).find((p) => p.kind === "plan" && p.provider === sub.provider && p.reads?.includes("renewal") && p.url)?.url;
}

/** The codes of a visit that are a failure of onebrowser's own: its scan, its read, its answer, its call. */
const OUR_FAILURES = new Set(["scan_failed", "not_scanned", "not_read", "dropped", "unreadable", "failed", "refused"]);
/** The codes of a visit that read the page: it stated what it stated. */
const READ_CODES = new Set(["ok", "not_on_page"]);

/** A key's channel (card D3b): heard from within 48 hours, or why not and whose move it is. */
function paygChannel(a: AccountView, input: OverviewInput): Channel {
  const nowMs = input.now.getTime();
  const reading = a.reading;
  if (a.noKey) return youMove("no_key", "enter it here to use it from this machine");
  if (reading?.ok) {
    const age = nowMs - Date.parse(reading.at);
    if (age <= CONNECTED_HOURS * HOUR_MS) return { connected: true, via: reading.source === "page" || reading.source === "console" ? "page" : "api", heardAt: reading.at };
  }
  if (a.verifiedOk === false && a.verifiedCode === "unauthorized") return youMove("refused", a.source === "env" ? "the daemon's own; remove from .env by hand" : "replace the key, or remove it", keysUrlOf(a.provider) ?? undefined);
  if (reading?.ok) return ourMove("stale", `the last reading is over ${CONNECTED_HOURS} hours old`);
  if (a.verifiedCode === "unproven" || input.unproven.some((u) => u.provider === (catalogIdOf(a.provider) ?? a.provider))) return ourMove("unproven", "waits on a key check that can be trusted");
  if (reading?.code === "no_cost_api") {
    const chosen = input.choices?.[a.provider];
    if (chosen?.choice === "console") return { ...ourMove("no_cost_api", "you chose the console; onebrowser's reader for it comes next"), choice: "console" };
    if (chosen?.choice === "export") return { ...youMove("no_cost_api", "set up the billing export in Google Cloud; onebrowser reads it once that reader exists", a.provider === "google" ? GOOGLE_EXPORT_URL : undefined), choice: "export" };
    return youMove("no_cost_api", a.source === "env" ? "the daemon's own; choose a billing export, or let onebrowser read the console" : "choose: a billing export, or let onebrowser read the console", a.provider === "google" ? GOOGLE_EXPORT_URL : undefined);
  }
  if (reading && !reading.ok && reading.code !== null && reading.code !== "no_reading") return ourMove("stale", "the last reading failed");
  const out = signedOutPage(input, a.provider, "console");
  if (out) return youMove("signed_out", "sign in in your Chrome", out.url);
  const shut = notOpenedPage(input, a.provider, "console");
  if (shut) return youMove("permission", permissionWords(shut), shut.url);
  if (!hasCheck(a.provider)) return ourMove("untestable", "waits on reading the account page");
  return ourMove("no_reader", "waits on reading the account page");
}

/**
 * Card P3: a plan whose provider has a verdict page (the page that reads `split`) and a reading of its plan credit that says how its month stands (`planCreditMonth`).
 * It resets on the renewal day the page (or the owner) states, else it has no reset (never guessed).
 */
function planMonthly(sub: SubscriptionView, input: OverviewInput): { at: string; usedPercent: number; resetsAt: string | null } | null {
  const credit = planVerdictPageOf(sub.provider) ? input.planCredit?.[sub.provider] : undefined;
  const month = credit ? planCreditMonth(credit) : null;
  if (!credit || !month) return null;
  const today = input.now.toISOString().slice(0, 10);
  const read = input.pages?.latest[sub.id]?.renewsOn ?? null;
  const renews = read !== null && read >= today ? read : (sub.renews ?? null);
  return { at: credit.at, usedPercent: month.usedPercent, resetsAt: renews };
}

/** Whether a plan's usage is two meters, the Gemini app's and Antigravity's: a Google plan that covers Antigravity. */
const twoMeters = (sub: SubscriptionView): boolean => sub.provider === "google" && sub.surfaces.includes("antigravity");

/** The extras of a plan's readings, each from the newest that states it. */
function extrasOf(candidates: readonly { at: string; extras: AllowanceExtras }[]): AllowanceExtras {
  const extras: AllowanceExtras = {};
  for (const c of [...candidates].sort((x, y) => Date.parse(y.at) - Date.parse(x.at))) {
    if (extras.resetsBanked === undefined && c.extras.resetsBanked !== undefined) extras.resetsBanked = c.extras.resetsBanked;
    if (extras.credits === undefined && c.extras.credits !== undefined) {
      // The unit stands with the figure; a row from before units existed (Codex's) counted credits. A count is whole, dollars keep cents.
      const unit = c.extras.creditsUnit ?? "credits";
      extras.credits = unit === "usd" ? Math.round(c.extras.credits * 100) / 100 : Math.round(c.extras.credits);
      extras.creditsUnit = unit;
    }
    if (extras.creditsOn === undefined && c.extras.creditsOn !== undefined) extras.creditsOn = c.extras.creditsOn;
  }
  return extras;
}

/**
 * Google's plan pays for two things with a meter each: the Gemini app's, read from its page, and Antigravity's own, which its program states by group of models. They stand side by
 * side, each with its own time. What the plan can still do for programs is Antigravity's Gemini models, so those are the plan's `windows`: where they were not read,
 * there are none, and the app's meter never stands in for them.
 */
function googleAllowance(sub: SubscriptionView, input: OverviewInput): PlanAllowance | undefined {
  const rows = (input.planAllowanceAll?.[sub.id] ?? (input.planAllowance?.[sub.id] ? [input.planAllowance[sub.id]!] : [])).filter((row) => row.ok);
  const program = rows.find((row) => row.source === "program" && row.windows.length);
  const read = input.pages?.latest[sub.id];
  const pages = [
    ...rows.filter((row) => row.source === "page"),
    ...(read?.usage?.length ? [{ at: read.at, windows: read.usage.map((u) => ({ window: u.window, usedPercent: u.percent, resetsAt: u.resetsAt })), extras: {} as AllowanceExtras }] : []),
  ];
  const app = pages.filter((p) => p.windows.length).sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0];
  const stale = (at: string): boolean => input.now.getTime() - Date.parse(at) > STALE_HOURS * HOUR_MS;
  const bare = (windows: readonly AllowanceWindow[]): AllowanceWindow[] => windows.map(({ window, usedPercent, resetsAt }) => ({ window, usedPercent, resetsAt }));
  const groups = [...new Set((program?.windows ?? []).map((w) => w.group ?? "Gemini models"))];
  const parts: AllowancePart[] = [
    ...(app ? [{ name: "Gemini app", source: "page" as const, at: app.at, stale: stale(app.at), windows: bare(app.windows) }] : []),
    ...groups.map((group) => ({ name: `Antigravity \u00b7 ${group}`, source: "program" as const, at: program!.at, stale: stale(program!.at), windows: bare(program!.windows.filter((w) => (w.group ?? "Gemini models") === group)) })),
  ];
  if (parts.length === 0) return undefined;
  const gemini = groups.find(isGeminiGroup);
  const judged = gemini === undefined ? undefined : parts.find((p) => p.name === `Antigravity \u00b7 ${gemini}`);
  const shown = judged ?? parts[0]!;
  return { at: shown.at, source: shown.source, windows: judged?.windows ?? [], extras: extrasOf(pages), stale: shown.stale, parts };
}

/**
 * A plan's allowance: the windows of the freshest of what was stored, its provider's own meters and its account page; the extras
 * (resets banked, credits, credits on) each from the newest reading that states it (credits in whole credits: 52.49 is 52), so a page's "2 resets banked" stands beside a
 * program's windows. A plan with no reading that has a window is not read.
 */
function allowanceOf(sub: SubscriptionView, input: OverviewInput): PlanAllowance | undefined {
  if (twoMeters(sub)) return googleAllowance(sub, input);
  const candidates: { at: string; source: "program" | "page"; windows: AllowanceWindow[]; extras: AllowanceExtras; staleMs?: number }[] = [];
  const stored = input.planAllowanceAll?.[sub.id] ?? (input.planAllowance?.[sub.id] ? [input.planAllowance[sub.id]!] : []);
  for (const row of stored) if (row.ok && (row.windows.length || Object.keys(row.extras).length)) candidates.push({ at: row.at, source: row.source, windows: row.windows, extras: row.extras });
  // A provider's own usage windows (OpenCode Go's API) count as a program's report: it is the same plan's own meter.
  for (const a of input.accounts) {
    if (a.provider !== sub.provider || !a.reading?.ok || !a.reading.meters?.length) continue;
    // A row is kept only on a change: what was looked at since and held still is as old as that look.
    const checked = a.reading.checkedAt;
    candidates.push({ at: checked && Date.parse(checked) > Date.parse(a.reading.at) ? checked : a.reading.at, source: "program", windows: a.reading.meters.map((m) => ({ window: m.window, usedPercent: m.percent, resetsAt: m.resetsAt })), extras: {} });
  }
  // Card P3: where a billing page states the plan's credit split with what was spent this period, the month's allowance is the plan's own (`planCreditMonth`), a
  // window of its own, never a stored constant. It is stale by the rule the hermes gate uses (two hours), not the day a meter's is.
  const monthly = planMonthly(sub, input);
  if (monthly) candidates.push({ at: monthly.at, source: "page", windows: [{ window: "monthly", usedPercent: monthly.usedPercent, resetsAt: monthly.resetsAt }], extras: {}, staleMs: PLAN_CREDIT_FRESH_MS });
  const page = input.pages?.latest[sub.id];
  if (page?.usage?.length) candidates.push({ at: page.at, source: "page", windows: page.usage.map((u) => ({ window: u.window, usedPercent: u.percent, resetsAt: u.resetsAt })), extras: {} });
  const withWindows = candidates.filter((c) => c.windows.length);
  if (withWindows.length === 0) return undefined;
  const best = withWindows.reduce((x, y) => (Date.parse(y.at) > Date.parse(x.at) ? y : x));
  const extras = extrasOf(candidates);
  const { staleMs, ...kept } = best;
  return { ...kept, extras, stale: input.now.getTime() - Date.parse(best.at) > (staleMs ?? STALE_HOURS * HOUR_MS) };
}

/**
 * Card D3c: what a plan's account pages say about the next step, from the evidence of their last visits. In this order: a page signed out
 * or sent to a sign-in (the owner's move, at that page's own address); one the extension could not open (the owner's move: the site's permission in the
 * Claude extension); one that showed a check (the owner's move: look at it); a failure of onebrowser's own (its scan, its read, its answer: its
 * move to fix); one held for showing keys (nobody's move); a page that was read and states no meter (nothing to fix); else null, a page
 * not read yet.
 */
function planNext(sub: SubscriptionView, input: OverviewInput): Pick<Channel, "reason" | "move" | "fix" | "href"> | null {
  // The page with the meter first: where a plan has a billing page and a usage page, the owner's move is at the usage page.
  const pages = (input.pages?.states ?? []).filter((p) => p.applies && p.kind === "plan" && p.provider === sub.provider).sort((x, y) => Number(y.reads?.includes("usage") ?? false) - Number(x.reads?.includes("usage") ?? false));
  const out = pages.find((p) => p.code === "signed_out" || p.code === "redirected");
  if (out) return { reason: "signed_out", move: "you", fix: "sign in in your Chrome", ...(out.url ? { href: out.url } : {}) };
  const shut = pages.find((p) => p.code === "not_opened");
  if (shut) return { reason: "permission", move: "you", fix: permissionWords(shut), ...(shut.url ? { href: shut.url } : {}) };
  const check = pages.find((p) => p.code === "challenge");
  if (check) return { reason: "challenge", move: "you", fix: "look at the check in your Chrome", ...(check.url ? { href: check.url } : {}) };
  if (pages.some((p) => p.code !== null && OUR_FAILURES.has(p.code))) return { reason: "no_reader", move: "onebrowser", fix: "its account page could not be read" };
  if (pages.some((p) => p.code === "key_on_page")) return { reason: "held", fix: "its page shows keys, so it is not read" };
  // The extension withheld an answer (a boundary onebrowser never works around), or the owner's Chrome was not open: neither is a failure of onebrowser's.
  if (pages.some((p) => p.code === "withheld")) return { reason: "held", fix: "the Claude extension withheld the page's answer" };
  if (pages.some((p) => p.code === "chrome_absent")) return { reason: "not_read_yet", fix: "your Chrome was not open when its page was due" };
  // A usage meter is looked for on the pages that read usage; where none does, on any page that was read.
  const usagePages = pages.filter((p) => p.reads?.includes("usage"));
  const looked = (usagePages.length ? usagePages : pages).some((p) => p.code !== null && READ_CODES.has(p.code));
  return looked ? { reason: "no_meter", fix: "no usage meter on its page" } : null;
}

/**
 * A plan's channel (card D3b): a program's meter in state ok, or a reading of its allowance or page within 48 hours. A program's state keeps
 * only when it last changed (not when onebrowser last heard from it), so a program meter has no `heardAt`: the page says "in use".
 * Card D3c: where the allowance's windows are not read, the evidence says whose move it is (planNext); `connected` is as it was.
 */
function planChannel(sub: SubscriptionView, meters: readonly PlanMeter[], allowance: PlanAllowance | undefined, input: OverviewInput): Channel {
  const nowMs = input.now.getTime();
  const next = allowance ? null : planNext(sub, input);
  const heardNow = (base: Channel): Channel => (next ? { ...base, ...next } : base);
  if (meters.some((m) => m.source === "program")) return heardNow({ connected: true, via: "program" });
  const pageAt = input.pages?.latest[sub.id]?.at;
  const heard: { at: string; via: "program" | "page" | "api" }[] = [];
  if (allowance) heard.push({ at: allowance.at, via: allowance.source === "page" ? "page" : "api" });
  if (pageAt) heard.push({ at: pageAt, via: "page" });
  const newest = heard.length ? heard.reduce((x, y) => (Date.parse(y.at) > Date.parse(x.at) ? y : x)) : null;
  if (newest && nowMs - Date.parse(newest.at) <= CONNECTED_HOURS * HOUR_MS) return heardNow({ connected: true, via: newest.via, heardAt: newest.at });
  if (next) return { connected: false, ...next };
  if (newest) return ourMove("stale", `the last reading is over ${CONNECTED_HOURS} hours old`);
  return { connected: false, reason: "not_read_yet", fix: "its account page has not been read yet" };
}

/**
 * Plans by headroom per day until reset, the most first: `min over windows of (100 - used) / max(days to reset, 1/24)`. Three tiers: plans
 * with a window that has a reset time, scored so; then plans read but with no reset time on any window, by the least left in any window
 * (the most first); then plans with no reading at all, in the order given. A plan not read never outranks one that was. Shown only.
 */
export function fallbackOrder(plans: readonly { id: string; allowance?: PlanAllowance }[], now: Date): string[] {
  const scored: { id: string; score: number }[] = [];
  const noReset: { id: string; left: number }[] = [];
  const unread: string[] = [];
  for (const p of plans) {
    const windows = p.allowance?.windows ?? [];
    const scores = windows.filter((w) => w.resetsAt !== null && Number.isFinite(Date.parse(w.resetsAt))).map((w) => (100 - w.usedPercent) / Math.max((Date.parse(w.resetsAt!) - now.getTime()) / DAY_MS, 1 / 24));
    if (scores.length) scored.push({ id: p.id, score: Math.min(...scores) });
    else if (windows.length) noReset.push({ id: p.id, left: Math.min(...windows.map((w) => 100 - w.usedPercent)) });
    else unread.push(p.id);
  }
  scored.sort((x, y) => y.score - x.score);
  noReset.sort((x, y) => y.left - x.left);
  return [...scored.map((x) => x.id), ...noReset.map((x) => x.id), ...unread];
}

export function buildOverview(input: OverviewInput): Overview {
  const { now, accounts, subscriptions, totals } = input;
  const needs: NeedsYou[] = [];
  const today = now.toISOString().slice(0, 10);
  // A renewal date the owner's Chrome read stands while it is not past; else the day the owner gave.
  const renewalOf = (s: SubscriptionView): string | null => {
    const read = input.pages?.latest[s.id]?.renewsOn ?? null;
    return read !== null && read >= today ? read : (s.renews ?? null);
  };
  const plans = subscriptions.map((s) => {
    const meters = metersFor(s, input);
    const allowance = allowanceOf(s, input);
    const surface = s.surfaces.find((name) => input.programs?.[name]);
    const creditMonth = input.planCredit?.[s.provider] ? planCreditMonth(input.planCredit[s.provider]!) : null;
    const login = surface ? input.programs![surface]! : null;
    const program: PlanProgram | null = surface && login ? { surface, signedOut: login.signedOut, ...(login.signedOut && login.since ? { since: login.since } : {}) } : null;
    return { id: s.id, provider: s.provider, plan: s.plan, priceUsd: s.priceUsd, interval: s.interval, renews: renewalOf(s), meters, channel: planChannel(s, meters, allowance, input), ...(allowance ? { allowance } : {}), ...(input.planRefresh?.[s.id] ? { refresh: input.planRefresh[s.id]! } : {}), ...(program ? { program } : {}), ...pageUrlOf(planTilePageOf(s.provider)), ...(planVerdictPageOf(s.provider) ? { readPageId: planVerdictPageOf(s.provider)!.id, readPageLabel: planVerdictPageOf(s.provider)!.label } : {}), ...(planVerdictPageOf(s.provider) && input.planCredit?.[s.provider] ? { planCredit: { subscriptionUsd: input.planCredit[s.provider]!.subscriptionUsd, topupUsd: input.planCredit[s.provider]!.topupUsd, spentPeriodUsd: input.planCredit[s.provider]!.spentPeriodUsd, at: input.planCredit[s.provider]!.at, floorUsd: PLAN_CREDIT_FLOOR_USD, ...(creditMonth ? { month: creditMonth } : {}) } } : {}) };
  });
  const payg = accounts.map((a) => ({ a, channel: paygChannel(a, input) }));

  // Accounts that need a hand. Keys that read one billing page state one balance (card P1): its low runway is raised once, naming them all.
  const billing = new Map<string, typeof accounts>();
  for (const g of groupByBilling(accounts)) for (const a of g) billing.set(a.id, g);
  for (const a of accounts) {
    if (a.verifiedOk === false && a.verifiedCode === "unauthorized") {
      needs.push({ id: `refused:${a.id}`, kind: "refused", severity: "act", text: `${a.label}: ${providerName(a.provider)} refuses this key. Replace it on this page, or remove it if it is retired.`, accountId: a.id, ...hrefOf(keysUrlOf(a.provider)) });
    } else if (a.verifiedOk === false && a.verifiedCode === "no_credit") {
      needs.push({ id: `no_credit:${a.id}`, kind: "no_credit", severity: "act", text: `${a.label}: ${providerName(a.provider)} says no credit is left.`, accountId: a.id });
    }
    const group = billing.get(a.id) ?? [a];
    if (group[0] === a && a.runwayDays !== null && a.runwayDays < LOW_RUNWAY_DAYS && a.dailySpendUsd !== null) {
      const names = group.map((g) => g.label);
      const who = group.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} read one billing page: about` : `${a.label}: about`;
      const jump = jumpOf(a);
      // Card PD1: the week's average says $2.60 a day while one day used $18.30: both are said, as use and never as a fault.
      const tail = jump === null ? "." : ` over the week. ${usd(jump)} was used in the last 24 hours.`;
      needs.push({ id: `low_runway:${a.id}`, kind: "low_runway", severity: "act", text: `${who} ${a.runwayDays} ${a.runwayDays === 1 ? "day" : "days"} of balance left at ${usd(a.dailySpendUsd)} a day${tail}`, accountId: a.id });
    }
  }

  // Card P4: bloomwinnow reports spend on an account onebrowser does not hold: something it holds is missing, or an id is wrong.
  for (const s of input.spendStrangers ?? []) {
    needs.push({ id: `unexplained:${s.accountId}`, kind: "unexplained", severity: "act", text: `the paired service reports ${usd(s.usd)} spent in ${s.calls} call${s.calls === 1 ? "" : "s"} on "${s.accountId}", an account onebrowser does not hold. Add the key, or find what is using it.`, accountId: s.accountId });
  }

  // A plan's program that is signed out (card O1): the owner's move, with the command as text. No address: it is typed in a terminal on the mini.
  const programSaid = new Set<string>();
  for (const p of plans) {
    if (!p.program?.signedOut || programSaid.has(p.program.surface)) continue;
    programSaid.add(p.program.surface);
    const login = input.programs![p.program.surface]!;
    const since = p.program.since ? ` since ${p.program.since.slice(0, 16).replace("T", " ")} UTC` : "";
    // Card PC2: where the node is named, the notice names it and so does its id: two machines' notices are two notices (before it, both said "the mini" and shared one id).
    const where = input.node ?? "the mini";
    const id = input.node ? `program_signed_out:${p.program.surface}:${input.node}` : `program_signed_out:${p.program.surface}`;
    needs.push({ id, kind: "program_signed_out", severity: "act", text: `${p.plan}: its program, ${p.program.surface}, is signed out on ${where}${since}. ${login.signIn ? `In a terminal there, run: ${login.signIn}` : `Open the program on ${where} and sign in; it has no sign-in command of its own.`}`, subscriptionId: p.id });
  }

  // Plans near a limit.
  for (const p of plans) {
    for (const m of p.meters) {
      if (m.percent === null || m.percent < NEAR_LIMIT_PERCENT) continue;
      // A window that has started again since it was read is no longer near anything.
      if (m.window && resetPassed(m.resetsAt, now.getTime())) continue;
      const name = m.surface ?? m.window ?? "allowance";
      needs.push({ id: `near_limit:${p.id}:${name}`, kind: "near_limit", severity: "act", text: `${p.plan}: ${name} is ${m.state === "out" ? "out" : `at ${m.percent}%`}${m.resetsAt ? `, resets ${m.resetsAt}` : ""}.`, subscriptionId: p.id });
    }
  }

  // Information: a renewal close, a check not to be trusted yet, keys that cannot be tested, a provider that gives no spend.
  const dayMs = 86_400_000;
  let next: Overview["top"]["nextRenewal"] = null;
  for (const s of subscriptions) {
    const renews = renewalOf(s);
    if (!renews) continue;
    if (!next || renews < next.date) next = { subscriptionId: s.id, plan: s.plan, date: renews };
    const days = Math.round((Date.parse(renews) - Date.parse(today)) / dayMs);
    if (days >= 0 && days <= RENEWAL_SOON_DAYS) {
      needs.push({ id: `renewal_soon:${s.id}`, kind: "renewal_soon", severity: "info", text: `${s.plan} renews ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`} (${renews}).`, subscriptionId: s.id, ...hrefOf(billingPageOf(s, input)) });
    }
  }
  // Promotional credit that expires within the week unspent (card D2 promo): something to know, with the page that states it.
  for (const a of input.accounts) {
    for (const c of livePromo(a, today)) {
      if (!c.expiresAt) continue;
      const days = Math.round((Date.parse(c.expiresAt) - Date.parse(today)) / dayMs);
      if (days < 0 || days > RENEWAL_SOON_DAYS) continue;
      const page = (input.pages?.states ?? []).find((s) => s.kind === "console" && s.provider === a.provider && s.applies && (s.reads ?? []).includes("promo"));
      needs.push({ id: `promo_expiring:${a.id}:${c.expiresAt}`, kind: "promo_expiring", severity: "info", text: `${usd(c.remainingUsd)} of promotional credit on ${a.label} (${c.name}) expires ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`} (${c.expiresAt}), unused.`, accountId: a.id, ...hrefOf(page?.url) });
    }
  }
  // Account pages in the owner's Chrome (card D2): a page that wants the owner, or that onebrowser will not read.
  for (const page of input.pages?.states ?? []) {
    if (!page.applies) continue;
    // A plan's page is the company's, not its paid API's.
    const who = page.kind === "plan" ? companyName(page.provider) : providerName(page.provider);
    if (page.code === "signed_out" || page.code === "redirected") {
      needs.push({ id: `signed_out:${page.id}`, kind: "signed_out", severity: "act", text: `Sign in to ${who} in your Chrome: onebrowser could not read its ${page.label} page${page.code === "redirected" ? " (the visit was sent elsewhere, likely a sign-in)" : ""}.`, ...hrefOf(page.url) });
    } else if (page.code === "not_opened") {
      needs.push({ id: `permission:${page.id}`, kind: "permission", severity: "act", text: `${who}: onebrowser could not open its ${page.label} page. In your Chrome, ${permissionWords(page)}.`, ...hrefOf(page.url) });
    } else if (page.code === "challenge") {
      needs.push({ id: `challenge:${page.id}`, kind: "challenge", severity: "act", text: `${who} showed a check on its ${page.label} page. onebrowser has stopped reading it; look at it in your Chrome.`, ...hrefOf(page.url) });
    } else if (page.code === "key_on_page") {
      needs.push({ id: `key_on_page:${page.id}`, kind: "key_on_page", severity: "info", text: `onebrowser does not read ${who}'s ${page.label} page because it shows keys.` });
    }
  }
  const dayAgo30 = now.getTime() - 30 * dayMs;
  for (const s of subscriptions) {
    // The thirty days are the app's page alone: they do not say that Antigravity goes unused.
    if (plans.find((p) => p.id === s.id)?.allowance?.parts?.some((part) => part.source === "program")) continue;
    const seen = input.pages?.thirtyDays[s.id];
    if (seen && Date.parse(seen.firstAt) <= dayAgo30 && seen.maxPercent < PLAN_UNUSED_PERCENT) {
      needs.push({ id: `plan_unused:${s.id}`, kind: "plan_unused", severity: "info", text: `${s.plan}: under ${PLAN_UNUSED_PERCENT}% of its allowance used in the last 30 days.`, subscriptionId: s.id });
    }
  }
  const held = new Set(accounts.map((a) => catalogIdOf(a.provider) ?? a.provider));
  for (const u of input.unproven) {
    if (held.has(u.provider as AccountView["provider"])) needs.push({ id: `unproven:${u.provider}`, kind: "unproven", severity: "info", text: `${providerName(u.provider)}: its key check is not trusted yet (${u.why}), so its keys are not used.` });
  }
  const untestable = accounts.filter((a) => !hasCheck(a.provider));
  if (untestable.length) needs.push({ id: "untestable", kind: "untestable", severity: "info", text: `${untestable.length === 1 ? "1 key cannot be tested" : `${untestable.length} keys cannot be tested`}: ${untestable.map((a) => a.label).join(", ")}.` });
  const noSpend = new Map<string, string>();
  for (const a of accounts) if (a.reading?.code === "no_cost_api") noSpend.set(a.provider, a.reading.usageNote ?? "its API gives no spend through a key");
  for (const [provider, note] of noSpend) needs.push({ id: `no_reading:${provider}`, kind: "no_reading", severity: "info", text: `${providerName(provider)}: ${note}.`, ...hrefOf(provider === "google" ? GOOGLE_EXPORT_URL : null) });

  const lasting = accounts.filter((a) => a.runwayDays !== null);
  const shortest = lasting.length ? lasting.reduce((best, a) => (a.runwayDays! < best.runwayDays! ? a : best)) : null;
  const ordered = [...needs.filter((n) => n.severity === "act"), ...needs.filter((n) => n.severity === "info")];

  // The tightest window of any plan whose allowance was read, in percent left.
  let tightest: Overview["top"]["headroom"]["tightest"];
  for (const p of plans) {
    for (const w of p.allowance?.windows ?? []) {
      if (resetPassed(w.resetsAt, now.getTime())) continue;
      const left = round1(100 - w.usedPercent);
      if (!tightest || left < tightest.leftPercent) tightest = { subscriptionId: p.id, window: w.window, leftPercent: left };
    }
  }

  return {
    at: now.toISOString(),
    top: {
      connected: { n: plans.filter((p) => p.channel.connected).length + payg.filter((x) => x.channel.connected).length, of: plans.length + payg.length },
      headroom: { read: plans.filter((p) => p.allowance?.windows.length).length, of: plans.length, ...(tightest ? { tightest } : {}) },
      fallbackOrder: fallbackOrder(plans, now),
      monthUsd: Math.round((totals.monthlyUsd + totals.meteredUsd) * 100) / 100,
      plansUsd: totals.monthlyUsd,
      meteredUsd: totals.meteredUsd,
      prepaidUsd: totals.balanceUsd,
      shortestRunway: shortest ? { accountId: shortest.id, days: round1(shortest.runwayDays!) } : null,
      nextRenewal: next,
    },
    needsYou: ordered,
    plans,
    payg: payg.map(({ a, channel }) => ({
      id: a.id,
      provider: a.provider,
      label: a.label,
      kind: a.kind,
      source: a.source,
      ...(a.noKey ? { noKey: true } : {}),
      channel,
      word: wordOf(a),
      usable: a.usable,
      ...(a.capped ? { reason: "cap" as const } : {}),
      ...(a.balanceUsd !== null ? { balanceUsd: a.balanceUsd } : {}),
      ...(a.spentThisMonthUsd !== null ? { spentMonthUsd: a.spentThisMonthUsd } : {}),
      ...((a.reading?.spentTodayUsd !== null && a.reading?.spentTodayUsd !== undefined) || a.spentTodayUsd > 0 ? { spentTodayUsd: a.spentTodayUsd } : {}),
      ...(a.runwayDays !== null ? { runwayDays: a.runwayDays } : {}),
      ...pageUrlOf(keyTilePageOf(a.provider)),
      ...(a.reading && !a.reading.ok && a.reading.code ? { readingCode: a.reading.code } : {}),
      ...(a.sealed ? { sealed: a.sealed } : {}),
      ...(a.reading?.ok ? { checkedAt: a.reading.checkedAt ?? a.reading.at } : {}),
      ...noteOf(a),
      ...refreshOf(a, input),
      ...(jumpOf(a) !== null ? { usedLastDayUsd: jumpOf(a)! } : {}),
      ...(livePromo(a, today).length ? { promo: livePromo(a, today) } : {}),
      ...(input.planCredit?.[a.provider] ? { planCredit: { ...input.planCredit[a.provider]!, stale: now.getTime() - Date.parse(input.planCredit[a.provider]!.at) > PLAN_CREDIT_FRESH_MS } } : {}),
    })),
  };
}
