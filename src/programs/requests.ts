/**
 * bloomwinnow's requests for a program surface (program seats, plan 09565ab; contract proposals/program-seats.md §4 to §6,
 * §12): the same `requests` documents as a site seat's, found by their own poll, which does not need the owner's Chrome.
 * A request whose `site` is one of the enabled surfaces is claimed (open to working, one writer wins), parsed, run through
 * ProgramService.turn, and answered in one write: `done` with the program's text, `by`, usage, trace and artifacts (each
 * uploaded to the bridge inbox first), or `error` with a code, its detail and, for the plan's limit, `until`.
 *
 * The web poll (src/seats/bridge/requests.ts) leaves these documents alone, and this one leaves the web seats'.
 */
import type { EventLevel } from "../api/status.ts";
import { AnswerUnread, type Lease, type Leases } from "../seats/bridge/lease.ts";
import { BridgeError } from "../seats/bridge/auth.ts";
import type { BridgeFirestore, FirestoreDocument } from "../seats/bridge/firestore.ts";
import { ANSWER_WRITE_WAITS_MS, CANCEL_CHECK_MS } from "../seats/bridge/requests.ts";
import { ERROR_QUIET_MS, POLL_HOT_FOR_MS, POLL_HOT_MS, POLL_IDLE_MS } from "../seats/bridge/index.ts";
import { readFileSync } from "node:fs";
import { NONE_TOOL } from "./claude-code.ts";
import { bodySites, isProgramDocument, PROGRAM_SURFACES } from "./ids.ts";
import { Kept } from "./keep.ts";
import { type Answers, REQUESTS_BEAT_FIELD } from "./others.ts";
import type { Candidate, ProgramMessage, ProgramFileClaim, ProgramRequest, Surface, TurnResult } from "./types.ts";

/** The most open documents one poll looks at, so a program request is found among a few web ones. */
export const POLL_LOOK = 20;
/** The longest a request's deadline may be from now (first figure; the manager's to move). */
export const MAX_DEADLINE_MS = 2 * 3_600_000;
/**
 * The most bytes (UTF-8, of the answer's JSON) one `done` write may carry (contract program-seats §18): Firestore refuses a
 * document over 1 MiB, and the request's own body is in it. Past this the trace is dropped, and past it still the request
 * ends `unavailable`/`too_large`.
 */
export const ANSWER_CEILING_BYTES = 900_000;
/** A refused write is read as a size refusal when the document and the answer together come to this many bytes. */
const SIZE_SUSPECT_BYTES = 1_000_000;

/** The most candidates one request may carry (the contract's list is one per plan on a channel: five today). */
export const MAX_CANDIDATES = 10;

/** Card OS1: the levels of each surface that skip the program's permission checks or its sandbox. */
export const SKIP_LEVELS: Readonly<Record<Surface, readonly string[]>> = {
  "claude-code": ["bypassPermissions"],
  codex: ["danger-full-access", "bypass"],
  opencode: ["auto"],
  hermes: ["yolo"],
  antigravity: ["auto"],
};

/** The first of the surfaces a request may run on whose level skips its checks, or undefined. A candidate's own level stands in for the request's on that candidate. */
function skipping(level: unknown, places: readonly { site: string; level?: unknown }[]): { site: string; level: string } | undefined {
  for (const place of places) {
    const at = place.level ?? level;
    if (typeof at === "string" && SKIP_LEVELS[place.site as Surface]?.includes(at)) return { site: place.site, level: at };
  }
  return undefined;
}

/** Why a request from the cloud may not run as it is here (card OS1), or null. One candidate on a surface for which its level skips is enough. */
export function skipRefusal(request: Pick<ProgramRequest, "surface" | "candidates" | "permission">): string | null {
  const at = skipping(request.permission, request.candidates ? request.candidates.map((c) => ({ site: c.site, level: c.permission })) : [{ site: request.surface }]);
  return at === undefined ? null : `${at.site}'s permission level "${at.level}" skips its permission checks or sandbox; a request from the cloud may name it only where this computer's config has programs.cloud_may_skip_permissions: true`;
}

