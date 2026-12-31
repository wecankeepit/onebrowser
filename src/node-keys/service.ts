/**
 * Card NK1 (contract proposals/node-keys.md): keys entered once, used on every node. On the owner's own press a daemon sends a key it holds to
 * another of the owner's daemons, boxed for that machine alone; the other puts it in its own key store.
 *
 * What decides, and what only shows. Whom this node sends to, and whose boxes it opens, is decided by the public half it pinned itself when the owner
 * confirmed the code on this machine's page. What it sends is decided by its own config: a name it does not refer to is never sent, whatever a
 * peer asks for. What it takes is decided by its own config too. The peers' heartbeats (what they ask for, hold and refused) are for the page.
 *
 * **No value, box or public half is ever in an event, a log line, an error sentence, an answer or the store.** The sentences here are fixed text
 * with names, node ids and times.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { EventLevel } from "../api/status.ts";
import type { ResolvedConfig } from "../config/load.ts";
import { peerNodes } from "../holds/peers.ts";
import { KeyStoreError } from "../payments/key-store.ts";
import { BridgeError } from "../seats/bridge/auth.ts";
import type { SecretResolver } from "../secrets/index.ts";
import { BOX_MAX_CHARS, FILE_MAX_BYTES, openBox, sealBox, VALUE_MAX_BYTES, type BoxInside } from "./box.ts";
import type { KeyPeer, KeyPost } from "../joining/joining.ts";
import { VISIT_CHARS, type Said, type ToSend } from "../joining/post.ts";
import { BOX_LIFE_MS, emptyBox, peerHalf, peerSays, publishHalf, putBox, saidOfKeys, waitingBoxes, type NodeKeysSession, type PeerSays, type WaitingBox } from "./documents.ts";
import type { HeldKeys, PairState } from "./held.ts";
import type { KeyCopies } from "../payments/key-copies.ts";
import { accountIdOf, accountName, configNames, GOG_CLIENT, NOTIFY_URL, TEST_NAME, untickedByDefault, type ConfigName, type KeyKind } from "./names.ts";
import { codesMatch, pairingCode, type PublicHalf } from "./pair.ts";

export const TICK_MS = 5_000;
/** How often boxes are looked for: seldom, and often for ten minutes after a page was open here or a box came. */
export const LOOK_IDLE_MS = 60_000;
export const LOOK_SOON_MS = 10_000;
export const LOOK_SOON_FOR_MS = 10 * 60_000;
/** The rest of a press may never come: the names that did are used after this long. */
export const PRESS_WAIT_MS = 60_000;
/** How far two machines' clocks may differ, and how old a box may be. */
const CLOCK_MS = 5 * 60_000;
const BOX_AGE_MS = 65 * 60_000;
/** A key store that did not answer is asked again this seldom: each try may put a password prompt on the owner's screen. A look at the page asks at once. */
export const STORE_RETRY_MS = 5 * 60_000;
export const NAMES_PER_PRESS = 64;
/** What the other joined computers hold is asked for this seldom while nobody looks, for the day one of them is lost (lost.ts). */
const ALL_EVERY_MS = 3_600_000;
/** Looks in one go, where more waits than fits into one. */
const LOOKS_AT_ONCE = 8;

/** Why a box was refused, as the sender's page is told: one fixed word. */
export const REFUSALS = {
  exists: "that machine already has one; tick “replace” to send over it",
  in_env: "that machine's own .env file answers this name first, so it was not stored",
  not_asked: "that machine's config does not name it",
  kind: "one machine takes this name as a file and the other as a value",
  unconfirmed: "that machine has not confirmed this one",
  unreadable: "it could not be opened there; compare the codes again",
  mismatch: "what was inside did not match where it was filed",
  old: "a newer one had already arrived",
  clock: "the two machines' clocks differ by more than five minutes",
  not_kept: "that machine's key store did not keep it",
  removed: "that account was removed",
  kept: "somebody there chose to keep the one that computer had",
} as const;
export type Refusal = keyof typeof REFUSALS;
/** Refused without knowing the time inside, so these carry the server's time of the box instead of the sender's. */
const UNOPENED: ReadonlySet<string> = new Set(["unconfirmed", "unreadable"]);

export type SendResult = "sent" | "unknown_here" | "missing_here" | "too_large" | "failed";

export class NodeKeysError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "NodeKeysError";
    this.status = status;
    this.code = code;
  }
}

export interface NodeKeysDeps {
  config: () => ResolvedConfig;
  held: HeldKeys;
  /** Whether other computers know this one by its key pair (src/joining/joining.ts). */
  known?: () => boolean;
  /** The daemon's resolver: `.env` first, then what was received. */
  secrets: Pick<SecretResolver, "resolve" | "presence" | "inEnvFile">;
  gogClient: () => string;
  session: () => NodeKeysSession | null;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  /** `registry.secretsArrived()`: called once after the last name of a press. */
  arrived: () => void;
  /** Card NT2: a name was taken and is now kept here (once per arrival, never at a start). Never awaited, never throws into the press. */
  received?: (name: string) => void;
  /** The computers that joined this one (src/joining/joining.ts): keys go to them by way of the one that keeps their list. */
  joined?: KeyPost;
  /** What a joined computer last said of its keys, as a heartbeat would. */
  heard?: (node: string, name: string, document: Record<string, unknown>) => void;
  /** Card NK3: the payment accounts' keys. Unset, none is asked for, sent or taken. */
  accounts?: Pick<KeyCopies, "rows" | "asks" | "forBox" | "take" | "takeBack" | "deleteAsked">;
  now?: () => number;
}

/**
 * How boxes come and go: over the paired service for the nodes this one's config names, or over the computer that keeps the list for those that joined. What decides is
 * `pinned` in either case; the rest is transport.
 */
interface Way {
  /** What this machine is called inside a box. */
  self: string;
  pinned: (node: string) => PublicHalf | null;
  /** What the owner calls it. */
  called: (node: string) => string;
  empty: (box: WaitingBox) => Promise<void>;
  putAll: (node: string, kid: string, boxes: readonly { name: string; nonce: string; box: string }[], failed: (name: string, error: BridgeError) => void) => Promise<boolean[]>;
}
/** A box that would replace a key of this machine's: it waits for a press here (docs/joining-ceremony.md, section 5). */
interface Offer {
  box: WaitingBox;
  inside: BoxInside;
}

