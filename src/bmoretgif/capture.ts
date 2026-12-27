/**
 * One bmoreTGIF source, read for a weekend, M40 piece 1.
 *
 * Pages go through `readAsOperator` (§4.8's own path: the challenge gate,
 * waking, pacing, a background tab, the scroll, the sign-in checks), as the
 * front page's do, with bmoreTGIF's own extraction. A profile this found
 * asleep is put back to sleep after its turn (`sleepBack`, the front page's).
 *
 * **The calendar locator.** Events pages move — a venue renames its calendar,
 * a weekly article gets a new address each week — so a source's `url` is a
 * seed, not a promise:
 *
 * - `page`: the seed, then the page remembered as the last that held dated
 *   listings (the manager's ruling on run 45: a remembered news front page
 *   read first displaced Baltimore Brew's culture section). If neither does, the site's home page is read, its links
 *   numbered, and the model asked for the one that leads to the current events
 *   listing; at most two such hops. No lease and no clicks: every hop is a
 *   link the page itself shows, read as a page.
 * - `article-list`: the section page (the seed, then the remembered one), and the
 *   model asked which of its links is this weekend's article; the article is
 *   read. Failing that, the home page and at most two hops, as above.
 *
 * What worked is remembered (`SourceNav`, worker one's bmoretgif_source_nav
 * table): the page for `page`, the section for `article-list`, with the
 * signature it had. A capture that found no dated listings is still written —
 * the best page reached, `dated: false` — so the failure can be read.
 *
 * `gcal` reads the public ICS. `newsletter` reads the newest mail from the
 * source's allowed sender through gog (worker one's google.ts, plan bfe846c),
 * at most fourteen days old, its HTML read as the page (newsletter.ts); not
 * configured is "skipped", with why.
 */
import type { Registry } from "../registry/index.ts";
import { readAsOperator } from "../consumers/googlong/fetch-page.ts";
import { outcomeOf, sleepBack, type CaptureState } from "../front-page/capture.ts";
import { callGemini } from "../front-page/model.ts";
import { datedListingsShownExpression, finishTgif, hasDatedListings, isTgifExtracted, signatureOf, tgifExtractExpression, type Signature, type TgifExtracted } from "./extract.ts";
import { calendarEventsIn, fetchCalendar, fetchIcs } from "./ics.ts";
import { fetchJsonEvents, jsonEventsIn } from "./json-feed.ts";
import { USER_AGENT } from "../feeds/poll.ts";
import { firstNamed, parseXml, textOf, type XmlNode } from "../feeds/xml.ts";
import { calendarIdOf, type BmoretgifSource } from "./sources.ts";
import type { BmoretgifFiles, PageCapture, SourceCapture } from "./files.ts";
import type { Weekend } from "./weekend.ts";
import { isTracker, newsletterExtracted, resolveTrackers } from "./newsletter.ts";
import type { Newsletter } from "./google.ts";

/** A newsletter older than this is not this weekend's. */
export const NEWSLETTER_DAYS = 14;

/** A listing page is long, and this runs once a week. */
export const TGIF_CAPTURE_BUDGET_MS = 90_000;
/** How much of a losing seed's text its capture keeps beside `tries`: about 2 KB. */
export const SEED_TEXT_CHARS = 2_048;
/** A page's text as kept and sent to the model. */
export const TGIF_MAX_BYTES = 120_000;
/** From the home page, at most this many links followed. */
export const MAX_HOPS = 2;

/* ---------- what the locator remembers ---------- */

export interface NavMemory {
  url: string;
  signature: Signature;
  lastOk: string;
}

/** worker one's bmoretgif_source_nav, by its interface. */
export interface SourceNav {
  get(source: string): NavMemory | null;
  set(source: string, memory: NavMemory): void;
}

