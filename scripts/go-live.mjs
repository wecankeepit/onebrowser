#!/usr/bin/env node
// Puts a commit live whose packages or settings lines differ from the running build's (the manager's card, 26 December 2026). Run from the tree at that commit.
//   node scripts/go-live.mjs --check [--config <prepared file>]   names every step and checks what it needs; changes nothing
//   node scripts/go-live.mjs [--config <prepared file>] [--wait s] the same checks, then the steps; stops at the first that fails
//       [--prepared-wins]   goes on though the live file was written after the prepared one and differs from it
//       [--swapping-anyway] goes on though this machine swaps or is heavily loaded (looked at for 10 s before anything changes; never by --back)
//       [--low-room-anyway] goes on though the store's copy would leave the drive of the home folder under 25 GB free (never under 1 GB)
//   node scripts/go-live.mjs --back [--check] [--force]           the way back to the build that ran well before the last go-live
// `--config` is this machine's settings file with the new lines in it, written beforehand: safe-restart.sh puts it in the live file's place after its gate, just
// before the restart, so the running build, which refuses keys it doesn't know, never sees it while waiting. Nothing is downloaded: the packages are installed
// from pnpm's local store or not at all.
// What the way back needs is in go-live.json beside the settings file. Every file kept has its time in its name and none is written over. `--back` may be run
// again after stopping at any step: each step finds what is already done. It stops where run/current is not what the go-live put (`--force` goes back anyway).
// Prints no value from the settings file, and no key or token.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statfsSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const check = args.includes("--check");
const back = args.includes("--back");
const force = args.includes("--force");
const preparedWins = args.includes("--prepared-wins");
const swappingAnyway = args.includes("--swapping-anyway");
const lowRoomAnyway = args.includes("--low-room-anyway");
const wait = args.includes("--wait") ? [args[args.indexOf("--wait") + 1] ?? "300"] : [];
const prepared = args.includes("--config") ? (args[args.indexOf("--config") + 1] ?? "") : null;

const env = process.env;
const HOME = env.HOME;
const TREE = resolve(env.ONEBROWSER_TREE ?? join(import.meta.dirname, ".."));
const SCRIPTS = import.meta.dirname;
const MAC = (env.ONEBROWSER_OS ?? (process.platform === "darwin" ? "Darwin" : "Linux")) === "Darwin";
const PORT = env.ONEBROWSER_PORT ?? "7700";
const CONFIG_DIR = join(HOME, ".config", "onebrowser");
const LIVE = join(CONFIG_DIR, "profiles.yaml");
const STATE = join(CONFIG_DIR, "go-live.json");
const testMode = Boolean(env.ONEBROWSER_KICKSTART || env.ONEBROWSER_UNDER_TEST);
/** How long the store's copy may take, and the room that must be left once it is made. */
const COPY_WITHIN_MS = testMode && env.ONEBROWSER_TEST_COPY_MS ? Number(env.ONEBROWSER_TEST_COPY_MS) : 120_000;
const SPARE_BYTES = 1024 ** 3;
/** The room left on the drive the home folder is on, which everything else on the computer needs too: these copies are never removed by themselves. */
const HOME_DRIVE_SPARE_BYTES = 25 * 1024 ** 3;
// A machine that is swapping isn't switched: the restart starts every browser again. First figures (26 December 2026), the manager's to move.
const SWAP_LOOK_MS = 10_000;
const SWAPPED_PAGES_AT_MOST = 1_000;
const LOAD_PER_CORE_AT_MOST = 2;
// In one step (`rate`): copied a few pages at a time it starts over at every write of the daemon. In a program of its own, so that it can be ended.
const COPY_JS = `
const { backup, DatabaseSync } = require("node:sqlite");
(async () => {
  const source = new DatabaseSync(process.argv[1], { readOnly: true });
  await backup(source, process.argv[2], { rate: 1_000_000 });
  source.close();
})().catch((error) => {
  console.log(error.message);
  process.exit(1);
});
`;

/** The names go-live gives its copies, and nothing else's. */
const COPY_NAME = /^before-go-live-[0-9a-f]{12}-(\d{8}T\d{9}Z)\.sqlite$/;

