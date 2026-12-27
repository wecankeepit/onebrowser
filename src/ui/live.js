// The live view page. Plan section 11: a canvas, a tab selector, a soft-keyboard
// button for phones (a computer types after a click on the page), and a Done
// button that resolves the pending challenge.
//
// The canvas is whatever size the phone gives it, so pointer coordinates go up
// as fractions of the canvas and the daemon turns them back into the page's own
// coordinates using the metrics on the most recent frame.

const TOKEN_KEY = "onebrowser.token";
const el = (id) => document.getElementById(id);

const ui = {
  profile: el("live-profile"),
  tokenForm: el("live-token-form"),
  tokenInput: el("live-token-input"),
  tokenWhy: el("live-token-why"),
  state: el("live-state"),
  frameAge: el("live-frame-age"),
  reconnect: el("live-reconnect"),
  banner: el("live-banner"),
  canvas: el("screen"),
  tabs: el("tab-select"),
  keyboard: el("keyboard"),
  keyboardInput: el("keyboard-input"),
  done: el("done"),
  giveUp: el("give-up"),
  openForm: el("live-open"),
  canvasWrap: el("canvas-wrap"),
  hint: el("live-hint"),
  openUrl: el("open-url"),
};

const context = ui.canvas.getContext("2d");
const profile = decodeURIComponent(location.pathname.split("/").filter(Boolean)[2] ?? "");
ui.profile.textContent = profile;

let socket = null;
let readOnly = false;
let pendingChallenge = null;
let lastFrameAt = 0;
/** True while the picture is a screenshot standing in for a still page. */
let staticPicture = false;

/**
 * Whether the daemon has said this profile has nothing open, M25.
 *
 * Set by the `idle` message and cleared when the owner asks for a page.
 * It exists so `drawFrame` does not have to guess from a picture what the
 * daemon has already told us in words — see the comment there.
 */
let nothingOpen = false;

/**
 * The stored token, and **why there isn't one** when there isn't.
 *
 * The two empty cases are not the same thing and the panel has to tell them
 * apart. "Nothing stored" is a device that has never signed in here. "Storage
 * would not answer" is a browser refusing the read — a private window, storage
 * the owner has blocked for the site, or a quota error — and in that case
 * the token may be sitting right there, unreadable, which looks identical from
 * the daemon's side and is a completely different thing to be told.
 */
function storedToken() {
  try {
    const value = localStorage.getItem(TOKEN_KEY);
    return value ? { value, why: "stored" } : { value: "", why: "none stored" };
  } catch {
    return { value: "", why: "unreadable" };
  }
}

function token() {
  return storedToken().value;
}

/**
 * When the socket last opened, or null if it never has in this page's life.
 *
 * The one fact that separates "this device has never signed in" from
 * "something that was working stopped working", which is the difference
 * between a prompt the owner should type into and a bug they should report.
 */
let connectedAt = null;

/**
 * What the connection is doing, said plainly.
 *
 * A live view that shows a frozen last frame is indistinguishable from one that
 * is working, and on 6 September 2026 an owner answered a rehearsal on a
 * page that never reached the daemon at all. So the state is one of
 * connecting / connected / lost, it is visible, and "lost" offers a way back
 * rather than sitting there looking alive.
 */
function setState(text, options = {}) {
  ui.state.textContent = text;
  ui.state.dataset.state = options.kind ?? text;
  // Read-only too: Reconnect is how this screen takes the driver's seat back.
  ui.reconnect.hidden = options.kind !== "lost" && options.kind !== "read-only";
}

/** How old the picture on screen is, which is the other half of "is this live". */
function renderFrameAge() {
  if (staticPicture) {
    // A still page is not a stalled one. The daemon re-photographs it every
    // three seconds, so what is on screen is current even though nothing moves.
    // This reports what the daemon said, so it holds whether or not this
    // browser has finished decoding the picture.
    ui.frameAge.textContent = "static";
    ui.frameAge.dataset.state = "ok";
    return;
  }
  if (!lastFrameAt) {
    ui.frameAge.textContent = "";
    return;
  }
  const seconds = Math.round((Date.now() - lastFrameAt) / 1000);
  ui.frameAge.textContent = seconds < 2 ? "live" : `last frame ${seconds}s ago`;
  ui.frameAge.dataset.state = seconds > 10 ? "warn" : "ok";
}

setInterval(renderFrameAge, 1000);

function showBanner(message) {
  ui.banner.hidden = !message;
  ui.banner.textContent = message ?? "";
}

/* ---------- signing this device in ---------- */

/**
 * Raise the panel, **always with a reason in it**.
 *
 * It used to write the text only `if (problem)`, and the panel ships with a
 * sensible default paragraph — so on a first prompt the owner read
 * something true. But `signedInAfterAll()` clears that paragraph, so the
 * *second* time the panel went up with a falsy problem it went up blank: an
 * input and a button and nothing saying what wanted them. That is what the
 * owner was looking at on 16 September, and a credential box with no reason
 * in it is the confident empty answer in a form a person can type into.
 *
 * Two things changed, and it is worth being clear which one did the work: the
 * fix is that `whyRefused()` always has something to say, so the only caller
 * never passes nothing. Setting the text unconditionally here is defence for a
 * *future* caller, and by construction no test can reach it today — a blank
 * box is the one outcome this function must not be able to produce, whoever
 * calls it and however little they know.
 */
function askForToken(problem) {
  setState("not signed in", { kind: "lost" });
  ui.tokenWhy.textContent =
    problem ||
    "The daemon would not accept this device, and the page did not record why. " +
      "That is a bug — please report the time you saw this.";
  ui.tokenForm.hidden = false;
  ui.tokenInput.focus();
}

/**
 * What to put in the panel when a ticket request comes back 401.
 *
 * Every branch says which of the two things is true — whether this device has
 * a token to send — and whether the view had been working, which is the fact
 * nobody could establish from a screenshot.
 */
