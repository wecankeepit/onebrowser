import { decodeFailing, FAILING_KEY, type FailingDoc } from "../failing/carried.ts";

/** §11.5: identity matches this. */
export const IDENTITY = /^[a-z0-9-]{1,32}$/;
/** A hold is taken or renewed as the request's time plus this. */
export const HOLD_MS = 115_000;
/** The rule's ceiling: `holdUntil` is at most the request's time plus this (120 s is allowed, 121 s refused). */
export const MAX_AHEAD_MS = 120_000;
/** The holder renews after this much since its last write; with the 5 s tick that is at most 45 s between writes, 70 s inside the 115 s hold. */
export const RENEW_AFTER_MS = 40_000;
/** A change to the counts is written early only when the next renewal is more than this away, and no more often than this; at once on a challenge or a pause. */
export const STATE_EVERY_MS = 15_000;
/** A node takes a hold only this long after its `holdUntil`, and stops using one this long before it: the two clocks need not agree. */
export const CLOCK_MARGIN_MS = 2_000;
/** After a takeover a node waits out the identity's largest minimum gap and this much more at most (§11.5; `usableAfterTakeover` makes it exact). */
export const TAKEOVER_EXTRA_MS = 30_000;
/**
 * Card R1h: a document whose `holdUntil` is at most this much past the server's time of its write was written by a release (at now, or now + 30 s for a
 * restart); a hold taken or renewed is written 115 s ahead.
 */
export const RELEASED_WITHIN_MS = 45_000;
/** Card R1h: an identity not used for this long when its holder released it may be used by the next one at once. */
export const IDLE_MS = 600_000;
export const LONG_IDLE_MS = 3_600_000;
const LONG_USE: ReadonlySet<string> = new Set(["abcd-video", "iarchive"]);

/** One counted key (`profile`, `domain:<registrable>`, `engine:<id>`, `route:<name>`): navigations in the last hour, and today's number. */
export interface CountEntry {
  /** Epoch ms of each navigation in the last hour. */
  hour: number[];
  /** Navigations since `dayStart`. */
  day: number;
  /** Epoch ms of the local midnight the day count is from, on the writer's clock. */
  dayStart: number;
}

/** An open stop. `until: null` means "until the owner looks". The inner fields beyond §11.5's three let the next holder rebuild the wall's row. */
export interface Pause {
  until: number | null;
  reason: string;
  ladderStep: number;
  kind?: string;
  /** The wall's origin and path, never its query. */
  origin?: string;
  /**
   * Card AW1 (contract §14): the node that met the wall itself, the one whose word clears it. Set by every writer from its row (`copied_from`, or its own
   * name for a wall it met); a node never takes in a pause whose `metOn` is itself. Absent: an older build's pause, which nothing closes.
   */
  metOn?: string;
  detectedAt?: number;
  probedAt?: number | null;
  lookedAt?: number | null;
  /**
   * Card ON1 (contract multi-node §11.6e), epoch ms, both optional: since when a notice of this wall to the owner's phone has been owed (held back by quiet hours, or its send failed),
   * and when it was sent (a notice that stands for several walls counts for each). Neither: nothing is owed, for whatever reason, and a taker sends nothing. A build that does not know them
   * passes over them and drops them when it writes the document.
   */
  owedSince?: number;
  toldAt?: number;
}

export interface BreakerDoc {
  trippedAt: number | null;
  /** Where the breaker closes by itself, kept so a takeover need not know the cooldown. */
  openUntil?: number | null;
  interstitials: number[];
  /** Card ON1 (§11.6e): the same two as a pause has, for the notice that a profile rests. */
  owedSince?: number;
  toldAt?: number;
}

