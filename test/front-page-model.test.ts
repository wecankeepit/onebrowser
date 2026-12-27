/**
 * M30 (c): the editor's prompt, the Gemini call and what is kept of its answer,
 * with `fetch` mocked. Nothing here reaches Google.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  backgroundText,
  callGemini,
  GEMINI_ENDPOINT,
  dekTextOf,
  drawnFrom,
  hasDek,
  lintNarrative,
  ModelError,
  restatesHeadline,
  organise,
  RESPONSE_SCHEMA,
  systemPrompt,
  userPrompt,
  validateOutput,
} from "../src/front-page/model.ts";
import type { Capture } from "../src/front-page/files.ts";
import { YOUTUBE_FRAMING } from "../src/front-page/youtube.ts";

const KEY = "zz-gemini-key-leak-canary-31";

const capture = (text = "Top ⟦1⟧ Council votes tonight ⟦2⟧ Harbour reopens ⟦3⟧ Comet seen", n = 3): Capture => ({
  source: "example",
  url: "https://www.example.test/",
  finalUrl: "https://www.example.test/",
  title: "The Daily Example",
  capturedAt: "2026-10-04T09:00:00.000Z",
  text,
  links: Array.from({ length: n }, (_, i) => ({ n: i + 1, url: `https://www.example.test/2026/10/04/s-${i + 1}`, text: `S ${i + 1}` })),
  bytes: text.length,
  truncated: false,
  scroll: { steps: 3, settled: true },
});

const ANSWER = {
  articles: [
    { n: 1, line: "The council votes tonight on the harbour budget." },
    { n: 2, line: "The harbour reopens after a year of repairs." },
  ],
  drudge: {
    splash: [{ n: 1, headline: "COUNCIL SHOWDOWN TONIGHT" }],
    rows: [{ items: [{ n: 2, headline: "Harbour Back..." }, { n: 3, headline: "Comet Over Hills" }] }],
    singles: [],
  },
};

/** A fetch that records what it was asked and answers as Gemini does. */
function fakeGemini(answer: unknown, opts: { status?: number; parts?: unknown[]; finishReason?: string; error?: string } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const status = opts.status ?? 200;
    const body =
      status === 200
        ? {
            candidates: [
              {
                content: { parts: opts.parts ?? [{ text: "thinking about it", thought: true }, { text: JSON.stringify(answer) }] },
                finishReason: opts.finishReason ?? "STOP",
              },
            ],
            usageMetadata: { promptTokenCount: 3100, candidatesTokenCount: 240, thoughtsTokenCount: 512 },
          }
        : { error: { message: opts.error ?? "API key not valid. Please pass a valid API key." } };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("the prompt", () => {
  it("states the rules that make the model's answer checkable: numbers only, never a URL, never an invented story", () => {
    const system = systemPrompt("The Daily Example");
    expect(system).toContain("front-page editor for The Daily Example");
    expect(system).toMatch(/ONLY by its ⟦n⟧ number from TODAY's page/);
    expect(system).toMatch(/Never write a URL/);
    expect(system).toMatch(/Never include a story that is not a numbered link on today's page/);
    expect(system).toMatch(/yesterday's page to tell what is new or escalating/);
    expect(system).toMatch(/ALL CAPS for the splash headlines; short: 3-8 words ideal, never more than 12/);
    expect(system).toMatch(/provocative but never misleading/);
  });

  /**
   * Tuned once on the first live run (4 October 2026): on headline-only pages
   * the model guessed at arguments and added judgements ("desperate attempt",
   * "significant benefits"). Measured on the Atlantic excerpt below, lines more
   * than half made of words the page does not use went from 13 of 15 to 2 of 18.
   */
  it("holds a line to what the page says beyond the headline: none for a bare headline, no added judgement, no filler", () => {
    const system = systemPrompt("The Atlantic").replace(/\s+/g, " ");
    // 6 October 2026: a line only when the page shows more than the headline, drawn from those words.
    expect(system).toContain("line says what the page says about the story BEYOND its headline: only when today's page shows a dek, teaser or summary for this story");
    expect(system).toContain("A label, kicker or byline alone (\"Opinion\", \"Live\", a writer's name) is not more than the headline,");
    expect(system).toContain("When the page shows nothing beyond the headline, line is the empty string \"\" — never the headline said again in other words.");
    expect(system).not.toMatch(/restate it plainly and concretely/);
    expect(system).toContain("and nor are words marked \"Picture:\", which are a photo's caption.");
    expect(system).toMatch(/Do not guess at a story's argument, motive, outcome or importance/);
    expect(system).toMatch(/Never add a claim, number, name, judgement or adjective the page does not give/);
    expect(system).toMatch(/A question headline stays a question/);
    expect(system).toMatch(/do not use "explores",\s+"delves" or "sheds light"/);
  });

  it("asks for the narrative: what the publication is writing about now, its stories woven in by number, nothing added", () => {
    const system = systemPrompt("The Atlantic");
    expect(system).toMatch(/Return JSON with three formats/);
    expect(system).toMatch(/what is this publication writing about now\?/);
    // The owner's v4 (5 October 2026): B's length, v3's weaving, no paraphrase, no signposts.
    const flat = system.replace(/\s+/g, " ");
    expect(flat).toMatch(/100 to 250 words in all\. Over 250 words is a failure/);
    expect(flat).toMatch(/Weave in most of the page's stories, not all/);
    expect(flat).toMatch(/\{ n, text \} for a story's words linked by its number/);
    expect(flat).toContain(
      "never paraphrase what a headline says happened: the linked phrase keeps the headline's own subject and verb, whole or a verbatim fragment; the narrator's words go around it, never inside".replace(/^n/, "N"),
    );
    expect(flat).toMatch(/never in Title Case, never a list-like run of links/);
    // The banned list lives in code (lintNarrative); the prompt states the rule positively, so as not to prime it.
    expect(flat).toContain("Every sentence's subject is a story or a person in one, never the publication and never a category; each paragraph opens on a story.");
    expect(flat).not.toMatch(/Meanwhile|In other news|The paper also|is highlighted/);
    expect(flat).toMatch(/from an invented page — never reuse its facts or its wording/);
    expect(flat).toMatch(/no connective claim the page does not make/);
    expect(flat).toMatch(/and remove any word that says something the page does not say\./);
    // The Morning News, 5 October: "This development comes after…" asserted a sequence the page did not.
    expect(flat).toContain("make sure no sentence asserts a sequence or cause between stories unless the page does");
    expect(flat).toMatch(/each story's number at most once/);
    expect(flat).toMatch(/never an invented story or fact to make the prose flow/);
    // The joins it used to suggest are now signposts.
    expect(flat).not.toMatch(/neutral words \("and", "meanwhile"/);
    expect(RESPONSE_SCHEMA.required).toContain("narrative");
  });

  /** M32: a feed is not a publication; the question and the subjects are the source's own. */
  it("asks YouTube's question for YouTube, with videos and channels as subjects, and a publication's otherwise", () => {
    const youtube = systemPrompt("YouTube", YOUTUBE_FRAMING).replace(/\s+/g, " ");
    expect(youtube).toContain('answer to "what is YouTube putting in front of this viewer today?", 100 to 250');
    expect(youtube).toContain("Every sentence's subject is a video, a channel, or a person in one, never YouTube or the feed and never a category");
    expect(youtube).not.toContain("what is this publication writing about now?");
    expect(systemPrompt("The Atlantic")).toContain("what is this publication writing about now?");
  });

  it("gives yesterday's page as background with its numbers removed, capped at its own limit", () => {
    const yesterday = capture("Old ⟦7⟧ Old story ⟦8⟧ Another old one\n" + "filler line\n".repeat(50));
    const background = backgroundText(yesterday, 120);
    expect(background).not.toMatch(/⟦\d+⟧/);
    expect(background).toContain("• Old story");
    expect(background).toMatch(/\[yesterday's page was cut here\]$/);
    expect(backgroundText(null, 120)).toBe("");
    const user = userPrompt(capture(), background);
    expect(user).toContain("TODAY'S PAGE (https://www.example.test/");
    expect(user).toContain("⟦1⟧ Council votes tonight");
    expect(user).toContain("YESTERDAY'S PAGE (background only");
  });
});

describe("the call", () => {
  it("puts the key in the header and never in the URL, and asks for the schema with the block's thinking budget", async () => {
    const fake = fakeGemini(ANSWER);
    const out = await callGemini({ apiKey: KEY, model: "gemini-2.5-flash", thinkingBudget: 1024, system: "s", user: "u", fetch: fake.impl });
    expect(fake.calls).toHaveLength(1);
    const { url, init } = fake.calls[0]!;
    expect(url).toBe(`${GEMINI_ENDPOINT}/gemini-2.5-flash:generateContent`);
    expect(url.includes(KEY)).toBe(false);
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    const body = JSON.parse(String(init.body));
    expect(body.generationConfig).toMatchObject({
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
      thinkingConfig: { thinkingBudget: 1024 },
    });
    expect(body.systemInstruction.parts[0].text).toBe("s");
    expect(out.usage).toEqual({ promptTokens: 3100, outputTokens: 240, thinkingTokens: 512 });
    // The thought part is not the answer.
    expect(out.json).toEqual(ANSWER);
  });

  it.each([
    ["an HTTP error, with the API's words and not the key", fakeGemini(null, { status: 400 }), /HTTP 400: API key not valid/],
    ["a stop for safety", fakeGemini(ANSWER, { finishReason: "SAFETY" }), /stopped early \(SAFETY\)/],
    ["an answer that is not JSON", fakeGemini(null, { parts: [{ text: "here is your page!" }] }), /was not JSON/],
  ])("is a ModelError on %s", async (_name, fake, message) => {
    const call = callGemini({ apiKey: KEY, model: "gemini-2.5-flash", thinkingBudget: 1024, system: "s", user: "u", fetch: fake.impl });
    await expect(call).rejects.toThrow(ModelError);
    const error = await call.catch((e: Error) => e);
    expect((error as Error).message).toMatch(message);
    expect((error as Error).message.includes(KEY)).toBe(false);
  });

  it("gives up at its timeout, says so, and does not retry", async () => {
    let calls = 0;
    const never = ((_url: string, init: RequestInit) => {
      calls += 1;
      return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    }) as unknown as typeof fetch;
    await expect(
      callGemini({ apiKey: KEY, model: "gemini-2.5-flash", thinkingBudget: 0, system: "s", user: "u", fetch: never, timeoutMs: 50 }),
    ).rejects.toThrow(/did not answer within 0 s|did not answer within/);
    expect(calls).toBe(1);
  });
});

describe("what is kept of the answer", () => {
  const meta = { model: "gemini-2.5-flash", thinkingBudget: 1024, generatedAt: "2026-10-04T09:01:00.000Z" };

  it("keeps numbers the capture has, once per format, and drops invented, repeated and empty ones", () => {
    const { output, dropped } = validateOutput(
      {
        articles: [
          { n: 2, line: "  The harbour   reopens. " },
          { n: 9, line: "A story the page never had." },
          { n: 2, line: "The harbour again." },
          { n: 1, line: "" },
          { n: "3", line: "A number as a string." },
          { n: 3, line: "A comet was seen over the hills." },
        ],
        drudge: {
          splash: [{ n: 3, headline: "COMET!" }, { n: 42, headline: "MADE UP" }],
          rows: [{ items: [{ n: 3, headline: "comet again" }, { n: 1, headline: "Council Votes" }] }, { items: [] }],
          singles: [{ n: 2, headline: "harbour reopens", rank: "lower" }, { n: 1, headline: "x", rank: "weird" }],
        },
      },
      // Deks under 2 and 3, so their lines stand; 1 is a bare headline.
      capture("Top\n⟦1⟧ Council votes tonight\n⟦2⟧ Harbour reopens\nThe harbour reopens after a year of repairs, with ferries back.\n⟦3⟧ Comet seen\nA comet was seen over the hills on Sunday evening by many.\n"),
      meta,
    );
    // An empty line is kept: the story is on the page, and the page gave it nothing beyond its headline.
    expect(output.articles).toEqual([
      { n: 2, line: "The harbour reopens." },
      { n: 1, line: "" },
      { n: 3, line: "A comet was seen over the hills." },
    ]);
    // The row kept only one item once its repeat was dropped, so it folds into the singles.
    expect(output.drudge).toEqual({
      splash: [{ n: 3, headline: "COMET!" }],
      rows: [],
      singles: [
        { n: 1, headline: "Council Votes", rank: "title" },
        { n: 2, headline: "harbour reopens", rank: "lower" },
      ],
    });
    // Three articles (invented, repeated, a string), the invented splash, and two repeats in drudge.
    expect(dropped).toBe(6);
    expect(output).toMatchObject({ source: "example", model: "gemini-2.5-flash", thinkingBudget: 1024 });
  });

  /** 6 October 2026: a line that only says the headline again is no line, whatever the model wrote. */
  it("blanks a line that restates its headline, counts it, and keeps a line that adds to it", () => {
    expect(restatesHeadline("A UMBC Poll indicates Gov. Moore leads Cox by a 2-to-1 margin.", "UMBC Poll: Moore leads Cox in race for governor by 2-to-1 margin")).toBe(true);
    expect(restatesHeadline("The council's vote tonight decides whether the ferry budget rises by a fifth.", "Council votes tonight")).toBe(false);
    expect(restatesHeadline("The.", "Anything at all")).toBe(true);
    const page = { ...capture("⟦1⟧ Council votes tonight on the harbour budget\nThe council votes tonight on its harbour budget, with a narrow majority.\n⟦2⟧ Harbour reopens\nThe harbour reopens after a year of repairs, with ferries back on Monday.\n"), links: [
      { n: 1, url: "https://www.example.test/2026/10/04/s-1", text: "Council votes tonight on the harbour budget" },
      { n: 2, url: "https://www.example.test/2026/10/04/s-2", text: "Harbour reopens" },
    ] };
    const { output } = validateOutput(
      {
        articles: [
          { n: 1, line: "The council votes tonight on its harbour budget." },
          { n: 2, line: "The harbour reopens after a year of repairs, with ferries back on Monday." },
        ],
        drudge: { splash: [], rows: [], singles: [] },
      },
      page,
      meta,
    );
    expect(output.articles).toEqual([
      { n: 1, line: "" },
      { n: 2, line: "The harbour reopens after a year of repairs, with ferries back on Monday." },
    ]);
    expect(output.linesDropped).toBe(1);
  });

  /** The page's own evidence of a dek, as four sources laid theirs out on 6 October 2026. */
  it("knows a dek from what follows a headline, or from a whole card's link words, and not from bylines or captions", () => {
    // The Times: the dek is the next line.
    expect(hasDek("⟦1⟧ Drone attack led to exit of aircraft\n\nTwelve bombers were withdrawn because of the risk of an attack, officials said.\n\n4 min read\n⟦2⟧ Next", 1, "Drone attack led to exit of aircraft")).toBe(true);
    // A card linked whole: the link's words carry the dek.
    expect(hasDek("⟦1⟧ Essay Mind Reason is more than a tool If intelligence is merely optimisation then machines will outrun us\n", 1, "Reason is more than a tool")).toBe(true);
    // A byline with separators, then a pull quote: the quote is the dek, the byline is not.
    expect(hasDek("⟦3⟧ What it feels like now\n\nA Writer | A Magazine | October 1, 2026 | 2,090 words\n\n", 3, "What it feels like now")).toBe(false);
    expect(hasDek("⟦3⟧ What it feels like now\n\nA Writer | A Magazine | October 1, 2026 | 2,090 words\n\n“I began to do what I do because of my dismay at how people are treated.”\n", 3, "What it feels like now")).toBe(true);
    // A headline, a byline, a time and a comment count, and a caption marked as one: no dek.
    expect(hasDek("⟦1⟧ Picture: Hundreds gathered on Monday night for a long vigil in memory of a girl.\n⟦1⟧ Hundreds march for justice\n\nA Reporter\n\n2h ago\n\n⟦1⟧ chat_bubble 3\n⟦2⟧ Next", 1, "Hundreds march for justice")).toBe(false);
  });

  /** The Banner, 6 October 13:30Z: an app promotion after the headline read as a dek, and a synonym restatement passed. */
  it("keeps a line only when it is drawn from the dek the page shows, and folds verb endings", () => {
    const text = "⟦7⟧ Hundreds march in the city for justice after a girl’s killing\n\nOct 5, 2026\n\nRead, watch, listen and discover. Explore local news your way.\n⟦8⟧ Next";
    const headline = "Hundreds march in the city for justice after a girl’s killing";
    expect(hasDek(text, 7, headline)).toBe(true);
    expect(drawnFrom("Hundreds of individuals marched in the city to demand justice following the killing of a girl.", dekTextOf(text, 7, headline), headline)).toBe(false);
    const page = { ...capture(text), links: [{ n: 7, url: "https://www.example.test/2026/10/04/s-7", text: headline }, { n: 8, url: "https://www.example.test/2026/10/04/s-8", text: "Next" }] };
    const { output } = validateOutput(
      { articles: [{ n: 7, line: "Hundreds of individuals marched in the city to demand justice following the killing of a girl." }], drudge: { splash: [], rows: [], singles: [] } },
      page,
      meta,
    );
    expect(output.articles).toEqual([{ n: 7, line: "" }]);
    expect(output.linesDropped).toBe(1);
    // A real dek, and a line drawn from it, stand.
    expect(drawnFrom("Twelve bombers were withdrawn because of the risk of an attack.", "Twelve B-1 bombers were withdrawn because of the risk of an attack, officials said.", "Drone attack led to exit of aircraft")).toBe(true);
    // A short dek, and a line naming the story with the headline's subject: what it adds is the dek's.
    expect(drawnFrom("Amazon warns communities not to block data centers, stating it is ‘the race our nation can’t afford to lose.’", "‘The race our nation can’t afford to lose.’", "Amazon writes scary blog warning communities not to block data centers")).toBe(true);
    // marched/march and killing/kill fold, so a restatement in those forms is one.
    expect(restatesHeadline("Hundreds marched over a killing.", "Hundreds march after killing")).toBe(true);
  });

  it("blanks a line drawn from a story's photo caption too, which the extractor marks, since a caption is not a dek", () => {
    const page = {
      ...capture("⟦1⟧ Picture: Hundreds gathered Monday night for a vigil at the harbour after the fire. ⟦1⟧ Hundreds march after the harbour fire ⟦2⟧ Comet seen"),
      links: [
        { n: 1, url: "https://www.example.test/2026/10/04/s-1", text: "Hundreds march after the harbour fire" },
        { n: 2, url: "https://www.example.test/2026/10/04/s-2", text: "Comet seen" },
      ],
    };
    const { output } = validateOutput(
      { articles: [{ n: 1, line: "Hundreds gathered on Monday night for a vigil at the harbour after the fire." }, { n: 2, line: "" }], drudge: { splash: [], rows: [], singles: [] } },
      page,
      meta,
    );
    expect(output.articles).toEqual([{ n: 1, line: "" }, { n: 2, line: "" }]);
    expect(output.linesDropped).toBe(1);
  });

  /** The smoke call's two bends (4 October 2026): a long splash, and a row of one. */
  it("folds a row of fewer than two into the singles as title, ahead of the model's own, and keeps rows of two", () => {
    const { output } = validateOutput(
      {
        articles: [{ n: 1, line: "a" }],
        drudge: {
          splash: [],
          rows: [{ items: [{ n: 3, headline: "COMET SIGHTED BY ALL" }] }, { items: [{ n: 1, headline: "A" }, { n: 2, headline: "B" }] }],
          singles: [{ n: 4, headline: "Essay on Quiet Streets", rank: "title" }],
        },
      },
      capture("⟦1⟧ a ⟦2⟧ b ⟦3⟧ c ⟦4⟧ d", 4),
      meta,
    );
    expect(output.drudge.rows).toEqual([[{ n: 1, headline: "A" }, { n: 2, headline: "B" }]]);
    expect(output.drudge.singles).toEqual([
      { n: 3, headline: "COMET SIGHTED BY ALL", rank: "title" },
      { n: 4, headline: "Essay on Quiet Streets", rank: "title" },
    ]);
  });

  it("keeps a splash headline over twelve words and counts it as the shape bent", () => {
    const long = "COUNCIL VOTES TONIGHT ON THE HARBOUR BUDGET AFTER A LONG WEEK OF HEARINGS AND DELAYS";
    const { output, shapeBent } = validateOutput(
      { articles: [{ n: 1, line: "a" }], drudge: { splash: [{ n: 1, headline: long }, { n: 2, headline: "FERRIES RETURN MONDAY" }], rows: [], singles: [] } },
      capture(),
      meta,
    );
    expect(output.drudge.splash.map((s) => s.headline)).toEqual([long, "FERRIES RETURN MONDAY"]);
    expect(shapeBent).toBe(1);
    expect(validateOutput(ANSWER, capture(), meta).shapeBent).toBe(0);
  });

  it("keeps a narrative's story links once and only for numbers the page has, joins plain runs, and counts its coverage", () => {
    const { output, dropped, narrativeCoverage } = validateOutput(
      {
        articles: [{ n: 1, line: "a" }, { n: 2, line: "b" }, { n: 3, line: "c" }, { n: 4, line: "d" }],
        drudge: { splash: [], rows: [], singles: [] },
        narrative: {
          paragraphs: [
            {
              segments: [
                { text: "  The Daily Example leads with " },
                { n: 1, text: "the council's vote" },
                { text: ", and " },
                { n: 9, text: "a story it never ran" },
                { text: " and " },
                { n: 1, text: "the vote again" },
                { text: ".  " },
              ],
            },
            { segments: [{ text: "Elsewhere, " }, { n: 2, text: "the harbour reopens" }, { text: "." }, { text: "   " }] },
            { segments: [] },
          ],
        },
      },
      capture("⟦1⟧ a ⟦2⟧ b ⟦3⟧ c ⟦4⟧ d", 4),
      meta,
    );
    expect(output.narrative!.paragraphs).toEqual([
      [
        { text: "The Daily Example leads with " },
        { n: 1, text: "the council's vote" },
        { text: ", and a story it never ran and the vote again." },
      ],
      [{ text: "Elsewhere, " }, { n: 2, text: "the harbour reopens" }, { text: "." }],
    ]);
    // An invented number and a repeat, both kept as words, unlinked.
    expect(dropped).toBe(2);
    // Two of the four stories articles kept.
    expect(narrativeCoverage).toBe(0.5);
  });

  it("treats a missing narrative as empty, not as a failure: the other formats still stand", () => {
    const { output, narrativeCoverage } = validateOutput(ANSWER, capture(), meta);
    expect(output.narrative).toEqual({ paragraphs: [] });
    expect(narrativeCoverage).toBe(0);
  });

  it("is a ModelError when no article survives, so a page is never shown empty as if it were read", () => {
    expect(() => validateOutput({ articles: [{ n: 99, line: "invented" }], drudge: {} }, capture(), meta)).toThrow(
      /nothing usable/,
    );
    expect(() => validateOutput("not even an object", capture(), meta)).toThrow(ModelError);
  });

  it("carries no address of its own: every number it keeps is one the capture can look up", () => {
    const { output } = validateOutput(ANSWER, capture(), meta);
    const numbers = [
      ...output.articles.map((a) => a.n),
      ...output.drudge.splash.map((d) => d.n),
      ...output.drudge.rows.flat().map((d) => d.n),
      ...output.drudge.singles.map((d) => d.n),
    ];
    for (const n of numbers) expect(capture().links.some((link) => link.n === n)).toBe(true);
    expect(JSON.stringify(output)).not.toMatch(/https?:/);
  });
});

/**
 * A scrubbed excerpt of a real capture (The Atlantic's landing page, 4 October
 * 2026): emails scrubbed, the owner's names redacted, cut at a link boundary,
 * checked against the marker file when it was made and by the repository guard
 * since. Public headlines only.
 */
describe("a real page's excerpt", () => {
  const excerpt = JSON.parse(readFileSync("test/fixtures/front-page/excerpt-theatlantic.json", "utf8")) as Capture;

  it("is a capture the editor can take: numbered links the text shows, no address with a query, no email", () => {
    expect(excerpt.links.length).toBeGreaterThan(10);
    for (const link of excerpt.links) {
      expect(excerpt.text.includes(`⟦${link.n}⟧`)).toBe(true);
      expect(new URL(link.url).search).toBe("");
    }
    expect(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(JSON.stringify(excerpt))).toBe(false);
  });

  it("runs through the editor's whole path with a narrative woven from the excerpt's own numbers", async () => {
    const numbers = excerpt.links.map((l) => l.n);
    const answer = {
      articles: numbers.map((n) => ({ n, line: `Line for ${n}.` })),
      drudge: { splash: [{ n: numbers[0], headline: "TOP" }], rows: [], singles: [] },
      narrative: {
        paragraphs: [
          { segments: [{ text: "The Atlantic is writing about " }, ...numbers.slice(0, 9).flatMap((n) => [{ n, text: `story ${n}` }, { text: ", " }]), { text: "and more." }] },
          { segments: [{ text: "Also " }, { n: 4242, text: "nothing real" }, { text: "." }] },
        ],
      },
    };
    const fake = fakeGemini(answer);
    const out = await organise({ apiKey: KEY, model: "gemini-2.5-flash", thinkingBudget: 1024, label: "The Atlantic", capture: excerpt, yesterday: null, backgroundBytes: 0, fetch: fake.impl });
    expect(JSON.parse(String(fake.calls[0]!.init.body)).contents[0].parts[0].text).toContain(excerpt.text);
    expect(out.narrativeCoverage).toBeCloseTo(9 / numbers.length);
    expect(out.dropped).toBe(1);
    expect(out.output.narrative!.paragraphs[1]).toEqual([{ text: "Also nothing real." }]);
  });

  it("keeps an answer's numbers the excerpt has and drops the rest", () => {
    const [first, second] = excerpt.links;
    const { output, dropped } = validateOutput(
      { articles: [{ n: first!.n, line: "A plain line." }, { n: 999, line: "Not on the page." }], drudge: { splash: [{ n: second!.n, headline: "HEADLINE" }], rows: [], singles: [] } },
      excerpt,
      { model: "gemini-2.5-flash", thinkingBudget: 1024, generatedAt: "x" },
    );
    // A page of bare headlines: the story is kept, its line is not (the page gave it no dek).
    expect(output.articles).toEqual([{ n: first!.n, line: "" }]);
    expect(dropped).toBe(1);
  });
});

/** 5 October 2026: one retry after a wait, for a network failure only. */
describe("a network failure", () => {
  const input = (fetchImpl: typeof fetch) => ({
    apiKey: KEY,
    model: "gemini-2.5-flash",
    thinkingBudget: 1024,
    label: "The Daily Example",
    capture: capture(),
    yesterday: null,
    backgroundBytes: 0,
    fetch: fetchImpl,
    retryWaitMs: 5,
  });
  /** A fetch that rejects the first `failures` times, as Node's does with no HTTP answer, then answers. */
  const flaky = (failures: number) => {
    let calls = 0;
    const answer = fakeGemini(ANSWER);
    const impl = (async (url: string, init: RequestInit) => {
      calls += 1;
      if (calls <= failures) throw new TypeError("fetch failed");
      return answer.impl(url, init);
    }) as unknown as typeof fetch;
    return { impl, calls: () => calls };
  };

  it("is retried once after the wait, and a second answer is used", async () => {
    const fake = flaky(1);
    const out = await organise(input(fake.impl));
    expect(fake.calls()).toBe(2);
    expect(out.output.articles).toHaveLength(2);
  });

  it("says so when the retry fails too, and tries no third time", async () => {
    const fake = flaky(5);
    await expect(organise(input(fake.impl))).rejects.toThrow("the model could not be reached: fetch failed, after one retry");
    expect(fake.calls()).toBe(2);
  });

  it("is never an HTTP error or an answer that is not JSON, which are not asked again", async () => {
    for (const fake of [fakeGemini(null, { status: 500, error: "Internal error" }), fakeGemini(null, { parts: [{ text: "not json" }] })]) {
      await expect(organise(input(fake.impl))).rejects.toThrow(ModelError);
      expect(fake.calls).toHaveLength(1);
    }
  });

  it("is what callGemini marks a refused connection and a timeout before headers, and not an HTTP error", async () => {
    const refused = await callGemini({
      apiKey: KEY,
      model: "m",
      thinkingBudget: 0,
      system: "s",
      user: "u",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    }).catch((e: ModelError) => e);
    expect((refused as ModelError).network).toBe(true);
    const slow = await callGemini({
      apiKey: KEY,
      model: "m",
      thinkingBudget: 0,
      system: "s",
      user: "u",
      timeoutMs: 20,
      fetch: ((_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch,
    }).catch((e: ModelError) => e);
    expect((slow as ModelError).network).toBe(true);
    const http = await callGemini({ apiKey: KEY, model: "m", thinkingBudget: 0, system: "s", user: "u", fetch: fakeGemini(null, { status: 503 }).impl }).catch((e: ModelError) => e);
    expect((http as ModelError).network).toBe(false);
  });
});

describe("organising one source", () => {
  it("prompts, calls once and validates, reporting usage, latency, drops and the background's size", async () => {
    const fake = fakeGemini(ANSWER);
    const out = await organise({
      apiKey: KEY,
      model: "gemini-2.5-flash",
      thinkingBudget: 1024,
      label: "The Daily Example",
      capture: capture(),
      yesterday: capture("Yesterday ⟦1⟧ Something else"),
      backgroundBytes: 60_000,
      fetch: fake.impl,
    });
    expect(fake.calls).toHaveLength(1);
    expect(out.output.articles).toHaveLength(2);
    expect(out.usage.promptTokens).toBe(3100);
    expect(out.dropped).toBe(0);
    expect(out.backgroundBytes).toBe(Buffer.byteLength("Yesterday • Something else", "utf8"));
    expect(out.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

/** 5 October 2026: the ban did not hold, so the narrator's words are linted and one draft is sent back. */
describe("the narrative's lint and its one corrective retry", () => {
  const narrated = (...sentences: string[]) => ({
    paragraphs: [sentences.flatMap((sentence, i) => [{ text: `${i ? " " : ""}${sentence} ` }, { n: i + 1, text: "a headline" }, { text: "." }])],
  });

  it("hits every phrase of the live Banner narrative, once a sentence", () => {
    const hits = lintNarrative(
      narrated(
        "Legal and accountability issues are front and center as",
        "Meanwhile,",
        "Public safety remains a concern with",
        "Additionally,",
        "Environmental and economic challenges are also highlighted by",
        "State politics involve",
        "Elsewhere,",
        "In sports,",
        "Finally,",
      ),
    );
    expect(hits).toEqual([
      "are front and center",
      "Meanwhile",
      "remains a concern",
      "Additionally",
      "are also highlighted",
      "State politics involve",
      "Elsewhere",
      "In sports",
      "Finally",
    ]);
    expect(lintNarrative(narrated("The paper also", "On the tech front,", "Other stories include", "In other news,"))).toHaveLength(4);
  });

  it("judges only the narrator's words: a headline may say what a sentence may not", () => {
    const narrative = { paragraphs: [[{ text: "The Banner leads with " }, { n: 1, text: "public safety remains a concern in Fells Point" }, { text: "." }]] };
    expect(lintNarrative(narrative)).toEqual([]);
    expect(lintNarrative(narrated("The council's", "and then the harbour's"))).toEqual([]);
    expect(lintNarrative(undefined)).toEqual([]);
  });

  /** A fetch answering each call in turn. */
  function inTurn(...answers: unknown[]) {
    const fakes = answers.map((answer) => (answer instanceof Error ? null : fakeGemini(answer)));
    const users: string[] = [];
    const schemas: string[][] = [];
    let i = 0;
    const impl = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      users.push(body.contents[0].parts[0].text);
      schemas.push(body.generationConfig.responseSchema.required);
      const fake = fakes[i++];
      if (!fake) return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503 });
      return fake.impl(url, init);
    }) as unknown as typeof fetch;
    return { impl, users, schemas };
  }
  const withNarrative = (...paragraph: { text: string; n?: number }[]) => ({ ...ANSWER, narrative: { paragraphs: [{ segments: paragraph }] } });
  const DIRTY = withNarrative({ text: "Meanwhile, " }, { n: 1, text: "the council votes tonight" }, { text: ". Additionally, " }, { n: 2, text: "the harbour reopens" }, { text: "." });
  const CLEAN = withNarrative({ text: "The Example leads with " }, { n: 1, text: "the council votes tonight" }, { text: ", and " }, { n: 2, text: "the harbour reopens" }, { text: "." });
  const WORSE = withNarrative({ text: "Meanwhile, " }, { n: 1, text: "x" }, { text: ". Elsewhere, " }, { n: 2, text: "y" }, { text: ". Finally, it is." });
  const organiseWith = (fetch: typeof globalThis.fetch) =>
    organise({ apiKey: KEY, model: "gemini-2.5-flash", thinkingBudget: 1024, label: "The Daily Example", capture: capture(), yesterday: null, backgroundBytes: 0, fetch });

  it("sends a dirty draft back once, quoting its hits, and keeps the clean retry", async () => {
    // The retry's own articles are not taken: only its narrative, measured against the first answer's stories.
    const fake = inTurn(DIRTY, { ...CLEAN, articles: [{ n: 3, line: "Something else entirely." }] });
    const out = await organiseWith(fake.impl);
    expect(out.output.articles.map((a) => a.n)).toEqual([1, 2]);
    expect(out.narrativeCoverage).toBe(1);
    expect(fake.users).toHaveLength(2);
    expect(fake.users[1]).toContain("YOUR DRAFT'S NARRATIVE:\nMeanwhile, ⟦1⟧[the council votes tonight]");
    expect(fake.users[1]).toContain('Your draft used: "Meanwhile", "Additionally". Rewrite those sentences so a story is the subject; keep');
    expect(fake.users[1]).toContain("every link; add no claim the page does not make. Return only the narrative, as { narrative }.");
    // The retry asks for the narrative alone: the whole page's articles again would double a long page for nothing kept.
    expect(fake.schemas).toEqual([["articles", "drudge", "narrative"], ["narrative"]]);
    expect(out.output.narrative!.paragraphs[0]![0]).toEqual({ text: "The Example leads with " });
    expect(out.output.narrativeLint).toEqual({ first: ["Meanwhile", "Additionally"], final: [], firstCoverage: 1, retry: "kept" });
    expect(out.usage.promptTokens).toBe(6200);
  });

  it("keeps the first draft when the retry is no better, or fails", async () => {
    const worse = await organiseWith(inTurn(DIRTY, WORSE).impl);
    expect(worse.output.narrative!.paragraphs[0]![0]).toEqual({ text: "Meanwhile, " });
    expect(worse.output.narrativeLint).toMatchObject({ first: ["Meanwhile", "Additionally"], final: ["Meanwhile", "Additionally"], retry: "not better" });
    const failed = await organiseWith(inTurn(DIRTY, new Error("503")).impl);
    expect(failed.output.narrativeLint).toMatchObject({ final: ["Meanwhile", "Additionally"], retry: "failed" });
    expect(failed.usage.promptTokens).toBe(3100);
  });

  it("calls once when the first draft is clean", async () => {
    const fake = inTurn(CLEAN);
    const out = await organiseWith(fake.impl);
    expect(fake.users).toHaveLength(1);
    expect(out.output.narrativeLint).toEqual({ first: [], final: [], firstCoverage: 1, retry: "none" });
    // The whole page the articles answer for: the capture's story links.
    expect(out.output.storyLinks).toBe(3);
  });

  it("keeps the first draft when the retry is cleaner but weaves fewer stories", async () => {
    const SHED = withNarrative({ text: "The Example leads with " }, { n: 1, text: "the council votes tonight" }, { text: "." });
    const out = await organiseWith(inTurn(DIRTY, SHED).impl);
    expect(out.output.narrative!.paragraphs[0]![0]).toEqual({ text: "Meanwhile, " });
    expect(out.output.narrativeLint).toEqual({ first: ["Meanwhile", "Additionally"], final: ["Meanwhile", "Additionally"], firstCoverage: 1, retry: "shed stories" });
    expect(out.narrativeCoverage).toBe(1);
  });
});
