import type { FastifyRequest } from "fastify";
import type { ResolvedConfig } from "../config/load.ts";
import { tokenMatches } from "../api/auth.ts";
import { identify } from "../api/identity.ts";
import { whoisAddress } from "../api/whoami.ts";
import { parseSecretRef, type SecretResolver } from "../secrets/index.ts";
import { registrableOf } from "../policy/resolve.ts";
import type { ViaOutcome } from "./fetch.ts";

export interface BitsinGateContext {
  /** The current config, read per request so a reload takes effect. */
  config: () => Pick<ResolvedConfig, "bitsin"> & { daemon?: Pick<ResolvedConfig["daemon"], "public_origin"> };
  token: string;
  secrets: Pick<SecretResolver, "presence" | "resolve">;
  whois?: typeof whoisAddress;
}

export type BitsinAccess =
  | { allowed: true; readerEmail: string; how: "token" | "tailnet" }
  | { allowed: false; why: "off" | "not_reader" };

/**
 * Is the mode on: a `bitsin:` block whose url holds a value? Read through the
 * secrets module, by name only for an `env:` reference, so this never holds
 * the url either.
 */
export async function bitsinConfigured(context: Pick<BitsinGateContext, "config" | "secrets">): Promise<boolean> {
  const block = context.config().bitsin;
  if (!block) return false;
  let parsed;
  try {
    parsed = parseSecretRef(block.url);
  } catch {
    return false;
  }
  if (parsed.kind === "value") return parsed.value.trim() !== "";
  if (parsed.kind === "env") return (await context.secrets.presence([parsed.name]))[parsed.name] === true;
  try {
    return (await context.secrets.resolve(block.url)).trim() !== "";
  } catch {
    return false;
  }
}

/** Who this request is, for bitsin: the token holder, a listed tailnet reader, or nobody it is offered to. */
export async function bitsinAccess(
  request: Pick<FastifyRequest, "headers" | "ip"> & { method?: string },
  context: BitsinGateContext,
): Promise<BitsinAccess> {
  if (!(await bitsinConfigured(context))) return { allowed: false, why: "off" };
  const readers = context.config().bitsin?.readers ?? [];
  if (readers.length === 0) return { allowed: false, why: "not_reader" };

  const header = request.headers.authorization;
  const bearer = typeof header === "string" ? header.replace(/^Bearer\s+/i, "").trim() : "";
  if (bearer && tokenMatches(context.token, bearer)) return { allowed: true, readerEmail: readers[0]!, how: "token" };

  const identity = await identify(request, context.whois ?? whoisAddress, context.config().daemon?.public_origin);
  const login = identity?.user.trim().toLowerCase();
  if (login && readers.includes(login)) return { allowed: true, readerEmail: login, how: "tailnet" };
  return { allowed: false, why: "not_reader" };
}

/** One gate per app, so a route that only has its request can ask. */
const gates = new WeakMap<object, BitsinGateContext>();

/** Called once by `buildApp`. */
export function registerBitsinGate(app: object, context: BitsinGateContext): void {
  gates.set(app, context);
}

/** The context `buildApp` registered for the app serving this request, if any. */
export function bitsinGateFor(request: Pick<FastifyRequest, "server">): BitsinGateContext | null {
  return gates.get(request.server) ?? null;
}

/**
 * Should this request be offered the bitsin mode? The front page's
 * `openModes.bitsin`: true when bitsin is configured and the request is the
 * token holder or a tailnet login in `bitsin.readers`. False for an app that
 * registered no gate, which is every app but the daemon's.
 */
export async function bitsinOpenFor(request: FastifyRequest): Promise<boolean> {
  const context = bitsinGateFor(request);
  if (!context) return false;
  return (await bitsinAccess(request, context)).allowed;
}

/* ---------- the request bitsin is sent ---------- */

/**
 * bitsin's ceiling for what is sent: the PDF and, since M39, the images beside
 * it, together (its body limit is 32 MB, base64 adds a third).
 */
export const BITSIN_PDF_BUDGET = 20 * 1024 * 1024;
/** How long the POST may take before it is called unreachable. No retry follows. */
export const BITSIN_TIMEOUT_MS = 60_000;

/**
 * The publisher's address as bitsin dedupes it: no fragment, no utm_*,
 * fbclid or gclid. bitsin normalises the rest (scheme, case, trailing slash)
 * on its side; this strips what would make one article look like two.
 */