/** Card P3: a library pass's last successful run, kept under the `counts` key `refresh` (contract §14.1): epoch ms, never an `hour` list. */
export interface RefreshState {
  ranAt: number;
  nextDue: number;
  expiresAt: number | null;
  /**
   * Card LS2 (contract §14.1): one recent article address the pass was checked with, or would be, for a node with no front-page read of its own. Public: https,
   * the site's own host, no query, fragment, port or credentials, at most `ARTICLE_URL_MAX` characters; `at` is when it was seen, epoch ms, at most
   * `ARTICLE_MAX_AGE_MS` old when used. An older build ignores the field.
   */
  article?: { url: string; at: number };
  /** Card LC4 (contract §14.1): the stop that began a renewal held for the owner, epoch ms. `ranAt` and `nextDue` stay the last good run's meanwhile. */
  heldSince?: number;
  heldClearedAt?: number;
  /**
   * Card WR3 (contract §14.1): a redeem control was pressed at this time (written before the press) and nothing since has said whether it took, epoch ms. Told only while it
   * is later than `ranAt`. While it stands a due run first signs in afresh and reads once. An older build ignores the field.
   */
  redeemPressedAt?: number;
  /** Card JS1 (contract §14.1): the notice that this pass (the one ending at `expiresAt`) cannot be renewed was sent, epoch ms. An older build ignores it. */
  toldAt?: number;
}

export const ARTICLE_URL_MAX = 300;
export const ARTICLE_MAX_AGE_MS = 7 * 24 * 3_600_000;

/**
 * The article of a refresh state as it may be carried: the address if it is a public https address with a host of the usual shape (a dotted name, no
 * address literal), no query, fragment, port or credentials, and no longer than `ARTICLE_URL_MAX`; `at` a time. Null otherwise. The host is the site's own:
 * a reader that knows the site checks it (`sameSite`).
 */
export function carriedArticle(raw: unknown): { url: string; at: number } | null {
  if (!isObject(raw)) return null;
  const url = raw["url"];
  const seen = at(raw["at"]);
  if (typeof url !== "string" || url.length === 0 || url.length > ARTICLE_URL_MAX || seen === null || seen <= 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname;
  if (parsed.protocol !== "https:" || parsed.port !== "" || parsed.username !== "" || parsed.password !== "") return null;
  if (url.includes("?") || url.includes("#") || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) || /^[0-9.]+$/.test(host)) return null;
  return { url: parsed.href, at: seen };
}

/** The `counts` key of `RefreshState`. A reader that does not know it reads an empty count, which adopts nothing. */
export const REFRESH_KEY = "refresh";

/**
 * Card P1d (contract multi-node §14.2a): a long run still open, as a web seat's hold carries it, under the `counts` key `runs` (an object of its own).
 * Times are epoch ms. `address` is the conversation's address, private to the owner's account: it is in this document and in the store, nowhere else.
 */
export interface SeatRunDoc {
  id: string;
  mode: string;
  caller: string;
  requestId: string | null;
  startedAt: number;
  nextCheckAt: number;
  checks: number;
  state: "running" | "timeout";
  gateLen: number;
  gateFnv: number;
  inputChars: number;
  inputFnv: number;
  by: Record<string, unknown> | null;
  address: string | null;
  /** Written before the start control was pressed, the outcome not known. An older build reads the run without it, as one that runs, and starts no second one either. */
  starting?: true;
}

/** Card P1d: what a node that dies leaves wrong in the owner's account, under the `counts` key `owed`: the put-backs the next holder makes. */
export interface OwedDoc {
  restore?: { found: string; mode: string | null; since: number };
  product?: { found: string; since: number };
  switches?: { switch: string; markedAt: number }[];
}

/** The `counts` keys of `SeatRunDoc` lists and `OwedDoc`. A reader that does not know them reads nothing from them. */
export const RUNS_KEY = "runs";
export const OWED_KEY = "owed";
/** Card P1d (the manager's ruling 2): at most this many runs a site are carried, the oldest left out first. */
export const RUNS_MAX = 20;

/**
 * Card WL1 (contract multi-node §11.6b): a wall closed on this node that another node met first, or a seat's hold closed here, under the `counts` key
 * `cleared` as `{cleared: [...]}`. A reader that does not know the key reads an empty count, which adopts nothing; a document without it closes nothing.
 */
