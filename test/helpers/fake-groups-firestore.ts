/**
 * A fake of the project's Firestore for placement groups (card G2), enforcing what bloomwinnow's rule enforces on
 * `users/{uid}/bridge/v1/groups/{turnId}` (contract multi-node §13.4, rule redeployed 22 December 2026, main d96da02), so a test fails where the rule would refuse:
 *   - a precondition (`exists: false`, `updateTime`) that fails answers null BEFORE any rule runs;
 *   - `updatedAt` is a server-time transform, never a client value; `placedAt` and `releasedAt` are timestamps (a Date), never an ISO string;
 *   - a write adds or changes only the row `last` names, whose key is its own `requestId` and whose `node` is the writer;
 *   - a stored row only ever gains `releasedAt` (no field of it is rewritten, a vendor never changes), and no row is removed;
 *   - a vendor is null or a string of 1-40 characters; at most 64 rows; `expireAt` a timestamp at most 25 h after the write and never earlier than the stored one;
 *   - `placedAt` within 60 s of the server's time.
 * The update mask is applied as Firestore applies it: only the named field paths (backtick-quoted map keys) are carried from the request.
 */
import type { FirestoreDocument } from "../../src/seats/bridge/firestore.ts";
import type { GroupsFirestore } from "../../src/programs/groups.ts";

export class RuleDenied extends Error {
  constructor(why: string) {
    super(`rule denied: ${why}`);
    this.name = "RuleDenied";
  }
}

const GROUP_PATH = /^users\/[^/]+\/bridge\/v1\/groups\/([^/]+)$/;

interface Stored {
  data: Record<string, any>;
  updateTime: string;
}

/** A mask path's segments: `rows.`a~2`.releasedAt` is ["rows", "a~2", "releasedAt"]. */
function segments(path: string): string[] {
  const out: string[] = [];
  const re = /`([^`]*)`|([^.`]+)/g;
  for (let m = re.exec(path); m; m = re.exec(path)) out.push(m[1] ?? m[2]!);
  return out;
}

const isTimestamp = (v: unknown): v is Date => v instanceof Date;
const iso = (v: unknown): number => (typeof v === "string" ? Date.parse(v) : NaN);

