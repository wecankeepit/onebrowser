/**
 * The Linux key store (card L2): the Secret Service (GNOME Keyring, KWallet and others) behind `KeyStore`, through `secret-tool` from libsecret,
 * the twin of `keychain.ts`. One item per account: attributes `service` (`onebrowser.payg`) and `account` (the account's id) only, label
 * `onebrowser pay-per-use key (<account>)`.
 *
 * **A value never touches a command line or the environment.** `store` reads the value from stdin; `lookup` prints it on stdout, which is
 * returned to the caller and never logged; argv carries only the label and the two attribute names and values. The tool runs with an allow-listed
 * environment (PATH, HOME, the session bus and display names it needs to reach the Secret Service), not the daemon's own, where keys may be.
 * The tool's own stderr is read only to name a failure and is never repeated.
 *
 * **A prompt is never answered, and never blocks.** A locked collection makes the Secret Service ask for the owner's password; the call is ended
 * at the timeout and says `locked`. `secret-tool` not installed, or no Secret Service on the bus, is `unavailable`.
 *
 * `secret-tool` is found on PATH, not by a literal path.
 */
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { ACCOUNT_ID, checkKeyValue, KeyStoreError, PAYG_SERVICE, type KeyStore } from "./key-store.ts";

export const SECRET_TOOL = "secret-tool";
/** A prompt waits for a person; the daemon does not. */
export const SECRET_SERVICE_TIMEOUT_MS = 15_000;
/** The only names of the daemon's own environment the tool is given: where to find programs and the session's bus and display. */
export const SECRET_TOOL_ENV_NAMES = ["PATH", "HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "LANG"] as const;

export interface SecretToolRun {
  /** Arguments after the program name: the verb, a label and attribute names and values. Never a value. */
  args: string[];
  /** The value to store, for `store` alone. */
  stdin?: string;
}
export interface SecretToolResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The program could not be started (not installed, or not on PATH). */
  spawnFailed: boolean;
}
export type RunSecretTool = (run: SecretToolRun, timeoutMs: number) => Promise<SecretToolResult>;

/** The real run: `secret-tool` from `path` (default the daemon's PATH), stdin a pipe, ended at the timeout. */
export function secretToolRunner(options: { path?: string; env?: NodeJS.ProcessEnv } = {}): RunSecretTool {
  return (run, timeoutMs) =>
    new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      const source = options.env ?? process.env;
      const env: NodeJS.ProcessEnv = {};
      for (const name of SECRET_TOOL_ENV_NAMES) if (source[name] !== undefined) env[name] = source[name];
      if (options.path !== undefined) env["PATH"] = options.path;
      const done = (result: SecretToolResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const child = spawn(SECRET_TOOL, run.args, { stdio: ["pipe", "pipe", "pipe"], env });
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
      child.stdin.end(run.stdin ?? "");
    });
}

/** What the tool says (read, never repeated) when there is no Secret Service on the bus to talk to. */
const NO_PROVIDER = ["dbus", "d-bus", "org.freedesktop.secrets", "could not connect", "cannot connect", "autolaunch", "serviceunknown", "not activatable", "no such file or directory"];

export class SecretServiceStore implements KeyStore {
  readonly #run: RunSecretTool;
  readonly #service: string;
  readonly #timeoutMs: number;
  readonly #label: string;

  constructor(options: { run?: RunSecretTool; service?: string; timeoutMs?: number; path?: string; label?: string } = {}) {
    // Card NK1: what the keyring's own window calls an item; the pay-per-use keys' unless another service says otherwise.
    this.#label = options.label ?? "onebrowser pay-per-use key";
    this.#run = options.run ?? secretToolRunner(options.path !== undefined ? { path: options.path } : {});
    this.#service = options.service ?? PAYG_SERVICE;
    this.#timeoutMs = options.timeoutMs ?? SECRET_SERVICE_TIMEOUT_MS;
  }

  async put(accountId: string, value: string): Promise<void> {
    this.#id(accountId);
    checkKeyValue(value);
    // `store` replaces an item with the same attributes. The value is the whole of stdin, with no newline of ours.
    const result = await this.#run({ args: ["store", `--label=${this.#label} (${accountId})`, "service", this.#service, "account", accountId], stdin: value }, this.#timeoutMs);
    this.#fail(result, "storing");
  }

  async get(accountId: string): Promise<string | null> {
    this.#id(accountId);
    const result = await this.#run({ args: ["lookup", "service", this.#service, "account", accountId] }, this.#timeoutMs);
    // Nothing found: exit 1 with nothing on either stream. Exit 1 with words on stderr is a failure, named below.
    if (!result.timedOut && !result.spawnFailed && result.code === 1 && result.stdout === "" && result.stderr.trim() === "") return null;
    this.#fail(result, "reading");
    if (result.stdout === "") return null;
    // The value, and a newline only if the tool added one (a key has none).
    return result.stdout.replace(/\r?\n$/, "");
  }

  async delete(accountId: string): Promise<boolean> {
    // `clear` does not say whether anything was there, so it is looked for first (the value is dropped at once, not kept).
    if ((await this.get(accountId)) === null) return false;
    const result = await this.#run({ args: ["clear", "service", this.#service, "account", accountId] }, this.#timeoutMs);
    this.#fail(result, "removing");
    return true;
  }

  #id(accountId: string): void {
    if (!ACCOUNT_ID.test(accountId)) throw new KeyStoreError("failed", "the account id is not one the key store entry accepts");
  }

  /** Name a failure from the exit status and a few known phrases; none of the tool's words are repeated. */
  #fail(result: SecretToolResult, doing: string): void {
    if (result.spawnFailed) throw new KeyStoreError("unavailable", `secret-tool is not installed or could not be run (${doing}); install libsecret's secret-tool`);
    if (result.timedOut) {
      throw new KeyStoreError("locked", `the Secret Service did not answer in time (${doing}): its collection is locked or waiting for a password prompt, and the daemon does not answer prompts, so the call was ended; unlock it in the desktop session`);
    }
    if (result.code === 0) return;
    const said = result.stderr.toLowerCase();
    if (said.includes("locked")) throw new KeyStoreError("locked", `the Secret Service's collection is locked (${doing}); unlock it in the desktop session and try again`);
    if (NO_PROVIDER.some((phrase) => said.includes(phrase))) {
      throw new KeyStoreError("unavailable", `no Secret Service answered (${doing}): no keyring provider on the session bus, or no session bus here`);
    }
    throw new KeyStoreError("failed", `the Secret Service refused (${doing}; exit ${result.code ?? "none"})`);
  }
}
