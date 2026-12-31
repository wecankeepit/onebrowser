/**
 * The front page's routes, M30.
 *
 * `GET /api/front` is the page: every source in the block's order with its
 * state today and the last good output, both formats, each entry's address
 * looked up in the capture the output was made from — the model's answer never
 * carried one. `POST /api/front/refresh` starts a run; `GET /api/front/status`
 * is its progress. Behind the same token as every other `/api` route.
 */
import type { ProgramSorter } from "../front-page/sorter.ts";
import { cellKey, previousIndexed, type CalendarCells, type IndexSummary } from "../front-page/calendar-cells.ts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FrontPageConfig } from "../config/schema.ts";
import type { FrontPageRun, Store } from "../store/index.ts";
import type { FrontPageSource } from "../config/schema.ts";
import { dayBefore, dayIn, nextRunAt, sortedFrom, type Capture, type FrontPageFiles, type Output } from "../front-page/files.ts";
import type { FrontPageRunner, RunQueue } from "../front-page/runner.ts";
import { bitsinOpenFor } from "../via/bitsin.ts";
import { LANGUAGE_NAMES } from "../front-page/model.ts";
import { notSortedNote, type PageSorting } from "../front-page/sorting-trouble.ts";
import { PAGE_SIZE, type OnePage, type OnePageEditor } from "../front-page/one-page.ts";

export interface FrontPageDeps {
  /** Card NU8: who sorts where the block names no key, and how many turns a day that is. */
  sorter?: Pick<ProgramSorter, "status" | "agree" | "withdraw" | "showPlain" | "fresh">;
  turnsADay?: () => number;
  /** Card PA1: what the page says at its top while the AI that sorts the stories can't be used; null while it can. */
  sorting?: () => PageSorting | null;
  runner: Pick<FrontPageRunner, "runAll" | "status"> & Partial<Pick<FrontPageRunner, "pairNote" | "refusalNote" | "sortingFirst">>;
  files: FrontPageFiles;
  store: Pick<
    Store,
    | "latestFrontPageRun"
    | "frontPageOrder"
    | "setFrontPageOrder"
    | "frontPageIndexed"
    | "frontPageIndexedBefore"
    | "frontPageFirstSeen"
    | "frontPageReadAt"
    | "frontPageIndexDays"
    | "frontPageIndexSummary"
    | "frontPageIndexSummaryOf"
    | "recordFrontPageLoad"
    | "frontPageVisitBefore"
  >;
  block: () => FrontPageConfig | null;
  now?: () => Date;
  /** Every page, front first (plan 6ad784c): each answer's `pages`, the hosted pages' switch. Absent, no such field. */
  pages?: () => { id: string; label: string; path: string }[];
  /** The pages' shared run queue: a refresh behind another page's run says it is queued. */
  queue?: Pick<RunQueue, "busy">;
  /**
   * M38: which of the page's optional ways to open a story this request may
   * use. Absent, the daemon's own answer: `bitsinOpenFor` (src/via/bitsin.ts),
   * bitsin configured and the token holder or a tailnet reader on
   * `bitsin.readers`, false on an app that registered no bitsin gate.
   */
  openModes?: (request: FastifyRequest) => OpenModes | Promise<OpenModes>;
  /** The one page across the sources (one-page.ts): the front page's only; absent, no `onePage` field. */
  onePage?: Pick<OnePageEditor, "busy" | "build">;
}

/** The optional open modes a request is offered, M38. */
export interface OpenModes {
  bitsin: boolean;
}

const NO_OPTIONAL_MODES: OpenModes = { bitsin: false };

/** One entry as the page shows it: its number, the address, the page's own words, and the model's. */
interface Linked {
  n: number;
  url: string;
  text: string;
  /**
   * New since the previous capture: its address was not on it. Null when there
   * is no earlier capture to compare with. What "New only" filters on.
   */
  fresh: boolean | null;
}

