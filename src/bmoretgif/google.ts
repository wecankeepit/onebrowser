import { guardedExecFile as execFile } from "../spawn-guard.ts";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { drive as driveApi } from "@googleapis/drive";
import { gmail as gmailApi } from "@googleapis/gmail";
import { OAuth2Client } from "google-auth-library";
import {
  AlignmentType,
  Bookmark,
  Footer,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  InternalHyperlink,
  LineRuleType,
  Packer,
  Paragraph,
  TextRun,
  type ParagraphChild,
} from "docx";
import { defaultGogConfigDir } from "../paths.ts";
import type { ResolvedConfig } from "../config/load.ts";
import type { Store } from "../store/index.ts";
import { fitImages, type BitsinImage } from "../via/bitsin.ts";
import { CARD_GAP_PT, CARD_PAGE, CARD_TYPE, cardBudget, fitAtPrint } from "./card.ts";
import type { Crop } from "./reencode.ts";
import { fridayOfPdf, issueTitle, previewTitle, siteNames, type SiteNames } from "./names.ts";

/** As bitsin's: what the images may come to in all, in bytes. */
export const ISSUE_IMAGE_BUDGET = 20 * 1024 * 1024;
/** The longest side an issue image may have when it is sent. */
export const ISSUE_IMAGE_MAX_SIDE = 1000;
export const GOG_TIMEOUT_MS = 15_000;
export const GOOGLE_TIMEOUT_MS = 120_000;
export const NEWSLETTER_MAX_MESSAGES = 20;
export const NEWSLETTER_MAX_DAYS = 31;
/** Where previews are made (plan 316f530): a private folder beside the PDFs', never shared. */
export const PREVIEW_SUBFOLDER = "previews";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const GDOC_MIME = "application/vnd.google-apps.document";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A call that did not succeed: what happened, never what was sent, never the token. */
export class GoogleError extends Error {
  readonly kind: "not_configured" | "unreachable" | "timeout" | "refused";
  constructor(message: string, kind: GoogleError["kind"]) {
    super(message);
    this.kind = kind;
  }
}

/* ---------- the calls, narrowed: what the four operations use ---------- */

export interface GmailPart {
  mimeType?: string | null;
  headers?: { name?: string | null; value?: string | null }[] | null;
  body?: { data?: string | null } | null;
  parts?: GmailPart[] | null;
}
export interface GmailMessage {
  id?: string | null;
  internalDate?: string | null;
  payload?: GmailPart | null;
}
export interface DriveFile {
  id: string;
  name?: string;
  webViewLink?: string;
  trashed?: boolean;
}

/** The Google calls the operations make; the googleapis clients in the daemon, a stand-in in a test. */
export interface GoogleApi {
  gmailList(query: string, max: number): Promise<string[]>;
  gmailGet(id: string): Promise<GmailMessage>;
  driveFind(query: string): Promise<DriveFile[]>;
  driveGet(id: string): Promise<DriveFile | null>;
  driveCreate(meta: { name: string; mimeType?: string; parents: string[] }, media?: { mimeType: string; body: Buffer }): Promise<DriveFile>;
  driveExport(id: string, mimeType: string): Promise<Buffer>;
  /**
   * A Google file exported through its export link (files.get's exportLinks), fetched with the operation's bearer:
   * files.export caps an export at 10 MB, the link does not (measured 6 November 2026: a 12.9 MB preview doc's PDF,
   * 403 exportSizeLimitExceeded by files.export, 200 and 13,702,329 bytes by its link).
   */
  driveExportLink?(id: string, mimeType: string): Promise<Buffer>;
  driveTrash(id: string): Promise<void>;
  /** A file renamed and moved between folders (a preview made the published doc, plan 316f530). */
  driveMove(id: string, move: { name: string; addParent: string; removeParent: string }): Promise<DriveFile>;
  /** Every file a query finds, page after page (the public folder's PDFs, plan 359c0b6). */
  driveList(query: string): Promise<DriveFile[]>;
  /** A file's own bytes (an archive PDF, for its thumbnail). */
  driveDownload(id: string): Promise<Buffer>;
}

/** The googleapis clients behind GoogleApi, on one operation's OAuth client. */
export function googleApiFor(auth: OAuth2Client): GoogleApi {
  const gmail = gmailApi({ version: "v1", auth });
  const drive = driveApi({ version: "v3", auth });
  const options = { timeout: GOOGLE_TIMEOUT_MS, retry: false } as const;
  return {
    async gmailList(query, max) {
      const answer = await gmail.users.messages.list({ userId: "me", q: query, maxResults: max }, options);
      return (answer.data.messages ?? []).flatMap((m) => (m.id ? [m.id] : []));
    },
    async gmailGet(id) {
      return (await gmail.users.messages.get({ userId: "me", id, format: "full" }, options)).data;
    },
    async driveFind(query) {
      const answer = await drive.files.list({ q: query, fields: "files(id, name, webViewLink, trashed)", pageSize: 50, spaces: "drive" }, options);
      return (answer.data.files ?? []).flatMap((f) => (f.id ? [{ id: f.id, name: f.name ?? undefined, webViewLink: f.webViewLink ?? undefined }] : []));
    },
    async driveGet(id) {
      try {
        const f = (await drive.files.get({ fileId: id, fields: "id, name, trashed, webViewLink" }, options)).data;
        return f.id ? { id: f.id, name: f.name ?? undefined, trashed: f.trashed ?? false, webViewLink: f.webViewLink ?? undefined } : null;
      } catch (error) {
        if ((error as { status?: number }).status === 404) return null;
        throw error;
      }
    },
    async driveCreate(meta, media) {
      const answer = await drive.files.create(
        {
          requestBody: { name: meta.name, parents: meta.parents, ...(meta.mimeType ? { mimeType: meta.mimeType } : {}) },
          ...(media ? { media: { mimeType: media.mimeType, body: Readable.from(media.body) } } : {}),
          fields: "id, name, webViewLink",
        },
        options,
      );
      if (!answer.data.id) throw new GoogleError("Drive created a file without an id", "refused");
      return { id: answer.data.id, name: answer.data.name ?? undefined, webViewLink: answer.data.webViewLink ?? undefined };
    },
    async driveExport(id, mimeType) {
      const answer = await drive.files.export({ fileId: id, mimeType }, { ...options, responseType: "arraybuffer" });
      return Buffer.from(answer.data as ArrayBuffer);
    },
    async driveExportLink(id, mimeType) {
      const link = (await drive.files.get({ fileId: id, fields: "exportLinks" }, options)).data.exportLinks?.[mimeType];
      return fetchExportLink(link, mimeType, async () => (await auth.getAccessToken()).token ?? null);
    },
    async driveTrash(id) {
      await drive.files.update({ fileId: id, requestBody: { trashed: true } }, options);
    },
    async driveMove(id, move) {
      const answer = await drive.files.update(
        { fileId: id, addParents: move.addParent, removeParents: move.removeParent, requestBody: { name: move.name }, fields: "id, name, webViewLink" },
        options,
      );
      if (!answer.data.id) throw new GoogleError("Drive moved a file and answered without its id", "refused");
      return { id: answer.data.id, name: answer.data.name ?? undefined, webViewLink: answer.data.webViewLink ?? undefined };
    },
    async driveList(query) {
      const files: DriveFile[] = [];
      let pageToken: string | undefined;
      do {
        const answer = await drive.files.list({ q: query, fields: "nextPageToken, files(id, name, webViewLink)", pageSize: 100, spaces: "drive", ...(pageToken ? { pageToken } : {}) }, options);
        for (const f of answer.data.files ?? []) if (f.id) files.push({ id: f.id, name: f.name ?? undefined, webViewLink: f.webViewLink ?? undefined });
        pageToken = answer.data.nextPageToken ?? undefined;
      } while (pageToken);
      return files;
    },
    async driveDownload(id) {
      const answer = await drive.files.get({ fileId: id, alt: "media" }, { ...options, responseType: "arraybuffer" });
      return Buffer.from(answer.data as unknown as ArrayBuffer);
    },
  };
}

