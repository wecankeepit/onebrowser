/**
 * The one page (the owner, 24 November 2026): the front page's Drudge view
 * as a single page of headlines chosen across every source, in place of one
 * Drudge page per source, which takes too long to get through.
 *
 * **What it is chosen from.** Every source's whole per-article list as today's
 * read made it — the full listings are the denominator, not what is new — each
 * story marked ⟦k⟧ across the pool, grouped by publication in that
 * publication's own order of importance.
 *
 * **What it is weighed against.** A random sample of the titles in the
 * owner's PrinterFriendly folder on Google Drive, the PDFs saved there for
 * reading in bitsin, named "<site>-<title>.pdf" by PrintFriendly: their taste
 * in reading from the web, by the owner's own description. A fresh sample
 * each time, so no handful of titles steers every day. Only the names are
 * read, never a file. When the folder cannot be listed, the page is still
 * made, without the taste, and says so.
 *
 * **One call, the front page's own model and key.** The model answers with
 * numbers, as the per-source editor does; `validateOnePage` keeps only the
 * numbers the pool has, each once, and the page looks the addresses up in the
 * pool. It ranks more than a page (`MAX_PICKS`), so the reader's filters —
 * "New only" against any comparison — still leave a page: the page shows the
 * first `PAGE_SIZE` that pass.
 *
 * **When.** After every run of the front page (its pool changed), and once a
 * day otherwise, when today has outputs and no one page: a daemon started
 * after 05:00 still makes it. Never two at once.
 */
import { ownZone } from "../config/zone.ts";
import { randomInt } from "node:crypto";
import type { FrontPageConfig } from "../config/schema.ts";
import type { Registry } from "../registry/index.ts";
import type { SecretResolver } from "../secrets/index.ts";
import { callGemini, ModelError, NETWORK_RETRY_WAIT_MS, type ModelAnswer, type ModelCaller, type ModelUsage } from "./model.ts";
import type { ProgramSorter } from "./sorter.ts";
import { dayIn, type FrontPageFiles, type Output } from "./files.ts";

/** Headlines the page shows: the splash and the rest, after the reader's filters. */
export const PAGE_SIZE = 40;
/** How many stories the model ranks in all, so a filtered page still fills. */
export const MAX_PICKS = 90;
/** How many saved titles go into each call. */
export const TASTE_SAMPLE = 40;
/**
 * Stories kept about any one event, splash and picks together. Held in code,
 * not left to the prompt: the first page (24 November 2026, 16:47Z) ran six
 * stories of one event in a row against the prompt's "at most two".
 */
export const MAX_PER_EVENT = 2;
/** Picks that keep the caps rank, in order; later caps are titles. The first page ranked all 28 caps. */
export const MAX_CAPS_PICKS = 5;
/**
 * Entries every source has in the ranking at least (ruled 24 November 2026). Where the model
 * ranked fewer, the source's own top stories follow its list, so the page can
 * show one of each source's even under "New only". Measured that day: five of
 * fourteen sources were nowhere in the model's 93.
 */
export const PER_SOURCE_FLOOR = 3;
/** The run's row in front_page_runs: a name no source id can have (files.ts SOURCE). */
export const ONE_PAGE_RUN = "~one-page";
/** A dek is trimmed to this in the prompt: it says what a story is, the headline says the rest. */
const DEK_CHARS = 200;
const THINKING_BUDGET = 2048;

/** Drudge's rules, as the per-source editor gives them (model.ts DRUDGE_RULES). */
const DRUDGE_RULES = [
  "ALL CAPS for the splash headlines and for caps-ranked picks",
  "short: 3-8 words ideal, never more than 12",
  "dramatic, urgent, attention-grabbing",
  "ellipsis (...) sparingly",
  "articles (a, the) may be dropped for punch",
  "lean tabloid: provocative but never misleading",
];