const stop = (words) => {
  console.log(`STOP: ${words}`);
  process.exit(1);
};
const out = (cmd, argv, options = {}) => execFileSync(cmd, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }).trim();
const ran = (cmd, argv, options = {}) => spawnSync(cmd, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
const git = (...argv) => out("git", ["-C", TREE, ...argv]);
const labelOf = (text) => /^launchd_label:[ \t]*["']?([A-Za-z0-9._-]+)["']?[ \t]*(?:#.*)?$/m.exec(text)?.[1] ?? "local.onebrowser";
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const stamp = () => new Date().toISOString().replace(/[-:.]/g, "");

/** The last go-live's record, or null. One that cannot be read stops everything: it is never written over unread. */
function savedState() {
  if (!existsSync(STATE)) return null;
  try {
    const value = JSON.parse(readFileSync(STATE, "utf8"));
    if (typeof value?.from === "string" && typeof value.to === "string") return value;
  } catch {
    // Said below.
  }
  return stop(`${STATE} cannot be read as a go-live's record; move it aside once you have looked at it`);
}
function writeState(value) {
  writeFileSync(`${STATE}.next`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${STATE}.next`, STATE);
}

// The data directory is the agent's own where its plist or unit names one, as scripts/safe-restart.sh reads it.
function agentDataDir(label) {
  if (env.ONEBROWSER_DATA_DIR) return env.ONEBROWSER_DATA_DIR;
  if (MAC) {
    const plist = env.ONEBROWSER_AGENT_PLIST ?? join(HOME, "Library", "LaunchAgents", `${label}.plist`);
    const found = ran("plutil", ["-extract", "EnvironmentVariables.ONEBROWSER_DATA_DIR", "raw", "-o", "-", plist]);
    return found.status === 0 ? found.stdout.trim() : "";
  }
  const unit = env.ONEBROWSER_AGENT_UNIT ?? join(env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "systemd", "user", "onebrowser.service");
  return /^Environment="ONEBROWSER_DATA_DIR=(.*)"$/m.exec(read(unit))?.[1] ?? "";
}

const saved = savedState();
// The agent's label: the live file says it, or the prepared one that is about to. The way back takes both from the go-live's record, for the file it puts back
// may name neither.
const label = back && saved ? saved.label : labelOf(read(prepared ?? LIVE));
const named = back && saved ? saved.dataDir : agentDataDir(label);
if (named) env.ONEBROWSER_DATA_DIR = named;
const { DATA_DIR, DATABASE_FILE, storeBackupDir } = await import("../src/paths.ts");
const RUN = env.ONEBROWSER_RUN_DIR ?? join(DATA_DIR, "run");

if (testMode) {
  // A test runs this only on its own temporary folder (card L0a's rule for every script that can restart).
  const root = realpathSync(tmpdir());
  for (const path of [HOME, TREE, DATA_DIR]) if (existsSync(path) && !`${realpathSync(path)}/`.startsWith(`${root}/`)) stop(`test mode, and ${path} is not inside the temporary folder`);
}

const health = async () => {
  try {
    return await (await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(5000) })).json();
  } catch {
    return null;
  }
};
const supervisorAnswers = () => {
  if (env.ONEBROWSER_SUPERVISOR_CHECK) return ran("bash", ["-c", env.ONEBROWSER_SUPERVISOR_CHECK]).status === 0;
  if (env.ONEBROWSER_KICKSTART) return true;
  if (MAC) return ran("launchctl", ["print", `gui/${process.getuid()}/${label}`]).status === 0;
  const state = ran("systemctl", ["--user", "is-active", "onebrowser.service"]);
  return state.status === 0 || /^(active|inactive|failed|activating|deactivating|reloading)$/.test(state.stdout.trim());
};
const kickstart = () => {
  if (env.ONEBROWSER_KICKSTART) return ran("bash", ["-c", env.ONEBROWSER_KICKSTART]).status === 0;
  if (testMode) stop("test mode with no ONEBROWSER_KICKSTART: nothing real is restarted");
  if (MAC) return ran("launchctl", ["kickstart", "-k", `gui/${process.getuid()}/${label}`]).status === 0;
  return ran("systemctl", ["--user", "restart", "onebrowser.service"]).status === 0;
};

// pnpm never asks and never fetches: offline, the lockfile as it is, no scripts, and no newer pnpm of its own.
const PNPM = ["install", "--offline", "--frozen-lockfile", "--ignore-scripts", "--config.manage-package-manager-versions=false"];
const installedIsHead = () => {
  try {
    return readFileSync(join(TREE, "node_modules", ".pnpm", "lock.yaml")).equals(readFileSync(join(TREE, "pnpm-lock.yaml")));
  } catch {
    return false;
  }
};
/** Installs into an empty temporary folder from the local store: what fails there would fail in the tree. */
function trialInstall() {
  const dir = mkdtempSync(join(tmpdir(), "go-live-trial-"));
  try {
    for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"]) if (existsSync(join(TREE, file))) copyFileSync(join(TREE, file), join(dir, file));
    const store = out("pnpm", ["store", "path"], { cwd: TREE });
    const tried = ran("pnpm", [...PNPM, "--store-dir", store], { cwd: dir });
    return tried.status === 0 ? null : `${tried.stdout}${tried.stderr}`.split("\n").filter((line) => /ERR_|missing|not found/i.test(line)).slice(0, 4).join(" | ") || `pnpm exit ${tried.status}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function settingsWords(file) {
  const { parseConfig } = await import("../src/config/load.ts");
  const { leftOut } = await import("../src/config/left-out.ts");
  try {
    const config = parseConfig(readFileSync(file, "utf8"), file);
    return { refused: null, backups: storeBackupDir(config.backup_dir ?? undefined), keep: config.release_copies, unsaid: leftOut(config, storeBackupDir(config.backup_dir ?? undefined)) };
  } catch (error) {
    return { refused: String(error.message), backups: null, keep: null, unsaid: [] };
  }
}

/** Whether two paths are one folder, however each is written. */
function sameFolder(a, b) {
  const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));
  return real(a) === real(b);
}

/** The tree whose packages the running build is linked to (scripts/snapshot.sh), or null where it holds its own or there is none. */
function packagesTree() {
  try {
    return dirname(readlinkSync(join(RUN, "current", "node_modules")));
  } catch {
    return null;
  }
}

/** Pages swapped out since this computer started, as vm_stat or /proc/vmstat say; null where that can't be read. */
function swappedOut(which) {
  let text;
  // A test hands in what would be read, and nothing swapped where it hands in nothing.
  if (testMode) text = env[`ONEBROWSER_TEST_SWAP_${which}`] ?? (MAC ? "Swapouts: 0." : "pswpout 0");
  else if (MAC) text = ran("vm_stat", []).stdout ?? "";
  else
    try {
      text = readFileSync("/proc/vmstat", "utf8");
    } catch {
      return null;
    }
  const found = (MAC ? /^Swapouts:\s+(\d+)\.?\s*$/m : /^pswpout (\d+)$/m).exec(text);
  return found ? Number(found[1]) : null;
}

/** Prints how much this computer swaps and how loaded it is, and stops where it is too much to switch. A figure that can't be read holds nothing up. */
async function lookAtMachine() {
  const first = swappedOut("FIRST");
  if (first !== null && !testMode) await new Promise((done) => setTimeout(done, SWAP_LOOK_MS));
  const second = first === null ? null : swappedOut("SECOND");
  const pages = second === null ? null : second - first;
  const said = testMode ? (env.ONEBROWSER_TEST_LOAD ?? "0") : String(loadavg()[0]);
  const load = said === "" ? null : Number(said);
  const cores = availableParallelism();
  const swapWords = pages === null ? "pages swapped out can't be read here" : `${pages} pages swapped out in 10 s`;
  console.log(`   machine: ${swapWords}, ${load === null ? "the load can't be read" : `load ${load.toFixed(1)} on ${cores} cores`}`);
  const over = [
    pages !== null && pages > SWAPPED_PAGES_AT_MOST && `it is swapping (${pages} pages swapped out in 10 s, over ${SWAPPED_PAGES_AT_MOST})`,
    load !== null && load > LOAD_PER_CORE_AT_MOST * cores && `its load is ${load.toFixed(1)} on ${cores} cores (over ${LOAD_PER_CORE_AT_MOST * cores})`,
  ].filter(Boolean);
  if (over.length === 0) return;
  if (!swappingAnyway) stop(`this machine is not switched: ${over.join(", and ")}. Wait for it to settle, or end what takes its memory, and run again; --swapping-anyway goes on`);
  console.log(`   going on all the same (--swapping-anyway): ${over.join(", and ")}`);
}

if (back) await goBack();
else await goLive();

async function goLive() {
  console.log(check ? "go-live, checks only: nothing is changed\n" : "go-live\n");

  const head = git("rev-parse", "HEAD");
  if (git("status", "--porcelain", "--untracked-files=all")) stop("the tree has uncommitted files");
  console.log(`1 tree: at ${head.slice(0, 12)}, clean`);

  const now = await health();
  const current = read(join(RUN, "current", "BUILD")).trim();
  if (!current) {
    // The label finds the job, and the job its data folder: with the line missing, a Mac whose job has another name is looked at in the wrong place.
    const unnamed = MAC && !named && !/^launchd_label:/m.test(read(prepared ?? LIVE));
    const nothing = `no build at ${join(RUN, "current")}: there would be nothing to go back to`;
    stop(unnamed ? `${prepared ?? LIVE} has no launchd_label: line, so the job was looked for as ${label}, and ${nothing}. Add the line: its value is the name of onebrowser's file in ~/Library/LaunchAgents, without .plist` : nothing);
  }
  // A build runs on the packages and helpers of the tree it was exported from, so that tree is the repository itself, never an extract that will be removed.
  const home = packagesTree();
  if (home !== null && !sameFolder(home, TREE)) stop(`run this from ${home}, whose packages the running build uses: a build exported from ${TREE} would stop working when that folder goes`);
  // A go-live that was not confirmed leaves the way back where it was: at the last build that ran well, with its settings.
  const unfinished = saved !== null && !saved.confirmed && !saved.back && current !== saved.from && (current === saved.to || current === saved.was);
  const from = unfinished ? saved.from : current;
  // Cut off between the switch and the restart, with no reboot: run/current names this commit and the daemon still runs the one before. The same command goes
  // on. Not without --config where that go-live was putting a settings file that is not in place yet.
  const cut =
    unfinished && current === head && saved.to === head && Boolean(now?.build) && [saved.was, saved.from].some((build) => build?.startsWith(now.build)) && (prepared !== null || !saved.put || existsSync(saved.swap));
  if (now && !current.startsWith(now.build) && !cut)
    stop(`the running build ${now.build} is not the one ${join(RUN, "current")} names (${current.slice(0, 12)}): ${saved && !saved.confirmed && !saved.back ? `the last go-live was not confirmed. The way back: --back, to ${saved.from.slice(0, 12)}${saved.put ? "; to go on, run it again with its --config" : ""}` : "a way back would go to the wrong one"}`);
  if (current === head && !(unfinished && (prepared || cut))) stop(`${head.slice(0, 12)} is what run/current names already: nothing to put live`);
  console.log(`2 daemon: ${now ? `running ${now.build}` : `not answering; run/current names ${current.slice(0, 12)}`}. Way back from any step: --back, to ${from.slice(0, 12)}${unfinished ? " (the last go-live was not confirmed, so the way back stays where it was)" : ""}`);
  if (!supervisorAnswers()) stop(MAC ? `no launchd job ${label} is loaded: the settings' launchd_label line names it` : "systemd does not answer: XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS must be set in this shell");

  const file = prepared ?? LIVE;
  if (prepared === "" || !existsSync(file)) stop(`there is no settings file ${file}`);
  const settings = await settingsWords(file);
  if (settings.refused) stop(`the new code refuses ${file}: ${settings.refused}`);

  if (installedIsHead()) console.log("3 packages: already installed as HEAD's lockfile says");
  else {
    const why = trialInstall();
    if (why !== null) stop(`3 packages: not all of them are in pnpm's local store (nothing is downloaded here): ${why}`);
    console.log("3 packages: all in pnpm's local store; to be installed into the repository's node_modules (the build running now keeps working with the extra ones)");
  }

  // What step 6 would stop for however well the packages are installed: asked of it now, before a copy is made and before a dry run says "passed".
  const packages = ran("bash", [join(SCRIPTS, "safe-restart.sh"), "--compare-packages"], { env: { ...env, ONEBROWSER_TREE: TREE } });
  if (packages.status !== 0) stop(`safe-restart.sh would not restart: ${/^STOP: (.*)$/m.exec(packages.stdout)?.[1] ?? `its look at the packages ended with exit ${packages.status}`}`);

  // A drive that isn't there is not made again: the copy then stays in the data folder.
  const backups = settings.backups && existsSync(dirname(settings.backups)) ? settings.backups : join(DATA_DIR, "backups");
  const when = stamp();
  const copy = join(backups, `before-go-live-${head.slice(0, 12)}-${when}.sqlite`);
  console.log(`4 store: a copy to ${copy}; ${await storeWords()}`);
  if (existsSync(DATABASE_FILE)) roomFor(copy);
  // Whose database the way back's build last wrote: this copy, or, while a go-live before was not confirmed, that one's.
  // A record from before this rule doesn't say which, and then nothing is deleted.
  const needed = unfinished ? (saved.copy ?? null) : copy;
  if (settings.keep !== null && needed && existsSync(DATABASE_FILE)) {
    const { stay, go } = releaseCopies(copy, settings.keep, needed);
    console.log(`   release_copies: ${settings.keep}. Once the new build runs, ${go.length ? `these are deleted: ${go.join(", ")}` : "nothing is deleted"}; ${stay.length} stay with the new one`);
  }
  console.log(`5 settings: ${prepared ? `${file} takes the live file's place after the gate, just before the restart (the live one is kept beside it)` : "the live file as it is"}. Accepted by the new code.`);
  for (const line of settings.unsaid) console.log(`   not written, so its default applies: ${line}`);
  // From this look on, a change to the live file is one the prepared file cannot hold: its copy is given this time, and safe-restart.sh stops at a newer live file.
  const looked = new Date();
  if (prepared && existsSync(LIVE)) {
    const { gone, added, changed } = await differences(LIVE, file);
    if (gone.length) console.log(`   in the live file and not in the new one: ${gone.join(", ")}`);
    if (added.length) console.log(`   in the new file and not in the live one: ${added.join(", ")}`);
    if (changed.length) console.log(`   not the same in the two: ${changed.join(", ")}`);
    if (gone.length + added.length + changed.length && statSync(LIVE).mtimeMs > statSync(file).mtimeMs && !preparedWins)
      stop(`the live file was written after ${file}: a change made in it would be lost. Look at the names above; bring what is wanted into ${file}, or run again with --prepared-wins`);
  }
  // Between the switch and the swap a reboot would start the new build on the file as it is now.
  if (prepared && (await settingsWords(LIVE)).refused) console.log("   the new code refuses the live file as it is now: do not restart this computer while step 6 runs");
  console.log("6 restart: scripts/safe-restart.sh (waits for quiet, exports the commit, switches, puts the settings in place, restarts, confirms the build). If it restarts nothing, nothing is left changed");
  console.log("7 first look: the build and the packages /api/health names");
  await lookAtMachine();
  if (check) return console.log("\nchecks passed; nothing was changed");

  if (!installedIsHead()) {
    const installed = ran("pnpm", PNPM, { cwd: TREE });
    if (installed.status !== 0 || !installedIsHead()) stop(`pnpm did not install HEAD's packages (exit ${installed.status}); nothing else was changed`);
    console.log("3 done");
  }

  if (existsSync(DATABASE_FILE)) {
    mkdirSync(dirname(copy), { recursive: true });
    const began = Date.now();
    copyStore(copy);
    console.log(`4 done: copied in ${Math.round((Date.now() - began) / 1000)} s`);
  }

  // The prepared file as it goes in, kept: the way back names what was edited since. And where safe-restart.sh is to keep the file it replaces.
  const putNext = prepared ? `${LIVE}.put-${when}` : null;
  const swap = prepared ? `${LIVE}.before-go-live-${when}` : null;
  if (putNext) {
    copyFileSync(prepared, putNext, constants.COPYFILE_EXCL);
    chmodSync(putNext, 0o600);
    utimesSync(putNext, looked, looked);
  }
  const inherited = unfinished && saved.kept && existsSync(saved.kept) ? saved.kept : null;
  const state = { from, to: head, was: current, kept: inherited ?? swap, swap, put: putNext, putBefore: unfinished ? putInPlace(saved) : null, label, dataDir: DATA_DIR, confirmed: false, back: false, at: when, ...(needed && existsSync(DATABASE_FILE) ? { copy: needed } : {}) };
  // Written before the first thing --back would undo; the record before it is kept.
  if (saved) copyFileSync(STATE, join(CONFIG_DIR, `go-live-${when}.before.json`), constants.COPYFILE_EXCL);
  writeState(state);

  const swapping = prepared ? ["--config", putNext, "--keep", swap] : [];
  const restarted = spawnSync("bash", [join(SCRIPTS, "safe-restart.sh"), ...wait, ...swapping], { stdio: "inherit", env: { ...env, ONEBROWSER_TREE: TREE } });
  if (restarted.status === 4) stop("restarted, but the new build did not answer as expected. Look at daemon.log; the way back: node scripts/go-live.mjs --back");
  // safe-restart.sh's own stops, after each of which nothing is left switched or swapped. Any other ending may have been anywhere.
  if ([2, 3, 5, 6, 7, 8, 9, 70].includes(restarted.status)) {
    // The record of the go-live before stands; where there was none, this one says there is nothing to go back from.
    writeState(saved ?? { ...state, nothing: true });
    stop(`nothing was restarted (safe-restart exit ${restarted.status}); run/current and the settings are as they were`);
  }
  if (restarted.status !== 0) stop(`safe-restart.sh was cut off (${restarted.signal ?? `exit ${restarted.status}`}). Look at what run/current names and what runs; the way back: node scripts/go-live.mjs --back`);
  writeState({ ...state, confirmed: true });
  if (settings.keep !== null && state.copy) removeOlderCopies(copy, settings.keep, needed);
  const after = await health();
  console.log(`7 first look: build ${after?.build ?? "?"}, packages ${after?.dependencies ?? "?"}. Look at the dashboard's attention rows, and in daemon.log for "leave these lines out". The way back: --back`);
}

/** The settings file a go-live's record says is in place: the one it put, where the swap was made, else the one an earlier go-live put. */
function putInPlace(state) {
  return state.swap && existsSync(state.swap) ? state.put : (state.putBefore ?? null);
}

/** What the new build does to the store: the changes it has that the store hasn't recorded, by name as the store itself goes, and any recorded that it doesn't know. */
async function storeWords() {
  if (!existsSync(DATABASE_FILE)) return "there is no store yet";
  const { MIGRATIONS } = await import("../src/store/schema.ts");
  const { OWN_MIGRATIONS } = await import("../src/store/own.ts");
  try {
    const db = new DatabaseSync(DATABASE_FILE, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      const applied = new Set(db.prepare("SELECT name FROM schema_version").all().map((row) => row.name));
      const known = new Set([...MIGRATIONS, ...OWN_MIGRATIONS].map((migration) => migration.name));
      const steps = [...known].filter((name) => !applied.has(name));
      const strange = [...applied].filter((name) => !known.has(name));
      return (
        (steps.length ? `the new build adds ${steps.length} step${steps.length === 1 ? "" : "s"} to the store: ${steps.join(", ")} (--back leaves them in)` : "the store stays as it is") +
        (strange.length ? `; it holds ${strange.length} the new build doesn't know, which stay: ${strange.join(", ")}` : "")
      );
    } finally {
      db.close();
    }
  } catch {
    return "which steps the new build adds to the store can't be read";
  }
}

/** Stops where the drive the copy goes to has not room for the store and the spare. */
function roomFor(copy) {
  let dir = dirname(copy);
  while (!existsSync(dir)) dir = dirname(dir);
  const store = [DATABASE_FILE, `${DATABASE_FILE}-wal`].reduce((sum, file) => sum + (existsSync(file) ? statSync(file).size : 0), 0);
  const { bavail, bsize } = statfsSync(dir);
  const free = testMode && env.ONEBROWSER_TEST_FREE_BYTES ? Number(env.ONEBROWSER_TEST_FREE_BYTES) : bavail * bsize;
  const mb = (bytes) => Math.ceil(bytes / 1024 ** 2);
  console.log(`   the drive it goes to has ${(free / 1024 ** 3).toFixed(1)} GB free`);
  if (free < store + SPARE_BYTES) stop(`4 store: ${dir} has ${mb(free)} MB free, and ${mb(store + SPARE_BYTES)} MB are needed (the store and 1 GB to spare): make room and run again`);
  const homeDrive = testMode && env.ONEBROWSER_TEST_OTHER_DRIVE ? false : statSync(dir).dev === statSync(HOME).dev;
  if (!homeDrive || free >= store + HOME_DRIVE_SPARE_BYTES) return;
  const left = `the copy would leave ${((free - store) / 1024 ** 3).toFixed(1)} GB free on the drive the home folder is on, under ${HOME_DRIVE_SPARE_BYTES / 1024 ** 3} GB`;
  if (!lowRoomAnyway) stop(`4 store: ${left}. Make room, or name a folder on another drive in backup_dir, and run again; --low-room-anyway goes on`);
  console.log(`   going on all the same (--low-room-anyway): ${left}`);
}

/** The store copied under another name, looked over, and only then given its own: a copy with that name is a whole one. */
function copyStore(copy) {
  const part = `${copy}.part`;
  const failed = (words) => {
    // This run's own half-made copy and what SQLite put beside it: nothing else.
    for (const file of [part, `${part}-journal`, `${part}-wal`, `${part}-shm`]) rmSync(file, { force: true });
    stop(`4 store: ${words}; nothing but the packages was changed`);
  };
  const made = ran(process.execPath, ["-e", COPY_JS, DATABASE_FILE, part], { timeout: COPY_WITHIN_MS, killSignal: "SIGKILL" });
  if (made.error?.code === "ETIMEDOUT") failed(`the copy was not made within ${COPY_WITHIN_MS / 1000} s and was given up: another program may be using the drive (a large copy, a backup). Look at what does, and run again`);
  if (made.status !== 0) failed(`the copy could not be made (${made.stdout.trim() || made.signal || `exit ${made.status}`})`);
  let found;
  try {
    const db = new DatabaseSync(part);
    found = db.prepare("PRAGMA quick_check").all();
    db.close();
  } catch (error) {
    failed(`the copy could not be read back (${error.message})`);
  }
  if (found.length !== 1 || found[0].quick_check !== "ok") failed("the copy does not pass quick_check");
  renameSync(part, copy);
}

/** Which of the copies beside `copy` stay, by the time in their names, and which are over the number: never `copy` itself or the one the way back needs. */
function releaseCopies(copy, keep, needed) {
  const dir = dirname(copy);
  const others = !existsSync(dir)
    ? []
    : readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && COPY_NAME.test(entry.name) && entry.name !== basename(copy))
        .map((entry) => entry.name)
        .sort((a, b) => (COPY_NAME.exec(a)[1] < COPY_NAME.exec(b)[1] ? 1 : -1));
  const stays = (name, index) => index < keep - 1 || join(dir, name) === needed;
  return { stay: others.filter(stays), go: others.filter((name, index) => !stays(name, index)) };
}

/** Deletes the copies over the number, once the new copy was made and checked and the new build runs. One that can't be deleted is named and holds nothing up. */
function removeOlderCopies(copy, keep, needed) {
  if (!existsSync(copy)) return;
  for (const name of releaseCopies(copy, keep, needed).go) {
    try {
      rmSync(join(dirname(copy), name));
      console.log(`   deleted ${name} (release_copies: ${keep})`);
    } catch (error) {
      console.log(`   ${name} could not be deleted: ${error.code ?? "error"}`);
    }
  }
}

/** The names of the settings that differ between two files, never a value. A list of entries with an `id` is gone through by id. */
async function differences(before, after) {
  const { parse } = await import("yaml");
  const gone = [];
  const added = [];
  const changed = [];
  const name = (key) => (/^[\w.-]{1,60}$/.test(key) ? key : "(a key)");
  const isMap = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const byId = (value) => Array.isArray(value) && value.length > 0 && value.every((entry) => isMap(entry) && typeof entry.id === "string") && Object.fromEntries(value.map((entry) => [entry.id, entry]));
  const walk = (a, b, path) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const [left, right] = isMap(a) && isMap(b) ? [a, b] : [byId(a), byId(b)];
    if (!left || !right) return void changed.push(path || "(the whole file)");
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])];
    const count = gone.length + added.length + changed.length;
    for (const key of keys) {
      const at = path ? `${path}.${name(key)}` : name(key);
      if (!Object.hasOwn(right, key)) gone.push(at);
      else if (!Object.hasOwn(left, key)) added.push(at);
      else walk(left[key], right[key], at);
    }
    // The same entries written in another order.
    if (gone.length + added.length + changed.length === count) changed.push(path || "(the order of the file's lines)");
  };
  try {
    walk(parse(readFileSync(before, "utf8")), parse(readFileSync(after, "utf8")), "");
  } catch {
    changed.push("(the files could not be compared: one is not YAML)");
  }
  return { gone, added, changed };
}

