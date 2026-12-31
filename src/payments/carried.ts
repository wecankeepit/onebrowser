/**
 * Card P4 of the multi-node contract (proposals/multi-node.md §14.3): the payments job's control state as data, and what a node keeps of the
 * state another holder left. One account has one id on every node: the state carries each account's non-secret row, the plans, the owner's saved
 * fallback order, what has been spent, and tombstones for what the owner removed. `paymentsAdapter` (src/holds/job-adapters.ts) writes it to
 * `jobs/payments` and applies it to a node's own rows.
 *
 * **An allowlist, field by field.** Everything that reaches the document, or is taken from one, goes through `cleanState`, which builds new
 * objects from named fields only. No key, box, kid, account address or note has a field. One thing of a key has one: the 8 hex `fingerprint`
 * of the key that was last SEALED (already in the published profile; bloomwinnow drops an account published without it), with the seal's time. A word the owner typed (a label, a
 * plan's name, an `other:<name>` provider) is carried only if the pages' own check (`unsafe`, pages.ts: the redactor's key shapes, an e-mail
 * address, a card number's shape, a URL) finds nothing in it. **A row that is not well formed is dropped whole**, so a bad cap or `shared`
 * never reads as "no cap" or "shared"; a time later than now is not believed.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { unsafe } from "./pages.ts";
import { allPages, isProviderId, providerById } from "./providers.ts";
import type { PaygReadings } from "./readings.ts";
import type { Store } from "../store/index.ts";

export const CAP_MAX_USD = 100_000;
/** What stands for a typed word that did not pass the check. A node that has the word keeps its own. */
export const WITHHELD = "(withheld)";
/** How far past this node's clock a stated time may be. */
const SKEW_MS = 10 * 60_000;
export const ENV_ACCOUNT_IDS: readonly string[] = ["env-gemini", "env-nous", "env-maps"];

const CHECK_CODES = new Set(["unauthorized", "no_credit", "network", "unavailable", "keychain", "unproven"]);
const READING_CODES = new Set(["no_reading", "unreadable", "unavailable", "network", "no_cost_api"]);
const PAGE_CODES = new Set(["ok", "not_on_page", "zero_unconfirmed", "key_on_page", "challenge", "signed_out", "redirected", "withheld", "scan_failed", "not_opened", "not_scanned", "not_read", "dropped", "unreadable"]);
const UNSEALED_WHY = new Set(["shared_off", "unusable"]);

export interface ReadingEntry {
  at: string;
  source: "api" | "page";
  ok: boolean;
  code: string | null;
  balanceUsd: number | null;
  spentUsd: number | null;
  period: "day" | "month" | null;
  spentTodayUsd: number | null;
}

/** What a check, a reading and the spend reports say of an account, the daemon's own `.env` keys included. */
export interface AccountFacts {
  checkAt: string | null;
  ok: boolean | null;
  code: string | null;
  creditUsd: number | null;
  /** New York's day and month, and what was spent in each. */
  day: string | null;
  dayUsd: number | null;
  month: string | null;
  monthUsd: number | null;
  /** The figures the profile may publish: spend dated in one UTC day and month, each with the time of the newest thing it was read from. */
  utcDayUsd: number | null;
  utcDayAt: string | null;
  utcMonthUsd: number | null;
  utcMonthAt: string | null;
  reading: ReadingEntry | null;
}

export interface AccountRow extends AccountFacts {
  provider: string;
  label: string;
  kind: "inference" | "search" | "media";
  shared: boolean;
  capDayUsd: number | null;
  createdAt: string;
  updatedAt: string;
  /** The 8 hex fingerprint of the key last sealed, and when; both null where no copy was ever made. */
  fingerprint: string | null;
  sealedAt: string | null;
  /** Card NK3: when the owner entered the key now in force, and its 8 hex; both or neither. */
  keyAt?: string;
  keyPrint?: string;
  /** Whether the holder that wrote this would let it be used: its last check, its cap today and its credit. */
  usable: boolean;
}