/** In memory: until the table lands, and in tests. */
export class MemoryNav implements SourceNav {
  readonly #rows = new Map<string, NavMemory>();
  get(source: string): NavMemory | null {
    return this.#rows.get(source) ?? null;
  }
  set(source: string, memory: NavMemory): void {
    this.#rows.set(source, memory);
  }
}

/* ---------- the one question the model is asked here ---------- */

export type HopQuestion = "events" | "article";

/** Which numbered link leads on: a number the page showed, or null for none. */
export type HopChooser = (input: { source: BmoretgifSource; weekend: Weekend; page: TgifExtracted; question: HopQuestion }) => Promise<number | null>;

const HOP_SCHEMA = {
  type: "OBJECT",
  properties: { n: { type: "INTEGER", nullable: true }, why: { type: "STRING" } },
  required: ["n"],
};

/** The prompt for one hop: the page's links by number, and what is wanted. */
export function hopPrompt(input: Parameters<HopChooser>[0]): { system: string; user: string } {
  const wanted =
    input.question === "events"
      ? `the page on this site that lists its upcoming events or happenings with their dates (a calendar or events listing), from which this weekend's (Friday ${input.weekend.fri} to Sunday ${input.weekend.sun}) can be read`
      : `the article that lists things to do or events for the weekend of Friday ${input.weekend.fri} to Sunday ${input.weekend.sun} (the newest such weekly list, if there is one for that weekend)`;
  const links = input.page.links
    .slice(0, 250)
    .map((link) => {
      let where = link.url;
      try {
        const u = new URL(link.url);
        where = u.host + u.pathname;
      } catch {
        /* as given */
      }
      return `${link.n}. ${link.text.slice(0, 90) || "(no words)"} — ${where.slice(0, 110)}`;
    })
    .join("\n");
  return {
    system:
      "You help a reader find a page on a website. You are shown one page's links, numbered. Answer with the number of the one link that leads most directly to what is wanted, or null when none does. Use only a number from the list.",
    user: `Website: ${input.source.label}\nThis page: ${input.page.title} (${input.page.finalUrl})\nWanted: ${wanted}\n\nThe page's links:\n${links}`,
  };
}

/** The hop chooser on Gemini, as the front page's editor is called. */
export function geminiHopChooser(options: { apiKey: string; model: string; fetch?: typeof fetch }): HopChooser {
  return async (input) => {
    const prompt = hopPrompt(input);
    const { json } = await callGemini({ apiKey: options.apiKey, model: options.model, thinkingBudget: 0, system: prompt.system, user: prompt.user, schema: HOP_SCHEMA, ...(options.fetch ? { fetch: options.fetch } : {}) });
    const n = (json as { n?: unknown } | null)?.n;
    return typeof n === "number" && Number.isInteger(n) ? n : null;
  };
}

/* ---------- reading a source ---------- */

export interface TgifCaptureDeps {
  registry: Registry;
  files: BmoretgifFiles;
  nav: SourceNav;
  chooseHop: HopChooser;
  timeZone: string;
  /** Injected in tests; §4.8's own path otherwise. */
  read?: typeof readAsOperator;
  /** The ICS reader; in tests, a fixture. */
  fetchCalendar?: typeof fetchCalendar;
  /** A public ICS by its address, and a feed's body; in tests, fixtures. */
  fetchIcs?: (url: string) => Promise<string>;
  /** A JSON event feed's events (json-feed.ts); in tests, a fixture. */
  fetchJson?: (url: string) => Promise<unknown[]>;
  /** The hosts the block's other sources read, for a JSON feed's second pre-filter (json-feed.ts hostsReadElsewhere). */
  readElsewhere?: ReadonlySet<string>;
  fetchFeed?: (url: string) => Promise<string>;
  /** Worker one's mail reader (google.ts, `newsletters(source, days, ctx)`), bound to its context. Absent, a newsletter is skipped. */
  newsletters?: (source: string, days: number) => Promise<Newsletter[]>;
  /** Where a newsletter's tracker link leads (`trackerDestination`); in tests, a fixture. */
  locate?: (url: string) => Promise<string | null>;
  /** Plan 289b728: every source read again, no capture reused by its age. */
  fresh?: boolean;
  now?: () => Date;
}

