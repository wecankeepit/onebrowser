/**
 * The recorder of a visit, on the first address only (docs/new-users-cloud.md). visit.js, beside it, watches the screen; this file decides
 * whether it runs at all, and when anything leaves the page. It never runs unless whoever publishes the page switched it on.
 *
 * Nothing is sent while the visitor is on the page: each part is held here until the page is left or put behind another, so that one
 * press on "Don't record" throws away all of it.
 */
import { visitRecorder, visitWatch } from "./visit.js";

/** Where a visit is sent: the first address's own host, which passes it to the one function behind it. */
export const TO = "/visit";
/** Kept in this browser once "Don't record" was pressed. */
export const KEY = "onebrowser-no-recording";

const askedNotTo = (win) => win.navigator.globalPrivacyControl === true || [win.navigator.doNotTrack, win.doNotTrack].some((said) => said === "1" || said === "yes");
const declined = (win) => {
  try {
    return win.localStorage.getItem(KEY) !== null;
  } catch {
    return false; // A browser that keeps nothing: the press then holds while the page is open.
  }
};

/** Starts, or doesn't. `data.recording` says which, for the page's sentence: "on", "off" (declined) or "asked" (the browser asked). */
export function startRecording({ data, win = window, post = (body) => win.fetch(TO, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body }) }) {
  if (askedNotTo(win)) data.recording = "asked";
  else if (declined(win)) data.recording = "off";
  else data.recording = "on";
  let held = [];
  if (data.recording === "on") {
    const visit = visitRecorder((part) => {
      if (data.recording === "on") held.push(part);
    });
    visitWatch((message) => {
      if (data.recording === "on") visit.take("page", message);
    }, { words: "public" });
    const leave = () => {
      for (const part of held.splice(0)) Promise.resolve(post(JSON.stringify({ visit: part }))).catch(() => {});
    };
    // After visit.js's own listeners for the same two events, which hand over the last part first.
    win.document.addEventListener("visibilitychange", () => {
      if (win.document.visibilityState === "hidden") leave();
    });
    win.addEventListener("pagehide", leave);
  }
  return {
    do(action) {
      if (action !== "noRecord") return;
      data.recording = "off";
      held = [];
      try {
        win.localStorage.setItem(KEY, "1");
      } catch {
        // Nothing to keep it in: it holds until the page is closed.
      }
    },
  };
}
