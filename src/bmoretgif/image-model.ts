/**
 * The image model, M40 (plan 0860600): one `generateContent` call that answers
 * with a picture, for the card's image pipeline. An edit sends the picture and
 * says what to blend out; a generation sends words only. The cheapest model
 * that does these plain edits, gemini-2.5-flash-image, on the front page's key;
 * the assembly wires it (collation's `image` dep).
 */
import { GEMINI_ENDPOINT, ModelError, type ModelUsage } from "../front-page/model.ts";
import { emptyReason, isPolicyReason, saidEmpty } from "../model/refusal.ts";

/**
 * An answer with no picture (plan 8413cf9), with the model's reason: `declined` when the reason is its policy (a
 * safety, prohibited-content or recitation finish, or a block), which the same call would meet again.
 */
export class PictureRefused extends ModelError {
  readonly reason: string;
  readonly declined: boolean;
  readonly model: string;
  constructor(message: string, reason: string, model: string) {
    super(message);
    this.reason = reason;
    this.declined = isPolicyReason(reason);
    this.model = model;
  }
}

export interface ImageCall {
  apiKey: string;
  model: string;
  prompt: string;
  images?: readonly { mimeType: string; base64: string }[];
  /** The frame asked for (plan c12fd91), "4:3", through `imageConfig`; none for an edit, which keeps its picture's. */
  aspectRatio?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface ImageAnswer {
  mimeType: string;
  base64: string;
  usage: Pick<ModelUsage, "promptTokens" | "outputTokens">;
}

const IMAGE_TIMEOUT_MS = 90_000;

/** The picture the model answers with, or a ModelError; it never answers with words alone and passes. */
export async function callGeminiImage(call: ImageCall): Promise<ImageAnswer> {
  const doFetch = call.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(call.model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": call.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: call.prompt }, ...(call.images ?? []).map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } }))] }],
        generationConfig: { responseModalities: ["IMAGE"], ...(call.aspectRatio ? { imageConfig: { aspectRatio: call.aspectRatio } } : {}) },
      }),
      signal: AbortSignal.timeout(call.timeoutMs ?? IMAGE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ModelError(`the image model could not be reached: ${(error as Error).message}`, true);
  }
  const body = (await response.json().catch(() => null)) as {
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string } }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    promptFeedback?: { blockReason?: string };
    error?: { message?: string };
  } | null;
  if (!response.ok) throw new ModelError(`the image model answered HTTP ${response.status}${body?.error?.message ? `: ${body.error.message.slice(0, 200)}` : ""}`);
  const part = body?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part?.inlineData?.data || !/^image\//i.test(part.inlineData.mimeType ?? "")) {
    const empty = emptyReason(body);
    throw new PictureRefused(`the image model answered with no picture ${saidEmpty(empty)}`, empty.reason, call.model);
  }
  const meta = body?.usageMetadata ?? {};
  return { mimeType: part.inlineData.mimeType!, base64: part.inlineData.data, usage: { promptTokens: meta.promptTokenCount ?? null, outputTokens: meta.candidatesTokenCount ?? null } };
}
