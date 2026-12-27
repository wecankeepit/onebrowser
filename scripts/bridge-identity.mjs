#!/usr/bin/env node
/**
 * The bloomwinnow bridge's identity, by hand (card t1, commit 1; plan 03558d3): signs in as the daemon will, writing
 * and resuming the daemon's own file (BRIDGE_AUTH_FILE), so the identity measured is the daemon's and no stray
 * anonymous account is made. Prints the uid's last four characters, whether it was new or resumed, whether the refresh
 * token rotated, and the ID token's lifetime; never a token, an address or the key.
 *
 *   node scripts/bridge-identity.mjs            sign in: resume the file, or sign up and write it
 *   node scripts/bridge-identity.mjs --refresh  sign in, then refresh once more
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseConfig } from "../src/config/load.ts";
import { BRIDGE_AUTH_FILE, CONFIG_FILE } from "../src/paths.ts";
import { BridgeAuth, readIdentity } from "../src/seats/bridge/auth.ts";

const bridge = parseConfig(readFileSync(CONFIG_FILE, "utf8")).seats?.bridge;
if (!bridge) {
  console.error("no seats.bridge in the config");
  process.exit(64);
}
const digest = (text) => (text ? createHash("sha256").update(text).digest("hex").slice(0, 8) : null);
const before = readIdentity(BRIDGE_AUTH_FILE);
const auth = new BridgeAuth({ apiKey: bridge.api_key, file: BRIDGE_AUTH_FILE });
const started = Date.now();
try {
  const identity = await auth.signIn();
  const signedIn = Date.now() - started;
  let rotated = before ? digest(before.refreshToken) !== digest(readIdentity(BRIDGE_AUTH_FILE)?.refreshToken) : null;
  if (process.argv.includes("--refresh")) {
    const held = digest(readIdentity(BRIDGE_AUTH_FILE)?.refreshToken);
    await auth.refreshNow();
    rotated = held !== digest(readIdentity(BRIDGE_AUTH_FILE)?.refreshToken);
  }
  await auth.idToken();
  console.log(JSON.stringify({ uid: `…${identity.uid.slice(-4)}`, was: before ? "resumed" : "new", sameUid: before ? before.uid === identity.uid : null, rotated, paired: identity.ownerUid !== null, ms: signedIn }));
} catch (error) {
  console.log(JSON.stringify({ failed: error.name, message: error.message }));
  process.exit(1);
}
