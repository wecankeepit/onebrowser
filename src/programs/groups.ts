/**
 * Card G2 (contract proposals/multi-node.md section 13.2, 13.4): a placement group's rows on bloomwinnow's Firestore, so two nodes placing
 * seats of one council turn see each other's rows and never place one vendor or plan twice.
 *
 * One document per group: `users/{uid}/bridge/v1/groups/{turnId}`, `rows` a map by key, each `{requestId, vendor, plan, node, placedAt, releasedAt?}`,
 * `last` (the key a write adds or changes), `expireAt` (the TTL: at most now + 25 h, never moved earlier) and `updatedAt` (the server's time).
 * A node adds one row per write, only ever sets `releasedAt` on a row, never removes one, and the document holds at most 64 rows.
 *
 * The "transaction" is the holds' compare-and-set (card R1): the document is read with its update time, the conflict is decided on those rows,
 * and the write carries that update time (or "does not exist") as its precondition, so a second node's write in between makes this one fail
 * and it reads again. A row's absence is never read as expiry: `placedAt` against the 24 hour window decides, since a TTL deletion lags.
 *
 * A key is the request's id; a request placed a second time in the group (it fell over after a release, or was taken again after a node was
 * lost) takes the next free `<id>~2`, `<id>~3`, because a stored row is never rewritten. What is kept is ids and names, never text.
 */
import type { FirestoreDocument } from "../seats/bridge/firestore.ts";

/** How long a placement holds its vendor and plan (the same figure as the local table's: 24 h). */
export const GROUP_WINDOW_MS = 24 * 3_600_000;
/** The most rows one group's document may hold (bloomwinnow's rule). */
export const GROUP_MAX_ROWS = 64;
/** The most tries of one read-decide-write when another node's write keeps landing first. */
export const GROUP_TRIES = 5;

/** What the group store needs of the bridge's client: `BridgeFirestore` has both. */
export interface GroupsFirestore {
  get(path: string): Promise<FirestoreDocument | null>;
  commit(
    path: string,
    data: Record<string, unknown>,
    options?: { mask?: readonly string[]; updateTime?: string; exists?: boolean; serverTimestamps?: readonly string[] },
  ): Promise<{ updateTime: string } | null>;
}

export interface GroupRow {
  /** The row's key in the map (its own `requestId` field). */
  key: string;
  vendor: string | null;
  plan: string;
  node: string;
  placedAt: number;
  releasedAt: number | null;
}

/** A group's document as read: its rows, the update time to write against (null when the document does not exist) and its TTL. */
export interface GroupSnapshot {
  rows: Record<string, GroupRow>;
  version: string | null;
  expireAt: number | null;
}

/** The shared store cannot be used: not paired, unreachable, kept changing, or full. Nothing is decided from local rows alone. */
export class GroupsUnreachable extends Error {
  constructor(why: string) {
    super(why);
    this.name = "GroupsUnreachable";
  }
}

/** A key as the document keeps it: the request's id, with anything a field path cannot carry made `_`. */
export function groupKey(requestId: string): string {
  const key = requestId.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 100);
  return key === "" ? "_" : key;
}

/** The request a key belongs to: `<id>~2` is a later placement of `<id>`. */
export const baseOf = (key: string): string => key.replace(/~\d+$/, "");

/**
 * Whether another request's row in the group, unreleased and within the window, holds this vendor (where it is known) or this plan: the local
 * table's `placementConflict`, over the document's rows. The request's own rows never conflict.
 */
export function conflictIn(rows: Readonly<Record<string, GroupRow>>, base: string, vendor: string | null, plan: string, sinceMs: number): boolean {
  return Object.values(rows).some((row) => baseOf(row.key) !== base && row.releasedAt === null && row.placedAt >= sinceMs && ((vendor !== null && row.vendor === vendor) || row.plan === plan));
}

const asMs = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

