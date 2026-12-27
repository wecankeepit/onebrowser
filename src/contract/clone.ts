/**
 * Card CK1 (24 December 2026): the contract repository's file, `proposals/seat-openrouter-rows.json`, kept current by the daemon itself, in a clone of its own. `seats.openrouter_table` (and
 * with it the seats' OpenRouter rows and DF1's default pick) names a file inside this clone, so a ranking that bloomwinnow changes in the contract reaches the machine without anyone running `git pull`.
 *
 * The rules, each one the manager's:
 * - **A full clone of one branch**, not a shallow one: with `--depth 1` git does not know a new commit's parent, and `merge --ff-only` would refuse nearly every update as unrelated history.
 * - **The folder is the daemon's own only if its marker is there**: `.git/onebrowser-clone`, inside git's own folder, so that the working tree stays clean (`status --porcelain` empty) and the
 *   daemon does not skip its own clone for ever. A folder that is there without the marker is handed off and said once. A folder that is not there is cloned into a temporary name beside it and renamed.
 * - **Updated only when clean and on its branch**: `fetch` of the configured remote and branch, then `merge --ff-only FETCH_HEAD`. Never a reset, a checkout of files, a stash or a force.
 * - **Every git call** has `-c core.hooksPath=/dev/null`, no submodules, no prompts (`GIT_TERMINAL_PROMPT=0`, ssh in `BatchMode`), a minute's limit, and an environment built from a short list of
 *   names: none of the daemon's keys is passed on.
 * - **The sign-in is the account's own**: whatever git on this machine already has (an ssh agent, a credential helper). Where it has none the daemon says "sign-in needed" once. No key is made here.
 * - **The remote is never logged, and git's own words never go into an event**: the stderr is read to name a kind, and only the kind (`FAILURE_KINDS`) is said, once per kind until a pull is good again.
 *   "no connection" and "timed out" are said only when the second look in a row fails (the line drops now and then); the other kinds at once. After a restart the newest of the two events (failed, or good again)
 *   is read back, as DF1 does, so that the same fault is not said twice.
 * - Off where `seats.contract_clone` is absent. Asked again each hour (the first time two minutes after the start); one pull at a time.
 */
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { gitBinary } from "../git-binary.ts";
import { guardedExecFile } from "../spawn-guard.ts";

export interface ContractCloneConfig {
  remote: string;
  dir: string;
  branch: string;
}

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs git with these arguments. A stand-in in a test; the daemon's is `runGit`. Never rejects. */
export type GitRun = (args: readonly string[], options: { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<GitResult>;

export const MARKER = "onebrowser-clone";
export const FIRST_LOOK_MS = 2 * 60_000;
export const EVERY_MS = 60 * 60_000;
export const GIT_TIMEOUT_MS = 60_000;

/** What a failed look is called in an event. The words are ours, never git's. */
export const FAILURE_KINDS = ["sign-in needed", "no connection", "timed out", "history differs", "local changes", "another branch", "folder not the daemon's own", "not a repository", "git failed"] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

/** The names git needs and nothing else (`LC_ALL=C` so that its words can be told apart). The daemon's own keys and tokens are not among them. */
const ENV_NAMES = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK", "XDG_CONFIG_HOME"] as const;
export function gitEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ENV_NAMES) if (base[name] !== undefined) env[name] = base[name];
  env["LC_ALL"] = "C";
  env["GIT_TERMINAL_PROMPT"] = "0";
  env["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes";
  return env;
}

/** The options in front of every git call. */
export const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false", "-c", "protocol.ext.allow=never", "-c", "core.fsmonitor=false"] as const;

/** Which kind a failed git call was, from its exit and its words (read here, never said). */
export function failureKind(result: GitResult): FailureKind {
  if (result.timedOut) return "timed out";
  const text = result.stderr;
  if (/could not read (username|password)|authentication failed|permission denied|terminal prompts disabled|publickey|requested url returned error: (401|403)|repository not found|access denied|invalid username or token/i.test(text)) return "sign-in needed";
  if (/could not resolve host|unable to access|connection (refused|reset|timed out)|network is unreachable|early eof|remote end hung up|operation timed out|temporary failure in name resolution|could not connect/i.test(text)) return "no connection";
  if (/not possible to fast-forward|refusing to merge unrelated histories|diverging|have diverged/i.test(text)) return "history differs";
  if (/not a git repository|dubious ownership/i.test(text)) return "not a repository";
  return "git failed";
}

const exec = promisify(guardedExecFile);

/** The daemon's git: the file of `git-binary.ts`, through the spawn guard, with a limit. */
export const runGit: GitRun = async (args, options) => {
  try {
    const { stdout, stderr } = await exec(gitBinary(), [...args], { cwd: options.cwd, env: options.env, timeout: options.timeoutMs, maxBuffer: 1 << 20, encoding: "utf8" });
    return { code: 0, stdout: String(stdout), stderr: String(stderr), timedOut: false };
  } catch (error) {
    const e = error as { code?: number | string; stdout?: string; stderr?: string; killed?: boolean; signal?: string };
    return { code: typeof e.code === "number" ? e.code : null, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? ""), timedOut: e.killed === true || e.signal === "SIGTERM" };
  }
};

