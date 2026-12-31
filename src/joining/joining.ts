/**
 * Whom this computer belongs with, and how it comes to (docs/joining-ceremony.md). Pieces 2 and 3 of docs/joining.md.
 *
 * A computer is one of: single; the one that keeps the list for all; in somebody's list; waiting for the answer to its yes; out (it was taken away, or the list was
 * lost). Which one is on its disk before anybody hears of it. The new one always asks, and only a sealed answer counts: whatever else comes back is no answer.
 *
 * Nothing here decides who may press or who is asking (src/api/joining.ts), and no event carries a code, a key, an address or a device.
 */
import { randomBytes, randomInt } from "node:crypto";
import type { Change, Row, TurnShares, TurnStore } from "../computers/turns.ts";
import { HOST, type Device } from "../tailscale/devices.ts";
import { bytes32, CODE_MS, Door, SLOT, steps, VERSION, type Coming, type Mine } from "./door.ts";
import type { JoinFile } from "./file.ts";
import { alone, begun, COMPUTERS_MAX, GONE_COUNTS_MS, letIn, lookedThrough, newList, PLACE, shows, stands, strike, takeAway, versionOf, writeTurns, type List, type Saw } from "./list.ts";
import { freeName, nameKey, readName } from "./names.ts";
import { BOX_ID, boxOf, Post, type Passed, type Said, type Says, type ToSend } from "./post.ts";
import { codeFor, derive, digest, keyId, publicBytes, readCode, seal, secretOf, shared, slotOf, unseal, wordsOf } from "./seal.ts";

export const TICK_MS = 3_000;
/** A waiting computer, or one that has to say it left, asks this often once it is no longer a matter of moments. */
const SLOW_MS = 60_000;
const SAY_LEFT_FOR_MS = 30 * 24 * 60 * 60_000;
export const WRONG_MAX = 3;
export const WRONG_WAIT_MS = 5 * 60_000;
const KNOCK_MS = 60_000;
const KNOCKS_PER_DEVICE = 10;
/** So many visits at once, then one a second. */
const VISITS_AT_ONCE = 30;
const ASKED_MAX = 30;
/** So many names are remembered with their keys; one more can't be sent to without comparing. */
const NAMES_MAX = 500;
/** After so long without an answer the page offers to leave the one that keeps the list. */
export const SILENT_MS = 24 * 60 * 60_000;

interface Keeper {
  key: string;
  name: string;
  host: string;
  device: string;
}
interface Other {
  place: string;
  name: string;
  key: string;
  device: string | null;
  at: string;
}
type Out = { is: "out"; why: "taken" | "lost"; keeper: Keeper; place: string; places: string[] };
type Is =
  | { is: "single" }
  | { is: "keeper"; list: List }
  | { is: "in"; keeper: Keeper; place: string; others: Other[]; saw: Saw; heard: string }
  | { is: "waiting"; keeper: Keeper; slot: string; proof: string; before: { is: "single" } | Out }
  | Out;
interface Left {
  keeper: Keeper;
  about: string;
  since: string;
  /** Its last turn from then has ended. */
  quiet: boolean;
}
interface State {
  v: 1;
  now: Is;
  left: Left[];
  /** Every device that was ever in a list with this one: nothing pressed on it counts here (docs/joining-ceremony.md, section 5). */
  ever: { id: string; name: string }[];
  wrong: { n: number; until: number };
  /** Which key each name had, also after leaving: under a name that belonged to another key nothing is sent until its owner has compared (section 5). Absent in files from before. */
  names?: Record<string, string>;
}
type Answer = Record<string, unknown>;

/** Another computer in the list, as one that may be sent keys. */
export interface KeyPeer {
  /** Its key id: the same after it left and came back with the same key. */
  id: string;
  name: string;
  publicKey: string;
  at: string;
  /** Who let it in, where this computer has only that one's word for its key; null where the person compared: between the one that keeps the list and any other. */
  by: string | null;
  /** The name belonged to another key here before. */
  another: boolean;
}
/** Sending keys between joined computers, by way of the one that keeps the list (src/node-keys/service.ts asks for it). */
export interface KeyPost {
  /** This computer's own key id; null where it is in no list. */
  self: () => string | null;
  peers: () => KeyPeer[];
  /** One look: says what is here, names what was dealt with, and brings what waits. Throws where the one that keeps the list doesn't answer. */
  look: (asks: { says: Says; done: readonly string[]; have: readonly string[]; all: boolean }) => Promise<{ boxes: Passed[]; more: boolean; said: Record<string, Said> | null }>;
  /** Whether each was taken to be passed on. */
  put: (boxes: readonly ToSend[]) => Promise<boolean[]>;
  /** Its owner has compared the characters: the name belongs to that key now. */
  compared: (id: string) => void;
}

/** In a code's life on the new computer. */
interface Showing {
  code: string;
  S: Buffer;
  slot: string;
  key: string;
  privateKey: string;
  nL: Buffer;
  began: number;
  at: { device: Device; name: string; note: string; w: Buffer; left: boolean }[];
  taken: { keeper: Keeper; D: Buffer; T: Buffer; words: string; told: boolean } | null;
}

export type No =
  | "settings" | "keys" | "tailscale" | "elsewhere" | "not_now" | "full" | "old" | "wrong_code" | "pause" | "over" | "others" | "not_saved" | "none_found" | "unknown" | "unreadable" | "not_yet";
export class JoinError extends Error {
  readonly why: No;
  constructor(why: No) {
    super(why);
    this.why = why;
  }
}

export interface JoiningDeps {
  file: JoinFile;
  /** This computer's pair, made where there is none; null where its key store doesn't open. */
  pair: () => Promise<{ publicKey: string; privateKey: string } | null>;
  devices: { all: () => Promise<Device[]> };
  /** To one of the person's own devices, on 443. Null: no answer, whatever the reason. `body` null asks with a GET. */
  ask: (host: string, path: string, body: Answer | null) => Promise<Answer | null>;
  /** Whether other devices may be asked at all whether onebrowser is there; false until the owner has said yes to it. */
  mayLook: () => boolean;
  /** What this computer calls itself. */
  name: () => string;
  /** The settings divide the turns by a list of their own: that goes first. */
  bySettings: () => boolean;
  takes: () => Record<string, number | "hand">;
  running: () => Record<string, number>;
  turns: () => Pick<TurnShares, "begins" | "alone" | "soon" | "under">;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  steady?: () => number;
  now?: () => number;
}

