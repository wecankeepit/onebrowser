/**
 * Spend ingest and caps (payments card P4; contract proposals/payments-profile.md §8.3).
 *
 * bloomwinnow's Functions write `users/{owner}/bridge/v1/spend/{id}` = `{at, accountId, provider, model, inputTokens,
 * outputTokens, costUsd, costFrom: "provider"|"estimate", requestId, step}`, one per paid call, append-only; the bridge's user
 * may read it. On the bridge's heartbeat, at most once a minute and only while `payments.spend` is on (read live), this reads
 * the documents at or after where the last read got to (less ten minutes, so a document written a little late is not missed;
 * a document id is kept once), keeps each well-formed one in `payg_spend`, and sums per account per day in the computer's zone.
 *
 * - **A malformed document is counted and skipped, and its body is never logged:** only its id and a fixed word go in an event.
 *   Only the agreed fields are read; a field the contract does not name is ignored, not kept.
 * - **A cap stops, it never deletes:** `capReached` says an account has spent its day's cap (at or over); the caller makes the
 *   account `usable: false` with `cap` as the reason. Nothing here touches a sealed copy.
 * - **A spend row for an account we do not hold is unexplained:** `unexplained` lists them for the page's act items.
 *
 * Every sentence here is fixed text plus an id, a count or an HTTP status. No key, prompt or answer is in a document or a row.
 */
import type { PaygSpendRow, Store } from "../store/index.ts";
import { ownZone } from "../config/zone.ts";

/** The collection is read at most this often. */
export const SPEND_EVERY_MS = 60_000;
/** A read goes back this far before the cursor, so a document that became visible late is still met. Ingest is idempotent on the id. */
export const SPEND_OVERLAP_MS = 10 * 60_000;
/** The first read, with no cursor, goes back this far. */
export const SPEND_FIRST_LOOKBACK_MS = 3 * 24 * 3_600_000;
/** Documents per request, and requests per pass. */
export const SPEND_PAGE = 200;
export const SPEND_PAGES = 5;
/** Unexplained spend is shown for this many days. */
export const UNEXPLAINED_DAYS = 7;
/** After a refused read, the collection waits this long. */
export const SPEND_RETRY_MS = 10 * 60_000;
/** What the pass needs of the Firestore client: the collection from a time on, as the bridge's user. */
export interface SpendClient {
  since(parent: string, collection: string, field: string, from: Date, limit: number): Promise<{ path: string; data: Record<string, unknown> }[]>;
}

export interface SpendConfig {
  spend: boolean;
}

export type SpendStore = Pick<Store, "addPaygSpend" | "paygSpentOn" | "paygSpentSince" | "paygSpendByAccount" | "paygSpendCursor" | "setPaygSpendCursor">;

export interface SpendDeps {
  store: SpendStore;
  config: () => SpendConfig | null;
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  now?: () => number;
  /** Card P4 (multi-node §14.3): this node's part in `job-payments`; absent, no hold governs it. */
  job?: () => "ungoverned" | "holder" | "blocked";
}

/** The day (YYYY-MM-DD) a moment falls on where the computer is. */
export function spendDay(at: number | Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ownZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ACCOUNT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9:_.-]{0,59}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const PRINTABLE_RE = /^[^\x00-\x1f\x7f]+$/;
const TOKENS_MAX = 1_000_000_000;
export const COST_MAX_USD = 100_000;

export type SpendParse = { ok: true; row: PaygSpendRow } | { ok: false; word: string };

const tokens = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= TOKENS_MAX;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length >= 1 && v.length <= max && PRINTABLE_RE.test(v);

/**
 * One spend document as a row, or the fixed word for the first thing wrong with it. The word names a field, never its content.
 * `path` is the document's path; its last segment is the id.
 */
