/* Card NK1: the page's sentences, apart from the page so a test can read them. */

const RESULTS = {
  unknown_here: "not sent: this machine's config does not name it",
  missing_here: "not sent: it could not be read here",
  too_large: "not sent: it is too large",
  failed: "not sent: it could not be written; try again",
};

export function peerWords(self, peer) {
  switch (peer.state) {
    case "no_key":
      return { state: `${peer.node} has not shown its key yet. It does so once it runs this version.`, kind: "warn", showCode: false };
    case "unconfirmed":
      return { state: peer.confirmedThere ? `Confirmed on ${peer.node}, not yet here.` : "Not confirmed yet.", kind: "warn", showCode: true };
    case "changed":
      return { state: `${peer.node} shows another key than the one you confirmed. Nothing is sent to it. If you did not just set it up again, do not confirm.`, kind: "bad", showCode: true };
    case "confirmed":
      return peer.confirmedThere
        ? { state: "Confirmed on both machines.", kind: "ok", showCode: false }
        : { state: `Confirmed here. Now press Confirm on ${peer.node}'s page too; it shows here within a minute.`, kind: "warn", showCode: true };
    case "joined":
      return peer.reached === false
        ? { state: "The computer that keeps your list didn't answer. What you send waits until it does.", kind: "warn", showCode: false }
        : { state: peer.speaks === false ? "One of your computers. It hasn't said yet which keys it has." : "One of your computers.", kind: "ok", showCode: false };
    case "another":
      return { state: `This isn't the ${peer.node} you sent keys to before, so nothing is sent to it. Compare the 16 characters on both screens first.`, kind: "bad", showCode: true };
    case "unreachable":
      return { state: "The paired service did not answer; this page tries again.", kind: "bad", showCode: false };
    default:
      return { state: `${self} is not connected to the paired service, so it cannot see ${peer.node}.`, kind: "bad", showCode: false };
  }
}

/** Card NK3: what the owner agrees to when the owner sends the owner's payment keys; nothing where the other machine lacks none of them. */
export function accountWords(self, peer) {
  if (!peer.names.some((row) => row.account && row.here && row.there === "lacks")) return "";
  return `Some of your payment keys are on ${self} and not on ${peer.node}. Press Send and a copy goes, sealed, to ${peer.node}, so paid answers keep working while ${self} is off. The keys then lie on both machines; you can remove them there again.`;
}

/** Card NK3: a payment account by its label and provider; the name it travels under says only its id. */
export function nameOf(row) {
  return row.account ? `${row.account.label} (${row.account.provider})` : row.name;
}

export function rowWords(node, row, result) {
  if (!row.known && row.name.startsWith("payg.")) return { text: `${node} asks for the key of a payment account this machine does not have`, kind: "" };
  if (!row.known) return { text: `not known here: ${node} asks for it, and this machine's config does not name it`, kind: "" };
  if (result && RESULTS[result]) return { text: RESULTS[result], kind: "bad" };
  const last = row.last;
  if (last && last.state === "received") return { text: `received by ${node}`, kind: "ok" };
  if (last && last.state === "waiting") return { text: `sent; ${node} has not taken it yet`, kind: "" };
  if (last && last.state === "asks") return { text: `${node} has another one; answer on its Keys page whether this takes its place`, kind: "warn" };
  if (last && last.state === "refused") return { text: `not taken: ${last.why}`, kind: "bad" };
  if (last && last.state === "expired" && row.there === "lacks") return { text: `sent earlier, but ${node} did not take it within the hour`, kind: "bad" };
  if (!row.here) return { text: row.there === "lacks" ? "missing here as well" : "not on this machine", kind: "" };
  if (row.there === "has") return { text: `${node} has one`, kind: "" };
  if (row.there === "not_named" && row.account) return { text: `${node} doesn't have this payment account, so it wouldn't take its key`, kind: "" };
  if (row.there === "not_named") return { text: `${node}'s config does not ask for it`, kind: "" };
  return { text: row.name.startsWith("ARCHIVE_") ? "each machine is meant to have its own; tick it only if this one is shared" : row.kind === "file" ? "a file" : "", kind: "" };
}

/** What the other machine lacks (or was just sent), and everything else. */
export function splitRows(rows) {
  const first = rows.filter((row) => row.there === "lacks" || (row.last && row.last.state !== "expired" && Date.now() - Date.parse(row.last.at) < 3_600_000));
  return { first, rest: rows.filter((row) => !first.includes(row)) };
}

export function removalWords(peer) {
  const held = peer.names.filter((row) => row.last && row.last.state === "received").map(nameOf);
  const keeps = held.length ? ` ${peer.node} keeps what it already has: if that machine is lost or given away, change these at their providers: ${held.join(", ")}.` : "";
  return `Nothing more is sent to it or taken from it.${keeps}`;
}

/**
 * Card TM2 (fault 9): when the other machine was last seen, and what that means for a key sent to it now. A key waits for it for 59 minutes (a box's life, `BOX_LIFE_MS` in
 * src/node-keys/documents.ts: the rule allows an hour); after that it is gone and has to be sent again while the machine is awake. `lastSeen` is the machine's own heartbeat (30 s).
 */
