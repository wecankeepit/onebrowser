/**
 * `onebrowser start`, `stop` and `restart` (scripts/start-stop.mjs), on both kinds of service. The system's launchctl and systemctl are stand-ins that note what
 * they are asked and keep "up" and "at login" in files; the daemon is a small server in this process that answers only while its service is up.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a script, run by node as it is
import { HELP, inWords, startStop } from "../scripts/start-stop.mjs";
import { firstConfigText } from "../src/config/first.ts";
import { scriptEnv } from "./script-env.ts";

let root: string;
let prefix: string;
let service: string;
let server: Server;
let port: number;
let busy: string[] | null;
let keys: (string | undefined)[];
let asked: string[];
const at = (name: string) => join(root, name);
const has = (name: string) => existsSync(at(name));
const calls = () => (has("calls") ? readFileSync(at("calls"), "utf8").trim().split("\n") : []);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "onebrowser-start-stop-"));
  prefix = join(root, "data dir/app");
  mkdirSync(join(prefix, "current"), { recursive: true });
  writeFileSync(join(prefix, ".made-by-onebrowser-setup"), "");
  busy = [];
  keys = [];
  asked = [];
  server = createServer((request, response) => {
    asked.push(request.url!);
    if (request.url === "/api/health") {
      response.statusCode = has("up") && !has("silent") ? 200 : 503;
      return response.end(JSON.stringify({ ok: true, version: "0.1.0", build: "abcdef0", uptime_s: 3 }));
    }
    keys.push(request.headers.authorization);
    response.end(busy === null ? "?" : JSON.stringify({ safe: busy.length === 0, busy }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  writeFileSync(at("profiles.yaml"), firstConfigText("new-computer").replace(/^( +port:) \d+/m, `$1 ${port}`));
  writeFileSync(at("token"), "the-key\n");
  const stand = (name: string, body: string) => writeFileSync(at(name), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${at("calls")}'\n${body}\n`, { mode: 0o755 });
  const program = `$(cat '${at("program")}')`;
  writeFileSync(at("program"), `${prefix}/current/runtime/bin/node`);
  stand("launchctl", `case "$1" in
    print) [ -f '${at("up")}' ] || exit 113; printf '\\tstate = running\\n\\tprogram = %s\\n' "${program}" ;;
    disable) rm -f '${at("login")}' ;;
    enable) : >'${at("login")}' ;;
    bootout) [ -f '${at("stays")}' ] || rm -f '${at("up")}' ;;
    bootstrap) [ -f '${at("login")}' ] && [ ! -f '${at("up")}' ] || exit 5; : >'${at("up")}' ;;
  esac`);
  stand("systemctl", `case "$2" in
    show) if [ -f '${at("up")}' ]; then echo ActiveState=active; else echo ActiveState=inactive; fi; echo "ExecStart={ path=${program} ; argv[]=x ; ignore_errors=no }" ;;
    disable) rm -f '${at("login")}' ;;
    enable) : >'${at("login")}' ;;
    stop) [ -f '${at("stays")}' ] || rm -f '${at("up")}' ;;
    start) : >'${at("up")}' ;;
  esac`);
  // On a Mac this is who holds the port; elsewhere /proc says it.
  stand("lsof", "echo 4242");
  service = at("app.onebrowser.daemon.plist");
  writeFileSync(service, `<string>${prefix}/current/runtime/bin/node</string>\n<key>StandardOutPath</key><string>${at("logs")}/daemon.log</string>\n`);
  for (const name of ["up", "login"]) writeFileSync(at(name), "");
});
afterEach(async () => {
  await new Promise((done) => (server.closeAllConnections(), server.close(done)));
  rmSync(root, { recursive: true, force: true });
});

const run = async (platform: string, command: string, over: Record<string, unknown> = {}) => {
  const said: string[] = [];
  const code = await startStop(command, {
    prefix, service, configFile: at("profiles.yaml"), tokenFile: at("token"), platform, lsof: at("lsof"), say: (line: string) => said.push(line),
    tools: { launchctl: at("launchctl"), systemctl: at("systemctl"), uid: 501, wait: 5 }, answerMs: 300, stopMs: 300, everyMs: 10, ...over,
  });
  return { code, said: said.join("\n") };
};
/** What the system was told to do, its questions left out. */
const did = () => calls().filter((line) => !/^print |^--user show|^-nP/.test(line));

