/**
 * Hermes's gateway, and the daemon's turns around it (card H1, 15 December 2026). READ FROM HERMES'S OWN SOURCE (v0.23.5, read-only,
 * its install under /Volumes/APFS1TB/mini/download_hermes/hermes-agent), no program run:
 *
 * - Every `hermes chat` turn (`-q`, stream-json, the TUI) executes in a gateway: `cmd_chat` sends stream-json to
 *   `launch_gateway_chat`, and `_chat_runs_at_gateway` says "every `hermes` / `hermes chat` turn ... executes in the gateway". No flag or
 *   environment variable runs a turn without one; the turn is a client of it.
 * - The client asks `ensure_gateway_runtime(home, idle_exit=True)`. A gateway already READY for the home is reused (the turn attaches
 *   to it). None there: the client spawns `python -m hermes_cli.main --profile default gateway run --quiet --idle-exit`, and on macOS
 *   as a one-off launchd job through `/usr/bin/osascript` (`gateway_launchd_runtime`: so it keeps Local Network access after its client
 *   quits). That is why its parent is launchd (ppid 1) and why it is not in the turn's process group.
 * - `--idle-exit` is armed but waits `gateway.unmanaged_idle_exit_seconds`, default 600, of nothing: no attached client, no adapter,
 *   no cron or kanban work, no running agent (`gateway/run_idle_exit.py`). So a gateway lingers up to 10 minutes after its turn, which is
 *   the 9 min 12 s seen: the exit was not broken, the window is ten minutes.
 * - There is ONE gateway per host per OS user (`gateway/host_rendezvous.py`, record `~/.local/state/hermes/gateway-locks/host-gateway.json`
 *   with `home` and `pid`). A second `gateway run` from another home is refused: "A gateway already owns this host" (`run_bootstrap`),
 *   exit 75. A leftover gateway of ANOTHER home (a symlinked path of the same folder counts as another) therefore fails the next turn.
 *
 * So the daemon, which cannot turn the gateway off, keeps it from outliving the turns that need it and from failing the next one:
 * before a turn, with no hermes turn of the daemon running, a gateway of the daemon's own home is a stray and is stopped; after the last
 * running turn ends, the one it started is stopped; a turn that still meets "already owns this host" stops our own stray once and runs
 * again, and where the owner is another home's it says so by name. A gateway is signalled only when its record's home is the daemon's own
 * (resolved, so a symlink is the same folder) and its process is, by `ps` arguments (never its environment), a hermes gateway run.
 */
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { runWithin } from "../run-within.ts";

/** The host-wide record's folder: `$HERMES_GATEWAY_LOCK_DIR`, else `$XDG_STATE_HOME/hermes/gateway-locks`, else `~/.local/state/hermes/gateway-locks`. */
export function gatewayLockDir(env: Readonly<Record<string, string | undefined>>, home: string): string {
  if (env["HERMES_GATEWAY_LOCK_DIR"]) return env["HERMES_GATEWAY_LOCK_DIR"];
  return join(env["XDG_STATE_HOME"] || join(home, ".local", "state"), "hermes", "gateway-locks");
}

/** A gateway as a record names it: the process and the home it was started for. */
export interface GatewayRecord {
  pid: number;
  home: string;
}

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const recordOf = (value: Record<string, unknown> | null): GatewayRecord | null => {
  const pid = value?.["pid"];
  const home = value?.["home"] ?? value?.["hermes_home"];
  return typeof pid === "number" && Number.isInteger(pid) && pid > 1 && typeof home === "string" && home ? { pid, home } : null;
};

/** The records that could name a gateway for this host: the host-wide one, and the daemon's own home's lock. Never a credential file. */
export function gatewayRecords(lockDir: string, ownHome: string): GatewayRecord[] {
  const out: GatewayRecord[] = [];
  for (const record of [recordOf(readJson(join(lockDir, "host-gateway.json"))), recordOf(readJson(join(ownHome, "gateway.lock")))]) {
    if (record && !out.some((r) => r.pid === record.pid)) out.push(record);
  }
  return out;
}

/** The same folder, whichever path names it (a symlinked home is the home). */
export function sameHome(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  return real(a) === real(b);
}

/** Whether a process's arguments are a hermes gateway run, by the arguments alone (`ps -o command=`), never its environment. */
export const isGatewayCommand = (command: string): boolean => /hermes_cli[./]main/.test(command) && /\bgateway\s+run\b/.test(command);

export interface GatewayOps {
  alive(pid: number): boolean;
  /** The process's arguments, or null where it is gone. */
  command(pid: number): Promise<string | null>;
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  sleep(ms: number): Promise<void>;
}

/** Without an answer in time it is as if the process were gone: nothing is signalled, and the turn goes on. */
export const commandOf = (pid: number, ps = "/bin/ps", limitMs = 3_000): Promise<string | null> =>
  runWithin(ps, ["-p", String(pid), "-o", "command="], { timeout: limitMs }).then(({ stdout }) => stdout.trim() || null, () => null);

export const realGatewayOps: GatewayOps = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  command: (pid) => commandOf(pid),
  signal: (pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** What `settleGateway` found and did. */
export type GatewaySettled =
  | { state: "none" }
  | { state: "stopped"; pid: number }
  /** A gateway of the daemon's own home would not end in time; left as it is. */
  | { state: "stuck"; pid: number }
  /** A live hermes gateway of another home owns the host: not the daemon's to stop. */
  | { state: "foreign"; pid: number; home: string };

/** How long a stopped gateway is given to end before it is called stuck. */
export const GATEWAY_STOP_MS = 15_000;

/**
 * The gateway on this host, if one is live: stopped (SIGTERM, its own graceful end, waited for) where it is the daemon's own home's, named
 * where it is another home's, nothing where there is none or the pid is not a hermes gateway run (a recycled pid is never touched).
 */
export async function settleGateway(options: { lockDir: string; ownHome: string; ops?: GatewayOps; stopMs?: number; matches?: (command: string) => boolean }): Promise<GatewaySettled> {
  const ops = options.ops ?? realGatewayOps;
  for (const record of gatewayRecords(options.lockDir, options.ownHome)) {
    if (!ops.alive(record.pid)) continue;
    const command = await ops.command(record.pid);
    if (!command || !(options.matches ?? isGatewayCommand)(command)) continue;
    if (!sameHome(record.home, options.ownHome)) return { state: "foreign", pid: record.pid, home: record.home };
    ops.signal(record.pid, "SIGTERM");
    const until = Date.now() + (options.stopMs ?? GATEWAY_STOP_MS);
    while (ops.alive(record.pid) && Date.now() < until) await ops.sleep(200);
    return ops.alive(record.pid) ? { state: "stuck", pid: record.pid } : { state: "stopped", pid: record.pid };
  }
  return { state: "none" };
}

/** What a turn says when its gateway could not start because one already owns the host (`run_bootstrap`, `host_attach`). */
export const OWNS_HOST = /gateway already owns this host|another gateway already owns this host/i;