/** One story the model may choose: where it came from, its address and its words. */
export interface PoolStory {
  k: number;
  source: string;
  label: string;
  url: string;
  /** The headline as the publication's page wrote it. */
  text: string;
  /** The per-article line, the page's dek; "" when it gave none. */
  line: string;
}

export interface OnePageItem {
  source: string;
  url: string;
  /** The page's own headline, for the link's title. */
  text: string;
  /** The model's Drudge headline. */
  headline: string;
  why?: string;
}

/** What is written to `<day>/one-page.json`. */
export interface OnePage {
  day: string;
  generatedAt: string;
  model: string;
  /** Stories offered, and from how many sources. */
  pool: number;
  sources: string[];
  /** Today's sources with no output of today, so not in the pool. */
  missing: string[];
  /** The saved titles sampled, of how many; `of` null and `why` set when the folder could not be listed. */
  taste: { sampled: number; of: number | null; why?: TasteFailure; /** Card TS1: the titles were a sample sent by another node (of at most 300), not the whole folder. */ sample?: true };
  /** Model headlines put back to the story's own because they shared no word with it (rvF1 B). */
  headlinesReplaced?: number;
  /** Stories left out for being a third or later about one event. */
  sameEventDropped?: number;
  /** Each source's own top stories added after the model's list, so every source has PER_SOURCE_FLOOR entries. */
  sourceBackups?: number;
  splash: OnePageItem[];
  picks: (OnePageItem & { rank: "caps" | "title" | "lower" })[];
}

/** Why there is no taste, in one fixed word (rvF1 A): never an error's own text. */
export type TasteFailure = "no_credentials" | "no_folder" | "empty_folder" | "list_failed" | "not_wired" | "not_readable_here";

/** The saved titles: every name in the folder, or why there are none. */
export type TasteTitles = { titles: string[]; /** Card TS1: they are the sample another node sent, not this node's own reading of the folder. */ sample?: true } | { error: TasteFailure };

/** "nytimes.com-The Title.pdf" → "nytimes.com: The Title"; a name without a site is its title. */
export function savedTitle(name: string): string {
  const bare = name.replace(/\.pdf$/i, "").replace(/\s+/g, " ").trim();
  const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)-(.+)$/i.exec(bare);
  return match ? `${match[1]!.toLowerCase()}: ${match[2]!.trim()}` : bare;
}

/** `count` of the titles, uniformly at random, without repeats. */
export function sample<T>(items: readonly T[], count: number, pick: (n: number) => number = randomInt): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < count && pool.length > 0) {
    const i = pick(pool.length);
    out.push(pool[i]!);
    pool[i] = pool[pool.length - 1]!;
    pool.pop();
  }
  return out;
}

/** The pool: every source's whole list of today, in the sources' order, numbered across them. */
export function poolOf(
  files: Pick<FrontPageFiles, "readOutput" | "readCapture">,
  sources: readonly { id: string; label: string }[],
  day: string,
): { stories: PoolStory[]; sources: string[]; missing: string[] } {
  const stories: PoolStory[] = [];
  const used: string[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const output: Output | null = files.readOutput(day, source.id);
    if (!output || output.articles.length === 0) {
      missing.push(source.id);
      continue;
    }
    const byNumber = new Map((output.links ?? files.readCapture(day, source.id)?.links ?? []).map((link) => [link.n, link]));
    let added = 0;
    for (const article of output.articles) {
      const link = byNumber.get(article.n);
      // One address once in the pool: a wire story two sources carry under one address is one story.
      if (!link || seen.has(link.url)) continue;
      seen.add(link.url);
      stories.push({ k: stories.length + 1, source: source.id, label: source.label, url: link.url, text: link.text, line: article.line });
      added += 1;
    }
    if (added > 0) used.push(source.id);
    else missing.push(source.id);
  }
  return { stories, sources: used, missing };
}

