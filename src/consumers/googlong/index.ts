/**
 * Starting the consumers, plan section 14 (M9): googlong's queue first, and since card v1 one queue a project, each
 * entry under `consumers` its own listener built from this code (contract proposals/vtour-client.md).
 *
 * Two switches have to agree before this daemon answers anything a consuming
 * project asks: the config block must exist, and `enabled` must be true.
 * Configuring a consumer and allowing it to act are different decisions —
 * turning it on means the daemon holds an outbound listener to someone's cloud
 * project and runs a real search on the home IP for every request that arrives.
 * That is the owner's switch, not a side effect of the code being present.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { ResolvedConfig } from "../../config/load.ts";
import type { Logger } from "../../logging.ts";
import type { Registry } from "../../registry/index.ts";
import { assertCredentialFileSafe, parseSecretRef } from "../../secrets/index.ts";
import { parseJsonSafely } from "../../config/safe-parse.ts";
import { engineFor, engineIds, loadEngines } from "../../engines/index.ts";
import { runEngine } from "./fetch.ts";
import { runEpisode, EPISODE_CACHE_MS } from "./episode.ts";
import { runFetch } from "./fetch-page.ts";
import { runResolve } from "./resolve.ts";
import { FirestoreRequests } from "./firestore.ts";
import { makeClaimGate } from "../../holds/gate.ts";
import { CACHE_TTL_MS, cacheKey, engineRequestFrom, engines, health, maxAgeFrom, profilesShownFor } from "./routes.ts";
import { workerId } from "./worker-id.ts";
import { failure, type Envelope } from "./envelope.ts";
import type { RequestDocument, RequestStore, ScopeProbe } from "./requests.ts";
import { CLAIM_LEASE_MS, CLAIM_LOST_AFTER_MS, GooglongWorker } from "./worker.ts";
import { runSeat, seatBudgetMs, seatCatalog, seatsHealth, type GooglongSeats } from "./seat.ts";
import { makeVideoRoute, videoBudgetMs, type VideoRoute } from "../abcd/video.ts";
import { join } from "node:path";
import { homeJobBudgetMs, type HomeJobRoute } from "../../home-archive/job.ts";
import { IA_BORROW_BUDGET_MS, IA_BORROW_QUEUE_BUDGET_MS, makeIaBorrowRoute, type IaBorrowRoute } from "../../iarchive/index.ts";
import { makeIaSaveNotEnabled, ROUTE_BUDGET_MS as IA_SAVE_BUDGET_MS, type IaSaveRoute } from "../../ia-save/route.ts";
import { DATA_DIR } from "../../paths.ts";

/** Section 2's lifetime, which now lives beside the cache key. */
export { CACHE_TTL_MS };

export interface ConsumerOptions {
  /** The consumer's config key (card v1): who asked, in the log line and the event row. googlong where absent. */
  name?: string;
  /**
   * Card v1: the routes this queue may send (`consumers.<name>.routes`); any other is refused `not_found` with nothing
   * fetched. Absent, every route this daemon serves.
   */
  routes?: readonly string[];
  /**
   * Card v2: the engines this queue may ask for (`consumers.<name>.engines`); any other is refused `not_found` as a
   * route outside `routes` is, and health lists only these and their profiles. Absent, every engine.
   */
  engines?: readonly string[];
  /**
   * Card v3: every profile this queue may reach (`consumers.<name>.profiles`), named in `fetch`, behind a `resolve`
   * token, or opened by an engine or `tapesearch/episode`; anything else is refused, and health lists these alone.
   * Absent, as before.
   */
  profiles?: readonly string[];
  /**
   * Card v1: profiles with a navigation in flight, shared by every consumer's worker so section 5's one navigation a
   * profile holds across queues. Pacing, the breaker and the cache are the registry's, which every consumer shares.
   */
  busy?: Set<string>;
  registry: Registry;
  config: ResolvedConfig;
  logger: Logger;
  version: string;
  /** Overridable so a test can drive the worker without Firestore. */
  store?: RequestStore;
  /**
   * The seats, for `seat`, `seat_catalog` and `health.seats` (card g1; contract §5.12). Absent, `seat` and
   * `seat_catalog` are routes this daemon does not serve, and health carries no `seats`.
   */
  seats?: GooglongSeats;
  video?: VideoRoute;
  /**
   * Card H1 (contract proposals/home-fetch.md §9): googlong's `home_job` route. Given to the `googlong` queue alone, and answered only where the
   * queue's `routes` list names `home_job`: absent from the list it is `not_found`, whatever this holds.
   */
  homeJob?: HomeJobRoute;
  /** Card AB1a: googlong's `ia_borrow` route, answered only where the queue's `routes` names it; absent, the route that answers `not_enabled`. */
  iaBorrow?: IaBorrowRoute;
  /** Card SP1c: googlong's `ia_save` route (a capture through the owner's archive.org account), answered only where the queue's `routes` names it; absent, the route that answers `not_enabled`. */
  iaSave?: IaSaveRoute;
}

/**
 * Answer one request. Split out from the worker so it can be tested without a
 * listener, and from the routes so those can be tested without a browser.
 */
