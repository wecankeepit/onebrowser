/**
 * M30's front page: each publication's landing page as a model organised it,
 * by source, in the block's order, in one of two formats — Drudge or per
 * article — with a Refresh that reads them all again.
 *
 * **Every address comes from the daemon's capture of the page, never from the
 * model**, and every word the model wrote is put in as text, never as markup:
 * a headline is a string the page displays, not HTML it trusts. A link is made
 * only for an http(s) address.
 *
 * A source not read today says so, with why, and shows its last good page and
 * that page's date; a source that has never been read says that instead.
 *
 * **One of the daemon's pages** (plan 6ad784c): the front page, or another such
 * as /localnews, each its own sources, order and visits. The hosted mirror's
 * path names the page, the daemon's own UI its ?page=; a page the daemon does
 * not list shows the front page and says so.
 */

const TOKEN_KEY = "onebrowser.token";
const FORMAT_KEY = "onebrowser.front.format";
const NEW_ONLY_KEY = "onebrowser.front.newOnly";
const ORDER_KEY = "onebrowser.front.order";
const SHADE_KEY = "onebrowser.front.shade";
const COMPARE_KEY = "onebrowser.front.compare";
/** When a picked comparison date lapses: the next daily run, as the daemon reported it. */
const COMPARE_UNTIL_KEY = "onebrowser.front.compareUntil";
const DEVICE_KEY = "onebrowser.front.device";
/**
 * How a story opens on this device (M36): "mirror" or "direct" when chosen;
 * nothing stored is the default, reader. M35's "onebrowser.front.via" = "off"
 * becomes "direct" once, and that key goes.
 */
const OPEN_KEY = "onebrowser.front.open";
const OLD_VIA_KEY = "onebrowser.front.via";
/** "bitsin" (M38) only where the daemon offers it to this reader: `openModes.bitsin` on /api/front. */
const OPEN_MODES = ["reader", "mirror", "direct", "bitsin"];
/** The /via view each onebrowser mode asks for; "direct" never goes through /via. */
const VIA_VIEW = { reader: "&view=reader", mirror: "", bitsin: "&view=bitsin" };
/** The sources this browser has folded to their heading row; every other is open. */
const COLLAPSED_KEY = "onebrowser.front.collapsed";
/** The calendar shows this many weeks at a time. */
const WEEKS = 6;
const ORDER_PENDING_KEY = "onebrowser.front.orderPending";
/** How long a finger holds a handle before it drags rather than scrolls. */
const HOLD_MS = 300;
const POLL_MS = 2_000;
/** An unsorted source shows this many of its site's headlines, and the rest at a press. */
const PLAIN_FIRST = 40;
const FORMATS = ["drudge", "articles", "narrative"];

const ui = {
  heading: document.querySelector(".masthead h1"),
  // The switch between the daemon's pages; a line nobody sees where the HTML has none.
  pages: document.getElementById("pages") ?? document.createElement("p"),
  dateline: document.getElementById("dateline"),
  sources: document.getElementById("sources"),
  note: document.getElementById("note"),
  // Card NU8: who sorts a page with no key; absent on the hosted mirror.
  sorter: document.getElementById("sorter") ?? document.createElement("section"),
  // Card PA1: why no stories are sorted, while that lasts.
  sorting: document.getElementById("sorting") ?? document.createElement("section"),
  progress: document.getElementById("progress"),
  // The hosted mirror (M34, hosting/) has no Refresh and no token: a button nobody sees stands in.
  refresh: document.getElementById("refresh") ?? document.createElement("button"),
  drudge: document.getElementById("format-drudge"),
  articles: document.getElementById("format-articles"),
  narrative: document.getElementById("format-narrative"),
  newOnly: document.getElementById("new-only"),
  // Absent on the hosted mirror (M34): nothing off the tailnet reaches the daemon's /via.
  openMode: document.getElementById("open-mode"),
  stack: document.getElementById("stack"),
  archive: document.getElementById("archive"),
  archiveDay: document.getElementById("archive-day"),
  backToday: document.getElementById("back-today"),
  calendar: document.getElementById("calendar"),
  calMode: document.getElementById("cal-mode"),
  calClose: document.getElementById("cal-close"),
  calGrid: document.getElementById("cal-grid"),
  calYear: document.getElementById("cal-year"),
  calRange: document.getElementById("cal-range"),
  calPrev: document.getElementById("cal-prev"),
  calNext: document.getElementById("cal-next"),
  shadeStories: document.getElementById("shade-stories"),
  shadeNew: document.getElementById("shade-new"),
  compare: document.getElementById("compare"),
  collapseAll: document.getElementById("collapse-all"),
  foldAll: document.getElementById("fold-all"),
  expandAll: document.getElementById("expand-all"),
  dialog: document.getElementById("token-dialog"),
  form: document.getElementById("token-form"),
  input: document.getElementById("token-input"),
  cancel: document.getElementById("token-cancel"),
};

/** The page asked for, and the page shown: the front page when the one asked for is not among the daemon's pages. */
const PAGE_ASKED = pageAsked();
let pageId = PAGE_ASKED;
/** Said once the page asked for turns out not to be one of the daemon's. */
let pageNote = "";

function pageAsked() {
  const asked = globalThis.frontPageBackend
    ? location.pathname.split("/").filter(Boolean)[0] || ""
    : new URLSearchParams(location.search).get("page") || "";
  return ["", "front", "frontpage", "index.html", "front.html"].includes(asked) ? "front" : asked;
}

/** This page's routes: the front page's where they always were, another's under /api/pages/<id>. */
function apiBase() {
  return pageId === "front" ? "/api/front" : `/api/pages/${encodeURIComponent(pageId)}`;
}

/** What is kept per page (its order, folds and comparison): the front page's keys as they were, another's with its id. */
function pageKey(key) {
  return pageId === "front" ? key : `${key}:${pageId}`;
}

let page = null;
let format = readFormat();
let newOnly = stored(NEW_ONLY_KEY) === "1";
/**
 * How stories open (M36): through the daemon's /via as its reader view, or as
 * its mirror, or straight from the publisher. Never through /via on the hosted
 * mirror, which answers through frontPageBackend and cannot reach the daemon.
 */
const hosted = Boolean(globalThis.frontPageBackend);
let openMode = hosted ? "direct" : readOpenMode();

function readOpenMode() {
  if (stored(OLD_VIA_KEY) === "off" && !stored(OPEN_KEY)) store(OPEN_KEY, "direct");
  try {
    localStorage.removeItem(OLD_VIA_KEY);
  } catch {
    /* nothing to migrate where nothing is kept */
  }
  const saved = stored(OPEN_KEY);
  return OPEN_MODES.includes(saved) ? saved : "reader";
}
/** The day being looked at: null for today, a YYYY-MM-DD for the archive's day view. */
let viewDay = null;
/** The calendar's data, its last shown day and its shading. */
let calendar = null;
let calEnd = null;
let shade = stored(SHADE_KEY) === "new" ? "new" : "stories";
/** What "new" is compared with: yesterday, my last visit, or a YYYY-MM-DD. */
let compare = stored(pageKey(COMPARE_KEY)) || "yesterday";
/** The sources folded to their heading row, in this browser. */
let collapsed = readCollapsed();
/**
 * The calendar popover: closed (null), picking the comparison ("compare",
 * opened from "compared to a date…") or opening a day ("open", from the date
 * line), and the control that opened it, where focus goes back.
 */
let calMode = null;
let calOpener = null;

/** This browser's own id, so the daemon can tell its visits from another device's. Nothing about the reader. */
function deviceId() {
  let id = stored(DEVICE_KEY);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    id = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    store(DEVICE_KEY, id);
  }
  return id;
}
let polling = null;

/* ---------- small storage, never required ---------- */

function stored(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private browsing: it just will not be remembered */
  }
}

function readFormat() {
  const saved = stored(FORMAT_KEY);
  return FORMATS.includes(saved) ? saved : "drudge";
}

/* ---------- token, shared with the dashboard ---------- */

function askForToken() {
  if (!ui.dialog || ui.dialog.open) return;
  ui.input.value = "";
  ui.dialog.showModal();
}

