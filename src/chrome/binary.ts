/** Locating Chrome, kept separate so a test can check the message without one installed. */
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CHROME_BINARY } from "./flags.ts";
import { NOT_ON_WINDOWS } from "../host/not-yet.ts";

/**
 * Card L1: what Linux looks for, in this order, by name on PATH (no `/usr/bin` written down: a distribution puts them where it puts them).
 * The Mac's one literal path stays `CHROME_BINARY`.
 */
export const LINUX_CHROME_NAMES = ["google-chrome-stable", "google-chrome", "chromium"] as const;

export class ChromeMissingError extends Error {
  /**
   * `path` is the file looked at when one was named (the Mac's path, or the config's `chrome_binary`; macOS says what it always said), or null when Linux looked down PATH
   * for the names above and found none.
   */
  constructor(path: string | null, platform: NodeJS.Platform = process.platform, configured = false) {
    super(
      platform === "win32"
        ? NOT_ON_WINDOWS.chrome
        : path === null
        ? `Chrome was not found: none of ${LINUX_CHROME_NAMES.join(", ")} is an executable file on PATH. Install one of them, or set chrome_binary in the config to the browser's full path.`
        : platform === "darwin"
          ? `Google Chrome is not executable at ${path}. onebrowser drives the owner's own Chrome; install it at the standard Applications path.`
          : `Chrome is not executable at ${path}${configured ? " (the config's chrome_binary)" : ""}. Install it there, or set chrome_binary in the config to the browser's full path.`,
    );
    this.name = "ChromeMissingError";
  }
}

export interface ChromeLookup {
  platform?: NodeJS.Platform;
  /** The PATH to search (Linux); default `process.env.PATH`. */
  pathEnv?: string;
  /** Whether a path is an executable file; default the file system's answer. A test's stand-in. */
  executable?: (path: string) => boolean;
}

const executableFile = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * The platform's Chrome when the config names none. macOS: the one path it has always been (not looked at here). Elsewhere: the first of
 * `LINUX_CHROME_NAMES` found, in that order, in the first PATH folder that has it; null when none is.
 */
export function defaultChromeBinary(lookup: ChromeLookup = {}): string | null {
  const platform = lookup.platform ?? process.platform;
  if (platform === "darwin") return CHROME_BINARY;
  const executable = lookup.executable ?? executableFile;
  const folders = (lookup.pathEnv ?? process.env["PATH"] ?? "").split(delimiter).filter((folder) => folder.length > 0);
  for (const name of LINUX_CHROME_NAMES) {
    for (const folder of folders) {
      const candidate = join(folder, name);
      if (executable(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * The Chrome to start: `path` (the config's `chrome_binary`) when one is given, else the platform's default. A named path must be executable
 * as it stands; the Mac's behaviour with no path is what it was (`CHROME_BINARY`, checked executable).
 */
export function findChrome(path?: string, lookup: ChromeLookup = {}): string {
  const platform = lookup.platform ?? process.platform;
  if (platform === "win32") throw new ChromeMissingError(null, platform);
  const executable = lookup.executable ?? ((candidate: string) => {
    try {
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  const chosen = path ?? defaultChromeBinary(lookup);
  if (chosen === null) throw new ChromeMissingError(null, platform);
  // The Mac's default and a named path are checked as they stand; a PATH find was already checked as an executable file.
  if (path !== undefined || platform === "darwin") {
    if (!executable(chosen)) throw new ChromeMissingError(chosen, platform, path !== undefined);
  }
  return chosen;
}
