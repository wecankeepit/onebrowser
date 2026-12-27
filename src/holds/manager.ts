/**
 * Card R1 (contract proposals/multi-node.md §11): who holds each paced identity, and what that lets a node do.
 *
 * Off unless `holds.enabled`: the registry never builds one, so nothing here runs and the mini behaves exactly as it did.
 *
 * One tick (5 s) per node. For each governed identity:
 *   - the HOLDER renews (a write every 40 s, a hold of 115 s), and writes the counts, pauses and breaker with it; early only when they have changed
 *     and the next renewal is over 15 s away (no more than every 15 s), and at once on a challenge or a pause: `urgent`. It also adds the use its standbys published.
 *   - anyone else READS the document (every 30 s) and TAKES the hold when it is absent or its `holdUntil` has passed (plus a clock margin). On a
 *     takeover the local state is first seeded from the document, then the identity is unusable until its largest minimum gap plus 30 s
 *     have passed, unless it was released unused for 10 minutes (`usableAfterTakeover`; a takeover from nobody waits for nothing).
 *   - `holds.prefer` (card R1g) says where an identity lives while its preferred node is alive, not only there. A node that is not the preferred one
 *     takes it only when the preferred node's per-node heartbeat is older than 120 s or absent, and, holding it, hands it back (writes `holdUntil` =
 *     now) once that heartbeat has been fresh for 60 s; it never takes it while that heartbeat is fresh. The preferred node takes it as any node does.
 * A hold is held until its `holdUntil` less a margin, on this node's own clock, whatever else happens: a node that cannot renew stops using the
 * identity by itself. The only hand-back is the one above, after 60 s of the preferred node's beats, and the node that handed it back never
 * takes it again while they go on, so a hold cannot flap.
 *
 * Card R1g: a release written by a restart (`restart: true`) says so with `holdUntil` = now + 30 s, so a node that is a standby waits those 30 s
 * and the restarting node, back inside them, takes its own name again with no wait; a real stop releases at now.
 *
 * Card HR1 (23 December 2026): up to `AT_ONCE` identities are looked after at a time, each by itself, so a call that hangs costs its own identity a
 * try and not the others theirs; a pass reads each peer's heartbeat once for all of them; and a write whose answer never came may have landed, so the
 * next try starts from the document, finds this node's own name there and goes on (`#writeOwn`, `#standbyTick`).
 *
 * Card R1b, the solo rule (per identity since card R1d): that last sentence is for an identity with someone to hand to. An identity no `holds.peers`
 * entry lists, and whose document no read since start has seen name another node, is alone: a bridge outage or a lost pairing would stop its use
 * with nothing to carry it. So for it a failed read, take or renewal (or a bridge not paired) does not stop use: it goes on as it did before holds,
 * pacing locally, says so once after 60 s, and keeps retrying on its tick. The moment a peer lists it, or its document names another node as holder,
 * the full rule applies to that identity; the others are unaffected.
 */
import { CLOCK_MARGIN_MS, HOLD_MS, RELEASED_WITHIN_MS, RENEW_AFTER_MS, STATE_EVERY_MS, openPause, usableAfterTakeover, type HoldDocument, type HoldState } from "./document.ts";
import { peerNodes, peersFor, type HoldsPeers } from "./peers.ts";
import type { HoldsStore } from "./store.ts";

/** What the manager asks of the daemon's own state; `src/holds/state.ts` is the registry's. */
export interface HoldStateAdapter {
  /** The identity's counts, pauses and breaker as this node holds them now. */
  snapshot(identity: string, now: number): HoldState;
  /** Take the previous holder's state in (a takeover): counts added, pauses opened, a breaker only ever stricter. Idempotent. */
  seed(identity: string, state: HoldState, now: number): void;
  minGapMs(identity: string): number;
  /** The use another node's standby published (its heartbeat's `standbyUse`, `standbyPauses`), added into this node's state. */
  mergeStandby(identity: string, use: Record<string, number[]>, pauses: HoldState["pauses"], now: number, from?: string, origins?: (node: string) => { at: number; listed: HoldState["pauses"] } | null): void;
  /** Card AW1: a wall copied from `from` closes when that node's own word (its document, or its fresh heartbeat) no longer lists it. Absent, never. */
  clearedOnOrigin?(identity: string, from: string, listed: HoldState["pauses"], at: number, via: string): void;
  /** Card P3: a site profile, whose `login` walls are each node's own. */
  siteProfile(identity: string): boolean;
  /** Card P3: this node's own session on a site profile is signed out. */
  signedOut(identity: string): boolean;
  /** Card P3b: this node has seen its session on a site profile work (not merely met no wall). */
  signedIn(identity: string, now: number): boolean;
  /** Card P3b: a request, a run or the owner is on the profile now. */
  inUse(identity: string, now: number): boolean;
  /** Card R1j: a lent book is open on this identity (the hand-back waits for it however long it takes). Absent, never. */
  loanOpen?(identity: string, now: number): boolean;
  /** The navigations this node made on the identity while not holding it, by count key, for the last 24 h (the heartbeat's `standbyUse`). */
  standbyUse(identity: string, now: number): Record<string, number[]>;
  /**
   * Card P1c: false where this node must never take the identity's hold (a web seat whose site this node's Chrome is not signed in to: a hold is
   * a node's word that it can drive the account). Absent, always true.
   */
  mayTake?(identity: string): boolean;
  /**
   * Card P1d (§14.2a): the document another node wrote is the record of what is open and owed on a web seat; this node drops what its own store has
   * that the document no longer lists (older than it), and takes nothing in (that is `seed`'s, at a takeover).
   */
  reconcile?(identity: string, doc: HoldDocument): void;
}

export interface HoldsDeps {
  /** Card KB1: the site profiles this node has not visited since it came back from a long absence. Absent, none. */
  unchecked?: () => string[];
  node: string;
  store: HoldsStore;
  state: HoldStateAdapter;
  /** The governed identities, `holds.identities`. */
  identities: () => readonly string[];
  /** `holds.prefer`: identity → the node it should be on. Read each tick, so the owner moves a hold by config. */
  prefer: () => Readonly<Record<string, string>>;
  /** The other nodes that may hold an identity (`holds.peers`: a list, or a map node → identities, card R1d); their heartbeats carry standby use. */
  peers: () => HoldsPeers;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** Card TM1: a peer's `holds.prefer` differs from this node's (the words), or no longer does (null): the dashboard's row. */
  notePrefer?: (peer: string, words: string | null) => void;
  /** Whether the bridge is paired, so there is a document to read: a tick before that does nothing and says nothing. */
  ready?: () => boolean;
  /** The daemon's log line for the solo notice (`holds.solo` is the event); absent in a test that does not look. */
  log?: (msg: string, fields: Record<string, unknown>) => void;
  now?: () => number;
  /**
   * Card HB2: how long a hand-back of this identity waits for it to be idle, at the most (`handbackCapMs` in handback-caps.ts has each kind's
   * figure, and says why). Absent, `HANDBACK_WAIT_MS` for every identity.
   */
  handbackCapMs?: (identity: string) => number;
  /** A moment since the hand-back fell due from which that wait is counted instead (a seat's reading ended, `handbackCountsFrom`); null or earlier: from when it fell due. */
  handbackCountsFrom?: (identity: string) => number | null;
}

/** A solo node says it is going on alone only once the document has been out of reach this long (a start's few seconds before the pairing resumes are not an outage). */
export const SOLO_GRACE_MS = 60_000;
/** Card R1g: the preferred node's heartbeat is older than this (or absent) before another node may take its identity. */
export const PREFERRED_STALE_MS = 120_000;
/** Card R1g: the preferred node's heartbeat must have been fresh this long before the node holding its identity hands it back. */
export const HANDBACK_AFTER_MS = 60_000;
/**
 * Card R1j (contract §11.5): a hand-back to the preferred node waits while the identity is in use here (`inUse`), tried again at each tick; past this long
 * it is given as before. Except while a book loan is open on the Archive's account: only one node may have it, and it is given when the loan is closed.
 */
export const HANDBACK_WAIT_MS = 10 * 60_000;
/** Card HB4: a hand-back that waited and is due again within this goes on with its wait; the preferred node away for longer, it begins anew. */
export const HANDBACK_FLAP_MS = 10 * 60_000;
// Card HB2: that is the figure for an identity with no figure of its own; a page job, the payments job, a video and an Archive job each have theirs (handback-caps.ts).
/** Card P3b: a holder signed out of a site profile for more than this, without a break, gives it up to a signed-in peer that is alive. */
export const RELEASE_SIGNED_OUT_MS = 5 * 60_000;
/** Card P3b: how long a released hold is left for the peer before this node may take it back as its own. */
export const RELEASE_WAIT_MS = 120_000;
/** Card R1g: a release written by a restart holds the identity this long, for the restarting node to come back to. */
export const RESTART_GRACE_MS = 30_000;
/** Card RL1 (contract §11.5): a hold the preferred node released itself, by a stop, may be taken once the release is this old: the 30 s of a restart and 15 s more. */
export const RELEASE_TAKE_MS = 45_000;
/** Card RL1: a stopping node's last heartbeat may be this much later than its release; a later one says it lives. */
export const LAST_BEAT_MS = 10_000;
/** Card TM1: a difference in `holds.prefer` between two nodes is said once it has stood this long: a planned hand-over edits the two configs a minute or so apart. */
export const PREFER_SETTLES_MS = 5 * 60_000;
/** Card JX1: each peer's list of governed names is compared with this node's this often. */
export const NAMES_EVERY_MS = 60_000;
/** A non-holder looks at the document this often. */
export const READ_EVERY_MS = 30_000;
/** Card DT1 (contract §11): the least time between two writes of one hold document; a write out of turn (a turn's start) waits for what is left of it. */
export const WRITE_GAP_MS = 5_000;
/** Card DT1: the most a turn's start waits for its document's write (the write itself goes on). */
export const WRITE_WAIT_MS = 5_000;
export const TICK_MS = 5_000;
/**
 * Card RL1: a node that is back looks once more, out of turn, this long after it first found another node holding what lives here. That node gives the hold
 * back 60 to 95 s after the first new beat (it looks every 30 s, then waits its 60 s); this node's own looks come at 60 and 90 s, and this one between them.
 */
