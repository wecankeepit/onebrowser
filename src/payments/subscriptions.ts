/**
 * The owner's flat-fee plans (payments card P2b): rows in the store, entered on the page. A plan holds what the owner says
 * the owner pays: provider, plan name, price per interval (null while unknown), the day it renews, and the surfaces whose
 * allowance it covers. No secret is held here. Config's `payments.subscriptions` is only an import, once at start.
 */
import { randomBytes } from "node:crypto";
import type { PaygSubscriptionRow, Store } from "../store/index.ts";
import { AccountError } from "./accounts.ts";
import { isProviderId, OTHER_NAME, providerById } from "./providers.ts";

export const PLAN_MAX = 80;
export const NOTE_MAX = 200;
export const PRICE_MAX_USD = 100_000;
export const SURFACES_MAX = 12;

export interface SubscriptionDeps {
  store: Store;
  record?: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  /** Card P4 (multi-node §14.3): the owner removed a plan here. */
  onRemoved?: (id: string) => void;
  now?: () => Date;
  newId?: (provider: string) => string;
}

const bad = (code: string, message: string) => new AccountError(400, code, message);

function planOf(value: unknown): string {
  if (typeof value !== "string") throw bad("bad_plan", "the plan must be text");
  const plan = value.trim();
  if (plan === "") throw bad("bad_plan", "the plan cannot be empty");
  if (plan.length > PLAN_MAX) throw bad("bad_plan", `the plan is longer than ${PLAN_MAX} characters`);
  if (/[\x00-\x1f\x7f]/.test(plan)) throw bad("bad_plan", "the plan has a control character in it");
  return plan;
}

function priceOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+(\.\d{1,2})?$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > PRICE_MAX_USD) throw bad("bad_price", `the price must be a number of dollars from 0 to ${PRICE_MAX_USD}, or empty while unknown`);
  return Math.round(n * 100) / 100;
}

function intervalOf(value: unknown): "month" | "year" {
  if (value === "month" || value === "year") return value;
  throw bad("bad_interval", "the interval must be month or year");
}

function renewDayOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,2}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 31) throw bad("bad_renew_day", "the renewal day must be a day of the month, 1 to 31, or empty");
  return n;
}

function surfacesOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > SURFACES_MAX || value.some((v) => typeof v !== "string" || v.trim() === "" || v.length > 60 || /[\x00-\x1f\x7f]/.test(v))) {
    throw bad("bad_surfaces", `surfaces must be a list of at most ${SURFACES_MAX} names (catalog sites and program surfaces)`);
  }
  return [...new Set((value as string[]).map((v) => v.trim()))];
}

function noteOf(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > NOTE_MAX || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) throw bad("bad_note", `the note must be text of at most ${NOTE_MAX} characters`);
  return value.trim();
}

function providerOf(value: unknown): string {
  if (isProviderId(value)) return value;
  throw bad("bad_provider", "the provider must be one of the catalog's ids, or other:<a name for it>");
}

/** The surfaces the catalog gives a plan of that name, when the caller names none. */
function catalogSurfaces(provider: string, plan: string): string[] {
  const found = providerById(provider)?.plans.find((p) => p.name.toLowerCase() === plan.toLowerCase());
  return found ? [...found.surfaces] : [];
}

