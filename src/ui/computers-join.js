/** The page's hands for joining-view.js: shows what that says, and sends what is pressed. */
import { joinShows, joinWords } from "./joining-view.js";

const root = document.getElementById("join");
const local = { step: "", found: null, time: (ms) => new Date(ms).toLocaleString([], { weekday: "long", hour: "numeric", minute: "2-digit" }) };
const PATHS = { look: "look", code: "code", stop: "stop", yes: "words", no: "words", add: "add", cancel: "cancel", seen: "seen", away: "away", alone: "alone", right: "right", again: "press-again" };
let shown = "";
let said = "";
let busy = false;

const el = (tag, set = {}, ...inside) => {
  const node = Object.assign(document.createElement(tag), set);
  node.append(...inside);
  return node;
};

async function press({ does, id }, call, again) {
  if (busy) return;
  if (does === "close" || does === "adding" || does === "connect") {
    [local.step, local.found, said] = [does === "adding" ? "add" : does === "connect" ? "connect" : "", null, ""];
    return again();
  }
  const code = document.getElementById("join-code")?.value ?? "";
  busy = true;
  said = "A question may be open on this computer's screen.";
  draw(null, call, again);
  const { ok, body } = await call(`/api/joining/${PATHS[does]}`, does === "yes" || does === "no" ? { yes: does === "yes" } : does === "add" ? { code } : id ? { id } : {});
  busy = false;
  said = ok ? "" : (body?.message ?? "onebrowser didn't answer. Try again.");
  if (ok && does === "look") local.found = body;
  else if (ok) [local.step, local.found] = ["", null];
  again();
}

let last = null;
function draw(body, call, again) {
  last = body ?? last;
  const screen = joinWords(last, local);
  const now = JSON.stringify([screen, said, busy]);
  // A look that finds nothing new leaves the field, and the button somebody is on, alone.
  if (now === shown) return;
  shown = now;
  const typed = document.getElementById("join-code")?.value ?? "";
  const button = (one) => el("button", { type: "button", textContent: one.label, disabled: busy, onclick: () => void press(one, call, again) });
  root.replaceChildren(
    ...screen.lines.map((line) => (typeof line === "string" ? el("p", { textContent: line }) : el("p", { className: "big", textContent: line.big }))),
    ...(screen.computers.length ? [el("ul", {}, ...screen.computers.map((one) => el("li", {}, one.text, ...(one.button ? [button(one.button)] : []))))] : []),
    ...(screen.link ? [el("p", {}, el("a", { href: screen.link.href, textContent: screen.link.text }))] : []),
    ...(screen.field ? [el("label", { textContent: "The code" }, el("input", { id: "join-code", value: typed, autocomplete: "off", spellcheck: false, maxLength: 40, disabled: busy }))] : []),
    ...(screen.buttons.length ? [el("div", { className: "acts" }, ...screen.buttons.map(button))] : []),
    el("p", { textContent: said, role: "status" }),
  );
}

/** What it knows, with whether there is anything to show and whether to look again soon; null where it isn't there. */
export async function showJoining(call, again) {
  if (!root) return null;
  const { ok, body } = await call("/api/joining");
  if (!ok) return null;
  draw(body, call, again);
  return { turns: body.is === "single" ? null : body.turns, shown: joinShows(body), soon: body.showing !== null || body.is === "waiting" || ["answered", "opened"].includes(body.coming?.phase) };
}
