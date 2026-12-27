import { reachOf } from "./reach.ts";

/** As many moments as are kept: far more than a minute of failing calls makes. */
const KEPT = 500;

export class OwnLine {
  #downAt: number[] = [];

  /** A request of ours to someone else failed with `error`: noted only when it certainly reached nobody. */
  failed(error: unknown, at: number = Date.now()): void {
    if (reachOf(error) !== "never_reached") return;
    this.#downAt.push(at);
    if (this.#downAt.length > KEPT) this.#downAt.splice(0, this.#downAt.length - KEPT);
  }

  /** Whether the line was certainly down at some moment from `from` to `to` (epoch ms, both ends in). */
  downBetween(from: number, to: number): boolean {
    return this.#downAt.some((at) => at >= from && at <= to);
  }
}
