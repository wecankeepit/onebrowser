/**
 * Where a happening is, M40 v2 (23 October 2026): a venue's address through
 * the US Census Geocoder, kept. These answer with fixtures shaped as the
 * Census answers; nothing here asks the Census.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Store } from "../src/store/index.ts";
import {
  ASK_AGAIN_PAUSE_MS,
  BALTIMORE_CITY_GEOID,
  censusUrl,
  geocode,
  normaliseAddress,
  parseCensus,
  UNPLACED_RETRY_MS,
} from "../src/bmoretgif/geocode.ts";
import { USER_AGENT } from "../src/feeds/poll.ts";
import { configYaml } from "./helpers.ts";

const ENDPOINT = "https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress";
const match = (geoid: string, x = -76.615, y = 39.29) => ({
  result: {
    input: {},
    addressMatches: [
      {
        matchedAddress: "100 N CHARLES ST, BALTIMORE, MD, 21201",
        coordinates: { x, y },
        geographies: { Counties: [{ GEOID: geoid, NAME: geoid === "24510" ? "Baltimore city" : "Baltimore County" }] },
      },
    ],
  },
});
const noMatch = { result: { input: {}, addressMatches: [] } };

describe("an address as the cache keys it", () => {
  it("is one venue however it is written", () => {
    expect(normaliseAddress("100 N. Charles St., Baltimore, MD 21201")).toBe("100 n charles st baltimore md 21201");
    expect(normaliseAddress("  100 n charles   st  baltimore md 21201 ")).toBe("100 n charles st baltimore md 21201");
    expect(normaliseAddress("Suite #4, 10-12 E. Lafayette Ave")).toBe("suite #4 10-12 e lafayette ave");
  });
});

describe("the request and the answer", () => {
  it("asks the configured endpoint for the address, the current benchmark and vintage, in JSON", () => {
    const url = new URL(censusUrl(ENDPOINT, "100 N Charles St, Baltimore, MD"));
    expect(url.origin + url.pathname).toBe(ENDPOINT);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      address: "100 N Charles St, Baltimore, MD",
      benchmark: "Public_AR_Current",
      vintage: "Current_Current",
      format: "json",
    });
  });

  it("reads the first match's point and county, nothing for no match, and refuses a shape it does not know", () => {
    expect(parseCensus(match("24510"))).toEqual({ matchedAddress: "100 N CHARLES ST, BALTIMORE, MD, 21201", lat: 39.29, lon: -76.615, geoid: "24510" });
    expect(parseCensus(noMatch)).toBeNull();
    expect(() => parseCensus({ error: "x" })).toThrow(/no addressMatches/);
    expect(() => parseCensus({ result: { addressMatches: [{ coordinates: {} }] } })).toThrow(/no coordinates/);
  });
});

describe("geocoding a venue", () => {
  const harness = (answers: (() => Response)[], start = new Date("2026-10-23T12:00:00Z")) => {
    const store = new Store(":memory:");
    const config = parseConfig(configYaml((doc: any) => (doc.bmoretgif = {})));
    const asked: { url: string; init: RequestInit }[] = [];
    let now = start;
    const paused: number[] = [];
    return {
      store,
      asked,
      paused,
      setNow: (to: Date) => (now = to),
      deps: {
        store,
        config: () => config,
        now: () => now,
        pause: async (ms: number) => {
          paused.push(ms);
        },
        fetch: (async (url: string, init: RequestInit) => {
          asked.push({ url, init });
          return answers.shift()!();
        }) as unknown as typeof fetch,
      },
    };
  };
  const json = (value: unknown, status = 200) => () => new Response(JSON.stringify(value), { status });
  /** What fetch rejects with when askJson's AbortSignal.timeout fires. */
  const timeout = () => () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  };

  it("places an address in the city, keeps it, and asks once", async () => {
    const h = harness([json(match(BALTIMORE_CITY_GEOID))]);
    const place = await geocode("100 N. Charles St., Baltimore, MD", h.deps);
    expect(place).toMatchObject({ state: "placed", inCity: true, geoid: "24510", lat: 39.29, lon: -76.615, address: "100 n charles st baltimore md" });
    expect(await geocode("100 n charles st baltimore md", h.deps)).toMatchObject({ id: place.id, inCity: true });
    expect(h.asked).toHaveLength(1);
    const { url, init } = h.asked[0]!;
    expect(new URL(url).host).toBe("geocoding.geo.census.gov");
    expect((init.headers as Record<string, string>)["user-agent"]).toBe(USER_AGENT);
    expect(init.credentials).toBe("omit");
    expect(init.redirect).toBe("error");
  });

  it("places an address outside the city as outside", async () => {
    const h = harness([json(match("24005", -76.6, 39.4))]);
    expect(await geocode("1 Main St, Towson, MD", h.deps)).toMatchObject({ state: "placed", inCity: false, geoid: "24005" });
  });

  it("keeps an unmatched address as unplaced, a result, and asks again only after a while", async () => {
    const h = harness([json(noMatch), json(match(BALTIMORE_CITY_GEOID))]);
    expect(await geocode("The Old Warehouse", h.deps)).toMatchObject({ state: "unplaced", inCity: false, lat: null, geoid: null });
    expect(await geocode("The Old Warehouse", h.deps)).toMatchObject({ state: "unplaced" });
    expect(h.asked).toHaveLength(1);
    h.setNow(new Date(Date.parse("2026-10-23T12:00:00Z") + UNPLACED_RETRY_MS + 1));
    expect(await geocode("The Old Warehouse", h.deps)).toMatchObject({ state: "placed", inCity: true });
    expect(h.asked).toHaveLength(2);
  });

  it("keeps an address the Census refuses (a 4xx) as unplaced, asked once per shape, as run 38's intersection line", async () => {
    // Run 38: bmoreindivisible's 116-character Chevy Chase intersection, answered HTTP 400 every run and kept nowhere.
    const line = "Intersection of East/West Highway and Connecticut Avenue Connecticut Avenue & East-West Highway Chevy Chase, MD 20815";
    const h = harness([json({ errors: ["refused"] }, 400), json(match(BALTIMORE_CITY_GEOID))]);
    expect(await geocode(line, h.deps)).toMatchObject({ state: "unplaced", inCity: false, lat: null, geoid: null, source: "census" });
    expect(await geocode(line, h.deps)).toMatchObject({ state: "unplaced" });
    expect(h.asked).toHaveLength(1);
    h.setNow(new Date(Date.parse("2026-10-23T12:00:00Z") + UNPLACED_RETRY_MS + 1));
    expect(await geocode(line, h.deps)).toMatchObject({ state: "placed" });
    expect(h.asked).toHaveLength(2);
  });

  it("throws on a failure to ask, and keeps nothing", async () => {
    for (const answers of [[json({}, 503), json({}, 503)], [json({}, 429)], [json({}, 408)], [() => new Response("<html>busy</html>")], [json({ result: {} })]]) {
      const h = harness(answers);
      await expect(geocode("100 N Charles St", h.deps)).rejects.toThrow(/geocoder/);
      expect(h.store.bmoretgifPlace("100 n charles st")).toBeNull();
    }
  });

  it("asks a timed-out Census once more after a pause, and keeps what it then answers (run 42's timeouts)", async () => {
    const h = harness([timeout(), json(match(BALTIMORE_CITY_GEOID))]);
    expect(await geocode("100 N Charles St", h.deps)).toMatchObject({ state: "placed", inCity: true });
    expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
    expect(h.asked.map((a) => a.url)).toEqual([h.asked[0]!.url, h.asked[0]!.url]);
    expect(h.store.bmoretgifPlace("100 n charles st")?.state).toBe("placed");
  });

  it("throws on a second timeout, naming the geocoder, and keeps nothing", async () => {
    const h = harness([timeout(), timeout()]);
    await expect(geocode("100 N Charles St", h.deps)).rejects.toThrow(/^the geocoder did not answer in 20 s, asked twice$/);
    expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
    expect(h.store.bmoretgifPlace("100 n charles st")).toBeNull();
  });

  it("asks a Census that answered a 5xx once more after a pause, and keeps what it then answers (run 43's 502)", async () => {
    const h = harness([json({}, 502), json(match(BALTIMORE_CITY_GEOID))]);
    expect(await geocode("100 N Charles St", h.deps)).toMatchObject({ state: "placed", inCity: true });
    expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
    expect(h.asked.map((a) => a.url)).toEqual([h.asked[0]!.url, h.asked[0]!.url]);
  });

  it("throws on a second 5xx, or a timeout after one, naming the geocoder, and keeps nothing", async () => {
    for (const [answers, said] of [
      [[json({}, 502), json({}, 503)], /^the geocoder answered HTTP 503, asked twice$/],
      [[json({}, 500), timeout()], /^the geocoder did not answer in 20 s, asked twice$/],
      [[timeout(), json({}, 504)], /^the geocoder answered HTTP 504, asked twice$/],
    ] as const) {
      const h = harness([...answers]);
      await expect(geocode("100 N Charles St", h.deps)).rejects.toThrow(said);
      expect(h.paused).toEqual([ASK_AGAIN_PAUSE_MS]);
      expect(h.store.bmoretgifPlace("100 n charles st")).toBeNull();
    }
  });

  it("asks once only on a failure that is neither a timeout nor a 5xx: a 408, a 429, an answer not JSON", async () => {
    for (const answer of [json({}, 408), json({}, 429), () => new Response("<html>", { status: 200 })]) {
      const h = harness([answer]);
      await expect(geocode("100 N Charles St", h.deps)).rejects.toThrow(/HTTP 408|HTTP 429|not JSON/);
      expect(h.asked).toHaveLength(1);
      expect(h.paused).toEqual([]);
      expect(h.store.bmoretgifPlace("100 n charles st")).toBeNull();
    }
  });

  it("refuses an empty address without asking", async () => {
    const h = harness([]);
    await expect(geocode(" ,. ", h.deps)).rejects.toThrow(/no address/);
    expect(h.asked).toEqual([]);
  });
});

describe("the geocoder in the config", () => {
  it("is the Census endpoint by default, and must be https", () => {
    expect(parseConfig(configYaml((doc: any) => (doc.bmoretgif = {}))).bmoretgif!.geocoder).toBe(ENDPOINT);
    expect(() => parseConfig(configYaml((doc: any) => (doc.bmoretgif = { geocoder: "http://geocoding.geo.census.gov/x" })))).toThrow();
  });
});
