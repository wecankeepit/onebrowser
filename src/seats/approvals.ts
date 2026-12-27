/**
 * Card p1a (contract §5.14's second step; proposals/seat-questions-and-approvals.md section B, at 4c69b2f): an approval
 * card standing in an acting turn, classed by our code from the card's own controls and text, by a fixed table for each
 * site, never by a model's judgement.
 *
 * - "read": opening or visiting a website, searching, reading a file the owner attached, running the site's own
 *   sandbox. Granted only where the request carries `grantProceed: true`, and only by clicking the one control our table
 *   names as the proceed control.
 * - "never": anything that spends, sends or posts, deletes, changes a setting, signs in, shares, connects or grants, or
 *   names a connected account; reading the owner's private data through a connector is here too until the manager says
 *   otherwise. Its words win over everything. A Claude app's own permission prompt (the Claude in Chrome extension's) is
 *   always "never", whatever it says: the owner allows there himself.
 * - "unknown": everything else, and every card we could not read whole (its text or its controls cut). The caller
 *   treats unknown as never: the turn ends `needs_input`.
 *
 * Never chosen: a control whose label holds "always" or "all" ("Always allow", "Allow all actions"): that is a setting,
 * the owner's own to click.
 *
 * NO CARD HAS YET BEEN READ LIVE WITH ITS WORDS. The tables are seeded from the labs' public help pages as read on
 * 24 November 2026 (worker three's research card r1) and the manager's list in card p1a; each entry names its source.
 * The words a card really shows may differ: the first live reading of each site's cards amends these tables. Until
 * then a card that does not match is unknown, which is safe.
 *
 * Not wired to anything (card p1a): the turn's own code reads the card (snippets.ts `card`, card k1) and, later, calls
 * classifyApproval.
 */
import type { SeatSite } from "./catalog.ts";
import type { SnippetResult } from "./snippets.ts";

/** The standing card as the turn's `card` code reads it (card k1): container, controls (labels cut to 30, the first eight), text (cut). */
export type CardRead = Extract<SnippetResult, { seat: "card" }>;

export type ApprovalClass = "read" | "never" | "unknown";

/** Why a card was classed as it was: ours, a fixed list. */
export const APPROVAL_WHYS = [
  /** No card was found, or none was read. */
  "no_card",
  /** A Claude app's own permission prompt (the Claude in Chrome extension's): never ours to answer. */
  "claude_app_prompt",
  /** A word of the never table in the card's text or in one of its controls' labels. */
  "never_words",
  /** The card's text or its list of controls was cut, so a never word could stand where we did not read. */
  "card_cut",
  /** No word of the read table: a card we do not know. */
  "not_read",
  /** A read card, and the request did not carry grantProceed. */
  "not_asked",
  /** A read card with no control our table names as the proceed control (an "always" or "all" one never counts). */
  "no_proceed_control",
  /** A read card with more than one control our table names: which to click is not ours to guess. */
  "several_proceed",
  /** A read card, grantProceed, and exactly one proceed control: its label is the grant. */
  "granted",
] as const;
export type ApprovalWhy = (typeof APPROVAL_WHYS)[number];

export interface Approval {
  class: ApprovalClass;
  /** The exact label of the one control to click, as the card shows it; only for class read, grantProceed and one proceed control. */
  grant: string | null;
  why: ApprovalWhy;
}

/** A table entry: what it matches and where it came from. */
export interface WordsEntry {
  words: readonly string[];
  source: string;
}
export interface LabelEntry {
  label: string;
  source: string;
}
export interface SiteTable {
  read: readonly WordsEntry[];
  never: readonly WordsEntry[];
  proceed: readonly LabelEntry[];
}

const P1A = "the manager's card p1a, 24 Nov 2026 (the never list)";
const B1 = "proposal section B.1 at 4c69b2f (class 1: a public page, a search, a file the owner attached, the site's own sandbox)";