export interface FrontSource {
  id: string;
  label: string;
  /** ok: read today. running: being read now. not_read: nothing attempted today. Otherwise the attempt's state. */
  state: "ok" | "running" | "not_read" | "walled" | "failed" | "skipped";
  reason: string | null;
  /** When the page shown was read, and the day of the output shown. */
  readAt: string | null;
  outputDay: string | null;
  /** The output shown is not today's. */
  stale: boolean;
  /** Stories in the output shown. */
  stories: number;
  /** Story links the page had, for the per-article "k of n stories"; null for an output written before it was kept. */
  storyLinks: number | null;
  /**
   * Of those, how many link to an address the source's previous capture did
   * not have; null when there is no earlier capture to compare with.
   */
  /**
   * When the comparison's reference was, for "N new over the past 24 hours":
   * the compared read's time, or the visit's; null when nothing is compared.
   */
  referenceAt: string | null;
  newSinceYesterday: number | null;
  /** How many of the stories the narrative wove in, for "k of n stories woven". */
  woven: number;
  /**
   * May the page send this source's links through /via (M35)? False for a
   * Google surface (YouTube's watch pages, which a DOM mirror cannot carry):
   * those stay direct whatever the reader's toggle says.
   */
  throughVia: boolean;
  /** A `read: latest-pdf` source's issue, as the output shown names it (plan 6ad784c); null for a page. Always set by frontSource. */
  issue?: string | null;
  /** The language the section was translated from, by name ("Spanish"); null when it was not (plan 6ad784c). Always set by frontSource. */
  translatedFrom?: string | null;
  articles: (Linked & { line: string })[];
  drudge: {
    splash: (Linked & { headline: string })[];
    rows: (Linked & { headline: string })[][];
    singles: (Linked & { headline: string; rank: "caps" | "title" | "lower" })[];
  };
  /** The narrative's paragraphs: plain text, or a story's words with its address. */
  narrative: ({ text: string } | { n: number; url: string; text: string; fresh: boolean | null })[][];
  /** The site's own headlines, where the day shown has a reading and nobody sorted it (`plainOf`); shown in place of an earlier day's stories. The routes add it: the hosted copy has none. */
  plain?: PlainView;
}

/** A reading nobody sorted: its story links in the page's own order. */
export interface PlainView {
  readAt: string;
  /** As the source's own: when the reading was that `fresh` compares with; null with none. */
  referenceAt: string | null;
  links: Linked[];
}

