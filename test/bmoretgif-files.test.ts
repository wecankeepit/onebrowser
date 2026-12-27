/**
 * M40: a source's pictures as the tab that showed its page loaded them,
 * `<friday>/<source>/pictures/<n>.<ext>`, each call replacing what the source
 * had; read back by number only for the page address it was kept under.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BmoretgifFiles, pictureExt } from "../src/bmoretgif/files.ts";

const FRI = "2026-10-23";
const picture = (n: number, url: string, contentType: string, body: string) => ({ n, url, contentType, base64: Buffer.from(body).toString("base64"), bytes: body.length });

let dir: string;
let files: BmoretgifFiles;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-files-"));
  files = new BmoretgifFiles(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a source's pictures", () => {
  it("are written by number with the type's extension, and read back only for the address they were kept under", () => {
    files.writePictures(FRI, "bmoreart", [
      picture(1, "https://bmoreart.test/a.jpg", "image/jpeg", "jpeg one"),
      picture(2, "https://bmoreart.test/b.png", "image/png; charset=binary", "png two"),
      picture(3, "https://bmoreart.test/c.svg", "image/svg+xml", "<svg/>"),
    ]);
    const folder = join(dir, FRI, "bmoreart", "pictures");
    expect(readdirSync(folder).sort()).toEqual(["1.jpg", "2.png", "index.json"]);
    expect(statSync(join(folder, "1.jpg")).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(files.readPicture(FRI, "bmoreart", 2, "https://bmoreart.test/b.png")).toEqual({ bytes: Buffer.from("png two"), contentType: "image/png" });
    // Another page's picture 2, an untaken type, a source with none: nothing.
    expect(files.readPicture(FRI, "bmoreart", 2, "https://bmoreart.test/elsewhere.png")).toBeNull();
    expect(files.readPicture(FRI, "bmoreart", 3, "https://bmoreart.test/c.svg")).toBeNull();
    expect(files.readPicture(FRI, "fishbowl", 1, "https://bmoreart.test/a.jpg")).toBeNull();
  });

  it("keep picture 0, the page's declared icon, and an icon's ICO type", () => {
    files.writePictures(FRI, "bmoreart", [picture(0, "https://bmoreart.test/icon.ico", "image/vnd.microsoft.icon", "ico zero"), picture(1, "https://bmoreart.test/a.jpg", "image/jpeg", "one"), picture(-1, "https://bmoreart.test/x.png", "image/png", "no")]);
    expect(readdirSync(join(dir, FRI, "bmoreart", "pictures")).sort()).toEqual(["0.ico", "1.jpg", "index.json"]);
    expect(files.readPicture(FRI, "bmoreart", 0, "https://bmoreart.test/icon.ico")).toEqual({ bytes: Buffer.from("ico zero"), contentType: "image/vnd.microsoft.icon" });
    files.writePictures(FRI, "bmoreart", [picture(0, "https://bmoreart.test/favicon.ico", "image/x-icon", "x-icon")]);
    expect(files.readPicture(FRI, "bmoreart", 0, "https://bmoreart.test/favicon.ico")!.bytes.toString()).toBe("x-icon");
  });

  it("are replaced whole on each call: a locator hop's page replaces the seed's", () => {
    files.writePictures(FRI, "bmoreart", [picture(1, "https://bmoreart.test/seed.jpg", "image/jpeg", "seed"), picture(2, "https://bmoreart.test/seed2.jpg", "image/jpeg", "seed2")]);
    files.writePictures(FRI, "bmoreart", [picture(1, "https://bmoreart.test/hop.webp", "image/webp", "hop")]);
    expect(readdirSync(join(dir, FRI, "bmoreart", "pictures")).sort()).toEqual(["1.webp", "index.json"]);
    expect(files.readPicture(FRI, "bmoreart", 1, "https://bmoreart.test/seed.jpg")).toBeNull();
    expect(files.readPicture(FRI, "bmoreart", 1, "https://bmoreart.test/hop.webp")!.bytes.toString()).toBe("hop");
    files.writePictures(FRI, "bmoreart", []);
    expect(existsSync(join(dir, FRI, "bmoreart", "pictures", "1.webp"))).toBe(false);
  });

  it("refuse a weekend or source that is not a name", () => {
    expect(() => files.writePictures("../x", "bmoreart", [])).toThrow();
    expect(() => files.writePictures(FRI, "../x", [])).toThrow();
    expect(pictureExt("IMAGE/JPEG")).toBe("jpg");
    expect(pictureExt("image/avif")).toBeNull();
  });
});
