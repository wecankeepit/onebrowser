/**
 * A hand check that the WHOLE daemon (role unset) starts on this machine, from a scratch config, and stops cleanly (card L3a). It touches nothing real:
 * a temporary folder holds the data directory, the cache, the log, a fake HOME (so the token and every other file under ~/.config/onebrowser are
 * scratch), and the config; the API listens on 127.0.0.1 only, on a port you can name; the only profile is `anon`; nothing is paired, no client queue is
 * listened to, no real site or service is asked (src/config/scratch.ts says what the config leaves out, and `assertScratchSafe` refuses a config that
 * has anything else, before it is written and again as it is read back). The daemon runs beside the machine's live daemon and disturbs neither.
 *
 *   node scripts/full-start-hand-check.mjs [--dry] [--port N] [--headless | --headed] [--binary PATH] [--with-bridge-stub]
 *
 * Headed when WAYLAND_DISPLAY or DISPLAY is set (as the daemon runs Chrome, so a window opens on that display), else headless (the config's
 * `chrome_headless`); `--headless` or `--headed` overrides, and the step `mode` says which was used. `--dry` writes and checks the config, prints
 * the Chrome it would run and the environment names it would pass, and starts nothing. Refuses macOS: the mini's live profiles hold the debugging
 * ports this picks from. `--with-bridge-stub` (card L3c) adds a `seats` block with `scheduled_readings: false` and a bridge of made-up project and key
 * (src/config/scratch.ts BRIDGE_STUB; the scratch HOME holds no identity file, so the bridge returns before it asks anything): the steps `no_seat_folder_row`
 * and `no_seat_reading` then show a node with a bridge-only block records no folder row and reads no seat. Steps print as JSON lines; the exit code is 0 only if every step passed. The scratch folder is removed at the end.
 *
 * The daemon's environment is an allow-list: PATH, LANG, TZ, a fake HOME, the four ONEBROWSER_* paths below, and, for a headed Chrome only, the display
 * names (WAYLAND_DISPLAY, DISPLAY, XAUTHORITY, XDG_RUNTIME_DIR, which Chrome needs to find the display's socket and which no daemon path reads). Never the
 * real ONEBROWSER_* names, XDG_DATA_HOME, XDG_CONFIG_HOME, XDG_CACHE_HOME, a secret or a key.
 */
import { spawn, execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { findChrome } from "../src/chrome/binary.ts";
import { parseConfig } from "../src/config/load.ts";
import { assertScratchSafe, buildScratchConfig } from "../src/config/scratch.ts";
import { CDP_PORT_MAX, CDP_PORT_MIN } from "../src/paths.ts";
import { findStaleChrome, profilePids } from "../src/chrome/stale.ts";

const run = promisify(execFile);
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};
const say = (step, ok, detail = {}) => console.log(JSON.stringify({ step, ok, ...detail }));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = false;
const check = (step, ok, detail) => {
  say(step, ok, detail);
  if (!ok) failed = true;
  return ok;
};

if (process.platform === "darwin") {
  say("platform", false, { why: "this is for a Linux node; the mini's live profiles hold the debugging ports this picks from, and nothing here is for the mini" });
  process.exit(2);
}

const REPO = resolve(import.meta.dirname, "..");
const display = Boolean(process.env.WAYLAND_DISPLAY || process.env.DISPLAY);
const headless = flag("--headless") ? true : flag("--headed") ? false : !display;
const mode = headless ? "headless" : "headed";
const bridgeStub = flag("--with-bridge-stub");

/** Whether nothing listens on 127.0.0.1:port. */
const free = (port) =>
  new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });
/** Whether something accepts a connection on 127.0.0.1:port. */
const open = (port) =>
  new Promise((done) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => (socket.destroy(), done(true)));
    socket.once("error", () => done(false));
  });
const firstFree = async (from, to, not = []) => {
  for (let port = from; port <= to; port++) if (!not.includes(port) && (await free(port))) return port;
  return null;
};

const binary = findChrome(value("--binary"));
const apiPort = value("--port") ? Number(value("--port")) : await firstFree(7711, 7799);
const cdpPort = await firstFree(CDP_PORT_MIN, CDP_PORT_MAX, [apiPort]);
if (!apiPort || !cdpPort || !(await free(apiPort))) {
  say("ports", false, { apiPort, cdpPort, why: "no free port for the API or the anon profile's debugging port" });
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), "onebrowser-full-start-"));
const home = join(scratch, "home");
const data = join(scratch, "data");
const cache = join(scratch, "cache");
const logs = join(scratch, "logs");
for (const dir of [home, data, cache, logs]) mkdirSync(dir, { recursive: true });
const configFile = join(scratch, "profiles.yaml");
const tokenFile = join(home, ".config", "onebrowser", "token");
let child = null;

