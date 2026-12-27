/**
 * Which accounts read one billing page (card P1).
 *
 * A console page's reading is written to every account of its provider (pages.ts), so two keys on one account (a Keychain
 * entry and the daemon's `.env` key) carry the same reading: the same provider, source `page`, the same time and the same
 * balance. Such accounts are **one balance**: it is counted once in the totals, and a low runway is raised once for it.
 * No column ties them: the likeness of the readings is the tie, and an account whose reading is the API's, missing, failed
 * or without a balance is never grouped.
 */

interface Reading {
  at: string;
  ok: boolean;
  balanceUsd: number | null;
  source?: "api" | "page" | "console";
}

/** The group an account's balance belongs to, or null when it is not read from a page's shared reading. */
export function billingKey(a: { provider: string; reading: Reading | null }): string | null {
  const r = a.reading;
  if (!r || !r.ok || r.source !== "page" || r.balanceUsd === null) return null;
  return `${a.provider}|${r.at}|${r.balanceUsd}`;
}

/** The accounts in groups of one billing, in the order each group first appears; an ungrouped account is a group of one. */
export function groupByBilling<T extends { provider: string; reading: Reading | null }>(accounts: readonly T[]): T[][] {
  const groups: T[][] = [];
  const byKey = new Map<string, T[]>();
  for (const a of accounts) {
    const key = billingKey(a);
    const found = key === null ? undefined : byKey.get(key);
    if (found) {
      found.push(a);
      continue;
    }
    const group = [a];
    groups.push(group);
    if (key !== null) byKey.set(key, group);
  }
  return groups;
}
