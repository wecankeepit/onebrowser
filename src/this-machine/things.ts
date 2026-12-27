/**
 * Card TH1: the words of what a machine needs, one table. A test (`test/this-machine-th1.test.ts`) fails when a name the daemon reads by itself (`DIRECT_READS`), a program surface, a
 * seat site or a profile of the example config is added without its line here. Plain words; nothing here has a value, an address, a login or a path.
 */
import type { Surface } from "../programs/types.ts";
import type { SeatSite } from "../seats/catalog.ts";
import type { Who } from "./look.ts";

/** What stops working without a name the daemon reads by itself (`DIRECT_READS` in `node-keys/names.ts`; a name the config refers to says it by what uses it). */
export const KEY_FAILS: Readonly<Record<string, string>> = {
  NOTIFY_URL: "No notice reaches the owner's phone from this machine; a wall only it met is told to nobody.",
  GEMINI_API_KEY: "The front page's text and bmoreTGIF's models fall back or fail here, and the Payments check of that account stands still.",
  NOUS_API_KEY: "The routed models and hermes's plan-credit page fail here, and the Payments check of that account stands still.",
  MAPS_API_KEY: "bmoreTGIF cannot look places up from this machine.",
  IA_ACCESS_KEY: "The Internet Archive's Save Page Now (`ia_save`) answers an error from this machine.",
  IA_SECRET_KEY: "The Internet Archive's Save Page Now (`ia_save`) answers an error from this machine.",
  ARCHIVE_CREDENTIALS: "The Archive worker's job does not start here.",
  ARCHIVE_GATE_URL: "The Archive worker's job does not start here.",
};

/** The program surfaces' words: what stops without the program installed, or signed in, on this machine. */
export const SURFACE_FAILS: Readonly<Record<Surface, string>> = {
  "claude-code": "Turns for Claude Code are refused on this machine, and its share of the plan sits idle here.",
  codex: "Turns for Codex are refused on this machine, and its share of the plan sits idle here.",
  opencode: "Turns for OpenCode are refused on this machine, and its share sits idle here.",
  hermes: "Turns for Hermes are refused on this machine, and its figures stand still here.",
  antigravity: "Turns for Antigravity are refused on this machine, and its share of the plan sits idle here.",
};

/** The web seats' words, by site: what stops without the account signed in in Chrome on this machine. */
export const SEAT_FAILS: Readonly<Record<SeatSite, string>> = {
  "chatgpt.com": "Questions to ChatGPT through the web seat cannot be answered on this machine, and its Payments page is not read.",
  "gemini.google.com": "Questions to Gemini through the web seat cannot be answered on this machine.",
  "claude.ai": "Questions to Claude through the web seat cannot be answered on this machine, and its Payments page is not read.",
};

/**
 * What the owner would miss without each profile's sign-in on this machine, in the words of the thing (card TH1, the manager's ruling of 24 December): by profile id, as the config names it. Every
 * subscription profile of `config/profiles.example.yaml` has its own sentence here; the test asks. A profile outside the example gets `profileFails`'s line, with its plain name.
 */
export const PROFILE_FAILS: Readonly<Record<string, string>> = {
  pgcmls: "The New York Times stories on the front page and when you tap one, and the library pass that opens them.",
  bcpl: "The Wall Street Journal stories through the Baltimore County library, and the library pass that opens them.",
  chatgpt: "ChatGPT in a browser profile of its own, for the older route that does not use the web seat.",
  gemini: "Gemini in a browser profile of its own, for the older route that does not use the web seat.",
  claude: "Claude in a browser profile of its own, for the older route that does not use the web seat.",
  muse: "muse.ai pages and videos you ask for by address.",
  tapesearch: "Tapesearch pages that need its sign-in.",
  theverge: "The Verge stories on the front page and when you tap one.",
  theatlantic: "The Atlantic stories on the front page and when you tap one.",
  washingtonpost: "Washington Post stories on the front page and when you tap one.",
  baltimorebanner: "Baltimore Banner stories on the front page and when you tap one.",
  wired: "WIRED stories on the front page and when you tap one.",
  newyorker: "New Yorker stories on the front page and when you tap one.",
  aeon: "Aeon essays behind its sign-in, when you open one.",
  google: "\"Sign in with Google\" on the sites that use it, and the Google account's own pages.",
  runpod: "RunPod's console pages, when something reads them.",
  ft: "Financial Times articles behind its sign-in, when you open one.",
  "social-linkedin": "LinkedIn pages that need the sign-in, when you ask for one.",
  "social-facebook": "Facebook pages that need the sign-in, when you ask for one.",
  "social-instagram": "Instagram pages that need the sign-in, when you ask for one.",
  "social-tiktok": "TikTok pages that need the sign-in, when you ask for one.",
  "social-x": "X pages that need the sign-in, when you ask for one.",
  "social-threads": "Threads pages that need the sign-in, when you ask for one.",
  "social-nextdoor": "Nextdoor pages that need the sign-in, when you ask for one.",
  "social-familysearch": "FamilySearch records behind its sign-in, when you ask for one.",
  "social-researchgate": "ResearchGate papers behind its sign-in, when you ask for one.",
  gsearch: "Google searches for the search client from the signed-in search profile.",
  iarchive: "Internet Archive loans and the pages saved to it.",
};

/**
 * The sentence of a profile's row: its own where the table has one; else what the config reads through it (`uses`, in words: "STAT stories on the front page", "Baltimore Business Journal
 * stories on Local news"); else its plain name's general line.
 */
export function profileFails(id: string, name: string, uses: readonly string[] = []): string {
  if (PROFILE_FAILS[id] !== undefined) return PROFILE_FAILS[id]!;
  if (uses.length > 0) return `${uses.join(" and ")}.`;
  return `${name[0]?.toUpperCase() ?? ""}${name.slice(1)} pages that need its sign-in are empty or refused on this machine.`;
}

/** Things of the machine itself, with their words (the state and the look are made by `look.ts`). */
export const SYSTEM_THINGS: Readonly<Record<"key_store" | "bridge" | "chrome" | "windows" | "extension" | "node_named", { what: string; who: Who; fails: string }>> = {
  key_store: {
    what: "This machine's key store (Keychain, or the Secret Service on Linux) answers",
    who: "at_machine",
    fails: "No key can be sent to, kept on or read from this machine, and pay-per-use keys cannot be checked.",
  },
  bridge: {
    what: "This computer is paired",
    who: "press",
    fails: "No seat or program request reaches it, no per-machine document is kept, and the other machines see it as absent.",
  },
  chrome: {
    what: "Chrome (or Chromium) is installed where the daemon looks",
    who: "at_machine",
    fails: "No profile can be started here, so nothing is read through a browser.",
  },
  windows: {
    what: "The daemon's Chromes run with windows, since a desktop is there (it started after the desktop)",
    who: "manager",
    fails: "A signed-in site may take it for another browser and ask for a sign-in or a check; one restart of the daemon gives the windows back.",
  },
  extension: {
    what: "The Claude in Chrome extension reaches Chrome on this machine",
    who: "at_machine",
    fails: "No seat turn and no browse call can run here; the seats answer \"unavailable\".",
  },
  node_named: {
    what: "This machine's config says which node it is (a `node:` line)",
    who: "manager",
    fails: "The machine is taken for the mini: it may use the mini's folders and take its holds.",
  },
};
