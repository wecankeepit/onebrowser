/**
 * Card NU4, NU5: what both halves of the page share. Pure: what is known (`data`), what was picked on the page (`ui`) and the time
 * give one screen, and each screen is a small tree with one thing to do. No DOM and no cloud here, so a test can hold all of it.
 *
 * The page has two addresses. The first (`front.html`, front-views.js) explains onebrowser and has the Tailscale choice; it has no
 * sign-in, no key and no cloud code, and it is the only one a visit recorder may ever stand on. The second has everything from the Google
 * sign-in on, in two halves that don't load each other: connecting (`index.html`, connect-views.js) and questions and answers
 * (`ask.html`, ask-views.js).
 *
 * Marks for a visit recorder (nothing is recorded yet): our own labels stand in elements marked `data-public` (`ours`); whatever comes
 * from the person, their computer or their accounts stands in `data-private` (`theirs`), and is never put in an id, class,
 * title, aria-label or data attribute. A recorder that reads words only from `data-public` gets our labels and nothing else.
 */

/** Systems there is a package for. One line each when another one ships. */
export const DOWNLOADS = { mac: true, windows: false, linux: false };
export const SYSTEM_NAMES = { mac: "Mac", windows: "Windows", linux: "Linux" };
/** After this long without the computer getting in touch about a code, the page says so. */
export const HEARD_MS = 5 * 60_000;
/** The screens of the half that asks. Every other screen belongs to the half that connects. */
export const ASK_SCREENS = ["connected", "asking", "answer", "no-answer", "asleep", "no-program"];
export const sideOf = (screen) => (ASK_SCREENS.includes(screen) ? "ask" : "connect");
/** Said to whoever takes Tailscale. Word for word as ruled. */
export const TAILSCALE = "You don't sign in here, and your questions never pass through us. Tailscale is a company with its own account and sees which devices you have.";
/** onebrowser's own page on the computer the browser is on. */
export const localPage = (port = 7700) => `http://127.0.0.1:${port}/ui/`;
/** The condition a person is told where they are about to install: the computer's ports are open to every account on it. */
export const ONE_ACCOUNT = "Use a computer only you have an account on.";
/** Said wherever the page speaks of sealing. True of a changed page too: it promises only the published one. */
export const PUBLISHER = "As published, this page can't show us your questions or answers. You do rely on us not to change it. If you'd rather not, use Tailscale: then nothing passes through us.";

/** The system of the browser the page is in: "mac", "windows", "linux", "phone" or "unknown". */
export function detectSystem(userAgent, touchPoints = 0) {
  if (/Android|iPhone|iPad|iPod|Mobile/.test(userAgent)) return "phone";
  // An iPad asks for pages as a Mac does.
  if (/Macintosh|Mac OS X/.test(userAgent)) return touchPoints > 1 ? "phone" : "mac";
  if (/Windows/.test(userAgent)) return "windows";
  if (/CrOS/.test(userAgent)) return "unknown";
  if (/Linux|X11/.test(userAgent)) return "linux";
  return "unknown";
}

/** What a browser says it is, for the list of those that may ask and for the yes on the computer. */
export function browserName(userAgent) {
  const browser = /Edg(e|A|iOS)?\//.test(userAgent) ? "Edge" : /SamsungBrowser/.test(userAgent) ? "Samsung Internet" : /Firefox|FxiOS/.test(userAgent) ? "Firefox" : /Chrome|CriOS/.test(userAgent) ? "Chrome" : /Safari/.test(userAgent) ? "Safari" : "A browser";
  const system = /Android/.test(userAgent) ? "Android" : /iPhone/.test(userAgent) ? "iPhone" : /iPad/.test(userAgent) ? "iPad" : /Macintosh|Mac OS X/.test(userAgent) ? "Mac" : /Windows/.test(userAgent) ? "Windows" : /CrOS/.test(userAgent) ? "ChromeOS" : /Linux|X11/.test(userAgent) ? "Linux" : null;
  return system ? `${browser} on ${system}` : browser;
}

/** `there`: "yes" it answered the page's "are you there", "no" it didn't, "closed" it said it was stopping, null not heard yet. */
export const asleep = (computer) => computer.there === "no" || computer.there === "closed";

/**
 * The computer a question goes to: the one it went to, else one that is awake and ready, else the first. Only computers this browser holds
 * the key of (`known`): a question can't be sealed to another.
 */
