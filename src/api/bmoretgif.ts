/**
 * bmoreTGIF's routes, M40 (23 October 2026).
 *
 *   GET  /api/bmoretgif[?friday=] the weekend, the runner's state, the latest
 *                                 run and that weekend's issue.json, if any,
 *                                 and whether the asker is the owner; with
 *                                 a Friday, that weekend's
 *   GET  /api/bmoretgif/images/<friday>/<id>.jpg
 *                                 one of that weekend's issue pictures: the
 *                                 card's own, as its edits leave it
 *   GET  /api/bmoretgif/images/<friday>/candidates/<key>-<hex>.jpg
 *                                 a card's candidate picture (the owner's)
 *   GET  /api/bmoretgif/edits/trend
 *                                 corrections per Friday and kind
 *   GET  /api/bmoretgif/<friday>/drafts
 *   GET  /api/bmoretgif/<friday>/drafts/<run id>
 *   GET  /api/bmoretgif/images/<friday>/drafts/<run id>/<id>.jpg
 *   POST /api/bmoretgif/<friday>/preview
 *   GET  /api/bmoretgif/<friday>/preview
 *   GET  /api/bmoretgif/<friday>/preview/pages/<k>.jpg
 *                                 Publish's preview: the issue made in a private
 *                                 Drive folder, its PDF's pages; the newest, and
 *                                 whether it is of the issue as it is now
 *   GET  /api/bmoretgif/publishes[?friday=]
 *                                 the publish history
 *   POST /api/bmoretgif/<friday>/finish-pictures   {draft?}
 *                                 the image stage of an issue or draft made
 *                                 with pictures later, held as a run
 *   POST /api/bmoretgif/<friday>/drafts/<run id>/promote
 *                                 a weekend's drafts (a run over some sources),
 *                                 one draft's issue, its pictures, and making
 *                                 it the issue
 *   POST /api/bmoretgif/assemble  {friday?, sources?, fresh?, pictures?, kept?}:
 *                                 assemble a weekend now (by default the
 *                                 nearest upcoming one, every source)
 *   POST /api/bmoretgif/publish   that weekend's Google Doc and PDF in the
 *                                 owner's Drive: its current preview, byte
 *                                 for byte, or one made first
 *   POST /api/bmoretgif/newsletters
 *                                 read one newsletter source's allowlisted
 *                                 mail: counts, dates and sizes, never the mail
 *   POST /api/bmoretgif/archive/seed
 *                                 seed the registry from the owner's
 *                                 archive, `<dir>/archive/<YYYYMMDD>.txt`, once
 *                                 per issue (M40 v2); never on start
 *   POST /api/bmoretgif/standing-seed   {pdf, write}
 *                                 the standing section seeded from a past
 *                                 issue's PDF in `<dir>/archive/` (plan 4cb5e7e):
 *                                 counts, written only with write; never while a
 *                                 make runs
 *   GET  /api/bmoretgif/archive   the public site's index.json (plan 359c0b6)
 *   GET  /api/bmoretgif/archive/<path>
 *                                 its other files: feed.xml, thumbs/, pages/
 *   POST /api/bmoretgif/archive/backfill
 *                                 its thumbnails drawn from the public folder's
 *                                 PDFs, once; then the index and feed
 * *   POST /api/bmoretgif/<friday>/cards/<key>/edits   {kind, control?, prompt?, remember?}
 *                                 one edit of one card, kept, and issue.json
 *                                 rewritten with it; the card as now applied
 *   GET  /api/bmoretgif/<friday>/edits
 *                                 the owner's live edits of that weekend's
 *                                 cards, oldest first (the editable stage,
 *                                 plans 9e332f5 and 81890c9)
 *   POST /api/bmoretgif/<friday>/edits/<id>/retire
 *                                 the undo: the card as collation made it,
 *                                 the rest of the edits replayed
 *   GET  /api/bmoretgif/preferences
 *   POST /api/bmoretgif/preferences/<id>/retire
 *                                 the standing rules the edits taught; retire one
 *   GET  /api/bmoretgif/notes[?stage=]
 *   POST /api/bmoretgif/notes/<id>/reword   {text}
 *   POST /api/bmoretgif/notes/<id>/retire
 *   POST /api/bmoretgif/notes/distil
 *                                 the edits distilled into each stage's notes
 *                                 now; also after every successful publish
 *                                 each stage's guidance in words; rewording
 *                                 retires the note and answers the new one
 *   POST /api/bmoretgif/bakes   {stage, provider, model, hashes?, limit?}
 *   GET  /api/bmoretgif/bakes[/<id>]
 *                                 a bake (plan cd0de70): one stage's kept calls
 *                                 asked again on a named model, each answer
 *                                 beside the kept one, nothing promoted; one at
 *                                 a time, kept in memory until the daemon stops
 *
 * All sit behind the auth hook. The POSTs are the owner's: the token, or the
 * owner's own tailnet identity; a tailnet reader is refused it as every
 * other write. The issue and its pictures are reader routes too
 * (src/api/identity.ts), because the issue's page is served to readers; the
 * editable stage's GETs are the owner's only. A body is JSON only: a form
 * post is refused 415, not parsed.
 */
import { inOrder } from "./front-page.ts";
import { checkSourcesSave, enabledSources, listedSources, starredSources } from "../bmoretgif/source-settings.ts";
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Registry } from "../registry/index.ts";
import { runOptionsFrom, startedByFrom, weekendOf, type BmoretgifRunner, type BmoretgifSchedule } from "../bmoretgif/runner.ts";
import { GoogleError, withoutLocalPaths, type IssueFile, type Newsletter, type Published } from "../bmoretgif/google.ts";
import { isCurrent, latestPreview, previewPagePath, type PreviewMeta } from "../bmoretgif/preview.ts";
import { readArchive } from "../bmoretgif/archive.ts";
import { siteFilePath, webReady, type Site } from "../bmoretgif/site.ts";
import { BMORETGIF_CARD_KEY, BMORETGIF_EDIT_KINDS, BMORETGIF_EDIT_NEEDS_HAPPENING, BMORETGIF_NOTE_STAGES, BMORETGIF_PREFERENCE_KEYS, BMORETGIF_PREFERENCE_RULES, type BmoretgifEditKind, type BmoretgifNoteStage, type BmoretgifPreference } from "../store/index.ts";
import type { BmoretgifFiles, RegistryInput } from "../bmoretgif/files.ts";
import { applyCardEdit, editAfter, materialHash, rewriteIssue, type CardFields } from "../bmoretgif/edits.ts";
import { draftDir, draftFiles, promoteMake, PromoteError } from "../bmoretgif/assemble.ts";
import { applyCardPrompt, type CardPromptDeps } from "../bmoretgif/prompt-edit.ts";
import { finishPictures, registryIdsOnto, type CollateDeps } from "../bmoretgif/collate.ts";
import { chromePoster } from "../bmoretgif/poster.ts";
import { preferenceValueError } from "../bmoretgif/preferences.ts";
import { notesFor, type DistilOutcome } from "../bmoretgif/guidance.ts";
import { bakeSlug, IMAGE_BAKE_MODELS, type BakeOutcome, type BakeStage } from "../bmoretgif/bake.ts";
import type { StageEndpoint } from "../bmoretgif/assemble.ts";
import type { Issue, IssueExcluded, IssueHappening } from "../bmoretgif/issue.ts";
import { withCoords, withStarts } from "../bmoretgif/fill.ts";
import type { SeedCounts } from "../bmoretgif/record.ts";

