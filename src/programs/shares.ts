import { CLOCK_MARGIN_MS, HOLD_MS } from "../holds/document.ts";

/** A peer's heartbeat this old (or older) says the peer is gone: a hold's life plus the clock margin. */
export const PEER_GONE_MS = HOLD_MS + CLOCK_MARGIN_MS;
/** How often each peer's heartbeat is read (the heartbeat itself is written every 30 s). */
export const PEER_READ_EVERY_MS = 30_000;
/** A read older than this (two missed reads) says nothing about the peer now. */
export const PEER_READ_FRESH_MS = 75_000;
/** A node whose own heartbeat was last written longer ago than this starts nothing on a shared surface (a peer takes a node for gone at PEER_GONE_MS). */
export const OWN_BEAT_MAX_MS = 60_000;

/** "absent": the read succeeded and the peer has written no heartbeat document at all. */
export type PeerStatus = "alive" | "gone" | "absent" | "unread" | "stale";

export interface PeerLook {
  status: PeerStatus;
  /** When this node STARTED the reading the status rests on (ms); null where there is none. Only a reading started after a write says anything of that write. */
  readAt: number | null;
  /** The turns the peer says it is running on a surface, when it says (a count); undefined otherwise. */
  running: (surface: string) => number | undefined;
  /** The part of its limit the peer says it takes from a gone node's share on a surface; undefined where it does not say. */
  borrowed: (surface: string) => number | undefined;
  /** Card SN1: the part of each lender's share the peer says it still has (`from`); undefined where it says none (an older build). */
  from?: (surface: string) => Readonly<Record<string, number>> | undefined;
  /** Card SN1: the shares of every node as the peer's config has them (`shares`); undefined where it says none or they cannot be read. */
  shares?: (surface: string) => Readonly<Record<string, number>> | undefined;
}

export interface PeerSource {
  look(node: string, now: number): PeerLook;
}

interface Reading {
  /** When this node STARTED the read (ms): a reading says what the peer's document held at some moment after this, never before it. */
  at: number;
  /** The heartbeat's `lastSeen` (ms), or null when there was none or it could not be read as a time. */
  seen: number | null;
  /** Whether the peer had a heartbeat document at all. */
  exists: boolean;
  shares: Record<string, { running: number; borrowed: number | undefined; from?: Record<string, number> | undefined; shares?: Record<string, number> | undefined }>;
}

export interface PeerWatchDeps {
  /** The peer's own per-node heartbeat (`HoldsStore.heartbeat`); null when there is no such document; a throw is a read that failed. */
  read: (node: string) => Promise<Record<string, unknown> | null>;
  /** The nodes to look at now: those any surface's `parallel_peers` names. */
  peers: () => string[];
  now?: () => number;
}

const NODE_NAME = /^[a-z0-9-]{1,32}$/;
const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1_000;

/** Card SN1: a map of node names to whole numbers, or undefined where it is not one (a name that is no node's, a figure that is no count). */
function nodeMap(value: unknown, least: number): Record<string, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  for (const [node, n] of Object.entries(value as Record<string, unknown>)) {
    if (!NODE_NAME.test(node) || !whole(n) || n < least) return undefined;
    out[node] = n;
  }
  return out;
}

/** What a peer's heartbeat says of its turns: `programShares.<surface>.running`, a whole number or nothing; with three nodes also `from` and `shares` (card SN1). */
function sharesOf(heartbeat: Record<string, unknown> | null): Reading["shares"] {
  const shares = heartbeat?.["programShares"];
  const out: Reading["shares"] = {};
  if (!shares || typeof shares !== "object") return out;
  for (const [surface, value] of Object.entries(shares as Record<string, unknown>)) {
    const entry = value as { running?: unknown; borrowed?: unknown; from?: unknown; shares?: unknown } | null;
    if (whole(entry?.running)) out[surface] = { running: entry.running, borrowed: whole(entry.borrowed) ? entry.borrowed : undefined, from: nodeMap(entry.from, 1), shares: nodeMap(entry.shares, 1) };
  }
  return out;
}

