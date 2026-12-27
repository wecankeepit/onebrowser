/**
 * M34's hosted mirror: what the page works out for itself, because it depends
 * on who is reading it. Pure, with no Firebase in it, so the tests can hold it
 * against the daemon's own answers (test/hosting-compare.test.ts).
 *
 * A published page is compared with yesterday, as GET /api/front answers it.
 * "Compared to my last visit" and "compared to a date" are the same page with
 * its `fresh` flags worked out again, the way src/api/front-page.ts works them
 * out:
 *
 * - a date: new is an address that day's read did not number (its index
 *   document); no read that day, nothing is compared;
 * - a last visit: new is an address first sighted after the visit (the
 *   page's `firstSeen`); no earlier visit, nothing is compared.
 */

/**
 * The page compared with `reference` instead of yesterday.
 *
 * @param {object} page a FrontSource, as published (compared with yesterday)
 * @param {{kind: "yesterday"} | {kind: "date", day: string} | {kind: "last-visit", at: string | null}} reference
 * @param {{index?: {urls: string[], readAt: string | null} | null, firstSeen?: Record<string, string>}} data
 */
export function compared(page, reference, data = {}) {
  if (reference.kind === "yesterday" || !page.outputDay) return page;
  let previous = null;
  let referenceAt = null;
  if (reference.kind === "date") {
    const urls = data.index ? data.index.urls : [];
    if (urls.length > 0) {
      previous = new Set(urls);
      referenceAt = data.index.readAt ?? null;
    }
  } else if (reference.kind === "last-visit" && reference.at) {
    const firstSeen = data.firstSeen ?? {};
    previous = { has: (url) => (firstSeen[url] ?? "9999") <= reference.at };
    referenceAt = reference.at;
  }
  const fresh = (url) => (previous ? !previous.has(url) : null);
  const again = (item) => ({ ...item, fresh: fresh(item.url) });
  const articles = page.articles.map(again);
  return {
    ...page,
    referenceAt: previous ? referenceAt : null,
    newSinceYesterday: previous ? articles.filter((a) => a.fresh).length : null,
    articles,
    drudge: {
      splash: page.drudge.splash.map(again),
      rows: page.drudge.rows.map((row) => row.map(again)),
      singles: page.drudge.singles.map(again),
    },
    narrative: (page.narrative ?? []).map((paragraph) => paragraph.map((segment) => ("url" in segment ? again(segment) : segment))),
  };
}

/** A new visit starts after this long without a load: the daemon's rule (Store.recordFrontPageLoad). */
export const VISIT_GAP_MS = 30 * 60_000;

/**
 * A load of today's page, recorded against the reader's row the way the daemon
 * records a device's: the visit before the current one is what "my last
 * visit" compares with.
 *
 * @param {{lastLoadAt?: string, lastVisitAt?: string, previousVisitAt?: string | null} | null} row
 * @param {string} at
 * @returns {{row: {lastLoadAt: string, lastVisitAt: string, previousVisitAt: string | null}, previousVisitAt: string | null}}
 */
export function recordLoad(row, at, gapMs = VISIT_GAP_MS) {
  if (!row || !row.lastLoadAt || !row.lastVisitAt) {
    return { row: { lastLoadAt: at, lastVisitAt: at, previousVisitAt: null }, previousVisitAt: null };
  }
  if (Date.parse(at) - Date.parse(row.lastLoadAt) > gapMs) {
    return { row: { lastLoadAt: at, lastVisitAt: at, previousVisitAt: row.lastVisitAt }, previousVisitAt: row.lastVisitAt };
  }
  const previousVisitAt = row.previousVisitAt ?? null;
  return { row: { lastLoadAt: at, lastVisitAt: row.lastVisitAt, previousVisitAt }, previousVisitAt };
}

/**
 * The day the hosted page opens on: the daemon's today when it has published
 * it, otherwise the newest day it has (before the morning's run, or while the
 * daemon is away), so the page shows a day that exists under its own date.
 *
 * @param {string} today
 * @param {{day: string}[]} days the calendar's days, oldest first
 */
export function openingDay(today, days) {
  const published = days.map((d) => d.day).filter((day) => day <= today);
  if (published.includes(today) || published.length === 0) return today;
  return published[published.length - 1];
}
