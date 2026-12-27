/**
 * Remove a profile's saved passwords.
 *
 * Chrome offered to save the New York Times password a recipe had just typed,
 * and the owner, watching the window during run 9 on 6 September 2026,
 * accepted. The daemon's `.env` is meant to be the only place that credential
 * lives, so the copy Chrome made comes out.
 *
 * The daemon must be stopped: Chrome holds these files open and writes them
 * back from memory. The path is asserted to be inside the onebrowser profile
 * root before anything is removed, the same way a profile reset asserts it,
 * because this deletes files and the only acceptable number of ways to delete
 * the wrong ones is none.
 *
 * Preferences seeded from `src/chrome/preferences.ts` stop Chrome offering
 * again; this is only the cleanup of what it already kept.
 *
 *   node scripts/clear-saved-passwords.mjs <profile>            # say what would go
 *   node scripts/clear-saved-passwords.mjs <profile> --write    # remove it
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isInsideProfileRoot, profileDataDir, DATABASE_FILE } from "../src/paths.ts";

const profile = process.argv[2];
const write = process.argv.includes("--write");
if (!profile || profile.startsWith("-")) {
  console.error("usage: node scripts/clear-saved-passwords.mjs <profile> [--write]");
  process.exit(2);
}

const dir = profileDataDir(profile);
if (!isInsideProfileRoot(dir)) {
  console.error(`refusing: ${dir} is outside the onebrowser profile root`);
  process.exit(2);
}

/** Chrome's password stores. The journal is part of the file it belongs to. */
const FILES = ["Login Data", "Login Data-journal"];

/** How many entries are in there, without reading a single one of them. */
function countEntries(path) {
  if (!existsSync(path)) return null;
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare("SELECT count(*) AS n FROM logins").get();
    db.close();
    return Number(row.n);
  } catch {
    return "unreadable";
  }
}

console.log(`profile ${profile}\n  ${dir}\n`);
const present = [];
for (const name of FILES) {
  const path = join(dir, "Default", name);
  if (!existsSync(path)) {
    console.log(`  ${name}: absent`);
    continue;
  }
  present.push({ name, path });
  const size = statSync(path).size;
  const entries = countEntries(path);
  console.log(`  ${name}: ${size} bytes${entries === null ? "" : `, ${entries} saved entr${entries === 1 ? "y" : "ies"}`}`);
}

// Named separately because Chrome keeps account-scoped passwords apart, and
// removing one store while leaving the other removes nothing.
const alsoThere = join(dir, "Default", "Login Data For Account");
if (existsSync(alsoThere)) {
  console.log(`\n  Login Data For Account: ${statSync(alsoThere).size} bytes, ${countEntries(alsoThere)} saved entries`);
  console.log("  NOT removed: it is not in the list this script was asked to clear.");
}

if (!write) {
  console.log("\nNothing removed. Pass --write to remove.");
  process.exit(0);
}
if (present.length === 0) {
  console.log("\nNothing to remove.");
  process.exit(0);
}

for (const { name, path } of present) {
  rmSync(path, { force: true });
  console.log(`  removed ${name}`);
}

const db = new DatabaseSync(DATABASE_FILE);
const event = {
  at: new Date().toISOString(),
  level: "warn",
  profile,
  type: "profile.credentials_cleared",
  msg:
    `removed ${present.map((f) => f.name).join(" and ")}: Chrome saved a password a recipe typed, ` +
    "and .env is the only place that credential is meant to live",
};
db.prepare("INSERT INTO events (at, level, profile, type, msg) VALUES (?, ?, ?, ?, ?)").run(
  event.at,
  event.level,
  event.profile,
  event.type,
  event.msg,
);
db.close();
console.log("\nRemoved, and recorded as profile.credentials_cleared.");
