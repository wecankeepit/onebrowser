/**
 * M28: what the interception shell serves for a name a profile claims.
 *
 * The tablet types `nytimes.com`, the responder points it at the mini, the TLS
 * front presents a certificate for that name, and **this decides what comes
 * back**: a reading session on the profile that claims the domain, showing the
 * page that profile loaded.
 *
 * ## The invariant, and where it actually lives
 *
 * **The interception layer may never make an upstream request of its own.**
 * Every byte that reaches a publisher comes from the profile's Chrome. A
 * fallback fetch here would present a non-browser TLS fingerprint carrying a
 * real session cookie — **worse than either alone**, and the precise failure
 * this design exists to avoid.
 *
 * It is structural rather than promised: **this module imports no HTTP client
 * and is handed none.** Its only outward call is `navigate`, which drives a
 * profile's browser through CDP. There is nothing here that could fetch, so
 * there is nothing to remember not to do.
 *
 * That was already half true of `tls/front.ts`, which takes its fetcher as a
 * dependency and has no client either — worth saying, because whoever built it
 * that way made this milestone cheaper.
 *
 * ## Why the answer is a page and not a proxy
 *
 * The mini does not forward the tablet's request. It loads the URL **in the
 * profile that is signed in** and serves the mirror under the real hostname, so
 * the publisher sees one signed-in Chrome on a Mac at the owner's home
 * address — which is the truth. **Nothing is disguised**, because the browser
 * talking to the site genuinely is the browser that signed in.
 */
import { domainsClaimedBy } from "../config/load.ts";
import { resolveProfile, type ProfileFacts } from "../policy/resolve.ts";
import { isSearchProfile, SEARCH_PROFILE_PRIVATE } from "../policy/google-domains.ts";
import type { ReadingSession, ReadingSessions } from "./sessions.ts";

/** What the front should send back. Deliberately the same shape it already speaks. */
export type FrontAnswer =
  /**
   * The mirror, and **the session it is for.** The caller needs the id to set
   * the cookie the page's own pictures will present — under the shell there is
   * no other response to the tablet to set it on.
   */
  | { kind: "page"; html: string; sessionId: string }
  | { kind: "refused"; status: number; reason: string };

export interface ReadingFrontDeps {
  /** Every profile, so the claim is decided by the one existing rule. */
  profiles(): readonly ProfileFacts[];
  sessions: ReadingSessions;
  /**
   * Drive the claiming profile to `url` and begin recording it.
   *
   * **The only outward call in this module, and it goes through a browser.**
   * Injected so the decision above can be tested without one — and so there is
   * exactly one thing here that reaches the world, which is what makes the
   * invariant checkable rather than aspirational.
   */
  open(profile: string, url: string): Promise<ReadingSession>;
  /** The page that replays a session, by id. */
  viewerHtml(sessionId: string): string;
}

export function claimingProfile(
  url: string,
  profiles: readonly ProfileFacts[],
): { profile: string } | { refused: string } {
  let resolution;
  try {
    resolution = resolveProfile(url, profiles);
  } catch {
    return { refused: "no profile could be resolved for that address" };
  }

  const owner = profiles.find((profile) => profile.id === resolution.profile);
  if (!owner) return { refused: "that profile is not configured" };
  // Card G2d: never intercepted to the search profile.
  if (isSearchProfile(owner)) return { refused: SEARCH_PROFILE_PRIVATE };

  /**
   * The claim has to be explicit. `reason` says *why* the resolver chose this
   * profile, and the fallthrough to `anon` is the one answer that is not a
   * claim — it is the absence of one.
   */
  /**
   * **`domainsClaimedBy`, not `owner.domains`.**
   *
   * The raw field omits every domain a *site* claims — `myaccount.google.com`
   * among them — so the first version of this gate refused names the CA
   * vouches for, and nothing would have said so. There were three
   * implementations of this union before M28 asked which one was canonical;
   * there is one now, and the CA's name constraints share it.
   */
  const claimed = domainsClaimedBy(owner).some(
    (domain) =>
      resolution.host === domain ||
      resolution.host.endsWith(`.${domain}`) ||
      resolution.registrable === domain,
  );
  if (!claimed) {
    return { refused: "no profile claims that domain, so it is not intercepted" };
  }

  /**
   * **Claimed and disabled are different answers, and the reader gets the true
   * one.**
   *
   * The CA's name constraints are not filtered by `enabled` — filtering them
   * would make turning a profile on require a new root and a reinstall on every
   * device. So the certificate vouches for this name and the daemon will not
   * serve it, and **the honest thing is to say which**, rather than let a
   * reader meet a name that silently is not there.
   */
  if (owner.enabled === false) {
    return { refused: `${owner.id} is switched off, so its pages are not served` };
  }

  return { profile: resolution.profile };
}

