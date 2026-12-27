/**
 * Card PU3 (24 December 2026; design in docs/programs-current.md section 5): the real steps under `runRound`, and the timer. Off until `programs.update_rounds` names a surface (read live, per
 * machine); a surface whose config carries a `binary` is not touched. Both mains call `startUpdateRounds` once, outside the ProgramService's own options.
 *
 * State is the events table and nothing else (nothing ever deletes from `events`; whoever prunes it must keep the newest `program.*` row of each surface): `program.round` (when the last
 * round of any surface began), `program.updater` (when a surface's vendor step last ran), `program.update_notice` (a notice that was sent, by its key, so a restart tells nothing twice).
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeBinary } from "./claude-code.ts";
import { antigravityBinary } from "./antigravity.ts";
import { execFileWithin } from "../run-within.ts";
import { runInGroup } from "./group-run.ts";
import { gitBinary } from "../git-binary.ts";
import { currentVersion, OURS_MARK, pruneVersions, switchCurrent, sweepUnmarked, versionsOf, VERSION_NAME } from "./current.ts";
import { HERMES_VERSION_MS } from "./service.ts";
import { editHermesConfig } from "./hermes.ts";
import { isMap } from "yaml";
import { HERMES_ENTRY, LOCK_MAX_MS, runHermesRound, type HermesOutcome, type HermesRoundDeps, type SignInLook, type StepResult } from "./hermes-round.ts";
import { fileStamp, makeOpenCodeWatch, OPENCODE_NO_ROUND, versionOfChecked, WATCH_TICK_MS, type WatchOutcome } from "./opencode-watch.ts";
import { runRound, ROUND_SURFACES, type RoundDeps, type RoundOutcome, type RoundSurface } from "./update-round.ts";

/** How often the timer looks; the round's own gates (an hour between programs, the quiet window) decide whether anything happens. */
export const TICK_MS = 10 * 60_000;
/** A notice that could not be sent is tried again after these many minutes, then no more. */
export const NOTICE_RETRY_MINUTES = [2, 5, 15, 30, 60] as const;
const UPDATER_TIMEOUT_MS = 5 * 60_000;

/** Said once where `programs.update_rounds` names hermes on a Mac. */
export const HERMES_NO_ROUND_ON_MAC = "programs.update_rounds names hermes, and no hermes round runs on a Mac: a step's process group outlives a daemon that ends in the middle of it, and a child with a session of its own escapes the group, so the home could be written to after the daemon is gone; the entry is left unused";

/** The surfaces that have a round: the two single-file programs and (card PU4) hermes. */
export type AnySurface = RoundSurface | "hermes" | "opencode";

