/**
 * Card SG (24 December 2026, after a test started the owner's real `claude --chrome` three times on linuxbox): **under test, a guarded runner starts only a file that is a stand-in, or
 * one of a short list of system tools with a reason.** Everything else is refused, so no list of names has to be complete, and `sh -c`, `env claude`, `systemd-run`, a link under another name
 * and `shell: true` are covered without being named.
 *
 * "A stand-in" is a file whose real path (links followed) lies in the system's temporary folder, `/tmp`, or the repository's `test/` folder. "The file that would start" is the path the
 * call names (taken from its cwd), or the first executable file on the PATH the call would use: its `env.PATH` if it gives an env, else the process's; with no PATH at all the system
 * searches `/usr/bin:/bin` and so does the guard. Where no file is found nothing is refused and the spawn fails by itself.
 *
 * The short list (SYSTEM_TOOLS): `ps`, `sysctl`, `memory_pressure`, `getconf`, `openssl`, poppler's `pdftotext`/`pdftohtml`/`pdftoppm`/`pdfinfo`, `ffmpeg`, `ffprobe`, the repository's own
 * `scripts/ocr`; `footprint` of this process or a child it started, as `footprint <pid>` and nothing else; `git`: reading subcommands anywhere, changing ones (`GIT_CHANGING`) only where the folder lies in the temporary folder and is not the repository itself; `push`, `pull`, `fetch`, `clone` and `ls-remote` only to an explicit local path or `file://` (never a remote's name, `--all`, `--repo`, a `-c` that rewrites an address); every other subcommand is refused; and `process.execPath` (our own node)
 * running a script of the repository or of the temporary folder (never `-e`). A tool is allowed only where both its name and the name of the file it really is stand on the list.
 *
 * "Under test" is `VITEST` or `ONEBROWSER_UNDER_TEST` set **and not empty** (as the shell scripts read them; test/script-env.ts sets the second for a child that has an environment of its
 * own). Outside a test these are Node's own, with one exception (card NU3, src/apple-tools.ts): on a Mac without Apple's developer tools their stand-ins are not started. One switch lets a real Chrome through: `ONEBROWSER_E2E_CHROME=1`, set only by `pnpm run test:e2e`, for Chrome with a
 * `--user-data-dir` inside the temporary folder and nothing else. A `spawn`, `run` or `look` a test hands to a module never reaches here. The daemon says so in one `error` event if either
 * mark is set when it starts (`guardMarksSet`).
 *
 * Nobody has to remember this module: test/spawn-guard.test.ts reads all of `src/` and fails for any file that imports a runner from `node:child_process` without being on its list.
 */
import { execFile as nodeExecFile, execFileSync as nodeExecFileSync, spawn as nodeSpawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AppleTools, isStandIn, type MacTools } from "./apple-tools.ts";

