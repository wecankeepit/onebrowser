/**
 * Raise a challenge on purpose, so the owner can practise answering one.
 *
 * The point of this system is that when a site asks for a sign-in at an
 * inconvenient moment, the owner gets a notification on their phone, taps
 * through to the live view, finishes the login by hand, and presses Done. That
 * path had been tested against fixtures and driven by the daemon, and never
 * once walked by a person on a phone. The first time should not be at three in
 * the morning when something has actually gone wrong.
 *
 * This asks the DAEMON to raise it, through POST /api/challenges/rehearsal.
 * That matters, and the first attempt got it wrong: a script with its own
 * Registry comes up with the disabled notifier, so the notification was
 * suppressed and the phone never rang, while the daemon three feet away had a
 * working notifier the whole time. The daemon has the notifier, the handler and
 * the browser; a script should ask it, not impersonate it.
 *
 * It does not resolve the challenge. That is the owner's part, and whether
 * they can do it is the thing being rehearsed.
 *
 *   node scripts/raise-rehearsal-challenge.mjs          # say what it would do
 *   node scripts/raise-rehearsal-challenge.mjs --raise  # do it
 */
import { readFileSync } from "node:fs";
import { parseConfig } from "../src/config/load.ts";
import { CONFIG_FILE, TOKEN_FILE } from "../src/paths.ts";

const PROFILE = process.env["REHEARSAL_PROFILE"] ?? "pgcmls";
const PAGE = process.env["REHEARSAL_URL"] ?? "https://www.nytimes.com/account";

const raise = process.argv.includes("--raise");
const config = parseConfig(readFileSync(CONFIG_FILE, "utf8"));
const token = readFileSync(TOKEN_FILE, "utf8").trim();
const daemon = `http://127.0.0.1:${config.daemon.port}`;

console.log(`profile   ${PROFILE}`);
console.log(`page      ${PAGE}`);
console.log(`notify    ${config.daemon.notify.enabled ? config.daemon.notify.url : "DISABLED — the phone will not ring"}`);
console.log(`live view ${config.daemon.dashboard_url}live/${PROFILE}`);

if (!config.daemon.notify.enabled) {
  console.log("\nNotifications are off, so this would rehearse everything except the part that wakes the owner.");
}

if (!raise) {
  console.log("\nNothing done. Pass --raise to ask the daemon to raise it.");
  process.exit(0);
}

const response = await fetch(`${daemon}/api/challenges/rehearsal`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ profile: PROFILE, url: PAGE }),
});
const body = await response.json().catch(() => ({}));

if (response.status !== 200) {
  console.error(`\nthe daemon refused: ${response.status} ${JSON.stringify(body)}`);
  process.exit(1);
}

console.log(`\nraised ${body.challenge_id} at ${body.raised_at}`);
console.log(`on ${body.url}`);
console.log(`\nthe owner's phone should have a notification titled`);
console.log(`  onebrowser: rehearsal on ${PROFILE}`);
console.log(`\nWhether notify.sent was actually recorded is the thing to check next:`);
console.log(`  curl -s -H "Authorization: Bearer \\$(cat ~/.config/onebrowser/token)" \\`);
console.log(`    "${daemon}/api/events?type=notify.sent&limit=1"`);
