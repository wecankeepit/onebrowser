/**
 * One page, captured through a running profile for a parser to be written
 * against (§7: a parser is built on captured bytes, never an imagined shape).
 *
 *   node scripts/capture-page.mjs <url> <outfile> [profile]     # profile defaults to anon
 *
 * **Four rules, each learned on 29 September 2026 by breaking it.**
 *
 * 1. *The tab is created in the background.* The first capture script used
 *    Playwright's `newPage()`, which raises the profile's window. The daemon
 *    logged `focus.taken_back` on every capture, five in five minutes, while
 *    the owner was typing, so their keystrokes went to a people-search page.
 *    This script speaks CDP directly and creates the tab with
 *    `Target.createTarget({ background: true })`, and it counts the focus rows
 *    the daemon wrote during the capture, so the claim is measured every time.
 *
 * 2. *A site with an open challenge is not navigated to.* The walled-domain gate,
 *    as scripts/refresh-fixtures.mjs applies it. The first script lacked it and
 *    made three requests to a host the daemon had already recorded a wall on.
 *
 * 3. *A hang is a record, not a guess.* On a timeout, the page's address, title,
 *    ready state and opening text, and the open challenges at that moment, are
 *    written beside the output before the tab is closed. Two 30 s timeouts went
 *    unexplained because the first script closed the page blind.
 *
 * 4. *Raw captures never enter the repository.* A capture through the owner's
 *    connection carries the owner (the ad script writes its visitor into the
 *    page), and a people search carries private people. The output path must be
 *    outside this working tree; fixtures are made from it by a scrub, and
 *    test/people-fixtures.ts checks the result.
 *
 * What the daemon's navigation watch makes of the page, it still makes: this
 * does not hide from the daemon, and the challenge and notify rows it writes are
 * reported with the rest.
 *
 * **Driving a form, for a recipe whose search cannot be loaded by address:**
 *
 *   node scripts/capture-page.mjs <url> <outfile> [profile] --fill '<selector>=<value>' … --submit '<selector>'
 *
 * Each box is set and announced with an `input` event (what an Angular or React
 * form listens for), the button is clicked, and the page is read after it
 * settles. The values are the capture's public figure, typed under the same
 * rule as a recipe's `drive`: the mini typing into the site's own form.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { parseConfig } from "../src/config/load.ts";
import { CONFIG_FILE, DAEMON_PORT, DATABASE_FILE, TOKEN_FILE } from "../src/paths.ts";
import { Store } from "../src/store/index.ts";
import { registrableOf } from "../src/policy/resolve.ts";
import { isSearchProfile, SEARCH_PROFILE_PRIVATE } from "../src/policy/google-domains.ts";
import { classify } from "../src/challenge/classify.ts";

const NAVIGATION_TIMEOUT_MS = 30_000;
/** Time for a client-rendered page to put its content in after DOMContentLoaded. */
const SETTLE_MS = 4_000;
/** Time for the daemon to write what it made of the capture before it is read. */
const DAEMON_WRITE_MS = 3_000;

const positional = [];
const fills = [];
let submit = null;
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === "--fill") {
    const pair = process.argv[++i] ?? "";
    const eq = pair.indexOf("=");
    if (eq < 1) {
      console.error(`--fill wants <selector>=<value>, not ${JSON.stringify(pair)}`);
      process.exit(64);
    }
    fills.push({ selector: pair.slice(0, eq), value: pair.slice(eq + 1) });
  } else if (arg === "--submit") {
    submit = process.argv[++i] ?? null;
  } else {
    positional.push(arg);
  }
}
if (fills.length > 0 && !submit) {
  console.error("--fill needs a --submit to press");
  process.exit(64);
}
const [target, out, profileId = "anon"] = positional;
if (!target || !out) {
  console.error("usage: node scripts/capture-page.mjs <url> <outfile> [profile]");
  process.exit(64);
}

const REPO = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const outPath = resolve(out);
const outDir = realpathSync(dirname(outPath));
if (outDir === REPO || outDir.startsWith(REPO + sep)) {
  console.error(`refused: ${out} is inside the repository; raw captures carry the owner and stay outside it`);
  process.exit(65);
}

const profile = parseConfig(readFileSync(CONFIG_FILE, "utf8")).profiles.find((p) => p.id === profileId);
if (!profile) {
  console.error(`refused: no profile called ${profileId}`);
  process.exit(66);
}
// Card G2e (worker three's rv19, P1): never the Google search profile, before the store is opened or any connection
// is made; its signed-in pages carry the account's name and address.
if (isSearchProfile(profile)) {
  console.error(`refused: ${SEARCH_PROFILE_PRIVATE}`);
  process.exit(67);
}

const store = new Store(DATABASE_FILE);
function openWallFor(url) {
  const wanted = registrableOf(url);
  return store.openChallenges(profileId).find((c) => {
    const site = registrableOf(c.url ?? "");
    return !site || site === wanted;
  });
}

const wall = openWallFor(target);
if (wall) {
  console.log(JSON.stringify({ requested: target, refused: `the daemon has an open ${wall.kind} on ${registrableOf(target)} since ${wall.detected_at}` }));
  store.close();
  process.exit(2);
}

/** A minimal CDP client over the browser endpoint, with flattened sessions. */
async function connect(port) {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((ok, fail) => {
    socket.once("open", ok);
    socket.once("error", fail);
  });
  let next = 0;
  const pending = new Map();
  const listeners = new Set();
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw));
    if (message.id !== undefined && pending.has(message.id)) {
      const { ok, fail } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) fail(new Error(`${message.error.message}`));
      else ok(message.result);
    } else if (message.method) {
      for (const listener of listeners) listener(message);
    }
  });
  return {
    send(method, params = {}, sessionId) {
      const id = ++next;
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      return new Promise((ok, fail) => pending.set(id, { ok, fail }));
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      socket.close();
    },
  };
}

