/**
 * A happening's Google Maps place, M40 v2 (23 October 2026): the owner's
 * ruling that every happening carries the most meaningful name Google Maps has
 * for its location ("F. Scott Black Theatre at CCBC Essex"), linked to the top
 * hit for it as a place link, not a search link.
 *
 * The Google Places API (New) Text Search, asked with the place name worker
 * two's collation composes and the address: the top result's display name,
 * formatted address, location, id and googleMapsUri. Asked in the geocoder's
 * manner (askJson: no cookies, no redirect, onebrowser's User-Agent, 20 s, 1 MB),
 * JSON only, with the key in X-Goog-Api-Key and a field mask of those five, so
 * nothing else is asked for or billed. The key is `places_key` in the
 * `bmoretgif:` block (default `env:MAPS_API_KEY`), through the secrets module;
 * it is never logged and never in an error. Without it the lookup is skipped:
 * null, a result and not an error, and the happening keeps the search link.
 *
 * Kept in `bmoretgif_places` (migration 033), one row per distinct query,
 * keyed "places:" and the normalised query; a miss is kept as unplaced and
 * asked again only after UNPLACED_RETRY_MS, as the Census's. The city test
 * stays the Census county, GEOID 24510: from the place's coordinates (the
 * Census's coordinates endpoint) when Places answered, else from the address
 * as geocode() decides it.
 *
 * A timed-out ask, or one answered with a 5xx, of Places or of the Census at
 * the point, is asked once more after ASK_AGAIN_PAUSE_MS (geocode.ts's
 * askJsonTwice; run 42: three lookups failed "The operation was aborted due to
 * timeout", none cached; run 43: one "the geocoder answered HTTP 502"); a
 * second one throws, naming which service it was, and is kept nowhere, as any
 * failure to ask is.
 *
 * A hit that is not the street address stated (another house number, another street or none, and not the place's
 * name: `disagrees`) is not taken over it: the address's Census place, `disagreed` its formatted address (run 44).
 *
 * The Census not answering twice (run 46's 502s): a hit's point is put to Baltimore City's own boundary
 * (baltimore-city.ts), and a stated address is asked of Places alone for its point, put to it the same way; county
 * `boundary`. Any other failure, or no hit for the address, is thrown as before.
 */
import type { ResolvedConfig } from "../config/load.ts";
import type { BmoretgifPlace, Store } from "../store/index.ts";
import { SecretError, type SecretResolver } from "../secrets/index.ts";
import { askJsonTwice, BALTIMORE_CITY_GEOID, censusCoordinatesUrl, geocode, normaliseAddress, parseCensusCoordinates, ServerFailure, UNPLACED_RETRY_MS, withCity, type Place } from "./geocode.ts";
import { BALTIMORE_CITY_RING } from "./baltimore-city.ts";
import { venuesAgree } from "./issue.ts";

export const PLACES_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";

/**
 * The city a query names when its listing gives no address, and the circle Places is biased to (the manager's ruling
 * on run 40's Red Giant: "Main space at Red Giant" alone found "RED SPACE" in Cleveland).
 */
export const PLACES_CITY = "Baltimore, MD";
export const PLACES_BIAS = { circle: { center: { latitude: 39.2904, longitude: -76.6122 }, radius: 25_000 } };
/** The state a place in the city is in: a hit in another, for a listing that named no address, is no match. */
const HOME_STATE = "MD";

/** The state a formatted address names ("…, Cleveland, OH 44114, USA"), or null. */
export function stateOf(formatted: string | null): string | null {
  return formatted ? (/,\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?(?:,|$)/.exec(formatted)?.[1] ?? null) : null;
}
export const PLACES_FIELD_MASK = "places.displayName,places.formattedAddress,places.location,places.id,places.googleMapsUri,places.websiteUri";

/**
 * The answer: the kept `bmoretgif_places` row of the query, `id` included, for
 * a happening's place_id in the registry (plan 590567b). On a miss it is the
 * query's unplaced row; the county then came from the address's own row.
 */