describe.skipIf(process.platform === "win32").each(["darwin", "linux"])("on %s", (platform) => {
  const mac = platform === "darwin";
  const target = "gui/501/app.onebrowser.daemon";
  const unit = "app.onebrowser.daemon.plist";

  it("stop holds past the next login, and start takes that back", async () => {
    const stopped = await run(platform, "stop");
    expect(stopped).toMatchObject({ code: 0, said: "onebrowser is stopped.\nIt stays off, also after you log out or restart the computer, until: onebrowser start" });
    expect([has("up"), has("login")]).toEqual([false, false]);
    expect(did()).toEqual(mac ? [`disable ${target}`, `bootout ${target}`] : [`--user disable ${unit}`, `--user stop ${unit}`]);
    expect((await run(platform, "stop")).said).toContain("onebrowser wasn't running.");

    rmSync(at("calls"));
    const started = await run(platform, "start");
    expect(started).toMatchObject({ code: 0, said: "onebrowser is running, and starts at each login. To open its page: onebrowser" });
    expect([has("up"), has("login")]).toEqual([true, true]);
    expect(did()).toEqual(mac ? [`enable ${target}`, `bootstrap gui/501 ${service}`] : [`--user enable ${unit}`, `--user start ${unit}`]);
    expect((await run(platform, "start")).said).toContain("is running already");
  });

  it("start puts back a login start that was switched off alone", async () => {
    rmSync(at("login"));
    expect((await run(platform, "start")).code).toBe(0);
    expect(has("login")).toBe(true);
  });

  it("restart asks first, says what is running in plain words, and does it anyway when told", async () => {
    busy = ["program turn codex (196s)", "program request (12s)"];
    const left = await run(platform, "restart");
    expect(left.code).toBe(1);
    expect(left.said).toContain("  - an answer from codex, for 3 min\n  - a question from the service it is paired with, for 12 s\n");
    expect(left.said).toContain("onebrowser restart --anyway");
    expect(did()).toEqual([]);
    expect(keys).toEqual(["Bearer the-key"]);
    expect(asked).toContain("/api/restart-safety?waiting=1");

    expect(await run(platform, "restart", { anyway: true })).toMatchObject({ code: 0, said: expect.stringContaining("is running again") });
    expect(did().filter((line) => /^bootout|^--user stop/.test(line))).toHaveLength(1);
    // A restart never switches the login start off.
    expect(did().some((line) => line.includes("disable"))).toBe(false);
    expect([has("up"), has("login")]).toEqual([true, true]);
  });

  it("restart goes ahead where nothing is running, and starts it where it was off", async () => {
    expect((await run(platform, "restart")).code).toBe(0);
    await run(platform, "stop");
    expect(await run(platform, "restart")).toMatchObject({ code: 0, said: expect.stringContaining("is running, and starts at each login") });
  });

  it("restart leaves one that doesn't say what it is doing, and sends the key to nothing that doesn't look like onebrowser", async () => {
    busy = null;
    expect((await run(platform, "restart")).said).toContain("doesn't say whether it is working on something");
    keys = [];
    writeFileSync(at("silent"), "");
    expect((await run(platform, "restart")).said).toContain("doesn't say whether it is working on something");
    expect(keys).toEqual([]);
    expect(did()).toEqual([]);
  });

  it("stop doesn't wait for what is running, and names what it broke off", async () => {
    busy = ["reading claude.ai (30s)", "something finished 10s ago"];
    expect(await run(platform, "stop")).toMatchObject({ code: 0, said: expect.stringContaining("Broken off: reading claude.ai, for 30 s.\n") });
    // Only a restart asks the daemon to begin nothing new.
    expect(asked).toContain("/api/restart-safety");
  });

  it("touches no service whose program isn't this installation's, nor one it can't tell of", async () => {
    for (const program of ["/usr/bin/node", `${prefix}-2/current/runtime/bin/node`]) {
      writeFileSync(at("program"), program);
      for (const command of ["start", "stop", "restart"]) expect(await run(platform, command), command).toMatchObject({ code: 1, said: expect.stringContaining("another program than this installation's") });
    }
    expect(did()).toEqual([]);
  });

  it("refuses where an onebrowser runs that this setup didn't start", async () => {
    // The service is off, and yet the port answers: a daemon from a snapshot.
    const off = mac ? "exit 113" : `echo ActiveState=inactive; echo "ExecStart={ path=${prefix}/current/runtime/bin/node ; x }"`;
    writeFileSync(at(mac ? "launchctl" : "systemctl"), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${at("calls")}'\n${off}\n`, { mode: 0o755 });
    for (const command of ["start", "stop", "restart"]) expect((await run(platform, command)).said).toContain("scripts/safe-restart.sh");
    expect(did()).toEqual([]);
  });

  it("stops nothing for settings it couldn't start with, but does stop when asked to", async () => {
    writeFileSync(at("profiles.yaml"), "version: 1\ndaemon: { port: nonsense }\n");
    const left = await run(platform, "restart", { anyway: true });
    expect(left.said).toContain("daemon.port");
    expect(left.said).toContain("It was left as it is.");
    expect(did()).toEqual([]);
    expect(await run(platform, "stop")).toMatchObject({ code: 0 });
    expect((await run(platform, "start")).said).toContain("Nothing was started.");
  });

  it("says where the log is when it doesn't answer, and says so when it doesn't stop", async () => {
    await run(platform, "stop");
    writeFileSync(at("silent"), "");
    expect((await run(platform, "start")).said).toContain(mac ? `${at("logs")}/daemon.log, and daemon.err.log beside it (or daemon.err.log.old` : `journalctl --user -u ${unit}`);
    writeFileSync(at("stays"), "");
    expect((await run(platform, "stop")).said).toContain("hasn't yet");
  });

  it("changes nothing where the system doesn't answer, the service file is gone, or the setup is running", async () => {
    expect((await run(platform, "stop", { tools: { launchctl: at("none"), systemctl: at("none"), uid: 501 } })).said).toContain("didn't answer, so it isn't known");
    mkdirSync(join(prefix, ".run"));
    writeFileSync(join(prefix, ".run/4242"), "");
    writeFileSync(at("ps"), "#!/bin/sh\necho 'bash /x/setup.sh'\n", { mode: 0o755 });
    expect((await run(platform, "restart", { ps: at("ps") })).said).toContain("setup is running");
    rmSync(join(prefix, ".run"), { recursive: true });
    rmSync(service);
    expect((await run(platform, "restart")).said).toContain("Run the line you installed it with again");
    expect(did()).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("a copy no service starts", () => {
  it("from the source, or on Windows, gets a plain sentence", async () => {
    for (const over of [{ prefix: undefined }, { prefix: root }]) {
      for (const command of ["start", "stop", "restart"]) expect(await run("linux", command, over)).toMatchObject({ code: 1, said: expect.stringContaining("it ends with Ctrl-C in its window") });
    }
    expect((await run("win32", "stop")).said).toContain("On Windows");
    expect(calls()).toEqual([]);
  });

  it("installed for a trial: stop ends the process the setup noted, and only that", async () => {
    const node = join(prefix, "current/node");
    writeFileSync(node, `#!/bin/bash\nexec -a "$0" sleep 30\n`, { mode: 0o755 });
    const child = spawn(node, { stdio: "ignore" });
    const ended = new Promise((done) => child.once("exit", done));
    await new Promise((done) => setTimeout(done, 100));
    writeFileSync(join(prefix, "daemon.pid"), `${child.pid}\n`);
    expect((await run("linux", "start", { service: "none" })).said).toContain("It is running.");
    expect(await run("linux", "stop", { service: "none", stopMs: 5_000 })).toMatchObject({ code: 0, said: expect.stringContaining("is stopped. It was installed for a trial") });
    await ended;
    // The number is another program's now.
    writeFileSync(join(prefix, "daemon.pid"), `${process.pid}\n`);
    expect((await run("linux", "stop", { service: "none" })).said).toContain("wasn't running");
    expect((await run("linux", "restart", { service: "none" })).said).toContain("--no-service");
    expect(calls()).toEqual([]);
  });
});

it("the help is an answer, however it is asked for, and an unknown word is not", () => {
  const say = (word: string) => spawnSync(process.execPath, ["scripts/start-stop.mjs", "--prefix", prefix, "--config", at("none.yaml"), "--service", "none", word], { encoding: "utf8", env: scriptEnv() });
  for (const word of ["help", "--help", "-h"]) expect(say(word)).toMatchObject({ status: 0, stdout: `${HELP.join("\n")}\n` });
  expect(say("halt")).toMatchObject({ status: 2, stdout: "" });
});

it("the help says what stop means, and every command is in it", () => {
  const help = HELP.join("\n");
  for (const command of ["open", "start", "stop", "restart", "restart --anyway"]) expect(help).toContain(`onebrowser ${command}`);
  expect(help).toContain("stays off, also after you log out or restart the computer");
});

it("what the daemon calls its work is said in a person's words, and what isn't known is left as it is", () => {
  expect(inWords("the daemon started 12s ago and cannot see what was happening before")).toBe("it started 12 s ago, so it can't tell what was going on before");
  expect(inWords("1 hand-off(s) in progress")).toBe("you are signed in to a site through its page just now");
  expect(inWords("something finished 4s ago")).toBe("something finished 4s ago");
});
