/**
 * M34's hosted mirror of the front page: the daemon's own page script
 * (src/ui/front.js, copied in at deploy) reading Firestore instead of the
 * daemon. front.js asks for the paths it always asks for; this module answers
 * them from the documents the daemon publishes (src/front-page/publish.ts),
 * through `globalThis.frontPageBackend`.
 *
 * **Who may read.** A Google sign-in, then Firestore's rules: the account's
 * email must be on `allowlist/emails`. The page shows nothing until a read of
 * `frontPage/meta` has succeeded, so an account not on the list sees only the
 * sign-in panel saying so.
 *
 * **What it cannot do.** Read anything again: there is no Refresh, the run is
 * the daemon's. What it keeps for the reader is theirs alone, in
 * `readers/{uid}`: their visits, for "compared to my last visit", and their
 * order for the sources.
 *
 * **Its pages** (plan 6ad784c): /frontpage and each other page the daemon
 * publishes (/localnews), the same page script; which documents a route reads
 * is hosting/pages.js's.
 *
 * Sign-in is a popup, and a redirect where a popup is not to be had (Android
 * Chrome can refuse one). The auth domain is the page's own host when the page
 * is on Firebase Hosting, so the redirect does not cross to a third-party
 * origin the browser partitions.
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
import { collection, doc, getDoc, getDocs, getFirestore, setDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { compared, openingDay, recordLoad } from "./compare.js";
import { placesOf, routeOf } from "./pages.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const gate = {
  panel: document.getElementById("gate"),
  text: document.getElementById("gate-text"),
  signIn: document.getElementById("sign-in"),
  account: document.getElementById("account"),
  who: document.getElementById("account-who"),
  published: document.getElementById("account-published"),
  signOut: document.getElementById("sign-out"),
};

/** front.js's calls wait here until an account on the list is signed in. */
let admit;
const admitted = new Promise((resolve) => (admit = resolve));
globalThis.frontPageBackend = async (path, method = "GET", body = undefined) => answer(await admitted, path, method, body);

function show(state, text) {
  document.body.dataset.gate = state;
  gate.panel.hidden = state === "in";
  gate.account.hidden = state !== "in";
  gate.text.textContent = text;
  gate.signIn.hidden = state !== "out";
}

/**
 * The web app's config: Firebase Hosting serves it at /__/firebase/init.json
 * for the project's web app; `globalThis.FIREBASE_CONFIG` overrides it, for a
 * page served from anywhere else.
 */
async function config() {
  if (globalThis.FIREBASE_CONFIG) return globalThis.FIREBASE_CONFIG;
  const response = await fetch("/__/firebase/init.json", { cache: "no-store" });
  if (!response.ok) throw new Error(`no Firebase config here (${response.status})`);
  return response.json();
}

let db;
let auth;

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
      // The rules answer: an account not on the list cannot read even the page's order.
      const meta = await getDoc(doc(db, "frontPage", "meta"));
      if (!meta.exists()) {
        show("error", "Nothing has been published yet.");
        return;
      }
      gate.who.textContent = user.email;
      gate.published.textContent = publishedLine(meta.data());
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