if (ui.form) {
  ui.form.addEventListener("submit", () => {
    const value = ui.input.value.trim();
    if (!value) return;
    store(TOKEN_KEY, value);
    void load();
  });
  ui.cancel.addEventListener("click", () => ui.dialog.close());
}

async function api(path, method = "GET", body = undefined) {
  // The hosted mirror (M34) answers the same paths from Firestore, behind its own sign-in.
  if (globalThis.frontPageBackend) return globalThis.frontPageBackend(path, method, body);
  const token = stored(TOKEN_KEY);
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  headers["x-onebrowser-device"] = deviceId();
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    cache: "no-store",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status === 401) {
    const error = new Error("unauthorized");
    error.unauthorized = true;
    throw error;
  }
  return response;
}

/* ---------- building, as text only ---------- */

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

/**
 * A link to a story, or its words alone when the address is not one to follow.
 * In the onebrowser modes, through /via on this page's own origin (the reader
 * view adds `view=reader`), so the device never contacts the publisher and the
 * daemon picks the profile; a source that must stay direct (YouTube's watch
 * pages: `throughVia` false) links to the publisher in every mode.
 */
function story(url, words, source) {
  let ok = false;
  try {
    const parsed = new URL(url);
    ok = parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    ok = false;
  }
  if (!ok) return el("span", {}, words);
  const through = openMode !== "direct" && source && source.throughVia === true;
  const href = through ? `/via?url=${encodeURIComponent(url)}${VIA_VIEW[openMode] ?? ""}` : url;
  return el("a", { href, target: "_blank", rel: "noopener noreferrer" }, words);
}

