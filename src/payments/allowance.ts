/**
 * Card D3b: what the store keeps beside the overview. A plan's allowance as windows and extras (written by the readers of card D2,
 * widened; this card only draws what is stored), and what the owner chose for a provider that gives no spend through a key (a note: nothing
 * acts on it yet). Numbers and words onebrowser made; no page text, no key.
 */
import type { PlanAllowanceRow, Store } from "../store/index.ts";

export type SpendChoice = "console" | "export";
export const SPEND_CHOICES: readonly SpendChoice[] = ["console", "export"];

export class PlanAllowances {
  readonly #store: Store;
  constructor(store: Store) {
    this.#store = store;
  }

  /** Each plan's newest reading, good or not, by subscription id. */
  latest(): Record<string, PlanAllowanceRow> {
    return this.#store.latestPlanAllowances();
  }

  /** Each plan's newest reading from each source. */
  bySource(): Record<string, PlanAllowanceRow[]> {
    return this.#store.latestPlanAllowancesBySource();
  }

  record(row: PlanAllowanceRow): void {
    this.#store.addPlanAllowance(row);
  }

  choices(): Record<string, { choice: SpendChoice; at: string }> {
    return this.#store.paygChoices();
  }

  choose(provider: string, choice: SpendChoice, at: Date): void {
    this.#store.setPaygChoice(provider, choice, at.toISOString());
  }
}
