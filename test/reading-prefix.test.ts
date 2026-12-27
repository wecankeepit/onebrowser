/**
 * The reserved prefix on disk.
 *
 * **A secret in the token's class** — it is what stops a publisher serving a
 * path that reaches the daemon's own routes — so it is written `0600` and it
 * survives a restart, because a stale tab's request must still be recognised as
 * ours and refused rather than driven at a publisher.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readingPrefix } from "../src/reading/prefix.ts";

let dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  dirs = [];
});

async function file() {
  const dir = await mkdtemp(join(tmpdir(), "prefix-"));
  dirs.push(dir);
  return join(dir, "nested", "reading-prefix");
}

describe("the reserved prefix", () => {
  it("is created on first use, in a shape a URL path keeps", async () => {
    const path = await file();
    const made = readingPrefix(path);
    expect(made).toMatch(/^\.onebrowser-[a-f0-9]{24}$/);
    // Unchanged by the normalisation a browser does to a path segment: every
    // character is unreserved, so what we wrote is what arrives.
    expect(encodeURIComponent(made)).toBe(made);
    expect(new URL(`https://x.invalid/${made}/a`).pathname).toBe(`/${made}/a`);
  });

  /**
   * **This is the whole reason it is a file.** A fresh prefix each start would
   * mean a stale tab's poll after a restart is not recognised as ours — and the
   * front would read it as a page navigation and drive a signed-in browser at a
   * publisher, every fifteen seconds.
   */
  it("is the same across restarts", async () => {
    const path = await file();
    expect(readingPrefix(path)).toBe(readingPrefix(path));
  });

  it("is not readable by anyone else", async () => {
    const path = await file();
    readingPrefix(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  /**
   * Present and unusable is the same as absent. Serving a prefix that cannot
   * match anything would make every one of the mirror's own requests look like
   * a publisher's page.
   */
  it("replaces a corrupt one rather than trusting it", async () => {
    const path = await file();
    readingPrefix(path);
    await writeFile(path, "not-a-prefix\n");
    const made = readingPrefix(path);
    expect(made).toMatch(/^\.onebrowser-/);
    expect((await readFile(path, "utf8")).trim()).toBe(made);
  });
});