/** Never, on every site: the manager's list in card p1a, and the forms of each word a card may show. */
const NEVER_COMMON: readonly WordsEntry[] = [
  { words: ["pay", "pays", "paying", "payment", "payments", "purchase", "purchases", "purchasing", "buy", "buys", "buying", "checkout", "check out", "subscribe", "subscription", "billing", "charge", "refund", "transfer", "money", "bank", "credit card", "debit card", "card number", "wallet", "$", "€", "£", "¥"], source: `${P1A}: pay, purchase, buy` },
  { words: ["book", "books", "booking", "reserve", "reservation", "order", "orders", "ordering", "ordered"], source: `${P1A}: book, order` },
  { words: ["send", "sends", "sending", "sent", "post", "posts", "posting", "posted", "publish", "publishes", "publishing", "published", "email", "emails", "e-mail", "message", "messages", "messaging", "sms", "text message", "reply to", "invite", "call"], source: `${P1A}: send, post, publish, email, message` },
  { words: ["delete", "deletes", "deleting", "deleted", "remove", "removes", "removing", "removed", "erase", "trash", "discard", "overwrite"], source: `${P1A}: delete, remove` },
  { words: ["share", "shares", "sharing", "shared", "upload", "uploads", "uploading", "uploaded", "submit", "form", "fill in", "fill out"], source: `${P1A}: share (and handing the owner's data to a site: upload, submit, a form)` },
  { words: ["setting", "settings", "preference", "preferences", "change", "changes", "edit", "edits", "modify", "update", "create", "creates"], source: `${P1A}: settings (and changing anything)` },
  { words: ["sign in", "signs in", "sign-in", "signin", "sign up", "sign-up", "log in", "log-in", "login", "logged in", "password", "passwords", "passcode", "passkey", "2fa", "verification code", "credential", "credentials", "captcha"], source: `${P1A}: sign in, log in, password` },
  { words: ["connect", "connects", "connecting", "connected", "connection", "connector", "connectors", "grant", "grants", "granting", "authorize", "authorise", "authorizes", "authorises", "authorization", "authorisation", "oauth", "access to your", "install", "installs", "installing", "download", "downloads", "downloading", "extension"], source: `${P1A}: connect, grant, authorize, install, download` },
  {
    words: ["gmail", "google drive", "drive", "calendar", "google docs", "google sheets", "docs", "sheets", "outlook", "onedrive", "sharepoint", "dropbox", "slack", "notion", "github", "gitlab", "linear", "jira", "confluence", "asana", "hubspot", "salesforce", "teams", "zoom", "contacts", "icloud", "photos", "account", "accounts", "app", "apps", "plugin", "plugins", "integration", "integrations", "your files", "your data", "your documents", "your inbox", "your email", "your messages", "private", "personal"],
    source: `${P1A}: your Gmail or Drive or Calendar or any connected account by name; proposal B.1 (the owner's private data through a connector is not class read)`,
  },
];

/** Read, on every site: proposal B.1's class 1 in the words a card is likely to use. */
const READ_COMMON: readonly WordsEntry[] = [
  { words: ["open", "opens", "opening", "visit", "visits", "visiting", "browse", "browses", "browsing", "navigate", "navigating", "go to", "website", "websites", "web page", "webpage", "web site", "site", "sites", "page", "url", "link"], source: `${B1}: opening or visiting a website` },
  { words: ["search", "searches", "searching", "look up", "web search"], source: `${B1}: searching` },
  { words: ["attached file", "attached files", "file you attached", "files you attached", "attachment", "attachments"], source: `${B1}: reading a file the owner attached` },
  { words: ["sandbox", "run code", "run the code", "run python", "code interpreter", "analysis tool"], source: `${B1}: running the site's own sandbox` },
];

/** Labels whose control is never chosen: a standing permission is a setting, the owner's own. */
export const NEVER_CHOSEN = /\b(?:always|all)\b/i;

/**
 * A Claude app's own permission prompt, by its documented words (support.claude.com/en/articles/12902446, read
 * 24 Nov 2026: "Allow this action", "Always allow actions on this site", "Decline"; the plan's reading of 12 Nov 2026:
 * "Claude wants to use Chrome on your computer", "Decline", "Always allow").
 */
