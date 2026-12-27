/**
 * Whether googlong's gate lets this machine's key in, without claiming a job: googlong's own `mini/check-gate.mjs`, from the same installed
 * snapshot the Archive worker runs from, started by the daemon because the gate's address may be in this machine's key store and not in `.env`
 * (card NK1). The script asks Google's sign-in and the gate, writes nothing, and prints one sentence.
 *
 * It is given two names and nothing else of the daemon's. What it prints is repeated only if it is one plain line without either value and without
 * anything that looks like an address; otherwise a fixed sentence says so.
 */
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { REDACTED, redactableValues, scrubString } from "../secrets/redact.ts";

export const GATE_CHECK_TIMEOUT_MS = 45_000;
export const GATE_NAMES = ["ARCHIVE_CREDENTIALS", "ARCHIVE_GATE_URL"] as const;

export interface GateCheckDeps {
  /** The worker's own script (`<snapshot>/functions-corpus/lib/archive/main.js`), or null where this node runs none. */
  worker: () => string | null;
  /** The named values, those that exist; from the daemon's secrets. */
  secrets: (names: readonly string[]) => Promise<Record<string, string>>;
  timeoutMs?: number;
}
export interface GateAnswer {
  ok: boolean;
  says: string;
}

export function makeGateCheck(deps: GateCheckDeps): () => Promise<GateAnswer> {
  let running: Promise<GateAnswer> | null = null;
  const run = async (): Promise<GateAnswer> => {
    const worker = deps.worker();
    if (!worker) return { ok: false, says: "this machine's config runs no Archive worker" };
    const cwd = dirname(dirname(dirname(worker)));
    const script = join(cwd, "mini", "check-gate.mjs");
    if (!existsSync(script)) return { ok: false, says: "the installed archive worker has no gate check" };
    const values = await deps.secrets(GATE_NAMES);
    const env = { PATH: "/usr/bin:/bin", ...Object.fromEntries(GATE_NAMES.flatMap((name) => (values[name] === undefined ? [] : [[name, values[name]]]))) };
    return await new Promise((resolve) => {
      const child = spawn(process.execPath, [script], { cwd, env, stdio: ["ignore", "pipe", "ignore"], timeout: deps.timeoutMs ?? GATE_CHECK_TIMEOUT_MS, killSignal: "SIGKILL" });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        if (out.length < 2000) out += chunk.toString("utf8");
      });
      child.on("error", () => resolve({ ok: false, says: "the gate check could not be started" }));
      child.on("close", (code, signal) => {
        if (signal !== null) return resolve({ ok: false, says: "the gate check did not finish in time" });
        const line = out.trim();
        const plain = /^[^\n\r]{1,200}$/.test(line) && !/:\/\/|@|[A-Za-z0-9_-]{40,}/.test(line) && !scrubString(line, redactableValues(values)).includes(REDACTED);
        resolve(plain ? { ok: code === 0, says: line } : { ok: false, says: "the gate check said something that is not repeated here" });
      });
    });
  };
  // One at a time: a second ask while one runs has the same answer.
  return () => (running ??= run().finally(() => (running = null)));
}
