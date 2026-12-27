/**
 * Pacing, plan section 10.
 *
 * A profile's rate is a property of the profile, not of whoever is asking, so
 * one pacer per profile counts every top-level navigation the daemon knows
 * about — a consumer's, a keep-alive visit's, or a search's alike.
 *
 * The navigation watch is the single owner of that history: it sees every
 * top-level document navigation and calls `record` exactly once for each.
 * `/api/search` waits for a slot and then `reserve`s it, which spaces the next
 * request without counting a navigation that has not happened yet; the watch
 * counts it a moment later when it does. Nothing else calls either.
 *
 * `/api/search` is the one place pacing is enforced exactly: the request waits
 * for its slot or is refused. For a raw CDP session the daemon cannot hold a
 * consumer's navigation back, so it refuses new grants over the hourly rate and
 * logs when observed navigations exceed it.
 *
 * Jitter is here because the point is not to be a well-behaved robot on a
 * schedule. It is to look like a person, and people are irregular. Since M16 it
 * belongs to the levers that know which site they are spacing — the recipe
 * cadences — and the profile's own guard carries none.
 *
 * ## The failure mode to watch for: a limiter that silently stops limiting
 *
 * Two bugs found on the same afternoon, September 2026, were the same bug.
 *
 * Acquiring levers one after another let a request refused by the *last* one
 * keep the reservations it had already taken from the earlier ones — so a
 * request that never happened spaced the next one, and every refusal made the
 * engine slower than its cadence said. `acquireAll` decides before it reserves.
 *
 * And `updateConfig` pruned pacers whose key was not a profile id, which is
 * every engine pacer and every domain pacer. A config reload threw away each
 * engine's hour of history, so a cadence could be re-spent from zero as often
 * as the file was touched. That one had been true for as long as the code
 * existed, and nothing failed visibly: the daemon kept working, politely, at
 * whatever rate the reloads happened to allow.
 *
 * Neither raised an error. A limiter that stops limiting looks exactly like a
 * limiter with nothing to do, so when you change this file, ask what would be
 * *observable* if the change silently did nothing — and if the answer is
 * nothing, write the test that would notice.
 */
import { sleep } from "../chrome/cdp.ts";

/**
 * What a pacer needs, which is less than a profile's whole pacing block.
 *
 * A `Pacing` satisfies it, and so do an engine's cadence and the per-domain
 * limiter's three numbers — the same counting for all three levers, differing
 * only in what they are counting.
 */
export interface Limits {
  min_interval_ms: number;
  jitter_ms: number;
  max_per_hour: number;
  max_per_day: number;
}

export class PacedError extends Error {
  readonly nextAllowedAt: string;
  readonly waitMs: number;
  /** Which of the three levers was the slow one, for a message worth reading. */
  readonly lever: string;

  constructor(nextAllowedAt: string, waitMs: number, lever = "this profile") {
    super(`paced: the next slot for ${lever} is at ${nextAllowedAt}`);
    this.name = "PacedError";
    this.nextAllowedAt = nextAllowedAt;
    this.waitMs = waitMs;
    this.lever = lever;
  }
}

/**
 * Card R1 (contract multi-node §11): the identity this pacer counts is held by another node, or this node has not yet waited out a takeover. A
 * kind of pacing refusal, so every caller that answers a `PacedError` answers this one the same way: not now, and when to ask again.
 */
export class HeldElsewhereError extends PacedError {
  constructor(nextAllowedAt: string, waitMs: number, lever = "this profile") {
    super(nextAllowedAt, waitMs, lever);
    this.name = "HeldElsewhereError";
    this.message = `held: ${lever} is not this node's to use until ${nextAllowedAt}`;
  }
}

const HOUR_MS = 3_600_000;