export const HANDBACK_LOOK_MS = HANDBACK_AFTER_MS + READ_EVERY_MS / 2;
/** Card HR1: how many identities are looked after at the same time. */
export const AT_ONCE = 5;
/** Card HR1: a pass's read of a peer's heartbeat serves every question of that pass; one that lasts longer than this (calls that hang) reads it again. */
export const PEER_READ_SERVES_MS = 10_000;

/** Card HR1: the peers' heartbeats one pass has read, by node: when it asked, and the answer (or the failure), shared by whoever asks in that pass. */
type Beats = Map<string, { at: number; read: Promise<Record<string, unknown> | null> }>;

interface Slot {
  /** Our own clock's end of the hold we believe we have; 0 when none. */
  heldUntil: number;
  /** The document's version at our last read or write, the next write's precondition. */
  version: string | null;
  /** The identity may be used from this time (after a takeover's wait). */
  usableFrom: number;
  lastWriteAt: number;
  lastStateAt: number;
  lastHash: string;
  lastReadAt: number;
  /** The document as last read or written. */
  doc: HoldDocument | null;
  /** Whether we have ever read it. */
  read: boolean;
  urgent: boolean;
  lostSaid: boolean;
  errorSaidAt: number;
  /** The last tick on this identity failed (a read or a write threw): for a solo node, the hold document is out of reach. */
  failing: boolean;
  soloSaid: boolean;
  /** A read of this identity's document named another node as holder (R1d: per identity, since start). */
  seenOther: boolean;
  /** When the document was first found out of reach in this stretch, for the solo notice's grace; null while it answers. */
  unreachableSince: number | null;
  /** Card R1g: whether the preferred node's heartbeat was fresh at the last look (null: not looked at, or the look failed), when it looked, and since when it has been fresh. */
  preferredAlive: boolean | null;
  preferredCheckedAt: number;
  preferredFreshSince: number | null;
  /** Card TM1: the first beat (its own clock) of the stretch in which it has been fresh, and how long after it the last one read was written. */
  preferredFirstBeat: number | null;
  preferredBeatsFor: number;
  /** Card P3: whether the preferred node's heartbeat says it is signed out of this identity, and since when it has been fresh and has not. */
  preferredSignedOut: boolean;
  preferredSignedInSince: number | null;
  /** Card KB1: since when the preferred node's fresh heartbeat has not listed this site profile as `unchecked`; and whether the wait for that was said. */
  preferredCheckedSince: number | null;
  uncheckedSaid: boolean;
  /** Card RL1: the preferred node's release (its own clock) after which it had not beaten when this node took it for stopped; null while it is not. */
  preferredStoppedAt: number | null;
  /** Card RL1: the version of a release that a later heartbeat of its writer has answered: that node lives, and the release is not looked into again. */
  releaseAnswered: string | null;
  /** Card RL1: since when, without a break, the document has shown another node holding this identity (null: it does not), and whether the one look out of turn was had. */
  elsewhereSince: number | null;
  elsewhereLooked: boolean;
  /** Card R1j: since when a hand-back due has waited for the identity to be idle (null: none waits); this node starts nothing new on it meanwhile. */
  handingOverSince: number | null;
  /** Card HB4: when that wait first began and when it was last due: a preferred node whose heartbeat flaps doesn't start its bound again. */
  handbackFrom: number;
  handbackDueAt: number | null;
  /** Card P3b: since when this node has been signed out of this site profile (null: it is not), when it last looked for a peer to give it to, and when it gave it up. */
  signedOutSince: number | null;
  releaseCheckedAt: number;
  gaveUpAt: number | null;
  /** Card AW1: when this node last took the hold (its write), 0 before; a peer's heartbeat written before it says nothing of what this node holds now. */
  tookAt: number;
  /** Card TS1 (second round): the node whose document this node's last take took over from; null where it took its own again, or there was none. */
  tookFrom: string | null;
  /** For the status route: writes that landed, holds taken, and the document's field names as last read or written. */
  writes: number;
  takeovers: number;
  keys: string[];
  /** Card P1d: this identity's own writes, one after another (a renewal, a write asked for by a caller and a release never cross). */
  chain: Promise<unknown>;
  /** Card HR1: the last take's write did not say it was done (no answer, or a precondition that failed): the document is read at the next tick, not in 30 s. */
  unsure: boolean;
  /** Card HR1: whose document that write was to take over: if it landed after all, the takeover's wait is still owed. */
  taking: HoldDocument | null;
  /** Card P1d: counts the releases, so that a write already out when one is asked for does not take the hold back as it lands. */
  releases: number;
}

/** A per-node heartbeat written within the last 120 s. */
function beating(heartbeat: Record<string, unknown> | null, now: number): boolean {
  const seen = Date.parse(String(heartbeat?.["lastSeen"] ?? ""));
  return heartbeat !== null && Number.isFinite(seen) && now - seen <= PREFERRED_STALE_MS;
}

/** A heartbeat's `lastSeen`, on its writer's clock; null when it says none. */
function lastSeenOf(heartbeat: Record<string, unknown> | null): number | null {
  const seen = Date.parse(String(heartbeat?.["lastSeen"] ?? ""));
  return Number.isFinite(seen) ? seen : null;
}

/**
 * Card RL1 (contract §11.5): when the document's holder released it, on that node's own clock; null when its last write was no release. A release says
 * `holdUntil` = now, a restart's now + 30 s, while `updatedAt` is the server's time: half the grace or more ahead of it reads as a restart's.
 */
export function releasedAt(doc: HoldDocument): number | null {
  if (doc.updatedAt === null) return null;
  const ahead = doc.holdUntil - doc.updatedAt;
  if (ahead > RELEASED_WITHIN_MS) return null;
  return ahead >= RESTART_GRACE_MS / 2 ? doc.holdUntil - RESTART_GRACE_MS : doc.holdUntil;
}

/** Card P3: the identities a heartbeat says its node is signed out of; null when it does not say. */
function signedOutList(heartbeat: Record<string, unknown> | null): unknown[] | null {
  const list = heartbeat?.["signedOut"];
  return Array.isArray(list) ? list : null;
}

/**
 * Card TM1: whether a heartbeat's node can be asked to hold `identity` at all: not where it lists what it governs (card JX1) and this is not in it. An older build
 * lists nothing and counts as before.
 */
function mayGovern(heartbeat: Record<string, unknown> | null, identity: string): boolean {
  const list = heartbeat?.["governs"];
  return !Array.isArray(list) || list.includes(identity);
}

/** Card P3b: whether a heartbeat says its node is signed in to `identity`: named in `signedIn` and not in `signedOut`. Saying nothing is not saying so. */
function saysSignedIn(heartbeat: Record<string, unknown> | null, identity: string): boolean {
  const list = heartbeat?.["signedIn"];
  const out = signedOutList(heartbeat);
  return Array.isArray(list) && list.includes(identity) && out !== null && !out.includes(identity);
}

/** Card P3: a heartbeat that has a `signedOut` list (not an older build's) and does not name `identity` in it. */
function saysNotSignedOut(heartbeat: Record<string, unknown> | null, identity: string): boolean {
  const out = signedOutList(heartbeat);
  return out !== null && !out.includes(identity);
}

const fresh = (): Slot => ({ heldUntil: 0, version: null, usableFrom: 0, lastWriteAt: 0, lastStateAt: 0, lastHash: "", lastReadAt: 0, doc: null, read: false, urgent: false, lostSaid: true, errorSaidAt: 0, failing: false, soloSaid: false, seenOther: false, unreachableSince: null, preferredAlive: null, preferredCheckedAt: 0, preferredFreshSince: null, preferredFirstBeat: null, preferredBeatsFor: 0, preferredSignedOut: false, preferredSignedInSince: null, preferredCheckedSince: null, uncheckedSaid: false, preferredStoppedAt: null, releaseAnswered: null, elsewhereSince: null, elsewhereLooked: false, handingOverSince: null, handbackFrom: 0, handbackDueAt: null, signedOutSince: null, releaseCheckedAt: 0, gaveUpAt: null, writes: 0, takeovers: 0, keys: [], chain: Promise.resolve(), unsure: false, taking: null, releases: 0, tookAt: 0, tookFrom: null });

export interface IdentityStatus {
  /** Held, or going on alone: what the use of the identity is gated on, before the takeover wait. */
  held: boolean;
  usable: boolean;
  /** This node has the hold document's hold itself (not merely going on alone). */
  holdsDocument: boolean;
  /** No peer lists this identity and no read of its document has named another node since start (R1d): an outage does not stop its use here. */
  solo: boolean;
  seenOther: boolean;
  /** The nodes that may hold this identity besides this one. */
  peers: string[];
  /** A solo identity in use while the hold document is out of reach (R1b). */
  goingOnAlone: boolean;
  /** Card R1g: the node `holds.prefer` names for it (null when none), and, where that is another node, whether its heartbeat was fresh at the last look (null: unknown). */
  prefer: string | null;
  preferredAlive: boolean | null;
  holder: string | null;
  holdUntil: string | null;
  updatedAt: string | null;
  lastWriteAt: string | null;
  writes: number;
  takeovers: number;
  keys: string[];
  /** Card H2: the stops this node knows on the identity (what it would write as the document's `pauses`): key, end, reason and kind, never a wall's page. */
  pauses: Record<string, { until: string | null; reason: string; kind: string | null }>;
  usableFrom: string | null;
  lastReadAt: string | null;
  lastReadAgeMs: number | null;
}

