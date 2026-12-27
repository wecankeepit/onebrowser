/**
 * Card NU3b: the setup opens this page at #code=… (docs/api.md, "a one-time code"). The code is taken out of the address first, traded for the key the
 * dialog would otherwise ask for, and kept the same way. If it does not work, nothing changes: the dialog asks as before.
 */
const TOKEN_KEY = "onebrowser.token";

/** Addresses of this computer itself: no sign-in by Tailscale arrives at them, so without a key a call from the page can only be refused. */
const HERE = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** False where a call could only be refused, and would be listed among the events as if a stranger had knocked. */
export function canAsk(win) {
  if (win.onebrowserSigningIn || win.onebrowserLeaving) return false;
  let held = "";
  try {
    held = win.localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    // no storage: nothing is held
  }
  return held !== "" || !HERE.has(win.location.hostname);
}

/** True when the page is now signed in and should load afresh. */
export async function signInFromHash(win) {
  const { hash, pathname, search } = win.location;
  if (!hash.startsWith("#code=")) return false;
  win.history.replaceState(null, "", pathname + search);
  const code = hash.slice("#code=".length);
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(code)) return false;
  try {
    const response = await win.fetch("/api/sign-in/redeem", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    if (!response.ok) return false;
    const { token } = await response.json();
    if (typeof token !== "string" || !token) return false;
    win.localStorage.setItem(TOKEN_KEY, token);
    return true;
  } catch {
    return false;
  }
}

/**
 * While the address holds a code, the code is traded first and the page's other modules hold still, whatever key is stored. A code that works replaces the
 * stored key; after one that doesn't, the modules that waited look again with the key held before.
 */
export async function tradeCode(win) {
  // A page that is being left (loopback.js) keeps its code for the address it goes to.
  if (win.onebrowserLeaving || !win.location.hash.startsWith("#code=")) return;
  win.onebrowserSigningIn = true;
  if (await signInFromHash(win)) return win.location.reload();
  win.onebrowserSigningIn = false;
  win.dispatchEvent(new win.Event("onebrowser:key"));
}

if (typeof window !== "undefined" && window.document) {
  window.onebrowserCanAsk = () => canAsk(window);
  // A code can also arrive in a tab that is already open, where only the part after # changes.
  window.addEventListener("hashchange", () => void tradeCode(window));
  void tradeCode(window);
}