export interface ClearedDoc {
  metOn: string;
  wall: string;
  detectedAt: number;
  at: number;
  how: "probe" | "look";
  by: string;
}
export const CLEARED_KEY = "cleared";

/**
 * Card DT1 (contract multi-node §14.2c): a client's share of the day's seat turns, under the `counts` key `turns_by`, as an object of its own (never an `hour` list):
 * `{ turns_by: { googlong: [ts, …] } }`, the start times (epoch ms) of today's turns at that site that a request of that client caused. Each time is also in `route:seat`. A
 * reader that does not know the key skips it.
 */
export const TURNS_BY_KEY = "turns_by";
const TURNS_BY_CLIENTS_MAX = 8;
const TURNS_BY_TIMES_MAX = 1000;
export const CLEARED_MAX = 200;
export const CLEARED_KEEP_MS = 14 * 24 * 3_600_000;

export interface HoldState {
  counts: Record<string, CountEntry>;
  /** Card WL1: written into `counts` under `cleared`. Absent: this holder does not say (an older build, or nothing was cleared). */
  cleared?: ClearedDoc[];
  /** Card QF1: when this identity's watched things were last good, and what was said of them; into `counts` under `failing`. Absent: an older build, or nothing kept. */
  failing?: FailingDoc[];
  /** Written into `counts` under `refresh`; kept apart here so a count entry stays a count. */
  refresh?: RefreshState;
  /** Card DT1: written into `counts` under `turns_by`; a web seat's only. Absent: this holder does not say (an older build, or no client's turn today). */
  turnsBy?: Record<string, number[]>;
  /** Card P1d: written into `counts` under `runs` as `{runs: [...]}`, and under `owed`; a web seat's only. Absent: this holder does not say (an older build). */
  runs?: SeatRunDoc[];
  owed?: OwedDoc;
  pauses: Record<string, Pause>;
  breaker: BreakerDoc;
}

export interface HoldDocument extends HoldState {
  holder: string;
  /** Epoch ms. */
  holdUntil: number;
  updatedAt: number | null;
  /** Card R1h: some of the counts were missing or could not be read, so they do not say when the identity was last used. */
  countsUnread?: boolean;
}

export const EMPTY_STATE = (): HoldState => ({ counts: {}, pauses: {}, breaker: { trippedAt: null, interstitials: [] } });

/** The fields of a write: the whole document, or the ones in `only`. `updatedAt` is never sent: the write sets it to the server's time. */
export function encodeHold(doc: { holder: string; holdUntil: number } & Partial<HoldState>, only?: readonly string[]): Record<string, unknown> {
  const all: Record<string, unknown> = {
    holder: doc.holder,
    holdUntil: new Date(doc.holdUntil),
    ...(doc.counts
      ? { counts: { ...doc.counts, ...(doc.refresh ? { [REFRESH_KEY]: refreshOut(doc.refresh) } : {}), ...(doc.runs ? { [RUNS_KEY]: { runs: doc.runs } } : {}), ...(doc.cleared && doc.cleared.length > 0 ? { [CLEARED_KEY]: { cleared: doc.cleared.slice(0, CLEARED_MAX) } } : {}), ...(doc.owed ? { [OWED_KEY]: doc.owed } : {}), ...(doc.turnsBy && Object.keys(doc.turnsBy).length > 0 ? { [TURNS_BY_KEY]: { ...doc.turnsBy, hour: [], day: 0 } } : {}), ...(doc.failing && doc.failing.length > 0 ? { [FAILING_KEY]: { hour: [], day: 0, failing: doc.failing } } : {}) } }
      : {}),
    ...(doc.pauses ? { pauses: doc.pauses } : {}),
    ...(doc.breaker ? { breaker: doc.breaker } : {}),
  };
  if (!only) return all;
  return Object.fromEntries(Object.entries(all).filter(([key]) => only.includes(key)));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((n): n is number => typeof n === "number" && Number.isFinite(n)) : [];
}