/**
 * A file's export link fetched with the operation's bearer, which goes to Google's own https host only and is never
 * said: a refusal is its status, a wrong answer its type.
 */
export async function fetchExportLink(link: string | null | undefined, mimeType: string, token: () => Promise<string | null>, fetcher: typeof fetch = fetch): Promise<Buffer> {
  let url: URL | null = null;
  try {
    url = link ? new URL(link) : null;
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:" || !/(^|\.)google\.com$/.test(url.hostname)) throw new GoogleError(`Drive gave no ${mimeType} export link`, "refused");
  const bearer = await token();
  if (!bearer) throw new GoogleError("the account gave no access token", "not_configured");
  const answer = await fetcher(url, { headers: { authorization: `Bearer ${bearer}` }, signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) });
  if (!answer.ok) throw Object.assign(new Error(`the export link answered ${answer.status}`), { status: answer.status });
  const type = answer.headers.get("content-type") ?? "";
  if (!type.startsWith(mimeType)) throw new GoogleError(`the export link answered ${type || "no type"}, not ${mimeType}`, "refused");
  return Buffer.from(await answer.arrayBuffer());
}

/* ---------- the token, through gog ---------- */

export interface GoogleContext {
  config: () => Pick<ResolvedConfig, "bmoretgif">;
  store: Pick<Store, "bmoretgifDriveFolder" | "setBmoretgifDriveFolder" | "forgetBmoretgifDriveFolder">;
  /** Injected in tests: the calls, given the operation's OAuth client. */
  api?: (auth: OAuth2Client) => GoogleApi;
}

const run = promisify(execFile);

/** A Google failure as one line: the service's status and words, never the request. */
function failure(what: string, error: unknown): GoogleError {
  if (error instanceof GoogleError) return error;
  const e = error as { status?: number; code?: string | number; name?: string; message?: string };
  if (e.name === "TimeoutError" || e.name === "AbortError" || e.code === "ETIMEDOUT") return new GoogleError(`${what} did not answer in time`, "timeout");
  if (typeof e.status === "number") {
    const reason = driveReason(error);
    return new GoogleError(`${what} answered ${e.status}${reason ? ` ${reason}` : ""}: ${String(e.message ?? "").slice(0, 200)}`, "refused");
  }
  if (typeof e.code === "string" && /^E[A-Z]+$/.test(e.code)) return new GoogleError(`${what} could not be reached (${e.code})`, "unreachable");
  return new GoogleError(`${what} failed: ${String(e.message ?? error).slice(0, 200)}`, "refused");
}

/**
 * Google's own reason for a refusal (`exportSizeLimitExceeded`): the error's `errors`, or, when the call asked for
 * bytes, its answer's body (files.export's 403 carries it there only, measured 6 November 2026). Null when it gives none.
 */
export function driveReason(error: unknown): string | null {
  const reasonOf = (errors: unknown) => (Array.isArray(errors) && typeof errors[0]?.reason === "string" ? (errors[0].reason as string) : null);
  const e = error as { errors?: unknown; response?: { data?: unknown } } | null;
  const given = reasonOf(e?.errors);
  if (given) return given;
  let data = e?.response?.data;
  if (data instanceof ArrayBuffer || data instanceof Uint8Array) data = Buffer.from(data as Uint8Array).toString("utf8");
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  return reasonOf((data as { error?: { errors?: unknown } } | null)?.error?.errors);
}

/**
 * One operation's OAuth client: gog's refresh token, exported into a private
 * temporary folder that is removed however the export ends, and gog's client.
 */