export function makeHandler(options: ConsumerOptions) {
  const { registry, logger, version } = options;
  const name = options.name ?? "googlong";
  const video = name === "abcd" ? options.video : undefined;
  const allowed = queueAllows(options.routes, options.engines, options.profiles);
  const profileList = options.profiles;
  // Card H1: googlong's alone, and only where the queue's own list names it (no list does not mean "every route" for this one).
  const homeJob = name === "googlong" && options.routes?.includes("home_job") ? options.homeJob : undefined;
  // Card AB1a: googlong's alone, and only where its own list names it.
  // Card AB1f3: the route itself exists on googlong's handler wherever the daemon built one (the `iarchive` profile is configured), so the owner's own local
  // run can reach it; a QUEUED request still needs the list to name it (`iaBorrow`), and nothing a queue sends carries `local`.
  const iaBorrowRoute = name === "googlong" ? (options.iaBorrow ?? makeIaBorrowRoute()) : undefined;
  const iaBorrow = options.routes?.includes("ia_borrow") ? iaBorrowRoute : undefined;
  // Card SP1c: googlong's alone, and only where its own list names it.
  const iaSaveRoute = name === "googlong" ? (options.iaSave ?? makeIaSaveNotEnabled()) : undefined;
  const iaSave = options.routes?.includes("ia_save") ? iaSaveRoute : undefined;
  const profileAllowed = profileList ? { profileAllowed: (id: string) => profileList.includes(id) } : {};

  /**
   * The signal is aborted when the route budget runs out. The work carries on
   * regardless — a promise cannot be cancelled — and that is deliberate: the
   * navigation is already in flight, and finishing it means the retry is a
   * cache hit rather than another cold start. What this uses the signal for is
   * to *say* that happened, because a result that arrives after the answer was
   * sent is otherwise completely invisible.
   */
  return async function handle(document: RequestDocument, signal?: AbortSignal): Promise<Envelope> {
    if (document.route === "video" ? !video : name === "abcd" && document.route !== "health") {
      return failure("not_found", `this queue may not send the "${document.route}" route`);
    }
    if (document.route === "home_job") {
      if (!homeJob || !allowed(document)) return failure("not_found", `this queue may not send the "home_job" route`);
      const envelope = await homeJob.handle(document, signal ?? new AbortController().signal, async (id) => (await options.store?.isCancelled?.(id)) ?? null);
      noteIfLate(name, registry, document, signal, envelope);
      return envelope;
    }
    if (document.route === "ia_borrow") {
      // Card AB1f3: the owner's own local run (loopback and token only: `document.local` is set by that route and by nothing a queue can send) may run it
      // before the queue's list names it, like `ia_save`; a queued request is refused by name until `routes` names it.
      const local = document.local === true && iaBorrowRoute !== undefined;
      const route = iaBorrow ?? (local ? iaBorrowRoute : undefined);
      if (!route || (!local && !allowed(document))) return failure("not_found", `this queue may not send the "ia_borrow" route`);
      return route.handle(document, signal);
    }
    if (document.route === "ia_save") {
      // Card SP1d: the owner's own local run (loopback and token only: `document.local` is set by that route and by nothing a queue can send) may run
      // it once before the queue's list names it; a queued request still needs the list.
      const local = document.local === true && iaSaveRoute !== undefined;
      const route = iaSave ?? (local ? iaSaveRoute : undefined);
      if (!route || (!local && !allowed(document))) return failure("not_found", `this queue may not send the "ia_save" route`);
      // Held open while the Archive makes the capture: the signal ends it when the route's budget runs out, and the client's `cancel` ends it likewise.
      return route.handle(document, signal ?? new AbortController().signal, async () => (await options.store?.isCancelled?.(document.id)) ?? null);
    }
    if (!allowed(document)) {
      return routeAllowed(options.routes, document.route) && document.route !== "tapesearch/episode"
        ? failure("not_found", `this queue may not ask for the "${String(engineIdOf(document) ?? "").slice(0, 64)}" engine`)
        : failure("not_found", `this queue may not send the "${document.route}" route`);
    }
    if (document.route === "video") {
      const envelope = await video!.handle(document, signal ?? new AbortController().signal);
      noteIfLate(name, registry, document, signal, envelope);
      return envelope;
    }
    if (document.route === "health" && video) {
      return { ...health(registry, version, () => false), engines: engines(registry, []), video: video.health() } as unknown as Envelope;
    }
    if (document.route === "health") {
      // Card v2: a listed queue is told of its own engines; card v3: of its own profiles alone, and the engines on them.
      const listed = options.engines;
      const shownEngines = profileList || listed ? engineIds().filter((id) => engineAllowed(id, listed, profileList)) : undefined;
      const envelope = {
        ...(profileList
          ? health(registry, version, (id) => profileList.includes(id))
          : listed
            ? health(registry, version, profilesShownFor(registry, listed))
            : health(registry, version)),
        engines: engines(registry, shownEngines),
        ...(options.seats ? { seats: await seatsHealth(options.seats) } : {}),
      } as unknown as Envelope;
      // Health touches no browser and has a two second budget. Running past it
      // does not mean a slow site; it means the daemon itself was wedged, which
      // is worth a line in the log rather than nothing.
      noteIfLate(name, registry, document, signal, envelope);
      return envelope;
    }

    /**
     * Section 4.5. Its own route rather than an engine, because the consumer
     * names an episode rather than a query, and its answer is cached for thirty
     * days rather than a day: a transcript of something already broadcast does
     * not change.
     */
    if (document.route === "tapesearch/episode") {
      const key = cacheKey(document.route, document.body);
      const cached = registry.store.cachedResponse(key);
      if (cached && typeof cached === "object") {
        logger.debug({ request: document.id, route: document.route }, "served from the cache");
        return { ...(cached as Envelope), cached: true } as Envelope;
      }

      const envelope = await runEpisode(registry, document.body);
      if ("ok" in envelope && envelope.ok) {
        registry.store.cacheResponse(key, document.route, envelope, EPISODE_CACHE_MS);
      }
      noteIfLate(name, registry, document, signal, envelope);
      return envelope;
    }

    /**
     * Section 4.8. Its own route rather than an engine: the consumer names a
     * page rather than a query, there is nothing to rank, and the answer is the
     * body plus where and when it was read.
     *
     * Not cached. Every other route caches because the same query asked twice
     * should cost one page load — but `fetch` exists to produce evidence for a
     * claim, and `fetchedAt` is part of that evidence. Serving a reading from
     * an hour ago under a fresh timestamp would be quietly false; serving it
     * under the old one would answer a question nobody asked.
     */
    if (document.route === "fetch") {
      // Accepted and checked like every route's, so a caller can send one
      // shape; a fetch is always fresh already (see above), so it changes nothing.
      const age = maxAgeFrom(document.body);
      if ("ok" in age) return age;
      const envelope = await runFetch(registry, document.body, { ...during(document), ...profileAllowed });
      noteIfLate(name, registry, document, signal, envelope);
      return envelope;
    }

    /**
     * Section 4.9. Its own route rather than an engine: there is no query, no
     * page to parse and nothing to rank — the answer is a Location header, and
     * the whole point is that no page is opened at all.
     *
     * Not cached. A token is single-purpose and its destination is already
     * behind a cached search; caching the exchange as well would mean two
     * lifetimes to keep in step for no saved navigation, since a repeated
     * resolve of the same token is a mistake on the caller's side rather than
     * a pattern worth serving.
     */
    if (document.route === "resolve") {
      const envelope = await runResolve(registry, document.body, profileAllowed);
      noteIfLate(name, registry, document, signal, envelope);
      return envelope;
    }

    /**
     * Contract §5.12 (card g1): one seat turn, minutes long, waiting for the runner in arrival order. Never cached: each
     * press is its own answer. `running` is written to the document when the turn takes the runner.
     */
    if (document.route === "seat" && options.seats) {
      const store = options.store;
      const markRunning = store?.markRunning ? (at: Date) => store.markRunning!(document.id, at) : null;
      return await runSeat(document, options.seats, markRunning);
    }
    if (document.route === "seat_catalog" && options.seats) {
      return await seatCatalog(options.seats);
    }

    if (!["search", "videos", "engine"].includes(document.route)) {
      return failure("not_found", `this daemon does not serve the "${document.route}" route`);
    }

    const parsed = engineRequestFrom(document.route, document.body);
    if ("ok" in parsed) return parsed;

    const recipe = engineFor(parsed.engineId)!;
    const wantsRaw = document.body["raw"] === true;

    // Section 2: the cache is keyed on route and canonical body, and `raw` is
    // never served from it — the escape hatch should show the page as it is now.
    const age = maxAgeFrom(document.body);
    if ("ok" in age) return age;
    const key = cacheKey(document.route, document.body);
    if (!wantsRaw) {
      const cached = registry.store.cachedResponse(key, new Date(), age.maxAgeMs);
      if (cached && typeof cached === "object") {
        logger.debug({ request: document.id, route: document.route }, "served from the cache");
        return { ...(cached as Envelope), cached: true } as Envelope;
      }
    }

    const envelope = await runEngine(registry, recipe, parsed.request, {
      raw: wantsRaw,
      ...during(document),
    });
    if ("ok" in envelope && envelope.ok && !wantsRaw) {
      registry.store.cacheResponse(key, document.route, envelope, CACHE_TTL_MS);
    }
    noteIfLate(name, registry, document, signal, envelope);
    return envelope;
  };
}

