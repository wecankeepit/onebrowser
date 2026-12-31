export interface KeyRow {
  name: string;
  kind: "value" | "file" | null;
  known: boolean;
  here: boolean;
  there: "has" | "lacks" | "not_named";
  ticked: boolean;
  account?: { label: string; provider: string } | null;
  last: { at: string; state: "received" | "waiting" | "refused" | "expired" | "asks"; why: string | null } | null;
}
export interface PeerRow {
  node: string;
  state: string;
  confirmedThere?: boolean;
  speaks?: boolean;
  reached?: boolean;
  lastSeen?: string | null;
  names: KeyRow[];
}
export interface Words {
  text: string;
  kind: string;
}
export function peerWords(self: string, peer: PeerRow): { state: string; kind: string; showCode: boolean };
export function rowWords(node: string, row: KeyRow, result?: string): Words;
export function splitRows(rows: KeyRow[]): { first: KeyRow[]; rest: KeyRow[] };
export function accountWords(self: string, peer: PeerRow): string;
export function nameOf(row: Pick<KeyRow, "name" | "account">): string;
export function removalWords(peer: PeerRow): string;
export const KEY_WAITS_MINUTES: number;
export function seenWords(peer: Pick<PeerRow, "node" | "lastSeen">, now?: number): string;
export function waitWords(peer: Pick<PeerRow, "node" | "lastSeen">, now?: number): string;
export interface LostKey {
  name: string;
  label: string | null;
  provider: string | null;
  keysUrl: string | null;
  usedBy: string[];
  until: string | null;
  replacedAt: string | null;
}
export interface LostComputer {
  node: string;
  name?: string;
  lastSeen: string | null;
  speaks: boolean;
  fresh: boolean;
  named: boolean;
  keys: LostKey[];
}
export function offerWords(offer: { from: string; label: string }): string;
export const LOST_ABOUT: string;
export const LOST_ALONE: string;
export const LOST_ELSE: string[];
export function lostWords(computer: LostComputer, now?: number): string;
export function lostCount(computer: LostComputer): string;
export function lostKeyWords(key: LostKey, now?: number): { name: string; plain: boolean; about: string; link: string | null };
export const WINDOW_WAITS: string;
export function pressWords(view: { ready: boolean; why?: string | null; you: { mayPress: boolean; why: string | null; no?: string | null } }): { why: string; tailscale: boolean };
