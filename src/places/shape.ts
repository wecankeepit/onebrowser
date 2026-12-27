/**
 * The shape of a place in the settings (docs/first-place.md): what the page writes, and nothing else. A profile somebody wrote by hand, or changed since, is
 * not one: it is neither listed nor removed from the page, and it is judged as any profile is.
 */
import { createHash } from "node:crypto";

export const PLACE_PREFIX = "place-";
/** How often a place is visited to keep its sign-in; the examples' figure for a site signed into by hand. */
export const PLACE_EVERY = "5d";
export const PLACE_IDLE = "2h";
/** How many times one site can be added again, each with its own browser data. */
export const PLACE_TURNS = 99;

const ID_MOST = 32;

/** The id of a site's place; from the second time on it carries the number, so that the browser starts with no data of the last. */
export function placeId(domain: string, turn = 1): string {
  const slug = domain.replace(/[^a-z0-9]+/g, "-");
  const tail = turn > 1 ? `-${turn}` : "";
  const room = ID_MOST - PLACE_PREFIX.length - tail.length;
  if (slug.length <= room) return PLACE_PREFIX + slug + tail;
  return `${PLACE_PREFIX}${slug.slice(0, room - 7)}-${createHash("sha256").update(domain).digest("hex").slice(0, 6)}${tail}`;
}

const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const only = (value: Record<string, unknown>, needed: readonly string[], more: readonly string[]): boolean =>
  needed.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => needed.includes(key) || more.includes(key));

/** Whether one entry of `profiles`, as the file has it, is what the page writes. */
export function isPlaceEntry(given: unknown): boolean {
  const entry = record(given);
  if (!entry || !only(entry, ["id", "class", "cdp_port", "domains", "signin_url", "keepalive", "grant_sessions", "idle_after"], ["login_urls"])) return false;
  const keepalive = record(entry["keepalive"]);
  if (!keepalive || !only(keepalive, ["every", "url"], ["calibrated", "signed_out_when"])) return false;
  const { id, domains, login_urls } = entry;
  if (!Array.isArray(domains) || domains.length !== 1 || typeof domains[0] !== "string") return false;
  if (login_urls !== undefined && !(Array.isArray(login_urls) && login_urls.length === 1)) return false;
  return (
    entry["class"] === "subs" &&
    entry["grant_sessions"] === false &&
    entry["idle_after"] === PLACE_IDLE &&
    keepalive["every"] === PLACE_EVERY &&
    keepalive["url"] === entry["signin_url"] &&
    Array.from({ length: PLACE_TURNS }, (_, at) => placeId(domains[0] as string, at + 1)).includes(id as string)
  );
}

/** The ids of the places in a parsed settings file. */
export function placeIds(document: unknown): Set<string> {
  const profiles = record(document)?.["profiles"];
  return new Set((Array.isArray(profiles) ? profiles : []).filter(isPlaceEntry).map((entry) => (entry as { id: string }).id));
}