/** Tools a test may start for real, by the name the call gives and the name of the file it really is, each with its reason. */
export const SYSTEM_TOOLS: Readonly<Record<string, string>> = {
  ps: "the process list (stale Chrome, pids)",
  sysctl: "the machine's memory pressure",
  memory_pressure: "the machine's memory pressure",
  getconf: "the user's temporary directory",
  openssl: "the test CA, in a temporary folder",
  pdftotext: "poppler on a local PDF",
  pdfinfo: "poppler on a local PDF",
  pdftohtml: "poppler on a local PDF",
  pdftoppm: "poppler on a local PDF",
  ffmpeg: "ffmpeg on local files",
  ffprobe: "ffprobe on local files",
  git: "git on local folders, never over the network",
  footprint: "phys_footprint of a pid (this process or a child it started, nothing else)",
};
const CHROME_NAMES: ReadonlySet<string> = new Set(["Google Chrome", "Google Chrome for Testing", "Chromium", "chrome", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome-headless-shell"]);
/** git subcommands that only read: allowed wherever the folder is. */
const GIT_READ: ReadonlySet<string> = new Set(["status", "log", "show", "diff", "diff-tree", "diff-index", "rev-parse", "rev-list", "show-ref", "cat-file", "ls-files", "ls-tree", "for-each-ref", "describe", "merge-base", "name-rev", "check-ignore", "version"]);
/** git subcommands that change the folder they work in (its files, index, refs or config): allowed only where that folder lies in the temporary folder and is not the repository itself. Not on any list: refused. */
const GIT_CHANGING: ReadonlySet<string> = new Set(["init", "add", "rm", "mv", "commit", "commit-tree", "write-tree", "hash-object", "update-ref", "symbolic-ref", "branch", "tag", "checkout", "switch", "reset", "restore", "stash", "merge", "apply", "worktree", "config", "clean"]);
/** git subcommands that reach an address: allowed only with an explicit local path (or `file://`) and none of the options below. */
const GIT_NETWORK: ReadonlySet<string> = new Set(["push", "pull", "fetch", "clone", "ls-remote"]);
/** `git remote` subcommands that only edit the folder's config. `update`, `show`, `prune` and no subcommand at all reach (or list) the remotes and are refused. */
const GIT_REMOTE_LOCAL: ReadonlySet<string> = new Set(["add", "get-url", "set-url", "rename", "remove", "rm"]);
/** Options that name an address or a program by another road, or take every remote of the folder. */
const GIT_REFUSED_OPTIONS = /^(--all|--multiple|--repo(=.*)?|--upload-pack(=.*)?|--receive-pack(=.*)?|--exec(=.*)?|--recurse-submodules(=.*)?|--server-option(=.*)?|-o|--config(=.*)?|--config-env(=.*)?|--template(=.*)?|--shallow-submodules)$/;
/** Options of the network subcommands that take a separate value, which is not the address. */
const GIT_VALUED_OPTIONS: ReadonlySet<string> = new Set(["--depth", "--branch", "-b", "--origin", "--filter", "--jobs", "-j", "--reference", "--separate-git-dir", "--shallow-since", "--shallow-exclude", "--deepen", "--negotiation-tip", "--refmap", "--sort", "--push-option", "--signed"]);
/** A `-c key=value` whose key rewrites an address, runs a program or opens a connection. */
const GIT_REFUSED_CONFIG = /insteadof|pushurl|(^|\.)url\.|\.url\b|sshcommand|gitproxy|proxy|credential|protocol\.|uploadpack|receivepack|fsmonitor|hookspath|askpass|helper|alias\./i;
/** Environment variables that do the same. */
const GIT_REFUSED_ENV = ["GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_PROXY_COMMAND", "GIT_ASKPASS", "GIT_EXTERNAL_DIFF", "GIT_EXEC_PATH"];

const set = (value: string | undefined): boolean => value !== undefined && value !== "";
export const underTest = (env: NodeJS.ProcessEnv = process.env): boolean => set(env["VITEST"]) || set(env["ONEBROWSER_UNDER_TEST"]);
/** The daemon's one `error` event at its start where a mark is set (even empty): its words say what is true, that a set mark is on and an empty one is off. */
export function guardMarksEvent(env: NodeJS.ProcessEnv = process.env): { type: "guard.marks_set"; msg: string } | null {
  const marks = guardMarksSet(env);
  if (marks.length === 0) return null;
  const on = marks.filter((m) => env[m] !== "");
  const empty = marks.filter((m) => env[m] === "");
  const parts: string[] = [];
  if (on.length > 0) parts.push(`${on.join(" and ")} ${on.length > 1 ? "are" : "is"} set in this daemon's environment: the spawn guard is ON and refuses every program it starts that is not a stand-in`);
  if (empty.length > 0) parts.push(`${empty.join(" and ")} ${empty.length > 1 ? "are" : "is"} set but empty: ${on.length > 0 ? "an empty mark is off" : "the spawn guard is OFF (an empty mark is off)"}`);
  return { type: "guard.marks_set", msg: `${parts.join("; ")}; unset ${marks.length > 1 ? "them" : "it"} and restart` };
}
/** True where either mark is set, even empty. */
export const guardMarksSet = (env: NodeJS.ProcessEnv = process.env): string[] => ["VITEST", "ONEBROWSER_UNDER_TEST"].filter((name) => env[name] !== undefined);

const real = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};
const repoRoot = (): string | null => real(fileURLToPath(new URL("../", import.meta.url)));
const inside = (at: string, roots: readonly (string | null)[]): boolean => roots.some((root) => root !== null && (at === root || at.startsWith(`${root}/`)));
const tempRoots = (): (string | null)[] => [real(tmpdir()), real("/tmp")];
const standInRoots = (): (string | null)[] => [...tempRoots(), real(fileURLToPath(new URL("../test/", import.meta.url)))];
/** Whether the file at `path` is one a test made or ships: what an opener that must never start the real thing under test asks of its binary. */
export const isTestStandIn = (path: string): boolean => {
  const at = real(path);
  return at !== null && inside(at, standInRoots());
};

const executable = (file: string): boolean => {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

type Options = { env?: NodeJS.ProcessEnv | Record<string, string | undefined>; cwd?: string | URL; shell?: boolean | string };

/** The file the call would start: the path it names (from its cwd), or the first executable file on the PATH it would use. `null` where there is none. */
export function firstFound(command: string, options: Options = {}): string | null {
  if (command.includes("/")) {
    const cwd = typeof options.cwd === "string" ? options.cwd : process.cwd();
    const file = isAbsolute(command) ? command : resolve(cwd, command);
    return executable(file) ? file : null;
  }
  // No PATH where the call has an env without one, or the process has none: the system searches its default folders.
  const given = options.env ? options.env["PATH"] : process.env["PATH"];
  const path = given === undefined || given === "" ? "/usr/bin:/bin" : given;
  const cwd = typeof options.cwd === "string" ? options.cwd : process.cwd();
  for (const entry of path.split(delimiter)) {
    // An empty entry means the current folder, and so does a relative one: the folder the call would run in.
    const file = join(resolve(cwd, entry === "" ? "." : entry), command);
    if (executable(file)) return file;
  }
  return null;
}

/** The first argument of `node` that names the script it runs, or null where it runs inline code (`-e`, `-p`) or none. */
function scriptOf(args: readonly string[]): string | null {
  const valued = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "--conditions", "-C"]);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-e" || arg === "--eval" || arg === "-p" || arg === "--print" || arg === "-i" || arg === "--interactive" || arg.startsWith("--eval=") || arg.startsWith("--print=")) return null;
    if (valued.has(arg)) i += 1;
    else if (!arg.startsWith("-")) return arg;
  }
  return null;
}

