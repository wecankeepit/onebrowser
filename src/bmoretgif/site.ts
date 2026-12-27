/**
 * The public site's data, plan 359c0b6 (28 October 2026): what the public
 * hero site (hosting/tgif/, worker two's page) reads, kept in
 * `<data>/bmoretgif/site/` and copied into the site at deploy.
 *
 *   index.json                    every issue, newest first (docs/api.md has the shape)
 *   feed.xml                      an Atom feed, one entry per issue, its PDF the enclosure
 *   thumbs/YYYYMMDD.jpg           each issue's first page, THUMB_WIDTH wide
 *   pages/YYYYMMDD/page-NNN.jpg   the latest issue's pages, its preview's own
 *   pdfs.json                     each issue's PDF link as the public folder listed it
 *   YYYY-MM-DD/issue.json         a published issue's own page's data, the public subset (plan 5c7455f)
 *   YYYY-MM-DD/pages/page-NNN.jpg its published preview's pages
 *
 * The 75 hand-made issues come from the archive texts (archive.ts
 * overviewOf), their quotes from `archive/quotes.json` when it is there (the
 * manager's, read from the Group's posts); an issue the daemon published, from its issue.json and its
 * published preview. Its thumbnail is drawn from the preview's PDF, the
 * archive's from the public folder's PDFs (google.ts archivePdfs, the
 * backfill), each downloaded, drawn and dropped. One job at a time: a publish
 * waits for a backfill.
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { RecordedEvent } from "../registry/index.ts";
import { archiveQuotes, fridayOfFile, overviewOf, type ArchiveCounts } from "./archive.ts";
import { withCoords, withStarts } from "./fill.ts";
import { localPath, readIcons, type ArchivePdf, type IssueFile } from "./google.ts";
import { DEFAULT_SITE_NAME, issueTitle, type SiteNames } from "./names.ts";
import type { IssueStanding } from "./issue.ts";
import { imageSize } from "./image-size.ts";
import { isCurrent, pdftoppmBin, previewDir, previewsOf, type PreviewMeta } from "./preview.ts";

/** A thumbnail's width, in pixels: the archive grid's. */
export const THUMB_WIDTH = 400;

export interface SiteIssue {
  friday: string;
  name: string;
  from: "archive" | "published";
  pdf: string | null;
  thumb: { src: string; width: number; height: number } | null;
  pages: string[] | null;
  counts: ArchiveCounts;
  quote: string | null;
  sources: string[];
  /** Its own page on the public site, "/YYYY-MM-DD" (plan 5c7455f), once that page's data is written; absent before. */
  page?: string;
  /**
   * A published issue's standing happenings (plan d0d3afa: on the public page, never in the PDF), from its
   * issue.json's standing rows in their order; absent for an issue without them, and for the archive's.
   */
  standing?: SiteStanding[];
}

export interface SiteStanding {
  title: string;
  /** Its venue, as the row names it; null without one. */
  place: string | null;
  /** How often ("weekly Mon and Fri 7p"); null without words. */
  repeat: string | null;
  /** Its first http(s) link; null without one. */
  url: string | null;
}

export interface SiteIndex {
  version: 1;
  updated: string;
  latest: string | null;
  issues: SiteIssue[];
  /** The join button's address, where the config names one. */
  join?: string;
}

export interface SiteDeps {
  /** `<data>/bmoretgif`: the archive texts, the Friday folders, and `site/`. */
  dir: string;
  record: (event: RecordedEvent) => void;
  /** Where the site is read (the block's `site.origin`): the feed's links are absolute against it. Empty where the config names none, and no feed is written. */
  origin: () => string;
  /** The issues' name and the join button's address (the block's `site`). */
  names?: () => Pick<SiteNames, "name" | "join">;
  /** The block's sources, id to label: an archive issue's sources are said by their labels where an id is known. */
  labels?: () => ReadonlyMap<string, string>;
  /** The public folder's PDFs, those wanted downloaded (google.ts archivePdfs). */
  archivePdfs: (wanted: (pdf: ArchivePdf) => boolean, take: (pdf: ArchivePdf, bytes: Buffer) => Promise<void>) => Promise<ArchivePdf[]>;
  /** poppler's pdftoppm; found when absent. */
  pdftoppm?: string;
  /** Injected in tests: the rasteriser's run. */
  run?: (bin: string, args: string[]) => Promise<void>;
  now?: () => Date;
}

