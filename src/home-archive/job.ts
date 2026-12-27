/**
 * Card H1 (contract proposals/home-fetch.md §8 and §9): the `home_job` route, googlong's only.
 *
 * Body `{ "kind": "googlong-archive", "max_run_s"?: n }`: "run googlong's archive jobs". The holder of `home-archive` claims it (the claim gate)
 * and runs one child after another, one claim each, until the gate has no job, a stop or the quiet window comes, the memory floor is not met, the
 * run's time is used or the client's `cancel` is set. It answers `done`, `waiting` (with `retryAt`), `cancelled` or `failed`, with counts. The
 * checkpoint, the lease and the upload are googlong's gate's own; nothing about a job lives on this node but the child running now.
 */
import { failure, type ErrorEnvelope } from "../consumers/googlong/envelope.ts";
import type { RequestDocument } from "../consumers/googlong/requests.ts";
import type { ChildOutcome, ChildSupervisor, OcrEnded, OcrState, Report, RequestCounts } from "./supervisor.ts";

export const MAX_RUN_DEFAULT_S = 1_800;
export const MAX_RUN_MIN_S = 60;
export const MAX_RUN_MAX_S = 21_600;
/** The answer is written this long before the worker's budget would end the request, which is `max_run_s` and this. */
export const BUDGET_SLACK_MS = 90_000;
/**
 * A child still running this long after `max_run_s` is stopped by the route itself (contract §9.4b), so that the answer, with the report, is written
 * before the worker's budget ends the request as a timeout: the supervisor's SIGKILL comes 10 s after its SIGTERM, inside the 20 s left.
 */
export const RUN_STOP_AFTER_MS = 70_000;
/** How often an open request looks at its document's `cancel`. */
export const CANCEL_EVERY_MS = 15_000;
/** After a child dies the next is started this much later, and three deaths in a row end the request `failed`. */
export const DEATH_BACKOFF_MS = 60_000;
export const DEATHS_FAILED = 3;

export interface HomeJobReport {
  claims: number;
  children: number;
  ended: { claimed: number; none: number; waiting: number; died: number };
  requests: RequestCounts;
  /** Whatever the children reported, summed by key (`bytesIn`, `bytesOut`, `ocrPages`, `parts`, …). */
  totals: Report;
  startedAt: string;
  endedAt: string;
  /** Why the run stopped short of `done`, in words; null when it finished. */
  stop: string | null;
  /** Card LO2 (contract home-fetch §9.4d): "ok" where every child was told of the OCR, "failed_check" where one was started without it or ended for a failed check, "absent" where the node has no OCR command. */
  ocr: OcrState;
  /** Card LO2: the last good check this node knows of (ISO); absent when there is none. */
  ocrCheckedAt?: string;
  /** Card LO2: the children ended because the check failed while they ran; absent when there are none. */
  ocrEnded?: OcrEnded[];
}

export type HomeJobEnvelope =
  | { ok: true; route: "home_job"; status: "done" | "waiting" | "cancelled"; retryAt?: string; why?: string; report: HomeJobReport }
  | { ok: false; route: "home_job"; status: "failed"; error: { code: "upstream" | "timeout"; message: string }; report: HomeJobReport };

export interface HomeJobRequest {
  kind: "googlong-archive";
  maxRunMs: number;
}

/** The body, or the `bad_request` that says what is wrong with it. */
export function homeJobRequestFrom(body: Record<string, unknown>): HomeJobRequest | ErrorEnvelope {
  if (body["kind"] !== "googlong-archive") return failure("bad_request", 'the body must carry "kind": "googlong-archive"');
  const given = body["max_run_s"];
  if (given !== undefined && (typeof given !== "number" || !Number.isInteger(given) || given < MAX_RUN_MIN_S || given > MAX_RUN_MAX_S)) {
    return failure("bad_request", `max_run_s must be a whole number of seconds from ${MAX_RUN_MIN_S} to ${MAX_RUN_MAX_S}`);
  }
  for (const key of Object.keys(body)) if (!["kind", "max_run_s", "cancel"].includes(key)) return failure("bad_request", `the body carries "${key}", which this route does not take`);
  return { kind: "googlong-archive", maxRunMs: ((given as number | undefined) ?? MAX_RUN_DEFAULT_S) * 1000 };
}

/** How long the worker lets the request run: its run, and a margin to write the answer in. */
export function homeJobBudgetMs(document: { body: Record<string, unknown> }): number {
  const request = homeJobRequestFrom(document.body);
  return ("ok" in request ? MAX_RUN_DEFAULT_S * 1000 : request.maxRunMs) + BUDGET_SLACK_MS;
}

export interface HomeJobRoute {
  /** `isCancelled`: whether the client has set `cancel` on this request's document (the queue's own store reads it); null where it could not be read. */
  handle(document: RequestDocument, signal: AbortSignal, isCancelled: (id: string) => Promise<boolean | null>): Promise<HomeJobEnvelope | ErrorEnvelope>;  /** Card R1j: a request is being handled here, a child running or about to (a hand-back of `home-archive` waits for it). */
  busy?(): boolean;
}

