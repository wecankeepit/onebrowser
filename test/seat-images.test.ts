/**
 * A site's image taken as bytes (card a1, plans 6575e96 and d12bdf2): by its type's first bytes only; the one new file
 * born in the download folder after the click, settled, read, hashed and moved to the Trash; nothing else touched.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { DOWNLOAD_NONE_MS, downloadsDir, fileTypeOf, folderCall, FOLDER_MS, imageKind, IMAGE_MAX_BYTES, probeFolders, takeDownload, takeFile } from "../src/seats/images.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 1)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(20)]);

let dir: string;
let downloads: string;
let trash: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "seat-images-"));
  downloads = join(dir, "Downloads");
  trash = join(dir, "Trash");
  mkdirSync(downloads);
  mkdirSync(trash);
});
afterEach(() => {
  for (const d of [downloads, trash]) if (existsSync(d)) chmodSync(d, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

// No real waiting: each sleep moves a fake clock on. Each look at the folder is still a real folder call, its own node
// process (about 60 ms idle, far more on a loaded machine), so a test's waits are kept to a few looks: a 30 s deadline
// was 31 processes a call, and one test of two such calls ran past vitest's 5 s on a busy machine (card f1).
function deps() {
  let t = Date.now();
  return { dir: downloads, trash, now: () => t, sleep: async (ms: number) => void (t += ms) };
}

/** The real folder call, its looks at the folder counted. */
function counted() {
  const ops: string[] = [];
  const call = (op: "list" | "read" | "trash" | "probe", args: Record<string, unknown>) => (ops.push(op), folderCall(op, args));
  return { call, lists: () => ops.filter((op) => op === "list").length };
}

describe("an image's type, by its first bytes only", () => {
  it("knows PNG, JPEG and WebP, and nothing else", () => {
    expect(imageKind(PNG)).toEqual({ mime: "image/png", ext: "png" });
    expect(imageKind(JPEG)).toEqual({ mime: "image/jpeg", ext: "jpg" });
    expect(imageKind(WEBP)).toEqual({ mime: "image/webp", ext: "webp" });
    expect(imageKind(Buffer.from("GIF89a"))).toBeNull();
    expect(imageKind(Buffer.from("<svg"))).toBeNull();
  });
});

