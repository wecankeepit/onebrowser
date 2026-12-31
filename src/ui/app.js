// Dashboard for onebrowser. Plan section 12: one static page, phone first,
// polling /api/status every three seconds. No build step and no framework, so
// everything below is plain DOM. Values from the API are written with
// textContent, never innerHTML: several of them are URLs and log lines that a
// visited site influences.

const POLL_MS = 3000;
const TOKEN_KEY = "onebrowser.token";

const el = (id) => document.getElementById(id);

const ui = {
  serviceDot: el("service-dot"),
  serviceState: el("service-state"),
  serviceVersion: el("service-version"),
  serviceUptime: el("service-uptime"),
  serviceBind: el("service-bind"),
  serviceHomeIp: el("service-home-ip"),
  banner: el("banner"),
  stale: el("stale"),
  reload: el("reload"),
  serviceContact: el("service-contact"),
  quiet: el("quiet"),
  quietOn: el("quiet-on"),
  quietLabel: el("quiet-label"),
  quietEnd: el("quiet-end"),
  quietElsewhere: el("quiet-elsewhere"),
  attentionSection: el("attention-section"),
  attentionRows: el("attention-rows"),
  notWorkingSection: el("not-working-section"),
  notWorkingRows: el("not-working-rows"),
  accountsSection: el("accounts-section"),
  accountsRows: el("accounts-rows"),
  feedsSection: el("feeds-section"),
  feedRows: el("feed-rows"),
  profiles: el("profiles"),
  signedOutCount: el("signed-out-count"),
  events: el("events"),
  filterProfile: el("filter-profile"),
  filterType: el("filter-type"),
  configPath: el("config-path"),
  configText: el("config-text"),
  polledAt: el("polled-at"),
  tokenDialog: el("token-dialog"),
  tokenInput: el("token-input"),
  tokenForm: el("token-form"),
  forgetToken: el("forget-token"),
  details: el("details"),
};

let lastStatus = null;
let configLoaded = false;

/* ---------- token ---------- */

function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function setToken(value) {
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private browsing; the token just will not be remembered */
  }
  // For the parts of the page that waited for a key (places.js).
  window.dispatchEvent(new Event("onebrowser:key"));
}

function askForToken() {
  if (ui.tokenDialog.open) return;
  ui.tokenInput.value = "";
  ui.tokenDialog.showModal();
}

ui.tokenForm.addEventListener("submit", () => {
  const value = ui.tokenInput.value.trim();
  if (!value) return;
  setToken(value);
  configLoaded = false;
  void poll();
});

ui.forgetToken.addEventListener("click", () => {
  setToken("");
  configLoaded = false;
  askForToken();
});

/* ---------- fetching ---------- */

async function api(path, options = {}) {
  const token = getToken();
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.body ? { "content-type": "application/json" } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    cache: "no-store",
  });
  if (response.status === 401) {
    const error = new Error("unauthorized");
    error.unauthorized = true;
    throw error;
  }
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
}

async function poll() {
  // sign-in.js says where a call could only be refused: then the page asks for the key and calls nothing.
  if (window.onebrowserCanAsk?.() === false) {
    if (window.onebrowserSigningIn || window.onebrowserLeaving) return;
    showBanner("This page isn't signed in yet.");
    askForToken();
    return;
  }
  try {
    const status = await api("/api/status");
    lastStatus = status;
    showBanner(null);
    render(status);
    // Signed in only after the page came: what it could not ask for then.
    if (!seatsAsked) void loadSeats();
    if (!configLoaded) await loadConfig();
  } catch (error) {
    if (error.unauthorized) {
      showBanner(
        getToken()
          ? "The daemon rejected that key."
          : "This page isn't signed in yet.",
      );
      askForToken();
    } else {
      setServiceDown(error.message);
    }
  }
}

async function loadConfig() {
  try {
    const config = await api("/api/config");
    ui.configPath.textContent = config.file;
    ui.configText.textContent = config.text;
    configLoaded = true;
  } catch {
    ui.configPath.textContent = "could not read the loaded config";
  }
}

/**
 * Every runtime action is a POST with the token. The button is disabled while
 * the request is in flight so a second click cannot fire, and the next poll is
 * what actually re-renders: the daemon decides what happened, not the page.
 */