/** Today's page for one source; exported for the tests. */
export function frontSource(
  source: { id: string; label: string; google_surface?: string | undefined; read?: string | undefined },
  today: string,
  run: FrontPageRun | null,
  latest: { day: string; output: Output; capture: Capture | null } | null,
  /** The addresses the comparison's read numbered (M31: from the index), or null when there is none. */
  previous: ReadonlySet<string> | null = null,
  /** When the comparison's reference was: that read's time, or the visit's; null with no comparison. */
  referenceAt: string | null = null,
  /** When the read shown was, for a day whose capture has been pruned. */
  readAtFallback: string | null = null,
  /** Card LN1d: why there is no read today, where an ask of the other machine stands or was used. */
  pairNote: string | null = null,
  /** Card NR1: what to say in place of the reason where the site refuses this machine (marked), or refused it today (a 403 of its own); null otherwise. */
  refusalNote: string | null = null,
): FrontSource {
  // The output's own links first (M31: an archived day whose capture is gone), the capture's otherwise.
  const byNumber = new Map((latest?.output.links ?? latest?.capture?.links ?? []).map((link) => [link.n, link]));
  const seenBefore = previous;
  const freshness = (url: string): boolean | null => (seenBefore ? !seenBefore.has(url) : null);
  const link = <T extends { n: number }>(entry: T): (T & Linked) | null => {
    const found = byNumber.get(entry.n);
    return found ? { ...entry, url: found.url, text: found.text, fresh: freshness(found.url) } : null;
  };
  const present = <T>(value: T | null): value is T => value !== null;
  const output = latest?.output;

  let state: FrontSource["state"];
  let reason: string | null = null;
  if (!run) {
    state = "not_read";
    reason = pairNote ?? "not read yet today";
  } else if (run.state === "running") {
    state = "running";
  } else if (run.state === "ok" && latest?.day === today) {
    state = "ok";
  } else {
    state = run.state === "ok" ? "failed" : run.state;
    reason = notSortedNote(run) ?? run.reason ?? "no reason recorded";
  }
  // Card NR1: in place of the reason, never of a source that is read (`ok`, `running`).
  if (refusalNote !== null && state !== "ok" && state !== "running") reason = refusalNote;

  const articles = (output?.articles ?? []).map(link).filter(present);
  // The narrative's story segments get their address from the capture; one it lacks keeps its words, unlinked.
  const narrative = (output?.narrative?.paragraphs ?? []).map((paragraph) =>
    paragraph.map((segment) => {
      if (!("n" in segment)) return { text: segment.text };
      const found = byNumber.get(segment.n);
      return found ? { n: segment.n, url: found.url, text: segment.text, fresh: freshness(found.url) } : { text: segment.text };
    }),
  );
  const storyNumbers = new Set(articles.map((a) => a.n));
  const woven = new Set(
    narrative.flat().flatMap((segment) => ("n" in segment && segment.n !== undefined && storyNumbers.has(segment.n) ? [segment.n] : [])),
  ).size;
  return {
    id: source.id,
    label: source.label,
    state,
    reason,
    readAt: latest?.capture ? sortedFrom(latest.output, latest.capture) : readAtFallback,
    referenceAt: previous ? referenceAt : null,
    outputDay: latest?.day ?? null,
    stale: Boolean(latest && latest.day !== today),
    stories: articles.length,
    storyLinks: output?.storyLinks ?? null,
    newSinceYesterday: seenBefore ? articles.filter((a) => a.fresh).length : null,
    woven,
    // A PDF's stories are its pages (plan 6ad784c), which a DOM mirror cannot carry either.
    throughVia: !source.google_surface && !source.read,
    issue: output?.issue ?? latest?.capture?.pdf?.issue ?? null,
    translatedFrom: output?.translatedFrom ? LANGUAGE_NAMES[output.translatedFrom] : null,
    narrative,
    articles,
    drudge: {
      splash: (output?.drudge.splash ?? []).map(link).filter(present),
      rows: (output?.drudge.rows ?? []).map((row) => row.map(link).filter(present)).filter((row) => row.length > 0),
      singles: (output?.drudge.singles ?? []).map(link).filter(present),
    },
  };
}

/** One headline of the one page as the page shows it: its source, address, the page's words and the model's. */
export interface OnePageLinked {
  source: string;
  label: string;
  url: string;
  text: string;
  headline: string;
  /** Why it is on the page, for the headline's pop-up; absent from pages made before 24 November 2026's evening. */
  why?: string;
  /** New against the comparison, as its source's own stories are; null when that source has none. */
  fresh: boolean | null;
  throughVia: boolean;
}

/** The one page in GET /api/front: the day's, with each headline's freshness from its source. */
export interface OnePageView {
  day: string;
  generatedAt: string;
  model: string;
  /** Headlines a page shows, after the reader's filters. */
  pageSize: number;
  pool: number;
  sources: string[];
  missing: string[];
  taste: OnePage["taste"];
  /** Being made now. */
  making: boolean;
  splash: OnePageLinked[];
  picks: (OnePageLinked & { rank: "caps" | "title" | "lower" })[];
}

/**
 * The day's one page, its headlines given their freshness from the sources as
 * shown — the same comparison the per-source sections use, so "New only" means
 * one thing on both. A headline whose source the block no longer has is
 * dropped. Null when the day has none. Exported for the tests.
 */
export function onePageView(
  page: OnePage | null,
  sources: readonly FrontSource[],
  making: boolean,
): OnePageView | null {
  if (!page) return null;
  const bySource = new Map(sources.map((source) => [source.id, source]));
  const freshness = new Map<string, boolean | null>();
  for (const source of sources) for (const article of source.articles) freshness.set(`${source.id} ${article.url}`, article.fresh);
  const linked = <T extends { source: string; url: string; text: string; headline: string }>(item: T): (T & OnePageLinked) | null => {
    const source = bySource.get(item.source);
    if (!source) return null;
    // A story the source's list shown no longer has (its output was redone since) cannot be compared: null.
    const fresh = freshness.get(`${item.source} ${item.url}`) ?? null;
    return { ...item, label: source.label, fresh, throughVia: source.throughVia };
  };
  const present = <T>(value: T | null): value is T => value !== null;
  const splash = page.splash.map(linked).filter(present);
  const picks = page.picks.map(linked).filter(present);
  return {
    day: page.day,
    generatedAt: page.generatedAt,
    model: page.model,
    pageSize: PAGE_SIZE,
    pool: page.pool,
    sources: page.sources,
    missing: page.missing,
    taste: page.taste,
    making,
    splash,
    picks,
  };
}