export interface PlaceLookup extends Place {
  /**
   * The place's own website as Places gives it (websiteUri; the manager's ruling on the Save Your Soul card, f77a7c1:
   * with no page of its own, a card's main link is its venue's site, never a curator's listing). A fresh hit's; a kept
   * row's once the store keeps it. Absent when Places gives none.
   */
  website?: string;
  /**
   * Where the city test's county came from: the place's point, the address, or neither (a miss with no address); or,
   * the Census not answering, the point against the city's own boundary (`boundary`, baltimore-city.ts).
   */
  county: "coordinates" | "address" | "boundary" | null;
  /** The Places hit's formatted address, when it disagreed with the street address stated and was not taken ("" with none). */
  disagreed?: string;
  /**
   * The Places hit's formatted address, when it is in another town or state than the address stated: not taken, its
   * name agreeing or not (the manager's ruling on run 50: "Willow Street Gallery" found on E Baltimore St for a page
   * stating 6925 Willow St NW, Washington DC 20012). "" with none.
   */
  contradicted?: string;
  /** A stated address with a house number, a town or a state was put to the Places hit (run 49's ruling: a rule shows it was reached). */
  tested?: true;
  /** Where the Census did not answer and the city's boundary decided: the hit's point, the address's, or a stated address over a hit. */
  boundaryAt?: "coordinates" | "address" | "stated";
}

const NAME_STOP = new Set(["the", "and", "for"]);
const nameWords = (name: string) => new Set((name.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !NAME_STOP.has(w)));
const bareHost = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

/**
 * A Places hit for a name alone that is another business's (run 56: "SPILT" found as Simply Sip Tea on S High St, the
 * gallery's own page spiltdc.com, in Washington): its name shares no word with the name asked, while the card's own
 * page is on a site named for it that is not the hit's website. Runs 54 to 56 had four hits sharing no word with their
 * names; this is SPILT's alone.
 */
export function anotherBusiness(asked: string, hit: { name: string | null; website?: string | null }, ownPage: string | null): boolean {
  const said = nameWords(asked);
  if ([...nameWords(hit.name ?? "")].some((w) => said.has(w))) return false;
  const own = bareHost(ownPage);
  const squashed = asked.toLowerCase().replace(/[^a-z0-9]/g, "");
  return own !== null && squashed.length >= 4 && own.replace(/-/g, "").includes(squashed) && own !== bareHost(hit.website);
}

export interface PlacesDeps {
  store: Pick<Store, "bmoretgifPlace" | "bmoretgifPlaceById" | "saveBmoretgifPlace">;
  config: () => Pick<ResolvedConfig, "bmoretgif">;
  secrets: Pick<SecretResolver, "resolve">;
  fetch?: typeof fetch;
  now?: () => Date;
  /** The pause before a timed-out ask is asked again; a timer by default. */
  pause?: (ms: number) => Promise<void>;
}

/** What the query asks: the name, then the address when there is one. */
export function placesQuery(name: string, address: string | null | undefined): string {
  return [name, address].map((part) => (part ?? "").trim()).filter(Boolean).join(", ");
}

/** The cache's key for a query: never a normalised address, which has no colon. */
export const placesKey = (query: string) => `places:${normaliseAddress(query)}`;

