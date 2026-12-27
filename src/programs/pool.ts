/**
 * How many program turns run at once (program seats, plan 09565ab; contract §11 answer 4): 2 a surface and 3 across every
 * surface, because the mini has 16 GB and other jobs. A turn that cannot start waits its turn (it is not refused), in
 * arrival order within its surface, and also waits while the machine's memory pressure is above normal. The wait is
 * inside the turn's deadline: a turn still waiting at its deadline is refused `busy`.
 */

export const PER_SURFACE = 2;
export const TOTAL = 3;
/** How often a waiting turn looks again at the pool and at the memory pressure. */
export const RECHECK_MS = 5_000;

/** macOS's `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical. */
export const PRESSURE_NORMAL = 1;
/**
 * Card N3: a Linux node whose memory figures could not be read at all (src/programs/pressure.ts). Not "normal": the pool admits a turn
 * only when none is running, so one turn runs at a time, and holds the rest as `memory`. macOS's sysctl never returns it.
 */
export const PRESSURE_UNKNOWN = 3;

export class PoolBusy extends Error {
  /** Seconds a caller might wait before trying again. */
  readonly retryAfterSec: number;
  readonly why: "full" | "memory";
  constructor(why: "full" | "memory", retryAfterSec: number) {
    super(why === "memory" ? "this machine's memory is under pressure" : "every program slot is taken");
    this.name = "PoolBusy";
    this.why = why;
    this.retryAfterSec = retryAfterSec;
  }
}

/** At most one `program.memory_refused` event a minute, however many turns are refused; it counts those it did not say. */
export const MEMORY_REFUSED_EVENT_EVERY_MS = 60_000;

/**
 * Card N3b: the pool's `onMemoryRefusal` made into a rate-limited event. Ids and numbers only: the surface, the pressure level (2 warning,
 * 3 unknown on Linux, 4 critical), the seconds the turn waited, and how many refusals since the last event was said.
 */
export function memoryRefusalRecorder(
  record: (event: { level: "warn"; type: string; msg: string }) => void,
  now: () => number,
): NonNullable<PoolOptions["onMemoryRefusal"]> {
  let lastAt = Number.NEGATIVE_INFINITY;
  let unsaid = 0;
  return ({ surface, level, waitedMs }) => {
    unsaid += 1;
    const at = now();
    if (at - lastAt < MEMORY_REFUSED_EVENT_EVERY_MS) return;
    lastAt = at;
    const count = unsaid;
    unsaid = 0;
    record({ level: "warn", type: "program.memory_refused", msg: `${surface}: turn refused busy at its deadline after ${Math.round(waitedMs / 1000)} s held for memory pressure level ${level}${count > 1 ? `; ${count} turns refused for memory since the last of these` : ""}` });
  };
}

export interface Slot {
  /** How long the turn waited for its slot, ms. */
  waitedMs: number;
  /** Give the slot back; saying it twice is one release. */
  release(): void;
}

export interface PoolOptions {
  /** The most turns a surface runs at once: a number, or (card K1) a function asked at every look, so a config change resizes the pool live. */
  perSurface?: number | ((surface: string) => number);
  /** The most turns in all: a number, or a function asked at every look. A turn already running is never cut when either shrinks. */
  total?: number | (() => number);
  /**
   * Card N3b: told once for each turn refused `busy` at its deadline while held for memory (not for one cancelled, not for a full pool):
   * the surface, the level last read (2, 3 or 4) and the ms it waited. The caller rate-limits what it records.
   */
  onMemoryRefusal?: (refusal: { surface: string; level: number; waitedMs: number }) => void;
  /** Card P2: told after a turn takes a slot and after one gives it back (the heartbeat's running count follows at once). An observer's failure never stops the pool. */
  onChange?: () => void;
  /** The machine's memory pressure level now. A failed read is taken as normal: it must not stop every turn. */
  pressure: () => Promise<number> | number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void };
}

interface Waiter {
  surface: string;
  at: number;
  deadlineAt: number;
  resolve: (slot: Slot) => void;
  reject: (error: PoolBusy) => void;
  signal?: AbortSignal;
  /** The most recent reason this waiter was held. */
  held: "full" | "memory";
  /** The pressure level that last held it (meaningful while `held` is "memory"). */
  heldLevel: number;
}

export class ProgramPool {
  readonly #perSurface: (surface: string) => number;
  readonly #total: () => number;
  readonly #pressure: () => Promise<number> | number;
  readonly #onMemoryRefusal: PoolOptions["onMemoryRefusal"];
  readonly #onChange: PoolOptions["onChange"];
  readonly #now: () => number;
  readonly #setTimer: (fn: () => void, ms: number) => { unref?: () => void };
  readonly #running = new Map<string, number>();
  #waiters: Waiter[] = [];
  #pumping = false;
  #timer = false;

