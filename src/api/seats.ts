/**
 * The seat catalog's routes (card r1, commit 5; plan 75fd8b2): `GET /api/seats/catalog`, the stored catalogs with when
 * each was read, what the allowlist dropped and whether the page's selectors held at that reading; `POST
 * /api/seats/read`, a reading now ({site} for one, nothing for all), refused while a make runs or a reading is under way.
 * 503 not_configured without a `seats` block, as browse answers without its own.
 */
import { shownReadAt } from "../seats/carried.ts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Candidate } from "../programs/types.ts";
import type { Store, StoredSeatCatalog } from "../store/index.ts";
import { actsWithConnectors, SEAT_SITES, SITE_RULES, temporaryPickerDiffers, temporaryTakes, withLimits, type LimitsTable, type PublishRules, type SeatSite } from "../seats/catalog.ts";
import { kindOf, localFileOf, localInRoot } from "../seats/files.ts";
import { isLocal } from "../seats/handoff.ts";
import { drivable, notDrivable, type SeatReader } from "../seats/read.ts";
import { SEAT_DEADLINE_MS, type SeatError, type SeatRunner, type SeatTurnRequest } from "../seats/turn.ts";
import type { SeatFileClaim } from "../seats/files.ts";
import { NOT_HERE, type OperatorHere } from "./bridge.ts";

export interface SeatRouteDeps {
  reader: SeatReader;
  store: Store;
  /** The seat turn's runner (commit 6); absent, POST /api/seat is not registered. */
  runner?: SeatRunner;
  /** The folder a `local_path` names a file in (card x3); the daemon's `<data dir>/seat-files/local-in` unless a test names its own. */
  localIn?: string;
  /** A refused reading accepted: its row cleared (card c1). */
  noteReading?: (site: SeatSite, why: string | null) => void;
  /** The owner in person, for accepting a reading (plan ce4d483); absent, as for any token-bearing request. */
  operatorHere?: OperatorHere;
  /** A catalog made by the manager's word: the bridge writes it to bloomwinnow. */
  onStored?: (stored: StoredSeatCatalog) => void;
  /** The owner's Chrome running now (chromeWatcher): with it closed no seat is drivable (card t1, commit 4). */
  chromeRunning?: () => Promise<boolean>;
  /** The config's `seats.limits` (card e1): published on each catalog, never stored with it. */
  limits?: () => LimitsTable;
  /** Card a1: the live `seats.agentic` and `seats.levels`, published on each catalog, never stored with it. */
  publish?: () => PublishRules;
  /** Card CT1: this node does the sites' scheduled reading now; absent, it does. */
  readsHere?: (site: SeatSite) => boolean;
}

/** Card CT1: what a site's row says of a catalog read on another machine; nothing for one read here. */
function takenWords(entry: StoredSeatCatalog, readsHere: boolean): object {
  if (!entry.taken) return {};
  const differs = entry.taken.differsAt ? { pageDiffers: { at: entry.taken.differsAt, next: readsHere ? "read here at the next readings hour" : "waits: another machine does the readings" } } : {};
  return { readBy: entry.taken.by, ownReadAt: entry.readAt, ...differs };
}

/** Why no seat can be driven while the owner's Chrome is closed. */
export const CHROME_CLOSED = "the owner's Chrome is not running";

/** A seat turn's error as an HTTP status: the request's own fault 400, the catalog's or the browser's 409, busy 429. */
export const SEAT_STATUS: Record<SeatError, number> = {
  invalid: 400,
  unavailable: 409,
  rate_limited: 429,
  auth_required: 409,
  challenge: 409,
  timeout: 504,
  input_mismatch: 502,
  sent_before_gate: 502,
  selection_not_shown: 502,
  site_error: 502,
  cancelled: 409,
  file_refused: 422,
  failed: 502,
};

/**
 * A request's `files` (card u2; contract, the onebrowser entry "the names for files in"): `{n, kind, mime, bytes, sha256,
 * name, path}`, n counting from 1 in order; on the local route only, the bytes inline as `data_base64` (our own file
 * turns, which have no outbox). Null when absent; a string saying what is wrong.
 */
