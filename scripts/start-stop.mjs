#!/usr/bin/env node
// `onebrowser start`, `stop` and `restart` for a downloaded copy: the command the setup writes (scripts/open-page.mjs, addEntries) runs this.
//   start-stop.mjs --prefix <dir> --config <file> --service <file|none>  start | stop | restart [--anyway] | help
// Only the service the setup made is touched, and only while the program the system has for it is in <prefix>. An installation from the source, whose
// daemon runs from a snapshot, is refused in a sentence: scripts/safe-restart.sh is its way. Nothing here needs an administrator.
// `stop` holds until `start`: it is off at the next login too. On a Mac that is launchd's own "disabled", which the setup takes away again when it installs.
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError } from "../src/config/errors.ts";
import { parseConfig } from "../src/config/load.ts";
import { CONFIG_FILE, TOKEN_FILE } from "../src/paths.ts";
import { runWithin } from "../src/run-within.ts";
import { looksLikeOurs, LSOF, ours, portIn } from "./open-page.mjs";

export const HELP = [
  "onebrowser                     opens its page, signed in (the same as: onebrowser open)",
  "onebrowser start               starts it, now and at each login",
  "onebrowser stop                stops it now, whatever it is working on. It stays off, also after you log out or restart the computer, until: onebrowser start",
  "onebrowser restart             stops it and starts it again. While it is working on something, it says what and leaves it running",
  "onebrowser restart --anyway    restarts it all the same; what it was working on is broken off",
];
/** How long the system is given to answer a question, and to stop or start the service (which has 30 s to end by itself). */
const ASK_MS = 10_000;
const ACT_MS = 45_000;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** What the system said, or what it said as it refused. Only no answer at all is thrown. */
async function ask(file, args, timeout = ASK_MS) {
  try {
    return { ok: true, said: (await runWithin(file, args, { timeout })).stdout };
  } catch (error) {
    if (error.killed || typeof error.code !== "number") throw new Error(`${basename(file)} didn't answer`);
    return { ok: false, said: String(error.stdout ?? "") };
  }
}

/** The two kinds of service: whether it is up and what program it starts, and what is done to it. */
const services = {
  darwin(file, { launchctl = "/bin/launchctl", uid = process.getuid(), wait = 1_000 }) {
    const domain = `gui/${uid}`;
    const target = `${domain}/${basename(file, ".plist")}`;
    return {
      async look() {
        const { ok, said } = await ask(launchctl, ["print", target]);
        return { up: ok, program: /^\s*program = (.+)$/m.exec(said)?.[1] ?? null };
      },
      stayOff: async () => (await ask(launchctl, ["disable", target])).ok,
      stop: () => ask(launchctl, ["bootout", target], ACT_MS),
      eachLogin: async () => (await ask(launchctl, ["enable", target])).ok,
      async start() {
        // Right after a stop launchd now and then refuses a start.
        for (let i = 0; i < 5; i++) {
          if ((await ask(launchctl, ["bootstrap", domain, file], ACT_MS)).ok) return true;
          await pause(wait);
        }
        return false;
      },
      log() {
        const said = /<key>StandardOutPath<\/key><string>(.+)<\/string>/.exec(readFileSync(file, "utf8"))?.[1];
        return said ? `${said}, and daemon.err.log beside it (or daemon.err.log.old, where a large one was put aside as this start began)` : "in ~/Library/Logs/onebrowser";
      },
    };
  },
  linux(file, { systemctl = "systemctl" }) {
    const unit = basename(file);
    return {
      async look() {
        const { ok, said } = await ask(systemctl, ["--user", "show", "-p", "ActiveState", "-p", "ExecStart", unit]);
        if (!ok) throw new Error("systemctl didn't answer");
        return { up: !["inactive", "failed", ""].includes(/^ActiveState=(.*)$/m.exec(said)?.[1] ?? ""), program: /^ExecStart=\{ path=(.*?) ; /m.exec(said)?.[1] ?? null };
      },
      stayOff: async () => (await ask(systemctl, ["--user", "disable", unit], ACT_MS)).ok,
      stop: () => ask(systemctl, ["--user", "stop", unit], ACT_MS),
      eachLogin: async () => (await ask(systemctl, ["--user", "enable", unit], ACT_MS)).ok,
      start: async () => (await ask(systemctl, ["--user", "start", unit], ACT_MS)).ok,
      log: () => `journalctl --user -u ${unit}`,
    };
  },
};

const time = (seconds) => (seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`);
/** What the daemon says it is doing, in a person's words where its own are for us. */
export function inWords(line) {
  const [, what, seconds] = /^(.*) \((\d+)s\)$/.exec(line) ?? [null, line, null];
  const plain = what
    .replace(/^program turn (.+)$/, "an answer from $1")
    .replace(/^(program|seat|video) request$/, "a question from the service it is paired with")
    .replace(/^the daemon started (\d+)s ago and cannot see .*$/, "it started $1 s ago, so it can't tell what was going on before")
    .replace(/^(\d+) granted session\(s\) on (.+)$/, "another program is using its browser $2")
    .replace(/^(\d+) hand-off\(s\) in progress$/, "you are signed in to a site through its page just now");
  return seconds === null ? plain : `${plain}, for ${time(Number(seconds))}`;
}

/** What it is working on: a list, empty where nothing is; null where it runs and doesn't say. The key goes only to a program of this account's. */
async function workingOn({ port, tokenFile, lsof, waiting }) {
  const listening = await ours(port, lsof);
  if (listening === false) return [];
  if (listening === null || !(await looksLikeOurs(port))) return null;
  try {
    const token = readFileSync(tokenFile, "utf8").trim();
    const answer = await fetch(`http://127.0.0.1:${port}/api/restart-safety${waiting ? "?waiting=1" : ""}`, { redirect: "error", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5_000) });
    const { safe, busy } = await answer.json();
    return safe === true ? [] : Array.isArray(busy) && busy.length > 0 ? busy.map(String) : null;
  } catch {
    return null;
  }
}

