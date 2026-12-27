/**
 * Plan c7e5d83: the description's grounded call. Pinned: Google Search on as
 * a tool, no JSON schema (a grounded call cannot have one), the picture sent
 * after the words, the answer's words with the model's thoughts left out, and
 * "grounded" only when the model searched or cited. And each cited redirect
 * resolved to its page once, at answer time (plan, 29 October).
 */
import { describe, expect, it } from "vitest";
import { callGeminiGrounded, citedPages } from "../src/bmoretgif/grounded.ts";

const answer = (body: unknown, status = 200) => async () => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

describe("the grounded description call", () => {
  it("searches as a tool, answers in words, and says whether a search grounded them", async () => {
    const asked: RequestInit[] = [];
    const out = await callGeminiGrounded({
      apiKey: "k",
      model: "gemini-2.5-flash",
      system: "You write the description.",
      user: "Happening: Get the Led Out",
      images: [{ mimeType: "image/jpeg", base64: "AAAA" }],
      fetch: (async (_url: string, init: RequestInit) => {
        asked.push(init);
        return answer({
          candidates: [{ content: { parts: [{ text: "planning…", thought: true }, { text: "Get the Led Out plays " }, { text: "Led Zeppelin note for note." }] }, groundingMetadata: { webSearchQueries: ["Get the Led Out tribute"] } }],
          usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 40 },
        })();
      }) as never,
    });
    expect(out).toEqual({ text: "Get the Led Out plays Led Zeppelin note for note.", grounded: true, citations: [], sources: [], usage: { promptTokens: 900, outputTokens: 40 } });
    const body = JSON.parse(String(asked[0]!.body));
    expect(body.tools).toEqual([{ google_search: {} }]);
    expect(body.generationConfig.responseSchema).toBeUndefined();
    expect(body.generationConfig.responseMimeType).toBeUndefined();
    expect(body.systemInstruction).toEqual({ parts: [{ text: "You write the description." }] });
    expect(body.contents[0].parts[1]).toEqual({ inlineData: { mimeType: "image/jpeg", data: "AAAA" } });
  });

  /** 4f4eba7: a start time counts only where a cited page supports it. */
  it("gives each stretch of its answer a search supports, with the pages cited for it", async () => {
    const out = await callGeminiGrounded({
      apiKey: "k",
      model: "m",
      system: "s",
      user: "u",
      fetch: answer({
        candidates: [
          {
            content: { parts: [{ text: "2026-10-24 19:30 Doors at 7:30 pm.\nMore." }] },
            groundingMetadata: {
              webSearchQueries: ["show times"],
              groundingChunks: [{ web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", title: "venue.test" } }, { web: {} }],
              groundingSupports: [{ segment: { text: "2026-10-24 19:30 Doors at 7:30 pm." }, groundingChunkIndices: [0, 1] }, { segment: { text: "More." }, groundingChunkIndices: [] }],
            },
          },
        ],
      }) as never,
    });
    expect(out.citations).toEqual([{ text: "2026-10-24 19:30 Doors at 7:30 pm.", uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", title: "venue.test" }]);
    // Every page grounded on, cited or not (316f530); a chunk with no page is none.
    expect(out.sources).toEqual([{ uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", title: "venue.test" }]);
  });

  it("is not grounded when the model did not search, and fails with no words or an HTTP error", async () => {
    const plain = await callGeminiGrounded({ apiKey: "k", model: "m", system: "s", user: "u", fetch: answer({ candidates: [{ content: { parts: [{ text: "A show." }] }, groundingMetadata: { webSearchQueries: [] } }] }) as never });
    expect(plain.grounded).toBe(false);
    await expect(callGeminiGrounded({ apiKey: "k", model: "m", system: "s", user: "u", fetch: answer({ candidates: [{ content: { parts: [] } }] }) as never })).rejects.toThrow(/no words/);
    await expect(callGeminiGrounded({ apiKey: "k", model: "m", system: "s", user: "u", fetch: answer({ error: { message: "quota" } }, 429) as never })).rejects.toThrow(/HTTP 429: quota/);
  });

  it("says why no words came: the finish reason, or the prompt's block (plan 8413cf9)", async () => {
    const said = (body: unknown) => callGeminiGrounded({ apiKey: "k", model: "m", system: "s", user: "u", fetch: answer(body) as never }).catch((e) => e.message);
    expect(await said({ candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] })).toBe("the model answered with no words (SAFETY)");
    expect(await said({ promptFeedback: { blockReason: "BLOCKLIST" } })).toBe("the model answered with no words (blocked: BLOCKLIST)");
    expect(await said({ candidates: [] })).toBe("the model answered with no words (no candidate)");
  });
});

describe("each cited page as a real address", () => {
  const redirect = (id: string) => `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${id}`;
  const clock = { uri: "https://www.google.com/search?q=time+in+the+city", title: "Current time information in the city." };

  it("resolves each distinct redirect once, keeps one that will not resolve, gives the clock none, and dedupes by url", async () => {
    const asked: string[] = [];
    const leads: Record<string, string | null> = { [redirect("a")]: "https://friends.test/events/fall-fair", [redirect("b")]: "https://friends.test/events/fall-fair", [redirect("c")]: null };
    const out = await citedPages(
      {
        citations: [
          { text: "Doors at 7.", uri: redirect("a"), title: "friends.test" },
          { text: "Doors at 7.", uri: redirect("b"), title: "friends.test" },
          { text: "In the garden.", uri: redirect("b"), title: "friends.test" },
          { text: "It is noon.", ...clock },
        ],
        sources: [
          { uri: redirect("a"), title: "friends.test" },
          { uri: redirect("b"), title: "friends.test" },
          { uri: redirect("c"), title: "listings.test" },
          { uri: "https://plain.test/page", title: "plain.test" },
          clock,
        ],
      },
      async (url) => {
        asked.push(url);
        if (url === redirect("c")) throw new Error("timed out");
        return leads[url] ?? null;
      },
    );
    expect(asked).toEqual([redirect("a"), redirect("b"), redirect("c")]);
    expect(out.sources).toEqual([
      { uri: redirect("a"), url: "https://friends.test/events/fall-fair", title: "friends.test" },
      { uri: redirect("c"), url: redirect("c"), title: "listings.test" },
      { uri: "https://plain.test/page", url: "https://plain.test/page", title: "plain.test" },
      clock,
    ]);
    // One per stretch and page: a stretch's evidence is what a start time is read from.
    expect(out.citations).toEqual([
      { text: "Doors at 7.", uri: redirect("a"), url: "https://friends.test/events/fall-fair", title: "friends.test" },
      { text: "In the garden.", uri: redirect("b"), url: "https://friends.test/events/fall-fair", title: "friends.test" },
      { text: "It is noon.", ...clock },
    ]);
    expect(out.pages).toEqual({ resolved: 2, unresolved: 1, skipped: 2 });
  });

  it("asks nothing of an answer that cites nothing", async () => {
    const out = await citedPages({ citations: [], sources: [] }, async () => {
      throw new Error("not asked");
    });
    expect(out).toEqual({ citations: [], sources: [], pages: { resolved: 0, unresolved: 0, skipped: 0 } });
  });
});