/** git's global options (`-C <dir>`, `-c <k=v>`, `--git-dir`, `--work-tree`...), its subcommand and everything after it. `dir` is where `-C` points the command. */
function gitParts(args: readonly string[], cwd: string): { sub: string | null; rest: string[]; dir: string; configs: string[]; globals: string[] } {
  let dir = cwd;
  const configs: string[] = [];
  const globals: string[] = [];
  let i = 0;
  for (; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-C") dir = resolve(dir, args[++i] ?? ".");
    else if (arg === "-c") configs.push(args[++i] ?? "");
    else if (arg === "--git-dir" || arg === "--work-tree" || arg === "--namespace" || arg === "--exec-path" || arg === "--config-env") {
      globals.push(arg);
      i += 1;
    } else if (arg.startsWith("-")) globals.push(arg);
    else break;
  }
  return { sub: args[i] ?? null, rest: args.slice(i + 1), dir, configs, globals };
}

const localAddress = (address: string): boolean => address.startsWith("/") || address.startsWith("file://");

/** The real path of `path`, or of its nearest existing ancestor with the rest put back (a folder about to be made). */
function realish(path: string): string {
  let rest = "";
  let at = resolve(path);
  for (;;) {
    const found = real(at);
    if (found !== null) return rest ? join(found, rest) : found;
    const parent = resolve(at, "..");
    if (parent === at) return resolve(path);
    rest = rest ? join(basename(at), rest) : basename(at);
    at = parent;
  }
}
/** A place git may change in a test: inside the temporary folder, and not the repository itself (a worktree of ours in /tmp is the repository). */
const mayChange = (path: string): boolean => {
  const at = realish(path);
  return inside(at, tempRoots()) && !inside(at, [repoRoot()]);
};
/** An explicit local address as a path (`/x` or `file:///x`), or null where it is anything else. */
const localPath = (address: string): string | null => (address.startsWith("file://") ? (address.slice(7).startsWith("/") ? decodeURIComponent(address.slice(7)) : null) : address.startsWith("/") ? address : null);

