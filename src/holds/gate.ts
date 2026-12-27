/**
 * Card R1 (contract multi-node §11.4): whether this node takes a queue request. A node takes it only when (a) it publishes the route, and
 * (b) it holds every identity the request may use. An identity a node does not govern by hold is still this node's only if the profile is configured
 * here (a subscription profile, `tapesearch`); a request that uses none (`health`) may be taken by any node.
 *
 * The decision is made before the claim, and it is only ever "not me": the request stays pending for the node that can serve it, as one a
 * node never saw would. Nothing is written for a request that is left.
 */
import { resolveRequestFrom } from "../consumers/googlong/resolve.ts";
import type { RequestDocument } from "../consumers/googlong/requests.ts";
import { engineFor, GOOGLE_SEARCH_ENGINES } from "../engines/index.ts";
import type { Registry } from "../registry/index.ts";
import { HOME_ARCHIVE, isArchiveUrl } from "../home-archive/index.ts";
import { ABCD_VIDEO } from "./state.ts";
import type { Holds } from "./manager.ts";
import { doesUnshared } from "./mini.ts";
import { SEAT_IDENTITY } from "./seats-reading-job.ts";

export const GOOGLE_IDENTITY = "gsearch";

/** Card H1: the engine recipes whose pages are on archive.org (`ia_scholar`: scholar.archive.org). */
const ARCHIVE_ENGINES: ReadonlySet<string> = new Set(["ia_scholar"]);

export interface IdentityContext {
  registry: Pick<Registry, "store" | "profile">;
  now: number;
}

/**
 * The identities a request may use. `null` is a request this node cannot serve at all (a `resolve` whose tokens the other node minted: §11.7, such a
 * request is taken only by the node that issued it).
 */
export function identitiesFor(document: { route: string; body: Record<string, unknown> }, context: IdentityContext): string[] | null {
  switch (document.route) {
    case "search":
    case "videos":
      return [GOOGLE_IDENTITY];
    case "engine": {
      const id = typeof document.body["engine"] === "string" ? document.body["engine"] : "";
      // A Google recipe's profile is the config line's (`engineFor`); under holds it is `gsearch` whatever that line says.
      if (GOOGLE_SEARCH_ENGINES.has(id)) return [GOOGLE_IDENTITY];
      const profile = engineFor(id)?.profile;
      // Card H1: ia_scholar searches scholar.archive.org, so it needs the Archive's one budget with the profile.
      const extra = ARCHIVE_ENGINES.has(id) ? [HOME_ARCHIVE] : [];
      return profile ? [profile, ...extra] : extra;
    }
    case "tapesearch/episode":
      return ["tapesearch"];
    case "fetch": {
      const given = typeof document.body["profile"] === "string" ? document.body["profile"].trim() : "";
      const url = typeof document.body["url"] === "string" ? document.body["url"].trim() : "";
      return [given === "" || given === "anonymous" ? "anon" : given, ...(isArchiveUrl(url) ? [HOME_ARCHIVE] : [])];
    }
    case "ia_borrow":
      // Card AB1a: borrowing reads through the `iarchive` profile and spends the home address's one Archive budget. With no such profile the route
      // answers `not_enabled`, and whichever node holds the Archive budget gives that answer.
      return [HOME_ARCHIVE, ...(context.registry.profile("iarchive") ? ["iarchive"] : [])];
    case "ia_save":
      // Card SP1c: a capture goes out from the home address with the owner's account's keys, one budget with the rest of the Archive; whichever node holds it
      // answers, and the keys are the mini's alone (contract proposals/ia-save.md).
      return [HOME_ARCHIVE];
    case "home_job":
      // Card H1: googlong's archive jobs run only where `home-archive` is held (and nothing else is: the child reaches no profile).
      return [HOME_ARCHIVE];
    case "video":
      return [ABCD_VIDEO];
    case "resolve": {
      const tokens = resolveRequestFrom(document.body);
      if (!Array.isArray(tokens)) return []; // a malformed body is answered `bad_request` by whichever node takes it
      const known = tokens.map((token) => context.registry.store.resolveTarget(token, new Date(context.now)));
      // A token a Google recipe minted needs the Google identity, whichever profile the recipe ran on when it was minted.
      // Card H1: a token whose destination is on archive.org needs the Archive's budget as well.
      const archive = known.some((row) => row && isArchiveUrl(row.target));
      const profiles = new Set(known.filter((row) => row !== null && row !== undefined).map((row) => (GOOGLE_SEARCH_ENGINES.has(row!.engine) ? GOOGLE_IDENTITY : row!.profile)));
      // A token this node did not mint: if every token is unknown here, the answer is the same `not_found` the single-node daemon gives, which
      // needs the identities a token could have come from. A mix of known and unknown tokens is the issuing node's alone to answer.
      if (profiles.size === 0) return [GOOGLE_IDENTITY, "anon"];
      return known.every((row) => row) ? [...profiles, ...(archive ? [HOME_ARCHIVE] : [])] : null;
    }
    case "seat": {
      // Card V4: a turn on one site's chat account. A body that names no site is answered `invalid` by whichever node takes it.
      const site = document.body["site"];
      return typeof site === "string" && Object.hasOwn(SEAT_IDENTITY, site) ? [SEAT_IDENTITY[site as keyof typeof SEAT_IDENTITY]] : [];
    }
    case "seat_catalog":
      // Card V4: the three sites' catalogs in one answer, so the node that holds all three.
      return Object.values(SEAT_IDENTITY);
    default:
      // health and any route this daemon does not serve: no identity of the three held ones.
      return [];
  }
}

