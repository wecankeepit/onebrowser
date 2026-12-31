/**
 * Who is at the other end of a browser request, M25.
 *
 * The token was in the way, and the argument for doing without it on a tailnet:
 *
 *   *"why is joining the circle of trusted individuals who know my tailscale
 *   account any less secure than joining the circle of trusted individuals who
 *   have a onebrowser token?"*
 *
 * They are right, and the reason is one the manager named: **the token stops
 * being a second factor the moment it is stored.** It lives in `localStorage`
 * on every device that has ever opened the dashboard, so it was only ever
 * protecting against a tailnet device that had *never* used onebrowser. On
 * every axis that survives that, Tailscale is stronger — a node is individually
 * revocable, individually visible, and has a key that expires, while the token
 * is one string, revocable only by invalidating every device at once, and it
 * never expires.
 *
 * ## The check is on *who*, not on *whether*
 *
 * "Is a tailnet peer" and "is the owner" are different questions and only
 * the second is an identity. Tailscale answers the second, so that is what is
 * asked. It costs nothing today — the tailnet is one user with two devices —
 * and it closes the gap the owner's argument does not cover: Tailscale can
 * **share a single machine** with somebody else's account without their device
 * joining the tailnet, and a **tagged device** belongs to no user at all.
 * Neither exists here; both would arrive as peers. "Any peer" would quietly
 * turn a future share into a key to a browser signed into Google.
 *
 * ## Two doors, one rule
 *
 * Measured against the live tailnet on 16 September rather than read:
 *
 *     through `tailscale serve`   peer 127.0.0.1, `tailscale-user-login` header
 *     direct to the listener      peer 100.x.y.z, no header, `whois` resolves it
 *
 * **The peer address decides which, never a header.** A direct call carrying a
 * forged `Tailscale-User-Login` was reported as the account it named, within a
 * minute of the measuring route existing — so loopback is the one place such a
 * header may be believed, where `tailscale serve` connects from. A tailnet peer
 * is identified by asking Tailscale about the address it actually came from.
 *
 * **And where the computer has other accounts, the program at the other end decides too.** Serve is not the only thing that can connect
 * there: another account can, and type both headers (docs/apart.md, O1). far-end.ts says how that is told apart.
 *
 * ## It fails closed, and it is off until somebody names an account
 *
 * No configured account, Tailscale silent, an address nobody can resolve, a
 * different account: all "we do not know", and none of them is a kind of yes.
 * With nothing configured this grants nothing at all and the token is still
 * required — so shipping the code changes no behaviour until the owner's
 * own config names them.
 */
import type { FastifyRequest } from "fastify";
import { Socket } from "node:net";
import { heldByTheSystem, sharedCaller, type FarEndDeps } from "./far-end.ts";
import type { Arrival } from "./whoami.ts";
import { sentFromElsewhere } from "./own-page.ts";
import { arrivalOf, isTailnetAddress, tailscaleHeaders, whoisAddress } from "./whoami.ts";

export interface Identity {
  /** The account Tailscale named. A grant only ever carries a configured one. */
  user: string;
  /** The device, when the answer came from `whois`. Headers do not carry it. */
  machine: string | null;
  /** How it was established, for the log and for `/api/whoami`. */
  how: "tailscale serve header" | "tailnet peer address";
}

/**
 * Answers remembered for a short while, because a subprocess per request is not
 * a thing to do on the hot path.
 *
 * Short on purpose: revoking a device in the Tailscale admin console should
 * take effect in about a minute, not at the next restart. A cache that outlived
 * the decision would turn "individually revocable" — the strongest thing this
 * scheme has over the token — into a promise the daemon does not keep.
 */
const WHOIS_TTL_MS = 60_000;
/**
 * A lookup that named nobody is remembered for a few seconds only. Right after a start the first one can fail, and a minute of that shut the owner's own
 * devices out. Not zero: a stranger's repeated requests would start one program each.
 */
const WHOIS_NOBODY_TTL_MS = 5_000;
/** `until` is Infinity while the lookup runs, and counts from its answer: a held event loop would otherwise use the time up before the answer is there. */
const remembered = new Map<string, { until: number; answer: Promise<{ machine: string; user: string } | null> }>();

/** Forget everything; for tests, and for anything that wants a fresh reading. */
export function forgetIdentities(): void {
  remembered.clear();
}

