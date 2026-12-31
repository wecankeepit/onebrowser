/**
 * Placement for the web seats (front door card F3; contract proposals/inference-front-door.md section 12). The three sites share one
 * driver (Claude in Chrome in the owner's own Chrome) and one runner, which takes a single turn at a time, so `parallel` is 1 and `busy`
 * is the runner's own: the same answer for every site. This file is the web edge of the one `Placement` class (src/programs/placement.ts):
 * what a candidate's request is, how a turn's ending is read, what each site's heartbeat says, and what is kept when a site refuses.
 *
 * What it keeps is names and times: the site, the kind of hold and when it ends. Never text, never a page.
 */
import { OTHER_ACCOUNT } from "./chrome-accounts.ts";
import type { EventLevel } from "../api/status.ts";
import { Placement, takesFiles, type Over, type PlacementDeps, type PlacementKind, type PlacementStore, type SurfaceState } from "../programs/placement.ts";
import type { HeartbeatWindow } from "../programs/windows.ts";
import type { Candidate, PlacementInfo } from "../programs/types.ts";
import type { LevelTable, OpenRouterRow, SeatSite } from "./catalog.ts";
import { SEAT_SITES, takesOf } from "./catalog.ts";
import { drivable } from "./read.ts";
import { resolve } from "./resolve.ts";
import { PAGE_MODES, NAMES_ITS_MODEL, PAGE_SITES } from "./page-turn.ts";
import { SITE_DRIVERS } from "./sites.ts";
import type { SeatAnswer, SeatTurnRequest } from "./turn.ts";
import type { StoredSeatCatalog } from "../store/index.ts";
import type { SharedGroups } from "../programs/groups.ts";

/** A seat answer with where it was placed (the bridge writes `surface` and `passedOver` from it). */
export type PlacedSeatAnswer = SeatAnswer & { placement?: PlacementInfo };

/** How long a site's sign-in or usage limit holds it passed over when no reset is stated; then a normal turn may try it again. */
export const SITE_HOLD_MS = 3_600_000;

type HoldKind = "signed_out" | "allowance" | "challenge";

/** The runner's failure kinds that are a crash for placement: the runner or its page tools broke, nothing was answered (manager's ruling, F3 Q2). */
const CRASH_FAILED_KINDS: ReadonlySet<string> = new Set(["runner", "snippet", "steps", "cli_exit", "page_read", "dialog", "pasteboard"]);

/** The reason a seat turn's ending is passed over rather than answered, or null. */
export function seatOverReason(answer: PlacedSeatAnswer, request: SeatTurnRequest): Over | null {
  if (answer.ok) return null;
  // An acting request that may have been sent is never sent twice: its ending is the answer (Q3).
  if (answer.sent === true && request.acting === true) return null;
  const kind = answer.kind ?? null;
  switch (answer.error) {
    case "auth_required":
      return { reason: "signed_out" };
    case "challenge":
      return { reason: "challenge" };
    // The site's own usage limit; our budget, googlong's ceiling and a busy runner are answers (Q4).
    case "rate_limited":
      return kind === "site" ? { reason: "allowance" } : null;
    case "unavailable":
      if (kind === "driver") return /signed out/.test(answer.detail) ? { reason: "signed_out" } : { reason: "allowance" };
      return kind === "not_drivable" ? { reason: "crash" } : null;
    // Card S1 (contract §14.4): a site that refused a file while it was loaded, before the input was sent, has seen nothing; the next
    // candidate may take it. Our own fetch of the file (`fetch`, `hash`) is the same for every candidate: an answer.
    case "file_refused":
      return answer.sent !== true && kind !== "fetch" && kind !== "hash" ? { reason: "files" } : null;
    case "failed":
      return kind !== null && CRASH_FAILED_KINDS.has(kind) ? { reason: "crash" } : null;
    default:
      return null;
  }
}

/** The web seats' reading of a request and its endings. */
export const SEAT_KIND: PlacementKind<SeatTurnRequest, PlacedSeatAnswer> = {
  single(request, c: Candidate, deadline) {
    const { candidates: _list, model: _m, level: _l, modelLabel: _ml, effort: _e, ...rest } = request;
    return { ...rest, site: c.site, deadlineMs: deadline, ...(c.model !== undefined ? { modelLabel: c.model } : {}), ...(c.effort !== undefined ? { effort: c.effort } : {}) };
  },
  // A web candidate's `model` is the catalog's model LABEL (contract §12.3), never an OpenRouter id.
  modelIsLabel: true,
  classify: (result, request) => seatOverReason(result, request),
  attach: (result, info) => ({ ...result, placement: info }),
  exhausted({ passedOver, allowance, until, detail }) {
    return { ok: false, turnId: null, error: "unavailable", kind: allowance ? "allowance" : "unavailable", detail, message: detail, sent: false, trace: [], ...(until ? { until } : {}), placement: { passedOver } };
  },
  discard: () => undefined,
  events: { placed: { level: "info", type: "seat.placed" }, unplaced: { level: "warn", type: "seat.unplaced" } },
};

