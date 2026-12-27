#!/usr/bin/env node
// Keeps the daemon running on Windows (card NU7), started at login by the entry scripts/install-windows.mjs writes, with no window. It is there once; "stop" over its pipe ends the
// daemon with everything it started, and then itself. A test names another file to keep, and a shorter wait.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { host } from "../src/host/index.ts";
import { AGAIN_MS, listen, pipeName } from "../src/host/windows-login.ts";
import { putAside } from "../src/log-size.ts";
import { DAEMON_LOG, DATA_DIR, LOG_DIR } from "../src/paths.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [kept = resolve(root, "src", "main.ts"), againMs = AGAIN_MS] = process.argv.slice(2);
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(LOG_DIR, { recursive: true });
let child = null;
let stopping = false;
const server = await listen(pipeName(DATA_DIR), () => {
  stopping = true;
  if (child) host.endTree(child.pid, "SIGTERM");
  else process.exit(0);
});
if (!server) process.exit(0); // One is there already.

const start = () => {
  if (stopping) process.exit(0);
  // Before each start; while it runs the daemon does it itself (src/logging.ts).
  putAside(DAEMON_LOG);
  const log = openSync(DAEMON_LOG, "a");
  child = spawn(process.execPath, [kept], { cwd: root, stdio: ["ignore", log, log], ...host.ownTree });
  closeSync(log);
  let over = false;
  const ended = () => {
    if (over) return;
    over = true;
    child = null;
    if (stopping) process.exit(0);
    setTimeout(start, Number(againMs));
  };
  child.once("error", ended);
  child.once("exit", ended);
};
start();
