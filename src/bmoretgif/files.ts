/**
 * bmoreTGIF's files, M40: one folder per weekend, named by its Friday, under
 * the data directory — `<data>/bmoretgif/<friday>/<source>/capture.json`, and
 * the issue beside them (`issue.json`, the seam to the bridge). Owner-only, as
 * the front page's are: a capture can hold whatever a signed-in page showed.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "../paths.ts";
import type { FrontLink } from "../front-page/files.ts";
import type { Signature, TgifImage } from "./extract.ts";
import type { CalendarEvent } from "./ics.ts";
import type { BmoretgifKind } from "./sources.ts";
import type { ListingsFile } from "./listings.ts";
import type { Issue } from "./issue.ts";
import type { CardMaterial } from "./edits.ts";
import type { BmoretgifRepeat, BmoretgifRunHappening } from "../store/index.ts";

/** A run's canonical set as kept for a promote, and each card's entry in it (plan d4ec37c). */
export interface RegistryInput {
  set: BmoretgifRunHappening[];
  cards: { key: string; at: number }[];
  /** Plan c73c40a: the sources this make re-read and found covering the weekend, whose listings it replaces. */
  reread?: string[];
  /** 3eaf3eb, e4b7965: the record's standing rows this make sighted, their last_seen this Friday at the promote. */
  sighted?: number[];
  /** 845b880: the rules collation judged its standing rows by, each by its entry in `set`, saved at the promote. */
  repeats?: { at: number; repeat: Omit<BmoretgifRepeat, "happening_id" | "updated_at"> }[];
}

/**
 * A promoted make's check verdicts that left a card out, kept to be given again while their quote stands (the
 * manager's ruling on run 46: Extended Shop Hours and Off the Page flipped with the check's mood), and its titles,
 * kept over one that differs only in punctuation. `<friday>/verdicts.json`; a staged make's under its own folder.
 */
export interface KeptVerdicts {
  verdicts: KeptVerdict[];
  titles: string[];
}
export interface KeptVerdict {
  reason: "nothing-to-attend" | "wrong-day" | "standing";
  /** The material's own words it was given on, found again in a later make's material to give it again. */
  quote: string;
  detail: string;
  /** Its listings, each by its source and its title's key. */
  listings: { source: string; key: string }[];
}
import type { PagePicture } from "../consumers/googlong/fetch-page.ts";

/** A picture's file extension from its content type; null for a type the issue does not take. */
export function pictureExt(contentType: string): string | null {
  const type = contentType.toLowerCase().split(";")[0]!.trim();
  return ({ "image/jpeg": "jpg", "image/jpg": "jpg", "image/pjpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico" } as Record<string, string>)[type] ?? null;
}

/** One stored picture: which number on which page, and its file. */
export interface StoredPicture {
  n: number;
  url: string;
  file: string;
  contentType: string;
  bytes: number;
}

export const BMORETGIF_DIR = join(DATA_DIR, "bmoretgif");

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE = /^[a-z0-9][a-z0-9-]*$/;
/** A card key, as issue.ts happeningIds makes it (the store's BMORETGIF_CARD_KEY). */
const CARD_KEY = /^[a-z0-9-]{1,64}$/;
/** A model call's hash, sha-256 in hex. */
const OUTPUT_HASH = /^[0-9a-f]{64}$/;
/** What a bake's answers are named by, `openai-compatible.openai~gpt-6-luna` (plan cd0de70). */
const BAKE_SLUG = /^[a-z0-9][a-z0-9._~-]{0,119}$/;
/** A kept answer, its call, or a bake's answer to that call: what pruning walks. */
const OUTPUT_FILE = /^[0-9a-f]{64}(?:(?:\.call|\.bake\.[a-z0-9][a-z0-9._~-]{0,119})?\.json|\.bake\.[a-z0-9][a-z0-9._~-]{0,119}\.(?:png|jpg|webp))$/;
/** A bake's picture's extension, by its type (plan 8413cf9). */
const PICTURE_EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/**
 * A model call as kept beside its answer (plan cd0de70): what was asked, its
 * pictures by the hash of their bytes, each stored once under
 * `outputs/pictures/`. What a bake asks again.
 */
