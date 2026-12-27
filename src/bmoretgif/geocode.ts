import type { ResolvedConfig } from "../config/load.ts";
import type { BmoretgifPlace, Store } from "../store/index.ts";
import { USER_AGENT } from "../feeds/poll.ts";

/** A Census row's Places fields: none. */
const PLACES_NONE = { source: "census" as const, name: null, formatted_address: null, google_place_id: null, maps_url: null, website: null };

export const BALTIMORE_CITY_GEOID = "24510";
export const GEOCODE_TIMEOUT_MS = 20_000;
export const GEOCODE_MAX_BYTES = 1_000_000;
/** The pause before a timed-out ask is asked again, once. */
export const ASK_AGAIN_PAUSE_MS = 2_000;
/** An unplaced address is asked again after this long: a venue's listing may be corrected. */
export const UNPLACED_RETRY_MS = 30 * 24 * 3600 * 1000;

/** A kept row, its website left out: a lookup carries one only as places.ts gives it (withWebsite), never a stated address's. */
export interface Place extends Omit<BmoretgifPlace, "website"> {
  /** Inside Baltimore City: placed, and its county GEOID 24510. */
  inCity: boolean;
}

/**
 * The address as the cache keys it: lower-cased, punctuation but "#" and "-"
 * to spaces, whitespace collapsed, so "123 N. Charles St., Baltimore, MD" and
 * "123 n charles st baltimore md" are one venue.
 */
export function normaliseAddress(address: string): string {
  return address
    .toLowerCase()
    .replace(/[^\p{L}\p{N}#\- ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The request: the configured endpoint with the address and the current benchmark and vintage. */
export function censusUrl(endpoint: string, address: string): string {
  const url = new URL(endpoint);
  url.searchParams.set("address", address);
  url.searchParams.set("benchmark", "Public_AR_Current");
  url.searchParams.set("vintage", "Current_Current");
  url.searchParams.set("format", "json");
  return url.toString();
}

/** The first match's point and county, or null when the Census matched nothing. Throws on a shape it does not know. */
export function parseCensus(answer: unknown): { matchedAddress: string; lat: number; lon: number; geoid: string | null } | null {
  const result = (answer as { result?: { addressMatches?: unknown } } | null)?.result;
  if (!result || !Array.isArray(result.addressMatches)) throw new Error("the geocoder's answer has no addressMatches");
  const match = result.addressMatches[0] as
    | { matchedAddress?: unknown; coordinates?: { x?: unknown; y?: unknown }; geographies?: { Counties?: { GEOID?: unknown }[] } }
    | undefined;
  if (!match) return null;
  const lon = Number(match.coordinates?.x);
  const lat = Number(match.coordinates?.y);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("the geocoder's match has no coordinates");
  const geoid = match.geographies?.Counties?.[0]?.GEOID;
  return {
    matchedAddress: typeof match.matchedAddress === "string" ? match.matchedAddress : "",
    lat,
    lon,
    geoid: typeof geoid === "string" ? geoid : null,
  };
}

/** The county at a point: the Census's coordinates endpoint, beside the configured one-line-address endpoint. */
export function censusCoordinatesUrl(endpoint: string, lat: number, lon: number): string {
  const url = new URL("coordinates", endpoint);
  url.searchParams.set("x", String(lon));
  url.searchParams.set("y", String(lat));
  url.searchParams.set("benchmark", "Public_AR_Current");
  url.searchParams.set("vintage", "Current_Current");
  url.searchParams.set("format", "json");
  return url.toString();
}

/** The point's county GEOID, or null where the Census has none (offshore, abroad). Throws on a shape it does not know. */
export function parseCensusCoordinates(answer: unknown): string | null {
  const geographies = (answer as { result?: { geographies?: { Counties?: { GEOID?: unknown }[] } } } | null)?.result?.geographies;
  if (!geographies) throw new Error("the geocoder's answer has no geographies");
  const geoid = geographies.Counties?.[0]?.GEOID;
  return typeof geoid === "string" ? geoid : null;
}

/** A service's refusal of the request itself (a 4xx but 408 and 429): an answer about what was asked, not a failure to ask. */
export class RefusedRequest extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "RefusedRequest";
    this.status = status;
  }
}

/** A service's failure to answer at all (a 5xx): asked once more, as a timeout is, never kept. */
export class ServerFailure extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ServerFailure";
    this.status = status;
  }
}

