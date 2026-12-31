/**
 * Card NK1: the documents, through the bridge's own client (contract proposals/node-keys.md, "The live shape"). A box is created once, read by the
 * node it is for, and emptied once; nothing is deleted from here (a TTL clears it). What a peer says about itself is for display only: whom this
 * node sends to is decided by the public half it pinned when the owner confirmed.
 */
import { randomBytes } from "node:crypto";
import type { FirestoreDocument } from "../seats/bridge/firestore.ts";
import type { SealedBox } from "./box.ts";
import { KEY_NAME, NODE_NAME } from "./names.ts";
import { publicHalf, type PublicHalf } from "./pair.ts";

export interface NodeKeysFirestore {
  get(path: string): Promise<FirestoreDocument | null>;
  commit(
    path: string,
    data: Record<string, unknown>,
    options?: { mask?: readonly string[]; updateTime?: string; exists?: boolean; serverTimestamps?: readonly string[] },
  ): Promise<{ updateTime: string } | null>;
  since(parent: string, collection: string, field: string, from: Date, limit: number): Promise<FirestoreDocument[]>;
}
export type NodeKeysSession = { store: NodeKeysFirestore; owner: string };

/** The rule allows an hour from the server's time; a minute is left for the clocks. */
export const BOX_LIFE_MS = 59 * 60_000;
/** The listing's bound must be ahead of the server's clock for the rule to prove it. */
export const LIST_AHEAD_MS = 60_000;
const LIST_LIMIT = 300;

export interface WaitingBox extends SealedBox {
  path: string;
  updateTime: string;
  name: string;
  from: string;
  kid: string;
  /** The server's time of the write (ms). */
  sealedAt: number;
}

export interface PeerSays {
  lastSeen: number | null;
  /** Whether its build says anything of keys at all. */
  speaks: boolean;
  asks: string[];
  holds: { name: string; at: number | null; sent: number | null }[];
  refused: { name: string; sent: number; why: string }[];
  confirmed: string[];
  /** What waits there for a press, since it would replace a key; from joined computers only. */
  waits: { name: string; sent: number }[];
}

const base = (owner: string): string => `users/${owner}/bridge/v1`;
const time = (value: unknown): number | null => {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
const rows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.slice(0, 200).filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null) : [];
const isName = (value: unknown): value is string => typeof value === "string" && KEY_NAME.test(value);

/** This node's public half, written when the document does not already hold it. */
export async function publishHalf({ store, owner }: NodeKeysSession, node: string, half: PublicHalf): Promise<void> {
  const path = `${base(owner)}/nodes/${node}/status/key`;
  const there = publicHalf((await store.get(path))?.data);
  if (there && there.kid === half.kid && there.publicKey === half.publicKey) return;
  await store.commit(path, { kid: half.kid, publicKey: half.publicKey });
}

export async function peerHalf({ store, owner }: NodeKeysSession, node: string): Promise<PublicHalf | null> {
  return publicHalf((await store.get(`${base(owner)}/nodes/${node}/status/key`))?.data);
}

export async function peerSays({ store, owner }: NodeKeysSession, node: string): Promise<PeerSays> {
  return saidOfKeys((await store.get(`${base(owner)}/nodes/${node}/status/heartbeat`))?.data ?? {});
}

/** What a heartbeat says of its node's keys: names, times and node ids, each checked. */
export function saidOfKeys(beat: Record<string, unknown>): PeerSays {
  const raw = beat["nodeKeys"];
  const said = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    lastSeen: time(beat["lastSeen"]),
    speaks: typeof raw === "object" && raw !== null,
    asks: (Array.isArray(said["asks"]) ? said["asks"] : []).slice(0, 200).filter(isName),
    holds: rows(said["holds"]).flatMap((row) => (isName(row["name"]) ? [{ name: row["name"], at: time(row["at"]), sent: time(row["sent"]) }] : [])),
    refused: rows(said["refused"]).flatMap((row) => {
      const sent = time(row["sent"]);
      return isName(row["name"]) && sent !== null && typeof row["why"] === "string" && /^[a-z_]{1,24}$/.test(row["why"]) ? [{ name: row["name"], sent, why: row["why"] }] : [];
    }),
    waits: rows(said["waits"]).flatMap((row) => {
      const sent = time(row["sent"]);
      return isName(row["name"]) && sent !== null ? [{ name: row["name"], sent }] : [];
    }),
    confirmed: (Array.isArray(said["confirmed"]) ? said["confirmed"] : []).filter((n): n is string => typeof n === "string" && NODE_NAME.test(n)),
  };
}

/** One new box under a fresh id. False when the write did not go in. */
export async function putBox({ store, owner }: NodeKeysSession, to: string, name: string, box: SealedBox & { from: string; kid: string }, now: number): Promise<boolean> {
  const id = `${name}~${randomBytes(12).toString("hex")}`;
  const done = await store.commit(
    `${base(owner)}/nodeKeys/${to}/boxes/${id}`,
    { from: box.from, kid: box.kid, nonce: box.nonce, box: box.box, expireAt: new Date(now + BOX_LIFE_MS) },
    { exists: false, serverTimestamps: ["sealedAt"] },
  );
  return done !== null;
}

/** The boxes for this node that are not yet emptied. */
export async function waitingBoxes({ store, owner }: NodeKeysSession, node: string, now: number): Promise<WaitingBox[]> {
  const found = await store.since(`${base(owner)}/nodeKeys/${node}`, "boxes", "expireAt", new Date(now + LIST_AHEAD_MS), LIST_LIMIT);
  return found.flatMap((doc) => {
    const id = doc.path.slice(doc.path.lastIndexOf("/") + 1);
    const { from, kid, nonce, box, sealedAt } = doc.data;
    const name = id.slice(0, id.lastIndexOf("~"));
    if (!KEY_NAME.test(name) || typeof from !== "string" || !NODE_NAME.test(from) || typeof kid !== "string" || typeof nonce !== "string" || typeof box !== "string" || box === "") return [];
    return [{ path: doc.path, updateTime: doc.updateTime, name, from, kid, nonce, box, sealedAt: time(sealedAt) ?? 0 }];
  });
}

/** The box emptied and marked taken. Null-safe: another write in between means it is looked at again at the next listing. */
export async function emptyBox({ store }: NodeKeysSession, box: Pick<WaitingBox, "path" | "updateTime">): Promise<void> {
  await store.commit(box.path, { box: "" }, { mask: ["box"], updateTime: box.updateTime, serverTimestamps: ["takenAt"] });
}