const FRIDAY = /^\d{4}-\d{2}-\d{2}$/;
const compact = (friday: string) => friday.replace(/-/g, "");
export const siteDir = (dir: string) => join(dir, "site");
const thumbPath = (dir: string, friday: string) => join(siteDir(dir), "thumbs", `${compact(friday)}.jpg`);

/** The files the site serves, by their path in it: nothing else is answered. */
export const SITE_FILE = /^(index\.json|feed\.xml|thumbs\/\d{8}\.jpg|pages\/\d{8}\/page-\d{3}\.jpg|\d{4}-\d{2}-\d{2}\/(issue\.json|pages\/page-\d{3}\.jpg))$/;

/** A site file on disk, or null: only a path SITE_FILE allows. */
export function siteFilePath(dir: string, path: string): string | null {
  if (!SITE_FILE.test(path)) return null;
  const file = join(siteDir(dir), path);
  return existsSync(file) ? file : null;
}

/** "73 one-weekend happenings, 3 multi-weekend, 1 sold out, 56 standing, 7 upcoming": the sections an issue had. */
export function overviewLine(counts: ArchiveCounts): string {
  const parts: string[] = [];
  if (counts.oneWeekend !== null) parts.push(`${counts.oneWeekend} one-weekend happening${counts.oneWeekend === 1 ? "" : "s"}`);
  if (counts.multiWeekend !== null) parts.push(`${counts.multiWeekend} multi-weekend`);
  if (counts.soldOut !== null) parts.push(`${counts.soldOut} sold out`);
  if (counts.standing !== null) parts.push(`${counts.standing} standing`);
  if (counts.upcoming !== null) parts.push(`${counts.upcoming} upcoming`);
  return parts.join(", ");
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** A file put in place whole: written beside, then renamed over. */
function writeWhole(path: string, body: string | Buffer): void {
  const part = `${path}.part`;
  writeFileSync(part, body, { mode: 0o644 });
  renameSync(part, path);
}

/** The published preview of each weekend the daemon published, its newest. */
function publishedPreviews(dir: string): PreviewMeta[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => FRIDAY.test(name));
  } catch {
    return [];
  }
  return names.flatMap((friday) => {
    const published = previewsOf(dir, friday).filter((meta) => meta.published);
    return published.length > 0 ? [published.at(-1)!] : [];
  });
}

/** A published issue's counts, by its happenings' sections; it has no standing or upcoming section. */
function publishedCounts(issue: IssueFile | null): ArchiveCounts {
  const happenings = issue?.happenings ?? [];
  const inSection = (section: string) => happenings.filter((h) => h.section === section).length;
  return { oneWeekend: inSection("one-weekend"), multiWeekend: inSection("multi-weekend"), soldOut: inSection("sold-out"), standing: null, upcoming: null };
}