/** Why a git call is refused, or null. A list of what is allowed: reading anywhere, changing only in the temporary folder, reaching an address only to an explicit local path. */
function gitOk(args: readonly string[], cwd: string, env: Options["env"]): string | null {
  const { sub, rest, dir, configs, globals } = gitParts(args, cwd);
  const e = env ?? process.env;
  for (const name of GIT_REFUSED_ENV) if (e[name] !== undefined) return `git with ${name} in its environment`;
  for (const value of configs) if (GIT_REFUSED_CONFIG.test(value)) return `git with -c ${value.split("=")[0]}`;
  for (const g of globals) if (g.startsWith("--config-env") || g.startsWith("--exec-path")) return `git ${g.split("=")[0]}`;
  if (sub === null) return args.length > 0 && args.every((a) => a === "--version" || a === "--help") ? null : "git with no subcommand";
  for (const a of rest) if (a === "--global" || a === "--system" || a === "--file" || a.startsWith("--file=")) return `git ${sub} ${a.split("=")[0]}`;
  // Where the folder git works in is, from -C (or the call's own cwd, which is the process's where none is given), and from --git-dir / --work-tree.
  const places = [dir];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!;
    if ((a === "--git-dir" || a === "--work-tree") && args[i + 1] !== undefined) places.push(resolve(dir, args[i + 1]!));
    else if (a.startsWith("--git-dir=") || a.startsWith("--work-tree=")) places.push(resolve(dir, a.slice(a.indexOf("=") + 1)));
  }
  const changes = (): string | null => (places.every(mayChange) ? null : `git ${sub} would change ${places.find((p) => !mayChange(p))}, which is not a folder of the test's own in the temporary folder`);
  if (sub === "remote") {
    const verb = rest.find((a) => !a.startsWith("-"));
    return verb !== undefined && GIT_REMOTE_LOCAL.has(verb) ? changes() : `git remote ${verb ?? ""}`.trim();
  }
  if (GIT_NETWORK.has(sub)) {
    for (const a of rest) if (GIT_REFUSED_OPTIONS.test(a) || (sub === "clone" && a === "-u") || /^-c.+=/.test(a)) return `git ${sub} ${a}`;
    for (const a of rest) if (/^--?(c|config)$/.test(a)) return `git ${sub} ${a}`;
    // The first argument that is not an option or an option's value is the address; a clone's next one is where it goes.
    const positional: string[] = [];
    for (let k = 0; k < rest.length; k += 1) {
      const a = rest[k]!;
      if (GIT_VALUED_OPTIONS.has(a)) k += 1;
      else if (!a.startsWith("-")) positional.push(a);
    }
    const target = positional[0];
    // Only an explicit local path or a file:// address; never a remote's name (its address is the config's, which a test cannot be trusted to have set).
    const path = target === undefined ? null : localPath(target);
    if (target === undefined || path === null) return `git ${sub} ${target === undefined ? "with no explicit local path" : `to ${target}`}`;
    for (const a of rest) if (/:\/\//.test(a) && !a.startsWith("file://") && !a.startsWith("-")) return `git ${sub} to ${a}`;
    if (sub === "ls-remote") return null;
    if (sub === "push") return mayChange(path) ? changes() : `git push to ${target}, which is not in the temporary folder`;
    if (sub === "clone") {
      const into = positional[1] === undefined ? resolve(dir, basename(path).replace(/\.git$/, "")) : resolve(dir, positional[1]);
      return mayChange(into) ? null : `git clone into ${into}, which is not in the temporary folder`;
    }
    return changes(); // fetch, pull: change the folder they work in
  }
  if (GIT_READ.has(sub)) return null;
  if (GIT_CHANGING.has(sub)) {
    const bad = changes();
    if (bad) return bad;
    // `init <dir>` and `worktree add <path>` name places of their own.
    if (sub === "init" || sub === "worktree") {
      for (const a of rest) if (!a.startsWith("-") && (a.includes("/") || a.startsWith(".")) && !mayChange(resolve(dir, a))) return `git ${sub} at ${a}, which is not in the temporary folder`;
    }
    return null;
  }
  return `git ${sub}`;
}