/**
 * How a challenge raised by this request should be recorded.
 *
 * `investigation` only ever comes from the local run route; see
 * `RequestDocument.purpose`.
 */
/** Card v1: whether a queue's `routes` list lets this route through; no list, every route. */
export function routeAllowed(routes: readonly string[] | undefined, route: string): boolean {
  return !routes || routes.includes(route);
}

/**
 * Cards v1 and v2: whether a queue may send this document at all: its route in `routes`, and, where the queue has an
 * `engines` list, the engine it names in the list (an `engine` request naming none is not in it). The one test the
 * handler, the worker's profile question and the answered line all ask, so they cannot disagree.
 */
export function queueAllows(
  routes: readonly string[] | undefined,
  engineList: readonly string[] | undefined,
  profileList?: readonly string[],
): (document: { route: string; body: Record<string, unknown> }) => boolean {
  return (document) => {
    if (!routeAllowed(routes, document.route)) return false;
    // Card v3: the episode route opens the tapesearch profile without naming it.
    if (document.route === "tapesearch/episode") return !profileList || profileList.includes("tapesearch");
    if (!engineList && !profileList) return true;
    const id = engineIdOf(document);
    if (id === null) return document.route !== "engine";
    return engineAllowed(id, engineList, profileList);
  };
}

/** Cards v2 and v3: an engine both lists allow: in `engines` where there is one, on a profile in `profiles` likewise. */
export function engineAllowed(id: string, engineList: readonly string[] | undefined, profileList: readonly string[] | undefined): boolean {
  if (engineList && !engineList.includes(id)) return false;
  if (!profileList) return true;
  const profile = engineFor(id)?.profile;
  return profile !== undefined && profileList.includes(profile);
}