/** An issue's standing rows as the public page lists them: each with a title, the rest only when it is said. */
export function standingOf(rows: readonly Partial<IssueStanding>[] | undefined): SiteStanding[] {
  const said = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return (rows ?? []).flatMap((row) => {
    const title = said(row?.title);
    if (!title) return [];
    const url = (Array.isArray(row.links) ? row.links : []).find((link) => typeof link === "string" && /^https?:\/\//i.test(link)) ?? null;
    return [{ title, place: said(row.venue), repeat: said(row.words), url }];
  });
}

/** A published issue's own page's data (plan 5c7455f): the public subset only, written to `site/<friday>/issue.json`. */
export interface PublicIssue {
  friday: string;
  weekend: { fri: string; sat: string; sun: string };
  /** The published Drive PDF's link. */
  pdf: string;
  /** Each page image of the published preview, its src relative to the issue's folder, and the card it prints. */
  pages: { n: number; src: string; card: string | null }[];
  cards: { id: string; title: string; sources: string[]; starts: string[]; coords: { lat: number; lng: number } | null }[];
  sources: { id: string; label: string; icon: string | null }[];
  standing: { title: string; place: string | null; repeat: string | null; url: string | null; starts: string[]; coords: { lat: number; lng: number } | null }[];
}

/** The places GET's fill reads (fill.ts withCoords): every stored place with coordinates. */
type Places = Parameters<typeof withCoords>[1];

/**
 * Whether a weekend's issue can go on the web (plan 5c7455f): its newest published preview, still of the issue as it
 * is now; else what is missing, as the POST's 409 says it.
 */
export function webReady(dir: string, friday: string): { meta: PreviewMeta } | { missing: string } {
  const meta = previewsOf(dir, friday).filter((preview) => preview.published).at(-1);
  if (!meta?.published) return { missing: `the issue of ${friday} is not published to Drive` };
  if (!isCurrent(dir, meta)) return { missing: `the issue of ${friday} has changed since it was published; publish it to Drive again` };
  return { meta };
}

const https = (url: unknown): url is string => typeof url === "string" && /^https:\/\//i.test(url);
const coordsOf = (value: unknown): { lat: number; lng: number } | null => {
  const at = value as { lat?: unknown; lng?: unknown } | null;
  return at && Number.isFinite(at.lat) && Number.isFinite(at.lng) ? { lat: at.lat as number, lng: at.lng as number } : null;
};

/**
 * The public subset of a published issue (plan 5c7455f), from its issue.json and its published preview: every card of
 * every section with its starts and coords (filled as GET fills them), its pages with the card each prints (the whole
 * set, card null, when the preview has no cards), the sources with their icons, and the standing rows with an https
 * link only. Nothing else of the issue: no paths, flags, notes, edits, excluded list or registry ids.
 */
export function publicIssue(dir: string, friday: string, meta: PreviewMeta, places: Places): PublicIssue {
  type Card = { id?: string; title?: string; sources?: string[]; starts?: unknown; coords?: unknown };
  type Row = { title?: string; venue?: string | null; words?: string; links?: unknown[]; starts?: unknown; coords?: unknown };
  const read = readJson<IssueFile & { weekend?: { fri?: string; sat?: string; sun?: string }; standing?: Row[] }>(join(dir, friday, "issue.json"));
  if (!read) throw new Error(`there is no issue of ${friday}`);
  const filled = withCoords(withStarts(read, friday), places) as typeof read & { happenings?: Card[]; standing?: Row[] };
  const day = (n: number) => new Date(Date.parse(`${friday}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
  const printed = new Map((meta.cards ?? []).map((card) => [card.page, card.id]));
  const icons = readIcons(dir, read);
  const issue: PublicIssue = {
    friday,
    weekend: { fri: read.weekend?.fri ?? friday, sat: read.weekend?.sat ?? day(1), sun: read.weekend?.sun ?? day(2) },
    pdf: meta.published!.pdfUrl,
    pages: readdirSync(previewDir(dir, friday, meta.n))
      .map((name) => Number(/^page-(\d{3})\.jpg$/.exec(name)?.[1] ?? NaN))
      .filter((n) => Number.isInteger(n))
      .sort((a, b) => a - b)
      .map((n) => ({ n, src: `pages/page-${String(n).padStart(3, "0")}.jpg`, card: printed.get(n) ?? null })),
    cards: (filled.happenings ?? []).map((card) => ({ id: card.id ?? "", title: card.title ?? "", sources: strings(card.sources), starts: strings(card.starts), coords: coordsOf(card.coords) })),
    sources: (read.sources ?? []).map((source) => ({ id: source.id ?? "", label: source.label || source.id || "", icon: icons[source.id ?? ""] ? `data:image/png;base64,${icons[source.id ?? ""]!.toString("base64")}` : null })),
    standing: (filled.standing ?? [])
      .filter((row) => typeof row.title === "string" && row.title.trim())
      .map((row) => ({
        title: row.title!.trim(),
        place: typeof row.venue === "string" && row.venue.trim() ? row.venue.trim() : null,
        repeat: typeof row.words === "string" && row.words.trim() ? row.words.trim() : null,
        url: (row.links ?? []).find(https) ?? null,
        starts: strings(row.starts),
        coords: coordsOf(row.coords),
      })),
  };
  // And whatever field comes next: a string naming this machine's folders stops it here.
  const local = localPath(issue, [dir, join(dir, friday), homedir()], "public issue");
  if (local) throw new Error(`the public issue of ${friday} would hold a local path, at ${local}`);
  return issue;
}

/**
 * A published issue's own page's files (plan 5c7455f): `site/<friday>/issue.json` and its published preview's pages
 * at `site/<friday>/pages/`, put in place whole (written beside, then renamed over the last). Throws with what is
 * missing when the issue is not ready for the web.
 */
export function writeIssueSite(dir: string, friday: string, places: Places): { pages: number; cards: number; cardPages: number; standing: number } {
  const ready = webReady(dir, friday);
  if ("missing" in ready) throw new Error(ready.missing);
  const issue = publicIssue(dir, friday, ready.meta, places);
  const into = join(siteDir(dir), friday);
  const part = `${into}.part`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(join(part, "pages"), { recursive: true });
  for (const page of issue.pages) copyFileSync(join(previewDir(dir, friday, ready.meta.n), `page-${String(page.n).padStart(3, "0")}.jpg`), join(part, page.src));
  writeFileSync(join(part, "issue.json"), `${JSON.stringify(issue, null, 1)}\n`, { mode: 0o644 });
  rmSync(into, { recursive: true, force: true });
  renameSync(part, into);
  return { pages: issue.pages.length, cards: issue.cards.length, cardPages: issue.pages.filter((page) => page.card).length, standing: issue.standing.length };
}

function thumbOf(dir: string, friday: string): SiteIssue["thumb"] {
  try {
    const size = imageSize(readFileSync(thumbPath(dir, friday)));
    return size ? { src: `thumbs/${compact(friday)}.jpg`, width: size.width, height: size.height } : null;
  } catch {
    return null;
  }
}

function pagesOf(dir: string, friday: string): string[] | null {
  try {
    const names = readdirSync(join(siteDir(dir), "pages", compact(friday))).filter((name) => /^page-\d{3}\.jpg$/.test(name)).sort();
    return names.length > 0 ? names.map((name) => `pages/${compact(friday)}/${name}`) : null;
  } catch {
    return null;
  }
}

/**
 * A source as an archive issue wrote it, said by its label where the block knows its id: the name as written
 * ("bmoreart"), without its domain's ending ("thebaltimorebanner.com"), without its dots ("baltimore.org" is
 * baltimoreorg), or its first part ("baltshowplace.tumblr.com"); otherwise as written.
 */
export function sourceLabel(written: string, labels: ReadonlyMap<string, string>): string {
  const name = written.toLowerCase().replace(/^www\./, "");
  for (const id of [name, name.replace(/\.[a-z]+$/, ""), name.replace(/\./g, ""), name.split(".")[0]!]) {
    const label = labels.get(id);
    if (label) return label;
  }
  return written;
}

/** The index as the files on disk give it now: nothing is drawn or fetched. */
export function buildIndex(dir: string, now: Date = new Date(), labels: ReadonlyMap<string, string> = new Map(), called: Pick<SiteNames, "name" | "join"> = { name: DEFAULT_SITE_NAME }): SiteIndex {
  const pdfs = readJson<Record<string, string>>(join(siteDir(dir), "pdfs.json")) ?? {};
  const quotes = archiveQuotes(join(dir, "archive"));
  const issues = new Map<string, SiteIssue>();
  let names: string[] = [];
  try {
    names = readdirSync(join(dir, "archive"));
  } catch {
    // No archive: the published issues alone.
  }
  for (const name of names) {
    const friday = fridayOfFile(name);
    if (!friday) continue;
    const overview = overviewOf(readFileSync(join(dir, "archive", name), "utf8"), friday);
    issues.set(friday, {
      friday,
      name: issueTitle(called.name, friday),
      from: "archive",
      pdf: pdfs[friday] ?? null,
      thumb: null,
      pages: null,
      counts: overview.counts,
      quote: quotes[friday] ?? null,
      sources: [...new Set(overview.sources.map((source) => sourceLabel(source, labels)))],
    });
  }
  for (const meta of publishedPreviews(dir)) {
    const issue = readJson<IssueFile & { standing?: Partial<IssueStanding>[] }>(join(dir, meta.friday, "issue.json"));
    const standing = standingOf(issue?.standing);
    issues.set(meta.friday, {
      friday: meta.friday,
      name: issueTitle(called.name, meta.friday),
      from: "published",
      pdf: meta.published?.pdfUrl ?? pdfs[meta.friday] ?? null,
      thumb: null,
      pages: null,
      counts: publishedCounts(issue),
      quote: quotes[meta.friday] ?? null,
      sources: (issue?.sources ?? []).map((source) => source.label || source.id || "").filter(Boolean),
      ...(standing.length > 0 ? { standing } : {}),
    });
  }
  // An issue the public folder has a PDF of and the archive no text for (2024-11-29): carried from its PDF alone.
  for (const [friday, link] of Object.entries(pdfs)) {
    if (issues.has(friday) || !FRIDAY.test(friday)) continue;
    const none = { oneWeekend: null, multiWeekend: null, soldOut: null, standing: null, upcoming: null };
    issues.set(friday, { friday, name: issueTitle(called.name, friday), from: "archive", pdf: link, thumb: null, pages: null, counts: none, quote: quotes[friday] ?? null, sources: [] });
  }
  const ordered = [...issues.values()].sort((a, b) => b.friday.localeCompare(a.friday));
  for (const issue of ordered) {
    issue.thumb = thumbOf(dir, issue.friday);
    if (existsSync(join(siteDir(dir), issue.friday, "issue.json"))) issue.page = `/${issue.friday}`;
  }
  const latest = ordered[0]?.friday ?? null;
  if (latest) ordered[0]!.pages = pagesOf(dir, latest);
  return { version: 1, updated: now.toISOString(), latest, issues: ordered, ...(called.join ? { join: called.join } : {}) };
}

const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The Atom feed: one entry per issue, newest first; its PDF the enclosure, its
 * overview the summary. Its ids are tags, so they hold when the origin moves:
 * `authority` is the issues' name where that is a domain, else the origin's host.
 */
export function feedXml(index: SiteIndex, origin: string, publishedAt: (friday: string) => string | null = () => null, name: string = DEFAULT_SITE_NAME): string {
  const updatedOf = (friday: string) => publishedAt(friday) ?? `${friday}T12:00:00Z`;
  const authority = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(name) ? name.toLowerCase() : new URL(origin).host;
  const entries = index.issues.map((issue) => {
    const alternate = issue.pdf ?? `${origin}/#${compact(issue.friday)}`;
    return [
      "  <entry>",
      `    <title>${xml(issue.name)}</title>`,
      `    <id>tag:${authority},2024:${compact(issue.friday)}</id>`,
      `    <updated>${updatedOf(issue.friday)}</updated>`,
      `    <link rel="alternate" href="${xml(alternate)}"/>`,
      ...(issue.pdf ? [`    <link rel="enclosure" type="application/pdf" href="${xml(issue.pdf)}"/>`] : []),
      `    <summary>${xml(overviewLine(issue.counts))}</summary>`,
      "  </entry>",
    ].join("\n");
  });
  const newest = index.issues[0];
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    "  <title>bmoreTGIF</title>",
    "  <subtitle>happiness rhymes with happening</subtitle>",
    `  <id>tag:${authority},2024:feed</id>`,
    `  <link rel="self" type="application/atom+xml" href="${xml(origin)}/feed.xml"/>`,
    `  <link rel="alternate" type="text/html" href="${xml(origin)}/"/>`,
    `  <updated>${newest ? updatedOf(newest.friday) : index.updated}</updated>`,
    "  <author><name>bmoreTGIF</name></author>",
    ...entries,
    "</feed>",
    "",
  ].join("\n");
}