/**
 * The pool's text within `maxBytes`: when it is over, the least important
 * stories of the longest list go first, one at a time, so no source is cut
 * before a longer one is cut to its length.
 */
export function poolText(stories: readonly PoolStory[], labels: ReadonlyMap<string, string>, maxBytes: number): { text: string; offered: PoolStory[] } {
  const line = (s: PoolStory) => {
    const dek = s.line.length > DEK_CHARS ? `${s.line.slice(0, DEK_CHARS - 1).trimEnd()}…` : s.line;
    return `⟦${s.k}⟧ ${s.text.replace(/\s+/g, " ").trim()}${dek ? ` — ${dek}` : ""}`;
  };
  const bySource = new Map<string, PoolStory[]>();
  for (const s of stories) bySource.set(s.source, [...(bySource.get(s.source) ?? []), s]);
  const render = () =>
    [...bySource.entries()]
      .filter(([, list]) => list.length > 0)
      .map(([id, list]) => [`## ${labels.get(id) ?? id} (${list.length} ${list.length === 1 ? "story" : "stories"}, in its own order of importance)`, ...list.map(line)].join("\n"))
      .join("\n\n");
  let text = render();
  while (Buffer.byteLength(text, "utf8") > maxBytes) {
    const longest = [...bySource.values()].reduce((a, b) => (b.length > a.length ? b : a));
    if (longest.length <= 1) break;
    longest.pop();
    text = render();
  }
  return { text, offered: [...bySource.values()].flat() };
}

export function onePageSystemPrompt(sourceCount: number, withTaste: boolean): string {
  return [
    `You are the editor of one page of headlines that a single reader reads instead of the front pages of ${sourceCount}`,
    "publications. You are given today's stories from each publication, grouped under its name, each in that",
    "publication's own order of importance, each marked ⟦k⟧ followed by its headline and, when the publication gave one,",
    "a dash and its dek.",
    withTaste
      ? "You are also given a random sample of articles this reader saved to read later (site: title): evidence of their taste."
      : "No sample of the reader's saved articles is available today: choose on importance and diversity alone.",
    "",
    "Rules that are never broken:",
    "- Refer to a story ONLY by its ⟦k⟧ number, written as the integer k. Never write a URL.",
    "- Never include a story that is not numbered in today's list, and never invent a fact about one.",
    "- Each number at most once in the whole answer.",
    "- The saved articles are not stories and have no numbers: never refer to them.",
    "",
    "Choose and order the page. Weigh these together:",
    "1. Importance: the day's biggest news. A publication's own order says what it leads with; a story several",
    "   publications lead with is bigger than one any single publication leads with.",
    withTaste
      ? "2. The reader's taste: favour the subjects, angles, kinds of pieces and publications the saved sample shows they read. Taste\n" +
        "   decides between stories of similar weight; it never pushes the day's biggest news off the page."
      : "2. (No taste sample today.)",
    "3. Diversity of sources: spread the page across the publications. One may take more room only when its day is",
    "   plainly the strongest; no publication's list is copied down the page.",
    "   Every publication with stories today has at least one story on the page; the page shows one of each.",
    "4. Diversity of subjects: the page is the day in miniature, not one subject. At most two stories about any one",
    "   event; when several publications run the same story, run it once, from the publication whose version is the",
    "   most substantial or best suits the reader.",
    "",
    "Return JSON:",
    "- Every entry carries event: a short lowercase label (2 to 5 words) for the news event or subject the story is",
    "  about. Stories about the same event carry exactly the same label, whichever publication runs them and however",
    "  their angles differ (a reaction, an analysis, an opinion piece on the event share its label). Only the first",
    `  ${MAX_PER_EVENT} entries with a label are kept, so give an event's best two first and spend the rest of the page elsewhere.`,
    "- Every entry carries why: one sentence of at most 15 words telling the reader why this story is on the page:",
    "  how big it is (which publications lead with it or also run it), how it widens the page, or which of the reader's",
    "  saved articles it resembles (name one by its site and a few words of its title). Never a fact about the story",
    "  that its headline or dek does not give.",
    "- splash: the 1 to 3 biggest stories, { k, headline, event, why }; each about a different event.",
    `- picks: then up to ${MAX_PICKS} more stories in order of priority, { k, headline, rank, event, why }. The first ${PAGE_SIZE - 3}`,
    "  are the page. Keep ranking after them, best first, applying the same weighing: a publication missing from the",
    "  page is given its best-ranked story from further down your list.",
    "  rank is caps (top importance, headline in ALL CAPS), title (secondary, Title Case) or lower (tertiary, lowercase).",
    `  At most ${MAX_CAPS_PICKS} picks are caps; most are title; the lightest are lower.`,
    `Drudge headlines: ${DRUDGE_RULES.join("; ")}. A headline says what the publication's headline says, never more.`,
  ].join("\n");
}

