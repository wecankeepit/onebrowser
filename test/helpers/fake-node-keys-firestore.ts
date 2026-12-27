/**
 * Card NK1: the documents of `nodes/` and `nodeKeys/`, refusing what bloomwinnow's rule refuses (contract proposals/node-keys.md, "The live shape"),
 * so a test fails where the live rule would.
 */
import type { NodeKeysFirestore } from "../../src/node-keys/documents.ts";
import { BridgeError } from "../../src/seats/bridge/auth.ts";
import type { FirestoreDocument } from "../../src/seats/bridge/firestore.ts";

const BOX = /^users\/o\/bridge\/v1\/nodeKeys\/([a-z0-9-]+)\/boxes\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})~([A-Za-z0-9]{16,32})$/;
const STATUS = /^users\/o\/bridge\/v1\/nodes\/([a-z0-9-]+)\/status\/(key|heartbeat)$/;
const deny = (why: string): never => {
  throw Object.assign(new BridgeError("firestore", 403, "PERMISSION_DENIED"), { why });
};
const stored = (value: unknown): unknown =>
  value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.map(stored) : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stored(v)])) : value;

export class FakeNodeKeys {
  readonly docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  /** Everything ever written, to look for a value in. */
  readonly written: string[] = [];
  readonly now: () => number;
  /** Calls to make fail once each, by a piece of the path. */
  failNext: string | null = null;
  #version = 0;

  constructor(now: () => number) {
    this.now = now;
  }

  set(path: string, data: Record<string, unknown>): void {
    this.docs.set(path, { data: stored(data) as Record<string, unknown>, updateTime: `v${++this.#version}` });
    this.written.push(JSON.stringify(data));
  }
  boxes(node: string): { id: string; data: Record<string, unknown> }[] {
    const base = `users/o/bridge/v1/nodeKeys/${node}/boxes/`;
    return [...this.docs].filter(([path]) => path.startsWith(base)).map(([path, doc]) => ({ id: path.slice(base.length), data: doc.data }));
  }

  as(node: string): NodeKeysFirestore {
    const failing = (path: string): void => {
      if (this.failNext && path.includes(this.failNext)) {
        this.failNext = null;
        throw new BridgeError("firestore", "unreachable");
      }
    };
    return {
      get: async (path): Promise<FirestoreDocument | null> => {
        failing(path);
        if (!STATUS.test(path)) deny("a node reads one box only by its listing here");
        const doc = this.docs.get(path);
        return doc ? { path, ...structuredClone(doc) } : null;
      },
      since: async (parent, collection, field, from, limit): Promise<FirestoreDocument[]> => {
        if (collection !== "boxes" || field !== "expireAt") deny("not the listing the rule can prove");
        if (parent !== `users/o/bridge/v1/nodeKeys/${node}`) deny("another node's boxes");
        if (from.getTime() <= this.now()) deny("the bound must be ahead of the server's clock");
        return [...this.docs]
          .filter(([path, doc]) => path.startsWith(`${parent}/boxes/`) && Date.parse(String(doc.data["expireAt"])) >= from.getTime())
          .slice(0, limit)
          .map(([path, doc]) => ({ path, ...structuredClone(doc) }));
      },
      commit: async (path, data, options = {}) => {
        failing(path);
        const before = this.docs.get(path);
        if (options.exists === false && before) return null;
        if (options.updateTime !== undefined && before?.updateTime !== options.updateTime) return null;
        const times = Object.fromEntries((options.serverTimestamps ?? []).map((name) => [name, new Date(this.now())]));
        const status = STATUS.exec(path);
        if (status) {
          if (status[1] !== node) deny("another node's document");
          this.set(path, { ...data, ...times });
          return { updateTime: this.docs.get(path)!.updateTime };
        }
        const box = BOX.exec(path);
        if (!box) return deny("no such path");
        if (!before) {
          const next = { ...data, ...times } as Record<string, unknown>;
          if (Object.keys(next).sort().join() !== "box,expireAt,from,kid,nonce,sealedAt") deny("exactly six fields");
          if (next["from"] !== node || box[1] === node) deny("from is the writer, and not the reader");
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(next["kid"]))) deny("kid");
          if (Buffer.from(String(next["nonce"]), "base64").length !== 24) deny("nonce");
          const text = String(next["box"]);
          if (text.length < 24 || text.length > 32_768 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) deny("box");
          if (!options.serverTimestamps?.includes("sealedAt")) deny("sealedAt is the server's time");
          if ((next["expireAt"] as Date).getTime() > this.now() + 3_600_000) deny("expireAt at most an hour ahead");
          this.set(path, next);
        } else {
          if (box[1] !== node) deny("only the named node updates");
          if (before.data["box"] === "" || data["box"] !== "" || Object.keys(data).length !== 1 || options.serverTimestamps?.join() !== "takenAt" || options.mask?.join() !== "box") deny("the one update empties the box");
          this.set(path, { ...before.data, ...data, ...times });
        }
        return { updateTime: this.docs.get(path)!.updateTime };
      },
    };
  }
}
