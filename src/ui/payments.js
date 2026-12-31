/*
 * The Payments page (payments card P1). It sends a key to the daemon once, from a password field that is emptied the
 * moment the request is made, and never shows, stores or re-reads one: the list carries a fingerprint, the first eight
 * hex characters of the key's SHA-256, which is enough to tell two keys apart and no help in finding one.
 * Every value reaches the DOM through textContent, never as markup.
 *
 * Card P2c, "Paste a record": what the owner pastes is redacted here (redact.js) and the paste box is emptied at once. The keys
 * live in `held`, in this page's memory, by placeholder; only the redacted text and each key's hint go to the daemon
 * ("Read it"), and a key goes out again only to the check call and, when the owner saves, to the Keychain. Nothing is put in
 * storage, a URL or a log.
 */
import { redact } from "./redact.js";
import { placeChatMessages, sendFailed, ago, fallbackLine, figures as figuresOf, keyCards, keyOutcomeWords, linkParts, money, monthWords, moved, notes as notesOf, planRows, companyOf, againWords, refreshTitle, refreshLines, refreshAllWords, schemeBody, schemeTag, tightestWords, READ_NO_RESULT, readingWords, readOutcome, REVOKE_SENTENCE, createRefresher, sealedDetail } from "./payments-view.js";

