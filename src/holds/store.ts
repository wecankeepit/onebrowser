/**
 * Card R1: the hold documents on bloomwinnow's Firestore, through the bridge's own client (contract multi-node §11.5).
 *
 * A "transaction" here is a compare-and-set: the document is read with its update time, a decision is made, and the write carries that update
 * time (or "does not exist") as its precondition, so a second node's write between the two makes this one fail, not overwrite. `updatedAt` is
 * the server's time, set by the write (`serverTimestamps`), which is what the rule requires.
 */
import type { FirestoreDocument } from "../seats/bridge/firestore.ts";
import { decodeHold, encodeHold, IDENTITY, type HoldDocument, type HoldState } from "./document.ts";

/** What the store needs of the bridge's client: `BridgeFirestore` has both. */
export interface HoldsFirestore {
  get(path: string, options?: { timeoutMs?: number }): Promise<FirestoreDocument | null>;
  commit(
    path: string,
    data: Record<string, unknown>,
    options?: { mask?: readonly string[]; updateTime?: string; exists?: boolean; serverTimestamps?: readonly string[]; timeoutMs?: number },
  ): Promise<{ updateTime: string } | null>;
}

/**
 * Card HR1: one call's time limit on the hold documents and the heartbeats read for them, not the bridge's 20 s: a renewal is a read and a write, and
 * has to be tried more than once inside the 75 s between a renewal that is due and the hold's end.
 */
export const HOLD_CALL_TIMEOUT_MS = 8_000;

export interface HoldRead {
  doc: HoldDocument | null;
  /** The document's own field names as stored (sorted), for the status route; empty when absent. */
  keys: string[];
  /** The update time to hand back as the precondition; null when the document is absent. */
  version: string | null;
}

export type HoldsSession = { store: HoldsFirestore; owner: string };

export class HoldsStore {
  readonly #session: () => HoldsSession | null;

  /** Card QM1: told of every heartbeat of another node that was read, with when the read began. */
  readonly #saw: ((node: string, document: Record<string, unknown> | null, at: number) => void) | undefined;

  constructor(session: () => HoldsSession | null, saw?: (node: string, document: Record<string, unknown> | null, at: number) => void) {
    this.#session = session;
    this.#saw = saw;
  }

  /** Whether the bridge is paired, so there is a document to read or write. */
  ready(): boolean {
    return this.#session() !== null;
  }

  #need(): HoldsSession {
    const session = this.#session();
    if (!session) throw new Error("the bridge is not paired");
    return session;
  }

  async read(identity: string): Promise<HoldRead> {
    if (!IDENTITY.test(identity)) throw new Error(`"${identity}" is not an identity`);
    const { store, owner } = this.#need();
    const document = await store.get(`users/${owner}/bridge/v1/holds/${identity}`, { timeoutMs: HOLD_CALL_TIMEOUT_MS });
    if (!document) return { doc: null, version: null, keys: [] };
    return { doc: decodeHold(document.data), version: document.updateTime, keys: Object.keys(document.data).sort() };
  }

  /**
   * One write. `version: null` writes a document that must not exist; otherwise the document must still be at `version`. `only` limits it to
   * those fields (a renewal sends `holder` and `holdUntil`). The new version, or null when another write got there first.
   */
  async write(identity: string, doc: { holder: string; holdUntil: number } & Partial<HoldState>, precondition: { version: string | null }, only?: readonly string[]): Promise<{ version: string; keys: string[] } | null> {
    if (!IDENTITY.test(identity)) throw new Error(`"${identity}" is not an identity`);
    const { store, owner } = this.#need();
    const fields = encodeHold(doc, only);
    const done = await store.commit(`users/${owner}/bridge/v1/holds/${identity}`, fields, {
      ...(only ? { mask: Object.keys(fields) } : {}),
      ...(precondition.version === null ? { exists: false } : { updateTime: precondition.version }),
      serverTimestamps: ["updatedAt"],
      timeoutMs: HOLD_CALL_TIMEOUT_MS,
    });
    // A write with no mask is the whole document; a masked one leaves the others as they were, which the caller knows.
    return done ? { version: done.updateTime, keys: [...Object.keys(fields), "updatedAt"].sort() } : null;
  }

  /** Card ML1: another node's published catalog of a surface (`nodes/{node}/catalog/{surface}`), or null where there is none. */
  async catalog(node: string, surface: string): Promise<Record<string, unknown> | null> {
    const { store, owner } = this.#need();
    const document = await store.get(`users/${owner}/bridge/v1/nodes/${node}/catalog/${surface}`, { timeoutMs: HOLD_CALL_TIMEOUT_MS });
    return document ? document.data : null;
  }

  /** Another node's last heartbeat, for the use a standby made of an identity (§11.5, the manager's Q6 ruling). Null when there is none. */
  async heartbeat(node: string): Promise<Record<string, unknown> | null> {
    const { store, owner } = this.#need();
    const at = Date.now();
    const document = await store.get(`users/${owner}/bridge/v1/nodes/${node}/status/heartbeat`, { timeoutMs: HOLD_CALL_TIMEOUT_MS });
    this.#saw?.(node, document ? document.data : null, at);
    return document ? document.data : null;
  }
}
