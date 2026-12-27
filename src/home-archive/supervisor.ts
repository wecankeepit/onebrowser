/**
 * Card H1 (contract proposals/home-fetch.md §8 and §9): the child-process supervisor for googlong's archive worker.
 *
 * googlong's own worker build runs as a child of the daemon, one claim per child (`node --max-old-space-size=<cap> <build>/lib/archive/main.js
 * --once`), never in the daemon: a large PDF that exhausts the child's heap ends that part, not the daemon. The child sends its own requests to the
 * Archive, so the daemon can pace them only by being asked: before each request the child asks on file descriptor 3 (a duplex pipe this opens) and
 * waits for the answer; after each it says what came back. Stdout and stderr are the child's log: written to the daemon's log and never parsed.
 *
 * Nothing here reads, prints or logs a secret. The `ARCHIVE_*` values the config names are read through the daemon's secrets mechanism (`.env`),
 * handed to the child's environment by name, and scrubbed out of every line the child prints before it is logged.
 */
import type { ChildProcess } from "node:child_process";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { realpathSync } from "node:fs";
import type { Duplex, Readable } from "node:stream";
import { scrubString, redactableValues } from "../secrets/redact.ts";
import type { ArchiveAnswer, ArchiveKind, AskReply, ClaimSession, HomeArchive } from "./index.ts";
import { cleanHost, type PrimaryAnswer, type PrimaryKind, type PrimarySession } from "./primary.ts";
import { memoryFloor, type MemoryReading } from "./memory.ts";

/** One line on fd 3, at most this long; a longer one is a breach and ends the child. */
export const MAX_LINE_BYTES = 16 * 1024;
/** Lines of a child's stdout and stderr that are logged, each way, before the rest are only counted. */
export const MAX_LOGGED_LINES = 400;
/** After a SIGTERM, how long before a SIGKILL. */
export const KILL_AFTER_MS = 10_000;
/** V8 young-generation size every child runs with (MB), as the retired launchd worker did. */
export const SEMI_SPACE_FLAG = "--max-semi-space-size=4";

/** A spawn refused for memory is asked again after this. */
export const MEMORY_RETRY_MS = 5 * 60_000;

export interface ChildSettings {
  /** Absolute path of googlong's `lib/archive/main.js` in its installed snapshot; its folder two levels up is the child's working folder. */
  script: string;
  heapMb: number;
  /** The `ARCHIVE_*` names to pass on, by name. */
  env: readonly string[];
  /** The local OCR command (`scripts/ocr`) the child is told of, or null where this node has none. */
  ocrCommand: string | null;
  claimTimeoutMs: number;
  /** Card O2: config `home_archive.ocr_page_seconds`, passed as `ONEBROWSER_OCR_PAGE_SECONDS` with the OCR command only; unset or null, nothing is passed. */
  ocrPageSeconds?: number | null;
  /** Card H2: the primary hosts (config `home_archive.primary_hosts`) the child may be granted a request to; none by default. */
  primaryHosts?: readonly string[];
}

export interface SupervisorDeps {
  archive: Pick<HomeArchive, "ask" | "told" | "pausedUntil" | "pauseReason"> & { primary?: Pick<HomeArchive["primary"], "ask" | "told" | "release" | "anyOpen" | "earliestEnd"> };
  settings: () => ChildSettings;
  /** Values of the named `ARCHIVE_*` variables, from the daemon's secrets. Never logged. */
  secrets: (names: readonly string[]) => Promise<Record<string, string>>;
  memory: () => Promise<MemoryReading>;
  /** The quiet window's end (epoch ms) where it is quiet now, else 0. */
  quietUntil: (now: number) => number;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  log: { info(object: unknown, message?: string): void; warn(object: unknown, message?: string): void; debug(object: unknown, message?: string): void };
  /**
   * Card OC1: whether the macOS OCR reads a page whole (a canary through the real command, cached until its model cache changes). Asked before each
   * spawn where the node has an OCR command; a "no" starts the child without `ONEBROWSER_OCR`, as a node with no OCR does, and never lets short text through.
   */
  ocrCheck?: (context: { othersRunning: number }) => Promise<{ ok: boolean; /** Card LO2: when the check this answer rests on was made (epoch ms), where known; a cached "yes" is the time of the check it came from. */ checkedAt?: number | null }>;
  /** The environment the child inherits besides its `ARCHIVE_*`: PATH, HOME, TMPDIR, LANG, TZ. */
  baseEnv?: () => Record<string, string>;
  spawn?: typeof spawn;
  now?: () => number;
}

