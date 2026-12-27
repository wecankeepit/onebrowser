/**
 * Card J1d (contract proposals/multi-node.md sections 12.6 and 13.4): a run-once job's control state, a few KB, kept on bloomwinnow's Firestore
 * at `users/{uid}/bridge/v1/jobs/{name}` so a node that takes the job's hold over knows what the holder had done. Never bulk: no capture, no
 * index row, no output, no published hash, no secret.
 *
 *   The holder (this node holds `job-<name>` and its takeover wait is over) builds the job's state, and writes it when it changed, at most once
 *   a minute: `{node, state, updatedAt}`, `updatedAt` the server's time, the rule being that the writer holds the job's hold now.
 *   A node that takes a job's hold over reads the document ONCE, before the job's first tick (`pending` keeps the job's gate shut until it has),
 *   and applies only what moves forward: a mark newer than its own, never a rewind. A missing copy, a stale copy, an unreachable store: each is
 *   said aloud (`job.state_missing`, `job.state_stale`, `job.state_unreachable`) and the job goes on as it did before this card.
 *
 * Off until `holds.jobs_state` is true and the job's identity is in `holds.identities`; then it is the only thing here that touches Firestore.
 */
import { createHash } from "node:crypto";
import type { Holds } from "./manager.ts";
import { jobIdentity } from "./jobs.ts";
import type { HoldsFirestore } from "./store.ts";

/** Bloomwinnow's rule: a job's name is at most 28 characters, so `job-<name>` fits a hold's 32. */
export const JOB_NAME_MAX = 28;
/** The most top-level keys a job's `state` may have. */
export const JOB_STATE_MAX_KEYS = 100;
/** The most often a changed state is written, ms. */
export const JOB_WRITE_EVERY_MS = 60_000;
/** The default staleness of a daily job's copy: 36 h. */
export const DAILY_STALE_MS = 36 * 3_600_000;
/** Top-level key names the rule refuses (by name only; keeping a secret out of the state is this module's rule too). */
const SECRET_KEY = /token|apikey|api_key|password|cookie|refreshtoken|secret|credential/i;

/** One job's side of it: what it says it has done, and what it takes from another node's saying. */
export interface JobAdapter {
  /** The job's name: `feeds`, `front-page`, a page's id, `bmoretgif`. */
  name: string;
  /** How old a copy may be before it is said stale, ms; asked at each read. */
  staleAfterMs: () => number;
  /** Card P4: the job's gate stays shut until the last holder's state was read (or found absent); a failed read is tried again, a minute apart. */
  mustRead?: boolean;
  /**
   * Card BT1: with `mustRead`, a part of the job that need not wait for ever (it asks `pending` with this figure) goes on after this long unread, ms. Then that is said once, as a
   * warning with the reason; the first failed read is only noted. Nothing is written over the unread state either way.
   */
  goesOnAfterMs?: number;
  /**
   * Card TS1 (second round), for the page jobs: a document that is there and holds no state at all counts as an absent one (said once as a warning), so that the next write heals it; and one
   * that says it is of a version this build does not know (a numeric `v`, in the document or in its state) is neither read nor written over: it waits as an unread one does.
   */
  healsEmpty?: boolean;
  /** Card TS1 (second round): the job goes on unread (`pending` with its `atMostMs` answered null for the first time this term): what does not need the state is done now. Never throws; once a term. */
  goesOn?(): void;
  /** The control state now, a few KB of JSON-shaped values: top-level keys only of a kind the rule allows. */
  export(): Record<string, unknown>;
  /**
   * Apply what moves forward; never rewind. `applied` is how many marks were taken; the words say what, in counts and names. `from.node` is who wrote the state; `from.lastHolder` (card TS1, second
   * round) is who held the job before this node took it, null where that is not known or it is this node's own take again: a state the last holder did not write says nothing of what they did.
   */
  import(state: Record<string, unknown>, from: { node: string; updatedAt: number | null; lastHolder?: string | null }): { applied: number; words: string };
}

export interface JobStatesDeps {
  node: string;
  /** The bridge's pairing, or null where it is not paired. */
  session: () => { store: HoldsFirestore; owner: string } | null;
  /** The hold manager, or null where holds are off. */
  holds: () => (Pick<Holds, "governs" | "usable" | "holdsDocument"> & Partial<Pick<Holds, "tookFrom">>) | null;
  /** `holds.jobs_state`: read at each tick. */
  enabled: () => boolean;
  adapters: () => readonly JobAdapter[];
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
}