function time(iso) {
  if (!iso) return "";
  const at = new Date(iso);
  return at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function longDay(day) {
  return new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

/* ---------- "New compared to" ---------- */

function shortDay(day) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
}

function renderCompare() {
  const select = ui.compare;
  for (const option of [...select.options]) if (/^\d{4}-/.test(option.value)) option.remove();
  if (/^\d{4}-\d{2}-\d{2}$/.test(compare)) {
    select.insertBefore(el("option", { value: compare }, `compared to ${shortDay(compare)}`), select.querySelector('option[value="pick"]'));
  }
  select.value = calMode === "compare" ? "pick" : compare;
}

/** The run's default hour, for a daemon too old to say when its next run is. */
function nextFiveLocal(now = new Date()) {
  const at = new Date(now);
  at.setHours(5, 0, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at.toISOString();
}

/** A picked date lasts until the next daily run; then the comparison is yesterday again. */
function lapseCompare(now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(compare)) return;
  const until = Date.parse(stored(pageKey(COMPARE_UNTIL_KEY)));
  if (Number.isFinite(until) && now < until) return;
  compare = "yesterday";
  store(pageKey(COMPARE_KEY), compare);
  store(pageKey(COMPARE_UNTIL_KEY), "");
}

ui.compare.addEventListener("change", () => {
  if (ui.compare.value === "pick") {
    openCalendar("compare", ui.compare);
    return;
  }
  closeCalendar();
  compare = ui.compare.value;
  store(pageKey(COMPARE_KEY), compare);
  store(pageKey(COMPARE_UNTIL_KEY), "");
  void load();
});

/* ---------- "New only" ---------- */

/** A source can be filtered to what is new only when it has an earlier read to compare with. */
function comparable(source) {
  return source.newSinceYesterday !== null && source.newSinceYesterday !== undefined;
}

/**
 * A narrative paragraph as sentences: plain text is split after . ! or ? and a
 * space; a story's linked words stay inside the sentence they sit in.
 */
function sentencesOf(paragraph) {
  const sentences = [];
  let current = [];
  for (const segment of paragraph) {
    if ("n" in segment) {
      current.push(segment);
      continue;
    }
    const pieces = segment.text.split(/(?<=[.!?]["\u201d\u2019)]?)\s+/);
    pieces.forEach((piece, index) => {
      if (piece) current.push({ text: piece });
      if (index < pieces.length - 1 && current.length) {
        sentences.push(current);
        current = [];
      }
    });
  }
  if (current.length) sentences.push(current);
  return sentences;
}

/** The narrative's sentences that hold a new story, paragraph breaks kept. */
function newSentences(paragraphs) {
  const out = [];
  for (const paragraph of paragraphs) {
    const kept = sentencesOf(paragraph).filter((sentence) => sentence.some((segment) => segment.fresh === true));
    if (kept.length === 0) continue;
    out.push(kept.flatMap((sentence, index) => (index === 0 ? sentence : [{ text: " " }, ...sentence])));
  }
  return out;
}

/** The unsorted sources shown whole, until the page is loaded again: a run's poll redraws the page. */
const plainWhole = new Set();

/** The source as "New only" shows it: the new stories alone, each format keeping its shape. */
function filtered(source) {
  if (!newOnly || !comparable(source)) return source;
  const fresh = (item) => item.fresh === true;
  return {
    ...source,
    articles: source.articles.filter(fresh),
    drudge: {
      splash: source.drudge.splash.filter(fresh),
      rows: source.drudge.rows.map((row) => row.filter(fresh)).filter((row) => row.length > 0),
      singles: source.drudge.singles.filter(fresh),
    },
    narrative: newSentences(source.narrative || []),
  };
}

/**
 * How long the comparison spans, for "67 new over the past 24 hours": from the
 * reference (the compared read, or the visit) to this source's own read. Whole
 * hours below 48, days to one decimal from 48 on. Empty when either end is unknown.
 */
function spanOf(source) {
  const from = Date.parse(source.referenceAt || "");
  const to = Date.parse(source.readAt || "");
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return "";
  const hours = (to - from) / 3_600_000;
  if (hours < 48) {
    const whole = Math.round(hours);
    return `the past ${whole} ${whole === 1 ? "hour" : "hours"}`;
  }
  return `the past ${(hours / 24).toFixed(1)} days`;
}

/** "67 new over the past 24 hours", or "67 new" when the span cannot be measured. */
function newOver(source, count) {
  const span = spanOf(source);
  return span ? `${count} new over ${span}` : `${count} new`;
}

function header(source) {
  // "29 stories · read 11:57 · 12 new since yesterday"
  const parts = [];
  if (source.plain) {
    // "52 headlines · read 05:03 · 12 new over the past 24 hours", or under New only "12 new of 52 over …".
    const { links } = source.plain;
    const fresh = links.filter((link) => link.fresh === true).length;
    const known = links.some((link) => link.fresh !== null);
    const span = spanOf(source.plain);
    parts.push(known && newOnly ? `${fresh} new of ${links.length}${span ? ` over ${span}` : ""}` : `${links.length} ${links.length === 1 ? "headline" : "headlines"}`, `read ${time(source.plain.readAt)}`);
    if (known && !newOnly) parts.push(newOver(source.plain, fresh));
  } else if (source.state === "running") parts.push("being read now");
  else if (source.state === "ok" && newOnly && comparable(source)) {
    // "12 new of 29 over the past 24 hours · read 05:03": the dropdown says what it is compared with.
    const span = spanOf(source);
    parts.push(`${source.newSinceYesterday} new of ${source.stories}${span ? ` over ${span}` : ""}`, `read ${time(source.readAt)}`);
  } else if (source.state === "ok" && format === "narrative") {
    // "12 of 29 stories woven · read 05:03"
    parts.push(`${source.woven ?? 0} of ${source.stories} ${source.stories === 1 ? "story" : "stories"} woven`, `read ${time(source.readAt)}`);
  } else if (source.state === "ok" && format === "drudge") {
    // "17 of 81 stories curated · read 05:09 · 3 new over the past 9 hours": the Drudge page runs a
    // selection, counted as the narrative's "woven" is, out of the per-article list.
    const curated = new Set([...source.drudge.splash, ...source.drudge.rows.flat(), ...source.drudge.singles].map((item) => item.url)).size;
    parts.push(`${curated} of ${source.stories} ${source.stories === 1 ? "story" : "stories"} curated`, `read ${time(source.readAt)}`);
    if (source.newSinceYesterday !== null && source.newSinceYesterday !== undefined) parts.push(newOver(source, source.newSinceYesterday));
  } else if (source.state === "ok" && format === "articles" && source.storyLinks) {
    // "165 of 192 stories · read 05:03": the list answers for the whole page, so it says how much of it.
    parts.push(`${source.stories} of ${source.storyLinks} ${source.storyLinks === 1 ? "story" : "stories"}`, `read ${time(source.readAt)}`);
    if (source.newSinceYesterday !== null && source.newSinceYesterday !== undefined) {
      parts.push(newOver(source, source.newSinceYesterday));
    }
  } else if (source.state === "ok") {
    parts.push(`${source.stories} ${source.stories === 1 ? "story" : "stories"}`, `read ${time(source.readAt)}`);
    if (source.newSinceYesterday !== null && source.newSinceYesterday !== undefined) {
      parts.push(newOver(source, source.newSinceYesterday));
    }
  }
  const read = parts.join(" · ");
  // The whole row folds and opens the section; the button in the heading is the control a keyboard and a screen reader use.
  const open = !collapsed.has(source.id);
  const toggle = el("button", { type: "button", class: "source-toggle", "aria-expanded": String(open), "aria-controls": `body-${source.id}` }, source.label);
  const head = el("div", { class: "source-head" }, el("h2", {}, toggle), read ? el("span", { class: "read" }, read) : null, el("span", { class: "disclosure", "aria-hidden": "true" }, "▾"));
  // The state now, not as it was drawn: folding happens in place, without a redraw.
  head.addEventListener("click", () => setCollapsed([source.id], !collapsed.has(source.id)));
  return head;
}

/* ---------- folding a source to its heading ---------- */

function readCollapsed() {
  try {
    const ids = JSON.parse(stored(pageKey(COLLAPSED_KEY)) || "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** Fold (or open) these sources, in place: no redraw, so nothing else on the page moves but the section itself. */
function setCollapsed(ids, fold) {
  for (const id of ids) {
    if (fold) collapsed.add(id);
    else collapsed.delete(id);
    const section = document.getElementById(`source-${id}`);
    if (!section) continue;
    section.classList.toggle("collapsed", fold);
    const body = section.querySelector(".source-body");
    if (body) body.hidden = fold;
    const toggle = section.querySelector(".source-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", String(!fold));
  }
  store(pageKey(COLLAPSED_KEY), JSON.stringify([...collapsed]));
  renderFoldAll();
}

/**
 * The caret beside Arrange sources: pointing down while any section is open,
 * right when every one is folded, as each section's own mark does; its label
 * says what a press will do.
 */
function renderFoldAll() {
  const ids = page ? page.sources.map((s) => s.id) : [];
  const allFolded = ids.length > 0 && ids.every((id) => collapsed.has(id));
  ui.foldAll.dataset.folded = String(allFolded);
  ui.foldAll.setAttribute("aria-label", allFolded ? "Expand all sources" : "Collapse all sources");
}

function unread(source) {
  if (source.plain) return plainWords(source);
  if (source.state === "ok" || source.state === "running") return null;
  // The run is told every two seconds, the page only when a source is done.
  if (page.sorter && coming.get(source.id) === "running") return el("p", { class: "unread" }, "being read now");
  if (page.sorter && coming.get(source.id) === "pending") {
    return el("p", { class: "unread" }, `still coming${source.outputDay ? ` — showing ${longDay(source.outputDay)}` : ""}`);
  }
  // Card NR1: a reason that is itself a sentence about the site ("This site doesn't let …", "This site refused …") stands alone, with no "not read …" before it.
  // Card PA1: so does one that says the page was read and not sorted.
  const sentence = typeof source.reason === "string" && /^(This site |not sorted today: )/.test(source.reason);
  const why = sentence ? source.reason : source.state === "not_read" ? (source.reason && source.reason !== "not read yet today" ? `not read here: ${source.reason}` : "not read yet today") : `not read today: ${source.reason || source.state}`;
  const shown = source.outputDay
    ? ` — showing ${longDay(source.outputDay)}${source.readAt ? `, read ${time(source.readAt)}` : ""}`
    : " — nothing has been read from it yet";
  return el("p", { class: "unread" }, el("strong", {}, why), shown);
}

/** What stands over a source's own headlines, and what the last try came to where that isn't their own wish. */
function plainWords(source) {
  const reason = ["ok", "running", "not_read"].includes(source.state) ? "" : String(source.reason || "").replace(/^not sorted today: /, "");
  const last = reason && reason !== "you asked for the headlines unsorted" ? ` Last try: ${reason}` : "";
  return el("p", { class: "unread" }, `Not sorted${page.readOnly ? "" : " yet"}: these are the site's own headlines, in its order.${last}`);
}

/** A source nobody sorted: its site's headlines as the site has them, one below the other in every format, the first forty and the rest at a press. */
function plainOf(source) {
  const known = source.plain.links.some((link) => link.fresh !== null);
  const links = newOnly && known ? source.plain.links.filter((link) => link.fresh === true) : source.plain.links;
  if (links.length === 0) return [el("p", { class: "quiet" }, "nothing new since the last read")];
  const listOf = (shown) => el("ol", { class: "articles plain" }, ...shown.map((link) => el("li", {}, story(link.url, link.text, source))));
  const parts = [];
  if (newOnly && !known) parts.push(el("p", { class: "quiet" }, nothingToCompare()));
  if (links.length <= PLAIN_FIRST || plainWhole.has(source.id)) return [...parts, listOf(links)];
  const list = listOf(links.slice(0, PLAIN_FIRST));
  const more = el("button", { type: "button", class: "plain-more" }, `Show all ${links.length}`);
  more.addEventListener("click", () => {
    plainWhole.add(source.id);
    const whole = listOf(links);
    list.replaceWith(whole);
    more.remove();
    // The button is gone, so a keyboard goes on at the first headline it brought.
    whole.children[PLAIN_FIRST].querySelector("a")?.focus();
  });
  return [...parts, list, more];
}

const nothingToCompare = () => (page.reference && page.reference.kind === "last-visit" ? "no earlier visit to compare" : "no earlier read to compare");

/**
 * The Drudge format, as drudgereport.com lays it out and bitsin adapts it
 * (frontend/src/components/DrudgePage.tsx): the splash centred above the fold,
 * the first in red, then everything else in three columns split by thirds, left
 * to right. Three columns at every width, as Drudge does; the phone fits by
 * type size, not by collapsing. A headline that is not in capitals ends "...",
 * bitsin's DrudgeLink convention.
 */
const RANK_ORDER = { caps: 0, title: 1, lower: 2 };

function drudgeLink(item, options = {}) {
  const caps = options.caps || item.rank === "caps";
  const node = story(item.url, caps ? item.headline : `${item.headline}...`, options.source);
  node.classList.add("dg-link");
  if (caps) node.classList.add("dg-caps");
  if (options.red) node.classList.add("dg-red");
  return node;
}

function drudgeOf(source) {
  const box = el("div", { class: "dg" });
  const splash = source.drudge.splash;
  if (splash.length) {
    box.append(
      el(
        "div",
        { class: "dg-splash" },
        ...splash.map((item, index) =>
          el("div", { class: index === 0 ? "dg-splash-item dg-splash-top" : "dg-splash-item" }, drudgeLink(item, { caps: true, red: index === 0, source })),
        ),
      ),
    );
  }
  // Below the fold: the rows' items in order, then the singles by rank, kept in order within a rank.
  const singles = source.drudge.singles
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (RANK_ORDER[a.item.rank] ?? 1) - (RANK_ORDER[b.item.rank] ?? 1) || a.index - b.index)
    .map(({ item }) => item);
  const below = [...source.drudge.rows.flat(), ...singles];
  if (below.length) {
    const third = Math.ceil(below.length / 3);
    const columns = [below.slice(0, third), below.slice(third, third * 2), below.slice(third * 2)];
    box.append(
      el(
        "div",
        { class: "dg-grid" },
        ...columns.map((items, index) =>
          el("div", { class: index === 1 ? "dg-col dg-col-center" : "dg-col" }, ...items.map((item) => el("div", { class: "dg-item" }, drudgeLink(item, { source })))),
        ),
      ),
    );
  }
  return box;
}

/* ---------- the one page ---------- */

/**
 * The one page (the owner, 24 November 2026): the Drudge view as a single
 * page chosen across every source, in place of a Drudge page per source. The
 * daemon's model ranks more than a page; the page shows the first `pageSize`
 * that pass the reader's filters, so "New only" narrows the same ranking and
 * fills from further down it.
 */
function hasOnePage() {
  const one = page && page.onePage;
  return Boolean(one && (one.splash.length > 0 || one.picks.length > 0));
}

/**
 * What the one page shows now: its own page — the splash and the first picks,
 * a page's worth, with at least one headline of every source (the owner, 24
 * November 2026: a source missing from the page gets its best-ranked headline in
 * place of the lowest-ranked of a source with more than one) — and under New
 * only, that page's new headlines alone. No refill from further down the
 * ranking: "keep it simple" (the owner, same day).
 */
function onePageShown(one) {
  const splash = one.splash;
  const room = Math.max(0, (one.pageSize || 40) - splash.length);
  const ranked = one.picks;
  const below = ranked.slice(0, room);
  const count = new Map();
  for (const item of [...splash, ...below]) count.set(item.source, (count.get(item.source) || 0) + 1);
  for (const source of one.sources || []) {
    if (count.has(source)) continue;
    const candidate = ranked.slice(room).find((item) => item.source === source);
    if (!candidate) continue;
    let out = -1;
    for (let i = below.length - 1; i >= 0; i--) {
      if ((count.get(below[i].source) || 0) > 1) {
        out = i;
        break;
      }
    }
    if (out < 0) break;
    count.set(below[out].source, count.get(below[out].source) - 1);
    below.splice(out, 1);
    below.push(candidate);
    count.set(source, 1);
  }
  const order = new Map(ranked.map((item, index) => [item, index]));
  below.sort((a, b) => order.get(a) - order.get(b));
  if (!newOnly) return { splash, below };
  const fresh = (item) => item.fresh === true;
  return { splash: splash.filter(fresh), below: below.filter(fresh) };
}

function onePageHeader(one, shown) {
  const count = shown.splash.length + shown.below.length;
  const fromSources = `${one.sources.length} ${one.sources.length === 1 ? "source" : "sources"}`;
  const parts = [];
  // Out of the day's whole pool, New only or not: the filter changes the count, never what it is counted against.
  parts.push(`${count} of ${one.pool} ${one.pool === 1 ? "story" : "stories"} from ${fromSources}`);
  parts.push(one.making ? "being made again" : `made ${time(one.generatedAt)}`);
  const taste = one.taste || {};
  parts.push(taste.of ? `weighed against ${taste.sampled} of ${taste.of} saved articles${taste.sample ? " (a sample, sent here by another machine)" : ""}` : "no saved articles to weigh against");
  return parts.join(" · ");
}

/* ---------- the one page's pop-up ---------- */

/**
 * Each headline's publication, its own words and why it is on the page, in a
 * pop-up rather than a line under it, so the page holds more (the owner, 24
 * November 2026). A mouse opens it by hovering, a keyboard by focusing; a
 * finger by a long press, which on Android Chrome fires `contextmenu`: the
 * pop-up takes the place of Chrome's link menu there. A mouse's right-click
 * keeps the browser's menu. A tap still opens the story.
 */
const TOUCH_MENU_MS = 2_000;
let popupFor = null;

function popupBox() {
  let box = document.getElementById("op-popup");
  if (!box) {
    box = el("div", { id: "op-popup", class: "op-popup", role: "tooltip" });
    box.hidden = true;
    document.body.append(box);
  }
  return box;
}

function showPopup(link, item) {
  const box = popupBox();
  box.replaceChildren(
    el("div", { class: "op-label" }, item.label),
    el("div", { class: "op-own" }, item.text),
    item.why ? el("div", { class: "op-why" }, item.why) : null,
  );
  box.hidden = false;
  const at = link.getBoundingClientRect();
  const width = document.documentElement.clientWidth || window.innerWidth;
  const left = Math.max(8, Math.min(at.left, width - box.offsetWidth - 8));
  box.style.left = `${left + window.scrollX}px`;
  box.style.top = `${at.bottom + window.scrollY + 6}px`;
  if (popupFor && popupFor !== link) popupFor.removeAttribute("aria-describedby");
  popupFor = link;
  link.setAttribute("aria-describedby", "op-popup");
}

function hidePopup() {
  const box = document.getElementById("op-popup");
  if (box) box.hidden = true;
  if (popupFor) popupFor.removeAttribute("aria-describedby");
  popupFor = null;
}

function withPopup(link, item) {
  link.classList.add("op-link");
  link.addEventListener("mouseenter", () => showPopup(link, item));
  link.addEventListener("mouseleave", hidePopup);
  link.addEventListener("focus", () => showPopup(link, item));
  link.addEventListener("blur", hidePopup);
  // This link's own last touch (rvF3): a touch on one headline never takes the menu from a right-click on another.
  let touchedAt = 0;
  link.addEventListener("touchstart", () => (touchedAt = Date.now()), { passive: true });
  link.addEventListener("contextmenu", (event) => {
    if (Date.now() - touchedAt > TOUCH_MENU_MS) return;
    event.preventDefault();
    showPopup(link, item);
  });
  return link;
}

// A touch elsewhere, or a scroll, puts the pop-up away.
document.addEventListener(
  "touchstart",
  (event) => {
    if (popupFor && !popupFor.contains(event.target)) hidePopup();
  },
  { passive: true },
);
window.addEventListener("scroll", () => popupFor && hidePopup(), { passive: true });
// Escape puts it away too (rvF3).
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && popupFor) hidePopup();
});

function onePageOf(one) {
  const shown = onePageShown(one);
  const via = (item) => ({ throughVia: item.throughVia });
  const box = el("div", { class: "dg" });
  if (shown.splash.length) {
    box.append(
      el(
        "div",
        { class: "dg-splash" },
        ...shown.splash.map((item, index) => {
          const link = withPopup(drudgeLink(item, { caps: true, red: index === 0, source: via(item) }), item);
          return el("div", { class: index === 0 ? "dg-splash-item dg-splash-top" : "dg-splash-item" }, link);
        }),
      ),
    );
  }
  // Below the fold as each source's Drudge page orders it: by rank, the model's order kept within a rank.
  const below = shown.below
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (RANK_ORDER[a.item.rank] ?? 1) - (RANK_ORDER[b.item.rank] ?? 1) || a.index - b.index)
    .map(({ item }) => item);
  if (below.length) {
    const third = Math.ceil(below.length / 3);
    const columns = [below.slice(0, third), below.slice(third, third * 2), below.slice(third * 2)];
    box.append(
      el(
        "div",
        { class: "dg-grid" },
        ...columns.map((items, index) =>
          el(
            "div",
            { class: index === 1 ? "dg-col dg-col-center" : "dg-col" },
            ...items.map((item) => {
              return el("div", { class: "dg-item" }, withPopup(drudgeLink(item, { source: via(item) }), item));
            }),
          ),
        ),
      ),
    );
  }
  return { box, shown };
}

function renderOnePage() {
  const one = page.onePage;
  const { box, shown } = onePageOf(one);
  const head = el("div", { class: "source-head" }, el("h2", {}, "One page"), el("span", { class: "read" }, onePageHeader(one, shown)));
  const body = el("div", { class: "source-body", id: "body-one-page" });
  const labels = new Map(page.sources.map((source) => [source.id, source.label]));
  // Those read and not sorted stand below it with their own headlines.
  const unsorted = new Set(page.sources.filter((source) => source.plain).map((source) => source.id));
  const named = (ids) => ids.map((id) => labels.get(id) || id).join(", ");
  const missing = (one.missing || []).filter((id) => !unsorted.has(id));
  const below = (one.missing || []).filter((id) => unsorted.has(id));
  if (missing.length) body.append(el("p", { class: "quiet" }, `Not in it, not read today: ${named(missing)}`));
  if (below.length) body.append(el("p", { class: "quiet" }, `Not in it, not sorted yet: ${named(below)}. ${below.length > 1 ? "Their" : "Its"} own headlines are below.`));
  if (shown.splash.length + shown.below.length === 0) body.append(el("p", { class: "quiet" }, newOnly ? "nothing new since the last read" : "nothing on it"));
  else body.append(box);
  ui.sources.append(el("section", { class: "source one-page", id: "source-one-page", "data-state": "ok" }, head, body));
}

/**
 * The narrative: "what is this publication writing about now?" in a few
 * paragraphs, each story's words a link. The model's words and the page's go in
 * as text; only a segment the daemon found an address for is a link.
 */
function narrativeOf(source) {
  return el(
    "div",
    { class: "narrative" },
    ...(source.narrative || []).map((paragraph) =>
      el("p", {}, ...paragraph.map((segment) => (segment.url ? story(segment.url, segment.text, source) : segment.text))),
    ),
  );
}

function articlesOf(source) {
  return el(
    "ol",
    { class: "articles" },
    // A line only when the page gave the story more than its headline; otherwise the headline alone.
    ...source.articles.map((item) => el("li", {}, story(item.url, item.text, source), item.line ? el("p", {}, item.line) : null)),
  );
}

/* ---------- the source stack: the owner's order ---------- */

function savedOrder() {
  try {
    const order = JSON.parse(stored(pageKey(ORDER_KEY)) || "[]");
    return Array.isArray(order) ? order : [];
  } catch {
    return [];
  }
}

/** The page's sources in an order: the named ones first, the rest as they were. */
function ordered(sources, order) {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const first = order.filter((id) => byId.has(id)).map((id) => byId.get(id));
  return [...first, ...sources.filter((s) => !order.includes(s.id))];
}

/** Keep a new order here and in the daemon; if the daemon cannot be reached, keep it here until it can. */
async function commitOrder(order) {
  store(pageKey(ORDER_KEY), JSON.stringify(order));
  store(pageKey(ORDER_PENDING_KEY), "1");
  if (page) page.sources = ordered(page.sources, order);
  render();
  try {
    const response = await api(`${apiBase()}/order`, "PUT", { order });
    if (response.ok) store(pageKey(ORDER_PENDING_KEY), "0");
  } catch {
    /* offline: the order stays pending and is sent on the next load */
  }
}

function stackIds() {
  return [...ui.stack.querySelectorAll("li")].map((li) => li.dataset.id);
}

function renderStack() {
  ui.stack.replaceChildren();
  if (!page) return;
  for (const source of page.sources) {
    const handle = el("button", { type: "button", class: "handle", "aria-label": `Move ${source.label}`, "aria-roledescription": "drag handle" }, "\u2807\u2807");
    const item = el("li", { "data-id": source.id }, handle, el("span", { class: "stack-label" }, source.label));
    handle.addEventListener("keydown", (event) => {
      const ids = stackIds();
      const at = ids.indexOf(source.id);
      const to = event.key === "ArrowUp" ? at - 1 : event.key === "ArrowDown" ? at + 1 : -1;
      if (to < 0 || to >= ids.length || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      ids.splice(to, 0, ids.splice(at, 1)[0]);
      void commitOrder(ids).then(() => ui.stack.querySelector(`li[data-id="${source.id}"] .handle`)?.focus());
    });
    handle.addEventListener("pointerdown", (event) => startDrag(event, item));
    ui.stack.append(item);
  }
}

/**
 * Dragging a handle. A mouse or pen drags at once; a finger must hold the
 * handle for HOLD_MS first, and moving before then is a scroll, not a drag —
 * Android Chrome's own long-press convention.
 */
function startDrag(event, item) {
  const touch = event.pointerType === "touch";
  const startY = event.clientY;
  let dragging = !touch;
  let timer = null;
  if (touch) {
    timer = setTimeout(() => {
      dragging = true;
      item.classList.add("dragging");
      navigator.vibrate?.(10);
    }, HOLD_MS);
  } else {
    item.classList.add("dragging");
  }
  const move = (moveEvent) => {
    if (!dragging) {
      if (Math.abs(moveEvent.clientY - startY) > 8) end(false);
      return;
    }
    moveEvent.preventDefault?.();
    const others = [...ui.stack.querySelectorAll("li")].filter((li) => li !== item);
    const before = others.find((li) => {
      const rect = li.getBoundingClientRect();
      return moveEvent.clientY < rect.top + rect.height / 2;
    });
    if (before) ui.stack.insertBefore(item, before);
    else ui.stack.append(item);
  };
  const end = (commit = true) => {
    clearTimeout(timer);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    item.classList.remove("dragging");
    if (commit && dragging) void commitOrder(stackIds());
  };
  const up = () => end(true);
  const cancel = () => end(false);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
}

/* ---------- the archive's calendar ---------- */

function addDays(day, n) {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
}

function weekday(day) {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

function dayLabel(day) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
}

/** Shade level 0-4 for a day, by fifths of the year's busiest. */
function level(entry, max) {
  const value = entry ? entry[shade] : 0;
  if (!value || !max) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4)));
}

