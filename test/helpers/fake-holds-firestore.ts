/**
 * A fake of the project's Firestore for the holds (card R1), enforcing what bloomwinnow's rule enforces on `users/{uid}/bridge/v1/holds/{identity}`
 * (contract multi-node §11.5, bloomwinnow's b04b565), so a test fails where the real rule would refuse:
 *   - the writer must be a paired node, and `holder` must be the writer's own node;
 *   - `holder`, `holdUntil` and `updatedAt` are on every write (in the document as it would stand); counts, pauses and breaker are maps; no other key;
 *   - an update is a renewal (the stored holder is the writer) or a takeover (the stored `holdUntil` is STRICTLY before the request's time);
 *   - `holdUntil` is a timestamp at most the request's time + 120 s (120 s allowed, 121 s refused), with no lower bound;
 *   - `updatedAt` is the server's time, set by the write;
 *   - delete is refused;
 *   - a read is allowed to any paired node.
 * And Firestore's own compare-and-set: `exists: false` and `updateTime` preconditions, answered null when they fail.
 */
import type { FirestoreDocument } from "../../src/seats/bridge/firestore.ts";
import type { HoldsFirestore } from "../../src/holds/store.ts";

export class RuleDenied extends Error {
  constructor(why: string) {
    super(`rule denied: ${why}`);
    this.name = "RuleDenied";
  }
}

const KEYS = new Set(["holder", "holdUntil", "counts", "pauses", "breaker", "updatedAt"]);
const HOLD_PATH = /^users\/[^/]+\/bridge\/v1\/holds\/([a-z0-9-]{1,32})$/;

interface Stored {
  data: Record<string, unknown>;
  updateTime: string;
}

/** What Firestore stores: a Date is a timestamp, read back as its ISO string (as the bridge's client reads it). */
function asStored(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(asStored);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, asStored(v)]));
  return value;
}

const isMap = (value: unknown): boolean => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

export class FakeFirestore {
  readonly docs = new Map<string, Stored>();
  #version = 0;
  /** Writes by node that are made to fail like an unreachable service (a test of a lost renewal). */
  readonly down = new Set<string>();
  readonly writes: Array<{ node: string; path: string; at: number }> = [];
  /** Reads that were answered, and every call made, answered or not (a retry through an outage shows in `attempts`). */
  readonly reads: Array<{ node: string; path: string; at: number }> = [];
  readonly attempts: Array<{ node: string; at: number }> = [];
  readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  #stamp(): string {
    this.#version += 1;
    return `v${String(this.#version).padStart(8, "0")}`;
  }

  /** Another node's heartbeat, written the way a node writes its own (any content). */
  setHeartbeat(uid: string, node: string, data: Record<string, unknown>): void {
    this.docs.set(`users/${uid}/bridge/v1/nodes/${node}/status/heartbeat`, { data, updateTime: this.#stamp() });
  }

  client(node: string, uid = "owner"): HoldsFirestore & { delete(path?: string): Promise<never> } {
    const self = this;
    return {
      async get(path: string): Promise<FirestoreDocument | null> {
        self.attempts.push({ node, at: self.now() });
        if (self.down.has(node)) throw new Error("unreachable");
        self.reads.push({ node, path, at: self.now() });
        const stored = self.docs.get(path);
        return stored ? { path, data: structuredClone(stored.data), updateTime: stored.updateTime } : null;
      },
      async commit(path, data, options = {}) {
        self.attempts.push({ node, at: self.now() });
        if (self.down.has(node)) throw new Error("unreachable");
        const at = self.now();
        const stored = self.docs.get(path);
        const precondition = options.updateTime !== undefined ? stored?.updateTime === options.updateTime : options.exists !== undefined ? (stored !== undefined) === options.exists : true;
        const resulting: Record<string, unknown> = { ...(stored && options.mask ? structuredClone(stored.data) : {}), ...(asStored(data) as Record<string, unknown>) };
        if (options.serverTimestamps?.includes("updatedAt")) resulting["updatedAt"] = new Date(at).toISOString();
        const hold = HOLD_PATH.exec(path);
        if (hold) {
          // Rules are checked before preconditions, as in Firestore.
          self.#rule(node, resulting, stored?.data, at);
        }
        if (!precondition) return null;
        const updateTime = self.#stamp();
        self.docs.set(path, { data: resulting, updateTime });
        self.writes.push({ node, path, at });
        return { updateTime };
      },
      async delete(_path?: string): Promise<never> {
        throw new RuleDenied("a hold is never deleted; it ends by expiry or release");
      },
    };
    void uid;
  }

  #rule(node: string, doc: Record<string, unknown>, before: Record<string, unknown> | undefined, at: number): void {
    for (const key of Object.keys(doc)) if (!KEYS.has(key)) throw new RuleDenied(`key ${key} is not a hold field`);
    for (const key of ["holder", "holdUntil", "updatedAt"]) if (doc[key] === undefined) throw new RuleDenied(`${key} is required on every write`);
    if (doc["holder"] !== node) throw new RuleDenied("holder must be the writer's own node");
    for (const key of ["counts", "pauses", "breaker"]) if (doc[key] !== undefined && !isMap(doc[key])) throw new RuleDenied(`${key} must be a map`);
    const until = typeof doc["holdUntil"] === "string" ? Date.parse(doc["holdUntil"]) : NaN;
    if (!Number.isFinite(until)) throw new RuleDenied("holdUntil must be a timestamp");
    if (until > at + 120_000) throw new RuleDenied("holdUntil is at most request time + 120 s");
    if (typeof doc["updatedAt"] !== "string" || Date.parse(doc["updatedAt"]) !== at) throw new RuleDenied("updatedAt must be the server timestamp");
    if (before !== undefined) {
      const renewal = before["holder"] === node;
      const storedUntil = typeof before["holdUntil"] === "string" ? Date.parse(before["holdUntil"]) : NaN;
      const takeover = Number.isFinite(storedUntil) && storedUntil < at;
      if (!renewal && !takeover) throw new RuleDenied("an update is a renewal (same holder) or a takeover (stored holdUntil strictly before request time)");
    }
  }
}
