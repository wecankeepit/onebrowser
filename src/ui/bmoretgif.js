/**
 * M40 piece 4: bmoreTGIF's page. The latest issue from GET /api/bmoretgif as a
 * phone-width preview — one happening per card, as the doc has one per page:
 * the picture, the title, the start time, the blurb, the event's own page
 * shown as its bare hostname, the map, and the curators who highlighted it —
 * with the owner's two buttons, "Assemble now" and "Publish to Drive", and
 * the doc and PDF once published.
 *
 * M40 v2: the scope's three sections, the runs as the archive's multi-weekend
 * lines (their hostname and performances, no picture), and for the owner
 * the happenings left out, with why.
 *
 * The hosted twin (hosting/bmoretgif.html) runs this same script: it answers
 * the daemon's paths through `globalThis.bmoretgifBackend` and the pictures
 * through `globalThis.bmoretgifPicture`, and its state says `mirror`, which
 * hides the buttons (nothing is assembled there) and shows what was left out.
 *
 * Every word from the issue goes in as text, never markup, and a link is made
 * only for an http(s) address. Pictures come from the daemon's own route by
 * the weekend and the happening's id, never from the issue's file path.
 *
 * M40's editable stage (plans 63f5e3c, 9e332f5, 589b9a4): for the owner,
 * beside each card of an issue that can be edited (one whose cards name their
 * registry row), its controls and a prompt box, posting to the edit route;
 * on each card what was edited, with an undo; on each one left out an
 * include; and what the edits taught, the notes and the "always" rules, each
 * to reword or retire. None of it on the hosted copy or for a reader.
 *
 * Start a run (plans 289b728, d4ec37c): for the owner, a weekend (this
 * one, the next four, the eight before), the sources (all ticked, with All
 * and None; some of them make a draft, never the issue), and pictures now or
 * later; every make reads fresh (c73c40a). The tailnet page posts it to the daemon and lists
 * the weekend's drafts, each to make the issue or to finish its pictures;
 * the hosted copy writes it as a request the daemon answers, and shows its
 * status (drafts are never copied there).
 *
 * Make → Review → Publish (plan 40e2dc3, phase 3): for the owner, a shell
 * over it all, `bmoreTGIF <weekend ▾> Make · Review · Publish ⚙`, with a chip
 * while a run is going. Make is the run panel, its options folded, its
 * progress by stage and its drafts as trial versions. Review is "needs a
 * look" first (the cards the check pass flagged, each with why and what was
 * tried; plan e47f47f), then the issue as it prints, an edit's controls
 * opened by tapping its card. Publish is the preview's pages (plan 316f530),
 * a preview made, Publish to Drive, and what was published. ⚙ is the
 * sources and what the edits taught. A reader sees the issue alone; the
 * hosted copy's operator sees every view, with no button that needs the
 * daemon.
 *
 * Plan 3d9f028: the shell is a fixed row at the top (the wordmark, the
 * weekend, the views, the chip), the publication's own head opens the issue
 * with the weekend and when it was assembled and by whom, and the page's
 * state and notes are above whichever view is shown.
 *
 * Plan ef71ef8, the reader's filter: one row under the shell, "Showing N of M
 * · filter ▾", opening to the sources, the days and a start-time window, on
 * Review and Publish alike; kept in the address beside the view's #hash and
 * in this browser, the address winning. "Needs a look" is never filtered.
 * Plan e057b71: and a distance, "[X] miles from [near me | an address]", the
 * point found in the reader's browser (its geolocation, or one OpenStreetMap
 * search for a typed address), never sent to the daemon or the copy.
 */

const TOKEN_KEY = "onebrowser.token";
/** Who asks when the owner starts a make, a preview or a picture finish here (plan 3d9f028); the daemon keeps it on the run. */
const BY = "operator:page";
const POLL_MS = 3_000;

const ui = {
  weekend: document.getElementById("weekend"),
  assembled: document.getElementById("assembled"),
  versions: document.querySelectorAll(".version"),
  reviewNext: document.getElementById("review-next"),
  publishWhere: document.getElementById("publish-where"),
  reviewWhere: document.getElementById("review-where"),
  state: document.getElementById("state"),
  shell: document.getElementById("shell"),
  friday: document.getElementById("friday"),
  chip: document.getElementById("run-chip"),
  flagged: document.getElementById("flagged"),
  needsLook: document.getElementById("needs-look"),
  needsLookH: document.getElementById("needs-look-h"),
  gaps: document.getElementById("gaps"),
  gapCards: document.getElementById("gap-cards"),
  actions: document.getElementById("actions"),
  makePreview: document.getElementById("make-preview"),
  publish: document.getElementById("publish"),
  publishWeb: document.getElementById("publish-web"),
  publishWebWhy: document.getElementById("publish-web-why"),
  webState: document.getElementById("web-state"),
  previewState: document.getElementById("preview-state"),
  pages: document.getElementById("pages"),
  historyBlock: document.getElementById("history-block"),
  history: document.getElementById("history"),
  sourceHealth: document.getElementById("source-health"),
  published: document.getElementById("published"),
  doc: document.getElementById("doc-link"),
  pdf: document.getElementById("pdf-link"),
  note: document.getElementById("note"),
  happenings: document.getElementById("happenings"),
  runs: document.getElementById("runs"),
  soldOut: document.getElementById("sold-out-list"),
  standing: document.getElementById("standing-list"),
  leftOut: document.getElementById("left-out"),
  excluded: document.getElementById("excluded"),
  sources: document.getElementById("sources"),
  guidance: document.getElementById("guidance"),
  trend: document.getElementById("edit-trend"),
  notes: document.getElementById("notes"),
  preferences: document.getElementById("preferences"),
  distil: document.getElementById("distil"),
  run: document.getElementById("run"),
  runProgress: document.getElementById("run-progress"),
  runSources: document.getElementById("run-source-list"),
  runOrderHint: document.getElementById("run-order-hint"),
  runSourcesStatus: document.getElementById("run-sources-status"),
  runAll: document.getElementById("run-all"),
  runStart: document.getElementById("run-start"),
  finishIssue: document.getElementById("finish-issue"),
  runStatus: document.getElementById("run-status"),
  runDrafts: document.getElementById("run-drafts"),
  drafts: document.getElementById("drafts"),
  dialog: document.getElementById("token-dialog"),
  form: document.getElementById("token-form"),
  input: document.getElementById("token-input"),
  cancel: document.getElementById("token-cancel"),
  made: document.getElementById("made"),
  madeSteps: document.getElementById("made-steps"),
  filter: document.getElementById("filter"),
};

let state = null;
let polling = null;
/** The weekend chosen in the header; null until the first load says which is shown. */
let chosen = null;
/** What the page follows while a run goes: a make (done goes to Review) or a preview (done shows its pages). */
let following = null;
/** The chosen weekend's newest preview, its publishes, and a preview that failed since (plan 99b79c6). */
let preview = null;
let publishes = null;
let previewFailed = null;
/** The weekend on the public site (plan 5c7455f): GET /api/bmoretgif/<friday>/web's {at, url, version, running, failed}. */
let web = null;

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
    /* private browsing: not remembered */
  }
}