async function runAction(button, path, body) {
  const label = button.textContent;
  button.disabled = true;
  try {
    await api(path, { method: "POST", ...(body ? { body } : {}) });
    showBanner(null);
  } catch (error) {
    showBanner(
      error.unauthorized ? "The daemon rejected that key." : `${label} failed: ${error.message}`,
    );
  } finally {
    await poll();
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

function actionButton(label, path, options = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  if (options.primary) button.className = "primary";
  button.dataset.action = path;
  button.addEventListener("click", () => {
    // Card W5: a press that agrees to something is asked again by the browser itself, which no style on this page can cover or fill with other words.
    if (options.ask && !agreed(options.ask)) return;
    void runAction(button, path, options.body);
  });
  return button;
}

/* ---------- rendering ---------- */

function setServiceDown(message) {
  ui.serviceDot.dataset.state = "crashed";
  ui.serviceState.textContent = "unreachable";
  showBanner(`Cannot reach the daemon: ${message}`);
}

function showBanner(message) {
  ui.banner.hidden = !message;
  ui.banner.textContent = message ?? "";
}

/**
 * What this page was served with, and whether the daemon still matches.
 *
 * A dashboard tab left open on a phone keeps polling and keeps looking healthy.
 * On 6 September 2026 the owner answered a rehearsal on one loaded before
 * two daemon restarts: it showed them a page, it took a tap, and none of it
 * reached the daemon. The page had no way to know. Now it does, and says so
 * loudly enough to stop them wasting a minute on a page that cannot act.
 */
const SERVED_WITH =
  document.querySelector('meta[name="onebrowser-build"]')?.content ?? null;

let stale = false;

function checkFreshness(service) {
  if (!SERVED_WITH) return;
  const now = `${service.build}:${service.started_at}`;
  if (now === SERVED_WITH || stale) return;

  stale = true;
  ui.stale.hidden = false;
}

/**
 * Nothing on a stale page should be pressable: its idea of what the daemon
 * offers, and of which challenge is open, is from before. Run after rendering,
 * because rendering is what creates most of the buttons.
 */
function disableIfStale() {
  if (!stale) return;
  for (const button of document.querySelectorAll("button")) {
    if (button !== ui.reload) button.disabled = true;
  }
}

ui.reload.addEventListener("click", () => location.reload());

/** When the daemon was last heard from, which is not the same as "recently". */
let lastContactAt = 0;
const CONTACT_WARN_MS = 15_000;

function renderContact() {
  if (!lastContactAt) {
    ui.serviceContact.textContent = "never";
    ui.serviceContact.dataset.state = "warn";
    return;
  }
  const seconds = Math.round((Date.now() - lastContactAt) / 1000);
  ui.serviceContact.textContent = seconds < 2 ? "just now" : `${formatDuration(seconds)} ago`;
  ui.serviceContact.dataset.state = Date.now() - lastContactAt > CONTACT_WARN_MS ? "warn" : "ok";
}

setInterval(renderContact, 1000);

function render(status) {
  lastContactAt = Date.now();
  renderContact();
  checkFreshness(status.service);
  renderHeader(status.service);
  renderQuiet(status);
  const accounts = status.accounts ?? [];
  renderAttention(status.attention, status.profiles, accounts);
  // Said once: while its row stands under Attention, with the command, the line isn't repeated below.
  renderAccounts(accounts.filter((line) => !status.attention.some((item) => item.type === "program" && item.detail === line.words)));
  renderNotWorking(status.not_working ?? []);
  renderProfiles(status.profiles);
  renderEvents(status.events);
  void renderFeeds();
  ui.polledAt.textContent = `polled ${new Date().toLocaleTimeString()}`;
  disableIfStale();
}

function renderHeader(service) {
  ui.serviceDot.dataset.state = "running";
  ui.serviceState.textContent = "running";
  ui.serviceVersion.textContent = `v${service.version}`;
  ui.serviceUptime.textContent = formatDuration(service.uptime_s);
  ui.serviceBind.textContent = service.bind;
  ui.serviceHomeIp.textContent = service.home_ip ?? "unknown";
}

/**
 * Quiet mode, plan section 8. The countdown is the point: an owner who has
 * asked for their desk back wants to know how long they have it for, and a
 * button that says "Quiet" with no end in sight is a switch nobody trusts.
 */
function renderQuiet({ quiet_until: quietUntil, quiet_by: by, quiet_elsewhere: elsewhere }) {
  const ends = quietUntil ? new Date(quietUntil).getTime() : 0;
  const left = ends - Date.now();
  const on = left > 0;

  // On, it is said at the top with its way out; off, the buttons for it are in Details.
  ui.quietOn.hidden = !on;
  ui.quiet.hidden = on;
  ui.quietLabel.textContent = on ? `Quiet until ${formatTime(quietUntil)}${by ? `, pressed on ${by}` : ""}` : "Quiet";
  // Card QM1: the machines a press hasn't reached, so nobody trusts a quiet that hasn't arrived.
  const missing = on ? (elsewhere ?? []) : [];
  ui.quietElsewhere.hidden = missing.length === 0;
  ui.quietElsewhere.textContent = missing.map((one) => (one.state === "silent" ? `${one.node} is silent` : `${one.node} doesn't know yet`)).join("; ");
}

// "Details" stays as the person left it, in this browser.
const DETAILS_KEY = "onebrowser.details";
try {
  ui.details.open = localStorage.getItem(DETAILS_KEY) === "open";
} catch {
  /* private browsing: closed at each visit */
}
ui.details.addEventListener("toggle", () => {
  try {
    localStorage.setItem(DETAILS_KEY, ui.details.open ? "open" : "closed");
  } catch {
    /* not remembered */
  }
});

for (const button of document.querySelectorAll("#quiet button[data-minutes]")) {
  button.addEventListener("click", () =>
    runAction(button, "/api/quiet", { minutes: Number(button.dataset.minutes) }),
  );
}
ui.quietEnd.addEventListener("click", async () => {
  ui.quietEnd.disabled = true;
  try {
    await api("/api/quiet", { method: "DELETE" });
    showBanner(null);
  } catch (error) {
    showBanner(`could not end quiet: ${error.message}`);
  } finally {
    ui.quietEnd.disabled = false;
    await poll();
  }
});

function renderAccounts(lines) {
  ui.accountsSection.hidden = lines.length === 0;
  ui.accountsRows.replaceChildren(
    ...lines.map((line) => {
      const li = document.createElement("li");
      const words = document.createElement("div");
      words.className = "row-title";
      words.textContent = line.words;
      li.append(words, copyCommand(line.command));
      return li;
    }),
  );
}

/** The command as text that one tap selects, with a button that copies it. */
function copyCommand(command) {
  const actions = document.createElement("div");
  actions.className = "actions command";
  const code = document.createElement("code");
  code.textContent = command;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Copy command";
  button.addEventListener("click", () => {
    void copyText(command).then(
      () => (button.textContent = "Copied"),
      () => (button.textContent = "Mark it and copy it by hand"),
    );
  });
  actions.append(code, button);
  return actions;
}

/** A page served over plain http (a phone on the private network) has no `navigator.clipboard`: there the text is copied from a hidden field. */
async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("not copied");
}

function renderAttention(items, profiles = [], accounts = []) {
  ui.attentionSection.hidden = items.length === 0;
  const classOf = new Map((profiles ?? []).map((p) => [p.id, p.class]));
  ui.attentionRows.replaceChildren(
    ...items.map((item) => {
      const row = attentionRow(item, classOf.get(item.profile));
      const line = item.type === "program" ? accounts.find((account) => account.words === item.detail) : undefined;
      if (line) row.querySelector(".actions").before(copyCommand(line.command));
      return row;
    }),
  );
}

/* ---------- a challenge row in words (29 Oct: "bcpl: login" and a URL never said anything) ---------- */

/** What a challenge is, in words. */
const CHALLENGE_WORDS = {
  login: "a sign-in asked for",
  captcha: "a CAPTCHA",
  cf_challenge: "a Cloudflare check",
  rate_limit: "a rate limit",
  unknown: "something the daemon did not recognise",
};

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** "23 Oct": the day a challenge was met. */
function dayOf(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/**
 * Where a challenge stands, from the row: over (its `resolved_at` set), open and the daemon's own look
 * (`detected_during` investigation), open and waiting on a person (a takeover), or, from a daemon that does not say
 * which (no `resolved_at` on the row), not waiting on anyone.
 */
function challengeState(item) {
  if (item.resolved_at) return "over";
  if (item.action === "takeover") return "waiting";
  if (item.detected_during === "investigation") return "looked";
  return "resolved_at" in item ? "looked" : "unsaid";
}

/**
 * The row's sentence, until the daemon says it (`ask`): whether it is over, what was met where and when, and what
 * to do. "Over: a CAPTCHA met on an anonymous read of peabodyheightsbrewery.com on 23 Oct; the daemon gave up after
 * a day. Dismiss." / "Open: accounts.google.com asked the google profile to sign in on 21 Oct; Take over — …".
 */
function challengeSentence(item, profileClass) {
  const kind = CHALLENGE_WORDS[item.kind] ?? CHALLENGE_WORDS.unknown;
  const host = hostOf(item.url) || "a page";
  const day = dayOf(item.since);
  const on = day ? ` on ${day}` : "";
  const where = profileClass === "anon" ? `an anonymous read of ${host}` : `the ${item.profile} profile at ${host}`;
  switch (challengeState(item)) {
    case "over": {
      const ended = item.resolution === "human" ? "it was cleared" : item.resolution === "abandoned" || !item.resolution ? "the daemon gave up after a day" : "it is over";
      return `Over: ${kind} met on ${where}${on}; ${ended}. Dismiss — hides this row.`;
    }
    case "looked":
      return `Open: ${kind} met on ${where}${on}, where the daemon was sent to look; nothing for you to do. Dismiss — hides this row.`;
    case "waiting":
      return item.kind === "login"
        ? `Open: ${host} asked the ${item.profile} profile to sign in${on}. Take over — opens the live view; sign in yourself, then press Done.`
        : `Open: ${kind} on ${where}${on}. Take over — opens the live view; clear it yourself, then press Done.`;
    default:
      return `${kind[0].toUpperCase()}${kind.slice(1)} met on ${where}${on}; not waiting on you. Dismiss — hides this row.`;
  }
}

/** A challenge row: its sentence, what and where in a line, the full address behind "details", and its buttons. */
function challengeRow(item, profileClass) {
  const li = document.createElement("li");
  const title = document.createElement("div");
  title.className = "row-title";
  title.textContent = typeof item.ask === "string" && item.ask.trim() ? item.ask.trim() : challengeSentence(item, profileClass);

  const sub = document.createElement("div");
  sub.className = "row-sub";
  sub.textContent = [item.profile, CHALLENGE_WORDS[item.kind] ?? CHALLENGE_WORDS.unknown, hostOf(item.url), `since ${formatTime(item.since)}`].filter(Boolean).join(" · ");

  const parts = [title, sub];
  // Card LC3: a wall with no site of its own stands in front of the whole profile (challenge/pending.ts), so the row says why everything waits.
  if (["waiting", "looked"].includes(challengeState(item)) && !/^https?:\/\//i.test(item.url || "")) {
    const wide = document.createElement("div");
    wide.className = "row-sub";
    wide.textContent = "No address known, so every site on this profile waits.";
    parts.push(wide);
  }
  if (item.url) {
    const details = document.createElement("details");
    details.className = "row-details";
    const summary = document.createElement("summary");
    summary.textContent = "details";
    const address = document.createElement("p");
    address.textContent = item.url;
    details.append(summary, address);
    parts.push(details);
  }

  const actions = document.createElement("div");
  actions.className = "actions";
  const state = challengeState(item);
  if (state === "waiting") {
    if (item.live_url) {
      const takeover = document.createElement("a");
      takeover.className = "button primary";
      takeover.href = item.live_url;
      takeover.textContent = "Take over";
      actions.append(takeover);
    }
    const met = `${CHALLENGE_WORDS[item.kind] ?? CHALLENGE_WORDS.unknown}, ${item.profile} profile, since ${formatTime(item.since)}`;
    actions.append(actionButton("Resolved", `/api/challenges/${encodeURIComponent(item.id)}/resolve`, { body: { resolution: "human" }, ask: `Say you cleared what stood at ${hostOf(item.url) || `the ${item.profile} profile`} (${met})? Visits there start again.` }));
  } else if (state !== "over") {
    // Open and not asked of anyone (M22): the page can still be looked at, and closed as what it is.
    if (item.live_url) {
      const look = document.createElement("a");
      look.className = "button";
      look.href = item.live_url;
      look.textContent = "Look";
      actions.append(look);
    }
    actions.append(actionButton("Nobody can clear this", `/api/challenges/${encodeURIComponent(item.id)}/resolve`, { body: { resolution: "abandoned" } }));
  }
  if (state !== "waiting") {
    const what = `${CHALLENGE_WORDS[item.kind] ?? CHALLENGE_WORDS.unknown}, ${item.profile} profile, since ${formatTime(item.since)}`;
    actions.append(actionButton("Dismiss", `/api/challenges/${encodeURIComponent(item.id)}/acknowledge`, { ask: `Dismiss the warning about ${hostOf(item.url) || `the ${item.profile} profile`} (${what})? Its row is hidden.` }));
  }
  li.append(...parts, actions);
  return li;
}

const ATTENTION_TITLE = {
  breaker: (item) => `${item.profile}: breaker open`,
  // Card TM1: this machine and another disagree on `holds.prefer` (the bridge's other row, the lost identity, keeps the default title).
  bridge: (item) => (item.id.startsWith("holds:prefer:") ? `This machine and ${item.profile} disagree on which machine does what` : `${item.profile}: ${item.type}`),
  crashloop: (item) => `${item.profile}: crash loop, not being restarted`,
  program: () => "A program's sign-in needs renewing",
  // Card HB4: a page whose other half never came from the other machine, while this one makes it.
  page: (item) => (item.profile === "front" ? "The front page is missing sources" : `The ${item.profile} page is missing sources`),
};

/* ---------- card QF1: what has had no good result for days, as the status orders it ---------- */
function renderNotWorking(items) {
  ui.notWorkingSection.hidden = items.length === 0;
  ui.notWorkingRows.replaceChildren(...items.map(notWorkingRow));
}

function notWorkingRow(item) {
  const li = document.createElement("li");
  const title = document.createElement("div");
  title.className = "row-title";
  title.textContent = item.label;
  const sub = document.createElement("div");
  sub.className = "row-sub";
  const since = item.kind === "program" ? (item.first_at ?? item.good_at) : (item.good_at ?? item.first_at);
  const days = Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000);
  // Card PS1: a program on this machine, signed out or with no good answer.
  const program = item.kind === "program";
  const when = program ? (item.why === "signed out" ? "signed out since" : "asked since") : item.kind === "level" ? "can't be used since" : item.unconfirmed ? "not confirmed since" : item.good_at ? "last good" : item.kind === "engine" ? "broken since" : "never good since";
  // Card PA1: the words about the pages' AI name the day themselves.
  sub.textContent = item.kind === "page-model" ? `${item.why}.` : program ? `${when} ${formatTime(since)}, ${days} ${days === 1 ? "day" : "days"} ago${item.why === "signed out" ? "" : ": no good answer"}` : `${when} ${formatTime(since)}, ${days} ${days === 1 ? "day" : "days"} ago: ${item.why}${item.challenge ? ". Its card is under Attention" : ""}`;
  li.append(title, sub);
  return li;
}

function attentionRow(item, profileClass) {
  if (item.type === "challenge") return challengeRow(item, profileClass);
  const li = document.createElement("li");

  const title = document.createElement("div");
  title.className = "row-title";
  const describe = ATTENTION_TITLE[item.type] ?? ((i) => `${i.profile}: ${i.type}`);
  title.textContent = describe(item);

  const sub = document.createElement("div");
  sub.className = "row-sub";
  const since = `since ${formatTime(item.since)}`;
  if (item.type === "breaker" && item.until) {
    sub.textContent = `${since}, closes ${formatTime(item.until)}`;
  } else sub.textContent = item.type === "page" && item.ask ? `${since}. ${item.ask}` : since;
  if (item.type === "program") sub.textContent = item.ask;

  if (item.id.startsWith("holds:prefer:") && item.ask) sub.textContent = `${since}. ${item.ask}`;
  // A challenge is challengeRow's; a breaker is closed, anything else acknowledged.
  const actions = document.createElement("div");
  actions.className = "actions";
  if (item.action === "close_breaker") {
    actions.append(
      actionButton(
        "Close breaker",
        `/api/profiles/${encodeURIComponent(item.profile)}/breaker/close`,
        { primary: true, ask: `Close the breaker on the ${item.profile} profile (open since ${formatTime(item.since)})? Its reads start again.` },
      ),
    );
  } else {
    actions.append(
      actionButton("Acknowledge", `/api/challenges/${encodeURIComponent(item.id)}/acknowledge`, { ask: `Acknowledge "${describe(item)}" (since ${formatTime(item.since)})? Its row is cleared.` }),
    );
  }

  li.append(title, sub, actions);
  return li;
}

function renderProfiles(profiles) {
  // Card SO1: profiles signed out here with no card open, counted where the owner looks first.
  const lapsed = profiles.filter((profile) => profile.signed_out);
  ui.signedOutCount.hidden = lapsed.length === 0;
  ui.signedOutCount.textContent =
    lapsed.length === 0 ? "" : `${lapsed.length} signed out, no attempt open: ${lapsed.map((profile) => profile.id).join(", ")}`;
  ui.profiles.replaceChildren(...profiles.map(profileCard));
}

/**
 * The sites under a shared-session profile, nested in its card, M22.
 *
 * Nested and not promoted to cards of their own. A site has no Chrome, no
 * port, no breaker and no sleep verdict, and a card is the shape this
 * dashboard uses for something that has all four — a `google` profile with 55
 * sites rendered as 56 cards would say, wrongly and at a glance, that the
 * daemon is running 56 browsers.
 *
 * What each row carries is the three things that differ per site: its own
 * schedule, what its last visit found, and when the next one is. Everything
 * else about it — memory, pacing, sleep, egress — belongs to the profile and
 * is already above it on the card.
 *
 * Returns null when there are no sites, so nothing is added to the ten cards
 * that have none.
 */
function siteList(profile) {
  const sites = profile.sites ?? [];
  if (sites.length === 0) return null;

  const section = document.createElement("div");
  section.className = "sites";
  const heading = document.createElement("h3");
  heading.textContent = `sites (${sites.length})`;
  heading.title =
    "Each signs in through this profile's shared session. One sign-in on the " +
    "profile restores all of them, which is why a site's sign-out is never " +
    "shown as the profile being signed out.";
  section.append(heading);

  const list = document.createElement("ul");
  for (const site of sites) {
    const row = document.createElement("li");

    const name = document.createElement("span");
    name.className = "site-id";
    name.textContent = site.id;
    // The domains it claims, because "which site is figma" is a question the
    // card can answer for free and the owner would otherwise ask the config.
    name.title = site.domains.join(", ");

    const result = document.createElement("span");
    result.className = "site-result";
    result.dataset.result = site.last_result ?? "none";
    // Card GS1: a site that found its own sign-in page says what to do, not the word the store keeps.
    result.textContent = site.every
      ? `every ${site.every}, ${site.last_result === "login_required" ? "sign in" : (site.last_result ?? "not yet")}`
      : "no keep-alive";

    const when = document.createElement("span");
    when.className = "site-next";
    // A site with no keep-alive block has no next visit, and printing "never"
    // for a thing that was never scheduled reads as a fault.
    when.textContent = site.every ? `next ${formatTime(site.next_at)}` : "claim only";

    row.append(name, result, when);

    /**
     * Said in the card rather than left to be inferred from `unknown`.
     *
     * An uncalibrated site answers `unknown` on every visit, for ever, and
     * `unknown` beside a site name reads as something wrong with the site. It
     * is not: nobody has told it what being signed in looks like yet.
     */
    if (site.every && !site.calibrated) {
      const note = document.createElement("span");
      note.className = "site-note";
      note.textContent = "not calibrated";
      note.title =
        "Nobody has told this site what being signed in looks like, so every " +
        "visit answers \"unknown\". The keep-alive is recording candidates for a marker.";
      row.append(note);
    }

    list.append(row);
  }
  section.append(list);
  return section;
}

function profileCard(profile) {
  const card = document.createElement("article");
  card.className = "profile";

  const head = document.createElement("div");
  head.className = "profile-head";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.dataset.state = profile.state;
  const id = document.createElement("span");
  id.className = "profile-id";
  id.textContent = profile.id;
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.dataset.class = profile.class;
  badge.textContent = profile.class;
  const state = document.createElement("span");
  state.className = "profile-state";
  state.textContent = profile.state;
  head.append(dot, id, badge, state);

  const facts = document.createElement("dl");
  facts.className = "facts";
  const add = (term, value, hover) => {
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = value;
    if (hover) dd.title = hover;
    facts.append(dt, dd);
  };

  if (profile.first_sign_in === "waiting") {
    add(
      "first sign-in",
      profile.keepalive?.mode === "recipe" ? "waits for you: press Refresh now" : "waits for you: press Sign in",
      "Nobody has signed in here on this machine yet, so nothing runs by itself until you do.",
    );
  }
  if (profile.renewal_waits) {
    const { why, ends_at: ends } = profile.renewal_waits;
    // Card JS1b: `refresh.renews_here: false` gives this sentence, and there is nothing to press.
    const elsewhere = why === "this pass can't be renewed on this machine";
    add(
      "renewal",
      `can't start here: ${why}${ends ? `; the access ends ${formatTime(ends)}` : ""}`,
      elsewhere
        ? "This access is renewed on the other machine. Nothing to press here."
        : "This machine renews this access, and something stands in the way. A notice goes to your phone once when less than 12 hours are left.",
    );
  }
  if (profile.signed_out) {
    add(
      "signed out",
      `since ${formatTime(profile.signed_out.since)}; no attempt is open`,
      "This machine's session lapsed and the card that said so was closed after a day. It is still signed out: press Sign in.",
    );
  }
  const checked = profile.auth_checked_at ? ` at ${formatTime(profile.auth_checked_at)}` : "";
  add("auth", profile.auth === "n/a" ? "n/a" : `${profile.auth}${checked}`);
  add("sessions", `${profile.sessions.active} now, ${profile.sessions.today} today`);
  add("navigations", String(profile.navigations_today));
  add("denials", String(profile.denials_today));
  /**
   * "MB footprint", not "MB RSS", and neither was the original, M21.
   *
   * The owner compared the card against their own `ps` and got two different
   * numbers, which is the sort of disagreement that makes somebody distrust the
   * dashboard rather than their arithmetic. This figure is **summed resident
   * memory across every process carrying the profile's `--user-data-dir`** —
   * Chrome runs eight or nine of them per profile — and it is an upper bound,
   * because each of those processes counts the framework pages it shares with
   * the others. It is not phys_footprint and it is not compressed memory.
   *
   * Naming the unit is the whole fix. A number whose definition is only in
   * `profileMemoryMb`'s comment is a number two people will read two ways.
   */
  const footprint = profile.footprint_mb;
  add(
    "pid",
    profile.pid === null
      ? "none"
      : `${profile.pid} (${footprint === null || footprint === undefined ? "measuring…" : `${footprint} MB footprint`})`,
    "Summed phys_footprint across this profile's eight or nine Chrome processes, " +
      "sampled every five minutes. Not RSS: RSS counts the framework pages each " +
      "process shares with the others, and excludes anything the machine has " +
      "swapped out, so it over-reports by about 2.8x and then collapses under the " +
      "very pressure the number is for. On 15 September one unchanged profile read " +
      "850, 275 and 400 MB RSS within two hours; its footprint was 402.",
  );
  add("egress", profile.egress_ip ?? "unknown");

  if (profile.class === "anon") {
    add("interstitials", String(profile.interstitials_today));
    add(
      "breaker",
      profile.breaker.state === "open"
        ? `open until ${formatTime(profile.breaker.until)}`
        : "closed",
    );
    if (profile.reset) {
      add("reset", `${formatTime(profile.reset.last_at)} then ${formatTime(profile.reset.next_at)}`);
    }
  } else {
    add("sso round trips", String(profile.sso_roundtrips_today ?? 0));
    const keepalive = profile.keepalive;
    if (keepalive && keepalive.mode === "recipe") {
      // A recipe profile is re-earned rather than kept alive, so what matters
      // is when the access runs out and when the next run is.
      add("refresh", `last ${keepalive.last_result ?? "not yet"}`);
      add("access expires", formatTime(keepalive.expires_at));
      add("next refresh", formatTime(keepalive.next_at));
    } else if (keepalive) {
      add("keep-alive", `every ${keepalive.every}, ${keepalive.last_result ?? "not yet"}`);
      add("next keep-alive", formatTime(keepalive.next_at));
      if (keepalive.check) add("back after a long absence", keepalive.check.why ? `sign-in not checked yet: ${keepalive.check.why}` : "sign-in not checked yet, its turn comes");
    } else {
      add("keep-alive", "not configured");
    }
  }

  /**
   * The sleep verdict, in the words it came with, M21.
   *
   * The reading it rests on is on the same line because the two are one fact:
   * "may sleep" from a jar read before the browser had loaded a page is not the
   * same claim as "may sleep" from one read after, and on 15 September nobody
   * could tell those apart without going through the event log.
   */
  /**
   * What sleeping cost and saved today, M21.
   *
   * The owner's question was whether the memory a sleeping profile gives
   * back is worth the wait when something needs it again, and two counts answer
   * it at a glance. Failures are shown separately rather than folded into the
   * wakes: a wake that did not come up in time is the cost showing itself, and
   * an average would hide it.
   */
  if (profile.sleep_today) {
    const { sleeps, wakes, wake_failures: failures } = profile.sleep_today;
    add(
      "slept today",
      `${sleeps} times, woke ${wakes}` + (failures > 0 ? `, ${failures} failed to wake` : ""),
    );
  }

  if (profile.sleep) {
    add(
      "sleep",
      `${profile.sleep.may_sleep ? "may sleep" : "stays up"} — ${profile.sleep.reason}` +
        (profile.sleep.reading && profile.sleep.reading !== "not known"
          ? ` (read ${profile.sleep.reading})`
          : ""),
      profile.sleep.detail,
    );
  }

  const actions = document.createElement("div");
  actions.className = "actions";
  const base = `/api/profiles/${encodeURIComponent(profile.id)}`;

  /**
   * While the owner has the browser, one button, M21.
   *
   * Every other action on this card starts or drives the daemon's Chrome on a
   * profile directory the owner's Chrome is already holding open, and two
   * Chromes on one directory is how a profile gets corrupted — the hand-off
   * stops the daemon's for exactly that reason. Offering Start, Restart and
   * Keep-alive now here is offering to undo it.
   *
   * The Live view link goes too, and that is not tidiness: the hand-off browser
   * has no debugging port — which is the point of it, it is theirs and not the
   * daemon's — so the link led to a live view of a browser that is not running.
   */
  if (profile.handoff) {
    /**
     * The ending, where the owner is looking.
     *
     * There was one already — "Resolved" on the challenge row, which the
     * resolve route turns into a full finish — but it is in another section,
     * labelled for a wall rather than for a hand-off, and the profile's own
     * card meanwhile offered five buttons that would each start a second Chrome
     * on the directory. This is the card saying what state it is in.
     */
    actions.append(actionButton("Done", `${base}/handoff/done`, { primary: true }));
    card.append(head, facts, ...[siteList(profile)].filter(Boolean), actions);
    return card;
  }

  actions.append(
    profile.state === "running"
      ? actionButton("Stop", `${base}/stop`)
      : actionButton("Start", `${base}/start`),
    actionButton("Restart", `${base}/restart`),
  );

  /**
   * Sleep, M21, and only where the verdict already says yes.
   *
   * Stop and Sleep both stop a Chrome and they are not the same thing, which is
   * why they sit side by side rather than one replacing the other: a stopped
   * profile stays stopped until somebody starts it, and a sleeping one wakes on
   * the next request or keep-alive tick. The owner's Stop still means stop.
   *
   * Hidden rather than disabled when the profile may not sleep, because the
   * card already carries the verdict in words a line above; a greyed button
   * with the reason somewhere else is two places to look.
   */
  if (profile.state === "running" && profile.sleep?.may_sleep) {
    actions.append(actionButton("Sleep", `${base}/sleep`));
  }
  if (profile.class === "subs") {
    actions.append(
      profile.keepalive?.mode === "recipe"
        ? actionButton("Refresh now", `${base}/refresh`)
        : actionButton("Keep-alive now", `${base}/keepalive`),
    );
    // Some sites cannot be logged into by a recipe. This opens the sign-in page
    // in that profile's own browser and raises a challenge, so the live view
    // carries the owner there the same way it would for any other wall.
    if (profile.signin_url) {
      actions.append(
        actionButton("Sign in", `${base}/signin`, { body: { url: profile.signin_url } }),
      );
      // For a site the daemon cannot sign in to at all: it stops its own Chrome
      // and hands the owner a plain one on the same profile, with no
      // debugging port and so no live view. See docs/operations.md.
      actions.append(actionButton("Hand off", `${base}/handoff`));
    }
  }
  if (profile.class === "anon") actions.append(actionButton("Reset", `${base}/reset`, { ask: `Reset the ${profile.id} profile? Everything its browser has kept is deleted, and it starts again empty.` }));
  const live = document.createElement("a");
  live.className = "button";
  live.href = `/ui/live/${encodeURIComponent(profile.id)}`;
  live.textContent = "Live view";
  actions.append(live);

  card.append(head, facts, ...[siteList(profile)].filter(Boolean), actions);
  return card;
}

function renderEvents(events) {
  syncFilter(ui.filterProfile, events.map((e) => e.profile).filter(Boolean));
  syncFilter(ui.filterType, events.map((e) => e.type));

  const profileFilter = ui.filterProfile.value;
  const typeFilter = ui.filterType.value;
  const shown = events.filter(
    (e) =>
      (!profileFilter || e.profile === profileFilter) && (!typeFilter || e.type === typeFilter),
  );

  if (shown.length === 0) {
    const li = document.createElement("li");
    li.className = "event";
    li.textContent = "no events match this filter";
    ui.events.replaceChildren(li);
    return;
  }

  ui.events.replaceChildren(
    ...shown.map((event) => {
      const li = document.createElement("li");
      li.className = "event";
      li.dataset.level = event.level;

      const msg = document.createElement("div");
      msg.textContent = event.msg;
      msg.style.gridColumn = "1 / -1";

      const meta = document.createElement("div");
      meta.className = "event-meta";
      for (const part of [formatTime(event.at), event.profile ?? "daemon", event.type]) {
        const span = document.createElement("span");
        span.textContent = part;
        meta.append(span);
      }

      li.append(msg, meta);
      return li;
    }),
  );
}

/** Keep the option list in step with what the events actually contain. */
function syncFilter(select, values) {
  const wanted = [...new Set(values)].sort();
  const present = [...select.options].slice(1).map((o) => o.value);
  if (wanted.join(" ") === present.join(" ")) return;
  const current = select.value;
  select.replaceChildren(new Option("all", ""));
  for (const value of wanted) select.append(new Option(value, value));
  select.value = wanted.includes(current) ? current : "";
}

for (const select of [ui.filterProfile, ui.filterType]) {
  select.addEventListener("change", () => {
    if (lastStatus) renderEvents(lastStatus.events);
  });
}

/* ---------- formatting ---------- */

function formatDuration(seconds) {
  if (typeof seconds !== "number") return "unknown";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds % 60}s`;
}

function formatTime(iso) {
  if (!iso) return "never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

/* ---------- start ---------- */

/**
 * Card TK1: one request first, and the dialog only if it is refused.
 *
 * The box accepts the owner's Tailscale login without a token, and asking for the token before trying anything made them take it for a key
 * they had to find. `poll` asks on a 401, which is the only time it is wanted.
 */
void poll();
setInterval(() => void poll(), POLL_MS);


/**
 * Turn this browser into a reading device, plan section 14 (M11).
 *
 * The dashboard already holds the token, so it can sign itself in for `/via/`
 * without the owner typing it into a second form. The token goes in a
 * header, never in a URL, and what comes back is a cookie holding a random id
 * rather than the token itself.
 */
el("remember-reading")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetch("/via/signin", {
      method: "POST",
      headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
      body: JSON.stringify({ label: "dashboard" }),
    });
    button.textContent = response.ok
      ? "This device can read via pages"
      : "Could not sign this device in";
  } catch {
    button.textContent = "Could not sign this device in";
  } finally {
    setTimeout(() => {
      button.disabled = false;
      button.textContent = "Remember this device for reading";
    }, 4000);
  }
});

/* ---------- feeds, M23 ---------- */

/**
 * The poller's own row, beside the ones about profiles.
 *
 * **Its own fetch rather than a section of the status document.** That document
 * is assembled in the registry and this is a question about a third kind of
 * egress that has no profile behind it; folding it in would have meant two
 * shared surfaces for something that stands on its own.
 *
 * A 404 means this daemon is older than this page — the UI ships from disk and
 * the daemon does not — and the section simply stays hidden, because a dashboard
 * that grew an empty box after a UI update would look like a fault.
 */
async function renderFeeds() {
  let status;
  try {
    status = await api("/api/feed/status");
  } catch {
    ui.feedsSection.hidden = true;
    return;
  }

  const feeds = status.feeds ?? [];
  // No feeds configured is not a fault and not a box.
  ui.feedsSection.hidden = feeds.length === 0;
  if (feeds.length === 0) return;

  ui.feedRows.replaceChildren(
    ...feeds.map((feed) => {
      const li = document.createElement("li");

      const title = document.createElement("div");
      title.className = "row-title";
      /**
       * The host, not the whole URL: four Washington Post section feeds share
       * one host and differ in a path segment, so the host alone would make
       * four identical rows. The path is what tells them apart.
       */
      let name = feed.url;
      try {
        const parsed = new URL(feed.url);
        name = `${parsed.host}${parsed.pathname}`.replace(/\/$/, "");
      } catch {
        /* an unparseable URL is shown as written */
      }
      title.textContent = `${feed.profile}: ${name}`;

      const sub = document.createElement("div");
      sub.className = "row-sub";
      const parts = [];
      /**
       * **Never polled is a state, not a zero.** A feed the daemon has not yet
       * reached and a feed that answered with nothing look identical if both
       * say "0 items", and they want opposite reactions from the owner.
       */
      parts.push(feed.lastAt === null ? "never polled" : `last ${formatTime(feed.lastAt)}`);
      if (feed.lastStatus !== null) parts.push(`HTTP ${feed.lastStatus}`);
      parts.push(`${feed.items} items`);
      if (feed.nextAt) parts.push(`next ${formatTime(feed.nextAt)}`);
      if (feed.failures > 0) parts.push(`${feed.failures} failures in a row`);
      sub.textContent = parts.join(" · ");

      li.append(title, sub);
      return li;
    }),
  );
}

/* ---------- bloomwinnow, card u1 ---------- */

/**
 * The owner's seats for bloomwinnow: the bridge that carries its requests (GET /api/seats/bridge) and what each
 * site offers (GET /api/seats/catalog). Read with the page and every 30 s; while a pairing code is shown, the bridge
 * every 3 s, so the code goes the moment it is used.
 *
 * **The code is the one thing here that hands the mini's seats to whoever holds it.** It lives in one element's
 * text and a closure, and leaves both when it expires, when the bridge turns paired, when a newer one comes, or on
 * any error; never in storage, the address, the title or a console line.
 */
const SEATS_MS = 30_000;
const SEATS_PAIRING_MS = 3_000;
const seats = {
  dot: el("seats-dot"),
  state: el("seats-state"),
  heartbeat: el("seats-heartbeat"),
  pair: el("seats-pair"),
  connect: el("connect"),
  lends: el("connect-lends"),
  press: el("connect-press"),
  end: el("connect-end"),
  keys: el("seats-keys"),
  code: el("seats-code"),
  codeValue: el("seats-code-value"),
  codeExpiry: el("seats-code-expiry"),
  another: el("seats-another"),
  anotherYes: el("seats-another-yes"),
  anotherNo: el("seats-another-no"),
  claim: el("seats-claim"),
  claimWords: el("seats-claim-words"),
  allow: el("seats-allow"),
  refuse: el("seats-refuse"),
  note: el("seats-note"),
  sites: el("seats-sites"),
};
/** The shown code's expiry and when it was asked for; null when no code is shown. */
let pairing = null;
let pairingTimers = [];
let lastBridge = null;
let seatsAsked = false;

/** A seat route's answer as its status and body: the panel says a 503, a 403 and a 502 each its own way. */
async function seatsCall(path, options = {}) {
  const token = getToken();
  try {
    const response = await fetch(path, {
      method: options.method ?? "GET",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.body ? { "content-type": "application/json" } : {}) },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      cache: "no-store",
    });
    if (response.status === 401) askForToken();
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

function seatsNote(text) {
  seats.note.textContent = text || "";
  seats.note.hidden = !text;
}

/** Why a seat route refused, as the owner should read it. */
function seatsRefusal(answer, what) {
  if (answer.status === 403 && answer.body?.no) return `${what} did not go: ${answer.body.message}`;
  if (answer.status === 403) return `${what} is only from the owner's own login or on this computer itself.`;
  if (answer.status === 503) return "This computer isn't connected to anything.";
  if (answer.status === 502) return `bloomwinnow did not answer${answer.body && answer.body.message ? `: ${answer.body.message}` : "."}`;
  if (answer.status === 0) return `${what} did not reach the daemon.`;
  return `${what} did not go: ${(answer.body && answer.body.message) || `the daemon answered ${answer.status}`}`;
}