/** How old a source's capture of the weekend may be and still be reused instead of read again (plan 289b728). */
export const CAPTURE_REUSE_MS = 12 * 60 * 60 * 1000;

/**
 * A source's outcome this weekend: the front page's states, and "empty" (plan 820a2ca): read, and nothing there for
 * this weekend, which is not a failed read.
 */
export type TgifCaptureState = CaptureState | "empty";

export interface TgifCaptureOutcome {
  state: TgifCaptureState;
  reason: string | null;
  capture: SourceCapture | null;
  /** The run found the profile asleep and woke it. */
  woke: boolean;
  /** Plan 289b728: the weekend's capture of it was under CAPTURE_REUSE_MS old and taken as it was, no read made. */
  reused?: true;
}

function awakeNow(registry: Registry, profileId: string): boolean {
  const supervisor = registry.supervisor(profileId);
  return Boolean(supervisor && supervisor.state === "running" && supervisor.browser?.isConnected());
}

type Read = { ok: true; page: TgifExtracted } | { ok: false; state: CaptureState; reason: string };

/** The newest mail from the source's sender, its HTML as the page; one message, at most NEWSLETTER_DAYS old. */
async function captureNewsletter(deps: TgifCaptureDeps, source: BmoretgifSource, weekend: Weekend, now: () => Date): Promise<TgifCaptureOutcome> {
  if (!deps.newsletters) return { state: "skipped", reason: "the newsletter reader is not wired into the assembly", capture: null, woke: false };
  let mail: Newsletter[];
  try {
    mail = await deps.newsletters(source.id, NEWSLETTER_DAYS);
  } catch (error) {
    const e = error as { kind?: string; message?: string };
    if (e.kind === "not_configured") return { state: "skipped", reason: e.message ?? "the newsletter reader is not configured", capture: null, woke: false };
    return { state: "failed", reason: `the newsletter could not be read: ${e.message ?? String(error)}`, capture: null, woke: false };
  }
  const cutoff = now().getTime() - NEWSLETTER_DAYS * 24 * 3600 * 1000;
  const newest = mail.filter((m) => Date.parse(m.date) >= cutoff).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!newest) return { state: "skipped", reason: `no newsletter from its sender in the last ${NEWSLETTER_DAYS} days`, capture: null, woke: false };
  // Its tracker links unwrapped before any rule sees them (1da27e5 (a); the owner's opt-in, b2da4d8).
  const trackers = await resolveTrackers(newsletterExtracted(newest.html, newest.subject || source.label, source.url), deps.locate ?? ((url) => trackerDestination(url)));
  const page = finishTgif(trackers.page, TGIF_MAX_BYTES);
  const signature = signatureOf(page);
  const capture: PageCapture = {
    source: source.id,
    kind: "newsletter",
    url: source.url,
    hops: [],
    finalUrl: source.url,
    title: page.title,
    capturedAt: now().toISOString(),
    text: page.text,
    links: page.links,
    images: page.images,
    bytes: page.bytes,
    truncated: page.truncated,
    signature,
    dated: hasDatedListings(signature),
    trackers: { resolved: trackers.resolved, failed: trackers.failed },
  };
  deps.files.writeCapture(weekend.fri, capture);
  return { state: "ok", reason: null, capture, woke: false };
}

const TRACKER_HOPS = 3;
const TRACKER_TIMEOUT_MS = 5_000;

/**
 * Where a tracker link leads (b2da4d8): one request a hop, at most three, redirect manual, the Location header
 * only, never a body; no browser, no profile, no cookies, onebrowser's User-Agent. Null when it leads nowhere or
 * only to another tracker.
 */
