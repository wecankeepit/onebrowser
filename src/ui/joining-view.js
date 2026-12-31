/**
 * Joining, taking away and leaving in words (docs/joining-words.md). Pure, so a test can read all of it.
 *
 * `body` is GET /api/joining, `local` what only this page knows: which step is open, what a look found, what was refused. The answer is what to show, from top to
 * bottom: `lines` (one with `big` stands out), the computers, a field for a code, and the buttons, each with what it does.
 */
const and = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const fours = (code) => code.replace(/[^0-9a-z]/gi, "").replace(/(.{4})(?=.)/g, "$1 ").toLowerCase();
const act = (does, label, id) => ({ does, label, ...(id ? { id } : {}) });

const ENDED = {
  late: "That code is no longer good. Nothing was connected.",
  no: "Then something else answered. Nothing was connected, and there is nothing to undo on the other computer.",
  not_joined: "Nothing was connected: the other computer no longer knew of it. Take a new code.",
};
const COMING_OVER = {
  used: "This code has been used. If you didn't just type it yourself, press \"Cancel\" on the new computer and take a new code.",
  no: "Nothing was connected.",
  cancelled: "Nothing was connected.",
  late: "The ten minutes are over. Nothing was connected.",
};

/** Whether there is anything to say of it: a list, or that one can be made. */
export const joinShows = (body) => !!body && (body.is !== "single" || body.looks === true || (body.formerly ?? []).length > 0);

/** The list, and what can be done with it. */
function listed(body, out) {
  out.computers = body.computers.map((one) => ({ text: one.self ? `${one.name}: this one` : one.name, ...(body.is === "keeper" && !one.self ? { button: act("away", "Take away", one.id) } : {}) }));
  if ((body.still ?? []).length > 0) out.lines.push(`${and(body.still)} may still be finishing a turn, so ${body.still.length === 1 ? "its" : "their"} turns come back here once that is over, or after about two hours.`);
}

function adding(body, local, out) {
  const { coming } = body;
  if (coming?.phase === "answered") {
    out.lines.push("Waiting for the other computer.");
    out.buttons.push(act("cancel", "Cancel"));
  } else if (coming?.phase === "opened") {
    out.lines.push(`Waiting for ${coming.name}. It shows two words, which must be these:`, { big: coming.words }, "Until you press \"Yes\" there, nothing is connected.");
    out.buttons.push(act("cancel", "Cancel"));
  } else if (coming?.phase === "over") {
    out.lines.push(coming.why === "joined" ? `${coming.name} has joined. Keys don't come by themselves: send them under "Keys".` : COMING_OVER[coming.why]);
    out.buttons.push(act("seen", "OK"));
  } else if (local.step === "add") {
    if (body.paused) out.lines.push(`That was wrong three times. You can try again at ${local.time(body.paused)}.`);
    else {
      out.lines.push("On the new computer, open onebrowser and press \"Connect it to my others\". It shows a code. Type it here.");
      out.field = true;
      out.buttons.push(act("add", "Go on"));
    }
    out.buttons.push(act("close", "Cancel"));
  } else return false;
  return true;
}

function connecting(body, local, out) {
  if (local.step !== "connect") return false;
  if (!local.found) {
    out.lines.push("To find them, this computer asks your own devices in Tailscale, and nobody else's, whether onebrowser is there.");
    out.buttons.push(act("look", "Look"), act("close", "Back"));
  } else if (local.found.can.length === 0) {
    out.lines.push(
      local.found.elsewhere.length > 0
        ? `${and(local.found.elsewhere)} keeps the list of your computers and didn't answer. Is it on?`
        : "No onebrowser answered. Is the other computer on, and signed in to your Tailscale? There, under \"Computers\", \"Ask from your phone\" must be on.",
    );
    out.buttons.push(act("look", "Look again"), act("close", "Later"));
  } else {
    out.lines.push(`Found: ${and(local.found.can)}.`);
    out.buttons.push(act("code", "Show a code"), act("close", "Later"));
  }
  return true;
}

function showing({ showing: it }, out) {
  if (it.asked) {
    out.lines.push(`Does ${it.asked.name} show these two words?`, { big: it.asked.words });
    out.buttons.push(act("yes", "Yes"), act("no", "No"));
    return;
  }
  out.lines.push(it.on.length === 1 ? `Type this code on ${it.on[0]}, under "Computers", "Add a computer":` : `Type this code on any one of these, under "Computers", "Add a computer": ${and(it.on)}.`, { big: fours(it.code) }, "It is good for ten minutes, for this computer only.");
  out.buttons.push(act("code", "New code"), act("stop", "Cancel"));
}

export function joinWords(body, local) {
  const out = { lines: [], computers: [], field: false, link: null, buttons: [] };
  if (!joinShows(body)) return out;
  const other = body.with;
  if (body.is === "unreadable") {
    out.lines.push("The file that says which of your computers belong together can't be read. Until it can, this computer starts no program turns, and nothing is changed in the file.");
    return out;
  }
  if (body.showing) {
    showing(body, out);
    return out;
  }
  if (body.is === "waiting") {
    out.lines.push(`Your yes is on its way to ${other.name}. Until it answers, this computer starts no turns.`);
    out.buttons.push(act("alone", "Use it alone"));
    return out;
  }
  if (body.is === "out") {
    out.lines.push(body.why === "taken" ? `${other.name} took this computer away. It starts no program turns.` : `${other.name} no longer knows this computer, perhaps because onebrowser is new there. This one goes on with the turns it had and takes no more. Connect it again with a code.`);
  }
  if (body.is === "in" || body.is === "keeper") listed(body, out);
  for (const { id, name } of body.formerly ?? []) out.computers.push({ text: `${name} worked together with this one before, so nothing pressed there counts here.`, button: act("again", "Allow it again", id) });
  if (body.is === "in") {
    if (other.silent) out.lines.push(`${other.name} keeps the list of your computers and hasn't answered since ${local.time(Date.parse(other.heard))}. This one goes on with the turns it has.`);
    else out.lines.push(`${other.name} keeps the list of your computers. Add one there.`);
    out.link = { text: `Open ${other.name}'s page`, href: other.page };
    out.buttons.push(act("alone", other.silent ? `${other.name} isn't coming back` : "Leave"));
    return out;
  }
  if (body.old) {
    out.lines.push("This list is older than what one of your computers has seen, perhaps from a backup. Do all of these belong to you? Take away the ones that don't.");
    out.buttons.push(act("right", "That's right"));
    return out;
  }
  if (body.is !== "out" && adding(body, local, out)) return out;
  if (body.is !== "keeper" && connecting(body, local, out)) return out;
  if (body.ended) out.lines.push(ENDED[body.ended]);
  if (body.is === "single" && body.looks && !body.ended) out.lines.push("Do you have onebrowser on another computer? Until you connect them, neither knows of the other, and each runs as many turns as if it were alone.");
  if (body.cannot === "settings") out.lines.push("The turns are divided by the list in this computer's settings, so none can be added here.");
  else {
    if (body.is !== "keeper" && body.looks) out.buttons.push(act("connect", body.is === "out" ? "Connect again" : "Connect it to my others"));
    if (body.is !== "out") out.buttons.push(act("adding", "Add a computer"));
  }
  if (body.is === "out") out.buttons.push(act("alone", "Use it alone"));
  return out;
}
