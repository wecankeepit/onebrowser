/**
 * Secrets, plan section 13.
 *
 * A refresh recipe needs a library card number and a password. Those never
 * appear in `profiles.yaml`, in an event, or in a log line. The config carries a
 * reference — `env:PGCMLS_CARD` — and the value is read from `<repo>/.env` at
 * run time and held in the daemon's own memory for the length of that run.
 *
 * A repo-root `.env` rather than the macOS Keychain is the owner's decision,
 * recorded in section 13: Keychain grants access per binary, so a
 * launchd-started `node` would prompt on first read and again after every
 * Homebrew update, and an unattended refresh cannot click a prompt.
 *
 * Two rules make the file safe enough to be worth it, and both are enforced
 * rather than documented:
 *
 *   - The daemon refuses to start if `.env` exists and is readable by anyone
 *     but its owner, or if git is tracking it.
 *   - The values never enter `process.env`. Chrome is a child process and would
 *     inherit them, and a page can be made to leak an environment in more ways
 *     than are worth enumerating.
 *
 * The daemon is the only thing that reads `.env`. Not the tests, which write
 * their own file in a temporary directory and point the resolver at it; and not
 * whoever is working on this repository, human or otherwise. If you are reading
 * this because you are about to open that file to check something: don't. The
 * owner put a credential there on the understanding that one process reads
 * it, and every other way of finding out what is in it — a log line, a test
 * fixture, a debugging `cat` — is a copy of a secret somewhere it was not meant
 * to go.
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { readFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkoutAt, gitBinary } from "../git-binary.ts";
import { host, type Open } from "../host/index.ts";

const run = promisify(execFile);

/**
 * The repository, which is where `.env` lives, whatever copy of the code runs.
 *
 * From 4 October 2026 the daemon runs from a snapshot of a commit under the data
 * directory (scripts/snapshot.sh), and a snapshot has neither `.env` nor `.git`.
 * The agent says where the repository is (`ONEBROWSER_REPO`), so the daemon
 * reads the same file it always did and both checks below keep their teeth: "is
 * git tracking it" asks the repository's git, and "a credential inside the
 * repository" means the repository, not the snapshot. Unset — tests, scripts, a
 * daemon run by hand — it is where this file is, as before.
 */
export const REPO_ROOT = process.env["ONEBROWSER_REPO"]
  ? resolve(process.env["ONEBROWSER_REPO"])
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const ENV_FILE = join(REPO_ROOT, ".env");

export type SecretRef = string;

export class SecretError extends Error {
  readonly ref: string;

  constructor(ref: string, message: string) {
    super(message);
    this.name = "SecretError";
    this.ref = ref;
  }
}

/** Refusing to start is a different problem from a secret that is missing. */
export class EnvFileUnsafeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvFileUnsafeError";
  }
}

export interface EnvRef {
  kind: "env";
  name: string;
}

export interface FileRef {
  kind: "file";
  path: string;
}

/**
 * A value written in the config on purpose — an account identifier rather than
 * a credential. `secretsSchema` refuses this shape for any key named like a
 * secret, which is where that rule belongs: here there is only a string, and
 * the key name is the thing that knows.
 */
export interface ValueRef {
  kind: "value";
  value: string;
}

export type ParsedRef = EnvRef | FileRef | ValueRef;

/** `env:PGCMLS_CARD`, or `file:/tmp/x` in a test. */
export function parseSecretRef(ref: string): ParsedRef {
  const named = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(ref.trim());
  if (named) return { kind: "env", name: named[1]! };

  // Not trimmed inside the value: a literal is taken as written, minus the
  // surrounding whitespace YAML may have left, the same as an env line.
  const literal = /^\s*value:([\s\S]+?)\s*$/.exec(ref);
  if (literal) return { kind: "value", value: literal[1]! };

  const file = /^file:(.+)$/.exec(ref.trim());
  if (file) return { kind: "file", path: file[1]! };

  throw new SecretError(
    ref,
    `"${ref}" is not a secret reference. Use env:<NAME>, or value:<literal> for something that is not secret.`,
  );
}

export function isFileRef(ref: string): boolean {
  try {
    return parseSecretRef(ref).kind === "file";
  } catch {
    return false;
  }
}

/**
 * `NAME=value` per line. Comments and blanks are skipped, surrounding quotes are
 * dropped, and nothing else is interpreted: a password is not shell syntax.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const at = trimmed.indexOf("=");
    if (at <= 0) continue;
    const name = trimmed.slice(0, at).trim();
    let value = trimmed.slice(at + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) out[name] = value;
  }
  return out;
}

/**
 * Is git tracking this path? A tracked secrets file is a published one. On macOS any failure of git reads as "not tracked", as it
 * always has. Elsewhere (card N3) only git's own "not tracked" answer (exit 1) does: git that cannot be run, or a folder that is not
 * a repository, comes back as `unchecked` with the reason, for the start log to say, never as safe.
 */
