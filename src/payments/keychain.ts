/**
 * The macOS Keychain behind `KeyStore` (payments card P1): one generic-password item per account, service
 * `onebrowser.payg`, account name = the account's id.
 *
 * **A value never touches a command line.** Writing runs `/usr/bin/security -i` and the command goes to its stdin
 * (`add-generic-password -U -s … -a … -w "…"`), so no `ps` shows it. Reading runs `find-generic-password … -w`, whose
 * argv carries only the service and account names; the value comes back on stdout and is returned to the caller, never
 * logged. The tool's own stderr is read only to name a failure and is never repeated: a refusal is `locked`, `prompt`,
 * `denied`, `unavailable` or `failed` with the exit code.
 *
 * **A Keychain prompt is never answered.** The calls carry a timeout; a prompt that nobody answers ends as `prompt`
 * (the process is killed), which the caller reports.
 */
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { ACCOUNT_ID, checkKeyValue, KeyStoreError, PAYG_SERVICE, type KeyStore } from "./key-store.ts";

export const SECURITY = "/usr/bin/security";
/** A prompt waits for a person; the daemon does not. */
export const KEYCHAIN_TIMEOUT_MS = 15_000;

export interface SecurityRun {
  /** Arguments after the program name (names only; never a value). */
  args: string[];
  /** What goes to the program's stdin, if anything (the `-i` command, which carries a value). */
  stdin?: string;
}
export interface SecurityResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The program could not be started. */
  spawnFailed: boolean;
}
export type RunSecurity = (run: SecurityRun, timeoutMs: number) => Promise<SecurityResult>;

/** The real run: the program, stdin a pipe, ended at the timeout. */
export const runSecurity: RunSecurity = (run, timeoutMs) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const done = (result: SecurityResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(SECURITY, run.args, { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", HOME: process.env["HOME"] ?? "" } });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", () => done({ code: null, stdout: "", stderr: "", timedOut: false, spawnFailed: true }));
    child.on("close", (code) => done({ code, stdout, stderr, timedOut, spawnFailed: false }));
    // A closed stdin (the tool exited before reading) is not an error of ours.
    child.stdin.on("error", () => undefined);
    if (run.stdin !== undefined) child.stdin.end(run.stdin);
    else child.stdin.end();
  });

/** Exit 44 is `security`'s "the specified item could not be found in the keychain". */
const NOT_FOUND = 44;

export class KeychainStore implements KeyStore {
  readonly #run: RunSecurity;
  readonly #service: string;
  readonly #timeoutMs: number;

  constructor(options: { run?: RunSecurity; service?: string; timeoutMs?: number } = {}) {
    this.#run = options.run ?? runSecurity;
    this.#service = options.service ?? PAYG_SERVICE;
    this.#timeoutMs = options.timeoutMs ?? KEYCHAIN_TIMEOUT_MS;
  }

  async put(accountId: string, value: string): Promise<void> {
    this.#id(accountId);
    checkKeyValue(value);
    // The value is in double quotes; checkKeyValue refused every character that the parser would read inside them.
    const command = `add-generic-password -U -s ${this.#service} -a ${accountId} -w "${value}"\n`;
    const result = await this.#run({ args: ["-i"], stdin: command }, this.#timeoutMs);
    this.#fail(result, "storing");
    // The interactive tool's status is its last command's; a command that failed still says so on stderr.
    if (result.stderr.trim() !== "") throw new KeyStoreError("failed", "the Keychain refused (storing; it answered with an error)");
  }

  async get(accountId: string): Promise<string | null> {
    this.#id(accountId);
    const result = await this.#run({ args: ["find-generic-password", "-s", this.#service, "-a", accountId, "-w"] }, this.#timeoutMs);
    if (result.code === NOT_FOUND && !result.timedOut) return null;
    this.#fail(result, "reading");
    // One line: the value and the newline `security` adds.
    return result.stdout.replace(/\r?\n$/, "");
  }

  async delete(accountId: string): Promise<boolean> {
    this.#id(accountId);
    const result = await this.#run({ args: ["delete-generic-password", "-s", this.#service, "-a", accountId] }, this.#timeoutMs);
    if (result.code === NOT_FOUND && !result.timedOut) return false;
    this.#fail(result, "removing");
    return true;
  }

  #id(accountId: string): void {
    if (!ACCOUNT_ID.test(accountId)) throw new KeyStoreError("failed", "the account id is not one the Keychain entry accepts");
  }

  /** Name a failure from the exit status and a few known phrases; none of the tool's words are repeated. */
  #fail(result: SecurityResult, doing: string): void {
    if (result.spawnFailed) throw new KeyStoreError("unavailable", `the Keychain tool could not be run (${doing})`);
    if (result.timedOut) throw new KeyStoreError("prompt", `the Keychain waited for an answer to a prompt (${doing}); the daemon does not answer prompts, so the call was ended`);
    if (result.code === 0) return;
    const said = result.stderr.toLowerCase();
    if (said.includes("user interaction is not allowed") || said.includes("could not be unlocked") || said.includes("locked")) {
      throw new KeyStoreError("locked", `the Keychain is locked or cannot ask here (${doing}); unlock it on the Mac and try again`);
    }
    if (said.includes("user canceled") || said.includes("authorization") || said.includes("not allowed") || said.includes("denied")) {
      throw new KeyStoreError("denied", `the Keychain refused this program the item (${doing})`);
    }
    throw new KeyStoreError("failed", `the Keychain refused (${doing}; exit ${result.code ?? "none"})`);
  }
}
