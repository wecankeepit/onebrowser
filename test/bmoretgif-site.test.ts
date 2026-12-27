/**
 * The public site's data, plan 359c0b6: each archive issue's overview from its
 * text, whatever headings its era used; the index and feed from the archive and
 * the published issues; a publish's thumbnail and pages; the backfill from the
 * public folder's PDFs; and the routes. Drive and the rasteriser are stand-ins,
 * except one real pdftoppm run when it is installed. The texts are made up in
 * the archive's shapes, never the owner's issues.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { overviewOf } from "../src/bmoretgif/archive.ts";
import { archivePdfs, type ArchivePdf, type DriveFile, type GoogleApi } from "../src/bmoretgif/google.ts";
import { fridayOfPdf } from "../src/bmoretgif/names.ts";
import { issueHash, pdftoppmBin } from "../src/bmoretgif/preview.ts";
import { buildIndex, createSite, drawThumb, feedXml, overviewLine, publicIssue, siteDir, siteFilePath, sourceLabel, THUMB_WIDTH, webReady, writeIssueSite, type SiteDeps } from "../src/bmoretgif/site.ts";
import { blankPdf, configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const RULE = "________________";

/** Today's shape: the table of contents, then the five sections; one block lost its rule and holds two items. */
const MODERN = [
  "﻿Welcome to this week’s bmoreTGIF",
  "happiness rhymes with happening",
  "",
  " thank you sources!",
  "bmoreart, thebaltimorebanner,  baltshowplace ",
  "",
  "",
  "table of contents",
  "one-weekend happenings this weekend",
  "multi-weekend happenings this weekend",
  "sold out maybe next time",
  "standing happenings",
  "a few upcoming happenings",
  RULE,
  "one-weekend happenings this weekend",
  "scroll down to see one happening per page",
  "chronological order, earliest first",
  "key to page organization",
  "[graphic excerpt]",
  RULE,
  "  ",
  "example.org",
  "Fri 5p",
  "a blurb",
  "eventbrite",
  "Sat 11a",
  RULE,
  "example.com | youtube",
  "Sun 8p",
  RULE,
  "back to top",
  "multi-weekend happenings this weekend",
  "(listed in chronological order)",
  RULE,
  "museum.example",
  "museum hours through Sep 2025 (DC)",
  RULE,
  "back to top",
  "sold out maybe next time",
  "(listed in chronological order)",
  RULE,
  "back to top",
  "standing happenings",
  RULE,
  "brewery.example",
  "weekly Mon 4p",
  RULE,
  "https://ballroom.example/",
  "weekly Mon and Fri 7p",
  RULE,
  "a few upcoming happenings",
  RULE,
  "city.example",
  "ongoing",
  RULE,
].join("\n");

/** The late-2024 shape: "one-time", "multi-time", "one-time happenings later", and "thank you, sources!" a name a line. */
const LATE_2024 = [
  "thank you, sources!",
  "thebaltimorebanner.com ",
  "baltimorebeat.com",
  "",
  "one-time happenings",
  "multi-time happenings",
  "standing happenings",
  "one-time happenings later",
  "",
  "one-time happenings",
  RULE,
  "a.example",
  "Fri 6p",
  RULE,
  "multi-time happenings",
  RULE,
  "b.example",
  "Fri-Sat 8p through Dec 22",
  RULE,
  "c.example",
  "daily noon through Dec 24",
  RULE,
  "standing happenings",
  RULE,
  "d.example",
  "monthly first Fri 9p",
  RULE,
  "one-time happenings later",
  RULE,
  "e.example",
  "Sat Dec 14 7p",
  RULE,
].join("\n");

/** October 2024: each heading once, no table of contents. */
const EARLY_2024 = [
  "thank you, sources!",
  "baltimoremagazine.com",
  "",
  "selected one-time happenings (in chronological order)",
  RULE,
  "https://a.example/event",
  "Fri 5p",
  RULE,
  "selected multi-time happenings",
  RULE,
  "https://b.example/run",
  "Fri-Sun through Nov 3",
  RULE,
].join("\n");

/** The first issue: no headings at all, a page address and a label per item. */
const FIRST = ["Baltimore weekend events 20241018", "", "https://a.example/one", "Fri 5p", "", "https://b.example/two", "Sat 8p", ""].join("\n");

/** Three 2026 issues: the one-weekend items between the table of contents and that section's own, empty, heading. */
const SPLIT = [
  "table of contents",
  "one-weekend happenings this weekend",
  "standing happenings",
  RULE,
  "a.example",
  "Fri 5p",
  RULE,
  "b.example",
  "Sat 2p",
  RULE,
  "one-weekend happenings this weekend",
  RULE,
  "standing happenings",
  RULE,
  "c.example",
  "weekly Sat 7a",
  RULE,
].join("\n");