export const KEY_WAITS_MINUTES = 59;
export function seenWords(peer, now = Date.now()) {
  const at = peer.lastSeen ? Date.parse(peer.lastSeen) : Number.NaN;
  if (!Number.isFinite(at)) return `${peer.node} has not been seen lately.`;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 120) return `${peer.node} is awake (seen ${seconds < 45 ? "just now" : "a minute ago"}).`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return `${peer.node} was last seen ${minutes} minutes ago.`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${peer.node} was last seen ${hours} hours ago.` : `${peer.node} was last seen ${Math.round(hours / 24)} days ago.`;
}

/** The line beside Send: where it was last seen, and how long a key waits for it. */
export function waitWords(peer, now = Date.now()) {
  return `${seenWords(peer, now)} A key you send waits ${KEY_WAITS_MINUTES} minutes for ${peer.node} to take it; after that it is gone and has to be sent again while ${peer.node} is awake.`;
}

/* Card LC: "A computer is lost". */

/** Another key for a name this computer has, sent by one that joined it. */
export function offerWords(offer) {
  return `${offer.from} sends another key for ${offer.label}. Take it in place of yours?`;
}

export const LOST_ABOUT =
  "If a computer is lost, stolen or given away, every key it had has to be replaced where it was made. Until then, whoever has the computer may be able to use it. Open the computer below and go through its list. A tick is only your own note: it changes no key.";
export const LOST_ALONE =
  "Once you have a second computer, each one shows here which keys the other has and where to replace them if it is lost. This is your only one, so there is nothing to list.";
/** What a lost computer may have besides keys: what this page can't know. */
export const LOST_ELSE = [
  "Websites signed in there, in its browser and in onebrowser's. Sign that computer out on each website's own page of devices, your main Google account first.",
  "Programs signed in there, such as Claude Code or Codex. Sign them out in the account each one uses.",
  "Tailscale. Remove the computer in your Tailscale account, or it can still reach your others.",
  "Repositories. Take away its access keys and tokens where your code is kept, such as GitHub.",
];

const dayWords = (iso, now) => {
  const at = new Date(iso);
  const days = Math.round((new Date(now).setHours(12, 0, 0, 0) - new Date(at).setHours(12, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return at.toLocaleDateString("en-US", { weekday: "long" });
  return `${at.getDate()} ${at.toLocaleDateString("en-US", { month: "long" })}${at.getFullYear() === new Date(now).getFullYear() ? "" : ` ${at.getFullYear()}`}`;
};
const sinceDay = (iso, now) => {
  const day = dayWords(iso, now);
  return day === "today" ? `${new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })} today` : day;
};

/** What the list is worth: how old it is and what may be missing from it. */
export function lostWords(computer, now = Date.now()) {
  const { keys } = computer;
  const node = computer.name ?? computer.node;
  const gone = computer.named ? "" : `${node} is no longer one of the computers in this one's settings. `;
  if (!computer.speaks) {
    return computer.lastSeen === null
      ? `${gone}This computer has not heard from ${node} yet, so it does not know which keys ${node} has.`
      : `${gone}${node} has not said which keys it has, so this list is empty. It may still have some.`;
  }
  const seen = computer.lastSeen === null ? Number.NaN : Date.parse(computer.lastSeen);
  // Two minutes, as on the rest of this page: a computer says it lives every half minute.
  const awake = computer.fresh && now - seen < 120_000;
  const age = awake ? `This is what ${node} has now.` : Number.isFinite(seen) ? `${node} has not been heard from since ${sinceDay(computer.lastSeen, now)}. This is what it had then.` : `This is what ${node} last said it has.`;
  const none = keys.length ? "" : " It listed no keys.";
  return `${gone}${age}${none} A key typed or saved on ${node} alone may be missing here.`;
}

export function lostCount(computer) {
  const done = computer.keys.filter((key) => key.replacedAt !== null).length;
  const called = computer.name ?? computer.node;
  if (!computer.keys.length) return called;
  return `${called}: ${computer.keys.length} ${computer.keys.length === 1 ? "key" : "keys"}${done ? `, ${done} replaced` : ""}`;
}

/** One key: what it's called, what is known of it, and the words of the link to where it's replaced (null where the catalog has no page). */
export function lostKeyWords(key, now = Date.now()) {
  const name = key.label ?? (key.name.startsWith("payg.") ? "A payment key this computer no longer has" : key.name === "gog-client" ? "Google sign-in file (gog-client)" : key.name);
  const about = [
    key.replacedAt ? `replaced ${dayWords(key.replacedAt, now)}` : "",
    key.provider ? `from ${key.provider}` : "",
    key.usedBy.length ? `used by: ${key.usedBy.join(", ")}` : "",
    key.until ? `last listed there ${dayWords(key.until, now)}` : "",
  ].filter(Boolean);
  return { name, plain: key.label !== null || key.name.startsWith("payg."), about: about.join("; "), link: key.keysUrl ? `Replace it at ${key.provider ?? "its provider"}` : null };
}

/** Said while the computer's own window waits for the answer. */
export const WINDOW_WAITS = "Answer the small window on this computer's screen. It waits for a minute.";

/** Why nothing can be pressed on this page now, or nothing; `tailscale` where setting that up is the way. */
export function pressWords(view) {
  if (!view.ready) return { why: view.why || "this machine is not ready yet", tailscale: false };
  if (view.you.mayPress) return { why: "", tailscale: false };
  return { why: view.you.why || "", tailscale: view.you.no === "window" || view.you.no === "system" };
}
