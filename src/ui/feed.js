/**
 * M23's front page: the owner's seven subscriptions as one stream.
 *
 * Their spec, from 16 September: picture-or-graphic ideally, headline plus
 * summary acceptable, one merged stream, a per-source filter, and *it should
 * feel like a front page*.
 *
 * **A tap goes to the publisher's own URL, in the tablet's own browser, and
 * that is the design rather than a leak.** A headline is a public thing; the
 * article is what the subscription unlocks, and today the owner opens it
 * however they open anything. M27 is what changes that — the reading path that
 * serialises a page through the daemon so the tablet asks a publisher for
 * nothing — and this page is deliberately not that. When M27 lands, this href
 * is the line that changes.
 *
 * **Pictures are different, and they already work that way.** The daemon
 * fetched them; the client holds an opaque token and never an address, which
 * `forClient` guarantees by having nowhere to put one. So an image is fetched
 * from the daemon with the token in a header and shown as a blob — an
 * `<img src>` cannot carry an Authorization header, and the plan forbids the
 * token travelling in a query string.
 */

const TOKEN_KEY = "onebrowser.token";

/** How many decoded pictures to hold at once. */
const LIVE_PICTURES = 24;

const ui = {
  cards: document.getElementById("cards"),
  sources: document.getElementById("sources"),
  note: document.getElementById("note"),
  updated: document.getElementById("updated"),
  refresh: document.getElementById("refresh"),
  dialog: document.getElementById("token-dialog"),
  form: document.getElementById("token-form"),
  input: document.getElementById("token-input"),
  cancel: document.getElementById("token-cancel"),
};

/** The profile filter, or null for everything. */
let filter = null;
let items = [];

/* ---------- token, shared with the dashboard ---------- */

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
  } catch {
    /* private browsing; it just will not be remembered */
  }
}

function askForToken() {
  if (ui.dialog.open) return;
  ui.input.value = "";
  ui.dialog.showModal();
}

ui.form.addEventListener("submit", () => {
  const value = ui.input.value.trim();
  if (!value) return;
  setToken(value);
  void load();
});

ui.cancel.addEventListener("click", () => ui.dialog.close());

/* ---------- fetching ---------- */

