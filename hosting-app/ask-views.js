/** Card NU4, NU5: the second half of the page: questions and answers. It loads nothing of the first half. */
import { button, chosen, nameOf, nav, node, ours, primary, PUBLISHER, small, text, theirs, title, viewer } from "./screens.js";

const ago = (ms) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
};

/** A link of theirs; anything but http and https is shown as words. */
const link = (url, label) =>
  /^https?:\/\//i.test(url)
    ? theirs("a", label || url, { href: url, rel: "noopener noreferrer", target: "_blank" })
    : theirs("span", label || url);

const SCREENS = {
  connected: ({ data, ui }) => {
    const computer = chosen(data);
    return [
      nav("home"),
      title(computer.there === "yes" ? "Your computer is connected" : "Looking for your computer"),
      theirs("p", nameOf(computer), { class: "muted" }),
      node(
        "form",
        { "data-action": "ask" },
        ours("label", ui.asked ? "Ask a question" : "Ask your first question", { for: "question" }),
        { ...node("textarea", { id: "question", name: "question", rows: "4", maxlength: "8000", required: "", "data-private": "" }), value: ui.draft ?? "" },
        ours("button", "Ask", { type: "submit", class: "primary" }),
      ),
      small("An AI program on your computer answers, on your own plan."),
      small("Your questions and answers are sealed: the cloud sees your sign-in, when you asked and how it ended, your computer's system and when it was on, but not the words."),
      ...(data.computers.length > 1 ? [small("If your computers share their AI turns, the cloud also sees which AI programs they use and how many turns each computer may run.")] : []),
      small("This tab keeps your question and what you type here in plain words, on this device, until you close it or sign out."),
      small("Deleted after a day. If your computer is off then, it happens when it's next on or when you open this page."),
      small(PUBLISHER),
    ];
  },

  asking: ({ data }) => [
    nav("home"),
    title("Your computer is working on it"),
    theirs("blockquote", data.question.text),
    text("This can take a few minutes."),
    button("Cancel", "cancel"),
  ],

  answer: ({ data }) => {
    const { question } = data;
    return [
      nav("home"),
      title("Answer"),
      theirs("blockquote", question.text),
      theirs("div", question.answer, { class: "answer" }),
      question.complete === false ? text("Time ran out, so this may be only part of the answer.") : null,
      question.links?.length ? node("ul", {}, ...question.links.map((l) => node("li", {}, link(l.url, l.title)))) : null,
      node("p", { class: "small" }, ours("span", "Answered by "), theirs("span", question.by ?? ""), ours("span", " on "), theirs("span", nameOf(chosen(data)))),
      primary("Ask another question", "clear"),
    ];
  },

  "no-answer": ({ data }) => [
    nav("home"),
    title("That question didn't get an answer"),
    theirs("blockquote", data.question.text),
    data.question.message ? theirs("p", data.question.message) : null,
    primary("Try again", "retry"),
  ],

  asleep: ({ data, now }) => {
    const computer = chosen(data);
    return [
      nav("home"),
      title("Your computer isn't answering"),
      node("p", { class: "muted" }, theirs("span", nameOf(computer)), ours("span", " · last heard from "), theirs("span", ago(now - computer.lastSeen)), ours("span", " ago")),
      text(computer.there === "closed" ? "onebrowser was closed there. Open it again; this page changes by itself." : "Wake it, and keep it plugged in and online. This page changes by itself."),
      data.question ? text("Your question is waiting for it, for ten minutes.") : null,
      data.question ? button("Cancel the question", "cancel") : primary("Look again", "checkAgain"),
    ];
  },

  "no-program": ({ data }) => {
    const next = data.question?.next ?? chosen(data).next;
    return [
      nav("home"),
      title("No AI program is ready"),
      text("onebrowser answers with an AI program on your computer. None there is ready."),
      next?.text ? theirs("p", next.text, { class: "next" }) : null,
      // Something to type: shown as words to read or copy, never as a link. The computer's half holds it to this length too.
      ...(typeof next?.command === "string" && next.command.length <= 200
        ? [
            data.system === "phone" ? node("p", {}, ours("span", "On your computer "), theirs("span", nameOf(chosen(data)))) : null,
            theirs("pre", next.command, { class: "command" }),
            button("Copy", "copyCommand"),
          ]
        : []),
      ...(typeof next?.then?.command === "string" && next.then.command.length <= 200
        ? [theirs("p", String(next.then.text), { class: "next" }), theirs("pre", next.then.command, { class: "command" })]
        : []),
      next?.link ? node("p", {}, link(next.link)) : null,
      primary("Check again", "checkAgain"),
    ];
  },
};

export const SCREEN_NAMES = Object.keys(SCREENS);
export const view = viewer(SCREENS);
