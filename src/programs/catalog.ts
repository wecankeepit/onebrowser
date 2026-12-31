/**
 * The catalog document of a program surface (contract proposals/program-seats.md §3, §12): its models, efforts, tools,
 * permission levels, parallel limit, and the `levels` table, which is the manager's to write and is left empty here.
 * Written to `catalog/{surface id}` when the surface is enabled.
 *
 * Models: claude's are a table of the ids and aliases its own binary holds; codex's are read from its own models cache
 * (`$CODEX_HOME/models_cache.json`, written by codex itself), names and efforts only, listed ones only. Tools: the
 * built-in switches, and each MCP server configured on the mini by name only (`mcp:<name>`), claude's alone for now.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { CLAUDE_EFFORTS, CLAUDE_NONE, CLAUDE_PERMISSIONS, CLAUDE_TOOLS, MCP_PREFIX } from "./claude-code.ts";
import { ANTIGRAVITY_EFFORTS, ANTIGRAVITY_MODELS, ANTIGRAVITY_PERMISSIONS, ANTIGRAVITY_TOOLS } from "./antigravity.ts";
import { CODEX_EFFORTS, CODEX_NONE, CODEX_PERMISSIONS, CODEX_TOOLS } from "./codex.ts";
import { HERMES_BLIND, HERMES_EFFORTS, HERMES_PERMISSIONS, HERMES_SEES, HERMES_TAKES, HERMES_TOOLS, priceOf, readHermesRates, type HermesPrice, type HermesRates } from "./hermes.ts";
import { ratesStand, type Measured } from "./battery/run.ts";
import { OPENCODE_EFFORTS, OPENCODE_NONE, OPENCODE_PERMISSIONS, OPENCODE_TOOLS } from "./opencode.ts";
import { ARTIFACT_MAX_BYTES, ARTIFACT_MAX_FILES, DOCUMENT_MIMES, type DocumentType, PROGRAM_MEDIA_MAX_BYTES, PROGRAM_MEDIA_MIMES } from "./folder.ts";
import type { Surface } from "./types.ts";
import { vendorOf } from "./vendors.ts";
import { resolveModel, runnable, type Listed, type NewerWhy, type PeerList } from "./lines.ts";

export interface ProgramCatalogDoc {
  site: Surface;
  kind: "program";
  provider: "anthropic" | "openai" | "opencode" | "nous" | "google";
  readAt: string;
  /**
   * `images: false` (front-door card S1, contract §14.3): a model that cannot see images; `images: true` (card H6, contract program-seats §26): one a turn of
   * ours measured seeing a picture; absent means nothing was measured or read, and the surface's `takes` applies. `provider` (card H6): the model's vendor, on
   * hermes and opencode, absent where the table does not know it. `price` (card H6, hermes only): per million tokens, from the cache hermes keeps.
   * `measured` (card H8, contract program-seats §27, hermes only): the battery's figures for the model, absent where it has no complete run at its current rates.
   * `notMeasured` (card H8b, §27.1): in place of `measured`, where the battery judged the model unable to win at its listed price and did not run it.
   */
  models: { id: string; label: string; efforts: string[]; images?: boolean; provider?: string; price?: HermesPrice; measured?: Measured; notMeasured?: NotMeasured }[];
  efforts: string[];
  /** `default`: on when a request names no tool. Off, it is a choice the calling source makes by naming it. */
  tools: { label: string; does: string; default: boolean }[];
  /**
   * Card TN1 (contract program-seats §29): `"exact"` where a request that names tools gets exactly those and no other (claude-code, hermes; opencode, with the reads of the files a
   * request carries). Absent on codex and antigravity, whose turns keep a shell and file reads whatever is named (their `tools[].does` says so). A client relies on it only where
   * every living machine with the program says it.
   */
  namedTools?: "exact";
  /** Card CO1 (contract program-seats §38), claude-code only: the person's connectors a request may ask for with `connectors: true`, by name, to read with. Absent: none, and the field does nothing. */
  connectors?: string[];
  permissions: string[];
  /** The owner's levels 1 to 5 for this surface, from `programs.surfaces.<id>.levels`, those that hold against the models above. */
  levels: Record<string, { model: string; effort: string; /** The model's vendor (front-door card F1, contract §12.2), from one table; null for a model it does not know. */ provider: string | null; /** Card S1: `false` where the level's model cannot see images; card H6: `true` where one measured seeing; absent otherwise. */ images?: boolean; /** Card ML1 (contract program-seats §30): the configured model, while the level runs on a newer version of its line. */ movedFrom?: string; /** Card ML1: the newest version of the line that was passed over, and why. */ newer?: { model: string; why: NewerWhy } }>;
  /** Card ML1: the installed program's version, as its own `--version` (or its own cache) says; absent until read. `opus` and the like name what this version knows. */
  programVersion?: string;
  /** Card ML1: when the program's own list of models was read (hermes: its cache's last fetch); absent where the list is typed by hand. */
  listReadAt?: string;
  /** Card ML1: where the model list comes from: "program" (its own cache or session) or "typed" (a table of ours: nothing new is ever seen in it, and a level cannot move by it). */
  listBy?: "program" | "typed";
  /**
   * Card ML1 (contract program-seats §30), repair of 24 December: per level, what this machine could run by itself: the configured model and the newer versions of its line that pass this machine's
   * own checks (the effort, the price, not refused), whatever the other machines list. The other machine resolves against it (and against `models` where the field is absent), so neither waits for
   * the other to list a version first, and what one machine was refused the other does not pick. Clients need not read it.
   */
  lines?: Record<string, { model: string; efforts: string[] }[]>;
  /** Front-door card F1: what a request to this surface may be asked for; text only. */
  kinds: ["text"];
  /** Front-door card F1: whether the plan trains on what is sent, from `programs.surfaces.<id>.trains` (the manager sets it from the plan's own data settings); null until set. */
  trains: boolean | null;
  /** When that was read (the config's `trains_read_at`); null until set. */
  trainsReadAt: string | null;
  parallel: number;
  /** Card K1 (contract program-seats §28): how `parallel` is known: "measured" (the ramp's result, written to config by the manager), or "declared" (a figure set without a measurement). The web seats say "structural". */
  parallelBasis: "measured" | "declared";
  /** When `parallel` was measured; present only where the basis is measured. */
  parallelMeasuredAt?: string;
  /**
   * Contract program-seats §24 (card D1): the default a request naming no model runs, as the catalog names it: a model id and effort from `models`, and when
   * it was read. antigravity: the `currentModelId` of a session that sets no model, from the login look; opencode: onebrowser's own pick (`default_model`, no
   * effort); null for codex, hermes, claude-code, and until a look has read one. `model` and `effort` are null where what was read cannot be split.
   */
  default: { model: string | null; effort: string | null; readAt: string } | null;
  /** What a turn takes in as files (contract ed966f0, the seats' shape): images, measured per surface; absent where none was measured. */
  takes?: { kinds: string[]; count: number; bytes: number; /** Contract §20: a kind's own cap where it differs from `bytes` (antigravity's video and audio). */ bytesByKind?: Record<string, number>; mimes: string[]; /** Card V4 (contract §5.8, 1.3.40-draft): the kinds whose spoken words a daemon turn of ours got back, heard by the model or by the program's own speech-to-text; absent until a turn measures one (none yet). */ hears?: string[]; note: string };
}

