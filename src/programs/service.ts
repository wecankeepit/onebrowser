/**
 * The program surfaces as the daemon holds them (program seats, plan 09565ab): which are on, their catalog documents, the
 * heartbeat's per-surface state, and the one `turn` that runs a request. Nothing here exists unless `programs.enabled` is
 * true; with it off the daemon reads no program file, publishes nothing and takes no request.
 */
import { ASK_ORDER, NOT_ASKED } from "../ask/order.ts";
import { SKIP_LEVELS } from "./requests.ts";
import { host } from "../host/index.ts";
import { linkedBinary } from "./current.ts";
import { execFileWithin } from "../run-within.ts";
import { guardedSpawn as nodeSpawn } from "../spawn-guard.ts";
import { PLAN_CREDIT_WAIT_MS } from "../payments/plan-credit.ts";
import { accessSync, constants, mkdirSync, statSync } from "node:fs";
import { newestPerFamily, programFile } from "./claude-names.ts";
import { dirname, join } from "node:path";
import type { ProgramsConfig } from "../config/schema.ts";
import { judge, rowsStanding, rowsWarning, type PastRoster } from "../seats/rows.ts";
import { buildCatalog, opencodeModels, readCodexCache, readHermesList, readOpencodeList, CLAUDE_MODELS, type CodexModel, type LevelResolved, type LineInputs, type ProgramCatalogDoc } from "./catalog.ts";
import type { Listed, PeerList } from "./lines.ts";
import { CLAUDE_EFFORTS, claudeEffortsFromHelp, claudeIdWellFormed } from "./claude-code.ts";
import { ANTIGRAVITY_MODELS } from "./antigravity.ts";
import type { Measured } from "./battery/run.ts";
import { antigravityAdapter } from "./antigravity.ts";
import { claudeAdapter } from "./claude-code.ts";
import { codexAdapter } from "./codex.ts";
import { hermesAdapter, hermesSignIn } from "./hermes.ts";
import { MENTIONS_STAY_TEXT } from "../claude-env.ts";
import { judgeSignInLook, LOCK_MAX_MS, LOOK_MS, type SignInLook } from "./hermes-round.ts";
import { codexCloudRoute, type CloudDeps } from "./codex-cloud.ts";
import { Kept as KeptOfTurn, removeCopy } from "./keep.ts";
import type { UnkeptTurn } from "../store/index.ts";
import { hermesAudioRoute, HermesApiGateway, type ApiTurnDeps, type GatewayDeps } from "./hermes-api.ts";
import { GATEWAY_STOP_MS, gatewayLockDir, OWNS_HOST, settleGateway, type GatewayOps, type GatewaySettled } from "./hermes-gateway.ts";
import { opencodeAdapter } from "./opencode.ts";
import { buildChildEnv } from "./env.ts";
import { claudeJsonPath, McpServers } from "./mcp.ts";
import { memoryRefusalRecorder, ProgramPool } from "./pool.ts";
import { linuxPressure, windowsPressure, readSysctlPressure, reportingPressure } from "./pressure.ts";
import { accountLimit, surfaceLimit, totalLimit, type Limit } from "./limits.ts";
import { TurnShares, type Kept, type TurnStore } from "../computers/turns.ts";
import { effectiveLimit, OWN_BEAT_MAX_MS, PEER_GONE_MS, PeerWatch, shareOrder, type ShareResult } from "./shares.ts";
import { allowanceEnd, CANCEL_LOOK_MS, runProgramTurn, sweepProgramWork, type ProgramStore, type TurnDeps } from "./turn.ts";
import { isAudioFile, type Adapter, type ProgramRequest, type Surface, type TurnResult } from "./types.ts";
import type { HeartbeatWindow } from "./windows.ts";

export const CATALOG_TTL_MS = 5 * 60_000;
/** Card ML1: how long another machine's list of models is kept before it is read again (its catalog is itself rewritten at most every few minutes). */
export const PEER_LISTS_TTL_MS = 2 * 60_000;
/** Card ML1: how long a program's version, read by its own `--version`, is kept. */
export const PROGRAM_VERSION_TTL_MS = 6 * 3_600_000;
/** Card ML1c: words of a fault that passes, or of a limit: whatever else the text says of the model, it is no refusal. */
const PASSING = /overload|at capacity|high demand|temporar|timed? ?out|\bE(?:CONN|NOTFOUND|AI_|NET|PIPE|HOST)|network|connection|rate.?limit|usage limit|limit reached|quota|too many requests|try again (?:later|in|at|shortly|soon|after)|right now|retry(?:ing)? (?:in|after)|(?<!not )retrying|(?:^|[^0-9A-Za-z.\-])(?:429|5\d\d)(?![0-9A-Za-z.\-])|currently unavailable/i;
/** The refused model as it stands in a text once its own name is taken out of it (a name holds dots and dashes), or the words for it. */
const THE_MODEL = "(?:model:?\\s+)?['\"`(]*(?:\\u0000['\"`)]*(?:\\s+model)?|(?:this|the selected|the requested) model)";
/** Card ML1: what a program says when a model is not its to run, unknown to it or not on the plan. Card RV2: the words of each program are in docs/refusal-words.md, one row each, with where it was read. */
const REFUSED_PLAN = new RegExp(`${THE_MODEL}\\s+(?:(?:is |was )?not|isn't|wasn't) (?:available |supported |included )?(?:on|in|under|with|by|for|when using)\\b[^\\n]{0,60}\\b(?:plan|account|tier)\\b|\\bplan (?:does not|doesn't) (?:yet )?(?:include|have|support) (?:access to )?${THE_MODEL}|${THE_MODEL}\\s+is not among the models available to this account|\\bupgrade\\b[^\\n]{0,40}\\bplan\\b[^\\n]{0,20}\\bto use ${THE_MODEL}|\\bnot have access to (?:the )?${THE_MODEL}`, "i");
const REFUSED_UNKNOWN = new RegExp(`issue with the selected model \\(\\u0000|(?:unknown|unsupported|invalid|unrecogni[sz]ed|no such) ${THE_MODEL}|model unavailable: ['"\`]*\\u0000|${THE_MODEL}\\s+(?:(?:was |is )?not found|(?:does not|doesn't|may not) exist|(?:is not|isn't) available|is unavailable|requires a newer version|is not supported(?=\\s*(?:[.,;]|$)))|provider\\.no-route(?:(?![\\w.-]+/[\\w.:-])[^\\n]){0,80}\\u0000|model not found:?\\s+(?:model:?\\s+)?['"\`]*(?:[\\w.-]+/)?\\u0000|${THE_MODEL}\\s+(?:is not a valid model|is no longer free)`, "i");
/**
 * Card ML1: the kind of refusal a failed turn's words say, or null (nothing of the text is kept). Card ML1c: only words about this very model count, by its name (with or without the vendor before
 * it) or as "this model": hermes, opencode and Claude Code ask a smaller model for a title in the same turn, and a plan can lack a tool too. A refusal remembered wrongly would hold the
 * level back until the program's next version with nobody noticing, so a text in doubt is none.
 */