function filesFrom(value: unknown, local: boolean, localIn?: string): SeatFileClaim[] | null | string {
  if (value === undefined) return null;
  const shape = '"files" must be a list of {n, kind, mime, bytes, sha256, name, path}';
  if (!Array.isArray(value)) return shape;
  const out: SeatFileClaim[] = [];
  for (let i = 0; i < value.length; i++) {
    const f = value[i] as Record<string, unknown> | null;
    if (!f || typeof f !== "object" || Array.isArray(f)) return shape;
    if (f["n"] !== i + 1) return `"files" item ${i + 1} must have n ${i + 1}: n counts from 1, in order`;
    for (const key of ["kind", "mime", "name", "path"] as const) if (typeof f[key] !== "string" || !(f[key] as string).trim()) return `"files" item ${i + 1}'s "${key}" must be a non-empty string`;
    if (!Number.isInteger(f["bytes"]) || (f["bytes"] as number) <= 0) return `"files" item ${i + 1}'s "bytes" must be a whole number above 0`;
    if (typeof f["sha256"] !== "string" || !/^[0-9a-f]{64}$/i.test(f["sha256"])) return `"files" item ${i + 1}'s "sha256" must be 64 hex digits`;
    let data: Buffer | undefined;
    if (f["data_base64"] !== undefined) {
      if (!local) return `"files" item ${i + 1}'s "data_base64" is the local route's only`;
      if (typeof f["data_base64"] !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(f["data_base64"])) return `"files" item ${i + 1}'s "data_base64" must be base64`;
      data = Buffer.from(f["data_base64"], "base64");
    }
    let localFile: string | undefined;
    if (f["local_path"] !== undefined) {
      if (!local || localIn === undefined) return `"files" item ${i + 1}'s "local_path" is the local route's only, from this Mac`;
      if (data) return `"files" item ${i + 1} gives both "data_base64" and "local_path"`;
      const found = localFileOf(f["local_path"], localIn);
      if (typeof found === "string") return `"files" item ${i + 1}'s "local_path" ${found}`;
      localFile = f["local_path"] as string;
    }
    out.push({ n: i + 1, kind: f["kind"] as string, mime: f["mime"] as string, bytes: f["bytes"] as number, sha256: (f["sha256"] as string).toLowerCase(), name: f["name"] as string, path: f["path"] as string, ...(data ? { data } : {}), ...(localFile ? { localFile } : {}) });
  }
  return out.length ? out : null;
}

/** Card g3: whether the site's table gives this site's mode no temporary chat; false for a site or mode it does not list. */
export function noTemporaryChat(site: string, mode: string): boolean {
  if (!(SEAT_SITES as readonly string[]).includes(site)) return false;
  return SITE_RULES[site as SeatSite].modes.find((m) => m.id === mode)?.temporary === false;
}

/**
 * Card SE3a (contract proposals/temporary-picker.md §4): whether the site's table says this mode's temporary chat shows a model picker of its own that has not been read (published as
 * `temporaryPicker: null`), so that a grade has no place in it by the model or effort it names; false for a site or mode it does not list.
 */
export function temporaryPickerUnread(site: string, mode: string): boolean {
  return (SEAT_SITES as readonly string[]).includes(site) && temporaryPickerDiffers(site as SeatSite, mode);
}

/** Card SE3a: whether a request names a model, a level or an effort (a grade that names none works as found in a temporary chat, whatever its picker). */
const namesAModelOrEffort = (b: Record<string, unknown>): boolean => ["model", "level", "modelLabel", "effort"].some((k) => b[k] !== undefined && b[k] !== null);

/**
 * Card t1d (contract 1.3.31-draft, §5.4 `actingSteps`): the mode the site's table runs only as an acting turn in an
 * ordinary chat (gemini's task) takes a grade there too, whatever its `temporary` says, with no file.
 */
export function actingOnlyMode(site: string, mode: string): boolean {
  if (!(SEAT_SITES as readonly string[]).includes(site)) return false;
  return SITE_RULES[site as SeatSite].modes.find((m) => m.id === mode)?.actingOnly === true;
}

/** The one value `driver` may have (contract proposals/gemini-by-code.md §3). */
const DRIVER_SHAPE = '"driver" must be "code"';
const DRIVER_ONE_SITE = '"driver": "code" goes with one "site", not with "candidates"';