export interface RuntimeOptions {
  /** The live config's `programs.update_rounds`, and the `binary` each surface carries in it. */
  surfaces: () => readonly string[];
  configBinary: (surface: AnySurface) => string | undefined;
  programs: {
    checkProgram: (surface: AnySurface, file: string, version: string) => Promise<{ ok: boolean; unchecked?: boolean; stage?: string; detail?: string }>;
    running: (surface: AnySurface) => number;
    forgetVersion?: (surface: AnySurface) => void;
    /** Card PU4 (hermes): the file that runs now, the daemon's gateway settled, one sign-in look with a file on the daemon's home. */
    binary?: (surface: AnySurface) => string;
    settleHermesGateway?: () => Promise<void>;
    hermesSignInLook?: (file: string) => Promise<SignInLook>;
    /** Card PU4: the lock on a surface while its home is changed (`ProgramService.lockForUpdate`); absent, none (a test's). */
    lockForUpdate?: (surface: AnySurface) => (() => void) | null;
  };
  /** Calls running that start the claude program besides program turns (browse, seat and search calls). */
  browseActive?: () => number;
  /** `ignoring`: the label of a hold of the round's own (see `hold`), which does not count against it. */
  restartSafe: (ignoring?: string) => boolean;
  /** Card PU4: marks the daemon as busy (restart-unsafe) while a hermes round has its lock, so that a restart cannot clear the lock in the middle of a home migration. Returns the release; absent (a test's), none. */
  hold?: (label: string) => () => void;
  /** `<data>/programs` and the folder whose disk it is on. */
  programsDir: string;
  version: (file: string, options: { env: Record<string, string>; cwd: string; timeoutMs?: number }) => Promise<string | null>;
  /** The environment the vendor's updater and the version read get: the owner's own, minus nothing we add. */
  env: () => Readonly<Record<string, string | undefined>>;
  workDir: string;
  record: (event: { level: "info" | "warn" | "error"; type: string; msg: string }) => void;
  newestEvent: (type: string, like?: string) => { at: string; msg: string } | null;
  /** One notice through the daemon's notifier; rejects where it could not be sent. */
  sendNotice: (title: string, body: string) => Promise<void>;
  startedAt: number;
  now?: () => number;
  /** The platform the daemon runs on (a test's gives one in); default `process.platform`. */
  platform?: NodeJS.Platform;
  /** A test's: how long a vendor's updater may take. */
  updaterMs?: number;
  /** A test's: schedule `run` after `ms`. */
  after?: (ms: number, run: () => void) => void;
  /** Card PU4: the daemon's own hermes home (default: `hermes-home` beside `programs`); and a test's github, git and installer stand-ins. */
  hermesHome?: string;
  httpGet?: HermesRoundDeps["httpGet"];
  git?: HermesRoundDeps["git"];
  installer?: HermesRoundDeps["installer"];
  exposeOff?: HermesRoundDeps["exposeOff"];
  watched?: HermesRoundDeps["watched"];
  postUpdate?: HermesRoundDeps["postUpdate"];
  /** A test's: the owner's own program's file (default: where the program is installed) and the free bytes (default: the disk `programsDir` is on). */
  operatorFile?: (surface: RoundSurface) => string;
  freeBytes?: () => number;
  /** A test's: the wait between two sign-in looks. */
  sleep?: (ms: number) => Promise<void>;
  /** Card PU5 (small form): whether the opencode surface is on here; where true (and `programs.binary` is given), the file the daemon runs for it is watched for a change of version. Default: off. */
  watchOpenCode?: () => boolean;
  /** A test's: the file's own record (default: size and mtime). */
  watchStamp?: (file: string) => string | null;
}

