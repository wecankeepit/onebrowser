/**
 * Card DT1 (23 December 2026; contract multi-node §14.2c): the day a seat turn is counted in, and the clients whose share of a day's turns goes with the hold. Kept apart from
 * `turn.ts` (the runner) so that the holds and the store can use it.
 */
import { zonedToUtc } from "../bmoretgif/ics.ts";
import { dayIn } from "../front-page/files.ts";

/** Local midnight of `at`'s day in `timeZone`, as epoch ms. */
export function dayStart(timeZone: string, at: Date): number {
  const [y, m, d] = dayIn(timeZone, at).split("-").map(Number) as [number, number, number];
  return zonedToUtc({ y, m, d, h: 0, min: 0 }, timeZone);
}

/** Local midnight that ends `at`'s day in `timeZone` (a day is 23 to 25 hours long, so 36 hours after its start is always the next one). */
export function nextDayStart(timeZone: string, at: Date): number {
  return dayStart(timeZone, new Date(dayStart(timeZone, at) + 36 * 3_600_000));
}

/**
 * The clients that count a share of the day's seat turns of their own, by the prefix of the request ids of their turns. The hold document names the client, never the prefix
 * (`counts.turns_by`: `{ googlong: [ts, …] }`).
 */
export const SEAT_CLIENTS: Readonly<Record<string, string>> = { googlong: "googlong:" };

/** The client a request-id prefix belongs to, or null. */
export function clientOfPrefix(prefix: string): string | null {
  for (const [client, own] of Object.entries(SEAT_CLIENTS)) if (own === prefix) return client;
  return null;
}
