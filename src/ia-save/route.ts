/**
 * Card SP1b (contract proposals/ia-save.md): the `ia_save` route, held open while the Archive makes the capture.
 *
 * One request, in order: the request is read; the keys must be there and not rejected; the route's own and the Archive's one budget's stops are read;
 * the address is checked (`checkUrl`, every refusal by name); the target host and the URL's own day are read; the owner's open sessions are read
 * (`/save/status/user`, none under 1 available); then one capture is asked for, and the status is polled until it ends or the run is spent.
 *
 * Every call to the Archive (the user status, the capture, each poll) takes a slot first (`SaveBudget.step`): refused by name while the `home-archive`
 * stop is set, otherwise a slot from the kind's own pacer and from the one budget's base (so the Archive sees every call in its one figure),
 * counted, and the stop read again after the wait. The figures are the manager's of 22 December 2026: one capture at a time, 20 s between capture
 * starts, 300 a day, the same URL 2 a day, polls 5 s apart. None is loosened here.
 *
 * What stops what (the Archive's own words against the target's):
 *   - an HTTP 429, a 5xx run, a refused or dropped connection from web.archive.org: `HomeArchive.told`, the one budget, an hour at least;
 *   - an `error:too-many-requests` is the TARGET's 429: that host waits 20 s and nothing else is stopped;
 *   - `error:max-daily-bandwidth` stops this route until local midnight; the keys rejected (401/403) stops it for good, said once;
 *   - `blocked` and `blocked-url` are remembered for the host (a week, the ledger's) and refused by name next time without a call.
 * The keys are read inside the client at each call and appear nowhere here.
 */
import { failure, type ErrorEnvelope } from "../consumers/googlong/envelope.ts";
import { retryAfterMs, type HomeArchive } from "../home-archive/index.ts";
import { acquireAll, PacedError, type Lever, type Limits, type Pacer } from "../policy/pacing.ts";
import { checkUrl, type PolicyContext } from "./policy.ts";
import { classifyHttp, mapStatusExt } from "./status.ts";
import { parseIaSaveRequest, successAnswer, type IaSaveSuccess } from "./index.ts";
import type { SpnClient, SpnReply, SpnStatus } from "./client.ts";

export const SAVE_GAP_MS = 20_000;
export const SAVES_PER_DAY = 300;
export const POLL_GAP_MS = 5_000;
export const URL_PER_DAY = 2;
/** The Archive's own capture limit is two minutes; the run is that and a margin. */
export const MAX_RUN_MS = 130_000;
export const ROUTE_BUDGET_MS = MAX_RUN_MS + 20_000;
export const HOST_PAUSE_MS = 20_000;
export const BLOCKED_HOST_MS = 7 * 24 * 3_600_000;
const SAVE_WAIT_MS = 25_000;
/** The Archive budget's own gap of 10 s, and a margin. */
const SHORT_WAIT_MS = 12_000;
const NO_CAPS = 1_000_000_000;

const LIMITS = {
  save: { min_interval_ms: SAVE_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: SAVES_PER_DAY } satisfies Limits,
  savepoll: { min_interval_ms: POLL_GAP_MS, jitter_ms: 0, max_per_hour: NO_CAPS, max_per_day: NO_CAPS } satisfies Limits,
};

export type SaveStep = "status" | "capture" | "poll";

/** The home address's one Archive budget is stopped: the request ends. */
export class SaveStopped extends Error {
  readonly until: number;
  constructor(until: number, reason: string) {
    super(`home-archive is stopped until ${new Date(until).toISOString()}: ${reason}`);
    this.name = "SaveStopped";
    this.until = until;
  }
}

export interface SaveHost {
  identityPacer(key: string, limits: Limits): Pacer;
  readonly homeArchive: HomeArchive;
}

export class SaveBudget {
  readonly #host: SaveHost;
  constructor(host: SaveHost) {
    this.#host = host;
  }

