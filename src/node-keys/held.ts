/**
 * Card NK1: what this node keeps. The values are in the machine's own key store (Keychain, Secret Service) under their own service name; a file is a
 * file of mode 600 where this node chooses. `node-keys.json` (mode 600) says which: names, node ids, times and public halves, never a value.
 *
 * A value is written in pieces the key store can carry (base64url, so a password with a space or a quote in it goes through as it is), under a
 * fresh generation; the index then names that generation in one rename, and only then are the old pieces removed. So a stop at any point leaves
 * the old value or the new one, never half of each.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { KeyStoreError, type KeyStore } from "../payments/key-store.ts";
import type { HeldSecrets } from "../secrets/index.ts";
import { GOG_CLIENT, TEST_NAME, type KeyKind } from "./names.ts";
import { halvesMatch, makePair, type PublicHalf } from "./pair.ts";

/** The key store's service name for all of it, apart from the pay-per-use keys'. */
export const NODE_KEYS_SERVICE = "onebrowser.node";
const PIECE = 480;
const HEAD = "onebrowser1.";
const REFUSED_KEPT = 40;
const REFUSED_FOR_MS = 24 * 3_600_000;

export interface HeldRow {
  kind: KeyKind;
  gen: string;
  /** How many pieces the key store has; 0 for a file. */
  pieces: number;
  from: string;
  /** When it was received here (ms). */
  at: number;
  /** The box's own time (ms), by the sender's clock. */
  sent: number;
}
export interface Pinned extends PublicHalf {
  at: number;
}
interface State {
  version: 1;
  pair: (PublicHalf & { at: number }) | null;
  confirmed: Record<string, Pinned>;
  held: Record<string, HeldRow>;
  /** The time inside the last box taken for a name: nothing at or before it is taken again. */
  taken: Record<string, number>;
  refused: { name: string; from: string; sent: number; at: number; why: string }[];
  sent: Record<string, Record<string, number>>;
  /** When the last press was complete (ms). */
  changedAt: number | null;
  /** Names have come that the registry has not been told of. */
  untold: boolean;
  /** Card NT2: a hash of the address of notices to the phone that a notice was last sent for ("these notices reach this phone"); never the address. */
  noticed: string | null;
}

const EMPTY: State = { version: 1, pair: null, confirmed: {}, held: {}, taken: {}, refused: [], sent: {}, changedAt: null, untold: false, noticed: null };

export type PairState = "none" | "ready" | "lost";

export class HeldKeys implements HeldSecrets {
  readonly #keys: KeyStore;
  readonly #file: string;
  readonly #filesDir: string;
  readonly #gogClient: () => string;
  readonly #now: () => number;
  #state: State;
  /** The index is there and could not be read: nothing is written over it, and nothing is taken or sent. */
  readonly unreadable: boolean;

