/**
 * The two files the reading viewer is made of, read from one place.
 *
 * **Both the daemon's own routes and the interception shell need them**, and a
 * path spelled out in two files is a path that will eventually be spelled
 * differently in two files. The minified replayer decision lives here too, with
 * its numbers, so it is made once.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI = join(HERE, "..", "ui");
const NODE_MODULES = join(HERE, "..", "..", "node_modules");

/**
 * **The minified build, measured rather than assumed.**
 *
 * ```
 * rrweb.umd.cjs       552.3 KB   (117 KB gzipped)
 * rrweb.umd.min.cjs   259.8 KB   ( 81 KB gzipped)
 * ```
 *
 * Half the bytes to a tablet over a tailnet, for a third-party library nobody
 * here debugs — and the readable build is in `node_modules` beside it, which is
 * a better place for it than in every page the owner opens.
 *
 * **Served rather than inlined**, from the same numbers: inlining costs 260 KB
 * on *every* article where a request is cached across all of them — and under
 * the shell every link click is a new document, which makes serving win by
 * more, not less.
 *
 * Read from `node_modules` rather than vendored: **one copy of a dependency
 * whose version is pinned exactly**, since this project has already been bitten
 * by building against an rrweb it had not installed.
 */
export function replayerBundle(): string {
  return readFileSync(join(NODE_MODULES, "rrweb", "dist", "rrweb.umd.min.cjs"), "utf8");
}

/** The replayer's stylesheet, from the same place and for the same reasons. */
export function replayerCss(): string {
  return readFileSync(join(NODE_MODULES, "rrweb", "dist", "style.css"), "utf8");
}

/** The viewer page, as written. `viewerFor` prepares it for an origin. */
export function readingPage(): string {
  return readFileSync(join(UI, "reading.html"), "utf8");
}
