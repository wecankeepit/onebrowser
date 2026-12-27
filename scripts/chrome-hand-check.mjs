/**
 * A hand check of the daemon's own Chrome launch, find and stop on this machine (card L1), against a page this script serves on 127.0.0.1.
 * It uses the daemon's own pieces and passes Chrome the daemon's own arguments (`chromeArgs`, nothing added): `findChrome`, `launchChrome`,
 * `findBrowserPid`, `profilePids` and `findStaleChrome`. A scratch profile in a temporary folder outside the profile root, a debugging port
 * you name, no real site, no sign-in, nothing from the live config or store. It does not touch the daemon.
 *
 *   node scripts/chrome-hand-check.mjs [--dry] [--binary PATH] [--port N] [--headless]
 *
 * `--dry` starts nothing: it prints the Chrome it would run and the arguments, and nothing more. `--headless` is the daemon's own headless
 * option (the end-to-end suite uses it) for a session with no display; without it Chrome is headed, as the daemon runs it.
 * Run it only where it is meant to be run: a machine whose own Chrome is not the owner's open browser. The steps print as JSON lines; the
 * exit code is 0 only if every step passed.
 */
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome } from "../src/chrome/binary.ts";
import { waitForCdp } from "../src/chrome/cdp.ts";
import { chromeArgs } from "../src/chrome/flags.ts";
import { findBrowserPid, launchChrome } from "../src/chrome/launch.ts";
import { seedProfilePreferences } from "../src/chrome/preferences.ts";
import { findStaleChrome, profilePids } from "../src/chrome/stale.ts";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};
const port = Number(value("--port") ?? 9477);
const headless = flag("--headless");
const say = (step, ok, detail = {}) => console.log(JSON.stringify({ step, ok, ...detail }));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const binary = findChrome(value("--binary"));
const scratch = mkdtempSync(join(tmpdir(), "onebrowser-chrome-check-"));
const userDataDir = join(scratch, "profile");
const cacheDir = join(scratch, "cache");
mkdirSync(userDataDir, { recursive: true });
const args = chromeArgs({ userDataDir, cacheDir, cdpPort: port, headless, readsHttp: true });
say("binary", true, { binary, platform: process.platform, headless, args });
if (flag("--dry")) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(0);
}

let failed = false;
const check = (step, ok, detail) => {
  say(step, ok, detail);
  if (!ok) failed = true;
  return ok;
};

const page = createServer((request, response) => {
  response.setHeader("content-type", "text/html");
  response.end("<!doctype html><title>l1 fixture</title><p>onebrowser chrome hand check</p>");
});
await new Promise((resolve) => page.listen(0, "127.0.0.1", resolve));
const pageUrl = `http://127.0.0.1:${page.address().port}/`;

let proc = null;
try {
  seedProfilePreferences(userDataDir);
  proc = launchChrome({ binary, args, userDataDir, headless });
  let exited = null;
  proc.onExit((code, signal, how) => (exited = { code, signal, how: how ?? "reported" }));
  proc.onError((error) => say("process_error", false, { message: error.message }));
  await proc.whenReady();
  check("launched", proc.pid !== null, { mode: proc.mode, pid: proc.pid });

  const version = await waitForCdp(port, { timeoutMs: 30_000 });
  check("cdp_answers", typeof version.Browser === "string", { browser: version.Browser });

  const opened = await fetch(`http://127.0.0.1:${port}/json/new?${pageUrl}`, { method: "PUT" });
  let title = null;
  for (let i = 0; i < 40 && title !== "l1 fixture"; i++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    title = list.find((t) => t.url === pageUrl)?.title ?? null;
    if (title !== "l1 fixture") await sleep(250);
  }
  check("fixture_page_loaded", title === "l1 fixture", { opened: opened.status, title });

  const found = await findBrowserPid(userDataDir);
  check("browser_pid_found", found !== null && found === proc.pid, { found, spawned: proc.pid });
  const all = await profilePids(userDataDir);
  check("profile_processes_listed", all.length >= 1 && all.includes(proc.pid), { count: all.length });
  const stale = await findStaleChrome(scratch);
  check("stale_scan_sees_it", stale.some((s) => s.pid === proc.pid), { count: stale.length });

  proc.kill("SIGTERM");
  for (let i = 0; i < 60 && exited === null; i++) await sleep(250);
  check("stopped_by_sigterm", exited !== null, exited ?? { waited_s: 15 });
  if (exited === null) proc.kill("SIGKILL");
  await sleep(1500);
  check("none_left", (await findBrowserPid(userDataDir)) === null && (await profilePids(userDataDir)).length === 0, {});
} catch (error) {
  check("error", false, { message: error.message });
  proc?.kill("SIGKILL");
} finally {
  proc?.release();
  page.close();
  await sleep(500);
  rmSync(scratch, { recursive: true, force: true });
}
say("done", !failed);
process.exit(failed ? 1 : 0);
