/**
 * Each attention row's `ask` (plan 29 October 2026): one plain sentence saying
 * what happened, whether it is over, and what the owner can do — naming the
 * row's own buttons as the dashboard labels them (src/ui/app.js attentionRow).
 * The owner said the box had never been clear to them; a row that names a
 * button it does not have, or asks for something that cannot matter, is the
 * fault this exists to fix, so the buttons are named per action and nowhere
 * else.
 *
 * Pure: the registry gathers the facts, this words them, and the tests pin each
 * shape. Never a value from a page or a secret: a host, a profile id, a date,
 * a kind and, for an engine row, the parse rule's own words.
 */
import type { AttentionItem } from "./status.ts";
import type { Challenge, SignInAttempt } from "../store/index.ts";

/** What the registry knows about a challenge row beyond the item. */
export interface ChallengeFacts {
  challenge: Pick<Challenge, "kind" | "url" | "detected_at" | "detected_during" | "resolved_at" | "resolution">;
  profileClass: "anon" | "subs" | null;
  /** The profile's sign-in recipe, when it has one. */
  recipe: string | null;
  /** The recipe's attempt on this lapse, when one was made. */
  attempt: Pick<SignInAttempt, "outcome"> | null;
  /** Card GS2: the recipe has not tried: a value it needs is not on this machine, or another machine holds the profile. */
  recipeWaits?: "values" | "hold" | null;
}

/** "21 Oct", in the daemon's own time zone (the owner's: it runs on their machine). */
export function dayOf(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function hostOf(url: string | null): string {
  if (!url) return "a site";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "a site";
  }
}

/** The kinds in the dashboard's own words (src/ui/app.js CHALLENGE_WORDS), so the sentence and the line under it agree. */
const KIND_WORDS: Record<string, string> = {
  login: "a sign-in asked for",
  captcha: "a CAPTCHA",
  cf_challenge: "a Cloudflare check",
  rate_limit: "a rate limit",
  unknown: "something the daemon did not recognise",
};

/** Who was reading, for the sentence. */
function whyRead(during: string): string {
  if (during === "investigation") return ", where the daemon was sent to look";
  if (during === "assembly") return " during a bmoreTGIF make";
  if (during === "keepalive") return " on a keep-alive visit";
  if (during === "refresh") return " while refreshing its session";
  return "";
}

/**
 * A challenge row's sentence, in the dashboard's three states (src/ui/app.js
 * challengeState): **Over** (resolved_at set: Dismiss only), **Open and asked of
 * nobody** (Look, Nobody can clear this, Dismiss) and **Open and waiting on the
 * owner** (Take over, Resolved, and the live view's Done).
 */
export function challengeAsk(item: Pick<AttentionItem, "profile" | "action">, facts: ChallengeFacts): string {
  const { challenge } = facts;
  const host = hostOf(challenge.url);
  const kind = KIND_WORDS[challenge.kind] ?? KIND_WORDS.unknown!;
  const when = dayOf(challenge.detected_at);
  const where = facts.profileClass === "anon" ? `an anonymous read of ${host}` : `the ${item.profile} profile at ${host}`;
  const met = `${kind} met on ${where} on ${when}${whyRead(challenge.detected_during)}`;

  if (challenge.resolved_at !== null) {
    const ended =
      challenge.resolution === "abandoned"
        ? `the daemon gave up on it on ${dayOf(challenge.resolved_at)}, a day later`
        : challenge.resolution === "human"
          ? "it was cleared"
          : `it ended on ${dayOf(challenge.resolved_at)}`;
    return `Over: ${met}; ${ended}, so nothing waits on it. Dismiss hides this row.`;
  }
  if (item.action === "acknowledge") {
    return (
      `Open: ${met}; nobody needs to clear it, but the profile refuses new sessions while it stands. ` +
      "Nobody can clear this closes it; Dismiss hides this row and leaves it open; Look shows the page."
    );
  }
  const takeOver = "Take over opens the live view";
  if (challenge.kind === "login") {
    const tried = facts.recipe && facts.recipeWaits === "values"
      ? ` (its sign-in recipe, ${facts.recipe}, did not start: a value it needs is not on this machine; the Keys page says which)`
      : facts.recipe && facts.recipeWaits === "hold" && !facts.attempt
      ? ` (its sign-in recipe, ${facts.recipe}, runs only on the machine that holds this profile, and that is another one now)`
      : facts.recipe && facts.attempt
        ? ` and its sign-in recipe (${facts.recipe}) tried once and could not`
        : facts.recipe
          ? ` (its sign-in recipe, ${facts.recipe}, tries once by itself first)`
          : "";
    return `Open: ${host} asked the ${item.profile} profile to sign in on ${when}${tried}. ${takeOver}: sign in yourself, then press Done there. Resolved says it is done, if you already have.`;
  }
  if (challenge.kind === "rate_limit") {
    return `Open: ${met}; there is nothing to do but wait. ${takeOver} to look; Resolved says the site reads again.`;
  }
  if (challenge.kind === "unknown") {
    return `Open: ${met}. ${takeOver} to look: press Done there once it shows the site. Resolved says it already does.`;
  }
  const anon = facts.profileClass === "anon" ? " Nobody signs in to anon: if the read is not worth it, leave it, and the daemon gives up after a day." : "";
  return `Open: ${met}; the daemon never answers one. ${takeOver}: clear it yourself, then press Done there. Resolved says it is already through.${anon}`;
}

