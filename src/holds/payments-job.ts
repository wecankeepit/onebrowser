/**
 * Card P4 (contract multi-node §14.3): payments as the run-once job `job-payments`. The proofs, the sweep, the page readers, the sealer and
 * spend ask `blocked()` before they run; a write to `sealed/` or `profile/` asks `writeBlocked()`, which wants the hold document to name this
 * node, as bloomwinnow's rule does (the mini's writes are still accepted without it, so the daemon holds itself to it). A node that does not
 * name the identity is never blocked, so it runs payments as before this card.
 */
import type { ResolvedConfig } from "../config/load.ts";
import type { CarriedPayments } from "../payments/carried.ts";
import { DELETE_HERE_KID, type SealClient } from "../payments/seal.ts";
import type { SpendClient } from "../payments/spend.ts";
import type { Store } from "../store/index.ts";
import type { Holds } from "./manager.ts";
import { jobIdentity, type JobGate } from "./jobs.ts";
import { doesUnshared } from "./mini.ts";

export const PAYMENTS_JOB = "payments";
/** A profile is written again after this long though nothing changed (bloomwinnow ignores one older than 24 h). */
export const PROFILE_REPUSH_MS = 12 * 3_600_000;
export const PROFILE_RETRY_MS = 10 * 60_000;

export interface PaymentsJobDeps {
  config: () => ResolvedConfig;
  gate: JobGate;
  holds: () => Pick<Holds, "holdsDocument"> | null | undefined;
}

export class PaymentsJob {
  readonly #deps: PaymentsJobDeps;

  constructor(deps: PaymentsJobDeps) {
    this.#deps = deps;
  }

  /** Whether this node's config puts payments under a hold. */
  governed(): boolean {
    const holds = this.#deps.config().holds;
    return holds.enabled && holds.identities.includes(jobIdentity(PAYMENTS_JOB));
  }

  /** Why payments does not run here now, or null when it may. Governed and no hold manager yet (the start, or a reload) is blocked. */
  blocked(): string | null {
    // Card V4: under no hold it is the mini's alone.
    if (!this.governed()) return doesUnshared(this.#deps.config()) ? null : this.#deps.gate(PAYMENTS_JOB);
    if (!this.#deps.holds()) return `${jobIdentity(PAYMENTS_JOB)}: the holds are not up`;
    return this.#deps.gate(PAYMENTS_JOB);
  }

  /** Why this node writes nothing to `sealed/` or `profile/` now, or null. */
  writeBlocked(): string | null {
    const blocked = this.blocked();
    if (blocked !== null || !this.governed()) return blocked;
    const identity = jobIdentity(PAYMENTS_JOB);
    return this.#deps.holds()!.holdsDocument(identity) ? null : `${identity}: the hold document does not name this node`;
  }

  /** For `Spend`: whether this node runs it under no hold, holds it, or stands by. */
  role(): "ungoverned" | "holder" | "blocked" {
    if (this.blocked() !== null) return "blocked";
    return this.governed() ? "holder" : "ungoverned";
  }
}

/**
 * The owner's own removals and unsharing on this node. A removal leaves a tombstone, so no older state brings the row back. Where this node has no
 * record of a sealed copy (it never had the key, or has not sealed it), the record the sealer deletes by is made: it is the owner's act, deleting
 * spends nothing, and a removed key left sealed could still be used.
 */
export function paymentsOwnerActs(deps: { job: PaymentsJob; carried: CarriedPayments; store: Pick<Store, "setPaygSealed" | "paygSealed" | "markPaygUnsealed">; now?: () => Date; /** Card NK3: this node, where the page says that a removal is for every machine. */ everywhere?: string }) {
  const now = () => (deps.now ?? (() => new Date()))();
  const noted = () => deps.job.governed() || deps.carried.used;
  return {
    account(act: { id: string; what: "removed" | "unshared" | "shared"; noKey: boolean }): void {
      if (act.what === "removed" && noted()) deps.carried.remove("accounts", act.id, now(), deps.everywhere ? { everywhere: true, by: deps.everywhere } : {});
      const live = deps.store.paygSealed().find((r) => r.accountId === act.id && !r.deletedAt);
      if (act.what === "shared") {
        if (live?.kid === DELETE_HERE_KID) deps.store.markPaygUnsealed(act.id, now().toISOString(), "shared_off");
      } else if (!live && deps.job.governed()) deps.store.setPaygSealed(act.id, DELETE_HERE_KID, "", now().toISOString());
    },
    subscription(id: string): void {
      if (noted()) deps.carried.remove("subscriptions", id, now());
    },
  };
}

/** What the stand-in beat needs: the sealer's client (which writes the profile too) and spend's. */
export interface BeatSession {
  store: SealClient & SpendClient;
  owner: string;
}

export interface PaymentsBeatDeps {
  job: PaymentsJob;
  session: () => BeatSession | null;
  spend: { pass(client: SpendClient, owner: string): Promise<void> };
  sealer: { pass(client: SealClient, owner: string): Promise<void> };
  /** The profile's content, or null while nothing is to be published. */
  profile: () => Promise<Record<string, unknown> | null> | null;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
}

/**
 * The bridge's beat reads spend, seals and writes the profile on the mini alone (src/seats/bridge). A node that is not the mini and holds
 * `job-payments`, or is the only computer (card NU2), does the three here. It does nothing where another machine does them.
 */
export class PaymentsBeat {
  readonly #deps: PaymentsBeatDeps;
  #pushed: { content: string; at: number } | null = null;
  #retryAt = 0;
  #running = false;

  constructor(deps: PaymentsBeatDeps) {
    this.#deps = deps;
  }

  async tick(): Promise<void> {
    if (this.#running) return;
    if (this.#deps.job.role() === "blocked") {
      // The next term writes the profile at once, whatever this one wrote.
      this.#pushed = null;
      return;
    }
    const session = this.#deps.session();
    if (!session) return;
    this.#running = true;
    try {
      // Spend first: a holder publishes no profile until it has read the month's reports.
      await this.#deps.spend.pass(session.store, session.owner);
      await this.#deps.sealer.pass(session.store, session.owner);
      await this.#profile(session);
    } finally {
      this.#running = false;
    }
  }

  async #profile(session: BeatSession): Promise<void> {
    const now = (this.#deps.now ?? Date.now)();
    if (now < this.#retryAt) return;
    const content = await this.#deps.profile();
    if (!content || this.#deps.job.writeBlocked() !== null) {
      this.#pushed = null;
      return;
    }
    const text = JSON.stringify(content);
    if (this.#pushed && this.#pushed.content === text && now - this.#pushed.at < PROFILE_REPUSH_MS) return;
    try {
      await session.store.patch(`users/${session.owner}/bridge/v1/profile/current`, { ...content, readAt: new Date(now) });
      this.#pushed = { content: text, at: now };
    } catch (error) {
      this.#retryAt = now + PROFILE_RETRY_MS;
      const status = (error as { status?: unknown }).status;
      this.#deps.record({ level: "warn", type: "payments.profile_refused", msg: `the profile write was refused (status ${typeof status === "number" ? status : "unknown"}); next try in ${PROFILE_RETRY_MS / 60_000} min` });
    }
  }
}
