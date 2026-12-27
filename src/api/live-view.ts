/**
 * The live view, plan section 11.
 *
 * This is the moment the whole design is built around: something has stopped
 * the daemon — a login, a 2FA prompt, a captcha — and the owner finishes it
 * by hand from wherever they are. So it has to work on a phone, over a tailnet,
 * on a tab the owner did not open.
 *
 * The screencast runs on its own CDP session, separate from the enforcement
 * session on the same client, so the two cannot interfere with each other.
 */
import { closedLiveWords } from "../policy/closed-here.ts";
import type { CdpClient, CdpEvent } from "../chrome/cdp-client.ts";
import { registrableOf } from "../policy/resolve.ts";
import { decideNavigation } from "../policy/enforce.ts";
import { redactUrl } from "../recipes/index.ts";
import { isIdlePageUrl } from "./idle.ts";
import type { Logger } from "../logging.ts";
import type { Registry } from "../registry/index.ts";
import { clearGoogleCookies } from "../policy/google-cookies.ts";

/**
 * The screencast's opening settings, before a client has said anything.
 *
 * `quality: 60` is measured rather than picked, M25 — and the measurement's
 * conclusion is that it is **not the lever it looks like**. On a text article
 * at 800 CSS pixels wide, one frame costs:
 *
 * ```
 *        q40     q50     q60     q75     q85
 *   1x   178 KB  199 KB  220 KB  267 KB  321 KB
 *   2x   465 KB  517 KB  570 KB  694 KB  836 KB
 * ```
 *
 * The whole quality axis spans 1.8x. Going from 1x to 2x at a *fixed* quality
 * spans 2.6x. So the setting that decides what a frame costs is the pixel
 * ratio, and that one is not ours to trim: `maxWidth` is `width x dpr`, which
 * is exactly the physical pixels of the screen being looked at. Sending fewer
 * would be sending a soft picture and calling it the device's.
 *
 * Note also that 1x flattens out — there is no quality at 1x that reaches even
 * the cheapest 2x frame. Above about 320 KB on this page, the only way left to
 * spend bytes on detail is more pixels, not a higher quality number.
 *
 * And the thing that surprised me, recorded because the next person will meet
 * it too: composing for the device made frames *bigger*, 139 KB to 220 KB at
 * the same quality. That is not a regression. A narrow column is almost
 * entirely glyphs; the old 1280-wide frame was mostly margin, and margin is
 * nearly free to encode. The same article in a 1400-wide landscape viewport
 * costs less again, for the same reason. Frame cost tracks how much text is on
 * the screen, which is to say it tracks the page being readable.
 */
export const SCREENCAST = { format: "jpeg", quality: 60, maxWidth: 1280, everyNthFrame: 1 };

/**
 * The most device pixels per CSS pixel worth asserting, M25.
 *
 * A 3x phone would otherwise ask for nine times the pixels of a 1x one for the
 * same page, over a tailnet, to reach a sharpness nobody can resolve at reading
 * distance. Two is where the returns stop being visible.
 *
 * This governs the *device metrics* — what the page is told it is being read
 * on, and what the still-page screenshot is taken at. It does not reach the
 * screencast, which emits CSS pixels whatever the ratio says; see
 * `#screencast()` for the measurement.
 */
export const MAX_PIXEL_RATIO = 2;

/**
 * The most one CDP call in the opening path may take before the viewer is told
 * something rather than left with nothing. Under the e2e's fifteen seconds on
 * purpose, so a wedge surfaces as a stated reason rather than as a test timeout.
 */
export const CDP_CALL_TIMEOUT_MS = 8_000;

/**
 * How long any one tidy-up step in `stop()` may take.
 *
 * Shorter than `CDP_CALL_TIMEOUT_MS` on purpose: by the time these run the
 * viewer has already been told and the socket is already closed, so every
 * further second is spent on a courtesy nobody is waiting for. Long enough that
 * a merely busy browser still finishes, short enough that a dead one costs six
 * seconds across all three rather than an unbounded wait.
 */
export const CLEANUP_TIMEOUT_MS = 2_000;

/**
 * **An error this file composed, and therefore safe to show a viewer.**
 *
 * `stop()`'s reason travels into the socket's close frame and into
 * `live.closed`, so it reaches the tablet and the event log. Forwarding
 * `error.message` from *any* failure on the opening path would forward text
 * whose author is sometimes Chrome — and a CDP error string is composed by
 * Chrome around whatever it was asked to do. **`#openChallengeIfMissing` sits
 * in `attach()` and navigates**, so a `Page.navigate` failure there is
 * Chrome-composed text about a URL. It cannot reach a viewer today only
 * because a `.catch(() => false)` swallows it — safe for a reason that has
 * nothing to do with the rule, which is exactly the kind of safety that stops
 * being true when somebody removes the `catch`.
 *
 * M27 spent a day keeping publisher addresses off the tablet in the payload.
 * **A failure message is the same channel wearing different clothes.**
 *
 * So: our own errors are forwarded, everything else gets a generic reason.
 * Restrictive default, the permissive side is the side we wrote, and there is
 * no list of Chrome's error strings to keep up to date.
 */
export class LiveViewError extends Error {}

/** Distinguishes "the bound fired" from an error the work itself threw. */
const TIMED_OUT = Symbol("the bound fired");

/**
 * The backstop for the whole of `start()`, for anything inside it that is not
 * individually bounded. Longer than one call, so the call-level message — which
 * names the method — is the one that reaches the owner when it can.
 */
/**
 * The attach as a whole. **Strictly looser than one call and strictly tighter
 * than `start()`**, and the layering is the point rather than tuning: bounds at
 * equal budgets race, and the general message wins by starting first. A viewer
 * told `attaching to <target>` when the truth was `no answer to
 * Page.startScreencast (target gone)` has been given the less useful of two
 * sentences by an accident of ordering. **Each layer must be looser than
 * everything it contains, or the precise diagnosis is unreachable.**
 */
export const ATTACH_TIMEOUT_MS = 10_000;

export const START_TIMEOUT_MS = 12_000;

/**
 * **Which tab a profile is showing**, by the one rule this daemon has.
 *
 * Extracted from the live view's tab choice so that the reading path shares it
 * rather than growing a second heuristic that drifts. *Two places that answer
 * the same question eventually answer it differently*, and the drift shows up
 * as a viewer and a recording disagreeing about which page the owner meant.
 *
 * `about:blank` is excluded unless it is all there is, because a blank tab is
 * not a page somebody is on — and the most recently navigated wins, because
 * creation order and last-used order disagree and it is the second that says
 * where the owner went.
 *
 * **The live view's challenge preference is deliberately not here.** A viewer
 * who came for a wall should be shown the wall; a *reading session* wants the
 * article, and recording a challenge page as though it were the piece the
 * reader asked for would be worse than recording nothing. One rule for "what is
 * this profile showing", and the live view's own reason on top of it.
 */
/** Same registrable domain and path: the rule `#showsChallenge` applies. */
export function showsPage(url: string, wanted: string): boolean {
  try {
    const here = new URL(url);
    const there = new URL(wanted);
    return (
      registrableOf(url) === registrableOf(wanted) &&
      here.pathname.replace(/\/$/, "") === there.pathname.replace(/\/$/, "")
    );
  } catch {
    return false;
  }
}

/**
 * The tab a viewer opens on: the challenge's page if a tab shows it — exactly,
 * or failing that by domain and path — and otherwise the one most recently
 * navigated.
 *
 * The second step is from 3 October 2026. A recipe that hands over points the
 * challenge at its own page, and the URL it records is redacted of tokens, so
 * the tab's address and the challenge's need not be the same string; an exact
 * match alone opened a blank login tab while the two-step page sat beside it.
 */
export function chooseTab(
  tabs: readonly TabSummary[],
  pendingUrl: string | null,
  lastNavigatedAt: (targetId: string) => number,
): TabSummary | undefined {
  if (pendingUrl) {
    const exact = tabs.find((tab) => tab.url === pendingUrl);
    if (exact) return exact;
    const near = tabs.filter((tab) => showsPage(tab.url, pendingUrl));
    if (near.length > 0) return mostRecentlyNavigated(near, lastNavigatedAt);
    /**
     * Then the same site at another path: on Instagram the challenge pointed
     * at the login page while the owner was on the code-entry page of the
     * same site, and the view opened on the daemon's idle placeholder instead.
     */
    const site = registrableOf(pendingUrl);
    const sameSite = site ? tabs.filter((tab) => registrableOf(tab.url) === site) : [];
    if (sameSite.length > 0) return mostRecentlyNavigated(sameSite, lastNavigatedAt);
  }
  return mostRecentlyNavigated(tabs, lastNavigatedAt);
}

/** The daemon's own "nothing open here" page, which a profile's Chrome may sit on. */
export function isIdlePlaceholder(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/$/, "") === "/ui/idle";
  } catch {
    return false;
  }
}

export function mostRecentlyNavigated(
  tabs: readonly TabSummary[],
  lastNavigatedAt: (targetId: string) => number,
): TabSummary | undefined {
  // Nor the daemon's own idle placeholder, while anything else is open: it
  // refreshes itself every ten seconds, so by recency it always won — over the
  // Instagram code-entry tab the owner needed, on 3 October 2026.
  const candidates = tabs.filter((tab) => tab.url !== "about:blank" && !isIdlePlaceholder(tab.url));
  const usable = candidates.length > 0 ? candidates : tabs;
  if (usable.length === 0) return undefined;

  let best = usable[usable.length - 1]!;
  let bestAt = lastNavigatedAt(best.target_id);
  for (const tab of usable) {
    const at = lastNavigatedAt(tab.target_id);
    if (at > bestAt) {
      best = tab;
      bestAt = at;
    }
  }
  return best;
}

export interface TabSummary {
  target_id: string;
  title: string;
  url: string;
  active: boolean;
}

export interface FrameMetadata {
  offsetTop: number;
  pageScaleFactor: number;
  deviceWidth: number;
  deviceHeight: number;
  scrollOffsetX: number;
  scrollOffsetY: number;
  timestamp?: number;
}

/**
 * The smallest and largest viewport the daemon will adopt, M25.
 *
 * A phone in portrait is about 360 CSS pixels wide and a desktop window can be
 * 3840; below and above those, the number is a mistake or a client being
 * inventive rather than a device.
 */