export interface BmoretgifRouteDeps {
  registry: Registry;
  runner: BmoretgifRunner;
  schedule: () => BmoretgifSchedule | null;
  /** `<data>/bmoretgif`: one directory per Friday, `issue.json` in it. */
  dir: string;
  /**
   * Publish a weekend's issue to the owner's Drive, through its current
   * preview (plan 316f530); absent, publishing answers 503. The preview's
   * number and the issue's hash, when it went through one, for the history.
   */
  publish?: (friday: string) => Promise<Published & { issueHash?: string; previewN?: number }>;
  /** Make a preview of a weekend's issue (preview.ts makePreview); absent, previewing answers 503. */
  makePreview?: (friday: string) => Promise<{ meta: PreviewMeta; cleaned: number; orphans?: number }>;
  /**
   * Publish to the web (plan 5c7455f): the issue's own page's files written, then the site built and deployed
   * (site.ts web, web.ts deployWeb); `origin` the public site's. Absent, the route answers 503.
   */
  web?: {
    publish: (friday: string) => Promise<{ version: string | null; pages: number; cards: number; cardPages: number; standing: number }>;
    origin: () => string;
  };
  /** Card J1a: why this node does not run bmoretgif now (another node holds `job-bmoretgif`), or null; absent, never blocked. A make is refused while it is a sentence. */
  jobBlocked?: () => string | null;
  /** Read a newsletter source's allowlisted mail; absent, the route answers 503. */
  newsletters?: (source: string, days: number) => Promise<Newsletter[]>;
  /** The weekend's files, for the editable stage's issue rewrite; absent, an edit answers 503. */
  files?: BmoretgifFiles;
  /** A pass of the mirror now, as after an assembly (a promoted draft is the issue); absent, the next pass carries it. */
  mirror?: (why: string) => void;
  /** A prompt edit's models and re-encoder, as an assembly has them (assemble.ts cardPromptDeps); absent, a prompt edit answers 503. */
  promptDeps?: (friday: string) => { deps: CardPromptDeps; check?: CollateDeps["check"]; close: () => Promise<void> };
  /** Worker two's distilNotes on the daemon's models; absent, distilling answers 503 and a publish skips it. */
  distil?: () => Promise<DistilOutcome>;
  /** After an edit, its undo or finished pictures are written: the mirror's debounced pass (plan 7e02b60), for why. */
  edited?: (why?: string) => void;
  /**
   * The block's sources as the run panel lists them (plan 289b728), in the config's order; absent, none are listed.
   * GET lists them in the curator order (plan 70d0de9), each with its read address, `home` and `kind` (the Make tab's line).
   */
  sources?: () => readonly { id: string; label: string; url?: string; home?: string | undefined; kind?: string }[];
  /** Is the asker the owner (the token, or their own identity)? Absent, nobody is. */
  isOperator?: (request: FastifyRequest) => Promise<boolean>;
  /**
   * A bake (plan cd0de70, bake.ts): where the config would have it ask `model`, null when it names no such endpoint,
   * and the bake itself. Absent, a bake answers 503.
   */
  /** The public site's data (plan 359c0b6, site.ts); absent, its routes answer 503 and a publish leaves it. */
  site?: Site;
  /**
   * Worker two's seedStandingRecord (record.ts, plan 4cb5e7e): the record's standing rows read from an issue's PDF,
   * titled, checked and placed, and written only with `write`; its counts. Absent, the seed answers 503.
   */
  seedStanding?: (pdf: string, options: { write: boolean }) => Promise<SeedCounts>;
  bake?: {
    endpoint: (stage: BakeStage, provider: StageEndpoint["provider"], model: string) => StageEndpoint | null;
    run: (options: { stage: BakeStage; endpoint: StageEndpoint; hashes?: string[]; limit?: number }, progress: (done: number, total: number) => void) => Promise<BakeOutcome>;
  };
}

/** A bake as its route tells it. */
type BakeState = { id: number; stage: BakeStage; provider: StageEndpoint["provider"]; model: string; slug: string; state: "running" | "done" | "failed"; started: string; finished: string | null; done: number; total: number | null; outcome: BakeOutcome | null; error: string | null };

/** The body of a bake, checked: a stage, a provider and a model, and at most which kept calls and how many. */
export function bakeOptionsFrom(body: unknown): { stage: BakeStage; provider: StageEndpoint["provider"]; model: string; hashes?: string[]; limit?: number } | { message: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.stage !== "ask" && b.stage !== "check" && b.stage !== "image") return { message: "stage must be ask, check or image" };
  if (b.provider !== "gemini" && b.provider !== "openai-compatible") return { message: "provider must be gemini or openai-compatible" };
  if (typeof b.model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(b.model)) return { message: "model must be a model's name, such as openai/gpt-6-luna" };
  // Pictures (plan 8413cf9): on Gemini's image models only, one of those the bake knows.
  if (b.stage === "image" && b.provider !== "gemini") return { message: "an image bake is on gemini" };
  if (b.stage === "image" && !(IMAGE_BAKE_MODELS as readonly string[]).includes(b.model)) return { message: `an image bake's model is one of ${IMAGE_BAKE_MODELS.join(", ")}` };
  if (b.hashes !== undefined && (!Array.isArray(b.hashes) || b.hashes.length === 0 || b.hashes.length > 10_000 || !b.hashes.every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h)))) {
    return { message: "hashes must be a list of kept calls' hashes, 64 hex characters each" };
  }
  if (b.limit !== undefined && (!Number.isInteger(b.limit) || (b.limit as number) < 1 || (b.limit as number) > 10_000)) return { message: "limit must be a whole number from 1 to 10000" };
  return { stage: b.stage, provider: b.provider, model: b.model, ...(b.hashes ? { hashes: b.hashes as string[] } : {}), ...(b.limit !== undefined ? { limit: b.limit as number } : {}) };
}

const IMAGE_ID = /^[a-z0-9][a-z0-9-]*$/;

/** Where a weekend's printed pictures may be: collated, chosen among the candidates, or made by a prompt edit. */
const PICTURE_FOLDERS = ["images", "candidates", "edited"] as const;

/** `path` (absolute, or within the weekend's folder) if it really is in one of `folders` of that weekend; else null. */
function weekendFile(dir: string, friday: string, path: string, folders: readonly string[]): string | null {
  try {
    const weekend = join(dir, friday);
    const file = realpathSync(isAbsolute(path) ? path : join(weekend, path));
    return folders.some((folder) => {
      try {
        return file.startsWith(realpathSync(join(weekend, folder)) + sep);
      } catch {
        return false;
      }
    })
      ? file
      : null;
  } catch {
    return null;
  }
}

/**
 * The file an issue picture is, or null: the card's own `image.path` from
 * issue.json (plan 2877d1e: after an image or prompt edit it is a candidate
 * or an edited picture, not `images/<id>.jpg`), and only if it really is in
 * that weekend's images/, candidates/ or edited/ (a link pointing out is
 * refused). A card the issue does not hold, or one without an `image` field,
 * falls back to `images/<id>.jpg`.
 */
export function issueImagePath(dir: string, friday: string, id: string): string | null {
  if (!FRIDAY.test(friday) || !IMAGE_ID.test(id)) return null;
  const issue = readIssue(dir, friday) as { happenings?: { id?: string; image?: { path?: unknown } | null }[] } | null;
  const card = issue?.happenings?.find((h) => h.id === id);
  // A card with no picture has none to serve; one with no `image` at all is an older issue's, by id as before.
  if (card && card.image !== undefined) return typeof card.image?.path === "string" ? weekendFile(dir, friday, card.image.path, issuePictureFolders(dir, friday)) : null;
  return weekendFile(dir, friday, join("images", `${id}.jpg`), ["images"]);
}

