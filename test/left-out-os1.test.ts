/**
 * Card OS1: an older settings file, without the lines whose default is new, is told so by name at the start; with the lines it is told nothing.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { leftOut, unwritten } from "../src/config/left-out.ts";
import { parseConfig } from "../src/config/load.ts";
import { Store } from "../src/store/index.ts";

const BRIDGE = "seats:\n  bridge: { project_id: demo, api_key: not-a-key-at-all, take_requests: true }\n";
const OLDER = `version: 1\nnode: mini\nprograms:\n  enabled: true\n  surfaces: { claude-code: { enabled: true } }\n${BRIDGE}payments:\n  publish: true\nprofiles:\n  - { id: anon, class: anon, cdp_port: 7710, enabled: false }\n`;
const names = (text: string) => leftOut(parseConfig(text), "/data/backups").map((line) => line.split(":")[0]);

describe("the lines an older file leaves out (card OS1)", () => {
  it("are named, each by its setting, with what holds instead", () => {
    expect(names(OLDER)).toEqual(["backup_dir", "programs.cloud_may_skip_permissions", "programs.cloud_may_use_tools", "payments.keys_shared_by_default", "seats.timezone"]);
    expect(leftOut(parseConfig(OLDER), "/data/backups")[0]).toBe("backup_dir: the store's daily copy goes to /data/backups");
  });

  it("are not named once written, whichever way", () => {
    const written = OLDER.replace("  enabled: true\n  surfaces", "  enabled: true\n  cloud_may_skip_permissions: false\n  cloud_may_use_tools: true\n  surfaces").replace("  publish: true\n", "  publish: true\n  keys_shared_by_default: true\n").replace("seats:\n", "seats:\n  timezone: Europe/Paris\n") + "backup_dir: off\n";
    expect(names(written)).toEqual([]);
  });

  it("say nothing of what is off", () => {
    expect(names("version: 1\nnode: desk\nprofiles:\n  - { id: anon, class: anon, cdp_port: 7710, enabled: false }\n")).toEqual(["backup_dir"]);
  });
});

describe("the public site's names and the time zones", () => {
  it("are named where their block is there and the line isn't written", () => {
    expect(unwritten({})).toEqual([]);
    expect(unwritten({ bmoretgif: { site: { name: "Mine", origin: "https://tgif.example.org" } }, seats: { timezone: "Europe/Paris" }, front_page: {} })).toEqual(["bmoretgif.site.subscribe", "bmoretgif.site.join", "front_page.timezone", "bmoretgif.timezone"]);
    const said = leftOut({ ...parseConfig(OLDER), unwritten: ["bmoretgif.site.join", "seats.timezone"] }, null);
    expect(said.slice(-2).map((line) => line.split(":")[0])).toEqual(["bmoretgif.site.join", "seats.timezone"]);
    expect(said.at(-2)).toBe("bmoretgif.site.join: the public page has no join button");
  });
});

describe("who is told", () => {
  it("a store that was here before the new defaults, not a new one", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-leftout-"));
    try {
      const file = join(dir, "store.sqlite");
      const fresh = new Store(file);
      expect(fresh.madeBefore("095-quiet-shared")).toBe(false);
      fresh.close();
      const db = new DatabaseSync(file);
      db.prepare("UPDATE schema_version SET applied_at = ? WHERE version = 1").run("2026-09-01T00:00:00.000Z");
      db.close();
      const older = new Store(file);
      expect(older.madeBefore("095-quiet-shared")).toBe(true);
      older.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
