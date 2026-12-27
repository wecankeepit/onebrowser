/**
 * The front page's editor, M30: one call per source to gemini-2.5-flash on
 * Google's own API, which organises a landing page into the two formats.
 *
 * **The model never produces an address.** It is shown today's page with each
 * story link as ⟦n⟧ and answers with numbers; `validateOutput` keeps only the
 * numbers the capture has, once each per format, and the page looks the
 * addresses up in the capture. A number the model invented is dropped, and so
 * is a line with nothing in it.
 *
 * **The key** is resolved by the caller through the secrets module and sent in
 * the `x-goog-api-key` header — never in the URL, never in a log line or an
 * error, which carry the API's own message and the HTTP status only.
 *
 * **Bounded.** A thinking budget from the block (recorded in the output beside
 * the model), a 120 s timeout, no retry: a failed call is "not read today" with
 * yesterday's page kept, and tomorrow is another day.
 */
import { QUOTA_GONE, quotaGone } from "../model/refusal.ts";
import { reachOf, type Reach } from "../policy/reach.ts";
import type { Capture, NarrativeLint, NarrativeSegment, Output } from "./files.ts";
import { scrubEmails } from "./extract.ts";

export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
export const MODEL_TIMEOUT_MS = 120_000;
/**
 * The answer's ceiling, thinking included. Raised from 16 384 on 5 October
 * 2026 when the articles format became the whole page: the New York Times
 * has 192 story links, and every one as a line plus the Drudge and narrative
 * formats is some 12 000 tokens. An answer that reaches it stops with
 * MAX_TOKENS and is a failure, never a short list.
 */
const MAX_OUTPUT_TOKENS = 32_768;

/**
 * A model call that did not produce something usable; the message is safe to
 * show. `network` is true when no HTTP answer arrived at all — the connection
 * failed, was reset, or the timeout passed before any headers — which is the
 * one kind worth a second try.
 */
export class ModelError extends Error {
  readonly network: boolean;
  /** Card FP1b: `never_reached` where the call certainly left this machine for nobody (no name lookup, no network: `reachOf`); everything else, and every error with an answer, `ambiguous`. */
  readonly reach: Reach;
  constructor(message: string, network = false, reach: Reach = "ambiguous") {
    super(message);
    this.network = network;
    this.reach = reach;
  }
}

/** How long to wait before the one retry a network failure earns. */
export const NETWORK_RETRY_WAIT_MS = 20_000;

/** bitsin's Drudge rules (functions-python/main.py), where they apply to a page rather than one title. */
const DRUDGE_RULES = [
  "ALL CAPS for the splash headlines",
  "short: 3-8 words ideal, never more than 12",
  "dramatic, urgent, attention-grabbing",
  "ellipsis (...) sparingly",
  "articles (a, the) may be dropped for punch",
  "lean tabloid: provocative but never misleading",
];

/**
 * The narrative's question, and what its sentences are about, for one source
 * (M32). A publication's by default; YouTube's home feed is not a publication
 * writing about anything, it is a feed putting things in front of a viewer.
 */
export interface Framing {
  question: string;
  subjects: string;
  /** What a sentence's subject is never. */
  never: string;
}

export const PUBLICATION_FRAMING: Framing = {
  question: "what is this publication writing about now?",
  subjects: "a story or a person in one",
  never: "the publication",
};

/**
 * How a source differs from a landing page in English (plan 6ad784c): read
 * from its newest PDF, an issue of a printed paper; and in a language the
 * section is translated from.
 */
export interface SourceKind {
  pdf?: boolean;
  language?: "es";
}

/** A language's name, for the prompt and for the page's "translated from". */
export const LANGUAGE_NAMES: Record<NonNullable<SourceKind["language"]>, string> = { es: "Spanish" };