/** What one child's run came to. */
export type ChildOutcome = (
  /** The child ran a claim to its end (a part uploaded, a job finished); more may remain. */
  | { end: "claimed"; report: Report; requests: RequestCounts; durationMs: number }
  /** The gate had no job to claim. */
  | { end: "none"; report: Report; requests: RequestCounts; durationMs: number }
  /** Jobs remain but not now: the child gave its claim back (`until`), or the gate said they are leased. */
  | { end: "waiting"; until: number; why: string; report: Report; requests: RequestCounts; durationMs: number }
  /** The child died, or broke the protocol, or ran past its time. */
  | { end: "died"; reason: string; code: number | null; signal: string | null; report: Report; requests: RequestCounts; durationMs: number }
  /** No child was started: memory, a stop or the quiet window. */
  | { end: "blocked"; why: string; retryAt: number; report: Report; requests: RequestCounts; durationMs: 0 }
  /** The request was cancelled or ran out of time; the child was ended. */
  | { end: "cancelled"; report: Report; requests: RequestCounts; durationMs: number }
) &
  OcrNote;

/** Card LO2 (contract home-fetch §9.4d): whether a child was told of the OCR command. */
export type OcrState = "ok" | "failed_check" | "absent";
/** Card LO2: a child ended because the OCR check failed while it ran; ISO times, the last good check absent where not known. */
export interface OcrEnded {
  startedAt: string;
  endedAt: string;
  lastGoodCheckAt?: string;
}
/**
 * Card LO2: what every outcome says of the OCR. `ocr`: "absent" where this node has no OCR command, "failed_check" where the child was started without it
 * or was ended because a check failed, else "ok". `ocrCheckedAt`: the last good check this process knows of (epoch ms; none after a restart until the first). Optional so that
 * an outcome made by hand (a test's) stays valid; the supervisor always sets `ocr`.
 */
export interface OcrNote {
  ocr?: OcrState;
  ocrCheckedAt?: number;
  ocrEnded?: OcrEnded;
}

/** A flat object of non-negative integers the child reports, summed by key. */
export type Report = Record<string, number>;
/** Card H2: `primary` counts the requests granted to each listed primary host, robots.txt apart from fetches. */
export type RequestCounts = { replay: number; cdx: number; primary: Record<string, { fetch: number; robots: number }> };

const empty = (): RequestCounts => ({ replay: 0, cdx: 0, primary: {} });

/** The child's `end` report: only non-negative integers under short plain keys survive. */
export function cleanReport(value: unknown): Report {
  const out: Report = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [key, count] of Object.entries(value as Record<string, unknown>)) {
    if (/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(key) && typeof count === "number" && Number.isInteger(count) && count >= 0 && count < 1e12) out[key] = count;
  }
  return out;
}

export type ChildMessage =
  | { type: "ask"; kind: ArchiveKind }
  | { type: "told"; status: ArchiveAnswer; kind?: ArchiveKind }
  | { type: "ask_primary"; host: string; kind: PrimaryKind }
  | { type: "told_primary"; host: string; status: PrimaryAnswer; kind?: PrimaryKind }
  | { type: "end"; end: "claimed" | "none" | "waiting"; until?: number; why: string; report: Report }
  | { type: "bad"; why: string };