export function chosen(data) {
  if (data.question) return data.computers[data.question.computer] ?? data.computers[0] ?? null;
  const known = data.computers.filter((c) => c.known);
  return known.find((c) => !asleep(c) && c.ready) ?? known.find((c) => !asleep(c)) ?? known[0] ?? null;
}

/** Which one screen to show. `data.join` is a code this page is showing, until a computer answers it. */
export function screenOf(data, ui, now) {
  // Without the sealing this browser can do nothing here, so it is said before anything is asked of the person.
  if (data.canSeal === false) return "old-browser";
  if (!data.user) return "signed-out";
  if (ui.page === "delete") return "delete";
  const join = data.join;
  if (join) {
    if (join.answer) return "not-added";
    // A computer said yes. Nothing is added and nothing asked until the person says it is theirs.
    if (join.ask && now < join.ask.until) return "word";
    // Too late to add it. A computer that is in the list may have let this browser in by its own yes, so the question stands.
    if (join.ask) return data.computers.some((c) => c.id === join.ask.id) ? "word-late" : "code-expired";
    if (now >= join.expiresAt) return "code-expired";
    return now - join.startedAt >= HEARD_MS ? "nothing-heard" : "code";
  }
  if (data.computers.length === 0) {
    const system = ui.system ?? data.system;
    if (data.downloadedAt) return "install";
    // A file for one computer is no use on another, or on a phone: the page is opened there instead.
    if (system === "phone") return "open-there";
    if (!DOWNLOADS[system]) return "no-download";
    return system === data.system ? "add-computer" : "open-there";
  }
  if (ui.page === "computers") return ui.removingBrowser != null ? "remove-browser" : ui.removing == null ? "computers" : "remove";
  if (!data.question && !data.computers.some((c) => c.known)) return "new-browser";
  const computer = chosen(data);
  const question = data.question;
  if (question?.status === "done") return "answer";
  if (question?.status === "error") return question.failure === "nobody_ready" ? "no-program" : "no-answer";
  if (asleep(computer)) return "asleep";
  if (question) return "asking";
  return computer.ready || computer.there == null ? "connected" : "no-program";
}

/* ---------------------------------------------------------------- the trees */

export const node = (tag, attrs, ...children) => ({ tag, attrs: attrs ?? {}, children: children.flat().filter((c) => c != null && c !== false) });
/** One of our own labels. Only fixed words of ours may be passed in. */
export const ours = (tag, text, attrs) => node(tag, { ...attrs, "data-public": "" }, text);
/** Anything of the person's. */
export const theirs = (tag, text, attrs) => node(tag, { ...attrs, "data-private": "" }, String(text));
export const button = (label, action, extra = {}) => ours("button", label, { type: "button", "data-action": action, ...extra });
export const primary = (label, action) => button(label, action, { class: "primary" });
export const quiet = (label, action) => button(label, action, { class: "quiet" });
export const title = (text) => ours("h1", text, { tabindex: "-1" });
export const text = (words) => ours("p", words);
export const small = (words) => ours("p", words, { class: "small" });
/** "a Mac", or "a Mac or a Windows computer" once there are two. */
export const downloadable = () =>
  Object.keys(DOWNLOADS)
    .filter((key) => DOWNLOADS[key])
    .map((key) => (key === "mac" ? "a Mac" : `a ${SYSTEM_NAMES[key]} computer`))
    .join(" or ");

/** onebrowser is open source: anybody may read it, change it and run their own. The link is the publisher's to give. */
export const source = (data) => (data.source ? ours("a", "Read the source", { href: data.source, rel: "noopener noreferrer", target: "_blank", class: "source" }) : null);

/** A computer's name, or, in a browser that can't open it, its system. */
export const nameOf = (computer) => computer.name ?? SYSTEM_NAMES[computer.system] ?? "Computer";

export const nav = (here) =>
  node(
    "nav",
    {},
    button("Home", "home", { "aria-current": here === "home" ? "page" : "false" }),
    button("Computers", "computers", { "aria-current": here === "computers" ? "page" : "false" }),
  );

/** One half's screens: the screen's name, and its tree when the screen is this half's. */
export const viewer = (screens) => (data, ui, now) => {
  const screen = screenOf(data, ui, now);
  // Something that was refused or failed is said under the screen, in our own words (cloud.js).
  const notice = data.notice ? node("p", { role: "alert", class: "notice", "data-public": "" }, data.notice) : null;
  return { screen, tree: node("div", {}, ...(screens[screen]?.({ data, ui, now }) ?? []), notice) };
};
