/** What the Places section says (docs/first-place.md): each row's words and buttons, and the lines under the form. No page, no calls. */

/** What one more browser costs, MB: measured on a made-up page without a window (docs/first-place.md). A real site in a window takes more. */
export const BROWSER_MB = 240;

const STATES = {
  window: ["Sign in in the window that opened, then press Done here. If the site emails you a link, copy it into that window's address bar.", ["done"]],
  asks: ["Asks you to sign in.", ["signin", "remove"]],
  check: ["The site put up a check. onebrowser doesn't answer those; you can, when you sign in.", ["signin", "remove"]],
  not_yet: ["Not signed in yet.", ["signin", "remove"]],
  cant_tell: ["Can't tell whether you're signed in.", ["byword", "signin", "remove"]],
  by_your_word: ["Signed in by your word. onebrowser can't tell when this one lapses.", ["open", "signin", "remove"]],
  signed_in: ["Signed in.", ["open", "remove"]],
  no_form: ["No sign-in form on the page.", ["open", "signin", "remove"]],
  not_checked: ["Signed in when last seen. The last visit couldn't tell.", ["open", "signin", "remove"]],
};

export const BUTTONS = { done: "Done", signin: "Sign in", byword: "I'm signed in", open: "Open", remove: "Remove" };

/** After the person's word: the day of it, and whether a later sign-out can still be seen. */
const given = (row) =>
  `Signed in by your word, ${new Date(row.since).toLocaleDateString()}. ${
    row.judges ? "onebrowser still asks when it can see you were signed out." : "onebrowser can't tell when this one lapses."
  }`;

export function rowView(row) {
  const [text, actions] = STATES[row.state] ?? ["", ["remove"]];
  // A look after Done that couldn't tell: what it saw, and the person's own word as the way past it.
  if (row.saw) return { name: row.domain, text: `${row.saw} If you are signed in, say so.`, actions: ["signin", "byword", "remove"] };
  return { name: row.domain, text: row.since ? given(row) : text, actions };
}

export function formNotes(places) {
  const lines = [
    "A window opens on this computer. Sign in there as you always do, then press Done here. What you type there doesn't pass through onebrowser.",
    "After that, Open shows the page again, and its row says when the site has signed you out, where onebrowser can tell.",
    "Signing in with Google doesn't work here yet.",
    "Ask doesn't read these places yet.",
  ];
  if (places.others) lines.push("Programs that read this site through onebrowser will be refused from then on.");
  if (places.memory_short) lines.push(`Memory is short on this computer. Each place is one more browser, at least ${BROWSER_MB} MB.`);
  return lines;
}

/** What is said under the form after a press that added a place: nothing, when the window opened and the first look was made. */
export function addedSays(added) {
  const wait = added.window ? "" : (added.why ?? "Press Sign in when you're ready.");
  if (added.look !== "failed") return wait && `It was added. ${wait}`;
  return `It was added, but the first look at the site failed, so onebrowser can't tell whether you're signed in there. ${wait}`.trim();
}

export const removeQuestion = (domain, data) => `Take ${domain} away? onebrowser stops using this sign-in. Its data stays on this computer, in ${data}.`;

/** The words for an answer that wasn't a yes: onebrowser's own, or that none came. */
export function refusal(answer) {
  return answer.body?.message ?? "onebrowser didn't answer. Look again in a moment.";
}
