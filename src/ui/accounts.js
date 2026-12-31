/** "Accounts in Chrome": which computer is signed in to which AI site. Shown once a Chrome has said so. */
import { shows, table } from "./accounts-view.js";

const $ = (id) => document.getElementById(id);
const section = $("chromes-section");
const [grid, look, say] = ["chromes-table", "chromes-look", "chromes-say"].map($);
const AGAIN_MS = 60_000;
let timer = null;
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

const make = (tag, text, className) => Object.assign(document.createElement(tag), { ...(text === undefined ? {} : { textContent: text }), ...(className ? { className } : {}) });

function cellOf(cell) {
  const td = make("td");
  td.dataset.name = cell.name;
  td.append(make("span", cell.words, cell.tone));
  if (cell.at) td.append(make("small", cell.at));
  if (cell.mine) {
    const button = make("button", "This is my account");
    button.type = "button";
    button.setAttribute("aria-label", `This is my account: ${cell.name}`);
    button.addEventListener("click", () => void press(button, "/api/accounts/mine", cell.mine));
    td.append(button);
  }
  return td;
}

function draw(body) {
  const { sites, rows } = table(body);
  const head = make("tr");
  head.append(make("th", "Signed in to"), ...sites.map((name) => make("th", name)));
  const lines = rows.map((row) => {
    const tr = make("tr");
    const th = make("th", row.name);
    th.scope = "row";
    if (row.note) th.append(make("small", row.note));
    tr.append(th, ...row.cells.map(cellOf));
    if (row.cells.length === 0) th.colSpan = sites.length + 1;
    return tr;
  });
  grid.tHead.replaceChildren(head);
  grid.tBodies[0].replaceChildren(...lines);
}

async function press(button, path, body) {
  button.disabled = true;
  const answer = await call(path, body);
  say.textContent = answer.ok ? "" : (answer.body?.message ?? "onebrowser didn't answer. Try again.");
  button.disabled = false;
  shown = "";
  await show();
}

async function show() {
  clearTimeout(timer);
  if (!section || globalThis.onebrowserCanAsk?.() === false) return;
  const { ok, body } = await call("/api/accounts");
  if (ok) {
    section.hidden = !shows(body);
    // The time a Chrome was last there moves on with every look; the page is drawn anew only where words change.
    const words = section.hidden ? "" : JSON.stringify(table(body));
    if (words !== shown && !section.hidden) draw(body);
    shown = words;
    look.disabled = body.looking;
    look.textContent = body.looking ? "Looking. This can take a few minutes." : "Look again now";
  }
  timer = setTimeout(() => void show(), document.hidden ? 4 * AGAIN_MS : ok && body.looking ? 5_000 : AGAIN_MS);
}

look?.addEventListener("click", () => void press(look, "/api/accounts/look", {}));
void show();
globalThis.addEventListener?.("onebrowser:key", () => void show());