describe("the one new file in the download folder (card a1)", () => {
  it("takes the one new image born after the click, hashes it and moves it to the Trash", async () => {
    const since = Date.now() - 1_000;
    writeFileSync(join(downloads, "Gemini_Generated_Image.png"), PNG);
    const taken = await takeDownload(deps(), since);
    expect(taken).toMatchObject({ mime: "image/png", ext: "png", bytes: PNG.length, sha256: createHash("sha256").update(PNG).digest("hex") });
    expect(taken!.data.equals(PNG)).toBe(true);
    expect(readdirSync(downloads)).toEqual([]);
    expect(readdirSync(trash)).toEqual(["Gemini_Generated_Image.png"]);
  });

  it("leaves the folder alone when there is more than one new file, none, or one that is not an image", async () => {
    const since = Date.now() - 1_000;
    writeFileSync(join(downloads, "a.png"), PNG);
    writeFileSync(join(downloads, "b.png"), PNG);
    expect(await takeDownload(deps(), since)).toBeNull();
    expect(readdirSync(downloads).sort()).toEqual(["a.png", "b.png"]);
    rmSync(join(downloads, "a.png"));
    rmSync(join(downloads, "b.png"));
    expect(await takeDownload(deps(), since, 2_000)).toBeNull();
    writeFileSync(join(downloads, "notes.txt"), "hello");
    expect(await takeDownload(deps(), since)).toBeNull();
    expect(readdirSync(downloads)).toEqual(["notes.txt"]);
    expect(readdirSync(trash)).toEqual([]);
  });

  it("ignores files older than the click, and waits while one is still being written", async () => {
    writeFileSync(join(downloads, "old.png"), PNG);
    const since = Date.now() + 60_000;
    expect(await takeDownload(deps(), since, 2_000)).toBeNull();
    expect(existsSync(join(downloads, "old.png"))).toBe(true);
    const now = Date.now() - 1_000;
    rmSync(join(downloads, "old.png"));
    writeFileSync(join(downloads, "x.png.crdownload"), PNG);
    expect(await takeDownload(deps(), now, 2_000)).toBeNull();
    expect(existsSync(join(downloads, "x.png.crdownload"))).toBe(true);
  });

  // A launchd agent may be refused ~/Downloads or ~/.Trash (plan a330465); a folder's own permissions refuse the same way.
  it("takes no file from a folder it may not read, and raises the row asking for it", async () => {
    const notes: [string, string | null][] = [];
    chmodSync(downloads, 0o000);
    expect(await takeDownload({ ...deps(), note: (what, detail) => notes.push([what, detail]) }, Date.now() - 1_000)).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]![0]).toBe("read");
    expect(notes[0]![1]).toMatch(/^the daemon may not read .*Downloads \(EACCES\), so a seat's files cannot be taken; grant it that folder/);
    expect(await probeFolders(downloads, trash)).toEqual({ read: "EACCES", trash: "ok" });
  });

  it("reads and hashes the file but leaves it where it is when the Trash cannot be written, with a row; never a delete", async () => {
    const notes: [string, string | null][] = [];
    writeFileSync(join(downloads, "Gemini_Generated_Image.png"), PNG);
    chmodSync(trash, 0o555);
    const taken = await takeDownload({ ...deps(), note: (what, detail) => notes.push([what, detail]) }, Date.now() - 1_000);
    expect(taken).toMatchObject({ mime: "image/png", bytes: PNG.length });
    expect(readdirSync(downloads)).toEqual(["Gemini_Generated_Image.png"]);
    expect(notes).toContainEqual(["trash", expect.stringMatching(/^the daemon could not move a seat's file to the Trash \(EACCES\); it was read and is left in /)]);
    expect(await probeFolders(downloads, trash)).toEqual({ read: "ok", trash: "EACCES" });
  });

  // Plan f41863a: a first touch of a protected folder can raise a consent prompt and block until answered; every folder
  // call is its own process under a time limit, so a call that never returns cannot hold the daemon.
  it("takes a folder call that never answers as refused within its limit: no file, the row, and the daemon not held", async () => {
    const hang = join(dir, "hang.mjs");
    writeFileSync(hang, "setInterval(() => {}, 1000);");
    const call = (op: string, args: Record<string, unknown>) => folderCall(op, args, { timeoutMs: 300, script: hang });
    const notes: [string, string | null][] = [];
    const started = Date.now();
    expect(await takeDownload({ ...deps(), call, note: (what, detail) => notes.push([what, detail]) }, Date.now() - 1_000)).toBeNull();
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(notes[0]![1]).toContain("it was not answered within 5 s; a prompt may be waiting on the mini's screen");
    expect(await probeFolders(downloads, trash, call)).toEqual({ read: "blocked", trash: "blocked" });
    expect(FOLDER_MS).toBe(5_000);
  });

  it("names the folder from the config, ~ expanded, else ~/Downloads", () => {
    expect(downloadsDir(undefined)).toMatch(/\/Downloads$/);
    expect(downloadsDir("~/Pictures/Chrome")).toMatch(/\/Pictures\/Chrome$/);
    expect(downloadsDir("/Volumes/x/dl")).toBe("/Volumes/x/dl");
    expect(IMAGE_MAX_BYTES).toBe(20 * 1024 * 1024);
  });
});

// Card f2 (plan 0b0def3, the manager's six limits): any file a reply offers by its own download control.
describe("a file of any type from the download folder (card f2)", () => {
  const CSV = Buffer.from("figure,value\na,1\nb,2\n");

  it("names a file's type by its last extension only, letters and digits, at most 10; anything else is other", () => {
    expect(fileTypeOf("figures.csv")).toEqual({ ext: "csv", mime: "text/csv", kind: "text" });
    expect(fileTypeOf("Report.PDF")).toEqual({ ext: "pdf", mime: "application/pdf", kind: "pdf" });
    expect(fileTypeOf("sheet.xlsx")).toEqual({ ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "other" });
    expect(fileTypeOf("a.tar.gz")).toEqual({ ext: "gz", mime: "application/octet-stream", kind: "other" });
    expect(fileTypeOf("data.weird1")).toEqual({ ext: "weird1", mime: "application/octet-stream", kind: "other" });
    expect(fileTypeOf("noext")).toEqual({ ext: "bin", mime: "application/octet-stream", kind: "other" });
    expect(fileTypeOf("x.abcdefghijk")).toEqual({ ext: "bin", mime: "application/octet-stream", kind: "other" });
    expect(fileTypeOf("x.c$v")).toEqual({ ext: "bin", mime: "application/octet-stream", kind: "other" });
    expect(fileTypeOf("pic.png")).toEqual({ ext: "png", mime: "image/png", kind: "image" });
    expect(fileTypeOf("song.mp3").kind).toBe("audio");
  });

  it("takes the one new file of any type as bytes, hashed, and moves it to the Trash; a type it does not know still goes on", async () => {
    const since = Date.now() - 1_000;
    writeFileSync(join(downloads, "figures.csv"), CSV);
    const got = await takeFile(deps(), since, { maxBytes: 1_000 });
    expect(got).toMatchObject({ file: { kind: "text", mime: "text/csv", ext: "csv", bytes: CSV.length, sha256: createHash("sha256").update(CSV).digest("hex") } });
    expect("file" in got && got.file.data.equals(CSV)).toBe(true);
    expect(readdirSync(downloads)).toEqual([]);
    expect(readdirSync(trash)).toEqual(["figures.csv"]);
    // Bytes that are not text and an extension nobody knows: kind other, never refused for its type, never parsed.
    writeFileSync(join(downloads, "blob.qqq"), Buffer.from([0, 1, 2, 255]));
    expect(await takeFile(deps(), since, { maxBytes: 1_000 })).toMatchObject({ file: { kind: "other", mime: "application/octet-stream", ext: "qqq", bytes: 4 } });
  });

  it("waits while Chrome writes the file, then takes it", async () => {
    const since = Date.now() - 1_000;
    writeFileSync(join(downloads, "figures.csv.crdownload"), CSV);
    const d = deps();
    let looks = 0;
    const sleep = async (ms: number) => {
      if (++looks === 3) renameSync(join(downloads, "figures.csv.crdownload"), join(downloads, "figures.csv"));
      await d.sleep(ms);
    };
    expect(await takeFile({ ...d, sleep }, since, { waitMs: 30_000, maxBytes: 1_000 })).toMatchObject({ file: { ext: "csv", bytes: CSV.length } });
    expect(looks).toBeGreaterThanOrEqual(3);
  });

  it("leaves a file still partial at its deadline where it is, and says so; Chrome's dangerous-file hold by its name", async () => {
    const since = Date.now() - 1_000;
    writeFileSync(join(downloads, "big.zip.crdownload"), CSV);
    // A 3 s deadline on the fake clock: a look at 0, 1, 2 and 3 s, then the deadline; four folder calls, not 31.
    const partial = counted();
    expect(await takeFile({ ...deps(), call: partial.call }, since, { waitMs: 3_000 })).toEqual({ missed: "partial" });
    expect(partial.lists()).toBe(4);
    expect(readdirSync(downloads)).toEqual(["big.zip.crdownload"]);
    rmSync(join(downloads, "big.zip.crdownload"));
    writeFileSync(join(downloads, "Unconfirmed 123456.crdownload"), CSV);
    const unconfirmed = counted();
    expect(await takeFile({ ...deps(), call: unconfirmed.call }, since, { waitMs: 3_000 })).toEqual({ missed: "unconfirmed" });
    expect(unconfirmed.lists()).toBe(4);
    expect(readdirSync(downloads)).toEqual(["Unconfirmed 123456.crdownload"]);
    expect(readdirSync(trash)).toEqual([]);
  });

  it("says no file when a click shows nothing for its short wait, and held when an earlier click of the turn made one", async () => {
    const since = Date.now() - 1_000;
    // The short wait ends it, long before the deadline: three looks of the real folder, at 0, 1 and 2 s.
    const d = deps();
    const start = d.now();
    const none = counted();
    expect(await takeFile({ ...d, call: none.call }, since, { waitMs: 120_000, noneMs: 2_000 })).toEqual({ missed: "none" });
    expect(d.now() - start).toBe(2_000);
    expect(none.lists()).toBe(3);
    expect(await takeFile({ ...deps(), call: counted().call }, since, { waitMs: 120_000, noneMs: 2_000, after: true })).toEqual({ missed: "held" });
    // The default short wait, with a listing that answers in place (no process): DOWNLOAD_NONE_MS of the fake clock.
    const e = deps();
    const from = e.now();
    const empty = async () => ({ files: [], partial: false, unconfirmed: false });
    expect(await takeFile({ ...e, call: empty }, since, { waitMs: 120_000, after: true })).toEqual({ missed: "held" });
    expect([e.now() - from, DOWNLOAD_NONE_MS]).toEqual([10_000, 10_000]);
  });

  it("moves this click's own file over its limit to the Trash unread; leaves several new files alone", async () => {
    const since = Date.now() - 1_000;
    writeFileSync(join(downloads, "huge.bin"), Buffer.alloc(2_000));
    const reads: string[] = [];
    const call = (op: "list" | "read" | "trash" | "probe", args: Record<string, unknown>) => (reads.push(op), folderCall(op, args));
    expect(await takeFile({ ...deps(), call }, since, { maxBytes: 1_000 })).toEqual({ missed: "large" });
    expect(reads).not.toContain("read");
    expect(readdirSync(trash)).toEqual(["huge.bin"]);
    writeFileSync(join(downloads, "a.csv"), CSV);
    writeFileSync(join(downloads, "b.csv"), CSV);
    expect(await takeFile(deps(), since)).toEqual({ missed: "several" });
    expect(readdirSync(downloads).sort()).toEqual(["a.csv", "b.csv"]);
  });

  it("says folder when the folder may not be read", async () => {
    chmodSync(downloads, 0o000);
    expect(await takeFile(deps(), Date.now() - 1_000)).toEqual({ missed: "folder" });
  });
});
