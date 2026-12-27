/**
 * Card AB1b: the read-only probe of one lending item, through the `iarchive` profile once the owner has signed it in by the owner's own hand.
 *
 *   node scripts/ia-probe.mjs <identifier> <outdir> [--search "<phrase>"] [--turn] [--loan]
 *
 * **Without `--loan` it does not borrow.** It never clicks a loan, renew, return, waiting-list, download or sign-in control: the only click it can make
 * is on the reader's own search control, and only after `safeToClick` (src/iarchive/probe.ts) has read the control's label. It never types a password
 * or a code, and never drives a sign-in; if the profile is not signed in it records that and stops.
 *
 * **`--loan` (Card AB1b2, never the default; needs `--search`, and implies `--turn`)** takes one 1-hour loan of the item, measures what only a loan can
 * show (borrowed pages' text-layer word counts, one flip, one search inside, the loan timer's structure, the return control's label), and **returns it
 * at once**, in a `finally`, by the return control, then confirms it. What may be clicked is decided in src/iarchive/loan.ts (tested on fixtures): the
 * 1-hour choice, or a bare "Borrow" that opens the group; never a 14-day, download, LCP, PDF, EPUB or waiting-list control. If no 1-hour control is
 * found it records the labels it saw and ends without borrowing. If a loan was already open it borrows nothing and returns nothing. If the return
 * cannot be confirmed it says so loudly on stderr and in the record, with the item. The return is confirmed only after a reload (a page shows "Borrow"
 * before one whether or not a loan is open: the live run of 23 December), and a loan whose timer cannot be read, or reads over an hour, is returned at
 * once with no measuring.
 *
 * **`--return-only` (Card AB1b3)** borrows nothing and clicks no borrow control: it returns an open loan of the item, for one our own run left open, by
 * the same return control and the same confirmation. It excludes `--loan`, `--search` and `--turn`.
 *
 * Without a loan, `--search` and `--turn` also record what is under each click (the element at the point, whether it is inside the control, the control's
 * rectangle, and whether the search panel was already open: a click that only shuts an open panel looks like one that did nothing), and `--turn` opens
 * the reader's next leaf by its own address (one more page load) as an alternative to flipping.
 *
 * What it asks the page (the facts, in src/iarchive/probe.ts, tested on a fixture): whether the reader shows the owner signed in; the loan buttons' labels
 * (names only); whether a page's text layer is filled; the reader's search box; and with --search, whether `/fulltext/inside.php` answers without a
 * loan (the reader's own search box is typed into, as a recipe's `drive` types into a site's form; the page makes the call, this script reads the
 * response); with --turn, whether one page turn is a navigation. It keeps structure and labels, at most 200 characters of page text in all, no
 * account name, no address, no cookie.
 *
 * **What it spends.** The Archive's home budget, through the daemon: the one page navigation is counted by the daemon's navigation watch on the
 * `iarchive` profile (the profile's pacer, its domain pacer and the `home-archive` base), as a capture's is. The reader's own image loads and the
 * search call are not navigations and are not counted by the watch; they are few (a page's images, one search, one turn), spaced at least 10 s
 * apart, and listed in the output by host and kind. The `home-archive` stop is read before every step and ends the probe; a 429 on any request the
 * page makes ends it too, and the output says that the daemon's budget is not stopped by it (the watch sees page loads only).
 *
 * Raw output goes to a folder outside the repository (ia-probe.json, page-sample.html, book-actions.json, search.json); fixtures are made from it by
 * a later reading. Same rules as scripts/capture-page.mjs: the tab is created in the background, a site with an open challenge is not navigated to,
 * and the focus and challenge rows the daemon wrote during the run are counted into the output.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { parseConfig } from "../src/config/load.ts";
import { CONFIG_FILE, DAEMON_PORT, DATABASE_FILE, TOKEN_FILE } from "../src/paths.ts";
import { Store } from "../src/store/index.ts";
import { registrableOf } from "../src/policy/resolve.ts";
import { isArchiveHost } from "../src/home-archive/index.ts";
import { classify } from "../src/challenge/classify.ts";
import { clickTargetScript, fieldStateScript, FACTS_SCRIPT, heldLeaves, leafTarget, leafUrl, MARK_INPUTS_SCRIPT, NEW_INPUT_SCRIPT, NEXT_POINT_SCRIPT, READER_STATE_SCRIPT, SEARCH_PANEL_STATE_SCRIPT, SEARCH_POINT_SCRIPT, reachVerdict, safeToClick, safeToTurn, scrubText, stopSeconds, summariseSearch } from "../src/iarchive/probe.ts";
import { LOAN_CONTROLS_SCRIPT, LOAN_TIMER_SCRIPT, loanVerdict, pageCounts, returnOnly, safeToReturn, scrubRecord, withLoan } from "../src/iarchive/loan.ts";
import { PAGE_TEXT_SCRIPT } from "../src/iarchive/reader.ts";

const PROFILE = "iarchive";
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const NAVIGATION_TIMEOUT_MS = 30_000;
/** The reader fetches its first page images after DOMContentLoaded. */
const SETTLE_MS = 8_000;
/** At least this long between one step of the probe and the next (the Archive's page gap is 5 s). */
const STEP_GAP_MS = 10_000;
const SEARCH_WAIT_MS = 15_000;
const DAEMON_WRITE_MS = 3_000;