async function cachedWhois(
  ip: string,
  whois: typeof whoisAddress,
): Promise<{ machine: string; user: string } | null> {
  const hit = remembered.get(ip);
  if (hit && Date.now() < hit.until) return hit.answer;
  /**
   * A resolver that throws is "we do not know", not a 500 on the auth hook.
   *
   * `whoisAddress` catches its own failures, so in the daemon this never fires
   * — which is exactly why it is here: the guard would otherwise live in a
   * dependency, and a different resolver would remove it without anybody
   * noticing. An exception escaping into `onRequest` would fail **open** in the
   * worst way, by answering 500 to the owner and telling them nothing.
   */
  // The question is remembered, not only its answer: a caller's requests arriving together start one lookup, not one program each.
  const answer = (async () => {
    try {
      return await whois(ip);
    } catch {
      return null;
    }
  })();
  const entry = { until: Number.POSITIVE_INFINITY, answer };
  remembered.set(ip, entry);
  const said = await answer;
  // Only this lookup's own entry: `forgetIdentities` may have emptied the map meanwhile.
  entry.until = Date.now() + (said?.user ? WHOIS_TTL_MS : WHOIS_NOBODY_TTL_MS);
  return said;
}

/** What the checks below read. Without a method the request is judged as a write. */
type Asked = Pick<FastifyRequest, "headers" | "ip"> & { method?: string; raw?: { socket?: unknown } };

export async function identify(
  request: Asked,
  whois: typeof whoisAddress = whoisAddress,
  publicOrigin?: string | null,
  here: FarEndDeps = {},
): Promise<Identity | null> {
  const headers = (request.headers ?? {}) as Record<string, unknown>;
  if (sentFromElsewhere({ headers, ...(request.method === undefined ? {} : { method: request.method }) }, publicOrigin) !== null) return null;
  const peer = (request.ip ?? "").replace(/^::ffff:/, "");
  const arrived = arrivalOf(headers, peer);

  if (arrived === "relayed") {
    // Loopback, so this came from something on this machine. That is not yet
    // `tailscale serve`: any program here can type its header (far-end.ts).
    const login = tailscaleHeaders(headers)["tailscale-user-login"];
    if (!login) return null;
    // A request that came over no connection was made inside this process.
    const socket = request.raw?.socket;
    if (socket instanceof Socket && !(await heldByTheSystem(socket, here))) return null;
    // Serve says whom it passes on. Where that is this computer, the login is its owner's whoever asked (far-end.ts).
    const callers = String(headers["x-forwarded-for"] ?? "").split(",").filter(Boolean);
    if (callers.length > 0 && (await sharedCaller(callers, here))) return null;
    return { user: login, machine: null, how: "tailscale serve header" };
  }

  if (arrived === "direct") {
    /**
     * And only for an address Tailscale could actually know about.
     *
     * `arrivalOf` answers "direct" for anything that is neither loopback nor
     * the tailnet, because for *reporting* that is the honest reading. For
     * *granting* it is not enough: the check that the address is a tailnet one
     * lived inside `whoisAddress`, which is a dependency — so a different
     * resolver, or a stub in a test, removed it silently. It is asserted here,
     * where the decision is made.
     */
    if (!isTailnetAddress(peer)) return null;
    // Whois would name this computer's owner for any program here that dials its own tailnet address.
    if (await sharedCaller([peer], here)) return null;
    const answer = await cachedWhois(peer, whois);
    if (!answer || !answer.user) return null;
    return { user: answer.user, machine: answer.machine, how: "tailnet peer address" };
  }

  // Loopback with no proxy in front of it is something on the mini itself, and
  // Tailscale has nothing to say about it. That is not an identity.
  return null;
}

/**
 * Is this request from the owner, and how do we know?
 *
 * `expected` is the account from the config. Absent or empty means the feature
 * is off and nothing is an identity — the fail-closed default, so the code can
 * ship before the decision is written down.
 */
export async function verifyIdentity(
  request: Asked,
  expected: string | null | undefined,
  whois: typeof whoisAddress = whoisAddress,
  publicOrigin?: string | null,
  here?: FarEndDeps,
): Promise<Identity | null> {
  if (!expected) return null;
  const identity = await identify(request, whois, publicOrigin, here);
  return identity && sameAccount(identity.user, expected) ? identity : null;
}