/** "12 s ago", "4 min ago", else the time. */
function agoOf(iso) {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 90) return `${seconds} s ago`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min ago`;
  return formatTime(iso);
}

function clearCode() {
  for (const timer of pairingTimers) clearInterval(timer);
  pairingTimers = [];
  pairing = null;
  seats.codeValue.textContent = "";
  seats.codeExpiry.textContent = "";
  seats.code.hidden = true;
}

function showCode(code, expiresAt) {
  clearCode();
  pairing = { until: expiresAt, askedAt: Date.now(), sawPairing: false };
  seats.codeValue.textContent = code;
  seats.code.hidden = false;
  const tick = () => {
    const left = pairing ? Math.ceil((pairing.until - Date.now()) / 1000) : 0;
    if (left <= 0) {
      clearCode();
      seatsNote("The code expired; press Show a code for another.");
      return;
    }
    seats.codeExpiry.textContent = `expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  };
  tick();
  pairingTimers = [setInterval(tick, 1000), setInterval(() => void loadBridge(), SEATS_PAIRING_MS)];
}

const CONNECTED = "Connected. You can go back to the website you came from.";

function renderBridge(answer) {
  lastBridge = answer;
  const b = answer.body || {};
  seats.heartbeat.hidden = true;
  seats.claim.hidden = true;
  seats.connect.hidden = answer.status !== 503;
  seats.end.hidden = answer.status !== 200;
  if (b.lends === "tools") seats.lends.textContent = "Your settings lend the programs' own tools (programs.cloud_may_use_tools), so a question can read this computer's files and run commands.";
  if (answer.status === 503) {
    clearCode();
    seats.dot.dataset.state = "stopped";
    seats.state.textContent = "not connected";
    seats.pair.hidden = true;
    return;
  }
  if (answer.status !== 200) {
    clearCode();
    seats.dot.dataset.state = "unknown";
    seats.state.textContent = answer.status === 401 ? "needs the API token" : "could not read the bridge";
    seats.pair.hidden = true;
    return;
  }
  const state = typeof b.state === "string" ? b.state : "unpaired";
  if (state === "claimed" && b.claim) {
    // Card OS1: the code has been used; nothing is stored or taken until the press.
    clearCode();
    const who = typeof b.claim.account === "string" && b.claim.account ? `The account ${b.claim.account}` : "An account";
    seats.claimWords.textContent = `${who} used your code at ${formatTime(b.claim.at)}. Allow it only if that was you, just now. Without an answer by ${formatTime(b.claim.until)} it is refused.`;
    seats.claim.hidden = false;
  }
  if (pairing && state === "pairing") pairing.sawPairing = true;
  const pairedAt = Date.parse(b.pairedAt);
  // Used: the bridge turned paired after this code was asked for.
  if (pairing && state === "paired" && (pairing.sawPairing || (!Number.isNaN(pairedAt) && pairedAt >= pairing.askedAt - 60_000))) {
    clearCode();
    seatsNote(CONNECTED);
  }
  seats.dot.dataset.state = state === "paired" ? "running" : state === "lost" ? "crashed" : "starting";
  seats.state.textContent =
    state === "paired"
      ? `connected${b.pairedAt ? ` since ${formatTime(b.pairedAt)}` : ""}`
      : state === "claimed"
        ? "waiting for your yes"
        : state === "pairing"
        ? `waiting for you to type the code${b.pairingUntil ? ` (until ${formatTime(b.pairingUntil)})` : ""}`
        : state === "lost"
          ? "the connection was lost; press Show a code to connect again"
          : "not connected yet";
  if (typeof b.heartbeatAt === "string" && b.heartbeatAt) {
    seats.heartbeat.textContent = `last heartbeat ${agoOf(b.heartbeatAt)}`;
    seats.heartbeat.hidden = false;
  }
  seats.pair.hidden = b.configured === false;
  seats.pair.textContent = state === "paired" ? "Show a new code" : "Show a code";
  if (state !== "paired" && !seats.pair.hidden) void sayWhetherKeysCanGo();
}

