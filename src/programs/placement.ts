/**
 * Placement for the program surfaces (front door card F2) and the web seats (card F3); contract proposals/inference-front-door.md
 * section 12.3. One class serves both channels: what differs (the request a candidate becomes, how an ending is read, the
 * answer's shape) is a `PlacementKind`, and the program surfaces' is the default. A request that
 * carries `candidates` is placed here: the candidates are taken in the order given, each passed over for one fixed reason or
 * placed, and the first not passed over runs the turn. A turn that ends before an answer for want of allowance, a login, or a
 * crash moves on to the next candidate within the request's deadline; any other ending is the answer. Nothing here picks a
 * model, an effort or a level: the list is bloomwinnow's, and only health and headroom are looked at.
 *
 * What it keeps is ids and names: the group (a bloomwinnow turn id), the vendor and plan placed, the site and the reason a
 * candidate was passed over. Never text.
 */
import type { EventLevel } from "../api/status.ts";
import { randomUUID } from "node:crypto";
import { conflictIn, groupKey, GroupsUnreachable, type GroupSnapshot, type SharedGroups } from "./groups.ts";
import { hermesAdapter } from "./hermes.ts";
import { opencodeAdapter } from "./opencode.ts";
import { DEFAULT_DEADLINE_MS } from "./turn.ts";
import { IMAGE_MIMES, isMediaFile, type Candidate, type PassedOver, type PassReason, type PlacementInfo, type ProgramRequest, type Surface, type TurnResult } from "./types.ts";
import { vendorOf } from "./vendors.ts";
import { IMAGE_MIMES as SEAT_IMAGE_MIMES } from "../seats/catalog.ts";
import { kindOf } from "../seats/files.ts";

/** How long a placement in a group holds its vendor and plan, ms. */
export const GROUP_KEPT_MS = 24 * 3_600_000;

/** The program surfaces whose plan has one vendor, so a candidate on its default model takes that vendor (manager's ruling 2026-12-13). */
const SINGLE_VENDOR_SURFACES: Readonly<Record<string, string>> = { codex: "openai", "claude-code": "anthropic", "chatgpt.com": "openai", "gemini.google.com": "google", "claude.ai": "anthropic" };

/** The surfaces whose program needs a model named (a turn naming none is refused), read from their adapters. */
const REQUIRES_MODEL: ReadonlySet<string> = new Set([opencodeAdapter, hermesAdapter].filter((a) => a.requiresModel).map((a) => a.surface));

/** What a surface's heartbeat says now, as placement reads it (a looser shape than the heartbeat's own, which only grows). */
export interface SurfaceState {
  driver: { ok: boolean; why?: string; until?: string };
  allowance: { out: boolean; until?: string; windows?: readonly { usedPct: number; resetsAt?: string }[]; /** Card HC1: offered, and a turn reads its plan credit first. */ readsFirst?: true };
}

/** The part of the store placement writes to. */
export interface PlacementStore {
  placementConflict(group: string, requestId: string, vendor: string | null, plan: string, since: Date): boolean;
  placeInGroup(row: { group: string; requestId: string; vendor: string | null; plan: string }, at?: Date): void;
  releasePlacement(group: string, requestId: string, at?: Date): void;
  notePlacement(requestId: string, note: { group: string | null; passedOver: readonly PassedOver[] }): void;
}

const typeOf = (mime: string): string => mime.toLowerCase().split(";")[0]!.trim();

/** What a surface or mode takes in as files, as the catalogs publish it (contract §12.2, §14.4); `chats` is the web channel's. */
export interface TakesLike {
  kinds: readonly string[];
  count: number;
  mimes?: readonly string[];
  chats?: readonly string[];
}

/**
 * Card S1 (contract §14.4), bloomwinnow's own rule so both sides agree by construction: every file's kind is among `takes.kinds`, an
 * image's type among `takes.mimes` (all three image types where it names none), a binary file's too wherever that list names any type besides
 * pictures (card FP1, contract §31; the web seats' lists name pictures alone, so theirs narrows only those), there are at most
 * `takes.count` files, and where `takes` lists chats the request's chat (temporary unless it says ordinary) is among them. A model
 * known to take no image (`blind`) takes no request with an image. Nothing published (`takes` null) takes no file.
 */
