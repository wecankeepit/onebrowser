/**
 * The host pasteboard's image read (card a1-2, plan 94d0331), against a stand-in helper: the helper writes the image to
 * a file in a new folder of the daemon's temp folder; the bytes are taken by their type and limit and hashed, and the
 * folder is removed whatever the helper answered.
 */
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostPasteboard } from "../src/seats/pasteboard.ts";
import { imageOf, IMAGE_MAX_BYTES } from "../src/seats/images.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "seat-pasteboard-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in helper: `--read-image FILE` copies `source` to FILE and exits `code`. */
function helper(code: number, source?: string): string {
  const path = join(dir, "pasteboard");
  writeFileSync(path, `#!/bin/sh\n[ "$1" = "--read-image" ] || exit 9\n${source ? `cp "${source}" "$2"\n` : ""}exit ${code}\n`);
  chmodSync(path, 0o755);
  return path;
}

const leftovers = () => readdirSync(tmpdir()).filter((name) => name.startsWith("onebrowser-image-")).length;

describe("the pasteboard's image (card a1-2)", () => {
  it("takes the helper's PNG, hashed, and removes its folder", async () => {
    const source = join(dir, "in.png");
    writeFileSync(source, PNG);
    const before = leftovers();
    const image = await hostPasteboard(helper(0, source)).readImage!();
    expect(image).toMatchObject({ mime: "image/png", ext: "png", bytes: PNG.length, sha256: createHash("sha256").update(PNG).digest("hex") });
    expect(image!.data.equals(PNG)).toBe(true);
    expect(leftovers()).toBe(before);
  });

  it("is no image when the pasteboard holds none, the helper fails, or the bytes are not an image", async () => {
    const before = leftovers();
    expect(await hostPasteboard(helper(2)).readImage!()).toBeNull();
    expect(await hostPasteboard(join(dir, "missing")).readImage!()).toBeNull();
    const text = join(dir, "in.txt");
    writeFileSync(text, "not an image");
    expect(await hostPasteboard(helper(0, text)).readImage!()).toBeNull();
    expect(leftovers()).toBe(before);
  });

  it("refuses bytes over the limit", () => {
    expect(imageOf(PNG)).not.toBeNull();
    expect(imageOf(Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)]))).toBeNull();
  });
});

// Card u1 (plan 0f0eabd): an image put on the pasteboard, host-only, by the helper's write mode.
describe("an image put on the pasteboard (card u1)", () => {
  it("calls the helper's write mode with the file and says whether it was set", async () => {
    const seen = join(dir, "args.txt");
    const ok = join(dir, "ok");
    writeFileSync(ok, `#!/bin/sh\necho "$@" > "${seen}"\nexit 0\n`);
    chmodSync(ok, 0o755);
    expect(await hostPasteboard(ok).setImage!("/tmp/circle.png")).toBe(true);
    expect(readFileSync(seen, "utf8").trim()).toBe("--write-image /tmp/circle.png");
    const refused = join(dir, "refused");
    writeFileSync(refused, "#!/bin/sh\nexit 2\n");
    chmodSync(refused, 0o755);
    expect(await hostPasteboard(refused).setImage!("/tmp/notes.txt")).toBe(false);
  });

  it("puts any other file on as a reference by the helper's file write (card f1)", async () => {
    const seen = join(dir, "args.txt");
    const ok = join(dir, "ok");
    writeFileSync(ok, `#!/bin/sh\necho "$@" > "${seen}"\nexit 0\n`);
    chmodSync(ok, 0o755);
    expect(await hostPasteboard(ok).setFile!("/tmp/1.txt")).toBe(true);
    expect(readFileSync(seen, "utf8").trim()).toBe("--write-file /tmp/1.txt");
    const refused = join(dir, "refused");
    writeFileSync(refused, "#!/bin/sh\nexit 2\n");
    chmodSync(refused, 0o755);
    expect(await hostPasteboard(refused).setFile!("/tmp/missing.txt")).toBe(false);
  });
});