interface Per {
  /** The read was tried this term (answered, missing or failed): the job's gate is open. */
  attempted: boolean;
  lastHash: string | null;
  lastWriteAt: number;
  /** A `mustRead` job's last failed read, and whether that was said: once, until a read succeeds. */
  failedAt?: number;
  saidUnread?: boolean;
  /** Card BT1: since when, this term, the state could not be read; and whether that it lasts was said. */
  unreadSince?: number;
  saidLong?: boolean;
  /** Card TS1 (second round): `goesOn` was called this term. */
  goneOn?: boolean;
  /** Card TS1 (second round): that the document holds nothing was said this term. */
  saidEmpty?: boolean;
}

/** The state as the rule takes it, or why it would refuse it. */
export function checkState(state: Record<string, unknown>): string | null {
  const keys = Object.keys(state);
  if (keys.length > JOB_STATE_MAX_KEYS) return `${keys.length} top-level keys (the most is ${JOB_STATE_MAX_KEYS})`;
  const named = keys.find((key) => SECRET_KEY.test(key));
  return named ? `a top-level key named like a secret (${named})` : null;
}

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const stable = (value: unknown): string => JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

const hashOf = (state: unknown): string => createHash("sha256").update(stable(state)).digest("hex");

/** What a job does after a state it could not take. */
const after = (adapter: JobAdapter): string => (adapter.mustRead ? "the job waits until it can be read" : "the job goes on from this node's own record");

export class JobStates {
  readonly #deps: JobStatesDeps;
  readonly #per = new Map<string, Per>();
  readonly #said = new Map<string, number>();
  #timer: NodeJS.Timeout | null = null;
  #running = false;
  #stopped = false;
  /** Card ST1: the write under way, by the job's name: the last one before a stop goes after it. */
  readonly #writing = new Map<string, Promise<unknown>>();

