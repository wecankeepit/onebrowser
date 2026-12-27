/** The Places section: the sign-ins added from this page, on the computer's own page only (docs/first-place.md). */
import { addedSays, BUTTONS, formNotes, refusal, removeQuestion, rowView } from "./places-view.js";

const $ = (id) => document.getElementById(id);
const section = $("places-section");
const [rows, form, input, add, say, notes] = ["places-rows", "places-form", "places-address", "places-add", "places-say", "places-notes"].map($);
const SOON_MS = 3_000;
const LATER_MS = 20_000;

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

/** Sign this browser in for reading through onebrowser, then go: the page holds the key, so nobody types it twice. */
async function open(address) {
  const signed = await call("/via/signin", { label: "dashboard" });
  if (signed.status < 200 || signed.status >= 300) {
    say.textContent = refusal(signed);
    return;
  }
  location.assign(`/via?url=${encodeURIComponent(address)}`);
}

async function press(action, row) {
  if (action === "open") return open(row.address);
  if (action === "remove" && !window.confirm(removeQuestion(row.domain, row.data))) return;
  const id = encodeURIComponent(row.id);
  const path = `/api/places/${id}/${action === "byword" ? "by-word" : action}`;
  busy = true;
  say.textContent = action === "done" ? "Looking whether you're signed in…" : "";
  const answer = await call(path, {});
  busy = false;
  say.textContent = answer.status === 200 ? (answer.body?.window === false ? (answer.body.why ?? "No window could be opened.") : "") : refusal(answer);
  await refresh();
}

function rowElement(row) {
  const shown = rowView(row);
  const item = document.createElement("li");
  const name = document.createElement("strong");
  name.textContent = shown.name;
  const text = document.createElement("p");
  text.textContent = shown.text;
  item.append(name, text);
  for (const action of shown.actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = BUTTONS[action];
    button.disabled = busy;
    button.addEventListener("click", () => void press(action, row));
    item.append(button);
  }
  return item;
}

let drawn = "";
async function refresh() {
  clearTimeout(timer);
  // Without a key the call could only be refused, and would be listed among the events: nothing is asked until there is one.
  if (window.onebrowserCanAsk?.() === false) {
    section.hidden = true;
    drawn = "";
    return;
  }
  const answer = await call("/api/places");
  // A key onebrowser doesn't take: wait for another, rather than knock again.
  if (answer.status === 401) return;
  // Not this computer, or an older onebrowser: there is nothing to show here.
  if (answer.status === 200) {
    section.hidden = false;
    const now = JSON.stringify([answer.body, busy]);
    if (now !== drawn) {
      drawn = now;
      rows.replaceChildren(...answer.body.places.map(rowElement));
      notes.replaceChildren(...formNotes(answer.body).map((line) => Object.assign(document.createElement("p"), { textContent: line })));
    }
  } else if (answer.status === 403 || answer.status === 404) {
    section.hidden = true;
  }
  const soon = busy || (answer.body?.places ?? []).some((row) => row.state === "window");
  timer = setTimeout(() => void refresh(), soon ? SOON_MS : LATER_MS);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  add.disabled = true;
  say.textContent = "Looking at the site signed out, then opening the window…";
  const answer = await call("/api/places", { address: input.value });
  busy = false;
  add.disabled = false;
  if (answer.status !== 200) {
    say.textContent = refusal(answer);
  } else {
    input.value = "";
    say.textContent = addedSays(answer.body ?? {});
  }
  await refresh();
});

// Save and Forget on the key dialog (app.js).
window.addEventListener("onebrowser:key", () => void refresh());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});
if (["127.0.0.1", "localhost"].includes(location.hostname)) void refresh();