export function systemPrompt(label: string, framing: Framing = PUBLICATION_FRAMING, kind: SourceKind = {}): string {
  const opening = kind.pdf
    ? [
        `You are the front-page editor for ${label}, a printed newspaper. You are given its newest issue as plain text`,
        "taken from its PDF, page by page, each page headed \"— page N —\". Every paragraph that may be a headline is",
        "marked ⟦n⟧ followed by its words, and what follows a mark, until the next, is what follows it in print. You may",
        "also be given the issue as it was read the day before, as background only; it is often the same issue.",
      ]
    : [
        `You are the front-page editor for ${label}. You are given today's landing page exactly as its signed-in reader`,
        "sees it, scrolled from top to bottom, as plain text. Every story link on the page is marked ⟦n⟧ followed by its",
        "words. You may also be given yesterday's landing page of the same publication, as background only.",
      ];
  const printed = kind.pdf
    ? [
        "- A story is one of the paper's own articles: a marked headline with its article after it. Not a story: an",
        "  advertisement, a photo's caption, a byline, a page's running head or number, the masthead, a table of",
        "  contents, a listing, a pull quote, or a headline whose article is not in the issue. A web address printed in",
        "  the paper is never a link and never a story.",
      ]
    : [];
  const importance = kind.pdf
    ? [
        "Importance: the issue's own placement — the front page first, then the order of the pages — and the length",
        "of the article. Order every list by importance, most important first.",
      ]
    : [
        "Importance: what today's page's own placement and prominence say — what sits at the top, the size and weight",
        "it is given, how often it is linked. Use yesterday's page to tell what is new or escalating (raise it) from",
        "what is unchanged since yesterday (lower it). Order every list by importance, most important first.",
      ];
  const language = kind.language
    ? [
        `Today's page is in ${LANGUAGE_NAMES[kind.language]}. Write every line, every Drudge headline and the whole narrative`,
        "in English, translating the page's words faithfully and adding nothing to them. In articles, line is the story's",
        "headline and any dek translated into English as one sentence of at most 30 words, since the reader sees the",
        "headline itself only in the original: this wins over the rule for line below. In the narrative, a story's linked",
        "words are an English translation of a fragment of its headline, keeping its subject and verb.",
        "",
      ]
    : [];
  return [
    ...opening,
    "",
    "Rules that are never broken:",
    "- Refer to a story ONLY by its ⟦n⟧ number from TODAY's page, written as the integer n. Never write a URL.",
    "- Never include a story that is not a numbered link on today's page, and never invent a fact about one.",
    "- Skip what is not a story: navigation, section fronts, subscription offers, newsletters, games, ads, promotions.",
    "- When one story has several numbers (a headline and its picture, or the same piece twice), use the most",
    "  prominent number once.",
    ...printed,
    "",
    ...importance,
    "",
    ...language,
    "Return JSON with three formats of the same page:",
    "- articles: EVERY distinct story on today's page, each exactly once, in order of importance. This is the whole page,",
    "  not a selection: do not leave a story out for being minor, soft, old or a repeat of another's subject. A long list",
    "  is expected — a newspaper's landing page often has well over a hundred. Each { n, line }, n the story's most",
    "  prominent number when it has several. Only what is not a story is left out (the rule above).",
    "  - line says what the page says about the story BEYOND its headline: only when today's page shows a dek, teaser or",
    "    summary for this story, ONE plain, readable sentence of at most 30 words drawn from those words. A label, kicker",
    "    or byline alone (\"Opinion\", \"Live\", a writer's name) is not more than the headline, and nor are words",
    "    marked \"Picture:\", which are a photo's caption. When the page shows",
    "    nothing beyond the headline, line is the empty string \"\" — never the headline said again in other words.",
    "  - Do not guess at a story's argument, motive, outcome or importance.",
    "  - Never add a claim, number, name, judgement or adjective the page does not give (no desperate, significant,",
    "    prominent, hidden, shocking). A question headline stays a question.",
    "  - Do not open with \"This piece\", \"This article\", \"An analysis\" or the like, and do not use \"explores\",",
    "    \"delves\" or \"sheds light\": say what the story is about.",
    "- drudge: the same page as the Drudge Report would run it:",
    "  - splash: the 1 to 3 biggest stories, { n, headline }.",
    "  - rows: quick-fire rows, each { items: [ { n, headline } ] } of 2 to 4 short headlines read on one line.",
    "  - singles: the rest worth running, one per line, { n, headline, rank } where rank is caps (top importance,",
    "    headline in ALL CAPS), title (secondary, Title Case) or lower (tertiary, lowercase).",
    `  Drudge headlines: ${DRUDGE_RULES.join("; ")}.`,
    "  A story appears at most once in drudge.",
    `- narrative: the most succinct yet coherent answer to "${framing.question}", 100 to 250`,
    "  words in all. Over 250 words is a failure, however good the prose; under 100 only when the page has little.",
    "  Weave in most of the page's stories, not all: when they will not fit in 250 words, leave out the least important.",
    "  Each paragraph is a list of segments: { text } for your own words, { n, text } for a story's words linked by its",
    "  number.",
    "  Voice: a dry, curatorial front-page editor. Present tense, active voice, short sentences. Every sentence's subject",
    `  is ${framing.subjects}, never ${framing.never} and never a category; each paragraph opens on a story. Order`,
    "  and group the stories so their juxtaposition says something, and pose a tension rather than resolve it. Wit lives",
    "  only in the joins, the ordering and the juxtaposition: never in the facts, never as an adjective about a person,",
    "  never at the expense of anyone harmed. Understatement, not jokes. No sentence tells the reader what the page is",
    "  doing; the sentence does it.",
    "  The linked words: a fragment of the story's headline in sentence case, woven into the grammar of your sentence so",
    "  it reads as your sentence — never a whole headline pasted in, never in Title Case, never a list-like run of links.",
    "  \"ICE [has been dumping protester photos into a Palantir database]\", not \"[ICE Has Been Dumping Protester Photos",
    "  Into a Palantir Database]\".",
    "  Never paraphrase what a headline says happened: the linked phrase keeps the headline's own subject and verb, whole",
    "  or a verbatim fragment; the narrator's words go around it, never inside.",
    "  An example of the voice only, from an invented page — never reuse its facts or its wording: \"[The council's",
    "  narrow vote on the ferry budget] leads, and [a fare rise nobody voted for] follows it. [The old cinema may not",
    "  survive another winter], though [its listings column runs the length of a novella].\"",
    "  These rules win over the voice, always: only what today's page says, and nothing it does not; no connective claim",
    "  the page does not make; a question headline stays a question; each story's number at most once; and on a page of",
    "  bare headlines, a dense tour of its themes, never an invented story or fact to make the prose flow.",
    "  Before you answer, reread the narrative and fix it: count its words, and if there are more than 250, drop the",
    `  least important stories until there are not; rewrite every sentence whose subject is ${framing.never} or a`,
    "  category so that a story is its subject; make sure no sentence asserts a sequence or cause between stories unless",
    "  the page does; and remove any word that says something the page does not say.",
  ].join("\n");
}

