/**
 * The runner's assembly, wired, M40 (23 October 2026): every source of the
 * `bmoretgif:` block captured for the weekend, one at a time, through worker
 * two's `captureTgifSource`, the locator remembering in the store.
 *
 * The manager's ruling: every M40 model call, the hop chooser's included, uses
 * the front page's key (`front_page.api_key`; none where the settings name none), resolved
 * through the secrets module as the front page resolves it; no second key. It
 * is resolved at the first hop asked for, so a source that needs no hop never
 * waits on it, and a missing key fails only the sources that do, with the
 * key's name in their reason.
 *
 * Each source read is then extracted (piece 2's `extractListings`: one model
 * call for a page, none for a calendar) and its `listings.json` written beside
 * its capture. Then the weekend is collated (piece 3's `collate`) from every
 * source's state and listings, which writes `<friday>/issue.json`: a run that
 * says "assembled" has written its issue, and a collation that throws fails
 * the run with its message. Collation's model calls use the same key and the
 * block's model; its pictures are re-encoded in the anonymous profile's Chrome,
 * the page for it closed when collation ends however it ends. Each
 * happening's place is looked up through places.ts (placeLookup): its Google
 * Maps link and the Census city test; skipped, null, without the Places key.
 *
 * A source never stops the others: its outcome is counted and, unless it was
 * read and extracted, said in one `bmoretgif.source` event.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ResolvedConfig } from "../config/load.ts";
import type { BmoretgifConfig, BmoretgifStageModel } from "../config/schema.ts";
import type { Registry } from "../registry/index.ts";
import type { SecretResolver } from "../secrets/index.ts";
import { captureTgifSource, geminiHopChooser, trackerDestination, type HopChooser, type SourceNav } from "./capture.ts";
import { extractListings, judgedAgain, type ListingsFile } from "./listings.ts";
import { hostsReadElsewhere } from "./json-feed.ts";
import { carriedSources, collate, registryIdsOnto, type Ask, type CollateDeps, type CollateInput } from "./collate.ts";
import { rewriteIssue } from "./edits.ts";
import { startOfNextDay } from "../policy/pacing.ts";
import type { Store } from "../store/index.ts";
import { chromeReencoder, type Reencoder } from "./reencode.ts";
import { callGemini, ModelError, type ModelUsage } from "../front-page/model.ts";
import { callOpenAICompatible, withoutKey } from "../model/openai-compatible.ts";
import { refusalClass } from "../model/refusal.ts";
import type { Logger } from "../logging.ts";
import { callGeminiImage } from "./image-model.ts";
import { callGeminiGrounded, citedPages, type CitedPages } from "./grounded.ts";
import { leversForFetch, readAsOperator, type CallerCadence, type FetchPageOptions, type PagePicture, type PicturesOption } from "../consumers/googlong/fetch-page.ts";
import { isTgifExtracted } from "./extract.ts";
import { placeLookup } from "./places.ts";
import { searchedAnswer, searchRequest } from "./web-search.ts";
import { historyFromStore, venueHistoryFromStore } from "./dedup.ts";
import { newsletters } from "./google.ts";
import type { BmoretgifFiles, KeptVerdicts, RegistryInput, SourceCapture } from "./files.ts";
import type { Assemble, AssembleOptions } from "./runner.ts";
import type { CardPromptDeps } from "./prompt-edit.ts";

/**
 * The assembly's own route levers on each profile it reads (23 October 2026):
 * the first live pass read 4 of 13 sources, the rest refused by the
 * consumers' four-an-hour scroll guard on anon. Sized for one weekly pass of
 * the sources plus up to three primary reads per happening; the consumers'
 * guard is untouched, and each site's limiter and the profile's runaway guard
 * still apply.
 *
 * Raised to 400 an hour and 2000 a day (the manager's ruling, 23 October
 * 2026): assembly 4, a minute after assembly 3 in the same hour, had 87
 * primary reads paced at 120, and a full Friday pass (13 captures, hops, up
 * to three primary reads per happening, sold-out hops, a trailer search each)
 * passes 120 by itself. Each domain's politeness stays the limiter.
 */
export const BMORETGIF_CADENCE: CallerCadence = {
  key: "bmoretgif",
  // No gap of its own (assembly 2: six sources refused a slot five seconds away); each site's limiter paces every site.
  // The caps are against a runaway, not a site's rule (the manager's ruling, 30 October: the 2,000 a day blocked that
  // night's make at 1,839 used): 5,000 a day is about sixteen makes; 400 an hour, a make's ~300 over 90 minutes, still
  // catches a loop. Each domain's politeness is the limiter.
  fetch: { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 400, max_per_day: 5_000 },
  scroll: { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 400, max_per_day: 5_000 },
};

/**
 * How far away a slot the assembly waits for, rather than refusing the read:
 * a weekly pass has the time, and assembly 2 lost six sources and 91 primary
 * reads to slots seconds away.
 */
export const ASSEMBLY_PATIENCE_MS = 120_000;

/**
 * Wait until every lever this read will clear allows it, when that is at most
 * `maxMs` away; beyond that, return at once and let the read refuse as it does.
 * Before the read, not inside it: a read's budget runs from its claim, and a
 * two-minute wait inside it would leave the page no time.
 */
