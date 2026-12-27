import { GEMINI_ENDPOINT, ModelError, type ModelUsage } from "../front-page/model.ts";
import { emptyReason } from "../model/refusal.ts";

export interface GroundedCall {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  images?: readonly { mimeType: string; base64: string }[];
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface GroundedAnswer {
  text: string;
  /** Whether the model searched: it named queries or cited pages. */
  grounded: boolean;
  /** Each stretch of the answer a search supports, with the pages cited for it (4f4eba7: a start time's evidence). */
  citations?: { text: string; uri: string; url?: string; title: string | null }[];
  /**
   * Every page the search grounded the answer in, cited by a stretch of it or not (316f530: an answer that is an
   * address alone gets no supports, so no citations, though its source is among these).
   */
  sources?: { uri: string; url?: string; title: string | null }[];
  /** What `citedPages` did to the lists: redirects resolved, those that would not (kept as `url`), clocks skipped. */
  pages?: CitedPages;
  usage: Pick<ModelUsage, "promptTokens" | "outputTokens">;
}

const GROUNDED_TIMEOUT_MS = 60_000;

/** The answer's words, and whether a search grounded them; a ModelError when no words came back. */
export async function callGeminiGrounded(call: GroundedCall): Promise<GroundedAnswer> {
  const doFetch = call.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(call.model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": call.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: call.system }] },
        contents: [{ role: "user", parts: [{ text: call.user }, ...(call.images ?? []).map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } }))] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.7 },
      }),
      signal: AbortSignal.timeout(call.timeoutMs ?? GROUNDED_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ModelError(`the model could not be reached: ${(error as Error).message}`, true);
  }
  const body = (await response.json().catch(() => null)) as {
    candidates?: {
      finishReason?: string;
      content?: { parts?: { text?: string; thought?: boolean }[] };
      groundingMetadata?: {
        webSearchQueries?: string[];
        groundingChunks?: { web?: { uri?: string; title?: string } }[];
        groundingSupports?: { segment?: { text?: string }; groundingChunkIndices?: number[] }[];
      };
    }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    promptFeedback?: { blockReason?: string };
    error?: { message?: string };
  } | null;
  if (!response.ok) throw new ModelError(`the model answered HTTP ${response.status}${body?.error?.message ? `: ${body.error.message.slice(0, 200)}` : ""}`);
  const candidate = body?.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) throw new ModelError(`the model answered with no words (${emptyReason(body).reason})`);
  const grounding = candidate?.groundingMetadata;
  const meta = body?.usageMetadata ?? {};
  const chunks = grounding?.groundingChunks ?? [];
  const citations = (grounding?.groundingSupports ?? []).flatMap((support) =>
    (support.groundingChunkIndices ?? [])
      .map((i) => chunks[i]?.web)
      .filter((web): web is { uri: string; title?: string } => typeof web?.uri === "string")
      .map((web) => ({ text: support.segment?.text ?? "", uri: web.uri, title: web.title ?? null })),
  );
  const sources = chunks
    .map((chunk) => chunk?.web)
    .filter((web): web is { uri: string; title?: string } => typeof web?.uri === "string")
    .map((web) => ({ uri: web.uri, title: web.title ?? null }));
  return {
    text,
    grounded: (grounding?.webSearchQueries?.length ?? 0) > 0 || chunks.length > 0,
    citations,
    sources,
    usage: { promptTokens: meta.promptTokenCount ?? null, outputTokens: meta.candidatesTokenCount ?? null },
  };
}

/** Of one answer's lists: distinct redirects resolved and not, and entries skipped as not a page. */
export interface CitedPages {
  resolved: number;
  unresolved: number;
  skipped: number;
}

const REDIRECT_HOST = "vertexaisearch.cloud.google.com";

/** The search's clock ("Current time information in Baltimore, MD, US."), a google.com/search link: not a page. */
const notAPage = (entry: { uri: string; title: string | null }): boolean => {
  if (/^current time information/i.test(entry.title ?? "")) return true;
  try {
    const url = new URL(entry.uri);
    return /(^|\.)google\.com$/.test(url.hostname) && url.pathname === "/search";
  } catch {
    return true;
  }
};

/**
 * Each cited page as a real address (plan, 29 October): every distinct grounding redirect resolved once, at answer
 * time, by `locate` (capture.ts's trackerDestination: Location only, never a body, never a profile), and `url` set
 * beside `uri`; a redirect that will not resolve is kept as its own `url`, an address that is not a redirect is its
 * own, and the search's clock gets none. Sources are then one per url; citations one per stretch and url, since a
 * stretch's evidence is what a start time is read from.
 */
export async function citedPages<A extends Pick<GroundedAnswer, "citations" | "sources">>(
  answer: A,
  locate: (url: string) => Promise<string | null>,
): Promise<A & { pages: CitedPages }> {
  const pages: CitedPages = { resolved: 0, unresolved: 0, skipped: 0 };
  const where = new Map<string, string>();
  for (const entry of [...(answer.sources ?? []), ...(answer.citations ?? [])]) {
    if (notAPage(entry) || where.has(entry.uri)) continue;
    let redirect = false;
    try {
      redirect = new URL(entry.uri).hostname === REDIRECT_HOST;
    } catch {
      // notAPage has it.
    }
    if (!redirect) {
      where.set(entry.uri, entry.uri);
      continue;
    }
    const found = await locate(entry.uri).catch(() => null);
    if (found) pages.resolved++;
    else pages.unresolved++;
    where.set(entry.uri, found ?? entry.uri);
  }
  const placed = <E extends { uri: string; title: string | null }>(entry: E): E & { url?: string } => {
    const url = where.get(entry.uri);
    return url ? { ...entry, url } : entry;
  };
  const once = <E extends { uri: string; url?: string }>(entries: readonly E[], key: (entry: E) => string): E[] => {
    const seen = new Set<string>();
    return entries.filter((entry) => {
      const k = key(entry);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const sources = once((answer.sources ?? []).map(placed), (entry) => entry.url ?? entry.uri);
  const citations = once((answer.citations ?? []).map(placed), (entry) => `${entry.text}\n${entry.url ?? entry.uri}`);
  pages.skipped = [...sources, ...citations].filter((entry) => entry.url === undefined).length;
  return { ...answer, citations, sources, pages };
}