async function api(path, method = "GET", body = undefined) {
  // The hosted twin answers from its copy; it has no token and no daemon.
  if (typeof globalThis.bmoretgifBackend === "function") return globalThis.bmoretgifBackend(path, method, body);
  const token = stored(TOKEN_KEY);
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, { method, headers, cache: "no-store", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (response.status === 401) {
    const error = new Error("unauthorized");
    error.unauthorized = true;
    throw error;
  }
  return response;
}

function askForToken() {
  if (!ui.dialog || ui.dialog.open) return;
  ui.input.value = "";
  ui.dialog.showModal();
}

ui.form.addEventListener("submit", () => {
  const value = ui.input.value.trim();
  if (!value) return;
  store(TOKEN_KEY, value);
  void load();
});
ui.cancel.addEventListener("click", () => ui.dialog.close());

/* ---------- building, as text only ---------- */

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  for (const child of children) {
    if (child === null || child === undefined || child === "") continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

/** An http(s) address, or null. */
function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function link(value, words) {
  const url = safeUrl(value);
  if (!url) return words ? el("span", {}, words) : null;
  return el("a", { href: url.toString(), target: "_blank", rel: "noopener noreferrer" }, words || url.hostname.replace(/^www\./, ""));
}

/** "Friday, October 23 – Sunday, October 25, 2026" */
function weekendLine(weekend) {
  if (!weekend) return "";
  const day = (d, year) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
  return `${day(weekend.fri)} – ${day(weekend.sun, true)}`;
}

function sourceLabel(id) {
  const found = state && state.issue && Array.isArray(state.issue.sources) ? state.issue.sources.find((s) => s.id === id) : null;
  return found ? found.label : id;
}

/** A picture's address: the daemon's route, or what the hosted twin gives for it (a data: address), set when it comes. */
function pictureFor(happening, friday) {
  const attrs = { class: "picture", alt: happening.title, loading: "lazy", width: String(happening.image.width), height: String(happening.image.height) };
  // An edited card's picture is another file: its name, so a cached one is not shown for it.
  const file = basename(happening.image.path);
  const version = file && file !== `${happening.id}.jpg` ? `?v=${encodeURIComponent(file)}` : "";
  if (typeof globalThis.bmoretgifPicture !== "function") return el("img", { ...attrs, src: `/api/bmoretgif/images/${encodeURIComponent(friday)}/${encodeURIComponent(happening.id)}.jpg${version}` });
  const img = el("img", attrs);
  Promise.resolve(globalThis.bmoretgifPicture(friday, happening.id))
    .then((src) => {
      if (typeof src === "string" && /^data:image\/(jpeg|png|webp|gif);base64,/.test(src)) img.setAttribute("src", src);
      else img.replaceWith(el("div", { class: "picture none", "aria-hidden": "true" }));
    })
    .catch(() => img.replaceWith(el("div", { class: "picture none", "aria-hidden": "true" })));
  return img;
}

/** A local path's last part, or "" (the owner's issue has paths; a reader's has none). */
function basename(path) {
  return typeof path === "string" ? path.split(/[\\/]/).pop() || "" : "";
}

/** Initials for a curator with no usable icon: "Baltimore Fishbowl" → "BF". */
function initials(label) {
  return (String(label || "").match(/[A-Za-z0-9]+/g) || []).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
}

/** A curator's mark (0860600): its icon, else its initials; a questionable one dimmed. */
function mark(id) {
  const source = issueSource(id);
  const icons = state && state.issue && Array.isArray(state.issue.icons) ? state.issue.icons : [];
  const label = source ? source.label : id;
  const dim = Boolean(source && source.curated && source.curated !== "yes");
  const icon = icons.find((i) => i.source === id);
  const src = icon && typeof icon.data === "string" && /^data:image\/(png|jpeg);base64,/.test(icon.data) ? icon.data : null;
  return src
    ? el("img", { class: `icon${dim ? " dim" : ""}`, src, alt: label, title: label })
    : el("span", { class: `icon${dim ? " dim" : ""}`, title: label, "aria-label": label }, initials(icon && icon.initials ? icon.initials : label));
}

function issueSource(id) {
  const sources = state && state.issue && Array.isArray(state.issue.sources) ? state.issue.sources : [];
  return sources.find((s) => s.id === id) || null;
}

/**
 * A link crediting a curator for its leads (plan 9987ed3): to its creditUrl, in a new tab, the referrer kept so the
 * curator sees where its readers came from; null when it has none.
 */
function credit(id, ...children) {
  const source = issueSource(id);
  const url = source && safeUrl(source.creditUrl);
  return url ? el("a", { class: "credit", href: url.toString(), target: "_blank", rel: "noopener", title: source.label }, ...children) : null;
}

/**
 * The card's foot: the curators who listed it, small and discreet, each its mark linked to its own page for this
 * happening when the issue gives one (card.curatorPages, 6a7c4df), else to its credit; the same new tab and referrer.
 */
function foot(ids, pages) {
  const pageOf = new Map();
  for (const page of Array.isArray(pages) ? pages : []) {
    const url = page && safeUrl(page.url);
    if (url && !pageOf.has(page.source)) pageOf.set(page.source, url);
  }
  const marks = (ids || []).map((id) => {
    const made = mark(id);
    const page = pageOf.get(id);
    const source = issueSource(id);
    if (page) return el("a", { class: "credit", href: page.toString(), target: "_blank", rel: "noopener", title: source ? source.label : id }, made);
    return credit(id, made) || made;
  });
  return marks.length ? el("p", { class: "foot" }, ...marks) : null;
}

/** Row 1 as collation set it; for an issue from before it did, made the same way from the happening's links. */
function rowOneOf(happening) {
  if (Array.isArray(happening.row1)) return happening.row1;
  const host = (url) => (safeUrl(url) ? safeUrl(url).hostname.replace(/^www\./, "") : null);
  const row = [];
  if (host(happening.primaryUrl)) row.push({ label: host(happening.primaryUrl), url: happening.primaryUrl, kind: "primary" });
  if (happening.ticketUrl && host(happening.ticketUrl) && host(happening.ticketUrl) !== host(happening.primaryUrl)) row.push({ label: host(happening.ticketUrl), url: happening.ticketUrl, kind: "tickets" });
  const place = (happening.place && happening.place.name) || happening.venue;
  if (place) row.push({ label: place, url: (happening.place && happening.place.mapsUrl) || happening.mapUrl, kind: "place" });
  return row;
}

/**
 * The owner's card (0860600), for every section, as the doc prints it one a page: the picture, the
 * description, row 1 (its domains and its place), row 2 (its times), and at the foot the curators' icons. No
 * title and no "via": the graphic carries the title when the owner's does.
 */
function card(happening, friday) {
  // Navigation, every word lower case (plan d14be3c); each "|" held to the item before it by a no-break space, so a
  // wrapped line never opens with one.
  const row = el("p", { class: "row1" });
  rowOneOf(happening).forEach((part, i) => {
    const words = String(part.label).toLowerCase();
    row.append(...(i > 0 ? ["\u00a0| "] : []), part.url ? link(part.url, words) : el("span", {}, words));
  });
  return el(
    "article",
    { class: "happening card", id: `h-${happening.id}`, "aria-label": happening.title },
    // Pictures later (plan d4ec37c): a grey box where its picture will be, until the image stage is run.
    happening.image ? pictureFor(happening, friday) : state && state.issue && state.issue.pictureStage === "later" ? el("div", { class: "picture to-come", role: "img", "aria-label": "picture to come" }, "picture to come") : null,
    // None written: no line at all (85150be), never a placeholder.
    happening.blurb ? el("p", { class: "blurb" }, happening.blurb) : null,
    row.childNodes.length ? row : null,
    happening.dayLabel ? el("p", { class: "row2" }, happening.dayLabel) : null,
    foot(happening.sources, happening.curatorPages),
  );
}

/** A time as the page says it (plan f3b1b78): its weekday, month and day, then the time, in the page's timezone: "Mon Nov 3, 8:31 PM". */
function shortTime(iso) {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return "";
  return `${at.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }).replace(",", "")}, ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

/**
 * A later run set aside as degraded (plan 87860cc): it read fewer sources than the run this issue came from, so the
 * issue shown is that earlier run's. The daemon says so by its latest run; the hosted copy by the mirror's.
 */
function setAside() {
  if (!state || !state.issue) return null;
  if (state.setAside) return state.setAside;
  const latest = state.latest;
  if (!latest || latest.state !== "degraded") return null;
  const counts = latest.counts || {};
  return { finished: latest.finished, read: counts.read, sources: counts.sources, reason: latest.reason };
}

/** A run's reason when it is the model's (plan 2f92b11): "the model refused 88 of 90 checks (402, credits depleted)". */
function modelReason(run) {
  return run && typeof run.reason === "string" ? (run.reason.split("; ").find((part) => part.startsWith("the model refused ")) ?? null) : null;
}

function setAsideLine() {
  const run = setAside();
  if (!run) return "";
  const when = shortTime(run.finished);
  const shown = state.issueRun && state.issueRun.id != null ? `run ${state.issueRun.id}'s edition` : `the edition assembled ${shortTime(state.issue.assembledAt)}`;
  const model = modelReason(run);
  if (model) return `The last run${when ? ` (${when})` : ""} was set aside: ${model}; this is ${shown}.`;
  const read = Number.isInteger(run.read) && Number.isInteger(run.sources) ? ` read ${run.read} of ${run.sources} sources and` : "";
  return `The last run${when ? ` (${when})` : ""}${read} was set aside; this is ${shown}.`;
}

/** Who started the make, as its run says it (plan 3d9f028, ab27e3b); nothing when it does not say, never a guess. */
const STARTED_BY = { manager: "the manager (test)", "operator:page": "you (page)", "operator:twin": "you (twin)" };

function startedBy() {
  // The issue's run on the daemon; on the copy, the weekend's (bmoretgif-state.js puts it on the latest).
  const said = (state.issueRun && state.issueRun.startedBy) || (state.mirror && state.latest && state.latest.startedBy);
  return Object.hasOwn(STARTED_BY, said) ? ` by ${STARTED_BY[said]}` : "";
}

/** The issue's own line, under its weekend: when it was assembled and by whom, or whose issue it is beside a run set aside. */
function assembledLine() {
  if (!state || !state.issue) return "";
  const n = Array.isArray(state.issue.happenings) ? state.issue.happenings.length : 0;
  const happenings = `${n} happening${n === 1 ? "" : "s"}`;
  if (state.mirror) {
    const aside = setAsideLine();
    return `A copy of the edition assembled ${shortTime(state.latest && state.latest.finished)}${startedBy()}: ${happenings}.${aside ? ` ${aside}` : ""}`;
  }
  if (setAside()) return setAsideLine();
  if (state.latest && state.latest.state === "ok") return `Assembled ${shortTime(state.latest.finished)}${startedBy()}: ${happenings}.`;
  return "";
}

/**
 * Which issue this is (plan f3b1b78), first in Review and Publish: its run, when that run assembled it and who started
 * it, and on the copy when it was copied — "Run 51, assembled Mon Nov 3, 8:31 PM by the manager (test); 127
 * happenings". The copy's run is the weekend document's runId, "A run" in an older one; a run set aside is said after.
 */
function versionLine() {
  if (!state || !state.issue) return "";
  const id = state.mirror ? state.latest && state.latest.id : state.issueRun && state.issueRun.id;
  const at = shortTime(state.issue.assembledAt || (state.issueRun && state.issueRun.finished) || (state.latest && state.latest.finished));
  const copied = state.mirror && shortTime(state.copiedAt);
  const n = Array.isArray(state.issue.happenings) ? state.issue.happenings.length : 0;
  const aside = setAsideLine();
  return `${Number.isInteger(id) ? `Run ${id}` : "A run"}${at ? `, assembled ${at}` : ""}${startedBy()}${copied ? `, copied here ${copied}` : ""}; ${n} happening${n === 1 ? "" : "s"}${aside ? `. ${aside}` : ""}`;
}

/** The page's state, above the view shown: a run going, no issue, or an assembly that did not go. */
function stateLine() {
  if (!state) return "";
  if (state.notThisWeekend && !(state.status && state.status.running)) return `No edition of the weekend of ${state.notThisWeekend} here yet.`;
  if (state.mirror) return state.issue ? "" : "No weekend has been copied here yet.";
  if (state.status && state.status.running) return state.status.why === "web" ? `Publishing the weekend of ${state.status.friday} to the web…` : `${state.status.why === "preview" ? "Previewing" : "Assembling"} the weekend of ${state.status.friday}…`;
  const latest = state.latest;
  if (!latest) return state.enabled ? "No edition has been assembled yet." : "bmoreTGIF is switched off in the config; nothing is assembled on schedule.";
  if (latest.state === "ok" || setAside()) return "";
  return `The last assembly ${latest.state}${latest.reason ? `: ${latest.reason}` : ""}.`;
}

/**
 * The printed card's proportions on this screen: --card-scale, the column's width over the page's (card.ts's
 * --card-page-width, in points), by which the card's type sizes are multiplied.
 */
function scaleCards() {
  const page = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--card-page-width"));
  const width = ui.happenings ? ui.happenings.clientWidth : 0;
  if (page > 0 && width > 0) document.documentElement.style.setProperty("--card-scale", String(Math.round((width / ((page * 4) / 3)) * 1000) / 1000));
}
window.addEventListener("resize", scaleCards);

function render() {
  scaleCards();
  ui.happenings.replaceChildren();
  ui.runs.replaceChildren();
  ui.soldOut.replaceChildren();
  ui.standing.replaceChildren();
  ui.excluded.replaceChildren();
  ui.leftOut.hidden = true;
  ui.sources.replaceChildren();
  if (ui.guidance) ui.guidance.hidden = true;
  if (!state) {
    if (ui.shell) ui.shell.hidden = true;
    if (ui.chip) ui.chip.hidden = true;
    showView();
    return;
  }
  const issue = state.issue;
  ui.weekend.textContent = weekendLine((issue && issue.weekend) || (chosen && weekendOf(chosen)) || state.weekend);
  ui.assembled.textContent = assembledLine();
  const version = versionLine();
  for (const line of ui.versions) {
    line.textContent = version;
    line.hidden = !version;
  }
  ui.state.textContent = stateLine();

  // The owner's buttons: hidden from a reader once the daemon says who is asking, and on the hosted copy.
  const operator = state.operator !== false && !state.mirror;
  ui.actions.hidden = !operator;
  weekendsLine();
  const running = Boolean(state.status && state.status.running);
  chip();
  if (ui.runStart) ui.runStart.disabled = running;
  ui.makePreview.disabled = running || !issue;
  // A run set aside leaves the issue before it to publish (the daemon publishes the weekend's latest ok run).
  ui.publish.disabled = running || !(state.latest && (state.latest.state === "ok" || setAside()) && issue);

  const latest = state.latest;
  const doc = latest && safeUrl(latest.doc_url);
  const pdf = latest && safeUrl(latest.pdf_url);
  ui.published.hidden = !(doc || pdf);
  if (doc) ui.doc.href = doc.toString();
  if (pdf) ui.pdf.href = pdf.toString();
  ui.doc.hidden = !doc;
  ui.pdf.hidden = !pdf;

  runPanel();
  sourceHealth();
  // What the edits taught is the owner's, on the daemon's page (plans 7e02b60, 40e2dc3: under ⚙).
  if (ui.guidance) ui.guidance.hidden = !(state.operator === true && !state.mirror);
  needsLook(issue);
  renderPublish();
  renderMade();
  showView();
  if (!issue) return;
  const all = Array.isArray(issue.happenings) ? issue.happenings : [];
  // The reader's filter (plan ef71ef8): what each section shows of its own, and a section with none left says so.
  const kept = (list) => list.filter((h) => readerFilter.cardPasses(h, issue.weekend));
  const cards = all.filter((h) => ["one-weekend", "multi-weekend", "sold-out"].includes(h.section));
  readerFilter.row(issue.sources, kept(cards).length, cards.length, cards.filter((h) => !readerFilter.coordsOf(h)).length);
  const noneLeft = () => el("p", { class: "quiet" }, "None with this filter.");
  const happenings = all.filter((h) => h.section === "one-weekend");
  if (happenings.length === 0) ui.happenings.append(el("p", { class: "quiet" }, "Nothing for this weekend yet."));
  else if (kept(happenings).length === 0) ui.happenings.append(noneLeft());
  const shown = (happening) => {
    const made = card(happening, issue.weekend.fri);
    if (!editable(happening)) return [made];
    const box = editor(happening, issue.weekend.fri, all);
    opensOnTap(made, box);
    return [made, marks(happening, issue.weekend.fri), box].filter(Boolean);
  };
  for (const happening of kept(happenings)) ui.happenings.append(...shown(happening));
  const runs = all.filter((h) => h.section === "multi-weekend");
  if (runs.length === 0) ui.runs.append(el("p", { class: "quiet" }, "None this weekend."));
  else if (kept(runs).length === 0) ui.runs.append(noneLeft());
  for (const happening of kept(runs)) ui.runs.append(...shown(happening));
  // What was left out is the owner's to tune against, here and on the copy; a tailnet reader is not shown it.
  const excluded = Array.isArray(issue.excluded) ? issue.excluded : [];
  const tuning = operator || Boolean(state.mirror);
  // Sold out, as the archive's: the line and its place; for tuning, the words that said so.
  const soldOut = all.filter((h) => h.section === "sold-out");
  if (soldOut.length === 0) ui.soldOut.append(el("p", { class: "quiet" }, "None this weekend."));
  else if (kept(soldOut).length === 0) ui.soldOut.append(noneLeft());
  for (const happening of kept(soldOut)) {
    const [entry, ...rest] = shown(happening);
    const evidence = happening.soldOut;
    if (tuning && evidence && typeof evidence.words === "string") {
      const where = evidence.from === "curator" ? `the curator ${sourceLabel(evidence.source)}` : evidence.from === "tickets" ? "its ticket page" : "its own page";
      entry.append(el("p", { class: "evidence" }, `${where}: “${evidence.words}”`));
    }
    ui.soldOut.append(entry, ...rest);
  }
  const standing = (Array.isArray(issue.standing) ? issue.standing : []).filter((row) => row && typeof row.title === "string");
  const firstStart = (row) => (Array.isArray(row.starts) && row.starts.length ? [...row.starts].sort()[0] : "~");
  const standingKept = standing.filter((row) => readerFilter.standingPasses(row, issue.weekend));
  if (standing.length === 0) ui.standing.append(el("li", { class: "quiet" }, "None this weekend."));
  else if (standingKept.length === 0) ui.standing.append(el("li", { class: "quiet" }, "None with this filter."));
  for (const row of standingKept.sort((a, b) => (firstStart(a) < firstStart(b) ? -1 : firstStart(a) > firstStart(b) ? 1 : 0))) ui.standing.append(standingRow(row));
  ui.leftOut.hidden = !tuning || excluded.length === 0;
  if (tuning) {
    // A questionable source's listings no curated source highlighted (group "uncurated") are one counted line per
    // source, its listings on demand (d8ed815: 107 of run 50's 153), after the real exclusions, which stay one a line.
    const groups = new Map();
    for (const item of excluded) {
      const via = (item.sources || []).map(sourceLabel).join(", ");
      if (item.group === "uncurated") {
        if (!groups.has(via)) groups.set(via, []);
        groups.get(via).push(item);
      } else ui.excluded.append(leftOutLine(item, via, issue.weekend.fri));
    }
    for (const [via, items] of groups) {
      const list = el("ul", {}, ...items.map((item) => leftOutLine(item, "", issue.weekend.fri, true)));
      const said = `${via || "No source"}: ${items.length} ${items.length === 1 ? "listing" : "listings"} no curated source highlighted`;
      ui.excluded.append(el("li", { class: "group" }, el("details", {}, el("summary", {}, said), list)));
    }
  }
  // The key (plan 9987ed3): each curator's mark before its name, the name its credit, so a foot mark can be matched.
  for (const source of Array.isArray(issue.sources) ? issue.sources : []) {
    const notes = [source.state && source.state !== "ok" ? source.state : "", source.curated && source.curated !== "yes" ? (source.curated === "questionable" ? "not curated per item" : "evidence only") : ""].filter(Boolean);
    ui.sources.append(el("li", { "data-source": source.id }, mark(source.id), " ", credit(source.id, source.label) || source.label, notes.length ? el("span", { class: "quiet" }, ` (${notes.join(", ")})`) : null));
  }
}

/* ---------- the reader's filter (plan ef71ef8; one module since plan 5c7455f: bmoretgif-filter.js) ---------- */

/** The filter row and its rules (bmoretgif-filter.js, loaded first); every card and row passes without it. */
const readerFilter = globalThis.bmoretgifFilter
  ? globalThis.bmoretgifFilter.create({ root: ui.filter, onChange: () => render() })
  : { active: () => false, cardPasses: () => true, standingPasses: () => true, coordsOf: () => null, row: () => {} };

/* ---------- how this issue was made (plan 70d0de9) ---------- */

/** A count as said: a whole number with its thousands marked; null for none, so the fact is left out. */
function counted(n) {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n).toLocaleString("en-US") : null;
}

/** "a, b and c" from the facts that have a number: each `[n, words]` as "n words". */
function facts(pairs) {
  const said = pairs.filter(([n]) => counted(n) !== null).map(([n, words]) => `${counted(n)} ${words}`);
  return said.length < 2 ? said.join("") : `${said.slice(0, -1).join(", ")} and ${said.at(-1)}`;
}

/**
 * The trailers as a run that counts its channel reads and its trailers' ways says them (the manager's ruling on worker
 * two's wiring): "41 YouTube pages read for trailers, 3 of them channels; 16 trailers found, 4 by an act's own search,
 * 2 from a channel", each sub-count within the count before it and none said at 0. "" for an older run's counts, which
 * keep their old line.
 */
function trailerLine(c, n) {
  if (!["trailerChannelReads", "trailersByActSearch", "trailersByChannel"].some((key) => typeof c[key] === "number")) return "";
  const read = counted(n("trailerSearches"));
  const channels = counted(n("trailerChannelReads"));
  const found = counted(n("trailersFound"));
  const bySearch = counted(n("trailersByActSearch"));
  const byChannel = counted(n("trailersByChannel"));
  const pages = read ? `${read} YouTube ${read === "1" ? "page" : "pages"} read for trailers${channels ? `, ${channels} of them ${channels === "1" ? "a channel" : "channels"}` : ""}` : "";
  const trailers = found
    ? `${found} ${found === "1" ? "trailer" : "trailers"} found${bySearch ? `, ${bySearch} by an act's own search` : ""}${byChannel ? `, ${byChannel} from a channel` : ""}`
    : read
      ? "no trailers found"
      : "";
  return [pages, trailers].filter(Boolean).join("; ");
}

/**
 * A run's counts as the six steps a make takes — gather, collate and dedup, enrich, pictures, check, model usage —
 * each fact one line, every number the run's own, a fact with nothing in it left out and a step with none too. A
 * measurement of the make, never words about it: what is not counted is not said.
 */
function madeSteps(counts) {
  const c = counts && typeof counts === "object" ? counts : {};
  const n = (key) => (typeof c[key] === "number" ? c[key] : 0);
  const text = (key) => (typeof c[key] === "string" && c[key].trim() ? c[key].trim() : "");
  const lines = (...all) => all.filter(Boolean);
  const of = (head, pairs) => {
    const rest = facts(pairs);
    return rest ? `${head}${rest}` : "";
  };
  const usage = c.modelUsage && typeof c.modelUsage === "object" ? Object.entries(c.modelUsage) : [];
  const steps = [
    {
      step: "gather",
      lines: lines(
        n("sources") ? `${counted(n("sources"))} ${n("sources") === 1 ? "source" : "sources"}: ${facts([[n("read"), "read"], [n("reused"), "reused from a read under 12 hours old"], [n("carried"), "carried from an earlier read"], [n("empty"), "with nothing this weekend"], [n("walled"), "behind a wall"], [n("failed"), "could not be read"], [n("skipped"), "not read"]]) || "none read"}` : "",
        facts([[n("listings"), "listings for the weekend"]]),
        of("page reads: ", [[n("readsMade"), "made"], [n("readsRefused"), "refused"], [n("readsStoppedByHost"), "stopped by their host"], [n("readsStoppedByChallenge"), "stopped by a challenge"]]),
        of("newsletter links: ", [[n("trackersResolved"), "unwrapped"], [n("trackersFailed"), "not unwrapped"]]),
        facts([[n("challenges"), "challenges met"]]),
      ),
    },
    {
      step: "collate and dedup",
      lines: lines(
        of("duplicates: ", [[n("mergedByUrl"), "listings joined by a shared page"], [n("blocks"), "blocks judged"], [n("blocksFailed"), "blocks whose call failed"], [n("mergedAgain"), "cards merged on a second look"]]),
        facts([[n("happenings"), "happenings in the edition"]]),
        of("in it: ", [[n("multiWeekend"), "multi-weekend"], [n("soldOut"), "sold out"]]),
        of("left out: ", [[n("notCurated"), "with no curated source"], [n("excludedStanding"), "standing"], [n("excludedExhibition"), "exhibitions opened before the weekend"], [n("excludedEarlyFriday"), "over before Friday evening"], [n("excludedNoTime"), "with no start time"], [n("outsideCity"), "outside the city"], [n("unplaced"), "with no place"], [n("preferencesExcluded"), "by a standing preference"]]),
        of("page repeats: ", [[n("pageRepeats"), "listings shown their page's later weeks"], [n("standingFromPage"), "left out standing on them"]]),
        of("your edits: ", [[n("editsApplied"), "applied"], [n("editsConflicted"), "in conflict"], [n("editsUnmatched"), "unmatched"], [n("includesHonoured"), "includes honoured"]]),
      ),
    },
    {
      step: "enrich",
      lines: lines(
        n("primaries") ? `${counted(n("primaries"))} own pages found${n("primaryReads") ? ` in ${counted(n("primaryReads"))} reads` : ""}${facts([[n("primariesFromSponsorSite"), "on the sponsor's site"], [n("primariesFromPlatform"), "on a ticketing or events platform"]]) ? `: ${facts([[n("primariesFromSponsorSite"), "on the sponsor's site"], [n("primariesFromPlatform"), "on a ticketing or events platform"]])}` : ""}` : "",
        of("pages read: ", [[n("curatorDetailReads"), "curators' detail pages"], [n("ticketReads"), "ticket pages"]]),
        n("placeLookups") ? `${counted(n("placesFound")) ?? "no"} places found in ${counted(n("placeLookups"))} lookups${n("placeLookupsFailed") ? `, ${counted(n("placeLookupsFailed"))} failed` : ""}` : "",
        of("descriptions: ", [[n("descriptionsGrounded"), "written from searched sources"], [n("descriptionsFromCurator"), "from the curator's words"], [n("descriptionsRetriedForFit"), "asked again to fit"], [n("descriptionsCut"), "cut to fit"]]),
        of("start times: ", [[n("timesGrounded"), "found by search"], [n("labelsFromOccurrences"), "read from own pages' dates"], [n("runsFromOccurrences"), "runs found reaching another weekend"]]),
        trailerLine(c, n) || of("trailers: ", [[n("trailersFound"), "found"], [n("trailerSearches"), "searched for"]]),
        facts([[n("companions"), "ticket companions"]]),
      ),
    },
    {
      step: "pictures",
      lines: lines(
        n("images") ? `${counted(n("images"))} pictures${facts([[n("imagesCropped"), "cropped"], [n("imagesEdited"), "edited"], [n("imagesGenerated"), "drawn"], [n("picturesPostered"), "postered"]]) ? `: ${facts([[n("imagesCropped"), "cropped"], [n("imagesEdited"), "edited"], [n("imagesGenerated"), "drawn"], [n("picturesPostered"), "postered"]])}` : ""}` : "",
        of("gathered before a drawing: ", [[n("picturesGatheredSponsor"), "from the sponsor's site"], [n("picturesGatheredPage"), "from the page's picture for sharing"], [n("picturesGatheredSearch"), "by search"]]),
        of("pictures taken: ", [[n("picturesFromPerformer"), "from a performer search"], [n("picturesFromTrailer"), "from a trailer"], [n("picturesFromCheckPage"), "from the check's page"]]),
        of("searches: ", [[n("pictureSearches"), "for pictures"], [n("performerSearches"), "for performers"]]),
        of("candidates passed over: ", [[n("picturesRefused"), "refused"], [n("picturesSmall"), "too small"], [n("picturesStrip"), "strips"], [n("picturesUndecoded"), "not decodable"]]),
        facts([[n("imagesEditRejected"), "edits rejected"]]),
      ),
    },
    {
      step: "check",
      lines: lines(
        n("checkCalls") ? `${counted(n("checkCalls"))} cards checked${n("checkUnanswered") ? `, ${counted(n("checkUnanswered"))} unanswered` : ""}` : "",
        text("checkFixes") ? `fixed: ${text("checkFixes")}` : "",
        text("flagsRaised") ? `flagged: ${text("flagsRaised")}` : "",
        text("notesRaised") ? `noted: ${text("notesRaised")}` : "",
      ),
    },
    {
      step: "model usage",
      lines: lines(
        ...usage.map(([key, u]) => {
          const words = key.split(" ");
          const spent = u && typeof u === "object" ? u : {};
          const num = (k) => (typeof spent[k] === "number" ? spent[k] : 0);
          if (!num("calls")) return "";
          const minutes = num("latencyMs") ? `, ${Math.round(num("latencyMs") / 60_000).toLocaleString("en-US")} min` : "";
          const extra = facts([[num("thinkingTokens"), "thinking"], [num("failed"), "failed"], [num("fallbacks"), "fell back"], [num("schemaRetries"), "asked again for their shape"]]);
          return `${words[0]} · ${words.at(-1)}: ${counted(num("calls"))} calls, ${counted(num("promptTokens")) ?? 0} tokens in, ${counted(num("outputTokens")) ?? 0} out${extra ? ` (${extra})` : ""}${minutes}`;
        }),
        facts([[n("outputsReused"), "answers reused from the same call before"]]),
        text("modelRefusals") ? `refused: ${text("modelRefusals")}` : "",
      ),
    },
  ];
  return steps.filter((s) => s.lines.length > 0);
}

/** The steps as the page shows them: a list of steps, each its facts. */
function madeList(counts) {
  const steps = madeSteps(counts);
  if (!steps.length) return null;
  return el("ol", { class: "made-steps" }, ...steps.map((s) => el("li", {}, el("h3", {}, s.step), el("ul", {}, ...s.lines.map((line) => el("li", {}, line))))));
}

/** The foot of Review: how the shown issue was made, from its run's counts; nothing when the daemon gives none. */
function renderMade() {
  if (!ui.made) return;
  const list = madeList(state && state.issueRun && state.issueRun.counts);
  ui.made.hidden = !list;
  ui.madeSteps.replaceChildren(...(list ? [list] : []));
}

/* ---------- the shell (plan 40e2dc3, phase 3) ---------- */

const VIEWS = ["make", "review", "publish", "settings"];

/** The view the address asks for; with none, Review when there is an issue to review, else Make. */
function viewOf() {
  const asked = location.hash.replace(/^#/, "");
  if (VIEWS.includes(asked)) return asked;
  return state && !state.issue ? "make" : "review";
}

/** Only the chosen view is shown, and only to the owner; a reader is shown Review's issue alone. */
function showView() {
  const shell = Boolean(state) && canAsk();
  if (ui.shell) ui.shell.hidden = !shell;
  // Review's foot leads to Publish where the steps are shown (plan 08259fa (3)); the copy says publishing is the mini's.
  if (ui.reviewNext) ui.reviewNext.hidden = !shell;
  if (ui.publishWhere) ui.publishWhere.hidden = !(state && state.mirror);
  // A card is edited on the mini's page alone (plan 1a65511): on the copy, a tap on one does nothing, so Review says so.
  if (ui.reviewWhere) ui.reviewWhere.hidden = !(state && state.mirror && state.issue);
  const view = shell ? viewOf() : "review";
  for (const node of document.querySelectorAll("main > [data-view]")) node.hidden = node.dataset.view !== view;
  if (ui.filter) ui.filter.hidden = !(state && state.issue && (view === "review" || view === "publish"));
  for (const a of ui.shell ? ui.shell.querySelectorAll("a[data-view]") : []) {
    if (a.dataset.view === view) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  barHeight();
  if (shell && view === "settings" && ui.guidance && !ui.guidance.hidden) void loadGuidance(shownFriday());
}

/** The fixed shell's height, which an anchor scrolls below (the stylesheet's scroll-padding); 0 when it is not shown. */
function barHeight() {
  const height = ui.shell && !ui.shell.hidden ? ui.shell.offsetHeight : 0;
  document.documentElement.style.setProperty("--bar", `${height}px`);
}
window.addEventListener("resize", barHeight);

window.addEventListener("hashchange", () => {
  showView();
  if (viewOf() === "publish") void loadPreview();
});

/** The weekend the views are of: the header's choice, else the issue's, else the coming one. */
function shownFriday() {
  return chosen || (state && state.issue && state.issue.weekend && state.issue.weekend.fri) || (state && state.weekend && state.weekend.fri) || null;
}

/** A weekend from its Friday: the page's line names it before its issue is made. */
function weekendOf(friday) {
  const day = (n) => new Date(Date.parse(`${friday}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  return { fri: friday, sat: day(1), sun: day(2) };
}

/**
 * The run chip, while a run goes: what it is, its weekend, and its stage with how far (plan 316f530). After a make
 * the model refused, set aside (plan 2f92b11): that, until a run goes again.
 */
function chip() {
  if (!ui.chip) return;
  const status = state && state.status;
  const running = Boolean(status && status.running) && canAsk();
  const refused = !running && canAsk() ? modelReason(setAside()) : null;
  ui.chip.hidden = !running && !refused;
  const said = running ? progressLine(status) : "";
  ui.chip.textContent = refused ? `Set aside: ${refused}` : said;
  if (ui.runProgress) ui.runProgress.textContent = running ? said : "";
}

function progressLine(status) {
  const what = status.why === "preview" ? "Previewing" : status.why === "finish-pictures" ? "Finishing pictures" : status.why === "web" ? "Publishing to the web" : "Making";
  const of = status.friday ? ` ${new Date(`${status.friday}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}` : "";
  const stage = status.stage && typeof status.stage.name === "string" ? status.stage : null;
  const far = stage && Number.isInteger(stage.done) && Number.isInteger(stage.total) && stage.total > 0 ? ` ${stage.done}/${stage.total}` : "";
  return `${what}${of}${stage ? ` · ${stage.name}${far}` : "…"}`;
}

/** The words for a flag's kind (check.ts's FLAG_KINDS). */
const FLAG_WORDS = {
  "picture-drawn": "picture drawn",
  "picture-poster": "a poster in place of a picture",
  "time-search-only": "time from a search alone",
  "times-rank": "start by the curator order",
  "place-unchecked": "place not checked",
  "place-instruction": "place given only on asking",
  merged: "merged",
  "no-own-page": "no page of its own",
  "source-changed": "source changed since your edit",
  "check-unresolved": "the check could not fix it",
  conflict: "an edit not applied",
};

/**
 * "Needs a look" (plans 40e2dc3, e47f47f): the cards the machine could not resolve, each flag with why and what was
 * tried, linked to its card. Its count is the autonomy measure, so it is said at zero too.
 */
function needsLook(issue) {
  if (!ui.needsLook) return;
  ui.flagged.replaceChildren();
  if (ui.gapCards) {
    ui.gapCards.replaceChildren();
    ui.gapCards.hidden = true;
  }
  ui.needsLook.hidden = !(canAsk() && issue);
  if (ui.needsLook.hidden) return;
  const cards = Array.isArray(issue.happenings) ? issue.happenings : [];
  // Plan 55590a9: what the owner can act on is counted; a drawing, a poster (90d8eab) and no own page are the pipeline's open gaps,
  // said apart, each linked to its cards.
  const acting = (h) => (Array.isArray(h.flags) ? h.flags : []).filter((f) => !GAP_KINDS.includes(f.kind));
  const flagged = cards.filter((h) => acting(h).length > 0);
  ui.needsLookH.textContent = flagged.length ? `${flagged.length} need${flagged.length === 1 ? "s" : ""} a look` : "nothing needs a look";
  gapsLine(cards);
  for (const h of flagged) {
    const flags = el("ul", {});
    for (const f of acting(h)) {
      const tried = Array.isArray(f.tried) && f.tried.length ? ` (tried: ${f.tried.join(", ")})` : "";
      flags.append(el("li", { "data-flag": String(f.kind) }, `${FLAG_WORDS[f.kind] || String(f.kind)}: ${String(f.reason || "")}${tried}`));
    }
    ui.flagged.append(el("li", { "data-card": h.id }, el("a", { href: `#h-${h.id}`, "data-to": h.id }, h.title), flags));
  }
}

/** The kinds that are the pipeline's open gaps, not the owner's to act on (plan 55590a9). */
const GAP_KINDS = ["picture-drawn", "picture-poster", "no-own-page"];
const GAP_WORDS = { "picture-drawn": "drawn", "picture-poster": "postered", "no-own-page": "without an own page" };

/** "40 drawn, 41 without an own page: the pipeline's open gaps", each number a link listing its cards. */
function gapsLine(cards) {
  if (!ui.gaps) return;
  ui.gaps.replaceChildren();
  const of = (kind) => cards.filter((h) => (Array.isArray(h.flags) ? h.flags : []).some((f) => f.kind === kind));
  const parts = GAP_KINDS.map((kind) => [kind, of(kind)]).filter(([, list]) => list.length > 0);
  ui.gaps.hidden = parts.length === 0;
  parts.forEach(([kind, list], i) => {
    const count = el("a", { href: "#", "data-gap": kind }, String(list.length));
    count.addEventListener("click", (event) => {
      event.preventDefault();
      const showing = !ui.gapCards.hidden && ui.gapCards.dataset.gap === kind;
      ui.gapCards.replaceChildren();
      ui.gapCards.hidden = showing;
      ui.gapCards.dataset.gap = showing ? "" : kind;
      if (!showing) for (const h of list) ui.gapCards.append(el("li", { "data-card": h.id }, el("a", { href: `#h-${h.id}`, "data-to": h.id }, h.title)));
    });
    ui.gaps.append(...(i > 0 ? [", "] : []), count, ` ${GAP_WORDS[kind]}`);
  });
  if (parts.length) ui.gaps.append(": the pipeline's open gaps");
}

// A flag's card is in Review: to it, without leaving the view.
for (const list of [ui.flagged, ui.gapCards])
  if (list)
    list.addEventListener("click", (event) => {
      const to = event.target && event.target.closest ? event.target.closest("a[data-to]") : null;
      if (!to) return;
      event.preventDefault();
      const target = document.getElementById(`h-${to.dataset.to}`);
      if (target && target.scrollIntoView) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });

/** A card's controls open when the card is tapped (not its links), and close again on a second tap. */
function opensOnTap(made, box) {
  box.hidden = true;
  made.classList.add("tappable");
  made.setAttribute("tabindex", "0");
  made.setAttribute("aria-expanded", "false");
  const toggle = () => {
    box.hidden = !box.hidden;
    box.open = !box.hidden;
    made.setAttribute("aria-expanded", String(!box.hidden));
  };
  made.addEventListener("click", (event) => {
    if (event.target && event.target.closest && event.target.closest("a")) return;
    toggle();
  });
  made.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target === made) toggle();
  });
}

const SOURCE_STATES = { ok: "read", empty: "read; nothing for this weekend", failed: "could not be read", walled: "behind a wall", skipped: "not read" };

/** ⚙ Sources: each configured source, its state in the issue shown and how far it is curated; the troubled ones first. */
function sourceHealth() {
  if (!ui.sourceHealth) return;
  ui.sourceHealth.replaceChildren();
  const inIssue = state.issue && Array.isArray(state.issue.sources) ? state.issue.sources : [];
  const listed = Array.isArray(state.sources) && state.sources.length ? state.sources : inIssue;
  const rows = listed
    .filter((s) => s && typeof s.id === "string")
    .map((s) => {
      const found = inIssue.find((i) => i.id === s.id);
      return { source: { ...s, ...(found || {}) }, state: found ? found.state || "ok" : null };
    });
  const rank = (r) => (r.state === "ok" || r.state === "empty" ? 1 : 0);
  rows.sort((a, b) => rank(a) - rank(b));
  if (!rows.length) ui.sourceHealth.append(el("li", { class: "quiet" }, "No sources yet."));
  for (const { source, state: read } of rows) {
    const curated = source.curated && source.curated !== "yes" ? (source.curated === "questionable" ? ", not curated per item" : ", evidence only") : "";
    const said = read === null ? "not in this edition" : SOURCE_STATES[read] || read;
    ui.sourceHealth.append(el("li", { "data-source": source.id, "data-state": read || "absent" }, source.url ? link(source.url, source.label || source.id) : el("span", {}, source.label || source.id), el("span", { class: read === "ok" || read === "empty" ? "quiet" : "trouble" }, ` — ${said}${curated}`)));
  }
}

/* ---------- Publish (plan 316f530) ---------- */

/** The chosen weekend's newest preview and what was published of it, then the view drawn again. */
async function loadPreview() {
  if (!state || !canAsk()) return;
  const friday = shownFriday();
  if (!friday) return;
  // No preview is a 404 no_preview, whose body still says a preview that failed (plan 99b79c6).
  const got = async (path, missing = "") => {
    try {
      const response = await api(path);
      if (response.ok) return await response.json();
      const body = missing && response.status === 404 ? await response.json() : null;
      return body && body.error === missing ? body : null;
    } catch (error) {
      if (error.unauthorized) askForToken();
      return null;
    }
  };
  const [made, history, onWeb] = await Promise.all([
    got(`/api/bmoretgif/${encodeURIComponent(friday)}/preview`, "no_preview"),
    state.mirror ? null : got(`/api/bmoretgif/publishes?friday=${encodeURIComponent(friday)}`),
    state.mirror ? null : got(`/api/bmoretgif/${encodeURIComponent(friday)}/web`),
  ]);
  if (friday !== shownFriday()) return;
  web = onWeb && typeof onWeb === "object" ? onWeb : null;
  preview = made && made.preview && Number.isInteger(made.preview.n) ? made.preview : null;
  previewFailed = made && made.failed && typeof made.failed.msg === "string" && made.failed.msg.trim() ? made.failed : null;
  publishes = history && Array.isArray(history.publishes) ? history.publishes : null;
  renderPublish();
}

function renderPublish() {
  if (!ui.pages) return;
  const friday = shownFriday();
  ui.pages.replaceChildren();
  // A failed press says so first, its message as the daemon gives it; the preview's own sentence follows.
  const failed = previewFailed ? `The last preview, ${shortTime(previewFailed.at) || "at a time not given"}, failed: ${previewFailed.msg.trim().replace(/\.$/, "")}. ` : "";
  if (!preview) {
    ui.previewState.textContent = failed + (state && state.mirror ? "No preview of this weekend has been copied here." : "No preview of this weekend yet: make one to see its pages as they will print.");
  } else {
    const pages = Number.isInteger(preview.pages) ? preview.pages : 0;
    const now = preview.current === true ? "It is of the edition as it is now." : "The edition has changed since: make another to see it as it is.";
    // The filter by the preview's card pages (plan ef71ef8): front, key and section pages always; a page whose card is
    // not in the issue shown is shown. A preview from before `cards` shows every page.
    const byPage = Array.isArray(preview.cards) ? new Map(preview.cards.filter((c) => c && Number.isInteger(c.page)).map((c) => [c.page, c.id])) : null;
    const issue = state && state.issue;
    const byId = new Map((issue && Array.isArray(issue.happenings) ? issue.happenings : []).map((h) => [h.id, h]));
    const pageShown = (k) => {
      if (!byPage || !readerFilter.active() || !byPage.has(k)) return true;
      const happening = byId.get(byPage.get(k));
      return !happening || readerFilter.cardPasses(happening, issue.weekend);
    };
    const shownPages = [];
    for (let k = 1; k <= Math.min(pages, 200); k++) if (pageShown(k)) shownPages.push(k);
    const filtered = !readerFilter.active() ? "" : byPage ? ` Showing ${shownPages.length} of its ${pages} pages with the filter.` : " The filter needs a new preview: this one shows every page.";
    ui.previewState.textContent = `${failed}Preview ${preview.n}, made ${shortTime(preview.at)}: ${pages} page${pages === 1 ? "" : "s"}. ${now}${preview.published ? " Published." : ""}${filtered}`;
    for (const k of shownPages) ui.pages.append(pageFor(friday, preview.n, k));
  }
  ui.historyBlock.hidden = !Array.isArray(publishes);
  ui.history.replaceChildren();
  for (const p of publishes || []) {
    const item = el("li", {}, `${shortTime(p.at)}: `, link(p.doc_url, "the doc") || "the doc", " · ", link(p.pdf_url, "the PDF") || "the PDF", Number.isInteger(p.preview_n) ? ` (preview ${p.preview_n})` : "");
    ui.history.append(item);
  }
  if (Array.isArray(publishes) && !publishes.length) ui.history.append(el("li", { class: "quiet" }, "Not published yet."));
  webLine();
}

/**
 * The weekend's newest publish to Drive (plan 5c7455f): it may go to the web once its PDF exists and the newest
 * preview is the one it published, still of the issue as it is. Null when that is not so, with why in `why`.
 */
function webReady() {
  const newest = (Array.isArray(publishes) ? publishes : []).filter((p) => p && safeUrl(p.pdf_url)).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
  if (!newest) return { ready: false, why: "after Publish to Drive" };
  if (!preview || preview.current !== true || !Number.isInteger(newest.preview_n) || preview.n !== newest.preview_n) return { ready: false, why: "after a current preview is published to Drive" };
  return { ready: true, why: "" };
}

/** Publish to the web's button and the line of where the weekend stands on the public site. */
function webLine() {
  if (!ui.publishWeb) return;
  const running = Boolean((state && state.status && state.status.running) || (web && web.running === true));
  const { ready, why } = webReady();
  ui.publishWeb.disabled = running || !ready || !(state && !state.mirror);
  ui.publishWebWhy.textContent = running && web && web.running === true ? "publishing…" : why;
  ui.publishWebWhy.hidden = !ui.publishWebWhy.textContent;
  ui.webState.replaceChildren();
  if (!web || (state && state.mirror)) {
    ui.webState.hidden = true;
    return;
  }
  const live = safeUrl(web.url);
  const url = live ? live.toString() : null;
  const failed = web.failed && typeof web.failed.msg === "string" && web.failed.msg.trim() && !(web.at && web.failed.at && String(web.failed.at) < String(web.at)) ? web.failed : null;
  const parts = [];
  if (web.running === true) parts.push("Publishing to the web…");
  else if (failed) parts.push(`The last publish to the web, ${shortTime(failed.at) || "at a time not given"}, failed: ${failed.msg.trim().replace(/\.$/, "")}. `);
  if (!(web.running === true) && web.at && url) parts.push(`On the web since ${shortTime(web.at)}: `, link(url, url.replace(/^https?:\/\//, "")) || url);
  else if (!(web.running === true) && !failed && ready) parts.push("Not on the web yet.");
  ui.webState.append(...parts);
  ui.webState.hidden = parts.length === 0;
}

/** A page of the preview: the daemon's route, or what the hosted copy gives for it. */
function pageFor(friday, n, k) {
  const attrs = { class: "page", alt: `Page ${k}`, loading: "lazy" };
  if (typeof globalThis.bmoretgifPreviewPage !== "function") return el("img", { ...attrs, src: `/api/bmoretgif/${encodeURIComponent(friday)}/preview/pages/${k}.jpg?n=${n}` });
  const img = el("img", attrs);
  Promise.resolve(globalThis.bmoretgifPreviewPage(friday, k))
    .then((src) => {
      if (typeof src === "string" && /^data:image\/(jpeg|png);base64,/.test(src)) img.setAttribute("src", src);
      else img.replaceWith(el("div", { class: "page none" }, `Page ${k} was not copied here.`));
    })
    .catch(() => img.replaceWith(el("div", { class: "page none" }, `Page ${k} could not be read.`)));
  return img;
}

if (ui.makePreview)
  ui.makePreview.addEventListener("click", async () => {
    const friday = shownFriday();
    if (!friday) return;
    ui.makePreview.disabled = true;
    try {
      const response = await api(`/api/bmoretgif/${encodeURIComponent(friday)}/preview`, "POST", { by: BY });
      if (response.status === 202) {
        note("");
        following = "preview";
        if (state) state.status = { running: true, why: "preview", friday, stage: { name: "lay out" } };
        render();
        startPolling();
        return;
      }
      note(response.status === 409 ? "A run is already going." : await refusal(response, "Previewing"));
      ui.makePreview.disabled = false;
    } catch (error) {
      ui.makePreview.disabled = false;
      if (error.unauthorized) return askForToken();
      note(`Previewing did not start: ${error.message}`);
    }
  });

/* ---------- the editable stage: the owner's controls (plans 63f5e3c, 9e332f5, 589b9a4) ---------- */

/** The sections a card moves to; standing as the issue's own heading says it (plan 030a00d, card (g)): its rows, not a card. */
const SECTION_NAMES = { "one-weekend": "one-weekend", "multi-weekend": "multi-weekend", "sold-out": "sold out", standing: "standing happenings this weekend" };
const KIND_WORDS = { image: "picture", include: "included", exclude: "left out", section: "section", duplicate: "merged", prompt: "prompt" };
const RULE_WORDS = { "never-primary": "never its page", exclude: "always left out", crop: "pictures cropped", "merge-with": "one happening with", section: "always in" };
const KEY_WORDS = { sponsor_host: "the sponsor", curator: "the curator", venue: "the venue", happening: "the happening" };

/** A card the owner can edit: on the daemon, to the owner, in an issue whose cards name their registry row. */
function editable(card) {
  return Boolean(state && state.operator === true && !state.mirror && card && typeof card.id === "string" && "registryId" in card);
}

function option(value, words, selected = false) {
  const node = el("option", { value }, words);
  if (selected) node.selected = true;
  return node;
}

/** One edit posted; the page then shows the issue as now written, and what the daemon said. */
async function edit(friday, key, body, button) {
  if (button) button.disabled = true;
  try {
    const response = await api(`/api/bmoretgif/${encodeURIComponent(friday)}/cards/${encodeURIComponent(key)}/edits`, "POST", body);
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (button) button.disabled = false;
      const notes = Array.isArray(answer.notes) && answer.notes.length ? ` (${answer.notes.join("; ")})` : "";
      return note(response.status === 403 ? "Editing is for the owner only." : `Not kept: ${answer.message || `the daemon answered ${response.status}`}${notes}`);
    }
    const said = [answer.conflict ? `Kept, but not applied: ${answer.conflict}.` : "Kept.", ...(Array.isArray(answer.notes) ? answer.notes.map((n) => `${n[0].toUpperCase()}${n.slice(1)}.`) : [])].join(" ");
    await load();
    note(said);
  } catch (error) {
    if (button) button.disabled = false;
    if (error.unauthorized) return askForToken();
    note(`Not kept: ${error.message}`);
  }
}

/** A POST that changes what the page shows, then the page again. */
async function act(path, body, done, button) {
  if (button) button.disabled = true;
  try {
    const response = await api(path, "POST", body);
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (button) button.disabled = false;
      return note(response.status === 404 && /distil/.test(path) ? "Distilling the notes is not available yet." : `Not done: ${answer.message || `the daemon answered ${response.status}`}`);
    }
    await load();
    note(done);
  } catch (error) {
    if (button) button.disabled = false;
    if (error.unauthorized) return askForToken();
    note(`Not done: ${error.message}`);
  }
}

/** Under a card: what was edited, any edit left unapplied and why, the preferences it met, each edit's undo. */
function marks(happening, friday) {
  const edited = happening.edited;
  const said = [];
  if (happening.overrode) said.push(`included by you over: ${excludedWhy(happening.overrode)}`);
  if (edited && Array.isArray(edited.kinds) && edited.kinds.length) said.push(`edited: ${edited.kinds.map((k) => KIND_WORDS[k] || k).join(", ")}`);
  if (edited && edited.sourceChanged) said.push("source changed since your edit");
  for (const c of (edited && edited.conflicts) || []) said.push(`not applied (${KIND_WORDS[c.kind] || c.kind}): ${c.why}`);
  if (Array.isArray(happening.preferences) && happening.preferences.length) said.push(`by your "always" ${happening.preferences.map((id) => `#${id}`).join(", ")}`);
  // What the machine did that is no defect (run 21's ruling J): a note, not "needs a look".
  for (const n of Array.isArray(happening.notes) ? happening.notes : []) said.push(`${FLAG_WORDS[n.kind] || String(n.kind)}: ${String(n.reason || "")}`);
  const ids = (edited && Array.isArray(edited.ids) ? edited.ids : []).filter((id) => Number.isInteger(id));
  if (!said.length && !ids.length) return null;
  const line = el("p", { class: "marks", "data-card": happening.id }, said.join(" · "));
  for (const id of ids) {
    const undo = el("button", { type: "button", class: "undo", "data-edit": String(id) }, `Undo #${id}`);
    undo.addEventListener("click", () => void act(`/api/bmoretgif/${encodeURIComponent(friday)}/edits/${id}/retire`, undefined, `Edit #${id} undone.`, undo));
    line.append(" ", undo);
  }
  return line;
}

function excludedWhy(reason) {
  const words = {
    uncurated: "no curated source highlighted it",
    exhibition: "an exhibition that opened before this weekend",
    "early-friday": "it is over by 2:30 p.m. Friday",
    standing: "a standing happening",
    "outside-city": "its place is outside Baltimore City",
    unplaced: "its place could not be found on the map",
    "no-start-time": "no start time could be found for it this weekend",
    "not-this-weekend": "its sources put it on another date, or say it has ended",
    "wrong-day": "its curators list it for a day it is not held",
    "nothing-to-attend": "nothing to attend beyond the place being open",
    operator: "you left it out",
    preference: "you always leave these out",
  };
  return words[reason] || reason;
}

/** The "always" choice beside a control: this week only, or a standing rule keyed by what the card names. */
function alwaysChoice(label, keys) {
  return el("select", { class: "always", "aria-label": label }, option("", "this week only"), ...keys.map(([kind, words]) => option(kind, `always: ${words}`)));
}

/** Beside a card: its prompt box and its controls. */
function editor(happening, friday, all) {
  const box = el("details", { class: "editor", "data-card": happening.id }, el("summary", {}, "Edit this card"));
  const noRow = happening.registryId === null || happening.registryId === undefined;

  // The prompt: anything else, in the owner's words; a sponsor never to be its page again, if asked.
  const words = el("textarea", { name: "prompt", rows: "2", maxlength: "2000", "aria-label": `Your instruction for ${happening.title}`, placeholder: "shorter · crop out the sponsor logos · the theatre's own page" });
  const bar = el("select", { class: "always", "aria-label": "Keep it as a rule" }, option("", "this week only"), option("never-primary", "and never this sponsor as its page"));
  const apply = el("button", { type: "submit" }, "Apply");
  const form = el("form", { class: "prompt" }, words, bar, apply);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const prompt = words.value.trim();
    if (!prompt) return;
    void edit(friday, happening.id, { kind: "prompt", prompt, ...(bar.value ? { remember: { key_kind: "sponsor_host", rule: "never-primary" } } : {}) }, apply);
  });
  box.append(form);

  // Another picture: one of its own candidates.
  const candidates = Array.isArray(happening.candidates) ? happening.candidates : [];
  if (candidates.length > 1) {
    const now = basename(happening.image && happening.image.path);
    const row = el("div", { class: "candidates", role: "group", "aria-label": "Another picture" });
    for (const c of candidates) {
      const file = basename(c.path);
      if (!/^[a-z0-9-]+\.jpg$/.test(file)) continue;
      const pick = el("button", { type: "button", class: "candidate", "aria-pressed": file === now ? "true" : "false", "aria-label": `The picture from ${c.from === "primary" ? "its own page" : sourceLabel(c.source)}` }, el("img", { src: `/api/bmoretgif/images/${encodeURIComponent(friday)}/candidates/${encodeURIComponent(file)}`, alt: "", loading: "lazy" }));
      pick.addEventListener("click", () => void edit(friday, happening.id, { kind: "image", control: { candidate: c.path } }, pick));
      row.append(pick);
    }
    box.append(row);
  }

  // Leave it out: this week, or always by what it names.
  const outAlways = alwaysChoice("Leave it out always", [["happening", "this happening"], ["sponsor_host", "this sponsor"], ["venue", "this venue"]]);
  const out = el("button", { type: "button", class: "exclude" }, "Leave out");
  out.addEventListener("click", () => void edit(friday, happening.id, { kind: "exclude", ...(outAlways.value ? { remember: { key_kind: outAlways.value, rule: "exclude" } } : {}) }, out));
  box.append(el("p", { class: "control" }, out, " ", outAlways));

  // Another section.
  const section = el("select", { "aria-label": "Its section" }, ...Object.entries(SECTION_NAMES).map(([value, words]) => option(value, words, value === happening.section)));
  const sectionAlways = alwaysChoice("Its section always", [["happening", "this happening"]]);
  const move = el("button", { type: "button", class: "section" }, "Move");
  move.addEventListener("click", () => void edit(friday, happening.id, { kind: "section", control: { section: section.value }, ...(sectionAlways.value ? { remember: { key_kind: "happening", rule: "section", value: section.value } } : {}) }, move));
  // One that is another: the card it repeats.
  const others = all.filter((h) => h.id !== happening.id && Number.isInteger(h.registryId));
  const same = el("select", { "aria-label": "The card it repeats" }, option("", "same happening as…"), ...others.map((h) => option(String(h.registryId), h.title)));
  const sameAlways = alwaysChoice("One happening always", [["happening", "these two"]]);
  const merge = el("button", { type: "button", class: "duplicate" }, "Merge");
  merge.addEventListener("click", () => {
    if (!same.value) return;
    const of = Number(same.value);
    void edit(friday, happening.id, { kind: "duplicate", control: { duplicateOf: of }, ...(sameAlways.value ? { remember: { key_kind: "happening", rule: "merge-with", value: of } } : {}) }, merge);
  });
  for (const control of [section, sectionAlways, move, same, sameAlways, merge]) if (noRow) control.disabled = true;
  box.append(el("p", { class: "control" }, section, " ", sectionAlways, " ", move));
  if (others.length) box.append(el("p", { class: "control" }, same, " ", sameAlways, " ", merge));
  if (noRow) box.append(el("p", { class: "quiet" }, "This run recorded no registry row for it, so it cannot be moved or merged."));
  return box;
}

/**
 * One standing happening: its title or label, its venue, its repeat line, the record's links (an http(s) one linked,
 * a bare host or a platform's word, as the record keeps them, as text), and when it was last seen.
 */
function standingRow(row) {
  const links = (Array.isArray(row.links) ? row.links : []).filter((value) => typeof value === "string" && value.trim());
  const parts = links.flatMap((value, i) => [i > 0 ? " · " : "", safeUrl(value) ? link(value) : el("span", {}, value.trim())]);
  const seen = seenDay(row.lastSeen);
  return el(
    "li",
    { class: "standing-row" },
    el("strong", {}, row.title),
    row.venue ? `, ${row.venue}` : "",
    typeof row.words === "string" && row.words.trim() ? ` — ${row.words.trim()}` : "",
    parts.length ? el("span", { class: "links" }, " ", ...parts) : null,
    seen ? el("span", { class: "quiet" }, ` (last seen ${seen})`) : null,
  );
}

/** "Nov 2" for a day or a time; a bare day is that day wherever the page is read. Null when it is neither. */
function seenDay(value) {
  if (typeof value !== "string") return null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return Number.isNaN(day.getTime()) ? null : day.toLocaleDateString([], { month: "short", day: "numeric" });
}

/**
 * One left out: its title linked to where to judge it, why, the place the city test was decided on, and its curators;
 * in a group, whose line already says why and whose, only its title and place.
 */
function leftOutLine(item, via, friday, grouped = false) {
  const title = item.url && safeUrl(item.url) ? link(item.url, item.title) : el("strong", {}, item.title);
  const place = item.place && item.place.name ? (item.place.mapsUrl ? link(item.place.mapsUrl, item.place.name) : item.place.name) : null;
  const line = el("li", {}, title, grouped ? "" : ` — ${item.why || excludedWhy(item.reason)}`, place ? ": " : "", place, place && item.place.address ? `, ${item.place.address}` : "", via ? ` (via ${via})` : "");
  // The judgment's own words under it (a wrong day's listing and its quote, what there is to attend), as sold out's are.
  if (typeof item.detail === "string" && item.detail.trim()) line.append(el("p", { class: "evidence" }, item.detail.trim()));
  if (editable(item)) line.append(...leftOutControls(item, friday));
  return line;
}

/** Beside one left out: its include, waiting for the next assembly, and its edits' undo. */
function leftOutControls(item, friday) {
  const parts = [];
  const edited = item.edited;
  if (edited && edited.pending) parts.push(el("span", { class: "marks" }, ` — ${edited.pending}`));
  for (const c of (edited && edited.conflicts) || []) parts.push(el("span", { class: "marks" }, ` — not applied: ${c.why}`));
  const ids = (edited && Array.isArray(edited.ids) ? edited.ids : []).filter((id) => Number.isInteger(id));
  for (const id of ids) {
    const undo = el("button", { type: "button", class: "undo", "data-edit": String(id) }, `Undo #${id}`);
    undo.addEventListener("click", () => void act(`/api/bmoretgif/${encodeURIComponent(friday)}/edits/${id}/retire`, undefined, `Edit #${id} undone.`, undo));
    parts.push(" ", undo);
  }
  if (!edited || !edited.pending) {
    const include = el("button", { type: "button", class: "include", "data-card": item.id }, "Include");
    include.addEventListener("click", () => void edit(friday, item.id, { kind: "include" }, include));
    parts.push(" ", include);
  }
  return parts;
}

/** What the edits taught: this weekend's edits by kind (week over week when the daemon gives it), the notes, the rules. */
async function loadGuidance(friday) {
  const get = async (path) => {
    try {
      const response = await api(path);
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  };
  const [edits, trend, notes, preferences] = await Promise.all([get(`/api/bmoretgif/${encodeURIComponent(friday)}/edits`), get("/api/bmoretgif/edits/trend"), get("/api/bmoretgif/notes"), get("/api/bmoretgif/preferences")]);
  const live = edits && Array.isArray(edits.edits) ? edits.edits : [];
  const byKind = {};
  for (const e of live) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
  const kinds = Object.entries(byKind).map(([kind, n]) => `${n} ${KIND_WORDS[kind] || kind}`);
  // The trend as [{friday, kind, n}], bare or under `trend`.
  const weeks = Array.isArray(trend) ? trend : trend && Array.isArray(trend.trend) ? trend.trend : [];
  const totals = {};
  for (const w of weeks) if (/^\d{4}-\d{2}-\d{2}$/.test(w.friday) && Number.isInteger(w.n)) totals[w.friday] = (totals[w.friday] || 0) + w.n;
  const series = Object.keys(totals).sort().map((f) => `${f}: ${totals[f]}`);
  ui.trend.textContent = `This weekend: ${live.length} edit${live.length === 1 ? "" : "s"}${kinds.length ? ` (${kinds.join(", ")})` : ""}.${series.length > 1 ? ` By weekend: ${series.join(" · ")}.` : ""}`;

  ui.notes.replaceChildren();
  const noteRows = notes && Array.isArray(notes.notes) ? notes.notes : [];
  if (!noteRows.length) ui.notes.append(el("li", { class: "quiet" }, "No notes yet."));
  for (const n of noteRows) {
    const words = el("span", {}, `${n.stage}: ${n.text}`);
    const reword = el("button", { type: "button", class: "reword", "data-note": String(n.id) }, "Reword");
    const retire = el("button", { type: "button", class: "retire", "data-note": String(n.id) }, "Retire");
    const item = el("li", {}, words, " ", reword, " ", retire);
    reword.addEventListener("click", () => {
      const input = el("input", { type: "text", value: n.text, "aria-label": "The note's new words" });
      const save = el("button", { type: "button" }, "Save");
      save.addEventListener("click", () => {
        const text = input.value.trim();
        if (text) void act(`/api/bmoretgif/notes/${n.id}/reword`, { text }, "The note is reworded.", save);
      });
      item.replaceChildren(input, " ", save);
    });
    retire.addEventListener("click", () => void act(`/api/bmoretgif/notes/${n.id}/retire`, undefined, "The note is retired.", retire));
    ui.notes.append(item);
  }

  ui.preferences.replaceChildren();
  const rules = preferences && Array.isArray(preferences.preferences) ? preferences.preferences : [];
  if (!rules.length) ui.preferences.append(el("li", { class: "quiet" }, "None yet."));
  for (const p of rules) {
    const value = p.rule === "section" ? ` ${SECTION_NAMES[p.value] || p.value}` : p.rule === "merge-with" ? ` #${p.value}` : "";
    const retire = el("button", { type: "button", class: "retire", "data-preference": String(p.id) }, "Retire");
    retire.addEventListener("click", () => void act(`/api/bmoretgif/preferences/${p.id}/retire`, undefined, `"Always" #${p.id} is retired.`, retire));
    ui.preferences.append(el("li", {}, `#${p.id} ${KEY_WORDS[p.key_kind] || p.key_kind} ${p.key}: ${RULE_WORDS[p.rule] || p.rule}${value}`, " ", retire));
  }
}

if (ui.distil) ui.distil.addEventListener("click", () => void act("/api/bmoretgif/notes/distil", {}, "The notes are distilled from your edits.", ui.distil));

/* ---------- start a run (plans 289b728, d4ec37c) ---------- */

/** Who may ask for a run: the owner on the tailnet page, and on the copy an account the requests' rules admit. */
function canAsk() {
  if (!state) return false;
  return state.mirror ? globalThis.bmoretgifCanRequest === true : state.operator === true;
}

/** The weekends a run may be asked for, as the daemon allows them: this one, the next four, the eight before. */
function runFridays(friday) {
  const at = (weeks) => new Date(Date.parse(`${friday}T12:00:00Z`) + weeks * 7 * 86_400_000).toISOString().slice(0, 10);
  const label = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return [
    [friday, `this weekend (${label(friday)})`],
    ...[1, 2, 3, 4].map((w) => [at(w), `the weekend of ${label(at(w))}`]),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((w) => [at(-w), `redo: the weekend of ${label(at(-w))}`]),
  ];
}

let runBuilt = false;

/**
 * The panel and the header's weekend, built once (a re-render keeps the owner's choices), its drafts listed on the
 * tailnet page. The weekends are a run's (runFridays), and any other the copy holds; the one shown is chosen.
 */
function runPanel() {
  if (!ui.run || !canAsk()) return;
  const friday = (state.weekend && state.weekend.fri) || (state.issue && state.issue.weekend && state.issue.weekend.fri);
  if (!runBuilt && friday) {
    const weekends = runFridays(friday);
    const shown = state.issue && state.issue.weekend ? state.issue.weekend.fri : null;
    for (const other of [...(Array.isArray(state.fridays) ? state.fridays : []), ...(shown ? [shown] : [])]) if (/^\d{4}-\d{2}-\d{2}$/.test(other) && !weekends.some(([f]) => f === other)) weekends.push([other, `the weekend of ${other}`]);
    for (const [value, words] of weekends) ui.friday.append(option(value, words, value === (chosen || shown || friday)));
    chosen = ui.friday.value;
    const sources = Array.isArray(state.sources) ? state.sources : state.issue && Array.isArray(state.issue.sources) ? state.issue.sources : [];
    // The sources as the daemon lists them (fc6c544): dragged, ticked and starred, saved on both pages (the daemon's
    // through its route, the copy's as a request the daemon answers). The issue's own list is shown, never saved.
    const editing = Array.isArray(state.sources);
    if (ui.runOrderHint) ui.runOrderHint.hidden = !editing;
    if (ui.runAll) ui.runAll.hidden = !editing;
    for (const s of sources) {
      if (typeof s.id !== "string") continue;
      const box = el("input", { type: "checkbox", value: s.id, "data-source": s.id });
      box.checked = s.enabled !== false;
      const row = el("div", { class: "source", "data-id": s.id });
      if (editing) {
        row.append(orderHandle(row, s));
        box.addEventListener("change", () => void saveSources(box));
      }
      row.append(el("label", {}, box, ` ${s.label || s.id}`));
      if (editing) row.append(starButton(s));
      row.append(readsLine(s));
      // How it is curated, in one sentence, when the config gives one (the owner's ask, 30 October).
      if (typeof s.curation === "string" && s.curation.trim()) row.append(el("span", { class: "curation quiet" }, s.curation.trim()));
      const submit = submitLine(s.submit);
      if (submit) row.append(submit);
      ui.runSources.append(row);
    }
    savedSources = editing ? sourceSettings() : null;
    ui.friday.addEventListener("change", () => {
      chosen = ui.friday.value;
      preview = null;
      publishes = null;
      previewFailed = null;
      void load();
      void loadDrafts();
      if (viewOf() === "publish") void loadPreview();
    });
    runBuilt = true;
    void loadDrafts();
  }
  ui.finishIssue.hidden = state.mirror || !(state.issue && state.issue.pictureStage === "later");
  ui.runDrafts.hidden = Boolean(state.mirror);
}

const ticked = () => [...ui.runSources.querySelectorAll("input[type=checkbox]")];

/* ---------- the curator order and what each source reads (plan 70d0de9) ---------- */

/** A finger holds a handle this long before it drags rather than scrolls, as on the front page. */
const HOLD_MS = 300;
/** What a source is, in a word (the owner's ask, 30 October). */
const SOURCE_KIND_WORDS = { page: "page", "article-list": "article list", rss: "feed", ics: "calendar", gcal: "calendar", json: "calendar", newsletter: "newsletter" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A link to an address exactly as the config has it, in a new tab: only an http(s) one. */
function addressLink(value, words) {
  return safeUrl(value) ? el("a", { href: value, target: "_blank", rel: "noopener noreferrer" }, words) : null;
}

/** When a source was last read, in UTC: "09:58Z" today, "Oct 29 21:07Z" another day; null when it cannot be read. */
function readAtWords(value, now = new Date()) {
  const at = typeof value === "string" ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const clock = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}Z`;
  return at.toISOString().slice(0, 10) === now.toISOString().slice(0, 10) ? clock : `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()} ${clock}`;
}

/**
 * What a source is and what it last read (the owner's ask, 30 October): its kind's word, then the page its newest
 * capture read written out whole as a link (a calendar's feed), and when and by which run; "never read" when none.
 */
function readsLine(source) {
  const kind = SOURCE_KIND_WORDS[source.kind] || "page";
  if (typeof source.lastRead !== "string" || !source.lastRead) return el("span", { class: "reads quiet" }, `${kind} · never read`);
  const link = addressLink(source.lastRead, source.lastRead);
  const when = readAtWords(source.lastReadAt);
  const run = Number.isInteger(source.lastReadRun) ? `run ${source.lastReadRun}` : null;
  const said = [when ? `read ${when}` : "read", run].filter(Boolean).join(", ");
  return el("span", { class: "reads quiet" }, `${kind} · `, ...(link ? [link, " · "] : []), said);
}

/**
 * Where a sponsor asks the source for a listing (plan 08259fa (1)), the last line of its background: "Submit:" and its
 * form or address, linked (an address in its own words), or "none (…)" as the config says it; nothing when it has none.
 */
function submitLine(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const said = value.trim();
  const mail = /^mailto:([^\s@/?]+@[^\s@/?]+\.[a-z]{2,})$/i.exec(said);
  const target = mail ? el("a", { href: said }, mail[1]) : safeUrl(said) ? el("a", { href: said, target: "_blank", rel: "noopener noreferrer" }, said) : /^none \([^()]{1,60}\)$/.test(said) ? said : null;
  return target ? el("span", { class: "submit quiet" }, "Submit: ", target) : null;
}

function sourceIds() {
  return [...ui.runSources.querySelectorAll(".source")].map((row) => row.dataset.id);
}

/** The order, ticks and stars as last saved: what a make that names no sources reads; null where nothing is saved. */
let savedSources = null;

/** The order, the ticked and the starred sources as they stand on the page. */
function sourceSettings() {
  const rows = [...ui.runSources.querySelectorAll(".source")];
  return {
    order: rows.map((row) => row.dataset.id),
    enabled: rows.filter((row) => row.querySelector("input[type=checkbox]").checked).map((row) => row.dataset.id),
    starred: rows.filter((row) => row.querySelector(".star")?.getAttribute("aria-pressed") === "true").map((row) => row.dataset.id),
  };
}

/** The page put back as `settings` say: rows in their order, each ticked and starred as they were. */
function showSettings(settings) {
  const rows = [...ui.runSources.querySelectorAll(".source")];
  for (const id of settings.order) {
    const row = rows.find((r) => r.dataset.id === id);
    if (row) ui.runSources.append(row);
  }
  for (const row of rows) {
    row.querySelector("input[type=checkbox]").checked = settings.enabled.includes(row.dataset.id);
    const star = row.querySelector(".star");
    if (star) starShown(star, settings.starred.includes(row.dataset.id));
  }
}

const sameSettings = (a, b) => ["order", "enabled", "starred"].every((k) => a[k].join(" ") === b[k].join(" "));

function sourcesSaid(text) {
  if (ui.runSourcesStatus) ui.runSourcesStatus.textContent = text || "";
}

/**
 * The sources as they stand, saved whole (PUT /api/bmoretgif/sources/order {order, enabled, starred}); on the copy, a
 * request the daemon answers, followed. Refused or unreachable, the page goes back to what was last saved. None
 * ticked is never sent: a make reads at least one.
 */
async function saveSources() {
  if (!savedSources) return;
  const before = savedSources;
  const now = sourceSettings();
  if (sameSettings(now, before)) return;
  if (now.enabled.length === 0) {
    showSettings(before);
    return sourcesSaid("Tick at least one source: a make reads the ticked ones.");
  }
  savedSources = now;
  try {
    const response = await api("/api/bmoretgif/sources/order", "PUT", now);
    const answer = await response.json().catch(() => ({}));
    if (response.status === 202 && state.mirror) {
      sourcesSaid("Asked for. Waiting for the daemon…");
      if (typeof globalThis.bmoretgifWatchSources === "function")
        globalThis.bmoretgifWatchSources((said, refused) => {
          sourcesSaid(said);
          if (refused && savedSources === now) {
            savedSources = before;
            showSettings(before);
          }
        });
      return;
    }
    if (!response.ok) throw new Error(answer.message || `the daemon answered ${response.status}`);
    sourcesSaid(`Saved: ${now.enabled.length} of ${now.order.length} ticked${now.starred.length ? `, ${now.starred.length} starred` : ", none starred"}.`);
  } catch (error) {
    if (savedSources === now) {
      savedSources = before;
      showSettings(before);
    }
    if (error.unauthorized) return askForToken();
    sourcesSaid(`Not saved: ${error.message}`);
  }
}

/** A source's star: pressed, only its mention of a weekly or monthly happening puts that happening in the issue. */
function starButton(source) {
  const star = el("button", { type: "button", class: "star", "aria-label": `Star ${source.label || source.id}` });
  starShown(star, source.starred === true);
  star.addEventListener("click", () => {
    starShown(star, star.getAttribute("aria-pressed") !== "true");
    void saveSources();
  });
  return star;
}

function starShown(star, on) {
  star.setAttribute("aria-pressed", on ? "true" : "false");
  star.textContent = on ? "\u2605" : "\u2606";
}

/** A source's handle: arrow keys move it one place; a mouse or pen drags at once, a finger after a hold. */
function orderHandle(row, source) {
  const label = source.label || source.id;
  const handle = el("button", { type: "button", class: "handle", "aria-label": `Move ${label} in the curator order`, "aria-roledescription": "drag handle" }, "\u2807\u2807");
  handle.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const before = sourceIds();
    const at = before.indexOf(source.id);
    const to = event.key === "ArrowUp" ? at - 1 : at + 1;
    if (to < 0 || to >= before.length) return;
    event.preventDefault();
    const rows = [...ui.runSources.querySelectorAll(".source")];
    if (event.key === "ArrowUp") ui.runSources.insertBefore(row, rows[to]);
    else ui.runSources.insertBefore(row, rows[to].nextSibling);
    handle.focus();
    void saveSources();
  });
  handle.addEventListener("pointerdown", (event) => dragSource(event, row));
  return handle;
}

/** Dragging a source's handle, as the front page's Arrange sources: moving before a finger's hold is a scroll. */
function dragSource(event, row) {
  const touch = event.pointerType === "touch";
  const startY = event.clientY;
  let dragging = !touch;
  let timer = null;
  if (touch) {
    timer = setTimeout(() => {
      dragging = true;
      row.classList.add("dragging");
      navigator.vibrate?.(10);
    }, HOLD_MS);
  } else row.classList.add("dragging");
  const move = (moveEvent) => {
    if (!dragging) {
      if (Math.abs(moveEvent.clientY - startY) > 8) end(false);
      return;
    }
    moveEvent.preventDefault?.();
    const others = [...ui.runSources.querySelectorAll(".source")].filter((r) => r !== row);
    const next = others.find((r) => {
      const rect = r.getBoundingClientRect();
      return moveEvent.clientY < rect.top + rect.height / 2;
    });
    if (next) ui.runSources.insertBefore(row, next);
    else ui.runSources.append(row);
  };
  const end = (commit) => {
    clearTimeout(timer);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    row.classList.remove("dragging");
    if (commit && dragging) void saveSources();
  };
  const up = () => end(true);
  const cancel = () => end(false);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
}

if (ui.runAll)
  ui.runAll.addEventListener("click", () => {
    ticked().forEach((box) => (box.checked = true));
    void saveSources();
  });

/** The run asked for: the ticked sources as saved are a full make (no list sent), fewer named a draft. */
function runBody() {
  const boxes = ticked();
  const chosen = boxes.filter((box) => box.checked).map((box) => box.value);
  const full = savedSources ? chosen.length === savedSources.enabled.length && chosen.every((id) => savedSources.enabled.includes(id)) : chosen.length === boxes.length;
  const picked = ui.run.querySelector('input[name="run-pictures"]:checked');
  return {
    friday: ui.friday.value,
    ...(full ? {} : { sources: chosen }),
    // Every make reads fresh (plan c73c40a); the requests' rules still take the field.
    fresh: false,
    pictures: picked && picked.value === "later" ? "later" : "now",
    // Who asked: the copy's request is named by the daemon.
    ...(state.mirror ? {} : { by: BY }),
  };
}

function runSaid(text) {
  ui.runStatus.textContent = text || "";
}

if (ui.runStart)
  ui.runStart.addEventListener("click", async () => {
    const body = runBody();
    if (Array.isArray(body.sources) && body.sources.length === 0) return runSaid("Tick at least one source.");
    ui.runStart.disabled = true;
    try {
      const response = await api("/api/bmoretgif/assemble", "POST", body);
      const answer = await response.json().catch(() => ({}));
      if (response.status === 202 && state.mirror) {
        runSaid("Asked for. Waiting for the daemon…");
        if (typeof globalThis.bmoretgifWatchRequest === "function" && answer.request) globalThis.bmoretgifWatchRequest(answer.request, (said) => runSaid(said));
        return;
      }
      if (response.status === 202) {
        runSaid(`${answer.runId ? `Run ${answer.runId}` : "A run"} started${answer.draft ? ", as a draft beside the edition" : ""}.`);
        // A full make's issue is Review's when it is done; a draft stays here, among the trial versions.
        following = answer.draft ? "draft" : "make";
        if (state) state.status = { running: true, why: "assemble", friday: body.friday };
        render();
        startPolling();
        return;
      }
      runSaid(response.status === 409 ? "A run is already going." : response.status === 403 ? "Starting a run is for the owner only." : `Not started: ${answer.message || `the daemon answered ${response.status}`}`);
    } catch (error) {
      if (error.unauthorized) return askForToken();
      runSaid(`Not started: ${error.message}`);
    } finally {
      ui.runStart.disabled = Boolean(state && state.status && state.status.running);
    }
  });

if (ui.finishIssue)
  ui.finishIssue.addEventListener("click", () => {
    const friday = state && state.issue && state.issue.weekend.fri;
    if (friday) void act(`/api/bmoretgif/${encodeURIComponent(friday)}/finish-pictures`, { by: BY }, "Finishing the edition's pictures…", ui.finishIssue);
  });

/** The chosen weekend's drafts: each run over some sources, to make the issue or to finish its pictures. */
async function loadDrafts() {
  if (!ui.drafts || !state || state.mirror) return;
  const friday = ui.friday.value;
  ui.drafts.replaceChildren();
  let drafts = [];
  try {
    const response = await api(`/api/bmoretgif/${encodeURIComponent(friday)}/drafts`);
    if (response.ok) drafts = (await response.json()).drafts || [];
  } catch (error) {
    if (error.unauthorized) return askForToken();
  }
  if (!drafts.length) ui.drafts.append(el("li", { class: "quiet" }, "None for this weekend."));
  for (const d of drafts) {
    const sources = Array.isArray(d.sources) ? d.sources.map(sourceLabel).join(", ") : "all sources";
    const item = el("li", { "data-draft": String(d.runId) }, `Run ${d.runId}: ${sources}${d.pictures === "later" ? ", pictures later" : ""}${d.madeAt ? `, ${shortTime(d.madeAt)}` : ""}`);
    if (d.promotedAt) item.append(el("span", { class: "quiet" }, " (the edition now)"));
    else {
      if (d.hasIssue !== false) {
        const promote = el("button", { type: "button", class: "promote" }, "Use this one");
        promote.addEventListener("click", () => void act(`/api/bmoretgif/${encodeURIComponent(friday)}/drafts/${d.runId}/promote`, {}, `Run ${d.runId} is the edition now.`, promote));
        item.append(" ", promote);
      }
      if (d.pictures === "later") {
        const finish = el("button", { type: "button", class: "finish" }, "Finish pictures");
        finish.addEventListener("click", () => void act(`/api/bmoretgif/${encodeURIComponent(friday)}/finish-pictures`, { draft: d.runId, by: BY }, `Finishing run ${d.runId}'s pictures…`, finish));
        item.append(" ", finish);
      }
    }
    // A draft's own read-out, folded under it.
    const made = madeList(d.counts);
    if (made) item.append(el("details", { class: "made" }, el("summary", {}, "how this draft was made"), made));
    ui.drafts.append(item);
  }
}

/** The copy's earlier weekends, each a link to itself with `?friday=`: on the hosted twin only. */
function weekendsLine() {
  let line = document.getElementById("weekends");
  const fridays = Array.isArray(state && state.fridays) ? state.fridays.filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f)) : [];
  // The owner chooses from the header's weekends instead.
  if (fridays.length < 2 || canAsk()) {
    if (line) line.remove();
    return;
  }
  if (!line) {
    line = el("p", { class: "weekends", id: "weekends" });
    ui.weekend.after(line);
  }
  const shown = state.issue && state.issue.weekend ? state.issue.weekend.fri : null;
  line.replaceChildren("weekends: ");
  fridays.forEach((friday, i) => {
    if (i > 0) line.append(" · ");
    line.append(friday === shown ? el("strong", {}, friday) : el("a", { href: `?friday=${encodeURIComponent(friday)}` }, friday));
  });
}

