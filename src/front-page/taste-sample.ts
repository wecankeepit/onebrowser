/**
 * Card TS1 (contract proposals/multi-node.md §14.11, 25 December 2026): a sample of the owner's saved titles goes with the front page's job state, sealed, so that a page made on
 * another node is chosen with the same taste. Only the mini can read the titles (the gog account of bmoreTGIF's Drive); `job-front-page`'s state carries one key, `tasteBoxes`.
 *
 *   `{v: 1, from, at, count, to: {<node>: {kid, nonce, box}}}`: made once a day by the node that has the titles and holds the job: at most 300 titles drawn at random, each cut at 200
 *   characters, as JSON `{v: 1, node, from, kind: "taste", sealedAt, titles}`, gzip, then one `crypto_box` (libsodium; padding 512, as src/node-keys/box.ts) for each other node the
 *   owner has confirmed with this one, made with that node's PINNED public half. For any other node nothing is made, and a title is never written in the clear, not as a fallback.
 *   Read by the node that has taken the job, its own box only, with its own private half and the pinned half of `from`; a `from` it has not confirmed, a box that does not open, an
 *   `at` older than seven days or more than ten minutes ahead is no sample (the page is made without taste, as before).
 *   A node that can't read titles leaves the key as it is: it carries what it read and writes it back unchanged, never makes a box of a sample it received.
 *
 * Nothing here puts a title, a box or a key into an event, a log or an error: counts, hours and node names only.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import sodium from "libsodium-wrappers";
import { BOX_MAX_CHARS } from "../node-keys/box.ts";
import { NODE_NAME } from "../node-keys/names.ts";
import type { PublicHalf } from "../node-keys/pair.ts";
import { sample, type TasteTitles } from "./one-page.ts";

export const SAMPLE_MAX = 300;
export const TITLE_MAX = 200;
export const SAMPLE_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const SAMPLE_MAX_AHEAD_MS = 10 * 60_000;
/** One sample a day: not again within 20 hours, so that a page made a little earlier than the day before still finds one. */
export const SAMPLE_EVERY_MS = 20 * 3_600_000;
/** The most a key that is only carried may come to as JSON (a few nodes' boxes are about 66 KB). */
const CARRY_MAX_CHARS = 200_000;
const PAD = 512;
const MOST_NODES = 24;

export interface TasteBox {
  kid: string;
  nonce: string;
  box: string;
}
export interface TasteKey {
  v: 1;
  from: string;
  /** When it was sealed (epoch ms, the sender's clock): also inside each box. */
  at: number;
  count: number;
  to: Record<string, TasteBox>;
}

/** Why there is no sample, one fixed word, never a title or an error's own text. */
export type NoSample = "off" | "not_taken" | "no_key" | "own" | "not_for_me" | "ahead" | "stale" | "unconfirmed" | "no_pair" | "unopened" | "unreadable";

/** The titles as they are sealed: strings, no line break, cut at 200 characters, none empty. */
export function cleanTitles(titles: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const title of titles) {
    if (typeof title !== "string") continue;
    let text = title.replace(/[\r\n\u0085\u2028\u2029\0]+/g, " ").trim();
    if (text.length > TITLE_MAX) {
      text = text.slice(0, TITLE_MAX);
      // Not in the middle of a surrogate pair.
      if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
      text = text.trim();
    }
    if (text) out.push(text);
  }
  return out;
}

async function seal(inside: { node: string; from: string; sealedAt: number; titles: string[] }, senderPrivate: string, receiverPublic: string): Promise<{ nonce: string; box: string }> {
  await sodium.ready;
  const text = JSON.stringify({ v: 1, node: inside.node, from: inside.from, kind: "taste", sealedAt: inside.sealedAt, titles: inside.titles });
  const nonce = sodium.randombytes_buf(sodium.crypto_box_NONCEBYTES);
  const plain = sodium.pad(new Uint8Array(gzipSync(Buffer.from(text, "utf8"))), PAD);
  const box = sodium.crypto_box_easy(plain, nonce, Buffer.from(receiverPublic, "base64"), Buffer.from(senderPrivate, "base64url"));
  return { nonce: Buffer.from(nonce).toString("base64"), box: Buffer.from(box).toString("base64") };
}

