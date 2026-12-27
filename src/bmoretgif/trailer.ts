/**
 * The trailer companion, M40 v2 (plans 4b9dd55 and 3522484): a YouTube video
 * offered beside a happening only when one of the humans who will draw
 * attention at it (performer, artist, speaker, host) is, with high
 * confidence, one of the humans centred in the video; the most viewed of the
 * videos that pass. A curator's own YouTube link is taken first and skips
 * the search; a happening with no named human gets one only that way.
 *
 * One results page read on anon per happening, its videos numbered from the
 * extraction (title, channel, views, age, as the page shows them), and one
 * model call that names the matched human on both sides. The code keeps a
 * video only when the model names a human of the happening's own, says it
 * is confident, and the video is the most viewed of those it accepted.
 *
 * Plan d14be3c (run 25: a playwright's short about another play taken over
 * the theatre's own video of the premiere): the own page's video, played in
 * its frames or linked, comes first, before any search. The search ranks a
 * video about this happening itself (its title, place, dates) above one
 * centred on its person, confident on either, and keeps the first kind over
 * views. The link reads "youtube" whatever the video is about (the owner's
 * ruling, be9bba5; until then a person's said "<the person> on youtube").
 */
import type { TgifExtracted } from "./extract.ts";

/** A video as the results page shows it. */
export interface Video {
  n: number;
  url: string;
  title: string;
  channel: string | null;
  views: number | null;
  age: string | null;
}

export interface Trailer {
  url: string;
  title: string | null;
  channel: string | null;
  views: number | null;
  /** The human it shares with the happening; null for a curator's own link, the own page's, or a video about the happening. */
  human: string | null;
  from: "own-page" | "curator" | "search";
  /** Plan d14be3c: a search's video about the happening itself, or centred on its person; absent before it (a human named was a person's). */
  about?: "happening" | "person";
}

export function trailerLabel(_trailer: Pick<Trailer, "human" | "from" | "about">): string {
  return "youtube";
}