/** The image types a program surface has carried in a measured turn (7 December 2026: png and jpeg, on all four surfaces). */
export const PROGRAM_TAKES_MIMES = ["image/png", "image/jpeg"] as const;
export const ANTIGRAVITY_TAKES_NOTE = "count and bytes are our caps (20 files a turn; images 20 MB, video and audio 400 MB a file by bytesByKind); mimes are the types a turn of ours has carried; antigravity opens a video with its own reader (frames and a transcript of the speech), and a video's sound and an audio file's words each came back in a measured turn (hears), and past 100 MB cuts the file itself with ffmpeg, so a long file takes minutes";
/** Card H8b: why a model has no `measured`, and when that was judged. */
export interface NotMeasured {
  reason: "cannot win at its listed price";
  at: string;
}

export const HERMES_TAKES_NOTE = "count and bytes are our caps (20 files a turn; images 20 MB, video and audio 400 MB a file by bytesByKind); mimes are the types a turn of ours has carried; images are read by the turn's model itself (hermes's vision tool hands it the pixels; measured on gemini-3.8-flash and kimi-k3, and a model's own `images` says where one did not see); a video file is opened by the model with ffmpeg on the mini into frames it looks at (a 10 s clip took 110 s) and its soundtrack does not reach the model on this route, so video is not in hears; audio goes to hermes's own API server as mp3 parts (cut at 25 minutes, one request each), with images and text files beside it there, and a kind is in hears only where a turn's reply carried the words spoken in it";

export const CODEX_CLOUD_TAKES_NOTE = "count and bytes are our caps (20 files a turn; images 20 MB, audio 400 MB a file by bytesByKind); mimes are the types a turn of ours has carried; codex reads an image itself, and its audio goes to Codex Cloud through the owner's private repository (converted to mp3 and cut at 25 minutes, one cloud turn at a time, the cloud's own model, which hears it; no model can be named), so a turn takes minutes; audio is in hears only where a reply carried the words spoken in it";

/**
 * Card C2 (contract program-seats §23): codex's `takes` while its `cloud_audio` is set in config: the images it always took, and audio
 * (400 MB a file, heard). Video is not carried.
 */
function codexCloudTakes(): NonNullable<ProgramCatalogDoc["takes"]> {
  return {
    kinds: ["image", "audio"],
    count: ARTIFACT_MAX_FILES,
    bytes: ARTIFACT_MAX_BYTES,
    bytesByKind: { audio: PROGRAM_MEDIA_MAX_BYTES },
    mimes: [...PROGRAM_TAKES_MIMES, ...PROGRAM_MEDIA_MIMES.filter((mime) => mime.startsWith("audio/"))],
    hears: ["audio"],
    note: CODEX_CLOUD_TAKES_NOTE,
  };
}

/**
 * Card H2 (contract program-seats §21): hermes's `takes`, from what `HERMES_TAKES` says a measured turn carried; none while it is empty.
 * Caps are the program ones (20 files; video and audio 400 MB by `bytesByKind`, as antigravity's). `hears` lists only a measured kind.
 */
function hermesTakes(): NonNullable<ProgramCatalogDoc["takes"]> | null {
  const kinds = HERMES_TAKES.measured.filter((kind, at, all) => all.indexOf(kind) === at);
  if (!kinds.length) return null;
  const media = kinds.filter((kind) => kind !== "image");
  const hears = HERMES_TAKES.hears.filter((kind, at, all) => kinds.includes(kind) && all.indexOf(kind) === at);
  return {
    kinds: [...kinds],
    count: ARTIFACT_MAX_FILES,
    bytes: ARTIFACT_MAX_BYTES,
    ...(media.length ? { bytesByKind: Object.fromEntries(media.map((kind) => [kind, PROGRAM_MEDIA_MAX_BYTES])) } : {}),
    mimes: [...(kinds.includes("image") ? PROGRAM_TAKES_MIMES : []), ...PROGRAM_MEDIA_MIMES.filter((mime) => media.includes(mime.slice(0, mime.indexOf("/")) as "video" | "audio"))],
    ...(hears.length ? { hears: [...hears] } : {}),
    note: HERMES_TAKES_NOTE,
  };
}

