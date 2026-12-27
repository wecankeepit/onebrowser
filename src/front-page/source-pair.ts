/**
 * Card LN1 / LN1d (contract multi-node §14.8): a source of a page is read by the node that can read it, for the node that makes the page.
 *
 * **One reason only: `held_elsewhere`.** The node holding a page's job (the *asker*) has a source whose identity another living node holds. With
 * `front_page.source_pair` on it writes an **ask** into the owner's own Firestore, `bridge/v1/sourceAsks/{page}.{day}.{source}`, once, and never changes
 * it. The node that holds the identity (the *answerer*) reads the listing with its own profile, pacing, counts and walls, makes the one model call the asker
 * would have made, and writes the **answer**, `bridge/v1/sourceAnswers/{same id}`: the source's *output* (the text and links the page itself shows for it),
 * never the page's text. The asker imports it as the day's output for that source.
 *
 * **One write decides who reads (LN1d).** The answer document is created, never replaced: whoever creates it first owns the day's read of that source.
 * The answerer's *claim* is `{status: queued}`, written right before the read, once its queue lets it through, and only if the ask still stands (its time
 * is not up), the identity is still usable and no answer exists. The asker's *withdrawal* is `{status: withdrawn}` on the same document. Whichever is
 * created first wins; the other finds the document there. Only an asker that won the withdrawal reads the source itself; one that lost takes the answer.
 *
 * **Nothing waits.** The page's run asks, goes on, ends and publishes as it would. The answer is taken afterwards, at the runner's tick, and the day is
 * published again. The ask stands `ASK_STAND_MS`; a claim not finished within `CLAIM_LIMIT_MS` is given up for dead (the asker reads itself, one double
 * visit being accepted); a finished ask is looked at no more. **Card LN1e:** the answerer's own limit (`CLAIM_ANSWER_MS`) is counted on the wall clock too (a look every
 * `CLAIM_WALL_CHECK_MS`), because a machine that sleeps stops the timer; the time of a claim is noted by the machine that made it, in its own file, and a restart counts from
 * that (the older of that and the server's stamp), never from the stamp alone; without the note a claim is not read again.
 *
 * **What crosses** is the output's named fields and, for a failure, one fixed word (`wall`, `sign_in`, `failed`), never text: a page's address can sit in a
 * failure's words. **Not here:** `refused_here`, the capture (RS2), candidates ranked. The ask names the identity, never a node.
 *
 * `SourcePairStore` is the only part that knows Firestore exists; the asker and the answerer are tested against an in-memory one.
 */
import { createHash } from "node:crypto";
import type { FirestoreDocument } from "../seats/bridge/firestore.ts";
import type { FrontPageConfig, FrontPageSource } from "../config/schema.ts";
import { scrubEmails } from "./extract.ts";
import { dayIn, type DrudgeItem, type FrontLink, type NarrativeSegment, type Output } from "./files.ts";

export const ASKS = "sourceAsks";
export const ANSWERS = "sourceAnswers";
/** An ask stands this long (the answerer claims within it; the rules refuse a claim later). Then the asker gives it up, by the withdrawal. */
export const ASK_STAND_MS = 2 * 60 * 60_000;
/** A little past the stand, for two clocks: the asker withdraws only after this. */
export const ASK_STAND_SLACK_MS = 60_000;
/**
 * A claim (`queued`) not finished within this long is taken for a node that died: the asker reads the source itself. The asker counts it from when it
 * first saw the claim, by its own elapsed time, never by comparing its clock with the answer's. A claim is made until the ask's two hours are up, so
 * the claimant's time is its own.
 */
export const CLAIM_LIMIT_MS = 30 * 60_000;
/** A claim of its own that a restart left is read again only under this age, asked inside the read slot, right before the read. */
export const CLAIM_REREAD_MS = 15 * 60_000;
/**
 * A claim has its final answer by this age, whatever its read is doing: a read still going then is answered `failed` (its result stays on the node that made it). The
 * asker takes a claim for dead at `CLAIM_LIMIT_MS`, and never earlier than that after the claim, so it finds an answer and does not read the source a second time.
 */
export const CLAIM_ANSWER_MS = 27 * 60_000;
/**
 * Card LN1e: how often the wall clock is looked at while a claim's read goes on, beside the timer on awake time (`setTimeout` stops while the machine sleeps, so a
 * machine that slept 40 minutes would answer 40 minutes late). Whichever comes first ends the claim.
 */
