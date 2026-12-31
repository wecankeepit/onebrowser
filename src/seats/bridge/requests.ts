/**
 * The bridge's seat requests (card t1, commit 4; contract 1f4df0b, b4ec0cc; the manager's rulings in plans 91a1c4e and
 * 4572207): bloomwinnow opens a request at `users/{owner}/bridge/v1/requests/{requestId}`, at most one `open` at a
 * time; the daemon finds it by a query, takes it, runs it as a seat turn, and writes the answer back.
 *
 *   find:   (a video request is the video poll's, src/seats/bridge/video.ts, and is left here)
 *           runQuery on requests where status == "open", limit 1: every POLL_IDLE_MS (20 s), every POLL_HOT_MS (5 s)
 *           for POLL_HOT_FOR_MS (10 min) after a take; no query at all while the owner's Chrome is not running.
 *   take:   open → working with startedAt and updatedAt, on the document's update time as a precondition, so a
 *           request is taken once.
 *   run:    the body (`{route: "seat", body: {...}}`) read as POST /api/seat's, its request_id the document's id; a
 *           body that is not one is answered `error` `invalid`. Each trace status is appended as
 *           `items/{seq}` {kind: "status", at, text} while the turn runs. The request is read again every 10 s:
 *           `cancelled` or `expired` stops the turn where it can (before the send nothing is sent; after it the reply
 *           is not read), and nothing more is written, since the bridge may not write a closed request.
 *   answer: working → done {response: {text, by, artifacts, finish, reply, input}} or error {error: {code,
 *           message}}, with finishedAt and updatedAt; the update names only those fields.
 *
 * Every time written is a Firestore timestamp. Nothing here logs a request's text, a reply or a document path.
 */
import type { EventLevel } from "../../api/status.ts";
import { seatCandidatesFrom, seatCheckFrom, seatRequestFrom } from "../../api/seats.ts";
import type { PlacementInfo } from "../../programs/types.ts";
import { elsewhereWords, SEAT_SITES, type SeatSite } from "../catalog.ts";
import { codeRefusal, type SeatAnswer, type SeatTurnRequest } from "../turn.ts";
import type { BridgeFirestore, FirestoreDocument } from "./firestore.ts";
import { BridgeError } from "./auth.ts";
import { ERROR_QUIET_MS, POLL_HOT_FOR_MS, POLL_HOT_MS, POLL_IDLE_MS } from "./index.ts";
import { CLOCK_MARGIN_MS, HOLD_MS } from "../../holds/document.ts";
import { isProgramDocument } from "../../programs/ids.ts";
import type { Lease, Leases } from "./lease.ts";

/** The most open documents a poll looks at: a web seat's request is found among a few program ones (plan 09565ab). */
export const POLL_LOOK = 20;

/** How often a running request is read again for `cancelled` or `expired`. */
export const CANCEL_CHECK_MS = 10_000;