const eventTime = (event: { at: string } | null): number | null => {
  const at = event ? Date.parse(event.at) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/** The vendor's own step on the owner's own program: `claude update`, `agy update`. Never run on a copy of ours. */
function vendorStep(options: RuntimeOptions): RoundDeps["operator"]["updater"] {
  return async (surface) => {
    const file = options.operatorFile ? options.operatorFile(surface) : surface === "claude-code" ? claudeBinary() : antigravityBinary();
    mkdirSync(options.workDir, { recursive: true, mode: 0o700 });
    const env = { ...Object.fromEntries(Object.entries(options.env()).filter(([k, v]) => v !== undefined && /^(PATH|HOME|USER|LANG|TMPDIR|TERM)$/.test(k))) } as Record<string, string>;
    return new Promise((done) => {
      execFileWithin(file, ["update"], { env, cwd: options.workDir, timeout: options.updaterMs ?? UPDATER_TIMEOUT_MS, maxBuffer: 1_000_000 }, (error, stdout, stderr) => {
        const words = `${String(stdout)} ${String(stderr)}`.replace(/\s+/g, " ").trim().slice(-200);
        options.record({ level: error ? "warn" : "info", type: "program.updater", msg: `${surface}: its own updater ${error ? "failed" : "ran"}${words ? `: ${words}` : ""}` });
        done(error ? { ok: false, detail: `its updater failed (${(error as NodeJS.ErrnoException).code ?? (error.killed ? "no end in time" : "exit")}): ${words || "no words"}` } : { ok: true, detail: words });
      });
    });
  };
}

/** Everything `runRound` is given, from the live daemon. */
export function roundDeps(options: RuntimeOptions): RoundDeps {
  const now = options.now ?? Date.now;
  const told = new Set<string>();
  const sendWithRetries = (key: string, text: string, attempt = 0): void => {
    options.sendNotice("A program's update", text).then(
      () => options.record({ level: "info", type: "program.update_notice", msg: `${key}: notice sent` }),
      () => {
        const minutes = NOTICE_RETRY_MINUTES[attempt];
        if (minutes === undefined) return void options.record({ level: "warn", type: "program.update_notice", msg: `${key}: notice could not be sent, given up after ${NOTICE_RETRY_MINUTES.length} tries` });
        if (attempt === 0) options.record({ level: "warn", type: "program.update_notice", msg: `${key}: notice not sent, tried again at 2, 5, 15, 30 and 60 minutes` });
        (options.after ?? ((ms, run) => void setTimeout(run, ms).unref()))(minutes * 60_000, () => sendWithRetries(key, text, attempt + 1));
      },
    );
  };
  return {
    now,
    startedAt: options.startedAt,
    programsDir: options.programsDir,
    configBinary: options.configBinary,
    freeBytes: options.freeBytes ?? (() => {
      const s = statfsSync(options.programsDir.slice(0, options.programsDir.lastIndexOf("/")) || "/");
      return Number(s.bavail) * Number(s.bsize);
    }),
    lastRoundAt: () => eventTime(options.newestEvent("program.round")),
    lastUpdaterAt: (surface) => eventTime(options.newestEvent("program.updater", `${surface}:%`)),
    restartSafe: options.restartSafe,
    turnsRunning: (surface) => options.programs.running(surface) + (surface === "claude-code" ? (options.browseActive?.() ?? 0) : 0),
    operator: {
      path: (surface) => (options.operatorFile ? options.operatorFile(surface) : surface === "claude-code" ? claudeBinary() : antigravityBinary()),
      updater: vendorStep(options),
      version: (file) => {
        mkdirSync(options.workDir, { recursive: true, mode: 0o700 });
        const env = Object.fromEntries(Object.entries(options.env()).filter(([k, v]) => v !== undefined && /^(PATH|HOME|USER|LANG|TMPDIR)$/.test(k))) as Record<string, string>;
        return options.version(file, { env, cwd: options.workDir });
      },
    },
    check: (surface, file, version) => options.programs.checkProgram(surface, file, version),
    record: options.record,
    // A reason is told once, across restarts: its key is looked for in the notices already sent.
    notify: (key, text) => {
      if (told.has(key) || options.newestEvent("program.update_notice", `${key}: %`)) return;
      told.add(key);
      sendWithRetries(key, text);
    },
  };
}

const HERMES_GIT_MS = 15 * 60_000;
const HERMES_STAGE_MS = 45 * 60_000;
const HERMES_POST_UPDATE_MS = 30 * 60_000;
/** The label of the hold a hermes round has on restart-safety while it has the surface's lock. */
export const HERMES_HOLD = "hermes update round";
const HERMES_ENV = /^(PATH|HOME|USER|LANG|TMPDIR|TERM)$/;

/** The key Hermes gives a checkout's state folder `<home>/installs/<key>` (`pm/environments.py install_key`): the first 16 hex of the SHA-256 of its resolved path. */
export const installKey = (folder: string): string => createHash("sha256").update(realpathSync(folder), "utf8").digest("hex").slice(0, 16);

/** The checkout the owner's start script runs (`~/.local/bin/hermes` is `exec <checkout>/.hermes/bin/hermes`), or the root of a launcher inside a checkout. Null where it cannot be told. */
export function rootOfBinary(file: string, read: (path: string) => string | null = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } }): string | null {
  let real = file;
  try {
    real = realpathSync(file);
  } catch {
    // the file as named
  }
  const tail = `/${HERMES_ENTRY}`;
  if (real.endsWith(tail)) return real.slice(0, -tail.length);
  const text = read(real);
  const m = text && text.length < 8192 ? /exec\s+"?([^"\s]+?)\/\.hermes\/bin\/hermes/.exec(text) : null;
  return m?.[1] ?? null;
}

function realGet(url: string): ReturnType<HermesRoundDeps["httpGet"]> {
  return fetch(url, { redirect: "manual", headers: { accept: "application/vnd.github+json", "user-agent": "onebrowser-update-round" }, signal: AbortSignal.timeout(20_000) }).then(
    async (res) => ({ status: res.status, body: res.status === 200 ? await res.text() : "", location: res.headers.get("location") }),
    () => null,
  );
}