export interface KeptCall {
  kind: string;
  /** The stage that asked it, check, blurb or trailer, and the happening it was for (plans 0ff3058, 06d3738); null when not said. */
  stage: string | null;
  happening: string | null;
  system: string | null;
  user: string | null;
  prompt: string | null;
  schema: object | null;
  /** As worker two's scorer reads them (bake-score.ts). */
  pictures: { mimeType: string; sha256: string }[];
  /** A picture's image model and the frame it asked for (plan c12fd91), which its hash covers; absent on any other call. */
  model?: string;
  aspectRatio?: string;
}

/** The call a kept one was, its pictures read back: what callHash hashes. */
export type AskedCall = { system?: string; user?: string; prompt?: string; schema?: object; images?: { mimeType: string; base64: string }[]; stage?: string; happening?: string | null; model?: string; aspectRatio?: string };

/** A page read: a standing events page, or this weekend's article. */
export interface PageCapture {
  source: string;
  /** A newsletter's capture is its newest mail, an rss source's its weekend's posts, read as a page. */
  kind: Extract<BmoretgifKind, "page" | "article-list" | "newsletter" | "rss">;
  /** The configured seed. */
  url: string;
  /** The pages read to get here, in order, the last being the one captured. */
  hops: string[];
  finalUrl: string;
  title: string;
  capturedAt: string;
  text: string;
  links: FrontLink[];
  images: TgifImage[];
  bytes: number;
  truncated: boolean;
  signature: Signature;
  /** False when no page reached held dated listings; the capture is the best there was. */
  dated: boolean;
  /** A newsletter's tracker links unwrapped to their destinations, and those dropped for want of one (1da27e5 (a)). */
  trackers?: { resolved: number; failed: number };
  /**
   * Each page the locator read, in order, and how it went: read, with its signature, or not, with why (the manager's
   * ruling on run 46: Baltimore Brew's seed lost in 2 s for a reason kept nowhere). Absent before 30 October 2026, and
   * from a feed's or a newsletter's capture. A seed read that held no dated listings keeps its first SEED_TEXT_CHARS of
   * text as `text` (run 47: Code Collective's calendar read {links 10, dated 0}, its words, an error line or a
   * "Loading", kept nowhere).
   */
  tries?: ({ url: string; ok: true; signature: Signature; text?: string } | { url: string; ok: false; state: string; reason: string })[];
  /**
   * The captured page's declared icon, absolute (extract.ts `icon`), for collation's curator icon by the source's
   * newest capture (`latestCapture(source)?.icon`); null when the page declares none. Absent from a feed's or a
   * newsletter's capture, which read no page, and from captures before 30 October 2026.
   */
  icon?: string | null;
  /**
   * The source an article-list's article is credited to when it is another's, syndicated (plan 3b62f7a: run 52's
   * Fishbowl weekend article was BmoreArt's Picks column, bylined "BmoreArt Staff"): "bmoreartpicks". Absent for a
   * source's own article.
   */
  creditedTo?: string;
}

/** A public calendar's events in the weekend window. */
export interface CalendarCapture {
  source: string;
  /** A Google Calendar's ICS, a public ICS feed by its address, or a JSON event feed (json-feed.ts). */
  kind: "gcal" | "ics" | "json";
  url: string;
  capturedAt: string;
  events: CalendarEvent[];
  /**
   * A JSON feed's events its pre-filters dropped (json-feed.ts): outside the city, crawled from a host read elsewhere,
   * not ACTIVE, a span begun before the weekend ending at its Friday's first minute, no point and an address in another state.
   */
  dropped?: { outsideCity: number; readElsewhere: number; inactive: number; spanEndsBeforeWeekend?: number; awayAddress?: number };
  /** A JSON feed's events in all, those its weekend cut kept, and of the events kept those with no point. */
  read?: { feed: number; weekend: number; noPoint: number };
}

export type SourceCapture = PageCapture | CalendarCapture;

/** A curator's event page as a make read it (collate.ts step 1b): its address, when, the page and its pictures. */
export interface KeptDetail {
  url: string;
  readAt: string;
  page: unknown;
  pictures: unknown[];
}

const detailName = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 32);

export class BmoretgifFiles {
  readonly root: string;

  constructor(root = BMORETGIF_DIR) {
    this.root = root;
  }

