/**
 * M40: the hosted twin of bmoreTGIF's page, the mirror's second tab: the
 * daemon's own page script (src/ui/bmoretgif.js, copied in at deploy)
 * reading Firestore instead of the daemon, through
 * `globalThis.bmoretgifBackend` and `globalThis.bmoretgifPicture`. What the
 * documents mean is bmoretgif-state.js's; this is the sign-in and the reads.
 *
 * **Who may read.** The front page's mirror's rule (hosting/mirror.js): a
 * Google sign-in, then Firestore's rules, the account on `allowlist/emails`.
 * Nothing is shown until a read of `bmoretgif/meta` has succeeded.
 *
 * **What it cannot do.** Publish, make a preview, or list and promote
 * drafts: those are the tailnet page's. It shows the newest preview's pages
 * (plan 316f530), which firestore.rules let only an owner read. Its one write is a run asked for (plans 289b728, d4ec37c):
 * a `bmoretgifRequests` document, which firestore.rules let only an owner
 * create; the daemon starts the run and writes its status back, shown here.
 * The run panel is shown only to an account that may read those requests. Its other write is the Make tab's
 * sources (fc6c544): `bmoretgif/sourcesRequest`, set whole, which the daemon applies or refuses and says so there.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { addDoc, collection, doc, getDoc, getDocs, getFirestore, limit, onSnapshot, query, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { fridayToShow, hasPicture, pictureUrl, previewFrom, previewPageUrl, requestSaid, runRequestFrom, sourcesRequestFrom, sourcesSaid, stateFrom } from "./bmoretgif-state.js";

const gate = {
  panel: document.getElementById("gate"),
  text: document.getElementById("gate-text"),
  signIn: document.getElementById("sign-in"),
  account: document.getElementById("account"),
  who: document.getElementById("account-who"),
  published: document.getElementById("account-published"),
  signOut: document.getElementById("sign-out"),
};

/** The page script's calls wait here until an account on the list is signed in. */
let admit;
const admitted = new Promise((resolve) => (admit = resolve));
globalThis.bmoretgifBackend = async (path, method = "GET", body = undefined) => answer(await admitted, path, method, body);
/** A run request's status as the daemon writes it, said as it changes; the unsubscribe. */
globalThis.bmoretgifWatchRequest = (id, said) =>
  onSnapshot(
    doc(db, "bmoretgifRequests", id),
    (snapshot) => said(requestSaid(snapshot.data())),
    (error) => said(`Its status cannot be read: ${error.code || error.message}`),
  );
/** The sources' request as the daemon answers it (`bmoretgif/sourcesRequest`), said as it changes; one watch at a time. */
let unwatchSources = null;
globalThis.bmoretgifWatchSources = (said) => {
  unwatchSources?.();
  unwatchSources = onSnapshot(
    doc(db, "bmoretgif", "sourcesRequest"),
    (snapshot) => {
      const answer = sourcesSaid(snapshot.data());
      said(answer.said, answer.refused);
    },
    (error) => said(`Its status cannot be read: ${error.code || error.message}`, false),
  );
};
globalThis.bmoretgifPicture = async (friday, id) => picture(await admitted, friday, id);
globalThis.bmoretgifPreviewPage = async (friday, k) => previewPage(await admitted, friday, k);

function show(state, text) {
  document.body.dataset.gate = state;
  gate.panel.hidden = state === "in";
  gate.account.hidden = state !== "in";
  gate.text.textContent = text;
  gate.signIn.hidden = state !== "out";
}

/** The web app's config, as the front page's mirror finds it. */
async function config() {
  if (globalThis.FIREBASE_CONFIG) return globalThis.FIREBASE_CONFIG;
  const response = await fetch("/__/firebase/init.json", { cache: "no-store" });
  if (!response.ok) throw new Error(`no Firebase config here (${response.status})`);
  return response.json();
}

let db;
let auth;
let meta = null;
/** Each weekend's document, read once: the page polls only while an assembly runs, which never happens here. */
const weekends = new Map();

async function start() {
  show("loading", "Loading…");
  let options;
  try {
    options = await config();
  } catch (error) {
    show("error", `This page cannot reach its Firebase project: ${error.message}`);
    return;
  }
  const onHosting = /\.(web\.app|firebaseapp\.com)$/.test(location.hostname);
  const app = initializeApp({ ...options, authDomain: onHosting ? location.hostname : options.authDomain });
  auth = getAuth(app);
  db = getFirestore(app);

  gate.signIn.addEventListener("click", signIn);
  gate.signOut.addEventListener("click", async () => {
    await signOut(auth);
    location.reload();
  });
  getRedirectResult(auth).catch((error) => show("out", `Sign-in did not finish: ${error.code || error.message}`));

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      show("out", "Sign in with the Google account this page was opened to.");
      return;
    }
    show("loading", `Signed in as ${user.email}. Checking this account…`);
    try {
      const snapshot = await getDoc(doc(db, "bmoretgif", "meta"));
      if (!snapshot.exists()) {
        show("error", "No weekend has been published yet.");
        return;
      }
      meta = snapshot.data();
      gate.who.textContent = user.email;
      gate.published.textContent = meta.publishedAt ? `copied from the daemon ${new Date(meta.publishedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "";
      // An owner may read the run requests (firestore.rules); a reader may not, and is shown no run panel.
      try {
        await getDocs(query(collection(db, "bmoretgifRequests"), limit(1)));
        globalThis.bmoretgifCanRequest = true;
      } catch {
        globalThis.bmoretgifCanRequest = false;
      }
      show("in", "");
      admit(user);
    } catch (error) {
      if (error.code === "permission-denied") {
        show("denied", `${user.email} is not on this page's list.`);
        gate.account.hidden = false;
        gate.who.textContent = user.email;
        return;
      }
      show("error", `Could not read the page: ${error.code || error.message}`);
    }
  });
}