/** One line of fd 3 as the supervisor understands it; anything else is `bad`. */
export function parseChildMessage(line: string): ChildMessage {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { type: "bad", why: "not JSON" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { type: "bad", why: "not an object" };
  const message = raw as Record<string, unknown>;
  const kind = message["kind"] === "replay" || message["kind"] === "cdx" ? (message["kind"] as ArchiveKind) : undefined;
  if (message["ask"] === "archive") return kind ? { type: "ask", kind } : { type: "bad", why: "ask without a kind of replay or cdx" };
  if (message["told"] === "archive") {
    const status = message["status"];
    const ok = status === "refused" || status === "dropped" || (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599);
    return ok ? { type: "told", status: status as ArchiveAnswer, ...(kind ? { kind } : {}) } : { type: "bad", why: "told with no status" };
  }
  const primaryKind = message["kind"] === "robots" || message["kind"] === "fetch" ? (message["kind"] as PrimaryKind) : undefined;
  if (message["ask"] === "primary") {
    const host = cleanHost(message["host"]);
    if (!host) return { type: "bad", why: "ask for a primary host without a host name" };
    return primaryKind ? { type: "ask_primary", host, kind: primaryKind } : { type: "bad", why: "ask for a primary host without a kind of robots or fetch" };
  }
  if (message["told"] === "primary") {
    const host = cleanHost(message["host"]);
    if (!host) return { type: "bad", why: "told of a primary host without a host name" };
    const status = message["status"];
    const ok = status === "refused" || status === "dropped" || status === "challenge" || (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599);
    return ok ? { type: "told_primary", host, status: status as PrimaryAnswer, ...(primaryKind ? { kind: primaryKind } : {}) } : { type: "bad", why: "told of a primary host with no status" };
  }
  const end = message["end"];
  if (end === "claimed" || end === "none" || end === "waiting") {
    const until = typeof message["until"] === "string" ? Date.parse(message["until"]) : NaN;
    return { type: "end", end, ...(Number.isFinite(until) ? { until } : {}), why: typeof message["why"] === "string" ? message["why"].slice(0, 200) : "", report: cleanReport(message["report"]) };
  }
  return { type: "bad", why: "no ask, told or end" };
}

const HEAP = /heap out of memory|Reached heap limit|JavaScript heap/i;

export class ChildSupervisor {
  readonly #deps: SupervisorDeps;

  constructor(deps: SupervisorDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** Run one child, one claim. Never throws for a child's own failure: that is an outcome. */
  /** `endsAt` (epoch ms): when the run this child belongs to is stopped, passed to it as `ONEBROWSER_RUN_ENDS_AT` (contract §9.4b). */
  async runOne(signal: AbortSignal, endsAt?: number): Promise<ChildOutcome> {
    this.#running += 1;
    // Card LO2: what this child's outcome says of the OCR; the run below sets it as it learns. Before any check: absent without a command, else what the last check said.
    const mark: OcrMark = { state: this.#deps.settings().ocrCommand ? (this.#lastVerdictOk === false ? "failed_check" : "ok") : "absent", ended: null };
    try {
      const outcome = await this.#runOne(signal, endsAt, mark);
      return {
        ...outcome,
        ocr: mark.state,
        ...(this.#lastGoodCheckAt !== null ? { ocrCheckedAt: this.#lastGoodCheckAt } : {}),
        ...(mark.ended ? { ocrEnded: mark.ended } : {}),
      };
    } finally {
      this.#running -= 1;
    }
  }

  /** Card OC1: how many runs are in progress, a run being the check, the child and its end; a canary never renames a model cache under another. */
  #running = 0;

  /**
   * Card LO1: the children running now that were told of the OCR, each as the way to stop it, and how many checks have failed. When a check fails, what such a
   * child read since the last good one may be short, and it goes on reading: it is ended by SIGKILL. SIGTERM would not do: googlong's worker then finishes the
   * capture in hand and uploads the part it is filling. Its job is taken up again from its last checkpoint; what it had uploaded before stays.
   */
  readonly #withOcr = new Set<() => void>();
  #ocrFailures = 0;
  /** Card LO2: the last good check known (epoch ms), and whether the latest verdict was a yes (null before any). In memory: after a restart both are unknown. */
  #lastGoodCheckAt: number | null = null;
  #lastVerdictOk: boolean | null = null;

  async #runOne(signal: AbortSignal, endsAt: number | undefined, mark: OcrMark): Promise<ChildOutcome> {
    const { archive } = this.#deps;
    const settings = this.#deps.settings();
    const report: Report = {};
    const requests = empty();
    const blocked = (why: string, retryAt: number): ChildOutcome => ({ end: "blocked", why, retryAt, report, requests, durationMs: 0 });

    const now = this.#now();
    const stopped = archive.pausedUntil(now);
    if (stopped > 0) {
      // Card H2 (contract 10.4): the Archive's stop does not stop a primary host, so a child still starts while some listed host is open; its Archive
      // asks are answered `paused` and it gives such a claim back. With every listed host stopped as well, no child starts, as before.
      const hosts = settings.primaryHosts ?? [];
      const primary = archive.primary;
      if (!primary || hosts.length === 0 || !primary.anyOpen(hosts, now)) {
        const reopens = primary && hosts.length > 0 ? primary.earliestEnd(hosts, now) : 0;
        return blocked(`paused: ${archive.pauseReason(now) ?? "stopped"}`, reopens > 0 ? Math.min(stopped, reopens) : stopped);
      }
    }
    const quiet = this.#deps.quietUntil(now);
    if (quiet > 0) return blocked("the quiet window", quiet);
    const floor = memoryFloor(await this.#deps.memory());
    if (!floor.ok) return blocked(`memory: ${floor.why}`, now + MEMORY_RETRY_MS);
    if (signal.aborted) return { end: "cancelled", report, requests, durationMs: 0 };

    // Node resolves symlinks in a module's own URL but not in process.argv[1], so a child started through a folder like `<worker home>/current/...`
    // fails googlong's "am I the main module" test and exits at once, silently. The path is resolved at each spawn (a new install moves the link),
    // and the working folder comes from the resolved path.
    let script: string;
    try {
      script = realpathSync(settings.script);
    } catch (error) {
      const why = `could not be started: its path ${(error as NodeJS.ErrnoException).code ?? "cannot be resolved"}`;
      this.#deps.record({ level: "warn", type: "home_archive.child_died", msg: `the archive worker child ${why} (no child was spawned); the gate's lease expiry resumes its job` });
      return { end: "died", reason: why, code: null, signal: null, report, requests, durationMs: 0 };
    }

    // Card OC1: the OCR is told to the child only if it read the canary page whole. The first check may take a cold half minute, so it comes before the
    // spawn and outside the child's claim time; a check that cannot be made counts as a "no", never as short text let through.
    let ocrCommand = settings.ocrCommand;
    let failuresSeen = this.#ocrFailures;
    if (ocrCommand && this.#deps.ocrCheck) {
      const verdict: { ok: boolean; checkedAt?: number | null } = await this.#deps.ocrCheck({ othersRunning: this.#running - 1 }).catch(() => ({ ok: false }));
      this.#lastVerdictOk = verdict.ok;
      if (verdict.ok) {
        // Card LO2 (the Linux worker's reading): this child is told of the OCR, so it says "ok", whatever the verdict before this one was (the opening state is the last verdict's, and a yes after a no must lift it).
        mark.state = "ok";
        const at = verdict.checkedAt ?? this.#now();
        this.#lastGoodCheckAt = Math.max(this.#lastGoodCheckAt ?? 0, Number.isFinite(at) ? at : this.#now());
      }
      if (!verdict.ok) {
        ocrCommand = null;
        mark.state = "failed_check";
        this.#ocrFailures += 1;
        for (const end of [...this.#withOcr]) end();
      }
      failuresSeen = this.#ocrFailures;
      if (signal.aborted) return { end: "cancelled", report, requests, durationMs: 0 };
    }
    const values = await this.#deps.secrets(settings.env);
    // Another run's check failed since this one's passed: this child is not told of the OCR either.
    if (this.#ocrFailures !== failuresSeen) {
      ocrCommand = null;
      mark.state = "failed_check";
    }
    const scrub = redactableValues(values);
    const env: Record<string, string> = { ...(this.#deps.baseEnv?.() ?? defaultBaseEnv()), ...values, ONEBROWSER_ARCHIVE_FD: "3", ...(endsAt !== undefined ? { ONEBROWSER_RUN_ENDS_AT: new Date(endsAt).toISOString() } : {}), ...(ocrCommand ? { ONEBROWSER_OCR: ocrCommand, ...(settings.ocrPageSeconds ? { ONEBROWSER_OCR_PAGE_SECONDS: String(settings.ocrPageSeconds) } : {}), ...(process.env["ONEBROWSER_OCR_HOME"] ? { ONEBROWSER_OCR_HOME: process.env["ONEBROWSER_OCR_HOME"] } : {}) } : {}) };
    // The semi-space flag is the one the retired launchd worker ran with beside its heap cap, so the child's memory matches what googlong measured.
    const args = [`--max-old-space-size=${settings.heapMb}`, SEMI_SPACE_FLAG, script, "--once"];
    const cwd = script.replace(/\/lib\/archive\/[^/]+$/, "") || "/";
    const started = this.#now();
    const child = (this.#deps.spawn ?? spawn)(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe", "pipe"] }) as ChildProcess;
    this.#deps.log.info({ pid: child.pid, heapMb: settings.heapMb, args, cwd }, "home-archive: a worker child started");

    const session: ClaimSession = { cdx: 0 };
    const primarySession: PrimarySession = { open: new Map() };
    const primaryHosts = settings.primaryHosts ?? [];
    const logs = { lines: 0, dropped: 0, tail: [] as string[] };
    let ended: Extract<ChildMessage, { type: "end" }> | null = null;
    let gaveBack: number | null = null;
    let breach: string | null = null;
    let timedOut = false;
    let cancelled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let ocrFailed = false;
    const endForOcr = () => {
      ocrFailed = true;
      // Card LO2: said in the report, with the last good check as it stood when this one failed (a failure never moves it).
      mark.state = "failed_check";
      mark.ended = { startedAt: new Date(started).toISOString(), endedAt: new Date(this.#now()).toISOString(), ...(this.#lastGoodCheckAt !== null ? { lastGoodCheckAt: new Date(this.#lastGoodCheckAt).toISOString() } : {}) };
      child.kill("SIGKILL");
    };
    if (ocrCommand) this.#withOcr.add(endForOcr);

    const kill = (reason: "timeout" | "cancel" | "breach") => {
      if (reason === "timeout") timedOut = true;
      if (reason === "cancel") cancelled = true;
      child.kill("SIGTERM");
      killTimer ??= setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
      killTimer.unref?.();
    };

    const logLine = (stream: "stdout" | "stderr", line: string) => {
      const text = scrubString(line.slice(0, 1000), scrub);
      logs.tail.push(text);
      if (logs.tail.length > 20) logs.tail.shift();
      if (logs.lines >= MAX_LOGGED_LINES) {
        logs.dropped += 1;
        return;
      }
      logs.lines += 1;
      this.#deps.log.info({ pid: child.pid, stream }, `home-archive child: ${text}`);
    };
    const reader = (stream: Readable | null, name: "stdout" | "stderr") => {
      if (!stream) return;
      let held = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        held += chunk;
        let at: number;
        while ((at = held.indexOf("\n")) >= 0) {
          logLine(name, held.slice(0, at));
          held = held.slice(at + 1);
        }
        if (held.length > 8192) {
          logLine(name, held);
          held = "";
        }
      });
      stream.on("end", () => held && logLine(name, held));
      stream.on("error", () => undefined);
    };
    reader(child.stdout, "stdout");
    reader(child.stderr, "stderr");

    // The pacing channel: one line in, one answer out, in order.
    const channel = child.stdio[3] as Duplex | null;
    let chain: Promise<void> = Promise.resolve();
    const reply = (value: AskReply) => {
      if (!value.go) gaveBack = Date.parse(value.until);
      if (channel && !channel.destroyed && channel.writable) channel.write(`${JSON.stringify(value)}\n`);
    };
    const handle = async (message: ChildMessage) => {
      switch (message.type) {
        case "ask": {
          const answer = await archive.ask(message.kind, session);
          if (answer.go) requests[message.kind] += 1;
          reply(answer);
          return;
        }
        case "told":
          archive.told(message.status, message.kind);
          return;
        case "ask_primary": {
          // `go:false` here is "send nothing to that host now", not "give the claim back": it is not the child's `gaveBack`.
          const answer = archive.primary ? await archive.primary.ask(message.host, message.kind, primaryHosts, primarySession) : ({ go: false, until: new Date(this.#now()).toISOString(), why: "host_not_allowed" } as AskReply);
          if (answer.go) {
            const count = (requests.primary[message.host] ??= { fetch: 0, robots: 0 });
            count[message.kind] += 1;
          }
          if (channel && !channel.destroyed && channel.writable) channel.write(`${JSON.stringify(answer)}\n`);
          return;
        }
        case "told_primary":
          archive.primary?.told(message.host, message.kind, message.status, primarySession);
          return;
        case "end":
          ended = message;
          return;
        default:
          breach = message.why;
          kill("breach");
      }
    };
    if (channel) {
      let held = "";
      channel.setEncoding("utf8");
      channel.on("data", (chunk: string) => {
        held += chunk;
        let at: number;
        while ((at = held.indexOf("\n")) >= 0) {
          const line = held.slice(0, at);
          held = held.slice(at + 1);
          if (line.trim() === "") continue;
          const message = parseChildMessage(line);
          chain = chain.then(() => handle(message)).catch((error: unknown) => this.#deps.log.warn({ err: (error as Error).message }, "home-archive: a child's message could not be handled"));
        }
        if (Buffer.byteLength(held) > MAX_LINE_BYTES) {
          held = "";
          breach = "a line on the pacing channel over 16 KiB";
          kill("breach");
        }
      });
      channel.on("error", () => undefined);
    }

    const onAbort = () => kill("cancel");
    signal.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(() => kill("timeout"), settings.claimTimeoutMs);
    timeout.unref?.();

    const exit = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      let done = false;
      const finish = (code: number | null, sig: string | null) => {
        if (done) return;
        done = true;
        resolve({ code, signal: sig });
      };
      child.once("error", (error) => {
        this.#deps.log.warn({ err: (error as Error).message }, "home-archive: the worker child could not be started");
        breach ??= `could not be started: ${(error as Error).message}`;
        finish(null, null);
      });
      child.once("close", (code, sig) => finish(code, sig));
    });
    clearTimeout(timeout);
    this.#withOcr.delete(endForOcr);
    archive.primary?.release(primarySession);
    if (killTimer) clearTimeout(killTimer);
    signal.removeEventListener("abort", onAbort);
    await chain;
    if (logs.dropped > 0) this.#deps.log.info({ pid: child.pid, dropped: logs.dropped }, "home-archive: more child output than is logged");

    const durationMs = this.#now() - started;
    const endMessage = ended as Extract<ChildMessage, { type: "end" }> | null;
    const reported = endMessage?.report ?? {};
    if (cancelled) return { end: "cancelled", report: reported, requests, durationMs };

    if (endMessage && exit.code === 0 && !breach && !timedOut) {
      if (endMessage.end === "waiting") return { end: "waiting", until: endMessage.until ?? gaveBack ?? this.#now(), why: endMessage.why || "the gate has no job to claim now", report: reported, requests, durationMs };
      return { end: endMessage.end, report: reported, requests, durationMs };
    }
    // A child that was told "not now" and left cleanly without saying `end` has still given its claim back.
    if (!endMessage && exit.code === 0 && gaveBack !== null && !breach && !timedOut) {
      return { end: "waiting", until: gaveBack, why: "the child left after being told to wait", report: reported, requests, durationMs };
    }
    const why = ocrFailed ? "was ended because the OCR check failed while it was running, so that no text read since is sent" : breach ? `broke the pacing protocol: ${breach}` : timedOut ? `ran past ${Math.round(settings.claimTimeoutMs / 60_000)} min` : logs.tail.some((line) => HEAP.test(line)) || exit.signal === "SIGABRT" ? "ran out of heap" : exit.code === 0 ? "exited without saying how its claim ended" : `exited with ${exit.code ?? exit.signal ?? "no status"}`;
    this.#deps.record({ level: "warn", type: "home_archive.child_died", msg: `the archive worker child ${why} after ${Math.round(durationMs / 1000)} s (exit ${exit.code ?? "none"}${exit.signal ? `, ${exit.signal}` : ""}); the gate's lease expiry resumes its job` });
    return { end: "died", reason: why, code: exit.code, signal: exit.signal, report: reported, requests, durationMs };
  }
}

/** Card LO2: one child's OCR state while its run goes on (see `OcrNote`). */
interface OcrMark {
  state: OcrState;
  ended: OcrEnded | null;
}

/** What a child inherits besides its own names: enough to find node's libraries and its temp folder, nothing of the daemon's keys. */
export function defaultBaseEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ"]) {
    const value = process.env[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}
