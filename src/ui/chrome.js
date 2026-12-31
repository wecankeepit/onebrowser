/* The guide that walks a person through adding onebrowser to Chrome (docs/chrome-guide.md). It asks this computer whether the extension is there. */
import { isChrome, keysFor, partFor } from "./chrome-view.js";
import { canAsk } from "./sign-in.js";

const TOKEN_KEY = "onebrowser.token";
const EVERY_MS = 1_500;
const $ = (id) => document.getElementById(id);
const parts = ["elsewhere", "get-chrome", "other-browser", "steps", "ai", "done"];
/** Kept by this browser: a question was answered here once, so the guide has nothing left to ask for. */
const ANSWERED_KEY = "onebrowser.answered";
const answeredBefore = () => {
  try { return localStorage.getItem(ANSWERED_KEY) === "yes"; } catch { return false; }
};
/** Kept by this tab alone, over the one reload: the extension was added a moment ago. */
const ADDED_KEY = "onebrowser.added";
const justAdded = () => {
  try {
    const yes = sessionStorage.getItem(ADDED_KEY) === "yes";
    sessionStorage.removeItem(ADDED_KEY);
    return yes;
  } catch { return false; }
};
let answered = answeredBefore();
let placed = false;
let shown = null;

function say(text) {
  $("note").textContent = text;
  $("note").hidden = !text;
}

async function call(method, path) {
  let token = "";
  try { token = localStorage.getItem(TOKEN_KEY) || ""; } catch { /* asked for below */ }
  const response = await fetch(path, { method, cache: "no-store", headers: token ? { authorization: `Bearer ${token}` } : {} });
  const answer = await response.json().catch(() => ({}));
  if (response.status === 401) {
    if (!$("token-dialog").open) $("token-dialog").showModal();
    throw new Error("");
  }
  if (!response.ok) throw new Error(answer.message || "onebrowser couldn't do that.");
  return answer;
}

async function press(path) {
  try {
    await call("POST", path);
    say("");
    return true;
  } catch (error) {
    say(error.message);
    return false;
  }
}

function draw(view) {
  $("name").textContent = view.name;
  $("folder").textContent = view.folder;
  const part = partFor({ here: ["127.0.0.1", "localhost"].includes(location.hostname), chromeHere: isChrome(navigator), view, answered });
  if (part === shown) return;
  // This page was open before onebrowser was in Chrome, and Chrome puts the extension's part (here.js) only into pages opened after that: without it a question to the person's own
  // ChatGPT or Gemini would wait for the extension's next look.
  if (part === "ai" && shown === "steps") {
    try { sessionStorage.setItem(ADDED_KEY, "yes"); } catch { /* the words aren't read out after the reload */ }
    return void location.reload();
  }
  // The answer stays in sight above the last words.
  for (const id of parts) $(id).hidden = id !== part && !(id === "ai" && part === "done" && shown === "ai");
  $("ai-h").hidden = part === "done";
  $("later").hidden = part === "done";
  if (part === "ai" && justAdded()) $("ai-h").focus();
  if (part === "done" && shown === "ai") $("done-h").focus();
  shown = part;
}

async function look() {
  if (document.querySelector("dialog[open]") || !canAsk(window)) return;
  try {
    const view = await call("GET", "/api/extension");
    draw(view);
    // The files go into the home folder once a person is at the steps, and not before.
    if (shown === "steps" && !placed) placed = await press("/api/extension/place");
  } catch (error) {
    if (error.message) say("onebrowser isn't answering on this computer. This page tries again by itself.");
    return;
  }
  if ($("note").textContent.includes("tries again by itself")) say("");
}

/** `writeText` can be refused; the text is then selected, to be copied by hand. */
async function copy(button) {
  const from = $(button.dataset.copy);
  try {
    await navigator.clipboard.writeText(from.textContent);
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = "Copy"; }, 2_000);
  } catch {
    getSelection().selectAllChildren(from);
  }
}

/** ask.js shows an answer by this part of the page. */
new MutationObserver(() => {
  if ($("ask-result").hidden) return;
  answered = true;
  try { localStorage.setItem(ANSWERED_KEY, "yes"); } catch { /* asked for again the next time */ }
  void look();
}).observe($("ask-result"), { attributes: true, attributeFilter: ["hidden"] });

const platform = navigator.userAgentData?.platform ?? navigator.platform ?? "";
$("keys").textContent = keysFor(platform);
// A Mac's window doesn't show the home folder by itself, so there the way to it is open from the start.
$("find").open = /mac/i.test(platform);
for (const button of document.querySelectorAll("[data-copy]")) button.addEventListener("click", () => void copy(button));
$("show").addEventListener("click", () => void press("/api/extension/show"));
$("open-chrome").addEventListener("click", () => void press("/api/extension/chrome"));
$("token-cancel").addEventListener("click", () => $("token-dialog").close());
$("token-form").addEventListener("submit", () => {
  const value = $("token-input").value.trim();
  $("token-input").value = "";
  if (value) try { localStorage.setItem(TOKEN_KEY, value); } catch { /* not remembered */ }
  void look();
});
/** Without a key, and with no code being traded for one, the page can only ask for it. */
const askForKey = () => {
  if (!window.onebrowserSigningIn && !canAsk(window)) $("token-dialog").showModal();
};
window.addEventListener("onebrowser:key", askForKey);
askForKey();
setInterval(() => void look(), EVERY_MS);
void look();