const execFileAsync = promisify(execFile);
const runBin = async (bin: string, args: string[]) => {
  await execFileAsync(bin, args, { timeout: 2 * 60_000, maxBuffer: 1024 * 1024 });
};

/** A PDF's first page as `thumbs/YYYYMMDD.jpg`, THUMB_WIDTH wide, put in place whole. */
export async function drawThumb(deps: Pick<SiteDeps, "dir" | "pdftoppm" | "run">, pdf: string, friday: string): Promise<void> {
  const thumbs = join(siteDir(deps.dir), "thumbs");
  mkdirSync(thumbs, { recursive: true });
  const base = join(thumbs, `.${compact(friday)}.part`);
  await (deps.run ?? runBin)(deps.pdftoppm ?? pdftoppmBin(), ["-jpeg", "-jpegopt", "quality=80", "-f", "1", "-l", "1", "-singlefile", "-scale-to-x", String(THUMB_WIDTH), "-scale-to-y", "-1", pdf, base]);
  if (!existsSync(`${base}.jpg`)) throw new Error(`pdftoppm drew no first page of ${compact(friday)}`);
  renameSync(`${base}.jpg`, thumbPath(deps.dir, friday));
}

export interface SiteOutcome {
  issues: number;
  thumbs: number;
  pages: number;
  latest: string | null;
}