/** What the web edge needs of the runner, the store, the Chrome watcher and the plan readings. */
export interface FrontDoorDeps {
  store: PlacementStore & {
    seatCatalog(site: SeatSite): StoredSeatCatalog | null;
    seatSiteHolds(now?: Date): { site: string; kind: HoldKind; heldAt: string; until: string | null }[];
  };
  runner: { driverState(): { ok: true } | { ok: false; why: "signed_out" | "allowance"; until?: string }; busy: boolean; waiting: number };
  /** The bmoretgif make holds the browser too. */
  makeRunning: () => boolean;
  /** The owner's Chrome running now (the watcher); the web seats cannot run while it is not. */
  chromeRunning: () => Promise<boolean>;
  /** A site's allowance windows still ahead of their reset, from the plan-allowance readings. */
  windows: (site: SeatSite, now: number) => HeartbeatWindow[];
  /** The OpenRouter table and the level table the runner resolves a request against. */
  table: () => readonly OpenRouterRow[];
  levels: () => LevelTable;
  turn: (request: SeatTurnRequest) => Promise<SeatAnswer>;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  /** Card G2: the group rows on the shared store, or null while `holds.groups_shared` is off. */
  groups?: () => SharedGroups | null;
  now?: () => number;
}

const isSite = (site: string): site is SeatSite => (SEAT_SITES as readonly string[]).includes(site);

/** The shape of a site's heartbeat state: the one placement reads, and the one the heartbeat writes. */
export interface WebSiteState extends SurfaceState {
  driver: { ok: boolean; why?: "asleep" | "challenge" | "signed_out" | "allowance" | "crash" | "missing"; until?: string };
  allowance: { out: boolean; until?: string; windows?: HeartbeatWindow[] };
}

/**
 * A web site's driver and allowance as the heartbeat says them (contract §12.1), in the order that decides them:
 *   no stored catalog                      missing    (never read)
 *   the owner's Chrome not running      asleep
 *   the driver (Claude in Chrome) refused  signed_out / allowance, with its until (one driver for all three sites)
 *   the site showed a check                challenge  (held until the owner's own look)
 *   the site asked to sign in              signed_out (held to its reset, else an hour)
 *   the catalog is not drivable            crash      (its controls were not found at the last reading)
 * and, beside a driver that is ok, `allowance`: the site's own usage limit held, or a plan window read.
 */
export function webSiteState(deps: Pick<FrontDoorDeps, "store" | "runner" | "windows">, site: SeatSite, running: boolean, now: number): WebSiteState {
  const windows = deps.windows(site, now);
  const withWindows = (out: boolean, until?: string) => ({ out, ...(until ? { until } : {}), ...(windows.length ? { windows } : {}) });
  const stored = deps.store.seatCatalog(site);
  if (!stored) return { driver: { ok: false, why: "missing" }, allowance: withWindows(false) };
  if (!running) return { driver: { ok: false, why: "asleep" }, allowance: withWindows(false) };
  const driver = deps.runner.driverState();
  if (!driver.ok) return driver.why === "allowance" ? { driver: { ok: false, why: "allowance", ...(driver.until ? { until: driver.until } : {}) }, allowance: withWindows(true, driver.until) } : { driver: { ok: false, why: "signed_out" }, allowance: withWindows(false) };
  const holds = deps.store.seatSiteHolds(new Date(now)).filter((h) => h.site === site);
  if (holds.some((h) => h.kind === "challenge")) return { driver: { ok: false, why: "challenge" }, allowance: withWindows(false) };
  const signedOut = holds.find((h) => h.kind === "signed_out");
  if (signedOut) return { driver: { ok: false, why: "signed_out", ...(signedOut.until ? { until: signedOut.until } : {}) }, allowance: withWindows(false) };
  if (!drivable(stored)) return { driver: { ok: false, why: "crash" }, allowance: withWindows(false) };
  const limit = holds.find((h) => h.kind === "allowance");
  return { driver: { ok: true }, allowance: withWindows(limit !== undefined, limit?.until ?? undefined) };
}

/** The heartbeat's `surfaces` entries for the three web sites, keyed by the full site string (contract §12.1, as the manager ruled). */
export function webHeartbeat(deps: Pick<FrontDoorDeps, "store" | "runner" | "windows"> & { elsewhere?: (site: SeatSite) => boolean }, running: boolean, now: number): Record<string, WebSiteState> {
  // Card P1c (contract §14.2, bloomwinnow's answer of 23 December): a site whose seat another node holds has no block here. A word of ours for it
  // ("elsewhere") could hide the holder's own "used up"; what says "not here" is the site's line in `seats` with `drivable: false`, which is always listed.
  return Object.fromEntries(SEAT_SITES.filter((site) => !deps.elsewhere?.(site)).map((site) => [site, webSiteState(deps, site, running, now)]));
}

