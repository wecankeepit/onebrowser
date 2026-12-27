/**
 * The hosted mirror's pages (plan 6ad784c): which of the daemon's pages a
 * route asks for, and where that page's documents are in Firestore. Pure, with
 * no Firebase in it, so the tests can hold it to the contract
 * (test/hosting-pages.test.ts).
 *
 * The front page's documents stay where they always were; another page's are
 * under pages/<id>, and a reader's visits and order for it under their own
 * readers/<uid>/pages/<id>, so the front page's state is never touched.
 *
 *   GET /api/front, /api/front/calendar, /api/front/status; PUT /api/front/order
 *   GET /api/pages/<id>, …/calendar, …/status; PUT /api/pages/<id>/order
 */

const PAGE_ID = /^[a-z0-9-]{1,40}$/;

/**
 * The page a route asks for and what of it: `{ page, part }`, part "" for the
 * page itself or "calendar", "order", "status"; null for any other route.
 *
 * @param {string} pathname
 * @returns {{ page: string, part: string } | null}
 */
export function routeOf(pathname) {
  const front = /^\/api\/front(?:\/(calendar|order|status))?$/.exec(pathname);
  if (front) return { page: "front", part: front[1] ?? "" };
  const other = /^\/api\/pages\/([^/]+)(?:\/(calendar|order|status))?$/.exec(pathname);
  if (!other) return null;
  let id;
  try {
    id = decodeURIComponent(other[1]);
  } catch {
    return null;
  }
  return PAGE_ID.test(id) && id !== "front" ? { page: id, part: other[2] ?? "" } : null;
}

/**
 * Where a page's documents are, as Firestore path segments.
 *
 * @param {string} page "front" or another page's id
 */
export function placesOf(page) {
  if (page === "front") {
    return {
      meta: ["frontPage", "meta"],
      calendar: ["frontPage", "calendar"],
      sources: (day) => ["days", day, "sources"],
      index: (source, day) => ["index", `${source}__${day}`],
      reader: (uid) => ["readers", uid],
    };
  }
  return {
    meta: ["pages", page],
    calendar: ["pages", page, "calendar", "current"],
    sources: (day) => ["pages", page, "days", day, "sources"],
    index: (source, day) => ["pages", page, "index", `${source}__${day}`],
    reader: (uid) => ["readers", uid, "pages", page],
  };
}
