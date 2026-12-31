/**
 * The bloomwinnow bridge (card t1; plans b69d2f9, 03558d3, 91a1c4e; contract b4ec0cc, 9e5cd30, 752fe95, 1f4df0b):
 * the daemon's anonymous identity in project bloomwinnow, paired to the owner's account, through which it will
 * write a heartbeat and the catalogs and take seat requests (commits 3 and 4).
 *
 * Commit 2, pairing. The owner's page asks (POST /api/seats/bridge/pair); the daemon signs in (resuming its file,
 * or signing up), calls `bridgeHello` and answers the one-time code to that page alone, never to a log line or an
 * event. It then reads `bridges/{its uid}` every 5 s until the code expires: not-found is "not yet"; `{ownerUid}` is
 * paired, written to the identity file, and the ID token refreshed once so the bridge claim is in it. A refused
 * identity is "uid lost, pair again": an attention row, and the bridge stops until the owner pairs.
 *
 * Commit 3, the documents bloomwinnow's selector reads (contract 752fe95, 1f4df0b, 73f6da4): while paired, the
 * heartbeat `users/{owner}/bridge/v1/status/heartbeat` every heartbeat_s (30 s) — {lastSeen, version, build, busy,
 * seats: [{site, drivable, readAt}]} — and `catalog/{site}` after each stored reading, with every time a Firestore
 * timestamp. A seat is drivable when its site's controls were found at its last reading and the owner's Chrome is
 * running now (read from its process, never by a browse call); with Chrome closed every seat says false.
 *
 * Commit 4: a refused heartbeat reads bridges/{uid} at once (not found is lost), and `session()` gives the paired
 * client to the seat requests' listener (requests.ts).
 *
 * States: off (no seats.bridge), unpaired, pairing, paired, lost.
 */
import { shownReadAt } from "../carried.ts";
import { isMini } from "../../holds/mini.ts";
import { createHash } from "node:crypto";
import { createWriteStream, rmSync } from "node:fs";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import type { EventLevel } from "../../api/status.ts";
import { FileTooLarge } from "../files.ts";
import type { StoredSeatCatalog } from "../../store/index.ts";
import { FILE_CAPS, SEAT_SITES, withLimits, type LimitsTable, type PublishRules } from "../catalog.ts";
import type { SeatsBridgeConfig } from "../../config/schema.ts";
import { DASHBOARD_BEAT_FIELD } from "../../holds/peer-nodes.ts";
import { failureKind } from "../../policy/reach.ts";
import { AUTH_ENDPOINTS, BridgeAuth, BridgeError, BridgeLost, PairRefused, readIdentity } from "./auth.ts";
import { BridgeFirestore, FIRESTORE_ENDPOINT } from "./firestore.ts";

/** How often a pairing in progress reads `bridges/{uid}`. */
export const PAIR_POLL_MS = 5_000;
/** The request poll (commit 4; bloomwinnow's ask, contract 1f4df0b): idle, and hot for ten minutes after a take. */
export const POLL_IDLE_MS = 20_000;
export const POLL_HOT_MS = 5_000;
export const POLL_HOT_FOR_MS = 10 * 60_000;

/** `claimed` (card OS1): an account has used the code and waits for a yes on this computer. */
export type BridgeState = "off" | "unpaired" | "pairing" | "claimed" | "paired" | "lost";

/** Card OS1: how long a claim waits for the yes. */
export const CLAIM_WAIT_MS = 10 * 60_000;

/** Card OS1: the claim the page asked about is not the one that stands, or none does. */
export class NoSuchClaim extends Error {
  constructor() {
    super("there is no pairing waiting for a yes here; pair again");
    this.name = "NoSuchClaim";
  }
}

export interface BridgeDeps {
  config: () => SeatsBridgeConfig | null;
  /** The config's `seats.limits` (card e1): added to each catalog as it is pushed, never stored with a reading. */
  limits?: () => LimitsTable;
  /** Card a1: the live `seats.agentic` and `seats.levels`, added to each catalog as it is pushed. */
  publish?: () => PublishRules;
  /**
   * Card N1 (contract multi-node §10.1, §10.2): this daemon's node name. With it the heartbeat and every catalog are also written under
   * `nodes/{node}/`, after the old paths; a refused per-node write is counted and said once and never stops the old-path write. Absent, none are.
   * Card R1b: a node whose name is not `mini` writes only there, on every role (the old paths are the mini's until bloomwinnow reads the others).
   */
  node?: string;
  /**
   * Card N2 (contract multi-node §9): a program-only node. Its heartbeat is `programOnlyHeartbeat` (no seats, driver, budget or busy);
   * it writes only under `nodes/{node}/` and never the mini's single-node documents (`status/heartbeat`, `catalog/*`, `profile/current`),
   * which a second writer would overwrite. Absent, every write is as before.
   */
  programOnly?: boolean;
  /**
   * Card R1f: whether this node has web seats (signed-in chat sites in a Chrome it drives). Absent, it has. Without them, a whole daemon's heartbeat
   * is the program-only shape (seats [], none of driver, code, budget, busy, webTotal, downloadTotal) plus its holds fields, and it publishes no web catalog:
   * bloomwinnow's reader takes a node with a non-empty `seats` list for a web node, and when the mini is stale that node's driver, budget and
   * webTotal win and its three sites read as up. Read at every beat, so a reload applies it.
   */
  webSeats?: () => boolean;
  /** BRIDGE_AUTH_FILE in the daemon. */
  file: string;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  /** The "uid lost, pair again" row: raised with words, cleared with null. */
  noteLost: (detail: string | null) => void;
  /** The owner pressed Disconnect: what came from the service and still waits or runs ends (`ProgramRequests.end`). */
  disconnected?: () => void;
  /** Internal: the services' bases, set only by tests. */
  endpoints?: { identity: string; token: string; firestore: string; functions: string; storage?: string };
  fetch?: typeof fetch;
  /** Card LC6: a Firestore call that had no answer, with its error (`BridgeFirestore`'s `failed`). */
  callFailed?: (error: unknown) => void;
  now?: () => number;
  /** The timer, injected in tests. */
  setTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
  /** The stored catalogs, and whether one is drivable by its last reading (commit 3). */
  catalogs?: () => StoredSeatCatalog[];
  drivable?: (stored: StoredSeatCatalog | null) => boolean;
  /**
   * Card GR1: whether the holds this node's web seats depend on are settled (read, and any take landed), so `drivable` is an answer and not a guess. While not, for
   * at most HOLD_UNKNOWN_MS from the start of the beating, the node writes no heartbeat and no catalog: it says nothing rather than "not drivable". Absent: always.
   */
  holdsDecided?: () => boolean;
  /** Card GR1: the timer of the seat watch (SEAT_WATCH_MS), apart from `setTimeout` so a test's beat timers are untouched. */
  watchTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
  /**
   * Card R1 (contract multi-node §11.5, the manager's Q6 ruling): fields added to a whole-daemon node's heartbeat while `holds.enabled`:
   * `standbyUse` (the navigations this node made on identities it does not hold, by count key) and `standbyPauses`. The holder reads them.
   */
  heartbeatExtra?: () => Record<string, unknown>;
  /** Card P2 (write, then read): this node's own heartbeat document was just written, with what `heartbeatExtra` said at that write. */
  heartbeatPushed?: (written: Record<string, unknown>) => void;
  /** A seat turn running now that the bridge did not hand it, or a make (card b1): the heartbeat's `busy`. */
  busy?: () => boolean;
  /** The owner's Chrome running now (chromeWatcher). */
  chromeRunning?: () => Promise<boolean>;
  version?: string;
  build?: string;
  /** The day's seat turns against the budget (card t1-5), for the owner's page and the heartbeat. */
  turnsToday?: () => { count: number; budget: number } | null;
  /** seats.bridge.take_requests now (card h1): the heartbeat says whether requests are being asked for. */
  taking?: () => boolean;
  /** Whether the driver can run (card h2): while it cannot, the heartbeat says why and `taking` is false. */
  driver?: () => { ok: boolean; why?: string; until?: string };
  /** What onebrowser's own page driver can take now, by site (contract proposals/gemini-by-code.md §2); `running`, the owner's Chrome. */
  code?: (running: boolean) => Record<string, unknown>;
  /** Whether a text can be read aloud here now (contract proposals/aistudio-by-code.md §3); null, not switched on here, and the heartbeat has no `speech`. */
  speech?: (running: boolean) => Record<string, unknown> | null;
  programs?: {
    heartbeat: () => Record<string, unknown>;
    catalogs: () => readonly { site: string; readAt: string }[];
    /** Card N2 (contract multi-node §10.10): the account's `parallel` for a surface, stated by the OLD catalog document alone (the node's own states the node's share). Undefined: the old one states what the node's does. */
    accountParallel?: (site: string) => number | undefined;
    /** Card SH2: the surfaces whose share waits just now (their catalogs leave `parallel` out), asked in memory; absent: the watch never looks at them. */
    waiting?: () => readonly string[];
  };
  /**
   * Card K1 (contract program-seats §28): the heartbeat's `limits`, each total `{ value, basis, measuredAt? }`, read at every beat so a config
   * change shows at the next one. `programTotal` is absent while programs are off.
   */
  concurrency?: () => { webTotal?: ConcurrencyLimit; programTotal?: ConcurrencyLimit; downloadTotal?: ConcurrencyLimit };
  /**
   * Front door card F3 (contract §12.1): the three web sites' `surfaces` entries, keyed by the full site string (chatgpt.com, ...), from whether
   * the owner's Chrome is running and the time. They are written whole with the map: no field path names a key with a dot.
   */
  webSurfaces?: (running: boolean, now: number) => Record<string, unknown>;
  /**
   * Payments card P2 (contract §10): the profile document's content (without `readAt`), or null while publishing is off.
   * Written to `users/{owner}/bridge/v1/profile/current` when its content changes or the last write is PROFILE_REPUSH_MS old.
   */
  profile?: () => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  /**
   * Payments card P3: the sealed copies of the shared keys. Called on each heartbeat once paired, with the documents' client and
   * the owner; not awaited (a pass reads the Keychain and may take a moment, and never throws or overlaps itself).
   */
  seal?: { pass(client: BridgeFirestore, owner: string): Promise<void> };
  /**
   * Payments card P4: the spend bloomwinnow reports, read at most once a minute and only while `payments.spend` is on. Called on each
   * heartbeat once paired, like `seal`: not awaited, never throws, never overlaps itself.
   */
  spend?: { pass(client: BridgeFirestore, owner: string): Promise<void> };
}

