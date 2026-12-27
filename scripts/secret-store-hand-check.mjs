/**
 * A hand check of the Linux key store (card L2) on this machine: the daemon's own `SecretServiceStore` against the real Secret Service, under a
 * TEST service name (`onebrowser.l2check`, never `onebrowser.payg`) and one made-up random value. It puts the value, gets it back, compares the two by
 * fingerprint (the first 8 hex of a SHA-256) and never prints a value, deletes it, and confirms the item is gone. Nothing of the daemon is touched.
 *
 *   node scripts/secret-store-hand-check.mjs [--dry]
 *
 * `--dry` only looks for `secret-tool` on PATH and prints where. A real run needs a session whose Secret Service collection is unlocked (the
 * owner's desktop session); a locked collection ends as `locked` at the 15 s timeout rather than waiting on a prompt: that is the finding, report it.
 * Refuses macOS (its store is the Keychain, and this is not for the mini). Exit 0 only if every step passed. The steps print as JSON lines.
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { fingerprintOf, KeyStoreError } from "../src/payments/key-store.ts";
import { SecretServiceStore } from "../src/payments/secret-service.ts";

const say = (step, ok, detail = {}) => console.log(JSON.stringify({ step, ok, ...detail }));

if (process.platform === "darwin") {
  say("platform", false, { why: "this is the Linux key store's check; macOS uses the Keychain, and this does not touch it" });
  process.exit(2);
}

const found = (process.env.PATH ?? "")
  .split(delimiter)
  .filter(Boolean)
  .map((folder) => join(folder, "secret-tool"))
  .find((candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
say("secret_tool_on_path", found !== undefined, found ? { path: found } : { why: "not on PATH; install libsecret's secret-tool" });
if (process.argv.includes("--dry") || found === undefined) process.exit(found === undefined ? 1 : 0);

const SERVICE = "onebrowser.l2check";
const store = new SecretServiceStore({ service: SERVICE });
const account = `l2-check-${randomBytes(4).toString("hex")}`;
const value = `l2chk-${randomBytes(16).toString("hex")}`;
const expected = fingerprintOf(value);
let failed = false;
const check = (step, ok, detail) => {
  say(step, ok, detail);
  if (!ok) failed = true;
  return ok;
};
const named = (error) => (error instanceof KeyStoreError ? { code: error.code, message: error.message } : { message: "an unexpected failure" });

try {
  await store.put(account, value);
  check("put", true, { service: SERVICE, account, fingerprint: expected });
  const back = await store.get(account);
  check("get_matches", back !== null && fingerprintOf(back) === expected, { fingerprint: back === null ? null : fingerprintOf(back) });
  check("delete", (await store.delete(account)) === true);
  check("get_is_null_after_delete", (await store.get(account)) === null);
  check("delete_again_is_false", (await store.delete(account)) === false);
} catch (error) {
  check("error", false, named(error));
  // Whatever happened, do not leave the made-up item behind.
  await store.delete(account).catch(() => undefined);
}
say("done", !failed);
process.exit(failed ? 1 : 0);