function during(document: RequestDocument): { during?: "investigation" } {
  return document.purpose === "investigation" ? { during: "investigation" } : {};
}

/**
 * What the worker allows a document, where the route's default is not the answer: a recipe's own budget (contract
 * §1.2), or a seat's deadline plus slack, so the runner answers first (§5.12). Undefined falls through to the route's.
 */
export function budgetForDocument(document: RequestDocument, seats: boolean, now = Date.now(), video = false, homeJob = false, iaSave = false, iaBorrow = false): number | undefined {
  // The owner's own local run: 60 minutes (card AB1f3). A queued request: 20 minutes, matching its `deadlineAt`, and only where the queue's `routes`
  // names the route (card AB1g; no config does, so a queued request is refused by name before it ever has a budget).
  if (document.route === "ia_borrow" && document.local === true) return IA_BORROW_BUDGET_MS;
  if (document.route === "ia_borrow" && iaBorrow) return IA_BORROW_QUEUE_BUDGET_MS;
  if (document.route === "ia_save" && (iaSave || document.local === true)) return IA_SAVE_BUDGET_MS;
  if (document.route === "home_job" && homeJob) return homeJobBudgetMs(document);
  if (document.route === "seat" && seats) return seatBudgetMs(document, now);
  if (document.route === "video" && video) return videoBudgetMs(document, now);
  return engineFor(engineIdOf(document) ?? "")?.budgetMs;
}

/** What one round trip through the real collection looked like. */
export interface SmokeResult {
  request_id: string;
  route: string;
  /** From writing the document to the answer being written back. */
  round_trip_ms: number;
  /** From the claim to the envelope, which is what the route budget measures. */
  work_ms: number;
  response: Envelope;
}

/**
 * Which engine a request document names, or null if the route is not an engine.
 *
 * `search` and `videos` are engines with their own routes for historical
 * reasons; `engine` carries the id in its body. One function so the budget
 * lookup and the log lines cannot disagree about what a document is.
 */
export function engineIdOf(document: { route: string; body: Record<string, unknown> }): string | null {
  switch (document.route) {
    case "engine":
      return String(document.body["engine"] ?? "") || null;
    case "videos":
      return "google_videos";
    case "search":
      return "google";
    default:
      return null;
  }
}

/**
 * How a request reads in the log: route, id, and — the part that was missing —
 * which engine and which profile.
 *
 * Eleven `engine … timeout in 10002ms` answers on 7 September 2026 named
 * neither, so the log could not say whether they were ia_scholar, quodb, or
 * something else, and a question the daemon already knew the answer to had to
 * be asked of Firestore instead.
 */
export function describeRequest(document: { route: string; id: string; body: Record<string, unknown> }): string {
  const engine = engineIdOf(document);
  const recipe = engine ? engineFor(engine) : undefined;
  const where = recipe ? ` on ${recipe.profile}` : "";
  return engine && engine !== document.route
    ? `${document.route} ${engine}${where} ${document.id}`
    : `${document.route}${where} ${document.id}`;
}

/** What the late completion actually said, since "failed anyway" does not. */
function lateFailure(envelope: Envelope): string {
  const code = (envelope as { error?: { code?: string; detail?: string } }).error;
  if (!code?.code) return "";
  return `: ${code.code}${code.detail ? ` — ${String(code.detail).slice(0, 80)}` : ""}`;
}

/**
 * Say when work finished after its answer had already gone.
 *
 * googlong saw three engine requests time out and the fourth succeed. The three
 * navigations that ran past their deadline still finished and still cached, so
 * the fourth may have been served from that rather than from the site warming
 * up — and there was no way to tell, because nothing recorded it. Now there is.
 */
