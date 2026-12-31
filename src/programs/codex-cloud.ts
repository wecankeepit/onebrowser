/**
 * Codex Cloud's audio route (card C1, contract program-seats §23, 16 December 2026). Codex's own `exec` in the cloud sandbox hears audio
 * natively (GPT-6.3 Astra; measured by the manager: a 6 s clip, exit 0 in 32 s, the reply on stdout, the thread id and progress on stderr),
 * on the ChatGPT subscription. The cloud reads a GitHub repo, so a turn's audio goes there first.
 *
 * Per turn, one at a time (a queue): the audio is converted to mono 16 kHz 32 kbps mp3 in parts of at most 25 minutes (the N1 step; GitHub
 * refuses a file over 100 MB, and the upload is small), a shallow clone of the owner's private repo is made under `<data>/codex-cloud/`,
 * the parts are committed under `turns/<turn id>/` and pushed (no force) with the gh credential helper already on the mini, and
 * `codex exec --cloud "<prompt>" < /dev/null` runs in the clone. stdout is the reply; stderr is read for the thread id and for errors. After
 * the turn a follow-up commit `git rm`s the turn's files and pushes it; history keeps them (nothing is rewritten or deleted for good).
 *
 * `codex exec --help` has no ref or branch flag. Measured by the manager (plan, 16 December 2026): a branch pushed alone is NOT seen; the
 * cloud checks out the repository's default branch, whatever the local clone is on. So every turn pushes to main, fast-forward only; two nodes
 * do so (card CA1), and the one that comes second puts its commit on top of the other's and pushes again.
 *
 * Errors, by name: gRPC code 7 / permission denied is `crash` (not `auth_required`, which would mark the whole codex surface signed out and
 * stop its chat turns); a real sign-in sentence is `auth_required`; the usage-limit words are `allowance`; a git step that fails names the step.
 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { childEnv, runTool, type ToolOptions, type ToolResult } from "../media/tools.ts";
import type { EventLevel } from "../api/status.ts";
import { AUTH_WORDS, LIMIT_WORDS, codexUntil } from "./codex.ts";
import { buildChildEnv } from "./env.ts";
import { prepareAudio, type AudioToolDeps } from "./hermes-api.ts";
import { FOLDER_STAYS, type Kept, type KeptItem } from "./keep.ts";
import { brief, stderrTail } from "./redact.ts";
import { mediaFilesNote, TRACE_CAP, type AudioOutcome, type AudioRoute, type AudioRunContext, type TraceItem } from "./types.ts";

export interface CloudAudioConfig {
  repo: string;
}

/** The most one cloud thread is given (the turn's own deadline may be shorter). */
export const CLOUD_RUN_MS = 20 * 60_000;
const GIT_STEP_MS = 120_000;
/** Card CA1: two nodes push to the one main. How often a push that came second is made again, on top of what the other pushed; never forced. */
export const PUSH_TRIES = 5;
/** A push refused only because main moved on (or another push was landing just then), in git's own English (`LC_ALL=C`); a refusal of any other kind is not tried again. */
const BEHIND = /\[rejected\][^\n]*\((?:fetch first|non-fast-forward|stale info)\)|cannot lock ref|incorrect old value/;
const BOT = ["-c", "user.name=onebrowser", "-c", "user.email=onebrowser@users.noreply.github.com"];

export interface CloudDeps {
  config: () => CloudAudioConfig | null;
  /** `<data>/codex-cloud`: the per-turn clones. */
  root: () => string;
  binary: () => string;
  env: () => Readonly<Record<string, string | undefined>>;
  home?: string;
  git?: string;
  /** Card P1d: the Homebrew folder is put on the PATH only on a Mac (the default, as the other seams); elsewhere the PATH is the child's own. */
  platform?: NodeJS.Platform;
  run?: (bin: string, args: readonly string[], options: ToolOptions) => Promise<ToolResult>;
  tools?: AudioToolDeps;
  record?: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  runMs?: number;
}

/** Contract program-seats §37: what a `keep: false` turn leaves in the repository its audio goes through. */
const IN_HISTORY: KeptItem = { what: "the recording, in the history of the GitHub repository it goes to Codex Cloud through", why: "its file is taken out by a later change, and a repository keeps what was there before" };
const IN_REPOSITORY: KeptItem = { what: "the recording's own file, in the GitHub repository it goes to Codex Cloud through", why: "it couldn't be taken out in time; it is tried once more when onebrowser next starts" };
const IN_REPOSITORY_MAYBE: KeptItem = { what: "the recording's own file, if it got that far, in the GitHub repository it goes to Codex Cloud through", why: "it couldn't be taken out" };