/**
 * Serve `url` from the profile that claims it.
 *
 * Refusals are plain text and say why, because **the tablet's own Chrome is the
 * client** — a reader who typed an address and got a blank page has nothing to
 * act on, and this is the one surface where the daemon talks directly to a
 * person rather than to a script.
 */
export async function readingAnswer(url: string, deps: ReadingFrontDeps): Promise<FrontAnswer> {
  const claim = claimingProfile(url, deps.profiles());
  if ("refused" in claim) return { kind: "refused", status: 403, reason: claim.refused };

  try {
    const session = await deps.open(claim.profile, url);
    return { kind: "page", html: deps.viewerHtml(session.id), sessionId: session.id };
  } catch (error) {
    /**
     * The profile could not be driven there — asleep and unwakeable, stopped by
     * hand, or the navigation did not answer inside the client's bound. Said as
     * a gateway failure because **it is not the tablet's fault and not ours**,
     * and the reason is the browser's.
     */
    return {
      kind: "refused",
      status: 502,
      reason: error instanceof Error ? error.message : "that page could not be opened",
    };
  }
}

/**
 * What the interception shell should do with one request.
 *
 * Three answers, and the third is the only one that moves a browser.
 */
export type ShellDecision =
  | { kind: "ours"; sessionId: string }
  | { kind: "refuse"; status: number; reason: string }
  | { kind: "mirror"; url: string };

/** `/api/reading/<id>/…` — the shape whose first segment names a session. */
const READING_PREFIX = "/api/reading/";

/**
 * **The viewer's own files, which the mirror cannot render without.**
 *
 * Found by running the chain rather than by reading it: the shell served the
 * page and refused its script, so the tablet got a viewer that could not load
 * itself — **a 200 with a document that does nothing**, which no unit test
 * could see because each piece passed alone.
 *
 * It is a list, which this file otherwise refuses to keep — so it is **derived
 * rather than guessed**: a test reads `reading.html` and asserts that every
 * path it references is admitted here. The list cannot drift from the page
 * without something failing.
 *
 * Still a door to one room: these five and the reading routes. Not `/ui/`,
 * which would put the dashboard under a publisher's name.
 */
const VIEWER_ASSETS: readonly string[] = [
  "/ui/reading.js",
  "/ui/reading-boot.js",
  "/ui/style.css",
  "/ui/vendor/rrweb.js",
  "/ui/vendor/rrweb.css",
];

/** Exposed so the test can check the page and the list agree. */
export function viewerAssets(): readonly string[] {
  return VIEWER_ASSETS;
}

/**
 * **Only a document request may drive a profile.**
 *
 * The front cannot tell a navigation from a `fetch()` by the path, and it must,
 * because **driving a profile is egress a publisher sees.** Chrome sends
 * `Sec-Fetch-Dest` on every request: `document` for a navigation, `empty` for a
 * `fetch()`, `image` for an `<img>`.
 *
 * The mirror's own subresources are all rewritten to item ids, so **a
 * non-document request under a claimed name that is not ours is either stale, a
 * leak the scrub missed, or something the tablet did on its own** — and none of
 * those should move a signed-in browser. Refused rather than mirrored.
 *
 * Absent rather than defaulted permissive: a client that sends no
 * `Sec-Fetch-Dest` is not a browser navigating, and the expensive answer is the
 * one that needs to be asked for.
 */
function isDocument(headers: Record<string, string | string[] | undefined>): boolean {
  const dest = headers["sec-fetch-dest"];
  return (Array.isArray(dest) ? dest[0] : dest) === "document";
}

/**
 * Decide one request arriving at the shell under a claimed hostname.
 *
 * **A path is the daemon's iff it names a live session.** A publisher would
 * have to serve a path containing a 96-bit secret it has never seen, which is
 * not unlikely but unavailable — and it fails safe, because an id we do not
 * know is not ours.
 *
 * **A stale id is refused rather than mirrored, and that is not a detail.** A
 * tablet tab left open after the sweep closed its session keeps polling every
 * fifteen seconds. Mirroring those polls would open a session and **navigate a
 * signed-in Chrome to `https://www.nytimes.com/api/reading/<hex>/events`** —
 * egress the publisher sees, from the owner's home address, on a path that
 * means nothing, until the tablet is noticed. The residual is that a publisher
 * genuinely serving `/api/reading/…` gets one 404 there, which is the right
 * trade against a hijack.
 */
