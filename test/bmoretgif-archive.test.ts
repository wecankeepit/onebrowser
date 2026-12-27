/**
 * The registry and its archive seed, M40 v2 (23 October 2026): the two tables
 * (migration 032), the archive parser on each shape the 75 issues take, the
 * seed's keying and its once-per-issue rule, and the owner's one-shot route.
 * The fixtures are made up in the archive's shape; no issue's words are here.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { forgetIdentities } from "../src/api/identity.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { endOf, fridayOfFile, parseArchive, readArchive, startOf, parseStandingRecord, readStandingRecord, recordRepeat } from "../src/bmoretgif/archive.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { absent, held } from "./docs-here.ts";

const RULE = "________________";
const TOC = [
  "One-weekend happenings this weekend",
  "Multi-weekend happenings this weekend",
  "Sold out maybe next time",
  "Standing happenings",
  "A few upcoming happenings",
];

/** An issue in the export's shape: the headings as contents, then each section's entries between rules. */
function issue(sections: Record<string, string[][]>, headings = TOC): string {
  const lines = ["bmoreTGIF", "Key to page organization", ...headings, ""];
  for (const heading of headings) {
    lines.push(heading, "Back to top");
    for (const entry of sections[heading] ?? []) lines.push(RULE, ...entry);
    lines.push(RULE, "");
  }
  return lines.join("\n");
}

describe("the archive's labels", () => {
  it("reads the first day and time against the issue's Friday", () => {
    expect(startOf("Fri 6p (also Sat & Sun noon)", "2026-03-27")).toBe("2026-03-27T18:00");
    expect(startOf("Sat 11:30a", "2026-03-27")).toBe("2026-03-28T11:30");
    expect(startOf("Sat 945a", "2026-03-27")).toBe("2026-03-28T09:45");
    expect(startOf("Sun noon", "2026-03-27")).toBe("2026-03-29T12:00");
    expect(startOf("Thu 7p", "2026-03-27")).toBe("2026-03-26T19:00");
    expect(startOf("Sat 12a", "2026-03-27")).toBe("2026-03-28T00:00");
    expect(startOf("Fri-Sun", "2026-03-27")).toBe("2026-03-27");
    expect(startOf("Doors at 6p", "2026-03-27")).toBeNull();
  });

  it("reads a run's last day, into the next year when it must", () => {
    expect(endOf("Fri-Sat 8p, Sun 2p through Jun 22", "2025-06-06")).toBe("2025-06-22");
    expect(endOf("Fri 7p thru Jan 4", "2025-12-12")).toBe("2026-01-04");
    expect(endOf("Fri 7p", "2025-12-12")).toBeNull();
  });

  it("names an issue by its file", () => {
    expect(fridayOfFile("20260327.txt")).toBe("2026-03-27");
    expect(fridayOfFile("notes.txt")).toBeNull();
  });
});

