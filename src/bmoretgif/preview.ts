/**
 * Publish's preview, M40 phase 3 (plans 316f530 and its ruling, 25 October
 * 2026): the rendered PDF pages shown before anything is published, and the
 * very same artefact published after.
 *
 * The published PDF is Google's: the .docx uploaded to convert into a Google
 * Doc, then exported. A preview is that, made in a private Drive folder
 * (google.ts previewIssue), kept here as `<friday>/preview/<n>/preview.pdf`,
 * its pages as JPEGs (poppler's pdftoppm, about 1000 px wide), and
 * `meta.json`: the Doc's id, when, and the hash of the issue it was made
 * from. A preview is current while that hash still holds. Publish takes the
 * current preview, or makes one first, and publishes its doc and its very PDF
 * bytes (google.ts publishPreview): nothing is rendered again.
 *
 * Previews other than the newest that are over PREVIEW_KEEP_MS old are
 * deleted here, and their Docs trashed in Drive unless they were published.
 * So is any doc of the weekend's in the previews folder that no preview here
 * claims, as a preview that failed before its doc was trashed left (plan 99b79c6).
 */
import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { Previewed } from "./google.ts";

/** How long a preview other than the newest is kept. */
export const PREVIEW_KEEP_MS = 7 * 24 * 60 * 60_000;
/** A page's width, in pixels, as the page and the twin show it. */
export const PREVIEW_PAGE_WIDTH = 1000;

export interface PreviewMeta {
  friday: string;
  n: number;
  at: string;
  /** The preview's Google Doc, in the private previews folder until it is published. */
  docId: string;
  /** The issue it was made from: issue.json and the pictures it prints. */
  issueHash: string;
  pages: number;
  images: number;
  imagesDropped: number;
  imageBytes: number;
  /** The PDF's size and how it came (plan 99b79c6); absent on previews before 6 November 2026. */
  pdfBytes?: number;
  exported?: "export" | "link";
  /** What fitting the issue to the page did when the doc was built (plan d0d3afa); absent before. */
  descriptionsCut?: number;
  picturesCroppedAtPrint?: number;
  /** Of those, scaled instead, the cropper not giving them back (plan f27e411); absent before. */
  picturesScaledAtPrint?: number;
  /**
   * Each card's page, in print order (plan ef71ef8: Publish's pages filter by it). Null when the PDF's pages are not
   * the doc's (a card ran onto a second page), so no page is matched to the wrong card; absent before 6 November.
   */
  cards?: { page: number; id: string }[] | null;
  published: { at: string; docUrl: string; pdfUrl: string } | null;
}

export interface PreviewDeps {
  /** `<data>/bmoretgif`. */
  dir: string;
  google: {
    preview: (friday: string) => Promise<Previewed>;
    publish: (friday: string, preview: { docId: string; pdf: Buffer }) => Promise<{ docUrl: string; pdfUrl: string }>;
    trash: (docIds: readonly string[]) => Promise<void>;
    /** The weekend's preview docs in Drive's previews folder, not trashed (google.ts previewDocs). */
    docs?: (friday: string) => Promise<string[]>;
  };
  /** poppler's pdftoppm; found when absent (previewPages). */
  pdftoppm?: string;
  /** Injected in tests: the rasteriser's run. */
  run?: (bin: string, args: string[]) => Promise<void>;
  now?: () => Date;
}

const FRIDAY = /^\d{4}-\d{2}-\d{2}$/;

export const previewsDir = (dir: string, friday: string) => join(dir, friday, "preview");
export const previewDir = (dir: string, friday: string, n: number) => join(previewsDir(dir, friday), String(n));

/** A poppler tool: Homebrew's, else /usr/local's, else whatever PATH finds (the LaunchAgent's PATH is short; on Linux, /usr/bin's). */
export function popplerBin(tool: "pdftoppm" | "pdftotext" | "pdftohtml", exists: (path: string) => boolean = existsSync): string {
  for (const path of [`/opt/homebrew/bin/${tool}`, `/usr/local/bin/${tool}`]) if (exists(path)) return path;
  return tool;
}

/** poppler's pdftoppm, found as popplerBin finds it. */
export const pdftoppmBin = (): string => popplerBin("pdftoppm");

/**
 * What the issue is now: issue.json, and each printed picture's bytes. Null
 * without an issue. A picture that is gone counts as gone. `read` gives a file
 * the caller already holds; it throws, as a read does, where there is none.
 */