/** Yesterday's page as background: its numbers removed so they cannot be mistaken for today's, and capped. */
export function backgroundText(yesterday: Capture | null, maxBytes: number): string {
  if (!yesterday || maxBytes <= 0) return "";
  // Emails scrubbed again: a capture stored before that rule must not be sent as background.
  const plain = scrubEmails(yesterday.text).replace(/⟦\d+⟧ ?/g, "• ");
  if (Buffer.byteLength(plain, "utf8") <= maxBytes) return plain;
  const cut = Buffer.from(plain, "utf8").subarray(0, maxBytes).toString("utf8").replace(/�$/, "");
  const atLine = cut.lastIndexOf("\n");
  return `${(atLine > maxBytes / 2 ? cut.slice(0, atLine) : cut).trimEnd()}\n[yesterday's page was cut here]`;
}

export function userPrompt(capture: Capture, background: string): string {
  return [
    capture.pdf
      ? `TODAY'S PAGE: the issue ${capture.pdf.issue}, ${capture.pdf.pages} pages (${capture.pdf.url}, read ${capture.capturedAt}):`
      : `TODAY'S PAGE (${capture.finalUrl}, read ${capture.capturedAt}):`,
    capture.text,
    "",
    background
      ? `YESTERDAY'S PAGE (background only; its stories carry no numbers and must not be referred to):\n${background}`
      : "YESTERDAY'S PAGE: not available.",
  ].join("\n");
}

/** Gemini's response schema: the shape `validateOutput` reads. */
export const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    articles: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { n: { type: "INTEGER" }, line: { type: "STRING" } },
        required: ["n", "line"],
      },
    },
    narrative: {
      type: "OBJECT",
      properties: {
        paragraphs: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              segments: {
                type: "ARRAY",
                items: { type: "OBJECT", properties: { n: { type: "INTEGER" }, text: { type: "STRING" } }, required: ["text"] },
              },
            },
            required: ["segments"],
          },
        },
      },
      required: ["paragraphs"],
    },
    drudge: {
      type: "OBJECT",
      properties: {
        splash: {
          type: "ARRAY",
          items: { type: "OBJECT", properties: { n: { type: "INTEGER" }, headline: { type: "STRING" } }, required: ["n", "headline"] },
        },
        rows: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              items: {
                type: "ARRAY",
                items: { type: "OBJECT", properties: { n: { type: "INTEGER" }, headline: { type: "STRING" } }, required: ["n", "headline"] },
              },
            },
            required: ["items"],
          },
        },
        singles: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              n: { type: "INTEGER" },
              headline: { type: "STRING" },
              rank: { type: "STRING", enum: ["caps", "title", "lower"] },
            },
            required: ["n", "headline", "rank"],
          },
        },
      },
      required: ["splash", "rows", "singles"],
    },
  },
  required: ["articles", "drudge", "narrative"],
} as const;

/** The retry's answer: the narrative alone, the same shape as in the whole answer. */
export const NARRATIVE_ONLY_SCHEMA = {
  type: "OBJECT",
  properties: { narrative: RESPONSE_SCHEMA.properties.narrative },
  required: ["narrative"],
} as const;

export interface ModelUsage {
  promptTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
}

export interface ModelCall {
  apiKey: string;
  model: string;
  thinkingBudget: number;
  system: string;
  user: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** The answer's shape; the whole three-format answer when absent. */
  schema?: object;
  /** M40: pictures sent with the user's words, as inline image parts after them. */
  images?: readonly { mimeType: string; base64: string }[];
}

/** What a call came to; `model` where the one that answered isn't the one the caller named (card NU8: a program's own). */
export interface ModelAnswer {
  json: unknown;
  usage: ModelUsage;
  latencyMs: number;
  model?: string;
}

/** Card NU8: the call by another way than Gemini, `src/front-page/sorter.ts`. */
export type ModelCaller = (input: { system: string; user: string; schema: object }) => Promise<ModelAnswer>;