  #weekendDir(friday: string): string {
    if (!DAY.test(friday)) throw new Error(`not a day: ${friday}`);
    return join(this.root, friday);
  }

  #sourceDir(friday: string, source: string): string {
    if (!SOURCE.test(source)) throw new Error(`not a source id: ${source}`);
    return join(this.#weekendDir(friday), source);
  }

  #writeJson(dir: string, name: string, value: unknown): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, name);
    // Whole or not at all: a reader never sees half a file.
    writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 1), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }

  writeCapture(friday: string, capture: SourceCapture): void {
    this.#writeJson(this.#sourceDir(friday, capture.source), "capture.json", capture);
  }

  readCapture(friday: string, source: string): SourceCapture | null {
    try {
      return JSON.parse(readFileSync(join(this.#sourceDir(friday, source), "capture.json"), "utf8")) as SourceCapture;
    } catch {
      return null;
    }
  }

  /**
   * The newest weekend's capture of a source (29 October 2026: the Make tab's "last read"), whichever weekend
   * folder holds one, newest Friday first. Read through a cache keyed by the file's time, since a status read
   * asks it of every source and a capture can be large.
   */
  latestCapture(source: string): SourceCapture | null {
    if (!SOURCE.test(source)) return null;
    let fridays: string[];
    try {
      fridays = readdirSync(this.root).filter((name) => DAY.test(name)).sort().reverse();
    } catch {
      return null;
    }
    for (const friday of fridays) {
      const path = join(this.root, friday, source, "capture.json");
      let mtimeMs: number;
      try {
        mtimeMs = statSync(path).mtimeMs;
      } catch {
        continue;
      }
      const cached = this.#captures.get(path);
      if (cached && cached.mtimeMs === mtimeMs) return cached.capture;
      const capture = this.readCapture(friday, source);
      if (capture) this.#captures.set(path, { mtimeMs, capture });
      if (capture) return capture;
    }
    return null;
  }

  readonly #captures = new Map<string, { mtimeMs: number; capture: SourceCapture }>();

  /** Piece 2: a capture's listings, beside it. */
  writeListings(friday: string, listings: ListingsFile): void {
    this.#writeJson(this.#sourceDir(friday, listings.source), "listings.json", listings);
  }

  readListings(friday: string, source: string): ListingsFile | null {
    try {
      return JSON.parse(readFileSync(join(this.#sourceDir(friday, source), "listings.json"), "utf8")) as ListingsFile;
    } catch {
      return null;
    }
  }

  /**
   * A source's pictures as the tab that showed its page loaded them
   * (`<friday>/<source>/pictures/<n>.<ext>`), replacing whatever that source
   * had: a locator hop's page replaces the seed's. An index beside them names
   * each picture's page address, so a number is never matched to a picture
   * of another page.
   */
  writePictures(friday: string, source: string, pictures: readonly PagePicture[]): void {
    const dir = join(this.#sourceDir(friday, source), "pictures");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const index: StoredPicture[] = [];
    for (const picture of pictures) {
      const ext = pictureExt(picture.contentType);
      // Picture 0 is the page's declared icon (assemble.ts CAPTURE_PICTURES); its pictures number from 1.
      if (!ext || !Number.isInteger(picture.n) || picture.n < 0) continue;
      const file = `${picture.n}.${ext}`;
      writeFileSync(join(dir, file), Buffer.from(picture.base64, "base64"), { mode: 0o600 });
      index.push({ n: picture.n, url: picture.url, file, contentType: picture.contentType.split(";")[0]!.trim(), bytes: picture.bytes });
    }
    this.#writeJson(dir, "index.json", index);
  }

  /** A source's stored picture by its number, only when it is the picture at `url`; null otherwise. */
  readPicture(friday: string, source: string, n: number, url: string): { bytes: Buffer; contentType: string } | null {
    try {
      const dir = join(this.#sourceDir(friday, source), "pictures");
      const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as StoredPicture[];
      const found = index.find((picture) => picture.n === n && picture.url === url);
      if (!found || !/^\d+\.(jpg|png|gif|webp|ico)$/.test(found.file)) return null;
      return { bytes: readFileSync(join(dir, found.file)), contentType: found.contentType };
    } catch {
      return null;
    }
  }

  /** A curator's icon for the cards' feet (0860600): `<root>/icons/<source>.png`, fetched once and kept. */
  iconPath(source: string): string {
    if (!SOURCE.test(source)) throw new Error(`not a source id: ${source}`);
    const dir = join(this.root, "icons");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return join(dir, `${source}.png`);
  }

  readIcon(source: string): Buffer | null {
    try {
      return readFileSync(this.iconPath(source));
    } catch {
      return null;
    }
  }

  /** A page collation read, kept to be looked at: `<friday>/searches/<name>.json` (the first YouTube search of a run). */
  writeSearch(friday: string, name: string, page: unknown): void {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`not a search name: ${name}`);
    this.#writeJson(join(this.#weekendDir(friday), "searches"), `${name}.json`, page);
  }

  /** Piece 3: the weekend's issue, the seam to the bridge. */
  writeIssue(friday: string, issue: Issue): void {
    this.#writeJson(this.#weekendDir(friday), "issue.json", issue);
  }

  readIssue(friday: string): Issue | null {
    try {
      return JSON.parse(readFileSync(join(this.#weekendDir(friday), "issue.json"), "utf8")) as Issue;
    } catch {
      return null;
    }
  }

  /**
   * The editable stage (plan 9e332f5): the issue as collation made it, before the owner's edits, which
   * `issue.json` has applied (edits.ts); an undo replays the rest on this.
   */
  writeCollated(friday: string, issue: Issue): void {
    this.#writeJson(this.#weekendDir(friday), "issue.collated.json", issue);
  }

  readCollated(friday: string): Issue | null {
    try {
      return JSON.parse(readFileSync(join(this.#weekendDir(friday), "issue.collated.json"), "utf8")) as Issue;
    } catch {
      return null;
    }
  }

  /**
   * A draft's registry input (plan d4ec37c): its run's canonical set and, for each card, the entry it is; what a
   * promote writes to the registry. `<friday>/registry-input.json`, under the draft's folder through draftFiles.
   */
  writeRegistryInput(friday: string, input: RegistryInput): void {
    this.#writeJson(this.#weekendDir(friday), "registry-input.json", input);
  }

  writeVerdicts(friday: string, kept: KeptVerdicts): void {
    this.#writeJson(this.#weekendDir(friday), "verdicts.json", kept);
  }

  /** The weekend's promoted make's verdicts and titles, or null where none were kept. */
  readVerdicts(friday: string): KeptVerdicts | null {
    try {
      const kept = JSON.parse(readFileSync(join(this.#weekendDir(friday), "verdicts.json"), "utf8")) as KeptVerdicts;
      return Array.isArray(kept?.verdicts) && Array.isArray(kept?.titles) ? kept : null;
    } catch {
      return null;
    }
  }

  readRegistryInput(friday: string): RegistryInput | null {
    try {
      return JSON.parse(readFileSync(join(this.#weekendDir(friday), "registry-input.json"), "utf8")) as RegistryInput;
    } catch {
      return null;
    }
  }

  /**
   * A model call's answer kept by the hash of the whole call (plan 289b728): `<data>/bmoretgif/outputs/<hh>/<hash>.json`,
   * shared by every Friday and every draft, since the same call answers the same.
   */
  writeOutput(hash: string, value: unknown, at = new Date()): void {
    if (!OUTPUT_HASH.test(hash)) throw new Error(`not an output hash: ${hash}`);
    this.#writeJson(join(this.root, "outputs", hash.slice(0, 2)), `${hash}.json`, { at: at.toISOString(), value });
  }

  /** The answer and when it was kept; reading it marks it used, which is what keeps it from being pruned. */
  readOutput(hash: string, now = new Date()): { value: unknown; at: string | null } | null {
    if (!OUTPUT_HASH.test(hash)) return null;
    const path = join(this.root, "outputs", hash.slice(0, 2), `${hash}.json`);
    try {
      const kept = JSON.parse(readFileSync(path, "utf8")) as { value?: unknown; at?: unknown };
      if (kept.value === undefined) return null;
      try {
        utimesSync(path, now, now);
      } catch {
        // Unmarked, it is pruned a little sooner.
      }
      return { value: kept.value, at: typeof kept.at === "string" ? kept.at : null };
    } catch {
      return null;
    }
  }

  /**
   * The call an answer was kept for (plan cd0de70): `<hash>.call.json` beside it, its pictures under
   * `outputs/pictures/<hh>/<sha256>`. Written once; a call kept already is marked used, as its answer is.
   */
  writeOutputCall(hash: string, kind: string, call: AskedCall, now = new Date()): void {
    if (!OUTPUT_HASH.test(hash)) throw new Error(`not an output hash: ${hash}`);
    const dir = join(this.root, "outputs", hash.slice(0, 2));
    const path = join(dir, `${hash}.call.json`);
    const pictures = (call.images ?? []).map((image) => {
      const sha256 = createHash("sha256").update(image.base64).digest("hex");
      const into = join(this.root, "outputs", "pictures", sha256.slice(0, 2));
      const picture = join(into, sha256);
      if (existsSync(picture)) utimesSync(picture, now, now);
      else {
        mkdirSync(into, { recursive: true, mode: 0o700 });
        writeFileSync(`${picture}.tmp`, Buffer.from(image.base64, "base64"), { mode: 0o600 });
        renameSync(`${picture}.tmp`, picture);
      }
      return { mimeType: image.mimeType, sha256 };
    });
    if (existsSync(path)) {
      utimesSync(path, now, now);
      return;
    }
    const kept: KeptCall = {
      kind,
      stage: call.stage ?? null,
      happening: call.happening ?? null,
      system: call.system ?? null,
      user: call.user ?? null,
      prompt: call.prompt ?? null,
      schema: call.schema ?? null,
      pictures,
      ...(call.model !== undefined ? { model: call.model } : {}),
      ...(call.aspectRatio !== undefined ? { aspectRatio: call.aspectRatio } : {}),
    };
    this.#writeJson(dir, `${hash}.call.json`, kept);
  }

  /** A kept call with its pictures read back, or null when it, or a picture of it, is not kept. */
  readOutputCall(hash: string): (AskedCall & { kind: string }) | null {
    if (!OUTPUT_HASH.test(hash)) return null;
    try {
      const kept = JSON.parse(readFileSync(join(this.root, "outputs", hash.slice(0, 2), `${hash}.call.json`), "utf8")) as KeptCall;
      const images = kept.pictures.map((image) => {
        if (!OUTPUT_HASH.test(image.sha256)) throw new Error("not a picture hash");
        // Base64 as the call had it: the bytes' hash is of the base64 text, so it must round-trip exactly.
        return { mimeType: image.mimeType, base64: readFileSync(join(this.root, "outputs", "pictures", image.sha256.slice(0, 2), image.sha256)).toString("base64") };
      });
      return {
        kind: kept.kind,
        ...(kept.system !== null ? { system: kept.system } : {}),
        ...(kept.user !== null ? { user: kept.user } : {}),
        ...(kept.prompt !== null ? { prompt: kept.prompt } : {}),
        ...(kept.schema !== null ? { schema: kept.schema } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(typeof kept.model === "string" ? { model: kept.model } : {}),
        ...(typeof kept.aspectRatio === "string" ? { aspectRatio: kept.aspectRatio } : {}),
      };
    } catch {
      return null;
    }
  }

  /** The hashes of the kept calls of `kind`, all kinds when absent. */
  outputCalls(kind?: string): string[] {
    const root = join(this.root, "outputs");
    const hashes: string[] = [];
    let shards: string[];
    try {
      shards = readdirSync(root).filter((shard) => /^[0-9a-f]{2}$/.test(shard)).sort();
    } catch {
      return [];
    }
    for (const shard of shards) {
      for (const name of readdirSync(join(root, shard)).sort()) {
        const hash = /^([0-9a-f]{64})\.call\.json$/.exec(name)?.[1];
        if (!hash) continue;
        if (kind) {
          try {
            if ((JSON.parse(readFileSync(join(root, shard, name), "utf8")) as KeptCall).kind !== kind) continue;
          } catch {
            continue;
          }
        }
        hashes.push(hash);
      }
    }
    return hashes;
  }

  /** A bake's answer to a kept call, `<hash>.bake.<slug>.json` beside the kept answer; never read as one (plan cd0de70). */
  writeBake(hash: string, slug: string, value: unknown): void {
    if (!OUTPUT_HASH.test(hash)) throw new Error(`not an output hash: ${hash}`);
    if (!BAKE_SLUG.test(slug)) throw new Error(`not a bake name: ${slug}`);
    this.#writeJson(join(this.root, "outputs", hash.slice(0, 2)), `${hash}.bake.${slug}.json`, value);
  }

  /**
   * A bake's picture for a kept drawing or edit (plan 8413cf9), `<hash>.bake.<slug>.<png|jpg|webp>` beside the kept
   * answer, to be looked at beside it; its path. Pruned as the bake's answer is.
   */
  writeBakePicture(hash: string, slug: string, mimeType: string, base64: string): string {
    if (!OUTPUT_HASH.test(hash)) throw new Error(`not an output hash: ${hash}`);
    if (!BAKE_SLUG.test(slug)) throw new Error(`not a bake name: ${slug}`);
    const extension = PICTURE_EXTENSION[mimeType.toLowerCase()];
    if (!extension) throw new Error(`not a picture type a bake keeps: ${mimeType}`);
    const dir = join(this.root, "outputs", hash.slice(0, 2));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${hash}.bake.${slug}.${extension}`);
    writeFileSync(path, Buffer.from(base64, "base64"), { mode: 0o600 });
    return path;
  }

  /** Kept answers not read for `olderThanMs`, removed (plan daceeb4: eight weeks); how many. */
  pruneOutputs(olderThanMs: number, now = new Date()): number {
    const root = join(this.root, "outputs");
    let pruned = 0;
    let shards: string[];
    try {
      shards = readdirSync(root);
    } catch {
      return 0;
    }
    for (const shard of shards) {
      if (!/^[0-9a-f]{2}$/.test(shard)) continue;
      let names: string[];
      try {
        names = readdirSync(join(root, shard));
      } catch {
        continue;
      }
      for (const name of names) {
        // Calls and bakes too (plan cd0de70), each by its own use; only answers are counted.
        if (!OUTPUT_FILE.test(name)) continue;
        const path = join(root, shard, name);
        try {
          if (now.getTime() - statSync(path).mtimeMs > olderThanMs) {
            rmSync(path);
            if (/^[0-9a-f]{64}\.json$/.test(name)) pruned++;
          }
        } catch {
          // Gone already, or not ours to judge.
        }
      }
    }
    // A kept call's pictures, by their own use: each call that shows one marks it.
    const pictures = join(root, "pictures");
    for (const shard of (() => {
      try {
        return readdirSync(pictures).filter((name) => /^[0-9a-f]{2}$/.test(name));
      } catch {
        return [];
      }
    })()) {
      for (const name of readdirSync(join(pictures, shard))) {
        if (!OUTPUT_HASH.test(name)) continue;
        try {
          if (now.getTime() - statSync(join(pictures, shard, name)).mtimeMs > olderThanMs) rmSync(join(pictures, shard, name));
        } catch {
          // Gone already.
        }
      }
    }
    return pruned;
  }

  /**
   * A curator's event page as read, its pictures' bytes too (bmoreart refuses a picture fetched from anywhere but its
   * page), kept for the Friday's later makes (the manager's ruling, 6ed2851): `<friday>/details/<hash of its address>.json`.
   */
  writeDetail(friday: string, url: string, detail: KeptDetail): void {
    this.#writeJson(join(this.#weekendDir(friday), "details"), `${detailName(url)}.json`, detail);
  }

  readDetail(friday: string, url: string): KeptDetail | null {
    try {
      const kept = JSON.parse(readFileSync(join(this.#weekendDir(friday), "details", `${detailName(url)}.json`), "utf8")) as KeptDetail;
      return kept.url === url ? kept : null;
    } catch {
      return null;
    }
  }

  /** A card's material, what a prompt edit of it is given: `<friday>/material/<key>.json`. */
  writeMaterial(friday: string, key: string, material: CardMaterial): void {
    if (!CARD_KEY.test(key)) throw new Error(`not a card key: ${key}`);
    this.#writeJson(join(this.#weekendDir(friday), "material"), `${key}.json`, material);
  }

  readMaterial(friday: string, key: string): CardMaterial | null {
    if (!CARD_KEY.test(key)) return null;
    try {
      return JSON.parse(readFileSync(join(this.#weekendDir(friday), "material", `${key}.json`), "utf8")) as CardMaterial;
    } catch {
      return null;
    }
  }

  /**
   * Where a happening's chosen image goes: `<friday>/images/<id>.jpg`; a degraded run's to
   * `<friday>/images.degraded/`, so the good issue's pictures stay (plan 87860cc).
   */
  imagePath(friday: string, happeningId: string, folder: "images" | "images.degraded" | "candidates" | "candidates.degraded" | "edited" = "images"): string {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(happeningId)) throw new Error(`not a happening id: ${happeningId}`);
    const dir = join(this.#weekendDir(friday), folder);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return join(dir, `${happeningId}.jpg`);
  }

  /** The weekends on disk, newest first. */
  weekends(): string[] {
    try {
      return readdirSync(this.root).filter((name) => DAY.test(name)).sort().reverse();
    } catch {
      return [];
    }
  }
}