export const CLAIM_WALL_CHECK_MS = 15_000;
/** The documents' time to live, a Firestore TTL on `expireAt` (the rules allow 36 hours). */
export const PAIR_TTL_MS = 35 * 60 * 60_000;
/** An output past this many **bytes** (the rules count characters, Firestore counts bytes) ends as `failed`, `too_large` (the document limit is 1 MiB). */
export const MAX_OUTPUT_BYTES = 900_000;
/** How often an answerer looks for asks. */
export const ANSWER_POLL_MS = 20_000;
/** The longest page or source id an ask is made for (the rules' limit). */
export const MAX_ID_CHARS = 64;

export type AnswerStatus = "queued" | "withdrawn" | "done" | "walled" | "failed" | "refused";
/** What a create may be: only these three; `done`, `walled` and `failed` come only by the one update from `queued`. */
export type CreatedStatus = "queued" | "withdrawn" | "refused";
export type RefusedWhy = "not_same_source" | "no_model";
/** What a `walled` or `failed` answer says: one word, never text. `too_large`: the output went past the limit in bytes. */
export type FailWhy = "wall" | "sign_in" | "failed" | "too_large";
const FAIL_WHYS: ReadonlySet<string> = new Set<FailWhy>(["wall", "sign_in", "failed", "too_large"]);
const REFUSED_WHYS: ReadonlySet<string> = new Set<RefusedWhy>(["not_same_source", "no_model"]);
const STATUSES: ReadonlySet<string> = new Set<AnswerStatus>(["queued", "withdrawn", "done", "walled", "failed", "refused"]);

export interface Ask {
  id: string;
  page: string;
  day: string;
  source: string;
  profile: string;
  why: "held_elsewhere";
  def: string;
  by: string;
  /** The server's time when it was made, ms. */
  at: number;
}

export interface Answer {
  id: string;
  node: string;
  status: AnswerStatus;
  at: number;
  /** For `refused`, `walled` and `failed`: one fixed word. */
  why: string | null;
  /** For `done`: the source's output as JSON text. */
  output: string | null;
  capturedAt: string | null;
}

export const askId = (page: string, day: string, source: string): string => `${page}.${day}.${source}`;

/**
 * A short hash of what makes a source the same source on two nodes: its address and how it is read and told, and the model's name and budget. An answerer
 * whose own definition hashes otherwise reads nothing (`refused: not_same_source`).
 */
export function sourceDef(block: Pick<FrontPageConfig, "model" | "thinking_budget" | "max_input_bytes">, source: FrontPageSource): string {
  const canon = JSON.stringify({
    id: source.id,
    url: source.url,
    also: source.also ?? [],
    links: source.links ?? null,
    google_surface: source.google_surface ?? null,
    read: source.read ?? null,
    language: source.language ?? null,
    model: block.model,
    thinking_budget: block.thinking_budget,
    max_input_bytes: block.max_input_bytes,
  });
  return createHash("sha256").update(canon).digest("hex").slice(0, 16);
}

/** What the store needs of the bridge's client: `BridgeFirestore` has all three. */
export interface PairFirestore {
  get(path: string, options?: { timeoutMs?: number }): Promise<FirestoreDocument | null>;
  commit(
    path: string,
    data: Record<string, unknown>,
    options?: { mask?: readonly string[]; updateTime?: string; exists?: boolean; serverTimestamps?: readonly string[]; timeoutMs?: number },
  ): Promise<{ updateTime: string } | null>;
  since(parent: string, collection: string, field: string, from: Date, limit: number): Promise<FirestoreDocument[]>;
}

export type PairSession = { store: PairFirestore; owner: string };

const CALL_TIMEOUT_MS = 8_000;
const timeOf = (value: unknown): number => {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : 0;
};
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
/** An ISO time as `toISOString` writes it, or null: a time out of a document is shown and compared, so it is taken as a time or not at all (LN1d, third round). */
const isoOf = (value: unknown): string | null => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null);
/** A node's name as a word: what is said of it and written in a model's name is a name, never a sentence. */
const nodeOf = (value: unknown): string => (typeof value === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(value) ? value : "?");

function askOf(id: string, data: Record<string, unknown>): Ask {
  return {
    id,
    page: text(data["page"]) ?? "",
    day: text(data["day"]) ?? "",
    source: text(data["source"]) ?? "",
    profile: text(data["profile"]) ?? "",
    why: "held_elsewhere",
    def: text(data["def"]) ?? "",
    by: text(data["by"]) ?? "",
    at: timeOf(data["at"]),
  };
}

function answerOf(id: string, data: Record<string, unknown>): Answer {
  const status = text(data["status"]);
  const why = text(data["why"]);
  return {
    id,
    node: nodeOf(data["node"]),
    status: status !== null && STATUSES.has(status) ? (status as AnswerStatus) : "failed",
    at: timeOf(data["at"]),
    // Only a word of the vocabulary is taken in: whatever else was written there is not said anywhere.
    why: why !== null && (FAIL_WHYS.has(why) || REFUSED_WHYS.has(why)) ? why : null,
    output: text(data["output"]),
    capturedAt: isoOf(data["capturedAt"]),
  };
}