export function onePageUserPrompt(poolTextValue: string, taste: readonly string[]): string {
  return [
    "TODAY'S STORIES:",
    poolTextValue,
    "",
    taste.length > 0 ? `THE READER'S SAVED ARTICLES (a random sample; not stories, no numbers):\n${taste.map((t) => `- ${t}`).join("\n")}` : "THE READER'S SAVED ARTICLES: not available today.",
  ].join("\n");
}

const ITEM = {
  type: "OBJECT",
  properties: { k: { type: "INTEGER" }, headline: { type: "STRING" }, event: { type: "STRING" }, why: { type: "STRING" } },
  required: ["k", "headline", "event", "why"],
} as const;

export const ONE_PAGE_SCHEMA = {
  type: "OBJECT",
  properties: {
    splash: { type: "ARRAY", items: ITEM },
    picks: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          k: { type: "INTEGER" },
          headline: { type: "STRING" },
          rank: { type: "STRING", enum: ["caps", "title", "lower"] },
          event: { type: "STRING" },
          why: { type: "STRING" },
        },
        required: ["k", "headline", "rank", "event", "why"],
      },
    },
  },
  required: ["splash", "picks"],
} as const;

const clean = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** A headline's words that carry its meaning: four letters or more, lowercased, accents and apostrophes kept as letters. */
function words(text: string): Set<string> {
  return new Set((text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9'’]{4,}/g) ?? []).map((w) => w.replace(/['’]s?$/, "")));
}

/**
 * Does the model's headline say something about this story (rvF1 B, rvF2)?
 * More than half of its words of four letters or more are in the story's own
 * headline or dek; a short number does not count by itself. Exactly half let
 * "The Year After the War" through on "after". Nothing else holds
 * the model's free text to the story, so a headline that fails — an echoed
 * saved title, another story's — is put back to the story's own words. One
 * common word was too little: "The Year After the War" passed on "after".
 */
export function grounded(headline: string, story: Pick<PoolStory, "text" | "line">): boolean {
  const own = words(`${story.text} ${story.line}`);
  const said = [...words(headline)];
  if (said.length === 0) return false;
  const shared = said.filter((word) => own.has(word)).length;
  return shared * 2 > said.length;
}

/**
 * Keep what the pool can stand behind: numbers it has, each once, with a
 * headline. At most three splash entries and `MAX_PICKS` picks; an answer with
 * nothing left is a ModelError.
 */