const positional = [];
let phrase = null;
let turn = false;
let loan = false;
let returnOnlyMode = false;
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === "--search") phrase = process.argv[++i] ?? "";
  else if (arg === "--turn") turn = true;
  else if (arg === "--loan") loan = true;
  else if (arg === "--return-only") returnOnlyMode = true;
  else positional.push(arg);
}
const [item, out] = positional;
if (!item || !out || !IDENTIFIER.test(item) || (phrase !== null && (phrase.trim() === "" || phrase.length > 60)) || (loan && phrase === null) || (returnOnlyMode && (loan || phrase !== null || turn))) {
  console.error('usage: node scripts/ia-probe.mjs <archive.org identifier> <outdir> [--search "<phrase of at most 60 characters>"] [--turn] [--loan (needs --search; implies --turn)]\n   or: node scripts/ia-probe.mjs <identifier> <outdir> --return-only   (borrows nothing; returns an open loan of the item, by the return control, confirmed after a reload)');
  process.exit(64);
}
if (loan) turn = true;

const REPO = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const outDir = realpathSync(resolve(out));
if (outDir === REPO || outDir.startsWith(REPO + sep)) {
  console.error(`refused: ${out} is inside the repository; raw output stays outside it`);
  process.exit(65);
}

const config = parseConfig(readFileSync(CONFIG_FILE, "utf8"));
const profile = config.profiles.find((p) => p.id === PROFILE);
if (!profile || profile.class !== "subs") {
  console.error(`refused: no subs profile called ${PROFILE}`);
  process.exit(66);
}

const token = readFileSync(TOKEN_FILE, "utf8").trim();
const daemon = (path, init = {}) => fetch(`http://127.0.0.1:${DAEMON_PORT}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });

const store = new Store(DATABASE_FILE);
const target = `https://archive.org/details/${item}`;
const refuse = (reason, code) => {
  console.log(JSON.stringify({ requested: target, refused: reason }));
  store.close();
  process.exit(code);
};

// Before anything is sent: no open wall on archive.org for this profile, the one Archive budget is held here and not stopped.
const wall = store.openChallenges(PROFILE).find((c) => {
  const site = registrableOf(c.url ?? "");
  return !site || site === "archive.org";
});
if (wall) refuse(`the daemon has an open ${wall.kind} on archive.org since ${wall.detected_at}`, 2);
const stopNow = () => {
  const stop = store.homeArchivePause();
  return stop && stop.until > Date.now() ? stop : null;
};
{
  const stop = stopNow();
  if (stop) refuse(`home-archive is stopped until ${new Date(stop.until).toISOString()}: ${stop.reason}`, 4);
  const holds = await daemon("/api/holds")
    .then((r) => r.json())
    .catch(() => null);
  const archive = holds?.identities?.["home-archive"];
  if (holds?.enabled && !(archive && archive.usable === true)) refuse("this node does not hold home-archive (the one Archive budget)", 4);
}

// Wake the profile through the daemon, as capture-page does; a profile the owner stopped stays stopped.
const woken = await daemon(`/api/profiles/${encodeURIComponent(PROFILE)}/wake`, { method: "POST" }).catch((error) => ({ ok: false, status: 0, json: async () => ({ detail: error.message }) }));
if (!woken.ok) {
  const why = await woken.json().catch(() => ({}));
  refuse(`${PROFILE} is not up: ${why.detail ?? why.error ?? woken.status}`, 3);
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

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const started = new Date();
const cdp = await connect(profile.cdp_port);
const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background: true });
const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
const evaluate = async (expression) => (await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId)).result?.value;
/** One left click at a point the page script found: only ever on a control or field the label checks have passed. */
const click = async (point) => {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 }, sessionId);
};

