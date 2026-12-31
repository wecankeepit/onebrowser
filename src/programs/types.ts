/**
 * Program seats (plan 09565ab; contract proposals/program-seats.md §4, §6, §11, §12): what a request asks, what a turn
 * answers, and what each program's adapter must supply. The runner (turn.ts) knows no program by name; an adapter knows
 * its program's flags and its program's lines, and nothing else.
 */
import type { Kept, KeptItem } from "./keep.ts";
import type { Boxed, TurnBox } from "./codex-box.ts";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { CodexSwitches } from "./codex.ts";
import type { Artifact } from "./folder.ts";

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export type Surface = "claude-code" | "codex" | "opencode" | "hermes" | "antigravity";

export interface ProgramMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** A file bloomwinnow's outbox holds for the turn (the bridge's `files` claim, as for a site seat). */
export interface ProgramFileClaim {
  n: number;
  name: string;
  mime: string;
  bytes: number;
  sha256: string;
  path: string;
}

/**
 * One candidate of a placement (front door card F2; contract proposals/inference-front-door.md section 12.3), fully resolved by
 * bloomwinnow: the surface (`site`), the plan it draws on (`sub`, an opaque name such as "openai" or "anthropic"), and the model
 * and effort it asks for. No `model` is the program's own default, the contract's "default".
 */
export interface Candidate {
  /** A program surface (card F2) or a web seat site (card F3); one request's candidates are all on one channel. */
  site: string;
  sub: string;
  model?: string;
  effort?: string;
  /** Program surfaces only (contract section 12.3): the level this candidate runs at, by its own program's name for it. Absent, the request's own. */
  permission?: string;
}

/** Why a candidate is passed over: a fixed set (contract section 12.3). `challenge` is the web channel's (F3); `files` (card S1, §14.4) follows `level_unheld`: the candidate cannot take the request's files. */
export const PASS_REASONS = ["level_unheld", "files", "asleep", "challenge", "signed_out", "crash", "missing", "allowance", "group_provider", "busy"] as const;
export type PassReason = (typeof PASS_REASONS)[number];

export interface PassedOver {
  site: string;
  reason: PassReason;
}

/** What a placement says about itself on the answer: the site placed (none where every candidate was passed over) and the ones passed over. */
export interface PlacementInfo {
  /** The site placed: a program surface or a web seat site. */
  surface?: string;
  passedOver: PassedOver[];
}

/** `searchWith`: the person said the program's search words may go to this search company (opencode asks that once, and nobody is at the screen). */
export interface WebOnly {
  searchWith?: "tinyfish";
  /** The owner said yes to their own instructions file going along, for a program that has no switch against it (`Adapter.heldToWeb.ownFile`: codex). */
  withOwnFile?: true;
}

/** A request as the runner takes it, already parsed by requests.ts. */
export interface ProgramRequest {
  requestId: string;
  surface: Surface;
  /** Card F2: the turn id bloomwinnow's requests of one panel share; never two of one group on one vendor or plan. */
  group?: string;
  /** Card F2: the candidates in order. With these, `surface` is the first one's, and `model` and `effort` below are not set. */
  candidates?: Candidate[];
  /** A model id the surface's catalog holds; absent, the program's own default. */
  model?: string;
  /** One of the surface's efforts, and of the model's own; absent, the program's default. */
  effort?: string;
  /** Catalog tool labels to switch on; none named means the program's own default. */
  tools: string[];
  /** One of the surface's permission levels; absent, the program's default. */
  permission?: string;
  /** Card OS1 (contract program-seats §32), set by requests.ts alone: it came through the bridge to a computer that doesn't allow the levels that skip permission, so a program whose questions the daemon answers gets `plan`'s answers. */
  held?: true;
  /**
   * Card CO1 (contract program-seats §38): the caller asks for the person's own connectors, those that the config's `programs.surfaces.claude-code.connectors` names. Never a
   * refusal: a turn that can't have them (see `connectorsFor`, claude-code.ts) runs without.
   */
  connectors?: true;
  /** Set by requests.ts alone: it came through the bridge to a computer that lends the cloud no tools, so it is run as `AskService.fromCloud` says and not as it asks. */
  answersOnly?: true;
  /** Card NU1, Ask's turns only (no route or bridge parses it): the web and nothing of this computer, where the program can be held to that by its command line. */
  webOnly?: WebOnly;
  /** Card NU8, the front page's sorting only (no route or bridge parses it): no tool of any kind, not the web either; it answers from what it's given. With `tools: ["none"]`. */
  sealed?: true;
  /** With `sealed`: the answer's shape, in Gemini's words for one. A program with a switch for it is held to it; the others are told in the prompt alone. */
  answerShape?: object;
  /** With `sealed`: as `WebOnly.withOwnFile`. */
  withOwnFile?: true;
  /** Contract program-seats §37, set by requests.ts alone: what the turn leaves on this computer goes when it has ended (src/programs/keep.ts). */
  keep?: false;
  /** With `keep: false`: where every turn this request takes says what couldn't go. The same object on every copy of the request. */
  kept?: Kept;
  input: ProgramMessage[];
  files: ProgramFileClaim[];
  /** When the turn must have answered, epoch ms. */
  deadlineMs?: number;
  /** The request was cancelled or expired on the caller's side: the turn stops where it can. */
  cancelled?: () => boolean;
  /** Told the moment the turn has its place among those that run at once. */
  placed?: () => void;
  /** Asked last, after the wait for a place and right before the program starts: why it mustn't after all, or null. */
  beforeStart?: () => Promise<string | null>;
}

