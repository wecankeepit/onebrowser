/**
 * Card PU3 (24 December 2026): the folder of our own per version and the `current` link, and every place that starts a program going through it.
 * Each test fails without the change it names. No program is run, nothing outside a temp folder is touched.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawn as nodeSpawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browseSchema, type BrowseConfig } from "../src/config/schema.ts";
import { parseConfig } from "../src/config/load.ts";
import { BrowseRunner } from "../src/browse/run.ts";
import { claudeAdapter } from "../src/programs/claude-code.ts";
import { currentVersion, failedAt, goodVersions, installVersion, LEFTOVER_MS, linkedBinary, markFailed, pruneVersions, removeVersion, switchCurrent, versionsOf, VERSIONS_KEPT } from "../src/programs/current.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "pu3-"));
  made.push(d);
  return d;
};
/** A version folder with its entry file, as the round leaves it: installed from a source file, compared, marked last. */
const version = async (root: string, surface: string, name: string, entry = "claude") => {
  const source = join(root, `.source-${name}`);
  mkdirSync(root, { recursive: true });
  writeFileSync(source, `#!/bin/sh\necho ${name}\n`, { mode: 0o755 });
  const folder = await installVersion(root, surface, name, source, entry);
  rmSync(source);
  return folder;
};

describe("a link to one version's folder (card PU3)", () => {
  it("is absent until a version is switched to, then the entry through the link, and the old one is given back", async () => {
    const root = temp();
    expect(linkedBinary(root, "claude-code")).toBeNull();
    await version(root, "claude-code", "2.1.314");
    await version(root, "claude-code", "2.1.355");
    expect(linkedBinary(root, "claude-code")).toBeNull(); // folders are not a link
    expect(switchCurrent(root, "claude-code", "2.1.314")).toBeNull();
    expect(linkedBinary(root, "claude-code")).toBe(join(root, "claude-code", "current", "claude"));
    expect(currentVersion(root, "claude-code")).toBe("2.1.314");
    expect(switchCurrent(root, "claude-code", "2.1.355")).toBe("2.1.314");
    expect(currentVersion(root, "claude-code")).toBe("2.1.355");
    expect(readlinkSync(join(root, "claude-code", "current"))).toBe("2.1.355"); // plain and relative
  });

  it("is never made to nothing: a name that is not a version, a folder not ours, or one with no entry refuse, and the link stays", async () => {
    const root = temp();
    await version(root, "claude-code", "2.1.314");
    switchCurrent(root, "claude-code", "2.1.314");
    expect(() => switchCurrent(root, "claude-code", "../x")).toThrow(/not a version name/);
    await expect(installVersion(root, "claude-code", "..", join(root, "x"))).rejects.toThrow(/not a version name/);
    mkdirSync(join(root, "claude-code", "2.2.0"));
    expect(() => switchCurrent(root, "claude-code", "2.2.0")).toThrow(/not a folder of ours/);
    expect(currentVersion(root, "claude-code")).toBe("2.1.314");
  });

  it("is not trusted where something else made it: a link with a path in it, or one to a folder that is gone, is no link", () => {
    const root = temp();
    mkdirSync(join(root, "claude-code"), { recursive: true });
    symlinkSync("/usr/bin", join(root, "claude-code", "current"));
    expect(currentVersion(root, "claude-code")).toBeNull();
    rmSync(join(root, "claude-code", "current"));
    symlinkSync("9.9.9", join(root, "claude-code", "current"));
    expect(linkedBinary(root, "claude-code")).toBeNull();
  });

  it("keeps two versions, the running one and the newest other, and removes the rest by exact name only where marked ours", async () => {
    const root = temp();
    for (const v of ["2.1.263", "2.1.314", "2.1.355", "2.1.360"]) await version(root, "claude-code", v);
    mkdirSync(join(root, "claude-code", "2.0.1")); // not ours: no mark
    writeFileSync(join(root, "claude-code", "notes.txt"), "keep");
    switchCurrent(root, "claude-code", "2.1.314"); // running an older one than the newest: it stays, and so does the newest other
    expect(pruneVersions(root, "claude-code")).toEqual(["2.1.263", "2.1.355"]);
    expect(versionsOf(root, "claude-code")).toEqual(["2.1.314", "2.1.360"]);
    expect(VERSIONS_KEPT).toBe(2);
    expect(existsSync(join(root, "claude-code", "2.0.1"))).toBe(true);
    expect(existsSync(join(root, "claude-code", "notes.txt"))).toBe(true);
    expect(lstatSync(join(root, "claude-code", "current")).isSymbolicLink()).toBe(true);
    expect(pruneVersions(root, "claude-code")).toEqual([]);
  });
});