describe("parseArchive", () => {
  it("reads the three sections in scope from their second headings, and nothing else", () => {
    const parsed = parseArchive(
      issue({
        "One-weekend happenings this weekend": [
          ["A night of songs, and more.", "theatreproject.org", "Fri 8p (also Sat 8p)"],
          ["Exhibition opening", "[link to learn more]", "creativealliance.org | youtube", "Sat 945a"],
          ["eventbrite | Baltimore Jazz Collective", "Sun 3p"],
        ],
        "Multi-weekend happenings this weekend": [["everymantheatre.org", "Fri-Sat 8p, Sun 2p through Apr 19"]],
        "Sold out maybe next time": [
          ["centerstage.org", "Sat 7p through Apr 12"],
          ["ottobar.com", "Fri 9p"],
        ],
        "Standing happenings": [["standing.example", "Sun 10a"]],
        "A few upcoming happenings": [["upcoming.example", "Fri 6p"]],
      }),
      "2026-03-27",
    );
    expect(parsed.friday).toBe("2026-03-27");
    expect(parsed.entries.map((e) => [e.section, e.kind, e.host, e.companion])).toEqual([
      ["one-weekend", "one-weekend", "theatreproject.org", null],
      ["one-weekend", "one-weekend", "creativealliance.org", "youtube"],
      ["one-weekend", "one-weekend", "eventbrite", "Baltimore Jazz Collective"],
      ["multi-weekend", "multi-weekend", "everymantheatre.org", null],
      ["sold-out", "multi-weekend", "centerstage.org", null],
      ["sold-out", "one-weekend", "ottobar.com", null],
    ]);
    const [first, second] = parsed.entries;
    expect(first).toMatchObject({ blurb: "A night of songs, and more.", label: "Fri 8p (also Sat 8p)", start: "2026-03-27T20:00", end: null, url: null });
    expect(second).toMatchObject({ blurb: "Exhibition opening", start: "2026-03-28T09:45" });
    expect(parsed.entries[3]).toMatchObject({ start: "2026-03-27T20:00", end: "2026-04-19" });
  });

  it("reads the early issues' one-time and multi-time headings as the same sections", () => {
    const headings = [
      "One-time happenings this weekend",
      "Multi-time happenings this weekend",
      "Sold out maybe next time",
      "Standing happenings",
      "A few upcoming happenings",
    ];
    const parsed = parseArchive(
      issue({ [headings[0]!]: [["a.example", "Fri 7p"]], [headings[1]!]: [["b.example", "Sat 2p through Feb 2"]] }, headings),
      "2025-01-03",
    );
    expect(parsed.entries.map((e) => [e.section, e.host, e.end])).toEqual([
      ["one-weekend", "a.example", null],
      ["multi-weekend", "b.example", "2025-02-02"],
    ]);
  });

  it("takes entries between the contents and the first section as one-weekend, where three issues put them", () => {
    const text = [
      "bmoreTGIF",
      ...TOC,
      RULE,
      "early.example",
      "Fri 6p",
      RULE,
      "Blurb",
      "second.example",
      "Sat 1p",
      RULE,
      TOC[0],
      RULE,
      TOC[1],
      RULE,
      "run.example",
      "Fri 8p through Apr 5",
      RULE,
    ].join("\n");
    expect(parseArchive(text, "2026-01-30").entries.map((e) => [e.section, e.host])).toEqual([
      ["one-weekend", "early.example"],
      ["one-weekend", "second.example"],
      ["multi-weekend", "run.example"],
    ]);
  });

  it("reads an issue with no headings as one-weekend entries, keeping each page's address", () => {
    const text = ["bmoreTGIF", "https://www.theatreproject.org/shows/songs", "Fri 8p", "", "https://ottobar.com/event/1", "Sat 9p"].join("\n");
    const parsed = parseArchive(text, "2024-10-18");
    expect(parsed.entries.map((e) => [e.section, e.host, e.url, e.start])).toEqual([
      ["one-weekend", "theatreproject.org", "https://www.theatreproject.org/shows/songs", "2024-10-18T20:00"],
      ["one-weekend", "ottobar.com", "https://ottobar.com/event/1", "2024-10-19T21:00"],
    ]);
  });

  it("reads every issue in a folder in date order, ignoring other files", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmoretgif-archive-"));
    try {
      writeFileSync(join(dir, "20260327.txt"), issue({ [TOC[0]!]: [["b.example", "Fri 6p"]] }));
      writeFileSync(join(dir, "20260320.txt"), issue({ [TOC[0]!]: [["a.example", "Fri 6p"]] }));
      writeFileSync(join(dir, "README.txt"), "not an issue");
      expect(readArchive(dir).map((i) => [i.friday, i.entries[0]?.host])).toEqual([
        ["2026-03-20", "a.example"],
        ["2026-03-27", "b.example"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the registry's tables", () => {
  const happening = {
    sponsor_host: "everymantheatre.org",
    title: "",
    first_seen: "2026-03-13",
    last_seen: "2026-03-20",
    kind: "multi-weekend" as const,
    primary_url: "https://everymantheatre.org/show",
    ticket_url: "https://tickets.example/show",
    youtube_url: null,
    place_id: null,
    decided_by: "model",
    notes: null,
  };

  it("adds, reads and updates a happening; seen dates only widen", () => {
    const store = new Store(":memory:");
    const id = store.addBmoretgifHappening(happening);
    expect(store.bmoretgifHappening(id)).toMatchObject({ id, ...happening });
    store.updateBmoretgifHappening(id, { first_seen: "2026-03-20", last_seen: "2026-03-06", title: "The Show", youtube_url: "https://youtube.com/watch?v=x" });
    expect(store.bmoretgifHappening(id)).toMatchObject({ first_seen: "2026-03-13", last_seen: "2026-03-20", title: "The Show", youtube_url: "https://youtube.com/watch?v=x" });
    store.updateBmoretgifHappening(id, { first_seen: "2026-03-06", last_seen: "2026-03-27" });
    expect(store.bmoretgifHappening(id)).toMatchObject({ first_seen: "2026-03-06", last_seen: "2026-03-27" });
    expect(() => store.updateBmoretgifHappening(id + 1, { title: "x" })).toThrow(/no happening/);
    expect(store.bmoretgifHappening(id + 1)).toBeNull();
    store.close();
  });

  it("finds happenings by host, latest first, and by primary or ticket address", () => {
    const store = new Store(":memory:");
    const older = store.addBmoretgifHappening({ ...happening, last_seen: "2026-01-02", primary_url: null, ticket_url: null });
    const newer = store.addBmoretgifHappening(happening);
    store.addBmoretgifHappening({ ...happening, sponsor_host: "other.example", primary_url: null, ticket_url: null });
    expect(store.bmoretgifHappeningsByHost("EverymanTheatre.org").map((h) => h.id)).toEqual([newer, older]);
    expect(store.bmoretgifHappeningByUrl("https://tickets.example/show")?.id).toBe(newer);
    expect(store.bmoretgifHappeningByUrl("https://everymantheatre.org/show")?.id).toBe(newer);
    expect(store.bmoretgifHappeningByUrl("https://nowhere.example/")).toBeNull();
    store.close();
  });

  it("keeps listings per happening and per weekend", () => {
    const store = new Store(":memory:");
    const id = store.addBmoretgifHappening(happening);
    const listing = { happening_id: id, source: "bmoreart", url: "https://bmoreart.com/e/1", excerpt: "x", start: "2026-03-13T20:00", end: "2026-04-19", evidence: "same URL" };
    store.addBmoretgifListing({ ...listing, friday: "2026-03-20" });
    store.addBmoretgifListing({ ...listing, friday: "2026-03-13" });
    expect(store.bmoretgifListingsFor(id).map((l) => l.friday)).toEqual(["2026-03-13", "2026-03-20"]);
    expect(store.bmoretgifListingsOn("2026-03-13")).toEqual([expect.objectContaining({ ...listing, friday: "2026-03-13" })]);
    expect(store.bmoretgifListingsOn("2026-03-06")).toEqual([]);
    store.close();
  });
});

describe("a run's canonical set", () => {
  const row = (host: string, over: Record<string, unknown> = {}) => ({
    sponsor_host: host,
    title: `At ${host}`,
    first_seen: "2026-10-23",
    last_seen: "2026-10-23",
    kind: "one-weekend" as const,
    primary_url: null,
    ticket_url: null,
    youtube_url: null,
    place_id: null,
    decided_by: "model",
    notes: null,
    ...over,
  });
  const listing = (source: string, friday = "2026-10-23") => ({ friday, source, url: `https://${source}.example/e`, excerpt: null, start: `${friday}T20:00`, end: null, evidence: "same URL" });

  it("replaces a Friday's run listings in one go, keeping the archive's, and leaves no orphan from the last run", async () => {
    const store = new Store(":memory:");
    store.seedBmoretgifArchive([parseArchive(issue({ [TOC[0]!]: [["ottobar.com", "Fri 9p"]] }), "2026-10-23")]);
    const first = store.replaceBmoretgifListingsOn("2026-10-23", [
      { row: row("centerstage.org"), listings: [listing("bmoreart"), listing("citypaper")] },
      { row: row("gone.example"), listings: [listing("bmoreart")] },
    ]);
    expect(first).toMatchObject({ deleted: 0, orphans: 0, listings: 3 });
    const [stage] = first.ids;

    // The re-run: the same happening by id, one listing now; the other is not in the set.
    const again = store.replaceBmoretgifListingsOn("2026-10-23", [{ id: stage, row: row("centerstage.org", { title: "Center Stage's play" }), listings: [listing("bmoreart")] }]);
    expect(again).toEqual({ ids: [stage], deleted: 3, orphans: 1, listings: 1 });
    expect(store.bmoretgifHappening(stage!)).toMatchObject({ title: "Center Stage's play" });
    expect(store.bmoretgifHappeningsByHost("gone.example")).toEqual([]);
    expect(store.bmoretgifListingsOn("2026-10-23").map((l) => l.source).sort()).toEqual(["archive", "bmoreart"]);
    // The archive's happening is untouched.
    expect(store.bmoretgifHappeningsByHost("ottobar.com")).toHaveLength(1);
    store.close();
  });

  it("keeps a happening another Friday still lists, and refuses a listing on another Friday, writing nothing", async () => {
    const store = new Store(":memory:");
    const [run] = store.replaceBmoretgifListingsOn("2026-10-16", [{ row: row("everyman.example", { kind: "multi-weekend", first_seen: "2026-10-16", last_seen: "2026-10-16" }), listings: [listing("bmoreart", "2026-10-16")] }]).ids;
    store.replaceBmoretgifListingsOn("2026-10-23", [{ id: run, row: row("everyman.example", { kind: "multi-weekend", first_seen: "2026-10-16" }), listings: [listing("bmoreart")] }]);
    expect(store.replaceBmoretgifListingsOn("2026-10-23", [])).toMatchObject({ deleted: 1, orphans: 0 });
    expect(store.bmoretgifHappening(run!)).toMatchObject({ first_seen: "2026-10-16", last_seen: "2026-10-23" });
    expect(() => store.replaceBmoretgifListingsOn("2026-10-23", [{ row: row("x.example"), listings: [listing("bmoreart", "2026-10-30")] }])).toThrow(/not on 2026-10-23/);
    expect(store.bmoretgifHappeningsByHost("x.example")).toEqual([]);
    store.close();
  });
});

describe("a make's listings, per source re-read (plan 316f530)", () => {
  const row = (host: string) => ({ sponsor_host: host, title: host, first_seen: "2026-10-23", last_seen: "2026-10-23", kind: "one-weekend" as const, primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "model", notes: null });
  const listing = (source: string) => ({ friday: "2026-10-23", source, url: `https://${source}.example/e`, excerpt: null, start: "2026-10-23T20:00", end: null, evidence: "x" });

  it("replaces only the re-read sources' listings: another source's stay, with their happenings", () => {
    const store = new Store(":memory:");
    const [both, walled, gone] = store.replaceBmoretgifListingsOn("2026-10-23", [
      { row: row("both.example"), listings: [listing("bmoreart"), listing("banner")] },
      { row: row("walled.example"), listings: [listing("banner")] },
      { row: row("gone.example"), listings: [listing("bmoreart")] },
    ]).ids;
    // The next make re-read bmoreart only (banner was walled): bmoreart no longer lists gone.example.
    const again = store.replaceBmoretgifListingsOn("2026-10-23", [{ id: both, row: row("both.example"), listings: [listing("bmoreart")] }], { reread: ["bmoreart"] });
    expect(again).toMatchObject({ deleted: 2, orphans: 1, listings: 1 });
    expect(store.bmoretgifListingsOn("2026-10-23").map((l) => [l.happening_id, l.source]).sort()).toEqual(
      [
        [both, "banner"],
        [both, "bmoreart"],
        [walled, "banner"],
      ].sort(),
    );
    expect(store.bmoretgifHappening(gone!)).toBeNull();
    expect(store.bmoretgifHappening(walled!)).not.toBeNull();
    // Nothing re-read replaces nothing; without `reread`, every run listing, as before.
    expect(store.replaceBmoretgifListingsOn("2026-10-23", [], { reread: [] })).toMatchObject({ deleted: 0, orphans: 0 });
    expect(store.replaceBmoretgifListingsOn("2026-10-23", [])).toMatchObject({ deleted: 3, orphans: 2 });
    store.close();
  });
});

describe("the archive seed", () => {
  const issues = [
    parseArchive(
      issue({
        [TOC[0]!]: [
          ["Blurb one", "theatreproject.org", "Fri 8p"],
          ["theatreproject.org", "Sat 3p"],
          ["creativealliance.org | youtube", "Sat 7p"],
        ],
        [TOC[1]!]: [["everymantheatre.org", "Fri 8p through Apr 19"]],
      }),
      "2026-03-20",
    ),
    parseArchive(
      issue({
        [TOC[0]!]: [["theatreproject.org", "Fri 8p"]],
        [TOC[1]!]: [
          ["everymantheatre.org", "Fri 8p through Apr 19"],
          ["everymantheatre.org", "Sat 2p through May 3"],
        ],
        [TOC[2]!]: [["ottobar.com", "Fri 9p"]],
      }),
      "2026-03-27",
    ),
  ];

  it("keys happenings by host and first Friday, carries a run across weekends, and keeps the evidence", () => {
    const store = new Store(":memory:");
    expect(store.seedBmoretgifArchive(issues)).toEqual({ issues: 2, skipped: 0, happenings: 6, listings: 8 });

    const theatre = store.bmoretgifHappeningsByHost("theatreproject.org");
    expect(theatre.map((h) => [h.first_seen, h.last_seen, h.kind])).toEqual([
      ["2026-03-27", "2026-03-27", "one-weekend"],
      ["2026-03-20", "2026-03-20", "one-weekend"],
    ]);
    // The same host twice on one weekend is one happening with two listings.
    expect(store.bmoretgifListingsFor(theatre[1]!.id).map((l) => l.start)).toEqual(["2026-03-20T20:00", "2026-03-21T15:00"]);

    const runs = store.bmoretgifHappeningsByHost("everymantheatre.org");
    expect(runs.map((h) => [h.first_seen, h.last_seen])).toEqual([
      ["2026-03-27", "2026-03-27"],
      ["2026-03-20", "2026-03-27"],
    ]);
    expect(store.bmoretgifListingsFor(runs[1]!.id).map((l) => [l.friday, l.end])).toEqual([
      ["2026-03-20", "2026-04-19"],
      ["2026-03-27", "2026-04-19"],
    ]);

    const [creative] = store.bmoretgifHappeningsByHost("creativealliance.org");
    expect(creative).toMatchObject({ title: "", decided_by: "archive", notes: "companion: youtube", primary_url: null });
    const [first] = store.bmoretgifListingsFor(theatre[1]!.id);
    expect(first).toMatchObject({
      source: "archive",
      url: null,
      excerpt: "Blurb one",
      evidence: "archive 2026-03-20, one-weekend: theatreproject.org / Fri 8p",
    });
    expect(store.bmoretgifHappeningsByHost("ottobar.com")[0]).toMatchObject({ kind: "one-weekend" });
    store.close();
  });

  it("seeds each issue once: a second run adds nothing, a new issue only itself", () => {
    const store = new Store(":memory:");
    store.seedBmoretgifArchive(issues.slice(0, 1));
    expect(store.seedBmoretgifArchive(issues)).toEqual({ issues: 1, skipped: 1, happenings: 3, listings: 4 });
    expect(store.seedBmoretgifArchive(issues)).toEqual({ issues: 0, skipped: 2, happenings: 0, listings: 0 });
    // The run seen on both weekends is still one happening.
    expect(store.bmoretgifHappeningsByHost("everymantheatre.org")).toHaveLength(2);
    store.close();
  });

  it("keeps a headingless issue's addresses on the happening and its listing", () => {
    const store = new Store(":memory:");
    store.seedBmoretgifArchive([parseArchive("https://ottobar.com/event/1\nSat 9p", "2024-10-18")]);
    const [row] = store.bmoretgifHappeningsByHost("ottobar.com");
    expect(row).toMatchObject({ primary_url: "https://ottobar.com/event/1" });
    expect(store.bmoretgifListingsFor(row!.id)[0]).toMatchObject({ url: "https://ottobar.com/event/1" });
    expect(store.bmoretgifHappeningByUrl("https://ottobar.com/event/1")?.id).toBe(row!.id);
    store.close();
  });
});

describe("the seed route", () => {
  const TOKEN = "test-token-examplettttttttttttttttt";
  let dir: string;
  let dataDir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-seed-"));
    dataDir = join(dir, "bmoretgif");
    mkdirSync(dataDir);
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(
      configFile,
      configYaml((doc: any) => {
        doc.readers = ["reader@example.com"];
      }),
    );
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    const registry = new Registry({
      config: configStore.current.config,
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const schedule = () => ({ enabled: false, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, assemble: async () => ({ counts: {} }) });
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir: dataDir },
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const bearer = { authorization: `Bearer ${TOKEN}` };
  const reader = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "reader@example.com" };
  const seed = (headers: Record<string, string>) => app.inject({ method: "POST", url: "/api/bmoretgif/archive/seed", headers });

  it("answers 404 without an archive, refuses a reader, and seeds once on the owner's word", async () => {
    forgetIdentities();
    expect((await seed(bearer)).json()).toMatchObject({ error: "no_archive" });
    mkdirSync(join(dataDir, "archive"));
    writeFileSync(join(dataDir, "archive", "20260327.txt"), issue({ [TOC[0]!]: [["a.example", "Fri 6p"], ["b.example", "Sat 7p"]] }));
    expect((await seed(reader)).statusCode).toBe(401);

    const first = await seed(bearer);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ files: 1, entries: 2, issues: 1, skipped: 0, happenings: 2, listings: 2 });
    expect((await seed(bearer)).json()).toEqual({ files: 1, entries: 2, issues: 0, skipped: 1, happenings: 0, listings: 0 });
    const events = store.recentEvents(10).filter((e) => e.type === "bmoretgif.seeded");
    expect(events.map((e) => e.msg)).toContain("1 issue(s) seeded, 0 already: 2 happening(s), 2 listing(s)");
  });
});

/**
 * The record's standing section, the seed (the manager's ruling 3eaf3eb): read from the issue's PDF through poppler's
 * pdftohtml, whose link annotations keep what the text export lost. The fixture is pages 82–86 and 135–139 of the
 * 27 March 2026 issue, cut (no geometry) and scrubbed (the city's name, a tracking id).
 */
describe.skipIf(absent("test/fixtures/bmoretgif/standing-record-20260327.xml"))("the record's standing section", () => {
  const xml = held("test/fixtures/bmoretgif/standing-record-20260327.xml");

  it("is one row a page between its heading's page and the next section's, its links the page's annotations", () => {
    const rows = parseStandingRecord(xml);
    expect(rows.map((r) => r.page)).toEqual([83, 84, 85, 86, 135, 136, 137, 138]);
    expect(rows[0]).toEqual({ page: 83, links: ["https://peabodyheightsbrewery.com/event/charles-village-chess-club/2025-01-20/"], repeatLine: "weekly Mon 4p", repeat: { recurs: "weekly", weekdays: [1], ordinal: null, time: "16:00", through: null, except: null }, sentence: null });
    expect(rows[1]!.sentence).toMatch(/^The 100 Heads Portrait Night is a place to come and practice drawing/);
    // The text export's "facebook" is an address here.
    expect(rows.at(-1)!.links[0]).toMatch(/^https:\/\/www\.facebook\.com\/events\//);
    expect(parseStandingRecord("<page number=\"1\"><text>nothing</text></page>")).toEqual([]);
    // The table of contents names both headings first: the section is its own heading's page to the next's.
    const contents = '<page number="2"><text><b>standing happenings</b></text><text><b>a few upcoming happenings</b></text></page><page number="3"><text><a href="https://other.test/">other.test</a></text><text>weekly Tue 9p</text></page>';
    expect(parseStandingRecord(contents + xml).map((r) => r.page)).toEqual([83, 84, 85, 86, 135, 136, 137, 138]);
    // A row's few words are no sentence; the PDF's own "back to top" link is no row's link.
    const short = '<page number="1"><text><b>standing happenings</b></text></page><page number="2"><text><a href="20260327.html#2">back to top</a></text><text>Free entry, all ages.</text><text><a href="https://bar.test/">bar.test</a></text><text>weekly Tue 9p</text></page>';
    expect(parseStandingRecord(short)).toEqual([{ page: 2, links: ["https://bar.test/"], repeatLine: "weekly Tue 9p", repeat: expect.objectContaining({ weekdays: [2], time: "21:00" }), sentence: null }]);
  });

  it("is read from the PDF by poppler's pdftohtml, as the paper's text is by pdftotext", async () => {
    const asked: string[] = [];
    const rows = await readStandingRecord("/x/20260327.pdf", async (pdf) => (asked.push(pdf), xml));
    expect(asked).toEqual(["/x/20260327.pdf"]);
    expect(rows).toHaveLength(8);
  });

  it("reads each repeat line as the record writes it", () => {
    const r = (line: string) => recordRepeat(line);
    expect(r("weekly Mon and Fri 7p")).toEqual({ recurs: "weekly", weekdays: [1, 5], ordinal: null, time: "19:00", through: null, except: null });
    expect(r("weekly Fri 8p (also Sat 3p and 8p)")!.weekdays).toEqual([5, 6]);
    expect(r("weekly Thu 6:30p (through Aug 14)")).toMatchObject({ weekdays: [4], time: "18:30", through: "Aug 14" });
    expect(r("weekly Sun 7a (except Jan-Mar)")).toMatchObject({ weekdays: [0], time: "07:00", except: "Jan-Mar" });
    expect(r("weekly (times vary)")).toMatchObject({ recurs: "weekly", weekdays: [], time: null });
    expect(r("monthly first Fri 5:30p")).toEqual({ recurs: "monthly", weekdays: [5], ordinal: "first", time: "17:30", through: null, except: null });
    expect(r("monthly second Sat or Sun 9a")).toMatchObject({ weekdays: [6, 0], ordinal: "second", time: "09:00" });
    expect(r("monthly second Sat & Sun through Oct")).toMatchObject({ weekdays: [6, 0], time: null, through: "Oct" });
    expect(r("monthly open houses (various times)")).toMatchObject({ recurs: "monthly", weekdays: [], ordinal: null, time: null });
    expect(r("every other month last Sun noon")).toEqual({ recurs: "every-other-month", weekdays: [0], ordinal: "last", time: "12:00", through: null, except: null });
    // Page 136's: irregular, shown while fresh, never matched by an ordinal.
    expect(r("once or twice a month (various time)")).toEqual({ recurs: "irregular", weekdays: [], ordinal: null, time: null, through: null, except: null });
    expect(r("once or twice a month, first Fridays 7p")).toMatchObject({ recurs: "irregular", weekdays: [], ordinal: null, time: null });
    expect(r("Fri 7p")).toBeNull();
    // "month" is no Monday.
    expect(r("monthly third Thu 7p")!.weekdays).toEqual([4]);
  });
});