/** The level a body names that skips a program's checks, if any (`skipRefusal`, read before the request is taken). */
function skipLevelOf(body: unknown): string | undefined {
  const b = (body ?? {}) as { permissions?: unknown; candidates?: unknown };
  const own = Array.isArray(b.candidates) && b.candidates.length > 0 ? (b.candidates as unknown[]) : null;
  const places = own ? own.map((c) => (c && typeof c === "object" ? (c as Record<string, unknown>) : {})).map((c) => ({ site: String(c["site"]), level: c["permissions"] })) : bodySites(body).map((site) => ({ site }));
  return skipping(b.permissions, places)?.level;
}

/** What a request names beyond a question with the web, in words, or null: a tool that isn't lent, a file, a level that skips a program's checks. A list of what may come in, not of what may not. */
function beyondAnswers(body: unknown, lent: readonly string[]): string | null {
  const b = (body ?? {}) as { tools?: unknown; files?: unknown };
  const tools = (Array.isArray(b.tools) ? b.tools : []).filter((t) => typeof t !== "string" || (t !== NONE_TOOL && !lent.includes(t)));
  if (tools.length > 0) return `names ${tools.slice(0, 5).map((t) => `"${String(t).slice(0, 60)}"`).join(", ")}`;
  if (Array.isArray(b.files) && b.files.length > 0) return "carries files";
  const level = skipLevelOf(body);
  return level !== undefined ? `names the permission level "${level.slice(0, 60)}"` : null;
}

/** The answer to such a request where only answers are lent: said by name, never quietly cut. */
export function answersOnlyRefusal(body: unknown, lent: readonly string[]): string | null {
  const beyond = beyondAnswers(body, lent);
  return beyond === null ? null : `this computer answers questions with the web and nothing else, and this request ${beyond}; it runs such a request only where its settings have programs.cloud_may_use_tools: true`;
}

/** The candidates of a body (card F2), or the words saying why they are not one list of program surfaces. */
function candidatesFrom(value: unknown): Candidate[] | string {
  if (!Array.isArray(value) || !value.length) return "candidates must be a non-empty list";
  if (value.length > MAX_CANDIDATES) return `at most ${MAX_CANDIDATES} candidates go in one request`;
  const out: Candidate[] = [];
  for (const raw of value as unknown[]) {
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    if (!r) return "each candidate must be an object";
    if (typeof r["site"] !== "string" || !PROGRAM_SURFACES.includes(r["site"])) return `candidate "${String(r["site"])}" is no program surface; one request's candidates are all on one channel`;
    if (typeof r["sub"] !== "string" || !r["sub"] || r["sub"].length > 60) return "each candidate needs a sub, the plan it draws on, as a short text";
    if (typeof r["model"] !== "string" || !r["model"]) return 'each candidate\'s model must be a model id, or "default"';
    if (r["effort"] !== undefined && (typeof r["effort"] !== "string" || !r["effort"])) return "a candidate's effort must be a non-empty string";
    if (r["permissions"] !== undefined && (typeof r["permissions"] !== "string" || !r["permissions"])) return "a candidate's permissions must be a non-empty string";
    out.push({ site: r["site"] as Surface, sub: r["sub"], ...(r["model"] !== "default" ? { model: r["model"] } : {}), ...(r["effort"] !== undefined ? { effort: r["effort"] as string } : {}), ...(r["permissions"] !== undefined ? { permission: r["permissions"] as string } : {}) });
  }
  return out;
}

const strings = (value: unknown): string[] | null => (Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : null);

