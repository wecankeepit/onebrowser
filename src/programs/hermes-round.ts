/**
 * Card PU4 (24 December 2026; design in docs/programs-current.md section 4h, read by the Linux worker twice): one round of keeping Hermes current. Pure orchestration over injected steps
 * (github, git, the installer's stages, the checks, the gateway), so it is tested with none of them real; update-runtime.ts wires the real ones. Written from the installer's own source
 * (`scripts/install.sh`, `hermes_cli/`), none of it run.
 *
 * The order, every step recorded, a failure at any naming the step and leaving the old Hermes running:
 *   gates -> the stable release by the installer's own rule (never a guess) -> the source at that commit, into a folder of ours named `<version>-<8 of the commit>`, none of it run -> the
 *   three numbers (sign-in, state store, config) and the migration steps read there and in the Hermes that runs now -> the stages that write only beside what runs (`prerequisites`,
 *   `repository`, `venv`, `python-deps`), then the installer's own `HEAD` must still be our commit -> the gate for the home (restart-safety, no turn, the gateway settled) -> the stages
 *   `config`, `products`, `complete` -> one start and one measured question on the new folder (this first start migrates the home) -> the gateway settled again -> **one sign-in look with
 *   the OLD Hermes on the migrated home, no question: the way back is proved, not assumed** -> the mark last, `current` switched, two kept.
 *
 * **The surface is locked from before the gateway is settled until the switch or the stop** (`deps.lock`, `ProgramService.lockForUpdate`): a turn that arrives meanwhile is refused with
 * "out for update" (kind `crash`, program-seats §7.3), the round's own check and look pass it, the lock is in memory only (a restart leaves none) and has a longest time.
 *
 * Never Hermes' own snapshot of the config as the way back (it holds `auth.json`): the old Hermes running on the migrated config is the way back, and the look proves it. If that look fails
 * the round stops for good (an `out` event) and says so: a failed update has then taken Hermes out.
 */
import { join } from "node:path";
import { inQuietWindow, ROOM_BYTES, ROUND_GAP_MS, START_GRACE_MS, type CheckResult } from "./update-round.ts";
import { currentVersion, noticeHandSwitch, versionsOf } from "./current.ts";