/** The next day a plan renews, YYYY-MM-DD (UTC), from the day of the month; a short month renews on its last day. */
export function nextRenewal(renewDay: number, now: Date): string {
  const lastOf = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  let day = Math.min(renewDay, lastOf(y, m));
  if (day < now.getUTCDate()) {
    m += 1;
    if (m > 11) (m = 0, y += 1);
    day = Math.min(renewDay, lastOf(y, m));
  }
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export class PaygSubscriptions {
  readonly #deps: SubscriptionDeps;
  constructor(deps: SubscriptionDeps) {
    this.#deps = deps;
  }

  list(): PaygSubscriptionRow[] {
    return this.#deps.store.paygSubscriptions();
  }

  get(id: string): PaygSubscriptionRow {
    const row = this.#deps.store.paygSubscription(id);
    if (!row) throw new AccountError(404, "no_such_subscription", "there is no such subscription");
    return row;
  }

  create(input: { provider?: unknown; plan?: unknown; priceUsd?: unknown; interval?: unknown; renewDay?: unknown; surfaces?: unknown; note?: unknown }): PaygSubscriptionRow {
    const provider = providerOf(input.provider);
    const plan = planOf(input.plan);
    const surfaces = input.surfaces === undefined ? catalogSurfaces(provider, plan) : surfacesOf(input.surfaces);
    const id = (this.#deps.newId ?? ((p) => `sub-${p.startsWith("other") ? "other" : p}-${randomBytes(3).toString("hex")}`))(provider);
    const row = this.#deps.store.insertPaygSubscription(
      { id, provider, plan, priceUsd: priceOf(input.priceUsd), interval: input.interval === undefined ? "month" : intervalOf(input.interval), renewDay: renewDayOf(input.renewDay), surfaces, note: noteOf(input.note) },
      this.#now(),
    );
    this.#deps.record?.({ level: "info", type: "payments.subscription_added", msg: `subscription ${id} added (${provider})` });
    return row;
  }

  update(id: string, change: { provider?: unknown; plan?: unknown; priceUsd?: unknown; interval?: unknown; renewDay?: unknown; surfaces?: unknown; note?: unknown }): PaygSubscriptionRow {
    const next: Parameters<Store["updatePaygSubscription"]>[1] = {};
    if (change.provider !== undefined) next.provider = providerOf(change.provider);
    if (change.plan !== undefined) next.plan = planOf(change.plan);
    if (change.priceUsd !== undefined) next.priceUsd = priceOf(change.priceUsd);
    if (change.interval !== undefined) next.interval = intervalOf(change.interval);
    if (change.renewDay !== undefined) next.renewDay = renewDayOf(change.renewDay);
    if (change.surfaces !== undefined) next.surfaces = surfacesOf(change.surfaces);
    if (change.note !== undefined) next.note = noteOf(change.note);
    if (Object.keys(next).length === 0) throw bad("nothing_to_change", "send a field to change: provider, plan, priceUsd, interval, renewDay, surfaces or note");
    const row = this.#deps.store.updatePaygSubscription(id, next, this.#now());
    if (!row) throw new AccountError(404, "no_such_subscription", "there is no such subscription");
    this.#deps.record?.({ level: "info", type: "payments.subscription_changed", msg: `subscription ${id} changed` });
    return row;
  }

  remove(id: string): { id: string; removed: true } {
    this.get(id);
    this.#deps.store.deletePaygSubscription(id);
    this.#deps.onRemoved?.(id);
    this.#deps.record?.({ level: "info", type: "payments.subscription_removed", msg: `subscription ${id} removed` });
    return { id, removed: true };
  }

  /**
   * Config's `payments.subscriptions`, taken into the store once at start: each id the store lacks becomes a plan with no
   * price (config has none), monthly, its renewal day from `renews`. The page is where plans are kept after that.
   */
  importConfig(entries: readonly { id: string; provider: string; plan: string; surfaces: readonly string[]; renews?: string | undefined }[]): number {
    let imported = 0;
    for (const entry of entries) {
      if (this.#deps.store.paygSubscription(entry.id)) continue;
      const provider = isProviderId(entry.provider) ? entry.provider : OTHER_NAME.test(`other:${entry.provider}`) ? `other:${entry.provider}` : null;
      if (!provider) continue;
      const day = entry.renews ? Number(entry.renews.slice(8, 10)) : null;
      this.#deps.store.insertPaygSubscription({ id: entry.id, provider, plan: entry.plan, priceUsd: null, interval: "month", renewDay: day, surfaces: [...entry.surfaces], note: "imported from config" }, this.#now());
      imported++;
    }
    if (imported) this.#deps.record?.({ level: "info", type: "payments.subscription_added", msg: `${imported} subscription(s) imported from config` });
    return imported;
  }

  #now(): Date {
    return this.#deps.now ? this.#deps.now() : new Date();
  }
}