const TOKEN_KEY = "onebrowser.token";
const $ = (id) => document.getElementById(id);
const ui = { overview: $("overview"), figures: $("ov-figures"), strip: $("ov-connected"), subHead: $("sub-head"), keysHead: $("keys-head"), ovPlans: $("ov-plans"), refreshRow: $("ov-refresh-row"), refreshAll: $("ov-refresh-all"), refreshSaid: $("ov-refresh-said"), ovPlansEmpty: $("ov-plans-empty"), fallback: $("ov-fallback"), need: $("ov-need"), needBlock: $("k-need-block"), read: $("ov-read"), readBlock: $("k-read-block"), rest: $("ov-rest"), restBlock: $("k-rest-block"), ovPaygEmpty: $("ov-payg-empty"), ovNotes: $("ov-notes"), ovAt: $("ov-at"), pgList: $("pg-list"), pgEmpty: $("pg-empty"), pgHint: $("pg-hint"), subs: $("subs"), subsEmpty: $("subs-empty"), accounts: $("accounts"), empty: $("empty"), note: $("note"), dialog: $("token-dialog"), tokenForm: $("token-form"), tokenInput: $("token-input"), tokenCancel: $("token-cancel") };

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
}
function say(text, kind, href) {
  ui.note.textContent = text;
  if (href && /^https:\/\//.test(href)) ui.note.append(" ", el("a", { className: "go", href, target: "_blank", rel: "noopener noreferrer", textContent: "open" }));
  ui.note.dataset.kind = kind || "";
  ui.note.hidden = !text;
}
ui.tokenForm.addEventListener("submit", () => {
  const value = ui.tokenInput.value.trim();
  ui.tokenInput.value = "";
  if (!value) return;
  try { localStorage.setItem(TOKEN_KEY, value); } catch { /* not remembered */ }
  });
ui.tokenCancel.addEventListener("click", () => ui.dialog.close());

/** One request; the body is JSON, the answer is read for its sentence and never echoed back with the key. */
async function call(method, path, body) {
  const token = getToken();
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
  let answer = null;
  try { answer = await response.json(); } catch { /* no body */ }
  if (response.status === 401) { if (!ui.dialog.open) ui.dialog.showModal(); throw new Error("sign in with the API token first"); }
  if (!response.ok) throw Object.assign(new Error((answer && answer.message) || `the daemon answered ${response.status}`), { code: answer && answer.error, holder: answer && answer.holder, nextAt: answer && answer.nextAt });
  return answer;
}

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props || {});
  for (const child of children) node.append(child);
  return node;
}
function when(iso) {
  return iso ? new Date(iso).toLocaleString() : "never";
}
/** Card D3c: the address of a next step, as a link that opens in a new tab (https only; the page's own text is never markup). */
function goLink(href, words) {
  if (!/^https:\/\//.test(href || "")) return null;
  return el("a", { className: "go", href, target: "_blank", rel: "noopener noreferrer", textContent: words || "open" });
}
/** A text with any https address in it as a link. */
function withLinks(text) {
  return linkParts(text).map((part) => (part.href ? goLink(part.href, part.text) : part.text));
}
/** The grey line for a provider whose keys cannot be tested: no free read-only call exists. */
function notTested(providerId) {
  const found = catalog.find((p) => p.id === providerId);
  return `not tested: ${found ? found.name : String(providerId).replace(/^other:/, "")} has no free way to test a key`;
}
function checked(account) {
  // The server says which catalog entry the provider is (an `other:HeyGen` is `heygen`); older answers carry none.
  const found = catalog.find((p) => p.id === (account.catalogId || account.provider));
  if (account.verifiedAt === null && (!found || !found.checked)) return notTested(account.catalogId || account.provider);
  if (account.verifiedAt === null) return "not checked yet";
  if (account.verifiedCode === "unproven") return `unproven (this provider's check accepts a made-up key, so an ok from it would mean nothing) ${when(account.verifiedAt)}`;
  return `${account.verifiedOk ? "ok" : "failed" + (account.verifiedCode ? " (" + account.verifiedCode + ")" : "")} ${when(account.verifiedAt)}`;
}

let catalog = [];

/** `forPlan`: a subscription is the company's, so its list does not name the paid APIs. */
function providerOptions(select, otherLabel, forPlan = false) {
  select.replaceChildren();
  for (const p of catalog) select.append(el("option", { value: p.id, textContent: forPlan ? companyOf(p.name) : p.name }));
  select.append(el("option", { value: "other", textContent: "Another provider…" }));
  const sync = () => { otherLabel.hidden = select.value !== "other"; };
  select.addEventListener("change", sync);
  sync();
}

/** The provider value to send: a catalog id, or other:<name> from the name box. */
function providerValue(select, nameBox) {
  if (select.value !== "other") return select.value;
  const name = nameBox.value.trim();
  if (!name) throw new Error("name the provider");
  return `other:${name}`;
}

/* ---------- the overview (card D3): drawn from GET /api/payments/overview; every value goes in by textContent ---------- */

function figure(f) {
  const node = el("div", { className: "figure" }, el("dt", {}, f.label), el("dd", {}, f.value), el("dd", { className: "meta" }, f.sub || ""));
  if (f.tone) node.dataset.tone = f.tone;
  return node;
}

/** "Mon 8:00 AM" within a week, else with the date; the browser's own time zone. */
function resetText(iso) {
  if (!iso) return "";
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  const soon = t.getTime() - Date.now() < 6 * 86_400_000;
  return `resets ${t.toLocaleString(undefined, soon ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

/** "Mon 8:00 AM" within a week, else with the date; the browser's own time zone (card O1: when a program's sign-in went out). */
function localTime(iso) {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  const recent = Date.now() - t.getTime() < 6 * 86_400_000;
  return t.toLocaleString(undefined, recent ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function dot(tone) {
  return el("span", { className: tone ? `dot ${tone}` : "dot", "aria-hidden": "true" });
}

/** Card P1: a tile's name as a link to the provider's own page, in a new tab; plain text where the catalog names no page. */
function tileLink(href, text, title) {
  if (!/^https:\/\//.test(href || "")) return text;
  return el("a", { className: "tile-link", href, target: "_blank", rel: "noopener noreferrer", title: `Open ${title} (new tab)`, textContent: `${text} \u2197` });
}

/**
 * "Refresh" on a plan's row: its usage now, from each of its sources (plan-refresh.ts). A program, the provider's API or a Claude question answers within the request. A page
 * takes a minute or so: the page-states route (a GET that starts nothing) is looked at every 5 seconds until its last visit changes or three minutes pass. The state is
 * kept here, not in the row, because the rows are drawn again. Nothing here runs but at a press.
 */
const refreshing = new Map();
const READ_POLL_MS = 5000;
const READ_GIVE_UP_MS = 3 * 60_000;
let lastOverview = null;
const clock = (t) => new Date(t).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** A button's running clock, brought on by the second below. */
function runClock(button, startedAt) {
  button.classList.add("busy");
  button.disabled = true;
  button.dataset.readStarted = String(startedAt);
  button.textContent = readingWords(Date.now() - startedAt);
}

function refreshButton(r) {
  const button = el("button", { type: "button", className: "refresh", title: refreshTitle(r.refresh) }, "Refresh");
  button.setAttribute("aria-label", `Refresh ${r.name}`);
  const state = refreshing.get(r.id);
  if (state && state.busy) {
    runClock(button, state.startedAt);
    return button;
  }
  // Off only where nothing of it can be read yet; it comes back by itself.
  if (r.refresh.every((s) => s.nextAt)) {
    const next = r.refresh.map((s) => s.nextAt).sort()[0];
    button.disabled = true;
    button.dataset.againAt = next;
    button.textContent = againWords(next);
  }
  button.addEventListener("click", () => void pressRefresh(r));
  return button;
}

async function pageStateOf(pageId) {
  const answer = await call("GET", "/api/payments/pages");
  return answer.pages.find((p) => p.id === pageId) || null;
}

/** The overview fetched and drawn again; null (and what is drawn stays) where it could not be. */
async function overviewNow() {
  try {
    const ov = await call("GET", "/api/payments/overview");
    renderOverview(ov);
    return ov;
  } catch {
    return null;
  }
}

/** When a plan's figures from a source were read, to see whether a page brought newer ones. */
function readTimes(ov, planId) {
  const plan = ov ? ov.plans.find((p) => p.id === planId) : null;
  if (!plan) return "";
  const page = plan.allowance && plan.allowance.parts ? plan.allowance.parts.filter((p) => p.source === "page") : plan.allowance ? [plan.allowance] : [];
  return JSON.stringify([page.map((p) => p.at), plan.planCredit ? plan.planCredit.at : null]);
}

/** One source asked now. Never throws: a refusal or a failure is a result, in the route's words. */
async function readSource(r, source) {
  const name = source.name ? { name: source.name } : {};
  const before = readTimes(lastOverview, r.id);
  let answer;
  try {
    answer = await call("POST", `/api/payments/subscriptions/${encodeURIComponent(r.id)}/refresh`, { how: source.how });
  } catch (error) {
    if (error.nextAt) {
      await overviewNow();
      return { ...name, result: "wait", text: againWords(error.nextAt) };
    }
    return { ...name, result: "not", text: error.message };
  }
  if (answer.outcome !== "started") {
    await overviewNow();
    return answer.outcome === "current" ? { ...name, result: "current", text: `already current, read ${ago(answer.at)}` } : { ...name, result: "read", text: "" };
  }
  const started = Date.now();
  while (Date.now() - started < READ_GIVE_UP_MS) {
    await wait(READ_POLL_MS);
    let page = null;
    try { page = await pageStateOf(answer.page); } catch { continue; }
    if (!page || !page.lastAt || page.lastAt === answer.lastAt) continue;
    const ov = await overviewNow();
    void loadPages();
    const fix = ov ? ov.needsYou.find((n) => n.id.endsWith(`:${answer.page}`) && ["signed_out", "permission", "challenge"].includes(n.kind)) : null;
    const why = readOutcome({ code: page.code, at: clock(page.lastAt), newer: !ov || readTimes(ov, r.id) !== before, codeWords: PAGE_CODES, fix });
    return why ? { ...name, result: "not", ...why } : { ...name, result: "read", text: "" };
  }
  return { ...name, result: "not", text: READ_NO_RESULT };
}

/** Pages are read one after another, whichever buttons were pressed; a page read that opening this page began goes first. */
let pageLine = Promise.resolve();
function readInLine(r, source) {
  const turn = pageLine.then(async () => {
    const from = Date.now();
    while (refresher.running && Date.now() - from < READ_GIVE_UP_MS) await wait(Math.min(READ_POLL_MS, 1000));
    return readSource(r, source);
  });
  pageLine = turn.catch(() => undefined);
  return turn;
}

/** A press on a row: every source of it that can be read now. A second press while it runs is the first one. */
function pressRefresh(r) {
  const going = refreshing.get(r.id);
  if (going && going.busy) return going.done;
  const state = { busy: true, startedAt: Date.now(), results: [], done: null };
  refreshing.set(r.id, state);
  state.done = Promise.all(
    r.refresh.map((s) => {
      if (s.nextAt && Date.parse(s.nextAt) > Date.now()) return { ...(s.name ? { name: s.name } : {}), result: "wait", text: againWords(s.nextAt) };
      return s.how === "page" ? readInLine(r, s) : readSource(r, s);
    }),
  ).then((results) => {
    Object.assign(state, { busy: false, results });
    if (lastOverview) renderOverview(lastOverview);
    return results;
  });
  if (lastOverview) renderOverview(lastOverview);
  return state.done;
}

let refreshingAll = null;
let refreshAllSaid = "";

function renderRefreshAll(rows) {
  ui.refreshRow.hidden = !rows.some((r) => r.refresh.length);
  ui.refreshSaid.textContent = refreshingAll ? "" : refreshAllSaid;
  if (refreshingAll) return runClock(ui.refreshAll, refreshingAll);
  ui.refreshAll.classList.remove("busy");
  ui.refreshAll.disabled = false;
  delete ui.refreshAll.dataset.readStarted;
  ui.refreshAll.textContent = "Refresh all";
}

ui.refreshAll.addEventListener("click", async () => {
  if (refreshingAll || !lastOverview) return;
  refreshingAll = Date.now();
  // The rows' own presses: programs and APIs go together, pages stand in line, and what is within its hour is left.
  const presses = planRows(lastOverview, providerLabel).map(async (r) => ({ plan: r.name, results: r.refresh.length ? await pressRefresh(r) : [{ result: "not", text: "nothing here can read it" }] }));
  refreshAllSaid = refreshAllWords(await Promise.all(presses));
  refreshingAll = null;
  if (lastOverview) renderOverview(lastOverview);
});

/** Card PD1: what opening the page asks of the routes that already exist: a key's check, and a page's read (the button's own route, with its limits, holds and refusals). */
const refresher = createRefresher({
  check: (id) => call("POST", `/api/payments/accounts/${encodeURIComponent(id)}/check`),
  readPage: async (pageId) => {
    const before = (await pageStateOf(pageId))?.lastAt ?? null;
    await call("POST", `/api/payments/pages/${encodeURIComponent(pageId)}/read`);
    const started = Date.now();
    while (Date.now() - started < READ_GIVE_UP_MS) {
      await wait(READ_POLL_MS);
      const page = await pageStateOf(pageId);
      if (page && page.lastAt && page.lastAt !== before) return;
    }
  },
  onChange: () => {
    if (lastOverview) renderOverview(lastOverview);
  },
  onDone: () => void loadOverview(),
});
// Coming back to the page checks again what is old by now.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void loadOverview();
});

// The running clock on a button that is reading, and the end of a wait; it asks nothing of the daemon.
setInterval(() => {
  for (const node of document.querySelectorAll("[data-read-started]")) {
    const started = Number(node.dataset.readStarted);
    node.textContent = readingWords(Date.now() - started);
  }
  // Its hour is over: the button can be pressed again.
  for (const node of document.querySelectorAll("[data-again-at]")) {
    if (Date.parse(node.dataset.againAt) > Date.now()) continue;
    delete node.dataset.againAt;
    node.disabled = false;
    node.textContent = "Refresh";
  }
}, 1000);

/** One window: its name, its bar, how much is used, and when it starts again. */
function windowBar(w) {
  const bar = el("div", { className: "bar" }, el("i"));
  bar.firstChild.style.width = `${w.used}%`;
  const row = el("div", { className: "win" }, el("span", {}, w.name), bar, el("span", {}, w.words));
  row.dataset.tone = w.tone;
  if (w.resetsAt) row.append(el("span", { className: "reset" }, resetText(w.resetsAt)));
  if (w.sub) row.append(el("span", { className: "reset" }, w.sub));
  return row;
}

function planRow(r) {
  const node = el("div", { className: "plan" });
  if (r.move) node.dataset.move = r.move;
  const who = el("div", {}, el("div", { className: "who" }, dot(r.move === "you" ? "warn" : r.connected ? "ok" : ""), el("span", { className: "name" }, tileLink(r.pageUrl, r.name, `${r.provider}'s own page for ${r.name}`)), el("span", { className: "price" }, r.price)), el("div", { className: "price" }, r.provider));
  const alw = el("div", { className: "alw" });
  for (const w of r.windows) alw.append(windowBar(w));
  for (const part of r.parts) {
    const age = el("span", { className: part.stale ? "age stale" : "age" }, part.read);
    alw.append(el("div", { className: "part" }, el("span", { className: "part-name" }, part.name), age), ...part.windows.map(windowBar));
  }
  if (r.extras.length) alw.append(el("div", { className: "extras" }, r.extras.join(" · ")));
  if (r.note) {
    const note = el("div", { className: "why" }, r.note.text);
    if (r.note.href) note.append(" · ", goLink(r.note.href, "open the page"));
    note.dataset.tone = r.note.tone;
    alw.append(note);
  }
  if (r.monthlyNote) {
    const line = el("div", { className: "why monthly" }, r.monthlyNote);
    line.dataset.tone = "grey";
    alw.append(line);
  }
  if (r.credit) alw.append(el("div", { className: "why credit" }, r.credit));
  const state = refreshing.get(r.id);
  for (const said of state && !state.busy ? refreshLines(state.results) : []) {
    const line = el("div", { className: "why refresh-said" }, said.text);
    line.dataset.tone = said.tone;
    if (said.href) line.append(" ", goLink(said.href, "open the page"));
    alw.append(line);
  }
  if (r.program) {
    const line = el("div", { className: "why program" }, r.program.since ? `${r.program.text} since ${localTime(r.program.since)}` : r.program.text);
    line.dataset.tone = r.program.tone;
    alw.append(line);
  }
  const when = el("div", { className: r.stale ? "when stale" : "when" }, r.read ? el("div", {}, r.read) : "", r.refresh.length ? refreshButton(r) : "");
  node.append(who, alw, when);
  return node;
}

/** The owner's choice for a provider whose key gives no spend (Google), once for the card: only a note in the store, and it says what comes next. */
function choiceActions(provider) {
  const pick = (choice, done) => async () => {
    try {
      await call("POST", "/api/payments/choices", { provider, choice });
      say(done, "ok");
      ui.note.scrollIntoView({ block: "nearest" });
    } catch (error) {
      say(error.message, "bad");
    }
    await load();
  };
  return el(
    "div",
    { className: "acts" },
    el("button", { type: "button", onclick: pick("console", "Noted: onebrowser will read the Google console. That reader is not built yet, so nothing changes until it is.") }, "Let onebrowser read console"),
    el("button", { type: "button", onclick: pick("export", "Noted: a billing export. It is set up in Google Cloud, and onebrowser reads it once that reader is built. Nothing changes until then.") }, "Billing export"),
  );
}

/** The buttons of a key line whose key was refused: Replace key and Remove (the owner's own Keychain keys only; the daemon's own `.env` key is removed by hand). */
function keyActions(line) {
  if (!(line.canChange && line.move === "you" && line.reason === "refused")) return null;
  const acts = el("div", { className: "acts" });
  const next = el("input", { type: "password", placeholder: "new key", autocomplete: "off", autocapitalize: "off", spellcheck: false });
  next.hidden = true;
  const send = el("button", { type: "button", textContent: "Replace" });
  send.hidden = true;
  send.addEventListener("click", () => {
    const value = next.value;
    next.value = "";
    if (!value) return;
    void act(async () => {
      const answer = await call("PUT", `/api/payments/accounts/${encodeURIComponent(line.id)}/key`, { key: value });
      return { words: keyOutcomeWords(answer.check, "Key replaced."), accountId: line.id };
    });
  });
  const open = el("button", { type: "button" }, "Replace key");
  open.addEventListener("click", () => {
    next.hidden = false;
    send.hidden = false;
    open.hidden = true;
    next.focus();
  });
  const remove = el("button", { type: "button", className: "danger" }, "Remove");
  remove.addEventListener("click", () => {
    if (!window.confirm(`Remove "${line.label}" on every machine? Its key is deleted here, and a copy that was sent to another machine is deleted there too, once that machine has heard of it.`)) return;
    void act(async () => (await call("DELETE", `/api/payments/accounts/${encodeURIComponent(line.id)}`)).message);
  });
  acts.append(open, next, send, remove);
  return acts;
}

function keyLine(line) {
  const node = el("div", { className: "kline" }, dot(line.move === "you" || line.alerts.length ? "warn" : line.connected ? "ok" : ""), el("span", { className: "lbl" }, line.label), el("span", { className: "st" }, line.status));
  node.dataset.connected = line.connected ? "1" : "0";
  node.dataset.account = line.id;
  if (line.move) node.dataset.move = line.move;
  for (const text of line.alerts) node.append(el("span", { className: "alert" }, text));
  if (line.connected && line.sub) node.append(el("span", { className: "sub" }, line.sub));
  if (line.note) node.append(el("span", { className: "sub note" }, line.note));
  if (line.promo) node.append(el("span", { className: "sub promo" }, line.promo));
  if (line.planCredit) node.append(el("span", { className: "sub plan-credit" }, line.planCredit));
  // Card PD1: how old the figure is (over an hour), what is being read now, why it is not updating; a sealed line only where something is wrong; the rest in the details.
  if (refresher.busy().has(line.id)) node.append(el("span", { className: "sub reading-now" }, "reading now\u2026"));
  else if (line.age) node.append(el("span", { className: "sub age" }, line.age));
  if (line.why && !refresher.busy().has(line.id)) node.append(el("span", { className: "sub why" }, line.why));
  if (line.jump) node.append(el("span", { className: "sub jump" }, line.jump));
  if (line.sealed) node.append(el("span", { className: "sub problem" }, line.sealed));
  if (line.details.length) node.append(el("details", { className: "kdetail" }, el("summary", {}, "details"), ...line.details.map((text) => el("div", { className: "meta" }, text))));
  if (!line.connected && line.fix && !line.choose) {
    const fix = el("span", { className: "fix" }, line.move === "onebrowser" ? `${line.fix} · onebrowser's to fix` : line.fix);
    if (line.href) fix.append(" · ", goLink(line.href, line.reason === "refused" ? "open the provider's key page" : line.reason === "no_cost_api" ? "open Google's billing export page" : "open the page"));
    node.append(fix);
  } else if (line.choose && line.href) node.append(el("span", { className: "fix" }, goLink(line.href, "open Google's billing export page")));
  const acts = line.move === "you" ? keyActions(line) : null;
  if (acts) node.append(acts);
  return node;
}

function providerCard(card, need) {
  const node = el("div", { className: "pcard" }, el("h4", {}, tileLink(card.pageUrl, card.name, `${card.name}'s own page`)));
  if (need) node.dataset.need = "1";
  for (const line of card.lines) node.append(keyLine(line));
  if (card.lines.some((l) => l.choose)) {
    node.append(el("p", { className: "meta" }, `Choose: a billing export, or let onebrowser read the console. It applies to ${card.lines.length === 1 ? "this key" : "all " + card.lines.length + " keys here"}.`), choiceActions(card.provider));
  }
  return node;
}

// Card OS1: how the boxes of a form that adds a key start. `defaultChecked` leaves a box the person has already set as they set it.
let sharedByDefault = false;

function renderOverview(ov) {
  lastOverview = ov;
  sharedByDefault = ov.keysSharedByDefault === true;
  $("add-shared").defaultChecked = sharedByDefault;
  ui.overview.hidden = false;
  const nameOf = providerLabel;
  const f = figuresOf(ov, nameOf);
  ui.figures.replaceChildren(...f.figures.map(figure));
  ui.strip.textContent = `${f.connected}: onebrowser heard from the account itself in the last 48 hours. A key that only passes its check is not connected.`;

  const rows = planRows(ov, nameOf);
  ui.subHead.textContent = ov.plans.length ? `${money(ov.top.plansUsd)} a month · allowance read about hourly` : "";
  ui.ovPlans.replaceChildren(...rows.map(planRow));
  renderRefreshAll(rows);
  ui.ovPlansEmpty.hidden = rows.length > 0;
  const order = fallbackLine(ov);
  ui.fallback.hidden = order.length === 0 || !order.some((p) => p.read);
  ui.fallback.replaceChildren();
  if (!ui.fallback.hidden) {
    ui.fallback.append(el("b", {}, "Fallback order now: "));
    order.forEach((p, i) => {
      if (i > 0) ui.fallback.append(el("span", { className: "meta" }, " → "));
      ui.fallback.append(el("span", { className: p.read ? "" : "unread" }, p.read ? p.name : `${p.name} (not read)`));
    });
    ui.fallback.append(el("span", { className: "meta" }, " · the most headroom per day until reset first; shown only, nothing routes by it"));
  }

  const cards = keyCards(ov, nameOf);
  // Card PD1: opening the page brings old figures up to date; a call while one is going on joins it.
  void refresher.run(ov, () => !document.hidden);
  ui.keysHead.textContent = ov.payg.length ? `${ov.payg.length} key${ov.payg.length === 1 ? "" : "s"}` : "";
  ui.need.replaceChildren(...cards.need.map((c) => providerCard(c, true)));
  ui.needBlock.hidden = cards.need.length === 0;
  ui.read.replaceChildren(...cards.read.map((c) => providerCard(c, false)));
  ui.readBlock.hidden = cards.read.length === 0;
  ui.rest.replaceChildren(
    ...cards.rest.flatMap((c) =>
      c.lines.map((l) => {
        const named = c.name && !l.label.toLowerCase().includes(c.name.toLowerCase().split(" ")[0]);
        const li = el("li", { title: l.fix || "" }, dot(""), `${l.label}${named ? " (" + c.name + ")" : ""} · ${l.status}`);
        // Card PD2: the two words the other cards say, "reading now…" while it is read and "read …" once it is over an hour old (nothing for a figure never read).
        const busy = refresher.busy().has(l.id);
        const note = busy ? "reading now\u2026" : l.age;
        if (note) li.append(" · ", el("span", { className: busy ? "reading-now" : "age" }, note));
        return li;
      }),
    ),
  );
  ui.restBlock.hidden = cards.rest.length === 0;
  ui.ovPaygEmpty.hidden = ov.payg.length > 0;

  ui.ovNotes.replaceChildren(...[...notesOf(ov).map((text) => ({ text })), ...f.free].map((n) => { const li = el("li", {}, n.text); if (n.href) li.append(" ", goLink(n.href, "open")); return li; }));
  ui.ovAt.textContent = `Updated ${when(ov.at)}`;
  renderScheme();
}

/* ---------- the fallback order for bloomwinnow (card P4): GET/POST /api/payments/scheme; only the owner's Save press writes ---------- */

/** What the section draws and edits. `dirty` is set by the owner's first change and keeps a reload from replacing it. */
let scheme = null;
const sch = { section: $("scheme"), tag: $("scheme-tag"), plans: $("scheme-plans"), paid: $("scheme-paid"), paidEmpty: $("scheme-paid-empty"), addRow: $("scheme-add-row"), add: $("scheme-add"), addGo: $("scheme-add-go"), crowd: $("scheme-crowd"), save: $("scheme-save"), note: $("scheme-note") };

function schemeSay(text, tone) {
  sch.note.textContent = text;
  sch.note.dataset.tone = tone || "";
  sch.note.hidden = !text;
}

function schemeRow(n, label, words, list, index, change, extra) {
  const row = el("li", { className: "sch-row" }, el("span", { className: "n" }, `${n}.`), el("span", { className: "name" }, label), el("span", { className: "words" }, words));
  if (extra) row.append(extra);
  const up = el("button", { type: "button", title: "Move up", disabled: index === 0 }, "\u2191");
  const down = el("button", { type: "button", title: "Move down", disabled: index === list.length - 1 }, "\u2193");
  up.addEventListener("click", () => change(moved(list, index, -1)));
  down.addEventListener("click", () => change(moved(list, index, 1)));
  row.append(up, down);
  return row;
}

function renderScheme() {
  if (!scheme) return;
  sch.section.hidden = false;
  sch.tag.textContent = schemeTag(scheme);
  const byId = new Map((lastOverview ? lastOverview.plans : []).map((p) => [p.id, p]));
  sch.plans.replaceChildren(...scheme.plans.map((id, i) => {
    const plan = byId.get(id);
    return schemeRow(i + 1, plan ? plan.plan : id, tightestWords(plan), scheme.plans, i, (next) => { scheme.plans = next; scheme.dirty = true; renderScheme(); });
  }));
  sch.paid.replaceChildren(...scheme.paid.map((p, i) => {
    const cap = el("input", { className: "cap", type: "text", inputMode: "decimal", value: p.cap, placeholder: "month cap $", autocomplete: "off", "aria-label": `Month cap for ${p.label}` });
    cap.addEventListener("input", () => { p.cap = cap.value; scheme.dirty = true; });
    const remove = el("button", { type: "button", className: "danger" }, "Remove");
    remove.addEventListener("click", () => { scheme.offered.push(p); scheme.paid.splice(i, 1); scheme.dirty = true; renderScheme(); });
    const row = schemeRow(i + 1, p.label, monthWords(p), scheme.paid, i, (next) => { scheme.paid = next; scheme.dirty = true; renderScheme(); }, cap);
    row.append(remove);
    return row;
  }));
  sch.paidEmpty.hidden = scheme.paid.length > 0;
  sch.addRow.hidden = scheme.offered.length === 0;
  sch.add.replaceChildren(...scheme.offered.map((o) => el("option", { value: o.id }, o.label)));
  sch.crowd.value = String(scheme.crowdMax);
}

function takeScheme(answer) {
  scheme = { set: answer.set, setAt: answer.setAt, crowdMax: answer.crowdMax, plans: answer.plans.slice(), paid: answer.paid.map((p) => ({ ...p, cap: p.capPerMonthUsd === null ? "" : String(p.capPerMonthUsd) })), offered: answer.offered.slice(), dirty: false };
  renderScheme();
}

async function loadScheme() {
  if (scheme && scheme.dirty) return;
  try {
    takeScheme(await call("GET", "/api/payments/scheme"));
  } catch {
    // the rest of the page still draws; the section stays as it was
  }
}

sch.addGo.addEventListener("click", () => {
  const at = scheme ? scheme.offered.findIndex((o) => o.id === sch.add.value) : -1;
  if (at < 0) return;
  scheme.paid.push({ ...scheme.offered[at], cap: "" });
  scheme.offered.splice(at, 1);
  scheme.dirty = true;
  renderScheme();
});
sch.crowd.addEventListener("change", () => { if (scheme) { scheme.crowdMax = Number(sch.crowd.value); scheme.dirty = true; } });
sch.save.addEventListener("click", () => {
  if (!scheme) return;
  sch.save.disabled = true;
  void (async () => {
    try {
      takeScheme(await call("POST", "/api/payments/scheme", schemeBody(scheme.plans, scheme.paid, scheme.crowdMax)));
      schemeSay("Saved. The paired service reads this order from your profile at its next look.", "ok");
      say("Fallback order saved.", "ok");
    } catch (error) {
      schemeSay(error.message, "bad");
    }
    sch.save.disabled = false;
  })();
});

/* ---------- account pages (card D2): GET /api/payments/pages; a button reads one now, in the owner's Chrome ---------- */

const PAGE_CODES = {
  ok: "read",
  not_on_page: "the page states none of it",
  signed_out: "signed out: sign in in your Chrome",
  redirected: "sent elsewhere (likely a sign-in)",
  challenge: "a check is shown: held",
  key_on_page: "shows keys: held",
  withheld: "the browser extension withheld the answer",
  dropped: "an answer was dropped for holding something private",
  not_read: "the page was not read",
  not_opened: "the page did not open",
  not_scanned: "the page was not scanned, so not read",
  scan_failed: "the page scan did not answer",
  refused: "the call broke a rule",
  driver_waiting: "the Claude driver is waiting",
  chrome_absent: "your Chrome was not open",
  unreadable: "the answer was not readable",
  zero_unconfirmed: "a zero that a second read did not confirm: not kept",
  failed: "the call failed",
};

async function readPageNow(page, button) {
  button.disabled = true;
  try {
    await call("POST", `/api/payments/pages/${encodeURIComponent(page.id)}/read`);
    say(`Reading ${page.label} in your Chrome; it takes a minute or two.`, "ok");
    setTimeout(() => void loadPages(), 30_000);
  } catch (error) {
    say(error.message, "bad");
    button.disabled = false;
  }
}

function renderPages(answer) {
  const rows = answer.pages.filter((p) => p.applies);
  ui.pgList.replaceChildren(
    ...rows.map((p) => {
      const button = el("button", { type: "button" }, "Read now");
      button.disabled = p.held || (p.nextReadNowAt !== null && Date.parse(p.nextReadNowAt) > Date.now());
      button.addEventListener("click", () => void readPageNow(p, button));
      const state = p.lastAt ? `${PAGE_CODES[p.code] || p.code} · ${when(p.lastAt)}${p.by ? ` · read by ${p.by === "code" ? "onebrowser, no AI" : "Claude"}` : ""}` : "not read yet";
      return el("li", {}, el("div", { className: "head" }, el("span", { className: "name" }, p.label), el("span", { className: "meta" }, `${p.about || providerLabel(p.provider)} · ${p.kind === "plan" ? "plan" : "balance or spend"}`), button), el("div", { className: "meta" }, state));
    }),
  );
  ui.pgEmpty.hidden = rows.length > 0;
  ui.pgHint.dataset.daily = answer.daily ? "on" : "off";
}

async function loadPages() {
  try {
    renderPages(await call("GET", "/api/payments/pages"));
  } catch {
    // the lists beside it still draw; the pages list stays as it was
  }
}

/** A provider's name for a line: the catalog's, else the id without its `other:` prefix. */
function providerLabel(id) {
  const found = catalog.find((p) => p.id === id);
  return found ? found.name : String(id).replace(/^other:/, "");
}

/** Refresh the overview on its own; a failure leaves what is drawn and says so beside the time. */
async function loadOverview() {
  try {
    renderOverview(await call("GET", "/api/payments/overview"));
  } catch (error) {
    if (!ui.overview.hidden) ui.ovAt.textContent = `${ui.ovAt.textContent.split(" — ")[0]} — could not refresh: ${error.message}`;
  }
}

function renderSubscriptions(subscriptions) {
  ui.subs.replaceChildren();
  ui.subsEmpty.hidden = subscriptions.length > 0;
  for (const sub of subscriptions) {
    const a = sub.allowance;
    const price = el("input", { type: "text", value: sub.priceUsd === null ? "" : String(sub.priceUsd), placeholder: "price, $", inputMode: "decimal", autocomplete: "off" });
    const interval = el("select", null, el("option", { value: "month", textContent: "per month" }), el("option", { value: "year", textContent: "per year" }));
    interval.value = sub.interval;
    const save = el("button", { type: "button", textContent: "Save" });
    save.addEventListener("click", () => act(() => call("PATCH", `/api/payments/subscriptions/${encodeURIComponent(sub.id)}`, { priceUsd: price.value.trim() === "" ? null : price.value.trim(), interval: interval.value }), "Saved."));
    const del = el("button", { type: "button", className: "danger", textContent: "Delete" });
    del.addEventListener("click", () => {
      if (!confirm(`Delete the subscription "${sub.plan}"?`)) return;
      void act(async () => { await call("DELETE", `/api/payments/subscriptions/${encodeURIComponent(sub.id)}`); return "Subscription removed."; });
    });
    ui.subs.append(
      el("li", null,
        el("div", { className: "head" }, el("span", { className: "name", textContent: sub.plan }), el("span", { className: "meta", textContent: sub.providerName })),
        el("div", { className: "meta", textContent: `${sub.priceUsd === null ? "price not set" : money(sub.priceUsd) + " per " + sub.interval}${sub.renews ? " · renews " + sub.renews : ""} · allowance: ${a.out ? "out" + (a.until ? " until " + when(a.until) : "") : "ok"} · ${a.note}` }),
        el("div", { className: "row" }, price, interval, save, del),
      ),
    );
  }
}

function usableText(account) {
  const spent = `spent today ${money(account.spentTodayUsd)}`;
  return `${account.usable ? "usable" : "not usable"} · ${spent}`;
}

function renderEnvAccount(account) {
  return el("li", null,
    el("div", { className: "head" }, el("span", { className: "name", textContent: account.label }), el("span", { className: "meta", textContent: `${account.provider} · from .env` })),
    el("div", { className: "meta" }, "fingerprint ", el("code", { textContent: account.fingerprint }), ` · ${usableText(account)} · check: ${checked(account)}`),
    el("div", { className: "meta", textContent: account.enteredAs ? `The same key is entered in the Keychain (${account.enteredAs}).` : "The daemon's own key: it is not shared and cannot be until you enter the same key above, which moves it to the Keychain." }),
  );
}

function render(accounts) {
  ui.accounts.replaceChildren();
  ui.empty.hidden = accounts.length > 0;
  for (const account of accounts) {
    if (account.source === "env") {
      ui.accounts.append(renderEnvAccount(account));
      continue;
    }
    const shared = el("input", { type: "checkbox", checked: account.shared });
    shared.addEventListener("change", () => act(() => call("PATCH", `/api/payments/accounts/${encodeURIComponent(account.id)}`, { shared: shared.checked }), "Updated."));

    const label = el("input", { type: "text", value: account.label, maxLength: 60, autocomplete: "off" });
    const cap = el("input", { type: "text", value: account.capPerDayUsd === null ? "" : String(account.capPerDayUsd), placeholder: "daily cap, $", inputMode: "decimal", autocomplete: "off" });
    const save = el("button", { type: "button", textContent: "Save label and cap" });
    save.addEventListener("click", () => act(() => call("PATCH", `/api/payments/accounts/${encodeURIComponent(account.id)}`, { label: label.value, capPerDayUsd: cap.value.trim() === "" ? null : cap.value.trim() }), "Saved."));

    const next = el("input", { type: "password", placeholder: account.noKey ? "this account's key" : "new key", autocomplete: "off", autocapitalize: "off", spellcheck: false });
    const replace = el("button", { type: "button", textContent: account.noKey ? "Enter key" : "Replace key" });
    replace.addEventListener("click", () => {
      const value = next.value;
      next.value = "";
      if (!value) return;
      void act(() => call("PUT", `/api/payments/accounts/${encodeURIComponent(account.id)}/key`, { key: value }), "Key replaced.");
    });

    const del = el("button", { type: "button", className: "danger", textContent: "Delete" });
    del.addEventListener("click", () => {
      const warning = account.shared ? " It was shared with the paired service's cloud, so revoke it at the provider as well." : "";
      if (!confirm(`Remove "${account.label}" on every machine? Its key is deleted here, and a copy that was sent to another machine is deleted there too, once that machine has heard of it.${warning}`)) return;
      void act(async () => (await call("DELETE", `/api/payments/accounts/${encodeURIComponent(account.id)}`)).message);
    });

    ui.accounts.append(
      el("li", null,
        el("div", { className: "head" }, el("span", { className: "name", textContent: account.label }), el("span", { className: "meta", textContent: account.provider })),
        el("div", { className: "meta" }, account.noKey ? "no key on this machine" : "fingerprint ", el("code", { textContent: account.fingerprint }), ` · cap ${account.capPerDayUsd === null ? "none" : "$" + account.capPerDayUsd + "/day"} · ${usableText(account)} · check: ${checked(account)}`),
        el("label", { className: "check" }, shared, " May be sealed to the paired service's cloud"),
        el("div", { className: "meta", textContent: `Sealed copy: ${sealedDetail(account.sealed) || "not sealed"}` }),
        el("div", { className: "meta", textContent: REVOKE_SENTENCE }),
        el("div", { className: "row" }, label, cap, save),
        el("div", { className: "row" }, next, replace, del),
      ),
    );
  }
}

async function load() {
  try {
    if (catalog.length === 0) {
      catalog = (await call("GET", "/api/payments/providers")).providers;
      providerOptions($("add-provider"), $("add-other-label"));
      providerOptions($("sub-provider"), $("sub-other-label"), true);
      $("sub-provider").addEventListener("change", fillPlans);
      fillPlans();
    }
    renderOverview(await call("GET", "/api/payments/overview"));
    await loadScheme();
    renderSubscriptions((await call("GET", "/api/payments/subscriptions")).subscriptions);
    render((await call("GET", "/api/payments/accounts")).accounts);
    if (ui.note.dataset.kind === "bad") say("");
  } catch (error) {
    say(error.message, "bad");
  }
}

/** Run a change, then say what it did (or why not) and reload the list. */
async function act(run, done) {
  let flash = null;
  try {
    const result = await run();
    if (result && typeof result === "object" && "words" in result) {
      // A key stored or replaced: what its entry check said, and which account's card to show.
      say(result.words.text, result.words.tone === "bad" ? "bad" : "ok", result.words.href);
      flash = result.accountId || null;
    } else say(typeof result === "string" ? result : done || "Done.");
  } catch (error) {
    say(error.message, "bad");
  }
  await load();
  if (flash) showAccount(flash);
}

/** Scroll to an account's line wherever it now sits, and highlight it for a moment (card D3c follow-up). */
function showAccount(id) {
  const node = document.querySelector(`[data-account="${CSS.escape(id)}"]`);
  if (!node) return;
  node.scrollIntoView({ block: "center", behavior: "smooth" });
  node.classList.add("flash");
  setTimeout(() => node.classList.remove("flash"), 2500);
}

/** The catalog's plans for the chosen provider, as suggestions for the plan box. */
function fillPlans() {
  const found = catalog.find((p) => p.id === $("sub-provider").value);
  $("sub-plans").replaceChildren(...((found && found.plans) || []).map((p) => el("option", { value: p.name })));
}

$("sub-plan").addEventListener("change", () => {
  const found = catalog.find((p) => p.id === $("sub-provider").value);
  const plan = ((found && found.plans) || []).find((p) => p.name.toLowerCase() === $("sub-plan").value.trim().toLowerCase());
  if (plan && plan.priceUsd !== null && $("sub-price").value.trim() === "") { $("sub-price").value = String(plan.priceUsd); $("sub-interval").value = plan.interval; }
});

$("sub-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void act(async () => {
    const price = $("sub-price").value.trim();
    await call("POST", "/api/payments/subscriptions", { provider: providerValue($("sub-provider"), $("sub-other")), plan: $("sub-plan").value, priceUsd: price === "" ? null : price, interval: $("sub-interval").value });
    $("sub-plan").value = "";
    $("sub-price").value = "";
    return "Subscription added.";
  });
});