function whyRefused() {
  const stored = storedToken();
  const first =
    stored.why === "stored"
      ? "The daemon refused the token saved on this device."
      : stored.why === "unreadable"
        ? "This browser will not let the page read its saved data, so no token could be sent. " +
          "Signing in again works for this tab."
        : "This device has not signed in to the dashboard on this address. The live view " +
          "drives a browser, so it needs the owner token.";
  if (connectedAt === null) return first;
  // It was working. Say so, and say when: a refusal of something that had been
  // connected is a different bug from never having signed in, and the time is
  // the only thing that ties it to what the daemon wrote down.
  const since = Math.round((Date.now() - connectedAt) / 1000);
  return (
    `${first} The view was connected until ${new Date(connectedAt).toLocaleTimeString()} ` +
    `(${since}s ago), so this is a refusal of something that had been working.`
  );
}

/**
 * And take it down again the moment the connection proves it is not needed.
 *
 * It only ever hid on its **own submit**, so once raised it stayed — and the
 * owner saw "this device has not signed in" filling a 14.6-inch screen at
 * 04:15, 04:25 and again after a restart, twice of those while the header next
 * to it read `driving`. A panel that contradicts the page it is on is wrong in
 * every state it can be in, whatever raised it.
 *
 * It is not only untidy. It is a large text box sitting directly above the
 * open-a-page box on a cramped screen, and the owner spent a night unable to
 * get a page to open — I am not claiming that is the cause, but a stale panel
 * asking for a credential nobody needs is a thing a person will type into.
 *
 * Called where the socket opens rather than where the ticket succeeds: a ticket
 * proves the daemon would talk to us, and an open socket proves it did.
 */
function signedInAfterAll() {
  connectedAt = Date.now();
  ui.tokenForm.hidden = true;
  ui.tokenWhy.textContent = "";
}

ui.tokenForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const value = ui.tokenInput.value.trim();
  if (!value) return;
  try {
    localStorage.setItem(TOKEN_KEY, value);
  } catch {
    // A private window, or storage the browser will not give us. The value is
    // still good for this attempt; it just will not survive a reload.
  }
  ui.tokenForm.hidden = true;
  ui.tokenInput.value = "";
  showBanner(null);
  void connect("token form");
});

/* ---------- the socket ---------- */

/**
 * Every entry into `connect()` since this page loaded.
 *
 * Kept because the *trigger* is unknown and guessing at it is how this week
 * went. Three call sites exist — startup, the token form, the Reconnect button
 * — and none of them plausibly fires twice 82ms apart on a fresh load. So the
 * page says who called and when, the daemon writes it down, and the answer
 * comes from a device rather than from reading the source again.
 */
const connectEntries = [];
const pageLoadedAt = Date.now();

/**
 * The attempt in flight, if any — **the guard the socket check cannot be**.
 *
 * 16 September, 13:48: two `live.opened` lines 82ms apart from one page load,
 * the second refused as a stranger, both closing with `0 input event(s)`. The
 * owner had `wired.com` typed in the box and the view could not accept it.
 *
 * `5fdf4b6` fixed the *sequential* case — a later `connect()` over a live
 * socket, twelve seconds apart. This is the concurrent one, and the existing
 * guard is structurally unable to catch it: it reads `socket` before an
 * `await` and assigns it after. Two calls entering in the same tick both see
 * nothing, both fetch a ticket, and both open. The window is exactly the
 * length of the ticket round trip.
 *
 * So the guard is on the attempt rather than on its result. A second entrant
 * joins the first and gets the same promise: two callers wanting a connection
 * are satisfied by one connection, which is the whole of what they wanted.
 */
let connecting = null;

function connect(why) {
  connectEntries.push({
    why,
    at: Date.now() - pageLoadedAt,
    joined: connecting !== null,
  });
  // Said out loud whether or not anything is listening yet; if the socket is
  // already up, this is a second entry worth reporting on its own.
  reportConnectEntries();
  if (connecting) return connecting;
  connecting = attempt().finally(() => {
    connecting = null;
  });
  return connecting;
}

/**
 * Tell the daemon how this page got here, if there is anywhere to tell.
 *
 * Over the socket rather than the ticket request, because a joined entry never
 * asks for a ticket — and a joined entry is precisely the evidence wanted.
 */
function reportConnectEntries() {
  if (socket?.readyState !== WebSocket.OPEN) return;
  send({ type: "trace", entries: connectEntries });
}

