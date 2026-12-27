/**
 * Boot for the reading view.
 *
 * Separate from `reading.js` so that module stays free of side effects on
 * import: its tests import `mountMirror` and `neutraliseRefreshes` directly, and
 * a module that mounts something when you import it is a module that cannot be
 * tested without a document.
 *
 * ## Three layers close the session, because none of them is a promise
 *
 * A reading session holds a **recorder attached to a publisher's page**. Left
 * open it runs for the life of the daemon, on a machine with 16 GB. The live
 * view is saved by a socket closing; this transport is `fetch`, so there is no
 * departure to observe and the page has to say so itself — three times, in
 * three ways that fail differently:
 *
 * 1. **`pagehide` → `sendBeacon`.** The prompt one. A beacon survives page
 *    teardown where a `fetch` is cancelled with the document. Usually right,
 *    and quietly lost when it is not.
 * 2. **A heartbeat while visible.** The one that knows about tablets: it stops
 *    when the screen sleeps, and the daemon closes the session 45 s later.
 * 3. **The daemon's sweep.** Depends on no client behaving at all.
 *
 * **Closing on a sleeping tablet is the right direction, not the wrong one.**
 * *Sessions are cheap to reopen; recorders are expensive to leave attached* —
 * the page is still sitting in the profile's own browser, so coming back
 * reopens and the reader sees the article again within a second.
 */
/**
 * **Relative, and that is load-bearing.**
 *
 * An absolute `/ui/reading.js` is invisible to the rewriter that prepares this
 * page for the interception shell — it rewrites `src` and `href` in the HTML
 * and cannot see inside a module. Served under a publisher's name, that import
 * went to *their* `/ui/reading.js`, so the page loaded, the boot script loaded,
 * and the mirror never mounted.
 *
 * A relative specifier resolves against this module's own URL, which already
 * carries the prefix when there is one. **Nothing to rewrite is better than
 * something to remember to rewrite.**
 */
import { MirrorNotSandboxed, mountMirror } from "./reading.js";

const TOKEN_KEY = "onebrowser.token";
/** Matches the daemon's own heartbeat arithmetic: three misses is 45 s. */
const HEARTBEAT_MS = 15_000;
/** How often to ask for events while there are none yet. */
const POLL_MS = 400;
/**
 * How long to wait for a first event before saying so.
 *
 * **A session opens before the recorder has drained**, so the first `draw()`
 * finds nothing — which is not an error and was not a state the page had until
 * it met one: it drew once, found an empty list, and sat on *Waiting for the
 * page…* for ever. A recording that has produced nothing after this long has
 * something wrong with it, and silence is the worst way to say so.
 */
const FIRST_EVENT_TIMEOUT_MS = 20_000;

/**
 * **Where our own routes live, which is not always the origin's root.**
 *
 * Served from the daemon it is `""` and everything is an absolute path as
 * written. **Served through the interception shell it is a reserved prefix**,
 * because the origin is then the publisher's own name and `/api/reading/…`
 * would be a request for *their* `/api/reading/…`.
 *
 * Read from the page rather than guessed from `location`, because the page is
 * the only thing that knows which way it was served.
 */
const BASE = typeof window.__onebrowserBase === "string" ? window.__onebrowserBase : "";

const state = document.getElementById("reading-state");
const mount = document.getElementById("reading-mirror");

/** Say what is true, in words the owner can act on. */
function say(message) {
  state.textContent = message;
  state.hidden = false;
}

function token() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    // A private window, or a browser told to block site data. Not an error
    // worth a stack trace: it means "no token", which the caller handles.
    return null;
  }
}

function headers() {
  const value = token();
  return value ? { authorization: `Bearer ${value}` } : {};
}

let session = null;
let heartbeat = null;
let mounted = false;

/**
 * Where the session comes from.
 *
 * `?profile=wired` opens one — **the page the owner opens is the thing that
 * opens the session**, rather than a button they have to find first. A path of
 * `/ui/reading/<id>` attaches to one that already exists, which is what the
 * daemon's own link produces.
 */
const wanted = new URLSearchParams(location.search).get("profile");

