/**
 * Card LC2 (the manager's ruling of 23 December 2026): did a failed request of ours certainly reach nobody?
 *
 * A cut of our own line and a site that turns us away can both end in an error with no answer. Only one kind is certain: the name was never looked up, or
 * this machine had no network to send on, so no site saw anything and nothing may be written down about one. Everything else is `ambiguous` (refused, reset,
 * closed, timed out, TLS): it may be the site's own doing, and what a caller does with it today stays as it is.
 *
 * `EHOSTUNREACH` and Chrome's `ERR_ADDRESS_UNREACHABLE` are left ambiguous on purpose: a firewall at the far end can cause them.
 */
export type Reach = "never_reached" | "ambiguous";

const NODE_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NODATA", "EAI_NONAME", "EAI_FAIL", "ENETUNREACH", "ENETDOWN"]);
/** Chrome's `net::ERR_…`, as `errorText` or inside a sentence that quotes it. */
const CHROME = /\bERR_(?:NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|INTERNET_DISCONNECTED)\b/;

/**
 * An error of `fetch` or of a socket, or Chrome's words for a failed load. Node tries a name's addresses together and gives the group's error the code of
 * its first member, so an IPv6 "no route" can stand in front of an IPv4 refusal: a group reached nobody only when each of its members did not.
 */
export function reachOf(error: unknown): Reach {
  return neverReached(error, 0) ? "never_reached" : "ambiguous";
}

function neverReached(error: unknown, depth: number): boolean {
  if (typeof error === "string") return CHROME.test(error);
  if (typeof error !== "object" || error === null || depth > 4) return false;
  const { code, cause, errors, message } = error as { code?: unknown; cause?: unknown; errors?: unknown; message?: unknown };
  if (Array.isArray(errors) && errors.length > 0) return errors.every((each) => neverReached(each, depth + 1));
  if (cause !== undefined && cause !== null) return neverReached(cause, depth + 1);
  if (typeof code === "string") return NODE_CODES.has(code);
  return typeof message === "string" && CHROME.test(message);
}

/** How a request of ours that got no whole answer failed, in fixed words: never the error's own text, which can hold an address. */
export type FailureKind = "no name lookup or no network" | "no answer in time" | "connection refused" | "connection dropped" | "another failure";

const KINDS: ReadonlyArray<readonly [FailureKind, RegExp]> = [
  ["no answer in time", /^(?:TimeoutError|ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT)$/],
  ["connection refused", /^ECONNREFUSED$/],
  ["connection dropped", /^(?:ECONNRESET|ECONNABORTED|EPIPE|UND_ERR_SOCKET|ERR_STREAM_PREMATURE_CLOSE)$/],
];

/**
 * The kind of an error of `fetch`, for a line in the log (the manager's order of 23 December 2026: "unreachable" alone could not say what a cut of the line
 * looked like from here). Only for reading: what may be concluded from a failure stays `reachOf`'s.
 */
export function failureKind(error: unknown): FailureKind {
  return neverReached(error, 0) ? "no name lookup or no network" : (kindOf(error, 0) ?? "another failure");
}

function kindOf(error: unknown, depth: number): FailureKind | null {
  if (typeof error !== "object" || error === null || depth > 4) return null;
  const { name, code, cause, errors } = error as { name?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
  // Of a name's addresses tried together, the first that did reach out says how it went.
  if (Array.isArray(errors)) for (const each of errors) {
    const found = neverReached(each, 0) ? null : kindOf(each, depth + 1);
    if (found) return found;
  }
  for (const word of [code, name]) if (typeof word === "string") for (const [kind, words] of KINDS) if (words.test(word)) return kind;
  return cause === undefined || cause === null ? null : kindOf(cause, depth + 1);
}