/** The contract's §3 body as a turn request, or what is wrong with it; `local` for the route's own (inline file bytes). */
export function seatRequestFrom(body: unknown, now = Date.now(), opts: { local?: boolean; localIn?: string } = {}): SeatTurnRequest | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "the body must be a JSON object";
  const b = body as Record<string, unknown>;
  if (typeof b["site"] !== "string") return '"site" must be one of ' + SEAT_SITES.join(", ");
  if (typeof b["mode"] !== "string" || !b["mode"]) return '"mode" must be the catalog\'s mode id';
  for (const key of ["model", "modelLabel", "effort", "step", "request_id"] as const) {
    if (b[key] !== undefined && (typeof b[key] !== "string" || !(b[key] as string).trim())) return `"${key}" must be a non-empty string`;
  }
  if (b["level"] !== undefined && !Number.isInteger(b["level"])) return '"level" must be 1 to 5';
  if (b["acceptSiteSearch"] !== undefined && typeof b["acceptSiteSearch"] !== "boolean") return '"acceptSiteSearch" must be true or false';
  if (b["acting"] !== undefined && typeof b["acting"] !== "boolean") return '"acting" must be true or false';
  if (b["links"] !== undefined && typeof b["links"] !== "boolean") return '"links" must be true or false';
  if (b["long"] !== undefined && typeof b["long"] !== "boolean") return '"long" must be true or false';
  if (b["chat"] !== undefined && b["chat"] !== "temporary" && b["chat"] !== "ordinary") return '"chat" must be "temporary" or "ordinary"';
  if (b["driver"] !== undefined && b["driver"] !== "code") return DRIVER_SHAPE;
  if (b["driver"] === "code" && b["candidates"] !== undefined) return DRIVER_ONE_SITE;
  if (b["tools"] !== undefined && (!Array.isArray(b["tools"]) || !b["tools"].every((t) => typeof t === "string"))) return '"tools" must be a list of labels';
  if (!Array.isArray(b["input"]) || b["input"].length === 0) return '"input" must be a list of {role, content}';
  for (const m of b["input"] as unknown[]) {
    const message = m as { role?: unknown; content?: unknown };
    if (!message || (message.role !== "system" && message.role !== "user") || typeof message.content !== "string") return 'each "input" item must be {role: "system" or "user", content: string}';
  }
  const files = filesFrom(b["files"], opts.local === true, opts.localIn);
  if (typeof files === "string") return files;
  if (b["chat"] === "ordinary" && b["step"] === "grade" && !noTemporaryChat(b["site"], b["mode"]) && !actingOnlyMode(b["site"], b["mode"]) && !(b["acting"] === true && actsWithConnectors(b["site"], b["mode"])) && !(temporaryPickerUnread(b["site"], b["mode"]) && namesAModelOrEffort(b))) {
    if (!files) return "a grade step runs in a temporary chat; an ordinary one only for a file its temporary chat does not take, and this grade carries none";
    const kinds = files.map((f) => ({ kind: kindOf(f.mime), mime: f.mime }));
    if (temporaryTakes(b["site"], b["mode"], kinds)) return `a grade step runs in a temporary chat, and ${b["site"]}'s ${b["mode"]} temporary chat takes this grade's files (${[...new Set(kinds.map((k) => (k.kind === "image" ? k.mime : k.kind)))].join(", ")}); an ordinary one only for a file it does not take`;
  }
  const deadline = b["deadline_ms"];
  if (deadline !== undefined && (!Number.isInteger(deadline) || (deadline as number) <= now)) return '"deadline_ms" must be a time in the future, epoch ms';
  return {
    site: b["site"],
    mode: b["mode"],
    ...(Array.isArray(b["tools"]) ? { tools: b["tools"] as string[] } : {}),
    ...(b["acceptSiteSearch"] === true ? { acceptSiteSearch: true } : {}),
    ...(b["acting"] === true ? { acting: true } : {}),
    // Card g1: the reply's own links, read only for a caller that asks (the manager's ruling).
    ...(b["links"] === true ? { links: true } : {}),
    // Start-and-check: a first answer that starts the site's research and is answered `running`.
    ...(b["long"] === true ? { long: true } : {}),
    ...(b["chat"] === "ordinary" ? { chat: "ordinary" as const } : {}),
    ...(b["driver"] === "code" ? { driver: "code" as const } : {}),
    ...(typeof b["model"] === "string" ? { model: b["model"] } : {}),
    ...(typeof b["level"] === "number" ? { level: b["level"] } : {}),
    ...(typeof b["modelLabel"] === "string" ? { modelLabel: b["modelLabel"] } : {}),
    ...(typeof b["effort"] === "string" ? { effort: b["effort"] } : {}),
    input: (b["input"] as { role: "system" | "user"; content: string }[]).map((m) => ({ role: m.role, content: m.content })),
    ...(typeof b["step"] === "string" ? { step: b["step"] } : {}),
    ...(files ? { files } : {}),
    deadlineMs: Math.min((deadline as number | undefined) ?? now + SEAT_DEADLINE_MS.default, now + SEAT_DEADLINE_MS.max),
    requestId: typeof b["request_id"] === "string" ? b["request_id"] : null,
  };
}