$("add-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const keyBox = $("add-key");
  const key = keyBox.value;
  keyBox.value = ""; // emptied as the request is made, whatever the answer
  const cap = $("add-cap").value.trim();
  void act(async () => {
    const entry = { provider: providerValue($("add-provider"), $("add-other")), label: $("add-label").value, key, capPerDayUsd: cap === "" ? null : cap, shared: $("add-shared").checked, ...($("add-provider").value === "other" ? { kind: $("add-kind").value } : {}) };
    const answer = await call("POST", "/api/payments/accounts", entry).catch((error) => {
      if (error.code !== "no_key_here" || !confirm(`${error.message}. Add it as a separate new account?`)) throw error;
      return call("POST", "/api/payments/accounts", { ...entry, separate: true });
    });
    $("add-label").value = "";
    $("add-cap").value = "";
    return { words: keyOutcomeWords(answer.check, "Key stored in the Keychain."), accountId: answer.account && answer.account.id };
  });
});

// ----------------------------------------------------------------------------------------------------------------
// Paste a record (card P2c)

/** The keys held in this page: `{ph, value, prefix, length, classes}`, in order. Never stored, never rendered. */
let held = [];
let pastedText = "";
let reading = false;

const paste = { box: $("paste-box"), step: $("paste-step"), previewStep: $("preview-step"), preview: $("preview"), count: $("preview-count"), status: $("read-status"), review: $("review"), subs: $("review-subs"), keys: $("review-keys"), news: $("review-new"), newList: $("review-new-list") };

