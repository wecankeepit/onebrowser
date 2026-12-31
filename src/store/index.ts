/**
 * The `store` component, plan sections 2 and 3.
 *
 * SQLite through `node:sqlite`, which is built into Node 24, so there is no
 * native build step. Counters and the event tail are queries rather than
 * in-memory bookkeeping, which is what makes them survive a daemon restart —
 * before this existed, every `_today` field on the dashboard reset whenever the
 * daemon was restarted.
 */
import type { QuietPress } from "../quiet/shared.ts";
import { backup, DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { EventLevel, EventRow, KeepaliveResult } from "../api/status.ts";

export type { KeepaliveResult };
import type { NavMemory, SourceNav } from "../bmoretgif/capture.ts";
import type { ArchiveIssue } from "../bmoretgif/archive.ts";
import { MIGRATIONS, type Migration } from "./schema.ts";
import { OWN_MIGRATIONS } from "./own.ts";
import { ImageCache, imageForToken } from "../feeds/images.ts";
import { FeedScheduler } from "../feeds/schedule.ts";
import { forClient, type FeedDeps } from "../feeds/store.ts";
import type { ResolvedConfig } from "../config/load.ts";
import type { RenewalHold } from "../recipes/renewal-hold.ts";
import type { CookieShape } from "../chrome/sleep.ts";
import type { Dropped, SeatCatalog, SeatSite } from "../seats/catalog.ts";
import { clientOfPrefix } from "../seats/turn-day.ts";

/** Card AB1d: one row of \`iarchive_loans\`. Times are epoch ms; there is no text in it. */
export interface IaLoanRow {
  id: number;
  item: string;
  request: string;
  state: string;
  createdAt: number;
  expiresAt: number;
  heldUntil: number;
  nextLeaf: number;
  wakes: number;
  lastWake: number;
  loud: boolean;
  endedAt: number;
}

export type ChallengeKind = "login" | "captcha" | "rate_limit" | "cf_challenge" | "unknown";
/** Section 9, plus `refresh` for a recipe run. */
/**
 * What the daemon was doing when it found the challenge. "rehearsal" is the
 * owner practising: a challenge raised deliberately so they can walk the
 * path — notification, live view, finish it, Done — before a real one arrives
 * at an inconvenient moment.
 */
/** `operator` is a sign-in the owner asked for, not a wall the daemon hit. */
export type DetectedDuring =
  | "session"
  | "keepalive"
  | "probe"
  | "refresh"
  | "rehearsal"
  | "operator"
  /**
   * The daemon was sent to look at a site deliberately, by the owner or by
   * whoever is working on their behalf — reconnaissance rather than work.
   *
   * A wall found this way is still recorded and still gates, because we did
   * learn that the site walls us. It does not ring the phone: the notification
   * rule asks whether a person *could* clear it, and the answer is yes, but
   * nobody wants this one cleared. The difference is who asked.
   */
  | "investigation"
  /**
   * A make's own read for bmoreTGIF (plan 29 October 2026): a listing, a
   * happening's own page, its tickets or its trailer, read once for an issue.
   * On `anon` such a wall is nobody's to clear — the daemon never solves one and
   * nobody signs in to the anonymous profile — so when the abandon sweep gives
   * up on it, the daemon acknowledges it too (as it does an investigation's).
   */
  | "assembly";
/** Card WL1: a recorded clearing of a wall met on another node (contract multi-node §11.6b). */
export interface WallClearing {
  identity: string;
  /** The node that met the wall first; empty for a seat's hold or stop. */
  metOn: string;
  /** The pause's key as the hold document lists it. */
  wall: string;
  /** Epoch ms: the wall's own `detected_at`. */
  detectedAt: number;
  /** Epoch ms: when it was cleared on `by`. */
  at: number;
  how: "probe" | "look";
  by: string;
}

export type Resolution = "human" | "auto" | "abandoned" | "handler";

/** The section 9 Challenge shape. */
/**
 * A column added after the rows were, so anything unrecognised is "we do not
 * know" rather than a value. Every row written before migration 013 has NULL
 * here and means exactly that.
 */
function linksFrom(value: string | null): "published" | "none" | null {
  return value === "published" || value === "none" ? value : null;
}

/** M20: one profile's last autonomous sign-in attempt; see migration 015. */
export interface SignInAttempt {
  profile: string;
  attempted_at: string;
  /** `attempted` means started and unknown, which blocks exactly as a failure does. `checked` (card RA1): it ended at a check (a challenge, a code, a captcha), which `.env` or the recipe changing never re-arms. */
  outcome: "attempted" | "failed" | "checked";
  detail: string | null;
  env_mtime_ms: number | null;
  /** The recipe module's hash at the attempt, or null for rows written before 022. */
  recipe_identity: string | null;
}

/** One attempt at one front-page source, M30; see migration 023. */
export interface FrontPageRun {
  id: number;
  source: string;
  day: string;
  started_at: string;
  finished_at: string | null;
  state: "running" | "ok" | "walled" | "failed" | "skipped";
  reason: string | null;
  woke: boolean;
  input_bytes: number | null;
  background_bytes: number | null;
  prompt_tokens: number | null;
  output_tokens: number | null;
  thinking_tokens: number | null;
  latency_ms: number | null;
  model: string | null;
  /** Splash headlines over twelve words, kept but counted; see validateOutput. */
  shape_bent: number | null;
  /** Stories the narrative wove in, over the stories `articles` kept; 0 to 1. */
  narrative_coverage: number | null;
}

/** What a finished attempt adds to its row. */
export type FrontPageRunEnd = Partial<Omit<FrontPageRun, "id" | "source" | "day" | "started_at" | "finished_at" | "state">> & {
  state: Exclude<FrontPageRun["state"], "running">;
  finished_at: string;
};

const FRONT_PAGE_COLUMNS =
  "id, source, day, started_at, finished_at, state, reason, woke, input_bytes, background_bytes, " +
  "prompt_tokens, output_tokens, thinking_tokens, latency_ms, model, shape_bent, narrative_coverage";

/** One assembly of a bmoreTGIF weekend, M40 (migration 030). */
export interface BmoretgifRun {
  id: number;
  friday: string;
  started: string;
  finished: string | null;
  /**
   * degraded (plans 65eb0a4, 769d35a): set aside, staged and never promoted (fewer sources covered, or paced).
   * draft (plan d4ec37c): read some of the sources; its issue is a draft (migration 036), ok once promoted.
   */
  state: "running" | "ok" | "failed" | "abandoned" | "degraded" | "draft";
  why: string;
  reason: string | null;
  doc_url: string | null;
  pdf_url: string | null;
  counts: Record<string, unknown> | null;
  /** Who started it (migration 038): "manager", "operator:page" or "operator:twin"; null on the runs before. */
  started_by: string | null;
}
const BMORETGIF_COLUMNS = "id, friday, started, finished, state, why, reason, doc_url, pdf_url, counts, started_by";

/** One publish of a weekend's issue (migration 037). */
export interface BmoretgifPublish {
  id: number;
  friday: string;
  at: string;
  doc_url: string;
  pdf_url: string;
  issue_hash: string | null;
  preview_n: number | null;
}

/** A run over some of a weekend's sources, kept as a draft beside the issue (migration 036). */
export interface BmoretgifDraft {
  run_id: number;
  friday: string;
  sources: string[];
  fresh: boolean;
  pictures: "now" | "later";
  made_at: string;
  promoted_at: string | null;
}
type DraftRow = Omit<BmoretgifDraft, "sources" | "fresh"> & { sources: string; fresh: number };
const draftOf = (row: DraftRow): BmoretgifDraft => ({ ...row, sources: JSON.parse(row.sources) as string[], fresh: row.fresh === 1 });

/** A venue's place, as the Census Geocoder answered, M40 v2 (migration 031). */
export interface BmoretgifPlace {
  id: number;
  /** Normalised, as asked; the key. */
  address: string;
  state: "placed" | "unplaced";
  matched_address: string | null;
  lat: number | null;
  lon: number | null;
  /** The county GEOID of the match; Baltimore City is 24510. */
  geoid: string | null;
  matched_at: string;
  /** Migration 033: census (an address) or places (a Google Places query, its address "places:<query>"). */
  source: "census" | "places";
  /** The Places hit's: its display name, address, id and Google Maps place link. */
  name: string | null;
  formatted_address: string | null;
  google_place_id: string | null;
  maps_url: string | null;
  /** Migration 043: the Places hit's own website (websiteUri); null for a Census row or a place Places gives none. */
  website: string | null;
}
const PLACE_COLUMNS = "id, address, state, matched_address, lat, lon, geoid, matched_at, source, name, formatted_address, google_place_id, maps_url, website";
type PlacesFields = "source" | "name" | "formatted_address" | "google_place_id" | "maps_url" | "website";

/** A day of the week as a standing happening's repeat rule names it. */
export type BmoretgifWeekday = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";
/** The reason written on a front page run left `running` by a daemon that stopped: its source was not read (card V5b reads it). */
export const DAEMON_STOPPED = "the daemon stopped during the run";

export const BMORETGIF_WEEKDAYS: readonly BmoretgifWeekday[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A standing happening's repeat rule, one per happening (migration 044, plans 3eaf3eb and 7c9cfcc). */
export interface BmoretgifRepeat {
  happening_id: number;
  /** irregular: "once or twice a month", shown while fresh and never matched by ordinal. */
  recurs: "weekly" | "monthly" | "every-other-month" | "irregular";
  /** The days it falls on, Mon..Sun order; "weekly Mon and Fri 7p" is ["Mon", "Fri"]. */
  weekdays: BmoretgifWeekday[];
  /** A monthly rule's week ("monthly first Fri 9p", "every other month last Sun noon"); null otherwise. */
  ordinal: "first" | "second" | "third" | "fourth" | "last" | null;
  /** HH:MM local, the rule's start; null when it states none. */
  time: string | null;
  /** YYYY-MM-DD, the rule's first and last dates as resolved at seeding ("Sep through Apr", "through Oct 28"); null for none. */
  since: string | null;
  through: string | null;
  /** The months it skips, three-letter names as a range or a list ("Jan-Mar", "Jan,Feb"); null for none. */
  except: string | null;
  /** The repeat line as written ("weekly Sun 7a (except Jan-Mar)"), for the owner. */
  words: string;
  /** The row's link as seeded, and whether it answered when last checked (null before the first check). */
  link: string | null;
  link_checked_at: string | null;
  link_alive: boolean | null;
  decided_by: string;
  updated_at: string;
}
type RepeatRow = Omit<BmoretgifRepeat, "weekdays" | "link_alive"> & { weekdays: string; link_alive: number | null };
const REPEAT_FIELDS = ["happening_id", "recurs", "weekdays", "ordinal", "time", "since", "through", "except", "words", "link", "link_checked_at", "link_alive", "decided_by", "updated_at"] as const;
/** Quoted: `except` is a keyword. */
const REPEAT_COLUMNS = REPEAT_FIELDS.map((field) => `"${field}"`).join(", ");
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const EXCEPT_MONTHS = new RegExp(`^${MONTH}(?:-${MONTH})?(?:,${MONTH}(?:-${MONTH})?)*$`);
const repeatOf = (row: RepeatRow): BmoretgifRepeat => ({
  ...row,
  weekdays: JSON.parse(row.weekdays) as BmoretgifWeekday[],
  link_alive: row.link_alive === null ? null : row.link_alive === 1,
});

/** A happening in bmoreTGIF's registry, M40 v2 (migration 032). */
export interface BmoretgifHappening {
  id: number;
  sponsor_host: string;
  title: string;
  /** Fridays, YYYY-MM-DD. */
  first_seen: string;
  last_seen: string;
  kind: "one-weekend" | "multi-weekend" | "exhibition" | "standing";
  primary_url: string | null;
  ticket_url: string | null;
  youtube_url: string | null;
  place_id: number | null;
  decided_by: string;
  notes: string | null;
}
const HAPPENING_COLUMNS = "id, sponsor_host, title, first_seen, last_seen, kind, primary_url, ticket_url, youtube_url, place_id, decided_by, notes";

/** One weekend's sighting of a happening. */
export interface BmoretgifListing {
  id: number;
  happening_id: number;
  friday: string;
  source: string;
  url: string | null;
  excerpt: string | null;
  start: string | null;
  end: string | null;
  evidence: string | null;
}
const LISTING_COLUMNS = 'id, happening_id, friday, source, url, excerpt, start, "end" AS "end", evidence';

/**
 * One happening of a run's canonical set, for replaceBmoretgifListingsOn: an
 * existing happening (`id`, patched with `row`) or a new one, and its listings
 * on that Friday.
 */
export interface BmoretgifRunHappening {
  id?: number;
  row: Omit<BmoretgifHappening, "id">;
  listings: Omit<BmoretgifListing, "id" | "happening_id">[];
}

/* The editable stage, migration 035 (plans 9e332f5 and 81890c9). */

export const BMORETGIF_EDIT_KINDS = ["image", "include", "exclude", "section", "duplicate", "prompt"] as const;
export type BmoretgifEditKind = (typeof BMORETGIF_EDIT_KINDS)[number];
/** The kinds that need the card's registry happening. */
export const BMORETGIF_EDIT_NEEDS_HAPPENING: readonly BmoretgifEditKind[] = ["section", "duplicate"];
/** A card key as issue.ts happeningIds makes it. */
export const BMORETGIF_CARD_KEY = /^[a-z0-9-]{1,64}$/;

/** One operator correction on one card; see migration 035. */
export interface BmoretgifEdit {
  id: number;
  happening_id: number | null;
  friday: string;
  card_key: string;
  kind: BmoretgifEditKind;
  /** The control's own fields: {candidate}, {section}, {duplicateOf}. */
  control: Record<string, unknown> | null;
  prompt: string | null;
  material_hash: string | null;
  /** The card's fields before and after: blurb, image, section, links, primary, excluded. */
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  at: string;
  superseded_by: number | null;
  retired_at: string | null;
}
export type BmoretgifEditInput = Pick<BmoretgifEdit, "happening_id" | "friday" | "card_key" | "kind" | "before" | "after"> &
  Partial<Pick<BmoretgifEdit, "control" | "prompt" | "material_hash">>;
const EDIT_COLUMNS = 'id, happening_id, friday, card_key, kind, control, prompt, material_hash, "before" AS "before", "after" AS "after", at, superseded_by, retired_at';

export const BMORETGIF_PREFERENCE_KEYS = ["sponsor_host", "curator", "venue", "happening"] as const;
export const BMORETGIF_PREFERENCE_RULES = ["never-primary", "exclude", "crop", "merge-with", "section"] as const;
/** A standing rule from an owner correction; see migration 035. */
export interface BmoretgifPreference {
  id: number;
  key_kind: (typeof BMORETGIF_PREFERENCE_KEYS)[number];
  /** A happening's is its id, as text. */
  key: string;
  rule: (typeof BMORETGIF_PREFERENCE_RULES)[number];
  value: unknown;
  edit_id: number;
  at: string;
  retired_at: string | null;
}
const PREFERENCE_COLUMNS = 'id, key_kind, "key" AS "key", rule, value, edit_id, at, retired_at';

export const BMORETGIF_NOTE_STAGES = ["description", "image", "inclusion", "sections"] as const;
export type BmoretgifNoteStage = (typeof BMORETGIF_NOTE_STAGES)[number];
/** A stage's guidance in words; see migration 035. */
export interface BmoretgifNote {
  id: number;
  stage: BmoretgifNoteStage;
  text: string;
  from_edits: number[];
  at: string;
  retired_at: string | null;
}
const NOTE_COLUMNS = "id, stage, text, from_edits, at, retired_at";

/* The rows as SQLite answers them: the JSON columns are text. */
type EditRow = Omit<BmoretgifEdit, "control" | "before" | "after"> & { control: string | null; before: string; after: string };
type PreferenceRow = Omit<BmoretgifPreference, "value"> & { value: string | null };
type NoteRow = Omit<BmoretgifNote, "from_edits"> & { from_edits: string };
const editOf = (row: EditRow): BmoretgifEdit => ({
  ...row,
  control: row.control === null ? null : (JSON.parse(row.control) as Record<string, unknown>),
  before: JSON.parse(row.before) as Record<string, unknown>,
  after: JSON.parse(row.after) as Record<string, unknown>,
});
const preferenceOf = (row: PreferenceRow): BmoretgifPreference => ({ ...row, value: row.value === null ? null : (JSON.parse(row.value) as unknown) });
const noteOf = (row: NoteRow): BmoretgifNote => ({ ...row, from_edits: JSON.parse(row.from_edits) as number[] });

/** One engine's last check; see engineHealth. */
export interface EngineHealth {
  engine: string;
  checked_at: string;
  ok: boolean;
  /** What the check saw, in the words the parse rule already uses. */
  detail: string | null;
  /** When it first stopped reading its page, or null while it reads it. */
  broken_since: string | null;
  /**
   * Whether this engine's results carried destinations at the last check.
   *
   * `"published"` they did, `"none"` the page parsed and carried none, `null`
   * the question does not apply — no probe query, a skipped check, or an
   * engine whose results have no `url` field at all. See `engineState`.
   */
  links: "published" | "none" | null;
}

export interface Challenge {
  id: string;
  profile: string;
  kind: ChallengeKind;
  url: string;
  title: string;
  detected_at: string;
  detected_during: DetectedDuring;
  session_id: string | null;
  handler: string;
  resolved_at: string | null;
  resolution: Resolution | null;
  resolve_seconds: number | null;
  acknowledged_at: string | null;
  /** Card L1's ladder (src/challenge/ladder.ts): probes since the wall or the owner's last look, the last one's time. */
  probes?: number;
  probed_at?: string | null;
  /** When the owner himself acknowledged it; never set by the daemon's own acknowledgements. */
  looked_at?: string | null;
  /** Card AW1: the node a wall was copied from (card R1's adoption); null or absent where this node met it itself. */
  copied_from?: string | null;
}

/** Card QF1: one watched thing (`last_good`), ISO times. */
export interface LastGoodRow {
  kind: string;
  name: string;
  /** The hold it goes with to another node; null for this machine's own. */
  identity: string | null;
  good_at: string | null;
  first_at: string | null;
  began_at: string | null;
  said_at: string | null;
}

/** A wall's notice still owed (the `deferred_notify` table): see `noteUnsentNotification`. */
export interface DeferredNotification {
  challenge_id: string;
  deferred_at: string;
  unsent: boolean;
  tries: number;
  next_at: string | null;
}

export type CounterField =
  | "sessions_today"
  | "navigations_today"
  | "denials_today"
  | "interstitials_today"
  | "sso_roundtrips_today"
  | "sleeps_today"
  | "wakes_today"
  | "wake_failures_today";

export interface DailyCounters {
  sessions_today: number;
  navigations_today: number;
  denials_today: number;
  interstitials_today: number;
  sso_roundtrips_today: number;
  /** M21: how often this profile slept and woke today; see migration 018. */
  sleeps_today: number;
  wakes_today: number;
  wake_failures_today: number;
}

/**
 * One site's keep-alive schedule, M22. See migration 020.
 *
 * No `mode`: a site has no recipe, and a site that needs one needs a profile.
 * No `expires_at` either, for the same reason — that field belongs to a
 * refresh, which is a recipe's business.
 */
export interface SiteKeepaliveState {
  profile: string;
  site: string;
  last_at: string | null;
  last_result: KeepaliveResult | null;
  next_at: string | null;
}

export type ResetTrigger = "schedule" | "breaker" | "operator";

export interface ResetState {
  profile: string;
  last_at: string | null;
  last_trigger: ResetTrigger | null;
  next_at: string | null;
}

export type KeepaliveMode = "interval" | "recipe";

export interface KeepaliveState {
  profile: string;
  /** Whether this profile is kept alive by a visit or re-earned by a recipe. */
  mode: KeepaliveMode;
  last_at: string | null;
  last_result: KeepaliveResult | null;
  next_at: string | null;
  /** Recipe mode only: when the site said the access runs out. */
  expires_at: string | null;
}

export interface EventQuery {
  profile?: string;
  type?: string;
  limit?: number;
  /** Page backwards: only rows older than this event id. */
  before?: number;
}

const ZERO: DailyCounters = {
  sessions_today: 0,
  navigations_today: 0,
  denials_today: 0,
  interstitials_today: 0,
  sso_roundtrips_today: 0,
  sleeps_today: 0,
  wakes_today: 0,
  wake_failures_today: 0,
};

/** Local calendar day, so `_today` means what the owner's clock says. */
export function dayKey(at: number | Date = Date.now()): string {
  const date = at instanceof Date ? at : new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** A site's stored catalog (migration 045): its latest reading, what the allowlist dropped, and the selector check. */
export interface StoredSeatCatalog {
  site: SeatSite;
  readAt: string;
  catalog: SeatCatalog;
  dropped: Dropped;
  /** The reading's `check` snippet: which of the site's selectors found their element; null when it did not run. */
  check: SeatCheck | null;
  /** A later reading not stored because it would have made this catalog worse (card c1, migration 046); null when none. */
  refused?: RefusedSeatReading | null;
  /** Card CT1 (migration 091): `catalog` was read on another node and taken over; `readAt`, `check` and `dropped` are this node's own last reading's. Null: read here. */
  taken?: TakenSeatCatalog | null;
}

/** Card CT1: where a catalog taken over was read, and when; what crossed, as it was; and when a turn here first found the page otherwise. */
export interface TakenSeatCatalog {
  by: string;
  readAt: string;
  catalog: string;
  differsAt?: string;
}

export interface RefusedSeatReading {
  readAt: string;
  catalog: SeatCatalog;
  dropped: Dropped;
  check: SeatCheck | null;
  why: string;
}

export interface SeatCheck {
  box: boolean;
  send: boolean;
  modelButton: boolean;
  temporaryOn: boolean;
  /**
   * The check again in each chat-kind mode the reading reached (card x6 step b, plan d026c0a's ruling): by mode id.
   * Absent on a reading before it; the home check above then stands for every mode.
   */
  modes?: Record<string, ModeCheck>;
}

export interface ModeCheck {
  box: boolean;
  send: boolean;
  modelButton: boolean;
}

/** A seat turn as it starts (migration 045). Sizes and checksums only: never the input's text. */
/** Start-and-check: a long run's row (migration 048). The address is the store's alone. */
export interface SeatRun {
  id: string;
  site: SeatSite;
  mode: string;
  caller: string;
  requestId: string | null;
  startTurn: number | null;
  inputChars: number;
  inputFnv: number;
  gateLen: number;
  gateFnv: number;
  by: Record<string, unknown> | null;
  address: string | null;
  startedAt: string;
  nextCheckAt: string;
  checks: number;
  state: "running" | "done" | "timeout" | "failed";
  finishedAt: string | null;
  reportChars: number | null;
  reportFnv: number | null;
  /** Card b2: why the run ended where its state alone does not say (`undelivered`); null otherwise. `RUN_STARTING` on a run not ended. */
  endedWhy?: string | null;
}

/** On a run still open: written down before its start control was pressed, and what came of the press isn't known. It may have started, so nothing presses again. */
export const RUN_STARTING = "starting";

interface SeatRunRow {
  id: string;
  site: SeatSite;
  mode: string;
  caller: string;
  request_id: string | null;
  start_turn: number | null;
  input_chars: number;
  input_fnv: number;
  gate_len: number;
  gate_fnv: number;
  by: string | null;
  address: string | null;
  started_at: string;
  next_check_at: string;
  checks: number;
  state: SeatRun["state"];
  finished_at: string | null;
  report_chars: number | null;
  report_fnv: number | null;
  ended_why?: string | null;
}

const seatRunOf = (r: SeatRunRow): SeatRun => ({
  id: r.id,
  site: r.site,
  mode: r.mode,
  caller: r.caller,
  requestId: r.request_id,
  startTurn: r.start_turn,
  inputChars: r.input_chars,
  inputFnv: r.input_fnv,
  gateLen: r.gate_len,
  gateFnv: r.gate_fnv,
  by: r.by === null ? null : (JSON.parse(r.by) as Record<string, unknown>),
  address: r.address,
  startedAt: r.started_at,
  nextCheckAt: r.next_check_at,
  checks: r.checks,
  state: r.state,
  finishedAt: r.finished_at,
  reportChars: r.report_chars,
  reportFnv: r.report_fnv,
  endedWhy: r.ended_why ?? null,
});

/** A program turn begun (program seats): settings and sizes, never text. */
export interface ProgramTurnStart {
  requestId: string | null;
  surface: string;
  model: string | null;
  effort: string | null;
  tools: string[];
  permission: string | null;
  inputChars: number;
  filesIn: number;
}

/** A `keep: false` turn whose leavings aren't removed yet (contract program-seats §37). */
export interface UnkeptTurn {
  turnId: number;
  surface: string;
  requestId: string | null;
  way: "program" | "audio";
  session: string | null;
}

export interface ProgramTurnEnd {
  outcome: "ok" | "failed";
  finish: string | null;
  error: string | null;
  kind: string | null;
  exitCode: number | null;
  waitedMs: number | null;
  /** The model and effort as the program read them back. */
  model: string | null;
  effort: string | null;
  replyChars: number | null;
  artifacts: number | null;
  usage: unknown;
  trace: unknown;
  env: unknown;
}

export interface ProgramTurnRow extends ProgramTurnStart {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  outcome: "running" | "ok" | "failed";
  finish: string | null;
  error: string | null;
  kind: string | null;
  exitCode: number | null;
  waitedMs: number | null;
  replyChars: number | null;
  artifacts: number | null;
  usage: unknown;
  trace: unknown;
  env: unknown;
  /** Card F2: the placement group, and the candidates passed over before this turn's; null on a request with no candidates. */
  groupId: string | null;
  passedOver: { site: string; reason: string }[] | null;
}

/** What a program surface's last answers said, kept across a restart. */
export interface ProgramSurfaceState {
  surface: string;
  allowanceOut: boolean;
  allowanceUntil: string | null;
  /** Card A1: when the allowance mark was set (the failing turn's time); a row from before the column reads its update time. Null when not out. */
  allowanceAt?: string | null;
  signedOut: boolean;
  updatedAt: string;
}

/** One tier of the saved scheme (card P4): the owner's plans in order, or one paid entry. */
export type SchemeTier = { kind: "sub"; plans: string[] } | { kind: "paid"; entry: string };

/** A pay-per-use account's row (card P1). There is no value in it: the key is in the Keychain. */
export interface PaygAccountRow {
  id: string;
  provider: string;
  label: string;
  fingerprint: string;
  shared: boolean;
  capPerDayUsd: number | null;
  createdAt: string;
  updatedAt: string;
  verifiedAt: string | null;
  verifiedOk: boolean | null;
  /** Why the last check failed, as a short word; null when it passed or none ran. */
  verifiedCode: string | null;
  /** Credit the provider says is left, in dollars, where it says (openrouter); else null. */
  creditLeftUsd: number | null;
  /** What the key is for: a model, a search API or media. */
  kind: "inference" | "search" | "media";
}

/** onebrowser's record of one sealed copy in bloomwinnow's cloud (card P3): no key, no box. */
export interface PaygSealedRow {
  accountId: string;
  kid: string;
  fingerprint: string;
  sealedAt: string;
  deletedAt: string | null;
  deletedWhy: string | null;
  unusableSince: string | null;
}

/** One paid call bloomwinnow reports (card P4): a copy of a `spend/{id}` document, with the day it falls on where the computer is. */
export interface PaygSpendRow {
  docId: string;
  at: string;
  day: string;
  accountId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costFrom: "provider" | "estimate";
  requestId: string;
  step: string;
}

/** A flat-fee plan the owner pays for (card P2b). */
export interface PaygSubscriptionRow {
  id: string;
  provider: string;
  plan: string;
  priceUsd: number | null;
  interval: "month" | "year";
  renewDay: number | null;
  surfaces: string[];
  note: string;
  createdAt: string;
  updatedAt: string;
}

/** What a provider's API said about an account at a moment (card D1): numbers and a short note, never the answer. */
/** A promotional credit a console page states (card D2 promo): a name, what is left and of what, and the day it expires; amounts and dates only. */
export interface PromoCredit {
  name: string;
  remainingUsd: number;
  ofUsd: number;
  /** YYYY-MM-DD, or null where the page states none. */
  expiresAt: string | null;
}

export interface PaygReadingRow {
  accountId: string;
  at: string;
  balanceUsd: number | null;
  /** Spend over `period` where the provider states one. */
  spentUsd: number | null;
  period: "day" | "month" | null;
  /** Spend today (UTC), where the provider states it. */
  spentTodayUsd: number | null;
  usageNote: string | null;
  /** Usage meters of a plan (OpenCode Go's rolling, weekly and monthly), as data; null where the provider states none. */
  meters: PaygMeter[] | null;
  /** Promotional credits of a console page's reading (card D2 promo); absent or null where none is stated. */
  promo?: PromoCredit[] | null;
  source: "api" | "console" | "page";
  ok: boolean;
  /** Why it failed, a short word; null when it did not. */
  code: string | null;
}

/** A provider's credit as its billing page divides it (card N1): the plan's monthly grant left, the owner's own top-up, and what this period spent. */
export interface PlanCreditRow {
  provider: string;
  at: string;
  subscriptionUsd: number;
  topupUsd: number;
  /** Everything spent this period, the top-up included. */
  spentPeriodUsd: number | null;
  /** What the plan gave this period, in the page's own words ("provided this period"); null or absent where not stated. */
  grantedUsd?: number | null;
}

/** One usage meter: the window it covers, how much of it is used (0 to 100) and when it resets. */
export interface PaygMeter {
  window: string;
  percent: number;
  resetsAt: string | null;
}

/** One reading of a plan's account page (card D2). */
export interface PaygPlanReadingRow {
  pageId: string;
  subscriptionId: string | null;
  at: string;
  plan: string | null;
  renewsOn: string | null;
  usage: { window: string; percent: number; resetsAt: string | null }[] | null;
  ok: boolean;
  code: string;
}

/** One window of a plan's allowance: how much is used (0 to 100) and when it resets. */
export interface AllowanceWindow {
  window: string;
  /** Which of the program's several meters it is of, where it has several (Antigravity: "Gemini models", "Claude and GPT models"). */
  group?: string;
  usedPercent: number;
  resetsAt: string | null;
}

/** What a plan has besides windows: banked resets, credits, and whether credits are on. */
export interface AllowanceExtras {
  resetsBanked?: number;
  credits?: number;
  /** What `credits` counts: dollars (Claude's usage credits) or a count of credits (ChatGPT, Codex). */
  creditsUnit?: "usd" | "credits";
  creditsOn?: boolean;
}

/** One reading of a plan's allowance (card D3b): from a program's own report or from its usage page. */
export interface PlanAllowanceRow {
  subscriptionId: string;
  at: string;
  source: "program" | "page";
  windows: AllowanceWindow[];
  extras: AllowanceExtras;
  ok: boolean;
  code: string | null;
}

/** A page's last visit, and whether it is held (card D2). */
export interface PaygPageStateRow {
  pageId: string;
  lastAt: string;
  code: string;
  heldAt: string | null;
  heldWhy: string | null;
  /** Card NC1: the node that made the visit ("mini" where it has no name); null for a row made before the column, or taken in without one: nobody's own. */
  node: string | null;
}

/** One message of the Payments chat (card C1). */
export interface PaymentsChatRow {
  id: number;
  at: string;
  role: "user" | "onebrowser" | "assistant";
  text: string;
  /** Proposed changes, as the chat module made them (assistant messages only); null otherwise. */
  actions: unknown[] | null;
  /** The "needs you" item an onebrowser message is about. */
  itemId: string | null;
}

export interface SeatTurnStart {
  /** The client's own id for the turn; null when it gave none. */
  requestId: string | null;
  site: SeatSite;
  mode: string;
  inputChars: number;
  inputFnv: number;
  method: "paste" | "type" | null;
  pieces: number | null;
}

/** How a seat turn ended. Never the reply's text. */
export interface SeatTurnEnd {
  outcome: "ok" | "failed";
  error: string | null;
  /** What was selected, as the page showed it (the answer's `by`). */
  by: Record<string, unknown> | null;
  gate: "passed" | "failed" | null;
  /** Whether the box's raw text differed from its canonical form at the gate (runs of line breaks); null before it. */
  rawDiffers: boolean | null;
  replyChars: number | null;
  replyFnv: number | null;
  /** Milliseconds per phase and the finished wait. */
  timings: Record<string, number> | null;
  steps: number | null;
  tokens: Record<string, number> | null;
  /** Whether the page was put back as found; null when the turn did not get that far. */
  restored: boolean | null;
}

export interface SeatTurnRow extends SeatTurnStart, Omit<SeatTurnEnd, "outcome"> {
  /** Front door card F3: the group of a placed request, and the candidates passed over. */
  groupId: string | null;
  passedOver: { site: string; reason: string }[] | null;
  id: number;
  startedAt: string;
  finishedAt: string | null;
  outcome: "running" | "ok" | "failed";
}

/** A stored time as an instant; a text that is not a time is before every time. */
const instantOf = (at: string): number => {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : -Infinity;
};

/**
 * The database changes a store is opened with: ours, then this copy's own (own.ts). A change is known by its name and nothing else, so one name is one
 * change: named twice alike it is applied once, and two different ones under one name stop the start. A copy's own start with "own-", so that a later
 * one of ours can never meet one already applied under its name, which would then never run.
 */
export function migrationList(ours: readonly Migration[], own: readonly Migration[]): Migration[] {
  const misnamed = own.find((migration) => !migration.name.startsWith("own-"));
  if (misnamed) throw new Error(`a database change of your own must have a name that starts with "own-": rename "${misnamed.name}" in src/store/own.ts and start again`);
  const byName = new Map<string, Migration>();
  for (const migration of [...ours, ...own]) {
    const held = byName.get(migration.name);
    if (held && held.sql !== migration.sql) throw new Error(`two different database changes are both called "${migration.name}": give yours another name and start again`);
    byName.set(migration.name, migration);
  }
  return [...byName.values()];
}

/** How long an opener waits for another to finish applying the changes. */
const CHANGE_WAIT_MS = 60_000;

export class Store {
  #db: DatabaseSync;

  constructor(file: string, migrations: readonly Migration[] = migrationList(MIGRATIONS, OWN_MIGRATIONS)) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    // While the changes are applied, a second program opening this file waits its turn (a script beside the daemon), and isn't told that a change failed.
    this.#db.exec(`PRAGMA busy_timeout = ${CHANGE_WAIT_MS}`);
    this.#db.exec("PRAGMA journal_mode = WAL");
    this.#db.exec("PRAGMA foreign_keys = ON");
    // SQLite's own 2 MB: one start's publish of the front pages asked the file for 530,000 pages where 13,500 differ (card w2-start, on a copy of a
    // 270 MB store), each a wait on the drive where the system's cache doesn't hold it, in the daemon's one thread. 32 MB, taken only as used.
    this.#db.exec("PRAGMA cache_size = -32768");
    this.#migrate(migrations);
    // From here a write that meets another's fails at once, as before: a wait here would hold up the daemon's one thread.
    this.#db.exec("PRAGMA busy_timeout = 0");
  }

  close(): void {
    this.#db.close();
  }

  /**
   * A consistent copy of the whole store at `file`, taken online by SQLite's backup API while the daemon keeps
   * writing (the daily backup, 30 October 2026). The number of pages copied.
   */
  backupTo(file: string): Promise<number> {
    return backup(this.#db, file);
  }

  get version(): number {
    const row = this.#db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as
      | { v: number | null }
      | undefined;
    return row?.v ?? 0;
  }

  /**
   * Whether this store was here before the migration `name` was: its first migration ran well before that one did, where a new store runs them all at once.
   */
  madeBefore(name: string): boolean {
    const at = (migration: string): number => Date.parse(this.migrationAppliedAt(migration) ?? "");
    return at(name) - at(MIGRATIONS[0]!.name) > 10 * 60_000;
  }

  /** Each change whose name the store hasn't recorded, in the list's order. The number beside it says only when it came: a store that has a change of somebody's own holds other numbers than ours. */
  #migrate(migrations: readonly Migration[]): void {
    this.#db.exec(
      "CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    // A recorded name that isn't in the list is somebody's own, or a newer build's: it stays as it is.
    const applied = new Set((this.#db.prepare("SELECT name FROM schema_version").all() as { name: string }[]).map((row) => row.name));
    for (const migration of migrations) {
      if (applied.has(migration.name)) continue;
      // The write lock first, then the name looked for again: another opener may have applied it since the names were read.
      this.#db.exec("BEGIN IMMEDIATE");
      try {
        if (this.#db.prepare("SELECT 1 FROM schema_version WHERE name = ?").get(migration.name)) {
          this.#db.exec("COMMIT");
          continue;
        }
        this.#db.exec(migration.sql);
        this.#db
          .prepare("INSERT INTO schema_version (version, name, applied_at) VALUES ((SELECT COALESCE(MAX(version), 0) + 1 FROM schema_version), ?, ?)")
          .run(migration.name, new Date().toISOString());
        this.#db.exec("COMMIT");
      } catch (error) {
        // SQLite has already undone it after some errors (a full disk), and says so to a second ROLLBACK.
        if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
        throw new Error(
          `the database change "${migration.name}" failed (${(error as Error).message}), and nothing of it was kept. ` +
            `To go back, start the version you ran before: it runs on this database as it is.` +
            (migration.name.startsWith("own-") ? " Or correct the change in src/store/own.ts." : ""),
          { cause: error },
        );
      }
    }
  }

  /* ---------- events ---------- */

  appendEvent(event: {
    level: EventLevel;
    type: string;
    msg: string;
    profile?: string | null;
    at?: string;
  }): EventRow {
    const row: EventRow = {
      at: event.at ?? new Date().toISOString(),
      level: event.level,
      profile: event.profile ?? null,
      type: event.type,
      msg: event.msg,
    };
    this.#db
      .prepare("INSERT INTO events (at, level, profile, type, msg) VALUES (?, ?, ?, ?, ?)")
      .run(row.at, row.level, row.profile, row.type, row.msg);
    return row;
  }

  /** Newest first, which is the order the dashboard shows them in. */
  recentEvents(limit = 50): EventRow[] {
    return this.queryEvents({ limit });
  }

  queryEvents(query: EventQuery = {}): EventRow[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (query.profile) {
      clauses.push("profile = ?");
      params.push(query.profile);
    }
    if (query.type) {
      clauses.push("type = ?");
      params.push(query.type);
    }
    if (query.before !== undefined) {
      clauses.push("id < ?");
      params.push(query.before);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
    const rows = this.#db
      .prepare(`SELECT id, at, level, profile, type, msg FROM events ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params, limit) as unknown as Array<EventRow & { id: number }>;
    return rows.map(({ at, level, profile, type, msg }) => ({ at, level, profile, type, msg }));
  }

  /* ---------- daily counters ---------- */

  counters(profile: string, day = dayKey()): DailyCounters {
    const row = this.#db
      .prepare(
        `SELECT sessions_today, navigations_today, denials_today, interstitials_today, sso_roundtrips_today, sleeps_today, wakes_today, wake_failures_today
         FROM daily_counters WHERE profile = ? AND day = ?`,
      )
      .get(profile, day) as DailyCounters | undefined;
    return row ? { ...row } : { ...ZERO };
  }

  increment(profile: string, field: CounterField, by = 1, day = dayKey()): void {
    // The column name comes from a closed union, never from a request.
    this.#db
      .prepare(
        `INSERT INTO daily_counters (profile, day, ${field}) VALUES (?, ?, ?)
         ON CONFLICT (profile, day) DO UPDATE SET ${field} = ${field} + excluded.${field}`,
      )
      .run(profile, day, by);
  }

  /* ---------- challenges ---------- */

  insertChallenge(challenge: Challenge): Challenge {
    this.#db
      .prepare(
        `INSERT INTO challenges
           (id, profile, kind, url, title, detected_at, detected_during, session_id, handler,
            resolved_at, resolution, resolve_seconds, acknowledged_at, copied_from)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        challenge.id,
        challenge.profile,
        challenge.kind,
        challenge.url,
        challenge.title,
        challenge.detected_at,
        challenge.detected_during,
        challenge.session_id,
        challenge.handler,
        challenge.resolved_at,
        challenge.resolution,
        challenge.resolve_seconds,
        challenge.acknowledged_at,
        challenge.copied_from ?? null,
      );
    return challenge;
  }

  challenge(id: string): Challenge | null {
    const row = this.#db.prepare("SELECT * FROM challenges WHERE id = ?").get(id);
    return row ? (row as unknown as Challenge) : null;
  }

  /**
   * Quiet mode, plan section 8. The owner has asked for their machine back
   * for a while: no scheduled run may put a window in front of them until this
   * passes, with one exception the scheduler decides.
   */
  quietUntil(): string | null {
    const press = this.quietPress();
    // An early end is an end whatever the clock it was pressed by says (card QM1).
    if (press === null || press.until === press.askedAt) return null;
    // Expired quiet is no quiet, and reporting it as such saves every caller
    // from comparing timestamps.
    return new Date(press.until).getTime() > Date.now() ? press.until : null;
  }

  /** Card QM1: the newest press this node knows of, its own or another node's, also after its end; null before the first. */
  quietPress(): QuietPress | null {
    const row = this.#db.prepare("SELECT until, asked_at, pressed_on FROM quiet WHERE id = 1").get() as { until: string; asked_at: string; pressed_on: string | null } | undefined;
    return row ? { until: row.until, askedAt: row.asked_at, by: row.pressed_on } : null;
  }

  setQuietUntil(until: string | null, at = new Date(), by: string | null = null): void {
    if (until === null) {
      this.#db.prepare("DELETE FROM quiet WHERE id = 1").run();
      return;
    }
    this.#db
      .prepare(
        "INSERT INTO quiet (id, until, asked_at, pressed_on) VALUES (1, ?, ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET until = excluded.until, asked_at = excluded.asked_at, pressed_on = excluded.pressed_on",
      )
      .run(until, at.toISOString(), by);
  }

  /** Card QM1: the profiles that began resting during quiet and whose notice is owed, oldest first. */
  quietResting(): { profile: string; at: string; tries: number; next_at: string | null }[] {
    return this.#db.prepare("SELECT profile, at, tries, next_at FROM quiet_resting ORDER BY at ASC, rowid ASC").all() as { profile: string; at: string; tries: number; next_at: string | null }[];
  }

  /** The notice of a resting profile owed: put off by quiet (`tries` 0), or its send failed. */
  oweResting(profile: string, tries = 0, nextAt: Date | null = null, at = new Date()): void {
    this.#db
      .prepare("INSERT INTO quiet_resting (profile, at, tries, next_at) VALUES (?, ?, ?, ?) ON CONFLICT(profile) DO UPDATE SET tries = excluded.tries, next_at = excluded.next_at")
      .run(profile, at.toISOString(), tries, nextAt?.toISOString() ?? null);
  }

  clearResting(profile: string): void {
    this.#db.prepare("DELETE FROM quiet_resting WHERE profile = ?").run(profile);
  }

  /**
   * Whether each engine can still read its own results page, one row each.
   *
   * `broken_since` is the dedupe: set on the first failed check and kept until
   * one succeeds, so an engine broken for a month is one attention row that has
   * been open a month rather than a fresh one every week saying nothing new.
   */
  engineHealth(engine: string): EngineHealth | null {
    const row = this.#db
      .prepare("SELECT engine, checked_at, ok, detail, broken_since, links FROM engine_health WHERE engine = ?")
      .get(engine) as
      | {
          engine: string;
          checked_at: string;
          ok: number;
          detail: string | null;
          broken_since: string | null;
          links: string | null;
        }
      | undefined;
    if (!row) return null;
    return { ...row, ok: row.ok === 1, links: linksFrom(row.links) };
  }

  allEngineHealth(): EngineHealth[] {
    const rows = this.#db
      .prepare("SELECT engine, checked_at, ok, detail, broken_since, links FROM engine_health ORDER BY engine")
      .all() as Array<{
      engine: string;
      checked_at: string;
      ok: number;
      detail: string | null;
      broken_since: string | null;
      links: string | null;
    }>;
    return rows.map((row) => ({ ...row, ok: row.ok === 1, links: linksFrom(row.links) }));
  }

  /** A front-page source's attempt begins; returns its row id. */
  startFrontPageRun(source: string, day: string, startedAt: string, model: string | null, reason: string | null = null): number {
    const result = this.#db
      .prepare("INSERT INTO front_page_runs (source, day, started_at, state, model, reason) VALUES (?, ?, ?, 'running', ?, ?)")
      .run(source, day, startedAt, model, reason);
    return Number(result.lastInsertRowid);
  }

  /**
   * Card RS1: how many of a source's attempts on a day were a standby's visit (the run row's reason says "as the standby", at its start and to its end).
   * The page job's rule is one a day, whatever the attempt came to.
   */
  frontPageStandbyReads(source: string, day: string): number {
    const row = this.#db.prepare("SELECT COUNT(*) AS n FROM front_page_runs WHERE source = ? AND day = ? AND reason LIKE '%as the standby%'").get(source, day) as { n: number };
    return row.n;
  }

  /** And ends, with what it measured. */
  finishFrontPageRun(id: number, end: FrontPageRunEnd): void {
    this.#db
      .prepare(
        "UPDATE front_page_runs SET finished_at = ?, state = ?, reason = ?, woke = ?, input_bytes = ?, " +
          "background_bytes = ?, prompt_tokens = ?, output_tokens = ?, thinking_tokens = ?, latency_ms = ?, " +
          "model = COALESCE(?, model), shape_bent = ?, narrative_coverage = ? WHERE id = ?",
      )
      .run(
        end.finished_at,
        end.state,
        end.reason ?? null,
        end.woke ? 1 : 0,
        end.input_bytes ?? null,
        end.background_bytes ?? null,
        end.prompt_tokens ?? null,
        end.output_tokens ?? null,
        end.thinking_tokens ?? null,
        end.latency_ms ?? null,
        end.model ?? null,
        end.shape_bent ?? null,
        end.narrative_coverage ?? null,
        id,
      );
  }

  /** The latest attempt at a source on a day, or null. */
  latestFrontPageRun(source: string, day: string): FrontPageRun | null {
    const row = this.#db
      .prepare(`SELECT ${FRONT_PAGE_COLUMNS} FROM front_page_runs WHERE source = ? AND day = ? ORDER BY id DESC LIMIT 1`)
      .get(source, day) as (Omit<FrontPageRun, "woke"> & { woke: number }) | undefined;
    return row ? { ...row, woke: row.woke === 1 } : null;
  }

  /**
   * Index one capture's story links under its day, M31. INSERT OR IGNORE: an
   * address already indexed for that day keeps its first sighting, so a second
   * read of the same day, or the backfill run twice, adds nothing it had.
   * Returns how many rows were new.
   */
  indexFrontPageCapture(day: string, source: string, links: readonly { n: number; url: string }[], seenAt: string): number {
    const insert = this.#db.prepare(
      "INSERT OR IGNORE INTO front_page_index (day, source, url, n, first_seen_at) VALUES (?, ?, ?, ?, ?)",
    );
    let added = 0;
    this.#db.exec("BEGIN");
    try {
      for (const link of links) added += Number(insert.run(day, source, link.url, link.n, seenAt).changes);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return added;
  }

  /** The addresses a source's read of `day` numbered. */
  frontPageIndexed(source: string, day: string): Set<string> {
    const rows = this.#db.prepare("SELECT url FROM front_page_index WHERE source = ? AND day = ?").all(source, day) as { url: string }[];
    return new Set(rows.map((row) => row.url));
  }

  /** The addresses a source's read of `day` numbered, in its order. */
  frontPageLinks(source: string, day: string): string[] {
    const rows = this.#db.prepare("SELECT url FROM front_page_index WHERE source = ? AND day = ? ORDER BY n").all(source, day) as { url: string }[];
    return rows.map((row) => row.url);
  }

  /**
   * When this source was last read on `day`, as the index saw it: the latest
   * first sighting that day (each read indexes what it saw at its capture
   * time), or null. Durable where the capture is not, for "new over the past …".
   */
  frontPageReadAt(source: string, day: string): string | null {
    const row = this.#db
      .prepare("SELECT MAX(first_seen_at) AS at FROM front_page_index WHERE source = ? AND day = ?")
      .get(source, day) as { at: string | null } | undefined;
    return row?.at ?? null;
  }

  /**
   * Card FI1: the addresses a published copy says a source's read numbered on a day, kept beside this node's own. INSERT OR IGNORE: a row that is
   * here stays as it is, so a first sighting is only ever the earlier of the two (`frontPageFirstSeen` takes the minimum over days). Returns how many
   * were new.
   */
  restoreFrontPageIndex(day: string, source: string, urls: readonly string[], seenAt: string): number {
    const insert = this.#db.prepare("INSERT OR IGNORE INTO front_page_index (day, source, url, n, first_seen_at) VALUES (?, ?, ?, ?, ?)");
    let added = 0;
    this.#db.exec("BEGIN");
    try {
      urls.forEach((url, i) => {
        added += Number(insert.run(day, source, url, i + 1, seenAt).changes ?? 0);
      });
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return added;
  }

  /** Every day this source has an index for, oldest first: what the hosted mirror publishes (M34). */
  frontPageIndexDays(source: string): string[] {
    const rows = this.#db
      .prepare("SELECT DISTINCT day FROM front_page_index WHERE source = ? ORDER BY day")
      .all(source) as { day: string }[];
    return rows.map((row) => row.day);
  }

  /**
   * Card S1c: every source's index in one pass: for each source and day, how many addresses it holds and the latest first sighting. One query in
   * place of a `frontPageIndexedBefore` per source and day, and what tells the calendar's cache that an index changed (addresses are only ever
   * added). Days oldest first.
   */
  frontPageIndexSummary(): Map<string, Map<string, { count: number; lastAt: string }>> {
    const rows = this.#db
      .prepare("SELECT source, day, COUNT(*) AS count, MAX(first_seen_at) AS lastAt FROM front_page_index GROUP BY source, day ORDER BY source, day")
      .all() as { source: string; day: string; count: number; lastAt: string }[];
    const out = new Map<string, Map<string, { count: number; lastAt: string }>>();
    for (const row of rows) {
      let days = out.get(row.source);
      if (!days) out.set(row.source, (days = new Map()));
      days.set(row.day, { count: row.count, lastAt: row.lastAt });
    }
    return out;
  }

  /** Card W1c: the sources the index has rows for (one walk of the covering index, `front_page_index_source_day`). */
  frontPageIndexSources(): string[] {
    // One look-up a source. `SELECT DISTINCT` read the whole (source, url) index, 3,500 scattered pages, in one block: 18 s of a start on a busy drive (card w2-start).
    const next = "SELECT MIN(source) FROM front_page_index";
    return (this.#db.prepare(`WITH RECURSIVE s(source) AS (${next} UNION ALL SELECT (${next} WHERE source > s.source) FROM s WHERE s.source IS NOT NULL) SELECT source FROM s WHERE source IS NOT NULL`).all() as { source: string }[]).map((row) => row.source);
  }

  /** Card W1c: one source's part of `frontPageIndexSummary()`, so a start can read it a source at a time with the loop turning between. */
  frontPageIndexSummaryOf(source: string): Map<string, { count: number; lastAt: string }> {
    const rows = this.#db
      .prepare("SELECT day, COUNT(*) AS count, MAX(first_seen_at) AS lastAt FROM front_page_index WHERE source = ? GROUP BY day ORDER BY day")
      .all(source) as { day: string; count: number; lastAt: string }[];
    return new Map(rows.map((row) => [row.day, { count: row.count, lastAt: row.lastAt }]));
  }

  /** The latest day before `day` with an index for this source, or null. */
  frontPageIndexedBefore(source: string, day: string): string | null {
    const row = this.#db
      .prepare("SELECT MAX(day) AS day FROM front_page_index WHERE source = ? AND day < ?")
      .get(source, day) as { day: string | null } | undefined;
    return row?.day ?? null;
  }

  /** When each of these addresses was first seen for this source, on any day. */
  frontPageFirstSeen(source: string, urls: readonly string[]): Map<string, string> {
    const found = new Map<string, string>();
    const query = this.#db.prepare("SELECT MIN(first_seen_at) AS at FROM front_page_index WHERE source = ? AND url = ?");
    for (const url of urls) {
      const row = query.get(source, url) as { at: string | null } | undefined;
      if (row?.at) found.set(url, row.at);
    }
    return found;
  }

  /**
   * A device loaded today's front page, M31. A new visit when its previous
   * load was more than `gapMs` earlier (or there was none); either way the
   * load is remembered. Returns the visit before the current one — what "my
   * last visit" compares with — or null for a device's first. Per page (migration 039).
   */
  recordFrontPageLoad(device: string, at: string, gapMs = 30 * 60_000, page = "front"): { previousVisitAt: string | null } {
    const row = this.#db
      .prepare("SELECT last_load_at, last_visit_at, previous_visit_at FROM front_page_visits WHERE page = ? AND device = ?")
      .get(page, device) as { last_load_at: string; last_visit_at: string; previous_visit_at: string | null } | undefined;
    if (!row) {
      this.#db
        .prepare("INSERT INTO front_page_visits (page, device, last_load_at, last_visit_at, previous_visit_at) VALUES (?, ?, ?, ?, NULL)")
        .run(page, device, at, at);
      return { previousVisitAt: null };
    }
    const newVisit = Date.parse(at) - Date.parse(row.last_load_at) > gapMs;
    if (newVisit) {
      this.#db
        .prepare("UPDATE front_page_visits SET last_load_at = ?, previous_visit_at = last_visit_at, last_visit_at = ? WHERE page = ? AND device = ?")
        .run(at, at, page, device);
      return { previousVisitAt: row.last_visit_at };
    }
    this.#db.prepare("UPDATE front_page_visits SET last_load_at = ? WHERE page = ? AND device = ?").run(at, page, device);
    return { previousVisitAt: row.previous_visit_at };
  }

  /** The visit before a device's current one, without recording anything. */
  frontPageVisitBefore(device: string, page = "front"): string | null {
    const row = this.#db.prepare("SELECT previous_visit_at FROM front_page_visits WHERE page = ? AND device = ?").get(page, device) as
      | { previous_visit_at: string | null }
      | undefined;
    return row?.previous_visit_at ?? null;
  }

  /** The owner's order for a page's sources, first to last; see migrations 026 and 039. */
  frontPageOrder(page = "front"): string[] {
    const rows = this.#db.prepare("SELECT source FROM front_page_order WHERE page = ? ORDER BY position, source").all(page) as { source: string }[];
    return rows.map((row) => row.source);
  }

  /** Replace it, whole: one transaction, so the page never reads half an order. */
  setFrontPageOrder(sources: readonly string[], page = "front"): void {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("DELETE FROM front_page_order WHERE page = ?").run(page);
      const insert = this.#db.prepare("INSERT INTO front_page_order (page, source, position) VALUES (?, ?, ?)");
      sources.forEach((source, position) => insert.run(page, source, position));
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The curator order for bmoreTGIF's sources, first to last (plan 70d0de9); see migration 040. */
  bmoretgifSourceOrder(): string[] {
    const rows = this.#db.prepare("SELECT source FROM bmoretgif_source_order ORDER BY position, source").all() as { source: string }[];
    return rows.map((row) => row.source);
  }

  /** The starred sources, migration 042, in no order: none until one is saved. */
  bmoretgifSourceStarred(): string[] {
    return (this.#db.prepare("SELECT source FROM bmoretgif_source_enabled WHERE starred = 1 ORDER BY source").all() as { source: string }[]).map((row) => row.source);
  }

  /** Each source's default tick, migration 041: only the sources ever saved; one absent is on. */
  bmoretgifSourceEnabled(): Map<string, boolean> {
    const rows = this.#db.prepare("SELECT source, enabled FROM bmoretgif_source_enabled").all() as { source: string; enabled: number }[];
    return new Map(rows.map((row) => [row.source, row.enabled === 1]));
  }

  /** When the order or the ticks were last saved, and by whom; null when never. */
  bmoretgifSourcesSaved(): { at: string; by: string } | null {
    const row = this.#db.prepare("SELECT updated_at, updated_by FROM bmoretgif_source_settings WHERE id = 1").get() as { updated_at: string; updated_by: string } | undefined;
    return row ? { at: row.updated_at, by: row.updated_by } : null;
  }

  /**
   * The order, the ticks, the stars, or any of them, saved in one transaction
   * with when and by whom. `enabled` is every source of the block with its
   * tick, so one left off is saved off; `starred` the starred ids, every other
   * unstarred; an order is replaced whole, as setBmoretgifSourceOrder does.
   * A tick and a star share a row, so each is written without the other's loss.
   */
  saveBmoretgifSources(saved: { order?: readonly string[]; enabled?: ReadonlyMap<string, boolean>; starred?: readonly string[] }, by: string, at = new Date()): void {
    this.#db.exec("BEGIN");
    try {
      if (saved.order) {
        this.#db.prepare("DELETE FROM bmoretgif_source_order").run();
        const insert = this.#db.prepare("INSERT INTO bmoretgif_source_order (source, position) VALUES (?, ?)");
        saved.order.forEach((source, position) => insert.run(source, position));
      }
      if (saved.enabled) {
        const tick = this.#db.prepare("INSERT INTO bmoretgif_source_enabled (source, enabled) VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET enabled = excluded.enabled");
        for (const [source, on] of saved.enabled) tick.run(source, on ? 1 : 0);
      }
      if (saved.starred) {
        this.#db.prepare("UPDATE bmoretgif_source_enabled SET starred = 0").run();
        // A source never ticked or unticked is on, and stays so for its star.
        const star = this.#db.prepare("INSERT INTO bmoretgif_source_enabled (source, enabled, starred) VALUES (?, 1, 1) ON CONFLICT(source) DO UPDATE SET starred = 1");
        for (const source of saved.starred) star.run(source);
      }
      this.#db
        .prepare("INSERT INTO bmoretgif_source_settings (id, updated_at, updated_by) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, updated_by = excluded.updated_by")
        .run(at.toISOString(), by);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The run going at this moment, or the last to start before it: the run a capture of then was read by. */
  bmoretgifRunAt(at: string): number | null {
    const row = this.#db.prepare("SELECT id FROM bmoretgif_runs WHERE started <= ? ORDER BY started DESC, id DESC LIMIT 1").get(at) as { id: number } | undefined;
    return row?.id ?? null;
  }

  /** Replace it, whole: one transaction, so a make never reads half an order. */
  setBmoretgifSourceOrder(sources: readonly string[]): void {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("DELETE FROM bmoretgif_source_order").run();
      const insert = this.#db.prepare("INSERT INTO bmoretgif_source_order (source, position) VALUES (?, ?)");
      sources.forEach((source, position) => insert.run(source, position));
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Whether any source — of these, when named: one page's (plan 6ad784c) — has
   * an attempt on this day: the catch-up run's question.
   */
  frontPageAttempted(day: string, sources?: readonly string[]): boolean {
    if (sources === undefined) return this.#db.prepare("SELECT 1 FROM front_page_runs WHERE day = ? LIMIT 1").get(day) !== undefined;
    if (sources.length === 0) return false;
    const marks = sources.map(() => "?").join(", ");
    return this.#db.prepare(`SELECT 1 FROM front_page_runs WHERE day = ? AND source IN (${marks}) LIMIT 1`).get(day, ...sources) !== undefined;
  }

  /**
   * An attempt left `running` by a daemon that stopped mid-run is not running.
   * Called at start, so the page never shows one forever.
   */
  abandonFrontPageRuns(at: string): number {
    const result = this.#db
      .prepare("UPDATE front_page_runs SET state = 'failed', reason = ?, finished_at = ? WHERE state = 'running'")
      .run(DAEMON_STOPPED, at);
    return Number(result.changes);
  }

  setEngineHealth(state: EngineHealth): void {
    this.#db
      .prepare(
        "INSERT INTO engine_health (engine, checked_at, ok, detail, broken_since, links) VALUES (?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(engine) DO UPDATE SET checked_at = excluded.checked_at, ok = excluded.ok, " +
          "detail = excluded.detail, broken_since = excluded.broken_since, links = excluded.links",
      )
      .run(state.engine, state.checked_at, state.ok ? 1 : 0, state.detail, state.broken_since, state.links);
  }

  /**
   * A notification quiet mode held back, waiting for quiet to end.
   *
   * One row per challenge, so deferring twice is deferring once.
   */
  deferNotification(challengeId: string, at = new Date()): void {
    this.#db
      .prepare(
        "INSERT INTO deferred_notify (challenge_id, deferred_at) VALUES (?, ?) " +
          "ON CONFLICT(challenge_id) DO NOTHING",
      )
      .run(challengeId, at.toISOString());
  }

  /** Card LC2: a wall's notice whose send failed, kept with its count of failed sends and the time of the next. A row quiet made stays quiet's. */
  noteUnsentNotification(challengeId: string, tries: number, nextAt: Date, at = new Date()): void {
    this.#db
      .prepare(
        "INSERT INTO deferred_notify (challenge_id, deferred_at, unsent, tries, next_at) VALUES (?, ?, 1, ?, ?) " +
          "ON CONFLICT(challenge_id) DO UPDATE SET tries = excluded.tries, next_at = excluded.next_at",
      )
      .run(challengeId, at.toISOString(), tries, nextAt.toISOString());
  }

  /** The notices still owed: held back by quiet, or (`unsent`) not sent when they were due. */
  deferredNotifications(): DeferredNotification[] {
    const rows = this.#db.prepare("SELECT challenge_id, deferred_at, unsent, tries, next_at FROM deferred_notify ORDER BY deferred_at ASC, rowid ASC").all() as Array<{
      challenge_id: string;
      deferred_at: string;
      unsent: number;
      tries: number;
      next_at: string | null;
    }>;
    return rows.map((row) => ({ ...row, unsent: row.unsent === 1 }));
  }

  clearDeferredNotification(challengeId: string): void {
    this.#db.prepare("DELETE FROM deferred_notify WHERE challenge_id = ?").run(challengeId);
  }

  /** Card ON1: one wall's owed notice, or null. */
  deferredNotification(challengeId: string): DeferredNotification | null {
    return this.deferredNotifications().find((row) => row.challenge_id === challengeId) ?? null;
  }

  /** Card ON1: a wall's notice was sent (by this node, or the hold document says another did); the earlier time stands. */
  noteNoticeTold(subject: string, at: Date): void {
    this.#db.prepare("INSERT INTO notice_told (subject, told_at) VALUES (?, ?) ON CONFLICT(subject) DO UPDATE SET told_at = MIN(told_at, excluded.told_at)").run(subject, at.toISOString());
    this.#db.prepare("DELETE FROM notice_told WHERE told_at < ?").run(new Date(at.getTime() - 60 * 86_400_000).toISOString());
  }

  /** Card RA1b: a mark of `noteNoticeTold` taken away (a covered standby's silence, once it has been asked about). */
  forgetNoticeTold(subject: string): void {
    this.#db.prepare("DELETE FROM notice_told WHERE subject = ?").run(subject);
  }

  /**
   * Card ML1 (contract program-seats §30): a model refused as unknown or not on the plan. One row a surface and model; a second refusal changes only its time. `version` is the
   * program's installed version when it was refused (null where not known). Only the kind of refusal is kept, never its text.
   */
  noteLevelRefused(surface: string, model: string, reason: "unknown_model" | "not_on_plan", version: string | null, at: Date): void {
    this.#db.prepare("INSERT INTO level_refused (surface, model, reason, program_version, refused_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(surface, model) DO UPDATE SET reason = excluded.reason, program_version = excluded.program_version, refused_at = excluded.refused_at").run(surface, model, reason, version, at.toISOString());
  }

  /** Card ML1: the models of a surface refused while the program was at `version` (a refusal with no version, or asked with none, counts); the rows of another version are not counted. */
  levelRefused(surface: string, version: string | null): { model: string; reason: string; at: string }[] {
    const rows = this.#db.prepare("SELECT model, reason, program_version, refused_at FROM level_refused WHERE surface = ?").all(surface) as Array<{ model: string; reason: string; program_version: string | null; refused_at: string }>;
    return rows.filter((r) => r.program_version === null || version === null || r.program_version === version).map((r) => ({ model: r.model, reason: r.reason, at: r.refused_at }));
  }

  /** Card ON1: when each wall's notice was sent (epoch ms, by challenge id). */
  noticesTold(): Map<string, number> {
    const rows = this.#db.prepare("SELECT subject, told_at FROM notice_told").all() as Array<{ subject: string; told_at: string }>;
    return new Map(rows.map((row) => [row.subject, Date.parse(row.told_at)]));
  }

  /**
   * What the breaker knows, across a restart.
   *
   * The breaker protects the standing of the owner's home address with a
   * site. That address does not change when the process does, so neither
   * should the backing-off it earned. Before this, a restart closed an open
   * breaker silently — no `policy.breaker_closed` event, because nothing
   * closed it; the state simply was not there any more — and the likeliest
   * moment for a restart is just after a site has said we look like a robot.
   */
  loadBreaker(profile: string): { openUntil: string | null; interstitials: number[] } {
    const row = this.#db
      .prepare("SELECT open_until, interstitials FROM breaker_state WHERE profile = ?")
      .get(profile) as { open_until?: string | null; interstitials?: string } | undefined;
    if (!row) return { openUntil: null, interstitials: [] };

    let interstitials: number[] = [];
    try {
      const parsed: unknown = JSON.parse(row.interstitials ?? "[]");
      // A row somebody edited by hand is not worth crashing the daemon over,
      // and an empty window is the safe way to be wrong.
      if (Array.isArray(parsed)) interstitials = parsed.filter((at): at is number => typeof at === "number");
    } catch {
      interstitials = [];
    }
    return { openUntil: row.open_until ?? null, interstitials };
  }

  saveBreaker(
    profile: string,
    state: { openUntil: string | null; interstitials: readonly number[] },
  ): void {
    this.#db
      .prepare(
        "INSERT INTO breaker_state (profile, open_until, interstitials) VALUES (?, ?, ?) " +
          "ON CONFLICT(profile) DO UPDATE SET open_until = excluded.open_until, " +
          "interstitials = excluded.interstitials",
      )
      .run(profile, state.openUntil, JSON.stringify([...state.interstitials]));
  }

  /**
   * The navigations one pacer has counted since `since`, newest last.
   *
   * Keyed the way the pacers are keyed: `anon` is a profile, `anon:google` an
   * engine on it, `anon@nytimes.com` a site on it.
   */
  pacerHistory(key: string, since: number): number[] {
    const rows = this.#db
      .prepare("SELECT at FROM pacer_history WHERE key = ? AND at >= ? ORDER BY at ASC")
      .all(key, since) as Array<{ at: number }>;
    return rows.map((row) => row.at);
  }

  /** Card HC3: every pacer key of an identity (`id:engine`, `id@site`) with a navigation since `since`, whether or not its pacer has been used since the start. */
  pacerKeysOf(identity: string, since: number): string[] {
    // ';' follows ':' and 'A' follows '@': two ranges of the key's own index.
    const rows = this.#db
      .prepare("SELECT DISTINCT key FROM pacer_history WHERE ((key >= ? AND key < ?) OR (key >= ? AND key < ?)) AND at >= ?")
      .all(`${identity}:`, `${identity};`, `${identity}@`, `${identity}A`, since) as Array<{ key: string }>;
    return rows.map((row) => row.key);
  }

  appendPacerHistory(key: string, at: number): void {
    this.#db.prepare("INSERT INTO pacer_history (key, at) VALUES (?, ?)").run(key, at);
  }

  /** Card H1: the stop on requests to archive.org, or null when none was ever set (an elapsed one is still a row). */
  homeArchivePause(): { until: number; reason: string; setAt: number } | null {
    const row = this.#db.prepare("SELECT until, reason, set_at FROM home_archive_pause WHERE id = 1").get() as { until: number; reason: string; set_at: number } | undefined;
    return row ? { until: row.until, reason: row.reason, setAt: row.set_at } : null;
  }

  setHomeArchivePause(until: number, reason: string, at: number): void {
    this.#db
      .prepare("INSERT INTO home_archive_pause (id, until, reason, set_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET until = excluded.until, reason = excluded.reason, set_at = excluded.set_at")
      .run(until, reason, at);
  }

  /** The copy of a stop on archive.org that was set by hand on another node; `until` 0 once it is over. */
  homeArchiveHandStop(): { until: number; reason: string } | null {
    const row = this.#db.prepare("SELECT until, reason FROM home_archive_hand_stop WHERE id = 1").get() as { until: number; reason: string } | undefined;
    return row ? { until: row.until, reason: row.reason } : null;
  }

  setHomeArchiveHandStop(until: number, reason: string, at: number): void {
    this.#db
      .prepare("INSERT INTO home_archive_hand_stop (id, until, reason, set_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET until = excluded.until, reason = excluded.reason, set_at = excluded.set_at")
      .run(until, reason, at);
  }

  /** Card H2: every stop on a primary host that was ever set (an elapsed one is still a row). */
  homePrimaryPauses(): Array<{ host: string; until: number; reason: string; setAt: number }> {
    const rows = this.#db.prepare("SELECT host, until, reason, set_at FROM home_primary_pause ORDER BY host").all() as Array<{ host: string; until: number; reason: string; set_at: number }>;
    return rows.map((row) => ({ host: row.host, until: row.until, reason: row.reason, setAt: row.set_at }));
  }

  setHomePrimaryPause(host: string, until: number, reason: string, at: number): void {
    this.#db
      .prepare("INSERT INTO home_primary_pause (host, until, reason, set_at) VALUES (?, ?, ?, ?) ON CONFLICT (host) DO UPDATE SET until = excluded.until, reason = excluded.reason, set_at = excluded.set_at")
      .run(host, until, reason, at);
  }

  /** Card SP1c: what the `ia_save` route remembers (blocked hosts, a host's wait, an address's day, the route's stop, the rejected keys). */
  iaSaveMemory(): Array<{ kind: string; key: string; until: number; n: number; day: string }> {
    return this.#db.prepare("SELECT kind, key, until, n, day FROM ia_save_memory").all() as Array<{ kind: string; key: string; until: number; n: number; day: string }>;
  }

  setIaSaveMemory(kind: string, key: string, until: number, n: number, day: string): void {
    this.#db
      .prepare("INSERT INTO ia_save_memory (kind, key, until, n, day) VALUES (?, ?, ?, ?, ?) ON CONFLICT (kind, key) DO UPDATE SET until = excluded.until, n = excluded.n, day = excluded.day")
      .run(kind, key, until, n, day);
  }

  /** Card AB1d: the loans the \`ia_borrow\` route may have taken (never any page text). */
  addIaLoan(item: string, request: string, createdAt: number, expiresAt: number): number {
    const result = this.#db.prepare("INSERT INTO iarchive_loans (item, request, state, created_at, expires_at) VALUES (?, ?, 'open', ?, ?)").run(item, request, createdAt, expiresAt);
    return Number(result.lastInsertRowid);
  }

  updateIaLoan(id: number, patch: Partial<{ state: string; expiresAt: number; heldUntil: number; nextLeaf: number; wakes: number; lastWake: number; loud: boolean; endedAt: number }>): void {
    const columns: Array<[string, number | string]> = [];
    if (patch.state !== undefined) columns.push(["state", patch.state]);
    if (patch.expiresAt !== undefined) columns.push(["expires_at", patch.expiresAt]);
    if (patch.heldUntil !== undefined) columns.push(["held_until", patch.heldUntil]);
    if (patch.nextLeaf !== undefined) columns.push(["next_leaf", patch.nextLeaf]);
    if (patch.wakes !== undefined) columns.push(["wakes", patch.wakes]);
    if (patch.lastWake !== undefined) columns.push(["last_wake", patch.lastWake]);
    if (patch.loud !== undefined) columns.push(["loud", patch.loud ? 1 : 0]);
    if (patch.endedAt !== undefined) columns.push(["ended_at", patch.endedAt]);
    if (columns.length === 0) return;
    this.#db.prepare(`UPDATE iarchive_loans SET ${columns.map(([name]) => `${name} = ?`).join(", ")} WHERE id = ?`).run(...columns.map(([, value]) => value), id);
  }

  iaLoans(states?: readonly string[]): IaLoanRow[] {
    const rows = (states && states.length > 0
      ? this.#db.prepare(`SELECT * FROM iarchive_loans WHERE state IN (${states.map(() => "?").join(",")}) ORDER BY id`).all(...states)
      : this.#db.prepare("SELECT * FROM iarchive_loans ORDER BY id").all()) as Array<Record<string, number | string>>;
    return rows.map((row) => ({
      id: Number(row["id"]),
      item: String(row["item"]),
      request: String(row["request"]),
      state: String(row["state"]),
      createdAt: Number(row["created_at"]),
      expiresAt: Number(row["expires_at"]),
      heldUntil: Number(row["held_until"]),
      nextLeaf: Number(row["next_leaf"]),
      wakes: Number(row["wakes"]),
      lastWake: Number(row["last_wake"]),
      loud: Number(row["loud"]) === 1,
      endedAt: Number(row["ended_at"]),
    }));
  }

  /** Card AB1d: a loan that may still be on, for the restart gate: open, held or unconfirmed, and not yet past its hour. */
  iaLoansOpen(now: number): IaLoanRow[] {
    return this.iaLoans(["open", "held", "unconfirmed"]).filter((row) => row.expiresAt > now);
  }

  /** Card H2: when a primary host's robots.txt was last answered, and with what status. */
  homePrimaryRobots(): Array<{ host: string; readAt: number; status: number }> {
    const rows = this.#db.prepare("SELECT host, read_at, status FROM home_primary_robots ORDER BY host").all() as Array<{ host: string; read_at: number; status: number }>;
    return rows.map((row) => ({ host: row.host, readAt: row.read_at, status: row.status }));
  }

  setHomePrimaryRobots(host: string, at: number, status: number): void {
    this.#db
      .prepare("INSERT INTO home_primary_robots (host, read_at, status) VALUES (?, ?, ?) ON CONFLICT (host) DO UPDATE SET read_at = excluded.read_at, status = excluded.status")
      .run(host, at, status);
  }

  /** Card R1: a navigation a standby made on an identity, as a count key of contract section 11.5. */
  appendStandbyUse(identity: string, key: string, at: number): void {
    this.#db.prepare("INSERT INTO hold_standby_use (identity, key, at) VALUES (?, ?, ?)").run(identity, key, at);
  }

  /** Card R1: the standby use of one identity since `since`, by count key, oldest first. */
  standbyUse(identity: string, since: number): Record<string, number[]> {
    const rows = this.#db.prepare("SELECT key, at FROM hold_standby_use WHERE identity = ? AND at >= ? ORDER BY at ASC").all(identity, since) as Array<{ key: string; at: number }>;
    const out: Record<string, number[]> = {};
    for (const row of rows) (out[row.key] ??= []).push(row.at);
    return out;
  }

  /** Card RV3b: one count taken back (an attempt that was given back before its first keystroke). */
  forgetStandbyUse(identity: string, key: string, at: number): void {
    this.#db.prepare("DELETE FROM hold_standby_use WHERE rowid = (SELECT rowid FROM hold_standby_use WHERE identity = ? AND key = ? AND at = ? LIMIT 1)").run(identity, key, at);
  }

  pruneStandbyUse(before: number): number {
    return Number(this.#db.prepare("DELETE FROM hold_standby_use WHERE at < ?").run(before).changes ?? 0);
  }

  /** Older than a day is older than any limit looks at. */
  prunePacerHistory(before: number): number {
    const result = this.#db.prepare("DELETE FROM pacer_history WHERE at < ?").run(before);
    return Number(result.changes ?? 0);
  }

  /**
   * Contract section 2's 24 hour response cache, keyed on route and the
   * canonical body.
   *
   * It exists so a consumer asking the same thing twice costs the home IP one
   * page load rather than two. It also means queries are retained on the mini
   * for 24 hours, which the contract states out loud rather than leaving to be
   * discovered.
   */
  cachedResponse(key: string, now = new Date(), maxAgeMs?: number): unknown | null {
    const row = this.#db
      .prepare("SELECT response, created_at, expires_at FROM consumer_cache WHERE key = ?")
      .get(key) as { response?: string; created_at?: string; expires_at?: string } | undefined;
    if (!row?.response || !row.expires_at) return null;
    if (new Date(row.expires_at).getTime() <= now.getTime()) return null;
    /**
     * The caller's own limit, M29: no older than this, whatever the 24 hours
     * allow. `0` means fresh — nothing in the cache is that young. node2bio's
     * two captures an hour apart were the same bytes twice; a check that two
     * readings differ cannot be made against one reading served twice.
     */
    if (maxAgeMs !== undefined) {
      const created = row.created_at ? new Date(row.created_at).getTime() : Number.NaN;
      if (!(now.getTime() - created < maxAgeMs)) return null;
    }
    try {
      return JSON.parse(row.response) as unknown;
    } catch {
      return null;
    }
  }

  cacheResponse(key: string, route: string, response: unknown, ttlMs: number, now = new Date()): void {
    this.#db
      .prepare(
        "INSERT INTO consumer_cache (key, route, response, created_at, expires_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET response = excluded.response, created_at = excluded.created_at, expires_at = excluded.expires_at",
      )
      .run(
        key,
        route,
        JSON.stringify(response),
        now.toISOString(),
        new Date(now.getTime() + ttlMs).toISOString(),
      );
  }

  /**
   * §4.9: remember one linkless result's redirect, and hand back an opaque
   * name for it.
   *
   * The token is random rather than derived from the target. A derived one
   * would be shorter and would also mean that anybody who could guess the
   * target could mint themselves a token for it, which turns `resolve` into a
   * general fetch primitive; a random name can only come from a page this
   * daemon loaded.
   *
   * `ttlMs` is the answering search's own cache lifetime, passed in rather than
   * assumed here, so the two cannot drift apart — a token that outlived its
   * answer would resolve rows nobody can still see, and one that died first
   * would fail exactly when the cache was doing its job.
   */
  mintResolveToken(
    fields: { profile: string; engine: string; target: string },
    ttlMs: number,
    now = new Date(),
  ): string {
    const token = randomUUID().replace(/-/g, "");
    this.#db
      .prepare(
        "INSERT INTO resolve_tokens (token, profile, engine, target, created_at, expires_at) " +
          "VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        token,
        fields.profile,
        fields.engine,
        fields.target,
        now.toISOString(),
        new Date(now.getTime() + ttlMs).toISOString(),
      );
    return token;
  }

  /**
   * What a token stands for, or null when it is unknown or past its lifetime.
   *
   * One answer for both, because a consumer cannot act differently on them and
   * saying which would tell anybody holding a guessed token whether they had
   * guessed a real one.
   */
  resolveTarget(
    token: string,
    now = new Date(),
  ): { profile: string; engine: string; target: string } | null {
    const row = this.#db
      .prepare("SELECT profile, engine, target, expires_at FROM resolve_tokens WHERE token = ?")
      .get(token) as
      | { profile?: string; engine?: string; target?: string; expires_at?: string }
      | undefined;
    if (!row?.target || !row.profile || !row.engine || !row.expires_at) return null;
    if (new Date(row.expires_at).getTime() <= now.getTime()) return null;
    return { profile: row.profile, engine: row.engine, target: row.target };
  }

  /** Housekeeping, beside the cache whose lifetime these share. */
  forgetExpiredResolveTokens(now = new Date()): number {
    const result = this.#db
      .prepare("DELETE FROM resolve_tokens WHERE expires_at <= ?")
      .run(now.toISOString());
    return Number(result.changes ?? 0);
  }

  /** Housekeeping: the cache is a courtesy, not a record. */
  forgetExpiredResponses(now = new Date()): number {
    const result = this.#db
      .prepare("DELETE FROM consumer_cache WHERE expires_at <= ?")
      .run(now.toISOString());
    return Number(result.changes ?? 0);
  }

  /**
   * Challenges of one kind on one profile that have been closed, newest first.
   *
   * For deciding whether a wall that has just come back is one the owner
   * already declined to deal with — see `declinedBefore`. Kind is matched here
   * and the site is matched by the caller, because the registrable domain is a
   * function of the URL rather than a column.
   *
   * Bounded, because only the most recent one for a given site is ever read and
   * a profile that has seen a thousand walls should not load a thousand rows to
   * answer a question about the last.
   */
  resolvedChallenges(profile: string, kind: ChallengeKind, limit = 50): Challenge[] {
    return this.#db
      .prepare(
        "SELECT * FROM challenges WHERE profile = ? AND kind = ? AND resolved_at IS NOT NULL " +
          "ORDER BY resolved_at DESC LIMIT ?",
      )
      .all(profile, kind, limit) as unknown as Challenge[];
  }

  /**
   * Make every currently-broken engine due for a fresh check.
   *
   * What migration 013 does, here as well so it can be tested against a store
   * that has rows in it — a migration only ever runs once, on a database whose
   * contents the test cannot arrange.
   *
   * A verdict recorded under the old question is not an answer to the new one:
   * `google` was marked broken because the probe asked without
   * `accept_unlinked`, and asked with it the same page reads. Only the broken
   * ones, because a healthy row's answer is still true either way and making
   * every engine due would be traffic caused by a deploy.
   */
  makeBrokenEnginesDue(): number {
    const result = this.#db
      .prepare("UPDATE engine_health SET checked_at = '1970-01-01T00:00:00.000Z' WHERE ok = 0")
      .run();
    return Number(result.changes ?? 0);
  }

  /**
   * M20: whether an autonomous sign-in has been attempted for this profile's
   * current lapse, and what happened.
   *
   * `outcome` is `"attempted"` between writing the row and learning anything —
   * which is the state a daemon that died mid-sign-in leaves behind, and it
   * blocks another attempt exactly as a failure does. "We started and do not
   * know" must not read as "we have not started".
   */
  signInAttempt(profile: string): SignInAttempt | null {
    const row = this.#db
      .prepare(
        "SELECT profile, attempted_at, outcome, detail, env_mtime_ms, recipe_identity FROM sign_in_attempts WHERE profile = ?",
      )
      .get(profile) as
      | {
          profile: string;
          attempted_at: string;
          outcome: string;
          detail: string | null;
          env_mtime_ms: number | null;
          recipe_identity: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      profile: row.profile,
      attempted_at: row.attempted_at,
      outcome: row.outcome === "failed" || row.outcome === "attempted" || row.outcome === "checked" ? row.outcome : "failed",
      detail: row.detail,
      env_mtime_ms: row.env_mtime_ms,
      recipe_identity: row.recipe_identity,
    };
  }

  /** Card V7: this node's own first sign-in on a profile. Null times where it has not happened, or not been noted. */
  firstSignIn(profile: string): { pressed_at: string | null; worked_at: string | null } {
    const row = this.#db.prepare("SELECT pressed_at, worked_at FROM first_sign_in WHERE profile = ?").get(profile) as { pressed_at: string | null; worked_at: string | null } | undefined;
    return { pressed_at: row?.pressed_at ?? null, worked_at: row?.worked_at ?? null };
  }

  /** The first time only: a later one changes nothing. */
  noteFirstSignIn(profile: string, what: "pressed" | "worked", at = new Date()): void {
    const column = what === "pressed" ? "pressed_at" : "worked_at";
    this.#db
      .prepare(`INSERT INTO first_sign_in (profile, ${column}) VALUES (?, ?) ON CONFLICT(profile) DO UPDATE SET ${column} = COALESCE(${column}, excluded.${column})`)
      .run(profile, at.toISOString());
  }

  /** Written **before** the attempt. See migration 015. */
  recordSignInAttempt(
    profile: string,
    envMtimeMs: number | null,
    at = new Date(),
    recipeIdentity: string | null = null,
  ): void {
    this.#db
      .prepare(
        "INSERT INTO sign_in_attempts (profile, attempted_at, outcome, detail, env_mtime_ms, recipe_identity) " +
          "VALUES (?, ?, 'attempted', NULL, ?, ?) " +
          "ON CONFLICT(profile) DO UPDATE SET attempted_at = excluded.attempted_at, outcome = 'attempted', " +
          "detail = NULL, env_mtime_ms = excluded.env_mtime_ms, recipe_identity = excluded.recipe_identity",
      )
      .run(profile, at.toISOString(), envMtimeMs, recipeIdentity);
  }

  /** What the attempt hit, in the words the owner will read. */
  noteSignInFailure(profile: string, detail: string): void {
    this.#db
      .prepare("UPDATE sign_in_attempts SET outcome = 'failed', detail = ? WHERE profile = ?")
      .run(detail, profile);
  }

  /**
   * Card RA1: the attempt ended at a check (a challenge, a code, a captcha), which nothing here answers. Only the owner's own sign-in or look ends it; neither `.env`'s time
   * nor a recipe change re-arms it. The detail is kept as for any failure.
   */
  noteSignInCheck(profile: string, detail: string): void {
    this.#db.prepare("UPDATE sign_in_attempts SET outcome = 'checked', detail = ? WHERE profile = ?").run(detail, profile);
  }

  /**
   * The lapse is over: a sign-in worked, the owner resolved a challenge on
   * this profile themselves, or they changed .env. Deleting the row rather than
   * marking it is deliberate — absent means "nothing is stopping an attempt",
   * which is the only state a missing row could sensibly mean.
   */
  clearSignInAttempt(profile: string): void {
    this.#db.prepare("DELETE FROM sign_in_attempts WHERE profile = ?").run(profile);
  }

  /**
   * Replace a challenge's title, M20.
   *
   * The attention row is what the owner reads, and after an autonomous
   * sign-in attempt it should say which wall the attempt hit rather than what
   * the page was called when the challenge was raised.
   */
  retitleChallenge(id: string, title: string): void {
    this.#db.prepare("UPDATE challenges SET title = ? WHERE id = ?").run(title, id);
  }
  /**
   * Point an open challenge at another page — the one a sign-in recipe handed
   * over on — so the live view opens where the owner's step actually is.
   */
  repointChallenge(id: string, url: string): void {
    this.#db.prepare("UPDATE challenges SET url = ? WHERE id = ? AND resolved_at IS NULL").run(url, id);
  }


  /**
   * M21: what is known about whether this profile's session survives a stop.
   *
   * Counts only. See migration 016 for why a value never comes near this table.
   */
  sleepCheck(profile: string): CookieShape | null {
    const row = this.#db
      .prepare(
        "SELECT checked_at, total, session, verified_at, after_navigation FROM sleep_checks WHERE profile = ?",
      )
      .get(profile) as
      | {
          checked_at: string;
          total: number;
          session: number;
          verified_at: string | null;
          after_navigation: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      checked_at: row.checked_at,
      total: row.total,
      session: row.session,
      verified_at: row.verified_at,
      // NULL is "we do not know", which is what every row written before
      // migration 017 is, and it grants nothing. See `CookieShape`.
      after_navigation: row.after_navigation === null ? null : row.after_navigation === 1,
      // The one fact `maySleep` reads off the keep-alive; see `CookieShape`.
      keepalive_result: this.keepalive(profile).last_result,
    };
  }

  recordSleepCheck(
    profile: string,
    shape: { checked_at: string; total: number; session: number; after_navigation?: boolean | null },
  ): void {
    const navigated = shape.after_navigation === null || shape.after_navigation === undefined
      ? null
      : shape.after_navigation
        ? 1
        : 0;
    this.#db
      .prepare(
        "INSERT INTO sleep_checks (profile, checked_at, total, session, verified_at, after_navigation) " +
          "VALUES (?, ?, ?, ?, NULL, ?) " +
          "ON CONFLICT(profile) DO UPDATE SET checked_at = excluded.checked_at, total = excluded.total, " +
          "session = excluded.session, after_navigation = excluded.after_navigation",
      )
      .run(profile, shape.checked_at, shape.total, shape.session, navigated);
  }

  /**
   * The profiles that are asleep, M21. See migration 018.
   *
   * Presence is the state: a row exists while the profile is sleeping and is
   * deleted when it wakes, so there is no third value to get wrong.
   */
  sleepingProfiles(): Array<{ profile: string; since: string; reason: string }> {
    return this.#db
      .prepare("SELECT profile, since, reason FROM sleeping ORDER BY profile")
      .all() as Array<{ profile: string; since: string; reason: string }>;
  }

  markSleeping(profile: string, reason: string, at = new Date()): void {
    this.#db
      .prepare(
        "INSERT INTO sleeping (profile, since, reason) VALUES (?, ?, ?) " +
          "ON CONFLICT(profile) DO UPDATE SET since = excluded.since, reason = excluded.reason",
      )
      .run(profile, at.toISOString(), reason);
  }

  clearSleeping(profile: string): void {
    this.#db.prepare("DELETE FROM sleeping WHERE profile = ?").run(profile);
  }

  /* ---------- bmoreTGIF, M40 (migration 030) ---------- */

  /** A weekend's assembly begins, and who started it; its row id. */
  startBmoretgifRun(friday: string, why: string, at = new Date(), startedBy: string | null = null): number {
    const result = this.#db
      .prepare("INSERT INTO bmoretgif_runs (friday, started, state, why, started_by) VALUES (?, ?, 'running', ?, ?)")
      .run(friday, at.toISOString(), why, startedBy);
    return Number(result.lastInsertRowid);
  }

  /** And ends: its state, why if it failed, the published URLs when there are any, its counts. */
  finishBmoretgifRun(
    id: number,
    end: { state: "ok" | "failed" | "degraded" | "draft"; reason?: string | null; docUrl?: string | null; pdfUrl?: string | null; counts?: Record<string, unknown> | null },
    at = new Date(),
  ): void {
    this.#db
      .prepare("UPDATE bmoretgif_runs SET finished = ?, state = ?, reason = ?, doc_url = COALESCE(?, doc_url), pdf_url = COALESCE(?, pdf_url), counts = ? WHERE id = ?")
      .run(at.toISOString(), end.state, end.reason ?? null, end.docUrl ?? null, end.pdfUrl ?? null, end.counts ? JSON.stringify(end.counts) : null, id);
  }

  /**
   * The registry's addresses with their tracking parameters taken off, once (the manager's ruling on run 49: T4Tfest's
   * `?aff=` made a second row of one happening). `clean` is collation's own `withoutTracking`, passed in so the store
   * does not import collation. Every happening whose primary_url or ticket_url `clean` changes, as id, field, before
   * and after; with `write`, rewritten in one transaction that refuses to commit unless it changed exactly those.
   */
  stripBmoretgifTrackingUrls(clean: (url: string) => string, options: { write?: boolean } = {}): { id: number; field: "primary_url" | "ticket_url"; before: string; after: string }[] {
    const rows = this.#db.prepare("SELECT id, primary_url, ticket_url FROM bmoretgif_happenings WHERE primary_url IS NOT NULL OR ticket_url IS NOT NULL ORDER BY id").all() as {
      id: number;
      primary_url: string | null;
      ticket_url: string | null;
    }[];
    const changes: { id: number; field: "primary_url" | "ticket_url"; before: string; after: string }[] = [];
    for (const row of rows) {
      for (const field of ["primary_url", "ticket_url"] as const) {
        const before = row[field];
        if (!before) continue;
        const after = clean(before);
        if (after !== before) changes.push({ id: row.id, field, before, after });
      }
    }
    if (!options.write || changes.length === 0) return changes;
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      let changed = 0;
      for (const change of changes) {
        // Only where it still reads as it did a moment ago: a make writing meanwhile wins, and the count says so.
        changed += Number(this.#db.prepare(`UPDATE bmoretgif_happenings SET ${change.field} = ? WHERE id = ? AND ${change.field} = ?`).run(change.after, change.id, change.before).changes);
      }
      if (changed !== changes.length) throw new Error(`changed ${changed} of ${changes.length} addresses; nothing written`);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return changes;
  }

  /**
   * Merge counts into a finished run's, keeping the others (the manager's card on run 46): a manual promote records
   * what its registry write did, as an automatic one does through the run's finish. A key given null is removed.
   */
  mergeBmoretgifRunCounts(id: number, patch: Record<string, unknown>): void {
    this.#db.prepare("UPDATE bmoretgif_runs SET counts = json_patch(COALESCE(counts, '{}'), ?) WHERE id = ?").run(JSON.stringify(patch), id);
  }

  /** The published issue's URLs, set on the weekend's latest run when publishing is its own step. */
  setBmoretgifPublished(id: number, docUrl: string, pdfUrl: string): void {
    this.#db.prepare("UPDATE bmoretgif_runs SET doc_url = ?, pdf_url = ? WHERE id = ?").run(docUrl, pdfUrl, id);
  }

  /** The latest run, of a weekend or of any. */
  latestBmoretgifRun(friday?: string): BmoretgifRun | null {
    const row = (
      friday === undefined
        ? this.#db.prepare(`SELECT ${BMORETGIF_COLUMNS} FROM bmoretgif_runs ORDER BY id DESC LIMIT 1`).get()
        : this.#db.prepare(`SELECT ${BMORETGIF_COLUMNS} FROM bmoretgif_runs WHERE friday = ? ORDER BY id DESC LIMIT 1`).get(friday)
    ) as (Omit<BmoretgifRun, "counts"> & { counts: string | null }) | undefined;
    return row ? { ...row, counts: row.counts ? (JSON.parse(row.counts) as Record<string, unknown>) : null } : null;
  }

  /** The latest run that assembled the issue issue.json holds, of a weekend or of any: state ok. */
  latestOkBmoretgifRun(friday?: string): BmoretgifRun | null {
    const row = (
      friday === undefined
        ? this.#db.prepare(`SELECT ${BMORETGIF_COLUMNS} FROM bmoretgif_runs WHERE state = 'ok' ORDER BY id DESC LIMIT 1`).get()
        : this.#db.prepare(`SELECT ${BMORETGIF_COLUMNS} FROM bmoretgif_runs WHERE friday = ? AND state = 'ok' ORDER BY id DESC LIMIT 1`).get(friday)
    ) as (Omit<BmoretgifRun, "counts"> & { counts: string | null }) | undefined;
    return row ? { ...row, counts: row.counts ? (JSON.parse(row.counts) as Record<string, unknown>) : null } : null;
  }

  /** The latest runs of any weekend, newest first. */
  recentBmoretgifRuns(limit = 50): BmoretgifRun[] {
    return (this.#db.prepare(`SELECT ${BMORETGIF_COLUMNS} FROM bmoretgif_runs ORDER BY id DESC LIMIT ?`).all(limit) as unknown as (Omit<BmoretgifRun, "counts"> & { counts: string | null })[]).map((row) => ({
      ...row,
      counts: row.counts ? (JSON.parse(row.counts) as Record<string, unknown>) : null,
    }));
  }

  /** A weekend's runs, newest first. */
  bmoretgifRunsOn(friday: string): BmoretgifRun[] {
    return (this.#db.prepare(`SELECT ${BMORETGIF_COLUMNS} FROM bmoretgif_runs WHERE friday = ? ORDER BY id DESC`).all(friday) as unknown as (Omit<BmoretgifRun, "counts"> & { counts: string | null })[]).map((row) => ({
      ...row,
      counts: row.counts ? (JSON.parse(row.counts) as Record<string, unknown>) : null,
    }));
  }

  /** Whether this weekend has been attempted at all: the catch-up's question. A draft is not an attempt at the issue. */
  bmoretgifAttempted(friday: string): boolean {
    return this.#db.prepare("SELECT 1 FROM bmoretgif_runs WHERE friday = ? AND state != 'draft' LIMIT 1").get(friday) !== undefined;
  }

  /** A draft kept: its run finished as a draft, and the row that says what it read (migration 036). */
  addBmoretgifDraft(draft: Omit<BmoretgifDraft, "made_at" | "promoted_at">, at = new Date()): void {
    this.#db
      .prepare("INSERT INTO bmoretgif_drafts (run_id, friday, sources, fresh, pictures, made_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(draft.run_id, draft.friday, JSON.stringify(draft.sources), draft.fresh ? 1 : 0, draft.pictures, at.toISOString());
  }

  bmoretgifDraft(runId: number): BmoretgifDraft | null {
    const row = this.#db.prepare("SELECT run_id, friday, sources, fresh, pictures, made_at, promoted_at FROM bmoretgif_drafts WHERE run_id = ?").get(runId) as DraftRow | undefined;
    return row ? draftOf(row) : null;
  }

  /**
   * A make made the issue (plans d4ec37c, 8f7e06c): a draft marked promoted, its run ok (a draft's, or a make set
   * aside), and every later ok run of its Friday set aside, so it is the run issue.json is from. The runs set aside.
   */
  promoteBmoretgifMake(runId: number, at = new Date()): number[] {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("UPDATE bmoretgif_drafts SET promoted_at = ? WHERE run_id = ?").run(at.toISOString(), runId);
      this.#db.prepare("UPDATE bmoretgif_runs SET state = 'ok', reason = NULL WHERE id = ? AND state IN ('draft', 'degraded')").run(runId);
      // Every later ok run of its Friday set aside (plan 8f7e06c): the weekend's latest ok run is the issue.
      const later = (this.#db.prepare("SELECT id FROM bmoretgif_runs WHERE friday = (SELECT friday FROM bmoretgif_runs WHERE id = ?) AND id > ? AND state = 'ok' ORDER BY id").all(runId, runId) as { id: number }[]).map((row) => row.id);
      const setAside = this.#db.prepare("UPDATE bmoretgif_runs SET state = 'degraded', reason = ? WHERE id = ?");
      for (const id of later) setAside.run(`set aside: run ${runId} promoted back over it`, id);
      this.#db.exec("COMMIT");
      return later;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** A publish kept for the history (migration 037); its id. */
  addBmoretgifPublish(publish: Omit<BmoretgifPublish, "id" | "at">, at = new Date()): number {
    return Number(
      this.#db
        .prepare("INSERT INTO bmoretgif_publishes (friday, at, doc_url, pdf_url, issue_hash, preview_n) VALUES (?, ?, ?, ?, ?, ?)")
        .run(publish.friday, at.toISOString(), publish.doc_url, publish.pdf_url, publish.issue_hash, publish.preview_n).lastInsertRowid,
    );
  }

  /** The publishes, of a weekend or of all, newest first. */
  bmoretgifPublishes(friday?: string, limit = 50): BmoretgifPublish[] {
    const columns = "id, friday, at, doc_url, pdf_url, issue_hash, preview_n";
    return (
      friday === undefined
        ? this.#db.prepare(`SELECT ${columns} FROM bmoretgif_publishes ORDER BY at DESC, id DESC LIMIT ?`).all(limit)
        : this.#db.prepare(`SELECT ${columns} FROM bmoretgif_publishes WHERE friday = ? ORDER BY at DESC, id DESC LIMIT ?`).all(friday, limit)
    ) as unknown as BmoretgifPublish[];
  }

  /** A weekend's drafts, newest first. */
  bmoretgifDraftsOn(friday: string): BmoretgifDraft[] {
    return (
      this.#db.prepare("SELECT run_id, friday, sources, fresh, pictures, made_at, promoted_at FROM bmoretgif_drafts WHERE friday = ? ORDER BY run_id DESC").all(friday) as unknown as DraftRow[]
    ).map(draftOf);
  }

  /** A run left running by a daemon that stopped is not running; called at start. */
  abandonBmoretgifRuns(at = new Date()): number {
    const result = this.#db
      .prepare("UPDATE bmoretgif_runs SET state = 'abandoned', reason = 'the daemon stopped during the run', finished = ? WHERE state = 'running'")
      .run(at.toISOString());
    return Number(result.changes);
  }

  /** Where a source's listings were last found, for the calendar locator; null when never. */
  bmoretgifSourceNav(source: string): { source: string; url: string; signature: string; last_ok: string } | null {
    return (
      (this.#db.prepare("SELECT source, url, signature, last_ok FROM bmoretgif_source_nav WHERE source = ?").get(source) as
        | { source: string; url: string; signature: string; last_ok: string }
        | undefined) ?? null
    );
  }

  /**
   * Worker two's `SourceNav` over the table, M40: what the calendar locator
   * remembers per source survives a restart. The signature is the locator's
   * own object, kept as JSON.
   */
  bmoretgifNav(): SourceNav {
    return {
      get: (source) => {
        const row = this.bmoretgifSourceNav(source);
        if (!row) return null;
        try {
          return { url: row.url, signature: JSON.parse(row.signature) as NavMemory["signature"], lastOk: row.last_ok };
        } catch {
          return null;
        }
      },
      set: (source, memory) => this.setBmoretgifSourceNav(source, memory.url, JSON.stringify(memory.signature), new Date(memory.lastOk)),
    };
  }

  setBmoretgifSourceNav(source: string, url: string, signature: string, at = new Date()): void {
    this.#db
      .prepare(
        "INSERT INTO bmoretgif_source_nav (source, url, signature, last_ok) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(source) DO UPDATE SET url = excluded.url, signature = excluded.signature, last_ok = excluded.last_ok",
      )
      .run(source, url, signature, at.toISOString());
  }

  /** A venue's place, by its normalised address, migration 031; null when never asked. */
  bmoretgifPlace(address: string): BmoretgifPlace | null {
    return (this.#db.prepare(`SELECT ${PLACE_COLUMNS} FROM bmoretgif_places WHERE address = ?`).get(address) as BmoretgifPlace | undefined) ?? null;
  }

  /** Every places row one Google place is, whichever query found it (run 38: the zoo is four rows, one place). */
  bmoretgifPlaceIdsByGooglePlace(googlePlaceId: string): number[] {
    return (this.#db.prepare(`SELECT id FROM bmoretgif_places WHERE google_place_id = ? ORDER BY id`).all(googlePlaceId) as { id: number }[]).map((row) => row.id);
  }

  /** Every place with coordinates, for filling a card's coords where its issue has none (plan e057b71); or the next `limit` of them after an id. */
  bmoretgifPlacesWithCoordinates(after = 0, limit = -1): BmoretgifPlace[] {
    return this.#db.prepare(`SELECT ${PLACE_COLUMNS} FROM bmoretgif_places WHERE lat IS NOT NULL AND lon IS NOT NULL AND id > ? ORDER BY id LIMIT ?`).all(after, limit) as unknown as BmoretgifPlace[];
  }

  bmoretgifPlaceById(id: number): BmoretgifPlace | null {
    return (this.#db.prepare(`SELECT ${PLACE_COLUMNS} FROM bmoretgif_places WHERE id = ?`).get(id) as BmoretgifPlace | undefined) ?? null;
  }

  /** Keep what the geocoder said about an address, replacing what it said before; the row's id. */
  saveBmoretgifPlace(place: Omit<BmoretgifPlace, "id" | "matched_at" | PlacesFields> & Partial<Pick<BmoretgifPlace, PlacesFields>>, at = new Date()): number {
    this.#db
      .prepare(
        "INSERT INTO bmoretgif_places (address, state, matched_address, lat, lon, geoid, matched_at, source, name, formatted_address, google_place_id, maps_url, website) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(address) DO UPDATE SET state = excluded.state, matched_address = excluded.matched_address, " +
          "lat = excluded.lat, lon = excluded.lon, geoid = excluded.geoid, matched_at = excluded.matched_at, source = excluded.source, " +
          "name = excluded.name, formatted_address = excluded.formatted_address, google_place_id = excluded.google_place_id, maps_url = excluded.maps_url, website = excluded.website",
      )
      .run(
        place.address,
        place.state,
        place.matched_address,
        place.lat,
        place.lon,
        place.geoid,
        at.toISOString(),
        place.source ?? "census",
        place.name ?? null,
        place.formatted_address ?? null,
        place.google_place_id ?? null,
        place.maps_url ?? null,
        place.website ?? null,
      );
    return this.bmoretgifPlace(place.address)!.id;
  }

  /** The Google places whose kept rows have no website yet, each once: what the one-time backfill asks Places about. */
  bmoretgifGooglePlacesWithoutWebsite(): string[] {
    return (
      this.#db.prepare("SELECT DISTINCT google_place_id FROM bmoretgif_places WHERE state = 'placed' AND google_place_id IS NOT NULL AND website IS NULL ORDER BY google_place_id").all() as {
        google_place_id: string;
      }[]
    ).map((row) => row.google_place_id);
  }

  /**
   * The one-time backfill of migration 043 (plan 5536755): each Google place's website, as Places Details answered, on
   * every kept row of that place still without one. The rows it would set; written only with `write`, in one
   * transaction that writes nothing unless every row still reads as it did (no website yet, the same place).
   */
  backfillBmoretgifPlaceWebsites(websites: Record<string, string>, options: { write?: boolean } = {}): { id: number; google_place_id: string; website: string }[] {
    const rows = this.#db.prepare("SELECT id, google_place_id FROM bmoretgif_places WHERE state = 'placed' AND google_place_id IS NOT NULL AND website IS NULL ORDER BY id").all() as {
      id: number;
      google_place_id: string;
    }[];
    const changes = rows.flatMap((row) => (Object.hasOwn(websites, row.google_place_id) && websites[row.google_place_id] ? [{ ...row, website: websites[row.google_place_id]! }] : []));
    if (!options.write || changes.length === 0) return changes;
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      let changed = 0;
      for (const change of changes) {
        // Only where it still reads as it did a moment ago: a lookup keeping a website meanwhile wins, and the count says so.
        changed += Number(
          this.#db.prepare("UPDATE bmoretgif_places SET website = ? WHERE id = ? AND google_place_id = ? AND website IS NULL").run(change.website, change.id, change.google_place_id).changes,
        );
      }
      if (changed !== changes.length) throw new Error(`changed ${changed} of ${changes.length} places; nothing written`);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return changes;
  }

  /** A Drive folder's id, kept by its path of names (migration 034). */
  bmoretgifDriveFolder(path: string): string | null {
    return (this.#db.prepare("SELECT id FROM bmoretgif_drive_folders WHERE path = ?").get(path) as { id: string } | undefined)?.id ?? null;
  }

  setBmoretgifDriveFolder(path: string, id: string, at = new Date()): void {
    this.#db
      .prepare("INSERT INTO bmoretgif_drive_folders (path, id, found_at) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET id = excluded.id, found_at = excluded.found_at")
      .run(path, id, at.toISOString());
  }

  forgetBmoretgifDriveFolder(path: string): void {
    this.#db.prepare("DELETE FROM bmoretgif_drive_folders WHERE path = ?").run(path);
  }

  /* ---------- bmoreTGIF's registry, M40 v2 (migration 032) ---------- */

  addBmoretgifHappening(row: Omit<BmoretgifHappening, "id">): number {
    const result = this.#db
      .prepare(
        "INSERT INTO bmoretgif_happenings (sponsor_host, title, first_seen, last_seen, kind, primary_url, ticket_url, youtube_url, place_id, decided_by, notes) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(row.sponsor_host, row.title, row.first_seen, row.last_seen, row.kind, row.primary_url, row.ticket_url, row.youtube_url, row.place_id, row.decided_by, row.notes);
    return Number(result.lastInsertRowid);
  }

  /** Change a happening; last_seen only ever moves later, first_seen only earlier. */
  updateBmoretgifHappening(id: number, patch: Partial<Omit<BmoretgifHappening, "id">>): void {
    const current = this.bmoretgifHappening(id);
    if (!current) throw new Error(`there is no happening ${id}`);
    const next = { ...current, ...patch };
    next.first_seen = patch.first_seen && patch.first_seen < current.first_seen ? patch.first_seen : current.first_seen;
    next.last_seen = patch.last_seen && patch.last_seen > current.last_seen ? patch.last_seen : current.last_seen;
    this.#db
      .prepare(
        "UPDATE bmoretgif_happenings SET sponsor_host = ?, title = ?, first_seen = ?, last_seen = ?, kind = ?, primary_url = ?, ticket_url = ?, " +
          "youtube_url = ?, place_id = ?, decided_by = ?, notes = ? WHERE id = ?",
      )
      .run(next.sponsor_host, next.title, next.first_seen, next.last_seen, next.kind, next.primary_url, next.ticket_url, next.youtube_url, next.place_id, next.decided_by, next.notes, id);
  }

  bmoretgifHappening(id: number): BmoretgifHappening | null {
    return (this.#db.prepare(`SELECT ${HAPPENING_COLUMNS} FROM bmoretgif_happenings WHERE id = ?`).get(id) as BmoretgifHappening | undefined) ?? null;
  }

  /** A sponsor's happenings, most recently seen first: blocking, and the history "standing" is judged on. */
  bmoretgifHappeningsByHost(host: string): BmoretgifHappening[] {
    return this.#db
      .prepare(`SELECT ${HAPPENING_COLUMNS} FROM bmoretgif_happenings WHERE sponsor_host = ? ORDER BY last_seen DESC, id DESC`)
      .all(host.toLowerCase()) as unknown as BmoretgifHappening[];
  }

  /** The happenings at any of these places rows, the most recently seen first (standing's history by venue, run 42's Swing Night). */
  bmoretgifHappeningsAtPlaces(placeIds: readonly number[]): BmoretgifHappening[] {
    if (placeIds.length === 0) return [];
    return this.#db
      .prepare(`SELECT ${HAPPENING_COLUMNS} FROM bmoretgif_happenings WHERE place_id IN (${placeIds.map(() => "?").join(", ")}) ORDER BY last_seen DESC, id DESC`)
      .all(...placeIds) as unknown as BmoretgifHappening[];
  }

  /**
   * Keep a happening's repeat rule, replacing the one it had (migration 044). Its weekdays are kept in Mon..Sun order,
   * each once; a day that is not one of them, a time that is not HH:MM, a since or through that is not a date, or an
   * except that is not months as "Jan-Mar" or "Jan,Feb" is refused.
   */
  saveBmoretgifRepeat(happeningId: number, repeat: Omit<BmoretgifRepeat, "happening_id" | "updated_at">, at = new Date()): void {
    const unknown = repeat.weekdays.filter((day) => !BMORETGIF_WEEKDAYS.includes(day));
    if (unknown.length > 0) throw new Error(`a repeat's weekdays are Mon..Sun, not ${unknown.join(", ")}`);
    if (repeat.time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(repeat.time)) throw new Error(`a repeat's time is HH:MM, not ${repeat.time}`);
    for (const field of ["since", "through"] as const) {
      const date = repeat[field];
      if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`a repeat's ${field} is YYYY-MM-DD, not ${date}`);
    }
    if (repeat.except !== null && !EXCEPT_MONTHS.test(repeat.except)) throw new Error(`a repeat's except is months as "Jan-Mar" or "Jan,Feb", not ${repeat.except}`);
    const weekdays = BMORETGIF_WEEKDAYS.filter((day) => repeat.weekdays.includes(day));
    const values: Record<(typeof REPEAT_FIELDS)[number], string | number | null> = {
      ...repeat,
      happening_id: happeningId,
      weekdays: JSON.stringify(weekdays),
      link_alive: repeat.link_alive === null ? null : repeat.link_alive ? 1 : 0,
      updated_at: at.toISOString(),
    };
    this.#db
      .prepare(
        `INSERT INTO bmoretgif_repeats (${REPEAT_COLUMNS}) VALUES (${REPEAT_FIELDS.map(() => "?").join(", ")}) ` +
          `ON CONFLICT(happening_id) DO UPDATE SET ${REPEAT_FIELDS.filter((field) => field !== "happening_id").map((field) => `"${field}" = excluded."${field}"`).join(", ")}`,
      )
      .run(...REPEAT_FIELDS.map((field) => values[field]));
  }

  /** A happening's repeat rule; null when it has none. */
  bmoretgifRepeat(happeningId: number): BmoretgifRepeat | null {
    const row = this.#db.prepare(`SELECT ${REPEAT_COLUMNS} FROM bmoretgif_repeats WHERE happening_id = ?`).get(happeningId) as RepeatRow | undefined;
    return row ? repeatOf(row) : null;
  }

  /** Every repeat rule with its happening, or those falling on any of these weekdays; by happening id. */
  bmoretgifRepeatsOn(weekdays?: readonly BmoretgifWeekday[]): (BmoretgifRepeat & { happening: BmoretgifHappening })[] {
    const days = weekdays ? [...new Set(weekdays)] : null;
    if (days?.length === 0) return [];
    const happeningFields = HAPPENING_COLUMNS.split(", ");
    const aliased = (prefix: string, fields: readonly string[]) => fields.map((field) => `${prefix}."${field}" AS ${prefix}_${field}`).join(", ");
    const rows = this.#db
      .prepare(
        `SELECT ${aliased("r", REPEAT_FIELDS)}, ${aliased("h", happeningFields)} FROM bmoretgif_repeats AS r JOIN bmoretgif_happenings AS h ON h.id = r.happening_id` +
          (days ? ` WHERE EXISTS (SELECT 1 FROM json_each(r.weekdays) WHERE value IN (${days.map(() => "?").join(", ")}))` : "") +
          " ORDER BY r.happening_id",
      )
      .all(...(days ?? [])) as Record<string, unknown>[];
    const pick = (row: Record<string, unknown>, prefix: string, fields: readonly string[]) => Object.fromEntries(fields.map((field) => [field, row[`${prefix}_${field}`]]));
    return rows.map((row) => ({ ...repeatOf(pick(row, "r", REPEAT_FIELDS) as RepeatRow), happening: pick(row, "h", happeningFields) as unknown as BmoretgifHappening }));
  }

  /** The happenings of this title, its letters' case aside, the most recently seen first. */
  bmoretgifHappeningsTitled(title: string): BmoretgifHappening[] {
    return this.#db.prepare(`SELECT ${HAPPENING_COLUMNS} FROM bmoretgif_happenings WHERE lower(title) = lower(?) ORDER BY last_seen DESC, id DESC`).all(title) as unknown as BmoretgifHappening[];
  }

  /** The happenings whose title, lowered, is LIKE this pattern, the most recently seen first (a looser fetch for a caller's own key). */
  bmoretgifHappeningsTitledLike(pattern: string): BmoretgifHappening[] {
    return this.#db.prepare(`SELECT ${HAPPENING_COLUMNS} FROM bmoretgif_happenings WHERE lower(title) LIKE ? ORDER BY last_seen DESC, id DESC`).all(pattern) as unknown as BmoretgifHappening[];
  }

  /** The happening whose primary or ticket address this is: the deterministic block. */
  bmoretgifHappeningByUrl(url: string): BmoretgifHappening | null {
    return (
      (this.#db
        .prepare(`SELECT ${HAPPENING_COLUMNS} FROM bmoretgif_happenings WHERE primary_url = ? OR ticket_url = ? ORDER BY last_seen DESC, id DESC LIMIT 1`)
        .get(url, url) as BmoretgifHappening | undefined) ?? null
    );
  }

  addBmoretgifListing(row: Omit<BmoretgifListing, "id">): number {
    const result = this.#db
      .prepare('INSERT INTO bmoretgif_listings (happening_id, friday, source, url, excerpt, start, "end", evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.happening_id, row.friday, row.source, row.url, row.excerpt, row.start, row.end, row.evidence);
    return Number(result.lastInsertRowid);
  }

  /** A happening's sightings, oldest first: the history the model is shown. */
  bmoretgifListingsFor(happeningId: number): BmoretgifListing[] {
    return this.#db.prepare(`SELECT ${LISTING_COLUMNS} FROM bmoretgif_listings WHERE happening_id = ? ORDER BY friday, id`).all(happeningId) as unknown as BmoretgifListing[];
  }

  bmoretgifListingsOn(friday: string): BmoretgifListing[] {
    return this.#db.prepare(`SELECT ${LISTING_COLUMNS} FROM bmoretgif_listings WHERE friday = ? ORDER BY id`).all(friday) as unknown as BmoretgifListing[];
  }

  /**
   * A run's canonical set for one Friday, in one transaction (the manager's
   * ruling, plan 0e3f35b): that Friday's listings of every happening not
   * decided by the archive are deleted, then each happening of the set is
   * patched (with an id) or added and its listings written. A happening left
   * with no listing at all afterwards, the archive's aside, was the last run's
   * own and is deleted too, so a re-run of the same Friday leaves no orphans,
   * unless a live `happening` preference names it; an edit made on it keeps
   * its card key and loses the reference (migration 035). Every listing must
   * be on that Friday. The ids, in the set's order.
   *
   * `reread` (plan 316f530): the sources this make re-read and found covering
   * the weekend. Given, only their listings are replaced; a listing of a
   * source not re-read (walled, failed, or outside a subset make) stays, as
   * its happening does.
   */
  replaceBmoretgifListingsOn(
    friday: string,
    set: readonly BmoretgifRunHappening[],
    options: { reread?: readonly string[] } = {},
  ): { ids: number[]; deleted: number; orphans: number; listings: number } {
    for (const entry of set) {
      for (const listing of entry.listings) {
        if (listing.friday !== friday) throw new Error(`a listing on ${listing.friday} is not on ${friday}`);
      }
    }
    this.#db.exec("BEGIN");
    try {
      // Only the re-read sources' listings, when the make says which (plan 316f530); every run listing otherwise.
      const reread = options.reread ? [...new Set(options.reread)] : null;
      const bySource = reread ? ` AND l.source IN (${reread.map(() => "?").join(", ") || "NULL"})` : "";
      const touched = (
        this.#db
          .prepare(
            "SELECT DISTINCT l.happening_id AS id FROM bmoretgif_listings l JOIN bmoretgif_happenings h ON h.id = l.happening_id " +
              `WHERE l.friday = ? AND h.decided_by != 'archive'${bySource}`,
          )
          .all(friday, ...(reread ?? [])) as { id: number }[]
      ).map((r) => r.id);
      const deleted = Number(
        this.#db
          .prepare(
            `DELETE FROM bmoretgif_listings AS l WHERE l.friday = ? AND l.happening_id IN (SELECT id FROM bmoretgif_happenings WHERE decided_by != 'archive')${bySource}`,
          )
          .run(friday, ...(reread ?? [])).changes,
      );
      const ids: number[] = [];
      let listings = 0;
      for (const entry of set) {
        let id = entry.id;
        if (id !== undefined && this.bmoretgifHappening(id)) this.updateBmoretgifHappening(id, entry.row);
        else id = this.addBmoretgifHappening(entry.row);
        for (const listing of entry.listings) {
          this.addBmoretgifListing({ ...listing, happening_id: id });
          listings += 1;
        }
        ids.push(id);
      }
      let orphans = 0;
      const orphan = this.#db.prepare(
        // A row the record seeded stays too, as the archive's does (plan e4b7965): its listing is a sighting, not its life.
        "DELETE FROM bmoretgif_happenings WHERE id = ? AND decided_by NOT IN ('archive', 'record') AND NOT EXISTS (SELECT 1 FROM bmoretgif_listings WHERE happening_id = ?) " +
          // A happening a live preference names stays (plan 81890c9); an edit's reference is cleared instead.
          "AND NOT EXISTS (SELECT 1 FROM bmoretgif_preferences WHERE key_kind = 'happening' AND \"key\" = ? AND retired_at IS NULL) " +
          // One the record's rule was saved on stays, whoever decided it (plan 1858926): the seed adopted it.
          "AND NOT EXISTS (SELECT 1 FROM bmoretgif_repeats WHERE happening_id = ? AND decided_by = 'record')",
      );
      for (const id of touched) orphans += Number(orphan.run(id, id, String(id), id).changes);
      this.#db.exec("COMMIT");
      return { ids, deleted, orphans, listings };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /* ---------- bmoreTGIF's editable stage, M40 (migration 035) ---------- */

  /**
   * Keep an owner's edit, and supersede the live edits of the same group
   * on the same card and Friday (include and exclude are one group). The same
   * card is the same happening when both have one, else the same card key
   * (plan 81890c9). A prompt edit needs its prompt and material hash; a
   * section or duplicate edit needs the happening. The new edit's id.
   */
  addBmoretgifEdit(edit: BmoretgifEditInput, at = new Date()): number {
    this.#db.exec("BEGIN");
    try {
      const id = this.#insertEdit(edit, at);
      this.#db.exec("COMMIT");
      return id;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * An edit and the preference the owner asked it to leave ("always", plan
   * 7e02b60), in one transaction: both kept, or neither. Their ids.
   */
  addBmoretgifEditRemembering(
    edit: BmoretgifEditInput,
    remember: Pick<BmoretgifPreference, "key_kind" | "key" | "rule"> & { value?: unknown },
    at = new Date(),
  ): { edit: number; preference: number } {
    this.#db.exec("BEGIN");
    try {
      const id = this.#insertEdit(edit, at);
      const preference = this.addBmoretgifPreference({ ...remember, edit_id: id }, at);
      this.#db.exec("COMMIT");
      return { edit: id, preference };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The insert and its supersession, for a caller already in a transaction. */
  #insertEdit(edit: BmoretgifEditInput, at: Date): number {
    if (!(BMORETGIF_EDIT_KINDS as readonly string[]).includes(edit.kind)) throw new Error(`"${edit.kind}" is not an edit kind`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(edit.friday)) throw new Error(`"${edit.friday}" is not a Friday`);
    if (!BMORETGIF_CARD_KEY.test(edit.card_key)) throw new Error(`"${edit.card_key}" is not a card key`);
    if (edit.kind === "prompt" && (!edit.prompt || !edit.material_hash)) throw new Error("a prompt edit needs its prompt and the hash of its material");
    if (BMORETGIF_EDIT_NEEDS_HAPPENING.includes(edit.kind) && edit.happening_id === null) throw new Error(`a ${edit.kind} edit needs the card's registry happening`);
    const group = edit.kind === "include" || edit.kind === "exclude" ? ["include", "exclude"] : [edit.kind];
    const id = Number(
      this.#db
        .prepare(
          'INSERT INTO bmoretgif_edits (happening_id, friday, card_key, kind, control, prompt, material_hash, "before", "after", at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          edit.happening_id,
          edit.friday,
          edit.card_key,
          edit.kind,
          edit.control ? JSON.stringify(edit.control) : null,
          edit.prompt ?? null,
          edit.material_hash ?? null,
          JSON.stringify(edit.before),
          JSON.stringify(edit.after),
          at.toISOString(),
        ).lastInsertRowid,
    );
    this.#db
      .prepare(
        `UPDATE bmoretgif_edits SET superseded_by = ? WHERE id != ? AND friday = ? AND kind IN (${group.map(() => "?").join(", ")}) ` +
          "AND superseded_by IS NULL AND retired_at IS NULL " +
          "AND (happening_id = ? OR (card_key = ? AND (happening_id IS NULL OR ? IS NULL)))",
      )
      .run(id, id, edit.friday, ...group, edit.happening_id, edit.card_key, edit.happening_id);
    return id;
  }

  bmoretgifEdit(id: number): BmoretgifEdit | null {
    const row = this.#db.prepare(`SELECT ${EDIT_COLUMNS} FROM bmoretgif_edits WHERE id = ?`).get(id) as EditRow | undefined;
    return row ? editOf(row) : null;
  }

  /** A Friday's live edits (neither superseded nor retired), oldest first. */
  bmoretgifEditsOn(friday: string): BmoretgifEdit[] {
    return (
      this.#db.prepare(`SELECT ${EDIT_COLUMNS} FROM bmoretgif_edits WHERE friday = ? AND superseded_by IS NULL AND retired_at IS NULL ORDER BY id`).all(friday) as unknown as EditRow[]
    ).map(editOf);
  }

  /**
   * Corrections per Friday and kind, oldest Friday first (item 10): live and
   * superseded edits, each a correction made; retired ones were taken back.
   */
  bmoretgifEditTrend(): { friday: string; kind: BmoretgifEditKind; n: number }[] {
    return this.#db
      .prepare("SELECT friday, kind, COUNT(*) AS n FROM bmoretgif_edits WHERE retired_at IS NULL GROUP BY friday, kind ORDER BY friday, kind")
      .all() as unknown as { friday: string; kind: BmoretgifEditKind; n: number }[];
  }

  /** The owner's undo: the card goes back to what collation would do. False when it was not live. */
  retireBmoretgifEdit(id: number, at = new Date()): boolean {
    return Number(this.#db.prepare("UPDATE bmoretgif_edits SET retired_at = ? WHERE id = ? AND superseded_by IS NULL AND retired_at IS NULL").run(at.toISOString(), id).changes) > 0;
  }

  /** A retire taken back, when the issue could not be rewritten without the edit. */
  unretireBmoretgifEdit(id: number): void {
    this.#db.prepare("UPDATE bmoretgif_edits SET retired_at = NULL WHERE id = ? AND superseded_by IS NULL").run(id);
  }

  /**
   * Live edits as examples for the prompts, newest first: of one sponsor host
   * (through the edit's happening) and of one kind when asked.
   */
  bmoretgifEditPairs(options: { sponsorHost?: string; kind?: BmoretgifEditKind; limit: number }): (BmoretgifEdit & { sponsor_host: string | null })[] {
    const where = ["e.superseded_by IS NULL", "e.retired_at IS NULL"];
    const params: (string | number)[] = [];
    if (options.sponsorHost !== undefined) {
      where.push("h.sponsor_host = ?");
      params.push(options.sponsorHost);
    }
    if (options.kind !== undefined) {
      where.push("e.kind = ?");
      params.push(options.kind);
    }
    const columns = EDIT_COLUMNS.split(", ")
      .map((column) => `e.${column}`)
      .join(", ");
    return (
      this.#db
        .prepare(`SELECT ${columns}, h.sponsor_host FROM bmoretgif_edits e LEFT JOIN bmoretgif_happenings h ON h.id = e.happening_id WHERE ${where.join(" AND ")} ORDER BY e.id DESC LIMIT ?`)
        .all(...params, Math.max(0, Math.floor(options.limit))) as unknown as (EditRow & { sponsor_host: string | null })[]
    ).map((row) => ({ ...editOf(row), sponsor_host: row.sponsor_host }));
  }

  /** Keep a standing rule drawn from an edit; its id. A happening's key is its id. */
  addBmoretgifPreference(preference: Pick<BmoretgifPreference, "key_kind" | "key" | "rule" | "edit_id"> & { value?: unknown }, at = new Date()): number {
    if (!(BMORETGIF_PREFERENCE_KEYS as readonly string[]).includes(preference.key_kind)) throw new Error(`"${preference.key_kind}" is not a preference key`);
    if (!(BMORETGIF_PREFERENCE_RULES as readonly string[]).includes(preference.rule)) throw new Error(`"${preference.rule}" is not a preference rule`);
    if (!preference.key) throw new Error("a preference needs its key");
    if (preference.key_kind === "happening" && !/^[1-9]\d*$/.test(preference.key)) throw new Error(`"${preference.key}" is not a happening id`);
    return Number(
      this.#db
        .prepare('INSERT INTO bmoretgif_preferences (key_kind, "key", rule, value, edit_id, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          preference.key_kind,
          preference.key,
          preference.rule,
          preference.value === undefined || preference.value === null ? null : JSON.stringify(preference.value),
          preference.edit_id,
          at.toISOString(),
        ).lastInsertRowid,
    );
  }

  bmoretgifPreference(id: number): BmoretgifPreference | null {
    const row = this.#db.prepare(`SELECT ${PREFERENCE_COLUMNS} FROM bmoretgif_preferences WHERE id = ?`).get(id) as PreferenceRow | undefined;
    return row ? preferenceOf(row) : null;
  }

  /** The live preferences, oldest first. */
  bmoretgifPreferences(): BmoretgifPreference[] {
    return (this.#db.prepare(`SELECT ${PREFERENCE_COLUMNS} FROM bmoretgif_preferences WHERE retired_at IS NULL ORDER BY id`).all() as unknown as PreferenceRow[]).map(preferenceOf);
  }

  /** False when it was not live. */
  retireBmoretgifPreference(id: number, at = new Date()): boolean {
    return Number(this.#db.prepare("UPDATE bmoretgif_preferences SET retired_at = ? WHERE id = ? AND retired_at IS NULL").run(at.toISOString(), id).changes) > 0;
  }

  bmoretgifNote(id: number): BmoretgifNote | null {
    const row = this.#db.prepare(`SELECT ${NOTE_COLUMNS} FROM bmoretgif_notes WHERE id = ?`).get(id) as NoteRow | undefined;
    return row ? noteOf(row) : null;
  }

  /** The live notes, of one stage when asked, oldest first. */
  bmoretgifNotes(stage?: BmoretgifNoteStage): BmoretgifNote[] {
    const rows =
      stage === undefined
        ? this.#db.prepare(`SELECT ${NOTE_COLUMNS} FROM bmoretgif_notes WHERE retired_at IS NULL ORDER BY id`).all()
        : this.#db.prepare(`SELECT ${NOTE_COLUMNS} FROM bmoretgif_notes WHERE stage = ? AND retired_at IS NULL ORDER BY id`).all(stage);
    return (rows as unknown as NoteRow[]).map(noteOf);
  }

  /** A stage's notes replaced in one transaction: its live notes retired, these added. Their ids. */
  replaceBmoretgifNotes(stage: BmoretgifNoteStage, notes: readonly { text: string; from_edits?: readonly number[] }[], at = new Date()): number[] {
    if (!(BMORETGIF_NOTE_STAGES as readonly string[]).includes(stage)) throw new Error(`"${stage}" is not a stage`);
    if (notes.some((note) => !note.text.trim())) throw new Error("a note needs its text");
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("UPDATE bmoretgif_notes SET retired_at = ? WHERE stage = ? AND retired_at IS NULL").run(at.toISOString(), stage);
      const ids = notes.map((note) => this.#addNote(stage, note.text, note.from_edits ?? [], at));
      this.#db.exec("COMMIT");
      return ids;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Reword a live note: retired, and a new one of the same stage and edits added. The new note, or null when it was not live. */
  rewordBmoretgifNote(id: number, text: string, at = new Date()): BmoretgifNote | null {
    if (!text.trim()) throw new Error("a note needs its text");
    this.#db.exec("BEGIN");
    try {
      const current = this.bmoretgifNote(id);
      if (!current || current.retired_at !== null) {
        this.#db.exec("ROLLBACK");
        return null;
      }
      this.#db.prepare("UPDATE bmoretgif_notes SET retired_at = ? WHERE id = ?").run(at.toISOString(), id);
      const added = this.#addNote(current.stage, text, current.from_edits, at);
      this.#db.exec("COMMIT");
      return this.bmoretgifNote(added);
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** False when it was not live. */
  retireBmoretgifNote(id: number, at = new Date()): boolean {
    return Number(this.#db.prepare("UPDATE bmoretgif_notes SET retired_at = ? WHERE id = ? AND retired_at IS NULL").run(at.toISOString(), id).changes) > 0;
  }

  #addNote(stage: BmoretgifNoteStage, text: string, fromEdits: readonly number[], at: Date): number {
    return Number(
      this.#db.prepare("INSERT INTO bmoretgif_notes (stage, text, from_edits, at) VALUES (?, ?, ?, ?)").run(stage, text.trim(), JSON.stringify(fromEdits), at.toISOString()).lastInsertRowid,
    );
  }

  /**
   * Seed the registry from the archive's parsed issues, in one transaction,
   * M40 v2. A Friday already seeded from the archive is skipped, so a second
   * run adds nothing. A multi-weekend entry seen again on a later weekend from
   * the same host with the same end is the same happening; every other entry
   * is a happening of its host and Friday.
   */
  seedBmoretgifArchive(issues: readonly ArchiveIssue[]): { issues: number; skipped: number; happenings: number; listings: number } {
    const counts = { issues: 0, skipped: 0, happenings: 0, listings: 0 };
    const seeded = new Set(
      (this.#db.prepare("SELECT DISTINCT friday FROM bmoretgif_listings WHERE source = 'archive'").all() as { friday: string }[]).map((r) => r.friday),
    );
    const ordered = [...issues].sort((a, b) => a.friday.localeCompare(b.friday));
    this.#db.exec("BEGIN");
    try {
      for (const issue of ordered) {
        if (seeded.has(issue.friday)) {
          counts.skipped += 1;
          continue;
        }
        counts.issues += 1;
        const thisWeekend = new Map<string, number>();
        for (const entry of issue.entries) {
          const host = entry.host.toLowerCase();
          let id: number | undefined;
          if (entry.kind === "multi-weekend" && entry.end) {
            const prior = this.#db
              .prepare(
                `SELECT h.id FROM bmoretgif_happenings h JOIN bmoretgif_listings l ON l.happening_id = h.id ` +
                  `WHERE h.sponsor_host = ? AND h.kind = 'multi-weekend' AND h.decided_by = 'archive' AND l."end" = ? AND l.friday < ? ` +
                  `ORDER BY l.friday DESC LIMIT 1`,
              )
              .get(host, entry.end, issue.friday) as { id: number } | undefined;
            id = prior?.id;
          } else {
            id = thisWeekend.get(`${entry.kind}|${host}`);
          }
          if (id === undefined) {
            id = this.addBmoretgifHappening({
              sponsor_host: host,
              title: "",
              first_seen: issue.friday,
              last_seen: issue.friday,
              kind: entry.kind,
              primary_url: entry.url,
              ticket_url: null,
              youtube_url: null,
              place_id: null,
              decided_by: "archive",
              notes: entry.companion ? `companion: ${entry.companion}` : null,
            });
            counts.happenings += 1;
            if (entry.kind !== "multi-weekend") thisWeekend.set(`${entry.kind}|${host}`, id);
          } else {
            this.updateBmoretgifHappening(id, { last_seen: issue.friday });
          }
          this.addBmoretgifListing({
            happening_id: id,
            friday: issue.friday,
            source: "archive",
            url: entry.url,
            excerpt: entry.blurb || null,
            start: entry.start,
            end: entry.end,
            evidence: `archive ${issue.friday}, ${entry.section}: ${entry.link} / ${entry.label}`,
          });
          counts.listings += 1;
        }
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return counts;
  }

  /** The profiles the owner stopped by hand, migration 029. Presence is the state. */
  operatorStops(): Array<{ profile: string; since: string }> {
    return this.#db.prepare("SELECT profile, since FROM operator_stops ORDER BY profile").all() as Array<{
      profile: string;
      since: string;
    }>;
  }

  markOperatorStop(profile: string, at = new Date()): void {
    this.#db
      .prepare("INSERT INTO operator_stops (profile, since) VALUES (?, ?) ON CONFLICT(profile) DO UPDATE SET since = excluded.since")
      .run(profile, at.toISOString());
  }

  clearOperatorStop(profile: string): void {
    this.#db.prepare("DELETE FROM operator_stops WHERE profile = ?").run(profile);
  }

  /** A sleep and a wake left it signed in, judged against its own marker. */
  recordSleepVerified(profile: string, at = new Date()): void {
    // Upsert, not update. A profile can pass the sleep-and-wake check without
    // anybody having read its cookie jar, and an UPDATE against no row would
    // discard the strongest evidence the daemon ever gets.
    this.#db
      .prepare(
        "INSERT INTO sleep_checks (profile, checked_at, total, session, verified_at, after_navigation) " +
          "VALUES (?, ?, 0, 0, ?, NULL) " +
          "ON CONFLICT(profile) DO UPDATE SET verified_at = excluded.verified_at",
      )
      .run(profile, at.toISOString(), at.toISOString());
  }

  /**
   * The session that was verified is gone, M21.
   *
   * A verification is about the session that was there when it was taken, not
   * about the profile for ever. A login wall, or a keep-alive that answers
   * anything but `ok`, says the session it vouched for is not the session now.
   */
  clearSleepVerified(profile: string): void {
    this.#db.prepare("UPDATE sleep_checks SET verified_at = NULL WHERE profile = ?").run(profile);
  }

  /**
   * How many times the monitor has taken the keyboard back from the frontmost
   * window on each profile recently, M21.
   *
   * `focus.taken_back` only, never `focus.guard_returned`. The second is the
   * per-operation guard borrowing focus for half a second during the daemon's
   * own page drive, which is routine and happens dozens of times a day; the
   * first is the daemon's Chrome sitting on the keyboard while nothing runs.
   * Only the second kind can be a person being fought — the live table settled
   * this, by showing five of the wrong kind in the row on the first read.
   *
   * **A rule firing repeatedly against the owner is a defect signal, not ten
   * log lines.** On 15 September it fired ten times in three minutes while they
   * were signing in, and nothing on the dashboard said so — the only trace was
   * ten identical rows nobody was reading.
   */
  focusReturnsSince(since: string): Array<{ profile: string; times: number; last_at: string }> {
    return this.#db
      .prepare(
        "SELECT profile, count(*) AS times, max(at) AS last_at FROM events " +
          "WHERE type = 'focus.taken_back' AND at >= ? AND profile IS NOT NULL " +
          "GROUP BY profile ORDER BY times DESC",
      )
      .all(since) as Array<{ profile: string; times: number; last_at: string }>;
  }

  /** Unresolved challenges, oldest first, which is the order attention shows them. */
  /** The challenges detected at or after `since` (ISO), oldest first: an assembly's cost (plan 65eb0a4). */
  challengesSince(since: string): Challenge[] {
    return this.#db.prepare("SELECT * FROM challenges WHERE detected_at >= ? ORDER BY detected_at").all(since) as unknown as Challenge[];
  }

  /** Card P3b: when the latest wall of `kind` on a profile was found, resolved or not; null when it never had one. */
  lastChallengeAt(profile: string, kind: ChallengeKind): string | null {
    const row = this.#db.prepare("SELECT MAX(detected_at) AS at FROM challenges WHERE profile = ? AND kind = ?").get(profile, kind) as { at: string | null } | undefined;
    return row?.at ?? null;
  }

  /** Card SO1: the profile's latest `login` wall (by when it was found), resolved or not; null when it never had one. */
  latestLoginChallenge(profile: string): { detected_at: string; resolved_at: string | null; resolution: Resolution | null } | null {
    const row = this.#db
      .prepare("SELECT detected_at, resolved_at, resolution FROM challenges WHERE profile = ? AND kind = 'login' ORDER BY detected_at DESC LIMIT 1")
      .get(profile) as { detected_at: string; resolved_at: string | null; resolution: Resolution | null } | undefined;
    return row ?? null;
  }

  openChallenges(profile?: string): Challenge[] {
    const rows = profile
      ? this.#db
          .prepare(
            "SELECT * FROM challenges WHERE resolved_at IS NULL AND profile = ? ORDER BY detected_at",
          )
          .all(profile)
      : this.#db
          .prepare("SELECT * FROM challenges WHERE resolved_at IS NULL ORDER BY detected_at")
          .all();
    return rows as unknown as Challenge[];
  }

  /**
   * What the attention list shows: challenges that are still open, plus ones
   * the daemon gave up on, until the owner acknowledges them.
   */
  attentionChallenges(): Challenge[] {
    return this.#db
      .prepare(
        `SELECT * FROM challenges
         WHERE acknowledged_at IS NULL AND (resolved_at IS NULL OR resolution = 'abandoned')
         ORDER BY detected_at`,
      )
      .all() as unknown as Challenge[];
  }

  /** Open challenges older than the cutoff, for the daemon to give up on. */
  staleChallenges(before: string): Challenge[] {
    return this.#db
      .prepare("SELECT * FROM challenges WHERE resolved_at IS NULL AND detected_at < ? ORDER BY detected_at")
      .all(before) as unknown as Challenge[];
  }

  /** The open challenge a profile is blocked on, if any. */
  /* ---------- devices signed in for reading, plan section 14 (M11) ---------- */

  /**
   * The cookie's value is this id. The owner token never enters a cookie
   * jar; what is stored here is a hash of the token that issued the device, so
   * rotating the token revokes every device at once. See src/via/devices.ts.
   */
  insertViaDevice(input: {
    id: string;
    fingerprint: string;
    at: string;
    label: string | null;
  }): void {
    this.#db
      .prepare(
        "INSERT INTO via_devices (id, token_fingerprint, created_at, last_seen_at, label) VALUES (?, ?, ?, ?, ?)",
      )
      .run(input.id, input.fingerprint, input.at, input.at, input.label);
  }

  viaDeviceFingerprint(id: string): string | null {
    const row = this.#db
      .prepare("SELECT token_fingerprint FROM via_devices WHERE id = ?")
      .get(id) as { token_fingerprint?: string } | undefined;
    return row?.token_fingerprint ?? null;
  }

  /** `via` or `direct`; see migration 007. Unknown ids read as the default. */
  viaDeviceMode(id: string): string {
    const row = this.#db.prepare("SELECT mode FROM via_devices WHERE id = ?").get(id) as
      | { mode?: string }
      | undefined;
    return row?.mode === "direct" ? "direct" : "via";
  }

  setViaDeviceMode(id: string, mode: "via" | "direct"): void {
    this.#db.prepare("UPDATE via_devices SET mode = ? WHERE id = ?").run(mode, id);
  }

  /**
   * Where this device last spoke to the daemon from, M15.
   *
   * Split DNS has no cookies and no headers — a resolver sees a UDP packet from
   * an address and nothing else — so the address is how a query is tied back to
   * the device row that holds the mode, and the banner's switch stays the one
   * switch. Recorded when the device uses the reading proxy, which is the same
   * act that proves it is signed in.
   */
  noteViaDeviceAddress(id: string, address: string, at = new Date().toISOString()): void {
    this.#db
      .prepare("UPDATE via_devices SET last_address = ?, last_address_at = ? WHERE id = ?")
      .run(address, at, id);
  }

  /**
   * The mode of the device last seen at this address, or null if none was.
   *
   * Null is the honest answer for an unknown address and the responder treats
   * it as "not a device of ours" rather than as `direct`: a resolver that
   * answered for anything that asked would be a resolver for the whole tailnet.
   *
   * The newest wins, because addresses are reassigned and the device that used
   * one most recently is the one asking now.
   */
  viaDeviceModeForAddress(address: string): string | null {
    const row = this.#db
      .prepare(
        "SELECT mode FROM via_devices WHERE last_address = ? ORDER BY last_address_at DESC LIMIT 1",
      )
      .get(address) as { mode?: string } | undefined;
    if (!row) return null;
    return row.mode === "direct" ? "direct" : "via";
  }

  /** Sliding expiry: a device that reads something keeps its place. */
  touchViaDevice(id: string, at = new Date().toISOString()): void {
    this.#db.prepare("UPDATE via_devices SET last_seen_at = ? WHERE id = ?").run(at, id);
  }

  pendingChallenge(profile: string): Challenge | null {
    return this.openChallenges(profile)[0] ?? null;
  }

  resolveChallenge(id: string, resolution: Resolution, at = new Date()): Challenge | null {
    const existing = this.challenge(id);
    if (!existing || existing.resolved_at) return existing;
    const seconds = Math.max(
      0,
      Math.round((at.getTime() - new Date(existing.detected_at).getTime()) / 1000),
    );
    this.#db
      .prepare(
        "UPDATE challenges SET resolved_at = ?, resolution = ?, resolve_seconds = ? WHERE id = ?",
      )
      .run(at.toISOString(), resolution, seconds, id);
    return this.challenge(id);
  }

  /**
   * Correct how a challenge was found. Used when two detectors see the same
   * wall and one of them knows more about why the page was visited.
   */
  setDetectedDuring(id: string, during: DetectedDuring): void {
    this.#db.prepare("UPDATE challenges SET detected_during = ? WHERE id = ?").run(during, id);
  }

  acknowledgeChallenge(id: string, at = new Date()): void {
    this.#db
      .prepare("UPDATE challenges SET acknowledged_at = ? WHERE id = ?")
      .run(at.toISOString(), id);
  }

  /** Card L1: a probe let through to a walled site, and the count the ladder now stands at. */
  /** Card AW1: this node met the wall itself, so it is no longer only a copy of another node's. */
  clearCopiedFrom(id: string): void {
    this.#db.prepare("UPDATE challenges SET copied_from = NULL WHERE id = ?").run(id);
  }

  /** Card WL2: a wall taken in before the mark existed (migration 085) gets it, once it is certain which node it came from. */
  setCopiedFrom(id: string, node: string): void {
    this.#db.prepare("UPDATE challenges SET copied_from = ? WHERE id = ? AND copied_from IS NULL").run(node, id);
  }

  /** Card WL2: the closed copies of one wall: the profile, the node it was copied from and the moment that node met it. */
  closedCopies(profile: string, from: string, detectedAt: string): Challenge[] {
    const ids = this.#db
      .prepare("SELECT id FROM challenges WHERE profile = ? AND copied_from = ? AND detected_at = ? AND resolved_at IS NOT NULL")
      .all(profile, from, detectedAt) as { id: string }[];
    return ids.map((row) => this.challenge(row.id)).filter((row): row is Challenge => row !== null);
  }

  /** Card WL2: when a migration was applied to this store, or null. */
  migrationAppliedAt(name: string): string | null {
    const row = this.#db.prepare("SELECT applied_at FROM schema_version WHERE name = ?").get(name) as { applied_at: string } | undefined;
    return row?.applied_at ?? null;
  }

  /** Card WL2: the words of a profile's events of one type in a span of time (both ends included), oldest first. */
  eventWords(profile: string, type: string, from: string, to: string): string[] {
    const rows = this.#db.prepare("SELECT msg FROM events WHERE profile = ? AND type = ? AND at >= ? AND at <= ? ORDER BY at, id").all(profile, type, from, to) as { msg: string }[];
    return rows.map((row) => row.msg);
  }

  /** Card WL2: whether a page source's run that ended `ok` was going at that moment. */
  frontPageReadOkAt(source: string, at: string): boolean {
    return this.#db.prepare("SELECT 1 FROM front_page_runs WHERE source = ? AND state = 'ok' AND started_at <= ? AND finished_at >= ? LIMIT 1").get(source, at, at) !== undefined;
  }

  noteWallProbe(id: string, probes: number, at = new Date()): void {
    this.#db.prepare("UPDATE challenges SET probes = ?, probed_at = ? WHERE id = ?").run(probes, at.toISOString(), id);
  }

  /** Card WR1: a try noted for a run that never reached the site is given back: the wall's probe count and time as they were. */
  restoreWallProbe(id: string, probes: number, probedAt: string | null): void {
    this.#db.prepare("UPDATE challenges SET probes = ?, probed_at = ? WHERE id = ?").run(probes, probedAt, id);
  }

  /** Card L1: the owner looked at this wall (the owner's own acknowledgement); the ladder lets one probe through at once. */
  noteOwnerLooked(id: string, at = new Date()): void {
    this.#db.prepare("UPDATE challenges SET looked_at = ? WHERE id = ?").run(at.toISOString(), id);
  }

  /**
   * Rename a profile everywhere it is recorded.
   *
   * A profile id is the key for its events, challenges, counters and
   * schedules, so renaming one in profiles.yaml without this would leave all of
   * that behind under a name nothing refers to any more.
   */
  renameProfile(from: string, to: string): number {
    if (from === to) return 0;
    const clash = this.#db
      .prepare("SELECT 1 FROM keepalive_state WHERE profile = ? UNION SELECT 1 FROM reset_state WHERE profile = ?")
      .get(to, to);
    if (clash) {
      throw new Error(`profile "${to}" already has state in the store; refusing to merge two profiles`);
    }

    let rows = 0;
    this.#db.exec("BEGIN");
    try {
      for (const table of ["events", "challenges", "daily_counters", "keepalive_state", "reset_state"]) {
        const result = this.#db
          .prepare(`UPDATE ${table} SET profile = ? WHERE profile = ?`)
          .run(to, from);
        rows += Number(result.changes ?? 0);
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return rows;
  }

  /* ---------- resets ---------- */

  resetState(profile: string): ResetState {
    const row = this.#db
      .prepare("SELECT profile, last_at, last_trigger, next_at FROM reset_state WHERE profile = ?")
      .get(profile) as ResetState | undefined;
    return row ?? { profile, last_at: null, last_trigger: null, next_at: null };
  }

  setResetState(state: ResetState): void {
    this.#db
      .prepare(
        `INSERT INTO reset_state (profile, last_at, last_trigger, next_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (profile) DO UPDATE SET
           last_at = excluded.last_at,
           last_trigger = excluded.last_trigger,
           next_at = excluded.next_at`,
      )
      .run(state.profile, state.last_at, state.last_trigger, state.next_at);
  }

  /* ---------- keep-alive ---------- */

  keepalive(profile: string): KeepaliveState {
    const row = this.#db
      .prepare(
        "SELECT profile, mode, last_at, last_result, next_at, expires_at FROM keepalive_state WHERE profile = ?",
      )
      .get(profile) as KeepaliveState | undefined;
    return (
      row ?? {
        profile,
        mode: "interval",
        last_at: null,
        last_result: null,
        next_at: null,
        expires_at: null,
      }
    );
  }

  /* ---------- per-site keep-alive, M22 ---------- */

  /**
   * One site's schedule. Absent reads as "never visited", which the scheduler
   * turns into a first appointment rather than an immediate visit — the same
   * rule as a profile's, and for the same reason: starting the daemon should
   * not set every site going at once.
   */
  siteKeepalive(profile: string, site: string): SiteKeepaliveState {
    const row = this.#db
      .prepare(
        "SELECT profile, site, last_at, last_result, next_at FROM site_keepalive_state " +
          "WHERE profile = ? AND site = ?",
      )
      .get(profile, site) as SiteKeepaliveState | undefined;
    return row ?? { profile, site, last_at: null, last_result: null, next_at: null };
  }

  /** Every site schedule on one profile, for the card. */
  siteKeepalives(profile: string): SiteKeepaliveState[] {
    return this.#db
      .prepare(
        "SELECT profile, site, last_at, last_result, next_at FROM site_keepalive_state " +
          "WHERE profile = ? ORDER BY site",
      )
      .all(profile) as unknown as SiteKeepaliveState[];
  }

  setSiteKeepalive(state: SiteKeepaliveState): void {
    this.#db
      .prepare(
        `INSERT INTO site_keepalive_state (profile, site, last_at, last_result, next_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (profile, site) DO UPDATE SET
           last_at = excluded.last_at,
           last_result = excluded.last_result,
           next_at = excluded.next_at`,
      )
      .run(state.profile, state.site, state.last_at, state.last_result, state.next_at);
  }

  setKeepalive(state: KeepaliveState): void {
    // Card LC4: a pass's good run is kept apart too, where a later failure does not overwrite it.
    if (state.mode === "recipe" && state.last_result === "ok" && state.last_at) this.setRefreshGood(state.profile, state.last_at, state.next_at, state.expires_at);
    this.#db
      .prepare(
        `INSERT INTO keepalive_state (profile, mode, last_at, last_result, next_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (profile) DO UPDATE SET
           mode = excluded.mode,
           last_at = excluded.last_at,
           last_result = excluded.last_result,
           next_at = excluded.next_at,
           expires_at = excluded.expires_at`,
      )
      .run(
        state.profile,
        state.mode,
        state.last_at,
        state.last_result,
        state.next_at,
        state.expires_at,
      );
  }

  /* ---------- seats, card r1 (migration 045) ---------- */

  /** Store a site's catalog from a reading that reached its home, replacing the one before. */
  putSeatCatalog(entry: StoredSeatCatalog): void {
    if (entry.catalog.site !== entry.site) throw new Error(`a catalog of ${entry.catalog.site} stored as ${entry.site}'s`);
    this.#db
      .prepare(
        'INSERT INTO seat_catalogs (site, read_at, catalog, dropped, "check", refused, taken) VALUES (?, ?, ?, ?, ?, NULL, ?) ' +
          'ON CONFLICT(site) DO UPDATE SET read_at = excluded.read_at, catalog = excluded.catalog, dropped = excluded.dropped, "check" = excluded."check", refused = NULL, taken = excluded.taken',
      )
      .run(entry.site, entry.readAt, JSON.stringify(entry.catalog), JSON.stringify(entry.dropped), entry.check ? JSON.stringify(entry.check) : null, entry.taken ? JSON.stringify(entry.taken) : null);
    // Card P1c (repair): a reading that found the controls (at home, or in a mode) is remembered when the next one does not.
    const found = (c: { box: boolean; modelButton: boolean } | undefined | null): boolean => !!c && c.box === true && c.modelButton === true;
    if (found(entry.check) || Object.values(entry.check?.modes ?? {}).some(found)) {
      this.#db.prepare("INSERT INTO seat_controls_found (site, found_at) VALUES (?, ?) ON CONFLICT(site) DO UPDATE SET found_at = excluded.found_at").run(entry.site, entry.readAt);
    }
  }

  /**
   * Card LC4: the last good run of a pass and a renewal held for the owner, ISO times. A failed run overwrites the pass's own row, and a hold has to be
   * told to the next holder beside the times of the last good run.
   */
  refreshHold(profile: string): RenewalHold & { next_due: string | null; expires_at: string | null } {
    const row = this.#db.prepare("SELECT ran_at, next_due, expires_at, held_since, local_held_since, cleared_at FROM refresh_hold WHERE profile = ?").get(profile) as
      | (RenewalHold & { next_due: string | null; expires_at: string | null })
      | undefined;
    return row ?? { ran_at: null, next_due: null, expires_at: null, held_since: null, local_held_since: null, cleared_at: null };
  }

  /** A good run, unless a later one is known. */
  setRefreshGood(profile: string, ranAt: string, nextDue: string | null, expiresAt: string | null): void {
    this.#db
      .prepare(
        "INSERT INTO refresh_hold (profile, ran_at, next_due, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (profile) DO UPDATE SET ran_at = excluded.ran_at, " +
          "next_due = excluded.next_due, expires_at = excluded.expires_at WHERE refresh_hold.ran_at IS NULL OR excluded.ran_at >= refresh_hold.ran_at",
      )
      .run(profile, ranAt, nextDue, expiresAt);
  }

  /**
   * Card WR1: the end a redemption made, kept beside the last good run's times for the hold document, though the run that made it failed: only ever later, never
   * touching `ran_at`, so it is a failure's and not a good run's. The document then tells the pass's true end to the node that takes the profile over.
   */
  raiseRefreshEnd(profile: string, expiresAt: string, beyond: string | null = null): void {
    this.#db
      .prepare(
        "INSERT INTO refresh_hold (profile, expires_at) VALUES (?, ?) ON CONFLICT (profile) DO UPDATE SET " +
          "expires_at = CASE WHEN refresh_hold.expires_at IS NULL OR refresh_hold.expires_at < excluded.expires_at OR (? IS NOT NULL AND refresh_hold.expires_at > ?) THEN excluded.expires_at ELSE refresh_hold.expires_at END",
      )
      .run(profile, expiresAt, beyond, beyond);
  }

  /** The stop that began a hold, or another node's word that ended one: each kept only if it is later than the one known. */
  setRefreshHold(profile: string, { held_since = null, cleared_at = null }: { held_since?: string | null; cleared_at?: string | null }): void {
    this.#db
      .prepare(
        "INSERT INTO refresh_hold (profile, held_since, cleared_at) VALUES (?, ?, ?) ON CONFLICT (profile) DO UPDATE SET " +
          "held_since = NULLIF(MAX(COALESCE(held_since, ''), COALESCE(excluded.held_since, '')), ''), cleared_at = NULLIF(MAX(COALESCE(cleared_at, ''), COALESCE(excluded.cleared_at, '')), '')",
      )
      .run(profile, held_since, cleared_at);
  }

  /** Card RF1: a hold about this node's own session begins (never told to another node), kept if it is the latest. Card WR1: with the pass's end known as it began (only for a hold that is new). */
  setLocalRefreshHold(profile: string, at: string, knownEnd: string | null = null): void {
    this.#db
      .prepare(
        "INSERT INTO refresh_hold (profile, local_held_since, local_held_end) VALUES (?, ?, ?) ON CONFLICT (profile) DO UPDATE SET " +
          "local_held_end = CASE WHEN refresh_hold.local_held_since IS NULL THEN excluded.local_held_end ELSE refresh_hold.local_held_end END, " +
          "local_held_since = NULLIF(MAX(COALESCE(local_held_since, ''), excluded.local_held_since), '')",
      )
      .run(profile, at, knownEnd);
  }

  /** Card WR1: the pass's end known when this node's own hold began; null for a hold begun before it was kept, or none. */
  localHeldEnd(profile: string): string | null {
    const row = this.#db.prepare("SELECT local_held_end FROM refresh_hold WHERE profile = ?").get(profile) as { local_held_end: string | null } | undefined;
    return row?.local_held_end ?? null;
  }

  /** Card WR3: when a redeem control was last pressed and nothing since has said whether it took; null when none stands. */
  redeemPressedAt(profile: string): string | null {
    const row = this.#db.prepare("SELECT redeem_pressed_at FROM refresh_hold WHERE profile = ?").get(profile) as { redeem_pressed_at: string | null } | undefined;
    return row?.redeem_pressed_at ?? null;
  }

  /** Card WR3: a redeem control is about to be pressed (or the other node's word that one was), kept if it is the latest. */
  setRedeemPressed(profile: string, at: string): void {
    this.#db
      .prepare(
        "INSERT INTO refresh_hold (profile, redeem_pressed_at) VALUES (?, ?) ON CONFLICT (profile) DO UPDATE SET " +
          "redeem_pressed_at = CASE WHEN refresh_hold.redeem_pressed_at IS NULL OR refresh_hold.redeem_pressed_at < excluded.redeem_pressed_at THEN excluded.redeem_pressed_at ELSE refresh_hold.redeem_pressed_at END",
      )
      .run(profile, at);
  }

  /** Card WR3: the next good run, or an end that has moved, says the press took (or nothing is left to wonder about). */
  clearRedeemPressed(profile: string): void {
    this.#db.prepare("UPDATE refresh_hold SET redeem_pressed_at = NULL WHERE profile = ? AND redeem_pressed_at IS NOT NULL").run(profile);
  }

  /** Card RF1: a good run made on this node ends its own hold. Another node's good run does not (it never passes here). */
  clearLocalRefreshHold(profile: string): void {
    this.#db.prepare("UPDATE refresh_hold SET local_held_since = NULL, local_held_end = NULL WHERE profile = ? AND local_held_since IS NOT NULL").run(profile);
  }

  /** Card RF1: a pass's end and its next try, told by another node, are kept if later than this node's (a later failed run of its own does not hide them). */
  raiseKeepaliveTimes(profile: string, nextAt: string, expiresAt: string | null, beyond: string | null = null): void {
    this.#db.prepare("UPDATE keepalive_state SET next_at = ? WHERE profile = ? AND (next_at IS NULL OR next_at < ?)").run(nextAt, profile, nextAt);
    // `beyond`: an end already stored that lies further ahead than this (card WR1, repair 12) cannot be true and is not kept against the nearer one told.
    if (expiresAt) this.#db.prepare("UPDATE keepalive_state SET expires_at = ? WHERE profile = ? AND (expires_at IS NULL OR expires_at < ? OR (? IS NOT NULL AND expires_at > ?))").run(expiresAt, profile, expiresAt, beyond, beyond);
  }

  /* ---------- card QF1 (migration 090): when each watched thing was last good ---------- */

  lastGood(): LastGoodRow[] {
    return this.#db.prepare("SELECT kind, name, identity, good_at, first_at, began_at, said_at FROM last_good ORDER BY kind, name").all() as unknown as LastGoodRow[];
  }

  /** One row as it now stands; the caller has merged it (`src/failing/index.ts`: forward only). */
  putLastGood(row: LastGoodRow): void {
    this.#db
      .prepare(
        "INSERT INTO last_good (kind, name, identity, good_at, first_at, began_at, said_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (kind, name) DO UPDATE SET " +
          "identity = excluded.identity, good_at = excluded.good_at, first_at = excluded.first_at, began_at = excluded.began_at, said_at = excluded.said_at",
      )
      .run(row.kind, row.name, row.identity, row.good_at, row.first_at, row.began_at, row.said_at);
  }

  dropLastGood(kind: string, name: string): void {
    this.#db.prepare("DELETE FROM last_good WHERE kind = ? AND name = ?").run(kind, name);
  }

  /** The newest event of a type at or after `since`, of a profile and with words like `like` (SQL LIKE, `\\` escaping), or null. */
  newestEvent(type: string, options: { since: string; profile?: string; like?: string }): { at: string; msg: string } | null {
    const where = ["type = ?", "at >= ?"];
    const args: string[] = [type, options.since];
    if (options.profile !== undefined) (where.push("profile = ?"), args.push(options.profile));
    if (options.like !== undefined) (where.push("msg LIKE ? ESCAPE '\\'"), args.push(options.like));
    return (this.#db.prepare(`SELECT at, msg FROM events WHERE ${where.join(" AND ")} ORDER BY at DESC, id DESC LIMIT 1`).get(...args) as { at: string; msg: string } | undefined) ?? null;
  }

  /** Every event of a type after `since` with words like `like` (SQL LIKE, `\\` escaping), newest first. For a type that is written seldom. */
  eventsAfter(type: string, options: { since: string; like: string }): { at: string; msg: string }[] {
    return this.#db.prepare("SELECT at, msg FROM events WHERE type = ? AND at > ? AND msg LIKE ? ESCAPE '\\' ORDER BY at DESC, id DESC").all(type, options.since, options.like) as unknown as { at: string; msg: string }[];
  }

  /** The events of a type at or after `since` with words like `like` (SQL LIKE, `\\` escaping), newest first, at most `limit` (card QT1: a reading's earlier rosters). */
  eventsOfType(type: string, options: { since: string; like?: string; limit?: number }): { at: string; msg: string }[] {
    const where = ["type = ?", "at >= ?"];
    const args: (string | number)[] = [type, options.since];
    if (options.like !== undefined) (where.push("msg LIKE ? ESCAPE '\\'"), args.push(options.like));
    args.push(options.limit ?? 40);
    return this.#db.prepare(`SELECT at, msg FROM events WHERE ${where.join(" AND ")} ORDER BY at DESC, id DESC LIMIT ?`).all(...args) as { at: string; msg: string }[];
  }

  /** The clients' requests answered `ok` at or after `since`, oldest first. One read for every engine: this table is never pruned, and a read of it for each took seconds (card QF1). */
  answeredOkSince(since: string): { at: string; msg: string }[] {
    return this.#db.prepare("SELECT at, msg FROM events WHERE type = 'consumer.answered' AND at >= ? AND msg LIKE '%: ok in %' ORDER BY at, id").all(since) as { at: string; msg: string }[];
  }

  /** A page source's runs since `since`, newest first: what the source's last good read is found from. */
  frontPageRunsSince(source: string, since: string): { at: string; day: string; state: string; reason: string | null }[] {
    return this.#db
      .prepare("SELECT COALESCE(finished_at, started_at) AS at, day, state, reason FROM front_page_runs WHERE source = ? AND state <> 'running' AND started_at >= ? ORDER BY id DESC")
      .all(source, since) as { at: string; day: string; state: string; reason: string | null }[];
  }

  /** A web seat's newest finished turn with (or without) an `ok` outcome. */
  newestSeatTurn(site: string, ok: boolean): { at: string; error: string | null } | null {
    const row = this.#db
      .prepare(`SELECT COALESCE(finished_at, started_at) AS at, error FROM seat_turns WHERE site = ? AND outcome <> 'running' AND outcome ${ok ? "=" : "<>"} 'ok' ORDER BY id DESC LIMIT 1`)
      .get(site) as { at: string; error: string | null } | undefined;
    return row ?? null;
  }

  /** Every account's newest good reading and newest reading, of one source (`api` or `page`). */
  paygReadingEnds(source: "api" | "page"): { account_id: string; good_at: string | null; first_at: string; last_at: string; ok: number; code: string | null }[] {
    return this.#db
      .prepare(
        "SELECT r.account_id, e.good_at, e.first_at, r.at AS last_at, r.ok, r.code FROM payg_readings r JOIN (SELECT account_id, MAX(id) AS id, MIN(at) AS first_at, " +
          "MAX(CASE WHEN ok = 1 THEN at END) AS good_at FROM payg_readings WHERE source = ? GROUP BY account_id) e ON e.id = r.id",
      )
      .all(source) as never;
  }

  /** Card LS2: the article address a pass's check may use, kept if it is the newest seen; the one now kept, if it is not older than `notBefore`. */
  setRefreshArticle(profile: string, url: string, seenAt: number): void {
    this.#db
      .prepare("INSERT INTO refresh_article (profile, url, seen_at) VALUES (?, ?, ?) ON CONFLICT (profile) DO UPDATE SET url = excluded.url, seen_at = excluded.seen_at WHERE excluded.seen_at > refresh_article.seen_at")
      .run(profile, url, seenAt);
  }

  refreshArticle(profile: string, notBefore: number): { url: string; seenAt: number } | null {
    const row = this.#db.prepare("SELECT url, seen_at FROM refresh_article WHERE profile = ? AND seen_at >= ?").get(profile, notBefore) as { url: string; seen_at: number } | undefined;
    return row ? { url: row.url, seenAt: row.seen_at } : null;
  }

  /** Card P1c (repair): when a reading last found this site's controls on this node; null if none ever has. */
  seatControlsFoundAt(site: SeatSite): string | null {
    const row = this.#db.prepare("SELECT found_at FROM seat_controls_found WHERE site = ?").get(site) as { found_at: string } | undefined;
    return row?.found_at ?? null;
  }

  /** Card CT1: another node's catalog in use for a site this node has read itself; this node's own reading, its check and a refused one stay as they are. */
  takeSeatCatalog(site: SeatSite, catalog: SeatCatalog, taken: TakenSeatCatalog): void {
    this.#db.prepare("UPDATE seat_catalogs SET catalog = ?, taken = ? WHERE site = ?").run(JSON.stringify(catalog), JSON.stringify(taken), site);
  }

  /** Card CT1: a turn found the page otherwise than a catalog taken over says; the first time stands. True where that is new. */
  noteTakenDiffers(site: SeatSite, at: string): boolean {
    return Number(this.#db.prepare("UPDATE seat_catalogs SET taken = json_set(taken, '$.differsAt', ?) WHERE site = ? AND taken IS NOT NULL AND json_extract(taken, '$.differsAt') IS NULL").run(at, site).changes) > 0;
  }

  /** A reading kept beside the site's stored catalog, which stays (card c1). */
  refuseSeatReading(site: SeatSite, refused: RefusedSeatReading): void {
    this.#db.prepare("UPDATE seat_catalogs SET refused = ? WHERE site = ?").run(JSON.stringify(refused), site);
  }

  /** The refused reading made the site's catalog, by the manager's word; false when there is none. */
  acceptSeatReading(site: SeatSite): boolean {
    const stored = this.seatCatalog(site);
    if (!stored?.refused) return false;
    const { readAt, catalog, dropped, check } = stored.refused;
    this.putSeatCatalog({ site, readAt, catalog, dropped, check });
    this.clearSeatToolMarks(site);
    return true;
  }

  /** Card n3: a turn's whole tools read set or renewed a mode's tools mark; any earlier test of it is forgotten. */
  setSeatToolMark(site: SeatSite, mode: string, kinds: readonly string[], at = new Date()): void {
    this.#db.prepare("INSERT OR REPLACE INTO seat_tool_marks (site, mode, kinds, set_at, tested_at) VALUES (?, ?, ?, ?, NULL)").run(site, mode, JSON.stringify(kinds), at.toISOString());
  }

  /** Card n3: a request let through to test the mark, stamped before it opens anything. */
  testSeatToolMark(site: SeatSite, mode: string, at = new Date()): void {
    this.#db.prepare("UPDATE seat_tool_marks SET tested_at = ? WHERE site = ? AND mode = ?").run(at.toISOString(), site, mode);
  }

  /** Card n3: a turn's whole read found none on; the mark gone. */
  clearSeatToolMark(site: SeatSite, mode: string): void {
    this.#db.prepare("DELETE FROM seat_tool_marks WHERE site = ? AND mode = ?").run(site, mode);
  }

  /** Card n3: a site's catalog replaced by a reading; its turns' marks go with the old catalog. */
  clearSeatToolMarks(site: SeatSite): void {
    this.#db.prepare("DELETE FROM seat_tool_marks WHERE site = ?").run(site);
  }

  /** Card n3: a mode's tools mark a turn set; null where none stands (or a reading set it). */
  seatToolMark(site: SeatSite, mode: string): { kinds: string[]; setAt: string; testedAt: string | null } | null {
    const row = this.#db.prepare("SELECT kinds, set_at, tested_at FROM seat_tool_marks WHERE site = ? AND mode = ?").get(site, mode) as { kinds: string; set_at: string; tested_at: string | null } | undefined;
    return row ? { kinds: JSON.parse(row.kinds) as string[], setAt: row.set_at, testedAt: row.tested_at } : null;
  }

  /** A site's stored catalog; null before its first reading. */
  seatCatalog(site: SeatSite): StoredSeatCatalog | null {
    const row = this.#db.prepare('SELECT site, read_at, catalog, dropped, "check", refused, taken FROM seat_catalogs WHERE site = ?').get(site) as SeatCatalogRow | undefined;
    return row ? seatCatalogOf(row) : null;
  }

  /** Every stored catalog, by site. */
  seatCatalogs(): StoredSeatCatalog[] {
    return (this.#db.prepare('SELECT site, read_at, catalog, dropped, "check", refused, taken FROM seat_catalogs ORDER BY site').all() as unknown as SeatCatalogRow[]).map(seatCatalogOf);
  }

  /** Card k5: a switch of the account a turn is about to change, marked as found ("on") before the click. */
  markSeatSwitch(site: SeatSite, name: string, at = new Date()): void {
    this.#db.prepare("INSERT OR REPLACE INTO seat_switch_marks (site, switch, found, marked_at) VALUES (?, ?, 'on', ?)").run(site, name, at.toISOString());
  }

  /** Card k5: the switch read as found again; its mark gone. */
  clearSeatSwitch(site: SeatSite, name: string): void {
    this.#db.prepare("DELETE FROM seat_switch_marks WHERE site = ? AND switch = ?").run(site, name);
  }

  /** Card k5: the marks standing, oldest first. */
  seatSwitchMarks(): { site: SeatSite; name: string; found: "on"; markedAt: string }[] {
    return (this.#db.prepare("SELECT site, switch, found, marked_at FROM seat_switch_marks ORDER BY marked_at").all() as { site: SeatSite; switch: string; found: "on"; marked_at: string }[]).map((r) => ({ site: r.site, name: r.switch, found: r.found, markedAt: r.marked_at }));
  }

  /** Card P1d: a site's runs that are open (`running`, one recorded before its address was read too, or `timeout` with its address kept for the one late visit), oldest first. */
  openSeatRuns(site: SeatSite): SeatRun[] {
    const rows = this.#db.prepare("SELECT * FROM seat_runs WHERE site = ? AND (state = 'running' OR (state = 'timeout' AND address IS NOT NULL)) ORDER BY started_at").all(site) as unknown as SeatRunRow[];
    return rows.map(seatRunOf);
  }

  /** Start-and-check: a long run started, its row written whole. */
  putSeatRun(run: SeatRun): void {
    this.#db
      .prepare("INSERT INTO seat_runs (id, site, mode, caller, request_id, start_turn, input_chars, input_fnv, gate_len, gate_fnv, by, address, started_at, next_check_at, checks, state, finished_at, report_chars, report_fnv, ended_why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(run.id, run.site, run.mode, run.caller, run.requestId, run.startTurn, run.inputChars, run.inputFnv, run.gateLen, run.gateFnv, run.by === null ? null : JSON.stringify(run.by), run.address, run.startedAt, run.nextCheckAt, run.checks, run.state, run.finishedAt, run.reportChars, run.reportFnv, run.endedWhy ?? null);
  }

  /** Start-and-check: a run by its id; null where there is none. */
  seatRun(id: string): SeatRun | null {
    const row = this.#db.prepare("SELECT * FROM seat_runs WHERE id = ?").get(id) as SeatRunRow | undefined;
    return row ? seatRunOf(row) : null;
  }

  /**
   * Card r2 (B): every run still `running` past its limit ends `timeout` here, wherever its row is read (a start's
   * busy check, a check), with no browser and no visit; the ids that ended.
   */
  expireSeatRuns(limitMs: number, at = new Date()): string[] {
    const before = new Date(at.getTime() - limitMs).toISOString();
    const ids = (this.#db.prepare("SELECT id FROM seat_runs WHERE state = 'running' AND started_at <= ?").all(before) as { id: string }[]).map((r) => r.id);
    for (const id of ids) this.#db.prepare("UPDATE seat_runs SET state = 'timeout', finished_at = ? WHERE id = ? AND state = 'running'").run(at.toISOString(), id);
    return ids;
  }

  /** Start-and-check: the site's running run, if any (one at a time a site). */
  seatRunRunning(site: SeatSite): SeatRun | null {
    const row = this.#db.prepare("SELECT * FROM seat_runs WHERE site = ? AND state = 'running' ORDER BY started_at DESC LIMIT 1").get(site) as SeatRunRow | undefined;
    return row ? seatRunOf(row) : null;
  }

  /** Start-and-check: a run's check, or its final state, written. */
  updateSeatRun(id: string, change: Partial<Pick<SeatRun, "nextCheckAt" | "checks" | "state" | "finishedAt" | "reportChars" | "reportFnv"> & { address: string | null; endedWhy: string | null }>): void {
    const cols: [string, keyof typeof change][] = [["next_check_at", "nextCheckAt"], ["checks", "checks"], ["state", "state"], ["finished_at", "finishedAt"], ["report_chars", "reportChars"], ["report_fnv", "reportFnv"], ["address", "address"], ["ended_why", "endedWhy"]];
    const set = cols.filter(([, k]) => change[k] !== undefined);
    if (!set.length) return;
    this.#db.prepare(`UPDATE seat_runs SET ${set.map(([c]) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...set.map(([, k]) => change[k] as string | number | null), id);
  }

  /** Card p1: a put-back owed on the site, the first found kept: an existing row is never overwritten. */
  oweSeatRestore(site: SeatSite, found: string, turnId: number | null, at = new Date(), mode: string | null = null): void {
    this.#db.prepare("INSERT OR IGNORE INTO seat_restores (site, found, owed_since, turn_id, tries, mode) VALUES (?, ?, ?, ?, 0, ?)").run(site, found, at.toISOString(), turnId, mode);
  }

  /** Card p1: the put-back owed on the site, if any. */
  seatRestoreOwed(site: SeatSite): { site: SeatSite; found: string; owedSince: string; turnId: number | null; tries: number; mode: string | null } | null {
    const row = this.#db.prepare("SELECT site, found, owed_since, turn_id, tries, mode FROM seat_restores WHERE site = ?").get(site) as { site: SeatSite; found: string; owed_since: string; turn_id: number | null; tries: number; mode: string | null } | undefined;
    return row ? { site: row.site, found: row.found, owedSince: row.owed_since, turnId: row.turn_id, tries: row.tries, mode: row.mode } : null;
  }

  /** Card GL1: a debt whose thinking level was never read takes the level a later turn read: the same value with its level behind it. Anything else changes nothing. */
  levelSeatRestore(site: SeatSite, owed: string, levelled: string): void {
    if (!levelled.startsWith(`${owed} `)) return;
    this.#db.prepare("UPDATE seat_restores SET found = ? WHERE site = ? AND found = ?").run(levelled, site, owed);
  }

  /** Card p1: one more try of the daemon's own put-back. */
  triedSeatRestore(site: SeatSite): void {
    this.#db.prepare("UPDATE seat_restores SET tries = tries + 1 WHERE site = ?").run(site);
  }

  /** Card p1: the owed value read back; the row gone. */
  clearSeatRestore(site: SeatSite): boolean {
    return Number(this.#db.prepare("DELETE FROM seat_restores WHERE site = ?").run(site).changes) > 0;
  }

  /** Card G1c: the product the site's page was found on, owed back; the first found kept, as `oweSeatRestore` does. */
  oweSeatProduct(site: SeatSite, product: string, turnId: number | null = null, at = new Date()): void {
    this.#db.prepare("INSERT OR IGNORE INTO seat_product_owed (site, product, owed_since, turn_id, tries) VALUES (?, ?, ?, ?, 0)").run(site, product, at.toISOString(), turnId);
  }

  /** Card G1c: the product owed on the site, if any. */
  seatProductOwed(site: SeatSite): { site: SeatSite; product: string; owedSince: string; turnId: number | null; tries: number } | null {
    const row = this.#db.prepare("SELECT site, product, owed_since, turn_id, tries FROM seat_product_owed WHERE site = ?").get(site) as { site: SeatSite; product: string; owed_since: string; turn_id: number | null; tries: number } | undefined;
    return row ? { site: row.site, product: row.product, owedSince: row.owed_since, turnId: row.turn_id, tries: row.tries } : null;
  }

  /** Card G1c: one more try of the daemon's own product put-back. */
  triedSeatProduct(site: SeatSite): void {
    this.#db.prepare("UPDATE seat_product_owed SET tries = tries + 1 WHERE site = ?").run(site);
  }

  /** Card G1c: the owed product read back (or found by a session as it is); the row gone. */
  clearSeatProduct(site: SeatSite): boolean {
    return Number(this.#db.prepare("DELETE FROM seat_product_owed WHERE site = ?").run(site).changes) > 0;
  }

  /** Card H8: a battery run begins, with the rates (USD per token) its turns are costed at; its id. */
  startBatteryRun(run: { surface: string; model: string; battery: string; input: number; output: number; cacheRead: number | null; ratesReadAt: string }, at = new Date()): number {
    const info = this.#db.prepare("INSERT INTO program_battery_runs (surface, model, battery, started_at, status, input_rate, output_rate, cache_rate, rates_read_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)").run(run.surface, run.model, run.battery, at.toISOString(), run.input, run.output, run.cacheRead, run.ratesReadAt);
    return Number(info.lastInsertRowid);
  }

  /** Card H8: one turn of a battery run, as scored and costed. */
  addBatteryTurn(runId: number, t: { round: number; item: string; size: string; requestId: string; complete: boolean; ended: string; seconds: number; inputTokens: number | null; cachedTokens: number | null; outputTokens: number | null; costUsd: number | null; right: number; of: number; missed: string[]; endedAt: string }): void {
    this.#db.prepare("INSERT INTO program_battery_turns (run_id, round, item, size, request_id, complete, ended, seconds, input_tokens, cached_tokens, output_tokens, cost_usd, right_n, of_n, missed, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(runId, t.round, t.item, t.size, t.requestId, t.complete ? 1 : 0, t.ended, t.seconds, t.inputTokens, t.cachedTokens, t.outputTokens, t.costUsd, t.right, t.of, t.missed.join(","), t.endedAt);
  }

  /** Card H8: a battery run ends; `figures` (the §27 object) only where it is complete. */
  finishBatteryRun(runId: number, end: { status: "complete" | "incomplete"; why: string | null; right: number; of: number; figures: unknown | null }, at = new Date()): void {
    this.#db.prepare("UPDATE program_battery_runs SET finished_at = ?, status = ?, why = ?, right_n = ?, of_n = ?, figures = ? WHERE id = ?").run(at.toISOString(), end.status, end.why, end.right, end.of, end.figures === null ? null : JSON.stringify(end.figures), runId);
  }

  /** Card H8: at boot, a run a stopped daemon left running is failed; how many. */
  failRunningBatteryRuns(at = new Date()): number {
    return Number(this.#db.prepare("UPDATE program_battery_runs SET status = 'incomplete', why = 'the daemon stopped during the run', finished_at = ? WHERE status = 'running'").run(at.toISOString()).changes);
  }

  /** Card H8: a model's newest run of any state on a battery id, and its newest complete one. */
  batteryRuns(surface: string, model: string, battery: string): { latest: BatteryRunRow | null; complete: BatteryRunRow | null } {
    const read = (where: string) => {
      // Card BT1: the newest complete run is the one whose figures are newest (a run taken from the other machine may have a later id and an earlier time).
      const order = where ? "ORDER BY julianday(COALESCE(json_extract(figures, '$.at'), finished_at)) DESC, id DESC" : "ORDER BY id DESC";
      const row = this.#db.prepare(`SELECT * FROM program_battery_runs WHERE surface = ? AND model = ? AND battery = ? ${where} ${order} LIMIT 1`).get(surface, model, battery) as Record<string, unknown> | undefined;
      return row ? batteryRunRow(row) : null;
    };
    return { latest: read(""), complete: read("AND status = 'complete'") };
  }

  /** Card H8: each model's newest complete run on a battery id, for the catalog. */
  batteryComplete(surface: string, battery: string): BatteryRunRow[] {
    const rows = this.#db.prepare("SELECT * FROM program_battery_runs WHERE surface = ? AND battery = ? AND status = 'complete'").all(surface, battery) as Record<string, unknown>[];
    // Card BT1: per model the run with the newest figures (a taken run may have a later id and an earlier time), the later id on a tie.
    const newest = new Map<string, BatteryRunRow>();
    for (const row of rows.map(batteryRunRow)) {
      const have = newest.get(row.model);
      const at = (r: BatteryRunRow) => (r.figures as { at?: string } | null)?.at ?? r.finishedAt ?? "";
      if (!have || instantOf(at(row)) > instantOf(at(have)) || (instantOf(at(row)) === instantOf(at(have)) && row.id > have.id)) newest.set(row.model, row);
    }
    return [...newest.values()];
  }

  /**
   * Card H8b: per item of the battery, the lowest token volumes (uncached input, cached input, output) any turn of a complete run on the battery id
   * used, among turns that came back whole with their tokens.
   */
  batteryLowestVolumes(surface: string, battery: string): { item: string; size: string; uncached: number; cached: number; output: number }[] {
    const rows = this.#db.prepare("SELECT t.item AS item, t.size AS size, MIN(t.input_tokens - COALESCE(t.cached_tokens, 0)) AS uncached, MIN(COALESCE(t.cached_tokens, 0)) AS cached, MIN(t.output_tokens) AS output FROM program_battery_turns t JOIN program_battery_runs r ON r.id = t.run_id WHERE r.surface = ? AND r.battery = ? AND r.status = 'complete' AND t.complete = 1 AND t.input_tokens IS NOT NULL AND t.output_tokens IS NOT NULL GROUP BY t.item, t.size").all(surface, battery) as Record<string, unknown>[];
    const own = rows.map((r) => ({ item: String(r["item"]), size: String(r["size"]), uncached: Number(r["uncached"]), cached: Number(r["cached"]), output: Number(r["output"]) }));
    // Card BT1: the lowest volumes the other machine's turns used, taken with its figures; the lowest of both stands.
    const theirs = this.#db.prepare("SELECT item, size, uncached, cached, output FROM program_battery_volumes WHERE surface = ? AND battery = ?").all(surface, battery) as Record<string, unknown>[];
    const out = new Map(own.map((v) => [`${v.item}\u0000${v.size}`, v]));
    for (const r of theirs) {
      const v = { item: String(r["item"]), size: String(r["size"]), uncached: Number(r["uncached"]), cached: Number(r["cached"]), output: Number(r["output"]) };
      const have = out.get(`${v.item}\u0000${v.size}`);
      out.set(`${v.item}\u0000${v.size}`, have ? { ...v, uncached: Math.min(v.uncached, have.uncached), cached: Math.min(v.cached, have.cached), output: Math.min(v.output, have.output) } : v);
    }
    return [...out.values()];
  }

  /** Card BT1: the other machine's lowest volumes, the lowest of what was taken before and now, so an older state taken late raises nothing. */
  takeBatteryVolumes(surface: string, battery: string, volumes: readonly { item: string; size: string; uncached: number; cached: number; output: number }[], by: string): void {
    const put = this.#db.prepare("INSERT INTO program_battery_volumes (surface, battery, item, size, uncached, cached, output, by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (surface, battery, item, size) DO UPDATE SET uncached = MIN(uncached, excluded.uncached), cached = MIN(cached, excluded.cached), output = MIN(output, excluded.output), by = excluded.by");
    for (const v of volumes) put.run(surface, battery, v.item, v.size, v.uncached, v.cached, v.output, by);
  }

  /**
   * Card BT1: a complete run the other machine made, kept as a complete run here with `taken` = {by, at}. Taken only where it is newer than this model's newest complete run
   * (made here or taken); false where it is not, or where a run is the same one again.
   */
  takeBatteryRun(run: { surface: string; model: string; battery: string; input: number; output: number; cacheRead: number | null; ratesReadAt: string | null; figures: { at: string; right: number; of: number } }, by: string, at = new Date()): boolean {
    const have = this.batteryRuns(run.surface, run.model, run.battery).complete;
    const haveAt = have ? ((have.figures as { at?: string } | null)?.at ?? have.finishedAt ?? "") : "";
    // By the instant, not by the text: a time may be written with or without a fraction (`12:00:00Z`, `12:00:00.500Z`).
    if (have && instantOf(haveAt) >= instantOf(run.figures.at)) return false;
    this.#db.prepare("INSERT INTO program_battery_runs (surface, model, battery, started_at, finished_at, status, input_rate, output_rate, cache_rate, rates_read_at, right_n, of_n, figures, taken) VALUES (?, ?, ?, ?, ?, 'complete', ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(run.surface, run.model, run.battery, run.figures.at, run.figures.at, run.input, run.output, run.cacheRead, run.ratesReadAt, run.figures.right, run.figures.of, JSON.stringify(run.figures), JSON.stringify({ by, at: at.toISOString() }));
    // A skip judged before this run was cleared where the model was measured; kept here it would hide the figures (`notMeasured` stands before `measured`).
    const judged = this.batterySkip(run.surface, run.model, run.battery);
    if (judged && instantOf(judged.at) <= instantOf(run.figures.at)) this.#db.prepare("DELETE FROM program_battery_skips WHERE surface = ? AND model = ? AND battery = ?").run(run.surface, run.model, run.battery);
    return true;
  }

  /** Card H8b: a model judged unable to win on the battery id, at the listed rates it was judged at; the first judgement at those rates keeps its time. */
  setBatterySkip(skip: { surface: string; model: string; battery: string; input: number; output: number; projected: number; best: number; bestSe: number; /** Card BT1: when the rates cache this was judged from was read. */ ratesReadAt?: string | null }, at = new Date()): boolean {
    const have = this.batterySkip(skip.surface, skip.model, skip.battery);
    if (have && have.input === skip.input && have.output === skip.output) {
      this.#db.prepare("UPDATE program_battery_skips SET projected = ?, best = ?, best_se = ?, rates_read_at = COALESCE(?, rates_read_at) WHERE surface = ? AND model = ? AND battery = ?").run(skip.projected, skip.best, skip.bestSe, skip.ratesReadAt ?? null, skip.surface, skip.model, skip.battery);
      return false;
    }
    this.#db.prepare("INSERT OR REPLACE INTO program_battery_skips (surface, model, battery, input_rate, output_rate, at, projected, best, best_se, rates_read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(skip.surface, skip.model, skip.battery, skip.input, skip.output, at.toISOString(), skip.projected, skip.best, skip.bestSe, skip.ratesReadAt ?? null);
    return true;
  }

  /**
   * Card BT1: a skip the other machine judged, taken only where it is newer than the skip held here (a later judgement) and no complete run of the model is newer than it.
   * It keeps the judging machine's time. False where it was not taken.
   */
  takeBatterySkip(skip: { surface: string; model: string; battery: string; input: number; output: number; projected: number; best: number; bestSe: number; at: string; ratesReadAt: string | null }): boolean {
    const have = this.batterySkip(skip.surface, skip.model, skip.battery);
    if (have && instantOf(have.at) >= instantOf(skip.at)) return false;
    const done = this.batteryRuns(skip.surface, skip.model, skip.battery).complete;
    if (done && instantOf((done.figures as { at?: string } | null)?.at ?? done.finishedAt ?? "") > instantOf(skip.at)) return false;
    this.#db.prepare("INSERT OR REPLACE INTO program_battery_skips (surface, model, battery, input_rate, output_rate, at, projected, best, best_se, rates_read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(skip.surface, skip.model, skip.battery, skip.input, skip.output, skip.at, skip.projected, skip.best, skip.bestSe, skip.ratesReadAt);
    return true;
  }

  batterySkip(surface: string, model: string, battery: string): { input: number; output: number; at: string; projected: number; best: number; bestSe: number; ratesReadAt: string | null } | null {
    const r = this.#db.prepare("SELECT * FROM program_battery_skips WHERE surface = ? AND model = ? AND battery = ?").get(surface, model, battery) as Record<string, unknown> | undefined;
    return r ? { input: Number(r["input_rate"]), output: Number(r["output_rate"]), at: String(r["at"]), projected: Number(r["projected"]), best: Number(r["best"]), bestSe: Number(r["best_se"]), ratesReadAt: r["rates_read_at"] == null ? String(r["at"]) : String(r["rates_read_at"]) } : null;
  }

  clearBatterySkip(surface: string, model: string, battery: string): boolean {
    return Number(this.#db.prepare("DELETE FROM program_battery_skips WHERE surface = ? AND model = ? AND battery = ?").run(surface, model, battery).changes) > 0;
  }

  /** Card H8b: every skip on a battery id, for the catalog. */
  batterySkips(surface: string, battery: string): { model: string; input: number; output: number; at: string; projected: number; best: number; bestSe: number; ratesReadAt: string | null }[] {
    const rows = this.#db.prepare("SELECT model, input_rate, output_rate, at, projected, best, best_se, rates_read_at FROM program_battery_skips WHERE surface = ? AND battery = ?").all(surface, battery) as Record<string, unknown>[];
    return rows.map((r) => ({ model: String(r["model"]), input: Number(r["input_rate"]), output: Number(r["output_rate"]), at: String(r["at"]), projected: Number(r["projected"]), best: Number(r["best"]), bestSe: Number(r["best_se"]), ratesReadAt: r["rates_read_at"] == null ? String(r["at"]) : String(r["rates_read_at"]) }));
  }

  /** Card H8: the turns of a run, in order. */
  batteryTurns(runId: number): { round: number; item: string; size: string; complete: boolean; ended: string; seconds: number; inputTokens: number | null; cachedTokens: number | null; outputTokens: number | null; costUsd: number | null; right: number; of: number; missed: string }[] {
    const rows = this.#db.prepare("SELECT * FROM program_battery_turns WHERE run_id = ? ORDER BY id").all(runId) as Record<string, unknown>[];
    return rows.map((r) => ({ round: Number(r["round"]), item: String(r["item"]), size: String(r["size"]), complete: Number(r["complete"]) === 1, ended: String(r["ended"]), seconds: Number(r["seconds"]), inputTokens: r["input_tokens"] === null ? null : Number(r["input_tokens"]), cachedTokens: r["cached_tokens"] === null ? null : Number(r["cached_tokens"]), outputTokens: r["output_tokens"] === null ? null : Number(r["output_tokens"]), costUsd: r["cost_usd"] === null ? null : Number(r["cost_usd"]), right: Number(r["right_n"]), of: Number(r["of_n"]), missed: String(r["missed"]) }));
  }

  /**
   * Card WL1: a clearing made here of a wall met elsewhere (see migration 088). One row a wall and clearing node: a second clearing of the same wall
   * (a new row with the same time) replaces the first, which is the later word. Rows older than 14 days, and all but the newest 200 (the number comes before the days: a record dropped leaves a wall open, the safe side), are dropped.
   */
  noteWallClearing(row: WallClearing): void {
    this.#db
      .prepare(
        "INSERT INTO wall_clearings (identity, met_on, wall, detected_at, at, how, by_node) VALUES (?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT (identity, met_on, wall, detected_at, by_node) DO UPDATE SET at = excluded.at, how = excluded.how WHERE excluded.at > wall_clearings.at",
      )
      .run(row.identity, row.metOn, row.wall, row.detectedAt, row.at, row.how, row.by);
    this.#db.prepare("DELETE FROM wall_clearings WHERE at < ?").run(row.at - 14 * 24 * 3_600_000);
    this.#db
      .prepare("DELETE FROM wall_clearings WHERE rowid IN (SELECT rowid FROM wall_clearings ORDER BY at DESC LIMIT -1 OFFSET 200)")
      .run();
  }

  /** Card WL1: the clearings kept for an identity that are no older than `since` (epoch ms), newest first. */
  wallClearings(identity: string, since: number): WallClearing[] {
    const rows = this.#db
      .prepare("SELECT identity, met_on, wall, detected_at, at, how, by_node FROM wall_clearings WHERE identity = ? AND at >= ? ORDER BY at DESC")
      .all(identity, since) as { identity: string; met_on: string; wall: string; detected_at: number; at: number; how: string; by_node: string }[];
    return rows.map((r) => ({ identity: r.identity, metOn: r.met_on, wall: r.wall, detectedAt: r.detected_at, at: r.at, how: r.how === "look" ? "look" : "probe", by: r.by_node }));
  }

  /** Card r2: a site's own limit met on a long run; long starts there wait for the owner. */
  markSeatLongStop(site: SeatSite, at = new Date()): void {
    this.#db.prepare("INSERT OR IGNORE INTO seat_long_stops (site, stopped_at) VALUES (?, ?)").run(site, at.toISOString());
  }

  /** Card r2: the sites whose long runs wait for the owner, oldest first. */
  seatLongStops(): { site: SeatSite; stoppedAt: string }[] {
    return (this.#db.prepare("SELECT site, stopped_at FROM seat_long_stops ORDER BY stopped_at").all() as { site: SeatSite; stopped_at: string }[]).map((r) => ({ site: r.site, stoppedAt: r.stopped_at }));
  }

  /** Card r2: the owner back for the site (its row acknowledged); whether there was a stop. */
  clearSeatLongStop(site: string): boolean {
    return Number(this.#db.prepare("DELETE FROM seat_long_stops WHERE site = ?").run(site).changes) > 0;
  }

  /** Start-and-check (limit 5): addresses cleared 24 hours after a run's final state; how many. */
  clearSeatRunAddresses(at = new Date()): number {
    const before = new Date(at.getTime() - 24 * 3_600_000).toISOString();
    return Number(this.#db.prepare("UPDATE seat_runs SET address = NULL WHERE address IS NOT NULL AND finished_at IS NOT NULL AND finished_at <= ?").run(before).changes);
  }

  /** A seat turn begun: its row, `running`, by sizes and checksums. */
  startSeatTurn(turn: SeatTurnStart, at = new Date()): number {
    for (const [field, value] of [["inputChars", turn.inputChars], ["inputFnv", turn.inputFnv]] as const) {
      if (!Number.isInteger(value) || value < 0) throw new Error(`a seat turn's ${field} is a whole number, not ${value}`);
    }
    const result = this.#db
      .prepare("INSERT INTO seat_turns (request_id, started_at, site, mode, input_chars, input_fnv, method, pieces, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running')")
      .run(turn.requestId, at.toISOString(), turn.site, turn.mode, turn.inputChars, turn.inputFnv, turn.method, turn.pieces);
    return Number(result.lastInsertRowid);
  }

  /** A seat turn ended. */
  finishSeatTurn(id: number, end: SeatTurnEnd, at = new Date()): void {
    const json = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value));
    this.#db
      .prepare(
        "UPDATE seat_turns SET finished_at = ?, outcome = ?, error = ?, by = ?, gate = ?, raw_differs = ?, reply_chars = ?, reply_fnv = ?, timings = ?, steps = ?, tokens = ?, restored = ? WHERE id = ?",
      )
      .run(at.toISOString(), end.outcome, end.error, json(end.by), end.gate, end.rawDiffers === null ? null : end.rawDiffers ? 1 : 0, end.replyChars, end.replyFnv, json(end.timings), end.steps, json(end.tokens), end.restored === null ? null : end.restored ? 1 : 0, id);
  }

  /** Card P1c: when a site's seat turns started at or after `since` (epoch ms), oldest first: this node's own rows, what a hold carries of the account's use. */
  seatTurnTimes(site: string, since: number, requestIdPrefix?: string): number[] {
    // Card DT1: with a client's prefix, only the turns its requests caused.
    const rows = (requestIdPrefix === undefined
      ? this.#db.prepare("SELECT started_at FROM seat_turns WHERE site = ? AND started_at >= ? ORDER BY started_at").all(site, new Date(since).toISOString())
      : this.#db.prepare("SELECT started_at FROM seat_turns WHERE site = ? AND started_at >= ? AND substr(request_id, 1, ?) = ? ORDER BY started_at").all(site, new Date(since).toISOString(), requestIdPrefix.length, requestIdPrefix)) as { started_at: string }[];
    return rows.map((r) => Date.parse(r.started_at)).filter((at) => Number.isFinite(at));
  }

  /**
   * How many seat turns started at or after `since` (the day's budget, card t1-5): refusals before a turn are not rows. Card P1c: and, with no caller's
   * prefix, the turns another node made on an account whose hold this node took (`hold_standby_use`, key `adopted:seat`), the budget being one figure.
   */
  countSeatTurnsSince(since: Date, requestIdPrefix?: string): number {
    // Card g1: a caller's own, by its request ids' prefix (googlong's "googlong:"), for its ceiling.
    if (requestIdPrefix !== undefined) {
      const mine = Number((this.#db.prepare("SELECT COUNT(*) AS n FROM seat_turns WHERE started_at >= ? AND substr(request_id, 1, ?) = ?").get(since.toISOString(), requestIdPrefix.length, requestIdPrefix) as { n: number }).n);
      // Card DT1 (contract multi-node §14.2c): and the turns of that client another node made on an account whose hold this node took or reads (`adopted:seat:<client>`).
      const client = clientOfPrefix(requestIdPrefix);
      const adopted = client === null ? 0 : Number((this.#db.prepare("SELECT COUNT(*) AS n FROM hold_standby_use WHERE key = ? AND at >= ?").get(`adopted:seat:${client}`, since.getTime()) as { n: number }).n);
      return mine + adopted;
    }
    const own = Number((this.#db.prepare("SELECT COUNT(*) AS n FROM seat_turns WHERE started_at >= ?").get(since.toISOString()) as { n: number }).n);
    const adopted = Number((this.#db.prepare("SELECT COUNT(*) AS n FROM hold_standby_use WHERE key = 'adopted:seat' AND at >= ?").get(since.getTime()) as { n: number }).n);
    return own + adopted;
  }

  /** The latest seat turns, newest first. */
  seatTurns(limit = 50): SeatTurnRow[] {
    return (this.#db.prepare(`SELECT * FROM seat_turns ORDER BY id DESC LIMIT ?`).all(limit) as unknown as SeatTurnDbRow[]).map(seatTurnOf);
  }

  /** A program turn begun: its row, `running`, by settings and sizes. */
  startProgramTurn(turn: ProgramTurnStart, at = new Date()): number {
    const result = this.#db
      .prepare("INSERT INTO program_turns (request_id, surface, started_at, model, effort, tools, permission, input_chars, files_in, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running')")
      .run(turn.requestId, turn.surface, at.toISOString(), turn.model, turn.effort, JSON.stringify(turn.tools), turn.permission, turn.inputChars, turn.filesIn);
    return Number(result.lastInsertRowid);
  }

  /** A program turn ended: how, with what the program read back, its usage, trace and the child's environment by counts. */
  finishProgramTurn(id: number, end: ProgramTurnEnd, at = new Date()): void {
    const json = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value));
    this.#db
      .prepare(
        "UPDATE program_turns SET finished_at = ?, outcome = ?, finish = ?, error = ?, kind = ?, exit_code = ?, waited_ms = ?, model = COALESCE(?, model), effort = COALESCE(?, effort), reply_chars = ?, artifacts = ?, usage = ?, trace = ?, env = ? WHERE id = ?",
      )
      .run(at.toISOString(), end.outcome, end.finish, end.error, end.kind, end.exitCode, end.waitedMs, end.model, end.effort, end.replyChars, end.artifacts, json(end.usage), json(end.trace), json(end.env), id);
  }

  /** Contract program-seats §37: a `keep: false` turn marked until what it leaves is removed; again with the program's id for its conversation, once that is known. */
  markUnkept(turnId: number, way: UnkeptTurn["way"], session: string | null = null): void {
    this.#db.prepare("INSERT INTO program_turns_unkept (turn_id, way, session) VALUES (?, ?, ?) ON CONFLICT (turn_id) DO UPDATE SET session = excluded.session").run(turnId, way, session);
  }

  dropUnkept(turnId: number): void {
    this.#db.prepare("DELETE FROM program_turns_unkept WHERE turn_id = ?").run(turnId);
  }

  /** The turns still marked, oldest first. */
  unkeptTurns(): UnkeptTurn[] {
    return this.#db.prepare("SELECT u.turn_id AS turnId, u.way, u.session, t.surface, t.request_id AS requestId FROM program_turns_unkept u JOIN program_turns t ON t.id = u.turn_id ORDER BY u.turn_id").all() as unknown as UnkeptTurn[];
  }

  /**
   * Card PS1: what a program's turns say of it. `good`: when its last good turn ended. `failed`: the turns after it that went wrong by the program's own fault (it crashed, or it
   * said it is not signed in), and `first` when the first of them began. Not counted: an allowance that is out, a turn refused for its request's own fault (a model, a file, a tool),
   * one stopped or cancelled, one a stopped daemon left, and one still running.
   */
  programAnswers(surface: string): { good: string | null; failed: number; first: string | null } {
    const good = (this.#db.prepare("SELECT MAX(finished_at) AS at FROM program_turns WHERE surface = ? AND outcome = 'ok'").get(surface) as { at: string | null }).at;
    const bad = this.#db
      .prepare("SELECT COUNT(*) AS n, MIN(started_at) AS first FROM program_turns WHERE surface = ? AND outcome = 'failed' AND error IN ('crash', 'auth_required') AND started_at > ?")
      .get(surface, good ?? "") as { n: number; first: string | null };
    return { good, failed: Number(bad.n), first: bad.first };
  }

  /** The latest program turns, newest first. */
  programTurns(limit = 50): ProgramTurnRow[] {
    const parse = (text: unknown) => (typeof text === "string" ? (JSON.parse(text) as unknown) : null);
    return (this.#db.prepare("SELECT * FROM program_turns ORDER BY id DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map((row) => ({
      id: Number(row["id"]),
      requestId: (row["request_id"] as string | null) ?? null,
      surface: String(row["surface"]),
      startedAt: String(row["started_at"]),
      finishedAt: (row["finished_at"] as string | null) ?? null,
      model: (row["model"] as string | null) ?? null,
      effort: (row["effort"] as string | null) ?? null,
      tools: (parse(row["tools"]) as string[] | null) ?? [],
      permission: (row["permission"] as string | null) ?? null,
      inputChars: Number(row["input_chars"] ?? 0),
      filesIn: Number(row["files_in"] ?? 0),
      outcome: row["outcome"] as ProgramTurnRow["outcome"],
      finish: (row["finish"] as string | null) ?? null,
      error: (row["error"] as string | null) ?? null,
      kind: (row["kind"] as string | null) ?? null,
      exitCode: row["exit_code"] === null || row["exit_code"] === undefined ? null : Number(row["exit_code"]),
      waitedMs: row["waited_ms"] === null || row["waited_ms"] === undefined ? null : Number(row["waited_ms"]),
      replyChars: row["reply_chars"] === null || row["reply_chars"] === undefined ? null : Number(row["reply_chars"]),
      artifacts: row["artifacts"] === null || row["artifacts"] === undefined ? null : Number(row["artifacts"]),
      usage: parse(row["usage"]),
      trace: parse(row["trace"]),
      env: parse(row["env"]),
      groupId: (row["group_id"] as string | null) ?? null,
      passedOver: parse(row["passed_over"]) as { site: string; reason: string }[] | null,
    }));
  }

  /**
   * Front door card F2: whether another request of the same group (24 h, not released) is placed on this vendor (where the model's
   * is known) or this plan. The request's own rows never conflict: its fall-over to a second candidate of one vendor stands.
   */
  placementConflict(group: string, requestId: string, vendor: string | null, plan: string, since: Date): boolean {
    const row = this.#db
      .prepare("SELECT 1 AS hit FROM placement_groups WHERE group_id = ? AND request_id <> ? AND released_at IS NULL AND placed_at >= ? AND ((? IS NOT NULL AND vendor = ?) OR plan = ?) LIMIT 1")
      .get(group, requestId, since.toISOString(), vendor, vendor, plan);
    return row !== undefined;
  }

  /** A request was placed on a vendor and plan within its group. */
  placeInGroup(row: { group: string; requestId: string; vendor: string | null; plan: string }, at = new Date()): void {
    this.#db.prepare("INSERT INTO placement_groups (group_id, request_id, vendor, plan, placed_at) VALUES (?, ?, ?, ?, ?)").run(row.group, row.requestId, row.vendor, row.plan, at.toISOString());
  }

  /** The request's candidate ended before an answer: its place in the group is given up (the row is kept, marked). */
  releasePlacement(group: string, requestId: string, at = new Date()): void {
    this.#db.prepare("UPDATE placement_groups SET released_at = ? WHERE group_id = ? AND request_id = ? AND released_at IS NULL").run(at.toISOString(), group, requestId);
  }

  /** A group's placements, oldest first (for the daemon's own look and its tests). */
  placementGroup(group: string): { requestId: string; vendor: string | null; plan: string; placedAt: string; releasedAt: string | null }[] {
    return (this.#db.prepare("SELECT * FROM placement_groups WHERE group_id = ? ORDER BY id").all(group) as Record<string, unknown>[]).map((r) => ({
      requestId: String(r["request_id"]),
      vendor: (r["vendor"] as string | null) ?? null,
      plan: String(r["plan"]),
      placedAt: String(r["placed_at"]),
      releasedAt: (r["released_at"] as string | null) ?? null,
    }));
  }

  /** The group and the candidates passed over, on the request's latest program turn row (ids and names, never text). */
  notePlacement(requestId: string, note: { group: string | null; passedOver: readonly { site: string; reason: string }[] }): void {
    this.#db
      .prepare("UPDATE program_turns SET group_id = ?, passed_over = ? WHERE id = (SELECT MAX(id) FROM program_turns WHERE request_id = ?)")
      .run(note.group, JSON.stringify(note.passedOver), requestId);
  }

  /** The group and the candidates passed over, on the request's latest seat turn row (ids and names, never text). */
  noteSeatPlacement(requestId: string, note: { group: string | null; passedOver: readonly { site: string; reason: string }[] }): void {
    this.#db
      .prepare("UPDATE seat_turns SET group_id = ?, passed_over = ? WHERE id = (SELECT MAX(id) FROM seat_turns WHERE request_id = ?)")
      .run(note.group, JSON.stringify(note.passedOver), requestId);
  }

  /**
   * Front door card F3: a web site passed over by placement (migration 069). `until` is the reset stated or an hour on; a challenge has
   * none. Held again while held keeps its first `held_at`; held after it was cleared starts anew. Updated, never deleted.
   */
  holdSeatSite(site: string, kind: "signed_out" | "allowance" | "challenge", until: Date | null, at = new Date()): void {
    this.#db
      .prepare(
        `INSERT INTO seat_site_holds (site, kind, held_at, until, cleared_at) VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT (site, kind) DO UPDATE SET held_at = CASE WHEN cleared_at IS NULL THEN held_at ELSE excluded.held_at END, until = excluded.until, cleared_at = NULL`,
      )
      .run(site, kind, at.toISOString(), until ? until.toISOString() : null);
  }

  /** The holds in force at `now`: not cleared, and (but a challenge's) not past their `until`. Oldest first. */
  seatSiteHolds(now = new Date()): { site: string; kind: "signed_out" | "allowance" | "challenge"; heldAt: string; until: string | null }[] {
    const rows = this.#db
      .prepare("SELECT site, kind, held_at, until FROM seat_site_holds WHERE cleared_at IS NULL AND (until IS NULL OR until > ?) ORDER BY held_at")
      .all(now.toISOString()) as { site: string; kind: "signed_out" | "allowance" | "challenge"; held_at: string; until: string | null }[];
    return rows.map((r) => ({ site: r.site, kind: r.kind, heldAt: r.held_at, until: r.until }));
  }

  /** A hold cleared (the owner's acknowledge of a challenge's row, or a good turn on the site for the timed kinds); whether one was in force. */
  clearSeatSiteHold(site: string, kind: "signed_out" | "allowance" | "challenge", at = new Date()): boolean {
    return Number(this.#db.prepare("UPDATE seat_site_holds SET cleared_at = ? WHERE site = ? AND kind = ? AND cleared_at IS NULL").run(at.toISOString(), site, kind).changes) > 0;
  }

  /** Program turns a daemon left `running` marked failed, at boot; how many. Their programs went with the daemon. */
  failRunningProgramTurns(at = new Date()): number {
    return Number(this.#db.prepare("UPDATE program_turns SET outcome = 'failed', error = 'the daemon stopped during the turn', kind = 'crash', finished_at = ? WHERE outcome = 'running'").run(at.toISOString()).changes);
  }

  /* ---------- pay-per-use accounts (card P1) ---------- */

  #paygRow(row: Record<string, unknown>): PaygAccountRow {
    return {
      id: String(row["id"]),
      provider: String(row["provider"]),
      label: String(row["label"]),
      fingerprint: String(row["fingerprint"]),
      shared: Number(row["shared"]) === 1,
      capPerDayUsd: row["cap_per_day_usd"] === null || row["cap_per_day_usd"] === undefined ? null : Number(row["cap_per_day_usd"]),
      createdAt: String(row["created_at"]),
      updatedAt: String(row["updated_at"]),
      verifiedAt: (row["verified_at"] as string | null) ?? null,
      verifiedOk: row["verified_ok"] === null || row["verified_ok"] === undefined ? null : Number(row["verified_ok"]) === 1,
      verifiedCode: (row["verified_code"] as string | null) ?? null,
      creditLeftUsd: row["credit_left_usd"] === null || row["credit_left_usd"] === undefined ? null : Number(row["credit_left_usd"]),
      kind: row["kind"] === "search" || row["kind"] === "media" ? row["kind"] : "inference",
    };
  }

  paygAccounts(): PaygAccountRow[] {
    return (this.#db.prepare("SELECT * FROM payg_accounts ORDER BY created_at, rowid").all() as Record<string, unknown>[]).map((row) => this.#paygRow(row));
  }

  paygAccount(id: string): PaygAccountRow | null {
    const row = this.#db.prepare("SELECT * FROM payg_accounts WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.#paygRow(row) : null;
  }

  insertPaygAccount(account: Omit<PaygAccountRow, "updatedAt" | "verifiedAt" | "verifiedOk" | "verifiedCode" | "creditLeftUsd" | "createdAt">, at = new Date()): PaygAccountRow {
    const stamp = at.toISOString();
    this.#db
      .prepare("INSERT INTO payg_accounts (id, provider, label, fingerprint, shared, cap_per_day_usd, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(account.id, account.provider, account.label, account.fingerprint, account.shared ? 1 : 0, account.capPerDayUsd, account.kind, stamp, stamp);
    return this.paygAccount(account.id)!;
  }

  /** Change an account's label, cap or `shared`; absent fields stay. Null when there is no such account. */
  updatePaygAccount(id: string, change: { label?: string; capPerDayUsd?: number | null; shared?: boolean }, at = new Date()): PaygAccountRow | null {
    const sets: string[] = ["updated_at = ?"];
    const values: (string | number | null)[] = [at.toISOString()];
    if (change.label !== undefined) (sets.push("label = ?"), values.push(change.label));
    if (change.capPerDayUsd !== undefined) (sets.push("cap_per_day_usd = ?"), values.push(change.capPerDayUsd));
    if (change.shared !== undefined) (sets.push("shared = ?"), values.push(change.shared ? 1 : 0));
    const result = this.#db.prepare(`UPDATE payg_accounts SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
    return Number(result.changes) === 0 ? null : this.paygAccount(id);
  }

  /** A new key for an account: the fingerprint changes and the last check no longer describes it. */
  replacePaygFingerprint(id: string, fingerprint: string, at = new Date()): PaygAccountRow | null {
    const result = this.#db.prepare("UPDATE payg_accounts SET fingerprint = ?, updated_at = ?, verified_at = NULL, verified_ok = NULL, verified_code = NULL, credit_left_usd = NULL WHERE id = ?").run(fingerprint, at.toISOString(), id);
    return Number(result.changes) === 0 ? null : this.paygAccount(id);
  }

  /** Card NK3: the same account's key, come from another machine (or, empty, taken back): nothing of the row but the fingerprint, so an edit made elsewhere still wins. */
  adoptPaygKey(id: string, fingerprint: string): void {
    this.#db.prepare("UPDATE payg_accounts SET fingerprint = ? WHERE id = ?").run(fingerprint, id);
  }

  /** Card NK3: the key here is no longer the account's: as if there were none, and its last check says nothing of the new one. */
  stalePaygKey(id: string): void {
    this.#db.prepare("UPDATE payg_accounts SET fingerprint = '', verified_at = NULL, verified_ok = NULL, verified_code = NULL, credit_left_usd = NULL WHERE id = ?").run(id);
  }

  /** Record what a provider check said: when, whether it passed, why not (a short word), and any credit it states. */
  setPaygCheck(id: string, check: { ok: boolean; code: string | null; creditLeftUsd: number | null }, at = new Date()): void {
    this.#db
      .prepare("UPDATE payg_accounts SET verified_at = ?, verified_ok = ?, verified_code = ?, credit_left_usd = ? WHERE id = ?")
      .run(at.toISOString(), check.ok ? 1 : 0, check.code, check.creditLeftUsd, id);
  }

  /* ---------- subscriptions (card P2b) ---------- */

  #subRow(row: Record<string, unknown>): PaygSubscriptionRow {
    return {
      id: String(row["id"]),
      provider: String(row["provider"]),
      plan: String(row["plan"]),
      priceUsd: row["price_usd"] === null || row["price_usd"] === undefined ? null : Number(row["price_usd"]),
      interval: row["interval"] === "year" ? "year" : "month",
      renewDay: row["renew_day"] === null || row["renew_day"] === undefined ? null : Number(row["renew_day"]),
      surfaces: JSON.parse(String(row["surfaces"])) as string[],
      note: String(row["note"]),
      createdAt: String(row["created_at"]),
      updatedAt: String(row["updated_at"]),
    };
  }

  paygSubscriptions(): PaygSubscriptionRow[] {
    return (this.#db.prepare("SELECT * FROM payg_subscriptions ORDER BY created_at, rowid").all() as Record<string, unknown>[]).map((row) => this.#subRow(row));
  }

  paygSubscription(id: string): PaygSubscriptionRow | null {
    const row = this.#db.prepare("SELECT * FROM payg_subscriptions WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.#subRow(row) : null;
  }

  insertPaygSubscription(sub: Omit<PaygSubscriptionRow, "createdAt" | "updatedAt">, at = new Date()): PaygSubscriptionRow {
    const stamp = at.toISOString();
    this.#db
      .prepare("INSERT INTO payg_subscriptions (id, provider, plan, price_usd, interval, renew_day, surfaces, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(sub.id, sub.provider, sub.plan, sub.priceUsd, sub.interval, sub.renewDay, JSON.stringify(sub.surfaces), sub.note, stamp, stamp);
    return this.paygSubscription(sub.id)!;
  }

  /** Change any of a plan's fields; absent ones stay. Null when there is no such plan. */
  updatePaygSubscription(id: string, change: Partial<Omit<PaygSubscriptionRow, "id" | "createdAt" | "updatedAt">>, at = new Date()): PaygSubscriptionRow | null {
    const sets: string[] = ["updated_at = ?"];
    const values: (string | number | null)[] = [at.toISOString()];
    const set = (column: string, value: string | number | null) => (sets.push(`${column} = ?`), values.push(value));
    if (change.provider !== undefined) set("provider", change.provider);
    if (change.plan !== undefined) set("plan", change.plan);
    if (change.priceUsd !== undefined) set("price_usd", change.priceUsd);
    if (change.interval !== undefined) set("interval", change.interval);
    if (change.renewDay !== undefined) set("renew_day", change.renewDay);
    if (change.surfaces !== undefined) set("surfaces", JSON.stringify(change.surfaces));
    if (change.note !== undefined) set("note", change.note);
    const result = this.#db.prepare(`UPDATE payg_subscriptions SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
    return Number(result.changes) === 0 ? null : this.paygSubscription(id);
  }

  deletePaygSubscription(id: string): boolean {
    this.#db.prepare("DELETE FROM payg_plan_readings WHERE subscription_id = ?").run(id);
    this.#db.prepare("DELETE FROM plan_allowance WHERE subscription_id = ?").run(id);
    return Number(this.#db.prepare("DELETE FROM payg_subscriptions WHERE id = ?").run(id).changes) > 0;
  }

  deletePaygAccount(id: string): boolean {
    this.#db.prepare("DELETE FROM payg_readings WHERE account_id = ?").run(id);
    this.#db.prepare("DELETE FROM payg_month_caps WHERE account_id = ?").run(id);
    return Number(this.#db.prepare("DELETE FROM payg_accounts WHERE id = ?").run(id).changes) > 0;
  }

  /* ---------- the sealed copies' own record (card P3) ---------- */

  paygSealed(): PaygSealedRow[] {
    return (this.#db.prepare("SELECT * FROM payg_sealed ORDER BY account_id").all() as Record<string, unknown>[]).map((r) => this.#sealedRow(r));
  }

  #sealedRow(r: Record<string, unknown>): PaygSealedRow {
    return {
      accountId: String(r["account_id"]),
      kid: String(r["kid"]),
      fingerprint: String(r["fingerprint"]),
      sealedAt: String(r["sealed_at"]),
      deletedAt: typeof r["deleted_at"] === "string" ? r["deleted_at"] : null,
      deletedWhy: typeof r["deleted_why"] === "string" ? r["deleted_why"] : null,
      unusableSince: typeof r["unusable_since"] === "string" ? r["unusable_since"] : null,
    };
  }

  /** A copy written: the row says one is there now (a deletion's marks are cleared). */
  setPaygSealed(accountId: string, kid: string, fingerprint: string, sealedAt: string): void {
    this.#db
      .prepare(
        "INSERT INTO payg_sealed (account_id, kid, fingerprint, sealed_at, deleted_at, deleted_why, unusable_since) VALUES (?, ?, ?, ?, NULL, NULL, NULL) " +
          "ON CONFLICT(account_id) DO UPDATE SET kid = excluded.kid, fingerprint = excluded.fingerprint, sealed_at = excluded.sealed_at, deleted_at = NULL, deleted_why = NULL, unusable_since = NULL",
      )
      .run(accountId, kid, fingerprint, sealedAt);
  }

  /** A copy deleted from the cloud: the row stays, marked, so the page can say why nothing is there. */
  markPaygUnsealed(accountId: string, at: string, why: string): void {
    this.#db.prepare("UPDATE payg_sealed SET deleted_at = ?, deleted_why = ? WHERE account_id = ?").run(at, why, accountId);
  }

  /** When the key was first found unusable (a time), or usable again (null). */
  setPaygUnusableSince(accountId: string, since: string | null): void {
    this.#db.prepare("UPDATE payg_sealed SET unusable_since = ? WHERE account_id = ?").run(since, accountId);
  }

  /** The account is gone and so is its copy: the row goes too. */
  forgetPaygSealed(accountId: string): void {
    this.#db.prepare("DELETE FROM payg_sealed WHERE account_id = ?").run(accountId);
  }

  /* ---------- spend reported by bloomwinnow (card P4) ---------- */

  /** A spend document kept. False when this document id is already here (a second read changes nothing). */
  addPaygSpend(r: PaygSpendRow, seenAt: string): boolean {
    const result = this.#db
      .prepare("INSERT OR IGNORE INTO payg_spend (doc_id, at, day, account_id, provider, model, input_tokens, output_tokens, cost_usd, cost_from, request_id, step, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(r.docId, r.at, r.day, r.accountId, r.provider, r.model, r.inputTokens, r.outputTokens, r.costUsd, r.costFrom, r.requestId, r.step, seenAt);
    return Number(result.changes) > 0;
  }

  /** What an account has spent on a day (YYYY-MM-DD), in dollars, by the reports kept. */
  paygSpentOn(accountId: string, day: string): number {
    const row = this.#db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM payg_spend WHERE account_id = ? AND day = ?").get(accountId, day) as { usd: number };
    return Math.round(Number(row.usd) * 1e6) / 1e6;
  }

  /** Each account's spend and call count from `fromDay` on, newest call last: the page's "spend by account". */
  paygSpendByAccount(fromDay: string): { accountId: string; usd: number; calls: number; lastAt: string }[] {
    const rows = this.#db
      .prepare("SELECT account_id, SUM(cost_usd) AS usd, COUNT(*) AS calls, MAX(at) AS last_at FROM payg_spend WHERE day >= ? GROUP BY account_id ORDER BY account_id")
      .all(fromDay) as { account_id: string; usd: number; calls: number; last_at: string }[];
    return rows.map((r) => ({ accountId: r.account_id, usd: Math.round(Number(r.usd) * 1e6) / 1e6, calls: Number(r.calls), lastAt: r.last_at }));
  }

  /** What an account's reports kept from an instant (ISO) on add up to, and when the last was; card P4: the UTC day's and month's, for the profile. */
  paygSpentFrom(accountId: string, fromAt: string): { usd: number; lastAt: string | null } {
    const row = this.#db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd, MAX(at) AS last FROM payg_spend WHERE account_id = ? AND at >= ?").get(accountId, fromAt) as { usd: number; last: string | null };
    return { usd: Math.round(Number(row.usd) * 1e6) / 1e6, lastAt: typeof row.last === "string" ? row.last : null };
  }

  /** What an account has spent from `fromDay` (YYYY-MM-DD) on, in dollars, by the reports kept (card P4: the month's). */
  paygSpentSince(accountId: string, fromDay: string): number {
    const row = this.#db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM payg_spend WHERE account_id = ? AND day >= ?").get(accountId, fromDay) as { usd: number };
    return Math.round(Number(row.usd) * 1e6) / 1e6;
  }

  /* ---------- the fallback scheme the owner saves for bloomwinnow (card P4) ---------- */

  /** The scheme as the owner last saved it, or null before the owner's first Save. */
  paymentsScheme(): { tiers: SchemeTier[]; crowdMax: number; setAt: string } | null {
    const row = this.#db.prepare("SELECT * FROM payments_scheme WHERE id = 1").get() as Record<string, unknown> | undefined;
    return row ? { tiers: JSON.parse(String(row["tiers"])) as SchemeTier[], crowdMax: Number(row["crowd_max"]), setAt: String(row["set_at"]) } : null;
  }

  /** Replace the scheme and the month caps in one step: `caps` is each paid entry's cap; an entry left out has none. The owner's Save press only. */
  savePaymentsScheme(scheme: { tiers: SchemeTier[]; crowdMax: number }, caps: Record<string, number>, at: string): void {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("INSERT INTO payments_scheme (id, tiers, crowd_max, set_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET tiers = excluded.tiers, crowd_max = excluded.crowd_max, set_at = excluded.set_at").run(JSON.stringify(scheme.tiers), scheme.crowdMax, at);
      this.#db.prepare("DELETE FROM payg_month_caps").run();
      for (const [id, cap] of Object.entries(caps)) this.#db.prepare("INSERT INTO payg_month_caps (account_id, cap_usd, set_at) VALUES (?, ?, ?)").run(id, cap, at);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Each paid entry's month cap in dollars, by account id. */
  paygMonthCaps(): Record<string, number> {
    const rows = this.#db.prepare("SELECT account_id, cap_usd FROM payg_month_caps").all() as { account_id: string; cap_usd: number }[];
    return Object.fromEntries(rows.map((r) => [r.account_id, Number(r.cap_usd)]));
  }

  paygSpendCursor(): string | null {
    const row = this.#db.prepare("SELECT last_at FROM payg_spend_cursor WHERE id = 1").get() as { last_at: string } | undefined;
    return row ? row.last_at : null;
  }

  /** The newest `at` seen; it only moves forward. */
  setPaygSpendCursor(at: string): void {
    this.#db.prepare("INSERT INTO payg_spend_cursor (id, last_at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET last_at = excluded.last_at WHERE excluded.last_at > payg_spend_cursor.last_at").run(at);
  }

  /* ---------- readings from the providers (card D1) ---------- */

  #readingRow(row: Record<string, unknown>): PaygReadingRow {
    const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
    return {
      accountId: String(row["account_id"]),
      at: String(row["at"]),
      balanceUsd: num(row["balance_usd"]),
      spentUsd: num(row["spent_usd"]),
      period: row["period"] === "day" || row["period"] === "month" ? row["period"] : null,
      spentTodayUsd: num(row["spent_today_usd"]),
      usageNote: (row["usage_note"] as string | null) ?? null,
      meters: typeof row["meters"] === "string" ? (JSON.parse(row["meters"]) as PaygMeter[]) : null,
      promo: typeof row["promo"] === "string" ? (JSON.parse(row["promo"]) as PromoCredit[]) : null,
      source: row["source"] === "console" || row["source"] === "page" ? row["source"] : "api",
      ok: Number(row["ok"]) === 1,
      code: (row["code"] as string | null) ?? null,
    };
  }

  addPaygReading(r: PaygReadingRow): void {
    this.#db
      .prepare("INSERT INTO payg_readings (account_id, at, balance_usd, spent_usd, period, spent_today_usd, usage_note, meters, promo, source, ok, code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(r.accountId, r.at, r.balanceUsd, r.spentUsd, r.period, r.spentTodayUsd, r.usageNote, r.meters ? JSON.stringify(r.meters) : null, r.promo ? JSON.stringify(r.promo) : null, r.source, r.ok ? 1 : 0, r.code);
  }

  /* ---------- plan credit and top-up credit (card N1) ---------- */

  /** One reading of how a provider's credit divides: what its plan grants, what the owner topped up himself, and what this period spent. */
  addPlanCreditReading(r: PlanCreditRow): void {
    this.#db.prepare("INSERT INTO plan_credit_readings (provider, at, subscription_usd, topup_usd, spent_period_usd, granted_usd) VALUES (?, ?, ?, ?, ?, ?)").run(r.provider, r.at, r.subscriptionUsd, r.topupUsd, r.spentPeriodUsd, r.grantedUsd ?? null);
  }

  /** The newest plan-credit reading of a provider, or null. */
  latestPlanCredit(provider: string): PlanCreditRow | null {
    const row = this.#db.prepare("SELECT * FROM plan_credit_readings WHERE provider = ? ORDER BY at DESC, id DESC LIMIT 1").get(provider) as Record<string, unknown> | undefined;
    return row ? { provider: String(row["provider"]), at: String(row["at"]), subscriptionUsd: Number(row["subscription_usd"]), topupUsd: Number(row["topup_usd"]), spentPeriodUsd: row["spent_period_usd"] === null || row["spent_period_usd"] === undefined ? null : Number(row["spent_period_usd"]), grantedUsd: row["granted_usd"] === null || row["granted_usd"] === undefined ? null : Number(row["granted_usd"]) } : null;
  }

  /** The newest reading of an account, or null; of one source (`api` or `page`) when given (card D2). */
  latestPaygReading(accountId: string, source?: "api" | "page"): PaygReadingRow | null {
    const row = (source === undefined
      ? this.#db.prepare("SELECT * FROM payg_readings WHERE account_id = ? ORDER BY at DESC, id DESC LIMIT 1").get(accountId)
      : this.#db.prepare("SELECT * FROM payg_readings WHERE account_id = ? AND source = ? ORDER BY at DESC, id DESC LIMIT 1").get(accountId, source)) as Record<string, unknown> | undefined;
    return row ? this.#readingRow(row) : null;
  }

  /* ---------- account pages (card D2) ---------- */

  #planReadingRow(row: Record<string, unknown>): PaygPlanReadingRow {
    return {
      pageId: String(row["page_id"]),
      subscriptionId: (row["subscription_id"] as string | null) ?? null,
      at: String(row["at"]),
      plan: (row["plan"] as string | null) ?? null,
      renewsOn: (row["renews_on"] as string | null) ?? null,
      usage: typeof row["usage"] === "string" ? (JSON.parse(row["usage"]) as PaygPlanReadingRow["usage"]) : null,
      ok: Number(row["ok"]) === 1,
      code: String(row["code"]),
    };
  }

  addPaygPlanReading(r: PaygPlanReadingRow): void {
    this.#db
      .prepare("INSERT INTO payg_plan_readings (page_id, subscription_id, at, plan, renews_on, usage, ok, code) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(r.pageId, r.subscriptionId, r.at, r.plan, r.renewsOn, r.usage ? JSON.stringify(r.usage) : null, r.ok ? 1 : 0, r.code);
  }

  /** Plan-page readings, oldest first: of one subscription and/or page, from `since` on; at most `limit`, the newest. */
  paygPlanReadings(opts: { subscriptionId?: string; pageId?: string; since?: string; okOnly?: boolean; limit?: number } = {}): PaygPlanReadingRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.subscriptionId !== undefined) (where.push("subscription_id = ?"), args.push(opts.subscriptionId));
    if (opts.pageId !== undefined) (where.push("page_id = ?"), args.push(opts.pageId));
    if (opts.since !== undefined) (where.push("at >= ?"), args.push(opts.since));
    if (opts.okOnly) where.push("ok = 1");
    const rows = this.#db
      .prepare(`SELECT * FROM (SELECT * FROM payg_plan_readings ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT ?) ORDER BY at, id`)
      .all(...args, opts.limit ?? 1000) as Record<string, unknown>[];
    return rows.map((row) => this.#planReadingRow(row));
  }

  #pageStateRow(row: Record<string, unknown>): PaygPageStateRow {
    return { pageId: String(row["page_id"]), lastAt: String(row["last_at"]), code: String(row["code"]), heldAt: (row["held_at"] as string | null) ?? null, heldWhy: (row["held_why"] as string | null) ?? null, node: (row["node"] as string | null) ?? null };
  }

  paygPageStates(): PaygPageStateRow[] {
    return (this.#db.prepare("SELECT * FROM payg_page_state").all() as Record<string, unknown>[]).map((r) => this.#pageStateRow(r));
  }

  paygPageState(pageId: string): PaygPageStateRow | null {
    const row = this.#db.prepare("SELECT * FROM payg_page_state WHERE page_id = ?").get(pageId) as Record<string, unknown> | undefined;
    return row ? this.#pageStateRow(row) : null;
  }

  /** The visit just made; a hold, once set, stays until `releasePaygPage`. `node`: the node that made it (card NC1); null where it is not known. */
  notePaygPageVisit(pageId: string, at: string, code: string, hold: string | null, node: string | null = null): void {
    this.#db
      .prepare(
        "INSERT INTO payg_page_state (page_id, last_at, code, held_at, held_why, node) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(page_id) DO UPDATE SET last_at = excluded.last_at, code = excluded.code, node = excluded.node, held_at = COALESCE(payg_page_state.held_at, excluded.held_at), held_why = COALESCE(payg_page_state.held_why, excluded.held_why)",
      )
      .run(pageId, at, code, hold ? at : null, hold, node);
  }

  releasePaygPage(pageId: string): boolean {
    return Number(this.#db.prepare("UPDATE payg_page_state SET held_at = NULL, held_why = NULL WHERE page_id = ? AND held_at IS NOT NULL").run(pageId).changes) > 0;
  }

  /* ---------- plan allowance (card D3b) ---------- */

  addPlanAllowance(r: PlanAllowanceRow): void {
    this.#db
      .prepare("INSERT INTO plan_allowance (subscription_id, at, source, windows, extras, ok, code) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(r.subscriptionId, r.at, r.source, JSON.stringify(r.windows), JSON.stringify(r.extras), r.ok ? 1 : 0, r.code);
  }

  /** The newest reading of each plan, good or not, by subscription id. */
  latestPlanAllowances(): Record<string, PlanAllowanceRow> {
    const rows = this.#db
      .prepare("SELECT * FROM plan_allowance WHERE id IN (SELECT MAX(id) FROM plan_allowance GROUP BY subscription_id)")
      .all() as Record<string, unknown>[];
    return Object.fromEntries(
      rows.map((row) => [
        String(row["subscription_id"]),
        {
          subscriptionId: String(row["subscription_id"]),
          at: String(row["at"]),
          source: row["source"] === "page" ? "page" : "program",
          windows: JSON.parse(String(row["windows"])) as AllowanceWindow[],
          extras: JSON.parse(String(row["extras"])) as AllowanceExtras,
          ok: Number(row["ok"]) === 1,
          code: (row["code"] as string | null) ?? null,
        } satisfies PlanAllowanceRow,
      ]),
    );
  }

  /** The newest reading of each plan from each source (program, page), good or not: a page's extras stand beside a program's windows. */
  latestPlanAllowancesBySource(): Record<string, PlanAllowanceRow[]> {
    const rows = this.#db
      .prepare("SELECT * FROM plan_allowance WHERE id IN (SELECT MAX(id) FROM plan_allowance GROUP BY subscription_id, source) ORDER BY id")
      .all() as Record<string, unknown>[];
    const out: Record<string, PlanAllowanceRow[]> = {};
    for (const row of rows) {
      (out[String(row["subscription_id"])] ??= []).push({
        subscriptionId: String(row["subscription_id"]),
        at: String(row["at"]),
        source: row["source"] === "page" ? "page" : "program",
        windows: JSON.parse(String(row["windows"])) as AllowanceWindow[],
        extras: JSON.parse(String(row["extras"])) as AllowanceExtras,
        ok: Number(row["ok"]) === 1,
        code: (row["code"] as string | null) ?? null,
      });
    }
    return out;
  }

  /* ---------- what the owner chose for a provider that gives no spend by key (card D3b) ---------- */

  setPaygChoice(provider: string, choice: "console" | "export", at: string): void {
    this.#db
      .prepare("INSERT INTO payg_choices (provider, choice, at) VALUES (?, ?, ?) ON CONFLICT(provider) DO UPDATE SET choice = excluded.choice, at = excluded.at")
      .run(provider, choice, at);
  }

  paygChoices(): Record<string, { choice: "console" | "export"; at: string }> {
    const rows = this.#db.prepare("SELECT * FROM payg_choices").all() as Record<string, unknown>[];
    return Object.fromEntries(rows.map((r) => [String(r["provider"]), { choice: r["choice"] === "export" ? "export" : "console", at: String(r["at"]) } as const]));
  }

  /**
   * Mark the readings of an account at one time and balance as ones a later reading corrected (card P1). They stay: `skipVoided`
   * leaves them out of the runway. How many were newly marked (0: none such, or already marked).
   */
  voidPaygReading(match: { accountId: string; at: string; balanceUsd: number }, why: string, markedAt: string): number {
    return Number(this.#db.prepare("INSERT OR IGNORE INTO payg_reading_voids (reading_id, at, why) SELECT id, ?, ? FROM payg_readings WHERE account_id = ? AND at = ? AND balance_usd = ?").run(markedAt, why, match.accountId, match.at, match.balanceUsd).changes);
  }

  /** Readings oldest first, of one account or all, from `since` (an ISO time) on; at most `limit`, the newest ones. `skipVoided` leaves out the ones marked void. */
  paygReadings(opts: { accountId?: string; since?: string; limit?: number; skipVoided?: boolean } = {}): PaygReadingRow[] {
    const where: string[] = [];
    if (opts.skipVoided) where.push("id NOT IN (SELECT reading_id FROM payg_reading_voids)");
    const args: (string | number)[] = [];
    if (opts.accountId !== undefined) {
      where.push("account_id = ?");
      args.push(opts.accountId);
    }
    if (opts.since !== undefined) {
      where.push("at >= ?");
      args.push(opts.since);
    }
    const rows = this.#db
      .prepare(`SELECT * FROM (SELECT * FROM payg_readings ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT ?) ORDER BY at, id`)
      .all(...args, opts.limit ?? 1000) as Record<string, unknown>[];
    return rows.map((row) => this.#readingRow(row));
  }

  /* ---------- the Payments chat (card C1) ---------- */

  #chatRow(row: Record<string, unknown>): PaymentsChatRow {
    return {
      id: Number(row["id"]),
      at: String(row["at"]),
      role: row["role"] === "user" || row["role"] === "assistant" ? row["role"] : "onebrowser",
      text: String(row["text"]),
      actions: typeof row["actions"] === "string" ? (JSON.parse(row["actions"]) as unknown[]) : null,
      itemId: (row["item_id"] as string | null) ?? null,
    };
  }

  /** Append a message and keep the last `keep`; the new row. */
  addPaymentsChat(msg: { at: Date; role: PaymentsChatRow["role"]; text: string; actions?: unknown[] | null; itemId?: string | null }, keep = 500): PaymentsChatRow {
    const result = this.#db
      .prepare("INSERT INTO payments_chat (at, role, text, actions, item_id) VALUES (?, ?, ?, ?, ?)")
      .run(msg.at.toISOString(), msg.role, msg.text, msg.actions && msg.actions.length ? JSON.stringify(msg.actions) : null, msg.itemId ?? null);
    const id = Number(result.lastInsertRowid);
    this.#db.prepare("DELETE FROM payments_chat WHERE id <= ?").run(id - keep);
    return this.#chatRow(this.#db.prepare("SELECT * FROM payments_chat WHERE id = ?").get(id) as Record<string, unknown>);
  }

  /** Messages oldest first by the time they were said (card PC1: a message taken from another holder stands where it was said, not where it was taken in); those after id `sinceId` (or from time `sinceAt`), at most `limit` of the newest. */
  paymentsChat(opts: { sinceId?: number; sinceAt?: string; limit?: number; all?: boolean } = {}): PaymentsChatRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    // Card PC1: what this node wrote before it began to carry the conversation (the cut) is kept and not listed; `all` lists it too.
    const cut = opts.all ? null : this.chatCut();
    const after = Math.max(opts.sinceId ?? 0, cut ?? 0);
    if (opts.sinceId !== undefined || cut !== null) {
      where.push("id > ?");
      args.push(after);
    }
    if (opts.sinceAt !== undefined) {
      where.push("at >= ?");
      args.push(opts.sinceAt);
    }
    const rows = this.#db
      .prepare(`SELECT * FROM (SELECT * FROM payments_chat ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT ?) ORDER BY at, id`)
      .all(...args, opts.limit ?? 500) as Record<string, unknown>[];
    return rows.map((row) => this.#chatRow(row));
  }

  /**
   * Card PC1 (contract multi-node §14.3a): a message another holder wrote, taken in. The same `at`, `role` and `text` is one message, so a hand-over and back adds nothing.
   * It gets a row number of this node's own (row numbers are never carried), so the page's `sinceId` polling shows it. False when it was already here.
   */
  takePaymentsChat(msg: { at: string; role: PaymentsChatRow["role"]; text: string; actions: unknown[] | null; itemId: string | null }): boolean {
    if (this.#db.prepare("SELECT 1 FROM payments_chat WHERE at = ? AND role = ? AND text = ?").get(msg.at, msg.role, msg.text)) return false;
    // Taking in removes nothing (§14.3a): the limit on the rows is applied where this node writes a message itself (`addPaymentsChat`).
    this.#db
      .prepare("INSERT INTO payments_chat (at, role, text, actions, item_id) VALUES (?, ?, ?, ?, ?)")
      .run(msg.at, msg.role, msg.text, msg.actions && msg.actions.length ? JSON.stringify(msg.actions) : null, msg.itemId);
    return true;
  }

  /** Card PC1: the highest row number of the conversation as it is listed (after the cut); 0 where there is none. */
  latestPaymentsChatId(): number {
    const row = this.#db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM payments_chat WHERE id > ?").get(this.chatCut() ?? 0) as { id: number };
    return row.id;
  }

  /** Card PC1: every notice that is carried (not set aside by the cut), open or settled, oldest first. */
  paymentsChatItems(): { itemId: string; text: string; firstAt: string; resolvedAt: string | null }[] {
    const rows = this.#db
      .prepare("SELECT item_id, text, first_at, resolved_at FROM payments_chat_items WHERE item_id NOT IN (SELECT item_id FROM payments_chat_cut_items) ORDER BY first_at, item_id")
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({ itemId: String(r["item_id"]), text: String(r["text"]), firstAt: String(r["first_at"]), resolvedAt: (r["resolved_at"] as string | null) ?? null }));
  }

  /**
   * Card PC1: a notice another holder knew of, taken in by the later of the two last events (its opening or its settling): an open one is not raised again, a settled one
   * does not come back, and one raised anew after a settling stands open. Equal times change nothing. True when the row changed.
   */
  takeChatItem(item: { itemId: string; text: string; firstAt: string; resolvedAt: string | null }): boolean {
    const row = this.#db.prepare("SELECT first_at, resolved_at FROM payments_chat_items WHERE item_id = ?").get(item.itemId) as { first_at: string; resolved_at: string | null } | undefined;
    // A notice this node set aside is as good as not known: the state's word stands.
    const aside = !!this.#db.prepare("SELECT 1 FROM payments_chat_cut_items WHERE item_id = ?").get(item.itemId);
    if (row && !aside && (item.resolvedAt ?? item.firstAt) <= (row.resolved_at ?? row.first_at)) return false;
    this.#db.prepare("DELETE FROM payments_chat_cut_items WHERE item_id = ?").run(item.itemId);
    this.#db
      .prepare("INSERT INTO payments_chat_items (item_id, text, first_at, resolved_at) VALUES (?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET text = excluded.text, first_at = excluded.first_at, resolved_at = excluded.resolved_at")
      .run(item.itemId, item.text, item.firstAt, item.resolvedAt);
    return true;
  }

  /** Card PC1: the row number the carried conversation begins after, or null where no cut was made (this node's own rows are the record). */
  chatCut(): number | null {
    const row = this.#db.prepare("SELECT cut_id FROM payments_chat_cut WHERE id = 1").get() as { cut_id: number } | undefined;
    return row ? row.cut_id : null;
  }

  /** Card PC1: cut now, once: the messages and the notices this node has are its own, set aside (kept, listed to the page, never written to the state nor taken for told). */
  cutChat(at: Date): void {
    if (this.chatCut() !== null) return;
    const newest = this.#db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM payments_chat").get() as { id: number };
    this.#db.prepare("INSERT INTO payments_chat_cut (id, cut_id, at) VALUES (1, ?, ?)").run(newest.id, at.toISOString());
    this.#db.exec("INSERT OR IGNORE INTO payments_chat_cut_items (item_id) SELECT item_id FROM payments_chat_items");
  }

  /** The items onebrowser has told of and not yet told resolved: id to its text. Notices set aside by the cut are not told of. */
  openChatItems(): Map<string, string> {
    const rows = this.#db.prepare("SELECT item_id, text FROM payments_chat_items WHERE resolved_at IS NULL AND item_id NOT IN (SELECT item_id FROM payments_chat_cut_items)").all() as { item_id: string; text: string }[];
    return new Map(rows.map((r) => [r.item_id, r.text]));
  }

  /** Card PC2: the open notices with the time of the opening that is open now (`first_at`): a notice raised again after it was settled is another opening. */
  chatItemOpenings(): Map<string, string> {
    const rows = this.#db.prepare("SELECT item_id, first_at FROM payments_chat_items WHERE resolved_at IS NULL AND item_id NOT IN (SELECT item_id FROM payments_chat_cut_items)").all() as { item_id: string; first_at: string }[];
    return new Map(rows.map((r) => [r.item_id, r.first_at]));
  }

  /** An item told of (again, if it was resolved before). Told by this node as the holder: it is carried, whatever the cut set aside. */
  openChatItem(itemId: string, text: string, at: Date): void {
    this.#db.prepare("DELETE FROM payments_chat_cut_items WHERE item_id = ?").run(itemId);
    this.#db
      .prepare("INSERT INTO payments_chat_items (item_id, text, first_at, resolved_at) VALUES (?, ?, ?, NULL) ON CONFLICT(item_id) DO UPDATE SET text = excluded.text, first_at = excluded.first_at, resolved_at = NULL")
      .run(itemId, text, at.toISOString());
  }

  resolveChatItem(itemId: string, at: Date): void {
    this.#db.prepare("UPDATE payments_chat_items SET resolved_at = ? WHERE item_id = ?").run(at.toISOString(), itemId);
  }

  /** The state a surface's last answers left; absent until it has answered once. */
  programSurface(surface: string): ProgramSurfaceState | null {
    const row = this.#db.prepare("SELECT surface, allowance_out, allowance_until, allowance_at, signed_out, updated_at FROM program_surfaces WHERE surface = ?").get(surface) as Record<string, unknown> | undefined;
    if (!row) return null;
    const out = Number(row["allowance_out"]) === 1;
    return { surface, allowanceOut: out, allowanceUntil: (row["allowance_until"] as string | null) ?? null, allowanceAt: out ? ((row["allowance_at"] as string | null) ?? String(row["updated_at"])) : null, signedOut: Number(row["signed_out"]) === 1, updatedAt: String(row["updated_at"]) };
  }

  /** Set a surface's state (its last answer's), whole. */
  setProgramSurface(state: Omit<ProgramSurfaceState, "updatedAt">, at = new Date()): void {
    this.#db
      .prepare(
        "INSERT INTO program_surfaces (surface, allowance_out, allowance_until, allowance_at, signed_out, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(surface) DO UPDATE SET allowance_out = excluded.allowance_out, allowance_until = excluded.allowance_until, allowance_at = excluded.allowance_at, signed_out = excluded.signed_out, updated_at = excluded.updated_at",
      )
      .run(state.surface, state.allowanceOut ? 1 : 0, state.allowanceUntil, state.allowanceOut ? (state.allowanceAt ?? at.toISOString()) : null, state.signedOut ? 1 : 0, at.toISOString());
  }

  /**
   * Turns a daemon left `running` (it stopped mid-turn) marked failed, at boot; how many. Nothing is running after a
   * restart: the turn's CLI went with the daemon.
   */
  failRunningSeatTurns(at = new Date()): number {
    return Number(
      this.#db.prepare("UPDATE seat_turns SET outcome = 'failed', error = 'the daemon stopped during the turn', finished_at = ? WHERE outcome = 'running'").run(at.toISOString()).changes,
    );
  }

  /* ---------- feeds (M23) ---------- */

  #feeds: FeedDeps | undefined;

  /**
   * M23's read path, built here because this is where `#db` lives.
   *
   * **Narrow on purpose, and not a `db` getter.** A raw handle would invite
   * every future route to go round the store, and the store is where the
   * connection's pragmas are set — `journal_mode = WAL` and `foreign_keys = ON`
   * at construction. A second connection opened elsewhere would have to
   * replicate both or silently diverge from the one that ran the migrations,
   * which is two mechanisms serving one concept. One connection, one owner,
   * and the handle never leaves.
   *
   * Memoised so the image cache is one per daemon rather than one per caller:
   * the cache is the only state here, and two of them would each hold a copy
   * of the same pictures on a machine that swaps.
   *
   * @param imageQueryFor the per-feed resize parameter, from config. Only The
   *   Verge has one, and it is a transformation the daemon performs rather than
   *   anything the feed said.
   */
  feeds(imageQueryFor?: (feedUrl: string) => string | undefined): FeedDeps {
    if (this.#feeds === undefined) {
      const db = this.#db;
      const cache = new ImageCache();
      this.#feeds = {
        stream: (args) => forClient(db, args),
        image: (token) => imageForToken(db, token, { cache, imageQueryFor }),
      };
    }
    return this.#feeds;
  }

  #feedScheduler: FeedScheduler | undefined;

  /**
   * M23's poller on a timer, built here for the same reason `feeds()` is.
   *
   * A second narrow method rather than a handle, and memoised for a sharper
   * reason than the cache: **two schedulers would be two timers polling the
   * same feeds**, each seeing the other's `next_at` and neither wrong about
   * it — a publisher would simply be asked twice as often as configured, and
   * nothing in the system would report a fault.
   */
  feedScheduler(config: () => ResolvedConfig, blocked?: () => string | null): FeedScheduler {
    this.#feedScheduler ??= new FeedScheduler({ db: this.#db, config, ...(blocked ? { blocked } : {}) });
    return this.#feedScheduler;
  }

  /**
   * Card J1d: every feed's polling state (its control state, never its items): where it was last polled, what the server said, the validators, when it
   * is next due. For the job state's export.
   */
  feedPollRows(): FeedPollRow[] {
    return this.#db
      .prepare("SELECT feed_url, last_at, last_status, etag, last_modified, last_built, body_sha256, next_at, consecutive_failures FROM feed_poll_state")
      .all() as unknown as FeedPollRow[];
  }

  /** Card J1d: a feed's polling state from a later poll elsewhere, for a feed this node already has a row for; whether a row was changed. */
  applyFeedPollRow(url: string, row: Omit<FeedPollRow, "feed_url">): boolean {
    const result = this.#db
      .prepare(
        "UPDATE feed_poll_state SET last_at = ?, last_status = ?, etag = ?, last_modified = ?, last_built = ?, body_sha256 = ?, next_at = ?, consecutive_failures = ? " +
          "WHERE feed_url = ? AND (last_at IS NULL OR last_at < ?)",
      )
      .run(row.last_at, row.last_status, row.etag, row.last_modified, row.last_built, row.body_sha256, row.next_at, row.consecutive_failures, url, row.last_at ?? "");
    return Number(result.changes) > 0;
  }
}

/** One row of `feed_poll_state` without its profile: a feed's polling state (card J1d). */
export interface FeedPollRow {
  feed_url: string;
  last_at: string | null;
  last_status: number | null;
  etag: string | null;
  last_modified: string | null;
  last_built: string | null;
  body_sha256: string | null;
  next_at: string | null;
  consecutive_failures: number;
}

interface SeatCatalogRow {
  site: SeatSite;
  read_at: string;
  catalog: string;
  dropped: string;
  check: string | null;
  refused: string | null;
  taken: string | null;
}

/** Card CT1: the note counts only beside the catalog it came with: a build before 091 that reads the site itself writes the catalog and leaves the note. */
function takenOf(row: SeatCatalogRow): { taken?: TakenSeatCatalog } {
  if (row.taken === null) return {};
  const taken = JSON.parse(row.taken) as TakenSeatCatalog;
  return (JSON.parse(row.catalog) as SeatCatalog).readAt === taken.readAt ? { taken } : {};
}

function seatCatalogOf(row: SeatCatalogRow): StoredSeatCatalog {
  return {
    site: row.site,
    readAt: row.read_at,
    catalog: JSON.parse(row.catalog) as SeatCatalog,
    dropped: JSON.parse(row.dropped) as Dropped,
    check: row.check === null ? null : (JSON.parse(row.check) as SeatCheck),
    refused: row.refused === null ? null : (JSON.parse(row.refused) as RefusedSeatReading),
    ...takenOf(row),
  };
}

interface SeatTurnDbRow {
  group_id?: string | null;
  passed_over?: string | null;
  id: number;
  request_id: string | null;
  started_at: string;
  finished_at: string | null;
  site: SeatSite;
  mode: string;
  by: string | null;
  input_chars: number;
  input_fnv: number;
  method: "paste" | "type" | null;
  pieces: number | null;
  gate: "passed" | "failed" | null;
  raw_differs: number | null;
  reply_chars: number | null;
  reply_fnv: number | null;
  timings: string | null;
  steps: number | null;
  tokens: string | null;
  outcome: "running" | "ok" | "failed";
  error: string | null;
  restored: number | null;
}

function seatTurnOf(row: SeatTurnDbRow): SeatTurnRow {
  const parsed = <T>(value: string | null) => (value === null ? null : (JSON.parse(value) as T));
  return {
    id: row.id,
    requestId: row.request_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    site: row.site,
    mode: row.mode,
    by: parsed<Record<string, unknown>>(row.by),
    inputChars: row.input_chars,
    inputFnv: row.input_fnv,
    method: row.method,
    pieces: row.pieces,
    gate: row.gate,
    rawDiffers: row.raw_differs === null ? null : row.raw_differs === 1,
    replyChars: row.reply_chars,
    replyFnv: row.reply_fnv,
    timings: parsed<Record<string, number>>(row.timings),
    steps: row.steps,
    tokens: parsed<Record<string, number>>(row.tokens),
    outcome: row.outcome,
    error: row.error,
    restored: row.restored === null ? null : row.restored === 1,
    groupId: row.group_id ?? null,
    passedOver: parsed<{ site: string; reason: string }[]>(row.passed_over ?? null),
  };
}

/** Card H8: a row of program_battery_runs. */
export interface BatteryRunRow {
  id: number;
  surface: string;
  model: string;
  battery: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  why: string | null;
  input: number;
  output: number;
  cacheRead: number | null;
  /** Card BT1: when the rates cache the run was costed from was read; a run from before that was kept counts as read when it began. */
  ratesReadAt: string | null;
  right: number | null;
  of: number | null;
  figures: unknown | null;
  /** Card BT1: taken from the other machine: {by, at}; null where measured here. */
  taken: { by: string; at: string } | null;
}

function batteryRunRow(row: Record<string, unknown>): BatteryRunRow {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return { id: Number(row["id"]), surface: String(row["surface"]), model: String(row["model"]), battery: String(row["battery"]), startedAt: String(row["started_at"]), finishedAt: row["finished_at"] === null ? null : String(row["finished_at"]), status: String(row["status"]), why: row["why"] === null ? null : String(row["why"]), input: Number(row["input_rate"]), output: Number(row["output_rate"]), cacheRead: num(row["cache_rate"]), ratesReadAt: row["rates_read_at"] == null ? String(row["started_at"]) : String(row["rates_read_at"]), right: num(row["right_n"]), of: num(row["of_n"]), figures: row["figures"] === null ? null : JSON.parse(String(row["figures"])), taken: row["taken"] == null ? null : JSON.parse(String(row["taken"])) };
}
