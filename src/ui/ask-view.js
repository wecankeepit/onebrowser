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
  if (status.ready) {
    const note = status.looked.find((l) => l.name === status.ready)?.note;
    return `${status.ready} answers, on this computer.${note ? ` ${note}` : ""}${status.looked.filter((l) => l.why).map((l) => ` ${l.name} isn't asked: ${l.why}.`).join("")}${status.looked.filter((l) => l.again).map((l) => ` ${l.name} needs you to sign in again.`).join("")}${out}`;
  }
  return `No program on this computer can answer yet. Looked for: ${status.looked.map((l) => `${l.name} (${l.again ? "needs you to sign in again" : (STATE_WORDS[l.state] ?? "not ready")})`).join(", ")}.${out}`;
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