const finish = async () => {
  if (child && child.exitCode === null) {
    child.kill("SIGKILL");
    await sleep(500);
  }
  // Whatever Chrome is left on the scratch profile root is this check's own: ended, not left behind.
  const left = await profilePids(join(data, "profiles", "anon")).catch(() => []);
  for (const pid of left) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  rmSync(scratch, { recursive: true, force: true });
  say("scratch_removed", true);
  say("done", !failed);
  process.exit(failed ? 1 : 0);
};

try {
  const config = buildScratchConfig({ port: apiPort, cdpPort, headless, bridgeStub });
  assertScratchSafe(config);
  // JSON is YAML; the daemon's loader reads it as it reads any config.
  writeFileSync(configFile, JSON.stringify(config, null, 2) + "\n");
  const back = JSON.parse(readFileSync(configFile, "utf8"));
  assertScratchSafe(back);
  const parsed = parseConfig(readFileSync(configFile, "utf8"), configFile);
  check("config", parsed.profiles.length === 1 && parsed.profiles[0].id === "anon" && parsed.role === null, { file: configFile, profiles: parsed.profiles.map((p) => p.id), apiPort, cdpPort, node: parsed.node, headless: parsed.chrome_headless });
  say("mode", true, { mode, display, binary });

  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    ONEBROWSER_DATA_DIR: data,
    ONEBROWSER_CACHE_DIR: cache,
    ONEBROWSER_LOG_DIR: logs,
    // A parent that does not exist: the store's daily copy is skipped, never made.
    ONEBROWSER_BACKUP_DIR: join(scratch, "no-such-drive", "backup"),
  };
  for (const name of ["LANG", "TZ"]) if (process.env[name]) env[name] = process.env[name];
  if (!headless) for (const name of ["WAYLAND_DISPLAY", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR"]) if (process.env[name]) env[name] = process.env[name];
  say("environment", true, { names: Object.keys(env).sort() });
  if (flag("--dry")) {
    say("dry", true, { command: ["node", "src/main.ts", "--config", configFile], note: "nothing was started" });
    await finish();
  }

  // stdout is a file, as under launchd or systemd: the daemon then writes LOG_DIR/daemon.log itself.
  const out = join(scratch, "stdout.txt");
  writeFileSync(out, "");
  const fd = openSync(out, "a");
  child = spawn(process.execPath, ["src/main.ts", "--config", configFile], { cwd: REPO, env, stdio: ["ignore", fd, fd] });
  let exitedEarly = null;
  child.once("exit", (code, signal) => (exitedEarly = { code, signal }));
  say("started", true, { pid: child.pid });
  const tail = () => {
    try {
      return readFileSync(join(logs, "daemon.log"), "utf8").split("\n").filter(Boolean).slice(-8).map((l) => l.slice(0, 300));
    } catch {
      return readFileSync(out, "utf8").split("\n").filter(Boolean).slice(-8).map((l) => l.slice(0, 300));
    }
  };

  const api = async (path) => {
    const token = readFileSync(tokenFile, "utf8").trim();
    const response = await fetch(`http://127.0.0.1:${apiPort}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };

  let healthy = null;
  for (let i = 0; i < 120 && !exitedEarly; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${apiPort}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        healthy = await response.json();
        break;
      }
    } catch {}
    await sleep(500);
  }
  if (!check("health", healthy?.ok === true, healthy ? { version: healthy.version, build: healthy.build } : { exited: exitedEarly, log: tail() })) await finish();

  // anon up, and its Chrome found by the daemon's own finder.
  let anon = null;
  for (let i = 0; i < 180 && !exitedEarly; i++) {
    const status = (await api("/api/status").catch(() => null))?.body;
    anon = status?.profiles?.find((p) => p.id === "anon") ?? null;
    if (anon?.state === "running" && anon.pid) break;
    await sleep(500);
  }
  const profiles = (await api("/api/status").catch(() => null))?.body?.profiles ?? [];
  check("profiles", profiles.length === 1 && profiles[0].id === "anon", { ids: profiles.map((p) => p.id) });
  const pids = await profilePids(join(data, "profiles", "anon"));
  check("anon_up", anon?.state === "running" && Boolean(anon?.pid) && pids.length > 0, { state: anon?.state ?? null, pid: anon?.pid ?? null, cdp_port: anon?.cdp_port ?? null, chrome_processes: pids.length, ...(anon?.state === "running" ? {} : { log: tail() }) });

  // Let the first timers fire (a minute's tick, the 5 s and 30 s starts), then look.
  await sleep(35_000);
  const events = (await api("/api/events?limit=500").catch(() => null))?.body?.events ?? [];
  const byType = {};
  for (const e of events) byType[e.type] = (byType[e.type] ?? 0) + 1;
  const byLevel = {};
  for (const e of events) byLevel[e.level] = (byLevel[e.level] ?? 0) + 1;
  say("events", true, { total: events.length, byLevel, byType });
  const errors = events.filter((e) => e.level === "error").map((e) => ({ type: e.type, msg: String(e.msg).slice(0, 200) }));
  check("no_error_events", errors.length === 0, { errors });
  // Event types the switched-off parts would write; none should appear in this start.
  const absent = events.filter((e) => /^(bridge|payments|bmoretgif|frontpage|front_page|program|programs|seat|consumer|googlong|vtour|keepalive\.visit)/.test(e.type)).map((e) => e.type);
  check("switched_off_parts_silent", absent.length === 0, { types: [...new Set(absent)] });
  if (bridgeStub) {
    // The folder probe is a Mac's (card L3c) and a bridge-only seats block reads nothing: no attention row for a seat folder, no seat event.
    const attention = (await api("/api/status").catch(() => null))?.body?.attention ?? [];
    const folderRows = attention.filter((item) => String(item.id).startsWith("seat:folder:")).map((item) => item.id);
    check("no_seat_folder_row", folderRows.length === 0, { rows: folderRows, attention_total: attention.length });
    const seatEvents = events.filter((e) => /^seat\./.test(e.type)).map((e) => e.type);
    check("no_seat_reading", seatEvents.length === 0, { types: [...new Set(seatEvents)] });
  }

  // The daemon's own sockets: none to an address that is not this machine. Chrome's own are listed, not judged (its background traffic is the
  // browser's, and the daemon passes it no flag that would stop it).
  const loopback = (peer) => /^(127\.|\[::1\]|::1|\[::ffff:127\.|\*|\[::\]|0\.0\.0\.0)/.test(peer);
  const sockets = async (pidSet) => {
    // Every TCP socket in every state, with its process (the listener included, which is what proves the look sees the daemon at all).
    const { stdout } = await run("ss", ["-tanpH"], { maxBuffer: 8 * 1024 * 1024 }).catch(() => ({ stdout: "" }));
    const rows = [];
    for (const line of stdout.split("\n")) {
      const match = /pid=(\d+)/.exec(line);
      if (!match || !pidSet.has(Number(match[1]))) continue;
      const cols = line.trim().split(/\s+/);
      rows.push({ pid: Number(match[1]), peer: cols[4] ?? "" });
    }
    return rows;
  };
  const daemon = await sockets(new Set([child.pid]));
  const outside = daemon.filter((r) => !loopback(r.peer));
  // At least the API's own listener must be seen, or the look (ss missing, or not allowed to name processes) proved nothing.
  check("daemon_no_outbound", daemon.length > 0 && outside.length === 0, { sockets: daemon.length, outside: outside.map((r) => r.peer), ...(daemon.length === 0 ? { why: "ss did not show the daemon's own listener, so this look proves nothing" } : {}) });
  const chromeSockets = (await sockets(new Set(pids))).filter((r) => !loopback(r.peer));
  say("chrome_outbound_info", true, { count: chromeSockets.length, peers: [...new Set(chromeSockets.map((r) => r.peer.replace(/:\d+$/, "")))].slice(0, 10), note: "the browser's own; not judged here" });

  // Stop it as a service manager does: SIGTERM, then nothing left.
  const stopped = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal })));
  child.kill("SIGTERM");
  const result = await Promise.race([stopped, sleep(40_000).then(() => null)]);
  check("stopped_cleanly", result !== null && result.code === 0, { result, ...(result === null ? { log: tail() } : {}) });
  await sleep(1500);
  const left = await profilePids(join(data, "profiles", "anon"));
  check("no_chrome_left", left.length === 0 && (await findStaleChrome(join(data, "profiles"))).length === 0, { pids: left });
  check("ports_closed", !(await open(apiPort)) && !(await open(cdpPort)), { apiPort, cdpPort });
} catch (error) {
  check("error", false, { message: String(error?.message ?? error).slice(0, 400) });
}
await finish();