function readRows(data: Record<string, unknown>): Record<string, GroupRow> {
  const rows: Record<string, GroupRow> = {};
  const map = data["rows"];
  if (!map || typeof map !== "object" || Array.isArray(map)) return rows;
  for (const [key, raw] of Object.entries(map as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const placedAt = asMs(r["placedAt"]);
    if (placedAt === null || typeof r["plan"] !== "string") continue;
    rows[key] = { key, vendor: typeof r["vendor"] === "string" && r["vendor"] !== "" ? r["vendor"] : null, plan: r["plan"], node: typeof r["node"] === "string" ? r["node"] : "", placedAt, releasedAt: asMs(r["releasedAt"]) };
  }
  return rows;
}

const quote = (key: string): string => `\`${key}\``;

export interface SharedGroupsDeps {
  /** The bridge's pairing: its Firestore client and the owner's uid, or null where it is not paired. */
  session: () => { store: GroupsFirestore; owner: string } | null;
  /** This daemon's node name: every row it writes names it. */
  node: string;
  now?: () => number;
  /** The wait between two tries (tests make it nothing). */
  sleep?: (ms: number) => Promise<void>;
}

export class SharedGroups {
  readonly #deps: SharedGroupsDeps;

  constructor(deps: SharedGroupsDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #need(): { store: GroupsFirestore; owner: string } {
    const session = this.#deps.session();
    if (!session) throw new GroupsUnreachable("the bridge is not paired");
    return session;
  }

  #path(owner: string, group: string): string {
    return `users/${owner}/bridge/v1/groups/${group}`;
  }

  /** The group's document: one read. Throws `GroupsUnreachable` where it cannot be read. */
  async read(group: string): Promise<GroupSnapshot> {
    const { store, owner } = this.#need();
    let document: FirestoreDocument | null;
    try {
      document = await store.get(this.#path(owner, group));
    } catch (error) {
      throw new GroupsUnreachable(`the group's document could not be read (${(error as Error).message})`);
    }
    if (!document) return { rows: {}, version: null, expireAt: null };
    return { rows: readRows(document.data), version: document.updateTime, expireAt: asMs(document.data["expireAt"]) };
  }

  /**
   * Place a row, atomically with the check: on the snapshot given first (so a placement is one read and one write), and on a fresh read after
   * each write that another node's got ahead of. `ok: false` is a conflict found on the rows as they stand (the snapshot returned is those
   * rows); `ok: true` is the row written, its key and the new snapshot. Throws `GroupsUnreachable`.
   */
  async claim(group: string, snapshot: GroupSnapshot, row: { base: string; vendor: string | null; plan: string }): Promise<{ ok: true; key: string; snapshot: GroupSnapshot } | { ok: false; snapshot: GroupSnapshot }> {
    const { store, owner } = this.#need();
    const sleep = this.#deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    let current = snapshot;
    for (let attempt = 1; attempt <= GROUP_TRIES; attempt++) {
      if (attempt > 1) {
        await sleep(25 * attempt);
        current = await this.read(group);
      }
      const now = this.#now();
      if (conflictIn(current.rows, row.base, row.vendor, row.plan, now - GROUP_WINDOW_MS)) return { ok: false, snapshot: current };
      const taken = new Set(Object.keys(current.rows));
      let key = row.base;
      for (let n = 2; taken.has(key); n++) key = `${row.base}~${n}`;
      if (taken.size >= GROUP_MAX_ROWS) throw new GroupsUnreachable(`the group already holds ${GROUP_MAX_ROWS} rows`);
      const expireAt = Math.max(current.expireAt ?? 0, now + GROUP_WINDOW_MS);
      let done: { updateTime: string } | null;
      try {
        done = await store.commit(
          this.#path(owner, group),
          { rows: { [key]: { requestId: key, vendor: row.vendor, plan: row.plan, node: this.#deps.node, placedAt: new Date(now) } }, last: key, expireAt: new Date(expireAt) },
          { mask: [`rows.${quote(key)}`, "last", "expireAt"], ...(current.version === null ? { exists: false } : { updateTime: current.version }), serverTimestamps: ["updatedAt"] },
        );
      } catch (error) {
        throw new GroupsUnreachable(`the group's document could not be written (${(error as Error).message})`);
      }
      if (done) {
        const placed: GroupRow = { key, vendor: row.vendor, plan: row.plan, node: this.#deps.node, placedAt: now, releasedAt: null };
        return { ok: true, key, snapshot: { rows: { ...current.rows, [key]: placed }, version: done.updateTime, expireAt } };
      }
    }
    throw new GroupsUnreachable(`the group's document kept changing under ${GROUP_TRIES} tries`);
  }

  /**
   * Give a row up: `releasedAt` set, once, on the row; nothing else changes and nothing is removed. A row already released, or a document no
   * longer there, is a release already made. Throws `GroupsUnreachable`; the caller says so and leaves the row to age out by `placedAt`.
   */
  async release(group: string, snapshot: GroupSnapshot, key: string): Promise<GroupSnapshot> {
    const { store, owner } = this.#need();
    const sleep = this.#deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    let current = snapshot;
    for (let attempt = 1; attempt <= GROUP_TRIES; attempt++) {
      if (attempt > 1) {
        await sleep(25 * attempt);
        current = await this.read(group);
      }
      const row = current.rows[key];
      if (!row || row.releasedAt !== null || current.version === null) return current;
      const now = this.#now();
      let done: { updateTime: string } | null;
      try {
        done = await store.commit(this.#path(owner, group), { rows: { [key]: { releasedAt: new Date(now) } }, last: key, ...(current.expireAt !== null ? { expireAt: new Date(current.expireAt) } : {}) }, { mask: [`rows.${quote(key)}.releasedAt`, "last", ...(current.expireAt !== null ? ["expireAt"] : [])], updateTime: current.version, serverTimestamps: ["updatedAt"] });
      } catch (error) {
        throw new GroupsUnreachable(`the group's document could not be written (${(error as Error).message})`);
      }
      if (done) return { rows: { ...current.rows, [key]: { ...row, releasedAt: now } }, version: done.updateTime, expireAt: current.expireAt };
    }
    throw new GroupsUnreachable(`the group's document kept changing under ${GROUP_TRIES} tries`);
  }
}
