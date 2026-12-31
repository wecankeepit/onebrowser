/**
 * Piece 1 of docs/joining.md: a program's turns divided among the person's computers, and never added to. In force only where the settings have the line `computers`, and
 * never for a program whose shares are written by hand (`parallel_peers`): that is src/programs/shares.ts, unchanged.
 *
 * The computers share one document with a row for each: how many turns of each program it holds (`has`), and how many it would run alone (`wants`).
 *   1. **More:** a computer writes a higher `has`, on the condition that nobody has changed the document since it read it, and only while the `has` of all rows together
 *      stays within the figure. It starts more only when that write is confirmed; reading alone never gives it more.
 *   2. **Less:** it starts less first and saves that to disk. When the turns over it have ended, it writes the lower `has`.
 *   3. **Its part** is the figure, the smallest `wants` of those that want the program, dealt out one by one in the list's order.
 *
 * Why that is enough: the database puts the writes in one order and refuses any made on an old reading, so the rows never add up to more than the figure, and no
 * computer runs more than its row says: up only after the write, down before it. Whoever can't reach the document goes on with what it has, as its row does.
 *
 * Two things lie outside that. A computer its owner removed can't write any more: its row counts for as long as the longest turn, then another strikes it out. And a
 * document that was lost, or put back from a backup, is told by its count (`n`) being lower than one seen before, or by a computer's own row being older than the one it
 * wrote last: each then says anew what it has, and nobody takes more until all in the list have. Not counted: a computer without the line, and shares by hand.
 */
import { performance } from "node:perf_hooks";

/** Looked at this often in memory; the document is read far less. */
export const TICK_MS = 5_000;
export const SOON_MS = 30_000;
export const LATER_MS = 5 * 60_000;
/** With something still to come it reads soon for so long after the last change, then later. */
const SOON_FOR_MS = 10 * 60_000;
/** A removed computer hears of it and begins nothing more; its last turns are over by then (the longest a request allows is two hours: MAX_DEADLINE_MS), and the database's rule lets the row go after two. */
export const GONE_MS = 122 * 60_000;
/** A computer with no file listens so long before it takes its first: the others have read by then, and would have said that a document was lost. */
export const LISTEN_MS = LATER_MS + 60_000;
/** So many writes in a row that weren't taken, though the document could be read, are no bad luck: the rules there or a row don't fit this version. */
const REFUSED_MANY = 5;
const FIGURE_MAX = 1_000;
const PROGRAM = /^[a-z0-9-]{1,32}$/;

type Counts = Record<string, number>;

export interface Row {
  /** Its place on the shared page, which the database's rule goes by. */
  place: string;
  /** Which one in the settings' list it is, from 0. No name: this can be read in the cloud. */
  no: number;
  /** The document's `n` when it was written. */
  at: number;
  has: Counts;
  wants: Counts;
  /** Programs its settings divide by hand. */
  hand: string[];
}
export interface Shared {
  version: string | null;
  /** One more with each write. */
  n: number;
  /** After a loss: rows written at or before this count haven't been said anew. 0: none was lost. */
  lost: number;
  /** null: a row that can't be read here, as a later version may write. */
  rows: Record<string, (Row & { gone: boolean }) | null>;
}
export interface Change {
  id: string;
  n: number;
  lost: number;
  /** null takes the row out. */
  mine: Row | null;
  /** A removed computer's row, taken out with it. */
  strike: string | null;
}
/** Where the document is. */
export interface TurnStore {
  /** This computer's own key there and its place; null while it has none. */
  me: () => { id: string; place: string } | null;
  /** A throw: it couldn't be read. */
  read: () => Promise<{ version: string; data: Record<string, unknown> } | null>;
  /** False: whoever keeps the document strikes out who is gone, and no computer here does (docs/joining-ceremony.md, section 4). */
  strikes?: () => boolean;
  /** Only if the document still is that version (null: isn't there): its new version, or false where somebody was first. A throw: no answer, so it may have landed, or may yet. */
  write: (version: string | null, change: Change) => Promise<string | false>;
}
/** On disk, so that a restart without a connection goes on with what it had. */
export interface Kept {
  id: string;
  /** The highest count seen; 0 while it still listens. */
  n: number;
  /** The count of its own row, as last written. */
  at: number;
  has: Counts;
  /** Its owner had it count alone; its row is still to be taken out. */
  leaving: boolean;
}

