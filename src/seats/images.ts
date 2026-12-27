/**
 * A site's own image, taken as bytes (card a1, plans 6575e96 and d12bdf2): the turn clicks the image's own download
 * control in the owner's Chrome, and the daemon takes the one new image file born in the download folder after the
 * click, checks it by its magic bytes (PNG, JPEG, WebP only), reads and hashes it, and moves it to the Trash, touching
 * nothing else there. None, or more than one candidate, or another type: that image has no file, left where it is.
 * No image bytes pass through the model; nothing here logs a file's name or content. Every folder call runs as its own
 * short process under FOLDER_MS (plan f41863a: a consent prompt could block it, and the daemon must never wait on one).
 *
 * Card f2 (plan 0b0def3): any file a reply offers by its own download control, of any type, the same way. A file is
 * never opened, run, unpacked or parsed: its bytes are read, measured and hashed, and its name reaches nothing but the
 * extension lookup (and the folder calls that address it). A file not taken says why (NotTaken) and never fails a turn.
 */
import { createHash } from "node:crypto";
import { guardedSpawn as spawn } from "../spawn-guard.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { kindOf } from "./files.ts";

/** The largest image taken, bloomwinnow's limit an object (contract 7b86ba2). */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** How long after a click its file is waited for. */
export const DOWNLOAD_WAIT_MS = 20_000;
/** At most this many images a reply (contract 7674d96). */
export const IMAGES_MAX = 4;

export interface TakenImage {
  mime: "image/png" | "image/jpeg" | "image/webp";
  ext: "png" | "jpg" | "webp";
  bytes: number;
  sha256: string;
  data: Buffer;
}

/** The image's type by its first bytes; null for anything else. */
export function imageKind(head: Uint8Array): Pick<TakenImage, "mime" | "ext"> | null {
  const at = (i: number, ...b: number[]) => b.every((x, k) => head[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mime: "image/png", ext: "png" };
  if (at(0, 0xff, 0xd8, 0xff)) return { mime: "image/jpeg", ext: "jpg" };
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return { mime: "image/webp", ext: "webp" };
  return null;
}

/** An image's bytes taken whole (card a1-2): its type by its first bytes, within the limit, hashed; null otherwise. */
export function imageOf(data: Buffer): TakenImage | null {
  const kind = imageKind(data.subarray(0, 16));
  if (!kind || data.length > IMAGE_MAX_BYTES) return null;
  return { ...kind, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), data };
}

/** The download folder: the config's, `~` expanded, else ~/Downloads (the manager's ruling: never Chrome's own files). */
export function downloadsDir(configured: string | null | undefined, platform: NodeJS.Platform = "darwin", home: string = homedir(), env: NodeJS.ProcessEnv = process.env, readText: (file: string) => string | null = readTextOrNull): string {
  // Card P1: on Linux the folder as the system reports it (`XDG_DOWNLOAD_DIR` in the user's user-dirs.dirs), else ~/Downloads. A Mac's is ~/Downloads, as before.
  if (!configured && platform !== "darwin") {
    const text = readText(join(env["XDG_CONFIG_HOME"] || join(home, ".config"), "user-dirs.dirs"));
    const line = text?.split("\n").map((l) => /^\s*XDG_DOWNLOAD_DIR\s*=\s*"([^"]+)"/.exec(l)?.[1]).find((v) => v !== undefined);
    const dir = line?.replace(/^\$HOME(?=\/|$)/, home);
    // Only an absolute folder: a relative or empty value is not one the system reported.
    if (dir && dir.startsWith("/")) return dir;
  }
  if (!configured) return join(home, "Downloads");
  return configured.startsWith("~/") ? join(home, configured.slice(2)) : configured;
}