/** Said before the first code and not after it: that no key could be sent from here or taken here. Asked once; where it isn't known, nothing is said. */
let keysAsked = false;
async function sayWhetherKeysCanGo() {
  if (keysAsked) return;
  keysAsked = true;
  const { status, body } = await seatsCall("/api/node-keys/press");
  if (status !== 200 || !body || (body.no !== "window" && body.no !== "system")) return;
  const way = document.createElement("a");
  way.href = "#phone-section";
  way.textContent = "Set up Tailscale";
  seats.keys.replaceChildren(`${body.why} `, way);
  seats.keys.hidden = false;
}

/** What a site's check missed, when the catalog gives no reason of its own. */
function missedOf(check) {
  if (!check || typeof check !== "object") return "";
  const missed = [!check.box && "no prompt box", !check.modelButton && "no model button"].filter(Boolean);
  return missed.join(", ");
}

function siteRow(site, reading) {
  const li = document.createElement("li");
  const title = document.createElement("div");
  title.className = "row-title";
  title.textContent = String(site.site || "");
  const sub = document.createElement("div");
  sub.className = "row-sub";
  const parts = [reading ? "reading…" : site.readAt ? `read ${formatTime(site.readAt)}${typeof site.readBy === "string" ? ` on ${site.readBy}` : ""}` : "not read yet"];
  const why = [site.why, site.reason].find((v) => typeof v === "string" && v.trim());
  parts.push(site.drivable === true ? "drivable" : `not drivable${why ? `: ${why.trim()}` : missedOf(site.check) ? `: ${missedOf(site.check)}` : ""}`);
  if (site.pageDiffers && typeof site.pageDiffers === "object") parts.push(`the page was different ${formatTime(site.pageDiffers.at)}, ${site.pageDiffers.next}`);
  sub.textContent = parts.join(" · ");
  li.append(title, sub);
  const refused = site.refused && typeof site.refused === "object" ? site.refused : null;
  if (refused) {
    const said = document.createElement("div");
    said.className = "row-sub";
    said.textContent = `a reading${refused.readAt ? ` at ${formatTime(refused.readAt)}` : ""} was refused${typeof refused.why === "string" && refused.why ? `: ${refused.why}` : ""}`;
    const accept = document.createElement("button");
    accept.type = "button";
    accept.textContent = "Accept";
    accept.addEventListener("click", () => void acceptReading(String(site.site), accept));
    li.append(said, accept);
  }
  return li;
}

