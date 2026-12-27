/**
 * Rewrite anything already written to the store that carries a secret.
 *
 * Run 6 of the pgcmls recipe, on 6 September 2026, recorded the New York Times
 * login it stopped on. The redaction at the time looked only at top-level query
 * parameter names, and the redemption code was inside an encoded `redirect_uri`
 * — so a live access code reached the challenge row, the event log, and the API
 * response. The gap is fixed in 034f01f; this rewrites what was already
 * written, so the audit trail keeps the page and loses the code.
 *
 * Run 7 then leaked worse: a Playwright timeout quotes the call that timed out,
 * and the call was fill("<a password>"). That reached the same
 * three places. So this also blanks the argument of any fill or insertText in a
 * stored message, which needs no knowledge of what the value was.
 *
 * It hardcodes no secret — it would be absurd to fix a leak by committing the
 * leaked value. Every URL in the store is passed through the same redaction the
 * daemon now uses, every filled value is blanked, and rows are touched only
 * where that changes something. Safe to run twice: the second run finds
 * nothing.
 *
 *   node scripts/scrub-urls.mjs           # say what would change
 *   node scripts/scrub-urls.mjs --write   # change it
 */
import { DatabaseSync } from "node:sqlite";
import { redactUrl } from "../src/recipes/index.ts";
import { blankTypedValues } from "../src/secrets/redact.ts";
import { DATABASE_FILE } from "../src/paths.ts";

const write = process.argv.includes("--write");
const db = new DatabaseSync(DATABASE_FILE);
db.exec("PRAGMA busy_timeout = 5000");

/** URLs as they appear in prose: stop before a closing bracket or quote. */
const URL_IN_TEXT = /https?:\/\/[^\s)<>"']+/g;

function scrubText(text) {
  // The same blanking the daemon now applies before a result is stored, so the
  // rows written before it existed end up in the same shape.
  return blankTypedValues(text.replace(URL_IN_TEXT, (found) => redactUrl(found) ?? found));
}

const challenges = [];
for (const row of db.prepare("SELECT id, url FROM challenges WHERE url != ''").all()) {
  const redacted = redactUrl(row.url);
  if (redacted && redacted !== row.url) challenges.push({ id: row.id, from: row.url, to: redacted });
}

const events = [];
const candidates = db
  .prepare("SELECT id, type, msg FROM events WHERE msg LIKE '%http%' OR msg LIKE '%fill(%' OR msg LIKE '%insertText(%'")
  .all();
for (const row of candidates) {
  const scrubbed = scrubText(row.msg);
  if (scrubbed !== row.msg) events.push({ id: row.id, type: row.type, to: scrubbed });
}

console.log(`${challenges.length} challenge row(s) and ${events.length} event row(s) carry a secret.`);
for (const row of challenges) console.log(`  challenge ${row.id}`);
for (const row of events) console.log(`  event ${row.id} (${row.type})`);

if (!write) {
  console.log("\nNothing written. Pass --write to apply.");
  db.close();
  process.exit(0);
}

if (challenges.length === 0 && events.length === 0) {
  console.log("Nothing to do.");
  db.close();
  process.exit(0);
}

const setChallenge = db.prepare("UPDATE challenges SET url = ? WHERE id = ?");
const setEvent = db.prepare("UPDATE events SET msg = ? WHERE id = ?");
db.exec("BEGIN");
try {
  for (const row of challenges) setChallenge.run(row.to, row.id);
  for (const row of events) setEvent.run(row.to, row.id);
  const event = {
    at: new Date().toISOString(),
    level: "warn",
    profile: null,
    type: "store.scrubbed",
    msg:
      `rewrote ${challenges.length} challenge row(s) and ${events.length} event row(s): ` +
      "a secret in a URL or in a quoted fill(); redaction gaps fixed in 034f01f and after run 7",
  };
  db.prepare("INSERT INTO events (at, level, profile, type, msg) VALUES (?, ?, ?, ?, ?)").run(
    event.at,
    event.level,
    event.profile,
    event.type,
    event.msg,
  );
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}
console.log("Written, and recorded as store.scrubbed.");
db.close();
