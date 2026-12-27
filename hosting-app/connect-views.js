/** Card NU4, NU5: the second address, the half that connects: signing in, adding a computer, the computers, deleting. */
import { asleep, button, downloadable, DOWNLOADS, nameOf, nav, node, ours, primary, PUBLISHER, quiet, small, source, SYSTEM_NAMES, text, theirs, title, viewer } from "./screens.js";

/** A code as it is shown: two fives. */
const spaced = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

function picker(picked) {
  return node(
    "div",
    { class: "pick" },
    ...Object.entries(SYSTEM_NAMES).map(([key, name]) => button(name, "pick", { "data-system": key, "aria-pressed": String(key === picked) })),
  );
}

const day = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
/** "added on" and "last asked": our words, then the person's date. */
const dated = (label, ms) => node("span", { class: "muted" }, ours("span", `${label} `), theirs("span", day(ms)));

/** Who may ask the computers, each removable by itself: a lost phone goes without the rest. */
function browsers(data) {
  if (!data.browsers?.length) return [ours("h2", "Browsers that may ask"), small("They are listed once a computer of yours answers this browser.")];
  return [
    ours("h2", "Browsers that may ask"),
    node(
      "ul",
      { class: "computers" },
      ...data.browsers.map((browser, index) =>
        node(
          "li",
          {},
          theirs("strong", browser.name),
          browser.mine ? ours("span", "This one", { class: "ok" }) : null,
          browser.added ? dated("added on", browser.added) : null,
          browser.asked ? dated("last asked", browser.asked) : ours("span", "has not asked yet", { class: "muted" }),
          button("Remove", "removeBrowser", { "data-index": String(index) }),
        ),
      ),
    ),
  ];
}

/** For a computer that already runs onebrowser, from any browser, a phone's too. */
const haveIt = () => quiet("I already have it: show a code", "newCode");
const deleteAll = () => quiet("Delete everything about me", "askDelete");
/** The other way in is at the first address. */
const tailscale = (data, label) => (data.front ? node("p", {}, ours("a", label, { href: `${data.front}#tailscale` })) : null);