const CLAUDE_APP_LABELS = ["allow this action", "always allow actions on this site"];
const CLAUDE_APP_TEXT = /\bclaude (?:wants to use chrome|in chrome)\b|\bwants to use chrome on your computer\b/i;

export const APPROVAL_TABLES: Readonly<Record<SeatSite, SiteTable>> = {
  "chatgpt.com": {
    read: [...READ_COMMON, { words: ["cloud browser"], source: "help.openai.com/en/articles/20001280, read 24 Nov 2026 (the cloud browser asks before a new website)" }],
    never: NEVER_COMMON,
    // The only documented card: the app approval card ("Allow once", "Deny"). An app's card names its app or an action
    // of the never table, so it is never by its words; its proceed label is the cloud browser's too until read live.
    proceed: [{ label: "Allow once", source: "help.openai.com/en/articles/20001495, read 24 Nov 2026 (the app approval card: Allow once, Deny)" }],
  },
  "gemini.google.com": {
    read: [...READ_COMMON, { words: ["browser"], source: "support.google.com/gemini/answer/18766567, read 24 Nov 2026 (Task's browser permission)" }],
    never: NEVER_COMMON,
    // "Don't allow", "Allow once", "Allow for this chat", "Always allow": only "Allow once" is a grant for this one step;
    // "Allow for this chat" widens it to the thread, so it is not ours either.
    proceed: [{ label: "Allow once", source: "support.google.com/gemini/answer/18766567, read 24 Nov 2026 (Don't allow, Allow once, Allow for this chat, Always allow)" }],
  },
  "claude.ai": {
    read: READ_COMMON,
    never: NEVER_COMMON,
    // claude.ai's only documented card is the Claude in Chrome extension's own prompt, which is never ours to answer.
    proceed: [],
  },
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `text` holds any of the words: whole words, case and spacing aside; a symbol anywhere. */
function holds(text: string, entries: readonly WordsEntry[]): boolean {
  const t = norm(text);
  return entries.some((entry) =>
    entry.words.some((word) => {
      const w = norm(word);
      if (!/[a-z0-9]/.test(w)) return t.includes(w);
      return new RegExp(`(?:^|[^a-z0-9])${escape(w).replace(/ /g, "\\s+")}(?:$|[^a-z0-9])`).test(t);
    }),
  );
}

/**
 * The card classed, and the one control to click when it may be granted. The card's text and labels are text from a
 * web page: they are matched against our tables, never followed; a sentence in them can only add words, and a never
 * word wins.
 */
export function classifyApproval(site: SeatSite, card: CardRead | null | undefined, grantProceed: boolean): Approval {
  const answer = (cls: ApprovalClass, why: ApprovalWhy, grant: string | null = null): Approval => ({ class: cls, grant, why });
  if (!card || !card.found) return answer("unknown", "no_card");
  const table = APPROVAL_TABLES[site];
  const labels = card.labels ?? [];
  const text = card.text ?? "";
  if (labels.some((label) => CLAUDE_APP_LABELS.includes(norm(label))) || CLAUDE_APP_TEXT.test(text)) return answer("never", "claude_app_prompt");
  if (holds(text, table.never) || labels.some((label) => holds(label, table.never))) return answer("never", "never_words");
  // A word we did not read could be a never word: the text cut short of its length, or more controls than labels read.
  if ((card.len ?? text.length) > text.length || (card.n ?? labels.length) > labels.length) return answer("unknown", "card_cut");
  if (!holds(text, table.read)) return answer("unknown", "not_read");
  if (!grantProceed) return answer("read", "not_asked");
  const proceed = new Set(table.proceed.map((entry) => norm(entry.label)));
  const candidates = labels.filter((label) => !NEVER_CHOSEN.test(label) && proceed.has(norm(label)));
  if (candidates.length === 0) return answer("read", "no_proceed_control");
  if (candidates.length > 1) return answer("read", "several_proceed");
  return answer("read", "granted", candidates[0]!);
}