export interface HoldsStatus {
  enabled: true;
  node: string;
  solo: boolean;
  seenOther: boolean;
  peers: string[];
  identities: Record<string, IdentityStatus>;
}

export class Holds {
  readonly #deps: HoldsDeps;
  readonly #slots = new Map<string, Slot>();
  #timer: ReturnType<typeof setInterval> | null = null;
  /** Card R1i: who is told when an identity becomes usable here, and which identities were usable at the last tick. */
  #usableListeners = new Set<() => void>();
  #usableSeen = new Set<string>();
  /** Card HR1: the identities a pass has in hand (waiting for a place, or being looked after): no other pass begins them. */
  readonly #inHand = new Map<string, Promise<void>>();
  /** Card ST1: `releaseAll` has begun: nothing is taken or renewed any more. */
  #stopping = false;
  readonly #waiting: Array<() => Promise<void>> = [];
  #running = 0;

  constructor(deps: HoldsDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #slot(identity: string): Slot {
    let slot = this.#slots.get(identity);
    if (!slot) this.#slots.set(identity, (slot = fresh()));
    return slot;
  }

  get node(): string {
    return this.#deps.node;
  }

  /**
   * Card J1e: the hold document names this node as holder, past a takeover's wait: what bloomwinnow's rules check of a write that rides on the hold
   * (a job's control state). Unlike `usable`, never true because the node is solo and has not read the document yet (R1b's "going on"), when the
   * document has no holder and the rule would refuse the write.
   */
  holdsDocument(identity: string, now: number = this.#now()): boolean {
    const slot = this.#slots.get(identity);
    return slot !== undefined && slot.heldUntil - CLOCK_MARGIN_MS > now && now >= slot.usableFrom;
  }

  /** Whether `identity` is one this node governs by hold at all (`holds.identities`). */
  governs(identity: string): boolean {
    return this.#deps.identities().includes(identity);
  }

  /** The hold is ours and not about to run out (a margin before `holdUntil`, so two clocks cannot both think they hold it). */
  held(identity: string, now: number = this.#now()): boolean {
    const slot = this.#slots.get(identity);
    return (slot !== undefined && slot.heldUntil - CLOCK_MARGIN_MS > now) || this.#soloGoingOn(identity);
  }

  /** Card RA1b: when this node took the hold it holds now (ms), or null where it does not hold it (or holds it only alone, with no take of its own). A break in the hold and a retake is a new time. */
  heldSince(identity: string, now: number = this.#now()): number | null {
    const slot = this.#slots.get(identity);
    return slot !== undefined && slot.tookAt > 0 && slot.heldUntil - CLOCK_MARGIN_MS > now ? slot.tookAt : null;
  }

  /**
   * Card TS1 (second round): who held `identity` before this node's last take of it (the document it took over named them); null where it took its own again or found none.
   * Kept in memory only, and a new take replaces it: a lapse of the hold or a restart forgets it, and the guess is then not made (the day's ordinary run reads what it must). Accepted (25 December,
   * the manager): keeping it takes two faults at once, and a kept name could be wrong once this node has written the state itself.
   */
  tookFrom(identity: string): string | null {
    return this.#slots.get(identity)?.tookFrom ?? null;
  }

  /** Held, and past a takeover's wait: the only state in which the identity is used. */
  usable(identity: string, now: number = this.#now()): boolean {
    const slot = this.#slots.get(identity);
    if (slot !== undefined && slot.heldUntil - CLOCK_MARGIN_MS > now) return now >= slot.usableFrom || this.#soloGoingOn(identity);
    return this.#soloGoingOn(identity);
  }