/** Front door card F3: the most candidates one request may name. */
export const SEAT_CANDIDATES_MAX = 10;

/**
 * Front door card F3 (contract proposals/inference-front-door.md §12.3): a seat body that carries `candidates`, every one a web site
 * (`chatgpt.com`, `gemini.google.com`, `claude.ai`), as one request to be placed. `mode`, `input`, `tools`, `files`, `deadline_ms` and
 * the rest are the request's own, used for whichever candidate is placed; the top-level `site`, `model`, `modelLabel`, `level` and
 * `effort` are ignored. A candidate's `model` is the catalog's model LABEL (one meaning only, never an OpenRouter id), or "default" for none named. Null where the
 * body has no `candidates`; else the request (its `site` the first candidate's) or what is wrong with it. A long start or a check is
 * not placed: a run belongs to the site that began it.
 */
export function seatCandidatesFrom(body: unknown, now = Date.now(), opts: { local?: boolean; localIn?: string } = {}): SeatTurnRequest | string | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || !("candidates" in body)) return null;
  const b = body as Record<string, unknown>;
  const list = b["candidates"];
  if (!Array.isArray(list) || list.length === 0) return '"candidates" must be a non-empty list of {site, sub, model, effort}';
  if (list.length > SEAT_CANDIDATES_MAX) return `"candidates" names at most ${SEAT_CANDIDATES_MAX}`;
  if (b["driver"] !== undefined) return b["driver"] === "code" ? DRIVER_ONE_SITE : DRIVER_SHAPE;
  if (b["long"] !== undefined || b["check"] !== undefined) return "a long start or a check is not placed: name one site, not candidates";
  if (b["group"] !== undefined && (typeof b["group"] !== "string" || !b["group"].trim() || b["group"].length > 200)) return '"group" must be a non-empty string of at most 200 characters';
  const candidates: Candidate[] = [];
  for (const [i, raw] of list.entries()) {
    const c = raw as Record<string, unknown> | null;
    if (!c || typeof c !== "object" || Array.isArray(c)) return `candidate ${i + 1} must be {site, sub, model, effort}`;
    if (typeof c["site"] !== "string" || !(SEAT_SITES as readonly string[]).includes(c["site"])) return `candidate ${i + 1}: "site" must be one of ${SEAT_SITES.join(", ")}`;
    if (typeof c["sub"] !== "string" || c["sub"].length < 1 || c["sub"].length > 60) return `candidate ${i + 1}: "sub" must be a plan name of 1 to 60 characters`;
    if (typeof c["model"] !== "string" || !c["model"].trim()) return `candidate ${i + 1}: "model" must be a catalog model label, or "default"`;
    if (c["effort"] !== undefined && (typeof c["effort"] !== "string" || !c["effort"].trim())) return `candidate ${i + 1}: "effort" must be a non-empty string`;
    candidates.push({ site: c["site"], sub: c["sub"], ...(c["model"] !== "default" ? { model: c["model"] } : {}), ...(typeof c["effort"] === "string" ? { effort: c["effort"] } : {}) });
  }
  // The shared fields are read as a single request's are, once for each site named: a rule that depends on the site (a grade's files in
  // a temporary chat) is held to every candidate's, so a placed candidate is never refused for the body.
  const { site: _s, model: _m, modelLabel: _ml, level: _l, effort: _e, candidates: _c, group: _g, ...shared } = b;
  let first: SeatTurnRequest | null = null;
  for (const site of [...new Set(candidates.map((c) => c.site))]) {
    const one = seatRequestFrom({ ...shared, site }, now, opts);
    if (typeof one === "string") return `${site}: ${one}`;
    first ??= one;
  }
  return { ...first!, site: candidates[0]!.site, ...(typeof b["group"] === "string" ? { group: b["group"] } : {}), candidates };
}

