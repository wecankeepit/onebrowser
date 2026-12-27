/**
 * Card QF1: what the owner reads. The plain names of what is watched, and a reason with nothing in it that says where or who: a notice goes over an outside
 * service to a phone, so nothing here hands on a profile's id, an address, a host, a port or anything like a key.
 */
import type { ResolvedConfig } from "../config/load.ts";
import { scrubEmails } from "../front-page/extract.ts";
import { ownZone } from "../config/zone.ts";

/** Sites by the id of their profile or site block (`social-` aside). One without a line here goes by its page source's label, else by no name at all. */
const SITES: Readonly<Record<string, string>> = {
  aeon: "Aeon",
  baltimorebanner: "The Baltimore Banner",
  bcpl: "the Baltimore County library",
  bizjournals: "the Baltimore Business Journal",
  chatgpt: "ChatGPT",
  claude: "Claude",
  facebook: "Facebook",
  familysearch: "FamilySearch",
  ft: "the Financial Times",
  gemini: "Gemini",
  google: "Google",
  gsearch: "the Google search profile",
  iarchive: "the Internet Archive",
  instagram: "Instagram",
  jewishtimes: "the Baltimore Jewish Times",
  linkedin: "LinkedIn",
  newscientist: "New Scientist",
  newyorker: "The New Yorker",
  muse: "muse.ai",
  nextdoor: "Nextdoor",
  nytimes: "The New York Times",
  pgcmls: "the Prince George's County library",
  researchgate: "ResearchGate",
  runpod: "RunPod",
  statnews: "STAT",
  substack: "Substack",
  tapesearch: "Tapesearch",
  theatlantic: "The Atlantic",
  theverge: "The Verge",
  threads: "Threads",
  tiktok: "TikTok",
  washingtonpost: "The Washington Post",
  wired: "WIRED",
  wsj: "The Wall Street Journal",
  x: "X",
};

/** A library pass by what it is for: the recipe that renews it. */
const PASSES: Readonly<Record<string, string>> = {
  "bcpl-wsj": "The Wall Street Journal through the library",
  "pgcmls-nytimes": "The New York Times through the library",
};

const ENGINES: Readonly<Record<string, string>> = {
  assessor_lookup_md: "Maryland's property records",
  court_search_md: "Maryland's court records",
  google: "Google's search",
  google_images: "Google's image search",
  google_videos: "Google's video search",
  ia_scholar: "The Internet Archive's search of papers",
  license_search_md_physicians: "Maryland's register of physicians",
  obituary_findagrave: "The search on Find a Grave",
  obituary_legacy: "The obituary search on Legacy",
  obituary_tributearchive: "The obituary search on Tribute Archive",
  people_familytreenow: "The people search on FamilyTreeNow",
  people_fastpeoplesearch: "The people search on FastPeopleSearch",
  people_truepeoplesearch: "The people search on TruePeopleSearch",
  property_blockshopper: "The property search on BlockShopper",
  quodb: "The film dialogue search on QuoDB",
  reverse_image_bing: "Bing's search by picture",
  reverse_image_yandex: "Yandex's search by picture",
  tapesearch: "The podcast search on Tapesearch",
};

const own = (table: Readonly<Record<string, string>>, id: string): string | null => (Object.hasOwn(table, id) ? table[id]! : null);

/** A site by its plain name; null where nobody has given it one, never its id. */
export function siteName(id: string, config: Pick<ResolvedConfig, "front_page">): string | null {
  return own(SITES, id.replace(/^social-/, "")) ?? config.front_page?.sources.find((source) => source.id === id || source.profile === id)?.label ?? null;
}
export const signInLabel = (id: string, config: Pick<ResolvedConfig, "front_page">): string => {
  const name = siteName(id, config);
  return name ? `The sign-in to ${name}` : "A sign-in kept here";
};
export const passLabel = (recipe: string, id: string, config: Pick<ResolvedConfig, "front_page">): string => {
  const name = own(PASSES, recipe);
  if (name) return name;
  const site = siteName(id, config);
  return site ? `The renewal at ${site}` : "A renewal kept here";
};
/** The programs, as the owner calls them. */
const PROGRAMS: Readonly<Record<string, string>> = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", hermes: "Hermes", antigravity: "Antigravity" };
export const programLabel = (surface: string): string => own(PROGRAMS, surface) ?? "A program";
export const engineLabel = (id: string): string => own(ENGINES, id) ?? "A search engine";

export const NO_REASON = "no reason was kept";
const GONE = "…";

