/**
 * The API token from plan section 4: `~/.config/onebrowser/token`, generated on
 * first run, mode 0600.
 *
 * Binding to the tailnet is the primary boundary and the token is the second
 * one. The second boundary matters because the CDP proxy that arrives in M4
 * grants full control of a browser holding the owner's subscriptions, and
 * because until Tailscale is installed the daemon binds to a LAN address.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface TokenFile {
  token: string;
  /** True when this run created the file, so the daemon can print it once. */
  created: boolean;
}

export async function loadOrCreateToken(file: string): Promise<TokenFile> {
  try {
    const existing = (await readFile(file, "utf8")).trim();
    if (existing.length > 0) return { token: existing, created: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const token = randomBytes(32).toString("base64url");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${token}\n`, { mode: 0o600, flag: "w" });
  return { token, created: true };
}

/**
 * The token as the daemon wrote it, for a local client that must not make one,
 * M33: the MCP server reads it here, so it is never written into .mcp.json or
 * any committed file. Null when the daemon has never run.
 */
export async function readToken(file: string): Promise<string | null> {
  try {
    const token = (await readFile(file, "utf8")).trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/** Constant-time comparison, so a wrong token leaks nothing about the right one. */
export function tokenMatches(expected: string, presented: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * The only paths that may carry the token in the query string.
 *
 * A browser cannot set an Authorization header when opening a WebSocket, so the
 * CDP proxy has no other way to present it. Everywhere else the header is
 * required, because a URL ends up in request logs, in the referrer, and in
 * shell history, and the token grants full control of a browser holding the
 * owner's subscriptions.
 *
 * `/api/live/` was on this list and is not any more. It was defensible while
 * the daemon was only reachable on loopback and stopped being so when
 * `tailscale serve` began fronting it — the URL now goes through a proxy, and
 * nobody here knows what Tailscale writes down about proxied paths. The live
 * view exchanges the token for a one-time ticket instead; see live-ticket.ts.
 * The CDP proxy keeps this because its clients are consumers with their own
 * HTTP libraries, which can set a header on the upgrade.
 */
export const QUERY_TOKEN_PATH_PREFIXES = ["/api/cdp/"] as const;

export function allowsQueryToken(path: string): boolean {
  return QUERY_TOKEN_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Accepts `Authorization: Bearer <token>`, and `?token=` only on the WebSocket
 * paths above. `path` is the pathname, without the query string.
 */
export function presentedToken(
  headers: Record<string, string | string[] | undefined>,
  query: unknown,
  path: string,
): string | null {
  const header = headers["authorization"];
  const value = Array.isArray(header) ? header[0] : header;
  if (value?.startsWith("Bearer ")) return value.slice("Bearer ".length).trim();
  if (!allowsQueryToken(path)) return null;
  const q = query as { token?: unknown } | undefined;
  if (typeof q?.token === "string" && q.token.length > 0) return q.token;
  return null;
}

/**
 * Replace the value of a `token` query parameter with a marker, so that a URL
 * carrying one can still be logged. Applied to every logged URL rather than
 * only the WebSocket paths: a token in a query string is worth hiding wherever
 * it turns up.
 */
export function redactTokenInUrl(url: string): string {
  const separator = url.indexOf("?");
  if (separator === -1) return url;
  const path = url.slice(0, separator);
  const params = new URLSearchParams(url.slice(separator + 1));
  if (!params.has("token")) return url;
  params.set("token", "REDACTED");
  return `${path}?${params.toString()}`;
}