async function api(path) {
  const token = getToken();
  const response = await fetch(path, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    cache: "no-store",
  });
  if (response.status === 401) {
    const error = new Error("unauthorized");
    error.unauthorized = true;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`${path} returned ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response;
}

/* ---------- pictures ---------- */

/**
 * Decoded pictures, oldest first, so the oldest can be released.
 *
 * A hundred cards at the sizes the daemon measured is some 20 MB of decoded
 * image held for a page the owner may have scrolled past. Blob URLs are not
 * collected while a document references them, so they are revoked by hand.
 */
const pictures = new Map();

function remember(token, url) {
  pictures.set(token, url);
  while (pictures.size > LIVE_PICTURES) {
    const oldest = pictures.keys().next().value;
    URL.revokeObjectURL(pictures.get(oldest));
    pictures.delete(oldest);
  }
}

/**
 * Fetch one card's picture, or leave the card without one.
 *
 * **404 is the ordinary answer, not a failure.** The daemon refuses anything
 * that is not an image, anything over its cap, and anything a publisher would
 * not serve — and an absent picture is a card, so nothing is reported here.
 */
async function showPicture(img, token) {
  if (pictures.has(token)) {
    img.src = pictures.get(token);
    return;
  }
  try {
    const response = await api(`/api/feed/image/${encodeURIComponent(token)}`);
    const url = URL.createObjectURL(await response.blob());
    remember(token, url);
    img.src = url;
  } catch (error) {
    if (error.unauthorized) throw error;
    img.remove();
  }
}

/**
 * Pictures are fetched as a card nears the screen, not when it is built.
 *
 * A hundred requests fired at the daemon on load would make the whole page
 * wait on the last of them, and the owner reads the first three.
 */
const watcher =
  typeof IntersectionObserver === "function"
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const img = entry.target;
            watcher.unobserve(img);
            void showPicture(img, img.dataset.token);
          }
        },
        { rootMargin: "400px" },
      )
    : /**
       * Where there is no observer, fetch at once rather than never.
       *
       * Deferring is an optimisation; **not showing the owner a picture is a
       * missing feature.** A browser without the observer should get a slower
       * front page, not a worse one.
       */
      {
        observe(img) {
          void showPicture(img, img.dataset.token);
        },
        unobserve() {},
      };

/* ---------- rendering ---------- */

function when(iso) {
  if (!iso) return "";
  const then = new Date(iso);
  const minutes = Math.round((Date.now() - then.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return then.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function card(item) {
  const link = document.createElement("a");
  link.className = item.hasImage ? "card" : "card no-picture";
  link.href = item.link;
  /**
   * The publisher's page opens in the tablet's own browser, and `noopener`
   * means the page it opens cannot reach back into this one.
   */
  link.target = "_blank";
  link.rel = "noopener noreferrer";

  if (item.hasImage) {
    const img = document.createElement("img");
    img.className = "shot";
    img.alt = "";
    img.loading = "lazy";
    img.dataset.token = item.token;
    link.append(img);
    watcher.observe(img);
  }

  const body = document.createElement("div");
  body.className = "body";

  const source = document.createElement("span");
  source.className = "source";
  source.textContent = item.profile;

  const headline = document.createElement("h2");
  headline.className = "headline";
  headline.textContent = item.title;

  body.append(source, headline);

  if (item.summary) {
    const summary = document.createElement("p");
    summary.className = "summary";
    summary.textContent = item.summary;
    body.append(summary);
  }

  const stamp = document.createElement("span");
  stamp.className = "when";
  stamp.textContent = when(item.published ?? item.firstSeen);
  body.append(stamp);

  link.append(body);
  return link;
}

function say(message) {
  ui.note.textContent = message;
  ui.note.hidden = !message;
  /**
   * The header's "updated" line is emptied whenever something is being
   * explained instead. Seen in a real browser: every failure state left a lone
   * em-dash floating under the title, which reads as a rendering fault rather
   * than as a placeholder — and no assertion would ever have called it one.
   */
  if (message) ui.updated.textContent = "";
}

/** What the row currently shows, so it is rebuilt only when it must be. */
let sourcesShowing = "";

function pressed() {
  for (const chip of ui.sources.children) {
    chip.setAttribute("aria-pressed", String((chip.dataset.profile ?? null) === filter));
  }
}

function drawSources() {
  const counts = new Map();
  for (const item of items) counts.set(item.profile, (counts.get(item.profile) ?? 0) + 1);

  /**
   * **Rebuilt only when the sources change, not on every filter tap.**
   * Replacing the row destroys the button the owner just pressed: focus
   * goes with it, so a keyboard or switch user is returned to the top of the
   * document by their own tap, and a touch user loses the pressed state
   * mid-gesture. Toggling the attribute leaves the element they touched alone.
   */
  const signature = [...counts].map(([p, n]) => `${p}:${n}`).join("|");
  if (signature === sourcesShowing) {
    pressed();
    return;
  }
  sourcesShowing = signature;

  ui.sources.replaceChildren();
  if (counts.size < 2) return; // one publisher needs no filter

  const all = document.createElement("button");
  all.type = "button";
  all.textContent = `All ${items.length}`;
  delete all.dataset.profile;
  all.setAttribute("aria-pressed", String(filter === null));
  all.addEventListener("click", () => {
    filter = null;
    draw();
  });
  ui.sources.append(all);

  for (const [profile, count] of [...counts].sort((a, b) => b[1] - a[1])) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.dataset.profile = profile;
    chip.textContent = `${profile} ${count}`;
    chip.setAttribute("aria-pressed", String(filter === profile));
    chip.addEventListener("click", () => {
      filter = filter === profile ? null : profile;
      draw();
    });
    ui.sources.append(chip);
  }
}

function draw() {
  drawSources();
  const showing = filter === null ? items : items.filter((i) => i.profile === filter);
  ui.cards.replaceChildren(...showing.map(card));
  /**
   * **An empty page is a state, not a blank**, and there are three of them.
   * A front page with nothing on it and nothing to say is indistinguishable
   * from one that is broken.
   */
  if (items.length === 0) {
    say(
      "Nothing has been polled yet. The daemon fetches feeds for subscription " +
        "profiles that are switched on and have feeds configured; until then " +
        "this page stays empty and that is not a fault.",
    );
  } else if (showing.length === 0) {
    say(`Nothing from ${filter} in what has been polled.`);
  } else {
    say("");
  }
}

/* ---------- loading ---------- */

async function load() {
  try {
    const response = await api("/api/feed?limit=300");
    items = (await response.json()).items ?? [];
    ui.updated.textContent = `${items.length} cards, updated just now`;
    draw();
  } catch (error) {
    if (error.unauthorized) {
      say("This browser is not signed in.");
      askForToken();
      return;
    }
    /**
     * **A daemon that is running but older than this page.**
     *
     * The UI ships from disk and the daemon does not, so between a UI change
     * landing and the next restart the page is newer than the routes it calls.
     * Found by opening this page in a real Chrome against the live daemon: it
     * answered **404** for `/api/feed`, and the page said "could not reach the
     * daemon" — which is false, and would have sent the owner looking for a
     * network problem that did not exist. jsdom could not have found it; the
     * stub always answered.
     */
    if (error.status === 404) {
      say(
        "This daemon does not have the feed routes yet. The page ships from " +
          "disk and the daemon does not, so it is running a build older than " +
          "this page — a restart is what they are waiting for.",
      );
      return;
    }
    // Genuinely unreachable, which is a different thing to tell someone.
    say(`Could not reach the daemon: ${error.message}`);
  }
}

ui.refresh.addEventListener("click", () => void load());

/**
 * Refreshed when the owner comes back to it rather than on a timer: the
 * poller's own interval is hours, and a page that fetches while nobody is
 * looking is a phone radio kept awake for nothing.
 */
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void load();
});

void load();
