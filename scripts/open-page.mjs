#!/usr/bin/env node
// Opens the computer's page signed in (docs/api.md, "a one-time code"). The daemon prints the line that runs this at each start, and the setup makes a
// command and an app menu entry that run it.
//   open-page.mjs [--config <file>] [--menu]                    --menu: run from the app menu, so a failure is shown and not only printed
//   open-page.mjs entries add <home> <prefix> <config> <service file, or none>   what the setup runs: write the command and the menu entry, only over its own
//   open-page.mjs entries remove <home> <prefix>                what its uninstall runs: take away its own
// The key is read from its file and sent only to a daemon that this account runs: another account could be listening on the port while onebrowser is
// stopped. Neither the key nor the code is printed or put on a command line: a Mac's opener gets the address on standard input, and xdg-open, which takes
// what it opens on its command line, gets the name of a file that holds it. What this starts: that opener, and on a Mac lsof to ask whose the port is.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { firstConfigText, lostConfig } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { BRIDGE_AUTH_FILE, CONFIG_FILE, PROFILE_ROOT, TOKEN_FILE } from "../src/paths.ts";
import { runWithin } from "../src/run-within.ts";

const CODE_MS = 60_000;

/** Whether what answers 127.0.0.1:<port> is this account's. A socket on that address wins over one on every address. */
export function oursFromProc(table, port, uid) {
  const hex = port.toString(16).toUpperCase().padStart(4, "0");
  const listening = table.split("\n").map((line) => line.trim().split(/\s+/)).filter((f) => f[3] === "0A" && f[1]?.endsWith(`:${hex}`));
  const exact = listening.filter((f) => f[1].startsWith("0100007F:"));
  const answering = exact.length > 0 ? exact : listening.filter((f) => /^0+:/.test(f[1]));
  return answering.length > 0 && answering.every((f) => Number(f[7]) === uid);
}

/** How long lsof is given: one stuck on a slow drive takes no signal, and is waited for no longer. */
const LSOF_MS = 5_000;

/** Whether this account's own program listens there; null where that couldn't be told in time. */
export async function ours(port, lsof) {
  const uid = process.getuid();
  try {
    if (process.platform === "linux") return oursFromProc(readFileSync("/proc/net/tcp", "utf8"), port, uid);
    // Without root, lsof lists this account's sockets and no others.
    return (await runWithin(lsof, ["-nP", "-a", "-u", String(uid), `-iTCP@127.0.0.1:${port}`, "-sTCP:LISTEN", "-t"], { timeout: LSOF_MS })).stdout.trim() !== "";
  } catch (error) {
    return error.killed ? null : false;
  }
}

/** The system's own, by its whole path: what answers it decides where the key goes. Another is named by a test alone, never by the environment. */
export const LSOF = "/usr/sbin/lsof";

/** How long an opener is given to fail. */
const OPENER_MS = 5_000;

/**
 * Starts xdg-open on `page`, and says whether it opened. Without a whole desktop environment it runs the browser itself and ends only when that is
 * closed, so one still running after a moment has opened it. It is in a group of its own: ending this program, or its window, doesn't end the browser.
 */
function opens(opener, page, ms) {
  return new Promise((done) => {
    const child = spawn(opener, [page], { stdio: "ignore", detached: true });
    const timer = setTimeout(() => done(true), ms);
    const ended = (opened) => {
      clearTimeout(timer);
      done(opened);
    };
    child.once("error", () => ended(false));
    child.once("exit", (code) => ended(code === 0));
    child.unref();
  });
}

/** Removes the page that holds the code once the code has run out, or at once if the person stops this program or closes its window. */
function goes(page, ms) {
  return new Promise((done) => {
    const stops = ["SIGINT", "SIGTERM", "SIGHUP"];
    const remove = () => {
      clearTimeout(timer);
      for (const signal of stops) process.off(signal, remove);
      rmSync(page, { force: true });
      done();
    };
    const timer = setTimeout(remove, ms);
    for (const signal of stops) process.on(signal, remove);
  });
}