export interface SubscriptionRow {
  provider: string;
  plan: string;
  priceUsd: number | null;
  interval: "month" | "year";
  renewDay: number | null;
  surfaces: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Removed {
  removedAt: string;
  /** Card NK3: pressed after the page said "on every machine", and on which machine. Without it a removal deletes no key anywhere else. */
  everywhere?: true;
  by?: string;
}

export interface SchemeState {
  tiers: ({ kind: "sub"; plans: string[] } | { kind: "paid"; entry: string })[];
  crowdMax: number;
  setAt: string;
  /** Each paid entry's month cap, by account id. */
  caps: Record<string, number>;
}

/** The last split reading of a plan's credit: the visit's time, not the write's; no page text and no account name. */
export interface PlanSplit {
  plan: "nous";
  at: string;
  planCredit: number;
  topUp: number;
  /** What was spent this period and what the plan gave, where the page said so; absent otherwise, and from a version before they were sent. */
  spent?: number;
  granted?: number;
}

export interface PaymentsState {
  cursor: string | null;
  planCredit: PlanSplit | null;
  accounts: Record<string, AccountRow | Removed>;
  subscriptions: Record<string, SubscriptionRow | Removed>;
  scheme: SchemeState | null;
  env: Record<string, AccountFacts>;
  allowances: Record<string, { out: boolean; until: string | null }>;
  pages: Record<string, { at: string; code: string; heldAt: string | null; /** Card NC1: the node that made the visit; null where not stated. */ node: string | null }>;
  choices: Record<string, { choice: "console" | "export"; at: string }>;
  sealed: Record<string, { at: string | null; deletedAt: string | null; why: string | null }>;
}

export const PRINT_RE = /^[0-9a-f]{8}$/;

type Published = Pick<AccountFacts, "utcDayUsd" | "utcDayAt" | "utcMonthUsd" | "utcMonthAt">;

/** What may be published of an account's spend now, from this node's own reports and readings (contract §14.3: a figure read in an ended UTC day or month is left out). */
export function publishedSpend(store: Pick<Store, "paygSpentFrom">, ledger: Pick<PaygReadings, "latest" | "spentToday" | "spentThisMonth"> | undefined, id: string, now: Date): Published {
  const day = now.toISOString().slice(0, 10);
  const last = ledger?.latest(id) ?? null;
  const figure = (from: string, stated: number | null): [number | null, string | null] => {
    const reports = store.paygSpentFrom(id, from);
    const read = stated !== null && last ? last.at : null;
    const at = [reports.lastAt, read].filter((t): t is string => t !== null).sort().pop() ?? null;
    return at === null ? [null, null] : [Math.max(reports.usd, stated ?? 0), at];
  };
  const today = last?.ok && last.spentTodayUsd !== null && last.at.slice(0, 10) === day ? (ledger?.spentToday(id, now) ?? null) : null;
  const [utcDayUsd, utcDayAt] = figure(`${day}T00:00:00.000Z`, today);
  const [utcMonthUsd, utcMonthAt] = figure(`${day.slice(0, 7)}-01T00:00:00.000Z`, ledger?.spentThisMonth(id, now) ?? null);
  return { utcDayUsd, utcDayAt, utcMonthUsd, utcMonthAt };
}

/** Two published figures, or one: only those read in the current UTC day or month stand, the larger of them. */
export function currentSpend(a: Published, b: Published | null, now: Date): Published {
  const pick = (length: number, x: [number | null, string | null], y: [number | null, string | null]): [number | null, string | null] => {
    const live = [x, y].filter((f): f is [number, string] => f[0] !== null && f[1] !== null && f[1].slice(0, length) === now.toISOString().slice(0, length));
    return live.length === 0 ? [null, null] : [Math.max(...live.map((f) => f[0])), live.map((f) => f[1]).sort().pop()!];
  };
  const [utcDayUsd, utcDayAt] = pick(10, [a.utcDayUsd, a.utcDayAt], [b?.utcDayUsd ?? null, b?.utcDayAt ?? null]);
  const [utcMonthUsd, utcMonthAt] = pick(7, [a.utcMonthUsd, a.utcMonthAt], [b?.utcMonthUsd ?? null, b?.utcMonthAt ?? null]);
  return { utcDayUsd, utcDayAt, utcMonthUsd, utcMonthAt };
}

export const isRemoved = (e: object): e is Removed => "removedAt" in e;

/** An id `PaygAccounts` makes: a catalog provider's (or `other`) and eight hex. No other shape travels. */
export function accountIdOk(id: string): boolean {
  const m = /^([a-z0-9-]{1,50})-[0-9a-f]{8}$/.exec(id);
  return m !== null && (m[1] === "other" || providerById(m[1]!) !== null);
}
const subscriptionIdOk = (id: string): boolean => /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) && (/^sub-[a-z0-9-]+-[0-9a-f]{6}$/.test(id) || !unsafe(id));

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const money = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e8 ? v : null);
const word = (v: unknown, list: ReadonlySet<string>): string | null => (v === null || v === undefined ? null : typeof v === "string" && list.has(v) ? v : "other");
const dayWord = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const monthWord = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}$/.test(v) ? v : null);