function note(text) {
  ui.note.hidden = !text;
  ui.note.textContent = text || "";
}

/** The state's address: the chosen weekend's (plan 40e2dc3), or the daemon's choice before one is chosen. */
const statePath = () => (chosen ? `/api/bmoretgif?friday=${encodeURIComponent(chosen)}` : "/api/bmoretgif");

/** The state as answered, its issue and run kept only when they are the chosen weekend's. */
function chosenState(answer) {
  if (!chosen || !answer) return answer;
  const issueFriday = answer.issue && answer.issue.weekend ? answer.issue.weekend.fri : null;
  if (issueFriday === chosen) return answer;
  return { ...answer, issue: null, issueRun: null, latest: answer.latest && answer.latest.friday === chosen ? answer.latest : null, notThisWeekend: chosen };
}

async function load() {
  try {
    const response = await api(statePath());
    if (response.status === 404) {
      state = null;
      render();
      note("bmoreTGIF is not configured: there is no bmoretgif block in the daemon's config.");
      return;
    }
    if (!response.ok) throw new Error(`the daemon answered ${response.status}`);
    state = chosenState(await response.json());
    note("");
    render();
    if (state.status && state.status.running) startPolling();
    if (viewOf() === "publish") void loadPreview();
  } catch (error) {
    if (error.unauthorized) return askForToken();
    note(`Could not load the edition: ${error.message}`);
  }
}