/** A PDF the archive holds, by its name there or a path that really is in it (realpath, so a link out is refused); else null. */
export function archivePdf(dir: string, asked: string): string | null {
  const archive = join(dir, "archive");
  let root: string;
  let path: string;
  try {
    root = realpathSync(archive);
    path = realpathSync(isAbsolute(asked) ? asked : join(archive, asked));
  } catch {
    return null;
  }
  if (!path.startsWith(root + sep) || !/\.pdf$/i.test(path)) return null;
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

/**
 * The standing seed's kept titles (record.ts SeedDeps.titles): by record page, in `file` (mode 600), so a second run
 * does not ask the image model again. None kept, or a file it cannot read, is an empty map.
 */
export function keptTitles(file: string): { read: () => Map<number, string | null>; write: (titles: Map<number, string | null>) => void } {
  return {
    read: () => {
      try {
        const kept = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
        return new Map(Object.entries(kept).flatMap(([page, title]) => (/^\d+$/.test(page) && (typeof title === "string" || title === null) ? [[Number(page), title] as const] : [])));
      } catch {
        return new Map();
      }
    },
    write: (titles) => {
      mkdirSync(dirname(file), { recursive: true });
      const next = `${file}.${process.pid}.tmp`;
      writeFileSync(next, JSON.stringify(Object.fromEntries([...titles].sort(([a], [b]) => a - b)), null, 1) + "\n", { mode: 0o600 });
      renameSync(next, file);
    },
  };
}

/** Counts as words, the non-zero ones: "4 images, 2 drawings". */
function summariseCounts(counts: Record<string, unknown>): string {
  const parts = Object.entries(counts)
    .filter(([, n]) => typeof n === "number" && n > 0)
    .map(([name, n]) => `${n} ${name}`);
  return parts.length > 0 ? parts.join(", ") : "nothing changed";
}

/** A draft's issue, `<friday>/drafts/<run id>/issue.json`, parsed, or null. */
export function readDraftIssue(dir: string, friday: string, runId: number): unknown | null {
  if (!FRIDAY.test(friday) || !Number.isInteger(runId) || runId < 1) return null;
  try {
    return JSON.parse(readFileSync(join(draftDir(dir, friday, runId), "issue.json"), "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** A draft card's picture: its image.path, only if it really is in that draft's images/, candidates/ or edited/. */
export function draftImagePath(dir: string, friday: string, runId: number, id: string): string | null {
  const issue = readDraftIssue(dir, friday, runId) as { happenings?: { id?: string; image?: { path?: unknown } | null }[] } | null;
  const path = issue?.happenings?.find((h) => h.id === id)?.image?.path;
  if (typeof path !== "string") return null;
  const draft = join("drafts", String(runId));
  return weekendFile(dir, friday, path, PICTURE_FOLDERS.map((folder) => join(draft, folder)));
}

/**
 * Where the issue's pictures may be: the weekend's own folders, and each
 * draft's (a promoted draft's pictures stay where its run wrote them, plan
 * d4ec37c).
 */
function issuePictureFolders(dir: string, friday: string, folders: readonly string[] = PICTURE_FOLDERS): string[] {
  let drafts: string[] = [];
  try {
    drafts = readdirSync(join(dir, friday, "drafts")).filter((name) => /^[1-9]\d*$/.test(name));
  } catch {
    // No drafts.
  }
  return [...folders, ...drafts.flatMap((id) => folders.map((folder) => join("drafts", id, folder)))];
}

/** A candidate picture's file name, as collation names it: the card's key and 12 hex of its bytes. */
const CANDIDATE_FILE = /^[a-z0-9][a-z0-9-]{0,63}-[0-9a-f]{12}\.jpg$/;

const FRIDAY = /^\d{4}-\d{2}-\d{2}$/;

/** A row's id from the path, or null when it is not one. */
function rowId(request: FastifyRequest): number | null {
  const raw = (request.params as { id?: string }).id ?? "";
  return /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : null;
}
/** A body's `by` (plan 3d9f028), when the body is an object; a POST may send none. */
const bodyBy = (request: FastifyRequest): unknown => (request.body && typeof request.body === "object" ? (request.body as { by?: unknown }).by : undefined);
const badId = (reply: FastifyReply) => reply.code(400).send({ error: "bad_request", message: "the id must be a row's number" });

/** The longest instruction a prompt edit takes. */
export const PROMPT_MAX_CHARS = 2_000;

/** The card a registry happening is, printed or left out. */
function cardOfHappening(issue: Issue, id: number): IssueHappening | IssueExcluded | null {
  return issue.happenings.find((h) => h.registryId === id) ?? issue.excluded?.find((x) => x.registryId === id) ?? null;
}

/**
 * The preference an edit asks to leave ("always", plan 7e02b60): null for
 * none, or why it cannot be. The key is the body's, or the card's own: its
 * happening, its sponsor's host (the primary link's), its venue; a curator
 * must be named, since a card has several.
 */
function rememberOf(value: unknown, card: IssueHappening | IssueExcluded): (Pick<BmoretgifPreference, "key_kind" | "key" | "rule"> & { value?: unknown }) | null | string {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return '"remember" must be an object';
  const asked = value as { key_kind?: unknown; key?: unknown; rule?: unknown; value?: unknown };
  if (!(BMORETGIF_PREFERENCE_KEYS as readonly unknown[]).includes(asked.key_kind)) return `"remember.key_kind" must be one of ${BMORETGIF_PREFERENCE_KEYS.join(", ")}`;
  if (!(BMORETGIF_PREFERENCE_RULES as readonly unknown[]).includes(asked.rule)) return `"remember.rule" must be one of ${BMORETGIF_PREFERENCE_RULES.join(", ")}`;
  const keyKind = asked.key_kind as BmoretgifPreference["key_kind"];
  let key: string | null = null;
  if (asked.key !== undefined) key = typeof asked.key === "string" && asked.key.trim() ? asked.key.trim() : null;
  else if (keyKind === "happening") key = card.registryId != null ? String(card.registryId) : null;
  else if (keyKind === "sponsor_host") {
    const url = "primaryUrl" in card ? card.primaryUrl : card.url;
    try {
      key = url ? new URL(url).hostname.replace(/^www\./, "") : null;
    } catch {
      key = null;
    }
  } else if (keyKind === "venue") {
    const happening = card as Partial<IssueHappening>;
    key = happening.place?.name ?? happening.venue ?? null;
  }
  if (!key) return `"remember.key" is needed: the card does not say its ${keyKind.replace("_", " ")}`;
  // A value collation cannot read is refused, not kept (plan 01a32f4).
  const invalid = preferenceValueError(asked.rule as BmoretgifPreference["rule"], asked.value);
  if (invalid) return invalid;
  return { key_kind: keyKind, key, rule: asked.rule as BmoretgifPreference["rule"], ...(asked.value !== undefined ? { value: asked.value } : {}) };
}

/** A JSON body: the daemon also parses forms (server.ts), which these routes do not take. */
const isJson = (request: FastifyRequest) => /^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "");
const notJson = (reply: FastifyReply) => reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });

/** A weekend's issue file, parsed, or null when there is none or it does not parse. */
export function readIssue(dir: string, friday: string): unknown | null {
  if (!FRIDAY.test(friday)) return null;
  try {
    return JSON.parse(readFileSync(join(dir, friday, "issue.json"), "utf8")) as unknown;
  } catch {
    return null;
  }
}

export { addressKey, withCoords, withStarts } from "../bmoretgif/fill.ts";

export function registerBmoretgifRoutes(
  app: {
    get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
    post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
    put: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
  },
  deps: BmoretgifRouteDeps,
): void {
  const missing = (reply: FastifyReply) =>
    reply.code(404).send({ error: "not_configured", message: "there is no bmoretgif block in the config" });

  app.get("/api/bmoretgif", async (request, reply) => {
    const schedule = deps.schedule();
    if (!schedule) return missing(reply);
    const weekend = deps.runner.weekend();
    // A weekend asked for (the header's picker, plan 40e2dc3): that Friday's latest run, issue and issue's run.
    const asked = (request.query as { friday?: unknown }).friday;
    if (asked !== undefined && (typeof asked !== "string" || !FRIDAY.test(asked) || Number.isNaN(Date.parse(`${asked}T12:00:00Z`)))) {
      return reply.code(400).send({ error: "bad_request", message: '"friday" must be a date, YYYY-MM-DD' });
    }
    /**
     * Else the issue shown is the coming weekend's when it has one, else the
     * latest assembled: on a Monday the page still has last weekend's to show.
     */
    const thisWeekend = weekend ? deps.registry.store.latestBmoretgifRun(weekend.fri) : null;
    const latest = typeof asked === "string" ? deps.registry.store.latestBmoretgifRun(asked) : (thisWeekend ?? deps.registry.store.latestBmoretgifRun());
    const shownFriday = typeof asked === "string" ? asked : (latest?.friday ?? null);
    // The run issue.json came from: not the latest when a degraded run since was set aside (plan 87860cc).
    const ok = shownFriday ? deps.registry.store.latestOkBmoretgifRun(shownFriday) : null;
    // The run's whole counts too (plan 70d0de9): Review's "how this issue was made" is read off them.
    const issueRun = ok
      ? { id: ok.id, friday: ok.friday, finished: ok.finished, read: ok.counts?.read ?? null, sources: ok.counts?.sources ?? null, startedBy: ok.started_by, counts: ok.counts ?? null }
      : null;
    const operator = deps.isOperator ? await deps.isOperator(request) : false;
    // A reader is sent no local path (plan 22e71a2); the owner's page needs a candidate's, which the image control posts.
    const read = shownFriday ? (readIssue(deps.dir, shownFriday) as IssueFile | null) : null;
    const issue = read && shownFriday ? withCoords(withStarts(read, shownFriday), () => deps.registry.store.bmoretgifPlacesWithCoordinates()) : read;
    return reply.send({
      operator,
      enabled: schedule.enabled,
      hour: schedule.hour,
      timezone: schedule.timezone,
      weekend,
      status: deps.runner.status,
      latest,
      issue: issue && !operator ? withoutLocalPaths(issue) : issue,
      issueRun,
      // The run panel's list (plan 289b728), in the curator order (plan 70d0de9): each source's id, label, read address,
      // home and kind; its default tick and what it was last read as (29 October 2026).
      sources: listedSources(deps.sources?.() ?? [], deps.registry.store, deps.files ?? null),
    });
  });

  /** The block's sources in the curator order: the saved ids the block still has, then the rest in the config's. */
  function curatorOrdered() {
    return inOrder(deps.sources?.() ?? [], deps.registry.store.bmoretgifSourceOrder());
  }

  /**
   * The curator order (plan 70d0de9), the default ticks and the stars (29 October 2026):
   * `{ "order"?: [ids…], "enabled"?: [ids…], "starred"?: [ids…] }`, at least one. An order lists
   * sources each once, saved whole; a source left out keeps its place after the
   * named ones, in the config's order. `enabled` is the ticked set, every other
   * source saved off; a make that names no sources reads it. `starred` may be empty. Answers all three in
   * force. Behind the token, as every write is. A make already going keeps its own.
   */
  app.put("/api/bmoretgif/sources/order", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const known = (deps.sources?.() ?? []).map((source) => source.id);
    const checked = checkSourcesSave((request.body ?? {}) as { order?: unknown; enabled?: unknown; starred?: unknown }, known);
    if ("error" in checked) return reply.code(400).send({ error: "bad_request", message: checked.error });
    deps.registry.store.saveBmoretgifSources(checked, "page");
    // The twin's Make tab shows them from meta.
    deps.mirror?.("sources saved");
    const block = deps.sources?.() ?? [];
    return reply.send({ order: curatorOrdered().map((source) => source.id), enabled: enabledSources(block, deps.registry.store), starred: starredSources(block, deps.registry.store) });
  });

  app.get("/api/bmoretgif/images/:friday/:file", async (request, reply) => {
    const { friday, file } = request.params as { friday: string; file: string };
    const id = /^(.+)\.jpg$/.exec(file)?.[1] ?? "";
    const path = issueImagePath(deps.dir, friday, id);
    if (!path) return reply.code(404).send({ error: "no_such_image" });
    return reply.type("image/jpeg").header("cache-control", "private, max-age=300").send(readFileSync(path));
  });

  /** A card's candidate, for the page's "another picture" control: the owner's only (not a reader route). */
  app.get("/api/bmoretgif/images/:friday/candidates/:file", async (request, reply) => {
    const { friday, file } = request.params as { friday: string; file: string };
    // The weekend's own, else a draft's (a promoted draft's cards offer its candidates).
    const path =
      FRIDAY.test(friday) && CANDIDATE_FILE.test(file)
        ? issuePictureFolders(deps.dir, friday, ["candidates"]).reduce<string | null>((found, folder) => found ?? weekendFile(deps.dir, friday, join(folder, file), [folder]), null)
        : null;
    if (!path) return reply.code(404).send({ error: "no_such_image" });
    return reply.type("image/jpeg").header("cache-control", "private, max-age=300").send(readFileSync(path));
  });

  /**
   * A run (plan 289b728): {friday?, sources?, fresh?, pictures?}, every field
   * optional (no body is today's run: the coming weekend, every source,
   * pictures now). Some of the sources make a draft, never the issue.
   */
  app.post("/api/bmoretgif/assemble", async (request, reply) => {
    const schedule = deps.schedule();
    if (!schedule) return missing(reply);
    if (request.headers["content-type"] && !isJson(request)) return notJson(reply);
    // Card J1a: a node that does not hold `job-bmoretgif` runs no make, and says which node does.
    const held = deps.jobBlocked?.();
    if (held) return reply.code(409).send({ error: "held_elsewhere", message: `this node does not run bmoreTGIF: ${held}` });
    const coming = deps.runner.weekend()!;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const checked = runOptionsFrom(body, { coming, sources: deps.runner.sources() });
    if ("error" in checked) return reply.code(400).send({ error: "bad_request", message: checked.error });
    // Who asked (plan 3d9f028): the page's button says "operator:page"; a token call that says nothing is the manager's.
    const by = startedByFrom(body.by);
    if ("error" in by) return reply.code(400).send({ error: "bad_request", message: by.error });
    // A recording make (plan ae7e658): asked for here only, never by a twin request.
    if (body.kept !== undefined && body.kept !== "only") return reply.code(400).send({ error: "bad_request", message: '"kept" must be "only", or left out' });
    if (deps.runner.status.running) {
      return reply.code(409).send({
        error: "running",
        message: `an assembly of ${deps.runner.status.friday} is already running`,
        status: deps.runner.status,
      });
    }
    const resting = deps.runner.resting(checked.options.sources ?? null);
    if (resting) return reply.code(409).send({ error: "resting", message: resting });
    // A full make the day's read budget cannot carry is refused before it starts (plan 769d35a).
    const budget = deps.runner.budget(checked.options.sources ?? null);
    if (budget) return reply.code(409).send({ error: "budget", message: budget.message, freesAt: budget.freesAt });
    // Started and left to run: an assembly takes minutes, and the page polls GET. The run's row exists once run() begins.
    void deps.runner.run("assemble", { ...checked.options, startedBy: by.startedBy, ...(body.kept === "only" ? { kept: "only" as const } : {}) });
    const status = deps.runner.status;
    return reply.code(202).send({ started: true, weekend: weekendOf(checked.options.friday!), runId: status.runId ?? null, draft: deps.runner.isDraft(checked.options.sources ?? null) });
  });

  app.post("/api/bmoretgif/publish", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!deps.publish) return reply.code(503).send({ error: "no_google", message: "publishing is not wired in this daemon" });
    /**
     * The weekend named, or the latest assembled one. Only an assembled issue
     * is published: a run that failed left no issue to read.
     */
    const asked = ((request.body ?? {}) as { friday?: unknown }).friday;
    if (asked !== undefined && (typeof asked !== "string" || !FRIDAY.test(asked))) {
      return reply.code(400).send({ error: "bad_request", message: '"friday" must be a date, YYYY-MM-DD' });
    }
    // The run issue.json is from: a degraded run since leaves it, and it stays the one to publish.
    const run = deps.registry.store.latestOkBmoretgifRun(asked as string | undefined);
    if (!run || !readIssue(deps.dir, run.friday)) {
      return reply.code(404).send({ error: "no_issue", message: "there is no assembled issue to publish" });
    }
    try {
      const published = await deps.publish(run.friday);
      deps.registry.store.setBmoretgifPublished(run.id, published.docUrl, published.pdfUrl);
      deps.registry.store.addBmoretgifPublish({ friday: run.friday, doc_url: published.docUrl, pdf_url: published.pdfUrl, issue_hash: published.issueHash ?? null, preview_n: published.previewN ?? null });
      // What this issue's edits taught, for the next one's prompts (plan 7e02b60); never holds the publish up.
      if (deps.distil) void distil("after a publish");
      // The public site's index, feed, thumbnail and pages (plan 359c0b6); never holds the publish up either.
      if (deps.site) void deps.site.published(run.friday);
      deps.registry.record({
        level: "info",
        type: "bmoretgif.published",
        msg:
          `${run.friday}: ${published.images} image(s), ${published.imageBytes} bytes` +
          (published.imagesDropped > 0 ? `, ${published.imagesDropped} dropped for size` : ""),
      });
      return reply.send({ friday: run.friday, docUrl: published.docUrl, pdfUrl: published.pdfUrl });
    } catch (error) {
      const message = (error as Error).message;
      deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${run.friday} (publish): ${message}` });
      const status = error instanceof GoogleError && error.kind === "not_configured" ? 503 : 502;
      return reply.code(status).send({ error: error instanceof GoogleError ? error.kind : "publish_failed", message });
    }
  });

  /**
   * One newsletter source's mail, read as capture will read it: the owner's
   * check that the account, gog and the allowlist work. It answers how many,
   * when and how large; the mail itself stays in the daemon.
   */
  app.post("/api/bmoretgif/newsletters", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!deps.newsletters) return reply.code(503).send({ error: "no_google", message: "the newsletters are not wired in this daemon" });
    const body = (request.body ?? {}) as { source?: unknown; days?: unknown };
    if (typeof body.source !== "string" || !body.source) return reply.code(400).send({ error: "bad_request", message: '"source" must be a newsletter source\'s id' });
    const days = body.days === undefined ? 7 : Number(body.days);
    if (!Number.isInteger(days) || days < 1 || days > 31) return reply.code(400).send({ error: "bad_request", message: '"days" must be 1 to 31' });
    try {
      const mail = await deps.newsletters(body.source, days);
      return reply.send({ source: body.source, days, messages: mail.map((m) => ({ date: m.date, htmlBytes: Buffer.byteLength(m.html) })) });
    } catch (error) {
      const message = (error as Error).message;
      const status = error instanceof GoogleError && error.kind === "not_configured" ? 503 : 502;
      return reply.code(status).send({ error: error instanceof GoogleError ? error.kind : "newsletters_failed", message });
    }
  });

  /* ---------- the editable stage, plans 9e332f5 and 81890c9 ---------- */

  /**
   * The edits distilled into notes (plan 7e02b60; worker two's distilNotes),
   * one at a time: a second ask while one runs joins it. Recorded either way.
   */
  let distilling: Promise<DistilOutcome> | null = null;
  const distil = (why: string): Promise<DistilOutcome> => {
    distilling ??= deps.distil!()
      .catch((error: Error): DistilOutcome => ({ replaced: {}, dropped: 0, failed: error.message }))
      .then((outcome) => {
        const stages = Object.entries(outcome.replaced).map(([stage, ids]) => `${stage} ${ids!.length}`);
        deps.registry.record(
          outcome.failed
            ? { level: "warn", type: "bmoretgif.failed", msg: `distilling notes (${why}): ${outcome.failed}` }
            : { level: "info", type: "bmoretgif.distilled", msg: `${stages.length > 0 ? stages.join(", ") : "no stage"} replaced, ${outcome.dropped} dropped (${why})` },
        );
        return outcome;
      })
      .finally(() => (distilling = null));
    return distilling;
  };

  const bakes: BakeState[] = [];
  app.post("/api/bmoretgif/bakes", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!deps.bake) return reply.code(503).send({ error: "no_bake", message: "baking is not wired in this daemon" });
    const asked = bakeOptionsFrom(request.body);
    if ("message" in asked) return reply.code(400).send({ error: "bad_request", message: asked.message });
    const running = bakes.find((b) => b.state === "running");
    if (running) return reply.code(409).send({ error: "bake_running", message: `bake ${running.id} (${running.stage} on ${running.model}) is running`, bake: running });
    const endpoint = deps.bake.endpoint(asked.stage, asked.provider, asked.model);
    if (!endpoint) return reply.code(409).send({ error: "no_endpoint", message: `the config names no ${asked.provider} endpoint to ask ${asked.model} on: bmoretgif.models needs one with its base_url and key` });
    const state: BakeState = { id: bakes.length + 1, stage: asked.stage, provider: asked.provider, model: asked.model, slug: bakeSlug(endpoint), state: "running", started: new Date().toISOString(), finished: null, done: 0, total: null, outcome: null, error: null };
    bakes.push(state);
    void deps.bake
      .run({ stage: asked.stage, endpoint, ...(asked.hashes ? { hashes: asked.hashes } : {}), ...(asked.limit !== undefined ? { limit: asked.limit } : {}) }, (done, total) => {
        state.done = done;
        state.total = total;
      })
      .then((outcome) => {
        Object.assign(state, { state: "done", finished: new Date().toISOString(), outcome });
        deps.registry.record({
          level: outcome.stopped || outcome.failed > 0 ? "warn" : "info",
          type: "bmoretgif.baked",
          msg: `bake ${state.id}: ${outcome.stage} on ${outcome.provider} ${outcome.model}: ${outcome.answered} answered, ${outcome.failed} failed, ${outcome.unreadable} unreadable of ${outcome.total}; ${outcome.schemaRetries} schema re-asks; ${outcome.promptTokens} in, ${outcome.outputTokens} out, ${outcome.thinkingTokens} thinking${outcome.stopped ? `; stopped: ${outcome.stopped}` : ""}`,
        });
      })
      .catch((error: Error) => {
        Object.assign(state, { state: "failed", finished: new Date().toISOString(), error: error.message });
        deps.registry.record({ level: "warn", type: "bmoretgif.baked", msg: `bake ${state.id}: ${state.stage} on ${state.provider} ${state.model} failed: ${error.message}` });
      });
    return reply.code(202).send({ bake: state });
  });

  app.get("/api/bmoretgif/bakes", async (_request, reply) => (deps.schedule() ? reply.send({ bakes }) : missing(reply)));

  app.get("/api/bmoretgif/bakes/:id", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const found = bakes.find((b) => String(b.id) === (request.params as { id: string }).id);
    return found ? reply.send({ bake: found }) : reply.code(404).send({ error: "no_bake", message: "there is no such bake" });
  });

  app.post("/api/bmoretgif/notes/distil", async (_request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!deps.distil) return reply.code(503).send({ error: "no_models", message: "distilling is not wired in this daemon" });
    const outcome = await distil("asked");
    if (outcome.failed) return reply.code(502).send({ error: "distil_failed", message: outcome.failed });
    return reply.send({ ...outcome, notes: deps.registry.store.bmoretgifNotes() });
  });

  /**
   * The issue an edit applies to: the latest ok run's (a degraded run since
   * leaves it), as collation kept it before the edits; never while that
   * Friday is being assembled, which rewrites it. A reply when it cannot be.
   */
  const editable = (reply: FastifyReply, friday: string): { issue: Issue; files: NonNullable<BmoretgifRouteDeps["files"]> } | FastifyReply => {
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    if (!deps.files) return reply.code(503).send({ error: "no_files", message: "editing is not wired in this daemon" });
    const issue = readIssue(deps.dir, friday) as Issue | null;
    if (!deps.registry.store.latestOkBmoretgifRun(friday) || !issue) return reply.code(404).send({ error: "no_issue", message: `there is no assembled issue of ${friday}` });
    if (!deps.files.readCollated(friday)) return reply.code(409).send({ error: "not_editable", message: `the issue of ${friday} was assembled before its cards could be edited` });
    if (deps.runner.status.running && deps.runner.status.friday === friday) {
      return reply.code(409).send({ error: "running", message: `${friday} is being assembled; edit it when that is done` });
    }
    return { issue, files: deps.files };
  };
  const findCard = (issue: Issue, key: string) => issue.happenings.find((h) => h.id === key) ?? issue.excluded?.find((x) => x.id === key) ?? null;

  /**
   * One edit of one card (plans 9e332f5, 81890c9, 7e02b60, f4b87b1, 046d789):
   * its fields made from the control (worker two's editAfter; a control that
   * is not one is 400), tried on the issue as it is (applyCardEdit, the
   * binding rules in it), kept, with the preference it asks to leave in the same
   * transaction, then issue.json rewritten from the collated issue and the
   * Friday's live edits. A write that fails takes the edit back. An include
   * the issue cannot print is kept and answered with its conflict (its card
   * may print another week); any other conflict is refused, 409, and nothing
   * kept.
   */
  app.post("/api/bmoretgif/:friday/cards/:key/edits", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!isJson(request)) return notJson(reply);
    const { friday, key } = request.params as { friday: string; key: string };
    const found = editable(reply, friday);
    if (!("issue" in found)) return found;
    if (!BMORETGIF_CARD_KEY.test(key)) return reply.code(400).send({ error: "bad_request", message: "the card key must be a card's id" });
    const body = (request.body ?? {}) as { kind?: unknown; control?: unknown; remember?: unknown };
    if (!(BMORETGIF_EDIT_KINDS as readonly unknown[]).includes(body.kind)) {
      return reply.code(400).send({ error: "bad_request", message: `"kind" must be one of ${BMORETGIF_EDIT_KINDS.join(", ")}` });
    }
    const kind = body.kind as BmoretgifEditKind;
    if (body.control !== undefined && (body.control === null || typeof body.control !== "object" || Array.isArray(body.control))) {
      return reply.code(400).send({ error: "bad_request", message: '"control" must be an object' });
    }
    const control = (body.control as Record<string, unknown> | undefined) ?? null;
    const card = findCard(found.issue, key);
    if (!card) return reply.code(404).send({ error: "no_card", message: `there is no card ${key} in the issue of ${friday}` });
    const happeningId = card.registryId ?? null;
    if (BMORETGIF_EDIT_NEEDS_HAPPENING.includes(kind) && happeningId === null) {
      return reply.code(409).send({ error: "no_registry", message: `a ${kind} edit needs the card's registry row, and this run recorded none` });
    }
    const remember = rememberOf(body.remember, card);
    if (typeof remember === "string") return reply.code(400).send({ error: "bad_request", message: remember });
    if (remember?.rule === "merge-with" && !deps.registry.store.bmoretgifHappening(remember.value as number)) {
      return reply.code(400).send({ error: "bad_request", message: `"remember.value" names no happening in the registry: ${String(remember.value)}` });
    }

    let after: Partial<CardFields>;
    let issue = found.issue;
    let prompted: { prompt: string; materialHash: string; notes: string[] } | null = null;
    if (kind === "prompt") {
      /**
       * The owner's words for this card (plan 5e5fd44): worker two's
       * applyCardPrompt, one checked model call on the card's own material,
       * made with no store transaction open. A refusal keeps nothing.
       */
      const prompt = (body as { prompt?: unknown }).prompt;
      if (typeof prompt !== "string" || !prompt.trim() || prompt.length > PROMPT_MAX_CHARS) {
        return reply.code(400).send({ error: "bad_request", message: `"prompt" must be the instruction, at most ${PROMPT_MAX_CHARS} characters` });
      }
      if (!("section" in card)) return reply.code(400).send({ error: "bad_request", message: "a left-out card has no card to prompt; include it first" });
      if (!deps.promptDeps) return reply.code(503).send({ error: "no_models", message: "prompt edits are not wired in this daemon" });
      const material = found.files.readMaterial(friday, key);
      if (!material) return reply.code(409).send({ error: "no_material", message: `the card ${key} has no material kept to prompt from` });
      const models = deps.promptDeps(friday);
      let result;
      try {
        // The description's standing notes, as collation's description call has them (plan d6a7a5f).
        result = await applyCardPrompt(card, material, prompt.trim(), { ...models.deps, guidance: notesFor(deps.registry.store.bmoretgifNotes(), "description") });
      } finally {
        await models.close().catch(() => undefined);
      }
      // The call takes seconds: the Friday may have begun assembling, or been edited, meanwhile.
      const again = editable(reply, friday);
      if (!("issue" in again)) return again;
      issue = again.issue;
      if (!result.after) return reply.code(409).send({ error: "conflict", message: result.conflict ?? "the instruction could not be followed", notes: result.notes });
      after = result.after;
      prompted = { prompt: prompt.trim(), materialHash: materialHash(material), notes: result.notes };
    } else {
      try {
        after = editAfter(card, kind, control);
      } catch (error) {
        return reply.code(400).send({ error: "bad_request", message: (error as Error).message });
      }
    }
    const tried = applyCardEdit(structuredClone(issue), { key, happeningId, kind, control, after, ...(prompted ? { materialHash: prompted.materialHash, currentHash: prompted.materialHash } : {}) });
    if (tried.unmatched) return reply.code(404).send({ error: "no_card", message: `there is no card ${key} in the issue of ${friday}` });
    if (tried.conflict && kind !== "include") return reply.code(409).send({ error: "conflict", message: tried.conflict, ...(prompted ? { notes: prompted.notes } : {}) });

    const store = deps.registry.store;
    const edit = {
      happening_id: happeningId,
      friday,
      card_key: key,
      kind,
      control,
      before: { ...tried.before! },
      after: { ...(tried.after ?? tried.before!) },
      ...(prompted ? { prompt: prompted.prompt, material_hash: prompted.materialHash } : {}),
    };
    let ids: { edit: number; preference: number | null };
    try {
      ids = remember ? store.addBmoretgifEditRemembering(edit, remember) : { edit: store.addBmoretgifEdit(edit), preference: null };
    } catch (error) {
      return reply.code(400).send({ error: "bad_request", message: (error as Error).message });
    }
    let replayed;
    try {
      replayed = rewriteIssue(found.files, friday, store.bmoretgifEditsOn(friday));
      if (!replayed) throw new Error(`the issue of ${friday} has no collated issue to edit`);
    } catch (error) {
      store.retireBmoretgifEdit(ids.edit);
      if (ids.preference !== null) store.retireBmoretgifPreference(ids.preference);
      deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${friday} (edit ${key}): ${(error as Error).message}` });
      return reply.code(500).send({ error: "not_written", message: `the edit was not kept: ${(error as Error).message}` });
    }
    deps.edited?.();
    const now = findCard(replayed.issue, key) ?? (happeningId !== null ? cardOfHappening(replayed.issue, happeningId) : null);
    const conflict = now?.edited?.conflicts?.find((c) => c.id === ids.edit)?.why ?? null;
    return reply.send({
      edit: store.bmoretgifEdit(ids.edit),
      preference: ids.preference === null ? null : store.bmoretgifPreference(ids.preference),
      card: now,
      conflict,
      ...(prompted ? { notes: prompted.notes } : {}),
    });
  });

  /** The undo: the edit retired and the issue rewritten without it; a write that fails takes the undo back. */
  app.post("/api/bmoretgif/:friday/edits/:id/retire", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    const found = editable(reply, friday);
    if (!("issue" in found)) return found;
    const id = rowId(request);
    if (id === null) return badId(reply);
    const store = deps.registry.store;
    const edit = store.bmoretgifEdit(id);
    if (!edit || edit.friday !== friday) return reply.code(404).send({ error: "not_found", message: `there is no edit ${id} of ${friday}` });
    if (!store.retireBmoretgifEdit(id)) return reply.code(409).send({ error: "not_live", message: `edit ${id} is already retired or superseded` });
    let replayed;
    try {
      replayed = rewriteIssue(found.files, friday, store.bmoretgifEditsOn(friday));
      if (!replayed) throw new Error(`the issue of ${friday} has no collated issue to edit`);
    } catch (error) {
      store.unretireBmoretgifEdit(id);
      deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${friday} (undo ${id}): ${(error as Error).message}` });
      return reply.code(500).send({ error: "not_written", message: `the edit was not undone: ${(error as Error).message}` });
    }
    deps.edited?.();
    const card = findCard(replayed.issue, edit.card_key) ?? (edit.happening_id !== null ? cardOfHappening(replayed.issue, edit.happening_id) : null);
    return reply.send({ edit: store.bmoretgifEdit(id), card });
  });

  app.get("/api/bmoretgif/:friday/edits", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    if (!readIssue(deps.dir, friday)) return reply.code(404).send({ error: "no_issue", message: `there is no issue of ${friday}` });
    return reply.send({ friday, edits: deps.registry.store.bmoretgifEditsOn(friday) });
  });

  /* ---------- Publish to the web, plan 5c7455f ---------- */

  /**
   * The weekend's issue on the public site: its own page's files written from its newest published preview, then the
   * site built and deployed. Held as a run (why "web"), so one at a time and never during a make; 202, its end an
   * event: bmoretgif.web_published with the release's version, or bmoretgif.failed "(web)", the release before live.
   */
  app.post("/api/bmoretgif/:friday/web", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    if (!deps.web) return reply.code(503).send({ error: "no_web", message: "publishing to the web is not wired in this daemon" });
    const by = startedByFrom(bodyBy(request));
    if ("error" in by) return reply.code(400).send({ error: "bad_request", message: by.error });
    const ready = webReady(deps.dir, friday);
    if ("missing" in ready) return reply.code(409).send({ error: "not_ready", message: ready.missing });
    const web = deps.web;
    const held = deps.runner.hold(
      "web",
      friday,
      async () => {
        try {
          const done = await web.publish(friday);
          deps.registry.record({
            level: "info",
            type: "bmoretgif.web_published",
            msg: `${friday}: release ${done.version ?? "unnamed"}, ${done.pages} page(s), ${done.cards} card(s) (${done.cardPages} on their own page), ${done.standing} standing`,
          });
        } catch (error) {
          deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${friday} (web): ${(error as Error).message}` });
        }
      },
      "lay out",
      by.startedBy,
    );
    if (!held.started) return reply.code(409).send({ error: "running", message: `an assembly of ${deps.runner.status.friday} is already running`, status: deps.runner.status });
    return reply.code(202).send({ started: true, friday });
  });

  /**
   * The weekend's issue on the web: `at` and `version` the newest bmoretgif.web_published of it, `url` its page then,
   * `running` while its publish is held, `failed` the newest "(web)" failure newer than that, else null.
   */
  app.get("/api/bmoretgif/:friday/web", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    const newest = (type: string, prefix: string) => deps.registry.store.queryEvents({ type, limit: 200 }).find((event) => event.msg.startsWith(prefix)) ?? null;
    const published = newest("bmoretgif.web_published", `${friday}: `);
    const failure = newest("bmoretgif.failed", `${friday} (web): `);
    const version = published ? (/release (\S+),/.exec(published.msg)?.[1] ?? null) : null;
    const status = deps.runner.status;
    return reply.send({
      friday,
      at: published?.at ?? null,
      url: published && deps.web?.origin() ? `${deps.web.origin()}/${friday}` : null,
      version: version === "unnamed" ? null : version,
      running: Boolean(status.running && status.why === "web" && status.friday === friday),
      failed: failure && (!published || Date.parse(failure.at) > Date.parse(published.at)) ? { at: failure.at, msg: failure.msg.slice(`${friday} (web): `.length) } : null,
    });
  });

  /* ---------- Publish's preview, plan 316f530 ---------- */

  /**
   * A preview of the weekend's issue (the latest ok run's): made in a private
   * Drive folder as publishing makes it, its PDF's pages kept here. Drive and
   * the rasteriser take a minute, so it is held as a run and answered 202;
   * its end is an event, and the twin's pages follow a minute later.
   */
  app.post("/api/bmoretgif/:friday/preview", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    if (!deps.makePreview) return reply.code(503).send({ error: "no_google", message: "previewing is not wired in this daemon" });
    const by = startedByFrom(bodyBy(request));
    if ("error" in by) return reply.code(400).send({ error: "bad_request", message: by.error });
    if (!deps.registry.store.latestOkBmoretgifRun(friday) || !readIssue(deps.dir, friday)) {
      return reply.code(404).send({ error: "no_issue", message: `there is no assembled issue of ${friday} to preview` });
    }
    const make = deps.makePreview;
    const held = deps.runner.hold(
      "preview",
      friday,
      async () => {
        try {
          const { meta, cleaned, orphans } = await make(friday);
          deps.registry.record({
            level: "info",
            type: "bmoretgif.previewed",
            msg: `${friday}: preview ${meta.n}, ${meta.pages} page(s), ${meta.images} image(s)${meta.exported === "link" ? ", its PDF by the export link" : ""}${meta.picturesCroppedAtPrint ? `, ${meta.picturesCroppedAtPrint} picture(s) cropped at print${meta.picturesScaledAtPrint ? ` (${meta.picturesScaledAtPrint} scaled, not cropped)` : ""}` : ""}${meta.descriptionsCut ? `, ${meta.descriptionsCut} description(s) cut` : ""}${cleaned > 0 ? `; ${cleaned} old preview(s) cleaned up` : ""}${orphans ? `; ${orphans} orphan preview doc(s) trashed` : ""}`,
          });
          deps.edited?.("preview");
        } catch (error) {
          deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${friday} (preview): ${(error as Error).message}` });
        }
      },
      "lay out",
      by.startedBy,
    );
    if (!held.started) return reply.code(409).send({ error: "running", message: `an assembly of ${deps.runner.status.friday} is already running`, status: deps.runner.status });
    return reply.code(202).send({ started: true, friday });
  });

  /**
   * The newest bmoretgif.failed "<friday> (preview)" event newer than the newest preview, its words after that
   * prefix; null when there is none (plan 99b79c6).
   */
  const previewFailed = (friday: string, since: string | null): { at: string; msg: string } | null => {
    const prefix = `${friday} (preview): `;
    const event = deps.registry.store.queryEvents({ type: "bmoretgif.failed", limit: 200 }).find((e) => e.msg.startsWith(prefix));
    if (!event || (since !== null && Date.parse(event.at) <= Date.parse(since))) return null;
    return { at: event.at, msg: event.msg.slice(prefix.length) };
  };

  /**
   * The weekend's newest preview, and whether it is of the issue as it is now; and `failed` in both answers, a 404
   * no_preview's too (the seam ruling of 6 November 2026).
   */
  app.get("/api/bmoretgif/:friday/preview", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    const meta = latestPreview(deps.dir, friday);
    const failed = previewFailed(friday, meta?.at ?? null);
    if (!meta) return reply.code(404).send({ error: "no_preview", message: `there is no preview of ${friday}`, failed });
    return reply.send({ friday, preview: { n: meta.n, at: meta.at, pages: meta.pages, issueHash: meta.issueHash, published: meta.published, current: isCurrent(deps.dir, meta), cards: meta.cards ?? null }, failed });
  });

  /** A page of the weekend's newest preview, 1-based (the owner's). */
  app.get("/api/bmoretgif/:friday/preview/pages/:file", async (request, reply) => {
    const { friday, file } = request.params as { friday: string; file: string };
    const k = Number(/^([1-9]\d{0,3})\.jpg$/.exec(file)?.[1] ?? NaN);
    const meta = FRIDAY.test(friday) ? latestPreview(deps.dir, friday) : null;
    const path = meta ? previewPagePath(deps.dir, friday, meta.n, k) : null;
    if (!path) return reply.code(404).send({ error: "no_such_page" });
    return reply.type("image/jpeg").header("cache-control", "private, max-age=300").send(readFileSync(path));
  });

  /** The publish history, of a weekend or of all, newest first. */
  app.get("/api/bmoretgif/publishes", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const friday = (request.query as { friday?: unknown }).friday;
    if (friday !== undefined && (typeof friday !== "string" || !FRIDAY.test(friday))) return reply.code(400).send({ error: "bad_request", message: '"friday" must be a date, YYYY-MM-DD' });
    return reply.send({ publishes: deps.registry.store.bmoretgifPublishes(friday as string | undefined) });
  });

  /* ---------- drafts, plans 289b728 and d4ec37c ---------- */

  /** A weekend's drafts, newest first, each with its run's counts. */
  app.get("/api/bmoretgif/:friday/drafts", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    const runs = new Map(deps.registry.store.bmoretgifRunsOn(friday).map((run) => [run.id, run]));
    return reply.send({
      friday,
      drafts: deps.registry.store.bmoretgifDraftsOn(friday).map((d) => ({
        runId: d.run_id,
        sources: d.sources,
        fresh: d.fresh,
        pictures: d.pictures,
        madeAt: d.made_at,
        promotedAt: d.promoted_at,
        counts: runs.get(d.run_id)?.counts ?? null,
        startedBy: runs.get(d.run_id)?.started_by ?? null,
        hasIssue: readDraftIssue(deps.dir, friday, d.run_id) !== null,
      })),
    });
  });

  /** One draft's issue, as the page shows it beside the issue. */
  app.get("/api/bmoretgif/:friday/drafts/:id", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    const id = rowId(request);
    if (!FRIDAY.test(friday) || id === null) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date and the id a run's number" });
    const draft = deps.registry.store.bmoretgifDraft(id);
    if (!draft || draft.friday !== friday) return reply.code(404).send({ error: "not_found", message: `there is no draft ${id} of ${friday}` });
    const run = deps.registry.store.bmoretgifRunsOn(friday).find((r) => r.id === id);
    const startedBy = run?.started_by ?? null;
    // The run's whole counts (plan 70d0de9): a draft's "how this issue was made" is its own.
    const counts = run?.counts ?? null;
    return reply.send({
      draft: { runId: draft.run_id, sources: draft.sources, fresh: draft.fresh, pictures: draft.pictures, madeAt: draft.made_at, promotedAt: draft.promoted_at, startedBy, counts },
      issue: readDraftIssue(deps.dir, friday, id),
    });
  });

  /**
   * A draft made the issue (plan d4ec37c): its kept set written to the
   * registry (replaceBmoretgifListingsOn, one transaction), its collated
   * issue and issue given their rows (worker two's registryIdsOnto), copied
   * up to the weekend with its material, issue.json rewritten with the
   * Friday's live edits, the draft marked promoted and its run ok, and the
   * mirror's pass. Never while that Friday assembles. A full make kept staged
   * is promoted the same way (plan 8f7e06c), and every later ok run of the
   * Friday is set aside, so the issue line and the mirror read it.
   */
  app.post("/api/bmoretgif/:friday/drafts/:id/promote", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const { friday } = request.params as { friday: string };
    const id = rowId(request);
    if (!FRIDAY.test(friday) || id === null) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date and the id a run's number" });
    if (!deps.files) return reply.code(503).send({ error: "no_files", message: "promoting is not wired in this daemon" });
    const store = deps.registry.store;
    const draft = store.bmoretgifDraft(id);
    // A full make kept staged (plan 8f7e06c): run 26, promoted back over run 27, which the model refused.
    const full = draft ? null : (store.bmoretgifRunsOn(friday).find((run) => run.id === id && run.counts?.full === true && (run.state === "ok" || run.state === "degraded")) ?? null);
    if ((!draft || draft.friday !== friday) && !full) return reply.code(404).send({ error: "not_found", message: `there is no draft or full make ${id} of ${friday}` });
    if (draft?.promoted_at) return reply.code(409).send({ error: "promoted", message: `draft ${id} was made the issue at ${draft.promoted_at}` });
    if (full && store.latestOkBmoretgifRun(friday)?.id === id) return reply.code(409).send({ error: "promoted", message: `run ${id} is the issue` });
    if (deps.runner.status.running && deps.runner.status.friday === friday) {
      return reply.code(409).send({ error: "running", message: `${friday} is being assembled; promote when that is done` });
    }
    let promoted: ReturnType<typeof promoteMake>;
    try {
      promoted = promoteMake({ store, files: deps.files }, friday, id, { requireInput: true });
    } catch (error) {
      const stage = error instanceof PromoteError ? error.stage : "write";
      if (stage === "not_promotable") return reply.code(409).send({ error: "not_promotable", message: `draft ${id} ${(error as Error).message}` });
      if (stage === "write") deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${friday} (promote draft ${id}): ${(error as Error).message}` });
      return reply.code(500).send({ error: "not_promoted", message: (error as Error).message });
    }
    const happenings = promoted.registryHappenings ?? 0;
    // What the registry write did, into the promoted run's counts, as an automatic promote's finish records it.
    const wrote: Record<string, number> = {};
    for (const key of ["registryListings", "registryDeleted", "registryOrphans"] as const) if (promoted[key] !== undefined) wrote[key] = promoted[key]!;
    if (Object.keys(wrote).length > 0) store.mergeBmoretgifRunCounts(id, wrote);
    const setAside = store.promoteBmoretgifMake(id);
    const what = draft ? `draft ${id} (${draft.sources.join(", ")})` : `run ${id} (a full make)`;
    const over = setAside.length > 0 ? `; set aside: ${setAside.map((n) => `run ${n}`).join(", ")}` : "";
    deps.registry.record({ level: "info", type: "bmoretgif.promoted", msg: `${friday}: ${what} is the issue; ${happenings} happening(s) in the registry${over}` });
    deps.mirror?.("after a promote");
    return reply.send({ friday, runId: id, registryHappenings: happenings, setAside, issue: readIssue(deps.dir, friday) });
  });

  /**
   * The image stage after (plans 289b728, d4ec37c): an issue or a draft
   * assembled with pictures later, finished by worker two's finishPictures on
   * the models a prompt edit has. {draft?}: a draft's, through its files, no
   * edits; else the issue's, the Friday's live edits replayed and the mirror
   * a minute behind. Minutes of model calls, so it is held as a run (no
   * assembly meanwhile) and answered 202; its end is an event.
   */
  app.post("/api/bmoretgif/:friday/finish-pictures", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (request.headers["content-type"] && !isJson(request)) return notJson(reply);
    const { friday } = request.params as { friday: string };
    if (!FRIDAY.test(friday)) return reply.code(400).send({ error: "bad_request", message: "the Friday must be a date, YYYY-MM-DD" });
    const asked = ((request.body ?? {}) as { draft?: unknown }).draft;
    if (asked !== undefined && asked !== null && (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1)) {
      return reply.code(400).send({ error: "bad_request", message: '"draft" must be a draft\'s run id, or left out for the issue' });
    }
    const draftId = (asked as number | null | undefined) ?? null;
    const by = startedByFrom(bodyBy(request));
    if ("error" in by) return reply.code(400).send({ error: "bad_request", message: by.error });
    if (!deps.files) return reply.code(503).send({ error: "no_files", message: "finishing pictures is not wired in this daemon" });
    if (!deps.promptDeps) return reply.code(503).send({ error: "no_models", message: "finishing pictures is not wired in this daemon" });
    const store = deps.registry.store;
    if (draftId !== null) {
      const draft = store.bmoretgifDraft(draftId);
      if (!draft || draft.friday !== friday) return reply.code(404).send({ error: "not_found", message: `there is no draft ${draftId} of ${friday}` });
      if (draft.promoted_at) return reply.code(409).send({ error: "promoted", message: `draft ${draftId} is the issue now; finish the issue's pictures` });
    }
    const files = draftId !== null ? draftFiles(deps.files, friday, draftId) : deps.files;
    if (files.readCollated(friday)?.pictureStage !== "later") {
      return reply.code(409).send({ error: "not_later", message: `${draftId !== null ? `draft ${draftId}` : `the issue of ${friday}`} is not waiting for its pictures` });
    }
    const what = draftId !== null ? `draft ${draftId}` : "the issue";
    const held = deps.runner.hold("pictures", friday, async () => {
      const models = deps.promptDeps!(friday);
      try {
        const finished = await finishPictures(
          // `check`: the cards whose pictures it changed are checked again, their tokens counted (ab33d9b).
          // `poster`: a gig is postered here as at assembly (plan 90d8eab), on the anon profile's Chrome.
          {
            files,
            ask: models.deps.ask,
            image: models.deps.image,
            reencode: models.deps.reencode,
            poster: chromePoster(deps.registry, "anon"),
            ...(models.check ? { check: models.check } : {}),
            ...(draftId !== null ? { draft: draftId } : { store }),
          },
          friday,
        );
        if (!finished) {
          deps.registry.record({ level: "info", type: "bmoretgif.pictures_finished", msg: `${friday} (${what}): nothing to finish, its pictures were done meanwhile` });
          return;
        }
        deps.registry.record({ level: "info", type: "bmoretgif.pictures_finished", msg: `${friday} (${what}): ${summariseCounts(finished.counts)}` });
        if (draftId === null) deps.edited?.("pictures");
      } catch (error) {
        deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `${friday} (finish pictures, ${what}): ${(error as Error).message}` });
      } finally {
        await models.close().catch(() => undefined);
      }
    }, "compose", by.startedBy);
    if (!held.started) {
      return reply.code(409).send({ error: "running", message: `an assembly of ${deps.runner.status.friday} is already running`, status: deps.runner.status });
    }
    return reply.code(202).send({ started: true, friday, draft: draftId });
  });

  /** A draft card's picture, by its id, from that draft's own pictures only. */
  app.get("/api/bmoretgif/images/:friday/drafts/:id/:file", async (request, reply) => {
    const { friday, file } = request.params as { friday: string; file: string };
    const id = rowId(request);
    const card = /^(.+)\.jpg$/.exec(file)?.[1] ?? "";
    const path = FRIDAY.test(friday) && id !== null && IMAGE_ID.test(card) ? draftImagePath(deps.dir, friday, id, card) : null;
    if (!path) return reply.code(404).send({ error: "no_such_image" });
    return reply.type("image/jpeg").header("cache-control", "private, max-age=300").send(readFileSync(path));
  });

  /** How many corrections each Friday took, by kind (item 10): live and superseded edits, not retired ones. */
  app.get("/api/bmoretgif/edits/trend", async (_request, reply) => {
    if (!deps.schedule()) return missing(reply);
    return reply.send({ trend: deps.registry.store.bmoretgifEditTrend() });
  });

  app.get("/api/bmoretgif/preferences", async (_request, reply) => {
    if (!deps.schedule()) return missing(reply);
    return reply.send({ preferences: deps.registry.store.bmoretgifPreferences() });
  });

  app.post("/api/bmoretgif/preferences/:id/retire", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const id = rowId(request);
    if (id === null) return badId(reply);
    const store = deps.registry.store;
    if (!store.bmoretgifPreference(id)) return reply.code(404).send({ error: "not_found", message: `there is no preference ${id}` });
    if (!store.retireBmoretgifPreference(id)) return reply.code(409).send({ error: "retired", message: `preference ${id} is already retired` });
    return reply.send({ preference: store.bmoretgifPreference(id) });
  });

  app.get("/api/bmoretgif/notes", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const stage = (request.query as { stage?: unknown }).stage;
    if (stage !== undefined && !(BMORETGIF_NOTE_STAGES as readonly unknown[]).includes(stage)) {
      return reply.code(400).send({ error: "bad_request", message: `"stage" must be one of ${BMORETGIF_NOTE_STAGES.join(", ")}` });
    }
    return reply.send({ notes: deps.registry.store.bmoretgifNotes(stage as BmoretgifNoteStage | undefined) });
  });

  app.post("/api/bmoretgif/notes/:id/reword", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!isJson(request)) return notJson(reply);
    const id = rowId(request);
    if (id === null) return badId(reply);
    const text = ((request.body ?? {}) as { text?: unknown }).text;
    if (typeof text !== "string" || !text.trim()) return reply.code(400).send({ error: "bad_request", message: '"text" must be the note\'s new words' });
    const store = deps.registry.store;
    if (!store.bmoretgifNote(id)) return reply.code(404).send({ error: "not_found", message: `there is no note ${id}` });
    const note = store.rewordBmoretgifNote(id, text);
    if (!note) return reply.code(409).send({ error: "retired", message: `note ${id} is already retired` });
    return reply.send({ note, retired: id });
  });

  app.post("/api/bmoretgif/notes/:id/retire", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    const id = rowId(request);
    if (id === null) return badId(reply);
    const store = deps.registry.store;
    if (!store.bmoretgifNote(id)) return reply.code(404).send({ error: "not_found", message: `there is no note ${id}` });
    if (!store.retireBmoretgifNote(id)) return reply.code(409).send({ error: "retired", message: `note ${id} is already retired` });
    return reply.send({ note: store.bmoretgifNote(id) });
  });

  /**
   * The registry's seed, the manager's one-shot: every issue in the archive not
   * seeded before, in one transaction. A second call skips what the first did.
   */
  app.post("/api/bmoretgif/archive/seed", async (_request, reply) => {
    let issues;
    try {
      issues = readArchive(join(deps.dir, "archive"));
    } catch (error) {
      return reply.code(404).send({ error: "no_archive", message: `there is no archive to read: ${(error as Error).message}` });
    }
    const counts = deps.registry.store.seedBmoretgifArchive(issues);
    const entries = issues.reduce((sum, issue) => sum + issue.entries.length, 0);
    deps.registry.record({
      level: "info",
      type: "bmoretgif.seeded",
      msg: `${counts.issues} issue(s) seeded, ${counts.skipped} already: ${counts.happenings} happening(s), ${counts.listings} listing(s)`,
    });
    return reply.send({ files: issues.length, entries, ...counts });
  });

  /**
   * The standing section's seed, the manager's (plan 4cb5e7e): `pdf` a past issue's PDF in `<dir>/archive/` (its name
   * there, or a path that really is there; a link pointing out is refused), `write` false for the dry run. Its title
   * reads, link checks and Places lookups take minutes, so it is refused while a make runs, and a second while one runs;
   * the answer waits for the counts.
   */
  let seeding = false;
  app.post("/api/bmoretgif/standing-seed", async (request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!deps.seedStanding) return reply.code(503).send({ error: "no_seed", message: "the standing seed is not wired in this daemon" });
    if (!isJson(request)) return notJson(reply);
    const body = (request.body ?? {}) as { pdf?: unknown; write?: unknown };
    if (typeof body.pdf !== "string" || !body.pdf) return reply.code(400).send({ error: "bad_request", message: '"pdf" must be a PDF in the archive, by its name or its path' });
    if (typeof body.write !== "boolean") return reply.code(400).send({ error: "bad_request", message: '"write" must be true or false (false is the dry run)' });
    const pdf = archivePdf(deps.dir, body.pdf);
    if (!pdf) return reply.code(400).send({ error: "outside_archive", message: `"pdf" must be a PDF file in ${join(deps.dir, "archive")}` });
    if (deps.runner.status.running) {
      return reply.code(409).send({ error: "running", message: `an assembly of ${deps.runner.status.friday} is running; seed when it ends`, status: deps.runner.status });
    }
    if (seeding) return reply.code(409).send({ error: "seeding", message: "a standing seed is already running" });
    seeding = true;
    try {
      const counts = await deps.seedStanding(pdf, { write: body.write });
      deps.registry.record({ level: "info", type: "bmoretgif.standing_seeded", msg: `${body.write ? "written" : "dry run"} from ${pdf.slice(pdf.lastIndexOf(sep) + 1)}: ${summariseCounts({ ...counts })}` });
      return reply.send({ write: body.write, ...counts });
    } catch (error) {
      const message = (error as Error).message;
      deps.registry.record({ level: "warn", type: "bmoretgif.failed", msg: `standing seed (${body.write ? "write" : "dry run"}): ${message}` });
      return reply.code(502).send({ error: "seed_failed", message });
    } finally {
      seeding = false;
    }
  });

  /** The public site's index (plan 359c0b6): as written, or built from the files when none is yet. */
  app.get("/api/bmoretgif/archive", async (_request, reply) => {
    if (!deps.site) return reply.code(503).send({ error: "no_site", message: "the public site is not wired in this daemon" });
    return reply.header("cache-control", "no-cache").send(deps.site.index());
  });

  /** Its other files, by their path in the site: the feed, a thumbnail, a page of the latest issue. */
  app.get("/api/bmoretgif/archive/*", async (request, reply) => {
    if (!deps.site) return reply.code(503).send({ error: "no_site", message: "the public site is not wired in this daemon" });
    const path = siteFilePath(deps.dir, (request.params as { "*": string })["*"]);
    if (!path) return reply.code(404).send({ error: "no_such_file" });
    const type = path.endsWith(".json") ? "application/json" : path.endsWith(".xml") ? "application/atom+xml" : "image/jpeg";
    return reply.type(type).header("cache-control", "no-cache").send(readFileSync(path));
  });

  /**
   * The thumbnails of the public folder's PDFs, once (plan 359c0b6): one Drive
   * listing, each PDF without a thumbnail downloaded, drawn and dropped; then
   * the index and feed. Minutes for the 75, so started and left to run; its
   * `bmoretgif.site_written` says how it went.
   */
  app.post("/api/bmoretgif/archive/backfill", async (_request, reply) => {
    if (!deps.schedule()) return missing(reply);
    if (!deps.site) return reply.code(503).send({ error: "no_site", message: "the public site is not wired in this daemon" });
    if (deps.site.busy) return reply.code(409).send({ error: "busy", message: "the public site is being written; try again when its event comes" });
    void deps.site.backfill().catch(() => undefined);
    return reply.code(202).send({ started: true });
  });
}