/**
 * The profile may be asleep (anon has an idle_after since plan 9ec7901), and this script drives its Chrome over the
 * debugging port, which a sleeping profile does not have. So the daemon is asked to wake it first, through the same
 * door every request uses: a profile the owner stopped stays stopped, and the capture is refused.
 */
const woken = await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/profiles/${encodeURIComponent(profileId)}/wake`, {
  method: "POST",
  headers: { authorization: `Bearer ${readFileSync(TOKEN_FILE, "utf8").trim()}` },
}).catch((error) => ({ ok: false, status: 0, json: async () => ({ detail: error.message }) }));
if (!woken.ok) {
  const why = await woken.json().catch(() => ({}));
  console.log(JSON.stringify({ requested: target, refused: `${profileId} is not up: ${why.detail ?? why.error ?? woken.status}` }));
  store.close();
  process.exit(3);
}

const started = new Date();
const cdp = await connect(profile.cdp_port);
const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background: true });
const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });

const evaluate = async (expression) =>
  (await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result?.value;

let record = { requested: target, profile: profileId };
try {
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Network.enable", {}, sessionId);

  let response = null;
  const stop = cdp.on((message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === "Network.responseReceived" && message.params.type === "Document" && !response) {
      response = message.params.response;
    }
  });
  const loaded = new Promise((ok) => {
    const off = cdp.on((message) => {
      if (message.sessionId === sessionId && message.method === "Page.domContentEventFired") {
        off();
        ok(true);
      }
    });
  });

  await cdp.send("Page.navigate", { url: target }, sessionId);
  const arrived = await Promise.race([loaded, new Promise((ok) => setTimeout(() => ok(false), NAVIGATION_TIMEOUT_MS))]);

  if (!arrived) {
    // Rule 3: say what was there before closing it.
    record = {
      ...record,
      timedOut: `no DOMContentLoaded in ${NAVIGATION_TIMEOUT_MS} ms`,
      status: response?.status ?? null,
      server: response?.headers?.server ?? response?.headers?.Server ?? null,
      page: await evaluate(`({ url: location.href, title: document.title, readyState: document.readyState,
        text: (document.body ? document.body.innerText || document.body.textContent || "" : "").replace(/\\s+/g, " ").slice(0, 400) })`).catch(() => null),
      openChallengesNow: store.openChallenges(profileId).map((c) => ({ kind: c.kind, site: registrableOf(c.url ?? ""), at: c.detected_at })),
    };
    writeFileSync(`${outPath}.timeout.json`, JSON.stringify(record, null, 2));
  } else {
    await new Promise((ok) => setTimeout(ok, SETTLE_MS));
    if (fills.length > 0) {
      // Fill, announce, submit, then give the app's router its time.
      const done = await evaluate(`(() => {
        const fills = ${JSON.stringify(fills)};
        for (const { selector, value } of fills) {
          const box = document.querySelector(selector);
          if (!box) return "no box for " + selector;
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
          setter.call(box, value);
          box.dispatchEvent(new Event("input", { bubbles: true }));
          box.dispatchEvent(new Event("change", { bubbles: true }));
          if (box.value !== value) return "the box " + selector + " did not take its value";
        }
        const button = document.querySelector(${JSON.stringify(submit)});
        if (!button) return "no submit " + ${JSON.stringify(submit)};
        button.click();
        return "submitted";
      })()`);
      record.drive = { boxes: fills.map((f) => f.selector), submit, outcome: done };
      await new Promise((ok) => setTimeout(ok, SETTLE_MS * 2));
    }
    stop();
    const page = await evaluate(`({ url: location.href, title: document.title, html: document.documentElement.outerHTML,
      forms: [...document.querySelectorAll('form')].map((f) => ({ action: f.getAttribute('action'),
        method: (f.getAttribute('method') || 'get').toLowerCase(), id: f.id || null,
        fields: [...f.querySelectorAll('input,select')].map((i) => i.getAttribute('name')).filter(Boolean) })) })`);
    const html = "<!DOCTYPE html>\n" + page.html;
    writeFileSync(outPath, html);
    const headers = Object.fromEntries(Object.entries(response?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    record = {
      ...record,
      ...(record.drive ? { drive: record.drive } : {}),
      finalUrl: page.url,
      status: response?.status ?? null,
      title: page.title,
      bytes: html.length,
      server: headers["server"] ?? null,
      classification: classify(
        { requested_url: target, final_url: page.url, title: page.title, html, status: response?.status ?? null, headers },
        { class: profile.class, login_urls: profile.login_urls ?? [] },
      ),
      forms: page.forms,
    };
  }
} catch (error) {
  record = { ...record, error: String(error).slice(0, 300) };
} finally {
  await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  cdp.close();
}

// Rule 1, measured: what the daemon wrote while this ran.
await new Promise((ok) => setTimeout(ok, DAEMON_WRITE_MS));
const since = started.toISOString();
const rows = store.recentEvents(500).filter((e) => e.at >= since);
record.daemon = {
  focusTakenBack: rows.filter((e) => e.type === "focus.taken_back").length,
  challengesDetected: rows.filter((e) => e.type === "challenge.detected").map((e) => e.msg),
  notificationsSent: rows.filter((e) => e.type === "notify.sent").length,
};
record.ms = Date.now() - started.getTime();
store.close();
console.log(JSON.stringify(record, null, 2));