/** One `generateContent` call; the JSON text and the usage, or a ModelError. */
export async function callGemini(call: ModelCall): Promise<ModelAnswer> {
  const doFetch = call.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), call.timeoutMs ?? MODEL_TIMEOUT_MS);
  const started = Date.now();
  let response: Response;
  try {
    response = await doFetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(call.model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": call.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: call.system }] },
        contents: [{ role: "user", parts: [{ text: call.user }, ...(call.images ?? []).map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } }))] }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          responseMimeType: "application/json",
          responseSchema: call.schema ?? RESPONSE_SCHEMA,
          thinkingConfig: { thinkingBudget: call.thinkingBudget },
        },
      }),
      signal: controller.signal,
    });
  } catch (error) {
    // fetch itself failed: no HTTP answer came back, which is a network failure whatever its cause.
    throw new ModelError(
      controller.signal.aborted ? `the model did not answer within ${Math.round((call.timeoutMs ?? MODEL_TIMEOUT_MS) / 1000)} s` : `the model could not be reached: ${(error as Error).message}`,
      true,
      // A timeout of our own is never "never reached": the call may have been heard.
      controller.signal.aborted ? "ambiguous" : reachOf(error),
    );
  } finally {
    clearTimeout(timer);
  }
  const latencyMs = Date.now() - started;

  const body = (await response.json().catch(() => null)) as GeminiResponse | null;
  if (!response.ok) {
    const said = body?.error?.message ? `: ${body.error.message.slice(0, 200)}` : "";
    throw new ModelError(`the model answered HTTP ${response.status}${quotaGone(response.status, body?.error) ? QUOTA_GONE : ""}${said}`);
  }
  const candidate = body?.candidates?.[0];
  if (!candidate) throw new ModelError(`the model returned no answer${body?.promptFeedback?.blockReason ? ` (${body.promptFeedback.blockReason})` : ""}`);
  if (candidate.finishReason && candidate.finishReason !== "STOP") {
    throw new ModelError(`the model stopped early (${candidate.finishReason})`);
  }
  const text = (candidate.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ModelError("the model's answer was not JSON");
  }
  const meta = body?.usageMetadata ?? {};
  return {
    json,
    latencyMs,
    usage: {
      promptTokens: meta.promptTokenCount ?? null,
      outputTokens: meta.candidatesTokenCount ?? null,
      thinkingTokens: meta.thoughtsTokenCount ?? null,
    },
  };
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
}

const clean = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/**
 * Keep what the capture can stand behind: numbers it has, each once per
 * format, with words in them. Returns the output and how many entries were
 * dropped; an answer with no article left is a ModelError.
 */