export function parseSpend(path: string, data: Record<string, unknown>): SpendParse {
  const docId = path.slice(path.lastIndexOf("/") + 1);
  if (!ID_RE.test(docId)) return { ok: false, word: "id" };
  const at = data["at"];
  if (typeof at !== "string" || !ISO_RE.test(at) || Number.isNaN(Date.parse(at))) return { ok: false, word: "at" };
  const accountId = data["accountId"];
  if (typeof accountId !== "string" || !ACCOUNT_RE.test(accountId)) return { ok: false, word: "accountId" };
  const provider = data["provider"];
  if (typeof provider !== "string" || !PROVIDER_RE.test(provider)) return { ok: false, word: "provider" };
  const model = data["model"];
  if (!text(model, 120)) return { ok: false, word: "model" };
  // A call that isn't billed by tokens (a video) leaves both counts out; its cost counts all the same. One count alone is a mistake.
  const uncounted = (data["inputTokens"] ?? null) === null && (data["outputTokens"] ?? null) === null;
  const inputTokens = uncounted ? 0 : data["inputTokens"];
  if (!tokens(inputTokens)) return { ok: false, word: "inputTokens" };
  const outputTokens = uncounted ? 0 : data["outputTokens"];
  if (!tokens(outputTokens)) return { ok: false, word: "outputTokens" };
  const costUsd = data["costUsd"];
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd < 0 || costUsd > COST_MAX_USD) return { ok: false, word: "costUsd" };
  const costFrom = data["costFrom"];
  if (costFrom !== "provider" && costFrom !== "estimate") return { ok: false, word: "costFrom" };
  const requestId = data["requestId"];
  if (!text(requestId, 128)) return { ok: false, word: "requestId" };
  const step = data["step"];
  if (!text(step, 64)) return { ok: false, word: "step" };
  const when = new Date(at);
  return { ok: true, row: { docId, at: when.toISOString(), day: spendDay(when), accountId, provider, model, inputTokens, outputTokens, costUsd, costFrom, requestId, step } };
}

/** An account whose spend has been reported but which is not held here. */
export interface UnexplainedSpend {
  accountId: string;
  usd: number;
  calls: number;
  lastAt: string;
}

export interface SpendStatus {
  on: boolean;
  /** Documents kept since the daemon started, and malformed ones skipped. */
  kept: number;
  skipped: number;
  /** When a pass last read the collection without a refusal; null before one. */
  lastReadAt: string | null;
  /** The fixed word for a refused read, or null. */
  failed: string | null;
}

export class Spend {
  readonly #deps: SpendDeps;
  #lastTry = 0;
  #retryAt = 0;
  #running = false;
  #kept = 0;
  #skipped = 0;
  #lastReadAt: string | null = null;
  #failed: string | null = null;
  /** Whether this term as the job's holder has started its read of the month, and where that read has got to (null: done). */
  #term = false;
  #reread: Date | null = null;
  /** Paths already counted as malformed, so an overlap read does not count one twice. */
  readonly #bad = new Set<string>();

  constructor(deps: SpendDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.now ? this.#deps.now() : Date.now();
  }

