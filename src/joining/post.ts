/**
 * What the computer that keeps the list passes on between the others (docs/joining-ceremony.md, section 2): the boxes that hold keys, which it can't open, and what each
 * computer says it holds and asks for, by name. In memory only: a restart of this computer loses what nobody had fetched, and the sender's page then says so within the hour.
 */
import { randomBytes } from "node:crypto";
import { BOX_MAX_CHARS } from "../node-keys/box.ts";
import { BOX_LIFE_MS } from "../node-keys/documents.ts";
import { KEY_NAME } from "../node-keys/names.ts";

/** So many wait for one computer, whoever sent them. */
export const BOXES_MAX = 64;
/** What of boxes goes into one visit, so that it stays under the 64 kB of a request (sealing makes it a third longer). */
export const VISIT_CHARS = 40_000;
const SAYS_CHARS = 30_000;
export const BOX_ID = /^[0-9a-f]{24}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface ToSend {
  /** The key id of the computer it is for. */
  to: string;
  name: string;
  nonce: string;
  box: string;
}
export interface Passed {
  id: string;
  name: string;
  /** The key id of the computer that brought it, as the visit proved it. */
  from: string;
  nonce: string;
  box: string;
  /** When it was brought, by this computer's clock (ms). */
  at: number;
}
export type Says = Record<string, unknown>;
export interface Said {
  at: number;
  says: Says;
}

export function boxOf(value: unknown): ToSend | null {
  const { to, name, nonce, box } = (value ?? {}) as Partial<Record<keyof ToSend, unknown>>;
  return typeof to === "string" && typeof name === "string" && KEY_NAME.test(name) && typeof nonce === "string" && nonce.length <= 64 && BASE64.test(nonce) && typeof box === "string" && box.length <= BOX_MAX_CHARS && BASE64.test(box)
    ? { to, name, nonce, box }
    : null;
}

export class Post {
  readonly #boxes = new Map<string, (Passed & { until: number })[]>();
  readonly #said = new Map<string, Said>();
  readonly #steady: () => number;
  readonly #now: () => number;
  constructor(steady: () => number, now: () => number) {
    this.#steady = steady;
    this.#now = now;
  }

  /** Only what is for, from and about these computers stays. */
  only(ids: ReadonlySet<string>): void {
    for (const to of [...this.#boxes.keys()]) {
      const left = ids.has(to) ? this.#boxes.get(to)!.filter(({ from, until }) => ids.has(from) && until > this.#steady()) : [];
      if (left.length > 0) this.#boxes.set(to, left);
      else this.#boxes.delete(to);
    }
    for (const id of [...this.#said.keys()]) if (!ids.has(id)) this.#said.delete(id);
  }

  /** One newer than one that still waits, from the same computer under the same name, takes its place. */
  put(from: string, { to, name, nonce, box }: ToSend): boolean {
    const waiting = (this.#boxes.get(to) ?? []).filter((one) => !(one.from === from && one.name === name));
    if (from === to || waiting.length >= BOXES_MAX) return false;
    this.#boxes.set(to, [...waiting, { id: randomBytes(12).toString("hex"), name, from, nonce, box, at: this.#now(), until: this.#steady() + BOX_LIFE_MS }]);
    return true;
  }
  /** What waits for one computer, the oldest first, without what it says it has; as much as fits into an answer. */
  waiting(to: string, have: readonly string[]): { boxes: Passed[]; more: boolean } {
    const all = (this.#boxes.get(to) ?? []).filter(({ id }) => !have.includes(id));
    const boxes: Passed[] = [];
    let size = 0;
    for (const { until: _until, ...one } of all) {
      size += one.box.length;
      if (boxes.length > 0 && size > VISIT_CHARS) break;
      boxes.push(one);
    }
    return { boxes, more: boxes.length < all.length };
  }
  empty(to: string, ids: readonly string[]): void {
    const left = (this.#boxes.get(to) ?? []).filter(({ id }) => !ids.includes(id));
    if (left.length > 0) this.#boxes.set(to, left);
    else this.#boxes.delete(to);
  }

  says(who: string, says: unknown): void {
    if (typeof says !== "object" || says === null || Array.isArray(says) || JSON.stringify(says).length > SAYS_CHARS) return;
    this.#said.set(who, { at: this.#now(), says: says as Says });
  }
  said(): Record<string, Said> {
    return Object.fromEntries(this.#said);
  }
}
