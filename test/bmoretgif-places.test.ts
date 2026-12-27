/**
 * A happening's Google Maps place, M40 v2 (23 October 2026): the Places API
 * (New) Text Search, kept, with the Census county at its point. Fixtures in the
 * shapes Places and the Census answer; nothing here asks either, and no real
 * key exists yet.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Store } from "../src/store/index.ts";
import { SecretError } from "../src/secrets/index.ts";
import { ASK_AGAIN_PAUSE_MS, BALTIMORE_CITY_GEOID, censusCoordinatesUrl, normaliseAddress, parseCensusCoordinates, UNPLACED_RETRY_MS } from "../src/bmoretgif/geocode.ts";
import { anotherBusiness, disagrees, houseAndStreet, inCityBoundary, instructionAddress, rentalHost, RENTAL_HOSTS, parsePlaces, placeLookup, placesKey, placesQuery, PLACES_FIELD_MASK, PLACES_SEARCH_URL, PLACES_BIAS, PLACES_CITY, stateOf, contradicts, postalAddressIn, townAndState } from "../src/bmoretgif/places.ts";
import { USER_AGENT } from "../src/feeds/poll.ts";
import { configYaml } from "./helpers.ts";

const ENDPOINT = "https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress";
const KEY = "test-places-key-kkkkkkkk";
const hit = (over: Record<string, unknown> = {}) => ({
  places: [
    {
      id: "ChIJ-test-place",
      displayName: { text: "F. Scott Black Theatre", languageCode: "en" },
      formattedAddress: "7201 Rossville Blvd, Rosedale, MD 21237, USA",
      location: { latitude: 39.3445, longitude: -76.4802 },
      googleMapsUri: "https://maps.google.com/?cid=123",
      ...over,
    },
  ],
});
/** A hit at the address asked: Center Stage's own (the default is the F. Scott Black Theatre's, elsewhere). */
const centerStage = () => hit({ displayName: { text: "Center Stage" }, formattedAddress: "700 N Calvert St, Baltimore, MD, USA" });
const county = (geoid: string) => ({ result: { input: {}, geographies: { Counties: [{ GEOID: geoid }] } } });
const addressMatch = (geoid: string) => ({
  result: { addressMatches: [{ matchedAddress: "X", coordinates: { x: -76.6, y: 39.3 }, geographies: { Counties: [{ GEOID: geoid }] } }] },
});

function harness(answers: (() => Response)[], options: { key?: string | null; start?: Date } = {}) {
  const store = new Store(":memory:");
  const config = parseConfig(configYaml((doc: any) => (doc.bmoretgif = {})));
  const asked: { url: string; init: RequestInit }[] = [];
  let now = options.start ?? new Date("2026-10-23T12:00:00Z");
  const key = options.key === undefined ? KEY : options.key;
  const resolved: string[] = [];
  const paused: number[] = [];
  return {
    store,
    asked,
    resolved,
    paused,
    setNow: (to: Date) => (now = to),
    deps: {
      store,
      config: () => config,
      now: () => now,
      pause: async (ms: number) => {
        paused.push(ms);
      },
      secrets: {
        resolve: async (ref: string) => {
          resolved.push(ref);
          if (key === null) throw new SecretError(ref, "MAPS_API_KEY is not in .env");
          return key;
        },
      },
      fetch: (async (url: string, init: RequestInit) => {
        asked.push({ url, init });
        return answers.shift()!();
      }) as unknown as typeof fetch,
    },
  };
}
const json = (value: unknown, status = 200) => () => new Response(JSON.stringify(value), { status });
/** What fetch rejects with when askJson's AbortSignal.timeout fires. */
const timeout = () => () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};

describe("the query and the answers", () => {
  it("asks for the name and the address, keyed apart from any address", () => {
    expect(placesQuery("F. Scott Black Theatre at CCBC Essex", "7201 Rossville Blvd")).toBe("F. Scott Black Theatre at CCBC Essex, 7201 Rossville Blvd");
    expect(placesQuery("The Ottobar", null)).toBe("The Ottobar");
    expect(placesKey("The Ottobar, 2549 N. Howard St.")).toBe("places:the ottobar 2549 n howard st");
  });

  it("reads the top hit, nothing for no hit, and refuses a shape it does not know", () => {
    expect(parsePlaces(hit())).toEqual({
      name: "F. Scott Black Theatre",
      formattedAddress: "7201 Rossville Blvd, Rosedale, MD 21237, USA",
      lat: 39.3445,
      lon: -76.4802,
      id: "ChIJ-test-place",
      mapsUrl: "https://maps.google.com/?cid=123",
      website: null,
    });
    // Its own website, as Places gives it (f77a7c1); none that is not a web address.
    expect(parsePlaces(hit({ websiteUri: "https://lithuanianhall.test/" }))!.website).toBe("https://lithuanianhall.test/");
    expect(parsePlaces(hit({ websiteUri: "javascript:alert(1)" }))!.website).toBeNull();
    expect(PLACES_FIELD_MASK).toContain("places.websiteUri");
    expect(parsePlaces({})).toBeNull();
    expect(parsePlaces({ places: [] })).toBeNull();
    expect(() => parsePlaces({ places: "x" })).toThrow(/no places list/);
    expect(() => parsePlaces(hit({ location: {} }))).toThrow(/no id or location/);
    expect(() => parsePlaces(hit({ googleMapsUri: "javascript:alert(1)" }))).toThrow(/no Google Maps link/);
  });

  it("asks the Census for the county at a point, beside the configured endpoint", () => {
    const url = new URL(censusCoordinatesUrl(ENDPOINT, 39.3445, -76.4802));
    expect(url.origin + url.pathname).toBe("https://geocoding.geo.census.gov/geocoder/geographies/coordinates");
    expect(Object.fromEntries(url.searchParams)).toEqual({ x: "-76.4802", y: "39.3445", benchmark: "Public_AR_Current", vintage: "Current_Current", format: "json" });
    expect(parseCensusCoordinates(county("24005"))).toBe("24005");
    expect(parseCensusCoordinates({ result: { geographies: {} } })).toBeNull();
    expect(() => parseCensusCoordinates({ result: {} })).toThrow(/no geographies/);
  });
});