export async function trackerDestination(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  let at = url;
  for (let hop = 0; hop < TRACKER_HOPS; hop++) {
    const response = await fetchImpl(at, { headers: { "user-agent": USER_AGENT }, credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(TRACKER_TIMEOUT_MS) });
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) return null;
    at = new URL(location, at).toString();
    if (!isTracker(at)) return at;
  }
  return null;
}

export async function captureTgifSource(deps: TgifCaptureDeps, source: BmoretgifSource, weekend: Weekend): Promise<TgifCaptureOutcome> {
  const now = deps.now ?? (() => new Date());
  // A run over some sources reads only what it must (plan 289b728): this weekend's capture of a source, under twelve
  // hours old and a good one (a page's held dated listings), is taken as it was, unless every read is forced.
  if (!deps.fresh) {
    const kept = deps.files.readCapture(weekend.fri, source.id);
    const age = kept ? now().getTime() - Date.parse(kept.capturedAt) : Number.NaN;
    const good = kept !== null && (!("dated" in kept) || kept.dated);
    if (good && age >= 0 && age < CAPTURE_REUSE_MS) return { state: "ok", reason: null, capture: kept, woke: false, reused: true };
  }
  if (source.kind === "newsletter") return captureNewsletter(deps, source, weekend, now);
  if (source.kind === "gcal" || source.kind === "ics") return captureCalendar(deps, source, weekend, now);
  if (source.kind === "json") return captureJsonFeed(deps, source, weekend, now);
  if (source.kind === "rss") return captureFeed(deps, source, weekend, now);
  const kind = source.kind;

  const profile = deps.registry.profile(source.profile);
  if (!profile?.enabled) return { state: "skipped", reason: `the ${source.profile} profile is disabled`, capture: null, woke: false };
  const read = deps.read ?? readAsOperator;
  const wasAwake = awakeNow(deps.registry, source.profile);
  let woke = false;

  // Each read's outcome, kept on the capture (`tries`).
  const tries: NonNullable<PageCapture["tries"]> = [];
  const readOnce = async (url: string): Promise<Read> => {
    // A page that draws its listings late is scrolled until it shows them (`render: late`).
    const envelope = await read(deps.registry, source.profile, url, "scroll", { extract: tgifExtractExpression({ loadIcon: true }), budgetMs: TGIF_CAPTURE_BUDGET_MS, ...(source.render === "late" ? { scrollUntil: datedListingsShownExpression() } : {}) });
    woke = woke || (!wasAwake && awakeNow(deps.registry, source.profile));
    if (!("ok" in envelope) || !envelope.ok) return { ok: false, ...outcomeOf(envelope) };
    const extracted = (envelope as unknown as { extracted?: unknown }).extracted;
    if (!isTgifExtracted(extracted)) return { ok: false, state: "failed", reason: "the page was read but its text could not be taken" };
    return { ok: true, page: finishTgif(extracted, TGIF_MAX_BYTES) };
  };
  const readPage = async (url: string): Promise<Read> => {
    const result = await readOnce(url);
    const signature = result.ok ? signatureOf(result.page) : null;
    // The seed read that lost: its words kept, so the next make says why (the manager's ruling on run 47).
    const lost = result.ok && url === source.url && !hasDatedListings(signature!) ? { text: result.page.text.slice(0, SEED_TEXT_CHARS) } : {};
    tries.push(result.ok ? { url, ok: true, signature: signature!, ...lost } : { url, ok: false, state: result.state, reason: result.reason.slice(0, 300) });
    return result;
  };

  try {
    const located = source.kind === "article-list" ? await locateArticle(deps, source, weekend, readPage) : await locatePage(deps, source, weekend, readPage);
    if ("stop" in located) return { state: located.stop.state, reason: located.stop.reason, capture: null, woke };
    const { page, hops, remember } = located;
    const signature = signatureOf(page);
    const dated = hasDatedListings(signature);
    const finished = page as TgifExtracted & { bytes?: number; truncated?: boolean };
    const capture: PageCapture = {
      source: source.id,
      kind,
      url: source.url,
      hops,
      finalUrl: page.finalUrl,
      title: page.title,
      capturedAt: now().toISOString(),
      text: page.text,
      links: page.links,
      images: page.images,
      bytes: finished.bytes ?? Buffer.byteLength(page.text, "utf8"),
      truncated: finished.truncated ?? false,
      signature,
      dated,
      icon: page.icon ?? null,
      tries,
      ...(kind === "article-list" && source.id !== PICKS_SOURCE && syndicatedPicks(page) ? { creditedTo: PICKS_SOURCE } : {}),
    };
    deps.files.writeCapture(weekend.fri, capture);
    if (!dated) return { state: "failed", reason: `no page reached held dated listings (read ${hops.length}: ${hops.map(pathOf).join(" → ")})`, capture, woke };
    if (remember) deps.nav.set(source.id, { url: remember, signature, lastOk: capture.capturedAt });
    return { state: "ok", reason: null, capture, woke };
  } catch (error) {
    return { state: "failed", reason: (error as Error).message, capture: null, woke };
  } finally {
    if (woke) await sleepBack(deps.registry, source.profile);
  }
}