export const HERMES_REPO = "https://github.com/NousResearch/hermes-agent";
export const HERMES_API_LATEST = "https://api.github.com/repos/NousResearch/hermes-agent/releases/latest";
export const HERMES_PAGE_LATEST = `${HERMES_REPO}/releases/latest`;
/** `hermes_cli.update_channel.STABLE_TAG_RE`, copied: the date tags (`v2026.9.24`) fail it by their four-digit first number. */
export const STABLE_TAG = /^v(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
/** A failed version is not looked at again for a day. (One held for its numbers is not looked at again until the release or the running version is another.) */
export const HELD_MS = 24 * 60 * 60_000;
/** The surface's lock at the longest, and the wait before a second sign-in look that came to nothing. */
export const LOCK_MAX_MS = 60 * 60_000;
/**
 * What the lock's time is divided into, so that the round ends itself before the lock does (a turn must not get in on a half-migrated home): the stages after the gate share what is left once
 * `AFTER_STAGES_RESERVE_MS` is kept back, each stage's own limit being the smaller of its usual limit and that share. The reserve holds the rest, each at its own limit: the gateway settled twice
 * (15 s each), the check's version read (60 s, a first start's) and question (180 s), one look (120 s), the wait (4 min) and a second look (120 s): 13.5 minutes at the most, 15 kept.
 */
export const AFTER_STAGES_RESERVE_MS = 15 * 60_000;
export const STAGE_FLOOR_MS = 60_000;
export const LOOK_AGAIN_MS = 4 * 60_000;
/** The one sign-in look may take this long: Hermes may wait 15 s for its lock and 15 s for the server, and a kill between the server's answer and the save would lose the new token. */
export const LOOK_MS = 120_000;
/** Where the program is inside its folder (the installer's own layout). */
export const HERMES_ENTRY = ".hermes/bin/hermes";
export const SURFACE = "hermes";

/** The three numbers and where they are read; each is read in the source by its pattern, never run. */
export const NUMBER_FILES = {
  config: { file: "hermes_cli/config_defaults.py", pattern: /"_config_version"\s*:\s*(\d+)/ },
  auth: { file: "hermes_cli/auth_constants.py", pattern: /^AUTH_STORE_VERSION\s*=\s*(\d+)/m },
  store: { file: "persistence/sqlite/_schema_ddl.py", pattern: /^SCHEMA_VERSION\s*=\s*(\d+)/m },
} as const;
export type NumberName = keyof typeof NUMBER_FILES;
export const MIGRATIONS_FILE = "hermes_cli/config_migrations.py";
/** What a migration step must not touch: the settings the daemon writes, the `.env`, `SOUL.md`, the sign-in. A mention anywhere in a step (a comment too) holds. */
export const GUARDED_WORDS = /\bstt\b|api_server|platform_toolsets|\.env\b|\benv_path\b|save_env|\bSOUL\b|auth\.json|\bauth\b|\bnous\b/i;

// ---------- the installer's rule for "stable" ----------

export const isStableTag = (tag: unknown): tag is string => typeof tag === "string" && STABLE_TAG.test(tag);
export const versionOfTag = (tag: string): string => tag.replace(/^v/, "");
export const folderName = (version: string, commit: string): string => `${version}-${commit.slice(0, 8)}`;

/** The `tag_name` of GitHub's `releases/latest` JSON, where it is a valid stable tag. */
export function tagFromApi(body: string): string | null {
  try {
    const tag = (JSON.parse(body) as { tag_name?: unknown }).tag_name;
    return isStableTag(tag) ? tag : null;
  } catch {
    return null;
  }
}

/** The tag a `Location` header of `releases/latest` names (`…/releases/tag/v1.0.4`), where it is a valid stable tag. */
export function tagFromLocation(location: string | null | undefined): string | null {
  const m = /\/releases\/tag\/([^/?#\s]+)\s*$/.exec(location ?? "");
  const tag = m?.[1] ? decodeURIComponent(m[1]) : null;
  return isStableTag(tag) ? tag : null;
}

const numbersOf = (tag: string): number[] => tag.replace(/^v/, "").split(".").map(Number);

/** The highest valid stable tag among the `refs/tags/v*` lines of `git ls-remote --tags --refs` (`sort -V`, numerically). */
export function highestStable(lsRemote: string): string | null {
  const tags = lsRemote
    .split("\n")
    .map((l) => /\trefs\/tags\/(\S+)$/.exec(l.trim())?.[1])
    .filter((t): t is string => isStableTag(t));
  tags.sort((a, b) => {
    const x = numbersOf(a);
    const y = numbersOf(b);
    return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
  });
  return tags.at(-1) ?? null;
}

/** The commit a tag names in `git ls-remote <repo> refs/tags/<tag> refs/tags/<tag>^{}`: the peeled line where there is one (an annotated tag), else the plain one. */
export function commitOfTag(lsRemote: string, tag: string): string | null {
  let plain: string | null = null;
  for (const line of lsRemote.split("\n")) {
    const m = /^([0-9a-f]{40})\s+refs\/tags\/(\S+)$/.exec(line.trim());
    if (!m) continue;
    if (m[2] === `${tag}^{}`) return m[1]!;
    if (m[2] === tag) plain = m[1]!;
  }
  return plain;
}

// ---------- reading the numbers and the migration steps ----------

export const readNumber = (text: string | null, name: NumberName): number | null => {
  if (text === null) return null;
  const m = NUMBER_FILES[name].pattern.exec(text);
  return m?.[1] !== undefined ? Number(m[1]) : null;
};

/** The body of every top-level `def` of a Python file, by name (to the next top-level statement). */
function definitions(source: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = source.split("\n");
  let name: string | null = null;
  let body: string[] = [];
  const close = () => {
    if (name !== null) out.set(name, body.join("\n"));
  };
  for (const line of lines) {
    const def = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line);
    if (def) {
      close();
      name = def[1]!;
      body = [line];
    } else if (name !== null && (line === "" || /^[\s#)]/.test(line))) body.push(line);
    else {
      close();
      name = null;
      body = [];
    }
  }
  close();
  return out;
}

export type StepsRead = { steps: { n: number; text: string }[] } | { unreadable: string };

/**
 * The migration steps with `from < n <= to` of `config_migrations.py`: `MIGRATIONS = ((N, _migrate_to_N), …)`, each function's text and, to three levels, the text of the helper functions
 * of the same file it calls. Where the table, or a step's function, cannot be found, the answer is `unreadable`: the round holds.
 */
export function readMigrationSteps(source: string | null, from: number, to: number): StepsRead {
  if (source === null) return { unreadable: `${MIGRATIONS_FILE} could not be read` };
  const table = /\bMIGRATIONS\b[^=\n]*=\s*\(([\s\S]*?)\n\)/.exec(source);
  if (!table) return { unreadable: "no MIGRATIONS table in it" };
  const entries = [...table[1]!.matchAll(/\(\s*(\d+)\s*,\s*([A-Za-z_]\w*)\s*\)/g)].map((m) => ({ n: Number(m[1]), fn: m[2]! }));
  if (entries.length === 0) return { unreadable: "the MIGRATIONS table has no entries" };
  const defs = definitions(source);
  const steps: { n: number; text: string }[] = [];
  for (const { n, fn } of entries) {
    if (n <= from || n > to) continue;
    const seen = new Set<string>();
    const gather = (name: string, depth: number): string | null => {
      const body = defs.get(name);
      if (body === undefined) return null;
      seen.add(name);
      let text = body;
      if (depth < 3) {
        for (const call of body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
          const callee = call[1]!;
          if (callee !== name && !seen.has(callee) && defs.has(callee)) text += `\n${gather(callee, depth + 1) ?? ""}`;
        }
      }
      return text;
    };
    const text = gather(fn, 0);
    if (text === null) return { unreadable: `step ${n} names ${fn}, which is not in the file` };
    steps.push({ n, text });
  }
  return { steps };
}

/** The first step that names what the daemon writes (or the sign-in), as `n: word`; null where none does. */
export function guardedStep(read: { steps: { n: number; text: string }[] }): string | null {
  for (const step of read.steps) {
    const m = GUARDED_WORDS.exec(step.text);
    if (m) return `step ${step.n} mentions "${m[0]}"`;
  }
  return null;
}

/** What a comparison of the new source's numbers with the running one's says: `proceed`, or `hold` with the reason. */
export type NumbersVerdict = { proceed: true; migrates: boolean } | { proceed: false; why: string };

export function compareNumbers(
  running: Record<NumberName, number | null>,
  fresh: Record<NumberName, number | null>,
  steps: (from: number, to: number) => StepsRead,
): NumbersVerdict {
  for (const name of ["auth", "store"] as const) {
    if (running[name] === null || fresh[name] === null) return { proceed: false, why: `the ${name} number could not be found in ${NUMBER_FILES[name].file} (${running[name] === null ? "the running one" : "the new one"}); a number that cannot be found counts as different` };
    if (running[name] !== fresh[name]) return { proceed: false, why: `the ${name} number differs (${running[name]} now, ${fresh[name]} in the new one)` };
  }
  if (running.config === null || fresh.config === null) return { proceed: false, why: `the config number could not be found in ${NUMBER_FILES.config.file} (${running.config === null ? "the running one" : "the new one"}); a number that cannot be found counts as different` };
  if (fresh.config < running.config) return { proceed: false, why: `the config number is lower (${running.config} now, ${fresh.config} in the new one): a downgrade is no update` };
  if (fresh.config === running.config) return { proceed: true, migrates: false };
  const read = steps(running.config, fresh.config);
  if ("unreadable" in read) return { proceed: false, why: `the migration steps from ${running.config} to ${fresh.config} could not be read (${read.unreadable})` };
  const guarded = guardedStep(read);
  if (guarded) return { proceed: false, why: `a migration step between config ${running.config} and ${fresh.config} touches what the daemon writes or the sign-in (${guarded})` };
  return { proceed: true, migrates: true };
}

// ---------- the sign-in look ----------

/** What one `auth status nous` says: signed in, signed out for a reason that asks for a new sign-in, or neither (an answer that says nothing of the sign-in, or none). */
export type SignInLook = { state: "in" | "out" | "unknown"; detail: string };

/** Reasons that are the server or the network failing, the sign-in intact (Hermes prints `logged out (<reason>)` for these too, hermes_cli/auth_commands.py `auth_status_command`). */
const NOT_THE_SIGN_IN = /temporarily unavailable|\b(?:429|5\d\d)\b|rate[- ]?limit|firewall|\bedge\b|credentials kept|try again|timed? ?out|network|connection|unreachable|\bdns\b|\bssl\b|certificate|retry/i;
/**
 * Reasons that ask for a new sign-in (a dead grant, a missing token, an explicit re-login). Hermes' own sentences (Linux worker, 24 December, from 1.0.4's source): "No access token found for
 * Nous Portal login.", "Session expired and no refresh token is available.", "... is not a usable inference JWT (...) and no refresh token is available. Re-authenticate with: ...".
 * **"Refresh token exchange failed" is not here:** it is Hermes' default sentence for any refused refresh that has no description (auth_nous.py), and the credentials are kept; it is `unknown`.
 */
const ASKS_FOR_SIGN_IN = /re-?login|re-?authenticate|log ?in again|sign ?in again|hermes (?:auth add|login)|not logged in|no (?:nous )?(?:login|credentials)|auth_missing|missing (?:access|refresh)|no (?:access|refresh) token|session expired|invalid_(?:grant|token)|refresh_token_reused|revoked|grant (?:is )?(?:dead|expired)/i;

/** The words in the round brackets after a `logged out`, to the bracket that closes the first one (nested brackets and several lines allowed); the rest of the text where it never closes (400 characters at most). */
function reasonAfter(text: string, from: number): string | null {
  let i = from;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  if (text[i] !== "(") return null;
  let depth = 0;
  const start = i + 1;
  for (; i < text.length && i < start + 400; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(start, i);
  }
  return text.slice(start, start + 400);
}

/** The look's words, judged: only `logged out` with no reason, or with a reason that asks for a new sign-in and is not the server failing, is `out`. */
export function judgeSignInLook(stdout: string, stderr: string): SignInLook {
  const words = `${stdout}\n${stderr}`;
  if (/\bnous:\s*logged in\b/i.test(words)) return { state: "in", detail: "logged in" };
  const out = /\bnous:\s*logged out\b/i.exec(words);
  if (!out) return { state: "unknown", detail: "the look said neither logged in nor logged out" };
  const reason = (reasonAfter(words, out.index + out[0].length) ?? "").replace(/\s+/g, " ").trim();
  if (reason === "") return { state: "out", detail: "logged out (no reason given)" };
  if (NOT_THE_SIGN_IN.test(reason)) return { state: "unknown", detail: `logged out, but for a reason that is not the sign-in (${reason.slice(0, 120)})` };
  if (ASKS_FOR_SIGN_IN.test(reason)) return { state: "out", detail: `logged out (${reason.slice(0, 120)})` };
  return { state: "unknown", detail: `logged out for a reason this round does not know as a dead sign-in (${reason.slice(0, 120)})` };
}

// ---------- the round ----------

/**
 * The installer's stages the round runs, in order; the first four write only beside what runs, `config` touches the home. **`products` and `complete` are not run** (the Linux worker's reading of
 * Hermes 1.0.4, 24 December): `products` publishes `hermes` into the owner's `~/.local/bin` and writes the owner's shell files (`wire_shell_path`), and the program is in the folder after
 * `python-deps` already (`pm/cli.py`); what they add (terminal UI and web builds, the install stamp, the model list from the checkout, extra packages for chat platforms) nothing of ours needs.
 * The home is migrated instead by the program's own step, `hermes_cli.post_update --scope home` (`deps.postUpdate`), which the check question does not do (it ignores the user's config).
 */
export const STAGES_BEFORE_GATE = ["prerequisites", "repository", "venv", "python-deps"] as const;
export const STAGES_AFTER_GATE = ["config"] as const;

export type HermesSkip = "quiet_window" | "recent_start" | "hour" | "room" | "config_binary" | "busy" | "not_safe" | "out" | "no_release";

export type HermesOutcome =
  | { did: "skipped"; why: HermesSkip; detail: string }
  | { did: "unchanged"; version: string }
  | { did: "updated"; version: string; from: string | null }
  | { did: "held"; version: string; why: string }
  | { did: "failed"; step: string; detail: string; version: string | null }
  | { did: "unchecked"; version: string; detail: string }
  | { did: "out"; version: string; detail: string };

export interface StepResult {
  ok: boolean;
  stdout: string;
  detail: string;
  /** Something the step started was still running after TERM and KILL ("could not be ended"): the lock is then not let go until its own time is over. */
  stuck?: boolean;
}

export interface HermesRoundDeps {
  now: () => number;
  startedAt: number;
  programsDir: string;
  configBinary: () => string | undefined;
  freeBytes: () => number;
  lastRoundAt: () => number | null;
  restartSafe: () => boolean;
  /** Every turn on the surface that has been taken in and not finished (waiting for a slot, for credit or for the gateway included), not only those started. */
  turnsRunning: () => number;
  /**
   * The lock on the surface: null where it is held already; else the release (call it in a `finally`). While held, a new turn is refused as "out for update"; the round's own check and look are not
   * turns. `release("until-expiry", remainingMs)` is for a step whose processes could not be ended: the surface stays out for update until the lock's own time is over (and restart-safety stays unsafe for what is left of it: `remainingMs`).
   */
  lock: () => ((keep?: "until-expiry", remainingMs?: number) => void) | null;
  /** A wait between two looks (a test's: none). */
  sleep: (ms: number) => Promise<void>;
  /** Whether this version (by folder name) was held for its numbers while the running version was this one; then it stays held, with no new fetch. */
  heldForNumbers: (name: string, running: string | null) => boolean;
  /** github: the status, the body and the `Location` header of a GET that does not follow redirects; null where it did not answer. */
  httpGet: (url: string) => Promise<{ status: number; body: string; location?: string | null } | null>;
  /** git, started through the guard's runner: the arguments and the folder to run in. */
  git: (args: readonly string[], cwd?: string) => Promise<StepResult>;
  /** The installer's stage on a folder (`bash <folder>/scripts/install.sh --stage NAME …`), in a process group of its own that is ended whole on the time's end (the answer comes after it is gone). */
  installer: (folder: string, stage: string, timeoutMs?: number) => Promise<StepResult>;
  /** `cli.expose_on_path: false` in the daemon's own home's config, before anything of the new program starts on that home: with it the program publishes no launcher into the owner's `~/.local/bin`. Not ok where it could not be set. */
  exposeOff: () => StepResult;
  /** A fingerprint of what must stay as it is: the owner's `~/.local/bin/hermes` and the owner's shell files (the owner's own HOME, never ours). Compared before and after the program's own home step. */
  watched: () => string;
  /** The program's own home step on the new folder (`<folder>/.hermes/bin/hermes --run-module hermes_cli.post_update --scope home`), with `HERMES_HOME` set and a `HOME` of its own inside the folder; same group rule as the installer. */
  postUpdate: (folder: string, timeoutMs: number) => Promise<StepResult>;
  /** Reads a text file of a source folder (null where it is not there); a folder's names; whether a path exists; removes a folder of ours under programs/hermes, and its `installs/<key>` by exact key, and any `<name>.broken-*` beside it. */
  readText: (path: string) => string | null;
  names: (dir: string) => string[];
  exists: (path: string) => boolean;
  removeFolder: (folder: string) => void;
  /** The folder of the Hermes that runs now (the one `current` names, or on the first round the owner's checkout), and the file that runs and the version it says. */
  runningRoot: () => string | null;
  runningFile: () => string;
  runningVersion: () => Promise<string | null>;
  /** The daemon's own home's gateway of Hermes: settle it (stop a stray). */
  settle: () => Promise<void>;
  /** The question's check on the NEW file: starts, says `version`, one short question. */
  check: (file: string, version: string) => Promise<CheckResult>;
  /** One sign-in look with a file on the daemon's home, no question (at most `LOOK_MS`): see `judgeSignInLook`. A look that came to nothing is `unknown`. */
  signInLook: (file: string) => Promise<SignInLook>;
  /** When a folder name (`<version>-<8>`) last failed or was held, from the events (epoch ms), or null; and whether the round is stopped for good (`out`). */
  heldAt: (name: string) => number | null;
  stoppedForGood: () => boolean;
  /** The new folder's mark, the switch of `current`, and the pruning that keeps two and removes each removed folder's `installs/<key>` by exact key (never `tools`). Returns the names removed. */
  mark: (folder: string) => void;
  switchTo: (name: string) => string | null;
  tidy: () => string[];
  sweepUnmarked: () => string[];
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  notify: (key: string, text: string) => void;
}

export async function runHermesRound(deps: HermesRoundDeps): Promise<HermesOutcome> {
  const skip = (why: HermesSkip, detail: string, notice = false): HermesOutcome => {
    if (notice) deps.notify(`hermes:${why}`, `hermes: no update round (${detail})`);
    return { did: "skipped", why, detail };
  };
  const now = deps.now();
  if (deps.configBinary()) return skip("config_binary", "the live config names a `binary` for it, which wins; no round switches it", true);
  if (deps.stoppedForGood()) return skip("out", "an earlier round found that the old Hermes cannot run on the migrated home; no further round until a person looks");
  if (inQuietWindow(now)) return skip("quiet_window", "22:30 to 23:45Z is the evening's");
  if (now - deps.startedAt < START_GRACE_MS) return skip("recent_start", "the daemon started less than ten minutes ago");
  const last = deps.lastRoundAt();
  if (last !== null && now - last < ROUND_GAP_MS) return skip("hour", "another program's round began less than an hour ago");
  const free = deps.freeBytes();
  if (free < ROOM_BYTES) return skip("room", `${(free / 1024 ** 3).toFixed(1)} GB free, ${(ROOM_BYTES / 1024 ** 3).toFixed(0)} GB needed`, true);

  const root = join(deps.programsDir, SURFACE);
  const aside = noticeHandSwitch(deps.programsDir, SURFACE, now);
  if (aside) deps.record({ level: "warn", type: "program.update_held", msg: `${SURFACE} ${aside}: set aside by hand (current was moved back); held until the vendor has a newer version` });
  deps.sweepUnmarked();

  // 2. The release, by the installer's own rule. No place answering, or an answer that is not a valid stable tag, is no round and one notice, never a guess.
  const release = await findRelease(deps);
  if (!("tag" in release)) {
    deps.record({ level: "warn", type: "program.update_failed", msg: `${SURFACE} release: ${release.detail}; no round` });
    deps.notify("hermes:release", `hermes: no update round (${release.detail}). The installer's rule for "stable" may have changed; nothing is guessed.`);
    return skip("no_release", release.detail);
  }
  const version = versionOfTag(release.tag);
  const name = folderName(version, release.commit);
  const ran = await deps.runningVersion().catch(() => null);
  if (ran !== null && ran === version) return { did: "unchanged", version };
  if (deps.heldForNumbers(name, ran)) return { did: "held", version, why: "held for its numbers while this version runs; not fetched again until the release or the running version is another" };
  const heldAt = deps.heldAt(name);
  if (heldAt !== null && now - heldAt < HELD_MS) return { did: "held", version, why: "failed or held within a day; not looked at again yet" };
  if (versionsOf(deps.programsDir, SURFACE).includes(name)) return { did: "held", version, why: "a folder of ours for it exists and is not the one running: set aside by hand" };

  const folder = join(root, name);
  const file = join(folder, HERMES_ENTRY);
  const from = currentVersion(deps.programsDir, SURFACE);
  /** A stop at a step: the folder is removed (with its `installs/<key>`), the old Hermes goes on, one notice per version. */
  let homeAt: number | null = null;
  const homeNote = (): string => (homeAt === null ? "" : `; the home may already be at config ${homeAt < 0 ? "the new source's number" : homeAt}, and the next round compares source numbers only`);
  /** The owner's files as they were before the round's first step (see below); null before it. */
  let guarded: string | null = null;
  const OPERATOR_FILES = "the owner's ~/.local/bin/hermes or a shell file changed while it ran; what changed is not undone here";
  /** A step left a process that could not be ended (before the gate or after): the folder may still be written to, so it is left to the sweep of unmarked folders (a day), not removed. */
  let stuck = false;
  const fail = (step: string, detail: string, kind: "failed" | "held" = "failed"): HermesOutcome => {
    // A stage or the home step that changed one of the owner's files and then failed says that too: it cannot be undone from here.
    if (step !== "owner's files" && guarded !== null && deps.watched() !== guarded) detail = `${detail}; and ${OPERATOR_FILES}`;
    if (!stuck) {
      try {
        deps.removeFolder(folder);
      } catch {
        // the removal failed: the sweep of unmarked folders takes it after a day
      }
    }
    deps.record({ level: kind === "held" ? "warn" : "error", type: kind === "held" ? "program.update_held" : "program.update_failed", msg: `${SURFACE} ${name}: ${step}: ${detail}; the old Hermes goes on${homeNote()}` });
    deps.notify(`hermes:${kind}:${name}`, `hermes ${version}: the update ${kind === "held" ? "was held" : "failed"} at ${step} (${detail}). The Hermes that ran goes on running${homeNote()}.`);
    return kind === "held" ? { did: "held", version, why: `${step}: ${detail}` } : { did: "failed", step, detail, version };
  };

  // 3. The source at that commit, none of it run. A folder that is not whole is never reused.
  if (deps.exists(folder)) deps.removeFolder(folder);
  // What the program's installer and home step may touch of the owner's own (the owner's launcher, the shell files a PATH line goes into) is looked at before the first step of the round, again at the
  // gate and at the end; a change is a failure that says so (it cannot be undone from here).
  guarded = deps.watched();
  let step = await deps.git(["clone", "--filter=blob:none", "--no-checkout", `${HERMES_REPO}.git`, folder]);
  stuck ||= step.stuck === true;
  if (!step.ok) return fail("fetch", `git clone: ${step.detail}`);
  step = await deps.git(["fetch", "origin", `+refs/tags/${release.tag}:refs/tags/${release.tag}`], folder);
  stuck ||= step.stuck === true;
  if (!step.ok) return fail("fetch", `git fetch of ${release.tag}: ${step.detail}`);
  step = await deps.git(["checkout", "--force", "--detach", release.tag], folder);
  stuck ||= step.stuck === true;
  if (!step.ok) return fail("fetch", `git checkout of ${release.tag}: ${step.detail}`);
  const head = await deps.git(["rev-parse", "HEAD"], folder);
  if (!head.ok || head.stdout.trim() !== release.commit) return fail("fetch", `HEAD is ${head.stdout.trim() || "unreadable"}, the release ${release.tag} is ${release.commit}`);

  // 4. The three numbers, and the migration steps above the running config number, there and in the Hermes that runs now.
  const runningRoot = deps.runningRoot();
  const read = (dir: string | null): Record<NumberName, number | null> => ({
    config: readNumber(dir ? deps.readText(join(dir, NUMBER_FILES.config.file)) : null, "config"),
    auth: readNumber(dir ? deps.readText(join(dir, NUMBER_FILES.auth.file)) : null, "auth"),
    store: readNumber(dir ? deps.readText(join(dir, NUMBER_FILES.store.file)) : null, "store"),
  });
  const verdict = compareNumbers(read(runningRoot), read(folder), (a, b) => readMigrationSteps(deps.readText(join(folder, MIGRATIONS_FILE)), a, b));
  if (!verdict.proceed) return fail(`numbers (running ${ran ?? "none"})`, verdict.why, "held");

  // 5. Before the gate: the stages that write only beside what runs (`<home>/tools`, `<home>/installs/<key>`). The installer's own HEAD must still be our commit.
  for (const stage of STAGES_BEFORE_GATE) {
    step = await deps.installer(folder, stage);
    stuck ||= step.stuck === true;
    if (!step.ok) return fail(`installer stage ${stage}`, step.stuck ? `${step.detail}; its folder is left to the sweep` : step.detail);
  }
  if (deps.watched() !== guarded) return fail("owner's files", "the owner's ~/.local/bin/hermes or a shell file changed while the installer ran; nothing is switched, and what changed is not undone here");
  const after = await deps.git(["rev-parse", "HEAD"], folder);
  if (!after.ok || after.stdout.trim() !== release.commit) return fail("repository", `the installer chose another commit than the rule we read (${after.stdout.trim() || "unreadable"}, not ${release.commit}): a newer release, or the rule changed`);
  // install.sh `${INSTALL_DIR}.broken-<stamp>`: an unreadable .git is moved aside and cloned afresh, which would not be our fetched source.
  const broken = deps.names(root).filter((n) => n.startsWith(`${name}.broken-`));
  if (broken.length > 0) return fail("repository", `the installer moved the checkout aside (${broken[0]}) and cloned it afresh`);

  // 6. The gate for what touches the home. The checked folder is not kept across a skip (an unmarked one is swept after a day, and a retry removes it first).
  const notNow = (why: HermesSkip, detail: string): HermesOutcome => {
    try {
      deps.removeFolder(folder);
    } catch {
      // swept later
    }
    return skip(why, detail);
  };
  if (inQuietWindow(deps.now())) return notNow("quiet_window", "the quiet window began while the source was fetched; tried again at a later round");
  if (!deps.restartSafe()) return notNow("not_safe", "restart-safety is not safe, so the home is not touched");
  // The lock first, then the count: a turn taken in after the lock is refused, so the count can only fall. Everything to the switch or the stop is under it, and it is let go in the `finally`.
  const unlock = deps.lock();
  if (!unlock) return notNow("busy", "the surface is locked already (an earlier round that has not ended), so the home is not touched");
  const lockedFirst = deps.now();
  try {
    if (deps.turnsRunning() > 0) return notNow("busy", "a hermes turn is taken in and not finished, so the home is not touched");
    await deps.settle();
    // From here the home's files are written (the stages, the first start): a stop leaves the home at the new source's config number, or short of it by a failed step.
    homeAt = readNumber(deps.readText(join(folder, NUMBER_FILES.config.file)), "config") ?? -1;
    const lockedAt = deps.now();
    const left = (): number => LOCK_MAX_MS - (deps.now() - lockedAt);
    const timeFor = (what: string): number | string => {
      const share = left() - AFTER_STAGES_RESERVE_MS;
      return share < STAGE_FLOOR_MS ? `no time left under the lock (${Math.max(0, Math.round(left() / 60_000))} minutes of ${Math.round(LOCK_MAX_MS / 60_000)}, ${Math.round(AFTER_STAGES_RESERVE_MS / 60_000)} kept for the check and the look): stopped before ${what}` : share;
    };
    for (const stage of STAGES_AFTER_GATE) {
      const share = timeFor(`the stage ${stage}`);
      if (typeof share === "string") return fail(`installer stage ${stage}`, share);
      step = await deps.installer(folder, stage, share);
      stuck ||= step.stuck === true;
      if (!step.ok) return fail(`installer stage ${stage}`, step.stuck ? `${step.detail}; the surface stays out for update until the lock's time is over` : step.detail);
    }

    // 6b. The home step of the program itself (what an ordinary first start would do, which the check question does not: it ignores the user's config). First `cli.expose_on_path: false` in our
    // home, so that the program publishes no launcher into the owner's `~/.local/bin` now or at any later start; then the step with a HOME of its own; the owner's launcher and shell files
    // are looked at before and after, and a change is a failure that says so (it cannot be undone from here).
    step = deps.exposeOff();
    if (!step.ok) return fail("expose off", step.detail);
    const homeTime = timeFor("the program's home step");
    if (typeof homeTime === "string") return fail("post-update", homeTime);
    step = await deps.postUpdate(folder, homeTime);
    stuck ||= step.stuck === true;
    if (!step.ok) return fail("post-update", step.stuck ? `${step.detail}; the surface stays out for update until the lock's time is over` : step.detail);
    const migrated = /^[ \t]*post-update migrate_config: ([^\n]*)$/m.exec(step.stdout)?.[1]?.trim() ?? null;
    if (deps.watched() !== guarded) return fail("owner's files", "the owner's ~/.local/bin/hermes or a shell file changed while the program's home step ran; nothing is switched, and what changed is not undone here");

    // 7. One start and one measured question on the new folder (the home is migrated already, by the step above: the question itself ignores the user's config). Then the gateway is settled whatever the answer was.
    const checked = await deps.check(file, version).catch((error): CheckResult => ({ ok: false, stage: "check", detail: (error as Error).message }));
    await deps.settle();

    // 7b. The way back is proved, not assumed: one sign-in look with the OLD Hermes, on the migrated home, no question. Only a look that says the sign-in is dead is `out`; a look that came to
    // nothing, or says the server failed, is looked at again a few minutes later, and if it is still nothing the new version is not switched to and nothing is said to be out.
    const oldFile = deps.runningFile();
    const look = async (): Promise<SignInLook> => deps.signInLook(oldFile).catch((): SignInLook => ({ state: "unknown", detail: "the look failed to run" }));
    let looked = await look();
    let again = false;
    if (looked.state === "unknown" && left() > LOOK_AGAIN_MS + LOOK_MS + 30_000) {
      await deps.sleep(LOOK_AGAIN_MS);
      again = true;
      looked = await look();
    }
    if (looked.state === "out") {
      try {
        deps.removeFolder(folder);
      } catch {
        // swept later
      }
      deps.record({ level: "error", type: "program.update_held", msg: `hermes out: ${name}: the old Hermes cannot be shown to run on the migrated home (${looked.detail}${again ? "; looked at twice" : ""}); no further round${homeNote()}` });
      deps.notify(`hermes:out:${name}`, `hermes ${version}: the update migrated the daemon's Hermes home, and the old Hermes says its sign-in is gone afterwards (${looked.detail}). Hermes may be out until someone looks. No further update round will run. Hermes' own snapshot was not used: it would put back an older sign-in${homeNote()}.`);
      return { did: "out", version, detail: looked.detail };
    }
    if (looked.state === "unknown") return fail("sign-in look", `${looked.detail}, twice, ${Math.round(LOOK_AGAIN_MS / 60_000)} minutes apart; the old Hermes is not shown to run on the migrated home, and not shown not to`);
    if (checked.unchecked) {
      deps.record({ level: "warn", type: "program.update_unchecked", msg: `${SURFACE} ${version}: not checked (${checked.detail ?? "a limit refused the question"}); not switched to, tried again at the next round${homeNote()}` });
      deps.removeFolder(folder);
      return { did: "unchecked", version, detail: checked.detail ?? "" };
    }
    if (!checked.ok) return fail(`check (${checked.stage ?? "check"})`, checked.detail ?? "failed");

    // 8. The mark last, then the link, then two kept. Quiet window and restart-safety are looked at again right before (no turn can have come in: the surface is locked).
    // The check question was the new version's first start: the owner's files are looked at once more before anything is switched.
    if (deps.watched() !== guarded) return fail("owner's files", "the owner's ~/.local/bin/hermes or a shell file changed while the new version was checked; nothing is switched, and what changed is not undone here");
    if (inQuietWindow(deps.now()) || !deps.restartSafe()) return notNow("not_safe", `the checked folder is not switched to now (quiet window or restart-safety); a later round makes it again${homeNote()}`);
    deps.mark(folder);
    const was = deps.switchTo(name);
    const removed = deps.tidy();
    deps.record({
      level: "info",
      type: "program.updated",
      msg: `${SURFACE} ${was ?? from ?? "the owner's own"} -> ${name} (the installer's stable release ${release.tag}; checked, the old Hermes proved on the migrated home${migrated ? `; the home step's own line: migrate_config ${migrated}${/^skipped/.test(migrated) ? " (a skip is no failure: the program leaves such a config as it is)" : ""}` : ""}, switched${removed.length ? `; removed ${removed.join(", ")}` : ""})`,
    });
    return { did: "updated", version, from: was ?? from };
  } finally {
    // A step whose processes could not be ended keeps the lock to its end: a turn must not get in on a home something is still writing to.
    if (stuck) unlock("until-expiry", Math.max(0, LOCK_MAX_MS - (deps.now() - lockedFirst)));
    else unlock();
  }
}

type Release = { tag: string; commit: string } | { detail: string };

/** The installer's rule: the API's tag, else the redirect's, else the highest `vX.Y.Z` of `ls-remote`; then the commit the tag names. */
async function findRelease(deps: HermesRoundDeps): Promise<Release> {
  let tag: string | null = null;
  const api = await deps.httpGet(HERMES_API_LATEST).catch(() => null);
  if (api && api.status === 200) tag = tagFromApi(api.body);
  if (tag === null) {
    const page = await deps.httpGet(HERMES_PAGE_LATEST).catch(() => null);
    if (page && page.status >= 300 && page.status < 400) tag = tagFromLocation(page.location);
  }
  if (tag === null) {
    const listed = await deps.git(["ls-remote", "--tags", "--refs", `${HERMES_REPO}.git`, "refs/tags/v*"]);
    if (listed.ok) tag = highestStable(listed.stdout);
  }
  if (tag === null) return { detail: "no valid stable tag from the API, the releases page or the tag list (the installer's rule, install.sh `latest_stable_release`)" };
  const peeled = await deps.git(["ls-remote", `${HERMES_REPO}.git`, `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
  const commit = peeled.ok ? commitOfTag(peeled.stdout, tag) : null;
  if (commit === null) return { detail: `the commit of ${tag} could not be read` };
  return { tag, commit };
}