/** Words the owner typed: as they are, or `WITHHELD`. */
export function typed(v: unknown, max: number): string | null {
  if (typeof v !== "string" || v === "" || v.length > max || /[\x00-\x1f\x7f]/.test(v)) return null;
  return unsafe(v) ? WITHHELD : v;
}

/** A catalog provider, or `other:<name>` where the name passes the check, else `other`. Anything else is no provider. */
export function providerWord(v: unknown): string | null {
  if (!isProviderId(v)) return null;
  return v.startsWith("other:") && unsafe(v.slice(6)) ? "other" : v;
}

/** The cleaners, holding the clock a stated time is judged against. */
function cleaners(now: number) {
  const time = (v: unknown): string | null => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
    const t = Date.parse(v);
    return Number.isFinite(t) && t <= now + SKEW_MS ? new Date(t).toISOString() : null;
  };
  const reading = (v: unknown): ReadingEntry | null => {
    if (!isMap(v)) return null;
    const at = time(v["at"]);
    if (!at) return null;
    return {
      at,
      source: v["source"] === "page" ? "page" : "api",
      ok: v["ok"] === true,
      code: word(v["code"], READING_CODES),
      balanceUsd: money(v["balanceUsd"]),
      spentUsd: money(v["spentUsd"]),
      period: v["period"] === "day" || v["period"] === "month" ? v["period"] : null,
      spentTodayUsd: money(v["spentTodayUsd"]),
    };
  };
  const facts = (v: Record<string, unknown>): AccountFacts => ({
    checkAt: time(v["checkAt"]),
    ok: typeof v["ok"] === "boolean" ? v["ok"] : null,
    code: word(v["code"], CHECK_CODES),
    creditUsd: money(v["creditUsd"]),
    day: dayWord(v["day"]),
    dayUsd: money(v["dayUsd"]),
    month: monthWord(v["month"]),
    monthUsd: money(v["monthUsd"]),
    utcDayUsd: money(v["utcDayUsd"]),
    utcDayAt: time(v["utcDayAt"]),
    utcMonthUsd: money(v["utcMonthUsd"]),
    utcMonthAt: time(v["utcMonthAt"]),
    reading: reading(v["reading"]),
  });
  const removed = (v: Record<string, unknown>): Removed | null => {
    const removedAt = time(v["removedAt"]);
    const by = v["by"];
    return removedAt ? { removedAt, ...(v["everywhere"] === true ? { everywhere: true as const } : {}), ...(typeof by === "string" && /^[a-z0-9-]{1,24}$/.test(by) ? { by } : {}) } : null;
  };
  const account = (v: unknown): AccountRow | Removed | null => {
    if (!isMap(v)) return null;
    if ("removedAt" in v) return removed(v);
    const provider = providerWord(v["provider"]);
    const label = typed(v["label"], 60);
    const kind = v["kind"];
    const cap = v["capDayUsd"];
    const createdAt = time(v["createdAt"]);
    const updatedAt = time(v["updatedAt"]);
    if (!provider || !label || (kind !== "inference" && kind !== "search" && kind !== "media") || typeof v["shared"] !== "boolean") return null;
    if (!(cap === null || (typeof cap === "number" && Number.isFinite(cap) && cap >= 0 && cap <= CAP_MAX_USD))) return null;
    if (!createdAt || !updatedAt) return null;
    // Exactly eight hex with the time of its seal, or neither.
    const sealedAt = time(v["sealedAt"]);
    const print = typeof v["fingerprint"] === "string" && PRINT_RE.test(v["fingerprint"]) && sealedAt ? v["fingerprint"] : null;
    const keyAt = time(v["keyAt"]);
    const keyPrint = typeof v["keyPrint"] === "string" && PRINT_RE.test(v["keyPrint"]) && keyAt ? v["keyPrint"] : null;
    return { ...(keyAt && keyPrint ? { keyAt, keyPrint } : {}), provider, label, kind, shared: v["shared"], capDayUsd: cap, createdAt, updatedAt, fingerprint: print, sealedAt: print ? sealedAt : null, usable: v["usable"] === true, ...facts(v) };
  };
  const subscription = (v: unknown): SubscriptionRow | Removed | null => {
    if (!isMap(v)) return null;
    if ("removedAt" in v) return removed(v);
    const provider = providerWord(v["provider"]);
    const plan = typed(v["plan"], 80);
    const price = v["priceUsd"];
    const day = v["renewDay"];
    const createdAt = time(v["createdAt"]);
    const updatedAt = time(v["updatedAt"]);
    const surfaces = v["surfaces"];
    if (!provider || !plan || !createdAt || !updatedAt || (v["interval"] !== "month" && v["interval"] !== "year")) return null;
    if (!(price === null || (typeof price === "number" && price >= 0 && price <= CAP_MAX_USD))) return null;
    if (!(day === null || (typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 31))) return null;
    if (!Array.isArray(surfaces) || surfaces.length > 12) return null;
    return { provider, plan, priceUsd: price, interval: v["interval"], renewDay: day, surfaces: surfaces.flatMap((s) => (surfaceOk(s) ? [s] : [])), createdAt, updatedAt };
  };
  const scheme = (v: unknown): SchemeState | null => {
    if (!isMap(v) || !Array.isArray(v["tiers"]) || !isMap(v["caps"])) return null;
    const setAt = time(v["setAt"]);
    const crowdMax = v["crowdMax"];
    if (!setAt || typeof crowdMax !== "number" || !Number.isInteger(crowdMax) || crowdMax < 1 || crowdMax > 5) return null;
    const tiers: SchemeState["tiers"] = [];
    for (const t of v["tiers"].slice(0, 200)) {
      if (isMap(t) && t["kind"] === "sub" && Array.isArray(t["plans"])) tiers.push({ kind: "sub", plans: t["plans"].filter((p): p is string => typeof p === "string" && subscriptionIdOk(p)) });
      else if (isMap(t) && t["kind"] === "paid" && typeof t["entry"] === "string" && accountIdOk(t["entry"])) tiers.push({ kind: "paid", entry: t["entry"] });
      else return null;
    }
    const caps = Object.fromEntries(Object.entries(v["caps"]).flatMap(([id, c]) => (accountIdOk(id) && typeof c === "number" && c > 0 && c <= 1e8 ? [[id, c] as const] : [])));
    return { tiers, crowdMax, setAt, caps };
  };
  // No skew here: a time ahead of this clock would stand as the newest reading and let hermes run on it for hours.
  const split = (v: unknown): PlanSplit | null => {
    if (!isMap(v) || v["plan"] !== "nous") return null;
    const at = time(v["at"]);
    const planCredit = money(v["planCredit"]);
    const topUp = money(v["topUp"]);
    if (!at || Date.parse(at) > now || planCredit === null || topUp === null) return null;
    const spent = money(v["spent"]);
    const granted = money(v["granted"]);
    return { plan: "nous", at, planCredit, topUp, ...(spent !== null && spent >= 0 ? { spent } : {}), ...(granted !== null && granted >= 0 ? { granted } : {}) };
  };
  return { time, facts, account, subscription, scheme, split };
}