function renderCatalog(answer) {
  if (answer.status === 503) {
    seats.sites.replaceChildren(Object.assign(document.createElement("li"), { textContent: "not set up" }));
    return;
  }
  if (answer.status !== 200 || !answer.body || !Array.isArray(answer.body.sites)) {
    seats.sites.replaceChildren(Object.assign(document.createElement("li"), { textContent: "could not read the catalog" }));
    return;
  }
  seats.sites.replaceChildren(...answer.body.sites.filter((s) => s && typeof s.site === "string").map((s) => siteRow(s, answer.body.reading === true)));
}

/** The seat parts set up here, as the daemon wrote them into this page. A page without the line asks for both. */
const partsStamp = document.querySelector('meta[name="onebrowser-parts"]');
const seatsHas = (part) => !partsStamp || partsStamp.content.split(" ").includes(part);
/** A part that is not set up is not asked for; it reads as the daemon's own 503 would. */
const seatsPart = (part, path) => (seatsHas(part) ? seatsCall(path) : Promise.resolve({ status: 503, body: null }));
/** A line that opens a page of its own is there only where what it opens is set up here. */
for (const [id, part] of [["link-front", "front"], ["link-payments", "payments"], ["link-keys", "bridge"], ["link-bmoretgif", "bmoretgif"]]) {
  const link = el(id);
  if (link) link.hidden = !seatsHas(part);
}
const seatsSection = el("seats-section");
if (seatsSection) seatsSection.hidden = !seatsHas("catalog");
el("connect-section").hidden = false;