/** Card LN1d (third round): the ask could not be known after its create was tried (the write's answer was lost, or the look after it failed); not "no ask". */
export class AskUncertain extends Error {
  constructor(cause: unknown) {
    super(`the ask was tried and could not be confirmed: ${(cause as Error)?.message ?? cause}`);
    this.name = "AskUncertain";
  }
}

/** Card LN1d (fourth round): the rules refused the ask (403) and a look says there is none: no ask, and the source goes as it goes without the pair. */
export class AskRefused extends Error {
  constructor(cause: unknown) {
    super((cause as Error)?.message ?? String(cause));
    this.name = "AskRefused";
  }
}

/** A clear refusal by the rules, and only that: a timeout, a 5xx or a lost answer is none. */
export const refusedByRules = (error: unknown): boolean => (error as { status?: unknown } | null)?.status === 403;

export class SourcePairStore {
  readonly #session: () => PairSession | null;

  constructor(session: () => PairSession | null) {
    this.#session = session;
  }

  ready(): boolean {
    return this.#session() !== null;
  }

  #need(): PairSession {
    const session = this.#session();
    if (!session) throw new Error("the bridge is not paired");
    return session;
  }

  async readAsk(id: string): Promise<Ask | null> {
    const { store, owner } = this.#need();
    const document = await store.get(`users/${owner}/bridge/v1/${ASKS}/${id}`, { timeoutMs: CALL_TIMEOUT_MS });
    return document ? askOf(id, document.data) : null;
  }

  async readAnswer(id: string): Promise<{ answer: Answer; version: string } | null> {
    const { store, owner } = this.#need();
    const document = await store.get(`users/${owner}/bridge/v1/${ANSWERS}/${id}`, { timeoutMs: CALL_TIMEOUT_MS });
    return document ? { answer: answerOf(id, document.data), version: document.updateTime } : null;
  }

  /** The ask written, create only; false where it already exists (a second ask for one id is the same ask). The ask is never changed after. */
  async createAsk(ask: Omit<Ask, "at">, now: number): Promise<boolean> {
    const { store, owner } = this.#need();
    const done = await store.commit(
      `users/${owner}/bridge/v1/${ASKS}/${ask.id}`,
      { page: ask.page, day: ask.day, source: ask.source, profile: ask.profile, why: ask.why, def: ask.def, by: ask.by, expireAt: new Date(now + PAIR_TTL_MS) },
      { exists: false, serverTimestamps: ["at"], timeoutMs: CALL_TIMEOUT_MS },
    );
    return done !== null;
  }

  /** The asks made since `from`, oldest first. */
  async asksSince(from: Date, limit = 200): Promise<Ask[]> {
    const { store, owner } = this.#need();
    const documents = await store.since(`users/${owner}/bridge/v1`, ASKS, "at", from, limit);
    return documents.map((document) => askOf(document.path.split("/").at(-1)!, document.data));
  }

  /**
   * The answer's one create: the claim (`queued`), a refusal, the asker's withdrawal, or a final status. Its version, or null where the document exists
   * already (another node, or the asker, was first). This single create-if-absent is what decides who reads the source.
   */
  async createAnswer(id: string, node: string, fields: { status: CreatedStatus; why?: RefusedWhy }, now: number): Promise<string | null> {
    const { store, owner } = this.#need();
    const done = await store.commit(
      `users/${owner}/bridge/v1/${ANSWERS}/${id}`,
      { node, status: fields.status, ...(fields.why ? { why: fields.why } : {}), expireAt: new Date(now + PAIR_TTL_MS) },
      { exists: false, serverTimestamps: ["at"], timeoutMs: CALL_TIMEOUT_MS },
    );
    return done ? done.updateTime : null;
  }

  /** The one update, from `queued` to a final status; the only way `done`, `walled` and `failed` are written. */
  async finishAnswer(id: string, version: string, fields: { status: "done" | "walled" | "failed" | "refused"; why?: string | null; output?: string | null; capturedAt?: string | null }): Promise<boolean> {
    const { store, owner } = this.#need();
    const data = { status: fields.status, ...(fields.why ? { why: fields.why } : {}), ...(fields.output ? { output: fields.output } : {}), ...(fields.capturedAt ? { capturedAt: fields.capturedAt } : {}) };
    const done = await store.commit(`users/${owner}/bridge/v1/${ANSWERS}/${id}`, data, { mask: Object.keys(data), updateTime: version, timeoutMs: CALL_TIMEOUT_MS });
    return done !== null;
  }
}