export function decideShellRequest(
  url: string,
  headers: Record<string, string | string[] | undefined>,
  isLiveSession: (id: string) => boolean,
  /** The reserved prefix, from `readingPrefix()`. */
  prefix: string,
): ShellDecision {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return { kind: "refuse", status: 400, reason: "that is not an address" };
  }

  const reserved = `/${prefix}/`;
  if (path.startsWith(reserved)) {
    const rest = path.slice(reserved.length - 1);

    /**
     * **A door to one room, not to the daemon.**
     *
     * The prefix is unguessable, which makes it a capability — and a capability
     * that reached all of `/api/` would be one that reached the CDP proxy, the
     * consumer routes and everything else behind the owner token. It reaches
     * the reading routes and nothing else, so **learning it buys an attacker
     * exactly the article the tablet was already showing.**
     */
    if (VIEWER_ASSETS.includes(rest)) {
      // The viewer's own files, served from the daemon under the prefix.
      return { kind: "ours", sessionId: "" };
    }

    if (!rest.startsWith(READING_PREFIX)) {
      return { kind: "refuse", status: 404, reason: "not found" };
    }

    const id = rest.slice(READING_PREFIX.length).split("/")[0] ?? "";
    if (id && isLiveSession(id)) return { kind: "ours", sessionId: id };

    /**
     * Ours by shape and not by id: **nobody's, and the safe answer is
     * nothing.** A tablet tab left open after the sweep polls every fifteen
     * seconds; mirroring those polls would navigate a signed-in Chrome to a
     * meaningless publisher URL, from the owner's home address, until
     * somebody noticed the tablet.
     *
     * **This is why the prefix is persisted.** After a restart the sessions are
     * gone whatever we do — but a stale tab's request still arrives carrying a
     * prefix we recognise, so it lands here and is refused, rather than being
     * read as a page navigation.
     */
    return { kind: "refuse", status: 404, reason: "no such reading session" };
  }

  /**
   * **A path naming a live session is ours, prefix or no prefix — the other
   * half of "either alone sufficient", and the measurement is what showed it
   * was load-bearing rather than decorative.**
   *
   * The mirror's own asset URLs are written by the *scrubber*, which turns a
   * publisher's URL into `/api/reading/<session>/item/<id>`. It knows nothing
   * about a shell and should not: it runs identically whether the reader is on
   * the tailnet name or under a publisher's. **So those URLs carry no prefix**,
   * and without this every picture in a mirrored article went to the
   * publisher's root.
   *
   * It is safe for the reason the id was chosen: a publisher would have to
   * serve a path containing a 96-bit secret it has never seen. And a *stale*
   * id here is refused for the same reason it is under the prefix — a poll from
   * an abandoned tab must not become a navigation.
   */
  if (path.startsWith(READING_PREFIX)) {
    const id = path.slice(READING_PREFIX.length).split("/")[0] ?? "";
    if (id && isLiveSession(id)) return { kind: "ours", sessionId: id };
    return { kind: "refuse", status: 404, reason: "no such reading session" };
  }

  if (!isDocument(headers)) {
    return {
      kind: "refuse",
      status: 404,
      reason: "only a page navigation is served through here",
    };
  }

  return { kind: "mirror", url };
}

/**
 * The viewer page, prepared for the origin it will be served from.
 *
 * **From the daemon the base is empty and the page is unchanged.** Through the
 * shell the origin is the publisher's own name, so every path the page uses for
 * *our* routes has to carry the reserved prefix — otherwise `/ui/reading.js`
 * is a request for the publisher's `/ui/reading.js`, and `/api/reading/…` is a
 * request for theirs.
 *
 * A string transform rather than a template so the file on disk stays the page
 * the daemon serves directly: **one viewer, two origins**, and the difference
 * is applied at the door rather than maintained as a second copy.
 */
export function viewerFor(html: string, base: string, sessionId?: string): string {
  if (!base) return html;
  const prefixed = html
    .replaceAll('src="/ui/', `src="${base}/ui/`)
    .replaceAll('href="/ui/', `href="${base}/ui/`);
  /**
   * Declared before the boot script runs, because the boot script reads it on
   * its first line — an assignment after the tag would be a base that arrives
   * too late and a page that silently asks the publisher for our routes.
   */
  /**
   * **The session is told to the page, not derived from the address.**
   *
   * Served from the daemon the path *is* `/ui/reading/<id>`, so the page can
   * read it. **Served under the shell the path is the publisher's** —
   * `/article`, `/section/world` — and the page took the last segment as a
   * session id and asked for `…/api/reading/article/events`. It had no way to
   * know better, because the address it is at is not ours.
   */
  const declared =
    `window.__onebrowserBase=${JSON.stringify(base)}` +
    (sessionId ? `;window.__onebrowserSession=${JSON.stringify(sessionId)}` : "");
  return prefixed.replace("</head>", `  <script>${declared}</script>\n  </head>`);
}