  constructor(options: { keys: KeyStore; file: string; filesDir: string; gogClient: () => string; now?: () => number }) {
    this.#keys = options.keys;
    this.#file = options.file;
    this.#filesDir = options.filesDir;
    this.#gogClient = options.gogClient;
    this.#now = options.now ?? Date.now;
    let unreadable = false;
    let read: Partial<State> = {};
    if (existsSync(this.#file)) {
      try {
        const raw = JSON.parse(readFileSync(this.#file, "utf8")) as unknown;
        if (typeof raw !== "object" || raw === null || (raw as State).version !== 1) unreadable = true;
        else read = raw as Partial<State>;
      } catch {
        unreadable = true;
      }
    }
    this.unreadable = unreadable;
    this.#state = { ...structuredClone(EMPTY), ...read };
  }

  // ---- what a name is answered with

  has(name: string): boolean {
    return name !== TEST_NAME && Object.hasOwn(this.#state.held, name);
  }

  async get(name: string): Promise<string | null> {
    if (!this.has(name)) return null;
    const row = this.#state.held[name]!;
    if (row.kind === "file") {
      const path = this.pathOf(name);
      return existsSync(path) ? path : null;
    }
    return this.#read(name, row);
  }

  changedAtMs(): number | null {
    return this.#state.changedAt;
  }

  // ---- the pair

  half(): PublicHalf | null {
    const pair = this.#state.pair;
    return pair ? { kid: pair.kid, publicKey: pair.publicKey } : null;
  }

  /** The private half, or null when the key store no longer has the one recorded. Throws KeyStoreError when it cannot be read. */
  async privateHalf(): Promise<string | null> {
    const pair = this.#state.pair;
    if (!pair) return null;
    const value = await this.#keys.get(`pair-${pair.kid}`);
    return value !== null && (await halvesMatch(value, pair.publicKey)) ? value : null;
  }

  /** The pair made, once. A pair recorded whose private half is gone is not quietly replaced: that would undo the owner's confirmations unseen. */
  async ensurePair(): Promise<PairState> {
    if (this.unreadable) return "none";
    if (this.#state.pair) return (await this.privateHalf()) === null ? "lost" : "ready";
    await this.newPair();
    return "ready";
  }

  async newPair(): Promise<void> {
    const old = this.#state.pair;
    const made = await makePair();
    await this.#keys.put(`pair-${made.kid}`, made.privateKey);
    // A new pair has a new code with every peer, so no confirmation stands.
    this.#save({ pair: { kid: made.kid, publicKey: made.publicKey, at: this.#now() }, confirmed: {} });
    if (old) await this.#keys.delete(`pair-${old.kid}`).catch(() => false);
  }

  pinned(node: string): Pinned | null {
    return Object.hasOwn(this.#state.confirmed, node) ? this.#state.confirmed[node]! : null;
  }
  confirmed(): string[] {
    return Object.keys(this.#state.confirmed).sort();
  }
  pin(node: string, half: PublicHalf): void {
    this.#save({ confirmed: { ...this.#state.confirmed, [node]: { kid: half.kid, publicKey: half.publicKey, at: this.#now() } } });
  }
  unpin(node: string): boolean {
    if (!this.pinned(node)) return false;
    const { [node]: _gone, ...rest } = this.#state.confirmed;
    this.#save({ confirmed: rest });
    return true;
  }

  // ---- what came and went

  row(name: string): HeldRow | null {
    return Object.hasOwn(this.#state.held, name) ? this.#state.held[name]! : null;
  }
  rows(): Record<string, HeldRow> {
    return this.#state.held;
  }
  takenAt(name: string): number {
    return Object.hasOwn(this.#state.taken, name) ? this.#state.taken[name]! : 0;
  }
  refused(): State["refused"] {
    const from = this.#now() - REFUSED_FOR_MS;
    return this.#state.refused.filter((row) => row.at >= from);
  }

  /** Where a received file is on this machine. */
  pathOf(name: string): string {
    return name === GOG_CLIENT ? this.#gogClient() : join(this.#filesDir, name);
  }

  /** One name stored, then read back: it is said to be held only when what is read is what came. */
  async store(name: string, kind: KeyKind, content: Buffer, from: string, sent: number): Promise<void> {
    const old = this.row(name);
    const gen = randomBytes(6).toString("hex");
    const row: HeldRow = { kind, gen, pieces: 0, from, at: this.#now(), sent };
    if (kind === "file") {
      const path = this.pathOf(name);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const beside = `${path}.${gen}.new`;
      try {
        writeFileSync(beside, content, { mode: 0o600, flag: "wx" });
        renameSync(beside, path);
      } catch {
        rmSync(beside, { force: true });
        throw new KeyStoreError("failed", "the file could not be written");
      }
    } else {
      const text = content.toString("base64url");
      const pieces = text.match(new RegExp(`.{1,${PIECE}}`, "g")) ?? [];
      row.pieces = pieces.length;
      try {
        for (const [i, piece] of pieces.entries()) await this.#keys.put(account(name, gen, i), HEAD + piece);
        if ((await this.#read(name, row)) !== content.toString("utf8")) throw new KeyStoreError("failed", "the key store did not give back what was stored");
      } catch (error) {
        await this.#drop(name, row);
        throw error;
      }
    }
    this.#save({ held: { ...this.#state.held, [name]: row }, taken: { ...this.#state.taken, [name]: sent }, ...(name === TEST_NAME ? {} : { untold: true }) });
    if (old) await this.#drop(name, old);
  }

  noteRefused(name: string, from: string, sent: number, why: string, final: boolean): void {
    const refused = [...this.refused().filter((row) => !(row.name === name && row.sent === sent)), { name, from, sent, at: this.#now(), why }].slice(-REFUSED_KEPT);
    this.#save({ refused, ...(final && sent > this.takenAt(name) ? { taken: { ...this.#state.taken, [name]: sent } } : {}) });
  }

  /** Card NK3: a payment account's key was taken; its value is in the payments key store, not among the names here. */
  noteTaken(name: string, sent: number): void {
    this.#save({ taken: { ...this.#state.taken, [name]: sent } });
  }

  /** A received value removed from this machine. A file stays where it is unless it is one of the daemon's own folder. */
  async remove(name: string): Promise<boolean> {
    const row = this.row(name);
    if (!row) return false;
    if (row.kind === "file" && name !== GOG_CLIENT) rmSync(this.pathOf(name), { force: true });
    const { [name]: _gone, ...held } = this.#state.held;
    this.#save({ held });
    await this.#drop(name, row);
    return true;
  }

  noteSent(to: string, name: string, sent: number): void {
    this.#save({ sent: { ...this.#state.sent, [to]: { ...this.#state.sent[to], [name]: sent } } });
  }
  sentAt(to: string, name: string): number | null {
    return this.#state.sent[to]?.[name] ?? null;
  }

  namesSentTo(to: string): string[] {
    return Object.hasOwn(this.#state.sent, to) ? Object.keys(this.#state.sent[to]!).filter((name) => name !== TEST_NAME).sort() : [];
  }
  /** When anything was last sent to it from here (ms), or null. */
  sentTo(to: string): number | null {
    const all = Object.hasOwn(this.#state.sent, to) ? Object.values(this.#state.sent[to]!) : [];
    return all.length > 0 ? Math.max(...all) : null;
  }

  /** Whether names have come that the registry was not told of; `told` closes the press. */
  get untold(): boolean {
    return this.#state.untold;
  }
  told(): void {
    this.#save({ untold: false, changedAt: this.#now() });
  }

  /** Card NT2: the hash the last notice of arrival was sent for, or null. */
  noticed(): string | null {
    return this.#state.noticed;
  }
  noteNoticed(hash: string): void {
    this.#save({ noticed: hash });
  }

  async #read(name: string, row: HeldRow): Promise<string | null> {
    let text = "";
    for (let i = 0; i < row.pieces; i++) {
      const piece = await this.#keys.get(account(name, row.gen, i));
      if (piece === null || !piece.startsWith(HEAD)) return null;
      text += piece.slice(HEAD.length);
    }
    return Buffer.from(text, "base64url").toString("utf8");
  }

  async #drop(name: string, row: HeldRow): Promise<void> {
    for (let i = 0; i < row.pieces; i++) await this.#keys.delete(account(name, row.gen, i)).catch(() => false);
  }

  #save(change: Partial<State>): void {
    if (this.unreadable) throw new KeyStoreError("failed", "node-keys.json could not be read, so nothing is written over it");
    const next = { ...this.#state, ...change };
    mkdirSync(dirname(this.#file), { recursive: true });
    const beside = `${this.#file}.new`;
    rmSync(beside, { force: true });
    writeFileSync(beside, `${JSON.stringify(next, null, 1)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(beside, this.#file);
    this.#state = next;
  }
}

/** The key store takes lower-case ids only, so a name goes in as a hash of itself. */
function account(name: string, gen: string, piece: number): string {
  return `n-${createHash("sha256").update(name).digest("hex").slice(0, 32)}-${gen}-${piece}`;
}
