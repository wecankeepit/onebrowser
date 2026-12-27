/**
 * Delete a profile's data directory, once it is no longer in the config.
 *
 * A profile removed from profiles.yaml stops on the next reload, but its
 * directory stays — cookies, sessions, history — because a daemon that deleted
 * a browser profile the moment someone edited a config file would be a bad
 * daemon. Deleting it is a separate, deliberate act, and this is it.
 *
 * The path is asserted to be inside the onebrowser profile root before anything
 * is removed, the same way a profile reset asserts it, because the only
 * acceptable number of ways to delete the wrong directory is none. It refuses
 * while the profile is still in the config, and while a Chrome is still holding
 * the directory open.
 *
 *   node scripts/remove-profile-data.mjs <profile>            # say what would go
 *   node scripts/remove-profile-data.mjs <profile> --write    # remove it
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseConfig } from "../src/config/load.ts";
import { CONFIG_FILE, DATABASE_FILE, isInsideProfileRoot, profileDataDir } from "../src/paths.ts";

const profile = process.argv[2];
const write = process.argv.includes("--write");
if (!profile || profile.startsWith("-")) {
  console.error("usage: node scripts/remove-profile-data.mjs <profile> [--write]");
  process.exit(2);
}

const config = parseConfig(readFileSync(CONFIG_FILE, "utf8"));
if (config.profiles.some((p) => p.id === profile)) {
  console.error(
    `refusing: ${profile} is still in profiles.yaml. Remove it there first, let the daemon stop it, then run this.`,
  );
  process.exit(2);
}

const dir = profileDataDir(profile);
if (!isInsideProfileRoot(dir)) {
  console.error(`refusing: ${dir} is outside the onebrowser profile root`);
  process.exit(2);
}
if (!existsSync(dir)) {
  console.log(`${dir}\n  already gone.`);
  process.exit(0);
}

/** Anything still holding it open means the daemon has not finished stopping. */
let holders = "";
try {
  holders = execFileSync("/usr/sbin/lsof", ["+D", dir], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
} catch {
  holders = "";
}
const open = holders.split("\n").filter((line) => line.includes("Chrome")).length;

const size = execFileSync("/usr/bin/du", ["-sh", dir], { encoding: "utf8" }).split("\t")[0];
console.log(`profile ${profile}`);
console.log(`  ${dir}`);
console.log(`  ${size.trim()}, last written ${statSync(dir).mtime.toISOString()}`);
console.log(`  processes holding it open: ${open}`);

if (open > 0) {
  console.error("\nrefusing: something still has this directory open. Let the daemon stop the profile first.");
  process.exit(2);
}
if (!write) {
  console.log("\nNothing removed. Pass --write to remove.");
  process.exit(0);
}

rmSync(dir, { recursive: true, force: true });

const db = new DatabaseSync(DATABASE_FILE);
const event = {
  at: new Date().toISOString(),
  level: "warn",
  profile,
  type: "profile.data_removed",
  msg: `removed ${dir} (${size.trim()}) after the profile left profiles.yaml`,
};
db.prepare("INSERT INTO events (at, level, profile, type, msg) VALUES (?, ?, ?, ?, ?)").run(
  event.at, event.level, event.profile, event.type, event.msg,
);
db.close();
console.log("\nRemoved, and recorded as profile.data_removed.");