const SCREENS = {
  "old-browser": ({ data }) => [
    title("This browser can't be used"),
    text("This browser can't lock your questions, so this page can't be used in it; a current Chrome, Safari, Firefox or Edge can."),
    tailscale(data, "Use Tailscale instead"),
  ],

  "signed-out": ({ data, ui }) => [
    title("Home"),
    ui.deleted ? text("Everything about you was deleted from this page.") : null,
    text("Ask a question from your phone or any browser. A computer of yours answers it, with an AI program you already have."),
    text(`For now that computer has to be ${downloadable()}.`),
    primary("Sign in with Google", "signIn"),
    small("Your questions pass through this page's database, sealed. Google's sign-in keeps your e-mail address with your account until you delete it."),
    small(PUBLISHER),
    tailscale(data, "Or connect your own devices with Tailscale, with no sign-in"),
  ],

  "add-computer": ({ data }) => [
    title("Add your computer"),
    text(`This looks like a ${SYSTEM_NAMES[data.system]}.`),
    node("div", { class: "get" }, primary(`Get onebrowser for ${SYSTEM_NAMES[data.system]}`, "download"), source(data)),
    haveIt(),
    small("Adding a different computer?"),
    picker(data.system),
    deleteAll(),
  ],

  "no-download": ({ data, ui }) => {
    const system = ui.system ?? data.system;
    const name = SYSTEM_NAMES[system];
    return [
      title(name ? `Nothing to get for ${name} yet` : "Which computer will you add?"),
      text(name ? `There is no package for ${name}. If you also have a Mac, add that one.` : "We can't tell what this computer runs. Pick one."),
      picker(system),
      data.source ? node("p", {}, source(data)) : null,
      haveIt(),
      deleteAll(),
    ];
  },

  "open-there": ({ data, ui }) => {
    const picked = ui.system && SYSTEM_NAMES[ui.system] ? ui.system : null;
    return [
      title(picked ? `Open this page on your ${SYSTEM_NAMES[picked]}` : "Open this page on your computer"),
      data.system === "phone" ? text("onebrowser runs on a computer, not on a phone or tablet.") : null,
      text("Sign in there and get it there."),
      primary(ui.copied ? "Address copied" : "Copy this page's address", "copy"),
      haveIt(),
      small("Which computer are you adding?"),
      picker(picked),
      deleteAll(),
    ];
  },

  install: () => [
    title("Install it, then come back"),
    text("Open what you downloaded on the computer you are adding. When onebrowser runs there, ask for a code."),
    primary("Show a code", "newCode"),
    quiet("Download again", "download"),
    deleteAll(),
  ],

  code: ({ data }) => [
    title("Type this code on your computer"),
    theirs("p", spaced(data.join.code), { class: "code" }),
    text("On that computer, open onebrowser, choose “Ask from your phone too” and type it there. This page changes by itself."),
    text("It works once, for ten minutes."),
    text("Don't show this code to anyone."),
    quiet("Cancel", "stopCode"),
    small("Never type a code that somebody sends you."),
  ],

  word: ({ data }) => [
    title("Is this your computer?"),
    theirs("p", `${data.join.ask.name} wants to join.`),
    text("Does it show this word?"),
    theirs("p", data.join.ask.word, { class: "code" }),
    primary("Yes, it shows it", "sameWord"),
    button("No", "otherWord"),
    small("Look at the computer you typed the code on. If it shows no word, or another one, say no: somebody else may have typed your code."),
  ],

  "word-late": ({ data }) => [
    title("Was that your computer?"),
    theirs("p", `${data.join.ask.name} wanted to join.`),
    text("Did it show this word?"),
    theirs("p", data.join.ask.word, { class: "code" }),
    primary("Yes, it did", "stopCode"),
    button("No", "otherWord"),
    small("It's too late to add anything now. That computer is already in your list and may have let this browser in: if it didn't show this word, say no."),
  ],

  "nothing-heard": ({ data }) => [
    title("We haven't heard from your computer"),
    text("Check that onebrowser is running there and the computer is online. The code still works for a few minutes."),
    theirs("p", spaced(data.join.code), { class: "code" }),
    primary("Show a new code", "newCode"),
    quiet("Cancel", "stopCode"),
  ],

  "not-added": ({ data }) => [
    title("Nothing was added"),
    text(
      data.join.answer === "no"
        ? "The computer said no to this account."
        : data.join.answer === "word"
          ? data.join.listed === "taking"
            ? "Taking this browser off that computer…"
            : data.join.listed === "refused"
              ? "This browser couldn't be taken off that computer. Remove it there, in onebrowser. Then make a new code where nobody can see it."
              : data.join.listed
                ? "This browser was taken off that computer again. If onebrowser there still lists it, remove it there. Then make a new code where nobody can see it."
                : "That wasn't your computer, so it was not added. Somebody else may have read your code: make a new one where nobody can see it."
          : "What came back didn't match the code, so it was refused.",
    ),
    primary("Show a new code", "newCode"),
    quiet("Cancel", "stopCode"),
  ],

  "code-expired": () => [
    title("That code has run out"),
    text("A code lasts ten minutes."),
    primary("Show a new code", "newCode"),
    quiet("Cancel", "stopCode"),
  ],

  "new-browser": ({ data }) => [
    nav("home"),
    title("Let this browser ask"),
    text("This browser can't ask your computer yet. Show a code here and type it on the computer."),
    node("ul", {}, ...data.computers.map((c) => node("li", {}, theirs("span", nameOf(c))))),
    primary("Show a code", "newCode"),
  ],

  computers: ({ data }) => [
    nav("computers"),
    title("Computers"),
    node(
      "ul",
      { class: "computers" },
      ...data.computers.map((computer, index) =>
        node(
          "li",
          {},
          theirs("strong", nameOf(computer)),
          computer.name ? theirs("span", SYSTEM_NAMES[computer.system] ?? computer.system, { class: "muted" }) : null,
          asleep(computer) ? ours("span", "Not answering", { class: "warn" }) : computer.there === "yes" ? ours("span", "Connected", { class: "ok" }) : ours("span", "Looking for it", { class: "muted" }),
          computer.known ? null : ours("span", "Not set up in this browser", { class: "muted" }),
          button("Remove", "remove", { "data-index": String(index) }),
        ),
      ),
    ),
    primary("Show a code", "newCode"),
    small("To add another computer, or let this browser ask one."),
    ...browsers(data),
    quiet("Sign out", "signOut"),
    deleteAll(),
  ],

  remove: ({ data, ui }) => [
    nav("computers"),
    title("Remove this computer?"),
    theirs("p", data.computers[ui.removing] ? nameOf(data.computers[ui.removing]) : ""),
    text("It gets no more of your questions. What is already on it stays on it."),
    node("div", { class: "pair" }, primary("Remove it", "confirmRemove"), button("Keep it", "keep")),
  ],

  "remove-browser": ({ data, ui }) => [
    nav("computers"),
    title("Remove this browser?"),
    theirs("p", data.browsers?.[ui.removingBrowser]?.name ?? ""),
    text("It can't ask your computers any more. A computer that is off refuses it as soon as it is on again."),
    node("div", { class: "pair" }, primary("Remove it", "confirmRemoveBrowser"), button("Keep it", "keepBrowser")),
  ],

  delete: () => [
    title("Delete everything about me?"),
    text("This deletes your sign-in to this page (not your Google account) with the e-mail address it keeps, your list of computers, and your questions and answers. It can't be undone."),
    text("What is on your computers stays there: onebrowser, and any record an AI program made of your questions."),
    node("div", { class: "pair" }, primary("Delete everything", "deleteAll"), button("Keep it", "keepAll")),
  ],
};

export const SCREEN_NAMES = Object.keys(SCREENS);
export const view = viewer(SCREENS);
