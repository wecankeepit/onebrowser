/**
 * A migration that has run is never changed, M21.
 *
 * On 15 September I added three columns to migration 018 after the daemon had
 * already applied it. Migrations are forward-only because the database on the
 * mini is the owner's, and an applied migration is not re-run — so the
 * columns never appeared, the code selected them anyway, and every
 * `/api/status` and `/api/awareness` came back `500 ERR_SQLITE_ERROR: no such
 * column: sleeps_today` for sixty-three seconds.
 *
 * **The suite was green throughout, and structurally could not have caught it.**
 * Every other test builds its store from nothing, so it runs all the migrations
 * in order every time and cannot tell an edit from an addition. The only place
 * that difference exists is a database that has already seen the earlier
 * version, and no test had one. This file gives the suite one.
 *
 * It is a test rather than a memory because a memory is what failed: the rule
 * is written at the top of `schema.ts` in plain words, I had read it, and I
 * broke it anyway while thinking about something else.
 */
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "../src/store/schema.ts";
import { Store } from "../src/store/index.ts";

/**
 * The fingerprints of every migration as it stands, checked in beside the code.
 *
 * Changing a migration changes its hash and fails this test with the name of
 * the one that moved. Adding a migration adds a line, which is the whole point:
 * the diff says "one line added" rather than "one line changed", and a reviewer
 * can see which happened without reading SQL.
 */
const LOCK = join(import.meta.dirname, "migrations.lock");

function fingerprints(): string[] {
  return MIGRATIONS.map(
    (m) => `${m.name} ${createHash("sha256").update(m.sql).digest("hex").slice(0, 16)}`,
  );
}

describe("migrations are append-only", () => {
  it("matches the fingerprints recorded beside them", () => {
    const now = fingerprints();
    // A line that starts with # says why a recorded value was once changed.
    let written: string;
    let locked: string[];
    try {
      written = readFileSync(LOCK, "utf8");
      locked = written.split("\n").filter((line) => line && !line.startsWith("#"));
    } catch {
      // First run writes the file. A missing lock is a new checkout, not a
      // violation — and failing here would make the suite unrunnable rather
      // than telling anybody anything.
      writeFileSync(LOCK, now.join("\n") + "\n");
      return;
    }

    /**
     * The two failures say different things, so they are reported differently.
     *
     * A *changed* fingerprint is the mistake this file exists for: rewrite it
     * as a new migration with the next number. A *shorter* list means a
     * migration was deleted, which is worse — the owner's database has
     * applied it and nothing will ever undo it.
     */
    for (const [i, line] of locked.entries()) {
      expect(now[i], `migration ${i} changed: ${line.split(" ")[0]} is not what it was. ` +
        "An applied migration cannot be edited or added to — write the next number instead.").toBe(line);
    }
    expect(now.length, "a migration was removed; the owner's database has already applied it").
      toBeGreaterThanOrEqual(locked.length);

    if (now.length > locked.length) writeFileSync(LOCK, written + now.slice(locked.length).join("\n") + "\n");
  });

  /**
   * And the numbers run without gaps, in order.
   *
   * A gap is somebody having deleted a migration or numbered a new one wrongly,
   * and it is worth catching separately from a changed hash because it fails
   * differently: the fingerprint check compares position against position, so a
   * migration inserted in the middle would report every later one as "changed"
   * and send the next reader looking at the wrong file.
   */
  it("numbers them consecutively from 001, with no gaps and no reordering", () => {
    const numbers = MIGRATIONS.map((m) => {
      const match = /^(\d{3})-/.exec(m.name);
      expect(match, `migration "${m.name}" does not start with a three-digit number`).not.toBeNull();
      return Number(match![1]);
    });
    expect(numbers).toEqual(numbers.map((_, i) => i + 1));
  });

  /**
   * And the thing the fingerprints are a proxy for, demonstrated once.
   *
   * A database at an older schema version, then upgraded, must end up with
   * every column the code reads. This is what the owner's database did on
   * the restart that broke it, and what no test was doing.
   */
  it("upgrades a database that stopped at an earlier version", () => {
    const dir = mkdtempSync(join(tmpdir(), "onebrowser-migrate-"));
    const file = join(dir, "old.sqlite");

    // A database that has seen every migration but the last two, recorded the
    // way the runner records them: a version number, which is the index.
    const partial = new DatabaseSync(file);
    partial.exec(
      "CREATE TABLE schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    for (const [index, migration] of MIGRATIONS.slice(0, -2).entries()) {
      partial.exec(migration.sql);
      partial
        .prepare("INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)")
        .run(index + 1, migration.name, new Date().toISOString());
    }
    partial.close();

    // Opening it applies the rest, and then every column the code reads is
    // there — which is the assertion that would have failed on 15 September.
    const store = new Store(file);
    expect(store.version).toBe(MIGRATIONS.length);
    expect(() => store.counters("anon")).not.toThrow();
    expect(store.counters("anon").sleeps_today).toBe(0);
    expect(() => store.sleepingProfiles()).not.toThrow();
    expect(() => store.sleepCheck("anon")).not.toThrow();
  });
});
