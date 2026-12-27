/**
 * Our own labels: every word the explaining page can show (hosting-app/front-views.js), and the element names and classes it uses.
 * Nothing else is kept of a visit. test/home-visits.test.ts holds this list to the page's screens: change a label, change it here.
 */
const LABELS = {
  words: [
    "As published, this page can't show us your questions or answers. You do rely on us not to change it. If you'd rather not, use Tailscale: then nothing passes through us.",
    "Ask a question from your phone or any browser. A computer of yours answers it, with an AI program you already have.",
    "Back",
    "Connect your own devices",
    "Don't record",
    "For now that computer has to be a Mac.",
    "Get onebrowser for Mac",
    "Go to the shared page",
    "If nothing opens, onebrowser isn't running on this computer, or you're on another device.",
    "No sign-in.",
    "Nothing more is recorded from this browser.",
    "On your computer, open onebrowser, choose “Ask from your phone too”, then “Set up with Tailscale”. It takes you through it.",
    "Open onebrowser on this computer",
    "Or connect your own devices",
    "Read the source",
    "The Mac package isn't published here yet.",
    "To make this page better, we keep what a visit to it looked like, for 90 days: the screen, the size of your window, and where you scrolled and pressed. No name or account goes with it. It is sent when you leave the page.",
    "Use Tailscale",
    "Use a computer only you have an account on.",
    "Use the shared page",
    "You don't sign in here, and your questions never pass through us. Tailscale is a company with its own account and sees which devices you have.",
    "You sign in with Google there. Your questions pass through its database, sealed.",
    "Your browser asks not to be tracked, so this visit isn't recorded.",
    "onebrowser",
    "onebrowser has to be on your computer first. For now that computer has to be a Mac.",
  ],
  tags: [
    "a",
    "body",
    "button",
    "div",
    "h1",
    "h2",
    "main",
    "p",
  ],
  classes: [
    "choice",
    "choices",
    "get",
    "quiet",
    "small",
    "source",
  ],
};
const WORDS = new Set(LABELS.words);

/** The words, if they are one of our labels, or the start or the end of one (a label the page wrapped mid-line comes in two parts). */
function allows(said) {
  if (WORDS.has(said)) return said;
  const ours = said && LABELS.words.some((w) => w.startsWith(`${said} `) || w.endsWith(` ${said}`));
  return ours ? said : "";
}
/** An element's name, if its kind and every class on it are ours. No ids: the page marks none for keeping. */
function names(name) {
  const [tag, ...rest] = String(name).split(".");
  return LABELS.tags.includes(tag) && rest.every((c) => LABELS.classes.includes(c)) ? name : "";
}

module.exports = { LABELS, allows, names };
