/**
 * The interception shell's reserved path prefix, M28.
 *
 * Under the shell the tablet's origin is the publisher's own name, so every
 * request the mirror makes for its own routes arrives looking like a request
 * for `https://www.nytimes.com/…`. **The prefix is how the front tells ours
 * from theirs, and it has to be something no publisher can serve.**
 *
 * `/.onebrowser-<random>/api/reading/<session>/…` — two unguessable segments,
 * either sufficient. **Belt and braces where the braces are free:** a prefix no
 * publisher knows, and a session id no publisher knows. The prefix is the half
 * that needs nothing of routes added later, and the id is the half that does
 * not depend on a file surviving.
 *
 * ## Why it is persisted rather than generated per process
 *
 * Sessions are in memory, so a restart loses them whatever the prefix does —
 * and that is not the reason. **The reason is that a stale tab's request after
 * a restart must still be recognised as *ours*** and answered with our own 404.
 * With a fresh prefix it would not be recognised, and the front would treat a
 * poll from an abandoned tablet tab as a page navigation — **driving a
 * signed-in Chrome to a meaningless publisher URL, every fifteen seconds.**
 *
 * So it is written once and read thereafter, `0600`, beside the token, and it
 * is never logged and never put in an error a tablet can see.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { READING_PREFIX_FILE } from "../paths.ts";

/** The shape a stored prefix must have, so a corrupt file is replaced rather than trusted. */
const VALID = /^\.onebrowser-[a-z0-9]{16,}$/;

/**
 * Read the prefix, creating one on first use.
 *
 * Lower-case hex rather than base64url: this lands in a **URL path** that a
 * browser will normalise, and a segment that survives normalisation unchanged
 * is one fewer thing that can differ between what we wrote and what arrives.
 */
export function readingPrefix(file: string = READING_PREFIX_FILE): string {
  try {
    const held = readFileSync(file, "utf8").trim();
    if (VALID.test(held)) return held;
    // Present and unusable is the same as absent, and quietly replacing it is
    // better than serving a prefix that cannot match anything.
  } catch {
    /* first use */
  }

  const made = `.onebrowser-${randomBytes(12).toString("hex")}`;
  mkdirSync(dirname(file), { recursive: true });
  // `0600` for the same reason the token is: anything that can read this can
  // reach the daemon's own routes through a publisher's name.
  writeFileSync(file, `${made}\n`, { mode: 0o600 });
  return made;
}