export function stripSourceUrl(url: string): string {
  const parsed = new URL(url);
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^utm_/i.test(key) || /^(fbclid|gclid)$/i.test(key)) parsed.searchParams.delete(key);
  }
  return parsed.toString();
}

/** `<host>-<title>.pdf`, kept by bitsin as the Storage name: no path or shell characters, one line, bounded. */
export function bitsinFilename(url: string, title: string): string {
  const host = new URL(url).hostname.replace(/^www\./, "");
  const safe = title
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|#%{}^~[\]`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ /g, "-")
    .replace(/-{2,}/g, "-")
    .slice(0, 120)
    .replace(/[-.]+$/, "");
  return `${host}-${safe || "article"}.pdf`;
}

/**
 * YYYY-MM-DD, only when the page states a date. The date as the page wrote it
 * when it begins with one, so a late-evening story in New York is not moved to
 * the next day by a conversion to UTC.
 */
export function publishedDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const written = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (written) return written[1]!;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/** The front-page source's label for a page on its site, else the host. */
export function publicationFor(
  url: string,
  sources: readonly { label: string; url: string }[],
  registrable: (url: string) => string | null,
): string {
  const site = registrable(url);
  const source = site ? sources.find((candidate) => registrable(candidate.url) === site) : undefined;
  return source?.label ?? new URL(url).hostname.replace(/^www\./, "");
}

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface PrintArticle {
  title: string;
  byline: string | null;
  content: string;
}

/**
 * The document printed for bitsin: one top line ("publication · source URL ·
 * published date"), the headline, the byline, the article. Letter, and no
 * per-page header or footer, because bitsin reads the text layer and a URL on
 * every page would be read as text on every page. `<base>` resolves the
 * article's own relative images. The article's HTML is the page's, so the
 * caller sanitises the whole document before it is loaded anywhere.
 */
export function bitsinPrintDocument(
  article: PrintArticle,
  meta: { publication: string; sourceUrl: string; publishedDay: string | null },
): string {
  const top = [meta.publication, meta.sourceUrl, meta.publishedDay].filter((part): part is string => !!part).map(escape).join(" · ");
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<base href="${escape(meta.sourceUrl)}">` +
    `<title>${escape(article.title)}</title>` +
    `<style>` +
    `@page{size:Letter;margin:0.6in 0.7in}` +
    `body{margin:0;color:#111;font:12pt/1.5 Georgia,"Times New Roman",serif}` +
    `.onebrowser-top{font:9pt/1.4 -apple-system,Helvetica,Arial,sans-serif;color:#444;margin:0 0 14pt;overflow-wrap:anywhere}` +
    `h1{font-size:22pt;line-height:1.2;margin:0 0 8pt}` +
    `.onebrowser-byline{font:10pt/1.4 -apple-system,Helvetica,Arial,sans-serif;color:#444;margin:0 0 16pt}` +
    `img,video,picture,svg{max-width:100%;height:auto}` +
    `figure{margin:12pt 0;break-inside:avoid}img{break-inside:avoid}` +
    `figcaption{font-size:9pt;color:#555}` +
    `a{color:inherit;text-decoration:none}` +
    `pre,code{white-space:pre-wrap;font-size:.9em}` +
    `</style></head><body>` +
    `<p class="onebrowser-top">${top}</p>` +
    `<h1>${escape(article.title)}</h1>` +
    (article.byline ? `<p class="onebrowser-byline">${escape(article.byline)}</p>` : "") +
    `<article>${article.content}</article>` +
    `</body></html>`
  );
}

/**
 * Made safe to load in a page: no script, frame, object, form control or
 * handler, no javascript: address, no refresh; lazy images given their real
 * address. A string so it can be evaluated in a page with DOMParser, which
 * neither runs nor loads anything.
 */
