/**
 * Clear the bmoreTGIF places rows that Places put outside Maryland for a name
 * asked with no address, the wrong matches 73a055a stops making.
 *
 * Before 73a055a a name with no address was asked as written, with no city and
 * no bias, and its top hit kept wherever it was: run 40's "Main space at Red
 * Giant" was kept as RED SPACE in Cleveland, OH. A placed row is served from
 * the cache without asking again, so a wrong one stays until it is removed.
 * Removed, the name is asked again the new way on its next lookup.
 *
 * Measured from the row itself. Outside Maryland: its Census county is not
 * Maryland's (geoid not 24…), or, with no county, its formatted address names
 * another state. Asked with no address: the key ("places:" and the normalised
 * query, the name then any address) holds no digit, so no street number or ZIP.
 * A row a happening points to is never deleted; the script refuses instead.
 *
 * Most rows it finds are true: real venues in DC, Virginia or New York, whose
 * "outside the city" is the right reason. --id narrows it to the rows named,
 * each of which must be in the list it finds, or it refuses.
 *
 *   node scripts/clear-away-places.mjs                    # list what would go, and the count
 *   node scripts/clear-away-places.mjs --id 362           # only those rows (repeat it, or 362,71)
 *   node scripts/clear-away-places.mjs --write --id 362   # delete exactly those rows
 *   node scripts/clear-away-places.mjs --write            # delete every row it finds
 *   node scripts/clear-away-places.mjs --db <copy.sqlite> # against a copy
 */
import { DatabaseSync } from "node:sqlite";
import { stateOf } from "../src/bmoretgif/places.ts";
import { DATABASE_FILE } from "../src/paths.ts";

const write = process.argv.includes("--write");
const at = process.argv.indexOf("--db");
const path = at === -1 ? DATABASE_FILE : process.argv[at + 1];
const named = process.argv.flatMap((arg, i) => (arg === "--id" ? [process.argv[i + 1] ?? ""] : []));
const only = named.flatMap((value) => value.split(","));
if (!path || path.startsWith("-") || only.some((id) => !/^\d+$/.test(id))) {
  console.error("usage: node scripts/clear-away-places.mjs [--db <file>] [--id <id>[,<id>…]]… [--write]");
  process.exit(2);
}

const found = (db) =>
  db
    .prepare(
      `SELECT p.id, p.address, p.geoid, p.formatted_address,
              (SELECT count(*) FROM bmoretgif_happenings h WHERE h.place_id = p.id) AS happenings
         FROM bmoretgif_places p
        WHERE p.source = 'places' AND p.state = 'placed' AND p.address GLOB 'places:*'
          AND p.address NOT GLOB '*[0-9]*'
        ORDER BY p.id`,
    )
    .all()
    .filter((row) => (row.geoid ? !String(row.geoid).startsWith("24") : (stateOf(row.formatted_address) ?? "MD") !== "MD"));

// With --id, only the rows named, and every one named must be among those found.
const away = (db) => {
  const rows = found(db);
  if (!only.length) return rows;
  const ids = new Set(rows.map((row) => String(row.id)));
  const missing = only.filter((id) => !ids.has(id));
  if (missing.length) throw new Error(`refusing: row(s) ${missing.join(", ")} not among the rows found`);
  return rows.filter((row) => only.includes(String(row.id)));
};

const show = (rows) => {
  for (const row of rows) console.log(`${row.id}\t${row.address}\t${row.geoid ?? "-"}\t${row.formatted_address ?? "-"}`);
  console.log(`${rows.length} row(s)`);
};

if (!write) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    show(away(db));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    db.close();
  }
  process.exit();
}

const db = new DatabaseSync(path);
db.exec("BEGIN IMMEDIATE");
try {
  // Measured again inside the write lock, so what is deleted is what was listed.
  const rows = away(db);
  show(rows);
  const held = rows.filter((row) => row.happenings > 0);
  if (held.length) throw new Error(`refusing: happenings point to row(s) ${held.map((row) => row.id).join(", ")}`);
  const ids = rows.map((row) => row.id);
  const { changes } = ids.length
    ? db.prepare(`DELETE FROM bmoretgif_places WHERE id IN (${ids.map(() => "?").join(", ")})`).run(...ids)
    : { changes: 0 };
  if (Number(changes) !== ids.length) throw new Error(`deleted ${changes}, expected ${ids.length}; rolled back`);
  db.exec("COMMIT");
  console.log(`deleted ${changes} row(s)`);
} catch (error) {
  db.exec("ROLLBACK");
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  db.close();
}