async function attempt() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";

  /**
   * Replace **our own** socket before opening another, M25.
   *
   * The owner opened the live view on their tablet, one tab, and was told
   * "Someone else is driving. This view is read-only." Nobody else was there:
   *
   *     01:37:38  wired  live.opened  operator attached
   *     01:37:50  wired  live.opened  read-only viewer attached
   *
   * One page, two sockets, twelve seconds apart. `connect()` assigned
   * `socket = new WebSocket(url)` over the top of a live one, so the first kept
   * the driver claim and the second — the one this page then listened to and
   * sent through — was refused as a stranger. Both logs read `0 input
   * event(s)`, because every tap went down the read-only socket. The page
   * collided with itself and blamed a person who did not exist.
   *
   * Awaited rather than fired and forgotten: the server releases the claim when
   * it sees the close, so opening the next socket first is the race that caused
   * this. Capped, because a socket that will not close must not strand the
   * owner on a dead page for ever.
   */
  if (socket) {
    const closing = socket;
    socket = null;
    if (closing.readyState === WebSocket.OPEN || closing.readyState === WebSocket.CONNECTING) {
      await new Promise((resolve) => {
        const done = () => resolve();
        closing.addEventListener("close", done, { once: true });
        setTimeout(done, 1500);
        try {
          closing.close(1000, "reconnecting");
        } catch {
          done();
        }
      });
    }
  }

  /**
   * A browser cannot set a header when opening a WebSocket, so something has to
   * travel in the URL. It used to be the owner token, which was defensible
   * while the daemon was only on loopback and stopped being so once
   * `tailscale serve` began fronting it. Now it is a ticket: thirty seconds,
   * this profile, one connection. A proxy that logs the path logs something
   * already spent.
   */
  let ticket;
  try {
    const response = await fetch("/api/live/ticket", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token()}` },
      body: JSON.stringify({ profile }),
    });
    if (response.status === 401) {
      /**
       * Not an error: a device that has not signed in here yet.
       *
       * The token lives in localStorage per origin, so a phone opening this
       * page on the tailnet name has never seen one however many times the
       * owner has used the dashboard on another address. Saying "error" told
       * them nothing they could do; a form does.
       */
      askForToken(whyRefused());
      return;
    }
    if (!response.ok) {
      setState("error", { kind: "error", message: "could not get a ticket" });
      return;
    }
    ticket = (await response.json()).ticket;
  } catch {
    setState("error", { kind: "error", message: "could not reach the daemon" });
    return;
  }

  /**
   * The challenge this viewer came for, if the link said so, M25.
   *
   * Straight through from `/ui/live/<profile>?challenge=<id>` — the attention
   * row's link and the notification's both carry it, and nothing else does.
   * Without it the daemon reopens the profile's pending challenge on **every**
   * attach, so connecting for any other reason navigates the browser somewhere
   * nobody asked to go.
   */
  const came = new URLSearchParams(location.search).get("challenge");
  const forChallenge = came ? `&challenge=${encodeURIComponent(came)}` : "";
  const url = `${scheme}://${location.host}/api/live/${encodeURIComponent(profile)}?ticket=${encodeURIComponent(ticket)}${forChallenge}`;
  socket = new WebSocket(url);

  setState("connecting", { kind: "connecting" });

  socket.addEventListener("open", () => {
    setState("connected", { kind: "connected" });
    signedInAfterAll();
  });
  socket.addEventListener("message", (event) => {
    // The size of what arrived, measured before `JSON.parse` has an opinion
    // about it — and attributed in the `frame` case, where the type is known.
    // Guessing "big enough to be a frame" would be deciding from the bytes what
    // the message already says, which is the mistake `drawFrame` was fixed for.
    arrivedBytes = typeof event.data === "string" ? event.data.length : 0;
    onMessage(event.data);
  });
  socket.addEventListener("close", (event) => {
    // Say why, because "lost" without a reason is the same problem in a
    // shorter sentence.
    const why = event.reason || (event.code === 1006 ? "the connection dropped" : `code ${event.code}`);
    setState(`lost: ${why}`, { kind: "lost" });
    if (event.code === 4001) showBanner(event.reason || "the daemon refused this view");
  });
  socket.addEventListener("error", () => setState("lost: could not connect", { kind: "lost" }));
}

ui.reconnect.addEventListener("click", () => {
  showBanner(null);
  // A ticket is single use, so reconnecting means asking for a new one.
  void connect("reconnect button");
});

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function onMessage(raw) {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }

  switch (message.type) {
    case "hello":
      // Now there is somewhere to say it. Every entry since page load, once the
      // socket is up — including any that joined an attempt already running,
      // which is the shape that would explain 13:48.
      reportConnectEntries();
      readOnly = Boolean(message.read_only);
      pendingChallenge = message.pending_challenge ?? null;
      setState(readOnly ? "read-only" : "driving", { kind: readOnly ? "read-only" : "driving" });
      if (readOnly) showBanner(readOnlyReason(message));
      renderTabs(message.tabs ?? []);
      ui.done.disabled = !pendingChallenge;
      // Only a challenge can be abandoned, so the honest ending appears only
      // when there is one — an always-present "give up" on a view with nothing
      // pending is an offer to abandon something that does not exist.
      ui.giveUp.hidden = !pendingChallenge;
      // Say how big this screen is, before anything is drawn on it. See
      // `sendViewport`.
      if (!readOnly) sendViewport();
      return;
    case "viewport":
      // The daemon echoing back what it adopted, which may be clamped from what
      // was asked for. Nothing to draw; it is here so the wire has one shape.
      return;
    case "opening":
      // Something is being fetched, so the profile is no longer empty and the
      // box may get out of the way when the picture arrives.
      nothingOpen = false;
      // The challenge's page was gone — a restart takes a profile's tabs with
      // it — so the daemon is fetching it again. Say so, rather than showing a
      // blank canvas and letting the owner wonder.
      setState(`opening ${message.site ?? "the page"}`, { kind: "connecting" });
      showBanner(null);
      break;

    case "frame":
      /**
       * The state text comes from the message, not from the decode.
       *
       * What the daemon sent is a fact about the connection; whether this
       * browser finished decoding the JPEG is a different fact, and it is the
       * one the frame-age indicator reports. Tying the header to the decode
       * also made it untestable in jsdom, which does not decode images.
       */
      staticPicture = message.static === true;
      /**
       * A frame is proof the stall is over — **including for a read-only
       * viewer**, M25.
       *
       * This was `if (!readOnly)`, so a second viewer that stalled once wore
       * "connected, but no frames" for the rest of its life: the timer raised
       * it and frames, which are the evidence against it, were the one thing
       * that could not take it down.
       *
       * I nearly shipped this as a separate clear in the frame handler and
       * break-testing showed it changed nothing, because the line below already
       * runs on every frame for a driver. The gap was never "frames do not
       * clear it" — it was "frames do not clear it *for a read-only viewer*",
       * which is a smaller and realer thing. A read-only viewer goes back to
       * saying so rather than to "driving", which it is not.
       */
      setState(
        readOnly ? "read-only" : staticPicture ? "connected, static" : "driving",
        { kind: readOnly ? "read-only" : staticPicture ? "static" : "driving" },
      );
      // Counted here, where the message has said what it is.
      frameArrived(arrivedBytes);
      drawFrame(message.data);
      return;
    case "idle":
      // Nothing open in this profile: not an error, just nowhere to look. Offer
      // somewhere to go instead of a warning about missing frames.
      setState("no page open in this profile", { kind: "idle" });
      ui.openForm.hidden = false;
      // And remember it, so the frames this very page produces do not take the
      // box away again. See `drawFrame`.
      nothingOpen = true;
      showBanner(null);
      return;
    case "no_frames":
      // The real one: the page could not even be photographed.
      setState("connected, but no frames", { kind: "stalled" });
      return;
    case "tabs":
      renderTabs(message.tabs ?? []);
      return;
    case "followed":
      // The sign-in moved to another tab and the daemon moved this view with
      // it; say so, or the picture changes for no visible reason.
      setState(`moved to ${message.site ?? "the page"}, where the sign-in stopped`, {
        kind: readOnly ? "read-only" : "driving",
      });
      return;
    case "superseded":
      // Another view of this profile opened since, and the newest one drives.
      readOnly = true;
      setState("read-only", { kind: "read-only" });
      showBanner(supersededReason(message));
      return;
    case "error":
      showBanner(message.message);
      return;
    default:
      return;
  }
}