export const VIEWPORT_BOUNDS = { min: 240, max: 4096 } as const;

/**
 * A viewer's claimed metrics, or null if they are not a device's.
 *
 * These go straight into a CDP call on the owner's own browser, so they are
 * checked rather than trusted: a zero collapses the layout, a NaN is passed
 * through as `null` by JSON and would override with nothing, and a six-figure
 * width asks Chrome to compose and JPEG-encode a wall of pixels on every
 * repaint. Nothing here is hostile-input paranoia — the socket is behind a
 * ticket — it is that a rotating tablet sends this often and one bad frame of
 * numbers should cost nothing.
 */
export function readViewport(input: {
  width?: unknown;
  height?: unknown;
  dpr?: unknown;
}): { width: number; height: number; dpr: number } | null {
  const size = (value: unknown): number | null => {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    const rounded = Math.round(value);
    return rounded >= VIEWPORT_BOUNDS.min && rounded <= VIEWPORT_BOUNDS.max ? rounded : null;
  };
  const width = size(input.width);
  const height = size(input.height);
  if (width === null || height === null) return null;
  // A missing ratio is 1, which is a real answer: plenty of screens are 1x.
  const dpr =
    typeof input.dpr === "number" && Number.isFinite(input.dpr) && input.dpr > 0
      ? Math.min(Math.max(input.dpr, 1), MAX_PIXEL_RATIO)
      : 1;
  return { width, height, dpr };
}

/**
 * The most touch points worth mirroring, M25. Ten fingers is the answer to
 * "how many can a person put on the glass", and a client claiming more is
 * claiming something about a device rather than reporting one.
 */
export const MAX_TOUCH_POINTS = 10;

/**
 * What is pointing at the viewer's screen, or null if it did not say.
 *
 * **Mirrored, never configured.** The daemon asserts an input device only
 * because a client told it one, and it asserts exactly what it was told.
 *
 * The lever is `(pointer: coarse)` rather than the touch-point count, and the
 * difference is a real device: a touch laptop being driven by its trackpad
 * reports five touch points and `pointer: fine`. Emulating touch for it would
 * turn on `(hover: none)` and take away the hover menus it can perfectly well
 * use — asserting something about the pointer in use that is not true. Coarse
 * is the statement about **which pointer is actually driving**, which is the
 * one worth relaying.
 */
/**
 * What a viewer reports about the picture it is actually getting.
 *
 * **Measured on the device, because loopback is not the question.** The daemon
 * knows how many frames it sent and how big they were; what it cannot see is
 * how many arrived, how fast, and what the tablet spent decoding them. "It feels slower" is three different numbers until somebody separates them.
 */
export interface FrameStats {
  /** Frames the viewer actually drew, over `spanMs`. */
  drawn: number;
  /** Base64 bytes received for those frames — not wire bytes; the socket may deflate. */
  bytes: number;
  /** Arrival to drawn, on the viewer's own CPU. Decode and paint, nothing else. */
  drawMedianMs: number;
  drawWorstMs: number;
  /** Between consecutive frames arriving, which is where a slow link shows. */
  gapMedianMs: number;
  spanMs: number;
}

/** A number a client sent, or null — finite, non-negative, and not absurd. */
function reading(value: unknown, most: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > most) return null;
  return value;
}

/**
 * Read a viewer's frame statistics, or null if they are not a device's.
 *
 * Same discipline as `readViewport`: every field checked, nothing echoed. A
 * client saying its median draw took a year does not get that written into the
 * event store.
 */
export function readFrameStats(input: unknown): FrameStats | null {
  if (typeof input !== "object" || input === null) return null;
  const row = input as Record<string, unknown>;
  const drawn = reading(row["drawn"], 10_000_000);
  const bytes = reading(row["bytes"], 1e12);
  const drawMedianMs = reading(row["drawMedianMs"], 600_000);
  const drawWorstMs = reading(row["drawWorstMs"], 600_000);
  const gapMedianMs = reading(row["gapMedianMs"], 600_000);
  const spanMs = reading(row["spanMs"], 86_400_000);
  if (
    drawn === null || bytes === null || drawMedianMs === null ||
    drawWorstMs === null || gapMedianMs === null || spanMs === null
  ) {
    return null;
  }
  /**
   * No time at all is not a reading. **No frames over real time is**, and an
   * early version of this refused both together.
   *
   * A viewer that received frames and drew none of them is the most alarming
   * thing this message can carry — a wedged decoder, a tab the browser froze —
   * and refusing it as "empty" would have made the worst case indistinguishable
   * from a viewer that never reported at all. Which is this project's recurring
   * failure wearing a validator: the absence of a status in the shape of one.
   */
  if (spanMs === 0) return null;
  return { drawn, bytes, drawMedianMs, drawWorstMs, gapMedianMs, spanMs };
}

/**
 * The sentence those numbers become, **including what they are not**.
 *
 * The caveat is in the line rather than in a comment on purpose. Three numbers
 * printed beside the word "laggy" will be read as explaining it, and they do
 * not: arrival-to-drawn is decode and paint on the tablet, and the thing a
 * person feels is finger → daemon → the page reacting → a new frame encoded →
 * the wire → this. Only the last leg is here. A reading that omits the rest
 * silently is a confident partial answer, which is the shape this project keeps
 * meeting.
 */
export function describeFrameStats(stats: FrameStats): string {
  const seconds = (stats.spanMs / 1000).toFixed(1);
  // Frames arrived and none reached the screen. Said plainly, and without
  // dividing bytes by zero on the way.
  if (stats.drawn === 0) {
    return (
      `the viewer drew none of them in ${seconds}s — ${Math.round(stats.bytes / 1024)} KB arrived ` +
      `and nothing reached the screen`
    );
  }
  const fps = (stats.drawn / (stats.spanMs / 1000)).toFixed(1);
  const perFrame = Math.round(stats.bytes / stats.drawn / 1024);
  // `average`, not `median`: this is total bytes over frames, and calling a mean
  // a median is exactly the kind of small confident wrongness that ends up
  // quoted back as a measurement.
  return (
    `the viewer drew ${stats.drawn} at ${fps} fps, ${perFrame} KB average frame, ` +
    `${Math.round(stats.drawMedianMs)}ms to decode and paint ` +
    `(worst ${Math.round(stats.drawWorstMs)}ms), ${Math.round(stats.gapMedianMs)}ms between frames ` +
    `— decode and paint only, not finger-to-repaint`
  );
}

/** Every message type this daemon knows how to read from a viewer. */
export const CLIENT_MESSAGE_TYPES = [
  "ping", "viewport", "trace", "stats", "open", "mouse", "wheel", "key", "text", "tab",
] as const;

/**
 * Is this a message the daemon **cannot read**, as opposed to one whose values
 * it refuses? Returns the sentence to record, or null if all is well.
 *
 * The distinction is the whole point and it is narrow on purpose:
 *
 * - *Cannot read* means the client and the server disagree about the **format**.
 *   A page reporting into a void after a refactor is the interface boundary
 *   failing, and it fails silently — the measurement comes back empty weeks
 *   later and gets explained away. That is worth one line.
 * - *Refuses a value* is the daemon working. A viewport of zero width from a
 *   tab the browser has frozen, a statistic out of range — those are bounds
 *   doing their job, they happen in normal use, and logging them would turn a
 *   routine clamp into an alarm and the alarm into noise.
 *
 * Said **once per connection**, the same shape as one `auth.identity` per
 * device per daemon: enough to find out, never enough to bury anything.
 */
export function unreadableReason(message: unknown): string | null {
  if (typeof message !== "object" || message === null) return "a message that was not an object";
  const type = (message as { type?: unknown }).type;
  if (typeof type !== "string") return "a message with no type on it";
  if (!(CLIENT_MESSAGE_TYPES as readonly string[]).includes(type)) {
    // The type came from the client, so it is described rather than echoed.
    const safe = /^[a-z_]{1,24}$/.test(type) ? `"${type}"` : "an unprintable name";
    return `a message of type ${safe}, which this daemon has no reader for`;
  }
  if (type === "trace" && !Array.isArray((message as { entries?: unknown }).entries)) {
    return 'a "trace" whose entries were not a list';
  }
  if (type === "stats") {
    const stats = (message as { stats?: unknown }).stats;
    if (typeof stats !== "object" || stats === null) return 'a "stats" with no readings in it';
  }
  return null;
}

/** The reasons a page may give for connecting. Anything else is not repeated. */
export const CONNECT_REASONS = ["page load", "token form", "reconnect button"] as const;

/** The most connect entries worth printing; a page in a loop is a loop after ten. */
export const MAX_CONNECT_ENTRIES = 10;

/**
 * Say how a page arrived, from what it reported — or null if it reported
 * nothing usable.
 *
 * Built from typed fields and a fixed vocabulary of reasons, so the sentence in
 * the event store is this function's and not a client's. An unrecognised reason
 * is printed as `unknown` rather than dropped: a page giving a reason nobody
 * has heard of is itself the interesting case, and silently discarding it would
 * make a new caller look like no caller.
 */
export function describeConnects(entries: unknown): string | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const said: string[] = [];
  for (const entry of entries.slice(0, MAX_CONNECT_ENTRIES)) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as { why?: unknown; at?: unknown; joined?: unknown };
    const why = (CONNECT_REASONS as readonly string[]).includes(String(row.why))
      ? String(row.why)
      : "unknown";
    const at =
      typeof row.at === "number" && Number.isFinite(row.at) && row.at >= 0
        ? `${Math.round(row.at)}ms`
        : "an unknown time";
    said.push(`${why} at ${at}${row.joined === true ? " (joined the one in flight)" : ""}`);
  }
  if (said.length === 0) return null;
  const more = entries.length > MAX_CONNECT_ENTRIES ? `, and ${entries.length - MAX_CONNECT_ENTRIES} more` : "";
  return `this page called connect() ${entries.length} time(s): ${said.join(", ")}${more}`;
}

export function readPointer(input: {
  touchPoints?: unknown;
  coarsePointer?: unknown;
}): { touchPoints: number; coarse: boolean } | null {
  if (typeof input.coarsePointer !== "boolean") return null;
  const claimed =
    typeof input.touchPoints === "number" && Number.isFinite(input.touchPoints)
      ? Math.round(input.touchPoints)
      : 0;
  const touchPoints = Math.min(Math.max(claimed, 0), MAX_TOUCH_POINTS);
  // A coarse pointer with no touch points is a client that half-answered; one
  // finger is the least it can be and still be coarse.
  return { coarse: input.coarsePointer, touchPoints: input.coarsePointer ? Math.max(touchPoints, 1) : touchPoints };
}