export interface BackfillOutcome extends SiteOutcome {
  listed: number;
  drawn: number;
  failed: number;
  firstFailure: string | null;
}

export interface Site {
  /** The index on disk, or built now from the files when none is written yet. */
  index(): SiteIndex;
  /** After a publish: its thumbnail and pages, then the index and feed. Never throws; a failure is an event. */
  published(friday: string): Promise<void>;
  /** Once: the public folder's PDFs listed and those without a thumbnail drawn, then the index and feed. */
  backfill(): Promise<BackfillOutcome>;
  /**
   * A published issue's own page's files (plan 5c7455f), then the index (its `page`) and feed. Throws with what is
   * missing when the issue is not ready for the web; the deploy is the caller's.
   */
  web(friday: string, places: Places): Promise<ReturnType<typeof writeIssueSite>>;
  readonly busy: boolean;
}

export function createSite(deps: SiteDeps): Site {
  const now = () => (deps.now ?? (() => new Date()))();
  const labels = () => deps.labels?.() ?? new Map<string, string>();
  const called = () => deps.names?.() ?? { name: DEFAULT_SITE_NAME };
  let queue: Promise<unknown> = Promise.resolve();
  let running = 0;
  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    running += 1;
    const next = queue.then(job, job).finally(() => (running -= 1));
    queue = next.catch(() => undefined);
    return next;
  };

  /**
   * Each published issue's thumbnail, from its preview's PDF, where it has none;
   * the latest issue's pages, copied from its preview, and no other's kept; then
   * the index and feed, each put in place whole.
   */
  const refresh = async (): Promise<SiteOutcome> => {
    const site = siteDir(deps.dir);
    mkdirSync(site, { recursive: true });
    const published = publishedPreviews(deps.dir);
    for (const meta of published) {
      if (existsSync(thumbPath(deps.dir, meta.friday))) continue;
      await drawThumb(deps, join(previewDir(deps.dir, meta.friday, meta.n), "preview.pdf"), meta.friday);
    }
    const latest = buildIndex(deps.dir, now(), labels(), called()).latest;
    const pagesRoot = join(site, "pages");
    const latestMeta = published.find((meta) => meta.friday === latest);
    if (latestMeta && !pagesOf(deps.dir, latestMeta.friday)) {
      const into = join(pagesRoot, compact(latestMeta.friday));
      const part = `${into}.part`;
      rmSync(part, { recursive: true, force: true });
      mkdirSync(part, { recursive: true });
      const from = previewDir(deps.dir, latestMeta.friday, latestMeta.n);
      for (const name of readdirSync(from).filter((name) => /^page-\d{3}\.jpg$/.test(name))) copyFileSync(join(from, name), join(part, name));
      renameSync(part, into);
    }
    for (const name of existsSync(pagesRoot) ? readdirSync(pagesRoot) : []) {
      if (!latest || name !== compact(latest)) rmSync(join(pagesRoot, name), { recursive: true, force: true });
    }
    const index = buildIndex(deps.dir, now(), labels(), called());
    const publishedAt = new Map(published.map((meta) => [meta.friday, meta.published!.at]));
    writeWhole(join(site, "index.json"), `${JSON.stringify(index, null, 1)}\n`);
    // A feed's links are absolute: with no origin set there is none to write.
    if (deps.origin()) writeWhole(join(site, "feed.xml"), feedXml(index, deps.origin(), (friday) => publishedAt.get(friday) ?? null, called().name));
    return { issues: index.issues.length, thumbs: index.issues.filter((i) => i.thumb).length, pages: index.issues[0]?.pages?.length ?? 0, latest: index.latest };
  };

  const said = (why: string, outcome: SiteOutcome) =>
    `${why}: ${outcome.issues} issue(s), ${outcome.thumbs} thumbnail(s), ${outcome.pages} page(s) of the latest${outcome.latest ? ` (${outcome.latest})` : ""}`;

  return {
    index() {
      return readJson<SiteIndex>(join(siteDir(deps.dir), "index.json")) ?? buildIndex(deps.dir, now(), labels(), called());
    },
    published(friday) {
      return serial(async () => {
        try {
          const outcome = await refresh();
          deps.record({ level: "info", type: "bmoretgif.site_written", msg: said(`${friday} published`, outcome) });
        } catch (error) {
          deps.record({ level: "warn", type: "bmoretgif.failed", msg: `${friday} (public site): ${(error as Error).message}` });
        }
      });
    },
    web(friday, places) {
      return serial(async () => {
        const written = writeIssueSite(deps.dir, friday, places);
        await refresh();
        return written;
      });
    },
    backfill() {
      return serial(async () => {
        const site = siteDir(deps.dir);
        const tmp = join(site, "tmp");
        mkdirSync(tmp, { recursive: true });
        let drawn = 0;
        let failed = 0;
        let firstFailure: string | null = null;
        try {
          const listed = await deps.archivePdfs(
            (pdf) => !existsSync(thumbPath(deps.dir, pdf.friday)),
            async (pdf, bytes) => {
              const file = join(tmp, `${compact(pdf.friday)}.pdf`);
              try {
                writeFileSync(file, bytes, { mode: 0o600 });
                await drawThumb(deps, file, pdf.friday);
                drawn += 1;
              } catch (error) {
                failed += 1;
                firstFailure ??= `${pdf.friday}: ${(error as Error).message}`.slice(0, 300);
              } finally {
                rmSync(file, { force: true });
              }
            },
          );
          const pdfs = readJson<Record<string, string>>(join(site, "pdfs.json")) ?? {};
          for (const pdf of listed) pdfs[pdf.friday] = pdf.link;
          writeWhole(join(site, "pdfs.json"), `${JSON.stringify(pdfs, null, 1)}\n`);
          const outcome = { ...(await refresh()), listed: listed.length, drawn, failed, firstFailure };
          deps.record({
            level: failed > 0 ? "warn" : "info",
            type: "bmoretgif.site_written",
            msg: `${said("backfill", outcome)}; ${listed.length} PDF(s) listed, ${drawn} drawn` + (failed > 0 ? `, ${failed} failed (first: ${firstFailure})` : ""),
          });
          return outcome;
        } catch (error) {
          deps.record({ level: "warn", type: "bmoretgif.failed", msg: `backfill (public site): ${(error as Error).message}` });
          throw error;
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      });
    },
    get busy() {
      return running > 0;
    },
  };
}
