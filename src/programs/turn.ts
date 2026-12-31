/**
 * One program turn (program seats, plan 09565ab; contract §4 to §6, §11, §12): validate the request against the surface's
 * catalog, wait for a slot, make the turn's folder, build the child's environment from the allowlist, start the program
 * with the prompt on stdin, read its lines as they come, stop it at the deadline, on a cancel, or the moment it would spend
 * beyond the plan, and answer in the contract's one form. What it records holds settings, sizes and the program's step names:
 * never the prompt, never the answer's text.
 */
import { kindOf } from "../seats/files.ts";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { guardedSpawn as nodeSpawn } from "../spawn-guard.ts";
import type { Boxed, TurnBox } from "./codex-box.ts";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join, relative } from "node:path";
import type { EventLevel } from "../api/status.ts";
import type { ProgramSurfaceState, ProgramTurnEnd, ProgramTurnStart, UnkeptTurn } from "../store/index.ts";
import { buildChildEnv } from "./env.ts";
import { openGate, type Gate } from "./gate.ts";
import { ARTIFACT_MAX_FILES, inboxPath, listArtifacts, PROGRAM_TURN_MAX_BYTES, programFileCap, makeTurnFolder, removeTurnFolder, sweepTurnFolders, unnamedRoot, writeInboxFile, type TurnFolder } from "./folder.ts";
import { connectorsFor } from "./claude-code.ts";
import type { CodexSwitches } from "./codex.ts";
import { FOLDER_STAYS, Kept, removeCopy } from "./keep.ts";
import { PoolBusy, type ProgramPool } from "./pool.ts";
import { stderrTail } from "./redact.ts";
import { splitReportedModel } from "./catalog.ts";
import { IMAGE_MIMES, isAudioFile, isMediaFile, mediaFilesNote, renderFiles, renderShown, renderInput, type Adapter, type AudioRoute, type By, type Connector, type ProgramLimitWindow, type ProgramRequest, type SurfaceCatalog, type TraceItem, type TurnResult } from "./types.ts";
import { host } from "../host/index.ts";

/** A turn with no deadline of its own is given this long, the wait for a slot inside it. */
export const DEFAULT_DEADLINE_MS = 30 * 60_000;
/** How often a running turn looks at whether its caller cancelled it. */
export const CANCEL_LOOK_MS = 2_000;
const STORE_TRACE_CAP = 200;
const STDERR_KEPT = 16_000;

/** The part of the store a turn writes to. */
export interface ProgramStore {
  startProgramTurn(turn: ProgramTurnStart, at?: Date): number;
  finishProgramTurn(id: number, end: ProgramTurnEnd, at?: Date): void;
  programSurface(surface: string): ProgramSurfaceState | null;
  /** Card ML1 (contract program-seats §30): a model refused as unknown or not on the plan, kept across a restart; absent in a test's store that keeps none. */
  noteLevelRefused?(surface: string, model: string, reason: "unknown_model" | "not_on_plan", version: string | null, at: Date): void;
  /** Card ML1: the models of a surface refused while the program was at `version`. */
  levelRefused?(surface: string, version: string | null): { model: string; reason: string; at: string }[];
  setProgramSurface(state: Omit<ProgramSurfaceState, "updatedAt">, at?: Date): void;
  /** Contract §37: a `keep: false` turn is marked from its start until what it leaves is removed, for a daemon that stops in the middle; absent in a test's store that keeps no marks. */
  markUnkept?(turnId: number, way: UnkeptTurn["way"], session?: string | null): void;
  dropUnkept?(turnId: number): void;
}