/**
 * The block's sources in the owner's order: the saved ids that the block
 * still has, in their order, then any the order does not name, in the block's.
 * Exported for the tests.
 */
export function inOrder<T extends { id: string }>(sources: readonly T[], saved: readonly string[]): T[] {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const first = saved.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
  const named = new Set(first.map((source) => source.id));
  return [...first, ...sources.filter((source) => !named.has(source.id))];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The calendar's days, oldest first. Exported for the tests.
 *
 * Card S1c: given `cells` (a publish's, kept in a file) a cell is computed only when its key says an input changed, and the previous indexed day
 * comes from one pass over the index (`summary`, or the store's own if none is given) rather than a query per cell. The answer is the same
 * either way (test/front-page-calendar-cells.test.ts); without `cells` nothing is kept, as the route has always done.
 */
export function calendarDays(
  deps: Pick<FrontPageDeps, "files" | "store">,
  sources: readonly string[],
  from: string,
  to: string,
  options: { cells?: CalendarCells; summary?: IndexSummary } = {},
): { day: string; stories: number; new: number }[] {
  const { cells } = options;
  const summary = cells ? (options.summary ?? deps.store.frontPageIndexSummary()) : null;
  const out: { day: string; stories: number; new: number }[] = [];
  for (const day of [...deps.files.days()].reverse()) {
    if (day < from || day > to) continue;
    let stories = 0;
    let fresh = 0;
    for (const source of sources) {
      let key: string | null = null;
      let before: string | null | undefined;
      if (cells && summary) {
        const outputStamp = deps.files.stamp(day, source, "output.json");
        if (!outputStamp) continue;
        before = previousIndexed(summary, source, day);
        key = cellKey(outputStamp, deps.files.stamp(day, source, "capture.json"), before, summary, source);
        const kept = cells.get(day, source, key);
        if (kept) {
          stories += kept.stories;
          fresh += kept.fresh;
          continue;
        }
      }
      const output = deps.files.readOutput(day, source);
      if (!output) continue;
      // Counted as the page shows them: a story whose number has no link is not shown.
      const urls = new Map((output.links ?? deps.files.readCapture(day, source)?.links ?? []).map((l) => [l.n, l.url]));
      const shown = output.articles.flatMap((a) => (urls.has(a.n) ? [urls.get(a.n)!] : []));
      let cellFresh = 0;
      const previous = before === undefined ? deps.store.frontPageIndexedBefore(source, day) : before;
      if (previous) {
        const seen = deps.store.frontPageIndexed(source, previous);
        cellFresh = shown.filter((url) => !seen.has(url)).length;
      }
      if (cells && key !== null) cells.set(day, source, { key, stories: shown.length, fresh: cellFresh });
      stories += shown.length;
      fresh += cellFresh;
    }
    if (stories > 0) out.push({ day, stories, new: fresh });
  }
  return out;
}

/** What "compared to" measures against: yesterday's read, this device's last visit, or a chosen day's read. */
export type FrontReference = { kind: "yesterday" } | { kind: "last-visit"; at: string | null } | { kind: "date"; day: string };

/** What "new" is measured against for a source's reading of `day`, from the archive's index (M31): the addresses seen by then, and when that was. */
function comparedWith(deps: Pick<FrontPageDeps, "files" | "store">, source: string, day: string, urls: readonly string[], reference: FrontReference): { previous: ReadonlySet<string> | null; referenceAt: string | null } {
  // The span's start: the compared read's time (its capture's, or the index's when that is pruned), or the visit.
  const readOf = (of: string) => deps.files.readCapture(of, source)?.capturedAt ?? deps.store.frontPageReadAt(source, of);
  if (reference.kind === "yesterday") {
    const before = deps.store.frontPageIndexedBefore(source, day);
    if (before) return { previous: deps.store.frontPageIndexed(source, before), referenceAt: readOf(before) };
  } else if (reference.kind === "date") {
    const seen = deps.store.frontPageIndexed(source, reference.day);
    if (seen.size > 0) return { previous: seen, referenceAt: readOf(reference.day) };
  } else if (reference.at) {
    const at = reference.at;
    // Seen before the visit: first sighted, on any day, no later than it.
    const firstSeen = deps.store.frontPageFirstSeen(source, [...urls]);
    return { previous: new Set(urls.filter((url) => (firstSeen.get(url) ?? "9999") <= at)), referenceAt: at };
  }
  return { previous: null, referenceAt: null };
}

/**
 * A source's own headlines of the day shown, where it was read and nobody sorted it (contract program-seats §35): every story link of the capture in the page's order, without those
 * that have no words and an address already shown. Null where the day has an output (a later reading that failed keeps the sorted stories; one they asked for unsorted is shown, until it
 * is sorted too), no capture (never read, or pruned), or nothing to show. No model has a part in it.
 */
export function plainOf(deps: Pick<FrontPageDeps, "files" | "store">, source: string, shown: string, reference: FrontReference): PlainView | null {
  const capture = deps.files.readCapture(shown, source);
  const output = deps.files.readOutput(shown, source);
  if (!capture || (output && sortedFrom(output, capture) === capture.capturedAt)) return null;
  const once = new Set<string>();
  const links = capture.links.filter((link) => link.text.trim() !== "" && !once.has(link.url) && once.add(link.url));
  if (links.length === 0) return null;
  const { previous, referenceAt } = comparedWith(deps, source, shown, [...once], reference);
  return { readAt: capture.capturedAt, referenceAt, links: links.map(({ n, url, text }) => ({ n, url, text, fresh: previous ? !previous.has(url) : null })) };
}

/**
 * Every source as the page shows it on `shown`, compared with `reference`: the
 * body of GET /api/front, and what the hosted mirror (M34) is published from,
 * so the two can never say different things.
 */
export function frontPageSources(deps: FrontPageDeps, block: FrontPageConfig, shown: string, reference: FrontReference): FrontSource[] {
  return inOrder(block.sources, deps.store.frontPageOrder()).map((source) => {
    const latest = deps.files.latestOutput(source.id, shown);
    const { previous, referenceAt } = latest
      ? comparedWith(deps, source.id, latest.day, (latest.output.links ?? latest.capture?.links ?? []).map((l) => l.url), reference)
      : { previous: null, referenceAt: null };
    return frontSource(
      source,
      shown,
      deps.store.latestFrontPageRun(source.id, shown),
      latest,
      previous,
      referenceAt,
      latest && !latest.capture ? deps.store.frontPageReadAt(source.id, latest.day) : null,
      (deps.runner as { pairNote?: (s: string, d: string) => string | null } | undefined)?.pairNote?.(source.id, shown) ?? null,
      (deps.runner as { refusalNote?: (s: FrontPageSource, r: FrontPageRun | null) => string | null } | undefined)?.refusalNote?.(source, deps.store.latestFrontPageRun(source.id, shown)) ?? null,
    );
  });
}

type RouteApp = {
  get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
  post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
  put: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
};

/** Card NU8: the requests of a day, and the most: each may give its place to a question once and be sent again. */
const turnsOf = (turns: number) => ({ turns, turns_most: 2 * turns });

export function registerFrontPageRoutes(app: RouteApp, deps: FrontPageDeps): void {
  registerPageRoutes(app, "/api/front", () => deps, (_request, reply) =>
    reply.code(404).send({ error: "not_configured", message: "there is no front_page block in the config" }),
  );
}

/** One of the pages as GET /api/pages lists it (plan 6ad784c). */
export interface PageSummary {
  id: string;
  path: string;
  label: string;
  enabled: boolean;
  hour: number;
  timezone: string;
  sources: string[];
  running: boolean;
  queued: boolean;
}

/**
 * The pages, plan 6ad784c: `GET /api/pages` lists them, the front page first;
 * `/api/pages/<id>` and its order, calendar, status and refresh routes are each
 * page's, shaped as /api/front's, which stays the front page's (and is
 * `/api/pages/front` too).
 */
export function registerPagesRoutes(app: RouteApp, pages: { list: () => PageSummary[]; page: (id: string) => FrontPageDeps | null }): void {
  app.get("/api/pages", async (_request, reply) => reply.send({ pages: pages.list() }));
  const idOf = (request: FastifyRequest) => String((request.params as { page?: unknown } | undefined)?.page ?? "");
  registerPageRoutes(app, "/api/pages/:page", (request) => pages.page(idOf(request)), (request, reply) =>
    reply.code(404).send({ error: "not_found", message: `there is no page "${idOf(request)}"; GET /api/pages lists them` }),
  );
}

function registerPageRoutes(
  app: RouteApp,
  base: string,
  pageOf: (request: FastifyRequest) => FrontPageDeps | null,
  missing: (request: FastifyRequest, reply: FastifyReply) => unknown,
): void {
  /** A body with the pages listed, when the page knows them (plan 6ad784c). */
  const withPages = (deps: FrontPageDeps, body: object) => (deps.pages ? { ...body, pages: deps.pages() } : body);
  /** The page's deps and its block, or the 404 already sent. */
  const resolve = (request: FastifyRequest): { deps: FrontPageDeps; block: FrontPageConfig; now: () => Date } | null => {
    const deps = pageOf(request);
    const block = deps?.block() ?? null;
    return deps && block ? { deps, block, now: deps.now ?? (() => new Date()) } : null;
  };

  app.get(base, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    const { deps, block, now } = found;
    const today = dayIn(block.timezone, now());
    /**
     * `?day=YYYY-MM-DD` is the archive's day view, M31: that day's outputs,
     * read-only, compared with the read before it. Nothing is cached: the
     * files are the cache.
     */
    const asked = (request.query as { day?: unknown } | undefined)?.day;
    if (asked !== undefined && (typeof asked !== "string" || !DAY.test(asked) || asked > today)) {
      return reply.code(400).send({ error: "bad_request", message: `"day" must be a date, YYYY-MM-DD, no later than ${today}` });
    }
    const shown = (asked as string | undefined) ?? today;

    /**
     * "New compared to", M31: `?compare=yesterday` (the default: the read
     * before the one shown), `last-visit` (this device's visit before its
     * current one, from `x-onebrowser-device`), or a date before the day shown.
     * A load of today records the device's visit — the thirty-minute rule is
     * the store's — and a day view never does.
     */
    const compare = (request.query as { compare?: unknown } | undefined)?.compare ?? "yesterday";
    if (typeof compare !== "string" || !(compare === "yesterday" || compare === "last-visit" || (DAY.test(compare) && compare < shown))) {
      return reply.code(400).send({ error: "bad_request", message: `"compare" is yesterday, last-visit, or a date before ${shown}` });
    }
    const deviceHeader = request.headers["x-onebrowser-device"];
    const device = typeof deviceHeader === "string" && /^[A-Za-z0-9-]{8,64}$/.test(deviceHeader) ? deviceHeader : null;
    let lastVisit: string | null = null;
    if (device) {
      lastVisit = shown === today ? deps.store.recordFrontPageLoad(device, now().toISOString()).previousVisitAt : deps.store.frontPageVisitBefore(device);
    }
    const reference =
      compare === "yesterday"
        ? { kind: "yesterday" as const }
        : compare === "last-visit"
          ? { kind: "last-visit" as const, at: lastVisit }
          : { kind: "date" as const, day: compare };

    // Per request, never cached: whether bitsin is offered depends on who is asking.
    const openModes = deps.openModes ? { ...NO_OPTIONAL_MODES, ...(await deps.openModes(request)) } : { bitsin: await bitsinOpenFor(request) };
    const sources = frontPageSources(deps, block, shown, reference).map((source): FrontSource => {
      // Read a moment ago and being sorted: its older stories stay up until it is done, so that it changes once.
      const plain = shown === today && deps.runner.sortingFirst?.(source.id) ? null : plainOf(deps, source.id, shown, reference);
      return plain ? { ...source, plain } : source;
    });
    const sorter = block.api_key === undefined ? deps.sorter : undefined;
    if (sorter && shown === today) await sorter.fresh();
    const sorting = shown === today ? (deps.sorting?.() ?? null) : null;
    return reply.send(withPages(deps, {
      day: shown,
      today,
      readOnly: shown !== today,
      openModes,
      reference,
      nextRunAt: nextRunAt(block.hour, block.timezone, now()),
      enabled: block.enabled,
      running: deps.runner.status.running,
      queued: deps.runner.status.queued ?? false,
      sources,
      // Card PA1: only while it lasts.
      ...(sorting ? { sorting } : {}),
      // Card NU8: only where the block names no key; a page with one is told nothing of it.
      ...(sorter ? { sorter: { ...sorter.status(), ...turnsOf(deps.turnsADay?.() ?? block.sources.length + 1) } } : {}),
      ...(deps.onePage ? { onePage: onePageView(deps.files.readOnePage<OnePage>(shown), sources, deps.onePage.busy) } : {}),
    }));
  });

  /**
   * The owner's order for the sources, display only: GET answers the order
   * in force; PUT takes `{ "order": [ids…] }`, each a source the block has and
   * none twice, and saves it. A source left out keeps its place after the
   * named ones, in the block's order.
   */
  app.get(`${base}/order`, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    const { deps, block } = found;
    return reply.send(withPages(deps, { order: inOrder(block.sources, deps.store.frontPageOrder()).map((source) => source.id) }));
  });

  app.put(`${base}/order`, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    const { deps, block } = found;
    const order = ((request.body ?? {}) as { order?: unknown }).order;
    const known = new Set(block.sources.map((source) => source.id));
    if (!Array.isArray(order) || !order.every((id) => typeof id === "string" && known.has(id)) || new Set(order).size !== order.length) {
      return reply.code(400).send({
        error: "bad_request",
        message: `"order" must list sources, each once, from ${[...known].join(", ")}`,
      });
    }
    deps.store.setFrontPageOrder(order as string[]);
    return reply.send(withPages(deps, { order: inOrder(block.sources, order as string[]).map((source) => source.id) }));
  });

  /**
   * The calendar, M31: per day with any output, the stories kept across the
   * sources and how many were new against each source's read before. Read
   * from the files and the index each time; `from`/`to` default to a year
   * back from today.
   */
  app.get(`${base}/calendar`, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    const { deps, block, now } = found;
    const today = dayIn(block.timezone, now());
    const query = (request.query ?? {}) as { from?: unknown; to?: unknown };
    for (const [key, value] of Object.entries(query)) {
      if ((key === "from" || key === "to") && (typeof value !== "string" || !DAY.test(value))) {
        return reply.code(400).send({ error: "bad_request", message: `"${key}" must be a date, YYYY-MM-DD` });
      }
    }
    let defaultFrom = today;
    for (let i = 0; i < 371; i++) defaultFrom = dayBefore(defaultFrom);
    const from = (query.from as string | undefined) ?? defaultFrom;
    const to = (query.to as string | undefined) ?? today;
    return reply.send(withPages(deps, { from, to, today, days: calendarDays(deps, block.sources.map((s) => s.id), from, to) }));
  });

  /**
   * The one page made again now, from today's outputs as they stand: 202, and
   * the page shows it at its next load. 409 while it or a run is going (a run
   * makes it again when it ends); 404 on a page that has none.
   */
  app.post(`${base}/one-page`, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    const { deps, block } = found;
    if (!deps.onePage) return reply.code(404).send({ error: "not_found", message: "this page has no one page; the front page does" });
    if (!block.enabled) return reply.code(409).send({ error: "not_enabled", message: "front_page.enabled is false, so nothing is made" });
    const status = deps.runner.status;
    if (deps.onePage.busy || status.running || status.queued) {
      return reply.code(409).send({ error: "busy", message: "the one page or a run is being made; a run makes the one page again when it ends" });
    }
    void deps.onePage.build("refresh");
    return reply.code(202).send(withPages(deps, { started: true }));
  });

  /**
   * Card NU8: the person's yes to sorting with the programs the page showed them: 202, and the first run begins. For a block that names no key; the
   * page asks once, and nothing is read or sent before. `models` is what the page showed for each: one whose model changed since isn't agreed to.
   * `plain` is their other answer: the headlines unsorted, read now and at each daily run, and sent to no program.
   */
  app.post(`${base}/sorter`, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    const { deps, block } = found;
    if (block.api_key !== undefined || !deps.sorter) return reply.code(404).send({ error: "not_found", message: "the settings name a key for the model, so there is nothing to agree to" });
    const body = request.body as { programs?: unknown; models?: unknown; stop?: unknown; plain?: unknown } | null | undefined;
    if (body?.stop === true) {
      deps.sorter.withdraw();
      return reply.send(withPages(deps, { stopped: true }));
    }
    if (body?.plain === true) {
      deps.sorter.showPlain();
      if (block.enabled) void deps.runner.runAll("refresh", undefined, true);
      return reply.code(202).send(withPages(deps, { started: block.enabled }));
    }
    const programs = body?.programs;
    if (!Array.isArray(programs) || programs.length === 0 || !programs.every((p) => typeof p === "string")) {
      return reply.code(400).send({ error: "bad_request", message: "\"programs\" is the list of the programs the page named" });
    }
    const models = body?.models ?? {};
    if (typeof models !== "object" || Array.isArray(models)) return reply.code(400).send({ error: "bad_request", message: "\"models\" is the model the page named for each program" });
    if (!deps.sorter.agree(programs as string[], models as Record<string, unknown>)) return reply.code(409).send({ error: "not_ready", message: "none of these programs can sort just now; load the page again" });
    // A yes given again on a day that is sorted already pays for nothing twice.
    if (block.enabled) void deps.runner.runAll("refresh", undefined, true);
    return reply.code(202).send(withPages(deps, { started: block.enabled }));
  });

  app.get(`${base}/status`, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    return reply.send(withPages(found.deps, found.deps.runner.status));
  });

  app.post(`${base}/refresh`, async (request, reply) => {
    const found = resolve(request);
    if (!found) return missing(request, reply);
    const { deps, block } = found;
    /**
     * `{ "source": "<id>" }` re-reads one source rather than all of them: after
     * a fix to one publication, the other six need not be woken and read again.
     */
    const body = (request.body ?? {}) as { source?: unknown };
    const only = body.source;
    if (only !== undefined && (typeof only !== "string" || !block.sources.some((s) => s.id === only))) {
      return reply.code(400).send({
        error: "bad_request",
        message: `"source" must be one of ${block.sources.map((s) => s.id).join(", ")}`,
      });
    }
    // Card NR1: a source that refuses this machine is not read from it, a press of Refresh included; the run, were it started, would only pass it over.
    if (typeof only === "string" && block.sources.find((s) => s.id === only)?.refuses_here === true) {
      return reply.code(409).send({ error: "refuses_here", message: deps.runner.refusalNote?.({ refuses_here: true }, null) ?? "this site does not let this machine in, so it is not read here" });
    }
    if (!block.enabled) {
      const which = request.url.startsWith("/api/front") ? "front_page.enabled is false" : "the page is not enabled";
      return reply.code(409).send({ error: "not_enabled", message: `${which}, so nothing is read` });
    }
    const sorter = block.api_key === undefined ? deps.sorter?.status() : undefined;
    if (sorter && !sorter.plain && (sorter.state !== "ready" || sorter.next !== null)) {
      return reply.code(409).send({ error: "nobody_sorts", message: sorter.next?.text ?? "the page asks first which program may sort the stories; answer it there" });
    }
    const status = deps.runner.status;
    if (status.running || status.queued) {
      return reply.code(409).send({ error: "busy", message: "a run is already going; it reads every source" });
    }
    // Another page's run holds the turn (plan 6ad784c): this one starts when it ends.
    const queued = deps.queue?.busy ?? false;
    // Not awaited: the run takes minutes, and the page follows it on /status.
    void deps.runner.runAll("refresh", only as string | undefined);
    return reply.code(202).send(withPages(deps, { started: true, ...(only === undefined ? {} : { source: only }), ...(queued ? { queued: true } : {}) }));
  });
}
