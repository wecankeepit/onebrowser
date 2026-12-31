/** Card NU1: the question box. An answer is somebody else's text: it is written as text, never as markup, and only web addresses become links. */
import { byWords, chromeWords, failWords, plainWords, pressWords, safeHref, whoWords } from "./ask-view.js";

const $ = (id) => document.getElementById(id);
const section = $("ask-section");
const [form, question, send, say, who, next, result, answer, links, by] = ["ask-form", "ask-question", "ask-send", "ask-say", "ask-who", "ask-next", "ask-result", "ask-answer", "ask-links", "ask-by"].map($);

/** Beside the button, and it stays: the look every few seconds writes the lines below it, so a press that reached nobody would seem to have done nothing. */
const chromeBox = $("ask-chrome");
const NOBODY = "Nothing here can answer yet. Your question stays in the box.";

function token() {
  try {
    return localStorage.getItem("onebrowser.token") || "";
  } catch {
    return ""; // No storage: the owner's own login carries the request.
  }
}

async function call(body, path = "/api/ask") {
  const held = token();
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: { ...(held ? { authorization: `Bearer ${held}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

function linkTo(url, words) {
  const href = safeHref(url);
  if (!href) return document.createTextNode(words);
  const a = document.createElement("a");
  a.href = href;
  a.textContent = words;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

let shownStep = "";
function showNext(step, setUp) {
  // Looked at every few seconds while it stands: only a new step is written, so a marked word or a pressed button stays.
  const now = JSON.stringify([step ?? null, setUp ?? null]);
  if (now === shownStep) return;
  shownStep = now;
  next.replaceChildren();
  next.hidden = !step;
  if (!step) return;
  let into = next;
  if (step.press) {
    const words = pressWords(step.press, setUp);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "primary";
    button.textContent = words.button;
    button.disabled = words.busy;
    button.addEventListener("click", () => void press(step.press, button));
    next.append(step.press.text, document.createElement("br"), button);
    if (words.say) next.append(document.createElement("br"), words.say);
    // The other way, for somebody who would rather type it.
    into = document.createElement("details");
    into.open = setUp?.state === "failed";
    const summary = document.createElement("summary");
    summary.textContent = "Or type it in a terminal";
    into.append(summary);
    next.append(into);
  }
  into.append(step.text);
  if (step.link) into.append(" ", linkTo(step.link, "Open its page"));
  if (step.command) typed(into, step.command);
  if (step.then) {
    into.append(document.createElement("br"), step.then.text);
    typed(into, step.then.command);
  }
}

let shownChrome = "";
let siteOn = false;
/** The AI sites this person can use in their own Chrome: a button for each, and what is on. */
function showChrome(status) {
  const words = chromeWords(status);
  const now = JSON.stringify(words);
  if (now === shownChrome) return;
  shownChrome = now;
  chromeBox.replaceChildren();
  chromeBox.hidden = !words;
  if (!words) return;
  const button = (site, text, on) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.addEventListener("click", () => void turn(site, on, b));
    return b;
  };
  for (const row of words.rows) {
    const p = document.createElement("p");
    p.append(row.text, " ", ...(row.open ? [linkTo(row.open.url, row.open.text), " "] : []), button(row.site, row.stop, false));
    chromeBox.append(p);
  }
  if (!words.buttons.length) return;
  const p = document.createElement("p");
  p.append(words.offer);
  const row = document.createElement("p");
  for (const b of words.buttons) row.append(button(b.site, b.text, true), " ");
  chromeBox.append(p, row);
}

async function turn(site, on, button) {
  button.disabled = true;
  let answer;
  try {
    answer = await call({ site, on }, "/api/ask/in-chrome");
  } catch {
    answer = { status: 0, body: null };
  }
  button.disabled = false;
  if (answer.status !== 200) say.textContent = failWords(answer.status === 403 ? 0 : answer.status, answer.status === 403 ? { message: answer.body?.message ?? "This can only be pressed on this computer's own page." } : answer.body);
  await look();
  // The button pressed is gone; what comes next is Ask.
  if (on && answer.status === 200) send.focus();
}

/** onebrowser in this Chrome looks for work at once (extension/here.js), and not at its next half minute. */
const wake = () => window.dispatchEvent(new Event("onebrowser:look"));

async function press({ program, kind }, button) {
  button.disabled = true;
  let answer;
  try {
    answer = await call({ program, kind }, "/api/ask/set-up");
  } catch {
    answer = { status: 0, body: null };
  }
  button.disabled = false;
  if (answer.status !== 202) say.textContent = failWords(answer.status === 403 ? 0 : answer.status, answer.status === 403 ? { message: answer.body?.message ?? "This can only be pressed on this computer's own page." } : answer.body);
  await look();
}

/** A line to type in a terminal, with a button that copies it. */
function typed(into, command) {
  const code = document.createElement("code");
  code.textContent = command;
  into.append(document.createElement("br"), code);
  if (!navigator.clipboard) return;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "Copy";
  copy.setAttribute("aria-label", `Copy ${command}`);
  copy.addEventListener("click", () => void navigator.clipboard.writeText(command).then(() => (copy.textContent = "Copied"), () => (copy.textContent = "Mark it and copy it by hand")));
  into.append(" ", copy);
}

/** Who would answer now. `shown` once the page has been told, `refused` where the same request would be refused again, `failed` where it is worth another try. */
async function look() {
  try {
    const { status, body } = await call();
    if (status >= 400 && status < 500) return "refused";
    if (status !== 200 || !body) return "failed";
    const words = whoWords(body);
    if (who.textContent !== words) who.textContent = words;
    showNext(body.next, body.set_up);
    showChrome(body);
    siteOn = body.in_chrome?.sites.some((s) => s.state !== "off") === true;
    if (body.ready && say.textContent === NOBODY) say.textContent = "Ready now: press Ask.";
    section.hidden = false;
    return "shown";
  } catch {
    return "failed";
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const words = question.value.trim();
  if (!words || send.disabled) return;
  send.disabled = true;
  result.hidden = true;
  say.textContent = "";
  showNext(null);
  who.textContent = "Looking for an answer. This can take a few minutes.";
  let outcome;
  // A program may be asked before the site, so the site's turn can come at any time.
  const waking = siteOn ? setInterval(wake, 1_500) : undefined;
  try {
    outcome = await call({ question: words });
  } catch {
    outcome = { status: 0, body: null };
  }
  clearInterval(waking);
  send.disabled = false;
  if (outcome.status !== 200 || !outcome.body?.ok) {
    who.textContent = failWords(outcome.status, outcome.body);
    if (outcome.body?.failure === "nobody_ready") say.textContent = NOBODY;
    showNext(outcome.body?.next ?? null);
    // What the site just showed may stand beside its name from now on.
    if (siteOn) void call().then(({ status, body }) => status === 200 && showChrome(body), () => undefined);
    return;
  }
  who.textContent = "";
  answer.textContent = plainWords(outcome.body.answer);
  links.replaceChildren(...outcome.body.links.map((link) => {
    const li = document.createElement("li");
    li.append(linkTo(link.url, link.title ?? link.url));
    return li;
  }));
  by.textContent = byWords(outcome.body);
  result.hidden = false;
});

// Enter asks; Shift and Enter is a new line. A key that ends the composing of a character is neither.
question.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});

let refused = null;
let looking = false;
/** Until the first look succeeds: again after an error, and after a refusal only once the page holds another token. */
async function first() {
  const held = token();
  if (looking || refused === held || window.onebrowserCanAsk?.() === false) return;
  looking = true;
  const seen = await look();
  looking = false;
  if (seen === "shown") clearInterval(waiting);
  else if (seen === "refused") refused = held;
}
const waiting = setInterval(() => void first(), 2_000);
void first();
// Back from the terminal, where they signed a program in; and while the page says what to type there, every few seconds, so it turns by itself.
const again = () => {
  if (!document.hidden && !section.hidden && !send.disabled && result.hidden) void look();
};
document.addEventListener("visibilitychange", again);
setInterval(() => {
  if (!next.hidden && next.querySelector("code")) again();
}, 3_000);
// And while onebrowser is checking a new version, so that the line about it goes when the check passes.
setInterval(() => {
  if (who.textContent.includes("is checking this version")) again();
}, 20_000);