function at(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function decodeRuns(value: unknown): SeatRunDoc[] {
  const out: SeatRunDoc[] = [];
  if (!Array.isArray(value)) return out;
  for (const raw of value) {
    if (!isObject(raw)) continue;
    const started = at(raw["startedAt"]);
    const next = at(raw["nextCheckAt"]);
    const state = raw["state"];
    if (typeof raw["id"] !== "string" || typeof raw["mode"] !== "string" || typeof raw["caller"] !== "string" || started === null || next === null || (state !== "running" && state !== "timeout")) continue;
    const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    out.push({
      id: raw["id"],
      mode: raw["mode"],
      caller: raw["caller"],
      requestId: typeof raw["requestId"] === "string" ? raw["requestId"] : null,
      startedAt: started,
      nextCheckAt: next,
      checks: num(raw["checks"]),
      state,
      gateLen: num(raw["gateLen"]),
      gateFnv: num(raw["gateFnv"]),
      inputChars: num(raw["inputChars"]),
      inputFnv: num(raw["inputFnv"]),
      by: isObject(raw["by"]) ? raw["by"] : null,
      address: typeof raw["address"] === "string" ? raw["address"] : null,
      ...(raw["starting"] === true ? { starting: true as const } : {}),
    });
  }
  return out;
}

/** Card DT1: a client's name (lower case, short) and its times; a name or a time that is not one is left out, at most so many of each. */
function decodeTurnsBy(raw: Record<string, unknown>): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [client, list] of Object.entries(raw).slice(0, TURNS_BY_CLIENTS_MAX)) {
    // `hour` and `day` are the entry's own fields (written so that an older build reads the counts), never a client's name.
    if (client === "hour" || client === "day" || !/^[a-z0-9_-]{1,32}$/.test(client)) continue;
    const times = numbers(list).filter((t) => t > 0).slice(0, TURNS_BY_TIMES_MAX);
    if (times.length > 0) out[client] = times;
  }
  return out;
}

function decodeCleared(value: unknown): ClearedDoc[] {
  const out: ClearedDoc[] = [];
  if (!Array.isArray(value)) return out;
  for (const raw of value.slice(0, CLEARED_MAX)) {
    if (!isObject(raw)) continue;
    const detected = at(raw["detectedAt"]);
    const when = at(raw["at"]);
    if (typeof raw["wall"] !== "string" || typeof raw["by"] !== "string" || detected === null || when === null || (raw["how"] !== "probe" && raw["how"] !== "look")) continue;
    out.push({ metOn: typeof raw["metOn"] === "string" ? raw["metOn"] : "", wall: raw["wall"], detectedAt: detected, at: when, how: raw["how"], by: raw["by"] });
  }
  return out;
}

function decodeOwed(raw: Record<string, unknown>): OwedDoc {
  const owed: OwedDoc = {};
  const restore = raw["restore"];
  if (isObject(restore) && typeof restore["found"] === "string") owed.restore = { found: restore["found"], mode: typeof restore["mode"] === "string" ? restore["mode"] : null, since: at(restore["since"]) ?? 0 };
  const product = raw["product"];
  if (isObject(product) && typeof product["found"] === "string") owed.product = { found: product["found"], since: at(product["since"]) ?? 0 };
  if (Array.isArray(raw["switches"])) {
    const switches = raw["switches"].filter(isObject).filter((s) => typeof s["switch"] === "string").map((s) => ({ switch: s["switch"] as string, markedAt: at(s["markedAt"]) ?? 0 }));
    if (switches.length > 0) owed.switches = switches;
  }
  return owed;
}

/** A refresh state as written: its article only if it may be carried. */
function refreshOut(refresh: RefreshState): Record<string, unknown> {
  const { article, ...rest } = refresh;
  const kept = carriedArticle(article);
  return { ...rest, ...(kept ? { article: kept } : {}) };
}