/**
 * One JSON answer, in the feeds poller's manner: no cookies, no redirect,
 * onebrowser's User-Agent, bounded in time and size. `who` names the service
 * in the errors; nothing of the request is in them.
 */
export async function askJson(url: string, init: RequestInit, who: string, fetcher: typeof fetch = fetch): Promise<unknown> {
  const response = await fetcher(url, {
    ...init,
    headers: { "user-agent": USER_AGENT, accept: "application/json", ...(init.headers as Record<string, string> | undefined) },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
  });
  if (!response.ok) {
    const status = response.status;
    const message = `${who} answered HTTP ${status}`;
    if (status >= 500) throw new ServerFailure(message, status);
    throw status >= 400 && status !== 408 && status !== 429 ? new RefusedRequest(message, status) : new Error(message);
  }
  const text = await response.text();
  if (text.length > GEOCODE_MAX_BYTES) throw new Error(`${who}'s answer is larger than ${GEOCODE_MAX_BYTES} bytes`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${who}'s answer is not JSON`);
  }
}

const timedOut = (error: unknown) => (error as { name?: unknown } | null)?.name === "TimeoutError";

/** askJson, asked once more after a pause when it timed out or answered a 5xx; a second one names who did not answer. */
export async function askJsonTwice(
  url: string,
  init: RequestInit,
  who: string,
  deps: { fetch?: typeof fetch; pause?: (ms: number) => Promise<void> },
): Promise<unknown> {
  try {
    return await askJson(url, init, who, deps.fetch);
  } catch (error) {
    if (!timedOut(error) && !(error instanceof ServerFailure)) throw error;
  }
  await (deps.pause ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(ASK_AGAIN_PAUSE_MS);
  try {
    return await askJson(url, init, who, deps.fetch);
  } catch (error) {
    if (timedOut(error)) throw new Error(`${who} did not answer in ${GEOCODE_TIMEOUT_MS / 1000} s, asked twice`);
    if (error instanceof ServerFailure) throw new ServerFailure(`${error.message}, asked twice`, error.status);
    throw error;
  }
}

export interface GeocodeDeps {
  store: Pick<Store, "bmoretgifPlace" | "bmoretgifPlaceById" | "saveBmoretgifPlace">;
  config: () => Pick<ResolvedConfig, "bmoretgif">;
  fetch?: typeof fetch;
  now?: () => Date;
  /** The pause before a timed-out ask is asked again; a timer by default. */
  pause?: (ms: number) => Promise<void>;
}

export const withCity = ({ website: _website, ...place }: BmoretgifPlace): Place => ({
  ...place,
  inCity: place.state === "placed" && place.geoid === BALTIMORE_CITY_GEOID,
});

/** A venue's place: the kept one, or the Census's answer, kept. */
export async function geocode(address: string, deps: GeocodeDeps): Promise<Place> {
  const now = (deps.now ?? (() => new Date()))();
  const key = normaliseAddress(address);
  if (!key) throw new Error("there is no address to geocode");
  const kept = deps.store.bmoretgifPlace(key);
  if (kept && (kept.state === "placed" || now.getTime() - Date.parse(kept.matched_at) < UNPLACED_RETRY_MS)) return withCity(kept);

  const block = deps.config().bmoretgif;
  if (!block) throw new Error("there is no bmoretgif block in the config");
  let match: ReturnType<typeof parseCensus>;
  try {
    match = parseCensus(await askJsonTwice(censusUrl(block.geocoder, address), {}, "the geocoder", deps));
  } catch (error) {
    // Refused (run 38's 400): the address cannot be placed as written, kept unplaced like no match.
    if (!(error instanceof RefusedRequest)) throw error;
    match = null;
  }
  const row = match
    ? { address: key, state: "placed" as const, matched_address: match.matchedAddress, lat: match.lat, lon: match.lon, geoid: match.geoid }
    : { address: key, state: "unplaced" as const, matched_address: null, lat: null, lon: null, geoid: null };
  const id = deps.store.saveBmoretgifPlace(row, now);
  return withCity(deps.store.bmoretgifPlaceById(id) ?? { id, ...PLACES_NONE, ...row, matched_at: now.toISOString() });
}