/** A program catalog is written again at least this often, though it has not changed, so its `readAt` stays fresh. */
export const PROGRAM_CATALOG_REPUSH_MS = 6 * 3_600_000;

/** The profile is written again after this long though nothing changed, so its `readAt` is never more than a day old (plan 7963bcd). */
export const PROFILE_REPUSH_MS = 12 * 3_600_000;
/** After a refused profile write, the next try waits this long, so a rule not yet live is a line every ten minutes, not every beat. */
export const PROFILE_RETRY_MS = 10 * 60_000;
/**
 * Card N1: after a refused per-node write, the next try waits this long, so rules not yet live are one line, not one per beat. Card HB1: a refusal
 * only (a 4xx); any other failure is tried again at the next beat.
 */
export const NODE_RETRY_MS = 10 * 60_000;

/** Firebase Storage's REST address (card a1). */
export const STORAGE_ENDPOINT = "https://firebasestorage.googleapis.com/v0";
/** Card lw-own-renewal: one upload's time limit: 30 s and a second more for each 100,000 bytes, so 20 MB, the largest file sent, has about four minutes. */
export const uploadLimitMs = (bytes: number): number => 30_000 + Math.ceil(bytes / 100_000) * 1_000;

/** A total in the heartbeat's `limits`: its value, how it is known, and when it was measured (measured only). */
export interface ConcurrencyLimit {
  value: number;
  basis: "structural" | "measured" | "declared" | "rule";
  measuredAt?: string;
}

/**
 * Card N2: a program-only node's heartbeat, the one place its shape is set (contract multi-node §9; the manager's ruling): `seats: []`, and none
 * of `driver`, `budget`, `busy`, `webTotal` or `downloadTotal`. `taking` is the switch alone: no Chrome stands between it and a request.
 */
export function programOnlyHeartbeat(input: { at: number; version: string; build: string; taking: boolean; surfaces: Record<string, unknown>; limits?: { programTotal?: ConcurrencyLimit } | undefined }): Record<string, unknown> {
  return {
    lastSeen: new Date(input.at),
    version: input.version,
    build: input.build,
    seats: [],
    taking: input.taking,
    ...(Object.keys(input.surfaces).length ? { surfaces: input.surfaces } : {}),
    ...(input.limits?.programTotal ? { limits: { programTotal: input.limits.programTotal } } : {}),
  };
}

/**
 * Card R1f: whether a daemon has web seats, for its heartbeat. The seat runner drives the owner's own Chrome (no profile is named for a site),
 * so there is no profile test; the config's own statement is `seats.scheduled_readings`, which a node whose `seats` block is only its bridge sets to
 * false because "it has no signed-in chat sites to read". The mini (or a daemon with no node name) always has them, whatever it says about readings.
 */
export function hasWebSeats(node: string | undefined, seats: { scheduled_readings?: boolean } | null | undefined): boolean {
  return isMini(node) || seats?.scheduled_readings !== false;
}

/** The same bridge.error words are said at most once in this long, so a heartbeat failing every 30 s is one line. */
export const ERROR_QUIET_MS = 10 * 60_000;
/** Card R1e: a start that could not reach bloomwinnow (not a refused identity) tries again after this, doubling to the longest. */
/**
 * Card GR1: the longest a restarted node says nothing of its web seats while it has not read its own holds (one tick of the holds is 5 s; the first read takes
 * a second): past it, "in doubt, not drivable", as before. Measured on 23 December 2026: the hold was back 5 s after the false catalogs were written.
 */
export const HOLD_UNKNOWN_MS = 15_000;
/** Card GR1: how often a node looks whether a seat's `drivable` (its holds) has changed since the last beat, so a change is said at once and not at the next beat. */
export const SEAT_WATCH_MS = 1_000;
/**
 * Card GR1: the watch's own beats come at most this often (the first at once); a seat that flips on a bad line is told once each time, and the last state
 * always in the end (each look compares with what the last beat said), not a write a second.
 */
export const SEAT_WATCH_FLOOR_MS = 5_000;
/**
 * Card GR1: at the first beat of a process the web catalogs go before the heartbeat, so a reader never sees a living node with the old catalogs' `drivable`;
 * the heartbeat does not wait for them longer than this (a catalog write that fails or hangs does not hold it up: another node judges by it whether this one is alive).
 */
export const CATALOGS_FIRST_MS = 5_000;
/**
 * The first try after a start that got no answer, once: such a failure is often over in a moment (one 503 at the mini's start on 26 December 2026 held its
 * identities back for 40 s). Not after a refusal, a "too many requests" among them.
 */
export const START_RETRY_SOON_MS = 2_000;
export const START_RETRY_MS = 30_000;
export const START_RETRY_MAX_MS = 5 * 60_000;

export interface BridgeStatus {
  configured: boolean;
  state: BridgeState;
  paired: boolean;
  pairedAt: string | null;
  /** When the code being paired expires, while pairing. */
  pairingUntil: string | null;
  /**
   * Card OS1: with `claimed`, when the code was used and until when a yes is taken, and the claiming account's address where bloomwinnow wrote one, to be shown to the
   * person at the computer alone (the route drops it for anyone else). Never the account's id.
   */
  claim: { at: string; until: string; account?: string } | null;
  /** The last heartbeat written, while paired. */
  heartbeatAt: string | null;
  /** seats.bridge.take_requests: whether bloomwinnow's seat requests are asked for (card t1-5). */
  takingRequests: boolean;
  /** Card R1e: since when a start that could not reach bloomwinnow is trying again (30 s, doubling to 5 min), or null. */
  retryingSince: string | null;
  /** The seat turns started today, by the route and the bridge, against seats.daily_turns. */
  turnsToday: { count: number; budget: number } | null;
}

