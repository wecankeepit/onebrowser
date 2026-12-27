/**
 * Files into a seat (card u2, plan 65e29de; contract, the onebrowser entry "the names for files in"): a request's file
 * claims, the checks on the bytes before anything opens, and the turn's own folder for them.
 *
 * A claim is `{n, kind, mime, bytes, sha256, name, path}`, n counting from 1 in order. The bytes come from bloomwinnow's
 * outbox (the bridge's one get) or, on the local route only, inline. They are checked against the claim for length,
 * sha256 and the image type their first bytes show, and written to a folder of the daemon's own (0700) under the
 * system's temporary folder, one a turn, removed when the turn ends whatever the outcome, and at start for any a turn
 * that died left. Records and events keep n, kind, bytes and sha256; never a name, never bytes.
 */
import { createHash } from "node:crypto";
import { chmodSync, closeSync, createReadStream, createWriteStream, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DATA_DIR } from "../paths.ts";
import { basename, dirname, join } from "node:path";
import type { FileKind } from "./catalog.ts";

/** A file a request names (contract: the same six facts as an answer's artifact, and its order). */
export interface SeatFileClaim {
  n: number;
  kind: string;
  mime: string;
  bytes: number;
  sha256: string;
  name: string;
  path: string;
  /** The local route's bytes, given inline; never from the bridge. */
  data?: Buffer;
  /** The local route's `local_path`: the base name of a file in the local-in folder, read when the turn fetches its files; never from the bridge. */
  localFile?: string;
}

/** Why a file was refused (`file_refused`, `detail.kind`): agreed with bloomwinnow. */
export type FileRefusal = "type" | "size" | "count" | "fetch" | "hash" | "site";

/** A file checked and written for the turn: its claim's n, its path in the turn's folder, and its facts. */
export interface SeatFile {
  n: number;
  kind: string;
  mime: string;
  bytes: number;
  sha256: string;
  file: string;
  /** Card x6: this file is part `i` of `of` cut from the caller's file `source` (its own n); absent for a file as the caller sent it. */
  part?: { source: number; i: number; of: number };
}

/**
 * An outbox answer longer than its claim (plan bc44651), told by its content-length before the body is read: refused
 * `file_refused`, kind `size`, the body never read.
 */
export class FileTooLarge extends Error {
  readonly bytes: number;
  constructor(bytes: number) {
    super(`the answer is ${bytes} bytes`);
    this.name = "FileTooLarge";
    this.bytes = bytes;
  }
}

/** The image type the bytes' first bytes show, or null. */
export function imageMime(data: Buffer): string | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 12 && data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (data.length >= 6 && /^GIF8[79]a$/.test(data.subarray(0, 6).toString("latin1"))) return "image/gif";
  return null;
}

/** Card f1: the text types that are not text/*: data and code. */
const TEXT_TYPES = /^application\/(?:json|xml|javascript|x-javascript|typescript|x-typescript|x-yaml|yaml|x-sh|x-shellscript|sql|csv|markdown|x-python|x-toml|toml|x-httpd-php|graphql|ld\+json)$/;

/**
 * Card f1 (plan c4e6864): a file's kind from its type: an SVG is text (it has no image magic); any other image/* an
 * image; application/pdf a pdf; text/* and the common data and code types text; audio/*, video/*; anything else binary.
 */
export function kindOf(mime: string): FileKind {
  const m = mime.toLowerCase().split(";")[0]!.trim();
  if (m === "image/svg+xml") return "text";
  if (m.startsWith("image/")) return "image";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("text/") || TEXT_TYPES.test(m)) return "text";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  return "binary";
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg", "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv", "text/html": "html", "application/json": "json", "audio/mpeg": "mp3", "video/mp4": "mp4" };

/** Card f1: a file's extension: the claim's own name's where it is plain (1 to 8 letters or digits), else its type's. */
export function extOf(claim: Pick<SeatFileClaim, "name" | "mime">): string {
  const own = /\.([a-z0-9]{1,8})$/i.exec(claim.name)?.[1];
  return own ? own.toLowerCase() : (EXT[claim.mime.toLowerCase()] ?? "bin");
}

/** What a file's bytes show, however they were read: whole in memory, or streamed past (card x4: no whole file in memory). */
export interface FileFacts {
  bytes: number;
  sha256: string;
  /** Its first bytes (at most 16): enough for an image's type and a pdf's magic. */
  head: Buffer;
  /** Valid UTF-8 without NUL; only read for a text kind. */
  textOk: boolean;
}