export function takesFiles(takes: TakesLike | null | undefined, files: readonly { mime: string; kind?: string }[], chat: string | undefined, blind: boolean): boolean {
  if (files.length === 0) return true;
  if (!takes) return false;
  if (files.length > takes.count) return false;
  if (takes.chats && !takes.chats.includes(chat === "ordinary" ? "ordinary" : "temporary")) return false;
  const mimes: readonly string[] = takes.mimes ?? SEAT_IMAGE_MIMES;
  for (const f of files) {
    const kind = f.kind ?? kindOf(f.mime);
    if (!takes.kinds.includes(kind)) return false;
    if (kind === "image" && (blind || !mimes.includes(typeOf(f.mime)))) return false;
    if (kind === "binary" && mimes.some((mime) => kindOf(mime) !== "image") && !mimes.includes(typeOf(f.mime))) return false;
  }
  return true;
}

/** Card FP1: a file a program's `takes` decides on: an image, a pdf, or a file of no kind we know (`binary`). Text goes to any program, and audio and video have rules of their own. */
function isHeldFile(f: { mime: string; kind?: string; name?: string }): boolean {
  if (isImageFile(f)) return true;
  const kind = f.kind ?? kindOf(f.mime);
  return kind === "pdf" || (kind === "binary" && !isMediaFile(f));
}

/** An image file by its claim: its type is an image type the program carries (`IMAGE_MIMES`) or its kind says image. */
function isImageFile(f: { mime: string; kind?: string }): boolean {
  return f.kind === "image" || (IMAGE_MIMES as readonly string[]).includes(typeOf(f.mime));
}

/** What placement needs of a request on either channel. */
export interface Placeable {
  /** The request's id; absent or null where a seat request carries none (the group's rows then keep ""). */
  requestId?: string | null;
  group?: string;
  candidates?: Candidate[];
  deadlineMs?: number;
  cancelled?: () => boolean;
  /** Card S1: the request's files, by type (and kind where the claim has one); a candidate that cannot take them all is passed over (`files`). */
  files?: readonly { mime: string; kind?: string; name?: string }[];
  /** Card S1: the web channel's chat for the request (temporary unless it says ordinary). */
  chat?: string;
}

/** What placement needs of a turn's result. */
export interface Placed {
  ok: boolean;
}

export interface Over {
  reason: PassReason;
  until?: string;
}

/** What differs between the channels. */
export interface PlacementKind<Req extends Placeable, Res extends Placed> {
  /** The request for one candidate: the list dropped, the site, model and effort the candidate's (and its level, where it names one), the one deadline. */
  single(request: Req, candidate: Candidate, deadline: number): Req;
  /** The reason a result is passed over rather than answered, or null: the endings that come before an answer. */
  classify(result: Res, request: Req): Over | null;
  /** The result with where it was placed. */
  attach(result: Res, info: PlacementInfo): Res;
  /** The result when every candidate was passed over. */
  exhausted(info: { passedOver: PassedOver[]; allowance: boolean; until?: string; detail: string }): Res;
  /** A result that is set aside for the next candidate (a program's work folder is cleaned). */
  discard(result: Res): void;
  /** The candidate's `model` is a catalog label (the web seats), so a label the vendor table does not know takes the site's own maker. */
  modelIsLabel?: true;
  /** The events said when a request is placed, and when none could be (their types are documented in docs/api.md). */
  events: { placed: { level: EventLevel; type: string }; unplaced: { level: EventLevel; type: string } };
}