  constructor(deps: JobStatesDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  start(everyMs = 5_000): void {
    if (this.#timer) return;
    this.#stopped = false;
    this.#timer = setInterval(() => void this.tick().catch(() => undefined), everyMs);
    this.#timer.unref?.();
  }

  /** No pass begins, and one under way goes on to no further job; what is still owed is written by `writeOwed` (card ST1). */
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#stopped = true;
  }

  /**
   * Card ST1: the last write before this node gives the job up, now rather than a minute after the one before: what the job has to say goes to the next
   * holder. The conditions are `owes`'s, so nothing is written that a tick would not write. False where something owed was not written.
   */
  async writeOwed(job: string): Promise<boolean> {
    // A write under way carries an older state: two at once could land the wrong way round.
    await this.#writing.get(job);
    if (!this.owes(job)) return true;
    const adapter = this.#deps.adapters().find((a) => a.name === job);
    const session = this.#deps.session();
    const per = this.#per.get(job);
    if (!adapter || !session || !per) return false;
    return this.#write(adapter, session, per, true);
  }

  #say(event: { level: "info" | "warn"; type: string; msg: string }, once = false): void {
    if (once) {
      const at = this.#now();
      if (at - (this.#said.get(event.type) ?? -Infinity) < 60_000) return;
      this.#said.set(event.type, at);
    }
    this.#deps.record(event);
  }

  /**
   * Why a job may not tick yet, or null: this node holds it, governs it, and has not yet read the other node's copy. Null wherever the card is
   * off, the job is not governed here, or this node does not hold it (the hold's own gate speaks for that). `atMostMs`: how long a failing read
   * keeps the asker waiting (card BT1); without it, for as long as it fails.
   */
  pending(job: string, atMostMs = Infinity): string | null {
    const holds = this.#deps.holds();
    if (!holds || !this.#deps.enabled()) return null;
    const identity = jobIdentity(job);
    if (!holds.governs(identity) || !holds.usable(identity, this.#now())) return null;
    const adapter = this.#deps.adapters().find((a) => a.name === job);
    if (!adapter) return null;
    const per = this.#per.get(job);
    if (per?.attempted) return null;
    if (per?.unreadSince !== undefined && this.#now() - per.unreadSince >= atMostMs) {
      // Card TS1 (second round): the page goes on unread; what does not need the state (the restore of what the last holder published) is done once, now.
      if (!per.goneOn) {
        per.goneOn = true;
        try {
          adapter.goesOn?.();
        } catch {
          // Said by nobody: it is a help, and the page goes on without it.
        }
      }
      return null;
    }
    return `${identity}: reading the state the last holder left`;
  }

  /**
   * Card HB4: this node holds the job and what it has to say of it isn't written yet: handed back now, the next holder would read an older state and do the
   * day's work again. False where nothing would be written (off, not paired, not the holder by the document, or a state the rule refuses).
   */
  owes(job: string): boolean {
    // Nothing is written before the last holder's state was read, and for a job that must read, not while that fails.
    if (this.#per.get(job)?.attempted !== true) return false;
    const holds = this.#deps.holds();
    const identity = jobIdentity(job);
    if (!holds || !this.#deps.enabled() || job.length > JOB_NAME_MAX || !this.#deps.session() || !holds.governs(identity) || !holds.holdsDocument(identity, this.#now())) return false;
    const adapter = this.#deps.adapters().find((a) => a.name === job);
    if (!adapter) return false;
    try {
      const state = adapter.export();
      return checkState(state) === null && hashOf(state) !== this.#per.get(job)?.lastHash;
    } catch {
      return false;
    }
  }

  /** One pass over the jobs: a read at a takeover, and a write where the holder's state changed. */
  async tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const holds = this.#deps.holds();
      if (!holds || !this.#deps.enabled()) return;
      for (const adapter of this.#deps.adapters()) {
        if (this.#stopped) return;
        const identity = jobIdentity(adapter.name);
        const per = this.#per.get(adapter.name) ?? { attempted: false, lastHash: null, lastWriteAt: 0 };
        this.#per.set(adapter.name, per);
        if (!holds.governs(identity) || !holds.usable(identity, this.#now())) {
          // Not the holder: the next term reads again, and nothing is written.
          per.attempted = false;
          per.lastHash = null;
          delete per.unreadSince;
          delete per.saidLong;
          delete per.goneOn;
          delete per.saidEmpty;
          continue;
        }
        if (adapter.name.length > JOB_NAME_MAX) {
          per.attempted = true;
          continue;
        }
        const session = this.#deps.session();
        if (!per.attempted) {
          if (adapter.mustRead && this.#now() - (per.failedAt ?? -Infinity) < JOB_WRITE_EVERY_MS) continue;
          let read = false;
          const unread = (msg: string) => {
            const goesOn = adapter.mustRead ? adapter.goesOnAfterMs : undefined;
            if (goesOn !== undefined) {
              per.unreadSince ??= this.#now();
              if (!per.saidLong && this.#now() - per.unreadSince >= goesOn) {
                per.saidLong = true;
                per.saidUnread = true;
                this.#say({ level: "warn", type: "job.state_unread_long", msg: `${identity}: ${msg}; that is ${Math.round((this.#now() - per.unreadSince) / 60_000)} minutes now: what need not wait for it goes on, the rest waits, and nothing is written over that state` });
                return;
              }
            }
            if (adapter.mustRead && per.saidUnread) return;
            per.saidUnread = true;
            this.#say({ level: goesOn === undefined ? "warn" : "info", type: "job.state_unreachable", msg: `${identity}: ${msg}; ${after(adapter)}` }, !adapter.mustRead);
          };
          if (!session) unread("the bridge is not paired, so the last holder's state could not be read");
          else read = await this.#read(adapter, session, unread, per);
          if (read) {
            per.saidUnread = false;
            delete per.unreadSince;
            delete per.saidLong;
            delete per.goneOn;
          }
          per.attempted = read || !adapter.mustRead;
          // Nothing is written over a state that has not been read where the job needs it.
          if (!per.attempted) {
            per.failedAt = this.#now();
            continue;
          }
        }
        // Card J1e: the write rides on the hold document, so it waits for a real hold; `usable` is also true for a solo node that has not read the
        // document yet, and the jobs rule (holder == node) refused a write made then (17:14:37Z, 22 December 2026).
        if (session && holds.holdsDocument(identity, this.#now())) await this.#write(adapter, session, per);
      }
    } finally {
      this.#running = false;
    }
  }

  /** One read at a takeover; false where the document could not be read or applied. */
  async #read(adapter: JobAdapter, session: { store: HoldsFirestore; owner: string }, unread: (msg: string) => void, per: Per): Promise<boolean> {
    const identity = jobIdentity(adapter.name);
    let document;
    try {
      document = await session.store.get(`users/${session.owner}/bridge/v1/jobs/${adapter.name}`);
    } catch (error) {
      unread(`the last holder's state could not be read (${(error as Error).message})`);
      return false;
    }
    if (!document) {
      this.#say({ level: "info", type: "job.state_missing", msg: `${identity}: no state was left by an earlier holder; the job goes on from this node's own record` });
      return true;
    }
    const state = document.data["state"];
    const from = typeof document.data["node"] === "string" ? document.data["node"] : "?";
    // Card TS1 (second round): one of a version this build does not know is not read, and not written over (the job's gate waits as for any unread state, and goes on after its bound).
    if (adapter.healsEmpty && (typeof document.data["v"] === "number" || (isPlain(state) && typeof state["v"] === "number"))) {
      unread(`the state ${from} left is of a version this build does not know; it is left as it is`);
      return false;
    }
    const stamp = typeof document.data["updatedAt"] === "string" ? Date.parse(document.data["updatedAt"]) : NaN;
    const at = Number.isFinite(stamp) ? stamp : null;
    if (at !== null) {
      const age = this.#now() - at;
      if (age > adapter.staleAfterMs()) this.#say({ level: "warn", type: "job.state_stale", msg: `${identity}: the state ${from} left is ${Math.round(age / 3_600_000)} h old (more than ${Math.round(adapter.staleAfterMs() / 3_600_000)} h); what moves forward from it is taken, and what it cannot say is this node's own` });
    } else {
      this.#say({ level: "warn", type: "job.state_stale", msg: `${identity}: the state ${from} left carries no time; what moves forward from it is taken` });
    }
    if (!state || typeof state !== "object" || Array.isArray(state)) {
      // Card TS1 (second round): for the page jobs it is one, said once: the job goes on from this node's own record, and the next write replaces what is there.
      if (adapter.healsEmpty) {
        if (!per.saidEmpty) {
          per.saidEmpty = true;
          this.#say({ level: "warn", type: "job.state_empty", msg: `${identity}: the document ${from} left holds no state; it counts as an absent one, and this node's next write replaces it` });
        }
        // The import is skipped, and what it would have asked for (the restore of what the last holder published, the compare of the publish) does not need the state: asked here, once per term (this read is).
        try {
          adapter.goesOn?.();
        } catch {
          // A help, as in `pending`.
        }
        return true;
      }
      // A document that is there and holds no state is not an absent one: a job that must read it waits.
      if (adapter.mustRead) {
        unread(`the document ${from} left has no readable state`);
        return false;
      }
      this.#say({ level: "info", type: "job.state_missing", msg: `${identity}: the document ${from} left has no state in it; the job goes on from this node's own record` });
      return true;
    }
    try {
      const taken = adapter.import(state as Record<string, unknown>, { node: from, updatedAt: at, lastHolder: this.#deps.holds()?.tookFrom?.(identity) ?? null });
      const msg = `${identity}: state from ${from} read: ${taken.applied} ${taken.applied === 1 ? "mark" : "marks"} moved forward${taken.words ? ` (${taken.words})` : ""}`;
      this.#say({ level: "info", type: "job.state_imported", msg });
      return true;
    } catch (error) {
      unread(`the state ${from} left could not be applied (${(error as Error).message})`);
      return false;
    }
  }

  /** In hand until it is answered, so that a stop's last write goes after it. False where the state owed was not written. */
  #write(adapter: JobAdapter, session: { store: HoldsFirestore; owner: string }, per: Per, last = false): Promise<boolean> {
    const run = this.#writeOne(adapter, session, per, last);
    this.#writing.set(adapter.name, run.catch(() => undefined));
    return run;
  }

  async #writeOne(adapter: JobAdapter, session: { store: HoldsFirestore; owner: string }, per: Per, last: boolean): Promise<boolean> {
    const identity = jobIdentity(adapter.name);
    let state: Record<string, unknown>;
    try {
      state = adapter.export();
    } catch (error) {
      this.#say({ level: "warn", type: "job.state_unreachable", msg: `${identity}: the state could not be built (${(error as Error).message}); nothing was written` }, true);
      return false;
    }
    const hash = hashOf(state);
    if (hash === per.lastHash) return true;
    if (!last && this.#now() - per.lastWriteAt < JOB_WRITE_EVERY_MS) return false;
    const refused = checkState(state);
    if (refused) {
      this.#say({ level: "warn", type: "job.state_unreachable", msg: `${identity}: the state was not written: ${refused}` }, true);
      return false;
    }
    try {
      await session.store.commit(`users/${session.owner}/bridge/v1/jobs/${adapter.name}`, { node: this.#deps.node, state }, { serverTimestamps: ["updatedAt"] });
      per.lastHash = hash;
      per.lastWriteAt = this.#now();
      return true;
    } catch (error) {
      per.lastWriteAt = this.#now();
      this.#say({ level: "warn", type: "job.state_unreachable", msg: `${identity}: the state could not be written (${(error as Error).message}); ${last ? "this node is stopping, so the next holder goes on from the one before" : "it is tried again"}` }, !last);
      return false;
    }
  }
}