/** A document as read, tolerant of a field somebody edited by hand: what cannot be read is left out, and a document with no holder reads as none. */
export function decodeHold(data: Record<string, unknown>): HoldDocument | null {
  const holder = data["holder"];
  const until = at(data["holdUntil"]);
  if (typeof holder !== "string" || until === null) return null;
  const counts: Record<string, CountEntry> = {};
  let refresh: RefreshState | null = null;
  let countsUnread = !isObject(data["counts"]);
  let runs: SeatRunDoc[] | null = null;
  let owed: OwedDoc | null = null;
  let cleared: ClearedDoc[] | null = null;
  let turnsBy: Record<string, number[]> | null = null;
  let failing: FailingDoc[] = [];
  if (isObject(data["counts"])) {
    for (const [key, raw] of Object.entries(data["counts"])) {
      if (!isObject(raw)) {
        countsUnread = true;
        continue;
      }
      if (key === RUNS_KEY) {
        runs = decodeRuns(raw["runs"]);
        continue;
      }
      if (key === OWED_KEY) {
        owed = decodeOwed(raw);
        continue;
      }
      if (key === CLEARED_KEY) {
        cleared = decodeCleared(raw["cleared"]);
        continue;
      }
      if (key === TURNS_BY_KEY) {
        turnsBy = decodeTurnsBy(raw);
        continue;
      }
      // Card QF1: written with an empty `hour`, or a build that doesn't know the key would take every count for unread.
      if (key === FAILING_KEY) {
        failing = decodeFailing(raw["failing"]);
        continue;
      }
      if (key === REFRESH_KEY) {
        const ranAt = at(raw["ranAt"]);
        const nextDue = at(raw["nextDue"]);
        if (ranAt !== null && nextDue !== null) {
          const article = carriedArticle(raw["article"]);
          const heldSince = at(raw["heldSince"]) ?? (raw["heldSince"] === undefined || raw["heldSince"] === null ? null : ranAt);
          const heldClearedAt = at(raw["heldClearedAt"]);
          const toldAt = at(raw["toldAt"]);
          const redeemPressedAt = at(raw["redeemPressedAt"]);
          refresh = {
            ranAt, nextDue, expiresAt: at(raw["expiresAt"]), ...(article ? { article } : {}),
            ...(heldSince !== null ? { heldSince } : {}), ...(heldClearedAt !== null ? { heldClearedAt } : {}),
            ...(toldAt !== null && toldAt > 0 ? { toldAt } : {}),
            ...(redeemPressedAt !== null && redeemPressedAt > ranAt ? { redeemPressedAt } : {}),
          };
        }
        continue;
      }
      const dayStart = at(raw["dayStart"]);
      if (!Array.isArray(raw["hour"]) || numbers(raw["hour"]).length !== raw["hour"].length) countsUnread = true;
      counts[key] = { hour: numbers(raw["hour"]), day: typeof raw["day"] === "number" ? raw["day"] : 0, dayStart: dayStart ?? 0 };
    }
  }
  const pauses: Record<string, Pause> = {};
  if (isObject(data["pauses"])) {
    for (const [key, raw] of Object.entries(data["pauses"])) {
      if (!isObject(raw)) continue;
      pauses[key] = {
        until: raw["until"] === null || raw["until"] === undefined ? null : at(raw["until"]),
        reason: typeof raw["reason"] === "string" ? raw["reason"] : "",
        ladderStep: typeof raw["ladderStep"] === "number" ? raw["ladderStep"] : 0,
        ...(typeof raw["kind"] === "string" ? { kind: raw["kind"] } : {}),
        ...(typeof raw["origin"] === "string" ? { origin: raw["origin"] } : {}),
        ...(typeof raw["metOn"] === "string" && raw["metOn"] !== "" ? { metOn: raw["metOn"] } : {}),
        ...(at(raw["detectedAt"]) !== null ? { detectedAt: at(raw["detectedAt"])! } : {}),
        ...(raw["probedAt"] !== undefined ? { probedAt: at(raw["probedAt"]) } : {}),
        ...(raw["lookedAt"] !== undefined ? { lookedAt: at(raw["lookedAt"]) } : {}),
        ...(at(raw["owedSince"]) !== null ? { owedSince: at(raw["owedSince"])! } : {}),
        ...(at(raw["toldAt"]) !== null ? { toldAt: at(raw["toldAt"])! } : {}),
      };
    }
  }
  const breakerRaw = isObject(data["breaker"]) ? data["breaker"] : {};
  const breaker: BreakerDoc = {
    trippedAt: at(breakerRaw["trippedAt"]),
    ...(breakerRaw["openUntil"] !== undefined ? { openUntil: at(breakerRaw["openUntil"]) } : {}),
    interstitials: numbers(breakerRaw["interstitials"]),
    ...(at(breakerRaw["owedSince"]) !== null ? { owedSince: at(breakerRaw["owedSince"])! } : {}),
    ...(at(breakerRaw["toldAt"]) !== null ? { toldAt: at(breakerRaw["toldAt"])! } : {}),
  };
  return { holder, holdUntil: until, counts, ...(countsUnread ? { countsUnread } : {}), ...(refresh ? { refresh } : {}), ...(runs ? { runs } : {}), ...(owed ? { owed } : {}), ...(turnsBy && Object.keys(turnsBy).length > 0 ? { turnsBy } : {}), ...(cleared && cleared.length > 0 ? { cleared } : {}), ...(failing.length > 0 ? { failing } : {}), pauses, breaker, updatedAt: at(data["updatedAt"]) };
}