function runStep(file: string, args: readonly string[], options: { cwd?: string; env?: Record<string, string>; timeout: number }): Promise<StepResult> {
  // A process group of its own, ended whole on the time's end (card PU4, finding 1): nothing a step started runs on after the answer.
  return runInGroup(file, args, options).then((r) => ({ ok: r.ok, stdout: r.stdout, detail: r.detail, ...(r.stillRunning ? { stuck: true } : {}) }));
}

/**
 * `cli.expose_on_path: false` in the home's `config.yaml` (Hermes' `expose_cli` reads it and publishes nothing into `~/.local/bin` where it is off; `hermes_cli/_launchers.py`), set through
 * the YAML document (`editHermesConfig`): a missing file is made, a `cli` section without the key gets it, the key under another section is not this one; a file that does not parse, or a `cli`
 * that is not a mapping, stops the round and says so (the file is left as it was).
 */
export function exposeOffIn(home: string): StepResult {
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    let verdict = "set";
    // Through the YAML document (the daemon's own way of changing this file, `editHermesConfig`), not by a pattern: `{}`, a quoted `"cli":`, the key under another section and a `cli` section
    // without the key are each read as what they are.
    editHermesConfig(home, "`cli.expose_on_path: false` cannot be set in it", (config) => {
      const cli = config.get("cli");
      if (cli !== undefined && cli !== null && !isMap(cli)) throw new Error("hermes-home/config.yaml has a `cli` that is not a mapping, so `cli.expose_on_path: false` cannot be set in it; it was left as it is");
      if (config.getIn(["cli", "expose_on_path"]) === false) {
        verdict = "already off";
        return false;
      }
      if (cli === undefined || cli === null) config.set("cli", config.createNode({}));
      config.setIn(["cli", "expose_on_path"], false);
      return true;
    });
    return { ok: true, stdout: "", detail: verdict };
  } catch (error) {
    return { ok: false, stdout: "", detail: `config.yaml: ${(error as Error).message.slice(0, 200)}` };
  }
}

/** What a fingerprint of the owner's launcher and shell files is made of: names under the owner's HOME (`~/.local/bin/hermes`, the files a PATH line is written to). */
const WATCHED = [".local/bin/hermes", ".local/bin/hermes-acp", ".local/bin/hermes-agent", ".bashrc", ".bash_profile", ".bash_login", ".profile", ".zshrc", ".zprofile", ".zshenv", ".config/fish/config.fish"] as const;

/**
 * What `lstat` says of each: kind, a link's target, inode, size, mtime and ctime, and nothing of what is inside. Keys are set in shell files, and no value is read: not the content, not a digest of it,
 * not for a moment in memory. For "has it been changed" the file's own record is enough (a write moves the mtime and the ctime; a replaced file is another inode).
 */
export function watchedFingerprint(operatorHome: string | undefined): string {
  if (!operatorHome) return "no HOME";
  return WATCHED.map((rel) => {
    const path = join(operatorHome, rel);
    try {
      const st = lstatSync(path);
      const kind = st.isSymbolicLink() ? `link to ${readlinkSync(path)}` : st.isFile() ? "file" : st.isDirectory() ? "folder" : "other";
      return `${rel}: ${kind} ino ${st.ino} size ${st.size} mtime ${Math.round(st.mtimeMs)} ctime ${Math.round(st.ctimeMs)}`;
    } catch (error) {
      return `${rel}: ${(error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable"}`;
    }
  }).join("\n");
}