const safe = (id: string) => id.replace(/[^\w-]/g, "_").slice(0, 48) || "x";
const clock = (s: number): string => `${Math.round(s * 10) / 10} s`;

/** The thread id the CLI says on stderr, measured: a line exactly `thread id: <uuid>`, the first after the stdin notice. */
export function cloudThreadId(stderr: string): string | null {
  return /^thread id: ([0-9a-f-]{36})\r?$/m.exec(stderr)?.[1] ?? null;
}

/** Why a codex exec --cloud run failed, from its exit and its stderr: the answer's kind and words. */
export function cloudFailure(code: number | null, stderr: string, now: number): AudioOutcome & { ok: false } {
  const words = stderrTail(stderr, 8, 700);
  const trace: TraceItem[] = [];
  if (/RpcStatus\s*\{\s*code:\s*7\b|\bcode:\s*7\b|permission[ _]denied|PERMISSION_DENIED/i.test(stderr)) {
    return { ok: false, kind: "crash", detail: `Codex Cloud refused the thread (permission denied, gRPC code 7): the ChatGPT account has no Codex Cloud environment for this repository, or GitHub is not connected to ChatGPT${words ? `; it said: ${brief(words, 300)}` : ""}`, trace };
  }
  if (LIMIT_WORDS.test(stderr)) {
    const until = codexUntil(stderr, now);
    return { ok: false, kind: "allowance", detail: brief(words, 300) || "the plan's usage limit is reached", ...(until ? { until } : {}), trace };
  }
  if (AUTH_WORDS.test(stderr)) return { ok: false, kind: "auth_required", detail: brief(words, 300) || "codex is not signed in to ChatGPT", trace };
  return { ok: false, kind: "crash", detail: `codex exec --cloud exited ${code ?? "without a code"}${words ? `: ${brief(words, 300)}` : ""}`, trace };
}

const BRANCH = "main";

/** What both ways to the repository run with: the runner, git, and the two environments. */
function toolsOf(deps: CloudDeps) {
  const run = deps.run ?? runTool;
  const home = deps.home ?? homedir();
  const git = deps.git ?? "git";
  const base = buildChildEnv(deps.env(), ["CODEX_HOME"]).env;
  // The gh credential helper lives in Homebrew's folder on a Mac; git never asks a terminal anything.
  const env: Record<string, string> = { ...childEnv(home), ...base, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
  if ((deps.platform ?? "darwin") === "darwin" && !/(^|:)\/opt\/homebrew\/bin(:|$)/.test(env["PATH"] ?? "")) env["PATH"] = `/opt/homebrew/bin:${env["PATH"] ?? "/usr/bin:/bin"}`;

  // Git's words in English, without its hints, which would crowd out the line that says why.
  const gitEnv = { ...env, LC_ALL: "C", GIT_ADVICE: "0" };
  return { run, git, env, gitEnv };
}

/**
 * The clone's commits pushed to main, fast-forward only. Where the other node pushed since the clone, they are put on top of its commits and pushed
 * again: each turn has a folder of its own, so there is nothing to conflict. The result of the last push, or of the pull that did not go.
 */
const pushMain = async (step: (args: readonly string[]) => Promise<ToolResult>): Promise<ToolResult> => {
  for (let attempt = 1; ; attempt++) {
    const sent = await step(["push", "--quiet", "origin", `HEAD:refs/heads/${BRANCH}`]);
    if (sent.code === 0 || attempt >= PUSH_TRIES || !BEHIND.test(sent.stderr)) return sent;
    const pulled = await step([...BOT, "pull", "--quiet", "--rebase", "origin", BRANCH]);
    if (pulled.code !== 0) return pulled;
  }
};

/** The follow-up commit that takes one turn's files out of main, made and pushed. */
async function takeOut(step: (args: readonly string[]) => Promise<ToolResult>, id: string): Promise<boolean> {
  const removed = await step(["rm", "-r", "--quiet", "--", `turns/${id}`]);
  const done = removed.code === 0 && (await step([...BOT, "commit", "--quiet", "-m", `turn ${id}: remove its audio`])).code === 0;
  return done && (await pushMain(step)).code === 0;
}

export function codexCloudTurn(deps: CloudDeps, context: AudioRunContext): Promise<AudioOutcome> {
  const config = deps.config();
  const now = deps.now ?? Date.now;
  const trace: TraceItem[] = [];
  let n = 0;
  const add = (item: Omit<TraceItem, "n">) => {
    n++;
    if (trace.length < TRACE_CAP) trace.push({ n, ...item });
  };
  const fail = (kind: Extract<AudioOutcome, { ok: false }>["kind"], detail: string): AudioOutcome => ({ ok: false, kind, detail, trace });
  if (!config) return Promise.resolve(fail("crash", "the Codex Cloud audio route is not configured (programs.surfaces.codex.cloud_audio)"));

  const { run, git, env, gitEnv } = toolsOf(deps);

  const id = safe(context.requestId);
  const dir = join(deps.root(), id);
  const repoDir = join(dir, "repo");
  const cancelled = new AbortController();
  let why: "deadline" | "cancelled" | null = null;
  const stop = (reason: NonNullable<typeof why>) => {
    if (why) return;
    why = reason;
    cancelled.abort();
  };
  const deadlineTimer = setTimeout(() => stop("deadline"), Math.max(0, context.deadlineAt - now()));
  deadlineTimer.unref();
  const cancelTimer = setInterval(() => {
    if (context.cancelled?.()) stop("cancelled");
  }, 1_000);
  cancelTimer.unref();

  const sh = (bin: string, args: readonly string[], cwd: string, timeoutMs: number) => run(bin, args, { signal: cancelled.signal, timeoutMs, env: bin === git ? gitEnv : env, cwd });
  const gitStep = async (name: string, args: readonly string[], cwd = repoDir): Promise<{ ok: true; out: string } | { ok: false; detail: string }> => {
    return stepResult(name, await sh(git, args, cwd, GIT_STEP_MS));
  };
  const stepResult = (name: string, got: ToolResult): { ok: true; out: string } | { ok: false; detail: string } => {
    if (got.stopped === "aborted" || cancelled.signal.aborted) return { ok: false, detail: why === "deadline" ? "the turn's time ran out" : "the request was cancelled" };
    if (got.code !== 0) return { ok: false, detail: `git ${name} failed${got.stopped === "timeout" ? " (it did not finish in time)" : ""}: ${brief(stderrTail(got.stderr, 4, 400), 300) || "no reason given"}` };
    return { ok: true, out: got.stdout };
  };

  return (async (): Promise<AudioOutcome> => {
    let pushed = false;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const audioDir = join(dir, "audio");
      mkdirSync(audioDir, { recursive: true, mode: 0o700 });
      const prepared = await prepareAudio(context.files, audioDir, cancelled.signal, deps.tools);
      if ("error" in prepared) return fail("crash", why === "deadline" ? "the turn's time ran out while the audio was being converted" : prepared.error);
      add({ kind: "status", name: "route", summary: `Codex Cloud, repository ${config.repo}, ${prepared.segments.length} audio part${prepared.segments.length === 1 ? "" : "s"}, pushed to main; the cloud's own model` });

      const clone = await gitStep("clone", ["clone", "--quiet", "--depth", "1", "--single-branch", "--branch", "main", `https://github.com/${config.repo}.git`, repoDir], dir);
      if (!clone.ok) return fail("crash", clone.detail);
      const turnDir = join(repoDir, "turns", id);
      mkdirSync(turnDir, { recursive: true });
      const names = prepared.segments.map((s) => {
        const name = `f${s.file}-p${s.index + 1}.mp3`;
        copyFileSync(s.path, join(turnDir, name));
        return { name, s };
      });
      const added = await gitStep("add", ["add", "--", `turns/${id}`]);
      if (!added.ok) return fail("crash", added.detail);
      const committed = await gitStep("commit", [...BOT, "commit", "--quiet", "-m", `turn ${id}: audio`]);
      if (!committed.ok) return fail("crash", committed.detail);
      const push = await pushMain((args) => sh(git, args, repoDir, GIT_STEP_MS));
      // A push cut off by the clock or a cancel may have landed: its files are taken out like any other's.
      pushed = push.code === 0 || push.stopped !== null;
      if (pushed) context.keep?.kept.add(IN_HISTORY);
      const sent = stepResult("push", push);
      if (!sent.ok) return fail("crash", sent.detail);
      add({ kind: "status", name: "pushed", summary: `${names.length} file${names.length === 1 ? "" : "s"} (${prepared.segments.reduce((sum, s) => sum + s.bytes, 0)} bytes) under turns/${id}/ pushed to ${BRANCH}` });
      if (why) return fail("crash", why === "deadline" ? "the turn's time ran out before the cloud thread started" : "the request was cancelled");

      const parts = names
        .map(({ name, s }) => `- turns/${id}/${name}: ${s.of > 1 ? `part ${s.index + 1} of ${s.of} of ` : ""}the recording ${s.name}, ${clock(s.startS)}${s.endS === null ? "" : ` to ${clock(s.endS)}`}`)
        .join("\n");
      const prompt = `Request:\n${context.input}\n\nThe audio is in this repository, as mp3 files (mono, converted from the recording; where a recording is in several parts, they run in order):\n${parts}\n\nListen to the audio directly and answer from what is said in it.${mediaFilesNote([{ mime: "audio/mpeg", path: "a.mp3" }])}`;
      const left = Math.max(1_000, Math.min(deps.runMs ?? CLOUD_RUN_MS, context.deadlineAt - now()));
      const ran = await sh(deps.binary(), ["exec", "--cloud", prompt], repoDir, left);
      const thread = cloudThreadId(ran.stderr);
      add({ kind: "status", name: "thread", summary: thread ? `Codex Cloud thread ${thread}` : "Codex Cloud thread: the stderr named none" });
      if (ran.stopped || why) {
        const word = why === "cancelled" || ran.stopped === "aborted" && why !== "deadline" ? "the request was cancelled" : "the turn's time ran out before the cloud thread answered";
        return fail("crash", word);
      }
      if (ran.code !== 0) return { ...cloudFailure(ran.code, ran.stderr, now()), trace };
      const text = ran.stdout.trim();
      if (!text) return fail("crash", "Codex Cloud answered with no text");
      add({ kind: "message", name: "reply", bytes: Buffer.byteLength(text) });
      return { ok: true, text, usage: {}, trace, model: null, finish: "stop" };
    } finally {
      clearTimeout(deadlineTimer);
      clearInterval(cancelTimer);
      // The follow-up commit that removes the turn's files; the answer stands whatever it does. It runs after the turn's own time.
      const cleaned = (async () => {
        const ok = pushed ? await cleanup() : true;
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* the folder is ours; the next turn does not need it */
        }
        if (context.keep && existsSync(dir)) {
          context.keep.kept.add(FOLDER_STAYS);
          context.keep.again();
        }
        return ok;
      })();
      const { keep } = context;
      if (!keep) await cleaned;
      else if ((await keep.kept.within(() => cleaned)) !== true) {
        keep.kept.add(IN_REPOSITORY);
        keep.again();
      }
    }

    async function cleanup(): Promise<boolean> {
      const fresh = new AbortController();
      const step = async (args: readonly string[]) => run(git, args, { signal: fresh.signal, timeoutMs: GIT_STEP_MS, env: gitEnv, cwd: repoDir });
      try {
        const ok = await takeOut(step, id);
        const line = ok ? `removed turns/${id}/ by a follow-up commit on ${BRANCH}` : `the follow-up commit that removes turns/${id}/ could not be pushed; the files remain in ${config!.repo}`;
        add({ kind: "status", name: "cleanup", ok, summary: line });
        if (!ok) deps.record?.({ level: "warn", type: "program.cloud", msg: `codex cloud: ${line}` });
        return ok;
      } catch {
        add({ kind: "status", name: "cleanup", ok: false, summary: `turns/${id}/ was not removed (the cleanup commit did not run)` });
        return false;
      }
    }
  })();
}