/** The manager's ruling on run 40's Red Giant: "Main space at Red Giant", no address, found "RED SPACE" in Cleveland, OH. */
describe("a place with no address", () => {
  it("is asked with the city named and biased to it, keyed by its name alone", async () => {
    const h = harness([json(hit({ location: { latitude: 39.29, longitude: -76.62 }, displayName: { text: "Red Giant Gallery" }, formattedAddress: "403 N Paca St, Baltimore, MD 21201, USA" })), json(county(BALTIMORE_CITY_GEOID))]);
    const place = await placeLookup("Red Giant", null, h.deps);
    expect(place).toMatchObject({ state: "placed", address: "places:red giant", inCity: true });
    expect(JSON.parse(h.asked[0]!.init.body as string)).toMatchObject({ textQuery: `Red Giant, ${PLACES_CITY}`, locationBias: PLACES_BIAS });
  });

  it("takes a hit in another state as no match, kept unplaced; with an address given, the city test decides as before", async () => {
    const cleveland = () => json(hit({ location: { latitude: 41.5, longitude: -81.69 }, displayName: { text: "RED SPACE" }, formattedAddress: "2400 Superior Ave, Cleveland, OH 44114, USA" }));
    const h = harness([cleveland()]);
    expect(await placeLookup("Main space at Red Giant", null, h.deps)).toMatchObject({ state: "unplaced", address: "places:main space at red giant" });
    // No Census call for a point in Ohio.
    expect(h.asked).toHaveLength(1);
    const given = harness([cleveland(), json(county("39035"))]);
    expect(await placeLookup("Red Space", "2400 Superior Ave", given.deps)).toMatchObject({ state: "placed", inCity: false });
    expect(stateOf("2400 Superior Ave, Cleveland, OH 44114, USA")).toBe("OH");
    expect(stateOf("403 N Paca St, Baltimore, MD 21201, USA")).toBe("MD");
    expect(stateOf("Druid Hill Park")).toBeNull();
  });
});

