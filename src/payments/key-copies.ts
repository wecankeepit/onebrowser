/**
 * Card NK3 (contract proposals/node-keys.md): whose copy of a payment account's key this machine has. The values stay in the payments key store, under the
 * account's id, wherever they came from; the row's fingerprint says whether this machine has one it may use. This file (`payment-keys.json`, mode 600)
 * adds what the row cannot say: when the owner entered the key, which machine a copy came from, that a copy is older than the key now in force, and
 * what is left to delete. Ids, times, node ids and 8 hex of a hash; never a value.
 *
 * What travels (the payments job's state) can stop a copy from being used. It can delete one only on an account's removal, only where the removal was
 * pressed as one for every machine, and only a copy that came in a box: a key typed here goes by a press here.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PaygAccountRow, Store } from "../store/index.ts";
import { isRemoved, type AccountRow, type PaymentsState, type Removed } from "./carried.ts";
import { checkKeyValue, fingerprintOf, type KeyStore } from "./key-store.ts";
import { sameProvider } from "./providers.ts";

/** How often a node that does not hold the payments job reads what its holder wrote, and how often a deletion that failed is tried again. */
export const LEARN_EVERY_MS = 3_600_000;
export const DELETE_RETRY_MS = 5 * 60_000;
const TICK_MS = 60_000;

interface Own {
  /** When the owner entered this key, on whichever machine. */
  keyAt: string;
  print: string;
  /** The machine it came from in a box; null for one typed here. */
  from: string | null;
  /** A newer key is in force elsewhere: this one is not used. */
  older: boolean;
}
/** An account removed on another machine, kept while its row or its value is still here: `done` once there is no value, so it is not asked for again. */
interface Leftover {
  act: "delete" | "ask" | "done";
  by: string | null;
  at: string;
  label: string;
  provider: string;
}
interface State {
  version: 1;
  keys: Record<string, Own>;
  /** The key in force per account, as the job's state said it. */
  known: Record<string, { keyAt: string; print: string }>;
  leftovers: Record<string, Leftover>;
  /** Card K1: a value put for an account whose read-back failed, with no key of it recorded here: deleted as soon as the store answers, whatever becomes of the account. */
  strays: Record<string, string>;
}

export interface CopyRow {
  id: string;
  provider: string;
  label: string;
  state: "here" | "older" | "missing";
  from: string | null;
}

/** Why a key from a box was not taken; the words are the node-keys service's. */
export type CopyRefusal = "exists" | "not_asked" | "removed" | "mismatch" | "old" | "not_kept";

export interface KeyCopiesDeps {
  file: string;
  store: Pick<Store, "paygAccounts" | "paygAccount" | "adoptPaygKey" | "stalePaygKey">;
  keys: KeyStore;
  record?: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** The payments job's state as its holder last wrote it, cleaned; null where this node holds the job itself, or there is none. Throws where it cannot be read. */
  jobState?: () => Promise<PaymentsState | null>;
  /** A key has come: a check is due (made only where the job is held). */
  onKey?: (id: string) => void;
  now?: () => number;
}

export class KeyCopies {
  readonly #deps: KeyCopiesDeps;
  #state: State = { version: 1, keys: {}, known: {}, leftovers: {}, strays: {} };
  /** The file is there and could not be read: nothing is written over it, taken, sent or deleted. */
  readonly unreadable: boolean = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #learnedAt = -Infinity;
  #triedAt = -Infinity;
  #ticking = false;
  readonly #chains = new Map<string, Promise<void>>();
  readonly #said = new Set<string>();

