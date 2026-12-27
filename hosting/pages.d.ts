/** Types for hosting/pages.js (plan 6ad784c), for the tests. */
export function routeOf(pathname: string): { page: string; part: string } | null;
export function placesOf(page: string): {
  meta: string[];
  calendar: string[];
  sources: (day: string) => string[];
  index: (source: string, day: string) => string[];
  reader: (uid: string) => string[];
};