/**
 * Start-and-check: a check's body, `{check: {run}}` with `request_id`, `deadline_ms` and `links` as a turn's, or null
 * where the body is not a check; what is wrong with it as a string. `caller` is the transport's, never the body's.
 */
export function seatCheckFrom(body: unknown, caller: string, now = Date.now()): SeatTurnRequest | string | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || !("check" in body)) return null;
  const b = body as Record<string, unknown>;
  const check = b["check"] as { run?: unknown } | null;
  if (!check || typeof check !== "object" || typeof check.run !== "string" || !check.run) return '"check" must be {run: the id a long start answered}';
  if (b["links"] !== undefined && typeof b["links"] !== "boolean") return '"links" must be true or false';
  if (b["driver"] !== undefined && b["driver"] !== "code") return DRIVER_SHAPE;
  if (b["request_id"] !== undefined && (typeof b["request_id"] !== "string" || !(b["request_id"] as string).trim())) return '"request_id" must be a non-empty string';
  const deadline = b["deadline_ms"];
  if (deadline !== undefined && (!Number.isInteger(deadline) || (deadline as number) <= now)) return '"deadline_ms" must be a time in the future, epoch ms';
  return {
    site: typeof b["site"] === "string" ? b["site"] : "",
    mode: "",
    input: [],
    check: { run: check.run },
    caller,
    ...(b["links"] === true ? { links: true } : {}),
    ...(b["driver"] === "code" ? { driver: "code" as const } : {}),
    ...(deadline !== undefined ? { deadlineMs: deadline as number } : {}),
    requestId: typeof b["request_id"] === "string" ? b["request_id"] : null,
  };
}

const REFUSED: Record<string, { status: number; body: { error: string; message: string } }> = {
  not_configured: { status: 503, body: { error: "not_configured", message: "seats is not configured (no seats block in the config)" } },
  make_running: { status: 409, body: { error: "rate_limited", message: "a make is using the browser; read again after it" } },
  reading: { status: 409, body: { error: "rate_limited", message: "a reading is already under way" } },
  // Card V4
  elsewhere: { status: 503, body: { error: "unavailable", message: "another machine uses these sites now; read them there" } },
};