describe("an archive issue's overview", () => {
  it("counts each section's items, a label closing each, a block with words and no day one item", () => {
    expect(overviewOf(MODERN, "2026-03-27")).toEqual({
      friday: "2026-03-27",
      counts: { oneWeekend: 3, multiWeekend: 1, soldOut: 0, standing: 2, upcoming: 1 },
      sources: ["bmoreart", "thebaltimorebanner", "baltshowplace"],
    });
  });

  it("reads the 2024 headings as today's, and the sources a name a line", () => {
    expect(overviewOf(LATE_2024, "2024-12-13")).toEqual({
      friday: "2024-12-13",
      counts: { oneWeekend: 1, multiWeekend: 2, soldOut: null, standing: 1, upcoming: 1 },
      sources: ["thebaltimorebanner.com", "baltimorebeat.com"],
    });
    expect(overviewOf(EARLY_2024, "2024-10-25").counts).toEqual({ oneWeekend: 1, multiWeekend: 1, soldOut: null, standing: null, upcoming: null });
  });

  it("counts an issue with no headings as all one-weekend, and items before an empty section's heading as one-weekend", () => {
    expect(overviewOf(FIRST, "2024-10-18")).toEqual({
      friday: "2024-10-18",
      counts: { oneWeekend: 2, multiWeekend: null, soldOut: null, standing: null, upcoming: null },
      sources: [],
    });
    expect(overviewOf(SPLIT, "2026-01-30").counts).toEqual({ oneWeekend: 2, multiWeekend: null, soldOut: null, standing: 1, upcoming: null });
  });

  it("says the overview in words, leaving out the sections an issue did not have", () => {
    expect(overviewLine({ oneWeekend: 73, multiWeekend: 3, soldOut: 1, standing: 56, upcoming: 7 })).toBe("73 one-weekend happenings, 3 multi-weekend, 1 sold out, 56 standing, 7 upcoming");
    expect(overviewLine({ oneWeekend: 1, multiWeekend: null, soldOut: null, standing: null, upcoming: null })).toBe("1 one-weekend happening");
  });
});

