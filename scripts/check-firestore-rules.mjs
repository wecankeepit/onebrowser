#!/usr/bin/env node
/**
 * M34: firestore.rules held to what the hosted mirror needs, on the Firestore
 * emulator. Not in the unit suite: it needs Java and the emulator's jar, which
 * the Firebase CLI keeps in ~/.cache/firebase/emulators. It runs the jar
 * itself, so it downloads nothing; with no jar it says so and stops.
 *
 *   node scripts/check-firestore-rules.mjs
 *
 * The emulator takes unsigned tokens, so each case signs in as whoever it
 * needs: an account on the list, one off it, one whose email is unverified,
 * an owner (M40's run requests), and nobody. Seeding is done as the owner, which the rules do not govern —
 * as the daemon's Admin SDK is not governed.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.FIRESTORE_RULES_PORT ?? 8789);
const PROJECT = "onebrowser-rules-check";
const BASE = `http://127.0.0.1:${PORT}`;
const DOCS = `${BASE}/v1/projects/${PROJECT}/databases/(default)/documents`;

function jar() {
  const dir = join(homedir(), ".cache", "firebase", "emulators");
  const found = existsSync(dir) ? readdirSync(dir).filter((f) => /^cloud-firestore-emulator-v[\d.]+\.jar$/.test(f)).sort() : [];
  return found.length ? join(dir, found[found.length - 1]) : null;
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(uid, email, verified = true) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    sub: uid,
    user_id: uid,
    email,
    email_verified: verified,
    iat: now,
    exp: now + 3600,
    auth_time: now,
    firebase: { sign_in_provider: "google.com", identities: { email: [email] } },
  })}.`;
}

const OWNER = "owner";
const READER = { uid: "reader-uid", auth: token("reader-uid", "Reader@Example.test") };
const OTHER = { uid: "other-uid", auth: token("other-uid", "listed-too@example.test") };
const STRANGER = { uid: "stranger-uid", auth: token("stranger-uid", "stranger@example.test") };
const UNVERIFIED = { uid: "unverified-uid", auth: token("unverified-uid", "reader@example.test", false) };
const NOBODY = { uid: "nobody", auth: null };
// M40 (plan 289b728): an owner, on allowlist/operators; the reader is not one.
const OPERATOR = { uid: "operator-uid", auth: token("operator-uid", "Operator@Example.test") };
const OPERATOR_UNVERIFIED = { uid: "operator-uid", auth: token("operator-uid", "operator@example.test", false) };

const value = (v) =>
  Array.isArray(v)
    ? { arrayValue: { values: v.map(value) } }
    : v === null
      ? { nullValue: null }
      : typeof v === "number"
        ? { integerValue: String(v) }
        : typeof v === "boolean"
          ? { booleanValue: v }
          : { stringValue: String(v) };
const fields = (data) => ({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)])) });

async function call(who, method, path, body) {
  const headers = { "content-type": "application/json" };
  if (who === OWNER) headers.authorization = "Bearer owner";
  else if (who.auth) headers.authorization = `Bearer ${who.auth}`;
  const response = await fetch(`${DOCS}/${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  await response.text();
  return response.status;
}
const get = (who, path) => call(who, "GET", path);
const set = (who, path, data) => call(who, "PATCH", path, fields(data));
const remove = (who, path) => call(who, "DELETE", path);

/**
 * A new document as the twin writes a run request: `at` set by the server's
 * clock (serverTimestamp), the rest as given; refused if it already exists.
 * `atNow: false` sends `at` as a string instead, which the rules refuse;
 * `mustBeNew: false` drops the precondition, so the rules judge an overwrite.
 */
async function create(who, path, data, { atNow = true, mustBeNew = true } = {}) {
  const headers = { "content-type": "application/json", ...(who.auth ? { authorization: `Bearer ${who.auth}` } : {}) };
  const write = {
    update: { name: `projects/${PROJECT}/databases/(default)/documents/${path}`, ...fields(data) },
    ...(mustBeNew ? { currentDocument: { exists: false } } : {}),
    ...(atNow ? { updateTransforms: [{ fieldPath: "at", setToServerValue: "REQUEST_TIME" }] } : {}),
  };
  const response = await fetch(`${BASE}/v1/projects/${PROJECT}/databases/(default)/documents:commit`, { method: "POST", headers, body: JSON.stringify({ writes: [write] }) });
  await response.text();
  return response.status;
}

async function waitForEmulator() {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(BASE);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`the emulator did not answer on ${PORT}`);
}

/** The jar wants Java 21: $JAVA, else Homebrew's openjdk@21, else whatever `java` is. */
function java() {
  if (process.env.JAVA) return process.env.JAVA;
  const brew = "/opt/homebrew/opt/openjdk@21/bin/java";
  return existsSync(brew) ? brew : "java";
}