export function registerSeatRoutes(
  app: {
    get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
    post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
  },
  deps: SeatRouteDeps,
): void {
  app.get("/api/seats/catalog", async (_request, reply) => {
    if (deps.reader.refusal() === "not_configured") return reply.code(503).send(REFUSED["not_configured"]!.body);
    const stored = deps.store.seatCatalogs();
    // The heartbeat's rule here too (the manager's ruling on b12d3fa): the selectors found and Chrome running now.
    const closed = deps.chromeRunning ? !(await deps.chromeRunning().catch(() => false)) : false;
    const can = (entry: StoredSeatCatalog, mode?: string) => !closed && drivable(entry, mode);
    const why = (entry: StoredSeatCatalog, mode?: string) => notDrivable(entry, mode) ?? (closed ? CHROME_CLOSED : null);
    return reply.code(200).send({
      reading: deps.reader.busy,
      sites: SEAT_SITES.map((site) => {
        const entry = stored.find((s) => s.site === site) ?? null;
        const refused = entry?.refused ? { readAt: entry.refused.readAt, why: entry.refused.why } : null;
        return entry
          ? { site, readAt: shownReadAt(entry), ...takenWords(entry, deps.readsHere?.(site) ?? true), drivable: can(entry), reason: why(entry), byMode: entry.catalog.modes.filter((m) => !m.long).map((m) => ({ mode: m.id, drivable: can(entry, m.id), reason: why(entry, m.id) })), check: entry.check, dropped: entry.dropped, refused, catalog: withLimits(entry.catalog, deps.limits?.(), deps.publish?.()) }
          : { site, readAt: null, drivable: false, reason: notDrivable(null), byMode: [], check: null, dropped: null, refused: null, catalog: null };
      }),
    });
  });

  if (deps.runner) {
    const runner = deps.runner;
    app.post("/api/seat", async (request, reply) => {
      if (deps.reader.refusal() === "not_configured") return reply.code(503).send(REFUSED["not_configured"]!.body);
      if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) {
        return reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
      }
      const checking = seatCheckFrom(request.body, "route");
      // A `local_path` is read from this Mac's own folder, so only a request that came from this Mac may name one (card x3).
      const asked = checking ?? seatRequestFrom(request.body, Date.now(), { local: true, ...(isLocal(request) ? { localIn: deps.localIn ?? localInRoot() } : {}) });
      if (typeof asked === "string") return reply.code(400).send({ error: "invalid", message: asked });
      const answer = await runner.turn({ ...asked, caller: "route", ...(isLocal(request) ? { byHand: true } : {}) });
      // Start-and-check: a run under way (202, check again after `retryAfter` seconds), or one whose address is gone.
      if (answer.ok && "status" in answer) return reply.code(answer.status === "running" ? 202 : 200).send(answer.status === "running" ? { turn: answer.turnId, status: "running", run: answer.run, retryAfter: answer.retryAfter, trace: answer.trace } : { status: "ended", run: answer.run, state: answer.state, reply: answer.reply });
      if (answer.ok) return reply.code(200).send({ turn: answer.turnId, response: answer.response, input: answer.input, trace: answer.trace });
      // Card k2: `detail.sent` on every seat error, true where it cannot be told.
      return reply.code(SEAT_STATUS[answer.error]).send({ turn: answer.turnId, error: answer.error, message: answer.message, detail: { ...(answer.kind ? { kind: answer.kind } : {}), sent: answer.sent ?? true, ...(answer.n !== undefined ? { n: answer.n } : {}), ...(answer.retryAfter !== undefined ? { retryAfter: answer.retryAfter } : {}) }, ...(answer.retry ? { retry: true } : {}), trace: answer.trace });
    });
  }

  /**
   * The manager's word on a refused reading (card c1): it becomes the site's catalog and its row goes. 404 when the
   * site has no refused reading.
   */
  app.post("/api/seats/accept", async (request, reply) => {
    // Accepting what a reading made the catalog is the manager's word on the owner's behalf: in person only.
    if (deps.operatorHere && !(await deps.operatorHere(request))) return reply.code(403).send(NOT_HERE);
    if (deps.reader.refusal() === "not_configured") return reply.code(503).send(REFUSED["not_configured"]!.body);
    const site = (request.body as { site?: unknown } | null)?.site;
    if (typeof site !== "string" || !(SEAT_SITES as readonly string[]).includes(site)) {
      return reply.code(400).send({ error: "bad_request", message: `"site" must be one of ${SEAT_SITES.join(", ")}` });
    }
    if (!deps.store.acceptSeatReading(site as SeatSite)) return reply.code(404).send({ error: "no_refused_reading", message: `${site} has no refused reading` });
    deps.noteReading?.(site as SeatSite, null);
    const stored = deps.store.seatCatalog(site as SeatSite);
    if (stored) deps.onStored?.(stored);
    return reply.code(200).send({ site, accepted: true });
  });

  app.post("/api/seats/read", async (request, reply) => {
    const body = request.body as { site?: unknown } | undefined | null;
    let sites: readonly SeatSite[] = SEAT_SITES;
    if (body && typeof body === "object" && body.site !== undefined) {
      if (typeof body.site !== "string" || !(SEAT_SITES as readonly string[]).includes(body.site)) {
        return reply.code(400).send({ error: "bad_request", message: `"site" must be one of ${SEAT_SITES.join(", ")}` });
      }
      sites = [body.site as SeatSite];
    }
    const started = deps.reader.start(sites, isLocal(request));
    if ("refused" in started) {
      const refused = REFUSED[started.refused]!;
      return reply.code(refused.status).send(refused.body);
    }
    // The readings run in the browse queue; their outcome is the stored catalog and the seat.read events.
    started.started.catch(() => undefined);
    return reply.code(202).send({ reading: sites });
  });
}