function e2eChrome(at: string, command: string, args: readonly string[]): boolean {
  if (process.env["ONEBROWSER_E2E_CHROME"] !== "1") return false;
  const profiles = args.filter((a) => a.startsWith("--user-data-dir"));
  if (profiles.length !== 1) return false; // none, or more than one (Chrome takes the last, the guard would have judged the first)
  const profile = profiles[0]!.startsWith("--user-data-dir=") ? profiles[0]!.slice("--user-data-dir=".length) : undefined;
  if (!profile || !isAbsolute(profile)) return false;
  const where = real(profile) ?? real(resolve(profile, "..")); // the profile folder may not exist yet: its parent decides
  if (where === null || !inside(where, tempRoots())) return false;
  const chrome = (name: string) => CHROME_NAMES.has(name) || /Chrome/.test(name);
  if (basename(command) === "open") {
    const app = args[args.indexOf("-a") + 1];
    return args.includes("-a") && app !== undefined && /Chrome/.test(app);
  }
  return chrome(basename(command)) || chrome(basename(at));
}

/**
 * Throws where the call would start something that is not a stand-in or on the short list. Does nothing outside a test, or where no file would start.
 * `args` are the call's arguments (for node's script, git's remote and Chrome's profile folder).
 */
export function refuseRealProgram(command: string, options: Options | undefined = undefined, args: readonly string[] = []): void {
  if (!underTest()) return;
  const opts = options ?? {};
  if (opts.shell) throw new Error(`a test tried to start \`${command}\` through a shell (shell: true is refused under test): start the file itself, or hand in a stand-in`);
  const file = firstFound(command, opts);
  if (file === null) return;
  const at = real(file);
  if (at === null) return;
  if (inside(at, standInRoots())) return;
  const name = basename(command);
  const reason = ((): string | null => {
    // Our own node, on a script of the repository or of the temporary folder.
    if (at === real(process.execPath) || (name === "node" && basename(at) === "node")) {
      const script = scriptOf(args);
      if (script === null) return "node on inline code or no script";
      const cwd = typeof opts.cwd === "string" ? opts.cwd : process.cwd();
      const path = real(isAbsolute(script) ? script : resolve(cwd, script));
      if (path === null || !inside(path, [repoRoot(), ...tempRoots()])) return `node on the script ${script}, which is not in the repository or the temporary folder`;
      // A child with an environment of its own and no test mark would run its own starts unguarded (a script of the repository may start anything): test/script-env.ts sets the mark.
      if (opts.env && inside(path, [repoRoot()]) && !underTest(opts.env as NodeJS.ProcessEnv)) return `node on the script ${script} with an environment that carries no test mark (use scriptEnv(), which sets ONEBROWSER_UNDER_TEST)`;
      return null;
    }
    if (at === join(repoRoot() ?? "/nonexistent", "scripts", "ocr")) return null;
    // `footprint` (phys_footprint of a pid, read only): only for this process or a child it started, and only as `footprintMb` calls it (the one argument, the pid).
    if (name === "footprint" && basename(at) === "footprint") {
      const pid = args.length === 1 && /^[1-9][0-9]*$/.test(args[0]!) ? Number(args[0]) : null;
      if (pid !== null && (pid === process.pid || startedPids.has(pid))) return null;
      return `footprint on ${args.join(" ") || "no pid"}, which is not this process or a child it started (only \`footprint <pid>\` of one's own is allowed: phys_footprint of a pid)`;
    }
    if (SYSTEM_TOOLS[name] !== undefined && SYSTEM_TOOLS[basename(at)] !== undefined) {
      if (name === "git") {
        const cwd = typeof opts.cwd === "string" ? opts.cwd : process.cwd();
        return gitOk(args, cwd, opts.env);
      }
      return null;
    }
    if (e2eChrome(at, command, args)) return null;
    return `${name}${basename(at) === name ? "" : ` (really ${basename(at)})`}`;
  })();
  if (reason === null) return;
  throw new Error(`a test tried to start ${reason} for real (${command}, found at ${at}): hand it a stand-in (a spawn or run option, or a stand-in file first on PATH); only the system tools on the short list in src/spawn-guard.ts start for real`);
}

