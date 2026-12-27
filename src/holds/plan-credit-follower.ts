/**
 * Card P4 (the manager's ruling on contract multi-node §14.3): hermes on a node that does not hold `job-payments`. The holder reads the Nous
 * billing page and leaves the split in `jobs/payments` (`planCredit`: plan, the visit's time, plan credit, top-up). A node with a hermes
 * surface reads that document at most every ten minutes and takes **that one field and nothing else** into its own store, with the visit's
 * time, so the two-hour rule (plan-credit.ts) judges it as on the node that read the page. Hermes never spends the top-up, so every doubt is
 * "out": a missing or unreadable document or field stores nothing, a future-dated one is never stored (it would stand for hours), and an
 * older one never replaces a newer. This needs no `payments` block and no hold.
 *
 * The other direction: "hermes was used in the last day" counts any node. Each says `hermesLastTurnAt` (its last turn, or ask turned away) in
 * its own heartbeat copy, and the holder takes the latest.
 */
import { cleanState } from "../payments/carried.ts";
import { PAYMENTS_JOB } from "./payments-job.ts";
import type { Store } from "../store/index.ts";

export const PLAN_CREDIT_LOOK_EVERY_MS = 10 * 60_000;
/** The heartbeat field, and how far ahead of this clock a peer's time is still taken (as now). */
export const HERMES_BEAT_FIELD = "hermesLastTurnAt";
const PEER_SKEW_MS = 10 * 60_000;

export interface PlanCreditFollowerDeps {
  /** A hermes surface is on here and this node does not run payments now. */
  wanted: () => boolean;
  session: () => { store: { get(path: string): Promise<{ data: Record<string, unknown> } | null> }; owner: string } | null;
  store: Pick<Store, "latestPlanCredit" | "addPlanCreditReading">;
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  now?: () => number;
}

export class PlanCreditFollower {
  readonly #deps: PlanCreditFollowerDeps;
  #lookedAt: number | null = null;
  #said = false;

  constructor(deps: PlanCreditFollowerDeps) {
    this.#deps = deps;
  }

  async tick(): Promise<void> {
    if (!this.#deps.wanted()) return;
    const now = (this.#deps.now ?? Date.now)();
    if (this.#lookedAt !== null && now - this.#lookedAt < PLAN_CREDIT_LOOK_EVERY_MS) return;
    const session = this.#deps.session();
    if (!session) return;
    this.#lookedAt = now;
    let state: unknown;
    try {
      state = (await session.store.get(`users/${session.owner}/bridge/v1/jobs/${PAYMENTS_JOB}`))?.data["state"];
      this.#said = false;
    } catch (error) {
      if (!this.#said) this.#deps.record({ level: "warn", type: "payments.page", msg: `hermes's plan credit: jobs/payments could not be read (${(error as Error).message}); hermes waits once the last reading is two hours old` });
      this.#said = true;
      return;
    }
    const split = cleanState(state, now).planCredit;
    if (!split || split.at <= (this.#deps.store.latestPlanCredit(split.plan)?.at ?? "")) return;
    this.#deps.store.addPlanCreditReading({ provider: split.plan, at: split.at, subscriptionUsd: split.planCredit, topupUsd: split.topUp, spentPeriodUsd: null });
  }
}

/** The holder's side: the latest `hermesLastTurnAt` any peer's heartbeat has said, looked at most every ten minutes. */
export class PeerHermes {
  readonly #deps: { peers: () => readonly string[]; heartbeat: (node: string) => Promise<Record<string, unknown> | null>; now?: () => number };
  #latest: number | null = null;
  #lookedAt: number | null = null;

  constructor(deps: { peers: () => readonly string[]; heartbeat: (node: string) => Promise<Record<string, unknown> | null>; now?: () => number }) {
    this.#deps = deps;
  }

  latest(): number | null {
    return this.#latest;
  }

  async tick(): Promise<void> {
    const now = (this.#deps.now ?? Date.now)();
    if (this.#lookedAt !== null && now - this.#lookedAt < PLAN_CREDIT_LOOK_EVERY_MS) return;
    this.#lookedAt = now;
    for (const peer of this.#deps.peers()) {
      let said: unknown;
      try {
        said = (await this.#deps.heartbeat(peer))?.[HERMES_BEAT_FIELD];
      } catch {
        continue;
      }
      const at = typeof said === "string" ? Date.parse(said) : Number.NaN;
      if (Number.isFinite(at) && at <= now + PEER_SKEW_MS) this.#latest = Math.max(this.#latest ?? 0, Math.min(at, now));
    }
  }
}

/** The later of this node's own use and a peer's. */
export const latestUse = (own: number | null, peer: number | null): number | null => (own === null ? peer : peer === null ? own : Math.max(own, peer));