export interface SeatRequestDeps {
  /** Card lw-restart-turns: names work that a restart would cut, by its kind alone; returns what ends it (`Registry.underWay`). */
  underWay?: (label: string) => () => void;
  /** The paired session; null when not paired. */
  session: () => { store: BridgeFirestore; owner: string } | null;
  /** seats.bridge.take_requests (card t1-5): false, no query at all. */
  taking: () => boolean;
  /** The owner's Chrome running now (chromeWatcher): no query while it is not. */
  chromeRunning: () => Promise<boolean>;
  /** Card V4: true while a site's account is another node's to use (`usedElsewhere` of its `seat-<site>`). Absent, never. */
  elsewhere?: (site: SeatSite) => boolean;
  /** Card P1c: a live peer holds the site's identity now: an answer refused as used elsewhere then says `retry: true`. Absent, never. */
  peerHolds?: (site: SeatSite) => boolean;
  /** A seat turn (SeatRunner.turn); a request with `candidates` is placed (front door card F3), its answer saying where. */
  turn: (request: SeatTurnRequest) => Promise<SeatAnswer & { placement?: PlacementInfo }>;
  /** One image to bloomwinnow's inbox, its object's name back (card a1); absent, no image is uploaded. */
  upload?: (requestId: string, n: number, file: { mime: string; data: Buffer }) => Promise<string>;
  /** The ID token refreshed, once before a turn's uploads (card a1). */
  refresh?: () => Promise<void>;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
  /** Card b2: the wait between an answer's write tries (a real wait by default; none in tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Card b2: a long start's `running` answer not written after its tries: the run let go (SeatRunner.letGoUndelivered). */
  undelivered?: (run: string) => void;
  /** Card N1 (contract multi-node §10): this node's name and its leases; absent, the queue behaves as it did before nodes. */
  leases?: Leases;
  /**
   * Card P1d (contract §14.2a, bloomwinnow's answer of 23 December): whether a node named by an open check is gone: its own heartbeat read, and older than a
   * hold's life plus the clock margin (117 s). An unread or absent heartbeat is not gone. Absent, no check addressed to another node is ever claimed.
   */
  nodeGone?: (node: string) => Promise<boolean>;
  /**
   * Card EA1 (contract §5.9): a turn has answered and its page is still being put back. A request that comes meanwhile stays `open`, neither taken nor refused busy; it is taken once the
   * runner is free, and its wait is inside its own deadline. Absent, never.
   */
  puttingBack?: () => boolean;
  /** The runner is held, or something waits for it: a request that only onebrowser's code may work is then left untaken. Absent, never. */
  busy?: () => boolean;
  /** Contract chrome-accounts §2: whether sites can have lines of their own now; the site whose line a request goes in; whether a turn is on a site. Absent, one request at a time. */
  lanes?: () => boolean;
  laneOf?: (request: SeatTurnRequest) => SeatSite | null;
  siteBusy?: (site: SeatSite) => boolean;
  /** Card P1d: the site of an open run (`running`, or `timeout` with its late visit owed) this node has in its store, else null. */
  runSite?: (run: string) => SeatSite | null;
}

/** A node's heartbeat is gone for a check's purpose when it is as old as a hold's life plus the clock margin (the 117 s of §14.5). */
export const NODE_GONE_MS = HOLD_MS + CLOCK_MARGIN_MS;
/** How long a node's gone/alive answer is kept, so a poll every few seconds does not read its heartbeat each time. */
const GONE_KEPT_MS = 15_000;

/** The heartbeat document as read (null: there is none): gone only when it has a `lastSeen` that is `NODE_GONE_MS` or more before `now`. */
export function heartbeatGone(heartbeat: Record<string, unknown> | null, now: number): boolean {
  if (!heartbeat) return false;
  const seen = Date.parse(String(heartbeat["lastSeen"] ?? ""));
  return Number.isFinite(seen) && now - seen >= NODE_GONE_MS;
}

/**
 * Card b2 (bloomwinnow's first long start, 23:22Z on 17 November: its rule refused our `running` write): the waits
 * between an answer's write tries, five tries in about 52 s, for every answer.
 */
export const ANSWER_WRITE_WAITS_MS = [2_000, 5_000, 15_000, 30_000] as const;

/** Card b2: an answer written on a later try says which. */
const triedWords = (tries: number) => (tries > 1 ? `; written on try ${tries}` : "");

/** Card V4: the web sites a request's body names: its `site`, or its candidates'. */
export function sitesNamed(data: Record<string, unknown>): SeatSite[] {
  const body = data["body"];
  if (!body || typeof body !== "object") return [];
  const { site, candidates } = body as { site?: unknown; candidates?: unknown };
  const all = [site, ...(Array.isArray(candidates) ? candidates.map((c: unknown) => (c && typeof c === "object" ? (c as { site?: unknown }).site : null)) : [])];
  return SEAT_SITES.filter((known) => all.includes(known));
}