/** Whether the service is in the settings: as the page came, and then as "Connect" and "Disconnect" left it. */
let serviceSetUp = seatsHas("bridge");
/** Not set up, it is asked for no more than a part that isn't: `renderBridge` reads it as the daemon's own 503. */
const bridgeNow = () => (serviceSetUp ? seatsCall("/api/seats/bridge") : Promise.resolve({ status: 503, body: { lends: partsStamp && seatsHas("lends-tools") ? "tools" : "answers" } }));

async function loadBridge() {
  renderBridge(await bridgeNow());
}

async function loadSeats() {
  if (window.onebrowserCanAsk?.() === false) return;
  seatsAsked = true;
  const [bridge, catalog] = await Promise.all([bridgeNow(), seatsPart("catalog", "/api/seats/catalog")]);
  renderBridge(bridge);
  renderCatalog(catalog);
}

async function acceptReading(site, button) {
  if (!agreed(`Make this reading the catalog for ${site}?`)) return;
  button.disabled = true;
  const answer = await seatsCall("/api/seats/accept", { method: "POST", body: { site } });
  seatsNote(answer.status === 200 ? `The reading is ${site}'s catalog now.` : answer.status === 404 ? "That reading is gone." : seatsRefusal(answer, "Accepting"));
  await loadSeats();
}

