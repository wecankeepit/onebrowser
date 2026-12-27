/**
 * The provider check calls (payments card P2): one cheap, read-only request per account that says whether its key is
 * still good, and, where the provider says, how much credit is left. Daemon code only: the key is read from the
 * Keychain (or `.env`) for the call and goes in a header, never in the URL; nothing of the provider's answer is recorded
 * but a short word, so no body, error text or header is stored, logged or shown. `fetch` is injected: a test never calls
 * a provider.
 *
 * The call per provider is data, in `providers.ts` (`check`): a provider with none (`other:<name>`, brave, exa, tinker) is never
 * checked and so never `usable`.
 */
import { randomInt } from "node:crypto";
import { checkSpecOf, checkSpecsOf, providerById, type CheckSpec } from "./providers.ts";

/** A check's word for why it failed. `unavailable` is a 429 or a provider-side error: not the key's fault. */
export type CheckCode = "unauthorized" | "no_credit" | "network" | "unavailable" | "keychain" | "unproven";

export interface CheckResult {
  ok: boolean;
  code: CheckCode | null;
  /** Dollars the provider says remain (openrouter's limit, deepseek's balance); null where it says nothing. */
  creditLeftUsd: number | null;
}

export type CheckFetch = (url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string; redirect: "manual"; signal: AbortSignal }) => Promise<{ status: number; json: () => Promise<unknown> }>;

export const CHECK_TIMEOUT_MS = 15_000;

/** The headers a check sends: the key in one header, never in the URL. */
export function checkHeaders(spec: CheckSpec, key: string): Record<string, string> {
  const auth: Record<string, string> = spec.auth === "bearer" ? { authorization: `Bearer ${key}` } : spec.auth === "key" ? { authorization: `Key ${key}` } : { [spec.auth]: key };
  return { ...auth, ...(spec.headers ?? {}), accept: "application/json" };
}

/** Whether a provider has a check at all. */
export function hasCheck(provider: string): boolean {
  return checkSpecOf(provider) !== null;
}

/** The dollars a provider's answer says remain, by the spec's reader; null when it says nothing usable. */
function balanceOf(reader: NonNullable<CheckSpec["balance"]>, body: unknown): number | null {
  if (reader === "openrouter") {
    const data = (body as { data?: { limit_remaining?: unknown } } | null)?.data;
    return typeof data?.limit_remaining === "number" && Number.isFinite(data.limit_remaining) ? data.limit_remaining : null;
  }
  if (reader === "heygen") {
    // Card HG1: {data: {billing_type, wallet: {currency, remaining_balance}, ...}}. Only a wallet in dollars states dollars; credits are never made into them.
    const wallet = (body as { data?: { billing_type?: unknown; wallet?: { currency?: unknown; remaining_balance?: unknown } | null } } | null)?.data;
    const n = wallet?.billing_type === "wallet" && wallet.wallet?.currency === "usd" ? wallet.wallet.remaining_balance : null;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  }
  // deepseek: {is_available, balance_infos: [{currency, total_balance: "12.34"}]}
  const infos = (body as { balance_infos?: { currency?: unknown; total_balance?: unknown }[] } | null)?.balance_infos;
  const usd = Array.isArray(infos) ? infos.find((i) => i?.currency === "USD") : undefined;
  const n = typeof usd?.total_balance === "string" || typeof usd?.total_balance === "number" ? Number(usd.total_balance) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Provider answers that say a key is invalid in a 400 (Google's `API_KEY_INVALID`), read from the body for the word and not kept. */
const INVALID_KEY_BODY = /API_KEY_INVALID|API_KEY_EXPIRED|API key not valid|API key expired/i;

/**
 * A made-up key in a provider's public shape, for the proof that its check refuses one (service.ts): a catalog prefix
 * where it has one, then random characters to the shape's length. It is made here, from the system's random source, sent
 * once to the provider's check and dropped; it is no one's key.
 */
export function madeUpKey(provider: string): string {
  const shape = providerById(provider)?.keyShapes[0];
  const prefix = shape?.prefix ?? "";
  const length = shape?.length ? shape.length[0] : prefix ? prefix.length + 48 : 40;
  const alphabet = shape?.charset === "alnum" ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" : "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  let out = prefix;
  while (out.length < length) out += alphabet[randomInt(alphabet.length)];
  return out;
}

/**
 * The provider's check on a key. A provider with more than one kind of key (`alsoCheck`) is asked in turn while each says
 * `unauthorized`: the first to take the key decides, and the key is refused only when every one refuses it.
 */
export async function checkKey(provider: string, key: string, fetcher: CheckFetch): Promise<CheckResult | null> {
  const specs = checkSpecsOf(provider);
  if (specs.length === 0) return null;
  let last: CheckResult | null = null;
  for (const spec of specs) {
    last = await checkOne(spec, key, fetcher);
    if (last.code !== "unauthorized") return last;
  }
  return last;
}

async function checkOne(spec: CheckSpec, key: string, fetcher: CheckFetch): Promise<CheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const response = await fetcher(spec.url, { method: spec.method ?? "GET", headers: checkHeaders(spec, key), ...(spec.body !== undefined ? { body: spec.body } : {}), redirect: "manual", signal: controller.signal });
    const status = response.status;
    if (status === 401 || status === 403) return { ok: false, code: "unauthorized", creditLeftUsd: null };
    if (status === 402) return { ok: false, code: "no_credit", creditLeftUsd: null };
    // Google answers a bad key with a 400 whose body names it; the body is read for that and dropped.
    if (status === 400 && INVALID_KEY_BODY.test(JSON.stringify(await response.json().catch(() => null)) ?? "")) return { ok: false, code: "unauthorized", creditLeftUsd: null };
    if (spec.accepted?.includes(status)) return { ok: true, code: null, creditLeftUsd: null };
    if (status < 200 || status >= 300) return { ok: false, code: "unavailable", creditLeftUsd: null };
    let credit: number | null = null;
    if (spec.balance) credit = balanceOf(spec.balance, await response.json().catch(() => null));
    if (credit !== null && credit <= 0) return { ok: false, code: "no_credit", creditLeftUsd: credit };
    return { ok: true, code: null, creditLeftUsd: credit };
  } catch {
    return { ok: false, code: "network", creditLeftUsd: null };
  } finally {
    clearTimeout(timer);
  }
}