/** Everything `runHermesRound` is given, from the live daemon (card PU4). */
export function hermesDeps(options: RuntimeOptions): HermesRoundDeps {
  const base = roundDeps(options);
  const home = options.hermesHome ?? join(dirname(options.programsDir), "hermes-home");
  const root = join(options.programsDir, "hermes");
  const passed = (): Record<string, string> => Object.fromEntries(Object.entries(options.env()).filter(([k, v]) => v !== undefined && HERMES_ENV.test(k))) as Record<string, string>;
  const at = (event: { at: string } | null): number | null => eventTime(event);
  const removeKey = (key: string): void => {
    // Exactly `<home>/installs/<16 hex>`, a real folder: never `tools`, never a link.
    if (!/^[0-9a-f]{16}$/.test(key)) return;
    const path = join(home, "installs", key);
    try {
      if (lstatSync(path).isDirectory()) rmSync(path, { recursive: true, force: true });
    } catch {
      // not there
    }
  };
  const within = (folder: string): boolean => dirname(folder) === root && VERSION_NAME.test(folder.slice(root.length + 1));
  const binary = (): string => (options.programs.binary ? options.programs.binary("hermes") : join(root, "current", HERMES_ENTRY));
  return {
    now: base.now,
    startedAt: base.startedAt,
    programsDir: base.programsDir,
    configBinary: () => options.configBinary("hermes"),
    freeBytes: base.freeBytes,
    lastRoundAt: base.lastRoundAt,
    restartSafe: () => options.restartSafe(HERMES_HOLD),
    turnsRunning: () => options.programs.running("hermes"),
    lock: () => {
      const unlock = options.programs.lockForUpdate ? options.programs.lockForUpdate("hermes") : () => {};
      if (!unlock) return null;
      const release = options.hold?.(HERMES_HOLD);
      return (keep, remainingMs) => {
        if (keep === "until-expiry") {
          // Neither the surface's lock (it lets go of itself at its longest time) nor the hold on restart-safety is let go now; the hold goes when the lock's time is over.
          const later = setTimeout(() => release?.(), remainingMs ?? LOCK_MAX_MS);
          later.unref?.();
          return;
        }
        release?.();
        unlock();
      };
    },
    sleep: options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms))),
    heldForNumbers: (name, running) => options.newestEvent("program.update_held", `hermes ${name}: numbers (running ${running ?? "none"}):%`) !== null,
    httpGet: options.httpGet ?? realGet,
    git: options.git ?? ((args, cwd) => runStep(gitBinary(), args, { ...(cwd ? { cwd } : {}), env: passed(), timeout: HERMES_GIT_MS })),
    installer:
      options.installer ??
      ((folder, stage, timeoutMs) =>
        runStep("bash", [join(folder, "scripts", "install.sh"), "--stage", stage, "--dir", folder, "--hermes-home", home, "--channel", "stable", "--non-interactive", "--skip-setup", "--skip-browser", "--skip-computer-use", "--no-gateway-service"], {
          cwd: folder,
          env: { ...passed(), HERMES_HOME: home },
          timeout: Math.min(HERMES_STAGE_MS, timeoutMs ?? HERMES_STAGE_MS),
        })),
    exposeOff: options.exposeOff ?? (() => exposeOffIn(home)),
    watched: options.watched ?? (() => watchedFingerprint(options.env()["HOME"])),
    postUpdate:
      options.postUpdate ??
      ((folder, timeoutMs) => {
        // A HOME of its own, inside the folder (removed with it): whatever the program would write beside the user's home goes there, never into the owner's.
        const own = join(folder, ".onebrowser-home");
        mkdirSync(own, { recursive: true, mode: 0o700 });
        return runStep(join(folder, HERMES_ENTRY), ["--run-module", "hermes_cli.post_update", "--scope", "home"], {
          cwd: folder,
          env: { ...passed(), HOME: own, HERMES_HOME: home },
          timeout: Math.min(HERMES_POST_UPDATE_MS, timeoutMs),
        });
      }),
    readText: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    names: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    exists: (path) => existsSync(path),
    removeFolder: (folder) => {
      if (!within(folder)) throw new Error(`${folder} is not a version folder of ours`);
      let key: string | null = null;
      try {
        if (lstatSync(folder).isSymbolicLink()) return;
        key = installKey(folder);
      } catch {
        // not there yet
      }
      if (currentVersion(options.programsDir, "hermes") === folder.slice(root.length + 1)) return;
      rmSync(folder, { recursive: true, force: true });
      if (key) removeKey(key);
      // What the installer moved aside beside it (`<name>.broken-<stamp>`), by that exact prefix.
      const name = folder.slice(root.length + 1);
      let beside: string[] = [];
      try {
        beside = readdirSync(root);
      } catch {
        // no folder yet
      }
      for (const n of beside.filter((x) => x.startsWith(`${name}.broken-`))) rmSync(join(root, n), { recursive: true, force: true });
    },
    runningRoot: () => {
      const link = currentVersion(options.programsDir, "hermes");
      return link ? join(root, link) : rootOfBinary(binary());
    },
    runningFile: binary,
    runningVersion: () => {
      mkdirSync(options.workDir, { recursive: true, mode: 0o700 });
      // Hermes' `--version` runs its update check in the home it finds: ours, never the owner's own.
      return options.version(binary(), { env: { ...passed(), HERMES_HOME: home }, cwd: options.workDir, timeoutMs: HERMES_VERSION_MS });
    },
    settle: () => (options.programs.settleHermesGateway ? options.programs.settleHermesGateway() : Promise.resolve()),
    check: (file, version) => options.programs.checkProgram("hermes", file, version),
    signInLook: (file) => (options.programs.hermesSignInLook ? options.programs.hermesSignInLook(file) : Promise.resolve<SignInLook>({ state: "unknown", detail: "no look is wired" })),
    heldAt: (name) => {
      const times = [at(options.newestEvent("program.update_held", `hermes ${name}:%`)), at(options.newestEvent("program.update_failed", `hermes ${name}:%`))].filter((x): x is number => x !== null);
      return times.length ? Math.max(...times) : null;
    },
    stoppedForGood: () => options.newestEvent("program.update_held", "hermes out:%") !== null,
    mark: (folder) => writeFileSync(join(folder, OURS_MARK), `${base.now()}\n`, { mode: 0o600 }),
    switchTo: (name) => switchCurrent(options.programsDir, "hermes", name, HERMES_ENTRY),
    tidy: () => {
      // The key of each folder is read before it goes (it is a hash of the resolved path); a removed version takes its `installs/<key>` with it, by exact key.
      const keys = new Map<string, string>();
      for (const name of versionsOf(options.programsDir, "hermes")) {
        try {
          keys.set(name, installKey(join(root, name)));
        } catch {
          // unreadable: no key
        }
      }
      const removed = pruneVersions(options.programsDir, "hermes", undefined, base.now());
      for (const name of removed) if (keys.has(name)) removeKey(keys.get(name)!);
      return removed;
    },
    sweepUnmarked: () => sweepUnmarked(options.programsDir, "hermes", base.now()),
    record: options.record,
    notify: base.notify,
  };
}

