/**
 * A source read from its newest PDF (plan 6ad784c): SoBo Post's newspaper, an
 * issue a month, linked from its landing page under wp-content/uploads.
 *
 * The landing page is read as any source's is, through §4.8's path, but what is
 * taken off it is its PDF links (`pdfLinksExpression`). The newest is chosen by
 * the year and month in its upload path, else the first the page shows
 * (`newestPdf`). It is fetched by the daemon, never opened in a tab: an HTTP
 * request from the profile's own browser context, paced and counted by hand
 * as a §4.9 lookup is, since no navigation will count it (`fetchPdf`). Its text
 * is poppler's pdftotext's (`pdfText`).
 *
 * **Numbers for headlines.** A printed paper has no links, and the editor
 * answers in numbers, so each paragraph short enough to be a headline is marked
 * ⟦n⟧ and given an address of its own, the PDF at its page (`#page=3&story=…`):
 * the editor picks which marks are the paper's articles, and what follows a mark
 * is the article it heads, the dek the line is drawn from. An address printed in
 * the paper is never a link (`pdfExtracted`).
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { popplerBin } from "../bmoretgif/preview.ts";
import { acquireAll } from "../policy/pacing.ts";
import type { Registry } from "../registry/index.ts";
import type { Extracted } from "./extract.ts";
import type { FrontLink } from "./files.ts";

/** A PDF link on the landing page, in the order the page has them. */
export interface PdfLink {
  url: string;
  text: string;
}

/** The in-page expression: the page's PDF links, absolute, each once, in document order. */
export function pdfLinksExpression(): string {
  return `(() => {
  const seen = new Set();
  const pdfs = [];
  for (const a of document.querySelectorAll("a[href]")) {
    let u;
    try { u = new URL(a.getAttribute("href"), location.href); } catch { continue; }
    if (u.protocol !== "http:" && u.protocol !== "https:") continue;
    if (!/\\.pdf$/i.test(u.pathname)) continue;
    u.hash = "";
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    pdfs.push({ url: u.href, text: (a.innerText || a.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200) });
  }
  return { title: document.title || "", finalUrl: location.href, text: "", links: [], pdfs };
})()`;
}

/** The year and month an upload path carries (/2026/08/), as 202608; null when it has none. */
export function uploadMonth(url: string): number | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const dated = /\/(20\d{2})\/(0[1-9]|1[0-2])\//.exec(path);
  return dated ? Number(dated[1]) * 100 + Number(dated[2]) : null;
}

/** The newest: the latest upload month, the first among equals; with no dates, the first. */
export function newestPdf(pdfs: readonly PdfLink[]): PdfLink | null {
  let best: PdfLink | null = null;
  let bestMonth = -1;
  for (const pdf of pdfs) {
    const month = uploadMonth(pdf.url) ?? -1;
    if (best === null || month > bestMonth) {
      best = pdf;
      bestMonth = month;
    }
  }
  return best;
}

const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";

/** The issue's name: the masthead's date on its first page ("August 2026"), else the PDF's file name. */
export function issueOf(url: string, text: string): string {
  const first = text.split("\f")[0] ?? "";
  const dated = new RegExp(`\\b(?:${MONTHS})\\s+(?:\\d{1,2},\\s+)?20\\d{2}\\b`, "i").exec(first);
  if (dated) return dated[0].replace(/\s+/g, " ");
  try {
    const name = new URL(url).pathname.split("/").pop() ?? "";
    return decodeURIComponent(name) || url;
  } catch {
    return url;
  }
}

/** At most this many marks: the extractor's own cap on a page's links. */
const MAX_MARKS = 400;

/**
 * Could this paragraph be a headline? Two to eighteen words, with letters in
 * it, not ending as a clause or a sentence does (a headline has no full stop),
 * and no address or email in it.
 */
export function headlineLike(paragraph: string): boolean {
  const words = paragraph.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 18) return false;
  if ((paragraph.match(/\p{L}/gu) ?? []).length < 8) return false;
  if (/[,;:\-–.]$/.test(paragraph)) return false;
  if (/(?:https?:\/\/|www\.|\.(?:com|org|net|gov|edu)\b|@)/i.test(paragraph)) return false;
  return true;
}