/** Another run of the setup, which starts and stops the service itself. */
async function settingUp(prefix, ps) {
  let notes = [];
  try {
    notes = readdirSync(join(prefix, ".run")).filter((name) => /^\d+$/.test(name));
  } catch {
    return false;
  }
  for (const pid of notes) if ((await ask(ps, ["-p", pid, "-o", "command="])).said.includes("setup.sh")) return true;
  return false;
}

/** Does it, says it, and returns the exit code. */
export async function startStop(command, options) {
  const { prefix, service: file, configFile = CONFIG_FILE, tokenFile = TOKEN_FILE, platform = process.platform, anyway = false, say, lsof = LSOF, ps = "/bin/ps", tools = {}, answerMs = 90_000, stopMs = 40_000, everyMs = 500 } = options;
  const no = (...lines) => (lines.forEach((line) => say(line)), 1);
  if (command === "help") return HELP.forEach((line) => say(line)), 0;
  if (platform === "win32") return no("On Windows onebrowser can't be installed yet, so there is nothing here to start or stop. Started by hand, it ends with Ctrl-C in its window.");
  if (!prefix || !existsSync(join(prefix, ".made-by-onebrowser-setup")) || !existsSync(join(prefix, "current"))) {
    return no("This copy of onebrowser wasn't put here by its setup, so this command doesn't start or stop it.", "Started by hand, it ends with Ctrl-C in its window. Where it runs as a service from the source, scripts/safe-restart.sh restarts it.");
  }
  if (process.getuid() === 0) return no("Run this as yourself, without sudo: onebrowser runs under your own account.");

  // Settings it can't read would leave it off, so they are looked at before anything is stopped.
  let port = null;
  let wrong = null;
  try {
    port = portIn(configFile);
  } catch (error) {
    wrong = error.message;
    try {
      parseConfig(readFileSync(configFile, "utf8"), configFile);
    } catch (found) {
      if (found instanceof ConfigError) wrong = found.message;
    }
  }
  if (wrong !== null && command !== "stop") return no(wrong, `So onebrowser wouldn't start. ${command === "restart" ? "It was left as it is." : "Nothing was started."}`);
  const answersHere = async () => port !== null && (await looksLikeOurs(port));

  try {
    if (await settingUp(prefix, ps)) return no("Its setup is running just now, which stops and starts it by itself. Wait for that to finish.");
    if (file === "none") return await trial(command, { prefix, ps, say, stopMs, everyMs });

    const service = services[platform](file, tools);
    const known = await service.look();
    const written = existsSync(file) && readFileSync(file, "utf8").includes(`${prefix}/`);
    if (known.program === null ? known.up || (existsSync(file) && !written) : !known.program.startsWith(`${prefix}/`)) {
      return no(`The service ${basename(file)} starts another program than this installation's, or this can't tell which, so nothing was done.`);
    }
    // Something of the same name on the port while our service is off: an installation from the source, or one started by hand.
    if (!known.up && (await answersHere())) {
      return no(`An onebrowser that this setup didn't start is running here (port ${port}), so nothing was done.`, "Where it runs as a service from the source, scripts/safe-restart.sh restarts it. Started by hand, it ends with Ctrl-C in its window.");
    }
    if (!existsSync(file) && command !== "stop") return no(`Its service file is gone (${file}), so nothing was ${known.up ? "stopped" : "started"}. Run the line you installed it with again.`);

    if (command === "start" && known.up) {
      // Should that have been switched off alone, by hand or by a stop that was cut short.
      await service.eachLogin();
      if (!(await answersHere())) return no(`It is started already and doesn't answer. Its log: ${service.log()}`);
      return say("onebrowser is running already. To open its page: onebrowser"), 0;
    }
    if (command === "restart" && known.up && !anyway) {
      const busy = await workingOn({ port, tokenFile, lsof, waiting: true });
      if (busy === null) return no("It is running and doesn't say whether it is working on something, so it was left as it is.", "To restart it all the same: onebrowser restart --anyway");
      if (busy.length > 0) return no("onebrowser is working on something, so it was left running:", ...busy.map((line) => `  - ${inWords(line)}`), "Try again in a while. To restart it now and break that off: onebrowser restart --anyway");
    }
    const broken = command === "stop" && known.up && port !== null ? ((await workingOn({ port, tokenFile, lsof, waiting: false })) ?? []).filter((line) => / \(\d+s\)$/.test(line)) : [];

    if (command === "stop" && existsSync(file) && !(await service.stayOff())) return no("The system refused to switch it off for the next login, so it was left as it is.");
    if (command !== "start" && known.up) {
      await service.stop();
      for (const until = Date.now() + stopMs; (await service.look()).up; await pause(everyMs)) if (Date.now() > until) return no("It was told to stop and hasn't yet. Look again in a minute.");
    }
    if (command === "stop") {
      say(known.up ? "onebrowser is stopped." : "onebrowser wasn't running.");
      if (broken.length > 0) say(`Broken off: ${broken.map(inWords).join("; ")}.`);
      say("It stays off, also after you log out or restart the computer, until: onebrowser start");
      return 0;
    }
    if (!(await service.eachLogin()) || !(await service.start())) return no(`The system didn't start it. ${platform === "darwin" ? "It can only be started while you are logged in at the computer itself. " : ""}Its log: ${service.log()}`);
    for (const until = Date.now() + answerMs; !(await answersHere()); await pause(everyMs)) if (Date.now() > until) return no(`It was started and doesn't answer yet. Its log: ${service.log()}`);
    say(`onebrowser is running${command === "restart" && known.up ? " again" : ""}, and starts at each login. To open its page: onebrowser`);
    return 0;
  } catch (error) {
    return no(`${error.message}, so it isn't known whether onebrowser is running. Try again in a moment.`);
  }
}

