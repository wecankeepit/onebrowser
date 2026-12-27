/**
 * The circuit breaker, plan section 10.
 *
 * It counts interstitials — `rate_limit` and `captcha` challenges — in a
 * sliding window per profile. Tripping is not a failure mode to be recovered
 * from quickly; it is the daemon noticing that a site has started treating this
 * profile as a robot, and backing off before that gets worse. So the cooldown
 * is measured in hours and the owner can close it early if they disagree.
 */
import type { Breaker as BreakerConfig } from "../config/schema.ts";

export interface BreakerStatus {
  state: "closed" | "open";
  /** When an open breaker closes on its own. */
  until: string | null;
}

export type BreakerChange = "tripped" | "closed" | null;

/** Everything about a breaker that has to survive the process. */
export interface BreakerState {
  openUntil: string | null;
  interstitials: readonly number[];
}

/**
 * **`state` and `onChange` are a pair, and supplying only `onChange` is worse
 * than supplying neither.**
 *
 * A breaker with neither is honestly forgetful: it starts empty, and nothing it
 * learns outlives the process. A breaker with both is correct. **A breaker with
 * only `onChange` starts empty and then writes its emptiness over the record**
 * — it fails once, persists `failures: 1, openUntil: null`, and *the act of
 * forgetting erases the fact that would have corrected it.* Worker two measured
 * exactly that in their copy of this shape:
 *
 * ```
 * restart WITHOUT reloading state:  failed,  requests sent: 1
 * restart WITH reloading state:     refused, requests sent: 0
 * ```
 *
 * **Here the stake is higher than it was there.** Their breaker counts fetch
 * failures against a server having a bad day. This one holds **the owner's
 * standing with a site after interstitials** — a site saying their home address
 * looks like a robot — and the likeliest moment for a restart is just after
 * that has happened. A half-wired breaker would ask again immediately, from the
 * same address, having just been told.
 *
 * **Recorded as a divergence rather than a lesson.** `src/feeds/` closed this
 * by making the two one object with `load` and `save`, so half-wiring is
 * unrepresentable there rather than discouraged. **That is the better shape and
 * this file deliberately does not share it**: there is one construction site
 * (`registry/index.ts:823`) and it passes both, so the hazard here is latent,
 * and changing working code with a correct caller to close a bug that cannot
 * currently occur is not a trade worth making at the moment it was noticed. The
 * two files now have different shapes for the same idea, on purpose.
 *
 * **The warning is here rather than where the lesson was learned, because the
 * argument belongs where the change would land** — which is this interface, the
 * next time somebody constructs one of these.
 */
export interface BreakerOptions {
  /** State reloaded from the store, so a restart does not close the breaker. */
  state?: BreakerState;
  /**
   * Called whenever the state changes, so the caller can persist it.
   *
   * The breaker itself does not know about the store: what it protects is the
   * standing of one address with a site, and where that fact is written down
   * is not its business. But it must be written down — a restart used to drop
   * an open breaker silently, and the likeliest moment for a restart is just
   * after a site has said we look like a robot.
   */
  onChange?(state: BreakerState): void;
}

export class Breaker {
  #config: BreakerConfig;
  #interstitials: number[] = [];
  #openUntil: number | null = null;
  #onChange: ((state: BreakerState) => void) | undefined;

  constructor(config: BreakerConfig, options: BreakerOptions = {}) {
    this.#config = config;
    this.#onChange = options.onChange;
    if (options.state) {
      const until = options.state.openUntil ? new Date(options.state.openUntil).getTime() : null;
      /**
       * An expiry in the past is kept rather than discarded. `isOpen` already
       * reads it as closed, so nothing is wrongly held shut — but keeping it
       * lets `closeIfElapsed` fire on the next tick and say `breaker_closed`
       * in the event log. A breaker that closed while the daemon was down
       * should say so, not simply be absent; "no event because nothing closed
       * it" is exactly how the state loss hid for as long as it did.
       *
       * Storing the expiry rather than a remaining duration is what makes this
       * work: a cooldown does not pause because the process did.
       */
      this.#openUntil = until !== null && Number.isFinite(until) ? until : null;
      this.#interstitials = [...options.state.interstitials];
    }
  }

  /** What to write down. Timestamps are pruned to the window on the way out. */
  state(now: number = Date.now()): BreakerState {
    const cutoff = now - this.#config.within_minutes * 60_000;
    return {
      openUntil: this.#openUntil === null ? null : new Date(this.#openUntil).toISOString(),
      interstitials: this.#interstitials.filter((at) => at >= cutoff),
    };
  }

  #changed(now: number): void {
    this.#onChange?.(this.state(now));
  }

  /**
   * Card R1 (contract multi-node §11.5): the breaker state the identity's last holder wrote, taken over by the next. Only ever stricter: the
   * interstitials are the union of both, and the breaker is open until the later of the two expiries, so adopting a state can never close or
   * shorten anything this breaker already knew. Persisted through `onChange` like any other change.
   */
  adopt(state: BreakerState, now: number = Date.now()): void {
    const seen = new Set(this.#interstitials);
    for (const at of state.interstitials) seen.add(at);
    this.#interstitials = [...seen].sort((a, b) => a - b);
    const until = state.openUntil ? new Date(state.openUntil).getTime() : null;
    if (until !== null && Number.isFinite(until) && (this.#openUntil === null || until > this.#openUntil)) this.#openUntil = until;
    this.#changed(now);
  }

  update(config: BreakerConfig): void {
    this.#config = config;
  }

  get config(): BreakerConfig {
    return this.#config;
  }

  isOpen(now: number = Date.now()): boolean {
    return this.#openUntil !== null && this.#openUntil > now;
  }

  status(now: number = Date.now()): BreakerStatus {
    return this.isOpen(now)
      ? { state: "open", until: new Date(this.#openUntil!).toISOString() }
      : { state: "closed", until: null };
  }

  /** Interstitials inside the current window. */
  countInWindow(now: number = Date.now()): number {
    const cutoff = now - this.#config.within_minutes * 60_000;
    this.#interstitials = this.#interstitials.filter((at) => at >= cutoff);
    return this.#interstitials.length;
  }

  /**
   * Count an interstitial. Returns "tripped" on the one that opens the breaker,
   * and null otherwise, so the caller raises exactly one event.
   */
  record(now: number = Date.now()): BreakerChange {
    this.#interstitials.push(now);
    if (this.isOpen(now)) {
      this.#changed(now);
      return null;
    }
    if (this.countInWindow(now) < this.#config.trip_after) {
      this.#changed(now);
      return null;
    }
    this.#openUntil = now + this.#config.cooldown_minutes * 60_000;
    this.#changed(now);
    return "tripped";
  }

  /**
   * Close an open breaker, either because the cooldown elapsed or because the
   * owner said so. The window is cleared either way: reopening immediately
   * on stale counts would make closing it pointless.
   */
  close(now: number = Date.now()): BreakerChange {
    if (!this.isOpen(now)) return null;
    this.#openUntil = null;
    this.#interstitials = [];
    this.#changed(now);
    return "closed";
  }

  /** Close the breaker if its cooldown has elapsed. Driven by the scheduler. */
  closeIfElapsed(now: number = Date.now()): BreakerChange {
    if (this.#openUntil === null || this.#openUntil > now) return null;
    this.#openUntil = null;
    this.#interstitials = [];
    this.#changed(now);
    return "closed";
  }
}
