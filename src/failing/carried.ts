/** Card QF1: the kinds and their days, and what one machine tells the next of them. Imports nothing, so a hold's document can read it. */

/** The kinds, and the fewest days without a good result that count (the owner's table; the one place these figures are). */
export const KINDS = {
  "page-source": 3,
  /** The AI that sorts the pages' stories (card PA1): at the first run it can't be used in, since only its owner can repair that. */
  "page-model": 0,
  seat: 3,
  /** A level of the owner's table that the site's or the program's own catalog no longer holds: days since that began. */
  level: 3,
  "seat-reading": 3,
  "sign-in": 3,
  /** A program on this machine (card PS1): signed out, or no good answer, for this many days. Each machine's own. */
  program: 3,
  /** Past the check it planned, not since the last good one. */
  refresh: 1,
  engine: 8,
  account: 3,
  "account-page": 3,
  backup: 3,
} as const;
export type FailingKind = keyof typeof KINDS;

/** The state key (a job's) and the count key (a hold's) it is carried under, and the most rows of one identity. */
export const FAILING_KEY = "failing";
export const FAILING_MAX = 100;

/** One thing as it is told to the next holder: epoch ms. */
export interface FailingDoc {
  kind: string;
  name: string;
  good: number | null;
  first: number | null;
  began: number | null;
  said: number | null;
}

const time = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

/** What another machine left, whatever it is; a row that can't be read is passed over. */
export function decodeFailing(value: unknown): FailingDoc[] {
  if (!Array.isArray(value)) return [];
  const out: FailingDoc[] = [];
  for (const raw of value.slice(0, FAILING_MAX)) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    if (typeof row["kind"] !== "string" || !Object.hasOwn(KINDS, row["kind"]) || typeof row["name"] !== "string" || row["name"].length > 200) continue;
    out.push({ kind: row["kind"], name: row["name"], good: time(row["good"]), first: time(row["first"]), began: time(row["began"]), said: time(row["said"]) });
  }
  return out;
}