async function answerClaim(allow, at) {
  seats.allow.disabled = seats.refuse.disabled = true;
  if (allow) seatsNote("If a small window opens on this computer's screen, answer it there. It waits for a minute.");
  const answer = await seatsCall("/api/seats/bridge/confirm", { method: "POST", body: allow ? { allow, at } : { allow } });
  seats.allow.disabled = seats.refuse.disabled = false;
  seatsNote(answer.status === 200 ? (allow ? CONNECTED : "Refused, so nothing is connected. If you want to connect, press Show a code.") : seatsRefusal(answer, allow ? "Allowing" : "Refusing"));
  await loadBridge();
}
seats.allow.addEventListener("click", () => {
  const claim = lastBridge && lastBridge.body && lastBridge.body.claim;
  if (!claim) return;
  const who = typeof claim.account === "string" && claim.account ? `the account ${claim.account}` : "an account that gave no name";
  // Card W5: asked by the browser itself, with the account as the daemon gave it.
  if (agreed(`Connect this computer to ${who}, which used your code at ${formatTime(claim.at)}? It can then send this computer questions, on your plan. Press OK only if that was you, just now.`)) void answerClaim(true, claim.at);
});
seats.refuse.addEventListener("click", () => void answerClaim(false));

/** Connect: the service goes into the settings, and the first code is asked for at once. */
seats.press.addEventListener("click", async () => {
  seats.press.disabled = true;
  seatsNote("");
  const answer = await seatsCall("/api/seats/bridge/connect", { method: "POST", body: {} });
  seats.press.disabled = false;
  // Connected from another window meanwhile: go on with what is there.
  if (answer.status !== 200 && answer.body?.error !== "connected") return seatsNote(seatsRefusal(answer, "Connecting"));
  serviceSetUp = true;
  await loadBridge();
  if (answer.status === 200) await askForCode();
});

