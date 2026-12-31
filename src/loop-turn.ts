/**
 * Card S1c: one turn of the event loop at a time, shared by every long job that works in units.
 *
 * Fix A (S1) gave each publisher its own `setImmediate` between units. Three publishers (the front page, a second page, the bmoreTGIF mirror)
 * each waiting on its own immediate all run in the same check phase, one unit after another, before a timer gets a turn: at kick117 a 1.7 s,
 * an 8.6 s and a 3.6 s unit ran back to back and the event loop's longest delay was their sum, 15.0 s, though each had yielded. A shared line
 * fixes that: `nextTurn()` resolves for one caller per loop iteration, in the order they asked, and the next only after one more `setImmediate`,
 * so timers (and everything else) run between any two units, whoever's they are.
 */
let tail: Promise<void> = Promise.resolve();

export function nextTurn(): Promise<void> {
  const mine = tail.then(() => new Promise<void>((done) => setImmediate(done)));
  tail = mine;
  return mine;
}

/**
 * How long a unit held the event loop, where the unit also waits (a file read, a turn of the loop): the time between two waits, never the waiting
 * itself. Whatever a unit waits for goes through `wait`; `take` gives its longest stretch so far and begins the next unit's.
 */
export class Stretches {
  #since = performance.now();
  #longest = 0;

  async wait<T>(work: () => Promise<T>): Promise<T> {
    this.#end();
    try {
      return await work();
    } finally {
      this.#since = performance.now();
    }
  }

  take(): number {
    this.#end();
    const longest = this.#longest;
    this.#longest = 0;
    return longest;
  }

  #end(): void {
    const now = performance.now();
    this.#longest = Math.max(this.#longest, now - this.#since);
    this.#since = now;
  }
}