describe("what starts a program goes through the link (card PU3)", () => {
  const service = (programs: string, programsDir?: string) =>
    new ProgramService({
      config: () => parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n${programs}`).programs,
      store: new Store(":memory:"),
      root: join(temp(), "program-work"),
      env: () => ({ PATH: process.env["PATH"], HOME: "/nonexistent" }),
      home: "/nonexistent",
      record: () => {},
      ...(programsDir ? { programsDir } : {}),
    } as never);

  it("starts the linked version, falls back to the program's own path with no link, and lets a `binary` in the config win", async () => {
    const root = temp();
    await version(root, "claude-code", "2.1.314");
    expect(service("", root).binary("claude-code")).toBe(claudeAdapter.defaultBinary); // folders but no link
    switchCurrent(root, "claude-code", "2.1.314");
    expect(service("", root).binary("claude-code")).toBe(join(root, "claude-code", "current", "claude"));
    expect(service("", undefined).binary("claude-code")).toBe(claudeAdapter.defaultBinary); // no programs folder given: as before
    expect(service("  surfaces:\n    claude-code:\n      binary: /opt/own/claude\n", root).binary("claude-code")).toBe("/opt/own/claude");
  });

  // Browse stays on `browse.binary` whatever the link says: a `--chrome` start rewrites ~/.claude/chrome/chrome-native-host to the program it runs from (read in the binary, 24 December), so a
  // copy of ours would leave the owner's Chrome pointing at a folder that prune removes. Nothing here starts a program: the spawn is ours.
  it("starts browse.binary as it is configured, link or no link", async () => {
    const config: BrowseConfig = browseSchema.parse({
      devices: ["11111111-2222-3333-4444-555555555555"],
      effort: { 1: { model: "claude-haiku-5-5" }, 2: { model: "claude-sonnet-5-5" }, 3: { model: "claude-sonnet-5-5" }, 4: { model: "claude-opus-5-5" }, 5: { model: "claude-opus-5-5" } },
      binary: "/opt/own/claude",
    });
    const asked: string[] = [];
    const spawn = ((command: string, _args: string[], options: object) => {
      asked.push(command);
      return nodeSpawn("/nonexistent/stand-in-for-pu3", [], options);
    }) as never;
    const runner = new BrowseRunner({ config: () => config, spawn, deps: { record: () => {}, appendPacerHistory: () => {}, noteBrowseDevice: () => {}, log: () => {} } as never });
    expect(runner.active).toBe(0);
    await runner.run({ prompt: "open https://example.com", effort: 1, maxSteps: 40, timeoutMs: 20_000 })!;
    expect(asked).toEqual(["/opt/own/claude"]);
    expect(runner.active).toBe(0); // counted while it ran, not after
  });
});

// The guard (card SG) has its own test: test/spawn-guard.test.ts.

describe("a folder is whole or it is not there (card PU3)", () => {
  it("makes a marked folder only when the program in it matches its source, and leaves no folder at all where the copy is cut off or wrong", async () => {
    const root = temp();
    const source = join(root, "source");
    writeFileSync(source, "the whole program");
    await expect(installVersion(root, "claude-code", "2.1.314", source, "claude", () => { throw new Error("disk full"); })).rejects.toThrow(/disk full/);
    await expect(installVersion(root, "claude-code", "2.1.314", source, "claude", (_from, to) => writeFileSync(to, "the whole"))).rejects.toThrow(/not the size/);
    await expect(installVersion(root, "claude-code", "2.1.314", source, "claude", (_from, to) => writeFileSync(to, "THE WHOLE PROGRAM"))).rejects.toThrow(/does not match/);
    expect(readdirSync(join(root, "claude-code"))).toEqual([]); // no folder, no leftover
    expect(versionsOf(root, "claude-code")).toEqual([]);
    await installVersion(root, "claude-code", "2.1.314", source); // the next try is not blocked by the failed ones
    expect(versionsOf(root, "claude-code")).toEqual(["2.1.314"]);
    await expect(installVersion(root, "claude-code", "2.1.314", source)).rejects.toThrow(/exists already/);
  });

  it("removes what a cut-off copy left (`.<version>.tmp.<pid>`) only after a day, and never a marked folder by that name", async () => {
    const root = temp();
    await version(root, "claude-code", "2.1.314");
    switchCurrent(root, "claude-code", "2.1.314");
    const leftover = join(root, "claude-code", ".2.1.355.tmp.99999");
    const other = join(root, "claude-code", ".2.1.355.keep");
    for (const d of [leftover, other]) mkdirSync(d);
    const old = new Date(Date.now() - LEFTOVER_MS - 60_000);
    utimesSync(other, old, old);
    expect(pruneVersions(root, "claude-code")).toEqual([]);
    utimesSync(leftover, old, old);
    expect(pruneVersions(root, "claude-code")).toEqual([".2.1.355.tmp.99999"]);
    expect(existsSync(other)).toBe(true); // not named like a leftover: left alone
  });
});

describe("a version that failed its check (card PU3)", () => {
  const NOW = Date.parse("2026-12-24T14:00:00Z");
  it("loses its program file, keeps a mark of when, cannot be switched to, and is not the way back", async () => {
    const root = temp();
    for (const v of ["2.1.314", "2.1.355", "2.1.360"]) await version(root, "claude-code", v);
    switchCurrent(root, "claude-code", "2.1.314");
    markFailed(root, "claude-code", "2.1.360", "question: no answer", NOW);
    expect(failedAt(root, "claude-code", "2.1.360")).toBe(NOW);
    expect(existsSync(join(root, "claude-code", "2.1.360", "claude"))).toBe(false);
    expect(goodVersions(root, "claude-code")).toEqual(["2.1.314", "2.1.355"]);
    expect(() => switchCurrent(root, "claude-code", "2.1.360")).toThrow(/failed its check/);
    expect(() => markFailed(root, "claude-code", "2.1.314", "x", NOW)).toThrow(/is the one running/);
    // The newest other that is kept is the last good one, not the failed newer one.
    expect(pruneVersions(root, "claude-code", undefined, NOW)).toEqual([]);
    expect(versionsOf(root, "claude-code")).toEqual(["2.1.314", "2.1.355", "2.1.360"]);
  });

  it("stays a week as the memory of the try, then goes first; a retry after a day can remove it by its exact name, never the running one", async () => {
    const root = temp();
    for (const v of ["2.1.314", "2.1.355", "2.1.360"]) await version(root, "claude-code", v);
    switchCurrent(root, "claude-code", "2.1.355");
    markFailed(root, "claude-code", "2.1.360", "starts: exit 1", NOW);
    expect(pruneVersions(root, "claude-code", undefined, NOW + 6 * 24 * 3600_000)).toEqual([]);
    expect(pruneVersions(root, "claude-code", undefined, NOW + 8 * 24 * 3600_000)).toEqual(["2.1.360"]);
    markFailed(root, "claude-code", "2.1.314", "x", NOW);
    expect(removeVersion(root, "claude-code", "2.1.314")).toBe(true);
    expect(removeVersion(root, "claude-code", "2.1.355")).toBe(false); // the running one
    expect(removeVersion(root, "claude-code", "9.9.9")).toBe(false); // not there
    expect(versionsOf(root, "claude-code")).toEqual(["2.1.355"]);
  });
});