const text = (value: unknown, max = 100): value is string => typeof value === "string" && value.length <= max;
function sawOf(value: unknown): Saw | null {
  const { list, n, mark } = (value ?? {}) as Partial<Record<keyof Saw, unknown>>;
  return text(list) && text(mark) && Number.isSafeInteger(n) ? { list, n: n as number, mark } : null;
}
function othersOf(value: unknown): Other[] | null {
  if (!Array.isArray(value) || value.length > COMPUTERS_MAX) return null;
  const all = value.map((row): Other | null => {
    const { place, name, key, device, at } = (row ?? {}) as Partial<Record<keyof Other, unknown>>;
    const shown = readName(name);
    return text(place) && shown && publicBytes(key) && text(at) ? { place, name: shown, key: key as string, device: text(device) ? device : null, at } : null;
  });
  return all.every((row) => row !== null) ? all : null;
}

export class Joining {
  readonly #deps: JoiningDeps;
  readonly #steady: () => number;
  readonly #now: () => number;
  readonly #door: Door;
  #state: State;
  /** The file is there and can't be read: nothing is written over it, and nothing is started by it. */
  readonly #unreadable: boolean = false;
  #showing: Showing | null = null;
  #found: { device: Device; name: string }[] = [];
  /** How the last code shown here ended. */
  #ended: "late" | "no" | "not_joined" | null = null;
  /** The turns as last heard from the one that keeps them; for one read or write. */
  readonly #knocks = new Map<string, { c: string; at: number }[]>();
  readonly #visits = new Map<string, { left: number; at: number }>();
  readonly #goneSince = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #busy = false;
  #due = 0;
  #waitingSince: number | null = null;
  readonly #post: Post;

  constructor(deps: JoiningDeps) {
    this.#deps = deps;
    this.#steady = deps.steady ?? (() => performance.now());
    this.#now = deps.now ?? Date.now;
    this.#door = new Door(this.#steady);
    this.#post = new Post(this.#steady, this.#now);
    this.#state = { v: 1, now: { is: "single" }, left: [], ever: [], wrong: { n: 0, until: 0 } };
    try {
      const kept = deps.file.load() as State | null;
      if (kept !== null) {
        if (kept.v !== 1 || !["single", "keeper", "in", "waiting", "out"].includes(kept.now?.is) || !Array.isArray(kept.left) || !Array.isArray(kept.ever) || !kept.wrong) throw new Error("another form");
        this.#state = kept;
      }
    } catch {
      this.#unreadable = true;
      this.#say({ level: "warn", type: "computers.unreadable", msg: "the file that says which computers belong together (joined.json) can't be read, so this computer starts no program turns by it and changes nothing in it" });
    }
    if (this.#state.now.is === "keeper") this.#try(({ now }) => begun((now as { list: List }).list));
  }

  /** The pair, or null where the key store doesn't give it: locked, or not there. */
  async #pair(): Promise<{ publicKey: string; privateKey: string } | null> {
    try {
      return await this.#deps.pair();
    } catch {
      return null;
    }
  }

  /* ------------------------------------------------------------ on disk */