const surfaceOk = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,59}$/.test(s) && !unsafe(s);

function cleanMap<T>(v: unknown, key: (k: string) => boolean, clean: (e: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isMap(v)) return out;
  for (const [k, e] of Object.entries(v)) {
    const made = key(k) ? clean(e) : null;
    if (made) out[k] = made;
  }
  return out;
}

/** A state from anywhere (this node's rows, another node's document, this node's file), as the allowlist takes it. */
export function cleanState(v: unknown, now: number = Date.now()): PaymentsState {
  const s = isMap(v) ? v : {};
  const { time, facts, account, subscription, scheme, split } = cleaners(now);
  const pages = new Set(allPages().map((p) => p.id));
  return {
    cursor: time(s["cursor"]),
    planCredit: split(s["planCredit"]),
    accounts: cleanMap(s["accounts"], accountIdOk, account),
    subscriptions: cleanMap(s["subscriptions"], subscriptionIdOk, subscription),
    scheme: scheme(s["scheme"]),
    env: cleanMap(s["env"], (k) => ENV_ACCOUNT_IDS.includes(k), (e) => (isMap(e) ? facts(e) : null)),
    allowances: cleanMap(s["allowances"], surfaceOk, (e) => {
      if (!isMap(e) || typeof e["out"] !== "boolean") return null;
      // A stated end may be later than now: it is when the allowance returns.
      const until = typeof e["until"] === "string" && Number.isFinite(Date.parse(e["until"])) ? new Date(Date.parse(e["until"])).toISOString() : null;
      return { out: e["out"], until };
    }),
    pages: cleanMap(s["pages"], (k) => pages.has(k), (e) => {
      const at = isMap(e) ? time(e["at"]) : null;
      return isMap(e) && at ? { at, code: word(e["code"], PAGE_CODES) ?? "other", heldAt: time(e["heldAt"]), node: typeof e["node"] === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(e["node"]) ? e["node"] : null } : null;
    }),
    choices: cleanMap(s["choices"], (k) => providerById(k) !== null, (e) => {
      const at = isMap(e) ? time(e["at"]) : null;
      return isMap(e) && at && (e["choice"] === "console" || e["choice"] === "export") ? { choice: e["choice"], at } : null;
    }),
    sealed: cleanMap(s["sealed"], accountIdOk, (e) => (isMap(e) ? { at: time(e["at"]), deletedAt: time(e["deletedAt"]), why: word(e["why"], UNSEALED_WHY) } : null)),
  };
}