export function refusalKind(detail: string, model: string): "unknown_model" | "not_on_plan" | null {
  if (PASSING.test(detail)) return null;
  // Card RV2b: a bare "try again" is a passing state, but "upgrade … and try again" is how codex refuses a model that needs a newer version.
  if (/try again/i.test(detail) && !/upgrade|newer version/i.test(detail)) return null;
  // Card RV2d: codex's warning that goes on with fallback figures, and a sub-agent's model, are no word about the turn's model.
  let text = detail.replaceAll("\u0000", " ").replace(/unknown model\s+[`'"]?[^\s`'"]+[`'"]?\s+is used\.?(?:\s*this will use fallback model metadata\.?)?/gi, " ").replace(/unknown model\s+[`'"]?[^\s`'"]+[`'"]?\s+for spawn_agent[^\n]*/gi, " ");
  // Card RV2d: the name with its vendor first; the bare name after, and where the request names a vendor, not behind another one ("opencode/x" is not "opencode-go/x"), nor with a tag
  // behind it ("x:free" is not "x").
  const vendored = model.includes("/");
  for (const [name, behind] of [[model, "(?<![0-9A-Za-z.\\-])"], [model.slice(model.lastIndexOf("/") + 1), vendored ? "(?<![0-9A-Za-z.\\-/])" : "(?<![0-9A-Za-z.\\-])"]] as const) {
    if (name) text = text.replace(new RegExp(`${behind}${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9A-Za-z\\-]|\\.\\d|:[0-9A-Za-z])`, "gi"), "\u0000");
  }
  // Card RV2b: a name straight after for/with/of/using/in is a feature of the model ("Fast mode for X", "1M context for X"), not the model: it is taken out of the text.
  // Card RV2c: only that occurrence goes out of the text; another occurrence of the name ("Error in X: Model not found: X") still says what it says.
  text = text.replace(/\b(?:for|with|of|using|in)\s+['"`(]*\u0000['"`)]*/gi, " ");
  if (REFUSED_PLAN.test(text)) return "not_on_plan";
  if (REFUSED_UNKNOWN.test(text)) return "unknown_model";
  return null;
}
const PEER_GONE_SECONDS = PEER_GONE_MS / 1000;

/** Why a surface starts nothing on a shared account just now, in words (no node's name beyond the config's, no figure but counts and seconds). */
function waitingWords(surface: string, result: ShareResult): string {
  switch (result.why) {
    case "unread":
      return `${surface}: this node has not yet read the other node's heartbeat; no turn starts here on it until it has, since the other node may have borrowed its share`;
    case "handshake":
      return `${surface}: this node's heartbeat was missing for a while or has just started; no turn starts here on it until the other node's heartbeat has been read after this node's was written`;
    case "unpublished":
      return `${surface}: this node wants the other node's share and has not yet written that in its heartbeat; the share is used only after it is written and the other node read again`;
    case "unconfirmed":
      return `${surface}: this node's heartbeat says it wants the other node's share; the share is used only if the other node, read again after that, is still gone`;
    case "own_beat_stale":
      return `${surface}: this node's own heartbeat has not been written for ${Math.round(OWN_BEAT_MAX_MS / 1000)} s; no turn starts here on it until it is, since the other node may by now take this node for gone and use its share`;
    case "stale_look":
      return `${surface}: this node's last read of the other node's heartbeat is old; no turn starts here on it until a read is made`;
    case "divided":
      return `${surface}: by the list of computers no turn is this one's now; the page says why`;
    default:
      return `${surface}: another node says it is still using this node's share; no turn starts here on it until it says it has given it up`;
  }
}
/** How long a local login look is kept: each turn would otherwise pay for a program start. */
export const LOGIN_TTL_MS = 60_000;
/** How long a program that a turn found signed out isn't counted on for the paired service's requests, where it has no look of its own (`ProgramService.answers`). */
export const SIGNED_OUT_TRIED_AGAIN_MS = 60 * 60_000;
/** A look that failed is kept shorter, so a broken program is not started at every heartbeat. */
export const LOGIN_FAILED_TTL_MS = 15_000;
/** Card P6: how many looks in a row come to nothing before the heartbeat says the surface cannot run. */
export const LOOKS_FAILED_DRIVER = 2;
/**
 * How long a first "no plan provider in the listing" waits for a second look to agree (card O1). The program's own `models`
 * listing sometimes stalls ~5 s at start and answers an empty list with exit 0 (27 of 5,274 looks in its log, 11 to 15 December
 * 2026, and each of the 21 signed-out marks the log covers sits on one of them); the next look 15 s later is nearly always fine.
 */
export const LOGIN_RECHECK_MS = 10 * 60_000;
/** Card PS1: a first "no" is forgotten after this long without a second: the next is a first again. */
export const LOGIN_DOUBT_MAX_MS = 60 * 60_000;
/** Card PS1: a "signed out" is no look if this machine's own line was down at any moment from this long before the look began to its end. */
export const LOGIN_LINE_LEAD_MS = 60_000;
/** The longest a look that is a conversation with the program (antigravity's new session, ~10 s) is waited for. */
export const LOGIN_DRIVE_TIMEOUT_MS = 45_000;

export interface SurfaceHeartbeat {
  driver: { ok: boolean; why?: DriverWhy; until?: string };
  /** `windows` (front-door card F1, contract §12.1): the plan's windows still ahead of their reset, from the readings kept; absent where there are none. */
  allowance: { out: boolean; until?: string; /** Card A1 (§25): whether the program named `until` (true) or onebrowser set it, 60 minutes after the failure (false). Present with `until`. */ untilSaid?: boolean; windows?: HeartbeatWindow[]; /** Card N1: plain words for why, where the allowance is out on a rule of onebrowser's own (hermes: plan credit only). */ note?: string; /** Card HC1: offered, and a turn waits for one fresh reading of the plan credit first (hermes; `out` is false, `note` says so). */ readsFirst?: true };
}

/**
 * Why a driver is not ok, the fixed set (contract §7.3 and front-door §12.1). A program surface says `missing` (the program is not on the
 * mini) and `signed_out` today; the rest are the web sites' words, carried here so one reader of the heartbeat knows one set.
 */
export const DRIVER_WHY = ["asleep", "challenge", "signed_out", "allowance", "crash", "missing"] as const;
export type DriverWhy = (typeof DRIVER_WHY)[number];

/** How long a boxed turn that wanted a renewal waits before the sign-in is looked at: a renewal somebody else has under way is done by then. */
const RENEW_WAIT_MS = 5_000;
/** How long a turn waits for the look at the sign-in before it starts all the same. The look itself goes on: stopped in the middle of a renewal, the new token would be lost. */
const LOOK_WAIT_MS = 10_000;
/**
 * A look that didn't answer is not tried again for this long. One that did stands for no time at all: codex renews a sign-in with five minutes or less left, and one can come to
 * that between two starts, which would then each renew it.
 */
const LOOK_FAILED_MS = 5 * 60_000;
/** Contract §37: how long the removing of one turn's leavings may take at a start, where no answer waits for it. */
const LEFT_WAIT_MS = 60_000;

export interface ProgramServiceDeps {
  /** Card lw-restart-turns: names work that a restart would cut, by its kind alone; returns what ends it (`Registry.underWay`). */
  underWay?: (label: string) => () => void;
  config: () => ProgramsConfig | null;
  /** Card DF1: the model a request naming none runs on a surface (the table file's pick where listed, else the config's `default_model`); absent, the config's alone. */
  defaultModel?: (surface: Surface) => string | undefined;
  store: ProgramStore & { failRunningProgramTurns(): number; unkeptTurns?(): UnkeptTurn[] };
  /** `<DATA_DIR>/program-work`. */
  root: string;
  env: () => Readonly<Record<string, string | undefined>>;
  home: string;
  record: TurnDeps["record"];
  /** Card PS1: whether this machine's own line was certainly down at some moment from `from` to `to` (epoch ms): a look that said "signed out" then is no look. */
  lineDown?: (from: number, to: number) => boolean;
  /** Card QT1: the models a surface's catalog held and no longer does (their words), or none (null): standing on the dashboard until they are back or 14 days have passed. */
  noteRows?: (scope: string, words: string | null) => void;
  fetchFile?: TurnDeps["fetchFile"];
  fetchFileTo?: TurnDeps["fetchFileTo"];
  spawn?: TurnDeps["spawn"];
  /** Card D2 widened: the plan's windows a turn's program reported. */
  limits?: TurnDeps["limits"];
  pressure?: () => Promise<number> | number;
  /** Runs a program's local login look (its model listing); the default is execFile with a short timeout. */
  /** Card H2: hermes's home where it is not `<data>/hermes-home` beside `root` (scripts/program-turn.mjs --home, to measure in a home that is signed in); absent, the daemon's own. */
  hermesHome?: string;
  /** Card H1: how hermes's gateway is found, signalled and waited for; a test's own. */
  gateway?: GatewayOps;
  /** Card N1: the audio route's own gateway and turn (a test's spawn, http, ports, ffmpeg); absent, the real ones. */
  audio?: { gateway?: Partial<Omit<GatewayDeps, "home" | "lockDir" | "binary" | "env" | "record">>; turn?: Omit<ApiTurnDeps, "gateway">; /** Card C1: Codex Cloud's route (a test's git, codex, ffmpeg runner). */ cloud?: Partial<Pick<CloudDeps, "run" | "tools" | "git" | "runMs" | "now">> };
  look?: (command: string, args: string[], options: { env: Record<string, string>; cwd: string; timeoutMs?: number }) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  /**
   * Card ML1 (contract program-seats §30): the models the other living machines' catalogs of a surface list (`nodes/{node}/catalog/{surface}`; a machine without a fresh heartbeat does not
   * count, nor one that has no catalog of the surface), or null where they could not be read. Absent: this machine is the only one, and no peer holds a level back.
   */
  /**
   * Card ML1: the installed program's version, by its own `--version` (`execVersion` is the real one, wired in main.ts). Absent, no version is read but codex's, from its own cache,
   * and the catalog's `programVersion` stays absent (a test's fake program is never run for it).
   */
  version?: (command: string, options: { env: Record<string, string>; cwd: string; timeoutMs?: number }) => Promise<string | null>;
  peerCatalogs?: (surface: Surface) => Promise<readonly PeerList[] | null>;
  /** Card ML1: the model names a Claude Code binary holds (`scanClaudeNames`); absent, claude-code's list is the table of ours, flagged. */
  claudeNames?: (file: string) => Promise<string[]>;
  /** As `TurnDeps.switches`: codex's, from its look once a version. */
  switches?: TurnDeps["switches"];
  /** As `TurnDeps.box`, for a test. */
  box?: TurnDeps["box"];
  /** In place of an adapter's `renew`, for a test. */
  renew?: (surface: string, binary: string, env: Readonly<Record<string, string>>, options: { force: boolean }) => Promise<boolean>;
  /** In place of `RENEW_WAIT_MS` and `LOOK_WAIT_MS`, for a test. */
  renewWaitMs?: number;
  lookWaitMs?: number;
  /** Card PU6: the effort names the installed Claude Code says in its `--help` (`execClaudeEfforts`); absent, or null for a read that found none, the table of ours (`CLAUDE_EFFORTS`) stands. */
  claudeEfforts?: (file: string, options: { env: Record<string, string>; cwd: string }) => Promise<readonly string[] | null>;
  /** Card PU2: the version of a surface the newest `program.version` event names (the events table is never trimmed), or null; the first read after a start compares with it. */
  lastVersionSaid?: (surface: Surface) => string | null;
  /** Card PU3: `<data>/programs`, where the versions of a program that we keep are, and the link `current` of each; absent (a test's), no link is looked for. */
  programsDir?: string;
  executable?: (path: string) => boolean;
  /** Front-door card F1: a surface's allowance windows still ahead of their reset, for the heartbeat; absent, none are said. */
  windows?: (surface: Surface, now: number) => HeartbeatWindow[];
  /**
   * Card N1: a surface the owner allows only on plan credit (hermes). Out, with plain words, while the plan credit is spent or unread;
   * absent, no surface is gated. Read live at every heartbeat and every turn: a stale reading must close the gate without anything running.
   */
  planCredit?: (surface: Surface, now: number) => { out: boolean; note?: string; readsFirst?: true } | null;
  /**
   * Card HC1: one fresh reading of the surface's plan credit, now (hermes: the Nous billing page); true when a reading younger than the rule's
   * two hours is in the store when it ends. Absent or false, a turn on an old figure is refused as it always was.
   */
  refreshCredit?: (surface: Surface) => Promise<boolean>;
  /** Card NC1: the reason the plan credit cannot be read now, in plain words, where the page is known to be signed out; null otherwise. Words only: a refusal's code and kind do not change. */
  creditWhy?: (surface: Surface) => string | null;
  /** Card N1: when the surface's newest turn in the store ended or began (ms), for a daemon that has not run one since it started. */
  lastTurnAt?: (surface: Surface) => number | null;
  /** Card H8: each hermes model's newest complete battery run (figures and the rates it was costed at), for `measured` in the catalog; absent, none is published. */
  measured?: () => ReadonlyMap<string, { figures: Measured; input: number; output: number; /** Card BT1: when the rates cache the figures were costed from was read. */ ratesReadAt?: string | null }>;
  /** Card P2: another node's own per-node heartbeat (`HoldsStore.heartbeat`), for the shares of an account two nodes take (`parallel_peers`); absent or failing, no share is borrowed. */
  peerHeartbeat?: (node: string) => Promise<Record<string, unknown> | null>;
  /** Card SN1: this node's name, for the one-heir rule with three or more nodes on a surface; absent, the rule is the two-node one. */
  self?: () => string | undefined;
  /** Card P2: told when the turns running change on a node that shares an account, so its heartbeat shows the count at once (the peer reads it before it starts a turn). */
  onSharesChange?: () => void;
  /** The person's computers by the settings' one list (this one among them; empty: none), the document they share (none: this one has no place there), and where this one keeps its part. */
  computers?: { list: () => readonly string[]; self?: () => string; store?: TurnStore; load: () => Kept | null; save: (kept: Kept | null) => void };
  /** Card H8b: each hermes model the battery judged unable to win (`notMeasured` in the catalog), with the rates it was judged at. */
  notMeasured?: () => ReadonlyMap<string, { at: string; input: number; output: number; ratesReadAt?: string | null }>;
  now?: () => number;
}

const ADAPTERS: Record<Surface, Adapter> = { "claude-code": claudeAdapter, codex: codexAdapter, opencode: opencodeAdapter, hermes: hermesAdapter, antigravity: antigravityAdapter };

/**
 * What the owner types in a terminal on the mini to sign a program in, from each program's own `--help` (read 15 December 2026): opencode
 * `auth login`, codex `login`, claude `auth login`, hermes `auth add nous --type oauth` into the daemon's own home (the one command that names its program by path). Antigravity's `agy` has no
 * sign-in command in its help (its sign-in is the app's), so none is named. Text only; the daemon never runs it.
 */
export function signInCommand(surface: Surface, hermesHome: string): string | null {
  switch (surface) {
    case "opencode":
      return "opencode auth login";
    case "codex":
      return "codex login";
    case "claude-code":
      return "claude auth login";
    case "hermes":
      return hermesSignIn(hermesHome);
    case "antigravity":
      return null;
  }
}

/** The default local login look: the program run with a few arguments, a short timeout, its words kept. */
function lookExec(command: string, args: string[], options: { env: Record<string, string>; cwd: string; timeoutMs?: number }): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFileWithin(command, args, { env: options.env, cwd: options.cwd, timeout: options.timeoutMs ?? 20_000, maxBuffer: 2_000_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? ((error as unknown as { code: number }).code) : null) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** macOS's memory pressure level for the daemon's pool; 1 where it cannot be read (a measuring script does not: `measuredPressure`, card RP1). */
async function sysctlPressure(): Promise<number> {
  return (await readSysctlPressure()) ?? 1;
}

/**
 * The first version number in a program's `--version` words. A `v` may come before it (Hermes: `Hermes Agent v1.1.0 (<date>) · stable · local <12 of the commit>`; a `+3.g<sha>` follows only with
 * commits on top of the tag): there is no word boundary between `v` and `1`, so the number is asked for after a character that is no part of a number or a word.
 */
export const VERSION_IN_WORDS = /(?:^|[^0-9A-Za-z.])v?(\d+\.\d+(?:\.\d+)?(?:[-.+][0-9A-Za-z]+)*)/;

/** Hermes' `--version` may run its update check and, on a first start, its migration before it prints (card PU4): 60 s, not 10. */
export const HERMES_VERSION_MS = 60_000;

/** Card ML1: `<program> --version`, its first version number, or null where it printed none or did not answer in 10 s. */
export function execVersion(command: string, options: { env: Record<string, string>; cwd: string; timeoutMs?: number }): Promise<string | null> {
  return new Promise((resolve) => {
    const { timeoutMs, ...rest } = options;
    execFileWithin(command, ["--version"], { ...rest, timeout: timeoutMs ?? 10_000, maxBuffer: 200_000 }, (error, stdout, stderr) => {
      if (error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code !== "number") return resolve(null);
      const found = VERSION_IN_WORDS.exec(`${stdout}\n${stderr}`.slice(0, 2_000));
      resolve(found?.[1] ? found[1].slice(0, 40) : null);
    });
  });
}

/** Card PU6: `<claude> --help`, and the effort names it says (`claudeEffortsFromHelp`); null where it did not answer in 10 s or says none. Never a session: `--help` starts none. */
export function execClaudeEfforts(command: string, options: { env: Record<string, string>; cwd: string }): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFileWithin(command, ["--help"], { ...options, timeout: 10_000, maxBuffer: 400_000 }, (error, stdout) => {
      if (error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code !== "number") return resolve(null);
      resolve(claudeEffortsFromHelp(String(stdout)));
    });
  });
}

/** Card NU1: each program's command, for `host.findProgram`. hermes is left out: it is installed by the daemon's own round or named by its path. */
const PROGRAM_COMMANDS: Partial<Record<Surface, string>> = Object.fromEntries([...ASK_ORDER, ...NOT_ASKED].map((row) => [row.surface, row.command]));

export class ProgramService {
  readonly #deps: ProgramServiceDeps;
  readonly #pool: ProgramPool;
  /** Card P2: the other nodes' heartbeats as last read, and the borrowed part last said per surface. */
  readonly #watch: PeerWatch;
  /** The turns divided by the list of computers (src/computers/turns.ts), for every program without shares written by hand. */
  readonly turns: TurnShares;
  #taking: { at: number; for: unknown; value: Record<string, number | "hand"> } | null = null;
  readonly #borrowed = new Map<string, number>();
  /** The borrowed share each surface last wanted (what its heartbeat is to say), the figure a beat was last asked to carry, and the one a beat has been written for. */
  #lastAck: number | null = null;
  #shakeAfter: number | null = null;
  readonly #publishedAt = new Map<string, number>();
  readonly #wanted = new Map<string, number>();
  readonly #absentSaid = new Set<string>();
  #published = new Map<string, number>();
  /** Card SN1 (three or more nodes): per surface, what the last acknowledged heartbeat said it has from each lender and since when; what the next one is to say; the peers whose shares differ. */
  #publishedFrom = new Map<string, Record<string, number>>();
  readonly #publishedFromAt = new Map<string, Record<string, number>>();
  readonly #lenders = new Map<string, Record<string, number>>();
  readonly #mismatchSaid = new Map<string, string>();
  readonly #waiting = new Map<string, boolean>();
  readonly #mcp: McpServers;
  readonly #catalogs = new Map<Surface, { at: number; doc: ProgramCatalogDoc; cloud: boolean; pick: string }>();
  /** Card D1 (contract §24): the model a program's own session named when nothing was set, from its login look, and when (ms). */
  readonly #defaultReads = new Map<Surface, { id: string; at: number }>();

  constructor(deps: ProgramServiceDeps) {
    this.#deps = deps;
    // Card K1: both limits are asked at every look, so a config change resizes the pool at once; a turn already running is never cut.
    this.#watch = new PeerWatch({ read: async (node) => (deps.peerHeartbeat ? deps.peerHeartbeat(node) : Promise.reject(new Error("no reader"))), peers: () => this.#peerNodes(), ...(deps.now ? { now: deps.now } : {}) });
    this.turns = new TurnShares({
      self: () => deps.computers?.self?.() ?? deps.self?.() ?? "mini",
      list: () => deps.computers?.list() ?? [],
      taking: () => this.#takes(),
      running: () => this.#pool.counts().bySurface,
      store: deps.computers?.store ?? { me: () => null, read: async () => null, write: async () => false },
      load: () => deps.computers?.load() ?? null,
      save: (kept) => deps.computers?.save(kept),
      record: deps.record,
    });
    this.#pool = new ProgramPool({ onMemoryRefusal: memoryRefusalRecorder(deps.record, deps.now ?? Date.now), onChange: () => { if (this.#peerNodes().length > 0) deps.onSharesChange?.(); }, perSurface: (surface) => this.share(surface).value, total: () => this.#total(), pressure: deps.pressure ?? (process.platform === "linux" ? reportingPressure(() => linuxPressure(), (event) => deps.record(event)) : process.platform === "win32" ? () => windowsPressure() : sysctlPressure), ...(deps.now ? { now: deps.now } : {}) });
    this.#mcp = new McpServers(() => claudeJsonPath(deps.env(), deps.home));
    this.#api = new HermesApiGateway({
      home: () => this.#hermesHome(),
      lockDir: () => join(dirname(deps.root), "hermes-gateway-locks"),
      binary: () => this.binary("hermes"),
      env: deps.env,
      record: deps.record,
      ...(deps.audio?.gateway ?? {}),
    });
    this.#audioRoute = hermesAudioRoute({ gateway: this.#api, home: () => this.#hermesHome(), ...(deps.audio?.turn ?? {}) });
    this.#cloudRoute = codexCloudRoute({
      config: () => (this.surfaces().includes("codex") ? (deps.config()?.surfaces.codex?.cloud_audio ?? null) : null),
      root: () => join(dirname(deps.root), "codex-cloud"),
      binary: () => this.binary("codex"),
      env: deps.env,
      home: deps.home,
      platform: process.platform,
      record: deps.record,
      ...(deps.audio?.cloud ?? {}),
    });
  }

  /** Card N1: hermes's own gateway with the API server on, for turns carrying audio (src/programs/hermes-api.ts). */
  readonly #api: HermesApiGateway;
  readonly #audioRoute;
  /** Card C1: codex's audio goes to Codex Cloud where the config names a repository. */
  readonly #cloudRoute;

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** Levels that do not hold are said once per change, not at every rebuild of the catalog; a build with none unheld forgets what was said, so the next episode is said again (card P1). */
  readonly #unheldSaid = new Map<Surface, string>();
  #saidUnheld(surface: Surface, numbers: string[], reason: string): void {
    if (numbers.length === 0) {
      this.#unheldSaid.delete(surface);
      return;
    }
    const key = `${numbers.join(",")}|${reason}`;
    if (this.#unheldSaid.get(surface) === key) return;
    this.#unheldSaid.set(surface, key);
    this.#deps.record({ level: "warn", type: "program.level_unheld", msg: `${surface}: levels ${numbers.join(",")} of the owner's table do not hold against its catalog (${reason}); they are left out of it` });
  }

  /**
   * Card P1: codex's model cache is rewritten in place by codex and is sometimes unreadable for a few minutes. The last good list is kept and the
   * catalog built from it; each episode is said once when it begins ("unreadable; last good list kept (age N min)", or none to keep) and its end once.
   */
  #codex: { good: CodexModel[] | null; goodAt: number; since: number | null } = { good: null, goodAt: 0, since: null };
  #codexModels(codexHome: string): { models: CodexModel[]; unreadable: boolean } {
    const read = readCodexCache(codexHome);
    const now = this.#now();
    const state = this.#codex;
    if (read.ok) {
      if (state.since !== null) this.#deps.record({ level: "info", type: "program.cache_recovered", msg: `codex: its model cache is readable again after ${Math.round((now - state.since) / 60_000)} min (${read.models.length} models, codex ${read.clientVersion})` });
      this.#codex = { good: read.models, goodAt: now, since: null };
      return { models: read.models, unreadable: false };
    }
    // A computer with no Codex has no cache to read, and nothing to say about it.
    if (state.since === null && this.#exists(this.binary("codex"))) {
      state.since = now;
      const kept = state.good !== null ? `last good list kept (age ${Math.round((now - state.goodAt) / 60_000)} min, ${state.good.length} models)` : "no earlier list to keep; its levels stay unheld until it reads";
      this.#deps.record({ level: "warn", type: "program.cache_unreadable", msg: `codex: its model cache is unreadable (${read.why}); ${kept}` });
    }
    return { models: state.good ?? [], unreadable: true };
  }

  /** Card P6: the looks in a row that came to nothing, by surface, until one answers: said at the first, and in the heartbeat from the second. */
  readonly #lookFailed = new Map<Surface, number>();
  readonly #logins = new Map<Surface, { at: number; ok: boolean | null; running: Promise<boolean | null> | null; doubtAt?: number; doubted?: boolean }>();

  /**
   * Whether the surface's program has its plan login in reach, by the program's own local look (no request): true, false, or
   * null where the look failed or the program has no such look. Kept for LOGIN_TTL_MS, unless a `fresh` one is asked for. An answer of false marks the surface
   * signed out in the store, and true clears a mark of the same kind, so the heartbeat says it.
   *
   * A command look's first "no" on a surface not already marked is NOT taken (card O1): it answers null, which a turn goes on
   * through (a program truly signed out says so itself, and that marks it), and is looked at again after LOGIN_TTL_MS while a doubt stands (a "no" waiting for its second), after LOGIN_FAILED_TTL_MS for a look that came to nothing.
   * The mark comes only from a second "no" at least LOGIN_RECHECK_MS after the first, and within LOGIN_DOUBT_MAX_MS of it (card PS1: opencode wrote 48 "signed out" events between 7 and 23 December, 3 of them on 23 December; clearing was never logged, so how many were short is not known; the one stretch measured, 23 December, lasted 5 min 20 s: set 23:22:27Z, cleared by 23:27:47Z). A driven look (antigravity's) is taken as it answers.
   */
  #checkLogin(surface: Surface, fresh = false): Promise<boolean | null> {
    const check = ADAPTERS[surface].loginCheck;
    if (!check || !this.#exists(this.binary(surface))) return Promise.resolve(null);
    const held = this.#logins.get(surface);
    if (held?.running) return held.running;
    if (!fresh && held && held.at > 0 && this.#now() - held.at < (held.ok === null && held.doubted !== true ? LOGIN_FAILED_TTL_MS : (check.ttlMs ?? LOGIN_TTL_MS))) return Promise.resolve(held.ok);
    const adapter = ADAPTERS[surface];
    const cwd = this.#deps.root;
    const running = (async (): Promise<boolean | null> => {
      await null; // the entry below is set before this body goes on
      const began = this.#now();
      let ok: boolean | null = null;
      let failed: string | null = null;
      let noStart = false;
      try {
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const child = buildChildEnv(this.#deps.env(), adapter.configDirNames);
        Object.assign(child.env, adapter.fixedEnv?.({ tools: [], folder: cwd }) ?? {});
        if (check.drive) ok = await check.drive({ binary: this.binary(surface), env: child.env, cwd, spawn: this.#deps.spawn ?? nodeSpawn, timeoutMs: LOGIN_DRIVE_TIMEOUT_MS, dataDir: dirname(this.#deps.root), onModels: (ids) => { this.#agyList.models = ids.map((id) => ({ id, efforts: null })); this.#agyList.at = this.#now(); this.#catalogs.delete(surface); }, onModel: (id) => this.#defaultReads.set(surface, { id, at: this.#now() }), onFailed: (why, cannotStart) => ((failed = why), (noStart = cannotStart)) });
        else {
          const seen = await (this.#deps.look ?? lookExec)(this.binary(surface), [...check.args], { env: child.env, cwd });
          ok = check.signedIn(seen.stdout, seen.stderr, seen.code);
        }
      } catch {
        ok = null;
      }
      // Card PS1: opencode lists its models from an online catalog and reads a list without its plan provider as "signed out"; antigravity's session look fails. A "signed out"
      // said while this machine had no line is no look: nothing is marked, nothing is said, and it is looked at again after LOGIN_FAILED_TTL_MS.
      if (ok === false && this.#deps.lineDown?.(began - LOGIN_LINE_LEAD_MS, this.#now()) === true) ok = null;
      if (ok === null && failed !== null) {
        const before = this.#lookFailed.get(surface) ?? 0;
        // A program that cannot be started at all is certain at once; a look that came to nothing may be one bad moment.
        this.#lookFailed.set(surface, Math.max(before + 1, noStart ? LOOKS_FAILED_DRIVER : 0));
        if (before === 0) this.#deps.record({ level: "warn", type: "program.look_failed", msg: `${surface}: its sign-in look came to nothing, so whether it can run is not known: ${failed as string}` });
      } else if (ok !== null && this.#lookFailed.delete(surface)) {
        this.#deps.record({ level: "info", type: "program.look_recovered", msg: `${surface}: its sign-in look answers again` });
      }
      const before = this.#deps.store.programSurface(surface);
      let doubtAt = held?.doubtAt;
      let doubted = false;
      if (ok === false && !check.drive && before?.signedOut !== true) {
        const waited = doubtAt === undefined ? null : this.#now() - doubtAt;
        if (waited !== null && waited >= LOGIN_RECHECK_MS && waited <= LOGIN_DOUBT_MAX_MS) doubtAt = undefined;
        else {
          // A "no" before the recheck is the first again, not a second: its time stays; one long after it is a new first.
          if (waited === null || waited > LOGIN_DOUBT_MAX_MS) doubtAt = this.#now();
          ok = null;
          doubted = true;
        }
      } else if (ok === true) doubtAt = undefined;
      this.#logins.set(surface, { at: this.#now(), ok, running: null, ...(doubtAt !== undefined ? { doubtAt } : {}), ...(doubted ? { doubted } : {}) });
      if (ok !== null) {
        if (before?.signedOut !== !ok) {
          this.#deps.store.setProgramSurface({ surface, allowanceOut: before?.allowanceOut ?? false, allowanceUntil: before?.allowanceUntil ?? null, allowanceAt: before?.allowanceAt ?? null, signedOut: !ok }, new Date(this.#now()));
          if (!ok) this.#deps.record({ level: "warn", type: "program.signed_out", msg: `${surface}: its plan login is not in reach (its own local model listing has no plan provider)` });
          else if (before?.signedOut === true) this.#deps.record({ level: "info", type: "program.signed_in", msg: `${surface}: signed in again (its plan login is in reach)` });
        }
      }
      return ok;
    })();
    this.#logins.set(surface, { at: held?.at ?? 0, ok: held?.ok ?? null, running, ...(held?.doubtAt !== undefined ? { doubtAt: held.doubtAt } : {}) });
    return running;
  }

  /** At boot: turns a stopped daemon left running are failed, and its folders removed. */
  start(): void {
    if (!this.enabled()) return;
    this.#deps.store.failRunningProgramTurns();
    sweepProgramWork(this.#deps.root, this.#deps.record);
    // Read before any turn of this run is marked. The start doesn't wait for it.
    const marked = this.#deps.store.unkeptTurns?.() ?? [];
    // One whose title goes with the program's next start is removed here and now, each in a call of its own, so that any look of this run begins after it. The others take their turn.
    const first = (turn: UnkeptTurn) => (ADAPTERS[turn.surface as Surface] as Adapter | undefined)?.leaves?.untilStart !== undefined;
    for (const some of [...marked.filter(first).map((turn) => [turn]), marked.filter((turn) => !first(turn))]) void this.#removeLeft(some).catch(() => undefined);
    this.#watch.start();
    this.turns.start();
  }

  /**
   * Contract program-seats §37: what a stopped daemon's `keep: false` turns left with their programs, removed by the ids they were marked with, and never by looking for others. Each is tried
   * once and its mark dropped, so that one that can't be removed isn't asked for at every start; an event says what stays.
   */
  async #removeLeft(marked: readonly UnkeptTurn[]): Promise<void> {
    let settled = false;
    for (const turn of marked) {
      const surface = turn.surface as Surface;
      const adapter = ADAPTERS[surface] as Adapter | undefined;
      // Nobody waits for these: each command has its own limit.
      const kept = new KeptOfTurn(LEFT_WAIT_MS);
      try {
        if (!adapter) continue;
        const audio = turn.way === "audio" ? [this.#audioRoute, this.#cloudRoute].find((r) => r.surface === surface) : undefined;
        if (audio?.forget) await audio.forget(turn.requestId ?? "", kept);
        else if (turn.session === null) {
          if (adapter.leaves?.unsaid) kept.add(adapter.leaves.unsaid);
        } else {
          // Its gateway may still hold the turn, and Hermes removes none that is at work.
          if (adapter.leaves?.outlives && !settled) await this.#endHermesWork(0);
          settled ||= adapter.leaves?.outlives === true;
          const env = buildChildEnv(this.#deps.env(), adapter.configDirNames).env;
          Object.assign(env, adapter.fixedEnv?.({ tools: [], folder: this.#deps.root }) ?? {}, adapter.ownHomeEnv ? { [adapter.ownHomeEnv]: this.#hermesHome() } : {});
          mkdirSync(this.#deps.root, { recursive: true, mode: 0o700 });
          await removeCopy(adapter, turn.session, { kept, home: env["HOME"] ?? "", dataDir: dirname(this.#deps.root), run: (args) => (this.#deps.look ?? lookExec)(this.binary(surface), args, { env, cwd: this.#deps.root }) });
        }
        const failed = kept.list();
        const title = turn.session !== null ? adapter.leaves?.untilStart : undefined;
        // The first look of a run, which comes anyway and is made once whoever asks for it. One whose conversation is still there keeps its title.
        const cleared = title && !failed.length && this.surfaces().includes(surface) && (await this.#checkLogin(surface)) === true;
        const words = [...failed, ...(title && !cleared ? [title] : []), ...(adapter.leaves?.stays ?? [])].map((k) => k.what).join("; ");
        this.#deps.record({ level: failed.length ? "warn" : "info", type: "program.unkept", msg: `${surface}: ${failed.length ? "not all" : "what could be"} removed of a turn that was to leave nothing, cut off when the daemon stopped${words ? `; still here: ${words}` : ""}` });
      } catch (error) {
        this.#deps.record({ level: "warn", type: "program.unkept", msg: `${surface}: what a turn that was to leave nothing left when the daemon stopped could not be removed (${(error as NodeJS.ErrnoException).code ?? "failed"})` });
      } finally {
        this.#deps.store.dropUnkept?.(turn.turnId);
      }
    }
  }

  /**
   * Contract §37: the sign-in look, run now whatever the last one said, for what the program clears only as it starts (antigravity's titles). It is the look every other caller has: it asks
   * nothing, and a turn or a look that comes meanwhile waits for this one. Not beside a look that began earlier, which may have started before there was something to clear, nor beside any turn but
   * the one that asks for it. True where the program made its session, so that it had started.
   */
  async #startOnce(surface: Surface): Promise<boolean> {
    if (this.#closed || !this.surfaces().includes(surface) || this.updating(surface) || this.running(surface) > 1 || this.#logins.get(surface)?.running) return false;
    return (await this.#checkLogin(surface, true)) === true;
  }

  /** Ends what Hermes's gateway still has at work, by stopping it, where no turn runs there but the `mine` that ask for it. A turn that comes meanwhile waits for it, as for any stop. */
  async #endHermesWork(mine: 0 | 1): Promise<void> {
    if (this.#hermesActive.n > mine) return;
    this.#gatewayQuiet = this.#gatewayQuiet.then(() => this.#settleGateway(mine ? "after" : "before"));
    await this.#gatewayQuiet;
  }

  enabled(): boolean {
    return this.#deps.config()?.enabled === true;
  }

  /** The surfaces on now, in a fixed order. */
  surfaces(): Surface[] {
    const config = this.#deps.config();
    if (!config?.enabled) return [];
    // The first two are on unless a config says off; opencode, hermes (contract §10) and antigravity (§17) only when a config says on.
    return [...(["claude-code", "codex"] as const).filter((s) => config.surfaces[s]?.enabled !== false), ...(["opencode", "hermes", "antigravity"] as const).filter((s) => config.surfaces[s]?.enabled === true)];
  }

  /**
   * The surfaces this computer can answer for now: the program is there, and it isn't signed out as last seen. A program with a look of its own (opencode,
   * antigravity) loses its mark by that look. One without keeps it until a turn ends well, so after SIGNED_OUT_TRIED_AGAIN_MS it counts again: the next request
   * tries it, and a program that was signed in again meanwhile is back without anybody asking it something first.
   */
  answers(): Surface[] {
    return this.surfaces().filter((surface) => {
      if (!this.#exists(this.binary(surface))) return false;
      const state = this.#deps.store.programSurface(surface);
      if (state?.signedOut !== true) return true;
      return ADAPTERS[surface].loginCheck === undefined && !(this.#now() - Date.parse(state.updatedAt) < SIGNED_OUT_TRIED_AGAIN_MS);
    });
  }

  /** Of those, the ones that could start a turn here now or soon: not one whose turns are all the other computers'. For how requests are taken. */
  answersRequests(): Surface[] {
    return this.answers().filter((surface) => this.turns.limit(surface) !== 0);
  }

  /** Each program that could start a turn here, with the most at once this computer would run alone; "hand": shared by hand in the settings. */
  takes(): Record<string, number | "hand"> {
    return this.#takes();
  }
  /** The turns that run now, by program. */
  runningNow(): Record<string, number> {
    return this.#pool.counts().bySurface;
  }
  /**
   * The programs that count in the division, each with the most turns it runs here alone. One that isn't installed or is signed out as last seen doesn't, so that
   * its turns are the others'; asked for something here all the same, it counts again, since that turn is what finds out whether it was signed in meanwhile.
   */
  #takes(): Record<string, number | "hand"> {
    const config = this.#deps.config();
    const now = this.#now();
    // Asked at every look of the pool, and each answer looks for files.
    if (this.#taking && this.#taking.for === config && now >= this.#taking.at && now - this.#taking.at < 1_000) return this.#taking.value;
    const answers = new Set<string>(this.answers());
    const value: Record<string, number | "hand"> = {};
    for (const surface of this.surfaces()) {
      if (Object.keys(config?.surfaces?.[surface]?.parallel_peers ?? {}).length > 0) value[surface] = "hand";
      else if (answers.has(surface) || (this.#exists(this.binary(surface)) && this.#pool.waitingFor(surface) > 0)) value[surface] = surfaceLimit(config, surface).value;
    }
    this.#taking = { at: now, for: config, value };
    return value;
  }

  /** The most turns the pool lets run at once, across every surface; for how many requests to take. */
  capacity(): { running: number; waiting: number; total: number } {
    const counts = this.#pool.counts();
    return { running: counts.running, waiting: counts.waiting, total: this.#total() };
  }

  /** Card P2: one round of reads of the other nodes' heartbeats now (the watch makes one every 30 s from `start`); a test's and a restart's. */
  readPeers(): Promise<void> {
    return this.#watch.tick();
  }

  /** Card P2: the nodes whose shares any surface names, which are the ones whose heartbeats are read. */
  #peerNodes(): string[] {
    const config = this.#deps.config();
    if (!config?.enabled) return [];
    const nodes = new Set<string>();
    for (const surface of Object.values(config.surfaces)) for (const node of Object.keys(surface?.parallel_peers ?? {})) nodes.add(node);
    return [...nodes];
  }

  /** Card SN1: whether the surface is one of three or more nodes' shares, where a share has one heir (contract §14.5a); the name this node goes by is then needed. */
  #heirs(surface: string): string | null {
    const config = this.#deps.config();
    const peers = config?.surfaces?.[surface as keyof NonNullable<typeof config>["surfaces"]]?.parallel_peers;
    const self = this.#deps.self?.();
    return self !== undefined && peers !== undefined && Object.keys(peers).length >= 2 && accountLimit(config, surface) !== undefined ? self : null;
  }

  /** Card SN1: every node's share of the surface as this node's config has them (the map its heartbeat says as `shares`). */
  #sharesMap(surface: string, self: string): Record<string, number> {
    const config = this.#deps.config();
    return { ...config?.surfaces?.[surface as keyof NonNullable<typeof config>["surfaces"]]?.parallel_peers, [self]: surfaceLimit(config, surface).value };
  }

  /** The rule alone (src/programs/shares.ts), asked in memory: nothing is said and nothing remembered. */
  #shareNow(surface: string): ShareResult {
    const config = this.#deps.config();
    const part = this.turns.limit(surface);
    if (part !== null) return { value: part, borrowed: 0, from: [], capped: false, waiting: part === 0, why: part === 0 ? "divided" : null, wanted: 0, shaken: true };
    const self = this.#heirs(surface);
    return effectiveLimit({ surface, own: surfaceLimit(config, surface).value, account: accountLimit(config, surface), peers: config?.surfaces?.[surface as keyof NonNullable<typeof config>["surfaces"]]?.parallel_peers, watch: this.#watch, now: this.#now(), published: this.#published.get(surface) ?? 0, ...(this.#publishedAt.has(surface) ? { publishedAt: this.#publishedAt.get(surface)! } : {}), selfStale: this.#selfStale(), ...(this.#shakeAfter !== null ? { shakeAfter: this.#shakeAfter } : {}), ...(self !== null ? { self, publishedFrom: this.#publishedFrom.get(surface) ?? {}, publishedFromAt: this.#publishedFromAt.get(surface) ?? {} } : {}) });
  }

  /** Card SH2: the surfaces of a shared account on which this node starts nothing just now, so that its catalogs leave `parallel` out. Asked each second by the bridge's watch. */
  waitingShares(): string[] {
    const config = this.#deps.config();
    return this.surfaces().filter((s) => (this.turns.limit(s) !== null || (Object.keys(config?.surfaces?.[s]?.parallel_peers ?? {}).length > 0 && accountLimit(config, s) !== undefined)) && this.#shareNow(s).waiting);
  }

  /**
   * Card P2 (contract multi-node §13.3): the most turns this node starts on a surface now: its own share, and a gone peer's share added, never above the
   * account's figure (src/programs/shares.ts). Asked at every look of the pool, so a peer's return takes effect at the next one and no turn is cut. The
   * change of a borrowed share is said once, in counts and a node's name.
   */
  share(surface: string): ShareResult {
    const config = this.#deps.config();
    const result = this.#shareNow(surface);
    // A peer that has never written a heartbeat document has never run, so it can have borrowed nothing: this node keeps its own share, and says so once.
    for (const node of Object.keys(config?.surfaces?.[surface as keyof NonNullable<typeof config>["surfaces"]]?.parallel_peers ?? {})) {
      if (this.#watch.look(node, this.#now()).status === "absent" && !this.#absentSaid.has(node)) {
        this.#absentSaid.add(node);
        this.#deps.record({ level: "warn", type: "program.share_peer_absent", msg: `${surface}: ${node} has no heartbeat document at all, so it has never run and can be using none of the share; this node keeps its own` });
      }
    }
    // Card SN1: living peers whose shares differ from this node's config (or say none): nothing is borrowed on the surface while any, and it is said once for each change.
    const unlike = (result.mismatch ?? []).join(", ");
    if (unlike !== (this.#mismatchSaid.get(surface) ?? "")) {
      this.#mismatchSaid.set(surface, unlike);
      this.#deps.record(unlike
        ? { level: "warn", type: "program.share_mismatch", msg: `${surface}: ${unlike} says other shares of this account than this node's config has, or none; this node borrows nothing on it until they agree` }
        : { level: "info", type: "program.share_mismatch_ended", msg: `${surface}: every living node says the shares this node's config has; borrowing is allowed again` });
    }
    // A borrowed share wanted (or given up) is written about at once; it is used only after that write (`published`).
    if (result.wanted !== (this.#wanted.get(surface) ?? 0)) {
      this.#wanted.set(surface, result.wanted);
      this.#deps.onSharesChange?.();
    }
    const before = this.#borrowed.get(surface) ?? 0;
    const waitedBefore = this.#waiting.get(surface) ?? false;
    if (result.waiting !== waitedBefore) {
      this.#waiting.set(surface, result.waiting);
      this.#deps.record({ level: "info", type: "program.share_waiting", msg: result.waiting ? waitingWords(surface, result) : `${surface}: this node runs up to ${result.value} turns at once again` });
    }
    if (result.borrowed !== before) {
      this.#borrowed.set(surface, result.borrowed);
      const peers = result.from.join(", ");
      this.#deps.record(result.borrowed > 0
        ? { level: "warn", type: "program.share_borrowed", msg: `${surface}: ${peers} has been gone for ${Math.round(PEER_GONE_SECONDS)} s or more by its own heartbeat; this node now runs up to ${result.value} turns at once (its own ${surfaceLimit(config, surface).value}, the account's ${accountLimit(config, surface)})` }
        : { level: "info", type: "program.share_returned", msg: `${surface}: ${before > 0 ? "the borrowed share is given back" : "the share changed"}; this node runs up to ${result.value} turns at once${result.capped ? " (the other node's running turns count against the account)" : ""}` });
    }
    return result;
  }

  /** Whether this node's own heartbeat is missing (none acknowledged since the process started) or older than OWN_BEAT_MAX_MS: it starts nothing on a shared surface. */
  #selfStale(): boolean {
    return this.#lastAck === null || this.#now() - this.#lastAck > OWN_BEAT_MAX_MS;
  }

  heartbeatWritten(written?: Record<string, unknown>): void {
    const now = this.#now();
    let reread = false;
    if (this.#lastAck === null || now - this.#lastAck > OWN_BEAT_MAX_MS) {
      this.#shakeAfter = now;
      reread = true;
    }
    this.#lastAck = now;
    // What the acknowledged document carried, and nothing else: a figure said by another beat still in flight is not this one's.
    const carried = new Map<string, number>();
    const shares = written?.["programShares"];
    if (shares && typeof shares === "object") {
      for (const [surface, value] of Object.entries(shares as Record<string, unknown>)) {
        const borrowed = (value as { borrowed?: unknown } | null)?.borrowed;
        if (typeof borrowed === "number" && Number.isInteger(borrowed) && borrowed >= 0 && borrowed <= 1_000) carried.set(surface, borrowed);
      }
    }
    // Card SN1: and the part of each lender's share it said (`from`), each with the time of the acknowledgement of that figure.
    const carriedFrom = new Map<string, Record<string, number>>();
    if (shares && typeof shares === "object") {
      for (const [surface, value] of Object.entries(shares as Record<string, unknown>)) {
        const from = (value as { from?: unknown } | null)?.from;
        if (!from || typeof from !== "object") continue;
        const parts: Record<string, number> = {};
        for (const [lender, n] of Object.entries(from as Record<string, unknown>)) if (typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 1_000) parts[lender] = n;
        carriedFrom.set(surface, parts);
      }
    }
    for (const [surface, parts] of carriedFrom) {
      const before = this.#publishedFrom.get(surface) ?? {};
      const at = { ...(this.#publishedFromAt.get(surface) ?? {}) };
      for (const lender of new Set([...Object.keys(parts), ...Object.keys(before)])) {
        if ((parts[lender] ?? 0) !== (before[lender] ?? 0) || at[lender] === undefined) {
          at[lender] = now;
          if ((parts[lender] ?? 0) > 0) reread = true;
        }
      }
      this.#publishedFromAt.set(surface, at);
    }
    this.#publishedFrom = carriedFrom;
    for (const [surface, figure] of carried) {
      if (figure !== (this.#published.get(surface) ?? 0) || !this.#publishedAt.has(surface)) {
        this.#publishedAt.set(surface, now);
        if (figure > 0) reread = true;
      }
    }
    for (const surface of this.#published.keys()) if (!carried.has(surface)) this.#publishedAt.set(surface, now);
    this.#published = carried;
    // The read that makes it usable follows the write at once (a round trip), not at the next 30-second round.
    if (reread && this.#peerNodes().length > 0) {
      const timer = setTimeout(() => void this.#watch.tick(), 2);
      timer.unref?.();
    }
  }


  /** The pool the turns run in (a test starts turns in it to measure the shares with real counts). */
  pool(): ProgramPool {
    return this.#pool;
  }

  /** The most program turns in all: `parallel_total`, or `parallel_total_borrowed` while a surface is using a gone peer's share (and the config names it). */
  #total(): number {
    const config = this.#deps.config();
    const base = totalLimit(config).value;
    const lifted = config?.parallel_total_borrowed;
    if (lifted === undefined || lifted <= base) return base;
    for (const surface of this.surfaces()) if (this.share(surface).borrowed > 0) return lifted;
    return base;
  }

  /** Card P2: what this node says of its shares in its own heartbeat copy (`programShares`): turns running, the most it starts now (`limit`: what it may start, not its configured share), and the part of a gone peer's share it wants (`borrowed`: from intent, used only once acknowledged and read again). Nothing where no surface names a peer. */
  shareFields(): Record<string, unknown> {
    const config = this.#deps.config();
    const running = this.#pool.counts().bySurface;
    const out: Record<string, { running: number; limit: number; borrowed: number; from?: Record<string, number>; shares?: Record<string, number> }> = {};
    for (const surface of this.surfaces()) {
      if (Object.keys(config?.surfaces?.[surface]?.parallel_peers ?? {}).length === 0) continue;
      const share = this.share(surface);
      const self = this.#heirs(surface);
      if (self === null) {
        out[surface] = { running: running[surface] ?? 0, limit: share.value, borrowed: share.wanted };
        continue;
      }
      // Card SN1 (contract §14.5a): with three or more nodes it also names the lenders, each with the larger of the part wanted now and the turns still running over its share
      // (the turns above this node's own share, counted against the lenders in the order), and the shares as the config has them. `borrowed` stays their sum.
      const own = surfaceLimit(config, surface).value;
      const parts = share.parts ?? {};
      const before = this.#lenders.get(surface) ?? {};
      let left = Math.max(0, (running[surface] ?? 0) - own);
      const from: Record<string, number> = {};
      const named = this.#sharesMap(surface, self);
      for (const lender of shareOrder(named).filter((n) => n in before || n in parts)) {
        const figure = Math.max(parts[lender] ?? 0, Math.min(before[lender] ?? 0, left));
        if (figure > 0) from[lender] = figure;
        left = Math.max(0, left - figure);
      }
      this.#lenders.set(surface, from);
      out[surface] = { running: running[surface] ?? 0, limit: share.value, borrowed: Object.values(from).reduce((a, b) => a + b, 0), from, shares: named };
    }
    return Object.keys(out).length > 0 ? { programShares: out } : {};
  }

  /** Card K1 (§28): the heartbeat's `programTotal`, the most program turns in all and how that is known; read from the config at each call. */
  totalLimit(): Limit {
    return totalLimit(this.#deps.config());
  }

  binary(surface: Surface): string {
    const known = this.#deps.config()?.surfaces[surface]?.binary ?? (this.#deps.programsDir ? linkedBinary(this.#deps.programsDir, surface) : null);
    if (known !== null && known !== undefined) return known;
    const usual = ADAPTERS[surface].defaultBinary;
    // Card NU1: only where the settings ask for it, and only when the usual place has nothing.
    const command = PROGRAM_COMMANDS[surface];
    if (this.#deps.config()?.find !== true || command === undefined || this.#exists(usual)) return usual;
    return host.findProgram(command, { env: this.#deps.env(), home: this.#deps.home }) ?? usual;
  }

  /** Card NU9: the person's own instructions file that would go into a web-only turn of this program, where nothing keeps it out; null for none. */
  ownFile(surface: Surface): string | null {
    const adapter = ADAPTERS[surface];
    return adapter.heldToWeb?.ownFile?.(buildChildEnv(this.#deps.env(), adapter.configDirNames).env).file ?? null;
  }

  /** Card NU1: whether a turn that names no model could run: the program picks its own, or one is chosen for it. */
  hasModel(surface: Surface): boolean {
    return ADAPTERS[surface].requiresModel !== true || this.#defaultModel(surface) !== undefined;
  }

  /** Card NU8: the most turns of this surface at once as things stand: its share, within the most turns in all. */
  room(surface: Surface): number {
    return Math.min(this.share(surface).value, this.#total());
  }

  /** Card NU8: what a waiting turn of this surface waits for as things stand, whoever's turns fill the places. */
  heldBy(surface: Surface): "surface" | "any" | null {
    return this.#pool.heldBy(surface);
  }

  #exists(path: string): boolean {
    if (this.#deps.executable) return this.#deps.executable(path);
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  // ---------- Card ML1 (contract program-seats §30): a level follows its line ----------

  /** Other machines' lists of a surface, as last read; `lists: null` until one read has been made (no level moves before then). */
  readonly #peerLists = new Map<Surface, { at: number; lists: readonly PeerList[] | null; reading: boolean }>();
  /** The installed program's version by its own `--version`, as last read. */
  readonly #versions = new Map<Surface, { at: number; version: string | null; reading: boolean }>();
  /** What each level was last said to run on, so that a move is said once; `held` is each reason said once. */
  readonly #levelSaid = new Map<string, string>();
  readonly #heldSaid = new Set<string>();
  /** antigravity's own list as its login look read it (the session's `availableModels`), when it has. */
  readonly #agyList: { models: Listed[] | null; at: number | null } = { models: null, at: null };

  #peersFor(surface: Surface): readonly PeerList[] | null {
    const read = this.#deps.peerCatalogs;
    if (!read) return [];
    const held = this.#peerLists.get(surface);
    if ((!held || (!held.reading && this.#now() - held.at >= PEER_LISTS_TTL_MS))) {
      const entry = { at: this.#now(), lists: held?.lists ?? null, reading: true };
      this.#peerLists.set(surface, entry);
      void read(surface)
        .then((lists) => lists, () => null)
        .then((lists) => {
          const before = JSON.stringify(entry.lists);
          entry.lists = lists ?? entry.lists;
          entry.reading = false;
          entry.at = this.#now();
          // A change shows at the next publish: the catalog is built again then, not mid-turn and not at once.
          if (lists !== null && JSON.stringify(lists) !== before) this.#catalogs.delete(surface);
        });
    }
    return (this.#peerLists.get(surface) ?? held)?.lists ?? null;
  }

  /** The model names the installed claude binary holds, by the program's real path, size and time (a version is a file of its own, or a package replaces the one file); read once, in the background. */
  readonly #claudeNames = new Map<string, { names: string[] | null; at: number | null; reading: boolean }>();

  #claudeNamesOf(): { names: string[]; at: number } | null {
    const scan = this.#deps.claudeNames;
    if (!scan) return null;
    const binary = this.binary("claude-code");
    let real: string;
    let key: string;
    try {
      real = programFile(binary);
      const { size, mtimeMs } = statSync(real);
      key = `${real}|${size}|${mtimeMs}`;
    } catch {
      return null;
    }
    let held = this.#claudeNames.get(key);
    if (!held) {
      held = { names: null, at: null, reading: true };
      this.#claudeNames.set(key, held);
      const entry = held;
      void scan(real)
        .then((names) => {
          entry.names = names.length ? names : null;
          entry.at = this.#now();
        })
        .catch(() => undefined)
        .finally(() => {
          entry.reading = false;
          if (entry.names) this.#catalogs.delete("claude-code");
        });
    }
    return held.names && held.at !== null ? { names: held.names, at: held.at } : null;
  }

  /** Card PU6: the effort names of the claude binary that runs, by its path, size and time like the model names; read once in the background. */
  readonly #claudeEfforts = new Map<string, { efforts: string[] | null; reading: boolean }>();

  #claudeEffortsOf(): string[] | null {
    const read = this.#deps.claudeEfforts;
    if (!read) return null;
    const binary = this.binary("claude-code");
    let key: string;
    try {
      const real = programFile(binary);
      const { size, mtimeMs } = statSync(real);
      key = `${real}|${size}|${mtimeMs}`;
    } catch {
      return null;
    }
    let held = this.#claudeEfforts.get(key);
    if (!held) {
      held = { efforts: null, reading: true };
      this.#claudeEfforts.set(key, held);
      const entry = held;
      void (async () => {
        try {
          const dir = join(this.#deps.root, "version-look");
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          const child = buildChildEnv(this.#deps.env(), ADAPTERS["claude-code"].configDirNames);
          const words = await read(binary, { env: child.env, cwd: dir });
          entry.efforts = words && words.length >= 2 ? [...words] : null;
        } catch {
          // The table of ours stands.
        }
        entry.reading = false;
        if (entry.efforts) this.#catalogs.delete("claude-code");
      })();
    }
    return held.efforts;
  }

  /** The installed program's version, read in the background by `--version` (codex: its own cache says); the last read, or undefined until one comes. */
  #versionOf(surface: Surface, cacheVersion?: string): string | undefined {
    if (cacheVersion) return cacheVersion;
    const held = this.#versions.get(surface);
    if (this.#deps.version && (!held || (!held.reading && this.#now() - held.at >= PROGRAM_VERSION_TTL_MS)) && this.#exists(this.binary(surface))) {
      const entry = { at: this.#now(), version: held?.version ?? null, reading: true };
      this.#versions.set(surface, entry);
      void (async () => {
        try {
          const dir = join(this.#deps.root, "version-look");
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          const child = buildChildEnv(this.#deps.env(), ADAPTERS[surface].configDirNames);
          // Hermes' `--version` runs its update check in the home it finds: ours, never the owner's own.
          if (surface === "hermes") child.env["HERMES_HOME"] = this.#hermesHome();
          const found = await this.#deps.version!(this.binary(surface), { env: child.env, cwd: dir, ...(surface === "hermes" ? { timeoutMs: HERMES_VERSION_MS } : {}) });
          if (found) {
            entry.version = found;
            // Card PU2: a change of the program's version is an event of its own (the store of versions is the events table): the first read since this start, and each later change.
            // The first read after a start is compared with the last version the events table says (a change during a stop is told as a change, not as a first read).
            const before = held?.version ?? this.#deps.lastVersionSaid?.(surface) ?? null;
            if (found !== before) {
              this.#deps.record({ level: "info", type: "program.version", msg: before ? `${surface} ${before} -> ${found}` : `${surface} ${found} (first read)` });
            }
          }
        } catch {
          // The version stays unknown; nothing is said.
        }
        entry.reading = false;
        entry.at = this.#now();
        if (entry.version !== null) this.#catalogs.delete(surface);
      })();
    }
    return held?.version ?? undefined;
  }

  /** What a catalog build needs to move a level (see `LineInputs`): the program's own list where it has one, else the table of ours, flagged. */
  #linesFor(surface: Surface, codexRead: { models: CodexModel[]; unreadable: boolean } | null, codexHome: string): LineInputs {
    const version = this.#versionOf(surface, surface === "codex" ? this.#codexVersion : undefined);
    const refusedRows = this.#deps.store.levelRefused?.(surface, version ?? null) ?? [];
    const base = { peers: this.#peersFor(surface), refused: new Set(refusedRows.map((r) => r.model)), ...(version ? { programVersion: version } : {}) };
    if (surface === "hermes") {
      const list = readHermesList(this.#hermesHome());
      return { ...base, pool: list.models, ...(list.readAt ? { listReadAt: list.readAt } : {}) };
    }
    if (surface === "opencode") {
      const list = readOpencodeList(opencodeModels(this.#deps.home));
      return { ...base, pool: list.models, ...(list.readAt ? { listReadAt: list.readAt } : {}) };
    }
    if (surface === "codex") {
      let readAt: string | undefined;
      try {
        readAt = statSync(join(codexHome, "models_cache.json")).mtime.toISOString();
      } catch {
        readAt = undefined;
      }
      return { ...base, pool: (codexRead?.models ?? []).map((m) => ({ id: m.id, efforts: m.efforts })), ...(readAt ? { listReadAt: readAt } : {}) };
    }
    if (surface === "antigravity") {
      // Its own session lists its models where the login look has read them; before that, and where the session lists none, the table of ours stands, flagged.
      const own = this.#agyList.models;
      const typed = ANTIGRAVITY_MODELS.map((m): Listed => ({ id: m.id, efforts: [...m.efforts] }));
      if (own && own.length) return { ...base, pool: own.map((m) => typed.find((t) => t.id === m.id) ?? m), ...(this.#agyList.at ? { listReadAt: new Date(this.#agyList.at).toISOString() } : {}) };
      return { ...base, typed: true, pool: typed };
    }
    // Card PU6: the efforts the program says in its own `--help` where that has been read; the table of ours otherwise (and for a model of ours the table lists).
    const efforts = this.#claudeEffortsOf() ?? [...CLAUDE_EFFORTS];
    const typed = CLAUDE_MODELS.map((m): Listed => ({ id: m.id, efforts: [...efforts] }));
    // The names the installed binary holds (card ML1): every one is a model the program can name, so the pool is the table of ours and these, and the newest of each family is listed in the catalog.
    const held = this.#claudeNamesOf();
    if (!held) return { ...base, typed: true, pool: typed };
    const pool = [...typed, ...held.names.filter((id) => !typed.some((t) => t.id === id)).map((id): Listed => ({ id, efforts: [...efforts] }))];
    return { ...base, pool, listReadAt: new Date(held.at).toISOString(), alsoListed: newestPerFamily([...typed.map((t) => t.id), ...held.names]) };
  }

  /** The `lines` of each surface's last catalog, for a refusal to find the newer version it is about. */
  readonly #lastLines = new Map<Surface, ProgramCatalogDoc["lines"]>();
  /** Codex's `client_version` as its cache says, for the catalog's `programVersion` (no program is run for it). */
  #codexVersion: string | undefined;

  /** Card ML1: the events: a level that now runs on another model than it last was said to (`level.moved`), and a newer version passed over, once for each reason (`level.held_back`). */
  #sayLevels(surface: Surface, rows: readonly LevelResolved[]): void {
    for (const r of rows) {
      const key = `${surface}:${r.level}`;
      const was = this.#levelSaid.get(key);
      const wasModel = was ?? null;
      if (r.movedFrom && wasModel !== r.model) {
        this.#deps.record({ level: "info", type: "level.moved", msg: `${surface} level ${r.level}: now on ${r.model}, the newest version of the line ${r.movedFrom} is on (the configured floor)` });
        this.#levelSaid.set(key, r.model);
      } else if (!r.movedFrom && wasModel !== null) {
        this.#deps.record({ level: "info", type: "level.moved", msg: `${surface} level ${r.level}: back on ${r.model}, the configured model` });
        this.#levelSaid.delete(key);
      }
      if (r.newer) {
        const held = `${key}:${r.newer.model}:${r.newer.why}`;
        if (!this.#heldSaid.has(held)) {
          this.#heldSaid.add(held);
          this.#deps.record({ level: "warn", type: "level.held_back", msg: `${surface} level ${r.level}: ${r.newer.model} is newer than ${r.model} but not taken (${r.newer.why})` });
        }
      }
    }
  }

  noteRefusal(request: ProgramRequest, result: TurnResult): void {
    if (result.ok || !request.model || !this.#deps.store.noteLevelRefused) return;
    // Card ML1c: a program turn that failed is always `crash` (runProgramTurn), a refused model too, so the words decide and not the kind.
    if (result.error === "unavailable" && (result.kind === "allowance" || result.kind === "busy")) return;
    const kind = refusalKind(result.detail ?? "", request.model);
    if (kind === null) return;
    // The newer versions this machine offers of a level's line, whether the level is on them just now or not; never the configured model itself, nor one the config lists.
    const named = request.model;
    const config = this.#deps.config()?.surfaces[request.surface];
    const typed = new Set([...Object.values(config?.levels ?? {}).map((l) => l?.model), ...(config?.models ?? []).map((m) => m.id)]);
    const refused = Object.values(this.#lastLines.get(request.surface) ?? {}).flat().map((m) => m.model).find((id) => !typed.has(id) && (id === named || id.endsWith(`/${named}`)));
    if (!refused) return;
    this.#deps.store.noteLevelRefused(request.surface, refused, kind, this.#versions.get(request.surface)?.version ?? this.#codexVersion ?? null, new Date(this.#now()));
    // The next build holds the level back and says so once (`level.held_back`, why `refused`).
    this.#catalogs.delete(request.surface);
  }

  /** Card DF1: one answer for the catalog's `default` and the turn's. */
  #defaultModel(surface: Surface): string | undefined {
    return this.#deps.defaultModel ? this.#deps.defaultModel(surface) : this.#deps.config()?.surfaces[surface]?.default_model;
  }

  catalog(surface: Surface): ProgramCatalogDoc | null {
    if (!this.surfaces().includes(surface)) return null;
    void this.#checkLogin(surface);
    const held = this.#catalogs.get(surface);
    // Card C2: codex's audio `takes` follow the config key live, so a change shows at once, not after the cache's five minutes.
    const cloud = surface === "codex" && this.#cloudRoute.enabled?.() === true;
    // Card D1: the catalog's `default` follows what the look read (antigravity) or the config's pick (opencode) as soon as that changes.
    const read = surface === "antigravity" ? this.#defaultReads.get(surface) : undefined;
    const pick = surface === "opencode" ? (this.#defaultModel(surface) ?? null) : null;
    // Card K1: the published limit follows the config at once, as the pool does.
    const limit = surfaceLimit(this.#deps.config(), surface);
    // Card P2 (the published figure): where an account is shared between nodes, this node's `parallel` is what it may start right now (0 while it waits, which the
    // bridge leaves out), never its configured share: a borrower publishes the borrowed figure while it has it, a returning node only what its start rule lets it run.
    const shared = this.turns.limit(surface) !== null || (Object.keys(this.#deps.config()?.surfaces?.[surface]?.parallel_peers ?? {}).length > 0 && accountLimit(this.#deps.config(), surface) !== undefined);
    const parallel = shared ? this.share(surface).value : limit.value;
    // Card L2: the owner's levels follow the config at once too, so a change of them shows now, not after the cache's five minutes.
    const levelsKey = JSON.stringify(this.#deps.config()?.surfaces[surface]?.levels ?? {});
    const documents = this.#deps.config()?.surfaces[surface]?.documents;
    const connectors = surface === "claude-code" ? (this.#deps.config()?.surfaces[surface]?.connectors ?? []).map((c) => c.name) : [];
    const pickKey = `${connectors.join()}|${JSON.stringify(documents ?? null)}|${read ? `${read.id}@${read.at}` : ""}|${pick ?? ""}|${parallel}|${limit.basis}|${limit.measuredAt ?? ""}|${levelsKey}`;
    if (held && held.cloud === cloud && held.pick === pickKey && this.#now() - held.at < CATALOG_TTL_MS) {
      // Card ML1: the other machines' lists are read again meanwhile (in the background); a change shows at the next build, which is the next publish.
      void this.#peersFor(surface);
      return held.doc;
    }
    const env = this.#deps.env();
    const codexHome = env["CODEX_HOME"] || join(this.#deps.home, ".codex");
    const codexRead = surface === "codex" ? this.#codexModels(codexHome) : null;
    {
      const cache = surface === "codex" ? readCodexCache(codexHome) : null;
      if (cache?.ok) this.#codexVersion = cache.clientVersion;
    }
    const lines = this.#linesFor(surface, codexRead, codexHome);
    const doc = buildCatalog(surface, { parallel, parallelBasis: limit.basis, ...(limit.measuredAt ? { parallelMeasuredAt: limit.measuredAt } : {}), readAt: new Date(this.#now()), codexHome, ...(codexRead ? { codexModels: codexRead.models, codexUnreadable: codexRead.unreadable } : {}), home: this.#deps.home, hermesHome: this.#hermesHome(), ...(surface === "hermes" && this.#deps.measured ? { measured: this.#deps.measured() } : {}), ...(surface === "hermes" && this.#deps.notMeasured ? { notMeasured: this.#deps.notMeasured() } : {}), mcpNames: surface === "claude-code" ? this.#mcp.names() : [], ...(connectors.length ? { connectors } : {}), levels: this.#deps.config()?.surfaces[surface]?.levels ?? {}, trains: this.#deps.config()?.surfaces[surface]?.trains ?? null, trainsReadAt: this.#deps.config()?.surfaces[surface]?.trains_read_at ?? null, cloudAudio: cloud, documents, defaultRead: read ? { id: read.id, at: new Date(read.at) } : null, defaultPick: pick, ...(this.#deps.config()?.surfaces[surface]?.models ? { models: this.#deps.config()!.surfaces[surface]!.models! } : {}), onUnheld: (numbers, reason) => this.#saidUnheld(surface, numbers, reason), lines, onLines: (rows) => this.#sayLevels(surface, rows) });
    this.#catalogs.set(surface, { at: this.#now(), doc, cloud, pick: pickKey });
    this.#lastLines.set(surface, doc.lines);
    this.#watchModels(surface, doc.models.map((m) => m.id));
    return doc;
  }

  /** Card QT1: each surface's model rosters of the last 14 days, in memory (a catalog is built from files, not stored), a new one only when the models change. */
  readonly #rosters = new Map<Surface, PastRoster[]>();
  /**
   * Card QT1: a model the surface's catalog held in the last 14 days and no longer does is one warning when it has been missing from two builds half an hour apart
   * (codex's cache is unreadable for minutes now and then, card P1), and stands for the dashboard until it is back or 14 days have passed. Ids only.
   */
  #watchModels(surface: Surface, ids: readonly string[]): void {
    // A surface marked signed out, or a moment this machine's line was down, has its reason already (card PS1): no roster is judged and nothing is said, and a row that stands
    // for a loss from before is taken off the dashboard and comes back from the rosters kept, if the models are still missing when the surface is signed in again.
    if (this.#explained(surface)) return void this.#deps.noteRows?.(surface, null);
    const now = new Date(this.#now());
    const past = (this.#rosters.get(surface) ?? []).filter((h) => now.getTime() - Date.parse(h.at) < 14 * 86_400_000);
    const roster = { models: ids.map((id) => `models: ${id.slice(0, 80)}`), tools: [] as string[] };
    const same = past[0] !== undefined && past[0].doc.models.length === roster.models.length && past[0].doc.models.every((m) => roster.models.includes(m));
    const { doc, fresh } = judge(roster, [], () => false, past, now, 30 * 60_000, false);
    // A roster is kept when it changes, or when a half hour has passed since the newest (so that "two builds apart" can be told).
    if (!same || now.getTime() - Date.parse(past[0]!.at) >= 30 * 60_000) past.unshift({ at: now.toISOString(), doc });
    this.#rosters.set(surface, past.slice(0, 200));
    if (fresh.length > 0) this.#deps.record({ level: "warn", type: "program.models_lost", msg: rowsWarning(surface, fresh) });
    this.#deps.noteRows?.(surface, rowsStanding(surface, doc));
  }

  /** Card PS1/QT1: whether something else already says why a surface's models cannot be read as they were: it is marked signed out, or this machine's line was down in the last 10 minutes. */
  #explained(surface: Surface): boolean {
    return this.#deps.store.programSurface(surface)?.signedOut === true || this.#deps.lineDown?.(this.#now() - 10 * 60_000, this.#now()) === true;
  }

  /** Card N2 (§10.10): the account's `parallel` for a surface (`parallel_account`), for the old catalog document only; undefined where not set. */
  accountParallel(surface: string): number | undefined {
    return accountLimit(this.#deps.config(), surface);
  }

  /** Card QF1: every level of the owner's table on this node's programs, and what of it the program's catalog doesn't hold; `unknown` where there is no catalog to ask. */
  levelStates(): { surface: Surface; level: string; lacks: "list" | "model" | "effort" | "unknown" | null }[] {
    return this.surfaces().flatMap((surface) => {
      const doc = this.catalog(surface);
      return Object.entries(this.#deps.config()?.surfaces[surface]?.levels ?? {}).map(([level, choice]) => ({
        surface, level,
        lacks: !doc ? ("unknown" as const) : Object.hasOwn(doc.levels ?? {}, level) ? null : doc.models.length === 0 ? (this.#explained(surface) ? ("unknown" as const) : ("list" as const)) : doc.models.some((m) => m.id === choice?.model) ? ("effort" as const) : ("model" as const),
      }));
    });
  }

  /** The documents published to the cloud. Card OS1: a level a request from there can't use isn't listed. */
  catalogs(): ProgramCatalogDoc[] {
    const all = this.surfaces().flatMap((s) => this.catalog(s) ?? []);
    if (this.#deps.config()?.cloud_may_skip_permissions === true) return all;
    return all.map((doc) => ({ ...doc, permissions: doc.permissions.filter((level) => !SKIP_LEVELS[doc.site as Surface]?.includes(level)) }));
  }

  /** The heartbeat's `surfaces`: each surface once it is in the catalog. */
  heartbeat(): Record<string, SurfaceHeartbeat> {
    const out: Record<string, SurfaceHeartbeat> = {};
    for (const surface of this.surfaces()) {
      if (!this.catalog(surface)) continue;
      const state = this.#deps.store.programSurface(surface);
      const missing = !this.#exists(this.binary(surface));
      // Card P6: and `crash` where it cannot be started, or its last two sign-in looks came to nothing; the first look that answers ends it.
      const dead = (this.#lookFailed.get(surface) ?? 0) >= LOOKS_FAILED_DRIVER;
      const driver: SurfaceHeartbeat["driver"] = missing ? { ok: false, why: "missing" } : this.updating(surface) ? { ok: false, why: "crash" } : state?.signedOut ? { ok: false, why: "signed_out" } : dead ? { ok: false, why: "crash" } : { ok: true };
      const end = allowanceEnd(state);
      const credit = this.#deps.planCredit?.(surface, this.#now()) ?? null;
      const windows = this.#deps.windows?.(surface, this.#now()) ?? [];
      // Card A1 (§25): a mark with no time from the program ends 60 minutes on, or at once when a windows read after the failure has every window under 100%.
      const failedAt = Date.parse(state?.allowanceAt ?? state?.updatedAt ?? "");
      const cleared = end !== null && !end.said && windows.length > 0 && windows.every((w) => w.usedPct < 100 && Date.parse(w.readAt) > failedAt);
      const out_ = end !== null && Date.parse(end.until) > this.#now() && !cleared;
      const either = out_ || credit?.out === true;
      out[surface] = { driver, allowance: { out: either, ...(out_ && end ? { until: end.until, untilSaid: end.said } : {}), ...(windows.length ? { windows } : {}), ...((credit?.out || credit?.readsFirst) && credit.note ? { note: credit.note } : {}), ...(credit?.readsFirst ? { readsFirst: true as const } : {}) } };
    }
    return out;
  }

  /**
   * Each surface on whose program is there: whether its plan login is marked out (the store's mark, which a turn or a look sets), when that
   * state last changed, and the command the owner runs to sign it in (card O1; the Payments page's program line). A program that is
   * not installed is left out: the heartbeat says that.
   */
  /** The folder of hermes's own home: the daemon's, `<data>/hermes-home`, unless a script names another. */
  #hermesHome(): string {
    return this.#deps.hermesHome ?? join(dirname(this.#deps.root), "hermes-home");
  }

  /**
   * Card PS1: each program on this machine, whether it has a sign-in look of its own (opencode, antigravity), and when its latest look said "signed out" (null where the
   * latest said otherwise, or there is none yet since the start). A program with no look is marked signed out only by a turn's own answer.
   */
  looks(): { surface: Surface; looked: boolean; out: number | null }[] {
    return this.surfaces()
      .filter((surface) => this.#exists(this.binary(surface)))
      .map((surface) => {
        const held = this.#logins.get(surface);
        return { surface, looked: ADAPTERS[surface].loginCheck !== undefined, out: held && held.ok === false && held.at > 0 ? held.at : null };
      });
  }

  /** Card TH1b: when this machine's sign-in look at the surface last answered (in memory: the store's `updatedAt` is only the time of the last change), or null where it has not since the start. */
  loginLookedAt(surface: Surface): number | null {
    const held = this.#logins.get(surface);
    return held && held.at > 0 && held.ok !== null ? held.at : null;
  }

  logins(): Record<string, { signedOut: boolean; since?: string; signIn?: string }> {
    const out: Record<string, { signedOut: boolean; since?: string; signIn?: string }> = {};
    for (const surface of this.surfaces()) {
      if (!this.#exists(this.binary(surface))) continue;
      const state = this.#deps.store.programSurface(surface);
      const signIn = signInCommand(surface, this.#hermesHome());
      out[surface] = { signedOut: state?.signedOut === true, ...(state?.signedOut && state.updatedAt ? { since: state.updatedAt } : {}), ...(signIn ? { signIn } : {}) };
    }
    return out;
  }

  /**
   * Card PU4: the surface is out for update (the round holds it from before the gateway is settled until the switch or the stop): a turn that comes meanwhile is refused as program-seats §7.3
   * says (`unavailable`, kind `crash`, "out for update"). In memory only, so a restart leaves none, and it lets go by itself after `LOCK_MAX_MS`. The round's own check and sign-in look are not
   * turns (`checkProgram` and `hermesSignInLook` run the program directly), so they pass it.
   */
  readonly #locks = new Map<string, { at: number; token: symbol }>();
  /** Every turn taken in by `turn()` and not finished, by surface: a turn waiting for a slot, for credit, for the gateway or for the other mode counts as well as one that runs. */
  readonly #inTurn = new Map<string, number>();

  /** Null where the surface is locked already (and not past its longest time); else the release, which lets go only of its own lock. */
  lockForUpdate(surface: Surface, maxMs = LOCK_MAX_MS): (() => void) | null {
    const held = this.#locks.get(surface);
    if (held && this.#now() - held.at < maxMs) return null;
    if (held) this.#deps.record({ level: "warn", type: "program.update_held", msg: `${surface} lock: an earlier lock was let go after ${Math.round((this.#now() - held.at) / 60_000)} minutes` });
    const token = Symbol(surface);
    this.#locks.set(surface, { at: this.#now(), token });
    return () => {
      if (this.#locks.get(surface)?.token === token) this.#locks.delete(surface);
    };
  }

  /** Whether the surface is locked now; a lock past its longest time is let go here, with an event. */
  updating(surface: string): boolean {
    const held = this.#locks.get(surface);
    if (!held) return false;
    if (this.#now() - held.at < LOCK_MAX_MS) return true;
    this.#locks.delete(surface);
    this.#deps.record({ level: "warn", type: "program.update_held", msg: `${surface} lock: let go after ${Math.round((this.#now() - held.at) / 60_000)} minutes, its longest time; turns run again` });
    return false;
  }

  /** One turn. A surface that is off, or whose program is not there, is refused without starting anything; one that is out for update is refused as such. */
  async turn(request: ProgramRequest): Promise<TurnResult> {
    if (this.updating(request.surface)) {
      return { ok: false, error: "unavailable", kind: "crash", detail: `${request.surface} is out for update: a new version is being put in and checked, and turns run again when that is done`, trace: [], by: null };
    }
    // Taken in here, in the same step as the lock was looked at: the round's count of turns cannot miss one that has passed the lock.
    this.#inTurn.set(request.surface, (this.#inTurn.get(request.surface) ?? 0) + 1);
    const ended = this.#deps.underWay?.(`program turn ${request.surface}`);
    try {
      return await this.#turn(request);
    } finally {
      ended?.();
      const left = (this.#inTurn.get(request.surface) ?? 1) - 1;
      if (left > 0) this.#inTurn.set(request.surface, left);
      else this.#inTurn.delete(request.surface);
    }
  }

  async #turn(request: ProgramRequest): Promise<TurnResult> {
    const surface = request.surface;
    if (!this.surfaces().includes(surface)) return Promise.resolve({ ok: false, error: "invalid", detail: `there is no surface "${surface}"`, trace: [], by: null });
    if (!this.#exists(this.binary(surface))) return Promise.resolve({ ok: false, error: "unavailable", kind: "crash", detail: "the program is not installed where the daemon looks for it", trace: [], by: null });
    // A program with a local login look is asked before a turn: no plan login in reach is `auth_required`, not a guess from a crash.
    if ((await this.#checkLogin(surface)) === false) {
      return { ok: false, error: "auth_required", detail: `${surface} is not signed in to its plan on this machine`, trace: [], by: null };
    }
    // Card N1: hermes runs on plan credit only, whoever asks (placement, a direct request, the bridge): spent or unread plan credit refuses it.
    this.#usedAt.set(surface, this.#now());
    let credit = this.#deps.planCredit?.(surface, this.#now()) ?? null;
    // Card HC1: an old figure above the floor is read first, once for every turn waiting, and the turn runs on that reading or not at all.
    if (credit?.readsFirst) {
      const read = await this.#readCreditFirst(surface, request.cancelled);
      credit = this.#deps.planCredit?.(surface, this.#now()) ?? null;
      if (!read || credit?.readsFirst) {
        const detail = this.#deps.creditWhy?.(surface) ?? "hermes runs on Nous plan credit only, and the Nous billing page could not be read just now to say how much is left";
        this.#planCreditSaid(surface, detail);
        return { ok: false, error: "unavailable", kind: "allowance", detail, trace: [], by: null };
      }
    }
    if (credit?.out) {
      this.#planCreditSaid(surface, credit.note ?? "its plan credit is spent");
      return { ok: false, error: "unavailable", kind: "allowance", detail: credit.note ?? "the plan credit is spent", trace: [], by: null };
    }
    if (surface === "hermes" && this.#closed) return { ok: false, error: "unavailable", kind: "crash", detail: "the daemon is shutting down", trace: [], by: null };
    const done = surface === "hermes" ? this.#hermesTurn(request) : this.#run(request);
    return done.then((result) => (this.noteRefusal(request, result), result)).finally(() => this.#usedAt.set(surface, this.#now()));
  }

  /** When each surface was last asked for or finished a turn (ms), this run of the daemon; card N1 reads hermes's to know when to look at its plan credit. */
  readonly #usedAt = new Map<string, number>();
  readonly #creditSaid = new Map<string, number>();

  /** Card N1: the last time hermes was asked for or ran, from this run or, after a restart, the newest hermes turn in the store; null if never. */
  usedAt(surface: Surface): number | null {
    const mine = this.#usedAt.get(surface) ?? null;
    if (mine !== null) return mine;
    return this.#deps.lastTurnAt?.(surface) ?? null;
  }

  /** Card H8: hermes is wanted (the battery waits for a fresh plan-credit verdict), so its billing page is read again; no turn runs. */
  asked(surface: Surface): void {
    this.#usedAt.set(surface, this.#now());
  }

  #creditRead: Promise<boolean> | null = null;

  /**
   * Card HC1: the one reading every turn waiting on an old figure shares, at most PLAN_CREDIT_WAIT_MS; a turn that is cancelled (its deadline, its
   * lease lost) stops waiting at once, and the reading goes on for the next one. Never throws: a reading that broke is `false`.
   */
  async #readCreditFirst(surface: Surface, cancelled?: () => boolean): Promise<boolean> {
    const refresh = this.#deps.refreshCredit;
    if (!refresh) return false;
    if (!this.#creditRead) {
      const started = this.#now();
      this.#deps.record({ level: "info", type: "program.allowance", msg: `${surface}: a turn waits for its plan credit to be read first` });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), PLAN_CREDIT_WAIT_MS);
      });
      const shared: Promise<boolean> = Promise.race([refresh(surface).catch(() => false), limit]).finally(() => {
        clearTimeout(timer);
        if (this.#creditRead === shared) this.#creditRead = null;
        this.#deps.record({ level: "info", type: "program.allowance", msg: `${surface}: the wait for its plan credit ended after ${Math.round((this.#now() - started) / 1000)} s` });
      });
      this.#creditRead = shared;
    }
    const mine = this.#creditRead;
    if (!cancelled) return mine;
    let poll: ReturnType<typeof setInterval> | undefined;
    const gone = new Promise<boolean>((done) => {
      poll = setInterval(() => {
        if (cancelled()) done(false);
      }, 1_000);
    });
    return Promise.race([mine, gone]).finally(() => clearInterval(poll));
  }

  /** One event line a quarter hour for a turn turned away on plan credit, so a client asking every few seconds is not a log of its own. */
  #planCreditSaid(surface: Surface, note: string): void {
    const now = this.#now();
    if (now - (this.#creditSaid.get(surface) ?? 0) < 15 * 60_000) return;
    this.#creditSaid.set(surface, now);
    this.#deps.record({ level: "info", type: "program.allowance", msg: `${surface}: turned away without a turn: ${note}` });
  }

  readonly #hermesActive = { n: 0 };
  #hermesSeen = false;
  #closed = false;

  /**
   * Card N3: ends what the service started and leaves nothing behind: waits out a gateway stop under way, stops the audio gateway (and
   * removes its block and key from the home's config), and settles the program's own gateway. A script calls it before it exits; the
   * daemon's shutdown calls it. After it, a hermes turn is turned away rather than start a gateway nobody will stop. Never throws.
   */
  async close(): Promise<void> {
    this.#closed = true;
    if (!this.#hermesSeen) return;
    try {
      await this.#gatewayQuiet;
    } catch {
      /* each stop says its own failure */
    }
    await this.#api.stop().catch(() => undefined);
    await this.#settleGateway("after");
  }
  /** The gateway stop now under way (before a turn or after the last one); a turn waits for it. */
  #gatewayQuiet: Promise<unknown> = Promise.resolve();

  /** Card H1: stops the daemon's own home's hermes gateway, if one is live, and says so; never throws. */
  #settleGateway(when: "before" | "after"): Promise<GatewaySettled> {
    const home = this.#hermesHome();
    const settled = settleGateway({ lockDir: gatewayLockDir(this.#deps.env(), this.#deps.home), ownHome: home, ...(this.#deps.gateway ? { ops: this.#deps.gateway } : {}) }).catch((): GatewaySettled => ({ state: "none" }));
    return settled.then((found) => {
      if (found.state === "stopped") this.#deps.record({ level: "info", type: "program.gateway", msg: `hermes: stopped its gateway (pid ${found.pid}) ${when === "before" ? "left from an earlier turn" : "after the last turn"}` });
      else if (found.state === "stuck") this.#deps.record({ level: "warn", type: "program.gateway", msg: `hermes: its gateway (pid ${found.pid}) did not end within ${GATEWAY_STOP_MS / 1000} s of the stop` });
      else if (found.state === "foreign") this.#deps.record({ level: "warn", type: "program.gateway", msg: `hermes: another home's gateway (pid ${found.pid}, home ${found.home}) owns this host; it is not the daemon's to stop` });
      return found;
    });
  }

  /**
   * A hermes turn runs in a gateway the program starts itself, detached, which outlives it for up to ten minutes (see hermes-gateway.ts).
   * Before a turn with no other hermes turn running, any gateway of the daemon's own home is a stray and is stopped; once the last running
   * turn ends, the gateway it started is stopped; a turn that still meets "already owns this host" stops ours once more and runs again, and
   * where the owner is another home's the answer says so by name rather than "the program exited 75".
   */
  async #hermesTurn(request: ProgramRequest): Promise<TurnResult> {
    // Card N1: a turn carrying audio runs in the daemon's own API gateway, any other in the program's own; the two do not overlap, because
    // a chat turn's gateway reads the home's config and the audio gateway's block is in it while it runs.
    const mode = request.files.some((f) => isAudioFile({ mime: f.mime, name: f.name })) ? "api" : "chat";
    while (this.#hermesActive.n > 0 && this.#hermesMode !== mode) await new Promise<void>((resolve) => this.#hermesWaiters.push(resolve));
    this.#hermesMode = mode;
    this.#hermesSeen = true;
    this.#hermesActive.n++;
    try {
      if (this.#hermesActive.n === 1) this.#gatewayQuiet = this.#gatewayQuiet.then(() => this.#settleGateway("before"));
      const before = (await this.#gatewayQuiet) as GatewaySettled | undefined;
      let result = await this.#run(request);
      if (!result.ok && result.error === "unavailable" && OWNS_HOST.test(result.detail) && mode === "chat") {
        const again: GatewaySettled = before?.state === "foreign" ? before : this.#hermesActive.n === 1 ? await this.#settleGateway("before") : { state: "none" };
        if (again.state === "stopped" && this.#hermesActive.n === 1) result = await this.#run(request);
        else if (again.state === "foreign") result = { ...result, detail: `another hermes gateway owns this host (pid ${again.pid}, home ${again.home}), so a turn from the daemon's home cannot start its own; it is stopped from that home with \`hermes gateway stop\`` };
      }
      return result;
    } finally {
      this.#hermesActive.n--;
      if (this.#hermesActive.n === 0) {
        this.#gatewayQuiet = this.#gatewayQuiet.then(() => this.#settleGateway("after")).then(() => this.#api.stop());
        this.#hermesMode = null;
        for (const wake of this.#hermesWaiters.splice(0)) wake();
      }
    }
  }
  #hermesMode: "chat" | "api" | null = null;
  readonly #hermesWaiters: (() => void)[] = [];

  /** Card PU3: a switch to another version was made: the version is read again at the next catalog build, not within six hours. */
  forgetVersion(surface: Surface): void {
    this.#versions.delete(surface);
    this.#catalogs.delete(surface);
  }

  /**
   * Card PU3: turns of a surface taken in and not finished, for the update round's gate: the larger of the turns `turn()` holds (a turn waiting for a slot, for credit or for the gateway, which the
   * pool does not count) and the pool's running ones (a program started by another route, as browse is).
   */
  running(surface: Surface): number {
    return Math.max(this.#inTurn.get(surface) ?? 0, this.#pool.counts().bySurface[surface] ?? 0);
  }

  /**
   * Card PU3: the check of a program file that is not yet the one that runs: it starts and says the version the vendor's step left, then one short question is answered through the
   * normal turn path (the surface's cheapest level, effort low, no tools), counted like any turn. A limit or a sign-in that is missing says nothing about the program: `unchecked`.
   */
  async checkProgram(surface: Surface, file: string, version: string): Promise<{ ok: boolean; unchecked?: boolean; stage?: string; detail?: string }> {
    const dir = join(this.#deps.root, "version-look");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const child = buildChildEnv(this.#deps.env(), ADAPTERS[surface].configDirNames);
    if (surface === "hermes") child.env["HERMES_HOME"] = this.#hermesHome();
    const said = this.#deps.version ? await this.#deps.version(file, { env: child.env, cwd: dir, ...(surface === "hermes" ? { timeoutMs: HERMES_VERSION_MS } : {}) }).catch(() => null) : null;
    if (!said) return { ok: false, stage: "starts", detail: "it did not start, or gave no version" };
    if (said !== version) return { ok: false, stage: "version", detail: `it says ${said}, the vendor's step left ${version}` };
    const doc = this.catalog(surface);
    const level = doc?.levels["1"] ?? Object.values(doc?.levels ?? {})[0];
    const model = level?.model ?? (surface === "claude-code" ? "haiku" : doc?.models[0]?.id);
    const efforts = doc?.models.find((m) => m.id === model)?.efforts ?? [];
    const request: ProgramRequest = {
      requestId: `pu3-check-${this.#now()}`,
      surface,
      ...(model ? { model } : {}),
      ...(model && efforts.includes("low") ? { effort: "low" } : {}),
      tools: surface === "claude-code" ? ["none"] : [],
      input: [{ role: "user", content: "Reply with the single word: ok" }],
      files: [],
      deadlineMs: this.#now() + 180_000,
    };
    const ended = this.#deps.underWay?.(`program check ${surface}`);
    const result = await this.#run(request, file).finally(() => ended?.());
    if (result.ok) {
      result.cleanup();
      return { ok: true };
    }
    if (result.error === "auth_required") return { ok: false, unchecked: true, stage: "question", detail: "the program is not signed in on this machine" };
    if (result.error === "unavailable" && (result.kind === "allowance" || result.kind === "busy")) return { ok: false, unchecked: true, stage: "question", detail: result.detail };
    return { ok: false, stage: "question", detail: result.detail.slice(0, 200) };
  }

  /** Card PU4: stops a gateway of the daemon's own hermes home, as a turn's start does (the new version's may live up to ten minutes after a check). Never throws. */
  async settleHermesGateway(): Promise<void> {
    await this.#settleGateway("before");
  }

  /** `claude auth status --json` for src/programs/sign-in-end.ts, which reads two fields of it: no model, no store write. Null where the program could not be asked. */
  async claudeSignInLook(): Promise<string | null> {
    const dir = join(this.#deps.root, "version-look");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const child = buildChildEnv(this.#deps.env(), ADAPTERS["claude-code"].configDirNames);
    Object.assign(child.env, MENTIONS_STAY_TEXT);
    const seen = await (this.#deps.look ?? lookExec)(this.binary("claude-code"), ["auth", "status", "--json"], { env: child.env, cwd: dir, timeoutMs: 30_000 }).catch(() => null);
    return seen?.stdout ?? null;
  }

  /**
   * Card PU4: one sign-in look with a hermes file on the daemon's own home, no question and no store write: `<file> auth status nous` (hermes_cli/auth_commands.py `auth_status_command`,
   * read from source, not yet run), judged by `judgeSignInLook`: in, out (a dead sign-in), or unknown (no answer, or a server failing). It resolves the credentials the way a turn does.
   */
  async hermesSignInLook(file: string): Promise<SignInLook> {
    const dir = join(this.#deps.root, "version-look");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const child = buildChildEnv(this.#deps.env(), ADAPTERS.hermes.configDirNames);
    Object.assign(child.env, { HERMES_HOME: this.#hermesHome() });
    // 120 s: Hermes may wait 15 s for its lock and 15 s for the server, and a kill between the server's answer and the save would lose the new token.
    const seen = await (this.#deps.look ?? lookExec)(file, ["auth", "status", "nous"], { env: child.env, cwd: dir, timeoutMs: LOOK_MS }).catch(() => null);
    if (!seen) return { state: "unknown", detail: "the look did not answer" };
    return judgeSignInLook(seen.stdout, seen.stderr);
  }

  /** What is being asked of each program about its sign-in just now, and when a look last went unanswered. */
  readonly #asking = new Map<Surface, { since: number; force: boolean; done: Promise<boolean> }>();
  readonly #unanswered = new Map<Surface, number>();
  readonly #forced = new Map<Surface, number>();

  /**
   * Asks the program about its sign-in, one call at a time. Without `force` it renews one that has run out or is about to and leaves any other alone, so turns that
   * start side by side don't each spend the same renewal token; with it the token is renewed whatever it says of itself. No model is asked, and nothing it answers is kept.
   */
  #askSignIn(surface: Surface, binary: string, force: boolean): Promise<boolean> {
    // Not forced again within a minute of one that worked.
    if (force && this.#now() - (this.#forced.get(surface) ?? -Infinity) < 60_000) return Promise.resolve(true);
    const going = this.#asking.get(surface);
    if (going) return force && !going.force ? going.done.then(() => this.#askSignIn(surface, binary, force)) : going.done;
    const adapter = ADAPTERS[surface];
    // Inside the chain, so that a program that can't be started is a look that failed and never a turn's error.
    const done = Promise.resolve()
      .then(() => {
        const env = buildChildEnv(this.#deps.env(), adapter.configDirNames).env;
        return this.#deps.renew ? this.#deps.renew(surface, binary, env, { force }) : adapter.renew!(binary, env, { force, cwd: dirname(this.#deps.root) });
      })
      .catch(() => false)
      .then((answered) => {
        if (answered) this.#unanswered.delete(surface);
        else this.#unanswered.set(surface, this.#now());
        if (force && answered) this.#forced.set(surface, this.#now());
        if (force) this.#deps.record({ level: answered ? "info" : "warn", type: "program.sign_in", msg: answered ? `${surface}: it was asked to renew its sign-in, outside the box its questions run in` : `${surface}: it could not be asked to renew its sign-in` });
        else if (!answered) this.#deps.record({ level: "warn", type: "program.sign_in", msg: `${surface}: its sign-in could not be looked at before a turn; turns start as they are` });
        return answered;
      })
      .finally(() => this.#asking.delete(surface));
    this.#asking.set(surface, { since: this.#now(), force, done });
    return done;
  }

  /** For a run of the program that isn't a turn (the read of its plan limits): the same look first, so that it doesn't renew a sign-in beside one. */
  lookAtSignIn(surface: Surface): Promise<void> {
    return this.#lookFirst(surface, this.binary(surface), Number.POSITIVE_INFINITY);
  }

  /**
   * One short command of a program that is no turn (Antigravity's `usage --json`), in the environment its looks have. Counted as running, so that an update waits for it;
   * null while a new version is being put in. Its words go to the caller alone.
   */
  async command(surface: Surface, args: readonly string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string } | null> {
    if (this.updating(surface)) return null;
    this.#inTurn.set(surface, (this.#inTurn.get(surface) ?? 0) + 1);
    try {
      mkdirSync(this.#deps.root, { recursive: true, mode: 0o700 });
      const adapter = ADAPTERS[surface];
      const { env } = buildChildEnv(this.#deps.env(), adapter.configDirNames);
      Object.assign(env, adapter.fixedEnv?.({ tools: [], folder: this.#deps.root }) ?? {});
      return await (this.#deps.look ?? lookExec)(this.binary(surface), [...args], { env, cwd: this.#deps.root, timeoutMs });
    } finally {
      this.#inTurn.set(surface, Math.max(0, (this.#inTurn.get(surface) ?? 1) - 1));
    }
  }

  /** Before a turn starts: the look, waited for no longer than `LOOK_WAIT_MS` from when it began, nor past the turn's own deadline. */
  async #lookFirst(surface: Surface, binary: string, deadlineMs: number): Promise<void> {
    if (!ADAPTERS[surface].renew) return;
    if (this.#now() - (this.#unanswered.get(surface) ?? -Infinity) < LOOK_FAILED_MS) return;
    const since = this.#asking.get(surface)?.since ?? this.#now();
    const wait = Math.min(since + (this.#deps.lookWaitMs ?? LOOK_WAIT_MS), deadlineMs) - this.#now();
    if (wait <= 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.#askSignIn(surface, binary, false), new Promise((resolve) => (timer = setTimeout(resolve, wait)))]);
    clearTimeout(timer);
  }

  /**
   * One turn. A boxed one isn't looked at first, since the person's own program may be renewing at that very moment and both would spend one token. It never renews, and one that
   * wanted to (`TurnDeps.unrenewed`) is stopped and, after a wait in which whoever else runs the program finishes renewing, the sign-in is looked at (renewed only if still due) and
   * the turn run again. The question waits on none of this past its own deadline, nor once its caller has left; a look or a renewal under way goes on by itself.
   */
  async #run(request: ProgramRequest, only?: string): Promise<TurnResult> {
    let wanted = false;
    const once = () => {
      wanted = false;
      return this.#runOnce(request, () => (wanted = true), only);
    };
    const first = await once();
    // It answered on the token it had; the program renews it when it next runs outside a box, or the turn that needs it asks.
    if (first.ok || !wanted || !ADAPTERS[request.surface].renew) return first;
    // Given up on while the sign-in was being seen to: nothing is known against the sign-in, so it isn't `auth_required`, which would say the person must sign in again.
    const late = (result: TurnResult): TurnResult => ({ ok: false, error: "unavailable", kind: "unavailable", detail: `${request.surface}'s sign-in ran out and wasn't renewed in time`, trace: result.trace, by: result.by });
    if ((await this.#whileWanted(request, new Promise<void>((resolve) => setTimeout(resolve, this.#deps.renewWaitMs ?? RENEW_WAIT_MS)))) === null) return late(first);
    const over = (result: TurnResult): TurnResult => ({ ok: false, error: "auth_required", detail: `${request.surface}'s sign-in ran out and couldn't be renewed`, trace: result.trace, by: result.by });
    const binary = only ?? this.binary(request.surface);
    // Whatever it says, the turn is run again: somebody else may have renewed it in the wait.
    if ((await this.#whileWanted(request, this.#askSignIn(request.surface, binary, false))) === null) return late(first);
    const second = await once();
    if (second.ok || !wanted) return second;
    if (!this.#stillAsked(request)) return late(second);
    // The sign-in says it is good and isn't taken: only a renewal it didn't think due helps.
    const renewed = await this.#whileWanted(request, this.#askSignIn(request.surface, binary, true));
    if (renewed === null) return late(second);
    if (!renewed) return over(second);
    const third = await once();
    return !third.ok && wanted ? over(third) : third;
  }

  /** Whether anybody still waits for this turn's answer. */
  #stillAsked(request: ProgramRequest): boolean {
    return request.cancelled?.() !== true && this.#now() < (request.deadlineMs ?? Number.POSITIVE_INFINITY);
  }

  /** `work`, waited on only while the turn is wanted: null once its deadline has passed or its caller has left. The work itself goes on. */
  async #whileWanted<T>(request: ProgramRequest, work: Promise<T>): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    const left = new Promise<null>((resolve) => {
      const look = () => {
        if (!this.#stillAsked(request)) return resolve(null);
        timer = setTimeout(look, Math.min(CANCEL_LOOK_MS, (request.deadlineMs ?? Number.POSITIVE_INFINITY) - this.#now()));
      };
      look();
    });
    const answer = await Promise.race([work, left]);
    clearTimeout(timer);
    return this.#stillAsked(request) ? answer : null;
  }

  #runOnce(request: ProgramRequest, unrenewed: () => void, only?: string): Promise<TurnResult> {
    return runProgramTurn(
      {
        store: this.#deps.store,
        pool: this.#pool,
        root: this.#deps.root,
        dataDir: dirname(this.#deps.root),
        env: this.#deps.env,
        adapter: (s) => ADAPTERS[s as Surface],
        // Card PU3: a check names the file it is about; every other turn starts what `binary` says.
        binary: (s) => (only !== undefined && s === request.surface ? only : this.binary(s as Surface)),
        catalog: (s) => {
          const doc = this.catalog(s as Surface);
          if (!doc) return null;
          const own = { models: doc.models.map((m) => ({ id: m.id, efforts: m.efforts })), tools: doc.tools.map((t) => ({ label: t.label })), takes: doc.takes };
          // Card PU2: claude-code names a model its binary holds though our table and the catalog's newest-of-each-family do not list it; with the binary unreadable, a well-formed id goes to the program too.
          if (s !== "claude-code") return own;
          return { ...own, takesUnlisted: (model: string) => { const held = this.#claudeNamesOf(); return held ? held.names.includes(model) : claudeIdWellFormed(model); } };
        },
        record: this.#deps.record,
        defaultModel: (s) => this.#defaultModel(s as Surface),
        mcpServers: (names) => this.#mcp.pick(names),
        connectors: () => this.#deps.config()?.surfaces["claude-code"]?.connectors,
        runCleanup: (command, args, options) => (this.#deps.look ?? lookExec)(command, args, options),
        endWork: () => this.#endHermesWork(1),
        startOnce: (surface) => this.#startOnce(surface as Surface),
        ownHome: (surface) => (surface === "hermes" ? this.#hermesHome() : undefined),
        audioRoute: [this.#audioRoute, this.#cloudRoute],
        cloudAudio: (s) => s === "codex" && this.#cloudRoute.enabled?.() === true,
        ...(this.#deps.fetchFile ? { fetchFile: this.#deps.fetchFile } : {}),
        ...(this.#deps.fetchFileTo ? { fetchFileTo: this.#deps.fetchFileTo } : {}),
        ...(this.#deps.spawn ? { spawn: this.#deps.spawn } : {}),
        ...(this.#deps.switches ? { switches: this.#deps.switches } : {}),
        ...(this.#deps.box ? { box: this.#deps.box } : {}),
        unrenewed,
        lookFirst: (surface, deadlineMs) => this.#lookFirst(surface as Surface, only !== undefined && surface === request.surface ? only : this.binary(surface as Surface), deadlineMs),
        ...(this.#deps.limits ? { limits: this.#deps.limits } : {}),
        ...(this.#deps.now ? { now: this.#deps.now } : {}),
      },
      request,
    );
  }
}
