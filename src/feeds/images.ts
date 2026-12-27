/**
 * M23: the picture on a card, fetched by the daemon so the tablet never asks a
 * publisher for anything.
 *
 * **The client names a token and never a URL.** The token resolves to the
 * address a publisher put in a feed, on a row that is the owner's own — so
 * a client cannot ask this route for an arbitrary address, which is what stops
 * it becoming an open relay on the tailnet.
 *
 * Everything else here is a refusal. https only, two redirects, an image
 * content type required, a byte cap applied while reading, a timeout, no
 * cookies, no referrer. **An image that fails any of it is simply absent**:
 * a card without a picture is a card, and an error the page has to handle is
 * a worse outcome than a gap.
 */

import type { DatabaseSync } from "node:sqlite";
import { resizedCandidate } from "./parse.ts";
import { USER_AGENT } from "./poll.ts";

/**
 * The most picture we will take from a publisher.
 *
 * The plan's figure. Measured against the seven: the largest image on the
 * front page of any of them was 5.59 MB, on The Verge, which is why
 * `image_query_append` exists — a resize the publisher's own CDN performs
 * brings that one to 93 KB. Everything else measured came in under 800 KB.
 */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/**
 * How much of the owner's memory the pictures may hold.
 *
 * **Small on purpose.** The mini has 16 GB and swaps; a front page of 250
 * items at the sizes measured would be some 75 MB held for a page nobody may
 * be looking at. A miss costs one fetch the publisher was going to serve
 * anyway. If this proves too small in use the answer is a cache on disk under
 * the daemon's state directory, not a larger number here.
 */
export const MAX_CACHE_BYTES = 24 * 1024 * 1024;

export interface FetchedImage {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  /**
   * Everything the route must send, so that it cannot send less.
   *
   * **A content type is a claim the origin makes.** Requiring `image/*` is an
   * allow-list on the permissive side and is right, but a publisher serving
   * HTML labelled `image/png` passes it — and without `nosniff` a browser may
   * decide for itself what it is looking at. So the guarantee is not the check:
   * it is that nothing served from here can execute as us, whatever it turns
   * out to be.
   *
   * **These are the reading proxy's headers, deliberately identical.** M27's
   * asset route settled on `sandbox; default-src 'none'` plus `nosniff` on
   * every response, on the reasoning that *an asset that needs neither loses
   * nothing*. The difference between that proxy and this one should be what
   * they serve and never how much they trust a header, so they are the same
   * strings and a test says so.
   *
   * Returned with the image rather than left to the caller because a route
   * that must remember to add a header is a route that will one day not.
   */
  readonly headers: Readonly<Record<string, string>>;
}

/** What every image response carries. See `FetchedImage.headers`. */
export const IMAGE_RESPONSE_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": "sandbox; default-src 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<Response>;

/** Least-recently-used, bounded by bytes rather than by count. */
export class ImageCache {
  readonly #entries = new Map<string, FetchedImage>();
  readonly #cap: number;
  #bytes = 0;

  constructor(cap: number = MAX_CACHE_BYTES) {
    this.#cap = cap;
  }

  get size(): number {
    return this.#bytes;
  }

  get(token: string): FetchedImage | undefined {
    const found = this.#entries.get(token);
    if (found === undefined) return undefined;
    // Re-insert so iteration order is least-recent first.
    this.#entries.delete(token);
    this.#entries.set(token, found);
    return found;
  }

  put(token: string, image: FetchedImage): void {
    if (image.bytes.byteLength > this.#cap) return;
    const existing = this.#entries.get(token);
    if (existing) this.#bytes -= existing.bytes.byteLength;
    this.#entries.set(token, image);
    this.#bytes += image.bytes.byteLength;
    for (const [key, value] of this.#entries) {
      if (this.#bytes <= this.#cap) break;
      if (key === token) continue;
      this.#entries.delete(key);
      this.#bytes -= value.bytes.byteLength;
    }
  }
}

export interface ImageOptions {
  readonly cache?: ImageCache;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  /**
   * The parameter to append for the feed this item came from, or nothing.
   *
   * **A transformation we perform, not a property of the feed.** Only ever a
   * parameter on a URL the feed supplied; never a host, never a path, never a
   * URL assembled from parts.
   *
   * A resolver rather than a string because the setting is per feed and the
   * caller knows the config — only The Verge has one. Taking both a literal
   * and a resolver would be two mechanisms for one setting, which is the thing
   * that keeps going wrong here.
   */
  imageQueryFor?(feedUrl: string): string | undefined;
}

function refuse(): null {
  return null;
}

async function readImage(response: Response, cap: number): Promise<FetchedImage | null> {
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim();
  /**
   * **The type comes from the response and never from the URL.** Measured on
   * the seven: 158 of 159 image addresses do carry a file extension, so the
   * argument is not that there is nothing to read — it is that reading it
   * would be wrong. The one exception is a New Yorker item whose
   * `media:thumbnail` is **an `.mp4`, declared with no `type` at all**, so a
   * URL can promise an image and deliver a video just as easily as the
   * reverse. The response is the only thing that knows.
   */
  if (!contentType.startsWith("image/")) return refuse();
  const body = response.body;
  if (body === null) return refuse();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      return refuse();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return {
    bytes,
    contentType,
    headers: { ...IMAGE_RESPONSE_HEADERS, "content-type": contentType },
  };
}

async function fetchOne(
  url: string,
  fetcher: FetchLike,
  timeoutMs: number,
): Promise<FetchedImage | null> {
  let at = url;
  for (let hop = 0; hop <= 2; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(at);
    } catch {
      return refuse();
    }
    if (parsed.protocol !== "https:") return refuse();

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetcher(at, {
        headers: {
          "user-agent": USER_AGENT,
          accept: "image/*",
          // No cookies are sent because none are held: this is the daemon
          // itself, not a profile. The referrer is omitted so a publisher's
          // CDN is never told which of the owner's pages asked.
          "referrer-policy": "no-referrer",
        },
        redirect: "manual",
        signal: abort.signal,
      });
    } catch {
      return refuse();
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location === null) return refuse();
      try {
        at = new URL(location, at).toString();
      } catch {
        return refuse();
      }
      continue;
    }
    if (response.status !== 200) return refuse();
    return readImage(response, MAX_IMAGE_BYTES);
  }
  return refuse();
}

/**
 * The picture for one card, or nothing.
 *
 * **The fallback chain, in the order the manager approved it:** the
 * transformed URL, then the URL the feed gave, then no image. A resize that
 * 404s must not cost the reader the picture — which is the whole reason the
 * row stores what the publisher wrote rather than what we intend to ask for.
 */
export async function imageForToken(
  db: DatabaseSync,
  token: string,
  options: ImageOptions = {},
): Promise<FetchedImage | null> {
  const cache = options.cache;
  const cached = cache?.get(token);
  if (cached) return cached;

  const row = db
    .prepare("SELECT image_url, feed_url FROM feed_items WHERE token = ?")
    .get(token) as { image_url: string | null; feed_url: string } | undefined;
  // An unknown token resolves to nothing, exactly as a guessed one should.
  if (row?.image_url == null) return refuse();

  const fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 10_000;

  const attempts: string[] = [];
  const append = options.imageQueryFor?.(row.feed_url);
  if (append) {
    const resized = resizedCandidate(row.image_url, append);
    if (resized !== null) attempts.push(resized);
  }
  attempts.push(row.image_url);

  for (const attempt of attempts) {
    const image = await fetchOne(attempt, fetcher, timeoutMs);
    if (image !== null) {
      cache?.put(token, image);
      return image;
    }
  }
  return refuse();
}
