/**
 * Whether a request may count on who is at the device, rather than on a token.
 *
 * A Tailscale login and a cookie name the device, and every page open on that device can make its browser send a request with them: a form, a call
 * without a body, a socket. So they count only for a request that one of our own pages sent, or that no page sent. A token needs none of this: a
 * page elsewhere doesn't have it.
 */
import { isIP } from "node:net";

export interface Sent {
  headers: Record<string, unknown>;
  /** Absent reads as a write, the stricter of the two. */
  method?: string;
}

const hostOf = (address: string): URL | null => {
  try {
    return new URL(address);
  } catch {
    return null;
  }
};

/**
 * A name nobody else can point at this machine: an address, `localhost`, a Tailscale name, a name without a dot (the short Tailscale name; nobody
 * can register one), or the one in `daemon.public_origin`. Any other name's owner could have it lead here (DNS rebinding), and a browser would then
 * take that owner's page for one of ours. No `Host` at all is no browser.
 */
function ownHost(host: unknown, publicOrigin: string | null | undefined): boolean {
  if (host === undefined) return true;
  const name = typeof host === "string" ? hostOf(`http://${host}`)?.hostname.replace(/\.$/, "") : undefined;
  if (!name) return false;
  return isIP(name.replace(/^\[|\]$/g, "")) !== 0 || !name.includes(".") || name.endsWith(".ts.net") || (!!publicOrigin && name === hostOf(publicOrigin)?.hostname);
}

/** The same host and port as asked for. The scheme comes from the origin: behind `tailscale serve` the daemon itself is asked over plain http. */
function ownOrigin(origin: unknown, host: unknown, publicOrigin: string | null | undefined): boolean {
  const from = typeof origin === "string" ? hostOf(origin) : null;
  if (!from || from.host === "") return false;
  if (publicOrigin && from.origin === hostOf(publicOrigin)?.origin) return true;
  return typeof host === "string" && from.host === hostOf(`${from.protocol}//${host}`)?.host;
}

/** What speaks against counting on the device, or null. `Sec-Fetch-Site` comes over https and on `localhost` only, and never with a socket; `Origin` with every write and socket. */
export function sentFromElsewhere(sent: Sent, publicOrigin?: string | null): "host" | "page" | null {
  const { headers } = sent;
  if (!ownHost(headers["host"], publicOrigin)) return "host";
  const site = headers["sec-fetch-site"];
  const ours = site === "same-origin" || site === "none";
  if (headers["upgrade"] === undefined && (sent.method === "GET" || sent.method === "HEAD")) {
    // A link from anywhere may lead here. A picture or a script tag elsewhere may not.
    return site === undefined || ours || headers["sec-fetch-mode"] === "navigate" ? null : "page";
  }
  if (site !== undefined) return ours ? null : "page";
  const origin = headers["origin"];
  return origin === undefined || ownOrigin(origin, headers["host"], publicOrigin) ? null : "page";
}
