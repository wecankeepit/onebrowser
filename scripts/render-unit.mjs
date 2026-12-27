#!/usr/bin/env node
// Renders the systemd user unit to stdout (card N3). Used by scripts/install-systemd.sh so the substitution has one implementation,
// which the tests cover. The data directory is always written into the unit (the default, XDG's, or ONEBROWSER_DATA_DIR), because
// scripts/safe-restart.sh reads it back from there.
import { renderUnit } from "../src/systemd/unit.ts";

const args = process.argv.slice(2);
const repoForm = args.includes("--repo-form");
// Card L3b: the whole daemon (role absent) gets the display lines and its own description; a program-only unit stays as it was.
const full = args.includes("--full");
const node = args.find((arg) => !arg.startsWith("--"));
if (!node) {
  process.stderr.write("usage: render-unit.mjs <absolute path to node> [--repo-form]\n");
  process.exit(2);
}
const env = process.env;
process.stdout.write(
  renderUnit({
    node,
    runFrom: repoForm ? "repo" : "snapshot",
    ...(full ? { full: true } : {}),
    ...(env.ONEBROWSER_CACHE_DIR?.trim() ? { cacheDir: env.ONEBROWSER_CACHE_DIR.trim() } : {}),
    ...(env.ONEBROWSER_LOG_DIR?.trim() ? { logDir: env.ONEBROWSER_LOG_DIR.trim() } : {}),
  }),
);
