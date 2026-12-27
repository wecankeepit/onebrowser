/**
 * Rewrite candidate-read events whose **selector** carries an identifier.
 *
 * The Washington Post's read, 15 September 2026, printed
 * `button[aria-label="example.com - account options"]` with the *text* withheld
 * as "(withheld, 29 chars)". The owner's account identifier went into the
 * event store anyway, in the selector, because only the `text` field ever went
 * through `safeText`. Two fields describing one element, one of them guarded.
 *
 * The gap is fixed in the commit that adds this script: a label that is not
 * entirely site furniture is now matched by its furniture tail
 * (`[aria-label$="account options"]`) or not proposed at all, and an account
 * path carrying a name or a number is skipped. This rewrites what was written
 * before that, so the audit trail keeps the reading and loses the identifier.
 *
 * It hardcodes no value — it would be absurd to fix a leak by committing the
 * leaked string. Every `[aria-label="..."]` and `a[href="..."]` in a stored
 * message is passed through the same test the daemon now uses, and rows are
 * touched only where that changes something. Safe to run twice: the second run
 * finds nothing.
 *
 *   node scripts/scrub-selectors.mjs           # say what would change
 *   node scripts/scrub-selectors.mjs --write   # change it
 */
import { DatabaseSync } from "node:sqlite";
import { furnitureSuffix, pathIsFurniture, safeText } from "../src/keepalive/calibrate.ts";
import { DATABASE_FILE } from "../src/paths.ts";

const write = process.argv.includes("--write");
const db = new DatabaseSync(DATABASE_FILE);
db.exec("PRAGMA busy_timeout = 5000");

/** `[aria-label="..."]`, with or without the `$` of a suffix match. */
const ARIA_LABEL = /\[aria-label(\$?)=["']([^"']*)["']\]/g;
/** `a[href="..."]`, which is how an account link is proposed. */
const HREF = /a\[href=["']([^"']*)["']\]/g;

/** Is this label safe to print whole? The daemon's own test, not a copy of it. */
function printable(label) {
  return safeText(label) === label.replace(/\s+/g, " ").trim();
}

function scrubText(text) {
  let out = text.replace(ARIA_LABEL, (whole, suffix, label) => {
    // A suffix match is already the redacted form; leave it alone.
    if (suffix === "$") return whole;
    if (printable(label)) return whole;
    const tail = furnitureSuffix(label);
    // No safe way to name it: say that, rather than inventing a selector that
    // would match every labelled control on the page.
    return tail ? `[aria-label$="${tail}"]` : "[aria-label withheld]";
  });

  out = out.replace(HREF, (whole, href) => {
    const path = href.startsWith("/") ? href : `/${href}`;
    return pathIsFurniture(path) ? whole : "a[href withheld]";
  });

  return out;
}

const rows = db
  .prepare("SELECT id, msg FROM events WHERE type = 'keepalive.candidates' ORDER BY id")
  .all();

let changed = 0;
for (const row of rows) {
  const scrubbed = scrubText(row.msg);
  if (scrubbed === row.msg) continue;
  changed += 1;
  // The before is not printed. Printing it would put the identifier on a
  // terminal and into whatever scrollback or transcript is watching, which is
  // the leak this exists to close arriving one step later.
  process.stdout.write(`event ${row.id}: selector redacted\n`);
  if (write) db.prepare("UPDATE events SET msg = ? WHERE id = ?").run(scrubbed, row.id);
}

process.stdout.write(
  changed === 0
    ? "nothing to scrub\n"
    : write
      ? `${changed} event(s) rewritten\n`
      : `${changed} event(s) would be rewritten; run again with --write\n`,
);
db.close();