/** A JPEG's first bytes as image-size reads them: a start-of-frame of width × height. */
function jpeg(width: number, height: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-site-"));
  mkdirSync(join(dir, "archive"));
  writeFileSync(join(dir, "archive", "20260327.txt"), MODERN);
  writeFileSync(join(dir, "archive", "20241018.txt"), FIRST);
  writeFileSync(join(dir, "archive", "notes.txt"), "not an issue");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A weekend the daemon published: its issue, and preview n with its PDF, pages and published record. */
function publish(friday: string, n: number, pages: number, at = "2026-10-30T16:00:00.000Z") {
  const preview = join(dir, friday, "preview", String(n));
  mkdirSync(preview, { recursive: true });
  writeFileSync(
    join(dir, friday, "issue.json"),
    JSON.stringify({
      sources: [{ id: "bmoreart", label: "BmoreArt" }, { id: "baltimorebeat" }],
      happenings: [{ section: "one-weekend" }, { section: "one-weekend" }, { section: "multi-weekend" }, { section: "sold-out" }],
    }),
  );
  writeFileSync(join(preview, "preview.pdf"), `%PDF ${friday}`);
  for (let k = 1; k <= pages; k++) writeFileSync(join(preview, `page-${String(k).padStart(3, "0")}.jpg`), `page ${k} of ${friday}`);
  writeFileSync(
    join(preview, "meta.json"),
    JSON.stringify({ friday, n, at, docId: `doc-${friday}`, issueHash: "h", pages, images: 0, imagesDropped: 0, imageBytes: 0, published: { at, docUrl: "https://docs.google.com/document/d/d/edit", pdfUrl: `https://drive.google.com/file/d/pdf-${friday}/view` } }),
  );
}

/** A rasteriser that writes what pdftoppm -singlefile writes: `<base>.jpg`, 400 × 518; or fails for the PDFs told. */
function rasteriser(failFor: string[] = []) {
  const runs: string[][] = [];
  const run = async (_bin: string, args: string[]) => {
    runs.push(args);
    const pdf = args.at(-2)!;
    if (failFor.some((f) => pdf.includes(f))) throw new Error("Syntax Error: Couldn't read xref table");
    writeFileSync(`${args.at(-1)}.jpg`, jpeg(THUMB_WIDTH, 518));
  };
  return { run, runs };
}

const NAMES = { name: "bmoreTGIF.example.org" };

function siteDeps(over: Partial<SiteDeps> = {}) {
  const events: { level: string; type: string; msg: string }[] = [];
  const deps: SiteDeps = {
    dir,
    record: (event) => events.push(event),
    origin: () => "https://tgif.example.org",
    names: () => ({ name: "bmoreTGIF.example.org" }),
    archivePdfs: async () => [],
    pdftoppm: "pdftoppm",
    now: () => new Date("2026-10-30T17:00:00.000Z"),
    ...over,
  };
  return { deps, events };
}

/** A published issue as a make and a publish leave it, richer than publish()'s: cards, sources, icons, standing. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 1)]);
function publishedIssue(friday: string, over: { cards?: { page: number; id: string }[] | null; title?: string } = {}) {
  publish(friday, 1, 6);
  mkdirSync(join(dir, "icons"), { recursive: true });
  writeFileSync(join(dir, "icons", "bmoreart.png"), PNG);
  writeFileSync(
    join(dir, friday, "issue.json"),
    JSON.stringify({
      weekend: { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" },
      sources: [{ id: "bmoreart", label: "BmoreArt", url: "https://bmoreart.com/feed" }, { id: "baltimorebeat" }],
      happenings: [
        { id: "a", title: over.title ?? "Swing Night", section: "one-weekend", dayLabel: "Fri 8p", sources: ["bmoreart"], place: { mapsUrl: "https://maps.google.com/?cid=1" }, flags: ["x"], notes: ["y"], registryId: 7, image: { path: join(dir, friday, "images", "a.jpg") } },
        { id: "b", title: "A Run", section: "multi-weekend", dayLabel: "Sat-Sun 2p through Nov 15", sources: ["baltimorebeat"], starts: ["2026-11-07T14:00"] },
        { id: "c", title: "Gone", section: "sold-out", dayLabel: "whenever", sources: [] },
      ],
      excluded: [{ title: "left out" }],
      standing: [
        { title: "Trivia", venue: "Mobtown Ballroom", words: "weekly Fri 7p", links: ["http://plain.example/", "https://mobtown.example/trivia"], starts: ["2026-11-06T19:00"], lastSeen: "2026-11-05", from: "record" },
        { title: "Open Mic", venue: null, words: "", links: ["mailto:a@b.example"], starts: [], lastSeen: "2026-11-05", from: "collation" },
        { title: "  ", venue: "x", words: "y", links: [], starts: [] },
      ],
    }),
  );
  // The published preview: its issue as it is now, its cards' pages (pages 1–2 front and key, 3 and 5 and 6 sections).
  const meta = JSON.parse(readFileSync(join(dir, friday, "preview", "1", "meta.json"), "utf8"));
  writeFileSync(
    join(dir, friday, "preview", "1", "meta.json"),
    JSON.stringify({ ...meta, issueHash: issueHash(dir, friday), cards: over.cards === undefined ? [{ page: 4, id: "a" }, { page: 6, id: "b" }] : over.cards }),
  );
}
const MOBTOWN = { lat: 39.2846, lng: -76.6268 };
const PLACES = () => [{ address: "places:mobtown ballroom", matched_address: null, formatted_address: null, name: "Mobtown Ballroom", maps_url: "https://maps.google.com/?cid=1", lat: MOBTOWN.lat, lon: MOBTOWN.lng }];

describe("a published issue's own page (plan 5c7455f)", () => {
  it("is the issue's public subset: every card with its starts and coords, its pages with the card each prints, the sources with their icons, the standing with an https link", () => {
    publishedIssue("2026-11-06");
    const ready = webReady(dir, "2026-11-06");
    expect("meta" in ready).toBe(true);
    const issue = publicIssue(dir, "2026-11-06", (ready as { meta: never }).meta, PLACES);
    expect(issue).toEqual({
      friday: "2026-11-06",
      weekend: { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" },
      pdf: "https://drive.google.com/file/d/pdf-2026-11-06/view",
      pages: [1, 2, 3, 4, 5, 6].map((n) => ({ n, src: `pages/page-00${n}.jpg`, card: n === 4 ? "a" : n === 6 ? "b" : null })),
      cards: [
        { id: "a", title: "Swing Night", sources: ["bmoreart"], starts: ["2026-11-06T20:00"], coords: MOBTOWN },
        { id: "b", title: "A Run", sources: ["baltimorebeat"], starts: ["2026-11-07T14:00"], coords: null },
        { id: "c", title: "Gone", sources: [], starts: [], coords: null },
      ],
      sources: [
        { id: "bmoreart", label: "BmoreArt", icon: `data:image/png;base64,${PNG.toString("base64")}` },
        { id: "baltimorebeat", label: "baltimorebeat", icon: null },
      ],
      standing: [
        { title: "Trivia", place: "Mobtown Ballroom", repeat: "weekly Fri 7p", url: "https://mobtown.example/trivia", starts: ["2026-11-06T19:00"], coords: MOBTOWN },
        { title: "Open Mic", place: null, repeat: null, url: null, starts: [], coords: null },
      ],
    });
    // Nothing else of the issue: no paths, flags, notes, registry ids, excluded list.
    const text = JSON.stringify(issue);
    for (const kept of ["flags", "notes", "registryId", "excluded", "images/", dir]) expect(text).not.toContain(kept);
  });

  it("shows every page with no card when the preview has no cards, and refuses a local path", () => {
    publishedIssue("2026-11-06", { cards: null });
    const meta = (webReady(dir, "2026-11-06") as { meta: never }).meta;
    expect(publicIssue(dir, "2026-11-06", meta, PLACES).pages.every((page) => page.card === null)).toBe(true);
    // A field that names a file here, as the Drive payload's guard reads one.
    publishedIssue("2026-11-06", { title: join(dir, "2026-11-06", "images", "a.jpg") });
    expect(() => publicIssue(dir, "2026-11-06", (webReady(dir, "2026-11-06") as { meta: never }).meta, PLACES)).toThrow(/would hold a local path/);
  });

  it("is not ready until the issue is published to Drive, and again after it changes", () => {
    mkdirSync(join(dir, "2026-11-13"), { recursive: true });
    expect(webReady(dir, "2026-11-13")).toEqual({ missing: "the issue of 2026-11-13 is not published to Drive" });
    publishedIssue("2026-11-06");
    writeFileSync(join(dir, "2026-11-06", "issue.json"), "{}");
    expect(webReady(dir, "2026-11-06")).toEqual({ missing: "the issue of 2026-11-06 has changed since it was published; publish it to Drive again" });
    expect(() => writeIssueSite(dir, "2026-11-06", PLACES)).toThrow(/has changed since it was published/);
    expect(existsSync(join(siteDir(dir), "2026-11-06"))).toBe(false);
  });

  it("is written whole into site/<friday>/ with its pages, and the index names its page", async () => {
    publishedIssue("2026-11-06");
    // A folder from before is replaced whole.
    mkdirSync(join(siteDir(dir), "2026-11-06", "pages"), { recursive: true });
    writeFileSync(join(siteDir(dir), "2026-11-06", "pages", "page-099.jpg"), "stale");
    const { deps, events } = siteDeps({ run: rasteriser().run });
    const written = await createSite(deps).web("2026-11-06", PLACES);
    expect(written).toEqual({ pages: 6, cards: 3, cardPages: 2, standing: 2 });
    const folder = join(siteDir(dir), "2026-11-06");
    expect(readdirSync(join(folder, "pages")).sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `page-00${n}.jpg`));
    expect(readFileSync(join(folder, "pages", "page-004.jpg"), "utf8")).toBe("page 4 of 2026-11-06");
    expect(JSON.parse(readFileSync(join(folder, "issue.json"), "utf8")).cards).toHaveLength(3);
    expect(existsSync(`${folder}.part`)).toBe(false);
    const index = JSON.parse(readFileSync(join(siteDir(dir), "index.json"), "utf8")) as { issues: { friday: string; page?: string }[] };
    expect(index.issues.find((i) => i.friday === "2026-11-06")!.page).toBe("/2026-11-06");
    expect(index.issues.find((i) => i.friday === "2026-03-27")).not.toHaveProperty("page");
    // The site's routes serve its files, and nothing else under it.
    expect(siteFilePath(dir, "2026-11-06/issue.json")).toBe(join(folder, "issue.json"));
    expect(siteFilePath(dir, "2026-11-06/pages/page-004.jpg")).toBe(join(folder, "pages", "page-004.jpg"));
    expect(siteFilePath(dir, "2026-11-06/../pdfs.json")).toBeNull();
    expect(events).toEqual([]);
  });
});

describe("the index and the feed", () => {
  it("lists the archive and the published issues newest first, the published from their issue.json and preview", () => {
    publish("2026-10-30", 2, 3);
    writeFileSync(join(dir, "archive", "20260327.txt"), MODERN);
    mkdirSync(join(siteDir(dir), "thumbs"), { recursive: true });
    writeFileSync(join(siteDir(dir), "thumbs", "20260327.jpg"), jpeg(400, 517));
    writeFileSync(join(siteDir(dir), "pdfs.json"), JSON.stringify({ "2026-03-27": "https://drive.google.com/file/d/a/view" }));
    const index = buildIndex(dir, new Date("2026-10-30T17:00:00.000Z"), new Map(), NAMES);
    expect(index).toEqual({
      version: 1,
      updated: "2026-10-30T17:00:00.000Z",
      latest: "2026-10-30",
      issues: [
        {
          friday: "2026-10-30",
          name: "bmoreTGIF.example.org 20261030",
          from: "published",
          pdf: "https://drive.google.com/file/d/pdf-2026-10-30/view",
          thumb: null,
          pages: null,
          counts: { oneWeekend: 2, multiWeekend: 1, soldOut: 1, standing: null, upcoming: null },
          quote: null,
          sources: ["BmoreArt", "baltimorebeat"],
        },
        {
          friday: "2026-03-27",
          name: "bmoreTGIF.example.org 20260327",
          from: "archive",
          pdf: "https://drive.google.com/file/d/a/view",
          thumb: { src: "thumbs/20260327.jpg", width: 400, height: 517 },
          pages: null,
          counts: { oneWeekend: 3, multiWeekend: 1, soldOut: 0, standing: 2, upcoming: 1 },
          quote: null,
          sources: ["bmoreart", "thebaltimorebanner", "baltshowplace"],
        },
        expect.objectContaining({ friday: "2024-10-18", from: "archive", pdf: null, thumb: null }),
      ],
    });
  });

  it("carries a published issue's standing rows for the public page, in their order, and none without them (plan d0d3afa)", () => {
    publish("2026-11-06", 1, 1);
    publish("2026-10-30", 1, 1);
    const file = join(dir, "2026-11-06", "issue.json");
    const issue = JSON.parse(readFileSync(file, "utf8"));
    // The rows as issue.json keeps them (2026-11-06's, their words a stand-in's).
    issue.standing = [
      { title: "Swing Night", venue: "Mobtown Ballroom", words: "weekly Fri 8p", links: ["https://mobtownballroom.com/swing"], starts: ["2026-11-06T20:00"], lastSeen: "2026-11-05", from: "record" },
      { title: "Open Mic", venue: null, words: "weekly Sun", links: ["mailto:host@example.com", "http://openmic.example/"], starts: [], lastSeen: "2026-11-05", from: "collation" },
      { title: "  ", venue: "Nowhere", words: "never", links: [], starts: [], lastSeen: "2026-11-05", from: "collation" },
      { title: "Trivia", venue: " ", words: "", links: [], starts: [], lastSeen: "2026-11-05", from: "collation" },
    ];
    writeFileSync(file, JSON.stringify(issue));
    const index = buildIndex(dir, new Date("2026-11-06T17:00:00.000Z"), new Map(), NAMES);
    expect(index.issues.find((i) => i.friday === "2026-11-06")!.standing).toEqual([
      { title: "Swing Night", place: "Mobtown Ballroom", repeat: "weekly Fri 8p", url: "https://mobtownballroom.com/swing" },
      { title: "Open Mic", place: null, repeat: "weekly Sun", url: "http://openmic.example/" },
      { title: "Trivia", place: null, repeat: null, url: null },
    ]);
    expect("standing" in index.issues.find((i) => i.friday === "2026-10-30")!).toBe(false);
  });

  it("carries an issue the public folder has a PDF of and the archive no text for, from its PDF alone", () => {
    writeFileSync(join(dir, "archive", "quotes.json"), JSON.stringify({ "20241129": "A quote." }));
    mkdirSync(join(siteDir(dir), "thumbs"), { recursive: true });
    writeFileSync(join(siteDir(dir), "thumbs", "20241129.jpg"), jpeg(400, 518));
    writeFileSync(join(siteDir(dir), "pdfs.json"), JSON.stringify({ "2024-11-29": "https://drive.google.com/file/d/n/view" }));
    const index = buildIndex(dir, new Date(), new Map(), NAMES);
    expect(index.issues.map((i) => i.friday)).toEqual(["2026-03-27", "2024-11-29", "2024-10-18"]);
    expect(index.issues[1]).toEqual({
      friday: "2024-11-29",
      name: "bmoreTGIF.example.org 20241129",
      from: "archive",
      pdf: "https://drive.google.com/file/d/n/view",
      thumb: { src: "thumbs/20241129.jpg", width: 400, height: 518 },
      pages: null,
      counts: { oneWeekend: null, multiWeekend: null, soldOut: null, standing: null, upcoming: null },
      quote: "A quote.",
      sources: [],
    });
    expect(feedXml(index, "https://bmoretgif.example.org", undefined, NAMES.name).split("<entry>")[2]).toContain("<summary></summary>");
  });

  it("says an archive issue's sources by the block's labels where it knows the id, else as written (plan e166aeb)", () => {
    const labels = new Map([
      ["bmoreart", "BmoreArt"],
      ["thebaltimorebanner", "The Baltimore Banner"],
      ["baltimoreorg", "Visit Baltimore"],
      ["baltshowplace", "Balt Show Place"],
    ]);
    expect(["bmoreart", "thebaltimorebanner.com", "www.BmoreArt.com", "baltimore.org", "baltshowplace.tumblr.com", "meetup", "bmoreagenda.org"].map((s) => sourceLabel(s, labels))).toEqual([
      "BmoreArt",
      "The Baltimore Banner",
      "BmoreArt",
      "Visit Baltimore",
      "Balt Show Place",
      "meetup",
      "bmoreagenda.org",
    ]);
    // An issue naming one source twice, as id and as host, lists it once.
    writeFileSync(join(dir, "archive", "20260327.txt"), MODERN.replace("bmoreart, thebaltimorebanner,", "bmoreart, bmoreart.com, thebaltimorebanner,"));
    expect(buildIndex(dir, new Date(), labels).issues[0]!.sources).toEqual(["BmoreArt", "The Baltimore Banner", "Balt Show Place"]);
    expect(buildIndex(dir).issues[0]!.sources).toEqual(["bmoreart", "bmoreart.com", "thebaltimorebanner", "baltshowplace"]);
  });

  it("writes one Atom entry per issue: its name, its overview, its PDF the enclosure, escaped", () => {
    const index = buildIndex(dir, new Date("2026-10-30T17:00:00.000Z"), new Map(), NAMES);
    index.issues[0]!.pdf = "https://drive.google.com/file/d/a/view?x=1&y=2";
    const feed = feedXml(index, "https://bmoretgif.example.org", undefined, NAMES.name);
    expect(feed).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>\n<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);
    expect(feed).toContain("<id>tag:bmoretgif.example.org,2024:feed</id>");
    expect(feed).toContain('<link rel="self" type="application/atom+xml" href="https://bmoretgif.example.org/feed.xml"/>');
    expect(feed).toContain("  <updated>2026-03-27T12:00:00Z</updated>");
    const entries = feed.split("<entry>").slice(1);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toContain("<title>bmoreTGIF.example.org 20260327</title>");
    expect(entries[0]).toContain("<id>tag:bmoretgif.example.org,2024:20260327</id>");
    expect(entries[0]).toContain('<link rel="enclosure" type="application/pdf" href="https://drive.google.com/file/d/a/view?x=1&amp;y=2"/>');
    expect(entries[0]).toContain("<summary>3 one-weekend happenings, 1 multi-weekend, 0 sold out, 2 standing, 1 upcoming</summary>");
    // No PDF yet: no enclosure, and the site's own anchor as its link.
    expect(entries[1]).not.toContain("enclosure");
    expect(entries[1]).toContain('<link rel="alternate" href="https://bmoretgif.example.org/#20241018"/>');
  });

  it("takes the week's quote from quotes.json when it is there, by Friday, and ignores what is not a quote", () => {
    publish("2026-10-30", 1, 1);
    writeFileSync(join(dir, "archive", "quotes.json"), JSON.stringify({ "20260327": " Be here now. ", "20261030": "A published week's.", "20241018": "", "2024": "no Friday", "20241025": 7 }));
    expect(buildIndex(dir).issues.map((i) => [i.friday, i.quote])).toEqual([
      ["2026-10-30", "A published week's."],
      ["2026-03-27", "Be here now."],
      ["2024-10-18", null],
    ]);
    writeFileSync(join(dir, "archive", "quotes.json"), "not json");
    expect(buildIndex(dir).issues.every((i) => i.quote === null)).toBe(true);
  });

  it("writes no feed where no origin is set, names the join button's address in the index, and keeps the feed's ids where the origin moves (card OS1)", async () => {
    publishedIssue("2026-10-30");
    const join_ = "https://groups.google.com/g/example-tgif";
    const { deps } = siteDeps({ origin: () => "", names: () => ({ ...NAMES, join: join_ }), pdftoppm: "pdftoppm", run: rasteriser().run });
    await createSite(deps).published("2026-10-30");
    expect(existsSync(join(siteDir(dir), "feed.xml"))).toBe(false);
    const index = JSON.parse(readFileSync(join(siteDir(dir), "index.json"), "utf8"));
    expect(index.join).toBe(join_);
    for (const origin of ["https://old.example.net", "https://new.example.net"]) {
      expect(feedXml(index, origin, undefined, "Tgif.Example.org")).toContain("<id>tag:tgif.example.org,2024:feed</id>");
    }
    expect(feedXml(index, "https://new.example.net", undefined, "bmoreTGIF")).toContain("<id>tag:new.example.net,2024:feed</id>");
  });

  it("takes the site's names from the block, and has none of anybody's built in", () => {
    const site = (block: Record<string, unknown>) => parseConfig(configYaml((doc: any) => (doc.bmoretgif = block))).bmoretgif!.site;
    expect(site({})).toEqual({ name: "bmoreTGIF" });
    const set = { origin: "https://tgif.example.org/", name: "bmoreTGIF.example.org", subscribe: "https://subscribe.example.org", join: "https://groups.google.com/g/example-tgif" };
    expect(site({ site: set })).toEqual({ ...set, origin: "https://tgif.example.org" });
    for (const bad of [{ name: "a/b" }, { join: "http://groups.example.org" }, { subscribe: "mailto:x@example.org" }]) expect(() => site({ site: bad }), JSON.stringify(bad)).toThrow();
    for (const origin of ["http://tgif.example.org", "https://tgif.example.org/tgif", "tgif.example.org"]) expect(() => site({ site: { origin } }), origin).toThrow();
  });

  it("writes the feed against the configured origin, and the index with the block's labels", async () => {
    const { deps } = siteDeps({ run: rasteriser().run, labels: () => new Map([["bmoreart", "BmoreArt"]]) });
    await createSite(deps).backfill();
    expect(JSON.parse(readFileSync(join(siteDir(dir), "index.json"), "utf8")).issues[0].sources).toEqual(["BmoreArt", "thebaltimorebanner", "baltshowplace"]);
    const feed = readFileSync(join(siteDir(dir), "feed.xml"), "utf8");
    expect(feed).toContain('<link rel="self" type="application/atom+xml" href="https://tgif.example.org/feed.xml"/>');
    expect(feed).toContain('<link rel="alternate" href="https://tgif.example.org/#20260327"/>');
  });

  it("answers only the site's own files", () => {
    mkdirSync(join(siteDir(dir), "thumbs"), { recursive: true });
    writeFileSync(join(siteDir(dir), "thumbs", "20260327.jpg"), "x");
    writeFileSync(join(siteDir(dir), "pdfs.json"), "{}");
    expect(siteFilePath(dir, "thumbs/20260327.jpg")).toBe(join(siteDir(dir), "thumbs", "20260327.jpg"));
    for (const path of ["thumbs/20260320.jpg", "pdfs.json", "../archive/20260327.txt", "thumbs/../pdfs.json", "/etc/passwd", "tmp/20260327.pdf"]) expect(siteFilePath(dir, path), path).toBeNull();
  });
});

describe("a publish, and the backfill", () => {
  it("after a publish: its thumbnail from its preview's PDF, its pages, no older issue's pages, then the index and feed", async () => {
    publish("2026-10-23", 1, 2, "2026-10-23T15:00:00.000Z");
    const r = rasteriser();
    const { deps, events } = siteDeps({ run: r.run });
    const site = createSite(deps);
    await site.published("2026-10-23");
    expect(readdirSync(join(siteDir(dir), "pages"))).toEqual(["20261023"]);

    publish("2026-10-30", 3, 3);
    await site.published("2026-10-30");
    expect(r.runs.map((args) => args.at(-2))).toEqual([join(dir, "2026-10-23", "preview", "1", "preview.pdf"), join(dir, "2026-10-30", "preview", "3", "preview.pdf")]);
    expect(r.runs[0]!.slice(0, 11)).toEqual(["-jpeg", "-jpegopt", "quality=80", "-f", "1", "-l", "1", "-singlefile", "-scale-to-x", "400", "-scale-to-y"]);
    expect(readdirSync(join(siteDir(dir), "pages"))).toEqual(["20261030"]);
    expect(readFileSync(join(siteDir(dir), "pages", "20261030", "page-003.jpg"), "utf8")).toBe("page 3 of 2026-10-30");
    const index = JSON.parse(readFileSync(join(siteDir(dir), "index.json"), "utf8"));
    expect(index.latest).toBe("2026-10-30");
    expect(index.issues[0]).toMatchObject({ thumb: { src: "thumbs/20261030.jpg", width: 400, height: 518 }, pages: ["pages/20261030/page-001.jpg", "pages/20261030/page-002.jpg", "pages/20261030/page-003.jpg"] });
    expect(index.issues[1]).toMatchObject({ friday: "2026-10-23", pages: null });
    expect(readFileSync(join(siteDir(dir), "feed.xml"), "utf8")).toContain("<updated>2026-10-30T16:00:00.000Z</updated>");
    expect(events.map((e) => [e.level, e.type, e.msg])).toEqual([
      ["info", "bmoretgif.site_written", "2026-10-23 published: 3 issue(s), 1 thumbnail(s), 2 page(s) of the latest (2026-10-23)"],
      ["info", "bmoretgif.site_written", "2026-10-30 published: 4 issue(s), 2 thumbnail(s), 3 page(s) of the latest (2026-10-30)"],
    ]);
    expect(readdirSync(siteDir(dir)).filter((name) => name.endsWith(".part"))).toEqual([]);
  });

  it("never throws after a publish: a failure is a warn event", async () => {
    publish("2026-10-30", 1, 1);
    const { deps, events } = siteDeps({ run: rasteriser(["2026-10-30"]).run });
    await createSite(deps).published("2026-10-30");
    expect(events).toEqual([{ level: "warn", type: "bmoretgif.failed", msg: "2026-10-30 (public site): Syntax Error: Couldn't read xref table" }]);
  });

  it("draws only the PDFs without a thumbnail, keeps every listed link, counts a failure and goes on, and leaves no PDF behind", async () => {
    mkdirSync(join(siteDir(dir), "thumbs"), { recursive: true });
    writeFileSync(join(siteDir(dir), "thumbs", "20260327.jpg"), jpeg(400, 517));
    const listed: ArchivePdf[] = [
      { friday: "2026-03-27", id: "a", link: "https://drive.google.com/file/d/a/view" },
      { friday: "2024-10-18", id: "b", link: "https://drive.google.com/file/d/b/view" },
      { friday: "2024-10-25", id: "c", link: "https://drive.google.com/file/d/c/view" },
    ];
    const asked: string[] = [];
    const r = rasteriser(["20241025"]);
    const { deps, events } = siteDeps({
      run: r.run,
      archivePdfs: async (wanted, take) => {
        for (const pdf of listed) {
          if (!wanted(pdf)) continue;
          asked.push(pdf.id);
          await take(pdf, Buffer.from(`%PDF ${pdf.id}`));
        }
        return listed;
      },
    });
    const site = createSite(deps);
    const outcome = await site.backfill();
    expect(asked).toEqual(["b", "c"]);
    expect(outcome).toEqual({ issues: 3, thumbs: 2, pages: 0, latest: "2026-03-27", listed: 3, drawn: 1, failed: 1, firstFailure: "2024-10-25: Syntax Error: Couldn't read xref table" });
    expect(JSON.parse(readFileSync(join(siteDir(dir), "pdfs.json"), "utf8"))).toEqual({
      "2026-03-27": "https://drive.google.com/file/d/a/view",
      "2024-10-18": "https://drive.google.com/file/d/b/view",
      "2024-10-25": "https://drive.google.com/file/d/c/view",
    });
    expect(existsSync(join(siteDir(dir), "tmp"))).toBe(false);
    expect(site.index().issues.map((i: { friday: string; pdf: string | null }) => [i.friday, i.pdf])).toEqual([
      ["2026-03-27", "https://drive.google.com/file/d/a/view"],
      ["2024-10-25", "https://drive.google.com/file/d/c/view"],
      ["2024-10-18", "https://drive.google.com/file/d/b/view"],
    ]);
    expect(events.map((e) => [e.level, e.msg])).toEqual([
      ["warn", "backfill: 3 issue(s), 2 thumbnail(s), 0 page(s) of the latest (2026-03-27); 3 PDF(s) listed, 1 drawn, 1 failed (first: 2024-10-25: Syntax Error: Couldn't read xref table)"],
    ]);
  });

  it("holds a publish until the backfill is done", async () => {
    publish("2026-10-30", 1, 1);
    let release!: () => void;
    const order: string[] = [];
    const { deps } = siteDeps({
      run: rasteriser().run,
      archivePdfs: async () => {
        await new Promise<void>((resolve) => (release = resolve));
        order.push("backfill listed");
        return [];
      },
      record: (event) => order.push(event.msg.split(":")[0]!),
    });
    const site = createSite(deps);
    const backfill = site.backfill();
    const published = site.published("2026-10-30");
    expect(site.busy).toBe(true);
    await vi.waitFor(() => expect(release).toBeDefined());
    release();
    await Promise.all([backfill, published]);
    expect(order).toEqual(["backfill listed", "backfill", "2026-10-30 published"]);
    expect(site.busy).toBe(false);
  });

  it.runIf(existsSync(pdftoppmBin()))("draws a real PDF's first page 400 px wide with poppler", async () => {
    writeFileSync(join(dir, "t.pdf"), blankPdf(3));
    await drawThumb({ dir }, join(dir, "t.pdf"), "2026-03-27");
    const thumbs = readdirSync(join(siteDir(dir), "thumbs"));
    expect(thumbs).toEqual(["20260327.jpg"]);
    expect(buildIndex(dir).issues[0]!.thumb).toEqual({ src: "thumbs/20260327.jpg", width: 400, height: 518 });
  });
});

describe("the public folder's PDFs from Drive", () => {
  it("knows an archive PDF by its name, and nothing else", () => {
    expect(fridayOfPdf("bmoreTGIF.example.org", "bmoreTGIF.example.org 20260327.pdf")).toBe("2026-03-27");
    expect(fridayOfPdf("bmoreTGIF.example.org", "bmoretgif.example.org 20241018.pdf")).toBe("2024-10-18");
    for (const name of ["bmoreTGIF.example.org 20261023", "bmoreTGIF.example.org 20261023 (preview).pdf", "notes.pdf"]) expect(fridayOfPdf("bmoreTGIF.example.org", name), name).toBeNull();
  });

  it("lists the subfolder once and downloads only the wanted ones, each handed over before the next", async () => {
    const calls: string[] = [];
    const files: DriveFile[] = [
      { id: "p1", name: "bmoreTGIF.example.org 20260327.pdf", webViewLink: "https://drive.google.com/file/d/p1/view" },
      { id: "p2", name: "bmoreTGIF.example.org 20260320.pdf" },
      { id: "x", name: "a scan.pdf" },
    ];
    const api = {
      driveGet: async (id: string) => ({ id }),
      driveFind: async () => [],
      driveList: async (query: string) => (calls.push(`list ${query}`), files),
      driveDownload: async (id: string) => (calls.push(`download ${id}`), Buffer.from(id)),
    } as unknown as GoogleApi;
    const store = new Store(":memory:");
    store.setBmoretgifDriveFolder("Weekend picks", "curates");
    store.setBmoretgifDriveFolder("Weekend picks/bmoreTGIF.example.org", "pdfs");
    const gog = join(dir, "gog");
    writeFileSync(gog, `#!/bin/sh\nout=""; while [ $# -gt 0 ]; do if [ "$1" = "--out" ]; then out="$2"; fi; shift; done; printf '{"refresh_token":"fixture-refresh"}' > "$out"\n`, { mode: 0o755 });
    mkdirSync(join(dir, "gogcli"));
    writeFileSync(join(dir, "gogcli", "credentials.json"), JSON.stringify({ client_id: "fixture-client", client_secret: "fixture-xxxxet" }));
    const config = configYaml((doc: any) => (doc.bmoretgif = { folder: "Weekend picks", site: { name: "bmoreTGIF.example.org" }, google: { account: "operator@example.com", gog_bin: gog, config_dir: join(dir, "gogcli") } }));
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, config);
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const taken: string[] = [];
    const pdfs = await archivePdfs(
      { config: () => configStore.current.config, store, api: () => api },
      (pdf) => pdf.friday === "2026-03-20",
      async (pdf, bytes) => void taken.push(`${pdf.friday} ${bytes.toString()}`),
    );
    expect(pdfs).toEqual([
      { friday: "2026-03-27", id: "p1", link: "https://drive.google.com/file/d/p1/view" },
      { friday: "2026-03-20", id: "p2", link: "https://drive.google.com/file/d/p2/view" },
    ]);
    expect(calls).toEqual(["list 'pdfs' in parents and mimeType = 'application/pdf' and trashed = false", "download p2"]);
    expect(taken).toEqual(["2026-03-20 p2"]);
    store.close();
  });
});

describe("the routes", () => {
  const TOKEN = "test-token-examplevvvvvvvvvvvvvvvvv";
  const bearer = { authorization: `Bearer ${TOKEN}` };

  it("answers the index, the site's files and nothing else; a backfill is started once at a time, and a publish writes the site", async () => {
    const store = new Store(":memory:");
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: false, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, now: () => new Date("2026-10-28T12:00:00-04:00"), assemble: async () => ({ counts: {} }) });
    let release!: () => void;
    const { deps } = siteDeps({
      run: rasteriser().run,
      record: (event) => registry.record(event),
      archivePdfs: async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return [];
      },
    });
    const site = createSite(deps);
    store.finishBmoretgifRun(store.startBmoretgifRun("2026-10-30", "assemble"), { state: "ok", counts: {} });
    // Assembled, not yet published: its issue, and no preview.
    mkdirSync(join(dir, "2026-10-30"));
    writeFileSync(join(dir, "2026-10-30", "issue.json"), JSON.stringify({ happenings: [] }));
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: {
        registry,
        runner,
        schedule,
        dir,
        site,
        publish: async (friday: string) => {
          publish(friday, 1, 2);
          return { docUrl: "https://docs.google.com/document/d/d/edit", pdfUrl: `https://drive.google.com/file/d/pdf-${friday}/view`, images: 0, imagesDropped: 0, imageBytes: 0 };
        },
      },
    });
    await app.ready();
    try {
      const get = (url: string) => app.inject({ method: "GET", url, headers: bearer });
      // Nothing written yet: the index built from the files.
      const before = await get("/api/bmoretgif/archive");
      expect([before.statusCode, before.json().issues.map((i: { friday: string }) => i.friday)]).toEqual([200, ["2026-03-27", "2024-10-18"]]);
      expect((await get("/api/bmoretgif/archive/feed.xml")).statusCode).toBe(404);

      const started = await app.inject({ method: "POST", url: "/api/bmoretgif/archive/backfill", headers: bearer });
      expect([started.statusCode, started.json()]).toEqual([202, { started: true }]);
      expect((await app.inject({ method: "POST", url: "/api/bmoretgif/archive/backfill", headers: bearer })).json()).toMatchObject({ error: "busy" });
      await vi.waitFor(() => expect(release).toBeDefined());
      release();
      await vi.waitFor(() => expect(site.busy).toBe(false));
      const feed = await get("/api/bmoretgif/archive/feed.xml");
      expect([feed.statusCode, feed.headers["content-type"]]).toEqual([200, "application/atom+xml"]);

      expect((await app.inject({ method: "POST", url: "/api/bmoretgif/publish", headers: bearer, payload: { friday: "2026-10-30" } })).statusCode).toBe(200);
      await vi.waitFor(() => expect(store.recentEvents(10).some((e) => e.type === "bmoretgif.site_written" && e.msg.startsWith("2026-10-30 published"))).toBe(true));
      const index = (await get("/api/bmoretgif/archive")).json();
      expect([index.latest, index.issues[0].pages]).toEqual(["2026-10-30", ["pages/20261030/page-001.jpg", "pages/20261030/page-002.jpg"]]);
      const thumb = await get("/api/bmoretgif/archive/thumbs/20261030.jpg");
      expect([thumb.statusCode, thumb.headers["content-type"]]).toEqual([200, "image/jpeg"]);
      const page = await get("/api/bmoretgif/archive/pages/20261030/page-002.jpg");
      expect(page.body).toBe("page 2 of 2026-10-30");
      for (const path of ["pdfs.json", "..%2Farchive%2F20260327.txt", "thumbs/..%2F..%2Farchive%2F20260327.txt", "seed"]) expect((await get(`/api/bmoretgif/archive/${path}`)).statusCode, path).toBe(404);
      expect((await app.inject({ method: "GET", url: "/api/bmoretgif/archive" })).statusCode).toBe(401);
    } finally {
      await app.close();
      store.close();
    }
  });
});