/** Card V4: the identities that are no profile: the home address's own limits, and the owner's chat accounts'. */
const SHARED_LIMITS: ReadonlySet<string> = new Set([ABCD_VIDEO, HOME_ARCHIVE, ...Object.values(SEAT_IDENTITY)]);

export interface ClaimGate {
  /** Whether this node takes the document now. */
  (document: RequestDocument): boolean;
}

export interface ClaimGateOptions {
  holds: Holds;
  registry: Pick<Registry, "store" | "profile">;
  /** Whether this queue publishes the route here: its routes list, `video` only where the route is built, the seats only where there are seats. */
  publishes: (document: RequestDocument) => boolean;
  now?: () => number;
}

export function makeClaimGate(options: ClaimGateOptions): ClaimGate {
  return (document) => {
    const now = (options.now ?? Date.now)();
    if (!options.publishes(document)) return false;
    const identities = identitiesFor(document, { registry: options.registry, now });
    if (identities === null) return false;
    const available = (identity: string): boolean => {
      // Card R1j: while a hand-back to the preferred node waits for the identity to be idle, nothing new is claimed on it: the request stays for that node.
      if (options.holds.governs(identity)) return options.holds.usable(identity, now) && !options.holds.handingOver(identity, now);
      // Card V4: a limit of the owner's that no hold shares is the mini's to use (`usedElsewhere`); left here, the request stays for it.
      if (SHARED_LIMITS.has(identity)) return !usedElsewhere(options.holds, identity, options.holds.node);
      return Boolean(options.registry.profile(identity));
    };
    // Card P1c (§14.2): `seat_catalog` is answered by a node holding any of the three sites (for those it holds); every other route needs all it names.
    return document.route === "seat_catalog" ? identities.some(available) : identities.every(available);
  };
}

/**
 * Card V3: whether an identity whose limits are the owner's (the home address's, or an account's) is NOT this node's to use now. Where the
 * config governs it, that is the hold's answer. Where it does not (no holds, or the identity not named), no other node is told of this one's
 * counts, so only the mini goes on, as before holds; any other node never does.
 */
export function usedElsewhere(holds: Pick<Holds, "governs" | "useBlocked"> | null, identity: string, node: string, only?: boolean): boolean {
  return holds?.governs(identity) ? holds.useBlocked(identity) : !doesUnshared({ node, only_computer: only });
}