const describeHermes = (outcome: HermesOutcome): string => {
  switch (outcome.did) {
    case "skipped":
      return `hermes: skipped (${outcome.why}: ${outcome.detail})`;
    case "unchanged":
      return `hermes: ${outcome.version}, nothing new`;
    case "updated":
      return `hermes: ${outcome.from ? `${outcome.from} -> ` : ""}${outcome.version}`;
    case "held":
      return `hermes: ${outcome.version} held (${outcome.why})`;
    case "failed":
      return `hermes: failed at ${outcome.step}`;
    case "unchecked":
      return `hermes: ${outcome.version} not checked`;
    case "out":
      return `hermes: ${outcome.version}: the old Hermes could not be shown to run on the migrated home`;
  }
};

const describe = (surface: string, outcome: RoundOutcome): string => {
  switch (outcome.did) {
    case "skipped":
      return `${surface}: skipped (${outcome.why}: ${outcome.detail})`;
    case "unchanged":
      return `${surface}: ${outcome.version}, nothing new`;
    case "adopted":
    case "updated":
      return `${surface}: ${outcome.from ? `${outcome.from} -> ` : ""}${outcome.version} (${outcome.by})`;
    case "failed":
      return `${surface}: failed at ${outcome.step}`;
    case "unchecked":
      return `${surface}: ${outcome.version} not checked`;
    case "held":
      return `${surface}: ${outcome.version} held (${outcome.byHand ? "set aside by hand" : "failed its check"})`;
  }
};