const later = (a: string | null, b: string | null): boolean => (a ?? "") > (b ?? "");

export function mergeFacts(a: AccountFacts, b: AccountFacts): AccountFacts {
  const check = later(b.checkAt, a.checkAt) ? b : a;
  const spend = (x: string | null, xv: number | null, y: string | null, yv: number | null): [string | null, number | null] =>
    x === y ? [x, xv === null ? yv : yv === null ? xv : Math.max(xv, yv)] : later(y, x) ? [y, yv] : [x, xv];
  const [day, dayUsd] = spend(a.day, a.dayUsd, b.day, b.dayUsd);
  const [month, monthUsd] = spend(a.month, a.monthUsd, b.month, b.monthUsd);
  // Of two days (or months) the later stands; of one, the larger figure.
  const read = (length: number, x: [number | null, string | null], y: [number | null, string | null]): [number | null, string | null] => {
    const [p, q] = [x[1]?.slice(0, length) ?? "", y[1]?.slice(0, length) ?? ""];
    if (p !== q) return p > q ? x : y;
    return x[1] === null ? x : [Math.max(x[0] ?? 0, y[0] ?? 0), later(y[1], x[1]) ? y[1] : x[1]];
  };
  const [utcDayUsd, utcDayAt] = read(10, [a.utcDayUsd, a.utcDayAt], [b.utcDayUsd, b.utcDayAt]);
  const [utcMonthUsd, utcMonthAt] = read(7, [a.utcMonthUsd, a.utcMonthAt], [b.utcMonthUsd, b.utcMonthAt]);
  return { checkAt: check.checkAt, ok: check.ok, code: check.code, creditUsd: check.creditUsd, day, dayUsd, month, monthUsd, utcDayUsd, utcDayAt, utcMonthUsd, utcMonthAt, reading: later(b.reading?.at ?? null, a.reading?.at ?? null) ? b.reading : a.reading };
}