export interface PlacementDeps<Req extends Placeable = ProgramRequest, Res extends Placed = TurnResult> {
  /** Whether the surface is on now. */
  on: (site: string) => boolean;
  /** Its heartbeat state, or null where it has none. */
  state: (site: string) => SurfaceState | null;
  /** Its catalog now, for the model and effort a candidate asks for; null where it has none. Absent, `held` decides. */
  catalog?: (site: string) => { models: readonly { id: string; efforts?: readonly string[]; images?: boolean }[]; efforts: readonly string[]; takes?: TakesLike } | null;
  /** Card S1: whether the candidate can take the request's files, where the surface decides it itself (the web seats' own reading of `takes`); replaces the catalog's `takes` and `images`. */
  filesHeld?: (candidate: Candidate, request: Req) => boolean;
  /** Whether the surface's catalog holds the candidate's model and effort now (the web seats' own resolution); replaces `catalog`'s check. */
  held?: (candidate: Candidate, request: Req) => boolean;
  /** Called once before each look at the candidates (the web seats read whether the owner's Chrome is running). */
  prepare?: () => Promise<void>;
  /** At its `parallel` now (or the pool's total): a turn would wait. */
  busy: (site: string) => boolean;
  /** The model config names as the surface's default (opencode), for a candidate that names none. */
  defaultModel?: (site: string) => string | undefined;
  /** One turn, on the candidate's surface. */
  turn: (request: Req) => Promise<Res>;
  store: PlacementStore;
  /**
   * Card G2: the group rows on bloomwinnow's Firestore, or null (off: `holds.groups_shared` false). Asked at each request, so the config's
   * word is read live. Where it answers, a grouped request's rows are read once at its start, every candidate is checked on that snapshot,
   * and the pick is claimed atomically; the local table stays as the record and is never what decides.
   */
  groups?: () => SharedGroups | null;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
}

/** The program surfaces' reading of a request and its endings. */
export const PROGRAM_KIND: PlacementKind<ProgramRequest, TurnResult> = {
  single(request, c, deadline) {
    const { candidates: _list, ...rest } = request;
    return { ...rest, surface: c.site, deadlineMs: deadline, ...(c.model !== undefined ? { model: c.model } : {}), ...(c.effort !== undefined ? { effort: c.effort } : {}), ...(c.permission !== undefined ? { permission: c.permission } : {}) } as ProgramRequest;
  },
  classify: (result) => overReason(result),
  attach: (result, info) => ({ ...result, placement: info }),
  exhausted: ({ passedOver, allowance, until, detail }) =>
    allowance
      ? { ok: false, error: "unavailable", kind: "allowance", detail, ...(until ? { until } : {}), trace: [], by: null, placement: { passedOver } }
      : { ok: false, error: "unavailable", kind: "unavailable", detail, trace: [], by: null, placement: { passedOver } },
  discard: (result) => {
    if (result.ok) result.cleanup();
  },
  events: { placed: { level: "info", type: "program.placed" }, unplaced: { level: "warn", type: "program.unplaced" } },
};

/** The reason a turn's ending is passed over rather than answered, or null: the endings that come before an answer. */
export function overReason(result: TurnResult): Over | null {
  if (result.ok) return null;
  if (result.error === "auth_required") return { reason: "signed_out" };
  if (result.error === "unavailable") {
    if (result.kind === "allowance") return { reason: "allowance", ...(result.until ? { until: result.until } : {}) };
    if (result.kind === "crash") return { reason: "crash" };
    if ((result.kind as string) === "challenge") return { reason: "challenge" };
  }
  return null;
}

export const earliest = (times: readonly (string | undefined)[]): string | undefined => {
  const stated = times.filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t)));
  return stated.length ? stated.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : undefined;
};

export class Placement<Req extends Placeable = ProgramRequest, Res extends Placed = TurnResult> {
  readonly #deps: PlacementDeps<Req, Res>;
  readonly #kind: PlacementKind<Req, Res>;
  /** Events said at most once a minute each (the shared group's trouble comes with every grouped request while it lasts). */
  readonly #said = new Map<string, number>();