/** The top hit, or null when Places found nothing. Throws on a shape it does not know. */
export function parsePlaces(answer: unknown): { name: string; formattedAddress: string | null; lat: number; lon: number; id: string; mapsUrl: string; website: string | null } | null {
  if (!answer || typeof answer !== "object") throw new Error("Places' answer is not an object");
  const places = (answer as { places?: unknown }).places;
  if (places === undefined) return null;
  if (!Array.isArray(places)) throw new Error("Places' answer has no places list");
  const top = places[0] as
    | { id?: unknown; displayName?: { text?: unknown }; formattedAddress?: unknown; location?: { latitude?: unknown; longitude?: unknown }; googleMapsUri?: unknown; websiteUri?: unknown }
    | undefined;
  if (!top) return null;
  const lat = Number(top.location?.latitude);
  const lon = Number(top.location?.longitude);
  if (typeof top.id !== "string" || !top.id || !Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Places' top hit has no id or location");
  if (typeof top.googleMapsUri !== "string" || !/^https:\/\//.test(top.googleMapsUri)) throw new Error("Places' top hit has no Google Maps link");
  return {
    name: typeof top.displayName?.text === "string" ? top.displayName.text : "",
    formattedAddress: typeof top.formattedAddress === "string" ? top.formattedAddress : null,
    lat,
    lon,
    id: top.id,
    mapsUrl: top.googleMapsUri,
    website: typeof top.websiteUri === "string" && /^https?:\/\//i.test(top.websiteUri) ? top.websiteUri : null,
  };
}

// A street's direction as a formatted address writes it in full, and "Saint" as it shortens it.
const STREET_WORDS: Record<string, string> = { n: "north", s: "south", e: "east", w: "west", saint: "st" };

/** Each house number and the first word of its street in a text, as a formatted address writes them ("5417 E Dr" → 5417, east). */
export function streetsIn(text: string | null | undefined): { number: string; word: string }[] {
  return [...(text ?? "").toLowerCase().normalize("NFKD").matchAll(/(?:^|[^0-9a-z])0*(\d+)[a-z]?\s+([a-z0-9]+)/g)].map((m) => ({ number: m[1]!, word: STREET_WORDS[m[2]!] ?? m[2]! }));
}

/** A street address's house number and street's first word ("5417 East Dr T2, Arbutus" → 5417, east); null with none. */
export const houseAndStreet = (address: string | null | undefined) => streetsIn(address)[0] ?? null;

/**
 * A Places hit that is not the street address stated (the manager's ruling on run 44: run 43's name-only "EventLi at
 * The B Gallery" took The Event Lady on Presbury St for a page that states 5417 East Dr, Arbutus): its formatted
 * address has another house number, another street, or no house number at all, and its name is not the place's.
 * A named place's hit is its place whatever address a page writes for it (the BMA's 10 Art Museum Dr for "3400 N
 * Charles St"; 18 of the 265 kept hits for a numbered query, measured on run 44's cache).
 */
export function disagrees(hit: { name: string | null; formatted_address: string | null }, name: string, address: string | null | undefined): boolean {
  const stated = houseAndStreet(address);
  if (!stated) return false;
  const found = houseAndStreet(hit.formatted_address);
  if (found && found.number === stated.number && found.word === stated.word) return false;
  return !venuesAgree({ venue: hit.name }, { venue: name });
}

const STREET_SUFFIX = "St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Pl|Place|Ct|Court|Pkwy|Parkway|Ter|Terrace|Sq|Square|Hwy|Highway|Pike|Cir|Circle|Row|Alley|Plaza|Walk";
const STATES: Record<string, string> = { maryland: "MD", "district of columbia": "DC", virginia: "VA", pennsylvania: "PA", delaware: "DE" };
const POSTAL = new RegExp(
  `(\\d{1,6}(?:-\\d{1,6})?\\s+(?:(?:[NSEW]\\.?|North|South|East|West)\\s+)?(?:[A-Z0-9][\\w.'’-]*\\s+){0,5}?(?:${STREET_SUFFIX})\\.?(?:\\s+(?:NW|NE|SW|SE|N|S|E|W)\\b)?(?:,?\\s+(?:#|Suite|Ste\\.?|Unit|Fl(?:oor)?\\.?)\\s*[\\w-]+)?)[,\\s]+((?:[A-Z][a-zA-Z.'’-]+\\s?){1,3}?)[,\\s]+([A-Z]{2}|Maryland|District of Columbia|Virginia|Pennsylvania|Delaware)[,\\s]+(\\d{5})(?:-\\d{4})?`,
);

/**
 * The first postal address a page's text states, street, town, state and ZIP, as a formatted address writes it
 * ("6925 Willow St NW, Washington, DC 20012"): bmoreart's event pages state their venue's so (the manager's ruling,
 * d3d28df; 27 of run 50's 38 bmoreart pages, every one with a ZIP). The words before it are not taken for the place's
 * name: on those pages they run on from the title ("Opening Reception Making Space Bmore"). Its link marks are read as
 * spaces (the manager's card on run 54: "6925 Willow St NW ⟦18⟧ Washington DC 20012", each line a Maps link, went
 * unread, and the gallery was placed on E Baltimore St by its name). Null when none is stated.
 */
export function postalAddressIn(text: string): string | null {
  const m = POSTAL.exec(text.replace(/⟦(?:img )?\d+⟧/g, " "));
  if (!m) return null;
  const street = m[1]!.replace(/\s+/g, " ").replace(/^(\d+) \1 /, "$1 ").trim();
  return `${street}, ${m[2]!.trim()}, ${STATES[m[3]!.toLowerCase()] ?? m[3]!} ${m[4]!}`;
}

/** A formatted address's town and state ("…, Washington, DC 20012, USA" → washington, DC; "Baltimore City" is baltimore); null when it names no state after a town. */
export function townAndState(formatted: string | null | undefined): { town: string | null; state: string | null } {
  const m = /,\s*([^,\d][^,]*?),?\s+([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*(?:,|$)/.exec(formatted ?? "");
  return { town: m ? m[1]!.trim().toLowerCase().replace(/\s+/g, " ").replace(/ city$/, "") : null, state: m ? m[2]! : null };
}

/** A hit in another state, or another town, than the address stated names (both named): never its place, whatever its name. */
export function contradicts(hit: { formatted_address: string | null }, address: string | null | undefined): boolean {
  const stated = townAndState(address);
  const found = townAndState(hit.formatted_address);
  if (stated.state && found.state && stated.state !== found.state) return true;
  return Boolean(stated.town && found.town && stated.town !== found.town);
}

/**
 * A hit that disagrees (`disagrees`) or contradicts (`contradicts`) is not taken over the address: the place is the
 * address's, the Census's county its city test, no Maps link; the hit stays kept as Places answered the query.
 * `tested` when there was a stated address to put to it.
 */
async function overStated(row: BmoretgifPlace, name: string, address: string | null | undefined, deps: PlacesDeps): Promise<{ over: PlaceLookup | null; tested: boolean }> {
  const stated = townAndState(address);
  const tested = Boolean(address && (houseAndStreet(address) || stated.town || stated.state));
  const contradicted = Boolean(address) && contradicts(row, address);
  if (!address || (!contradicted && !disagrees(row, name, address))) return { over: null, tested };
  const why = contradicted ? { contradicted: row.formatted_address ?? "" } : { disagreed: row.formatted_address ?? "" };
  try {
    return { over: { ...(await geocode(address, deps)), county: "address", ...why }, tested };
  } catch (error) {
    if (!censusUnanswered(error)) throw error;
    return { over: { ...(await addressByBoundary(address, error, deps)), ...why, boundaryAt: "stated" }, tested };
  }
}

/** A lookup as answered, with whether a stated address was put to its hit. */
const testedBy = (lookup: PlaceLookup, tested: boolean): PlaceLookup => (tested ? { ...lookup, tested: true } : lookup);

/** A point inside Baltimore City's boundary (baltimore-city.ts), by the ray crossing its ring an odd number of times. */
export function inCityBoundary(lat: number, lon: number): boolean {
  let inside = false;
  const ring = BALTIMORE_CITY_RING;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The Census not answering, asked twice (a 5xx or a timeout each time): the boundary decides instead (run 46's 502s). */
const censusUnanswered = (error: unknown) => error instanceof ServerFailure || /did not answer in \d+ s, asked twice$/.test((error as Error)?.message ?? "");

/** Places' top hit for a text, asked as placeLookup asks; null for no hit. */
async function placesHit(textQuery: string, apiKey: string, deps: PlacesDeps): Promise<ReturnType<typeof parsePlaces>> {
  return parsePlaces(
    await askJsonTwice(
      PLACES_SEARCH_URL,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey, "x-goog-fieldmask": PLACES_FIELD_MASK },
        body: JSON.stringify({ textQuery, pageSize: 1, languageCode: "en", locationBias: PLACES_BIAS }),
      },
      "Places",
      deps,
    ),
  );
}

/**
 * An address's place when the Census does not answer (the manager's ruling on run 46): Places asked for the address
 * alone, its point put to the city's boundary, kept as a Places row of that address. The Census's own failure is
 * thrown when there is no key or no hit, as before.
 */
async function addressByBoundary(address: string, failure: unknown, deps: PlacesDeps): Promise<PlaceLookup> {
  const block = deps.config().bmoretgif;
  let apiKey: string;
  try {
    apiKey = await deps.secrets.resolve(block!.places_key);
  } catch {
    throw failure;
  }
  const key = placesKey(address);
  const kept = deps.store.bmoretgifPlace(key);
  const hit = kept?.state === "placed" ? null : await placesHit(address, apiKey, deps);
  if (kept?.state !== "placed" && !hit) throw failure;
  const row =
    kept?.state === "placed"
      ? kept
      : deps.store.bmoretgifPlaceById(
          deps.store.saveBmoretgifPlace(
            { address: key, state: "placed", matched_address: null, lat: hit!.lat, lon: hit!.lon, geoid: inCityBoundary(hit!.lat, hit!.lon) ? BALTIMORE_CITY_GEOID : null, source: "places", name: hit!.name, formatted_address: hit!.formattedAddress, google_place_id: hit!.id, maps_url: hit!.mapsUrl, website: hit!.website },
            (deps.now ?? (() => new Date()))(),
          ),
        )!;
  return { ...withCity(row), inCity: row.lat !== null && row.lon !== null && inCityBoundary(row.lat, row.lon), county: "boundary" };
}

/** A kept row's website (migration 043); none for a row kept before it until the backfill fills it. */
const keptWebsite = (row: BmoretgifPlace): string | null => row.website || null;

/**
 * Rental, listing and review sites: a page there is never a venue's own site (run 53's Mind On Fire, at "James House (DM
 * artists for address)": Places matched a Vrbo rental by name, its page the card's main link).
 */
export const RENTAL_HOSTS = ["vrbo.com", "airbnb.com", "booking.com", "expedia.com", "hotels.com", "zillow.com", "redfin.com", "yelp.com", "tripadvisor.com"] as const;

/** Whether an address is on one of RENTAL_HOSTS, or a subdomain of one. */
export function rentalHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return RENTAL_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

/**
 * A placed lookup with its place's website; a lookup the stated address placed (no hit taken) has none, nor one on a
 * rental site, refused at use, so a row kept with one needs no write.
 */
const withWebsite = (lookup: PlaceLookup, website: string | null): PlaceLookup => (website && !rentalHost(website) && lookup.source === "places" && lookup.state === "placed" ? { ...lookup, website } : lookup);

/**
 * A venue or address that says where it is only on asking, or not yet (run 53's "James House (DM artists for
 * address)"): DM, message, text or email for the address; TBA or TBD; the address with an RSVP or a ticket; a secret
 * or undisclosed location. Never looked up: a lookup of the words finds some other place by its name.
 */
const INSTRUCTION =
  /\b(?:dm|pm|message|msg|text|email|e-mail|contact|ask|inquire)\b[^.;]{0,40}?\b(?:for|4)\s+(?:the\s+)?(?:address|location|addy)\b|\b(?:address|location)\b[^.;]{0,40}?\b(?:with|upon|on|after|via)\s+(?:rsvp|tickets?|ticket\s+purchase|purchase)\b|\brsvp\b[^.;]{0,20}?\b(?:for|to\s+get)\s+(?:the\s+)?(?:address|location)\b|\b(?:tba|tbd)\b|\b(?:secret|undisclosed)\s+(?:location|address|venue|spot)\b/i;
export const instructionAddress = (text: string | null | undefined): boolean => typeof text === "string" && INSTRUCTION.test(text);

/** The address's county, through geocode() and its own cache; null without an address. */
async function byAddress(row: BmoretgifPlace, address: string | null | undefined, deps: PlacesDeps): Promise<PlaceLookup> {
  if (!address || !normaliseAddress(address)) return { ...withCity(row), inCity: false, county: null };
  try {
    const census = await geocode(address, deps);
    return { ...withCity(row), inCity: census.inCity, county: "address" };
  } catch (error) {
    if (!censusUnanswered(error)) throw error;
    return { ...withCity(row), inCity: (await addressByBoundary(address, error, deps)).inCity, county: "boundary", boundaryAt: "address" };
  }
}

/**
 * A place name's Google Maps place: the kept one, or Places' top hit, kept,
 * with the Census county at its point. Null without a key.
 */
export async function placeLookup(name: string, address: string | null | undefined, deps: PlacesDeps): Promise<PlaceLookup | null> {
  const now = (deps.now ?? (() => new Date()))();
  const query = placesQuery(name, address);
  const key = placesKey(query);
  if (key === "places:") throw new Error("there is no place name or address to look up");
  const block = deps.config().bmoretgif;
  if (!block) throw new Error("there is no bmoretgif block in the config");

  const kept = deps.store.bmoretgifPlace(key);
  if (kept && (kept.state === "placed" || now.getTime() - Date.parse(kept.matched_at) < UNPLACED_RETRY_MS)) {
    if (kept.state !== "placed") return byAddress(kept, address, deps);
    const { over, tested } = await overStated(kept, name, address, deps);
    return withWebsite(testedBy(over ?? { ...withCity(kept), county: "coordinates" }, tested), keptWebsite(kept));
  }

  let apiKey: string;
  try {
    apiKey = await deps.secrets.resolve(block.places_key);
  } catch (error) {
    // No key yet (absent or empty in .env): skipped, as the ruling has it.
    if (error instanceof SecretError) return null;
    throw error;
  }

  // With no address, the city named in what is asked (never in the key, so a place kept stays found).
  const hit = await placesHit(address?.trim() ? query : `${query}, ${PLACES_CITY}`, apiKey, deps);
  // A hit in another state, for a listing that named no address, is no match: kept unplaced, as a miss is.
  const away = hit !== null && !address?.trim() && (stateOf(hit.formattedAddress) ?? HOME_STATE) !== HOME_STATE;
  if (!hit || away) {
    const id = deps.store.saveBmoretgifPlace({ address: key, state: "unplaced", matched_address: null, lat: null, lon: null, geoid: null, source: "places" }, now);
    return byAddress(deps.store.bmoretgifPlaceById(id)!, address, deps);
  }
  // The county at its point by the Census; the Census not answering, by the city's own boundary (run 46).
  let geoid: string | null;
  let county: "coordinates" | "boundary" = "coordinates";
  try {
    geoid = parseCensusCoordinates(await askJsonTwice(censusCoordinatesUrl(block.geocoder, hit.lat, hit.lon), {}, "the geocoder", deps));
  } catch (error) {
    if (!censusUnanswered(error)) throw error;
    geoid = inCityBoundary(hit.lat, hit.lon) ? BALTIMORE_CITY_GEOID : null;
    county = "boundary";
  }
  const id = deps.store.saveBmoretgifPlace(
    {
      address: key,
      state: "placed",
      matched_address: null,
      lat: hit.lat,
      lon: hit.lon,
      geoid,
      source: "places",
      name: hit.name,
      formatted_address: hit.formattedAddress,
      google_place_id: hit.id,
      maps_url: hit.mapsUrl,
      website: hit.website,
    },
    now,
  );
  const row = deps.store.bmoretgifPlaceById(id)!;
  const { over, tested } = await overStated(row, name, address, deps);
  return withWebsite(testedBy(over ?? { ...withCity(row), inCity: row.geoid === BALTIMORE_CITY_GEOID, county, ...(county === "boundary" ? { boundaryAt: "coordinates" as const } : {}) }, tested), hit.website ?? keptWebsite(row));
}