describe("placeLookup", () => {
  it("finds the place, keeps it, decides the city from its point, and asks once", async () => {
    const h = harness([json(hit({ location: { latitude: 39.29, longitude: -76.61 }, displayName: { text: "Center Stage" } })), json(county(BALTIMORE_CITY_GEOID))]);
    const place = await placeLookup("Center Stage", "700 N. Calvert St.", h.deps);
    expect(place).toMatchObject({
      source: "places",
      state: "placed",
      address: "places:center stage 700 n calvert st",
      name: "Center Stage",
      google_place_id: "ChIJ-test-place",
      maps_url: "https://maps.google.com/?cid=123",
      lat: 39.29,
      lon: -76.61,
      geoid: "24510",
      inCity: true,
      county: "coordinates",
    });
    expect(await placeLookup("center stage", "700 N Calvert St", h.deps)).toMatchObject({ id: place!.id, inCity: true, county: "coordinates" });
    expect(h.asked).toHaveLength(2);

    const [search, census] = h.asked;
    expect(search!.url).toBe(PLACES_SEARCH_URL);
    expect(search!.init.method).toBe("POST");
    expect(JSON.parse(search!.init.body as string)).toEqual({ textQuery: "Center Stage, 700 N. Calvert St.", pageSize: 1, languageCode: "en", locationBias: PLACES_BIAS });
    const headers = search!.init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe(KEY);
    expect(headers["x-goog-fieldmask"]).toBe(PLACES_FIELD_MASK);
    expect(headers["user-agent"]).toBe(USER_AGENT);
    expect(search!.init.credentials).toBe("omit");
    expect(search!.init.redirect).toBe("error");
    expect(new URL(census!.url).pathname).toBe("/geocoder/geographies/coordinates");
    expect(census!.url).not.toContain(KEY);
    expect(h.resolved).toEqual(["env:MAPS_API_KEY"]);
  });

  it("answers the kept row's id, for the registry's place_id: found, kept, and a miss", async () => {
    const h = harness([json(centerStage()), json(county(BALTIMORE_CITY_GEOID)), json({}), json(addressMatch(BALTIMORE_CITY_GEOID))]);
    const found = await placeLookup("Center Stage", "700 N Calvert St", h.deps);
    expect(found!.id).toBe(h.store.bmoretgifPlace(placesKey("Center Stage, 700 N Calvert St"))!.id);
    expect((await placeLookup("Center Stage", "700 N Calvert St", h.deps))!.id).toBe(found!.id);
    const miss = await placeLookup("The Old Warehouse", "100 N Charles St", h.deps);
    expect(miss!.id).toBe(h.store.bmoretgifPlace(placesKey("The Old Warehouse, 100 N Charles St"))!.id);
    expect(miss!.id).not.toBe(found!.id);
  });

  it("places a county venue outside the city", async () => {
    const h = harness([json(hit()), json(county("24005"))]);
    expect(await placeLookup("F. Scott Black Theatre at CCBC Essex", "7201 Rossville Blvd", h.deps)).toMatchObject({ state: "placed", geoid: "24005", inCity: false });
  });

  it("keeps a miss as unplaced, decides the city from the address, and asks Places again only after a while", async () => {
    const h = harness([json({}), json(addressMatch(BALTIMORE_CITY_GEOID)), json(hit({ displayName: { text: "The Old Warehouse" } })), json(county(BALTIMORE_CITY_GEOID))]);
    expect(await placeLookup("The Old Warehouse", "100 N Charles St", h.deps)).toMatchObject({
      source: "places",
      state: "unplaced",
      name: null,
      maps_url: null,
      inCity: true,
      county: "address",
    });
    // Kept: neither Places nor the Census is asked again (the address's answer is kept too).
    expect(await placeLookup("The Old Warehouse", "100 N Charles St", h.deps)).toMatchObject({ state: "unplaced", inCity: true, county: "address" });
    expect(h.asked).toHaveLength(2);
    h.setNow(new Date(Date.parse("2026-10-23T12:00:00Z") + UNPLACED_RETRY_MS + 1));
    expect(await placeLookup("The Old Warehouse", "100 N Charles St", h.deps)).toMatchObject({ state: "placed", county: "coordinates" });
    expect(h.asked).toHaveLength(4);
  });

  it("is a miss, not a failure, when Places finds nothing and the Census refuses the address (run 38's HTTP 400)", async () => {
    const line = "Intersection of East/West Highway and Connecticut Avenue Connecticut Avenue & East-West Highway Chevy Chase, MD 20815";
    const h = harness([json({}), json({ errors: ["refused"] }, 400)]);
    expect(await placeLookup(line, line, h.deps)).toMatchObject({ state: "unplaced", inCity: false, county: "address" });
    // Both answers kept: the next run asks neither.
    expect(await placeLookup(line, line, h.deps)).toMatchObject({ state: "unplaced", inCity: false });
    expect(h.asked).toHaveLength(2);
  });

  it("is a miss outside every county test when there is no address", async () => {
    const h = harness([json({ places: [] })]);
    expect(await placeLookup("Somewhere", null, h.deps)).toMatchObject({ state: "unplaced", inCity: false, county: null });
    expect(h.asked).toHaveLength(1);
  });

  it("is skipped without a key: null, nothing asked, nothing kept", async () => {
    const h = harness([], { key: null });
    expect(await placeLookup("Center Stage", "700 N Calvert St", h.deps)).toBeNull();
    expect(h.asked).toEqual([]);
    expect(h.store.bmoretgifPlace(placesKey("Center Stage, 700 N Calvert St"))).toBeNull();
  });

  it("throws on a failure to ask, never with the key in it, and keeps nothing", async () => {
    // A Census point not answered twice is no longer a failure: the city's boundary decides (run 46).
    for (const answers of [[json({ error: { message: "API key not valid" } }, 403)], [() => new Response("<html/>")]]) {
      const h = harness(answers);
      const error = await placeLookup("Center Stage", "700 N Calvert St", h.deps).then(
        () => null,
        (e: Error) => e,
      );
      expect(error?.message).toMatch(/Places|geocoder/);
      expect(error?.message).not.toContain(KEY);
      expect(h.store.bmoretgifPlace(placesKey("Center Stage, 700 N Calvert St"))).toBeNull();
    }
  });

  it("asks a timed-out Places once more after a pause, and keeps the place it then finds (run 42's three timeouts)", async () => {
    const h = harness([timeout(), json(hit({ location: { latitude: 39.33, longitude: -76.63 }, displayName: { text: "The Avenue in Hampden" } })), json(county(BALTIMORE_CITY_GEOID))]);
    const found = await placeLookup("The Avenue in Hampden", null, h.deps);
    expect(found).toMatchObject({ state: "placed", name: "The Avenue in Hampden", inCity: true, county: "coordinates" });
    expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
    expect(h.asked.map((a) => a.url.startsWith(PLACES_SEARCH_URL))).toEqual([true, true, false]);
    expect(h.asked[1]!.init.body).toBe(h.asked[0]!.init.body);
    expect(h.store.bmoretgifPlace(placesKey("The Avenue in Hampden"))?.state).toBe("placed");
  });

  it("asks a timed-out Census point once more too", async () => {
    const h = harness([json(centerStage()), timeout(), json(county("24005"))]);
    expect(await placeLookup("Center Stage", "700 N Calvert St", h.deps)).toMatchObject({ state: "placed", inCity: false });
    expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
    expect(h.asked).toHaveLength(3);
  });

  it("throws on a second timeout, naming who, and keeps nothing, so the next run asks again", async () => {
    for (const [answers, who] of [
      [[timeout(), timeout()], /^Places did not answer in 20 s, asked twice$/],
    ] as const) {
      const h = harness([...answers]);
      await expect(placeLookup("Current Space", null, h.deps)).rejects.toThrow(who);
      expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
      expect(h.store.bmoretgifPlace(placesKey("Current Space"))).toBeNull();
    }
    // The Census point timing out twice: the city's boundary decides (run 46), the hit outside it here.
    const census = harness([json(hit()), timeout(), timeout()]);
    expect(await placeLookup("Current Space", null, census.deps)).toMatchObject({ state: "placed", inCity: false, county: "boundary" });
  });

  it("asks a Places or a Census point that answered a 5xx once more, and throws on a second, naming who (run 43's 502)", async () => {
    const again = harness([json({}, 503), json(centerStage()), json({}, 502), json(county("24005"))]);
    expect(await placeLookup("Center Stage", "700 N Calvert St", again.deps)).toMatchObject({ state: "placed", inCity: false });
    expect(again.paused).toEqual([ASK_AGAIN_PAUSE_MS, ASK_AGAIN_PAUSE_MS]);
    expect(again.asked.map((a) => a.url.startsWith(PLACES_SEARCH_URL))).toEqual([true, true, false, false]);
    for (const [answers, who] of [
      [[json({}, 503), json({}, 503)], /^Places answered HTTP 503, asked twice$/],
    ] as const) {
      const h = harness([...answers]);
      await expect(placeLookup("Current Space", null, h.deps)).rejects.toThrow(who);
      expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
      expect(h.store.bmoretgifPlace(placesKey("Current Space"))).toBeNull();
    }
  });

  it("asks once only on a failure that is neither a timeout nor a 5xx", async () => {
    const h = harness([json({}, 429)]);
    await expect(placeLookup("The Lyric", null, h.deps)).rejects.toThrow(/Places answered HTTP 429/);
    expect(h.asked).toHaveLength(1);
    expect(h.paused).toEqual([]);
  });

  it("refuses an empty query without asking", async () => {
    const h = harness([]);
    await expect(placeLookup(" ", " ,. ", h.deps)).rejects.toThrow(/no place name/);
    expect(h.asked).toEqual([]);
  });
});