/** An account's address as the page may show it: one line, of bounded length, or nothing. It is another service's text and decides nothing. */
function shownAccount(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim() : "";
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

export class Bridge {
  readonly #deps: BridgeDeps;
  #auth: BridgeAuth | null = null;
  #store: BridgeFirestore | null = null;
  #state: BridgeState = "unpaired";
  #pairingUntil: number | null = null;
  #pairing = 0;
  /** Card OS1: the account that used the code and has had no yes yet. It is stored nowhere. */
  #claim: { ownerUid: string; pairedAt: string; at: number; until: number; account: string } | null = null;
  /** Card OS1: with "Pair again", the pairing that stood when the new code was asked for. */
  #before: { ownerUid: string; pairedAt: string | null } | null = null;
  #beating = 0;
  /** Card GR1: when the beating began (a start or a pairing), and what the holds said of each seat at the last beat. */
  #beatingSince: number | null = null;
  readonly #lastHoldSaid = new Map<string, boolean>();
  /** Card GR1: a beat was left unwritten because the holds were unread; the watch makes it once they are read. */
  #beatHeldBack = false;
  /**
   * Cards GR1 and SH1: this node's next beat is its first of the process, or the first after a failed one: its own catalogs (web and program, old path and
   * its own) go before either heartbeat, so no reader sees it alive beside catalogs from before the gap. When the watch last beat, as well.
   */
  #fresh = true;
  #lastWatchBeat: number | null = null;
  /** Card SH2: the surfaces that waited when this node's own program catalogs were last put together: what a reader counts as 0 turns until they are written again. */
  #sharesWaited: readonly string[] = [];
  #heartbeatAt: number | null = null;
  /** Card R1e: the stretch of retries after a start that could not reach bloomwinnow; null when none is under way. */
  #retrying: { since: number; attempts: number } | null = null;
  /** The program catalogs as last written: their content without `readAt`, and when. */
  readonly #programPushed = new Map<string, { content: string; at: number }>();
  readonly #saidAt = new Map<string, number>();
  /** The profile as last written: its content without `readAt`, and when; and when a refused write may be tried again. */
  #profilePushed: { content: string; at: number } | null = null;
  #profileRetryAt = 0;
  #profileRefusals = 0;
  /** Card N1: per-node writes refused in a row, when the next may be tried, whether the refusal was said, and what each per-node document last held. */
  #nodeRefused = 0;
  #nodeRetryAt = 0;
  #nodeSaid: "refused" | "unreached" | null = null;
  /** Card HB1: a per-node write could not be reached: none is tried again before the next beat begins, so a dead line costs one try a beat. */
  #nodeUnreached = false;
  readonly #nodeProgramPushed = new Map<string, { content: string; at: number }>();
  readonly #webData = new Map<string, Record<string, unknown>>();
  readonly #nodeWebPushed = new Set<string>();

  constructor(deps: BridgeDeps) {
    this.#deps = deps;
  }

  /** Card N1: per-node writes failed in a row, refused or not reached (0 once they are accepted again). Not in the status the page reads: its shape is unchanged. */
  get nodeWritesRefused(): number {
    return this.#nodeRefused;
  }

  status(): BridgeStatus {
    const config = this.#deps.config();
    const configured = config !== null;
    const identity = this.#auth?.identity ?? null;
    return {
      configured,
      state: configured ? this.#state : "off",
      paired: this.#state === "paired",
      pairedAt: identity?.pairedAt ?? null,
      pairingUntil: this.#state === "pairing" && this.#pairingUntil ? new Date(this.#pairingUntil).toISOString() : null,
      claim: this.#state === "claimed" && this.#claim ? { at: new Date(this.#claim.at).toISOString(), until: new Date(this.#claim.until).toISOString(), ...(this.#claim.account ? { account: this.#claim.account } : {}) } : null,
      heartbeatAt: this.#state === "paired" && this.#heartbeatAt ? new Date(this.#heartbeatAt).toISOString() : null,
      takingRequests: config?.take_requests ?? false,
      retryingSince: this.#retrying && this.#state === "unpaired" ? new Date(this.#retrying.since).toISOString() : null,
      turnsToday: this.#deps.turnsToday?.() ?? null,
    };
  }

  /**
   * A site's stored catalog to `catalog/{site}`, after a reading stored it (or the manager accepted one), while paired.
   * Its times are timestamps; `drivable` as of now.
   */
  /**
   * One image to bloomwinnow's inbox (card a1; contract 7b86ba2, exactly its call): POST the bytes to Storage under
   * `bridge-inbox/{owner}/{requestId}/{n}`, `Authorization: Firebase <ID token>`; its rules allow a create only. The
   * object's full name, or a BridgeError of service and status (never the address, the token or the name).
   */
  async upload(requestId: string, n: number, file: { mime: string; data: Buffer }): Promise<string> {
    const config = this.#deps.config();
    const owner = this.#auth?.identity?.ownerUid;
    if (!config || this.#state !== "paired" || !owner || !this.#auth) throw new BridgeError("storage", "unreachable", "not paired");
    if (!config.storage_bucket) throw new BridgeError("storage", "unreachable", "no storage_bucket");
    const name = `bridge-inbox/${owner}/${requestId}/${n}`;
    const token = await this.#auth.idToken();
    const base = this.#deps.endpoints?.storage ?? STORAGE_ENDPOINT;
    let answer: Response;
    try {
      answer = await (this.#deps.fetch ?? fetch)(`${base}/b/${config.storage_bucket}/o?name=${encodeURIComponent(name)}`, { method: "POST", headers: { Authorization: `Firebase ${token}`, "Content-Type": file.mime }, body: new Uint8Array(file.data), signal: AbortSignal.timeout(uploadLimitMs(file.data.length)) });
    } catch (error) {
      throw new BridgeError("storage", "unreachable", null, failureKind(error));
    }
    if (!answer.ok) throw new BridgeError("storage", answer.status);
    return name;
  }

  /**
   * One file of a request from bloomwinnow's outbox (card u2; contract, the onebrowser entry "the names for files in"):
   * one GET of `bridge-outbox/{owner}/{requestId}/{n}` by Storage REST, `?alt=media`, `Authorization: Firebase <ID
   * token>`; no listing. The claim's `path` must be that name. The token is refreshed first, as before an image upload
   * (plan bc44651: the `bridgeOf` claim shows only after a refresh). An answer whose content-length is over the claim's
   * `bytes` or our cap is refused unread (FileTooLarge). The bytes, or a BridgeError of service and status (never the
   * address, the token or the name).
   */
  /**
   * One file of a request from the outbox, the response once its head is checked. Never more than the claim says, and never more
   * than `ceiling` (a web seat's FILE_CAPS.bytes; a program turn names its own, contract program-seats §20), told by the answer's
   * content-length before the body is read.
   */
  async #outbox(requestId: string, claim: { n: number; path: string; bytes: number }, ceiling: number): Promise<Response> {
    const config = this.#deps.config();
    const owner = this.#auth?.identity?.ownerUid;
    if (!config || this.#state !== "paired" || !owner || !this.#auth) throw new BridgeError("storage", "unreachable", "not paired");
    if (!config.storage_bucket) throw new BridgeError("storage", "unreachable", "no storage_bucket");
    const name = `bridge-outbox/${owner}/${requestId}/${claim.n}`;
    if (claim.path !== name) throw new BridgeError("storage", "unreachable", "the path is not this request's outbox object");
    await this.#auth.refreshNow();
    const token = await this.#auth.idToken();
    const base = this.#deps.endpoints?.storage ?? STORAGE_ENDPOINT;
    let answer: Response;
    try {
      answer = await (this.#deps.fetch ?? fetch)(`${base}/b/${config.storage_bucket}/o/${encodeURIComponent(name)}?alt=media`, { method: "GET", headers: { Authorization: `Firebase ${token}` } });
    } catch (error) {
      throw new BridgeError("storage", "unreachable", null, failureKind(error));
    }
    if (!answer.ok) throw new BridgeError("storage", answer.status);
    const length = Number(answer.headers.get("content-length") ?? NaN);
    if (Number.isFinite(length) && (length > claim.bytes || length > ceiling)) {
      await answer.body?.cancel().catch(() => undefined);
      throw new FileTooLarge(length);
    }
    return answer;
  }

  /** One file of a request from the outbox, held whole in memory (a web seat's file, at most FILE_CAPS.bytes unless a ceiling is named). */
  async download(requestId: string, claim: { n: number; path: string; bytes: number }, ceiling: number = FILE_CAPS.bytes): Promise<Buffer> {
    const answer = await this.#outbox(requestId, claim, ceiling);
    return Buffer.from(await answer.arrayBuffer());
  }

  /**
   * One file of a request from the outbox, streamed to `dest` (0600) with its length and sha256 computed on the way: never
   * held in memory. A body longer than the claim ends the transfer at once (a content-length that is missing or wrong cannot
   * grow the file past what was claimed). On any failure the partial file is removed and the error thrown; a length or sum that
   * is not the claim's is the caller's to judge from what is returned.
   */
  async downloadTo(requestId: string, claim: { n: number; path: string; bytes: number }, dest: string, ceiling: number): Promise<{ bytes: number; sha256: string }> {
    const answer = await this.#outbox(requestId, claim, ceiling);
    if (!answer.body) throw new BridgeError("storage", "unreachable", "no body");
    const hash = createHash("sha256");
    let bytes = 0;
    const limit = Math.min(claim.bytes, ceiling);
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > limit) return done(new FileTooLarge(bytes));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(answer.body as unknown as NodeReadableStream<Uint8Array>), count, createWriteStream(dest, { mode: 0o600 }));
    } catch (error) {
      rmSync(dest, { force: true });
      if (error instanceof FileTooLarge) throw error;
      throw new BridgeError("storage", "unreachable", null, failureKind(error));
    }
    return { bytes, sha256: hash.digest("hex") };
  }

  /** Card b1: one heartbeat now, while paired (a turn of the daemon's own took or released the runner). */
  async beatNow(): Promise<void> {
    await this.#beat();
  }

  /**
   * Card R1b (§10.2, §10.10): the single-node documents (`status/heartbeat`, `catalog/*`, `profile/current`) are the mini's alone until bloomwinnow
   * reads the per-node ones. A node with another name, whatever its role, writes under `nodes/{node}/` only. A bridge with no node name is the
   * old single-node daemon and writes as it always did.
   */
  #writesOldPaths(): boolean {
    return !this.#deps.programOnly && this.#hasWebSeats() && isMini(this.#deps.node);
  }

  /** Card R1f: a node with no web seats publishes none: no web catalog, and the program-only heartbeat. */
  #hasWebSeats(): boolean {
    return this.#deps.webSeats?.() ?? true;
  }

  /** The ID token refreshed now (card a1: the `bridgeOf` claim shows only after a refresh). */
  async refreshToken(): Promise<void> {
    await this.#auth?.refreshNow();
  }

  /** Card GR1: this node has not yet read the holds its web seats rest on, and the bound has not passed: it says nothing of them yet. */
  #holdsUnknown(): boolean {
    if (this.#deps.holdsDecided === undefined || this.#beatingSince === null) return false;
    return this.#now() - this.#beatingSince < HOLD_UNKNOWN_MS && !this.#deps.holdsDecided();
  }

  async pushCatalog(stored: StoredSeatCatalog): Promise<void> {
    await this.#pushCatalog(stored, false);
  }

  /** `tentative` (cards GR1, SH1): a write ahead of the heartbeat; a refusal of its node copy is left to the later write, which counts it and waits (it never closes the gate the heartbeat goes through). */
  async #pushCatalog(stored: StoredSeatCatalog, tentative: boolean): Promise<void> {
    // Card N2: a program-only node has no web catalogs, and the single-node path is the mini's. Card R1f: nor has a node with no web seats.
    if (this.#deps.programOnly || !this.#hasWebSeats()) return;
    // Card GR1: not while the holds are unread: a catalog written then said "not drivable" about a seat this node was about to take back (23 December 2026).
    if (this.#holdsUnknown()) return;
    const config = this.#deps.config();
    const owner = this.#auth?.identity?.ownerUid;
    if (!config || this.#state !== "paired" || !owner) return;
    try {
      const running = (await this.#deps.chromeRunning?.()) ?? false;
      const { readAt: _readAt, ...catalog } = withLimits(stored.catalog, this.#deps.limits?.(), this.#deps.publish?.());
      const data = {
        ...catalog,
        site: stored.site,
        readAt: new Date(shownReadAt(stored)),
        drivable: running && (this.#deps.drivable?.(stored) ?? false),
      };
      if (this.#writesOldPaths()) await this.#ensureStore(config).patch(`users/${owner}/bridge/v1/catalog/${stored.site}`, data);
      // Card N1: the same document under this node's own path, after the old one; tried again at the next beat if it was refused.
      this.#webData.set(stored.site, data);
      this.#nodeWebPushed.delete(stored.site);
      await this.#nodeWebSync(config, owner, tentative);
    } catch (error) {
      this.#failed(error);
    }
  }

  /** Card N1: the web catalogs not yet written under this node's path, in the order they were pushed; stops at the first refusal. */
  async #nodeWebSync(config: SeatsBridgeConfig, owner: string, tentative = false): Promise<void> {
    for (const [site, data] of this.#webData) {
      if (this.#nodeWebPushed.has(site)) continue;
      if (!(await this.#nodeWrite(config, owner, `catalog/${site}`, data, false, tentative))) return;
      this.#nodeWebPushed.add(site);
    }
  }

  /**
   * Card N1: one document under `nodes/{node}/`, after the old path's write. False where the node is not named, a refusal is being waited
   * out, or this write failed (counted; said once until a write is accepted again). A BridgeLost is the old path's to find, not this one's.
   *
   * Card HB1 (23 December 2026): only a refusal, a 4xx, is waited out for ten minutes. Any other failure (no answer, a 5xx, a token's answer cut off)
   * says nothing of the next write: it is tried again at the next beat, once a beat. Before, two minutes without a line left linuxbox, whose only heartbeat is the
   * one under its own path, silent for ten: taken for gone by the other node and by bloomwinnow, and starting no program turn.
   */
  async #nodeWrite(config: SeatsBridgeConfig, owner: string, sub: string, data: Record<string, unknown>, quiet = false, tentative = false): Promise<boolean> {
    const node = this.#deps.node;
    if (!node) return false;
    const now = this.#now();
    this.#nodeStatus = null;
    if (now < this.#nodeRetryAt || this.#nodeUnreached) return false;
    try {
      await this.#ensureStore(config).patch(`users/${owner}/bridge/v1/nodes/${node}/${sub}`, data);
      if (this.#nodeSaid) this.#deps.record({ level: "info", type: "bridge.node_write_refused", msg: `per-node documents are accepted again after ${this.#nodeRefused} failed` });
      this.#nodeRefused = 0;
      this.#nodeSaid = null;
      return true;
    } catch (error) {
      // A program-only node has no old path to find these out: a refused identity is lost here, a refused write may mean the pairing is gone.
      if (!this.#writesOldPaths() && error instanceof BridgeLost) throw error;
      if (!this.#writesOldPaths() && error instanceof BridgeError && error.status === 403 && (await this.#pairingGone(config))) return false;
      // Cards GR1 and SH1: a copy written ahead of the heartbeat that fails changes nothing here: the heartbeat goes through the same gate, and the copy is tried again, counted and said, after it.
      if (tentative) return false;
      // Card OL1: a refusal of a document that carried the dashboard address is counted and said by the second try, without it, if that fails too.
      if (quiet && error instanceof BridgeError && (error.status === 403 || error.status === 400)) {
        this.#nodeStatus = error.status;
        return false;
      }
      this.#nodeRefused++;
      const status = error instanceof BridgeError ? error.status : "unknown";
      this.#nodeStatus = typeof status === "number" ? status : null;
      const refused = typeof status === "number" && status >= 400 && status < 500;
      if (refused) this.#nodeRetryAt = now + NODE_RETRY_MS;
      else this.#nodeUnreached = true;
      const kind = refused ? "refused" : "unreached";
      if (this.#nodeSaid !== kind) {
        this.#nodeSaid = kind;
        const old = this.#writesOldPaths() ? "; the old paths are written as before" : "";
        const what = refused ? `was refused (status ${status})${old}; the next try is in ${NODE_RETRY_MS / 60_000} min` : `could not be reached (status ${status})${old}; it is tried again at the next beat`;
        this.#deps.record({ level: "warn", type: "bridge.node_write_refused", msg: `a per-node document write ${what}` });
      }
      return false;
    }
  }

  /** Card OL1: the status of the last per-node write that was tried and failed (null: none, or not a refusal). */
  #nodeStatus: number | null = null;
  /** Card OL1: the rules refused the heartbeat with its dashboard address; it is left out until a restart. */
  #dashboardRefused = false;

  #beatRunning: Promise<void> | null = null;
  #beatQueued: Promise<void> | null = null;

  /**
   * Card P2b: one heartbeat at a time. A beat asked for while one is out is made once, after it, and every call made meanwhile shares that one: two
   * writes of the same documents never overlap, so an older figure (`borrowed`) is never acknowledged after, or landed over, a newer one.
   */
  #beat(): Promise<void> {
    if (!this.#beatRunning) {
      const run = this.#beatOnce().finally(() => {
        if (this.#beatRunning === run) this.#beatRunning = null;
      });
      this.#beatRunning = run;
      return run;
    }
    this.#beatQueued ??= this.#beatRunning
      .catch(() => undefined)
      .then(() => {
        this.#beatQueued = null;
        return this.#beat();
      });
    return this.#beatQueued;
  }

  /** One heartbeat, while paired. */
  async #beatOnce(): Promise<void> {
    const config = this.#deps.config();
    const owner = this.#auth?.identity?.ownerUid;
    if (!config || this.#state !== "paired" || !owner) return;
    this.#nodeUnreached = false;
    if (this.#deps.programOnly || !this.#hasWebSeats()) return this.#beatPrograms(config, owner);
    // Card GR1: a restarted node that has not read its holds says nothing yet, for HOLD_UNKNOWN_MS at most; the watch beats the moment they are read.
    if (this.#holdsUnknown()) {
      this.#beatHeldBack = true;
      return;
    }
    try {
      const running = (await this.#deps.chromeRunning?.()) ?? false;
      const catalogs = this.#deps.catalogs?.() ?? [];
      const seats = SEAT_SITES.map((site) => {
        const stored = catalogs.find((c) => c.site === site) ?? null;
        const held = this.#deps.drivable?.(stored) ?? false;
        this.#lastHoldSaid.set(site, held);
        return { site, drivable: running && held, readAt: stored ? new Date(shownReadAt(stored)) : null };
      });
      // Cards GR1 and SH1: the first beat of a process, and the first after a failed one, write the catalogs before either heartbeat (one bound for all), so no
      // reader sees this node alive beside catalogs from before the gap (23 December 2026: its program catalogs still said `parallel` 3 for a few seconds).
      if (this.#fresh) {
        this.#fresh = false;
        await this.#catalogsFirst(config, owner, catalogs, seats, this.#writesOldPaths());
      }
      const at = this.#now();
      const today = this.#deps.turnsToday?.() ?? null;
      const speech = this.#deps.speech?.(running) ?? null;
      const surfaces = { ...(this.#deps.programs?.heartbeat() ?? {}), ...(this.#deps.webSurfaces?.(running, at) ?? {}) };
      const heartbeat = {
        lastSeen: new Date(at),
        version: this.#deps.version ?? "0.1.0",
        build: this.#deps.build ?? "dev",
        busy: this.#deps.busy?.() ?? false,
        seats,
        // Card h1 (contract d05a102, 41faaa8): whether requests are asked for now (the switch on, paired, the owner's
        // Chrome running), and the day's seat turns; at the budget's end requests are still taken and answered
        // rate_limited, so `taking` stays true.
        // Card h2: while the driver cannot run, nothing is asked for, and the heartbeat says why and until when.
        taking: (this.#deps.taking?.() ?? false) && running && (this.#deps.driver?.().ok ?? true),
        ...(this.#deps.driver ? { driver: this.#deps.driver() } : {}),
        ...(this.#deps.code ? { code: this.#deps.code(running) } : {}),
        ...(speech ? { speech } : {}),
        ...(Object.keys(surfaces).length ? { surfaces } : {}),
        ...(this.#deps.concurrency ? { limits: this.#deps.concurrency() } : {}),
        ...(today ? { budget: { used: today.count, limit: today.budget } } : {}),
      };
      const own = this.#writesOldPaths();
      if (own) {
        await this.#ensureStore(config).patch(`users/${owner}/bridge/v1/status/heartbeat`, heartbeat);
        this.#heartbeatAt = at;
        await this.#pushPrograms(config, owner);
        await this.#pushProfile(config, owner);
      }
      // Card N1: this node's own copies come last, so nothing a node write does can hold up an old-path write.
      // Card R1: the standby fields go in the node's own copy only; the old path's document is bloomwinnow's single-node shape and stays as it was.
      const pushed = await this.#pushNode(config, owner, { ...heartbeat, ...(this.#deps.heartbeatExtra?.() ?? {}) });
      if (this.#deps.node && !pushed) this.#fresh = true;
      // Card R1b: a node that is not the mini has no old path: its own heartbeat is the beat.
      if (!own && pushed) this.#heartbeatAt = at;
      // Card DR1: a catalog document says `drivable` too, as of its write. Written at a start before the hold names this node (or with Chrome
      // closed), it went on saying false while the heartbeat said true, and bloomwinnow refused every web seat (23 December 2026). So a catalog
      // whose word differs from this beat's, or that was never written (its push failed), is written again.
      for (const stored of catalogs) {
        const seat = seats.find((s) => s.site === stored.site);
        if (seat && this.#webData.get(stored.site)?.["drivable"] !== seat.drivable) await this.pushCatalog(stored);
      }
      // The payments documents (`profile/current`, `sealed/*`, the spend read) have no per-node path: a node that is not the mini writes none of them.
      if (own && this.#deps.seal) void this.#deps.seal.pass(this.#ensureStore(config), owner).catch(() => undefined);
      if (own && this.#deps.spend) void this.#deps.spend.pass(this.#ensureStore(config), owner).catch(() => undefined);
    } catch (error) {
      // A refused write may mean the pairing is gone (unpairBridge deletes the account; its ID token lives on up to an
      // hour): bridges/{uid} is read at once, and not found is lost (the manager's ruling, plan 4572207's answer).
      if (error instanceof BridgeError && error.status === 403 && (await this.#pairingGone(config))) return;
      this.#failed(error);
    }
  }

  /** Card N2: one heartbeat of a program-only node (card R1f: and of a whole daemon with no web seats): its own documents under `nodes/{node}/`, nothing at the single-node paths. */
  async #beatPrograms(config: SeatsBridgeConfig, owner: string): Promise<void> {
    try {
      if (this.#fresh) {
        this.#fresh = false;
        await this.#catalogsFirst(config, owner, [], [], false);
      }
      const at = this.#now();
      const heartbeat = programOnlyHeartbeat({ at, version: this.#deps.version ?? "0.1.0", build: this.#deps.build ?? "dev", taking: this.#deps.taking?.() ?? false, surfaces: this.#deps.programs?.heartbeat() ?? {}, limits: this.#deps.concurrency?.() });
      // Card R1f: a whole daemon with no web seats adds its holds fields, as the full beat does (a program-only daemon has none).
      if (await this.#pushNode(config, owner, { ...heartbeat, ...(this.#deps.heartbeatExtra?.() ?? {}) })) this.#heartbeatAt = at;
      else this.#fresh = true;
    } catch (error) {
      this.#failed(error);
    }
  }

  /** Each program surface's catalog document, when its content changed or the last write is old. */
  async #pushPrograms(config: SeatsBridgeConfig, owner: string): Promise<void> {
    for (const doc of this.#deps.programs?.catalogs() ?? []) {
      const { readAt, ...own } = doc;
      // Card N2 (§10.10): while bloomwinnow reads only the old paths, this document states the account's figure.
      const account = this.#deps.programs?.accountParallel?.(doc.site);
      const content = account === undefined ? own : { ...own, parallel: account };
      const text = JSON.stringify(content);
      const last = this.#programPushed.get(doc.site);
      if (!(last && last.content === text && this.#now() - last.at < PROGRAM_CATALOG_REPUSH_MS)) {
        try {
          await this.#ensureStore(config).patch(`users/${owner}/bridge/v1/catalog/${doc.site}`, { ...content, readAt: new Date(readAt) });
          this.#programPushed.set(doc.site, { content: text, at: this.#now() });
        } catch (error) {
          this.#failed(error);
        }
      }
    }
  }

  /**
   * Card N1: this node's own copies, after every old-path write of the beat: the heartbeat, the web catalogs and the program catalogs, each
   * on its own record of what it last held, so a refused write is tried again after its wait. Stops at the first refusal.
   */
  async #pushNode(config: SeatsBridgeConfig, owner: string, heartbeat: Record<string, unknown>): Promise<boolean> {
    if (!this.#deps.node) return false;
    let written = heartbeat;
    if (this.#dashboardRefused) {
      written = { ...heartbeat };
      delete written[DASHBOARD_BEAT_FIELD];
    }
    if (!(await this.#nodeWrite(config, owner, "status/heartbeat", written, DASHBOARD_BEAT_FIELD in written))) {
      // Card OL1: the one field no other card's contract names. If the rules refused the document (403, or 400) while it carried it, try once more at once without it, so a
      // rule that lists its keys costs the address and not the whole beat (on a node with no old path the beat is the only one); the refusal is said once, status only.
      if (this.#dashboardRefused || !(DASHBOARD_BEAT_FIELD in heartbeat) || (this.#nodeStatus !== 403 && this.#nodeStatus !== 400)) return false;
      written = { ...heartbeat };
      delete written[DASHBOARD_BEAT_FIELD];
      if (!(await this.#nodeWrite(config, owner, "status/heartbeat", written))) return false;
      this.#dashboardRefused = true;
      this.#deps.record({ level: "warn", type: "bridge.dashboard_field_refused", msg: `the per-node heartbeat was refused (status ${this.#nodeStatus ?? "unknown"}) with its dashboard address and accepted without it; the address is left out until this daemon restarts` });
    }
    heartbeat = written;
    try {
      this.#deps.heartbeatPushed?.(heartbeat);
    } catch {
      // An observer's failure must not stop the beat.
    }
    await this.#nodeWebSync(config, owner);
    this.#sharesWaited = this.#deps.programs?.waiting?.() ?? [];
    await this.#pushNodePrograms(config, owner);
    return true;
  }

  /** The program catalogs under this node's path, each on its own record of what it last held. Stops at the first refusal. */
  async #pushNodePrograms(config: SeatsBridgeConfig, owner: string, tentative = false): Promise<void> {
    for (const doc of this.#deps.programs?.catalogs() ?? []) {
      const { readAt, ...whole } = doc;
      // Card P2: a node that may start nothing on a shared surface right now leaves `parallel` out (counted as 0 by the reader); no other surface has a 0.
      const content: Record<string, unknown> = { ...whole };
      if ((whole as { parallel?: unknown }).parallel === 0) {
        delete content["parallel"];
        delete content["parallelBasis"];
        delete content["parallelMeasuredAt"];
      }
      const text = JSON.stringify(content);
      const mine = this.#nodeProgramPushed.get(doc.site);
      if (mine && mine.content === text && this.#now() - mine.at < PROGRAM_CATALOG_REPUSH_MS) continue;
      if (!(await this.#nodeWrite(config, owner, `catalog/${doc.site}`, { ...content, readAt: new Date(readAt) }, false, tentative))) return;
      this.#nodeProgramPushed.set(doc.site, { content: text, at: this.#now() });
    }
  }

  /**
   * The payments profile (card P2): written when its content changed or the last write is 12 h old. A refused write is a
   * counted event with the status and no body (the cause is the rules not being live, or the network), and the next try
   * waits ten minutes; it never stops the heartbeat.
   */
  async #pushProfile(config: SeatsBridgeConfig, owner: string): Promise<void> {
    if (!this.#deps.profile) return;
    const now = this.#now();
    if (now < this.#profileRetryAt) return;
    let content: Record<string, unknown> | null;
    try {
      content = await this.#deps.profile();
    } catch {
      return;
    }
    if (!content) {
      // Publishing is off (again): the next time it is on, it is written whatever was written before.
      this.#profilePushed = null;
      return;
    }
    const text = JSON.stringify(content);
    const last = this.#profilePushed;
    if (last && last.content === text && now - last.at < PROFILE_REPUSH_MS) return;
    try {
      await this.#ensureStore(config).patch(`users/${owner}/bridge/v1/profile/current`, { ...content, readAt: new Date(now) });
      this.#profilePushed = { content: text, at: now };
      this.#profileRefusals = 0;
    } catch (error) {
      this.#profileRetryAt = now + PROFILE_RETRY_MS;
      this.#profileRefusals++;
      const status = error instanceof BridgeError ? error.status : "unknown";
      this.#deps.record({ level: "warn", type: "payments.profile_refused", msg: `the profile write was refused (status ${status}); ${this.#profileRefusals} in a row; next try in ${PROFILE_RETRY_MS / 60_000} min` });
      if (error instanceof BridgeLost) this.#failed(error);
    }
  }

  /** Whether bridges/{uid} is gone; if so the identity is given up as lost. A read that fails says nothing. */
  async #pairingGone(config: SeatsBridgeConfig): Promise<boolean> {
    const auth = this.#auth;
    const uid = auth?.identity?.uid;
    if (!auth || !uid) return false;
    try {
      if ((await this.#ensureStore(config).get(`bridges/${uid}`)) !== null) return false;
    } catch {
      return false;
    }
    this.#failed(auth.forget("BRIDGE_GONE"));
    return true;
  }

  /** The paired session, for the request listener: the documents' client and the owner; null unless paired. */
  session(): { store: BridgeFirestore; owner: string } | null {
    const config = this.#deps.config();
    const owner = this.#auth?.identity?.ownerUid;
    if (!config || this.#state !== "paired" || !owner) return null;
    return { store: this.#ensureStore(config), owner };
  }

  /** The heartbeat's loop: one now, then every heartbeat_s, until the bridge is no longer paired. */
  #startBeating(): void {
    const run = ++this.#beating;
    this.#beatingSince = this.#now();
    this.#lastHoldSaid.clear();
    this.#fresh = true;
    this.#lastWatchBeat = null;
    this.#sharesWaited = [];
    this.#scheduleWatch(run);
    const loop = async () => {
      if (run !== this.#beating || this.#state !== "paired") return;
      await this.#beat();
      const config = this.#deps.config();
      if (config && run === this.#beating && this.#state === "paired") this.#schedule(() => void loop(), config.heartbeat_s * 1000);
    };
    void loop();
  }

  /**
   * Card GR1: each second while beating, whether what the holds say of a seat differs from what the last beat said, or the beat was held back and the holds are
   * now read: then one beat now (which also rewrites the catalogs whose word differs). A hold regained at a restart, or lost to the other node, is said within a
   * second of the node knowing it, not at the next beat 30 s on. The holds are asked in memory only; nothing is read from anywhere.
   *
   * Card SH2: the same for the programs' shares. A start's first catalogs are put together before the other node's heartbeat has been read after this node's own,
   * so they leave `parallel` out, and a reader counted 0 turns here until the next beat (24 s on 23 December 2026). When a share that waited then waits no more, one
   * beat is made now, for all of them, at the floor's pace; if that beat fails, the next is the loop's. A share that goes on waiting makes none.
   */
  async #seatWatch(run: number): Promise<void> {
    if (run !== this.#beating || this.#state !== "paired") return;
    try {
      if (!this.#holdsUnknown()) {
        const said = this.#lastHoldSaid;
        const web = this.#hasWebSeats() && !this.#deps.programOnly;
        const changed = web && (this.#beatHeldBack || (this.#deps.catalogs?.() ?? []).some((stored) => said.has(stored.site) && said.get(stored.site) !== (this.#deps.drivable?.(stored) ?? false)));
        const waiting = this.#sharesWaited.length > 0 ? (this.#deps.programs?.waiting?.() ?? []) : [];
        const back = this.#sharesWaited.some((surface) => !waiting.includes(surface));
        // The floor: a look that finds a difference inside the floor leaves it for the next look, which compares with the last beat again.
        if ((changed || back) && (this.#lastWatchBeat === null || this.#now() - this.#lastWatchBeat >= SEAT_WATCH_FLOOR_MS)) {
          this.#beatHeldBack = false;
          if (back) this.#sharesWaited = waiting;
          this.#lastWatchBeat = this.#now();
          await this.beatNow();
        }
      }
    } catch {
      /* the beat says its own failures */
    }
    this.#scheduleWatch(run);
  }

  /**
   * Cards GR1 and SH1: this node's catalogs, the web ones whose word differs (all, at a start) and the program ones whose content changed (old path, then its own),
   * written one after another; the beat goes on after them or after CATALOGS_FIRST_MS for all of them together, whichever comes first.
   */
  async #catalogsFirst(config: SeatsBridgeConfig, owner: string, catalogs: StoredSeatCatalog[], seats: { site: string; drivable: boolean }[], oldPaths: boolean): Promise<void> {
    const written = (async () => {
      for (const stored of catalogs) {
        const seat = seats.find((s) => s.site === stored.site);
        if (seat && this.#webData.get(stored.site)?.["drivable"] !== seat.drivable) await this.#pushCatalog(stored, true);
      }
      if (oldPaths) await this.#pushPrograms(config, owner);
      await this.#pushNodePrograms(config, owner, true);
    })().catch(() => undefined);
    const bound = new Promise<void>((done) => void (this.#deps.watchTimeout ?? setTimeout)(done, CATALOGS_FIRST_MS).unref?.());
    await Promise.race([written, bound]);
  }

  #scheduleWatch(run: number): void {
    if ((this.#deps.holdsDecided === undefined && this.#deps.programs?.waiting === undefined) || run !== this.#beating || this.#state !== "paired") return;
    (this.#deps.watchTimeout ?? setTimeout)(() => void this.#seatWatch(run), SEAT_WATCH_MS).unref?.();
  }

  /** Every stored catalog to bloomwinnow: at pairing and at a paired start. */
  async #pushAll(): Promise<void> {
    for (const stored of this.#deps.catalogs?.() ?? []) await this.pushCatalog(stored);
  }

  /** At boot: resume a stored identity, if there is one; signs up nothing. */
  async start(): Promise<BridgeStatus> {
    const config = this.#deps.config();
    if (!config) return this.status();
    let stored;
    try {
      stored = readIdentity(this.#deps.file);
    } catch (error) {
      this.#deps.record({ level: "warn", type: "bridge.error", msg: `the bridge's identity file cannot be used: ${(error as Error).message}` });
      return this.status();
    }
    if (!stored) return this.status();
    await this.#resume(config);
    return this.status();
  }

  /**
   * One attempt to resume the stored identity. A failure that is not a refused identity (the network, a 5xx) is tried again, after 2 s where nobody answered, then every 30 s doubling to
   * 5 min, until the identity resumes, is refused (`lost`, never retried) or the owner pairs in the meantime (card R1e). One chain at a time.
   */
  async #resume(config: SeatsBridgeConfig): Promise<void> {
    try {
      const identity = await this.#ensureAuth(config).signIn();
      this.#state = identity.ownerUid ? "paired" : "unpaired";
      this.#retrying = null;
      if (this.#state === "paired") {
        this.#startBeating();
        await this.#pushAll();
      }
    } catch (error) {
      this.#failed(error);
      if (!(error instanceof BridgeLost)) this.#retryResume(error instanceof BridgeError && (error.status === "unreachable" || error.status >= 500));
    }
  }

  #retryResume(unanswered: boolean): void {
    const first = this.#retrying === null;
    this.#retrying ??= { since: this.#now(), attempts: 0 };
    const chain = this.#retrying;
    const soon = first && unanswered;
    const wait = soon ? START_RETRY_SOON_MS : Math.min(START_RETRY_MAX_MS, START_RETRY_MS * 2 ** chain.attempts);
    // The early one is beside the count, so the waits after it are what they were.
    if (!soon) chain.attempts += 1;
    this.#schedule(() => {
      // Pairing in the meantime (or a lost identity) ends the chain; a replaced chain is not this one.
      if (this.#retrying !== chain) return;
      if (this.#state !== "unpaired") {
        this.#retrying = null;
        return;
      }
      const config = this.#deps.config();
      if (!config) {
        this.#retrying = null;
        return;
      }
      void this.#resume(config);
    }, wait);
  }

  /**
   * A code for the owner's page: signs in (or up), asks `bridgeHello`, and watches for the pairing until the code
   * expires. The code is returned to the caller alone.
   */
  async pair(): Promise<{ code: string; expiresAt: string }> {
    const config = this.#deps.config();
    if (!config) throw new BridgeError("bridge", 503, "not_configured");
    // Card OS1: a new code asked for while a claim waits refuses the claim, and starts as a computer nobody has claimed.
    if (this.#state === "claimed") this.#drop({ type: "bridge.claim_refused", msg: "a new pairing was asked for: the account that had used the earlier code was not allowed" });
    try {
      const auth = this.#ensureAuth(config);
      if (!auth.identity) await auth.signIn();
      const held = auth.identity!;
      // Only a pairing that was in force when the code was asked for: a second code asked for meanwhile keeps it.
      if (this.#state === "paired" && held.ownerUid) this.#before = { ownerUid: held.ownerUid, pairedAt: held.pairedAt ?? null };
      else if (this.#state !== "pairing") this.#before = null;
      // Card N4 (contract multi-node §10.11): the node is named, so a server that pairs more than one can add it rather than replace the mini's.
      // A daemon with no node name is the mini and sends what it always sent.
      const node = this.#deps.node;
      const answer = (await this.#ensureStore(config).callable("bridgeHello", node ? { node } : {})) as { code?: unknown; expiresAt?: unknown; node?: unknown } | null;
      // A node that is not the mini gets no code unless the answer says it understood this node. The code is dropped here: not returned,
      // logged, stored or watched for, and no poll of bridges/{uid} starts.
      if (!isMini(node) && answer?.node !== node) {
        this.#deps.record({ level: "warn", type: "bridge.pair_refused", msg: `the pairing service did not name this computer back, node ${node}, so no pairing code was given (it would replace the mini's pairing)` });
        throw new PairRefused();
      }
      const until = expiryOf(answer?.expiresAt);
      if (typeof answer?.code !== "string" || !answer.code || until === null) throw new BridgeError("bridgeHello", 200, "an answer without a code and its expiry");
      const expiresAt = new Date(until).toISOString();
      this.#state = "pairing";
      this.#pairingUntil = until;
      const run = ++this.#pairing;
      this.#deps.record({ level: "info", type: "bridge.pairing", msg: `a pairing code was given to the owner's page, good until ${expiresAt}` });
      this.#schedule(() => void this.#watch(run), PAIR_POLL_MS);
      return { code: answer.code, expiresAt };
    } catch (error) {
      if (!(error instanceof PairRefused)) this.#failed(error);
      throw error;
    }
  }

  /** One look at `bridges/{uid}`; again in PAIR_POLL_MS until paired or the code expires. */
  async #watch(run: number): Promise<void> {
    if (run !== this.#pairing || this.#state !== "pairing") return;
    const config = this.#deps.config();
    if (!config) return;
    try {
      const uid = this.#auth!.identity!.uid;
      const bridge = await this.#ensureStore(config).get(`bridges/${uid}`);
      const ownerUid = bridge?.data["ownerUid"];
      // Card OS1: after "Pair again" the earlier pairing stands in the document until the new code is used: that is no answer.
      const earlier = this.#before !== null && ownerUid === this.#before.ownerUid && bridge?.data["pairedAt"] === this.#before.pairedAt;
      if (typeof ownerUid === "string" && ownerUid && !earlier) {
        const pairedAt = typeof bridge!.data["pairedAt"] === "string" ? (bridge!.data["pairedAt"] as string) : new Date(this.#now()).toISOString();
        // Card OS1: whoever types the code is the claimant, so an account this computer has not said yes to is held, not stored, until a press here.
        if (ownerUid !== this.#auth!.identity!.ownerUid) {
          const at = this.#now();
          this.#claim = { ownerUid, pairedAt, at, until: at + CLAIM_WAIT_MS, account: shownAccount(bridge!.data["ownerEmail"]) };
          this.#state = "claimed";
          this.#pairingUntil = null;
          this.#deps.record({ level: "info", type: "bridge.claimed", msg: "an account used the pairing code; it waits for a yes on this computer's page" });
          this.#schedule(() => this.#expireClaim(run), CLAIM_WAIT_MS);
          return;
        }
        this.#auth!.setOwner(ownerUid, pairedAt);
        // The bridge claim is set at pairing (contract 9e5cd30, note 2): one refresh so the token carries it.
        await this.#auth!.refreshNow();
        this.#state = "paired";
        this.#pairingUntil = null;
        this.#deps.noteLost(null);
        this.#deps.record({ level: "info", type: "bridge.paired", msg: "paired with an account" });
        this.#startBeating();
        await this.#pushAll();
        return;
      }
    } catch (error) {
      this.#failed(error);
      if ((this.#state as BridgeState) === "lost") return;
    }
    if (this.#pairingUntil !== null && this.#now() >= this.#pairingUntil) {
      this.#state = this.#auth?.identity?.ownerUid ? "paired" : "unpaired";
      this.#pairingUntil = null;
      this.#deps.record({ level: "info", type: "bridge.pairing_expired", msg: "the pairing code expired unused" });
      // An unused code leaves the earlier pairing as it was: it beats again.
      if (this.#state === "paired") this.#startBeating();
      return;
    }
    this.#schedule(() => void this.#watch(run), PAIR_POLL_MS);
  }

  /** Card OS1: the press on this computer. Yes stores the account and starts; no gives the anonymous identity up, so the claimant is left with nothing to talk to. */
  async confirm(allow: boolean): Promise<void> {
    const claim = this.#claim;
    if (this.#state !== "claimed" || !claim || !this.#auth) throw new NoSuchClaim();
    if (this.#now() >= claim.until) {
      this.#expireClaim(this.#pairing);
      throw new NoSuchClaim();
    }
    if (!allow) return this.#drop({ type: "bridge.claim_refused", msg: "the account that used the pairing code was not allowed" });
    const config = this.#deps.config();
    if (!config) throw new BridgeError("bridge", 503, "not_configured");
    // Looked at again, so that the yes is for the account that stands there now.
    const bridge = await this.#ensureStore(config).get(`bridges/${this.#auth.identity!.uid}`);
    if (this.#claim !== claim || this.#state !== "claimed") throw new NoSuchClaim();
    if (bridge?.data["ownerUid"] !== claim.ownerUid) {
      this.#drop({ type: "bridge.claim_refused", msg: "the claim changed while it waited; nothing was allowed" });
      throw new NoSuchClaim();
    }
    this.#claim = null;
    this.#auth.setOwner(claim.ownerUid, claim.pairedAt);
    // The rest is the watch's, which now finds the account this computer has said yes to (and tries again if the refresh fails).
    this.#state = "pairing";
    this.#pairingUntil = this.#now() + CLAIM_WAIT_MS;
    await this.#watch(this.#pairing);
  }

  /**
   * "Disconnect": this computer takes and answers nothing more from here on, and its account at the service is ended. Whether the service was told. Called once the settings
   * name the service no more, with what they said before.
   */
  async disconnect(config: SeatsBridgeConfig): Promise<boolean> {
    this.#deps.disconnected?.();
    const auth = this.#ensureAuth(config);
    this.#claim = null;
    this.#before = null;
    this.#pairing += 1;
    this.#beating += 1;
    this.#pairingUntil = null;
    this.#retrying = null;
    this.#auth = null;
    this.#store = null;
    this.#state = "unpaired";
    this.#deps.noteLost(null);
    const told = await auth.end();
    this.#deps.record({ level: "info", type: "bridge.disconnected", msg: told ? "disconnected from the paired service on the owner's press" : "disconnected here on the owner's press; the paired service couldn't be told" });
    return told;
  }

  #expireClaim(run: number): void {
    if (run !== this.#pairing || this.#state !== "claimed") return;
    this.#drop({ type: "bridge.claim_expired", msg: "no yes came for the account that used the pairing code, so it was not allowed" });
  }

  /** The identity a claim was made on is given up (kept as `.lost`); the next pairing signs up afresh. */
  #drop(said: { type: string; msg: string }): void {
    this.#claim = null;
    this.#pairing += 1;
    this.#auth?.discard();
    this.#auth = null;
    this.#store = null;
    this.#state = "unpaired";
    this.#deps.record({ level: "info", ...said });
  }

  /** A failure, said by service and status; a lost identity raises the row and stops the bridge. */
  #failed(error: unknown): void {
    this.#fresh = true;
    if (error instanceof BridgeLost) {
      this.#state = "lost";
      this.#pairingUntil = null;
      this.#claim = null;
      this.#auth = null;
      this.#store = null;
      this.#deps.noteLost("the bridge's identity was refused; pair again from this page");
      this.#deps.record({ level: "warn", type: "bridge.lost", msg: `${error.message}` });
      return;
    }
    const words = error instanceof BridgeError ? error.message : "an unexpected failure";
    const said = this.#saidAt.get(words) ?? -Infinity;
    if (this.#now() - said < ERROR_QUIET_MS) return;
    this.#saidAt.set(words, this.#now());
    this.#deps.record({ level: "warn", type: "bridge.error", msg: words });
  }

  #ensureAuth(config: SeatsBridgeConfig): BridgeAuth {
    this.#auth ??= new BridgeAuth({
      apiKey: config.api_key,
      file: this.#deps.file,
      endpoints: this.#deps.endpoints ? { identity: this.#deps.endpoints.identity, token: this.#deps.endpoints.token } : AUTH_ENDPOINTS,
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
      ...(this.#deps.now ? { now: this.#deps.now } : {}),
    });
    return this.#auth;
  }

  #ensureStore(config: SeatsBridgeConfig): BridgeFirestore {
    const auth = this.#ensureAuth(config);
    this.#store ??= new BridgeFirestore({
      projectId: config.project_id,
      region: config.functions_region,
      idToken: () => auth.idToken(),
      endpoints: this.#deps.endpoints ? { firestore: this.#deps.endpoints.firestore, functions: this.#deps.endpoints.functions } : { firestore: FIRESTORE_ENDPOINT },
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
      ...(this.#deps.callFailed ? { failed: this.#deps.callFailed } : {}),
    });
    return this.#store;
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
 * When a pairing code expires, epoch ms. bloomwinnow's `bridgeHello` answers a number (epoch ms, measured live on 11
 * November 2026: the first Pair was refused for want of a string); an ISO string, or epoch seconds (below 1e11), too.
 */
export function expiryOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value < 1e11 ? value * 1000 : value;
  if (typeof value === "string") {
    const at = Date.parse(value);
    return Number.isNaN(at) ? null : at;
  }
  return null;
}
