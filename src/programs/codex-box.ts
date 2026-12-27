/**
 * The box an Ask turn of Codex runs in (26 December 2026). Its command line can't take `apply_patch` away, and that tool reads a file before it refuses to change it, so a guessed line
 * of any file the person can read is told apart from a wrong one. So codex is started where the system refuses it every file but its own, the turn's and the one sign-in file. Which
 * of its tools asks to read no longer matters. What is refused is said as what isn't there, so that no path is told to be there either.
 *
 * Codex gets a home of its own beside the turn's folder, holding a link to the person's `auth.json`: nothing else of their Codex home (past chats, history, settings, AGENTS.md) is
 * there to reach. onebrowser opens and copies none of it.
 *
 * A turn in the box renews no sign-in. Codex holds no lock across a renewal: two of it that renew at once spend the same token, and the provider refuses the second (measured on a
 * stand-in, 0.180.0, 26 December 2026; two of the person's own do it too). So the box points the renewal at an address nothing can listen on, and a turn that wanted one says so; it is
 * then made outside the box, by codex itself, one at a time (`renewCodexSignIn`). Should a version renew anyway, the box lets it save: `.auth-XXXXXX` written beside the sign-in file
 * and renamed over it, so that no token is spent and lost. Each version is looked at before it is asked (src/programs/codex-tools.ts).
 *
 * macOS: `sandbox-exec`, starting from no file at all. Linux: `bwrap`, where it is installed. Windows: no way, so Codex isn't asked there.
 */
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { host } from "../host/index.ts";

/** Where a turn in the box is told to renew its sign-in: nothing can listen on port 0. The words come back in its errors, which is how it is known that it wanted to. */
export const NO_RENEWAL = "http://127.0.0.1:0/onebrowser-renews-outside-a-turn";
/** How long the app server is let run without answering. Long, since one stopped between the old token being used and the new one being saved leaves the person signed out. */
const RENEW_MS = 120_000;

export type BoxWay = { kind: "seatbelt"; path: string } | { kind: "bwrap"; path: string };

/** How this computer can box a program, or why it can't. */
export function boxWay(platform: NodeJS.Platform = process.platform, find: (command: string) => string | null = (command) => host.findProgram(command), there: (path: string) => boolean = existsSync): BoxWay | { why: string } {
  if (platform === "darwin") return there("/usr/bin/sandbox-exec") ? { kind: "seatbelt", path: "/usr/bin/sandbox-exec" } : { why: "this computer has no sandbox-exec" };
  if (platform === "linux") {
    const path = find("bwrap");
    return path ? { kind: "bwrap", path } : { why: "bubblewrap (the bwrap command) isn't installed on this computer" };
  }
  return { why: "there is no way to box it on this system" };
}

export interface BoxAt {
  /** The codex that is started. */
  binary: string;
  /** The turn's folder, and the one beside it, which the box's home, temporary folder and Codex home are made in. */
  folder: string;
  room: string;
  /** The person's Codex home (`CODEX_HOME`, or `~/.codex`). */
  codexHome: string;
  /** The person said their own instructions file goes along. */
  instructions?: boolean;
}

export interface Boxed {
  command: string;
  /** Before codex's own arguments; the last of them is the binary. */
  prefix: string[];
  env: { HOME: string; CODEX_HOME: string; TMPDIR: string; CODEX_REFRESH_TOKEN_URL_OVERRIDE: string };
  /** What the program's errors say where it wanted something the box leaves to the caller: a renewed sign-in. */
  unrenewed: string;
}

/** The path as the system sees it: both sandboxes match what a link leads to. A file that isn't there is named in its folder's real place. */
function real(path: string): string {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync(full);
  const parent = dirname(full);
  return parent === full ? full : join(real(parent), basename(full));
}

/**
 * What of the program's own install it may read: where it lies in a `bin` folder of a folder that is plainly codex's (ChatGPT's `codex-cli`, a package manager's `codex/<version>`),
 * all of that; otherwise the file and the one beside it, and no more. A hidden folder such as `~/.codex` is never one, since past chats lie in it.
 */
export function programPaths(binary: string): { folders: string[]; files: string[] } {
  const file = real(binary);
  const bin = dirname(file);
  const root = dirname(bin);
  const codexs = [root, dirname(root)].some((dir) => /(^|-)codex(-|$)/i.test(basename(dir)));
  if (basename(bin) === "bin" && codexs && !basename(root).startsWith(".")) return { folders: [root], files: [] };
  return { folders: [], files: [file, join(bin, "codex-code-mode-host")] };
}