/** One step of the program's own record. `summary` goes to the caller only; the store keeps names and sizes. */
export interface TraceItem {
  n: number;
  kind: "status" | "message" | "tool_use" | "tool_result" | "command" | "file_change" | "search" | "mcp" | "error";
  name?: string;
  summary?: string;
  bytes?: number;
  ok?: boolean;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  /** Tokens written to the program's prompt cache this turn. */
  cacheWrite?: number;
  reasoningTokens?: number;
  /** claude-code's `total_cost_usd`: what the turn would list at, not a charge; it ran on the plan. */
  listUsd?: number;
}

/** What was actually used, as read back (§4 `by`). */
export interface By {
  surface: Surface;
  model: string | null;
  effort: string | null;
  tools: string[];
  permissions: string;
  /** Contract §16: true on a turn whose request named no model and no effort, so the program ran its own default. */
  default?: true;
  /**
   * Contract program-seats §24 (card D1): on a turn where the program reported its model, the catalog id and effort that name stands for
   * (`gemini-4-neon-high` is `gemini-4-neon` and `high`), each null where the name cannot be split against the catalog's list. `model` stays as reported.
   */
  defaultModel?: string | null;
  defaultEffort?: string | null;
}

/** One of a plan's windows as its own program reported it while running (card D2 widened): used percent and the reset instant. */
export interface ProgramLimitWindow {
  window: string;
  usedPercent: number;
  resetsAt: string | null;
}

/** The incremental reading of a program's output. */
export interface Parsed {
  /** The program's own final answer, or its last message so far. */
  text: string;
  model: string | null;
  /** Card ML1: the model ids the program's own session listed (ACP `models.availableModels`), where it did; antigravity's look reads it, no turn needed. */
  available?: string[];
  usage: Usage;
  trace: TraceItem[];
  /** The plan's limit was reached; `until` is the program's own reset time, ISO, if it gave one. */
  allowance: { until?: string } | null;
  /** The program says it is not signed in. */
  authRequired: boolean;
  /** The program's own failure words, redacted and cut. */
  failure: string | null;
  /** The program wanted its sign-in renewed, which its box keeps from it (`Boxed.unrenewed`): set from the program's own error lines alone. */
  unrenewed?: true;
  /** A final result line was seen. */
  done: boolean;
  /** The runner must stop the child now: the program is about to spend money beyond the plan (overage), or a line shows a provider other than the plan's (off_plan: the turn is `invalid`), or a turn held to the web has a tool it wasn't given (tools). */
  stop: "overage" | "off_plan" | "tools" | null;
  /** The program's own id for the session this turn made, where its stream shows one (opencode): for the cleanup after the turn. */
  session?: string | null;
  /** The plan's windows the program reported while running (claude-code's `rate_limit_event`), latest per window; absent when it said none. */
  limits?: ProgramLimitWindow[];
}

export interface LineParser {
  /**
   * One line of the program's output. An interactive adapter (a protocol the program speaks over stdio, antigravity's ACP)
   * answers with the lines the runner must write back to the program's stdin; any other adapter returns nothing.
   */
  feed(line: string): string[] | void;
  state(): Parsed;
  /** Interactive adapters: the first lines to write, before the program has said anything. */
  start?(): string[];
}