export const isCounts = (value: unknown): value is Counts =>
  value !== null && typeof value === "object" && !Array.isArray(value) && Object.entries(value).every(([name, n]) => PROGRAM.test(name) && Number.isInteger(n) && (n as number) >= 0 && (n as number) <= FIGURE_MAX);
const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

function rowOf(value: unknown): (Row & { gone: boolean }) | null {
  const row = (value ?? {}) as Partial<Record<keyof Row | "gone", unknown>>;
  if (typeof row.place !== "string" || !count(row.no) || !count(row.at) || !isCounts(row.has) || !isCounts(row.wants) || !Array.isArray(row.hand) || !row.hand.every((p) => typeof p === "string")) return null;
  return { place: row.place, no: row.no, at: row.at, has: row.has, wants: row.wants, hand: row.hand, gone: row.gone !== undefined };
}
function sharedOf(found: { version: string; data: Record<string, unknown> } | null): Shared {
  if (!found) return { version: null, n: 0, lost: 0, rows: {} };
  const { n, lost, rows } = found.data;
  if (!count(n) || !count(lost) || rows === null || typeof rows !== "object") throw new Error("the document of the turns can't be read here");
  return { version: found.version, n, lost, rows: Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, rowOf(row)])) };
}

/** The parts: one turn each in turn, in the order given, until the figure is used up. */
export function divide(names: readonly string[], figure: number): Counts {
  const each = Math.floor(figure / names.length);
  return Object.fromEntries(names.map((name, i) => [name, each + (i < figure % names.length ? 1 : 0)]));
}

export interface TurnSharesDeps {
  self: () => string;
  /** The settings' list, this computer's own name in it; empty where none is set. */
  list: () => readonly string[];
  /** The programs this computer takes now, with the most it runs alone; `hand` where the settings divide it by hand. */
  taking: () => Record<string, number | "hand">;
  running: () => Counts;
  store: TurnStore;
  load: () => Kept | null;
  save: (kept: Kept | null) => void;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** A clock nobody can set, in ms. */
  steady?: () => number;
  random?: () => number;
}

/** Why a computer holds less than its part of a program, for the page. */
export type Why = "agreed" | "no_place" | "unread" | "not_taken" | "by_hand" | "lost" | "listening" | "held" | "telling";
export interface ShareNow {
  surface: string;
  mine: number;
  part: number;
  figure: number;
  /** How many others share it. */
  others: number;
  why: Why;
  /** The computer it waits for, by its number in the list. */
  waitsFor: number | null;
}

const same = (a: Counts, b: Counts): boolean => [...new Set([...Object.keys(a), ...Object.keys(b)])].every((name) => (a[name] ?? 0) === (b[name] ?? 0));
const some = (counts: Counts): Counts => Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));

export class TurnShares {
  readonly #deps: TurnSharesDeps;
  #kept: Kept | null;
  /** What it goes by: the most turns of each program it starts. Never more than its row says. */
  #limit: Counts;
  #shared: Shared | null = null;
  #seen: number;
  #wrote: number;
  #due = 0;
  /** Since when it listens; null once it has a history. */
  #listens: number | null = null;
  #fails = 0;
  #refused = 0;
  #changedAt = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #busy = false;
  #unsaved = false;
  /** The key under which it gave everything back, on its way off the shared page. */
  #gaveBack: string | null = null;
  readonly #goneSince = new Map<string, number>();

  constructor(deps: TurnSharesDeps) {
    this.#deps = deps;
    this.#kept = deps.load();
    this.#limit = { ...this.#kept?.has };
    this.#seen = this.#kept?.n ?? 0;
    this.#wrote = this.#kept?.at ?? 0;
  }