  constructor(deps: PlacementDeps<Req, Res>, kind?: PlacementKind<Req, Res>) {
    this.#deps = deps;
    this.#kind = kind ?? (PROGRAM_KIND as unknown as PlacementKind<Req, Res>);
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /**
   * Why a candidate is passed over now, in the contract's order (level, files, driver, allowance, group, busy), or null: it can run.
   * `group_provider` is looked at here and claimed by the caller at once, with nothing awaited between: one process, one thread.
   */
  /**
   * The vendor a candidate takes in its group. A named model gives its own (null where the table does not know it, so the group
   * counts it by plan). A candidate naming none (`"default"`) runs the surface's own default: the configured default model's
   * vendor where config names one (opencode), else the plan's vendor for the two single-vendor program plans (codex is openai,
   * claude-code is anthropic), else null, which counts by plan alone.
   */
  #vendor(c: Candidate): string | null {
    if (c.model !== undefined) return vendorOf(c.model) ?? (this.#kind.modelIsLabel ? (SINGLE_VENDOR_SURFACES[c.site] ?? null) : null);
    const configured = this.#deps.defaultModel?.(c.site);
    return (configured !== undefined ? vendorOf(configured) : null) ?? SINGLE_VENDOR_SURFACES[c.site] ?? null;
  }

  /** A warn said once a minute per type. */
  #sayOnce(event: { level: "warn"; type: string; msg: string }): void {
    const at = this.#now();
    if (at - (this.#said.get(event.type) ?? -Infinity) < 60_000) return;
    this.#said.set(event.type, at);
    this.#deps.record(event);
  }

  /** The answer when the group's rows cannot be used: nothing is placed, no candidate tried, no local fallback. */
  #unreachable(request: Req, error: unknown): Res {
    const why = error instanceof GroupsUnreachable ? error.message : "the shared group store failed";
    this.#sayOnce({ level: "warn", type: "program.group_unreachable", msg: `group ${request.group}: ${why}; nothing was placed (the group is never decided from this node's rows alone)` });
    return this.#kind.exhausted({ passedOver: [], allowance: false, detail: `the group's placements could not be checked on the shared store (${why}); nothing was placed` });
  }

  #reason(c: Candidate, request: Req, grp: { snap: GroupSnapshot; base: string } | null = null): Over | null {
    const d = this.#deps;
    if (!d.on(c.site)) return { reason: "missing" };
    const catalog = d.catalog?.(c.site) ?? null;
    if (d.catalog && !catalog) return { reason: "missing" };
    // level_unheld: its model, and its effort within that model's own, are in the surface's catalog now.
    if (d.held) {
      if (!d.held(c, request)) return { reason: "level_unheld" };
    } else if (catalog && c.model !== undefined) {
      const held = catalog.models.find((m) => m.id === c.model);
      if (!held) return { reason: "level_unheld" };
      if (c.effort !== undefined && held.efforts && !held.efforts.includes(c.effort)) return { reason: "level_unheld" };
    } else if (catalog) {
      if (c.effort !== undefined && !catalog.efforts.includes(c.effort)) return { reason: "level_unheld" };
      // A surface that needs a model named runs a candidate with none only on its configured default, and with no effort named (the runner's own rule).
      if (REQUIRES_MODEL.has(c.site) && !(c.effort === undefined && d.defaultModel?.(c.site) !== undefined)) return { reason: "level_unheld" };
    }
    // files (card S1, contract §14.4): its `takes` and its model's `images`, against the request's files.
    if (request.files?.length) {
      const model = c.model ?? d.defaultModel?.(c.site);
      // Card S1b (manager's ruling): its runner has always accepted text of any type, so on the program edge only the files its `takes` decides on are held to
      // it: the images, and since card FP1 the documents (pdf, and any binary file). The web edge (`filesHeld`) keeps the full rule.
      const held = d.filesHeld ? d.filesHeld(c, request) : takesFiles(catalog?.takes, request.files.filter((f) => isHeldFile(f)), request.chat, model !== undefined && catalog?.models.find((m) => m.id === model)?.images === false);
      if (!held) return { reason: "files" };
    }
    const state = d.state(c.site);
    if (state && !state.driver.ok) {
      const why = state.driver.why;
      if (why === "allowance") return { reason: "allowance", ...(state.driver.until ? { until: state.driver.until } : {}) };
      if (why === "asleep" || why === "challenge" || why === "signed_out" || why === "crash" || why === "missing") return { reason: why };
      return { reason: "crash" };
    }
    if (state) {
      // Card HC1: a surface that reads its credit first (hermes on an old figure) is chosen by a request that names it alone, never by a fallback
      // order or a list with others in it: placement would make readings nobody asked for.
      if (state.allowance.readsFirst === true && request.candidates?.some((other) => other.site !== c.site)) return { reason: "allowance" };
      if (state.allowance.out) return { reason: "allowance", ...(state.allowance.until ? { until: state.allowance.until } : {}) };
      const full = (state.allowance.windows ?? []).find((w) => w.usedPct >= 100 && (w.resetsAt === undefined || Date.parse(w.resetsAt) > this.#now()));
      if (full) return { reason: "allowance", ...(full.resetsAt ? { until: full.resetsAt } : {}) };
    }
    if (request.group !== undefined) {
      const conflict = grp ? conflictIn(grp.snap.rows, grp.base, this.#vendor(c), c.sub, this.#now() - GROUP_KEPT_MS) : d.store.placementConflict(request.group, request.requestId ?? "", this.#vendor(c), c.sub, new Date(this.#now() - GROUP_KEPT_MS));
      if (conflict) return { reason: "group_provider" };
    }
    if (d.busy(c.site)) return { reason: "busy" };
    return null;
  }

  /** Place the request on its first candidate not passed over, falling over after a turn that ended before an answer. */
  async place(request: Req): Promise<Res> {
    const candidates = request.candidates ?? [];
    const d = this.#deps;
    const deadline = request.deadlineMs ?? this.#now() + DEFAULT_DEADLINE_MS;
    const over: (Over | null)[] = candidates.map(() => null);
    const busyAt: boolean[] = candidates.map(() => false);
    let placed = -1;
    let answer: Res | null = null;
    // Card G2: the group's rows on the shared store, read once for this request; null where the group is the local table's.
    const shared = request.group !== undefined ? (d.groups?.() ?? null) : null;
    let grp: { snap: GroupSnapshot; base: string } | null = null;
    let myKey: string | null = null;
    if (shared) {
      try {
        grp = { snap: await shared.read(request.group!), base: groupKey(request.requestId || `seat-${randomUUID().slice(0, 8)}`) };
      } catch (error) {
        return this.#unreachable(request, error);
      }
    }
    // Where this request's place in the group is given up: the local row, and the shared row, best-effort (a failed release leaves it to age out by `placedAt`).
    const give = async (): Promise<void> => {
      d.store.releasePlacement(request.group!, request.requestId ?? "", new Date(this.#now()));
      if (shared && grp && myKey !== null) {
        const key = myKey;
        myKey = null;
        try {
          grp.snap = await shared.release(request.group!, grp.snap, key);
        } catch (error) {
          this.#sayOnce({ level: "warn", type: "program.group_release_failed", msg: `group ${request.group}: a placement's row could not be released on the shared store (${error instanceof GroupsUnreachable ? error.message : "failed"}); it ages out by its placement time` });
        }
      }
    };

    while (answer === null && this.#now() < deadline) {
      await d.prepare?.();
      let pick = -1;
      let wait = -1;
      busyAt.fill(false);
      for (let i = 0; i < candidates.length; i++) {
        if (over[i]) continue;
        const why = this.#reason(candidates[i]!, request, grp);
        if (why === null) {
          pick = i;
          break;
        }
        if (why.reason === "busy") {
          busyAt[i] = true;
          if (wait < 0) wait = i;
        } else over[i] = why;
      }
      // Everything passed over, and some only for busy: wait on the first busy one, as a single request waits for its slot.
      if (pick < 0) pick = wait;
      if (pick < 0) break;
      busyAt[pick] = false;
      const c = candidates[pick]!;
      placed = pick;
      const vendor = this.#vendor(c);
      if (request.group !== undefined) {
        if (shared && grp) {
          let got;
          try {
            got = await shared.claim(request.group, grp.snap, { base: grp.base, vendor, plan: c.sub });
          } catch (error) {
            return this.#unreachable(request, error);
          }
          grp.snap = got.snapshot;
          // Another node's row got ahead of this one: this candidate is passed over for the group, the next tried on the rows as they now stand.
          if (!got.ok) {
            over[pick] = { reason: "group_provider" };
            placed = -1;
            continue;
          }
          myKey = got.key;
        }
        d.store.placeInGroup({ group: request.group, requestId: request.requestId ?? "", vendor, plan: c.sub }, new Date(this.#now()));
      }
      const single = this.#kind.single(request, c, deadline);
      let result: Res;
      try {
        result = await d.turn(single);
      } catch (error) {
        if (request.group !== undefined) await give();
        throw error;
      }
      const moved = request.cancelled?.() ? null : this.#kind.classify(result, single);
      if (moved === null) {
        answer = result;
        break;
      }
      // Nothing was answered: this candidate is passed over with the reason, its place in the group given up, the next tried.
      if (request.group !== undefined) await give();
      over[pick] = moved;
      placed = -1;
      this.#kind.discard(result);
    }

    const passedOver: PassedOver[] = [];
    candidates.forEach((c, i) => {
      const why = over[i];
      if (why) passedOver.push({ site: c.site, reason: why.reason });
      else if (busyAt[i] && i < placed) passedOver.push({ site: c.site, reason: "busy" });
    });
    const group = request.group ?? null;
    if (answer !== null) {
      const info: PlacementInfo = { surface: candidates[placed]!.site, passedOver };
      d.store.notePlacement(request.requestId ?? "", { group, passedOver });
      d.record({ ...this.#kind.events.placed, msg: `${group === null ? "a request" : `group ${group}`}: placed on ${info.surface}${passedOver.length ? `; passed over ${passedOver.map((p) => `${p.site} (${p.reason})`).join(", ")}` : ""}` });
      return this.#kind.attach(answer, info);
    }
    // Every candidate was passed over (or the deadline came first): unavailable, allowance when every reason was allowance.
    const reasons = over.filter((o): o is Over => o !== null);
    const allAllowance = passedOver.length > 0 && passedOver.every((p) => p.reason === "allowance");
    const until = allAllowance ? earliest(reasons.map((r) => r.until)) : undefined;
    const words = passedOver.length ? passedOver.map((p) => `${p.site} (${p.reason})`).join(", ") : "none could be tried before the deadline";
    d.store.notePlacement(request.requestId ?? "", { group, passedOver });
    d.record({ ...this.#kind.events.unplaced, msg: `${group === null ? "a request" : `group ${group}`}: every candidate was passed over: ${words}` });
    return this.#kind.exhausted({ passedOver, allowance: allAllowance, ...(until ? { until } : {}), detail: `every candidate was passed over: ${words}` });
  }
}

/**
 * How many turns each surface has in hand now, waiting or running, counted at the one door every turn goes through, so a
 * candidate on a surface at its `parallel` is seen `busy` without reaching into the pool.
 */
export class SurfaceLoad {
  readonly #held = new Map<string, number>();

  async track<T>(surface: Surface, run: () => Promise<T>): Promise<T> {
    this.#held.set(surface, (this.#held.get(surface) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const n = (this.#held.get(surface) ?? 1) - 1;
      if (n <= 0) this.#held.delete(surface);
      else this.#held.set(surface, n);
    }
  }

  held(surface: string): number {
    return this.#held.get(surface) ?? 0;
  }

  /** At the surface's own limit, or the pool's total across surfaces. */
  busy(surface: string, perSurface: number, total: number): boolean {
    return this.held(surface) >= perSurface || [...this.#held.values()].reduce((a, b) => a + b, 0) >= total;
  }
}