/** Start the timer. The returned `tick` runs one look now (a test's, and the first look after a start). Never throws. */
export function startUpdateRounds(options: RuntimeOptions): { tick: () => Promise<RoundOutcome | HermesOutcome | null>; watch: () => Promise<WatchOutcome | null>; stop: () => void } {
  const deps = roundDeps(options);
  const hermes = hermesDeps(options);
  const ALL: readonly string[] = [...ROUND_SURFACES, "hermes"];
  let next = 0;
  let running = false;
  let said = "";
  const tick = async (): Promise<RoundOutcome | HermesOutcome | null> => {
    if (running) return null;
    const listed = options.surfaces();
    // Card PU4 (third reading): no hermes round on a Mac (a detached process group outlives a daemon that ends there, and a child with a session of its own escapes the group). Said once, as for opencode;
    // the config still parses.
    const noHermes = (options.platform ?? process.platform) === "darwin" && listed.includes("hermes");
    const known = ALL.filter((s) => listed.includes(s) && !(s === "hermes" && noHermes));
    const unknown = listed.filter((s) => !ALL.includes(s));
    const words = [
      ...(listed.includes("opencode") ? [OPENCODE_NO_ROUND] : []),
      ...(noHermes ? [HERMES_NO_ROUND_ON_MAC] : []),
      ...(unknown.filter((s) => s !== "opencode").length ? [`programs.update_rounds names ${unknown.filter((s) => s !== "opencode").join(", ")}, for which no round exists yet`] : []),
    ].join("; ");
    if (words !== said) {
      said = words;
      if (words) options.record({ level: "info", type: "program.update_rounds", msg: words });
    }
    if (known.length === 0) return null;
    running = true;
    try {
      const surface = known[next++ % known.length]!;
      if (surface === "hermes") {
        const outcome = await runHermesRound(hermes);
        if (outcome.did === "updated") options.programs.forgetVersion?.("hermes");
        if (outcome.did !== "skipped") options.record({ level: outcome.did === "failed" || outcome.did === "out" ? "warn" : "info", type: "program.round", msg: describeHermes(outcome) });
        return outcome;
      }
      const outcome = await runRound(surface as RoundSurface, deps);
      if (outcome.did === "adopted" || outcome.did === "updated") options.programs.forgetVersion?.(surface as RoundSurface);
      // `program.round` is what "one program an hour" is read from: a skipped round did not begin.
      if (outcome.did !== "skipped") options.record({ level: outcome.did === "failed" ? "warn" : "info", type: "program.round", msg: describe(surface, outcome) });
      return outcome;
    } catch (error) {
      options.record({ level: "error", type: "program.round", msg: `a round stopped on an error: ${(error as Error).message}` });
      return null;
    } finally {
      running = false;
    }
  };
  // Card PU5 (small form): OpenCode has no round; the app's own file is looked at, and checked once when its version changes.
  const lookAtOpenCode = makeOpenCodeWatch({
    file: () => options.programs.binary?.("opencode") ?? "",
    stamp: options.watchStamp ?? fileStamp,
    version: (file) => {
      mkdirSync(options.workDir, { recursive: true, mode: 0o700 });
      const env = Object.fromEntries(Object.entries(options.env()).filter(([k, v]) => v !== undefined && /^(PATH|HOME|USER|LANG|TMPDIR)$/.test(k))) as Record<string, string>;
      return options.version(file, { env, cwd: options.workDir });
    },
    lastVersionChecked: () => {
      const said = options.newestEvent("program.checked", "opencode %");
      return said ? versionOfChecked(said.msg) : null;
    },
    turnsRunning: () => options.programs.running("opencode"),
    check: (file, version) => options.programs.checkProgram("opencode", file, version),
    forget: () => options.programs.forgetVersion?.("opencode"),
    record: options.record,
    notify: deps.notify,
    now: options.now ?? Date.now,
    startedAt: options.startedAt,
  });
  let watching = false;
  const watch = async (): Promise<WatchOutcome | null> => {
    if (watching || !options.programs.binary || !options.watchOpenCode?.()) return null;
    watching = true;
    try {
      return await lookAtOpenCode();
    } catch (error) {
      options.record({ level: "error", type: "program.update_failed", msg: `opencode: the look at the opencode program's file stopped on an error: ${(error as Error).message}` });
      return null;
    } finally {
      watching = false;
    }
  };
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref();
  const watchTimer = setInterval(() => void watch(), WATCH_TICK_MS);
  watchTimer.unref();
  return {
    tick,
    watch,
    stop: () => {
      clearInterval(timer);
      clearInterval(watchTimer);
    },
  };
}