  #steady(): number {
    return (this.#deps.steady ?? (() => performance.now()))();
  }

  /** With the line taken out it goes on as it was until its owner has it count alone. */
  #governs(): boolean {
    return this.#deps.list().length > 0 || (this.#kept !== null && !this.#kept.leaving);
  }

  /** The most turns of this program here now, or null where no list governs it. */
  limit(program: string): number | null {
    if (!this.#governs()) return null;
    const figure = this.#deps.taking()[program];
    if (figure === "hand") return null;
    const id = this.#deps.store.me()?.id;
    return figure === undefined || !id || id !== this.#kept?.id || id === this.#gaveBack ? 0 : (this.#limit[program] ?? 0);
  }

  start(): void {
    if (this.#timer) return;
    void this.tick();
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref?.();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** One look: reads if it's time, starts less at once, and writes if its row should be another. */
  async tick(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await this.#look();
    } finally {
      this.#busy = false;
    }
  }

  async #look(): Promise<void> {
    const me = this.#deps.store.me();
    const leaving = this.#kept?.leaving === true && this.#deps.list().length === 0;
    if (!this.#governs() && !leaving) return;
    if (!me || me.id === this.#gaveBack) {
      // `limit` says none meanwhile. What it had stays known: at a start the place is there a moment later.
      this.#shared = null;
      if (leaving && me) this.#keep(null);
      return;
    }
    if (this.#kept?.id !== me.id) {
      // Another place, or a first one: what was held under the old one is no longer this computer's to go by.
      this.#shared = null;
      this.#seen = this.#wrote = this.#due = 0;
      this.#goBy({});
      this.#keep({ id: me.id, n: 0, at: 0, has: {}, leaving });
      this.#listens = null;
    }
    if (this.#kept!.leaving && !leaving) this.#keep({ ...this.#kept!, leaving: false });
    const now = this.#steady();
    if (now >= this.#due) {
      try {
        const shared = sharedOf(await this.#deps.store.read());
        if (shared.version !== this.#shared?.version) this.#changedAt = now;
        if (this.#kept!.n === 0) this.#listens ??= now;
        this.#shared = shared;
      } catch {
        return this.#again();
      }
    }
    if (!this.#shared || this.#deps.store.me()?.id !== me.id) return;
    if (leaving) return (await this.#takeOut(me.id, this.#shared).catch(() => false)) ? void this.#keep(null) : this.#again();
    const { change, parts } = this.#plan(me, this.#shared);
    if (change) {
      let version: string | false;
      try {
        version = await this.#deps.store.write(this.#shared.version, change);
      } catch {
        this.#refused++;
        version = false;
      }
      if (version === false || this.#deps.store.me()?.id !== me.id) return this.#again();
      const rows = { ...this.#shared.rows, [me.id]: { ...change.mine!, gone: false } };
      if (change.strike) delete rows[change.strike];
      this.#shared = { version, n: change.n, lost: change.lost, rows };
      this.#seen = this.#wrote = change.n;
      // Confirmed: now it may start as many as its row says, and no more than its part.
      this.#goBy({ ...this.#limit, ...Object.fromEntries(Object.entries(parts).map(([program, part]) => [program, Math.max(this.#limit[program] ?? 0, Math.min(part, change.mine!.has[program] ?? 0))])) });
      this.#store();
      this.#changedAt = now;
    }
    // Taken, or nothing left to write: whatever was refused before isn't wanted any more.
    this.#refused = 0;
    this.#fails = 0;
    const settled = Object.entries(parts).every(([program, part]) => (this.#limit[program] ?? 0) === part);
    if (now >= this.#due || change) this.#due = now + (settled || now - this.#changedAt > SOON_FOR_MS ? LATER_MS : SOON_MS) * (0.9 + 0.1 * this.#random());
  }

  #random(): number {
    return (this.#deps.random ?? Math.random)();
  }

  /** Not read, no answer, or somebody was first: what is known of the document doesn't count any more. */
  #again(): void {
    this.#shared = null;
    this.#due = this.#steady() + Math.min(LATER_MS, 4_000 * 2 ** this.#fails++) * (0.5 + 0.5 * this.#random());
  }

  /** Every program's figure and this computer's part of it, as the rows and its own settings are now. */
  #divided(id: string, shared: Shared, no: number): Record<string, { part: number; figure: number; others: number; hand: number | null }> {
    const taking = this.#deps.taking();
    const others = Object.entries(shared.rows).flatMap(([other, row]) => (other !== id && row && !row.gone ? [{ id: other, ...row }] : []));
    const programs = new Set([taking, this.#limit, this.#kept?.has ?? {}, this.#deps.running()].flatMap((counts) => Object.keys(counts)));
    return Object.fromEntries(
      [...programs].map((program) => {
        const own = taking[program];
        const want = others.filter((row) => (row.wants[program] ?? 0) > 0);
        const hand = others.find((row) => row.hand.includes(program))?.no ?? null;
        if (typeof own !== "number" || own === 0) return [program, { part: 0, figure: 0, others: want.length, hand }];
        const figure = Math.min(own, ...want.map((row) => row.wants[program]!));
        const order = [...want, { id, no }].sort((a, b) => a.no - b.no || (a.id < b.id ? -1 : 1)).map((row) => row.id);
        return [program, { part: hand === null ? divide(order, figure)[id]! : 0, figure, others: want.length, hand }];
      }),
    );
  }

  /** Whether anybody may take more now; else why not, and for whom it waits. */
  #mayRise(id: string, shared: Shared, no: number): { why: "unread" | "lost" | "listening"; waitsFor: number | null } | null {
    if (this.#listens !== null && this.#steady() - this.#listens < LISTEN_MS) return { why: "listening", waitsFor: null };
    this.#listens = null;
    const rows = Object.entries(shared.rows).filter(([other]) => other !== id);
    if (rows.some(([, row]) => row === null)) return { why: "unread", waitsFor: null };
    if (shared.lost === 0) return null;
    const anew = new Set(rows.flatMap(([, row]) => (row!.gone || row!.at <= shared.lost ? [] : [row!.no])).concat(no));
    const missing = (this.#deps.list().length > 0 ? this.#deps.list() : [""]).findIndex((_, i) => !anew.has(i));
    return missing >= 0 ? { why: "lost", waitsFor: missing } : null;
  }

  /** What its row should be now, and the lower limits put in force on the way. */
  #plan(me: { id: string; place: string }, shared: Shared): { change: Change | null; parts: Counts } {
    // Never marked as gone: the rules (firestore.home.rules) let a removed computer read nothing any more. Another place for the document has to do the same.
    const mine = shared.rows[me.id] ?? null;
    const at = this.#deps.list().indexOf(this.#deps.self());
    const no = at >= 0 ? at : (mine?.no ?? 0);
    const lost = this.#seen > shared.n || this.#wrote > (mine?.at ?? 0);
    this.#seen = Math.max(this.#seen, shared.n);
    this.#wrote = Math.max(this.#wrote, mine?.at ?? 0);
    const divided = this.#divided(me.id, shared, no);
    const parts: Counts = Object.fromEntries(Object.entries(divided).map(([program, { part }]) => [program, part]));
    this.#goBy(Object.fromEntries(Object.entries(this.#limit).map(([program, n]) => [program, Math.min(n, parts[program] ?? 0)])));
    this.#store();

    const anew = lost || (shared.lost > 0 && (mine?.at ?? 0) <= shared.lost);
    const rise = !anew && this.#mayRise(me.id, shared, no) === null;
    const taking = this.#deps.taking();
    const running = this.#deps.running();
    const has: Counts = {};
    let waits = false;
    for (const [program, { part, figure }] of Object.entries(divided)) {
      const kept = this.#kept?.has[program] ?? 0;
      // Not its to say any more, but for what a restart would go by where the disk took no less.
      if (taking[program] === "hand") {
        has[program] = kept;
        continue;
      }
      // What it holds: what it may start, what still runs over that, and what is on disk.
      const held = Math.max(this.#limit[program] ?? 0, running[program] ?? 0, kept);
      const others = Object.entries(shared.rows).reduce((sum, [other, row]) => sum + (other === me.id ? 0 : (row?.has[program] ?? 0)), 0);
      has[program] = Math.max(held, anew ? 0 : Math.min(part, rise ? Math.max(0, figure - others) : (mine?.has[program] ?? 0)));
      waits ||= !anew && Math.min(part, has[program]) > (this.#limit[program] ?? 0);
    }
    const wants = Object.fromEntries(Object.entries(taking).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
    const hand = Object.keys(taking).filter((program) => taking[program] === "hand").sort();
    const strike = this.#deps.store.strikes?.() === false ? null : this.#strikes(shared);
    const over = rise && shared.lost > 0;
    const stands = mine !== null && mine.place === me.place && mine.no === no && same(mine.has, has) && same(mine.wants, wants) && mine.hand.join() === hand.join();
    if (stands && !waits && !anew && !over && !strike) return { change: null, parts };
    const n = this.#seen + 1;
    return { change: { id: me.id, n, lost: lost ? this.#seen : over ? 0 : shared.lost, mine: { place: me.place, no, at: n, has: some(has), wants: some(wants), hand }, strike }, parts };
  }

  /** A removed computer whose row was seen as gone for longer than its last turns can have run. */
  #strikes(shared: Shared): string | null {
    for (const id of this.#goneSince.keys()) if (!shared.rows[id]?.gone) this.#goneSince.delete(id);
    for (const [id, row] of Object.entries(shared.rows)) if (row?.gone && !this.#goneSince.has(id)) this.#goneSince.set(id, this.#steady());
    return [...this.#goneSince].find(([, since]) => this.#steady() - since >= GONE_MS)?.[0] ?? null;
  }

  /** Its own row out of the document; true once it isn't there. */
  async #takeOut(id: string, shared: Shared): Promise<boolean> {
    if (!shared.rows[id]) return true;
    return (await this.#deps.store.write(shared.version, { id, n: Math.max(shared.n, this.#seen) + 1, lost: shared.lost, mine: null, strike: null })) !== false;
  }

  alone(): "alone" | "in_a_list" | "not_saved" {
    if (this.#deps.list().length > 0) return "in_a_list";
    if (!this.#kept) return "alone";
    if (!this.#keep({ ...this.#kept, leaving: true })) return "not_saved";
    this.#goBy({});
    this.#due = 0;
    return "alone";
  }

  /**
   * A place given by the computer that keeps the document, together with the document's count (src/joining/joining.ts): nothing of it can have been lost before, so it
   * needn't listen first. The one that begins the document goes on with all it had. On disk before it counts; a throw leaves everything as it was.
   */
  begins(id: string, { n, at, has }: Pick<Kept, "n" | "at" | "has">): void {
    const kept: Kept = { id, n, at, has: some(has), leaving: false };
    this.#deps.save(kept);
    this.#kept = kept;
    this.#limit = { ...kept.has };
    this.#seen = n;
    this.#wrote = at;
    this.#shared = null;
    this.#listens = null;
    this.#gaveBack = null;
    this.#due = this.#fails = this.#refused = 0;
  }

  /** The document was changed by another, as whoever keeps it knows at once. */
  soon(): void {
    this.#due = this.#fails = 0;
  }

  /** The place whose turns it still goes by, with a list or after one; null: it counts alone, or is about to. */
  get under(): string | null {
    return this.#kept === null || this.#kept.leaving ? null : this.#kept.id;
  }

  /** On its way off the shared page: it starts nothing more by the list, and takes its row out if nothing runs. */
  async giveBack(): Promise<void> {
    const me = this.#deps.store.me();
    if (!me || !this.#governs()) return;
    this.#gaveBack = me.id;
    this.#goBy({});
    this.#store();
    try {
      if (Object.keys(some(this.#deps.running())).length === 0) await this.#takeOut(me.id, sharedOf(await this.#deps.store.read()));
    } catch {
      // Its row stands until its owner removes it on the shared page.
    }
  }

  /** For the page. */
  now(): { list: readonly string[]; place: boolean; read: boolean; fits: boolean; there: number[]; removed: number; shares: ShareNow[] } | null {
    if (!this.#governs()) return null;
    const me = this.#deps.store.me();
    const list = this.#deps.list();
    const shared = me && this.#kept?.id === me.id ? this.#shared : null;
    const taking = this.#deps.taking();
    const no = Math.max(0, list.indexOf(this.#deps.self()));
    const divided = shared ? this.#divided(me!.id, shared, no) : {};
    const stopped = shared ? this.#mayRise(me!.id, shared, no) : null;
    const shares = Object.keys(taking).concat(Object.keys(this.#limit).filter((program) => !(program in taking))).flatMap((surface): ShareNow[] => {
      if (taking[surface] === "hand") return [];
      const mine = this.limit(surface) ?? 0;
      const { part, figure, others, hand } = divided[surface] ?? { part: mine, figure: mine, others: 0, hand: null };
      const said = (why: Why, waitsFor: number | null = null): ShareNow[] => [{ surface, mine, part, figure, others, why, waitsFor }];
      if (!me) return said("no_place");
      if (taking[surface] === undefined) return said("not_taken");
      if (!shared) return said("unread");
      if (hand !== null) return said("by_hand", hand);
      if (mine >= part) return said("agreed");
      if (stopped) return said(stopped.why, stopped.waitsFor);
      const held = Object.entries(shared.rows).reduce((sum, [id, row]) => sum + (id === me.id ? 0 : (row?.has[surface] ?? 0)), 0);
      return said(figure - held > mine ? "telling" : "held");
    });
    const rows = Object.values(shared?.rows ?? {}).filter((row) => row !== null);
    return { list, place: me !== null, read: shared !== null, fits: this.#refused < REFUSED_MANY && rows.length === Object.keys(shared?.rows ?? {}).length, there: rows.filter((row) => !row.gone).map((row) => row.no), removed: rows.filter((row) => row.gone).length, shares };
  }

  #goBy(next: Counts): void {
    for (const program of new Set([...Object.keys(this.#limit), ...Object.keys(next)])) {
      const [was, is] = [this.#limit[program] ?? 0, next[program] ?? 0];
      if (was !== is) this.#record({ level: "info", type: "program.turns_divided", msg: `${program}: this computer runs up to ${is} turn${is === 1 ? "" : "s"} at once by the list of computers (${was} before)` });
    }
    this.#limit = some(next);
  }

  /** What it goes by, onto disk. */
  #store(): void {
    const kept = this.#kept;
    // While it listens it has no history yet, and wouldn't after a restart.
    const [n, at] = this.#listens === null ? [this.#seen, this.#wrote] : [0, 0];
    if (kept && (kept.n !== n || kept.at !== at || !same(kept.has, this.#limit))) this.#keep({ ...kept, n, at, has: this.#limit });
  }
  #keep(next: Kept | null): boolean {
    try {
      this.#deps.save(next);
      this.#kept = next;
      this.#unsaved = false;
      return true;
    } catch {
      if (!this.#unsaved) this.#record({ level: "warn", type: "program.turns_not_kept", msg: "how the turns are divided among your computers couldn't be written to disk; until it can, this computer gives none back" });
      this.#unsaved = true;
      // A first file, or one of another place, has nothing in it that a restart could go by.
      if (next && this.#kept?.id !== next.id) this.#kept = next;
      return false;
    }
  }

  /** The pool may ask from inside its own loop, so an event that can't be written down must not end it. */
  #record(event: { level: "info" | "warn"; type: string; msg: string }): void {
    try {
      this.#deps.record(event);
    } catch {
      // The turns are what counts.
    }
  }
}