/**
 * Is this request from somebody on the `readers:` list, M37?
 *
 * The same derivation as the owner's, compared against a list. An empty
 * list asks Tailscale nothing and grants nothing. What a reader may reach is
 * the hook's decision (`readerRoute`), not this function's.
 */
export async function readerIdentity(
  request: Asked,
  readers: readonly string[],
  whois: typeof whoisAddress = whoisAddress,
  publicOrigin?: string | null,
  here?: FarEndDeps,
): Promise<Identity | null> {
  if (readers.length === 0) return null;
  const identity = await identify(request, whois, publicOrigin, here);
  return identity && readers.some((reader) => sameAccount(identity.user, reader)) ? identity : null;
}

/**
 * The paths a reader reaches without the token, M37: the front page's reads
 * and `/via`, and since M40 bmoreTGIF's issue (its page is a reader's too). `/api/front/status` is in because the page polls it while a run
 * is going, and a 401 there raises the token box. Never the order PUT,
 * Refresh, the dashboard, a live view or the CDP proxy.
 */
const READER_API_GETS = new Set(["/api/front", "/api/front/calendar", "/api/front/status", "/api/bmoretgif"]);

/** The pages' reads (plan 6ad784c), as the front page's: the list, a page, its calendar and its status. */
const READER_PAGE = /^\/api\/pages(?:\/[a-z][a-z0-9-]*(?:\/(?:calendar|status))?)?$/;

/** bmoreTGIF's issue pictures, M40: one weekend's, by id, nothing else under it. */
const READER_IMAGE = /^\/api\/bmoretgif\/images\/\d{4}-\d{2}-\d{2}\/[a-z0-9][a-z0-9-]*\.jpg$/;

export function readerRoute(method: string, path: string): boolean {
  if (path === "/via" || path.startsWith("/via/")) return true;
  if (method !== "GET") return false;
  return READER_API_GETS.has(path) || READER_PAGE.test(path) || READER_IMAGE.test(path);
}

/** The line for `auth.reader`: the login and how it was known, no device. */
export function describeReader(identity: Identity): string {
  return `admitted reader ${identity.user} by ${identity.how}, without the token`;
}

/** `auth.reader` is written once per login per this long. */
export const READER_NOTE_MS = 3_600_000;

/**
 * Two account names being the same one.
 *
 * Case-insensitive and trimmed, because these arrive from a header and from a
 * config file written by a person, and neither is careful about either. Nothing
 * cleverer: no domain matching, no prefixes. An account is the whole string.
 */
export function sameAccount(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** One line for the log, so a grant is never silent. */
export function describeGrant(identity: Identity): string {
  const where = identity.machine ? ` from ${identity.machine}` : "";
  return `accepted ${identity.user}${where} by ${identity.how}, so no token was needed`;
}

/**
 * How a device asked, when it was turned away.
 *
 * **A refusal used to leave no trace whatsoever.** A grant writes
 * `auth.identity`; the token path writes nothing because it needs nothing; and
 * the 401 at the end of the hook wrote nothing at all. So a device that could
 * not get in was invisible in every direction at once, and the only evidence a
 * refusal had happened was the owner seeing a form on their tablet — which
 * is how a live view spent a morning being diagnosed from a screenshot.
 *
 * Deliberately says only the *shape* of the attempt. Never the token, never a
 * prefix of it, and no address: which of the two doors was tried, and what each
 * one said, is the whole of what separates "this device has never signed in"
 * from "something that was working stopped".
 */
/**
 * How long one shape of refusal stays quiet after being written.
 *
 * Long enough that a page reconnecting on a timer is a handful of lines an
 * hour; short enough that a run of them still reads as a run.
 */
export const REFUSAL_QUIET_MS = 60_000;

export function describeRefusal(shape: {
  path: string;
  arrived: Arrival;
  bearer: "absent" | "wrong";
  identity: "not tried" | "not configured" | "no match" | "not serve" | "host" | "page";
}): string {
  const token =
    shape.bearer === "absent" ? "no token was presented" : "the token presented did not match";
  const identity = {
    "not tried": "identity was not tried on this path",
    "not configured": "no account is configured for identity",
    "no match": "identity did not answer for a configured account",
    "not serve": "this computer has other accounts, and the connection its login header came on is not known to be Tailscale's own",
    host: "identity does not count under a host name that is not ours",
    page: "identity does not count for what another site's page sends",
  }[shape.identity];
  return `refused ${shape.path}, arrived ${shape.arrived}: ${token}, and ${identity}`;
}