  /** On a copy, on disk, then in force. A throw: nothing has changed. */
  #change(make: (state: State) => void): void {
    if (this.#unreadable) throw new JoinError("unreadable");
    const next = structuredClone(this.#state);
    make(next);
    try {
      this.#deps.file.save(next);
    } catch {
      this.#say({ level: "warn", type: "computers.not_saved", msg: "which computers belong together couldn't be written to this computer's disk, so nothing has changed" });
      throw new JoinError("not_saved");
    }
    this.#state = next;
  }
  /** Where nobody waits for it: tried again at the next look. */
  #try(make: (state: State) => void): boolean {
    try {
      this.#change(make);
      return true;
    } catch {
      return false;
    }
  }
  #say(event: { level: "info" | "warn"; type: string; msg: string }): void {
    try {
      this.#deps.record(event);
    } catch {
      // What was decided stands without its event.
    }
  }
  #remember(state: State, devices: readonly { device: string | null; name: string }[]): void {
    for (const { device, name } of devices) {
      if (!device) continue;
      const known = state.ever.find(({ id }) => id === device);
      if (known) known.name = name;
      else state.ever.push({ id: device, name });
    }
  }

  /* ------------------------------------------------------------ the turns (src/computers/turns.ts) */

  /** The places in order, for the turns: empty where this computer counts alone. */
  places(): readonly string[] {
    const { now } = this.#state;
    if (this.#unreadable) return ["unreadable"];
    if (now.is === "keeper") return now.list.members.map(({ place }) => place);
    if (now.is === "in") return now.others.map(({ place }) => place);
    if (now.is === "out") return now.why === "lost" ? now.places : [now.place];
    return now.is === "waiting" ? ["waiting"] : [];
  }
  self(): string {
    const { now } = this.#state;
    return now.is === "keeper" ? now.list.me : now.is === "in" || now.is === "out" ? now.place : "waiting";
  }
  /** A place's name, for the page. */
  nameOf(place: string): string | null {
    const { now } = this.#state;
    if (now.is === "keeper") return [...now.list.members, ...now.list.gone].find((other) => other.place === place)?.name ?? null;
    return now.is === "in" ? (now.others.find((other) => other.place === place)?.name ?? null) : null;
  }

  /** The key id of one in the list. */
  keyOf(place: string): string | null {
    const { now } = this.#state;
    const key = now.is === "keeper" ? now.list.members.find((other) => other.place === place)?.key : now.is === "in" ? now.others.find((other) => other.place === place)?.key : undefined;
    return key === undefined ? null : keyId(key);
  }

  readonly store: TurnStore = {
    strikes: () => false,
    me: () => {
      const { now } = this.#state;
      const place = this.#unreadable ? null : now.is === "keeper" ? now.list.me : now.is === "in" || (now.is === "out" && now.why === "lost") ? now.place : null;
      return place === null ? null : { id: place, place };
    },
    read: async () => {
      const { now } = this.#state;
      if (now.is === "keeper") return { version: versionOf(now.list), data: structuredClone(now.list.turns) as unknown as Record<string, unknown> };
      return this.#turnsOf(await this.#lookIn({ do: "look" }));
    },
    write: async (version, change) => {
      const { now } = this.#state;
      if (now.is === "keeper") return this.#written(now.list.me, version, change);
      const said = await this.#lookIn({ do: "turns", version, change });
      if (said["wrote"] === false || text(said["wrote"])) return said["wrote"];
      throw new Error("not taken");
    },
  };

  #turnsOf(said: Answer): { version: string; data: Record<string, unknown> } {
    const { version, turns } = said;
    if (!text(version) || typeof turns !== "object" || turns === null) throw new Error("no turns in the answer");
    return { version, data: turns as Record<string, unknown> };
  }

  #written(place: string, version: unknown, change: unknown): string | false {
    let said: "written" | "first" | "wrong" = "wrong";
    this.#change(({ now }) => {
      if (now.is === "keeper") said = writeTurns(now.list, place, version, change);
    });
    if (said === "wrong") throw new Error("not taken");
    const { now } = this.#state;
    if (said === "first" || now.is !== "keeper") return false;
    if (place !== now.list.me) this.#deps.turns().soon();
    return versionOf(now.list);
  }

  /* ------------------------------------------------------------ a visit: the one that asks */

  async #hostOf(keeper: Keeper): Promise<string | null> {
    const there = (await this.#deps.devices.all()).find(({ id, own, self }) => id === keeper.device && own && !self);
    return there && HOST.test(there.host) ? there.host : null;
  }

  /** The sealed answer, or null: no answer. */
  async #visit(keeper: Keeper, wish: Answer): Promise<Answer | null> {
    const [pair, host] = await Promise.all([this.#pair(), this.#hostOf(keeper)]);
    const D = pair && shared(pair.privateKey, keeper.key);
    if (!pair || !host || !D) return null;
    const c = bytes32((await this.#deps.ask(host, "/api/join/knock", {}))?.["c"]);
    if (!c) return null;
    const q = randomBytes(32);
    const key = (way: string): Buffer => derive([D], way, c, q, Buffer.from(pair.publicKey, "base64"), Buffer.from(keeper.key, "base64"));
    const said = await this.#deps.ask(host, "/api/join/visit", { key: pair.publicKey, c: c.toString("base64"), q: q.toString("base64"), sealed: seal(key("visit"), wish, "visit", VERSION) });
    return unseal(key("visit back"), said?.["sealed"], "visit back", VERSION);
  }

  /** As one in the list: what it hears about itself is acted on before anything else. */
  async #lookIn(wish: Answer): Promise<Answer> {
    const { now } = this.#state;
    if (now.is !== "in") throw new Error("not in a list");
    const said = await this.#visit(now.keeper, { ...wish, about: now.place, saw: now.saw });
    // Meanwhile its owner may have had it leave.
    const still = this.#state.now;
    if (!said || said["about"] !== now.place || still.is !== "in" || still.place !== now.place) throw new Error("no answer");
    if (said["you"] === "taken" || said["you"] === "unknown") {
      const why = said["you"] === "taken" ? "taken" : "lost";
      this.#change((state) => {
        state.now = { is: "out", why, keeper: now.keeper, place: now.place, places: now.others.map(({ place }) => place) };
        if (why === "taken") state.left.push({ keeper: now.keeper, about: now.place, since: new Date(this.#now()).toISOString(), quiet: false });
      });
      this.#say({ level: "warn", type: "computers.out", msg: why === "taken" ? `${now.keeper.name} took this computer away from your others: it starts no program turns until you say so on its page` : `${now.keeper.name} no longer knows this computer: it goes on with the program turns it had, and takes no more` });
      throw new Error("out");
    }
    this.#heard(said);
    return said;
  }

  /** The list as it stands now. */
  #heard(said: Answer): void {
    const { now } = this.#state;
    const [saw, others] = [sawOf(said["saw"]), othersOf(said["others"])];
    if (now.is !== "in" || !saw || !others || !others.some(({ place }) => place === now.place)) throw new Error("no list in the answer");
    const heard = new Date(this.#now()).toISOString();
    // Written when something is new, and now and then, so that the page can say after a restart since when nobody answered.
    if (JSON.stringify([saw, others]) !== JSON.stringify([now.saw, now.others]) || Date.parse(heard) - Date.parse(now.heard) > 60 * 60_000) {
      this.#change((state) => {
        state.now = { ...now, saw, others, heard };
        this.#remember(state, others.filter(({ place }) => place !== now.place));
      });
    } else now.heard = heard;
  }

  /* ------------------------------------------------------------ a visit: the one that keeps the list */

  knock(device: string): Answer {
    const now = this.#steady();
    for (const [other, all] of this.#knocks) {
      const fresh = all.filter(({ at }) => now - at < KNOCK_MS);
      if (fresh.length > 0) this.#knocks.set(other, fresh);
      else this.#knocks.delete(other);
    }
    const c = randomBytes(32).toString("base64");
    this.#knocks.set(device, [...(this.#knocks.get(device) ?? []), { c, at: now }].slice(-KNOCKS_PER_DEVICE));
    return { c };
  }

  /** Null: nothing that can be answered, and nothing is said of why. */
  async visit(device: string, body: Answer): Promise<Answer | null> {
    const { key, c, q, sealed } = body;
    const now = this.#steady();
    const bucket = this.#visits.get(device) ?? { left: VISITS_AT_ONCE, at: now };
    bucket.left = Math.min(VISITS_AT_ONCE, bucket.left + (now - bucket.at) / 1_000);
    bucket.at = now;
    this.#visits.set(device, bucket);
    if (bucket.left < 1) return null;
    bucket.left--;
    const knocks = this.#knocks.get(device) ?? [];
    const knock = knocks.findIndex((given) => given.c === c && now - given.at < KNOCK_MS);
    const [A, asked] = [publicBytes(key), bytes32(q)];
    if (knock < 0 || !A || !asked) return null;
    knocks.splice(knock, 1);
    const pair = await this.#pair();
    const D = pair && shared(pair.privateKey, key as string);
    if (!pair || !D) return null;
    const made = (way: string): Buffer => derive([D], way, Buffer.from(c as string, "base64"), asked, A, Buffer.from(pair.publicKey, "base64"));
    const wish = unseal(made("visit"), sealed, "visit", VERSION);
    if (!wish || !text(wish["about"])) return null;
    let answer: Answer;
    try {
      answer = this.#answer(key as string, device, wish["about"], wish);
    } catch {
      // Its disk is full, or the like: no answer is better than a wrong one.
      return null;
    }
    return { sealed: seal(made("visit back"), { about: wish["about"], ...answer }, "visit back", VERSION) };
  }

  /** `about` is a slot or a place, so that an answer about an earlier joining is none about this one. */
  #answer(key: string, device: string, about: string, wish: Answer): Answer {
    if (this.#unreadable) throw new JoinError("unreadable");
    if (wish["do"] === "leave") return this.#leaves(key, about, wish["quiet"] === true);
    const { now } = this.#state;
    if (now.is === "keeper") {
      const saw = sawOf(wish["saw"]);
      if (saw && saw.list === now.list.name && !now.list.gone.some((other) => other.place === about && other.key === key)) {
        const said = shows(structuredClone(now.list), about, saw);
        if (said !== "fine") this.#change((state) => void shows((state.now as { list: List }).list, about, saw));
        if (said === "old") this.#say({ level: "warn", type: "computers.old_copy", msg: "this computer's list of your computers is older than what another has seen, perhaps from a backup: look it through on its page" });
      }
    }
    const { now: is } = this.#state;
    if (is.is !== "keeper") return { you: this.#door.isOpen(about, key) ? "open" : "unknown" };
    const list = is.list;
    if (list.gone.some((other) => other.place === about && other.key === key)) return { you: "taken" };
    const member = list.members.find((other) => other.key === key && other.place !== list.me && (other.place === about || other.slot === about));
    if (!member) return { you: this.#door.isOpen(about, key) ? "open" : list.old ? "wait" : "unknown" };
    if (member.device !== device) {
      this.#change((state) => {
        const its = (state.now as { list: List }).list.members.find(({ place }) => place === member.place)!;
        its.device = device;
        this.#remember(state, [its]);
      });
    }
    const wrote = wish["do"] === "turns" ? { wrote: this.#wroteFor(member.place, wish) } : {};
    const at = (this.#state.now as { list: List }).list;
    const post = wish["do"] === "keys" ? this.#keysFor(at, keyId(key), wish) : wish["do"] === "put" ? { put: this.#putFor(at, keyId(key), wish["boxes"]) } : {};
    return {
      you: "in",
      place: member.place,
      ...wrote,
      ...post,
      saw: stands(at),
      others: at.members.map(({ place, name, key: its, device: on, at: since }) => ({ place, name, key: its, device: on, at: since })),
      version: versionOf(at),
      turns: at.turns,
    };
  }
  /** Null: it can't be taken at all. */
  #wroteFor(place: string, wish: Answer): string | false | null {
    try {
      return this.#written(place, wish["version"], wish["change"]);
    } catch (error) {
      if (error instanceof JoinError) throw error;
      return null;
    }
  }

  /* ------------------------------------------------------------ keys, passed on in boxes nobody here can open */

  /** An old copy passes nothing on: whoever it names may have been taken away since. */
  #passes(list: List): boolean {
    this.#post.only(new Set(list.members.map(({ key }) => keyId(key))));
    return !list.old;
  }
  #keysFor(list: List, who: string, wish: Answer): Answer {
    const ids = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && BOX_ID.test(id)).slice(0, 200) : []);
    const passes = this.#passes(list);
    this.#post.says(who, wish["says"]);
    if (!passes) return { boxes: [], more: false, said: null };
    this.#post.empty(who, ids(wish["done"]));
    return { ...this.#post.waiting(who, ids(wish["have"])), said: wish["all"] === true ? this.#post.said() : null };
  }
  #putFor(list: List, who: string, boxes: unknown): boolean[] {
    const passes = this.#passes(list);
    const here = new Set(list.members.map(({ key }) => keyId(key)));
    return (Array.isArray(boxes) ? boxes.slice(0, 64) : []).map((one) => {
      const box = boxOf(one);
      return passes && box !== null && here.has(box.to) && this.#post.put(who, box);
    });
  }

  /** The others in the list, whoever keeps it. */
  #others(): { name: string; key: string; at: string; byPerson: boolean }[] {
    const { now } = this.#state;
    if (this.#unreadable) return [];
    if (now.is === "keeper") return now.list.members.filter(({ place }) => place !== now.list.me).map(({ name, key, at }) => ({ name, key, at, byPerson: true }));
    return now.is === "in" ? now.others.filter(({ place }) => place !== now.place).map(({ name, key, at }) => ({ name, key, at, byPerson: key === now.keeper.key })) : [];
  }
  /** Each name with its key, once it is seen. Only the person's own comparing gives a name to another key. */
  #noteNames(): void {
    const names = this.#state.names ?? {};
    const fresh = this.#others().filter(({ name, key, byPerson }) => {
      const had = Object.hasOwn(names, nameKey(name)) ? names[nameKey(name)] : undefined;
      return had === undefined ? Object.keys(names).length < NAMES_MAX : had !== key && byPerson;
    });
    if (fresh.length > 0) this.#try((state) => void (state.names = { ...state.names, ...Object.fromEntries(fresh.map(({ name, key }) => [nameKey(name), key])) }));
  }

  readonly keys: KeyPost = {
    self: () => {
      const { now } = this.#state;
      const key = this.#unreadable ? undefined : now.is === "keeper" ? now.list.members.find(({ place }) => place === now.list.me)?.key : now.is === "in" ? now.others.find(({ place }) => place === now.place)?.key : undefined;
      return key === undefined ? null : keyId(key);
    },
    peers: () => {
      const { now } = this.#state;
      const names = this.#state.names ?? {};
      return this.#others().map(({ name, key, at, byPerson }) => {
        const had = Object.hasOwn(names, nameKey(name)) ? names[nameKey(name)] : undefined;
        const another = !byPerson && (had === undefined ? Object.keys(names).length >= NAMES_MAX : had !== key);
        return { id: keyId(key), name, publicKey: key, at, by: byPerson || now.is !== "in" ? null : now.keeper.name, another };
      });
    },
    look: async ({ says, done, have, all }) => {
      const { now } = this.#state;
      const self = this.keys.self();
      const said = now.is === "keeper" && self !== null ? this.#keysFor(now.list, self, { says, done, have, all }) : await this.#lookIn({ do: "keys", says, done, have, all });
      const boxes = (Array.isArray(said["boxes"]) ? said["boxes"] : []).flatMap((one): Passed[] => {
        const { id, from, at } = (one ?? {}) as Partial<Record<keyof Passed, unknown>>;
        const box = boxOf({ ...(one as object), to: "" });
        return box && typeof id === "string" && BOX_ID.test(id) && text(from, 24) && Number.isSafeInteger(at) ? [{ id, from, at: at as number, name: box.name, nonce: box.nonce, box: box.box }] : [];
      });
      const others = said["said"];
      return {
        boxes,
        more: said["more"] === true,
        said: typeof others === "object" && others !== null ? Object.fromEntries(Object.entries(others as Record<string, Said | null>).flatMap(([id, one]) => (id !== self && one && Number.isSafeInteger(one.at) && typeof one.says === "object" && one.says !== null ? [[id, { at: one.at, says: one.says }]] : []))) : null,
      };
    },
    put: async (boxes) => {
      const { now } = this.#state;
      const self = this.keys.self();
      const put = now.is === "keeper" && self !== null ? this.#putFor(now.list, self, boxes) : (await this.#lookIn({ do: "put", boxes }))["put"];
      return boxes.map((_box, i) => Array.isArray(put) && put[i] === true);
    },
    compared: (id) => {
      const other = this.#others().find(({ key }) => keyId(key) === id);
      if (!other) throw new JoinError("unknown");
      this.#change((state) => void (state.names = { ...state.names, [nameKey(other.name)]: other.key }));
    },
  };

  #leaves(key: string, about: string, quiet: boolean): Answer {
    if (this.#door.isOpen(about, key)) this.#door.shut(about, "no");
    const { now } = this.#state;
    if (now.is === "keeper") {
      const { list } = now;
      const place = list.members.find((other) => other.key === key && other.place !== list.me && (other.place === about || other.slot === about))?.place;
      const gone = place ?? list.gone.find((other) => other.key === key && other.place === about)?.place;
      if (place || (gone && quiet && list.turns.rows[gone])) {
        const name = this.nameOf(gone!);
        this.#change((state) => {
          const its = (state.now as { list: List }).list;
          if (place) takeAway(its, place);
          if (quiet) strike(its, gone!);
        });
        if (place) this.#say({ level: "info", type: "computers.left", msg: `${name} left your computers` });
        this.#deps.turns().soon();
      }
      // It asked by its code and may not know its place: from now on it says so itself.
      if (gone) return { you: "left", place: gone };
    }
    return { you: "left" };
  }

  /* ------------------------------------------------------------ letting one in */

  #free(): boolean {
    return this.#showing === null && this.#state.now.is !== "waiting";
  }
  /** Why this computer can't let another in now; null: it can. */
  #cannot(): No | null {
    const { now } = this.#state;
    if (this.#unreadable) return "unreadable";
    if (this.#deps.bySettings()) return "settings";
    if (now.is === "in" || now.is === "out") return "elsewhere";
    if (!this.#free()) return "not_now";
    if (now.is === "keeper" && now.list.old) return "old";
    return now.is === "keeper" && now.list.members.length >= COMPUTERS_MAX ? "full" : null;
  }

  hello(): Answer {
    const { now } = this.#state;
    const name = this.#name();
    if (now.is === "in") return { onebrowser: true, join: VERSION, name, can: "elsewhere", keeper: now.keeper.name };
    return { onebrowser: true, join: VERSION, name, can: this.#cannot() === null ? "yes" : "no" };
  }
  #name(): string {
    const { now } = this.#state;
    const listed = now.is === "keeper" ? this.nameOf(now.list.me) : now.is === "in" ? this.nameOf(now.place) : null;
    return listed ?? readName(this.#deps.name()) ?? "Computer";
  }

  note(device: string, body: Answer): Answer {
    return { ok: this.#cannot() === null && this.#door.leave(device, body) };
  }
  fetch(device: string, body: Answer): Answer {
    return this.#door.fetch(device, body["slot"]);
  }
  back(device: string, body: Answer): Answer {
    this.#door.back(device, body);
    return { ok: true };
  }
  open(device: string, body: Answer): Answer {
    return { ok: this.#door.open(device, body) };
  }
  say(device: string, body: Answer): Answer {
    try {
      this.#door.say(device, body, (who) => this.#join(who));
    } catch {
      // Not written: it says its yes again.
    }
    return { ok: true };
  }

  async #mine(): Promise<Mine> {
    const [pair, devices] = await Promise.all([this.#pair(), this.#deps.devices.all()]);
    if (!pair) throw new JoinError("keys");
    const host = devices.find(({ self, own }) => self && own)?.host;
    if (!host) throw new JoinError("tailscale");
    return { publicKey: pair.publicKey, privateKey: pair.privateKey, host, name: this.#name() };
  }

  /** 4: the code as typed here. */
  async find(typed: unknown): Promise<{ slot: string; name: string }> {
    const why = this.#cannot();
    if (why) throw new JoinError(why);
    if (this.pausedUntil() !== null) throw new JoinError("pause");
    const code = readCode(typed);
    const mine = await this.#mine();
    if (this.pausedUntil() !== null) throw new JoinError("pause");
    // Counted before it is tried, so that ending the program doesn't undo it.
    this.#change((state) => {
      const n = (state.wrong.until > 0 ? 0 : state.wrong.n) + 1;
      state.wrong = { n, until: n >= WRONG_MAX ? this.#now() + WRONG_WAIT_MS : 0 };
    });
    const found = code === null ? null : await this.#door.find(code, mine);
    if (!found) throw new JoinError("wrong_code");
    this.#change((state) => void (state.wrong = { n: 0, until: 0 }));
    const { now } = this.#state;
    return { slot: found.slot, name: now.is === "keeper" ? this.#nameFor(found.name, now.list) : freeName(found.name, [mine.name]) };
  }
  /** Until when no code is taken here (ms), or null. A clock that was set back makes it no longer than five minutes. */
  pausedUntil(): number | null {
    const { until } = this.#state.wrong;
    const now = this.#now();
    return until > now ? Math.min(until, now + WRONG_WAIT_MS) : null;
  }
  #nameFor(name: string, list: List): string {
    return freeName(name, list.members.map((member) => member.name));
  }

  agree(slot: string): void {
    if (this.#cannot() !== null || !this.#door.agree(slot)) throw new JoinError("over");
  }
  cancel(): void {
    this.#door.cancel();
  }
  coming(): Coming | null {
    return this.#door.coming();
  }
  seen(): void {
    this.#door.seen();
  }

  /** 11: this write is the joining. */
  #join(who: { key: string; name: string; device: string; slot: string }): void {
    if (this.#cannot() !== null) throw new JoinError("not_now");
    const at = new Date(this.#now()).toISOString();
    const self = this.#myself;
    if (!self) throw new JoinError("not_now");
    let begins: { id: string; row: Row } | null = null;
    this.#change((state) => {
      if (state.now.is !== "keeper") {
        const list = newList({ key: self.key, name: self.name, device: self.device, at }, this.#row());
        begins = { id: list.me, row: list.turns.rows[list.me]! };
        state.now = { is: "keeper", list };
      }
      const { list } = state.now;
      letIn(list, { key: who.key, name: this.#nameFor(who.name, list), device: who.device, at, slot: who.slot });
      this.#remember(state, [{ device: who.device, name: who.name }]);
    });
    this.#begins(begins);
    this.#say({ level: "info", type: "computers.joined", msg: `${(this.#state.now as { list: List }).list.members.at(-1)!.name} was let in here and is now one of your computers` });
    this.#deps.turns().soon();
  }
  /** Set where a code was typed: writing the list is done in one step, and these are asked for with a wait. */
  #myself: { key: string; name: string; device: string } | null = null;
  async ready(): Promise<void> {
    const [mine, devices] = [await this.#mine(), await this.#deps.devices.all()];
    this.#myself = { key: mine.publicKey, name: mine.name, device: devices.find(({ self }) => self)!.id };
  }

  /** What it holds now, for a list it begins: all that it may start or that still runs. */
  #row(): Pick<Row, "has" | "wants" | "hand"> {
    const [takes, running] = [this.#deps.takes(), this.#deps.running()];
    const wants = Object.fromEntries(Object.entries(takes).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0));
    const has = Object.fromEntries([...new Set([...Object.keys(wants), ...Object.keys(running)])].filter((p) => takes[p] !== "hand").map((p) => [p, Math.max(wants[p] ?? 0, running[p] ?? 0)] as const).filter(([, n]) => n > 0));
    return { has, wants, hand: Object.keys(takes).filter((p) => takes[p] === "hand").sort() };
  }
  #begins(at: { id: string; row: Row } | null): void {
    try {
      if (at) this.#deps.turns().begins(at.id, { n: at.row.at, at: at.row.at, has: at.row.has });
    } catch {
      // Then it listens for some minutes first, as any computer without a history.
    }
  }

  takeAway(place: string): void {
    const { now } = this.#state;
    if (now.is !== "keeper" || !now.list.members.some((member) => member.place === place && place !== now.list.me)) throw new JoinError("unknown");
    const name = this.nameOf(place);
    this.#change((state) => void takeAway((state.now as { list: List }).list, place));
    this.#say({ level: "info", type: "computers.taken_away", msg: `${name} was taken away from your computers; its turns count until it says that the last has ended, or for a good two hours` });
    this.#deps.turns().soon();
  }
  /** An old copy: "That's right". */
  lookedThrough(): void {
    if (this.#state.now.is !== "keeper" || !this.#state.now.list.old) return;
    this.#change((state) => lookedThrough((state.now as { list: List }).list));
    this.#deps.turns().soon();
  }

  /* ------------------------------------------------------------ being let in */

  /** 1: asks the person's own devices, and nobody else's. */
  async look(): Promise<{ can: string[]; elsewhere: string[] }> {
    const { now } = this.#state;
    if (this.#unreadable) throw new JoinError("unreadable");
    if (this.#deps.bySettings()) throw new JoinError("settings");
    if ((now.is !== "single" && now.is !== "out") || this.#door.busy()) throw new JoinError("not_now");
    if (!this.#deps.mayLook()) throw new JoinError("not_yet");
    const devices = (await this.#deps.devices.all()).filter(({ own, self, on, host }) => own && !self && on && HOST.test(host)).slice(0, ASKED_MAX);
    const said = await Promise.all(devices.map(async (device) => ({ device, hello: await this.#deps.ask(device.host, "/api/join/hello", null) })));
    const there = said.flatMap(({ device, hello }) => {
      const name = readName(hello?.["name"]);
      return hello?.["onebrowser"] === true && hello["join"] === VERSION && name ? [{ device, name, can: hello["can"], keeper: readName(hello["keeper"]) }] : [];
    });
    this.#found = there.filter(({ can }) => can === "yes").map(({ device, name }) => ({ device, name }));
    return { can: this.#found.map(({ name }) => name), elsewhere: [...new Set(there.flatMap(({ can, keeper }) => (can === "elsewhere" && keeper ? [keeper] : [])))] };
  }

  /** 2: the code to show. */
  async newCode(): Promise<string> {
    await this.stopShowing();
    const { now } = this.#state;
    if ((now.is !== "single" && now.is !== "out") || this.#door.busy() || this.#unreadable) throw new JoinError("not_now");
    if (this.#deps.bySettings()) throw new JoinError("settings");
    if (this.#found.length === 0) throw new JoinError("none_found");
    const pair = await this.#pair();
    if (!pair) throw new JoinError("keys");
    const [r, nL] = [randomBytes(32), randomBytes(32)];
    const code = await codeFor(pair.publicKey, r);
    const S = await secretOf(code);
    if (this.#showing || this.#door.busy() || (this.#state.now.is !== "single" && this.#state.now.is !== "out")) throw new JoinError("not_now");
    const inside = { key: pair.publicKey, r: r.toString("base64"), name: this.#name(), nL: digest(nL).toString("base64") };
    const at = this.#found.map(({ device, name }) => ({ device, name, w: randomBytes(32), left: false, note: seal(steps.note(S), { ...inside, to: device.host }, "note", VERSION, CODE_MS) }));
    this.#showing = { code, S, slot: slotOf(S), key: pair.publicKey, privateKey: pair.privateKey, nL, began: this.#steady(), at, taken: null };
    this.#ended = null;
    await this.#poll(this.#showing);
    return code;
  }

  /** The code is no longer shown, and its notes are taken back. */
  async stopShowing(): Promise<void> {
    const showing = this.#showing;
    this.#showing = null;
    if (showing) await Promise.all(showing.at.filter(({ device }) => device.id !== showing.taken?.keeper.device).map((one) => this.#takeBack(showing, one)));
    if (showing?.taken) await this.#tell(showing, false);
  }
  async #takeBack(showing: Showing, { device, w, left }: Showing["at"][number]): Promise<void> {
    if (left) await this.#deps.ask(device.host, "/api/join/back", { slot: showing.slot, w: w.toString("base64") });
  }
  #tell(showing: Showing, yes: boolean): Promise<unknown> {
    const { keeper, D, T } = showing.taken!;
    const proof = steps.say(showing.S, D, Buffer.from(showing.key, "base64"), Buffer.from(keeper.key, "base64"), yes, T);
    return this.#deps.ask(keeper.host, "/api/join/say", { slot: showing.slot, yes, proof });
  }

  /** 2 and 7: leaves the notes, asks for the answer, takes the first that is right. */
  async #poll(showing: Showing): Promise<void> {
    if (this.#steady() - showing.began >= CODE_MS) {
      this.#ended = "late";
      if (this.#showing === showing) await this.stopShowing();
      return;
    }
    if (!showing.taken) {
      await Promise.all(
        showing.at.map(async (one) => {
          if (!one.left) return void (one.left = (await this.#deps.ask(one.device.host, "/api/join/note", { slot: showing.slot, note: one.note, back: digest(one.w).toString("base64") }))?.["ok"] === true);
          const said = await this.#deps.ask(one.device.host, "/api/join/fetch", { slot: showing.slot });
          if (said?.["is"] === "answer" && !showing.taken && this.#showing === showing) this.#take(showing, one, said);
        }),
      );
      if (showing.taken) await Promise.all(showing.at.filter(({ device }) => device.id !== showing.taken!.keeper.device).map((other) => this.#takeBack(showing, other)));
    }
    const { taken } = showing;
    if (taken && !taken.told && this.#showing === showing) {
      const [A, B] = [Buffer.from(showing.key, "base64"), Buffer.from(taken.keeper.key, "base64")];
      const sealed = seal(steps.open(showing.S, taken.D, A, B), { nL: showing.nL.toString("base64") }, "open", VERSION, CODE_MS);
      taken.told = (await this.#deps.ask(taken.keeper.host, "/api/join/open", { slot: showing.slot, sealed }))?.["ok"] === true;
    }
  }

  #take(showing: Showing, { device, note }: Showing["at"][number], said: Answer): void {
    const B = publicBytes(said["key"]);
    const D = B && shared(showing.privateKey, said["key"] as string);
    if (!B || !D) return;
    const A = Buffer.from(showing.key, "base64");
    const inside = unseal(steps.answer(showing.S, D, A, B, note), said["sealed"], "answer", VERSION, CODE_MS);
    const [name, nM] = [readName(inside?.["name"]), bytes32(inside?.["nM"])];
    // It has to name the very computer it was fetched from: nobody passes on another's.
    if (!name || !nM || inside!["host"] !== device.host) return;
    const T = steps.transcript(note, A, B, nM, name, device.host, showing.nL);
    showing.taken = { keeper: { key: said["key"] as string, name, host: device.host, device: device.id }, D, T, words: wordsOf(T), told: false };
  }

  /** 10: "Does the other computer show these two words?" On disk before it is said. */
  async answerWords(yes: boolean): Promise<void> {
    const showing = this.#showing;
    const { now } = this.#state;
    if (!showing?.taken?.told || this.#steady() - showing.began >= CODE_MS || (now.is !== "single" && now.is !== "out")) throw new JoinError("over");
    if (!yes) {
      this.#ended = "no";
      return this.stopShowing();
    }
    if (this.#deps.bySettings()) throw new JoinError("settings");
    const { keeper, D, T } = showing.taken;
    const proof = steps.say(showing.S, D, Buffer.from(showing.key, "base64"), Buffer.from(keeper.key, "base64"), true, T);
    this.#change((state) => void (state.now = { is: "waiting", keeper, slot: showing.slot, proof, before: now }));
    this.#showing = null;
    this.#waitingSince = this.#steady();
    this.#due = 0;
    await this.#wait();
  }

  /** Its yes, again and again, until a sealed answer says what became of it. */
  async #wait(): Promise<void> {
    const { now } = this.#state;
    if (now.is !== "waiting") return;
    const { keeper, slot, proof } = now;
    const host = await this.#hostOf(keeper);
    if (!host) return;
    await this.#deps.ask(host, "/api/join/say", { slot, yes: true, proof });
    const said = await this.#visit(keeper, { do: "look", about: slot });
    const still = this.#state.now;
    if (!said || said["about"] !== slot || still.is !== "waiting" || still.slot !== slot) return;
    if (said["you"] === "unknown") {
      this.#change((state) => void (state.now = now.before));
      this.#ended = "not_joined";
      return;
    }
    const [saw, others, turns] = [sawOf(said["saw"]), othersOf(said["others"]), said["turns"] as { n?: unknown } | undefined];
    const place = said["place"];
    if (said["you"] !== "in" || !saw || !others || !text(place) || !others.some((other) => other.place === place && other.key !== keeper.key)) return;
    this.#change((state) => {
      state.now = { is: "in", keeper, place, others, saw, heard: new Date(this.#now()).toISOString() };
      this.#remember(state, [{ device: keeper.device, name: keeper.name }, ...others.filter((other) => other.place !== place)]);
    });
    try {
      if (Number.isSafeInteger(turns?.n)) this.#deps.turns().begins(place, { n: turns!.n as number, at: 0, has: {} });
    } catch {
      // As above: it listens first.
    }
    this.#say({ level: "info", type: "computers.joined", msg: `this computer now belongs with ${keeper.name} and shares its program turns` });
  }

  /** "Use it alone", "Leave", "isn't coming back": at once and without anybody's answer; the other hears of it as soon as it can be reached. */
  alone(): void {
    const { now } = this.#state;
    if (now.is === "single") return;
    if (now.is === "keeper") throw new JoinError("others");
    this.#change((state) => {
      const left = (about: string): void => void state.left.push({ keeper: now.keeper, about, since: new Date(this.#now()).toISOString(), quiet: false });
      if (now.is === "waiting") left(now.slot);
      if (now.is === "in") left(now.place);
      state.now = { is: "single" };
    });
    this.#deps.turns().alone();
    this.#due = 0;
    this.#say({ level: "info", type: "computers.alone", msg: "this computer counts its program turns alone from now on, by its owner's press" });
  }

  /** What it left hears so, until it has answered twice: that it left, and that its last turn has ended. */
  async #sayLeft(): Promise<void> {
    if (this.#state.left.length === 0) return;
    const quiet = Object.values(this.#deps.running()).every((n) => n === 0);
    const old = this.#now() - SAY_LEFT_FOR_MS;
    if (this.#state.left.some((one) => (quiet && !one.quiet) || Date.parse(one.since) < old)) {
      this.#try((state) => void (state.left = state.left.filter((one) => Date.parse(one.since) >= old).map((one) => ({ ...one, quiet: one.quiet || quiet }))));
    }
    for (const { keeper, about, quiet: ended } of [...this.#state.left]) {
      const said = await this.#visit(keeper, { do: "leave", about, quiet: ended });
      if (said?.["you"] !== "left" || said["about"] !== about) continue;
      const place = text(said["place"]) ? said["place"] : about;
      this.#try((state) => {
        const at = state.left.findIndex((one) => one.about === about && one.keeper.key === keeper.key);
        if (at < 0) return;
        if (ended) state.left.splice(at, 1);
        else state.left[at]!.about = place;
      });
    }
  }

  /* ------------------------------------------------------------ whose press counts */

  /** Whether anything pressed on that device counts for nothing here. */
  barred(device: string | null): boolean {
    if (device === null) return this.#state.ever.length > 0 || this.#state.now.is !== "single" || this.#door.any();
    return this.#state.ever.some(({ id }) => id === device) || this.#door.has(device);
  }
  /** Whether that question need be asked at all: on a computer that was never in a list, nothing changes. */
  get asksWhose(): boolean {
    return this.barred(null);
  }
  /** The devices that are in no list with this one now, and still can't press here. */
  formerly(): { id: string; name: string }[] {
    const { now } = this.#state;
    const here = new Set(now.is === "keeper" ? now.list.members.map(({ device }) => device) : now.is === "in" ? [now.keeper.device, ...now.others.map(({ device }) => device)] : now.is === "waiting" ? [now.keeper.device] : []);
    return this.#state.ever.filter(({ id }) => !here.has(id));
  }
  mayPressAgain(device: string): void {
    if (!this.formerly().some(({ id }) => id === device)) throw new JoinError("unknown");
    this.#change((state) => void (state.ever = state.ever.filter(({ id }) => id !== device)));
  }
  /** A new key pair would make this computer a stranger to the others. */
  get keyIsKnown(): boolean {
    return this.#unreadable || this.#state.now.is !== "single" || this.#showing !== null;
  }

  /* ------------------------------------------------------------ now and then */

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref?.();
  }
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async tick(): Promise<void> {
    if (this.#busy || this.#unreadable) return;
    this.#busy = true;
    try {
      if (this.#showing) await this.#poll(this.#showing);
      this.#tidyList();
      this.#countsAlone();
      this.#noteNames();
      const now = this.#steady();
      if (this.#state.now.is === "waiting" && this.#waitingSince === null) this.#waitingSince = now;
      if (this.#state.now.is !== "waiting") this.#waitingSince = null;
      const soon = this.#waitingSince !== null && now - this.#waitingSince < CODE_MS;
      if (now < this.#due) return;
      this.#due = now + (soon ? TICK_MS : SLOW_MS) * (0.9 + randomInt(100) / 1_000);
      await this.#wait();
      await this.#sayLeft();
    } catch {
      // The next look does what this one didn't.
    } finally {
      this.#busy = false;
    }
  }

  /** The one that keeps the list strikes out who is gone, by its own steady clock, begun anew at each start. */
  #tidyList(): void {
    const { now } = this.#state;
    if (now.is !== "keeper") return this.#goneSince.clear();
    const at = this.#steady();
    const { list } = now;
    for (const place of this.#goneSince.keys()) if (!list.turns.rows[place]?.gone) this.#goneSince.delete(place);
    for (const [place, row] of Object.entries(list.turns.rows)) if (row.gone && !this.#goneSince.has(place)) this.#goneSince.set(place, at);
    const over = [...this.#goneSince].filter(([, since]) => at - since >= GONE_COUNTS_MS).map(([place]) => place);
    if (over.length > 0 && this.#try((state) => over.forEach((place) => strike((state.now as { list: List }).list, place)))) this.#deps.turns().soon();
    if (this.#state.now.is === "keeper" && alone(this.#state.now.list) && !this.#state.now.list.old && !this.#door.busy() && this.#try((state) => void (state.now = { is: "single" }))) this.#deps.turns().alone();
  }

  /** That it is single and that its turns count alone are two files. Where the second wasn't written (an end between the two, a full disk) it is made good here. */
  #countsAlone(): void {
    const turns = this.#deps.turns();
    if (this.#state.now.is === "single" && !this.#deps.bySettings() && turns.under !== null && PLACE.test(turns.under)) turns.alone();
  }

  /** For the page: no key, place of a computer aside, no address, no device. */
  view(): Answer {
    const { now, wrong } = this.#state;
    const showing = this.#showing;
    const cannot = this.#cannot();
    return {
      is: this.#unreadable ? "unreadable" : now.is,
      name: this.#name(),
      cannot,
      /** Whether this computer may ask the others at all. */
      looks: this.#deps.mayLook(),
      computers:
        now.is === "keeper" ? now.list.members.map(({ place, name, at }) => ({ id: place, name, at, self: place === now.list.me }))
        : now.is === "in" ? now.others.map(({ place, name, at }) => ({ id: place, name, at, self: place === now.place }))
        : [],
      with: now.is === "in" || now.is === "waiting" || now.is === "out" ? { name: now.keeper.name, page: `https://${now.keeper.host}/`, ...(now.is === "in" ? { heard: now.heard, silent: this.#now() - Date.parse(now.heard) > SILENT_MS } : {}) } : null,
      ...(now.is === "out" ? { why: now.why } : {}),
      ...(now.is === "keeper" ? { old: now.list.old, still: now.list.gone.filter(({ place }) => now.list.turns.rows[place]).map(({ name }) => name) } : {}),
      coming: this.#door.coming(),
      paused: this.pausedUntil(),
      wrong: wrong.n,
      showing: showing ? { code: showing.code, on: showing.at.map(({ name }) => name), endsIn: Math.max(0, CODE_MS - (this.#steady() - showing.began)), asked: showing.taken?.told ? { name: showing.taken.keeper.name, words: showing.taken.words } : null } : null,
      ended: this.#ended,
      formerly: this.formerly(),
    };
  }
}
export { SLOT };
export type { Change };
