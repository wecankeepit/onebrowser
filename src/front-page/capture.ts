/**
 * One front-page source, read, M30: the landing page on its own profile,
 * scrolled to the bottom, its text and story links taken, written to the day's
 * capture file.
 *
 * The page is read through `readAsOperator`, which is §4.8's own path — the
 * challenge gate, waking, the breaker, the pacing levers, a background tab, the
 * scroll, §9's classification and the sign-in checks — so a wall found here is
 * recorded and gates exactly as one found by a fetch would.
 *
 * **Memory.** Sequential reading still left seven Chromes up for hours on a
 * 16 GB machine. So a profile this found asleep is put back to sleep after its
 * turn, through the same path the sleep route takes — not busy, a fresh look
 * at the cookie jar, `maySleep` — and one that was already awake is left as it
 * was. The run's record says which (`woke`).
 */
import type { Registry } from "../registry/index.ts";
import type { FrontPageConfig, FrontPageSource } from "../config/schema.ts";
import { readAsOperator } from "../consumers/googlong/fetch-page.ts";
import type { Envelope } from "../consumers/googlong/envelope.ts";
import { maySleep } from "../chrome/sleep.ts";
import { registrableOf } from "../policy/resolve.ts";
import { extractExpression, finishCapture, mergeExtracted, type Extracted } from "./extract.ts";
import { youtubeEnough, youtubeExtractExpression } from "./youtube.ts";
import { fetchPdf, issueOf, newestPdf, pdfExtracted, pdfLinksExpression, pdfText, type PdfLink } from "./pdf.ts";
import { PacedError } from "../policy/pacing.ts";
import type { Capture, FrontPageFiles } from "./files.ts";

/** The scroll's budget: a landing page is long, and this runs once a day. */
export const CAPTURE_BUDGET_MS = 90_000;

export type CaptureState = "ok" | "walled" | "failed" | "skipped";

export interface CaptureOutcome {
  state: CaptureState;
  reason: string | null;
  capture: Capture | null;
  /** The run found the profile asleep and woke it. */
  woke: boolean;
}

export interface CaptureDeps {
  registry: Registry;
  files: FrontPageFiles;
  /** Injected in tests; §4.8's own path otherwise. */
  read?: typeof readAsOperator;
  /** A `read: latest-pdf` source's fetch and text (plan 6ad784c); pdf.ts's otherwise. */
  fetchPdf?: typeof fetchPdf;
  pdfText?: (bytes: Buffer) => Promise<string>;
  now?: () => Date;
}

function awakeNow(registry: Registry, profileId: string): boolean {
  const supervisor = registry.supervisor(profileId);
  return Boolean(supervisor && supervisor.state === "running" && supervisor.browser?.isConnected());
}

function isExtracted(value: unknown): value is Extracted {
  const v = value as Extracted | null;
  return Boolean(v && typeof v.text === "string" && Array.isArray(v.links) && typeof v.finalUrl === "string");
}

/**
 * The publication's own domains, for telling its stories from links elsewhere:
 * those the profile or one of its sites claims that cover the landing page
 * (M32: New Scientist is one site among several on the google profile), or,
 * where nothing claimed covers it — anon claims nothing — the page's own site.
 */
export function ownDomains(profile: { domains?: readonly string[]; sites?: readonly { domains: readonly string[] }[] }, url: string): string[] {
  const host = new URL(url).hostname.toLowerCase();
  const covers = (domain: string) => host === domain.toLowerCase() || host.endsWith(`.${domain.toLowerCase()}`);
  const claimed = [profile.domains ?? [], ...(profile.sites ?? []).map((site) => site.domains)];
  const owning = claimed.find((domains) => domains.some(covers));
  return owning ? [...owning] : [registrableOf(url) ?? host];
}

