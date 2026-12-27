/**
 * Who does the daemon think this request is from, M25?
 *
 * The token is a nuisance to type, and given the tailnet it can be done without. The replacement is stronger rather
 * than weaker — a bearer token in
 * `localStorage` authenticates whoever holds the string, while Tailscale
 * authenticates a **device**, enrolled by a named user and revocable from an
 * admin console.
 *
 * ## This is the measurement before the design, and then the honesty after it
 *
 * Requests can reach this daemon two ways, both confirmed on the live tailnet:
 *
 *     tailscale serve  https://onebrowser.<tailnet>.ts.net  →  127.0.0.1:7700
 *     the daemon's own listener                                100.102.143.86:7700
 *
 * Down the first, the peer address is loopback and the identity — if there is
 * any — must come from headers the proxy injected. Down the second the peer
 * address is a real tailnet address and can be resolved through Tailscale
 * itself. **Which of those is actually true here is a question to measure, not
 * to read**, which is what this route is for.
 *
 * It then keeps earning its place: the manager's third constraint on any
 * identity scheme is *say who it thinks you are*, because a silent grant is
 * indistinguishable from no check at all. This is where a person can ask.
 *
 * ## It grants nothing
 *
 * Read-only, and behind the owner token like every other API route, so it
 * cannot be used to probe what the daemon would accept from a stranger — it
 * answers only for a caller who is already trusted. Nothing here decides
 * anything; it reports.
 */
import { runWithin } from "../run-within.ts";
import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * The headers `tailscale serve` adds when it proxies, as far as anybody has
 * observed. Listed rather than guessed at, and reported whole so the next
 * reader sees what actually arrived rather than what this file expected.
 */
export const TAILSCALE_HEADERS = [
  "tailscale-user-login",
  "tailscale-user-name",
  "tailscale-user-profile-pic",
] as const;

export const FORWARDED_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "forwarded",
] as const;

export type Arrival = "relayed" | "direct" | "loopback";

export interface WhoAmI {
  arrived: Arrival;
  /** The socket's own idea of the peer, which is only meaningful when direct. */
  peer: string;
  /**
   * Tailscale headers that were actually present, with what they said.
   *
   * Reported whether or not they were believed — a diagnostic, not a grant.
   * `trusted` says which it was, because "the header was there" and "the header
   * counted" are different facts and only one of them is an identity.
   */
  headers: Record<string, string>;
  /** Were those headers believed? Only from loopback, i.e. only from serve. */
  trusted_headers: boolean;
  /** What Tailscale says about the peer address, when there is one to ask about. */
  whois: { machine: string; user: string } | null;
  /**
   * Whether an identity was established **and by what**, in one sentence.
   *
   * The point of the route. "It let me in" and "it let me in because it knows I
   * am your tablet" are different states, and only the second is a check.
   */
  identity: string;
}

/** Is this address one Tailscale could know about? Loopback never is. */
export function isTailnetAddress(ip: string): boolean {
  const bare = ip.replace(/^::ffff:/, "");
  if (bare.startsWith("127.") || bare === "::1") return false;
  // Tailscale's CGNAT range is 100.64.0.0/10.
  const parts = bare.split(".").map(Number);
  if (parts.length === 4 && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127) return true;
  // And its IPv6 ULA prefix.
  return bare.toLowerCase().startsWith("fd7a:115c:a1e0");
}

export function arrivalOf(headers: Record<string, unknown>, address: string | undefined): Arrival {
  // A caller that is gone already has no address: not known, as any other that is neither loopback nor the tailnet.
  const ip = address ?? "";
  // A real tailnet peer dialled us directly. Whatever it says about itself in
  // headers is its own claim, and it is ignored.
  if (isTailnetAddress(ip)) return "direct";
  const bare = ip.replace(/^::ffff:/, "");
  const loopback = bare.startsWith("127.") || bare === "::1";
  // Not loopback and not the tailnet: nothing should reach us this way, and
  // "we do not know" is the only safe reading of it.
  if (!loopback) return "direct";
  return FORWARDED_HEADERS.some((name) => headers[name] !== undefined) ? "relayed" : "loopback";
}

/** Whichever Tailscale headers are present, and what they said. */
export function tailscaleHeaders(headers: Record<string, unknown>): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of TAILSCALE_HEADERS) {
    const value = headers[name];
    if (typeof value === "string" && value.length > 0) found[name] = value;
  }
  return found;
}

/**
 * Ask Tailscale who owns an address.
 *
 * Shelling out to the CLI rather than speaking to the local API socket: the CLI
 * is what a person would run to check this by hand, so the daemon's answer and
 * the owner's answer come from the same place and cannot disagree.
 *
 * Null for anything it cannot answer — an address it does not know, Tailscale
 * not running, the binary absent. **Null is not an identity**, and every caller
 * has to treat it as "we do not know" rather than as a kind of yes.
 */
export async function whoisAddress(
  ip: string,
  exec: (address: string) => Promise<string> = async (address) =>
    (await runWithin("tailscale", ["whois", "--json", address], { timeout: 3_000 })).stdout,
): Promise<{ machine: string; user: string } | null> {
  if (!isTailnetAddress(ip)) return null;
  try {
    const parsed = JSON.parse(await exec(ip.replace(/^::ffff:/, ""))) as {
      Node?: { Name?: string };
      UserProfile?: { LoginName?: string };
    };
    const machine = parsed.Node?.Name?.replace(/\.$/, "") ?? "";
    const user = parsed.UserProfile?.LoginName ?? "";
    if (!machine && !user) return null;
    return { machine, user };
  } catch {
    return null;
  }
}

/** The whole answer, as one sentence a person can act on. */
export function describeIdentity(arrived: Arrival, headers: Record<string, string>, whois: { machine: string; user: string } | null): string {
  if (arrived === "relayed") {
    const login = headers["tailscale-user-login"];
    return login
      ? `relayed by tailscale serve, which says this is ${login}`
      : "relayed by something that sent no Tailscale identity — nobody knows who this is";
  }
  if (arrived === "direct" && whois) {
    return `dialled the tailnet listener directly; Tailscale says ${whois.machine}, ${whois.user}`;
  }
  if (arrived === "direct") {
    return "dialled the tailnet listener directly, and Tailscale could not say whose address it is";
  }
  return "loopback — this is something on the mini itself, and Tailscale has nothing to say about it";
}

export function registerWhoAmIRoute(
  app: { get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  options: { whois?: typeof whoisAddress } = {},
): void {
  app.get("/api/whoami", async (request, reply) => {
    const headers = (request.headers ?? {}) as Record<string, unknown>;
    const peer = (request.ip ?? "").replace(/^::ffff:/, "");
    const arrived = arrivalOf(headers, peer);
    const found = tailscaleHeaders(headers);
    const whois = await (options.whois ?? whoisAddress)(peer);
    return reply.send({
      arrived,
      peer,
      headers: found,
      trusted_headers: arrived === "relayed",
      whois,
      identity: describeIdentity(arrived, found, whois),
    } satisfies WhoAmI);
  });
}
