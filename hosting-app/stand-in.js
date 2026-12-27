/**
 * Card NU4, NU5: a stand-in for sign-in and cloud. No Firebase and no network: all of it lives in this page's memory, carried from one
 * half of the page to the other in the tab's own storage. The real one gives the same methods over the documents in
 * docs/new-users-cloud.md. `events` are what the computer and the clock would do by themselves; the page shows them as stand-in buttons.
 */
import { HEARD_MS } from "./screens.js";

const MINUTE = 60_000;
export const PERSON = { email: "anna@example.com" };
export const CODE = "7KQ4M2XDAB";
export const NAME = "Anna's MacBook";
export const PROGRAM = "Antigravity";
export const WORD = "otter";
export const QUESTION = "When is high tide in Annapolis tomorrow?";
export const ANSWER = {
  answer: "This is a made-up answer from the stand-in.\n\nHigh tide would be given here, with where it was read.",
  links: [{ url: "https://example.org/tides", title: "Tide table (example)" }],
  by: PROGRAM,
  complete: true,
};
const NEXT = { text: "Install Antigravity on this computer and sign in to it.", link: "https://example.org/get" };
export const EXAMPLE_SOURCE = "https://example.org/source";
const KEPT = "onebrowser-stand-in";

/** What each address shows: `?state=<name>`, and `&system=` for the system the page is opened on. */
export const STATES = [
  "old-browser",
  "signed-out",
  "add-computer",
  "no-download",
  "open-there",
  "install",
  "code",
  "nothing-heard",
  "word",
  "word-late",
  "not-added",
  "code-expired",
  "new-browser",
  "connected",
  "asking",
  "answer",
  "no-answer",
  "asleep",
  "no-program",
  "computers",
  "remove",
  "remove-browser",
  "delete",
];

export function preset(state, system, now) {
  const data = { user: PERSON, system, downloadedAt: null, join: null, computers: [], browsers: [], question: null, source: EXAMPLE_SOURCE, front: "./front.html" };
  const ui = { page: "home", removing: null, system: null, draft: "", copied: false };
  const join = (since = now) => ({ code: CODE, startedAt: since, expiresAt: since + 10 * MINUTE, answer: null });
  const computer = (over = {}) => ({ name: NAME, system: "mac", lastSeen: now, there: "yes", ready: PROGRAM, next: null, known: true, ...over });
  const asked = (over) => ({ computer: 0, text: QUESTION, status: "open", ...over });
  const has = (over, question = null) => {
    data.computers = [computer(over)];
    data.question = question;
  };

  if (state === "signed-out") data.user = null;
  else if (state === "old-browser") Object.assign(data, { user: null, canSeal: false });
  else if (state === "no-download") data.system = system === "mac" || system === "phone" ? "windows" : system;
  else if (state === "open-there") data.system = "phone";
  else if (state === "add-computer") data.system = "mac";
  else if (state === "install") data.downloadedAt = now;
  else if (state === "code") data.join = join();
  else if (state === "nothing-heard") data.join = join(now - HEARD_MS);
  else if (state === "word") data.join = { ...join(), ask: { name: NAME, word: WORD, until: now + 10 * MINUTE } };
  else if (state === "word-late") {
    has({ id: "made-up" });
    data.join = { ...join(now - 10 * MINUTE), ask: { id: "made-up", name: NAME, word: WORD, until: now - 1 } };
  } else if (state === "not-added") data.join = { ...join(), answer: "no" };
  else if (state === "code-expired") data.join = join(now - 10 * MINUTE);
  else if (state === "new-browser") has({ known: false, name: null });
  else if (state === "connected") has();
  else if (state === "asking") has({}, asked());
  else if (state === "answer") has({}, asked({ status: "done", ...ANSWER }));
  else if (state === "no-answer") has({}, asked({ status: "error", failure: "failed", message: "The program stopped before it finished." }));
  else if (state === "asleep") has({ lastSeen: now - 12 * MINUTE, there: "no", sleeping: true });
  else if (state === "no-program") has({ ready: null, next: NEXT });
  else if (state === "computers" || state === "remove" || state === "remove-browser") {
    has();
    data.browsers = [
      { id: "b1", name: "Safari on iPhone", added: now - 9 * 1_440 * MINUTE, asked: now - 1_440 * MINUTE, mine: true },
      { id: "b2", name: "Chrome on Android", added: now - 2 * 1_440 * MINUTE, asked: null, mine: false },
    ];
    ui.page = "computers";
    if (state === "remove") ui.removing = 0;
    if (state === "remove-browser") ui.removingBrowser = 1;
  } else if (state === "delete") {
    has();
    ui.page = "delete";
  }
  return { data, ui };
}

/**
 * The stand-in cloud. `later(fn)` runs what a computer would do a moment after; `clock` is the real time; `storage` keeps what is shown
 * across the two halves' pages. With no `state` named, what was kept is shown, else the signed-out page.
 */