ui.openForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const url = ui.openUrl.value.trim();
  if (!url) return;
  send({ type: "open", url });
  ui.openUrl.blur();
});

/**
 * What the picture is costing **this device**, which is the only place it can
 * be measured.
 *
 * The first working session felt slower than visiting the site directly. The daemon
 * can say how many frames it sent and how big they were; it cannot say how many
 * arrived, how fast, or what the tablet spent decoding them — and those are
 * three different answers to "laggy", only one of which is ours to fix.
 *
 * **None of this is finger-to-repaint.** Arrival-to-drawn is decode and paint
 * here. What a person feels also contains the finger reaching the daemon, the
 * page reacting, a frame being encoded, and the wire — and this measures the
 * last leg only. The daemon's sentence says so; so does this comment, because
 * the next person to read these numbers will want them to mean more than they
 * do.
 */
const SAMPLE_CAP = 300;
const STATS_EVERY_MS = 10_000;

const meter = {
  drawn: 0,
  bytes: 0,
  /** Arrival to drawn, and arrival to arrival. Bounded, newest kept. */
  draws: [],
  gaps: [],
  startedAt: 0,
  lastArrivalAt: 0,
  /** Set when a frame arrives, read when it finishes drawing. */
  arrivedAt: 0,
};

/** The size of the message being handled, for the `frame` case to claim. */
let arrivedBytes = 0;

function keep(samples, value) {
  samples.push(value);
  if (samples.length > SAMPLE_CAP) samples.shift();
}

/** A frame is on the wire. Called before anything is decoded. */
function frameArrived(bytes) {
  const now = performance.now();
  if (!meter.startedAt) meter.startedAt = now;
  if (meter.lastArrivalAt) keep(meter.gaps, now - meter.lastArrivalAt);
  meter.lastArrivalAt = now;
  meter.arrivedAt = now;
  meter.bytes += bytes;
}

/** And it is on the screen. */
function frameDrawn() {
  if (!meter.arrivedAt) return;
  keep(meter.draws, performance.now() - meter.arrivedAt);
  meter.arrivedAt = 0;
  meter.drawn += 1;
}

