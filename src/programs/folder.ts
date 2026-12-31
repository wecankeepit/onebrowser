/**
 * A program turn's working folder (program seats, plan 09565ab): a fresh one for each turn, as the program's starting
 * directory, with nothing else of the mini in it. Files in go to `inbox/`; whatever the program wrote anywhere else in
 * the folder is the turn's artifacts. It sits under the daemon's data folder, outside `run/` (snapshot.sh --prune removes
 * a folder it does not know there), and is removed when the turn ends however it ends, and any a dead turn left are removed
 * at start. A program's own MCP file goes beside the folder, not in it, so it is never an artifact.
 *
 * A turn whose model is told its folder's path (a boxed one, src/programs/codex-box.ts) goes in the computer's temporary folder instead (`unnamedRoot`).
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join, relative, sep } from "node:path";
import { HERMES_TAKES } from "./hermes.ts";

export const FOLDER_PREFIX = "turn_";
export const INBOX = "inbox";
/** Artifacts: at most this many files and this many bytes a file (first figures, the manager's to move). */
export const ARTIFACT_MAX_FILES = 20;
export const ARTIFACT_MAX_BYTES = 20 * 1024 * 1024;
/**
 * Contract program-seats §20 (ruled 7 December: 400 MB for antigravity): the video and audio types a turn of
 * ours has carried to antigravity, each up to this many bytes; its reader opens a video itself (past 100 MB it cuts the file
 * with ffmpeg). Images and every other surface stay at ARTIFACT_MAX_BYTES.
 */
export const PROGRAM_MEDIA_MAX_BYTES = 400 * 1024 * 1024;
export const PROGRAM_MEDIA_MIMES = ["video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp4", "audio/wav"] as const;

/**
 * Card FP1 (contract program-seats §31): the document types a program may be given, by the word the config uses for each. `pdf` is a kind of its own; the
 * two office types are the whole of `binary` here, which never means any other file.
 */
export const DOCUMENT_MIMES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;
export type DocumentType = keyof typeof DOCUMENT_MIMES;

/**
 * Contract program-seats §20 (a2fde4d): a program turn's files together, on every surface, so a turn folder never holds
 * twenty files of 400 MB. The turn folder is on the data disk, not the internal one.
 */
export const PROGRAM_TURN_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** The most bytes one file of this type may be for this surface. */
export function programFileCap(surface: string, mime: string, options: { cloudAudio?: boolean } = {}): number {
  const type = mime.toLowerCase().split(";")[0]!.trim();
  if (!(PROGRAM_MEDIA_MIMES as readonly string[]).includes(type)) return ARTIFACT_MAX_BYTES;
  if (surface === "antigravity") return PROGRAM_MEDIA_MAX_BYTES;
  // Card C2 (contract §23): codex's audio goes to Codex Cloud, converted and cut first, while `cloud_audio` is set in config; its video is not carried.
  if (surface === "codex" && options.cloudAudio && type.startsWith("audio/")) return PROGRAM_MEDIA_MAX_BYTES;
  // Card H2 (contract §21): hermes's audio and video get the media cap once a measured turn has put the kind in HERMES_TAKES.
  return surface === "hermes" && (HERMES_TAKES.measured as string[]).includes(type.slice(0, type.indexOf("/"))) ? PROGRAM_MEDIA_MAX_BYTES : ARTIFACT_MAX_BYTES;
}

/** A request id as a folder name: word characters and hyphens, at most 60, and never empty. */
export function folderStem(requestId: string): string {
  const stem = requestId.replace(/[^\w-]/g, "_").slice(0, 60);
  return stem || "x";
}

export interface TurnFolder {
  /** The turn's working folder: the program's cwd. */
  dir: string;
  /** A folder beside it for the turn's own config files; outside the artifacts. */
  aside: string;
}

/** A new folder (0700) and its aside, under `root`; the name carries random bytes, so no two turns share one. */
export function makeTurnFolder(root: string, requestId: string): TurnFolder {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const name = `${FOLDER_PREFIX}${folderStem(requestId)}_${randomBytes(4).toString("hex")}`;
  const dir = join(root, name);
  const aside = join(root, `${name}.aside`);
  mkdirSync(dir, { mode: 0o700 });
  mkdirSync(aside, { mode: 0o700 });
  chmodSync(dir, 0o700);
  chmodSync(aside, 0o700);
  return { dir, aside };
}