export interface HomeJobDeps {
  supervisor: Pick<ChildSupervisor, "runOne">;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
  /** Overridable so a test need not wait a minute. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  cancelEveryMs?: number;
  deathBackoffMs?: number;
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    const stop = () => {
      clearTimeout(timer);
      done();
    };
    function done() {
      signal.removeEventListener("abort", stop);
      resolve();
    }
    signal.addEventListener("abort", stop, { once: true });
  });

export function makeHomeJobRoute(deps: HomeJobDeps): HomeJobRoute {
  const now = () => (deps.now ?? Date.now)();
  const sleep = deps.sleep ?? abortableSleep;
  const route: Omit<HomeJobRoute, "busy"> = {
    async handle(document, signal, isCancelled) {
      const request = homeJobRequestFrom(document.body);
      if ("ok" in request) return request;
      const startedAt = now();
      const report: HomeJobReport = { claims: 0, children: 0, ended: { claimed: 0, none: 0, waiting: 0, died: 0 }, requests: { replay: 0, cdx: 0, primary: {} }, totals: {}, startedAt: new Date(startedAt).toISOString(), endedAt: "", stop: null, ocr: "ok" };
      const seal = (): HomeJobReport => ({ ...report, endedAt: new Date(now()).toISOString() });

      // One signal for the children: this request's own end (the worker's budget) or the client's cancel.
      const run = new AbortController();
      let cancelled = false;
      const onAbort = () => run.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      // Told to every child as `ONEBROWSER_RUN_ENDS_AT`, so it plans to this end; one that does not is stopped here.
      const endsAt = startedAt + request.maxRunMs + RUN_STOP_AFTER_MS;
      const end = setTimeout(onAbort, Math.max(0, endsAt - now()));
      end.unref?.();
      const poll = setInterval(() => {
        void isCancelled(document.id).then((yes) => {
          if (yes === true) {
            cancelled = true;
            run.abort();
          }
        }, () => undefined);
      }, deps.cancelEveryMs ?? CANCEL_EVERY_MS);
      poll.unref?.();

      const take = (outcome: ChildOutcome) => {
        report.children += outcome.end === "blocked" ? 0 : 1;
        for (const [key, count] of Object.entries(outcome.report)) report.totals[key] = (report.totals[key] ?? 0) + count;
        report.requests.replay += outcome.requests.replay;
        report.requests.cdx += outcome.requests.cdx;
        // Card LO2: "failed_check" outweighs "absent" outweighs "ok"; the check's time is the latest any child knew.
        if (outcome.ocr === "failed_check") report.ocr = "failed_check";
        else if (outcome.ocr === "absent" && report.ocr === "ok") report.ocr = "absent";
        if (outcome.ocrCheckedAt !== undefined && (report.ocrCheckedAt === undefined || outcome.ocrCheckedAt > Date.parse(report.ocrCheckedAt))) report.ocrCheckedAt = new Date(outcome.ocrCheckedAt).toISOString();
        if (outcome.ocrEnded) (report.ocrEnded ??= []).push(outcome.ocrEnded);
        for (const [host, counts] of Object.entries(outcome.requests.primary)) {
          const into = (report.requests.primary[host] ??= { fetch: 0, robots: 0 });
          into.fetch += counts.fetch;
          into.robots += counts.robots;
        }
      };
      let deaths = 0;
      try {
        for (;;) {
          if (cancelled || (await isCancelled(document.id).catch(() => null)) === true) {
            report.stop = "cancelled by the client";
            return { ok: true, route: "home_job", status: "cancelled", report: seal() };
          }
          if (signal.aborted) return waiting(report, seal(), now(), "this run's time is used");
          if (now() - startedAt >= request.maxRunMs) return waiting(report, seal(), now(), "this run's time is used");

          const outcome = await deps.supervisor.runOne(run.signal, endsAt);
          take(outcome);
          switch (outcome.end) {
            case "none":
              report.ended.none += 1;
              return { ok: true, route: "home_job", status: "done", report: seal() };
            case "claimed":
              report.ended.claimed += 1;
              report.claims += 1;
              deaths = 0;
              break;
            case "waiting":
              report.ended.waiting += 1;
              deaths = 0;
              // A claim given back at once (a claim's own CDX limit) goes straight on with the next; one given back for later is the answer.
              if (outcome.until > now()) return waiting(report, seal(), outcome.until, outcome.why);
              break;
            case "blocked":
              return waiting(report, seal(), outcome.retryAt, outcome.why);
            case "cancelled":
              if (cancelled) {
                report.stop = "cancelled by the client";
                return { ok: true, route: "home_job", status: "cancelled", report: seal() };
              }
              return waiting(report, seal(), now(), "this run's time is used");
            case "died":
              report.ended.died += 1;
              deaths += 1;
              if (deaths >= DEATHS_FAILED) {
                report.stop = `${DEATHS_FAILED} children in a row died: ${outcome.reason}`;
                deps.record({ level: "warn", type: "home_archive.job_failed", msg: `home_job ${document.id}: ${report.stop}` });
                return { ok: false, route: "home_job", status: "failed", error: { code: "upstream", message: report.stop }, report: seal() };
              }
              await sleep(deps.deathBackoffMs ?? DEATH_BACKOFF_MS, run.signal);
              break;
          }
        }
      } finally {
        clearInterval(poll);
        clearTimeout(end);
        signal.removeEventListener("abort", onAbort);
        run.abort();
      }
    },
  };
  // Card R1j: a request is being handled here: a hand-back of `home-archive` waits for it.
  let handling = 0;
  return {
    ...route,
    busy: () => handling > 0,
    async handle(document, signal, isCancelled) {
      handling += 1;
      try {
        return await route.handle(document, signal, isCancelled);
      } finally {
        handling -= 1;
      }
    },
  };
}

function waiting(live: HomeJobReport, report: HomeJobReport, retryAtMs: number, why: string): HomeJobEnvelope {
  live.stop = why;
  return { ok: true, route: "home_job", status: "waiting", retryAt: new Date(retryAtMs).toISOString(), why, report: { ...report, stop: why } };
}