/** Card AB1b4: a click is made only where the control is. What is at the point is read first, and a point that is outside the viewport or on another element is not clicked. */
const reachCheck = async (point, expected) => {
  const at = await evaluate(clickTargetScript(point.x, point.y));
  return { at, verdict: reachVerdict(at, point, expected) };
};
/** The clicks refused for not being reachable, whichever step asked: nothing was sent for them. */
const unreachable = [];

const record = { requested: target, profile: PROFILE, steps: [] };
const requests = { byKind: {}, nonArchive: 0, statuses: {} };
let ended = null;
let insideCall = null;
/** Set by a 429 on any archive.org request the page makes: how long the budget should stay stopped (the Retry-After, an hour at least). */
let retryAfterSec = null;
let navigations = { frameNavigated: 0, withinDocument: 0 };
/** While set, the archive.org responses the page gets (type, status, path without its query) are kept here: for a search that made no inside call. */
let capture = null;
/** The loan record while a loan may be open: what an interrupt says. */
let loanState = null;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    console.error(loanState?.mayHaveLoan ? `INTERRUPTED (${signal}): a loan of ${item} may be open and was not returned; return it by hand in the live view` : `INTERRUPTED (${signal}): no loan had been taken`);
    process.exit(130);
  });
}

const watch = cdp.on((message) => {
  if (message.sessionId !== sessionId) return;
  const p = message.params;
  if (message.method === "Network.responseReceived") {
    const url = p.response?.url ?? "";
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {}
    if (!isArchiveHost(host)) {
      requests.nonArchive += 1;
      return;
    }
    const kind = String(p.type ?? "Other");
    if (capture && capture.length < 40) {
      let path = "";
      try {
        path = new URL(url).pathname.slice(0, 80);
      } catch {}
      capture.push({ type: kind, status: p.response.status, path });
    }
    requests.byKind[kind] = (requests.byKind[kind] ?? 0) + 1;
    requests.statuses[p.response.status] = (requests.statuses[p.response.status] ?? 0) + 1;
    if (p.response.status === 429) {
      ended ??= "a 429 on a request the page made";
      const header = Object.entries(p.response.headers ?? {}).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
      retryAfterSec ??= stopSeconds(header, Date.now());
    }
    if (/\/fulltext\/inside\.php/.test(url)) insideCall = { requestId: p.requestId, status: p.response.status };
  } else if (message.method === "Page.frameNavigated" && !p.frame?.parentId) {
    navigations.frameNavigated += 1;
  } else if (message.method === "Page.navigatedWithinDocument") {
    navigations.withinDocument += 1;
  }
});

/** The next step, if the budget and the page allow it: the stop is read, and a page-made 429 ends the probe. */
const mayGo = (name) => {
  const stop = stopNow();
  if (stop) ended ??= `home-archive stopped until ${new Date(stop.until).toISOString()}: ${stop.reason}`;
  if (ended) {
    record.steps.push({ step: name, skipped: ended });
    return false;
  }
  return true;
};

