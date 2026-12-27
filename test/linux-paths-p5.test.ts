/**
 * Card P5: the four Mac paths that had no Linux value. Each is pinned on both platforms: the Mac's byte for byte what it was. Fixtures only:
 * no firebase, gog or poppler is run (the one program run is a stand-in script in a temporary folder), and no real store or config is read.
 */
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { popplerBin } from "../src/bmoretgif/preview.ts";
import { DEPLOY_PATH, deployPath, deployWeb, firebaseBin, runFile, type Runner } from "../src/bmoretgif/web.ts";
import { bmoretgifSchema } from "../src/config/schema.ts";
import { defaultGogBin, defaultGogConfigDir, rampOutRefusal } from "../src/paths.ts";

describe("the firebase CLI and the deploy's PATH", () => {
  it("are the Mac's as before, and on Linux the name on a PATH that ends with ~/.local/bin", () => {
    expect(DEPLOY_PATH).toBe("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
    expect(deployPath("darwin", "/Users/a")).toBe(DEPLOY_PATH);
    expect(deployPath("linux", "/home/a")).toBe("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/home/a/.local/bin");
    expect(firebaseBin("darwin")).toBe("/opt/homebrew/bin/firebase");
    expect(firebaseBin("linux")).toBe("firebase");
  });

  it("deployWeb takes the platform's CLI and PATH, and config's firebase_bin over both defaults", async () => {
    const root = mkdtempSync(join(tmpdir(), "p5-deploy-"));
    writeFileSync(join(root, "firebase.json"), JSON.stringify({ hosting: { target: "tgif" } }));
    writeFileSync(join(root, ".firebaserc"), "{}");
    const deployed = async (platform: NodeJS.Platform, firebase?: string) => {
      const seen: { bin: string; path: string }[] = [];
      const run: Runner = async (bin, _args, { env }) => {
        seen.push({ bin, path: env["PATH"]! });
        return { code: 0, stdout: '{"status":"success"}', stderr: "", timedOut: false };
      };
      await deployWeb({ dir: join(root, "data"), snapshot: root, run, platform, ...(firebase ? { firebase } : {}) });
      return seen[1]!;
    };
    expect(await deployed("darwin")).toEqual({ bin: "/opt/homebrew/bin/firebase", path: DEPLOY_PATH });
    expect(await deployed("linux")).toEqual({ bin: "firebase", path: deployPath("linux", process.env["HOME"]!) });
    expect((await deployed("linux", "/x/firebase")).bin).toBe("/x/firebase");
  });

  it("a plain name is looked up on the PATH given to the child", async () => {
    const home = mkdtempSync(join(tmpdir(), "p5-home-"));
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "p5-stand-in"), "#!/bin/sh\necho found\n");
    chmodSync(join(bin, "p5-stand-in"), 0o755);
    const ran = await runFile("p5-stand-in", [], { cwd: home, env: { PATH: deployPath("linux", home) }, timeoutMs: 10_000 });
    expect(ran).toMatchObject({ code: 0, stdout: "found\n" });
  });

  it("the block takes firebase_bin, and leaves it absent when not named", () => {
    expect(bmoretgifSchema.parse({ firebase_bin: "/x/firebase" }).firebase_bin).toBe("/x/firebase");
    expect(bmoretgifSchema.parse({}).firebase_bin).toBeUndefined();
  });
});

describe("gog's binary and config folder", () => {
  it("are Homebrew's and Application Support on the Mac, ~/.local on Linux", () => {
    expect(defaultGogBin("darwin", "/Users/a")).toBe("/opt/homebrew/bin/gog");
    expect(defaultGogBin("linux", "/home/a")).toBe("/home/a/.local/bin/gog");
    expect(defaultGogConfigDir("darwin", "/Users/a")).toBe("/Users/a/Library/Application Support/gogcli");
    expect(defaultGogConfigDir("linux", "/home/a")).toBe("/home/a/.local/share/gogcli");
  });
});

describe("poppler", () => {
  it("is Homebrew's on the Mac; on Linux /usr/local's if there, else the name on PATH", () => {
    expect(popplerBin("pdftoppm", (path) => path.startsWith("/opt/homebrew/"))).toBe("/opt/homebrew/bin/pdftoppm");
    expect(popplerBin("pdftotext", (path) => path.startsWith("/usr/local/"))).toBe("/usr/local/bin/pdftotext");
    expect(popplerBin("pdftohtml", () => false)).toBe("pdftohtml");
  });
});

describe("the concurrency ramp's folders", () => {
  const refusal = (out: string, fixture = false, dataDir = "/home/a/.local/share/onebrowser", outDir?: string) =>
    rampOutRefusal({ out, repo: "/src/repo", dataDir, fixture, outDir });

  it("wants the folder the config names, where it names one", () => {
    expect(refusal("/srv/big/ramp", false, "/srv/big/onebrowser", "/srv/big")).toBeNull();
    expect(refusal("/tmp/ramp", false, "/srv/big/onebrowser", "/srv/big")).toBe("refused: /tmp/ramp is not under /srv/big (the ramp's output goes there)");
    expect(refusal("/src/repo/x", false, "/srv/big/onebrowser", "/srv/big")).toBe("refused: /src/repo/x is inside the repository");
    expect(refusal("/tmp/ramp", true, "/srv/big/onebrowser", "/srv/big")).toBeNull();
  });

  it("without one takes any folder outside the repository and the data folder, links followed", () => {
    expect(refusal("/tmp/ramp")).toBeNull();
    expect(refusal("/home/a/.local/share/onebrowser-ramp")).toBeNull();
    for (const out of ["/src/repo", "/src/repo/x"]) expect(refusal(out)).toMatch(/inside the repository/);
    for (const out of ["/home/a/.local/share/onebrowser", "/home/a/.local/share/onebrowser/x/y"]) expect(refusal(out)).toMatch(/data folder/);
    const root = mkdtempSync(join(tmpdir(), "p5-ramp-"));
    mkdirSync(join(root, "data"));
    symlinkSync(join(root, "data"), join(root, "link"));
    expect(refusal(join(root, "link", "new"), false, join(root, "data"))).toMatch(/data folder/);
    expect(refusal(join(root, "data", "new"), false, join(root, "link"))).toMatch(/data folder/);
  });
});