/** f77a7c1: with no page of its own, a card's main link is its venue's site, from the Places hit. */
describe("a place's website", () => {
  it("comes with a fresh hit and again from the cache once the store keeps it, never with a stated address's place", async () => {
    const hall = hit({ displayName: { text: "Lithuanian Hall" }, formattedAddress: "851 Hollins St, Baltimore, MD 21201, USA", websiteUri: "https://lithuanianhall.test/" });
    const h = harness([json(hall), json(county(BALTIMORE_CITY_GEOID))]);
    expect(await placeLookup("Lithuanian Hall", null, h.deps)).toMatchObject({ inCity: true, website: "https://lithuanianhall.test/" });
    // Kept with its row (migration 043), and given again from the cache with no ask again.
    expect(h.store.bmoretgifPlace(placesKey("Lithuanian Hall"))!.website).toBe("https://lithuanianhall.test/");
    expect((await placeLookup("Lithuanian Hall", null, h.deps))!.website).toBe("https://lithuanianhall.test/");
    expect(h.asked).toHaveLength(2);
    // A row kept before 043 has none until the backfill: the place alone.
    const row = h.store.bmoretgifPlace(placesKey("Lithuanian Hall"))!;
    const before = { ...h.deps, store: { ...h.deps.store, bmoretgifPlace: () => ({ ...row, website: null }) } };
    expect((await placeLookup("Lithuanian Hall", null, before as never))!.website).toBeUndefined();
    // A hit that disagrees with the address stated is not its place: the address's, and no website.
    const other = harness([json(hall), json(county(BALTIMORE_CITY_GEOID)), json(addressMatch(BALTIMORE_CITY_GEOID))]);
    const placed = await placeLookup("The Bogus Gallery", "1511 Guilford Ave", other.deps);
    expect(placed).toMatchObject({ source: "census", disagreed: "851 Hollins St, Baltimore, MD 21201, USA" });
    expect(placed!.website).toBeUndefined();
  });

  /** Run 53's Mind On Fire: Places matched "James House (DM artists for address)" to a Vrbo rental, its page the main link. */
  it("never comes from a rental, listing or review site, fresh or kept, the kept row unwritten", async () => {
    const rental = "https://www.vrbo.com/pdp/lo/135386110";
    const house = hit({ displayName: { text: "The James House" }, formattedAddress: "1 Main St, Baltimore, MD, USA", websiteUri: rental });
    const h = harness([json(house), json(county(BALTIMORE_CITY_GEOID))]);
    const found = await placeLookup("James House", null, h.deps);
    expect(found).toMatchObject({ state: "placed", inCity: true });
    expect(found!.website).toBeUndefined();
    // Its row keeps what Places said; refused again at use from the cache.
    expect(h.store.bmoretgifPlace(placesKey("James House"))!.website).toBe(rental);
    expect((await placeLookup("James House", null, h.deps))!.website).toBeUndefined();
    for (const url of ["https://www.airbnb.com/rooms/1", "https://booking.com/hotel/x", "https://www.yelp.com/biz/x", "https://www.tripadvisor.com/x", "https://www.zillow.com/homedetails/x", "https://www.redfin.com/x", "https://www.expedia.com/x", "https://www.hotels.com/x", rental]) expect(rentalHost(url)).toBe(true);
    for (const url of ["https://lithuanianhall.test/", "https://notvrbo.com/", "not a url"]) expect(rentalHost(url)).toBe(false);
    expect(RENTAL_HOSTS).toHaveLength(9);
  });

  it("says a place given only on asking is an instruction, never a place's name", () => {
    for (const said of ["James House (DM artists for address)", "DM for address", "message us for the location", "text 4 addy", "email for address", "TBA", "Venue TBD", "address with RSVP", "location upon ticket purchase", "RSVP for the address", "secret location", "Undisclosed venue"]) expect(instructionAddress(said)).toBe(true);
    for (const said of ["The Ottobar", "2549 N Howard St", "Text Gallery", "Email Lane Studios", "Secretariat Bar", null, undefined]) expect(instructionAddress(said)).toBe(false);
  });

  it("never comes with a stated address's own place, even when that place's row keeps one (plan 5536755)", async () => {
    const hall = hit({ displayName: { text: "Lithuanian Hall" }, formattedAddress: "851 Hollins St, Baltimore, MD 21201, USA", websiteUri: "https://lithuanianhall.test/" });
    const other = harness([json(hall), json(county(BALTIMORE_CITY_GEOID)), json(addressMatch(BALTIMORE_CITY_GEOID))]);
    const address = "1511 Guilford Ave";
    const keyed = normaliseAddress(address);
    // The address's own row, as the backfill could leave it: a website on it is not the card's place's.
    other.store.saveBmoretgifPlace({ address: keyed, state: "placed", matched_address: "1511 GUILFORD AVE", lat: 39.31, lon: -76.61, geoid: BALTIMORE_CITY_GEOID, website: "https://the-address.test/" });
    const placed = await placeLookup("The Bogus Gallery", address, other.deps);
    expect(placed).toMatchObject({ source: "census", disagreed: "851 Hollins St, Baltimore, MD 21201, USA" });
    expect(placed!.website).toBeUndefined();
  });
});