type Located = { page: TgifExtracted; hops: string[]; remember: string | null } | { stop: { state: TgifCaptureState; reason: string } };

/** BmoreArt's Picks column's own source (plan 3b62f7a): the contributor archive, an article-list. */
export const PICKS_SOURCE = "bmoreartpicks";

/** A bmoreart.com article (/YYYY/MM/<slug>.html); never its calendar's /events/ pages. */
const BMOREART_ARTICLE = /^https?:\/\/(?:www\.)?bmoreart\.com\/\d{4}\/\d{2}\/[^/?#]+\.html(?:[?#]|$)/i;

/**
 * Is this article BmoreArt's Picks, syndicated (plan 3b62f7a; run 52's Fishbowl article "BmoreArt’s Picks: November
 * 3-9")? Bylined "BmoreArt Staff", or linking a bmoreart.com article as its source. Never a page on bmoreart.com itself.
 */
export function syndicatedPicks(page: Pick<TgifExtracted, "finalUrl" | "text" | "links">): boolean {
  let host = "";
  try {
    host = new URL(page.finalUrl).hostname.toLowerCase();
  } catch {
    // An address that does not parse is no bmoreart.com page.
  }
  if (/(^|\.)bmoreart\.com$/.test(host)) return false;
  return /\bby\s+(?:⟦\d+⟧\s*)?BmoreArt Staff\b/i.test(page.text) || page.links.some((link) => BMOREART_ARTICLE.test(link.url));
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url;
  }
}

const unique = (urls: (string | null | undefined)[]) => [...new Set(urls.filter((u): u is string => Boolean(u)))];

/** The link the model chose, if it is one the page showed and not a page already read. */
function hopTarget(page: TgifExtracted, n: number | null, seen: ReadonlySet<string>): string | null {
  if (n === null) return null;
  const link = page.links.find((candidate) => candidate.n === n);
  if (!link || seen.has(link.url)) return null;
  return link.url;
}