export function validateOutput(
  raw: unknown,
  capture: Capture,
  meta: { model: string; thinkingBudget: number; generatedAt: string; translated?: boolean },
): { output: Output; dropped: number; shapeBent: number; narrativeCoverage: number } {
  const known = new Set(capture.links.map((link) => link.n));
  // linesDropped: lines blanked for saying their headline again (see restatesHeadline).
  const value = (raw ?? {}) as { articles?: unknown[]; drudge?: { splash?: unknown[]; rows?: unknown[]; singles?: unknown[] } };
  let dropped = 0;

  const articlesSeen = new Set<number>();
  const articles: Output["articles"] = [];
  const headlineOf = new Map(capture.links.map((link) => [link.n, link.text]));
  // A story's photo captions, as the extractor marked them ("⟦n⟧ Picture: …"): words beside it that are not a dek.
  const captionsOf = new Map<number, string[]>();
  for (const match of capture.text.matchAll(/⟦(\d+)⟧ Picture: ([^\n⟦]+)/g)) {
    const n = Number(match[1]);
    captionsOf.set(n, [...(captionsOf.get(n) ?? []), match[2]!]);
  }
  let linesDropped = 0;
  for (const entry of Array.isArray(value.articles) ? value.articles : []) {
    const { n, line } = (entry ?? {}) as { n?: unknown; line?: unknown };
    let text = clean(line, 400);
    if (typeof n !== "number" || !known.has(n) || articlesSeen.has(n)) {
      dropped += 1;
      continue;
    }
    // A line that only says the headline again, or a photo's caption, is no line: the page gave this story no dek.
    // Against the headline and the captions together: a blend of the two in new words is no dek either. And
    // a story the page gave no dek has no line, whatever the model wrote (the Banner, 6 October: 81 lines
    // from headlines, captions and filler, run after run).
    // A translated line is in other words than its headline and dek by design (plan 6ad784c): none of this applies.
    const dek = text && !meta.translated ? dekTextOf(capture.text, n, headlineOf.get(n) ?? "") : "";
    if (text && !meta.translated && (!dek || !drawnFrom(text, dek, headlineOf.get(n) ?? "") || restatesHeadline(text, [headlineOf.get(n) ?? "", ...(captionsOf.get(n) ?? [])].join(" ")))) {
      text = "";
      linesDropped += 1;
    }
    articlesSeen.add(n);
    articles.push({ n, line: text });
  }
  if (articles.length === 0) throw new ModelError("the model returned nothing usable");

  const drudgeSeen = new Set<number>();
  const item = (entry: unknown): { n: number; headline: string } | null => {
    const { n, headline } = (entry ?? {}) as { n?: unknown; headline?: unknown };
    const text = clean(headline, 160);
    if (typeof n !== "number" || !known.has(n) || drudgeSeen.has(n) || !text) {
      dropped += 1;
      return null;
    }
    drudgeSeen.add(n);
    return { n, headline: text };
  };
  const drudge = value.drudge ?? {};
  const splash = (Array.isArray(drudge.splash) ? drudge.splash : []).map(item).filter((x) => x !== null).slice(0, 3);
  /**
   * The model bends Drudge's shape, and the smoke call (4 October 2026) showed
   * both ways: a 9-word splash where the rule is 3-8, and a quick-fire "row" of
   * one. A splash headline over the rule's ceiling of 12 words is kept — the
   * story is still the biggest — and counted in `shapeBent`, so the run's row
   * shows how often it happens. A row of fewer than two is not a row: its item
   * folds into the singles, ranked title, ahead of the model's own singles.
   */
  const shapeBent = splash.filter((entry) => entry.headline.split(/\s+/).filter(Boolean).length > 12).length;
  const allRows = (Array.isArray(drudge.rows) ? drudge.rows : []).map((row) => {
    const items = ((row ?? {}) as { items?: unknown[] }).items;
    return (Array.isArray(items) ? items : []).map(item).filter((x) => x !== null);
  });
  const rows = allRows.filter((row) => row.length >= 2);
  const folded = allRows.filter((row) => row.length === 1).map(([only]) => ({ ...only!, rank: "title" as const }));
  const modelSingles = (Array.isArray(drudge.singles) ? drudge.singles : [])
    .map((entry) => {
      const kept = item(entry);
      if (!kept) return null;
      const said = ((entry ?? {}) as { rank?: unknown }).rank;
      const rank: "caps" | "title" | "lower" = said === "caps" || said === "lower" ? said : "title";
      return { ...kept, rank };
    })
    .filter((x) => x !== null);
  const singles = [...folded, ...modelSingles];

  // The narrative; its coverage is the stories it wove out of the stories `articles` kept.
  const narrated = validateNarrative(value, known);
  dropped += narrated.dropped;
  const { paragraphs, woven } = narrated;
  const narrativeCoverage = articles.length ? [...woven].filter((n) => articlesSeen.has(n)).length / articles.length : 0;

  return {
    dropped,
    shapeBent,
    narrativeCoverage,
    output: {
      source: capture.source,
      model: meta.model,
      thinkingBudget: meta.thinkingBudget,
      generatedAt: meta.generatedAt,
      articles,
      drudge: { splash, rows, singles },
      narrative: { paragraphs },
      linesDropped,
    },
  };
}

/** Words that carry no content of their own, for telling a line that restates its headline. */
const STOP_WORDS = new Set(
  ("a an the of to in on for and or but nor is are was were be been being by with at as from that this these those it its " +
    "their his her he she they them we you i our your has have had will would can could may might should says said about " +
    "after before over into out up new how what why who when where which than then there here not no so if more most")
    .split(" "),
);