function median(samples) {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Report, if there is anything to report and anywhere to send it.
 *
 * Every ten seconds rather than per frame: at 22 fps a per-frame report would
 * be a second stream of its own, and the daemon keeps only the last one anyway.
 */
function reportFrameStats() {
  // Frames arrived and none were drawn is worth sending, not worth suppressing:
  // it is the wedged-decoder case, and the daemon has a sentence for it.
  if (!meter.startedAt) return;
  send({
    type: "stats",
    stats: {
      drawn: meter.drawn,
      bytes: meter.bytes,
      drawMedianMs: median(meter.draws),
      drawWorstMs: meter.draws.length ? Math.max(...meter.draws) : 0,
      gapMedianMs: median(meter.gaps),
      spanMs: performance.now() - meter.startedAt,
    },
  });
}

setInterval(reportFrameStats, STATS_EVERY_MS);

function drawFrame(base64) {
  if (!base64) return;
  /**
   * A picture arrived — but *"there is something to look at"* is not something
   * to work out from pixels, M25.
   *
   * This read `ui.openForm.hidden = true` on **every** frame, with the comment
   * "a picture arrived, so there is something to look at and the address field
   * has done its job". The daemon's idle page is a picture whose entire content
   * is *there is nothing to look at here*, and it is not still: it carries a
   * "last activity Ns ago" ticker, so it repaints about every two seconds.
   *
   * So on a woken profile the box was un-hidden when the daemon said nothing was
   * open and re-hidden a moment later by the picture that proved it, over and
   * over. That is a real defect in the reasoning and this change is the fix
   * for it.
   *
   * **It is not, however, a fix for anything the owner reported, and this
   * comment said for a day that it was.** It read: they reached for the box, it
   * vanished under their thumb, and after eight sessions they concluded typing
   * an address did nothing — *"which is what they told us"*. They did not tell
   * us that. What they said was that they were looking at a black signed-in
   * screen with nothing rendering and so could not say whether it worked; that
   * was turned into a defect report, and a night of work followed from it. The
   * owner has never typed into this box. The correction is recorded here
   * rather than quietly deleted, because the story was load-bearing: three
   * reproductions that "explained nothing" were three confirmations that the
   * feature works.
   *
   * What *was* observed, and still is: eight sessions, some 150 input events,
   * and every `live.opened` reading "showing …/ui/idle". True, and it says the
   * profile never left the idle page — not why, and not that anyone asked it
   * to.
   *
   * Two further things make the old account impossible rather than merely
   * unevidenced. No author stylesheet carried a `[hidden]` reset until
   * `30279fe`, so `ui.openForm.hidden = true` had never hidden anything on any
   * device: the box could not have vanished from under anyone. And driving this
   * form in a real browser — real click, real daemon — navigates the profile.
   *
   * The change stands on its own terms. The daemon already computes the answer
   * and already sends it: `idle` means nothing is open, and `opening` means the
   * owner asked for something. The client should not re-derive from pixels
   * an answer that arrives on the wire.
   */
  if (!nothingOpen) ui.openForm.hidden = true;
  const image = new Image();
  image.addEventListener("load", () => {
    if (ui.canvas.width !== image.width || ui.canvas.height !== image.height) {
      ui.canvas.width = image.width;
      ui.canvas.height = image.height;
    }
    context.drawImage(image, 0, 0);
    // Only a picture that actually decoded counts towards the age indicator, so
    // "last frame 18s ago" keeps meaning what it says.
    lastFrameAt = Date.now();
    // After `drawImage` rather than on decode, so the number covers what the
    // device actually did with the frame.
    frameDrawn();
  });
  image.src = `data:image/jpeg;base64,${base64}`;
}

/**
 * A tab's title and where it is, 3 October 2026: three Facebook tabs, every
 * one titled "Facebook" — a login page and the two-step page among them — and
 * the selector could not tell them apart. The host and path are what differ.
 */
function tabLabel(tab) {
  let where = "";
  try {
    const url = new URL(tab.url);
    const path = url.pathname.length > 40 ? `${url.pathname.slice(0, 39)}…` : url.pathname;
    where = url.protocol === "http:" || url.protocol === "https:" ? `${url.host}${path}` : tab.url;
  } catch {
    where = tab.url || "";
  }
  const title = (tab.title || "").trim();
  // A page with no title of its own is titled with its address by Chrome — a
  // blank tab is "about:blank" — and saying it twice read "about:blank ·
  // about:blank" and hid the name the owner knows it by.
  const titleIsTheAddress =
    title === where || title === tab.url || title === (tab.url || "").replace(/^https?:\/\//, "");
  if (title && where && !titleIsTheAddress) return `${title} · ${where}`;
  return where || title || tab.target_id;
}

function renderTabs(tabs) {
  const current = ui.tabs.value;
  ui.tabs.replaceChildren(
    ...tabs.map((tab) => {
      const option = document.createElement("option");
      option.value = tab.target_id;
      // textContent: a tab title is written by whatever page is open in it.
      option.textContent = tabLabel(tab);
      if (tab.active) option.selected = true;
      return option;
    }),
  );
  if (!tabs.some((tab) => tab.active) && current) ui.tabs.value = current;
}

ui.tabs.addEventListener("change", () => {
  // The new tab is assumed to have something in it until the daemon says
  // otherwise, which it now does on every attach. Without this, a switch from a
  // blank tab to a real one would leave `nothingOpen` true and the box up over
  // the page the owner just went to look at.
  nothingOpen = false;
  send({ type: "tab", target_id: ui.tabs.value });
});

/**
 * What to say when this view cannot drive, M25.
 *
 * "Someone else is driving" sent the owner looking for a person who did not
 * exist — it was their own page, colliding with itself. That is fixed above,
 * but the message was wrong for a second reason: the daemon cannot tell another
 * device from another tab of yours, and a sentence that picks one is guessing.
 *
 * So it says what is true — another view of this profile has it — and names
 * both places to look, which is the difference between a message somebody can
 * act on and one that starts a search for a stranger.
 */
/** Under this, two viewers are one page connecting twice rather than two people. */
const SAME_BREATH_MS = 5000;

function readOnlyReason(message) {
  const since = typeof message.driver_since === "string" ? message.driver_since : null;
  const age = since ? Date.now() - new Date(since).getTime() : null;

  /**
   * The case the owner actually met, said plainly.
   *
   * 16 September, 13:48: two viewers attached **82 milliseconds apart** and
   * this page was told *"someone else is driving"*. There was no someone else.
   * A person reading that goes looking for a stranger in their browser; a
   * person reading this sees that their page is confused, which is both true
   * and something they can act on.
   *
   * Hedged rather than asserted, because the daemon compares instants and not
   * addresses — two devices opened within five seconds would produce the same
   * reading, and "almost certainly" is the honest strength for that.
   */
  if (age !== null && age >= 0 && age < SAME_BREATH_MS) {
    return (
      "Two views of this profile opened within a moment of each other, so this one is " +
      "read-only. That is almost certainly this same page connecting twice rather than " +
      "another person. Press Reconnect."
    );
  }

  const when = since ? ` It took over at ${new Date(since).toLocaleTimeString()}.` : "";
  return (
    `Another view of this profile is driving, so this one is read-only.${when} ` +
    "It may be another tab on this device or another device of yours — close it there, or press Reconnect here."
  );
}

/**
 * This view drove until a newer one opened, 3 October 2026: the newest view of
 * a profile drives, so a screen the owner forgot about cannot hold the seat
 * against the one in their hand. Said from this screen's side, so whoever
 * comes back to it knows why it stopped answering and how to take it back.
 */
function supersededReason(message) {
  const since = typeof message.driver_since === "string" ? message.driver_since : null;
  const when = since ? ` at ${new Date(since).toLocaleTimeString()}` : "";
  return (
    `A newer view of this profile took over driving${when}, so this one is read-only now. ` +
    "Press Reconnect to drive from here again."
  );
}

/* ---------- viewport ---------- */

/** The last size reported, so an unchanged one is never reported twice. */
let lastViewport = "";

/**
 * How much screen the page gets — **one function, because two drifted**.
 *
 * I changed `sendViewport` to measure the wrapper and left `scheduleViewport`
 * measuring the canvas, so the size that was *reported* and the size that
 * decided *whether to report* came from different elements and never agreed.
 * Every resize then looked like a change, which on Android is the soft keyboard
 * re-laying-out the remote page on every focus. One fact assembled in two
 * places drifts; the test that caught it was the one asserting an unchanged
 * size reports nothing.
 */
function spaceForThePage() {
  return (ui.canvasWrap ?? ui.canvas).getBoundingClientRect();
}

/**
 * A media query, or `null` where there is no way to ask.
 *
 * `null` rather than `false`, because they are different answers: `false`
 * means this pointer is not coarse, and `null` means nobody knows — and the
 * daemon leaves Chrome's own input alone for the second. Guarded at all
 * because a throw here would take the **whole** viewport report with it, and
 * the page would silently stay laid out at 1280 with nothing saying why.
 */
function media(query) {
  try {
    return window.matchMedia ? window.matchMedia(query).matches : null;
  } catch {
    return null;
  }
}

/**
 * Tell the daemon how big this screen is, M25.
 *
 * Until this existed the mini's Chrome laid every page out at 1280 CSS pixels
 * and the tablet shrank the picture, so an article arrived too small to read
 * and scrolling did not help — the page had never been composed for the device
 * looking at it. Now the remote window is the size of the canvas showing it,
 * so the site picks its own tablet or phone layout: readable type, touch-sized
 * targets, the mobile breakpoint where the site has one.
 *
 * **The canvas, not the window.** The canvas is what the frames are drawn into
 * and what `pointerFraction` measures against, so a remote page laid out to the
 * canvas means a tap lands where it looks like it lands. Measuring the window
 * instead would put every coordinate slightly out.
 */
function sendViewport() {
  /**
   * The **space available**, not the canvas, M25.
   *
   * The canvas cannot answer this question, because its shape is a constant.
   * `<canvas id="screen" width="1280" height="800">` gives it an intrinsic
   * 1.6 ratio, and `max-width/max-height: 100%` with `width/height: auto` fits
   * *that ratio* into the wrapper — so it reports a landscape box on any device
   * of any shape. Measured in a real Chrome:
   *
   *     window 1848x1128 (tablet, landscape)  ->  canvas 1280x800
   *     window 1128x1848 (tablet, portrait)   ->  canvas 1112x695
   *     window  412x915  (phone,  portrait)   ->  canvas  396x248
   *
   * So the handoff did not fail loudly — **it asked for the status quo**. The
   * client measured a 1.6 box, requested a 1.6 viewport, the daemon composed a
   * 1.6 page, `drawFrame` set the canvas buffer from that frame, and the next
   * measurement was 1.6 again. A loop that starts in the markup and confirms
   * itself for ever, producing a landscape render letterboxed into a portrait
   * window and a page laid out for a shape no device has.
   *
   * **An earlier version of this comment said the canvas was 300x150 and that
   * the daemon refused the report.** Both were wrong: 300x150 is what a canvas
   * with *no* width/height attributes is, and this one has carried them since
   * before M25 — every size above is accepted by `readViewport`. The fix is the
   * same; the reason is not, and a wrong cause recorded confidently is worse
   * than none.
   *
   * The wrapper has the device's real shape from first layout and keeps it
   * whatever is drawn inside, so measuring it **breaks the loop** rather than
   * merely avoiding a refusal.
   */
  const rect = spaceForThePage();
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  // Before layout has settled the canvas can measure zero; the daemon would
  // refuse that anyway, and asking again on the next resize costs nothing.
  if (width < 1 || height < 1) return;
  const dpr = window.devicePixelRatio || 1;
  // Remembered **here**, not in the resize handler, so the report sent on
  // `hello` counts as one. Otherwise the first resize after connecting always
  // looks like a change — which on Android is the soft keyboard opening and
  // closing back to the same size, re-laying-out the page for nothing.
  lastViewport = `${width}x${height}@${dpr}`;
  send({
    type: "viewport",
    width,
    height,
    dpr,
    /**
     * And what is pointing at this screen, M25.
     *
     * Reported rather than configured anywhere: the mini mirrors what this
     * device actually is, so a laptop driving the live view gets no touch
     * emulation without anybody setting anything, and a tablet gets
     * `(pointer: coarse)` and `(hover: none)` because those are the true
     * statements about the pointer in use.
     *
     * `coarsePointer` is the lever rather than the count, and the difference is
     * a real device: a touch laptop driven by its trackpad has five touch
     * points and a fine pointer, and taking its hover menus away would be the
     * daemon asserting something untrue about how it is being used.
     */
    touchPoints: navigator.maxTouchPoints || 0,
    coarsePointer: media("(pointer: coarse)"),
    noHover: media("(hover: none)"),
  });
}

/**
 * Rotation, and the Android keyboard.
 *
 * A tablet turning sideways is the case this is for. The soft keyboard also
 * resizes the visual viewport on Android, which would otherwise re-lay-out the
 * remote page every time the owner typed — so the reports are debounced, and
 * a size that has not actually changed sends nothing.
 */
let viewportTimer = null;
function scheduleViewport() {
  if (viewportTimer !== null) clearTimeout(viewportTimer);
  viewportTimer = window.setTimeout(() => {
    viewportTimer = null;
    const rect = spaceForThePage();
    const key = `${Math.round(rect.width)}x${Math.round(rect.height)}@${window.devicePixelRatio || 1}`;
    if (key === lastViewport) return;
    sendViewport();
  }, 250);
}

window.addEventListener("resize", scheduleViewport);
window.addEventListener("orientationchange", scheduleViewport);

/**
 * And whenever the space itself changes, M25.
 *
 * A window `resize` is not the only way the page's area moves: the token panel
 * coming down, the hand-off hint appearing, the banner showing or hiding all
 * change how much room the canvas has without the window changing at all. A
 * viewport reported once at `hello` and never again is a viewport that is
 * wrong for most of the session.
 */
if (typeof ResizeObserver === "function" && ui.canvasWrap) {
  new ResizeObserver(() => scheduleViewport()).observe(ui.canvasWrap);
}

/* ---------- pointer ---------- */

/** Where the pointer is on the canvas, as a fraction of its size. */
function pointerFraction(event) {
  const rect = ui.canvas.getBoundingClientRect();
  return {
    x: rect.width === 0 ? 0 : (event.clientX - rect.left) / rect.width,
    y: rect.height === 0 ? 0 : (event.clientY - rect.top) / rect.height,
  };
}

function pointer(type, event) {
  const { x, y } = pointerFraction(event);
  send({ type: "mouse", event: type, x, y, button: "left", clickCount: 1 });
}

/**
 * Scrolling, M24, and on a touch screen it is the whole point.
 *
 * There was none at all: the view sent `mousePressed`, `mouseMoved` and
 * `mouseReleased` and nothing else. On a desktop that is annoying. On the
 * owner's Android tablet it is fatal — a one-finger swipe arrives as
 * `pointermove` with a button held, so the page selects text and the reader
 * never gets past the first screenful of an article.
 *
 * ## What a finger means
 *
 * A finger has to mean two different things, and the site cannot tell us which.
 * So the rule is the one Android itself uses everywhere:
 *
 *   - **one finger moving** is a scroll. That is what reading is, and it is
 *     what the gesture means in every app on the device.
 *   - **one finger held still, then moving** is a drag. Needed for sliders,
 *     for text selection, and for the sign-in forms the owner meets on a
 *     hand-off — so it cannot simply be dropped.
 *   - a **mouse** is unchanged: press, move, release, and its wheel is a wheel.
 *
 * Nothing is sent for a touch until it is one or the other, which is why the
 * press is held rather than dispatched on `pointerdown`. A tap still works: on
 * release, if the finger never travelled and never became a drag, the press and
 * release go out together at the point it was lifted.
 *
 * No momentum. The manager did not ask for it and a flick that keeps scrolling
 * after the finger has gone needs a physics model and a cancel gesture, which
 * is two features to get a page to move.
 */

/** Below this fraction of the canvas, a finger has not travelled. */
const TAP_SLOP = 0.015;
/** Hold this long without moving and the finger is a drag, not a scroll. */
const LONG_PRESS_MS = 400;

/** The live touch, when there is one. Null for a mouse or a lifted finger. */
let touch = null;

function isTouch(event) {
  return event.pointerType === "touch" || event.pointerType === "pen";
}

ui.canvas.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  ui.canvas.setPointerCapture?.(event.pointerId);

  if (!isTouch(event)) {
    pointer("mousePressed", event);
    // A mouse click on the page means the next keys are for it: see
    // `focusForTyping`. Not for a touch, which would raise a phone's
    // keyboard the owner did not ask for.
    if (!readOnly) focusForTyping();
    return;
  }

  /**
   * Held, not sent. Until the finger moves or the timer fires, nobody knows
   * whether this is a scroll, a drag or a tap — and a `mousePressed` sent now
   * is what makes a swipe select text.
   */
  const at = pointerFraction(event);
  touch = {
    id: event.pointerId,
    startedAt: at,
    last: at,
    mode: "undecided",
    moved: false,
    timer: window.setTimeout(() => {
      if (!touch || touch.mode !== "undecided") return;
      // Held still: the owner means to drag. Press where the finger is and
      // let the moves through from here.
      touch.mode = "drag";
      send({ type: "mouse", event: "mousePressed", x: touch.last.x, y: touch.last.y, button: "left", clickCount: 1 });
    }, LONG_PRESS_MS),
  };
});

