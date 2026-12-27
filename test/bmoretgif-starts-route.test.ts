/**
 * The reader's filters need every card's starts (plan ef71ef8) and its coords (plan e057b71): GET /api/bmoretgif fills
 * `starts` on a card that lacks it, from its dayLabel by startsFromLabel (issue.ts, worker two's), and `coords` from
 * the stored places, in the answer only; issue.json is never written. The labels are dayLabel's and runLabel's own
 * forms, as run 57's issue carries them; the places are as places.ts keeps them (a Places hit's row, a Census one's).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { addressKey, withCoords, withStarts } from "../src/api/bmoretgif.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const FRIDAY = "2026-11-06";
const WEEKEND = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
const TOKEN = "test-token-examplesssssssssssssssss";

const CARDS = [
  { id: "one", dayLabel: "Fri 6p (also 9p, Sat noon)" },
  { id: "run", dayLabel: "Fri-Sat 8p, Sun 2p through Nov 15" },
  { id: "doors", dayLabel: "Sat 7:30p, doors 7p" },
  { id: "kept", dayLabel: "Sun 2p", starts: ["2026-11-08T14:00"] },
  { id: "unread", dayLabel: "whenever the moon is full" },
  { id: "none" },
];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-starts-"));
  mkdirSync(join(dir, FRIDAY));
  writeFileSync(join(dir, FRIDAY, "issue.json"), JSON.stringify({ weekend: WEEKEND, sources: [], happenings: CARDS }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a card's starts, for the reader's filters", () => {
  it("are read back from its label where it has none, and kept where it has them", () => {
    const filled = withStarts({ weekend: WEEKEND, happenings: CARDS }, FRIDAY);
    expect(filled.happenings!.map((card) => [card.id, card.starts])).toEqual([
      ["one", ["2026-11-06T18:00", "2026-11-06T21:00", "2026-11-07T12:00"]],
      ["run", ["2026-11-06T20:00", "2026-11-07T20:00", "2026-11-08T14:00"]],
      ["doors", ["2026-11-07T19:30"]],
      ["kept", ["2026-11-08T14:00"]],
      ["unread", []],
      ["none", []],
    ]);
    // An issue whose every card has its starts is the very same object.
    const whole = { weekend: WEEKEND, happenings: [{ dayLabel: "Fri 6p", starts: ["2026-11-06T18:00"] }] };
    expect(withStarts(whole, FRIDAY)).toBe(whole);
    // A file naming only its Friday: Saturday and Sunday are the next days.
    const friOnly: { weekend: { fri: string }; happenings: { dayLabel: string; starts?: string[] }[] } = { weekend: { fri: FRIDAY }, happenings: [{ dayLabel: "Sun 2p" }] };
    expect(withStarts(friOnly, FRIDAY).happenings[0]!.starts).toEqual(["2026-11-08T14:00"]);
  });

  it("are filled in GET /api/bmoretgif's answer, and issue.json is not written", async () => {
    const file = join(dir, FRIDAY, "issue.json");
    const before = readFileSync(file, "utf8");
    const mtime = statSync(file).mtimeMs;
    const cards = (await answer(new Store(":memory:"))).happenings as { id: string; starts: string[] }[];
    expect(cards.map((card) => [card.id, card.starts.length])).toEqual([
      ["one", 3],
      ["run", 3],
      ["doors", 1],
      ["kept", 1],
      ["unread", 0],
      ["none", 0],
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(statSync(file).mtimeMs).toBe(mtime);
  });
});

/** GET /api/bmoretgif?friday=FRIDAY's issue, on this store. */
async function answer(store: Store): Promise<{ happenings: Record<string, unknown>[]; standing?: Record<string, unknown>[] }> {
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: false, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, now: () => new Date("2026-11-05T12:00:00-05:00"), assemble: async () => ({ counts: {} }) });
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir },
    });
    await app.ready();
    try {
      const got = await app.inject({ method: "GET", url: `/api/bmoretgif?friday=${FRIDAY}`, headers: { authorization: `Bearer ${TOKEN}` } });
      expect(got.statusCode).toBe(200);
      return (got.json() as { issue: { happenings: Record<string, unknown>[]; standing?: Record<string, unknown>[] } }).issue;
    } finally {
      await app.close();
      store.close();
    }
}