/** Card CO1: one connector of the person's claude.ai account, as the config names it. */
export interface Connector {
  /** Its name there, "Google Drive". */
  name: string;
  /** Its address, as `claude mcp list` prints it: what the program's own list of allowed servers goes by. */
  url: string;
  /** Its tools that only read: a turn may use these. */
  reads: readonly string[];
  /** Its other tools: a turn isn't offered them. */
  others: readonly string[];
}

export interface TurnSettings {
  /** Card CO1: the connectors this turn has (claude-code); absent, none. */
  connectors?: readonly Connector[];
  /** How this version of the program takes its switches (codex, `CodexSwitches`); absent, as every version so far. */
  switches?: CodexSwitches;
  model?: string;
  effort?: string;
  tools: string[];
  permission?: string;
  /** The turn's working folder. */
  folder: string;
  /** A file for the turn's MCP servers, when the request names any (claude); outside the folder. */
  mcpFile?: string;
  /** The turn's image files (png, jpeg, webp, gif), absolute paths in its inbox, for a program that is handed them with the prompt (codex; opencode and claude-code in a `sealed` turn, which has no tool to open one). */
  images?: string[];
  /** Card TN1: the request carries files (they lie in the turn's inbox); a program whose named tool list is exact reads them only where this is set (opencode's `read`, `glob`, `grep`). */
  files?: true;
  /** Card OS1: see `ProgramRequest.held`. */
  held?: true;
  /** Card NU1: see `ProgramRequest.webOnly`. */
  webOnly?: WebOnly;
  /** Card NU8: see `ProgramRequest.sealed`. */
  sealed?: true;
  /** A file with the answer's shape as a JSON schema, outside the folder (codex); see `ProgramRequest.answerShape`. */
  shapeFile?: string;
}

/** What keeps a turn from what it isn't given; see `Adapter.heldToWeb`. */
export interface Held {
  by: string;
  gate?: true;
  holds(argv: readonly string[], env: Readonly<Record<string, string>>): boolean;
  ownFile?(env: Readonly<Record<string, string>>): { file: string | null; env: Record<string, string> };
}