async function open() {
  /**
   * **Told, when the shell tells us.** Under the interception shell the
   * address is the publisher's own — `/article`, `/section/world` — so the last
   * path segment is not a session id and never was. The page cannot work that
   * out from where it is; it has to be said.
   */
  if (typeof window.__onebrowserSession === "string") return window.__onebrowserSession;

  if (!wanted) {
    const fromPath = location.pathname.split("/").filter(Boolean).pop();
    return fromPath && fromPath !== "reading.html" ? fromPath : null;
  }
  const response = await fetch(`${BASE}/api/reading`, {
    method: "POST",
    headers: { ...headers(), "content-type": "application/json" },
    body: JSON.stringify({ profile: wanted }),
  });
  if (response.status === 401) {
    say("This device is not signed in to onebrowser.");
    return null;
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    say(body.message ?? `The daemon answered ${response.status}.`);
    return null;
  }
  const opened = await response.json();
  if (opened.idle) {
    /**
     * **Nothing is wrong; there is simply nothing open.** The live view earned
     * this sentence in M24 against a white canvas, and a sleeping profile's
     * only tab is the page this daemon serves — mirroring it would show the
     * owner a card about their own daemon where they expected an article.
     */
    say(`${wanted} has no page open to read.`);
    return null;
  }
  return opened.session;
}

async function draw() {
  const response = await fetch(`${BASE}/api/reading/${encodeURIComponent(session)}/events`, {
    headers: headers(),
  });
  if (response.status === 404) {
    // Swept, or closed elsewhere. Reopening is cheap; saying nothing is not.
    session = null;
    return;
  }
  if (!response.ok) return;

  const { events, recording } = await response.json();
  if (!events?.length) {
    if (!mounted) say(recording ? "Waiting for the page…" : "Nothing has been recorded yet.");
    return;
  }
  // Mounted once. A second mount would build a second mirror over the first.
  if (mounted) return;
  mountMirror(events, mount);
  mounted = true;
  state.hidden = true;
}

function beat() {
  clearInterval(heartbeat);
  heartbeat = setInterval(() => {
    // Only while visible: a heartbeat from a sleeping tablet would be a lie
    // about somebody reading, and the recorder is the expensive thing.
    if (document.visibilityState !== "visible" || !session) return;
    void fetch(`${BASE}/api/reading/${encodeURIComponent(session)}/heartbeat`, {
      method: "POST",
      headers: headers(),
    }).catch(() => undefined);
  }, HEARTBEAT_MS);
}

/** Ask until there is something to draw, then stop asking. */
async function drawWhenReady() {
  const deadline = Date.now() + FIRST_EVENT_TIMEOUT_MS;
  while (!mounted && session && Date.now() < deadline) {
    await draw();
    if (mounted || !session) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  if (!mounted && session) {
    say("The daemon is recording this page but has sent nothing to show yet.");
  }
}

async function start() {
  try {
    session = await open();
    if (!session) return;
    beat();
    await drawWhenReady();
  } catch (error) {
    if (error instanceof MirrorNotSandboxed) {
      // Deliberately not rendered. The reason is shown rather than swallowed,
      // because a page that silently does not appear is the hardest to chase.
      say("Refused to show this page: the mirror did not render in its sandbox.");
    } else {
      say(`Could not open this reading session: ${error.message}`);
    }
  }
}

/**
 * Coming back reopens. The tablet slept, the session was closed by design, and
 * the article is still in the profile's browser — so this costs a round trip
 * and not a reading.
 */
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (session || !wanted) return;
  mounted = false;
  void start();
});

/**
 * `pagehide` rather than `beforeunload`: it fires on a tab being closed **and**
 * on mobile Safari and Chrome putting a page into the back/forward cache, which
 * `beforeunload` does not reliably do. `sendBeacon` rather than `fetch`, because
 * a fetch started during teardown is cancelled with the document.
 */
window.addEventListener("pagehide", () => {
  if (!session) return;
  const value = token();
  // The beacon cannot carry a header, so the token travels as a body field on
  // a POST the daemon treats as a close. A token in a query string would be a
  // token in somebody's logs.
  navigator.sendBeacon?.(
    `${BASE}/api/reading/close`,
    new Blob([JSON.stringify({ session, token: value })], { type: "application/json" }),
  );
});

void start();