/** Disconnect: the settings forget the service, and this computer's account there is ended. */
seats.end.addEventListener("click", async () => {
  if (!agreed("Disconnect this computer? Websites can't ask it any more, until you connect it again.")) return;
  seats.end.disabled = true;
  clearCode();
  const answer = await seatsCall("/api/seats/bridge/disconnect", { method: "POST", body: {} });
  seats.end.disabled = false;
  if (answer.status !== 200) return seatsNote(seatsRefusal(answer, "Disconnecting"));
  serviceSetUp = false;
  seats.another.hidden = true;
  await loadBridge();
  seatsNote(`Disconnected. bloomwinnow may still list this computer${answer.body?.told ? "" : ", and couldn't be told just now"}: you can unpair it in its settings.`);
});

/** Ask for a code; `another` is the answer to the question the daemon asks before the first one, and is left out until it is given. */
async function askForCode(another) {
  const buttons = [seats.pair, seats.anotherYes, seats.anotherNo];
  for (const button of buttons) button.disabled = true;
  seatsNote("");
  clearCode();
  const answer = await seatsCall("/api/seats/bridge/pair", another === undefined ? { method: "POST" } : { method: "POST", body: { another } });
  for (const button of buttons) button.disabled = false;
  const ask = answer.status === 409 && answer.body?.error === "another_computer";
  seats.another.hidden = !ask;
  seats.pair.hidden = ask;
  if (ask) return seats.anotherYes.focus();
  const code = answer.body && typeof answer.body.code === "string" ? answer.body.code : "";
  const until = answer.body ? Date.parse(answer.body.expiresAt) : NaN;
  if (answer.status === 200 && code && !Number.isNaN(until) && until > Date.now()) showCode(code, until);
  else seatsNote(answer.status === 200 ? "The daemon answered no code." : seatsRefusal(answer, "Asking for a code"));
  await loadBridge();
}
seats.pair.addEventListener("click", () => {
  const paired = lastBridge && lastBridge.body && lastBridge.body.state === "paired";
  if (paired && !agreed("Show a new code? The current connection ends as soon as the code is used, even before anyone says yes here. After a no, or no answer, this computer has to be connected anew.")) return;
  void askForCode();
});
seats.anotherYes.addEventListener("click", () => void askForCode(true));
seats.anotherNo.addEventListener("click", () => void askForCode(false));

void loadSeats();
setInterval(() => void loadSeats(), SEATS_MS);