const path = jar();
if (!path) {
  console.error("No Firestore emulator jar in ~/.cache/firebase/emulators; this check downloads nothing. See docs/operations.md for the manual check.");
  process.exit(2);
}
const emulator = spawn(java(), ["-jar", path, "--host", "127.0.0.1", "--port", String(PORT)], { stdio: ["ignore", "ignore", "pipe"] });
let said = "";
emulator.stderr.on("data", (chunk) => (said += chunk));
emulator.on("exit", (code) => code && console.error(`the emulator stopped (${code}): ${said.split("\n")[0]}`));
let failed = 0;
try {
  await waitForEmulator();
  const rules = readFileSync(join(root, "firestore.rules"), "utf8");
  const loaded = await fetch(`${BASE}/emulator/v1/projects/${PROJECT}:securityRules`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: rules }] } }),
  });
  if (!loaded.ok) throw new Error(`the rules did not load: ${loaded.status} ${await loaded.text()}`);

  // What the daemon publishes, and the list, written as the owner.
  for (const [p, data] of [
    ["allowlist/emails", { emails: ["reader@example.test", "listed-too@example.test"] }],
    ["allowlist/operators", { emails: ["operator@example.test"] }],
    ["bmoretgif/2026-10-23/preview/1", { n: 1, k: 1, contentType: "image/jpeg", base64: "AAAA" }],
    ["bmoretgif/2026-10-23/pictures/a", { contentType: "image/jpeg", base64: "AAAA" }],
    ["bmoretgifRequests/seeded", { friday: "2026-10-23", sources: null, fresh: false, pictures: "now", by: "operator-uid", status: "done" }],
    ["frontPage/meta", { today: "2026-10-06", order: ["alpha"] }],
    ["frontPage/calendar", { today: "2026-10-06" }],
    ["days/2026-10-06/sources/alpha", { day: "2026-10-06", source: "alpha", page: "{}", firstSeen: "{}" }],
    ["index/alpha__2026-10-06", { source: "alpha", day: "2026-10-06", urls: ["https://alpha.example.test/a"] }],
    ["readers/other-uid", { lastLoadAt: "2026-10-06T09:00:00.000Z" }],
  ]) {
    const status = await set(OWNER, p, data);
    if (status !== 200) throw new Error(`seeding ${p} answered ${status}`);
  }

  const visit = { lastLoadAt: "2026-10-06T10:00:00.000Z", lastVisitAt: "2026-10-06T10:00:00.000Z", previousVisitAt: null };
  const run = { friday: "2026-10-23", sources: null, fresh: false, pictures: "now", by: "operator-uid" };
  const cases = [
    ["a listed account reads the page's order and calendar", () => get(READER, "frontPage/meta"), 200],
    ["… its calendar", () => get(READER, "frontPage/calendar"), 200],
    ["… a day's sources, as a list", () => get(READER, "days/2026-10-06/sources"), 200],
    ["… one source's day", () => get(READER, "days/2026-10-06/sources/alpha"), 200],
    ["… the archive's index", () => get(READER, "index/alpha__2026-10-06"), 200],
    ["… its own row, written", () => set(READER, "readers/reader-uid", visit), 200],
    ["… its own row, with its order", () => set(READER, "readers/reader-uid", { ...visit, order: ["alpha"] }), 200],
    ["… its own row, read", () => get(READER, "readers/reader-uid"), 200],
    ["a listed account cannot write the page", () => set(READER, "frontPage/meta", { today: "2026-10-07" }), 403],
    ["… nor a day", () => set(READER, "days/2026-10-06/sources/alpha", { page: "{}" }), 403],
    ["… nor the index", () => set(READER, "index/alpha__2026-10-06", { urls: [] }), 403],
    ["… nor the list", () => set(READER, "allowlist/emails", { emails: ["stranger@example.test"] }), 403],
    ["… nor read the list", () => get(READER, "allowlist/emails"), 403],
    ["… nor read another reader's row", () => get(READER, "readers/other-uid"), 403],
    ["… nor write it", () => set(READER, "readers/other-uid", visit), 403],
    ["… nor put anything else in its own", () => set(READER, "readers/reader-uid", { ...visit, admin: "yes" }), 403],
    ["… nor delete its own", () => remove(READER, "readers/reader-uid"), 403],
    ["an account off the list reads nothing", () => get(STRANGER, "frontPage/meta"), 403],
    ["… no day", () => get(STRANGER, "days/2026-10-06/sources"), 403],
    ["… no index", () => get(STRANGER, "index/alpha__2026-10-06"), 403],
    ["… and keeps no row", () => set(STRANGER, "readers/stranger-uid", visit), 403],
    ["a listed email unverified reads nothing", () => get(UNVERIFIED, "frontPage/meta"), 403],
    ["nobody signed in reads nothing", () => get(NOBODY, "frontPage/meta"), 403],
    ["… no day", () => get(NOBODY, "days/2026-10-06/sources"), 403],
    ["the other listed account reads its own row", () => get(OTHER, "readers/other-uid"), 200],

    // M40 (plans 289b728, d4ec37c): run requests from the twin.
    ["an operator asks for a run", () => create(OPERATOR, "bmoretgifRequests/r1", run), 200],
    ["… for some sources, fresh, pictures later", () => create(OPERATOR, "bmoretgifRequests/r2", { ...run, sources: ["bmoreart", "citypaper"], fresh: true, pictures: "later" }), 200],
    ["… and reads the requests, their status", () => get(OPERATOR, "bmoretgifRequests/seeded"), 200],
    ["… as a list", () => get(OPERATOR, "bmoretgifRequests"), 200],
    ["an operator cannot change a request", () => set(OPERATOR, "bmoretgifRequests/seeded", { status: "queued" }), 403],
    ["… nor delete one", () => remove(OPERATOR, "bmoretgifRequests/seeded"), 403],
    ["… nor ask in another's name", () => create(OPERATOR, "bmoretgifRequests/r3", { ...run, by: "someone-else" }), 403],
    ["… nor with its own clock", () => create(OPERATOR, "bmoretgifRequests/r4", { ...run, at: "2026-10-25T10:00:00.000Z" }, { atNow: false }), 403],
    ["… nor with a field more", () => create(OPERATOR, "bmoretgifRequests/r5", { ...run, status: "done" }), 403],
    ["… nor a field less", () => create(OPERATOR, "bmoretgifRequests/r6", { friday: run.friday, sources: null, pictures: "now", by: run.by }), 403],
    ["… nor a Friday that is not a date", () => create(OPERATOR, "bmoretgifRequests/r7", { ...run, friday: "this friday" }), 403],
    ["… nor pictures other than now or later", () => create(OPERATOR, "bmoretgifRequests/r8", { ...run, pictures: "never" }), 403],
    ["… nor fresh that is not true or false", () => create(OPERATOR, "bmoretgifRequests/r9", { ...run, fresh: "yes" }), 403],
    ["… nor an empty list of sources", () => create(OPERATOR, "bmoretgifRequests/r10", { ...run, sources: [] }), 403],
    ["… nor over 40 sources", () => create(OPERATOR, "bmoretgifRequests/r11", { ...run, sources: Array.from({ length: 41 }, (_, i) => `s${i}`) }), 403],
    ["… nor write over an existing one", () => create(OPERATOR, "bmoretgifRequests/r1", run, { mustBeNew: false }), 403],
    ["an operator unverified cannot ask", () => create(OPERATOR_UNVERIFIED, "bmoretgifRequests/r12", run), 403],
    ["a reader, not an operator, cannot ask", () => create(READER, "bmoretgifRequests/r13", { ...run, by: "reader-uid" }), 403],
    ["… nor read the requests", () => get(READER, "bmoretgifRequests/seeded"), 403],
    ["nobody signed in cannot ask", () => create(NOBODY, "bmoretgifRequests/r14", run), 403],
    ["… nor read them", () => get(NOBODY, "bmoretgifRequests"), 403],
    ["an operator cannot read the operators list", () => get(OPERATOR, "allowlist/operators"), 403],

    // M40 phase 3 (plan 316f530): Publish's preview pages are the operators', not the readers'.
    ["an operator reads a preview page", () => get(OPERATOR, "bmoretgif/2026-10-23/preview/1"), 200],
    ["… and the preview's pages, as a list", () => get(OPERATOR, "bmoretgif/2026-10-23/preview"), 200],
    ["… but cannot write one", () => set(OPERATOR, "bmoretgif/2026-10-23/preview/1", { n: 2 }), 403],
    ["a reader cannot read a preview page", () => get(READER, "bmoretgif/2026-10-23/preview/1"), 403],
    ["… though the issue's pictures are theirs", () => get(READER, "bmoretgif/2026-10-23/pictures/a"), 200],
    ["nobody signed in reads no preview page", () => get(NOBODY, "bmoretgif/2026-10-23/preview/1"), 403],
  ];
  for (const [name, run, expected] of cases) {
    const status = await run();
    const ok = status === expected;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${status}${ok ? "" : `, expected ${expected}`}`);
  }
  console.log(failed ? `\n${failed} of ${cases.length} failed` : `\nall ${cases.length} as the rules intend`);
} catch (error) {
  failed++;
  console.error(error.message);
} finally {
  emulator.kill();
}
process.exit(failed ? 1 : 0);