function readTextOrNull(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Card P1: where a file that has been taken goes (never a permanent delete). A Mac's is `~/.Trash` and has no info folder; elsewhere it is the XDG trash
 * (`$XDG_DATA_HOME/Trash`, else `~/.local/share/Trash`): files in `files/`, each listed by a `.trashinfo` in `info/`.
 */
export function trashPlaces(platform: NodeJS.Platform = "darwin", home: string = homedir(), env: NodeJS.ProcessEnv = process.env): { trash: string; info?: string } {
  if (platform === "darwin") return { trash: join(home, ".Trash") };
  const base = join(env["XDG_DATA_HOME"] || join(home, ".local", "share"), "Trash");
  return { trash: join(base, "files"), info: join(base, "info") };
}

/** How long one folder call may take before it is killed and taken as refused ("blocked"). */
export const FOLDER_MS = 5_000;
/**
 * A read's own limit (card f2): a file up to 50 MB goes out as base64 on the call's stdout. The folder has answered a
 * listing by then, so no consent prompt waits on this one.
 */
export const FOLDER_READ_MS = 30_000;
/** The folder call's script, run by the daemon's own node. */
export const FOLDER_SCRIPT = fileURLToPath(new URL("./folder-call.ts", import.meta.url));

/** One folder call's answer, or "blocked" when it did not answer within its limit. */
export type FolderAnswer = Record<string, unknown> | "blocked";
export type FolderCall = (op: "list" | "read" | "trash" | "probe", args: Record<string, unknown>) => Promise<FolderAnswer>;

/** A folder call as its own process, killed after `timeoutMs` (plan f41863a); never on the daemon's thread. */
export function folderCall(op: string, args: Record<string, unknown>, opts: { timeoutMs?: number; script?: string } = {}): Promise<FolderAnswer> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ["--no-warnings", opts.script ?? FOLDER_SCRIPT, op, JSON.stringify(args)], { stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (answer: FolderAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(answer);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish("blocked");
    }, opts.timeoutMs ?? FOLDER_MS);
    timer.unref?.();
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => finish({ error: "spawn" }));
    child.on("close", () => {
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      } catch {
        finish({ error: "no answer" });
      }
    });
  });
}

export interface DownloadDeps {
  dir: string;
  /** Where a taken file goes: ~/.Trash by default (never a permanent delete). */
  trash?: string;
  /** Card P1: the XDG trash's info folder, where the trash is the XDG one (Linux); absent on a Mac. */
  trashInfo?: string;
  /** Card P1: the OS the daemon runs on, for the words of a refusal; absent, a Mac's. */
  platform?: NodeJS.Platform;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The folder call (folderCall by default); a stub in tests. */
  call?: FolderCall;
  /**
   * A folder the daemon may not use (plan a330465: a launchd agent may be refused ~/Downloads or ~/.Trash): its row
   * raised with words, cleared with null. Never a dialog answered, never a delete.
   */
  note?: (what: "read" | "trash", detail: string | null) => void;
}

/** The refusal's words in a row: its code, or "not answered within 5 s" for a call that blocked. */
const refusedWords = (answer: FolderAnswer, platform: NodeJS.Platform = "darwin") => (answer === "blocked" ? `it was not answered within ${FOLDER_MS / 1000} s${platform === "darwin" ? "; a prompt may be waiting on the mini's screen" : ""}` : `${String(answer["error"])}`);

/**
 * Whether the daemon itself can list the download folder and write into the Trash (plan a330465), by its own process's
 * rights: "ok", a refusal's code, or "blocked". Lists and checks only; writes nothing; never on the daemon's thread.
 */
export async function probeFolders(dir: string, trash = join(homedir(), ".Trash"), call: FolderCall = folderCall, info?: string): Promise<{ read: string; trash: string }> {
  const answer = await call("probe", { dir, trash, ...(info ? { info } : {}) });
  if (answer === "blocked") return { read: "blocked", trash: "blocked" };
  if (answer["error"]) return { read: String(answer["error"]), trash: String(answer["error"]) };
  return { read: String(answer["read"]), trash: String(answer["trash"]) };
}

/**
 * Card f2 (plan 0b0def3, the manager's six limits): why a file a reply showed did not come back. `unclicked` the click
 * step did not end in a click; `none` no new file and no partial one within its wait; `held` the same after an earlier
 * click of this turn made a file (Chrome may be asking whether the site may download several files, and nothing of
 * ours answers it); `partial` still downloading at the turn's own deadline, left where it is; `unconfirmed` the same
 * under Chrome's "Unconfirmed" name (its warning on a file it calls dangerous, which nothing of ours answers); `several`
 * more than one new file, all left; `large` over 50 MB a file; `full` over 200 MB an answer; `type` not an image by its
 * first bytes where an image was asked for; `folder` the folder not readable, or not ready so nothing was tried;
 * `unread` its bytes could not be read; `cap` past the count a reply may bring. Card f3 (the manager, after worker
 * two's reading for §5): `noWay` a picture this site and chat give no way back for (no Copy image there, no download
 * control of its own: claude.ai, chatgpt.com's temporary chat); `caller` a caller whose answer carries no bytes
 * (googlong's), so nothing is clicked or copied for it.
 */