export const PROGRAM_TAKES_NOTE = "count and bytes are our caps (20 files of 20 MB a turn); mimes are the types a turn of ours has carried; the program reads each file itself (codex is given the images by its image flag)";

/** The ids and aliases `claude --model` takes that its own binary's table holds (2.1.314). */
export const CLAUDE_MODELS = [
  { id: "fable", label: "Fable (latest)" },
  { id: "opus", label: "Opus (latest)" },
  { id: "sonnet", label: "Sonnet (latest)" },
  { id: "haiku", label: "Haiku (latest)" },
  { id: "claude-fable-5-1", label: "Fable 5.1" },
  { id: "claude-fable-5", label: "Fable 5" },
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-opus-5", label: "Opus 5" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-sonnet-5", label: "Sonnet 5" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
] as const;

export interface CodexModel { id: string; label: string; efforts: string[]; images?: boolean }

/** What codex's own models cache gave: its listed models, or why it could not be read (card P1). */
export type CodexCacheRead = { ok: true; models: CodexModel[]; clientVersion: string } | { ok: false; why: string };

/**
 * Card P1 (21 December 2026): the first complete JSON object in `text`, or null where there is none. codex rewrites its cache in place, and a
 * shorter document written over a longer one leaves the rest of the older text after it (379 bytes at 20:30:48Z that day), which a strict parse
 * of the whole file refuses. String- and escape-aware; nothing but the first object's own text is returned.
 */
