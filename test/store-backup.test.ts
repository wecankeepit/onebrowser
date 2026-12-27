/**
 * The store's daily backup (the manager's ruling, 30 October 2026): once a local day after 04:00, to a folder inside the
 * other drive's, written whole or not at all, checked, the newest seven kept, an unmounted drive skipped quietly.
 * Every folder here is a temporary one; nothing is written to the drive.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { MaintenanceScheduler } from "../src/schedule/maintenance.ts";
import { BACKUP_KEEP, BACKUP_RETRY_MS, localDay, StoreBackup } from "../src/store/backup.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

let root: string;
let drive: string;
let dir: string;
let store: Store;
const storeFile = () => join(root, "onebrowser.sqlite");
const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, "0")}:30:00`).getTime();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "store-backup-"));
  drive = join(root, "MacMiniOverflow");
  dir = join(drive, "onebrowser-store");
  mkdirSync(drive);
  store = new Store(join(root, "onebrowser.sqlite"));
  store.appendEvent({ level: "info", type: "test.event", msg: "one row to copy" });
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the store's daily copy", () => {
  it("is taken once a local day after 04:00, whole, checked, and readable as the store", async () => {
    const backup = new StoreBackup(dir, storeFile());
    expect(await backup.runIfDue(store, at("2026-10-31", 3))).toEqual({ state: "not_due" });
    const done = await backup.runIfDue(store, at("2026-10-31", 4));
    expect(done).toMatchObject({ state: "done", file: join(dir, "onebrowser-2026-10-31.sqlite"), removed: [] });
    expect(readdirSync(dir)).toEqual(["onebrowser-2026-10-31.sqlite"]);
    const copy = new DatabaseSync(join(dir, "onebrowser-2026-10-31.sqlite"), { readOnly: true });
    expect((copy.prepare("SELECT msg FROM events WHERE type = 'test.event'").get() as { msg: string }).msg).toBe("one row to copy");
    copy.close();
    // Once that day.
    expect(await backup.runIfDue(store, at("2026-10-31", 23))).toEqual({ state: "not_due" });
    expect(localDay(at("2026-10-31", 23))).toBe("2026-10-31");
  });

  it("keeps the newest seven and clears a partial a stopped daemon left", async () => {
    mkdirSync(dir);
    for (let d = 20; d <= 29; d++) writeFileSync(join(dir, `onebrowser-2026-10-${d}.sqlite`), "old");
    writeFileSync(join(dir, "onebrowser-2026-10-29.sqlite.partial"), "half");
    writeFileSync(join(dir, "notes.txt"), "the owner's");
    const done = await new StoreBackup(dir, storeFile()).runIfDue(store, at("2026-10-30", 9));
    expect(done).toMatchObject({ state: "done" });
    const kept = readdirSync(dir).filter((name) => name.endsWith(".sqlite")).sort();
    expect(kept).toHaveLength(BACKUP_KEEP);
    expect(kept[0]).toBe("onebrowser-2026-10-24.sqlite");
    expect(kept.at(-1)).toBe("onebrowser-2026-10-30.sqlite");
    expect(existsSync(join(dir, "onebrowser-2026-10-29.sqlite.partial"))).toBe(false);
    expect(existsSync(join(dir, "notes.txt"))).toBe(true);
  });

  it("skips a day the drive is not mounted, and never makes the folder on the mount point", async () => {
    const away = join(root, "absent-drive", "onebrowser-store");
    expect(await new StoreBackup(away, storeFile()).runIfDue(store, at("2026-10-31", 9))).toEqual({ state: "unmounted" });
    expect(existsSync(join(root, "absent-drive"))).toBe(false);
  });

  it("leaves no partial when the copy fails, says why, and tries again an hour later", async () => {
    const backup = new StoreBackup(dir, storeFile());
    const broken = { backupTo: async () => Promise.reject(new Error("disk full")) };
    expect(await backup.runIfDue(broken, at("2026-10-31", 9))).toEqual({ state: "failed", reason: "disk full" });
    expect(readdirSync(dir)).toEqual([]);
    expect(await backup.runIfDue(store, at("2026-10-31", 9) + BACKUP_RETRY_MS - 1)).toEqual({ state: "not_due" });
    expect(await backup.runIfDue(store, at("2026-10-31", 9) + BACKUP_RETRY_MS)).toMatchObject({ state: "done" });
  });
});

describe("the check of the copy, in a process of its own (card w2-start)", () => {
  const writes = (content: string | null) => ({
    backupTo: async (file: string) => {
      if (content !== null) writeFileSync(file, content);
      return 0;
    },
  });
  const failedWith = async (backup: StoreBackup, from: Pick<Store, "backupTo">) => {
    const outcome = await backup.runIfDue(from, at("2026-10-31", 9));
    expect(readdirSync(dir)).toEqual([]);
    expect(outcome.state).toBe("failed");
    return outcome.state === "failed" ? outcome.reason : "";
  };

  it("never calls good a copy that is no store, is empty, or was not written", async () => {
    expect(await failedWith(new StoreBackup(dir, storeFile()), writes("not a database ".repeat(1000)))).toMatch(/^quick_check answered "file is not a database/);
    expect(await failedWith(new StoreBackup(dir, storeFile()), writes(""))).toBe('quick_check answered "the copy is empty"');
    expect(await failedWith(new StoreBackup(dir, storeFile()), writes(null))).toMatch(/^ENOENT/);
  });

  it("never calls good a copy whose check ran past its limit", async () => {
    expect(await failedWith(new StoreBackup(dir, storeFile(), { putLimitMs: 1 }), store)).toBe("the backup drive didn't answer");
  });

  it("lets the loop turn while it checks", async () => {
    let turns = 0;
    const timer = setInterval(() => (turns += 1), 1);
    // The copy is made first, so only the check is timed.
    const made = { backupTo: (file: string) => store.backupTo(file).then((pages) => ((turns = 0), pages)) };
    const outcome = await new StoreBackup(dir, storeFile()).runIfDue(made, at("2026-10-31", 9));
    clearInterval(timer);
    expect(outcome.state).toBe("done");
    expect(turns).toBeGreaterThan(5);
  });
});

describe("a backup drive that does not answer (card w2-backup-apart)", () => {
  /** A stand-in for backup-check.ts: it notes what it was asked and by which process, then does as `body` says. */
  const standIn = (body: string): string => {
    const script = join(root, "apart.mjs");
    writeFileSync(script, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(join(root, "asked"))}, process.argv[2] + " " + process.pid + "\\n");\n${body}\n`);
    return script;
  };
  const silent = () => standIn("setInterval(() => {}, 1000);");
  const asked = (): string[] => (existsSync(join(root, "asked")) ? readFileSync(join(root, "asked"), "utf8").trim().split("\n") : []);
  const pids = () => asked().map((line) => Number(line.split(" ")[1]));
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  /** As on a stalled drive: the process does not end when it is told to. */
  const unending = { lookLimitMs: 1500, end: () => {} };
  const stop = async (pid: number) => {
    process.kill(pid, "SIGKILL");
    while (alive(pid)) await new Promise((done) => setTimeout(done, 20));
    await new Promise((done) => setTimeout(done, 100));
  };
  afterEach(async () => {
    for (const pid of pids()) if (alive(pid)) await stop(pid);
  });

  it("does nothing in the folder itself: it makes the copy beside the store, hands it over, and takes it away", async () => {
    const script = standIn(`process.stdout.write(process.argv[2] === "look" ? '{"state":"due"}' : '{"state":"done","bytes":5,"removed":["x"]}');`);
    const done = await new StoreBackup(dir, storeFile(), { script }).runIfDue(store, at("2026-10-31", 9));
    expect(done).toMatchObject({ state: "done", bytes: 5, removed: ["x"] });
    expect(asked().map((line) => line.split(" ")[0])).toEqual(["look", "put"]);
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(root).filter((name) => name.includes("day-copy"))).toEqual([]);
  });

  it("stops waiting, says so once, and starts no other while that one is there", async () => {
    const backup = new StoreBackup(dir, storeFile(), { ...unending, script: silent() });
    expect(await backup.runIfDue(store, at("2026-10-31", 9))).toEqual({ state: "failed", reason: "the backup drive didn't answer" });
    expect(await backup.runIfDue(store, at("2026-10-31", 9) + BACKUP_RETRY_MS)).toEqual({ state: "not_due" });
    // Once a day after that, for as long as it lasts.
    expect(await backup.runIfDue(store, at("2026-11-01", 9))).toMatchObject({ state: "failed", reason: expect.stringMatching(/^the backup drive didn't answer: an earlier attempt still waits/) });
    expect(await backup.runIfDue(store, at("2026-11-01", 12))).toEqual({ state: "not_due" });
    expect(asked()).toHaveLength(1);
    await stop(pids()[0]!);
    expect(await backup.runIfDue(store, at("2026-11-02", 9))).toMatchObject({ state: "failed" });
    expect(asked()).toHaveLength(2);
  });

  it("takes no answer that comes after the limit", async () => {
    const script = standIn(`setTimeout(() => process.stdout.write('{"state":"there"}'), 1500);`);
    const backup = new StoreBackup(dir, storeFile(), { lookLimitMs: 400, end: () => {}, script });
    expect(await backup.runIfDue(store, at("2026-10-31", 9))).toEqual({ state: "failed", reason: "the backup drive didn't answer" });
    while (pids().some(alive)) await new Promise((done) => setTimeout(done, 20));
    await new Promise((done) => setTimeout(done, 100));
    // The late "there" counted for nothing: it is asked again.
    await backup.runIfDue(store, at("2026-10-31", 9) + BACKUP_RETRY_MS);
    expect(asked()).toHaveLength(2);
  });

  it("names and removes nothing once the wait has ended", async () => {
    mkdirSync(dir);
    for (const d of [20, 21]) writeFileSync(join(dir, `onebrowser-2026-10-${d}.sqlite`), "old");
    const from = join(root, "made.sqlite");
    await store.backupTo(from);
    const script = fileURLToPath(new URL("../src/store/backup-check.ts", import.meta.url));
    const said = execFileSync(process.execPath, [script, "put", from, dir, join(dir, "onebrowser-2026-10-31.sqlite"), "1", "0"]).toString();
    expect(JSON.parse(said)).toEqual({ state: "failed", reason: "the copy was ready too late" });
    expect(readdirSync(dir).sort()).toEqual(["onebrowser-2026-10-20.sqlite", "onebrowser-2026-10-21.sqlite"]);
  });

  it("makes no copy where the store's own drive has no room for it, and says how much it lacks", async () => {
    const backup = new StoreBackup(dir, storeFile(), { freeBytes: () => 0 });
    expect(await backup.runIfDue(store, at("2026-10-31", 9))).toMatchObject({ state: "failed", reason: expect.stringMatching(/^no room beside the store for the day's copy: \d+ MB needed, 0 MB free$/) });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("lets maintenance go on", async () => {
    const registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const backup = new StoreBackup(dir, storeFile(), { ...unending, script: silent() });
    const tick = await new MaintenanceScheduler({ registry, logger: pino({ level: "silent" }), backup }).tick(at("2026-10-31", 9));
    expect(tick.store_backup).toBe("failed: the backup drive didn't answer");
    expect(registry.status().events.find((e) => e.type === "store.backup_failed")!.msg).toBe("the store's daily copy failed, trying again in an hour: the backup drive didn't answer");
  });
});

describe("from the maintenance tick", () => {
  it("records store.backed_up and store.backup_failed, and takes no copy without a backup given", async () => {
    const registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const logger = pino({ level: "silent" });
    expect((await new MaintenanceScheduler({ registry, logger }).tick(at("2026-10-31", 9))).store_backup).toBeNull();
    const tick = await new MaintenanceScheduler({ registry, logger, backup: new StoreBackup(dir, storeFile()) }).tick(at("2026-10-31", 9));
    expect(tick.store_backup).toBe(join(dir, "onebrowser-2026-10-31.sqlite"));
    expect(registry.status().events.find((e) => e.type === "store.backed_up")!.msg).toMatch(/onebrowser-2026-10-31\.sqlite: \d+ MB in \d+ ms, checked$/);
    // A file where the folder should be: the copy cannot be made.
    rmSync(dir, { recursive: true, force: true });
    writeFileSync(dir, "not a folder");
    const failed = await new MaintenanceScheduler({ registry, logger, backup: new StoreBackup(dir, storeFile()) }).tick(at("2026-11-01", 9));
    expect(failed.store_backup).toMatch(/^failed: /);
    expect(registry.status().events.find((e) => e.type === "store.backup_failed")!.msg).toMatch(/^the store's daily copy failed, trying again in an hour: /);
  });
});

describe("where the copy goes (card OS1)", () => {
  it("is `backups` in the data folder unless the config names another; the environment wins over both", async () => {
    const { storeBackupDir, DATA_DIR } = await import("../src/paths.ts");
    const before = process.env["ONEBROWSER_BACKUP_DIR"];
    try {
      delete process.env["ONEBROWSER_BACKUP_DIR"];
      expect(storeBackupDir()).toBe(`${DATA_DIR}/backups`);
      expect(storeBackupDir("/srv/second-drive/store")).toBe("/srv/second-drive/store");
      expect(storeBackupDir("off")).toBeNull();
      process.env["ONEBROWSER_BACKUP_DIR"] = "/srv/from-env";
      expect(storeBackupDir("/srv/second-drive/store")).toBe("/srv/from-env");
    } finally {
      if (before === undefined) delete process.env["ONEBROWSER_BACKUP_DIR"];
      else process.env["ONEBROWSER_BACKUP_DIR"] = before;
    }
  });
});