describe("the key in the config", () => {
  it("is MAPS_API_KEY in .env by default", () => {
    expect(parseConfig(configYaml((doc: any) => (doc.bmoretgif = {}))).bmoretgif!.places_key).toBe("env:MAPS_API_KEY");
  });
});

/** The manager's ruling on run 44: a Places hit that is not the street address stated is not taken over it. */
describe("a hit that disagrees with the street address stated", () => {
  it("is another house number, another street or none, unless its name is the place's", () => {
    // Run 44's 354 and run 43's 335, for the page's 5417 East Dr, Arbutus.
    expect(disagrees({ name: "Wonderfly Arena - Arbutus", formatted_address: "4811 Benson Ave, Arbutus, MD, USA" }, "EventLi at The B Gallery", "5417 East Dr T2, Arbutus, MD")).toBe(true);
    expect(disagrees({ name: "The Event Lady", formatted_address: "2100 Presbury St, Baltimore, MD, USA" }, "EventLi at The B Gallery", "5417 East Dr T2, Arbutus, MD")).toBe(true);
    // A hit with no house number (run 44's cache: "Red Rd", "Baltimore, MD") against a numbered address.
    expect(disagrees({ name: "General Casimir Pulaski Monument", formatted_address: "Baltimore, MD, USA" }, "Patterson Park Pulaski Monument", "2816 Eastern Avenue")).toBe(true);
    // The same number and street, written another way: E for East, Saint for St, a leading zero, a unit.
    expect(disagrees({ name: "B Gallery", formatted_address: "5417 E Dr #T2, Arbutus, MD, USA" }, "EventLi", "05417 East Drive")).toBe(false);
    expect(disagrees({ name: "2640 Space", formatted_address: "2640 St Paul St, Baltimore, MD, USA" }, "Two Six Forty", "2640 Saint Paul St")).toBe(false);
    // The same number on another street, or another number on the same street, is another place.
    expect(disagrees({ name: "Wonderfly Arena - Arbutus", formatted_address: "5417 Benson Ave, Arbutus, MD, USA" }, "EventLi at The B Gallery", "5417 East Dr")).toBe(true);
    expect(disagrees({ name: "Copycat Building", formatted_address: "1501 Guilford Ave, Baltimore, MD, USA" }, "The Bogus Gallery", "1511 Guilford Ave")).toBe(true);
    // A named place's hit is its place, whatever address a page writes for it.
    expect(disagrees({ name: "Baltimore Museum of Art", formatted_address: "10 Art Museum Dr, Baltimore, MD, USA" }, "Baltimore Museum of Art", "3400 N Charles Street")).toBe(false);
    expect(disagrees({ name: "Elijah's Park", formatted_address: "301 Mission Blvd, Baltimore, MD, USA" }, "Elijah's Park at Baltimore Peninsula", "1 Distillery St")).toBe(false);
    // No street address stated, nothing to disagree with.
    expect(disagrees({ name: "The Event Lady", formatted_address: "2100 Presbury St, Baltimore, MD, USA" }, "EventLi at The B Gallery", null)).toBe(false);
    expect(disagrees({ name: "The Event Lady", formatted_address: "2100 Presbury St, Baltimore, MD, USA" }, "EventLi", "East Drive, Arbutus")).toBe(false);
    expect(houseAndStreet("Suite 4, 5417 East Dr")).toEqual({ number: "5417", word: "east" });
    expect(houseAndStreet("5417 East Dr T2, Arbutus")).toEqual({ number: "5417", word: "east" });
  });

  /**
   * Run 50 (the manager's rulings, 6a7c4df and d3d28df): "Willow Street Gallery", looked up by name, took the Baltimore
   * match on E Baltimore St while its own page states 6925 Willow St NW, Washington DC 20012. A hit in another town or
   * state than the address stated is never its place, its name agreeing or not.
   */
  it("is in another town or state than the address stated, whatever its name", () => {
    expect(townAndState("805 E Baltimore St, Baltimore, MD 21202, USA")).toEqual({ town: "baltimore", state: "MD" });
    expect(townAndState("6925 Willow St NW, Washington, DC 20012")).toEqual({ town: "washington", state: "DC" });
    expect(townAndState("1 Main St, Baltimore City, MD")).toEqual({ town: "baltimore", state: "MD" });
    expect(townAndState("12 Main St, Baltimore")).toEqual({ town: null, state: null });
    expect(townAndState("Baltimore, MD, USA")).toEqual({ town: null, state: null });
    const willow = { formatted_address: "805 E Baltimore St, Baltimore, MD 21202, USA" };
    expect(contradicts(willow, "6925 Willow St NW, Washington, DC 20012")).toBe(true);
    expect(contradicts(willow, "1 York Rd, Towson, MD 21204")).toBe(true);
    expect(contradicts(willow, "805 E Baltimore St, Baltimore, MD 21202")).toBe(false);
    // One town's name in two states.
    expect(contradicts({ formatted_address: "1 Main St, Washington, PA 15301, USA" }, "6925 Willow St NW, Washington, DC 20012")).toBe(true);
    // The BMA's own hit for "3400 N Charles St, Baltimore": the same town, another street, its name agreeing: no contradiction.
    expect(contradicts({ formatted_address: "10 Art Museum Dr, Baltimore, MD 21218, USA" }, "3400 N Charles Street, Baltimore, MD 21218")).toBe(false);
    // Nothing stated to contradict, or nothing found.
    expect(contradicts(willow, "6925 Willow St NW")).toBe(false);
    expect(contradicts(willow, null)).toBe(false);
    expect(contradicts({ formatted_address: null }, "6925 Willow St NW, Washington, DC 20012")).toBe(false);
  });

  it("takes the stated address's place over a contradicted hit, counted as tested, the hit kept as Places answered", async () => {
    const willow = hit({ displayName: { text: "Willow Street Gallery" }, formattedAddress: "805 E Baltimore St, Baltimore, MD 21202, USA" });
    const h = harness([json(willow), json(county(BALTIMORE_CITY_GEOID)), json(addressMatch("11001"))]);
    const found = await placeLookup("Willow Street Gallery", "6925 Willow St NW, Washington, DC 20012", h.deps);
    expect(found).toMatchObject({ source: "census", maps_url: null, inCity: false, county: "address", contradicted: "805 E Baltimore St, Baltimore, MD 21202, USA", tested: true });
    expect(found!.disagreed).toBeUndefined();
    // By name alone: nothing stated, nothing tested, the hit taken.
    const bare = harness([json(willow), json(county(BALTIMORE_CITY_GEOID))]);
    const byName = await placeLookup("Willow Street Gallery", null, bare.deps);
    expect(byName).toMatchObject({ inCity: true, county: "coordinates", name: "Willow Street Gallery" });
    expect(byName!.tested).toBeUndefined();
    // A neighbourhood's name for an address: no house number, town or state to put to the hit.
    const loose = harness([json(willow), json(county(BALTIMORE_CITY_GEOID))]);
    expect((await placeLookup("Willow Street Gallery", "Fells Point", loose.deps))!.tested).toBeUndefined();
    // Stated and agreeing: taken, and tested.
    const same = harness([json(willow), json(county(BALTIMORE_CITY_GEOID))]);
    expect(await placeLookup("Willow Street Gallery", "805 E Baltimore St, Baltimore, MD 21202", same.deps)).toMatchObject({ inCity: true, county: "coordinates", tested: true });
  });

  it("places it by the address's Census county with no Maps link, the hit kept as Places answered, and again from the cache", async () => {
    const wonderfly = hit({ displayName: { text: "Wonderfly Arena - Arbutus" }, formattedAddress: "4811 Benson Ave, Arbutus, MD, USA" });
    const h = harness([json(wonderfly), json(county("24005")), json(addressMatch("24005"))]);
    const first = await placeLookup("EventLi at The B Gallery", "5417 East Dr T2, Arbutus, MD", h.deps);
    expect(first).toMatchObject({ source: "census", state: "placed", maps_url: null, google_place_id: null, inCity: false, county: "address", disagreed: "4811 Benson Ave, Arbutus, MD, USA" });
    expect(h.store.bmoretgifPlace(placesKey("EventLi at The B Gallery, 5417 East Dr T2, Arbutus, MD"))).toMatchObject({ state: "placed", name: "Wonderfly Arena - Arbutus" });
    expect(await placeLookup("EventLi at The B Gallery", "5417 East Dr T2, Arbutus, MD", h.deps)).toMatchObject({ id: first!.id, county: "address", disagreed: "4811 Benson Ave, Arbutus, MD, USA" });
    expect(h.asked).toHaveLength(3);
    // In the city by its address: placed there, never at the hit.
    const city = harness([json(wonderfly), json(county("24005")), json(addressMatch(BALTIMORE_CITY_GEOID))]);
    expect(await placeLookup("EventLi", "5417 East Dr", city.deps)).toMatchObject({ inCity: true, county: "address", maps_url: null });
    // An address the Census does not find: unplaced, as the address is.
    const lost = harness([json(wonderfly), json(county("24005")), json({ result: { addressMatches: [] } })]);
    expect(await placeLookup("EventLi", "5417 East Dr", lost.deps)).toMatchObject({ state: "unplaced", inCity: false, disagreed: "4811 Benson Ave, Arbutus, MD, USA" });
    // A hit that agrees is taken as before.
    const agrees = harness([json(hit({ formattedAddress: "5417 East Dr, Arbutus, MD, USA" })), json(county("24005"))]);
    const taken = await placeLookup("EventLi", "5417 East Dr", agrees.deps);
    expect(taken).toMatchObject({ source: "places", county: "coordinates", maps_url: "https://maps.google.com/?cid=123" });
    expect(taken).not.toHaveProperty("disagreed");
  });
});