export type NotTaken = "unclicked" | "none" | "held" | "partial" | "unconfirmed" | "several" | "large" | "full" | "type" | "folder" | "unread" | "cap" | "noWay" | "caller";

/** A file's kind in an answer: kindOf's, with `other` for whatever it calls binary or does not know (card f2). */
export type TakenKind = "image" | "pdf" | "text" | "audio" | "video" | "other";

/** A downloaded file taken as bytes (card f2): never opened, run, unpacked or parsed; its kind by its extension. */
export interface TakenFile {
  kind: TakenKind;
  mime: string;
  ext: string;
  bytes: number;
  sha256: string;
  data: Buffer;
}

export type Take = { file: TakenFile } | { missed: NotTaken };

export interface TakeOptions {
  /** An image asked for (card a1): its type by its first bytes, PNG, JPEG or WebP only, and IMAGE_MAX_BYTES. */
  image?: boolean;
  /** The longest wait for the file to finish: the turn's own time left, at most. */
  waitMs?: number;
  /** How long a click may show nothing at all (no file, no partial one) before it is `none`. */
  noneMs?: number;
  /** The largest file taken (FILE_CAPS.bytes for any type). */
  maxBytes?: number;
  /** An earlier click of this turn made a file: a click that makes none now is `held`. */
  after?: boolean;
}

/** How long a click may show nothing before it is no file (card f2): Chrome writes its partial file at once. */
export const DOWNLOAD_NONE_MS = 10_000;

/**
 * The types an extension names (card f2): only the extension, letters and digits, at most 10. The kinds kindOf does
 * not tell apart go as `other` with their type; an extension not here is `other`, application/octet-stream.
 */
const BY_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", heic: "image/heic", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff",
  pdf: "application/pdf",
  txt: "text/plain", md: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values", html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", ts: "application/typescript", py: "text/x-python", json: "application/json", xml: "application/xml", yaml: "application/yaml", yml: "application/yaml", toml: "application/toml", sql: "application/sql", sh: "application/x-sh", tex: "text/x-tex", ics: "text/calendar",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** A downloaded file's extension and type from its name's last extension only (card f2 limit 1); `bin` where none. */
export function fileTypeOf(name: string): { ext: string; mime: string; kind: TakenKind } {
  const ext = /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase() ?? "bin";
  const mime = BY_EXT[ext] ?? "application/octet-stream";
  const k = kindOf(mime);
  return { ext, mime, kind: k === "binary" ? "other" : (k as TakenKind) };
}

/**
 * The one new file born in the folder at or after `since` (the turn's own click), taken: waited for while Chrome writes
 * it (no partial file beside it), settled (its size the same on two looks), its size checked before it is read, read as
 * bytes, hashed, and moved to the Trash. Nothing else in the folder is touched; a file not taken is left where it is,
 * except one over its limit, which this click made and goes to the Trash unread. A folder refused or not answered in
 * time is `folder` and a row; a Trash refused leaves the file where it is, with a row, and it is still taken.
 */