export interface TurnDeps {
  store: ProgramStore;
  pool: ProgramPool;
  /** `<DATA_DIR>/program-work`. */
  root: string;
  /** `<DATA_DIR>`, for a program's own app data placed on the data disk (antigravity's `agy-app-data`). */
  dataDir?: string;
  /** The daemon's environment, for the allowlist. */
  env: () => Readonly<Record<string, string | undefined>>;
  adapter: (surface: string) => Adapter | undefined;
  /** The surface's program, by the config's path or the install. */
  binary: (surface: string) => string;
  catalog: (surface: string) => SurfaceCatalog | null;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  /** One of a request's files from bloomwinnow's outbox. */
  fetchFile?: (requestId: string, claim: { n: number; path: string; bytes: number }) => Promise<Buffer>;
  /**
   * One of a request's files from the outbox, streamed to `dest` (0600) rather than held in memory: its length and sha256 as
   * written. Used when present, so a 400 MB file never sits in the daemon's memory; it removes its own partial file on a
   * failure, and the turn removes it on a mismatch.
   */
  fetchFileTo?: (requestId: string, claim: { n: number; path: string; bytes: number }, dest: string) => Promise<{ bytes: number; sha256: string }>;
  /** The MCP servers configured on the mini, by name, for the names asked; null if one is not there. Values are never printed. */
  mcpServers?: (names: string[]) => Record<string, unknown> | null;
  /** Card CO1: the connectors the config names for claude-code, read live; absent, none. */
  connectors?: () => readonly Connector[] | undefined;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  /** The plan's windows a program reported while running (card D2 widened): numbers and words of ours, never its text. Never fatal. */
  limits?: (surface: string, windows: readonly ProgramLimitWindow[], at: Date) => void;
  now?: () => number;
  /** The folder of a program's own home (an adapter's `ownHomeEnv`), by surface; made 0700 when a turn starts. */
  ownHome?: (surface: string) => string | undefined;
  /** The model a request naming no model and no effort runs on this surface (config `default_model`), or undefined. */
  defaultModel?: (surface: string) => string | undefined;
  /** The switches of the installed version of a program marked `switched`; null where they can't be known, and for a `held` turn also where that version didn't pass the look at such a start. */
  switches?: (surface: string, held: "web" | "sealed" | null) => Promise<CodexSwitches | null>;
  /** In place of an adapter's `box`, for a test. */
  box?: (surface: string, at: TurnBox) => Boxed | null;
  /** A boxed turn wanted its sign-in renewed, which the box doesn't let it do (`Boxed.unrenewed`). */
  unrenewed?: (surface: string) => void;
  /** Before a turn that isn't boxed starts its program: the sign-in is looked at, so that turns side by side don't each renew it (`ProgramService`). */
  lookFirst?: (surface: string, deadlineMs: number) => Promise<void>;
  /** Runs an adapter's `sessionCleanup` (best effort, short timeout); without it nothing is run. */
  runCleanup?: (command: string, args: string[], options: { env: Record<string, string>; cwd: string }) => Promise<unknown>;
  /** Contract §37: ends what a stopped `keep: false` turn still has at work beyond its own process (`Adapter.leaves.outlives`), where no other turn needs it. */
  endWork?: (surface: string) => Promise<unknown>;
  /** Contract §37: starts the program once more and asks it nothing, for what only its own start clears (`Adapter.leaves.untilStart`). False where that didn't happen, or another start or turn of it is under way. */
  startOnce?: (surface: string) => Promise<boolean>;
  /** Card N1: the surface whose turns carrying audio go to a route of their own (hermes's API server), not the program's prompt. */
  audioRoute?: AudioRoute | readonly AudioRoute[];
  /** Card C2: whether this surface's audio goes to Codex Cloud now (the config key is set), which lifts the audio file cap. */
  cloudAudio?: (surface: string) => boolean;
}

const invalid = (detail: string, by: By | null = null, kind?: string): TurnResult => ({ ok: false, error: "invalid", detail, ...(kind ? { kind } : {}), trace: [], by });

/** What is wrong with a request against its surface, or null. */
export function checkRequest(request: ProgramRequest, adapter: Adapter, catalog: SurfaceCatalog | null, options: { cloudAudio?: boolean } = {}): string | null {
  if (!request.input.some((m) => m.role === "user" && m.content.trim())) return "the request has no user message";
  if (adapter.requiresModel && request.model === undefined) return `${adapter.surface} needs a model named`;
  // Card PU6: with a model named, the model's own list (the catalog's) decides which efforts it takes, on every surface (before, our typed list of the surface also had to
  // hold the name, so a new effort that arrived with an update was refused though the catalog listed it). Where the catalog gives the model no list, or no model is named,
  // the surface's typed list stands, as before.
  let ownEfforts = false;
  if (request.model !== undefined) {
    const wrong = adapter.checkModel?.(request.model);
    if (wrong) return wrong;
    // Card PU2: a model our list does not name but the program itself holds (its binary's own names), or may hold (the binary unreadable and the id well formed), goes to the program, which decides; its efforts are then the surface's typed ones.
    const held = catalog?.models.find((m) => m.id === request.model) ?? (catalog?.takesUnlisted?.(request.model) ? { id: request.model } : undefined);
    if (!held) return `${adapter.surface} has no model "${request.model}"`;
    ownEfforts = held.efforts !== undefined;
    if (request.effort !== undefined && held.efforts && !held.efforts.includes(request.effort)) return `${request.model} has no effort "${request.effort}"`;
  }
  if (request.effort !== undefined && !ownEfforts && (request.model === undefined || adapter.surface !== "opencode") && !adapter.efforts.includes(request.effort)) return `${adapter.surface} has no effort "${request.effort}"`;
  // A permission level we do not list is never let through on a guess: a new mode may allow more than the ones we know. It stays refused, and the message names it and what is listed.
  if (request.permission !== undefined && !adapter.permissions.includes(request.permission)) return `${adapter.surface} has no permission level "${request.permission}" (it has ${adapter.permissions.join(", ")}); a level not listed is refused, never guessed`;
  const held = new Set(catalog?.tools.map((t) => t.label) ?? []);
  for (const tool of request.tools) if (!held.has(tool)) return `${adapter.surface} has no tool "${tool}"`;
  if (new Set(request.tools).size !== request.tools.length) return "a tool is named twice";
  // `none` is the empty set (contract §15): it stands alone. On codex it is the read-only sandbox, so another level is a clash.
  if (request.tools.includes("none")) {
    if (request.tools.length > 1) return `"none" means no tools and cannot be combined with another`;
    if (adapter.surface === "codex" && request.permission !== undefined && request.permission !== "read-only") return `"none" on codex is the read-only sandbox; permission "${request.permission}" clashes with it`;
  }
  if (request.files.length > ARTIFACT_MAX_FILES) return `at most ${ARTIFACT_MAX_FILES} files go in a turn`;
  for (const file of request.files) {
    const cap = programFileCap(adapter.surface, file.mime, options);
    if (file.bytes > cap) return `file ${file.n} is over ${cap} bytes`;
  }
  // Contract §20: the claims' own sizes, summed before anything is fetched.
  const total = request.files.reduce((sum, file) => sum + file.bytes, 0);
  if (total > PROGRAM_TURN_MAX_BYTES) return `the files together are ${total} bytes, over the ${PROGRAM_TURN_MAX_BYTES} a turn may hold`;
  return null;
}