interface Press {
  of: number;
  done: Set<string>;
  firstAt: number;
}

export type Trouble = "locked" | "unavailable" | "failed" | "state" | null;
const TROUBLE: Record<Exclude<Trouble, null>, string> = {
  locked: "the keyring is locked: unlock it in this machine's desktop session",
  unavailable: "this machine has no key store the daemon can reach",
  failed: "this machine's key store refused",
  state: "node-keys.json in the data folder could not be read, so nothing is sent or received",
};

export class NodeKeys {
  readonly #deps: NodeKeysDeps;
  readonly #now: () => number;
  #pair: PairState = "none";
  #trouble: Trouble = null;
  /** The owner this node's public half was last published for, with its kid. */
  #published = "";
  #listing: { at: number; ok: boolean; status: string } | null = null;
  #lookedAt = 0;
  #soonUntil = 0;
  #storeRetryAt = 0;
  #here: Record<string, boolean> = {};
  /** Card TH1: when `#here` was last made (ms), null before the first look. */
  #hereAt: number | null = null;
  readonly #codes = new Map<string, Promise<string>>();
  readonly #presses = new Map<string, Press>();
  #saidListing = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  /** Of the joined computers: the last look and whether it was answered, what each said, what is dealt with and not yet told, and what waits for a press. */
  #joinedAt = 0;
  #joinedOk: boolean | null = null;
  #allAt = -Infinity;
  #said: Record<string, Said> = {};
  #done = new Set<string>();
  readonly #offers = new Map<string, Offer>();
  #ticking = false;

