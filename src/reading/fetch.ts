/**
 * M27: fetching one asset **through the profile's own browser**.
 *
 * That is the whole reason a paywalled image resolves: the mini is signed in
 * and the tablet is not, so the request must be made by the browser that holds
 * the session. It is also the bound that keeps this from being a new egress
 * class — **the proxy fetches only URLs that appeared in the page's own DOM**,
 * enforced one level up by the item store, so the mini asks for what the page
 * would have asked for anyway.
 *
 * `Network.loadNetworkResource` rather than a `fetch()` in the page: a page's
 * own `fetch` is subject to that page's `connect-src`, so a publisher with a
 * strict policy could stop us loading *its own* images. The CDP call is not
 * subject to page CSP — the same property that lets the recorder be injected
 * at all, measured on `bbc.com/news`.
 *
 * ---
 *
 * **Redirects, and a bound I stated more confidently than I had checked.**
 *
 * The item store bounds the URL the daemon *asks for*. It does not bound where
 * a 302 sends it, and `Network.loadNetworkResource` exposes no switch for
 * following them — so "the proxy fetches only URLs that appeared in the page's
 * own DOM" is true of the request and not of the eventual response.
 *
 * **Measured rather than assumed**, because the manager asked for a decision
 * and a decision needs the fact. A local origin answering 302 to a second host:
 *
 * ```
 * hits: origin/page -> origin/start.png -> elsewhere/moved.png
 * success: true  status: 200  body: "ELSEWHERE-BYTES"
 * resource keys: success, httpStatusCode, stream, headers
 * ```
 *
 * **It follows, and the final URL is not in the response.** So capping hops,
 * restricting to the original host, and *recording where it ended up* are all
 * unavailable through this call — not rejected on judgement, simply not
 * offered. Refusing 3xx is not available either: the follow happens inside
 * Chrome and we never see the 302.
 *
 * So the claim is narrowed to the one that is true: **the daemon asks only for
 * URLs the page's DOM held, and where those redirect, the profile's browser
 * follows exactly as it would have for the page itself.** A CDN answering an
 * image with a 302 is the ordinary case and the page would have followed it.
 * What that does *not* cover is a lazy image the reader never scrolled to: its
 * URL is in the DOM, the page never fetched it, and we do.
 *
 * Buying the tighter bound means a different mechanism — `Fetch.enable` with
 * request interception, which sees every hop and can refuse one. That is a
 * real option and a much larger one, and it is the manager's call rather than
 * something to slide in here.
 */

/** The slice of CDP this needs, so the flow can be tested without a browser. */
export interface CdpLike {
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
}

export interface FetchedAsset {
  status: number;
  contentType: string;
  body: Buffer;
}

/** The most one asset may be. A reading page is not a download manager. */
export const MAX_ASSET_BYTES = 32 * 1024 * 1024;

/** Headers arrive with whatever casing the origin used. */
function headerOf(headers: unknown, name: string): string | null {
  if (typeof headers !== "object" || headers === null) return null;
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === name && typeof value === "string") return value;
  }
  return null;
}

/**
 * Read a CDP stream to the end, or give up at the cap.
 *
 * Chunks arrive base64 when `base64Encoded` is set and as text otherwise, and
 * both happen — an image is the first and a stylesheet is the second.
 */
async function readStream(cdp: CdpLike, handle: string, sessionId: string): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const read = await cdp.send("IO.read", { handle, size: 512 * 1024 }, sessionId);
    const data = typeof read["data"] === "string" ? read["data"] : "";
    if (data) {
      const chunk = Buffer.from(data, read["base64Encoded"] === true ? "base64" : "utf8");
      total += chunk.length;
      // Bounded rather than trusted. A hostile or broken origin should cost a
      // failed asset, not the daemon's memory on a machine that swaps.
      if (total > MAX_ASSET_BYTES) return null;
      chunks.push(chunk);
    }
    if (read["eof"] === true) break;
    // No data and no eof would spin. Treat it as a failed read rather than a
    // loop nobody bounded — a wait that cannot fail is a hang.
    if (!data) return null;
  }
  return Buffer.concat(chunks);
}

/**
 * Fetch `url` using `profile`'s browser, or null if it could not be had.
 *
 * Null rather than a thrown error at every failure, because the route's answer
 * to all of them is the same 502: the caller learns the asset is unavailable
 * and nothing about why, which is the same reasoning as the identical 404s.
 */
export async function fetchThroughProfile(
  cdp: CdpLike,
  url: string,
  /**
   * **The page being read, named rather than guessed.**
   *
   * An earlier version took whichever target answered `type === "page"` first,
   * which is a fact about tab order and not about the reading. Measuring the
   * redirect question turned up why it matters: a frame with an opaque origin
   * — `about:blank`, or the daemon's own idle page — makes the load fail
   * outright with a net error and no request leaving the machine. The first
   * page target in a profile is quite often exactly that.
   *
   * So the caller says which page, and the reading session is what knows.
   */
  targetId: string,
): Promise<FetchedAsset | null> {
  const attached = (await cdp.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  })) as { sessionId?: string };
  const sessionId = attached.sessionId;
  if (!sessionId) return null;

  let handle: string | null = null;
  try {
    const tree = (await cdp.send("Page.getFrameTree", {}, sessionId)) as {
      frameTree?: { frame?: { id?: string } };
    };
    const frameId = tree.frameTree?.frame?.id;
    if (!frameId) return null;

    const loaded = (await cdp.send(
      "Network.loadNetworkResource",
      {
        frameId,
        url,
        /**
         * **Credentials included, deliberately.** The subscription is the
         * point: an asset behind the owner's own session must resolve, and
         * it is the profile's own browser asking for a URL that profile's own
         * page referenced.
         */
        options: { disableCache: false, includeCredentials: true },
      },
      sessionId,
    )) as {
      resource?: { success?: boolean; httpStatusCode?: number; stream?: string; headers?: unknown };
    };

    const resource = loaded.resource;
    if (!resource?.success || !resource.stream) return null;
    handle = resource.stream;

    const body = await readStream(cdp, handle, sessionId);
    if (!body) return null;

    return {
      status: typeof resource.httpStatusCode === "number" ? resource.httpStatusCode : 200,
      // A missing type is not a guess. `octet-stream` renders nothing and
      // claims nothing, which is better than asserting `text/html` at a viewer.
      contentType: headerOf(resource.headers, "content-type") ?? "application/octet-stream",
      body,
    };
  } catch {
    return null;
  } finally {
    // Both released whatever happened: a stream handle and an attached session
    // are each a thing the browser holds until told otherwise.
    if (handle) await cdp.send("IO.close", { handle }, sessionId).catch(() => undefined);
    await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
  }
}