/** What the page sends up. Coordinates are fractions of the canvas, 0 to 1. */
export type ClientMessage =
  | { type: "mouse"; event: string; x: number; y: number; button?: string; clickCount?: number }
  /**
   * A scroll, M24.
   *
   * Its own message rather than a `mouse` with two extra fields, because CDP
   * treats it as its own thing — `mouseWheel` needs `deltaX`/`deltaY` and
   * ignores `clickCount` — and because the client decides what a scroll *is*
   * on a touch screen, which is a different decision from where a click went.
   *
   * Deltas are in **CSS pixels of the remote page**, not of the viewer's
   * canvas. The client sends the swipe distance as a fraction of the canvas and
   * the server multiplies by the remote viewport, the same way coordinates
   * already work: a tablet and a phone showing the same page at different sizes
   * must scroll the page by the same amount for the same gesture.
   */
  | { type: "wheel"; x: number; y: number; dx: number; dy: number }
  /**
   * What the device looking at this is actually shaped like, M25.
   *
   * Until this existed the mini's Chrome laid every page out at 1280 CSS
   * pixels and the tablet shrank the picture, so the text arrived too small to
   * read and no amount of scrolling helped — the page had never been composed
   * for the device looking at it.
   *
   * **This is size, not disguise.** A window has a size and sites respond to
   * it legitimately; nothing here touches the user agent, and that line is
   * permanent. `mobile` and touch emulation are deliberately not set: both
   * change what a site *detects* rather than how it lays out, which is a
   * different question and the manager's to decide.
   */
  /**
   * Diagnostic only: how this page came to be connecting at all.
   *
   * Loosely typed on purpose — `describeConnects` validates every field and
   * builds the sentence itself, so a page sending nonsense produces a null and
   * not a log line. See its comment for why this exists.
   */
  | { type: "trace"; entries: unknown }
  /** What the picture is costing on the device looking at it. See `readFrameStats`. */
  | { type: "stats"; stats: unknown }
  | {
      type: "viewport";
      width: number;
      height: number;
      dpr?: number;
      /**
       * What is actually pointing at this screen, M25.
       *
       * Reported rather than configured, for the same reason the size is: the
       * daemon should never assert an input device it was not told about. A
       * laptop driving the live view says `fine` and gets no touch emulation
       * without anybody setting anything.
       */
      touchPoints?: number;
      coarsePointer?: boolean;
      noHover?: boolean;
    }
  | { type: "key"; event: string; key?: string; code?: string; text?: string; keyCode?: number }
  | { type: "text"; text: string }
  | { type: "tab"; target_id: string }
  /** From the live view's address field, when the profile has nothing open. */
  | { type: "open"; url: string }
  | { type: "ping" };

export interface LiveSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: never[]) => void): unknown;
  readyState: number;
}

const OPEN = 1;

/** Long enough for a navigation to commit before the tab list is read. */
const NAVIGATE_SETTLE_MS = 1_200;

/** How often a screenshot stands in while the screencast has nothing to say. */
export const STATIC_FRAME_MS = 3_000;

/** How long the screencast gets before a screenshot fills the gap. */
const FIRST_FRAME_MS = 1000;

export interface LiveViewOptions {
  registry: Registry;
  logger: Logger;
  client: CdpClient;
  socket: LiveSocket;
  profile: string;
  /** A second viewer watches; only the first may drive. */
  readOnly: boolean;
  /**
   * The challenge this viewer came **for**, if it came for one, M25.
   *
   * The reopen used to fire on every attach, for any viewer, whatever brought
   * them: `#openChallengeIfMissing` read `pendingChallenge(profile)` and acted
   * on it, and nothing asked why this viewer was here. So opening a socket to
   * check a viewport navigated `anon` into a Condé Nast wall, and on a profile
   * with an open challenge **every** connection yanked the owner to a page
   * they had not asked for.
   *
   * The comment defending the reopen is right about its case and was wrong
   * about its scope. An owner who tapped the attention row should not find
   * an empty browser — and that reasoning covers somebody who came *from the
   * row*. It never covered anyone else.
   *
   * So the row's link carries the id and a plain attach does not. Absent means
   * attach to what is there and leave the profile alone.
   */
  forChallenge?: string | null;
  /** When the current driver took it; only sent to a read-only viewer. */
  driverSince?: string | null;
}

export class LiveView {
  #registry: Registry;
  #logger: Logger;
  #client: CdpClient;
  #socket: LiveSocket;
  #profile: string;
  #readOnly: boolean;

  /** The challenge this viewer came for, or null. See `LiveViewOptions`. */
  #forChallenge: string | null;

  /** When the view that *is* driving took it, for a read-only viewer's message. */
  #driverSince: string | null;

  /**
   * Where the reopened tab was before the daemon sent it to the wall, M25.
   *
   * The reopen is an **override of the profile's state** and it was the only
   * one without a clear. The viewport had one and touch emulation had one; this
   * changed which page a profile sits on and left it there for ever.
   *
   * Found by the manager failing to reproduce my own verification. I ran "came
   * for the wall", which reopened `id.condenast.com`, and `anon` was still
   * sitting on it ninety minutes later — so their reading of "no challenge id"
   * answered `["hello","frame"]` where mine had answered `["idle","hello",…]`,
   * correctly, because the profile genuinely was no longer idle. **The test
   * that proves the daemon puts a page back is also the test that leaves it
   * there**, and a verification that changes the thing it verifies cannot be
   * repeated by anybody, which is the actual standard.
   */
  #reopenedFrom: string | null = null;

  /** And where it was sent, so "untouched" is a comparison rather than a guess. */
  #reopenedTo: string | null = null;

  /** The viewer's own metrics, once it has said. Null means "leave Chrome alone". */
  #viewport: { width: number; height: number; dpr: number } | null = null;

  /**
   * The viewer's own pointer, once it has said. Null means "leave Chrome alone".
   *
   * Separate from the viewport, and deliberately: they are two overrides with
   * two clears, and folding them together is how the second clear gets
   * forgotten. `(hover: none)` can change what a site renders at all rather
   * than merely how wide it is, so a stale one has a longer reach than a stale
   * width.
   */
  #pointer: { touchPoints: number; coarse: boolean } | null = null;

  /** Set by `demote`: the overrides were cleared then and belong to the new driver now. */
  #overridesHandedOver = false;

  #sessionId: string | null = null;
  #targetId: string | null = null;
  /** Unsubscribes from challenge re-points; set while the view is open. */
  #unfollow: (() => void) | null = null;