/** A removal stands against every row not changed after it. */
function mergeRemovable<T extends { updatedAt: string }>(a: T | Removed, b: T | Removed, both: (a: T, b: T) => T): T | Removed {
  if (isRemoved(a) && isRemoved(b)) return later(b.removedAt, a.removedAt) ? b : a;
  if (isRemoved(a)) return later((b as T).updatedAt, a.removedAt) ? b : a;
  if (isRemoved(b)) return later(a.updatedAt, b.removedAt) ? a : b;
  return both(a, b);
}

/** The later row's own fields; of two changed at the same moment, the tighter cap and `shared`. A withheld word never replaces a word. */
function mergeRow(a: AccountRow, b: AccountRow): AccountRow {
  const row = later(b.updatedAt, a.updatedAt) ? b : a;
  const tie = a.updatedAt === b.updatedAt;
  // The fingerprint goes forward by its own seal's time alone, so an older state never brings back a replaced key's.
  const sealed = later(b.sealedAt, a.sealedAt) ? b : a;
  const key = later(b.keyAt ?? null, a.keyAt ?? null) ? b : a;
  const tighter = a.capDayUsd === null ? b.capDayUsd : b.capDayUsd === null ? a.capDayUsd : Math.min(a.capDayUsd, b.capDayUsd);
  return {
    ...mergeFacts(a, b),
    provider: a.provider,
    label: row.label === WITHHELD ? (row === a ? b.label : a.label) : row.label,
    kind: row.kind,
    shared: tie ? a.shared && b.shared : row.shared,
    capDayUsd: tie ? tighter : row.capDayUsd,
    createdAt: a.createdAt < b.createdAt ? a.createdAt : b.createdAt,
    updatedAt: row.updatedAt,
    fingerprint: sealed.fingerprint,
    sealedAt: sealed.sealedAt,
    ...(key.keyAt && key.keyPrint ? { keyAt: key.keyAt, keyPrint: key.keyPrint } : {}),
    usable: row.usable,
  };
}

function mergeSubscription(a: SubscriptionRow, b: SubscriptionRow): SubscriptionRow {
  const row = later(b.updatedAt, a.updatedAt) ? b : a;
  return { ...row, plan: row.plan === WITHHELD ? (row === a ? b.plan : a.plan) : row.plan };
}

export function mergeState(a: PaymentsState, b: PaymentsState): PaymentsState {
  const by = <T>(x: Record<string, T>, y: Record<string, T>, pick: (p: T, q: T) => T): Record<string, T> => {
    const out = { ...x };
    for (const [k, v] of Object.entries(y)) out[k] = out[k] === undefined ? v : pick(out[k]!, v);
    return out;
  };
  return {
    cursor: later(b.cursor, a.cursor) ? b.cursor : a.cursor,
    planCredit: later(b.planCredit?.at ?? null, a.planCredit?.at ?? null) || (b.planCredit?.at === a.planCredit?.at && a.planCredit?.granted === undefined) ? b.planCredit : a.planCredit,
    accounts: by(a.accounts, b.accounts, (p, q) => mergeRemovable(p, q, mergeRow)),
    subscriptions: by(a.subscriptions, b.subscriptions, (p, q) => mergeRemovable(p, q, mergeSubscription)),
    scheme: later(b.scheme?.setAt ?? null, a.scheme?.setAt ?? null) ? b.scheme : a.scheme,
    env: by(a.env, b.env, mergeFacts),
    // No time of their own: the second is the later word.
    allowances: { ...a.allowances, ...b.allowances },
    // A hold stays once set: it is released on a node by the manager's ruling there, never by another node's state.
    pages: by(a.pages, b.pages, (p, q) => ({ ...(later(q.at, p.at) ? q : p), heldAt: p.heldAt ?? q.heldAt })),
    choices: by(a.choices, b.choices, (p, q) => (later(q.at, p.at) ? q : p)),
    sealed: by(a.sealed, b.sealed, (p, q) => (later(q.deletedAt ?? q.at, p.deletedAt ?? p.at) ? q : p)),
  };
}

