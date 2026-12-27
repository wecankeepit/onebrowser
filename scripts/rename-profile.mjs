#!/usr/bin/env node
//
// Rename a profile: its data directory and everything the store records under
// its id. Run it with the daemon stopped, then edit profiles.yaml to match.
//
//   node scripts/rename-profile.mjs nytimes pgcmls
//
// A profile id is the key for a signed-in browser session and for every event,
// challenge, counter and schedule belonging to it. Renaming one in the config
// alone would silently start a new profile from scratch and orphan the old one.
import { existsSync, renameSync } from "node:fs";
import { createServer } from "node:net";
import { DATABASE_FILE, profileDataDir } from "../src/paths.ts";
import { Store } from "../src/store/index.ts";

const [from, to] = process.argv.slice(2);
if (!from || !to) {
  process.stderr.write("usage: rename-profile.mjs <from> <to>\n");
  process.exit(2);
}

/** The daemon holds the port; renaming under a running Chrome would lose data. */
async function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

if (!(await portIsFree(7700))) {
  process.stderr.write("rename-profile: the daemon is running on 7700. Stop it first.\n");
  process.exit(1);
}

const fromDir = profileDataDir(from);
const toDir = profileDataDir(to);

if (existsSync(toDir)) {
  process.stderr.write(`rename-profile: ${toDir} already exists. Move it aside first.\n`);
  process.exit(1);
}

if (existsSync(fromDir)) {
  renameSync(fromDir, toDir);
  process.stdout.write(`moved ${fromDir}\n   ->  ${toDir}\n`);
} else {
  process.stdout.write(`no data directory at ${fromDir}; nothing to move\n`);
}

if (existsSync(DATABASE_FILE)) {
  const store = new Store(DATABASE_FILE);
  const rows = store.renameProfile(from, to);
  store.close();
  process.stdout.write(`renamed ${rows} row(s) in the store\n`);
} else {
  process.stdout.write("no database yet; nothing to rename in the store\n");
}

process.stdout.write(`\nNow set the profile's id to "${to}" in ~/.config/onebrowser/profiles.yaml.\n`);