/** A failed envelope as the page's "not read today: <reason>". */
export function outcomeOf(envelope: Envelope): { state: CaptureState; reason: string } {
  const error = (envelope as { error?: { code?: string; message?: string } }).error;
  const code = error?.code ?? "upstream";
  const message = error?.message ?? "no answer";
  if (code === "challenge" || code === "auth_required") return { state: "walled", reason: message };
  if (code === "rate_limited") return { state: "skipped", reason: `paced: ${message}` };
  return { state: "failed", reason: message };
}

export async function captureSource(
  deps: CaptureDeps,
  block: FrontPageConfig,
  source: FrontPageSource,
  day: string,
  /** Card RS1: the listing is read as a standby's visit on an identity another node holds (the hold's refusal let past, every navigation counted for the holder). */
  options: { standby?: boolean } = {},
): Promise<CaptureOutcome> {
  const { registry, files } = deps;
  const read = deps.read ?? readAsOperator;
  const standby = options.standby ? { standby: true as const } : {};
  const now = deps.now ?? (() => new Date());
  const profile = registry.profile(source.profile);
  if (!profile?.enabled) {
    return { state: "skipped", reason: `the ${source.profile} profile is disabled`, capture: null, woke: false };
  }

  const wasAwake = awakeNow(registry, source.profile);
  const domains = ownDomains(profile, source.url);
  let woke = false;
  try {
    if (source.read === "latest-pdf") {
      const outcome = await capturePdf(deps, block, source, day, read);
      woke = !wasAwake && awakeNow(registry, source.profile);
      return { ...outcome, woke };
    }
    const pages: Parameters<typeof mergeExtracted>[0] = [];
    let steps = 0;
    let settled = true;
    for (const url of [source.url, ...(source.also ?? [])]) {
      const envelope = await read(
        registry,
        source.profile,
        url,
        "scroll",
        source.google_surface === "youtube"
          ? // The home feed: its grid only, to 60 items or two scrolls that add nothing.
            { extract: youtubeExtractExpression(), scrollUntil: youtubeEnough(), googleSurface: "youtube", budgetMs: CAPTURE_BUDGET_MS, readWell: hasStories, ...standby }
          : { extract: extractExpression({ domains, landing: url, outbound: source.links === "outbound" }), budgetMs: CAPTURE_BUDGET_MS, readWell: hasStories, ...standby },
      );
      woke = woke || (!wasAwake && awakeNow(registry, source.profile));

      const first = pages.length === 0;
      if (!("ok" in envelope) || !envelope.ok) {
        const { state, reason } = outcomeOf(envelope);
        // The landing page decides the day; a later page that fails is a line in the text.
        if (first) return { state, reason, capture: null, woke };
        pages.push({ url, failed: reason });
        continue;
      }
      const success = envelope as unknown as {
        finalUrl: string;
        title: string | null;
        warnings: string[];
        extracted?: unknown;
        scroll?: { steps: number; settled: boolean };
      };
      if (!isExtracted(success.extracted)) {
        if (first) return { state: "failed", reason: "the page was read but its text could not be taken", capture: null, woke };
        pages.push({ url, failed: "its text could not be taken" });
        continue;
      }
      pages.push({ url, extracted: success.extracted });
      // §4.8's own count; the warning is the fallback for a read that did not report one.
      const stopped = /scrolling stopped after (\d+) steps/.exec(success.warnings.join(" "));
      const scroll = success.scroll ?? { steps: stopped ? Number(stopped[1]) : 0, settled: !stopped };
      steps += scroll.steps;
      settled &&= scroll.settled;
    }
    const merged = mergeExtracted(pages);
    const scroll = { steps, settled };

    const finished = finishCapture(merged, block.redact, block.max_input_bytes);
    const capture: Capture = {
      source: source.id,
      url: source.url,
      finalUrl: merged.finalUrl,
      title: merged.title,
      capturedAt: now().toISOString(),
      text: finished.text,
      links: finished.links,
      bytes: finished.bytes,
      truncated: finished.truncated,
      scroll,
    };
    files.writeCapture(day, capture);
    if (capture.links.length === 0) {
      return { state: "failed", reason: "no story links were found on the page", capture, woke };
    }
    return { state: "ok", reason: null, capture, woke };
  } catch (error) {
    woke = woke || (!wasAwake && awakeNow(registry, source.profile));
    return { state: "failed", reason: (error as Error).message, capture: null, woke };
  } finally {
    if (woke) await sleepBack(registry, source.profile);
  }
}

