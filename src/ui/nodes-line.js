/**
 * Card OL1: one line at the foot of the owner's pages with the other machines (name, alive or silent since when, and a link to the same page there).
 * `GET /api/nodes` answers the owner's own request only; any other answer (a reader's, the hosted mirror's, no bridge) leaves the line hidden.
 */
import { lineWords } from "./nodes-view.js";

async function show() {
  const line = document.getElementById("nodes-line");
  if (!line || globalThis.frontPageBackend || globalThis.onebrowserCanAsk?.() === false) return;
  try {
    let token = "";
    try {
      token = localStorage.getItem("onebrowser.token") || "";
    } catch {
      /* no storage: the owner's own login carries the request */
    }
    const response = await fetch("/api/nodes", { cache: "no-store", headers: token ? { authorization: `Bearer ${token}` } : {} });
    if (!response.ok) return;
    const parts = lineWords(await response.json(), location);
    if (!parts) return;
    line.replaceChildren();
    parts.forEach((part, index) => {
      if (index) line.append("; ");
      line.append(part.text);
      if (part.href && part.link) {
        line.append(", ");
        const a = document.createElement("a");
        a.href = part.href;
        a.textContent = part.link;
        line.append(a);
      }
    });
    line.hidden = false;
  } catch {
    /* the page works without it */
  }
}

void show();
// A page that waited for a key, or for a one-time code that did not work (sign-in.js).
globalThis.addEventListener?.("onebrowser:key", () => void show());