/** A word that can be read out: letters with an apostrophe or a hyphen, a short number with its unit. Whatever has a dot, a colon, a slash or digits among its letters is not one. */
function plainWord(word: string): boolean {
  if (/^\d{1,3}(?:,\d{3})*(?:%|s|ms|h|d|min|MB|GB|KB)?$/.test(word)) return true;
  if (!/^\p{L}[\p{L}'’-]*$/u.test(word) || word.length > 30) return false;
  // A made-up string of letters changes between small and capital more often than a name does (YouTube, JavaScript, ChatGPT).
  return word.split("-").every((part) => part.length <= 20 && (part.match(/\p{Ll}\p{Lu}/gu) ?? []).length <= 1);
}

/** Card PA1: a failure of the AI that sorts a page's stories (a run's reason that begins `model: `) is never put down to the site the stories came from. */
function aiWhy(words: string): string {
  const status = /\bHTTP (\d{3})\b/.exec(words)?.[1];
  if (status) return `the AI that sorts it ${Number(status) < 500 ? "refused" : "was out of order"} (${status})`;
  if (/did not answer within/.test(words)) return "the AI that sorts it did not answer in time";
  return /could not be reached/.test(words) ? "the AI that sorts it could not be reached" : "the AI that sorts it gave no usable answer";
}

/** What the owner reads as the cause: the common ones in plain words, else the reason itself with every word left out that could be an address, a host, a port, a path or a key. */
export function plainWhy(raw: string | null | undefined): string {
  const words = scrubEmails(String(raw ?? "")).replace(/\s+/g, " ").trim();
  if (words === "") return NO_REASON;
  if (words.startsWith("model: ")) return aiWhy(words);
  if (/\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED)\b/.test(words)) return "this machine's line was down";
  if (/\b(login_required|signed_out|auth_required)\b|signed out|not signed in|asks? (?:you )?to sign in|sign-in page/i.test(words)) return "signed out";
  const refused = /(?:answered|HTTP|status) (4\d\d|5\d\d)\b/i.exec(words);
  if (refused) return Number(refused[1]) < 500 ? `the site refused (${refused[1]})` : `the site was out of order (${refused[1]})`;
  // Card IS1: an engine resting on a bot check (the weekly check answers "not checked: challenge").
  if (/not checked: challenge/i.test(words)) return "the site shows a bot check";
  if (/captcha|challenge|human check|press and hold|cf_/i.test(words)) return "a check stands in the way";
  if (/^(no stor|no links|nothing to read)|no story links|page had no/i.test(words)) return "the page had no stories";
  if (/\b(ETIMEDOUT|ESOCKETTIMEDOUT|ERR_(?:CONNECTION_)?TIMED_OUT)\b/.test(words)) return "it did not answer in time";
  if (/\b(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ERR_CONNECTION_\w+)\b/.test(words)) return "it could not be reached";
  const list = words
    .replaceAll("[email]", GONE)
    // What stands in quotes is another's text (a page's, an account's).
    .replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, GONE)
    .replace(/\b(?:bearer|basic)\s+\S+/gi, GONE)
    .replace(/\b((?:host(?:name)?|server|proxy|user(?:name)?|account|token|key|secret|password|passphrase|cookie|code|pin|port|id)s?)(\s*[:=]\s*|\s+(?=\S*\d))\S+/gi, `$1 ${GONE}`)
    .replace(/\b(host(?:name)?)\s+(?!(?:is|was|did|has|could|not|and|or)\b)\S+/gi, `$1 ${GONE}`)
    .split(" ");
  // A path may have spaces in it: all from its start to the last word with a slash goes.
  const from = list.findIndex((word) => /^[("'[]*(?:~|[A-Za-z]:\\|\/)./.test(word));
  if (from >= 0) {
    const to = list.findLastIndex((word) => /[/\\]/.test(word));
    list.splice(from, Math.max(1, to - from + 1), GONE);
  }
  const kept = list.flatMap((word) => {
    const [, open, core, close] = /^([("'[]*)(.*?)([)"'\].,;:!?]*)$/u.exec(word)!;
    const parts = core!.split("_").filter(Boolean);
    return parts.length > 0 && parts.every(plainWord) ? [`${open}${parts.join(" ")}${close}`] : [GONE];
  });
  const plain = kept.filter((word, i) => word !== GONE || kept[i - 1] !== GONE).join(" ").replace(/^…\s*|\s*…$/g, "").replace(/[\s,;:]+$/, "");
  if ((plain.match(/\p{L}{2,}/gu) ?? []).length < 2) return NO_REASON;
  return plain.length > 120 ? `${plain.slice(0, 117).trimEnd()}...` : plain;
}

/** A day as the owner reads it: "20 December", in Baltimore's time. */
export const dayWords = (at: string): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: ownZone() }).format(new Date(at));
