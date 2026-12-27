#!/usr/bin/env node
// Renders the LaunchAgent to stdout. Used by scripts/install.sh so that the
// substitution has one implementation, which the tests cover.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { renderPlist } from "../src/launchd/plist.ts";

// --repo-form renders the agent that runs the working tree, as before 4 October
// 2026: the rollback from running snapshots. The default runs run/current.
const args = process.argv.slice(2);
const repoForm = args.includes("--repo-form");
const node = args.find((arg) => !arg.startsWith("--"));
if (!node) {
  process.stderr.write("usage: render-plist.mjs <absolute path to node> [--repo-form]\n");
  process.exit(2);
}
// The moved directories and the mount guard (30 October 2026), from the installing shell's environment.
const env = process.env;
const volume = env.ONEBROWSER_WAIT_FOR_VOLUME?.trim();
const script = env.ONEBROWSER_WAIT_SCRIPT?.trim() || `${homedir()}/bin/wait-for-volume.sh`;
if (volume && !existsSync(script)) {
  process.stderr.write(`the mount guard ${script} is not there; ONEBROWSER_WAIT_FOR_VOLUME needs it\n`);
  process.exit(2);
}
process.stdout.write(
  renderPlist({
    node,
    runFrom: repoForm ? "repo" : "snapshot",
    ...(env.ONEBROWSER_DATA_DIR?.trim() ? { dataDir: env.ONEBROWSER_DATA_DIR.trim() } : {}),
    ...(env.ONEBROWSER_CACHE_DIR?.trim() ? { cacheDir: env.ONEBROWSER_CACHE_DIR.trim() } : {}),
    ...(volume ? { waitForVolume: { script, volume } } : {}),
  }),
);
