/**
 * Antigravity's app-data folder on the data disk (the owner's ask, 7 December 2026; contract program-seats §20): agy refuses an
 * absolute `--app-data-dir`, so `~/.gemini/onebrowser-agy` is a link to `<data dir>/agy-app-data`, made only where it is missing,
 * and the session cleanup still removes exactly the turn's own conversation and brain folder through the link.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ANTIGRAVITY_APP_DATA, ANTIGRAVITY_DATA_FOLDER, antigravityAdapter, awayVolume, ensureAntigravityAppData, removeAntigravitySession } from "../src/programs/antigravity.ts";
import { filesRoot } from "../src/seats/files.ts";
import { DATA_DIR } from "../src/paths.ts";

const ID = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";
let root: string;
let home: string;
let data: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agy-data-"));
  home = join(root, "home");
  data = join(root, "disk", "onebrowser");
  mkdirSync(join(home, ".gemini"), { recursive: true });
  mkdirSync(data, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const link = () => join(home, ".gemini", ANTIGRAVITY_APP_DATA);
const target = () => join(data, ANTIGRAVITY_DATA_FOLDER);
/** A conversation and a brain folder for a session, in the given app-data folder. */
const session = (base: string, id: string) => {
  mkdirSync(join(base, "conversations"), { recursive: true });
  mkdirSync(join(base, "brain", id), { recursive: true });
  for (const ext of ["db", "db-wal", "db-shm"]) writeFileSync(join(base, "conversations", `${id}.${ext}`), "x");
  writeFileSync(join(base, "brain", id, "note"), "x");
};

describe("the link to the data disk", () => {
  it("is made where agy's folder is missing, to a folder of ours on the data disk, 0700, and is then ready", () => {
    expect(ensureAntigravityAppData(home, data)).toBe("linked");
    expect(lstatSync(link()).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link())).toBe(target());
    expect(statSync(target()).mode & 0o777).toBe(0o700);
    expect(ensureAntigravityAppData(home, data)).toBe("ready");
  });

  it("leaves a real folder alone (its contents are the owner's to move), a link elsewhere alone, and makes nothing without ~/.gemini or an absolute data folder", () => {
    mkdirSync(link());
    writeFileSync(join(link(), "keep"), "his");
    expect(ensureAntigravityAppData(home, data)).toBe("folder");
    expect(readdirSync(link())).toEqual(["keep"]);
    expect(existsSync(target())).toBe(false);
    rmSync(link(), { recursive: true });
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), link());
    expect(ensureAntigravityAppData(home, data)).toBe("other");
    expect(readlinkSync(link())).toBe(join(root, "elsewhere"));
    // No ~/.gemini: agy's own folder is never made here.
    const bare = join(root, "bare");
    mkdirSync(bare);
    expect(ensureAntigravityAppData(bare, data)).toBe("none");
    expect(existsSync(join(bare, ".gemini"))).toBe(false);
    expect(ensureAntigravityAppData(home, "relative/dir")).toBe("none");
    expect(ensureAntigravityAppData("", data)).toBe("none");
  });

  it("is mended where its folder has gone, and so is a link to a folder that has gone (card P6)", () => {
    expect(ensureAntigravityAppData(home, data)).toBe("linked");
    rmSync(target(), { recursive: true });
    expect(ensureAntigravityAppData(home, data)).toBe("linked");
    expect(statSync(link()).isDirectory()).toBe(true);
    expect(statSync(target()).mode & 0o777).toBe(0o700);
    rmSync(link());
    symlinkSync(join(root, "a-scratch-folder-since-removed"), link());
    expect(ensureAntigravityAppData(home, data)).toBe("linked");
    expect(readlinkSync(link())).toBe(target());
    expect(existsSync(join(root, "a-scratch-folder-since-removed"))).toBe(false);
    expect(ensureAntigravityAppData(home, data)).toBe("ready");
  });

  it("is left where what it leads to cannot be told: a link that loops is not a missing one", () => {
    symlinkSync(link(), link());
    expect(ensureAntigravityAppData(home, data)).toBe("other");
    expect(readlinkSync(link())).toBe(link());
  });

  it("is what the adapter does before a turn", () => {
    antigravityAdapter.prepare!(home, data);
    expect(readlinkSync(link())).toBe(target());
  });
});

describe("the session cleanup through the link", () => {
  it("leaves a dead link towards a volume that is not mounted: something is behind it (card P6)", () => {
    const there = (...paths: string[]) => (path: string) => paths.includes(path);
    expect(awayVolume("/Volumes/Data/agy", there("/Volumes"))).toBe(true);
    expect(awayVolume("/mnt/data/agy", there())).toBe(true);
    expect(awayVolume("/run/media/me/disk/agy", there("/run/media", "/run/media/me"))).toBe(true);
    // The volume is there and only the folder is gone, or it is no volume's path: a folder removed.
    expect(awayVolume("/Volumes/Data/agy", there("/Volumes", "/Volumes/Data"))).toBe(false);
    expect(awayVolume("/run/media/me/disk/agy", there("/run/media", "/run/media/me", "/run/media/me/disk"))).toBe(false);
    expect(awayVolume("/tmp/gone/agy", there("/tmp"))).toBe(false);
    expect(awayVolume("/Volumesque/x", there())).toBe(false);
    const home = mkdtempSync(join(tmpdir(), "agy-away-"));
    const data = mkdtempSync(join(tmpdir(), "agy-data-"));
    mkdirSync(join(home, ".gemini"));
    const link = join(home, ".gemini", "onebrowser-agy");
    symlinkSync("/Volumes/onebrowser-test-no-such-volume/agy", link);
    expect(ensureAntigravityAppData(home, data)).toBe("away");
    expect(readlinkSync(link)).toBe("/Volumes/onebrowser-test-no-such-volume/agy");
  });

  it("removes exactly the turn's own conversation and brain folder, and leaves another session's, through the link", () => {
    ensureAntigravityAppData(home, data);
    session(target(), ID);
    session(target(), OTHER);
    removeAntigravitySession(ID, home, data);
    expect(readdirSync(join(target(), "conversations")).sort()).toEqual([`${OTHER}.db`, `${OTHER}.db-shm`, `${OTHER}.db-wal`]);
    expect(readdirSync(join(target(), "brain"))).toEqual([OTHER]);
  });

  it("removes nothing through the link where it is not told the data folder, or the link points anywhere but our own folder", () => {
    ensureAntigravityAppData(home, data);
    session(target(), ID);
    removeAntigravitySession(ID, home);
    expect(existsSync(join(target(), "conversations", `${ID}.db`))).toBe(true);
    // A link to some other folder (the owner's own) is not ours to clean.
    rmSync(link());
    const his = join(root, "his-agy");
    session(his, ID);
    symlinkSync(his, link());
    removeAntigravitySession(ID, home, data);
    expect(existsSync(join(his, "conversations", `${ID}.db`))).toBe(true);
    // A path or a glob is no id.
    removeAntigravitySession("../../x", home, data);
    removeAntigravitySession("*", home, data);
    expect(existsSync(join(his, "brain", ID))).toBe(true);
  });

  it("still removes in a real folder under ~/.gemini, as before", () => {
    session(link(), ID);
    removeAntigravitySession(ID, home, data);
    expect(readdirSync(join(link(), "conversations"))).toEqual([]);
  });
});

describe("the web seats' files folder", () => {
  it("is under the data folder, not the system's temporary one", () => {
    expect(filesRoot()).toBe(join(DATA_DIR, "seat-files"));
    expect(filesRoot().startsWith(tmpdir())).toBe(false);
  });
});
