/**
 * Card OD1 (24 December 2026): where the owner arranges a page's sources and this machine does not hold the page's job, one plain sentence says so. An order set
 * here is not what the machine that makes the page publishes, and it is replaced by that one's when this machine takes the job over. Words only: the order's route,
 * its restore and its travel are as they were. Pure, so a test can read it. The machine is named as the line at the foot of the page names it, never by an address.
 */

/** A read of the hold's document older than this says nothing of who holds it now. */
export const NOTE_FRESH_MS = 10 * 60_000;

/** The page's job name, as the daemon names it: the front page's is `front-page`, another page's is its own id. */
export const jobOfPage = (id) => (id === "front" ? "front-page" : id);

/**
 * The sentence for `job`, or null: `holds` is `GET /api/holds`. Said only where this machine certainly does not hold the job: the holds are on, the document names another
 * node as holder with its hold still running, this machine neither holds it nor goes on alone with it, and this machine's read of the document is recent. Unknown is nothing.
 */
export function orderNote(holds, job, now = Date.now()) {
  if (!holds || holds.enabled !== true || typeof holds.node !== "string") return null;
  const hold = holds.identities && typeof holds.identities === "object" ? holds.identities[`job-${job}`] : undefined;
  if (!hold || typeof hold !== "object") return null;
  const holder = hold.holder;
  if (typeof holder !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(holder) || holder === holds.node) return null;
  if (hold.held !== false || hold.holdsDocument !== false || hold.goingOnAlone === true) return null;
  const until = typeof hold.holdUntil === "string" ? Date.parse(hold.holdUntil) : Number.NaN;
  if (!(until > now)) return null;
  if (typeof hold.lastReadAgeMs !== "number" || !(hold.lastReadAgeMs >= 0) || hold.lastReadAgeMs > NOTE_FRESH_MS) return null;
  return `The page is made on ${holder} now; an order changed here is replaced when this machine takes over.`;
}

async function show(note, job) {
  try {
    let token = "";
    try {
      token = localStorage.getItem("onebrowser.token") || "";
    } catch {
      /* no storage: the owner's own login carries the request */
    }
    const response = await fetch("/api/holds", { cache: "no-store", headers: token ? { authorization: `Bearer ${token}` } : {} });
    const words = response.ok ? orderNote(await response.json(), job) : null;
    note.textContent = words ?? "";
    note.hidden = words === null;
  } catch {
    note.hidden = true;
  }
}

const box = typeof document === "undefined" ? null : document.getElementById("stack-box");
const note = typeof document === "undefined" ? null : document.getElementById("stack-note");
if (box && note && !globalThis.frontPageBackend) {
  const asked = new URLSearchParams(location.search).get("page") || "";
  const id = ["", "front", "frontpage", "index.html", "front.html"].includes(asked) ? "front" : asked;
  box.addEventListener("toggle", () => {
    if (box.open) void show(note, jobOfPage(id));
  });
}
