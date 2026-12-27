/**
 * What every answer under `/via` carries, and which assets go out at all.
 *
 * A via answer is served on the daemon's own origin, and most of what is in it
 * was written by a stranger. A script that ran there would be the daemon's own
 * page: the dashboard's saved token, and every route. So nothing under `/via`
 * may run one, whatever `rewrite.ts` missed.
 */

/**
 * For our HTML: the pages read through a profile, and our own forms. No
 * `sandbox`: an opaque origin would drop the `Lax` cookie on the pictures.
 */
export const PAGE_POLICY = "script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'";
/** For everything else: opened on its own, it is a document with no origin and no script. */
export const ASSET_POLICY = "sandbox; default-src 'none'";

/** `text/html` of `text/html; charset=utf-8`, or "" when it does not say one thing. */
export function essenceOf(contentType: unknown): string {
  const value = String(contentType ?? "");
  // Two headers arrive joined by a comma, and a browser takes the last of them.
  if (value.replace(/"[^"]*"/g, "").includes(",")) return "";
  const essence = value.split(";")[0]!.trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(essence) ? essence : "";
}

export function viaHeaders(contentType: unknown): Record<string, string> {
  const essence = essenceOf(contentType);
  const headers: Record<string, string> = { "x-content-type-options": "nosniff" };
  // Chrome's PDF viewer does not open in a sandbox.
  if (essence !== "application/pdf") {
    headers["content-security-policy"] = essence === "text/html" ? PAGE_POLICY : ASSET_POLICY;
  }
  return headers;
}

const MARKUP = new Set([
  "text/html",
  "text/xml",
  "text/xsl",
  "application/xml",
  "multipart/related",
  "multipart/x-mixed-replace",
  "message/rfc822",
  "application/x-mimearchive",
  "application/x-shockwave-flash",
]);
const KEPT = /^(image|font|audio|video)\/|^application\/(x-)?font|^application\/vnd\.ms-fontobject$|^(text\/css|text\/plain|application\/pdf)$/;
/** What can be opened on its own: a picture that is not a drawing with a script in it, sound, film, a PDF. */
const OPENS_ALONE = /^(image\/(?!svg)|audio\/|video\/)|^application\/pdf$/;
/** `Sec-Fetch-Dest` values that make an answer a page, or a page inside one. */
const AS_A_PAGE = new Set(["document", "iframe", "frame", "fencedframe", "object", "embed"]);

export type AssetAnswer =
  | { send: true; contentType: string }
  | { send: false; status: number; reason: string };

export function assetAnswer(upstreamType: string, secFetchDest: string | undefined): AssetAnswer {
  const essence = essenceOf(upstreamType);
  if (MARKUP.has(essence) || (essence.endsWith("+xml") && essence !== "image/svg+xml")) {
    return { send: false, status: 415, reason: "that is a page, not a picture or a file, so it is not sent this way" };
  }
  // Absent over plain http, where the policy on the answer is what holds.
  if (AS_A_PAGE.has((secFetchDest ?? "").toLowerCase()) && !OPENS_ALONE.test(essence)) {
    return { send: false, status: 403, reason: "that file is not opened as a page of its own" };
  }
  if (!KEPT.test(essence)) return { send: true, contentType: "application/octet-stream" };
  const charset = essence.startsWith("text/") ? /;\s*charset="?([a-z0-9._-]+)/i.exec(upstreamType)?.[1] : undefined;
  return { send: true, contentType: charset ? `${essence}; charset=${charset}` : essence };
}
