/**
 * Card NU5 (docs/new-users-cloud.md): this computer's half of the shared page. Off until somebody types a code here: before that it
 * signs in nowhere and calls nothing. It keeps nothing of an account until the person says yes. After that it holds one standing
 * connection to one document, its own place under the account. The page rings that document (`askedAt`) when it asks or cancels; only then
 * are the open questions read. It answers them with `/api/ask`'s own service and nothing else, and seals the answer to the browser that
 * asked. There is no heartbeat: it says it is there when it starts, when it stops, a few times a day, and when the page asks (`pingAt`).
 * A question and its answer are deleted when a day old: one timer for the oldest one known of, and one look for what became due while
 * this computer was off or cut off.
 * Its place deleted on the page, it forgets the account and every key.
 * It alone decides which browsers may ask. A code is for the first computer that types it, and the yes is said over whose account and
 * which browser ask. A browser removed, here or on the page, is nobody from then on: looked for when the page rings, when a question of
 * its is taken up, and again before the answer is sent.
 * What it keeps here never stops the daemon: a damaged home.json is set aside, and one that others may read is left for its owner and not used.
 *
 * Nothing here logs a question, an answer, an address of an account, a key, a name or a code.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { ASK_MAX, type AskService } from "../ask/index.ts";
import { parseJsonSafely } from "../config/safe-parse.ts";
import type { TurnStore } from "../computers/turns.ts";
import { host } from "../host/index.ts";
import { brief } from "../programs/redact.ts";
import { AUTH_ENDPOINTS, BridgeAuth, BridgeError, BridgeLost } from "../seats/bridge/auth.ts";
import { BridgeFirestore } from "../seats/bridge/firestore.ts";
import {
  ADD_WITHIN_MS, belongs, browserFields, checkHolds, computerFields, deriveCode, directionKeys, hasExactly, isSealed, keyName, makeCheck, makePair, paths,
  privateFrom, privateText, publicOf, QUESTION_KEPT_MS, QUESTION_LIFE_MS, QUESTION_SLOTS, readCode, seal, unseal, wordOf, type Pair,
} from "./seal.js";
import { firestoreWatch, type OpenWatch, type Watch, type WatchedDoc, type WatchEndpoint } from "./watch.ts";

export const YES_WITHIN_MS = 10 * 60_000;
export { ADD_WITHIN_MS };
export const WRONG_TRIES = 5;
export const WRONG_WAIT_MS = 60_000;
export const NAME_MAX = 40;
export const ANSWER_MAX = 100_000;
/** As many browsers as the rules take in a status. */
export const BROWSERS_MAX = 10;
/** The longest command that travels with a next step. */
export const COMMAND_MAX = 200;
/** "Still here", a few times a day. */
export const LAST_SEEN_MS = 6 * 3_600_000;
/** A connection is replaced before its token's hour is out. */
export const RECONNECT_MS = 55 * 60_000;
export const RETRY_MS = 1_000;
export const RETRY_MAX_MS = 60_000;
/** A look at this computer's own clock: a gap longer than this means it slept, and the connection is made again. */
export const CLOCK_MS = 15_000;
export const SLEPT_MS = 60_000;
/** Waited past the day before deleting, for a clock here that runs a little ahead of the cloud's. */
export const OLD_MARGIN_MS = 60_000;
/** After a deletion that didn't go through. */
export const OLD_AGAIN_MS = 10 * 60_000;
/** The page's "are you there" is answered at most this often. */
export const PING_GAP_MS = 5_000;
/** Between two writes of the status: the cloud's rules refuse one within two seconds of the last. */
export const STATUS_REST_MS = 2_100;
const TAKEN_MAX = 500;
const LEAVING_MS = 10_000;

