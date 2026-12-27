/**
 * The article a library pass's entitlement check reads (bcpl's WSJ pass), and how an address of one is judged. Kept apart from the recipe so the hold's
 * state can use it without the recipe's imports (card LS2, contract §14.1).
 */

/** The front-page source whose latest read gives the article. */
export const ENTITLEMENT_SOURCE = "wsj";

/**
 * A story of WSJ's, as its front page links one (measured 3 November 2026: 80 of the day's 96 links): a path ending in
 * a slug with an 8-hex id (`/politics/elections/…-6a42c706`), or the older `/articles/…`; never a market-data,
 * live-coverage or buyside page, and never a link the capture joined to another (`…/electionshttps://…`). By path, so a
 * fixture on 127.0.0.1 counts the same.
 */
export function isEntitlementArticle(url: string): boolean {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return false;
  }
  if (/https?:/i.test(path) || /^\/(market-data|livecoverage|buyside)(\/|$)/i.test(path)) return false;
  return /-[0-9a-f]{8}$/i.test(path.split("/").filter(Boolean).pop() ?? "") || /\/articles\//.test(path);
}

/** The article the entitlement check reads: this node's own read first, and with none the address the last holder's document carried (card LS2). */
export function articleToCheck(own: readonly string[], carried: string | null): string | null {
  return own.find(isEntitlementArticle) ?? (carried !== null && isEntitlementArticle(carried) ? carried : null);
}