/** `page`: the seed, the remembered page, then the home page and up to two hops. */
async function locatePage(deps: TgifCaptureDeps, source: BmoretgifSource, weekend: Weekend, readPage: (url: string) => Promise<Read>): Promise<Located> {
  const hops: string[] = [];
  const seen = new Set<string>();
  const read = new Map<string, TgifExtracted>();
  let best: TgifExtracted | null = null;
  const consider = (url: string, page: TgifExtracted) => {
    hops.push(url);
    seen.add(url);
    seen.add(page.finalUrl);
    read.set(url, page);
    if (!best || signatureOf(page).dated > signatureOf(best).dated) best = page;
    return hasDatedListings(signatureOf(page));
  };

  let seedStop: { state: CaptureState; reason: string } | null = null;
  // The seed first: a working seed is never displaced by a remembered page, and one gone stale falls to it.
  for (const url of unique([source.url, deps.nav.get(source.id)?.url])) {
    const result = await readPage(url);
    if (!result.ok) {
      if (url === source.url) seedStop = { state: result.state, reason: result.reason };
      // A wall on the seed is the source's answer: no read around a wall, the remembered page's included.
      if (seedStop?.state === "walled") return { stop: seedStop };
      continue;
    }
    if (consider(url, result.page)) return { page: result.page, hops, remember: url };
  }

  const home = `${new URL(source.url).origin}/`;
  // The seed may be the home page itself: read once.
  let page: TgifExtracted | null = read.get(home) ?? null;
  if (!page) {
    const result = await readPage(home);
    if (result.ok) {
      if (consider(home, result.page)) return { page: result.page, hops, remember: home };
      page = result.page;
    }
  }
  for (let hop = 0; page && hop < MAX_HOPS; hop++) {
    const next = hopTarget(page, await deps.chooseHop({ source, weekend, page, question: "events" }), seen);
    if (!next) break;
    const result = await readPage(next);
    if (!result.ok) {
      hops.push(next);
      break;
    }
    if (consider(next, result.page)) return { page: result.page, hops, remember: next };
    page = result.page;
  }
  if (best) return { page: best, hops, remember: null };
  return { stop: seedStop ?? { state: "failed", reason: "no page of this source could be read" } };
}

/** `article-list`: the section, this weekend's article in it; else the home page and up to two hops. */
async function locateArticle(deps: TgifCaptureDeps, source: BmoretgifSource, weekend: Weekend, readPage: (url: string) => Promise<Read>): Promise<Located> {
  const hops: string[] = [];
  const seen = new Set<string>();
  let best: TgifExtracted | null = null;
  const consider = (url: string, page: TgifExtracted) => {
    hops.push(url);
    seen.add(url);
    seen.add(page.finalUrl);
    if (!best || signatureOf(page).dated > signatureOf(best).dated) best = page;
    return hasDatedListings(signatureOf(page));
  };

  let seedStop: { state: CaptureState; reason: string } | null = null;
  // The seed's section first, as for a page (the manager's ruling on run 45): the remembered one when it names none.
  for (const section of unique([source.url, deps.nav.get(source.id)?.url])) {
    const result = await readPage(section);
    if (!result.ok) {
      if (section === source.url) seedStop = { state: result.state, reason: result.reason };
      // A wall on the seed is the source's answer: no read around a wall, the remembered section's included.
      if (seedStop?.state === "walled") return { stop: seedStop };
      continue;
    }
    hops.push(section);
    seen.add(section);
    seen.add(result.page.finalUrl);
    const next = hopTarget(result.page, await deps.chooseHop({ source, weekend, page: result.page, question: "article" }), seen);
    if (!next) continue;
    const article = await readPage(next);
    if (!article.ok) {
      hops.push(next);
      continue;
    }
    if (consider(next, article.page)) return { page: article.page, hops, remember: section };
  }

  const home = `${new URL(source.url).origin}/`;
  let page: TgifExtracted | null = null;
  if (!seen.has(home)) {
    const result = await readPage(home);
    if (result.ok) {
      hops.push(home);
      seen.add(home);
      page = result.page;
    }
  }
  for (let hop = 0; page && hop < MAX_HOPS; hop++) {
    const next = hopTarget(page, await deps.chooseHop({ source, weekend, page, question: "article" }), seen);
    if (!next) break;
    const result = await readPage(next);
    if (!result.ok) {
      hops.push(next);
      break;
    }
    // Found from the home page: nothing to remember but the seed, which is what is tried next week anyway.
    if (consider(next, result.page)) return { page: result.page, hops, remember: null };
    page = result.page;
  }
  if (best) return { page: best, hops, remember: null };
  // Its section was read and named no article for this weekend (assembly 10's baltimorefishbowl): empty, not failed.
  return { stop: seedStop ?? { state: "empty", reason: "read; no article for this weekend" } };
}

