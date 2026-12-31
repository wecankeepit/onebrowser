/**
 * What a web search answers with (plan c7e5d83): its words, whether a search grounded them, and the pages behind each stretch of them. The searches run
 * on the subscription (web-search.ts); the grounded Gemini call this shape comes from was paid by key, and went on 31 December 2026.
 */
import type { ModelUsage } from "../front-page/model.ts";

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
  usage: Pick<ModelUsage, "promptTokens" | "outputTokens">;
}