/** Where `root`'s folders of that kind are: under a name made from it, so that each daemon has its own and sweeps only its own. */
function unnamedPath(root: string, temporary: string, home: string): string {
  const [there, theirs] = [realpathSync(temporary), existsSync(home) ? realpathSync(home) : home];
  // A temporary folder set inside the home would name them after all.
  const base = there === theirs || there.startsWith(theirs + sep) ? realpathSync("/tmp") : there;
  return join(base, `onebrowser-turns-${createHash("sha256").update(root).digest("hex").slice(0, 16)}`);
}

/**
 * The root for a turn whose model is told its folder's path: the data folder lies under the person's home on most computers, and its path then names their account. A folder in the
 * computer's temporary one, this account's alone (0700). Null on Windows, and where what lies at that name isn't a folder of ours (another account of the computer made it first): the
 * turn then goes under `root` like any other. `make: false` looks without making it.
 */
export function unnamedRoot(root: string, options: { make?: boolean; temporary?: string; home?: string } = {}): string | null {
  if (process.platform === "win32") return null;
  try {
    const path = unnamedPath(root, options.temporary ?? tmpdir(), options.home ?? homedir());
    if (options.make !== false) mkdirSync(path, { recursive: true, mode: 0o700 });
    const seen = lstatSync(path);
    if (!seen.isDirectory() || seen.uid !== process.getuid!()) return null;
    chmodSync(path, 0o700);
    return path;
  } catch {
    return null;
  }
}

/** A file name safe to write in the inbox: its base name, word characters, dots and hyphens, at most 80. */
export function safeName(name: string): string {
  const base = basename(name.replace(/\\/g, "/")).replace(/[^\w.-]/g, "_").replace(/^\.+/, "").slice(0, 80);
  return base || "file";
}

/** Where inbox file n of a turn goes: `inbox/<n>-<name>` (its folder made, 0700). */
export function inboxPath(folder: TurnFolder, n: number, name: string): string {
  const dir = join(folder.dir, INBOX);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, `${n}-${safeName(name)}`);
}

/** One inbox file: written 0600 as `inbox/<n>-<name>`; its path. */
export function writeInboxFile(folder: TurnFolder, n: number, name: string, data: Buffer): string {
  const file = inboxPath(folder, n, name);
  writeFileSync(file, data, { mode: 0o600 });
  return file;
}

export interface Artifact {
  name: string;
  mime: string;
  bytes: number;
  sha256: string;
  /** Where it is now, for the bridge's upload; never sent to a client. */
  file: string;
}

const MIMES: Record<string, string> = {
  ".txt": "text/plain", ".md": "text/markdown", ".json": "application/json", ".csv": "text/csv", ".html": "text/html",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".pdf": "application/pdf", ".zip": "application/zip", ".py": "text/x-python", ".ts": "text/plain", ".js": "text/javascript",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg",
};

export interface ArtifactList {
  artifacts: Artifact[];
  /** Files left out for the caps, by reason, so the answer can say it. */
  skipped: { count: number; oversize: number };
}

/**
 * The files a program wrote in the folder, outside `inbox/`, regular files only (a link is never followed), in path
 * order, at most ARTIFACT_MAX_FILES of at most ARTIFACT_MAX_BYTES each.
 */
export function listArtifacts(folder: TurnFolder): ArtifactList {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (dir === folder.dir && entry.name === INBOX) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) found.push(path);
    }
  };
  if (existsSync(folder.dir)) walk(folder.dir);
  const artifacts: Artifact[] = [];
  let oversize = 0;
  let skipped = 0;
  for (const file of found) {
    const size = lstatSync(file).size;
    if (size > ARTIFACT_MAX_BYTES) {
      oversize++;
      continue;
    }
    if (artifacts.length >= ARTIFACT_MAX_FILES) {
      skipped++;
      continue;
    }
    const data = readFileSync(file);
    artifacts.push({ name: relative(folder.dir, file), mime: MIMES[extname(file).toLowerCase()] ?? "application/octet-stream", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), file });
  }
  return { artifacts, skipped: { count: skipped + oversize, oversize } };
}

/** The turn's folder and its aside, removed; never throws. */
export function removeTurnFolder(folder: TurnFolder): void {
  for (const path of [folder.dir, folder.aside]) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      /* a folder that cannot be removed is swept at the next start */
    }
  }
}

/** At start: every turn folder under `root` a dead turn left; how many. */
export function sweepTurnFolders(root: string): number {
  if (!existsSync(root)) return 0;
  let removed = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith(FOLDER_PREFIX)) {
      try {
        rmSync(join(root, entry.name), { recursive: true, force: true });
        removed++;
      } catch {
        /* left for the next start */
      }
    }
  }
  return removed;
}
