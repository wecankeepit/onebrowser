import { readFileSync } from "node:fs";
import { parseConfig } from "../src/config/load.ts";
import { CONFIG_FILE, TOKEN_FILE } from "../src/paths.ts";

const send = process.argv.includes("--send");
const config = parseConfig(readFileSync(CONFIG_FILE, "utf8"));
const token = readFileSync(TOKEN_FILE, "utf8").trim();
const daemon = `http://127.0.0.1:${config.daemon.port}`;
const settings = config.consumers.googlong;

if (!settings) {
  console.error(`There is no consumers.googlong block in ${CONFIG_FILE}.`);
  console.error("config/profiles.example.yaml has the shape to copy.");
  process.exit(2);
}

console.log(`project     ${settings.project_id}`);
console.log(`collection  ${settings.collection}`);
console.log(`enabled     ${settings.enabled}`);

if (!settings.enabled) {
  console.log("\nenabled is false, so the daemon holds no listener and nothing would answer.");
  console.log("That switch is the owner's; this script does not flip it.");
  process.exit(2);
}

if (!send) {
  console.log("\nNothing done. Pass --send to ask the daemon for one health round trip.");
  process.exit(0);
}

const response = await fetch(`${daemon}/api/consumers/googlong/smoke`, {
  method: "POST",
  // No content-type: this route takes no body, and Fastify rejects an empty
  // body that claims to be JSON. The tests inject without a content-type and so
  // never saw this; the first real call did.
  headers: { authorization: `Bearer ${token}` },
});
const body = await response.json().catch(() => ({}));

if (response.status !== 200) {
  console.error(`\nthe daemon refused: ${response.status} ${JSON.stringify(body)}`);
  process.exit(1);
}

console.log(`\n${body.route} answered in ${body.round_trip_ms}ms round trip (${body.work_ms}ms of work):`);
console.log(JSON.stringify(body.response, null, 2));
console.log(`\nRequest ${body.request_id} is left in the collection; the TTL policy removes it.`);
