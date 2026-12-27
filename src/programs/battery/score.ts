/**
 * Scoring a hermes battery reply (card H8, contract program-seats §27.1). The reply is lines `A1: …`, `A2: …`; each check reads its own
 * answer, so a model's other words cost it nothing. Whitespace and line breaks do not matter (a caption kept on two lines is right), nor
 * case, quotes or markdown stars. A turn that was refused, timed out, errored or came back empty counts every check in it as wrong.
 */
import type { Check } from "./items.ts";

const NUMBER_WORDS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16 };

/** The text of each label's answer: from after `A1:` to the next label, the last mention of a label winning. */
export function answersOf(reply: string, labels: readonly string[]): Map<string, string> {
  const plain = reply.replace(/\r/g, "").replace(/[*`]/g, "");
  const at: { label: string; start: number; end: number }[] = [];
  for (const m of plain.matchAll(/(?:^|\n)[ \t>#_-]*\(?(A\d+)[ \t]*[:.)\]-]/g)) {
    const label = m[1]!;
    if (labels.includes(label)) at.push({ label, start: m.index!, end: m.index! + m[0].length });
  }
  const out = new Map<string, string>();
  at.forEach((hit, i) => out.set(hit.label, plain.slice(hit.end, i + 1 < at.length ? at[i + 1]!.start : plain.length)));
  return out;
}

const squash = (s: string): string => s.toLowerCase().replace(/[\s"'“”‘’`*_]/g, "");

/** A text answer is right when it holds the expected text (whitespace and quotes aside) with at most a few words more. */
function textRight(answer: string, expect: string): boolean {
  const a = squash(answer);
  const e = squash(expect);
  return a.includes(e) && a.length <= e.length + 16;
}

/** The first m:ss in the answer, as seconds, or null. */
function timeOf(answer: string): number | null {
  const m = /(\d{1,2}):(\d{2})\b/.exec(answer);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** The first number in the answer (a digit string or a number word), any m:ss left out first. */
function numberOf(answer: string): number | null {
  const bare = answer.replace(/\d{1,2}:\d{2}/g, " ").toLowerCase();
  const m = /\b(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen)\b/.exec(bare);
  if (!m) return null;
  return /^\d+$/.test(m[1]!) ? Number(m[1]) : (NUMBER_WORDS[m[1]!] ?? null);
}

function wordsOf(answer: string): Set<string> {
  return new Set(answer.toLowerCase().match(/[a-z]+/g) ?? []);
}

export function checkRight(check: Check, answer: string | undefined): boolean {
  if (answer === undefined || !answer.trim()) return false;
  switch (check.kind) {
    case "text":
      return textRight(answer, check.expect);
    case "number":
      return numberOf(answer) === check.expect;
    case "time":
      return timeOf(answer) === check.expect;
    case "words": {
      const have = wordsOf(answer);
      return check.require.every((w) => have.has(w)) && !check.forbid.some((w) => have.has(w));
    }
  }
}

export interface Scored {
  right: number;
  of: number;
  /** The labels answered wrong. */
  missed: string[];
}

/** A reply scored against an item's checks; `reply` null (the turn was refused, timed out, errored or empty) is every check wrong. */
export function scoreReply(reply: string | null, checks: readonly Check[]): Scored {
  const answers = reply && reply.trim() ? answersOf(reply, checks.map((c) => c.label)) : new Map<string, string>();
  const missed = checks.filter((c) => !checkRight(c, answers.get(c.label))).map((c) => c.label);
  return { right: checks.length - missed.length, of: checks.length, missed };
}