function noteIfLate(
  name: string,
  registry: Registry,
  document: RequestDocument,
  signal: AbortSignal | undefined,
  envelope: Envelope,
): void {
  if (!signal?.aborted) return;
  const ok = "ok" in envelope && envelope.ok;
  registry.record({
    level: "info",
    type: "consumer.late_result",
    msg:
      `${name} ${describeRequest(document)}: finished after its budget ran out` +
      (ok
        ? "; cached, so a retry is a hit"
        : `; not cached, it failed anyway${lateFailure(envelope)}`),
  });
}

/** Card v1: what health says of one consumer's listener. */
export interface ListenerState {
  name: string;
  /** `listening` once a snapshot arrived; `retrying` after the listener failed, until the next one; `starting` before. */
  state: "starting" | "listening" | "retrying";
  /** When the state last changed. */
  since: string;
  /** The listener's last failure, while `retrying`. */
  error?: string;
}

/**
 * Card v2: the scope check's answer. `pass` only where the read in `(default)` was refused; nothing read is in it.
 */
export interface ScopeResult {
  name: string;
  /** The queue's own named database. */
  database: string;
  /** What one document get in the project's `(default)` database did. */
  defaultRead: ScopeProbe;
  pass: boolean;
}

export interface StartedConsumer {
  /** The consumer's config key (card v1). */
  name: string;
  /**
   * Card v2: prove this queue's key is limited to its named database: one get in the project's `(default)` one, which
   * must be refused. Null where the block names no database (then `(default)` is the queue) or the store cannot ask.
   */
  scope(): Promise<ScopeResult | null>;
  /** Card v1: whether this consumer's listener is live. */
  listener(): ListenerState;
  /** Card lw-restart-turns: the daemon stops: every claimed request is answered `node_lost` (`GooglongWorker.leave`). */
  leave(): Promise<void>;
  stop(): void;
  smoke(timeoutMs?: number): Promise<SmokeResult>;

  /**
   * Run one request here, the way a claimed document is run.
   *
   * Engine changes could not be verified end to end from this machine: the
   * smoke route writes a `health` request and nothing else, so the only ways to
   * exercise a real engine were to add a route or to wait for googlong to send
   * one. Verifying a fix by reasoning about the code that contains the fix is
   * not verification, and `params.exact` shipped broken behind exactly that gap.
   */
  run(
    route: string,
    body: Record<string, unknown>,
    /**
     * Reconnaissance rather than work. A wall found this way is recorded and
     * gates as any other, and does not ring the owner's phone.
     */
    purpose?: "investigation",
  ): Promise<{ envelope: Envelope; tookMs: number }>;
}

/** Long enough for a listener round trip on a home connection, not longer. */
export const SMOKE_TIMEOUT_MS = 15_000;

/**
 * Start googlong's consumer, or say why not: startConsumer under its own name, as main.ts started it before card v1.
 */
export async function startGooglong(options: ConsumerOptions): Promise<StartedConsumer | null> {
  return startConsumer({ ...options, name: "googlong" });
}

/** Card v1: what a consumer that did not start says, for health. */
export interface NotStarted {
  name: string;
  state: "off" | "no_credential" | "failed";
  /** The reason, in words; never the credential's path or contents. */
  why: string;
}

/** Card v1: every consumer the config names, each its own listener, sharing the daemon's limits. */
export interface StartedConsumers {
  get(name: string): StartedConsumer | null;
  /** Each configured consumer: its listener's state where it started, else why it did not. */
  states(): (ListenerState | NotStarted)[];
  leave(): Promise<void>;
  stop(): void;
}

/**
 * Card v1: start every consumer under `consumers`, one listener each, built from the same code. The profile-busy set is
 * one object for all of them (pacing, the breaker and the cache are the registry's already), so no queue has a lane.
 * One consumer failing to start (a credential missing or unsafe, a project unreachable) is recorded and never stops
 * another. `seats` reach googlong's alone.
 */
