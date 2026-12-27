/**
 * Card NU5: the first address. It explains onebrowser, says how to get it, and offers the two ways in as equals. No sign-in, no key and
 * no cloud code here, so nothing on it can reach anybody's questions. Pure, like the other screens.
 */
import { button, downloadable, DOWNLOADS, localPage, node, ONE_ACCOUNT, ours, PUBLISHER, quiet, small, source, SYSTEM_NAMES, TAILSCALE, text, title } from "./screens.js";

/**
 * What this address says about its visit recorder (recording.js), on both its screens: nothing while there is none, and never a recorder
 * without its sentence (a test holds both). `data.recording` is "on", "off" (this browser pressed "Don't record"), "asked" (the browser
 * asks not to be tracked) or absent (the publisher hasn't switched it on).
 */
export const RECORDING_SAYS = {
  on: "To make this page better, we keep what a visit to it looked like, for 90 days: the screen, the size of your window, and where you scrolled and pressed. No name or account goes with it. It is sent when you leave the page.",
  off: "Nothing more is recorded from this browser.",
  asked: "Your browser asks not to be tracked, so this visit isn't recorded.",
};
const recording = (data) =>
  Object.hasOwn(RECORDING_SAYS, data.recording) ? node("div", {}, small(RECORDING_SAYS[data.recording]), data.recording === "on" ? quiet("Don't record", "noRecord") : null) : null;

/** The package for this computer, where there is one to get. */
function get(data) {
  if (!DOWNLOADS[data.system]) return text(`onebrowser has to be on your computer first. For now that computer has to be ${downloadable()}.`);
  const address = data.packages?.[data.system];
  return node(
    "div",
    { class: "get" },
    address ? ours("a", `Get onebrowser for ${SYSTEM_NAMES[data.system]}`, { href: address, rel: "noopener noreferrer" }) : text(`The ${SYSTEM_NAMES[data.system]} package isn't published here yet.`),
    source(data),
  );
}

const SCREENS = {
  front: ({ data }) => [
    title("onebrowser"),
    text("Ask a question from your phone or any browser. A computer of yours answers it, with an AI program you already have."),
    text(`For now that computer has to be ${downloadable()}.`),
    text(ONE_ACCOUNT),
    get(data),
    node(
      "div",
      { class: "choices" },
      node("div", {}, ours("h2", "Use the shared page"), ours("a", "Go to the shared page", { href: data.app, class: "choice" }), small("You sign in with Google there. Your questions pass through its database, sealed.")),
      node("div", {}, ours("h2", "Or connect your own devices"), button("Use Tailscale", "tailscale"), small("No sign-in.")),
    ),
    small(PUBLISHER),
    recording(data),
  ],

  tailscale: ({ data }) => [
    title("Connect your own devices"),
    text(TAILSCALE),
    text("On your computer, open onebrowser, choose “Ask from your phone too”, then “Set up with Tailscale”. It takes you through it."),
    text(ONE_ACCOUNT),
    get(data),
    // A link to the computer's own page is of use only to somebody sitting at it.
    ...(SYSTEM_NAMES[data.system]
      ? [
          node("p", {}, ours("a", "Open onebrowser on this computer", { href: localPage(data.port), rel: "noopener noreferrer", target: "_blank" })),
          small("If nothing opens, onebrowser isn't running on this computer, or you're on another device."),
        ]
      : []),
    quiet("Back", "home"),
    recording(data),
  ],
};

export const SCREEN_NAMES = Object.keys(SCREENS);
export function view(data, ui) {
  const screen = ui.page === "tailscale" ? "tailscale" : "front";
  return { screen, tree: node("div", {}, ...SCREENS[screen]({ data })) };
}