/** Card FP1: whether a request's file may go in, as far as the surface's `takes` decides it at the way in: a pdf and any binary file by its exact type, everything else as ever. */
export function documentTaken(file: { mime: string; name: string }, catalog: SurfaceCatalog | null): boolean {
  const kind = kindOf(file.mime);
  if (kind !== "pdf" && (kind !== "binary" || isMediaFile(file))) return true;
  return catalog?.takes?.mimes.includes(file.mime.toLowerCase().split(";")[0]!.trim()) === true;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Contract program-seats §24 (card D1): `by.defaultModel` and `by.defaultEffort`, where the program reported its model; nothing where it did not. */
const defaultNamed = (reported: string | null | undefined, models: readonly { id: string; efforts?: readonly string[] }[] | undefined): Pick<By, "defaultModel" | "defaultEffort"> => {
  if (!reported) return {};
  const { model, effort } = splitReportedModel(reported, models ?? []);
  return { defaultModel: model, defaultEffort: effort };
};

/** Card A1 (contract §25): how long an allowance mark with no reset time from the program stands. */
export const ALLOWANCE_RETRY_MS = 60 * 60_000;

/**
 * When a surface's allowance mark ends, and whether the program named that time. A time the program named (`allowanceUntil`) is its own;
 * with none said, the mark ends 60 minutes after it was set, which a row written before the column reads from its update time. Null where
 * the surface is not marked out.
 */
export function allowanceEnd(state: Pick<ProgramSurfaceState, "allowanceOut" | "allowanceUntil" | "allowanceAt" | "updatedAt"> | null | undefined): { until: string; said: boolean } | null {
  if (!state?.allowanceOut) return null;
  if (state.allowanceUntil) return { until: state.allowanceUntil, said: true };
  const from = Date.parse(state.allowanceAt ?? state.updatedAt);
  return { until: new Date((Number.isFinite(from) ? from : 0) + ALLOWANCE_RETRY_MS).toISOString(), said: false };
}

export async function runProgramTurn(deps: TurnDeps, asked: ProgramRequest): Promise<TurnResult> {
  // Contract §16: a request naming no model and no effort is the harness's own default, `by.default: true`. Where the surface's
  // config names a `default_model` (opencode), that model runs, with no variant; an effort named with no model is not default.
  const byDefault = asked.model === undefined && asked.effort === undefined;
  // Card N1: a request carrying audio to a surface with an audio route names no model: the route's own default runs (the config's may take no audio).
  const audioRoute = asked.files.some((f) => isAudioFile({ mime: f.mime, name: f.name })) ? ([] as AudioRoute[]).concat(deps.audioRoute ?? []).find((r) => r.surface === asked.surface && (r.enabled?.() ?? true)) : undefined;
  const filled = byDefault ? (audioRoute?.defaultModel ?? deps.defaultModel?.(asked.surface)) : undefined;
  const named: ProgramRequest = filled ? { ...asked, model: filled } : asked;
  const now = deps.now ?? Date.now;
  const adapter = deps.adapter(named.surface);
  if (!adapter) return invalid(`there is no surface "${named.surface}"`);
  // Card H1: a bare model name the catalog lists with its vendor (hermes) runs as that listed id, and `by.model` says so.
  const listedAs = named.model !== undefined && adapter.canonicalModel ? adapter.canonicalModel(named.model, deps.catalog(named.surface)?.models.map((m) => m.id) ?? []) : named.model;
  const request: ProgramRequest = listedAs !== undefined && listedAs !== named.model ? { ...named, model: listedAs } : named;
  const problem = checkRequest(request, adapter, deps.catalog(request.surface), { cloudAudio: deps.cloudAudio?.(request.surface) ?? false });
  if (problem) return invalid(problem);
  const by: By = { surface: request.surface, model: request.model ?? null, effort: request.effort ?? null, tools: request.tools, permissions: request.permission ?? "default", ...(byDefault ? { default: true as const } : {}) };

  // Card N1: the audio route takes audio files only, and only a model the Nous catalog says takes audio; nothing is started otherwise.
  if (audioRoute) {
    // Card N1b: a file that is not audio goes beside it where the route can carry it (images, text); the rest is refused, naming it.
    for (const other of request.files.filter((f) => !isAudioFile({ mime: f.mime, name: f.name }))) {
      if (!audioRoute.fileProblem) return invalid(`${request.surface} takes audio alone on the audio route; file ${other.n} is ${other.mime || "of no type"}`, by, "file");
      const problem = audioRoute.fileProblem(other, request.model);
      if (problem?.kind === "file") return invalid(problem.detail, by, "file");
      if (problem) return { ok: false, error: "unavailable", kind: "model", detail: problem.detail, trace: [], by };
    }
    const wrong = audioRoute.modelProblem(request.model);
    if (wrong) return { ok: false, error: "unavailable", kind: "model", detail: wrong, trace: [], by };
  }

  // Card FP1 (contract §31): a document goes in only where this machine's own turn has read its type; the catalog's `takes` says which.
  const untaken = request.files.find((f) => !documentTaken(f, deps.catalog(request.surface)));
  if (untaken) return invalid(`${request.surface} does not take file ${untaken.n} here: ${untaken.mime || "no type"} is not among the types it lists`, by, "file");

  // The last answer said the plan's allowance is out until a time that has not come: nothing is started.
  // Card A1: only a time the program named refuses a request; a 60-minute retry onebrowser computed does not.
  const last = deps.store.programSurface(request.surface);
  const lastEnd = allowanceEnd(last);
  if (last && lastEnd?.said && Date.parse(lastEnd.until) > now()) {
    deps.record({ level: "info", type: "program.allowance", msg: `${request.surface}: answered allowance without a turn; its last answer said out until ${lastEnd.until}` });
    return { ok: false, error: "unavailable", kind: "allowance", detail: "the plan's allowance is out", until: lastEnd.until, trace: [], by };
  }

  const deadlineAt = request.deadlineMs ?? now() + DEFAULT_DEADLINE_MS;
  let slot;
  try {
    slot = await deps.pool.acquire(request.surface, { deadlineAt });
    request.placed?.();
  } catch (error) {
    if (error instanceof PoolBusy) return { ok: false, error: "unavailable", kind: "busy", detail: error.message, retryAfterSec: error.retryAfterSec, trace: [], by };
    throw error;
  }

  const inputChars = request.input.reduce((n, m) => n + m.content.length, 0);
  const rowId = deps.store.startProgramTurn({ requestId: request.requestId, surface: request.surface, model: request.model ?? null, effort: request.effort ?? null, tools: request.tools, permission: request.permission ?? null, inputChars, filesIn: request.files.length }, new Date(now()));
  const startedAt = now();
  deps.record({ level: "info", type: "program.started", msg: `${request.surface} turn started: model ${request.model ?? "default"}, effort ${request.effort ?? "default"}, permission ${request.permission ?? "default"}, ${request.tools.length} tools, ${inputChars} characters in, ${request.files.length} files in` });

  // Contract §37: what a `keep: false` turn leaves is removed before its ending is given back, and `kept` says what couldn't be.
  const kept = request.keep === false ? (request.kept ?? new Kept()) : null;
  const way = audioRoute ? "audio" : "program";
  /** The mark stands after the turn: the next start tries once more. */
  let again = false;
  /** The mark, written or dropped. It is for a stop that may never come, and one that can't be written fails no turn: the store may be closing. */
  const mark = (write: (store: ProgramStore) => void) => {
    try {
      if (kept) write(deps.store);
    } catch {
      /* the turn goes on without it */
    }
  };
  mark((store) => store.markUnkept?.(rowId, way));
  /** Set once the program has started: removes its copy of the conversation, once. */
  let removeLeft: (() => Promise<void>) | null = null;

  let folder: TurnFolder | null = null;
  const dropFolder = (owned: TurnFolder) => {
    removeTurnFolder(owned);
    if (kept && (existsSync(owned.dir) || existsSync(owned.aside))) kept.add(FOLDER_STAYS);
  };
  let gate = null as Gate | null;
  const finish = (result: TurnResult, end: Omit<ProgramTurnEnd, "outcome" | "waitedMs" | "trace" | "usage"> & { outcome?: "ok" | "failed"; usage?: unknown }, env: unknown): TurnResult => {
    // First, so that nothing below can fail and leave it open.
    if (gate) {
      gate.close();
      const { opened, refused } = gate.counts();
      gate = null;
      deps.record({ level: "info", type: "program.gate", msg: `${request.surface}: ${opened} connections opened, ${refused} refused (not a public https address)` });
    }
    const trace = result.trace.map(({ summary: _summary, ...rest }) => rest).slice(0, STORE_TRACE_CAP);
    deps.store.finishProgramTurn(rowId, { outcome: result.ok ? "ok" : "failed", waitedMs: slot.waitedMs, trace, usage: end.usage ?? null, ...end }, new Date(now()));
    // The surface's state, from this answer.
    const before = deps.store.programSurface(request.surface);
    if (result.ok) {
      deps.store.setProgramSurface({ surface: request.surface, allowanceOut: false, allowanceUntil: null, allowanceAt: null, signedOut: false }, new Date(now()));
      // Card PS1: the end of a signed-out stretch is written, as its start is.
      if (before?.signedOut === true) deps.record({ level: "info", type: "program.signed_in", msg: `${request.surface}: signed in again (a turn ended well)` });
    }
    else if (result.error === "unavailable" && result.kind === "allowance") deps.store.setProgramSurface({ surface: request.surface, allowanceOut: true, allowanceUntil: result.until ?? null, allowanceAt: new Date(now()).toISOString(), signedOut: before?.signedOut ?? false }, new Date(now()));
    else if (result.error === "auth_required") deps.store.setProgramSurface({ surface: request.surface, allowanceOut: before?.allowanceOut ?? false, allowanceUntil: before?.allowanceUntil ?? null, allowanceAt: before?.allowanceAt ?? null, signedOut: true }, new Date(now()));
    const words = result.ok ? `finished ${result.finish}, ${result.text.length} characters out, ${result.artifacts.length} artifacts` : `ended ${result.error}${"kind" in result && result.kind ? ` (${result.kind})` : ""}`;
    deps.record({ level: result.ok ? "info" : "warn", type: "program.finished", msg: `${request.surface} turn ${words} after ${Math.round((now() - startedAt) / 1000)} s` });
    if (!result.ok && result.error === "unavailable" && result.kind === "allowance") deps.record({ level: "warn", type: "program.allowance", msg: `${request.surface}: the plan's allowance is out${result.until ? ` until ${result.until}` : ", with no reset time said; tried again after 60 minutes"}` });
    if (!result.ok && result.error === "auth_required") deps.record({ level: "warn", type: "program.signed_out", msg: `${request.surface}: the program says it is not signed in` });
    void env;
    slot.release();
    if (!result.ok && folder) dropFolder(folder);
    // A good turn's folder goes once its files are up; one still there at a start is removed without a mark.
    if (!again) mark((store) => store.dropUnkept?.(rowId));
    return result;
  };
  const endBase = { finish: null as string | null, error: null as string | null, kind: null as string | null, exitCode: null as number | null, model: null as string | null, effort: null as string | null, replyChars: null as number | null, artifacts: null as number | null, env: null as unknown };

  try {
    // A program whose command line can't keep it from this computer's files: its turn of the web alone runs in a box, or not at all. Its model is told the folder's path.
    const boxed = !request.sealed && request.webOnly !== undefined && adapter.box !== undefined;
    folder = makeTurnFolder((boxed && !audioRoute ? unnamedRoot(deps.root) : null) ?? deps.root, request.requestId);
    // Files in, checked against their claims before the program sees them.
    const attached: { n: number; path: string; full: string; mime: string; bytes: number; name: string }[] = [];
    // Card S1 (contract §15): files go in, are named in the prompt and given to codex's `--image` in the order of their `n`, whatever the body listed.
    for (const claim of [...request.files].sort((a, b) => a.n - b.n)) {
      let written: string;
      if (deps.fetchFileTo) {
        // Streamed to the inbox file; length and sha256 are computed on the way and checked against the claim here.
        written = inboxPath(folder, claim.n, claim.name);
        let got: { bytes: number; sha256: string };
        try {
          got = await deps.fetchFileTo(request.requestId, claim, written);
        } catch {
          rmSync(written, { force: true });
          return finish(invalid(`file ${claim.n} could not be fetched`, by, "file"), { ...endBase, error: "file_fetch", kind: "file" }, null);
        }
        if (got.bytes !== claim.bytes || got.sha256 !== claim.sha256) {
          rmSync(written, { force: true });
          return finish(invalid(`file ${claim.n} does not match its claim`, by, "file"), { ...endBase, error: "file_hash", kind: "file" }, null);
        }
      } else {
        let data: Buffer;
        try {
          if (!deps.fetchFile) throw new Error("files cannot be fetched here");
          data = await deps.fetchFile(request.requestId, claim);
        } catch {
          return finish(invalid(`file ${claim.n} could not be fetched`, by, "file"), { ...endBase, error: "file_fetch", kind: "file" }, null);
        }
        if (data.length !== claim.bytes || createHash("sha256").update(data).digest("hex") !== claim.sha256) return finish(invalid(`file ${claim.n} does not match its claim`, by, "file"), { ...endBase, error: "file_hash", kind: "file" }, null);
        written = writeInboxFile(folder, claim.n, claim.name, data);
      }
      attached.push({ n: claim.n, path: relative(folder.dir, written), full: written, mime: claim.mime, bytes: claim.bytes, name: claim.name });
    }
    // Card N1: audio goes to the surface's audio route, not the program's prompt; the rest of the turn's bookkeeping is the same.
    if (audioRoute) {
      mkdirSync(folder.aside, { recursive: true, mode: 0o700 });
      const out = await audioRoute.run({
        requestId: request.requestId,
        input: renderInput(request.input),
        files: attached.map((f) => ({ n: f.n, full: f.full, name: f.name, mime: f.mime, bytes: f.bytes })),
        model: request.model ?? null,
        workDir: folder.aside,
        deadlineAt,
        ...(request.cancelled ? { cancelled: request.cancelled } : {}),
        ...(kept ? { keep: { kept, again: () => (again = true) } } : {}),
      });
      // The route's first step is written once it has something to send: before that the program was never asked.
      if (kept && out.trace.length) kept.add(...(adapter.leaves?.stays ?? []));
      const heard = { ...endBase, exitCode: null, model: ("model" in out ? out.model : null) ?? request.model ?? null, effort: null, usage: "usage" in out ? out.usage : null, env: null };
      const reportedModel = ("model" in out ? out.model : null) ?? null;
      const used: By = { ...by, model: heard.model, ...defaultNamed(reportedModel, deps.catalog(request.surface)?.models) };
      if (out.ok) {
        const { artifacts } = listArtifacts(folder);
        const owned = folder;
        const result: TurnResult = { ok: true, text: out.text, finish: out.finish, by: used, usage: out.usage, trace: out.trace, artifacts, cleanup: () => dropFolder(owned) };
        return finish(result, { ...heard, finish: out.finish, replyChars: out.text.length, artifacts: artifacts.length }, null);
      }
      if (out.kind === "allowance") return finish({ ok: false, error: "unavailable", kind: "allowance", detail: out.detail, ...(out.until ? { until: out.until } : {}), trace: out.trace, by: used }, { ...heard, error: "allowance", kind: "allowance" }, null);
      if (out.kind === "auth_required") return finish({ ok: false, error: "auth_required", detail: out.detail, trace: out.trace, by: used }, { ...heard, error: "auth_required" }, null);
      if (out.kind === "invalid") return finish(invalid(out.detail, used), { ...heard, error: "invalid" }, null);
      return finish({ ok: false, error: "unavailable", kind: out.kind, detail: out.detail, trace: out.trace, by: used }, { ...heard, error: out.kind, kind: out.kind }, null);
    }
    // The MCP servers a request names, in a file of the turn's own, outside its folder.
    let mcpFile: string | undefined;
    const mcpNames = request.tools.filter((t) => t.startsWith("mcp:")).map((t) => t.slice(4));
    if (mcpNames.length) {
      const entries = deps.mcpServers?.(mcpNames) ?? null;
      if (!entries) return finish(invalid("an MCP server the request names is not configured on this machine", by, "tool"), { ...endBase, error: "mcp_missing", kind: "tool" }, null);
      mkdirSync(folder.aside, { recursive: true, mode: 0o700 });
      mcpFile = join(folder.aside, "mcp.json");
      writeFileSync(mcpFile, JSON.stringify({ mcpServers: entries }), { mode: 0o600 });
    }
    let shapeFile: string | undefined;
    if (request.sealed && request.answerShape && adapter.shape) {
      mkdirSync(folder.aside, { recursive: true, mode: 0o700 });
      shapeFile = join(folder.aside, "answer.json");
      writeFileSync(shapeFile, JSON.stringify(adapter.shape(request.answerShape)), { mode: 0o600 });
    }
    const childEnv = buildChildEnv(deps.env(), adapter.configDirNames);
    const images = attached.filter((f) => (IMAGE_MIMES as readonly string[]).includes(f.mime)).map((f) => f.full);
    const bound = request.sealed ? "sealed" as const : request.webOnly !== undefined ? "web" as const : null;
    const switches = adapter.switched ? ((await deps.switches?.(request.surface, bound).catch(() => null)) ?? null) : null;
    if (adapter.switched && bound !== null && switches === null) {
      return finish({ ok: false, error: "unavailable", kind: "unavailable", detail: bound === "sealed" ? "what keeps the program without its tools isn't known for its version, so the turn wasn't started" : "what holds the program to the web isn't known for its version, so the turn wasn't started", trace: [], by }, { ...endBase, error: "not_held", kind: "unavailable" }, null);
    }
    const connectors = request.surface === "claude-code" ? connectorsFor(request, deps.connectors?.()) : [];
    const settingsOfTurn = { ...(connectors.length ? { connectors } : {}), ...(switches ? { switches } : {}), ...(images.length ? { images } : {}), ...(attached.length ? { files: true as const } : {}), ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}), tools: request.tools, ...(request.permission ? { permission: request.permission } : {}), ...(request.webOnly ? { webOnly: request.webOnly } : {}), ...(request.sealed ? { sealed: true as const } : {}), ...(request.held ? { held: request.held } : {}), folder: boxed ? realpathSync(folder.dir) : folder.dir, ...(shapeFile ? { shapeFile } : {}), ...(mcpFile ? { mcpFile } : {}) };
    if (adapter.ownHomeEnv) {
      const dir = deps.ownHome?.(request.surface);
      if (!dir) return finish({ ok: false, error: "unavailable", kind: "crash", detail: "the program has no home of its own to run in", trace: [], by }, { ...endBase, error: "crash", kind: "crash" }, null);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      try {
        adapter.prepareHome?.(dir);
      } catch (error) {
        return finish({ ok: false, error: "unavailable", kind: "crash", detail: error instanceof Error ? error.message : "the program's home could not be made ready", trace: [], by }, { ...endBase, error: "crash", kind: "crash" }, null);
      }
      childEnv.env[adapter.ownHomeEnv] = dir;
      childEnv.kept.push(adapter.ownHomeEnv);
    }
    // The adapter's own fixed variables go on after the allowlist; their names join the record.
    const fixed = adapter.fixedEnv?.(settingsOfTurn) ?? {};
    // Card NU8: a turn with no tool at all is held as one of the web alone is, by its own proof.
    const held = request.sealed ? adapter.heldToNothing : adapter.heldToWeb;
    if (bound ? held?.gate : adapter.gateFor?.(settingsOfTurn)) {
      gate = await openGate();
      Object.assign(fixed, gate.env);
    }
    // Card NU9: a program that can't leave the person's own instructions file out isn't asked while there is one and its owner hasn't said yes; it is told the folder we looked in.
    const own = bound && !boxed ? held?.ownFile?.(childEnv.env) : undefined;
    if (own?.file && !(request.sealed ? request.withOwnFile : request.webOnly?.withOwnFile)) {
      return finish({ ok: false, error: "unavailable", kind: "unavailable", detail: "the program would put the person's own instructions file into the turn, so it wasn't started", trace: [], by }, { ...endBase, error: "own_file", kind: "unavailable" }, null);
    }
    Object.assign(fixed, own?.env ?? {});
    Object.assign(childEnv.env, fixed);
    childEnv.kept.push(...Object.keys(fixed));
    const envRecord = { kept: childEnv.kept, dropped: childEnv.dropped, droppedSecretShaped: childEnv.droppedSecretShaped };
    const argv = adapter.argv(settingsOfTurn);
    if (bound && !held?.holds(argv, fixed)) {
      return finish({ ok: false, error: "unavailable", kind: "unavailable", detail: request.sealed ? "the program can't be run without its tools, so the turn wasn't started" : "the program can't be limited to the web, so the turn wasn't started", trace: [], by }, { ...endBase, error: "not_held", kind: "unavailable" }, null);
    }
    const prompt = renderInput(request.input) + (request.sealed ? renderShown(images.length) : renderFiles(attached) + mediaFilesNote(attached));
    const parser = adapter.parser(settingsOfTurn, prompt);
    const spawnFn = deps.spawn ?? nodeSpawn;
    // Before the checks made right before the start, since this one can take seconds. Not before a boxed turn: it renews nothing, and the person's own Codex may be renewing just then.
    if (!boxed && deps.lookFirst) await deps.lookFirst(request.surface, deadlineAt);
    // The long waits are behind (a place, the look): nothing is started for a caller who has left. Before `beforeStart`, which notes that the words have gone.
    if ((boxed || deps.lookFirst) && request.cancelled?.()) return finish({ ok: false, error: "unavailable", kind: "crash", detail: "the request was cancelled", trace: [], by }, { ...endBase, error: "cancelled", kind: "crash" }, envRecord);
    const against = (await request.beforeStart?.()) ?? null;
    if (against !== null) return finish({ ok: false, error: "unavailable", kind: "unavailable", detail: against, trace: [], by }, { ...endBase, error: "not_now", kind: "unavailable" }, null);
    // Updated since its arguments were made: they belong to the version before.
    if (switches && bound !== null && JSON.stringify((await deps.switches!(request.surface, bound).catch(() => null)) ?? null) !== JSON.stringify(switches)) {
      return finish({ ok: false, error: "unavailable", kind: "unavailable", detail: "the program was updated right before its start, so the turn wasn't started", trace: [], by }, { ...endBase, error: "not_now", kind: "unavailable" }, null);
    }
    try {
      adapter.prepare?.(childEnv.env["HOME"] ?? "", deps.dataDir ?? "");
    } catch {
      /* the program runs where it would have: its app data stays under the home */
    }
    let box: Boxed | null = null;
    if (boxed) {
      try {
        const at: TurnBox = { binary: deps.binary(request.surface), folder: folder.dir, room: folder.aside, env: childEnv.env, instructions: request.webOnly?.withOwnFile === true };
        box = deps.box ? deps.box(request.surface, at) : adapter.box!(at);
      } catch {
        box = null;
      }
      if (!box) return finish({ ok: false, error: "unavailable", kind: "unavailable", detail: "the program can't be kept from this computer's files here, so the turn wasn't started", trace: [], by }, { ...endBase, error: "not_held", kind: "unavailable" }, null);
      Object.assign(childEnv.env, box.env);
      childEnv.kept.push(...Object.keys(box.env).filter((name) => !childEnv.kept.includes(name)));
    }
    const child = spawnFn(box ? box.command : deps.binary(request.surface), box ? [...box.prefix, ...argv] : argv, { cwd: folder.dir, env: childEnv.env, stdio: ["pipe", "pipe", "pipe"], ...host.ownTree });
    let stopped: "deadline" | "cancelled" | "overage" | "off_plan" | "tools" | "unrenewed" | null = null;
    const kill = (why: NonNullable<typeof stopped>) => {
      if (stopped) return;
      stopped = why;
      deps.record({ level: "info", type: "program.stopped", msg: `${request.surface} turn stopped: ${why}` });
      for (const signal of ["SIGTERM", "SIGKILL"] as const) {
        const send = () => {
          host.endTree(child.pid, signal);
        };
        if (signal === "SIGTERM") send();
        else setTimeout(send, 3_000).unref();
      }
    };
    let stderr = "";
    let session: string | null = null;
    // Marked as soon as it is known, so that a daemon that stops now finds it at its next start.
    const sawSession = (id: string | null | undefined) => {
      if (!kept || !id || session) return;
      session = id;
      mark((store) => store.markUnkept?.(rowId, way, id));
    };
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEPT);
      if (kept) sawSession(adapter.leaves?.session?.(stderr));
    });
    let exited: number | null = null;
    if (kept && child.pid !== undefined) {
      const at = folder;
      removeLeft = async () => {
        removeLeft = null;
        if (adapter.leaves?.outlives && (stopped || exited !== 0) && deps.endWork) await kept.within(async () => deps.endWork!(request.surface)).catch(() => undefined);
        const { runCleanup } = deps;
        if (session) {
          again = !(await removeCopy(adapter, session, { kept, home: childEnv.env["HOME"] ?? "", dataDir: deps.dataDir, ...(runCleanup ? { run: (args: string[]) => runCleanup(deps.binary(request.surface), args, { env: childEnv.env, cwd: at.dir }) } : {}) }));
          const left = adapter.leaves?.untilStart;
          // Only a start that comes after the conversation is gone clears it.
          if (left && (again || !deps.startOnce || (await kept.within(async () => deps.startOnce!(request.surface)).catch(() => false)) !== true)) kept.add(left);
        } else if (adapter.leaves?.unsaid) kept.add(adapter.leaves.unsaid);
        // In the box its home is a folder beside the turn's, which goes with it.
        if (!box) kept.add(...(adapter.leaves?.stays ?? []));
      };
    }
    child.stdin?.on("error", () => undefined);
    const write = (out: string[] | void) => {
      for (const l of out ?? []) child.stdin?.write(`${l}\n`);
    };
    if (adapter.interactive) write(parser.start?.());
    else child.stdin?.end(adapter.stdin?.(settingsOfTurn, prompt) ?? prompt);
    let lingerTimer: NodeJS.Timeout | null = null;
    let lingered = false;
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      write(parser.feed(line));
      if (kept) sawSession(parser.state().session);
      if (parser.state().stop) kill(parser.state().stop!);
      // A request failed and only a renewal the box keeps from it would help: it would try five times over some seconds, to the same end. The parser says so from the program's own error
      // lines, never from what its model wrote.
      if (box && parser.state().unrenewed) kill("unrenewed");
      // An interactive program is done when its parser says so: stdin closes, and a program that does not leave is stopped.
      if (adapter.interactive && parser.state().done && !lingerTimer) {
        child.stdin?.end();
        lingerTimer = setTimeout(() => {
          lingered = true;
          host.endTree(child.pid, "SIGTERM");
        }, 5_000);
        lingerTimer.unref();
      }
    });
    const deadlineTimer = setTimeout(() => kill("deadline"), Math.max(0, deadlineAt - now()));
    deadlineTimer.unref();
    const cancelTimer = setInterval(() => {
      if (request.cancelled?.()) kill("cancelled");
    }, CANCEL_LOOK_MS);
    cancelTimer.unref();
    const code = await new Promise<number | null>((resolve) => {
      child.once("error", (error) => {
        stderr += `\n${(error as NodeJS.ErrnoException).code ?? "spawn failed"}`;
        resolve(null);
      });
      child.once("close", (c) => resolve(c));
    });
    exited = code;
    clearTimeout(deadlineTimer);
    clearInterval(cancelTimer);
    if (lingerTimer) clearTimeout(lingerTimer);
    lines.close();
    // The session the program made is removed from its database (opencode keeps the owner's login there); never fatal.
    // With `keep: false` the same and more, and what couldn't be done is said.
    await removeLeft?.();
    const sessionId = kept ? null : parser.state().session;
    if (adapter.removeSession && sessionId) {
      try {
        adapter.removeSession(sessionId, childEnv.env["HOME"] ?? "", deps.dataDir);
      } catch {
        /* never fatal */
      }
    }
    if (adapter.sessionCleanup && sessionId && deps.runCleanup) {
      await deps.runCleanup(deps.binary(request.surface), adapter.sessionCleanup(sessionId), { env: childEnv.env, cwd: folder.dir }).catch(() => undefined);
    }

    const p = parser.state();
    // Asked for only where the model had done nothing: a sign-in that has run out fails before its first word, and what a turn does after that a page can steer.
    if (box && p.unrenewed && !p.text && p.trace.every((t) => t.kind === "status" || t.kind === "error")) deps.unrenewed?.(request.surface);
    if (p.limits?.length && deps.limits) {
      try {
        deps.limits(request.surface, p.limits, new Date(now()));
      } catch {
        /* a reading of the plan's allowance never fails a turn */
      }
    }
    const used: By = { ...by, model: p.model ?? by.model, ...defaultNamed(p.model, deps.catalog(request.surface)?.models) };
    const trace: TraceItem[] = p.trace;
    const settled = { ...endBase, exitCode: code, model: p.model, effort: request.effort ?? null, usage: p.usage, env: envRecord };
    if (p.stop === "off_plan") return finish(invalid(p.failure ?? "a line showed a provider that is not the plan's", used, "off_plan"), { ...settled, error: "off_plan", kind: "off_plan" }, envRecord);
    if (p.stop === "tools") return finish({ ok: false, error: "unavailable", kind: "tools", detail: p.failure ?? "it has a tool it wasn't given", trace, by: used }, { ...settled, error: "tools", kind: "tools" }, envRecord);
    if (p.allowance || p.stop) {
      const until = p.allowance?.until;
      return finish({ ok: false, error: "unavailable", kind: "allowance", detail: p.failure ?? "the plan's usage limit is reached", ...(until ? { until } : {}), trace, by: used }, { ...settled, error: "allowance", kind: "allowance" }, envRecord);
    }
    if (p.authRequired) return finish({ ok: false, error: "auth_required", detail: p.failure ?? "the program is not signed in", trace, by: used }, { ...settled, error: "auth_required" }, envRecord);
    if (stopped === "cancelled") return finish({ ok: false, error: "unavailable", kind: "crash", detail: "the request was cancelled", trace, by: used }, { ...settled, error: "cancelled", kind: "crash" }, envRecord);
    const completed = stopped === "deadline" || ((code === 0 || lingered) && p.done && !p.failure);
    if (!completed) {
      const detail = p.failure ?? (stderrTail(stderr) || `the program exited ${code ?? "without a code"} without an answer`);
      return finish({ ok: false, error: "unavailable", kind: "crash", detail, trace, by: used }, { ...settled, error: "crash", kind: "crash" }, envRecord);
    }
    const { artifacts } = listArtifacts(folder);
    const owned = folder;
    const result: TurnResult = { ok: true, text: p.text, finish: stopped === "deadline" ? "deadline" : "stop", by: used, usage: p.usage, trace, artifacts, cleanup: () => dropFolder(owned) };
    return finish(result, { ...settled, finish: result.finish, replyChars: p.text.length, artifacts: artifacts.length }, envRecord);
  } catch (error) {
    await removeLeft?.().catch(() => undefined);
    return finish({ ok: false, error: "unavailable", kind: "crash", detail: (error as Error).message.slice(0, 200), trace: [], by }, { ...endBase, error: "crash", kind: "crash" }, null);
  }
}

/** At start: the folders a dead turn left, removed. */
export function sweepProgramWork(root: string, record: TurnDeps["record"]): void {
  const unnamed = unnamedRoot(root, { make: false });
  const removed = sweepTurnFolders(root) + (unnamed ? sweepTurnFolders(unnamed) : 0);
  if (removed) record({ level: "info", type: "program.swept", msg: `${removed} turn folders a stopped daemon left were removed` });
}