/**
 * The port the settings name. Without a settings file the daemon runs on the first settings (card NU1) and writes none, so the port is theirs, but only
 * where the daemon itself starts on them: for the usual file, on a computer that shows no sign of having had another (src/main.ts). Else it throws.
 */
export function portIn(configFile, { usual = CONFIG_FILE, bridgeFile = BRIDGE_AUTH_FILE, profileRoot = PROFILE_ROOT } = {}) {
  let text;
  try {
    text = readFileSync(configFile, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error(`The settings file ${configFile} can't be read (${error.code}).`);
    if (resolve(configFile) !== usual) throw new Error(`There is no settings file at ${configFile}.`);
    const lost = lostConfig({ bridgeFile, profileRoot });
    if (lost !== null) throw new Error(`The settings file ${configFile} is missing, and this isn't a new computer (${lost}): put the old one back.`);
    text = firstConfigText();
  }
  try {
    return parseConfig(text, configFile).daemon.port;
  } catch {
    throw new Error(`The settings file ${configFile} has a mistake in it.`);
  }
}

/** Whether what answers there looks like onebrowser, asked without the key. That stops an accident (another program on the port, a forwarded one), not somebody who means to look like it. */
export async function looksLikeOurs(port) {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/api/health`, { redirect: "error", signal: AbortSignal.timeout(5000) });
    const said = answer.status === 200 ? await answer.json() : null;
    return said?.ok === true && typeof said.version === "string" && typeof said.build === "string" && typeof said.uptime_s === "number";
  } catch {
    return false;
  }
}

/** `say` takes the lines for the person; returns the exit code. */
export async function openPage({ configFile = CONFIG_FILE, tokenFile = TOKEN_FILE, env = process.env, platform = process.platform, keepMs = CODE_MS, openerMs = OPENER_MS, lsof = LSOF, say }) {
  let port;
  let token;
  try {
    token = readFileSync(tokenFile, "utf8").trim();
  } catch {
    say("onebrowser has not been started under this account yet: start it, then run this again.");
    return 1;
  }
  try {
    port = portIn(configFile);
  } catch (error) {
    say(`${error.message} So it isn't known where onebrowser answers, and the key was sent nowhere.`);
    return 1;
  }
  const address = `http://127.0.0.1:${port}/ui/`;
  const byHand = `The page is ${address} on this computer. It asks for a key: the one line in this file, to paste into the page: ${tokenFile}`;
  // On Windows nothing here can tell whose program holds the port, which is asked before the key is sent.
  if (platform === "win32") {
    say(byHand);
    return 1;
  }
  if (!(await ours(port, lsof))) {
    say("onebrowser is not running under this account: start it (onebrowser start, where its setup installed it), then run this again.");
    return 1;
  }
  if (!(await looksLikeOurs(port))) {
    say(`What answers on port ${port} doesn't look like onebrowser, or it didn't answer in time, so the key wasn't sent. If onebrowser has just been started, run this again in a moment.`);
    return 1;
  }
  let code;
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/api/sign-in/code`, { method: "POST", redirect: "error", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    if (answer.status === 201) code = (await answer.json()).code;
  } catch {
    // said below
  }
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]+$/.test(code)) {
    say(`It did not give a sign-in code. ${byHand}`);
    return 1;
  }
  const signed = `${address}#code=${code}`;
  let page;
  try {
    if (platform === "darwin") {
      // On standard input, so the code is on no command line.
      execFileSync(env.ONEBROWSER_SETUP_OPENER ?? "/usr/bin/osascript", [], { input: `open location "${signed}"\n`, stdio: ["pipe", "ignore", "ignore"], timeout: 30_000 });
    } else {
      if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
        say(`There is no desktop to open a browser on. ${byHand}`);
        return 1;
      }
      // Other accounts can read a command line. So xdg-open gets a file only this account can read, which sends the browser on; the file goes once
      // the code has run out. Not in a hidden folder: some packaged browsers cannot read those.
      page = join(env.HOME ?? homedir(), "onebrowser-sign-in.html");
      rmSync(page, { force: true });
      writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>onebrowser</title><script>location.replace("${signed}")</script>\n`, { mode: 0o600, flag: "wx" });
      if (!(await opens(env.ONEBROWSER_SETUP_OPENER ?? "xdg-open", page, openerMs))) {
        rmSync(page, { force: true });
        throw new Error("not opened");
      }
    }
  } catch {
    say(`No browser could be opened from here. ${byHand}`);
    return 1;
  }
  say("The page is open in your browser, signed in.");
  if (page) {
    say("Waiting a minute to remove the file it opened. Ctrl-C removes it now.");
    await goes(page, keepMs);
  }
  return 0;
}

/** An AppleScript string. */
const quoted = (text) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;

/** Shows the person what went wrong when there is no window to read it in: a Mac's dialog, else a notification, else a small page. Starts nothing else. */
export async function tell(message, { env = process.env, platform = process.platform, openerMs = OPENER_MS } = {}) {
  if (platform === "darwin") {
    execFileSync(env.ONEBROWSER_SETUP_OPENER ?? "/usr/bin/osascript", [], { input: `display dialog ${quoted(message)} with title "onebrowser" buttons {"OK"} default button "OK"\n`, stdio: ["pipe", "ignore", "ignore"] });
    return;
  }
  try {
    execFileSync(env.ONEBROWSER_SETUP_NOTIFY ?? "notify-send", ["onebrowser", message], { stdio: "ignore", timeout: 10_000 });
  } catch {
    const page = join(env.HOME ?? homedir(), "onebrowser-message.html");
    const escaped = message.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\n", "<br>");
    writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>onebrowser</title><p>${escaped}</p>\n`, { mode: 0o600 });
    await opens(env.ONEBROWSER_SETUP_OPENER ?? "xdg-open", page, openerMs);
  }
}