function renderCalendar() {
  if (!calendar) return;
  const today = calendar.today;
  const byDay = new Map(calendar.days.map((d) => [d.day, d]));
  const max = Math.max(0, ...calendar.days.map((d) => d[shade]));
  if (!calEnd) calEnd = today;
  // The window: whole weeks, Sunday to Saturday, the last one holding calEnd.
  const lastSunday = addDays(calEnd, -weekday(calEnd));
  const firstSunday = addDays(lastSunday, -7 * (WEEKS - 1));
  ui.calRange.textContent = `${firstSunday} – ${addDays(lastSunday, 6)}`;
  ui.calNext.disabled = addDays(lastSunday, 6) >= today;

  const focusDay = viewDay ?? today;
  ui.calGrid.replaceChildren();
  for (let week = 0; week < WEEKS; week++) {
    for (let d = 0; d < 7; d++) {
      const day = addDays(firstSunday, week * 7 + d);
      const entry = byDay.get(day);
      const cell = el("button", { type: "button", role: "gridcell", "data-day": day }, String(Number(day.slice(8))));
      if (day > today) {
        cell.disabled = true;
      } else {
        const l = level(entry, max);
        if (l) cell.classList.add(`l${l}`);
        cell.setAttribute("aria-label", `${dayLabel(day)}: ${entry ? `${entry.stories} stories, ${entry.new} new` : "no sorted stories"}`);
      }
      if (day === today) cell.classList.add("today");
      if (day === (viewDay ?? today)) cell.classList.add("shown");
      cell.tabIndex = day === focusDay ? 0 : -1;
      ui.calGrid.append(cell);
    }
  }
  if (!ui.calGrid.querySelector('[tabindex="0"]')) {
    const first = ui.calGrid.querySelector("button:not(:disabled)");
    if (first) first.tabIndex = 0;
  }

  // The year strip: every day of the year, shaded the same way, no targets.
  ui.calYear.replaceChildren();
  const yearStart = addDays(addDays(today, -weekday(today)), -7 * 52);
  for (let i = 0; i < 53 * 7; i++) {
    const day = addDays(yearStart, i);
    const cell = el("span", {});
    if (day <= today) {
      const l = level(byDay.get(day), max);
      if (l) cell.className = `l${l}`;
    }
    ui.calYear.append(cell);
  }
  ui.shadeStories.setAttribute("aria-pressed", String(shade === "stories"));
  ui.shadeNew.setAttribute("aria-pressed", String(shade === "new"));
}