  status(): SpendStatus {
    return { on: this.#deps.config()?.spend === true, kept: this.#kept, skipped: this.#skipped, lastReadAt: this.#lastReadAt, failed: this.#failed };
  }

  /** Dollars an account has spent today by the reports kept. */
  spentTodayUsd(accountId: string): number {
    return this.#deps.store.paygSpentOn(accountId, spendDay(this.#now()));
  }

  /** Whether bloomwinnow's spend reports are being read at all (`payments.spend`): with them off, a month's spend by them is unknown, not zero. */
  reading(): boolean {
    return this.#deps.config()?.spend === true;
  }

  /** Dollars an account has spent this month by the reports kept; only meaningful while `reading()`. */
  spentMonthUsd(accountId: string): number {
    return this.#deps.store.paygSpentSince(accountId, `${spendDay(this.#now()).slice(0, 7)}-01`);
  }

  /** At or over the day's cap. No cap is never reached; a cap of 0 is reached at once. */
  capReached(accountId: string, capPerDayUsd: number | null): boolean {
    return capPerDayUsd !== null && this.spentTodayUsd(accountId) >= capPerDayUsd;
  }

  /** Spend reported for accounts that are not in `known`, the last week. */
  unexplained(known: Iterable<string>): UnexplainedSpend[] {
    const have = new Set(known);
    const from = spendDay(this.#now() - (UNEXPLAINED_DAYS - 1) * 24 * 3_600_000);
    return this.#deps.store.paygSpendByAccount(from).filter((r) => !have.has(r.accountId));
  }

  /**
   * One pass. Does nothing while `payments.spend` is off, less than a minute after the last try, or inside a refusal's wait.
   * Never throws; two passes never overlap.
   */
  async pass(client: SpendClient, owner: string): Promise<void> {
    if (this.#running || this.#deps.config()?.spend !== true) return;
    const role = this.#deps.job?.() ?? "ungoverned";
    if (role === "blocked") {
      this.#term = false;
      return;
    }
    const now = this.#now();
    if (now - this.#lastTry < SPEND_EVERY_MS || now < this.#retryAt) return;
    this.#lastTry = now;
    // A node that takes the job (a start included) reads the month again, so its caps count what the last holder's node was told. A document
    // is kept once by its id, so reading it again adds nothing.
    if (role === "holder" && !this.#term) {
      this.#term = true;
      this.#reread = new Date(`${spendDay(now).slice(0, 7)}-01T00:00:00.000Z`);
    }
    this.#running = true;
    try {
      await this.#pass(client, owner, now);
    } catch {
      // A failure of the store is looked at again on the next pass.
    } finally {
      this.#running = false;
    }
  }

  /** Whether this holder's sums are still short of the month's reports: nothing is published from them until not. */
  catchingUp(): boolean {
    const role = this.#deps.job?.() ?? "ungoverned";
    return this.#deps.config()?.spend === true && role === "holder" && (!this.#term || this.#reread !== null);
  }

  async #pass(client: SpendClient, owner: string, now: number): Promise<void> {
    const cursor = this.#deps.store.paygSpendCursor();
    let from = this.#reread ?? new Date(cursor ? Date.parse(cursor) - SPEND_OVERLAP_MS : now - SPEND_FIRST_LOOKBACK_MS);
    let more = false;
    let kept = 0;
    let skipped = 0;
    let newest = cursor;
    for (let page = 0; page < SPEND_PAGES; page += 1) {
      let docs: { path: string; data: Record<string, unknown> }[];
      try {
        docs = await client.since(`users/${owner}/bridge/v1`, "spend", "at", from, SPEND_PAGE);
      } catch (error) {
        this.#refused(error, now);
        return;
      }
      let top = from.getTime();
      for (const doc of docs) {
        const parsed = parseSpend(doc.path, doc.data);
        if (!parsed.ok) {
          if (!this.#bad.has(doc.path)) {
            this.#bad.add(doc.path);
            skipped += 1;
            const id = doc.path.slice(doc.path.lastIndexOf("/") + 1);
            this.#deps.record({ level: "warn", type: "payments.spend_skipped", msg: `spend: document ${ID_RE.test(id) ? id : "(odd id)"} skipped: bad ${parsed.word}` });
          }
          const at = typeof doc.data["at"] === "string" && ISO_RE.test(doc.data["at"]) ? Date.parse(doc.data["at"]) : NaN;
          if (!Number.isNaN(at)) top = Math.max(top, at);
          continue;
        }
        if (this.#deps.store.addPaygSpend(parsed.row, new Date(now).toISOString())) kept += 1;
        top = Math.max(top, Date.parse(parsed.row.at));
        if (newest === null || parsed.row.at > newest) newest = parsed.row.at;
      }
      more = docs.length >= SPEND_PAGE && top > from.getTime();
      if (docs.length < SPEND_PAGE) break;
      // A full page: go on from its newest time. If it all shares one time there is nowhere further to go this pass.
      if (top <= from.getTime()) break;
      from = new Date(top);
    }
    if (this.#reread !== null) this.#reread = more ? from : null;
    if (newest !== null) this.#deps.store.setPaygSpendCursor(newest);
    this.#kept += kept;
    this.#skipped += skipped;
    this.#lastReadAt = new Date(now).toISOString();
    if (this.#failed !== null) {
      this.#failed = null;
      this.#deps.record({ level: "info", type: "payments.spend_read", msg: "spend: the collection reads again" });
    }
    if (kept > 0) this.#deps.record({ level: "info", type: "payments.spend", msg: `spend: ${kept} new report${kept === 1 ? "" : "s"} from the paired service${skipped ? `, ${skipped} skipped as malformed` : ""}` });
  }

  /** A refused read: one warn event per change of word, and ten minutes' wait. */
  #refused(error: unknown, now: number): void {
    const status = (error as { status?: unknown } | null)?.status;
    const word = typeof status === "number" || (typeof status === "string" && status !== "unreachable" && /^[A-Za-z0-9_]{1,20}$/.test(status)) ? `refused (status ${status})` : "unreachable";
    this.#retryAt = now + SPEND_RETRY_MS;
    if (this.#failed !== word) {
      this.#failed = word;
      this.#deps.record({ level: "warn", type: "payments.spend_refused", msg: `spend: the collection could not be read: ${word}; next try in ${SPEND_RETRY_MS / 60_000} min` });
    }
  }
}
