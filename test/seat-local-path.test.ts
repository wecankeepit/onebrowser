/**
 * Card x3: `local_path` on the local seat route's `files` items: a file that sits directly in <files folder>/local-in, named by
 * its base name, read from this Mac only. The bytes are checked against the claim as inline bytes are (test/seat-turn.test.ts);
 * here the name's checks, the folder, the route's refusal from elsewhere and the bridge route's refusal of the field.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localFileOf, localInRoot, sweepFiles, writeFiles, type SeatFileClaim } from "../src/seats/files.ts";
import { seatRequestFrom } from "../src/api/seats.ts";

let root: string;
let inDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "seat-local-"));
  inDir = localInRoot(join(root, "files"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const BYTES = Buffer.from("a clip of our own");
const claim = (extra: Record<string, unknown> = {}) => ({ n: 1, kind: "video", mime: "video/mp4", bytes: BYTES.length, sha256: createHash("sha256").update(BYTES).digest("hex"), name: "clip.mp4", path: "local", ...extra });
const body = (files: unknown) => ({ site: "gemini.google.com", mode: "chat", input: [{ role: "user", content: "What is it?" }], files });
const put = (name: string) => {
  mkdirSync(inDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(inDir, name), BYTES);
};
const asLocal = (files: unknown) => seatRequestFrom(body(files), Date.now(), { local: true, localIn: inDir });

describe("localFileOf", () => {
  it("makes the folder 0700 and finds a plain file directly in it", () => {
    expect(localFileOf("nothing.mp4", inDir)).toBe("names no file in the local-in folder");
    expect(statSync(inDir).mode & 0o777).toBe(0o700);
    put("clip.mp4");
    expect(localFileOf("clip.mp4", inDir)).toEqual({ file: expect.stringMatching(/clip\.mp4$/), bytes: BYTES.length });
  });

  it("refuses a separator, .., a hidden up-step, an empty or non-string name, and a name too long", () => {
    put("clip.mp4");
    const why = "must be a file's base name only: no separator and no ..";
    for (const name of ["a/clip.mp4", "/etc/passwd", "../clip.mp4", "..", ".", "a\\clip.mp4", "clip..mp4", "clip\0.mp4", "x".repeat(256)]) expect(localFileOf(name, inDir), name).toBe(why);
    expect(localFileOf("", inDir)).toBe("must be a file's name");
    expect(localFileOf(7, inDir)).toBe("must be a file's name");
  });

  it("refuses a symlink, a link to a file outside, a folder, and a local-in folder that is itself a symlink", () => {
    put("real.mp4");
    writeFileSync(join(root, "outside.mp4"), BYTES);
    symlinkSync(join(root, "outside.mp4"), join(inDir, "link.mp4"));
    symlinkSync(join(inDir, "real.mp4"), join(inDir, "inside-link.mp4"));
    mkdirSync(join(inDir, "dir.mp4"));
    expect(localFileOf("link.mp4", inDir)).toBe("names a symlink, which is not taken");
    expect(localFileOf("inside-link.mp4", inDir)).toBe("names a symlink, which is not taken");
    expect(localFileOf("dir.mp4", inDir)).toBe("names something that is not a regular file");
    // The local-in folder itself a link to another folder: no way in.
    const other = join(root, "other");
    mkdirSync(other);
    writeFileSync(join(other, "x.mp4"), BYTES);
    const linked = join(root, "linked-in");
    symlinkSync(other, linked);
    expect(localFileOf("x.mp4", linked)).toBe("is in a local-in folder that is a symlink, which is not taken");
  });
});

describe("a request's local_path", () => {
  it("is read on the local route from this Mac: the claim carries the base name, and no bytes", () => {
    put("clip.mp4");
    const asked = asLocal([claim({ local_path: "clip.mp4" })]) as { files: SeatFileClaim[] };
    expect(asked.files[0]).toMatchObject({ n: 1, kind: "video", localFile: "clip.mp4" });
    expect(asked.files[0]!.data).toBeUndefined();
  });

  it("is refused for a path that escapes, a symlink, a missing file, and both it and data_base64", () => {
    put("clip.mp4");
    writeFileSync(join(root, "outside.mp4"), BYTES);
    symlinkSync(join(root, "outside.mp4"), join(inDir, "link.mp4"));
    expect(asLocal([claim({ local_path: "../outside.mp4" })])).toBe('"files" item 1\'s "local_path" must be a file\'s base name only: no separator and no ..');
    expect(asLocal([claim({ local_path: join(inDir, "clip.mp4") })])).toBe('"files" item 1\'s "local_path" must be a file\'s base name only: no separator and no ..');
    expect(asLocal([claim({ local_path: "link.mp4" })])).toBe('"files" item 1\'s "local_path" names a symlink, which is not taken');
    expect(asLocal([claim({ local_path: "gone.mp4" })])).toBe('"files" item 1\'s "local_path" names no file in the local-in folder');
    expect(asLocal([claim({ local_path: "clip.mp4", data_base64: BYTES.toString("base64") })])).toBe('"files" item 1 gives both "data_base64" and "local_path"');
    expect(asLocal([claim({ local_path: 7 })])).toBe('"files" item 1\'s "local_path" must be a file\'s name');
  });

  it("is the local route's only, and from this Mac only: the bridge route, googlong's route and a request from elsewhere refuse the field", () => {
    put("clip.mp4");
    const refusal = '"files" item 1\'s "local_path" is the local route\'s only, from this Mac';
    // The bridge's and googlong's parse: no `local`.
    expect(seatRequestFrom(body([claim({ local_path: "clip.mp4" })]))).toBe(refusal);
    expect(seatRequestFrom(body([claim({ local_path: "clip.mp4" })]), Date.now(), { local: false })).toBe(refusal);
    // The local route for a request that did not arrive on this Mac: no folder is named.
    expect(seatRequestFrom(body([claim({ local_path: "clip.mp4" })]), Date.now(), { local: true })).toBe(refusal);
  });
});

describe("the files folder's sweep at start", () => {
  it("removes a dead turn's folder and leaves the local-in folder and its files", () => {
    const files = join(root, "files");
    writeFiles([{ claim: { n: 1, kind: "text", mime: "text/plain", bytes: 1, sha256: "0".repeat(64), name: "a.txt", path: "x" }, data: Buffer.from("a") }], files);
    mkdirSync(inDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(inDir, "clip.mp4"), BYTES);
    sweepFiles(files);
    expect(existsSync(join(inDir, "clip.mp4"))).toBe(true);
    expect(existsSync(files) && readdirSync(files)).toEqual(["local-in"]);
    sweepFiles(join(root, "nothing-here"));
  });
});