/** A YouTube video's address as one canonical watch page; null for anything else. */
export function youtubeVideoUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else id = /^\/(?:shorts|embed|live)\/([^/?#]+)/.exec(u.pathname)?.[1] ?? null;
  }
  return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

/** An act's name as a query's phrase: its own words, quoted, its own quotation marks dropped. */
const phrase = (name: string): string => name.replace(/["“”]/g, "").replace(/\s+/g, " ").trim();

/**
 * An act's name as the search takes it (plan 90790e5): its phrase, less ", <its instrument or role>" in lower case
 * after a comma, as a programme lists its players ("Claus Hierluksch, soprano saxophone" is "Claus Hierluksch").
 */
export function actName(name: string): string {
  return phrase(name).replace(/,\s+[a-z][a-z .'’-]*$/, "").trim();
}

/** Does a results page name one of the acts: a video's title or channel carrying one's name, whole words. */
export function namesAnAct(videos: readonly Pick<Video, "title" | "channel">[], humans: readonly string[]): boolean {
  return actsNamed(videos, humans).length > 0;
}

/** An ensemble's size or kind (plan 90790e5): not needed for a name to match, so "Liam Herbie Quartet" names "Liam Herbie Quintet". */
const ENSEMBLE_WORDS = new Set(["duo", "trio", "quartet", "quintet", "sextet", "septet", "octet", "band", "ensemble", "orchestra"]);

/** An act's name as a page must say it: its own words less its ensemble's word, unless that leaves no word of its own. */
function matchable(act: string): string {
  const words = fold(act).split(" ").filter(Boolean);
  const core = words.filter((w) => !ENSEMBLE_WORDS.has(w));
  return (core.some((w) => !ARTICLES.has(w)) ? core : words).join(" ");
}

/** The acts a results page names: by a video's title or channel carrying the name's whole words. */
export function actsNamed(videos: readonly Pick<Video, "title" | "channel">[], humans: readonly string[]): string[] {
  const said = videos.map((v) => ` ${fold(`${v.title} ${v.channel ?? ""}`)} `);
  return humans.filter((act) => {
    const name = matchable(act);
    return name !== "" && said.some((words) => words.includes(` ${name} `));
  });
}

/**
 * The owner's own method (plan 260e341, after fa47d4e (2): each act quoted and OR'd, never the venue, whose name a
 * results page matches as words; "Crazy Apes Alive Internet Theory Zen West" found none of run 51's acts): the acts' names quoted and OR'd, with "Baltimore" only when a name is
 * ambiguous: one word after a leading article ("Muscle", "Pearl", "Brittany", "Arbouretum": plan 90790e5), or two that
 * are both ordinary English ("Poker Star", "The Crowd Scene"), is a phrase YouTube has other videos of; a full name
 * ("Lenore Raphael", "Ron White": plan 1bcf553), a third word, a handle, a digit or a word not on the list ("Nervous
 * Verbs", "Alive Internet Theory") is the act's own. A first cut, its lists short: it errs toward a bare search,
 * and a "Baltimore" search that keeps nothing is tried once bare (trailerBySearch).
 */
const COMMON = new Set(
  (
    "a about after again air all alone american angel angels animal apple art baby back bad band bar battle bay beach bear beast " +
    "beat bed bell best big bird birds black blood bloodshot blue boat body bone book born box boy boys brain bread break bright " +
    "broadside broken brother brothers brown bug burn buzz cake call camp candy car card care cat catch chain change child children " +
    "city clay clean clear climb clock cloud club coal coast cold color come consumer cool cop core cosmic country cover cow crash " +
    "crazy cream credit crew crime cross crow crowd crown cry crystal cult culture cup cursed cut dance dark day dead deal dear " +
    "death deep denouement desert devil diamond dirty doctor dog dogs doll door down dream dreams dress drink drive drop drum dry " +
    "dust early earth east easy echo edge electric empire end energy eternal ever every everything evil eye eyes face fall family " +
    "fan fast fat father fear feel ferment fibbing field fight fire first fish flame flower fly fog food fool force forest forever " +
    "free fresh friday friend friends front fruit full fun funeral future game garden gas gasket gate ghost giant girl girls glass " +
    "glory go god gods gold golden good grab grand grass gray great green grey ground guard gun guy hair half hall hand happy hard " +
    "hate head heart heat heaven heavy hell hero high hill history hole home honey hope horse hot hour house human hunter ice idea " +
    "image iron island jade jam jazz jealous joy jump june junior just key kid kids kill killer king kiss kitchen knife lady lake " +
    "land last late law lazy leaf left life light line lion little live lizard local locality lone long lord loss lost loud love " +
    "low luck lucky machine mad magic main man many map march market mask master matter may mean metal middle midnight milk mind " +
    "mirror miss modern money monkey monster moon morning mother motor mountain mouse mouth move moves mud music name nature near " +
    "neon nerve new news nice night nine no noise north nothing number ocean off oil old one open orange order other out over pain " +
    "paper paradise park party past peace people perfect pet phone picture pink pirate place plague plan planet play player plastic " +
    "poet point poison poker pool poor power pretty prince punk pure purple queen quiet rabbit radio rain rat raw real red rest " +
    "revenge rich ride right ring river road rock rocket roll roof room root rose round royal run rush sad safe saint salon salt " +
    "same sand saturday scene school sea season second secret seven shadow shark sharp shine ship shock shop short show sick side " +
    "signal silent silver simple sister sisters six sky slave sleep slim slow small smoke snake snow soft soldier son song soul " +
    "sound south space spirit spring square star stars state steel stone stop storm story strange street strong sugar summer sun " +
    "sunday super sweet swim system table tail talk tea teen ten thunder tiger time tiny today tomorrow tongue top tower town toy " +
    "train tree trip trouble true truth tugboat tv twin two under united up urban vein velvet village virgin voice wall war warm " +
    "water wave way west wet white whiskey wild wind window wine winter witch wolf woman women wood world worry wreck wrecks year " +
    "yellow young youth zero"
  ).split(" "),
);
/** Is this act's name ambiguous on YouTube: one word, or two ordinary ones, after a leading article. */
export function ambiguousName(name: string): boolean {
  if (/[@\d]/.test(name)) return false;
  const words = fold(name).split(" ").filter(Boolean);
  if (words[0] === "the" || words[0] === "a" || words[0] === "an") words.shift();
  if (words.length === 0 || words.length > 2) return false;
  if (words.every((w) => COMMON.has(w))) return true;
  // One word is ambiguous, whatever it is ("Muscle", "Boats!", "Pearl": plan 90790e5); a first name and a surname are
  // the person's own (plan 1bcf553: Lenore Raphael, Hilliard Greene).
  return words.length === 1;
}

/** An event's own kind of word: a title of these and ordinary words names a kind of happening, not this one. */
const EVENT_WORDS = new Set(
  (
    "annual brewfest celebration chili class club concert conference cook dinner exhibit exhibition fair fest festival " +
    "fundraiser gala happy hour industry launch lecture makers meetup mixer opening panel reading reception release " +
    "salon screening series session slam social tasting tour trivia workshop"
  ).split(" "),
);
const ARTICLES = new Set(["a", "an", "the", "of", "and", "at", "in", "on", "with", "for", "to", "by", "must", "s"]);

/** The title to quote beside these acts: distinctive, with a word none of their names has ("Nervous Verbs, Poker Star" has none); else "". */
export function titleOwn(title: string, acts: readonly string[]): string {
  const own = phrase(title);
  if (!own || !distinctiveTitle(own)) return "";
  const named = new Set(acts.flatMap((act) => fold(act).split(" ")));
  return fold(own).split(" ").some((w) => w && !ARTICLES.has(w) && !named.has(w)) ? own : "";
}

/**
 * Is a happening's title its own phrase, to be quoted beside its acts (plan 1bcf553: "Pique Collective" OR "John
 * Barleycorn Must Die" found the company's channel): three words or more besides its articles, one of them neither
 * ordinary English nor an event's kind of word ("barleycorn"); never "Opening Reception" or "Industry Night".
 */
export function distinctiveTitle(title: string): boolean {
  const words = fold(title).split(" ").filter((w) => w && !ARTICLES.has(w));
  return words.length >= 3 && words.some((w) => !COMMON.has(w) && !EVENT_WORDS.has(w) && !/^\d+$/.test(w));
}

/**
 * The results page for these acts (up to five) by the owner's method, the happening's own title quoted after them
 * when it is distinctive and says more than their names (titleOwn): "Baltimore" only when an act is ambiguous, and
 * never when `bare`.
 */
export function actsSearchUrl(acts: readonly string[], title = "", bare = false): string | null {
  const names = acts.map(phrase).filter(Boolean).slice(0, 5);
  if (names.length === 0) return null;
  const own = titleOwn(title, names);
  const quoted = own ? [...names, own] : names;
  const query = `${quoted.map((name) => `"${name}"`).join(" OR ")}${!bare && names.some(ambiguousName) ? " Baltimore" : ""}`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}

/** The channels on a results page named as one of the acts (a video's channel link whose words are the act's name), as their videos tabs. */
export function actChannelsOn(links: readonly { url: string; text: string }[], acts: readonly string[]): string[] {
  const names = new Set(acts.map(fold).filter(Boolean));
  return channelsOn(links.filter((l) => names.has(fold(l.text.replace(/^go to channel\s+/i, "")))));
}

/**
 * A channel's videos by popularity, the most viewed first, renumbered (plan 260e341: the owner sorts an act's own
 * channel so). Its videos tab cannot be sorted by its address: `?sort=p` is ignored (measured 6 November on anon, the
 * Remy Pierre Band's tab came back newest first, 168, 218, 61, 227, 837 views), so the tab's videos are ordered here.
 */
export function byPopularity(videos: readonly Video[]): Video[] {
  return [...videos].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).map((video, i) => ({ ...video, n: i + 1 }));
}

/** One YouTube page read for a trailer: its videos, its links when given, and whether it was read; null when no read more is made. */
export type TrailerLook = (url: string, channel: boolean) => Promise<{ videos: Video[]; read: boolean; links?: { url: string; text: string }[] } | null>;

/** What a trailer search found: the trailer, and whether an act's own search or an act's channel found it. */
export interface TrailerFound {
  trailer: Trailer | null;
  byAct: boolean;
  byChannel: boolean;
}

/** A trailer search's options: the channels read already (the listing's), the happening's title, its venue and place. */
export interface TrailerSearch {
  read?: readonly string[];
  title?: string;
  /** The card's venue and place names: an act that is one of them is no act (plan 90790e5: "Peabody Heights Brewery"). */
  venue?: readonly (string | null | undefined)[];
}

/**
 * The first step of a happening's trailer search, the owner's method (plans a5c0cfd (d), 260e341, 1bcf553 and
 * 90790e5): the acts' page (actsSearchUrl, its distinctive title among them), judged when one of its videos names an
 * act or the title. Kept: the trailer, and `rest` null. Else `rest` is the continuation, for collation to run
 * once every card has had its first step, so the cap on searches cuts a follow-up and never a first search: the act's
 * own channel on the acts' page, read and judged by its videos' popularity; the acts' page tried once bare when it
 * carried "Baltimore" (run 57's Lenore Raphael and Hilliard Greene); one search per act, the first two, the first page
 * naming an act, or its act's channel, judged, and the next act searched when the page named only an ambiguous one
 * (run 58's Muscle, Pearl); and when no page named an act, the acts' page judged as it is. A channel already read
 * (`read`: the one the listing links) is not read again, nor any page; once reads stop (`look` answers null),
 * nothing more. The acts are taken as actName gives them, each once, none the card's venue or place.
 */
export function trailerFirst(
  actsGiven: readonly string[],
  look: TrailerLook,
  judge: (videos: readonly Video[]) => Promise<Trailer | null>,
  options: TrailerSearch = {},
): Promise<TrailerFound & { rest: (() => Promise<TrailerFound>) | null }> {
  return searchFor(actsGiven, look, judge, options, false);
}

/** The search's steps; `channelFirst` reads the act's channel on the acts' page before the page is judged, as before the two passes. */
async function searchFor(
  actsGiven: readonly string[],
  look: TrailerLook,
  judge: (videos: readonly Video[]) => Promise<Trailer | null>,
  options: TrailerSearch,
  channelFirst: boolean,
): Promise<TrailerFound & { rest: (() => Promise<TrailerFound>) | null }> {
  const title = options.title ?? "";
  const places = new Set((options.venue ?? []).filter((v): v is string => typeof v === "string").map(fold).filter(Boolean));
  // Each act once, as first named; none the card's venue or place.
  const acts = actsGiven.map(actName).filter((act, i, all) => act && !places.has(fold(act)) && all.findIndex((other) => fold(other) === fold(act)) === i);
  const seen = new Set(options.read ?? []);
  const none: TrailerFound = { trailer: null, byAct: false, byChannel: false };
  const ownTitle = titleOwn(title, acts);
  const names = (videos: readonly Video[]) => namesAnAct(videos, acts) || (ownTitle !== "" && videos.some((v) => namesTitle(ownTitle, `${v.title} ${v.channel ?? ""}`)));
  // A results page's act channel, read and judged: its trailer, null when none is kept, undefined when reads stop.
  const channelOf = async (links: readonly { url: string; text: string }[] | undefined): Promise<Trailer | null | undefined> => {
    const channel = actChannelsOn(links ?? [], acts).find((url) => !seen.has(url));
    if (!channel) return null;
    seen.add(channel);
    const got = await look(channel, true);
    if (got === null) return undefined;
    return namesAnAct(got.videos, acts) ? judge(byPopularity(got.videos)) : null;
  };
  type Tried = { stop: true } | { stop: false; trailer: Trailer | null; byChannel: boolean; named: boolean; videos: Video[] };
  // A follow-up's results page: its act's channel first, else the page when it names one; null for a page read already.
  const one = async (url: string): Promise<Tried | null> => {
    if (seen.has(url)) return null;
    seen.add(url);
    const page = await look(url, false);
    if (page === null) return { stop: true };
    const onChannel = await channelOf(page.links);
    if (onChannel === undefined) return { stop: true };
    if (onChannel) return { stop: false, trailer: onChannel, byChannel: true, named: true, videos: page.videos };
    const named = names(page.videos);
    return { stop: false, trailer: named ? await judge(page.videos) : null, byChannel: false, named, videos: page.videos };
  };
  const combined = actsSearchUrl(acts, title);
  if (!combined) return { ...none, rest: null };
  seen.add(combined);
  const searched = await look(combined, false);
  if (!searched) return { ...none, rest: null };
  if (channelFirst) {
    const onChannel = await channelOf(searched.links);
    if (onChannel === undefined) return { ...none, rest: null };
    if (onChannel) return { trailer: onChannel, byAct: false, byChannel: true, rest: null };
  }
  const named = names(searched.videos);
  const kept = named ? await judge(searched.videos) : null;
  if (kept) return { trailer: kept, byAct: false, byChannel: false, rest: null };
  const rest = async (): Promise<TrailerFound> => {
    // Read already when `channelFirst`: then it answers null, the channel seen.
    const onChannel = await channelOf(searched.links);
    if (onChannel === undefined) return none;
    if (onChannel) return { trailer: onChannel, byAct: false, byChannel: true };
    let anyNamed = named;
    if (searched.read) {
      // Once in all: an act's own "Baltimore" page is searched only after this.
      const bare = actsSearchUrl(acts, title, true)!;
      if (bare !== combined) {
        const again = await one(bare);
        if (again?.stop) return none;
        if (again?.trailer) return { trailer: again.trailer, byAct: false, byChannel: again.byChannel };
        anyNamed = anyNamed || Boolean(again?.named);
      }
      for (const act of acts.slice(0, 2)) {
        const page = await one(actsSearchUrl([act])!);
        if (!page) continue;
        if (page.stop) return none;
        if (!page.named) continue;
        anyNamed = true;
        if (page.trailer) return { trailer: page.trailer, byAct: true, byChannel: page.byChannel };
        // Named by an ambiguous act alone (run 58's "Muscle": anatomy lessons): the next act is searched.
        const by = actsNamed(page.videos, acts);
        if (by.length > 0 && by.every(ambiguousName)) continue;
        return none;
      }
    }
    return { trailer: anyNamed ? null : await judge(searched.videos), byAct: false, byChannel: false };
  };
  return { ...none, rest };
}

/**
 * The whole search for one happening at once, as collation calls it before the two passes (plan 90790e5): the act's
 * channel on the acts' page read before the page is judged, as before, then the continuation. `venue`: the card's
 * venue and place names.
 */
export async function trailerBySearch(
  acts: readonly string[],
  look: TrailerLook,
  judge: (videos: readonly Video[]) => Promise<Trailer | null>,
  read: readonly string[] = [],
  title = "",
  venue: readonly (string | null | undefined)[] = [],
): Promise<TrailerFound> {
  const first = await searchFor(acts, look, judge, { read, title, venue }, true);
  return first.rest ? first.rest() : { trailer: first.trailer, byAct: first.byAct, byChannel: first.byChannel };
}

/**
 * A YouTube channel's videos tab (fa47d4e (2), 300e352's low card): its address from a link to the channel in any of
 * its forms — /@handle, /channel/UC…, /c/…, /user/… and their tabs — read as that act's videos, before any search. Null
 * for anything else (a video, a search, another site's profile: an Instagram link is never a channel).
 */
export function channelVideosUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !/^(?:(?:www|m)\.)?youtube\.com$/i.test(u.hostname)) return null;
  const m = /^\/(@[A-Za-z0-9._-]{3,30}|channel\/UC[A-Za-z0-9_-]{22}|(?:c|user)\/[A-Za-z0-9._-]{1,100})(?:\/[A-Za-z]*)?\/?$/.exec(u.pathname);
  return m ? `https://www.youtube.com/${m[1]}/videos` : null;
}

/** The channels a page links, each once, as their videos tabs, in its order. */
export function channelsOn(links: readonly { url: string }[]): string[] {
  return [...new Set(links.map((l) => channelVideosUrl(l.url)).filter((url): url is string => url !== null))];
}

/** "1.2M views", "48K views", "3,401 views", "No views", and a results page's short form "38 10d ago", "10K 5mo ago": a number, or null. */
export function parseViews(text: string): number | null {
  const m = /([\d.,]+)\s*([KMB])?\s+views?\b(?!\s+full)/i.exec(text) ?? SHORT_VIEWS.exec(text);
  if (!m) return /\bno views\b/i.test(text) ? 0 : null;
  const n = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  const scale = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] ?? "").toUpperCase() as "K" | "M" | "B"] ?? 1;
  return Math.round(n * scale);
}