/**
 * The titles inside a box, or one word: `unopened` (not made by that sender for this receiver) or `unreadable` (it opened, and what is in it is not in the agreed form, or disagrees with what
 * stands outside it). Never an error's text, never a title.
 */
async function unseal(sealed: TasteBox, outside: { node: string; from: string; at: number }, receiverPrivate: string, senderPublic: string): Promise<string[] | "unopened" | "unreadable"> {
  await sodium.ready;
  let plain: Uint8Array;
  try {
    plain = sodium.unpad(sodium.crypto_box_open_easy(Buffer.from(sealed.box, "base64"), Buffer.from(sealed.nonce, "base64"), Buffer.from(senderPublic, "base64"), Buffer.from(receiverPrivate, "base64url")), PAD);
  } catch {
    return "unopened";
  }
  try {
    const raw = JSON.parse(gunzipSync(Buffer.from(plain)).toString("utf8")) as Record<string, unknown>;
    if (raw["v"] !== 1 || raw["kind"] !== "taste" || raw["node"] !== outside.node || raw["from"] !== outside.from || raw["sealedAt"] !== outside.at) return "unreadable";
    const titles = raw["titles"];
    if (!Array.isArray(titles) || titles.length > SAMPLE_MAX || !titles.every((t) => typeof t === "string" && t.length > 0 && t.length <= TITLE_MAX)) return "unreadable";
    return titles as string[];
  } catch {
    return "unreadable";
  }
}

/** The key as the state carries it, or null where a value is no such key (so that junk is neither read nor carried on). */
export function tasteKeyOf(value: unknown): TasteKey | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const k = value as Record<string, unknown>;
  if (k["v"] !== 1 || typeof k["from"] !== "string" || !NODE_NAME.test(k["from"]) || typeof k["at"] !== "number" || !Number.isFinite(k["at"])) return null;
  if (typeof k["count"] !== "number" || !Number.isInteger(k["count"]) || k["count"] < 0 || k["count"] > SAMPLE_MAX) return null;
  const to = k["to"];
  if (typeof to !== "object" || to === null || Array.isArray(to)) return null;
  const nodes = Object.entries(to as Record<string, unknown>);
  if (nodes.length > MOST_NODES) return null;
  const out: Record<string, TasteBox> = {};
  for (const [node, one] of nodes) {
    if (!NODE_NAME.test(node) || typeof one !== "object" || one === null) return null;
    const b = one as Record<string, unknown>;
    if (typeof b["kid"] !== "string" || b["kid"].length < 1 || b["kid"].length > 64 || typeof b["nonce"] !== "string" || b["nonce"].length > 64 || typeof b["box"] !== "string" || b["box"].length > BOX_MAX_CHARS) return null;
    out[node] = { kid: b["kid"], nonce: b["nonce"], box: b["box"] };
  }
  return { v: 1, from: k["from"], at: k["at"], count: k["count"], to: out };
}

export interface TasteSamplerDeps {
  /** `front_page.taste_sample`, read at each use: off (the default) makes no sample, reads none, and writes no key into the state. */
  on: () => boolean;
  node: () => string;
  /** This node's key pair and the halves the owner confirmed (src/node-keys/held.ts). */
  keys: {
    half(): PublicHalf | null;
    privateHalf(): Promise<string | null>;
    pinned(node: string): (PublicHalf & { at: number }) | null;
    confirmed(): string[];
  };
  /** This node has taken `job-front-page` (the page runs only there). */
  holdsJob: () => boolean;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
  pick?: (n: number) => number;
}