async function trackedByGit(path: string, platform: NodeJS.Platform = process.platform): Promise<{ tracked: boolean; unchecked?: string }> {
  // Card NU3: a Mac's download is no checkout, and git there may be the stand-in that opens a dialog. Elsewhere card N3's rule stands.
  if (platform === "darwin" && !checkoutAt(REPO_ROOT)) return { tracked: false };
  try {
    const { stdout } = await run(gitBinary(platform), ["ls-files", "--error-unmatch", path], {
      cwd: REPO_ROOT,
    });
    return { tracked: stdout.trim().length > 0 };
  } catch (error) {
    if (platform === "darwin") return { tracked: false };
    const code = (error as { code?: unknown }).code;
    if (code === 1) return { tracked: false };
    return { tracked: false, unchecked: typeof code === "string" ? `git could not be run (${code})` : `git answered ${String(code)}, which is not "not tracked"` };
  }
}

/**
 * Check the file before the daemon starts. A missing file is fine — the daemon
 * runs, and a refresh that needs a secret fails with a message saying so. A file
 * that anyone can read, or one git is tracking, is not fine.
 */
/**
 * When `.env` was last written, or null if it is not there, M20.
 *
 * A `stat` rather than a read: this is used to notice that the owner has
 * touched the credentials, which is the only exit from the wrong-password case
 * — the attempt fails, the challenge is abandoned by the timer rather than
 * resolved by anyone, they fix the password, and nothing else would ever say
 * so. A timestamp holds no secret, which is why it is not a hash of the file.
 */
export function envFileMtimeMs(path?: string): number | null {
  let file: number | null = null;
  try {
    file = statSync(path ?? ENV_FILE).mtimeMs;
  } catch {
    // Not there: only what was received counts.
  }
  // Card NK1: a key the owner sent from another machine is a change of the credentials like an edit of the file.
  const received = path === undefined ? (heldSecrets?.changedAtMs() ?? null) : null;
  return file === null ? received : received === null ? file : Math.max(file, received);
}

/**
 * Card NK1 (contract proposals/node-keys.md): the names this node was sent by the owner's other machines, kept in its own key store. An `env:`
 * reference is answered from `.env` first and from here second, so no config line changes. Set once by the daemon; nothing else has one.
 */
export interface HeldSecrets {
  has(name: string): boolean;
  /** The value, or for a name that stands for a file, its path here. Throws, with fixed words, when the key store cannot be read. */
  get(name: string): Promise<string | null>;
  /** When the last press was complete here (ms), or null. */
  changedAtMs(): number | null;
}
let heldSecrets: HeldSecrets | null = null;
export function setHeldSecrets(held: HeldSecrets | null): void {
  heldSecrets = held;
}

export async function assertEnvFileSafe(path = ENV_FILE, options: { say?: (message: string) => void; platform?: NodeJS.Platform } = {}): Promise<"missing" | "ok"> {
  let open: Open | null;
  try {
    open = host.openToOthers(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === undefined) throw error; // Not "no such file": it couldn't be told.
    return "missing";
  }

  if (open !== null) {
    throw new EnvFileUnsafeError(
      `${path} is ${open.how}, which lets other accounts read it. Run: ${open.fix}`,
    );
  }
  const git = await trackedByGit(path, options.platform);
  if (git.tracked) {
    throw new EnvFileUnsafeError(
      `${path} is tracked by git, so its contents are in the repository history. Run: git rm --cached ${path}`,
    );
  }
  if (git.unchecked) options.say?.(`${path} was not checked against the repository (${git.unchecked}); whether git tracks it is not known`);
  return "ok";
}

/**
 * A `file:` credential the daemon reads and nobody else does.
 *
 * The googlong service account key lives at
 * ~/.config/onebrowser/googlong-sa.json, and it is a credential in exactly the
 * sense .env is: the daemon opens it, nothing logs it, and if you are reading
 * this because you are about to `cat` it to check something — don't. The same
 * rules apply and for the same reason.
 *
 * Refuses a key that anyone else can read, and refuses one inside the
 * repository, where a stray `git add` would publish it.
 */
export async function assertCredentialFileSafe(ref: string): Promise<"missing" | "ok"> {
  const parsed = parseSecretRef(ref);
  if (parsed.kind !== "file") {
    throw new EnvFileUnsafeError(`${ref} is not a file: reference`);
  }
  const path = resolve(parsed.path);

  if (path.startsWith(REPO_ROOT + sep)) {
    throw new EnvFileUnsafeError(
      `${path} is inside the repository, where a stray commit would publish it. Keep it in ~/.config/onebrowser/.`,
    );
  }

  let open: Open | null;
  try {
    open = host.openToOthers(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === undefined) throw error; // Not "no such file": it couldn't be told.
    return "missing";
  }
  if (open !== null) {
    throw new EnvFileUnsafeError(
      `${path} is ${open.how}, which lets other accounts read it. Run: ${open.fix}`,
    );
  }
  return "ok";
}