/** Card P1c: the same sites in the order the request names them (its `site` first, then its candidates'), each once. */
export function sitesInOrder(data: Record<string, unknown>): SeatSite[] {
  const body = data["body"];
  if (!body || typeof body !== "object") return [];
  const { site, candidates } = body as { site?: unknown; candidates?: unknown };
  const all = [site, ...(Array.isArray(candidates) ? candidates.map((c: unknown) => (c && typeof c === "object" ? (c as { site?: unknown }).site : null)) : [])];
  const known = all.filter((s): s is SeatSite => typeof s === "string" && (SEAT_SITES as readonly string[]).includes(s));
  return [...new Set(known)];
}

/** Card P1c (contract §14.2): a node that does not hold the first site a request names waits this long before taking it for the sites it does. */
export const FIRST_SITE_WAIT_MS = 20_000;

/** Contract gemini-by-code §3: a request that only onebrowser's code may work is not worked later than this after it was opened; its sender withdraws it then. */
export const CODE_LATE_MS = 60_000;

/** Whether a document's body asks for onebrowser's code alone. */
function codeOnly(data: Record<string, unknown>): boolean {
  const body = data["body"];
  return !!body && typeof body === "object" && (body as { driver?: unknown }).driver === "code";
}

/** Whether a document was opened within CODE_LATE_MS, by `openedAt`, or `createdAt` where that is missing; a time that is missing or can't be read is no. */
export function openedLately(data: Record<string, unknown>, now: number): boolean {
  const said = data["openedAt"] ?? data["createdAt"];
  return typeof said === "string" && now - Date.parse(said) <= CODE_LATE_MS;
}

/** A long-run check (`{check: {run}}`) names no site: it goes to the node that started the run, by the document's `node` (§10.7), whatever sites this one holds. */
function isCheck(data: Record<string, unknown>): boolean {
  const body = data["body"];
  return !!body && typeof body === "object" && "check" in body;
}

export class SeatRequests {
  readonly #deps: SeatRequestDeps;
  #hotUntil = 0;
  readonly #saidAt = new Map<string, number>();
  /** Card P1c: when this node first looked at each open request that names a site it does not hold first (the 20 s wait runs from there). */
  readonly #firstSeen = new Map<string, number>();
  #running = false;
  /** The sites whose own line works a request now, beside the runner's (contract chrome-accounts §2). */
  readonly #lanes = new Set<SeatSite>();
  #looking = false;
  #started = false;
  /** Card P1d: each node's last answer of "gone", with when it was read. */
  readonly #gone = new Map<string, { at: number; gone: boolean }>();
  /** Card P1d: the open checks this node took though they were addressed to a gone node: their answers say who answered. */
  readonly #claimed = new Set<string>();

  constructor(deps: SeatRequestDeps) {
    this.#deps = deps;
  }

  get running(): boolean {
    return this.#running || this.#lanes.size > 0;
  }