export class TasteSampler {
  readonly #deps: TasteSamplerDeps;
  /** The key as the state has it, or as this node made it: carried as it is, whatever fields and version it has (contract §14.11). */
  #raw: Record<string, unknown> | null = null;
  /** The same key as far as this build reads it: version 1 only. */
  #key: TasteKey | null = null;

  constructor(deps: TasteSamplerDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #say(level: "info" | "warn", msg: string): void {
    this.#deps.record({ level, type: "front_page.taste_sample", msg });
  }

  enabled(): boolean {
    return this.#deps.on();
  }

  /**
   * What the job's state carries: the key as this node has it (made here, or taken from the last holder and carried on exactly as it was); none where the switch is off. A key this node
   * made loses the box of a node whose confirmation was withdrawn, at the next write (none left: no key).
   */
  stateKey(): Record<string, unknown> | null {
    if (!this.#deps.on() || !this.#raw) return null;
    const me = this.#deps.node();
    if (this.#key && this.#key.from === me) {
      const confirmed = new Set(this.#deps.keys.confirmed());
      const kept = Object.entries(this.#key.to).filter(([node]) => confirmed.has(node));
      if (kept.length !== Object.keys(this.#key.to).length) {
        if (kept.length === 0) {
          this.#raw = null;
          this.#key = null;
          this.#say("info", "the taste key was taken out of the state: no node it was sealed for is confirmed any more");
          return null;
        }
        this.#key = { ...this.#key, to: Object.fromEntries(kept) };
        this.#raw = { ...this.#key };
        this.#say("info", "a taste key lost the box of a node whose confirmation was withdrawn");
      }
    }
    return this.#raw;
  }

  /**
   * What a state said, at a take-over: its word counts, "no key" included, so a key taken out stays out and one dated far ahead blocks nothing. The only key kept against the state's is one
   * this node made itself that is newer than the state's. A key of a version this build does not read is carried as it is and never read; junk is neither.
   */
  received(value: unknown): void {
    if (!this.#deps.on()) {
      this.#raw = null;
      this.#key = null;
      return;
    }
    const mine = this.#key && this.#key.from === this.#deps.node() ? this.#key : null;
    const plain = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    const version = plain ? plain["v"] : undefined;
    const key = version === 1 ? tasteKeyOf(value) : null;
    let size = 0;
    try {
      size = plain ? JSON.stringify(plain).length : 0;
    } catch {
      size = Infinity;
    }
    const carried = plain !== null && typeof version === "number" && size <= CARRY_MAX_CHARS && (version !== 1 || key !== null);
    if (value !== undefined && value !== null && !carried) this.#say("warn", "a taste key in the state was not in a form this build carries and is dropped");
    if (carried && !(mine && key && mine.at > key.at)) {
      this.#raw = structuredClone(plain!);
      this.#key = key;
      if (key) this.#say("info", `a taste key from ${key.from} was taken in (${key.count} titles, for ${Object.keys(key.to).length} node(s))`);
      else this.#say("info", `a taste key of version ${String(version)} was taken in and is carried as it is`);
      return;
    }
    if (carried) return;
    this.#raw = null;
    this.#key = null;
  }

  /** Once a day, where this node has the titles: the sample, sealed for each other node the owner has confirmed with this one. Never throws; says what was made in counts. */
  async maybeMake(titles: readonly string[]): Promise<void> {
    try {
      if (!this.#deps.on() || !this.#deps.holdsJob()) return;
      const now = this.#now();
      const me = this.#deps.node();
      if (this.#key && this.#key.from === me && now - this.#key.at < SAMPLE_EVERY_MS && this.#key.at <= now) return;
      const mine = await this.#deps.keys.privateHalf();
      if (mine === null) return this.#say("warn", "no sample was made: this node's own key pair is not available");
      const receivers = this.#deps.keys.confirmed().filter((n) => n !== me && NODE_NAME.test(n)).flatMap((n) => {
        const pinned = this.#deps.keys.pinned(n);
        return pinned ? [{ node: n, kid: pinned.kid, publicKey: pinned.publicKey }] : [];
      });
      if (receivers.length === 0) return this.#say("info", "no sample was made: no other node is confirmed with this one");
      const all = cleanTitles(sample(titles, SAMPLE_MAX, this.#deps.pick));
      if (all.length === 0) return;
      let n = all.length;
      for (;;) {
        const cut = all.slice(0, Math.max(1, n));
        const to: Record<string, TasteBox> = {};
        let over = false;
        for (const r of receivers) {
          const sealed = await seal({ node: r.node, from: me, sealedAt: now, titles: cut }, mine, r.publicKey);
          if (sealed.box.length > BOX_MAX_CHARS) {
            over = true;
            break;
          }
          to[r.node] = { kid: r.kid, ...sealed };
        }
        if (!over) {
          this.#key = { v: 1, from: me, at: now, count: cut.length, to };
          this.#raw = { ...this.#key };
          this.#say("info", `a taste sample was made: ${cut.length} titles, sealed for ${receivers.map((r) => r.node).join(", ")}`);
          return;
        }
        if (n <= 1) return this.#say("warn", "no sample was made: not even one title fits a box");
        n = Math.floor(n * 0.9);
      }
    } catch {
      this.#say("warn", "no sample was made (something broke; no title is in this line)");
    }
  }

  /** The sample for this node, or why there is none. Opens only this node's own box, only where the job has been taken. */
  async read(): Promise<{ titles: string[]; from: string; ageHours: number } | { none: NoSample }> {
    const none = (why: NoSample): { none: NoSample } => {
      this.#say("info", `no taste sample is read here (${why})`);
      return { none: why };
    };
    if (!this.#deps.on()) return { none: "off" };
    if (!this.#deps.holdsJob()) return none("not_taken");
    const key = this.#key;
    if (!key) return none("no_key");
    const me = this.#deps.node();
    if (key.from === me) return none("own");
    const mine = key.to[me];
    if (!mine) return none("not_for_me");
    const now = this.#now();
    if (key.at > now + SAMPLE_MAX_AHEAD_MS) return none("ahead");
    if (now - key.at > SAMPLE_MAX_AGE_MS) return none("stale");
    const pinned = this.#deps.keys.pinned(key.from);
    if (!pinned) return none("unconfirmed");
    let priv: string | null;
    try {
      priv = await this.#deps.keys.privateHalf();
    } catch {
      priv = null;
    }
    if (priv === null) return none("no_pair");
    const titles = await unseal(mine, { node: me, from: key.from, at: key.at }, priv, pinned.publicKey);
    if (typeof titles === "string") return none(titles);
    if (titles.length === 0) return none("unreadable");
    const ageHours = Math.max(0, Math.round((now - key.at) / 3_600_000));
    this.#say("info", `a taste sample was read: ${titles.length} titles from ${key.from}, ${ageHours} h old`);
    return { titles, from: key.from, ageHours };
  }
}

/**
 * The page's `taste` dependency with the sample in it: a node that can read the titles makes the day's sample (when the switch is on and it holds the job) and uses them; a node that
 * cannot reads the sample sent to it, and where that gives none the page is made without taste, as before, the failure being `not_readable_here` where a box was there and did not
 * give one. With the switch off this is `read` unchanged.
 */
export function tasteWithSample(read: () => Promise<TasteTitles>, sampler: TasteSampler): () => Promise<TasteTitles> {
  return async () => {
    const own = await read();
    if (!sampler.enabled()) return own;
    if ("titles" in own) {
      await sampler.maybeMake(own.titles);
      return own;
    }
    const got = await sampler.read();
    if ("titles" in got) return { titles: got.titles, sample: true };
    return NOT_READABLE.has(got.none) ? { error: "not_readable_here" } : own;
  };
}

/** The words for a box that was there for this node and gave no sample. */
const NOT_READABLE: ReadonlySet<NoSample> = new Set<NoSample>(["ahead", "stale", "unconfirmed", "no_pair", "unopened", "unreadable"]);