export async function googleAuth(ctx: Pick<GoogleContext, "config">): Promise<OAuth2Client> {
  const google = ctx.config().bmoretgif?.google;
  if (!google) throw new GoogleError("there is no google block (account, gog_bin) in the bmoretgif config", "not_configured");
  const configDir = google.config_dir ?? defaultGogConfigDir(process.platform, homedir());
  let client: { client_id?: unknown; client_secret?: unknown };
  try {
    client = JSON.parse(readFileSync(join(configDir, "credentials.json"), "utf8")) as typeof client;
  } catch {
    throw new GoogleError(`gog's OAuth client is not readable in ${configDir}`, "not_configured");
  }
  if (typeof client.client_id !== "string" || typeof client.client_secret !== "string") {
    throw new GoogleError(`gog's OAuth client in ${configDir} has no client_id and client_secret`, "not_configured");
  }

  const folder = mkdtempSync(join(tmpdir(), "onebrowser-gog-"));
  let refreshToken: unknown;
  try {
    const file = join(folder, "token.json");
    try {
      await run(google.gog_bin, ["auth", "tokens", "export", google.account, "--out", file, "--overwrite"], {
        timeout: GOG_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
      });
    } catch (error) {
      // Its message would carry the command line and gog's own words; the exit is enough.
      const e = error as { code?: unknown; killed?: boolean };
      if (e.code === "ENOENT") throw new GoogleError(`gog is not at ${google.gog_bin}`, "not_configured");
      throw new GoogleError(e.killed ? "gog did not export the token in time" : `gog could not export the account's token (exit ${String(e.code)})`, "not_configured");
    }
    try {
      refreshToken = (JSON.parse(readFileSync(file, "utf8")) as { refresh_token?: unknown }).refresh_token;
    } catch {
      throw new GoogleError("gog's token export is not readable", "not_configured");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  if (typeof refreshToken !== "string" || !refreshToken) throw new GoogleError("gog's token export has no refresh token; authorise the account in gog again", "not_configured");
  const auth = new OAuth2Client({ clientId: client.client_id, clientSecret: client.client_secret });
  auth.setCredentials({ refresh_token: refreshToken });
  return auth;
}

async function withGoogle<T>(ctx: GoogleContext, operation: (api: GoogleApi) => Promise<T>): Promise<T> {
  const auth = await googleAuth(ctx);
  return operation((ctx.api ?? googleApiFor)(auth));
}

/* ---------- newsletters ---------- */

export interface Newsletter {
  subject: string;
  date: string;
  from: string;
  html: string;
}

const header = (message: GmailMessage, name: string) =>
  message.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";

/** The address in a From header: "Name <a@b>" or "a@b", lower case. */
export function addressOf(from: string): string {
  return (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
}

/** The message's HTML: the first text/html part, decoded. */
export function htmlOf(part: GmailPart | null | undefined): string | null {
  if (!part) return null;
  if (part.mimeType === "text/html" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  for (const child of part.parts ?? []) {
    const html = htmlOf(child);
    if (html !== null) return html;
  }
  return null;
}

/**
 * The mail of one newsletter source's allowlisted sender from the last
 * `sinceDays` days (1 to 31), at most 20 messages, newest first. A message not
 * from that sender, or with no HTML, is left out.
 */
export async function newsletters(source: string, sinceDays: number, ctx: GoogleContext): Promise<Newsletter[]> {
  const block = ctx.config().bmoretgif;
  if (!block) throw new GoogleError("there is no bmoretgif block in the config", "not_configured");
  const sender = block.newsletters.find((n) => n.source === source);
  if (!sender) throw new GoogleError(`no newsletter sender is listed for ${source}`, "not_configured");
  const days = Math.max(1, Math.min(NEWSLETTER_MAX_DAYS, Math.floor(sinceDays) || 7));
  return withGoogle(ctx, async (api) => {
    try {
      const ids = (await api.gmailList(`from:${sender.from} newer_than:${days}d`, NEWSLETTER_MAX_MESSAGES)).slice(0, NEWSLETTER_MAX_MESSAGES);
      const found: Newsletter[] = [];
      for (const id of ids) {
        const message = await api.gmailGet(id);
        const from = header(message, "From");
        // The search asked by sender; each message is checked against the list itself.
        if (addressOf(from) !== sender.from) continue;
        const html = htmlOf(message.payload);
        if (html === null) continue;
        const at = Number(message.internalDate);
        found.push({ subject: header(message, "Subject"), date: Number.isFinite(at) ? new Date(at).toISOString() : "", from, html });
      }
      return found;
    } catch (error) {
      throw failure("Gmail", error);
    }
  });
}

/* ---------- the issue's payload ---------- */

/** One happening's image as the issue file has it: a local JPEG, by path. */
interface IssueImageFile {
  path?: string;
  width?: number;
  height?: number;
}

/** The issue file, as much of it as the doc reads; the rest rides along untouched. */
export interface IssueFile {
  weekend?: { fri?: string };
  /** creditUrl (plan 9987ed3, worker two's): the curator's reader-facing page this weekend, which its marks link to; absent, they stay unlinked. */
  sources?: { id?: string; label?: string; url?: string; curated?: string; creditUrl?: string }[];
  happenings?: Array<
    {
      id?: string;
      image?: IssueImageFile | null;
      title?: string;
      start?: string;
      through?: string;
      section?: string;
      blurb?: string;
      dayLabel?: string;
      primaryUrl?: string | null;
      ticketUrl?: string;
      trailer?: { url?: string } | null;
      venue?: string | null;
      mapUrl?: string | null;
      address?: string;
      /** 0860600: `label` is the card's place text (worker two); name, then the address, without it. */
      place?: { label?: string; name?: string; address?: string | null; mapsUrl?: string | null } | null;
      /** f9a0b19: row 1 as collation decided it: the owner's domain (linking its ticket page when it sells its own), the ticketing domain, the place's street. */
      row1?: { label?: string; url?: string | null; kind?: string }[];
      /** 0860600: the curators shown at the page foot, in order (worker two); `sources` without it. */
      icons?: { source?: string; questionable?: boolean }[];
      sources?: string[];
      /** baaa6bc: the pictures it could have printed instead, local files; never sent. */
      candidates?: unknown[];
    } & Record<string, unknown>
  >;
  /** The cards left out (baaa6bc keys them); nothing local of theirs is sent either. */
  excluded?: Array<{ image?: IssueImageFile | null; candidates?: unknown[] } & Record<string, unknown>>;
}

/** Re-encode a set of images in one round; the daemon's is `downscaleAll` in a profile's Chrome. */
export type Reencode = (images: BitsinImage[], round: { maxSide: number; quality: number }) => Promise<BitsinImage[]>;

const FRIDAY = /^\d{4}-\d{2}-\d{2}$/;
/** Bytes, exactly: a base64 length estimate counts its padding. */
const sizeOf = (image: { base64: string }) => Buffer.byteLength(image.base64, "base64");

export interface PayloadImage {
  base64: string;
  contentType: string;
  width: number;
  height: number;
  /** The size it prints at, in points, when fitIssue fitted it; cardBudget's otherwise. */
  printBox?: { width: number; height: number };
}

/** Pictures cropped for the page, each by its id, on the Chrome canvas (reencode.ts); a picture it could not crop is left out. */
export type Cropper = (pictures: readonly { id: string; image: PayloadImage; crop: Crop }[]) => Promise<Record<string, PayloadImage>>;

/** What fitting the issue to its page at print did (plan d0d3afa). */
export interface PrintCounts {
  descriptionsCut: number;
  picturesCroppedAtPrint: number;
  /** Of those, the ones the cropper did not give back (none, or it failed), scaled to that height instead. */
  picturesScaledAtPrint: number;
}

/**
 * The issue fitted to card.ts's page when the doc is built (plan d0d3afa): each card's description as fitAtPrint
 * fits it, its picture cropped from the middle as far as the words need (by the cropper; without one, or where it
 * fails, scaled to that height instead, narrower), and a description still too long cut at a sentence end. Nothing
 * else changes, and a card that fits is untouched.
 */
export async function fitIssue(issue: IssueFile, images: Record<string, PayloadImage>, cropper: Cropper | null): Promise<{ issue: IssueFile; images: Record<string, PayloadImage>; counts: PrintCounts }> {
  const counts: PrintCounts = { descriptionsCut: 0, picturesCroppedAtPrint: 0, picturesScaledAtPrint: 0 };
  const fitted: Record<string, PayloadImage> = { ...images };
  const crops: { id: string; image: PayloadImage; crop: Crop; box: { width: number; height: number } }[] = [];
  const happenings = (issue.happenings ?? []).map((happening) => {
    const image = happening.id ? images[happening.id] : undefined;
    const usable = image && image.width > 0 && image.height > 0 ? image : null;
    const fit = fitAtPrint(happening.blurb ?? "", usable);
    if (fit.cut) counts.descriptionsCut++;
    if (usable && fit.crop && fit.imageBox) {
      counts.picturesCroppedAtPrint++;
      crops.push({ id: happening.id!, image: usable, crop: fit.crop, box: fit.imageBox });
    }
    return happening.blurb && fit.blurb !== happening.blurb ? { ...happening, blurb: fit.blurb } : happening;
  });
  const cropped = crops.length > 0 && cropper ? await cropper(crops.map(({ id, image, crop }) => ({ id, image, crop }))).catch(() => ({}) as Record<string, PayloadImage>) : {};
  for (const { id, image, box } of crops) {
    const made = cropped[id];
    if (!made) counts.picturesScaledAtPrint++;
    fitted[id] = made
      ? { ...made, printBox: box }
      : { ...image, printBox: { width: Math.round(((box.height * image.width) / image.height) * 100) / 100, height: box.height } };
  }
  return { issue: { ...issue, happenings }, images: fitted, counts };
}

/**
 * The weekend's issue and its images, ready to send. Images are read from the
 * weekend's own folder only (a path anywhere else is refused, whatever the
 * issue file says), must be JPEG, and are re-encoded to 1000 px and then to
 * fit the budget; the largest are dropped if they still do not. `read` is how
 * its files are read: at once, unless the caller can wait for the drive (the
 * mirror, which then sees to it that they still fit together).
 */
export async function issuePayload(
  dir: string,
  friday: string,
  reencode: Reencode | null,
  read: (path: string) => Buffer | Promise<Buffer> = (path) => readFileSync(path),
): Promise<{ issue: IssueFile; images: Record<string, PayloadImage>; dropped: number }> {
  if (!FRIDAY.test(friday)) throw new Error(`not a Friday: ${friday}`);
  const folder = realpathSync(join(dir, friday));
  const issue = JSON.parse((await read(join(folder, "issue.json"))).toString("utf8")) as IssueFile;
  let images: BitsinImage[] = [];
  for (const happening of issue.happenings ?? []) {
    const image = happening.image;
    if (!happening.id || !image?.path) continue;
    let path: string;
    try {
      path = realpathSync(image.path.startsWith(sep) ? image.path : join(folder, image.path));
    } catch {
      continue;
    }
    if (!path.startsWith(folder + sep)) throw new Error(`an image of ${happening.id} is outside the weekend's folder`);
    const bytes = await read(path);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error(`the image of ${happening.id} is not a JPEG`);
    images.push({
      cid: happening.id,
      contentType: "image/jpeg",
      base64: bytes.toString("base64"),
      alt: "",
      caption: null,
      width: Number(image.width) || 0,
      height: Number(image.height) || 0,
    });
  }
  if (reencode) {
    const tooLarge = images.filter((i) => Math.max(i.width, i.height) > ISSUE_IMAGE_MAX_SIDE);
    if (tooLarge.length > 0) {
      const done = await reencode(tooLarge, { maxSide: ISSUE_IMAGE_MAX_SIDE, quality: 0.82 });
      images = images.map((i) => done.find((d) => d.cid === i.cid) ?? i);
    }
    if (images.reduce((sum, i) => sum + sizeOf(i), 0) > ISSUE_IMAGE_BUDGET) {
      images = await reencode(images, { maxSide: ISSUE_IMAGE_MAX_SIDE, quality: 0.72 });
    }
  }
  const fitted = fitImages(images, ISSUE_IMAGE_BUDGET);
  const sent = withoutLocalPaths(issue);
  // And whatever field comes next: a string naming this machine's folders stops the payload here.
  const local = localPath(sent, [folder, dir, homedir()]);
  if (local) throw new Error(`the issue of ${friday} still holds a local path, at ${local}`);
  return {
    issue: sent,
    images: Object.fromEntries(fitted.kept.map((i) => [i.cid, { base64: i.base64, contentType: i.contentType, width: i.width, height: i.height }])),
    dropped: fitted.dropped.length,
  };
}

/**
 * The issue as it leaves the machine: no local paths, which mean nothing
 * anywhere else (plan 0bf33c2: the candidates' paths too, on the printed cards
 * and the left-out ones). The payload's, and the reader's GET (plan 22e71a2).
 */
export function withoutLocalPaths(issue: IssueFile): IssueFile {
  return {
    ...issue,
    happenings: (issue.happenings ?? []).map((h) => {
      const { image, candidates: _candidates, ...rest } = h;
      return image ? { ...rest, image: { width: image.width, height: image.height } } : rest;
    }),
    ...(issue.excluded ? { excluded: issue.excluded.map(({ image: _image, candidates: _candidates, ...rest }) => rest) } : {}),
  };
}

/** Where in `value` a string names a file under one of `roots`, or null when none does. */
export function localPath(value: unknown, roots: readonly string[], at = "issue"): string | null {
  if (typeof value === "string") return roots.some((root) => root && (value === root || value.startsWith(root + sep))) ? at : null;
  if (!value || typeof value !== "object") return null;
  for (const [key, inner] of Object.entries(value)) {
    const found = localPath(inner, roots, Array.isArray(value) ? `${at}[${key}]` : `${at}.${key}`);
    if (found) return found;
  }
  return null;
}

/* ---------- the doc, built here ---------- */

/** The three sections, in the doc's order, as the hand-made issues title them. */
export const DOC_SECTIONS = [
  { key: "one-weekend", title: "one-weekend happenings this weekend" },
  { key: "multi-weekend", title: "multi-weekend happenings this weekend" },
  { key: "sold-out", title: "sold out maybe next time" },
] as const;

/** The card's geometry is card.ts's (plan c7e5d83); .docx counts twentieths of a point, half-points and 96 pixels an inch. */
const twips = (pt: number) => Math.round(pt * 20);
const halfPoints = (pt: number) => Math.round(pt * 2);
const pixels = (pt: number) => Math.round((pt * 96) / 72);
/** A picture's box in whole pixels, rounded down, so it never prints larger than card.ts budgeted it (plan f27e411). */
const pixelsDown = (pt: number) => Math.floor((pt * 96) / 72 + 1e-9);
const ICON_MAX_BYTES = 256 * 1024;
const WHITE = "FFFFFF";
const DIM = "808080";

/** "www.centerstage.org/..." → "centerstage.org". */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}


const text = (value: string, options: { italics?: boolean; color?: string; size?: number } = {}) => new TextRun({ text: value, color: WHITE, ...options });
const link = (label: string, url: string, size?: number) => new ExternalHyperlink({ link: url, children: [new TextRun({ text: label, color: WHITE, underline: {}, ...(size ? { size } : {}) })] });
const line = (...children: ParagraphChild[]) => new Paragraph({ children });
const centred = (...children: ParagraphChild[]) => new Paragraph({ alignment: AlignmentType.CENTER, children });
/** Google Docs' single line: 1.15 of the type size (measured at 15 and 17 pt, plan d8731ea). */
export const DOCS_SINGLE = 1.15;
/**
 * A card.ts pitch as Google Docs honours it (plan d8731ea): Docs has no exact rule and read the "exact" 21 pt as a
 * multiple in 240ths of its single line (420/240 × 19.55 = 34.2 pt measured), so the pitch is asked as that
 * multiple of the type size's single line. The space after a block it reads as points, as written.
 */
export const docsLine = (linePt: number, sizePt: number) => ({ line: Math.round((240 * linePt) / (DOCS_SINGLE * sizePt)), lineRule: LineRuleType.AUTO });
/** A block of the card: its type size on every run, card.ts's line pitch at that size, the gap after it. */
const block = (children: ParagraphChild[], linePt: number, sizePt: number, options: { centred?: boolean; gap?: boolean } = {}) =>
  new Paragraph({
    ...(options.centred ? { alignment: AlignmentType.CENTER } : {}),
    spacing: { ...docsLine(linePt, sizePt), after: options.gap === false ? 0 : twips(CARD_GAP_PT) },
    children,
  });

type DocHappening = NonNullable<IssueFile["happenings"]>[number];

/** A trailer on row 1, as the hand-made issues name it. */
export const TRAILER_LABEL = "youtube";

/**
 * Row 1's separator (plan d14be3c): a no-break space before the bar and a
 * breaking one after, so a wrapped line never opens with "|".
 */
export const ROW_SEPARATOR = "\u00a0| ";

/**
 * Row 1, centred (plan 0860600): issue.json's `row1` exactly as collation set
 * it, its order and its labels (plan d14be3c: the place is its street address,
 * last), each linked. An issue from before `row1` is read from its URLs: the
 * place its label, its name or the venue, never a full mailing address. A
 * trailer collation kept is an item too (the owner, plan 289b728). Every
 * item lower case: row 1 is navigation, in the house voice (plan d14be3c).
 */
function rowOne(happening: DocHappening): Paragraph | null {
  const size = halfPoints(CARD_TYPE.rowPt);
  const item = (label: string, url: string | null | undefined) => (url ? link(label.toLowerCase(), url, size) : text(label.toLowerCase(), { size }));
  const parts: ParagraphChild[] = [];
  if (happening.row1?.length) {
    for (const entry of happening.row1) {
      if (entry.label) parts.push(item(entry.label, entry.url));
    }
  } else {
    const primaryHost = happening.primaryUrl ? hostOf(happening.primaryUrl) : null;
    if (happening.primaryUrl) parts.push(item(primaryHost!, happening.primaryUrl));
    if (happening.ticketUrl && hostOf(happening.ticketUrl) !== primaryHost) parts.push(item(hostOf(happening.ticketUrl), happening.ticketUrl));
    const place = happening.place?.label || happening.place?.name || happening.venue || "";
    if (place) parts.push(item(place, happening.place?.mapsUrl || happening.mapUrl || null));
  }
  // The fourth item (plan 289b728): a confident trailer, as the archive's "| youtube", unless row 1 already carries it.
  const trailerUrl = typeof happening.trailer?.url === "string" && /^https:\/\//.test(happening.trailer.url) ? happening.trailer.url : null;
  if (trailerUrl && !happening.row1?.some((entry) => entry.kind === "trailer")) parts.push(item(TRAILER_LABEL, trailerUrl));
  if (parts.length === 0) return null;
  return block(
    parts.flatMap((part, i) => (i === 0 ? [part] : [text(ROW_SEPARATOR, { size }), part])),
    CARD_TYPE.rowLinePt,
    CARD_TYPE.rowPt,
    // Rows 1 and 2 are one block: no space between them (plan d14be3c).
    { centred: true, gap: false },
  );
}

/** "BmoreArt" → "BA", "City Paper" → "CP": a curator without a usable icon. */
const initialsOf = (label: string) =>
  label
    .split(/[\s.-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("") || "?";

type DocSource = NonNullable<IssueFile["sources"]>[number];

/** A source's creditUrl when it is an http(s) page, else null: a mark is linked only to that (plan 9987ed3). */
export function creditUrlOf(source: DocSource | undefined): string | null {
  const url = source?.creditUrl;
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * A curator's mark, as the foot and the front page's key show it: its cached
 * icon small, or its initials; a questionable curator's initials in grey,
 * since a .docx picture cannot be dimmed. Linked to its creditUrl when it has
 * one (plan 9987ed3), the icon or the initials inside the link.
 */
function mark(id: string, source: DocSource | undefined, questionable: boolean, icons: Record<string, Buffer>): ParagraphChild {
  const png = icons[id];
  const run =
    png && !questionable
      ? new ImageRun({ type: "png", data: png, transformation: { width: pixels(CARD_TYPE.iconPt), height: pixels(CARD_TYPE.iconPt) } })
      : text(initialsOf(source?.label || id), { color: questionable ? DIM : WHITE, size: halfPoints(CARD_TYPE.iconPt * 0.75) });
  const url = creditUrlOf(source);
  return url ? new ExternalHyperlink({ link: url, children: [run] }) : run;
}

/** The page foot: each curator that featured the happening, its mark. */
function foot(happening: DocHappening, issue: IssueFile, icons: Record<string, Buffer>): Footer {
  const sources = new Map((issue.sources ?? []).map((source) => [source.id ?? "", source]));
  const shown = happening.icons?.length
    ? happening.icons.map((icon) => ({ id: icon.source ?? "", questionable: icon.questionable ?? sources.get(icon.source ?? "")?.curated === "questionable" }))
    : (happening.sources ?? []).map((id) => ({ id, questionable: sources.get(id)?.curated === "questionable" }));
  const runs: ParagraphChild[] = [];
  shown.forEach(({ id, questionable }, i) => {
    if (i > 0) runs.push(text("  "));
    runs.push(mark(id, sources.get(id), questionable, icons));
  });
  return new Footer({ children: [centred(...runs)] });
}

/** A section's happenings in the doc's order: by start, a run by its last day first. */
function ordered(happenings: NonNullable<IssueFile["happenings"]>, section: string) {
  const inSection = happenings.filter((h) => (h.section ?? "one-weekend") === section);
  return inSection.sort((a, b) =>
    section === "multi-weekend"
      ? String(a.through ?? "9999").localeCompare(String(b.through ?? "9999")) || String(a.start).localeCompare(String(b.start))
      : String(a.start).localeCompare(String(b.start)),
  );
}

/**
 * Where each card prints (plan ef71ef8), as issueDocx lays the doc out: page 1 the front, page 2 the key, then each
 * section's own page and its cards in ordered()'s order, one a page (fitAtPrint keeps each to one); and the pages the
 * doc prints in all. The front, key and section pages are not listed.
 */
export function printedPages(issue: IssueFile): { cards: { page: number; id: string }[]; pages: number } {
  const cards: { page: number; id: string }[] = [];
  let page = 2;
  for (const section of DOC_SECTIONS) {
    page++;
    for (const happening of ordered(issue.happenings ?? [], section.key)) cards.push({ page: ++page, id: happening.id ?? "" });
  }
  return { cards, pages: page };
}

/**
 * The curators' cached icons (`<dir>/icons/<source>.png`, worker two's), for
 * the sources the issue names: PNGs only, small, read from that folder only.
 */
export function readIcons(dir: string, issue: IssueFile): Record<string, Buffer> {
  const icons: Record<string, Buffer> = {};
  for (const source of issue.sources ?? []) {
    const id = source.id ?? "";
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) continue;
    try {
      const bytes = readFileSync(join(dir, "icons", `${id}.png`));
      if (bytes.length <= ICON_MAX_BYTES && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) icons[id] = bytes;
    } catch {
      // No icon cached: its initials stand in.
    }
  }
  return icons;
}

/** Each section's order line on its own page, as ordered() sorts it (plan d0d3afa). */
export const SECTION_ORDER: Record<(typeof DOC_SECTIONS)[number]["key"], string> = {
  "one-weekend": "chronological order, earliest first",
  "multi-weekend": "closing soonest first",
  "sold-out": "chronological order, earliest first",
};
/** The front page's bookmark, which every section page's "back to top" links to. */
const TOP = "top";

/** "Friday, November 6 – Sunday, November 8, 2026", as the Review page says a weekend. */
export function weekendWords(weekend: { fri?: string; sun?: string } | undefined, friday: string): string {
  const day = (d: string, year: boolean) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
  const fri = weekend?.fri ?? friday;
  const sun = weekend?.sun ?? new Date(Date.parse(`${fri}T12:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
  return `${day(fri, false)} – ${day(sun, true)}`;
}

/**
 * The week's doc as a .docx (the card format, binding at plan 0860600; the
 * page phone-shaped at plan d0d3afa): card.ts's page, 0.1" margins, a black
 * page, white type. Two front pages as March's: the welcome, the dates, the
 * subscription and archive links, the thanks to the sources by their names,
 * linked (their marks are the cards' feet), and the contents linked to the
 * section pages; then the key. Each section opens on its own page (its title,
 * its order line, "back to top"); then every happening of it as the same
 * card, one to a page and nothing else: the section's name, the picture, the
 * description, row 1 centred (collation's row1, lower case: primary domain |
 * ticketing domain when different | trailer | the street linked to Google
 * Maps), row 2 centred (the label), rows 1 and 2 one tight block, and its
 * curators' icons at the page foot. Each card is its own section of the
 * document, so its foot is its own. A picture's `printBox`, when fitIssue set
 * one, is the size it prints at.
 */
export async function issueDocx(issue: IssueFile, images: Record<string, PayloadImage>, icons: Record<string, Buffer> = {}, names: SiteNames = siteNames(null)): Promise<Buffer> {
  const page = {
    size: { width: twips(CARD_PAGE.width), height: twips(CARD_PAGE.height) },
    margin: {
      top: twips(CARD_PAGE.margin),
      bottom: twips(CARD_PAGE.footBand),
      left: twips(CARD_PAGE.margin),
      right: twips(CARD_PAGE.margin),
      footer: twips(CARD_PAGE.footer),
    },
  };
  const empty = () => new Footer({ children: [new Paragraph({ children: [] })] });
  const sections: { properties: { page: typeof page }; footers: { default: Footer }; children: Paragraph[] }[] = [];

  // The front matter's type: the rows', so the thanks and the contents keep to page 1.
  const size = halfPoints(CARD_TYPE.rowPt);
  // Centred, as March's front matter, key and section pages (plan d8731ea).
  const said = (...children: ParagraphChild[]) => block(children, CARD_TYPE.rowLinePt, CARD_TYPE.rowPt, { centred: true });
  const words = (value: string) => text(value, { size });
  const linked = (label: string, url: string) => link(label, url, size);
  const internal = (label: string, anchor: string) => new InternalHyperlink({ anchor, children: [new TextRun({ text: label, color: WHITE, underline: {}, size })] });

  const front: Paragraph[] = [];
  front.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { ...docsLine(CARD_TYPE.rowLinePt, CARD_TYPE.rowPt), after: twips(CARD_GAP_PT) }, children: [new Bookmark({ id: TOP, children: [new TextRun({ text: "welcome to this week's bmoreTGIF", color: WHITE, size })] })] }));
  front.push(said(words("happiness rhymes with happening")));
  front.push(said(words(weekendWords(issue.weekend, issue.weekend?.fri ?? ""))));
  if (names.subscribe) front.push(said(words("subscription link: "), linked(new URL(names.subscribe).host, names.subscribe)));
  if (names.origin) front.push(said(words("archive link: "), linked(names.name, names.origin)));
  // The sources by their names, each linked to its creditUrl, without one plain (plan 9776bd8: a source's url may be
  // a feed); no marks on the front page, which stay in the cards' feet (plan d0d3afa).
  const thanks: ParagraphChild[] = [words("thank you sources! ")];
  (issue.sources ?? []).forEach((source, i, all) => {
    const label = source.label || source.id || "";
    const url = creditUrlOf(source);
    thanks.push(url ? linked(label, url) : words(label));
    if (i < all.length - 1) thanks.push(words(", "));
  });
  front.push(said(...thanks));
  for (const section of DOC_SECTIONS) front.push(said(internal(section.title, section.key)));
  sections.push({ properties: { page }, footers: { default: empty() }, children: front });
  sections.push({
    properties: { page },
    footers: { default: empty() },
    children: ["scroll down to see one happening per page", "[graphic excerpt]", "[blurb excerpt]", "[link to learn more]", "[start time]"].map((key) => said(words(key))),
  });

  const happenings = issue.happenings ?? [];
  for (const section of DOC_SECTIONS) {
    const inSection = ordered(happenings, section.key);
    // The section's own page: its title (the contents' target), its order line, the way back to the front.
    sections.push({
      properties: { page },
      footers: { default: empty() },
      children: [
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          alignment: AlignmentType.CENTER,
          spacing: { ...docsLine(CARD_TYPE.headingLinePt, CARD_TYPE.headingPt), before: 0, after: twips(CARD_GAP_PT) },
          children: [new Bookmark({ id: section.key, children: [new TextRun({ text: section.title, color: WHITE, size: halfPoints(CARD_TYPE.headingPt) })] })],
        }),
        said(words(inSection.length === 0 ? "none this weekend" : SECTION_ORDER[section.key])),
        said(internal("back to top", TOP)),
      ],
    });
    // Every card's band says the section it is in.
    const band = () =>
      new Paragraph({
        spacing: { ...docsLine(CARD_TYPE.headingLinePt, CARD_TYPE.headingPt), before: 0, after: twips(CARD_GAP_PT) },
        children: [new TextRun({ text: section.title, color: WHITE, size: halfPoints(CARD_TYPE.headingPt) })],
      });
    inSection.forEach((happening) => {
      const card: Paragraph[] = [band()];
      const image = happening.id ? images[happening.id] : undefined;
      // The picture as card.ts sizes it (fitted to the width, leaving the description its lines), or as fitIssue fitted it.
      const box = image && image.width > 0 && image.height > 0 ? (image.printBox ?? cardBudget(image).imageBox) : null;
      if (image && box) {
        card.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: twips(CARD_GAP_PT) },
            children: [new ImageRun({ type: "jpg", data: Buffer.from(image.base64, "base64"), transformation: { width: pixelsDown(box.width), height: pixelsDown(box.height) } })],
          }),
        );
      }
      if (happening.blurb) card.push(block([text(happening.blurb, { size: halfPoints(CARD_TYPE.descriptionPt) })], CARD_TYPE.descriptionLinePt, CARD_TYPE.descriptionPt));
      const row = rowOne(happening);
      if (row) card.push(row);
      if (happening.dayLabel) card.push(block([text(happening.dayLabel, { size: halfPoints(CARD_TYPE.rowPt) })], CARD_TYPE.rowLinePt, CARD_TYPE.rowPt, { centred: true, gap: false }));
      sections.push({ properties: { page }, footers: { default: foot(happening, issue, icons) }, children: card });
    });
  }

  const doc = new Document({
    background: { color: "000000" },
    styles: { default: { document: { run: { color: WHITE, font: CARD_TYPE.font } } } },
    sections,
  });
  return Packer.toBuffer(doc);
}

/* ---------- publishing ---------- */

export interface Published {
  docUrl: string;
  pdfUrl: string;
  images: number;
  imagesDropped: number;
  imageBytes: number;
}

/** A Drive query's string literal. */
const quoted = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** A folder by its path of names: the kept id while Drive still has it there, else found by name (or made, below the first), and kept. */
async function folderAt(api: GoogleApi, ctx: GoogleContext, names: readonly string[], parent: string | null): Promise<string> {
  const path = names.join("/");
  const kept = ctx.store.bmoretgifDriveFolder(path);
  if (kept) {
    const file = await api.driveGet(kept);
    if (file && !file.trashed) return kept;
    ctx.store.forgetBmoretgifDriveFolder(path);
  }
  const name = names[names.length - 1]!;
  const found = await api.driveFind(
    `mimeType = ${quoted(FOLDER_MIME)} and name = ${quoted(name)} and trashed = false` + (parent ? ` and ${quoted(parent)} in parents` : ""),
  );
  let id = found[0]?.id;
  if (!id) {
    // The block's folder is the owner's own; only the PDF subfolder is ever made.
    if (!parent) throw new GoogleError(`there is no Drive folder named ${name}`, "refused");
    id = (await api.driveCreate({ name, mimeType: FOLDER_MIME, parents: [parent] })).id;
  }
  ctx.store.setBmoretgifDriveFolder(path, id);
  return id;
}

/** A weekend's doc made in the previews folder and its PDF exported, not yet published (plan 316f530). */
export interface Previewed {
  docId: string;
  pdf: Buffer;
  pdfBytes: number;
  /** How the PDF came: files.export, or the doc's export link when files.export refused it as over 10 MB. */
  exported: "export" | "link";
  images: number;
  imagesDropped: number;
  imageBytes: number;
  /** What fitting the issue to its page did (plan d0d3afa). */
  descriptionsCut: number;
  picturesCroppedAtPrint: number;
  picturesScaledAtPrint: number;
  /** Each card's page in the doc as built, and the doc's pages in all (printedPages). */
  cards: { page: number; id: string }[];
  printedPages: number;
}

/** The reason files.export gives for a doc whose export would pass its 10 MB cap. */
export const EXPORT_TOO_LARGE = "exportSizeLimitExceeded";

/**
 * A doc's PDF: files.export, or, when Drive refuses that as over its 10 MB cap, the doc's export link (plan 99b79c6).
 * Any other refusal is thrown as it came.
 */
export async function exportPdf(api: GoogleApi, id: string): Promise<{ pdf: Buffer; exported: "export" | "link" }> {
  try {
    return { pdf: await api.driveExport(id, "application/pdf"), exported: "export" };
  } catch (error) {
    if (driveReason(error) !== EXPORT_TOO_LARGE || !api.driveExportLink) throw error;
    return { pdf: await api.driveExportLink(id, "application/pdf"), exported: "link" };
  }
}

/**
 * Build the weekend's doc here, upload it as a Google Doc into the private
 * previews folder (Google's conversion, as publishing has it), and export
 * its PDF: the very artefact Publish then publishes, byte for byte.
 */
export async function previewIssue(dir: string, friday: string, ctx: GoogleContext, reencode: Reencode | null, cropper: Cropper | null = null): Promise<Previewed> {
  const block = ctx.config().bmoretgif;
  if (!block) throw new GoogleError("there is no bmoretgif block in the config", "not_configured");
  const payload = await issuePayload(dir, friday, reencode);
  const printed = await fitIssue(payload.issue, payload.images, cropper);
  const layout = printedPages(printed.issue);
  const names = siteNames(ctx.config().bmoretgif);
  const docx = await issueDocx(printed.issue, printed.images, readIcons(dir, payload.issue), names);
  return withGoogle(ctx, async (api) => {
    try {
      const folder = await folderAt(api, ctx, [block.folder], null);
      const previews = await folderAt(api, ctx, [block.folder, PREVIEW_SUBFOLDER], folder);
      const doc = await api.driveCreate({ name: previewTitle(names.name, friday), mimeType: GDOC_MIME, parents: [previews] }, { mimeType: DOCX_MIME, body: docx });
      let exported: Awaited<ReturnType<typeof exportPdf>>;
      try {
        exported = await exportPdf(api, doc.id);
      } catch (error) {
        // A preview that failed leaves no doc behind (plan 99b79c6).
        await api.driveTrash(doc.id).catch(() => undefined);
        throw error;
      }
      const sent = Object.values(printed.images);
      return {
        docId: doc.id,
        pdf: exported.pdf,
        pdfBytes: exported.pdf.length,
        exported: exported.exported,
        images: sent.length,
        imagesDropped: payload.dropped,
        imageBytes: sent.reduce((sum, i) => sum + sizeOf(i), 0),
        ...printed.counts,
        cards: layout.cards,
        printedPages: layout.pages,
      };
    } catch (error) {
      throw failure("Drive", error);
    }
  });
}

/**
 * A preview made the published issue: its doc renamed and moved from the
 * previews folder into the block's, and its PDF's very bytes put in the
 * subfolder, so what is published is what was reviewed. A doc and PDF of
 * the same weekend there before are trashed first (never deleted).
 */
export async function publishPreview(friday: string, ctx: GoogleContext, preview: { docId: string; pdf: Buffer }): Promise<{ docUrl: string; pdfUrl: string }> {
  const block = ctx.config().bmoretgif;
  if (!block) throw new GoogleError("there is no bmoretgif block in the config", "not_configured");
  const names = siteNames(block);
  const title = issueTitle(names.name, friday);
  return withGoogle(ctx, async (api) => {
    try {
      const folder = await folderAt(api, ctx, [block.folder], null);
      const pdfFolder = await folderAt(api, ctx, [block.folder, names.name], folder);
      const previews = await folderAt(api, ctx, [block.folder, PREVIEW_SUBFOLDER], folder);
      const previous = [
        ...(await api.driveFind(`name = ${quoted(title)} and ${quoted(folder)} in parents and trashed = false`)),
        ...(await api.driveFind(`name = ${quoted(`${title}.pdf`)} and ${quoted(pdfFolder)} in parents and trashed = false`)),
      ].filter((file) => file.id !== preview.docId);
      for (const file of previous) await api.driveTrash(file.id);

      const doc = await api.driveMove(preview.docId, { name: title, addParent: folder, removeParent: previews });
      const pdf = await api.driveCreate({ name: `${title}.pdf`, parents: [pdfFolder] }, { mimeType: "application/pdf", body: preview.pdf });
      const docUrl = doc.webViewLink ?? `https://docs.google.com/document/d/${doc.id}/edit`;
      const pdfUrl = pdf.webViewLink ?? `https://drive.google.com/file/d/${pdf.id}/view`;
      if (!/^https:\/\//.test(docUrl) || !/^https:\/\//.test(pdfUrl)) throw new GoogleError("Drive answered without the doc and PDF links", "refused");
      return { docUrl, pdfUrl };
    } catch (error) {
      throw failure("Drive", error);
    }
  });
}

/**
 * The weekend's preview docs in the previews folder, not trashed: the clean-up trashes those no preview here claims
 * (plan 99b79c6), as a preview whose export failed before 6 November left them.
 */
export async function previewDocs(ctx: GoogleContext, friday: string): Promise<string[]> {
  const block = ctx.config().bmoretgif;
  if (!block) throw new GoogleError("there is no bmoretgif block in the config", "not_configured");
  return withGoogle(ctx, async (api) => {
    try {
      const folder = await folderAt(api, ctx, [block.folder], null);
      const previews = await folderAt(api, ctx, [block.folder, PREVIEW_SUBFOLDER], folder);
      const found = await api.driveList(`name = ${quoted(previewTitle(siteNames(block).name, friday))} and mimeType = ${quoted(GDOC_MIME)} and ${quoted(previews)} in parents and trashed = false`);
      return found.map((file) => file.id);
    } catch (error) {
      throw failure("Drive", error);
    }
  });
}

/** Previews no longer wanted, trashed in Drive (never deleted): the clean-up's (plan 316f530). */
export async function trashPreviews(ctx: GoogleContext, docIds: readonly string[]): Promise<void> {
  if (docIds.length === 0) return;
  await withGoogle(ctx, async (api) => {
    try {
      for (const id of docIds) await api.driveTrash(id);
    } catch (error) {
      throw failure("Drive", error);
    }
  });
}

/** A PDF in the public folder, under the archive's name "<site> YYYYMMDD.pdf". */
export interface ArchivePdf {
  friday: string;
  id: string;
  link: string;
}

/**
 * The public folder's PDFs (plan 359c0b6), one listing, and those `wanted`
 * downloaded, one at a time, each handed to `take` before the next is read:
 * one operation, so one token. A file under any other name is left out.
 */
export async function archivePdfs(
  ctx: GoogleContext,
  wanted: (pdf: ArchivePdf) => boolean,
  take: (pdf: ArchivePdf, bytes: Buffer) => Promise<void>,
): Promise<ArchivePdf[]> {
  const block = ctx.config().bmoretgif;
  if (!block) throw new GoogleError("there is no bmoretgif block in the config", "not_configured");
  return withGoogle(ctx, async (api) => {
    try {
      const folder = await folderAt(api, ctx, [block.folder], null);
      const pdfFolder = await folderAt(api, ctx, [block.folder, siteNames(block).name], folder);
      const listed = await api.driveList(`${quoted(pdfFolder)} in parents and mimeType = 'application/pdf' and trashed = false`);
      const pdfs = listed.flatMap((file) => {
        const friday = fridayOfPdf(siteNames(block).name, file.name ?? "");
        return friday ? [{ friday, id: file.id, link: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view` }] : [];
      });
      for (const pdf of pdfs) if (wanted(pdf)) await take(pdf, await api.driveDownload(pdf.id));
      return pdfs;
    } catch (error) {
      throw failure("Drive", error);
    }
  });
}

/** A preview made and published in one step: the doc and PDF published are the preview's (plan 316f530). */
export async function publishIssue(dir: string, friday: string, ctx: GoogleContext, reencode: Reencode | null, cropper: Cropper | null = null): Promise<Published> {
  const preview = await previewIssue(dir, friday, ctx, reencode, cropper);
  const published = await publishPreview(friday, ctx, preview);
  return { ...published, images: preview.images, imagesDropped: preview.imagesDropped, imageBytes: preview.imageBytes };
}