export function sanitiseExpression(html: string): string {
  return `(() => {
    const doc = new DOMParser().parseFromString(${JSON.stringify(html)}, "text/html");
    for (const el of doc.querySelectorAll("script,noscript,iframe,frame,frameset,object,embed,applet,form,input,button,select,textarea,template,link:not([rel=stylesheet]),meta[http-equiv]")) el.remove();
    for (const el of doc.querySelectorAll("*")) {
      for (const name of el.getAttributeNames()) {
        const value = el.getAttribute(name) || "";
        const runs = /(^|;)javascript:/i.test(value.replace(/[\\u0000-\\u0020]/g, ""));
        const address = /^(xlink:)?(href|src|data|poster|background|cite|values|to|from|by)$/i.test(name);
        if (/^on/i.test(name) || /^(srcdoc|formaction)$/i.test(name) || (address && runs)) el.removeAttribute(name);
      }
    }
    for (const img of doc.querySelectorAll("img,source")) {
      const lazy = img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || img.getAttribute("data-original");
      if (lazy && (!img.getAttribute("src") || /^data:/.test(img.getAttribute("src")))) img.setAttribute("src", lazy);
      const lazySet = img.getAttribute("data-srcset");
      if (lazySet && !img.getAttribute("srcset")) img.setAttribute("srcset", lazySet);
      img.removeAttribute("loading");
    }
    return "<!doctype html>\\n" + doc.documentElement.outerHTML;
  })()`;
}

/* ---------- the article's images, M39 ---------- */

/**
 * One image as bitsin's contract v2 takes it (15 October 2026): readerHtml
 * refers to it as `<img src="cid:<cid>">`, and bitsin stores it beside the
 * article. The bytes are the ones the print page loaded through the profile.
 */
export interface BitsinImage {
  cid: string;
  contentType: string;
  base64: string;
  alt: string;
  caption: string | null;
  width: number;
  height: number;
}

/** An image as the print page found it, in document order. */
export interface FoundImage {
  /** Its place among the document's images, which the rewrite matches on. */
  index: number;
  /** The address it loaded from, absolute: currentSrc, else src. */
  src: string;
  alt: string;
  /** The text of its nearest figure's figcaption, if it is in one. */
  caption: string | null;
  width: number;
  height: number;
}

/**
 * The print page's images, read without changing anything: absolute address,
 * alt, the nearest figcaption, natural size.
 */
export const COLLECT_IMAGES_EXPRESSION = `[...document.images].map((img, index) => {
  const figure = img.closest("figure");
  const caption = figure ? figure.querySelector("figcaption") : null;
  const words = caption ? (caption.textContent || "").replace(/\\s+/g, " ").trim() : "";
  return { index, src: img.currentSrc || img.src || "", alt: (img.getAttribute("alt") || "").trim(), caption: words || null, width: img.naturalWidth || 0, height: img.naturalHeight || 0 };
})`;

/**
 * A cid for each image worth sending, in document order: one per address, so
 * an image the page shows twice is sent once and referred to twice. Only
 * http(s) and data: addresses; anything else is left out.
 */
export function assignCids(found: readonly FoundImage[]): { byIndex: Map<number, string>; first: Map<string, FoundImage> } {
  const byIndex = new Map<number, string>();
  const cidOf = new Map<string, string>();
  const first = new Map<string, FoundImage>();
  for (const image of found) {
    if (!/^(https?:|data:image\/)/i.test(image.src)) continue;
    let cid = cidOf.get(image.src);
    if (!cid) {
      cid = `img${cidOf.size + 1}`;
      cidOf.set(image.src, cid);
      first.set(cid, image);
    }
    byIndex.set(image.index, cid);
  }
  return { byIndex, first };
}

/**
 * Within the room left beside the PDF: drop the largest images, one at a time,
 * until the rest fit. Returns those kept, in their order, and the cids dropped.
 */
export function fitImages<T extends { cid: string; base64: string }>(images: readonly T[], room: number): { kept: T[]; dropped: string[] } {
  const size = (image: T) => Math.floor((image.base64.length * 3) / 4);
  const kept = [...images];
  const dropped: string[] = [];
  let total = kept.reduce((sum, image) => sum + size(image), 0);
  while (total > room && kept.length > 0) {
    let largest = 0;
    for (let i = 1; i < kept.length; i++) if (size(kept[i]!) > size(kept[largest]!)) largest = i;
    const [gone] = kept.splice(largest, 1);
    total -= size(gone!);
    dropped.push(gone!.cid);
  }
  return { kept, dropped };
}

/**
 * readerHtml with its images referred to by cid: each image sent gets
 * `src="cid:<id>"` and loses srcset and sizes (a picture's sources go too);
 * an image not sent is removed. Matched by place among the document's images,
 * on the same string the print page holds. Parsed with DOMParser, which runs
 * and loads nothing.
 */