export function issueHash(dir: string, friday: string, read: (path: string) => Buffer = (path) => readFileSync(path)): string | null {
  if (!FRIDAY.test(friday)) return null;
  let text: string;
  try {
    text = read(join(dir, friday, "issue.json")).toString("utf8");
  } catch {
    return null;
  }
  const hash = createHash("sha256").update(text);
  let issue: { happenings?: { image?: { path?: unknown } | null }[] };
  try {
    issue = JSON.parse(text) as typeof issue;
  } catch {
    return hash.digest("hex").slice(0, 32);
  }
  for (const card of issue.happenings ?? []) {
    const path = card.image?.path;
    if (typeof path !== "string") continue;
    try {
      hash.update(read(isAbsolute(path) ? path : join(dir, friday, path)));
    } catch {
      hash.update(`gone:${path}`);
    }
  }
  return hash.digest("hex").slice(0, 32);
}

/** A weekend's previews, oldest first. */
export function previewsOf(dir: string, friday: string): PreviewMeta[] {
  if (!FRIDAY.test(friday)) return [];
  let names: string[];
  try {
    names = readdirSync(previewsDir(dir, friday)).filter((name) => /^[1-9]\d*$/.test(name));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      try {
        return JSON.parse(readFileSync(join(previewDir(dir, friday, Number(name)), "meta.json"), "utf8")) as PreviewMeta;
      } catch {
        return null;
      }
    })
    .filter((meta): meta is PreviewMeta => meta !== null)
    .sort((a, b) => a.n - b.n);
}

export const latestPreview = (dir: string, friday: string): PreviewMeta | null => previewsOf(dir, friday).at(-1) ?? null;

/** Whether a preview is of the issue as it is now. */
export const isCurrent = (dir: string, meta: PreviewMeta, read?: (path: string) => Buffer): boolean => meta.issueHash === issueHash(dir, meta.friday, read);

/** A preview page's file: page k (1-based) of preview n, or null. */
export function previewPagePath(dir: string, friday: string, n: number, k: number): string | null {
  if (!FRIDAY.test(friday) || !Number.isInteger(n) || n < 1 || !Number.isInteger(k) || k < 1 || k > 9999) return null;
  const path = join(previewDir(dir, friday, n), `page-${String(k).padStart(3, "0")}.jpg`);
  return existsSync(path) ? path : null;
}

const execFileAsync = promisify(execFile);
const runBin = async (bin: string, args: string[]) => {
  await execFileAsync(bin, args, { timeout: 5 * 60_000, maxBuffer: 1024 * 1024 });
};

/** The PDF's pages as JPEGs, `page-001.jpg` on (pdftoppm pads by the page count; renamed to three digits). */
export async function previewPages(pdf: string, into: string, deps: Pick<PreviewDeps, "pdftoppm" | "run"> = {}): Promise<number> {
  await (deps.run ?? runBin)(deps.pdftoppm ?? pdftoppmBin(), ["-jpeg", "-jpegopt", "quality=80", "-scale-to-x", String(PREVIEW_PAGE_WIDTH), "-scale-to-y", "-1", pdf, join(into, "page")]);
  const made = readdirSync(into)
    .map((name) => ({ name, k: Number(/^page-(\d+)\.jpg$/.exec(name)?.[1] ?? NaN) }))
    .filter((page) => Number.isInteger(page.k))
    .sort((a, b) => a.k - b.k);
  for (const page of made) {
    const name = `page-${String(page.k).padStart(3, "0")}.jpg`;
    if (name !== page.name) renameSync(join(into, page.name), join(into, name));
  }
  return made.length;
}

const writeMeta = (dir: string, meta: PreviewMeta) => writeFileSync(join(previewDir(dir, meta.friday, meta.n), "meta.json"), JSON.stringify(meta, null, 1), { mode: 0o600 });

/**
 * A preview of the weekend's issue: made in Drive, its PDF and pages kept
 * here; then the stale ones cleaned up. Throws when the weekend has no
 * issue, or Drive or the rasteriser fails (a half-made preview is removed).
 */
export function makePreview(deps: PreviewDeps, friday: string): Promise<{ meta: PreviewMeta; cleaned: number; orphans: number }> {
  const turn = making.then(() => makeOne(deps, friday));
  making = turn.catch(() => undefined);
  return turn;
}