const slugOf = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .split("-")
    .filter(Boolean)
    .slice(0, 8)
    .join("-") || "story";

/**
 * pdftotext's text as a capture's: each page headed "— page N —", each
 * paragraph on one line (its wrapped lines joined, a word broken at a line end
 * mended), each headline-like paragraph marked ⟦n⟧ with its address the PDF at
 * that page.
 */
export function pdfExtracted(text: string, pdfUrl: string, title: string): Extracted {
  const links: FrontLink[] = [];
  const slugs = new Set<string>();
  const out: string[] = [];
  const pages = text.split("\f");
  pages.forEach((page, index) => {
    const paragraphs = page
      .split(/\n\s*\n/)
      .map((paragraph) => paragraph.replace(/-\n(?=\p{Ll})/gu, "").replace(/\s*\n\s*/g, " ").trim())
      .filter(Boolean);
    if (paragraphs.length === 0) return;
    out.push(`— page ${index + 1} —`);
    for (const paragraph of paragraphs) {
      if (links.length >= MAX_MARKS || !headlineLike(paragraph)) {
        out.push(paragraph);
        continue;
      }
      let slug = slugOf(paragraph);
      for (let k = 2; slugs.has(slug); k++) slug = `${slugOf(paragraph)}-${k}`;
      slugs.add(slug);
      const n = links.length + 1;
      links.push({ n, url: `${pdfUrl}#page=${index + 1}&story=${slug}`, text: paragraph });
      out.push(`⟦${n}⟧ ${paragraph}`);
    }
  });
  return { title, finalUrl: pdfUrl, text: out.join("\n"), links };
}

/** A PDF's size, at most: a monthly paper is a few megabytes. */
export const MAX_PDF_BYTES = 60 * 1024 * 1024;
/** How long the levers may make the fetch wait: a daily run can wait a minute. */
const PDF_PATIENCE_MS = 60_000;
const PDF_TIMEOUT_MS = 120_000;

/**
 * The PDF's bytes, fetched in the profile's browser context — its cookies and
 * its user agent, no tab — after the profile's and the site's levers, which it
 * counts by hand. The browser is up: the landing page was just read on it.
 */
export async function fetchPdf(registry: Registry, profileId: string, url: string): Promise<Buffer> {
  const browser = registry.supervisor(profileId)?.browser;
  if (!browser?.isConnected()) throw new Error(`the ${profileId} profile's browser is not up to fetch the PDF`);
  const levers = registry.leversFor(profileId, url);
  await acquireAll(levers, PDF_PATIENCE_MS);
  // Counted here: no navigation will count it (see resolve.ts, which does the same).
  const now = Date.now();
  for (const lever of levers) lever.pacer.record(now);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const response = await context.request.get(url, { timeout: PDF_TIMEOUT_MS, maxRedirects: 5 });
  try {
    if (!response.ok()) throw new Error(`the PDF answered HTTP ${response.status()}`);
    const length = Number(response.headers()["content-length"] ?? NaN);
    if (length > MAX_PDF_BYTES) throw new Error(`the PDF is ${length} bytes, over ${MAX_PDF_BYTES}`);
    const body = await response.body();
    if (body.length > MAX_PDF_BYTES) throw new Error(`the PDF is ${body.length} bytes, over ${MAX_PDF_BYTES}`);
    if (body.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("what the PDF link answered is not a PDF");
    return body;
  } finally {
    await response.dispose().catch(() => undefined);
  }
}

const execFileAsync = promisify(execFile);

/** The PDF's text, pages separated by form feeds, from poppler's pdftotext; written and read in a temporary directory. */
export async function pdfText(bytes: Buffer, deps: { pdftotext?: string } = {}): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "front-page-pdf-"));
  try {
    const pdf = join(dir, "issue.pdf");
    const txt = join(dir, "issue.txt");
    writeFileSync(pdf, bytes, { mode: 0o600 });
    await execFileAsync(deps.pdftotext ?? popplerBin("pdftotext"), ["-enc", "UTF-8", pdf, txt], { timeout: 2 * 60_000, maxBuffer: 1024 * 1024 });
    return readFileSync(txt, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
