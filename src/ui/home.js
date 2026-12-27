/**
 * Card NU5: the shared web page's half of "Ask from your phone too", on the computer's own page (docs/api.md, "/api/home"). Asked only where a shared
 * page is set up, which the daemon writes into the page. What the routes say (the account, the name, the message) is shown as text and put nowhere else.
 */
const $ = (id) => document.getElementById(id);
const [box, choose, who, where, form, code, confirm, name, yes, no, leave, message, listed, browsers] = ["home", "home-open", "home-who", "home-page", "home-form", "home-code", "home-confirm", "home-name", "home-yes", "home-no", "home-leave", "home-message", "home-listed", "home-browsers"].map($);
const EVERY_MS = 3_000;

let status = null;
let opened = false;
let busy = false;
/** Why the last press did nothing, until the next one. */
let refused = "";

function token() {
  try {
    return localStorage.getItem("onebrowser.token") || "";
  } catch {
    return "";
  }
}

async function call(path, body) {
  const response = await fetch(`/api/home${path}`, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: { authorization: `Bearer ${token()}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 200) return response.json();
  const why = body && (response.status === 403 || response.status === 409) ? (await response.json().catch(() => null))?.message : null;
  if (typeof why === "string") refused = `${why[0]?.toUpperCase() ?? ""}${why.slice(1).replace(/\.$/, "")}.`;
  return null;
}

/** What to do where the web page doesn't show the same word. */
const MISMATCH = "If it shows another word, or none, say no there, remove the browser here, and make a new code.";

const WORDS = {
  off: () => "Open the shared web page on your phone or any browser and sign in. It shows a code; type it here.",
  confirm: (s) => `${s.again ? `Let another browser of ${s.account} ask this computer?` : `Let ${s.account} ask this computer?`} The browser asking says it is ${s.browser}.`,
  adding: (s) => `Adding ${s.account}. ${s.word ? `The web page now asks whether this computer shows the word “${s.word}”. Press yes there. ${MISMATCH}` : "Finish on the web page."}`,
  joined: (s) => `This computer answers ${s.account}. ${s.word ? `The web page now asks whether this computer shows the word “${s.word}”. Press yes there. ${MISMATCH}` : "For another browser of yours, type the code it shows."}`,
};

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

const day = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "not known");

/** Who may ask this computer, each removable by itself. What a browser calls itself is shown as text. */
function list() {
  const all = status?.state === "joined" || status?.state === "adding" ? (status.list ?? []) : [];
  listed.hidden = !all.length;
  browsers.replaceChildren(
    ...all.map((one) => {
      const row = document.createElement("li");
      const words = document.createElement("span");
      words.textContent = `${one.name}, added on ${day(one.added)}, ${one.asked ? `last asked ${day(one.asked)}` : "has not asked yet"} `;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        if (agreed(`Remove ${one.name}? It can't ask this computer any more.`)) void act("/remove", { browser: one.id });
      });
      row.append(words, remove);
      return row;
    }),
  );
}

function draw() {
  const state = status?.state;
  box.hidden = !Object.hasOwn(WORDS, state);
  if (box.hidden) return;
  // Before a code has been typed it is one of two ways, behind its own button; after that it says where things stand.
  const shown = opened || state !== "off";
  choose.hidden = shown;
  who.hidden = !shown;
  who.textContent = shown ? WORDS[state](status) : "";
  where.replaceChildren();
  where.hidden = !(shown && state === "off" && /^https:\/\//.test(status.page ?? ""));
  if (!where.hidden) {
    const a = document.createElement("a");
    a.href = status.page;
    a.textContent = status.page;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    where.append(a);
  }
  form.hidden = !shown || state === "confirm" || state === "adding";
  confirm.hidden = state !== "confirm";
  leave.hidden = state !== "joined" && state !== "adding";
  list();
  message.textContent = refused || (status.message ?? "");
  message.hidden = !message.textContent;
}

function take(next) {
  if (!next) return;
  // The name is offered once, when the question first appears: what the person has typed over it stays.
  if (next.state === "confirm" && status?.state !== "confirm") name.value = next.name ?? "";
  status = next;
  draw();
}

async function look() {
  if (busy || !token() || document.hidden || window.onebrowserCanAsk?.() === false) return;
  try {
    take(await call(""));
  } catch {
    // The daemon is away; the header says so.
  }
}

async function act(path, body) {
  if (busy) return;
  busy = true;
  refused = "";
  if (body.yes) {
    message.textContent = "If a small window opens on this computer's screen, answer it there. It waits for a minute.";
    message.hidden = false;
  }
  try {
    take(await call(path, body));
    // Where somebody else asked meanwhile, the page shows who.
    if (refused) take((await call("")) ?? status);
  } catch {
    message.textContent = "This computer didn't answer. Try again.";
    message.hidden = false;
  } finally {
    busy = false;
  }
}

choose.addEventListener("click", () => {
  opened = true;
  draw();
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const typed = code.value.trim();
  if (!typed) return;
  code.value = "";
  who.textContent = "Checking the code.";
  void act("/code", { code: typed });
});
yes.addEventListener("click", () => {
  const given = name.value.trim();
  if (!status?.account) return;
  const computer = given || status.name;
  const what = status.again ? "Another browser of that account can then ask it." : "That account can then ask it.";
  // Card W5: asked by the browser itself, with the account as this computer knows it.
  if (!agreed(`Let ${status.account} ask this computer${computer ? `, "${computer}"` : ""}, from ${status.browser}? ${what} Press OK only if the code you typed came from your own device.`)) return;
  void act("/answer", { yes: true, asked: status.asked, ...(given ? { name: given } : {}) });
});
no.addEventListener("click", () => void act("/answer", { yes: false }));
leave.addEventListener("click", () => {
  if (agreed("Stop answering this account? You can add it again with a new code.")) void act("/leave", {});
});

const parts = document.querySelector('meta[name="onebrowser-parts"]');
if (parts?.content.split(" ").includes("home") && ["127.0.0.1", "localhost"].includes(location.hostname)) {
  // Looked at again while the page isn't signed in yet, and while a yes is being finished on the web page.
  setInterval(() => {
    if (status === null || status.state === "adding") void look();
  }, EVERY_MS);
  void look();
  document.addEventListener("visibilitychange", () => void look());
}