/** Run 26: results drawn as "38 10d ago" or "267 Streamed 2w ago", the count before the age, no word "views". */
const SHORT_AGE = "(?:sec|min|hr|wk|yr|mo|s|m|h|d|w|y)s?";
const SHORT_VIEWS = new RegExp(`(?:^|\\n)\\s*([\\d.,]+)\\s*([KMB])?\\s+(?:streamed\\s+)?\\d+\\s*${SHORT_AGE}\\s+ago\\b`, "i");
const AGE = new RegExp(`\\b\\d+\\s*(?:(?:second|minute|hour|day|week|month|year)s?|${SHORT_AGE})\\s+ago\\b`, "i");

/**
 * Words that are never a video's title (run 26: 304 of 382 titles were these): a thumbnail's length or "now playing",
 * its "true", a playlist's count.
 */
const NOT_A_TITLE = /^(?:\d{1,2}(?::\d{2}){1,2}(?:\s+now playing)?|now playing|true|false|\d+\s+videos?|shorts|live|new|cc)$/i;

const titleOf = (words: string) => words.replace(/\s+/g, " ").trim();

/** An advertisement's own link (run 51's Gasket page: Fios's and Intuit's), never a result's. */
const AD_HOST = /(?:^|\.)(?:googleadservices\.com|doubleclick\.net|googlesyndication\.com)$/i;
const isAd = (url: string): boolean => {
  try {
    return AD_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};
const SPONSORED = /(?:^|\n)\s*sponsored\s*(?:\n|$)/i;

/**
 * The videos on a results page, in its order, at most `max`, and how many it showed with no title to be read. Each
 * watch link once, never a playlist's (its words are the list's), a radio mix's being its video's; its title the longest of its link's words and the
 * words after each of its markers on that line (run 26: a link keeps its first words, a thumbnail's "1:05 Now
 * playing" or "true", while the title follows its second marker); the channel, views and age from the words after
 * it, up to the next video.
 */
export function videoResults(page: Pick<TgifExtracted, "text" | "links">, max = 12): { videos: Video[]; untitled: number } {
  const byNumber = new Map(page.links.map((l) => [l.n, l]));
  const markers = [...page.text.matchAll(/⟦(\d+)⟧/g)].map((m) => {
    const link = byNumber.get(Number(m[1]));
    const watch = link ? youtubeVideoUrl(link.url) : null;
    // A playlist's row links its first video with the list (list=PL…); a radio mix's (list=RD…&start_radio=1) is the
    // video itself, as YouTube now links its leading results (run 50: the Remy Pierre Band's three, all dropped).
    const video = link && (!/[?&]list=/.test(link.url) || /[?&]list=RD/.test(link.url)) ? watch : null;
    return { at: m.index!, end: m.index! + m[0].length, link, video, watch, ad: Boolean(link && isAd(link.url)) };
  });
  // A video's block runs from its first link (its thumbnail, as a results page draws it) to the next video's,
  // playlist's or advertisement's: neither a playlist's words nor an ad's are the video before it (run 51's Gasket
  // page: the Intuit ad's "Sponsored" in the 11.7.23 set's block dropped the set as an ad).
  const videos: Video[] = [];
  const seen = new Set<string>();
  let untitled = 0;
  for (let i = 0; i < markers.length && videos.length < max; i++) {
    const here = markers[i]!;
    if (!here.video || seen.has(here.video)) continue;
    // An advertisement's own "Watch" button: a video link straight after an ad's links and its "Sponsored".
    const previous = markers[i - 1];
    if (previous?.ad && SPONSORED.test(page.text.slice(previous.end, here.at))) continue;
    seen.add(here.video);
    let j = i + 1;
    while (j < markers.length && !markers[j]!.ad && (markers[j]!.watch === null || markers[j]!.video === here.video)) j++;
    const block = markers.slice(i, j);
    const words = page.text.slice(here.end, markers[j]?.at ?? page.text.length).replace(/⟦(img )?\d+⟧/g, " ");
    // An advertisement among the results is no result.
    if (SPONSORED.test(words)) continue;
    const own = block.filter((m) => m.video === here.video);
    const lineAfter = (m: (typeof markers)[number]) => page.text.slice(m.end, (page.text.indexOf("\n", m.end) + 1 || page.text.length + 1) - 1).replace(/⟦(img )?\d+⟧/g, " ");
    const title = [...own.map((m) => m.link!.text), ...own.map(lineAfter)]
      .map(titleOf)
      .filter((t) => t && !NOT_A_TITLE.test(t))
      .sort((a, b) => b.length - a.length)[0];
    if (!title) {
      untitled++;
      continue;
    }
    const channelLink = block.find((m) => m.link && /youtube\.com\/(@|channel\/|c\/|user\/)/i.test(m.link.url));
    const channel = channelLink ? channelLink.link!.text.replace(/^go to channel\s+/i, "").trim() || titleOf(lineAfter(channelLink)) || null : null;
    videos.push({ n: videos.length + 1, url: here.video, title: title.slice(0, 200), channel, views: parseViews(words), age: AGE.exec(words)?.[0] ?? null });
  }
  return { videos, untitled };
}

/**
 * A channel's videos tab (channelVideosUrl) read as a results page is (fa47d4e (2)): its rows carry no channel link
 * of their own, so each video is the channel's, named by the page's title ("Remy Pierre Band - YouTube").
 */
export function channelVideos(page: Pick<TgifExtracted, "title" | "text" | "links">, max = 12): { videos: Video[]; untitled: number } {
  const name = page.title.replace(/\s*-\s*YouTube\s*$/i, "").trim() || null;
  const results = videoResults(page, max);
  return { ...results, videos: results.videos.map((video) => ({ ...video, channel: video.channel ?? name })) };
}

/** The videos on a results page (videoResults, without the count). */
export function videosOn(page: Pick<TgifExtracted, "text" | "links">, max = 12): Video[] {
  return videoResults(page, max).videos;
}

export const TRAILER_SCHEMA = {
  type: "OBJECT",
  properties: {
    matches: {
      type: "ARRAY",
      description: "every video about this happening itself, and every video centred on a person who will draw attention at it",
      items: {
        type: "OBJECT",
        properties: {
          n: { type: "INTEGER" },
          about: { type: "STRING", enum: ["happening", "person"], description: "happening: the video is about this happening or production itself; person: it is centred on one of its people" },
          person: { type: "STRING", nullable: true, description: "when person: the happening's person, as the happening names them; else null" },
          inVideo: { type: "STRING", nullable: true, description: "when person: the person centred in the video, as the video names them; else null" },
          confident: { type: "BOOLEAN", description: "true only when it is certainly this happening, or certainly the same person and not a namesake" },
        },
        required: ["n", "about", "person", "inVideo", "confident"],
      },
    },
  },
  required: ["matches"],
};

export function trailerPrompt(title: string, humans: readonly string[], videos: readonly Video[]): { system: string; user: string } {
  return {
    system: [
      "You match a happening in Baltimore to YouTube videos.",
      "The goal is one video representative of what going would be like: a performance, a set, a reading, the show itself. Prefer one over an interview, a talk about them, or a still picture or an album played over one, which match only when there is nothing better.",
      "First, a video about this happening or production itself: its trailer, or a piece about it by its makers, its director or its venue, which names it (its title, its place, its dates). Answer about: happening. Say confident only when it is certainly this happening, not another work by the same people or another edition elsewhere.",
      "Then, a video centred on one of the people who will draw attention at the happening (a performer, artist, speaker or host): answer about: person, and name the person on both sides. Say confident only when you are sure they are the same person and not a namesake. A video about another work of theirs is a person's video, never this happening's.",
      "A video about the place or the subject, with neither this happening nor that person, does not match.",
    ].join("\n"),
    user: `Happening: ${title}\nIts people: ${humans.join("; ")}\n\nVideos:\n${videos.map((v) => `${v.n}. ${v.title} (channel: ${v.channel ?? "-"}; ${v.views === null ? "views unknown" : `${v.views} views`}; ${v.age ?? "age unknown"})`).join("\n")}`,
  };
}

const fold = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The trailer the code keeps: of the matches the model is confident in, whose
 * person is one of the happening's own (by name) and named in the video, the
 * most viewed; null when none passes.
 */
export function pickTrailer(answer: unknown, videos: readonly Video[], humans: readonly string[], title: string): Trailer | null {
  const byNumber = new Map(videos.map((v) => [v.n, v]));
  const ours = humans.map(fold).filter(Boolean);
  const raw = Array.isArray((answer as { matches?: unknown } | null)?.matches) ? ((answer as { matches: unknown[] }).matches as Record<string, unknown>[]) : [];
  const accepted: { video: Video; person: string | null }[] = [];
  for (const m of raw) {
    const video = typeof m?.["n"] === "number" ? byNumber.get(m["n"]) : undefined;
    if (!video || m["confident"] !== true) continue;
    // The happening's own video names it: its title's words are in the video's title or channel.
    if (m["about"] === "happening") {
      if (namesTitle(title, `${video.title} ${video.channel ?? ""}`)) accepted.push({ video, person: null });
      continue;
    }
    const person = typeof m?.["person"] === "string" ? m["person"].trim() : "";
    const inVideo = typeof m?.["inVideo"] === "string" ? m["inVideo"].trim() : "";
    if (!person || !inVideo) continue;
    const named = fold(person);
    if (!ours.some((h) => h === named || h.includes(named) || named.includes(h))) continue;
    accepted.push({ video, person });
  }
  // The happening's own first, whatever its views; then a person's; the most viewed of the kind.
  const own = accepted.filter((a) => a.person === null);
  const kind = own.length > 0 ? own : accepted;
  if (kind.length === 0) return null;
  const best = kind.reduce((a, b) => ((b.video.views ?? -1) > (a.video.views ?? -1) ? b : a));
  return { url: best.video.url, title: best.video.title, channel: best.video.channel, views: best.video.views, human: best.person, from: "search", about: best.person === null ? "happening" : "person" };
}

const TITLE_STOP = new Set(["the", "and", "for", "with", "from", "live", "night", "show", "presents", "featuring", "tickets", "baltimore", "event", "party", "concert", "tour", "open", "free"]);

/** A title's own words (three letters or more, not the commonest): what a video or a link about it carries. */
export function titleWords(title: string): string[] {
  return [...new Set(fold(title).split(" ").filter((w) => w.length >= 3 && !TITLE_STOP.has(w)))];
}

/** Do these words name the title: `least` of its own words (all of them when it has fewer), run together or apart. */
export function namesTitle(title: string, words: string, least = 2): boolean {
  const own = titleWords(title);
  if (own.length === 0) return false;
  const said = ` ${fold(words)} `;
  const squeezed = said.replace(/ /g, "");
  const found = own.filter((w) => said.includes(` ${w} `) || squeezed.includes(w)).length;
  return found >= Math.min(least, own.length);
}