/** Places as places.ts keeps them: a Places hit (its query the key, its Maps link) and a Census match (an address). */
const MOBTOWN = { lat: 39.2846, lng: -76.6268 };
const OTTOBAR = { lat: 39.3168, lng: -76.6154 };
function placed(store: Store) {
  store.saveBmoretgifPlace({ address: "places:mobtown ballroom", state: "placed", matched_address: null, lat: MOBTOWN.lat, lon: MOBTOWN.lng, geoid: "24510", source: "places", name: "Mobtown Ballroom", formatted_address: "861 Washington Blvd, Baltimore, MD 21230, USA", google_place_id: "g1", maps_url: "https://maps.google.com/?cid=1" });
  store.saveBmoretgifPlace({ address: "2549 n howard st, baltimore, md 21218", state: "placed", matched_address: "2549 N HOWARD ST, BALTIMORE, MD, 21218", lat: OTTOBAR.lat, lon: OTTOBAR.lng, geoid: "24510", source: "census" });
  // Never placed: no coordinates.
  store.saveBmoretgifPlace({ address: "1 nowhere st", state: "unplaced", matched_address: null, lat: null, lon: null, geoid: null, source: "census" });
  // Two places of one name: no place by that name.
  for (const [address, lat] of [["places:the annex a", 39.1], ["places:the annex b", 39.2]] as const) {
    store.saveBmoretgifPlace({ address, state: "placed", matched_address: null, lat, lon: -76.6, geoid: "24510", source: "places", name: "The Annex", formatted_address: null, google_place_id: address, maps_url: null });
  }
}

describe("a card's coords, for the reader's distance filter (plan e057b71)", () => {
  const issue = {
    weekend: WEEKEND,
    happenings: [
      { id: "link", place: { mapsUrl: "https://maps.google.com/?cid=1", address: "somewhere else" } },
      { id: "address", place: { address: "2549 North Howard Street, Baltimore, Maryland 21218" } },
      { id: "plain", address: "2549 N. Howard St., Baltimore, MD 21218" },
      { id: "kept", place: { mapsUrl: "https://maps.google.com/?cid=1" }, coords: { lat: 1, lng: 2 } },
      { id: "unmatched", place: { mapsUrl: "https://maps.google.com/?cid=404", address: "1 Nowhere St" } },
      { id: "none" },
    ],
    standing: [
      { title: "Swing Night", venue: "Mobtown Ballroom" },
      { title: "Two of them", venue: "The Annex" },
      { title: "No venue", venue: null },
    ],
  };

  it("are the stored place's, by its Maps link, else its address written either way; a card none matches has none", () => {
    const store = new Store(":memory:");
    placed(store);
    let asked = 0;
    const out = withCoords(issue, () => (asked++, store.bmoretgifPlacesWithCoordinates()));
    expect(out.happenings.map((card) => [card.id, (card as { coords?: unknown }).coords ?? null])).toEqual([
      ["link", MOBTOWN],
      ["address", OTTOBAR],
      ["plain", OTTOBAR],
      ["kept", { lat: 1, lng: 2 }],
      ["unmatched", null],
      ["none", null],
    ]);
    expect(out.happenings[4]).not.toHaveProperty("coords");
    // A standing row by its venue's name, when that name is one place.
    expect(out.standing.map((row) => (row as { coords?: unknown }).coords ?? null)).toEqual([MOBTOWN, null, null]);
    expect(asked).toBe(1);
    // An issue whose every card and row has its coords asks for no place, and is the very same object.
    const whole = { happenings: [{ coords: MOBTOWN }], standing: [{ coords: OTTOBAR, venue: "x" }] };
    expect(withCoords(whole, () => (asked++, []))).toBe(whole);
    expect(asked).toBe(1);
    expect(addressKey("2549 North Howard Street, Baltimore, Maryland 21218, USA")).toBe(addressKey("2549 n howard st baltimore md 21218"));
    store.close();
  });

  it("are filled in GET /api/bmoretgif's answer beside the starts, and issue.json is not written", async () => {
    const file = join(dir, FRIDAY, "issue.json");
    writeFileSync(file, JSON.stringify(issue));
    const before = readFileSync(file, "utf8");
    const store = new Store(":memory:");
    placed(store);
    const got = await answer(store);
    expect(got.happenings.map((card) => card.coords ?? null)).toEqual([MOBTOWN, OTTOBAR, OTTOBAR, { lat: 1, lng: 2 }, null, null]);
    expect(got.happenings.every((card) => Array.isArray(card.starts))).toBe(true);
    expect(got.standing!.map((row) => row.coords ?? null)).toEqual([MOBTOWN, null, null]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