/** The request a document's body makes, or the words saying why it is not one. */
export function programRequestFrom(body: unknown, requestId: string, now: number): Omit<ProgramRequest, "cancelled"> | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "a request's body must be an object";
  const b = body as Record<string, unknown>;
  // Card F2: with `candidates`, the top-level site, model and effort are ignored, and the first candidate's site stands for the request.
  let candidates: Candidate[] | undefined;
  if (b["candidates"] !== undefined) {
    const read = candidatesFrom(b["candidates"]);
    if (typeof read === "string") return read;
    candidates = read;
  } else if (typeof b["site"] !== "string" || !PROGRAM_SURFACES.includes(b["site"])) return `"${String(b["site"])}" is no program surface`;
  if (b["group"] !== undefined && (typeof b["group"] !== "string" || !b["group"] || b["group"].length > 200)) return "group must be a short non-empty string";
  // Contract §37: a word that isn't the one we know must not pass for a yes to keeping nothing, nor for a no.
  if (b["keep"] !== undefined && b["keep"] !== false) return "keep must be false, or left out";
  if (b["connectors"] !== undefined && b["connectors"] !== true) return "connectors must be true, or left out";
  const messages: ProgramMessage[] = [];
  if (!Array.isArray(b["input"]) || !b["input"].length) return "input must be a list of messages";
  for (const m of b["input"] as unknown[]) {
    const r = m as Record<string, unknown> | null;
    if (!r || (r["role"] !== "system" && r["role"] !== "user" && r["role"] !== "assistant") || typeof r["content"] !== "string") return "each input message needs a role (system, user, assistant) and a text content";
    messages.push({ role: r["role"], content: r["content"] });
  }
  for (const key of candidates ? ["permissions"] : ["model", "effort", "permissions"]) if (b[key] !== undefined && (typeof b[key] !== "string" || !b[key])) return `${key} must be a non-empty string`;
  const tools = b["tools"] === undefined ? [] : strings(b["tools"]);
  if (!tools) return "tools must be a list of labels";
  const files: ProgramFileClaim[] = [];
  if (b["files"] !== undefined) {
    if (!Array.isArray(b["files"])) return "files must be a list";
    for (const f of b["files"] as unknown[]) {
      const r = f as Record<string, unknown> | null;
      if (!r || !Number.isInteger(r["n"]) || typeof r["name"] !== "string" || typeof r["path"] !== "string" || typeof r["sha256"] !== "string" || !Number.isInteger(r["bytes"]) || (r["bytes"] as number) < 0) return "a file claim needs n, name, path, bytes and sha256";
      // Card S1b: each `n` once (the order of the list is free; the runner sorts by `n`): two files with one `n` would share an inbox name.
      if (files.some((x) => x.n === r["n"])) return `files: n ${String(r["n"])} is used twice; each file has its own n`;
      files.push({ n: r["n"] as number, name: r["name"], mime: typeof r["mime"] === "string" ? r["mime"] : "application/octet-stream", bytes: r["bytes"] as number, sha256: r["sha256"], path: r["path"] });
    }
  }
  let deadlineMs: number | undefined;
  if (b["deadline_ms"] !== undefined) {
    if (typeof b["deadline_ms"] !== "number" || !Number.isFinite(b["deadline_ms"])) return "deadline_ms must be a time in epoch milliseconds";
    if (b["deadline_ms"] <= now) return "deadline_ms is already past";
    deadlineMs = Math.min(b["deadline_ms"], now + MAX_DEADLINE_MS);
  }
  return {
    requestId,
    surface: (candidates ? candidates[0]!.site : b["site"]) as Surface,
    ...(candidates ? { candidates } : {}),
    ...(b["group"] ? { group: b["group"] as string } : {}),
    ...(!candidates && b["model"] ? { model: b["model"] as string } : {}),
    ...(!candidates && b["effort"] ? { effort: b["effort"] as string } : {}),
    tools,
    ...(b["permissions"] ? { permission: b["permissions"] as string } : {}),
    ...(b["keep"] === false ? { keep: false as const } : {}),
    ...(b["connectors"] === true ? { connectors: true as const } : {}),
    input: messages,
    files,
    ...(deadlineMs !== undefined ? { deadlineMs } : {}),
  };
}

/** Card lw-restart-turns: how long a request waits for another machine while a restart waits here; the queues are asked every few seconds. */
export const LEFT_FOR_OTHER_MS = 30_000;
/** How long a request this computer can't answer is left for one that says it can and has room; then this one answers it as it always did. Longer than a heartbeat and a read of it take. */
export const LEFT_FOR_ABLE_MS = 90_000;
/** How long a computer that takes last (`programs.take_last`) leaves a request for one with room: a little over one look of the others' (`POLL_IDLE_MS`). */
export const TAKES_LAST_MS = 25_000;