const SYSTEM_FOLDERS = ["/System", "/usr/lib", "/usr/share", "/usr/bin", "/bin", "/dev", "/private/var/db/dyld", "/private/etc/ssl"];
const SYSTEM_FILES = ["/private/etc/hosts", "/private/etc/resolv.conf", "/private/var/run/resolv.conf", "/private/var/select/sh"];
/** Linux: what a program needs to start and to reach a server; each only where it is there. */
const LINUX_SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ssl", "/etc/pki", "/etc/ca-certificates", "/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ld.so.cache", "/run/systemd/resolve"];

const quoted = (path: string): string => JSON.stringify(path);
const literalRegex = (path: string): string => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The seatbelt profile: no file read or written but what is named here, and what is refused answers as a file that isn't there (errno 2), so that a model can't ask which paths are.
 * `/System` holds the other volumes of the computer's disk under `Volumes`, the list of its accounts among them; of those the start needs the system's libraries alone (`Cryptexes`).
 */
export function seatbeltProfile(at: { folders: string[]; files: string[]; write: string[]; writeFiles: string[]; authDir: string }): string {
  const subpaths = (paths: readonly string[]) => paths.map((p) => `(subpath ${quoted(p)})`).join(" ");
  const literals = (paths: readonly string[]) => paths.map((p) => `(literal ${quoted(p)})`).join(" ");
  const read = [...SYSTEM_FOLDERS, ...at.folders, ...at.write];
  const readFiles = ["/", ...SYSTEM_FILES, ...at.files, ...at.writeFiles];
  // To reach a named path the folders above it are looked at (their being there, their kind), and no more than looked at.
  const above = new Set(["/tmp", "/var", "/etc"]);
  for (const path of [...read, ...readFiles, at.authDir]) for (let dir = path; dir !== dirname(dir); dir = dirname(dir)) above.add(dir);
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-read* file-write* (with errno 2))",
    `(allow file-read* ${subpaths(read)} ${literals(readFiles)})`,
    `(allow file-write* ${subpaths(at.write)} ${literals(["/dev/null", "/dev/tty", "/dev/dtracehelper", ...at.writeFiles])})`,
    `(allow file-read* file-write* (regex #"^${literalRegex(at.authDir)}/\\.auth-[A-Za-z0-9]+$"))`,
    `(allow file-read-metadata ${literals([...above])})`,
    `(deny file-read* (with errno 2) (subpath "/System/Volumes"))`,
    `(allow file-read* (subpath "/System/Volumes/Preboot/Cryptexes"))`,
    `(allow file-read-metadata (literal "/System/Volumes") (literal "/System/Volumes/Preboot"))`,
  ].join("\n");
}

/**
 * bubblewrap's arguments. The folder of the sign-in file has to be there whole and writable, since the new file is renamed over the old one; everything else in it, by name, is covered
 * with nothing. That is the limit on Linux: a file newly made at the top of that folder while a turn runs is not covered (folders there are covered whole, past chats among them).
 */
export function bwrapArgs(at: { folders: string[]; files: string[]; write: string[]; authDir: string; authFiles: string[] }): string[] {
  const args = ["--die-with-parent", "--new-session", "--unshare-pid", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"];
  for (const path of [...LINUX_SYSTEM, ...at.folders, ...at.files]) args.push("--ro-bind-try", path, path);
  if (existsSync(at.authDir)) {
    args.push("--bind", at.authDir, at.authDir);
    for (const name of readdirSync(at.authDir)) {
      const path = join(at.authDir, name);
      if (at.authFiles.includes(path)) continue;
      let folder: boolean;
      try {
        folder = statSync(path).isDirectory();
      } catch {
        continue; // a link that leads nowhere reaches nothing
      }
      args.push(...(folder ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]));
    }
  }
  // Last: the turn's own folders may lie inside a folder covered above.
  for (const path of at.write) args.push("--bind", path, path);
  return args;
}

/** What a turn asks to have boxed (`Adapter.box`). */
export interface TurnBox {
  binary: string;
  folder: string;
  room: string;
  env: Readonly<Record<string, string>>;
  instructions: boolean;
}

/** Codex's own box for one turn; null where this computer can't make one. */
export function turnBox(at: TurnBox, way: BoxWay | { why: string } = boxWay()): Boxed | null {
  return "why" in way ? null : boxCodex(way, { binary: at.binary, folder: at.folder, room: at.room, codexHome: codexHomeOf(at.env), instructions: at.instructions });
}