function publishedLine(meta) {
  if (!meta.publishedAt) return "";
  const at = new Date(meta.publishedAt);
  return `copied from the daemon ${at.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
}

/* ---------- the daemon's paths, answered from Firestore ---------- */

function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function answer(user, path, method, body) {
  const url = new URL(path, location.origin);
  const route = routeOf(url.pathname);
  const notHere = reply(404, { error: "not_here", message: "the hosted copy answers only a page, its calendar and its order" });
  if (!route) return notHere;
  const places = placesOf(route.page);
  // A page the daemon has not published here is none: front.js shows the front page instead.
  if (route.page !== "front" && !(await getDoc(doc(db, ...places.meta))).exists()) return reply(404, { error: "not_found", message: `there is no page "${route.page}"` });
  if (method === "GET" && route.part === "") return front(user, url.searchParams, places);
  if (method === "GET" && route.part === "calendar") return reply(200, await calendarFor(places));
  if (method === "PUT" && route.part === "order") return order(user, body, places);
  // Nothing runs here: the page is a copy of what the daemon read.
  if (method === "GET" && route.part === "status") return reply(200, { running: false, sources: [] });
  return notHere;
}

async function calendarFor(places) {
  const snapshot = await getDoc(doc(db, ...places.calendar));
  const calendar = snapshot.exists() ? snapshot.data() : { from: null, to: null, today: null, days: [] };
  const meta = (await getDoc(doc(db, ...places.meta))).data() ?? {};
  // Its "today" is the day the page opens on, so the calendar's last day is one it can open.
  return { from: calendar.from, to: calendar.to, today: openingDay(meta.today ?? calendar.today, calendar.days ?? []), days: calendar.days ?? [] };
}

async function front(user, query, places) {
  const meta = (await getDoc(doc(db, ...places.meta))).data();
  const calendar = await calendarFor(places);
  const today = calendar.today;
  const asked = query.get("day");
  if (asked !== null && (!DAY.test(asked) || asked > today)) {
    return reply(400, { error: "bad_request", message: `"day" must be a date, YYYY-MM-DD, no later than ${today}` });
  }
  const shown = asked ?? today;
  const compare = query.get("compare") ?? "yesterday";
  if (!(compare === "yesterday" || compare === "last-visit" || (DAY.test(compare) && compare < shown))) {
    return reply(400, { error: "bad_request", message: `"compare" is yesterday, last-visit, or a date before ${shown}` });
  }

  // The reader's visits: a load of today's page records one, a day view does not.
  const readerRef = doc(db, ...places.reader(user.uid));
  const reader = (await getDoc(readerRef)).data() ?? null;
  let lastVisit = reader?.previousVisitAt ?? null;
  if (shown === today) {
    const visit = recordLoad(reader, new Date().toISOString());
    lastVisit = visit.previousVisitAt;
    await setDoc(readerRef, visit.row, { merge: true });
  }
  const reference = compare === "yesterday" ? { kind: "yesterday" } : compare === "last-visit" ? { kind: "last-visit", at: lastVisit } : { kind: "date", day: compare };

  const published = new Map();
  for (const snapshot of (await getDocs(collection(db, ...places.sources(shown)))).docs) {
    const data = snapshot.data();
    published.set(data.source, { page: JSON.parse(data.page), firstSeen: JSON.parse(data.firstSeen || "{}") });
  }
  const ids = ordered(meta.order ?? [], reader?.order ?? []).filter((id) => published.has(id));
  const sources = await Promise.all(
    ids.map(async (id) => {
      const { page, firstSeen } = published.get(id);
      if (reference.kind !== "date") return compared(page, reference, { firstSeen });
      const index = await getDoc(doc(db, ...places.index(id, reference.day)));
      return compared(page, reference, { index: index.exists() ? index.data() : null });
    }),
  );
  return reply(200, {
    day: shown,
    today,
    readOnly: shown !== today,
    reference,
    nextRunAt: meta.nextRunAt ?? null,
    enabled: true,
    running: false,
    // The switch between the daemon's pages, as the daemon lists them.
    pages: Array.isArray(meta.pages) ? meta.pages : [],
    ...(shown === today && typeof meta.sorting === "string" ? { sorting: { lines: [meta.sorting], link: null } } : {}),
    sources,
  });
}

/** The daemon's order, with the reader's own in front of it: the ids they named, then the rest as published. */
function ordered(published, mine) {
  const known = new Set(published);
  const first = mine.filter((id) => known.has(id));
  return [...first, ...published.filter((id) => !first.includes(id))];
}

async function order(user, body, places) {
  const known = new Set(((await getDoc(doc(db, ...places.meta))).data() ?? {}).order ?? []);
  const asked = body && body.order;
  if (!Array.isArray(asked) || !asked.every((id) => typeof id === "string" && known.has(id)) || new Set(asked).size !== asked.length) {
    return reply(400, { error: "bad_request", message: `"order" must list sources, each once, from ${[...known].join(", ")}` });
  }
  // The reader's own: it orders their copy, never the daemon's page.
  await setDoc(doc(db, ...places.reader(user.uid)), { order: asked }, { merge: true });
  return reply(200, { order: ordered([...known], asked) });
}

void start();
