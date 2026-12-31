import { request as httpRequest, Agent as HttpAgent } from "node:http";
import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import type { HomeArchive } from "./index.ts";
import { retryAfterMs } from "./index.ts";

/**
 * `id_`: the document as it was saved, and nothing of the Archive's around it. It is one the worker was refused (27 December 2026), so the look asks what the worker asks: on that day a small
 * web page was served and, twelve hours later, this kind of document was not.
 */
export const LOOK_AT = "https://web.archive.org/web/20061005183729id_/http://www.fda.gov/cdrh/pdf/k010429.pdf";
/** The worker's fixed name (contract proposals/googlong-archive-worker.md). */
export const LOOK_AS = "googlong-corpus/1 (+https://googlong.web.app)";
export const LOOK_AGAIN_MS = 24 * 3_600_000;
export const LOOK_AFTER_ANY_MS = 12 * 3_600_000;
/**
 * With the owner's own "now": a look may go so long after the worker's last request, and not only half a day after it. It is one all the same: none
 * within twelve hours of another look.
 */
export const LOOK_NOW_AFTER_MS = 10 * 60_000;
export const LOOK_LIMIT_MS = 30_000;
export const LOOKED = "home_archive.looked";
const BODY_MAX = 200_000;
/** As much of a refusal as is read for its words. */
const WORDS_IN = 10_000;

export interface OneLookDeps {
  archive: Pick<HomeArchive, "base" | "kind" | "pausedUntil">;
  /** Whether a look was recorded since then. */
  lookedSince: (since: string) => boolean;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** Whether this computer runs the Archive worker at all: the look goes under its name. */
  worker: () => boolean;
  /** A test's own server; nothing else sets it. */
  url?: string;
  now?: () => number;
}
export type Look =
  | { sent: false; why: string }
  | { sent: true; at: string; status: number | null; ms: number; retryAfterMs: number | null; bytes: number; said: string | null; /** Where a 3xx points, without its query; it isn't followed. */ moved: string | null; stoppedUntil: string | null };

/** What a refusal says to a reader, in one line and at most 300 characters; anything that could be an address of ours or anybody's is left out. */
export function saidIn(html: string): string | null {
  const text = html
    .slice(0, WORDS_IN)
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^<>]*>/g, " ")
    .replace(/&(nbsp|#160);/g, " ")
    .replace(/[^\s@]{1,100}@[^\s@]{1,100}/g, "[e-mail]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b|(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?=[0-9a-f:]*::)[0-9a-f:]{2,39})(?![\w:])/gi, "[address]")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 300) : null;
}

interface Answer {
  status: number | null;
  retryAfter: string | null;
  location: string | null;
  body: Buffer;
  /** Why there is no answer, or no whole one. */
  broke: string | null;
}

/** One request on a connection of its own: written once, never again, whatever comes back. At most `BODY_MAX` bytes of the answer are read. */
function sendOnce(url: string): Promise<Answer> {
  return new Promise((resolve) => {
    const secure = url.startsWith("https:");
    const agent = secure ? new HttpsAgent({ keepAlive: false }) : new HttpAgent({ keepAlive: false });
    const answer: Answer = { status: null, retryAfter: null, location: null, body: Buffer.alloc(0), broke: null };
    const parts: Buffer[] = [];
    let size = 0;
    let over = false;
    const end = (broke: string | null) => {
      if (over) return;
      over = true;
      answer.broke = broke;
      answer.body = Buffer.concat(parts).subarray(0, BODY_MAX);
      resolve(answer);
      sent.destroy();
      agent.destroy();
    };
    const failed = (error: Error & { code?: unknown }) => {
      const code = typeof error.code === "string" && /^[A-Z_]{3,40}$/.test(error.code) ? error.code : error.name;
      end(answer.status === null ? `no answer (${code})` : `the page broke off (${code})`);
    };
    const headers = { "user-agent": LOOK_AS, accept: "*/*", "accept-encoding": "identity" };
    const sent = (secure ? httpsRequest : httpRequest)(url, { agent, headers, signal: AbortSignal.timeout(LOOK_LIMIT_MS) }, (response) => {
      answer.status = response.statusCode ?? null;
      answer.retryAfter = response.headers["retry-after"] ?? null;
      answer.location = response.headers.location ?? null;
      response.on("data", (part: Buffer) => {
        parts.push(part);
        size += part.length;
        if (size >= BODY_MAX) end(null);
      });
      response.on("end", () => end(null));
      response.on("error", failed);
    });
    sent.on("error", failed);
    // Node closes a connection the other side wants to turn into something else (a 101) without a word: without this the look would never end.
    sent.on("close", () => {
      // An answer that has begun says itself how it ends, after this.
      if (answer.status === null) end("no answer (closed)");
    });
    sent.end();
  });
}

export function makeOneLook(deps: OneLookDeps): (asked?: { now?: boolean }) => Promise<Look> {
  const clock = deps.now ?? Date.now;
  let out = false;
  return async (asked = {}) => {
    const at = clock();
    const now = asked.now === true;
    if (!deps.worker()) return { sent: false, why: "this computer's config runs no Archive worker" };
    if (out) return { sent: false, why: "one is on its way" };
    if (deps.archive.base().blockedUntil(at) !== null) return { sent: false, why: "another computer holds the budget for the Archive; ask there" };
    if (now && deps.lookedSince(new Date(at - LOOK_AFTER_ANY_MS).toISOString())) return { sent: false, why: "the last one was less than twelve hours ago" };
    if (deps.archive.base().timestamps.some((one) => one > at - (now ? LOOK_NOW_AFTER_MS : LOOK_AFTER_ANY_MS))) return { sent: false, why: `the Archive was asked less than ${now ? "ten minutes" : "twelve hours"} ago` };
    if (!now && deps.lookedSince(new Date(at - LOOK_AGAIN_MS).toISOString())) return { sent: false, why: "the last one was less than a day ago" };
    out = true;
    try {
      // Counted and said before it goes: one that ends in the middle was sent too.
      deps.archive.kind("replay").record(at);
      deps.archive.base().record(at);
      deps.record({ level: "info", type: "home_archive.looked", msg: `home-archive: one request to the Archive on the owner's word${now ? ", at once" : ""}; the stop stays` });
      const { status, retryAfter, location, body, broke } = await sendOnce(deps.url ?? LOOK_AT);
      const ms = clock() - at;
      const said = broke ?? (status === 200 ? null : saidIn(body.toString("utf8")));
      const waits = retryAfterMs(retryAfter, clock());
      const moved = status !== null && status >= 300 && status < 400 && location ? saidIn(location.split(/[?#]/)[0]!) : null;
      deps.record({ level: status === 200 ? "info" : "warn", type: "home_archive.look_answered", msg: `home-archive: the one request was answered ${status ?? "nothing"} in ${ms} ms${waits === null ? "" : `, Retry-After ${Math.round(waits / 1000)} s`}${moved ? `, moved to ${moved}` : ""}${said ? `: ${said}` : ""}` });
      const stopped = deps.archive.pausedUntil(clock());
      return { sent: true, at: new Date(at).toISOString(), status, ms, retryAfterMs: waits, bytes: body.length, said, moved, stoppedUntil: stopped > 0 ? new Date(stopped).toISOString() : null };
    } finally {
      out = false;
    }
  };
}