export type HomeSystem = "mac" | "windows" | "linux";
export const systemOf = (platform: NodeJS.Platform): HomeSystem => (platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux");
/** The name offered at the yes: never the machine's host name, which often holds its owner's. */
export const defaultName = (system: HomeSystem, already: number): string => `${{ mac: "Mac", windows: "Windows PC", linux: "Linux computer" }[system]}${already > 0 ? ` ${already + 1}` : ""}`;

export type HomeStore = Pick<BridgeFirestore, "get" | "commit" | "where" | "oldest" | "delete">;

/** `unset`: no shared page is configured. `off`: no account. `confirm`: a code was right; yes or no. `adding`: said yes, the page hasn't finished. */
export interface HomeStatus {
  state: "unset" | "off" | "confirm" | "adding" | "joined";
  page: string | null;
  account?: string;
  /** This computer's name on the page: with `confirm`, the one offered. */
  name?: string;
  /** With `confirm`: this computer already answers this account, and another browser of theirs is asking to. */
  again?: boolean;
  /** How many browsers of the account may ask. */
  browsers: number;
  /** Those browsers, once joined. */
  list?: LetIn[];
  /** With `confirm`: which asking this is; the yes says it back. */
  asked?: string;
  /** With `confirm`: what the asking browser says it is. */
  browser?: string;
  /** After a yes: the word the web page asks about, for as long as it may still be asking. */
  word?: string;
  /** Questions that arrived sealed by nobody this computer knows, or carrying more than a question, and were not read. */
  dropped: number;
  message?: string;
}

/** A browser that may ask: its short name from its key, what it said it is, when it was let in and when it last asked. */
export interface LetIn {
  id: string;
  name: string;
  added: number | null;
  asked: number | null;
}

export interface HomeEvent {
  level: "info" | "warn";
  type: "home.joined" | "home.left" | "home.removed" | "home.browser_removed" | "home.dropped" | "home.error";
  msg: string;
}

export interface HomeDeps {
  /** The shared page's address (`home.page`), or null. */
  page: () => string | null;
  /** `fresh`, where Ask has it, is waited for before `status`, so that the first word after a start is not about yesterday's sign-ins. */
  ask: Pick<AskService, "ask" | "status"> & { fresh?: () => Promise<void> };
  /** Where the files go (`~/.config/onebrowser`). */
  dir: string;
  record?: (event: HomeEvent) => void;
  /** A notice to the owner, where notices are on: a browser was let in. */
  notify?: (title: string, body: string) => void;
  now?: () => number;
  system?: HomeSystem;
  fetch?: typeof fetch;
  /** Waited for, a moment at most, before this computer leaves its account: it gives its turns back while it still can (src/computers/turns.ts). */
  leaving?: () => Promise<void>;
  /** Tests: stand-in addresses of the sign-in and Firestore services. */
  endpoints?: { identity: string; token: string; firestore: string; listen: WatchEndpoint };
  /** Tests: a store and a connection of their own. */
  store?: (projectId: string, auth: BridgeAuth) => HomeStore;
  watch?: OpenWatch;
  retryMs?: number;
  /** In place of `STATUS_REST_MS`, for a test whose database has no rules. */
  statusRestMs?: number;
}

interface Project {
  page: string;
  apiKey: string;
  projectId: string;
}

interface Kept {
  v: 1;
  /** The published page's own web configuration, read from it once. */
  project?: Project;
  account?: { owner: string; email: string };
  key?: { private: string; public: string };
  /** Browsers that may ask, by key name. */
  browsers: Record<string, string>;
  /** What is known of each of them, by the same name. */
  about?: Record<string, { name: string; added: number; asked?: number }>;
  /** The word for the browser last let in, shown until the page has had its time to ask about it. */
  shows?: { word: string; browser: string; at: number };
  name?: string;
  /** This computer's place under the account, once the page has given it one, and its own anonymous account's name there. */
  slot?: string;
  uid?: string;
  joinedAt?: number;
  /** Questions already taken, by the name sealed inside each, so none is asked twice. */
  taken: string[];
  dropped: number;
}

interface Pending {
  join: string;
  checkKey: Awaited<ReturnType<typeof deriveCode>>["checkKey"];
  doc: Record<string, unknown>;
  updateTime: string;
  at: number;
  /** Which asking this is, for a yes to be for this one alone. */
  asked: string;
  project: Project;
}

const empty = (project?: Project): Kept => ({ v: 1, ...(project ? { project } : {}), browsers: {}, taken: [], dropped: 0 });
/** The database's own refusal. A refusal of the sign-in services says nothing about what is in it. */
const denied = (error: unknown): boolean => error instanceof BridgeError && error.service === "firestore" && (error.status === 403 || error.status === 404);
const cleanName = (name: unknown): string => (typeof name === "string" ? name.replace(/\p{C}/gu, "").trim().slice(0, NAME_MAX) : "");
/** What a browser says it is. It writes that itself, so it is a help to the person and no more. */
const browserName = (name: unknown): string => cleanName(name) || "A browser";
const USED = "That code has been used. Make a new one on the page.";

const isText = (value: unknown): boolean => typeof value === "string";
const isNumber = (value: unknown): boolean => typeof value === "number";
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const holds = (...keys: string[]) => (value: unknown): boolean => isObject(value) && keys.every((key) => isText(value[key]));
/** Whether a parsed home.json is something `#save` could have written: anything else would fail later, somewhere less clear. */
function isKept(value: unknown): value is Partial<Kept> {
  if (!isObject(value)) return false;
  const shapes: Record<string, (field: unknown) => boolean> = {
    project: holds("page", "apiKey", "projectId"),
    account: holds("owner", "email"),
    key: holds("private", "public"),
    browsers: (field) => isObject(field) && Object.values(field).every(isText),
    about: (field) => isObject(field) && Object.values(field).every((one) => isObject(one) && isText(one["name"]) && isNumber(one["added"]) && (one["asked"] === undefined || isNumber(one["asked"]))),
    shows: (field) => holds("word", "browser")(field) && isNumber((field as Record<string, unknown>)["at"]),
    taken: (field) => Array.isArray(field) && field.every(isText),
    dropped: isNumber,
    joinedAt: isNumber,
    name: isText,
    slot: isText,
    uid: isText,
  };
  return Object.entries(shapes).every(([key, fits]) => value[key] === undefined || fits(value[key])) && (value["account"] === undefined || value["key"] !== undefined);
}

/** What kind of thing was thrown, without its words: an error's text can quote what it was working on. */
function kindOf(error: unknown): string {
  if (!(error instanceof Error)) return "not an Error";
  const code = (error as { code?: unknown }).code;
  const name = /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error";
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? `${name} ${code}` : name;
}

/** A next step as it travels. A command too long to be one of ours is left off whole: a cut command is another command. */
function nextAsSent<T extends object | null>(next: T): T {
  if (next === null) return next;
  const long = (command: unknown): boolean => command !== undefined && !(typeof command === "string" && command.length <= COMMAND_MAX);
  const { command, then, ...rest } = next as { command?: unknown; then?: { command?: unknown } };
  // The second line means nothing without the first.
  if (long(command)) return rest as T;
  return (then !== undefined && long(then.command) ? { ...rest, ...(command === undefined ? {} : { command }) } : next) as T;
}

export class HomeService {
  readonly #deps: HomeDeps;
  readonly #file: string;
  readonly #authFile: string;
  /** The computer's own anonymous account while the person has not yet said yes: set aside on no, on silence and at the next start. */
  readonly #draftFile: string;
  #kept: Kept;
  #auth: BridgeAuth | null = null;
  #projectSeen: Project | null = null;
  #pending: Pending | null = null;
  #message: string | null = null;
  #wrong = 0;
  #lockedUntil = 0;
  #stopped = false;

  #watch: Watch | null = null;
  #connection = 0;
  #failures = 0;
  #timers = new Map<string, NodeJS.Timeout>();
  #looked = 0;
  #saidHere = false;
  #ping: string | null = null;
  /** The `askedAt` whose questions have been read; undefined before the first look of this run. */
  #rung: string | null | undefined = undefined;
  #lastBeat = 0;
  /** When the status was last written, by the real clock. */
  #wroteAt = 0;
  /** How far this computer's clock is ahead of the cloud's, as the last write told it; null when none has. */
  #ahead: number | null = null;
  /** A home.json that others may read is on the disk: it is set aside before anything is written over it. */
  #refused = false;
  /** When the oldest question known of is a day old, or null when none is known of. */
  #due: number | null = null;
  /** Whether what became due unseen has been looked for, since the start or since the connection was last lost. */
  #swept = false;
  #open: WatchedDoc[] = [];
  #seen = new Set<string>();
  #asking: Promise<void> | null = null;
  #current: { path: string; updateTime: string; cancelled: boolean } | null = null;
  /** What is still to be done: writes not delivered, and questions not yet taken up. Tried on a wait that grows, and when the cloud is heard from. */
  #unsent: { write: () => Promise<unknown>; until: number }[] = [];
  #untaken = new Set<string>();
  #tries = 0;
  #queue: Promise<void> = Promise.resolve();
  /** The status writes, one at a time. */
  #beating: Promise<void> = Promise.resolve();

  constructor(deps: HomeDeps) {
    this.#deps = deps;
    this.#file = join(deps.dir, "home.json");
    this.#authFile = join(deps.dir, "home-auth.json");
    this.#draftFile = join(deps.dir, "home-auth.joining.json");
    this.#kept = this.#read();
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
  #system(): HomeSystem {
    return this.#deps.system ?? systemOf(process.platform);
  }

  #read(): Kept {
    if (!existsSync(this.#file)) return empty();
    let open: ReturnType<typeof host.openToOthers> = null;
    try {
      // The same check as the account file's: it holds this computer's private key.
      open = host.openToOthers(this.#file);
    } catch {
      // No such check is written for this system, or the file can't be looked at: reading it tells.
    }
    if (open !== null) {
      this.#refused = true;
      this.#message = `home.json in onebrowser's settings folder may be read by others, so it wasn't used. Make it yours alone (${open.fix}) and restart onebrowser, or add this computer again with a new code.`;
      this.#deps.record?.({ level: "warn", type: "home.error", msg: `home.json may be read by others (${open.how}); until it is yours alone this computer answers nobody on the shared page` });
      return empty();
    }
    let text: string;
    try {
      text = readFileSync(this.#file, "utf8");
    } catch (error) {
      // Not a fault of what it holds: it stays as it is, and is kept under another name before anything is written in its place.
      this.#refused = true;
      this.#message = "What this computer kept of its account couldn't be opened. Restart onebrowser, or add this computer again with a new code.";
      this.#deps.record?.({ level: "warn", type: "home.error", msg: `home.json could not be opened, so this computer answers nobody on the shared page: ${kindOf(error)}` });
      return empty();
    }
    try {
      const value = parseJsonSafely(text, "home.json");
      if (!isKept(value)) throw new Error("home.json does not hold what it should");
      return { ...empty(), ...value, v: 1 };
    } catch (error) {
      this.#message = "What this computer kept of its account couldn't be read, so it was set aside. Add this computer again: make a new code on the page.";
      this.#setAside("damaged");
      this.#deps.record?.({ level: "warn", type: "home.error", msg: `what this computer kept for the shared page could not be read, so it was set aside and it starts without an account: ${this.#plain(error)}` });
      return empty();
    }
  }

  /** home.json kept under another name, readable by its owner alone. A rename that fails leaves it where it is. */
  #setAside(why: "damaged" | "refused"): void {
    const to = `${this.#file}.${why}-${this.#now()}`;
    try {
      renameSync(this.#file, to);
      chmodSync(to, 0o600);
    } catch {
      // The folder itself is out of order: the next write says so.
    }
  }

  /** An error's words for the log: none of this computer's folders (they carry the login name) and no address. */
  #plain(error: unknown): string {
    const text = error instanceof Error ? error.message : typeof error === "string" ? error : "unknown";
    return brief(text.replaceAll(`${this.#deps.dir}${sep}`, ""));
  }

  /** Written whole, owner-only from its first byte, then moved into place: it holds this computer's private key. */
  #save(): void {
    mkdirSync(this.#deps.dir, { recursive: true, mode: 0o700 });
    if (this.#refused) {
      this.#refused = false;
      this.#setAside("refused");
    }
    const draft = `${this.#file}.writing`;
    writeFileSync(draft, JSON.stringify(this.#kept, null, 2) + "\n", { mode: 0o600 });
    chmodSync(draft, 0o600);
    renameSync(draft, this.#file);
  }

  status(): HomeStatus {
    if (this.#pending && this.#now() - this.#pending.at >= YES_WITHIN_MS) {
      void this.#discard();
      this.#message = "Nobody said yes within ten minutes, so nothing was joined. Make a new code on the page.";
    }
    const page = this.#deps.page();
    const base = { page, browsers: Object.keys(this.#kept.browsers).length, dropped: this.#kept.dropped, ...(this.#message ? { message: this.#message } : {}) };
    if (this.#pending) {
      return { ...base, state: "confirm", asked: this.#pending.asked, account: String(this.#pending.doc["email"]), browser: browserName(this.#pending.doc["browser"]), name: this.#offered(this.#pending), again: !!this.#kept.account };
    }
    const shows = this.#kept.shows && this.#now() - this.#kept.shows.at < ADD_WITHIN_MS ? { word: this.#kept.shows.word } : {};
    if (this.#kept.account) return { ...base, state: this.#kept.slot ? "joined" : "adding", account: this.#kept.account.email, list: this.#list(), ...shows, ...(this.#kept.name ? { name: this.#kept.name } : {}) };
    return { ...base, state: page ? "off" : "unset" };
  }

  #list(): LetIn[] {
    return Object.keys(this.#kept.browsers).map((id) => {
      const about = this.#kept.about?.[id];
      return { id, name: about?.name ?? "A browser", added: about?.added ?? null, asked: about?.asked ?? null };
    });
  }

  #offered(pending: Pending): string {
    const have = (pending.doc["have"] as Record<string, unknown> | undefined)?.[this.#system()];
    return this.#kept.name ?? defaultName(this.#system(), Number(have) || 0);
  }

  #said(message: string): HomeStatus {
    this.#message = message;
    return this.status();
  }

  /* ------------------------------------------------------------ joining */

  /** A code typed on this computer. Right, the answer is `confirm` with the account's address; nothing of it is kept until `answer`. */
  async enter(typed: string): Promise<HomeStatus> {
    this.#message = null;
    this.#pending = null;
    if (!this.#deps.page() && !this.#kept.project) return this.#said("No shared page is set up on this computer yet.");
    if (this.#now() < this.#lockedUntil) return this.#said("Too many wrong codes. Wait a minute, make a new code on the page, and type that one.");
    const code = readCode(typed);
    if (!code) return this.#said("A code is ten letters and numbers, shown on the page as XXXXX-XXXXX.");
    const { join: name, checkKey } = await deriveCode(code);
    let project: Project;
    let store: HomeStore;
    try {
      project = await this.#project();
      store = await this.#signedIn(project);
    } catch (error) {
      return this.#said(this.#reachWords(error));
    }
    let found: Awaited<ReturnType<HomeStore["get"]>>;
    try {
      found = await store.get(paths.join(name));
    } catch (error) {
      if (!denied(error)) return this.#said(this.#reachWords(error));
      found = null;
    }
    const doc = found?.data;
    // An answered join has had its address taken off, so this is looked at first.
    if (doc?.["answer"]) return this.#said(USED);
    if (!found || !doc || typeof doc["owner"] !== "string" || typeof doc["email"] !== "string" || typeof doc["browserKey"] !== "string") return this.#wrongCode();
    if (!(await checkHolds(checkKey, doc["check"], "browser", browserFields(doc)))) return this.#wrongCode();
    if (this.#kept.account && this.#kept.account.owner !== doc["owner"]) return this.#said(`This computer answers ${this.#kept.account.email}. Leave that account first.`);
    this.#wrong = 0;
    // One try: the first computer to type a code has it, so a code read off a screen can't be answered after its owner typed it, or the
    // other way round without the owner being told. The same computer typing it again is the same try.
    const me = this.#auth!.identity!.uid;
    let updateTime = found.updateTime;
    if (doc["claim"] === undefined) {
      try {
        const claimed = await store.commit(paths.join(name), { claim: me }, { mask: ["claim"], updateTime });
        if (!claimed) return this.#said(USED);
        updateTime = claimed.updateTime;
      } catch (error) {
        return this.#said(denied(error) ? "That code has run out or been used. Make a new one on the page." : this.#reachWords(error));
      }
    } else if (doc["claim"] !== me) return this.#said(USED);
    this.#pending = { join: name, checkKey, doc, updateTime, at: this.#now(), asked: randomUUID(), project };
    this.#timer("yes", YES_WITHIN_MS, () => void this.status());
    return this.status();
  }

  #wrongCode(): HomeStatus {
    this.#wrong += 1;
    if (this.#wrong < WRONG_TRIES) return this.#said("That code isn't right, or it has run out. Check it against the page.");
    this.#wrong = 0;
    this.#lockedUntil = this.#now() + WRONG_WAIT_MS;
    return this.#said("Too many wrong codes. Wait a minute, make a new code on the page, and type that one.");
  }

  #reachWords(error: unknown): string {
    const what = error instanceof BridgeError ? "the shared page's cloud did not answer" : "the shared page's part failed on this computer";
    this.#deps.record?.({ level: "warn", type: "home.error", msg: `${what}: ${this.#plain(error)}` });
    return "This computer couldn't reach the page. Check that it is online and try again.";
  }

  /** Yes or no to the account the last code named, with the name the person gave this computer. */
  async answer(yes: boolean, typedName?: string): Promise<HomeStatus> {
    this.status(); // A press that comes too late ends the joining first.
    const pending = this.#pending;
    if (!pending) return this.#message ? this.status() : this.#said("Type the code again.");
    this.#pending = null;
    this.#message = null;
    let store: HomeStore;
    try {
      store = await this.#signedIn(pending.project);
    } catch (error) {
      return this.#said(this.#reachWords(error));
    }
    const computer = this.#auth!.identity!.uid;
    const where = paths.join(pending.join);
    if (!yes) {
      try {
        // The person's address comes off the join with the answer, whether or not the web page is there to delete it.
        await store.commit(where, { computer, answer: "no" }, { mask: ["computer", "answer", "email"], updateTime: pending.updateTime, serverTimestamps: ["answeredAt"] });
      } catch {
        // The page's code runs out by itself.
      }
      await this.#discard();
      return this.#said("Nothing was joined.");
    }
    const owner = String(pending.doc["owner"]);
    const browserKey = String(pending.doc["browserKey"]);
    const browser = await keyName(browserKey);
    let pair = this.#kept.key;
    if (!pair) {
      const made: Pair = await makePair(true);
      pair = { private: await privateText(made), public: await publicOf(made) };
    }
    const name = cleanName(typedName) || this.#offered(pending);
    const keys = await directionKeys(await privateFrom(pair.private), browserKey, { uid: owner, computer, browser });
    const sealedName = await seal(keys.answer, { name }, belongs(owner, computer, pending.join, "name"));
    const system = this.#system();
    const computerCheck = await makeCheck(pending.checkKey, "computer", computerFields({ ...pending.doc, computer, computerKey: pair.public, sealedName, system }));
    const mine = { computer, computerKey: pair.public, sealedName, system, computerCheck, answer: "yes" };
    // A browser that was removed and is let in again: its removal goes first, or it would be refused at its first question.
    if (this.#kept.account && this.#kept.slot) {
      try {
        await store.delete(paths.gone(owner, this.#kept.slot, browser));
      } catch (error) {
        return this.#said(this.#reachWords(error));
      }
    }
    try {
      const written = await store.commit(where, mine, { mask: [...Object.keys(mine), "email"], updateTime: pending.updateTime, serverTimestamps: ["answeredAt"] });
      if (!written) return this.#said(USED);
    } catch (error) {
      if (!denied(error)) return this.#said(this.#reachWords(error));
      await this.#discard();
      return this.#said("That code has run out or been used. Make a new one on the page.");
    }
    // Only now is anything of the account kept.
    const again = !!this.#kept.account;
    this.#kept.project = pending.project;
    this.#kept.account = { owner, email: String(pending.doc["email"]) };
    this.#kept.key = pair;
    // The newest last, and no more than a status can be sealed to: the longest unused are a cleared browser's old keys.
    delete this.#kept.browsers[browser];
    this.#kept.browsers = Object.fromEntries([...Object.entries(this.#kept.browsers).slice(1 - BROWSERS_MAX), [browser, browserKey]]);
    const label = browserName(pending.doc["browser"]);
    const about = { ...this.#kept.about, [browser]: { name: label, added: this.#now() } };
    this.#kept.about = Object.fromEntries(Object.entries(about).filter(([id]) => Object.hasOwn(this.#kept.browsers, id)));
    this.#kept.name = name;
    this.#kept.shows = { word: await wordOf(browserKey, pair.public), browser, at: this.#now() };
    this.#kept.joinedAt ??= this.#now();
    this.#save();
    if (!again) {
      // An account file left from before is set aside, not written over.
      if (existsSync(this.#authFile)) renameSync(this.#authFile, `${this.#authFile}.lost`);
      if (existsSync(this.#draftFile)) renameSync(this.#draftFile, this.#authFile);
      this.#auth = null;
    }
    this.#deps.record?.({ level: "info", type: "home.joined", msg: again ? "another browser of the account was let in" : "this computer was joined to an account on the shared page" });
    this.#deps.notify?.("A browser can now ask this computer", `It says it is ${label}. If that wasn't you, remove it under "Ask from your phone" on onebrowser's own page.`);
    this.#stopped = false;
    if (again && this.#watch) await this.#beat(true).catch((error: unknown) => void this.#reachWords(error));
    else await this.#connect();
    return this.status();
  }

  /** No, or silence: the account made for the joining is closed again, and nothing of the person was kept. */
  async #discard(): Promise<void> {
    this.#pending = null;
    if (this.#kept.account) return;
    const auth = this.#auth;
    this.#auth = null;
    if (auth) await this.#closeAccount(auth);
    rmSync(this.#draftFile, { force: true });
  }

  /** This computer's own anonymous account, closed. It holds nothing; a failure leaves an empty one behind. */
  async #closeAccount(auth: BridgeAuth): Promise<void> {
    const project = this.#kept.project ?? this.#projectSeen;
    if (!project) return;
    try {
      const idToken = await auth.idToken();
      await (this.#deps.fetch ?? fetch)(`${this.#deps.endpoints?.identity ?? AUTH_ENDPOINTS.identity}/accounts:delete?key=${encodeURIComponent(project.apiKey)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // Nothing of the person's is in it.
    }
  }

  /* ------------------------------------------------------------ browsers */

  /** The person's "Remove" on this computer's own page. */
  async removeBrowser(browser: string): Promise<HomeStatus> {
    this.#message = null;
    if (!Object.hasOwn(this.#kept.browsers, browser)) return this.status();
    this.#drop(browser);
    // What is said from now on is no longer sealed to it.
    if (this.#watch) await this.#beat(true).catch((error: unknown) => void this.#reachWords(error));
    return this.status();
  }

  #drop(browser: string): void {
    delete this.#kept.browsers[browser];
    delete this.#kept.about?.[browser];
    if (this.#kept.shows?.browser === browser) delete this.#kept.shows;
    this.#save();
    this.#deps.record?.({ level: "info", type: "home.browser_removed", msg: "a browser was removed: this computer answers it no longer" });
  }

  /** Whether the page holds a removal of this browser from this computer: it is dropped if so. */
  async #dropIfGone(store: HomeStore, browser: string): Promise<void> {
    const account = this.#kept.account;
    const slot = this.#kept.slot;
    if (!account || !slot || !Object.hasOwn(this.#kept.browsers, browser)) return;
    if ((await store.get(paths.gone(account.owner, slot, browser))) && Object.hasOwn(this.#kept.browsers, browser)) this.#drop(browser);
  }

  /** Every browser let in, looked up: after a start or a lost connection, and when the page rings. */
  async #dropGone(): Promise<void> {
    const store = await this.#signedIn(await this.#project());
    for (const browser of Object.keys(this.#kept.browsers)) await this.#dropIfGone(store, browser);
  }

  /* ------------------------------------------------------------ leaving */

  /** The person's "Leave" on this computer's own page. */
  async leave(): Promise<HomeStatus> {
    if (this.#kept.slot) await Promise.race([this.#deps.leaving?.().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, LEAVING_MS).unref())]);
    if (this.#kept.slot) await this.#beat(false).catch(() => undefined);
    await this.#forget("home.left", "This computer no longer answers that account. Remove it on the page too.");
    return this.status();
  }

  async #forget(type: "home.left" | "home.removed", message: string): Promise<void> {
    const auth = this.#auth;
    this.#close();
    if (auth) await this.#closeAccount(auth);
    this.#kept = empty(this.#kept.project);
    this.#save();
    this.#auth = null;
    // The account file is of no more use; it is set aside, not deleted.
    if (existsSync(this.#authFile)) renameSync(this.#authFile, `${this.#authFile}.lost`);
    this.#pending = null;
    this.#message = message;
    this.#open = [];
    this.#seen.clear();
    this.#unsent = [];
    this.#untaken.clear();
    this.#tries = 0;
    this.#saidHere = false;
    this.#ping = null;
    this.#rung = undefined;
    this.#due = null;
    this.#swept = false;
    this.#ahead = null;
    if (type === "home.left") this.#deps.record?.({ level: "info", type: "home.left", msg: "this computer left its account on the shared page" });
    else this.#deps.record?.({ level: "info", type: "home.removed", msg: "this computer was removed on the shared page" });
  }

  /* ------------------------------------------------------------ the cloud */

  async #project(): Promise<Project> {
    const page = this.#deps.page();
    const held = this.#kept.project;
    if (held && (this.#kept.account || !page || held.page === page)) return (this.#projectSeen = held);
    if (this.#projectSeen && this.#projectSeen.page === page) return this.#projectSeen;
    let response: Response;
    let config: { apiKey?: unknown; projectId?: unknown } | null;
    try {
      response = await (this.#deps.fetch ?? fetch)(`${page!.replace(/\/+$/, "")}/__/firebase/init.json`, { signal: AbortSignal.timeout(15_000) });
      config = (response.ok ? await response.json() : null) as { apiKey?: unknown; projectId?: unknown } | null;
    } catch {
      throw new BridgeError("the page", "unreachable");
    }
    if (!config || typeof config.apiKey !== "string" || typeof config.projectId !== "string") throw new BridgeError("the page", response.status, null);
    // Another cloud: an account made in the old one is no use here.
    this.#auth = null;
    rmSync(this.#draftFile, { force: true });
    return (this.#projectSeen = { page: page!, apiKey: config.apiKey, projectId: config.projectId });
  }

  async #signedIn(project: Project): Promise<HomeStore> {
    if (!this.#auth) {
      mkdirSync(this.#deps.dir, { recursive: true, mode: 0o700 });
      const endpoints = this.#deps.endpoints;
      const auth = new BridgeAuth({
        apiKey: project.apiKey,
        file: this.#kept.account ? this.#authFile : this.#draftFile,
        ...(endpoints ? { endpoints: { identity: endpoints.identity, token: endpoints.token } } : {}),
        ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
        ...(this.#deps.now ? { now: this.#deps.now } : {}),
      });
      await auth.signIn();
      this.#auth = auth;
    }
    const auth = this.#auth;
    if (this.#deps.store) return this.#deps.store(project.projectId, auth);
    return new BridgeFirestore({
      projectId: project.projectId,
      region: "",
      idToken: () => auth.idToken(),
      ...(this.#deps.endpoints ? { endpoints: { firestore: this.#deps.endpoints.firestore } } : {}),
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
    });
  }

  /**
   * The document in which the person's computers divide their programs' turns (src/computers/turns.ts). Each write goes only if the document is as it was read, and
   * names only this computer's own row and, with it, one of a removed computer: the rules take nothing else.
   */
  readonly turns: TurnStore = {
    me: () => (this.#kept.account && this.#kept.slot && this.#kept.uid ? { id: this.#kept.uid, place: this.#kept.slot } : null),
    read: async () => {
      const found = await (await this.#signedIn(await this.#project())).get(paths.turns(this.#kept.account!.owner));
      return found && { version: found.updateTime, data: found.data };
    },
    write: async (version, { id, n, lost, mine, strike }) => {
      const store = await this.#signedIn(await this.#project());
      const row = (name: string) => `rows.\`${name}\``;
      const written = await store.commit(
        paths.turns(this.#kept.account!.owner),
        { n, lost, ...(strike ? { struck: strike } : {}), rows: mine ? { [id]: mine } : {} },
        { mask: ["n", "lost", "struck", row(id), ...(strike ? [row(strike)] : [])], ...(version === null ? { exists: false } : { updateTime: version }) },
      );
      return written ? written.updateTime : false;
    },
  };

  /* ------------------------------------------------------------ the connection */

  /** Called once at start: a computer that was never joined does nothing at all. */
  async start(): Promise<void> {
    this.#stopped = false;
    this.#swept = false;
    rmSync(this.#draftFile, { force: true });
    if (this.#kept.account) await this.#connect();
  }

  /** On the daemon's way down: say so once, then close. */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    if (this.#kept.slot && this.#auth) await Promise.race([this.#beat(false).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 3_000).unref())]);
    this.#close();
  }

  #timer(name: string, ms: number, run: () => void, repeat = false): void {
    this.#clear(name);
    const timer = repeat ? setInterval(run, ms) : setTimeout(run, ms);
    timer.unref();
    this.#timers.set(name, timer);
  }
  #clear(name: string): void {
    const timer = this.#timers.get(name);
    if (timer) clearTimeout(timer);
    this.#timers.delete(name);
  }

  #close(): void {
    this.#connection += 1;
    this.#watch?.close();
    this.#watch = null;
    for (const name of [...this.#timers.keys()]) this.#clear(name);
  }

  /** Events of a connection are taken one after another; asking runs beside them, so a cancel is heard. */
  #enqueue(work: () => Promise<void>): void {
    this.#queue = this.#queue.then(work).catch((error: unknown) => void this.#reachWords(error));
  }

  async #connect(): Promise<void> {
    const account = this.#kept.account;
    if (!account || this.#stopped) return;
    this.#close();
    const connection = this.#connection;
    try {
      const project = await this.#project();
      await this.#signedIn(project);
      const auth = this.#auth!;
      await auth.refreshNow();
      const open = this.#deps.watch ?? firestoreWatch(this.#deps.endpoints?.listen);
      const watch = await open(
        { projectId: project.projectId, token: await auth.idToken() },
        {
          docs: (name, docs) => {
            if (connection !== this.#connection || name !== "me") return;
            this.#enqueue(async () => {
              await this.#mine(docs);
              if (connection === this.#connection) this.#failures = 0;
            });
          },
          ended: (why) => {
            if (connection === this.#connection) this.#retry(why);
          },
        },
      );
      if (connection !== this.#connection || this.#stopped) return watch.close();
      this.#watch = watch;
      watch.add("me", { parent: `users/${account.owner}`, collection: "computers", field: "account", value: auth.identity!.uid });
      this.#looked = this.#now();
      this.#timer("hour", RECONNECT_MS, () => void this.#connect());
      this.#timer("clock", CLOCK_MS, () => this.#checkClock(), true);
      // A connection replaced takes its timers with it: this one's time is kept.
      if (this.#due !== null) this.#sweepAt(this.#due);
      if (!this.#kept.slot) {
        const left = (this.#kept.joinedAt ?? this.#now()) + ADD_WITHIN_MS - this.#now();
        this.#timer("add", Math.max(0, left), () =>
          this.#enqueue(async () => {
            if (this.#kept.account && !this.#kept.slot) await this.#forget("home.left", "The web page didn't finish adding this computer. Make a new code there.");
          }),
        );
      }
    } catch (error) {
      if (connection !== this.#connection) return;
      if (error instanceof BridgeLost) await this.#forget("home.removed", "This computer's account was closed. Make a new code on the page to join again.");
      else this.#retry(error);
    }
  }

  #checkClock(): void {
    const slept = this.#now() - this.#looked > SLEPT_MS;
    this.#looked = this.#now();
    if (slept) {
      this.#swept = false;
      void this.#connect();
      return;
    }
    // "Still here": reckoned from the last time it was said. A timer of six hours would start again with each new connection, and never ring.
    if (this.#kept.slot && this.#saidHere && this.#now() - this.#lastBeat >= LAST_SEEN_MS) {
      this.#lastBeat = this.#now();
      this.#enqueue(() => this.#beat(true));
    }
  }

  /** The connection is gone: made again after a wait that grows while it keeps failing. */
  #retry(why: unknown): void {
    this.#close();
    this.#swept = false;
    if (this.#stopped || !this.#kept.account) return;
    const what = typeof why === "string" || why instanceof BridgeError ? "the connection to the shared page's cloud ended" : "the shared page's connection failed on this computer";
    if (this.#failures === 0) this.#deps.record?.({ level: "warn", type: "home.error", msg: `${what}: ${this.#plain(why)}` });
    const base = this.#deps.retryMs ?? RETRY_MS;
    const wait = Math.min(base * 2 ** this.#failures, Math.max(base, RETRY_MAX_MS));
    this.#failures += 1;
    this.#timer("retry", wait, () => void this.#connect());
  }

  /** This computer's own place, as the connection sees it. Empty before the page has made it, and after it was deleted. */
  async #mine(docs: WatchedDoc[]): Promise<void> {
    const account = this.#kept.account;
    if (!account) return;
    const mine = docs[0];
    if (!mine) {
      if (this.#kept.slot) await this.#forget("home.removed", "This computer was removed on the page. Make a new code there to join again.");
      return;
    }
    const slot = mine.path.split("/").at(-1)!;
    const uid = this.#auth?.identity?.uid;
    if (slot !== this.#kept.slot || (uid && uid !== this.#kept.uid)) {
      // A first place is the page's yes to the word.
      if (!this.#kept.slot) delete this.#kept.shows;
      this.#kept.slot = slot;
      if (uid) this.#kept.uid = uid;
      this.#save();
      this.#clear("add");
    }
    const ping = typeof mine.data["pingAt"] === "string" ? mine.data["pingAt"] : null;
    // Before anything is sent or asked. A failure here holds nothing up: each question looks again for itself.
    if (!this.#swept || (ping && ping !== this.#ping)) {
      const had = Object.keys(this.#kept.browsers).length;
      await this.#dropGone().catch((error: unknown) => void this.#reachWords(error));
      if (this.#saidHere && Object.keys(this.#kept.browsers).length < had) await this.#beat(true);
    }
    await this.#flush();
    if (!this.#swept) await this.#sweep();
    if (!this.#saidHere) {
      this.#saidHere = true;
      // Set before the words are sealed, so that a look at the clock in between does not say it twice.
      this.#lastBeat = this.#now();
      this.#ping = ping;
      await this.#beat(true);
    } else if (ping && ping !== this.#ping) {
      this.#ping = ping;
      const wait = this.#lastBeat + PING_GAP_MS - this.#now();
      if (wait > 0) this.#timer("ping", wait, () => this.#enqueue(() => this.#beat(true)));
      else await this.#beat(true);
    }
    const rung = typeof mine.data["askedAt"] === "string" ? mine.data["askedAt"] : null;
    if (rung !== this.#rung) await this.#look(account.owner, slot, rung);
  }

  /** The bell rang, or this connection found it had rung while nobody was listening: the open questions, read once. */
  async #look(owner: string, slot: string, rung: string | null): Promise<void> {
    if (rung === null) {
      // The page has never asked: there is nothing to read.
      this.#rung = null;
      return;
    }
    let open: WatchedDoc[];
    try {
      const store = await this.#signedIn(await this.#project());
      open = await store.where(paths.computer(owner, slot), "questions", "status", "open", QUESTION_SLOTS.length);
    } catch (error) {
      // Made again, and the new connection looks again: a question is not left waiting for the next ring.
      return this.#retry(error instanceof Error ? error : "the questions could not be read");
    }
    this.#rung = rung;
    // Something was asked no later than now.
    if (this.#due === null) this.#sweepAt(this.#now() + QUESTION_KEPT_MS + OLD_MARGIN_MS);
    await this.#questions(open);
  }

  #sweepAt(due: number): void {
    this.#due = due;
    this.#timer("old", Math.max(0, due - this.#now()), () => this.#enqueue(() => this.#sweep()));
  }

  /** Deletes this computer's questions that are a day old, oldest first, and sets the one timer for the next. */
  async #sweep(): Promise<void> {
    const account = this.#kept.account;
    const slot = this.#kept.slot;
    if (!account || !slot || this.#stopped) return;
    this.#swept = true;
    this.#due = null;
    this.#clear("old");
    const place = paths.computer(account.owner, slot);
    try {
      const store = await this.#signedIn(await this.#project());
      // No more than there are places, whatever the database says.
      for (let left = QUESTION_SLOTS.length; left > 0; left -= 1) {
        const found = await store.oldest(place, "questions", "askedAt");
        if (!found) return;
        const due = Date.parse(String(found.data["askedAt"])) + QUESTION_KEPT_MS + OLD_MARGIN_MS;
        if (due > this.#now()) return this.#sweepAt(due);
        await store.delete(paths.question(account.owner, slot, found.path.split("/").at(-1)!));
      }
    } catch (error) {
      // Refused (a newer question took the place, or a clock here runs ahead) or not reached.
      if (!denied(error)) this.#reachWords(error);
      this.#sweepAt(this.#now() + OLD_AGAIN_MS);
    }
  }

  /** The questions that are open now. The one being answered, gone from them, was cancelled. */
  async #questions(docs: WatchedDoc[]): Promise<void> {
    this.#open = docs;
    const current = this.#current;
    if (current && !docs.some((d) => d.path === current.path && d.updateTime === current.updateTime)) current.cancelled = true;
    await this.#flush();
    this.#next();
  }

  #next(): void {
    if (this.#asking || !this.#kept.account) return;
    const found = this.#open.find((d) => !this.#seen.has(`${d.path}@${d.updateTime}`));
    if (!found) return;
    this.#seen.add(`${found.path}@${found.updateTime}`);
    if (this.#seen.size > TAKEN_MAX) this.#seen.delete(this.#seen.values().next().value!);
    this.#asking = this.#take(found)
      .catch((error: unknown) => void this.#reachWords(error))
      .finally(() => {
        this.#asking = null;
        this.#current = null;
        this.#next();
      });
  }

  /** What is in hand or in the queue, done (tests wait for it). */
  async idle(): Promise<void> {
    do {
      await this.#queue;
      await this.#asking;
    } while (this.#asking);
    await this.#queue;
  }

  /** Answers that could not be written when they were ready, and questions that could not be taken up: done now. */
  async #flush(): Promise<void> {
    const held = this.#untaken.size > 0;
    for (const key of this.#untaken) this.#seen.delete(key);
    this.#untaken.clear();
    // Nothing is kept past the question's day: by then the question is deleted, and there is nobody to tell.
    for (const { write, until } of this.#unsent.splice(0)) if (this.#now() < until) await this.#send(write, until);
    // A new connection clears the timer and may bring no new look at the questions.
    if (held) this.#next();
  }
  async #send(write: () => Promise<unknown>, until: number): Promise<void> {
    try {
      await write();
      this.#tries = 0;
    } catch (error) {
      // Refused: the question was withdrawn or replaced. Anything else, a sign-in that could not be renewed among it: kept, and tried again.
      if (denied(error)) return;
      this.#unsent.push({ write, until });
      this.#againSoon();
    }
  }
  /** Not left to the next new connection, which may be most of an hour away. */
  #againSoon(): void {
    if (this.#timers.has("again")) return;
    const base = this.#deps.retryMs ?? RETRY_MS;
    const wait = Math.min(base * 2 ** this.#tries, Math.max(base, RETRY_MAX_MS));
    this.#tries += 1;
    this.#timer("again", wait, () => {
      this.#clear("again");
      this.#enqueue(() => this.#flush());
    });
  }

  async #keys(owner: string, browser: string) {
    if (!Object.hasOwn(this.#kept.browsers, browser)) return null;
    return directionKeys(await privateFrom(this.#kept.key!.private), this.#kept.browsers[browser]!, { uid: owner, computer: this.#auth!.identity!.uid, browser });
  }

  /**
   * "I am here" (`up`), or "I am stopping". One at a time: an older one still being sealed would otherwise land on a newer one, and put a
   * removed browser back into what is said.
   */
  #beat(up: boolean): Promise<void> {
    const next = this.#beating.catch(() => undefined).then(() => this.#beatNow(up));
    this.#beating = next;
    return next;
  }

  /** The name and what Ask would say are sealed to each browser. */
  async #beatNow(up: boolean): Promise<void> {
    // At most three seconds (Ask holds to that). When stopping, what is ready no longer matters.
    if (up) await this.#deps.ask.fresh?.();
    const account = this.#kept.account;
    const slot = this.#kept.slot;
    if (!account || !slot || !this.#auth) return;
    const { ready, next } = this.#deps.ask.status();
    const computer = this.#auth.identity!.uid;
    const sealed: Record<string, unknown> = {};
    for (const browser of Object.keys(this.#kept.browsers)) {
      const keys = await this.#keys(account.owner, browser);
      sealed[browser] = await seal(keys!.answer, { name: this.#kept.name, ready, next: nextAsSent(next), list: this.#list() }, belongs(account.owner, computer, "status", "status"));
    }
    const store = await this.#signedIn(await this.#project());
    const rest = this.#deps.statusRestMs ?? STATUS_REST_MS;
    const waited = (ms: number) => new Promise<void>((done) => (ms > 0 ? void setTimeout(done, ms) : done()));
    await waited(this.#wroteAt + rest - Date.now());
    this.#lastBeat = this.#now();
    const write = () => store.commit(paths.status(account.owner, slot), { up, ready: up && ready !== null, sealed }, { serverTimestamps: ["lastSeen"] });
    // Refused just after a start, when the last run's status was written a moment ago: once more, after the rest.
    const written = await write().catch(async (error: unknown) => {
      if (!denied(error)) throw error;
      await waited(rest);
      return write();
    });
    this.#wroteAt = Date.now();
    // The write's time is the cloud's clock: the only other clock this computer sees.
    const cloud = /^\d{4}-\d\d-\d\dT/.test(written?.updateTime ?? "") ? Date.parse(written!.updateTime) : Number.NaN;
    if (Number.isFinite(cloud)) this.#ahead = this.#now() - cloud;
  }

  /**
   * What to say of a question that is not taken because its sealed time is more than ten minutes from this computer's. The cloud's stamp on it and the
   * cloud's clock (read off a status write made for it) only choose the words: whose clock is off, or that it is old.
   */
  async #whyOld(cloudAskedAt: unknown): Promise<string> {
    const old = "That question was more than ten minutes old when your computer saw it. Ask it again.";
    this.#ahead = null;
    await this.#beat(true).catch(() => undefined);
    const ahead = this.#ahead as number | null;
    if (ahead === null || !(this.#now() - ahead - Date.parse(String(cloudAskedAt)) <= QUESTION_LIFE_MS)) return old;
    if (Math.abs(ahead) <= QUESTION_LIFE_MS / 2) return "This device's clock seems to be off. Set it to the right time and ask again.";
    const off = `about ${Math.round(Math.abs(ahead) / 60_000)} minutes ${ahead > 0 ? "ahead" : "behind"}`;
    this.#deps.record?.({ level: "warn", type: "home.error", msg: `this computer's clock is ${off} of the cloud's: a question from the shared page was not taken` });
    return `The clock on ${this.#kept.name ?? "your computer"} is ${off}, so it can't tell how old a question is, and it didn't take yours. Set that computer's date and time to automatic, then ask again.`;
  }

  /**
   * One question. It must open with the key of a browser this computer let in, for this person, this computer and this place, and hold a
   * question and nothing else; anything else is dropped unread and counted. All that reaches Ask is the question's words.
   */
  async #take(found: WatchedDoc): Promise<void> {
    const owner = this.#kept.account!.owner;
    const id = found.path.split("/").at(-1)!;
    const computer = this.#auth!.identity!.uid;
    const data = found.data;
    const stamped = Date.parse(String(data["askedAt"]));
    const until = (Number.isFinite(stamped) ? stamped : this.#now()) + QUESTION_KEPT_MS;
    const from = typeof data["browser"] === "string" ? data["browser"] : "";
    const removed = (): boolean => !Object.hasOwn(this.#kept.browsers, from);
    let store: HomeStore;
    try {
      store = await this.#signedIn(await this.#project());
      await this.#dropIfGone(store, from);
    } catch (error) {
      // Not taken up yet: it is looked at again while its day lasts, so that it is not left without an answer.
      if (this.#now() < until) {
        this.#untaken.add(`${found.path}@${found.updateTime}`);
        this.#againSoon();
      }
      throw error;
    }
    const at = paths.question(owner, this.#kept.slot!, id);
    let keys: Awaited<ReturnType<typeof directionKeys>> | null = null;
    let asked: { id: string; text: string; askedAt: number } | null = null;
    const finish = async (status: "done" | "error", reply: Record<string, unknown> | null): Promise<void> => {
      const answer = reply && keys && asked ? { answer: await seal(keys.answer, { id: asked.id, ...reply }, belongs(owner, computer, id, "answer")) } : {};
      await this.#send(async () => {
        // Looked at when it is written, which may be long after, and whether or not the page's ring got here: a removed browser gets no
        // words, only that it is over. A look that fails is tried again with the write.
        await this.#dropIfGone(store, from);
        const sent = removed() ? { status: "error" } : { ...answer, status };
        return store.commit(at, sent, { mask: Object.keys(sent), updateTime: found.updateTime, serverTimestamps: ["answeredAt"] });
      }, until);
    };
    const refused = (message: string) => finish("error", { ok: false, failure: "failed", message });
    const current = { path: found.path, updateTime: found.updateTime, cancelled: false };
    const over = () => current.cancelled || this.#kept.account?.owner !== owner;
    const gone = () => over() || removed();
    try {
      const plain = hasExactly(data, ["browser", "question", "status", "askedAt"]) && typeof data["browser"] === "string" && isSealed(data["question"]);
      keys = plain ? await this.#keys(owner, data["browser"] as string) : null;
      const opened = keys ? await unseal(keys.question, data["question"] as never, belongs(owner, computer, id, "question")) : null;
      asked =
        hasExactly(opened, ["id", "text", "askedAt"]) && typeof opened.id === "string" && opened.id.length > 0 && opened.id.length <= 64 && typeof opened.text === "string" && typeof opened.askedAt === "number"
          ? (opened as { id: string; text: string; askedAt: number })
          : null;
      if (!asked || !asked.text.trim() || asked.text.length > ASK_MAX) {
        this.#kept.dropped += 1;
        this.#save();
        this.#deps.record?.({ level: "warn", type: "home.dropped", msg: "a question that none of this computer's browsers sealed, or that carried more than a question, was not read" });
        return await finish("error", null);
      }
      if (this.#kept.taken.includes(asked.id)) return await refused("Your computer had already taken that question. Ask it again.");
      // The time inside the seal decides, and nothing the cloud says: an old question put back under a fresh stamp stays old.
      const outOfTime = Math.abs(this.#now() - asked.askedAt) > QUESTION_LIFE_MS;
      // Written down before anything is asked, and for one that is refused too: whatever happens next, it is not asked later. One sealed for a time
      // still to come would otherwise run when it was put back then.
      this.#kept.taken = [...this.#kept.taken, asked.id].slice(-TAKEN_MAX);
      const about = this.#kept.about?.[from];
      if (about) about.asked = this.#now();
      this.#save();
      if (outOfTime) return await refused(await this.#whyOld(data["askedAt"]));
      this.#current = current;
      const outcome = await this.#deps.ask.ask(asked.text.trim(), { cancelled: gone });
      if (over()) return;
      if (removed()) return await finish("error", null);
      if (outcome.ok) {
        const answer = outcome.answer.slice(0, ANSWER_MAX);
        await finish("done", { ok: true, answer, links: outcome.links, by: outcome.by.name, complete: outcome.complete && answer.length === outcome.answer.length });
      } else {
        await finish("error", { ok: false, failure: outcome.failure, message: outcome.message, next: nextAsSent(outcome.next) });
      }
    } catch (error) {
      // Whatever threw, the page is told: a question is not left waiting for an answer that will not come.
      this.#deps.record?.({ level: "warn", type: "home.error", msg: `a question from the shared page failed on this computer: ${kindOf(error)}` });
      if (!over()) await refused("Your computer couldn't answer that: something went wrong on it. Ask it again.").catch(() => finish("error", null));
    }
  }
}
