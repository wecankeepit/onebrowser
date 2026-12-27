/**
 * Card G1c (17 December 2026): the product a site's page was found on, owed back (`seat_product_owed`, the model put-back debt's own life:
 * the first found kept, gone when a put-back reads it). The one rule for a session's first product read, shared by a turn's session and a
 * reading, so the first reading of the 17th (a retry that read the page where the first session had left it, ChatGPT, and put back to nothing)
 * cannot recur:
 *  - a debt is owed and the page shows another product: the debt is the product to leave the page on (never set from a page a session of ours left);
 *  - a debt is owed and the page shows that product: nothing is owed (the owner, or an earlier put-back, switched back): the row goes, no click;
 *  - no debt and the page shows a product other than the site's wanted one: owed, set before our own switch; no debt and the wanted one: none.
 */
import type { SeatSite } from "./catalog.ts";
import { SITE_DRIVERS } from "./sites.ts";
import type { Store } from "../store/index.ts";

const norm = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();

export interface ProductHome {
  /** The product the page is to be left on, or null where there is nothing to put back. */
  home: string | null;
  /** What was done to the debt: set (a first read), cleared (the page already on it), kept (owed, the page elsewhere), or nothing. */
  did: "set" | "cleared" | "kept" | "none";
}

/** A session's first read of the site's product, `read`, judged against the debt; the store written. */
export function productHomeOf(store: Store, site: SeatSite, read: string, turnId: number | null = null): ProductHome {
  const p = SITE_DRIVERS[site].product;
  if (!p) return { home: null, did: "none" };
  const owed = store.seatProductOwed(site);
  if (owed && norm(owed.product) !== norm(read)) return { home: owed.product, did: "kept" };
  const cleared = !!owed && store.clearSeatProduct(site);
  if (norm(read) === norm(p.wanted)) return { home: null, did: cleared ? "cleared" : "none" };
  store.oweSeatProduct(site, read, turnId);
  return { home: read, did: cleared ? "cleared" : "set" };
}