export function rewriteImagesExpression(html: string, cids: ReadonlyMap<number, string>): string {
  return `(() => {
    const cids = new Map(${JSON.stringify([...cids])});
    const doc = new DOMParser().parseFromString(${JSON.stringify(html)}, "text/html");
    [...doc.images].forEach((img, index) => {
      const cid = cids.get(index);
      const picture = img.closest("picture");
      if (picture) for (const source of picture.querySelectorAll("source")) source.remove();
      if (!cid) {
        img.remove();
        return;
      }
      img.setAttribute("src", "cid:" + cid);
      for (const name of ["srcset", "sizes", "data-src", "data-srcset", "data-lazy-src", "data-original", "loading"]) img.removeAttribute(name);
    });
    return "<!doctype html>\\n" + doc.documentElement.outerHTML;
  })()`;
}

export interface BitsinRequest {
  pdfBase64: string;
  filename: string;
  sourceUrl: string;
  title: string;
  byline: string | null;
  publication: string;
  publishedAt?: string;
  readerHtml: string;
  /** M39: the images readerHtml refers to by cid. */
  images: BitsinImage[];
}

/**
 * The JSON body, as the contract names it; publishedAt only when the page
 * stated a date. No `readerEmail`, by the manager's ruling of 12 October 2026:
 * no login leaves the machine. The contract treats an absent one as the
 * owner's, the secret already proves onebrowser, and the gate admits only the
 * owner, so the field stays dormant until the owner says otherwise.
 */
export function bitsinBody(input: {
  pdf: Buffer;
  pageUrl: string;
  title: string;
  byline: string | null;
  publication: string;
  publishedAt: string | null;
  readerHtml: string;
  images: readonly BitsinImage[];
}): BitsinRequest {
  const sourceUrl = stripSourceUrl(input.pageUrl);
  return {
    pdfBase64: input.pdf.toString("base64"),
    filename: bitsinFilename(sourceUrl, input.title),
    sourceUrl,
    title: input.title,
    byline: input.byline,
    publication: input.publication,
    ...(input.publishedAt ? { publishedAt: input.publishedAt } : {}),
    readerHtml: input.readerHtml,
    images: [...input.images],
  };
}

export type BitsinAnswer =
  | { ok: true; status: number; url: string; articleId: string | null }
  | { ok: false; status: number | "unreachable" | "timeout"; error: string | null };

/**
 * POST the request, once. 202 (new) and 200 (bitsin already had it) both go
 * on to the article; anything else, or no answer within the timeout, is told
 * to the owner and not retried.
 */
export async function sendToBitsin(
  body: BitsinRequest,
  context: Pick<BitsinGateContext, "config" | "secrets">,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = BITSIN_TIMEOUT_MS,
): Promise<BitsinAnswer> {
  const block = context.config().bitsin;
  if (!block) return { ok: false, status: "unreachable", error: "the reading service is not configured" };
  let url: string;
  let secret: string;
  try {
    url = await context.secrets.resolve(block.url);
    secret = await context.secrets.resolve(block.secret);
  } catch (error) {
    // The SecretError names the .env key, never a value.
    return { ok: false, status: "unreachable", error: (error as Error).message };
  }
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as Error).name;
    return name === "TimeoutError" || name === "AbortError"
      ? { ok: false, status: "timeout", error: `no answer in ${Math.round(timeoutMs / 1000)} s` }
      : { ok: false, status: "unreachable", error: (error as Error).message };
  }
  const text = await response.text().catch(() => "");
  let parsed: { url?: unknown; articleId?: unknown; error?: unknown; message?: unknown } = {};
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    // Not JSON: an HTML error page from a proxy, say. Its status is the news.
  }
  if ((response.status === 202 || response.status === 200) && typeof parsed.url === "string" && /^https?:\/\//i.test(parsed.url)) {
    return {
      ok: true,
      status: response.status,
      url: parsed.url,
      articleId: typeof parsed.articleId === "string" ? parsed.articleId : null,
    };
  }
  const error =
    typeof parsed.error === "string"
      ? parsed.error
      : typeof parsed.message === "string"
        ? parsed.message
        : response.ok
          ? "the answer carried no article address"
          : null;
  return { ok: false, status: response.status, error };
}

/* ---------- what the device is shown ---------- */

function bitsinPage(title: string, body: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>${escape(title)}</title>` +
    `<style>body{font:16px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:24px;max-width:34rem}` +
    `h1{font-size:1.2rem}a{color:#1a73e8}</style></head><body>${body}</body></html>`
  );
}