  constructor(deps: KeyCopiesDeps) {
    this.#deps = deps;
    if (!existsSync(deps.file)) return;
    try {
      const raw = JSON.parse(readFileSync(deps.file, "utf8")) as State;
      if (raw?.version !== 1) throw new Error("version");
      this.#state = { version: 1, keys: raw.keys ?? {}, known: raw.known ?? {}, leftovers: raw.leftovers ?? {}, strays: raw.strays ?? {} };
    } catch {
      this.unreadable = true;
    }
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref?.();
    void this.tick();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** What is known of the key this machine has for an account; one entered before the card counts from the account's own making. */
  #own(row: PaygAccountRow | null, id = row?.id ?? ""): Own | null {
    const noted = Object.hasOwn(this.#state.keys, id) ? this.#state.keys[id]! : null;
    if (!row || row.fingerprint === "") return noted?.older ? noted : null;
    if (noted && noted.print === row.fingerprint && !noted.older) return noted;
    return { keyAt: noted ? row.updatedAt : row.createdAt, print: row.fingerprint, from: null, older: false };
  }

  /** The key in force, as this node has to say it in the job's state: its own where it has one it may use, else what it was told. */
  inForce(id: string): { keyAt: string; keyPrint: string } | null {
    const own = this.#own(this.#deps.store.paygAccount(id));
    const known = Object.hasOwn(this.#state.known, id) ? this.#state.known[id]! : null;
    const best = own && !own.older && (!known || own.keyAt >= known.keyAt) ? own : known;
    return best ? { keyAt: best.keyAt, keyPrint: best.print } : null;
  }

  /** The owner typed a key here (a new account's, or a replacement). */
  entered(id: string, print: string): void {
    const { [id]: _done, ...leftovers } = this.#state.leftovers;
    this.#save({ keys: { ...this.#state.keys, [id]: { keyAt: this.#iso(), print, from: null, older: false } }, leftovers });
  }
  /** The owner removed the account here, and its value with it. */
  removedHere(id: string): void {
    this.#unstray(id);
    this.#forget(id);
  }

  /** The accounts of the job's state: a key newer than this machine's copy ends the copy's use, and a removal is noted. */
  learn(accounts: PaymentsState["accounts"]): void {
    if (this.unreadable) return;
    for (const [id, entry] of Object.entries(accounts)) {
      if (isRemoved(entry)) this.removedElsewhere(id, entry);
      else this.#learnKey(id, entry);
    }
  }

  #learnKey(id: string, entry: AccountRow): void {
    if (!entry.keyAt || !entry.keyPrint) return;
    const known = this.#state.known[id];
    if (!known || entry.keyAt > known.keyAt) this.#save({ known: { ...this.#state.known, [id]: { keyAt: entry.keyAt, print: entry.keyPrint } } });
    const row = this.#deps.store.paygAccount(id);
    const own = this.#own(row);
    if (!own || own.older || entry.keyAt <= own.keyAt) return;
    // The same key, typed again elsewhere: it is this one.
    if (own.print === entry.keyPrint) return this.#save({ keys: { ...this.#state.keys, [id]: { ...own, keyAt: entry.keyAt } } });
    this.#save({ keys: { ...this.#state.keys, [id]: { ...own, older: true } } });
    this.#deps.store.stalePaygKey(id);
    this.#deps.record?.({ level: "info", type: "payments.key_older_here", msg: `account ${id}: its key was replaced on another machine; the copy here is no longer used` });
  }

  /** An account removed on another machine, by the removal's own record. Called before the row goes. */
  removedElsewhere(id: string, gone: Removed): void {
    if (this.unreadable || Object.hasOwn(this.#state.leftovers, id)) return;
    const row = this.#deps.store.paygAccount(id);
    // Changed here after the removal: the account stands.
    if (!row || row.updatedAt > gone.removedAt) return;
    const own = this.#own(row);
    const act = !own ? "done" : gone.everywhere === true && own.from !== null ? "delete" : "ask";
    this.#save({
      ...(own ? { keys: { ...this.#state.keys, [id]: { ...own, older: true } } } : {}),
      leftovers: { ...this.#state.leftovers, [id]: { act, by: gone.by ?? null, at: gone.removedAt, label: row.label, provider: row.provider } },
    });
    if (own) this.#deps.store.stalePaygKey(id);
  }

  /** Never throws, never overlaps itself: what is left to delete, and once an hour what the job's holder says. */
  async tick(): Promise<void> {
    if (this.#ticking || this.unreadable) return;
    this.#ticking = true;
    try {
      if (this.#deps.jobState && this.#now() - this.#learnedAt >= LEARN_EVERY_MS) {
        try {
          const state = await this.#deps.jobState();
          this.#learnedAt = this.#now();
          if (state) this.learn(state.accounts);
        } catch {
          // Read again at the next tick; nothing is concluded from a state that could not be read.
        }
      }
      for (const [id, left] of Object.entries(this.#state.leftovers)) if (left.act === "done" && !this.#deps.store.paygAccount(id)) this.#forget(id);
      if (this.#now() - this.#triedAt < DELETE_RETRY_MS) return;
      const due = Object.entries(this.#state.leftovers).filter(([, left]) => left.act === "delete");
      const strays = Object.keys(this.#state.strays);
      if (due.length > 0 || strays.length > 0) this.#triedAt = this.#now();
      for (const [id] of due) await this.alone(id, () => this.#deleteLeft(id)).catch(() => undefined);
      for (const id of strays) await this.alone(id, () => this.#clearStray(id)).catch(() => undefined);
    } finally {
      this.#ticking = false;
    }
  }

  /** The value of a removed account deleted from this machine's key store; throws where the store does not answer, and stays due. */
  async #deleteLeft(id: string): Promise<boolean> {
    const left = this.#state.leftovers[id];
    if (!left) return false;
    const row = this.#deps.store.paygAccount(id);
    if (row && (row.updatedAt > left.at || row.fingerprint !== "")) {
      const { [id]: _stands, ...leftovers } = this.#state.leftovers;
      this.#save({ leftovers });
      return false;
    }
    try {
      await this.#deps.keys.delete(id);
    } catch (error) {
      if (!this.#said.has(id)) this.#deps.record?.({ level: "warn", type: "payments.key_copy_delete_failed", msg: `account ${id} was removed; its key on this machine could not be deleted, and is tried again` });
      this.#said.add(id);
      throw error;
    }
    this.#unstray(id);
    this.#forget(id);
    if (row) this.#save({ leftovers: { ...this.#state.leftovers, [id]: { ...left, act: "done" } } });
    this.#deps.record?.({ level: "info", type: "payments.key_copy_deleted", msg: `account ${id} was removed; its key is deleted from this machine` });
    return true;
  }

  #forget(id: string): void {
    const { [id]: _key, ...keys } = this.#state.keys;
    const { [id]: _known, ...known } = this.#state.known;
    const { [id]: _left, ...leftovers } = this.#state.leftovers;
    this.#save({ keys, known, leftovers });
  }

  #unstray(id: string): void {
    if (!Object.hasOwn(this.#state.strays, id)) return;
    const { [id]: _stray, ...strays } = this.#state.strays;
    this.#save({ strays });
  }

  /**
   * Card K1: a value put whose read-back failed or differs, with no key of this account recorded here before: it is deleted now, or, where the store still does not answer, kept
   * due (and tried again with the other deletions). Nothing is concluded about the account: a removal learned meanwhile finds no record of a key, and this is what
   * would otherwise leave the value on the machine for good.
   */
  async #stray(id: string): Promise<void> {
    try {
      await this.#deps.keys.delete(id);
    } catch {
      this.#save({ strays: { ...this.#state.strays, [id]: this.#iso() } });
    }
  }

  /** Whether a stray is still a stray, and if so deleted; throws where the store does not answer, and stays due. */
  async #clearStray(id: string): Promise<void> {
    const row = this.#deps.store.paygAccount(id);
    const own = this.#own(row);
    // A key of this account that is legitimately here (one typed, or one taken meanwhile) is not a stray; anything else is.
    if (!(row && own && !own.older && row.fingerprint !== "")) await this.#deps.keys.delete(id);
    this.#unstray(id);
  }

  /** Removed elsewhere, and not changed here since. */
  #gone(row: PaygAccountRow): boolean {
    const left = Object.hasOwn(this.#state.leftovers, row.id) ? this.#state.leftovers[row.id]! : null;
    return left !== null && row.updatedAt <= left.at;
  }

  // ---- for the Keys page and its boxes

  /** Each account of this node's own list, and whether its key is here. */
  rows(): CopyRow[] {
    if (this.unreadable) return [];
    return this.#deps.store.paygAccounts().filter((row) => !this.#gone(row)).map((row) => {
      const own = this.#own(row);
      return { id: row.id, provider: row.provider, label: row.label, state: !own ? "missing" : own.older ? "older" : "here", from: own?.from ?? null };
    });
  }

  /** What was removed elsewhere and typed here: deleted by a press of its own. */
  asks(): { id: string; label: string; provider: string; by: string | null }[] {
    return Object.entries(this.#state.leftovers).filter(([, left]) => left.act === "ask").map(([id, { label, provider, by }]) => ({ id, label, provider, by }));
  }
  /** The owner's press on one of {@link asks}. */
  async deleteAsked(id: string): Promise<boolean> {
    return this.#state.leftovers[id]?.act === "ask" ? this.alone(id, () => this.#deleteLeft(id)) : false;
  }

  /** The key of one of this node's own accounts, to be boxed; null where there is none it may use. */
  async forBox(id: string): Promise<{ value: string; provider: string; keyAt: string } | null> {
    const row = this.unreadable ? null : this.#deps.store.paygAccount(id);
    const own = this.#own(row);
    if (!row || !own || own.older) return null;
    const value = await this.#deps.keys.get(id);
    return value !== null && fingerprintOf(value) === row.fingerprint ? { value, provider: row.provider, keyAt: own.keyAt } : null;
  }

  /**
   * One at a time per account: a key typed here, a removal here, a key from a box, a copy taken back and a deletion that is due each write the key store and
   * then the row, and two of them at once could leave one's value under the other's row.
   */
  alone<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (this.#chains.get(id) ?? Promise.resolve()).then(work);
    const settled = run.then(() => undefined, () => undefined);
    this.#chains.set(id, settled);
    void settled.then(() => {
      if (this.#chains.get(id) === settled) this.#chains.delete(id);
    });
    return run;
  }

  /** A key that came in a box, kept for the account of that id in this node's own list, or why not. No account is ever made from a box. */
  take(box: { id: string; provider: string; keyAt: string; from: string; replace: boolean; value: string }): Promise<CopyRefusal | null> {
    return this.alone(box.id, () => this.#takeNow(box));
  }

  async #takeNow(box: { id: string; provider: string; keyAt: string; from: string; replace: boolean; value: string }): Promise<CopyRefusal | null> {
    if (this.unreadable) return "not_kept";
    const row = this.#deps.store.paygAccount(box.id);
    if (!row) return Object.hasOwn(this.#state.leftovers, box.id) ? "removed" : "not_asked";
    if (this.#gone(row)) return "removed";
    if (row.provider !== box.provider) return "mismatch";
    let print: string;
    try {
      print = fingerprintOf(checkKeyValue(box.value));
    } catch {
      return "not_kept";
    }
    const own = this.#own(row);
    // The same key is here already: a box taken again after a stop, or one the owner typed on both.
    if (own && !own.older && own.print === print) return null;
    const force = this.inForce(box.id);
    if (force && box.keyAt < force.keyAt) return "old";
    if (own && !own.older && !box.replace) return "exists";
    if (this.#deps.store.paygAccounts().some((a) => a.id !== row.id && sameProvider(a.provider, row.provider) && a.fingerprint === print)) return "exists";
    let kept: string | null;
    try {
      await this.#deps.keys.put(box.id, box.value);
      kept = await this.#deps.keys.get(box.id);
    } catch (error) {
      // Card K1: the value may be in the store with nothing recorded of it, and must not stay. An older key has its own record, which carries a removal; one typed here goes only by a press here.
      if (!own) await this.#stray(box.id);
      throw error;
    }
    // The key store may answer slowly, and the account may be gone by now: then the value just put goes too, and stays due where it cannot be deleted at once.
    const after = this.#deps.store.paygAccount(box.id);
    if (!after || this.#gone(after)) {
      const left = this.#state.leftovers[box.id] ?? { by: null, at: new Date(this.#now()).toISOString(), label: row.label, provider: row.provider };
      this.#save({ leftovers: { ...this.#state.leftovers, [box.id]: { ...left, act: "delete" } } });
      await this.#deleteLeft(box.id).catch(() => undefined);
      return "removed";
    }
    // A key typed here meanwhile is left alone.
    if (after.fingerprint !== row.fingerprint) return "exists";
    if (kept !== box.value) {
      if (!own) await this.#stray(box.id);
      return "not_kept";
    }
    this.#save({ keys: { ...this.#state.keys, [box.id]: { keyAt: box.keyAt, print, from: box.from, older: false } } });
    // The last check stands where it was made of this very key by the job's holder; else the row has none, or a check is due.
    this.#deps.store.adoptPaygKey(box.id, print);
    this.#deps.onKey?.(box.id);
    return null;
  }

  /** One copy that came in a box taken back from this machine; the account stays, and so does the key on the machine it came from. */
  takeBack(id: string): Promise<boolean> {
    return this.alone(id, () => this.#takeBackNow(id));
  }

  async #takeBackNow(id: string): Promise<boolean> {
    const row = this.#deps.store.paygAccount(id);
    const own = this.#own(row);
    if (this.unreadable || !row || !own || own.from === null) return false;
    await this.#deps.keys.delete(id);
    const { [id]: _gone, ...keys } = this.#state.keys;
    this.#save({ keys });
    if (row.fingerprint !== "") this.#deps.store.adoptPaygKey(id, "");
    return true;
  }

  #save(change: Partial<State>): void {
    if (this.unreadable) return;
    const next = { ...this.#state, ...change };
    mkdirSync(dirname(this.#deps.file), { recursive: true });
    const beside = `${this.#deps.file}.new`;
    rmSync(beside, { force: true });
    writeFileSync(beside, `${JSON.stringify(next, null, 1)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(beside, this.#deps.file);
    this.#state = next;
  }
}