function readStatus(text, kind) {
  paste.status.textContent = text;
  paste.status.dataset.kind = kind || "";
  paste.status.hidden = !text;
}

function hintWords(key) {
  const where = key.prefix ? `begins ${key.prefix}, ` : "";
  return `${where}${key.length} characters`;
}

function renderPreview() {
  paste.preview.replaceChildren();
  for (const part of pastedText.split(/(\s+)/)) {
    if (part === "") continue;
    if (/^\s+$/.test(part)) { paste.preview.append(part); continue; }
    // A placeholder is highlighted; any other word can be clicked to mark it a key.
    for (const piece of part.split(/(⟦K\d+⟧)/)) {
      if (piece === "") continue;
      if (/^⟦K\d+⟧$/.test(piece)) { paste.preview.append(el("mark", { textContent: piece })); continue; }
      const core = piece.replace(/^[("'`<\[{,;:]+/, "").replace(/[)"'`>\]},;:.!?]+$/, "");
      if (core === "") { paste.preview.append(piece); continue; }
      const from = piece.indexOf(core);
      if (from > 0) paste.preview.append(piece.slice(0, from));
      const word = el("span", { className: "w", textContent: core, title: "Click to treat this word as a key" });
      word.addEventListener("click", () => markWord(core));
      paste.preview.append(word);
      if (from + core.length < piece.length) paste.preview.append(piece.slice(from + core.length));
    }
  }
  paste.count.textContent = held.length === 0 ? "No key found. Click any word that is secret before reading." : `${held.length} key${held.length === 1 ? "" : "s"} taken out, held in this page: ${held.map((k) => `${k.ph} (${hintWords(k)})`).join("; ")}.`;
}

function markWord(word) {
  const done = redact(pastedText, { words: [word], start: held.length });
  held = held.concat(done.keys);
  pastedText = done.text;
  renderPreview();
}

function startOver() {
  held = [];
  pastedText = "";
  reading = false;
  paste.box.value = "";
  paste.preview.replaceChildren();
  paste.previewStep.hidden = true;
  paste.step.hidden = false;
  paste.review.hidden = true;
  paste.subs.replaceChildren();
  paste.keys.replaceChildren();
  paste.newList.replaceChildren();
  readStatus("");
}

$("paste-redact").addEventListener("click", () => {
  const raw = paste.box.value;
  paste.box.value = ""; // emptied as soon as the redactor has run, whatever it found
  if (raw.trim() === "") return;
  const done = redact(raw);
  held = done.keys;
  pastedText = done.text;
  paste.step.hidden = true;
  paste.previewStep.hidden = false;
  readStatus("");
  renderPreview();
});
$("preview-reset").addEventListener("click", startOver);
$("review-cancel").addEventListener("click", startOver);

$("preview-read").addEventListener("click", async () => {
  if (reading) return;
  reading = true;
  const button = $("preview-read");
  button.disabled = true;
  readStatus("Reading the record; this can take up to two minutes…");
  try {
    const hints = held.map(({ ph, prefix, length, classes }) => ({ ph, prefix, length, classes }));
    const answer = await call("POST", "/api/payments/interpret", { text: pastedText, hints });
    paste.previewStep.hidden = true;
    readStatus(`Read in ${Math.round(answer.ms / 1000)} s.${answer.dropped ? ` ${answer.dropped} item${answer.dropped === 1 ? "" : "s"} of the answer did not fit and were left out.` : ""}`);
    await buildReview(answer);
  } catch (error) {
    readStatus(error.message, "bad");
  } finally {
    reading = false;
    button.disabled = false;
  }
});

// --- the review table

/** One row's state: what the page will save if it is included. */
let reviewKeys = [];
let reviewSubs = [];

function providerSelect(value, forPlan = false) {
  const select = el("select");
  select.append(el("option", { value: "", textContent: "which provider?" }));
  for (const p of catalog) select.append(el("option", { value: p.id, textContent: forPlan ? companyOf(p.name) : p.name }));
  const known = catalog.some((p) => p.id === value);
  if (value && !known) select.append(el("option", { value, textContent: value.replace(/^other:/, "") + " (not in the catalog)" }));
  select.value = value || "";
  return select;
}

async function buildReview(answer) {
  paste.review.hidden = false;
  reviewSubs = [];
  reviewKeys = [];
  paste.subs.replaceChildren();
  paste.keys.replaceChildren();
  const existing = (await call("GET", "/api/payments/subscriptions")).subscriptions;

  for (const row of answer.subscriptions) {
    const listed = existing.some((s) => s.provider === row.provider && s.plan.toLowerCase() === row.plan.toLowerCase());
    const include = el("input", { type: "checkbox", checked: !listed && row.confidence !== "low" });
    const provider = providerSelect(row.provider, true);
    const plan = el("input", { type: "text", value: row.plan, maxLength: 80 });
    const price = el("input", { type: "text", value: row.priceUsd === null ? "" : String(row.priceUsd), placeholder: "price, $", inputMode: "decimal" });
    const interval = el("select", null, el("option", { value: "month", textContent: "per month" }), el("option", { value: "year", textContent: "per year" }));
    interval.value = row.interval;
    const result = el("div", { className: "meta result", textContent: listed ? "Already in the list." : `${row.confidence} confidence` });
    const extra = [];
    if (row.question) extra.push(el("div", { className: "meta ask", textContent: row.question }));
    if (row.sources.length) extra.push(el("div", { className: "meta", textContent: "from " + row.sources.join(", ") }));
    paste.subs.append(el("li", { className: "review-row" }, el("label", { className: "check" }, include, " Save this plan"), el("div", { className: "fields" }, provider, plan, price, interval), result, ...extra));
    reviewSubs.push({ include, provider, plan, price, interval });
  }
  if (answer.subscriptions.length === 0) paste.subs.append(el("li", { className: "empty", textContent: "No plan found." }));

  const given = new Map(answer.keys.map((k) => [k.ph, k]));
  for (const key of held) {
    const said = given.get(key.ph) || { provider: null, label: "", kind: "inference", confidence: "low", question: "The reading said nothing of this key." };
    const include = el("input", { type: "checkbox", checked: false });
    const provider = providerSelect(said.provider);
    const label = el("input", { type: "text", value: said.label, maxLength: 60, placeholder: "label" });
    const shared = el("input", { type: "checkbox", checked: sharedByDefault });
    const result = el("div", { className: "meta result", textContent: "checking…" });
    const extra = [];
    if (said.question) extra.push(el("div", { className: "meta ask", textContent: said.question }));
    paste.keys.append(el("li", { className: "review-row" },
      el("div", { className: "head" }, el("mark", { textContent: key.ph }), el("span", { className: "meta", textContent: hintWords(key) })),
      el("label", { className: "check" }, include, " Save this key to the Keychain"),
      el("div", { className: "fields" }, provider, label),
      el("label", { className: "check" }, shared, " May be sealed to the paired service's cloud"),
      result, ...extra));
    reviewKeys.push({ key, include, provider, label, shared, result, kind: said.kind, confidence: said.confidence });
  }
  if (held.length === 0) paste.keys.append(el("li", { className: "empty", textContent: "No key found." }));

  paste.news.hidden = answer.newProviders.length === 0;
  paste.newList.replaceChildren(...answer.newProviders.map((p) => el("li", null,
    el("div", { className: "head" }, el("span", { className: "name", textContent: p.name }), el("span", { className: "meta", textContent: p.kind })),
    el("div", { className: "meta", textContent: [p.keyShape && `key: ${p.keyShape}`, p.checkHint && `check: ${p.checkHint}`, p.sources.length && `from ${p.sources.join(", ")}`].filter(Boolean).join(" · ") || "no further notes" }))));

  // The checks, one key at a time and paced: the daemon takes ten a minute.
  void checkAll();
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * One probe, waiting out the daemon's pacing however long it takes (a record of fifteen keys needs a minute and a half; Fireworks was given
 * up on at the sixth try on the owner's first reading). It stops only when the review is gone, and says it is waiting.
 */
async function probe(provider, key, row) {
  for (;;) {
    try {
      return await call("POST", "/api/payments/probe", { provider, key });
    } catch (error) {
      if (!/probes a minute/.test(error.message)) return { word: "error", message: error.message };
      if (row && !row.result.isConnected) return { word: "error", message: "the review was closed" };
      if (row) row.result.textContent = `waiting for the daemon's pacing (ten checks a minute) before checking ${provider}…`;
      await wait(7000);
    }
  }
}

const word = (result) => (result.word === "unproven" ? "unproven" : result.word === "ok" ? `ok${result.balanceUsd !== undefined ? `, balance ${money(result.balanceUsd)}` : ""}` : result.word === "error" ? result.message : result.word);

/** What settles a key's provider: its check passing. A provider with no check is only ever the reading's word, never a guess from the key's shape. */
const PASSED = new Set(["ok", "no_credit"]);

/** The check for one key: the model's provider first; if that says unauthorized, or it named none, the shapes that fit (three at most). */
async function checkRow(row) {
  const tried = [];
  const attempt = async (provider) => {
    row.result.textContent = `checking ${provider}…`;
    const result = await probe(provider, row.key.value, row);
    tried.push(`${provider}: ${word(result)}`);
    return result;
  };
  let last = null;
  let found = null;
  const named = row.provider.value;
  if (named) {
    last = await attempt(named);
    // A check that cannot be trusted (unproven) or does not exist (unchecked) settles nothing: the key stays where the reading put it.
    if (PASSED.has(last.word) || last.word === "unchecked" || last.word === "unproven") found = { provider: named, result: last };
  }
  if (!found && (!named || last.word === "unauthorized")) {
    let fits = [];
    try { fits = (await call("POST", "/api/payments/fits", { key: row.key.value })).providers.map((p) => p.id).filter((id) => id !== named).slice(0, 3); } catch { /* no suggestion */ }
    for (const provider of fits) {
      if (!row.result.isConnected) return;
      const result = await attempt(provider);
      if (PASSED.has(result.word)) { found = { provider, result }; break; }
    }
  }
  if (!row.result.isConnected) return;
  if (found) {
    row.provider.value = found.provider;
    row.result.dataset.word = found.result.word === "ok" ? "ok" : "";
    const none = found.result.word === "unchecked" ? "" : found.result.word === "unproven" ? " (its check accepts a made-up key, so it proves nothing; the key is left where the reading put it)" : "";
    row.result.textContent = found.result.word === "unchecked" ? notTested(found.provider) : `${(catalog.find((p) => p.id === found.provider) || { name: found.provider }).name}: ${word(found.result)}${none}`;
    // A check that passed is settled; one that could not be made rests on the reading's word, so only a sure one is chosen for the owner.
    row.include.checked = !(found.result.word === "unchecked" || found.result.word === "unproven") || row.confidence === "high";
    if (!row.label.value) row.label.value = (catalog.find((p) => p.id === found.provider) || { name: found.provider.replace(/^other:/, "") }).name;
  } else {
    row.result.dataset.word = "bad";
    row.result.textContent = tried.length ? `No provider accepted it (${tried.join("; ")}). Choose one yourself, or leave it out.` : "No provider's shape fits it, or none of those can be checked. Choose one yourself, or leave it out.";
    row.provider.value = "";
    row.include.checked = false;
  }
}

/** Every held key, one at a time: the daemon takes ten checks a minute, and a probe waits out its pacing. */
async function checkAll() {
  for (const row of reviewKeys) {
    if (!row.result.isConnected) return; // the review was discarded
    await checkRow(row);
  }
}

$("review-save").addEventListener("click", async () => {
  const button = $("review-save");
  button.disabled = true;
  const outcomes = [];
  let saved = 0;
  let failed = 0;
  try {
    for (const row of reviewSubs) {
      if (!row.include.checked) continue;
      const provider = row.provider.value;
      if (!provider) { outcomes.push(`${row.plan.value}: no provider chosen`); failed++; continue; }
      const price = row.price.value.trim();
      try {
        await call("POST", "/api/payments/subscriptions", { provider, plan: row.plan.value, priceUsd: price === "" ? null : price, interval: row.interval.value });
        outcomes.push(`${row.plan.value}: saved`);
        saved++;
        row.include.checked = false;
        row.include.disabled = true;
      } catch (error) {
        outcomes.push(`${row.plan.value}: ${error.message}`);
        failed++;
      }
    }
    for (const row of reviewKeys) {
      if (!row.include.checked) continue;
      const name = row.label.value || row.key.ph;
      const provider = row.provider.value;
      if (!provider) { outcomes.push(`${name}: no provider chosen`); failed++; continue; }
      try {
        await call("POST", "/api/payments/accounts", { provider, label: name, key: row.key.value, shared: row.shared.checked, ...(provider.startsWith("other:") ? { kind: row.kind } : {}) });
        row.key.value = ""; // saved: no longer held here
        outcomes.push(`${name}: saved to the Keychain`);
        saved++;
        row.include.checked = false;
        row.include.disabled = true;
      } catch (error) {
        outcomes.push(`${name}: ${error.message}`);
        failed++;
      }
    }
  } finally {
    button.disabled = false;
  }
  say(outcomes.length ? outcomes.join(" · ") : "Nothing was chosen to save.");
  // Everything chosen is saved: nothing more to hold. A failure stays on the page, with its key, to be put right.
  if (saved > 0 && failed === 0) startOver();
  await load();
});

/* ---------- the chat (card C1) ---------- */

let chatLast = 0;
const chatUi = { log: $("chat-log"), empty: $("chat-empty"), status: $("chat-status"), form: $("chat-form"), box: $("chat-box"), send: $("chat-send") };

function chatSay(text, kind) {
  chatUi.status.hidden = !text;
  chatUi.status.textContent = text || "";
  chatUi.status.dataset.kind = kind || "";
}

const ROLES = { user: "You", onebrowser: "onebrowser", assistant: "Assistant" };

/** What an action's button does: each calls the existing route, under its own gate; the model's answer changes nothing by itself. */
async function runAction(action) {
  const account = `/api/payments/accounts/${encodeURIComponent(action.accountId || "")}`;
  switch (action.type) {
    case "set_cap":
      await call("PATCH", account, { capPerDayUsd: action.value === null ? "" : action.value });
      return "Cap changed.";
    case "set_shared":
      await call("PATCH", account, { shared: action.value });
      return action.value ? "Shared." : "Not shared.";
    case "delete_account":
      if (!window.confirm(`${action.label}? This removes the account and its key from the Keychain.`)) return null;
      return (await call("DELETE", account)).message || "Removed.";
    case "delete_subscription":
      if (!window.confirm(`${action.label}? This removes the plan.`)) return null;
      await call("DELETE", `/api/payments/subscriptions/${encodeURIComponent(action.subscriptionId || "")}`);
      return "Plan removed.";
    case "recheck":
      await call("POST", `${account}/check`);
      return "Checked.";
    default:
      return null;
  }
}

function actionButton(action) {
  const button = el("button", { type: "button", className: action.type.startsWith("delete") ? "danger" : "" }, action.label);
  button.addEventListener("click", () => {
    button.disabled = true;
    void (async () => {
      try {
        const done = await runAction(action);
        if (done === null) button.disabled = false;
        else {
          chatSay(done);
          await load();
        }
      } catch (error) {
        button.disabled = false;
        chatSay(error.message, "bad");
      }
    })();
  });
  return button;
}

function chatMessage(m) {
  const li = el("li", { className: "msg" }, el("div", { className: "meta" }, `${ROLES[m.role] || m.role} · ${when(m.at)}`), el("div", { className: "text" }, ...withLinks(m.text)));
  li.dataset.role = m.role;
  if (m.actions && m.actions.length) li.append(el("div", { className: "row" }, ...m.actions.map(actionButton)));
  return li;
}

function addChat(messages) {
  // Card PC1: the row number only says what is new (the polling's `since`); the place is the time it was said.
  chatLast = placeChatMessages(chatUi.log, messages, chatLast, chatMessage);
  chatUi.empty.hidden = chatUi.log.children.length > 0;
}

async function loadChat() {
  try {
    const answer = await call("GET", `/api/payments/chat?since=${chatLast}`);
    if (answer.messages.length) {
      const stick = chatUi.log.scrollHeight - chatUi.log.scrollTop - chatUi.log.clientHeight < 40;
      addChat(answer.messages);
      if (stick) chatUi.log.scrollTop = chatUi.log.scrollHeight;
    }
  } catch (error) {
    if (error.message) chatSay(error.message, "bad");
  }
}

chatUi.form.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = chatUi.box.value.trim();
  if (!text) return;
  // The same redactor as the paste box. Keys are never for the chat, so a hit is not sent: the page shows what it saw.
  const redacted = redact(text);
  if (redacted.keys.length) {
    chatSay(`That has something key-shaped in it (shown as ${redacted.keys.map((k) => k.ph).join(", ")}): "${redacted.text.slice(0, 160)}". Keys are never typed here; take it out and send again.`, "bad");
    return;
  }
  chatSay(`Sending: ${text.length > 120 ? `${text.slice(0, 120)}…` : text}`);
  chatUi.box.value = "";
  chatUi.box.disabled = true;
  chatUi.send.disabled = true;
  void (async () => {
    try {
      await call("POST", "/api/payments/chat", { text });
      chatSay("");
      // Asked for, not shown from the answer: messages taken from another machine since the last look have lower row numbers than these two, and would be passed over.
      await loadChat();
      chatUi.log.scrollTop = chatUi.log.scrollHeight;
    } catch (error) {
      // The text stays in the box; where payments runs on another machine now, the sentence names it, as a link where its page address is known (card PC1).
      sendFailed(chatUi, text, error, goLink);
      await loadChat();
    } finally {
      chatUi.box.disabled = false;
      chatUi.send.disabled = false;
    }
  })();
});

void load();
void loadChat();
void loadPages();
// Card D3: the overview alone every minute (the lists below change when the owner does something, and reload then).
setInterval(() => {
  if (!document.hidden) {
    void loadOverview();
    void loadPages();
  }
}, 60_000);
// Card C1: new messages (onebrowser writes first) every 10 s while the page is visible.
setInterval(() => {
  if (!document.hidden) void loadChat();
}, 10_000);
