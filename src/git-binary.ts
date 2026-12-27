/**
 * Card N3: where git is. macOS's is the literal it has always been (/usr/bin/git, pinned by test); elsewhere /usr/bin/git where it
 * is there, else `git` found on PATH. Whether it can then be run is the caller's to find out and say.
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Is there a git checkout at this folder or above it? Where there is none, nothing can be asked of git about it (card NU3: a download has none). */
export function checkoutAt(dir: string, exists: (path: string) => boolean = existsSync): boolean {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (exists(join(at, ".git"))) return true;
    if (dirname(at) === at) return false;
  }
}

export function gitBinary(platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): string {
  return platform === "darwin" || exists("/usr/bin/git") ? "/usr/bin/git" : "git";
}