export interface ContractCloneDeps {
  /** `seats.contract_clone`, read at each look; null: off. */
  config: () => ContractCloneConfig | null;
  git?: GitRun;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** The folder's head changed (or it was cloned): whoever reads a file in it reads again. */
  onChange?: () => void;
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
  /** The newest event of a type, or null (the store's `newestEvent` from the beginning of time): a restart reads back what was last said. */
  newestEvent?: (type: string) => { at: string; msg: string } | null;
}

export type Look = { kind: "off" } | { kind: "cloned" | "pulled" | "current"; head: string } | { kind: "failed"; why: FailureKind };

export class ContractClone {
  readonly #deps: ContractCloneDeps;
  #busy = false;
  /** The kind the last look failed with, said once: null while looks are good. */
  #failing: FailureKind | null | undefined = undefined;
  /** How many looks in a row have failed with a kind that comes and goes (the line drops now and then). */
  #soft = 0;
  #first: NodeJS.Timeout | null = null;
  #every: NodeJS.Timeout | null = null;

  constructor(deps: ContractCloneDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.stop();
    this.#first = setTimeout(() => {
      void this.look();
      this.#every = setInterval(() => void this.look(), EVERY_MS);
      this.#every.unref();
    }, FIRST_LOOK_MS);
    this.#first.unref();
  }

  stop(): void {
    if (this.#first) clearTimeout(this.#first);
    if (this.#every) clearInterval(this.#every);
    this.#first = null;
    this.#every = null;
  }

  /** One look: clone, or fetch and fast-forward. Never throws; one at a time (a look that finds another running is `current` of nothing: off). */
  async look(): Promise<Look> {
    const config = this.#deps.config();
    if (!config || this.#busy) return { kind: "off" };
    this.#busy = true;
    try {
      const result = existsSync(config.dir) ? await this.#update(config) : await this.#clone(config);
      if (result.kind === "failed") this.#fail(result.why);
      else this.#good();
      return result;
    } catch {
      // A file system refusal (no room, no right): a kind of its own would say too much of the path; it is the one general kind.
      this.#fail("git failed");
      return { kind: "failed", why: "git failed" };
    } finally {
      this.#busy = false;
    }
  }

  #git(args: readonly string[], cwd?: string): Promise<GitResult> {
    const run = this.#deps.git ?? runGit;
    return run([...SAFE, ...args], { ...(cwd ? { cwd } : {}), env: (this.#deps.env ?? gitEnvironment)(), timeoutMs: GIT_TIMEOUT_MS });
  }

  /** What was last said, read back once after a start: the kind of a failure not yet followed by "updated again", or null. */
  #said(): FailureKind | null {
    if (this.#failing !== undefined) return this.#failing;
    this.#failing = null;
    const failed = this.#deps.newestEvent?.("contract.pull_failed") ?? null;
    if (failed) {
      const again = this.#deps.newestEvent?.("contract.pull_ok_again") ?? null;
      if (!again || again.at < failed.at) {
        const kind = FAILURE_KINDS.find((k) => failed.msg.endsWith(`: ${k}`));
        if (kind) this.#failing = kind;
      }
    }
    return this.#failing;
  }

  #fail(why: FailureKind): void {
    const comes = why === "no connection" || why === "timed out";
    this.#soft = comes ? this.#soft + 1 : 0;
    // A connection that drops now and then is said when the second look in a row fails, not the first.
    if (comes && this.#soft < 2) return;
    if (this.#said() === why) return;
    this.#failing = why;
    this.#deps.record({ level: "warn", type: "contract.pull_failed", msg: `the contract clone could not be updated: ${why}` });
  }

  #good(): void {
    this.#soft = 0;
    if (this.#said() === null) return;
    this.#failing = null;
    this.#deps.record({ level: "info", type: "contract.pull_ok_again", msg: "the contract clone is updated again" });
  }

  async #head(cwd: string): Promise<string | null> {
    const r = await this.#git(["rev-parse", "HEAD"], cwd);
    const sha = r.stdout.trim();
    return r.code === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  }

  async #clone(config: ContractCloneConfig): Promise<Look> {
    const parent = dirname(config.dir);
    mkdirSync(parent, { recursive: true });
    // A name beside the folder, made here and ended here: only it is ever removed.
    const temporary = join(parent, `.${basename(config.dir)}.cloning-${process.pid}-${(this.#deps.now ?? Date.now)()}`);
    const cloned = await this.#git(["clone", "--single-branch", "--branch", config.branch, "--", config.remote, temporary], parent);
    if (cloned.code !== 0) {
      rmSync(temporary, { recursive: true, force: true });
      return { kind: "failed", why: failureKind(cloned) };
    }
    try {
      writeFileSync(join(temporary, ".git", MARKER), `${new Date((this.#deps.now ?? Date.now)()).toISOString()}\n`);
      renameSync(temporary, config.dir);
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true });
      throw error;
    }
    const head = (await this.#head(config.dir)) ?? "";
    this.#deps.record({ level: "info", type: "contract.pulled", msg: `the contract clone was made, now at ${head.slice(0, 7) || "an unknown commit"}` });
    this.#deps.onChange?.();
    return { kind: "cloned", head };
  }

  async #update(config: ContractCloneConfig): Promise<Look> {
    const dir = config.dir;
    // Not ours: a folder that is there without the marker (or is not a folder) is left as it is.
    let ours = false;
    try {
      ours = statSync(dir).isDirectory() && existsSync(join(dir, ".git", MARKER));
    } catch {
      ours = false;
    }
    if (!ours) return { kind: "failed", why: "folder not the daemon's own" };
    const status = await this.#git(["status", "--porcelain"], dir);
    if (status.code !== 0) return { kind: "failed", why: failureKind(status) === "git failed" ? "not a repository" : failureKind(status) };
    if (status.stdout.trim() !== "") return { kind: "failed", why: "local changes" };
    const branch = await this.#git(["rev-parse", "--abbrev-ref", "HEAD"], dir);
    if (branch.code !== 0 || branch.stdout.trim() !== config.branch) return { kind: "failed", why: "another branch" };
    const before = await this.#head(dir);
    const fetched = await this.#git(["fetch", "--no-tags", "--no-recurse-submodules", "--", config.remote, config.branch], dir);
    if (fetched.code !== 0) return { kind: "failed", why: failureKind(fetched) };
    const merged = await this.#git(["merge", "--ff-only", "--no-edit", "FETCH_HEAD"], dir);
    if (merged.code !== 0) return { kind: "failed", why: failureKind(merged) };
    const after = await this.#head(dir);
    if (after === null) return { kind: "failed", why: "git failed" };
    if (after === before) return { kind: "current", head: after };
    this.#deps.record({ level: "info", type: "contract.pulled", msg: `the contract clone is now at ${after.slice(0, 7)}` });
    this.#deps.onChange?.();
    return { kind: "pulled", head: after };
  }
}