/** The daemon writes into this page which optional parts are set up (card NU3). Without the line, as in the hosted mirror, it asks. */
const partsStamp = document.querySelector('meta[name="onebrowser-parts"]');
const frontNotSetUp = () => pageId === "front" && !!partsStamp && !partsStamp.content.split(" ").includes("front");
const NOT_CONFIGURED = "The front page is not configured: there is no front_page block in the daemon's config.";

async function loadCalendar() {
  if (frontNotSetUp()) return;
  try {
    const response = await api(`${apiBase()}/calendar`);
    if (!response.ok) return;
    calendar = await response.json();
    renderCalendar();
  } catch {
    /* the page still works without it */
  }
}

async function openDay(day) {
  viewDay = calendar && day === calendar.today ? null : day;
  await load();
}

ui.calGrid.addEventListener("click", (event) => {
  const cell = event.target.closest("button[data-day]");
  if (!cell || cell.disabled) return;
  if (calMode === "compare") {
    const shownDay = viewDay ?? (calendar && calendar.today);
    if (cell.dataset.day >= shownDay) {
      ui.calMode.textContent = "Pick a day before the one shown.";
      return;
    }
    compare = cell.dataset.day;
    store(pageKey(COMPARE_KEY), compare);
    store(pageKey(COMPARE_UNTIL_KEY), (page && page.nextRunAt) || nextFiveLocal());
    closeCalendar();
    void load();
    return;
  }
  closeCalendar();
  void openDay(cell.dataset.day);
});

