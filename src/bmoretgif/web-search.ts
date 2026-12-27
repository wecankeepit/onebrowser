import type { BrowseOutcome, BrowseRequest, Effort } from "../browse/run.ts";
import { withoutQuery } from "../browse/stream.ts";
import type { SearchOutcome } from "./collate.ts";

/** What a search is for, as its caller names it: its records' kind in searches/ (ownpage, performer, times), or the writer's facts. */
export type SearchKind = "ownpage" | "performer" | "times" | "facts";

/** The searcher's answer with the effort and model that gave it, so a search's record can say which answered. */
export type SearchedOutcome = SearchOutcome & { by: { effort: Effort; model: string | null } };

const PAGE = {
  type: "object",
  properties: { url: { type: "string" }, title: { type: ["string", "null"] } },
  required: ["url", "title"],
  additionalProperties: false,
} as const;

export const SEARCH_ANSWER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    text: { type: "string", description: "The answer, exactly as the instructions ask for it." },
    citations: {
      type: "array",
      description: "Each stretch of the answer a page you read or found supports, copied from the answer, with that page.",
      items: { type: "object", properties: { text: { type: "string" }, ...PAGE.properties }, required: ["text", "url", "title"], additionalProperties: false },
    },
    sources: { type: "array", description: "Every page the answer rests on.", items: PAGE },
  },
  required: ["text", "citations", "sources"],
  additionalProperties: false,
};

/** A search's limits: Haiku's measured calls took 18 to 34 s in 4 to 8 steps; effort 1 unless its kind says otherwise. */
export const SEARCH_LIMITS = { effort: 1, maxSteps: 25, timeoutMs: 180_000 } as const;

/**
 * A search's effort by its kind. Run 54 (5 November 2026), every search at 1: Haiku answered NONE to 34 of 51 own-page
 * searches, 6 main links coming from search (Gemini's run 53, 12), while its performer searches kept 17 of 30 and read
 * 16. So own pages are asked at 2 (Sonnet 5.5 at low, by browse.effort), the rest at 1.
 */
export const SEARCH_EFFORT: Readonly<Record<SearchKind, Effort>> = { ownpage: 2, performer: 1, times: 1, facts: 1 };

/** The runner's request for one grounded-call prompt, at its kind's effort unless the caller names one. */
export function searchRequest(call: { system: string; user: string; kind?: SearchKind }, effort: Effort = call.kind ? SEARCH_EFFORT[call.kind] : SEARCH_LIMITS.effort): BrowseRequest {
  return {
    mode: "search",
    prompt: [call.system, call.user, 'Give the answer in "text", exactly as asked above; in "citations" each stretch of it a page supports, with that page; in "sources" every page it rests on.'].join("\n\n"),
    schema: SEARCH_ANSWER_SCHEMA,
    ...SEARCH_LIMITS,
    effort,
  };
}

const isHttp = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url);
const titleOf = (title: unknown) => (typeof title === "string" && title.trim() ? title : null);

/** The whole call's tokens, from modelUsage, as the usage block names them; the usage block when there is none. */
function totals(outcome: Pick<BrowseOutcome, "modelUsage" | "usage">): Record<string, unknown> | null {
  const models = Object.values(outcome.modelUsage ?? {});
  if (models.length === 0) return outcome.usage ?? null;
  const sum = (key: string) => models.reduce((total, model) => total + (typeof model?.[key] === "number" ? (model[key] as number) : 0), 0);
  return {
    input_tokens: sum("inputTokens"),
    output_tokens: sum("outputTokens"),
    cache_read_input_tokens: sum("cacheReadInputTokens"),
    cache_creation_input_tokens: sum("cacheCreationInputTokens"),
    web_search_requests: sum("webSearchRequests"),
  };
}

/** The model's sources, then each page it fetched that they leave out, once each by origin and path; its title none. */
function withFetched(sources: { uri: string; url: string; title: string | null }[], fetched: readonly { url: string }[]): { uri: string; url: string; title: string | null }[] {
  const seen = new Set(sources.map((source) => withoutQuery(source.url) ?? source.url));
  const added = fetched.filter((page) => isHttp(page.url) && !seen.has(page.url) && seen.add(page.url));
  return [...sources, ...added.map((page) => ({ uri: page.url, url: page.url, title: null }))];
}

/** The runner's outcome as collation's searcher answers: no answer unless the call answered in the schema's shape. */
export function searchedAnswer(outcome: BrowseOutcome): SearchedOutcome {
  const given = outcome.answer && typeof outcome.answer === "object" ? (outcome.answer as Record<string, unknown>) : null;
  const text = typeof given?.["text"] === "string" ? given["text"].trim() : "";
  const list = (key: string) => (Array.isArray(given?.[key]) ? (given[key] as Record<string, unknown>[]) : []).filter((page) => page && isHttp(page["url"]));
  const answered = outcome.ok && text !== "";
  return {
    ok: answered,
    failure: outcome.failure ?? (answered ? null : "no answer in the search answer's shape"),
    answer: answered
      ? {
          text,
          // It searched or fetched: what Gemini's grounded flag says, the queries or pages behind the words.
          grounded: (outcome.webSearches ?? 0) > 0 || outcome.pages.length > 0,
          citations: list("citations")
            .filter((c) => typeof c["text"] === "string" && c["text"] !== "")
            .map((c) => ({ text: c["text"] as string, uri: c["url"] as string, url: c["url"] as string, title: titleOf(c["title"]) })),
          sources: withFetched(
            list("sources").map((s) => ({ uri: s["url"] as string, url: s["url"] as string, title: titleOf(s["title"]) })),
            outcome.pages,
          ),
        }
      : null,
    device: null,
    steps: outcome.steps,
    by: { effort: outcome.effort, model: outcome.model ?? null },
    usage: totals(outcome),
  };
}