  #levers(step: SaveStep): Lever[] {
    const base = { pacer: this.#host.homeArchive.base(), label: "home-archive" };
    if (step === "status") return [base];
    const own = step === "capture" ? "save" : "savepoll";
    return [{ pacer: this.#host.identityPacer(`home-archive:${own}`, LIMITS[own]), label: `home-archive ${own}` }, base];
  }

  #stopped(now: number): void {
    const archive = this.#host.homeArchive;
    const until = archive.pausedUntil(now);
    if (until > 0) throw new SaveStopped(until, archive.pauseReason(now) ?? "stopped");
  }

  /** One call's slot: refused while the stop is set, a slot from both pacers (waiting for the kind's gap), counted on both, the stop read again. */
  async step(step: SaveStep, maxWaitMs: number = step === "capture" ? SAVE_WAIT_MS : SHORT_WAIT_MS): Promise<void> {
    this.#stopped(Date.now());
    const levers = this.#levers(step);
    await acquireAll(levers, maxWaitMs);
    const at = Date.now();
    for (const lever of levers) lever.pacer.record(at);
    this.#stopped(at);
  }
}

/** What the route remembers: kept by the store where one is wired (SP1c), in memory otherwise. Days are local days. */
export interface SaveLedger {
  blockedHost(host: string, now: number): boolean;
  rememberBlocked(host: string, now: number): void;
  hostPausedUntil(host: string, now: number): number;
  pauseHost(host: string, until: number): void;
  urlToday(key: string, now: number): number;
  noteUrl(key: string, now: number): void;
  /** The route's own stop (the day's bandwidth): the epoch ms it ends, 0 for none. */
  stoppedUntil(now: number): number;
  stopUntil(until: number): void;
  keysRejected(): boolean;
  rejectKeys(): void;
}

export function memoryLedger(): SaveLedger {
  const blocked = new Map<string, number>();
  const paused = new Map<string, number>();
  const urls = new Map<string, { day: string; n: number }>();
  let stop = 0;
  let rejected = false;
  const day = (now: number) => new Date(now).toDateString();
  return {
    blockedHost: (host, now) => (blocked.get(host) ?? 0) > now,
    rememberBlocked: (host, now) => void blocked.set(host, now + BLOCKED_HOST_MS),
    hostPausedUntil: (host, now) => ((paused.get(host) ?? 0) > now ? paused.get(host)! : 0),
    pauseHost: (host, until) => void paused.set(host, until),
    urlToday: (key, now) => (urls.get(key)?.day === day(now) ? urls.get(key)!.n : 0),
    noteUrl: (key, now) => void urls.set(key, { day: day(now), n: (urls.get(key)?.day === day(now) ? urls.get(key)!.n : 0) + 1 }),
    stoppedUntil: (now) => (stop > now ? stop : 0),
    stopUntil: (until) => void (stop = Math.max(stop, until)),
    keysRejected: () => rejected,
    rejectKeys: () => void (rejected = true),
  };
}

export function nextLocalMidnight(now: number): number {
  const date = new Date(now);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

/** The same address is the same capture: no fragment, a trailing slash on a bare host is not a difference. */
export function urlKey(url: string): string {
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.toString();
}

export interface SaveDeps {
  client: Pick<SpnClient, "userStatus" | "capture" | "status">;
  budget: Pick<SaveBudget, "step">;
  archive: Pick<HomeArchive, "told" | "pausedUntil" | "pauseReason">;
  ledger: SaveLedger;
  /** Whether both keys are named in the secrets (a presence check: nothing is read). */
  hasKeys: () => Promise<boolean>;
  /** The registrable domains of every site a profile signs in to, and the daemons' own hosts. Read at each request: the config reloads. */
  policy: () => Omit<PolicyContext, "blockedHost">;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
  /** The run, for a test that need not wait two minutes. */
  maxRunMs?: number;
}

export interface IaSaveRoute {
  handle(document: { body: Record<string, unknown> }, signal: AbortSignal, isCancelled?: () => Promise<boolean | null>): Promise<IaSaveSuccess | ErrorEnvelope>;
}

function secondsUntil(until: number, now: number): number {
  return Math.max(1, Math.ceil((until - now) / 1000));
}

export function makeIaSaveRoute(deps: SaveDeps): IaSaveRoute {
  const now = () => (deps.now ?? Date.now)();

  const timedOut = (jobId: string | null, why: string): ErrorEnvelope => {
    const envelope = failure("timeout", why, 30);
    if (jobId) envelope.error.job_id = jobId;
    return envelope;
  };

  /** What a non-2xx answer of web.archive.org itself means, for any of the three calls. */
  const httpFailure = (reply: Extract<SpnReply<unknown>, { kind: "http" }>, what: string, jobId: string | null): ErrorEnvelope => {
    const kind = classifyHttp(reply.status);
    if (kind === "key_rejected") {
      if (!deps.ledger.keysRejected()) {
        deps.ledger.rejectKeys();
        deps.record({ level: "warn", type: "ia_save.keys_rejected", msg: `ia_save: the Archive answered ${reply.status} to the keys; the route is stopped until they are entered again` });
      }
      return failure("upstream", `the Archive rejected the account's keys (${reply.status}); the route is stopped until the owner enters them again`);
    }
    if (kind === "rate_limited") {
      deps.archive.told(429, undefined, retryAfterMs(reply.retryAfter, now()));
      const until = deps.archive.pausedUntil(now());
      return failure("rate_limited", `the Archive answered 429 to the ${what}; home-archive is stopped`, secondsUntil(until, now()));
    }
    if (kind === "archive_error") {
      deps.archive.told(reply.status);
      const until = deps.archive.pausedUntil(now());
      return until > 0 ? failure("rate_limited", `the Archive answered ${reply.status} to the ${what}; home-archive is stopped`, secondsUntil(until, now())) : failure("upstream", `the Archive answered ${reply.status} to the ${what}`);
    }
    if (reply.status === 404 && jobId) return failure("not_found", "the Archive no longer holds that job (its status is kept about an hour)");
    return failure("upstream", `the Archive answered ${reply.status} to the ${what}`);
  };

  /** A failed reply (anything but `ok`) as the contract's envelope. */
  const failed = (reply: Exclude<SpnReply<unknown>, { kind: "ok" }>, what: string, jobId: string | null): ErrorEnvelope => {
    switch (reply.kind) {
      case "http":
        return httpFailure(reply, what, jobId);
      case "refused":
      case "dropped": {
        deps.archive.told(reply.kind);
        return failure("rate_limited", `the connection to the Archive was ${reply.kind} on the ${what}; home-archive is stopped`, secondsUntil(deps.archive.pausedUntil(now()), now()));
      }
      case "unreachable":
        return failure("upstream", `the Archive could not be reached for the ${what}`);
      case "malformed":
        return failure("upstream", `the Archive's answer to the ${what} was not what its API documents`);
      case "no_keys":
        return failure("not_enabled", "ia_save: the account's keys are not named in this daemon's secrets");
    }
  };

  const budgeted = async (step: SaveStep): Promise<ErrorEnvelope | null> => {
    try {
      await deps.budget.step(step);
      return null;
    } catch (error) {
      if (error instanceof SaveStopped) return failure("rate_limited", `ia_save: ${error.message}`, secondsUntil(error.until, now()));
      if (error instanceof PacedError) {
        const wait = secondsUntil(Date.parse(error.nextAllowedAt), now());
        if (error.name === "HeldElsewhereError") return failure("rate_limited", "ia_save: home-archive is held by the other node", Math.max(wait, 60));
        return failure("rate_limited", `ia_save: the next slot is at ${error.nextAllowedAt} (${error.lever})`, wait);
      }
      throw error;
    }
  };

  /** What an `error` status asks of us, and the contract's envelope for it. */
  const errored = (status: SpnStatus, host: string | null, key: string | null): ErrorEnvelope => {
    const mapped = mapStatusExt(status.statusExt);
    const ext = status.statusExt ?? "an error with no status_ext";
    const effect = mapped.effect;
    const at = now();
    if (effect.kind === "host_pause" && host) deps.ledger.pauseHost(host, at + effect.ms);
    if (effect.kind === "remember_blocked" && host) deps.ledger.rememberBlocked(host, at);
    if (effect.kind === "archive_error") deps.archive.told(500);
    if (effect.kind === "url_done_today" && key) for (let n = deps.ledger.urlToday(key, at); n < URL_PER_DAY; n++) deps.ledger.noteUrl(key, at);
    if (effect.kind === "stop_until_midnight") {
      const until = nextLocalMidnight(at);
      deps.ledger.stopUntil(until);
      deps.record({ level: "warn", type: "ia_save.day_stopped", msg: `ia_save: the account's day of bandwidth is spent (${ext}); stopped until ${new Date(until).toISOString()}` });
      return failure("rate_limited", `the account's day of bandwidth is spent (${ext})`, secondsUntil(until, at));
    }
    const detail = status.message ? `: ${status.message.slice(0, 200)}` : "";
    if (mapped.code === "blocked_host") return failure("blocked_host", `the Archive said ${host ?? "that host"} blocks capture (${ext})${detail}`);
    if (effect.kind === "host_pause") return failure("rate_limited", `${host ?? "the host"} answered the Archive with 429 (${ext}); it waits ${effect.ms / 1000} s`, effect.ms / 1000);
    if (mapped.code === "rate_limited") return failure("rate_limited", `the Archive refused the capture (${ext})${detail}`, mapped.retryAfterSec ?? secondsUntil(nextLocalMidnight(at), at));
    return failure("upstream", `the Archive could not capture it (${ext})${detail}`);
  };

  return {
    async handle(document, signal, isCancelled) {
      const parsed = parseIaSaveRequest(document.body);
      if ("ok" in parsed) return parsed;
      if (!(await deps.hasKeys())) return failure("not_enabled", "ia_save: the account's keys are not named in this daemon's secrets");
      if (deps.ledger.keysRejected()) return failure("not_enabled", "ia_save: the Archive rejected the account's keys; the route is stopped until the owner enters them again");
      const start = now();
      const routeStop = deps.ledger.stoppedUntil(start);
      if (routeStop > 0) return failure("rate_limited", "ia_save: the account's day of bandwidth is spent", secondsUntil(routeStop, start));
      const archiveStop = deps.archive.pausedUntil(start);
      if (archiveStop > 0) return failure("rate_limited", `ia_save: home-archive is stopped: ${deps.archive.pauseReason(start) ?? "stopped"}`, secondsUntil(archiveStop, start));

      let jobId: string | null = null;
      let requested: string | null = null;
      let host: string | null = null;
      let key: string | null = null;

      if (parsed.kind === "job") {
        jobId = parsed.jobId;
      } else {
        const checked = checkUrl(parsed.url, { ...deps.policy(), blockedHost: (h) => deps.ledger.blockedHost(h, start) });
        if (checked.refused) return failure(checked.code, checked.message);
        requested = checked.url;
        host = checked.host;
        key = urlKey(checked.url);
        const hostStop = deps.ledger.hostPausedUntil(host, start);
        if (hostStop > 0) return failure("rate_limited", `${host} answered the Archive with 429 a moment ago; it waits`, secondsUntil(hostStop, start));
        if (deps.ledger.urlToday(key, start) >= URL_PER_DAY) return failure("rate_limited", `that address has been captured ${URL_PER_DAY} times today`, secondsUntil(nextLocalMidnight(start), start));

        const gate = await budgeted("status");
        if (gate) return gate;
        const user = await deps.client.userStatus();
        if (user.kind !== "ok") return failed(user, "user status", null);
        deps.archive.told(200);
        if (user.value.available < 1) return failure("rate_limited", "the account has no capture session free (user-session-limit)", 30);

        const slot = await budgeted("capture");
        if (slot) return slot;
        deps.ledger.noteUrl(key, now());
        const made = await deps.client.capture(requested, parsed.fresh);
        if (made.kind !== "ok") return failed(made, "capture", null);
        deps.archive.told(200);
        jobId = made.value.jobId;
        const finished = made.value.finished;
        if (finished) {
          if (finished.status === "error") return errored(finished, host, key);
          const answer = successAnswer(requested, finished, parsed.why, true);
          if (!answer) return failure("upstream", "the Archive's answer carried no capture time");
          deps.record({ level: "info", type: "ia_save.captured", msg: `ia_save: ${host} already captured recently (${parsed.why.slice(0, 80)})` });
          return answer;
        }
        if (!jobId) return failure("upstream", "the Archive's answer carried no job id");
      }

      const deadline = start + (deps.maxRunMs ?? MAX_RUN_MS);
      while (now() < deadline) {
        if (signal.aborted) return timedOut(jobId, "ia_save: the request was ended; ask again with the job_id");
        if ((await isCancelled?.()) === true) return timedOut(jobId, "ia_save: cancelled; the capture goes on at the Archive, ask again with the job_id");
        const slot = await budgeted("poll");
        if (slot) return slot.error.code === "rate_limited" && jobId ? Object.assign(slot, { error: { ...slot.error, job_id: jobId } }) : slot;
        const reply = await deps.client.status(jobId!);
        if (reply.kind !== "ok") return failed(reply, "status", jobId);
        deps.archive.told(200);
        const status = reply.value;
        if (status.status === "pending") continue;
        if (status.status === "error") return errored(status, host, key);
        const shown = requested ?? status.originalUrl;
        if (!shown) return failure("upstream", "the Archive's status carried no address");
        const answer = successAnswer(shown, status, parsed.why, false);
        if (!answer) return failure("upstream", "the Archive's answer carried no capture time");
        deps.record({ level: "info", type: "ia_save.captured", msg: `ia_save: captured ${host ?? new URL(shown).hostname} in ${status.durationSec ?? "?"} s (${parsed.why.slice(0, 80)})` });
        return answer;
      }
      return timedOut(jobId, "ia_save: the capture is still running; ask again with the job_id");
    },
  };
}

/** The route as the queue holds it where the daemon was not given the real one: the request is checked, and it says it is not switched on. */
export function makeIaSaveNotEnabled(): IaSaveRoute {
  return {
    async handle(document) {
      const parsed = parseIaSaveRequest(document.body);
      if ("ok" in parsed) return parsed;
      return failure("not_enabled", "ia_save: capturing through the owner's archive.org account is not switched on at this daemon");
    },
  };
}