/* ---------- the calendar as a popover ---------- */

/** Under the control that opened it, inside the masthead, never past either gutter. */
function placeCalendar() {
  if (!calOpener) return;
  const head = ui.calendar.offsetParent || document.body;
  const box = head.getBoundingClientRect();
  const at = calOpener.getBoundingClientRect();
  const width = ui.calendar.offsetWidth;
  ui.calendar.style.top = `${Math.round(at.bottom - box.top + 4)}px`;
  ui.calendar.style.left = `${Math.round(Math.max(0, Math.min(at.left - box.left, box.width - width)))}px`;
}

function openCalendar(mode, opener) {
  calMode = mode;
  calOpener = opener;
  ui.calMode.textContent = mode === "compare" ? "Pick a day to compare with." : "Open a day, read-only.";
  ui.calendar.hidden = false;
  ui.dateline.setAttribute("aria-expanded", String(mode === "open"));
  renderCalendar();
  renderCompare();
  placeCalendar();
  const focus = ui.calGrid.querySelector('button[tabindex="0"]');
  if (focus) focus.focus();
}

/** Closed unchanged: a comparison not picked leaves the select as it was. */
function closeCalendar({ refocus = false } = {}) {
  if (!calMode) return;
  const opener = calOpener;
  calMode = null;
  calOpener = null;
  ui.calendar.hidden = true;
  ui.dateline.setAttribute("aria-expanded", "false");
  renderCompare();
  if (refocus && opener) opener.focus();
}

ui.dateline.addEventListener("click", () => {
  if (calMode === "open") closeCalendar();
  else {
    closeCalendar();
    openCalendar("open", ui.dateline);
  }
});
ui.calClose.addEventListener("click", () => closeCalendar({ refocus: true }));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && calMode) {
    event.preventDefault();
    closeCalendar({ refocus: true });
  }
});
// pointerdown, not click: a day's click redraws the grid, and its button is gone by the time a click bubbles here.
document.addEventListener("pointerdown", (event) => {
  if (!calMode || ui.calendar.contains(event.target) || (calOpener && calOpener.contains(event.target))) return;
  closeCalendar();
});
window.addEventListener("resize", placeCalendar);

ui.calGrid.addEventListener("keydown", (event) => {
  const cell = event.target.closest("button[data-day]");
  if (!cell || !calendar) return;
  const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
  if (step === undefined) return;
  event.preventDefault();
  const target = addDays(cell.dataset.day, step);
  if (target > calendar.today) return;
  // Moving off the window pages it.
  const lastSunday = addDays(calEnd, -weekday(calEnd));
  const firstSunday = addDays(lastSunday, -7 * (WEEKS - 1));
  if (target < firstSunday || target > addDays(lastSunday, 6)) calEnd = target;
  renderCalendar();
  for (const b of ui.calGrid.querySelectorAll("button")) b.tabIndex = -1;
  const next = ui.calGrid.querySelector(`button[data-day="${target}"]`);
  if (next) {
    next.tabIndex = 0;
    next.focus();
  }
});

ui.calPrev.addEventListener("click", () => {
  calEnd = addDays(calEnd ?? calendar.today, -7 * WEEKS);
  renderCalendar();
});
ui.calNext.addEventListener("click", () => {
  const later = addDays(calEnd ?? calendar.today, 7 * WEEKS);
  calEnd = later > calendar.today ? calendar.today : later;
  renderCalendar();
});
for (const [button, value] of [
  [ui.shadeStories, "stories"],
  [ui.shadeNew, "new"],
]) {
  button.addEventListener("click", () => {
    shade = value;
    store(SHADE_KEY, value);
    renderCalendar();
  });
}
ui.backToday.addEventListener("click", () => {
  viewDay = null;
  void load();
});

function render() {
  // The links are about to go: a pop-up open over one would outlive it (rvF3; a run's poll redraws every 2 s).
  hidePopup();
  ui.sources.replaceChildren();
  if (!page) return;
  ui.dateline.textContent = longDay(page.day);
  // The archive's day view: its day in the header, a way back, and nothing that would change it.
  ui.archive.hidden = !page.readOnly;
  ui.archiveDay.textContent = page.readOnly ? `Archive: ${longDay(page.day)}` : "";
  ui.refresh.disabled = Boolean(page.readOnly) || polling !== null;
  document.getElementById("stack-box").hidden = Boolean(page.readOnly);
  renderStack();
  renderFoldAll();
  renderCalendar();
  renderCompare();
  // The Drudge view is the one page, when the day has one; each source's own otherwise.
  const onePage = format === "drudge" && hasOnePage();
  if (onePage) renderOnePage();
  for (const source of onePage ? page.sources.filter((one) => one.plain) : page.sources) {
    const fold = collapsed.has(source.id);
    const body = el("div", { class: "source-body", id: `body-${source.id}` }, unread(source));
    body.hidden = fold;
    const section = el("section", { class: `source${fold ? " collapsed" : ""}`, id: `source-${source.id}`, "data-state": source.state }, header(source), body);
    // An earlier day's sorted stories don't stand in for today's own headlines.
    if (source.plain) {
      body.append(...plainOf(source));
      ui.sources.append(section);
      continue;
    }
    const hasOutput = source.articles.length > 0 || source.drudge.splash.length > 0;
    if (hasOutput && newOnly && !comparable(source)) body.append(el("p", { class: "quiet" }, nothingToCompare()));
    const shown = filtered(source);
    if (hasOutput && newOnly && comparable(source) && shown.articles.length === 0) {
      body.append(el("p", { class: "quiet" }, "nothing new since the last read"));
    } else if (hasOutput) {
      if (format === "drudge") body.append(drudgeOf(shown));
      else if (format === "narrative") body.append(narrativeOf(shown));
      else body.append(articlesOf(shown));
    }
    ui.sources.append(section);
  }
  // The Drudge look is the page's, while that format is shown; per article keeps the serif column.
  document.body.classList.toggle("dg-page", format === "drudge");
  ui.drudge.setAttribute("aria-pressed", String(format === "drudge"));
  ui.articles.setAttribute("aria-pressed", String(format === "articles"));
  ui.narrative.setAttribute("aria-pressed", String(format === "narrative"));
  ui.newOnly.setAttribute("aria-pressed", String(newOnly));
  if (ui.openMode) {
    for (const button of ui.openMode.querySelectorAll("button[data-open]")) button.setAttribute("aria-pressed", String(button.dataset.open === openMode));
  }
}

function note(text) {
  ui.note.hidden = !text;
  ui.note.textContent = text || "";
}

/* ---------- who sorts the stories (card NU8) ---------- */

const listed = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** What the page asks before anything is sorted, in the words the yes is for. */
function sorterWords(sorter) {
  const [first, ...rest] = sorter.programs;
  return {
    heading: "Who sorts your stories?",
    lines: [
      `${first.name} on this computer can do it, on your own plan: about ${sorter.turns} small requests a day, up to ${sorter.turns_most} on a day you ask questions while it sorts, to its model ${first.model}. Refresh on a page that is done sorts it once more.`,
      `The text of your pages goes to ${first.company} for it, also of pages you're signed in to.`,
      ...(rest.length ? [`When ${first.name} has used up its allowance, ${listed(rest.map((p) => `${p.name} (${p.company})`))} may go on, on that plan.`] : []),
      // The pages are read already after a yes to a program that can't sort now, or for the headlines unsorted.
      sorter.reads ? "Nothing is sent to it before you say yes." : "No page is read or sent before you say yes. Without an AI, the pages can be read on this computer and shown unsorted, each site's headlines in its own order.",
    ],
    button: `Yes, sort with ${first.name}`,
  };
}