/** The pids of the children a test started through the guard's runners (for `footprint`, which may look at them). */
const startedPids = new Set<number>();
const noted = <T>(child: T): T => {
  const pid = (child as { pid?: number } | null)?.pid;
  if (typeof pid === "number") startedPids.add(pid);
  return child;
};

const optionsOf = (rest: unknown[]): Options | undefined => rest.find((r) => r !== null && typeof r === "object" && !Array.isArray(r)) as Options | undefined;
const argsOf = (rest: unknown[]): string[] => (rest.find((r) => Array.isArray(r)) ?? []) as string[];

/** Its own runner, past the guard, which would ask about it. Loaded at the first question, since run-within.ts imports this file. */
let askXcode: ReturnType<(typeof import("./run-within.ts"))["notBesideStuck"]> | undefined;
const macTools = (): MacTools => ({
  platform: process.platform,
  isStandIn,
  toolsFolder: async () => {
    try {
      askXcode ??= (await import("./run-within.ts")).notBesideStuck(nodeExecFile);
      return (await askXcode("/usr/bin/xcode-select", ["-p"], { timeout: 5_000 })).stdout.trim();
    } catch (error) {
      if (typeof (error as { code?: unknown }).code === "number") return null;
      throw error;
    }
  },
  say: (sentence) => saySentence(sentence),
});
let saySentence = (sentence: string): void => void process.stderr.write(`${sentence}\n`);
let apple = new AppleTools(macTools());
/** Where the sentence about a missing tool goes: the daemon's log. */
export function sayMissingToolsTo(say: (sentence: string) => void): void {
  saySentence = say;
}
/** Whether this Mac has Apple's developer tools, asked before anything needs git. Answers at once on another system, and in a few seconds whatever happens. */
export const lookForMacTools = (): Promise<void> => apple.look();
/** A test's own answers about this machine's tools; with none, the machine's own again. */
export function useMacTools(tools?: Partial<MacTools>): void {
  apple = new AppleTools({ ...macTools(), ...tools });
}
const startable = (command: string, options: Options | undefined): string => apple.instead(command, firstFound(command, options ?? {}));

export const guardedSpawn = ((command: string, ...rest: unknown[]) => {
  refuseRealProgram(command, optionsOf(rest), argsOf(rest));
  return noted((nodeSpawn as (...a: unknown[]) => unknown)(startable(command, optionsOf(rest)), ...rest));
}) as typeof nodeSpawn;

export const guardedExecFile = ((file: string, ...rest: unknown[]) => {
  refuseRealProgram(file, optionsOf(rest), argsOf(rest));
  return noted((nodeExecFile as (...a: unknown[]) => unknown)(startable(file, optionsOf(rest)), ...rest));
}) as typeof nodeExecFile;

export const guardedExecFileSync = ((file: string, ...rest: unknown[]) => {
  refuseRealProgram(file, optionsOf(rest), argsOf(rest));
  return (nodeExecFileSync as (...a: unknown[]) => unknown)(startable(file, optionsOf(rest)), ...rest);
}) as typeof nodeExecFileSync;

// `promisify(execFile)` answers `{ stdout, stderr }`, and a refusal there is a rejection, not a throw.
Object.defineProperty(guardedExecFile, promisify.custom, {
  value: (file: string, ...rest: unknown[]) => {
    try {
      refuseRealProgram(file, optionsOf(rest), argsOf(rest));
    } catch (error) {
      return Promise.reject(error);
    }
    return (promisify(nodeExecFile) as (...a: unknown[]) => Promise<unknown>)(startable(file, optionsOf(rest)), ...rest);
  },
});
