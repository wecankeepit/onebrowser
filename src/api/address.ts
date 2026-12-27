/**
 * How an address is read, in one place. The router does not match an address as it is written: it decodes `%xx` and takes a scheme and host off the
 * front. The checks that follow compare the written path, so an address whose written path could differ from the matched route is refused before any
 * of them.
 */

/** The path as written, without the query: the one value every comparison goes by. */
export const pathOf = (url: string): string => url.split("?")[0] ?? "";

/**
 * The status to refuse an address with, or null. 400: it does not begin with `/`. 404: the matched route is under `/api` or `/via` and a fixed part
 * of it is written otherwise than the route has it. A parameter, and what a `*` takes, may be written any way.
 */
export function refusedAddress(url: string, route: string | undefined): 400 | 404 | null {
  if (!url.startsWith("/")) return 400;
  if (!route || !(route.startsWith("/api") || route.startsWith("/via"))) return null;
  const written = pathOf(url).split("/");
  for (const [at, part] of route.split("/").entries()) {
    if (part === "*") break;
    if (!part.includes(":") && written[at] !== part) return 404;
  }
  return null;
}