/** `gcal`: the public ICS, cut to the weekend. */
async function captureCalendar(deps: TgifCaptureDeps, source: BmoretgifSource, weekend: Weekend, now: () => Date): Promise<TgifCaptureOutcome> {
  const id = source.kind === "gcal" ? calendarIdOf(source.url) : null;
  if (source.kind === "gcal" && !id) return { state: "failed", reason: "the source's url names no calendar", capture: null, woke: false };
  try {
    const ics = id ? await (deps.fetchCalendar ?? fetchCalendar)(id) : await (deps.fetchIcs ?? fetchIcs)(source.url);
    const events = calendarEventsIn(ics, weekend, deps.timeZone);
    const capture: SourceCapture = { source: source.id, kind: source.kind === "ics" ? "ics" : "gcal", url: source.url, capturedAt: now().toISOString(), events };
    deps.files.writeCapture(weekend.fri, capture);
    return { state: "ok", reason: events.length ? null : "the calendar has nothing this weekend", capture, woke: false };
  } catch (error) {
    return { state: "failed", reason: `the calendar could not be read: ${(error as Error).message}`, capture: null, woke: false };
  }
}

/** `json`: a JSON event feed, its events made a calendar's and cut to the weekend (json-feed.ts). */
async function captureJsonFeed(deps: TgifCaptureDeps, source: BmoretgifSource, weekend: Weekend, now: () => Date): Promise<TgifCaptureOutcome> {
  try {
    const items = await (deps.fetchJson ?? fetchJsonEvents)(source.url);
    const { events, dropped, read } = jsonEventsIn(items, weekend, deps.timeZone, deps.readElsewhere ?? new Set());
    const capture: SourceCapture = { source: source.id, kind: "json", url: source.url, capturedAt: now().toISOString(), events, dropped, read };
    deps.files.writeCapture(weekend.fri, capture);
    return { state: "ok", reason: events.length ? null : "the feed has nothing this weekend", capture, woke: false };
  } catch (error) {
    return { state: "failed", reason: `the feed could not be read: ${(error as Error).message}`, capture: null, woke: false };
  }
}

/* ---------- a feed whose posts are the listings ---------- */

/** A feed larger than this is not one post a month. */
export const FEED_MAX_BYTES = 4 * 1024 * 1024;
const FEED_TIMEOUT_MS = 30_000;

