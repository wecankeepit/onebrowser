/**
 * Plan 0860600: the image model's one call. Pinned: the picture asked for as
 * the answer, the pictures sent after the words, the key in its header and
 * never the address, and an answer with no picture an error, never a pass.
 */
import { describe, expect, it } from "vitest";
import { callGeminiImage, PictureRefused } from "../src/bmoretgif/image-model.ts";
import { ModelError } from "../src/front-page/model.ts";

const answer = (body: unknown, status = 200) => async () => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

describe("the image model", () => {
  it("asks for a picture, sends the words then the pictures, and answers with the picture and its usage", async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    const out = await callGeminiImage({
      apiKey: "k",
      model: "gemini-2.5-flash-image",
      prompt: "Remove the text.",
      images: [{ mimeType: "image/jpeg", base64: "AAAA" }],
      fetch: (async (url: string, init: RequestInit) => {
        asked.push({ url, init });
        return answer({ candidates: [{ content: { parts: [{ text: "Here it is." }, { inlineData: { mimeType: "image/png", data: "iVBO" } }] } }], usageMetadata: { promptTokenCount: 1290, candidatesTokenCount: 1300 } })();
      }) as never,
    });
    expect(out).toEqual({ mimeType: "image/png", base64: "iVBO", usage: { promptTokens: 1290, outputTokens: 1300 } });
    expect(asked[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent");
    expect(asked[0]!.url).not.toContain("k");
    expect((asked[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
    const body = JSON.parse(String(asked[0]!.init.body));
    expect(body.generationConfig).toEqual({ responseModalities: ["IMAGE"] });
    expect(body.contents[0].parts).toEqual([{ text: "Remove the text." }, { inlineData: { mimeType: "image/jpeg", data: "AAAA" } }]);
  });

  it("asks a drawing's frame through imageConfig, and none for a call that names none (plan c12fd91)", async () => {
    const bodies: { generationConfig: unknown }[] = [];
    const fetch = (async (_url: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), answer({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "iVBO" } }] } }] })())) as never;
    await callGeminiImage({ apiKey: "k", model: "gemini-3.1-flash-image", prompt: "Draw.", aspectRatio: "4:3", fetch });
    await callGeminiImage({ apiKey: "k", model: "gemini-3.1-flash-image", prompt: "Remove the text.", images: [{ mimeType: "image/jpeg", base64: "AAAA" }], fetch });
    expect(bodies.map((b) => b.generationConfig)).toEqual([{ responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "4:3" } }, { responseModalities: ["IMAGE"] }]);
  });

  it("fails on an answer with no picture, an HTTP error, or no answer at all", async () => {
    await expect(callGeminiImage({ apiKey: "k", model: "m", prompt: "p", fetch: answer({ candidates: [{ content: { parts: [{ text: "I can't." }] } }] }) as never })).rejects.toThrow(/no picture/);
    await expect(callGeminiImage({ apiKey: "k", model: "m", prompt: "p", fetch: answer({ error: { message: "quota" } }, 429) as never })).rejects.toThrow(/HTTP 429: quota/);
    const down = callGeminiImage({ apiKey: "k", model: "m", prompt: "p", fetch: (async () => Promise.reject(new Error("ECONNRESET"))) as never });
    await expect(down).rejects.toBeInstanceOf(ModelError);
    await expect(down).rejects.toMatchObject({ network: true });
  });

  it("says why no picture came, and calls a refusal by the model's policy declined (plan 8413cf9)", async () => {
    const said = (body: unknown) => callGeminiImage({ apiKey: "k", model: "gemini-2.5-flash-image", prompt: "p", fetch: answer(body) as never }).catch((e) => e);
    const safety = await said({ candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [] } }] });
    expect(safety).toBeInstanceOf(PictureRefused);
    expect(safety).toMatchObject({ message: "the image model answered with no picture (IMAGE_SAFETY)", reason: "IMAGE_SAFETY", declined: true, model: "gemini-2.5-flash-image", network: false });
    expect(await said({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } })).toMatchObject({ message: "the image model answered with no picture (blocked: PROHIBITED_CONTENT)", declined: true });
    expect(await said({ candidates: [{ finishReason: "IMAGE_RECITATION" }] })).toMatchObject({ declined: true });
    // Words alone, or nothing at all, may be chance: said, never declined.
    expect(await said({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "I can't make that picture." }] } }] })).toMatchObject({
      message: 'the image model answered with no picture (STOP): words only, "I can\'t make that picture."',
      declined: false,
    });
    expect(await said({})).toMatchObject({ message: "the image model answered with no picture (no candidate)", declined: false });
  });
});