export function standIn({ state = null, system = "mac", clock = () => Date.now(), later = (fn) => setTimeout(fn, 1500), storage = null } = {}) {
  const held = !state && storage ? JSON.parse(storage.getItem(KEPT) ?? "null") : null;
  let ahead = held?.ahead ?? 0;
  const now = () => clock() + ahead;
  const { data, ui } = held ?? preset(state ?? "signed-out", system, now());
  const listeners = new Set();
  const keep = () => storage?.setItem(KEPT, JSON.stringify({ data, ui, ahead }));
  const changed = () => {
    keep();
    listeners.forEach((fn) => fn());
  };
  const awake = () => data.computers.filter((c) => !c.sleeping);
  const seen = () => awake().forEach((c) => (c.lastSeen = now()));

  const newCode = () => {
    data.join = { code: CODE, startedAt: now(), expiresAt: now() + 10 * MINUTE, answer: null };
    ui.page = "home";
  };
  /** The code was typed on the computer and yes was said there; the page then asks about the word. */
  const accept = () => {
    if (!data.join || data.join.answer || data.join.ask || now() >= data.join.expiresAt) return;
    data.join = { ...data.join, ask: { name: NAME, word: WORD, until: now() + 10 * MINUTE } };
    ui.page = "home";
  };
  /** The person says the computer shows the word. A computer this account has is only let this browser in. */
  const added = () => {
    if (!data.join?.ask) return;
    const has = data.computers[0];
    if (has) Object.assign(has, { known: true, name: NAME });
    else data.computers.push({ name: NAME, system: "mac", lastSeen: now(), there: "yes", ready: PROGRAM, next: null, known: true });
    data.join = null;
    data.downloadedAt = null;
    ui.page = "home";
  };
  const answer = () => {
    const question = data.question;
    const computer = data.computers[question?.computer];
    if (!question || !computer || computer.sleeping || question.status !== "open") return;
    if (!computer.ready) Object.assign(question, { status: "error", failure: "nobody_ready", next: computer.next ?? NEXT });
    else Object.assign(question, { status: "done", ...ANSWER, by: computer.ready });
    changed();
  };
  const send = (text) => {
    data.question = { computer: 0, text, status: "open" };
    later(answer);
  };
  const forget = () => {
    data.question = null;
  };

  const actions = {
    signIn: () => {
      data.user = PERSON;
      ui.deleted = false;
      ui.page = "home";
    },
    signOut: () => {
      data.user = null;
      ui.page = "home";
    },
    deleteAll: () => {
      Object.assign(data, { user: null, computers: [], question: null, join: null, downloadedAt: null });
      Object.assign(ui, { page: "home", removing: null, draft: "", asked: false, deleted: true });
    },
    download: () => (data.downloadedAt = now()),
    newCode,
    stopCode: () => (data.join = null),
    sameWord: added,
    otherWord: () => data.join?.ask && (data.join = { code: CODE, startedAt: data.join.startedAt, expiresAt: data.join.expiresAt, answer: "word" }),
    ask: ({ text }) => send(text),
    retry: () => data.question && send(data.question.text),
    cancel: forget,
    clear: () => {
      forget();
      ui.draft = "";
    },
    checkAgain: () => {
      forget();
      const computer = data.computers[0];
      if (computer && !computer.sleeping) Object.assign(computer, { ready: PROGRAM, next: null, there: "yes", lastSeen: now() });
    },
    confirmRemoveBrowser: () => {
      data.browsers.splice(ui.removingBrowser, 1);
      ui.removingBrowser = null;
    },
    confirmRemove: () => {
      data.computers.splice(ui.removing, 1);
      data.question = null;
      ui.removing = null;
      if (data.computers.length === 0) {
        ui.page = "home";
        data.downloadedAt = null;
      }
    },
  };

  const events = {
    "The computer takes the code": accept,
    "The computer says no": () => data.join && (data.join.answer = "no"),
    "5 minutes pass": () => {
      ahead += 5 * MINUTE;
      seen();
    },
    "10 minutes pass": () => {
      ahead += 10 * MINUTE;
      seen();
    },
    "The computer sleeps": () => data.computers.forEach((c) => Object.assign(c, { sleeping: true, there: "no", lastSeen: now() - 12 * MINUTE })),
    "The computer wakes": () => {
      data.computers.forEach((c) => Object.assign(c, { sleeping: false, there: "yes", lastSeen: now() }));
      later(answer);
    },
    "The program answers": answer,
    "No program is ready": () => {
      forget();
      data.computers.forEach((c) => Object.assign(c, { ready: null, next: NEXT }));
    },
    "The question fails": () => data.question && Object.assign(data.question, { status: "error", failure: "failed", message: "The program stopped before it finished." }),
  };

  // A question left open by the page before this one is still answered.
  if (data.question?.status === "open") later(answer);

  return {
    data,
    ui,
    now,
    keep,
    events: Object.keys(events),
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    /** One of the page's presses; an unknown one does nothing. */
    do(action, detail) {
      actions[action]?.(detail ?? {});
      changed();
    },
    happen(name) {
      events[name]?.();
      changed();
    },
    tick: () => {
      seen();
      changed();
    },
  };
}
