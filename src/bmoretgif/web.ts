/**
 * Publish to the web's deploy (plan 5c7455f): the public site, every published issue's page among it, put on
 * Firebase Hosting's site bmoretgif by the firebase CLI under the owner's own login on the mini.
 *
 * The CLI finds its login itself, in the daemon's HOME (the owner's LaunchAgent): it is never read, copied or
 * logged here, no token is passed, and no `firebase login` is run; a CLI that is not logged in is the failure, its
 * remedy "firebase login on the mini". Nothing is written under the running snapshot: a staging folder
 * `<data>/bmoretgif/web-deploy/` is emptied and filled each time with a firebase.json holding only the snapshot's
 * tgif entry (its public "public") and, where the settings name no site of the copy's own, the snapshot's .firebaserc; worker three's scripts/build-tgif.mjs, from the
 * snapshot, assembles public/ from the snapshot's hosting/tgif and the data dir's site files; then exactly one
 * command, `deployArgs`, with a five-minute timeout. Of its answer only the status and the release's version are kept.
 * One deploy at a time, never during a make: the caller holds the bmoretgif runner.
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Where a copy publishes: the Firebase project, and its Hosting site where the settings name one (null: the tgif target of `.firebaserc`). */
export interface WebTarget {
  project: string;
  site: string | null;
}
export const WEB_OFF = "publishing to the web is off: name your own Firebase project and Hosting site as firebase_project and firebase_site under bmoretgif.site";

/**
 * Card OS1: each copy publishes to its own site. The settings' two names; without them the source's own `.firebaserc`, as before (no copy is given one); with neither, nothing
 * is published.
 */
export function webTarget(snapshot: string, set: { firebase_project?: string | undefined; firebase_site?: string | undefined } = {}): WebTarget | null {
  if (set.firebase_project && set.firebase_site) return { project: set.firebase_project, site: set.firebase_site };
  const rc = join(snapshot, ".firebaserc");
  if (!existsSync(rc)) return null;
  const { projects } = JSON.parse(readFileSync(rc, "utf8")) as { projects?: { default?: string } };
  // "default" is the CLI's own word for the file's first project.
  return { project: projects?.default ?? "default", site: null };
}

/** The one command the runner may run (the manager's ruling on 5c7455f). */
export const deployArgs = (target: WebTarget): string[] => ["deploy", "--only", `hosting:${target.site ?? "tgif"}`, "--project", target.project, "--non-interactive", "--json"];
export const DEPLOY_TIMEOUT_MS = 5 * 60_000;
export const BUILD_TIMEOUT_MS = 2 * 60_000;
/** The LaunchAgent's PATH is short: the CLI is Homebrew's, and needs node beside it. */
export const DEPLOY_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

/** DEPLOY_PATH on the Mac; elsewhere (card P5) the user's own `~/.local/bin` after the system folders, as `ytDlpEnv` does. */
export function deployPath(platform: NodeJS.Platform, home: string): string {
  return platform === "darwin" ? DEPLOY_PATH : `${DEPLOY_PATH}:${home}/.local/bin`;
}

/** The CLI when config `bmoretgif.firebase_bin` names none: Homebrew's on the Mac, else the name, looked up on the deploy's PATH. */
export function firebaseBin(platform: NodeJS.Platform): string {
  return platform === "darwin" ? "/opt/homebrew/bin/firebase" : "firebase";
}

export interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
export type Runner = (bin: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<Ran>;

export interface WebDeployDeps {
  /** `<data>/bmoretgif`: its `site/` is deployed, its `web-deploy/` the staging folder. */
  dir: string;
  /** The running snapshot (run/current): its firebase.json, .firebaserc, scripts/build-tgif.mjs and hosting/tgif. */
  snapshot: string;
  firebase?: string;
  /** The settings' `bmoretgif.site`, for the copy's own project and Hosting site. */
  site?: Parameters<typeof webTarget>[1];
  node?: string;
  /** Injected in tests: whose PATH and CLI default to take. */
  platform?: NodeJS.Platform;
  /** Injected in tests: a stand-in for the build and the CLI. */
  run?: Runner;
}

/** A program run to its end: its exit, its output, whether it ran out of time. The runner's own, unless a test's. */
export const runFile: Runner = (bin, args, { cwd, env, timeoutMs }) =>
  new Promise((done) => {
    execFile(bin, [...args], { cwd, env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      const failed = error as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
      done({ code: failed ? (typeof failed.code === "number" ? failed.code : null) : 0, stdout: String(stdout), stderr: String(stderr), timedOut: Boolean(failed?.killed) });
    });
  });

/** The environment the build and the CLI get: the owner's HOME and user, the short PATH, nothing else of the daemon's. */
function deployEnv(platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: deployPath(platform, process.env["HOME"] ?? homedir()) };
  for (const key of ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG"] as const) if (process.env[key]) env[key] = process.env[key];
  return env;
}

/** A failure's words: its first line, short; the CLI not logged in said with its remedy. */
function said(what: string, ran: Ran, json: { error?: { message?: unknown } } | null): string {
  if (ran.timedOut) return `${what} did not finish in time`;
  const message = typeof json?.error?.message === "string" ? json.error.message : (ran.stderr.trim() || ran.stdout.trim()).split("\n").find((line) => line.trim()) ?? "";
  if (/firebase login|not logged in|failed to authenticate/i.test(message)) return `${what}: the firebase CLI is not logged in on this computer (run firebase login here)`;
  return `${what} failed${ran.code !== null ? ` (exit ${ran.code})` : ""}${message ? `: ${message.trim().slice(0, 200)}` : ""}`;
}

/** The CLI's --json answer: the object it prints, wherever it starts. */
function answerOf(stdout: string): { status?: unknown; result?: unknown; error?: { message?: unknown } } | null {
  const from = stdout.indexOf("{");
  const to = stdout.lastIndexOf("}");
  if (from < 0 || to < from) return null;
  try {
    return JSON.parse(stdout.slice(from, to + 1)) as { status?: unknown; result?: unknown; error?: { message?: unknown } };
  } catch {
    return null;
  }
}

/** The staging folder, made anew: the snapshot's tgif entry alone (public "public"), under the named site, or with its .firebaserc for the target's name. */
export function stageDeploy(deps: Pick<WebDeployDeps, "dir" | "snapshot" | "site">): string {
  const target = webTarget(deps.snapshot, deps.site);
  if (!target) throw new Error(WEB_OFF);
  const stage = join(deps.dir, "web-deploy");
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  const config = JSON.parse(readFileSync(join(deps.snapshot, "firebase.json"), "utf8")) as { hosting?: unknown };
  const hosting = (Array.isArray(config.hosting) ? config.hosting : [config.hosting]) as { target?: string }[];
  const tgif = hosting.find((entry) => entry?.target === "tgif");
  if (!tgif) throw new Error("the snapshot's firebase.json has no tgif hosting entry");
  const { target: _named, ...rest } = tgif;
  const entry = target.site ? { site: target.site, ...rest } : tgif;
  writeFileSync(join(stage, "firebase.json"), `${JSON.stringify({ hosting: [{ ...entry, public: "public" }] }, null, 2)}\n`);
  if (!target.site) copyFileSync(join(deps.snapshot, ".firebaserc"), join(stage, ".firebaserc"));
  return stage;
}

/** The site built and deployed; its release's version. Throws with what failed; the release before stays live. */
export async function deployWeb(deps: WebDeployDeps): Promise<{ version: string | null }> {
  const run = deps.run ?? runFile;
  const platform = deps.platform ?? process.platform;
  const env = deployEnv(platform);
  const stage = stageDeploy(deps);
  const target = webTarget(deps.snapshot, deps.site)!;
  const built = await run(
    deps.node ?? process.execPath,
    // `node scripts/build-tgif.mjs --site-data <dir> --out <dir>` (worker three's, a8070de): both required, the out
    // never inside the checkout or the data; it writes only there.
    [join(deps.snapshot, "scripts", "build-tgif.mjs"), "--site-data", join(deps.dir, "site"), "--out", join(stage, "public")],
    { cwd: deps.snapshot, env, timeoutMs: BUILD_TIMEOUT_MS },
  );
  if (built.code !== 0) throw new Error(said("the site's build", built, null));
  const ran = await run(deps.firebase ?? firebaseBin(platform), deployArgs(target), { cwd: stage, env, timeoutMs: DEPLOY_TIMEOUT_MS });
  const answer = answerOf(ran.stdout);
  if (ran.code !== 0 || answer?.status !== "success") throw new Error(said("the deploy", ran, answer));
  // "sites/bmoretgif/versions/<id>": the release's version, wherever the answer puts it.
  const version = /sites\/[^/"]+\/versions\/([A-Za-z0-9_-]+)/.exec(JSON.stringify(answer.result ?? null))?.[1] ?? null;
  return { version };
}