/** The peers' last readings, kept in memory; read every PEER_READ_EVERY_MS by `start`, or by `tick` in a test. */
export class PeerWatch implements PeerSource {
  readonly #deps: PeerWatchDeps;
  readonly #readings = new Map<string, Reading>();
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: PeerWatchDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #running: Promise<void> | null = null;
  #queued: Promise<void> | null = null;

  /**
   * A round of reads that STARTED after this call: where one is already under way it may have started before, so one more follows it (and any number of calls
   * made meanwhile share that one). A failed read keeps the last reading as it was (so it grows stale and the peer reads as stale).
   */
  tick(): Promise<void> {
    if (!this.#running) {
      const round = this.#round().finally(() => {
        if (this.#running === round) this.#running = null;
      });
      this.#running = round;
      return round;
    }
    if (!this.#queued) {
      const after = this.#running.then(() => {
        this.#queued = null;
        return this.tick();
      });
      this.#queued = after;
    }
    return this.#queued;
  }

  async #round(): Promise<void> {
    const wanted = new Set(this.#deps.peers());
    for (const node of [...this.#readings.keys()]) if (!wanted.has(node)) this.#readings.delete(node);
    for (const node of wanted) {
      const started = this.#now();
      try {
        const heartbeat = await this.#deps.read(node);
        const seen = heartbeat ? Date.parse(String(heartbeat["lastSeen"] ?? "")) : Number.NaN;
        this.#readings.set(node, { at: started, seen: Number.isFinite(seen) ? seen : null, exists: heartbeat !== null, shares: sharesOf(heartbeat) });
      } catch {
        // Unreadable: the last reading stays and ages out.
      }
    }
  }

  start(): void {
    if (this.#timer) return;
    void this.tick();
    this.#timer = setInterval(() => void this.tick(), PEER_READ_EVERY_MS);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  look(node: string, now: number = this.#now()): PeerLook {
    const reading = this.#readings.get(node);
    const none = (status: PeerStatus): PeerLook => ({ status, readAt: reading?.at ?? null, running: () => undefined, borrowed: () => undefined, from: () => undefined, shares: () => undefined });
    if (!reading) return none("unread");
    // Read before, but not lately (this node was asleep or cut off, or the reads fail), or a clock that went backwards: it says nothing of the peer now.
    if (reading.at > now || now - reading.at > PEER_READ_FRESH_MS) return none("stale");
    if (!reading.exists) return none("absent");
    if (reading.seen === null) return none("stale");
    // The age is judged at the time of the read, not now: a reading says how old the heartbeat was when it was read, and it is only used while fresh.
    const age = reading.at - reading.seen;
    const status: PeerStatus = age >= PEER_GONE_MS ? "gone" : "alive";
    return { status, readAt: reading.at, running: (surface) => reading.shares[surface]?.running, borrowed: (surface) => reading.shares[surface]?.borrowed, from: (surface) => reading.shares[surface]?.from, shares: (surface) => reading.shares[surface]?.shares };
  }
}

export interface ShareInput {
  surface: string;
  /** This node's own share (`parallel`). */
  own: number;
  /** The account's whole measured figure (`parallel_account`); undefined: there is no split to speak of. */
  account: number | undefined;
  /** The other nodes' shares of this surface (`parallel_peers`); undefined or empty: none. */
  peers: Readonly<Record<string, number>> | undefined;
  watch: PeerSource;
  now: number;
  /** The part of a borrowed share a heartbeat has been written for; undefined: not asked (no write-then-read, a pure rule). */
  published?: number | undefined;
  /** When that heartbeat was acknowledged (ms); undefined: none yet. A gone peer is believed only if it was read after this. */
  publishedAt?: number | undefined;
  /** This node's own heartbeat is missing or older than OWN_BEAT_MAX_MS: it starts nothing on a shared surface. */
  selfStale?: boolean | undefined;
  shakeAfter?: number | undefined;
  /** Card SN1: this node's name. With it, and three or more nodes on the surface, the one-heir rule is in force; absent, or with two nodes, the rule above. */
  self?: string | undefined;
  /** Card SN1: the part of each lender's share the acknowledged heartbeat says this node has (`from`), and when each figure was acknowledged (ms). */
  publishedFrom?: Readonly<Record<string, number>> | undefined;
  publishedFromAt?: Readonly<Record<string, number>> | undefined;
}

export interface ShareResult {
  /** The most turns this node starts on the surface now. */
  value: number;
  /** The part of it above this node's own share: a gone peer's. */
  borrowed: number;
  /** The nodes that are gone, whose shares may be in `borrowed`. */
  from: string[];
  /** Whether other nodes' running turns lowered it below what the shares allow. */
  capped: boolean;
  /** Whether it is 0 because this node must wait for something (see `why`); a borrowed share not yet usable is not a wait (the own share runs). */
  waiting: boolean;
  why: "peer_borrowing" | "unread" | "stale_look" | "own_beat_stale" | "handshake" | "unpublished" | "unconfirmed" | "divided" | null;
  /** The borrowed share the node wants, written or not: what its heartbeat says (`borrowed` above is what it may use now). */
  wanted: number;
  shaken: boolean;
  /** Card SN1 (three or more nodes only): the part of each gone lender's share this node wants now (its heartbeat's `from`, before what still runs over a share that came back). */
  parts?: Record<string, number>;
  /** Card SN1 (three or more nodes only): the living peers whose shares differ from this node's config or are not said; while any, nothing is borrowed on the surface. */
  mismatch?: string[];
}

/** Card SN1: the nodes by share, the larger first, then by name a to z. */
export function shareOrder(shares: Readonly<Record<string, number>>): string[] {
  return Object.keys(shares).sort((a, b) => shares[b]! - shares[a]! || (a < b ? -1 : a > b ? 1 : 0));
}

/** Card SN1: the one node that may borrow `node`'s share: the first in the order that is not `node`; null where there is none. */
export function heirOf(order: readonly string[], node: string): string | null {
  return order.find((n) => n !== node) ?? null;
}

const sameShares = (a: Readonly<Record<string, number>> | undefined, b: Readonly<Record<string, number>>): boolean => {
  if (!a) return false;
  const keys = Object.keys(b);
  return Object.keys(a).length === keys.length && keys.every((k) => a[k] === b[k]);
};

/** Card SN1: the rule with one heir to a share (three or more nodes on the surface). */
function heirLimit(input: ShareInput & { account: number; peers: Readonly<Record<string, number>>; self: string }): ShareResult {
  const { surface, own, account, peers, watch, now, self } = input;
  const all: Record<string, number> = { ...peers, [self]: own };
  const order = shareOrder(all);
  const heir = heirOf(order, self);
  const lenders = order.filter((n) => n !== self && heirOf(order, n) === self);
  const relevant = new Set<string>([...lenders, ...(heir ? [heir] : [])]);
  const gone: { node: string; share: number; readAt: number | null }[] = [];
  const mismatch: string[] = [];
  let others = 0;
  let fromMe = 0;
  let unread = false;
  let stale = false;
  let unshaken = false;
  for (const node of Object.keys(peers)) {
    const look = watch.look(node, now);
    const matters = relevant.has(node);
    if (matters && input.shakeAfter !== undefined && (look.readAt === null || look.readAt <= input.shakeAfter)) unshaken = true;
    if (look.status === "gone") {
      if (lenders.includes(node)) gone.push({ node, share: peers[node]!, readAt: look.readAt });
    } else if (look.status === "unread") {
      if (matters) unread = true;
    } else if (look.status === "stale") {
      if (matters) stale = true;
    } else if (look.status === "alive") {
      others += look.running(surface) ?? 0;
      const from = look.from?.(surface);
      // The wait is for the heir named in `from` only; a peer that says it borrows and names nobody is an older build, and is taken as borrowing from every node.
      fromMe += from === undefined ? ((look.borrowed(surface) ?? 0) > 0 ? own : 0) : (from[self] ?? 0);
      if (!sameShares(look.shares?.(surface), all)) mismatch.push(node);
    }
  }
  const ownLeft = Math.max(0, own - fromMe);
  const goneSum = mismatch.length > 0 ? 0 : gone.reduce((sum, g) => sum + g.share, 0);
  const base = Math.min(account, ownLeft + goneSum);
  const selfStale = input.selfStale === true;
  const lent = fromMe > 0 && ownLeft === 0;
  const waiting = lent || unread || stale || selfStale || unshaken;
  const wantedValue = waiting ? 0 : Math.min(base, Math.max(0, account - others));
  const wanted = Math.max(0, wantedValue - ownLeft);
  // The part wanted, lender by lender in the order.
  const parts: Record<string, number> = {};
  let rest = mismatch.length > 0 ? 0 : wanted;
  for (const g of gone) {
    const part = Math.min(g.share, rest);
    if (part > 0) parts[g.node] = part;
    rest -= part;
  }
  let value = wantedValue;
  let why: ShareResult["why"] = lent ? "peer_borrowing" : selfStale ? "own_beat_stale" : unshaken ? "handshake" : unread ? "unread" : stale ? "stale_look" : null;
  if (!waiting && input.published !== undefined) {
    // Write, then read, per lender: a part is used once the heartbeat has said it and that lender been read gone after the acknowledgement.
    let sure = 0;
    let said = true;
    for (const g of gone) {
      const part = parts[g.node] ?? 0;
      if (part === 0) continue;
      const out = input.publishedFrom?.[g.node] ?? 0;
      if (out < part) said = false;
      const at = input.publishedFromAt?.[g.node];
      if (at !== undefined && g.readAt !== null && g.readAt > at) sure += Math.min(part, out);
    }
    value = Math.min(wantedValue, ownLeft + sure);
    if (value < wantedValue) why = said ? "unconfirmed" : "unpublished";
  }
  return {
    value,
    borrowed: Math.max(0, value - ownLeft),
    from: gone.map((g) => g.node),
    capped: wantedValue < base,
    waiting,
    why,
    wanted,
    shaken: !unshaken,
    parts,
    ...(mismatch.length > 0 ? { mismatch } : {}),
  };
}

export function effectiveLimit(input: ShareInput): ShareResult {
  const { surface, own, account, peers, watch, now } = input;
  const named = peers ? Object.entries(peers) : [];
  if (account === undefined || named.length === 0) return { value: own, borrowed: 0, from: [], capped: false, waiting: false, why: null, wanted: 0, shaken: true };
  if (input.self !== undefined && named.length >= 2) return heirLimit({ ...input, account, peers: peers!, self: input.self });
  let gone = 0;
  const from: string[] = [];
  const goneShares: { share: number; readAt: number | null }[] = [];
  let others = 0;
  let borrowing = false;
  let unread = false;
  let stale = false;
  let unshaken = false;
  for (const [node, share] of named) {
    const look = watch.look(node, now);
    if (input.shakeAfter !== undefined && (look.readAt === null || look.readAt <= input.shakeAfter)) unshaken = true;
    if (look.status === "gone") {
      gone += share;
      from.push(node);
      goneShares.push({ share, readAt: look.readAt });
    } else if (look.status === "unread") {
      unread = true;
    } else if (look.status === "stale") {
      stale = true;
    } else if (look.status === "alive") {
      others += look.running(surface) ?? 0;
      if ((look.borrowed(surface) ?? 0) > 0) borrowing = true;
    }
  }
  const base = Math.min(account, own + gone);
  const selfStale = input.selfStale === true;
  const waiting = borrowing || unread || stale || selfStale || unshaken;
  const wantedValue = waiting ? 0 : Math.min(base, Math.max(0, account - others));
  const wanted = Math.max(0, wantedValue - own);
  let value = wantedValue;
  let why: ShareResult["why"] = borrowing ? "peer_borrowing" : selfStale ? "own_beat_stale" : unshaken ? "handshake" : unread ? "unread" : stale ? "stale_look" : null;
  if (!waiting && input.published !== undefined) {
    // Write, then read: what the heartbeat has said and the peer then been read gone after is usable; the rest waits (the own share runs meanwhile).
    const sure = goneShares.reduce((sum, g) => sum + (input.publishedAt !== undefined && g.readAt !== null && g.readAt > input.publishedAt ? g.share : 0), 0);
    value = Math.min(wantedValue, own + Math.min(input.published, sure));
    if (value < wantedValue) why = input.published < wanted ? "unpublished" : "unconfirmed";
  }
  return { value, borrowed: Math.max(0, value - own), from, capped: wantedValue < base, waiting, why, wanted, shaken: !unshaken };
}
