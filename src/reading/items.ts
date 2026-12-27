/**
 * M27: what the wire carries instead of a URL.
 *
 * **An opaque item id, never a URL from a client.** The daemon holds the map;
 * the tablet holds ids it was given. That is what stops the proxy becoming an
 * open relay on the owner's tailnet — a client cannot ask for an address,
 * only for something we already decided to serve it.
 *
 * Per reading session, deliberately. An id issued for one session does not
 * resolve in another, so a stale link in a closed tab is inert rather than a
 * standing capability.
 *
 * ---
 *
 * **What this is not, because the rationale invites reuse that the mechanism
 * does not.**
 *
 * The sentence above — *the client names an id, never a URL* — is a good rule,
 * and a good rule is exactly what gets borrowed. M23's front page needs ids for
 * its images and the rationale is word for word this one. **The lifetime is the
 * opposite.** A card's picture must survive a restart and be the same id at the
 * next poll, or the front page blanks every time the daemon comes back.
 *
 * So the distinguishing question, which is not "do we both want opaque ids":
 *
 * > **Does this URL already live somewhere durable?**
 *
 * A rendered page's asset URLs exist nowhere but this map — the page is gone
 * when the reading ends, and so are they. That is why the store is in memory
 * and why an id dies with its session. A feed item's image URL is already on a
 * durable row by the time anything asks for it, so **its id is a property of
 * that row** — durable for free, stable across polls for free, bounded for free
 * by whatever retains the row.
 *
 * **Making this store durable to serve that case would silently delete the
 * property two tests exist to protect**: that an id does not resolve in another
 * session, and that it stops resolving when the session closes. The change
 * would arrive looking like a small generalisation, with a correct-sounding
 * argument that one store is better than two.
 *
 * **A shared rationale is not evidence of a shared mechanism.** Two different
 * things can wear the same name and the same sentence of justification, and the
 * better the sentence the more likely they will.
 */
import { randomBytes } from "node:crypto";

/**
 * The most URLs one reading session will hand out ids for.
 *
 * A publisher front page carried 189 absolute URLs when measured on
 * 16 September, so this is generous by an order of magnitude for a reader and
 * finite, which is the whole requirement. A page that exceeds it stops getting
 * new ids rather than growing the daemon's memory without limit — the assets
 * beyond the cap do not load, which is visible, rather than the daemon
 * quietly holding a map nobody bounded.
 */
export const MAX_ITEMS = 4000;

export interface ItemStore {
  /** The id for this URL, allocating one the first time. Null past the cap. */
  idFor(url: string): string | null;
  /** The URL an id stands for, or null — including for an id we never issued. */
  urlFor(id: string): string | null;
  readonly size: number;
  readonly overflowed: boolean;
}

/**
 * Ids are random rather than sequential.
 *
 * Not because guessing one is a route to anything — resolving an id yields a
 * URL the profile's own page already referenced, and every route is behind the
 * daemon's auth — but because a sequential id tells a reader how many assets a
 * page had and lets one session's ids look meaningful in another. Opaque costs
 * nothing here and says less.
 */
function newId(): string {
  return randomBytes(9).toString("base64url");
}

export function createItemStore(): ItemStore {
  const byUrl = new Map<string, string>();
  const byId = new Map<string, string>();
  let overflowed = false;

  return {
    idFor(url: string): string | null {
      const already = byUrl.get(url);
      // The same asset referenced twice is one item. A page with fifty copies
      // of one icon should not spend fifty ids on it.
      if (already !== undefined) return already;
      if (byId.size >= MAX_ITEMS) {
        overflowed = true;
        return null;
      }
      const id = newId();
      byUrl.set(url, id);
      byId.set(id, url);
      return id;
    },
    urlFor(id: string): string | null {
      return byId.get(id) ?? null;
    },
    get size() {
      return byId.size;
    },
    get overflowed() {
      return overflowed;
    },
  };
}

/**
 * What an asset may claim to be on the way out, M27.
 *
 * **The publisher chooses this string and it goes into a response header**, so
 * it is constrained to a shape before it leaves — a value carrying CR or LF has
 * no business reaching a header writer, whatever today's framework does with
 * it.
 *
 * And the allow-list is on the **permissive** side, which is the only side a
 * list belongs on. *A response whose kind was not anticipated gets the
 * restrictive treatment, not the permissive one* — so an incomplete list costs
 * an asset rendering as a download rather than a document executing. The scrub
 * pass is default-rewrite; this is default-deny, which is the same rule facing
 * outward.
 *
 * **`text/html` needs no special case and deliberately does not get one.** It
 * is simply not in the set of things that render as an asset, so it falls to
 * `application/octet-stream` along with everything else nobody thought of. An
 * asset that is a document is not an asset.
 */
const ASSET_SHAPE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;
const RENDERS_AS_ASSET = /^(?:image|font|audio|video)\//;

export function safeContentType(claimed: string): string {
  const base = claimed.split(";")[0]!.trim().toLowerCase();
  if (!ASSET_SHAPE.test(base)) return "application/octet-stream";
  if (base === "text/css") return "text/css; charset=utf-8";
  if (RENDERS_AS_ASSET.test(base)) return base;
  return "application/octet-stream";
}

/**
 * Are these bytes text? **A property of the bytes, at byte level.**
 *
 * The first version asked whether the buffer round-tripped through UTF-8, which
 * is a narrower question wearing the same words — and the difference is exactly
 * the case that matters. A legacy stylesheet in latin-1:
 *
 * ```
 * @charset "iso-8859-1"; .caf<0xE9>{background:url(https://publisher…/bg.png)}
 *   round-trips as UTF-8: false  ->  served unchanged  ->  the URL reaches the tablet
 * ```
 *
 * One accented byte, legal and ordinary and still out there, and **the
 * containment property depended on the publisher's choice of encoding.**
 * `!isUtf8` was doing two jobs and admitting to one: it meant *not valid UTF-8*
 * and was read as *binary, therefore carries no fetchable URL.*
 *
 * So: **no NUL and no C0 control other than tab, CR and LF.** True of UTF-8,
 * latin-1 and windows-1252 alike; false of every image format, because a PNG
 * has a NUL inside its first eight bytes. No kind list, no encoding guess — the
 * same move as asking about bytes rather than about a content type, one layer
 * down.
 */
export function looksLikeText(bytes: Buffer): boolean {
  for (const byte of bytes) {
    if (byte === 0) return false;
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) return false;
  }
  return true;
}
