/**
 * Send one notification, to prove the path works end to end.
 *
 * It goes through the daemon's own notifier rather than a hand-rolled request,
 * so what is proved is the thing that will actually run when a site asks the
 * owner for a login at three in the morning — the config, the topic, the
 * click-through URL and the ntfy request, in that order.
 *
 * This sends to an external service. It refuses unless notifications are
 * enabled in the live config, so enabling them stays a deliberate act recorded
 * in a file rather than something a script decides.
 *
 *   node scripts/send-test-notification.mjs          # say what would be sent
 *   node scripts/send-test-notification.mjs --send   # send it
 */
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseConfig } from "../src/config/load.ts";
import { createNotifier } from "../src/notify/index.ts";
import { CONFIG_FILE, DATABASE_FILE } from "../src/paths.ts";

const send = process.argv.includes("--send");
const config = parseConfig(readFileSync(CONFIG_FILE, "utf8"));
const daemon = config.daemon;

if (!daemon.notify.enabled) {
  console.error("notifications are disabled in profiles.yaml; nothing to prove. Enable them first.");
  process.exit(2);
}

const now = new Date();
const notification = {
  title: "onebrowser test",
  body:
    `onebrowser on ${daemon.bind === "tailscale" ? "the mini's tailnet address" : daemon.bind}, ` +
    `${now.toISOString()}. If you are reading this, the daemon can reach you.`,
  url: daemon.dashboard_url,
};

console.log("notifier:", createNotifier(daemon).name);
console.log("topic:   ", daemon.notify.url);
console.log("title:   ", notification.title);
console.log("body:    ", notification.body);
console.log("click:   ", notification.url);

if (!send) {
  console.log("\nNothing sent. Pass --send to send it.");
  process.exit(0);
}

const notifier = createNotifier(daemon);
const startedAt = Date.now();
try {
  await notifier.send(notification);
} catch (error) {
  console.error(`\nFAILED after ${Date.now() - startedAt}ms: ${error.message}`);
  process.exit(1);
}
const tookMs = Date.now() - startedAt;
console.log(`\nSent in ${tookMs}ms.`);

// Recorded where every other notification is recorded, so the dashboard shows
// this one alongside the ones the daemon sends itself.
const db = new DatabaseSync(DATABASE_FILE);
const event = {
  at: new Date().toISOString(),
  level: "info",
  profile: null,
  type: "notify.sent",
  msg: `${notification.title}: a test sent by scripts/send-test-notification.mjs (${tookMs}ms)`,
};
db.prepare("INSERT INTO events (at, level, profile, type, msg) VALUES (?, ?, ?, ?, ?)").run(
  event.at,
  event.level,
  event.profile,
  event.type,
  event.msg,
);
db.close();
console.log("Recorded as notify.sent.");
