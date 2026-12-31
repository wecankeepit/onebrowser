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

/** Why a key, or the account behind it, can't be used at all: the credit is gone, the key is refused, or the quota of a day or longer is used up. */
export type AccountRefusal = "credit" | "key" | "limit";

/** Said after the status of a 429 whose whole body names the quota of a day or longer, or a spending cap: the first words of Google's body are the same for a minute's. */
export const QUOTA_GONE = ", its quota is used up";
const LONG_QUOTA = /per[_ ]?day|per[_ ]?month|\bdaily\b|\bmonthly\b|spend(?:ing)? (?:cap|limit)/i;
export const quotaGone = (status: number, body: unknown): boolean => status === 429 && LONG_QUOTA.test(JSON.stringify(body ?? ""));

/**
 * Whether a call's error says that every further call with this key would be refused too, read from the error's own words. Null for an ordinary 429 (a minute's), a 5xx, a 403 about
 * what was sent, and whatever else may be one call's bad luck.
 */
export function accountRefusal(message: string): AccountRefusal | null {
  const found = /\bthe model answered HTTP (\d{3})\b(.*)/s.exec(message);
  if (!found) return null;
  const [status, said] = [Number(found[1]), found[2]!];
  if (status === 402) return "credit";
  if (status === 401) return "key";
  if (status === 400) return /api[ _]key (?:not valid|not found|expired|invalid)|api_key_invalid/i.test(said) ? "key" : null;
  if (status === 403) {
    if (/moderat|flagged|safety/i.test(said)) return null;
    if (/billing|prepa(?:id|y)|\bcredits?\b/i.test(said)) return "credit";
    return /\bkey\b|permission|project|account|consumer|credential|denied|disabled|suspended|unregistered/i.test(said) ? "key" : null;
  }
  if (status !== 429) return null;
  if (/prepa(?:id|y)|\bcredits?\b.*\b(?:depleted|exhausted|used up)|insufficient[ _](?:quota|credits?|balance)/i.test(said)) return "credit";
  return said.startsWith(QUOTA_GONE) || LONG_QUOTA.test(said) ? "limit" : null;
}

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