/**
 * Contract §37, at a start: a `keep: false` turn a stopped daemon cut off. Its clone goes, and what it pushed is taken out of main by a clone of today's: the old clone may hold a commit
 * that was never pushed, and pushing from there would put the recording where it never was.
 */
async function forgetCloudTurn(deps: CloudDeps, requestId: string, kept: Kept): Promise<void> {
  const id = safe(requestId);
  const dir = join(deps.root(), id);
  rmSync(dir, { recursive: true, force: true });
  const config = deps.config();
  if (!config) return kept.add(IN_REPOSITORY_MAYBE);
  const { run, git, gitEnv } = toolsOf(deps);
  const signal = new AbortController().signal;
  const repoDir = join(dir, "repo");
  const step = (cwd: string) => (args: readonly string[]) => run(git, args, { signal, timeoutMs: GIT_STEP_MS, env: gitEnv, cwd });
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const clone = await step(dir)(["clone", "--quiet", "--depth", "1", "--single-branch", "--branch", BRANCH, `https://github.com/${config.repo}.git`, repoDir]);
    if (clone.code !== 0) return kept.add(IN_REPOSITORY_MAYBE);
    if (!existsSync(join(repoDir, "turns", id))) return;
    kept.add(IN_HISTORY);
    if (!(await takeOut(step(repoDir), id))) kept.add(IN_REPOSITORY_MAYBE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The route a service gives `runProgramTurn` for codex. */
export function codexCloudRoute(deps: CloudDeps): AudioRoute {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    surface: "codex",
    enabled: () => deps.config() !== null,
    modelProblem: (model) => (model === undefined ? null : `the Codex Cloud audio route runs the cloud's own model; it takes no model choice (${model} was named)`),
    run: (context) => {
      // One cloud turn at a time.
      const mine = tail.then(() => codexCloudTurn(deps, context));
      tail = mine.catch(() => undefined);
      return mine;
    },
    forget: (requestId, kept) => forgetCloudTurn(deps, requestId, kept),
  };
}
