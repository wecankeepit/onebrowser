/** Card TS1: "Ask from your phone too", on the computer's own page only. Nothing is asked of Tailscale until the person opens it. */
import { refusalView, view } from "./phone-view.js";
import { qrElement } from "./qr.js";

const $ = (id) => document.getElementById(id);
const section = $("phone-section");
const [open, panel, text, link, press, address, code, stop] = ["ts-open", "ts", "ts-text", "ts-link", "ts-press", "ts-address", "ts-qr", "ts-stop"].map($);
const EVERY_MS = 4_000;

let look = null;
let confirmed = "";
let refusal = null;
let timer = null;
let busy = false;

function token() {
  try {
    return localStorage.getItem("onebrowser.token") || "";
  } catch {
    return "";
  }
}

async function call(path, body) {
  try {
    const response = await fetch(path, {
      method: body ? "POST" : "GET",
      cache: "no-store",
      headers: { authorization: `Bearer ${token()}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

function setLink(href) {
  link.replaceChildren();
  link.hidden = !/^https:\/\//.test(href ?? "");
  if (link.hidden) return;
  const a = document.createElement("a");
  a.href = href;
  a.textContent = "Open the official page";
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  link.append(a);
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

let drawn = "";
function draw() {
  const said = refusal ?? (look ? view(look, confirmed) : { text: "Looking…" });
  text.textContent = said.text;
  setLink(said.link);
  press.hidden = !said.press;
  press.textContent = said.press?.words ?? "";
  press.dataset.action = said.press?.action ?? "";
  press.disabled = busy;
  stop.hidden = !said.stop;
  stop.disabled = busy;
  address.hidden = !said.address;
  if (drawn !== (said.address ?? "")) {
    drawn = said.address ?? "";
    address.textContent = drawn;
    address.href = drawn || "#";
    const svg = drawn ? qrElement(document, drawn) : null;
    code.replaceChildren(...(svg ? [svg] : []));
  }
}

async function refresh() {
  if (busy || document.hidden) return;
  const answer = await call("/api/tailscale");
  if (busy) return;
  if (answer.status !== 200 || !answer.body?.step) {
    text.textContent = answer.status === 401 ? "Sign this page in first." : "onebrowser couldn't look just now.";
    return;
  }
  // A refusal stays on the screen until what Tailscale says has changed.
  if (JSON.stringify(answer.body) !== JSON.stringify(look)) refusal = null;
  look = answer.body;
  draw();
  if (look.step === "on" && timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function watch() {
  if (timer === null) timer = setInterval(() => void refresh(), EVERY_MS);
  void refresh();
}

async function act(path, body) {
  busy = true;
  refusal = null;
  draw();
  const answer = await call(path, body);
  busy = false;
  if (answer.body?.look) look = answer.body.look;
  if (answer.status !== 200) refusal = refusalView(answer.body);
  draw();
  if (answer.status === 200 && look?.step !== "on") watch();
}

open.addEventListener("click", () => {
  panel.hidden = false;
  open.hidden = true;
  draw();
  watch();
});
press.addEventListener("click", () => {
  if (press.dataset.action === "confirm") {
    confirmed = look.host;
    refusal = null;
    draw();
  } else if (press.dataset.action === "on") {
    // Card W5: asked by the browser itself, with the machine and the account as Tailscale gave them.
    const published = look.ours && !look.made ? "" : ` The name ${look.host} goes into public certificate lists, for good.`;
    if (agreed(`Let the Tailscale account ${look.account} use onebrowser on ${look.host} from your tailnet, without the key?${published}`)) void act("/api/tailscale/on", { host: look.host, account: look.account });
  }
});
stop.addEventListener("click", () => void act("/api/tailscale/off", {}));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !panel.hidden) void refresh();
});

// The setup answers the computer itself only, so a phone isn't offered it.
if (["127.0.0.1", "localhost"].includes(location.hostname)) section.hidden = false;