/** Where an ask stands, for the node that made it. */
export type AskState =
  | { kind: "none" }
  /** The ask stands and no node has finished it: `queued` where one has claimed it. */
  | { kind: "open"; queued: boolean; node?: string }
  /** The ask's time is up with no answer: the asker may withdraw. */
  | { kind: "stood"; ours: boolean }
  | { kind: "done"; answer: Answer; node: string }
  /**
   * Ended without an output. `ended`: the answering node read it and the read ended in a wall, a sign-in or a failure (one fixed word): the asker leaves
   * the source and says so in a run row of its own, so that somebody names it. Without `ended` (a refusal, a withdrawal, a claim gone quiet) the asker
   * goes on as it would without the pair.
   */
  | { kind: "over"; why: string; ended?: { node: string; word: FailWhy } };

export interface PairAskerDeps {
  store: SourcePairStore;
  node: () => string;
  /** Whether `front_page.source_pair` is on, read at each use. */
  enabled: () => boolean;
  now?: () => number;
}

/** The asker's side: what the page's runner asks of the pair. */
export class SourceAsker {
  readonly #deps: PairAskerDeps;

  constructor(deps: PairAskerDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  enabled(): boolean {
    return this.#deps.enabled() && this.#deps.store.ready();
  }

  /** Where the ask for (page, day, source) stands, whoever wrote it; `none` where there is none. Nothing is written. A failed look throws: it is no answer. */
  async state(page: string, day: string, source: string): Promise<AskState> {
    const id = askId(page, day, source);
    const ask = await this.#deps.store.readAsk(id);
    if (!ask) return { kind: "none" };
    const answer = await this.#deps.store.readAnswer(id);
    const now = this.#now();
    if (!answer) {
      return now > (ask.at || now) + ASK_STAND_MS + ASK_STAND_SLACK_MS ? { kind: "stood", ours: ask.by === this.#deps.node() } : { kind: "open", queued: false };
    }
    const a = answer.answer;
    if (a.status === "withdrawn") return { kind: "over", why: "the ask was given up" };
    if (a.status === "done") {
      if (!a.output) return { kind: "over", why: "the answer held no output" };
      // Card LN1d (third round): a time that is not an ISO time is no time; the answer counts as a failed read.
      if (a.capturedAt === null) return { kind: "over", why: `${a.node}: the answer carried no usable time`, ended: { node: a.node, word: "failed" } };
      return { kind: "done", answer: a, node: a.node };
    }
    // A claim is open until the asker, by its own elapsed time since it first saw it, takes it for dead (`#pairLook`).
    if (a.status === "queued") return { kind: "open", queued: true, node: a.node };
    const word = a.status === "walled" || a.status === "failed" ? ((a.why !== null && FAIL_WHYS.has(a.why) ? a.why : a.status === "walled" ? "wall" : "failed") as FailWhy) : null;
    return { kind: "over", why: `${a.node}: ${a.status}${a.why ? ` (${a.why})` : ""}`, ...(word ? { ended: { node: a.node, word } } : {}) };
  }

  /**
   * The ask made where there is none, then where it stands. Create only, the id the ask's own: made again after a lost answer it is the same ask, or there was none and it stands
   * from now. A refusal by the rules is `AskRefused`; with rules that allow a create alone, an ask that is there already is refused too, so it is looked for once first.
   */
  async ensure(page: string, day: string, source: FrontPageSource, block: Pick<FrontPageConfig, "model" | "thinking_budget" | "max_input_bytes">, trying?: () => void): Promise<AskState> {
    if (page.length > MAX_ID_CHARS || source.id.length > MAX_ID_CHARS) return { kind: "none" };
    let first: AskState;
    try {
      first = await this.state(page, day, source.id);
    } catch (error) {
      throw refusedByRules(error) ? new AskRefused(error) : error;
    }
    if (first.kind !== "none") return first;
    // Card LN1d (third round): from here on the ask may exist whatever the answers say; an error is `AskUncertain`, which the page takes as "wait", never "no ask".
    trying?.();
    try {
      await this.#deps.store.createAsk(
        { id: askId(page, day, source.id), page, day, source: source.id, profile: source.profile, why: "held_elsewhere", def: sourceDef(block, source), by: this.#deps.node() },
        this.#now(),
      );
      return await this.state(page, day, source.id);
    } catch (error) {
      if (!refusedByRules(error)) throw new AskUncertain(error);
      let there: AskState;
      try {
        there = await this.state(page, day, source.id);
      } catch (again) {
        throw new AskUncertain(again);
      }
      if (there.kind === "none") throw new AskRefused(error);
      return there;
    }
  }

  /**
   * The asker's withdrawal: the answer document created as `withdrawn`. `won`: no node claimed and none can; the asker may read the source itself.
   * `lost`: an answer is there (a claim or a finished one): take that. Only the asker may withdraw its own ask.
   */
  async release(page: string, day: string, source: string): Promise<"won" | "lost"> {
    const id = askId(page, day, source);
    const ask = await this.#deps.store.readAsk(id);
    if (!ask || ask.by !== this.#deps.node()) return "lost";
    const version = await this.#deps.store.createAnswer(id, this.#deps.node(), { status: "withdrawn" }, this.#now());
    return version === null ? "lost" : "won";
  }
}

/** What the answerer's page makes of a source: the runner's own read and model call, as a function. */
export type MadeSource =
  | { state: "ok"; output: string; capturedAt: string; model: string | null }
  | { state: "walled" | "failed"; reason: string }
  | { state: "refused"; why: RefusedWhy }
  /** The claim was not granted (the ask ended, the identity went, another wrote first): nothing was read. */
  | { state: "unclaimed" };

/** One page as the answerer sees it. */
export interface AnswerablePage {
  block(): FrontPageConfig | null;
  /**
   * Card LN1d (third round): what this node's own read of the source today came to, from the day's output and run row, whatever its state (a read that ended well, in a wall
   * or in a failure), or null where it has none (or only one that never left this machine). One read a source and day, whoever asks: a final answer is made from this.
   */
  cached(source: string, day: string): Exclude<MadeSource, { state: "unclaimed" }> | null;
  /**
   * The read, through the page's own queue; `claim` is called inside the queue's slot, right before the read, and nothing is read where it says no. Card LN1e: `open` is
   * asked once more as the read begins (after the claim): where the claim's time is over (the wall clock says so, the machine may have slept) the page is not opened.
   */
  make(source: string, day: string, claim: () => Promise<boolean>, open?: () => boolean): Promise<MadeSource>;
  /** Card LN1e: the time of a claim of this node's own, by this node's clock, written when the claim was made; null where there is none (the store was lost, an older build). */
  claimedAt?(askId: string): number | null;
  /** Card LN1e: writes it. */
  noteClaim?(askId: string, at: number): void;
}

export interface PairAnswererDeps {
  store: SourcePairStore;
  node: () => string;
  enabled: () => boolean;
  /** The page by its id (`front`, a further page's id), or null where this node has none. */
  page: (id: string) => AnswerablePage | null;
  /** Whether this node holds the identity now, by the hold document (a node that does not holds nothing to answer with, and stays silent). */
  holds: (identity: string) => boolean;
  /** Whether a held identity may not be used now (a take-over's wait, a pause open): the answerer stays silent and looks again. */
  blocked: (identity: string) => boolean;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
  /** `run` after `ms`; the answer cancels it (the tests' own clock). */
  after?: (ms: number, run: () => void) => () => void;
  /** Card LN1e: `run` every `ms` until the answer cancels it (the wall-clock look; the tests' own clock). */
  every?: (ms: number, run: () => void) => () => void;
}

/** The answerer's side: looks for asks, and answers the ones about an identity this node holds. */
export class SourceAnswerer {
  readonly #deps: PairAnswererDeps;
  readonly #seen = new Set<string>();
  /** The asks this process is reading for, so a claim of its own found later is one that a restart left. */
  readonly #inFlight = new Set<string>();
  #polling: Promise<void> | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: PairAnswererDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.pollOnce().catch(() => undefined), ANSWER_POLL_MS);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /**
   * A claimed read, and its answer by `CLAIM_ANSWER_MS` after the claim: `work` says when the claim was made; a read that goes on past it is `failed`, and its own end is dropped.
   * Card LN1e: counted twice, by a timer on awake time and by a look at the wall clock every `CLAIM_WALL_CHECK_MS`, whichever comes first (a machine that sleeps stops the first); a
   * read that ends when the wall clock says its time is over is `failed` too, so that on waking the answer that goes out is `failed` before anything else of that read. `open` says,
   * as the read begins, that its time is not yet over: a read that has not opened its page does not any more.
   */
  async #inTime(work: (claimedAt: (at: number) => void, open: () => boolean) => Promise<MadeSource>): Promise<MadeSource> {
    const cancels: Array<() => void> = [];
    let deadline: number | null = null;
    let over = false;
    let end: (made: MadeSource) => void = () => undefined;
    const lateEnd: MadeSource = { state: "failed", reason: "the read did not end in time" };
    const late = new Promise<MadeSource>((resolve) => (end = resolve));
    const expired = (): boolean => over || (deadline !== null && this.#now() >= deadline);
    const claimed = (at: number): void => {
      deadline = at + CLAIM_ANSWER_MS;
      const run = (): void => {
        over = true;
        end(lateEnd);
      };
      const ms = Math.max(0, deadline - this.#now());
      if (this.#deps.after) cancels.push(this.#deps.after(ms, run));
      else {
        const timer = setTimeout(run, ms);
        timer.unref?.();
        cancels.push(() => clearTimeout(timer));
      }
      const look = (): void => {
        if (deadline !== null && this.#now() >= deadline) run();
      };
      if (this.#deps.every) cancels.push(this.#deps.every(CLAIM_WALL_CHECK_MS, look));
      else {
        const timer = setInterval(look, CLAIM_WALL_CHECK_MS);
        timer.unref?.();
        cancels.push(() => clearInterval(timer));
      }
    };
    try {
      const made = await Promise.race([work(claimed, () => !expired()), late]);
      return expired() && made.state !== "unclaimed" ? lateEnd : made;
    } finally {
      for (const cancel of cancels) cancel();
    }
  }

  /** One look: the asks that still stand, each answered once, one at a time (a read waits for the one before it). A look is not started while one goes on. */
  pollOnce(): Promise<void> {
    if (this.#polling) return this.#polling;
    this.#polling = this.#poll()
      .catch((error) => {
        this.#deps.record({ level: "warn", type: "front_page.pair_failed", msg: `the source pair's listener failed, retrying: ${(error as Error).message}` });
      })
      .finally(() => {
        this.#polling = null;
      });
    return this.#polling;
  }

  async #poll(): Promise<void> {
    if (!this.#deps.enabled() || !this.#deps.store.ready()) return;
    const asks = await this.#deps.store.asksSince(new Date(this.#now() - ASK_STAND_MS));
    for (const ask of asks) {
      if (this.#seen.has(ask.id)) continue;
      this.#seen.add(ask.id);
      let again = false;
      try {
        again = await this.#handle(ask);
      } catch (error) {
        again = true;
        this.#deps.record({ level: "warn", type: "front_page.pair_failed", msg: `${ask.page}.${ask.source}: the ask could not be answered, looked at again: ${(error as Error).message}` });
      }
      if (again) this.#seen.delete(ask.id);
    }
  }

  /** True where the ask is to be looked at again at the next poll (nothing was decided). */
  async #handle(ask: Ask): Promise<boolean> {
    // Not this node's ask unless it holds the identity: the holder alone answers, and a refusal from another would take the one answer the holder has.
    if (ask.by === this.#deps.node()) return false;
    if (!ask.profile || !this.#deps.holds(ask.profile)) return true;
    const page = this.#deps.page(ask.page);
    const block = page?.block() ?? null;
    if (!page || !block) return false;
    const node = this.#deps.node();
    const there = await this.#deps.store.readAnswer(ask.id);
    if (there) {
      // A claim of this node's own that this process is not reading for: a restart left it. Finished from the day's output where there is one; read again
      // only if the claim is under a quarter of an hour old (`CLAIM_REREAD_MS`); else it ends `failed`.
      if (there.answer.status === "queued" && there.answer.node === node && !this.#inFlight.has(ask.id)) {
        const cached = page.cached(ask.source, ask.day);
        // Card LN1e: the claim was made by this very machine, which noted its own time when it made it; the age is counted from that, by this machine's clock. Where the two
        // times (the note, the server's stamp) disagree, the older one counts. Without a note (the store lost, an older build) the claim is not read again.
        const noted = page.claimedAt?.(ask.id) ?? null;
        const stamped = there.answer.at || null;
        const claimedAt = noted === null ? null : stamped === null ? noted : Math.min(noted, stamped);
        const young = (): boolean => claimedAt !== null && this.#now() - claimedAt < CLAIM_REREAD_MS;
        // The identity in a take-over's wait or with a pause open, as a restart may leave it: looked at again while the claim may still be read.
        if (!cached && young() && this.#deps.blocked(ask.profile)) return true;
        this.#inFlight.add(ask.id);
        try {
          let made: Exclude<MadeSource, { state: "unclaimed" }> = { state: "failed", reason: "failed" };
          if (cached) made = cached;
          else if (young() && block.sources.some((s) => s.id === ask.source)) {
            // The age is asked again inside the read slot: the queue may have held it for a whole page's run.
            const again = await this.#inTime((claimed, open) =>
              page.make(
                ask.source,
                ask.day,
                async () => {
                  if (!young()) return false;
                  claimed(claimedAt!);
                  return true;
                },
                open,
              ),
            );
            made = again.state !== "unclaimed" ? again : (page.cached(ask.source, ask.day) ?? made);
          }
          await this.#finish(ask, block, made, there.version);
        } finally {
          this.#inFlight.delete(ask.id);
        }
      }
      return false;
    }
    const now = this.#now();
    const refuse = async (why: RefusedWhy, said: string): Promise<boolean> => {
      await this.#deps.store.createAnswer(ask.id, node, { status: "refused", why }, now);
      this.#deps.record({ level: "info", type: "front_page.pair_refused", msg: `${ask.page}.${ask.source} (asked by ${ask.by}): refused, ${said}` });
      return false;
    };
    // Not today's: silent. The asker's day is over, and it reads nothing for a day gone.
    if (ask.day !== dayIn(block.timezone, new Date(now))) return false;
    const source = block.sources.find((s) => s.id === ask.source);
    if (!source || source.profile !== ask.profile || sourceDef(block, source) !== ask.def) return refuse("not_same_source", "this node's definition of the source is not the asker's");
    if (source.read === "latest-pdf") return refuse("not_same_source", "a latest-pdf source is never read for another node");
    // Card NR1: a site that refuses this machine is not read here for another node either; the asker takes its own course.
    if (source.refuses_here === true) return refuse("not_same_source", "this node's site refuses it, and the source is not read here (refuses_here)");
    // A take-over's wait or a pause open: silent, looked at again. The asker takes its own course when the ask has stood its time.
    if (this.#deps.blocked(ask.profile)) return true;
    // The claim, once, as late as it can be: right before the read, through the queue.
    let claimedVersion: string | null = null;
    let later = false;
    const claim = async (): Promise<boolean> => {
      const [fresh, taken] = await Promise.all([this.#deps.store.readAsk(ask.id), this.#deps.store.readAnswer(ask.id)]);
      if (!fresh || taken) return false;
      const t = this.#now();
      if (t >= (fresh.at || t) + ASK_STAND_MS) return false;
      if (!this.#deps.holds(ask.profile) || this.#deps.blocked(ask.profile)) {
        later = true;
        return false;
      }
      // Card LN1e: the time of this claim is noted here first, by this machine's clock: a restart counts its age from this and from nothing else of its own.
      try {
        page.noteClaim?.(ask.id, t);
      } catch {
        this.#deps.record({ level: "warn", type: "front_page.pair_failed", msg: `${ask.page}.${ask.source}: the time of the claim could not be kept; after a restart it ends from the day's output or as failed` });
      }
      claimedVersion = await this.#deps.store.createAnswer(ask.id, node, { status: "queued" }, t);
      return claimedVersion !== null;
    };
    this.#inFlight.add(ask.id);
    try {
      // A source read on this node today, whatever it came to, is answered from the day's output and run row: one read a source and day, whoever asks.
      const cached = page.cached(source.id, ask.day);
      if (cached) {
        if (!(await claim())) return later;
        await this.#finish(ask, block, cached, claimedVersion);
        return false;
      }
      const made = await this.#inTime((claimed, open) =>
        page.make(
          source.id,
          ask.day,
          async () => {
            if (!(await claim())) return false;
            claimed(this.#now());
            return true;
          },
          open,
        ),
      );
      if (made.state === "unclaimed") return later;
      await this.#finish(ask, block, made, claimedVersion);
      return false;
    } finally {
      this.#inFlight.delete(ask.id);
    }
  }

  async #finish(ask: Ask, block: FrontPageConfig, made: Exclude<MadeSource, { state: "unclaimed" }>, version: string | null): Promise<void> {
    // Every final answer is the one update of a claim: a claim there always is (made right before the read, or the node's own found after a restart).
    if (version === null) return;
    const node = this.#deps.node();
    // The writer's own redact pass, over the output as it leaves: the reader's is a second one.
    if (made.state === "ok") {
      try {
        made = { ...made, output: JSON.stringify(scrubValue(JSON.parse(made.output), block.redact)) };
      } catch {
        made = { state: "failed", reason: "failed" };
      }
    }
    const result =
      made.state === "ok"
        ? Buffer.byteLength(made.output, "utf8") > MAX_OUTPUT_BYTES
          ? { status: "failed" as const, why: "too_large", output: null, capturedAt: null }
          : { status: "done" as const, why: null, output: made.output, capturedAt: made.capturedAt }
        : made.state === "refused"
          ? { status: "refused" as const, why: made.why, output: null, capturedAt: null }
          : { status: made.state, why: failWord(made), output: null, capturedAt: null };
    const wrote = await this.#deps.store.finishAnswer(ask.id, version, result);
    this.#deps.record({
      level: result.status === "done" ? "info" : "warn",
      type: "front_page.pair_answered",
      msg: `${ask.page}.${ask.source} (asked by ${ask.by}): ${result.status}${result.why ? ` (${result.why})` : ""}${wrote ? "" : "; the answer could not be written"}`,
    });
  }
}

/** The one word a failed read crosses as: the words of the failure stay on the node that met it. */
function failWord(made: { state: "walled" | "failed"; reason: string }): FailWhy {
  if (made.state === "walled") return "wall";
  return /sign(ed)?[ -]?(in|out)|log(ged)?[ -]?in/i.test(made.reason) ? "sign_in" : "failed";
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every string of `value` scrubbed as a capture's text is: email addresses, then the owner's redact list (the writer's pass, and the reader's again). */
export function scrubValue(value: unknown, redact: readonly string[]): unknown {
  const patterns = redact.map((name) => new RegExp(escapeRegExp(name), "gi"));
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return patterns.reduce((acc, re) => acc.replace(re, "[reader]"), scrubEmails(v));
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function drudgeItem(v: unknown): DrudgeItem | null {
  if (!isObject(v)) return null;
  const n = num(v["n"]);
  const headline = str(v["headline"]);
  return n === null || headline === null ? null : { n, headline };
}

function items(v: unknown): DrudgeItem[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.map(drudgeItem);
  return out.every((x): x is DrudgeItem => x !== null) ? out : null;
}

/**
 * The source's output out of an answer, or null where it is not this source's. Only the output's named fields are taken, each of its own type; whatever
 * else the document carries goes nowhere. The reader's own redact pass runs over every string of it (the writer's was run before it left), emails first, as
 * a capture's is; the model's name says where it was made.
 */
export function outputFromAnswer(text: string | null, source: string, redact: readonly string[], node: string): Output | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(parsed) || parsed["source"] !== source) return null;
  const generatedAt = str(parsed["generatedAt"]);
  const model = str(parsed["model"]);
  if (generatedAt === null || !Array.isArray(parsed["articles"]) || !isObject(parsed["drudge"])) return null;
  const articles: { n: number; line: string }[] = [];
  for (const a of parsed["articles"]) {
    const n = isObject(a) ? num(a["n"]) : null;
    const line = isObject(a) ? str(a["line"]) : null;
    if (n === null || line === null) return null;
    articles.push({ n, line });
  }
  const d = parsed["drudge"];
  const splash = items(d["splash"]);
  const rowsRaw = d["rows"];
  const rows = Array.isArray(rowsRaw) ? rowsRaw.map(items) : null;
  const singlesRaw = d["singles"];
  if (splash === null || rows === null || !rows.every((r): r is DrudgeItem[] => r !== null) || !Array.isArray(singlesRaw)) return null;
  const singles: Output["drudge"]["singles"] = [];
  for (const raw of singlesRaw) {
    const item = drudgeItem(raw);
    const rank = isObject(raw) ? raw["rank"] : null;
    if (item === null || (rank !== "caps" && rank !== "title" && rank !== "lower")) return null;
    singles.push({ ...item, rank });
  }
  const output: Output = {
    source,
    model: `made on ${node}: ${model ?? "?"}`,
    thinkingBudget: num(parsed["thinkingBudget"]) ?? 0,
    generatedAt,
    articles,
    drudge: { splash, rows, singles },
  };
  if (parsed["links"] !== undefined) {
    if (!Array.isArray(parsed["links"])) return null;
    const links: FrontLink[] = [];
    for (const l of parsed["links"]) {
      const n = isObject(l) ? num(l["n"]) : null;
      const url = isObject(l) ? str(l["url"]) : null;
      if (n === null || url === null) return null;
      links.push({ n, url, text: (isObject(l) ? str(l["text"]) : null) ?? "" });
    }
    output.links = links;
  }
  if (parsed["narrative"] !== undefined) {
    const paragraphs = isObject(parsed["narrative"]) ? parsed["narrative"]["paragraphs"] : null;
    if (!Array.isArray(paragraphs)) return null;
    const out: NarrativeSegment[][] = [];
    for (const p of paragraphs) {
      if (!Array.isArray(p)) return null;
      const segments: NarrativeSegment[] = [];
      for (const seg of p) {
        const t = isObject(seg) ? str(seg["text"]) : null;
        if (t === null) return null;
        const n = isObject(seg) ? num(seg["n"]) : null;
        segments.push(n === null ? { text: t } : { n, text: t });
      }
      out.push(segments);
    }
    output.narrative = { paragraphs: out };
  }
  const storyLinks = num(parsed["storyLinks"]);
  if (storyLinks !== null) output.storyLinks = storyLinks;
  const linesDropped = num(parsed["linesDropped"]);
  if (linesDropped !== null) output.linesDropped = linesDropped;
  const issue = str(parsed["issue"]);
  if (issue !== null) output.issue = issue;
  if (parsed["translatedFrom"] === "es") output.translatedFrom = "es";
  return scrubValue(output, redact) as Output;
}
