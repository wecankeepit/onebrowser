/** A database change is known by its name: a copy's own changes and ours go side by side, and an older build goes on running on what a newer one opened. */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrationList, Store } from "../src/store/index.ts";
import { MIGRATIONS, type Migration } from "../src/store/schema.ts";
import { OWN_MIGRATIONS } from "../src/store/own.ts";

let dir = "";
let file = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "onebrowser-by-name-"));
  file = join(dir, "store.sqlite");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const own: Migration = { name: "own-notes", sql: "CREATE TABLE own_notes (line TEXT)" };
const last = MIGRATIONS.at(-1)!;
const before = MIGRATIONS.slice(0, -1);
const open = (list: readonly Migration[]) => new Store(file, list).close();
const look = <T>(work: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(file);
  try {
    return work(db);
  } finally {
    db.close();
  }
};
const recorded = () => look((db) => db.prepare("SELECT version, name FROM schema_version ORDER BY version").all().map((row) => [row["version"], row["name"]]));
/** What a build from before this change does at its start: everything in its list past the highest number recorded. */
const oldBuildWouldApply = (list: readonly Migration[]) => {
  const highest = look((db) => Number(db.prepare("SELECT MAX(version) AS v FROM schema_version").get()!["v"]));
  return list.filter((_, i) => i + 1 > highest);
};

describe("database changes by name", () => {
  it("applies ours that are new, though somebody's own change already has that number", () => {
    open(migrationList(before, [own]));
    expect(recorded().at(-1)).toEqual([MIGRATIONS.length, "own-notes"]);
    open(migrationList(MIGRATIONS, [own]));
    expect(recorded().at(-1)).toEqual([MIGRATIONS.length + 1, last.name]);
    expect(recorded()).toHaveLength(MIGRATIONS.length + 1);
    // And again: nothing is left to apply, or applying own-notes twice would throw.
    open(migrationList(MIGRATIONS, [own]));
    expect(recorded()).toHaveLength(MIGRATIONS.length + 1);
  });

  it("never runs a name again, whatever number it is recorded under", () => {
    open(MIGRATIONS);
    look((db) => db.prepare("UPDATE schema_version SET version = version + 500 WHERE name = ?").run(before.at(-1)!.name));
    expect(() => open(MIGRATIONS)).not.toThrow();
    expect(recorded()).toHaveLength(MIGRATIONS.length);
  });

  it("lets an older build go on running on a store the newer one has opened", () => {
    open(before);
    open(migrationList(MIGRATIONS, [own]));
    // An older build of this kind, and one from before, which went by number.
    expect(() => open(before)).not.toThrow();
    expect(oldBuildWouldApply(before)).toEqual([]);
    expect(oldBuildWouldApply(MIGRATIONS)).toEqual([]);
  });

  it("leaves a name it doesn't know as it is", () => {
    open(MIGRATIONS);
    look((db) => db.prepare("INSERT INTO schema_version (version, name, applied_at) VALUES (?, 'somebody-elses', 'x')").run(MIGRATIONS.length + 1));
    const held = recorded();
    expect(() => open(MIGRATIONS)).not.toThrow();
    expect(recorded()).toEqual(held);
  });

  it("leaves the store as it was where a change fails, and says which and how to go back", () => {
    open(MIGRATIONS);
    const held = recorded();
    const bad: Migration = { name: "own-bad", sql: "CREATE TABLE half (x); INSERT INTO nowhere VALUES (1)" };
    expect(() => open(migrationList(MIGRATIONS, [bad]))).toThrow(/the database change "own-bad" failed \(.*nowhere.*nothing of it was kept.*version you ran before.*own\.ts/);
    expect(recorded()).toEqual(held);
    expect(look((db) => db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").all())).toEqual([]);
    expect(() => open(MIGRATIONS)).not.toThrow();
  });

  it("puts somebody's own after ours, and takes the same change named twice as one", () => {
    expect(migrationList(MIGRATIONS, [own, own]).map((m) => m.name)).toEqual([...MIGRATIONS.map((m) => m.name), "own-notes"]);
    expect(migrationList(MIGRATIONS, OWN_MIGRATIONS)).toEqual(MIGRATIONS);
  });

  it("stops with a sentence at one name for two different changes, and at a name of their own that ours could take", () => {
    expect(() => migrationList(MIGRATIONS, [own, { name: "own-notes", sql: "CREATE TABLE other (x)" }])).toThrow(/two different database changes are both called "own-notes"/);
    expect(() => migrationList([...MIGRATIONS, { name: last.name, sql: "CREATE TABLE other (x)" }], [])).toThrow(/two different database changes/);
    expect(() => migrationList(MIGRATIONS, [{ name: "100-notes", sql: "CREATE TABLE other (x)" }])).toThrow(/starts with "own-"/);
    // Nothing was opened, so nothing was applied.
    expect(OWN_MIGRATIONS).toEqual([]);
  });

  it("applies a change once where two programs open the file at the same moment, and neither fails", async () => {
    const adds: Migration = { name: "own-adds-a-line", sql: "INSERT INTO own_notes (line) VALUES ('once')" };
    open(migrationList(before, [own]));
    // Another program is writing: both openers read the names, then wait for their turn.
    const held = new DatabaseSync(file);
    held.exec("BEGIN IMMEDIATE");
    const code = `const { Store } = await import(${JSON.stringify(fileURLToPath(new URL("../src/store/index.ts", import.meta.url)))});
      process.stdout.write("opening\\n");
      new Store(${JSON.stringify(file)}, ${JSON.stringify([...before, own, adds])}).close();`;
    const openers = [0, 1].map(() => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
      let err = "";
      child.stderr.on("data", (chunk) => (err += chunk));
      return { reached: new Promise<void>((done) => child.stdout.once("data", () => done())), ended: new Promise<{ code: number | null; err: string }>((done) => child.on("close", (status) => done({ code: status, err }))) };
    });
    await Promise.all(openers.map((o) => o.reached));
    await new Promise((done) => setTimeout(done, 1_000));
    held.exec("COMMIT");
    held.close();
    for (const { code: status, err } of await Promise.all(openers.map((o) => o.ended))) expect(status, err).toBe(0);
    expect(look((db) => db.prepare("SELECT COUNT(*) AS n FROM own_notes").get()!["n"])).toBe(1);
    expect(recorded().filter(([, name]) => name === adds.name)).toHaveLength(1);
  }, 60_000);
});