/** A copy of `from` in `to`'s place in one step, readable by the owner alone. */
function put(from, to) {
  // Not `.next`: that is the name a prepared file has.
  const next = `${to}.placing`;
  copyFileSync(from, next);
  chmodSync(next, 0o600);
  // The time goes with the words: a file put back is as old as it was, and no newer than a prepared one.
  const { atime, mtime } = statSync(from);
  utimesSync(next, atime, mtime);
  renameSync(next, to);
}

async function goBack() {
  if (!saved) stop(`no ${STATE}: no go-live to go back from`);
  const state = saved;
  const short = state.from.slice(0, 12);
  if (state.nothing && !force) stop(`the go-live of ${state.at} restarted nothing: there is nothing to go back from`);
  if (state.back && !force) stop(`the go-live of ${state.at} was already gone back from; --force does it again`);
  const current = read(join(RUN, "current", "BUILD")).trim();
  // `from` is where a --back that stopped halfway has already got to; `was`, where a go-live that was cut off had not yet left.
  const expected = [state.to, ...(state.going ? [state.from] : []), ...(state.confirmed ? [] : [state.was])];
  if (!expected.includes(current) && !force) stop(`run/current names ${current.slice(0, 12)}, not ${state.to.slice(0, 12)} which the go-live put: something was restarted since, and going back would undo that too. --force goes back to ${short} anyway`);
  console.log(`back to ${short}: the settings file of before, run/current, the restart. The packages and the store stay as they are (the old build runs with both).`);
  const now = await health();
  if (now && !force) {
    const token = read(join(HOME, ".config", "onebrowser", "token")).trim();
    let safety = null;
    try {
      safety = await (await fetch(`http://127.0.0.1:${PORT}/api/restart-safety`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })).json();
    } catch {
      // Said below.
    }
    if (safety?.safe !== true) stop(`the daemon is busy or cannot say (${(safety?.busy ?? ["no answer"]).join(", ")}); run again later, or with --force`);
  }
  const AGAIN = "; put it right and run --back again";
  if (!check) writeState({ ...state, going: true });
  // The settings: what is in place now is copied first, and what was edited since the go-live is named.
  const putFile = putInPlace(state);
  if (state.kept && existsSync(state.kept)) {
    if (read(LIVE) === read(state.kept)) console.log("settings: already as before");
    else {
      const found = putFile && existsSync(putFile) ? await differences(putFile, LIVE) : null;
      const edited = found && [...found.gone, ...found.added, ...found.changed];
      const aside = `${LIVE}.before-back-${stamp()}`;
      if (edited === null) console.log(`settings: the file in place now is copied to ${aside}`);
      else console.log(`settings: the file in place now is copied to ${aside}; ${edited.length ? `edited since the go-live and set aside: ${edited.join(", ")}` : "nothing was edited since the go-live"}`);
      if (!check) {
        try {
          copyFileSync(LIVE, aside, constants.COPYFILE_EXCL);
          chmodSync(aside, 0o600);
          put(state.kept, LIVE);
        } catch (error) {
          stop(`the settings file of before could not be put back (${error.code})${AGAIN}`);
        }
        console.log("settings: as before");
      }
    }
  } else if (putFile) stop(`the settings file of before is gone: ${state.kept}. The old build may refuse the one in place${AGAIN}`);
  else console.log("settings: the go-live did not change them");
  if (check) return console.log("checks passed; nothing was changed");
  const switched = ran("bash", [join(SCRIPTS, "snapshot.sh"), "--switch", state.from], { env: { ...env, ONEBROWSER_TREE: TREE } });
  if (switched.status !== 0) stop(`run/current could not be switched: ${switched.stderr.trim()}${AGAIN}`);
  console.log(`run/current: ${short}`);
  if (existsSync(DATABASE_FILE)) {
    // What the new build recorded as a recipe's identity means nothing to the old one, which would take every failed sign-in for a changed recipe's and type the credentials again.
    try {
      const db = new DatabaseSync(DATABASE_FILE);
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec("UPDATE sign_in_attempts SET recipe_identity = NULL");
      db.close();
    } catch (error) {
      stop(`the store could not be written (${error.message}); the settings and run/current are the old ones${AGAIN}`);
    }
    console.log("sign-in attempts: none is re-armed by the change of build");
  }
  if (!kickstart()) stop(`the supervisor refused the restart; run/current and the settings are the old ones, so the next restart runs the old build${AGAIN}`);
  for (let i = 0; i < Number(env.ONEBROWSER_CONFIRM_TRIES ?? 45); i++) {
    const after = await health();
    if (after && state.from.startsWith(after.build)) {
      writeState({ ...state, going: true, back: true });
      return console.log(`running ${after.build}`);
    }
    await new Promise((done) => setTimeout(done, 2000));
  }
  stop(`restarted, but health did not report ${short} within 90s; look at daemon.log${AGAIN}`);
}