export interface Adapter {
  surface: Surface;
  provider: "anthropic" | "openai" | "opencode" | "nous" | "google";
  /** Where the program is installed. */
  defaultBinary: string;
  /** Env names the program's own config folder may move. */
  configDirNames: readonly string[];
  /** A turn of the web alone runs in this box (src/programs/codex-box.ts), and isn't started without one: its command line can't keep it from this computer's files. */
  box?(at: TurnBox): Boxed | null;
  /** Asks the program about its sign-in outside any turn, before one starts and where a boxed one, which renews nothing, wanted to (`Boxed.unrenewed`): one that is due is renewed, or any with `force`. */
  renew?(binary: string, env: Readonly<Record<string, string>>, options?: { force?: boolean; cwd?: string }): Promise<boolean>;
  /** Its switches change with its versions: a turn held to the web is started only with those looked at on the version there is (`TurnDeps.switches`). */
  switched?: true;
  /** Permission levels in the program's own words, least to most. */
  permissions: readonly string[];
  /** The program's whole effort list. */
  efforts: readonly string[];
  argv(settings: TurnSettings): string[];
  /** The answer's shape as the program's own switch takes it; absent, it has none that goes with its other switches. */
  shape?(shape: object): object;
  /** The reading of the program's output. `prompt` is the rendered input; only an interactive adapter, which sends it itself, uses it. */
  parser(settings?: TurnSettings, prompt?: string): LineParser;
  /**
   * The program speaks a protocol over stdio (antigravity's ACP) rather than taking its prompt on stdin and answering: the
   * runner writes `parser.start()` and what `feed` returns, and closes stdin when the parser says it is done.
   */
  interactive?: boolean;
  /** What the turn is given on stdin, where that isn't the prompt itself. */
  stdin?(settings: TurnSettings, prompt: string): string | undefined;
  /**
   * Card NU9: an ordinary turn that is given the gate too (src/programs/gate.ts): it opens web pages, and nothing it names could go around the gate or would be hindered by it. A turn with
   * a shell gets none: the gate's variables would reach its commands, and a command needn't heed them.
   */
  gateFor?(settings: Pick<TurnSettings, "tools">): boolean;
  /**
   * Card NU2: what keeps a `webOnly` turn from this computer's files and commands: `by` in words, and `holds`, which looks for it in the arguments and variables the turn is about to
   * start with. The runner starts no `webOnly` turn without it (src/programs/turn.ts): a program told in words alone can be told otherwise by a page it reads.
   * `gate`: it opens addresses from this computer, and is given a gate of its own that refuses all but public ones (card NU9, src/programs/gate.ts).
   * `holds` looks too for the switch that leaves the person's own instructions file out of the turn: it is written for their sessions, and its words came back in answers. `ownFile` is for a
   * program without such a switch: the file it would put in, or null, and the variables that make it read the folder just looked at. With a file there the turn isn't started, unless its owner said yes to that (`WebOnly.withOwnFile`).
   */
  heldToWeb?: Held;
  /** Card NU8: the same for a `sealed` turn, which has no tool at all: the text it's given comes from web pages, and nothing in it may reach this computer or the web. */
  heldToNothing?: Held;
  /**
   * Remove what the program stored for the session this turn made (its id from `Parsed.session`), where the program has no command
   * for it (antigravity keeps files under its app-data folder). `home` is the child's HOME. Never fatal; the turn's own ids only.
   * `whole` (a `keep: false` turn): everything that is named by that id, and not the conversation alone. False where any of it is, or may be, still there.
   */
  removeSession?(sessionId: string, home: string, dataDir?: string, whole?: boolean): boolean;
  /**
   * Before a turn starts (and a login look): what the program's own folders need from the daemon's data folder (antigravity's
   * app-data link to the data disk). `home` is the child's HOME. Never fatal.
   */
  prepare?(home: string, dataDir: string): void;
  /**
   * Variables the adapter sets itself on the child, beside the allowlist (opencode's own config, its switches). Fixed text
   * the daemon writes: never a value taken from the daemon's environment.
   */
  fixedEnv?(settings: TurnSettings): Record<string, string>;
  /** Arguments that remove the session a turn made (given its id), run with the turn's environment and folder once it has ended. */
  sessionCleanup?(sessionId: string): string[];
  /** Contract program-seats §37, for a `keep: false` turn alone: what the program leaves on this computer beyond the turn's folder. Absent, nothing that is known of. */
  leaves?: {
    /** The program's name, as a person knows it. */
    name: string;
    /** The id of the conversation, from what the program writes to its error stream, where its output doesn't say it (`Parsed.session`); null until it has. */
    session?(stderr: string): string | null;
    /** Arguments that remove that conversation, where an ordinary turn leaves it (`sessionCleanup` is for every turn); null for an id that isn't whole, which could stand for another. */
    remove?(sessionId: string): string[] | null;
    /** The program goes on with a turn after the one we started is gone, and holds its conversation while it does. */
    outlives?: true;
    /** Said where the program ran and never told which conversation was this turn's. */
    unsaid?: KeptItem;
    /** What the program itself removes when it next starts, once its copy of the conversation is gone: said where that start didn't come in time. */
    untilStart?: KeptItem;
    /** What stays however well the removing goes. */
    stays: readonly KeptItem[];
  };
  /** The surface serves several models and a turn must name one (the plan-only pins hang on it). */
  requiresModel?: boolean;
  /** What is wrong with a model id for this surface beyond the catalog holding it, or null. */
  checkModel?(model: string): string | null;
  /** A model a request names, as the one the surface's catalog lists it by (hermes's bare name to its `vendor/model`); else as given. */
  canonicalModel?(model: string, listed: readonly string[]): string;
  /**
   * A local look, with no request to anyone, at whether the program's plan login is there (opencode: its model listing has
   * the plan's provider or it does not). `signedIn` is true, false, or null when the look itself failed (then a turn goes on).
   */
  loginCheck?: {
    args: readonly string[];
    signedIn(stdout: string, stderr: string, code: number | null): boolean | null;
    /**
     * A look that needs a conversation with the program rather than one command (antigravity's initialize and new session): it
     * runs the program itself through `spawn`, and answers true, false, or null where the look failed. When set, `args` and
     * `signedIn` are not used.
     */
    /** How long a look is kept before the next one (default a minute); antigravity's costs ~10 s, so ten minutes. */
    ttlMs?: number;
    drive?(options: { binary: string; env: Record<string, string>; cwd: string; spawn: SpawnFn; timeoutMs: number; dataDir?: string; /** Card ML1: told the model ids the new session listed, where it listed any. */ onModels?: (ids: string[]) => void; /** Card D1 (contract §24): the model the program's new session named, where the look read one. */ onModel?: (currentModelId: string) => void; /** Card P6: told why, redacted, where the answer is null, and whether the program could not even be started. */ onFailed?: (why: string, cannotStart: boolean) => void }): Promise<boolean | null>;
  };
  /**
   * The name of the variable that moves the program's whole home (hermes's HERMES_HOME). The daemon makes a folder of its own
   * for it, 0700, and sets it: the owner's own home of that program is never in a turn, and signs in to this one once.
   */
  ownHomeEnv?: string;
  /**
   * Card H2: run on the own home's folder after it is made, before every turn: what the daemon pins in the program's own config there
   * (hermes's `stt.provider: nous`). It throws to refuse the turn (`unavailable`), by words that carry no file's contents.
   */
  prepareHome?(dir: string): void;
}