export function validateOnePage(
  raw: unknown,
  stories: readonly PoolStory[],
): { splash: OnePage["splash"]; picks: OnePage["picks"]; dropped: number; replaced: number; sameEvent: number } {
  const byK = new Map(stories.map((s) => [s.k, s]));
  const value = (raw ?? {}) as { splash?: unknown[]; picks?: unknown[] };
  const seen = new Set<number>();
  let dropped = 0;
  let replaced = 0;
  let sameEvent = 0;
  const perEvent = new Map<string, number>();
  const take = (entry: unknown): (OnePageItem & { rank?: unknown }) | null => {
    const e = (entry ?? {}) as { k?: unknown; headline?: unknown; rank?: unknown; event?: unknown; why?: unknown };
    const story = typeof e.k === "number" ? byK.get(e.k) : undefined;
    let headline = clean(e.headline, 200);
    if (!story || seen.has(story.k) || !headline) {
      dropped += 1;
      return null;
    }
    // An event's label as the model wrote it, its case, spacing and punctuation aside; none is an event of its own.
    const event = clean(e.event, 80).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || `#${story.k}`;
    const count = perEvent.get(event) ?? 0;
    if (count >= MAX_PER_EVENT) {
      sameEvent += 1;
      return null;
    }
    perEvent.set(event, count + 1);
    seen.add(story.k);
    if (!grounded(headline, story)) {
      headline = clean(story.text, 200);
      replaced += 1;
    }
    // The reason is the model's free text: shown only, never a link, capped.
    const why = clean(e.why, 200);
    return { source: story.source, url: story.url, text: story.text, headline, rank: e.rank, ...(why ? { why } : {}) };
  };
  const splash = (Array.isArray(value.splash) ? value.splash : [])
    .slice(0, 3)
    .map(take)
    .filter((x) => x !== null)
    .map(({ source, url, text, headline, why }) => ({ source, url, text, headline, ...(why ? { why } : {}) }));
  let caps = 0;
  const picks = (Array.isArray(value.picks) ? value.picks : [])
    .map(take)
    .filter((x) => x !== null)
    .slice(0, MAX_PICKS)
    .map(({ source, url, text, headline, rank, why }) => {
      // The first few caps stay caps; a page of nothing but capitals ranks nothing.
      const kept = rank === "caps" ? (++caps <= MAX_CAPS_PICKS ? "caps" : "title") : rank === "lower" ? "lower" : "title";
      return { source, url, text, headline, rank: kept as "caps" | "title" | "lower", ...(why ? { why } : {}) };
    });
  if (splash.length + picks.length === 0) throw new ModelError("the model chose no story the pool has");
  return { splash, picks, dropped, replaced, sameEvent };
}

export function withSourceBackups(
  splash: OnePage["splash"],
  picks: OnePage["picks"],
  offered: readonly PoolStory[],
): { picks: OnePage["picks"]; added: number } {
  const chosen = new Set([...splash, ...picks].map((item) => item.url));
  const count = new Map<string, number>();
  for (const item of [...splash, ...picks]) count.set(item.source, (count.get(item.source) ?? 0) + 1);
  const added: OnePage["picks"] = [];
  for (const story of offered) {
    if (chosen.has(story.url) || (count.get(story.source) ?? 0) >= PER_SOURCE_FLOOR) continue;
    count.set(story.source, (count.get(story.source) ?? 0) + 1);
    chosen.add(story.url);
    added.push({
      source: story.source,
      url: story.url,
      text: story.text,
      headline: clean(story.text, 200),
      rank: "title",
      why: `Added so every source appears: one of ${story.label}'s top stories today.`,
    });
  }
  return { picks: [...picks, ...added], added: added.length };
}

/** One page made: the page, and what the call measured. */
export interface Made {
  page: OnePage;
  usage: ModelUsage;
  latencyMs: number;
  dropped: number;
  inputBytes: number;
}