async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await signInWithPopup(auth, provider);
  } catch (error) {
    const noPopup = ["auth/popup-blocked", "auth/operation-not-supported-in-this-environment", "auth/web-storage-unsupported"];
    if (noPopup.includes(error.code)) {
      await signInWithRedirect(auth, provider);
      return;
    }
    if (error.code === "auth/popup-closed-by-user" || error.code === "auth/cancelled-popup-request") return;
    show("out", `Sign-in did not finish: ${error.code || error.message}`);
  }
}

function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A weekend's document: the one asked for (the header's choice, else the address's `?friday=`) when the copy holds it. */
async function weekendDoc(search = location.search) {
  const friday = fridayToShow(search, meta);
  if (!friday) return null;
  if (!weekends.has(friday)) {
    const snapshot = await getDoc(doc(db, "bmoretgif", friday));
    weekends.set(friday, snapshot.exists() ? snapshot.data() : null);
  }
  return weekends.get(friday);
}

async function answer(user, path, method, body) {
  const url = new URL(path, location.origin);
  // A run asked for: a request the daemon answers (requests.ts).
  if (method === "POST" && url.pathname === "/api/bmoretgif/assemble") {
    try {
      const made = await addDoc(collection(db, "bmoretgifRequests"), runRequestFrom(body ?? {}, user.uid, serverTimestamp()));
      return reply(202, { started: false, request: made.id });
    } catch (error) {
      if (error.code === "permission-denied") return reply(403, { error: "forbidden", message: "starting a run is for the owner only" });
      return reply(503, { error: "not_written", message: error.code || error.message });
    }
  }
  // The Make tab's sources saved (fc6c544): the request written whole, which the daemon applies or refuses.
  if (method === "PUT" && url.pathname === "/api/bmoretgif/sources/order") {
    try {
      await setDoc(doc(db, "bmoretgif", "sourcesRequest"), sourcesRequestFrom(body ?? {}, user.uid, serverTimestamp()));
      return reply(202, { request: "sourcesRequest" });
    } catch (error) {
      if (error.code === "permission-denied") return reply(403, { error: "forbidden", message: "saving the sources is for the owner only" });
      return reply(503, { error: "not_written", message: error.code || error.message });
    }
  }
  if (method === "GET" && url.pathname === "/api/bmoretgif") {
    const data = await weekendDoc(url.search || location.search);
    if (!data) return reply(200, stateFrom(meta, null, meta?.fridays ?? []));
    return reply(200, stateFrom(meta, data, meta?.fridays ?? []));
  }
  // Publish's preview (plan 316f530), from the weekend's document; its pages through bmoretgifPreviewPage.
  const previewOf = /^\/api\/bmoretgif\/(\d{4}-\d{2}-\d{2})\/preview$/.exec(url.pathname);
  if (method === "GET" && previewOf) {
    const made = previewFrom(await weekendDoc(`?friday=${previewOf[1]}`));
    return made && made.friday === previewOf[1] ? reply(200, made) : reply(404, { error: "no_preview", message: `no preview of ${previewOf[1]} has been copied here` });
  }
  // Nothing is published, nor a draft listed or promoted, here: those are the tailnet page's.
  return reply(404, { error: "not_here", message: "the hosted copy shows the issue and asks for runs; publish and promote from the tailnet page" });
}

async function picture(_user, friday, id) {
  const data = await weekendDoc(`?friday=${friday}`);
  if (!data || data.friday !== friday || !hasPicture(data, id)) return null;
  const snapshot = await getDoc(doc(db, "bmoretgif", friday, "pictures", id));
  return snapshot.exists() ? pictureUrl(snapshot.data()) : null;
}

async function previewPage(_user, friday, k) {
  const made = previewFrom(await weekendDoc(`?friday=${friday}`));
  if (!made || made.friday !== friday || !Number.isInteger(k) || k < 1 || k > made.preview.pages) return null;
  const snapshot = await getDoc(doc(db, "bmoretgif", friday, "preview", String(k)));
  return snapshot.exists() ? previewPageUrl(snapshot.data(), made.preview.n) : null;
}

void start();