/** The app menu's way in: what would have been printed is shown where it didn't work. */
export async function fromMenu(options) {
  const lines = [];
  const code = await openPage({ ...options, say: (line) => lines.push(line) });
  if (code !== 0) await tell(lines.join("\n"), options);
  return code;
}

/* ---------- the command and the app menu entry ---------- */

const single = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
/** A quoted argument of a desktop entry's Exec line: escaped for the quotes, then every backslash once more for the file, and `%` for the line. */
const argument = (text) => `"${text.replace(/["`$\\]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%")}"`;
const xml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("--", "&#45;&#45;");

/** The line by which a file is known to be this installation's. */
const mark = (prefix) => `written by the onebrowser setup for ${prefix}`;

/** Where the three files are. The first of each pair's files carries the mark that says whose the whole is. */
function places(home, platform, env) {
  const command = join(home, ".local/bin/onebrowser");
  if (platform === "darwin") {
    const app = join(home, "Applications/onebrowser.app");
    return { command, app, program: join(app, "Contents/MacOS/onebrowser"), info: join(app, "Contents/Info.plist") };
  }
  // The two folders a person's menu entries may be in; a new one goes into the first.
  const named = home === env.HOME && env.XDG_DATA_HOME?.startsWith("/") ? [env.XDG_DATA_HOME] : [];
  return { command, desktops: [...new Set([...named, join(home, ".local/share")].map((data) => join(data, "applications/onebrowser.desktop")))] };
}

const there = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};
/** A plain file that carries this installation's mark. */
const mine = (path, prefix) => Boolean(there(path)?.isFile()) && readFileSync(path, "utf8").includes(`${mark(prefix)}\n`);

function put(path, text, mode) {
  mkdirSync(dirname(path), { recursive: true });
  // A name nobody's own file has: nothing beside the target is ever touched.
  const beside = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(beside, text, { flag: "wx" });
  chmodSync(beside, mode);
  renameSync(beside, path);
}

/** Writes the command and the menu entry. What is there already and is not this installation's stays as it is, and is named. */
export function addEntries({ home, prefix, config, service = "none", platform = process.platform, env = process.env, say }) {
  const at = places(home, platform, env);
  const node = join(prefix, "current/runtime/bin/node");
  const script = join(prefix, "current/app/scripts/open-page.mjs");
  // Paths through "current", which every update switches. A trial's own home is named; a person's own is their environment's.
  const own = home === env.HOME ? "" : `HOME=${single(home)} `;
  const run = `${own}exec ${single(node)} ${single(script)} --config ${single(config)}`;
  const act = `${own}exec ${single(node)} ${single(join(prefix, "current/app/scripts/start-stop.mjs"))} --prefix ${single(prefix)} --config ${single(config)} --service ${single(service)} "$@"`;
  const shell = (body) => `#!/bin/sh\n# ${mark(prefix)}\n${body}\n`;
  const kept = (path) => say(`${path} is there already and is not this installation's, so it is left as it is.`);

  if (there(at.command) && !mine(at.command, prefix)) kept(at.command);
  else put(at.command, shell(`case "\${1:-open}" in\n  open) ${run} ;;\n  start | stop | restart | help | --help | -h) ${act} ;;\n  *) echo "usage: onebrowser [open | start | stop | restart | help]" >&2; exit 2 ;;\nesac`), 0o755);

  if (platform === "darwin") {
    if (there(at.app) && !mine(at.program, prefix)) kept(at.app);
    else {
      put(at.program, shell(`${run} --menu`), 0o755);
      put(
        at.info,
        `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${xml(mark(prefix))} -->\n<plist version="1.0"><dict>\n  <key>CFBundleName</key><string>onebrowser</string>\n  <key>CFBundleIdentifier</key><string>app.onebrowser.open</string>\n  <key>CFBundlePackageType</key><string>APPL</string>\n  <key>CFBundleExecutable</key><string>onebrowser</string>\n  <key>LSUIElement</key><true/>\n  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>\n</dict></plist>\n`,
        0o644,
      );
    }
    return;
  }
  // Where this installation's entry already is, it is written again there.
  const ours = at.desktops.filter((path) => mine(path, prefix));
  if (ours.length === 0 && there(at.desktops[0])) return kept(at.desktops[0]);
  // A menu hides an entry whose program's own path holds a `%`, and shows it when `env` stands in front.
  const first = own ? ["env", `HOME=${home}`] : node.includes("%") ? ["env"] : [];
  const exec = [...first, node, script, "--config", config, "--menu"].map(argument).join(" ");
  const entry = `# ${mark(prefix)}\n[Desktop Entry]\nType=Application\nName=onebrowser\nComment=Open onebrowser's page, signed in\nExec=${exec}\nTerminal=false\nCategories=Network;\n`;
  for (const path of ours.length > 0 ? ours : [at.desktops[0]]) put(path, entry, 0o644);
}