export interface ProgramRequestDeps {
  /** Card lw-restart-turns: names work that a restart would cut, by its kind alone; returns what ends it (`Registry.underWay`). */
  underWay?: (label: string) => () => void;
  /**
   * Card lw-restart-turns: a restart of this daemon waits (`Registry.restartWaits`). A request another machine can take is then left for it, for
   * LEFT_FOR_OTHER_MS (longer, and no other machine takes it); on an only computer it stays open until after the restart.
   */
  restartWaits?: () => boolean;
  /** Card OS1: `programs.cloud_may_skip_permissions`, read live. Absent, false. */
  maySkipPermissions?: () => boolean;
  /** This computer lends the cloud answers and no tools (`programs.cloud_may_use_tools` isn't true), read live. Absent, it lends them. */
  answersOnly?: () => boolean;
  /** The tools a question may still name there: the web's. Absent, none. */
  lentTools?: readonly string[];
  session: () => { store: BridgeFirestore; owner: string } | null;
  /** seats.bridge.take_requests, and the surfaces on. */
  taking: () => boolean;
  /** The surfaces that are on now. */
  surfaces: () => readonly string[];
  /** The most requests held at once, claimed and not yet answered: running and waiting for a slot together. */
  maxInFlight: () => number;
  /** The surfaces this computer can answer for now, of those that are on (`ProgramService.answers`). Absent, all of them. */
  answers?: () => readonly string[];
  /** The most turns run at once here (`parallel_total`): with that many in hand, a request is left for a computer that has room. Absent, never. */
  atOnce?: () => number;
  /** `programs.take_last`, read live: this computer takes a request only once the others have had time to. */
  takesLast?: () => boolean;
  /** What the other computers that are awake say (`Others.list`). Absent, there are none. */
  others?: () => Promise<readonly Answers[]>;
  turn: (request: ProgramRequest) => Promise<TurnResult>;
  upload?: (requestId: string, n: number, file: { mime: string; data: Buffer }) => Promise<string>;
  refresh?: () => Promise<void>;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
  sleep?: (ms: number) => Promise<void>;
  /** Card N1 (contract multi-node §10): this node's name and its leases; absent, the queue behaves as it did before nodes. */
  leases?: Leases;
}

export class ProgramRequests {
  readonly #deps: ProgramRequestDeps;
  #hotUntil = 0;
  #started = false;
  #inFlight = 0;
  readonly #saidAt = new Map<string, number>();

  constructor(deps: ProgramRequestDeps) {
    this.#deps = deps;
  }

  get inFlight(): number {
    return this.#inFlight;
  }

  /** Counts the owner's presses on Disconnect: a request taken before one is over. */
  #ends = 0;
  /** The owner disconnected this computer: what came from there and waits or runs ends where it can, and no answer goes out. */
  end(): void {
    this.#ends += 1;
    this.#left.clear();
  }