export function firstJsonObject(text: string): string | null {
  const start = text.search(/\S/);
  if (start < 0 || text[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/**
 * codex's own cache, names and efforts of the models it lists. The first document in the file is taken only where it is a complete JSON object
 * carrying the cache's keys (a `models` array and a `client_version`); anything else is said as unreadable, never as an empty list.
 */
export function readCodexCache(dir: string): CodexCacheRead {
  try {
    const file = join(dir, "models_cache.json");
    if (!existsSync(file)) return { ok: false, why: "no models_cache.json" };
    if (statSync(file).size > 5_000_000) return { ok: false, why: "the file is over 5 MB" };
    const document = firstJsonObject(readFileSync(file, "utf8"));
    if (document === null) return { ok: false, why: "no complete JSON object in the file" };
    const parsed = JSON.parse(document) as { models?: unknown; client_version?: unknown };
    if (!Array.isArray(parsed.models)) return { ok: false, why: "the document has no models array" };
    if (typeof parsed.client_version !== "string") return { ok: false, why: "the document has no client_version" };
    const out: CodexModel[] = [];
    for (const raw of parsed.models) {
      const m = raw as Record<string, unknown>;
      if (typeof m["slug"] !== "string" || m["visibility"] !== "list") continue;
      const levels = Array.isArray(m["supported_reasoning_levels"]) ? m["supported_reasoning_levels"] : [];
      const efforts = levels.map((l) => (l as Record<string, unknown>)["effort"]).filter((e): e is string => typeof e === "string");
      // Card S1: `images: false` only where the cache lists the model's input types and image is not among them; a model whose cache says nothing is left absent.
      const input = m["input_modalities"];
      const blind = Array.isArray(input) && input.every((t) => typeof t === "string") && !input.includes("image");
      out.push({ id: m["slug"], label: typeof m["display_name"] === "string" ? m["display_name"] : m["slug"], efforts, ...(blind ? { images: false as const } : {}) });
    }
    return { ok: true, models: out, clientVersion: parsed.client_version };
  } catch (error) {
    return { ok: false, why: `unparseable (${error instanceof Error ? error.message.slice(0, 80) : "error"})` };
  }
}

/** codex's own cache, names and efforts of the models it lists; [] where it is not there or not readable. */
export function readCodexModels(dir: string): CodexModel[] {
  const read = readCodexCache(dir);
  return read.ok ? read.models : [];
}

/** Where opencode keeps its model list (models.dev's data, with each model's input types); the daemon runs it with the owner's HOME. 2.6 keeps it in its database: `opencodeModels` below. */
export function opencodeModelsFile(home: string): string {
  return join(home, ".cache", "opencode", "models.json");
}

/** opencode's own list as it holds it, in the shape of its file: per provider, its models. `at`: when it was written, epoch ms. */
export interface OpencodeModels {
  at: number;
  providers: Record<string, { models?: Record<string, unknown> } | null>;
}

function opencodeFile(file: string): OpencodeModels | null {
  if (!existsSync(file) || statSync(file).size > 50_000_000) return null;
  return { at: statSync(file).mtimeMs, providers: JSON.parse(readFileSync(file, "utf8")) as OpencodeModels["providers"] };
}

/** The database's list, kept while its row is the same: it is some megabytes once unpacked, and a catalog is built every few minutes. */
const opencodeKept = new Map<string, OpencodeModels>();

/**
 * Card ML1c: opencode 2.6 has no `models.json`; its list is one row of its database (`kv`, `models-dev:v10:catalog`: `base` is gzip in base64, a list of providers, each with its models). The
 * database also holds the owner's sign-in, so it is opened read-only and this one row is asked for by its exact key: no table and no other key is listed or read, and nothing of it is ever logged. Null where there is none, or it is not that shape.
 */
export const OPENCODE_LIST_KEY = "models-dev:v10:catalog";

function opencodeDatabase(file: string): OpencodeModels | null {
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1_000 });
  try {
    const newest = db.prepare("SELECT time_updated AS at FROM kv WHERE key = ?").get(OPENCODE_LIST_KEY) as { at: number } | undefined;
    if (!newest) return null;
    const kept = opencodeKept.get(file);
    if (kept?.at === newest.at) return kept;
    const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(OPENCODE_LIST_KEY) as { value: string } | undefined;
    const base = (JSON.parse(row?.value ?? "null") as { base?: unknown } | null)?.base;
    if (typeof base !== "string") return null;
    const list = JSON.parse(gunzipSync(Buffer.from(base, "base64"), { maxOutputLength: 100_000_000 }).toString("utf8")) as unknown;
    if (!Array.isArray(list)) return null;
    const providers: OpencodeModels["providers"] = {};
    for (const p of list as ({ info?: { id?: unknown }; models?: unknown } | null)[]) {
      if (typeof p?.info?.id !== "string" || !Array.isArray(p.models)) continue;
      const models: Record<string, unknown> = {};
      for (const m of p.models as ({ id?: unknown; enabled?: unknown; variants?: unknown; cost?: unknown; capabilities?: { input?: unknown } } | null)[]) {
        if (typeof m?.id !== "string" || m.enabled === false) continue;
        const efforts = Array.isArray(m.variants) ? (m.variants as ({ id?: unknown } | null)[]).map((v) => v?.id).filter((v): v is string => typeof v === "string") : [];
        models[m.id] = { reasoning: efforts.length > 0, reasoning_options: [{ type: "effort", values: efforts }], cost: Array.isArray(m.cost) ? m.cost[0] : undefined, modalities: { input: m.capabilities?.input } };
      }
      providers[p.info.id] = { models };
    }
    const read = { at: newest.at, providers };
    opencodeKept.set(file, read);
    return read;
  } finally {
    db.close();
  }
}

/** opencode's own list, from its database or its file, whichever was written later (an update of the program leaves the old file behind); null where neither can be read. */
export function opencodeModels(home: string): OpencodeModels | null {
  const read = [() => opencodeDatabase(join(home, ".local", "share", "opencode", "opencode.db")), () => opencodeFile(opencodeModelsFile(home))].flatMap((from) => {
    try {
      return from() ?? [];
    } catch {
      return [];
    }
  });
  return read.sort((a, b) => b.at - a.at)[0] ?? null;
}

/**
 * Card S1 (contract §14.3): the models opencode's own cache says take no image input, as `provider/model` ids. Read on each catalog
 * build. A cache that is missing, unreadable, too large or malformed gives an empty set; a model it does not list, or lists with no
 * `modalities.input`, is never in the set, so its field stays absent: nothing is guessed `false`.
 */
export function readOpencodeBlind(source: string | OpencodeModels | null): Set<string> {
  const blind = new Set<string>();
  try {
    const parsed = (typeof source === "string" ? opencodeFile(source) : source)?.providers;
    if (!parsed) return blind;
    for (const [provider, p] of Object.entries(parsed)) {
      const models = (p as { models?: Record<string, unknown> } | null)?.models;
      if (!models || typeof models !== "object") continue;
      for (const [id, m] of Object.entries(models)) {
        const input = (m as { modalities?: { input?: unknown } } | null)?.modalities?.input;
        if (Array.isArray(input) && input.length > 0 && input.every((t) => typeof t === "string") && !input.includes("image")) blind.add(`${provider}/${id}`);
      }
    }
  } catch {
    return new Set();
  }
  return blind;
}

/**
 * Card ML1 (contract program-seats §30): hermes's own list of models, from the caches it keeps in its home (`cache/endpoint_model_metadata.json`: names, prices, and when it was
 * last fetched; `cache/reasoning_caps.json`: the efforts each model takes). The other caches (`model_catalog.json`, `openrouter_curated_catalog.json`, `nous_recommended_cache.json`)
 * are short lists of recommendations and are not read. A model with no listed effort has `efforts: null`; a price is input plus output per million tokens. Hermes fetches only when it
 * runs, so `readAt` can be days old: the catalog says so (`listReadAt`).
 */
export function readHermesList(home: string): { models: Listed[]; readAt: string | null } {
  const rates = readHermesRates(home);
  let efforts: Record<string, Record<string, unknown>> = {};
  try {
    const file = join(home, "cache", "reasoning_caps.json");
    if (existsSync(file) && statSync(file).size <= 50_000_000) {
      const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      const key = Object.keys(doc).find((k) => /nousresearch\.com/i.test(k));
      efforts = key ? ((doc[key] as { caps?: Record<string, Record<string, unknown>> } | null)?.caps ?? {}) : {};
    }
  } catch {
    efforts = {};
  }
  const models: Listed[] = [];
  let readAt: string | null = null;
  for (const [id, r] of rates) {
    const supported = efforts[id]?.["supported_efforts"];
    const known = Array.isArray(supported) ? supported.filter((e): e is string => typeof e === "string" && (HERMES_EFFORTS as readonly string[]).includes(e)) : null;
    const price = priceOf(r);
    models.push({ id, efforts: known, price: price.inputPerM + price.outputPerM });
    if (readAt === null || Date.parse(r.readAt) > Date.parse(readAt)) readAt = r.readAt;
  }
  return { models, readAt };
}

/**
 * Card ML1: opencode's own list of the plan's models, from its models cache (models.dev's data, the file `readOpencodeBlind` reads): the provider `opencode-go`, each model as
 * `opencode-go/<id>` with the efforts its `reasoning_options` list (none where it does not reason), its input plus output price, and the file's own time as `readAt`. Not `auth list`.
 */
export function readOpencodeList(source: string | OpencodeModels | null): { models: Listed[]; readAt: string | null } {
  const models: Listed[] = [];
  try {
    const read = typeof source === "string" ? opencodeFile(source) : source;
    if (!read) return { models, readAt: null };
    for (const [id, raw] of Object.entries(read.providers["opencode-go"]?.models ?? {})) {
      const m = raw as { reasoning?: unknown; reasoning_options?: unknown; cost?: { input?: unknown; output?: unknown } } | null;
      const options = Array.isArray(m?.reasoning_options) ? (m!.reasoning_options as { type?: unknown; values?: unknown }[]) : [];
      const values = options.flatMap((o) => (o?.type === "effort" && Array.isArray(o.values) ? o.values.filter((v): v is string => typeof v === "string") : []));
      const input = Number(m?.cost?.input);
      const output = Number(m?.cost?.output);
      models.push({ id: `opencode-go/${id}`, efforts: values, ...(Number.isFinite(input) && Number.isFinite(output) ? { price: input + output } : {}) });
    }
    return { models, readAt: new Date(read.at).toISOString() };
  } catch {
    return { models: [], readAt: null };
  }
}

/** A name safe to show and to build `mcp__<name>__*` from. */
export const MCP_NAME = /^[A-Za-z0-9_.-]{1,60}$/;

/**
 * The configured levels that hold against a catalog's models and efforts, and the numbers of those that do not. A level
 * whose model the surface lacks, or whose effort that model lacks, is left out of the catalog rather than offered.
 */
export function heldLevels(levels: Readonly<Record<string, { model: string; effort: string }>> | undefined, models: readonly { id: string; efforts: readonly string[] }[]): { held: Record<string, { model: string; effort: string }>; unheld: string[] } {
  const held: Record<string, { model: string; effort: string }> = {};
  const unheld: string[] = [];
  for (const [n, level] of Object.entries(levels ?? {})) {
    const model = models.find((m) => m.id === level.model);
    if (model && model.efforts.includes(level.effort)) held[n] = { model: level.model, effort: level.effort };
    else unheld.push(n);
  }
  return { held, unheld };
}

/**
 * Card ML1 (contract program-seats §30): what a catalog build knows of the program's own list. `pool` is every model the program lists (more than the configured `models` where the program
 * has a list of its own: hermes's cache, opencode's models.json, codex's cache); `peers` the other living machines' lists of the same program (`[]`: none is living; `null`: not read yet, so
 * no level moves); `refused` the models a turn of this surface was refused as unknown or not on the plan; `typed` the list is a table of ours and not the program's own.
 */
export interface LineInputs {
  pool?: readonly Listed[];
  peers?: readonly PeerList[] | null;
  refused?: ReadonlySet<string>;
  typed?: boolean;
  /** Models of `pool` that are also listed in the catalog's `models` (claude-code: the newest name of each family the installed binary holds). */
  alsoListed?: readonly string[];
  programVersion?: string;
  listReadAt?: string;
}

/** Card ML1: one level of the owner's table as resolved, for the events (`level.moved`, `level.held_back`). */
export interface LevelResolved {
  level: string;
  model: string;
  effort: string;
  movedFrom?: string;
  newer?: { model: string; why: NewerWhy };
}

function buildCatalogBody(surface: Surface, options: { /** Card CO1: the config's connectors, by name. */ connectors?: readonly string[]; parallel: number; /** Card K1: the basis of `parallel` and when it was measured; absent, declared. */ parallelBasis?: "measured" | "declared"; parallelMeasuredAt?: string; readAt: Date; codexHome: string; mcpNames: string[]; /** The owner's own list for a surface whose program has none to read offline (opencode, hermes): id, label, the efforts the model has. */ models?: readonly { id: string; label?: string; efforts?: readonly string[] }[]; levels?: Readonly<Record<string, { model: string; effort: string }>>; /** Front-door card F1: the surface's `trains` and `trains_read_at` from config. */ trains?: boolean | null; trainsReadAt?: string | null; /** Card C2: codex's `cloud_audio` is set in config, so its audio goes to Codex Cloud and the catalog says it takes audio. */ cloudAudio?: boolean; /** Card P1: codex's models as the service holds them (the last good list where this read failed), and whether this read failed; absent, the cache is read here. */ codexModels?: CodexModel[]; codexUnreadable?: boolean; onUnheld?: (numbers: string[], reason: string) => void; /** Card ML1 (contract §30): what a level needs to move to a newer version of its line. */ lines?: LineInputs; /** Card ML1: told each level's resolution, once the catalog is built. */ onLines?: (rows: LevelResolved[]) => void; /** Card S1: opencode's models.json (default: ~/.cache/opencode/models.json under `home`). */ opencodeModels?: string; home?: string; /** Card H6: hermes's home, whose cache holds Nous's model list and prices; absent, no price is published. */ hermesHome?: string; /** Card H8: each hermes model's newest complete battery run (its figures and the rates it was costed at); one is published only where those are the model's listed rates now. */ measured?: ReadonlyMap<string, { figures: Measured; input: number; output: number ; /** Card BT1: when the rates cache the figures were costed from was read. */ ratesReadAt?: string | null }>; /** Card H8b: models the battery judged unable to win, with the listed rates they were judged at; one is published only where those are the rates now. */ notMeasured?: ReadonlyMap<string, { at: string; input: number; output: number ; ratesReadAt?: string | null }> }): Omit<ProgramCatalogDoc, "default"> {
  const common = {
    kind: "program" as const,
    readAt: options.readAt.toISOString(),
    parallel: options.parallel,
    parallelBasis: options.parallelBasis ?? ("declared" as const),
    ...(options.parallelBasis === "measured" && options.parallelMeasuredAt ? { parallelMeasuredAt: options.parallelMeasuredAt } : {}),
    kinds: ["text"] as ["text"],
    trains: options.trains ?? null,
    trainsReadAt: options.trains === undefined || options.trains === null ? null : (options.trainsReadAt ?? null),
    ...(surface === "codex" && options.cloudAudio ? { takes: codexCloudTakes() } : surface !== "hermes" ? { takes: { kinds: ["image"], count: ARTIFACT_MAX_FILES, bytes: ARTIFACT_MAX_BYTES, mimes: [...PROGRAM_TAKES_MIMES], note: PROGRAM_TAKES_NOTE } } : hermesTakes() ? { takes: hermesTakes()! } : {}),
  };
  const withLevels = <T extends { models: { id: string; label?: string; efforts: string[]; images?: boolean }[] }>(doc: T) => {
    // Card ML1: each level's model is the newest version of its line the program lists (and every living machine, with the effort, within twice the price, not refused);
    // the configured model is the floor. A model moved to that the configured list lacks is added to the catalog's models from the program's own list.
    const lines = options.lines;
    // The owner's own list of a model (its efforts) wins over the program's cache for the same id; a model only the cache lists comes with the cache's.
    const pool: Listed[] = (lines?.pool ?? []).map((p) => {
      const typed = doc.models.find((m) => m.id === p.id);
      return typed ? { ...p, efforts: typed.efforts } : p;
    });
    for (const m of doc.models) if (!pool.some((p) => p.id === m.id)) pool.push({ id: m.id, efforts: m.efforts });
    const resolved: LevelResolved[] = [];
    const chosen: Record<string, { model: string; effort: string }> = {};
    const mine: Record<string, { model: string; efforts: string[] }[]> = {};
    const extra = new Map<string, { id: string; label: string; efforts: string[]; images?: boolean }>();
    for (const [n, level] of Object.entries(options.levels ?? {})) {
      if (lines) mine[n] = runnable(level.model, level.effort, { own: pool, ...(lines.refused ? { refused: lines.refused } : {}) }).map((m) => ({ model: m.id, efforts: [...(m.efforts ?? [])] }));
      const r = lines && lines.peers !== null ? resolveModel(level.model, level.effort, { own: pool, peers: (lines.peers ?? []).map((p) => [...(p.lines?.[n] ?? p.models)]), ...(lines.refused ? { refused: lines.refused } : {}) }) : { model: level.model };
      if (r.model !== level.model && !doc.models.some((m) => m.id === r.model)) {
        const from = pool.find((p) => p.id === r.model);
        extra.set(r.model, { id: r.model, label: r.model, efforts: [...(from?.efforts ?? [])] });
      }
      chosen[n] = { model: r.model, effort: level.effort };
      resolved.push({ level: n, model: r.model, effort: level.effort, ...("movedFrom" in r && r.movedFrom ? { movedFrom: r.movedFrom } : {}), ...("newer" in r && r.newer ? { newer: r.newer } : {}) });
    }
    // Card ML1c: every version this machine could run a level on is one a client may name, whether the level is on it just now or not: a row read a moment ago stays good over a restart
    // (the level is on its floor until the other machines' lists are read) and after a move back.
    for (const { model, efforts } of Object.values(mine).flat()) if (!doc.models.some((m) => m.id === model) && !extra.has(model) && pool.some((p) => p.id === model)) extra.set(model, { id: model, label: model, efforts });
    for (const id of lines?.alsoListed ?? []) {
      if (doc.models.some((m) => m.id === id) || extra.has(id)) continue;
      extra.set(id, { id, label: id, efforts: [...(pool.find((p) => p.id === id)?.efforts ?? [])] });
    }
    const models = [...doc.models, ...extra.values()];
    const { held, unheld } = heldLevels(chosen, models);
    const reason = doc.models.length === 0 ? (options.codexUnreadable ? "its model list is unreadable" : "it lists no models") : `a named model or effort is not among its ${doc.models.length} models`;
    options.onUnheld?.(unheld, reason);
    options.onLines?.(resolved.filter((r) => Object.hasOwn(held, r.level)));
    const withMoves = (n: string) => {
      const r = resolved.find((x) => x.level === n);
      return { ...(r?.movedFrom ? { movedFrom: r.movedFrom } : {}), ...(r?.newer ? { newer: r.newer } : {}) };
    };
    return {
      ...doc,
      models,
      ...(lines?.programVersion ? { programVersion: lines.programVersion } : {}),
      ...(lines?.listReadAt ? { listReadAt: lines.listReadAt } : {}),
      ...(lines ? { listBy: lines.typed ? ("typed" as const) : ("program" as const) } : {}),
      ...(lines && Object.keys(mine).length ? { lines: Object.fromEntries(Object.entries(mine).filter(([n]) => Object.hasOwn(held, n))) } : {}),
      levels: Object.fromEntries(Object.entries(held).map(([n, level]) => [n, { ...level, provider: vendorOf(level.model), ...(typeof models.find((m) => m.id === level.model)?.images === "boolean" ? { images: models.find((m) => m.id === level.model)!.images as boolean } : {}), ...withMoves(n) }])),
    };
  };
  if (surface === "claude-code") {
    return withLevels({
      site: surface,
      provider: "anthropic" as const,
      ...common,
      // Card PU6: the effort names the program says in its own `--help`, where they were read (they come in the pool of `lines`); the table of ours otherwise.
      models: CLAUDE_MODELS.map((m) => ({ id: m.id, label: m.label, efforts: [...(options.lines?.pool?.find((p) => p.id === m.id)?.efforts ?? CLAUDE_EFFORTS)] })),
      efforts: [...(options.lines?.pool?.find((p) => p.id === CLAUDE_MODELS[0]?.id)?.efforts ?? CLAUDE_EFFORTS)],
      namedTools: "exact" as const,
      tools: [...CLAUDE_TOOLS.map((t) => ({ label: t.label, does: t.does, default: t.default })), { label: CLAUDE_NONE.label, does: CLAUDE_NONE.does, default: false }, ...options.mcpNames.filter((n) => MCP_NAME.test(n)).map((n) => ({ label: `${MCP_PREFIX}${n}`, does: `the MCP server "${n}" configured on the mini`, default: false }))],
      ...(options.connectors?.length ? { connectors: [...options.connectors] } : {}),
      permissions: [...CLAUDE_PERMISSIONS],
    });
  }
  if (surface === "opencode" || surface === "hermes") {
    const opencode = surface === "opencode";
    // opencode's efforts are each model's own `variants`, not readable offline: a model listed without them offers none.
    const listed: readonly { id: string; label?: string; efforts?: readonly string[] }[] = options.models ?? [];
    // Card S1: opencode's own cache says which of the listed models take no image; hermes's are the measured lists (card H5).
    const blind = opencode ? readOpencodeBlind(options.opencodeModels ?? opencodeModels(options.home ?? process.env["HOME"] ?? "")) : new Set<string>(HERMES_BLIND);
    // Card H6: hermes's measured sight (HERMES_SEES / HERMES_BLIND) and its model prices, read from the cache hermes keeps.
    const sees = opencode ? new Set<string>() : new Set<string>(HERMES_SEES);
    const rates = !opencode && options.hermesHome ? readHermesRates(options.hermesHome) : new Map<string, HermesRates>();
    // Card BT1: a model's price is the newer of this machine's cache and the rates a standing run or skip was costed from (the other machine's list may be days newer).
    const prices = new Map<string, HermesPrice>(
      [...rates].map(([id, r]) => {
        let price = priceOf(r);
        for (const k of [options.measured?.get(id), options.notMeasured?.get(id)]) {
          if (!k || !k.ratesReadAt || !(Date.parse(k.ratesReadAt) > Date.parse(price.readAt)) || !ratesStand(r, { input: k.input, output: k.output, ratesReadAt: k.ratesReadAt })) continue;
          price = priceOf({ input: k.input, output: k.output, cacheRead: null, readAt: k.ratesReadAt });
        }
        return [id, price];
      }),
    );
    const skippedOf = (id: string): NotMeasured | undefined => {
      const k = options.notMeasured?.get(id);
      const r = rates.get(id);
      return k && r && ratesStand(r, { input: k.input, output: k.output, ratesReadAt: k.ratesReadAt ?? null }) ? { reason: "cannot win at its listed price", at: k.at } : undefined;
    };
    const measuredOf = (id: string): Measured | undefined => {
      if (skippedOf(id)) return undefined;
      const m = options.measured?.get(id);
      const r = rates.get(id);
      return m && r && ratesStand(r, { input: m.input, output: m.output, ratesReadAt: m.ratesReadAt ?? null }) ? m.figures : undefined;
    };
    return withLevels({
      site: surface,
      provider: opencode ? ("opencode" as const) : ("nous" as const),
      ...common,
      models: listed.map((m) => ({ id: m.id, label: m.label ?? m.id, efforts: [...(m.efforts ?? (opencode ? [] : HERMES_EFFORTS))], ...(blind.has(m.id) ? { images: false } : sees.has(m.id) ? { images: true } : {}), ...(vendorOf(m.id) ? { provider: vendorOf(m.id)! } : {}), ...(prices.has(m.id) ? { price: prices.get(m.id)! } : {}), ...(measuredOf(m.id) ? { measured: measuredOf(m.id)! } : {}), ...(skippedOf(m.id) ? { notMeasured: skippedOf(m.id)! } : {}) })),
      efforts: [...(opencode ? OPENCODE_EFFORTS : HERMES_EFFORTS)],
      namedTools: "exact" as const,
      tools: [...(opencode ? OPENCODE_TOOLS : HERMES_TOOLS).map((t) => ({ label: t.label, does: t.does, default: t.default })), ...(opencode ? [{ label: OPENCODE_NONE.label, does: OPENCODE_NONE.does, default: false }] : [])],
      permissions: [...(opencode ? OPENCODE_PERMISSIONS : HERMES_PERMISSIONS)],
    });
  }
  if (surface === "antigravity") {
    // No `none` (contract §17): every antigravity turn is the harness at work with its own tools.
    return withLevels({
      site: surface,
      provider: "google" as const,
      ...common,
      // Contract §20: antigravity also takes video and audio, each up to 400 MB; images stay at `bytes`.
      // Card H4 (contract program-seats §21 addendum): program turn 101 got an 11.7 s m4a's words back, 34 of 36 exact, by one read_file and no shell. Video is not in it: no turn has measured an antigravity video's sound.
      takes: { kinds: ["image", "video", "audio"], count: ARTIFACT_MAX_FILES, bytes: ARTIFACT_MAX_BYTES, bytesByKind: { video: PROGRAM_MEDIA_MAX_BYTES, audio: PROGRAM_MEDIA_MAX_BYTES }, mimes: [...PROGRAM_TAKES_MIMES, ...PROGRAM_MEDIA_MIMES], hears: ["audio", "video"], note: ANTIGRAVITY_TAKES_NOTE },
      models: ANTIGRAVITY_MODELS.map((m) => ({ id: m.id, label: m.label, efforts: [...m.efforts] })),
      efforts: [...ANTIGRAVITY_EFFORTS],
      tools: ANTIGRAVITY_TOOLS.map((t) => ({ label: t.label, does: t.does, default: t.default })),
      permissions: [...ANTIGRAVITY_PERMISSIONS],
    });
  }
  return withLevels({
    site: surface,
    provider: "openai" as const,
    ...common,
    models: options.codexModels ?? readCodexModels(options.codexHome),
    efforts: [...CODEX_EFFORTS],
    tools: [...CODEX_TOOLS.map((t) => ({ label: t.label, does: t.does, default: t.default })), { label: CODEX_NONE.label, does: CODEX_NONE.does, default: false }],
    permissions: [...CODEX_PERMISSIONS],
  });
}

/**
 * Contract program-seats §24 (card D1): a model name a program reported, as the catalog lists it. The longest listed id that is the whole name or a prefix
 * of it followed by `-<effort>` where that model's efforts list the remainder: `gemini-4-neon-high` is `gemini-4-neon` and `high`; a whole name that is a
 * listed id (`gemini-pro-orchestrator-neon`) is that id with no effort. Anything else is null and null; nothing is guessed.
 */
export function splitReportedModel(reported: string | null | undefined, models: readonly { id: string; efforts?: readonly string[] }[]): { model: string | null; effort: string | null } {
  const none = { model: null, effort: null };
  if (!reported) return none;
  let best: { model: string; effort: string | null } | null = null;
  for (const m of models) {
    const effort = reported === m.id ? null : reported.startsWith(`${m.id}-`) && (m.efforts ?? []).includes(reported.slice(m.id.length + 1)) ? reported.slice(m.id.length + 1) : undefined;
    if (effort === undefined) continue;
    // The longest id wins; at one id, the one that names an effort.
    if (!best || m.id.length > best.model.length || (m.id.length === best.model.length && best.effort === null && effort !== null)) best = { model: m.id, effort };
  }
  return best ?? none;
}

/** What this machine's config says its own measured turn read (`programs.surfaces.<surface>.documents`). */
export interface Documents {
  reads: readonly DocumentType[];
  pdf_pictures?: boolean | undefined;
  measured_at: string;
}

/** Card FP1 (contract program-seats §31): the surface's `takes` with the documents this machine has measured: the kinds, their exact types, and a note that says when and what was not read. */
function withDocuments(takes: ProgramCatalogDoc["takes"], documents: Documents | undefined): ProgramCatalogDoc["takes"] {
  if (!documents) return takes;
  const base = takes ?? { kinds: [], count: ARTIFACT_MAX_FILES, bytes: ARTIFACT_MAX_BYTES, mimes: [], note: PROGRAM_TAKES_NOTE };
  const types = (Object.keys(DOCUMENT_MIMES) as DocumentType[]).filter((type) => documents.reads.includes(type));
  const names = { pdf: "PDF", docx: "Word (.docx)", xlsx: "Excel (.xlsx)" };
  return {
    ...base,
    kinds: [...base.kinds, ...(types.includes("pdf") ? ["pdf"] : []), ...(types.some((type) => type !== "pdf") ? ["binary"] : [])],
    mimes: [...base.mimes, ...types.map((type) => DOCUMENT_MIMES[type])],
    note: `${base.note}; ${types.map((type) => names[type]).join(", ")}: read from the inbox in a turn of ours on this machine on ${documents.measured_at.slice(0, 10)}, up to 20 MB a file${types.includes("pdf") ? (documents.pdf_pictures ? ", a PDF page that is only a picture too" : "; a PDF page that is only a picture was not read") : ""}${types.some((type) => type !== "pdf") ? "; binary means the types named in mimes and no other file" : ""}`,
  };
}

export function buildCatalog(surface: Surface, options: Parameters<typeof buildCatalogBody>[1] & { /** Card FP1: this machine's measured documents. */ documents?: Documents | undefined; /** antigravity: the `currentModelId` its login look read, and when. */ defaultRead?: { id: string; at: Date } | null; /** opencode: `default_model` from the config, onebrowser's own pick. */ defaultPick?: string | null }): ProgramCatalogDoc {
  const body = buildCatalogBody(surface, options);
  const takes = withDocuments(body.takes, options.documents);
  let pick: ProgramCatalogDoc["default"] = null;
  if (surface === "antigravity" && options.defaultRead) pick = { ...splitReportedModel(options.defaultRead.id, body.models), readAt: options.defaultRead.at.toISOString() };
  else if (surface === "opencode" && options.defaultPick) pick = { model: options.defaultPick, effort: null, readAt: options.readAt.toISOString() };
  return { ...body, ...(takes ? { takes } : {}), default: pick } as ProgramCatalogDoc;
}