export async function waitForSlot(
  registry: Parameters<typeof readAsOperator>[0],
  profileId: string,
  url: string,
  settle: Parameters<typeof readAsOperator>[3],
  maxMs = ASSEMBLY_PATIENCE_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<number> {
  const now = Date.now();
  const next = Math.max(now, ...leversForFetch(registry, profileId, url, settle, BMORETGIF_CADENCE).map((lever) => lever.pacer.nextAllowedAt(now)));
  const wait = next - now;
  if (wait <= 0 || wait > maxMs) return 0;
  await sleep(wait);
  return wait;
}

/**
 * A make's read's options: the same patience inside as the wait outside, for a slot another read took meanwhile;
 * the assembly's own cadence; and a wall met here recorded as the make's (plan 29 October 2026: on anon, the
 * abandon sweep's to acknowledge), unless the caller said investigation.
 */
export const assemblyReadOptions = (options: FetchPageOptions = {}): FetchPageOptions => ({ patienceMs: ASSEMBLY_PATIENCE_MS, during: "assembly", ...options, cadence: BMORETGIF_CADENCE });

/** readAsOperator on the assembly's own levers, waiting for a near slot: what capture and collation read through. */
export const readForAssembly: typeof readAsOperator = async (registry, profileId, url, settle, options = {}) => {
  await waitForSlot(registry, profileId, url, settle);
  return readAsOperator(registry, profileId, url, settle, assemblyReadOptions(options));
};

/**
 * A capture's pictures, M40 (23 October 2026): the numbered images of the
 * page a source was read from (worker two's extraction numbers them), read
 * back from the tab that loaded them. bmoreart refuses a picture asked for
 * from anywhere else.
 */
/** The capture's pictures, its declared icon first as picture 0 (images number from 1), loaded by the page itself. */
export const CAPTURE_PICTURES: PicturesOption = {
  select: (extracted) => (isTgifExtracted(extracted) ? [...(extracted.icon ? [{ n: 0, url: extracted.icon }] : []), ...extracted.images.map((image) => ({ n: image.n, url: image.src }))] : []),
};

/**
 * Google's key for the paid calls, by the reference the settings name (`front_page.api_key`). Where they name none, no such call is made, whatever the environment holds: a key taken out
 * of the settings is one its owner doesn't want spent (27 December 2026).
 */
export async function geminiKey(config: Pick<ResolvedConfig, "front_page">, secrets: { resolve: (ref: string) => Promise<string> }): Promise<string> {
  const ref = config.front_page?.api_key;
  if (ref === undefined) throw new Error("the settings name no key for Gemini (front_page.api_key), so it isn't asked");
  return secrets.resolve(ref);
}

export interface CapturingDeps {
  registry: Registry;
  files: BmoretgifFiles;
  nav: SourceNav;
  config: () => Pick<ResolvedConfig, "bmoretgif" | "front_page">;
  secrets: Pick<SecretResolver, "resolve">;
  /** Injected in tests. */
  capture?: typeof captureTgifSource;
  chooser?: (options: { apiKey: string; model: string }) => HopChooser;
  extract?: typeof extractListings;
  collate?: typeof collate;
  call?: typeof callGemini;
  /** Injected in tests: the image model collation's `image` dep calls (image-model.ts). */
  callImage?: typeof callGeminiImage;
  /** Injected in tests: the grounded call collation's `describe` dep makes (grounded.ts). */
  callGrounded?: typeof callGeminiGrounded;
  /** Injected in tests: where a grounded answer's cited redirect leads (capture.ts's trackerDestination, Location only). */
  locate?: (url: string) => Promise<string | null>;
  /** Injected in tests: the OpenAI-compatible call a routed stage makes (plan cd0de70). */
  callCompatible?: typeof callOpenAICompatible;
  reencoder?: () => { reencode: Reencoder; close: () => Promise<void> };
  /**
   * Where a capture's pictures go: worker two's files writer, writing
   * `<friday>/<source>/pictures/<n>.<ext>` and replacing what that source had
   * (a locator hop's page replaces the seed's). Absent, no pictures are asked for.
   */
  writePictures?: (friday: string, source: string, pictures: readonly PagePicture[]) => void;
  /** Injected in tests: what the per-source reader wraps. */
  read?: typeof readAsOperator;
  /** Injected in tests: the place lookup collation is given (places.ts). */
  placeLookup?: typeof placeLookup;
  /** Injected in tests: the mail reader capture is given for a `newsletter` source (google.ts). */
  newsletters?: typeof newsletters;
  /** The daemon's log: a failed model call's one line. */
  logger?: Pick<Logger, "warn">;
}

/**
 * Why an assembly may not start now (plan 65eb0a4): the first of the block's
 * source profiles whose breaker is open, "anon is resting until …". A resting
 * profile reads nothing but refusals, and an issue made of refusals replaced
 * a good one on 23 October 2026.
 */
export function restingSource(registry: Pick<Registry, "breakerState">, block: Pick<NonNullable<ResolvedConfig["bmoretgif"]>, "sources"> | null | undefined): string | null {
  for (const profile of new Set((block?.sources ?? []).map((source) => source.profile))) {
    const breaker = registry.breakerState(profile);
    if (breaker.state === "open") return `${profile} is resting until ${breaker.until ?? "its breaker closes"}`;
  }
  return null;
}

/**
 * Card BT1a (23 December 2026): why a make over these sources may not start on this node, or null. A source read in a browser (`page`,
 * `article-list`) on an identity this node governs by hold and cannot use (another node holds it, or its takeover wait has not passed) would
 * drive this node's own Chrome beside the holder's, the thing §11 exists to prevent; the runner front page passes such a source over, a make
 * refuses instead, since a thin issue is worse than none. Feeds, calendars and the newsletter read without a browser and are not asked.
 * Names the identity, who holds it where that is known, and the sources.
 */
export function elsewhereSource(
  holds: { useBlocked(identity: string): boolean; peerHolds(identity: string): boolean; holder(identity: string): string | null } | null | undefined,
  block: Pick<NonNullable<ResolvedConfig["bmoretgif"]>, "sources"> | null | undefined,
  ids: readonly string[],
): string | null {
  if (!holds) return null;
  const by = new Map<string, string[]>();
  for (const source of block?.sources ?? []) {
    if (!ids.includes(source.id) || (source.kind !== "page" && source.kind !== "article-list")) continue;
    if (holds.useBlocked(source.profile)) by.set(source.profile, [...(by.get(source.profile) ?? []), source.id]);
  }
  if (by.size === 0) return null;
  return `identity_elsewhere: ${[...by]
    .map(([profile, sources]) => {
      const holder = holds.peerHolds(profile) ? holds.holder(profile) : null;
      return `${profile} is not usable on this node${holder ? ` (${holder} holds it)` : ""} for ${sources.join(", ")}`;
    })
    .join("; ")}`;
}

/** A degraded run's issue goes here; issue.json keeps the weekend's good one. */
/** Why a promote stopped: nothing to promote, the registry write (nothing changed), or the copy (the registry has the set). */
export class PromoteError extends Error {
  readonly stage: "not_promotable" | "registry" | "write";
  constructor(message: string, stage: "not_promotable" | "registry" | "write") {
    super(message);
    this.stage = stage;
  }
}

/** The card keys a staged make or draft kept material for. */
function stagedMaterialKeys(root: string, friday: string, runId: number): string[] {
  try {
    return readdirSync(join(draftDir(root, friday, runId), "material"))
      .map((name) => /^([a-z0-9-]{1,64})\.json$/.exec(name)?.[1])
      .filter((key): key is string => key !== undefined);
  } catch {
    return [];
  }
}

/**
 * A staged make or a draft made the issue (plans d4ec37c, 769d35a): its kept
 * registry input written to the registry (with the sources it re-read), its
 * collated issue and issue given their rows, copied up with its material,
 * issue.json rewritten with the Friday's live edits. A staging that kept no
 * registry input (its collation wrote the registry itself) is copied up as it
 * is; `requireInput` refuses that, as a draft's promote does. The registry's
 * happenings written, or null when it was not.
 */
export function promoteMake(
  deps: { store: Pick<Store, "replaceBmoretgifListingsOn" | "bmoretgifEditsOn"> & Partial<Pick<Store, "bmoretgifHappening" | "updateBmoretgifHappening" | "saveBmoretgifRepeat">>; files: BmoretgifFiles },
  friday: string,
  runId: number,
  options: { requireInput?: boolean } = {},
): { registryHappenings: number | null; registryListings?: number; registryDeleted?: number; registryOrphans?: number } {
  const own = draftFiles(deps.files, friday, runId);
  const input = own.readRegistryInput(friday) as (RegistryInput & { reread?: string[] }) | null;
  const collated = own.readCollated(friday);
  const issue = own.readIssue(friday);
  if ((options.requireInput && !input) || !collated || !issue) {
    throw new PromoteError(`kept no ${!collated ? "collated issue" : !issue ? "issue" : "registry input"} to promote (made before it could be)`, "not_promotable");
  }
  let ids: number[] | null = null;
  let written: { listings: number; deleted: number; orphans: number } | null = null;
  if (input) {
    try {
      // The make's re-read sources, when it kept them (plan 316f530): the others' listings stay.
      const replaced = deps.store.replaceBmoretgifListingsOn(friday, input.set, input.reread ? { reread: input.reread } : {});
      // The record's rows it sighted, seen this Friday whatever listings they keep (e4b7965).
      for (const id of input.sighted ?? []) if (deps.store.bmoretgifHappening?.(id)?.decided_by === "record") deps.store.updateBmoretgifHappening?.(id, { last_seen: friday });
      ids = replaced.ids;
      // Collation's rules for its standing rows (845b880), on the rows its set wrote.
      for (const { at, repeat } of input.repeats ?? []) {
        const id = replaced.ids[at];
        if (id !== undefined) deps.store.saveBmoretgifRepeat?.(id, repeat);
      }
      written = { listings: replaced.listings, deleted: replaced.deleted, orphans: replaced.orphans };
    } catch (error) {
      throw new PromoteError(`the registry was not written, nothing changed: ${(error as Error).message}`, "registry");
    }
  }
  try {
    deps.files.writeCollated(friday, input && ids ? registryIdsOnto(collated, input, ids) : collated);
    for (const key of stagedMaterialKeys(deps.files.root, friday, runId)) {
      const material = own.readMaterial(friday, key);
      if (material) deps.files.writeMaterial(friday, key, material);
    }
    deps.files.writeIssue(friday, input && ids ? registryIdsOnto(issue, input, ids) : issue);
    // Its check verdicts and titles, the weekend's to give again (the manager's ruling on run 46); one made before
    // they were kept leaves the weekend's as they are.
    const verdicts = (own as unknown as { readStagedVerdicts?: (f: string) => KeptVerdicts | null }).readStagedVerdicts?.(friday) ?? null;
    if (verdicts) deps.files.writeVerdicts(friday, verdicts);
    if (!rewriteIssue(deps.files, friday, deps.store.bmoretgifEditsOn(friday))) throw new Error("the copied collated issue was not found");
  } catch (error) {
    throw new PromoteError(`${ids ? "the registry has its set, but " : ""}its issue was not written: ${(error as Error).message}`, "write");
  }
  // The write's own counts (the manager's card on run 46: 2734, 2809 and 2810 deleted at promotes that said nothing).
  return { registryHappenings: ids?.length ?? null, ...(written ? { registryListings: written.listings, registryDeleted: written.deleted, registryOrphans: written.orphans } : {}) };
}

/** How long a make's or draft's folder that is not the issue's is kept (plan 769d35a). */
export const MAKE_KEEP_MS = 7 * 24 * 60 * 60_000;

/**
 * A weekend's make and draft folders over MAKE_KEEP_MS old deleted, but those
 * `keep` names (the issue's run, the make just made). How many.
 */
export function cleanMakes(store: Pick<Store, "bmoretgifRunsOn">, root: string, friday: string, keep: readonly number[], now = Date.now()): number {
  let names: string[];
  try {
    names = readdirSync(join(root, friday, "drafts")).filter((name) => /^[1-9]\d*$/.test(name));
  } catch {
    return 0;
  }
  const started = new Map(store.bmoretgifRunsOn(friday).map((run) => [run.id, Date.parse(run.started)]));
  let cleaned = 0;
  for (const name of names) {
    const id = Number(name);
    const at = started.get(id);
    if (keep.includes(id) || at === undefined || now - at <= MAKE_KEEP_MS) continue;
    rmSync(draftDir(root, friday, id), { recursive: true, force: true });
    cleaned += 1;
  }
  return cleaned;
}

/**
 * A full make refused before it starts (plan 769d35a): the day's remaining
 * anon:bmoretgif:fetch budget is fewer reads than the last ok full make
 * attempted, so it would starve and waste its model calls. Null when it fits,
 * or no full make has said what it attempted.
 */
export function budgetRefusal(registry: Pick<Registry, "enginePacer" | "store">, now = Date.now()): { message: string; freesAt: string } | null {
  const last = registry.store.recentBmoretgifRuns(50).find((run) => run.state === "ok" && run.counts?.full === true && typeof run.counts?.readsAttempted === "number");
  if (!last) return null;
  const needed = last.counts!.readsAttempted as number;
  const pacer = registry.enginePacer("anon", `${BMORETGIF_CADENCE.key}:fetch`, BMORETGIF_CADENCE.fetch);
  const remaining = Math.max(0, BMORETGIF_CADENCE.fetch.max_per_day - pacer.navigationsToday);
  if (remaining >= needed) return null;
  const freesAt = new Date(startOfNextDay(now)).toISOString();
  return { message: `the day's read budget has ${remaining} reads left, fewer than the last full make's ${needed} (run ${last.id}); it frees at ${freesAt}`, freesAt };
}

/** The reads a make wanted that the cadence refused: every *Paced count collation keeps. */
export function refusedReads(counts: Record<string, unknown>): number {
  return Object.entries(counts)
    .filter(([key, n]) => key.endsWith("Paced") && typeof n === "number")
    .reduce((sum, [, n]) => sum + (n as number), 0);
}

/** Refused reads over this share of those attempted set a make aside (plan 769d35a). */
export const PACED_SHARE = 0.1;

/** A model stage refused or thrown on over this share of its calls sets a make aside (plan 2f92b11). */
export const REFUSED_SHARE = 0.1;

/** Calls answered 429 from this many on are a sustained quota answer, not a passing one (plan 2f92b11). */
export const SUSTAINED_429 = 5;

/** A model stage as the run's counts tell it (plan 2f92b11): its calls, and those refused or thrown. */
const MODEL_STAGES: { plural: string; counted: (c: Record<string, unknown>) => { failed: number; calls: number } }[] = [
  // A card's check is asked up to twice; each card asked is one check, and one left unanswered is refused.
  { plural: "checks", counted: (c) => ({ failed: n(c.checkUnanswered), calls: n(c.checkCalls) - n(c.checkRetries) }) },
  { plural: "blurbs", counted: (c) => ({ failed: n(c.blurbsMissing), calls: n(c.happenings) }) },
  { plural: "trailers", counted: (c) => ({ failed: n(c.trailerCallsFailed), calls: n(c.trailerCalls) }) },
  // A drawing the image model failed falls back to a black page: drawingsFallback's "failed N".
  {
    plural: "drawings",
    counted: (c) => {
      const failed = Number(/(?:^|, )failed (\d+)/.exec(typeof c.drawingsFallback === "string" ? c.drawingsFallback : "")?.[1] ?? 0);
      return { failed, calls: n(c.imagesGenerated) + failed };
    },
  },
];
const n = (value: unknown) => (typeof value === "number" ? value : 0);

/** A billing or quota answer, as the run's reason says it: the status and its words. */
export type BillingAnswer = { status: number; words: string; stage: string; link: string | null };

/**
 * Every refusal of a make's model calls, by stage and HTTP status (plan 2f92b11): run 27's checks were answered 402
 * when the key's prepaid credits ran out, and the make was promoted over run 26 all the same. The first billing or
 * quota answer is kept with the project link the model gave, never the key.
 */
export class ModelRefusals {
  readonly #byStatus = new Map<string, number>();
  readonly #first = new Map<string, string>();
  #billing: BillingAnswer | null = null;
  #quota: BillingAnswer | null = null;
  #tooMany = 0;

  /**
   * One refusal of a call of `stage`: its status when the model answered one, else what kind of nothing came back and
   * the model's reason (plan 8413cf9: "picture no picture (IMAGE_SAFETY)", "blurb timeout"); its message, key-scrubbed,
   * kept when it is the stage's first.
   */
  refused(stage: string, error: unknown): void {
    const message = (error as Error)?.message ?? String(error);
    const status = Number(/\bHTTP (\d{3})\b/.exec(message)?.[1] ?? 0);
    const key = `${stage} ${refusalClass(message)}`;
    this.#byStatus.set(key, (this.#byStatus.get(key) ?? 0) + 1);
    if (!this.#first.has(stage)) this.#first.set(stage, withoutKey(message, "").slice(0, 300));
    const link = /https:\/\/[^\s"'<>)]+/.exec(message)?.[0]?.replace(/[.,;]+$/, "") ?? null;
    if (status === 402 || (status === 403 && /billing|prepay|credit|quota/i.test(message))) {
      this.#billing ??= { status, words: /prepay|credits?\b.*\bdepleted/i.test(message) ? "credits depleted" : status === 402 ? "payment required" : "billing", stage, link };
    } else if (status === 429) {
      this.#tooMany += 1;
      this.#quota ??= { status, words: "quota", stage, link };
    }
  }

  /** The first billing answer, else a 429 answered on SUSTAINED_429 calls or more; null when neither. */
  get billing(): BillingAnswer | null {
    return this.#billing ?? (this.#tooMany >= SUSTAINED_429 ? this.#quota : null);
  }

  /** The refusals as a run's counts say them, "check 402 175, ask 402 2": the most first; "" for none. */
  get tally(): string {
    return [...this.#byStatus].sort((a, b) => b[1] - a[1]).map(([key, count]) => `${key} ${count}`).join(", ");
  }

  /** Each stage's first refusal, as the model said it, the key taken out: what the tally's class was. */
  get first(): Record<string, string> {
    return Object.fromEntries(this.#first);
  }

  /** How many calls of `stage` were refused. */
  of(stage: string): number {
    return [...this.#byStatus].filter(([key]) => key.startsWith(`${stage} `)).reduce((sum, [, count]) => sum + count, 0);
  }
}

/**
 * Why a make's model stages set it aside (plan 2f92b11), or undefined: each of check, blurb, trailer and picture
 * whose refused or thrown calls are over REFUSED_SHARE of its calls, from the run's counts; and any billing or quota
 * answer at all, by its status. "the model refused 88 of 90 checks (402, credits depleted)".
 */
export function modelSetAside(counts: Record<string, unknown>, refusals: Pick<ModelRefusals, "billing" | "of">): string | undefined {
  const over = MODEL_STAGES.map(({ plural, counted }) => ({ plural, ...counted(counts) })).filter(({ failed, calls }) => calls > 0 && failed > REFUSED_SHARE * calls);
  const billing = refusals.billing;
  if (over.length === 0 && !billing) return undefined;
  const refused = over.length > 0 ? over.map(({ failed, calls, plural }) => `${failed} of ${calls} ${plural}`).join(", ") : `${refusals.of(billing!.stage)} ${billing!.stage} call${refusals.of(billing!.stage) === 1 ? "" : "s"}`;
  return `the model refused ${refused}${billing ? ` (${billing.status}, ${billing.words})` : ""}`;
}

/** The models with each refusal watched: a call that throws is told to `refusals` under its stage, and thrown on. */
export function watchedModels<M extends Record<string, (...args: never[]) => Promise<unknown>>>(models: M, stages: { [K in keyof M]: string }, refusals: ModelRefusals): M {
  const watched = {} as Record<string, unknown>;
  for (const [name, call] of Object.entries(models)) {
    watched[name] = async (...args: never[]) => {
      try {
        return await call(...args);
      } catch (error) {
        refusals.refused(stages[name as keyof M], error);
        throw error;
      }
    };
  }
  return watched as M;
}

/** A capture's content, kept beside the listings made from it: a capture that hashes the same keeps them (plan 40e2dc3). */
export function captureHash(capture: SourceCapture): string {
  // What a read changes without the page changing: when, the locator's memory, the tracker tallies, how each read went.
  const { capturedAt: _at, ...rest } = capture;
  const content = "signature" in rest ? (({ signature: _s, trackers: _t, tries: _r, ...page }) => page)(rest) : rest;
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 32);
}

/** Where a draft's files are: `<friday>/drafts/<run id>/` (plan d4ec37c). */
export const draftDir = (root: string, friday: string, runId: number): string => join(root, friday, "drafts", String(runId));
const CARD_KEY = /^[a-z0-9-]{1,64}$/;

/**
 * A draft run's files (plan d4ec37c): the captures shared with the weekend
 * (a reuse by age reads them), the outputs under the draft's folder: its
 * issue, collated issue, material, registry input (what its promote writes
 * to the registry) and pictures. A degraded run's picture
 * folder names map to the plain ones, since a draft keeps its own.
 */
export function draftFiles(files: BmoretgifFiles, friday: string, runId: number): BmoretgifFiles {
  const dir = draftDir(files.root, friday, runId);
  const write = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 1), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };
  const read = <T>(path: string): T | null => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as T;
    } catch {
      return null;
    }
  };
  const ours = (asked: string) => {
    if (asked !== friday) throw new Error(`draft ${runId} is of ${friday}, not ${asked}`);
  };
  const outputs: Record<string, (...args: never[]) => unknown> = {
    writeIssue: (f: string, issue: unknown) => (ours(f), write(join(dir, "issue.json"), issue)),
    readIssue: (f: string) => (ours(f), read(join(dir, "issue.json"))),
    writeCollated: (f: string, issue: unknown) => (ours(f), write(join(dir, "issue.collated.json"), issue)),
    readCollated: (f: string) => (ours(f), read(join(dir, "issue.collated.json"))),
    writeMaterial: (f: string, key: string, material: unknown) => {
      ours(f);
      if (!CARD_KEY.test(key)) throw new Error(`not a card key: ${key}`);
      write(join(dir, "material", `${key}.json`), material);
    },
    readMaterial: (f: string, key: string) => (ours(f), CARD_KEY.test(key) ? read(join(dir, "material", `${key}.json`)) : null),
    writeRegistryInput: (f: string, input: unknown) => (ours(f), write(join(dir, "registry-input.json"), input)),
    readRegistryInput: (f: string) => (ours(f), read(join(dir, "registry-input.json"))),
    // A staged make's kept verdicts, its own until a promote copies them up; the weekend's promoted ones are read
    // through readVerdicts, never redirected, for a draft gives the promoted make's verdicts again as any make does.
    writeVerdicts: (f: string, kept: unknown) => (ours(f), write(join(dir, "verdicts.json"), kept)),
    readStagedVerdicts: (f: string) => (ours(f), read(join(dir, "verdicts.json"))),
    imagePath: (f: string, id: string, folder = "images") => {
      ours(f);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`not a happening id: ${id}`);
      const into = join(dir, folder.replace(/\.degraded$/, ""));
      mkdirSync(into, { recursive: true, mode: 0o700 });
      return join(into, `${id}.jpg`);
    },
  };
  return new Proxy(files, {
    get(target, key) {
      if (typeof key === "string" && key in outputs) return outputs[key];
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/**
 * The card's image model (plan 0860600): the cheapest Gemini model that does
 * collation's plain edits and drawings. Not the block's model, which answers
 * in words.
 */
export const IMAGE_MODEL = "gemini-2.5-flash-image";

/** The image model a make draws and edits on (plan 8413cf9): the block's `models.image`, else IMAGE_MODEL. */
export const imageModelOf = (models: BmoretgifConfig["models"] | undefined): string => models?.image?.model ?? IMAGE_MODEL;

/** Collation's model calls think as the front page's do. */
export const COLLATE_THINKING_BUDGET = 1_024;
/** The check pass's model and thinking (plan 7664a3f): Flash, a card at a time, verified against its own material. */
export const CHECK_MODEL = "gemini-2.5-flash";
export const CHECK_THINKING_BUDGET = 1_024;
/** A source's states that are no fault of the read: noted at info, not warned. */
const QUIET_STATES: ReadonlySet<string> = new Set(["skipped", "empty"]);

/** A model a structured stage is asked on (plan cd0de70): Gemini on the front page's key, or an OpenAI-compatible endpoint. */
export type StageEndpoint = { provider: "gemini" | "openai-compatible"; model: string; baseUrl?: string; key?: string };

/** The structured stages the config may route, and their Gemini model and thinking when it does not. */
export type StructuredStage = "ask" | "check" | "describe";

/** A stage's endpoints from the config, the first and its fallback; Gemini on `geminiModel` when the config names none. */
export function stageEndpoints(config: BmoretgifStageModel | undefined, geminiModel: string): StageEndpoint[] {
  if (!config) return [{ provider: "gemini", model: geminiModel }];
  const of = (model: Omit<BmoretgifStageModel, "fallback">, from: StageEndpoint | null): StageEndpoint =>
    model.provider === "gemini"
      ? { provider: "gemini", model: model.model }
      : {
          provider: "openai-compatible",
          model: model.model,
          baseUrl: model.base_url ?? (from?.provider === "openai-compatible" ? from.baseUrl : undefined),
          key: model.key ?? (from?.provider === "openai-compatible" ? from.key : undefined),
        };
  const first = of(config, null);
  return config.fallback ? [first, of(config.fallback, first)] : [first];
}

/** What one stage on one model spent in a make (plan cd0de70): its calls, those that failed, tokens, latency. */
export type ModelSpend = { calls: number; failed: number; fallbacks: number; promptTokens: number; outputTokens: number; thinkingTokens: number; latencyMs: number; schemaRetries: number };

/** A make's model calls, per stage and model, "check openai-compatible openai/gpt-6-luna": the run's counts.modelUsage. */
export class ModelTally {
  readonly #by: Record<string, ModelSpend> = {};

  add(stage: string, endpoint: Pick<StageEndpoint, "provider" | "model">, spent: { usage?: Partial<ModelUsage> | null; latencyMs: number; schemaRetries?: number; failed?: boolean; fallback?: boolean }): void {
    const row = (this.#by[`${stage} ${endpoint.provider} ${endpoint.model}`] ??= { calls: 0, failed: 0, fallbacks: 0, promptTokens: 0, outputTokens: 0, thinkingTokens: 0, latencyMs: 0, schemaRetries: 0 });
    row.calls += 1;
    if (spent.failed) row.failed += 1;
    if (spent.fallback) row.fallbacks += 1;
    row.promptTokens += spent.usage?.promptTokens ?? 0;
    row.outputTokens += spent.usage?.outputTokens ?? 0;
    row.thinkingTokens += spent.usage?.thinkingTokens ?? 0;
    row.latencyMs += spent.latencyMs;
    row.schemaRetries += spent.schemaRetries ?? 0;
  }

  get counts(): Record<string, ModelSpend> {
    return structuredClone(this.#by);
  }
}

/** A refusal a fallback is tried for: billing, permission or quota, as ModelRefusals reads them. */
export const isRefusal = (error: unknown): boolean => /\bHTTP (?:402|403|429)\b/.test((error as Error)?.message ?? "");

/** No answer came back, a timeout or unreachable (run 50's blurb timeout): what a grounded call is asked once more for. */
const isNetwork = (error: unknown): boolean => ["timeout", "unreachable"].includes(refusalClass((error as Error)?.message ?? ""));

/**
 * A failure in passing a fallback is tried for too (the manager's rulings on run 50's collation 502): an HTTP 5xx
 * answer, or no answer at all, a timeout or unreachable, as refusalClass reads them; what describe retries on too.
 */
export const isTransient = (error: unknown): boolean => /^5\d\d$/.test(refusalClass((error as Error)?.message ?? "")) || isNetwork(error);

/** How much of a failed call's words its daemon line keeps (the manager's ruling, 2 November). */
export const FAILED_WORDS = 120;

type StructuredCall = { system: string; user: string; schema: object; images?: { mimeType: string; base64: string }[] };
type StructuredAnswer = { json: unknown; usage: ModelUsage; latencyMs: number; schemaRetries: number };

/**
 * One structured call on one endpoint (plan cd0de70): Gemini with its thinking budget, or the OpenAI-compatible
 * endpoint with its key resolved by reference. What `bake` asks too.
 */
export async function askEndpoint(
  deps: Pick<CapturingDeps, "call" | "callCompatible">,
  endpoint: StageEndpoint,
  keys: { gemini: () => Promise<string>; resolve: (ref: string) => Promise<string> },
  thinkingBudget: number,
  call: StructuredCall,
): Promise<StructuredAnswer> {
  if (endpoint.provider === "openai-compatible") {
    if (!endpoint.baseUrl || !endpoint.key) throw new Error(`${endpoint.model} names no base_url or key`);
    return (deps.callCompatible ?? callOpenAICompatible)({ baseUrl: endpoint.baseUrl, apiKey: await keys.resolve(endpoint.key), model: endpoint.model, ...call });
  }
  const answer = await (deps.call ?? callGemini)({ apiKey: await keys.gemini(), model: endpoint.model, thinkingBudget, ...call });
  return { json: answer.json, usage: answer.usage, latencyMs: answer.latencyMs ?? 0, schemaRetries: 0 };
}

/**
 * The models collation is given (and the editable stage's prompt edit, plan
 * 5e5fd44): the block's model for the checked call and the grounded one, the
 * image model for drawing and editing, all on the key `apiKey` resolves.
 *
 * Routed (plan cd0de70): `ask` and `check` go where `routing.models` sends
 * them, an OpenAI-compatible endpoint on its own key, with the fallback tried
 * once when the first is refused or fails in passing (isTransient); `describe`
 * (grounded, asked once more when no answer came) and `image` stay on Gemini.
 * Every call that is made is told to `routing.tally`, and each one that fails
 * to `routing.log` as one line. A grounded answer's cited redirects are resolved
 * before it is kept (citedPages), each one request through `locate`, and added up in `routing.pages`.
 */
export function bmoretgifModels(
  deps: Pick<CapturingDeps, "call" | "callImage" | "callGrounded" | "callCompatible" | "locate">,
  model: string,
  apiKey: () => Promise<string>,
  routing: { models?: BmoretgifConfig["models"]; resolve?: (ref: string) => Promise<string>; tally?: ModelTally; pages?: CitedPages; log?: Pick<Logger, "warn"> } = {},
): { ask: Ask; image: NonNullable<CollateDeps["image"]>; describe: NonNullable<CollateDeps["describe"]>; check: NonNullable<CollateDeps["check"]>; write?: Ask } {
  const resolved = new Map<string, Promise<string>>();
  const keys = {
    gemini: apiKey,
    resolve: (ref: string) => {
      if (!routing.resolve) return Promise.reject(new Error(`no secrets to resolve ${ref} with`));
      let key = resolved.get(ref);
      if (!key) resolved.set(ref, (key = routing.resolve(ref)));
      return key;
    },
  };
  // One daemon line per failed call (run 50: two failures the log never named): the stage, the model, the class, the words' start.
  const failed = (stage: string, model: string, error: unknown) => {
    const said = (error as Error)?.message ?? String(error);
    const status = refusalClass(said);
    routing.log?.warn({ stage, model, status, said: said.slice(0, FAILED_WORDS) }, `bmoreTGIF ${stage} call on ${model} failed: ${status}`);
  };
  const structured = async (stage: StructuredStage, endpoints: StageEndpoint[], thinkingBudget: number, call: StructuredCall): Promise<StructuredAnswer> => {
    const [first, fallback] = endpoints as [StageEndpoint, StageEndpoint | undefined];
    const timed = async (endpoint: StageEndpoint, isFallback: boolean) => {
      const started = Date.now();
      try {
        const answer = await askEndpoint(deps, endpoint, keys, thinkingBudget, call);
        routing.tally?.add(stage, endpoint, { usage: answer.usage, latencyMs: answer.latencyMs, schemaRetries: answer.schemaRetries, fallback: isFallback });
        return answer;
      } catch (error) {
        const spent = error as { usage?: ModelUsage; latencyMs?: number };
        routing.tally?.add(stage, endpoint, { usage: spent.usage ?? null, latencyMs: spent.latencyMs ?? Date.now() - started, failed: true, fallback: isFallback });
        failed(stage, endpoint.model, error);
        throw error;
      }
    };
    try {
      return await timed(first, false);
    } catch (error) {
      if (!fallback || !(isRefusal(error) || isTransient(error))) throw error;
      try {
        return await timed(fallback, true);
      } catch (again) {
        // The fallback's own words first, which ModelRefusals reads; then why it was asked.
        throw new ModelError(`${(again as Error).message}; asked after ${first.model} was refused: ${(error as Error).message}`, again instanceof ModelError && again.network);
      }
    }
  };
  const askOn = stageEndpoints(routing.models?.ask, model);
  const imageOn = imageModelOf(routing.models);
  const checkOn = stageEndpoints(routing.models?.check, CHECK_MODEL);
  const writeOn = routing.models?.describe ? stageEndpoints(routing.models.describe, model) : null;
  const gemini = async <T>(stage: string, on: string, run: () => Promise<T & { usage?: Partial<ModelUsage> }>): Promise<T> => {
    const started = Date.now();
    try {
      const answer = await run();
      routing.tally?.add(stage, { provider: "gemini", model: on }, { usage: answer?.usage ?? null, latencyMs: Date.now() - started });
      return answer;
    } catch (error) {
      routing.tally?.add(stage, { provider: "gemini", model: on }, { latencyMs: Date.now() - started, failed: true });
      failed(stage, on, error);
      throw error;
    }
  };
  return {
    ask: async ({ system, user, schema, images }) => (await structured("ask", askOn, COLLATE_THINKING_BUDGET, { system, user, schema, ...(images ? { images } : {}) })).json,
    ...(writeOn ? { write: (async ({ system, user, schema, images }) => (await structured("describe", writeOn, COLLATE_THINKING_BUDGET, { system, user, schema, ...(images ? { images } : {}) })).json) as Ask } : {}),
    image: async (call) => gemini("image", imageOn, async () => (deps.callImage ?? callGeminiImage)({ apiKey: await apiKey(), model: imageOn, ...call })),
    describe: async (call) => {
      const grounded = () => gemini("describe", model, async () => (deps.callGrounded ?? callGeminiGrounded)({ apiKey: await apiKey(), model, ...call }));
      // Asked once more when no answer came (the manager's ruling on run 50's blurb timeout); a refusal or an answer is not.
      const answer = await grounded().catch((error: unknown) => {
        if (!isNetwork(error)) throw error;
        return grounded().catch((again: unknown) => {
          throw again instanceof ModelError ? new ModelError(`${again.message}, after one retry`, again.network) : again;
        });
      });
      const placed = await citedPages(answer, deps.locate ?? trackerDestination);
      if (routing.pages) {
        routing.pages.resolved += placed.pages.resolved;
        routing.pages.unresolved += placed.pages.unresolved;
        routing.pages.skipped += placed.pages.skipped;
      }
      return placed;
    },
    /**
     * The check pass's call (plan 7664a3f, worker two's 0863f6e): structured,
     * on CHECK_MODEL with a 1024-token thinking budget unless the config
     * routes it, its usage answered so the pass's cost is counted.
     */
    check: async ({ system, user, schema, images }) => {
      const answer = await structured("check", checkOn, CHECK_THINKING_BUDGET, { system, user, schema, ...(images ? { images } : {}) });
      return { json: answer.json, usage: { promptTokens: answer.usage.promptTokens, outputTokens: answer.usage.outputTokens, thinkingTokens: answer.usage.thinkingTokens } };
    },
  };
}

/** The checked call alone, on the block's model and a key resolved once: what distilling the notes asks (plan d6a7a5f). */
export function bmoretgifAsk(deps: Pick<CapturingDeps, "config" | "secrets" | "call" | "callCompatible">): Ask {
  const config = deps.config();
  const block = config.bmoretgif;
  if (!block) throw new Error("there is no bmoretgif block in the config");
  let key: Promise<string> | null = null;
  return bmoretgifModels(deps, block.model, () => (key ??= geminiKey(config, deps.secrets)), { models: block.models, resolve: (ref) => deps.secrets.resolve(ref) }).ask;
}

/**
 * What one prompt edit of a card is given (worker two's applyCardPrompt): the
 * models as an assembly has them, the anonymous profile's re-encoder, and the
 * Friday's files; and the check pass's call, for finishing pictures. `close`
 * releases the re-encoder; call it when done.
 */
export function cardPromptDeps(
  deps: Pick<CapturingDeps, "registry" | "files" | "config" | "secrets" | "call" | "callImage" | "callGrounded" | "callCompatible" | "reencoder">,
  friday: string,
): { deps: CardPromptDeps; check: NonNullable<CollateDeps["check"]>; close: () => Promise<void> } {
  const config = deps.config();
  const block = config.bmoretgif;
  if (!block) throw new Error("there is no bmoretgif block in the config");
  let key: Promise<string> | null = null;
  const apiKey = () => (key ??= geminiKey(config, deps.secrets));
  const { ask, image, check } = bmoretgifModels(deps, block.model, apiKey, { models: block.models, resolve: (ref) => deps.secrets.resolve(ref) });
  const reencoder = (deps.reencoder ?? (() => chromeReencoder(deps.registry, "anon")))();
  // `check` beside the prompt edit's deps: finishing pictures re-checks the cards it changed (ab33d9b); a prompt edit is not checked.
  return { deps: { ask, image, reencode: reencoder.reencode, files: deps.files, friday }, check, close: () => reencoder.close() };
}

export function capturingAssemble(deps: CapturingDeps): Assemble {
  return async (weekend, options) => {
    const startedAt = new Date().toISOString();
    const config = deps.config();
    const block = config.bmoretgif;
    if (!block) throw new Error("there is no bmoretgif block in the config");
    // The run's sources (plan 289b728): the asked ones, in the block's order, or all of them.
    const asked = options?.sources ? new Set(options.sources) : null;
    const chosen = asked ? block.sources.filter((source) => asked.has(source.id)) : block.sources;
    const draft = options?.draft ?? null;
    /**
     * Staged (plan 769d35a): a make's outputs go under <friday>/drafts/<run id>/,
     * a draft's and a full make's alike; a full make then makes itself the issue
     * unless it is set aside. Without a run id (a caller that is not the
     * runner), the weekend's own files, as before.
     */
    const stage = options?.runId ?? draft;
    // Resolved once, at the first call that needs it: a hop, or a page's extraction.
    let key: Promise<string> | null = null;
    const apiKey = () => (key ??= geminiKey(config, deps.secrets));
    /**
     * A recording make (plan ae7e658): no model call without a kept answer. No hop is chosen and no page extracted
     * (a source whose listings are not kept is carried, as one not re-read is); collation answers from kept answers
     * only; and the make is set aside, never the issue.
     */
    const keptOnly = options?.kept === "only";
    let chooser: HopChooser | null = null;
    const chooseHop: HopChooser = async (input) => {
      if (keptOnly) throw new Error("a kept-only make chooses no hop");
      chooser ??= (deps.chooser ?? geminiHopChooser)({ apiKey: await apiKey(), model: block.model });
      return chooser(input);
    };
    const capture = deps.capture ?? captureTgifSource;
    const extract = deps.extract ?? extractListings;
    const counts: Record<string, number | boolean | string | Record<string, ModelSpend> | Record<string, string>> & { read: number; walled: number; failed: number; skipped: number; empty: number; carried: number; reused: number; listingsReused: number; extracted: number; listed: number } = {
      sources: chosen.length,
      read: 0,
      walled: 0,
      failed: 0,
      skipped: 0,
      empty: 0,
      // Sources not re-read whose earlier listings this make carries (plan 316f530): covered, as a read is.
      carried: 0,
      extracted: 0,
      listed: 0,
      // A newsletter's tracker links unwrapped, and those dropped (0e1b226): summed over the run's captures.
      trackersResolved: 0,
      trackersFailed: 0,
      // A capture taken as it was, under 12 h old (plan 289b728), and its listings with it when made from it.
      reused: 0,
      listingsReused: 0,
    };
    const inputs: CollateInput[] = [];
    /** Pictures written per source, the last page's: a hop replaces the seed's. */
    const pictured = new Map<string, number>();
    /**
     * The reader capture is given, per source: the assembly's own levers, and
     * on an extracting read the page's numbered pictures, written beside it.
     */
    const readerFor = (sourceId: string): typeof readAsOperator => async (registry, profileId, url, settle, options = {}) => {
      const wantPictures = Boolean(deps.writePictures && options.extract && !options.pictures);
      const envelope = await (deps.read ?? readForAssembly)(registry, profileId, url, settle, wantPictures ? { ...options, pictures: CAPTURE_PICTURES } : options);
      // The internal fields ride on the success envelope, as `extracted` does (see capture.ts).
      const pictures = (envelope as unknown as { pictures?: PagePicture[] }).pictures;
      if (wantPictures && "ok" in envelope && envelope.ok && pictures) {
        deps.writePictures!(weekend.fri, sourceId, pictures);
        pictured.set(sourceId, pictures.filter((picture) => picture.n > 0).length);
      }
      return envelope;
    };
    options?.progress?.("read", 0, chosen.length);
    for (const [done, source] of chosen.entries()) {
      if (done > 0) options?.progress?.("read", done, chosen.length);
      // "empty" (plan 820a2ca): read, and nothing for this weekend there; not a failed read.
      let state: "ok" | "walled" | "failed" | "skipped" | "empty";
      let reason: string | null;
      let captured: Awaited<ReturnType<typeof captureTgifSource>>["capture"] = null;
      let reusedCapture = false;
      try {
        // Every make re-reads its sources (plan 40e2dc3): no capture reused by its age (worker two's 0f99b9d).
        const captureDeps: Parameters<typeof captureTgifSource>[0] = {
          fresh: true,
          registry: deps.registry,
          files: deps.files,
          nav: deps.nav,
          chooseHop,
          timeZone: block.timezone,
          read: readerFor(source.id),
          // A newsletter's mail, through the owner's gog token, as the route reads it.
          newsletters: (id, days) => (deps.newsletters ?? newsletters)(id, days, { config: deps.config, store: deps.registry.store }),
          // A JSON feed's events from a host another source reads are that source's to give (json-feed.ts).
          ...(source.kind === "json" ? { readElsewhere: hostsReadElsewhere(block.sources, source.id) } : {}),
        };
        const outcome = await capture(captureDeps, source, weekend);
        state = outcome.state;
        reason = outcome.reason;
        captured = outcome.capture;
        reusedCapture = outcome.reused === true;
        if (reusedCapture) counts.reused += 1;
        const trackers = captured && "trackers" in captured ? captured.trackers : undefined;
        if (trackers) {
          counts.trackersResolved = Number(counts.trackersResolved) + trackers.resolved;
          counts.trackersFailed = Number(counts.trackersFailed) + trackers.failed;
        }
      } catch (error) {
        state = "failed";
        reason = (error as Error).message;
      }
      if (state === "ok") counts.read += 1;
      else counts[state] += 1;
      const captureState = state;
      let listings: ListingsFile | null = null;
      if (state === "ok" && captured) {
        try {
          /**
           * A capture whose content is unchanged since its listings were made
           * keeps them (plans 289b728, 40e2dc3): its hash is kept beside
           * them, and a re-read page that says the same skips the extraction.
           * The source's `pictures: under` is part of the key (the manager's ruling): a setting changed is
           * one re-extraction, never a wait for the page to change.
           * The model's answer is what is kept, not the code's judgment of it (the manager's ruling on run 44): a kept
           * file is judged again by today's rules and written back, and a page's file that keeps no answer is
           * extracted again, once (a kept-only make, which extracts nothing, keeps it as it is).
           */
          const hash = `${captureHash(captured)}${source.pictures === "under" ? ":pictures-under" : ""}${source.render === "late" ? ":render-late" : ""}`;
          const kept = deps.files.readListings(weekend.fri, source.id) as (ListingsFile & { captureHash?: string }) | null;
          const again = kept && kept.captureHash === hash ? judgedAgain(kept, captured, weekend, { ...(source.pictures === "under" ? { picturesUnder: true } : {}), ...(source.lists === "own" ? { listsOwn: true } : {}) }) : null;
          if (again) {
            listings = again;
            deps.files.writeListings(weekend.fri, { ...again, captureHash: hash } as ListingsFile);
            counts.listingsReused += 1;
          } else if (kept && kept.captureHash === hash && keptOnly) {
            listings = kept;
            counts.listingsReused += 1;
          } else if (keptOnly && captured.kind !== "gcal" && captured.kind !== "json") {
            throw new Error("a kept-only make extracts nothing");
          } else {
            listings = await extract(captured, weekend, {
              // A calendar's listings need no model, and so no key; a JSON feed's are a calendar's.
              apiKey: captured.kind === "gcal" || captured.kind === "json" ? "" : await apiKey(),
              model: block.model,
              ...(source.pictures === "under" ? { picturesUnder: true } : {}),
              ...(source.lists === "own" ? { listsOwn: true } : {}),
            });
            deps.files.writeListings(weekend.fri, { ...listings, captureHash: hash } as ListingsFile);
            counts.extracted += 1;
          }
          counts.listed += listings.listings.length;
        } catch (error) {
          state = "failed";
          reason = `read, but its listings could not be extracted: ${(error as Error).message}`;
        }
      }
      inputs.push({ source, state: captureState, listings });
      if (state !== "ok") {
        deps.registry.record({
          level: QUIET_STATES.has(state) ? "info" : "warn",
          type: "bmoretgif.source",
          msg: `${weekend.fri} ${source.id}: ${state}${reason ? `: ${reason}` : ""}`,
        });
      }
    }

    options?.progress?.("read", chosen.length, chosen.length);

    /**
     * Degraded (plan 65eb0a4): fewer sources covered than the weekend's last ok
     * run. Collated all the same, staged for the owner to see, and never
     * promoted (plan 769d35a); issue.json and the mirror keep the good issue.
     * A source read and found empty this weekend counts as read (plan
     * 820a2ca): run 10 was set aside for a newsletter with no article. A run
     * from before `empty` was counted has none.
     */
    // A source not re-read whose earlier listings collation carries is covered (plan 769d35a): collation's own rule (2f7f260).
    const carried = carriedSources(inputs, deps.files, weekend.fri);
    counts.carried = carried.length;
    const lastOk = deps.registry.store.latestOkBmoretgifRun(weekend.fri);
    const covered = (c: Record<string, unknown> | null | undefined) =>
      typeof c?.read === "number" ? c.read + (typeof c.empty === "number" ? c.empty : 0) + (typeof c.carried === "number" ? c.carried : 0) : null;
    // Never more than this make reads: a source unticked, or taken out of the block, is not a source missed.
    const coveredBefore = covered(lastOk?.counts);
    const lastCovered = coveredBefore === null ? null : Math.min(coveredBefore, chosen.length);
    // A draft is compared with nothing: it never replaces the issue (plan d4ec37c).
    const degraded =
      draft === null && lastCovered !== null && counts.read + counts.empty + counts.carried < lastCovered
        ? `read ${counts.read}, ${counts.empty} empty and ${counts.carried} carried${carried.length > 0 ? ` (${carried.join(", ")})` : ""} of ${counts.sources} sources, fewer than run ${lastOk!.id}'s ${lastCovered}`
        : undefined;

    // Each model call watched (plan 2f92b11): a stage refused, or a billing answer, sets the make aside.
    const refusals = new ModelRefusals();
    // Where each stage is asked, and what each model spent (plan cd0de70).
    const tally = new ModelTally();
    const pages: CitedPages = { resolved: 0, unresolved: 0, skipped: 0 };
    const routed = bmoretgifModels(deps, block.model, apiKey, { models: block.models, resolve: (ref) => deps.secrets.resolve(ref), tally, pages, ...(deps.logger ? { log: deps.logger } : {}) });
    const { ask, image, describe, check } = watchedModels(routed, { ask: "collation", image: "picture", describe: "blurb", check: "check" }, refusals);
    counts.pagePictures = [...pictured.values()].reduce((sum, n) => sum + n, 0);
    const reencoder = (deps.reencoder ?? (() => chromeReencoder(deps.registry, "anon")))();
    try {
      /**
       * A draft (plan d4ec37c) leaves the registry and the Friday's edits alone;
       * a staged full make (plan 769d35a) reads the edits as a full run does but
       * keeps its registry input for its promote (`staged`, worker two's, on
       * this wider type until it lands). Both write through the staging files.
       * Nothing rides as `degraded` any more: a make set aside simply is not
       * promoted.
       */
      const collateDeps: CollateDeps & {
        degraded?: boolean;
        draft?: number | null;
        staged?: boolean;
        pictures?: "now" | "later";
        progress?: AssembleOptions["progress"];
        /** The curator rank (plan 70d0de9): the make's curator order, for worker two's rank rule, on this wider type until it lands. */
        curatorRank?: readonly string[];
        /** The owner's starred sources (29 October 2026), for worker two's use, on this wider type until it lands. */
        starredSources?: readonly string[];
      } = {
        degraded: false,
        ...(options?.curatorRank ? { curatorRank: options.curatorRank } : {}),
        ...(options?.starredSources ? { starredSources: options.starredSources } : {}),
        staged: stage !== null && draft === null,
        // Model outputs are reused while their material is unchanged (plan 40e2dc3): collation is never fresh.
        progress: options?.progress,
        draft,
        pictures: options?.pictures ?? "now",
        ...(keptOnly ? { kept: "only" as const } : {}),
        registry: deps.registry,
        files: stage !== null ? draftFiles(deps.files, weekend.fri, stage) : deps.files,
        ask,
        reencode: reencoder.reencode,
        read: deps.read ?? readForAssembly,
        // What the registry has seen from a site: de-duplication's and the standing judgment's history.
        history: historyFromStore(deps.registry.store),
        venueHistory: venueHistoryFromStore(deps.registry.store),
        /**
         * The image model and the grounded description (plan a73f502: never
         * passed until now, so issue 9 drew, edited and grounded nothing), on
         * the front page's key, resolved once.
         */
        image,
        // Whose declines collation's memory honours (plan 8413cf9).
        imageModel: imageModelOf(block.models),
        describe,
        // The writer, unwatched: refused, the grounded call writes instead (card 9), so no make is set aside by it.
        ...(routed.write ? { write: routed.write } : {}),
        // The check pass on its own model, its tokens counted (0863f6e).
        check,
        // Each happening's place: its Maps link and the city test, through the block's Places key (null without it).
        place: (name, address) => (deps.placeLookup ?? placeLookup)(name, address, { store: deps.registry.store, config: deps.config, secrets: deps.secrets }),
        // The own-page hunt through the owner's Chrome (2 November), each call a read of the day's 5,000; none
        // without a browse block, or once the hour's or the day's reads are spent.
        browse: (request) => {
          const runner = deps.registry.browse;
          if (!runner) return null;
          const pacer = deps.registry.enginePacer("anon", `${BMORETGIF_CADENCE.key}:fetch`, BMORETGIF_CADENCE.fetch);
          // Card V5: `nextAllowedAt` leaves the hold out; where `anon` is another node's, nothing runs here.
          if (pacer.blockedUntil(Date.now()) !== null || pacer.nextAllowedAt() > Date.now()) return null;
          pacer.record();
          return runner.run(request);
        },
        // The own-page, performer and start-time searches on the subscription (5 November): the runner's search mode,
        // its answer in the grounded call's shape (web-search.ts), each call a read of the day's 5,000 as a browse
        // call is; none without a browse block, or once they are spent, and then the grounded call answers.
        search: (call) => {
          const runner = deps.registry.browse;
          if (!runner) return null;
          const pacer = deps.registry.enginePacer("anon", `${BMORETGIF_CADENCE.key}:fetch`, BMORETGIF_CADENCE.fetch);
          if (pacer.blockedUntil(Date.now()) !== null || pacer.nextAllowedAt() > Date.now()) return null;
          const running = runner.run(searchRequest(call));
          if (!running) return null;
          pacer.record();
          return running.then(searchedAnswer);
        },
      };
      const outcome = await (deps.collate ?? collate)(collateDeps, weekend, inputs);
      Object.assign(counts, outcome.counts);
    } finally {
      await reencoder.close();
    }
    // The run's challenge cost (plan 65eb0a4): every challenge on a source profile since it began, and the first one's host.
    const profiles = new Set(chosen.map((source) => source.profile));
    const challenged = deps.registry.store.challengesSince(startedAt).filter((challenge) => profiles.has(challenge.profile));
    counts.challenges = challenged.length;
    if (challenged[0]) {
      try {
        counts.firstChallengedHost = new URL(challenged[0].url).hostname;
      } catch {
        counts.firstChallengedHost = challenged[0].url.slice(0, 100);
      }
    }
    // What the make read (plan 769d35a): the anon reads its cadence counted since it began, and those it refused.
    const readsMade = deps.registry.store.pacerHistory(`anon:${BMORETGIF_CADENCE.key}:fetch`, Date.parse(startedAt)).length;
    const readsRefused = refusedReads(counts);
    counts.readsMade = readsMade;
    counts.readsRefused = readsRefused;
    counts.readsAttempted = readsMade + readsRefused;
    // What the model refused (plan 2f92b11): by stage and status, and said once a run when it sets a make aside.
    counts.modelRefusals = refusals.tally;
    if (Object.keys(refusals.first).length > 0) counts.modelRefusalFirst = refusals.first;
    counts.modelUsage = tally.counts;
    // Each grounded answer's cited redirects, resolved to the page once (one request each), and those that would not.
    counts.citedPagesResolved = pages.resolved;
    counts.citedPagesUnresolved = pages.unresolved;
    counts.citedNotPages = pages.skipped;
    // A recording make's unanswered calls were not refused, only not made: its own reason says so.
    const refused = keptOnly ? undefined : modelSetAside(counts, refusals);
    if (refused) {
      // The key as resolved, if it was: a link that holds it is never said.
      const asked = key as Promise<string> | null;
      const resolved = asked ? await asked.catch(() => null) : null;
      const link = refusals.billing?.link && !(resolved && refusals.billing.link.includes(resolved)) ? refusals.billing.link : null;
      deps.registry.record({
        level: "warn",
        type: "bmoretgif.model_refused",
        msg: `${weekend.fri}${options?.runId ? ` (run ${options.runId})` : ""}: ${refused}; refused: ${refusals.tally || "none thrown"}${link ? `; the project: ${link}` : ""}`,
      });
    }
    if (draft !== null) return { counts };
    counts.full = true;
    const paced = readsRefused > PACED_SHARE * (readsMade + readsRefused) ? `paced: the day's read budget is spent (${readsRefused} reads refused)` : undefined;
    // A recording make is never the issue, however many of its calls were kept (plan ae7e658).
    const recording = keptOnly ? `kept only: ${n(counts.outputsUnkept)} model call${n(counts.outputsUnkept) === 1 ? "" : "s"} not made` : undefined;
    const setAside = [degraded, paced, refused, recording].filter(Boolean).join("; ") || undefined;
    if (stage !== null) {
      // Set aside: its staging stays where it is; the issue, its pictures and the registry are untouched.
      if (!setAside) {
        const promoted = promoteMake({ store: deps.registry.store, files: deps.files }, weekend.fri, stage);
        if (promoted.registryHappenings !== null) counts.registryHappenings = promoted.registryHappenings;
        // The promote's write, counted as a make's own write is: listings replaced, listings deleted, rows left with none.
        for (const key of ["registryListings", "registryDeleted", "registryOrphans"] as const) if (promoted[key] !== undefined) counts[key] = promoted[key]!;
        counts.promoted = true;
      }
      const issueRun = setAside ? deps.registry.store.latestOkBmoretgifRun(weekend.fri)?.id : stage;
      counts.makesCleaned = cleanMakes(deps.registry.store, deps.files.root, weekend.fri, [stage, ...(issueRun ? [issueRun] : [])]);
    }
    return setAside ? { counts, degraded: setAside } : { counts };
  };
}