/** Links back to this story through via: the reader view, or the full page. */
export function viaLinks(viaPrefix: string, pageUrl: string): { reader: string; mirror: string } {
  const mirror = `${viaPrefix}?url=${encodeURIComponent(pageUrl)}`;
  return { reader: `${mirror}&view=reader`, mirror };
}

/** bitsin said no, or did not answer: say which, and offer the reader view. */
export function bitsinErrorPage(answer: Extract<BitsinAnswer, { ok: false }>, readerHref: string): string {
  const what =
    answer.status === "unreachable" || answer.status === "timeout"
      ? `reading service unreachable: ${answer.status === "timeout" ? "no answer in time" : "could not connect"}`
      : `reading service refused: ${answer.status}`;
  return bitsinPage(
    "onebrowser · reading service",
    `<h1>${escape(what)}</h1>` +
      (answer.error ? `<p>${escape(answer.error)}</p>` : "") +
      `<p>Nothing was retried.</p>` +
      `<p><a href="${escape(readerHref)}">Read it in reader view instead</a></p>`,
  );
}

/** Readability found too little: nothing is sent, and the full page is one tap away. */
export function bitsinThinPage(mirrorHref: string, readerHref: string): string {
  return bitsinPage(
    "onebrowser · reading service",
    `<h1>The reading service needs a readable article</h1>` +
      `<p>The reader view found too little on this page to make one, so nothing was sent to the reading service.</p>` +
      `<p><a href="${escape(mirrorHref)}">Open the full page</a></p>` +
      `<p style="opacity:.7"><a href="${escape(readerHref)}">Try the reader view</a></p>`,
  );
}

/** The mode is off: no `bitsin:` block, or its url is empty. */
export function bitsinOffPage(readerHref: string): string {
  return bitsinPage(
    "onebrowser · reading service",
    `<h1>No reading service is set up on this onebrowser</h1>` +
      `<p>The daemon has no address for it (<code>bitsin:</code> in the settings), so it cannot send this article there.</p>` +
      `<p><a href="${escape(readerHref)}">Read it in reader view instead</a></p>`,
  );
}

/** The line on a reader view served instead, to somebody bitsin is not offered to. */
export const NOT_A_BITSIN_READER = "The reading service is offered to its readers only, so this is the reader view";

/* ---------- the whole round trip, after the print ---------- */

export type PrintedPage = Extract<ViaOutcome, { kind: "print" }>;

/**
 * Send what was printed, write the one `via.bitsin` line, and say where the
 * device goes: 303 to the article bitsin made or already had, or a page saying
 * bitsin refused or did not answer, with the reader view one tap away.
 */
export async function deliverToBitsin(input: {
  printed: PrintedPage;
  viaPrefix: string;
  sources: readonly { label: string; url: string }[];
  gate: Pick<BitsinGateContext, "config" | "secrets"> | null;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  startedAt: number;
  fetchImpl?: typeof fetch;
}): Promise<{ status: 303; location: string } | { status: 502; html: string }> {
  const { printed } = input;
  const body = bitsinBody({
    pdf: printed.pdf,
    pageUrl: printed.url,
    title: printed.title,
    byline: printed.byline,
    publication: publicationFor(printed.url, input.sources, registrableOf),
    publishedAt: publishedDay(printed.publishedTime),
    readerHtml: printed.readerHtml,
    images: printed.imageParts,
  });
  const imageBytes = printed.imageParts.reduce((sum, image) => sum + Math.floor((image.base64.length * 3) / 4), 0);
  const answer: BitsinAnswer = input.gate
    ? await sendToBitsin(body, input.gate, input.fetchImpl)
    : { ok: false, status: "unreachable", error: "the reading service is not configured" };
  /** One line per request: host, answer, PDF size, the images sent and their bytes, time taken, article. No title, no reader. */
  input.record({
    level: answer.ok ? "info" : "warn",
    type: "via.bitsin",
    msg:
      `${new URL(printed.url).hostname}: ${answer.status}, ${printed.pdf.length} bytes, ` +
      `${printed.imageParts.length} image(s) ${imageBytes} bytes, ` +
      `${Date.now() - input.startedAt} ms, article ${answer.ok ? (answer.articleId ?? "unnamed") : "none"}` +
      (printed.imagesDropped > 0 ? `; ${printed.imagesDropped} of ${printed.images} image(s) dropped for size` : ""),
  });
  if (answer.ok) return { status: 303, location: answer.url };
  return { status: 502, html: bitsinErrorPage(answer, viaLinks(input.viaPrefix, printed.url).reader) };
}