/** What the page says where the settings name another model than the one a yes was for. */
const changedYes = (sorter) =>
  (sorter.changed || []).map((c) =>
    el("p", {}, `You said yes to ${c.name} with its model ${c.was}. The settings name ${c.model} now, and it doesn't sort with that before you say yes to it.${sorter.state === "ready" ? " Press Stop sorting, and the page asks again." : ""}`),
  );

function stopButton(words = "Stop sorting") {
  const stop = el("button", { type: "button" }, words);
  stop.addEventListener("click", () => void stopSorting(stop));
  return stop;
}

/** The other answer to the question: the sites' own headlines, now and every day, with nothing sent to any program. */
function plainButton() {
  const plain = el("button", { type: "button" }, "Show the headlines unsorted");
  plain.addEventListener("click", () => void showUnsorted(plain));
  return plain;
}

/** A yes for a program that can't sort just now is still one: said, and taken back here. One that was for another model is said as that. */
function keptYes(sorter) {
  const changed = changedYes(sorter);
  const names = (sorter.agreed || []).filter((name) => !(sorter.changed || []).some((c) => c.name === name));
  if (names.length === 0 && changed.length > 0) changed.at(-1).append(" ", stopButton());
  ui.sorter.append(...changed);
  if (names.length > 0) ui.sorter.append(el("p", {}, `You said yes to ${listed(names)} before; ${names.length > 1 ? "they go" : "it goes"} on sorting by ${names.length > 1 ? "themselves" : "itself"} once ${names.length > 1 ? "they can" : "it can"}.${sorter.reads ? " Until then the pages are read and shown unsorted." : ""} `, stopButton()));
}

/** Card PA1: the AI that sorts the stories can't be used: what is wrong, how old the page is, and what helps. The link is one of the daemon's own list. */
function renderSorting() {
  const sorting = page && !page.readOnly ? page.sorting : null;
  ui.sorting.hidden = !sorting;
  ui.sorting.replaceChildren(...(sorting ? sorting.lines.map((line) => el("p", {}, line)) : []));
  if (sorting && sorting.link && String(sorting.link.url).startsWith("https://")) {
    ui.sorting.append(el("p", {}, el("a", { href: sorting.link.url, target: "_blank", rel: "noreferrer" }, sorting.link.text)));
  }
}

function renderSorter() {
  const sorter = page && !page.readOnly ? page.sorter : null;
  const wasOpen = Boolean(ui.sorter.querySelector("details[open]"));
  ui.sorter.replaceChildren();
  ui.sorter.hidden = !sorter;
  if (!sorter) return;
  ui.sorter.classList.toggle("quiet", Boolean(sorter.plain) || (sorter.state === "ready" && !sorter.next));
  // They have answered with "unsorted": said in a line, and what an AI would need waits behind a press.
  let into = ui.sorter;
  if (sorter.plain) {
    into = el("details", wasOpen ? { open: "" } : {}, el("summary", {}, "Have the stories sorted by an AI"));
    ui.sorter.append(el("p", {}, "You asked for the headlines unsorted: the pages are read every day and when you press Refresh, and nothing of them goes to an AI."), stopButton("Stop reading"), into);
  }
  if (sorter.state === "ask") {
    const words = sorterWords(sorter);
    const yes = el("button", { type: "button" }, words.button);
    words.lines.push(...(sorter.others || []).map((o) => `${o.name} can't sort yet: ${o.why}.`));
    yes.addEventListener("click", () => void agreeToSort(yes, sorter.programs));
    into.append(el("h2", {}, words.heading), ...words.lines.map((line) => el("p", {}, line)), yes, ...(sorter.reads ? [] : [" ", plainButton()]));
    keptYes(sorter);
    return;
  }
  if (sorter.state === "ready") ui.sorter.append(el("p", {}, `You said yes: ${listed(sorter.programs.map((p) => p.name))} ${sorter.programs.length > 1 ? "sort" : "sorts"} these stories, on your own plan. `, stopButton()), ...changedYes(sorter));
  else keptYes(sorter);
  if (!sorter.next) return;
  // As on Ask's card: while a command is shown the page looks whether it was followed.
  if (sorter.next.command) setTimeout(() => void sorterChanged(JSON.stringify(sorter)), 5_000);
  into.append(el("p", {}, sorter.next.text));
  if (sorter.next.command) into.append(el("p", {}, el("code", {}, sorter.next.command)));
  if (sorter.next.then) into.append(el("p", {}, sorter.next.then.text), el("p", {}, el("code", {}, sorter.next.then.command)));
  if (typeof sorter.next.link === "string" && sorter.next.link.startsWith("https://")) into.append(el("p", {}, el("a", { href: sorter.next.link, rel: "noreferrer" }, sorter.next.link)));
  // A computer with no AI at all has the same choice.
  if (sorter.state === "none" && !sorter.reads) into.append(el("p", {}, "Without an AI, the pages can be read on this computer and shown unsorted, each site's headlines in its own order. ", plainButton()));
}

async function sorterChanged(shown) {
  if (viewDay || !page || JSON.stringify(page.sorter) !== shown) return;
  const response = await api(apiBase()).catch(() => null);
  const now = response && response.ok ? await response.json().catch(() => null) : null;
  if (now && JSON.stringify(now.sorter) === shown) setTimeout(() => void sorterChanged(shown), 5_000);
  else await load();
}

async function stopSorting(button) {
  button.disabled = true;
  try {
    const response = await api(`${apiBase()}/sorter`, "POST", { stop: true });
    if (!response.ok) throw new Error(`the daemon answered ${response.status}`);
    await load();
  } catch (error) {
    button.disabled = false;
    if (error.unauthorized) return askForToken();
    note(`Nothing was stopped: ${error.message}`);
  }
}

async function showUnsorted(button) {
  button.disabled = true;
  try {
    const response = await api(`${apiBase()}/sorter`, "POST", { plain: true });
    if (!response.ok) throw new Error(`the daemon answered ${response.status}`);
    await load();
  } catch (error) {
    button.disabled = false;
    if (error.unauthorized) return askForToken();
    note(`Your choice was not taken: ${error.message}`);
  }
}

/**
 * The browser's own yes or no. A "no" that comes back at once is nobody's: the browser was told to show this page no more dialogs, so the page says
 * that in a line, or the press would do nothing without a word.
 */
function agreed(question) {
  const asked = performance.now();
  const yes = window.confirm(question);
  const note = document.getElementById("question-hidden");
  if (note) note.hidden = yes || performance.now() - asked > 50;
  return yes;
}

async function agreeToSort(button, programs) {
  const [first, ...rest] = programs;
  // The same question as every other press that gives something out: a press by a script in the browser isn't a yes.
  if (!agreed(`Let ${first.name} sort your stories, on your own plan? The text of your pages goes to ${first.company} for it, also of pages you're signed in to.${rest.length > 0 ? ` When its allowance is used up, ${listed(rest.map((p) => `${p.name} (${p.company})`))} may go on.` : ""}`)) return;
  button.disabled = true;
  try {
    const response = await api(`${apiBase()}/sorter`, "POST", { programs: programs.map((p) => p.program), models: Object.fromEntries(programs.map((p) => [p.program, p.model])) });
    if (response.status !== 202 && response.status !== 409) throw new Error(`the daemon answered ${response.status}`);
    await load();
  } catch (error) {
    button.disabled = false;
    if (error.unauthorized) return askForToken();
    note(`Your yes was not taken: ${error.message}`);
  }
}

/** The run as it was last told, for a page whose sources come in one by one. */
let coming = new Map();
let doneShown = 0;

/* ---------- loading and refreshing ---------- */