/** Local midnight after `at`, since the status document counts by calendar day. */
export function startOfNextDay(at: number): number {
  const date = new Date(at);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

export function startOfDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export interface PacerOptions {
  /** Injectable so tests are not at the mercy of the jitter. */
  random?: () => number;
  /**
   * Navigations already counted, reloaded from the store.
   *
   * A rolling hour that starts again from zero on every restart is not a
   * rolling hour. What a pacer is spacing is one home address's requests to
   * one site, and the address does not change when the process does.
   */
  history?: readonly number[];
  /**
   * Called for each counted navigation, so the caller can persist it. The
   * pacer does not know where; see the note on BreakerOptions.onChange.
   */
  onRecord?(at: number): void;
}

export class Pacer {
  #pacing: Limits;
  #random: () => number;
  #history: number[] = [];
  #nextEarliest = 0;
  #chain: Promise<unknown> = Promise.resolve();

  #onRecord: ((at: number) => void) | undefined;
  #gate: ((now: number) => number | null) | null = null;
  #notBefore: ((now: number) => number) | null = null;

  constructor(pacing: Limits, options: PacerOptions = {}) {
    this.#pacing = pacing;
    this.#random = options.random ?? Math.random;
    this.#onRecord = options.onRecord;
    if (options.history?.length) {
      this.#history = [...options.history].sort((a, b) => a - b);
      this.#trim(Date.now());
    }
  }

  /** Replaces the limits when the config is reloaded, keeping the history. */
  update(pacing: Limits): void {
    this.#pacing = pacing;
  }

  /**
   * Card R1: the hold on this pacer's identity. `gate(now)` is null while the node may use the identity, else the epoch ms to ask again at.
   * Set by the registry for a pacer of a governed identity, and only when `holds.enabled`; with none, a pacer behaves exactly as before.
   */
  setGate(gate: ((now: number) => number | null) | null): void {
    this.#gate = gate;
  }

  /**
   * Card H1: a stop another part owns (the `home-archive` pause: a 429, a refused connection, an hour's stop). `notBefore(now)` is the epoch ms no
   * slot may be earlier than, 0 or less for none. It rides `nextAllowedAt`, so a refusal is the ordinary "paced, the next slot is at" one and
   * every caller that answers a `PacedError` answers it.
   */
  setNotBefore(notBefore: ((now: number) => number) | null): void {
    this.#notBefore = notBefore;
  }

  /** When this pacer's identity may next be used, or null: what `acquireAll` asks before it reserves anything. */
  blockedUntil(now: number): number | null {
    return this.#gate ? this.#gate(now) : null;
  }

  /** The counted navigations, oldest first, for the hold document (card R1). */
  get timestamps(): readonly number[] {
    return this.#history;
  }

  /**
   * Counted navigations another node made on this identity (the hold document's counts, or a standby's published use): added where this
   * pacer does not already have the same time. Returns the ones added. Nothing is reserved and `onRecord` is not called: the caller persists.
   */
  merge(times: readonly number[]): number[] {
    // Card HC2: by how many of each time (two navigations in one millisecond are two), so that what is given twice over is added once and a
    // hand-over never lowers a count.
    const have = new Map<number, number>();
    for (const at of this.#history) have.set(at, (have.get(at) ?? 0) + 1);
    const added: number[] = [];
    for (const at of times) {
      if (!Number.isFinite(at)) continue;
      const left = have.get(at) ?? 0;
      if (left > 0) have.set(at, left - 1);
      else added.push(at);
    }
    if (added.length > 0) {
      this.#history = [...this.#history, ...added].sort((a, b) => a - b);
      this.#trim(Date.now());
    }
    return added;
  }

  get navigationsToday(): number {
    const midnight = startOfDay(Date.now());
    return this.#history.filter((at) => at >= midnight).length;
  }

  get navigationsThisHour(): number {
    const cutoff = Date.now() - HOUR_MS;
    return this.#history.filter((at) => at >= cutoff).length;
  }

  /**
   * The earliest moment a navigation may happen, as epoch milliseconds. A value
   * at or before `now` means it may happen immediately.
   */
  nextAllowedAt(now: number = Date.now(), options: { ignoreNotBefore?: boolean } = {}): number {
    // Card AB1d: `ignoreNotBefore` leaves out a stop another part owns (and nothing else: the gap, the hour and the day's figure all still count). Only a
    // request's own return of a loan it took uses it, once, after a stop; no other caller passes it.
    let at = Math.max(this.#nextEarliest, this.#notBefore && !options.ignoreNotBefore ? this.#notBefore(now) : 0);

    const hourCutoff = now - HOUR_MS;
    const inHour = this.#history.filter((t) => t >= hourCutoff);
    if (inHour.length >= this.#pacing.max_per_hour) {
      at = Math.max(at, inHour[inHour.length - this.#pacing.max_per_hour]! + HOUR_MS);
    }

    const midnight = startOfDay(now);
    const today = this.#history.filter((t) => t >= midnight);
    if (today.length >= this.#pacing.max_per_day) {
      at = Math.max(at, startOfNextDay(now));
    }

    return at;
  }

  /** For the status document: null when a navigation could happen right now. */
  nextAllowedAtIso(now: number = Date.now()): string | null {
    const at = this.nextAllowedAt(now);
    return at > now ? new Date(at).toISOString() : null;
  }

  /**
   * Count a navigation and space the next one. Called by the navigation watch,
   * once per top-level document navigation, and by nothing else.
   */
  record(now: number = Date.now()): void {
    this.#history.push(now);
    this.#trim(now);
    // Never earlier than a slot already given out: while one request waits for its slot, another may hold the one after it, and a third must not get that one too.
    const given = this.#nextEarliest;
    this.reserve(now);
    this.#nextEarliest = Math.max(given, this.#nextEarliest);
    this.#onRecord?.(now);
  }

  /**
   * Hold the slot without counting a navigation. `/api/search` calls this the
   * moment it is allowed to go, so that a second search cannot take the same
   * slot in the gap before the watch sees the first one land.
   */
  reserve(now: number = Date.now()): void {
    this.#nextEarliest = now + this.#pacing.min_interval_ms + this.#jitter();
  }

  /**
   * Wait for a slot and take it, or throw PacedError when the wait is longer
   * than the caller is willing to hold a request open. Calls are serialized, so
   * two simultaneous requests cannot both decide the slot is free.
   *
   * Returns how long the caller actually waited.
   */
  acquire(maxWaitMs: number): Promise<number> {
    return acquireAll([{ pacer: this, label: "this profile" }], maxWaitMs);
  }

  /**
   * Run `work` after every earlier piece of work on this pacer, and before
   * every later one. `acquireAll` uses one pacer's queue to order a decision
   * that reads and reserves several, which is what stops two requests taking
   * the same slot.
   */
  enqueue<T>(work: () => T): Promise<T> {
    const run = (): T => work();
    const result = this.#chain.then(run, run);
    // Keep the chain alive whichever way this attempt ends.
    this.#chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  #jitter(): number {
    // Inclusive of jitter_ms, and clamped so a stubbed random of exactly 1
    // cannot push the interval past the configured maximum.
    return Math.min(this.#pacing.jitter_ms, Math.floor(this.#random() * (this.#pacing.jitter_ms + 1)));
  }

  #trim(now: number): void {
    // A day of history is all any limit looks at.
    const cutoff = Math.min(startOfDay(now), now - 24 * HOUR_MS);
    this.#history = this.#history.filter((at) => at >= cutoff);
  }
}

/** One lever in a pacing decision: a pacer, and what to call it in a refusal. */
export interface Lever {
  pacer: Pacer;
  label: string;
}

/** Card R1: the refusal of a lever whose identity is not this node's to use now. */
function refuseHeld(levers: readonly Lever[], now: number): void {
  for (const lever of levers) {
    const held = lever.pacer.blockedUntil(now);
    if (held !== null) throw new HeldElsewhereError(new Date(held).toISOString(), Math.max(0, held - now), lever.label);
  }
}

/**
 * Take one slot against several limiters at once. All of them apply and the
 * slowest decides — the rule for every pacing decision in the daemon.
 *
 * Two properties this has that acquiring them one after another does not.
 *
 * **A refused request reserves nothing.** Acquiring in sequence meant the
 * engine's clock had already been advanced by the time the profile refused, so
 * a request that never happened still spaced the next one — a limiter quietly
 * limiting more than it was asked to, which is the same species of bug as one
 * quietly limiting less. See the note at the top of this file. Here the whole
 * decision is made before anything is reserved.
 *
 * **The slot is reserved before the wait, not after.** Two requests must not
 * both look at a free slot while the first is asleep in it. The reservation
 * happens inside the queue; the sleeping happens outside it, so a request that
 * has to wait two seconds for one domain does not hold up a request for a
 * different one.
 *
 * Ordering runs through the last lever's queue. Every call for a profile
 * includes that profile's own pacer and passes it last, so one queue orders
 * every decision on that profile.
 */
export async function acquireAll(
  levers: readonly Lever[],
  maxWaitMs: number,
  options: { ignoreNotBefore?: boolean; standby?: boolean } = {},
): Promise<number> {
  if (levers.length === 0) return 0;
  const gate = levers[levers.length - 1]!.pacer;

  const { at, waited } = await gate.enqueue(() => {
    const now = Date.now();
    // Card R1: an identity another node holds is not paced for, it is refused, and before anything is reserved.
    // Card RS1: a standby's visit (a page job's read of a listing on an identity another node holds) is let past it: the pacers still space it.
    if (!options.standby) refuseHeld(levers, now);
    let slot = now;
    let slowest = levers[levers.length - 1]!;
    for (const lever of levers) {
      const next = lever.pacer.nextAllowedAt(now, options);
      if (next > slot) {
        slot = next;
        slowest = lever;
      }
    }

    const wait = slot - now;
    if (wait > maxWaitMs) throw new PacedError(new Date(slot).toISOString(), wait, slowest.label);

    for (const lever of levers) lever.pacer.reserve(slot);
    return { at: slot, waited: Math.max(0, wait) };
  });

  const remaining = at - Date.now();
  if (remaining > 0) {
    await sleep(remaining);
    // Card V5: the hold can be lost during the wait, so it is asked again, with the same refusal. The reserved slot stays: it only spaces what follows.
    if (!options.standby) refuseHeld(levers, Date.now());
  }
  return waited;
}