export type TurnError =
  | { error: "auth_required"; detail: string }
  | { error: "invalid"; detail: string; kind?: string }
  | { error: "unavailable"; kind: "allowance" | "crash" | "busy" | "model" | "unavailable" | "tools"; detail: string; until?: string; retryAfterSec?: number };

export type TurnResult =
  | {
      ok: true;
      text: string;
      finish: "stop" | "deadline";
      by: By;
      usage: Usage;
      trace: TraceItem[];
      artifacts: Artifact[];
      /** Remove the turn's folder: the caller says so once the artifacts are uploaded. */
      cleanup: () => void;
      /** Card F2: set where the request carried candidates. */
      placement?: PlacementInfo;
    }
  | ({ ok: false; trace: TraceItem[]; by: By | null; placement?: PlacementInfo } & TurnError);

/** The prompt as the program reads it on stdin: instructions first, then the conversation. */
export function renderInput(input: readonly ProgramMessage[]): string {
  const system = input.filter((m) => m.role === "system").map((m) => m.content);
  const rest = input.filter((m) => m.role !== "system");
  if (!system.length && rest.length === 1 && rest[0]!.role === "user") return rest[0]!.content;
  return [
    ...(system.length ? [`Instructions:\n${system.join("\n\n")}`] : []),
    ...rest.map((m) => `${m.role === "user" ? "User" : "Assistant"}:\n${m.content}`),
  ].join("\n\n");
}

/** The image types a program is given by name (contract ed966f0: png, jpeg and webp, as the seats take; gif too). */
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/**
 * The line block that names a turn's attached files (images among them) in the prompt, paths relative to the working folder; ""
 * with none. Programs that read files by a tool find them from it; codex is also given the images by its own flag.
 */
export function renderFiles(files: readonly { path: string; mime: string; bytes: number }[]): string {
  if (!files.length) return "";
  return `\n\nAttached files, in your working folder (read each with your file tools; images are pictures to look at):\n${files.map((f) => `- ${f.path} (${f.mime}, ${f.bytes} bytes)`).join("\n")}`;
}

/** A `sealed` turn has no tool to open a file with: its pictures are handed over with the prompt, in the order of the request, and it is told how many. */
export const renderShown = (pictures: number): string => (pictures === 0 ? "" : `\n\n${pictures === 1 ? "One picture comes" : `${pictures} pictures come`} with this message${pictures === 1 ? "" : ", in their order"}.`);

export const NO_STT_LINE = "Do not run any speech-to-text program or model on this machine; if the audio does not reach you directly, say so.";

/** The extensions of audio and video files (hermes's media_input.py list), for a claim whose type says nothing (application/octet-stream). */
const MEDIA_NAME = /\.(?:wav|mp3|m4a|aac|ogg|oga|opus|flac|weba|aiff?|amr|mp4|mov|m4v|mkv|avi|mpe?g|3gp|wmv|flv|webm)$/i;

/** Whether a file claim is audio or video: by its type, or by its name where the type says nothing. */
export function isMediaFile(f: { mime: string; path?: string; name?: string }): boolean {
  return /^(?:audio|video)\//i.test(f.mime.trim()) || (/^application\/octet-stream/i.test(f.mime.trim()) && MEDIA_NAME.test(f.name ?? f.path ?? ""));
}

