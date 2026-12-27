/**
 * Card SP1a (contract proposals/ia-save.md): the request of `ia_save` and the answer it makes of a finished capture. The route that holds the request
 * open, the pacers and the stops are card SP1b; the claim gate, the schema and the install guard are SP1c. Until then nothing here is reachable.
 */
import { failure, type ErrorEnvelope } from "../consumers/googlong/envelope.ts";
import type { SpnStatus } from "./client.ts";

export const MAX_FRESH_SECONDS = 30 * 24 * 3_600;
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;

export type IaSaveRequest = { kind: "url"; url: string; why: string; fresh?: number } | { kind: "job"; jobId: string; why: string };

/** The request body, checked: exactly one of `url` and `job_id`, a `why`, and an optional `fresh`. Whether the URL may be sent is `checkUrl`'s. */
export function parseIaSaveRequest(body: Record<string, unknown>): IaSaveRequest | ErrorEnvelope {
  const bad = (message: string) => failure("bad_request", `ia_save: ${message}`);
  const why = body["why"];
  if (typeof why !== "string" || why.trim() === "" || why.length > 500) return bad("`why` is a short sentence");
  const url = body["url"];
  const jobId = body["job_id"];
  if (url !== undefined && jobId !== undefined) return bad("ask with a `url` or with a `job_id`, not both");
  if (url === undefined && jobId === undefined) return bad("ask with a `url` or with a `job_id`");
  const fresh = body["fresh"];
  if (jobId !== undefined) {
    if (typeof jobId !== "string" || !JOB_ID.test(jobId)) return bad("`job_id` is the id an earlier answer carried");
    if (fresh !== undefined) return bad("`fresh` goes with a `url`, not a `job_id`");
    return { kind: "job", jobId, why: why.trim() };
  }
  if (typeof url !== "string" || url.trim() === "") return bad("`url` is an http or https address");
  if (fresh !== undefined && (typeof fresh !== "number" || !Number.isInteger(fresh) || fresh < 1 || fresh > MAX_FRESH_SECONDS)) return bad("`fresh` is a number of seconds, at most thirty days");
  return { kind: "url", url: url.trim(), why: why.trim(), ...(fresh !== undefined ? { fresh: fresh as number } : {}) };
}

export interface IaSaveSuccess {
  ok: true;
  url: string;
  job_id: string | null;
  status: "success";
  capture: { timestamp: string; wayback: string; final_url: string };
  cached: boolean;
  why: string;
}

/** A finished capture as the contract's answer, or null when the Archive's status lacks what a citation needs (a timestamp and the final address). */
export function successAnswer(requested: string, status: SpnStatus, why: string, cached: boolean): IaSaveSuccess | null {
  if (status.status !== "success" || !status.timestamp) return null;
  const finalUrl = status.originalUrl ?? requested;
  return {
    ok: true,
    url: requested,
    job_id: status.jobId,
    status: "success",
    capture: { timestamp: status.timestamp, wayback: `https://web.archive.org/web/${status.timestamp}/${finalUrl}`, final_url: finalUrl },
    cached,
    why,
  };
}