  constructor(deps: NodeKeysDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref();
    void this.tick();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  peers(): string[] {
    const config = this.#deps.config();
    return peerNodes(config.holds.peers).filter((node) => node !== config.node);
  }

  #joinedPeers(): KeyPeer[] {
    return this.#deps.joined?.self() == null ? [] : this.#deps.joined.peers();
  }
  #joinedPeer(node: string): KeyPeer | null {
    return this.#joinedPeers().find(({ id }) => id === node) ?? null;
  }
  /** Every other computer keys can go to, by config or joined. */
  everyPeer(): string[] {
    return [...this.peers(), ...this.#joinedPeers().map(({ id }) => id)];
  }
  /** What a joined computer last said, as a heartbeat; null for any other. */
  saidBy(node: string): Record<string, unknown> | null {
    const said = this.#joinedPeer(node) && Object.hasOwn(this.#said, node) ? this.#said[node]! : null;
    return said && beatOf(said);
  }

  #overService(session: NodeKeysSession): Way {
    const { held } = this.#deps;
    const self = this.#deps.config().node;
    return {
      self,
      pinned: (node) => held.pinned(node),
      called: (node) => node,
      empty: (box) => emptyBox(session, box),
      putAll: async (node, kid, boxes, failed) => {
        const put: boolean[] = [];
        for (const { name, nonce, box } of boxes) {
          try {
            put.push(await putBox(session, node, name, { nonce, box, from: self, kid }, this.#now()));
          } catch (error) {
            if (error instanceof BridgeError) failed(name, error);
            put.push(false);
          }
        }
        return put;
      },
    };
  }
  #overList(joined: KeyPost, self: string): Way {
    return {
      self,
      pinned: (node) => {
        const peer = this.#joinedPeer(node);
        return peer && { kid: peer.id, publicKey: peer.publicKey };
      },
      called: (node) => this.#joinedPeer(node)?.name ?? "a computer that has left",
      empty: async (box) => void this.#done.add(box.path),
      putAll: async (node, _kid, boxes) => {
        const put: boolean[] = [];
        // As many in one visit as fit.
        for (let at = 0; at < boxes.length; ) {
          const some: ToSend[] = [];
          for (let size = 0; at + some.length < boxes.length; ) {
            const next = boxes[at + some.length]!;
            size += next.box.length;
            if (some.length > 0 && size > VISIT_CHARS) break;
            some.push({ to: node, name: next.name, nonce: next.nonce, box: next.box });
          }
          put.push(...(await joined.put(some).catch(() => some.map(() => false))));
          at += some.length;
        }
        return put;
      },
    };
  }

  #names(): ConfigName[] {
    return configNames(this.#deps.config());
  }
  #testAsked(): boolean {
    return this.#deps.config().node_keys.names.includes(TEST_NAME);
  }

  /** One thing at a time: a press, a confirmation and a look at the boxes never cross. */
  #alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** The upkeep: the pair, the public half, the presence of names, the boxes. Never throws, never overlaps itself. */
  async tick(): Promise<void> {
    // Card TH1: a machine without peers has no upkeep to do, but its list of what it lacks still asks which names it holds: that look is made here, kept apart from the upkeep's own.
    if (this.everyPeer().length === 0) return this.#lookAlone();
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      await this.#alone(() => this.#upkeep());
    } catch (error) {
      this.#note(error);
    } finally {
      this.#ticking = false;
    }
  }

  async #upkeep(): Promise<void> {
    const { held } = this.#deps;
    if (held.unreadable) return this.#setTrouble("state");
    this.#here = await this.#presence();
    this.#hereAt = this.#now();
    if (this.#pair !== "ready" || this.#trouble) {
      if (this.#now() < this.#storeRetryAt) return;
      this.#storeRetryAt = this.#now() + STORE_RETRY_MS;
      const troubled = this.#trouble !== null;
      this.#pair = await held.ensurePair();
      this.#setTrouble(null);
      // A sign-in that failed for a key the locked store had may be tried again, as when a key arrives.
      if (troubled && this.#pair === "ready") this.#deps.arrived();
    }
    if (held.row(TEST_NAME) && !this.#testAsked()) await held.remove(TEST_NAME);
    // Not before this start's first look: the rest of a press may be waiting.
    if (this.#lookedAt !== 0) this.#settlePresses();
    if (this.#pair !== "ready") return;
    // Either way by itself: one that fails doesn't keep the other from its boxes.
    const failed: unknown[] = [];
    await this.#overJoined().catch((error: unknown) => failed.push(error));
    if (this.peers().length > 0) await this.#overBridge().catch((error: unknown) => failed.push(error));
    if (failed.length > 0) throw failed.find((error) => error instanceof KeyStoreError) ?? failed[0];
  }

  /** The joined computers: says what is here, takes what waits, and says once more what became of it. */
  async #overJoined(): Promise<void> {
    const { joined } = this.#deps;
    const self = joined?.self() ?? null;
    if (!joined || self === null || this.#joinedPeers().length === 0) {
      this.#said = {};
      this.#done.clear();
      return this.#offers.clear();
    }
    const now = this.#now();
    for (const [id, { box, inside }] of this.#offers) if (now - inside.sealedAt > BOX_LIFE_MS || this.#joinedPeer(box.from) === null) this.#offers.delete(id);
    const soon = now < this.#soonUntil;
    // The page was just opened, and the last look didn't ask what the others have: asked now, so that the page's first answer has it.
    const opened = soon && this.#joinedOk === true && this.#allAt < this.#joinedAt;
    if (this.#joinedAt !== 0 && !opened && now - this.#joinedAt < (soon ? LOOK_SOON_MS : LOOK_IDLE_MS)) return;
    this.#joinedAt = now;
    const way = this.#overList(joined, self);
    const all = soon || now - this.#allAt >= ALL_EVERY_MS;
    for (let looks = 0, more = true; more && looks < LOOKS_AT_ONCE; looks++) {
      const done = [...this.#done];
      let look: Awaited<ReturnType<KeyPost["look"]>>;
      try {
        look = await joined.look({ says: this.#saysHere(), done, have: [...this.#offers.keys()], all: all && looks === 0 });
      } catch {
        // Off, asleep, or its disk full: asked again at the next look. The page says it.
        this.#joinedOk = false;
        return;
      }
      this.#joinedOk = true;
      for (const id of done) this.#done.delete(id);
      if (all && looks === 0) this.#allAt = now;
      if (look.said) {
        this.#said = look.said;
        for (const { id, name } of this.#joinedPeers()) if (look.said[id]) this.#deps.heard?.(id, name, beatOf(look.said[id]));
      }
      const boxes = look.boxes
        .filter(({ id }) => !this.#done.has(id) && !this.#offers.has(id))
        .map(({ id, name, from, nonce, box, at }): WaitingBox => ({ path: id, updateTime: "", name, from, kid: "", nonce, box, sealedAt: at }));
      if (boxes.length > 0) await this.#take(way, boxes);
      more = look.more || this.#done.size > 0 || boxes.length > 0;
    }
    this.#settlePresses();
  }

  async #overBridge(): Promise<void> {
    const { held } = this.#deps;
    const session = this.#deps.session();
    const half = held.half();
    if (!session || !half) return;
    const mark = `${session.owner} ${half.kid}`;
    if (this.#published !== mark) {
      await publishHalf(session, this.#deps.config().node, half);
      this.#published = mark;
    }
    const now = this.#now();
    const wanted = held.confirmed().length > 0 || this.#testAsked();
    // The first look is made on every node, with nothing to take: it proves the rule lets this node list its own boxes.
    if (this.#listing?.ok && !wanted) return;
    if (this.#lookedAt !== 0 && now - this.#lookedAt < (now < this.#soonUntil && wanted ? LOOK_SOON_MS : LOOK_IDLE_MS)) return;
    this.#lookedAt = now;
    let boxes: WaitingBox[];
    try {
      boxes = await waitingBoxes(session, this.#deps.config().node, now);
      this.#listing = { at: now, ok: true, status: "ok" };
      this.#saidListing = false;
    } catch (error) {
      const status = error instanceof BridgeError ? String(error.status) : "unknown";
      this.#listing = { at: now, ok: false, status };
      if (!this.#saidListing) {
        this.#saidListing = true;
        this.#deps.record({ level: "warn", type: "node_keys.listing_refused", msg: `this node could not list the keys sent to it (status ${status}); tried again every minute` });
      }
      return;
    }
    if (boxes.length > 0) await this.#take(this.#overService(session), boxes, session);
    this.#settlePresses();
  }

  #note(error: unknown): void {
    if (!(error instanceof KeyStoreError)) return;
    this.#setTrouble(error.code === "locked" || error.code === "prompt" ? "locked" : error.code === "unavailable" ? "unavailable" : "failed");
  }

  #setTrouble(trouble: Trouble): void {
    if (trouble === this.#trouble) return;
    this.#trouble = trouble;
    this.#deps.record(
      trouble === null
        ? { level: "info", type: "node_keys.store", msg: "this machine's key store answers" }
        : { level: "warn", type: "node_keys.store", msg: TROUBLE[trouble] },
    );
  }

  /** Whether each name the config refers to is on this machine; booleans, never a value. */
  async #presence(): Promise<Record<string, boolean>> {
    const names = this.#names();
    const env = names.filter((row) => row.name !== GOG_CLIENT && row.name !== TEST_NAME).map((row) => row.name);
    const found = await this.#deps.secrets.presence(env);
    // Card NT1: the machine the address was made on has it in its config, written out: that is the one it sends.
    if (this.#notifyLiteral() !== null) found[NOTIFY_URL] = true;
    if (names.some((row) => row.name === GOG_CLIENT)) found[GOG_CLIENT] = existsSync(this.#deps.gogClient());
    if (this.#testAsked()) found[TEST_NAME] = this.#deps.held.row(TEST_NAME) !== null;
    return found;
  }

  // ---- receiving

  /** `session`: only over the paired service, where the made-up name is taken from a node that isn't confirmed. */
  async #take(way: Way, boxes: WaitingBox[], session: NodeKeysSession | null = null): Promise<void> {
    const { held } = this.#deps;
    const mine = await this.#privateHalf();
    this.#soonUntil = this.#now() + LOOK_SOON_FOR_MS;
    const opened: { box: WaitingBox; inside: BoxInside }[] = [];
    const halves = new Map<string, PublicHalf | null>();
    for (const box of boxes) {
      const test = session !== null && box.name === TEST_NAME && this.#testAsked() && this.peers().includes(box.from);
      if (!halves.has(box.from)) {
        // The pinned half, never the published one; the made-up name alone is opened without a confirmation.
        halves.set(box.from, way.pinned(box.from));
      }
      const from = halves.get(box.from) ?? (test ? await peerHalf(session!, box.from) : null);
      if (!from) {
        await this.#refuse(way, box, box.sealedAt, "unconfirmed", false);
        continue;
      }
      const inside = await openBox(box, mine, from.publicKey);
      if (!inside) await this.#refuse(way, box, box.sealedAt, "unreadable", false);
      else if (inside.name !== box.name || inside.node !== way.self || inside.from !== box.from) await this.#refuse(way, box, inside.sealedAt, "mismatch", false);
      else opened.push({ box, inside });
    }
    opened.sort((a, b) => a.inside.sealedAt - b.inside.sealedAt);
    const newest = new Map(opened.map((row) => [row.inside.name, row]));
    for (const row of opened) {
      const { box, inside } = row;
      const already = held.takenAt(inside.name);
      if (inside.sealedAt === already) {
        // Taken before a stop kept it from being emptied.
        await way.empty(box);
        this.#settle(inside);
        continue;
      }
      const why = newest.get(inside.name) !== row || inside.sealedAt < already ? "old" : await this.#refusal(box, inside);
      if (why) {
        await this.#refuse(way, box, inside.sealedAt, why, why !== "old" && why !== "clock");
        this.#settle(inside);
        continue;
      }
      if (session === null && (await this.#wouldReplace(inside))) {
        // One newer than what waits under this name takes its place.
        for (const [id, offer] of this.#offers) {
          if (offer.inside.name !== inside.name) continue;
          this.#offers.delete(id);
          await this.#refuse(way, offer.box, offer.inside.sealedAt, "old", false);
        }
        this.#offers.set(box.path, { box, inside });
        this.#deps.record({ level: "info", type: "node_keys.offered", msg: `${inside.name} came from ${way.called(inside.from)} and would replace the one here, so it waits for a press on this computer's Keys page` });
        this.#settle(inside);
        continue;
      }
      await this.#keep(way, box, inside);
    }
  }

  /** Whether another key than this one would have to go for it. */
  async #wouldReplace(inside: BoxInside): Promise<boolean> {
    if (!inside.replace || inside.name === TEST_NAME) return false;
    const id = accountIdOf(inside.name);
    if (id !== null) {
      if (this.#deps.accounts?.rows().find((row) => row.id === id)?.state !== "here") return false;
      return (await this.#deps.accounts.forBox(id))?.value !== inside.content.toString("utf8");
    }
    if (inside.kind === "file") {
      const path = this.#deps.held.pathOf(inside.name);
      return existsSync(path) && !(await readFile(path).catch(() => Buffer.alloc(0))).equals(inside.content);
    }
    if (inside.name === NOTIFY_URL && this.#notifyLiteral() !== null) return true;
    return this.#deps.held.has(inside.name) && (await this.#deps.held.get(inside.name)) !== inside.content.toString("utf8");
  }

  /** One box's key put where it belongs, and the box emptied. */
  async #keep(way: Way, box: WaitingBox, inside: BoxInside): Promise<void> {
    const { held } = this.#deps;
    const from = way.called(inside.from);
    try {
      if (inside.kind === "account") {
        const no = await this.#takeAccount(inside, from);
        if (no) {
          await this.#refuse(way, box, inside.sealedAt, no, no !== "not_kept");
          this.#settle(inside);
          return;
        }
        held.noteTaken(inside.name, inside.sealedAt);
        this.#deps.record({ level: "info", type: "node_keys.received", msg: `${inside.name} came from ${from} and is in this machine's key store` });
        this.#settle(inside);
        await way.empty(box);
        return;
      }
      await held.store(inside.name, inside.kind, inside.content, from, inside.sealedAt);
    } catch (error) {
      // A key store that is locked now may open within the box's hour, so the box stays; any other failure is the sender's to know.
      if (error instanceof KeyStoreError && error.code !== "failed") throw error;
      await this.#refuse(way, box, inside.sealedAt, "not_kept", false);
      this.#settle(inside);
      return;
    }
    this.#here[inside.name] = true;
    try {
      this.#deps.received?.(inside.name);
    } catch {
      // What a machine does with an arrival is its own; the press goes on.
    }
    this.#deps.record({ level: "info", type: "node_keys.received", msg: `${inside.name} came from ${from} and is in this machine's ${inside.kind === "file" ? "files" : "key store"}` });
    this.#settle(inside);
    await way.empty(box);
  }

  async #refusal(box: WaitingBox, inside: BoxInside): Promise<Refusal | null> {
    const now = this.#now();
    if (Math.abs(inside.sealedAt - box.sealedAt) > CLOCK_MS || inside.sealedAt > now + CLOCK_MS || inside.sealedAt < now - BOX_AGE_MS) return "clock";
    // Card NK3: whether an account's key is taken is decided by the account it is for, in this node's own list.
    if (inside.kind === "account" || accountIdOf(inside.name) !== null) return inside.kind !== "account" || accountIdOf(inside.name) === null ? "mismatch" : this.#deps.accounts ? null : "not_asked";
    const own = this.#names().find((row) => row.name === inside.name);
    if (!own) return "not_asked";
    if (own.kind !== inside.kind) return "kind";
    if (inside.name === TEST_NAME) return null;
    if (own.name !== GOG_CLIENT && (await this.#deps.secrets.inEnvFile([own.name]))[own.name]) return "in_env";
    if (inside.replace) return null;
    if (this.#deps.held.has(own.name)) return "exists";
    if (own.kind === "file") {
      const path = this.#deps.held.pathOf(own.name);
      // The same bytes are this box's own, written just before a stop.
      if (existsSync(path) && !(await readFile(path).catch(() => Buffer.alloc(0))).equals(inside.content)) return "exists";
    }
    return null;
  }

  async #takeAccount(inside: BoxInside, from: string): Promise<Refusal | null> {
    const { provider, keyAt } = inside.account!;
    // A key said to have been entered after it was sealed is not believed: it would outrank every later one.
    if (Date.parse(keyAt) > inside.sealedAt + CLOCK_MS) return "clock";
    return this.#deps.accounts!.take({ id: accountIdOf(inside.name)!, provider, keyAt, from, replace: inside.replace, value: inside.content.toString("utf8") });
  }

  async #refuse(way: Way, box: WaitingBox, sent: number, why: Refusal, final: boolean): Promise<void> {
    this.#deps.held.noteRefused(box.name, box.from, sent, why, final);
    this.#deps.record({ level: "warn", type: "node_keys.refused", msg: `${box.name} from ${way.called(box.from)} was not taken: ${why}` });
    await way.empty(box);
  }

  /** One name of a press is dealt with, taken or not. */
  #settle(inside: BoxInside): void {
    if (inside.name === TEST_NAME) return;
    const press = this.#presses.get(inside.press.id) ?? { of: inside.press.of, done: new Set<string>(), firstAt: this.#now() };
    press.done.add(inside.name);
    this.#presses.set(inside.press.id, press);
    this.#settlePresses();
  }

  /** After the last name of a press, or a minute after its first, the registry is told once: a name at a time would spend a sign-in on half of them. */
  #settlePresses(): void {
    const now = this.#now();
    for (const [id, press] of this.#presses) if (press.done.size >= press.of || now - press.firstAt >= PRESS_WAIT_MS) this.#presses.delete(id);
    if (this.#presses.size > 0 || !this.#deps.held.untold) return;
    this.#deps.held.told();
    this.#deps.arrived();
  }

  async #privateHalf(): Promise<string> {
    const value = await this.#deps.held.privateHalf();
    if (value === null) {
      this.#pair = "lost";
      throw new NodeKeysError(409, "pair_lost", "this machine's own key pair is no longer in its key store; make a new one and compare the codes again");
    }
    return value;
  }

  // ---- the page

  /** This node's lines in its own heartbeat: names, times and node ids. */
  heartbeat(): Record<string, unknown> {
    return this.peers().length === 0 ? {} : { nodeKeys: { ...this.#lines(), confirmed: this.#deps.held.confirmed() } };
  }
  /** The same for the joined computers, with what waits here for a press. */
  #saysHere(): Record<string, unknown> {
    const { asks, holds, refused } = this.#lines();
    // So many are more than any config names; a longer list wouldn't fit into a visit.
    return { asks: asks.slice(0, 100), holds: holds.slice(0, 100), refused, waits: [...this.#offers.values()].map(({ inside }) => ({ name: inside.name, sent: new Date(inside.sealedAt).toISOString() })) };
  }
  #lines() {
    const names = this.#names();
    const { held } = this.#deps;
    const accounts = this.#deps.accounts?.rows() ?? [];
    const sentOf = (name: string): string | null => (held.takenAt(name) > 0 ? new Date(held.takenAt(name)).toISOString() : null);
    return {
        asks: [...names.filter((row) => this.#here[row.name] === false || (row.name === TEST_NAME && this.#testAsked())).map((row) => row.name), ...accounts.filter((row) => row.state !== "here").map((row) => accountName(row.id))],
        holds: names
          .filter((row) => this.#here[row.name] === true)
          .map((row) => {
            const got = held.row(row.name);
            return { name: row.name, at: got ? new Date(got.at).toISOString() : null, sent: got ? new Date(got.sent).toISOString() : null };
          })
          .concat(accounts.filter((row) => row.state === "here").map((row) => ({ name: accountName(row.id), at: null, sent: row.from === null ? null : sentOf(accountName(row.id)) }))),
        refused: held.refused().map((row) => ({ name: row.name, sent: new Date(row.sent).toISOString(), why: row.why })),
    };
  }

  #code(node: string, half: PublicHalf, self = this.#deps.config().node): Promise<string> {
    const own = this.#deps.held.half();
    if (!own) throw new NodeKeysError(409, "no_pair", "this machine has no key pair yet");
    const id = `${self} ${own.publicKey} ${node} ${half.publicKey}`;
    let code = this.#codes.get(id);
    if (!code) {
      code = pairingCode({ node: self, publicKey: own.publicKey }, { node, publicKey: half.publicKey });
      // Kept, since it costs a third of a second; a key swapped back and forth does not grow it without end.
      if (this.#codes.size >= 16) this.#codes.clear();
      this.#codes.set(id, code);
    }
    return code;
  }

  /**
   * Card TH1: what this node last looked at, for `GET /api/this-machine`: which names it holds (booleans, never a value), when, and whether its key store answered then. Asks nothing
   * of the key store, the bridge or any peer. `at` is null before the first look.
   */
  look(): { here: Record<string, boolean>; at: number | null; store: Trouble } {
    if (this.#hereAt === null && this.#soloAt !== null) return { here: { ...this.#solo }, at: this.#soloAt, store: this.#trouble };
    return { here: { ...this.#here }, at: this.#hereAt, store: this.#trouble };
  }

  #solo: Record<string, boolean> = {};
  #soloAt: number | null = null;
  /** The names this machine holds, looked at without any peer: booleans only, nothing sent, no box, no key store asked. Never throws. */
  async #lookAlone(): Promise<void> {
    try {
      const names = this.#names().filter((row) => row.name !== GOG_CLIENT && row.name !== TEST_NAME).map((row) => row.name);
      const found = await this.#deps.secrets.presence(names);
      if (this.#notifyLiteral() !== null) found[NOTIFY_URL] = true;
      if (this.#names().some((row) => row.name === GOG_CLIENT)) found[GOG_CLIENT] = existsSync(this.#deps.gogClient());
      this.#solo = found;
      this.#soloAt = this.#now();
    } catch (error) {
      this.#note(error);
    }
  }

  async view(): Promise<Record<string, unknown>> {
    this.#soonUntil = this.#now() + LOOK_SOON_FOR_MS;
    this.#storeRetryAt = 0;
    await this.tick();
    const config = this.#deps.config();
    const { held } = this.#deps;
    const session = this.#deps.session();
    const names = this.#names();
    const here = await this.#presence();
    const joined = this.#joinedPeers();
    return {
      node: config.node,
      ready: (session !== null || joined.length > 0) && this.#pair === "ready" && this.#trouble === null,
      why: this.#trouble ? TROUBLE[this.#trouble] : this.#pair === "lost" ? "this machine's own key pair is no longer in its key store" : session || joined.length > 0 ? null : "this computer is not paired",
      pairLost: this.#pair === "lost",
      listing: this.#listing && { ...this.#listing, at: new Date(this.#listing.at).toISOString() },
      names: names.map((row) => {
        const got = held.row(row.name);
        return { ...row, here: here[row.name] === true, received: got ? { from: got.from, at: new Date(got.at).toISOString() } : null };
      }),
      // Card NK3: label and provider, for the owner; the names carry ids only.
      accounts: (this.#deps.accounts?.rows() ?? []).map((row) => ({ ...row, name: accountName(row.id) })),
      removedElsewhere: this.#deps.accounts?.asks() ?? [],
      peers: await Promise.all([...this.peers().map((node) => this.#peerView(session, node, names, here)), ...joined.map((peer) => this.#joinedView(peer, names, here))]),
      offers: [...this.#offers].map(([id, offer]) => this.#offerView(id, offer)),
    };
  }

  async #peerView(session: NodeKeysSession | null, node: string, names: ConfigName[], here: Record<string, boolean>): Promise<Record<string, unknown>> {
    if (!session) return { node, state: "unknown", names: [] };
    const { held } = this.#deps;
    let half: PublicHalf | null;
    let says: PeerSays;
    try {
      [half, says] = await Promise.all([peerHalf(session, node), peerSays(session, node)]);
    } catch {
      return { node, state: "unreachable", names: [] };
    }
    const pinned = held.pinned(node);
    const state = !half ? "no_key" : !pinned ? "unconfirmed" : pinned.publicKey !== half.publicKey ? "changed" : "confirmed";
    return {
      node,
      state,
      code: half && this.#pair === "ready" ? await this.#code(node, half) : null,
      confirmedThere: says.confirmed.includes(this.#deps.config().node),
      speaks: says.speaks,
      lastSeen: says.lastSeen === null ? null : new Date(says.lastSeen).toISOString(),
      names: this.#rows(node, says, names, here),
    };
  }

  /** One of the computers that joined this one: compared by joining, or known by the word of the one that keeps the list. */
  async #joinedView(peer: KeyPeer, names: ConfigName[], here: Record<string, boolean>): Promise<Record<string, unknown>> {
    const said = this.saidBy(peer.id);
    const says = saidOfKeys(said ?? {});
    return {
      node: peer.id,
      name: peer.name,
      state: peer.another ? "another" : "joined",
      code: this.#pair === "ready" && this.#deps.held.half() ? await this.#joinedCode(peer) : null,
      confirmedThere: true,
      speaks: says.speaks,
      lastSeen: says.lastSeen === null ? null : new Date(says.lastSeen).toISOString(),
      letIn: { by: peer.by, at: peer.at, first: this.#deps.held.sentTo(peer.id) === null },
      reached: this.#joinedOk !== false,
      names: this.#rows(peer.id, says, names, here),
    };
  }
  #joinedCode(peer: KeyPeer): Promise<string> {
    return this.#code(peer.id, { kid: peer.id, publicKey: peer.publicKey }, this.#deps.joined!.self()!);
  }
  #offerView(id: string, { inside }: Offer): { id: string; name: string; label: string; from: string; at: string } {
    const account = this.#deps.accounts?.rows().find((row) => row.id === accountIdOf(inside.name));
    return { id, name: inside.name, label: account?.label ?? inside.name, from: this.#joinedPeer(inside.from)?.name ?? "a computer that has left", at: new Date(inside.sealedAt).toISOString() };
  }

  /** Each name as it stands here and there. */
  #rows(node: string, says: PeerSays, names: ConfigName[], here: Record<string, boolean>) {
    const { held } = this.#deps;
    const holds = new Map(says.holds.map((row) => [row.name, row]));
    const asks = new Set(says.asks);
    const known = new Map(names.map((row) => [row.name, row]));
    const accounts = new Map((this.#deps.accounts?.rows() ?? []).map((row) => [accountName(row.id), row]));
    const line = (name: string) => {
      const own = known.get(name);
      const sent = held.sentAt(node, name);
      const refused = sent === null ? undefined : says.refused.find((row) => row.name === name && (row.sent === sent || (UNOPENED.has(row.why) && Math.abs(row.sent - sent) < CLOCK_MS)));
      const lacks = asks.has(name) && !holds.has(name);
      const old = sent !== null && this.#now() - sent > BOX_AGE_MS;
      return {
        name,
        kind: own?.kind ?? null,
        need: own?.need ?? null,
        known: own !== undefined,
        here: here[name] === true || (name === TEST_NAME && own !== undefined),
        there: holds.has(name) ? "has" : lacks ? "lacks" : "not_named",
        ticked: own !== undefined && own.need === "needed" && here[name] === true && lacks && (sent === null || old) && !untickedByDefault(name),
        last:
          sent === null
            ? null
            : {
                at: new Date(sent).toISOString(),
                state: refused ? "refused" : holds.get(name)?.sent === sent ? "received" : says.waits.some((row) => row.name === name && row.sent === sent) ? "asks" : old ? "expired" : "waiting",
                why: refused ? (REFUSALS[refused.why as Refusal] ?? "it was refused there") : null,
              },
      };
    };
    const rows = [
      ...[...new Set([...asks, ...names.map((row) => row.name)])].filter((name) => accountIdOf(name) === null).map(line),
      ...[...new Set([...accounts.keys(), ...asks])].filter((name) => accountIdOf(name) !== null).map((name) => {
        const own = accounts.get(name);
        const row = line(name);
        const here = own?.state === "here";
        const waiting = row.last?.state === "waiting" || row.last?.state === "received";
        return { ...row, need: own ? "needed" : null, known: own !== undefined, here, ticked: here && row.there === "lacks" && !waiting, account: own ? { label: own.label, provider: own.provider } : null };
      }),
    ];
    // What is missing there comes first, then by name.
    rows.sort((a, b) => Number(b.there === "lacks") - Number(a.there === "lacks") || (a.name < b.name ? -1 : 1));
    return rows;
  }

  // ---- the owner's presses (the route has already asked who is pressing)

  #peer(node: string): NodeKeysSession {
    if (!this.peers().includes(node)) throw new NodeKeysError(404, "unknown_node", "this machine's config names no such node");
    const session = this.#deps.session();
    if (!session) throw new NodeKeysError(503, "not_paired", "this computer is not paired");
    return session;
  }

  /** `code` is the one the owner's page showed: a half swapped between the owner's look and the owner's press is refused. */
  confirm(node: string, code: unknown): Promise<void> {
    return this.#alone(async () => {
      const peer = this.#joinedPeer(node);
      if (peer) {
        if (!codesMatch(await this.#joinedCode(peer), code)) throw new NodeKeysError(409, "code_changed", "the code is no longer the one the page showed; look at both machines again");
        this.#deps.joined!.compared(node);
        return this.#deps.record({ level: "info", type: "node_keys.confirmed", msg: `${peer.name} was compared and confirmed on this machine's page` });
      }
      const session = this.#peer(node);
      await this.#privateHalf();
      const half = await peerHalf(session, node);
      if (!half) throw new NodeKeysError(409, "no_key", `${node} has not published a key yet`);
      if (!codesMatch(await this.#code(node, half), code)) throw new NodeKeysError(409, "code_changed", "the code is no longer the one the page showed; look at both machines again");
      this.#deps.held.pin(node, half);
      this.#lookedAt = 0;
      this.#deps.record({ level: "info", type: "node_keys.confirmed", msg: `${node} was confirmed on this machine's page` });
    });
  }

  unconfirm(node: string): Promise<boolean> {
    return this.#alone(async () => {
      if (this.#joinedPeer(node)) throw new NodeKeysError(409, "joined", "that computer belongs with this one; take it away under \"My computers\", and nothing more is sent to it");
      const was = this.#deps.held.unpin(node);
      if (was) this.#deps.record({ level: "info", type: "node_keys.unconfirmed", msg: `${node}'s confirmation was taken away on this machine's page: nothing more is sent to it or taken from it` });
      return was;
    });
  }

  newPair(): Promise<void> {
    return this.#alone(async () => {
      if (this.#deps.held.unreadable) throw new NodeKeysError(409, "state", TROUBLE.state);
      if (this.#deps.known?.()) throw new NodeKeysError(409, "joined", "your other computers know this one by its key, so it can't get a new one while they belong together; under \"My computers\", take the others away or leave them first");
      await this.#deps.held.newPair();
      this.#pair = "ready";
      this.#deps.record({ level: "info", type: "node_keys.pair", msg: "this machine has a new key pair; every other machine is to be confirmed again" });
    });
  }

  send(node: string, request: { code: unknown; names: readonly string[]; replace: boolean }): Promise<{ name: string; result: SendResult }[]> {
    return this.#alone(async () => {
      const names = [...new Set(request.names)];
      if (names.length === 0 || names.length > NAMES_PER_PRESS || names.includes(TEST_NAME)) throw new NodeKeysError(400, "bad_names", "tick at least one name");
      const peer = this.#joinedPeer(node);
      if (peer) {
        const { joined } = this.#deps;
        if (peer.another) throw new NodeKeysError(409, "another", `this isn't the ${peer.name} you sent keys to before; compare the 16 characters on both screens first`);
        if (!codesMatch(await this.#joinedCode(peer), request.code)) throw new NodeKeysError(409, "code_changed", "that computer's key is no longer the one the page showed; look at the page again");
        this.#joinedAt = Math.min(this.#joinedAt, this.#now() - LOOK_IDLE_MS + LOOK_SOON_MS);
        return await this.#send(this.#overList(joined!, joined!.self()!), node, { kid: peer.id, publicKey: peer.publicKey }, names, request.replace);
      }
      const session = this.#peer(node);
      const pinned = this.#deps.held.pinned(node);
      if (!pinned) throw new NodeKeysError(409, "unconfirmed", `${node} has not been confirmed on this machine`);
      const half = await peerHalf(session, node);
      if (!half || half.publicKey !== pinned.publicKey) throw new NodeKeysError(409, "key_changed", `${node}'s key is not the one you confirmed; compare the codes again`);
      if (!codesMatch(await this.#code(node, pinned), request.code)) throw new NodeKeysError(409, "code_changed", "the code is no longer the one the page showed; look at both machines again");
      const says = await peerSays(session, node);
      if (!says.confirmed.includes(this.#deps.config().node)) throw new NodeKeysError(409, "unconfirmed_there", `${node} has not confirmed this machine yet; press Confirm on its page too`);
      return await this.#send(this.#overService(session), node, pinned, names, request.replace);
    });
  }

  /** The made-up name alone (ruling 3), without a confirmation, while both configs ask for it. Its value is made here and kept nowhere. */
  sendTest(node: string): Promise<{ name: string; result: SendResult }[]> {
    return this.#alone(async () => {
      const session = this.#peer(node);
      if (!this.#testAsked()) throw new NodeKeysError(409, "test_not_asked", "this machine's config does not ask for the made-up name");
      const [half, says] = await Promise.all([peerHalf(session, node), peerSays(session, node)]);
      if (!half) throw new NodeKeysError(409, "no_key", `${node} has not published a key yet`);
      if (!says.asks.includes(TEST_NAME)) throw new NodeKeysError(409, "test_not_asked", `${node} does not ask for the made-up name`);
      return await this.#send(this.#overService(session), node, this.#deps.held.pinned(node) ?? half, [TEST_NAME], true);
    });
  }

  async #send(way: Way, node: string, to: PublicHalf, names: readonly string[], replace: boolean): Promise<{ name: string; result: SendResult }[]> {
    const mine = await this.#privateHalf();
    const known = new Map(this.#names().map((row) => [row.name, row]));
    const results = new Map<string, SendResult>();
    const ready: { name: string; kind: KeyKind | "account"; content: Buffer; account?: { provider: string; keyAt: string } }[] = [];
    for (const name of names) {
      const id = accountIdOf(name);
      if (id !== null) {
        const key = this.#deps.accounts?.rows().some((row) => row.id === id) ? await this.#deps.accounts.forBox(id).catch(() => null) : undefined;
        if (key) ready.push({ name, kind: "account", content: Buffer.from(key.value, "utf8"), account: { provider: key.provider, keyAt: key.keyAt } });
        else results.set(name, key === undefined ? "unknown_here" : "missing_here");
        continue;
      }
      const own = known.get(name);
      const content = own ? await this.#content(own) : "unknown_here";
      if (typeof content === "string") results.set(name, content);
      else ready.push({ name, kind: own!.kind, content });
    }
    const press = { id: randomBytes(8).toString("hex"), of: ready.length };
    const sealed: { name: string; nonce: string; box: string; sealedAt: number }[] = [];
    for (const { name, kind, content, account } of ready) {
      const sealedAt = Math.max(this.#now(), (this.#deps.held.sentAt(node, name) ?? 0) + 1);
      const box = await sealBox({ name, node, from: way.self, kind, sealedAt, press, replace, content, ...(account ? { account } : {}) }, mine, to.publicKey);
      if (box.box.length > BOX_MAX_CHARS) results.set(name, "too_large");
      else sealed.push({ name, ...box, sealedAt });
    }
    const called = way.called(node);
    const put = await way.putAll(node, to.kid, sealed, (name, error) => this.#deps.record({ level: "warn", type: "node_keys.not_sent", msg: `${name} could not be sent to ${called} (status ${error.status})` }));
    for (const [i, { name, sealedAt }] of sealed.entries()) {
      results.set(name, put[i] ? "sent" : "failed");
      if (!put[i]) continue;
      this.#deps.held.noteSent(node, name, sealedAt);
      this.#deps.record({ level: "info", type: "node_keys.sent", msg: `${name} was sent to ${called}` });
    }
    return names.map((name) => ({ name, result: results.get(name) ?? "failed" }));
  }

  /** Card NT1: the address of notices to the phone as this machine's config writes it out, or null (a reference, or none). */
  #notifyLiteral(): string | null {
    const url = this.#deps.config().daemon.notify.url;
    return /^https?:\/\//.test(url) ? url : null;
  }

  /** The content for one of this node's own names, or why there is none. */
  async #content(own: ConfigName): Promise<Buffer | SendResult> {
    if (own.name === TEST_NAME) return Buffer.from(randomBytes(24).toString("base64url"));
    try {
      let content: Buffer;
      const literal = own.name === NOTIFY_URL ? this.#notifyLiteral() : null;
      if (literal !== null) return Buffer.from(literal, "utf8");
      if (own.kind === "file") content = await readFile(own.name === GOG_CLIENT ? this.#deps.gogClient() : await this.#deps.secrets.resolve(`env:${own.name}`));
      else content = Buffer.from(await this.#deps.secrets.resolve(`env:${own.name}`), "utf8");
      if (content.length === 0) return "missing_here";
      return content.length > (own.kind === "file" ? FILE_MAX_BYTES : VALUE_MAX_BYTES) ? "too_large" : content;
    } catch {
      return "missing_here";
    }
  }

  /** What waits for a press here, by its id; for the window's words. */
  offer(id: string): { name: string; label: string; from: string } {
    const offer = this.#offers.get(id);
    if (!offer) throw new NodeKeysError(404, "unknown_offer", "that key no longer waits here; look at the page again");
    return this.#offerView(id, offer);
  }
  /** "Take it" or "Keep mine": what a joined computer sent takes the place of the key here, or doesn't. */
  answerOffer(id: string, take: boolean): Promise<{ taken: boolean }> {
    return this.#alone(async () => {
      this.offer(id);
      const { box, inside } = this.#offers.get(id)!;
      const { joined, held } = this.#deps;
      const self = joined?.self() ?? null;
      const peer = this.#joinedPeer(inside.from);
      if (!joined || self === null || !peer) {
        this.#offers.delete(id);
        throw new NodeKeysError(409, "left", "the computer that sent it no longer belongs with this one, so its key isn't taken");
      }
      const way = this.#overList(joined, self);
      this.#joinedAt = 1;
      const why = !take ? "kept" : inside.sealedAt < held.takenAt(inside.name) ? "old" : await this.#refusal(box, inside);
      if (why) {
        this.#offers.delete(id);
        await this.#refuse(way, box, inside.sealedAt, why, why === "kept");
        this.#settle(inside);
        if (!take) return { taken: false };
        throw new NodeKeysError(409, why, `it wasn't taken: ${REFUSALS[why]}`);
      }
      // A key store that is locked throws here, and the key goes on waiting.
      await this.#keep(way, box, inside);
      this.#offers.delete(id);
      return { taken: held.takenAt(inside.name) === inside.sealedAt };
    });
  }

  /** A received name removed from this machine; what `.env` holds is never touched. */
  remove(name: string): Promise<boolean> {
    return this.#alone(async () => {
      const id = accountIdOf(name);
      const gone = id !== null ? ((await this.#deps.accounts?.takeBack(id)) ?? false) : await this.#deps.held.remove(name);
      if (gone) this.#deps.record({ level: "info", type: "node_keys.removed", msg: `${name} was removed from this machine` });
      return gone;
    });
  }

  /** Card NK3: a key typed on this machine for an account the owner removed on another, deleted by a press of its own. */
  deleteAsked(id: string): Promise<boolean> {
    return this.#alone(async () => (await this.#deps.accounts?.deleteAsked(id)) ?? false);
  }
}

/** What a joined computer said, in the form of a heartbeat. */
const beatOf = ({ at, says }: Said): Record<string, unknown> => ({ lastSeen: new Date(at).toISOString(), nodeKeys: says });