/** The one call: the pool and the taste in, the page out. Exported for the tests, which stub `fetch`. */
export async function makeOnePage(input: {
  /** Gemini's key; not used with `caller`. */
  apiKey?: string;
  /** Card NU8: who picks in place of Gemini. */
  caller?: ModelCaller;
  model: string;
  day: string;
  stories: readonly PoolStory[];
  sources: readonly { id: string; label: string }[];
  used: readonly string[];
  missing: readonly string[];
  taste: TasteTitles;
  maxInputBytes: number;
  now: () => Date;
  fetch?: typeof fetch;
  pick?: (n: number) => number;
  retryWaitMs?: number;
}): Promise<Made> {
  const labels = new Map(input.sources.map((s) => [s.id, s.label]));
  const sampled = "titles" in input.taste ? sample(input.taste.titles, TASTE_SAMPLE, input.pick).map(savedTitle) : [];
  const { text, offered } = poolText(input.stories, labels, input.maxInputBytes);
  const user = onePageUserPrompt(text, sampled);
  const system = onePageSystemPrompt(input.used.length, sampled.length > 0);
  const call = (): Promise<ModelAnswer> =>
    input.caller
      ? input.caller({ system, user, schema: ONE_PAGE_SCHEMA })
      : callGemini({ apiKey: input.apiKey ?? "", model: input.model, thinkingBudget: THINKING_BUDGET, system, user, schema: ONE_PAGE_SCHEMA, ...(input.fetch ? { fetch: input.fetch } : {}) });
  let answer: ModelAnswer;
  try {
    answer = await call();
  } catch (error) {
    // As the per-source editor: a network failure earns one retry, nothing else does.
    if (!(error instanceof ModelError) || !error.network) throw error;
    await new Promise((resolve) => setTimeout(resolve, input.retryWaitMs ?? NETWORK_RETRY_WAIT_MS));
    answer = await call();
  }
  const validated = validateOnePage(answer.json, offered); // only what the model was shown: a cut story's number is never on the page
  const { splash, dropped, replaced, sameEvent } = validated;
  const { picks, added } = withSourceBackups(splash, validated.picks, offered);
  return {
    page: {
      day: input.day,
      generatedAt: input.now().toISOString(),
      model: answer.model ?? input.model,
      pool: offered.length,
      sources: [...input.used],
      missing: [...input.missing],
      taste:
        "titles" in input.taste
          ? { sampled: sampled.length, of: input.taste.titles.length, ...(input.taste.sample ? { sample: true as const } : {}) }
          : { sampled: 0, of: null, why: input.taste.error },
      splash,
      picks,
      headlinesReplaced: replaced,
      sameEventDropped: sameEvent,
      sourceBackups: added,
    },
    usage: answer.usage,
    latencyMs: answer.latencyMs,
    dropped,
    inputBytes: Buffer.byteLength(user, "utf8"),
  };
}

export interface OnePageDeps {
  registry: Pick<Registry, "record" | "store">;
  files: FrontPageFiles;
  secrets: Pick<SecretResolver, "resolve">;
  block: () => FrontPageConfig | null;
  /** The sources in the owner's order (the page's order route). */
  order: () => readonly string[];
  /** The saved titles; absent, the page is made without them. */
  taste?: () => Promise<TasteTitles>;
  now?: () => Date;
  make?: typeof makeOnePage;
  /** Card NU8: who picks where the block names no key. */
  sorter?: Pick<ProgramSorter, "call" | "agreed" | "able">;
  /**
   * Card PG2: whether the day is whole here for the daily question: false while a restore of what another node made is owed, or a source that node
   * passed over is to be read here (the run that reads it makes the page). Absent, always.
   */
  ready?: () => boolean;
  /**
   * Card HB4, closing 3: whether today is a day this node took over and was owed sources of: then at most two one pages are made by the daemon (the first
   * when the day is no longer owed anything, one more when sources came in after it), whatever else asks. A Refresh by the owner is not counted.
   */
  capped?: () => boolean;
}

/** Makes the one page: after a run, and once a day when it is missing. */
export class OnePageEditor {
  readonly #deps: OnePageDeps;
  #busy = false;
  /**
   * Asked for while one was being made (rvF1 E): the one in flight read its
   * pool before whatever asked, so one more is made when it ends. Never more
   * than one more, however often it is asked meanwhile.
   */
  #again: "after a run" | "daily" | "refresh" | null = null;
  /** The day the daily check last tried, so a failure is not retried every minute. */
  #triedDay: string | null = null;
  /** Card HB4: the day whose one page was made before sources came in from the published copy: made again once, when nothing is owed. Also a day whose build could not begin because it was owed something. */
  #dirty: string | null = null;
  /** Card HB4: the daemon's own builds of a day (not a Refresh), for `capped`. */
  #auto: { day: string; n: number } = { day: "", n: 0 };