/** The facts of bytes held whole. */
export function factsOf(data: Buffer): FileFacts {
  let textOk = !data.includes(0);
  if (textOk) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      textOk = false;
    }
  }
  return { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), head: data.subarray(0, 16), textOk };
}

/**
 * The claim against what the bytes show: null when they hold, else why not. Every kind: the length and the sha256
 * (`hash`). By kind (card f1): an image's first bytes its type; a pdf's "%PDF-"; text valid UTF-8 without NUL (`type`).
 */
export function checkFacts(claim: SeatFileClaim, facts: FileFacts): { kind: FileRefusal; detail: string } | null {
  if (facts.bytes !== claim.bytes) return { kind: "hash", detail: `file ${claim.n} is ${facts.bytes} bytes, not the ${claim.bytes} its request says` };
  if (facts.sha256 !== claim.sha256.toLowerCase()) return { kind: "hash", detail: `file ${claim.n}'s sha256 is not the one its request says` };
  const kind = kindOf(claim.mime);
  if (kind === "image") {
    const shown = imageMime(facts.head);
    if (shown !== claim.mime) return { kind: "type", detail: `file ${claim.n}'s bytes are ${shown ?? "no image type we take"}, not the ${claim.mime} its request says` };
  }
  if (kind === "pdf" && facts.head.subarray(0, 5).toString("latin1") !== "%PDF-") return { kind: "type", detail: `file ${claim.n}'s bytes are not a pdf's, as its request says` };
  if (kind === "text" && !facts.textOk) return { kind: "type", detail: `file ${claim.n}'s bytes are not UTF-8 text without NUL, as its request's type says` };
  return null;
}

/** The claim's bytes, held whole, against the claim (see checkFacts). */
export function checkFile(claim: SeatFileClaim, data: Buffer): { kind: FileRefusal; detail: string } | null {
  return checkFacts(claim, factsOf(data));
}

/**
 * A pass-through that counts, hashes, keeps the first 16 bytes and (for a text kind) checks UTF-8 and NUL as the bytes go by,
 * ending at once, with FileTooLarge, when they pass `limit`: so a file of hundreds of megabytes is never held whole.
 */
class Scan extends Transform {
  bytes = 0;
  readonly #hash = createHash("sha256");
  readonly #head: Buffer[] = [];
  #headLength = 0;
  readonly #decoder = new TextDecoder("utf-8", { fatal: true });
  #textOk = true;
  readonly #text: boolean;
  readonly #limit: number;
  constructor(text: boolean, limit: number) {
    super();
    this.#text = text;
    this.#limit = limit;
  }
  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null, data?: Buffer) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.#limit) return done(new FileTooLarge(this.bytes));
    this.#hash.update(chunk);
    if (this.#headLength < 16) {
      this.#head.push(chunk.subarray(0, 16 - this.#headLength));
      this.#headLength += Math.min(chunk.length, 16 - this.#headLength);
    }
    if (this.#text && this.#textOk) {
      if (chunk.includes(0)) this.#textOk = false;
      else {
        try {
          this.#decoder.decode(chunk, { stream: true });
        } catch {
          this.#textOk = false;
        }
      }
    }
    done(null, chunk);
  }
  override _flush(done: (error?: Error | null) => void): void {
    if (this.#text && this.#textOk) {
      try {
        this.#decoder.decode();
      } catch {
        this.#textOk = false;
      }
    }
    done();
  }
  facts(): FileFacts {
    return { bytes: this.bytes, sha256: this.#hash.digest("hex"), head: Buffer.concat(this.#head), textOk: this.#textOk };
  }
}

/**
 * A file copied to `dest` (0600) by a stream, its facts taken as it goes (card x4, a `local_path`): never held whole. More than
 * `limit` bytes ends the copy with FileTooLarge. A failure removes the partial file and throws.
 */
export async function copyScanned(src: string, dest: string, claim: Pick<SeatFileClaim, "mime">, limit: number): Promise<FileFacts> {
  const scan = new Scan(kindOf(claim.mime) === "text", limit);
  try {
    await pipeline(createReadStream(src), scan, createWriteStream(dest, { mode: 0o600 }));
  } catch (error) {
    rmSync(dest, { force: true });
    throw error;
  }
  return scan.facts();
}