  /**
   * Whether this node has no one to hand `identity` to: no peer lists it (`holds.peers`), and no read of its document since start named another
   * node (card R1d: per identity). With no identity: whether that is so of every identity this node governs.
   */
  solo(identity?: string): boolean {
    if (identity === undefined) return this.#deps.identities().every((id) => this.solo(id));
    return !(this.#slots.get(identity)?.seenOther ?? false) && peersFor(this.#deps.peers(), identity, this.#deps.node).length === 0;
  }

  /** Whether any governed identity's document has named another node as holder since start. */
  seenOther(): boolean {
    return this.#deps.identities().some((id) => this.#slots.get(id)?.seenOther === true);
  }

  /**
   * R1b: a solo node whose hold document is out of reach (the document has not been read yet, the last tick on the identity failed, or the bridge is not paired) uses the identity
   * as it did before holds. Only the document's being unreachable does it: a node that simply does not hold it, and read the document, is not here.
   */
  #soloGoingOn(identity: string): boolean {
    if (!this.governs(identity) || !this.solo(identity)) return false;
    if (this.#deps.ready && !this.#deps.ready()) return true;
    const slot = this.#slots.get(identity);
    return slot === undefined || !slot.read || slot.failing;
  }

  /** Once per identity and outage: the line and the event the card names. */
  #soloSay(identity: string): void {
    const slot = this.#slot(identity);
    if (!this.#soloGoingOn(identity)) return;
    const now = this.#now();
    slot.unreachableSince ??= now;
    // The use goes on at once (that is `#soloGoingOn`); only the saying waits, so a normal start, where the pairing resumes within seconds, is silent.
    if (slot.soloSaid || now - slot.unreachableSince < SOLO_GRACE_MS) return;
    slot.soloSaid = true;
    this.#deps.record({ level: "warn", type: "holds.solo", msg: `${identity}: holds: solo, the hold could not be renewed; going on alone` });
    this.#deps.log?.("holds: solo, the hold could not be renewed; going on alone", { identity });
  }

  /** When to ask again, for a refusal's words: null while usable. */
  blockedUntil(identity: string, now: number = this.#now()): number | null {
    if (this.usable(identity, now)) return null;
    const slot = this.#slots.get(identity);
    if (slot && this.held(identity, now)) return slot.usableFrom;
    const other = slot?.doc;
    return other && other.holdUntil > now ? other.holdUntil + CLOCK_MARGIN_MS : now + 30_000;
  }

  /**
   * Whether a keep-alive visit on this identity is not to be made now. The holder visits as it always did. A standby may make its own configured
   * visits, so that the node that would take over is signed in, but not while the document shows an open pause and not before it has read the
   * document at all; each visit it makes is counted (the registry notes it) and published for the holder to add.
   */
  keepaliveBlocked(identity: string, now: number = this.#now()): boolean {
    if (!this.governs(identity) || this.held(identity, now)) return false;
    return !this.known(identity) || this.pauseOpen(identity, now) !== null;
  }

  /** Card KB1: why a site profile cannot be visited to check its sign-in, in words, or null: as `keepaliveBlocked`, and not on counts that could not be read. */
  checkBlocked(identity: string, now: number = this.#now()): string | null {
    if (!this.governs(identity) || this.held(identity, now)) return null;
    if (!this.known(identity)) return "the hold document has not been read";
    if (this.#slots.get(identity)?.doc?.countsUnread) return "the holder's counts could not be read";
    const pause = this.pauseOpen(identity, now);
    return pause === null ? null : `a wall or pause is open on the node that holds it (${pause})`;
  }

  /**
   * Card RS1 (contract multi-node §14.1): whether a page job here may read a listing on an identity another living node holds, as a standby's visit on
   * the terms of a standby's own keep-alive. null: not this case (the identity is not governed, is held here, or no other node holds it by the
   * document as last read: a take-over's wait is the node's own and is not this). `visit`: it may, now. `wait`: not now, and why: the document's counts
   * could not be read, a pause is open (in the document, or here; the site's own `login` wall does not count: the listing is read signed out), or the
   * holder's last use is less than the identity's gap ago (`until`, the earliest moment). The hold is not touched.
   */
  standbyRead(identity: string, now: number = this.#now()): { kind: "visit"; holder: string } | { kind: "wait"; why: string; until: number | null } | null {
    if (!this.governs(identity) || this.held(identity, now) || !this.peerHolds(identity, now)) return null;
    const doc = this.#slots.get(identity)?.doc;
    if (!doc) return null;
    if (doc.countsUnread) return { kind: "wait", why: "the holder's counts could not be read", until: null };
    const own = this.#deps.state.siteProfile(identity);
    const open = openPause(doc, now, own);
    if (open !== null) return { kind: "wait", why: `a pause is open in the hold document (${open})`, until: null };
    for (const [key, pause] of Object.entries(this.#deps.state.snapshot(identity, now).pauses)) {
      if (own && pause.kind === "login") continue;
      if (pause.until === null || pause.until > now) return { kind: "wait", why: `a pause is open here (${key})`, until: null };
    }
    let last = -Infinity;
    for (const entry of Object.values(doc.counts)) for (const time of entry.hour) last = Math.max(last, time);
    const until = last + this.#deps.state.minGapMs(identity);
    if (until > now) return { kind: "wait", why: "the holder used the identity a moment ago", until };
    return { kind: "visit", holder: doc.holder };
  }

  /** Whether the node's own use of the identity (a probe, a granted session) is refused: anything but a hold past its takeover wait. */
  useBlocked(identity: string, now: number = this.#now()): boolean {
    return this.governs(identity) && !this.usable(identity, now);
  }

  /**
   * Card P1c: another node holds `identity` now, by the document as last read: its `holdUntil` is ahead and it names a node other than this one.
   * What a refused turn says as `retry: true` (send it once more; the holder takes it).
   */
  peerHolds(identity: string, now: number = this.#now()): boolean {
    const doc = this.#slots.get(identity)?.doc;
    return doc !== undefined && doc !== null && doc.holder !== "" && doc.holder !== this.#deps.node && doc.holdUntil > now;
  }

  /** Card ON1: the document of a hold that is another node's and still running, as last read; null where there is none (or it is this node's, or it has run out). */
  livingHolderDocument(identity: string, now: number = this.#now()): HoldDocument | null {
    const doc = this.#slots.get(identity)?.doc ?? null;
    return doc !== null && doc.holder !== "" && doc.holder !== this.#deps.node && doc.holdUntil > now ? doc : null;
  }

  /** The node that last held it, as last read, or null when unknown or absent. */
  holder(identity: string): string | null {
    return this.#slots.get(identity)?.doc?.holder ?? null;
  }

  /** The key of an open pause in the document as last read, or null; a standby makes no keep-alive visit while there is one. */
  pauseOpen(identity: string, now: number = this.#now()): string | null {
    return openPause(this.#slots.get(identity)?.doc ?? null, now, this.#deps.state.siteProfile(identity));
  }

  /** Card P3: the times under one count key of the document as last read or written (what another node's recipe attempts are known by here). */
  documentTimes(identity: string, countKey: string): number[] {
    return this.#slots.get(identity)?.doc?.counts[countKey]?.hour ?? [];
  }

  /**
   * Card GR1: whether what a seat's `drivable` rests on is settled for `identity`: it is not governed by hold, or nothing could hold it but this node (a solo node
   * goes on as before holds, read or not), or its document has been read and any take this node was making has landed (it names this node, or another, or none).
   * False between a restart and that first read: the node does not yet know whether it holds the seat, which is not the same as not holding it.
   */
  decided(identity: string): boolean {
    if (!this.governs(identity) || this.solo(identity)) return true;
    const slot = this.#slots.get(identity);
    return slot !== undefined && slot.read && !slot.unsure;
  }

  /** Whether the document has been read at least once (a standby that has never looked does not visit). */
  known(identity: string): boolean {
    return this.#slots.get(identity)?.read ?? false;
  }

  /** A challenge or a pause: the state is written at once, not at the next tick. */
  urgent(identity: string): void {
    const slot = this.#slots.get(identity);
    if (!slot || !this.held(identity)) return;
    slot.urgent = true;
    void this.tick();
  }

  start(): void {
    if (this.#timer) return;
    this.#stopping = false;
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref?.();
    void this.tick();
  }

  /** Stops ticking; the holds are released first by `releaseAll` where the stop is clean. */
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /**
   * A clean stop: every hold we have is written `holdUntil` = now, so the other node need not wait out the 115 s. Card R1g: a stop that is a
   * restart (`restart`) writes now + 30 s instead, so a standby waits and this node, back within it, takes its own name again.
   *
   * Card ST1: all of them at once, not in a row (24 took 2.5 s on the mini, and launchd gives a stop only so long), each by itself. `first`: what an identity
   * still has to have written before it is given up (a job's state), or null; it holds up no other. Answers the identities whose release was not written.
   * From here on this node takes and renews nothing: a pass under way would take a hold back as soon as it was released.
   */
  async releaseAll(options: { restart?: boolean; first?: (identity: string) => Promise<unknown> | null; released?: (identity: string) => void } = {}): Promise<string[]> {
    this.#stopping = true;
    const kept: string[] = [];
    await Promise.all(
      [...this.#slots.keys()].map(async (identity) => {
        // A take that is out as the stop begins is waited for: landed after this, it would be nobody's for 115 s.
        if (this.#slot(identity).heldUntil === 0) await this.#inHand.get(identity);
        await options.first?.(identity)?.catch(() => undefined);
        const written = await this.release(identity, options.restart ? "released for a restart" : "released", options.restart ? RESTART_GRACE_MS : 0).catch(() => false);
        if (written) options.released?.(identity);
        else kept.push(identity);
      }),
    );
    return kept.sort();
  }

  /** Card ST1: the governed identities this node holds, by its own clock (the ones a stop has to give up). */
  heldNow(): string[] {
    return [...this.#slots].filter(([, slot]) => slot.heldUntil !== 0).map(([identity]) => identity).sort();
  }

  /** Writes `holdUntil` = now (or now + `graceMs`; never a delete). Whatever the write's outcome, this node no longer uses the identity; false where it was not written. */
  async release(identity: string, why = "released", graceMs = 0, toPeer = false): Promise<boolean> {
    const slot = this.#slot(identity);
    if (slot.heldUntil === 0) return true;
    let written = false;
    const now = this.#now();
    const holdUntil = now + graceMs;
    // From this moment the hold is not used, and a write queued before it (a renewal, `writeNow`) finds that and writes nothing.
    slot.heldUntil = 0;
    slot.releases += 1;
    // Card P1d: the release's own write goes after the writes already out, in the same chain, on the version they leave.
    const run = slot.chain.then(async () => {
      const state = this.#deps.state.snapshot(identity, now);
      try {
        let wrote = await this.#deps.store.write(identity, { holder: this.#deps.node, holdUntil, ...state }, { version: slot.version });
        if (!wrote) {
          // Card HR1: a renewal whose answer never came landed after all: the release goes on the version it left, or the peer waits out the 115 s.
          const read = await this.#deps.store.read(identity);
          slot.version = read.version;
          if (read.doc?.holder === this.#deps.node) wrote = await this.#deps.store.write(identity, { holder: this.#deps.node, holdUntil, ...state }, { version: read.version });
        }
        // Refused on the version it was read at too: the document is another machine's by now, and nobody waits for this one.
        written = true;
        if (wrote) {
          slot.version = wrote.version;
          slot.writes += 1;
          slot.keys = wrote.keys;
          slot.doc = { holder: this.#deps.node, holdUntil, ...state, updatedAt: now };
        }
      } catch {
        // The hold runs out by itself within 115 s.
      }
    });
    slot.chain = run.catch(() => undefined);
    await run;
    this.#deps.record({ level: "info", ...(toPeer ? { type: "holds.released_signed_out" } : { type: "holds.released" }), msg: `${identity}: ${why}; this node no longer uses it` });
    return written;
  }

  /**
   * One pass over the governed identities, settled when those it began are done. Never throws. Card HR1: one still in hand from an earlier pass is left
   * to that pass, so a hanging call holds up neither the others nor the next pass, and an identity is never looked after twice at a time.
   */
  async tick(): Promise<void> {
    if (this.#deps.ready && !this.#deps.ready()) {
      for (const identity of this.#deps.identities()) this.#soloSay(identity);
      return;
    }
    const beats: Beats = new Map();
    await Promise.all(this.#deps.identities().filter((identity) => !this.#inHand.has(identity)).map((identity) => this.#inTurn(identity, beats)));
    this.#noteUsable();
    await this.#lookAtNames(this.#now(), beats).catch(() => undefined);
  }

  /** Card HR1: this identity's tick, when one of the `AT_ONCE` places is free. */
  #inTurn(identity: string, beats: Beats): Promise<void> {
    const run = new Promise<void>((done) => {
      this.#waiting.push(async () => {
        try {
          if (!this.#stopping) await this.#identityTick(identity, beats);
        } catch (error) {
          this.#failed(identity, error);
        } finally {
          this.#inHand.delete(identity);
          done();
        }
      });
    });
    this.#inHand.set(identity, run);
    this.#fill();
    return run;
  }

  #fill(): void {
    while (this.#running < AT_ONCE) {
      const next = this.#waiting.shift();
      if (!next) return;
      this.#running += 1;
      void next()
        .catch(() => undefined)
        .finally(() => {
          this.#running -= 1;
          this.#fill();
        });
    }
  }

  /** Card HR1: a peer's heartbeat, read once for the pass. Rejects as the read did: each caller says what a look that failed means to it. */
  #heartbeat(peer: string, beats: Beats): Promise<Record<string, unknown> | null> {
    const known = beats.get(peer);
    if (known && this.#now() - known.at < PEER_READ_SERVES_MS) return known.read;
    const read = this.#deps.store.heartbeat(peer);
    read.catch(() => undefined);
    beats.set(peer, { at: this.#now(), read });
    return read;
  }

  /** Card JX1: when each peer's list of governed names was last compared with this node's, and the difference already said. */
  readonly #namesChecked = new Map<string, number>();
  readonly #namesSaid = new Map<string, string>();
  /** Card TM1: per peer, the difference in `prefer` found, since when, and the one last said. */
  readonly #preferDiffers = new Map<string, { key: string; since: number }>();
  readonly #preferSaid = new Map<string, string>();

  /**
   * Card TM1: two nodes that say different things of where an identity lives, compared from the heartbeat's `prefer` over the identities both govern. Each would
   * leave it to another node, or both would keep it, and it moves for no reason anyone sees. Said once in plain words, and on the dashboard while it lasts.
   */
  #lookAtPrefer(peer: string, now: number, heartbeat: Record<string, unknown> | null, theirs: ReadonlySet<string>, both: readonly string[]): void {
    const said = heartbeat?.["prefer"];
    if (!said || typeof said !== "object" || Array.isArray(said)) {
      // A build from before this card (or one gone back to): nothing to compare, so no row stands either.
      this.#preferDiffers.delete(peer);
      this.#deps.notePrefer?.(peer, null);
      return;
    }
    const there = said as Record<string, unknown>;
    const here = this.#deps.prefer();
    const word = (node: unknown): string => (typeof node === "string" && /^[a-z0-9-]{1,24}$/.test(node) ? node : "no machine");
    const differs = both.filter((name) => theirs.has(name) && word(here[name]) !== word(there[name])).sort();
    if (differs.length === 0) {
      this.#preferDiffers.delete(peer);
      this.#preferSaid.delete(peer);
      this.#deps.notePrefer?.(peer, null);
      return;
    }
    const words = `This machine and ${peer} don't agree on which machine normally does what: ${differs.map((name) => `${name} (${word(here[name])} here, ${word(there[name])} on ${peer})`).join(", ")}. Until \`holds.prefer\` says the same in both configs, it may move back and forth, or no machine does it`;
    const found = this.#preferDiffers.get(peer);
    if (found?.key !== words) this.#preferDiffers.set(peer, { key: words, since: found?.since ?? now });
    if (now - (found?.since ?? now) < PREFER_SETTLES_MS) return;
    this.#deps.notePrefer?.(peer, words);
    if (this.#preferSaid.get(peer) === words) return;
    this.#preferSaid.set(peer, words);
    this.#deps.record({ level: "warn", type: "holds.prefer_differs", msg: words });
  }

  /** Card TH1b: what each peer's heartbeat last said it governs, and when this node read it (memory only; a peer that is silent now keeps its last list). */
  readonly #peerGoverns = new Map<string, { names: string[]; at: number }>();

  /** Card TH1b: each peer node (by `holds.peers`) with the names it last said it governs, or null where this node has never read a list from it. */
  peerGoverns(): { node: string; names: string[] | null; at: number | null }[] {
    return peerNodes(this.#deps.peers())
      .filter((peer) => peer !== this.#deps.node)
      .map((node) => ({ node, names: this.#peerGoverns.get(node)?.names ?? null, at: this.#peerGoverns.get(node)?.at ?? null }));
  }

  /**
   * Card JX1: a name this node governs that a living peer's config does not (or the reverse) makes one warning, `holds.names_differ`, with the names
   * (a job is an identity, `job-<name>`). Looked at once a minute per peer, from its heartbeat's `governs`; a peer that is not beating, or an older build
   * that does not say, says nothing. Names only; nothing is blocked: a job named on one node alone would run on both, and this is how it is noticed.
   */
  async #lookAtNames(now: number, beats: Beats): Promise<void> {
    const mine = this.#deps.identities();
    for (const peer of peerNodes(this.#deps.peers())) {
      if (peer === this.#deps.node || now - (this.#namesChecked.get(peer) ?? -Infinity) < NAMES_EVERY_MS) continue;
      let heartbeat: Record<string, unknown> | null;
      try {
        heartbeat = await this.#heartbeat(peer, beats);
      } catch {
        continue;
      }
      this.#namesChecked.set(peer, now);
      const list = heartbeat?.["governs"];
      // Card TH1b: the last list a beating peer gave, kept in memory (names only) for the owner's look at what only that node can run.
      if (beating(heartbeat, now) && Array.isArray(list)) this.#peerGoverns.set(peer, { names: list.filter((n): n is string => typeof n === "string").sort(), at: now });
      if (!beating(heartbeat, now) || !Array.isArray(list)) {
        // Card TM1: a machine that is asleep, or an older build, says nothing to compare; what was said of it is not said again when it is back unchanged.
        this.#preferDiffers.delete(peer);
        this.#deps.notePrefer?.(peer, null);
        continue;
      }
      const theirs = new Set(list.filter((n): n is string => typeof n === "string"));
      // Only names the two nodes share by `holds.peers` (the map form lists them per peer).
      const shared = (name: string) => peersFor(this.#deps.peers(), name, this.#deps.node).includes(peer);
      this.#lookAtPrefer(peer, now, heartbeat, theirs, mine.filter(shared));
      const here = mine.filter((name) => shared(name) && !theirs.has(name)).sort();
      const there = [...theirs].filter((name) => shared(name) && !mine.includes(name)).sort();
      // Both govern it and this node's map names it for nobody there: this node takes it for its own alone (`solo`) and goes on with it when the document is out of reach.
      const apart = mine.filter((name) => theirs.has(name) && !shared(name)).sort();
      const key = JSON.stringify([here, there, apart]);
      if (here.length === 0 && there.length === 0 && apart.length === 0) {
        this.#namesSaid.delete(peer);
        continue;
      }
      if (this.#namesSaid.get(peer) === key) continue;
      this.#namesSaid.set(peer, key);
      if (apart.length > 0) {
        this.#deps.record({ level: "warn", type: "holds.names_differ", msg: `${apart.join(", ")}: ${peer} may use it as well, and this node's \`holds.peers\` doesn't name it there, so without its connection both would go on with it; add it under ${peer} in \`holds.peers\`` });
      }
      if (here.length === 0 && there.length === 0) continue;
      this.#deps.record({
        level: "warn",
        type: "holds.names_differ",
        msg: `${this.#deps.node} governs ${here.length > 0 ? here.join(", ") : "nothing"} that ${peer}'s config does not name${there.length > 0 ? `; ${peer} governs ${there.join(", ")} that this node's does not` : ""}: a job named on one node alone runs on both, and an identity named on one alone is paced by each of them`,
      });
    }
  }

  /**
   * Card R1i: told (once per tick) when an identity this node governs has become usable since the last tick: a request the claim gate left for
   * want of it can be offered again. Returns the way to stop listening.
   */
  onUsable(listener: () => void): () => void {
    this.#usableListeners.add(listener);
    return () => void this.#usableListeners.delete(listener);
  }

  #noteUsable(): void {
    let became = false;
    for (const identity of this.#deps.identities()) {
      if (this.usable(identity)) {
        if (!this.#usableSeen.has(identity)) {
          this.#usableSeen.add(identity);
          became = true;
        }
      } else {
        this.#usableSeen.delete(identity);
      }
    }
    if (!became) return;
    for (const listener of this.#usableListeners) {
      try {
        listener();
      } catch {
        /* a listener's failure is not the tick's */
      }
    }
  }

  #failed(identity: string, error: unknown): void {
    const slot = this.#slot(identity);
    const now = this.#now();
    slot.failing = true;
    this.#soloSay(identity);
    if (now - slot.errorSaidAt < 10 * 60_000) return;
    slot.errorSaidAt = now;
    this.#deps.record({ level: "warn", type: "holds.error", msg: `${identity}: the hold document could not be read or written (${(error as Error).message}); ${this.held(identity) ? "the hold runs out by itself if this goes on" : "nothing is taken"}` });
  }

  async #identityTick(identity: string, beats: Beats): Promise<void> {
    const slot = this.#slot(identity);
    const now = this.#now();
    const preferred = this.#deps.prefer()[identity];

    if (slot.heldUntil !== 0 && now >= slot.heldUntil - CLOCK_MARGIN_MS && !slot.lostSaid) {
      slot.lostSaid = true;
      this.#deps.record({ level: "warn", type: "holds.lost", msg: `${identity}: the hold ran out with no renewal; this node starts nothing new on it, and leaves the queue's open requests for the next holder` });
    }

    if (!this.#deps.state.signedOut(identity)) {
      slot.signedOutSince = null;
      slot.gaveUpAt = null;
    } else {
      slot.signedOutSince ??= now;
    }

    if (preferred !== undefined && preferred !== this.#deps.node) return this.#preferredElsewhereTick(identity, slot, now, preferred, beats);
    slot.preferredAlive = null;
    slot.preferredFreshSince = null;
    slot.preferredFirstBeat = null;
    slot.preferredBeatsFor = 0;
    slot.preferredSignedOut = false;
    slot.preferredSignedInSince = null;
    slot.preferredCheckedSince = null;
    slot.preferredStoppedAt = null;

    if (slot.heldUntil !== 0 && slot.heldUntil - CLOCK_MARGIN_MS > now) return this.#holderTick(identity, slot, now, beats);
    return this.#standbyTick(identity, slot, now, beats);
  }

  /**
   * Card R1g: this identity prefers another node. While that node's heartbeat is fresh it lives there: this node does not take it, and if it holds
   * it, hands it back once that heartbeat has been fresh for 60 s. Once the heartbeat is older than 120 s, or absent, this node may take it as any
   * standby does. A look that failed changes nothing (neither takes nor hands back).
   *
   * Card P3: to a node that is signed in, a preferred node that is alive and says it is signed out is not there for this identity: a free hold is
   * taken, and it is handed back only once the preferred node has been fresh and signed in for 60 s.
   */
  async #preferredElsewhereTick(identity: string, slot: Slot, now: number, preferred: string, beats: Beats): Promise<void> {
    await this.#lookAtPreferred(identity, slot, preferred, now, beats);
    const signedIn = !this.#deps.state.signedOut(identity);
    const holding = slot.heldUntil !== 0 && slot.heldUntil - CLOCK_MARGIN_MS > now;
    if (holding) {
      // Card KB1: not while it lists the profile as not checked since it came back, unless neither node is better placed (signed out here, or a wall open here).
      const checked = !signedIn || slot.preferredCheckedSince !== null || openPause(this.#deps.state.snapshot(identity, now), now) !== null;
      if (checked) slot.uncheckedSaid = false;
      else if (slot.preferredAlive === true && !slot.uncheckedSaid) {
        slot.uncheckedSaid = true;
        this.#deps.record({ level: "info", type: "holds.handback_unchecked", msg: `${identity}: ${preferred} is back after a long absence and has not checked its sign-in yet; it stays here until it has` });
      }
      const since = !signedIn ? slot.preferredFreshSince : !checked || slot.preferredSignedInSince === null ? null : Math.max(slot.preferredSignedInSince, slot.preferredCheckedSince ?? 0);
      if (slot.preferredAlive === true && since !== null && now - since >= HANDBACK_AFTER_MS && slot.preferredBeatsFor >= HANDBACK_AFTER_MS) {
        if (this.#handbackWaits(identity, slot, now, preferred)) return this.#holderTick(identity, slot, now, beats);
        const waited = slot.handingOverSince === null ? null : Math.floor((this.#now() - slot.handingOverSince) / 60_000);
        slot.handingOverSince = null;
        slot.handbackDueAt = null;
        await this.release(identity, `${preferred} is back and has beaten for ${HANDBACK_AFTER_MS / 1000} s; handed back`);
        if (waited !== null) this.#deps.record({ level: "info", type: "holds.handback_given", msg: `${identity}: handed back to ${preferred} after waiting ${waited} minute(s) for the identity to be idle` });
        slot.preferredFreshSince = null;
        slot.preferredFirstBeat = null;
        slot.preferredBeatsFor = 0;
        slot.preferredSignedInSince = null;
        slot.preferredCheckedSince = null;
        if (!slot.read || now - slot.lastReadAt >= READ_EVERY_MS) await this.#read(identity, slot, now);
        return;
      }
      slot.handingOverSince = null;
      return this.#holderTick(identity, slot, now, beats);
    }
    if (slot.preferredAlive === false || (slot.preferredAlive === true && slot.preferredSignedOut && signedIn)) return this.#standbyTick(identity, slot, now, beats);
    // Fresh, or not known: look at the document as a standby does, and take nothing but what a stop released (card RL1).
    if (!slot.read || now - slot.lastReadAt >= READ_EVERY_MS) await this.#read(identity, slot, now);
    if (slot.preferredAlive === true && this.#releaseDue(slot, preferred, now) && (await this.#stoppedSince(identity, slot, preferred, now, beats))) {
      return this.#standbyTick(identity, slot, now, beats, true);
    }
  }

  /** Card RL1: this identity lives here, another node has held it since this one is back, and the hand-back should have come by now: one look, once. */
  #handbackLook(identity: string, slot: Slot, now: number): boolean {
    if (slot.elsewhereSince === null || slot.elsewhereLooked || now - slot.elsewhereSince < HANDBACK_LOOK_MS) return false;
    if (this.#deps.prefer()[identity] !== this.#deps.node) return false;
    slot.elsewhereLooked = true;
    return true;
  }

  /** Card RL1: the document as last read is the preferred node's own release, old enough, and nothing has said yet that the node lives. */
  #releaseDue(slot: Slot, preferred: string, now: number): boolean {
    const doc = slot.doc;
    if (doc === null || doc.holder !== preferred || doc.updatedAt === null || releasedAt(doc) === null) return false;
    if (slot.releaseAnswered !== null && slot.releaseAnswered === slot.version) return false;
    return now - doc.updatedAt >= RELEASE_TAKE_MS && doc.holdUntil + CLOCK_MARGIN_MS <= now;
  }

  /**
   * Card RL1 (contract §11.5): the preferred node released this identity as it stopped, and has not beaten since: the document and the heartbeat are read
   * again, and both must still say so. The two times compared are that node's own clock. From here on it counts as gone until it beats anew, so that the
   * way back is as long as ever (60 s of fresh beats). A look that fails changes nothing.
   */
  async #stoppedSince(identity: string, slot: Slot, preferred: string, now: number, beats: Beats): Promise<boolean> {
    await this.#read(identity, slot, now);
    if (!this.#releaseDue(slot, preferred, now)) return false;
    let heartbeat: Record<string, unknown> | null;
    try {
      heartbeat = await this.#heartbeat(preferred, beats);
    } catch {
      return false;
    }
    const released = releasedAt(slot.doc!)!;
    const seen = lastSeenOf(heartbeat);
    if (seen !== null && seen > released + LAST_BEAT_MS) {
      slot.releaseAnswered = slot.version;
      return false;
    }
    slot.preferredStoppedAt = released;
    slot.preferredAlive = false;
    slot.preferredFreshSince = null;
    slot.preferredFirstBeat = null;
    slot.preferredBeatsFor = 0;
    slot.preferredSignedOut = false;
    slot.preferredSignedInSince = null;
    slot.preferredCheckedSince = null;
    return true;
  }

  /**
   * Card R1j (contract §11.5): a hand-back that is due waits while the identity is in use here, and says so once; the queue's claim gate starts nothing
   * new on it meanwhile (`handingOver`). It is given after `HANDBACK_WAIT_MS` as before, unless a book is lent on the identity: then when that is closed.
   * True when it waits.
   */
  #handbackWaits(identity: string, slot: Slot, now: number, preferred: string): boolean {
    if (!this.#deps.state.inUse(identity, now)) return false;
    if (slot.handbackDueAt === null || now - slot.handbackDueAt >= HANDBACK_FLAP_MS) slot.handbackFrom = now;
    slot.handbackDueAt = now;
    if (slot.handingOverSince === null) {
      slot.handingOverSince = slot.handbackFrom;
      this.#deps.record({ level: "info", type: "holds.handback_waiting", msg: `${identity}: ${preferred} is back; the hand-back waits while the identity is in use here, and nothing new is started on it` });
    }
    const from = Math.max(slot.handingOverSince, this.#deps.handbackCountsFrom?.(identity) ?? 0);
    return now - from < (this.#deps.handbackCapMs?.(identity) ?? HANDBACK_WAIT_MS) || this.#deps.state.loanOpen?.(identity, now) === true;
  }

  /** Card R1j: a due hand-back is waiting for this identity to be idle: the queue's claim gate starts nothing new on it. */
  handingOver(identity: string, now: number = this.#now()): boolean {
    const slot = this.#slots.get(identity);
    return slot !== undefined && slot.handingOverSince !== null && slot.heldUntil - CLOCK_MARGIN_MS > now;
  }

  /** The preferred node's per-node heartbeat, looked at every 30 s: fresh when its `lastSeen` is within 120 s of now. */
  async #lookAtPreferred(identity: string, slot: Slot, preferred: string, now: number, beats: Beats): Promise<void> {
    if (slot.preferredAlive !== null && now - slot.preferredCheckedAt < READ_EVERY_MS) return;
    let heartbeat: Record<string, unknown> | null;
    try {
      heartbeat = await this.#heartbeat(preferred, beats);
    } catch {
      return;
    }
    slot.preferredCheckedAt = now;
    // Card RL1: a node taken for stopped is there again with its first beat after that, not by the last one before it, however fresh that still is.
    const seen = lastSeenOf(heartbeat);
    if (slot.preferredStoppedAt !== null && seen !== null && seen > slot.preferredStoppedAt + LAST_BEAT_MS) slot.preferredStoppedAt = null;
    // Card TM1: a node whose config does not name the identity never takes it, so waiting for it, or handing it back there, would leave it unheld.
    const alive = beating(heartbeat, now) && slot.preferredStoppedAt === null && mayGovern(heartbeat, identity);
    // Card TM1: a machine that woke for a moment beats once, and that one beat stays fresh for two minutes: the way back needs a second one, a minute after the first.
    slot.preferredFirstBeat = alive ? (slot.preferredFirstBeat ?? seen) : null;
    slot.preferredBeatsFor = alive && seen !== null && slot.preferredFirstBeat !== null ? seen - slot.preferredFirstBeat : 0;
    slot.preferredAlive = alive;
    slot.preferredFreshSince = alive ? (slot.preferredFreshSince ?? now) : null;
    slot.preferredSignedOut = alive && this.#deps.state.siteProfile(identity) && signedOutList(heartbeat)?.includes(identity) === true;
    slot.preferredSignedInSince = alive && !slot.preferredSignedOut ? (slot.preferredSignedInSince ?? now) : null;
    const unchecked = heartbeat?.["unchecked"];
    const listed = this.#deps.state.siteProfile(identity) && Array.isArray(unchecked) && unchecked.includes(identity);
    slot.preferredCheckedSince = alive && !listed ? (slot.preferredCheckedSince ?? now) : null;
  }

  /**
   * The first peer that may hold `identity`, is alive by its own heartbeat and says `what` of it; null when none does. A heartbeat that is stale or
   * cannot be read says nothing.
   */
  async #peerSaying(identity: string, now: number, beats: Beats, what: (heartbeat: Record<string, unknown> | null, identity: string) => boolean): Promise<string | null> {
    for (const peer of peersFor(this.#deps.peers(), identity, this.#deps.node)) {
      let heartbeat: Record<string, unknown> | null;
      try {
        heartbeat = await this.#heartbeat(peer, beats);
      } catch {
        continue;
      }
      if (beating(heartbeat, now) && mayGovern(heartbeat, identity) && what(heartbeat, identity)) return peer;
    }
    return null;
  }

  async #read(identity: string, slot: Slot, now: number): Promise<void> {
    const read = await this.#deps.store.read(identity);
    slot.doc = read.doc;
    slot.version = read.version;
    slot.lastReadAt = now;
    slot.read = true;
    slot.failing = false;
    slot.soloSaid = false;
    slot.unreachableSince = null;
    slot.keys = read.keys;
    if (read.doc && read.doc.holder !== this.#deps.node && read.doc.holdUntil > now) slot.elsewhereSince ??= now;
    else {
      slot.elsewhereSince = null;
      slot.elsewhereLooked = false;
    }
    if (read.doc && read.doc.holder !== this.#deps.node) {
      slot.seenOther = true;
      this.#deps.state.reconcile?.(identity, read.doc);
    }
  }

  /**
   * Card P3b (the manager's ruling): a holder signed out of a site profile for more than 5 minutes releases it to a signed-in peer that is alive, and
   * otherwise keeps it. Not while anything is on the profile, and only by the ordinary release, so the counts go with the document. Looked for at
   * most every 30 s. True when it released.
   */
  async #releaseSignedOut(identity: string, slot: Slot, now: number, beats: Beats): Promise<boolean> {
    if (slot.signedOutSince === null || now - slot.signedOutSince <= RELEASE_SIGNED_OUT_MS) return false;
    if (now - slot.releaseCheckedAt < READ_EVERY_MS || this.#deps.state.inUse(identity, now)) return false;
    slot.releaseCheckedAt = now;
    const peer = await this.#peerSaying(identity, now, beats, saysSignedIn);
    if (peer === null) return false;
    // Again, after the peer's heartbeat was read: a request or the owner may have come meanwhile, or the owner may have signed in.
    const at = this.#now();
    if (!this.#deps.state.signedOut(identity) || this.#deps.state.inUse(identity, at)) return false;
    const minutes = Math.floor((at - slot.signedOutSince) / 60_000);
    slot.gaveUpAt = at;
    await this.release(identity, `signed out here for ${minutes} minutes and ${peer} is signed in; released to it`, 0, true);
    return true;
  }

  async #holderTick(identity: string, slot: Slot, now: number, beats: Beats): Promise<void> {
    if (await this.#releaseSignedOut(identity, slot, now, beats)) return;
    const renewDue = now - slot.lastWriteAt >= RENEW_AFTER_MS;
    const state = this.#deps.state.snapshot(identity, now);
    const hash = JSON.stringify(state);
    const changed = hash !== slot.lastHash;
    // A change waits for the next renewal unless that is more than STATE_EVERY_MS away (then it is written, debounced to STATE_EVERY_MS), or it is
    // urgent (a wall, a breaker): about 1.5 writes a minute on an idle identity, which bloomwinnow's free allowance needs.
    const renewIn = RENEW_AFTER_MS - (now - slot.lastWriteAt);
    const stateDue = changed && (slot.urgent || (renewIn > STATE_EVERY_MS && now - slot.lastStateAt >= STATE_EVERY_MS));
    if (!renewDue && !stateDue) return;

    await this.#write(identity, slot, renewDue ? beats : null, renewDue ? null : state);
  }

  /**
   * Card P1d: write this node's hold document now, so what it must carry (an open run, a put-back owed to the owner's account) is there before the caller goes on
   * (§14.2a, the manager's ruling 3). True when it is written, or when there is nothing to write (the identity is not governed by hold, or this node
   * goes on without the document: solo). False when this node holds it and the write failed, or does not hold it.
   */
  async writeNow(identity: string, options: { spaced?: boolean } = {}): Promise<boolean> {
    if (!this.governs(identity)) return true;
    const slot = this.#slot(identity);
    let now = this.#now();
    if (!(slot.heldUntil !== 0 && slot.heldUntil - CLOCK_MARGIN_MS > now)) return this.#soloGoingOn(identity);
    // Card DT1 (contract §11: no two writes of one document less than WRITE_GAP_MS apart): a turn's start waits for what is left of the gap, at most that.
    if (options.spaced && now - slot.lastWriteAt < WRITE_GAP_MS) {
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(WRITE_GAP_MS, WRITE_GAP_MS - (now - slot.lastWriteAt))));
      now = this.#now();
      if (!(slot.heldUntil !== 0 && slot.heldUntil - CLOCK_MARGIN_MS > now)) return this.#soloGoingOn(identity);
    }
    try {
      const write = this.#write(identity, slot, null, null);
      if (!options.spaced) return await write;
      // Card DT1: a turn's start waits at most WRITE_WAIT_MS for the write itself; it then goes on (false: said as `seat.carry_failed`) and the write finishes on its own.
      write.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), WRITE_WAIT_MS);
      });
      try {
        return await Promise.race([write, late]);
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return false;
    }
  }

  /** The holder's write, in order with this identity's other writes; true when the document took it. */
  #write(identity: string, slot: Slot, renewal: Beats | null, known: HoldState | null): Promise<boolean> {
    const run = slot.chain.then(() => this.#writeOwn(identity, slot, renewal, known));
    slot.chain = run.catch(() => undefined);
    return run;
  }

  /** Card P1d: this node still holds the identity by its own clock: not released, not lost, not lapsed. */
  #stillHolds(slot: Slot): boolean {
    return slot.heldUntil !== 0 && slot.heldUntil - CLOCK_MARGIN_MS > this.#now();
  }

  async #writeOwn(identity: string, slot: Slot, renewal: Beats | null, known: HoldState | null, again = false): Promise<boolean> {
    // A write waits its turn in the chain, and what it waited behind (or the read of the peers it makes first) may have released the hold, lost it, or let it
    // lapse: asked after that and with nothing awaited before the write, so that a queued write never takes back what was just given up.
    if (renewal) await this.#mergePeers(identity, this.#now(), renewal);
    if (!this.#stillHolds(slot)) return false;
    const current = renewal || known === null ? this.#deps.state.snapshot(identity, this.#now()) : known;

    const at = this.#now();
    const holdUntil = at + HOLD_MS;
    const released = slot.releases;
    const wrote = await this.#deps.store.write(identity, { holder: this.#deps.node, holdUntil, ...current }, { version: slot.version });
    if (!wrote) {
      // Someone wrote between our read and our write: look again before deciding anything.
      await this.#read(identity, slot, at);
      if (slot.doc && slot.doc.holder !== this.#deps.node && slot.doc.holdUntil > at) this.#lose(identity, slot, slot.doc.holder);
      // Card HR1: this node's own name, at a version it did not know: an earlier write of ours landed though its answer never came. No conflict: once more, on it.
      if (!again && slot.doc?.holder === this.#deps.node && slot.releases === released) return this.#writeOwn(identity, slot, null, null, true);
      return false;
    }
    slot.version = wrote.version;
    slot.failing = false;
    slot.soloSaid = false;
    slot.unreachableSince = null;
    slot.writes += 1;
    slot.keys = wrote.keys;
    // A release asked for while this write was out: the document is as it left it, and the release's write follows; the hold is not ours again.
    if (slot.releases !== released) return false;
    slot.heldUntil = holdUntil;
    slot.lastWriteAt = at;
    slot.lastStateAt = at;
    slot.lastHash = JSON.stringify(current);
    slot.urgent = false;
    slot.lostSaid = false;
    slot.doc = { holder: this.#deps.node, holdUntil, ...current, updatedAt: at };
    return true;
  }

  #lose(identity: string, slot: Slot, to: string): void {
    slot.heldUntil = 0;
    slot.lostSaid = true;
    this.#deps.record({ level: "warn", type: "holds.lost", msg: `${identity}: ${to} holds it now; this node starts nothing new on it, and leaves the queue's open requests for ${to}` });
  }

  async #standbyTick(identity: string, slot: Slot, now: number, beats: Beats, justRead = false): Promise<void> {
    // Card HR1: a hold of ours that ran out, or a take that did not say it was done, is looked at again at once, not 30 s after the last read.
    if (!justRead) {
      const last = slot.lastReadAt;
      const early = slot.read && slot.heldUntil === 0 && !slot.unsure && now - last < READ_EVERY_MS;
      if (early && !this.#handbackLook(identity, slot, now)) return;
      await this.#read(identity, slot, now);
      if (early) slot.lastReadAt = last; // Card RL1: the look out of turn is one more, and the next comes when it would have.
    }
    slot.heldUntil = 0;
    slot.unsure = false;
    const doc = slot.doc;
    const mine = doc?.holder === this.#deps.node;
    const takeable = doc === null || mine || doc.holdUntil + CLOCK_MARGIN_MS <= now;
    if (!takeable) return;
    // Card P1c (§14.2): a web seat is never taken by a node whose own Chrome is not signed in to its site; it says so in its heartbeat (`signedOut`).
    if (this.#deps.state.mayTake?.(identity) === false) return;
    // Card P3 (contract multi-node §14.1): a node signed out of a site profile leaves a free hold to a signed-in peer that is alive; with none it
    // takes it as any node does. A document naming this node is ours still, and a live hold is never taken.
    // Card P3b: a hold this node gave up signed out is not "ours still": it is left for a peer that says it is signed in, for two minutes at most.
    if (mine && slot.gaveUpAt !== null && now - slot.gaveUpAt < RELEASE_WAIT_MS) {
      if ((await this.#peerSaying(identity, now, beats, saysSignedIn)) !== null) return;
    }
    if (!mine && this.#deps.state.signedOut(identity) && (await this.#peerSaying(identity, now, beats, saysNotSignedOut)) !== null) return;

    // A document naming this node is ours still (a restart inside the 115 s, or a renewal that lapsed and nobody took): no seeding, no wait.
    // One naming another node is seeded first, and the identity is not used until `usableAfterTakeover` says so (card R1h).
    // Card HR1: ours only because a take of ours landed unanswered is a takeover still: its wait is owed (what it carries was seeded then).
    if (doc && !mine) {
      this.#deps.state.seed(identity, doc, now);
      slot.taking = doc;
    }
    const from = slot.taking;
    const state = this.#deps.state.snapshot(identity, now);
    const at = this.#now();
    const holdUntil = at + HOLD_MS;
    if (this.#stopping) return;
    slot.unsure = true;
    const wrote = await this.#deps.store.write(identity, { holder: this.#deps.node, holdUntil, ...state }, { version: slot.version });
    if (!wrote) return; // another node took it in the same moment, or our own last try landed: the next read says which.
    slot.unsure = false;
    slot.taking = null;
    slot.version = wrote.version;
    slot.failing = false;
    slot.soloSaid = false;
    slot.unreachableSince = null;
    slot.writes += 1;
    slot.keys = wrote.keys;
    slot.heldUntil = holdUntil;
    slot.lastWriteAt = at;
    slot.lastStateAt = at;
    slot.lastHash = JSON.stringify(state);
    slot.urgent = false;
    slot.lostSaid = false;
    slot.usableFrom = from ? usableAfterTakeover(identity, from, this.#deps.state.minGapMs(identity), at) : at;
    // Card P3b: a node that took a hold while signed out has 5 minutes from here before it gives it up (again).
    slot.gaveUpAt = null;
    slot.signedOutSince = slot.signedOutSince === null ? null : at;
    slot.doc = { holder: this.#deps.node, holdUntil, ...state, updatedAt: at };
    slot.takeovers += 1;
    slot.tookAt = at;
    slot.tookFrom = from && from.holder !== this.#deps.node ? from.holder : null;
    this.#deps.record({
      level: "info",
      type: "holds.taken",
      msg: `${identity}: this node holds it${from ? ` (from ${from.holder}; state seeded; unused for ${Math.round((slot.usableFrom - at) / 1000)} s)` : mine ? " again" : " (no earlier holder)"}`,
    });
  }

  /**
   * What the node knows of each governed identity's hold, for `GET /api/holds`: nothing secret and no uid. Times are ISO strings, from this node's
   * clock where they are its own (a write it made), and the document's where it read them. `updatedAt` after this node's own write is its request
   * time, not the server's (the document is not read again until the next read).
   */
  status(): HoldsStatus {
    const now = this.#now();
    const iso = (ms: number | null | undefined) => (ms === null || ms === undefined || ms <= 0 ? null : new Date(ms).toISOString());
    const identities: Record<string, IdentityStatus> = {};
    for (const identity of this.#deps.identities()) {
      const slot = this.#slots.get(identity);
      const doc = slot?.doc ?? null;
      identities[identity] = {
        held: this.held(identity, now),
        usable: this.usable(identity, now),
        holdsDocument: slot !== undefined && slot.heldUntil - CLOCK_MARGIN_MS > now,
        solo: this.solo(identity),
        seenOther: slot?.seenOther ?? false,
        peers: peersFor(this.#deps.peers(), identity, this.#deps.node),
        goingOnAlone: this.#soloGoingOn(identity),
        prefer: this.#deps.prefer()[identity] ?? null,
        preferredAlive: slot?.preferredAlive ?? null,
        holder: doc?.holder ?? null,
        holdUntil: iso(doc?.holdUntil),
        updatedAt: iso(doc?.updatedAt),
        lastWriteAt: iso(slot?.lastWriteAt),
        writes: slot?.writes ?? 0,
        takeovers: slot?.takeovers ?? 0,
        keys: slot?.keys ?? [],
        pauses: Object.fromEntries(Object.entries(this.#deps.state.snapshot(identity, now).pauses).map(([key, pause]) => [key, { until: iso(pause.until), reason: pause.reason, kind: pause.kind ?? null }])),
        usableFrom: iso(slot?.usableFrom),
        lastReadAt: slot && slot.read ? iso(slot.lastReadAt) : null,
        lastReadAgeMs: slot && slot.read ? Math.max(0, now - slot.lastReadAt) : null,
      };
    }
    return { enabled: true, node: this.#deps.node, solo: this.solo(), seenOther: this.seenOther(), peers: peerNodes(this.#deps.peers()), identities };
  }

  /**
   * Fields for this node's heartbeat (the per-node copy): the use it made of each governed identity it does not hold (`standbyUse`, by count key,
   * the last 24 h) and the stops it knows there (`standbyPauses`), so the holder counts the one and shares the other. Empty when there is none.
   * Card P3: `signedOut` lists the governed site profiles this node is signed out of, held or not; always there, so its absence means an older build.
   * Card P3b: `signedIn` lists those it has seen work; only where a governed identity is a site profile.
   * Card KB1: `unchecked` lists those it has not visited since it came back from a long absence; left out when there is none.
   */
  heartbeatFields(): Record<string, unknown> {
    const now = this.#now();
    const standbyUse: Record<string, Record<string, number[]>> = {};
    const standbyPauses: Record<string, HoldState["pauses"]> = {};
    const signedOut = this.#deps.identities().filter((identity) => this.#deps.state.signedOut(identity));
    for (const identity of this.#deps.identities()) {
      if (this.held(identity, now)) continue;
      const use = this.#deps.state.standbyUse(identity, now);
      if (Object.keys(use).length > 0) standbyUse[identity] = use;
      const pauses = this.#deps.state.snapshot(identity, now).pauses;
      if (Object.keys(pauses).length > 0) standbyPauses[identity] = pauses;
    }
    const sites = this.#deps.identities().filter((identity) => this.#deps.state.siteProfile(identity));
    // Card JX1: the names this node governs (identities and `job-*`, names only), so a peer can see where its own list differs.
    const governs = [...this.#deps.identities()].sort();
    const unchecked = this.#deps.unchecked?.() ?? [];
    // Card TM1: and where each of them lives by this node's config, so that two configs that disagree are noticed.
    const where = this.#deps.prefer();
    const prefer = Object.fromEntries(governs.flatMap((identity) => (where[identity] === undefined ? [] : [[identity, where[identity]]])));
    return { standbyUse, standbyPauses, signedOut, governs, prefer, ...(unchecked.length > 0 ? { unchecked } : {}), ...(sites.length > 0 ? { signedIn: sites.filter((identity) => this.#deps.state.signedIn(identity, now)) } : {}) };
  }

  /**
   * Card CW1 (the second reading): whether a heartbeat can speak of the identity at all: a `governs` list that does not name it means that node no longer governs it (taken out of
   * its config), and what it lists of it, nothing, is then no word that a wall is gone. A heartbeat without the list (an older build's) is as before.
   */
  #governs(heartbeat: Record<string, unknown> | null, identity: string): boolean {
    const governs = heartbeat?.["governs"];
    return !Array.isArray(governs) || governs.includes(identity);
  }

  /**
   * Card CW1: what `node`'s own heartbeat says of the identity, where it can speak of it (fresh, with the `standbyPauses` field, written after this node took the
   * hold plus the clock margin): when it was written and what it lists open. Else null: its silence is no word.
   */
  async #originWord(node: string, identity: string, now: number, beats: Beats): Promise<{ at: number; listed: HoldState["pauses"] } | null> {
    let heartbeat: Record<string, unknown> | null;
    try {
      heartbeat = await this.#heartbeat(node, beats);
    } catch {
      return null;
    }
    const seen = Date.parse(String(heartbeat?.["lastSeen"] ?? ""));
    const field = heartbeat?.["standbyPauses"];
    if (!(beating(heartbeat, now) && typeof field === "object" && field !== null && !Array.isArray(field) && seen >= this.#slot(identity).tookAt + CLOCK_MARGIN_MS && this.#governs(heartbeat, identity))) return null;
    return { at: seen, listed: ((field as Record<string, HoldState["pauses"]>)[identity] ?? {}) };
  }

  /** The use a standby published, read from each peer's heartbeat at a renewal, deduplicated by time when added. */
  async #mergePeers(identity: string, now: number, beats: Beats): Promise<void> {
    for (const peer of peersFor(this.#deps.peers(), identity, this.#deps.node)) {
      let heartbeat: Record<string, unknown> | null;
      try {
        heartbeat = await this.#heartbeat(peer, beats);
      } catch {
        continue;
      }
      const use = (heartbeat?.["standbyUse"] as Record<string, Record<string, number[]>> | undefined)?.[identity];
      const pauses = (heartbeat?.["standbyPauses"] as Record<string, HoldState["pauses"]> | undefined)?.[identity];
      // Card WL1: a peer that is not beating is read for its counts (dated facts that expire by their own windows) and not for its pauses: a wall it listed
      // is not taken in anew from a node that may be long gone, which brought back a wall closed here at the next renewal.
      if (use || pauses) {
        // Card CW1: the word of each node that a listed pause names as the one that met the wall, where it can speak of this identity (as below).
        const words = new Map<string, { at: number; listed: HoldState["pauses"] } | null>();
        for (const pause of Object.values(beating(heartbeat, now) ? (pauses ?? {}) : {})) {
          const met = pause.metOn;
          if (met === undefined || met === peer || met === this.#deps.node || words.has(met)) continue;
          words.set(met, await this.#originWord(met, identity, now, beats));
        }
        this.#deps.state.mergeStandby(identity, use ?? {}, beating(heartbeat, now) ? (pauses ?? {}) : {}, now, peer, (node) => words.get(node) ?? null);
      }
      // Card AW1: what a heartbeat leaves out is "none" only when it can speak of this identity: fresh, written after this node took the hold (plus the
      // clock margin: before that the peer may still have held it, and a holder's heartbeat leaves its own identities out), and with the `standbyPauses`
      // field itself (an older build has none and says nothing). Then a wall this node copied from that peer, which it does not list, is gone there.
      const seen = Date.parse(String(heartbeat?.["lastSeen"] ?? ""));
      const field = heartbeat?.["standbyPauses"];
      const speaks = beating(heartbeat, now) && typeof field === "object" && field !== null && !Array.isArray(field) && seen >= this.#slot(identity).tookAt + CLOCK_MARGIN_MS && this.#governs(heartbeat, identity);
      if (speaks) this.#deps.state.clearedOnOrigin?.(identity, peer, pauses ?? {}, seen, "heartbeat");
    }
  }
}