export async function startConsumers(
  options: Omit<ConsumerOptions, "name" | "routes" | "engines" | "profiles" | "busy" | "store"> & {
    /** Overridable so a test can give each queue an in-memory store; absent, each opens its own project. */
    storeFor?: (name: string) => RequestStore | undefined;
    videoFor?: (name: string) => VideoRoute | undefined;
    /** Card H1: googlong's `home_job` route, where `home_archive.job` is configured; only the `googlong` queue is given it, and only if its `routes` names it. */
    homeJobFor?: (name: string) => HomeJobRoute | undefined;
    /** Card SP1c: googlong's `ia_save` route; only the `googlong` queue is given it, and only if its `routes` names it. */
    iaSaveFor?: (name: string) => IaSaveRoute | undefined;
    /** Card AB1f3: googlong's `ia_borrow` route where the daemon built one (the `iarchive` profile is configured); reached by a queue only if its `routes` names it, and by the owner's local run. */
    iaBorrowFor?: (name: string) => IaBorrowRoute | undefined;
  },
): Promise<StartedConsumers> {
  const busy = new Set<string>();
  const started = new Map<string, StartedConsumer>();
  const notStarted = new Map<string, NotStarted>();
  for (const [name, settings] of Object.entries(options.config.consumers)) {
    if (!settings.enabled) {
      notStarted.set(name, { name, state: "off", why: `consumers.${name}.enabled is false` });
      continue;
    }
    try {
      const { storeFor, videoFor, homeJobFor, iaSaveFor, iaBorrowFor, ...rest } = options;
      const store = storeFor?.(name);
      const video =
        name === "abcd"
          ? (videoFor?.(name) ?? makeVideoRoute({ registry: options.registry, logger: options.logger, workDir: join(DATA_DIR, "video-work") }))
          : undefined;
      // No job can be running as the daemon starts, so any job folder on disk was left by one that was cut off.
      if (video) await video.sweep().catch((error: unknown) => options.logger.warn({ consumer: name, err: (error as Error).message }, "the video work folder could not be swept"));
      // startConsumer hands the seats to googlong's alone.
      const homeJob = name === "googlong" ? homeJobFor?.(name) : undefined;
      const iaSave = name === "googlong" ? iaSaveFor?.(name) : undefined;
      const iaBorrow = name === "googlong" ? iaBorrowFor?.(name) : undefined;
      const one = await startConsumer({ ...rest, name, busy, ...(store ? { store } : {}), ...(video ? { video } : {}), ...(homeJob ? { homeJob } : {}), ...(iaSave ? { iaSave } : {}), ...(iaBorrow ? { iaBorrow } : {}) });
      if (one) started.set(name, one);
      else notStarted.set(name, { name, state: "no_credential", why: "its credential file is not there" });
    } catch (error) {
      // An unsafe credential throws (assertCredentialFileSafe); so does a key that is not JSON. The others go on.
      options.logger.error({ err: error, consumer: name }, `the ${name} consumer could not start`);
      options.registry.record({ level: "error", type: "consumer.start_failed", msg: `${name}: the consumer could not start: ${(error as Error).message}` });
      notStarted.set(name, { name, state: "failed", why: (error as Error).message });
    }
  }
  return {
    get: (name) => started.get(name) ?? null,
    states: () => Object.keys(options.config.consumers).map((name) => started.get(name)?.listener() ?? notStarted.get(name)!),
    leave: async () => void (await Promise.all([...started.values()].map((one) => one.leave()))),
    stop: () => {
      for (const one of started.values()) one.stop();
    },
  };
}

/**
 * Start one consumer by its config key, or say why not. Returns null when it is configured but switched off, or its
 * credential is not there, which are normal states and not warnings.
 */
