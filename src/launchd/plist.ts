/**
 * Rendering the LaunchAgent, plan section 14 milestone M6.
 *
 * The template is checked in with placeholders and rendered at install time,
 * because two of its values cannot be known in advance: where the repository
 * lives, and where node is. launchd starts a job with a minimal PATH, so a
 * Homebrew node has to be named absolutely or the agent simply fails to start
 * and says very little about why.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { DATA_DIR, launchdLabel, LOG_DIR } from "../paths.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The repository root, from this file's own location. */
export const REPO_ROOT = resolve(HERE, "..", "..");

export const TEMPLATE_PATH = join(REPO_ROOT, "launchd", "onebrowser.plist");

/** Where the rendered agent belongs. Nothing here writes to it. */
export function agentPath(home: string = homedir()): string {
  return join(home, "Library", "LaunchAgents", `${launchdLabel(home)}.plist`);
}

/** Where snapshots live; `current` in it is what the agent runs. See scripts/snapshot.sh. */
export const RUN_DIR = join(DATA_DIR, "run");

export interface PlistVars {
  /** Absolute path to the node binary, from `command -v node` at install time. */
  node: string;
  repo?: string;
  /**
   * What the agent runs, 4 October 2026: a snapshot of a commit (`run/current`,
   * the default) or, rendered for a rollback, the repository's working tree as
   * it did before. A restart once loaded another session's uncommitted edits
   * and applied their migration to the live store; a snapshot cannot do that.
   */
  runFrom?: "snapshot" | "repo";
  runDir?: string;
  home?: string;
  logDir?: string;
  label?: string;
  path?: string;
  /**
   * The data and cache directories moved off the default (30 October 2026, to /Volumes/APFS1TB): rendered as
   * ONEBROWSER_DATA_DIR and ONEBROWSER_CACHE_DIR in EnvironmentVariables, and the snapshot under the data one.
   */
  dataDir?: string;
  cacheDir?: string;
  /**
   * The mount guard: ProgramArguments starts `script volume` so the daemon waits for the volume (~/bin/wait-for-volume.sh
   * waits up to ten minutes, then execs the rest). Required when either directory is under /Volumes.
   */
  waitForVolume?: { script: string; volume: string };
}

/** One <string> for the ProgramArguments array, followed by the array's indent. */
const argument = (value: string) => `<string>${value}</string>\n      `;
/** One key and value in EnvironmentVariables, preceded by the dict's indent. */
const envEntry = (key: string, value: string) => `\n      <key>${key}</key>\n      <string>${value}</string>`;

/** A PATH a launchd job can actually use, with Homebrew on it. */
export const DEFAULT_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

export class PlistRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlistRenderError";
  }
}

export function renderPlist(vars: PlistVars, template = readFileSync(TEMPLATE_PATH, "utf8")): string {
  const home = vars.home ?? homedir();
  const values: Record<string, string> = {
    LABEL: vars.label ?? launchdLabel(home),
    NODE: vars.node,
    REPO: vars.repo ?? REPO_ROOT,
    RUN_FROM: vars.runFrom === "repo" ? (vars.repo ?? REPO_ROOT) : join(vars.runDir ?? (vars.dataDir ? join(vars.dataDir, "run") : RUN_DIR), "current"),
    HOME: home,
    LOG_DIR: vars.logDir ?? LOG_DIR,
    PATH: vars.path ?? DEFAULT_PATH,
  };

  // The optional parts, each a path checked the same way before it becomes markup.
  const moved: [string, string | undefined][] = [
    ["ONEBROWSER_DATA_DIR", vars.dataDir],
    ["ONEBROWSER_CACHE_DIR", vars.cacheDir],
  ];
  const guard = vars.waitForVolume;
  for (const [key, value] of [...moved, ["wait-for-volume script", guard?.script], ["wait-for-volume volume", guard?.volume]] as const) {
    if (value === undefined) continue;
    if (!value.startsWith("/") || /[<>&]/.test(value)) throw new PlistRenderError(`${key} must be an absolute path without XML markup: ${value}`);
  }
  for (const [key, value] of moved) {
    // A daemon started before its volume mounts would write a fresh, empty data directory under /Volumes on the
    // internal disk, and the volume would then mount beside it: never without the guard.
    if (value?.startsWith("/Volumes/") && !guard) throw new PlistRenderError(`${key} is on a volume (${value}) and no wait-for-volume guard was given`);
  }
  const optional = {
    WAIT_FOR_VOLUME: guard ? argument(guard.script) + argument(guard.volume) : "",
    MOVED_DIRS: moved.map(([key, value]) => (value ? envEntry(key, value) : "")).join(""),
  };

  for (const [key, value] of Object.entries(values)) {
    if (!value || value.includes("{{")) {
      throw new PlistRenderError(`no value for {{${key}}}`);
    }
    // A path with an & or a < in it would produce a plist that does not parse,
    // and the failure would show up as a silent agent rather than an error.
    if (/[<>&]/.test(value)) {
      throw new PlistRenderError(`{{${key}}} contains XML markup: ${value}`);
    }
  }

  const rendered = template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    const value = key in optional ? optional[key as keyof typeof optional] : values[key];
    if (value === undefined) throw new PlistRenderError(`the template asks for {{${key}}}`);
    return value;
  });

  const leftover = /\{\{(\w+)\}\}/.exec(rendered);
  if (leftover) throw new PlistRenderError(`{{${leftover[1]}}} was left unrendered`);
  return rendered;
}