/** A feed's body, as the feeds poller asks for one: onebrowser's User-Agent, no cookies, no redirect, capped. */
export async function fetchFeedText(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/rss+xml, application/xml, text/xml" },
    credentials: "omit",
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`the feed answered HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > FEED_MAX_BYTES) throw new Error(`the feed is larger than ${FEED_MAX_BYTES} bytes`);
  return text;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Friday, October 23, 2026": a day's heading in a month's post. */
export function dayHeading(day: string): string {
  const at = new Date(`${day}T12:00:00Z`);
  return `${WEEKDAY_NAMES[at.getUTCDay()]}, ${MONTH_NAMES[at.getUTCMonth()]} ${at.getUTCDate()}, ${at.getUTCFullYear()}`;
}

/** A feed's posts: title, link, date and the description's HTML, as written. */
export function feedPosts(xml: string): { title: string; link: string; published: string; html: string }[] {
  const root = parseXml(xml);
  if (!root) return [];
  const items: XmlNode[] = [];
  const walk = (node: XmlNode) => {
    for (const child of node.children) {
      if (child.name === "item") items.push(child);
      else walk(child);
    }
  };
  walk(root);
  return items.map((item) => ({ title: textOf(item, "title"), link: textOf(item, "link"), published: textOf(item, "pubDate"), html: firstNamed(item, "description", "content:encoded")?.text ?? "" }));
}

/**
 * The weekend's part of a month's post: from Friday's heading to the next
 * heading after Sunday's (or the post's end). Null when the post has no
 * heading for any of the weekend's days.
 */
export function weekendSlice(text: string, weekend: Weekend): string | null {
  const days = [weekend.fri, weekend.sat, weekend.sun];
  const starts = days.map((day) => text.indexOf(dayHeading(day))).filter((i) => i >= 0);
  if (starts.length === 0) return null;
  const from = Math.min(...starts);
  const after = new Date(`${weekend.sun}T12:00:00Z`);
  after.setUTCDate(after.getUTCDate() + 1);
  const next = text.indexOf(dayHeading(after.toISOString().slice(0, 10)), from);
  return text.slice(from, next >= 0 ? next : undefined).trim();
}

/**
 * An `rss` source: the post titled for each of the weekend's months (the
 * newest that names it), its day sections for Friday to Sunday, read as one
 * page (newsletter.ts reads the post's HTML). No browser.
 */
async function captureFeed(deps: TgifCaptureDeps, source: BmoretgifSource, weekend: Weekend, now: () => Date): Promise<TgifCaptureOutcome> {
  let posts: ReturnType<typeof feedPosts>;
  try {
    posts = feedPosts(await (deps.fetchFeed ?? fetchFeedText)(source.url));
  } catch (error) {
    return { state: "failed", reason: `the feed could not be read: ${(error as Error).message}`, capture: null, woke: false };
  }
  const months = [...new Set([weekend.fri, weekend.sun].map((day) => `${MONTH_NAMES[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`.toUpperCase()))];
  const parts: { title: string; link: string; page: TgifExtracted }[] = [];
  for (const month of months) {
    const post = posts.filter((p) => p.title.toUpperCase().includes(month)).sort((a, b) => Date.parse(b.published) - Date.parse(a.published))[0];
    if (!post) continue;
    const page = newsletterExtracted(post.html, post.title, post.link || source.url);
    const slice = weekendSlice(page.text, weekend);
    if (slice) parts.push({ title: post.title, link: post.link, page: { ...page, text: slice } });
  }
  // The feed was read and has no post for this weekend: empty, not failed (plan 96f5074).
  if (parts.length === 0) return { state: "empty", reason: `read; no post of the feed gives a day of this weekend (looked for ${months.join(" and ")})`, capture: null, woke: false };

  // One page of the parts, the numbers made one series: a second post's are moved past the first's.
  let text = "";
  const links: TgifExtracted["links"] = [];
  const images: TgifExtracted["images"] = [];
  for (const part of parts) {
    const linkShift = links.length;
    const imageShift = images.length;
    text += `${text ? "\n\n" : ""}${part.page.text.replace(/⟦img (\d+)⟧/g, (_, n: string) => `⟦img ${Number(n) + imageShift}⟧`).replace(/⟦(\d+)⟧/g, (_, n: string) => `⟦${Number(n) + linkShift}⟧`)}`;
    links.push(...part.page.links.map((l) => ({ ...l, n: l.n + linkShift })));
    images.push(...part.page.images.map((i) => ({ ...i, n: i.n + imageShift })));
  }
  const page = finishTgif({ title: parts.map((p) => p.title).join(" / "), finalUrl: parts[0]!.link || source.url, text, links, images }, TGIF_MAX_BYTES);
  const signature = signatureOf(page);
  const capture: PageCapture = {
    source: source.id,
    kind: "rss",
    url: source.url,
    hops: parts.map((p) => p.link).filter(Boolean),
    finalUrl: page.finalUrl,
    title: page.title,
    capturedAt: now().toISOString(),
    text: page.text,
    links: page.links,
    images: page.images,
    bytes: page.bytes,
    truncated: page.truncated,
    signature,
    dated: true,
  };
  deps.files.writeCapture(weekend.fri, capture);
  return { state: "ok", reason: null, capture, woke: false };
}