export async function startConsumer(options: ConsumerOptions): Promise<StartedConsumer | null> {
  const name = options.name ?? "googlong";
  const settings = options.config.consumers[name];
  if (!settings) return null;
  if (!settings.enabled) {
    options.logger.info(`the ${name} consumer is configured but not enabled`);
    return null;
  }
  // Card v1: seats are googlong's alone, whatever a caller passes.
  const seats = name === "googlong" ? options.seats : undefined;
  const routes = options.routes ?? settings.routes ?? (name === "abcd" ? ["video", "health"] : undefined);
  const engineList = options.engines ?? settings.engines;
  const profileList = options.profiles ?? settings.profiles;
  const allowed = queueAllows(routes, engineList, profileList);
  const listener: ListenerState = { name, state: "starting", since: new Date().toISOString() };
  const moveTo = (state: ListenerState["state"], error?: string) => {
    if (listener.state === state && listener.error === error) return;
    listener.state = state;
    listener.since = new Date().toISOString();
    if (error === undefined) delete listener.error;
    else listener.error = error;
  };

  await loadEngines();

  // The credential is checked where it is opened, not before. A test supplying
  // its own store reads no key, and refusing to start over a key nobody is
  // going to open would mean the tested path is not the real one.
  let store = options.store;
  if (!store) {
    // The same treatment as .env, and for the same reason: this throws if the
    // file is group- or world-readable, or if it lives inside the repo.
    const state = await assertCredentialFileSafe(settings.credentials);
    if (state === "missing") {
      options.logger.warn(
        { file: settings.credentials, consumer: name },
        `the ${name} consumer is enabled but its credential is not there; not starting it`,
      );
      return null;
    }
    store = new FirestoreRequests({
      name,
      projectId: settings.project_id,
      ...(settings.database ? { database: settings.database } : {}),
      // Card YM1: the credential file's JSON failure is said by the name the config gave it, never by the characters V8 quotes around the error.
      credential: parseJsonSafely(
        await readFile(parseSecretRef(settings.credentials).kind === "file"
          ? (parseSecretRef(settings.credentials) as { path: string }).path
          : "", "utf8"),
        settings.credentials,
      ) as Record<string, unknown>,
      collection: settings.collection,
      logger: options.logger,
      onListening: () => moveTo("listening"),
      onError: (error) => {
        moveTo("retrying", error.message);
        // Card AB1g: what the listener said of a waiting continuation can no longer be relied on; a held loan falls back to its `heldUntil`.
        if (name === "googlong") options.iaBorrow?.listenerDown?.();
        // consumer.started is already in the log by now, so without this the
        // dashboard shows a healthy consumer that answers nothing.
        options.registry.record({
          level: "error",
          type: "consumer.listener_failed",
          msg: `${name}: the request listener failed and is retrying: ${error.message}`,
        });
      },
    });
  } else {
    // A store passed in (a test) has no snapshot to wait for: it is listening once watched.
    moveTo("listening");
  }

  // Requests this daemon submitted itself, waiting to see their own answer.
  const waiting = new Map<string, (result: { envelope: Envelope; tookMs: number }) => void>();

  const { seats: _given, homeJob: _homeJob, ...shared } = options;
  // Card H1: googlong's alone, and only where its `routes` list names it.
  const homeJobRoute = name === "googlong" && routes?.includes("home_job") ? options.homeJob : undefined;
  const handlerOptions: ConsumerOptions = { ...shared, name, store, ...(routes ? { routes } : {}), ...(engineList ? { engines: engineList } : {}), ...(profileList ? { profiles: profileList } : {}), ...(seats ? { seats } : {}), ...(homeJobRoute ? { homeJob: homeJobRoute } : {}) };
  const worker = new GooglongWorker({
    store,
    underWay: (label) => options.registry.underWay(label),
    logger: options.logger,
    worker: workerId(),
    // Card t1: the queue's name on its arrival line.
    name,
    // Card v1: one set for every queue, so one navigation a profile holds across them.
    ...(options.busy ? { busy: options.busy } : {}),
    // Card R1: with `holds.enabled`, a request is taken only where the route is published and every identity it may use is held here.
    ...(options.registry.holds
      ? {
          claimable: makeClaimGate({
            holds: options.registry.holds,
            registry: options.registry,
            publishes: (document) => allowed(document) && (document.route === "video" ? options.video !== undefined && name === "abcd" : true) && (document.route === "seat" || document.route === "seat_catalog" ? seats !== undefined : true) && (name === "abcd" ? document.route === "video" || document.route === "health" : true) && (document.route === "home_job" ? homeJobRoute !== undefined : true) && (document.route === "ia_borrow" ? name === "googlong" && routes?.includes("ia_borrow") === true : true) && (document.route === "ia_save" ? name === "googlong" && routes?.includes("ia_save") === true : true),
          }).bind(null),
        }
      : {}),
    // Card AB1g: a pending `ia_borrow` document reaching the listener tells the runner, so that a held loan is kept for a continuation that is waiting (the
    // route names it only where the queue's `routes` does; the claim itself is unchanged).
    ...(name === "googlong" && routes?.includes("ia_borrow") && options.iaBorrow?.arrived ? { onArrived: (document: RequestDocument) => void (document.route === "ia_borrow" && options.iaBorrow?.arrived?.(document)) } : {}),
    // The store passed in, so a seat can mark its own document `running` (contract §5.12).
    handle: makeHandler(handlerOptions),
    /**
     * A recipe may need longer than the route's default. Only the engine routes
     * name a recipe, so everything else falls through to ROUTE_BUDGET_MS.
     */
    /**
     * Which profile this document will open a page in, or nothing when it will
     * not open one. `health` touches no browser; a cache hit is a lookup. Both
     * answer immediately however busy the profiles are, which is the whole
     * point of asking here rather than in the worker: the cache lives on this
     * side of the seam.
     */
    needsProfile: (document) => {
      // Card v1: a route the queue may not send is refused without a profile, so it never holds one.
      if (!allowed(document)) return undefined;
      if (!["search", "videos", "engine", "tapesearch/episode"].includes(document.route)) {
        return undefined;
      }
      if (options.registry.store.cachedResponse(cacheKey(document.route, document.body))) {
        return undefined;
      }
      if (document.route === "tapesearch/episode") return "tapesearch";

      const id =
        document.route === "engine"
          ? String(document.body["engine"] ?? "")
          : document.route === "videos"
            ? "google_videos"
            : "google";
      return engineFor(id)?.profile;
    },

    budgetFor: (document) => budgetForDocument(document, seats !== undefined, Date.now(), options.video !== undefined, homeJobRoute !== undefined, name === "googlong" && routes?.includes("ia_save") === true, name === "googlong" && routes?.includes("ia_borrow") === true),
    // Card CL1: ids and routes only.
    onLost: (what, request) =>
      options.registry.record({
        level: "warn",
        type: what === "closed" ? "consumer.node_lost_written" : "consumer.lease_lost",
        msg: what === "closed" ? `${name}: ${request.route} ${request.id.slice(0, 80)} was answered node_lost: the machine that took it has said nothing for over ${(CLAIM_LEASE_MS + CLAIM_LOST_AFTER_MS) / 1000} s` : `${name}: ${request.route} ${request.id.slice(0, 80)} was closed by another machine while it ran here; the work was stopped and its answer was not written`,
      }),
    onFinished: (document, envelope, tookMs, claimedLagMs) => {
      waiting.get(document.id)?.({ envelope, tookMs });
      const ok = "ok" in envelope && envelope.ok;
      const status = ok ? "ok" : (envelope as { error: { code: string } }).error.code;
      const engine = engineIdOf(document);
      const profile = !allowed(document) ? null : engine ? (engineFor(engine)?.profile ?? null) : document.route === "tapesearch/episode" ? "tapesearch" : null;
      // Card v1: who asked is the queue, beside route, request id, status, latency and profile, in the log line and
      // the event row. No field of the document says it, and none is read.
      options.logger.info({ consumer: name, route: document.route, request: document.id, status, tookMs, profile, ...(claimedLagMs != null ? { claimedLagMs } : {}) }, "consumer request answered");
      options.registry.record({
        level: ok ? "info" : "warn",
        type: "consumer.answered",
        ...(profile ? { profile } : {}),
        // The id is here so an answer can be told from the one the daemon's own
        // smoke check writes: those start with "smoke_", a consumer's do not.
        // Card t1: and how long after its write the claim came, where the document said when it was written.
        msg: `${name} ${describeRequest(document)}: ${status} in ${tookMs}ms${claimedLagMs != null ? `, claimed ${claimedLagMs}ms after it was written` : ""}`,
      });
    },
  });
  // Card R1i: a request this node left is offered again as soon as a hold becomes usable here (the worker also sweeps every 30 s).
  const stopOffering = options.registry.holds?.onUsable(() => void worker.reoffer());
  worker.start();

  options.registry.record({
    level: "info",
    type: "consumer.started",
    msg: `${name}: listening on ${settings.collection} in ${settings.project_id}${settings.database ? ` (database ${settings.database})` : ""}${routes ? `, routes ${routes.join(", ")}` : ""}${engineList ? `, engines ${engineList.join(", ")}` : ""}${profileList ? `, profiles ${profileList.join(", ")}` : ""}, worker ${workerId()}`,
  });

  const probe = store.probeDefault?.bind(store);
  return {
    name,
    async scope(): Promise<ScopeResult | null> {
      if (!settings.database || !probe) return null;
      const defaultRead = await probe();
      const pass = defaultRead.result === "refused";
      if (pass) {
        options.registry.noteConsumerScope(name, null);
        options.registry.record({ level: "info", type: "consumer.scope_checked", msg: `${name}: its key was refused a read in its project's (default) database; it reaches ${settings.database} only` });
      } else if (defaultRead.result === "readable") {
        // Said loudly: the mini can read that project's own data. Only whether a document was there; nothing of it.
        const detail = `a document get in (default) was ${defaultRead.found ? "answered with a document" : "answered not found, so the key may read there"}`;
        options.registry.noteConsumerScope(name, detail);
        options.registry.record({ level: "error", type: "consumer.scope_open", msg: `${name}: its key could read its project's (default) database, not only ${settings.database}: ${detail}` });
        options.logger.error({ consumer: name, database: settings.database }, "a queue's key could read its project's (default) database");
      } else {
        options.registry.record({ level: "warn", type: "consumer.scope_checked", msg: `${name}: the scope check was inconclusive (code ${defaultRead.code}); neither refused nor read` });
      }
      return { name, database: settings.database, defaultRead, pass };
    },
    listener: () => ({ ...listener }),
    leave: () => worker.leave(),
    stop: () => {
      stopOffering?.();
      worker.stop();
    },

    run: (route, body, purpose) =>
      worker.runLocally({
        // Not a Firestore document and never written back as one; the id says
        // so, the way the smoke check's does.
        id: `local_${randomUUID()}`,
        route,
        body,
        deadlineMs: 0,
        expireMs: 0,
        local: true,
        ...(purpose ? { purpose } : {}),
      } as never),

    async smoke(timeoutMs = SMOKE_TIMEOUT_MS): Promise<SmokeResult> {
      const id = `smoke_${randomUUID()}`;
      const answer = new Promise<{ envelope: Envelope; tookMs: number }>((resolve, reject) => {
        waiting.set(id, resolve);
        const timer = setTimeout(
          () =>
            // Any computer on the queue may take a `health` request, and only this one's own answer is seen here.
            void Promise.resolve(store.isPending?.(id) ?? null)
              .catch(() => null)
              .then((pending) =>
                reject(
                  new Error(
                    pending === false
                      ? `no answer here in ${timeoutMs / 1000}s, but the request was taken: another computer on this queue may have answered it (its events name ${id})`
                      : `no answer in ${timeoutMs / 1000}s; the listener is not seeing its own writes`,
                  ),
                ),
              ),
          timeoutMs,
        );
        if (typeof timer === "object" && "unref" in timer) timer.unref?.();
      });

      const startedAt = Date.now();
      try {
        await store.submit({
          id,
          route: "health",
          body: {},
          // Generous: this measures the transport, and a deadline tighter than
          // the round trip would report timeout for a listener that works.
          deadlineMs: timeoutMs,
          expireMs: 24 * 3_600_000,
        });
        const { envelope, tookMs } = await answer;
        return {
          request_id: id,
          route: "health",
          round_trip_ms: Date.now() - startedAt,
          work_ms: tookMs,
          response: envelope,
        };
      } finally {
        // Left in the collection either way: the daemon never deletes, and the
        // TTL policy on expireAt does the removing.
        waiting.delete(id);
      }
    },
  };
}
