/**
 * Why a model call answered nothing, said where it is thrown and kept where it
 * is counted (plan 8413cf9). Run 29 to run 34 each logged one "picture no
 * answer": one edit of one poster, refused inside the timeout every make, its
 * reason dropped at three joins. Gemini says why an answer is empty, the
 * prompt's block reason or the candidate's finish reason; these say it on.
 */

/** A finish or block reason that is the model's policy, not chance: asked again, the same call is refused the same way. */
const POLICY = /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/;

export const isPolicyReason = (reason: string): boolean => POLICY.test(reason);

type EmptyBody = {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  promptFeedback?: { blockReason?: string };
} | null;

/**
 * Why a Gemini answer carries nothing usable: "blocked: PROHIBITED_CONTENT" (the prompt's block reason), else the
 * candidate's finish reason ("IMAGE_SAFETY", "STOP"), else "no candidate"; and the words it gave instead, if any.
 */
export function emptyReason(body: EmptyBody): { reason: string; words: string } {
  const candidate = body?.candidates?.[0];
  const words = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const blocked = body?.promptFeedback?.blockReason;
  const reason = blocked ? `blocked: ${blocked}` : candidate ? (candidate.finishReason ?? "no finish reason") : "no candidate";
  return { reason, words };
}

/** An answer's empty reason as an error says it: "(IMAGE_SAFETY)", or "(STOP): words only, "I can't…"". */
export const saidEmpty = ({ reason, words }: { reason: string; words: string }): string => `(${reason})${words ? `: words only, "${words.slice(0, 100)}"` : ""}`;

/**
 * The class of a refused or failed call, as a run's tally counts it: its HTTP status when the model answered one,
 * else what kind of nothing came back, with the model's reason when it gave one.
 */
export function refusalClass(message: string): string {
  const status = /\bHTTP (\d{3})\b/.exec(message)?.[1];
  if (status) return status;
  if (/did not answer within|due to timeout|timed? ?out/i.test(message)) return "timeout";
  if (/could not be reached/.test(message)) return "unreachable";
  // What came back empty, with the model's reason in brackets when it gave one.
  for (const [said, kind] of [
    [/answered with no picture(?: \(([^)]*)\))?/, "no picture"],
    [/answered with no words(?: \(([^)]*)\))?/, "no words"],
    [/stopped early(?: \(([^)]*)\))?/, "stopped early"],
    [/returned no answer(?: \(([^)]*)\))?/, "no answer"],
  ] as const) {
    const found = said.exec(message);
    if (found) return found[1] ? `${kind} (${found[1]})` : kind;
  }
  if (/\bdeclined\b/.test(message)) return "declined";
  if (/not JSON|did not match its schema/.test(message)) return "unreadable answer";
  return "no answer";
}