export interface ResolverOptions {
  /** `file:` references are for tests; a real run refuses them. */
  allowFile?: boolean;
  /** Overridable so a test does not have to write the repo's own .env. */
  envFile?: string;
  /** Card NK1: what another machine sent. Absent: the daemon's, and none for a resolver pointed at a file of its own. */
  held?: HeldSecrets | null;
}

/**
 * Reads secrets and keeps nothing between runs. The file is read each time,
 * so an edited value takes effect at the next refresh without a restart.
 */
export class SecretResolver {
  #allowFile: boolean;
  #envFile: string;
  #held: () => HeldSecrets | null;

  constructor(options: ResolverOptions = {}) {
    const { held } = options;
    this.#held = held !== undefined ? () => held : options.envFile === undefined ? () => heldSecrets : () => null;
    this.#allowFile = options.allowFile ?? false;
    this.#envFile = options.envFile ?? ENV_FILE;
  }

  get envFile(): string {
    return this.#envFile;
  }

  async #readEnv(): Promise<Record<string, string>> {
    try {
      return parseEnvFile(await readFile(this.#envFile, "utf8"));
    } catch {
      return {};
    }
  }

  /**
   * Which of these `.env` names hold a value — **booleans, never values**.
   *
   * For the owner setting up accounts: which keys a profile references are
   * still missing. Answered here, inside the one module that reads the file,
   * so nothing outside the daemon has to open `.env` to find out. An empty
   * value is not present: `KEY=` is a line waiting to be filled in.
   */
  async presence(names: readonly string[]): Promise<Record<string, boolean>> {
    const env = await this.#readEnv();
    return Object.fromEntries(names.map((name) => [name, (typeof env[name] === "string" && env[name] !== "") || this.#held()?.has(name) === true]));
  }

  /** Card NK1: which of these names `.env` itself answers. What is received for such a name would never be read. */
  async inEnvFile(names: readonly string[]): Promise<Record<string, boolean>> {
    const env = await this.#readEnv();
    return Object.fromEntries(names.map((name) => [name, typeof env[name] === "string" && env[name] !== ""]));
  }

  async resolve(ref: string): Promise<string> {
    const parsed = parseSecretRef(ref);

    /**
     * Written in the config and nowhere else to look. It still goes through
     * this resolver rather than around it, so a recipe reads every value the
     * same way and the run's redaction covers it — an account identifier is not
     * a secret, but it is also not something to print in a log for no reason.
     */
    if (parsed.kind === "value") return parsed.value;

    if (parsed.kind === "file") {
      if (!this.#allowFile) {
        throw new SecretError(ref, "file: secret references are for tests only");
      }
      try {
        return (await readFile(parsed.path, "utf8")).replace(/\n$/, "");
      } catch (error) {
        throw new SecretError(ref, `could not read ${parsed.path}: ${(error as Error).message}`);
      }
    }

    const value = (await this.#readEnv())[parsed.name];
    const held = this.#held();
    if ((value === undefined || value === "") && held?.has(parsed.name)) {
      let received: string | null;
      try {
        received = await held.get(parsed.name);
      } catch (error) {
        throw new SecretError(ref, `${parsed.name} was sent from another machine and could not be read: ${(error as Error).message}`);
      }
      if (received !== null) return received;
      throw new SecretError(ref, `${parsed.name} was sent from another machine, and is no longer in this one's key store: send it again`);
    }
    if (value === undefined) {
      throw new SecretError(
        ref,
        `${parsed.name} is not in ${this.#envFile}. Add a line "${parsed.name}=..." to that file (see .env.example) and make sure it is mode 600.`,
      );
    }
    if (value === "") {
      throw new SecretError(ref, `${parsed.name} in ${this.#envFile} is empty`);
    }
    return value;
  }

  /**
   * Resolve a profile's whole `secrets` map, or fail naming the first missing
   * one. Names in `optional` are allowed to be absent: a recipe that can sign in
   * on the owner's behalf when it has credentials, and ask for a hand when it
   * does not, needs the difference between "not set" and "wrong".
   */
  async resolveAll(
    refs: Readonly<Record<string, string>>,
    optional: ReadonlySet<string> = new Set(),
  ): Promise<Record<string, string>> {
    const resolved: Record<string, string> = {};
    for (const [name, ref] of Object.entries(refs)) {
      try {
        resolved[name] = await this.resolve(ref);
      } catch (error) {
        if (!optional.has(name)) throw error;
      }
    }
    return resolved;
  }
}