/**
 * Previews are made one at a time, Publish's and Preview's alike (Publish is not held as a run): so two never take
 * the same number, and a clean-up never meets a doc another is still making (plan 99b79c6).
 */
let making: Promise<unknown> = Promise.resolve();

async function makeOne(deps: PreviewDeps, friday: string): Promise<{ meta: PreviewMeta; cleaned: number; orphans: number }> {
  const now = (deps.now ?? (() => new Date()))();
  const hash = issueHash(deps.dir, friday);
  if (!hash) throw new Error(`there is no issue of ${friday} to preview`);
  const n = (latestPreview(deps.dir, friday)?.n ?? 0) + 1;
  const previewed = await deps.google.preview(friday);
  const into = previewDir(deps.dir, friday, n);
  mkdirSync(into, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(join(into, "preview.pdf"), previewed.pdf, { mode: 0o600 });
    const pages = await previewPages(join(into, "preview.pdf"), into, deps);
    if (pages === 0) throw new Error("the preview's PDF has no pages");
    const meta: PreviewMeta = {
      friday,
      n,
      at: now.toISOString(),
      docId: previewed.docId,
      issueHash: hash,
      pages,
      images: previewed.images,
      imagesDropped: previewed.imagesDropped,
      imageBytes: previewed.imageBytes,
      pdfBytes: previewed.pdfBytes,
      exported: previewed.exported,
      descriptionsCut: previewed.descriptionsCut,
      picturesCroppedAtPrint: previewed.picturesCroppedAtPrint,
      picturesScaledAtPrint: previewed.picturesScaledAtPrint,
      cards: pages === previewed.printedPages ? previewed.cards : null,
      published: null,
    };
    writeMeta(deps.dir, meta);
    const cleaned = await cleanPreviews(deps, friday, n, now);
    return { meta, cleaned, orphans: await trashOrphans(deps, friday) };
  } catch (error) {
    rmSync(into, { recursive: true, force: true });
    await deps.google.trash([previewed.docId]).catch(() => undefined);
    throw error;
  }
}

/** Previews other than the newest, over PREVIEW_KEEP_MS old: deleted here, their unpublished Docs trashed. How many. */
async function cleanPreviews(deps: PreviewDeps, friday: string, newest: number, now: Date): Promise<number> {
  const stale = previewsOf(deps.dir, friday).filter((meta) => meta.n !== newest && now.getTime() - Date.parse(meta.at) > PREVIEW_KEEP_MS);
  if (stale.length === 0) return 0;
  await deps.google.trash(stale.filter((meta) => !meta.published).map((meta) => meta.docId)).catch(() => undefined);
  for (const meta of stale) rmSync(previewDir(deps.dir, friday, meta.n), { recursive: true, force: true });
  return stale.length;
}

/**
 * The weekend's preview docs in Drive that no preview here claims, trashed (never deleted). How many. A published
 * preview's doc has left the previews folder under the published title, so it is never among them.
 */
async function trashOrphans(deps: PreviewDeps, friday: string): Promise<number> {
  if (!deps.google.docs) return 0;
  const claimed = new Set(previewsOf(deps.dir, friday).map((meta) => meta.docId));
  const orphans = (await deps.google.docs(friday).catch(() => [])).filter((id) => !claimed.has(id));
  if (orphans.length === 0) return 0;
  try {
    await deps.google.trash(orphans);
  } catch {
    return 0;
  }
  return orphans.length;
}

/**
 * Publish (plan 316f530): the current preview, or a new one made first when
 * there is none (or the newest was published already, or is of an issue
 * since changed), published byte for byte: its doc moved, its very PDF.
 */
export async function publishThroughPreview(deps: PreviewDeps, friday: string): Promise<{ meta: PreviewMeta; published: { docUrl: string; pdfUrl: string }; madePreview: boolean }> {
  const latest = latestPreview(deps.dir, friday);
  const usable = latest && !latest.published && isCurrent(deps.dir, latest) ? latest : null;
  const meta = usable ?? (await makePreview(deps, friday)).meta;
  const pdf = readFileSync(join(previewDir(deps.dir, friday, meta.n), "preview.pdf"));
  const published = await deps.google.publish(friday, { docId: meta.docId, pdf });
  const done: PreviewMeta = { ...meta, published: { at: (deps.now ?? (() => new Date()))().toISOString(), ...published } };
  writeMeta(deps.dir, done);
  return { meta: done, published, madePreview: usable === null };
}