/** The paragraph a turn's files earn: NO_STT_LINE where any is audio or video (by type, or by name where the type says nothing), else "". */
export function mediaFilesNote(files: readonly { mime: string; path?: string }[]): string {
  return files.some(isMediaFile) ? `\n\n${NO_STT_LINE}` : "";
}

const AUDIO_NAME = /\.(?:wav|mp3|m4a|aac|ogg|oga|opus|flac|weba|aiff?|amr)$/i;

/** Whether a file claim is audio: by its type, or by its name where the type says nothing (application/octet-stream). */
export function isAudioFile(file: { mime: string; path?: string; name?: string }): boolean {
  const mime = file.mime.trim();
  return /^audio\//i.test(mime) || (/^application\/octet-stream/i.test(mime) && AUDIO_NAME.test(file.name ?? file.path ?? ""));
}

/** What the audio route is given for one turn (card N1). */
export interface AudioRunContext {
  requestId: string;
  /** The rendered messages, without the files' own listing: the route says how the audio is carried. */
  input: string;
  /** Every file of the turn, audio and not (card N1b: images and text files go beside the audio as parts of their own). `n` is the claim's number. */
  files: { n?: number; full: string; name: string; mime: string; bytes: number }[];
  /** The model the turn runs on; null where the route's own service picks it (card C1: Codex Cloud runs its own). */
  model: string | null;
  /** A folder of the turn's own, 0700, outside what the turn hands back. */
  workDir: string;
  deadlineAt: number;
  cancelled?: () => boolean;
  /** Contract §37, a `keep: false` turn alone: where the route says what it couldn't remove; `again` has it tried once more at the next start. */
  keep?: { kept: Kept; again: () => void };
}

/** What the audio route answers: the program's way of ending, in the words the turn already maps. */
export type AudioOutcome =
  | { ok: true; text: string; usage: Usage; trace: TraceItem[]; model: string | null; finish: "stop" | "deadline" }
  | { ok: false; kind: "allowance" | "auth_required" | "model" | "crash" | "invalid"; detail: string; until?: string; trace: TraceItem[] };

/**
 * Card N1 (contract §22): a surface whose turns carrying audio go somewhere other than the program's own prompt. Hermes's `chat`
 * path drops audio before the model; its API server sends it.
 */
export interface AudioRoute {
  surface: string;
  /** Card C1: a route that is on only where the config says (codex's cloud route); absent, always on. */
  enabled?: () => boolean;
  /** The model a request carrying audio and naming none runs on; absent where the route's service picks (Codex Cloud). */
  defaultModel?: string;
  /** Why this model cannot take audio, or null where its catalog says it does. `undefined`: the request named none. */
  modelProblem(model: string | undefined): string | null;
  /**
   * Card N1b: why a file that is not audio cannot go beside the audio on this route, or null where it can. `file` is a claim's own file
   * problem (naming it); `model` is a model that takes no such part, by the catalog. Absent: the route takes audio alone.
   */
  fileProblem?(file: { n: number; name: string; mime: string; bytes: number }, model: string | undefined): { kind: "file" | "model"; detail: string } | null;
  run(context: AudioRunContext): Promise<AudioOutcome>;
  /** Contract §37, at a start: removes what a turn that a stopped daemon cut off left with this route, and says in `kept` what stays. */
  forget?(requestId: string, kept: Kept): Promise<void>;
}

/** The most trace items a turn keeps; further steps are counted, not kept. */
export const TRACE_CAP = 500;

/** What a surface's catalog holds, as validation needs it. */
export interface SurfaceCatalog {
  models: { id: string; efforts?: readonly string[] }[];
  tools: { label: string }[];
  /** What the surface publishes that it takes in as files; the documents of a request are held to it (card FP1). */
  takes?: { kinds: readonly string[]; mimes: readonly string[] } | undefined;
  /**
   * Card PU2: whether the program itself may be left to decide on a model the list above does not name (claude-code: a name its own binary holds, or, where the binary could not be
   * read, any well-formed `claude-…` id). Absent: the list is the whole answer, as for every other surface.
   */
  takesUnlisted?: ((model: string) => boolean) | undefined;
}
