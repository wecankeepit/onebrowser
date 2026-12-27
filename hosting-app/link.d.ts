import type { Pair } from "../src/home/seal.js";
export declare const THERE_MS: number;
export declare function howMany(computers: { system: string }[]): { mac: number; windows: number; linux: number };
export declare function startJoin(input: { uid: string; email: string; browser: Pair; label?: string; have: { mac: number; windows: number; linux: number }; now: number }): Promise<any>;
export declare function readAnswer(pending: any, browser: Pair, doc: any, now: number): Promise<any>;
export declare function grantFor(pending: any, computer: any, computers: { id: string; slot: string }[]): { slot: string; doc: Record<string, unknown> | null } | null;
export declare function questionSlot(questions: { id: string; status: string; askedAt: number }[], now: number): string | null;
export declare function sealQuestion(input: { browser: Pair; computer: any; uid: string; id: string; text: string; now: number }): Promise<{ nonce: string; doc: Record<string, any> }>;
export declare function openAnswer(input: { browser: Pair; computer: any; uid: string; id: string; nonce: string; doc: any }): Promise<any>;
export declare function openStatus(input: { browser: Pair; computer: any; uid: string; doc: any }): Promise<any>;
export declare function answeredPing(pingAt: string, status: any): boolean;
export interface Cloud {
  list(collection: string): Promise<{ id: string }[]>;
  /** `createdAt` is null while the cloud hasn't set it yet. */
  joinsOf(uid: string): Promise<{ id: string; createdAt: number | null }[]>;
  /** All or nothing; `stamps` are set to the database's clock. */
  commit(writes: Write[]): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  get(path: string): Promise<any>;
  /** The cloud's own time. */
  time(): Promise<number>;
  deleteAccount(): Promise<unknown>;
}
export type Write = { set: string; data: Record<string, unknown>; stamps: string[] } | { merge: string; data: Record<string, unknown>; stamps: string[] } | { remove: string };
export declare const QUESTIONS_A_DAY: number;
export declare const CODE_EVERY_MS: number;
export declare function nextCounts(tally: { at: number; count: number } | null, now: number): number[];
export declare function questionWrites(uid: string, slot: string, id: string, doc: Record<string, unknown>, count: number): Write[];
export declare function codeWrites(uid: string, pending: { join: string; doc: Record<string, unknown> }): Write[];
export declare function closeJoin(cloud: Cloud, uid: string, pending: any, read: any, computers: { id: string; slot: string }[]): Promise<{ slot: string; doc: Record<string, unknown> | null } | null>;
export declare function sweepJoins(cloud: Cloud, uid: string, now: number): Promise<void>;
export declare function deleteEverything(cloud: Cloud, uid: string): Promise<void>;
export declare function removeComputer(cloud: Cloud, uid: string, slot: string): Promise<void>;
export declare function removalWrites(uid: string, slot: string, browser: string): Write[];
export declare function removeBrowser(cloud: Cloud, uid: string, browser: string, computers: readonly { slot: string }[]): Promise<void>;