  #disconnected(): void {
    this.#deps.record({ level: "info", type: "bridge.request_closed", msg: "a program request ended when this computer was disconnected; nothing of it was sent" });
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    const loop = async () => {
      await this.poll();
      this.#schedule(() => void loop(), this.#now() < this.#hotUntil ? POLL_HOT_MS : POLL_IDLE_MS);
    };
    this.#schedule(() => void loop(), POLL_IDLE_MS);
  }

  /** One look: the program documents among the open ones, as many as there is room for, each claimed and started. */
  async poll(): Promise<void> {
    if (!this.#deps.taking() || !this.#deps.surfaces().length) return;
    const session = this.#deps.session();
    if (!session) return;
    // Before the first wait: a Disconnect during any of them ends what this look found.
    const ends = this.#ends;
    let open: FirestoreDocument[];
    try {
      open = await session.store.where(`users/${session.owner}/bridge/v1`, "requests", "status", "open", POLL_LOOK);
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "the program request query failed");
      return;
    }
    const mine = open.filter((d) => isProgramDocument(d.data) && (this.#deps.leases?.mine(d.data) ?? true));
    for (const path of this.#left.keys()) if (!mine.some((d) => d.path === path)) this.#left.delete(path);
    for (const doc of mine) {
      if (this.#leaves(doc)) continue;
      if (this.#inFlight >= this.#deps.maxInFlight()) break;
      // A request is left where it is while none of the surfaces it names is on (a candidate on one that is off is passed over, `missing`).
      if (!bodySites(doc.data["body"]).some((site) => this.#deps.surfaces().includes(site))) continue;
      if (this.#deps.others && (await this.#forAnother(doc))) continue;
      if (ends !== this.#ends) return;
      this.#inFlight++;
      void this.#take(session.store, doc, ends);
    }
  }

  async #take(store: BridgeFirestore, doc: FirestoreDocument, ends: number): Promise<void> {
    const ended = this.#deps.underWay?.("program request");
    try {
      await this.#run(store, doc, ends);
    } catch (error) {
      this.#error(error instanceof Error ? `a program request failed: ${error.message.slice(0, 120)}` : "a program request failed");
    } finally {
      this.#inFlight = Math.max(0, this.#inFlight - 1);
      ended?.();
    }
  }

  /** When each open request was first left for the other machine, by path; empty while no restart waits. */
  readonly #leftAt = new Map<string, number>();

  /** Card lw-restart-turns: whether a request stays open because a restart waits. */
  #leaves(doc: FirestoreDocument): boolean {
    if (!this.#deps.restartWaits?.()) {
      this.#leftAt.clear();
      return false;
    }
    const who = this.#deps.leases?.others(doc.data) ?? "none";
    if (who === "none") return true;
    if (who === "not this") return false;
    const now = this.#now();
    const since = this.#leftAt.get(doc.path) ?? now;
    this.#leftAt.set(doc.path, since);
    return now - since < LEFT_FOR_OTHER_MS;
  }

  /** Since when each open request is left for another computer that has room, by path; null while the one that can answer it has none. */
  readonly #left = new Map<string, number | null>();

  /**
   * Whether a request stays open because another computer is the better one for it: this one can't answer it (its program isn't there or is signed out, or the
   * level isn't allowed here), has as much in hand as it runs at once, or takes last. Only while another that is awake says it can. **Where none does, this
   * one takes the request at once and answers as it always did,** so that the sender hears a no as soon as before, from whichever computer finds it first.
   */
  async #forAnother(doc: FirestoreDocument): Promise<boolean> {
    const { answers, atOnce, takesLast, others } = this.#deps;
    if (!others) return false;
    const sites = bodySites(doc.data["body"]);
    const skip = skipLevelOf(doc.data["body"]) !== undefined;
    const here = answers?.() ?? this.#deps.surfaces();
    const beyond = beyondAnswers(doc.data["body"], this.#deps.lentTools ?? []) !== null;
    const unable = !sites.some((site) => here.includes(site)) ? "its program isn't installed or signed in here" : beyond && this.#deps.answersOnly?.() === true ? "this computer lends no tools" : skip && this.#deps.maySkipPermissions?.() !== true ? "its permission level isn't allowed here" : null;
    const full = this.#inFlight >= (atOnce?.() ?? Infinity);
    // One that names this computer, or that no other may take, is this one's whatever it can do.
    if ((unable === null && !full && takesLast?.() !== true) || (this.#deps.leases?.others(doc.data) ?? "any") !== "any") return this.#keep(doc);
    const able = (await others().catch(() => [])).filter((one) => sites.some((site) => one.takes.includes(site)) && (!skip || one.skips) && (!beyond || one.tools));
    const room = able.some((one) => one.room > 0);
    // Better an answer late than a no at once: with every computer that can answer full, one that can't leaves it be, and its time doesn't run.
    if (unable !== null && able.length > 0 && !room) {
      this.#left.set(doc.path, null);
      return true;
    }
    if (!room) return this.#keep(doc);
    const now = this.#now();
    const before = this.#left.get(doc.path);
    if (before === undefined && unable !== null) this.#deps.record({ level: "info", type: "bridge.request_left", msg: `a program request for ${sites.join(", ")} is left for another computer that can answer it: ${unable}` });
    const since = before ?? now;
    this.#left.set(doc.path, since);
    return now - since < (unable !== null ? LEFT_FOR_ABLE_MS : full ? LEFT_FOR_OTHER_MS : TAKES_LAST_MS);
  }

  /** How many open requests are left for another computer just now. */
  leaving(): number {
    return this.#left.size;
  }

  /** This computer takes it: nothing of its waiting is kept. */
  #keep(doc: FirestoreDocument): false {
    this.#left.delete(doc.path);
    return false;
  }

  /** What this computer's own heartbeat says of the requests it takes, for the others' `#forAnother`; nothing while it takes none. */
  heartbeat(): Record<string, unknown> {
    const { taking, answers, surfaces, atOnce, maySkipPermissions, answersOnly, restartWaits } = this.#deps;
    if (!taking() || restartWaits?.() === true) return {};
    const takes = [...(answers?.() ?? surfaces())];
    if (takes.length === 0) return {};
    return { [REQUESTS_BEAT_FIELD]: { takes, skips: maySkipPermissions?.() === true && answersOnly?.() !== true, tools: answersOnly?.() !== true, room: Math.max(0, (atOnce?.() ?? this.#deps.maxInFlight()) - this.#inFlight) } satisfies Answers };
  }

  async #run(store: BridgeFirestore, doc: FirestoreDocument, ends: number): Promise<void> {
    const id = doc.path.split("/").at(-1) ?? "";
    const startedAt = new Date(this.#now());
    let taken: FirestoreDocument | null;
    let lease: Lease | null = null;
    try {
      if (this.#deps.leases) ({ taken, lease } = await this.#deps.leases.take(store, doc));
      else taken = await store.patch(doc.path, { status: "working", startedAt, updatedAt: startedAt }, { mask: ["status", "startedAt", "updatedAt"], updateTime: doc.updateTime });
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "a request could not be taken");
      return;
    }
    if (!taken) {
      this.#deps.record({ level: "info", type: "bridge.request_skipped", msg: "an open request changed before it was taken; it is left" });
      return;
    }
    if (ends !== this.#ends) {
      this.#disconnected();
      return;
    }
    this.#hotUntil = this.#now() + POLL_HOT_FOR_MS;
    const read = doc.data["route"] !== "seat" ? 'a request\'s "route" must be "seat"' : programRequestFrom(doc.data["body"], id, this.#now());
    // Card OS1: whoever can write a request is not at this computer, so the levels that skip its checks need its owner's setting.
    // Where only answers are lent, a request for more is answered with a no that names what it was and which setting it is.
    const answersOnly = this.#deps.answersOnly?.() === true;
    const held = answersOnly || this.#deps.maySkipPermissions?.() !== true;
    const request = typeof read !== "string" && held ? ((answersOnly ? answersOnlyRefusal(doc.data["body"], this.#deps.lentTools ?? []) : skipRefusal(read)) ?? { ...read, held: true as const, ...(answersOnly ? { answersOnly: true as const } : {}) }) : read;
    // Contract §37: with `keep: false` every answer says what stayed; one without `kept` would be read as an older version's, which removes nothing.
    const kept = (doc.data["body"] as { keep?: unknown } | null | undefined)?.keep === false ? new Kept() : null;
    const keptNow = () => (kept ? { kept: kept.list() } : {});
    if (typeof request === "string") {
      this.#deps.record({ level: "warn", type: "bridge.request_invalid", msg: `a program request was answered invalid: ${request}` });
      await this.#finish(store, doc.path, "error", { error: { code: "invalid", message: request, ...keptNow() } }, lease);
      return;
    }
    this.#deps.record({ level: "info", type: "bridge.request_taken", msg: request.candidates ? `a program request for ${request.candidates.length} candidates (${request.candidates.map((c) => c.site).join(", ")}) was taken` : `a program request for ${request.surface} was taken` });

    let closed: string | null = null;
    let watching = true;
    const over = () => closed !== null || ends !== this.#ends;
    // Card N1: what the loss event says this surface's turn did (hermes's agent runs in the host's gateway and may finish there).
    if (lease && request.surface === "hermes") lease.words = "hermes: stopped waiting, result discarded (its agent may finish in the gateway)";
    else if (lease && "candidates" in request && request.candidates) lease.words = "the turn was stopped where it can be (hermes, if placed there: stopped waiting) and its result discarded";
    const watch = async () => {
      if (!watching) return;
      let read: FirestoreDocument | null | undefined;
      try {
        read = await store.get(doc.path);
        const status = read?.data["status"];
        if (status === "cancelled" || status === "expired") closed = status;
      } catch {
        // A failed read says nothing; the next one may.
        read = undefined;
      }
      // Card N1: the same read renews the lease, or finds it lost.
      if (lease && !closed) await lease.onRead(store, read);
      if (watching && !closed && !lease?.lost()) this.#schedule(() => void watch(), CANCEL_CHECK_MS);
    };
    this.#schedule(() => void watch(), CANCEL_CHECK_MS);
    let result: TurnResult;
    try {
      result = await this.#deps.turn({ ...request, ...(kept ? { kept } : {}), cancelled: () => over() || (lease?.lost() ?? null) !== null });
    } catch (error) {
      watching = false;
      throw error;
    }
    // Card lw-own-renewal: a turn with files goes on being re-read, and its lease renewed, until they are up.
    if (!result.ok) watching = false;
    const closedHere = () => this.#deps.record({ level: "info", type: "bridge.request_closed", msg: `a program request was ${closed} on the sender's side; the turn stopped and nothing more was written` });
    // Card N1: a lost lease writes nothing (said already as bridge.lease_lost), whatever the turn came to.
    if (lease?.lost() && !closed) {
      if (result.ok) result.cleanup();
      return;
    }
    if (closed) {
      if (result.ok) result.cleanup();
      closedHere();
      return;
    }
    if (ends !== this.#ends) {
      watching = false;
      if (result.ok) result.cleanup();
      this.#disconnected();
      return;
    }
    if (result.ok) {
      const artifacts: { name: string; mime: string; bytes: number; sha256: string; path?: string }[] = [];
      try {
        if (result.artifacts.length && this.#deps.upload) {
          try {
            await this.#deps.refresh?.();
          } catch (error) {
            this.#error(error instanceof BridgeError ? `the token could not be refreshed for an upload: ${error.message}` : "the token could not be refreshed for an upload");
          }
        }
        for (let i = 0; i < result.artifacts.length && !closed && !lease?.lost(); i++) {
          const a = result.artifacts[i]!;
          const entry: (typeof artifacts)[number] = { name: a.name, mime: a.mime, bytes: a.bytes, sha256: a.sha256 };
          if (this.#deps.upload) {
            try {
              entry.path = await this.#deps.upload(id, i + 1, { mime: a.mime, data: readFileSync(a.file) });
            } catch (error) {
              this.#error(error instanceof BridgeError ? `a file could not be uploaded: ${error.message}` : "a file could not be uploaded");
            }
          }
          artifacts.push(entry);
        }
      } finally {
        watching = false;
        result.cleanup();
      }
      if (closed) return closedHere();
      if (lease?.lost()) return;
      let response: Record<string, unknown> = { text: result.text, by: result.by, artifacts, usage: result.usage, trace: result.trace, finish: result.finish, ...keptNow(), ...placementOf(result) };
      let bytes = Buffer.byteLength(JSON.stringify(response));
      if (bytes > ANSWER_CEILING_BYTES) {
        response = { ...response, trace: [], traceCount: result.trace.length };
        bytes = Buffer.byteLength(JSON.stringify(response));
      }
      if (bytes > ANSWER_CEILING_BYTES) {
        const wrote = await this.#finish(store, doc.path, "error", { error: { ...tooLarge(bytes), ...keptNow() }, ...placementOf(result) }, lease);
        if (wrote.lost) return;
        this.#deps.record(wrote.written ? { level: "warn", type: "bridge.request_too_large", msg: `a program request for ${request.surface} ended unavailable (too_large): the answer is ${bytes} bytes` } : { level: "warn", type: "bridge.request_unwritten", msg: `a program request's too_large answer could not be written after ${wrote.tries} tries; its caller has not got it` });
        return;
      }
      let wrote = await this.#finish(store, doc.path, "done", { response, ...placementOf(result) }, lease);
      if (wrote.lost) return;
      if (!wrote.written && wrote.refused) {
        // The write is refused for the document itself and no wait will change that: the request must not stay `working`.
        const size = Buffer.byteLength(JSON.stringify(doc.data)) + bytes >= SIZE_SUSPECT_BYTES;
        const fallback = size ? tooLarge(bytes) : { code: "unavailable", message: "the answer could not be written to the request document", detail: { kind: "crash", line: "the answer write was refused" } };
        wrote = await this.#finish(store, doc.path, "error", { error: { ...fallback, ...keptNow() } }, lease);
        if (wrote.lost) return;
        this.#deps.record(wrote.written ? { level: "warn", type: "bridge.request_failed", msg: `a program request for ${request.surface} ended unavailable (${size ? "too_large" : "crash"}): its answer write was refused` } : { level: "warn", type: "bridge.request_unwritten", msg: `a program request's error answer could not be written after ${wrote.tries} tries; its caller has not got it` });
        return;
      }
      this.#deps.record(wrote.written ? { level: "info", type: "bridge.request_done", msg: `a program request for ${request.surface} was answered (${result.text.length} characters)` } : { level: "warn", type: "bridge.request_unwritten", msg: `a program request's done answer could not be written after ${wrote.tries} tries; its caller has not got it` });
      return;
    }
    const detail: Record<string, unknown> = { ...("kind" in result && result.kind ? { kind: result.kind } : {}), ...("until" in result && result.until ? { until: result.until } : {}), line: result.detail, ...placementOf(result) };
    const wrote = await this.#finish(store, doc.path, "error", { error: { code: result.error, message: result.detail, detail, ...("retryAfterSec" in result && result.retryAfterSec !== undefined ? { retryAfter: result.retryAfterSec } : {}), ...keptNow() }, ...placementOf(result) }, lease);
    if (wrote.lost) return;
    this.#deps.record(wrote.written ? { level: "warn", type: "bridge.request_failed", msg: `a program request for ${request.surface} ended ${result.error}${"kind" in result && result.kind ? ` (${result.kind})` : ""}` } : { level: "warn", type: "bridge.request_unwritten", msg: `a program request's error answer could not be written after ${wrote.tries} tries; its caller has not got it` });
  }

  /**
   * working to done or error, the fields named, tried again after each of ANSWER_WRITE_WAITS_MS. A 400 (the document itself is
   * refused, which a wait does not change) is not tried again: `refused` says so, and the caller writes something small.
   */
  async #finish(store: BridgeFirestore, path: string, status: "done" | "error", fields: { response?: unknown; error?: unknown; surface?: string; passedOver?: unknown }, lease: Lease | null = null): Promise<{ written: boolean; tries: number; refused: boolean; lost?: true }> {
    const sleep = this.#deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    for (let tries = 1; ; tries++) {
      const at = new Date(this.#now());
      const data = { status, ...fields, finishedAt: at, updatedAt: at };
      try {
        // Card N1: with a lease in force the request is read first, and the answer is written on that read's update time.
        if (!lease) await store.patch(path, data, { mask: Object.keys(data) });
        else if ((await lease.answer(store, data)) === null) return { written: false, tries, refused: false, lost: true };
        return { written: true, tries, refused: false };
      } catch (error) {
        if (error instanceof BridgeError && error.status === 400 && !(error instanceof AnswerUnread)) return { written: false, tries, refused: true };
      }
      if (tries > ANSWER_WRITE_WAITS_MS.length) return { written: false, tries, refused: false };
      await sleep(ANSWER_WRITE_WAITS_MS[tries - 1]!);
    }
  }

  #error(msg: string): void {
    const said = this.#saidAt.get(msg) ?? -Infinity;
    if (this.#now() - said < ERROR_QUIET_MS) return;
    this.#saidAt.set(msg, this.#now());
    this.#deps.record({ level: "warn", type: "bridge.error", msg });
  }

  #schedule(fn: () => void, ms: number): void {
    const timer = (this.#deps.setTimeout ?? setTimeout)(fn, ms);
    timer.unref?.();
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
}

/** Card F2: the site placed and the candidates passed over, on a done answer and on an error alike; nothing where the request had no candidates. */
/** Front door (contract inference-front-door §12.3, run-contract §15.19): `surface` and `passedOver` are written top-level on the request document as well as nested in the answer, on done and on error alike. */
function placementOf(result: TurnResult): { surface?: string; passedOver?: { site: string; reason: string }[] } {
  const p = result.placement;
  return p ? { ...(p.surface ? { surface: p.surface } : {}), passedOver: p.passedOver } : {};
}

/** The error a too-large answer ends as (contract program-seats §18). */
function tooLarge(bytes: number): { code: "unavailable"; message: string; detail: { kind: "too_large"; bytes: number } } {
  return { code: "unavailable", message: `the answer is ${bytes} bytes; the response ceiling is ${ANSWER_CEILING_BYTES} bytes`, detail: { kind: "too_large", bytes } };
}