/**
 * What this node has been told by earlier holders, and what the owner removed here, kept in a file beside the store so a restart does not forget
 * either. Nothing is written until a state is imported or a removal is noted under the job, so a node with no `job-payments` has no file.
 */
export class CarriedPayments {
  readonly #file: string | null;
  readonly #now: () => number;
  #state: PaymentsState;
  #seeded = false;
  /** The file was there and could not be read or parsed; it is moved aside, never deleted, and the job's next read restores what it can. */
  readonly unreadable: boolean = false;

  constructor(file: string | null, now: () => number = Date.now) {
    this.#file = file;
    this.#now = now;
    let read: unknown = null;
    if (file && existsSync(file)) {
      try {
        read = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        this.unreadable = true;
        renameSync(file, `${file}.unreadable-${Date.now()}`);
      }
    }
    this.#seeded = isMap(read) && read["seeded"] === true;
    this.#state = cleanState(isMap(read) ? read["state"] : null, now());
  }

  get state(): PaymentsState {
    return this.#state;
  }

  /** An earlier holder's state has been read here: only then may a node that is not the mini write a profile. */
  get seeded(): boolean {
    return this.#seeded;
  }

  get used(): boolean {
    return !!this.#file && existsSync(this.#file);
  }

  /** Another holder's state, already cleaned. */
  import(state: PaymentsState): void {
    this.#seeded = true;
    this.#state = mergeState(this.#state, state);
    this.#save();
  }

  remove(part: "accounts" | "subscriptions", id: string, at: Date, more: Pick<Removed, "everywhere" | "by"> = {}): void {
    const gone = { removedAt: at.toISOString(), ...more };
    this.#state = { ...this.#state, [part]: { ...this.#state[part], [id]: gone } };
    this.#save();
  }

  /** An account's spend today and this month as earlier holders reported it; 0 and null where they said nothing of this period. */
  spent(id: string, day: string): { today: number; month: number | null } {
    const row = this.#state.accounts[id];
    const facts = this.#state.env[id] ?? (row && !isRemoved(row) ? row : undefined);
    return { today: facts && facts.day === day ? (facts.dayUsd ?? 0) : 0, month: facts && facts.month === day.slice(0, 7) ? facts.monthUsd : null };
  }

  /** The fingerprint of the key last sealed, as earlier holders said it. */
  sealedPrint(id: string): { fingerprint: string; sealedAt: string } | null {
    const row = this.#state.accounts[id];
    return row && !isRemoved(row) && row.fingerprint && row.sealedAt ? { fingerprint: row.fingerprint, sealedAt: row.sealedAt } : null;
  }

  /** The publishable spend earlier holders said of an account, whenever it was read; `currentSpend` drops what has ended. */
  published(id: string): Published | null {
    const row = this.#state.accounts[id];
    return this.#state.env[id] ?? (row && !isRemoved(row) ? row : null);
  }

  #save(): void {
    if (!this.#file) return;
    writeFileSync(`${this.#file}.tmp`, JSON.stringify({ seeded: this.#seeded, state: this.#state }), { mode: 0o600 });
    renameSync(`${this.#file}.tmp`, this.#file);
  }
}