  /**
   * Move to the tab a re-pointed challenge now names, and say so, 3 October
   * 2026. Twice that night the view was open on the login tab when the recipe
   * handed over in another, and the owner was left looking at the wrong
   * page. Driving and read-only alike: both are looking at the wrong tab.
   */
  async #follow(url: string): Promise<void> {
    if (this.#closed) return;
    const tabs = await this.#bounded("Target.getTargets", this.tabs()).catch(() => [] as TabSummary[]);
    const watch = this.#registry.watcher(this.#profile);
    const chosen = chooseTab(tabs, url, (id) => watch?.lastNavigatedAt(id) ?? 0);
    if (!chosen || chosen.target_id === this.#targetId || this.#closed) return;
    await this.#bounded(`attaching to ${chosen.target_id}`, this.attach(chosen.target_id), ATTACH_TIMEOUT_MS).catch(
      () => {},
    );
    this.#send({ type: "tabs", tabs: await this.tabs().catch(() => tabs) });
    this.#send({ type: "followed", url: chosen.url, site: registrableOf(chosen.url) ?? chosen.url });
    this.#registry.record({
      level: "info",
      profile: this.#profile,
      type: "live.followed",
      msg: `the view moved to ${chosen.url}, where the sign-in handed over`,
    });
  }
  #metadata: FrameMetadata | null = null;
  /** Said once, if ever: this page sent something this daemon could not read. */
  #saidUnreadable = false;
  /** The viewer's last report about what the picture cost it, if it sent one. */
  #stats: FrameStats | null = null;
  /** So the one-second fallback knows whether the screencast beat it. */
  #framesSent = 0;
  /** When the picture last changed, screencast frame or screenshot alike. */
  #lastFrameAt = 0;
  #paintTimer: NodeJS.Timeout | null = null;
  /**
   * What the session actually did, for the record. live.opened used to say a
   * viewer attached and nothing else, so when the owner was shown a blank
   * canvas on 6 September 2026 their screenshot was the only evidence of it —
   * the daemon could say the session existed and not what it showed.
   */
  #inputEvents = 0;
  #reopened = false;
  #showing = "";
  #openedAt = Date.now();
  #closed = false;
  #onEvent: ((event: CdpEvent) => void) | null = null;

  constructor(options: LiveViewOptions) {
    this.#registry = options.registry;
    this.#logger = options.logger.child({ profile: options.profile });
    this.#client = options.client;
    this.#socket = options.socket;
    this.#profile = options.profile;
    this.#readOnly = options.readOnly;
    this.#forChallenge = options.forChallenge ?? null;
    this.#driverSince = options.driverSince ?? null;
  }

  get targetId(): string | null {
    return this.#targetId;
  }

  get readOnly(): boolean {
    return this.#readOnly;
  }

  /** Has this view let go? A closed view is not driving anything. */
  get closed(): boolean {
    return this.#closed || this.#socket.readyState > 1;
  }

  /**
   * A newer view took the driver's seat; keep watching, stop driving.
   *
   * 3 October 2026: a phone tab the owner had forgotten held the seat for
   * twenty minutes, so the tablet they were actually holding was told somebody
   * else was driving, and the same tab then held `app.close`. Section 11's
   * "two people cannot drive" is about two people. One person with two screens
   * means the screen they picked up last, so the newest claim drives and the
   * one it replaced is told why it went read-only.
   *
   * What this view had set on the profile goes with the seat. Its viewport and
   * pointer are cleared now, before the new driver sets its own, and not again
   * at its close, when they would be the new driver's. A tab it reopened is
   * left where it is, because the new driver may be working in it.
   */
  async demote(driverSince: string): Promise<void> {
    if (this.closed || this.#readOnly) return;
    this.#readOnly = true;
    this.#driverSince = driverSince;
    this.#reopenedFrom = null;
    this.#reopenedTo = null;
    this.#send({ type: "superseded", read_only: true, driver_since: driverSince });
    this.#registry.record({
      level: "info",
      profile: this.#profile,
      type: "live.superseded",
      msg: `a newer view took over driving; this one is read-only after ${this.#inputEvents} input event(s)`,
    });
    const hadOverrides = this.#viewport !== null || this.#pointer !== null;
    this.#viewport = null;
    this.#pointer = null;
    this.#overridesHandedOver = true;
    const sessionId = this.#sessionId;
    if (!hadOverrides || !sessionId) return;
    await this.#tidily("handing the viewport over", this.#clearOverrides(sessionId));
  }

  /**
   * Bound one CDP call, and **say which one and for how long.**
   *
   * `CdpClient.send` parks its promise in `#pending` and settles it only when
   * Chrome answers; `#pending` is drained on socket close and nowhere else. **An
   * unanswered id on an open socket therefore waits for ever** — and `start()`
   * is a chain of them, so a viewer could connect, take the driver claim,
   * receive nothing, and hold it indefinitely with no error anywhere. On a
   * tablet that is a page that says connecting and never moves, and a second
   * attempt told somebody else is driving.
   *
   * **The rule was already written in this repository twice** —
   * `reading/fetch.ts:103` and the e2e's own guard — *a wait that cannot fail
   * is a hang*. Both bound their own loop. Both run on a client that bounds
   * nothing.
   *
   * **The message names the method and the elapsed time on purpose.** A bounded
   * wait that fails anonymously replaces one silence with a quieter one: we
   * still could not tell a wedged reply from a slow one, which is precisely the
   * distinction this evening could not make. Named, the next occurrence
   * discriminates by itself.
   *
   * **What this does not do is cancel the call.** The underlying promise stays
   * pending for ever, because that is the defect and it lives in
   * `CdpClient.send`, which has 45 call sites in 8 files and is owed its own
   * change. This stops the *viewer* waiting on it, which is the part the
   * owner can feel.
   */
  async #bounded<T>(
    what: string,
    work: Promise<T>,
    withinMs = CDP_CALL_TIMEOUT_MS,
    /**
     * Asked **only when the bound fires**, to say something the elapsed time
     * cannot: whether a reply is late or will never come at all.
     */
    diagnose?: () => Promise<string>,
  ): Promise<T> {
    const began = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(TIMED_OUT), withinMs);
        }),
      ]);
    } catch (error) {
      if (error !== TIMED_OUT) throw error;
      const elapsed = Date.now() - began;
      throw new LiveViewError(`no answer to ${what} in ${elapsed}ms${diagnose ? await this.#briefly(diagnose) : ""}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Run a diagnostic that **must not be able to hang**, because it runs at the
   * exact moment something already has.
   *
   * A diagnostic on the wedged client is itself a call on the wedged client. If
   * the whole connection is stuck, asking it a question waits for ever and the
   * failure that was about to be reported never is — *the instrument inheriting
   * the defect it was built to describe.* Two seconds, then it gives up and
   * says it gave up, which is still more than silence.
   */
  async #briefly(diagnose: () => Promise<string>): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        diagnose(),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve(" (target unchecked)"), 2_000);
        }),
      ]);
    } catch {
      return " (target unchecked)";
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * **Is the tab we were talking to still in the browser?**
   *
   * This separates the two explanations a timeout cannot: Chrome being busy,
   * and **a reply that will never exist.** `CdpClient.#pending` is keyed by
   * message id with no record of which session a call belongs to, and nothing
   * handles `Target.detachedFromTarget` — so when a target is destroyed with a
   * call to its session in flight, Chrome never sends that id a response and
   * nothing can match the detach to the outstanding call. It waits for ever on
   * a browser socket that stays open.
   *
   * A navigation is exactly where Chrome may swap processes and replace a
   * target, which is why the test this fires on is the one that navigates —
   * and why `'Page.startScreencast' wasn't found` shows up in the same suite:
   * the same race, caught a moment earlier, when the session was gone but
   * Chrome still got an error out.
   */
  async #targetStillThere(targetId: string): Promise<string> {
    const result = (await this.#client.send("Target.getTargets")) as {
      targetInfos?: Array<{ targetId: string }>;
    };
    const present = (result.targetInfos ?? []).some((info) => info.targetId === targetId);
    /**
     * **Says only what it checked.** "(target still present)" was the first
     * wording and it is true and misleading: it reads as *the session is
     * alive*, and this call cannot know that. With `flatten: true` a
     * cross-process navigation can replace the renderer behind a live
     * `sessionId` while the `targetId` stays exactly where it was — so a
     * present target is consistent with a session that is gone, and a reader
     * who takes the cheerful reading rules out the very mechanism it cannot
     * rule out.
     *
     * **Short enough to survive the close frame**, which `stop()` slices at 100
     * characters. The honest long form — *"target id still exists; session
     * unverified"* — was measured against the longest call name and **ran to
     * 118, truncating mid-clause on the half that carries the meaning.** The
     * failed-diagnosis wording was worse: *"(could not ask whether the target
     * is still"* is cut exactly where a reader completes it as *still there*,
     * so **a diagnosis that could not be taken would have read as a positive
     * one.** Three tokens instead, each intact at any length.
     *
     * The open question this leaves, for a probe rather than a guess: **did
     * `Target.detachedFromTarget` arrive for that session during the window?**
     * `navigation-watch.ts` handles that event; `CdpClient` does not. If it
     * arrived, the target lives and the session died, and rejecting a detached
     * session's pending calls is the repair. If it did not, the call went to a
     * live session that did not answer, and a bound is the only thing that
     * helps.
     */
    return present ? " (target id alive)" : " (target id gone)";
  }

  /**
   * Bounded as a whole, not only call by call.
   *
   * The per-call bounds below name the method, which is the useful message. This
   * outer one is the guarantee: whatever anybody adds to the opening path later,
   * **`start()` cannot wait for ever**, and it fails through the same `catch` in
   * `server.ts` that releases the claim and calls `stop()` — so the claim, the
   * counter and the activity line leave together rather than one of them being
   * left behind by a new exit.
   */
  async start(): Promise<void> {
    await this.#bounded("opening the live view", this.#openView(), START_TIMEOUT_MS);
  }

  async #openView(): Promise<void> {
    this.#onEvent = (event) => this.#handleCdpEvent(event);
    this.#client.on("event", this.#onEvent);
    this.#socket.on("message", ((data: unknown) => {
      void this.handleClientMessage(String(data)).catch((error: unknown) => this.#logger.warn({ err: error }, "a live view message could not be handled"));
    }) as never);
    this.#socket.on("close", (() => void this.stop("viewer disconnected")) as never);

    /**
     * **Counted here, paired with the close handler above, and not after the
     * awaits below.**
     *
     * It used to sit at the end of `start()`, past `await this.tabs()` and
     * `await this.attach(...)`. A socket closing inside that window runs
     * `stop()` — which detaches and latches `#closed` — and then `start()`
     * resumes and attaches again, with `stop()` now idempotent and nobody left
     * to call it. **A permanent +1, and not only a counter:**
     * `liveViewAttached` also begins an activity line, `busyForSleep` refuses
     * any profile with a line running, so the leak means **a profile that can
     * never be slept again** — on the machine whose whole memory strategy is
     * sleeping profiles.
     *
     * Measured, not reasoned: tracing the counter through this file's e2e run
     * printed `DETACH -> 0` *before any attach*, which is the same race in the
     * harmless direction — a `stop()` for a view that never counted. That one
     * is absorbed by a `?? 1` clamp. **Nothing absorbs the other direction**,
     * which is why the clamp reads as robustness and is really a silencer.
     *
     * So the increment is tied to the socket rather than to `start()`
     * succeeding: incremented where the close handler is registered, decremented
     * in `stop()`, and every path out of `start()` — including the throw that
     * `void view.start().catch(...)` handles — goes through `stop()`. A
     * guarantee about the structure rather than a rule about ordering.
     *
     * It also reads better: a socket that is open and still choosing a tab **is**
     * somebody looking at this profile, and suspending the parker while they
     * connect is what we would want anyway.
     */
    this.#registry.liveViewAttached(this.#profile);
    this.#unfollow = this.#registry.onChallengeRepointed((profile, url) => {
      if (profile === this.#profile) void this.#follow(url);
    });

    const tabs = await this.#bounded("Target.getTargets", this.tabs());
    const chosen = this.#chooseTab(tabs);

    /**
     * A profile with nothing open is idle, not broken.
     *
     * The owner opened the live view on pgcmls with no challenge pending;
     * after several restarts its only tab was about:blank, so the canvas was
     * white and the header said "connected, but no frames". Every word of that
     * was true and none of it was useful. There is nothing wrong here — there
     * is simply nothing open — and the useful thing to offer is a way to open
     * something.
     */
    if (chosen) {
      await this.#bounded(
        `attaching to ${chosen.target_id}`,
        this.attach(chosen.target_id),
        ATTACH_TIMEOUT_MS,
        () => this.#targetStillThere(chosen.target_id),
      );
    }
    if (this.#isIdle(chosen)) {
      this.#send({
        type: "idle",
        reason: chosen ? "blank" : "no_tabs",
        message: "no page open in this profile",
      });
    }

    const who = this.#readOnly ? "read-only viewer" : "owner";
    this.#registry.record({
      level: "info",
      profile: this.#profile,
      type: "live.opened",
      msg:
        `${who} attached, showing ${this.#showing || "an unknown page"}` +
        (this.#reopened ? " (reopened for the challenge)" : ""),
    });

    this.#send({
      type: "hello",
      profile: this.#profile,
      read_only: this.#readOnly,
      tabs: await this.tabs(),
      pending_challenge: this.#registry.store.pendingChallenge(this.#profile)?.id ?? null,
      screencast: SCREENCAST,
      // Only meaningful to a read-only viewer, and it is what lets the page say
      // something better than "someone else is driving" — see `readOnlyReason`.
      ...(this.#readOnly && this.#driverSince ? { driver_since: this.#driverSince } : {}),
    });
  }

  /**
   * Nothing to look at: no tab at all, or one sitting on about:blank, and no
   * challenge that would explain why the owner is here.
   *
   * With a challenge open the answer is different and already handled —
   * #openChallengeIfMissing puts the page back rather than offering an address
   * field, because the owner came to answer something specific.
   */
  #isIdle(chosen: { url: string } | null | undefined): boolean {
    /**
     * Somebody who came for a wall is not told "nothing is open here" while
     * they are looking at it — and that is a statement about **that viewer**,
     * not about the profile.
     *
     * It used to read `if (pendingChallenge(profile)) return false`, which is
     * the same stale assumption the reopen had one method above: a fact about
     * the profile deciding something about a viewer. On `anon` — the
     * general-purpose profile, with a wall open until noon — it meant the
     * daemon never said `idle` to anyone.
     *
     * This read "the open-a-page box never appeared, so the owner could look
     * at the idle page and had no way to leave it". **Both halves of that are
     * wrong and neither was checked.** No stylesheet carried a `[hidden]` reset
     * until `30279fe`, so the box was on screen the whole time whatever the
     * daemon said; and nobody was stranded, because the owner has never
     * typed an address into it. What is true is the narrow thing: the daemon
     * was withholding a fact about the tab on the strength of a fact about the
     * profile.
     */
    if (this.#cameForTheOpenChallenge()) return false;
    if (!chosen) return true;
    if (!chosen.url || chosen.url === "about:blank" || chosen.url === "chrome://newtab/") return true;
    /**
     * And the daemon's own idle page, which is the daemon **saying** nothing is
     * open, M25.
     *
     * Reading that statement as content means: wake a sleeping profile from the
     * live view, land on `/ui/idle?profile=wired`, and be told a status card is
     * a page worth looking at. Nine of eleven profiles sit on that page, so it
     * is the first thing that happens on almost every live view — wrong since
     * profiles began sleeping at boot, and unseen because until then nobody had
     * reason to open a live view on a sleeping profile.
     *
     * This said "is what stranded the owner … no open-a-page box and no way
     * to reach wired.com". It did not strand anyone: `hidden` did nothing until
     * `30279fe`, so the box was on screen regardless, and the owner has
     * never typed into it. The defect is real; the consequence was invented to
     * explain a report that was never made.
     */
    return isIdlePageUrl(chosen.url, this.#registry.port);
  }

  /** Page targets belonging to this profile's browser. */
  async tabs(): Promise<TabSummary[]> {
    const result = (await this.#client.send("Target.getTargets")) as {
      targetInfos?: Array<{ targetId: string; type: string; title: string; url: string; attached?: boolean }>;
    };
    return (result.targetInfos ?? [])
      .filter((info) => info.type === "page")
      .map((info) => ({
        target_id: info.targetId,
        title: info.title,
        url: info.url,
        active: info.targetId === this.#targetId,
      }));
  }

  /**
   * Section 11: the tab showing the pending challenge if there is one, else the
   * one the navigation watch saw a top-level navigation on most recently.
   * Chrome's own target list is in creation order, which is not the same thing
   * as the tab the owner was last using.
   */
  #chooseTab(tabs: TabSummary[]): TabSummary | undefined {
    const watch = this.#registry.watcher(this.#profile);
    const pending = this.#registry.store.pendingChallenge(this.#profile);
    return chooseTab(tabs, pending?.url ?? null, (targetId) => watch?.lastNavigatedAt(targetId) ?? 0);
  }

  /** Attach to a tab and start its screencast, detaching from any previous one. */
  /**
   * Is this tab showing the page the challenge is about?
   *
   * By registrable domain and path rather than exact string, because a site
   * adds query parameters and a redirect changes the host: nytimes.com/account
   * and www.nytimes.com/account?foo=1 are the same page for this purpose.
   */
  #showsChallenge(url: string, challengeUrl: string): boolean {
    try {
      const here = new URL(url);
      const wanted = new URL(challengeUrl);
      return (
        registrableOf(url) === registrableOf(challengeUrl) &&
        here.pathname.replace(/\/$/, "") === wanted.pathname.replace(/\/$/, "")
      );
    } catch {
      return false;
    }
  }

  /**
   * Put the challenge's page back if it has gone.
   *
   * A restart takes a profile's tabs with it, and a challenge can outlive
   * several. On 6 September 2026 the owner reached the live view for a
   * rehearsal raised three restarts earlier and was shown about:blank: the
   * daemon had nothing else left to show them. The same thing would happen to a
   * real sign-in at three in the morning if the daemon had restarted in
   * between, which is exactly when nobody is in a position to work it out.
   */
  /**
   * Did this viewer come for the wall that is actually open, M25?
   *
   * The one question behind every fix in this area. The daemon used to ask
   * *"does this profile have a challenge"* and act on the answer — which is a
   * fact about the profile being used to decide something about a **viewer**.
   * Two rules turned on it and both were wrong for the same reason: the reopen
   * navigated anybody who attached, and `#isIdle` refused to say "nothing is
   * open" to anybody at all while a wall stood, so the owner could not
   * navigate `anon` for as long as one was open.
   *
   * The wire carries the answer now: the attention row's link and the
   * notification's both name the challenge, and nothing else does. One
   * predicate so the two rules cannot drift apart again.
   */
  #cameForTheOpenChallenge(): boolean {
    const pending = this.#registry.store.pendingChallenge(this.#profile);
    return pending !== undefined && pending !== null && this.#forChallenge === pending.id;
  }

  async #openChallengeIfMissing(targetId: string): Promise<boolean> {
    const pending = this.#registry.store.pendingChallenge(this.#profile);
    if (!pending?.url) return false;

    /**
     * Only for a viewer who came for **this** challenge, M25.
     *
     * Navigating somebody's browser somewhere they did not ask to go is an
     * action, and an attach is not a request for it. The id comes from the
     * attention row's own link; a plain connection carries none and gets the
     * page that is already there.
     *
     * Compared against the pending challenge rather than trusted: the id only
     * selects *whether* to reopen, and the URL always comes from the store, so
     * a client naming an id cannot send the profile anywhere of its choosing.
     */
    if (!this.#cameForTheOpenChallenge()) return false;

    const tabs = await this.tabs();
    if (tabs.some((tab) => this.#showsChallenge(tab.url, pending.url))) return false;

    const site = registrableOf(pending.url) ?? "the site";
    this.#send({ type: "opening", url: pending.url, site });
    this.#registry.record({
      level: "info",
      profile: this.#profile,
      type: "live.reopened_challenge",
      msg: `the challenge's page was gone; opening ${site} again`,
    });

    /**
     * Announced before it happens, so the breaker does not read this as the
     * daemon walking into a wall, M22.
     *
     * This navigation is the opposite of walking into one: it is showing a
     * person the wall they opened this view to clear. Without it, three trips
     * through here in half an hour reset the profile and rest it for three
     * hours — which happened to `anon` on 16 September, taking googlong down
     * with it, because somebody looked.
     */
    this.#registry.noteProbeNavigation(this.#profile, pending.url);

    // Remembered before it changes, so it can be put back. `about:blank` and
    // the idle page are both worth restoring: they are what "nothing open"
    // looks like, and leaving the wall there is what stops the next viewer
    // being offered the open-a-page box.
    this.#reopenedFrom = tabs.find((tab) => tab.target_id === targetId)?.url ?? null;
    // And where it is being sent, so the restore can tell "untouched" from
    // "the owner went somewhere".
    this.#reopenedTo = pending.url;

    const session = (await this.#client.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    })) as { sessionId?: string };
    if (!session.sessionId) return false;
    try {
      await this.#client.send("Page.enable", {}, session.sessionId);
      await this.#client.send("Page.navigate", { url: pending.url }, session.sessionId);
      // Give it a moment to commit, so the screencast has something to encode.
      await new Promise((resolve) => setTimeout(resolve, 1200));
    } finally {
      await this.#client
        .send("Target.detachFromTarget", { sessionId: session.sessionId })
        .catch(() => undefined);
    }
    return true;
  }

  async attach(targetId: string): Promise<void> {
    await this.#bounded("detaching the previous tab", this.#detach());
    this.#framesSent = 0;
    this.#lastFrameAt = 0;
    /**
     * **Best-effort, and bounded on a shorter budget than the attach it sits
     * inside.**
     *
     * The reopen has always been allowed to fail — it is a convenience for
     * somebody who came for a challenge, not a precondition for showing them a
     * screen — so its bound must not kill the view either. But putting the
     * existing `.catch` around a *bounded* call would swallow the timeout as
     * well, and at the same budget as the outer bound it would race it: the
     * viewer would be told `attaching to <target>` when the truth was `the
     * challenge page did not reopen`.
     *
     * Half the budget, so it loses the race on purpose, and the swallow leaves
     * a trace instead of being silent. **A best-effort call that fails
     * invisibly is how a thing stops working without anybody noticing** — the
     * same shape as `#send` dropping a message into a socket that is not open.
     */
    this.#reopened =
      (await this.#bounded(
        "reopening the challenge page",
        this.#openChallengeIfMissing(targetId),
        CDP_CALL_TIMEOUT_MS / 2,
      ).catch((error: unknown) => {
        this.#logger.debug({ err: error }, "could not reopen the challenge page");
        return false;
      })) || this.#reopened;

    /**
     * Nothing is restored and nothing is activated. The window is parked at a
     * fixed place on the owner's second display and stays there, and
     * `Target.activateTarget` is exactly the call M13 forbids: measured on
     * 7 September 2026 it made Chrome the frontmost application in 21 of 21
     * samples, as did `Page.bringToFront`. There is no form of either that
     * only switches the tab.
     *
     * It is not needed either. The claim it rested on — that Chrome throttles
     * the screencast on a background tab — was measured on a background tab in
     * a parked window and did not hold: frames arrived without the tab ever
     * being activated. The window being parked rather than minimized is what
     * that turned on, which is the trade M13 makes anyway.
     */
    const attached = (await this.#bounded(
      "Target.attachToTarget",
      this.#client.send("Target.attachToTarget", { targetId, flatten: true }),
      CDP_CALL_TIMEOUT_MS,
      () => this.#targetStillThere(targetId),
    )) as { sessionId?: string };
    if (!attached.sessionId) throw new LiveViewError(`could not attach to tab ${targetId}`);

    this.#sessionId = attached.sessionId;
    this.#targetId = targetId;
    // Redacted: a page a challenge is about can carry a redemption code.
    this.#showing =
      redactUrl(
        (await this.#bounded("Target.getTargets (naming the tab)", this.tabs())).find(
          (tab) => tab.target_id === targetId,
        )?.url ?? "",
      ) ??
      "an unnamed page";
    await this.#bounded(
      `Page.enable on session ${this.#sessionId}`,
      this.#client.send("Page.enable", {}, this.#sessionId),
      CDP_CALL_TIMEOUT_MS,
      () => this.#targetStillThere(targetId),
    );
    // Before the screencast, so the first frame is already of the right layout
    // rather than of a 1280 page that reflows a moment later.
    await this.#bounded("Emulation.setDeviceMetricsOverride", this.#applyViewport());
    await this.#bounded("Emulation.setTouchEmulationEnabled", this.#applyPointer());
    await this.#bounded(
      "Page.startScreencast",
      this.#client.send("Page.startScreencast", this.#screencast(), this.#sessionId),
      CDP_CALL_TIMEOUT_MS,
      () => this.#targetStillThere(targetId),
    );
    this.#startPainting(this.#sessionId);
  }

  /**
   * Keep showing the owner something, even on a page that never repaints.
   *
   * `Page.startScreencast` emits a frame when the page paints and not
   * otherwise, so a static page — or a blank one — leaves the viewer looking at
   * nothing while the daemon reports itself connected. That produced
   * "connected, but no frames, last frame 18s ago", which is accurate and
   * useless: nothing is wrong, the page is simply still.
   *
   * So a screenshot fills the first gap, and then keeps filling it every three
   * seconds for as long as the screencast stays quiet. A still page now looks
   * like a still page. "No frames" is kept for the case it was meant for — the
   * screenshot call itself failing, which does mean something is wrong.
   */
  #startPainting(sessionId: string): void {
    const paint = async (): Promise<void> => {
      if (this.#closed || this.#sessionId !== sessionId) return;

      // The screencast is doing its job; leave it alone.
      if (Date.now() - this.#lastFrameAt < STATIC_FRAME_MS) return;

      try {
        const shot = (await this.#client.send(
          "Page.captureScreenshot",
          { format: "jpeg", quality: SCREENCAST.quality },
          sessionId,
        )) as { data?: string };
        if (this.#closed || this.#sessionId !== sessionId || !shot.data) return;
        this.#framesSent += 1;
        this.#lastFrameAt = Date.now();
        // `static` tells the page this is a screenshot standing in for a
        // screencast that has nothing to say, not a live repaint.
        this.#send({ type: "frame", data: shot.data, metadata: this.#metadata ?? {}, static: true });
      } catch (error) {
        // This is the real "no frames": the page cannot even be photographed.
        this.#logger.debug({ err: error }, "could not paint a static frame");
        this.#send({ type: "no_frames" });
      }
    };

    // The first one early, because a blank canvas on connect is the worst
    // moment for it; then at the slower cadence.
    setTimeout(() => {
      void paint();
      this.#paintTimer = setInterval(() => void paint(), STATIC_FRAME_MS);
      this.#paintTimer.unref?.();
    }, FIRST_FRAME_MS).unref?.();
  }

  #handleCdpEvent(event: CdpEvent): void {
    if (this.#closed || !this.#sessionId || event.sessionId !== this.#sessionId) return;

    if (event.method === "Page.screencastFrame") {
      this.#lastFrameAt = Date.now();
      const metadata = event.params["metadata"] as FrameMetadata | undefined;
      if (metadata) this.#metadata = metadata;
      this.#framesSent += 1;
      this.#send({ type: "frame", data: event.params["data"], metadata });
      // Chrome stops sending until each frame is acknowledged.
      void this.#client
        .send("Page.screencastFrameAck", { sessionId: event.params["sessionId"] }, this.#sessionId)
        .catch(() => undefined);
      return;
    }

    if (event.method === "Page.frameNavigated") {
      // A navigation is the page's doing, and the Chrome asked for its tabs may be on its way out.
      void this.tabs()
        .then((tabs) => this.#send({ type: "tabs", tabs }))
        .catch((error: unknown) => this.#logger.debug({ err: error }, "the tab list could not be read"));
    }
  }

  /**
   * Say once that this page and this daemon disagree about the wire.
   *
   * Once per connection, never again — a page in a loop would otherwise write
   * a line per frame and bury the one that matters. The pair assertion the
   * deployment boundary taught us, made at runtime: each side can be correct
   * about its own half while the two no longer meet.
   */
  #cannotRead(what: string): void {
    if (this.#saidUnreadable) return;
    this.#saidUnreadable = true;
    this.#registry.record({
      level: "warn",
      profile: this.#profile,
      type: "live.unreadable",
      msg: `the page sent ${what}; this daemon and that page disagree about the wire`,
    });
  }

  async handleClientMessage(raw: string): Promise<void> {
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      this.#cannotRead("a frame that was not JSON");
      return;
    }

    const unreadable = unreadableReason(message);
    if (unreadable) {
      this.#cannotRead(unreadable);
      // `null` and a number have no `type` to look at.
      if (typeof message !== "object" || message === null) return;
    }

    if (message.type === "ping") return;

    if (this.#readOnly) {
      this.#send({ type: "error", message: "this view is read-only: a newer view of this profile is driving" });
      return;
    }
    /**
     * The viewer's metrics, M25, and it works with no tab attached.
     *
     * It arrives before the first attach on a reconnect and again on every
     * rotation, so it is stored either way and applied to whatever session
     * exists. A tab switch re-applies it from `attach`.
     *
     * **Bounded, because a client can send anything.** These numbers go
     * straight into a CDP call on the owner's own browser: a zero would
     * collapse the layout, and a six-figure width would ask Chrome to compose
     * and JPEG-encode a wall of pixels on every repaint. The bounds are
     * generous enough for any real device and finite, which is the whole
     * requirement.
     */
    if (message.type === "viewport") {
      const viewport = readViewport(message);
      if (!viewport) return;
      this.#viewport = viewport;
      // Reported together and applied separately; a client that says nothing
      // about its pointer leaves Chrome's alone rather than being assumed.
      this.#pointer = readPointer(message) ?? this.#pointer;
      this.#registry.noteLiveView(this.#profile);
      await this.#applyViewport();
      await this.#applyPointer();
      // The frame size follows the layout, so the screencast is restarted at
      // the new width rather than left encoding the old one.
      if (this.#sessionId) {
        await this.#client.send("Page.stopScreencast", {}, this.#sessionId).catch(() => undefined);
        await this.#client
          .send("Page.startScreencast", this.#screencast(), this.#sessionId)
          .catch(() => undefined);
      }
      this.#send({ type: "viewport", ...viewport });
      return;
    }

    // Opening a page is the one thing that works with no tab attached — it is
    // what the owner does when there is nothing to attach to.
    /**
     * How the page got here, M25 — diagnostic, and accepted from a read-only
     * viewer because a read-only viewer is the case being diagnosed.
     *
     * On 16 September one page load produced two `live.opened` lines 82ms
     * apart; the second was refused as a stranger, the owner had an address
     * typed in the box, and both sockets closed with `0 input event(s)`. The
     * race is fixed in the client, but *what called `connect()` twice* is still
     * unknown, and three call sites all deny it. So the page names its callers
     * and the daemon writes them down, rather than anyone reasoning from source
     * to a cause again.
     *
     * Rebuilt from typed fields rather than printed as sent. The page is the
     * owner's own and this is not hostile-input paranoia — it is that a
     * string from a client, written verbatim into the event store the dashboard
     * renders, is a shape worth never establishing.
     */
    if (message.type === "trace") {
      const said = describeConnects(message.entries);
      if (said) {
        this.#registry.record({
          level: "info",
          profile: this.#profile,
          type: "live.trace",
          msg: said,
        });
      }
      return;
    }

    /**
     * Kept rather than logged on arrival. A viewer reports every few seconds
     * and only the last one is worth a line — at the close, beside the frames
     * the daemon counted, where the two can be compared.
     */
    if (message.type === "stats") {
      const stats = readFrameStats(message.stats);
      if (stats) this.#stats = stats;
      return;
    }

    if (message.type === "open") {
      this.#registry.noteLiveView(this.#profile);
      this.#registry.noteLiveInput(this.#profile);
      this.#inputEvents += 1;
      await this.#open(message.url).catch((error: unknown) => {
        this.#logger.debug({ err: error }, "live view open failed");
      });
      return;
    }

    if (!this.#sessionId) return;
    this.#registry.noteLiveView(this.#profile);
    this.#registry.noteLiveInput(this.#profile);
    // Counted before it is dispatched: what the owner asked for is the
    // interesting number, whether or not the page did anything with it.
    this.#inputEvents += 1;

    try {
      switch (message.type) {
        case "mouse":
          await this.#client.send(
            "Input.dispatchMouseEvent",
            {
              type: message.event,
              ...this.toDeviceCoordinates(message.x, message.y),
              button: message.button ?? "left",
              clickCount: message.clickCount ?? 1,
            },
            this.#sessionId,
          );
          return;
        case "wheel": {
          const at = this.toDeviceCoordinates(message.x, message.y);
          // The same two numbers `toDeviceCoordinates` uses, and from the same
          // place: the screencast metadata when there is any, the fall-back
          // otherwise. A scroll and a click have to agree about how big the
          // remote page is, or a swipe lands somewhere a tap would not.
          const width = this.#metadata?.deviceWidth ?? SCREENCAST.maxWidth;
          const height = this.#metadata?.deviceHeight ?? 720;
          await this.#client.send(
            "Input.dispatchMouseEvent",
            {
              type: "mouseWheel",
              ...at,
              button: "none",
              // Fractions of the viewport, turned into the page's own pixels.
              // A swipe of a third of the screen scrolls a third of a screen,
              // whichever device is holding it.
              deltaX: Math.round(message.dx * width),
              deltaY: Math.round(message.dy * height),
            },
            this.#sessionId,
          );
          return;
        }
        case "key":
          await this.#client.send(
            "Input.dispatchKeyEvent",
            {
              type: message.event,
              key: message.key,
              code: message.code,
              text: message.text,
              windowsVirtualKeyCode: message.keyCode,
              nativeVirtualKeyCode: message.keyCode,
            },
            this.#sessionId,
          );
          return;
        case "text":
          await this.#client.send("Input.insertText", { text: message.text }, this.#sessionId);
          return;
        case "tab": {
          await this.attach(message.target_id);
          const tabs = await this.tabs();
          this.#send({ type: "tabs", tabs });
          /**
           * And say again whether there is anything to look at.
           *
           * This was decided once, in `start()`, and never revisited — so
           * switching to a blank tab left the viewer on a white canvas with no
           * open-a-page box and no way off it. It went unseen because until the
           * `[hidden]` reset landed, `ui.openForm.hidden = true` had never
           * hidden anything: the box was on screen whatever anyone said about
           * it. Making `hidden` work would have turned a cosmetic untruth into
           * a dead end, which is the whole reason that reset was audited before
           * it was written.
           *
           * Idle is a fact about the **attached tab**, exactly as `#isIdle`
           * says, so it belongs on every attach rather than once per
           * connection.
           */
          const now = tabs.find((tab) => tab.target_id === message.target_id);
          if (this.#isIdle(now)) {
            this.#send({
              type: "idle",
              reason: now ? "blank" : "no_tabs",
              message: "no page open in this profile",
            });
          }
          return;
        }

      }
    } catch (error) {
      // The type alone: a key or text message holds what was typed.
      this.#logger.debug({ err: error, type: message.type }, "live view input failed");
    }
  }

  /**
   * Open a URL in this profile, from the live view's address field.
   *
   * The same section 7 rule every other navigation goes through, asked here so
   * a refusal is a sentence in the header rather than a page that silently
   * does not load. This is the owner driving their own browser, so it is
   * allowed to be ordinary — but a person having asked has never been a reason
   * to let a subs profile touch Google, and it is not one now.
   */
  async #open(rawUrl: string): Promise<void> {
    const url = String(rawUrl ?? "").trim();
    if (!url) return;
    const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;

    const profile = this.#registry.profile(this.#profile);
    if (!profile) return;

    /**
     * The daemon origin is passed, so an address the owner types is refused
     * **with a reason** rather than allowed here and blocked a moment later by
     * the watch — a page that silently does not load, which is the thing this
     * check exists to avoid.
     *
     * **Deliberately without a `targetId`**, even though this view has one.
     * That field makes `decideNavigation` permit the daemon's origin *in the
     * one tab the daemon is loading its own idle page into* — and this view is
     * very often attached to exactly that tab, since the idle page is what a
     * quiet profile shows. Passing it would mean **typing the daemon's own
     * address is refused from one tab and allowed from another**, which is a
     * rule nobody could hold in their head and not the rule this one is.
     */
    const decision = decideNavigation(
      target,
      profile,
      this.#registry.allProfiles(),
      this.#registry.daemonOriginFor(this.#profile),
    );
    if (!decision.allowed) {
      // Card CS1: the way out is named, so that the owner can still try the site himself one day.
      if (decision.reason === "closed_here") {
        this.#registry.noteClosed(this.#profile, decision.domain ?? decision.host, "live");
        this.#send({ type: "error", message: closedLiveWords(this.#registry.config.node, decision.domain ?? decision.host) });
        return;
      }
      this.#send({ type: "error", message: decision.detail });
      return;
    }

    this.#send({ type: "opening", url: target, site: registrableOf(target) ?? target });

    // With no tab there is nothing to navigate, so make one. This is the only
    // place the live view creates a target, and it is the owner asking.
    let targetId = this.#targetId;
    if (!targetId) {
      const created = (await this.#client.send("Target.createTarget", {
        url: "about:blank",
        // In the background even though the owner asked for it: creating a
        // foreground tab activates the application, and the owner asked to
        // *watch* a page, not to have their keyboard moved to the mini.
        background: true,
      })) as { targetId?: string };
      if (!created.targetId) {
        this.#send({ type: "error", message: "could not open a tab in this profile" });
        return;
      }
      await this.attach(created.targetId);
      targetId = created.targetId;
    }

    if (!this.#sessionId) return;
    await this.#client.send("Page.navigate", { url: target }, this.#sessionId);
    // Let it commit before listing tabs, or the dropdown shows the page the
    // owner just navigated away from.
    await new Promise((resolve) => setTimeout(resolve, NAVIGATE_SETTLE_MS));
    this.#send({ type: "tabs", tabs: await this.tabs() });
  }

  /**
   * The canvas is whatever size the phone gave it, so the page sends fractions
   * and the device metrics from the most recent frame turn them back into the
   * page's own coordinates.
   */
  toDeviceCoordinates(x: number, y: number): { x: number; y: number } {
    const width = this.#metadata?.deviceWidth ?? SCREENCAST.maxWidth;
    const height = this.#metadata?.deviceHeight ?? 720;
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return { x: Math.round(clamp(x) * width), y: Math.round(clamp(y) * height) };
  }

  async stop(reason: string): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    // Nobody is looking any more, so a wall that keeps reloading can be parked
    // again. See src/policy/park.ts.
    this.#registry.liveViewDetached(this.#profile);
    this.#unfollow?.();
    this.#unfollow = null;
    if (this.#onEvent) this.#client.off("event", this.#onEvent);
    this.#onEvent = null;
    /**
     * **Stop painting here, not in `#detach` three steps later.**
     *
     * `#detach` clears this too and still does, but it now runs after two other
     * bounded steps — so on a browser that is merely slow the daemon would keep
     * screenshotting for another four seconds on behalf of a viewer who has
     * already been told the view is over. Nothing would reach them: `#send`
     * drops into a socket that is not OPEN. It would simply be work done for
     * nobody, which is the kind of thing an inverted order leaves behind if
     * nobody looks for it.
     */
    if (this.#paintTimer) {
      clearInterval(this.#paintTimer);
      this.#paintTimer = null;
    }

    /**
     * **Tell first, then tidy up — and the order is the whole repair.**
     *
     * These two statements used to come *after* three awaited CDP calls, on a
     * client whose not answering is very often the reason `stop()` was called
     * at all. Measured on 16 September: `#openView` wedged on `Page.enable` for
     * its full 8s bound, `start()` rejected, the route's catch called `stop()`
     * — and `stop()` then wedged in the same client, so `live.closed` was never
     * written and the socket was **never closed**. The viewer sat open and
     * silent for ever; on the tablet that is a live view that dies with a
     * spinner and no word, and in the log it is a view that never ended.
     *
     * A close frame and an event row cost nothing and need no browser. They go
     * out while we still know the reason.
     */
    const seconds = Math.round((Date.now() - this.#openedAt) / 1000);
    // What the daemon sent, and then — if the viewer said — what actually
    // arrived. The two differing is itself the reading: frames sent but never
    // drawn are the link, not the tablet.
    const sent = `${this.#framesSent} frame(s), ${this.#inputEvents} input event(s)`;
    const did = this.#stats ? `${sent}; ${describeFrameStats(this.#stats)}` : sent;
    this.#registry.noteLiveView(this.#profile);
    this.#registry.record({
      level: "info",
      profile: this.#profile,
      type: "live.closed",
      msg: `${reason} after ${seconds}s: ${did}`,
    });

    try {
      if (this.#socket.readyState === OPEN) this.#socket.close(1000, reason.slice(0, 100));
    } catch {
      /* already gone */
    }

    /**
     * Now the browser work, each bounded, none able to hold this open.
     *
     * **A client that has just proved it does not answer must not be able to
     * hold `stop()` open**, and none of these three is worth a hang: the Google
     * session and the restored tab are courtesies, and a detach the browser
     * never acknowledges is a session that is going away with the profile
     * anyway. A bound that fires is logged and stepped over.
     *
     * Still awaited, and still in this order: `#putTheTabBack` needs a session,
     * `#detach` takes it away.
     */
    await this.#tidily("clearing the Google session", this.#clearGoogleSessionIfAsked());
    await this.#tidily("putting the tab back", this.#putTheTabBack());
    await this.#tidily("detaching from the tab", this.#detach());
    // The window stays parked where it always is. There is nothing to put back:
    // it was never moved for the viewer's benefit in the first place.
  }

  /**
   * Cleanup that cannot fail the close it belongs to.
   *
   * Separate from `#bounded` because the two want opposite things from a
   * timeout: opening a view must *fail* when a call does not answer, since
   * there is nothing to show; closing one must *continue*, since the viewer has
   * already been told and the only thing left to lose is the rest of the tidy-up.
   */
  async #tidily(what: string, work: Promise<void>): Promise<void> {
    try {
      await this.#bounded(what, work, CLEANUP_TIMEOUT_MS);
    } catch (error) {
      this.#logger.warn({ err: error, profile: this.#profile }, `${what} did not finish`);
    }
  }

  /**
   * Section 7: if the profile asks for it, the Google session goes when the
   * owner does, so nothing standing is left behind in a subs profile.
   */
  async #clearGoogleSessionIfAsked(): Promise<void> {
    const profile = this.#registry.profile(this.#profile);
    if (!profile?.google_sso.clear_session_after_takeover) return;
    // The driver's to do when it lets go. A read-only view closing, or one a
    // newer view took over from, would sign the driver out mid-takeover.
    if (this.#readOnly) return;
    if (!this.#sessionId) return;

    try {
      const deleted = await clearGoogleCookies(this.#client, this.#sessionId);
      this.#registry.record({
        level: "info",
        profile: this.#profile,
        type: "policy.google_session_cleared",
        msg: `${deleted} Google cookie(s) deleted after the live view closed`,
      });
    } catch (error) {
      this.#registry.record({
        level: "warn",
        profile: this.#profile,
        type: "policy.google_session_clear_failed",
        msg: (error as Error).message,
      });
    }
  }

  /**
   * Put the reopened tab back where it was, M25 — the reopen's missing clear.
   *
   * Only when nothing else happened to it. If the owner signed in, the tab
   * has moved on to wherever that took them, and dragging it back to the wall
   * they just cleared would be the reopen's own defect in reverse: the daemon
   * navigating somebody's browser somewhere they did not ask to go. So the
   * restore fires only while the tab is still showing the page the daemon put
   * there, which means nothing happened and there is nothing to lose.
   *
   * Announced as a probe for the same reason the reopen is: it is the daemon
   * going somewhere deliberately, not walking into a wall.
   */
  async #putTheTabBack(): Promise<void> {
    const from = this.#reopenedFrom;
    this.#reopenedFrom = null;
    if (!from || !this.#sessionId || !this.#targetId) return;
    try {
      const showing = (await this.tabs()).find((tab) => tab.target_id === this.#targetId);
      /**
       * Still on **the page** the daemon opened, not merely on the same site.
       *
       * `sameSite` was the first version and it is too loose by exactly the
       * margin that matters: a wall and the page the owner went to next are
       * usually on one site — that is what signing in looks like — so a
       * same-site test says "nobody moved it" when somebody just did. The
       * question is whether this tab is showing the thing the daemon put there,
       * and only the URL answers that.
       *
       * A challenge page that rewrites its own URL therefore does not match and
       * is not restored, which is the right way round: a page that is rewriting
       * itself is one somebody is working through.
       */
      if (!showing || !this.#reopenedTo || showing.url !== this.#reopenedTo) return;
      this.#registry.noteProbeNavigation(this.#profile, from);
      await this.#client.send("Page.navigate", { url: from }, this.#sessionId);
      /**
       * **Its own type, because it is its own event.**
       *
       * It used to be typed `live.closed`, which was survivable only while it
       * ran *before* the real close row — a reader saw the explanation and then
       * the close. `stop()` now tells the viewer first, so this lands after,
       * and two `live.closed` rows for one view read as a view that closed
       * twice. Folding it into the real row is not available: that row is
       * written before the tab is put back, which is the whole point of the
       * reordering.
       *
       * `live.reopened_challenge` is the act this undoes, so the pair now reads
       * as a pair. It also removes a trap for anyone matching on the type:
       * `events.find(e => e.type === "live.closed")` takes the first row, and
       * with two of them that was whichever the ordering happened to put first.
       */
      this.#registry.record({
        level: "info",
        profile: this.#profile,
        type: "live.tab_restored",
        msg: `put the tab back where it was; the wall was opened for this viewer and nobody moved it`,
      });
    } catch (error) {
      // A tab that will not be navigated is not a reason to fail a close.
      this.#logger.debug({ err: error }, "could not put the tab back");
    }
  }

  async #detach(): Promise<void> {
    // Stop painting before the session goes: a screenshot against a detached
    // session throws, and that throw would report "no frames" at the one moment
    // it means nothing.
    if (this.#paintTimer) {
      clearInterval(this.#paintTimer);
      this.#paintTimer = null;
    }
    if (!this.#sessionId) return;
    const sessionId = this.#sessionId;
    this.#sessionId = null;
    await this.#client.send("Page.stopScreencast", {}, sessionId).catch(() => undefined);
    /**
     * Give the profile its own shape back, M25, and this is not tidiness.
     *
     * The override outlives the view: a keep-alive running afterwards would
     * visit the site at the tablet's width, get the mobile layout, and look for
     * a marker that is behind a hamburger menu there. `theverge`'s marker is
     * `a[href="/account/profile"]:visible` — plainly visible on a 1280 layout
     * and quite possibly not visible at 800. That fails as `unknown`, then as a
     * retired verification, then as a profile that will not sleep.
     *
     * Before the detach, because a cleared override needs a session to clear it
     * on.
     */
    if (!this.#overridesHandedOver) await this.#clearOverrides(sessionId);
    await this.#client.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
  }

  async #clearOverrides(sessionId: string): Promise<void> {
    await this.#client
      .send("Emulation.clearDeviceMetricsOverride", {}, sessionId)
      .catch(() => undefined);
    /**
     * And the pointer, separately, M25.
     *
     * **Two overrides, two clears.** Not folded into the call above, because
     * folding them is how the second one gets forgotten — and this one has the
     * longer reach: a stale width makes a keep-alive read a narrow page, and a
     * stale `(hover: none)` can change what the site renders at all. A marker
     * that lives in a hover menu would simply not be there.
     */
    await this.#client
      .send("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId)
      .catch(() => undefined);
  }

  /**
   * The largest frame worth sending, M25.
   *
   * `maxWidth` was a constant 1280 because the layout was a constant 1280. Once
   * the page is composed for the viewer's own width, a frame wider than the
   * viewer's own screen is pixels nobody can see — and a frame narrower than it
   * is a blurry one, because the canvas upscales.
   *
   * The device pixel ratio is capped at 2. A 3x phone would otherwise ask for
   * nine times the pixels of a 1x one for the same page, over a tailnet, to
   * reach a sharpness nobody can resolve at reading distance.
   */
  /**
   * The screencast settings for the viewport in hand — the cap raised off 1280
   * so a wide tablet is not downscaled on its way out.
   *
   * **The pixel ratio is deliberately not in here, and that took measuring.**
   * `Page.startScreencast` emits frames in CSS pixels: on the owner's own
   * Chrome, an 800-wide viewport at `deviceScaleFactor: 2` produces 800-wide
   * frames, while `Page.captureScreenshot` of the very same page produces 1600.
   * `maxWidth` is only ever a ceiling, so multiplying it by the ratio — as this
   * did until the measurement — raised a cap that was never reached and changed
   * nothing at all. The honest cap is the CSS width, which is the most Chrome
   * will hand over.
   *
   * So the ratio reaches the picture by the other path: it is in the device
   * metrics, which is what the one-second still-page screenshot is taken at.
   * The visible consequence is worth knowing before somebody calls it a bug —
   * on a 2x screen the page is soft while it moves and sharpens a second after
   * it stops. That is a good trade for reading and a bad surprise to meet
   * without this note.
   */
  #screencast(): typeof SCREENCAST {
    if (!this.#viewport) return SCREENCAST;
    return { ...SCREENCAST, maxWidth: this.#viewport.width };
  }

  /**
   * Tell Chrome how big the window is, M25.
   *
   * `mobile: false` **on purpose.** `mobile: true` turns on viewport-meta
   * handling and text autosizing and sets the bit `navigator.userAgentData`
   * reports — which is a claim about what kind of device this is rather than a
   * statement about how big the window is, and the line between those is the
   * one that is not being crossed. Responsive layout does not need it: a site's
   * breakpoints are media queries on width, and a narrow window triggers them
   * whatever the page is told about itself.
   *
   * Touch emulation is off for the same reason and is the manager's to decide.
   */
  async #applyViewport(): Promise<void> {
    if (!this.#sessionId || !this.#viewport) return;
    await this.#client
      .send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: this.#viewport.width,
          height: this.#viewport.height,
          deviceScaleFactor: Math.min(this.#viewport.dpr, MAX_PIXEL_RATIO),
          mobile: false,
        },
        this.#sessionId,
      )
      .catch((error: unknown) => {
        // Said, not swallowed. A view that silently keeps rendering at 1280 is
        // the confident empty answer in a new costume.
        this.#logger.warn({ err: error, profile: this.#profile }, "could not set the viewport");
      });
  }

  /**
   * Tell Chrome what is pointing at it, M25.
   *
   * Its own method, its own clear, its own assertion — see `#pointer`. Touch
   * emulation changes four things and **all four are facts about the input
   * device**: five touch points, `ontouchstart`, `(pointer: coarse)`,
   * `(hover: none)`. Measured against a real Chrome on 16 September; the user
   * agent and `navigator.userAgentData.mobile` are untouched by it, which is
   * what keeps this on the right side of the line. The browser really is being
   * driven by a finger on glass, and saying so is the most accurate statement
   * available about the pointer in use.
   */
  async #applyPointer(): Promise<void> {
    if (!this.#sessionId || !this.#pointer) return;
    await this.#client
      .send(
        "Emulation.setTouchEmulationEnabled",
        this.#pointer.coarse
          ? { enabled: true, maxTouchPoints: Math.max(this.#pointer.touchPoints, 1) }
          : { enabled: false },
        this.#sessionId,
      )
      .catch((error: unknown) => {
        this.#logger.warn({ err: error, profile: this.#profile }, "could not set touch emulation");
      });
  }

  #send(payload: Record<string, unknown>): void {
    if (this.#closed && payload["type"] !== "error") return;
    try {
      if (this.#socket.readyState === OPEN) this.#socket.send(JSON.stringify(payload));
    } catch (error) {
      this.#logger.debug({ err: error }, "could not send to the live view");
    }
  }
}

/**
 * One driver per profile. Section 11: two people cannot drive at once.
 *
 * Which one drives is the newest claim, 3 October 2026. The first claim used to
 * keep the seat, and the views claiming are all the owner's own (every one
 * is signed in with their token), so in practice the seat went to whichever
 * screen they had forgotten about. See `LiveView.demote`.
 */
export class LiveViewRegistry {
  #drivers = new Map<string, LiveView>();
  #since = new Map<string, string>();

  /** Take the seat, and hand back the view that had it, still open, to be demoted. */
  claimDriver(profile: string, view: LiveView, now = new Date()): LiveView | undefined {
    const previous = this.#current(profile);
    this.#drivers.set(profile, view);
    this.#since.set(profile, now.toISOString());
    return previous === view ? undefined : previous;
  }

  release(profile: string, view: LiveView): void {
    if (this.#drivers.get(profile) === view) {
      this.#drivers.delete(profile);
      this.#since.delete(profile);
    }
  }

  hasDriver(profile: string): boolean {
    return this.#current(profile) !== undefined;
  }

  /** When the current driver took it, for the message the second viewer gets. */
  driverSince(profile: string): string | null {
    return this.#current(profile) ? (this.#since.get(profile) ?? null) : null;
  }

  /**
   * The driver, if it is still actually there, M25.
   *
   * A view whose socket has gone is not driving anything, and the claim is
   * released on the socket's `close` — so a release that never arrives, or
   * arrives after the next connection, leaves a dead view holding the profile
   * and every later viewer told a stranger has it. That is what the owner
   * met, from the other end: their own first socket kept the claim while the
   * second was refused.
   *
   * The client no longer opens a second socket without closing the first, which
   * is the actual fix. This is the belt: the claim is a fact about a live
   * connection, so it is checked against one rather than remembered.
   */
  #current(profile: string): LiveView | undefined {
    const view = this.#drivers.get(profile);
    if (!view) return undefined;
    if (view.closed) {
      this.#drivers.delete(profile);
      this.#since.delete(profile);
      return undefined;
    }
    return view;
  }
}