export class FakeGroupsFirestore {
  readonly docs = new Map<string, Stored>();
  #version = 0;
  /** Nodes whose calls fail like an unreachable service. */
  readonly down = new Set<string>();
  /** Nodes whose writes (not reads) fail. */
  readonly writeDown = new Set<string>();
  /** Run once, just before the next commit is judged: another node's write landing first. */
  interfere: (() => void) | null = null;
  readonly reads: { node: string; path: string }[] = [];
  readonly writes: { node: string; path: string; mask: readonly string[] }[] = [];
  readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  #stamp(): string {
    this.#version += 1;
    return `v${String(this.#version).padStart(8, "0")}`;
  }

  /** The stored rows of a group (JSON, timestamps as ISO strings). */
  rows(group: string, uid = "owner"): Record<string, any> {
    return this.docs.get(`users/${uid}/bridge/v1/groups/${group}`)?.data["rows"] ?? {};
  }

  /** Put a document as another writer or an earlier day left it (no rule is applied). */
  seed(group: string, rows: Record<string, { vendor: string | null; plan: string; node: string; placedAt: number; releasedAt?: number }>, uid = "owner", expireAt?: number): void {
    const data: Record<string, any> = { rows: {}, last: Object.keys(rows).at(-1) ?? "", expireAt: new Date(expireAt ?? this.now() + 24 * 3_600_000).toISOString(), updatedAt: new Date(this.now()).toISOString() };
    for (const [key, r] of Object.entries(rows)) data["rows"][key] = { requestId: key, vendor: r.vendor, plan: r.plan, node: r.node, placedAt: new Date(r.placedAt).toISOString(), ...(r.releasedAt !== undefined ? { releasedAt: new Date(r.releasedAt).toISOString() } : {}) };
    this.docs.set(`users/${uid}/bridge/v1/groups/${group}`, { data, updateTime: this.#stamp() });
  }

  client(node: string): GroupsFirestore {
    const self = this;
    return {
      async get(path: string): Promise<FirestoreDocument | null> {
        if (self.down.has(node)) throw new Error("unreachable");
        self.reads.push({ node, path });
        const stored = self.docs.get(path);
        return stored ? { path, data: structuredClone(stored.data), updateTime: stored.updateTime } : null;
      },
      async commit(path, data, options = {}) {
        if (self.down.has(node) || self.writeDown.has(node)) throw new Error("unreachable");
        const run = self.interfere;
        self.interfere = null;
        run?.();
        const at = self.now();
        const stored = self.docs.get(path);
        const precondition = options.updateTime !== undefined ? stored?.updateTime === options.updateTime : options.exists !== undefined ? (stored !== undefined) === options.exists : true;
        if (!precondition) return null;
        if (!GROUP_PATH.test(path)) throw new RuleDenied("not a group path");
        const mask = options.mask;
        if (!mask) throw new RuleDenied("a write carries an update mask, so the other rows are carried unchanged");
        if (!options.serverTimestamps?.includes("updatedAt") || "updatedAt" in data) throw new RuleDenied("updatedAt is a server-time transform; a client time is refused");
        const resulting: Record<string, any> = stored ? structuredClone(stored.data) : { rows: {} };
        resulting["rows"] ??= {};
        let touchedRows = 0;
        let wholeRow = null as string | null;
        let releaseOnly = null as string | null;
        for (const path of mask) {
          const seg = segments(path);
          if (seg[0] === "rows") {
            if (seg.length === 2) {
              wholeRow = seg[1]!;
              touchedRows++;
              resulting["rows"][seg[1]!] = structuredClone((data["rows"] as Record<string, any> | undefined)?.[seg[1]!]);
            } else if (seg.length === 3 && seg[2] === "releasedAt") {
              releaseOnly = seg[1]!;
              touchedRows++;
              resulting["rows"][seg[1]!] = { ...(resulting["rows"][seg[1]!] ?? {}), releasedAt: (data["rows"] as Record<string, any> | undefined)?.[seg[1]!]?.releasedAt };
            } else throw new RuleDenied(`mask ${path} is not a row or a row's releasedAt`);
          } else if (seg.length === 1 && (seg[0] === "last" || seg[0] === "expireAt")) {
            resulting[seg[0]!] = data[seg[0]!];
          } else throw new RuleDenied(`mask ${path} is not a field a group has`);
        }
        if (touchedRows !== 1) throw new RuleDenied(`a write adds or changes only the one row \`last\` names (it touched ${touchedRows})`);
        const key = ((wholeRow ?? releaseOnly) as string | null)!;
        if (resulting["last"] !== key) throw new RuleDenied("`last` must name the row written");
        const before = stored?.data["rows"]?.[key];
        const row = resulting["rows"][key];
        if (wholeRow !== null) {
          if (before !== undefined) throw new RuleDenied("a stored row is never rewritten; it only gains releasedAt");
          if (row?.requestId !== key) throw new RuleDenied("a row's requestId is its key");
          if (row.node !== node) throw new RuleDenied("the row's node must be the writer");
          if (row.vendor !== null && !(typeof row.vendor === "string" && row.vendor.length >= 1 && row.vendor.length <= 40)) throw new RuleDenied("vendor is null or a string of 1-40 characters");
          if (typeof row.plan !== "string" || row.plan === "") throw new RuleDenied("plan is a string");
          if (!isTimestamp(row.placedAt)) throw new RuleDenied("placedAt is a timestamp; an ISO string is refused");
          if (Math.abs(row.placedAt.getTime() - at) > 60_000) throw new RuleDenied("placedAt is within 60 s of the write");
          if (row.releasedAt !== undefined) throw new RuleDenied("a new row carries no releasedAt");
        } else {
          if (before === undefined) throw new RuleDenied("a release is of a row that exists");
          if (before.releasedAt !== undefined) throw new RuleDenied("releasedAt is set once");
          if (!isTimestamp(row.releasedAt)) throw new RuleDenied("releasedAt is a timestamp; an ISO string is refused");
          if (Math.abs(row.releasedAt.getTime() - at) > 60_000) throw new RuleDenied("releasedAt is within 60 s of the write");
        }
        if (!(resulting["expireAt"] instanceof Date) && !(typeof resulting["expireAt"] === "string")) throw new RuleDenied("expireAt is a timestamp");
        const expire = resulting["expireAt"] instanceof Date ? resulting["expireAt"].getTime() : iso(resulting["expireAt"]);
        if (!(expire <= at + 25 * 3_600_000)) throw new RuleDenied("expireAt is at most 25 h after the write");
        const storedExpire = stored ? iso(stored.data["expireAt"]) : NaN;
        if (Number.isFinite(storedExpire) && expire < storedExpire) throw new RuleDenied("expireAt is never earlier than the stored value");
        if (Object.keys(resulting["rows"]).length > 64) throw new RuleDenied("at most 64 rows");
        // What is stored: every Date as its ISO string, and the server's time on updatedAt.
        const keep = JSON.parse(JSON.stringify(resulting));
        keep["updatedAt"] = new Date(at).toISOString();
        const updateTime = self.#stamp();
        self.docs.set(path, { data: keep, updateTime });
        self.writes.push({ node, path, mask });
        return { updateTime };
      },
    };
  }
}