function startPolling() {
  if (polling) return;
  polling = setInterval(async () => {
    try {
      const response = await api(statePath());
      if (!response.ok) throw new Error(String(response.status));
      state = chosenState(await response.json());
      if (!(state.status && state.status.running)) {
        clearInterval(polling);
        polling = null;
        done();
      }
      render();
    } catch (error) {
      clearInterval(polling);
      polling = null;
      render();
      if (error.unauthorized) askForToken();
    }
  }, POLL_MS);
}

/** A run followed is over: a make's issue to Review, a preview's pages shown, a draft's version listed. */
function done() {
  const was = following;
  following = null;
  if (was === "web" || (web && web.running === true)) void loadPreview();
  if (was === "make" && canAsk()) location.hash = "#review";
  if (was === "preview") void loadPreview();
  if (was === "draft") void loadDrafts();
}

/** A refusal said as the page's reader should read it. */
async function refusal(response, what) {
  if (response.status === 403) return `${what} is for the owner only.`;
  const body = await response.json().catch(() => ({}));
  return `${what} did not go: ${body.message || `the daemon answered ${response.status}`}`;
}

// Plan 5c7455f: the weekend's published issue to its own page on the public site; the deploy holds the runner (why
// "web"), followed as a run is, and where it stands is read again when it is over.
if (ui.publishWeb)
  ui.publishWeb.addEventListener("click", async () => {
    const friday = shownFriday();
    if (!friday) return;
    ui.publishWeb.disabled = true;
    try {
      const response = await api(`/api/bmoretgif/${encodeURIComponent(friday)}/web`, "POST", { by: BY });
      if (response.status === 202) {
        note("");
        following = "web";
        web = { ...(web || {}), running: true };
        if (state) state.status = { running: true, why: "web", friday };
        render();
        startPolling();
        return;
      }
      note(await refusal(response, "Publishing to the web"));
      render();
    } catch (error) {
      render();
      if (error.unauthorized) return askForToken();
      note(`Publishing to the web did not go: ${error.message}`);
    }
  });

ui.publish.addEventListener("click", async () => {
  if (!state || !state.latest) return;
  ui.publish.disabled = true;
  // Through the current preview, or one made first (plan 316f530): what is published is what was reviewed.
  note(preview && preview.current === true ? `Publishing preview ${preview.n} to Drive…` : "Making a preview and publishing it to Drive…");
  try {
    const response = await api("/api/bmoretgif/publish", "POST", { friday: state.latest.friday });
    if (response.ok) {
      const body = await response.json();
      state.latest = { ...state.latest, doc_url: body.docUrl, pdf_url: body.pdfUrl };
      note("Published.");
      render();
      void loadPreview();
      return;
    }
    note(await refusal(response, "Publishing"));
    render();
  } catch (error) {
    render();
    if (error.unauthorized) return askForToken();
    note(`Publishing did not go: ${error.message}`);
  }
});

void load();