ui.canvas.addEventListener("pointermove", (event) => {
  if (!isTouch(event)) {
    if (event.buttons === 0) return;
    pointer("mouseMoved", event);
    return;
  }
  if (!touch || event.pointerId !== touch.id) return;

  const at = pointerFraction(event);
  const dx = at.x - touch.last.x;
  const dy = at.y - touch.last.y;

  if (touch.mode === "undecided") {
    const travelled = Math.hypot(at.x - touch.startedAt.x, at.y - touch.startedAt.y);
    if (travelled < TAP_SLOP) return;
    // It moved before the timer: a scroll. Cancel the drag it might have been.
    window.clearTimeout(touch.timer);
    touch.mode = "scroll";
    touch.moved = true;
  }

  if (touch.mode === "scroll") {
    /**
     * Inverted, because a finger drags the *page* and a wheel moves the
     * *viewport*. Swiping up moves content up, which is scrolling down.
     */
    send({ type: "wheel", x: at.x, y: at.y, dx: -dx, dy: -dy });
  } else if (touch.mode === "drag") {
    send({ type: "mouse", event: "mouseMoved", x: at.x, y: at.y, button: "left", clickCount: 1 });
  }
  touch.last = at;
});

function endTouch(event) {
  if (!touch || event.pointerId !== touch.id) return;
  window.clearTimeout(touch.timer);
  const at = pointerFraction(event);

  if (touch.mode === "undecided") {
    // Never moved, never held long enough: a tap. Both halves go out now, at
    // the point the finger was lifted.
    send({ type: "mouse", event: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
    send({ type: "mouse", event: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
  } else if (touch.mode === "drag") {
    send({ type: "mouse", event: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
  }
  // A scroll has nothing to release: no press was ever sent.
  touch = null;
}

ui.canvas.addEventListener("pointerup", (event) => {
  event.preventDefault();
  if (!isTouch(event)) {
    pointer("mouseReleased", event);
    return;
  }
  endTouch(event);
});

/**
 * A finger the browser took away — the system back gesture, a notification
 * shade, a second finger arriving. Ends the touch the same way a lift does, so
 * a drag cannot be left with a press nobody released.
 */
ui.canvas.addEventListener("pointercancel", (event) => {
  if (!isTouch(event)) return;
  endTouch(event);
});

/** A real wheel, for whoever is at the mini's own keyboard. */
ui.canvas.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const rect = ui.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const { x, y } = pointerFraction(event);
    send({ type: "wheel", x, y, dx: event.deltaX / rect.width, dy: event.deltaY / rect.height });
  },
  { passive: false },
);

/* ---------- keyboard ---------- */

// A phone raises its soft keyboard only for a focused input, so there is one
// off-screen and the button focuses it.
//
// A computer has a keyboard already, and until 3 October 2026 it could not
// type here without pressing the button first: the owner signing in to
// Facebook at the mini clicked the page, typed, and nothing arrived. So a mouse
// click on the page focuses the same input, and a key pressed anywhere on the
// page while driving is sent and focuses it too, so the first key is not lost.
function focusForTyping() {
  ui.keyboardInput.focus({ preventScroll: true });
}

function sendKey(event) {
  send({ type: "key", event: "keyDown", key: event.key, code: event.code, keyCode: event.keyCode });
  send({ type: "key", event: "keyUp", key: event.key, code: event.code, keyCode: event.keyCode });
}

document.addEventListener("keydown", (event) => {
  if (readOnly) return;
  if (event.target === ui.keyboardInput) return; // its own handlers have it
  const target = event.target;
  // The page's own fields — the token box, the address box, the tab selector.
  if (target && (["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(target.tagName) || target.isContentEditable)) return;
  // The viewer's own shortcuts stay theirs.
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  event.preventDefault();
  focusForTyping();
  if (event.key.length === 1) send({ type: "text", text: event.key });
  else sendKey(event);
});

ui.keyboard.addEventListener("click", () => {
  focusForTyping();
  /**
   * And say the thing about hand-offs here, M25, where it is about to matter.
   *
   * It used to sit under every session. The owner reading an article on a
   * tablet found most of the screen still not the page, and two lines of
   * prose addressed to somebody signing in were part of what was taking it.
   * The advice is good and it is about typing, so it arrives when they reach
   * for the keyboard.
   */
  if (ui.hint) ui.hint.hidden = false;
});

ui.keyboardInput.addEventListener("input", () => {
  const text = ui.keyboardInput.value;
  if (!text) return;
  ui.keyboardInput.value = "";
  send({ type: "text", text });
});

ui.keyboardInput.addEventListener("keydown", (event) => {
  if (event.key.length === 1) return; // handled as inserted text
  event.preventDefault();
  sendKey(event);
});

/* ---------- how this ends ---------- */

/**
 * Both endings, said the same way, M25.
 *
 * `human` means somebody dealt with it. `abandoned` means nobody could and
 * nobody will — and the challenge closes either way, so the difference is not
 * what happens next, it is **whether the record is true**. The dashboard has
 * offered both since M21; this view offered only the first, and this view is
 * where a person is standing when they are looking at the wall.
 */
async function endChallenge(resolution, said) {
  if (!pendingChallenge) return;
  ui.done.disabled = true;
  ui.giveUp.disabled = true;
  try {
    const response = await fetch(
      `/api/challenges/${encodeURIComponent(pendingChallenge)}/resolve`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
        body: JSON.stringify({ resolution }),
      },
    );
    if (!response.ok) throw new Error(`the daemon returned ${response.status}`);
    pendingChallenge = null;
    ui.giveUp.hidden = true;
    showBanner(said);
  } catch (error) {
    ui.done.disabled = false;
    ui.giveUp.disabled = false;
    showBanner(`Could not record that: ${error.message}`);
  }
}

ui.done.addEventListener("click", () =>
  endChallenge("human", "Resolved. You can go back to the dashboard."),
);

ui.giveUp.addEventListener("click", () =>
  endChallenge(
    "abandoned",
    "Recorded as unresolvable. Nothing will keep asking you to clear it.",
  ),
);

/* ---------- keep the state honest ---------- */

/**
 * A tab that was not being shown is not a tab that stalled, M25.
 *
 * Android Chrome freezes a backgrounded tab, so an owner who switched away
 * and came back met a yellow *"connected, but no frames — last frame 30s ago"*
 * for a gap that was their own tab being asleep. **The daemon could not
 * photograph the page** and **this browser has not been listening** are
 * different facts and they were wearing one sentence, which is precisely why
 * the screenshot could not say which had happened.
 *
 * So the clock restarts when the tab comes back. It is not a fix for a stall —
 * a real one reasserts itself within ten seconds — it stops the browser's own
 * absence being reported as the daemon's failure.
 */
document.addEventListener("visibilitychange", () => {
  /**
   * Going away is the end of a reading session, so say what it cost before the
   * tab is frozen and the ten-second timer stops running.
   *
   * This is the moment the numbers are most complete and least likely to be
   * sent: a tablet put down or switched away from gets no further interval.
   */
  if (document.visibilityState === "hidden") {
    reportFrameStats();
    return;
  }
  if (document.visibilityState !== "visible") return;
  if (lastFrameAt) lastFrameAt = Date.now();
  if (ui.state.dataset.state === "stalled") {
    setState("connected", { kind: "connected" });
  }
});

setInterval(() => {
  if (socket?.readyState !== WebSocket.OPEN) return;
  send({ type: "ping" });
  // Not while this tab is hidden: a frozen tab receives nothing and that is the
  // browser's doing, not the daemon's.
  if (document.visibilityState === "hidden") return;
  if (!staticPicture && lastFrameAt && Date.now() - lastFrameAt > 10_000) {
    setState("connected, but no frames", { kind: "stalled" });
  }
}, 5000);

void connect("page load");
