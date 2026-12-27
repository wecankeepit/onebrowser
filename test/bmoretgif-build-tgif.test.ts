/**
 * Plan 5c7455f: scripts/build-tgif.mjs assembles the public site from hosting/tgif, the shared filter module and a
 * site-data directory: every file where the site serves it, the data's private pdfs.json and anything not a plain
 * file left out, and a data file that would replace one of the page's refused.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain script, no types
import { argsOf, buildTgif } from "../scripts/build-tgif.mjs";
import { scriptEnv } from "./script-env.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "build-tgif-"));
  made.push(dir);
  return dir;
};
/** A site-data directory as the daemon writes it. */
function siteData(more: (dir: string) => void = () => {}) {
  const dir = temp();
  writeFileSync(join(dir, "index.json"), '{"issues":[]}');
  writeFileSync(join(dir, "feed.xml"), "<feed/>");
  writeFileSync(join(dir, "pdfs.json"), '{"2026-11-06":"https://drive.google.com/file/d/x"}');
  writeFileSync(join(dir, ".DS_Store"), "");
  mkdirSync(join(dir, "thumbs"));
  writeFileSync(join(dir, "thumbs", "20261106.jpg"), "jpg");
  mkdirSync(join(dir, "2026-11-06", "pages"), { recursive: true });
  writeFileSync(join(dir, "2026-11-06", "issue.json"), "{}");
  writeFileSync(join(dir, "2026-11-06", "pages", "page-001.jpg"), "jpg");
  more(dir);
  return dir;
}

describe("the public site's build (plan 5c7455f)", () => {
  it("puts the page's files, the shared filter and the data where the site serves them, and nothing private", () => {
    const out = join(temp(), "public");
    const files = buildTgif(siteData((dir) => symlinkSync("/etc/hosts", join(dir, "linked.txt"))), out) as string[];
    expect(files).toEqual([
      "2026-11-06/issue.json",
      "2026-11-06/pages/page-001.jpg",
      "bmoretgif-filter.js",
      "feed.xml",
      "index.html",
      "index.json",
      "issue.html",
      "issue.js",
      "tgif.css",
      "tgif.js",
      "thumbs/20261106.jpg",
    ]);
    expect(readFileSync(join(out, "bmoretgif-filter.js"), "utf8")).toBe(readFileSync("src/ui/bmoretgif-filter.js", "utf8"));
    expect(readFileSync(join(out, "issue.html"), "utf8")).toBe(readFileSync("hosting/tgif/issue.html", "utf8"));
  });

  it("empties the out directory first, and refuses a data file in the page's place or a directory without an index", () => {
    const out = join(temp(), "public");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "stale.html"), "old");
    buildTgif(siteData(), out);
    expect(() => readFileSync(join(out, "stale.html"))).toThrow();
    expect(() => buildTgif(siteData((dir) => writeFileSync(join(dir, "issue.js"), "evil()")), join(temp(), "public"))).toThrow(/the data would replace the page's issue\.js/);
    expect(() => buildTgif(temp(), join(temp(), "public"))).toThrow(/has no index\.json/);
    const data = siteData();
    expect(() => buildTgif(data, data)).toThrow(/refusing to build into/);
    expect(() => buildTgif(data, join(data, "public"))).toThrow(/refusing to build into/);
  });

  it("takes both directories, and never writes inside its own checkout, hosting/tgif, or a folder holding the data or the checkout", () => {
    const data = siteData();
    // No default: the runner runs it from run/current, which must never be written.
    expect(() => buildTgif(data)).toThrow(/both the site-data directory and the out directory are required/);
    for (const inside of ["hosting/tgif-dist", "hosting/tgif", ".", "run/current/hosting/tgif-dist"]) expect(() => buildTgif(data, inside)).toThrow(/refusing to build into/);
    // A folder holding the checkout or the data would be emptied: refused.
    expect(() => buildTgif(data, join(process.cwd(), ".."))).toThrow(/refusing to build into/);
    expect(() => buildTgif(data, join(data, ".."))).toThrow(/refusing to build into/);
    expect(existsSync(join(data, "index.json"))).toBe(true);
  });

  it("is called with --site-data and --out, both required, from any directory", () => {
    expect(argsOf(["--site-data", "a", "--out", "b"])).toEqual({ dataDir: "a", outDir: "b" });
    expect(argsOf(["--out", "b", "--site-data", "a"])).toEqual({ dataDir: "a", outDir: "b" });
    for (const bad of [[], ["a", "b"], ["--site-data", "a"], ["--site-data", "a", "--out"], ["--site-data", "--out", "b"], ["--site-data", "a", "--site-data", "c"], ["--site-data", "a", "--out", "b", "--x", "y"]]) expect(argsOf(bad)).toBeNull();
    const data = siteData();
    const out = join(temp(), "public");
    const said = execFileSync(process.execPath, [join(process.cwd(), "scripts", "build-tgif.mjs"), "--site-data", data, "--out", out], { cwd: temp(), env: scriptEnv(), encoding: "utf8" });
    expect(said.trim()).toBe(`11 files in ${out}`);
    expect(readFileSync(join(out, "issue.html"), "utf8")).toBe(readFileSync("hosting/tgif/issue.html", "utf8"));
    for (const argv of [[data], ["--site-data", data]]) {
      let status = 0;
      try {
        execFileSync(process.execPath, [join(process.cwd(), "scripts", "build-tgif.mjs"), ...argv], { env: scriptEnv(), stdio: "pipe" });
      } catch (error) {
        status = (error as { status: number }).status;
      }
      expect(status).toBe(2);
    }
  });
});