/** The manager's ruling on run 46: the Census answered 502 to six lookups and a plain probe; the city's own boundary decides. */
describe("the city test when the Census does not answer", () => {
  const CITY_HALL = { latitude: 39.2906, longitude: -76.6108 };
  const ARBUTUS = { latitude: 39.2454, longitude: -76.6997 };
  const down = () => [json({}, 502), json({}, 502)];

  it("is the city's own boundary, measured on places in it and around it", () => {
    for (const [lat, lon] of [[39.2906, -76.6108], [39.2633, -76.5797], [39.3164, -76.6517], [39.3215, -76.6436]] as const) expect(inCityBoundary(lat, lon), `${lat},${lon}`).toBe(true);
    // Towson, Catonsville, Dundalk, Arbutus, Essex, Pikesville: Baltimore County.
    for (const [lat, lon] of [[39.4015, -76.6019], [39.2721, -76.7319], [39.2507, -76.5205], [39.2454, -76.6997], [39.3093, -76.4747], [39.3743, -76.7225]] as const) expect(inCityBoundary(lat, lon), `${lat},${lon}`).toBe(false);
  });

  it("decides a Places hit's city by the boundary when the Census point is not answered twice, and keeps it so", async () => {
    const h = harness([json(hit({ displayName: { text: "City Hall" }, formattedAddress: "100 Holliday St, Baltimore, MD, USA", location: CITY_HALL })), ...down()]);
    const found = await placeLookup("City Hall", null, h.deps);
    expect(found).toMatchObject({ state: "placed", source: "places", inCity: true, county: "boundary", geoid: BALTIMORE_CITY_GEOID, boundaryAt: "coordinates" });
    expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
    // Kept: no ask again, in the city.
    expect(await placeLookup("City Hall", null, h.deps)).toMatchObject({ id: found!.id, inCity: true });
    expect(h.asked).toHaveLength(3);
    const out = harness([json(hit({ formattedAddress: "1 Main St, Arbutus, MD, USA", location: ARBUTUS })), ...down()]);
    expect(await placeLookup("F. Scott Black Theatre", null, out.deps)).toMatchObject({ inCity: false, county: "boundary", geoid: null });
    // Another failure than not answering is thrown as before.
    const broken = harness([json(hit({ location: CITY_HALL })), () => new Response("not json", { status: 200 })]);
    await expect(placeLookup("Somewhere", null, broken.deps)).rejects.toThrow(/not JSON/);
  });

  it("asks Places for a stated address alone when the Census does not answer it, and puts its point to the boundary", async () => {
    // A disagreeing hit (run 44's Wonderfly for 5417 East Dr), the Census's one-line address unanswered twice.
    const wonderfly = hit({ displayName: { text: "Wonderfly Arena - Arbutus" }, formattedAddress: "4811 Benson Ave, Arbutus, MD, USA" });
    const h = harness([json(wonderfly), json(county("24005")), ...down(), json(hit({ id: "addr", displayName: { text: "5417 East Dr" }, formattedAddress: "5417 East Dr, Arbutus, MD, USA", location: ARBUTUS, googleMapsUri: "https://maps.google.com/?cid=5417" }))]);
    const placed = await placeLookup("EventLi at The B Gallery", "5417 East Dr T2, Arbutus, MD", h.deps);
    expect(placed).toMatchObject({ state: "placed", inCity: false, county: "boundary", disagreed: "4811 Benson Ave, Arbutus, MD, USA", formatted_address: "5417 East Dr, Arbutus, MD, USA", boundaryAt: "stated" });
    expect(JSON.parse(h.asked.at(-1)!.init.body as string).textQuery).toBe("5417 East Dr T2, Arbutus, MD");
    // A Places miss for a name, its address's Census unanswered: the address's point says the city.
    const miss = harness([json({}), ...down(), json(hit({ formattedAddress: "100 Holliday St, Baltimore, MD, USA", location: CITY_HALL }))]);
    expect(await placeLookup("The Old Warehouse", "100 Holliday St", miss.deps)).toMatchObject({ state: "unplaced", inCity: true, county: "boundary", boundaryAt: "address" });
    // No hit for the address either: the Census's failure, as before.
    const none = harness([json({}), ...down(), json({})]);
    await expect(placeLookup("The Old Warehouse", "100 Holliday St", none.deps)).rejects.toThrow(/the geocoder answered HTTP 502, asked twice/);
  });
});

