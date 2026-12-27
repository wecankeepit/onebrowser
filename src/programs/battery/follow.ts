/**
 * Card BT1 (contract program-seats §27): the machine that does not measure takes what the one that does has measured. The figures are in the state of `job-seats-reading` (carried.ts);
 * a node that takes the job over reads that state once (job-state.ts); a node that does not hold it reads it here, once an hour, so that its own catalog says the same as the
 * holder's. Nothing is written. Where the state, the bridge or the document cannot be read, it says so (at most once an hour) and goes on with what it has.
 */
import { SEATS_READING_JOB } from "../../holds/seats-reading-job.ts";
import { takeBattery, type BatteryCarryStore } from "./carried.ts";

export const FOLLOW_EVERY_MS = 3_600_000;
/** How long after the daemon starts before the first look: the bridge needs to be paired. */
export const FOLLOW_FIRST_MS = 90_000;
/** How often it asks whether an hour has passed. */
export const FOLLOW_TICK_MS = 60_000;

export interface BatteryFollowerDeps {
  node: string;
  /** Whether this node publishes hermes's catalog and is not the one that measures: off where it is. */
  wanted: () => boolean;
  /** The gate of `job-seats-reading` here: null where this node holds it (it measures, and takes at its takeover). */
  blocked: () => string | null;
  session: () => { store: { get(path: string): Promise<{ data: Record<string, unknown> } | null> }; owner: string } | null;
  store: BatteryCarryStore;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
}

export class BatteryFollower {
  readonly #deps: BatteryFollowerDeps;
  #last = -Infinity;
  #said = -Infinity;
  #timer: ReturnType<typeof setInterval> | null = null;
  #first: ReturnType<typeof setTimeout> | null = null;
  #running = false;

  constructor(deps: BatteryFollowerDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  start(): void {
    this.#first = setTimeout(() => void this.tick(), FOLLOW_FIRST_MS);
    this.#first.unref?.();
    this.#timer = setInterval(() => void this.tick(), FOLLOW_TICK_MS);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#first) clearTimeout(this.#first);
    if (this.#timer) clearInterval(this.#timer);
    this.#first = null;
    this.#timer = null;
  }

  /** One look, if an hour has passed since the last; never throws. */
  async tick(): Promise<void> {
    if (this.#running || !this.#deps.wanted() || this.#deps.blocked() === null) return;
    const now = this.#now();
    if (now - this.#last < FOLLOW_EVERY_MS) return;
    this.#running = true;
    try {
      const session = this.#deps.session();
      if (!session) return;
      this.#last = now;
      const document = await session.store.get(`users/${session.owner}/bridge/v1/jobs/${SEATS_READING_JOB}`);
      const state = document?.data["state"];
      const from = typeof document?.data["node"] === "string" ? document.data["node"] : null;
      // A copy this node wrote itself (it held the job before) has nothing it does not have.
      if (!state || typeof state !== "object" || Array.isArray(state) || from === null || from === this.#deps.node) return;
      const battery = (state as Record<string, unknown>)["battery"];
      if (battery === undefined) return;
      const taken = takeBattery(this.#deps.store, battery, from, now);
      if (taken.runs + taken.skips > 0) this.#deps.record({ level: "info", type: "program.battery_taken", msg: `the battery's figures ${from} measured: ${taken.runs} run${taken.runs === 1 ? "" : "s"} and ${taken.skips} skip${taken.skips === 1 ? "" : "s"} taken` });
      if (taken.words) this.#say(`the battery's figures ${from} left: ${taken.words}`);
    } catch (error) {
      this.#say(`the battery's figures could not be read from the readings job's state (${String((error as Error)?.message ?? error).slice(0, 120)})`);
    } finally {
      this.#running = false;
    }
  }

  #say(msg: string): void {
    const now = this.#now();
    if (now - this.#said < FOLLOW_EVERY_MS) return;
    this.#said = now;
    this.#deps.record({ level: "warn", type: "program.battery_unreadable", msg });
  }
}
