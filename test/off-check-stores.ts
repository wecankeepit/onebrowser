/**
 * Fixtures for the tests of `docs/mini-off-check/*` (card G6, 26 December 2026): a store made by the code's own migrations, whole (`makeStore(file)`), or only up to one of them (`makeStore(file, 94)`:
 * what batch 5's store is). Each migration's SQL is the code's own, run in order with its `schema_version` row, as `Store` does; no copy of a real store, and no row but the ones a test puts in.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "../src/store/schema.ts";

/** A store file with the migrations up to `version` applied (all of them when it is left out). */
export function makeStore(file: string, version: number = MIGRATIONS.length): void {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  for (const [index, migration] of MIGRATIONS.entries()) {
    if (index + 1 > version) break;
    db.exec(migration.sql);
    db.prepare("INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)").run(index + 1, migration.name, new Date().toISOString());
  }
  db.close();
}

export interface FixtureEvent {
  at: string;
  level?: "info" | "warn" | "error";
  profile?: string | null;
  type: string;
  msg: string;
}

export function addEvents(file: string, events: FixtureEvent[]): void {
  const db = new DatabaseSync(file);
  const put = db.prepare("INSERT INTO events (at, level, profile, type, msg) VALUES (?, ?, ?, ?, ?)");
  for (const e of events) put.run(e.at, e.level ?? "info", e.profile ?? null, e.type, e.msg);
  db.close();
}