function contentWords(text: string): string[] {
  return (text.toLowerCase().replace(/[’']s\b/g, "").match(/[a-z0-9]+/g) ?? [])
    .filter((word) => !STOP_WORDS.has(word))
    // Plurals, third persons and the common verb endings folded ("leads", "marched", "killing" to "lead",
    // "march", "kill"): a light hand, not a stemmer, applied the same to both sides of a comparison.
    .map((word) => {
      if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
      if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
      if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
      return word;
    });
}

/**
 * Did the page give this story more than its headline? Read off the capture's
 * text, deterministically: the story's link words carry six or more content
 * words beyond its headline (a card linked whole, dek and all, as Aeon's and
 * Longreads' are), or a sentence-length line (40 characters or more) follows a
 * mark of it before the next link, other than a byline ("By …", "Name | Site |
 * date"), a reading time or a comment count. A photo's caption, which the
 * extractor marks "Picture:", is neither.
 */
export function hasDek(text: string, n: number, headline: string): boolean {
  return dekTextOf(text, n, headline).length > 0;
}

/** The words hasDek found for this story: the dek text a line must be drawn from. Empty when there is none. */
export function dekTextOf(text: string, n: number, headline: string): string {
  const headlineWords = new Set(contentWords(headline));
  const marks = [...text.matchAll(/⟦(\d+)⟧ ([^\n⟦]*)/g)];
  const found: string[] = [];
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i]!;
    if (Number(mark[1]) !== n || mark[2]!.startsWith("Picture:")) continue;
    if (contentWords(mark[2]!).filter((word) => !headlineWords.has(word)).length >= 6) found.push(mark[2]!);
    const from = mark.index! + mark[0].length;
    const to = i + 1 < marks.length ? marks[i + 1]!.index! : text.length;
    for (const line of text.slice(from, to).split("\n").map((l) => l.trim())) {
      if (line.length < 40) continue;
      if (/^by\s/i.test(line) || line.includes(" | ") || /^\d+\s+min read$/i.test(line) || /^chat_bubble/i.test(line)) continue;
      found.push(line);
    }
  }
  return found.join(" ");
}

/**
 * Is this line drawn from the dek? Of the words it adds beyond its headline, at
 * least half are in the dek text itself. (The Banner, 6 October 13:30Z: a line
 * restating its headline in synonyms passed because an app promotion followed
 * the headline and hasDek took that for a dek; none of its added words were in
 * it.) Counted over the added words, not all of the line's, because a line from
 * a short dek names its story with the headline's own subject: The Verge's
 * "Amazon warns communities … stating it is 'the race our nation can't afford
 * to lose'" adds five words beyond its headline, four of them the dek's.
 */
export function drawnFrom(line: string, dek: string, headline = ""): boolean {
  const inHeadline = new Set(contentWords(headline));
  const added = contentWords(line).filter((word) => !inHeadline.has(word));
  if (added.length === 0) return false;
  const inDek = new Set(contentWords(dek));
  return added.filter((word) => inDek.has(word)).length / added.length >= 0.5;
}

/**
 * Does this line only say the headline again? (Seen 6 October 2026:
 * "A UMBC Poll indicates Gov. Moore leads Cox …" under "UMBC Poll: Moore leads
 * Cox …".) Four fifths or more of the line's content words already in the
 * headline; a line with no content words of its own says nothing either.
 */
export function restatesHeadline(line: string, headline: string): boolean {
  const words = contentWords(line);
  if (words.length === 0) return true;
  const inHeadline = new Set(contentWords(headline));
  return words.filter((word) => inHeadline.has(word)).length / words.length >= 0.8;
}

/**
 * The narrative half of an answer, M30 (and on its own for the retry, which
 * asks for the narrative alone): segments in order, a story's number kept only
 * the first time and only if the page has it — a number used again, or one the
 * page never had, keeps its words as plain text and is counted as dropped —
 * and runs of plain text joined.
 */
export function validateNarrative(value: unknown, known: ReadonlySet<number>): { paragraphs: NarrativeSegment[][]; woven: Set<number>; dropped: number } {
  let dropped = 0;
  const woven = new Set<number>();
  const narrativeIn = (value as { narrative?: { paragraphs?: unknown[] } }).narrative;
  const paragraphs: NarrativeSegment[][] = [];
  for (const paragraph of Array.isArray(narrativeIn?.paragraphs) ? narrativeIn!.paragraphs : []) {
    const segments = ((paragraph ?? {}) as { segments?: unknown[] }).segments;
    const out: NarrativeSegment[] = [];
    for (const segment of Array.isArray(segments) ? segments : []) {
      const { n, text } = (segment ?? {}) as { n?: unknown; text?: unknown };
      if (typeof text !== "string" || text.trim() === "") continue;
      const words = text.replace(/\s+/g, " ").slice(0, 600);
      let linked = false;
      if (n !== undefined && n !== null) {
        if (typeof n === "number" && known.has(n) && !woven.has(n)) linked = true;
        else dropped += 1;
      }
      if (linked) {
        woven.add(n as number);
        out.push({ n: n as number, text: words });
      } else if (out.length > 0 && !("n" in out[out.length - 1]!)) {
        out[out.length - 1] = { text: out[out.length - 1]!.text + words };
      } else {
        out.push({ text: words });
      }
    }
    // Leading and trailing spaces of a paragraph are not words.
    if (out.length > 0) {
      const first = out[0]!;
      const last = out[out.length - 1]!;
      if (!("n" in first)) out[0] = { text: first.text.trimStart() };
      if (!("n" in last)) out[out.length - 1] = { text: (out[out.length - 1] as { text: string }).text.trimEnd() };
      const kept = out.filter((s) => s.text !== "");
      if (kept.length > 0) paragraphs.push(kept);
    }
  }
  return { paragraphs, woven, dropped };
}

/**
 * The narrative's lint, 5 October 2026: the prompt's ban on signposts and on
 * describing the page did not hold — the live Banner narrative opened its
 * sentences with "Meanwhile,", "Additionally,", "Elsewhere," and "Finally,"
 * and said "Public safety remains a concern", with all of them listed as
 * banned. So the narrator's own words are checked here, a sentence at a time,
 * with the linked phrases taken out (a headline may say "remains a concern";
 * the narrator may not). One hit per sentence: the phrase that hit.
 */
const BANNED_OPENER = new RegExp(
  "^(?:" +
    [
      "meanwhile", "additionally", "elsewhere", "finally", "furthermore", "moreover", "in addition", "also",
      "in other news", "in (?:[\\w-]+ ){0,2}news",
      "in (?:sports|politics|security|culture|tech|technology|business|lifestyle|science|health|entertainment|opinion|arts|food|travel|weather|sport)",
      "on the [\\w -]{1,30}? front",
      "other (?:[\\w-]+ ){0,3}(?:stories|articles|news|pieces|coverage) (?:include|includes|cover|covers)",
      "the (?:paper|newspaper|publication|magazine|site|outlet|banner|times|post) (?:also|additionally)",
      "an?(?: \\w+)? (?:piece|story|article|report) also",
    ].join("|") +
    ")\\b",
  "i",
);
const PAGE_FRAMING = [
  /\b(?:is|are|was|were|remains?|stays?)\s+(?:also\s+)?(?:highlighted|featured|covered|observed|noted|spotlighted|front and cent(?:er|re)|a concern|a focus|in focus|in the spotlight)\b/i,
  /\b(?:issues|challenges|topics|themes|stories|matters|concerns|coverage)\s+(?:are|is|remain|remains)\b/i,
  /^(?:[A-Z][\w-]*\s+(?:and\s+)?){0,3}(?:politics|issues|challenges|topics|themes|coverage|matters|news)\s+(?:involves?|includes?|covers?|spans?|ranges?)\b/,
];

export function lintNarrative(narrative: { paragraphs: NarrativeSegment[][] } | undefined): string[] {
  const hits: string[] = [];
  for (const paragraph of narrative?.paragraphs ?? []) {
    // Each linked phrase becomes a placeholder: the sentence keeps its shape, the headline's words are not judged.
    const text = paragraph.map((segment) => ("n" in segment ? "⟨link⟩" : segment.text)).join("").replace(/\s+/g, " ").trim();
    for (const raw of text.split(/(?<=[.!?…])\s+/)) {
      const sentence = raw.replace(/^["“‘'(\s]+/, "");
      const opener = BANNED_OPENER.exec(sentence);
      const framing = opener ? null : PAGE_FRAMING.map((re) => re.exec(sentence)).find(Boolean);
      const hit = opener?.[0] ?? framing?.[0];
      if (hit) hits.push(hit.trim());
    }
  }
  return hits;
}

/** The whole of one source's editing: prompt, call, validate. */
export async function organise(input: {
  /** Gemini's key; not used with `caller`. */
  apiKey?: string;
  /** Card NU8: who sorts in place of Gemini. */
  caller?: ModelCaller;
  model: string;
  thinkingBudget: number;
  label: string;
  capture: Capture;
  yesterday: Capture | null;
  backgroundBytes: number;
  /** The narrative's question for this source; a publication's when absent. */
  framing?: Framing;
  /** The page's language, when the section is a translation into English (plan 6ad784c). */
  language?: "es";
  fetch?: typeof fetch;
  now?: () => Date;
  /** The wait before the one network retry; NETWORK_RETRY_WAIT_MS unless a test says otherwise. */
  retryWaitMs?: number;
}): Promise<{
  output: Output;
  usage: ModelUsage;
  latencyMs: number;
  dropped: number;
  shapeBent: number;
  narrativeCoverage: number;
  backgroundBytes: number;
}> {
  const background = backgroundText(input.yesterday, input.backgroundBytes);
  const kind: SourceKind = { ...(input.capture.pdf ? { pdf: true } : {}), ...(input.language ? { language: input.language } : {}) };
  const call = (): Promise<ModelAnswer> =>
    input.caller
      ? input.caller({ system: systemPrompt(input.label, input.framing, kind), user: userPrompt(input.capture, background), schema: RESPONSE_SCHEMA })
      : callGemini({
          apiKey: input.apiKey ?? "",
          model: input.model,
          thinkingBudget: input.thinkingBudget,
          system: systemPrompt(input.label, input.framing, kind),
          user: userPrompt(input.capture, background),
          ...(input.fetch ? { fetch: input.fetch } : {}),
        });
  /**
   * One retry, after a wait, for a network failure only (5 October 2026: the
   * Banner's 05:00 call failed "fetch failed" and the source waited a day for a
   * hand). An HTTP error, an early stop or an answer that is not JSON is the
   * model's answer, and asking again would only spend the budget.
   */
  let answer: ModelAnswer;
  try {
    answer = await call();
  } catch (error) {
    if (!(error instanceof ModelError) || !error.network) throw error;
    await new Promise((resolve) => setTimeout(resolve, input.retryWaitMs ?? NETWORK_RETRY_WAIT_MS));
    try {
      answer = await call();
    } catch (again) {
      if (again instanceof ModelError) throw new ModelError(`${again.message}, after one retry`, again.network, again.reach);
      throw again;
    }
  }
  const meta = {
    model: answer.model ?? input.model,
    thinkingBudget: input.caller ? 0 : input.thinkingBudget,
    generatedAt: (input.now ?? (() => new Date()))().toISOString(),
    ...(input.language ? { translated: true } : {}),
  };
  let validated = validateOutput(answer.json, input.capture, meta);
  let usage = answer.usage;
  let latencyMs = answer.latencyMs;

  /**
   * One corrective retry when the narrative lints dirty: the same request with
   * the draft and its hits quoted back. Only the retry's narrative is taken —
   * articles and drudge stay the first answer's, so the two narratives are
   * measured against the same stories — and only when it has fewer hits and
   * covers at least as much: a cleaner narrative that sheds links is not
   * better. Otherwise, or when it fails, the first stands.
   */
  const first = lintNarrative(validated.output.narrative);
  const firstCoverage = validated.narrativeCoverage;
  let final = first;
  let retry: NarrativeLint["retry"] = "none";
  // Card NU8: not where the person's own plan pays for it, the whole page once more for a turn of phrase.
  if (first.length > 0 && !input.caller) {
    try {
      const again = await callGemini({
        apiKey: input.apiKey ?? "",
        model: input.model,
        thinkingBudget: input.thinkingBudget,
        system: systemPrompt(input.label, input.framing, kind),
        user: `${userPrompt(input.capture, background)}\n\n${correctionPrompt(validated.output.narrative!, first)}`,
        // The narrative alone: the first answer's articles and drudge stand, and the whole page's
        // articles again would double a long page's cost for nothing kept.
        schema: NARRATIVE_ONLY_SCHEMA,
        ...(input.fetch ? { fetch: input.fetch } : {}),
      });
      usage = addUsage(usage, again.usage);
      latencyMs += again.latencyMs;
      const narrative = { paragraphs: validateNarrative(again.json, new Set(input.capture.links.map((link) => link.n))).paragraphs };
      const hits = lintNarrative(narrative);
      const coverage = coverageOf(narrative, validated.output.articles);
      if (hits.length >= first.length) retry = "not better";
      else if (coverage < firstCoverage) retry = "shed stories";
      else {
        retry = "kept";
        validated = { ...validated, output: { ...validated.output, narrative: narrative! }, narrativeCoverage: coverage };
        final = hits;
      }
    } catch {
      retry = "failed";
    }
  }
  // Card NU8: these models leave out the space between two parts, "bolts.Marathon route changes": the parts are shown one after the other as they are.
  if (input.caller && validated.output.narrative) validated.output.narrative.paragraphs = validated.output.narrative.paragraphs.map(spaced);
  const { output, dropped, shapeBent, narrativeCoverage } = validated;
  const narrativeLint: NarrativeLint = { first, final, firstCoverage: Number(firstCoverage.toFixed(3)), retry };
  return {
    output: {
      ...output,
      storyLinks: input.capture.links.length,
      narrativeLint,
      ...(input.capture.pdf ? { issue: input.capture.pdf.issue } : {}),
      ...(input.language ? { translatedFrom: input.language } : {}),
    },
    usage,
    latencyMs,
    dropped,
    shapeBent,
    narrativeCoverage,
    backgroundBytes: Buffer.byteLength(background, "utf8"),
  };
}

/** The share of `articles` a narrative weaves in: validateOutput's narrativeCoverage, for a narrative from another answer. */
/** A space put where one part of a paragraph ends a word or a sentence and the next begins with a letter or a figure. */
export function spaced(paragraph: NarrativeSegment[]): NarrativeSegment[] {
  return paragraph.map((segment, i) => {
    const before = paragraph[i - 1]?.text;
    if (before === undefined || !/[\p{L}\p{N}.,;:!?…]["”’)]*$/u.test(before) || !/^["“‘(]*[\p{L}\p{N}]/u.test(segment.text)) return segment;
    // Into the words around a link, not into the link's own, where there are such words.
    return { ...segment, text: ` ${segment.text}` };
  });
}

function coverageOf(narrative: { paragraphs: NarrativeSegment[][] } | undefined, articles: { n: number }[]): number {
  const woven = new Set((narrative?.paragraphs ?? []).flat().flatMap((segment) => ("n" in segment ? [segment.n] : [])));
  return articles.length ? articles.filter((article) => woven.has(article.n)).length / articles.length : 0;
}

/** The draft's narrative quoted back, its links as ⟦n⟧[words], with the lint's hits. */
export function correctionPrompt(narrative: { paragraphs: NarrativeSegment[][] }, hits: string[]): string {
  const draft = narrative.paragraphs
    .map((paragraph) => paragraph.map((segment) => ("n" in segment ? `⟦${segment.n}⟧[${segment.text}]` : segment.text)).join(""))
    .join("\n\n");
  return [
    "YOUR DRAFT'S NARRATIVE:",
    draft,
    "",
    `Your draft used: ${hits.map((hit) => `"${hit}"`).join(", ")}. Rewrite those sentences so a story is the subject; keep`,
    "every link; add no claim the page does not make. Return only the narrative, as { narrative }.",
  ].join("\n");
}

function addUsage(a: ModelUsage, b: ModelUsage): ModelUsage {
  const sum = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  return {
    promptTokens: sum(a.promptTokens, b.promptTokens),
    outputTokens: sum(a.outputTokens, b.outputTokens),
    thinkingTokens: sum(a.thinkingTokens, b.thinkingTokens),
  };
}