export async function takeFile(deps: DownloadDeps, since: number, opts: TakeOptions = {}): Promise<Take> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const call: FolderCall = deps.call ?? ((op, args) => folderCall(op, args, op === "read" ? { timeoutMs: FOLDER_READ_MS } : {}));
  const trash = deps.trash ?? join(homedir(), ".Trash");
  const started = now();
  const deadline = started + (opts.waitMs ?? DOWNLOAD_WAIT_MS);
  const noneBy = started + (opts.noneMs ?? DOWNLOAD_NONE_MS);
  const max = opts.maxBytes ?? IMAGE_MAX_BYTES;
  let seen: { name: string; size: number } | null = null;
  let partial = false;
  let unconfirmed = false;
  for (;;) {
    const listed = await call("list", { dir: deps.dir, since });
    if (listed === "blocked" || listed["error"]) {
      // A folder the daemon may not read, or one whose call did not answer: no file, and one row (plans a330465, f41863a).
      deps.note?.("read", `the daemon may not read ${deps.dir} (${refusedWords(listed, deps.platform)}), so a seat's files cannot be taken; ${(deps.platform ?? "darwin") === "darwin" ? "grant it that folder in System Settings, Privacy & Security, Files and Folders" : "give the daemon's user read access to it, or name another folder in seats.downloads_dir"}`);
      return { missed: "folder" };
    }
    deps.note?.("read", null);
    const fresh = (listed["files"] as { name: string; size: number }[]) ?? [];
    partial = listed["partial"] === true;
    unconfirmed = listed["unconfirmed"] === true;
    if (fresh.length > 1) return { missed: "several" };
    if (fresh.length === 1 && !partial) {
      const one = fresh[0]!;
      if (seen && seen.name === one.name && seen.size === one.size) return take(join(deps.dir, one.name), one.name, one.size, trash, call, deps, opts.image === true, max);
      seen = one;
    }
    const t = now();
    if (t >= deadline) return { missed: unconfirmed ? "unconfirmed" : partial ? "partial" : seen ? "partial" : opts.after ? "held" : "none" };
    // Nothing at all since the click, for long enough: no file (Chrome writes its partial file at once).
    if (!partial && fresh.length === 0 && !seen && t >= noneBy) return { missed: opts.after ? "held" : "none" };
    await sleep(1_000);
  }
}

/**
 * The one new image file born in the folder at or after `since`, taken (card a1): takeFile for an image, null where
 * none came. Kept for the image's own callers.
 */
export async function takeDownload(deps: DownloadDeps, since: number, waitMs = DOWNLOAD_WAIT_MS): Promise<TakenImage | null> {
  const got = await takeFile(deps, since, { image: true, waitMs, noneMs: waitMs });
  if (!("file" in got)) return null;
  const f = got.file;
  return { mime: f.mime as TakenImage["mime"], ext: f.ext as TakenImage["ext"], bytes: f.bytes, sha256: f.sha256, data: f.data };
}

async function take(path: string, name: string, size: number, trash: string, call: FolderCall, deps: DownloadDeps, image: boolean, max: number): Promise<Take> {
  // Over its limit by its listed size: this click's own file, to the Trash unread (limit 6).
  if (size > max) {
    await toTrash(path, trash, call, deps);
    return { missed: "large" };
  }
  const read = await call("read", { path });
  if (read === "blocked" || typeof read["data"] !== "string") return { missed: "unread" };
  const data = Buffer.from(read["data"], "base64");
  let type: { ext: string; mime: string; kind: TakenKind };
  if (image) {
    // An image asked for: its type by its first bytes (card a1); anything else is left where it is.
    const kind = imageKind(data.subarray(0, 16));
    if (!kind) return { missed: "type" };
    type = { ...kind, kind: "image" };
  } else {
    type = fileTypeOf(name);
  }
  if (data.length > max) {
    await toTrash(path, trash, call, deps);
    return { missed: "large" };
  }
  const sha256 = createHash("sha256").update(data).digest("hex");
  await toTrash(path, trash, call, deps);
  return { file: { ...type, bytes: data.length, sha256, data } };
}

/**
 * Moved to the Trash under its own name, or with a suffix where that is taken; never a permanent delete. A Trash the
 * daemon may not write, or a move not answered in time, leaves the file where it is, with a row (plan a330465).
 */
async function toTrash(path: string, trash: string, call: FolderCall, deps: DownloadDeps): Promise<void> {
  const moved = await call("trash", { path, trash, ...(deps.trashInfo ? { info: deps.trashInfo } : {}) });
  if (moved !== "blocked" && moved["ok"] === true) {
    deps.note?.("trash", null);
    return;
  }
  deps.note?.("trash", `the daemon could not move a seat's file to the Trash (${refusedWords(moved, deps.platform)}); it was read and is left in ${deps.dir}, for the owner to remove`);
}