async function load() {
  try {
    if (frontNotSetUp()) {
      page = null;
      render();
      note(NOT_CONFIGURED);
      return;
    }
    lapseCompare();
    const query = new URLSearchParams();
    if (viewDay) query.set("day", viewDay);
    // A chosen date compares only with what came before the day shown; otherwise yesterday.
    const shownDay = viewDay ?? (calendar && calendar.today) ?? null;
    const usable = compare === "last-visit" || (/^\d{4}-\d{2}-\d{2}$/.test(compare) && (!shownDay || compare < shownDay));
    if (usable) query.set("compare", compare);
    const response = await api(`${apiBase()}${query.toString() ? `?${query}` : ""}`);
    const body = response.ok ? await response.json() : null;
    // A page the daemon does not have, or does not list: the front page, saying so.
    if (pageId !== "front" && (response.status === 404 || (response.ok && !listsPage(body, pageId)))) return showFrontInstead();
    if (response.status === 404) {
      page = null;
      render();
      note(NOT_CONFIGURED);
      return;
    }
    if (!response.ok) throw new Error(`the daemon answered ${response.status}`);
    page = body;
    offerOpenModes();
    // The daemon's order wins, unless this browser has one it could not send yet.
    if (stored(pageKey(ORDER_PENDING_KEY)) === "1" && savedOrder().length) {
      page.sources = ordered(page.sources, savedOrder());
      void commitOrder(savedOrder());
    } else {
      store(pageKey(ORDER_KEY), JSON.stringify(page.sources.map((s) => s.id)));
    }
    const off = pageId === "front" ? "The front page is switched off in the config, so nothing new is read." : "This page is switched off in the config, so nothing new is read.";
    note([pageNote, page.enabled ? "" : off].filter(Boolean).join(" "));
    renderPages();
    render();
    renderSorting();
    renderSorter();
    if (page.running) startPolling();
    // The one page is made after a run ends: look again until it is.
    else if (page.onePage && page.onePage.making) setTimeout(() => void load(), POLL_MS * 2);
  } catch (error) {
    if (error.unauthorized) return askForToken();
    note(`Could not load the front page: ${error.message}`);
  }
}

function listsPage(body, id) {
  return Boolean(body && Array.isArray(body.pages) && body.pages.some((p) => p && p.id === id));
}

/** The page asked for is not one of the daemon's: the front page, its own order, folds and comparison. */
function showFrontInstead() {
  pageNote = `There is no page "${PAGE_ASKED}" here, so this is the front page.`;
  pageId = "front";
  compare = stored(COMPARE_KEY) || "yesterday";
  collapsed = readCollapsed();
  return load();
}

/** The switch between the daemon's pages, one line: the page shown as words, each other a link to it. */
function renderPages() {
  const pages = (page && Array.isArray(page.pages) ? page.pages : []).filter((p) => p && typeof p.id === "string" && /^[a-z0-9-]{1,40}$/.test(p.id) && typeof p.label === "string");
  const shown = pages.find((p) => p.id === pageId);
  if (shown) {
    ui.heading.textContent = shown.label;
    document.title = hosted ? shown.label : `onebrowser · ${shown.label.toLowerCase()}`;
  }
  ui.pages.replaceChildren();
  ui.pages.hidden = pages.length < 2 || !shown;
  if (ui.pages.hidden) return;
  pages.forEach((p, k) => {
    if (k > 0) ui.pages.append(" · ");
    if (p.id === pageId) ui.pages.append(el("span", { "aria-current": "page" }, p.label));
    else ui.pages.append(el("a", { href: pageHref(p) }, p.label));
  });
}

/** A page's address: its path on the hosted mirror (one segment, nothing else), the daemon's page with ?page= here. */
function pageHref(p) {
  if (hosted) return typeof p.path === "string" && /^\/[a-z0-9-]{1,40}$/.test(p.path) ? p.path : "/frontpage";
  return p.id === "front" ? "front.html" : `front.html?page=${encodeURIComponent(p.id)}`;
}

function showProgress(status) {
  if (!status.running) {
    ui.progress.hidden = true;
    ui.refresh.disabled = false;
    return;
  }
  const done = status.sources.filter((s) => s.state !== "pending" && s.state !== "running").length;
  const current = status.sources.find((s) => s.state === "running");
  const label = current && page ? (page.sources.find((s) => s.id === current.id) || {}).label || current.id : "";
  ui.progress.hidden = false;
  ui.progress.textContent = `Reading ${done + 1} of ${status.sources.length}${label ? `: ${label}` : ""}…`;
  ui.refresh.disabled = true;
}

function startPolling() {
  if (polling) return;
  polling = setInterval(async () => {
    try {
      const response = await api(`${apiBase()}/status`);
      if (!response.ok) throw new Error(String(response.status));
      const status = await response.json();
      showProgress(status);
      // Card NU8: sorted by a program a page takes minutes, so each source is shown as it comes.
      if (page && page.sorter && status.running) {
        const first = coming.size === 0;
        coming = new Map(status.sources.map((s) => [s.id, s.state]));
        if (first) render();
        const done = status.sources.filter((s) => s.state !== "pending" && s.state !== "running").length;
        if (done !== doneShown) {
          doneShown = done;
          await load();
        }
      }
      if (!status.running) {
        doneShown = 0;
        coming = new Map();
        clearInterval(polling);
        polling = null;
        await load();
        await loadCalendar();
      }
    } catch (error) {
      clearInterval(polling);
      polling = null;
      ui.refresh.disabled = false;
      if (error.unauthorized) askForToken();
    }
  }, POLL_MS);
}

ui.refresh.addEventListener("click", async () => {
  ui.refresh.disabled = true;
  try {
    const response = await api(`${apiBase()}/refresh`, "POST");
    if (response.status === 202 || response.status === 409) {
      const body = await response.json().catch(() => ({}));
      if (body.error === "not_enabled") {
        note("The front page is switched off in the config, so Refresh reads nothing.");
        ui.refresh.disabled = false;
        return;
      }
      if (body.error === "nobody_sorts") {
        await load();
        note(body.message);
        ui.refresh.disabled = false;
        return;
      }
      showProgress({ running: true, sources: (page ? page.sources : []).map((s) => ({ id: s.id, state: "pending" })) });
      startPolling();
      return;
    }
    throw new Error(`the daemon answered ${response.status}`);
  } catch (error) {
    ui.refresh.disabled = false;
    if (error.unauthorized) return askForToken();
    note(`Refresh did not start: ${error.message}`);
  }
});

ui.collapseAll.addEventListener("click", () => setCollapsed(page ? page.sources.map((s) => s.id) : [], true));
// Any section open: fold them all. Every one folded: open them all.
ui.foldAll.addEventListener("click", () => {
  const ids = page ? page.sources.map((s) => s.id) : [];
  setCollapsed(ids, !(ids.length > 0 && ids.every((id) => collapsed.has(id))));
});
ui.expandAll.addEventListener("click", () => setCollapsed(page ? page.sources.map((s) => s.id) : [...collapsed], false));

/**
 * The optional ways to open a story, as the daemon offers them to this reader
 * (M38): the bitsin button only when `openModes.bitsin`. A device that chose
 * bitsin where it is no longer offered falls back to reader, and keeps that.
 */
function offerOpenModes() {
  if (!ui.openMode) return;
  const bitsin = Boolean(page && page.openModes && page.openModes.bitsin);
  const button = ui.openMode.querySelector('button[data-open="bitsin"]');
  if (button) button.hidden = !bitsin;
  if (openMode === "bitsin" && !bitsin) {
    openMode = "reader";
    store(OPEN_KEY, "");
  }
}

// Kept per device, and only when not the default: an empty key is reader.
if (ui.openMode) {
  ui.openMode.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-open]");
    if (!button || !OPEN_MODES.includes(button.dataset.open)) return;
    openMode = button.dataset.open;
    store(OPEN_KEY, openMode === "reader" ? "" : openMode);
    render();
  });
}

ui.newOnly.addEventListener("click", () => {
  newOnly = !newOnly;
  store(NEW_ONLY_KEY, newOnly ? "1" : "0");
  render();
});

for (const [button, value] of [
  [ui.drudge, "drudge"],
  [ui.articles, "articles"],
  [ui.narrative, "narrative"],
]) {
  button.addEventListener("click", () => {
    format = value;
    store(FORMAT_KEY, value);
    render();
  });
}

void load().then(loadCalendar);
