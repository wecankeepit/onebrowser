/**
 * Card SP1a (contract proposals/ia-save.md): the daemon's own HTTP client for Save Page Now 2, the calls and nothing else.
 *
 * Not a browser: a plain request with `Authorization: LOW <access>:<secret>` and a descriptive `User-Agent: onebrowser/<version>` (no contact details;
 * the Archive's developer guide asks automated clients for one; the owner's "Keep Chrome's own" ruling is about the browser profiles). The keys are read at the
 * moment of each call through `keys()` (the secrets mechanism, wired by the route) and are never kept in a field, never logged, and are scrubbed out of
 * any error text that leaves this file.
 *
 * What goes in the capture body is fixed here and nowhere else: `url`, `skip_first_archive=1`, `js_behavior_timeout=5`, and `if_not_archived_within`
 * when the client asked for a freshness. **Never** `capture_cookie`, `use_user_agent`, `target_username`, `target_password` (they would hand the owner's
 * credentials for a third party's site to the Archive), and never outlinks, screenshot, `capture_all` or `email_result`.
 *
 * Nothing here paces or counts: the route does (src/home-archive, the pacers), so every request this makes has already been given its slot.
 */
export const SPN_BASE = "https://web.archive.org";
export const SPN_JS_BEHAVIOR_SECONDS = 5;
export const CAPTURE_FIELDS = ["url", "skip_first_archive", "js_behavior_timeout", "if_not_archived_within"] as const;

export interface SpnKeys {
  access: string;
  secret: string;
}

export interface SpnDeps {
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
    status: number;
    headers: { get(name: string): string | null };
    text(): Promise<string>;
  }>;
  /** The key pair, read now; null where the names are not in the secrets (the route answers `not_enabled`). */
  keys: () => Promise<SpnKeys | null>;
  version: string;
  baseUrl?: string;
  timeoutMs?: number;
}

/** What one call came back as. */
export type SpnReply<T> =
  | { kind: "ok"; value: T }
  /** The Archive answered, with a status that is not 2xx. `retryAfter` is the header as sent. */
  | { kind: "http"; status: number; retryAfter: string | null }
  /** No answer: the connection was refused, or dropped (reset, closed, timed out). */
  | { kind: "refused" }
  | { kind: "dropped" }
  | { kind: "unreachable" }
  /** The answer was not what the documented API sends. */
  | { kind: "malformed"; what: string }
  | { kind: "no_keys" };

export interface SpnStatus {
  status: "pending" | "success" | "error";
  jobId: string | null;
  originalUrl: string | null;
  timestamp: string | null;
  statusExt: string | null;
  message: string | null;
  durationSec: number | null;
}

export function userAgent(version: string): string {
  return `onebrowser/${version.replace(/[^\w.+-]/g, "")}`;
}

/** The capture request's form body. `fresh` is seconds (a positive integer). */
export function captureBody(url: string, fresh?: number): URLSearchParams {
  const body = new URLSearchParams();
  body.set("url", url);
  body.set("skip_first_archive", "1");
  body.set("js_behavior_timeout", String(SPN_JS_BEHAVIOR_SECONDS));
  if (fresh !== undefined) body.set("if_not_archived_within", String(Math.max(1, Math.floor(fresh))));
  return body;
}

/** The error text of a failed call, never carrying the keys. */
export function scrubKeys(text: string, keys: SpnKeys | null): string {
  let out = text;
  if (keys) for (const secret of [keys.access, keys.secret]) if (secret.length >= 4) out = out.split(secret).join("<key>");
  return out.replace(/LOW\s+\S+/gi, "LOW <key>");
}

function failureOf(error: unknown): "refused" | "dropped" | "unreachable" {
  const cause = (error as { cause?: { code?: string } } | null)?.cause;
  const code = cause?.code ?? (error as { code?: string } | null)?.code ?? "";
  const name = (error as { name?: string } | null)?.name ?? "";
  if (code === "ECONNREFUSED") return "refused";
  if (/^(ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/.test(code) || name === "AbortError" || name === "TimeoutError") return "dropped";
  return "unreachable";
}

const asString = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

export function parseStatus(json: unknown): SpnStatus | null {
  if (!json || typeof json !== "object") return null;
  const record = json as Record<string, unknown>;
  const status = record["status"];
  if (status !== "pending" && status !== "success" && status !== "error") return null;
  const timestamp = asString(record["timestamp"]);
  return {
    status,
    jobId: asString(record["job_id"]),
    originalUrl: asString(record["original_url"]),
    timestamp: timestamp && /^\d{14}$/.test(timestamp) ? timestamp : null,
    statusExt: asString(record["status_ext"]),
    message: asString(record["message"]),
    durationSec: typeof record["duration_sec"] === "number" ? record["duration_sec"] : null,
  };
}

export class SpnClient {
  readonly #deps: SpnDeps;

  constructor(deps: SpnDeps) {
    this.#deps = deps;
  }

  async #call<T>(method: "GET" | "POST", path: string, body: URLSearchParams | null, read: (text: string) => T | null, what: string): Promise<SpnReply<T>> {
    const keys = await this.#deps.keys();
    if (!keys) return { kind: "no_keys" };
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `LOW ${keys.access}:${keys.secret}`,
      "user-agent": userAgent(this.#deps.version),
    };
    if (body) headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#deps.timeoutMs ?? 20_000);
    try {
      const response = await this.#deps.fetch(`${this.#deps.baseUrl ?? SPN_BASE}${path}`, { method, headers, ...(body ? { body: body.toString() } : {}), signal: controller.signal });
      if (response.status < 200 || response.status >= 300) return { kind: "http", status: response.status, retryAfter: response.headers.get("retry-after") };
      const text = await response.text();
      const value = (() => {
        try {
          return read(text);
        } catch {
          return null;
        }
      })();
      return value === null ? { kind: "malformed", what } : { kind: "ok", value };
    } catch (error) {
      return { kind: failureOf(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** `{available, processing}`: the owner's open capture sessions. */
  userStatus(): Promise<SpnReply<{ available: number; processing: number }>> {
    return this.#call(
      "GET",
      `/save/status/user?_t=${Date.now()}`,
      null,
      (text) => {
        const json = JSON.parse(text) as Record<string, unknown>;
        return typeof json["available"] === "number" && typeof json["processing"] === "number" ? { available: json["available"], processing: json["processing"] } : null;
      },
      "user status",
    );
  }

  /** Asks for a capture. The answer is a job id, or (a recent capture satisfied it) a finished status. */
  capture(url: string, fresh?: number): Promise<SpnReply<{ jobId: string | null; finished: SpnStatus | null }>> {
    return this.#call(
      "POST",
      "/save",
      captureBody(url, fresh),
      (text) => {
        const json = JSON.parse(text) as Record<string, unknown>;
        const status = parseStatus(json);
        const jobId = asString(json["job_id"]);
        if (status && status.status !== "pending") return { jobId: status.jobId ?? jobId, finished: status };
        return jobId ? { jobId, finished: null } : null;
      },
      "capture",
    );
  }

  status(jobId: string): Promise<SpnReply<SpnStatus>> {
    return this.#call("GET", `/save/status/${encodeURIComponent(jobId)}`, null, (text) => parseStatus(JSON.parse(text)), "status");
  }
}
