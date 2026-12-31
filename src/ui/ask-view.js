/** Card NU1: the question box's words, apart from the page so they can be tested. No program's internal name, code or state reaches a person from here. */
const STATE_WORDS = {
  ready: "ready",
  signed_out: "not signed in",
  limit: "allowance used up",
  busy: "busy",
  no_model: "no model chosen",
  missing: "not installed",
  not_working: "doesn't start",
  no_search: "may not search the web yet",
  checking: "being checked after an update",
  new_tools: "waits for a newer onebrowser",
  own_file: "would add your own instructions file",
  unproven: "can't be kept from your files yet",
  off: "not switched on",
};

/** The line under the box: who would answer, or which programs were looked for. */
export function whoWords(status) {
  const out = (status.not_asked ?? []).map((p) => ` ${p.name} isn't asked: ${p.why}.`).join("");
  const site = status.in_chrome?.sites.find((s) => s.name === status.ready && s.state === "ready");
  if (site) return `${site.name} answers, in a tab of this computer's Chrome.`;
  // Nobody is ready and a site is turned on: what stands beside it says why, and no list of programs is needed.
  if (!status.ready && status.in_chrome?.sites.some((s) => s.state !== "off")) return "";
  if (status.ready) {
    const note = status.looked.find((l) => l.name === status.ready)?.note;
    return `${status.ready} answers, on this computer.${note ? ` ${note}` : ""}${status.looked.filter((l) => l.why).map((l) => ` ${l.name} isn't asked: ${l.why}.`).join("")}${status.looked.filter((l) => l.again).map((l) => ` ${l.name} needs you to sign in again.`).join("")}${out}`;
  }
  return `No program on this computer can answer yet. Looked for: ${status.looked.map((l) => `${l.name} (${l.again ? "needs you to sign in again" : (STATE_WORDS[l.state] ?? "not ready")})`).join(", ")}.${out}`;
}

/** The button of the next step, and what is said of the one that was pressed. */
export function pressWords(press, setUp) {
  const mine = setUp?.program === press.program && setUp?.kind === press.kind ? setUp.state : null;
  const install = press.kind === "install";
  const button = install ? `Install ${press.name}` : `Sign in to ${press.name}`;
  if (mine === "running") return install ? { button: "Installing…", busy: true, say: `${press.name} is being installed. This can take a few minutes; leave this page open.` } : { button: "Open the sign-in page again", busy: false, say: "Finish signing in on the page that opened in your browser, then come back here." };
  if (mine === "failed") return { button, busy: false, say: `That didn't finish. Press again, or type it yourself as shown below.` };
  if (mine === "done") return { button, busy: false, say: install ? "Its installer finished, and the program isn't found yet. Wait a moment, or press again." : "The sign-in page is done; checking." };
  return { button, busy: false, say: "" };
}

const SITE_WORDS = {
  ready: "is used from this computer's Chrome.",
  away: "can't be asked now: Chrome is closed, or onebrowser isn't in it.",
  signed_out: "asks you to sign in. Sign in there, then ask again.",
  other_account: "is signed in to another account than before. If that one is yours too, press \"This is my account\" under \"Accounts in Chrome\" on onebrowser's page.",
  limit: "says you've reached its limit. It is asked again within an hour.",
  check: "wants to check that you're a person. Do that there yourself, then say so in the row about it on onebrowser's page.",
  busy: "is answering another question.",
  spent: "has had enough questions from onebrowser today.",
  elsewhere: "is asked by another computer of yours.",
  not_working: "has something of an earlier question still open.",
};
/** Where its own page is the place to go next. */
const OPEN = new Set(["signed_out", "check"]);

/** The person's own Chrome as somebody who answers: the words above the buttons, and a row for each site that is on. Null where there is nothing to
 * offer: a person whose program answers isn't offered another way. */
export function chromeWords({ ready, in_chrome: inChrome }) {
  if (!inChrome) return null;
  const on = inChrome.sites.filter((s) => s.state !== "off");
  const off = inChrome.here && (!ready || on.length) ? inChrome.sites.filter((s) => s.state === "off") : [];
  if (on.length === 0 && off.length === 0) return null;
  const names = off.map((s) => s.name).join(" or ");
  return {
    offer: off.length ? `${on.length ? "You can also use" : "Use"} the ${names} you're signed in to in this Chrome. onebrowser opens it in a tab, types your question, reads the answer and closes the tab. The question stays in your history there.` : "",
    buttons: off.map((s) => ({ site: s.site, text: `Use ${s.name}` })),
    rows: on.map((s) => ({ site: s.site, text: `${s.name} ${SITE_WORDS[s.state] ?? "can't be asked now."}`, open: OPEN.has(s.state) ? { url: s.open, text: `Open ${s.name}` } : null, stop: `Stop using ${s.name}` })),
  };
}

/** An answer as it is read: without the marks of its Markdown, which this page writes as text. The addresses stand in the list under it. */
export function plainWords(answer) {
  return answer
    .replace(/^#{1,6} +/gm, "")
    .replace(/(^|[^\w*])\*\*(\S(?:[^*\n]*\S)?)\*\*(?![\w*])/gm, "$1$2")
    .replace(/\[([^\]\n]{1,300})\]\(<?https?:\/\/[^\s<>()]+>?\)/g, "$1");
}

/** The line under an answer. */
export function byWords(outcome) {
  const seconds = Math.max(1, Math.round(outcome.ms / 1000));
  return `Answered by ${outcome.by.name} in ${seconds} second${seconds === 1 ? "" : "s"}.${outcome.complete ? "" : " Time ran out, so the answer may stop early."}`;
}

/** What a request that never reached an answer is told. */
export function failWords(status, body) {
  if (body && typeof body.message === "string" && status !== 401 && status !== 403) return body.message;
  if (status === 401 || status === 403) return "This page isn't signed in to onebrowser. Reload it to sign in.";
  return "onebrowser didn't answer. Check that it is running, then ask again.";
}

/** Only a web address becomes a link. */
export function safeHref(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}