/** The facts of a file already on disk whose length and sum are known (a download's): its head, and for a text kind a pass for UTF-8. */
export async function factsOfFile(file: string, claim: Pick<SeatFileClaim, "mime">, known: { bytes: number; sha256: string }): Promise<FileFacts> {
  const fd = openSync(file, "r");
  const head = Buffer.alloc(16);
  let got = 0;
  try {
    got = readSync(fd, head, 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  let textOk = true;
  if (kindOf(claim.mime) === "text") {
    const scan = new Scan(true, Number.MAX_SAFE_INTEGER);
    await pipeline(createReadStream(file), scan, new Transform({ transform: (_chunk, _encoding, done) => done() }));
    textOk = scan.facts().textOk;
  }
  return { bytes: known.bytes, sha256: known.sha256, head: head.subarray(0, got), textOk };
}

/**
 * The parent of every turn's folder: the daemon's own, under its data folder (the data disk, not the internal one: a file may be
 * hundreds of megabytes). `ONEBROWSER_DATA_DIR` moves it with everything else there.
 */
export function filesRoot(): string {
  return join(DATA_DIR, "seat-files");
}

/** At start: any folder a turn that died left, removed. The local-in folder (a person's own files) is not a turn's and stays. */
export function sweepFiles(root = filesRoot()): void {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) if (name.startsWith("turn-")) rmSync(join(root, name), { recursive: true, force: true });
}

/** The folder a local request's `local_path` names a file in (card x3): under the files folder, made 0700. */
export function localInRoot(root = filesRoot()): string {
  return join(root, "local-in");
}

/**
 * A `local_path` (card x3): the base name of a file sitting directly in the local-in folder. A separator, `..`, a name that is
 * not its own base name, a symlink (the file or the folder), anything that is not a regular file, or a real path that is not
 * directly in the folder's own real path is refused. The folder is made 0700 here. Returns the file's real path and size, or why not.
 */
export function localFileOf(name: unknown, root = localInRoot()): { file: string; bytes: number } | string {
  if (typeof name !== "string" || !name.trim()) return "must be a file's name";
  if (name.includes("/") || name.includes("\\") || name.includes("\0") || name === "." || name === ".." || name.includes("..") || basename(name) !== name || name.length > 255) {
    return "must be a file's base name only: no separator and no ..";
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (lstatSync(root).isSymbolicLink()) return "is in a local-in folder that is a symlink, which is not taken";
  chmodSync(root, 0o700);
  const file = join(root, name);
  let info;
  try {
    info = lstatSync(file);
  } catch {
    return "names no file in the local-in folder";
  }
  if (info.isSymbolicLink()) return "names a symlink, which is not taken";
  if (!info.isFile()) return "names something that is not a regular file";
  let real: string;
  try {
    real = realpathSync(file);
    if (dirname(real) !== realpathSync(root)) return "is not directly in the local-in folder";
  } catch {
    return "names no file in the local-in folder";
  }
  return { file: real, bytes: info.size };
}

/** A turn's own folder: 0700, its parent too, under the files root. */
export function makeTurnDir(root = filesRoot()): string {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const dir = mkdtempSync(join(root, "turn-"));
  chmodSync(dir, 0o700);
  return dir;
}

/** Where a claim's file goes in the turn's folder, so the page shows its order: `<n>.<ext>`. */
export function turnFilePath(dir: string, claim: Pick<SeatFileClaim, "n" | "name" | "mime">): string {
  return join(dir, `${claim.n}.${extOf(claim)}`);
}

/** A turn's folder (0700, its parent too) with each checked file written as `<n>.<ext>`, so the page shows its order. */
export function writeFiles(files: readonly { claim: SeatFileClaim; data: Buffer }[], root = filesRoot()): { dir: string; files: SeatFile[] } {
  const dir = makeTurnDir(root);
  const out: SeatFile[] = [];
  for (const { claim, data } of files) {
    const file = turnFilePath(dir, claim);
    writeFileSync(file, data, { mode: 0o600 });
    out.push({ n: claim.n, kind: claim.kind, mime: claim.mime, bytes: data.length, sha256: claim.sha256.toLowerCase(), file });
  }
  return { dir, files: out };
}

/** The turn's folder removed. */
export function removeFiles(dir: string | null): void {
  if (dir) rmSync(dir, { recursive: true, force: true });
}

/** A file's facts as records keep them: n, kind, bytes and sha256 only. */
export function fileFacts(files: readonly SeatFile[]): string {
  return files.map((f) => `${f.n} ${f.kind} ${f.bytes} bytes sha256 ${f.sha256}`).join(", ");
}