/**
 * Card R1h (contract §11.5, 23 December 2026): from when a node that took the hold over at `takenAt` may use the identity. Never later than the wait before
 * this card, the identity's whole gap and 30 s from the takeover, which stays the rule wherever something may still be going on at the other node:
 *   released by its holder, and its counts show no use in the last 10 minutes (an hour for a video or a lent book): at once (nobody has just used it, so there is nothing to wait out);
 *   released, and used within them: the whole wait (a page can still be open there: a hand-back does not wait for one);
 *   run out: the gap and 30 s from `holdUntil`, the last moment its holder can have used it, not from the takeover, which comes up to a read later.
 * A document whose counts could not be read keeps the whole wait, and so does a run-once job (its last holder's state is read first).
 */
export function usableAfterTakeover(identity: string, doc: HoldDocument, minGapMs: number, takenAt: number): number {
  const whole = minGapMs + TAKEOVER_EXTRA_MS;
  if (doc.countsUnread || identity.startsWith("job-")) return takenAt + whole;
  const released = doc.updatedAt !== null && doc.holdUntil - doc.updatedAt <= RELEASED_WITHIN_MS;
  if (!released) return Math.min(takenAt + whole, Math.max(takenAt, doc.holdUntil + whole));
  // The counts list the last hour's times, as of the write: an empty list says no use since an hour before it.
  let last = -Infinity;
  for (const entry of Object.values(doc.counts)) for (const time of entry.hour) last = Math.max(last, time);
  return takenAt - last >= Math.max(LONG_USE.has(identity) ? LONG_IDLE_MS : IDLE_MS, minGapMs + CLOCK_MARGIN_MS) ? takenAt : takenAt + whole;
}

/**
 * Whether an open pause (not yet elapsed) is in the document: what a standby's keep-alive looks at. `ownLogin` (card P3, a site profile): a `login`
 * wall belongs to the node whose session is signed out, so one written there is no pause of this node's.
 */
export function openPause(doc: Pick<HoldDocument, "pauses"> | null, now: number, ownLogin = false): string | null {
  if (!doc) return null;
  for (const [key, pause] of Object.entries(doc.pauses)) {
    if (ownLogin && pause.kind === "login") continue;
    if (pause.until === null || pause.until > now) return key;
  }
  return null;
}