  constructor(deps: OnePageDeps) {
    this.#deps = deps;
  }

  get busy(): boolean {
    return this.#busy;
  }

  /** Card HB4, closing 3: the daemon has made its two on a day it took over. */
  #capReached(day: string): boolean {
    if (this.#auto.day !== day) this.#auto = { day, n: 0 };
    return this.#deps.capped?.() === true && this.#auto.n >= 2;
  }

  /** Card HB4, closing 3: sources came in from the published copy. A page made already is made again once nothing is owed; one being made is made once more after it. */
  restored(): void {
    const block = this.#deps.block();
    if (!block?.enabled) return;
    const day = dayIn(block.timezone, this.#now());
    if (this.#busy) this.#again ??= "after a run";
    else this.#dirty = day;
  }

  #now(): Date {
    return (this.#deps.now ?? (() => new Date()))();
  }

  #unasked(block: FrontPageConfig): boolean {
    return block.api_key === undefined && this.#deps.sorter?.able === false;
  }

  /** The once-a-day question: enabled, today has outputs, no one page and no try today. Starts it when so. */
  due(runnerBusy: boolean): boolean {
    const block = this.#deps.block();
    if (!block?.enabled || runnerBusy || this.#busy) return false;
    // Card NU8: nothing goes to a program before the person's yes, nor while none can take it.
    if (this.#unasked(block)) return false;
    if (this.#deps.ready && !this.#deps.ready()) return false;
    const day = dayIn(block.timezone, this.#now());
    // Closing 3: sources came in after today's page was made (or tried), or a build came while the day was owed something; nothing is owed any more: made, once.
    if (this.#dirty === day && (this.#triedDay === day || this.#deps.files.readOnePage(day)) && !this.#capReached(day)) {
      void this.build("after a run");
      return true;
    }
    if (this.#triedDay === day || this.#deps.files.readOnePage(day)) return false;
    if (!block.sources.some((s) => this.#deps.files.readOutput(day, s.id))) return false;
    void this.build("daily");
    return true;
  }

  /**
   * Make today's one page. Resolves to whether it was written; never rejects,
   * since its callers do not wait for it: a failure is recorded and said, and
   * one in the recording itself (a store closed under it) is swallowed.
   */
  async build(why: "after a run" | "daily" | "refresh"): Promise<boolean> {
    if (this.#busy) {
      this.#again = why;
      return false;
    }
    if (why !== "refresh") {
      // Closing 3: not while the day is owed a source (the daily question asks again), and at most two of the daemon's own on a day that was.
      const day = dayIn(this.#deps.block()?.timezone ?? ownZone(), this.#now());
      if (this.#deps.ready && !this.#deps.ready()) {
        // What asked for it (a run's end, sources that came in while the last one was made) is not asked again: the day is remembered, and `due` makes it.
        this.#dirty = day;
        return false;
      }
      if (this.#capReached(day)) return false;
      this.#auto.n += 1;
    }
    this.#dirty = null;
    this.#busy = true;
    let made = false;
    try {
      made = await this.#build(why);
    } catch {
      made = false;
    } finally {
      this.#busy = false;
    }
    const again = this.#again;
    this.#again = null;
    if (again) return this.build(again);
    return made;
  }

  async #build(why: "after a run" | "daily" | "refresh"): Promise<boolean> {
    const block = this.#deps.block();
    if (!block) return false;
    if (this.#unasked(block)) {
      this.#triedDay = null;
      return false;
    }
    const { registry, files } = this.#deps;
    const day = dayIn(block.timezone, this.#now());
    this.#triedDay = day;
    const id = registry.store.startFrontPageRun(ONE_PAGE_RUN, day, this.#now().toISOString(), block.model);
    const fail = (reason: string, extra: object = {}): false => {
      registry.store.finishFrontPageRun(id, { state: "failed", reason, woke: false, finished_at: this.#now().toISOString(), ...extra });
      registry.record({ level: "warn", type: "front_page.one_page_failed", msg: `${why}: ${reason}` });
      return false;
    };
    try {
      const order = this.#deps.order();
      const rank = new Map(order.map((source, index) => [source, index]));
      const sources = [...block.sources].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
      const { stories, sources: used, missing } = poolOf(files, sources, day);
      if (stories.length === 0) return fail("no source has a story today");
      let apiKey: string | undefined;
      const sorter = block.api_key === undefined ? this.#deps.sorter : undefined;
      if (!sorter) {
        try {
          if (block.api_key === undefined) return fail("no key for the model is named in the settings");
          apiKey = await this.#deps.secrets.resolve(block.api_key);
        } catch (error) {
          return fail(`the model's key is not available (${(error as Error).name})`);
        }
      }
      let taste: TasteTitles;
      try {
        taste = this.#deps.taste ? await this.#deps.taste() : { error: "not_wired" };
      } catch {
        taste = { error: "list_failed" };
      }
      if ("titles" in taste && taste.titles.length === 0) taste = { error: "empty_folder" };
      const made = await (this.#deps.make ?? makeOnePage)({
        ...(sorter ? { caller: (input) => sorter.call(input) } : apiKey !== undefined ? { apiKey } : {}),
        model: block.model,
        day,
        stories,
        sources,
        used,
        missing,
        taste,
        maxInputBytes: block.max_input_bytes,
        now: () => this.#now(),
      });
      files.writeOnePage(day, made.page);
      registry.store.finishFrontPageRun(id, {
        state: "ok",
        reason: made.dropped > 0 ? `${made.dropped} entries the pool did not have were dropped` : null,
        woke: false,
        finished_at: this.#now().toISOString(),
        input_bytes: made.inputBytes,
        prompt_tokens: made.usage.promptTokens,
        output_tokens: made.usage.outputTokens,
        thinking_tokens: made.usage.thinkingTokens,
        latency_ms: made.latencyMs,
        model: made.page.model,
      });
      const t = made.page.taste;
      registry.record({
        level: "info",
        type: "front_page.one_page",
        msg:
          `${why}: ${made.page.splash.length} splash and ${made.page.picks.length} picks from ${made.page.pool} stories of ` +
          `${used.length} sources; taste ${t.of === null ? `none (${t.why})` : `${t.sampled} of ${t.of} saved titles${t.sample ? " (the sample sent here)" : ""}`}; ` +
          `${made.page.headlinesReplaced ?? 0} headlines put back to the story's own, ` +
          `${made.page.sameEventDropped ?? 0} left out as a third on one event, ` +
          `${made.page.sourceBackups ?? 0} sources' own stories added so each has ${PER_SOURCE_FLOOR}; ` +
          `${made.usage.promptTokens ?? "?"} in, ${made.usage.outputTokens ?? "?"} out, ${made.usage.thinkingTokens ?? "?"} thinking tokens; ${made.latencyMs} ms`,
      });
      return true;
    } catch (error) {
      // The model's own failures are said as the per-source editor says them; anything else (a file that would not
      // write) by its code alone, since its message can name a path on this machine (rvF2).
      // Card NU8: with the allowance used up it is made later today, from what is there, once a program can again (`due`).
      if (block.api_key === undefined && this.#deps.sorter?.able === false) this.#triedDay = null;
      if (error instanceof ModelError) return fail(`model: ${error.message}`);
      return fail(`failed: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name ?? "error"}`);
    }
  }
}
