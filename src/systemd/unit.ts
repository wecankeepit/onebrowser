/**
 * Rendering the systemd user unit, card N3 (Linux program-only nodes); the twin of src/launchd/plist.ts.
 *
 * Checked in with placeholders and rendered at install time, because where the repository lives and where node is cannot be known in
 * advance. A value is refused, by name, if it holds a character a unit cannot carry safely (a quote, a backslash, `%` or `$`, which
 * systemd expands, or a control character): a unit that parsed differently from what was meant would fail silently.
 *
 * `Environment="NAME=value"` is the one spelling: scripts/safe-restart.sh reads ONEBROWSER_DATA_DIR back out of it with sed, and
 * test/linux-scripts-n3.test.ts renders a unit and restarts through that script, so the writer and the reader are tried together.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "../paths.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "..", "..");
export const UNIT_TEMPLATE_PATH = join(REPO_ROOT, "systemd", "onebrowser.service");
export const UNIT_NAME = "onebrowser.service";

export interface UnitVars {
  /** Absolute path to the node binary, from `command -v node` at install time. */
  node: string;
  repo?: string;
  /** A snapshot of a commit (`run/current`, the default) or, for a rollback, the repository's working tree. */
  runFrom?: "snapshot" | "repo";
  /** Card NU3: a download's program folder, run as it is; `repo` is then only where `.env` is looked for. */
  appDir?: string;
  home?: string;
  path?: string;
  /** Written always, so the unit says where the data and the snapshots are; default this process's own. */
  dataDir?: string;
  cacheDir?: string;
  logDir?: string;
  /** Card NU3: a download keeps the store's daily copy in its own data folder; the program's default is one machine's second drive. */
  backupDir?: string;
  /** Card L3b: the whole daemon (role absent): its description, and the user manager's display handed to Chrome. Default false: a program-only unit. */
  full?: boolean;
  /** Card NU3: the file in the runtime directory that carries the display's names. A download has its own, so that it shares none with a source installation. */
  displayFile?: string;
}

/**
 * Card L3b. A whole-daemon node starts a Chrome per profile, and a headed Chrome needs the display the logged-in session has, which a service started by
 * the user manager is not given by name. Each time the service starts, the manager's own environment is read (`systemctl --user show-environment`: a
 * graphical session pushes WAYLAND_DISPLAY, DISPLAY and XAUTHORITY into it at login) into a file in the runtime directory, and the file is the
 * service's environment. Nothing there, an empty file: the daemon sees no display and starts Chrome headless (src/chrome/display.ts). `%t` is the
 * runtime directory, systemd's. A display that arrives after the service started is picked up by the next restart.
 *
 * Card DH1: with lingering the service starts at a boot about two seconds before the desktop names its display, so a second line waits for it, at most
 * 60 s, and writes the same file (`scripts/wait-display.sh`, from the same snapshot as the daemon). The first line stays: a snapshot from before the
 * card has no such script, and `-` lets the start go on, headed where the display is there already, as before. TimeoutStartSec leaves the wait its room.
 */
const displayLines = (runFrom: string, file: string): string => `
EnvironmentFile=-%t/${file}
ExecStartPre=/bin/sh -c 'systemctl --user show-environment | grep -E "^(WAYLAND_DISPLAY|DISPLAY|XAUTHORITY)=" > "%t/${file}" || : > "%t/${file}"'
ExecStartPre=-/bin/sh "${runFrom}/scripts/wait-display.sh" "%t/${file}" 60
TimeoutStartSec=120`;

export class UnitRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnitRenderError";
  }
}

/** The PATH a unit's daemon gets: node's own folder, the account's ~/.local/bin (where programs are often installed), then the system's. */
export function defaultUnitPath(node: string, home: string): string {
  return [...new Set([dirname(node), join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin"])].join(":");
}

const UNSAFE = /["\\%$\u0000-\u001f\u007f]/;

function check(name: string, value: string, absolute: boolean): void {
  if (!value) throw new UnitRenderError(`no value for ${name}`);
  if (value.includes("{{")) throw new UnitRenderError(`${name} holds a placeholder: ${value}`);
  if (UNSAFE.test(value)) throw new UnitRenderError(`${name} holds a character a systemd unit cannot carry safely (a quote, backslash, % or $, or a control character): ${JSON.stringify(value)}`);
  if (absolute && !value.startsWith("/")) throw new UnitRenderError(`${name} must be an absolute path: ${value}`);
}

export function renderUnit(vars: UnitVars, template = readFileSync(UNIT_TEMPLATE_PATH, "utf8")): string {
  const home = vars.home ?? homedir();
  const repo = vars.repo ?? REPO_ROOT;
  const dataDir = vars.dataDir ?? DATA_DIR;
  const runFrom = vars.appDir ?? (vars.runFrom === "repo" ? repo : join(dataDir, "run", "current"));
  const values: Record<string, string> = { NODE: vars.node, RUN_FROM: runFrom, HOME: home, REPO: repo, PATH: vars.path ?? defaultUnitPath(vars.node, home) };
  const displayFile = vars.displayFile ?? "onebrowser-display.env";
  if (!/^[A-Za-z0-9._-]+$/.test(displayFile)) throw new UnitRenderError(`displayFile must be a plain file name: ${JSON.stringify(displayFile)}`);
  check("node", vars.node, true);
  check("repo", repo, true);
  check("home", home, true);
  if (vars.appDir !== undefined) check("appDir", vars.appDir, true);
  check("dataDir", dataDir, true);
  check("path", values["PATH"]!, false);
  if (vars.cacheDir !== undefined) check("cacheDir", vars.cacheDir, true);
  if (vars.logDir !== undefined) check("logDir", vars.logDir, true);
  if (vars.backupDir !== undefined) check("backupDir", vars.backupDir, true);

  const moved: [string, string | undefined][] = [["ONEBROWSER_DATA_DIR", dataDir], ["ONEBROWSER_CACHE_DIR", vars.cacheDir], ["ONEBROWSER_LOG_DIR", vars.logDir], ["ONEBROWSER_BACKUP_DIR", vars.backupDir]];
  const optional: Record<string, string> = {
    MOVED_DIRS: moved.map(([key, value]) => (value ? `\nEnvironment="${key}=${value}"` : "")).join(""),
    // The data directory's volume must be mounted before the daemon starts, or it writes a fresh empty one on the root disk.
    MOUNTS: `\nRequiresMountsFor=${dataDir}`,
    DESCRIPTION: vars.full ? "onebrowser daemon (whole daemon)" : "onebrowser daemon (program-only node)",
    DISPLAY_LINES: vars.full ? displayLines(runFrom, displayFile) : "",
  };
  const rendered = template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const value = key in optional ? optional[key] : values[key];
    if (value === undefined) throw new UnitRenderError(`the template asks for {{${key}}}`);
    return value;
  });
  const leftover = /\{\{(\w+)\}\}/.exec(rendered);
  if (leftover) throw new UnitRenderError(`{{${leftover[1]}}} was left unrendered`);
  return rendered;
}
