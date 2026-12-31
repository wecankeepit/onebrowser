/** "My computers": how each program's turns are divided among them. Shown only where the settings have the list, or a share is left from one. */
import { showJoining } from "./computers-join.js";
import { nameWords, programWords, shows, stateWords } from "./computers-view.js";

const $ = (id) => document.getElementById(id);
const section = $("computers-section");
const [names, state, programs, alone, say] = ["computers-names", "computers-state", "computers-programs", "computers-alone", "computers-say"].map($);
const AGAIN_MS = 15_000;
let timer = null;
/** What the card shows, so that a look that finds nothing new leaves it, and the button somebody is on, alone. */
let shown = "";

async function call(path, body) {
  let token = "";
  try {
    token = localStorage.getItem("onebrowser.token") || "";
  } catch {
    /* no storage: the owner's own login carries the request */
  }
  try {
    const response = await fetch(path, { method: body ? "POST" : "GET", cache: "no-store", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { ok: response.ok, body: await response.json().catch(() => null) };
  } catch {
    return { ok: false, body: null };
  }
}

const rows = (list, texts) =>
  list.replaceChildren(
    ...texts.map((text) => {
      const li = document.createElement("li");
      li.append(text);
      return li;
    }),
  );

async function show() {
  clearTimeout(timer);
  if (!section || globalThis.onebrowserCanAsk?.() === false) return;
  const [joined, { ok, body: listed }] = await Promise.all([showJoining(call, () => void show()), call("/api/computers")]);
  if (ok) {
    // Joined by a code: whose turns they are, by the computers' own names, comes with that; the list and what to do about it stand above.
    const body = joined?.turns?.on ? { ...joined.turns, list: [], place: true, joined: true } : listed;
    section.hidden = !shows(body) && !joined?.shown;
    const words = JSON.stringify(body);
    if (words !== shown && !shows(body)) for (const list of [names, state, programs]) rows(list, []);
    else if (words !== shown && !section.hidden) {
      rows(names, body.list.map((name) => nameWords(name, body)));
      rows(state, body.joined ? [] : stateWords(body));
      rows(programs, body.place ? body.programs.map(programWords) : []);
      // Only where no list is set any more: with one, the others count on this computer's part.
      alone.hidden = body.joined || body.list.length > 0;
      alone.disabled = false;
    }
    if (!shows(body)) alone.hidden = true;
    shown = words;
  }
  timer = setTimeout(() => void show(), document.hidden ? 4 * AGAIN_MS : joined?.soon ? 2_000 : AGAIN_MS);
}

alone?.addEventListener("click", async () => {
  alone.disabled = true;
  say.textContent = "A question may be open on this computer's screen.";
  const answer = await call("/api/computers/alone", {});
  say.textContent = answer.ok ? "" : (answer.body?.message ?? "onebrowser didn't answer. Try again.");
  shown = "";
  await show();
});
void show();
globalThis.addEventListener?.("onebrowser:key", () => void show());