/**
 * Whether this codex is npm's: a script for Node that starts a binary from another package beside it. The box lets neither Node nor that package be read, save where the system's own
 * folders hold them, so what a look says of one that didn't start there is that.
 */
export function fromNpm(binary: string): boolean {
  return /[/\\]node_modules[/\\]/.test(real(binary));
}

/** Make the box's folders and say how codex is started in it. Throws a sentence where it can't be made. */
export function boxCodex(way: BoxWay, at: BoxAt): Boxed {
  const own = { codex: join(at.room, "codex"), home: join(at.room, "home"), tmp: join(at.room, "tmp") };
  for (const dir of [at.folder, ...Object.values(own)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { HOME: real(own.home), CODEX_HOME: real(own.codex), TMPDIR: real(own.tmp), CODEX_REFRESH_TOKEN_URL_OVERRIDE: NO_RENEWAL };
  const auth = real(join(at.codexHome, "auth.json"));
  const authDir = dirname(auth);
  const authFiles = [auth, `${auth}.lock`];
  symlinkSync(auth, join(env.CODEX_HOME, "auth.json"));
  const { folders, files } = programPaths(at.binary);
  const instructions = at.instructions ? ["AGENTS.override.md", "AGENTS.md"].find((name) => existsSync(join(at.codexHome, name))) : undefined;
  if (instructions) {
    const file = real(join(at.codexHome, instructions));
    symlinkSync(file, join(env.CODEX_HOME, instructions));
    files.push(file);
  }
  const write = [real(at.folder), env.HOME, env.CODEX_HOME, env.TMPDIR];
  const all = [...folders, ...files, ...write, authDir];
  if (all.some((path) => /["\\\n]/.test(path) || path === sep)) throw new Error("a folder it needs has a name the box can't be told of");
  const binary = real(at.binary);
  if (way.kind === "seatbelt") return { command: way.path, prefix: ["-p", seatbeltProfile({ folders, files, write, writeFiles: authFiles, authDir }), binary], env, unrenewed: NO_RENEWAL };
  return { command: way.path, prefix: [...bwrapArgs({ folders, files, write, authDir, authFiles }), "--", binary], env, unrenewed: NO_RENEWAL };
}

/** The person's Codex home, from what a turn's environment says. */
export const codexHomeOf = (env: Readonly<Record<string, string | undefined>>): string => env["CODEX_HOME"] || join(env["HOME"] || env["USERPROFILE"] || "", ".codex");

/**
 * Asks codex about the person's sign-in, with no model asked: its app server's `account/read`. As it stands (`force` off) codex renews a sign-in that has run out or is about to and
 * leaves any other alone; with `force` it renews whatever it has. Outside any box, with the person's own Codex home, as any command of theirs would; onebrowser reads nothing of
 * the sign-in, and of the answer only that one came. True where the call was answered, whichever way: it renews first and may then fail at something else (against a stand-in it
 * answered `workspace routing discovery failed` with the new sign-in saved), so whether it renewed is only shown by the turn that follows. It answers once a new token is saved.
 */
export function renewCodexSignIn(binary: string, env: Readonly<Record<string, string>>, options: { force?: boolean; cwd?: string; args?: readonly string[]; timeoutMs?: number } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(binary, ["app-server", ...(options.args ?? [])], { env: { ...env }, ...(options.cwd ? { cwd: options.cwd } : {}), ...host.ownTree, stdio: ["pipe", "pipe", "ignore"] });
    let rest = "";
    let over = false;
    const end = (answered: boolean) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      host.endTree(child.pid, "SIGKILL");
      resolve(answered);
    };
    const timer = setTimeout(() => end(false), options.timeoutMs ?? RENEW_MS);
    child.once("error", () => end(false));
    // `close`, not `exit`: an answer still in the pipe is read first.
    child.once("close", () => end(false));
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (chunk: Buffer) => {
      const lines = (rest + chunk.toString("utf8")).split("\n");
      rest = lines.pop()!.slice(-100_000);
      for (const line of lines) {
        let said: { id?: unknown };
        try {
          said = JSON.parse(line) as { id?: unknown };
        } catch {
          continue;
        }
        if (said.id === 2) end(true);
      }
    });
    const messages = [{ id: 1, method: "initialize", params: { clientInfo: { name: "onebrowser", title: "onebrowser", version: "1" } } }, { method: "initialized" }, { id: 2, method: "account/read", params: { refreshToken: options.force === true } }];
    child.stdin.write(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
  });
}