  constructor(options: PoolOptions) {
    const per = options.perSurface ?? PER_SURFACE;
    const total = options.total ?? TOTAL;
    this.#perSurface = typeof per === "function" ? per : () => per;
    this.#total = typeof total === "function" ? total : () => total;
    this.#pressure = options.pressure;
    this.#onMemoryRefusal = options.onMemoryRefusal;
    this.#onChange = options.onChange;
    this.#now = options.now ?? Date.now;
    this.#setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  }

  #changed(): void {
    try {
      this.#onChange?.();
    } catch {
      // An observer's failure must not stop the pool.
    }
  }

  /** How many turns wait for a place on this surface. */
  waitingFor(surface: string): number {
    return this.#waiters.filter((waiter) => waiter.surface === surface).length;
  }

  /** Turns running now, in all and by surface, and those waiting. */
  counts(): { running: number; waiting: number; bySurface: Record<string, number> } {
    return { running: [...this.#running.values()].reduce((a, b) => a + b, 0), waiting: this.#waiters.length, bySurface: Object.fromEntries(this.#running) };
  }

  /** What a turn waiting on `surface` waits for right now: one of its own surface's to end, any to end (every place is taken, or memory is short), or nothing (it is being let in). */
  heldBy(surface: string): "surface" | "any" | null {
    if ((this.#running.get(surface) ?? 0) >= this.#perSurface(surface)) return "surface";
    if (this.counts().running >= this.#total()) return "any";
    return this.#waiters.some((w) => w.surface === surface && w.held === "memory") ? "any" : null;
  }

  /** A slot for a turn on `surface`, or PoolBusy once `deadlineAt` (epoch ms) passes while waiting. */
  acquire(surface: string, options: { deadlineAt: number; signal?: AbortSignal }): Promise<Slot> {
    return new Promise<Slot>((resolve, reject) => {
      const waiter: Waiter = { surface, at: this.#now(), deadlineAt: options.deadlineAt, resolve, reject, held: "full", heldLevel: PRESSURE_NORMAL, ...(options.signal ? { signal: options.signal } : {}) };
      this.#waiters.push(waiter);
      void this.#pump();
    });
  }

  /** Refuses whoever has waited to their deadline, or no longer wants to. True where there was one. */
  #refuseLate(): boolean {
    const now = this.#now();
    let any = false;
    for (const waiter of [...this.#waiters]) {
      if (!waiter.signal?.aborted && now < waiter.deadlineAt) continue;
      this.#waiters = this.#waiters.filter((w) => w !== waiter);
      waiter.reject(new PoolBusy(waiter.held, waiter.held === "memory" ? 60 : 120));
      if (waiter.held === "memory" && !waiter.signal?.aborted) {
        try {
          this.#onMemoryRefusal?.({ surface: waiter.surface, level: waiter.heldLevel, waitedMs: now - waiter.at });
        } catch {
          // An observer's failure must not stop the pool.
        }
      }
      any = true;
    }
    return any;
  }

  /** The memory pressure now. However long that takes, a turn that waits meanwhile is refused at its deadline. */
  async #level(): Promise<number> {
    const late = setInterval(() => this.#refuseLate(), RECHECK_MS);
    late.unref?.();
    try {
      return await this.#pressure();
    } finally {
      clearInterval(late);
    }
  }

  async #pump(): Promise<void> {
    if (this.#pumping) return;
    this.#pumping = true;
    try {
      for (let progress = true; progress; ) {
        progress = false;
        // Those past their deadline or cancelled leave first.
        if (this.#refuseLate()) progress = true;
        const total = [...this.#running.values()].reduce((a, b) => a + b, 0);
        const first = this.#waiters.find((w) => (this.#running.get(w.surface) ?? 0) < this.#perSurface(w.surface) && total < this.#total());
        for (const w of this.#waiters) if (w !== first) w.held = "full";
        if (!first) continue;
        let level = PRESSURE_NORMAL;
        try {
          level = await this.#level();
        } catch {
          level = PRESSURE_NORMAL;
        }
        if (level > PRESSURE_NORMAL && !(level === PRESSURE_UNKNOWN && total === 0)) {
          first.held = "memory";
          first.heldLevel = level;
          continue;
        }
        // The pool may have changed while the pressure was read.
        const nowTotal = [...this.#running.values()].reduce((a, b) => a + b, 0);
        if (!this.#waiters.includes(first) || (this.#running.get(first.surface) ?? 0) >= this.#perSurface(first.surface) || nowTotal >= this.#total()) {
          progress = true;
          continue;
        }
        this.#waiters = this.#waiters.filter((w) => w !== first);
        this.#running.set(first.surface, (this.#running.get(first.surface) ?? 0) + 1);
        this.#changed();
        let released = false;
        first.resolve({
          waitedMs: this.#now() - first.at,
          release: () => {
            if (released) return;
            released = true;
            const n = (this.#running.get(first.surface) ?? 1) - 1;
            if (n <= 0) this.#running.delete(first.surface);
            else this.#running.set(first.surface, n);
            this.#changed();
            void this.#pump();
          },
        });
        progress = true;
      }
    } finally {
      this.#pumping = false;
    }
    if (this.#waiters.length && !this.#timer) {
      this.#timer = true;
      this.#setTimer(() => {
        this.#timer = false;
        void this.#pump();
      }, RECHECK_MS).unref?.();
    }
  }
}