/** Card WL2: the page gave story links, as a source's read must to end `ok`. */
const hasStories = (extracted: unknown): boolean => isExtracted(extracted) && extracted.links.length > 0;
/** Card WL2: the same for a page read for its PDFs. */
const hasPdfs = (extracted: unknown): boolean => {
  const pdfs = (extracted as { pdfs?: unknown } | null)?.pdfs;
  return Array.isArray(pdfs) && pdfs.some((pdf) => typeof (pdf as PdfLink | null)?.url === "string");
};

/**
 * A `read: latest-pdf` source (plan 6ad784c): the landing page read for its PDF
 * links, the newest fetched and its text numbered by headline (pdf.ts). The
 * landing page's failure is the day's, as any source's is; a page with no PDF
 * link, a fetch that fails, or a PDF with no text to read is a failure saying so.
 */
async function capturePdf(
  deps: CaptureDeps,
  block: FrontPageConfig,
  source: FrontPageSource,
  day: string,
  read: typeof readAsOperator,
): Promise<Omit<CaptureOutcome, "woke">> {
  const { registry, files } = deps;
  const now = deps.now ?? (() => new Date());
  const envelope = await read(registry, source.profile, source.url, "scroll", { extract: pdfLinksExpression(), budgetMs: CAPTURE_BUDGET_MS, readWell: hasPdfs });
  if (!("ok" in envelope) || !envelope.ok) return { ...outcomeOf(envelope), capture: null };
  const listed = (envelope as unknown as { extracted?: { title?: unknown; pdfs?: unknown } }).extracted;
  const pdfs = Array.isArray(listed?.pdfs) ? (listed.pdfs as PdfLink[]).filter((pdf) => typeof pdf?.url === "string") : [];
  const newest = newestPdf(pdfs);
  if (!newest) return { state: "failed", reason: "the page links no PDF", capture: null };
  let text: string;
  try {
    const bytes = await (deps.fetchPdf ?? fetchPdf)(registry, source.profile, newest.url);
    text = await (deps.pdfText ?? pdfText)(bytes);
  } catch (error) {
    if (error instanceof PacedError) return { state: "skipped", reason: `paced: ${error.message}`, capture: null };
    return { state: "failed", reason: `the PDF could not be read: ${(error as Error).message}`, capture: null };
  }
  const title = typeof listed?.title === "string" ? listed.title : "";
  const extracted = pdfExtracted(text, newest.url, title);
  const finished = finishCapture(extracted, block.redact, block.max_input_bytes);
  const capture: Capture = {
    source: source.id,
    url: source.url,
    finalUrl: newest.url,
    title,
    capturedAt: now().toISOString(),
    text: finished.text,
    links: finished.links,
    bytes: finished.bytes,
    truncated: finished.truncated,
    scroll: { steps: 0, settled: true },
    pdf: { url: newest.url, issue: issueOf(newest.url, text), pages: text.split("\f").filter((page) => page.trim()).length },
  };
  files.writeCapture(day, capture);
  if (capture.links.length === 0) return { state: "failed", reason: "the PDF had no headline to read", capture };
  return { state: "ok", reason: null, capture };
}

/**
 * Back to sleep, if it may: the sleep route's own three questions. A profile
 * that may not sleep stays up and the idle timer has it, as it would have.
 */
export async function sleepBack(registry: Registry, profileId: string): Promise<boolean> {
  if (registry.busyForSleep(profileId)) return false;
  const profile = registry.profile(profileId);
  if (!profile) return false;
  const shape = await registry.readCookieShape(profileId).catch(() => null);
  if (!maySleep(profile, shape).may_sleep) return false;
  await registry.sleepProfile(profileId, "the front page woke it to read its landing page");
  return true;
}
