/**
 * The overview on the first page: a line for each part with how it stands, and the part itself under its line, closed until pressed. The parts are drawn and
 * shown by their own scripts; this one only closes and opens them, and leaves out a line whose part has nothing to show.
 */
import { accountsWords, computersWords, joiningNow, lacksChrome, needsWords, paymentsWords, secretsWords } from "./overview-view.js";

const $ = (id) => document.getElementById(id);
const AGAIN_MS = 60_000;
/** Asking for these reads the other computers' shared notes or adds up every plan, so once in a while is enough. */
const SELDOM_MS = 15 * 60_000;
const parts = [...document.querySelectorAll("#overview .part[data-part]")].map((item) => ({ item, line: item.querySelector(".part-line"), sections: [...item.querySelectorAll(":scope > section")] }));

function open(part, yes) {
  part.item.toggleAttribute("data-closed", !yes);
  part.line.setAttribute("aria-expanded", String(yes));
}

function fit() {
  for (const { item, sections } of parts) {
    const none = sections.every((one) => one.hidden);
    // Only on a change: writing it anew would wake the observer that called this.
    if (item.hidden !== none) item.hidden = none;
  }
  needs();
}

/** An address that names a section, as the Keys page's link to the phone does, finds it open. */
function named() {
  const section = /^#[a-z-]+-section$/.test(location.hash) ? $(location.hash.slice(1)) : null;
  const part = parts.find(({ sections }) => sections.includes(section));
  if (!part) return;
  open(part, true);
  section.scrollIntoView?.();
}

function say(id, words) {
  const line = $(`part-${id}`);
  if (!line || !words) return;
  if (line.textContent !== words.text) line.textContent = words.text;
  if (words.tone) line.dataset.tone = words.tone;
  else delete line.dataset.tone;
  if (id !== "needs") needs();
}

/** What stands above is counted as it is shown, so the line and the cards can't differ. */
function needs() {
  const above = ["seats-claim", "attention-section", "accounts-section"].map($).filter((card) => card && !card.hidden);
  const lines = above.reduce((n, card) => n + (card.querySelector(".rows")?.children.length ?? 1), 0);
  const marked = [...document.querySelectorAll('#overview .part-state[data-tone="warn"]:not(#part-needs)')].map((state) => state.parentElement).filter((line) => !line.hidden && !line.parentElement.hidden);
  say("needs", needsWords(lines, marked.map((line) => line.querySelector(".part-name").textContent)));
}

async function get(path) {
  let token = "";
  try {
    token = localStorage.getItem("onebrowser.token") || "";
  } catch {
    /* no storage: the owner's own login carries the request */
  }
  try {
    const response = await fetch(path, { cache: "no-store", headers: token ? { authorization: `Bearer ${token}` } : {} });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

let timer = null;
let seldom = -Infinity;
let joining = false;
async function show() {
  clearTimeout(timer);
  if (globalThis.onebrowserCanAsk?.() === false) return;
  const rare = performance.now() - seldom >= SELDOM_MS && !document.hidden;
  if (rare) seldom = performance.now();
  const page = (id, path) => (rare && $(id) && !$(id).hidden ? get(path) : null);
  await Promise.all([
    Promise.all([get("/api/accounts"), get("/api/places")]).then(([accounts, places]) => {
      say("accounts", accountsWords(accounts, places));
      $("part-chrome").hidden = !lacksChrome(accounts);
    }),
    Promise.all([get("/api/nodes"), get("/api/joining")]).then(([nodes, body]) => {
      say("computers", computersWords(nodes, body));
      const now = joiningNow(body);
      if (now && !joining) for (const part of parts) if (part.item.dataset.part === "computers") open(part, true);
      joining = now;
    }),
    page("link-payments", "/api/payments/overview")?.then((body) => say("payments", paymentsWords(body))),
    page("link-keys", "/api/node-keys")?.then((body) => say("secrets", secretsWords(body))),
  ]);
  timer = setTimeout(() => void show(), document.hidden ? 4 * AGAIN_MS : AGAIN_MS);
}

for (const part of parts) {
  open(part, false);
  part.line.addEventListener("click", () => open(part, part.item.hasAttribute("data-closed")));
}
new MutationObserver(fit).observe(document.querySelector("main"), { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
fit();
named();
addEventListener("hashchange", named);
void show();
addEventListener("onebrowser:key", () => void show());
