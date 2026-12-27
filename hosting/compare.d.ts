/**
 * Types for `compare.js`, plain browser JavaScript served as-is by the hosted
 * mirror. Minimal on purpose, as src/ui/reading.d.ts is: what the tests use.
 */
import type { FrontSource, FrontReference } from "../src/api/front-page.ts";

export function compared(
  page: FrontSource,
  reference: FrontReference,
  data?: { index?: { urls: string[]; readAt: string | null } | null; firstSeen?: Record<string, string> },
): FrontSource;

export const VISIT_GAP_MS: number;

export interface ReaderVisits {
  lastLoadAt: string;
  lastVisitAt: string;
  previousVisitAt: string | null;
}
export function recordLoad(row: Partial<ReaderVisits> | null, at: string, gapMs?: number): { row: ReaderVisits; previousVisitAt: string | null };

export function openingDay(today: string, days: readonly { day: string }[]): string;
