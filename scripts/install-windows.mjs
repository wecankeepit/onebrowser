#!/usr/bin/env node
// Makes onebrowser start at login on Windows, for this person, without administrator rights (card NU7), the twin of install.sh and install-systemd.sh.
//   node scripts\\install-windows.mjs              for now says that Windows isn't supported yet and stops; past that line it writes the first settings where there are none, adds the entry, starts it, and waits until it answers
//   node scripts\\install-windows.mjs --uninstall  stops it and removes the entry; settings, data and logs stay
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfigFile } from "../src/config/load.ts";
import { addToLogin, askToStop, pipeName, powershell, removeFromLogin, runValue, startCommand } from "../src/host/windows-login.ts";
import { otherWindowsAccounts } from "../src/host/windows-accounts.ts";
import { realTools } from "../src/host/windows.ts";
import { CONFIG_FILE, DATA_DIR, LOG_DIR, TOKEN_FILE } from "../src/paths.ts";
import { runWithin } from "../src/run-within.ts";

const say = (words) => process.stdout.write(`${words}\n`);
const die = (words) => {
  process.stderr.write(`install-windows: ${words}\n`);
  process.exit(1);
};
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (process.platform !== "win32") die("this is for Windows; on macOS use scripts/install.sh, on Linux scripts/install-systemd.sh.");
if (Number(process.versions.node.split(".")[0]) < 24) die(`Node ${process.versions.node} is too old; onebrowser needs 24 or newer.`);

if (process.argv.includes("--uninstall")) {
  const stopped = await askToStop(pipeName(DATA_DIR));
  removeFromLogin(realTools);
  say(`${stopped ? "Stopped onebrowser. " : ""}It no longer starts at login. Your settings (${CONFIG_FILE}) and data (${DATA_DIR}) are still there.`);
  process.exit(0);
}

// Card lw-windows-count: the count below is written and has not been seen to be right on a real Windows. Until it has, this stops here; then the line goes.
die("Windows isn't supported yet, because onebrowser can't tell there whether somebody else has an account on this computer and could get at it, so nothing was changed.");

let others = null;
try {
  others = await otherWindowsAccounts(async (file, args, timeout) => (await runWithin(file, args, { timeout, windowsHide: true })).stdout);
} catch {
  // said below
}
if (others !== 0 && !process.argv.includes("--other-accounts-ok")) {
  die(`${others === null ? "this computer's accounts couldn't be counted, so others may have one" : `this computer has other accounts (${others})`}. Somebody signed in to one could get at onebrowser's sign-ins and at what is typed to it, so nothing was changed. To install all the same, run this again with --other-accounts-ok.`);
}

const node = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", windowsHide: true });
if (!existsSync(CONFIG_FILE)) {
  const first = node("scripts/first-config.mjs", CONFIG_FILE);
  if (first.status !== 0) die(`no settings at ${CONFIG_FILE}, and none were written: ${first.stderr.trim()}`);
}
const checked = node("scripts/check-node-config.mjs", CONFIG_FILE);
if (checked.status !== 0) die(`${CONFIG_FILE} can't be used on this computer:\n${checked.stderr.trim() || checked.stdout.trim()}`);
const { config } = await loadConfigFile(CONFIG_FILE);
const address = `http://127.0.0.1:${config.daemon.port}`;
const answers = async () => (await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(2_000) }).catch(() => null))?.ok === true;
if (await answers()) die(`something answers at ${address} already. If it is onebrowser, run this with --uninstall first.`);

const keeper = resolve(root, "scripts", "windows-start.mjs");
try {
  addToLogin(realTools, runValue(process.execPath, keeper));
} catch (error) {
  die(error.message);
}
if (powershell(realTools, startCommand(process.execPath, keeper)) === null) die("it will start at your next login, and couldn't be started now.");
for (let i = 0; i < 60 && !(await answers()); i++) await new Promise((done) => setTimeout(done, 500));
if (!(await answers())) die(`it doesn't answer yet; its log is in ${LOG_DIR}`);
say(`onebrowser is running and starts at each login.\n  page   ${address}/ui/\n  token  in ${TOKEN_FILE}\n  data   ${DATA_DIR}`);