/** Every other row's sentence. */
export function otherAsk(item: AttentionItem, extra: { engine?: string } = {}): string {
  const since = dayOf(item.since);
  switch (item.type) {
    case "breaker":
      return (
        `The ${item.profile} profile's breaker opened after repeated walls, and nothing is read on it until it closes` +
        `${item.until ? `, by itself, at ${new Date(item.until).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} on ${dayOf(item.until)}` : ""}. ` +
        "Press Close breaker only once whatever tripped it is fixed."
      );
    case "engine":
      return (
        `The ${extra.engine ?? "search"} engine on ${item.profile} has not read its results page since ${since}${item.detail ? ` (${item.detail})` : ""}. ` +
        "Nothing for you to do: it is for whoever maintains the parsers. Press Acknowledge to clear this row until it breaks again."
      );
    case "focus":
      return `${item.detail ?? `Focus was taken back from you on ${item.profile}.`} Press Acknowledge to clear this row until it happens again.`;
    case "crashloop":
      return (
        `The ${item.profile} profile's Chrome kept crashing on ${since} and is no longer restarted by itself. ` +
        "Press Restart on its card when you want it back, and Acknowledge to clear this row."
      );
    case "browse":
      return (
        `A browse call on ${since} did nothing: ${item.detail ?? "your Chrome is not open, or not connected"}. ` +
        "Open your Chrome with Claude in Chrome signed in, or add the browser to browse.devices. The next call that finds it clears this row; Acknowledge clears it now."
      );
    case "bridge":
      // Card TM2: the config has no `node:` line.
      if (item.id === "config:node_missing") return `${item.detail ?? "This config has no `node:` line, so this machine counts as the mini."} The row is there until the daemon starts with the line; Acknowledge clears it now.`;
      // Card TM1: two machines' configs that disagree on where something lives.
      if (item.id.startsWith("holds:prefer:")) return `${item.detail ?? `This machine and ${item.profile} don't agree on which machine normally does what`}. The row goes by itself once they agree; Acknowledge clears it now.`;
      return (
        `The bridge to the paired service lost its identity on ${since}: ${item.detail ?? "its sign-in was refused"}. ` +
        "No seat request can reach this Mac until you pair again from this computer's own page. Acknowledge clears this row."
      );
    case "consumer":
      return (
        `The ${item.profile} queue's key read its project's own (default) database on ${since}, where it should have been refused: ${item.detail ?? "a read there was not refused"}. ` +
        "The mini can read that project's own data; the key's binding needs its database condition. Its queue keeps running. A later scope check that is refused clears this row; Acknowledge clears it now."
      );
    case "program":
      return `${item.detail ?? "A program's sign-in ends soon."} Acknowledge hides this row; the line then stands under Accounts until the date has moved.`;
    case "seat":
      if (item.id.startsWith("seat:signedout:")) {
        return `${item.detail ?? `${item.profile} is signed out in Chrome since ${since}.`}`;
      }
      if (item.id.startsWith("seat:reading:")) {
        return (
          `A catalog reading of ${item.profile} on ${since} was not stored: ${item.detail ?? "it would have made the catalog worse"}. ` +
          "The catalog read before it stays in use. The manager accepts the new reading, or a later reading that agrees clears this row."
        );
      }
      // Card m1 (24 November): the put-back words are the restore row's alone; a daily test's row and the others say
      // what they are about (the daily test row and the tools row had borrowed them, telling the owner to set a model back on
      // a page that was put back).
      if (item.id.startsWith("seat:restore:")) {
        return (
          `A seat turn on ${item.profile} on ${since} did not put the page back as it found it: ${item.detail ?? "the model or mode it left is not the one it found"}. ` +
          `Open ${item.profile} in your Chrome and choose the model you use there again. Acknowledge clears this row.`
        );
      }
      if (item.id.startsWith("seat:daily:")) {
        const why = (item.detail ?? "").replace(/^.*?daily test turn failed: /, "") || "it did not pass";
        return `${item.profile}'s daily test turn did not pass: ${why}. The page was put back; nothing to set again. Acknowledge clears this row.`;
      }
      return `${item.detail ?? `Something on ${item.profile} needs a look`} (since ${since}). Acknowledge clears this row.`;
    // Card HB4: a page whose other half never came from the other machine, being made here.
    case "page":
      return `${item.detail ?? "Today's page is being made on this machine."} The row goes when nothing is missing any more, or with the day; Acknowledge clears it now.`;
    default:
      return "Press Acknowledge to clear this row.";
  }
}
