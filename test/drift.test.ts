/**
 * The unreadable-page keeper's rules, against a temporary directory: once per
 * engine per day, seven days kept, owner-only, and nothing else touched.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRIFT_RETENTION_DAYS, pruneDrift, saveDriftPage } from "../src/consumers/googlong/drift.ts";
import { DATA_DIR, DRIFT_DIR } from "../src/paths.ts";

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "drift-"));
  dir = join(root, "drift");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const day = (iso: string) => new Date(`${iso}T12:00:00Z`);

describe("once per engine per day", () => {
  it("keeps the first unreadable page of the day, and not the next", () => {
    const first = saveDriftPage(dir, "ia_scholar", "<p>first</p>", day("2026-10-03"));
    expect(first).toBe(join(dir, "ia_scholar-2026-10-03.html"));
    expect(saveDriftPage(dir, "ia_scholar", "<p>second</p>", day("2026-10-03"))).toBeNull();
    expect(readFileSync(first!, "utf8")).toBe("<p>first</p>");
  });

  it("keeps one for each engine, and one again the next day", () => {
    expect(saveDriftPage(dir, "google", "g", day("2026-10-03"))).not.toBeNull();
    expect(saveDriftPage(dir, "ia_scholar", "i", day("2026-10-03"))).not.toBeNull();
    expect(saveDriftPage(dir, "google", "g2", day("2026-10-04"))).not.toBeNull();
    expect(readdirSync(dir).sort()).toEqual(["google-2026-10-03.html", "google-2026-10-04.html", "ia_scholar-2026-10-03.html"]);
  });

  it("cannot be steered out of its directory by an engine id", () => {
    const saved = saveDriftPage(dir, "../../etc/x", "p", day("2026-10-03"))!;
    expect(saved.startsWith(dir + "/")).toBe(true);
    expect(readdirSync(dir)).toEqual(["_etc_x-2026-10-03.html"]);
  });
});

describe("seven days kept", () => {
  it("deletes pages dated more than seven days back when the next is written, and nothing else", () => {
    saveDriftPage(dir, "google", "old", day("2026-09-25"));
    saveDriftPage(dir, "google", "edge", day("2026-09-26"));
    writeFileSync(join(dir, "notes.txt"), "the owner's own file");
    saveDriftPage(dir, "google", "today", day("2026-10-03"));
    expect(DRIFT_RETENTION_DAYS).toBe(7);
    expect(readdirSync(dir).sort()).toEqual(["google-2026-09-26.html", "google-2026-10-03.html", "notes.txt"]);
  });

  it("prunes on its own, and says how many", () => {
    saveDriftPage(dir, "a", "x", day("2026-09-01"));
    saveDriftPage(dir, "b", "x", day("2026-09-02"));
    expect(pruneDrift(dir, day("2026-10-03"))).toBe(2);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("where and how", () => {
  it("is owner-only: the directory 0700 and each page 0600, even over a looser directory", () => {
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    saveDriftPage(dir, "google", "p", day("2026-10-03"));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "google-2026-10-03.html")).mode & 0o777).toBe(0o600);
  });

  it("lives under the data directory, never under the repository", () => {
    expect(DRIFT_DIR).toBe(join(DATA_DIR, "drift"));
    expect(DRIFT_DIR.startsWith(process.cwd())).toBe(false);
  });
});
