/**
 * What Chrome is told not to do with a credential, plan section 8.
 *
 * A recipe types a password into a page, and Chrome does what Chrome does: it
 * offers to save it. On 6 September 2026 the owner, watching the pgcmls
 * window during a live run, was shown "Save password?" and then "Password saved
 * to this device" with a "Sign in to Chrome" button next to it.
 *
 * Two things are wrong with that. The daemon's `.env` is the only place a
 * credential is supposed to live, and a second copy in Chrome's password store
 * is a copy nobody decided to make. And "Sign in to Chrome" is one click from
 * turning a profile into a signed-in Google profile — which for a subs profile
 * is the class boundary, and for the anon profile is the whole point of it
 * being anonymous.
 *
 * So the browser is told, before it starts and every time it starts, not to
 * offer. These are written into Preferences rather than passed as flags because
 * Chrome no longer honours the flags that used to do this, and because a
 * preference survives into the profile the owner sees.
 *
 * They are merged, not replaced: everything else in that file is Chrome's, and
 * the daemon has no business rewriting a profile's history or its window
 * geometry.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The prefs, as a path through the JSON to a value. */
const SEED: ReadonlyArray<readonly [string, unknown]> = [
  // The password manager, and the "Save password?" prompt that comes with it.
  ["credentials_enable_service", false],
  ["credentials_enable_autosignin", false],
  ["profile.password_manager_enabled", false],
  ["profile.password_manager_leak_detection", false],
  // Signing in to Chrome, and the sync that follows it.
  ["signin.allowed", false],
  ["signin.allowed_on_next_startup", false],
  ["sync.managed", true],
  ["sync.requested", false],
  // The other things Chrome offers to remember for you.
  ["autofill.profile_enabled", false],
  ["autofill.credit_card_enabled", false],
  ["payments.can_make_payment_enabled", false],
];

function setPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let node = root;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (typeof next !== "object" || next === null || Array.isArray(next)) node[part] = {};
    node = node[part] as Record<string, unknown>;
  }
  node[parts[parts.length - 1]!] = value;
}

export function seededPreferences(existing: string | null): string {
  let root: Record<string, unknown> = {};
  if (existing) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        root = parsed as Record<string, unknown>;
      }
    } catch {
      // A Preferences file Chrome cannot read is one Chrome will replace. Better
      // to start from the seed than to refuse to launch over it.
    }
  }
  for (const [path, value] of SEED) setPath(root, path, value);
  return JSON.stringify(root);
}

/**
 * Write the seed into a profile's Preferences. Called with Chrome stopped —
 * Chrome rewrites this file from memory when it exits, so anything written
 * while it is running is lost.
 */
export function seedProfilePreferences(userDataDir: string): void {
  const file = join(userDataDir, "Default", "Preferences");
  mkdirSync(dirname(file), { recursive: true });

  let existing: string | null = null;
  try {
    existing = readFileSync(file, "utf8");
  } catch {
    existing = null;
  }

  // Atomically, because a half-written Preferences file is one Chrome discards
  // along with everything else in it.
  const temporary = `${file}.onebrowser`;
  writeFileSync(temporary, seededPreferences(existing), { mode: 0o600 });
  renameSync(temporary, file);
}
