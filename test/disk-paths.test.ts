/**
 * The data and cache directories' overrides and the code-sign clone sweep (the Cowork disk hand-off, 30 October 2026).
 *
 * The overrides are read once, as paths.ts loads, so they are checked in a child process with the variables set; the
 * sweep runs on a folder of its own with a stand-in for lsof.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dirFromEnv } from "../src/paths.ts";
import { CLONE_MIN_AGE_MS, CRASH_SWEEP_DELAY_MS, removeLeftoverClones, sweepAfterCrashes } from "../src/chrome/clones.ts";
import { scriptEnv } from "./script-env.ts";

function pathsWith(env: Record<string, string>): Record<string, string> {
  // The module's URL built here, so the child imports the same file this suite does.
  const paths = pathToFileURL(resolve("src", "paths.ts")).href;
  const script = `import(${JSON.stringify(paths)}).then((p) => console.log(JSON.stringify({ data: p.DATA_DIR, profiles: p.PROFILE_ROOT, db: p.DATABASE_FILE, cache: p.CACHE_DIR, anonCache: p.profileCacheDir("anon"), anon: p.profileDataDir("anon") })))`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: scriptEnv({ HOME: homedir(), ONEBROWSER_DATA_DIR: "", ONEBROWSER_CACHE_DIR: "", ...env }), encoding: "utf8" });
  return JSON.parse(out) as Record<string, string>;
}

describe("the data and cache directories", () => {
  // Card L0b: the host's own answer (a test environment has no XDG_* variables, so Linux's is its fallbacks under HOME). Both answers are pinned by
  // test/linux-n3.test.ts's `defaultDirs` tests; this is the module loaded for real, in a child process, on whichever host runs it.
  it("are today's paths with no override", () => {
    const home = homedir();
    const mac = process.platform === "darwin";
    const data = mac ? join(home, "Library", "Application Support", "onebrowser") : join(home, ".local", "share", "onebrowser");
    const cache = mac ? join(home, "Library", "Caches", "onebrowser") : join(home, ".cache", "onebrowser");
    expect(pathsWith({})).toEqual({
      data,
      profiles: join(data, "profiles"),
      db: join(data, "onebrowser.sqlite"),
      cache,
      anonCache: join(cache, "profiles", "anon"),
      anon: join(data, "profiles", "anon"),
    });
  });

  it("follow ONEBROWSER_DATA_DIR and ONEBROWSER_CACHE_DIR, everything beneath them with them", () => {
    expect(pathsWith({ ONEBROWSER_DATA_DIR: "/Volumes/APFS1TB/mini/appdata/onebrowser/", ONEBROWSER_CACHE_DIR: "/Volumes/APFS1TB/mini/cache/onebrowser" })).toEqual({
      data: "/Volumes/APFS1TB/mini/appdata/onebrowser",
      profiles: "/Volumes/APFS1TB/mini/appdata/onebrowser/profiles",
      db: "/Volumes/APFS1TB/mini/appdata/onebrowser/onebrowser.sqlite",
      cache: "/Volumes/APFS1TB/mini/cache/onebrowser",
      anonCache: "/Volumes/APFS1TB/mini/cache/onebrowser/profiles/anon",
      anon: "/Volumes/APFS1TB/mini/appdata/onebrowser/profiles/anon",
    });
  });

  it("ignore an empty or relative value rather than resolve it against wherever the daemon was started", () => {
    expect(dirFromEnv("X", "/default", { X: "" })).toBe("/default");
    expect(dirFromEnv("X", "/default", { X: "  " })).toBe("/default");
    expect(dirFromEnv("X", "/default", { X: "mini/appdata" })).toBe("/default");
    expect(dirFromEnv("X", "/default", {})).toBe("/default");
    expect(dirFromEnv("X", "/default", { X: " /a/b/../c " })).toBe("/a/c");
  });
});

describe("the code-sign clone sweep", () => {
  let root: string;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  // Card L0b: a clone's age is when it was made. macOS moves a folder's creation time back when its modification time is set earlier, Linux does not,
  // so a test cannot make an old folder by `utimes` on both hosts: the age is given to the sweep by name, and the folder is still given the old time.
  const ages = new Map<string, number>();
  const madeAt = async (path: string) => Date.now() - (ages.get(basename(path)) ?? 0);
  const clone = (name: string, ageMs: number) => {
    mkdirSync(join(root, name, "Google Chrome.app", "Contents"), { recursive: true });
    writeFileSync(join(root, name, "Google Chrome.app", "Contents", "Info.plist"), "x");
    const at = (Date.now() - ageMs) / 1000;
    utimesSync(join(root, name), at, at);
    ages.set(name, ageMs);
  };

  it("removes the old clones nothing holds, and keeps the held, the new and anything that is not a clone", async () => {
    root = mkdtempSync(join(tmpdir(), "clones-"));
    clone("code_sign_clone.KNCN55", 9 * 3_600_000);
    clone("code_sign_clone.10o5Pt", 22 * 3_600_000);
    clone("code_sign_clone.5jOuOz", 22 * 3_600_000);
    clone("code_sign_clone.4WD7V5", 60_000);
    mkdirSync(join(root, "something-else"));
    const sweep = await removeLeftoverClones({ root, madeAt, held: async () => new Set(["code_sign_clone.KNCN55"]) });
    expect(sweep).toEqual({ root, removed: ["code_sign_clone.10o5Pt", "code_sign_clone.5jOuOz"], kept: ["code_sign_clone.KNCN55"], young: ["code_sign_clone.4WD7V5"] });
    expect(readdirSync(root).sort()).toEqual(["code_sign_clone.4WD7V5", "code_sign_clone.KNCN55", "something-else"]);
  });

  it("removes nothing when lsof cannot be asked, or when there is no folder", async () => {
    root = mkdtempSync(join(tmpdir(), "clones-"));
    clone("code_sign_clone.10o5Pt", 2 * CLONE_MIN_AGE_MS);
    expect(await removeLeftoverClones({ root, held: async () => null })).toMatchObject({ removed: [], skipped: "lsof could not be asked which clones are in use" });
    expect(readdirSync(root)).toEqual(["code_sign_clone.10o5Pt"]);
    expect(await removeLeftoverClones({ root: join(root, "absent"), held: async () => new Set() })).toMatchObject({ removed: [], skipped: "no clone folder" });
    expect(await removeLeftoverClones({ root: null })).toMatchObject({ removed: [], skipped: "no clone folder on this platform" });
  });

  describe("after crashes", () => {
    afterEach(() => vi.useRealTimers());

    it("waits past the minimum age, then sweeps once for a run of crashes, each putting it off", async () => {
      expect(CRASH_SWEEP_DELAY_MS).toBeGreaterThan(CLONE_MIN_AGE_MS);
      vi.useFakeTimers();
      const sweep = vi.fn(async () => {});
      const after = sweepAfterCrashes(sweep, 1_000);
      for (let i = 0; i < 11; i++) after.crashed();
      await vi.advanceTimersByTimeAsync(600);
      after.crashed();
      await vi.advanceTimersByTimeAsync(999);
      expect(sweep).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(sweep).toHaveBeenCalledTimes(1);
      after.crashed();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sweep).toHaveBeenCalledTimes(2);
    });

    it("sweeps nothing once stopped, and a failed sweep does not throw", async () => {
      vi.useFakeTimers();
      const sweep = vi.fn(async () => {
        throw new Error("lsof went away");
      });
      const after = sweepAfterCrashes(sweep, 1_000);
      after.crashed();
      after.stop();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sweep).not.toHaveBeenCalled();
      after.crashed();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sweep).toHaveBeenCalledTimes(1);
    });
  });
});