/** Takes away this installation's own, and nothing else. */
export function removeEntries({ home, prefix, platform = process.platform, env = process.env }) {
  const at = places(home, platform, env);
  if (mine(at.command, prefix)) rmSync(at.command);
  if (platform !== "darwin") {
    for (const path of at.desktops) if (mine(path, prefix)) rmSync(path);
    return;
  }
  if (!mine(at.program, prefix)) return;
  rmSync(at.info, { force: true });
  rmSync(at.program);
  // Only where nothing else is in them.
  for (const folder of [dirname(at.program), dirname(at.info), at.app]) {
    try {
      rmdirSync(folder);
    } catch {
      return;
    }
  }
}

// Through the "current" link too: the module is known by its real path.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const say = (line) => process.stdout.write(`${line}\n`);
  if (args[0] === "entries" && args[1] === "add" && (args.length === 5 || args.length === 6)) {
    addEntries({ home: args[2], prefix: args[3], config: args[4], service: args[5], say });
  } else if (args[0] === "entries" && args[1] === "remove" && args.length === 4) {
    removeEntries({ home: args[2], prefix: args[3] });
  } else {
    const menu = args.at(-1) === "--menu";
    const rest = menu ? args.slice(0, -1) : args;
    if (rest.length !== 0 && !(rest.length === 2 && rest[0] === "--config")) {
      process.stderr.write("usage: open-page.mjs [--config <file>] [--menu]\n");
      process.exit(2);
    }
    const options = rest.length ? { configFile: resolve(rest[1]) } : {};
    process.exit(menu ? await fromMenu(options) : await openPage({ ...options, say }));
  }
}