/** A trial (`setup.sh --no-service`): a process the setup started, noted in its folder. */
async function trial(command, { prefix, ps, say, stopMs, everyMs }) {
  const note = join(prefix, "daemon.pid");
  const running = async () => {
    const pid = existsSync(note) ? readFileSync(note, "utf8").trim() : "";
    // A number in a file may have been handed to another program since.
    return /^\d+$/.test(pid) && (await ask(ps, ["-p", pid, "-o", "command="])).said.startsWith(`${prefix}/`) ? Number(pid) : null;
  };
  const pid = await running();
  if (command !== "stop") {
    say(`This onebrowser was installed for a trial (--no-service), so this command can stop it and not start it. ${pid === null ? "It isn't running." : "It is running."}`);
    say(`To start it, run its setup again, with the choices you gave the first time: bash "${join(prefix, "current/setup.sh")}" --no-service`);
    return 1;
  }
  if (pid !== null) {
    process.kill(pid);
    for (const until = Date.now() + stopMs; (await running()) !== null; await pause(everyMs)) if (Date.now() > until) return say("It was told to stop and hasn't yet. Look again in a minute."), 1;
    rmSync(note, { force: true });
  }
  say(`onebrowser ${pid === null ? "wasn't running" : "is stopped"}. It was installed for a trial, so it doesn't start at login.`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = {};
  while (["--prefix", "--config", "--service"].includes(args[0])) options[args.shift().slice(2)] = args.shift();
  const [asked, ...rest] = args;
  const command = asked === "--help" || asked === "-h" ? "help" : asked;
  const anyway = command === "restart" && rest.length === 1 && rest[0] === "--anyway";
  if (!["start", "stop", "restart", "help"].includes(command) || (rest.length > 0 && !anyway)) {
    process.stderr.write(`${HELP.join("\n")}\n`);
    process.exit(2);
  }
  const say = (line) => process.stdout.write(`${line}\n`);
  process.exit(await startStop(command, { prefix: options.prefix, service: options.service ?? "none", ...(options.config ? { configFile: resolve(options.config) } : {}), anyway, say }));
}