try {
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Network.enable", {}, sessionId);

  // Step 1: the item page, once.
  let response = null;
  const stopDoc = cdp.on((message) => {
    if (message.sessionId === sessionId && message.method === "Network.responseReceived" && message.params.type === "Document" && !response) response = message.params.response;
  });
  const loaded = new Promise((ok) => {
    const off = cdp.on((message) => {
      if (message.sessionId === sessionId && message.method === "Page.domContentEventFired") {
        off();
        ok(true);
      }
    });
  });
  if (mayGo("open")) {
    await cdp.send("Page.navigate", { url: target }, sessionId);
    const arrived = await Promise.race([loaded, sleep(NAVIGATION_TIMEOUT_MS).then(() => false)]);
    stopDoc();
    if (!arrived) {
      ended ??= `no DOMContentLoaded in ${NAVIGATION_TIMEOUT_MS} ms`;
      record.steps.push({ step: "open", timedOut: true, status: response?.status ?? null });
    } else {
      await sleep(SETTLE_MS);
      const facts = await evaluate(FACTS_SCRIPT);
      const html = await evaluate(`document.documentElement.outerHTML`);
      const headers = Object.fromEntries(Object.entries(response?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
      const classification = classify({ requested_url: target, final_url: facts.url, title: facts.title, html, status: response?.status ?? null, headers }, { class: profile.class, login_urls: profile.login_urls ?? [] });
      record.steps.push({ step: "open", status: response?.status ?? null, finalUrl: facts.url, classification });
      record.facts = { ...facts, sample: undefined };
      if (classification) ended ??= `the page was classified ${classification.kind}`;
      else if (!/\/details\//.test(facts.url)) ended ??= `the page redirected away from the item (${facts.url})`;
      else if (facts.signIn.loginLinkPresent && !facts.signIn.logOutLinkPresent && !facts.signIn.myLoansLinkPresent) record.signedIn = false;
      else record.signedIn = facts.signIn.logOutLinkPresent || facts.signIn.myLoansLinkPresent ? true : null;
      writeFileSync(resolve(outDir, "page-sample.html"), facts.sample ?? "");
      writeFileSync(resolve(outDir, "book-actions.json"), JSON.stringify(facts.actions, null, 2));
    }
  }

  const searchStep = async () => {
  // Step 2: the reader's own search box, once, only with --search.
  if (phrase !== null) {
    await sleep(STEP_GAP_MS);
    if (mayGo("search")) {
      const step = { step: "search", phrase };
      let point = await evaluate(SEARCH_POINT_SCRIPT);
      step.found = point ? { kind: point.kind, label: point.label } : null;
      if (point?.kind === "control") {
        // Only the reader's own search control, and only if its label says so. The inputs on the page are marked first, so that the field the click
        // brings up is told from the site's own (the top bar's Search and the Wayback box), which are never typed into.
        if (safeToClick(point.label)) {
          await evaluate(MARK_INPUTS_SCRIPT);
          step.panelBefore = await evaluate(SEARCH_PANEL_STATE_SCRIPT);
          const reach = await reachCheck(point, { label: point.label });
          step.clickTarget = reach.at;
          if (point.scrolled) step.scrolledIntoView = true;
          if (!reach.verdict.ok) {
            step.notReachable = reach.verdict.why;
            unreachable.push({ step: "search", label: point.label, why: reach.verdict.why });
          } else {
            await click(point);
            step.clickedControl = point.label;
          }
          await sleep(reach.verdict.ok ? 4_000 : 0);
          step.panelAfter = await evaluate(SEARCH_PANEL_STATE_SCRIPT);
          const fresh = reach.verdict.ok ? await evaluate(NEW_INPUT_SCRIPT) : null;
          if (fresh?.found) {
            step.field = fresh.structure;
            point = { kind: "input", ...fresh };
          } else {
            // Nothing new appeared: record every visible input's structure (no values), so that the next run is fixed from facts.
            if (fresh) step.noNewField = fresh?.inputs ?? [];
            point = null;
          }
        } else {
          step.refusedControl = point.label;
          point = null;
        }
      }
      const fieldReach = point?.kind === "input" ? await reachCheck(point, { field: true }) : null;
      if (fieldReach && !fieldReach.verdict.ok) {
        step.fieldNotReachable = fieldReach.verdict.why;
        step.fieldTarget = fieldReach.at;
        unreachable.push({ step: "search", label: "the search field", why: fieldReach.verdict.why });
      } else if (point?.kind === "input") {
        // The path of run 4 and the live runs since: click the field, insert the phrase as text, press Enter (keyDown with text, then keyUp). What is added
        // here is only what was seen: where the keystrokes went, what the field held, and every archive.org response in the wait.
        await click(point);
        step.afterFieldClick = await evaluate(fieldStateScript(phrase));
        await cdp.send("Input.insertText", { text: phrase }, sessionId);
        step.afterTyping = await evaluate(fieldStateScript(phrase));
        capture = [];
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, sessionId);
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sessionId);
        step.submitted = "Enter, by keyDown with text then keyUp";
        const until = Date.now() + SEARCH_WAIT_MS;
        while (!insideCall && Date.now() < until) await sleep(250);
        step.waitedMs = SEARCH_WAIT_MS - Math.max(0, until - Date.now());
        step.requestsInWait = capture;
        step.afterWait = await evaluate(fieldStateScript(phrase));
        capture = null;
        if (insideCall) {
          const body = await cdp.send("Network.getResponseBody", { requestId: insideCall.requestId }, sessionId).catch((error) => ({ body: "", error: String(error).slice(0, 80) }));
          step.insideCall = summariseSearch(insideCall.status, body.body ?? "");
          writeFileSync(resolve(outDir, "search.json"), JSON.stringify(step.insideCall, null, 2));
        } else {
          step.insideCall = null;
        }
      }
      record.steps.push(step);
    }
  }
  };

  const turnStep = async () => {
  // Step 3: one page turn, only with --turn: a navigation or not.
  if (turn) {
    await sleep(STEP_GAP_MS);
    if (mayGo("turn")) {
      const before = { ...navigations };
      const step = {};
      const stateBefore = await evaluate(READER_STATE_SCRIPT);
      const pagesBefore = stateBefore?.containers ?? null;
      // The reader's own next-page control, label-checked; where there is none, focus the reader and press the arrow key (the keys need focus).
      const next = await evaluate(NEXT_POINT_SCRIPT);
      let how = null;
      if (next?.label && safeToTurn(next.label)) {
        const reach = await reachCheck(next, { label: next.label });
        step.clickTarget = reach.at;
        step.control = { label: next.label, matching: next.matching, scrolledIntoView: next.scrolled === true, rect: next.rect, viewport: next.viewport };
        if (reach.verdict.ok) {
          await click(next);
          how = { control: next.label };
        } else {
          // Not clicked: the point is outside the viewport or on another element. Nothing is pressed in its place, so the next run reads one cause.
          how = { control: next.label, notReachable: reach.verdict.why };
          unreachable.push({ step: "turn", label: next.label, why: reach.verdict.why });
        }
      } else {
        step.turnCandidates = next?.candidates ?? [];
        how = { key: "ArrowRight" };
        await evaluate(`(() => { const el = document.querySelector("#BookReader"); if (el) { if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1"); el.focus(); } return !!el; })()`);
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }, sessionId);
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }, sessionId);
      }
      // The tab is a background one (no animation frames run in a hidden tab, so a flip may never draw): read the reader's own place (the address's
      // /page/nX, BookReader's current index, the containers) up to eight times a second apart, and say what the tab was (visibility and focus).
      let stateAfter = stateBefore;
      for (let n = 0; n < 8; n += 1) {
        await sleep(1_000);
        stateAfter = await evaluate(READER_STATE_SCRIPT);
        if (stateAfter && (stateAfter.path !== stateBefore?.path || stateAfter.index !== stateBefore?.index || stateAfter.containers !== stateBefore?.containers)) break;
      }
      const pagesAfter = stateAfter?.containers ?? null;
      record.steps.push({
        step: "turn",
        how,
        ...(step.turnCandidates ? { turnCandidates: step.turnCandidates } : {}),
        ...(step.clickTarget ? { clickTarget: step.clickTarget } : {}),
        ...(step.control ? { control: step.control } : {}),
        pagesBefore,
        pagesAfter,
        changed: !!stateAfter && (stateAfter.path !== stateBefore?.path || stateAfter.index !== stateBefore?.index || stateAfter.containers !== stateBefore?.containers),
        tab: { visibility: stateBefore?.visibility ?? null, hasFocus: stateBefore?.hasFocus ?? null },
        place: { before: { path: stateBefore?.path ?? null, index: stateBefore?.index ?? null }, after: { path: stateAfter?.path ?? null, index: stateAfter?.index ?? null } },
        frameNavigated: navigations.frameNavigated - before.frameNavigated,
        navigatedWithinDocument: navigations.withinDocument - before.withinDocument,
      });
    }
  }
  };

  // One leaf by its own address (an alternative to the flip, which did nothing in three live runs): one more page load, only with --turn.
  const leafStep = async () => {
    if (!turn) return;
    await sleep(STEP_GAP_MS);
    if (!mayGo("leaf")) return;
    const before = await evaluate(READER_STATE_SCRIPT);
    // A leaf at least four away from the one the reader is on (a different spread), inside the leaves it holds if one is, else four on.
    const chosen = leafTarget(before?.index, heldLeaves(before?.containers));
    const url = chosen ? leafUrl(item, chosen.index - 1) : null;
    if (!url) {
      record.steps.push({ step: "leaf", skipped: "the reader did not say which leaf it is on" });
      return;
    }
    const navs = { ...navigations };
    const loaded = new Promise((ok) => {
      const off = cdp.on((message) => {
        if (message.sessionId === sessionId && message.method === "Page.domContentEventFired") {
          off();
          ok(true);
        }
      });
    });
    await cdp.send("Page.navigate", { url }, sessionId);
    const arrived = await Promise.race([loaded, sleep(NAVIGATION_TIMEOUT_MS).then(() => false)]);
    if (arrived) await sleep(SETTLE_MS);
    const after = await evaluate(READER_STATE_SCRIPT);
    record.steps.push({
      step: "leaf",
      requested: `n${chosen.index}`,
      fromIndex: before.index,
      withinHeldLeaves: chosen.within,
      arrived,
      place: { before: { path: before?.path ?? null, index: before?.index ?? null }, after: { path: after?.path ?? null, index: after?.index ?? null } },
      containers: { before: before?.containers ?? null, after: after?.containers ?? null },
      frameNavigated: navigations.frameNavigated - navs.frameNavigated,
      navigatedWithinDocument: navigations.withinDocument - navs.withinDocument,
    });
  };

  // The loan step (Card AB1b2), only with --loan: borrow, search and turn while borrowed, return in a `finally` (src/iarchive/loan.ts).
  const middle = async (rec) => {
    if (rec) rec.pagesBefore = pageCounts(await evaluate(PAGE_TEXT_SCRIPT));
    await searchStep();
    await turnStep();
    await leafStep();
    if (rec) rec.pagesAfter = pageCounts(await evaluate(PAGE_TEXT_SCRIPT));
  };
  const loanDriver = {
    item,
    controls: async () => (await evaluate(LOAN_CONTROLS_SCRIPT)) ?? [],
    click: async (point) => {
      // The loan step's clicks go through the same check (a borrow or return control is pressed only where it is): `false` says nothing was clicked.
      // Card AB1d: equal labels, and the label at the point is itself one the loan step may click (a return label by safeToReturn, a borrow label by loanVerdict).
      const reach = await reachCheck(point, { label: point.label, exact: true });
      const atPoint = String(reach.at?.controlLabel ?? "");
      const allowed = reach.verdict.ok && (safeToReturn(atPoint) || loanVerdict(atPoint).allow !== null);
      if (!allowed) {
        unreachable.push({ step: "loan", label: point.label, why: reach.verdict.ok ? "the label at the point is not one the loan step may click" : reach.verdict.why });
        return false;
      }
      await click(point);
      return true;
    },
    sleep,
    mayGo,
    timer: async () => await evaluate(LOAN_TIMER_SCRIPT),
    reload: async () => {
      await cdp.send("Page.reload", {}, sessionId);
    },
    warn: (text) => console.error(text),
  };
  if (returnOnlyMode) {
    if (ended || record.signedIn !== true) record.loan = { outcome: "not_attempted", why: ended ?? "the profile does not show him signed in" };
    else {
      loanState = { mayHaveLoan: true };
      record.loan = scrubRecord(await returnOnly(loanDriver));
    }
  } else if (!loan) {
    await middle(null);
  } else if (ended || record.signedIn !== true) {
    record.loan = { outcome: "not_attempted", why: ended ?? "the profile does not show him signed in" };
  } else {
    record.loan = scrubRecord(await withLoan(loanDriver, middle, (made) => (loanState = made)));
  }
} catch (error) {
  record.error = String(error).slice(0, 300);
} finally {
  watch();
  await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  cdp.close();
}

record.ended = ended;
if (unreachable.length > 0) record.notReachable = unreachable;
record.requests = requests;
if (retryAfterSec !== null) {
  record.retryAfterSec = retryAfterSec;
  record.warning = `the Archive answered 429 to a request the page made; nothing further was sent. The daemon's home-archive budget is NOT stopped by it (its watch sees page loads only, and stops it at the next one it sees): treat archive.org as stopped for ${retryAfterSec} s (until ${new Date(Date.now() + retryAfterSec * 1000).toISOString()}) and tell the manager`;
  console.error(record.warning);
}
await sleep(DAEMON_WRITE_MS);
const since = started.toISOString();
const rows = store.recentEvents(500).filter((e) => e.at >= since);
record.daemon = {
  focusTakenBack: rows.filter((e) => e.type === "focus.taken_back").length,
  challengesDetected: rows.filter((e) => e.type === "challenge.detected").map((e) => e.msg),
  notificationsSent: rows.filter((e) => e.type === "notify.sent").length,
};
record.ms = Date.now() - started.getTime();
store.close();
const text = scrubText(JSON.stringify(record, null, 2));
writeFileSync(resolve(outDir, "ia-probe.json"), text);
console.log(text);