/** d3d28df: a curator's event page states its venue's postal address (27 of run 50's 38 bmoreart pages). */
describe("a page's postal address", () => {
  it("is its street, town, state and ZIP, as a formatted address writes them, the words before it not taken", () => {
    expect(postalAddressIn("Viewings available by appointment Willow Street Gallery 6925 Willow St NW Washington DC 20012 https://x")).toBe("6925 Willow St NW, Washington, DC 20012");
    // Each line a link, as run 54's page gave it: its marks are spaces.
    expect(postalAddressIn("Willow Street Gallery\n\n⟦18⟧ 6925 Willow St NW\n\n⟦18⟧ Washington DC 20012\n\n⟦19⟧ https://x")).toBe("6925 Willow St NW, Washington, DC 20012");
    expect(postalAddressIn("Wide Angle Youth Media 2507 N Howard St, Suite 100 Baltimore, Maryland 21218")).toBe("2507 N Howard St, Suite 100, Baltimore, MD 21218");
    expect(postalAddressIn("Ink Spot Press 943 North Calvert Street Baltimore, MD 21202")).toBe("943 North Calvert Street, Baltimore, MD 21202");
    expect(postalAddressIn("Gallery 1448 1448 East Baltimore Street Baltimore, MD 21231")).toBe("1448 East Baltimore Street, Baltimore, MD 21231");
    expect(postalAddressIn("Submersive Productions HQ 3523 Buena Vista Ave. Baltimore, MD 21211")).toBe("3523 Buena Vista Ave., Baltimore, MD 21211");
    // None stated: a street with no town, state or ZIP; a ZIP alone; a date that looks numbered.
    expect(postalAddressIn("At 12 Main St downtown")).toBeNull();
    expect(postalAddressIn("Baltimore, MD 21201")).toBeNull();
    expect(postalAddressIn("Friday, Nov. 6, 6-8pm")).toBeNull();
  });
});