/** What the page driver takes on a site, and whether it can now (contract proposals/gemini-by-code.md §2). */
export interface CodeState {
  ok: boolean;
  modes: string[];
  maxChars: number;
  /** It takes a request that names a model the page's button already shows; false where that button names none. */
  named: boolean;
  /** Contract chrome-accounts §2: what the code can take there is worked beside Claude's driver on other sites. */
  lane?: true;
}

/**
 * The heartbeat's `code`: each site the page driver knows, listed also where it is switched off. `ok` is the runner's own word, and false besides where no
 * request is looked for: the owner's Chrome closed, or seat requests not taken here.
 */
export function codeHeartbeat(runner: { codeOk(site: SeatSite): boolean; laneOk?(site: SeatSite): boolean }, looks: boolean): Record<string, CodeState> {
  return Object.fromEntries(PAGE_SITES.map((site) => [site, { ok: looks && runner.codeOk(site), modes: [...PAGE_MODES], maxChars: SITE_DRIVERS[site].pasteLimit, named: NAMES_ITS_MODEL[site], ...(looks && runner.laneOk?.(site) ? { lane: true as const } : {}) }]));
}

/** The runner's own lane, shared by the three sites: a turn, a waiting request or a make holds it. */
export const laneBusy = (deps: Pick<FrontDoorDeps, "runner" | "makeRunning">): boolean => deps.runner.busy || deps.runner.waiting > 0 || deps.makeRunning();

/** The Placement for web requests: `place(request)` where the request carries `candidates`. */
export function webPlacement(deps: FrontDoorDeps): Placement<SeatTurnRequest, PlacedSeatAnswer> {
  let running = true;
  const clock = () => (deps.now ?? Date.now)();
  const placementDeps: PlacementDeps<SeatTurnRequest, PlacedSeatAnswer> = {
    // A site with no stored catalog is `missing`, said by its state; every site named is "on" for the seats.
    on: (site) => isSite(site),
    prepare: async () => {
      running = await deps.chromeRunning().catch(() => false);
    },
    state: (site) => (isSite(site) ? webSiteState(deps, site, running, clock()) : null),
    // Card S1 (contract §14.4): the mode's published `takes` against the request's files and its chat.
    filesHeld: (c, request) => isSite(c.site) && takesFiles(takesOf(c.site, request.mode), request.files ?? [], request.chat, false),
    held: (c, request) => {
      if (!isSite(c.site)) return false;
      const stored = deps.store.seatCatalog(c.site);
      if (!stored) return true; // `missing` is the state's to say
      return resolve({ site: c.site, mode: request.mode, ...(c.model !== undefined ? { modelLabel: c.model } : {}), ...(c.effort !== undefined ? { effort: c.effort } : {}) }, stored.catalog, deps.table(), deps.levels(), undefined, request.chat === "ordinary" ? "ordinary" : "temporary").ok;
    },
    busy: () => laneBusy(deps),
    turn: (request) => deps.turn(request),
    store: deps.store,
    ...(deps.groups ? { groups: deps.groups } : {}),
    record: deps.record,
    ...(deps.now ? { now: deps.now } : {}),
  };
  return new Placement(placementDeps, SEAT_KIND);
}

/** What a seat turn's ending leaves behind for placement (card F3): a site's sign-in, usage limit or check, held; a good turn frees the first two. */
export function noteSeatEnding(
  store: { holdSeatSite(site: string, kind: HoldKind, until: Date | null, at?: Date): void; clearSeatSiteHold(site: string, kind: HoldKind, at?: Date): boolean },
  record: (event: { level: EventLevel; type: string; msg: string }) => void,
  request: Pick<SeatTurnRequest, "site">,
  answer: SeatAnswer,
  at: Date = new Date(),
): void {
  if (!isSite(request.site)) return;
  const site = request.site;
  if (answer.ok) {
    // A timed hold ends when the site answers; a challenge ends only with the owner's own look.
    store.clearSeatSiteHold(site, "signed_out", at);
    store.clearSeatSiteHold(site, "allowance", at);
    return;
  }
  const kind = answer.kind ?? null;
  const hold: { kind: HoldKind; words: string } | null =
    answer.error === "auth_required" ? { kind: "signed_out", words: answer.detail.includes(OTHER_ACCOUNT) ? `is signed in to ${OTHER_ACCOUNT}` : "asked to sign in" } : answer.error === "challenge" ? { kind: "challenge", words: "showed a check" } : answer.error === "rate_limited" && kind === "site" ? { kind: "allowance", words: "showed its usage limit" } : null;
  if (!hold) return;
  store.holdSeatSite(site, hold.kind, hold.kind === "challenge" ? null : new Date(at.getTime() + SITE_HOLD_MS), at);
  record({ level: "warn", type: "seat.held", msg: `${site} ${hold.words}; placement passes it over${hold.kind === "challenge" ? " until the owner has looked" : " for the next hour"}` });
}