  /** The poll's loop, from now. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    const loop = async () => {
      // A turn that breaks must neither end the process nor the loop; the request's lease lapses and the sweep answers it.
      const broke = (error: unknown) => this.#error(`the request poll broke: ${error instanceof Error ? error.name : "unknown"}`);
      const job = await this.#look().catch(broke);
      // Where a site has a line of its own, the next request is looked for while this one is worked.
      const done = job?.work.catch(broke);
      if (this.#deps.lanes?.() !== true) await done;
      this.#schedule(() => void loop(), this.#now() < this.#hotUntil ? POLL_HOT_MS : POLL_IDLE_MS);
    };
    this.#schedule(() => void loop(), POLL_IDLE_MS);
  }

  #elsewhere(site: SeatSite): boolean {
    return this.#deps.elsewhere?.(site) === true;
  }

  /**
   * Card V4, P1c (contract §14.2): whether this node takes a request now. A request naming several sites is taken by a node holding at least one of them,
   * which then considers only the sites it holds, in the request's order; a node that does not hold the FIRST site named waits 20 s (from its own first
   * look) so the node that does take it first. A check names no site and is the addressed node's. One that names none at all is taken only where all
   * three are held.
   */
  #ours(doc: FirestoreDocument): boolean {
    const data = doc.data;
    if (isCheck(data)) return true;
    const named = sitesInOrder(data);
    if (named.length === 0) return !SEAT_SITES.some((site) => this.#elsewhere(site));
    if (named.every((site) => this.#elsewhere(site))) return false;
    if (!this.#elsewhere(named[0]!)) return true;
    const id = doc.path.split("/").at(-1) ?? doc.path;
    const now = this.#now();
    const seen = this.#firstSeen.get(id) ?? now;
    this.#firstSeen.set(id, seen);
    for (const [other, at] of this.#firstSeen) if (now - at > 10 * 60_000) this.#firstSeen.delete(other);
    return now - seen >= FIRST_SITE_WAIT_MS;
  }

  /**
   * Card P1d (§14.2a): a check addressed to another node is this node's to answer when that node is gone (no heartbeat for 117 s) and this node holds
   * the run's site and has the run. bloomwinnow's rule never looks at the node named; the claim in a transaction on `status == open` is the take's.
   */
  async #goneCheck(doc: FirestoreDocument): Promise<boolean> {
    const named = doc.data["node"];
    if (typeof named !== "string" || named === "" || !isCheck(doc.data)) return false;
    const body = doc.data["body"] as { check?: { run?: unknown } };
    const run = body.check?.run;
    const site = typeof run === "string" ? (this.#deps.runSite?.(run) ?? null) : null;
    if (site === null || this.#elsewhere(site) || !this.#deps.nodeGone) return false;
    const now = this.#now();
    const kept = this.#gone.get(named);
    let gone = kept && now - kept.at < GONE_KEPT_MS ? kept.gone : null;
    if (gone === null) {
      try {
        gone = await this.#deps.nodeGone(named);
      } catch {
        gone = false;
      }
      this.#gone.set(named, { at: now, gone });
    }
    if (gone) this.#claimed.add(doc.path);
    return gone;
  }

  /** One look for an open request, and the turn if there is one. */
  async poll(): Promise<void> {
    await (await this.#look())?.work;
  }

  /** The site whose own line works a document's request, or null for the runner's: read as it is when it is taken. */
  #laneOf(doc: FirestoreDocument): SeatSite | null {
    if (!this.#deps.laneOf || this.#deps.lanes?.() !== true || doc.data["route"] !== "seat" || isCheck(doc.data)) return null;
    const request = seatRequestFrom({ ...(doc.data["body"] as Record<string, unknown>), request_id: "looked at" }, this.#now());
    return typeof request === "string" ? null : this.#deps.laneOf(request);
  }

  /** Whether the line a document's request goes in is free. */
  #free(doc: FirestoreDocument): boolean {
    const lane = this.#laneOf(doc);
    if (lane) return !this.#lanes.has(lane) && this.#deps.siteBusy?.(lane) !== true;
    // Card EA1: the answer of the last turn went out as soon as it was read; the page is still being put back, and nothing is taken until it is.
    if (this.#running || this.#deps.puttingBack?.() === true) return false;
    const named = sitesInOrder(doc.data);
    if (named.length > 0 && named.every((site) => this.#lanes.has(site))) return false;
    return !(codeOnly(doc.data) && this.#deps.busy?.() === true);
  }

  async #look(): Promise<{ work: Promise<void> } | null> {
    // Card V4: with every site another node's, nothing is asked at all, whatever Chrome runs here.
    if (this.#looking || !this.#deps.taking() || SEAT_SITES.every((site) => this.#elsewhere(site))) return null;
    if ((this.#running || this.#deps.puttingBack?.() === true) && this.#deps.lanes?.() !== true) return null;
    this.#looking = true;
    try {
      return await this.#find();
    } finally {
      this.#looking = false;
    }
  }

  async #find(): Promise<{ work: Promise<void> } | null> {
    const session = this.#deps.session();
    if (!session) return null;
    if (!(await this.#deps.chromeRunning().catch(() => false))) return null;
    let open: FirestoreDocument[];
    try {
      const looked = (await session.store.where(`users/${session.owner}/bridge/v1`, "requests", "status", "open", POLL_LOOK)).filter((d) => !isProgramDocument(d.data) && d.data["route"] !== "video" && d.data["route"] !== "speech");
      open = [];
      for (const d of looked) if ((this.#deps.leases?.mine(d.data) ?? true) || (await this.#goneCheck(d))) open.push(d);
    } catch (error) {
      this.#error(error instanceof BridgeError ? error.message : "the request query failed");
      return null;
    }
    // Asked after the query too: a hold may have gone while it ran.
    open = open.filter((d) => this.#ours(d) && this.#free(d));
    const next = open[0];
    if (!next) return null;
    for (const path of this.#claimed) if (!open.some((d) => d.path === path)) this.#claimed.delete(path);
    const lane = this.#laneOf(next);
    if (lane) this.#lanes.add(lane);
    else this.#running = true;
    const ended = this.#deps.underWay?.("seat request");
    return {
      work: this.#take(session.store, next).finally(() => {
        ended?.();
        this.#claimed.delete(next.path);
        if (lane) this.#lanes.delete(lane);
        else this.#running = false;
      }),
    };
  }

  async #take(store: BridgeFirestore, doc: FirestoreDocument): Promise<void> {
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
    this.#hotUntil = this.#now() + POLL_HOT_FOR_MS;
    const body = doc.data["route"] === "seat" ? doc.data["body"] : undefined;
    // Start-and-check: a body `{check: {run}}` checks a long run this bridge started; any other is a turn's.
    const withId = body && typeof body === "object" ? { ...(body as Record<string, unknown>), request_id: id } : body;
    let request = doc.data["route"] !== "seat" ? 'a request\'s "route" must be "seat"' : (seatCandidatesFrom(withId, this.#now()) ?? seatCheckFrom(withId, "bridge", this.#now()) ?? seatRequestFrom(withId, this.#now()));
    if (typeof request === "string") {
      this.#deps.record({ level: "warn", type: "bridge.request_invalid", msg: `a request was answered invalid: ${request}` });
      await this.#finish(store, doc.path, "error", { error: { code: "invalid", message: request } }, lease);
      return;
    }
    if (request.driver === "code" && !openedLately(doc.data, this.#now())) {
      const { message, kind, sent, detail } = codeRefusal(request.site, `it was not opened within the last ${CODE_LATE_MS / 1000} seconds, or its time can't be read`);
      const wrote = await this.#finish(store, doc.path, "error", { error: { code: "unavailable", message, detail: { kind, sent } } }, lease);
      if (wrote.lost) return;
      if (wrote.written) this.#deps.record({ level: "warn", type: "bridge.request_failed", msg: `a seat request for ${request.site} ended unavailable: ${detail}${triedWords(wrote.tries)}` });
      else this.#unwritten("error", wrote);
      return;
    }
    // Card P1c (§14.2): of the sites a request names, this node considers only those it holds, in the request's order. A hold may have gone between the
    // look and the take: then nothing is sent, and the answer says so, `retry` where a live peer holds the site now.
    if (typeof request !== "string" && request.candidates) {
      const held = request.candidates.filter((c) => !this.#elsewhere(c.site as SeatSite));
      if (held.length === 0) {
        await this.#elsewhereAnswer(store, doc.path, request.candidates.map((c) => c.site as SeatSite), lease);
        return;
      }
      if (held.length < request.candidates.length) request = { ...request, site: held[0]!.site, candidates: held };
    }
    this.#deps.record({ level: "info", type: "bridge.request_taken", msg: request.check ? "a check of a long run was taken" : request.candidates ? `a seat request for ${request.candidates.length} candidates (${request.candidates.map((c) => c.site).join(", ")}) ${request.mode} was taken` : `a seat request for ${request.site} ${request.mode} was taken` });

    // Items in order, one write at a time; and the request read again every CANCEL_CHECK_MS while the turn runs.
    let seq = 0;
    let items: Promise<void> = Promise.resolve();
    const item = (text: string, at: string) => {
      const n = ++seq;
      items = items.then(() => store.patch(`${doc.path}/items/${n}`, { kind: "status", at: new Date(at), text }, { exists: false }).then(() => undefined, () => undefined));
    };
    let closed: string | null = null;
    let watching = true;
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
    let answer: SeatAnswer & { placement?: PlacementInfo };
    try {
      // Card b1: a bridge request waits for a busy runner up to its deadline.
      answer = await this.#deps.turn({ ...request, fromBridge: true, cancelled: () => closed !== null || (lease?.lost() ?? null) !== null, onStatus: (status, at) => item(status, at) });
    } catch (error) {
      watching = false;
      throw error;
    }
    // Card lw-own-renewal: a turn with files goes on being re-read, and its lease renewed, until they are up.
    if (!answer.ok || "status" in answer || !answer.files?.length) watching = false;
    const closedHere = () => this.#deps.record({ level: "info", type: "bridge.request_closed", msg: `a seat request was ${closed} on the sender's side; the turn stopped and nothing more was written` });
    await items;
    // Card N1: a lost lease writes nothing (said already as bridge.lease_lost), whatever the turn came to.
    if (lease?.lost() && !closed) return;
    if (closed) return closedHere();
    if (answer.ok && "status" in answer) {
      const wrote = answer.status === "running" ? await this.#finish(store, doc.path, "running", { run: answer.run, retryAfter: answer.retryAfter, ...(lease ? { node: lease.node } : {}) }, lease) : await this.#finish(store, doc.path, "done", { response: { status: "ended", run: answer.run, state: answer.state, reply: answer.reply } }, lease);
      if (wrote.lost) return;
      if (wrote.written) this.#deps.record({ level: "info", type: "bridge.request_done", msg: `a long run's request was answered ${answer.status}${triedWords(wrote.tries)}` });
      else {
        this.#unwritten(answer.status, wrote);
        // Card b2: a run its caller never heard of is let go, so it holds no site's slot.
        if (answer.status === "running") this.#deps.undelivered?.(answer.run);
      }
      return;
    }
    if (answer.ok) {
      // Each image and file to the inbox before `done` (cards a1, f2): the artifact gets its object's name; a failed upload leaves
      // that artifact out, said as service and status only.
      const artifacts: typeof answer.response.artifacts = [];
      if (answer.files?.length && this.#deps.upload) {
        try {
          await this.#deps.refresh?.();
        } catch (error) {
          this.#error(error instanceof BridgeError ? `the token could not be refreshed for an upload: ${error.message}` : "the token could not be refreshed for an upload");
        }
        for (let i = 0; i < answer.files.length && !closed && !lease?.lost(); i++) {
          try {
            const path = await this.#deps.upload(id, i + 1, answer.files[i]!);
            artifacts.push({ ...answer.response.artifacts[i]!, path });
          } catch (error) {
            this.#error(error instanceof BridgeError ? `a file could not be uploaded: ${error.message}` : "a file could not be uploaded");
          }
        }
      }
      watching = false;
      if (closed) return closedHere();
      if (lease?.lost()) return;
      const wrote = await this.#finish(store, doc.path, "done", { response: { ...answer.response, artifacts, input: answer.input, ...placementOf(answer) }, ...placementOf(answer) }, lease);
      if (wrote.lost) return;
      if (wrote.written) this.#deps.record({ level: "info", type: "bridge.request_done", msg: `a seat request for ${request.site} was answered (${answer.response.reply.chars} characters)${triedWords(wrote.tries)}` });
      else this.#unwritten("done", wrote);
    } else {
      const wrote = await this.#finish(store, doc.path, "error", { error: { code: answer.error, message: answer.message, detail: { ...(answer.kind ? { kind: answer.kind } : {}), sent: answer.sent ?? true, ...(answer.n !== undefined ? { n: answer.n } : {}), ...(answer.retryAfter !== undefined ? { retryAfter: answer.retryAfter } : {}), ...(answer.until ? { until: answer.until } : {}), ...placementOf(answer) }, ...(answer.retry ? { retry: true } : {}) }, ...placementOf(answer) }, lease);
      if (wrote.lost) return;
      if (wrote.written) this.#deps.record({ level: "warn", type: "bridge.request_failed", msg: `a seat request for ${request.site} ended ${answer.error}: ${answer.detail}${triedWords(wrote.tries)}` });
      else this.#unwritten("error", wrote);
    }
  }

  /** Card P1c: a taken request whose every named site went to another node before the turn: `unavailable`, kind `elsewhere`, `sent: false` always. */
  async #elsewhereAnswer(store: BridgeFirestore, path: string, sites: SeatSite[], lease: Lease | null): Promise<void> {
    const retry = sites.some((site) => this.#deps.peerHolds?.(site) === true);
    const message = `${elsewhereWords(sites[0]!)}. ${retry ? "Trying again on the other machine can help." : "Trying again will not help here."}`;
    const wrote = await this.#finish(store, path, "error", { error: { code: "unavailable", message, detail: { kind: "elsewhere", sent: false }, ...(retry ? { retry: true } : {}) } }, lease);
    if (wrote.lost) return;
    if (wrote.written) this.#deps.record({ level: "warn", type: "bridge.request_failed", msg: `a seat request was answered unavailable: its sites went to another node before the turn (nothing was sent)` });
    else this.#unwritten("error", wrote);
  }

  /**
   * working → done, error or running, naming only the fields the bridge may write. Card b2: tried again after each of
   * ANSWER_WRITE_WAITS_MS on a failure (a 403 is also a request bloomwinnow closed meanwhile, or a rule refusing the
   * write); whether it was written, after how many tries, and the last failure's service and status.
   */
  async #finish(store: BridgeFirestore, path: string, status: "done" | "error" | "running", fields: { response?: unknown; error?: unknown; run?: string; retryAfter?: number; surface?: string; passedOver?: unknown; node?: string }, lease: Lease | null = null): Promise<{ written: boolean; tries: number; last: string | null; lost?: true }> {
    const sleep = this.#deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    let last: string | null = null;
    for (let tries = 1; ; tries++) {
      const at = new Date(this.#now());
      const data = { status, ...fields, ...(lease && this.#claimed.has(path) ? { node: lease.node } : {}), finishedAt: at, updatedAt: at };
      try {
        // Card N1: with a lease in force the request is read first, and the answer is written on that read's update time.
        if (!lease) await store.patch(path, data, { mask: Object.keys(data) });
        else if ((await lease.answer(store, data)) === null) return { written: false, tries, last, lost: true };
        return { written: true, tries, last };
      } catch (error) {
        last = error instanceof BridgeError ? error.message : "unknown";
      }
      if (tries > ANSWER_WRITE_WAITS_MS.length) return { written: false, tries, last };
      await sleep(ANSWER_WRITE_WAITS_MS[tries - 1]!);
    }
  }

  /** Card b2: an answer not written after its tries, said as such (never "answered"). */
  #unwritten(status: string, wrote: { tries: number; last: string | null }): void {
    this.#deps.record({ level: "warn", type: "bridge.request_unwritten", msg: `a seat request's ${status} answer could not be written after ${wrote.tries} tries (${wrote.last ?? "unknown"}); its caller has not got it` });
  }

  /** A failure, the same words at most once in ERROR_QUIET_MS (a query failing every 20 s is one line). */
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

/**
 * Front door card F3 (contract §12.3, as F2 writes it for the program surfaces): where a placed request ran and what was passed over.
 * `surface` only where a candidate was placed; none at all for a request without candidates. Written top-level on the request document
 * (bloomwinnow's rule allows exactly these names) and nested in `response` or `error.detail`.
 */
function placementOf(answer: { placement?: PlacementInfo }): { surface?: string; passedOver?: { site: string; reason: string }[] } {
  const p = answer.placement;
  return p ? { ...(p.surface ? { surface: p.surface } : {}), passedOver: p.passedOver } : {};
}