/** Run 56's Thom Flynn: "SPILT" by name alone was Simply Sip Tea on S High St; the gallery is spiltdc.com, in Washington. */
describe("another business's hit", () => {
  it("is one sharing no word with the name, while the card's own page is on a site named for it, not the hit's", () => {
    const tea = { name: "Simply Sip Tea (Entrance at Eastern Ave)", website: "http://www.simplysiptea.com/" };
    expect(anotherBusiness("SPILT", tea, "https://www.spiltdc.com/thom-flynn")).toBe(true);
    expect(anotherBusiness("Red Room", { name: "Normal's", website: null }, "https://red-room.test/show")).toBe(true);
    // A word shared, the "the"s aside; the hit's own site; a site not named for it; a name too short; no page.
    expect(anotherBusiness("SPILT", { name: "SPILT Art Gallery", website: "https://www.spiltdc.com/" }, "https://www.spiltdc.com/thom-flynn")).toBe(false);
    expect(anotherBusiness("The Bar", { name: "The Pub", website: null }, "https://thebar.test/")).toBe(true);
    expect(anotherBusiness("SPILT", { name: "Spilt Coffee", website: "https://spiltcoffee.test/" }, "https://www.spiltdc.com/thom-flynn")).toBe(false);
    expect(anotherBusiness("DC Lounge", { name: "DC Coffee", website: null }, "https://dclounge.test/")).toBe(true);
    expect(anotherBusiness("SPILT", { name: "Gallery", website: "https://spiltdc.com/" }, "https://www.spiltdc.com/thom-flynn")).toBe(false);
    expect(anotherBusiness("SPILT", tea, "https://redroom.test/thom-flynn")).toBe(false);
    expect(anotherBusiness("BAR", { name: "Pub", website: null }, "https://bar.test/")).toBe(false);
    expect(anotherBusiness("SPILT", tea, null)).toBe(false);
    expect(anotherBusiness("SPILT", tea, "not a url")).toBe(false);
    expect(anotherBusiness("SPILT", { name: null }, "https://spiltdc.com/")).toBe(true);
    expect(anotherBusiness("Zika Farm", { name: "Skatepark of Baltimore", website: "https://skateparkofbaltimore.org/" }, "https://skateparkofbaltimore.org/zika")).toBe(false);
  });
});
