/**
 * M40 piece 3: the weekend's listings collated into issue.json, with the
 * reading path, the asset route, the re-encoder and the model all fakes. What
 * is pinned is collation itself:
 *
 * - only one-weekend listings; the same happening from two curators merged;
 * - the primary found off the curators' sites and off a signed-in profile's
 *   domain, by a page that names it, and the curators kept as secondaries;
 * - pictures from the bytes their page's tab loaded (the primary read's, a
 *   capture's saved), else fetched through the asset route; measured, the
 *   small and the strip left out, the primary's first, shown to the model as
 *   thumbnails, the pick saved as a JPEG under the weekend's folder;
 * - a blurb that copies its source asked again, with the reason; one that
 *   opens with a stock phrase asked again, and kept if the second is no better;
 * - a calendar's happening never names the calendar's embed as its page;
 * - the issue's shape, ids, labels, map links and sources, in start order.
 */
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { imageSize } from "../src/bmoretgif/image-size.ts";
import { PICKS_SOURCE } from "../src/bmoretgif/capture.ts";
import { blankIcon, likenessOf, readPng, writePng } from "../src/bmoretgif/icon-pixels.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blankSketch, heldPeople, MAX_TRAILER_SEARCHES, plainLine, cleanedLink, headlinerOf, onListingPath, slugNames, needsSearch, SEARCH_FIRST_WORDS, searchAhead, webAnswer, listedPage, LIST_ENTRIES, mainLinkFirst, MATERIAL_LINKS, browseOwnPagePrompt, BROWSE_OWN_PAGE_CAP, BROWSE_OWN_PAGE_SCHEMA, citedDomain, happeningBlock, clockCarried, statedOn, teaserAlt, withLocality, withoutTracking, blurbPrompt, carriedSources, descriptionPrompt, mapLabel, creditUrlOf, generalPage, listedLines, ownPageRead, performerPageRead, performerPrompt, youTubeId, ownPagePrompt, DRAWING_TRIES, citedStarts, ownPageVerdict, tallied, collate, finishPictures, registryIdsOnto, drawingPrompt, heightForDescription, mergeStanding, namesHappening, rowOne, streetOf, validBox, validLook, venueHomepage, wholeSentences, within, type Ask, type CollateInput } from "../src/bmoretgif/collate.ts";
import { priceProblem, withoutPrices } from "../src/bmoretgif/issue.ts";
import { judgedRepeat } from "../src/bmoretgif/standing.ts";
import { cardBudget, fitAtPrint, IMAGE_MIN_HEIGHT_RATIO } from "../src/bmoretgif/card.ts";
import type { Crop } from "../src/bmoretgif/reencode.ts";
import type { PosterWords } from "../src/bmoretgif/poster.ts";
import { materialHash, rewriteIssue } from "../src/bmoretgif/edits.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import { draftFiles, promoteMake } from "../src/bmoretgif/assemble.ts";
import type { ListingsFile, Listing } from "../src/bmoretgif/listings.ts";
import { onUgcHost, type BmoretgifSource } from "../src/bmoretgif/sources.ts";
import type { TgifExtracted } from "../src/bmoretgif/extract.ts";
import { type BmoretgifHappening, type BmoretgifListing, type BmoretgifPreference, Store } from "../src/store/index.ts";
import { absent, held } from "./docs-here.ts";

const WEEKEND = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };

/** A PNG's first 24 bytes are enough for its size. */
function pngHeader(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/**
 * A grounded answer naming an address, with that address among its sources as a real search's is (run 16: an address
 * alone gets no supports, its page among the sources); an own page's answer cited by nothing is a guessed domain
 * (fa47d4e), refused as "uncited".
 */
const sourced = <T extends { text: string; sources?: unknown[] }>(answer: T): T => {
  const url = /https?:\/\/[^\s<>"')\]]+/.exec(answer.text)?.[0];
  return url && !(answer.sources ?? []).length ? { ...answer, sources: [{ uri: url, url, title: null }] } : answer;
};

const source = (id: string, url: string, profile = "anon"): BmoretgifSource => ({ id, label: id, profile, url, kind: "page" });
const listing = (over: Partial<Listing>): Listing => ({ title: "", start: "2026-10-23", end: null, venue: null, address: null, primaryUrls: [], images: [], sourceText: "", oneWeekend: true, ...over });
const file = (src: string, listings: Listing[]): ListingsFile => ({ source: src, kind: "page", extractedAt: "x", model: "m", usage: null, listings, dropped: { outsideWeekend: 0, badDate: 0, unknownNumbers: 0, sourceTextReplaced: 0 } });
const img = (n: number, src: string) => ({ n, src, alt: "", width: 400, height: 300 });

const BMOREART = source("bmoreart", "https://bmoreart.test/events");
const FISHBOWL = source("fishbowl", "https://fishbowl.test/weekend");
const BANNER = source("banner", "https://www.thebanner.test/things-to-do", "baltimorebanner");

const OPENING_TEXT = "Join us Friday night for the opening of a new show of large-scale prints by six Baltimore artists, with live music.";
const inputs: CollateInput[] = [
  {
    source: BMOREART,
    state: "ok",
    listings: file("bmoreart", [
      listing({
        title: "Opening Night at the Gallery",
        start: "2026-10-23T19:00",
        venue: "The Gallery Twelve",
        address: "12 Main St, Baltimore",
        primaryUrls: [
          { n: 1, url: "https://bmoreart.test/e/opening" },
          { n: 2, url: "https://gallery.test/opening" },
        ],
        images: [img(1, "https://bmoreart.test/curator.png")],
        sourceText: OPENING_TEXT,
      }),
      // An all-month exhibition overlaps the weekend but is not one-weekend: not in this section.
      listing({ title: "All-month show", start: "2026-10-01", end: "2026-11-30", oneWeekend: false }),
    ]),
  },
  {
    source: FISHBOWL,
    state: "ok",
    listings: file("fishbowl", [
      listing({ title: "Gallery opening", start: "2026-10-23T19:00", primaryUrls: [{ n: 4, url: "https://gallery.test/opening" }], images: [img(2, "https://fishbowl.test/thumb.png")], sourceText: "Prints by six local artists open Friday." }),
    ]),
  },
  {
    source: BANNER,
    state: "ok",
    listings: file("banner", [
      // Its first link is on a signed-in profile's domain that is no curator's: a secondary by definition, never read as a primary.
      listing({ title: "Harbor history walk", start: "2026-10-24T10:00", venue: "Fells Point pier", primaryUrls: [{ n: 8, url: "https://www.nytimes.test/harbor-walk" }, { n: 9, url: "https://www.thebanner.test/walk" }], sourceText: "A walk through the harbor's history." }),
      listing({ title: "Harbor history walk", start: "2026-10-25T10:00", venue: "Fells Point Pier", primaryUrls: [{ n: 9, url: "https://www.thebanner.test/walk" }], sourceText: "A walk through the harbor's history." }),
    ]),
  },
  { source: source("indivisible", "https://calendar.google.com/calendar/embed?src=x"), state: "failed", listings: null },
];

const registry = {
  profile: (id: string) => ({ id, enabled: true, class: id === "anon" ? "anon" : "subs", domains: id === "anon" ? [] : ["thebanner.test"] }),
  allProfiles: () => [
    { id: "anon", class: "anon", domains: [] },
    { id: "baltimorebanner", class: "subs", domains: ["thebanner.test"] },
    { id: "nytimes", class: "subs", domains: ["nytimes.test"] },
  ],
  supervisor: () => null,
} as never;

const GALLERY_PAGE: TgifExtracted = {
  title: "Opening night — The Gallery",
  finalUrl: "https://gallery.test/opening",
  text: "⟦img 1⟧ Opening Night: new prints by six artists. Doors at 7. ⟦img 2⟧ ⟦img 3⟧",
  links: [],
  images: [img(1, "https://gallery.test/poster.png"), img(2, "https://gallery.test/icon.png"), img(3, "https://gallery.test/strip.png")],
};

let dir: string;
let files: BmoretgifFiles;
let reads: string[];
let fetched: { profile: string; src: string }[];
/** The curators' icons asked for (0860600), apart from the pictures. */
let iconsAsked: { profile: string; src: string }[];
/** An icon each favicon address answers with; none answers otherwise. */
let FAVICONS: Record<string, Buffer>;
let asked: { schema: string; images: number; user: string }[];

const SIZES: Record<string, [number, number]> = {
  "https://gallery.test/poster.png": [1200, 900],
  "https://gallery.test/icon.png": [64, 64],
  "https://gallery.test/strip.png": [1600, 200],
  "https://bmoreart.test/curator.png": [800, 600],
  "https://fishbowl.test/thumb.png": [640, 480],
};

function deps(ask: Ask) {
  return {
    registry,
    files,
    ask,
    // These fakes answer one call differently from run to run; the kept answers are tested on their own.
    remember: false,
    // Never the network from a test: a grounding redirect leads nowhere unless a test says where.
    locate: async () => null,
    now: () => new Date("2026-10-23T08:30:00Z"),
    read: (async (_r: unknown, profile: string, url: string) => {
      reads.push(`${profile} ${url}`);
      return url === "https://gallery.test/opening" ? { ok: true, finalUrl: url, title: GALLERY_PAGE.title, warnings: [], extracted: GALLERY_PAGE } : { ok: false, error: { code: "upstream", message: "nope" } };
    }) as never,
    fetchAsset: (async (_r: unknown, profile: { id: string }, src: string) => {
      if (src.endsWith("/favicon.ico")) {
        iconsAsked.push({ profile: profile.id, src });
        return FAVICONS[src] ? { kind: "asset", body: FAVICONS[src], contentType: "image/x-icon" } : { kind: "refused", reason: "no", status: 404 };
      }
      fetched.push({ profile: profile.id, src });
      const size = SIZES[src];
      return size ? { kind: "asset", body: pngHeader(...size), contentType: "image/png" } : { kind: "refused", reason: "no", status: 403 };
    }) as never,
    reencode: async (bytes: Buffer, _type: string, maxSide: number, _quality?: number, _crop?: unknown, as?: string) =>
      as === "image/png" ? { base64: Buffer.from(`png ${maxSide} ${bytes.toString("latin1")}`).toString("base64"), width: maxSide, height: maxSide } : { base64: Buffer.from(`jpeg ${maxSide} ${bytes.readUInt32BE(16)}`).toString("base64"), width: Math.min(maxSide, bytes.readUInt32BE(16)), height: 1 },
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-collate-"));
  files = new BmoretgifFiles(dir);
  reads = [];
  fetched = [];
  iconsAsked = [];
  FAVICONS = {};
  asked = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The model: the two openings as one, the two walks as one; the poster; a copied blurb first, then its own words. */
/** The check pass's answer (e47f47f): every verdict ok, nothing to fix. */
const CHECKED_OK = {
  place: { verdict: "ok", venue: null, reason: "its venue" },
  times: { verdict: "ok", start: null, quote: null, reason: "as listed" },
  primary: { verdict: "ok", link: null, reason: "its own page" },
  picture: { verdict: "ok", candidate: null, reason: "its poster" },
  description: { verdict: "ok", reason: "as the sources say" },
  duplicate: { same: "distinct", of: null, reason: "none" },
};
const isCheck = (schema: object) => JSON.stringify(schema).includes('"duplicate"');

const model: Ask = async (call) => {
  if (isCheck(call.schema)) return asked.push({ schema: "check", images: call.images?.length ?? 0, user: call.user }), CHECKED_OK;
  const schema = JSON.stringify(call.schema).includes('"groups"') ? "groups" : JSON.stringify(call.schema).includes('"choice"') ? "image" : JSON.stringify(call.schema).includes('"redundant"') ? "look" : JSON.stringify(call.schema).includes('"description":{"type"') ? "describe" : "blurb";
  asked.push({ schema, images: call.images?.length ?? 0, user: call.user });
  if (schema === "groups") return { groups: [{ ids: ["banner:0", "banner:1"], reason: "one walk on two days" }], standing: [] };
  if (schema === "image") return { choice: 1 };
  // The chosen picture's text: none redundant, nothing to crop.
  if (schema === "look") return { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 } };
  // The description against its card's page (c7e5d83), in the same words.
  if (schema === "describe") return { description: "Six local printmakers open a big new show, with a band to go with it." };
  if (call.user.includes("Opening") && !call.user.includes("not acceptable")) return { blurb: "Come for the opening of a new show of large-scale prints by six Baltimore artists, with live music." };
  return { blurb: "Six local printmakers open a big new show, with a band to go with it." };
};

describe("the issue, collated", () => {
  it("merges, finds the primaries, picks and saves the pictures, writes the blurbs, and orders by start", async () => {
    const { issue, counts } = await collate(deps(model), WEEKEND, inputs);
    expect(files.readIssue(WEEKEND.fri)).toEqual(issue);
    expect(issue.weekend).toEqual(WEEKEND);
    expect(issue.assembledAt).toBe("2026-10-23T08:30:00.000Z");
    expect(issue.sources).toEqual([
      { id: "bmoreart", label: "bmoreart", url: "https://bmoreart.test/events", state: "ok" },
      { id: "fishbowl", label: "fishbowl", url: "https://fishbowl.test/weekend", state: "ok" },
      { id: "banner", label: "banner", url: "https://www.thebanner.test/things-to-do", state: "ok" },
      { id: "indivisible", label: "indivisible", url: "https://calendar.google.com/calendar/embed?src=x", state: "failed" },
    ]);
    expect(counts).toEqual({
      // The all-month show is in the pool now, and left out as an exhibition that opened before the weekend.
      listings: 5,
      happenings: 2,
      primaries: 1,
      primaryReads: 1,
      primariesPaced: 0,
      // The walk has no picture to be had and no image model here: its sketch made here (316f530).
      images: 2,
      // The icon and the strip; the two curators' pictures were shown and not chosen.
      picturesRefused: 0,
      picturesSmall: 1,
      picturesStrip: 1,
      picturesUndecoded: 0,
      picturesDecodedByChrome: 0,
      picturesThumbFailed: 0,
      picturesUndecodedFormats: "",
      picturesTeaser: 0,
      outputsReused: 0,
      outputsKept: 0,
      outputsPruned: 0,
      drawingsDeferred: 0,
      drawingsRetried: 0,
      sketchesMadeHere: 1,
      picturesPostered: 0,
      postersRemade: 0,
      drawingsFallback: "unwired 1",
      picturesGatheredSponsor: 0,
      picturesGatheredPage: 0,
      picturesGatheredSearch: 0,
      listingsCarried: 0,
      highlightsSyndicated: 0,
      listingsCarriedByClock: 0,
      listingsCarriedByClockTitles: "",
      // The walk's only link off a signed-in site is its curator's listing: no main link now (f77a7c1).
      mainLinksFromVenueSite: 0,
      mainLinksNone: 1,
      primaryReadsFromSearch: 0,
      listBlocksFromSearch: 0,
      browseCalls: 0,
      browseFound: 0,
      browseRedescribed: 0,
      browsePicturesChosen: 0,
      descriptionsRewritten: 0,
      picturesChosenAgain: 0,
      browseFailed: 0,
      browseRefused: "",
      browseSteps: 0,
      browseDevices: "",
      browseTokens: { cacheRead: 0, cacheCreation: 0, output: 0 },
      searchCalls: 0,
      searchFound: 0,
      searchFailed: 0,
      searchDeclined: 0,
      searchTokens: { cacheRead: 0, cacheCreation: 0, output: 0 },
      // Its check calls every main link its own: no card flagged no-own-page, none skipped.
      browseSkipped: "",
      venueSiteReads: 0,
      venueListReads: 0,
      ownFromVenueBlock: 0,
      rowPageReads: 0,
      ownFromRow: 0,
      rowPagesRefused: "",
      rowPagesKept: 0,
      spansCutToStatedDay: 0,
      doorsShown: 0,
      sponsorPictureReads: 0,
      sponsorListReads: 0,
      ownFromSponsorList: 0,
      sponsorLogosRefused: 0,
      pictureSearches: 0,
      pictureSearchReads: 0,
      pictureSearchesRefused: "",
      pictureSearchRedirects: 0,
      pictureSearchSourceReads: 0,
      performerSearches: 0,
      performerSearchReads: 0,
      performerSearchesRefused: "",
      performerSearchRedirects: 0,
      performerSearchSourceReads: 0,
      picturesFromPerformer: 0,
      picturesFromTrailer: 0,
      picturesFromCheckPage: 0,
      venuePagesRead: 0,
      standingHistoryByVenue: 0,
      standingFromVenuePage: 0,
      // No page kept its pictures here: every one fetched by address.
      picturesFromPage: 0,
      picturesFetched: 5,
      multiWeekend: 0,
      notCurated: 0,
      excludedExhibition: 1,
      excludedEarlyFriday: 0,
      exhibitionsFromSpan: 0,
      exhibitionEvents: 0,
      exhibitionSitesRead: 0,
      // The openings by their one event page; the walk's two days judged as one block.
      mergedByUrl: 1,
      blocks: 1,
      blockCalls: 1,
      blocksFailed: 0,
      blocksAgain: 0,
      mergedAgain: 0,
      apartAgain: 0,
      excludedStanding: 0,
      pageRepeats: 0,
      standingFromPage: 0,
      standingFromCalendar: 0,
      standingCalls: 0,
      standingFailed: 0,
      standingFromWords: 0,
      standingFromHistory: 0,
      standingFromRecord: 0,
      recordRowsSighted: 0,
      standingFromRow: 0,
      standingSection: 0,
      standingOutsideCity: 0,
      standingUnplaced: 0,
      standingOutsideCityTitles: "",
      standingUnplacedTitles: "",
      standingShown: 0,
      ownPageListReads: 0,
      ownFromList: 0,
      standingFromSchedule: 0,
      standingLate: 0,
      excludedNothingToAttend: 0,
      citedPageReads: 0,
      ownFromCitedPage: 0,
      citedOffSponsor: 0,
      citedPagesRefused: 0,
      ownPagesRefused: 0,
      descriptionsThinFromCurator: 0,
      soldOut: 0,
      ticketReads: 0,
      ticketsPaced: 0,
      primariesFromSponsorSite: 0,
      primariesListedOwn: 0,
      primariesFromPlatform: 0,
      ticketHopsRefused: 0,
      readsChallenged: 0,
      readsStoppedByChallenge: 0,
      readsClaimedElsewhere: 0,
      primariesUnread: 0,
      hostsStopped: 0,
      readsStoppedByHost: 0,
      hostsWalledAlready: 0,
      challengesMet: "",
      hostsStoppedBy: "",
      // Each card checked, all well (e47f47f); with no place lookup wired, its place unchecked, flagged.
      checkCalls: 2,
      checkUnanswered: 0,
      checkFixes: "",
      checkPromptTokens: 0,
      checkOutputTokens: 0,
      checkThinkingTokens: 0,
      checkEndedSeen: 0,
      checkWidgetDates: 0,
      checkClaimsRefuted: 0,
      checkPresenterPlaces: 0,
      checkRetries: 0,
      checkQuoteAsks: 0,
      checkPicturesKept: 0,
      descriptionsFromCurator: 0,
      flagsRaised: "place-unchecked 2, picture-drawn 1",
      notesRaised: "",
      runsFromOccurrences: 0,
      // The walk's only links are a signed-in site's and its curator's own page: that page read once. And bmoreart's
      // event page for the opening, a calendar curator's, read whole as every such listing's is (36ba15a).
      curatorDetailReads: 2,
      curatorDetailsPaced: 0,
      detailAddressesParsed: 0,
      curatorDetailsReused: 0,
      // The gallery's page gives no dates to read: no call, the listing's start stands.
      labelsFromOccurrences: 0,
      occurrencesDeclared: 0,
      occurrenceCalls: 0,
      occurrenceCallsFailed: 0,
      companions: 0,
      // No lookup given: none made, nothing left out, the search links stay.
      placeLookups: 0,
      placeInstructions: 0,
      placeLookupsFailed: 0,
      placeLookupFailure: "",
      placesFound: 0,
      placesByVenue: 0,
      placesOtherBusiness: 0,
      verdictsKept: 0,
      placesDisagreed: 0,
      addressesFromPage: 0,
      cityByBoundary: 0,
      placesTestedAgainstAddress: 0,
      placesContradicted: 0,
      censusUnansweredAt: "",
      outsideCity: 0,
      unplaced: 0,
      // The blurbs name no people: no search, no trailer.
      trailersFromCurator: 0,
      trailersFromOwnPage: 0,
      trailersFound: 0,
      trailerSearches: 0,
      trailerSearchesPaced: 0,
      trailerCallsFailed: 0,
      trailerVideos: 0,
      trailerVideosUntitled: 0,
      trailerCalls: 0,
      trailersByActSearch: 0,
      trailersByChannel: 0,
      trailerChannelReads: 0,
      trailerFollowUpsKept: 0,
      trailerFollowUpsRun: 0,
      blurbsMissing: 0,
      matchFailed: false,
      // No store in this registry: nothing recorded.
      registryHappenings: 0,
      registryListings: 0,
      registryDeleted: 0,
      registryOrphans: 0,
      registryRefound: 0,
      registryWriteFailed: false,
      registrySetAside: false,
      // One look at the poster's text, nothing to crop; no image model here.
      imagesCropped: 0,
      imagesEdited: 0,
      imagesEditRejected: 0,
      imagesGenerated: 0,
      imageVisionCalls: 1,
      imageModelCalls: 0,
      imageModelPromptTokens: 0,
      imageModelOutputTokens: 0,
      // Each fits its page at once; no search wired here.
      descriptionsGrounded: 0,
      descriptionsRetriedForFit: 0,
      imagesShortenedForFit: 0,
      descriptionsCut: 0,
      pricesCut: 0,
      // Neither the image model nor the grounded call wired: the walk's drawing and both descriptions say so.
      imageEditsUnwired: 0,
      drawingsUnwired: 1,
      descriptionsUnwired: 2,
      descriptionsWritten: 0,
      descriptionsWriterFailed: 0,
      descriptionSearches: 0,
      descriptionsNotSearched: 0,
      wordsWithheld: 0,
      descriptionsPlain: 0,
      searchesAhead: 0,
      searchesAheadUsed: 0,
      linksCleaned: "",
      // Every happening here has its start time from its listings.
      timeCalls: 0,
      timesGrounded: 0,
      excludedNoTime: 0,
      editsApplied: 0,
      editsConflicted: 0,
      editsUnmatched: 0,
      editsSourceChanged: 0,
      includesHonoured: 0,
      preferencesExcluded: 0,
      preferencesNeverPrimary: 0,
      preferencesCropped: 0,
      preferencesMerged: 0,
      preferencesSection: 0,
      // No favicon answers here: the four sources' initials, each one's first try refused.
      iconsCached: 0,
      iconsFetched: 0,
      iconsFromPage: 0,
      iconsFailed: 4,
      iconsBlank: 0,
      iconsDuplicated: "",
      iconsPlatform: 0,
      iconFailure: { bmoreart: "bmoreart.test: no", fishbowl: "fishbowl.test: no", banner: "thebanner.test: no", indivisible: "calendar.google.com: no" },
    });

    const [opening, walk] = issue.happenings;
    expect(opening).toMatchObject({
      id: "2026-10-23-opening-night-at-the-gallery",
      title: "Opening Night at the Gallery",
      start: "2026-10-23T19:00",
      dayLabel: "Fri 7p",
      venue: "The Gallery Twelve",
      address: "12 Main St, Baltimore",
      mapUrl: "https://www.google.com/maps/search/?api=1&query=The%20Gallery%20Twelve%2C%2012%20Main%20St%2C%20Baltimore",
      // Its own page, not the curator's.
      primaryUrl: "https://gallery.test/opening",
      secondary: [
        { source: "bmoreart", url: "https://bmoreart.test/e/opening" },
        { source: "fishbowl", url: "https://fishbowl.test/weekend" },
      ],
      sources: ["bmoreart", "fishbowl"],
      section: "one-weekend",
      blurb: "Six local printmakers open a big new show, with a band to go with it.",
    });
    // The picture: the poster from its own page, saved under the weekend at ≤1000 px.
    expect(opening!.image).toEqual({ path: join(dir, "2026-10-23", "images", "2026-10-23-opening-night-at-the-gallery.jpg"), width: 1000, height: 1, from: "primary", source: "primary" });
    expect(readFileSync(opening!.image!.path, "utf8")).toBe("jpeg 1000 1200");

    // The walk: one happening across Saturday and Sunday; its links are a signed-in domain's (never read) and its curator's own page, read once on the curator's profile.
    // Its curator's page is never its main link (f77a7c1): none, the page among its secondaries.
    expect(walk).toMatchObject({ id: "2026-10-24-harbor-history-walk", dayLabel: "Sat 10a (also Sun 10a)", primaryUrl: null, secondary: [{ source: "banner", url: "https://www.thebanner.test/walk" }], sources: ["banner"], image: { from: "generated", source: "generated" } });
    // The opening's bmoreart event page read first, whole (36ba15a); then its own page.
    expect(reads).toEqual(["anon https://bmoreart.test/e/opening", "anon https://gallery.test/opening", "baltimorebanner https://www.thebanner.test/walk"]);
  });

  it("fetches pictures through the asset route on their source's profile, leaves out icons and strips, and shows the model thumbnails, primary first", async () => {
    const { issue } = await collate(deps(model), WEEKEND, inputs);
    expect(fetched).toEqual([
      { profile: "anon", src: "https://gallery.test/poster.png" },
      { profile: "anon", src: "https://gallery.test/icon.png" },
      { profile: "anon", src: "https://gallery.test/strip.png" },
      { profile: "anon", src: "https://bmoreart.test/curator.png" },
      { profile: "anon", src: "https://fishbowl.test/thumb.png" },
    ]);
    const choice = asked.find((a) => a.schema === "image")!;
    // The icon (64 px) and the strip (8:1) are not shown.
    expect(choice.images).toBe(3);
    expect(choice.user).toContain("Picture 1: 1200×900, from the happening's own page");
    expect(choice.user).toContain("Picture 2: 800×600, from the curator bmoreart");
    // Each one shown is kept whole as its card's candidate, the chosen one among them (plan 9e332f5).
    const opening = issue.happenings.find((h) => h.id === "2026-10-23-opening-night-at-the-gallery")!;
    // Named by their bytes, so a re-assembly never puts another picture under a name an edit chose.
    const named = (bytes: string) => join(dir, WEEKEND.fri, "candidates", `${opening.id}-${createHash("sha256").update(Buffer.from(bytes).toString("base64")).digest("hex").slice(0, 12)}.jpg`);
    expect(opening.candidates).toEqual([
      { path: named("jpeg 1000 1200"), width: 1000, height: 1, from: "primary", source: "primary" },
      { path: named("jpeg 1000 800"), width: 800, height: 1, from: "secondary", source: "bmoreart" },
      { path: named("jpeg 1000 640"), width: 640, height: 1, from: "secondary", source: "fishbowl" },
    ]);
    expect(readFileSync(named("jpeg 1000 800"), "utf8")).toBe("jpeg 1000 800");
    expect(issue.happenings.find((h) => h.id === "2026-10-24-harbor-history-walk")!.candidates).toBeUndefined();
    // One grouping call, one picture call, the opening's blurb twice (the first opens "Come…", a stock opening), the walk's once.
    // Then one look at the chosen picture's text (0860600).
    // Then each card's description against its page, the opening's shown its picture (c7e5d83).
    // Each card checked last, against its own material (e47f47f).
    expect(asked.map((a) => a.schema)).toEqual(["groups", "blurb", "blurb", "blurb", "image", "look", "describe", "describe", "check", "check"]);
    // The walk has no picture to be had: its sketch, made here with no image model (316f530), shown too.
    expect(asked.filter((a) => a.schema === "describe").map((a) => a.images)).toEqual([1, 1]);
    expect(asked[2]!.user).toMatch(/not acceptable: it opens with "Come"/);
  });

  /**
   * Run 48 (the manager's card on the picture measurement): the Banner's BAROCOCO was given a related article's
   * thumbnail, its alt "7 things to do in the capital region, from a horse show to a drive-in finale". A curator's
   * picture whose words name a teaser is refused before it is fetched or shown; and each candidate's fate, the
   * chooser's answer and the check's verdict are kept in the card's material, out of its hash.
   */
  it("refuses a curator's teaser picture before the look, and keeps each candidate's fate, the choice and the check's verdict in the material", async () => {
    const teased = inputs.map((input) =>
      input.source.id !== "fishbowl" ? input : { ...input, listings: file("fishbowl", input.listings!.listings.map((l) => ({ ...l, images: [{ ...img(2, "https://fishbowl.test/thumb.png"), alt: "7 things to do in the capital region, from a horse show to a drive-in finale" }] }))) },
    );
    // The happening's own page's picture is its own whatever its words.
    const own = { ...GALLERY_PAGE, images: GALLERY_PAGE.images.map((i) => (i.n === 1 ? { ...i, alt: "Things to do this weekend: Opening Night" } : i)) };
    const reading = deps(model);
    const read = (async (_r: unknown, profile: string, url: string) => {
      reads.push(`${profile} ${url}`);
      return url === "https://gallery.test/opening" ? { ok: true, finalUrl: url, title: own.title, warnings: [], extracted: own } : { ok: false, error: { code: "upstream", message: "nope" } };
    }) as never;
    const { issue, counts } = await collate({ ...reading, read }, WEEKEND, teased);
    expect(counts.picturesTeaser).toBe(1);
    expect(fetched.map((f) => f.src)).not.toContain("https://fishbowl.test/thumb.png");
    expect(asked.find((a) => a.schema === "image")!.images).toBe(2);
    const opening = issue.happenings.find((h) => h.id === "2026-10-23-opening-night-at-the-gallery")!;
    expect(opening.candidates!.map((c) => c.source)).toEqual(["primary", "bmoreart"]);
    const material = files.readMaterial(WEEKEND.fri, opening.id)!;
    expect(material.pictureLog).toEqual({
      considered: [
        { src: "https://gallery.test/poster.png", from: "primary", source: "primary", outcome: "usable" },
        { src: "https://gallery.test/icon.png", from: "primary", source: "primary", outcome: "small" },
        { src: "https://gallery.test/strip.png", from: "primary", source: "primary", outcome: "strip" },
        { src: "https://bmoreart.test/curator.png", from: "secondary", source: "bmoreart", outcome: "usable" },
        { src: "https://fishbowl.test/thumb.png", from: "secondary", source: "fishbowl", outcome: "teaser" },
      ],
      chooser: "picked",
      chosen: "https://gallery.test/poster.png",
      check: { ok: true, why: null, reason: "its poster", candidate: null },
    });
    // The walk had none to try: drawn, its log says so.
    expect(files.readMaterial(WEEKEND.fri, "2026-10-24-harbor-history-walk")!.pictureLog).toMatchObject({ considered: [], chooser: "none-usable", chosen: null });
  });

  it("names a picture's words a teaser only for another article's: things to do, related, read more, sponsored", () => {
    expect(teaserAlt("7 things to do in the capital region, from a horse show to a drive-in finale")).toBe(true);
    expect(teaserAlt("Related: the week's best shows")).toBe(true);
    expect(teaserAlt("Sponsored")).toBe(true);
    expect(teaserAlt("BAROCOCO at the Lyric")).toBe(false);
    expect(teaserAlt("The Rocky Horror Picture Show")).toBe(false);
    expect(teaserAlt("An unrelated sculpture, unsponsored")).toBe(false);
    expect(teaserAlt(null)).toBe(false);
    expect(teaserAlt("")).toBe(false);
  });

  it("leaves the picture log out of the material's hash", () => {
    const material = { title: "t", texts: ["a"], where: "w", links: ["https://x.test/"], candidates: [] };
    expect(materialHash({ ...material, pictureLog: { considered: [], chooser: "none-usable", chosen: null } })).toBe(materialHash(material));
  });

  /** 23 October 2026: bmoreart answers 403 to a picture asked for from anywhere but its page. */
  it("takes a picture's bytes from the tab that showed its page, the primary read's and a capture's, before fetching it", async () => {
    const picture = (n: number, url: string, [w, h]: [number, number]) => ({ n, url, contentType: "image/png", base64: pngHeader(w, h).toString("base64"), bytes: 24 });
    // The capture kept bmoreart's picture 1; fishbowl's picture 2 was another page's, so it is not taken for this one.
    files.writePictures(WEEKEND.fri, "bmoreart", [picture(1, "https://bmoreart.test/curator.png", [810, 610])]);
    files.writePictures(WEEKEND.fri, "fishbowl", [picture(2, "https://fishbowl.test/other.png", [700, 500])]);
    const options: { pictures?: { select: (extracted: unknown) => readonly { n: number; url: string }[] } }[] = [];
    const withPictures = {
      ...deps(model),
      read: (async (_r: unknown, profile: string, url: string, _settle: string, opts: (typeof options)[number]) => {
        options.push(opts);
        reads.push(`${profile} ${url}`);
        return url === "https://gallery.test/opening"
          ? { ok: true, finalUrl: url, title: GALLERY_PAGE.title, warnings: [], extracted: GALLERY_PAGE, pictures: [picture(1, "https://gallery.test/poster.png", [1210, 910])] }
          : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { counts } = await collate(withPictures, WEEKEND, inputs);
    // The primary read asked for the page's numbered pictures.
    expect(options[0]!.pictures!.select(GALLERY_PAGE)).toEqual(GALLERY_PAGE.images.map((i) => ({ n: i.n, url: i.src })));
    expect(fetched.map((f) => f.src)).toEqual(["https://gallery.test/icon.png", "https://gallery.test/strip.png", "https://fishbowl.test/thumb.png"]);
    expect(counts).toMatchObject({ picturesFromPage: 2, picturesFetched: 3 });
    const choice = asked.find((a) => a.schema === "image")!;
    // The kept bytes are what is measured: the poster as its tab loaded it, first.
    expect(choice.user).toContain("Picture 1: 1210×910, from the happening's own page");
    expect(choice.user).toContain("Picture 2: 810×610, from the curator bmoreart");
  });

  it("asks once more for a blurb that opens with a stock phrase, and keeps the first if the second is no better", async () => {
    const solo = (title: string): CollateInput => ({ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ venue: "The Hall", title, start: "2026-10-23T16:00", sourceText: "A trio plays." })]) });
    const answers: Record<string, string[]> = {
      Mended: ["Join us for a night of strings and song.", "A string trio plays its own songs, quiet and close."],
      Stuck: ["Experience a night of strings and song.", "Discover a night of strings and song."],
    };
    const blurbs: Ask = async (call) => {
      const title = /Happening: (\w+)/.exec(call.user)![1]!;
      asked.push({ schema: "blurb", images: 0, user: call.user });
      return { blurb: answers[title]!.shift() };
    };
    expect((await collate(deps(blurbs), WEEKEND, [solo("Mended")])).issue.happenings[0]!.blurb).toBe("A string trio plays its own songs, quiet and close.");
    expect(asked[1]!.user).toMatch(/not acceptable: it opens with "Join", a stock opening/);
    const { issue, counts } = await collate(deps(blurbs), WEEKEND, [solo("Stuck")]);
    expect(issue.happenings[0]!.blurb).toBe("Experience a night of strings and song.");
    expect(counts.blurbsMissing).toBe(0);
  });

  it("names a calendar event's own page as its primary, or none, never the calendar's embed", async () => {
    const calendar = { ...source("indivisible", "https://calendar.google.com/calendar/embed?src=x"), kind: "gcal" as const };
    const input: CollateInput = {
      source: calendar,
      state: "ok",
      listings: { ...file("indivisible", [
        listing({ venue: "The Hall", title: "Rally", start: "2026-10-24T10:00", primaryUrls: [{ n: 0, url: "https://org.test/rally" }] }),
        listing({ venue: "The Hall", title: "Phone bank", start: "2026-10-24T18:00" }),
      ]), kind: "gcal" },
    };
    const { issue } = await collate(deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A gathering." })), WEEKEND, [input]);
    expect(issue.happenings.map((h) => [h.title, h.primaryUrl, h.secondary])).toEqual([
      ["Rally", "https://org.test/rally", []],
      ["Phone bank", null, []],
    ]);
  });

  /** M40 v2 (a): the owner's admission constraint and two-section principle, 23 October 2026. */
  it("knows a user-generated platform at each of its names", () => {
    for (const url of ["https://www.threads.net/@club/post/a", "https://www.threads.com/@club/post/a", "https://x.com/club/status/1"]) expect(onUgcHost(url), url).toBe(true);
    expect(onUgcHost("https://club.test/threads")).toBe(false);
  });

  it("admits a happening only through a curated source, places runs and exhibitions, and keeps what it left out with why", async () => {
    const theatre = { ...source("theatre", "https://theatre-guide.test/plays"), curated: "yes" as const };
    const aggregator = { ...source("aggregator", "https://aggregator.test/cards"), curated: "questionable" as const };
    // A source on a user-generated platform never admits, whatever it says of itself.
    const meetup = source("meetup", "https://www.meetup.com/baltimore-tech/events");
    const v2: CollateInput[] = [
      {
        source: theatre,
        state: "ok",
        listings: file("theatre", [
          listing({ title: "A Long Play", start: "2026-10-09T20:00", end: "2026-11-08", venue: "Stage", oneWeekend: false, weekendStarts: ["2026-10-23T20:00", "2026-10-24T20:00", "2026-10-25T14:00"], images: [img(1, "https://theatre-guide.test/play.png")] }),
          listing({ title: "New Paintings", start: "2026-10-23T18:00", end: "2026-12-20", venue: "Gallery Two", oneWeekend: false }),
          listing({ title: "Old Paintings", start: "2026-09-01", end: "2026-11-30", venue: "Gallery Three", oneWeekend: false }),
          listing({ title: "Coffee Talk", start: "2026-10-23T10:00", venue: "Cafe" }),
          listing({ title: "Shared Show", start: "2026-10-24T19:00", venue: "Hall" }),
        ]),
      },
      {
        source: aggregator,
        state: "ok",
        listings: file("aggregator", [listing({ title: "Meetup Night", start: "2026-10-24T18:00", venue: "Loft" }), listing({ title: "Shared Show", start: "2026-10-24T19:00", venue: "Hall" })]),
      },
      { source: meetup, state: "ok", listings: file("meetup", [listing({ title: "Tech Talk", start: "2026-10-24T17:00", venue: "Coworking" })]) },
    ];
    const ask: Ask = async (call) => {
      const kind = JSON.stringify(call.schema);
      if (isCheck(call.schema)) return CHECKED_OK;
      asked.push({ schema: kind.includes('"groups"') ? "groups" : kind.includes('"description":{"type"') ? "describe" : "blurb", images: 0, user: call.user });
      if (kind.includes('"groups"')) return { groups: [{ ids: ["theatre:4", "aggregator:1"], reason: "one show" }], standing: [] };
      return { blurb: "A fine thing to see." };
    };
    const { issue, counts } = await collate(deps(ask), WEEKEND, v2);
    expect(issue.happenings.map((h) => [h.title, h.section, h.dayLabel, h.through ?? null, h.sources])).toEqual([
      ["New Paintings", "one-weekend", "Fri 6p", null, ["theatre"]],
      // Admitted by its curated source; the questionable one counts beside it.
      ["Shared Show", "one-weekend", "Sat 7p", null, ["theatre", "aggregator"]],
      ["A Long Play", "multi-weekend", "Fri-Sat 8p, Sun 2p through Nov 8", "2026-11-08", ["theatre"]],
    ]);
    expect(issue.excluded).toEqual([
      { id: "2026-09-01-old-paintings", registryId: null, title: "Old Paintings", reason: "exhibition", why: "an exhibition that opened before this weekend; it is listed on its launch weekend", start: "2026-09-01", sources: ["theatre"], url: "https://theatre-guide.test/plays" },
      { id: "2026-10-23-coffee-talk", registryId: null, title: "Coffee Talk", reason: "early-friday", why: "it is over by 2:30 p.m. Friday", start: "2026-10-23T10:00", sources: ["theatre"], url: "https://theatre-guide.test/plays" },
      { id: "2026-10-24-tech-talk", registryId: null, title: "Tech Talk", reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T17:00", sources: ["meetup"], url: "https://www.meetup.com/baltimore-tech/events", group: "uncurated" },
      { id: "2026-10-24-meetup-night", registryId: null, title: "Meetup Night", reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T18:00", sources: ["aggregator"], url: "https://aggregator.test/cards", group: "uncurated" },
    ]);
    expect(counts).toMatchObject({ multiWeekend: 1, notCurated: 2, excludedExhibition: 1, excludedEarlyFriday: 1, happenings: 3 });
    // The run's card has its picture too (0860600, the owner's eighth answer).
    expect(fetched.map((f) => f.src)).toContain("https://theatre-guide.test/play.png");
    expect(issue.sources.map((s) => [s.id, s.curated ?? null])).toEqual([["theatre", "yes"], ["aggregator", "questionable"], ["meetup", null]]);
    // Nothing left out is read as a primary or written a blurb.
    expect(asked.filter((a) => a.schema === "blurb").map((a) => /Happening: (.+)/.exec(a.user)![1])).toEqual(["Shared Show", "A Long Play", "New Paintings"]);
    // And each admitted one's description against its card, in the issue's order.
    expect(asked.filter((a) => a.schema === "describe").map((a) => /Happening: (.+)/.exec(a.user)![1])).toEqual(["New Paintings", "Shared Show", "A Long Play"]);
  });

  /** M40 v2 (b): judged block by block, never one call over the weekend; the standing left out with why. */
  /** Plan f4b87b1: the owner's include of a left-out card this Friday overrides its reason, but for want of a start time. */
  it("builds a card the owner included over the reason it was left out, by its key or its registry row, and leaves it out again once retired", async () => {
    const theatre = { ...source("theatre", "https://theatre-guide.test/plays"), curated: "yes" as const };
    const meetup = source("meetup", "https://www.meetup.com/baltimore-tech/events");
    const v2: CollateInput[] = [
      {
        source: theatre,
        state: "ok",
        listings: file("theatre", [
          listing({ title: "Old Paintings", start: "2026-09-01", end: "2026-11-30", venue: "Gallery Three", oneWeekend: false }),
          listing({ title: "Coffee Talk", start: "2026-10-23T10:00", venue: "Cafe" }),
        ]),
      },
      { source: meetup, state: "ok", listings: file("meetup", [listing({ title: "Tech Talk", start: "2026-10-24T17:00", venue: "Coworking" }), listing({ title: "Meetup Night", start: "2026-10-24T18:00", venue: "Loft" })]) },
    ];
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A fine thing to see." });
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await collate({ ...deps(ask), store }, WEEKEND, v2);
      expect(first.issue.happenings).toEqual([]);
      const row = first.issue.excluded!.find((x) => x.title === "Old Paintings")!.registryId!;
      expect(row).toEqual(expect.any(Number));
      const include = (card_key: string, happening_id: number | null = null) => store.addBmoretgifEdit({ happening_id, friday: WEEKEND.fri, card_key, kind: "include", before: {}, after: { excluded: false } });
      include("2026-10-23-coffee-talk");
      const tech = include("2026-10-24-tech-talk");
      // The exhibition by its row alone: its key as edited no longer names it.
      include("2026-09-02-old-paintings", row);
      const { issue, counts } = await collate({ ...deps(ask), store }, WEEKEND, v2);
      expect(issue.happenings.map((h) => [h.title, h.overrode, h.dayLabel, h.edited?.kinds])).toEqual([
        ["Coffee Talk", "early-friday", "Fri 10a", ["include"]],
        ["Tech Talk", "uncurated", "Sat 5p", ["include"]],
      ]);
      // Still none with no start time, the include shown as a conflict on it; and none not included.
      expect(issue.excluded!.map((x) => [x.title, x.reason])).toEqual([
        ["Old Paintings", "no-start-time"],
        ["Meetup Night", "uncurated"],
      ]);
      expect(counts).toMatchObject({ includesHonoured: 3, excludedNoTime: 1, notCurated: 1 });
      // Its include retired: the card is left out again at once, with its own reason.
      store.retireBmoretgifEdit(tech);
      rewriteIssue(files, WEEKEND.fri, store.bmoretgifEditsOn(WEEKEND.fri));
      const rewritten = files.readIssue(WEEKEND.fri)!;
      expect(rewritten.happenings.map((h) => h.title)).toEqual(["Coffee Talk"]);
      expect(rewritten.excluded!.find((x) => x.title === "Tech Talk")).toMatchObject({ reason: "uncurated", why: "no curated source highlighted it" });
    } finally {
      store.close();
    }
  });

  it("judges standing apart from the block, shown its host's history, and leaves out a standing happening no starred source lists with the judgment's words", async () => {
    const pub = source("beat", "https://beat.test/events");
    const input: CollateInput = {
      source: pub,
      state: "ok",
      listings: file("beat", [
        listing({ title: "Trivia night", start: "2026-10-23T20:00", venue: "The Bar", primaryUrls: [{ n: 1, url: "https://www.bar.test/trivia" }], sourceText: "Trivia every Friday." }),
        listing({ title: "Pub quiz", start: "2026-10-23T20:00", venue: "The Bar", sourceText: "Quiz at the bar." }),
        listing({ title: "A one-off concert", start: "2026-10-24T20:00", venue: "Hall", sourceText: "One night only." }),
      ]),
    };
    const hosts: string[] = [];
    const judged: string[] = [];
    const asked: string[] = [];
    const ask: Ask = async (call) => {
      if (JSON.stringify(call.schema).includes('"groups"')) {
        judged.push(call.user);
        return { groups: [{ ids: ["beat:0", "beat:1"], reason: "one quiz" }] };
      }
      if (JSON.stringify(call.schema).includes('"standing"')) {
        asked.push(call.user);
        return { standing: true, recurs: "weekly", evidence: "history", quote: null, reason: "held every Friday for two years" };
      }
      return { blurb: "A fine thing to see." };
    };
    const store = new Store(join(dir, "registry.sqlite"));
    const { issue, counts } = await collate(
      { ...deps(ask), store, history: (host: string) => (hosts.push(host), host === "bar.test" ? [{ title: "Trivia night", kind: "one-weekend", firstSeen: "2024-10-18", lastSeen: "2026-10-16", weekends: 80 }] : []) },
      WEEKEND,
      [input],
    );
    // Recorded as standing under the host its history was read by, with the judgment's reason.
    const standingRow = store.bmoretgifHappeningsByHost("bar.test")[0]!;
    expect(standingRow).toMatchObject({ title: "Trivia night", kind: "standing", primary_url: "https://www.bar.test/trivia" });
    const why = "held every Friday for two years: “Trivia night [one-weekend, 80 weekends, 2024-10-18 to 2026-10-16]”";
    expect(store.bmoretgifListingsFor(standingRow.id).map((l) => l.evidence)).toEqual([why, why]);
    store.close();
    // One block, the two at the bar, asked only which are one; the standing call, apart, shown the host's history; the
    // concert, with no evidence, never asked about.
    expect(judged).toHaveLength(1);
    expect(judged[0]).not.toContain("80 weekends");
    expect(judged[0]).not.toContain("A one-off concert");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Its host has listed before: Trivia night [one-weekend, 80 weekends, 2024-10-18 to 2026-10-16]");
    expect(hosts).toEqual(["bar.test"]);
    expect(issue.happenings.map((h) => h.title)).toEqual(["A one-off concert"]);
    // Each card names its registry row, written before the issue (plan 9e332f5); the standing one's too.
    expect(issue.happenings.map((h) => h.registryId)).toEqual([2]);
    expect(issue.excluded).toEqual([
      { id: "2026-10-23-trivia-night", registryId: standingRow.id, title: "Trivia night", reason: "standing", why: "a standing happening, held week after week, not this weekend's own", detail: why, start: "2026-10-23T20:00", sources: ["beat"], url: "https://beat.test/events" },
    ]);
    expect(counts).toMatchObject({ blocks: 1, blockCalls: 1, blocksFailed: 0, excludedStanding: 1, standingCalls: 1, standingFromHistory: 1, standingShown: 0, matchFailed: false });
  });

  /** Plan b3f2695, "Photograph 51": bmoreart's listing links only to its own detail page, where the sponsor's and the ticket office's links live. */
  it("reads a curator's own detail page once, and takes its outbound links, declared place, words and pictures", async () => {
    const art = source("bmoreart", "https://bmoreart.test/events");
    const ev = (over: object) => ({ name: "Photograph 51", startDate: "2026-10-23T19:00:00-04:00", endDate: null, venue: null, address: null, offers: [], url: null, ...over });
    const pages: Record<string, TgifExtracted> = {
      "https://bmoreart.test/events/photograph-51": {
        title: "Photograph 51 | BmoreArt",
        finalUrl: "https://bmoreart.test/events/photograph-51",
        text: "Photograph 51 ⟦img 1⟧ Anna Ziegler's play about Rosalind Franklin. More at ⟦1⟧ Buy tickets ⟦4⟧ Tickets ⟦2⟧ Other events ⟦3⟧",
        links: [
          { n: 1, url: "https://www.ccbc.test/events/photograph-51.html", text: "ccbc.test" },
          // A curator's page's call to action is never its tickets on its own word (plan 80b1c83): a number alone is none.
          { n: 4, url: "https://boxoffice.other.test/12345", text: "Buy tickets" },
          { n: 2, url: "https://ccbctickets.universitytickets.test/w/event.aspx?SeriesID=135&name=photograph-51", text: "Tickets" },
          { n: 3, url: "https://bmoreart.test/events/something-else", text: "Other events" },
        ],
        images: [img(1, "https://bmoreart.test/p51.png")],
        // A curator's page's offer is not its own page's: a number alone is no ticket there (plan acf9811).
        events: [ev({ offers: ["https://ccbctickets.universitytickets.test/w/event.aspx?SeriesID=999"] })],
      },
      "https://www.ccbc.test/events/photograph-51.html": {
        title: "Photograph 51 — CCBC Performing Arts",
        finalUrl: "https://www.ccbc.test/events/photograph-51.html",
        text: "Photograph 51 by Anna Ziegler. 7–9 p.m. Purchase tickets.",
        links: [],
        images: [],
        events: [ev({ venue: "Essex Theatre", address: "7201 Rossville Blvd, Baltimore, MD", endDate: "2026-10-23T21:00:00-04:00" }), ev({ startDate: "2026-10-24T19:00:00-04:00" }), ev({ startDate: "2026-10-25T15:00:00-04:00" }), ev({ startDate: "2026-10-26T11:00:00-04:00" })],
      },
    };
    const input: CollateInput = {
      source: art,
      state: "ok",
      listings: file("bmoreart", [listing({ title: "“Photograph 51” by Anna Ziegler", start: "2026-10-23", end: "2026-10-26", oneWeekend: false, occurs: "performances", primaryUrls: [{ n: 4, url: "https://bmoreart.test/events/photograph-51" }], sourceText: "Performances" })]),
    };
    const texts: string[] = [];
    const reading = {
      ...deps(async (call) => {
        if (JSON.stringify(call.schema).includes('"blurb"')) texts.push(call.user);
        return JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A play about the scientist." };
      }),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found, pictures: url.includes("bmoreart") ? [{ n: 1, url: "https://bmoreart.test/p51.png", contentType: "image/png", base64: pngHeader(900, 600).toString("base64"), bytes: 24 }] : [] } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    // The detail page once, on its curator's profile; then the sponsor's page it links to; never another of the curator's pages.
    expect(reads.slice(0, 2)).toEqual(["anon https://bmoreart.test/events/photograph-51", "anon https://www.ccbc.test/events/photograph-51.html"]);
    expect(reads).not.toContain("anon https://bmoreart.test/events/something-else");
    const p51 = issue.happenings[0]!;
    expect(p51).toMatchObject({ primaryUrl: "https://www.ccbc.test/events/photograph-51.html", venue: "Essex Theatre", address: "7201 Rossville Blvd, Baltimore, MD" });
    expect(p51.secondary).toEqual([{ source: "bmoreart", url: "https://bmoreart.test/events/photograph-51" }]);
    // Its words join the blurb's sources; its picture, as its tab loaded it, is a candidate.
    expect(texts[0]).toContain("Anna Ziegler's play about Rosalind Franklin");
    expect(p51.image).toMatchObject({ from: "secondary", source: "bmoreart" });
    expect(fetched).toEqual([]);
    expect(counts).toMatchObject({ curatorDetailReads: 1, curatorDetailsPaced: 0, primaries: 1 });
    // Its label from its own page's declared dates inside the weekend, as the manual record has it; Monday's is outside.
    expect(p51).toMatchObject({ dayLabel: "Fri 7p (also Sat 7p, Sun 3p)", start: "2026-10-23T19:00", end: "2026-10-23T21:00" });
    // The starts its label is written from (plan ef71ef8), the weekend's only.
    expect(p51.starts).toEqual(["2026-10-23T19:00", "2026-10-24T19:00", "2026-10-25T15:00"]);
    expect(counts).toMatchObject({ labelsFromOccurrences: 1, occurrencesDeclared: 1, occurrenceCalls: 0 });
    // Its own page names no tickets; the curator's detail page's ticket office is the companion.
    expect(p51.ticketUrl).toBe("https://ccbctickets.universitytickets.test/w/event.aspx?SeriesID=135&name=photograph-51");
  });

  /** Plan 47f3dad, the Preservation pair: one curator names the venue, the other's only from its detail page, after matching. */
  describe("blocking again over the cards, their venues filled", () => {
    const run = async (same: boolean) => {
      const inputs: CollateInput[] = [
        {
          source: source("bsp", "https://bsp.test/"),
          state: "ok",
          listings: file("bsp", [listing({ title: "Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop", start: "2026-10-23T19:30", venue: "Lovely Lane", address: "2200 St. Paul", primaryUrls: [{ n: 1, url: "https://bsp.test/" }], sourceText: "Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop. 7:30PM @ Lovely Lane (2200 St. Paul)" })]),
        },
        {
          source: source("bmoreart", "https://bmoreart.test/events"),
          state: "ok",
          listings: file("bmoreart", [listing({ title: "Saving Time", start: "2026-10-23T20:00", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/saving-time" }], sourceText: "Performances 8-9:30pm Saving Time" })]),
        },
      ];
      const detail: TgifExtracted = {
        title: "Saving Time | BmoreArt",
        finalUrl: "https://bmoreart.test/events/saving-time",
        text: "Saving Time: chef Heidi Ross and sound artist Rachel Beetz. Doors 7:30, performance 8.",
        links: [],
        images: [],
        events: [{ name: "Saving Time", startDate: "2026-10-23T20:00:00-04:00", endDate: null, venue: "Lovely Lane Church", address: "2200 St. Paul St, Baltimore, MD", offers: [], url: null }],
      };
      const groupsAsked: string[] = [];
      const checks: string[] = [];
      const reading = {
        ...deps(async (call) => {
          const kind = JSON.stringify(call.schema);
          if (isCheck(call.schema)) return checks.push(call.user), CHECKED_OK;
          if (kind.includes('"groups"')) {
            groupsAsked.push(call.user);
            const ids = [...call.user.matchAll(/^(\S+) \(from /gm)].map((m) => m[1]!);
            return { groups: same ? [{ ids, reason: "one performance, doors and show" }] : [], standing: [] };
          }
          if (kind.includes('"blurb"')) return { blurb: "Food preservation in sound.", people: call.user.includes("Saving Time") ? ["Heidi Ross", "Rachel Beetz"] : [], place: null };
          return { blurb: "Food preservation in sound." };
        }),
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          return url === detail.finalUrl ? { ok: true, finalUrl: url, title: detail.title, warnings: [], extracted: detail } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      };
      return { ...(await collate(reading, WEEKEND, inputs)), groupsAsked, checks };
    };

    it("judges the pair matching never put together once its detail page names the venue, and merges them on that judgment", async () => {
      const { issue, counts, groupsAsked } = await run(true);
      // Matching made no block of them: no shared venue yet, no site, no title word; the second pass did, one call.
      expect(groupsAsked).toHaveLength(1);
      expect(groupsAsked[0]).toContain("where: Lovely Lane Church, 2200 St. Paul St, Baltimore, MD");
      expect(counts).toMatchObject({ blocks: 0, blocksAgain: 1, mergedAgain: 1 });
      expect(issue.happenings).toHaveLength(1);
      expect([...issue.happenings[0]!.sources].sort()).toEqual(["bmoreart", "bsp"]);
      // A note, not a flag: a merge on evidence is no defect; said as matching's, not the check's.
      expect(issue.happenings[0]!.notes).toContainEqual({ kind: "merged", reason: expect.stringMatching(/^matching again joined (Saving Time|Preservation .*): one performance, doors and show$/), tried: [] });
    });

    it("takes the place a card is mapped by, its street when it names no venue, or the lookup's row, for its venue", async () => {
      // `place`: the lookup's row for a name, and its Google place (the row's own, "g<row>", unless given).
      const two = async (addresses: [string, string], place?: (name: string) => number | [number, string] | null, second = "2026-10-23T20:00") => {
        const inputs: CollateInput[] = ["a", "b"].map((id, k) => ({
          source: source(id, `https://${id}.test/`),
          state: "ok",
          listings: file(id, [listing({ title: k ? "Saving Time" : "Sound Taste", start: k ? second : "2026-10-23T19:30", address: addresses[k]!, sourceText: "Doors 7:30, performance 8." })]),
        }));
        let judged = 0;
        const lookups = {
          ...deps(async (call) => {
            const kind = JSON.stringify(call.schema);
            if (isCheck(call.schema)) return CHECKED_OK;
            if (kind.includes('"groups"')) return judged++, { groups: [{ ids: [...call.user.matchAll(/^(\S+) \(from /gm)].map((m) => m[1]!), reason: "one" }], standing: [] };
            return { blurb: "Food preservation in sound.", people: [], place: null };
          }),
          ...(place
            ? {
                place: async (name: string) => {
                  const row = place(name);
                  if (row === null) return null;
                  const [id, google] = Array.isArray(row) ? row : [row, `g${row}`];
                  return { id, address: "places:x", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", matched_at: "x", source: "places", name: null, formatted_address: null, google_place_id: google, maps_url: null, inCity: true, county: "coordinates" } as never;
                },
              }
            : {}),
        };
        const { issue, counts } = await collate(lookups, WEEKEND, inputs);
        return { cards: issue.happenings.length, judged, counts };
      };
      // No venue named: the street it is mapped by is its place, and one street is one place.
      expect(await two(["2200 St. Paul St", "2200 St. Paul St"])).toMatchObject({ cards: 1, judged: 1, counts: { blocks: 0, blocksAgain: 1, mergedAgain: 1 } });
      // Two ways of writing one address, placed by the lookup on one row: one place; on two rows, two.
      expect(await two(["2200 St. Paul St", "2200 Saint Paul Street"], () => 9)).toMatchObject({ cards: 1, judged: 1 });
      expect(await two(["2200 St. Paul St", "2200 Saint Paul Street"], (name) => (name.includes("Saint") ? 8 : 9))).toMatchObject({ cards: 2, judged: 0 });
      // Two rows, one Google place (run 38: the zoo is four rows): one place, by the place, not the row.
      expect(await two(["2200 St. Paul St", "2200 Saint Paul Street"], (name) => [name.includes("Saint") ? 8 : 9, "ChIJlovelylane"])).toMatchObject({ cards: 1, judged: 1 });
      // One row, but starts over an hour apart: judged, never merged on it.
      expect(await two(["2200 St. Paul St", "2200 Saint Paul Street"], () => 9, "2026-10-23T22:00")).toMatchObject({ cards: 2, judged: 1 });
    });

    it("keeps them apart when judged two, and shows each check the other with its address and people", async () => {
      const { issue, counts, checks } = await run(false);
      expect(counts).toMatchObject({ blocksAgain: 1, mergedAgain: 0 });
      expect(issue.happenings).toHaveLength(2);
      const bsp = checks.find((user) => user.startsWith("The weekend") && user.includes("The card: Preservation"))!;
      expect(bsp).toMatch(/Nearby cards:\n1\. Saving Time: Fri 8p, Lovely Lane Church \(2200 St\. Paul St, Baltimore, MD\); with Heidi Ross, Rachel Beetz/);
    });
  });

  // Run 38's Zoo BOO: BmoreArt's Friday-and-Saturday listing, the Banner's Saturday one, one festival at one Google place
  // its two queries found as two rows; judged one by the second pass and refused by refutes() for their first days.
  describe("one run over days, judged one on blocking again", () => {
    const run = async (opts: { bannerStart?: string; google?: [string, string]; artStarts?: string[] } = {}) => {
      const { bannerStart = "2026-10-24T10:00", google = ["ChIJzoo", "ChIJzoo"], artStarts = ["2026-10-23T10:00", "2026-10-24T10:00"] } = opts;
      const inputs: CollateInput[] = [
        {
          source: source("bmoreart", "https://bmoreart.test/events"),
          state: "ok",
          listings: file("bmoreart", [listing({ title: "Zoo BOO!", start: "2026-10-23T10:00", end: "2026-10-24T16:00", weekendStarts: artStarts, occurs: "hours", address: "1 Safari Pl, Baltimore, MD 21217", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/zoo-boo?instance=1" }], sourceText: "Friday, October 23, 2026" })]),
        },
        {
          source: source("banner", "https://www.thebanner.test/things-to-do"),
          state: "ok",
          listings: file("banner", [listing({ title: "ZooBOO! at the Maryland Zoo", start: bannerStart, end: "2026-10-24T16:00", weekendStarts: [bannerStart], occurs: "hours", venue: "Maryland Zoo", address: "1 Safari Place, Baltimore", primaryUrls: [{ n: 1, url: "https://www.marylandzoo.test/special_events/zoobooo/" }], sourceText: "help mark the last day of ZooBOO! at the Maryland Zoo (10 a.m.-4 p.m.; 1 Safari Place, Baltimore)" })]),
        },
      ];
      const groupsAsked: string[] = [];
      const reading = {
        ...deps(async (call) => {
          const kind = JSON.stringify(call.schema);
          if (isCheck(call.schema)) return CHECKED_OK;
          if (kind.includes('"groups"')) {
            groupsAsked.push(call.user);
            // Matching's block gets no answer (run 38's pair never met there); the second pass judges them one.
            if (groupsAsked.length === 1) throw new Error("no answer");
            return { groups: [{ ids: [...call.user.matchAll(/^(\S+) \(from /gm)].map((m) => m[1]!), reason: "the same festival, its hours on consecutive dates" }], standing: [] };
          }
          return { blurb: "The zoo's fall festival.", people: [], place: null };
        }),
        // Two queries, two rows, the Google place as given.
        place: async (name: string) => {
          const k = name.includes("Maryland Zoo") ? 1 : 0;
          return { id: 60 + k, address: `places:${k}`, state: "placed", matched_address: null, lat: 39.32, lon: -76.65, geoid: "24510", matched_at: "x", source: "places", name: "The Maryland Zoo in Baltimore", formatted_address: "1 Safari Pl, Baltimore, MD 21217, USA", google_place_id: google[k], maps_url: "https://maps.google.test/?cid=1", inCity: true, county: "coordinates" } as never;
        },
      };
      return { ...(await collate(reading, WEEKEND, inputs)), groupsAsked };
    };

    it("merges them when one's starts hold the other's at one Google place, every start kept", async () => {
      const { issue, counts, groupsAsked } = await run();
      expect(groupsAsked).toHaveLength(2);
      expect(counts).toMatchObject({ blocks: 1, blocksAgain: 1, mergedAgain: 1 });
      expect(issue.happenings).toHaveLength(1);
      expect([...issue.happenings[0]!.sources].sort()).toEqual(["banner", "bmoreart"]);
      expect(issue.happenings[0]!.dayLabel).toBe("Fri 10a (also Sat 10a)");
      expect(issue.happenings[0]!.starts).toEqual(["2026-10-23T10:00", "2026-10-24T10:00"]);
    });

    it("keeps them apart on another Google place, a start the other's starts do not hold, or another hour", async () => {
      expect((await run({ google: ["ChIJzoo", "ChIJpark"] })).issue.happenings).toHaveLength(2);
      expect((await run({ artStarts: ["2026-10-23T10:00"] })).issue.happenings).toHaveLength(2);
      expect((await run({ bannerStart: "2026-10-24T13:00" })).issue.happenings).toHaveLength(2);
    });
  });

  // Run 30's BROS pair: BmoreArt gives the company for its venue, Balt Show Place the church it plays; one show.
  describe("the company for one's venue, the church for the other's", () => {
    // `sayer`: whose check calls the other its duplicate, BmoreArt's card's or Balt Show Place's; none when null.
    // `unanswered`: matching's block gets no answer, so the second pass judges them, Balt Show Place's card first.
    // `doors`: Balt Show Place's Friday start, earlier than BmoreArt's when moved; `through`: BmoreArt's run's end;
    // `artTimes`, `artPlace`: the times and place verdicts of BmoreArt's card's check.
    type More = { unanswered?: boolean; doors?: string; through?: string | null; artTimes?: object; artPlace?: object };
    const run = async (blockSame: boolean, sayer: "art" | "bsp" | null, { unanswered = false, doors = "2026-10-23T19:00", through = null, artTimes, artPlace }: More = {}) => {
      const inputs: CollateInput[] = [
        {
          source: source("bsp", "https://bsp.test/"),
          state: "ok",
          listings: file("bsp", [listing({ title: "Baltimore Rock Opera Society: The Orb of Pondering", start: doors, end: "2026-10-24", weekendStarts: [doors, "2026-10-24T19:00"], occurs: "performances", venue: "Zion Church", address: "400 E Lexington St", primaryUrls: [{ n: 1, url: "https://bsp.test/" }], sourceText: "Baltimore Rock Opera Society: The Orb of Pondering. 7PM, $25 @ Zion Church (400 E Lexington St)" })]),
        },
        {
          source: source("bmoreart", "https://bmoreart.test/events"),
          state: "ok",
          listings: file("bmoreart", [listing({ title: "The Orb of Pondering: A BROS Tabletopera", start: "2026-10-23T19:00", end: through, oneWeekend: through === null, weekendStarts: ["2026-10-23T19:00", "2026-10-23T21:00", "2026-10-25T18:00"], occurs: "performances", venue: "Baltimore Rock Opera Society", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/the-orb-of-pondering" }, { n: 2, url: "https://baltimorerockopera.test/" }], sourceText: "Performances Friday, October 23, 2026 7pm The Orb of Pondering: A BROS Tabletopera Baltimore Rock Opera Society. Sunday's matinee at 6:30 pm" })]),
        },
      ];
      const groupsAsked: string[] = [];
      const reading = deps(async (call) => {
        const kind = JSON.stringify(call.schema);
        const says = sayer === "art" ? "The card: The Orb of Pondering" : "The card: Baltimore Rock Opera Society";
        if (isCheck(call.schema)) {
          if (sayer && call.user.includes(says) && /Nearby cards:\n1\. (The Orb|Baltimore Rock)/.test(call.user)) return { ...CHECKED_OK, duplicate: { same: "same", of: 1, reason: "one show, Friday 7 PM" } };
          return call.user.includes("The card: The Orb of Pondering") ? { ...CHECKED_OK, ...(artTimes ? { times: artTimes } : {}), ...(artPlace ? { place: artPlace } : {}) } : CHECKED_OK;
        }
        if (kind.includes('"groups"')) {
          groupsAsked.push(call.user);
          if (unanswered && groupsAsked.length === 1) throw new Error("no answer");
          const ids = [...call.user.matchAll(/^(\S+) \(from /gm)].map((m) => m[1]!).sort((a, b) => Number(b.includes("baltimore-rock")) - Number(a.includes("baltimore-rock")));
          return { groups: blockSame ? [{ ids, reason: "one show" }] : [], standing: [] };
        }
        return { blurb: "A tabletop rock opera.", people: [], place: null };
      });
      return { ...(await collate(reading, WEEKEND, inputs)), groupsAsked };
    };

    it("blocks them in matching, by the title word they share beside the company's name, and one judged makes one card at the church", async () => {
      const { issue, counts, groupsAsked } = await run(true, null);
      expect(groupsAsked).toHaveLength(1);
      expect(counts).toMatchObject({ blocks: 1, blocksAgain: 0 });
      expect(issue.happenings).toHaveLength(1);
      expect(issue.happenings[0]).toMatchObject({ venue: "Zion Church", address: "400 E Lexington St", primaryUrl: "https://baltimorerockopera.test/", dayLabel: "Fri 7p (also 9p, Sat 7p, Sun 6p)" });
      expect([...issue.happenings[0]!.sources].sort()).toEqual(["bmoreart", "bsp"]);
    });

    it("merges them on the check's duplicate, keeping the card with its own link, at the church, whichever card says so", async () => {
      for (const sayer of ["art", "bsp"] as const) {
        const { issue, counts } = await run(false, sayer);
        expect(counts.checkFixes, sayer).toBe("merged 1");
        expect(issue.happenings, sayer).toHaveLength(1);
        const [card] = issue.happenings;
        // BmoreArt's card stays (its company's page, not a curator's listing), and takes the church for its place.
        expect(card, sayer).toMatchObject({ title: "The Orb of Pondering: A BROS Tabletopera", venue: "Zion Church", address: "400 E Lexington St", primaryUrl: "https://baltimorerockopera.test/" });
        // Every performance both listings gave (plan 3f6d008): Balt Show Place's Saturday too.
        expect(card!.dayLabel, sayer).toBe("Fri 7p (also 9p, Sat 7p, Sun 6p)");
        expect(card!.row1?.find((r) => r.kind === "place")?.label, sayer).toBe("400 e lexington st");
        expect(card!.notes, sayer).toContainEqual({ kind: "merged", reason: "the check joined Baltimore Rock Opera Society: The Orb of Pondering: one show, Friday 7 PM", tried: [] });
        expect(card!.flags?.map((f) => f.kind) ?? [], sayer).not.toContain("check-unresolved");
      }
    });

    it("merges them on blocking again, keeping the card with its own link, at the church", async () => {
      const { issue, counts, groupsAsked } = await run(true, null, { unanswered: true });
      expect(groupsAsked).toHaveLength(2);
      expect(groupsAsked[1]).toMatch(/^2026-10-23-baltimore-rock\S* \(from /m);
      expect(counts).toMatchObject({ blocks: 1, blocksAgain: 1, mergedAgain: 1 });
      expect(issue.happenings).toHaveLength(1);
      expect(issue.happenings[0]).toMatchObject({ title: "The Orb of Pondering: A BROS Tabletopera", venue: "Zion Church", address: "400 E Lexington St", start: "2026-10-23T19:00", dayLabel: "Fri 7p (also 9p, Sat 7p, Sun 6p)" });
      expect(issue.happenings[0]!.notes).toContainEqual({ kind: "merged", reason: "matching again joined Baltimore Rock Opera Society: The Orb of Pondering: one show", tried: [] });
    });

    it("keeps, of two, the one with its own main link, then the one with a picture taken, not drawn", () => {
      const taken = { from: "primary", source: "search" } as never;
      const drawn = { from: "generated", source: "generated" } as never;
      expect([mergeStanding({ primaryFrom: "check", image: taken }), mergeStanding({ primaryFrom: "check", image: drawn }), mergeStanding({ primaryFrom: "curator", image: taken }), mergeStanding({ primaryFrom: "curator", image: null })]).toEqual([3, 2, 1, 0]);
    });

    it("keeps the joined performances for the check's time fix after blocking again", async () => {
      const artTimes = { verdict: "wrong", start: "2026-10-25T18:30", quote: "Sunday's matinee at 6:30 pm", when: "this weekend", ownStart: null, ownQuote: null, disagree: false, reason: "the matinee is at 6:30" };
      const { issue, counts } = await run(true, null, { unanswered: true, artTimes });
      expect(counts).toMatchObject({ mergedAgain: 1, checkFixes: "times 1" });
      expect(issue.happenings[0]!.dayLabel).toBe("Fri 7p (also 9p, Sat 7p, Sun 6:30p)");
      expect(issue.happenings[0]!.starts).toEqual(["2026-10-23T19:00", "2026-10-23T21:00", "2026-10-24T19:00", "2026-10-25T18:30"]);
    });

    it("starts the card it keeps at the earliest performance of the two", async () => {
      const { issue } = await run(false, "art", { doors: "2026-10-23T18:30" });
      expect(issue.happenings).toHaveLength(1);
      expect(issue.happenings[0]).toMatchObject({ title: "The Orb of Pondering: A BROS Tabletopera", start: "2026-10-23T18:30", dayLabel: "Fri 6:30p (also 7p, 9p, Sat 7p, Sun 6p)" });
    });

    it("labels a run kept the same way, through its end", async () => {
      // The real run's end: its poster gives November 5, 6 and 7 too.
      const { issue } = await run(false, "art", { through: "2026-11-07" });
      expect(issue.happenings).toHaveLength(1);
      expect(issue.happenings[0]).toMatchObject({ section: "multi-weekend", through: "2026-11-07", dayLabel: "Fri 7p & 9p, Sat 7p, Sun 6p through Nov 7" });
      expect(issue.happenings[0]!.starts).toEqual(["2026-10-23T19:00", "2026-10-23T21:00", "2026-10-24T19:00", "2026-10-25T18:00"]);
    });

    // Run 32: matching named Balt Show Place's linkless listing the whole of BmoreArt's Friday and Saturday ones.
    // `friday`: the time BmoreArt's page gives Friday, none as run 32's; `saturday`: Balt Show Place lists Sat 7p.
    // `place`: as run 33, BmoreArt's listing leads, no whole, the place lookup wired, and this the place verdict of the check.
    // `artAddress`: the address BmoreArt's listings give, none as run 33's.
    const asRun32 = async ({ friday = null, saturday = true, place, artAddress = null }: { friday?: string | null; saturday?: boolean; place?: object; artAddress?: string | null } = {}) => {
      const detail = "https://bmoreart.test/events/the-orb-of-pondering?instance=1";
      const inputs: CollateInput[] = [
        { source: source("bsp", "https://bsp.test/"), state: "ok", listings: file("bsp", [listing({ title: "Baltimore Rock Opera Society: The Orb of Pondering", start: "2026-10-23", end: saturday ? "2026-10-24" : null, weekendStarts: ["2026-10-23T19:00", ...(saturday ? ["2026-10-24T19:00"] : [])], occurs: "performances", venue: "Zion Church", address: "400 E Lexington St", sourceText: "Baltimore Rock Opera Society: The Orb of Pondering. 7PM, $25 @ Zion Church (400 E Lexington St)" })]) },
        {
          source: source("bmoreart", "https://bmoreart.test/events"),
          state: "ok",
          listings: file("bmoreart", [1, 2].map((n) => listing({ title: "The Orb of Pondering: A BROS Tabletopera", start: `2026-10-2${2 + n}`, occurs: "performances", venue: "Baltimore Rock Opera Society", address: artAddress, primaryUrls: [{ n, url: `https://bmoreart.test/events/the-orb-of-pondering?instance=${n}` }], sourceText: "The Orb of Pondering: A BROS Tabletopera Baltimore Rock Opera Society" }))),
        },
      ];
      const page: TgifExtracted = { title: "The Orb of Pondering | BmoreArt", finalUrl: detail, text: "The Orb of Pondering: A BROS Tabletopera. October 23, 2026. There are two shows a night. The October 25 6PM show will feature the understudy cast.", links: [], images: [] };
      const occurrencesRead: string[] = [];
      const checksAsked: string[] = [];
      const reading = {
        ...deps(async (call) => {
          const kind = JSON.stringify(call.schema);
          if (isCheck(call.schema)) return checksAsked.push(call.user), place ? { ...CHECKED_OK, place } : CHECKED_OK;
          if (kind.includes('"groups"')) {
            const ids = [...call.user.matchAll(/^(\S+) \(from /gm)].map((m) => m[1]!);
            if (place) return { groups: [{ ids, reason: "one show" }], standing: [] };
            return { groups: [{ ids, whole: "bsp:0", reason: "the Baltimore Rock Opera Society venue name identifies the presenter, the other gives the performance location" }], standing: [] };
          }
          if (kind.includes('"occurrences"')) return occurrencesRead.push(call.user), { occurrences: [{ date: "2026-10-23", start: friday, end: null }, { date: "2026-10-25", start: "18:00", end: null }] };
          // Run 33's description named the church.
          return { blurb: "A tabletop rock opera.", people: [], place: place ? "Zion Church" : null };
        }),
        // A start search wired, never asked here: every day the card keeps has a time.
        describe: async () => ({ text: "", grounded: true, citations: [] }),
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          return url === detail ? { ok: true, finalUrl: url, title: page.title, warnings: [], extracted: page } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      };
      const lookedUp: string[] = [];
      const lookUp = async (name: string, address: string | null) => {
        lookedUp.push(name);
        const church = address?.startsWith("400 E Lexington") ?? false;
        return { id: 1, address: "places:x", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", matched_at: "x", source: "places", name: church ? "Zion Church" : name, formatted_address: church ? "400 E Lexington St, Baltimore, MD 21202, USA" : "3304 Greenmount Ave, Baltimore, MD 21218, USA", google_place_id: null, maps_url: null, inCity: true, county: "coordinates" } as never;
      };
      return { ...(await collate({ ...reading, ...(place ? { place: lookUp } : {}) }, WEEKEND, place ? inputs.reverse() : inputs)), detail, occurrencesRead, lookedUp, checksAsked };
    };

    it("never takes one listing for the whole of the show's others, so their pages and performances are read", async () => {
      const { issue, counts, detail, occurrencesRead } = await asRun32();
      expect(issue.happenings).toHaveLength(1);
      const [card] = issue.happenings;
      // BmoreArt's detail page read, its Sunday kept, and Balt Show Place's Saturday, which that page leaves out.
      expect(reads.some((r) => r.endsWith(detail))).toBe(true);
      expect(occurrencesRead).toHaveLength(1);
      expect(card).toMatchObject({ title: "Baltimore Rock Opera Society: The Orb of Pondering", venue: "Zion Church", dayLabel: "Fri 7p (also Sat 7p, Sun 6p)" });
      expect(counts.timeCalls).toBe(0);
      // One show's listings, no festival: no "a festival's parts" note.
      expect(card!.notes ?? []).not.toContainEqual(expect.objectContaining({ reason: "a festival's parts are joined to it" }));
    });

    it("keeps its page's time on a day its page gives, and only a listed time on a day it leaves out", async () => {
      // The page's Friday time wins over the listing's that day.
      expect((await asRun32({ friday: "20:00" })).issue.happenings[0]!.dayLabel).toBe("Fri 8p (also Sat 7p, Sun 6p)");
      // A day only listed without a time, which its page leaves out, is not added, nor its time searched.
      const { issue, counts } = await asRun32({ saturday: false });
      expect(issue.happenings[0]!.dayLabel).toBe("Fri 7p (also Sun 6p)");
      expect(counts.timeCalls).toBe(0);
    });

    // Run 33's check: BmoreArt's venue, the company, at its own address, called the place.
    const companyPlace = (venue: string) => ({ verdict: "wrong", venue, named: true, ownVenue: null, disagree: false, outside: false, reason: `BmoreArt names ${venue} as the venue and gives its address as 3304 Greenmount Avenue, rather than Zion Church.` });

    it("takes the company that presents it, named for its venue, for no contradiction of its place", async () => {
      const { issue, counts, lookedUp } = await asRun32({ place: companyPlace("Baltimore Rock Opera Society") });
      const [card] = issue.happenings;
      // As run 33's: BmoreArt's title; Balt Show Place's venue and address (plan c8baf88), never the company's.
      expect(card).toMatchObject({ title: "The Orb of Pondering: A BROS Tabletopera", venue: "Zion Church", address: "400 E Lexington St", dayLabel: "Fri 7p (also Sat 7p, Sun 6p)" });
      expect(card!.flags?.map((f) => f.kind) ?? []).not.toContain("check-unresolved");
      // The card's place as run 33's, and the check's company never looked up again nor taken for it.
      expect(card!.place).toMatchObject({ name: "Zion Church", address: "400 E Lexington St, Baltimore, MD 21202, USA" });
      expect(lookedUp).toEqual(["Zion Church"]);
      expect(counts).toMatchObject({ checkPresenterPlaces: 1, checkFixes: "" });
      // Named as its own page's venue, the two said to disagree: the same.
      const own = await asRun32({ place: { ...companyPlace("Baltimore Rock Opera Society"), venue: null, ownVenue: "Baltimore Rock Opera Society", disagree: true } });
      expect(own.issue.happenings[0]!.flags?.map((f) => f.kind) ?? []).not.toContain("check-unresolved");
      expect(own.counts.checkPresenterPlaces).toBe(1);
      // Another venue called its place, or its own page's, still is the owner's to judge.
      for (const place of [companyPlace("The Ottobar"), { ...companyPlace("Baltimore Rock Opera Society"), ownVenue: "The Ottobar", disagree: true }]) {
        const other = await asRun32({ place });
        expect(other.issue.happenings[0]!.flags).toContainEqual(expect.objectContaining({ kind: "check-unresolved", reason: expect.stringMatching(/^place: /) }));
        expect(other.counts.checkPresenterPlaces).toBe(0);
      }
    });

    it("never gives the card the company's venue or address, though the company's listing leads", async () => {
      const { issue, checksAsked } = await asRun32({ place: companyPlace("Baltimore Rock Opera Society"), artAddress: "3304 Greenmount Avenue" });
      expect(issue.happenings[0]).toMatchObject({ title: "The Orb of Pondering: A BROS Tabletopera", venue: "Zion Church", address: "400 E Lexington St" });
      expect(checksAsked[0]).toContain("Venue as listed: Zion Church\nAddress as listed: 400 E Lexington St");
    });

    it("keeps the first listing's venue when two give the venue one's title names: that venue is its place", async () => {
      // A third listing's other venue is not taken over them.
      const both = [listing({ title: "Ghost Night", start: "2026-10-24T19:00", venue: "Creative Alliance", address: "3134 Eastern Ave" }), listing({ title: "Creative Alliance presents: Ghost Night", start: "2026-10-24T19:00", venue: "Creative Alliance", address: "3134 Eastern Ave" }), listing({ title: "Ghost Night", start: "2026-10-24T19:00", venue: "The Patterson", address: "3134 Eastern Avenue" })];
      const grouping: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [{ ids: ["guide:0", "guide:1", "guide:2"], reason: "one show" }], standing: [] } : model(call));
      const { issue } = await collate(deps(grouping), WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", both) }]);
      expect(issue.happenings).toHaveLength(1);
      expect(issue.happenings[0]).toMatchObject({ venue: "Creative Alliance", address: "3134 Eastern Ave" });
    });

    it("takes the company for its venue so after the cards are merged, and never on a listing of the company's own", async () => {
      // Blocking again merges BmoreArt's card with Balt Show Place's, then its check calls the company the place.
      const merged = await run(true, null, { unanswered: true, artPlace: companyPlace("Baltimore Rock Opera Society") });
      expect(merged.counts).toMatchObject({ mergedAgain: 1, checkPresenterPlaces: 1 });
      expect(merged.issue.happenings[0]!.flags?.map((f) => f.kind) ?? []).not.toContain("check-unresolved");
      // One listing, the company's name in its title and at its venue: the company is its place, called wrong for the owner.
      const ask: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, place: companyPlace("Baltimore Rock Opera Society") } : JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A tabletop rock opera.", people: [], place: "Zion Church" });
      const alone = await collate(deps(ask), WEEKEND, [{ source: source("bsp", "https://bsp.test/"), state: "ok", listings: file("bsp", [listing({ title: "Baltimore Rock Opera Society: The Orb of Pondering", start: "2026-10-23T19:00", venue: "Baltimore Rock Opera Society", address: "400 E Lexington St" })]) }]);
      expect(alone.issue.happenings[0]!.flags).toContainEqual(expect.objectContaining({ kind: "check-unresolved", reason: expect.stringMatching(/^place: BmoreArt names Baltimore Rock Opera Society/) }));
      expect(alone.counts.checkPresenterPlaces).toBe(0);
    });

    it("still takes a festival's own listing for its whole, its part at the park its name names", async () => {
      const fest = [listing({ title: "Patterson Park Harvest Fest", start: "2026-10-24T11:00", end: "2026-10-25", venue: "Patterson Park" }), listing({ title: "Harvest Fest: the pie contest", start: "2026-10-24T14:00", venue: "Patterson Park" })];
      const grouping: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [{ ids: ["guide:0", "guide:1"], whole: "guide:0", reason: "the festival and a part" }], standing: [] } : model(call));
      const { issue } = await collate(deps(grouping), WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", fest) }]);
      expect(issue.happenings.map((h) => h.title)).toEqual(["Patterson Park Harvest Fest"]);
      expect(issue.happenings[0]!.notes).toContainEqual({ kind: "merged", reason: "a festival's parts are joined to it", tried: [] });
    });

    it("keeps them two when both are judged two", async () => {
      const { issue } = await run(false, null);
      expect(issue.happenings.map((h) => [h.venue, h.dayLabel]).sort()).toEqual([["Baltimore Rock Opera Society", "Fri 7p (also 9p, Sun 6p)"], ["Zion Church", "Fri 7p (also Sat 7p)"]]);
    });
  });

  it("reads occurrences from the page's words when it declares none, from its ticket page when it gives none, and keeps the listing's date without either", async () => {
    const page = (title: string, text: string, links: { n: number; url: string; text: string }[] = []) => ({ title, finalUrl: "x", text, links, images: [] });
    const pages: Record<string, TgifExtracted> = {
      "https://hall.test/choir": page("The Choir at the Hall", "The Choir sings on Friday, October 23 at 8 p.m. and Saturday at 11 a.m."),
      "https://club.test/trio": page("The Trio at the Club", "The Trio. Buy tickets ⟦1⟧", [{ n: 1, url: "https://www.eventbrite.com/e/trio" , text: "Buy tickets" }]),
      "https://www.eventbrite.com/e/trio": page("The Trio — Eventbrite", "The Trio at the Club. Sat, Oct 24, 9:30 PM.") as TgifExtracted,
      "https://hall.test/poets": page("The Poets at the Hall", "The Poets read. Bring a friend."),
    };
    const inputs3: CollateInput[] = [{
      source: source("venue", "https://guide.test/events"),
      state: "ok",
      listings: file("venue", [
        listing({ venue: "The Hall", title: "The Choir", start: "2026-10-23", primaryUrls: [{ n: 1, url: "https://hall.test/choir" }] }),
        listing({ venue: "The Hall", title: "The Trio", start: "2026-10-24", primaryUrls: [{ n: 2, url: "https://club.test/trio" }] }),
        listing({ venue: "The Hall", title: "The Poets", start: "2026-10-25T18:00", primaryUrls: [{ n: 3, url: "https://hall.test/poets" }] }),
      ]),
    }];
    const asked2: string[] = [];
    const ask: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (schema.includes('"groups"')) return { groups: [], standing: [] };
      if (schema.includes('"occurrences"')) {
        asked2.push(/Happening: (.+)/.exec(call.user)![1]!);
        if (call.user.includes("The Choir sings")) return { occurrences: [{ date: "2026-10-23", start: "11:00" }, { date: "2026-10-23", start: "20:00" }, { date: "2026-10-24", start: "11:00" }, { date: "2026-10-31", start: "20:00" }, { date: "2026-02-30", start: "20:00" }] };
        if (call.user.includes("Sat, Oct 24, 9:30 PM")) return { occurrences: [{ date: "2026-10-24", start: "21:30" }] };
        return { occurrences: [] };
      }
      return { blurb: "A fine thing to see." };
    };
    const reading = {
      ...deps(ask),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, inputs3);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, h]));
    // Friday's 11 a.m. is over for a 2:30 p.m. arrival; next week's is outside the weekend.
    expect(by["The Choir"]!.dayLabel).toBe("Fri 8p (also Sat 11a)");
    expect(by["The Trio"]!.dayLabel).toBe("Sat 9:30p");
    // The Poets' page gives no dates: no call made for it, the listing's own start stands.
    expect(by["The Poets"]!.dayLabel).toBe("Sun 6p");
    expect(asked2).toEqual(["The Choir", "The Trio"]);
    // Ordered by the occurrences: the Choir on Friday evening first.
    expect(issue.happenings.map((h) => h.title)).toEqual(["The Choir", "The Trio", "The Poets"]);
    expect(counts).toMatchObject({ labelsFromOccurrences: 2, occurrenceCalls: 2, occurrencesDeclared: 0 });
  });

  /** Issue 5: bmoreart's listings link its own page and the venue's home page; the home page was taken for the primary, and the detail hop never ran. */
  it("never takes a venue's home page or list page for the happening's own, so the curator's detail page is read instead", async () => {
    const art = source("bmoreart", "https://bmoreart.test/events");
    const pages: Record<string, TgifExtracted> = {
      "https://bmoreart.test/events/sweeney-todd?instance=1": { title: "Sweeney Todd | BmoreArt", finalUrl: "x", text: "Sweeney Todd. More ⟦1⟧ Tickets ⟦2⟧ Donate ⟦3⟧", links: [{ n: 1, url: "https://www.vagabond.test/shows/sweeney-todd", text: "Vagabond Players" }, { n: 2, url: "https://app.arts-people.com/index.php?performance=907670&show=sweeney-todd", text: "Tickets" }, { n: 3, url: "https://givebutter.com/vagabond", text: "Donate" }], images: [] },
      "https://www.vagabond.test/": { title: "Vagabond Players — Sweeney Todd now playing", finalUrl: "x", text: "Sweeney Todd now playing. Donate ⟦1⟧", links: [{ n: 1, url: "https://givebutter.com/vagabond", text: "Tickets and donations" }], images: [] },
      "https://www.vagabond.test/shows/sweeney-todd": { title: "Sweeney Todd: The Demon Barber of Fleet Street", finalUrl: "x", text: "Sweeney Todd: The Demon Barber of Fleet Street.", links: [], images: [] },
    };
    // The Rocky Horror Show: a donation page that says "Tickets", and its home page; neither is its ticket companion.
    pages["https://bmoreart.test/events/rocky-horror?instance=2"] = { title: "Rocky Horror | BmoreArt", finalUrl: "x", text: "The Rocky Horror Show ⟦1⟧ ⟦2⟧ ⟦3⟧", links: [{ n: 1, url: "https://www.ironcrow.test/rocky-horror", text: "Iron Crow" }, { n: 2, url: "https://givebutter.com/iron-crow", text: "Tickets" }, { n: 3, url: "https://www.ironcrow.test/", text: "Buy tickets" }], images: [] };
    pages["https://www.ironcrow.test/rocky-horror"] = { title: "The Rocky Horror Show — Iron Crow", finalUrl: "x", text: "The Rocky Horror Show.", links: [], images: [] };
    const input: CollateInput = {
      source: art,
      state: "ok",
      listings: file("bmoreart", [listing({ title: "The Rocky Horror Show", start: "2026-10-24T22:00", venue: "Iron Crow", primaryUrls: [{ n: 4, url: "https://bmoreart.test/events/rocky-horror?instance=2" }] }), listing({ title: "Sweeney Todd: The Demon Barber of Fleet Street", start: "2026-10-24T20:00", venue: "Vagabond Players", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/sweeney-todd?instance=1" }, { n: 2, url: "https://www.vagabond.test/" }, { n: 3, url: "https://www.vagabond.test/events/" }] })]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A fine thing to see." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue } = await collate(reading, WEEKEND, [input]);
    expect(reads).toContain("anon https://bmoreart.test/events/sweeney-todd?instance=1");
    expect(reads).toContain("anon https://www.vagabond.test/shows/sweeney-todd");
    expect(reads).not.toContain("anon https://www.vagabond.test/");
    // Its own page, and its ticket office; a donation page is no ticket companion.
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, h]));
    expect(by["Sweeney Todd: The Demon Barber of Fleet Street"]).toMatchObject({ primaryUrl: "https://www.vagabond.test/shows/sweeney-todd", ticketUrl: "https://app.arts-people.com/index.php?performance=907670&show=sweeney-todd" });
    expect(by["The Rocky Horror Show"]).toMatchObject({ primaryUrl: "https://www.ironcrow.test/rocky-horror" });
    expect(by["The Rocky Horror Show"]!.ticketUrl).toBeUndefined();
  });

  /** Assembly 7: bmoreart's listings gave no end, so The Pansy Hour and Sweeney Todd read as one-weekend, and their labels lost their clocks. */
  it("dates a happening from its curator's detail page when it has no page of its own, and finds a run by those dates", async () => {
    const art = source("bmoreart", "https://bmoreart.test/events");
    const detail = (title: string, text: string): TgifExtracted => ({ title: `${title} | BmoreArt`, finalUrl: "x", text, links: [], images: [] });
    const pages: Record<string, TgifExtracted> = {
      "https://bmoreart.test/events/pansy-hour": detail("The Pansy Hour", "The Pansy Hour. Fridays and Saturdays at 7:30 p.m., Sundays at 2 p.m., October 9 through October 31."),
      "https://bmoreart.test/events/talk": detail("An artist talk", "An artist talk, Saturday, October 24, 4:30 p.m."),
    };
    const input: CollateInput = {
      source: art,
      state: "ok",
      listings: file("bmoreart", [
        listing({ venue: "The Hall", title: "The Pansy Hour", start: "2026-10-23", occurs: "performances", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/pansy-hour" }] }),
        listing({ venue: "The Hall", title: "An artist talk", start: "2026-10-24", occurs: "once", primaryUrls: [{ n: 2, url: "https://bmoreart.test/events/talk" }] }),
      ]),
    };
    const ask: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (schema.includes('"groups"')) return { groups: [], standing: [] };
      if (schema.includes('"occurrences"')) {
        if (call.user.includes("Pansy")) return { occurrences: ["2026-10-09", "2026-10-23", "2026-10-24", "2026-10-30", "2026-10-31"].map((date) => ({ date, start: "19:30" })).concat([{ date: "2026-10-25", start: "14:00" }]) };
        return { occurrences: [{ date: "2026-10-24", start: "16:30" }] };
      }
      return { blurb: "A fine thing to see." };
    };
    const reading = {
      ...deps(ask),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, [h.section, h.dayLabel, h.through ?? null]]));
    expect(by).toEqual({
      "The Pansy Hour": ["multi-weekend", "Fri-Sat 7:30p, Sun 2p through Oct 31", "2026-10-31"],
      "An artist talk": ["one-weekend", "Sat 4:30p", null],
    });
    expect(counts).toMatchObject({ runsFromOccurrences: 1, labelsFromOccurrences: 2, occurrenceCalls: 2 });
  });

  /** Assembly 7: the Beat links venues' calendars, the sponsor's site the archive names; read once for its own page (the sponsor-list card). */
  it("links a happening with no page of its own to its sponsor's site or calendar, read once, before its curator's link", async () => {
    const beat = source("beat", "https://beat.test/events");
    const input: CollateInput = {
      source: beat,
      state: "ok",
      listings: file("beat", [
        listing({ title: "Death Of Summer", start: "2026-10-23T19:00", venue: "Metro", primaryUrls: [{ n: 1, url: "https://www.instagram.com/p/xyz" }, { n: 3, url: "https://www.ticketmaster.com/" }, { n: 2, url: "http://metrobmore.test/events" }] }),
        // A curator's own home page is no sponsor's.
        listing({ title: "A reading", start: "2026-10-24T19:00", venue: "Library", primaryUrls: [{ n: 5, url: "https://beat.test/" }, { n: 4, url: "https://beat.test/a-reading" }] }),
      ]),
    };
    const { issue, counts } = await collate(deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A show." })), WEEKEND, [input]);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, [h.primaryUrl, h.primaryFrom]]));
    expect(by).toEqual({ "Death Of Summer": ["http://metrobmore.test/events", "sponsor-site"], "A reading": [null, undefined] });
    // The calendar is read once, for its own page (none here: it failed), and not again for a picture.
    expect(reads.filter((r) => r === "anon http://metrobmore.test/events")).toHaveLength(1);
    expect(counts).toMatchObject({ sponsorListReads: 0, ownFromSponsorList: 0, sponsorPictureReads: 0, picturesGatheredSponsor: 0 });
    expect(counts.primariesFromSponsorSite).toBe(1);
  });

  /** Plan 0e3f35b, the third ruling: the run's canonical set, recorded through worker one's replaceBmoretgifListingsOn. */
  it("records the run's happenings and their listings in the registry, and a second run of the Friday replaces them", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      // The archive's record of the same page is evidence of the past, never patched.
      const archived = store.addBmoretgifHappening({ sponsor_host: "gallery.test", title: "", first_seen: "2025-10-24", last_seen: "2025-10-24", kind: "one-weekend", primary_url: "https://gallery.test/opening", ticket_url: null, youtube_url: null, place_id: null, decided_by: "archive", notes: null });
      const recorded = () => {
        const rows = store.bmoretgifListingsOn(WEEKEND.fri);
        return Object.fromEntries(
          [...new Set(rows.map((l) => l.happening_id))].map((id) => {
            const h = store.bmoretgifHappening(id)!;
            return [h.title, { id, kind: h.kind, host: h.sponsor_host, primary: h.primary_url, by: h.decided_by, sources: rows.filter((l) => l.happening_id === id).map((l) => l.source).sort() }];
          }),
        );
      };
      const first = await collate({ ...deps(model), store }, WEEKEND, inputs);
      expect(first.counts).toMatchObject({ registryHappenings: 3, registryListings: 5, registryDeleted: 0, registryOrphans: 0, registryWriteFailed: false });
      const once = recorded();
      // Its sponsor's host is its link's, as the archive's link line was; the exhibition and the walk link their curators.
      expect(once).toEqual({
        "Opening Night at the Gallery": { id: expect.any(Number), kind: "one-weekend", host: "gallery.test", primary: "https://gallery.test/opening", by: "collation", sources: ["bmoreart", "fishbowl"] },
        "All-month show": { id: expect.any(Number), kind: "exhibition", host: "bmoreart.test", primary: "https://bmoreart.test/events", by: "collation", sources: ["bmoreart"] },
        // A curator's listing is never its main link (f77a7c1): recorded with none, found again by its title.
        "Harbor history walk": { id: expect.any(Number), kind: "one-weekend", host: "", primary: null, by: "collation", sources: ["banner", "banner"] },
      });
      expect(once["Opening Night at the Gallery"]!.id).not.toBe(archived);
      expect(store.bmoretgifHappening(archived)).toMatchObject({ decided_by: "archive", title: "", last_seen: "2025-10-24" });
      // Again: the same records, no second copy; the opening found by its own page though its curators retitled it.
      const retitled = inputs.map((input) => (input.listings ? { ...input, listings: { ...input.listings, listings: input.listings.listings.map((l) => (l.title.startsWith("Opening") ? { ...l, title: "Gallery opening night" } : l)) } } : input));
      const second = await collate({ ...deps(model), store }, WEEKEND, retitled);
      expect(second.counts).toMatchObject({ registryHappenings: 3, registryListings: 5, registryDeleted: 5, registryOrphans: 0 });
      const twice = recorded();
      expect(twice["Gallery opening night"]!.id).toBe(once["Opening Night at the Gallery"]!.id);
      expect(twice["Harbor history walk"]).toEqual(once["Harbor history walk"]);
      // A source this run did not re-read keeps its listings (c73c40a): the walk stays.
      const kept = await collate({ ...deps(model), store }, WEEKEND, inputs.filter((input) => input.source.id !== "banner"));
      expect(kept.counts).toMatchObject({ registryHappenings: 2, registryListings: 3, registryDeleted: 3, registryOrphans: 0 });
      expect(recorded()["Harbor history walk"]).toEqual(once["Harbor history walk"]);
      // Re-read and no longer listing it, the walk goes, with its listings; the archive's stays.
      const third = await collate({ ...deps(model), store }, WEEKEND, inputs.map((input) => (input.source.id === "banner" ? { ...input, listings: { ...input.listings!, listings: [] } } : input)));
      expect(third.counts).toMatchObject({ registryHappenings: 2, registryListings: 3, registryDeleted: 5, registryOrphans: 1 });
      expect(Object.keys(recorded()).sort()).toEqual(["All-month show", "Opening Night at the Gallery"]);
      expect(store.bmoretgifHappening(once["Harbor history walk"]!.id)).toBeNull();
      expect(store.bmoretgifHappening(archived)).not.toBeNull();

      // Two of a run's happenings never share one earlier record: two open mics on one host, one record before.
      const before = store.addBmoretgifHappening({ sponsor_host: "beat.test", title: "Open mic", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: "https://beat.test/open-mic", ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      const mics: CollateInput = {
        source: source("beat", "https://beat.test/events"),
        state: "ok",
        listings: file("beat", [
          listing({ title: "Open mic", start: "2026-10-23T20:00", venue: "Bar One", primaryUrls: [{ n: 1, url: "https://beat.test/open-mic" }] }),
          listing({ title: "Open mic", start: "2026-10-25T19:00", venue: "Cafe Two", primaryUrls: [{ n: 2, url: "https://beat.test/open-mic-2" }] }),
        ]),
      };
      const fourth = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "Bring a song." })), store }, WEEKEND, [mics]);
      expect(fourth.issue.happenings).toHaveLength(2);
      // The Beat's alone: the other sources, not re-read here, keep theirs (c73c40a).
      const ids = [...new Set(store.bmoretgifListingsOn(WEEKEND.fri).filter((l) => l.source === "beat").map((l) => l.happening_id))];
      expect(ids).toHaveLength(2);
      expect(ids).toContain(before);
    } finally {
      store.close();
    }
  });

  /** The manager's ruling on run 43: 2417 "Swing Night." (first seen 10-23) was rewritten with the extraction's stray stop. */
  it("finds a record titled with a stray stop by its title without it, and writes the title back clean, its history kept", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const earlier = store.addBmoretgifHappening({ sponsor_host: "tumblr.com", title: "Swing Night.", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: "https://baltshowplace.tumblr.com/", ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      const showplace: CollateInput = {
        source: source("baltshowplace", "https://baltshowplace.tumblr.com/"),
        state: "ok",
        listings: file("baltshowplace", [listing({ title: "Swing Night", start: "2026-10-23T19:00", venue: "Mobtown Ballroom", sourceText: "Swing Night. 7PM, $10 @ Mobtown Ballroom" })]),
      };
      const { issue, counts } = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "Dance all night." })), store }, WEEKEND, [showplace]);
      expect(issue.happenings.map((h) => [h.title, h.primaryFrom])).toEqual([["Swing Night", undefined]]);
      expect(counts).toMatchObject({ registryHappenings: 1, registryWriteFailed: false });
      const ids = [...new Set(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.happening_id))];
      expect(ids).toEqual([earlier]);
      // Found under the curator's host it was given before; recorded now with no main link (f77a7c1).
      expect(store.bmoretgifHappening(earlier)).toMatchObject({ title: "Swing Night", first_seen: "2026-10-16", last_seen: WEEKEND.fri, sponsor_host: "", primary_url: null });
      expect(store.bmoretgifHappeningsByHost("tumblr.com")).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  /** The manager's ruling on run 44: 2809 kept "… at Peabody Heights" before 42e365e cut a title's own venue. */
  it("finds a record titled with the card's venue after \"at\" by its title without it; one whose cut form differs is not its", async () => {
    for (const [kept, found] of [
      ["Halloween Costume and Dance Party at Peabody Heights", true],
      ["Halloween Costume and Dance Party at Peabody Heights Rooftop", false],
    ] as const) {
      const store = new Store(join(dir, `registry-${found}.sqlite`));
      try {
        const earlier = store.addBmoretgifHappening({ sponsor_host: "tumblr.com", title: kept, first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: "https://baltshowplace.tumblr.com/", ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
        const showplace: CollateInput = {
          source: source("baltshowplace", "https://baltshowplace.tumblr.com/"),
          state: "ok",
          listings: file("baltshowplace", [listing({ title: "Halloween Costume and Dance Party at Peabody Heights", start: "2026-10-23T20:00", venue: "Peabody Heights", sourceText: "Halloween Costume and Dance Party. 8PM @ Peabody Heights" })]),
        };
        const { issue } = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "Dress up and dance." })), store }, WEEKEND, [showplace]);
        expect(issue.happenings.map((h) => h.title)).toEqual(["Halloween Costume and Dance Party"]);
        const ids = [...new Set(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.happening_id))];
        expect(ids.includes(earlier)).toBe(found);
        // Found under the curator's host it was given before (f77a7c1), then recorded with no main link.
        expect(store.bmoretgifHappeningsByHost("tumblr.com")).toHaveLength(found ? 0 : 1);
        expect(store.bmoretgifHappeningsByHost("")).toHaveLength(1);
        if (found) expect(store.bmoretgifHappening(earlier)).toMatchObject({ title: "Halloween Costume and Dance Party", first_seen: "2026-10-16", last_seen: WEEKEND.fri });
        else expect(store.bmoretgifHappening(earlier)).toMatchObject({ title: kept, last_seen: "2026-10-16" });
      } finally {
        store.close();
      }
    }
  });

  /** Plan 65eb0a4, the first ruling: assembly 7's ticket hops reached three reCAPTCHA pages; a hop follows an allowlist. */
  it("hops to tickets only on a ticketing site or the sponsor's own site, never to a giving, raffle or booking flow", async () => {
    const beat = source("beat", "https://beat.test/events");
    const pages: Record<string, TgifExtracted> = {
      // Its own page links a giving form and a booking flow, both saying tickets, and its own box office.
      // Its declared offer is a checkout: never its companion.
      "https://church.test/events/organ-recital": { title: "Organ Recital — St. Paul's", finalUrl: "x", text: "Organ Recital. ⟦1⟧ ⟦2⟧ ⟦3⟧", events: [{ name: "Organ Recital", startDate: "2026-10-24T19:00", endDate: null, venue: null, address: null, offers: ["https://church.test/checkout/organ-recital"], url: null }], links: [{ n: 1, url: "https://onrealm.org/stpaul/form/give/October", text: "Tickets" }, { n: 2, url: "https://www.opentable.com/booking/experiences-availability?rid=1", text: "Book tickets" }, { n: 3, url: "https://church.test/box-office/organ-recital", text: "Tickets" }], images: [] },
      "https://church.test/box-office/organ-recital": { title: "Organ Recital tickets", finalUrl: "x", text: "Organ Recital is sold out.", links: [], images: [] },
      // A raffle shop for its own page, and a stranger's ticket page: neither read.
      "https://hall.test/shows/band-night": { title: "Band Night — Hall", finalUrl: "x", text: "Band Night. ⟦1⟧", links: [{ n: 1, url: "https://tickets.stranger.test/e/band-night", text: "Tickets" }], images: [] },
    };
    const input: CollateInput = {
      source: beat,
      state: "ok",
      listings: file("beat", [
        listing({ title: "Organ Recital", start: "2026-10-24T19:00", venue: "St. Paul's", primaryUrls: [{ n: 1, url: "https://church.test/events/organ-recital" }] }),
        listing({ title: "Band Night", start: "2026-10-24T21:00", venue: "Hall", primaryUrls: [{ n: 2, url: "https://my.onecause.com/event/x/shop/raffle" }, { n: 3, url: "https://hall.test/shows/band-night" }] }),
      ]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A fine thing to see." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    expect(reads.filter((r) => /onrealm|opentable|onecause|stranger/.test(r))).toEqual([]);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, [h.section, h.ticketUrl ?? null]]));
    // Its own box office, read, says sold out; the stranger's page is its companion, shown, never read.
    expect(by).toEqual({ "Organ Recital": ["sold-out", "https://church.test/box-office/organ-recital"], "Band Night": ["one-weekend", "https://tickets.stranger.test/e/band-night"] });
    expect(counts).toMatchObject({ ticketReads: 1, ticketHopsRefused: 1 });
  });

  /** Plan 9e332f5: the issue as collated and each card's material kept; the Friday's live edits replayed on it. */
  it("keeps the collated issue and each card's material, and writes the issue with the Friday's edits replayed", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await collate({ ...deps(model), store }, WEEKEND, inputs);
      const opening = first.issue.happenings.find((h) => h.id === "2026-10-23-opening-night-at-the-gallery")!;
      const material = files.readMaterial(WEEKEND.fri, opening.id)!;
      expect(material.title).toBe(opening.title);
      expect(material.candidates).toEqual(opening.candidates);
      expect(material.links).toContain("https://gallery.test/opening");
      expect(material.links).toContain("https://bmoreart.test/e/opening");
      expect(material.texts.length).toBeGreaterThan(0);
      store.addBmoretgifEdit({ happening_id: opening.registryId!, friday: WEEKEND.fri, card_key: opening.id, kind: "exclude", before: {}, after: { excluded: true } });
      const again = await collate({ ...deps(model), store }, WEEKEND, inputs);
      expect(again.counts).toMatchObject({ editsApplied: 1, editsConflicted: 0, editsUnmatched: 0 });
      expect(again.issue.happenings.map((h) => h.id)).not.toContain(opening.id);
      expect(files.readIssue(WEEKEND.fri)!.excluded!.find((x) => x.id === opening.id)!.reason).toBe("operator");
      // The collated issue keeps it, so an undo is the card again.
      expect(files.readCollated(WEEKEND.fri)!.happenings.map((h) => h.id)).toContain(opening.id);
      // A degraded run's issue is never edited, nor are the good one's collated issue and material replaced.
      const collated = readFileSync(join(dir, WEEKEND.fri, "issue.collated.json"), "utf8");
      rmSync(join(dir, WEEKEND.fri, "material"), { recursive: true });
      const aside = await collate({ ...deps(model), store, degraded: true }, WEEKEND, inputs);
      expect(aside.counts.editsApplied).toBe(0);
      expect(aside.issue.happenings.map((h) => h.id)).toContain(opening.id);
      expect(readFileSync(join(dir, WEEKEND.fri, "issue.collated.json"), "utf8")).toBe(collated);
      expect(existsSync(join(dir, WEEKEND.fri, "material"))).toBe(false);
    } finally {
      store.close();
    }
  });

  /** Plan 589b9a4, item 7: the owner's standing preferences, applied before any model call of a card. */
  describe("the owner's standing preferences", () => {
    let store: Store;
    beforeEach(() => {
      store = new Store(join(dir, "registry.sqlite"));
    });
    afterEach(() => store.close());
    const prefer = (p: Pick<BmoretgifPreference, "key_kind" | "key" | "rule"> & { value?: unknown }) =>
      store.addBmoretgifPreference({ ...p, edit_id: store.addBmoretgifEdit({ happening_id: null, friday: WEEKEND.fri, card_key: "2026-10-23-made-it", kind: "exclude", before: {}, after: {} }) });
    const OPENING = "2026-10-23-opening-night-at-the-gallery";
    const WALK = "2026-10-24-harbor-history-walk";

    it("never takes a barred host's page as a primary, nor reads it, and names the preference on the card", async () => {
      const id = prefer({ key_kind: "sponsor_host", key: "gallery.test", rule: "never-primary" });
      const { issue, counts } = await collate({ ...deps(model), store }, WEEKEND, inputs);
      const opening = issue.happenings.find((h) => h.id === OPENING)!;
      // Its own page barred, its curator's listing is no main link either (f77a7c1).
      expect(opening.primaryUrl).toBeNull();
      expect(opening.preferences).toEqual([id]);
      expect(reads.filter((r) => r.includes("gallery.test"))).toEqual([]);
      expect(counts.preferencesNeverPrimary).toBe(1);
      expect(issue.happenings.find((h) => h.id === WALK)!.preferences).toBeUndefined();
    });

    it("leaves out what the owner always leaves out, unless included this Friday", async () => {
      const id = prefer({ key_kind: "curator", key: "banner", rule: "exclude" });
      const first = await collate({ ...deps(model), store }, WEEKEND, inputs);
      expect(first.issue.happenings.map((h) => h.id)).toEqual([OPENING]);
      expect(first.issue.excluded!.find((x) => x.id === WALK)).toMatchObject({ reason: "preference", why: "you always leave these out", preferences: [id] });
      expect(first.counts.preferencesExcluded).toBe(1);
      store.addBmoretgifEdit({ happening_id: null, friday: WEEKEND.fri, card_key: WALK, kind: "include", before: {}, after: { excluded: false } });
      const again = await collate({ ...deps(model), store }, WEEKEND, inputs);
      expect(again.issue.happenings.find((h) => h.id === WALK)).toMatchObject({ overrode: "preference", edited: { kinds: ["include"] } });
    });

    it("places a happening in the section the owner always gives it", async () => {
      const id = prefer({ key_kind: "venue", key: "fells point pier", rule: "section", value: "multi-weekend" });
      // One not a section is no preference.
      prefer({ key_kind: "venue", key: "The Gallery", rule: "section", value: "elsewhere" });
      const { issue, counts } = await collate({ ...deps(model), store }, WEEKEND, inputs);
      expect(issue.happenings.find((h) => h.id === WALK)).toMatchObject({ section: "multi-weekend", through: "2026-10-25", preferences: [id] });
      expect(issue.happenings.find((h) => h.id === OPENING)!.section).toBe("one-weekend");
      expect(counts.preferencesSection).toBe(1);
    });

    it("leaves out to the standing section a happening the owner always moves there (030a00d (g))", async () => {
      const id = prefer({ key_kind: "venue", key: "fells point pier", rule: "section", value: "standing" });
      const { issue, counts } = await collate({ ...deps(model), store }, WEEKEND, inputs);
      expect(issue.happenings.map((h) => h.id)).toEqual([OPENING]);
      expect(issue.excluded!.find((x) => x.id === WALK)).toMatchObject({ reason: "standing", detail: "you moved it to standing", preferences: [id] });
      expect(issue.standing).toEqual([{ title: "Harbor history walk", venue: "Fells Point pier", words: "", links: ["https://www.thebanner.test/walk"], starts: ["2026-10-24T10:00", "2026-10-25T10:00"], lastSeen: WEEKEND.fri, from: "operator" }]);
      expect(counts).toMatchObject({ preferencesSection: 1, excludedStanding: 1 });
      // Placed, its point too (plan e057b71).
      const pier = { place: async () => ({ id: 6, address: "places:pier", state: "placed", matched_address: null, lat: 39.28, lon: -76.59, geoid: "24510", matched_at: "x", source: "places", name: "Fells Point pier", formatted_address: "1 Pier", google_place_id: "g6", maps_url: "https://maps.test/?cid=6", inCity: true, county: "coordinates" }) as never };
      expect((await collate({ ...deps(model), ...pier, store }, WEEKEND, inputs)).issue.standing!.find((s) => s.from === "operator")).toMatchObject({ coords: { lat: 39.28, lng: -76.59 } });
      // Its registry row standing, as one judged so.
      expect(store.bmoretgifHappening(issue.excluded!.find((x) => x.id === WALK)!.registryId!)).toMatchObject({ kind: "standing" });
      // Its words saying it repeats: its rule's words, its repeat saved.
      const weekly = inputs.map((input) => ({ ...input, listings: input.listings && { ...input.listings, listings: input.listings.listings.map((l) => (/harbor/i.test(l.title) ? { ...l, sourceText: "A walk through the harbor's history, every weekend morning: each Saturday and Sunday." } : l)) } }));
      const again = await collate({ ...deps(model), store }, WEEKEND, weekly);
      expect(again.issue.standing![0]).toMatchObject({ title: "Harbor history walk", words: "weekly Sat 10a" });
      expect(store.bmoretgifRepeat(again.issue.excluded!.find((x) => x.id === WALK)!.registryId!)).toMatchObject({ recurs: "weekly", words: "weekly Sat 10a" });
      // Judged already (its calendar's monthly repeat): that repeat over its words'.
      const monthly = weekly.map((input) => ({ ...input, listings: input.listings && { ...input.listings, listings: input.listings.listings.map((l) => (/harbor/i.test(l.title) ? { ...l, recurs: "monthly-by-weekday" as const } : l)) } }));
      const judged = await collate({ ...deps(model), store }, WEEKEND, monthly);
      expect(store.bmoretgifRepeat(judged.issue.excluded!.find((x) => x.id === WALK)!.registryId!)).toMatchObject({ recurs: "monthly", words: "monthly fourth Sat 10a" });
    });

    it("crops a sponsor's pictures first, the look shown what the crop kept", async () => {
      const id = prefer({ key_kind: "sponsor_host", key: "gallery.test", rule: "crop", value: { x: 0, y: 0, w: 1, h: 0.8 } });
      const crops: unknown[] = [];
      const base = deps(model);
      const { issue, counts } = await collate({ ...base, store, reencode: (async (...a: Parameters<typeof base.reencode>) => (crops.push(a[4]), base.reencode(...a))) as never }, WEEKEND, inputs);
      const opening = issue.happenings.find((h) => h.id === OPENING)!;
      expect(opening.image).toMatchObject({ source: "primary", crop: { x: 0, y: 0, w: 1, h: 0.8 } });
      expect(opening.preferences).toEqual([id]);
      expect(crops).toContainEqual({ x: 0, y: 0, w: 1, h: 0.8 });
      expect(counts.preferencesCropped).toBe(1);
    });

    it("joins two happenings the owner said are one, their curators on one card", async () => {
      const first = await collate({ ...deps(model), store }, WEEKEND, inputs);
      const [opening, walk] = [OPENING, WALK].map((id) => first.issue.happenings.find((h) => h.id === id)!.registryId!);
      const id = prefer({ key_kind: "happening", key: String(walk), rule: "merge-with", value: opening });
      const { issue, counts } = await collate({ ...deps(model), store }, WEEKEND, inputs);
      expect(issue.happenings).toHaveLength(1);
      expect(issue.happenings[0]!.sources).toEqual(expect.arrayContaining(["bmoreart", "fishbowl", "banner"]));
      expect(issue.happenings[0]!.preferences).toEqual([id]);
      expect(counts.preferencesMerged).toBe(1);
    });
  });

  /** Plan 589b9a4, items 8 and 9: each stage's notes in its prompts, and the sponsor's recent corrections as examples. */
  it("puts each stage's notes into its calls, and a sponsor's recent corrections into its description's", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await collate({ ...deps(model), store }, WEEKEND, inputs);
      const opening = first.issue.happenings.find((h) => h.id === "2026-10-23-opening-night-at-the-gallery")!;
      store.addBmoretgifEdit({ happening_id: opening.registryId!, friday: WEEKEND.fri, card_key: opening.id, kind: "prompt", prompt: "name the artists", material_hash: "h", before: { blurb: "Prints." }, after: { blurb: "Prints by Ana and Bo." } });
      store.replaceBmoretgifNotes("description", [{ text: "Name the artists when the sources do.", from_edits: [] }]);
      store.replaceBmoretgifNotes("image", [{ text: "Prefer the poster to a photo of the room.", from_edits: [] }]);
      store.replaceBmoretgifNotes("inclusion", [{ text: "A gallery's opening and its show are one happening.", from_edits: [] }]);
      const systems: { schema: string; system: string; user: string }[] = [];
      const watching: Ask = async (call) => {
        const kind = JSON.stringify(call.schema);
        systems.push({ schema: isCheck(call.schema) ? "check" : kind.includes('"groups"') ? "groups" : kind.includes('"choice"') ? "image" : kind.includes('"description":{"type"') ? "describe" : "other", system: call.system, user: call.user });
        return model(call);
      };
      await collate({ ...deps(watching), store }, WEEKEND, inputs);
      const of = (schema: string) => systems.filter((c) => c.schema === schema);
      expect(of("groups").every((c) => c.system.includes("- A gallery's opening and its show are one happening."))).toBe(true);
      expect(of("image")[0]!.system).toContain("- Prefer the poster to a photo of the room.");
      const described = of("describe");
      expect(described.every((c) => c.system.includes("- Name the artists when the sources do."))).toBe(true);
      // The gallery's own correction beside its description; the walk's sponsor has none, so it is shown the recent ones.
      expect(described.find((c) => c.user.includes("Opening Night"))!.system).toContain('- Before: "Prints." — the owner: "name the artists" — after: "Prints by Ana and Bo."');
      expect(described.find((c) => c.user.includes("Harbor history walk"))!.system).toContain('- Before: "Prints."');
      expect(of("other").some((c) => c.system.includes("standing guidance"))).toBe(false);
    } finally {
      store.close();
    }
  });

  /** Plan 289b728: a run over unchanged material repeats no model call, and gives the same issue. */
  it("answers a model call from what was kept when the very same call was answered, and asks again what changed", async () => {
    const drawings: string[] = [];
    const image = async (call: { prompt: string }) => (drawings.push(call.prompt), { mimeType: "image/png", base64: pngHeader(900, 600).toString("base64"), usage: { promptTokens: 7, outputTokens: 9 } });
    const kept = { ...deps(model), image, remember: true };
    const first = await collate(kept, WEEKEND, inputs);
    expect(first.counts.outputsKept).toBeGreaterThan(0);
    const calls = asked.length;
    asked = [];
    const again = await collate(kept, WEEKEND, inputs);
    expect(asked).toEqual([]);
    expect(drawings).toHaveLength(1);
    expect(again.counts).toMatchObject({ outputsReused: calls + 1, outputsKept: 0, imageModelPromptTokens: 0, imageModelOutputTokens: 0 });
    expect(again.issue.happenings.map((h) => [h.id, h.blurb, h.image?.from])).toEqual(first.issue.happenings.map((h) => [h.id, h.blurb, h.image?.from]));
    // The walk's words changed: its calls asked again, the opening's still answered from what was kept.
    const changed = inputs.map((input) =>
      input.source.id === "banner" ? { ...input, listings: { ...input.listings!, listings: input.listings!.listings.map((l) => ({ ...l, sourceText: "A walk along the harbour's history, with a guide." })) } } : input,
    );
    asked = [];
    await collate(kept, WEEKEND, changed);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((a) => !a.user.includes("Opening Night at the Gallery") || a.schema === "groups")).toBe(true);
    // Never a failure kept: a call that failed is asked again.
    const failing: Ask = async () => Promise.reject(new Error("down"));
    const dir2 = mkdtempSync(join(tmpdir(), "bmoretgif-kept-"));
    try {
      const other = new BmoretgifFiles(dir2);
      const out = await collate({ ...deps(failing), files: other, remember: true }, WEEKEND, inputs);
      expect(out.counts.outputsKept).toBe(0);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  /** Plan daceeb4: a web-grounded answer is the web as it stood; reused within a day, never by a fresh run. */
  it("reuses a grounded answer within a day of it, never after nor in a fresh run; an ungrounded one whenever the call is the same", async () => {
    let grounded = 0;
    const describe = async () => (grounded++, { text: "Six printmakers open a show.", grounded: true });
    const at = (hours: number) => () => new Date(Date.parse("2026-10-23T08:30:00Z") + hours * 3_600_000);
    const run = (hours: number, fresh = false) => collate({ ...deps(model), describe: describe as never, remember: true, now: at(hours), fresh }, WEEKEND, inputs);
    await run(0);
    const once = grounded;
    expect(once).toBeGreaterThan(0);
    asked = [];
    await run(23);
    expect(grounded).toBe(once);
    await run(25);
    expect(grounded).toBe(2 * once);
    asked = [];
    await run(26, true);
    expect(grounded).toBe(3 * once);
    // The ungrounded calls (the grouping, the blurbs, the picture's) answered from what was kept, fresh or not.
    expect(asked).toEqual([]);
  });

  it("lets go of a kept answer no run has read for eight weeks, at a run's end", async () => {
    const kept = { ...deps(model), remember: true };
    await collate(kept, WEEKEND, inputs);
    const root = join(dir, "outputs");
    const all = () => readdirSync(root).flatMap((shard) => readdirSync(join(root, shard)).map((name) => join(root, shard, name)));
    const before = all();
    expect(before.length).toBeGreaterThan(0);
    // One unread for nine weeks; the run reads the rest again, so only that one goes.
    const old = new Date(Date.parse("2026-10-23T08:30:00Z") - 63 * 86_400_000);
    const stray = join(root, "ff", `${"f".repeat(64)}.json`);
    mkdirSync(join(root, "ff"), { recursive: true });
    writeFileSync(stray, JSON.stringify({ at: old.toISOString(), value: "x" }));
    utimesSync(stray, old, old);
    const { counts } = await collate({ ...kept, now: () => new Date("2026-10-23T08:30:00Z") }, WEEKEND, inputs);
    expect(counts.outputsPruned).toBe(1);
    expect(existsSync(stray)).toBe(false);
    expect(all().sort()).toEqual(before.sort());
  });

  /** Plans 289b728, d4ec37c: pictures later keeps each card's best real picture as found; finishPictures does the rest. */
  it("keeps each card's picture as found with pictures later, draws none, and finishes them later, its edits replayed", async () => {
    const drawings: string[] = [];
    const image = async (call: { prompt: string }) => (drawings.push(call.prompt), { mimeType: "image/png", base64: pngHeader(900, 600).toString("base64"), usage: { promptTokens: 1, outputTokens: 1 } });
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const { issue, counts } = await collate({ ...deps(model), store, image, pictures: "later" }, WEEKEND, inputs);
      const opening = issue.happenings.find((h) => h.id === "2026-10-23-opening-night-at-the-gallery")!;
      const walk = issue.happenings.find((h) => h.id === "2026-10-24-harbor-history-walk")!;
      expect(issue.pictureStage).toBe("later");
      // The chosen picture as found: no look at its text, no crop, no edit; none drawn, no image-model call.
      expect(opening.image).toMatchObject({ from: "primary", source: "primary" });
      expect(opening.image!.crop).toBeUndefined();
      expect(asked.map((a) => a.schema)).not.toContain("look");
      expect(walk.image).toBeNull();
      expect(drawings).toEqual([]);
      expect(counts).toMatchObject({ drawingsDeferred: 1, imagesGenerated: 0, imageModelCalls: 0, imagesShortenedForFit: 0 });
      // An edit the owner made meanwhile is replayed on the finished issue.
      store.addBmoretgifEdit({ happening_id: walk.registryId!, friday: WEEKEND.fri, card_key: walk.id, kind: "exclude", before: {}, after: { excluded: true } });
      asked = [];
      // The pictures as kept are this fake's own JPEGs, not PNG headers: re-encoded as they are.
      const base = deps(model).reencode;
      const reencode = (async (bytes: Buffer, type: string, maxSide: number, quality?: number, crop?: unknown) =>
        bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 ? base(bytes, type, maxSide, quality, crop) : { base64: bytes.toString("base64"), width: 1000, height: 750 }) as never;
      const finished = await finishPictures({ files, reencode, ask: model, image, store }, WEEKEND.fri);
      expect(finished!.counts).toMatchObject({ imagesGenerated: 1, imageVisionCalls: 1 });
      // The walk's picture, drawn now, checked again (86e2dec); the opening's, kept whole, is not.
      expect(asked.map((a) => a.schema)).toEqual(["look", "check"]);
      expect(drawings).toHaveLength(1);
      const collated = files.readCollated(WEEKEND.fri)!;
      expect(collated.pictureStage).toBe("done");
      expect(collated.happenings.find((h) => h.id === walk.id)!.image).toMatchObject({ from: "generated", source: "generated" });
      const written = files.readIssue(WEEKEND.fri)!;
      expect(written.pictureStage).toBe("done");
      expect(written.happenings.map((h) => h.id)).toEqual([opening.id]);
      // Done once: a second call finds nothing waiting.
      expect(await finishPictures({ files, reencode, ask: model, image, store }, WEEKEND.fri)).toBeNull();
    } finally {
      store.close();
    }
  });

  /** Plans 316f530, c73c40a: a make's progress, said by stage. */
  it("says the make's progress: decide over its happenings, compose over its cards, then lay out", async () => {
    const said: [string, number | null, number | null][] = [];
    await collate({ ...deps(model), progress: (name, done, total) => said.push([name, done ?? null, total ?? null]) }, WEEKEND, inputs);
    expect(said[0]).toEqual(["decide", null, null]);
    expect(said.filter(([n]) => n === "decide").at(-1)).toEqual(["decide", 2, 3]);
    expect(said.filter(([n]) => n === "compose")).toEqual([["compose", 0, 2], ["compose", 1, 2]]);
    expect(said.at(-1)).toEqual(["lay out", null, null]);
    // A progress that throws is never a failed make.
    await expect(collate({ ...deps(model), progress: () => { throw new Error("no"); } }, WEEKEND, inputs)).resolves.toBeTruthy();
  });

  /** Plans 316f530, c73c40a: a listing found by an earlier make stays unless its source, re-read, no longer lists it. */
  it("carries a source's listings from an earlier make when this make could not re-read it, and drops one a re-read source no longer lists", async () => {
    const theatre = { ...source("theatre", "https://theatre.test/events"), curated: "yes" as const };
    const club = { ...source("club", "https://club.test/events"), curated: "yes" as const };
    const play = listing({ title: "A play", start: "2026-10-24T20:00", venue: "Stage" });
    const gig = listing({ title: "A gig", start: "2026-10-23T21:00", venue: "Club" });
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A fine thing to see." });
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      // The first make read both; assembly kept their listings.
      files.writeListings(WEEKEND.fri, file("theatre", [play]));
      files.writeListings(WEEKEND.fri, file("club", [gig]));
      const first = await collate({ ...deps(ask), store }, WEEKEND, [
        { source: theatre, state: "ok", listings: file("theatre", [play]) },
        { source: club, state: "ok", listings: file("club", [gig]) },
      ]);
      expect(first.issue.happenings.map((h) => h.title).sort()).toEqual(["A gig", "A play"]);
      const before = store.bmoretgifListingsOn(WEEKEND.fri).map((l) => [l.source, l.id]);
      // The next make: the theatre walled, the club re-read and no longer listing its gig.
      const next = await collate({ ...deps(ask), store }, WEEKEND, [
        { source: theatre, state: "walled", listings: null },
        { source: club, state: "ok", listings: file("club", []) },
      ]);
      expect(next.issue.happenings.map((h) => h.title)).toEqual(["A play"]);
      expect(next.counts.listingsCarried).toBe(1);
      // The carried listing's row is the one kept, never a second; the gig's is gone.
      expect(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => [l.source, l.id])).toEqual(before.filter(([source]) => source === "theatre"));
      // A source read but not extracted is no evidence it stopped listing: carried too.
      const again = await collate({ ...deps(ask), store }, WEEKEND, [
        { source: theatre, state: "ok", listings: null },
        { source: club, state: "empty", listings: null },
      ]);
      expect(again.issue.happenings.map((h) => h.title)).toEqual(["A play"]);
      expect(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => [l.source, l.id])).toEqual(before.filter(([source]) => source === "theatre"));
    } finally {
      store.close();
    }
  });

  /** Plan d4ec37c: a draft never touches the registry, keeps what its promote writes, and is editable once promoted. */
  it("keeps a draft's collated issue, material and registry input, leaves the registry alone, and maps rows onto it when promoted", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      // An edit of the Friday's issue: never read nor replayed on a draft, even one not riding as degraded (ed5a58f).
      store.addBmoretgifEdit({ happening_id: null, friday: WEEKEND.fri, card_key: "2026-10-23-opening-night-at-the-gallery", kind: "exclude", before: {}, after: { excluded: true } });
      store.addBmoretgifEdit({ happening_id: null, friday: WEEKEND.fri, card_key: "2026-10-01-all-month-show", kind: "include", before: {}, after: { excluded: false } });
      const { issue, counts } = await collate({ ...deps(model), store, draft: 7 }, WEEKEND, inputs);
      expect(issue.happenings.map((h) => h.id)).toContain("2026-10-23-opening-night-at-the-gallery");
      expect(issue.happenings.map((h) => h.title)).not.toContain("All-month show");
      expect(counts).toMatchObject({ editsApplied: 0, includesHonoured: 0 });
      expect(store.bmoretgifListingsOn(WEEKEND.fri)).toEqual([]);
      expect(counts.registrySetAside).toBe(true);
      expect(issue.happenings.map((h) => h.registryId)).toEqual(issue.happenings.map(() => null));
      expect(files.readCollated(WEEKEND.fri)!.happenings.map((h) => h.id)).toEqual(issue.happenings.map((h) => h.id));
      for (const h of issue.happenings) expect(files.readMaterial(WEEKEND.fri, h.id)).not.toBeNull();
      // Its records named for the draft, never the issue's.
      expect(existsSync(join(dir, WEEKEND.fri, "searches", "draft-7-dedup-1.json"))).toBe(true);
      expect(existsSync(join(dir, WEEKEND.fri, "searches", "dedup-1.json"))).toBe(false);
      const input = files.readRegistryInput(WEEKEND.fri)!;
      expect(input.cards.map((c) => c.key).sort()).toEqual(expect.arrayContaining(issue.happenings.map((h) => h.id)));
      // The promote (worker one's): the kept set written, then each card given its row.
      const written = store.replaceBmoretgifListingsOn(WEEKEND.fri, input.set);
      const promoted = registryIdsOnto(issue, input, written.ids);
      expect(promoted.happenings.map((h) => store.bmoretgifHappening(h.registryId!)!.title)).toEqual(issue.happenings.map((h) => h.title));
      expect(issue.happenings.every((h) => h.registryId === null)).toBe(true);
    } finally {
      store.close();
    }
  });

  /** Plan 87860cc, seam 1: a degraded run never replaces a good issue; its collation leaves the registry and the good pictures alone. */
  it("sets a degraded run's pictures and search page aside, and leaves the registry as the good run left it", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const good = await collate({ ...deps(model), store }, WEEKEND, inputs);
      const image = good.issue.happenings.find((h) => h.image)!;
      const goodPicture = readFileSync(files.imagePath(WEEKEND.fri, image.id));
      const recorded = store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.id);
      // Plan 9e332f5: the registry written first, so the issue on disk names each card's row.
      const rows = good.issue.happenings.map((h) => h.registryId);
      expect(rows.every((id) => typeof id === "number")).toBe(true);
      expect(new Set(rows).size).toBe(rows.length);
      expect(files.readIssue(WEEKEND.fri)!.happenings.map((h) => h.registryId)).toEqual(rows);
      expect(rows.map((id) => store.bmoretgifHappening(id!)!.title)).toEqual(good.issue.happenings.map((h) => h.title));
      // Its people searched for, the results page read: the search kept aside too.
      const withPeople: Ask = async (call) => {
        const answer = await model(call);
        return JSON.stringify(call.schema).includes('"people"') ? { ...(answer as object), people: ["Jo Printer"] } : JSON.stringify(call.schema).includes('"matches"') ? { matches: [] } : answer;
      };
      const searching = {
        ...deps(withPeople),
        read: (async (r: unknown, profile: string, url: string, ...rest: unknown[]) =>
          url.startsWith("https://www.youtube.com/results")
            ? { ok: true, finalUrl: url, title: "YouTube", warnings: [], extracted: { title: "YouTube", finalUrl: url, text: "Results", links: [], images: [] } }
            : (deps(model).read as unknown as (...a: unknown[]) => unknown)(r, profile, url, ...rest)) as never,
      };
      const { issue, counts } = await collate({ ...searching, store, degraded: true }, WEEKEND, inputs.slice(0, 2));
      expect(counts.trailerSearches).toBeGreaterThan(0);
      expect(existsSync(join(dir, WEEKEND.fri, "searches", "youtube-degraded-1.json"))).toBe(true);
      expect(existsSync(join(dir, WEEKEND.fri, "searches", "youtube-1.json"))).toBe(false);
      expect(counts).toMatchObject({ registrySetAside: true, registryHappenings: 0, registryDeleted: 0 });
      expect(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.id)).toEqual(recorded);
      // Its picture beside the good one, which is untouched.
      const aside = issue.happenings.find((h) => h.image)!;
      expect(aside.image!.path).toBe(join(dir, WEEKEND.fri, "images.degraded", `${aside.id}.jpg`));
      expect(existsSync(aside.image!.path)).toBe(true);
      expect(readFileSync(files.imagePath(WEEKEND.fri, image.id))).toEqual(goodPicture);
      // Its cards cannot be edited, and their candidates are set aside too.
      expect(issue.happenings.map((h) => h.registryId)).toEqual(issue.happenings.map(() => null));
      for (const c of aside.candidates!) expect(c.path).toMatch(new RegExp(`^${join(dir, WEEKEND.fri, "candidates.degraded")}/${aside.id}-[0-9a-f]{12}\\.jpg$`));
    } finally {
      store.close();
    }
  });

  /** Plan 65eb0a4, the second ruling: three challenges in assembly 7 rested anon for three hours; the first ends the run's optional reads. */
  /** Plan 959bf6f: assembly 10's one reCAPTCHA at mortonfineart.com stopped 54 reads of every host. */
  it("stops a host's reads on its fresh challenge, the run's optional reads at a second host's, and still writes the issue", async () => {
    const beat = source("beat", "https://beat.test/events");
    const input: CollateInput = {
      source: beat,
      state: "ok",
      listings: file("beat", [
        listing({ title: "First show", start: "2026-10-23T19:00", venue: "Club", primaryUrls: [{ n: 1, url: "https://walled.test/shows/first-show" }] }),
        // The first host that challenged: not asked again.
        listing({ title: "Fourth show", start: "2026-10-23T20:00", venue: "Club", primaryUrls: [{ n: 2, url: "https://walled.test/shows/fourth-show" }] }),
        // Another host, still read.
        listing({ title: "Second show", start: "2026-10-24T19:00", venue: "Hall", primaryUrls: [{ n: 3, url: "https://hall.test/shows/second-show" }] }),
        // A second host that challenges: the run's optional reads end.
        listing({ title: "Third show", start: "2026-10-24T20:00", venue: "Bar", primaryUrls: [{ n: 4, url: "https://captcha.test/shows/third-show" }] }),
        listing({ title: "Fifth show", start: "2026-10-25T19:00", venue: "Den", primaryUrls: [{ n: 5, url: "https://den.test/shows/fifth-show" }] }),
      ]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A show." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        return /walled\.test|captcha\.test/.test(url) ? { ok: false, error: { code: "challenge", message: "a captcha" } } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    expect(reads).toEqual(["anon https://walled.test/shows/first-show", "anon https://hall.test/shows/second-show", "anon https://captcha.test/shows/third-show"]);
    expect(issue.happenings.map((h) => h.title)).toEqual(["First show", "Fourth show", "Second show", "Third show", "Fifth show"]);
    // The second stopped is the check's read of a curator's card's venue's homepage (run 42's Swing Night ruling).
    expect(counts).toMatchObject({ readsChallenged: 2, readsStoppedByHost: 1, readsStoppedByChallenge: 2, primaryReads: 3 });
  });

  /** 7edf710: run 11's second challenge was a probe of run 10's still-open captcha at mortonfineart.com, which ended 40 reads. */
  it("never asks a host whose wall an earlier run met is still open, so one fresh challenge stops only its host", async () => {
    const walledRegistry = { ...(registry as object), store: { openChallenges: (profile: string) => (profile === "anon" ? [{ url: "https://www.oldwall.test/show" }] : []) } } as never;
    const input: CollateInput = {
      source: source("beat", "https://beat.test/events"),
      state: "ok",
      listings: file("beat", [
        listing({ title: "First show", start: "2026-10-23T19:00", venue: "Club", primaryUrls: [{ n: 1, url: "https://captcha.test/shows/first-show" }] }),
        listing({ title: "Second show", start: "2026-10-24T19:00", venue: "Hall", primaryUrls: [{ n: 2, url: "https://oldwall.test/shows/second-show" }] }),
        listing({ title: "Third show", start: "2026-10-25T19:00", venue: "Den", primaryUrls: [{ n: 3, url: "https://den.test/shows/third-show" }] }),
      ]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A show." })),
      registry: walledRegistry,
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        return /captcha\.test|oldwall\.test/.test(url) ? { ok: false, error: { code: "challenge", message: "a captcha" } } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const store = new Store(join(dir, "registry.sqlite"));
    const { counts } = await collate({ ...reading, store }, WEEKEND, [input]).finally(() => store.close());
    expect(reads).toEqual(["anon https://captcha.test/shows/first-show", "anon https://den.test/shows/third-show"]);
    expect(counts).toMatchObject({ readsChallenged: 1, readsStoppedByChallenge: 0, hostsWalledAlready: 1, challengesMet: "captcha.test: a captcha" });
    // The challenge met now and the wall an earlier run left open, each said; no read stopped after either here.
    expect((counts.hostsStoppedBy ?? "").split(", ").sort()).toEqual(["captcha.test challenge", "oldwall.test wall still open"]);
  });

  it("ends the run's optional reads on the first challenge when the profile is resting", async () => {
    const input: CollateInput = {
      source: source("beat", "https://beat.test/events"),
      state: "ok",
      listings: file("beat", [
        listing({ title: "First show", start: "2026-10-23T19:00", venue: "Club", primaryUrls: [{ n: 1, url: "https://club.test/shows/first-show" }] }),
        listing({ title: "Second show", start: "2026-10-24T19:00", venue: "Hall", primaryUrls: [{ n: 2, url: "https://hall.test/shows/second-show" }] }),
      ]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A show." })),
      read: (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), { ok: false, error: { code: "challenge", message: "anon is resting" } })) as never,
    };
    const { counts } = await collate(reading, WEEKEND, [input]);
    expect(reads).toEqual(["anon https://club.test/shows/first-show"]);
    // With the venues' homepages the check would read for the two curator's cards (run 42's Swing Night ruling).
    expect(counts).toMatchObject({ readsChallenged: 1, readsStoppedByChallenge: 3 });
  });

  /** 2676b84: assembly 9's etix 403, recorded as an open wall on etix.com; a plain refusal ends that host's reads, not the run's. */
  it("ends a host's reads alone on a wall already open there or a plain 403, and the run's only on a challenge met", async () => {
    const beat = source("beat", "https://beat.test/events");
    const input: CollateInput = {
      source: beat,
      state: "ok",
      listings: file("beat", [
        listing({ title: "First show", start: "2026-10-23T19:00", venue: "Club", primaryUrls: [{ n: 1, url: "https://www.etix.test/shows/first-show" }] }),
        listing({ title: "Second show", start: "2026-10-24T19:00", venue: "Hall", primaryUrls: [{ n: 2, url: "https://www.etix.test/shows/second-show" }, { n: 3, url: "https://hall.test/shows/second-show" }] }),
        listing({ title: "Third show", start: "2026-10-25T19:00", venue: "Bar", primaryUrls: [{ n: 4, url: "https://refuses.test/shows/third-show" }] }),
        listing({ title: "Fourth show", start: "2026-10-25T20:00", venue: "Den", primaryUrls: [{ n: 5, url: "https://refuses.test/shows/fourth-show" }, { n: 6, url: "https://den.test/shows/fourth-show" }] }),
      ]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A show." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        if (url.includes("etix.test")) return { ok: false, error: { code: "challenge", message: "unknown is open on etix.test; not asking again yet" } };
        if (url.includes("refuses.test")) return { ok: false, error: { code: "upstream", message: `${url} answered 403` } };
        return { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { counts } = await collate(reading, WEEKEND, [input]);
    // Each refusing host read once; every other host still read.
    expect(reads.filter((r) => r.includes("etix.test"))).toEqual(["anon https://www.etix.test/shows/first-show"]);
    expect(reads.filter((r) => r.includes("refuses.test"))).toEqual(["anon https://refuses.test/shows/third-show"]);
    expect(reads).toContain("anon https://hall.test/shows/second-show");
    expect(reads).toContain("anon https://den.test/shows/fourth-show");
    expect(counts).toMatchObject({ readsChallenged: 0, readsStoppedByChallenge: 0, hostsStopped: 2, readsStoppedByHost: 2 });
    // Each named, its cause and the reads stopped after it (the manager's ruling on run 50's hostsStopped 3).
    expect(counts.hostsStoppedBy).toBe("etix.test wall (1 read stopped after), refuses.test 403 (1 read stopped after)");
  });

  /** Plan 65eb0a4: a platform host a signed-in profile claims is refused on anon by design; its post is taken unread. */
  it.each([
    ["read on anon", true, {}],
    // `anon` switched off, as on a new person's settings, and the reads made on a signed-in profile: the claim still holds.
    ["anon off, read on a signed-in profile", false, { readProfile: "reader" }],
  ])("takes a post on a host another profile claims as the primary without reading it, and never asks to read such a host (%s)", async (_how, anonOn, how) => {
    const profiles = [
      { id: "anon", class: "anon", enabled: anonOn, domains: [] },
      { id: "reader", class: "subs", login: "site", enabled: true, domains: ["reader.test"] },
      { id: "social-instagram", class: "subs", login: "site", enabled: true, domains: ["instagram.com"] },
      { id: "beatsite", class: "subs", login: "site", enabled: true, domains: ["beat.test"] },
    ];
    const claiming = { profile: (id: string) => profiles.find((p) => p.id === id) ?? { id, enabled: true, class: "anon", domains: [] }, allProfiles: () => profiles, supervisor: () => null } as never;
    const input: CollateInput = {
      source: source("beat", "https://beat.test/events"),
      state: "ok",
      listings: file("beat", [
        listing({ title: "Pop-up market", start: "2026-10-24T12:00", venue: "Lot", primaryUrls: [{ n: 1, url: "https://instagram.com/p/popup123" }] }),
        // Its curator's site is another profile's: its detail page is never asked for on anon.
        listing({ title: "A reading", start: "2026-10-24T19:00", venue: "Library", primaryUrls: [{ n: 2, url: "https://beat.test/a-reading" }] }),
      ]),
    };
    const { issue, counts } = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A fine thing." })), ...how, registry: claiming }, WEEKEND, [input]);
    expect(reads).toEqual([]);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, [h.primaryUrl, h.primaryFrom]]));
    expect(by["Pop-up market"]).toEqual(["https://instagram.com/p/popup123", "platform"]);
    expect(counts).toMatchObject({ primariesFromPlatform: 1, primariesUnread: 1, readsClaimedElsewhere: 1 });
  });

  /** 1da27e5 (b), the owner's screenshot: OnlyFangs took Eventive's page for its own and read "Fri" though its listing said 7 p.m. */
  it("takes a ticketing site's page as the companion when the owner's page is linked, and keeps the listing's time for a date given without one", async () => {
    const art = source("bmoreart", "https://bmoreart.test/events");
    const pages: Record<string, TgifExtracted> = {
      // The curator's detail page: Eventive's page first, the theatre's own after it.
      "https://bmoreart.test/events/onlyfangs?instance=1": { title: "OnlyFangs | BmoreArt", finalUrl: "x", text: "OnlyFangs ⟦1⟧ ⟦2⟧", links: [{ n: 1, url: "https://parkway.eventive.org/schedule/onlyfangs-1", text: "Eventive" }, { n: 2, url: "https://www.parkway.test/events/onlyfangs", text: "The Parkway" }], images: [] },
      // Its own page declares the day without a time.
      "https://www.parkway.test/events/onlyfangs": { title: "OnlyFangs — The Parkway", finalUrl: "x", text: "OnlyFangs, a takeover.", events: [{ name: "OnlyFangs", startDate: "2026-10-23", endDate: null, venue: "SNF Parkway Theatre", address: null, offers: [], url: null }], links: [], images: [] },
      "https://parkway.eventive.org/schedule/onlyfangs-1": { title: "OnlyFangs — Eventive", finalUrl: "x", text: "OnlyFangs. Tickets.", links: [], images: [] },
      // Only on a ticketing site: that page is its primary.
      "https://bmoreart.test/events/film-night?instance=2": { title: "Film night | BmoreArt", finalUrl: "x", text: "Film night ⟦1⟧", links: [{ n: 1, url: "https://parkway.eventive.org/schedule/film-night-2", text: "Tickets" }], images: [] },
      "https://parkway.eventive.org/schedule/film-night-2": { title: "Film night — Eventive", finalUrl: "x", text: "Film night.", links: [], images: [] },
    };
    const input: CollateInput = {
      source: art,
      state: "ok",
      listings: file("bmoreart", [
        listing({ title: "OnlyFangs", start: "2026-10-23T19:00", venue: "SNF Parkway Theatre", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/onlyfangs?instance=1" }] }),
        listing({ title: "Film night", start: "2026-10-24T20:00", venue: "SNF Parkway Theatre", primaryUrls: [{ n: 2, url: "https://bmoreart.test/events/film-night?instance=2" }] }),
      ]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A fine thing to see." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue } = await collate(reading, WEEKEND, [input]);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, [h.primaryUrl, h.primaryFrom, h.ticketUrl ?? null, h.dayLabel]]));
    expect(by).toEqual({
      OnlyFangs: ["https://www.parkway.test/events/onlyfangs", "own", "https://parkway.eventive.org/schedule/onlyfangs-1", "Fri 7p"],
      "Film night": ["https://parkway.eventive.org/schedule/film-night-2", "platform", null, "Sat 8p"],
    });
    // Its card's row 1: the theatre's domain, Eventive's, and its place, lower case, by its name when it has no address.
    expect(issue.happenings.find((h) => h.title === "OnlyFangs")!.row1!.map((r) => [r.kind, r.label])).toEqual([
      ["primary", "parkway.test"],
      ["tickets", "eventive"],
      ["place", "snf parkway theatre"],
    ]);
  });

  /** The owner, 23 October (85150be): informative, engaging and truthful, from all the text retrieved; copying no fault. */
  it("asks for a description that is informative, engaging and truthful, as long as its page allows, and no longer forbids a source's words", () => {
    const { system } = blurbPrompt("Get the Led Out", ["Get the Led Out"], null);
    // Truthful, the owner's binding rule (run 14, ruling D): only what a source states, never memory or flourish.
    expect(system).toContain("Make it informative, engaging and truthful. Draw on all the text retrieved for it below and its picture, and state only what they state: no flourish, praise or colour a source does not give, and nothing from memory alone");
    expect(system).not.toContain("what you know");
    // Run 24's ruling L1.
    expect(system).toContain("Never describe the picture: the reader sees it beside the words.");
    expect(system).toMatch(/as long as this happening needs, and at most \d+ characters/);
    expect(system).toMatch(/Invent nothing\. No dates or times/);
    expect(system).not.toMatch(/copy|own words|eight words|60 words/i);
  });

  /** Plan 0860600: the curators' icons at the cards' feet, fetched once through each one's profile and kept. */
  it("fetches each curator's icon once through its own profile, keeps it, and gives initials where there is none", async () => {
    FAVICONS["https://bmoreart.test/favicon.ico"] = Buffer.from("ICO-ART");
    FAVICONS["https://www.thebanner.test/favicon.ico"] = Buffer.from("ICO-BANNER");
    const first = await collate(deps(model), WEEKEND, inputs);
    expect(iconsAsked).toEqual([
      { profile: "anon", src: "https://bmoreart.test/favicon.ico" },
      { profile: "anon", src: "https://fishbowl.test/favicon.ico" },
      { profile: "baltimorebanner", src: "https://www.thebanner.test/favicon.ico" },
      { profile: "anon", src: "https://calendar.google.com/favicon.ico" },
    ]);
    expect(first.issue.icons).toEqual([
      { source: "bmoreart", label: "bmoreart", initials: "B", questionable: false, data: `data:image/png;base64,${Buffer.from("png 64 ICO-ART").toString("base64")}` },
      { source: "fishbowl", label: "fishbowl", initials: "F", questionable: false, data: null },
      { source: "banner", label: "banner", initials: "B", questionable: false, data: `data:image/png;base64,${Buffer.from("png 64 ICO-BANNER").toString("base64")}` },
      { source: "indivisible", label: "indivisible", initials: "I", questionable: false, data: null },
    ]);
    expect(readFileSync(join(dir, "icons", "bmoreart.png"), "latin1")).toBe("png 64 ICO-ART");
    expect(first.counts).toMatchObject({ iconsCached: 0, iconsFetched: 2, iconsFailed: 2 });
    // Kept: the next run asks only for those it has none of.
    iconsAsked = [];
    const second = await collate(deps(model), WEEKEND, inputs);
    expect(iconsAsked.map((a) => a.src)).toEqual(["https://fishbowl.test/favicon.ico", "https://calendar.google.com/favicon.ico"]);
    expect(second.counts).toMatchObject({ iconsCached: 2, iconsFetched: 0, iconsFailed: 2 });
    expect(second.issue.icons![0]!.data).toBe(first.issue.icons![0]!.data);
    // A questionable curator's icon is marked so, to be dimmed.
    const cards = await collate(deps(model), WEEKEND, [{ source: { ...source("cards", "https://cards.test/"), label: "Code Cards", curated: "questionable" }, state: "ok", listings: file("cards", []) }]);
    expect(cards.issue.icons).toEqual([{ source: "cards", label: "Code Cards", initials: "CC", questionable: true, data: null }]);
    // Each card's foot, as the doc reads it: its curators, in order.
    expect(first.issue.happenings.map((h) => h.icons)).toEqual([
      [{ source: "bmoreart", questionable: false }, { source: "fishbowl", questionable: false }],
      [{ source: "banner", questionable: false }],
    ]);
  });

  it("asks for no icon after the run's first challenge", async () => {
    const walled = { ...deps(model), read: (async () => ({ ok: false, error: { code: "challenge", message: "a captcha" } })) as never };
    const { issue } = await collate(walled, WEEKEND, inputs);
    expect(iconsAsked).toEqual([]);
    expect(issue.icons!.map((i) => i.initials)).toEqual(["B", "F", "B", "I"]);
  });

  /** The manager's ruling on runs 42–43: 7 of 17 icons failed on /favicon.ico alone; a home, then the declared icon, then it. */
  it("tries a curator's home's favicon, then its page's declared icon, then its site's favicon, and says why one has none", async () => {
    const pageCapture = (id: string, url: string, icon: string | null) =>
      files.writeCapture(WEEKEND.fri, { source: id, kind: "page", url, hops: [url], finalUrl: url, title: id, capturedAt: "x", text: "", links: [], images: [], bytes: 0, truncated: false, signature: { links: 0, images: 0, dated: 0 }, dated: true, icon } as never);
    // As measured: thirdspacest declares a PNG and its /favicon.ico is 404; the heritage site declares a cropped JPEG
    // and its /favicon.ico answers 200 with no bytes; the calendar and the newsletter have homes.
    pageCapture("thirdspacest", "https://thirdspacest.test/events", "https://thirdspacest.test/wp-content/uploads/2024/04/favicon1.png");
    pageCapture("heritage", "https://heritage.test/events", "https://heritage.test/wp-content/uploads/cropped-icon-32x32.jpg");
    // A declared icon that fails falls through to /favicon.ico.
    pageCapture("fallsback", "https://fallsback.test/events", "https://cdn.fallsback.test/icon.png");
    // Left with initials, each says why its first try failed.
    pageCapture("empty", "https://empty.test/", null);
    pageCapture("htmlicon", "https://htmlicon.test/", "https://htmlicon.test/icon");
    pageCapture("garbled", "https://garbled.test/", "https://garbled.test/icon.png");
    pageCapture("thrown", "https://thrown.test/", null);
    // A home is tried before the page's declared icon; a home on its site's own origin is asked once; a declared icon
    // that is not an http(s) address is never asked.
    pageCapture("homed", "https://listings.homed.test/events", "https://listings.homed.test/icon.png");
    pageCapture("samehome", "https://same.test/events", "data:image/png;base64,AAAA");
    const answers: Record<string, { kind: string; body?: Buffer; contentType?: string; reason?: string; status?: number } | Error> = {
      "https://thirdspacest.test/wp-content/uploads/2024/04/favicon1.png": { kind: "asset", body: Buffer.from("PNG-3S"), contentType: "image/png" },
      "https://thirdspacest.test/favicon.ico": { kind: "unavailable", reason: "the site answered 404", status: 502 },
      "https://heritage.test/wp-content/uploads/cropped-icon-32x32.jpg": { kind: "asset", body: Buffer.from("JPG-HER"), contentType: "image/jpeg" },
      "https://heritage.test/favicon.ico": { kind: "asset", body: Buffer.alloc(0), contentType: "image/x-icon" },
      "https://alliesfordemocracy.test/favicon.ico": { kind: "asset", body: Buffer.from("ICO-ALLIES"), contentType: "image/vnd.microsoft.icon" },
      "https://www.odetteramos.test/favicon.ico": { kind: "asset", body: Buffer.from("ICO-ODETTE"), contentType: "image/x-icon" },
      "https://cdn.fallsback.test/icon.png": { kind: "unavailable", reason: "the site answered 403", status: 502 },
      "https://fallsback.test/favicon.ico": { kind: "asset", body: Buffer.from("ICO-FALLS"), contentType: "image/x-icon" },
      "https://empty.test/favicon.ico": { kind: "asset", body: Buffer.alloc(0), contentType: "image/x-icon" },
      "https://htmlicon.test/icon": { kind: "asset", body: Buffer.from("<html>"), contentType: "text/html" },
      "https://htmlicon.test/favicon.ico": { kind: "unavailable", reason: "the site answered 404", status: 502 },
      "https://garbled.test/icon.png": { kind: "asset", body: Buffer.from("BAD"), contentType: "image/png" },
      "https://thrown.test/favicon.ico": new Error("socket hang up"),
      "https://www.homed.test/favicon.ico": { kind: "asset", body: Buffer.from("ICO-HOMED"), contentType: "image/x-icon" },
      "https://listings.homed.test/icon.png": { kind: "asset", body: Buffer.from("PNG-LISTINGS"), contentType: "image/png" },
      "https://same.test/favicon.ico": { kind: "unavailable", reason: "the site answered 404", status: 502 },
    };
    const tried: string[] = [];
    const base = deps(model);
    const iconDeps = {
      ...base,
      registry: (() => {
        const known = registry as unknown as { profile: (id: string) => unknown };
        return { ...known, profile: (id: string) => (id === "nobody" ? undefined : known.profile(id)) } as never;
      })(),
      fetchAsset: (async (_r: unknown, _p: unknown, src: string) => {
        tried.push(src);
        const answer = answers[src] ?? { kind: "refused", reason: "not in the test", status: 403 };
        if (answer instanceof Error) throw answer;
        return answer;
      }) as never,
      reencode: (async (bytes: Buffer, ...rest: unknown[]) => (bytes.toString() === "BAD" ? null : (base.reencode as (...a: unknown[]) => unknown)(bytes, ...rest))) as never,
    };
    const input = (s: BmoretgifSource): CollateInput => ({ source: s, state: "ok", listings: file(s.id, []) });
    const sources = [
      source("thirdspacest", "https://thirdspacest.test/events"),
      source("heritage", "https://heritage.test/events"),
      { ...source("indivisible", "https://calendar.google.com/calendar/embed?src=x"), kind: "gcal" as const, home: "https://alliesfordemocracy.test/" },
      { ...source("odetteramos", "https://lp.constantcontactpages.test/su/x"), kind: "newsletter" as const, home: "https://www.odetteramos.test/" },
      source("fallsback", "https://fallsback.test/events"),
      source("empty", "https://empty.test/"),
      source("htmlicon", "https://htmlicon.test/"),
      source("garbled", "https://garbled.test/"),
      source("thrown", "https://thrown.test/"),
      { ...source("homed", "https://listings.homed.test/events"), home: "https://www.homed.test/" },
      { ...source("samehome", "https://same.test/events"), home: "https://same.test/about" },
      // A profile the registry does not have: nothing asked.
      source("ghost", "https://ghost.test/", "nobody"),
    ];
    const { issue, counts } = await collate(iconDeps, WEEKEND, sources.map(input));
    expect(tried).toEqual([
      "https://thirdspacest.test/wp-content/uploads/2024/04/favicon1.png",
      "https://heritage.test/wp-content/uploads/cropped-icon-32x32.jpg",
      "https://alliesfordemocracy.test/favicon.ico",
      "https://www.odetteramos.test/favicon.ico",
      "https://cdn.fallsback.test/icon.png",
      "https://fallsback.test/favicon.ico",
      "https://empty.test/favicon.ico",
      "https://htmlicon.test/icon",
      "https://htmlicon.test/favicon.ico",
      "https://garbled.test/icon.png",
      "https://garbled.test/favicon.ico",
      "https://thrown.test/favicon.ico",
      "https://www.homed.test/favicon.ico",
      "https://same.test/favicon.ico",
    ]);
    const data = Object.fromEntries(issue.icons!.map((i) => [i.source, i.data && Buffer.from(i.data.split(",")[1]!, "base64").toString()]));
    expect(data).toEqual({ thirdspacest: "png 64 PNG-3S", heritage: "png 64 JPG-HER", indivisible: "png 64 ICO-ALLIES", odetteramos: "png 64 ICO-ODETTE", fallsback: "png 64 ICO-FALLS", empty: null, htmlicon: null, garbled: null, thrown: null, homed: "png 64 ICO-HOMED", samehome: null, ghost: null });
    expect(counts).toMatchObject({ iconsCached: 0, iconsFetched: 6, iconsFailed: 6 });
    expect(counts.iconFailure).toEqual({
      empty: "empty.test: empty",
      htmlicon: "htmlicon.test: not an image (text/html)",
      garbled: "garbled.test: undecodable",
      thrown: "thrown.test: socket hang up",
      samehome: "same.test: the site answered 404",
      ghost: "no profile nobody",
    });
    // Kept: none of the six is asked again; each of the five is.
    tried.length = 0;
    const again = await collate(iconDeps, WEEKEND, sources.map(input));
    expect(again.counts).toMatchObject({ iconsCached: 6, iconsFetched: 0, iconsFailed: 6 });
    expect(new Set(tried.map((url) => new URL(url).hostname))).toEqual(new Set(["empty.test", "htmlicon.test", "garbled.test", "thrown.test", "same.test"]));
  });

  /** Run 58, card n: SoBo Post's and Allies for Democracy's icons were one WordPress "W", each its site's /favicon.ico. */
  it("refuses an icon an earlier curator has, takes the later one's next, fetches a cached duplicate again, initials last", async () => {
    const drawn = (r: number, g: number, b: number) => {
      const rgba = Buffer.alloc(16 * 16 * 4);
      for (let p = 0; p < 256; p++) rgba.set(p % 16 < 8 ? [r, g, b, 255] : [255, 255, 255, 255], p * 4);
      return writePng({ width: 16, height: 16, rgba });
    };
    const W = drawn(33, 117, 155);
    const ALLIES = drawn(200, 30, 30);
    const pngs: Record<string, Buffer> = { "ICO-W": W, "ICO-ALLIES": ALLIES };
    FAVICONS["https://sobo.test/favicon.ico"] = Buffer.from("ICO-W");
    FAVICONS["https://allies.test/favicon.ico"] = Buffer.from("ICO-W");
    FAVICONS["https://calendar.test/favicon.ico"] = Buffer.from("ICO-ALLIES");
    FAVICONS["https://other.test/favicon.ico"] = Buffer.from("ICO-W");
    const base = deps(model);
    const iconDeps = { ...base, reencode: (async (bytes: Buffer, type: string, side: number, ...rest: unknown[]) => (pngs[bytes.toString()] ? { base64: pngs[bytes.toString()]!.toString("base64"), width: 16, height: 16 } : (base.reencode as (...a: unknown[]) => unknown)(bytes, type, side, ...rest))) as never };
    // Allies' cached since 30 October, the same "W" as SoBo's: fetched again.
    mkdirSync(join(dir, "icons"), { recursive: true });
    writeFileSync(join(dir, "icons", "allies.png"), W);
    const sources = [source("sobo", "https://sobo.test/"), { ...source("allies", "https://calendar.test/embed"), home: "https://allies.test/" }, source("other", "https://other.test/")];
    const { issue, counts } = await collate(iconDeps, WEEKEND, sources.map((s) => ({ source: s, state: "ok" as const, listings: file(s.id, []) })));
    const data = Object.fromEntries(issue.icons!.map((i) => [i.source, i.data ? Buffer.from(i.data.split(",")[1]!, "base64") : null]));
    // The earlier keeps it; the later takes its next try, its own site's, and keeps it.
    expect(data["sobo"]).toEqual(W);
    expect(data["allies"]).toEqual(ALLIES);
    expect(readFileSync(join(dir, "icons", "allies.png"))).toEqual(ALLIES);
    // One with nothing else: initials, saying whose it was.
    expect(data["other"]).toBeNull();
    expect(counts.iconFailure!["other"]).toBe("other.test: sobo's");
    expect(counts).toMatchObject({ iconsDuplicated: "sobo = allies, sobo = other", iconsCached: 0, iconsFetched: 2, iconsFailed: 1 });
    // Each kept icon another curator's never.
    const kept = issue.icons!.flatMap((i) => (i.data ? [i.data] : []));
    expect(new Set(kept).size).toBe(kept.length);
  });

  /** Run 58, card n: WordPress's "W" is nobody's icon; SoBo Post's page declares its own mark behind it. */
  it("refuses a platform's default mark for every curator, cached or fetched, and takes the declared mark behind it", async () => {
    const disc = (r: number, g: number, b: number) => {
      const rgba = Buffer.alloc(32 * 32 * 4);
      for (let p = 0; p < 32 * 32; p++) {
        const [x, y] = [(p % 32) - 15.5, Math.floor(p / 32) - 15.5];
        if (x * x + y * y <= 256) rgba.set(Math.abs(y) < 3 ? [250, 250, 250, 255] : [r, g, b, 255], p * 4);
      }
      return writePng({ width: 32, height: 32, rgba });
    };
    const W = disc(33, 117, 155);
    const OWN = disc(200, 40, 40);
    const marks = new Map([["Test's default mark", likenessOf(W)!]]);
    const pngs: Record<string, Buffer> = { "ICO-W": W, "PNG-OWN": OWN };
    FAVICONS["https://allies.test/favicon.ico"] = Buffer.from("ICO-W");
    const base = deps(model);
    const iconDeps = { ...base, platformMarks: marks, reencode: (async (bytes: Buffer, type: string, side: number, ...rest: unknown[]) => (pngs[bytes.toString()] ? { base64: pngs[bytes.toString()]!.toString("base64"), width: 32, height: 32 } : (base.reencode as (...a: unknown[]) => unknown)(bytes, type, side, ...rest))) as never };
    // SoBo's "W" cached; its page declares its own mark, loaded as its picture 0.
    mkdirSync(join(dir, "icons"), { recursive: true });
    writeFileSync(join(dir, "icons", "sobo.png"), W);
    files.writeCapture(WEEKEND.fri, { source: "sobo", kind: "page", url: "https://sobo.test/events/", hops: [], finalUrl: "https://sobo.test/events/", title: "sobo", capturedAt: "x", text: "", links: [], images: [], bytes: 0, truncated: false, signature: { links: 0, images: 0, dated: 0 }, dated: true, icon: "https://sobo.test/wp-content/uploads/cropped-logo-sq.jpg" } as never);
    files.writePictures(WEEKEND.fri, "sobo", [{ n: 0, url: "https://sobo.test/wp-content/uploads/cropped-logo-sq.jpg", contentType: "image/png", base64: Buffer.from("PNG-OWN").toString("base64"), bytes: 7 }]);
    // Third's page loads the mark as its declared icon: refused there too.
    files.writeCapture(WEEKEND.fri, { source: "third", kind: "page", url: "https://third.test/", hops: [], finalUrl: "https://third.test/", title: "third", capturedAt: "x", text: "", links: [], images: [], bytes: 0, truncated: false, signature: { links: 0, images: 0, dated: 0 }, dated: true, icon: "https://third.test/site-icon.png" } as never);
    files.writePictures(WEEKEND.fri, "third", [{ n: 0, url: "https://third.test/site-icon.png", contentType: "image/png", base64: Buffer.from("ICO-W").toString("base64"), bytes: 5 }]);
    const sources = [source("sobo", "https://sobo.test/events/"), { ...source("allies", "https://calendar.test/embed"), home: "https://allies.test/" }, source("third", "https://third.test/")];
    const { issue, counts } = await collate(iconDeps, WEEKEND, sources.map((s) => ({ source: s, state: "ok" as const, listings: file(s.id, []) })));
    const data = Object.fromEntries(issue.icons!.map((i) => [i.source, i.data ? Buffer.from(i.data.split(",")[1]!, "base64") : null]));
    expect(data["sobo"]).toEqual(OWN);
    expect(readFileSync(join(dir, "icons", "sobo.png"))).toEqual(OWN);
    // The first to fetch it refuses it too, not as another's: nothing behind it, so initials, saying why.
    expect(data["allies"]).toBeNull();
    expect(counts.iconFailure!["allies"]).toBe("allies.test: Test's default mark");
    expect(data["third"]).toBeNull();
    expect(counts.iconFailure!["third"]).toBe("third.test: its page's icon Test's default mark");
    expect(counts).toMatchObject({ iconsPlatform: 3, iconsDuplicated: "", iconsFromPage: 1, iconsCached: 0 });
  });

  it("refuses a blank icon and tries the next, fetches a blank cached one again, stars BmoreArt Picks' and counts two alike", async () => {
    // Run 57's Baltimore Beat and Fishbowl icon: 16×16, every pixel transparent (<data>/bmoretgif/icons, 112 bytes).
    const BLANK = Buffer.from("89504e470d0a1a0a0000000d49484452000000100000001008060000001ff3ff6100000025494441547801ec93b10d00000c8248ff3fbaf106378307381038ca7900329041321af0e0010000ffffb81c226b0000000649444154030049200021245a2a670000000049454e44ae426082", "hex");
    const drawn = (r: number, g: number, b: number) => {
      const rgba = Buffer.alloc(16 * 16 * 4);
      for (let p = 0; p < 256; p++) rgba.set(p % 16 < 8 ? [r, g, b, 255] : [255, 255, 255, 255], p * 4);
      return writePng({ width: 16, height: 16, rgba });
    };
    const ART = drawn(230, 0, 200);
    const BEAT = drawn(0, 0, 0);
    const SAME = drawn(20, 90, 200);
    const pngs: Record<string, Buffer> = { "ICO-BLANK": BLANK, "ICO-ART": ART, "ICO-BEAT": BEAT, "ICO-SAME": SAME };
    FAVICONS["https://bmoreart.test/favicon.ico"] = Buffer.from("ICO-ART");
    FAVICONS["https://www.beat.test/favicon.ico"] = Buffer.from("ICO-BEAT");
    FAVICONS["https://fishbowl.test/favicon.ico"] = Buffer.from("ICO-BLANK");
    FAVICONS["https://sobo.test/favicon.ico"] = Buffer.from("ICO-SAME");
    FAVICONS["https://indivisible.test/favicon.ico"] = Buffer.from("ICO-SAME");
    const base = deps(model);
    const iconDeps = { ...base, reencode: (async (bytes: Buffer, type: string, side: number, ...rest: unknown[]) => (pngs[bytes.toString()] ? { base64: pngs[bytes.toString()]!.toString("base64"), width: 16, height: 16 } : (base.reencode as (...a: unknown[]) => unknown)(bytes, type, side, ...rest))) as never };
    // Beat's blank icon cached since 25 October: fetched again.
    mkdirSync(join(dir, "icons"), { recursive: true });
    writeFileSync(join(dir, "icons", "beat.png"), BLANK);
    const sources = [source("bmoreart", "https://bmoreart.test/events"), source(PICKS_SOURCE, "https://bmoreart.test/author/picks/"), { ...source("beat", "https://beat.test/events"), home: "https://www.beat.test/" }, source("fishbowl", "https://fishbowl.test/events"), source("sobo", "https://sobo.test/"), source("indivisible", "https://indivisible.test/")];
    const { issue, counts } = await collate(iconDeps, WEEKEND, sources.map((s) => ({ source: s, state: "ok" as const, listings: file(s.id, []) })));
    const data = Object.fromEntries(issue.icons!.map((i) => [i.source, i.data ? Buffer.from(i.data.split(",")[1]!, "base64") : null]));
    expect(issue.icons!.map((i) => i.source)).toEqual(["bmoreart", PICKS_SOURCE, "beat", "fishbowl", "sobo", "indivisible"]);
    expect(data["bmoreart"]).toEqual(ART);
    expect(data["beat"]).toEqual(BEAT);
    expect(readFileSync(join(dir, "icons", "beat.png"))).toEqual(BEAT);
    // Fishbowl's only icon blank: initials, saying so.
    expect(data["fishbowl"]).toBeNull();
    expect(counts.iconFailure!["fishbowl"]).toBe("fishbowl.test: blank");
    // Picks: BmoreArt's with a star, never fetched, never its own file.
    const picks = readPng(data[PICKS_SOURCE]!)!;
    expect([picks.width, picks.height]).toEqual([16, 16]);
    expect(data[PICKS_SOURCE]!.equals(ART)).toBe(false);
    expect([...picks.rgba.subarray((12 * 16 + 12) * 4, (12 * 16 + 12) * 4 + 4)]).toEqual([255, 196, 0, 255]);
    expect([...picks.rgba.subarray(0, 4)]).toEqual([230, 0, 200, 255]);
    expect(iconsAsked.map((a) => a.src)).not.toContain("https://bmoreart.test/author/favicon.ico");
    expect(existsSync(join(dir, "icons", `${PICKS_SOURCE}.png`))).toBe(false);
    expect(counts).toMatchObject({ iconsBlank: 2, iconsDuplicated: "sobo = indivisible", iconsFetched: 3 });
    // Run 58, card n: Indivisible's the same as SoBo's, refused as a blank is: its only try, so initials, saying whose.
    expect(data["sobo"]).toEqual(SAME);
    expect(data["indivisible"]).toBeNull();
    expect(counts.iconFailure!["indivisible"]).toBe("indivisible.test: sobo's");
    expect(existsSync(join(dir, "icons", "indivisible.png"))).toBe(false);
    // Picks read alone: its own kept icon, BmoreArt's, starred.
    writeFileSync(join(dir, "icons", `${PICKS_SOURCE}.png`), ART);
    const alone = await collate(iconDeps, WEEKEND, [{ source: sources[1]!, state: "ok" as const, listings: file(PICKS_SOURCE, []) }]);
    expect(alone.issue.icons![0]!.data).toBe(issue.icons![1]!.data);
    // Each icon a picture of its own: none blank, none another's.
    expect(blankIcon(ART)).toBe(false);
    expect(blankIcon(BLANK)).toBe(true);
    expect(blankIcon(writePng({ width: 4, height: 4, rgba: Buffer.alloc(64, 200) }))).toBe(true);
    expect(blankIcon(Buffer.from("not a png"))).toBe(false);
  });

  /** The manager's ruling on run 45: Balt Show Place's feed declares no icon; its Tumblr avatar is named in config. */
  it("tries a source's configured icon after its home's favicon and before its page's declared icon", async () => {
    const avatar = "https://api.tumblr.com/v2/blog/showplace.tumblr.com/avatar/128";
    files.writeCapture(WEEKEND.fri, { source: "named", kind: "page", url: "https://named.test/events", hops: [], finalUrl: "https://named.test/events", title: "named", capturedAt: "x", text: "", links: [], images: [], bytes: 0, truncated: false, signature: { links: 0, images: 0, dated: 0 }, dated: true, icon: "https://named.test/declared.png" } as never);
    const tried: string[] = [];
    const answers: Record<string, string> = { [avatar]: "PNG-AVATAR", "https://named.test/declared.png": "PNG-DECLARED" };
    const iconDeps = {
      ...deps(model),
      fetchAsset: (async (_r: unknown, _p: unknown, src: string) => (tried.push(src), answers[src] ? { kind: "asset", body: Buffer.from(answers[src]!), contentType: "image/png" } : { kind: "unavailable", reason: "the site answered 403", status: 502 })) as never,
    };
    const showplace = { ...source("showplace", "https://showplace.tumblr.com/rss"), kind: "rss" as const, home: "https://showplace.tumblr.com/", icon: avatar };
    const named = { ...source("named", "https://named.test/events"), icon: "https://named.test/configured.png" };
    const { issue } = await collate(iconDeps, WEEKEND, [showplace, named].map((s) => ({ source: s, state: "ok", listings: file(s.id, []) })));
    expect(tried).toEqual(["https://showplace.tumblr.com/favicon.ico", avatar, "https://named.test/configured.png", "https://named.test/declared.png"]);
    const data = Object.fromEntries(issue.icons!.map((i) => [i.source, i.data && Buffer.from(i.data.split(",")[1]!, "base64").toString()]));
    expect(data).toEqual({ showplace: "png 64 PNG-AVATAR", named: "png 64 PNG-DECLARED" });
  });

  /** The manager's ruling on run 45: Cloudflare answers bmoreart's declared icon 403 to the asset route, never to its page. */
  it("takes a curator's icon from the one its page loaded, picture 0, before any fetch; another page's or an undecodable one is not taken", async () => {
    const pageCapture = (id: string, icon: string) => files.writeCapture(WEEKEND.fri, { source: id, kind: "page", url: `https://${id}.test/events`, hops: [], finalUrl: `https://${id}.test/events`, title: id, capturedAt: "x", text: "", links: [], images: [], bytes: 0, truncated: false, signature: { links: 0, images: 0, dated: 0 }, dated: true, icon } as never);
    const zero = (id: string, url: string, body: string) => files.writePictures(WEEKEND.fri, id, [{ n: 0, url, contentType: "image/png", base64: Buffer.from(body).toString("base64"), bytes: body.length }]);
    pageCapture("walled", "https://walled.test/wp-content/uploads/monogram-32x32.png");
    zero("walled", "https://walled.test/wp-content/uploads/monogram-32x32.png", "PNG-PAGE");
    // Picture 0 of another icon address (the page declared a new one since): fetched as before.
    pageCapture("moved", "https://moved.test/new-icon.png");
    zero("moved", "https://moved.test/old-icon.png", "PNG-OLD");
    // Picture 0 that will not decode, and every fetch refused: left with initials, saying so.
    pageCapture("broken", "https://broken.test/icon.png");
    zero("broken", "https://broken.test/icon.png", "BAD");
    // Run 58, card n: one its page loaded the same as an earlier curator's: refused, its next tried.
    pageCapture("twin", "https://twin.test/icon.png");
    zero("twin", "https://twin.test/icon.png", "PNG-PAGE");
    const tried: string[] = [];
    const base = deps(model);
    const iconDeps = {
      ...base,
      fetchAsset: (async (_r: unknown, _p: unknown, src: string) => (tried.push(src), src === "https://moved.test/new-icon.png" ? { kind: "asset", body: Buffer.from("PNG-NEW"), contentType: "image/png" } : { kind: "unavailable", reason: "the site answered 403", status: 502 })) as never,
      reencode: (async (bytes: Buffer, ...rest: unknown[]) => (bytes.toString() === "BAD" ? null : (base.reencode as (...a: unknown[]) => unknown)(bytes, ...rest))) as never,
    };
    const ids = ["walled", "moved", "broken", "twin"];
    const { issue, counts } = await collate(iconDeps, WEEKEND, ids.map((id) => ({ source: source(id, `https://${id}.test/events`), state: "ok", listings: file(id, []) })));
    // No fetch for the walled one; the others as before: the declared icon, then the site's /favicon.ico.
    expect(tried).toEqual(["https://moved.test/new-icon.png", "https://broken.test/icon.png", "https://broken.test/favicon.ico", "https://twin.test/icon.png", "https://twin.test/favicon.ico"]);
    const data = Object.fromEntries(issue.icons!.map((i) => [i.source, i.data && Buffer.from(i.data.split(",")[1]!, "base64").toString()]));
    expect(data).toEqual({ walled: "png 64 PNG-PAGE", moved: "png 64 PNG-NEW", broken: null, twin: null });
    expect(counts).toMatchObject({ iconsFetched: 2, iconsFromPage: 1, iconsFailed: 2, iconsDuplicated: "walled = twin" });
    expect(counts.iconFailure).toEqual({ broken: "broken.test: its page's icon undecodable", twin: "twin.test: its page's icon walled's" });
  });

  /** 4f4eba7: every card has a start time; the last resort is a grounded search, kept only where a cited page states it. */
  describe("a start time no page read gave", () => {
    const listings = [
      listing({ title: "A quiz", start: "2026-10-24", venue: "Bar One" }),
      listing({ title: "A rumour", start: "2026-10-24", venue: "Bar Two" }),
      listing({ title: "A market", start: "2026-10-25", venue: "Lot", occurs: "hours" }),
      listing({ title: "A brunch", start: "2026-10-23", venue: "Cafe" }),
      // Listed for the Saturday, a run all the same: its whole weekend is asked.
      listing({ title: "A long run", start: "2026-10-24", end: "2026-11-30", venue: "Stage", oneWeekend: false, occurs: "performances" }),
    ];
    const cited = (text: string) => ({ text, uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x", title: "venue.test" });
    const answers: Record<string, { text: string; grounded: boolean; citations: ReturnType<typeof cited>[] }> = {
      "A quiz": { text: "2026-10-24 19:30 Quiz starts 7:30 pm.", grounded: true, citations: [cited("2026-10-24 19:30 Quiz starts 7:30 pm.")] },
      // Said, but no page cited for it: not a time.
      "A rumour": { text: "2026-10-24 21:00 probably late.", grounded: true, citations: [] },
      "A market": { text: "2026-10-25 09:00 Open 9 to 1.", grounded: true, citations: [cited("2026-10-25 09:00 Open 9 to 1.")] },
      "A brunch": { text: "2026-10-23 10:00 Brunch from ten.", grounded: true, citations: [cited("2026-10-23 10:00 Brunch from ten.")] },
      "A long run": { text: "NONE", grounded: false, citations: [] },
    };
    const run = async (wired: boolean, checked: (title: string) => object = () => ({})) => {
      const prompts: { title: string; system: string }[] = [];
      const describe = async (call: { system: string; user: string }) => {
        const title = /Happening: (.+)/.exec(call.user)![1]!;
        if (!call.system.startsWith("You find when")) return { text: "A fine thing to see.", grounded: false };
        prompts.push({ title, system: call.system });
        return answers[title]!;
      };
      const out = await collate(
        {
          ...deps(async (call) =>
            isCheck(call.schema) ? { ...CHECKED_OK, ...checked(/The card: (.+)/.exec(call.user)![1]!) } : JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A fine thing to see." },
          ),
          ...(wired ? { describe: describe as never } : {}),
        },
        WEEKEND,
        [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", listings) }],
      );
      return { ...out, prompts };
    };

    /** Run 21's ruling J: a start a search found is a note, unless the check disputed it. */
    it("notes a start a search found, and flags it only when the check disputed the time", async () => {
      const quiet = await run(true);
      const quiz = quiet.issue.happenings.find((h) => h.title === "A quiz")!;
      expect(quiz.notes?.map((n) => n.kind)).toEqual(["time-search-only"]);
      expect(quiz.flags?.map((f) => f.kind) ?? []).not.toContain("time-search-only");
      expect(quiet.counts.notesRaised).toBe("time-search-only 2");
      const disputed = await run(true, (t) => (t === "A quiz" ? { times: { verdict: "wrong", start: null, quote: null, when: "this weekend", reason: "no source says 7:30" } } : {}));
      const flagged = disputed.issue.happenings.find((h) => h.title === "A quiz")!;
      expect(flagged.flags!.map((f) => f.kind)).toEqual(expect.arrayContaining(["time-search-only", "check-unresolved"]));
      expect(flagged.notes ?? []).toEqual([]);
    });

    it("asks a grounded search for its start that day, keeps a cited time with its evidence, and leaves out the rest", async () => {
      const { issue, counts, prompts } = await run(true);
      const by = Object.fromEntries(issue.happenings.map((h) => [h.title, [h.dayLabel, h.startEvidence?.title ?? null]]));
      expect(by).toEqual({ "A quiz": ["Sat 7:30p", "venue.test"], "A market": ["Sun 9a", "venue.test"] });
      expect(issue.happenings.find((h) => h.title === "A quiz")!.startEvidence).toEqual({ url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x", title: "venue.test", words: "2026-10-24 19:30 Quiz starts 7:30 pm." });
      expect(issue.excluded!.map((e) => [e.title, e.reason])).toEqual(
        expect.arrayContaining([
          ["A rumour", "no-start-time"],
          ["A long run", "no-start-time"],
          // Found, but over before 2:30 p.m. Friday.
          ["A brunch", "early-friday"],
        ]),
      );
      // The day it was listed for; a run's whole weekend; the opening time of something kept in hours.
      const asked = Object.fromEntries(prompts.map((p) => [p.title, p.system.split("\n")[0]]));
      expect(asked["A quiz"]).toBe("You find when a happening in Baltimore starts on Saturday, October 24, 2026. Search for it.");
      expect(asked["A long run"]).toBe("You find when a happening in Baltimore starts on Friday, October 23, 2026, Saturday, October 24, 2026, Sunday, October 25, 2026. Search for it.");
      expect(asked["A market"]).toMatch(/^You find when a happening in Baltimore opens on Sunday/);
      expect(counts).toMatchObject({ timeCalls: 5, timesGrounded: 2, excludedNoTime: 2 });
      // Each answer kept to be read, with what was kept of it.
      const kept = JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "times-1.json"), "utf8"));
      expect(Object.keys(kept)).toEqual(["title", "days", "hours", "searcher", "answer", "kept"]);
      // The grounded call answered it, not the searcher (card 6).
      expect(kept.searcher).toBeNull();
      expect(existsSync(join(dir, WEEKEND.fri, "searches", "times-5.json"))).toBe(true);
    });

    it("leaves out every one without a time when no grounded search is wired, asking nothing", async () => {
      const { issue, counts } = await run(false);
      expect(issue.happenings).toEqual([]);
      expect(counts).toMatchObject({ timeCalls: 0, timesGrounded: 0, excludedNoTime: 5 });
    });

    it("keeps only a time on a day asked for, in a stretch a cited page supports", () => {
      expect(citedStarts({ text: "2026-10-24 19:30 yes\n2026-10-31 20:00 next week", citations: [cited("2026-10-24 19:30 yes"), cited("2026-10-31 20:00 next week")] }, ["2026-10-24"])).toEqual([
        { start: "2026-10-24T19:30", evidence: { url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x", title: "venue.test", words: "2026-10-24 19:30 yes" } },
      ]);
      // Cited, but for another line.
      expect(citedStarts({ text: "2026-10-24 19:30 a\n2026-10-25 15:00 b", citations: [cited("2026-10-25 15:00 b")] }, ["2026-10-24"])).toEqual([]);
      expect(citedStarts({ text: "NONE" }, ["2026-10-24"])).toEqual([]);
      // Assembly 10: the stretch the search grounded is often the page's words alone, not the date the model put before them.
      const words = (start: string, text: string, w: string) => ({ start, evidence: { url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x", title: "venue.test", words: w } });
      expect(citedStarts({ text: "2026-10-24 19:30 Doors at 7:30 p.m. for the show", citations: [cited("Doors at 7:30 p.m.")] }, ["2026-10-24"])).toEqual([words("2026-10-24T19:30", "", "Doors at 7:30 p.m.")]);
      // A 12-hour time, said with its half of the day; and noon.
      expect(citedStarts({ text: "2026-10-24 7:30 PM Doors open\n2026-10-25 12 p.m. Brunch from noon", citations: [cited("Doors open"), cited("Brunch from noon")] }, ["2026-10-24", "2026-10-25"]).map((f) => f.start)).toEqual(["2026-10-24T19:30", "2026-10-25T12:00"]);
      // A stretch too short to say anything supports nothing.
      expect(citedStarts({ text: "2026-10-24 19:30 at the bar", citations: [cited("bar")] }, ["2026-10-24"])).toEqual([]);
    });
  });

  /** a5091e1: issue 11 printed "Doors Open Baltimore" and "Doors Open Baltimore—Free Admission Day at MCHC" apart, both Sat 10a. */
  it("makes a festival and one venue's part of it one card, the festival's, its own site the primary, and keeps each block's answer", async () => {
    const input: CollateInput = {
      source: source("beat", "https://beat.test/events"),
      state: "ok",
      listings: file("beat", [
        listing({ title: "Doors Open Baltimore—Free Admission Day at MCHC", start: "2026-10-24T10:00", venue: "Maryland Center for History and Culture", primaryUrls: [{ n: 1, url: "https://www.mdhistory.test/doors-open" }] }),
        listing({ title: "Doors Open Baltimore", start: "2026-10-24T10:00", venue: "Citywide", primaryUrls: [{ n: 2, url: "https://doorsopen.test/2026" }] }),
      ]),
    };
    const pages: Record<string, TgifExtracted> = {
      "https://doorsopen.test/2026": { title: "Doors Open Baltimore 2026", finalUrl: "https://doorsopen.test/2026", text: "Doors Open Baltimore: buildings open their doors.", links: [], images: [] },
      "https://www.mdhistory.test/doors-open": { title: "Free Admission Day — MCHC", finalUrl: "https://www.mdhistory.test/doors-open", text: "Doors Open Baltimore—Free Admission Day at MCHC.", links: [], images: [] },
    };
    const reading = {
      ...deps(async (call) =>
        JSON.stringify(call.schema).includes('"groups"')
          ? // The part first, as a model may give them; the festival named the whole.
            { groups: [{ ids: ["beat:0", "beat:1"], reason: "the MCHC day is a part of Doors Open", whole: "beat:1" }], standing: [] }
          : JSON.stringify(call.schema).includes('"occurrences"')
            ? { occurrences: [] }
            : { blurb: "Buildings open their doors." },
      ),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue } = await collate(reading, WEEKEND, [input]);
    expect(issue.happenings.map((h) => [h.title, h.primaryUrl, h.primaryFrom])).toEqual([["Doors Open Baltimore", "https://doorsopen.test/2026", "own"]]);
    // The part's page stays in the card's material, for its pictures and times.
    expect(files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!.links).toContain("https://www.mdhistory.test/doors-open");
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "dedup-1.json"), "utf8"))).toEqual({
      ids: ["beat:0", "beat:1"],
      answer: { groups: [{ ids: ["beat:0", "beat:1"], reason: "the MCHC day is a part of Doors Open", whole: "beat:1" }] },
    });
  });

  /** 0f92a0e: Doors Open's primary came out mdhistory.org/events, a part's venue hub, not the festival's own site. */
  it("takes a festival's primary from its whole's own listing and detail page, never a part's page or a venue's hub", async () => {
    const org = { ...source("org", "https://org.test/events"), curated: "yes" as const };
    const beat = source("beat", "https://beat.test/events");
    const inputs2: CollateInput[] = [
      {
        source: org,
        state: "ok",
        listings: file("org", [
          listing({ title: "Doors Open Baltimore", start: "2026-10-24T10:00", venue: "Citywide", primaryUrls: [{ n: 1, url: "https://org.test/event/doors-open-baltimore/" }] }),
          listing({ title: "Doors Open Baltimore—Free Admission Day at MCHC", start: "2026-10-24T10:00", venue: "MCHC", primaryUrls: [{ n: 2, url: "https://org.test/event/doors-open-mchc/" }] }),
        ]),
      },
      { source: beat, state: "ok", listings: file("beat", [listing({ title: "Doors Open Baltimore — Free Admission Day", start: "2026-10-24T10:00", venue: "MCHC", primaryUrls: [{ n: 3, url: "http://mdhistory.test/events" }] })]) },
    ];
    const pages: Record<string, TgifExtracted> = {
      "https://org.test/event/doors-open-baltimore/": { title: "Doors Open Baltimore", finalUrl: "https://org.test/event/doors-open-baltimore/", text: "Doors Open Baltimore. ⟦1⟧ Website", links: [{ n: 1, url: "https://www.doorsopen.test/", text: "Website" }], images: [] },
    };
    const reading = {
      ...deps(async (call) =>
        JSON.stringify(call.schema).includes('"groups"')
          ? { groups: [{ ids: ["beat:0", "org:0", "org:1"], reason: "the MCHC day is a part of Doors Open", whole: "org:0" }], standing: [] }
          : JSON.stringify(call.schema).includes('"occurrences"')
            ? { occurrences: [] }
            : { blurb: "Buildings open their doors." },
      ),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue } = await collate(reading, WEEKEND, inputs2);
    expect(issue.happenings.map((h) => [h.title, h.primaryUrl, h.primaryFrom])).toEqual([["Doors Open Baltimore", "https://www.doorsopen.test/", "sponsor-site"]]);
    // The part's venue hub is never read as the festival's; it stays in the material.
    expect(reads.filter((r) => r.includes("mdhistory"))).toEqual([]);
    expect(files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!.links).toContain("http://mdhistory.test/events");
  });

  /** 316f530: run 13's Fatt Butt Rodeo ended with no picture when its one drawing call failed. */
  it("asks again for a sketch the image model failed, then makes one here; no card is ever without a picture", async () => {
    let calls = 0;
    const failing = async () => {
      calls++;
      if (calls % 2) throw new Error("model down");
      return null;
    };
    const { issue, counts } = await collate({ ...deps(model), image: failing as never }, WEEKEND, inputs);
    const walk = issue.happenings.find((h) => h.id === "2026-10-24-harbor-history-walk")!;
    expect(walk.image).toMatchObject({ from: "generated", source: "generated", width: 1000 });
    expect(issue.happenings.every((h) => h.image)).toBe(true);
    expect(calls).toBe(DRAWING_TRIES);
    expect(counts).toMatchObject({ drawingsRetried: DRAWING_TRIES - 1, sketchesMadeHere: 1, drawingsFallback: "failed 1", imagesGenerated: 0 });
    // The sketch made here is a real picture: a 1000×750 PNG, black, its frame white.
    const png = blankSketch();
    expect(imageSize(png)).toEqual({ type: "png", width: 1000, height: 750 });
    const data = inflateSync(png.subarray(41, png.length - 12));
    expect(data.length).toBe(750 * (1 + 1000 * 3));
    const pixel = (x: number, y: number) => [...data.subarray(y * 3001 + 1 + x * 3, y * 3001 + 4 + x * 3)];
    expect(pixel(10, 10)).toEqual([0, 0, 0]);
    expect(pixel(37, 400)).toEqual([255, 255, 255]);
    expect(pixel(500, 375)).toEqual([0, 0, 0]);
    // A picture chosen that cannot be made the card's (its re-encode fails): the sketch instead, never none.
    const base = deps(model);
    const broken = (async (bytes: Buffer, type: string, maxSide: number, ...rest: unknown[]) =>
      maxSide === 1000 && bytes.length >= 24 && bytes.readUInt32BE(16) === 1200 ? null : (base.reencode as (...a: unknown[]) => unknown)(bytes, type, maxSide, ...rest)) as never;
    const unmade = await collate({ ...base, reencode: broken }, WEEKEND, inputs);
    expect(unmade.issue.happenings.find((h) => h.id === "2026-10-23-opening-night-at-the-gallery")!.image).toMatchObject({ from: "generated" });
  });

  /** fba954c: 84 of run 11's 90 drawings had no picture to choose from; one is gathered first, step by step. */
  describe("a picture gathered before a drawing", () => {
    const page = (url: string, title: string, text: string, ogImage: string | null, links: string[] = []): TgifExtracted & { ogImage?: string | null } => ({ title, finalUrl: url, text, links: links.map((u, i) => ({ n: i + 1, url: u, text: "" })), images: [], ...(ogImage ? { ogImage } : {}) });
    const run = async (
      listings: Listing[],
      pages: Record<string, ReturnType<typeof page>>,
      answer: { text: string; grounded: boolean; citations: { text: string; uri: string; title: string | null }[]; sources?: { uri: string; title: string | null }[] } | null = null,
      locate: (url: string) => Promise<string | null> = async () => null,
      curatorDomains: string[] = [],
      people: string[] = [],
    ) => {
      const asked: string[] = [];
      const base = deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A show.", ...(people.length ? { people } : {}) }));
      const out = await collate(
        {
          ...base,
          read: (async (_r: unknown, profile: string, url: string) => {
            reads.push(`${profile} ${url}`);
            const found = pages[url];
            return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
          }) as never,
          fetchAsset: (async (_r: unknown, _p: unknown, src: string) => (src.startsWith("https://og.test/") ? { kind: "asset", body: pngHeader(1200, 800), contentType: "image/png" } : { kind: "refused", reason: "no", status: 404 })) as never,
          // Never the network: a redirect leads only where a test says.
          locate,
          ...(answer
            ? {
                describe: (async (call: { system: string }) => {
                  if (!call.system.startsWith("You find the web page")) return { text: "A show.", grounded: false };
                  asked.push(call.system);
                  return sourced(answer);
                }) as never,
              }
            : {}),
        },
        WEEKEND,
        [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", listings) }, ...curatorDomains.map((d): CollateInput => ({ source: source(d.split(".")[0]!, `https://${d}/calendar/embed`), state: "failed", listings: null }))],
      );
      return { ...out, asked };
    };

    it("takes from its sponsor's list, read once, its own picture there, never the site's og:image", async () => {
      // The list shows its poster by its title; the site's og:image is its logo (run 38's Ottobar).
      const list = { ...page("http://metro.test/events", "Metro", "Shows ⟦img 1⟧ Death Of Summer", "https://og.test/metro-logo.png"), images: [img(1, "https://og.test/death-of-summer.png")] };
      list.images[0]!.alt = "DEATH OF SUMMER";
      const { issue, counts } = await run([listing({ title: "Death Of Summer", start: "2026-10-23T19:00", venue: "Metro", primaryUrls: [{ n: 1, url: "http://metro.test/events" }] })], { "http://metro.test/events": list });
      expect(issue.happenings[0]).toMatchObject({ primaryFrom: "sponsor-site", image: { from: "primary", source: "sponsor" } });
      expect(reads.filter((r) => r.includes("metro.test"))).toEqual(["anon http://metro.test/events"]);
      expect(counts).toMatchObject({ sponsorListReads: 1, sponsorLogosRefused: 1, picturesGatheredSponsor: 1, sponsorPictureReads: 0, imagesGenerated: 0 });
      // A list with only its logo gives the card nothing: it is drawn.
      const logo = await run([listing({ title: "Death Of Summer", start: "2026-10-23T19:00", venue: "Metro", primaryUrls: [{ n: 1, url: "http://metro.test/events" }] })], { "http://metro.test/events": page("http://metro.test/events", "Metro", "Shows", "https://og.test/metro-logo.png") });
      expect(logo.issue.happenings[0]!.image).toMatchObject({ from: "generated" });
    });

    it("takes its own page's picture for sharing, read already, before any further read", async () => {
      const { issue, counts } = await run([listing({ title: "A gallery opening", start: "2026-10-23T19:00", venue: "Gallery", primaryUrls: [{ n: 1, url: "https://gallery.test/e/opening" }] })], {
        "https://gallery.test/e/opening": page("https://gallery.test/e/opening", "A gallery opening", "A gallery opening, Friday at 7.", "https://og.test/opening.png"),
      });
      expect(issue.happenings[0]).toMatchObject({ primaryFrom: "own", image: { from: "primary", source: "primary" } });
      expect(reads).toEqual(["anon https://gallery.test/e/opening"]);
      expect(counts).toMatchObject({ picturesGatheredPage: 1, picturesGatheredSponsor: 0, pictureSearches: 0, imagesGenerated: 0 });
    });

    /** Run 53's Crazy Apes and Cold Vein: a venue's list the search named is never the main link; its block is the card's words. */
    it("keeps a list the search names off the main link, its block the card's words, its card still without its own page", async () => {
      const textOnly = listing({ title: "Back To School With Bam", start: "2026-10-24T12:00", venue: "Red Emma's" });
      const listText = "Upcoming at Red Emma's\n\nPoetry Night\nThursday, October 22, 7pm\n\nBack To School With Bam: Abolition 101\nSaturday, October 24, noon\n\nBook Club\nSunday, October 25, 3pm";
      // By its address: the list's segment ends "-events".
      const listUrl = "https://redemmas.test/red-emmas-upcoming-events";
      const byUrl = await run([textOnly], { [listUrl]: page(listUrl, "Events | Red Emma's", listText, "https://og.test/cafe.png") }, { text: listUrl, grounded: true, citations: [] });
      expect(byUrl.issue.happenings[0]!.primaryFrom).not.toBe("search");
      expect(byUrl.issue.happenings[0]!.primaryUrl).not.toBe(listUrl);
      expect(byUrl.counts).toMatchObject({ pictureSearchesRefused: "general 1", ownPageListReads: 1, listBlocksFromSearch: 1, primaryReadsFromSearch: 0, descriptionsRewritten: 1 });
      const material = files.readMaterial(WEEKEND.fri, byUrl.issue.happenings[0]!.id)!;
      expect(material.own).toBeUndefined();
      expect(material.texts[0]).toContain("Back To School With Bam: Abolition 101\nSaturday, October 24, noon");
      expect(material.texts[0]).not.toContain("Poetry Night");
      expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8")).list).toMatchObject({ url: listUrl, block: true });
      // By its words: an address that reads like one event's, a page listing others by their dates.
      const eventLike = "https://redemmas.test/e/bam";
      const byWords = await run([textOnly], { [eventLike]: page(eventLike, "Events | Red Emma's", listText, "https://og.test/cafe.png") }, { text: eventLike, grounded: true, citations: [] });
      expect(byWords.issue.happenings[0]!.primaryUrl).not.toBe(eventLike);
      expect(byWords.counts).toMatchObject({ pictureSearchesRefused: "list 1", listBlocksFromSearch: 1, pictureSearchReads: 0 });
      expect(files.readMaterial(WEEKEND.fri, byWords.issue.happenings[0]!.id)!.texts[0]).toContain("Saturday, October 24, noon");
      // A list whose link titled as it is its own page: that page is its own, by the list (ownFromList), and no block.
      const own = "https://redemmas.test/e/back-to-school-with-bam";
      const linked = { ...page(listUrl, "Events | Red Emma's", listText.replace("Back To School With Bam: Abolition 101", "⟦1⟧ Back To School With Bam"), "https://og.test/cafe.png"), links: [{ n: 1, url: own, text: "Back To School With Bam" }] };
      const followed = await run([textOnly], { [listUrl]: linked, [own]: page(own, "Back To School With Bam", "Back To School With Bam: Abolition 101. Saturday, October 24, noon.", "https://og.test/bam.png") }, { text: listUrl, grounded: true, citations: [] });
      expect(followed.issue.happenings[0]).toMatchObject({ primaryUrl: own, primaryFrom: "search" });
      // That page titled as the venue, others dated under it: its address names it, so no list (run 55).
      const venueTitled = await run([textOnly], { [listUrl]: linked, [own]: page(own, "Red Emma's", "Back To School With Bam: Abolition 101\nSaturday, October 24, noon\nPoetry Night\nThursday, October 29\nBook Club\nSunday, November 1", "https://og.test/bam.png") }, { text: listUrl, grounded: true, citations: [] });
      expect(venueTitled.counts).toMatchObject({ ownFromList: 1 });
      expect(followed.counts).toMatchObject({ ownFromList: 1, listBlocksFromSearch: 0 });
      expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8")).list).toEqual({ url: listUrl, kind: "read", followed: own, kept: true });
      // A list naming it on no day of this weekend gives no block: nothing more.
      const elsewhere = await run([textOnly], { [listUrl]: page(listUrl, "Events | Red Emma's", listText.replace("Saturday, October 24", "Saturday, November 14"), "https://og.test/cafe.png") }, { text: listUrl, grounded: true, citations: [] });
      expect(elsewhere.counts.listBlocksFromSearch).toBe(0);
    });

    /** Run 16's ruling: the read is the gate, not the search's citations (44 of 68 good addresses had been refused). */
    it("reads once any address a grounded search names, and takes its picture only from a page naming it and a day this weekend", async () => {
      const textOnly = listing({ title: "Back To School With Bam", start: "2026-10-24T12:00", venue: "Red Emma's" });
      const pages = { "https://redemmas.test/events/bam": page("https://redemmas.test/events/bam", "Back To School With Bam", "Back To School With Bam: Abolition 101. Saturday, October 24, noon.", "https://og.test/bam.png") };
      // No citation at all: an address alone, as the search answers.
      const found = await run([textOnly], pages, { text: "https://redemmas.test/events/bam", grounded: true, citations: [] });
      expect(found.asked).toHaveLength(1);
      // Its own page found by the search is read like one found on the listing (36ba15a): its main link, its words its own.
      expect(found.issue.happenings[0]).toMatchObject({ primaryUrl: "https://redemmas.test/events/bam", primaryFrom: "search", image: { from: "primary", source: "search" } });
      expect(found.counts).toMatchObject({ pictureSearches: 1, pictureSearchReads: 1, picturesGatheredSearch: 1, imagesGenerated: 0, primaryReadsFromSearch: 1, descriptionsRewritten: 1 });
      const material = files.readMaterial(WEEKEND.fri, found.issue.happenings[0]!.id)!;
      expect(material).toMatchObject({ own: true });
      expect(material.texts[0]).toContain("Back To School With Bam: Abolition 101. Saturday, October 24, noon.");
      // A ticket page found so: its words the card's ticket text, not its own page's.
      const ticket = "https://www.eventbrite.com/e/back-to-school-with-bam-1";
      const sold = await run([textOnly], { [ticket]: page(ticket, "Back To School With Bam", "Back To School With Bam: Abolition 101. Saturday, October 24, noon. Doors 11:30 am.", "https://og.test/bam.png") }, { text: ticket, grounded: true, citations: [] });
      const soldMaterial = files.readMaterial(WEEKEND.fri, sold.issue.happenings[0]!.id)!;
      expect(soldMaterial.ticketText).toContain("Doors 11:30 am.");
      expect(soldMaterial.own).toBeUndefined();
      // Run 55's Crazy Apes: an event's own Eventbrite page, titled otherwise, the events dated under it no list.
      const event = "https://www.eventbrite.com/e/tickets-2";
      const related = await run([textOnly], { [event]: page(event, "Tickets | Eventbrite", "Back To School With Bam\nSaturday, October 24, noon\nPunk Matinee\nSaturday, October 31\nNoise Night\nFriday, November 6", "https://og.test/bam.png") }, { text: event, grounded: true, citations: [] });
      expect(related.counts).toMatchObject({ pictureSearchReads: 1, pictureSearchesRefused: "" });
      // Run 55's VILLAGER: an act's name in its address, Maryland Art Place's programs page, the others under it no list.
      const talk = listing({ title: "Artist Talk", start: "2026-10-24T14:00", venue: "Maryland Art Place" });
      const program = "https://mdart.test/programs/villager-hotel-indigo";
      const programs = { [program]: page(program, "Maryland Art Place", "VILLAGER | Hotel Indigo\nArtist Talk: Saturday, October 24 | 2 PM\nARTificial\nOn View: January 22 - March 14\nRoo Taylor | Hotel Indigo\nOn View: April 17 - July 17, 2026", "https://og.test/villager.png") };
      const byAct = await run([talk], programs, { text: program, grounded: true, citations: [] }, undefined, [], ["VILLAGER"]);
      expect(byAct.counts).toMatchObject({ pictureSearchReads: 1, pictureSearchesRefused: "" });
      expect((await run([talk], programs, { text: program, grounded: true, citations: [] })).counts.pictureSearchesRefused).toBe("list 1");
      // A made-up address fails at the read: refused as unread, the sketch made here, never no picture (316f530).
      reads = [];
      const missing = await run([textOnly], pages, { text: "https://redemmas.test/events/no-such-page", grounded: true, citations: [] });
      expect(reads).toEqual(["anon https://redemmas.test/events/no-such-page"]);
      expect(missing.counts).toMatchObject({ pictureSearches: 1, pictureSearchReads: 0, picturesGatheredSearch: 0, pictureSearchesRefused: "unread 1", sketchesMadeHere: 1 });
      expect(missing.issue.happenings[0]!.image).toMatchObject({ from: "generated", source: "generated" });
      // Each answer kept with its verdict (0f92a0e).
      expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8"))).toMatchObject({ title: "Back To School With Bam", verdict: { url: "https://redemmas.test/events/no-such-page" } });
      // A page read that is not this happening's, or names no day of this weekend: its picture is not taken.
      const other = await run([textOnly], { "https://redemmas.test/events/bam": page("https://redemmas.test/events/bam", "Red Emma's", "Our café's opening hours. Saturday, October 24.", "https://og.test/cafe.png") }, { text: "https://redemmas.test/events/bam", grounded: true, citations: [] });
      expect(other.counts).toMatchObject({ pictureSearchReads: 0, picturesGatheredSearch: 0, pictureSearchesRefused: "not-this-happening 1" });
      const undated = await run([textOnly], { "https://redemmas.test/events/bam": page("https://redemmas.test/events/bam", "Back To School With Bam", "Back To School With Bam: Abolition 101. Saturday, March 20.", "https://og.test/bam.png") }, { text: "https://redemmas.test/events/bam", grounded: true, citations: [] });
      expect(undated.counts).toMatchObject({ pictureSearchReads: 0, picturesGatheredSearch: 0, pictureSearchesRefused: "no-date 1" });
      // A domain the search cites nothing on is its guess (fa47d4e: zenwest.com/events): none found, nothing read.
      reads = [];
      const guessed = await run([textOnly], pages, { text: "https://redemmas.test/events/bam", grounded: true, citations: [], sources: [{ uri: "https://other.test/p", title: null }] });
      expect(reads).toEqual([]);
      expect(guessed.counts.pictureSearchesRefused).toBe("uncited 1");
      // A checkout is never read.
      reads = [];
      const flow = await run([textOnly], pages, { text: "https://redemmas.test/checkout", grounded: true, citations: [] });
      expect(reads).toEqual([]);
      expect(flow.counts.pictureSearchesRefused).toBe("flow 1");
    });

    /** Run 17: 14 answers were the search's own grounding redirect, refused as a curator's (google.com). */
    it("resolves an answer that is the search's own redirect by its Location alone, and reads where it leads", async () => {
      const textOnly = listing({ title: "Back To School With Bam", start: "2026-10-24T12:00", venue: "Red Emma's" });
      const pages = { "https://redemmas.test/events/bam": page("https://redemmas.test/events/bam", "Back To School With Bam", "Back To School With Bam. Saturday, October 24.", "https://og.test/bam.png") };
      const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ";
      const located: string[] = [];
      // google.com is a curator's here (a calendar embed's source), as in run 17: the redirect is resolved before that test.
      const resolved = await run([textOnly], pages, { text: redirect, grounded: true, citations: [] }, async (url) => (located.push(url), "https://redemmas.test/events/bam"), ["google.com"]);
      expect(located).toEqual([redirect]);
      expect(resolved.issue.happenings[0]!.image).toMatchObject({ source: "search" });
      expect(resolved.counts).toMatchObject({ pictureSearchRedirects: 1, pictureSearchReads: 1, picturesGatheredSearch: 1 });
      // Its record says where the answer led, and what the read found.
      expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8"))).toMatchObject({ redirect, verdict: { url: "https://redemmas.test/events/bam" }, read: { kind: "read", kept: true, title: "Back To School With Bam" } });
      // Led nowhere: refused, never read. To a calendar: refused as its own page, read once as the organiser's list (part 2).
      reads = [];
      const nowhere = await run([textOnly], pages, { text: redirect, grounded: true, citations: [] }, async () => null);
      expect(nowhere.counts.pictureSearchesRefused).toBe("redirect-unresolved 1");
      const calendar = await run([textOnly], pages, { text: redirect, grounded: true, citations: [] }, async () => "https://redemmas.test/events");
      expect(calendar.counts.pictureSearchesRefused).toBe("general 1");
      expect(reads).toEqual(["anon https://redemmas.test/events"]);
      expect(calendar.counts).toMatchObject({ ownPageListReads: 1, ownFromList: 0 });
    });

    /** b534dc1: each grounded source's page resolved at answer time; the fallback reads it without asking its redirect again. */
    it("reads a grounded source by the page resolved at answer time, asking no redirect again", async () => {
      const textOnly = listing({ title: "Back To School With Bam", start: "2026-10-24T12:00", venue: "Red Emma's" });
      const pages = { "https://redemmas.test/events/bam": page("https://redemmas.test/events/bam", "Back To School With Bam", "Back To School With Bam. Saturday, October 24.", "https://og.test/bam.png") };
      const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/b";
      const located: string[] = [];
      const answer = { text: "https://redemmas.test/events/bam-made-up-slug", grounded: true, citations: [], sources: [{ uri: redirect, url: "https://redemmas.test/events/bam", title: null }] } as never;
      reads = [];
      const found = await run([textOnly], pages, answer, async (url) => (located.push(url), null));
      expect(located).toEqual([]);
      expect(reads).toEqual(["anon https://redemmas.test/events/bam-made-up-slug", "anon https://redemmas.test/events/bam"]);
      expect(found.counts).toMatchObject({ pictureSearchSourceReads: 1, pictureSearchRedirects: 0 });
    });

    /** Run 18, ruling G: the slugs it named were often made up; the pages it grounded on are real. */
    it("reads the first page the search grounded on when the address it named fails, and one read more at most", async () => {
      const textOnly = listing({ title: "Back To School With Bam", start: "2026-10-24T12:00", venue: "Red Emma's" });
      const pages = {
        "https://redemmas.test/events/bam": page("https://redemmas.test/events/bam", "Back To School With Bam", "Back To School With Bam. Saturday, October 24.", "https://og.test/bam.png"),
        "https://other.test/e/x": page("https://other.test/e/x", "Something else", "Saturday, October 24.", null),
      };
      const r = (k: string) => `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${k}`;
      const leads: Record<string, string> = { [r("a")]: "https://redemmas.test/events", [r("b")]: "https://redemmas.test/events/bam", [r("c")]: "https://other.test/e/x" };
      const answer = (sources: string[]) => ({ text: "https://redemmas.test/events/bam-made-up-slug", grounded: true, citations: [], sources: [{ uri: "https://not-a-redirect.test/p", title: null }, ...sources.map((uri) => ({ uri, title: null }))] });
      const located: string[] = [];
      const locate = async (url: string) => (located.push(url), leads[url] ?? null);
      reads = [];
      const found = await run([textOnly], pages, answer([r("a"), r("b"), r("c")]), locate);
      // The calendar it led to first is passed over unread; the event's page is read and kept; the third never resolved.
      expect(located).toEqual([r("a"), r("b")]);
      expect(reads).toEqual(["anon https://redemmas.test/events/bam-made-up-slug", "anon https://redemmas.test/events/bam"]);
      expect(found.issue.happenings[0]!.image).toMatchObject({ source: "search" });
      expect(found.counts).toMatchObject({ pictureSearchSourceReads: 1, pictureSearchReads: 1, picturesGatheredSearch: 1, pictureSearchesRefused: "unread 1" });
      expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8"))).toMatchObject({ verdict: { url: "https://redemmas.test/events/bam" }, fallback: { url: "https://redemmas.test/events/bam", read: { kind: "read", kept: true } } });
      // Its first such page not this happening's: refused, and no other read.
      reads = [];
      const other = await run([textOnly], pages, answer([r("c"), r("b")]), locate);
      expect(reads).toEqual(["anon https://redemmas.test/events/bam-made-up-slug", "anon https://other.test/e/x"]);
      expect(other.counts).toMatchObject({ pictureSearchSourceReads: 1, pictureSearchReads: 0, pictureSearchesRefused: "source not-this-happening 1, unread 1" });
      // A source's page at an address naming it, the others dated under it no list (run 55).
      const slugged = "https://redemmas.test/events/back-to-school";
      const venueList = page(slugged, "Red Emma's", "Back To School With Bam\nSaturday, October 24\nPoetry Night\nThursday, October 29\nBook Club\nSunday, November 1", null);
      const bySlug = await run([textOnly], { ...pages, [slugged]: venueList }, { ...answer([]), sources: [{ uri: r("d"), url: slugged, title: null }] } as never, locate);
      expect(bySlug.counts).toMatchObject({ pictureSearchSourceReads: 1, pictureSearchReads: 1 });
      // No fallback when nothing was read: an answer of NONE, or a calendar.
      located.length = 0;
      await run([textOnly], pages, { ...answer([r("b")]), text: "NONE" }, locate);
      await run([textOnly], pages, { ...answer([r("b")]), text: "https://redemmas.test/events" }, locate);
      expect(located).toEqual([]);
    });

    it("keeps what each search's read found, kept or why not", async () => {
      const textOnly = listing({ title: "Back To School With Bam", start: "2026-10-24T12:00", venue: "Red Emma's" });
      const other = await run([textOnly], { "https://redemmas.test/events/bam": page("https://redemmas.test/events/bam", "Red Emma's", "Hours. Saturday, October 24.", null) }, { text: "https://redemmas.test/events/bam", grounded: true, citations: [] });
      expect(other.counts.pictureSearchesRefused).toBe("not-this-happening 1");
      expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8")).read).toEqual({ kind: "read", title: "Red Emma's", kept: false, refused: "not-this-happening" });
      await run([textOnly], {}, { text: "https://redemmas.test/events/gone", grounded: true, citations: [] });
      // A read that failed says why, as the reading path said it (run 18: 14 failed, none said why).
      expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8")).read).toEqual({ kind: "failed", why: "upstream: nope" });
    });

    it("gathers nothing for a card that has a picture of its own", async () => {
      const { counts } = await run([listing({ title: "A show", start: "2026-10-24T19:00", venue: "Hall", images: [img(1, "https://og.test/listing.png")], primaryUrls: [{ n: 1, url: "http://metro.test/events" }] })], {}, { text: "NONE", grounded: false, citations: [] });
      // Its sponsor's list is read once for its own page; never again for a picture.
      expect(reads).toEqual(["anon http://metro.test/events"]);
      expect(counts).toMatchObject({ sponsorPictureReads: 0, pictureSearches: 0, picturesGatheredSponsor: 0, imagesGenerated: 0 });
    });

    it("takes any web address a search answer names to be read, never a street address, a flow or a curator's page", () => {
      const curators = new Set(["beat.test"]);
      // Why each is refused, for the run's tally (0f92a0e).
      expect([
        ownPageVerdict({ text: "https://www.redemmas.test/events/bam." }, curators),
        ownPageVerdict({ text: "http://theottobar.test/event/fat-butt-rodeo/" }, curators),
        ownPageVerdict({ text: "NONE" }, curators),
        ownPageVerdict({ text: "The Red Emma's page." }, curators),
        ownPageVerdict({ text: "https://redemmas.test/login" }, curators),
        ownPageVerdict({ text: "https://beat.test/bam" }, curators),
      ]).toEqual([{ url: "https://www.redemmas.test/events/bam" }, { url: "http://theottobar.test/event/fat-butt-rodeo/" }, { why: "none" }, { why: "no-address" }, { why: "flow" }, { why: "curator" }]);
      expect(tallied(tallied(tallied("", "unread"), "none"), "unread")).toBe("unread 2, none 1");
      // Run 15: 37 of 51 answers were a street address, refused as no address; the prompt asks for the page's URL.
      expect(ownPageVerdict({ text: "401 East 30th Street, Baltimore, MD 21218" }, curators)).toEqual({ why: "no-address" });
      expect(ownPageVerdict({ text: "2140 McCulloh Street" }, curators)).toEqual({ why: "no-address" });
      expect(ownPagePrompt("Swing Night", null, null, WEEKEND).system).toContain("Write the page's URL alone on one line: its web address, starting with https://, never a street address, a venue's calendar, events list or home page, or a search's own redirect.");
      // Run 17: a venue's calendar or events list is never this one event's page; kept as a list to read (part 2).
      expect(ownPageVerdict({ text: "https://theottobar.test/calendar" }, curators)).toEqual({ why: "general", list: "https://theottobar.test/calendar" });
      expect(ownPageVerdict({ text: "https://redemmas.test/events" }, curators)).toEqual({ why: "general", list: "https://redemmas.test/events" });
    });

    it("keeps a page read only when it names the happening and a day of this weekend", () => {
      const named = { title: "Fat Butt Rodeo — Ottobar", text: "FAT BUTT RODEO. Friday Oct 23, doors 10pm." };
      // Run 16's own: the venue's spelling of "Fatt Butt Rodeo" names it, two words of three.
      expect(ownPageRead(named, "Fatt Butt Rodeo", WEEKEND)).toBeNull();
      expect(ownPageRead(named, "Panda Den", WEEKEND)).toBe("not-this-happening");
      expect(ownPageRead({ title: "Fat Butt Rodeo", text: "2026-10-25 · 9pm" }, "Fat Butt Rodeo", WEEKEND)).toBeNull();
      expect(ownPageRead({ title: "Fat Butt Rodeo", text: "Next: Nov 20." }, "Fat Butt Rodeo", WEEKEND)).toBe("no-date");
      expect(ownPageRead(null, "Fat Butt Rodeo", WEEKEND)).toBe("unread");
    });

    /** Run 53's Crazy Apes and Cold Vein: a venue's list, naming the show and a day of this weekend, kept as its own. */
    it("refuses a page that lists other happenings by their dates, never an own page dating its performances", () => {
      const list = { title: "Events | Zen West", text: "Upcoming\n\nTrivia Night\nThursday, October 22, 8PM\n\nFat Butt Rodeo\nFriday, October 23 · 10PM ⟦4⟧\n\nKaraoke\nSaturday, October 24" };
      expect(ownPageRead(list, "Fatt Butt Rodeo", WEEKEND)).toBe("list");
      expect(listedPage(list, "Fatt Butt Rodeo", 2026)).toBe(true);
      // One other entry is no list; nor a page titled as the happening, whatever it lists beside it.
      expect(ownPageRead({ ...list, text: list.text.replace("Karaoke\nSaturday, October 24", "") }, "Fatt Butt Rodeo", WEEKEND)).toBeNull();
      expect(ownPageRead({ ...list, title: "Fat Butt Rodeo | Zen West" }, "Fatt Butt Rodeo", WEEKEND)).toBeNull();
      // Its performances, one date under another, and a long paragraph above a date, are no entries.
      const run = { title: "The Vagabond Players", text: "Sweeney Todd\nFriday, October 23, 8pm\nSaturday, October 24, 8pm\nSunday, October 25, 2pm\nFriday, October 30, 8pm\n" + "A".repeat(121) + "\nNovember 6\n" + "B".repeat(121) + "\nNovember 7" };
      expect(ownPageRead(run, "Sweeney Todd", WEEKEND)).toBeNull();
      // The same heading twice is one entry.
      expect(listedPage({ title: "Events", text: "Trivia Night\nOctober 22\nTrivia Night\nOctober 29\nFat Butt Rodeo\nOctober 23" }, "Fatt Butt Rodeo", 2026)).toBe(false);
      expect(LIST_ENTRIES).toBe(2);
    });

    /**
     * Run 55: of the eleven pages Sonnet's own-page searches named, ten refused, seven of them own pages (hand-built
     * from their reads' shapes): called lists for the events under them, undated for Wax Atlas's "07 Nov" and
     * "SUN 11.08", another happening for a page naming the headliner alone. Black Cherry's list stays a list.
     */
    it("keeps run 55's own pages its searches found, and refuses its list", () => {
      // Run 55's weekend.
      const run55 = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
      const crazy = "Crazy Apes, Alive Internet Theory, Money Grab, Jacob Sellner & The Optimists, Paulie Boy Blues";
      const eventbrite = {
        title: "Crazy Apes w/AliveInternetTheory,MoneyGrab, Jacob Sellner & The Optimists Tickets, Friday, November 6 • 6:30 PM - 11:30 PM | Eventbrite",
        text: "Crazy Apes w/AliveInternetTheory,MoneyGrab, Jacob Sellner & The Optimists\nFriday, November 6 · 6:30 - 11:30pm EST\nCrazy Apes, Alive Internet Theory, Money Grab, Jacob Sellner & The Optimists and Paulie Boy Blues at Zen West.\nMore events from this organizer\nPunk Matinee\nSaturday, November 14\nNoise Night\nFriday, November 20",
      };
      const mind = { title: "Tarot Salon — Mind on Fire", text: "Back to All Events\nTarot Salon\nSunday, November 8, 2026\n8:00 PM\nJoin Mind on Fire for a tarot salon at the new moon.\nAlso featuring a new solo set by INFINITY KNIVES.\nPrevious\nPrevious\nMarch 27\nProcedures" };
      const residual = "Residual Heat, a group exhibition of work by MICA Ceramics BFA class of 2026";
      const mica = { title: "Residual Heat | MICA", text: "Residual Heat\nDate\nOctober 23, 2026 – November 10, 2026\nA group exhibition of work by the MICA Ceramics BFA class of 2026.\nClosing Reception: Friday, November 6, 5–7 PM\nRelated Events\nOpen Studio Night\nNovember 12, 2026\nSenior Thesis Talks\nNovember 19, 2026" };
      const map = { title: "Maryland Art Place", text: "VILLAGER | Hotel Indigo\nAnnual and Special Programs featured at Maryland Art Place\nYoung Blood Artist Talk + Mentor Mixer\nFriday, August 21\nVILLAGER | Hotel Indigo\nOn View: September 19 - November 13, 2026\nArtist Talk: Sunday, November 8 | 2 PM - 4 PM\nARTificial\nOn View: January 22 - March 14\nRoo Taylor | Hotel Indigo\nOn View: April 17 - July 17, 2026" };
      const villager = "https://mdartplace.org/programs/2026/09/22/villager-hotel-indigo";
      const coldVein = { title: "Cold Vein / Beast from the East / Polluted Tongue / Tugboat – Wax Atlas Shows", text: "SEE FULL CALENDAR\nCold Vein / Beast from the East / Polluted Tongue / Tugboat\n07 Nov | $10 - ALL AGES\n7:00 pm |\nHARDCORE AND HEAVY VIBES" };
      const malaria = { title: "SUN 11.08 – Miss Malaria / jade. / Angel of entrails / Feign things – Wax Atlas Shows", text: "SEE FULL CALENDAR\nSUN 11.08 – Miss Malaria / jade. / Angel of entrails / Feign things\n7:00 pm |\nA NITE FOR NOIZY PALS\nDoors at 7pm Music 8:00, $10" };
      const sirens = "Sleeping With Sirens, Rain City Drive, Shyeye";
      const nevermore = { title: "Sleeping With Sirens: An Ending In Itself Tour – Nevermore Hall", text: "Sleeping With Sirens\nSunday, November 8, 2026\nBuy Tickets\nPost navigation\nPrevious\nLenny Pearce – Toddler Rave World Tour\nJune 12, 2026\nNext\nThe Story So Far\nJune 15, 2026\nYou May Also Like\nPeriphery" };
      const blackCherry = { title: "Upcoming Events - BLACK CHERRY PUPPET THEATER", text: "UPCOMING EVENTS\nFriday November 6, 2026 Pique Collective & Black Cherry Puppet Theater present JOHN BARLEYCORN MUST DIE\nSecond Sunday Family Performances\nSunday, November 8th\nPuppet Slamwich\nSaturday November 14th\nChamber Music\nThursday November 19th" };
      expect(ownPageRead(eventbrite, crazy, run55, "https://www.eventbrite.com/e/crazy-apes-tickets-1000000000001")).toBeNull();
      expect(ownPageRead(mind, "Mind On Fire, Infinity Knives", run55, "https://www.mindonfire.test/events/2026/11/8/tarot-salon")).toBeNull();
      expect(ownPageRead(mica, residual, run55, "https://www.mica.test/events-exhibitions/details/residual-heat/")).toBeNull();
      expect(ownPageRead(map, "Artist Talk", run55, villager, ["VILLAGER"])).toBeNull();
      expect(ownPageRead(coldVein, "Cold Vein, Beast From The East, Polluted Tongue, Tugboat", run55)).toBeNull();
      expect(ownPageRead(malaria, "Miss Malaria, Jade, Angel of Entrails, Feign Things", run55)).toBeNull();
      expect(ownPageRead(nevermore, sirens, run55, "https://nevermorehall.test/events/sleeping-with-sirens/")).toBeNull();
      expect(ownPageRead(blackCherry, "Pique Collective", run55, "https://www.blackcherry.test/upcoming-events.html")).toBe("list");
      // VILLAGER's, its act unknown, is the programs list it reads as; a page naming neither its title nor headliner, another's.
      expect(ownPageRead(map, "Artist Talk", run55, villager)).toBe("list");
      expect(ownPageRead(nevermore, "Rain City Drive, Sleeping With Sirens, Shyeye", run55)).toBe("not-this-happening");
      // Each rule alone: an event's address on a ticket host; an address naming it; a related heading below it.
      const untitled = { title: "Tickets | Eventbrite", text: eventbrite.text.replace("More events from this organizer", "Zen West") };
      expect(listedPage(untitled, crazy, 2026)).toBe(true);
      expect(listedPage(untitled, crazy, 2026, "https://www.eventbrite.com/e/tickets-1000000000001")).toBe(false);
      expect(listedPage(untitled, crazy, 2026, "https://club.test/e/tickets-1000000000001")).toBe(true);
      expect(listedPage({ ...mica, title: "MICA" }, residual, 2026, "https://www.mica.test/details/residual-heat/")).toBe(false);
      expect(listedPage({ ...mica, title: "MICA" }, residual, 2026, "https://www.mica.test/details/heat/")).toBe(false);
      const below = { title: "Club", text: "Noise Night\nFriday, November 6\nRelated Events\nPunk Matinee\nSaturday, November 14\nSynth Night\nFriday, November 20" };
      expect(listedPage({ ...below, text: below.text.replace("Related Events", "Coming Soon") }, "Noise Night", 2026)).toBe(true);
      expect(listedPage(below, "Noise Night", 2026)).toBe(false);
      expect(listedPage({ ...below, text: below.text.replace("Noise Night\n", "Doors\n") }, "Noise Night", 2026)).toBe(true);
      expect(listedPage({ ...below, text: `Club Calendar\n${below.text}` }, "Noise Night", 2026)).toBe(false);
      for (const heading of ["You May Also Like", "Related", "More events from this organizer", "Upcoming shows at Club"]) expect(listedPage({ ...below, text: below.text.replace("Related Events", heading) }, "Noise Night", 2026), heading).toBe(false);
      for (const heading of ["More info", "Related reading list", "Our programs are related"]) expect(listedPage({ ...below, text: below.text.replace("Related Events", heading) }, "Noise Night", 2026), heading).toBe(true);
    });

    it("knows a site's community calendar by its path", () => {
      for (const url of ["https://www.wypr.test/community-calendar/event/ras-griot-1", "https://paper.test/Community-Events/", "https://paper.test/news/community-listings"]) expect(onListingPath(url), url).toBe(true);
      for (const url of ["https://club.test/calendar/event/ras-griot", "https://club.test/community-calendars-guide", "https://club.test/our-community-calendar/", "not a url"]) expect(onListingPath(url), url).toBe(false);
    });

    it("reads a title's headliner, and an address naming the happening", () => {
      expect(headlinerOf("Sleeping With Sirens, Rain City Drive, Shyeye")).toBe("Sleeping With Sirens");
      expect(headlinerOf("Cold Vein / Beast From The East")).toBe("Cold Vein");
      expect(headlinerOf("Crazy Apes w/AliveInternetTheory")).toBe("Crazy Apes");
      expect(headlinerOf("Luxury & Loss | Opening Day Artist Talks")).toBeNull();
      expect(headlinerOf("AC/DC Tribute")).toBeNull();
      expect(headlinerOf("Earth/Sky Show")).toBeNull();
      expect(headlinerOf("The, Jazz Trio")).toBeNull();
      expect(slugNames("https://club.test/events/residual-heat/", "Residual Heat, a group exhibition", [])).toBe(true);
      expect(slugNames("https://club.test/events/heat/", "Residual Heat, a group exhibition", [])).toBe(false);
      expect(slugNames("https://club.test/2026/11/residual", "Residual 2026 Heat", [])).toBe(false);
      expect(slugNames("https://club.test/programs/villager-hotel-indigo", "Artist Talk", ["VILLAGER"])).toBe(true);
      expect(slugNames("https://club.test/programs/villager", "Artist Talk", ["Villager Band", "Other Act"])).toBe(false);
      expect(slugNames("https://club.test/programs/the", "Artist Talk", ["The"])).toBe(false);
      expect(slugNames("https://club.test/a%E0", "Residual Heat", [])).toBe(false);
      expect(slugNames("not a url", "Residual Heat", [])).toBe(false);
      expect(slugNames("https://club.test/residual%20heat", "Residual Heat", [])).toBe(true);
    });
  });

  /** 820a2ca: 81 pictures undecoded in assembly 10, most of the 66 drawn instead; a real picture beats a drawing. */
  it("decodes through Chrome a picture the header reader cannot, and names the formats neither can", async () => {
    const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from("ftypavif"), Buffer.alloc(16)]);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"></svg>');
    const input: CollateInput = {
      source: source("guide", "https://guide.test/events"),
      state: "ok",
      listings: file("guide", [listing({ title: "A show", start: "2026-10-24T19:00", venue: "Hall", images: [img(1, "https://guide.test/a.avif"), img(2, "https://guide.test/b.svg")] })]),
    };
    const base = deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"choice"') ? { choice: 1 } : { blurb: "A fine thing to see." }));
    const { issue, counts } = await collate(
      {
        ...base,
        fetchAsset: (async (_r: unknown, _p: unknown, src: string) => (src.endsWith(".avif") ? { kind: "asset", body: avif, contentType: "image/avif" } : src.endsWith(".svg") ? { kind: "asset", body: svg, contentType: "image/svg+xml" } : { kind: "refused", reason: "no", status: 404 })) as never,
        // Chrome reads the AVIF; this one cannot read the SVG.
        reencode: (async (bytes: Buffer, type: string, maxSide: number) =>
          type === "image/avif" ? { base64: Buffer.from(`decoded ${maxSide}`).toString("base64"), width: Math.min(maxSide, 1600), height: Math.min(maxSide, 1200) } : type === "image/svg+xml" ? null : { base64: Buffer.from(`jpeg ${maxSide} ${bytes.toString()}`).toString("base64"), width: maxSide, height: Math.round(maxSide * 0.75) }) as never,
      },
      WEEKEND,
      [input],
    );
    expect(issue.happenings[0]!.image).toMatchObject({ from: "secondary", source: "guide" });
    expect(counts).toMatchObject({ picturesDecodedByChrome: 1, picturesUndecoded: 1, picturesUndecodedFormats: "svg 1", imagesGenerated: 0 });
  });

  /** 820a2ca: assembly 10 printed "Sat midnight" for days a source gave no time ("All Day"), and a Friday with no clock. */
  describe("no false clocks", () => {
    const cited = (text: string) => ({ text, uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/y", title: "orchestra.test" });
    const run = async (listings: Listing[], answer: ((days: string) => { text: string; grounded: boolean; citations: ReturnType<typeof cited>[] }) | null) => {
      const asked: string[] = [];
      const describe = async (call: { system: string; user: string }) => {
        if (!call.system.startsWith("You find when")) return { text: "A fine thing to see.", grounded: false };
        const days = call.system.split("\n")[0]!;
        asked.push(days);
        return answer!(days);
      };
      const out = await collate(
        { ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A fine thing to see." })), ...(answer ? { describe: describe as never } : {}) },
        WEEKEND,
        [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", listings) }],
      );
      return { ...out, asked };
    };

    it("never prints a day given as midnight as midnight, and asks nothing for a day that has a clock", async () => {
      const { issue, asked } = await run([listing({ title: "A play", start: "2026-10-23T20:00", venue: "Stage", weekendStarts: ["2026-10-23T20:00", "2026-10-24T00:00", "2026-10-24T20:00"] })], () => ({ text: "NONE", grounded: false, citations: [] }));
      expect(issue.happenings.map((h) => [h.dayLabel, h.start])).toEqual([["Fri 8p (also Sat 8p)", "2026-10-23T20:00"]]);
      expect(asked).toEqual([]);
    });

    it("asks a grounded search for a day with no clock among clocked ones, and drops that day when none is cited", async () => {
      const bso = listing({ title: "A concert", start: "2026-10-23", venue: "Hall", weekendStarts: ["2026-10-23", "2026-10-24T20:00", "2026-10-25T15:00"] });
      const found = await run([bso], () => ({ text: "2026-10-23 20:00 Friday at 8 pm.", grounded: true, citations: [cited("2026-10-23 20:00 Friday at 8 pm.")] }));
      expect(found.asked).toEqual(["You find when a happening in Baltimore starts on Friday, October 23, 2026. Search for it."]);
      expect(found.issue.happenings.map((h) => [h.dayLabel, h.start, h.startEvidence?.title])).toEqual([["Fri 8p (also Sat 8p, Sun 3p)", "2026-10-23T20:00", "orchestra.test"]]);
      const none = await run([bso], () => ({ text: "NONE", grounded: false, citations: [] }));
      expect(none.issue.happenings.map((h) => [h.dayLabel, h.start])).toEqual([["Sat 8p (also Sun 3p)", "2026-10-24T20:00"]]);
    });

    it("leaves out one whose only times are midnights no search can clock, never printing them", async () => {
      const { issue, counts } = await run([listing({ title: "A late one", start: "2026-10-24T00:00", venue: "Club", weekendStarts: ["2026-10-24T00:00", "2026-10-25T00:00:00"] })], null);
      expect(issue.happenings).toEqual([]);
      expect(issue.excluded!.map((x) => [x.title, x.reason, x.start])).toEqual([["A late one", "no-start-time", "2026-10-24"]]);
      expect(counts.excludedNoTime).toBe(1);
    });
  });

  /** a73f502: an address alone is a place to map, looked up by its street; nothing at all is left out unplaced. */
  it("looks a happening up by its street when it names only an address", async () => {
    const asked: [string, string | null][] = [];
    const input: CollateInput = { source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [listing({ title: "A yard sale", start: "2026-10-24T09:00", venue: null, address: "500 Elm St, Baltimore, MD 21211" })]) };
    const { issue } = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "Bargains.", place: null })), place: async (name: string, address: string | null) => (asked.push([name, address]), null) }, WEEKEND, [input]);
    expect(asked).toEqual([["500 Elm St", "500 Elm St, Baltimore, MD 21211"]]);
    expect(issue.happenings[0]!.place).toMatchObject({ name: "500 Elm St", label: "500 Elm St", inCity: null });
  });

  /** Plan 0860600: row 1 of the card, as the page, the twin and the doc print it; plan d14be3c: navigation, lower case, the street last. */
  it("sets row 1: its domain, its ticketing domain when it differs, its trailer, its street linked to its map, all lower case", async () => {
    expect(rowOne("https://www.parkway.test/events/onlyfangs", "https://parkway.eventive.org/schedule/1", "315 W Fayette St", "https://maps.google.com/?cid=3")).toEqual([
      { label: "parkway.test", url: "https://www.parkway.test/events/onlyfangs", kind: "primary" },
      { label: "eventive", url: "https://parkway.eventive.org/schedule/1", kind: "tickets" },
      { label: "315 w fayette st", url: "https://maps.google.com/?cid=3", kind: "place" },
    ]);
    // Its owner's own site sells the tickets: one link, to the ticket page.
    expect(rowOne("https://www.club.test/trio", "https://tickets.club.test/trio", null, null)).toEqual([{ label: "club.test", url: "https://tickets.club.test/trio", kind: "tickets" }]);
    expect(rowOne(null, null, "1 Main St", null)).toEqual([{ label: "1 main st", url: null, kind: "place" }]);
    expect(rowOne("https://www.eventbrite.com/e/pizza-wine-1", null, "506 S Central Ave", null).map((l) => l.label)).toEqual(["eventbrite", "506 s central ave"]);
    // Run 53's Coffintexts: Resident Advisor by its name.
    expect(rowOne("https://ra.co/events/2560733", null, null, null).map((l) => l.label)).toEqual(["resident advisor"]);
    expect(rowOne("https://www.residentadvisor.net/events/2560733", null, null, null).map((l) => l.label)).toEqual(["resident advisor"]);
    expect(rowOne("https://kneads.test/", "https://ci.ovationtix.com/35/production/1", null, null).map((l) => l.label)).toEqual(["kneads.test", "ovationtix"]);
    expect(rowOne("https://www.instagram.com/p/x", "https://lu.ma/abc", null, null).map((l) => l.label)).toEqual(["instagram", "luma"]);
    expect(rowOne("https://calendar.prattlibrary.test/event/1", "https://app.squarespacescheduling.com/x", null, null).map((l) => l.label)).toEqual(["prattlibrary.test", "squarespace scheduling"]);
    expect(rowOne("https://ironcrowtheatre.thundertix.com/events/1", "https://www.ticketmaster.com/e/1", null, null).map((l) => l.label)).toEqual(["thundertix", "ticketmaster"]);
    // The order: primary, tickets, trailer, address. A trailer says what it is: the happening's own, or a person's.
    const own = { url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", human: null, from: "search" as const, about: "happening" as const };
    expect(rowOne("https://www.club.test/trio", "https://www.etix.com/ticket/p/1/trio", "Club", null, own).map((l) => [l.label, l.kind])).toEqual([["club.test", "primary"], ["etix", "tickets"], ["youtube", "trailer"], ["club", "place"]]);
    expect(rowOne(null, null, null, null, { ...own, human: "Bloody Crying Twinks", about: "person" })[0]!.label).toBe("youtube");
    // One kept before `about`: a person named was a person's match; the own page's and a curator's are "youtube".
    expect(rowOne(null, null, null, null, { url: own.url, human: "Kut Klose", from: "search" })[0]!.label).toBe("youtube");
    expect(rowOne(null, null, null, null, { url: own.url, human: null, from: "own-page" })[0]!.label).toBe("youtube");
    expect(rowOne(null, null, null, null, { url: own.url, human: null, from: "curator" })[0]!.label).toBe("youtube");
    // The map link's words: the address's street line, lower case; the place's name only without an address.
    expect(mapLabel({ name: "Everyman Theatre", address: "315 W Fayette St, Baltimore, MD 21201, USA" }, null)).toBe("315 w fayette st");
    expect(mapLabel({ name: "Everyman Theatre", address: "Everyman Theatre, 315 W Fayette St, Baltimore" }, null)).toBe("315 w fayette st");
    expect(mapLabel({ name: "Druid Hill Park", address: "Druid Hill Park, Baltimore, MD" }, null)).toBe("druid hill park");
    expect(mapLabel({ name: "SNF Parkway Theatre", address: null }, null)).toBe("snf parkway theatre");
    expect(mapLabel(null, "1 Main St, Baltimore", "Club")).toBe("1 main st");
    expect(mapLabel(null, null, "The Club")).toBe("the club");
    expect(mapLabel(null, null, null)).toBeNull();
    expect(streetOf("1 Main St, Baltimore, MD 21201")).toBe("1 Main St");
    expect(streetOf(null)).toBeNull();
    const { issue } = await collate(deps(model), WEEKEND, inputs);
    expect(issue.happenings[0]!.row1).toEqual([
      { label: "gallery.test", url: "https://gallery.test/opening", kind: "primary" },
      { label: "12 main st", url: "https://www.google.com/maps/search/?api=1&query=The%20Gallery%20Twelve%2C%2012%20Main%20St%2C%20Baltimore", kind: "place" },
    ]);
  });

  /** Plan 0860600: the card's picture, its text read once, cropped, then edited only where redundant text remains. */
  describe("the card's picture", () => {
    const reencodes: { maxSide: number; crop: Crop | null }[] = [];
    // Decodes the test's PNG headers and the image model's "EDIT w h" answers, honouring the crop.
    const reencode = async (bytes: Buffer, _type: string, maxSide: number, _quality: number, crop?: Crop) => {
      reencodes.push({ maxSide, crop: crop ?? null });
      const text = bytes.toString("latin1");
      if (text.startsWith("EDIT") && !crop) {
        const [, w, h] = text.split(" ");
        return { base64: Buffer.from(text).toString("base64"), width: Number(w), height: Number(h) };
      }
      // Its own JPEGs say their size, so a saved picture can be cropped again.
      const [W, H] = text.startsWith("jpeg") || text.startsWith("EDIT") ? text.split(" ").slice(-2).map(Number) : [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
      const [w, h] = [Math.round(W! * (crop?.w ?? 1)), Math.round(H! * (crop?.h ?? 1))];
      const scale = Math.min(1, maxSide / Math.max(w, h));
      const [ow, oh] = [Math.round(w * scale), Math.round(h * scale)];
      return { base64: Buffer.from(`jpeg ${maxSide} ${crop ? "cropped" : "whole"} ${ow} ${oh}`).toString("base64"), width: ow, height: oh };
    };
    const looking = (looks: unknown[]): Ask => {
      let n = 0;
      return async (call) => {
        if (JSON.stringify(call.schema).includes('"redundant"')) return looks[Math.min(n++, looks.length - 1)];
        return model(call);
      };
    };
    // The poster (1200×900): a border to drop, and its date and venue strip along the bottom, inside the crop.
    const BORDER = { x: 0.05, y: 0.05, w: 0.9, h: 0.9 };
    const STRIP = { x: 0.1, y: 0.8, w: 0.8, h: 0.1 };
    const run = async (looks: unknown[], image?: (call: { prompt: string; images?: unknown[] }) => Promise<unknown>) => {
      reencodes.length = 0;
      const prompts: { prompt: string; images: number }[] = [];
      const out = await collate(
        {
          ...deps(looking(looks)),
          reencode: reencode as never,
          // The walk has no picture: its drawing is declined here, so only the poster's edit is answered.
          ...(image ? { image: (async (call: { prompt: string; images?: unknown[] }) => (prompts.push({ prompt: call.prompt, images: call.images?.length ?? 0 }), call.images?.length ? image(call) : null)) as never } : {}),
        },
        WEEKEND,
        inputs,
      );
      return { ...out, picture: out.issue.happenings.find((h) => h.image)!.image!, prompts: prompts.filter((p) => p.images > 0) };
    };

    it("crops the edge's cruft, and has the image model blend out the redundant text left inside the crop", async () => {
      const { picture, counts, prompts } = await run(
        [{ title: { x: 0.1, y: 0.1, w: 0.8, h: 0.2 }, redundant: [STRIP], crop: BORDER }, { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 } }],
        async () => ({ mimeType: "image/png", base64: Buffer.from("EDIT 1000 750").toString("base64"), usage: { promptTokens: 1290, outputTokens: 1300 } }),
      );
      expect(picture).toMatchObject({ width: 1000, height: 750, crop: BORDER, edited: true, from: "primary" });
      expect(readFileSync(picture.path, "latin1")).toBe("EDIT 1000 750");
      // The strip, as fractions of the crop: the model is told where, and to add nothing.
      expect(prompts).toHaveLength(1);
      expect(prompts[0]!.images).toBe(1);
      expect(prompts[0]!.prompt).toContain("from 6% across and 83% down, 89% wide and 11% tall");
      expect(prompts[0]!.prompt).toMatch(/Add nothing/);
      expect(reencodes.find((r) => r.crop)!.crop).toEqual(BORDER);
      // The poster's edit, and the walk's drawing declined three times, then its sketch made here (316f530).
      expect(counts).toMatchObject({ imagesCropped: 1, imagesEdited: 1, imagesEditRejected: 0, imagesGenerated: 0, imageVisionCalls: 2, imageModelCalls: 4, drawingsRetried: 2, sketchesMadeHere: 1, drawingsFallback: "failed 1", imageModelPromptTokens: 1290, imageModelOutputTokens: 1300 });
    });

    it("keeps the crop alone when the edit leaves text, changes the frame, or there is no image model", async () => {
      const edit = async () => ({ mimeType: "image/png", base64: Buffer.from("EDIT 1000 750").toString("base64"), usage: { promptTokens: 1, outputTokens: 1 } });
      const stillText = await run([{ redundant: [STRIP], crop: BORDER }, { redundant: [{ x: 0.1, y: 0.8, w: 0.5, h: 0.1 }], crop: BORDER }], edit);
      expect(stillText.picture.edited).toBeUndefined();
      expect(readFileSync(stillText.picture.path, "latin1")).toBe("jpeg 1000 cropped 1000 750");
      expect(stillText.counts).toMatchObject({ imagesCropped: 1, imagesEdited: 0, imagesEditRejected: 1 });
      const square = await run([{ redundant: [STRIP], crop: BORDER }], async () => ({ mimeType: "image/png", base64: Buffer.from("EDIT 1024 1024").toString("base64"), usage: { promptTokens: 1, outputTokens: 1 } }));
      expect(square.picture.edited).toBeUndefined();
      expect(square.counts).toMatchObject({ imagesEditRejected: 1, imageVisionCalls: 1 });
      const none = await run([{ redundant: [STRIP], crop: BORDER }]);
      expect(none.picture).toMatchObject({ crop: BORDER, width: 1000, height: 750 });
      // Why nothing was edited or drawn: no image model wired (2676b84).
      expect(none.counts).toMatchObject({ imagesCropped: 1, imageModelCalls: 0, imagesGenerated: 0, imageEditsUnwired: 1, drawingsUnwired: 1 });
      // Text only outside the crop, which drops it: no edit asked for.
      const outside = await run([{ redundant: [{ x: 0, y: 0.96, w: 1, h: 0.04 }], crop: { x: 0, y: 0, w: 1, h: 0.95 } }], edit);
      expect(outside.prompts).toEqual([]);
      expect(outside.counts).toMatchObject({ imagesCropped: 1, imagesEdited: 0, imagesEditRejected: 0 });
    });

    it("draws one in bitsin's manner when there is no picture to be had, and none without the image model", async () => {
      const bare = inputs.map((input) => (input.listings ? { ...input, listings: { ...input.listings, listings: input.listings.listings.map((l) => ({ ...l, images: [] })) } } : input));
      const prompts: string[] = [];
      const aspects: (string | undefined)[] = [];
      const { issue, counts } = await collate(
        { ...deps(model), reencode: reencode as never, read: (async () => ({ ok: false, error: { code: "upstream", message: "nope" } })) as never, image: (async (call: { prompt: string; aspectRatio?: string }) => (prompts.push(call.prompt), aspects.push(call.aspectRatio), { mimeType: "image/png", base64: Buffer.from("EDIT 1000 1000").toString("base64"), usage: { promptTokens: 10, outputTokens: 1290 } })) as never },
        WEEKEND,
        bare,
      );
      expect(issue.happenings.map((h) => h.image?.from)).toEqual(["generated", "generated"]);
      expect(prompts[0]).toMatch(/black and white/);
      expect(prompts[0]).toMatch(/NO text/);
      expect(prompts[0]).toContain("Happening: Opening Night at the Gallery");
      // The card's frame, asked of the image model's config, not its words (plan c12fd91).
      expect(aspects).toEqual(["4:3", "4:3"]);
      expect(prompts[0]).not.toMatch(/4:3/);
      expect(counts).toMatchObject({ imagesGenerated: 2, imageModelCalls: 2, imageModelOutputTokens: 2580 });
      const without = await collate({ ...deps(model), read: (async () => ({ ok: false, error: { code: "upstream", message: "nope" } })) as never }, WEEKEND, bare);
      // Without the image model, the sketch made here: never a card with no picture (316f530).
      expect(without.issue.happenings.every((h) => h.image?.from === "generated")).toBe(true);
      expect(without.counts).toMatchObject({ imagesGenerated: 0, sketchesMadeHere: 2, drawingsFallback: "unwired 2" });
      expect(drawingPrompt("A show", "")).not.toContain("undefined");
    });

    it("seeks the sponsor's graphic as far as its ticket page", async () => {
      const pages: Record<string, TgifExtracted> = {
        "https://club.test/shows/trio": { title: "The Trio — Club", finalUrl: "x", text: "The Trio. ⟦1⟧", links: [{ n: 1, url: "https://www.ticketmaster.com/event/trio-1", text: "Tickets" }], images: [] },
        "https://www.ticketmaster.com/event/trio-1": { title: "The Trio tickets", finalUrl: "x", text: "⟦img 1⟧ The Trio. On sale now.", links: [], images: [img(1, "https://fishbowl.test/thumb.png")] },
      };
      const input: CollateInput = { source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "The Trio", start: "2026-10-24T20:00", venue: "Club", primaryUrls: [{ n: 1, url: "https://club.test/shows/trio" }] })]) };
      const { issue, counts } = await collate(
        {
          ...deps(looking([{ redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 } }])),
          // A tab asked for its pictures keeps their bytes.
          read: (async (_r: unknown, _profile: string, url: string, _settle: unknown, options?: { pictures?: unknown }) => {
            const found = pages[url];
            const pictures = options?.pictures ? found?.images.map((i) => ({ n: i.n, url: i.src, contentType: "image/png", base64: pngHeader(640, 480).toString("base64") })) : [];
            return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found, pictures } : { ok: false, error: { code: "upstream", message: "nope" } };
          }) as never,
        },
        WEEKEND,
        [input],
      );
      expect(issue.happenings[0]!.image).toMatchObject({ from: "secondary", source: "tickets" });
      // From the bytes its ticket page's tab kept, not fetched again.
      expect(counts).toMatchObject({ picturesFromPage: 1, picturesFetched: 0 });
    });

    /** c7e5d83: the owner's absolute constraint, the card fitting one page; length follows the happening. */
    describe("its description, fitted to the page", () => {
      // The poster prints 1000×750: this much description fits under it.
      const room = cardBudget({ width: 1000, height: 750 }).descriptionChars;
      const sentence = "A long sentence about six printmakers and the band that plays at their opening.";
      const longer = (chars: number) => Array.from({ length: Math.ceil(chars / sentence.length) + 1 }, () => sentence).join(" ");
      const fitting = async (descriptions: (string | Error)[], grounded?: boolean) => {
        const asked: { system: string; user: string; images: number }[] = [];
        let n = 0;
        const answer = async (call: { system: string; user: string; images?: unknown[] }) => {
          asked.push({ system: call.system, user: call.user, images: call.images?.length ?? 0 });
          const next = descriptions[Math.min(n++, descriptions.length - 1)]!;
          if (next instanceof Error) throw next;
          return next;
        };
        const ask: Ask = async (call) => {
          if (isCheck(call.schema)) return CHECKED_OK;
          if (JSON.stringify(call.schema).includes('"redundant"')) return { redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 } };
          if (JSON.stringify(call.schema).includes('"description":{"type"')) return { description: await answer(call) };
          return model(call);
        };
        const out = await collate(
          { ...deps(ask), reencode: reencode as never, ...(grounded === undefined ? {} : { describe: (async (call: { system: string; user: string; images?: unknown[] }) => ({ text: await answer(call), grounded })) as never }) },
          WEEKEND,
          inputs,
        );
        const opening = out.issue.happenings.find((h) => h.image)!;
        return { ...out, opening, asked: asked.filter((a) => a.user.includes("Opening Night")) };
      };

      it("is asked for with its page's room, its picture shown, and a search allowed when one is wired", async () => {
        const { opening, asked, counts } = await fitting(["Six printmakers open a big new show."], true);
        expect(opening.blurb).toBe("Six printmakers open a big new show.");
        expect(asked).toHaveLength(1);
        expect(asked[0]!.images).toBe(1);
        expect(asked[0]!.system).toContain(`at most ${room} characters`);
        expect(asked[0]!.system).toMatch(/its picture, and what a search finds, and state only what they state: no flourish/);
        expect(asked[0]!.system).toMatch(/No dates or times/);
        expect(counts).toMatchObject({ descriptionsGrounded: 2, descriptionsRetriedForFit: 0, imagesShortenedForFit: 0, descriptionsCut: 0, descriptionsUnwired: 0, descriptionsNotSearched: 0 });
        // A grounded call in which the model did not search, said so.
        const unsearched = await fitting(["Six printmakers open a big new show."], false);
        expect(unsearched.counts).toMatchObject({ descriptionsGrounded: 0, descriptionsNotSearched: 2, descriptionsUnwired: 0 });
        // Without a search wired: through ask, its picture still shown.
        const plain = await fitting(["Six printmakers open a big new show."]);
        expect(plain.asked[0]!.system).toMatch(/retrieved for it below and its picture, and state only what they state/);
        expect(plain.counts).toMatchObject({ descriptionsGrounded: 0, descriptionsUnwired: 2 });
      });

      it("is asked once more when longer than its page, then the picture is cropped shorter for room, never under its floor", async () => {
        const once = await fitting([longer(room + 200), "Six printmakers open a big new show."]);
        expect(once.opening.blurb).toBe("Six printmakers open a big new show.");
        expect(once.asked[1]!.user).toMatch(new RegExp(`not acceptable: it is \\d+ characters, and the page holds ${room}`));
        expect(once.counts).toMatchObject({ descriptionsRetriedForFit: 1, imagesShortenedForFit: 0 });
        // Twice too long, by a little: the picture is cropped about its middle until the description fits.
        const little = longer(room + 60);
        const shortened = await fitting([little, little]);
        expect(shortened.opening.blurb).toBe(little);
        // The walk too, given the same: its sketch (316f530) cropped shorter as the poster is.
        expect(shortened.counts).toMatchObject({ descriptionsRetriedForFit: 2, imagesShortenedForFit: 2, descriptionsCut: 0 });
        const image = shortened.opening.image!;
        expect(image.width).toBe(1000);
        expect(image.height).toBeLessThan(750);
        expect(image.height / image.width).toBeGreaterThanOrEqual(IMAGE_MIN_HEIGHT_RATIO - 0.01);
        expect(cardBudget(image).descriptionChars).toBeGreaterThanOrEqual(little.length);
        expect(image.crop!.x).toBe(0);
        expect(image.crop!.y).toBeCloseTo((1 - image.crop!.h) / 2, 5);
        expect(readFileSync(image.path, "latin1")).toBe(`jpeg 1000 cropped ${image.width} ${image.height}`);
      });

      it("ends at its last whole sentence when even the floor leaves too little room, and keeps the first draft when the call fails", async () => {
        const far = longer(room * 4);
        const cut = await fitting([far, far]);
        // The walk, given the same, its sketch shortened to the floor too, is cut too.
        expect(cut.counts).toMatchObject({ imagesShortenedForFit: 2, descriptionsCut: 2 });
        expect(cut.opening.blurb.length).toBeLessThanOrEqual(cardBudget(cut.opening.image!).descriptionChars);
        expect(cut.opening.blurb.endsWith(".")).toBe(true);
        expect(cut.opening.image!.height / cut.opening.image!.width).toBeCloseTo(IMAGE_MIN_HEIGHT_RATIO, 2);
        // The call down: the first draft, written with the place and the people.
        const failed = await fitting([new Error("model down")]);
        expect(failed.opening.blurb).toBe("Six local printmakers open a big new show, with a band to go with it.");
      });

      it("cuts only between sentences, and sizes a picture to leave a description its lines", () => {
        expect(wholeSentences("One. Two two. Three three three.", 14)).toBe("One. Two two.");
        expect(wholeSentences("One. Two two.", 100)).toBe("One. Two two.");
        expect(wholeSentences("A sentence with no end that runs on", 10)).toBe("");
        expect(heightForDescription(10_000)).toBe(IMAGE_MIN_HEIGHT_RATIO);
        expect(heightForDescription(10)).toBeGreaterThan(heightForDescription(400));
        // A picture so sized leaves the description its lines in cardBudget and at print alike, its own line counted by
        // both (4f1f79b's card): the print crops none of collation's crops again.
        for (let chars = 40; chars <= 900; chars += 13) {
          const ratio = heightForDescription(chars);
          if (ratio === IMAGE_MIN_HEIGHT_RATIO) continue;
          const image = { width: 1000, height: Math.floor(1000 * ratio) };
          expect(cardBudget(image).descriptionChars, String(chars)).toBeGreaterThanOrEqual(chars);
          expect(fitAtPrint("Word word word word word word word word. ".repeat(40).slice(0, chars - 1).trim() + ".", image).crop, String(chars)).toBeNull();
        }
      });
    });

    it("reads boxes as fractions held inside the picture, a crop too small as the whole, and a region as a part of the crop", () => {
      expect(validBox({ x: -0.1, y: 0.2, w: 0.5, h: 2 })).toEqual({ x: 0, y: 0.2, w: 0.5, h: 0.8 });
      expect(validBox({ x: 0.2, y: 0.2, w: 0, h: 0.5 })).toBeNull();
      expect(validBox({ x: "0", y: 0, w: 1, h: 1 })).toBeNull();
      expect(validLook({ redundant: [STRIP, { x: 1, y: 1, w: 1, h: 1 }], crop: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } })).toEqual({ crop: { x: 0, y: 0, w: 1, h: 1 }, redundant: [STRIP], text: "" });
      // Its words, as read (run 14, finding 1): one line, at most PICTURE_TEXT_CHARS.
      expect(validLook({ redundant: [], crop: BORDER, text: " FOURTH SUNDAYS\n 3:30 PM " })!.text).toBe("FOURTH SUNDAYS 3:30 PM");
      expect(validLook({ redundant: [], crop: BORDER, text: "x".repeat(2000) })!.text).toHaveLength(1500);
      expect(validLook({ crop: BORDER })).toBeNull();
      expect(within({ x: 0, y: 0.96, w: 1, h: 0.04 }, { x: 0, y: 0, w: 1, h: 0.95 })).toBeNull();
      const part = within(STRIP, BORDER)!;
      expect([part.x, part.y, part.w, part.h].map((n) => Math.round(n * 1000) / 1000)).toEqual([0.056, 0.833, 0.889, 0.111]);
    });
  });

  /** The manager's ruling on run 44: Black Brilliance's own page states 5417 East Dr, Arbutus; no listing gave an address. */
  it("looks a place up with the street address its own page states, as the model read it there, and counts a hit that disagrees", async () => {
    const page = "https://www.eventbrite.com/e/black-brilliance-tickets-1";
    const text = "Black Brilliance: Creative Arts and Literature Fair. Saturday, October 31 · 12:00–4:00 PM. EventLi at The B Gallery · 5417 East Dr T2, Arbutus, MD. Free.";
    const schemas: string[] = [];
    const run = async (address: string | null, lookup: "disagreed" | "placed") => {
      const asked: [string, string | null][] = [];
      const reading = {
        ...deps(async (call) => (call.stage === "blurb" && schemas.push(JSON.stringify(call.schema)), JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "Black authors, artists and storytellers.", place: "EventLi at The B Gallery", address })),
        read: (async (_r: unknown, _profile: string, url: string) => (url === page ? { ok: true, finalUrl: url, title: "Black Brilliance | Eventbrite", warnings: [], extracted: { title: "Black Brilliance | Eventbrite", finalUrl: url, text, links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } })) as never,
        place: async (name: string, given: string | null) => {
          asked.push([name, given]);
          const census = { id: 7, address: "5417 east dr t2 arbutus md", state: "placed", matched_address: "5417 EAST DR, ARBUTUS, MD", lat: 39.25, lon: -76.7, geoid: "24005", matched_at: "x", source: "census", name: null, formatted_address: null, google_place_id: null, maps_url: null, inCity: false, county: "address" };
          return (lookup === "disagreed" ? { ...census, disagreed: "4811 Benson Ave, Arbutus, MD, USA" } : { ...census, inCity: true }) as never;
        },
      };
      const input: CollateInput = { source: BMOREART, state: "ok", listings: file("bmoreart", [listing({ title: "Black Brilliance: Creative Arts and Literature Fair", start: "2026-10-24T12:00", primaryUrls: [{ n: 1, url: page }], sourceText: "Black Brilliance: Creative Arts and Literature Fair" })]) };
      const out = await collate(reading, WEEKEND, [input]);
      return { asked, ...out };
    };
    // Read there: the lookup is given it, the hit disagreed, and the card is out of the city by the address's county.
    const stated = await run("5417 East Dr T2, Arbutus, MD", "disagreed");
    expect(stated.asked).toEqual([["EventLi at The B Gallery", "5417 East Dr T2, Arbutus, MD"]]);
    // Asked for in the blurb's call: its schema's field, its rule.
    expect(schemas[0]).toContain('"address":{"type":"STRING","nullable":true');
    expect(blurbPrompt("Black Brilliance", ["x"], null).system).toContain("And give the street address its own page states for it, as written there, with its town and state as the page gives them; none when it states none, never one from memory.");
    // Run 48: the address given without its town (the Location block's first line): completed from the page's words.
    const short = await run("5417 East Dr T2", "disagreed");
    expect(short.asked).toEqual([["EventLi at The B Gallery", "5417 East Dr T2, Arbutus, MD"]]);
    expect(withLocality("5417 East Drive #t2", "Location 5417 East Dr t2 5417 East Drive #t2 Arbutus, MD 21227 How do you want to get there?")).toBe("5417 East Drive #t2, Arbutus, MD 21227");
    expect(withLocality("10901 Little Patuxent Pkwy", "at 10901 Little Patuxent Pkwy Columbia, Maryland 21044.")).toBe("10901 Little Patuxent Pkwy, Columbia, Maryland 21044");
    // One with its town or zip, one the page does not hold, one with no town after it: as given.
    expect(withLocality("5417 East Dr, Arbutus, MD", "5417 East Dr, Arbutus, MD 21227")).toBe("5417 East Dr, Arbutus, MD");
    expect(withLocality("5417 East Dr 21227", "5417 East Dr 21227 Arbutus, MD")).toBe("5417 East Dr 21227");
    expect(withLocality("5417 East Dr", "nothing here")).toBe("5417 East Dr");
    expect(withLocality("5417 East Dr", "5417 East Dr. Doors at noon; free, all ages, everyone welcome to the fair this year, MD")).toBe("5417 East Dr");
    expect(stated.counts).toMatchObject({ addressesFromPage: 1, placesDisagreed: 1, outsideCity: 1 });
    expect(stated.issue.excluded?.find((e) => e.title.startsWith("Black Brilliance"))).toMatchObject({ reason: "outside-city", place: { address: "5417 East Dr T2, Arbutus, MD", mapsUrl: null } });
    // In the city by its address: the card's address the stated one, its map a search link.
    const placed = await run("5417 East Dr T2, Arbutus, MD", "placed");
    expect(placed.issue.happenings[0]).toMatchObject({ address: "5417 East Dr T2, Arbutus, MD", place: { address: "5417 East Dr T2, Arbutus, MD", mapsUrl: null } });
    expect(placed.issue.happenings[0]!.mapUrl).toMatch(/^https:\/\/www\.google\.com\/maps\/search\//);
    // An address its page does not state is not taken: looked up by the name alone.
    const invented = await run("2100 Presbury St, Baltimore, MD", "placed");
    expect(invented.asked).toEqual([["EventLi at The B Gallery", null]]);
    expect(invented.counts).toMatchObject({ addressesFromPage: 0, placesDisagreed: 0 });
    expect(statedOn("5417 East Drive #T2", "at 5417 E Dr t2, Arbutus")).toBe(true);
    expect(statedOn("5417 East Dr", "at 5471 East Dr")).toBe(false);
    expect(statedOn("5417 East Dr", "at 5417 Benson Ave")).toBe(false);
    expect(statedOn("East Dr, Arbutus", "East Dr, Arbutus")).toBe(false);
  });

  /** Plan 0e3f35b, the first ruling: a platform's page is the primary only when its owner has none; with one, the ticket companion. */
  it("takes a platform's page for a happening's primary only when its owner has no page of its own, else its ticket companion", async () => {
    const beat = source("beat", "https://beat.test/events");
    const pages: Record<string, TgifExtracted> = {
      "https://www.eventbrite.com/e/zine-fest-tickets-123": { title: "Zine Fest Tickets | Eventbrite", finalUrl: "x", text: "Zine Fest. Saturday at noon.", links: [], images: [] },
      "https://www.eventbrite.com/e/the-big-quiz-tickets-456": { title: "The Big Quiz Tickets | Eventbrite", finalUrl: "x", text: "The Big Quiz.", links: [], images: [] },
      "https://quizhall.test/shows/the-big-quiz": { title: "The Big Quiz — Quiz Hall", finalUrl: "x", text: "The Big Quiz, every season.", links: [], images: [] },
    };
    const input: CollateInput = {
      source: beat,
      state: "ok",
      listings: file("beat", [
        listing({ title: "Zine Fest", start: "2026-10-24T12:00", venue: "Hall", primaryUrls: [{ n: 1, url: "https://www.eventbrite.com/e/zine-fest-tickets-123" }] }),
        // The platform's link first, its owner's page second: the owner's is read first all the same.
        listing({ title: "The Big Quiz", start: "2026-10-24T19:00", venue: "Quiz Hall", primaryUrls: [{ n: 2, url: "https://www.eventbrite.com/e/the-big-quiz-tickets-456" }, { n: 3, url: "https://quizhall.test/shows/the-big-quiz" }] }),
      ]),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A fine thing to see." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, [h.primaryUrl, h.primaryFrom, h.ticketUrl ?? null]]));
    expect(by).toEqual({
      "Zine Fest": ["https://www.eventbrite.com/e/zine-fest-tickets-123", "platform", null],
      "The Big Quiz": ["https://quizhall.test/shows/the-big-quiz", "own", "https://www.eventbrite.com/e/the-big-quiz-tickets-456"],
    });
    // Its owner's page read first; the platform's only afterwards, as its tickets, for sold out.
    expect(reads.indexOf("anon https://quizhall.test/shows/the-big-quiz")).toBeLessThan(reads.indexOf("anon https://www.eventbrite.com/e/the-big-quiz-tickets-456"));
    expect(counts).toMatchObject({ primaries: 2, primariesFromPlatform: 1 });
  });

  /** Run 37: SoBo Post's lines read as "Title, Venue, Street address."; the card's title without its page's category label or the venue it repeats. */
  it("cuts from a title its page's category label and the venue its line repeats after it, the venue kept as its place", async () => {
    const sobo = source("sobopost", "https://sobopost.org/events/");
    const input: CollateInput = {
      source: sobo,
      state: "ok",
      listings: file("sobopost", [
        listing({
          title: "Haunted Halloween, Ella Bailey Recreation Center",
          start: "2026-10-23T18:30",
          end: "2026-10-23T20:30",
          venue: "Ella Bailey Recreation Center",
          address: "100 E. Heath St.",
          sourceText: "Haunted Halloween, Ella Bailey Recreation Center, 100 E. Heath St. Family-friendly carnival with games, treats, and prizes. Learn more. 6:30-8:30pm.",
        }),
        listing({
          title: "Music: Flamingosis, The 8×10",
          start: "2026-10-24T19:00",
          venue: "The 8×10",
          address: "10 E. Cross St.",
          sourceText: "Music: Flamingosis, The 8×10, 10 E. Cross St. ⟦19⟧ Learn more. Doors at 7pm. $",
        }),
      ]),
    };
    const asked: string[] = [];
    const ask: Ask = async (call) => {
      if (JSON.stringify(call.schema).includes('"groups"')) return { groups: [], standing: [] };
      asked.push(call.user);
      return { blurb: "A fine thing.", place: null };
    };
    // Its capture: "Music:" before four shows, so the page's category label.
    const shows = ["Kendall Street Company with Mallow Hill", "Labiahead (Radiohead tribute)", "Flamingosis", "Bungalow Collect"];
    const text = ["SATURDAY, OCT. 24", ...shows.map((show, k) => `Music: ${show}, The 8×10, 10 E. Cross St. ⟦${12 + k}⟧ Learn more. Doors at 7pm. $`)].join("\n");
    const captured = { source: "sobopost", kind: "page", url: sobo.url, hops: [sobo.url], finalUrl: sobo.url, title: "SoBo Events", capturedAt: "x", text, links: [], images: [], bytes: text.length, truncated: false, signature: { links: 0, images: 0, dated: 4 }, dated: true };
    const labelled = await collate(deps(ask), WEEKEND, [input]);
    expect(labelled.issue.happenings.map((h) => h.title)).toEqual(["Haunted Halloween", "Music: Flamingosis"]);
    files.writeCapture(WEEKEND.fri, captured as never);
    const { issue } = await collate(deps(ask), WEEKEND, [input]);
    expect(issue.happenings.map((h) => [h.title, h.place?.name ?? null])).toEqual([
      ["Haunted Halloween", "Ella Bailey Recreation Center"],
      ["Flamingosis", "The 8×10"],
    ]);
    // The page's own words stay the source's, for the blurb.
    expect(asked.some((user) => user.includes("Haunted Halloween, Ella Bailey Recreation Center, 100 E. Heath St."))).toBe(true);
  });

  /** The manager's ruling on run 44: the Banner's "Monster Madness at Ottobar" won by curator rank, its venue uncut. */
  it("cuts from a title the venue it names after its last \"at\", when that is the listing's own", async () => {
    const banner = source("thebaltimorebanner", "https://www.thebanner.test/things-to-do");
    const input: CollateInput = {
      source: banner,
      state: "ok",
      listings: file("thebaltimorebanner", [
        listing({ title: "Monster Madness at Ottobar", start: "2026-10-24T21:00", venue: "Ottobar", sourceText: "Monster Madness at Ottobar. A Halloween dance party." }),
        listing({ title: "Sports Watch Ravens at Bills", start: "2026-10-25T13:00", venue: "Power Plant Live!", sourceText: "Sports Watch Ravens at Bills at Power Plant Live!" }),
      ]),
    };
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A fine thing.", place: null });
    const { issue } = await collate(deps(ask), WEEKEND, [input]);
    expect(issue.happenings.map((h) => [h.title, h.place?.name ?? null])).toEqual([
      ["Monster Madness", "Ottobar"],
      ["Sports Watch Ravens at Bills", "Power Plant Live!"],
    ]);
  });

  /** The manager's ruling on run 37: a page's own later weeks shown to the standing judgment, which decides. */
  it("shows the standing judgment the later days a source's page lists a happening again under, and counts what they decided", async () => {
    const sobo = source("sobopost", "https://sobopost.org/events/");
    const line = "Farmers’ Market, Baltimore Museum of Industry pavilion, 1415 Key Hwy. Produce, flowers, baked goods, ready-to-eat treats, and more. ⟦16⟧ Learn more. 9am-1pm.";
    const brunch = "Craft Your Own Brunch Cocktail Class, Sagamore Spirit Distillery, 301 E. Cromwell St. Make two brunch-inspired whiskey cocktails. ⟦22⟧ Learn more. 10:30am. $";
    // SoBo's lines under this weekend's headings and the two after: the market every Saturday, the class once.
    const text = ["SATURDAY, OCT. 24", line, "SUNDAY, OCT. 25", brunch, "SATURDAY, OCT. 31", line, "SATURDAY, NOV. 7", line].join("\n");
    files.writeCapture(WEEKEND.fri, { source: "sobopost", kind: "page", url: sobo.url, hops: [sobo.url], finalUrl: sobo.url, title: "SoBo Events", capturedAt: "x", text, links: [], images: [], bytes: text.length, truncated: false, signature: { links: 0, images: 0, dated: 4 }, dated: true } as never);
    const input: CollateInput = {
      source: sobo,
      state: "ok",
      listings: file("sobopost", [
        listing({ title: "Farmers’ Market, Baltimore Museum of Industry pavilion", start: "2026-10-24T09:00", end: "2026-10-24T13:00", venue: "Baltimore Museum of Industry pavilion", address: "1415 Key Hwy.", sourceText: line }),
        listing({ title: "Craft Your Own Brunch Cocktail Class, Sagamore Spirit Distillery", start: "2026-10-25T10:30", venue: "Sagamore Spirit Distillery", address: "301 E. Cromwell St.", sourceText: brunch }),
      ]),
    };
    const judged: string[] = [];
    const ask: Ask = async (call) => {
      if (JSON.stringify(call.schema).includes('"groups"')) return { groups: [] };
      if (JSON.stringify(call.schema).includes('"standing"')) {
        judged.push(call.user);
        return call.user.includes("Its page lists it again on: Sat, Oct 31; Sat, Nov 7") ? { standing: true, recurs: "weekly", evidence: "page", quote: "its page lists it again every Saturday", reason: "every Saturday" } : { standing: false, reason: "once" };
      }
      return { blurb: "A fine thing.", place: null };
    };
    const { issue, counts } = await collate(deps(ask), WEEKEND, [input]);
    // The market before the standing judgment, with its page's later Saturdays; the class, listed once, never asked about.
    expect(judged).toHaveLength(1);
    expect(judged[0]).toContain("Happening: Farmers’ Market\n");
    // SoBo is not starred: left out as standing (run 40's market went out so, on the same evidence).
    expect(issue.excluded!.map((e) => [e.title, e.reason, e.detail ?? null])).toEqual([["Farmers’ Market", "standing", "every Saturday: “its page lists it again every Saturday”"]]);
    expect(issue.happenings.map((h) => h.title)).toEqual(["Craft Your Own Brunch Cocktail Class"]);
    expect(counts).toMatchObject({ pageRepeats: 1, standingFromPage: 1, excludedStanding: 1 });
  });

  /** Plan 73a4bc3: the place, composed by the blurb's call, looked up by worker one's Places, the city test excluding. */
  it("names each place as the sources give it, links it to its Maps place, and leaves out a place outside the city or unfound", async () => {
    const guide = source("guide", "https://guide.test/events");
    const input: CollateInput = {
      source: guide,
      state: "ok",
      listings: file("guide", [
        listing({ title: "Photograph 51", start: "2026-10-24T19:00", venue: "CCBC Essex", address: "7201 Rossville Blvd" }),
        listing({ title: "A city concert", start: "2026-10-24T20:00", venue: "Hall", address: "1 Main St, Baltimore" }),
        listing({ title: "Nowhere found", start: "2026-10-25T15:00", venue: "Somewhere", address: "nowhere" }),
        listing({ title: "Looked up, failing", start: "2026-10-25T16:00", venue: "Old Mill" }),
        listing({ title: "No place at all", start: "2026-10-25T17:00" }),
      ]),
    };
    const prompts: string[] = [];
    const ask: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (schema.includes('"groups"')) return { groups: [], standing: [] };
      prompts.push(call.user);
      if (call.user.includes("Photograph 51")) return { blurb: "A play about the scientist.", place: "F. Scott Black Theatre at CCBC Essex" };
      if (call.user.includes("A city concert")) return { blurb: "A concert.", place: "The Great Hall at the Old Bank" };
      return { blurb: "A fine thing.", place: null };
    };
    const asked: [string, string | null][] = [];
    const row = (over: object) => ({ id: 1, address: "places:x", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", matched_at: "x", source: "places", name: null, formatted_address: null, google_place_id: null, maps_url: null, inCity: true, county: "coordinates", ...over });
    // The hall's row kept, as worker one's lookup keeps it, so its id is the registry's place_id.
    const store = new Store(join(dir, "registry.sqlite"));
    const hall = store.saveBmoretgifPlace({ address: "places:the great hall", state: "placed", matched_address: null, lat: 39.29, lon: -76.61, geoid: "24510", source: "places", maps_url: "https://maps.google.com/?cid=2" });
    const lookups = {
      ...deps(ask),
      store,
      place: async (name: string, address: string | null) => {
        asked.push([name, address]);
        if (name.startsWith("F. Scott")) return row({ geoid: "24005", inCity: false, name: "F. Scott Black Theatre", maps_url: "https://maps.google.com/?cid=1" }) as never;
        if (name.startsWith("The Great Hall")) return row({ id: hall, formatted_address: "1 Main St, Baltimore, MD 21201, USA", maps_url: "https://maps.google.com/?cid=2" }) as never;
        if (name === "Somewhere") return row({ state: "unplaced", geoid: null, inCity: false, county: null }) as never;
        if (name === "Old Mill") throw new Error("Places answered 500");
        return null;
      },
    };
    const { issue, counts } = await collate(lookups, WEEKEND, [input]);
    // Recorded with its place's row; one whose lookup failed, or found none, with none.
    const recordedPlace = (title: string) => {
      const ids = new Set(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.happening_id));
      return [...ids].map((id) => store.bmoretgifHappening(id)!).find((h) => h.title === title)?.place_id;
    };
    expect(recordedPlace("A city concert")).toBe(hall);
    expect(recordedPlace("Looked up, failing")).toBeNull();
    store.close();
    // The composed name is what is looked up, with the address as listed; the venue as written without one.
    expect(asked).toEqual([
      ["F. Scott Black Theatre at CCBC Essex", "7201 Rossville Blvd"],
      ["The Great Hall at the Old Bank", "1 Main St, Baltimore"],
      ["Somewhere", "nowhere"],
      ["Old Mill", null],
    ]);
    expect(prompts[0]).toContain("Venue as listed: CCBC Essex\nAddress as listed: 7201 Rossville Blvd");
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, h]));
    expect(by["A city concert"]).toMatchObject({
      place: { name: "The Great Hall at the Old Bank", label: "The Great Hall at the Old Bank", address: "1 Main St, Baltimore, MD 21201, USA", mapsUrl: "https://maps.google.com/?cid=2", inCity: true },
      mapUrl: "https://maps.google.com/?cid=2",
    });
    // A lookup that failed keeps the search link and the name as written.
    expect(by["Looked up, failing"]).toMatchObject({ place: { name: "Old Mill", address: null, mapsUrl: null, inCity: null }, mapUrl: "https://www.google.com/maps/search/?api=1&query=Old%20Mill" });
    // Neither a place's name nor an address: nothing to map, so left out as unplaced (a73f502), never looked up.
    expect(by["No place at all"]).toBeUndefined();
    expect(issue.excluded!.map((e) => [e.title, e.reason, e.detail ?? null])).toEqual([
      ["Photograph 51", "outside-city", null],
      ["Nowhere found", "unplaced", null],
      ["No place at all", "unplaced", "no place or address given"],
    ]);
    // Plan 8124511: where the city test was decided, and where to judge it from.
    expect(issue.excluded![0]).toMatchObject({ url: "https://guide.test/events", place: { name: "F. Scott Black Theatre at CCBC Essex", address: "7201 Rossville Blvd", mapsUrl: "https://maps.google.com/?cid=1" } });
    expect(issue.excluded![1]).toMatchObject({ place: { name: "Somewhere", address: "nowhere", mapsUrl: null } });
    expect(counts).toMatchObject({ placeLookups: 4, placeLookupsFailed: 1, placeLookupFailure: "Places answered 500", placesFound: 1, outsideCity: 1, unplaced: 2 });
  });

  /** Run 40's Kogut: "Main space at Red Giant", no address, unmatched (the Cleveland hit refused); the venue as listed is asked once. */
  it("asks the venue as listed when its composed name, given no address, is no match", async () => {
    const guide = source("guide", "https://guide.test/events");
    const input: CollateInput = {
      source: guide,
      state: "ok",
      listings: file("guide", [
        listing({ title: "Kogut", start: "2026-10-24T19:00", venue: "Red Giant" }),
        listing({ title: "Elsewhere", start: "2026-10-24T20:00", venue: "Hall", address: "1 Main St" }),
      ]),
    };
    const ask: Ask = async (call) => {
      if (JSON.stringify(call.schema).includes('"groups"')) return { groups: [], standing: [] };
      if (call.user.includes("Kogut")) return { blurb: "Paintings.", place: "Main space at Red Giant" };
      return { blurb: "A fine thing.", place: "The Back Room at Hall" };
    };
    const asked: [string, string | null][] = [];
    const row = (over: object) => ({ id: 1, address: "places:x", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", matched_at: "x", source: "places", name: null, formatted_address: null, google_place_id: null, maps_url: null, inCity: true, county: "coordinates", ...over });
    const unplaced = row({ state: "unplaced", geoid: null, inCity: false, county: null });
    const { issue, counts } = await collate(
      {
        ...deps(ask),
        place: async (name: string, address: string | null) => {
          asked.push([name, address]);
          if (name === "Red Giant") return row({ formatted_address: "403 N Paca St, MD 21201, USA", maps_url: "https://maps.google.com/?cid=3" }) as never;
          return unplaced as never;
        },
      },
      WEEKEND,
      [input],
    );
    // With an address given, an unmatched composed name is not asked again.
    expect(asked).toEqual([
      ["Main space at Red Giant", null],
      ["Red Giant", null],
      ["The Back Room at Hall", "1 Main St"],
    ]);
    expect(issue.happenings.map((h) => [h.title, h.place?.name, h.place?.mapsUrl])).toEqual([["Kogut", "Red Giant", "https://maps.google.com/?cid=3"]]);
    expect(issue.excluded!.map((e) => [e.title, e.reason])).toEqual([["Elsewhere", "unplaced"]]);
    expect(counts).toMatchObject({ placeLookups: 3, placesByVenue: 1, unplaced: 1 });
  });

  /** Run 56's Thom Flynn: "SPILT", no address, found as Simply Sip Tea on S High St; the gallery's own page is spiltdc.com. */
  it("takes no hit for a name alone that is another business's", async () => {
    const OWN = "https://www.spiltdc.test/thom-flynn";
    const show = (address?: string) => [{ source: source("guide", "https://guide.test/events"), state: "ok" as const, listings: file("guide", [listing({ title: "Thom Flynn: Eyes Peeled", start: "2026-10-24T16:00", venue: "SPILT", ...(address ? { address } : {}), primaryUrls: [{ n: 1, url: OWN }] })]) }];
    const hit = (name: string, website: string | null) => ({ id: 1, address: "places:spilt", state: "placed", matched_address: null, lat: 39.28, lon: -76.58, geoid: "24510", matched_at: "x", source: "places", name, formatted_address: "413 S High St, Baltimore, MD 21202, USA", google_place_id: "g", maps_url: "https://maps.google.test/?cid=9", inCity: true, county: "coordinates", ...(website ? { website } : {}) });
    const page = { title: "Thom Flynn: Eyes Peeled | SPILT", finalUrl: OWN, text: "Thom Flynn: Eyes Peeled. Opening reception Saturday, October 24, 2026, 4-7pm.", links: [], images: [] };
    const read = (async (_r: unknown, _p: string, url: string) => (url === OWN ? { ok: true, finalUrl: url, title: page.title, warnings: [], extracted: page } : { ok: false, error: { code: "upstream", message: "nope" } })) as never;
    const placing = (name: string, website: string | null) => ({ ...deps(model), read, place: async () => hit(name, website) as never });
    const other = await collate(placing("Simply Sip Tea (Entrance at Eastern Ave)", "http://www.simplysiptea.test/"), WEEKEND, show());
    expect(other.issue.happenings).toHaveLength(0);
    expect(other.issue.excluded!.map((e) => [e.title, e.reason])).toEqual([["Thom Flynn: Eyes Peeled", "unplaced"]]);
    expect(other.counts).toMatchObject({ placesOtherBusiness: 1, unplaced: 1, placesFound: 0 });
    // Its own name, or an address given: taken as before.
    for (const [made, from] of [[await collate(placing("SPILT Art Gallery", "https://www.spiltdc.test/"), WEEKEND, show()), "named"], [await collate(placing("Simply Sip Tea", "http://www.simplysiptea.test/"), WEEKEND, show("413 S High St")), "addressed"]] as const) {
      expect(made.issue.happenings[0]!.place, from).toMatchObject({ inCity: true });
      expect(made.counts.placesOtherBusiness, from).toBe(0);
    }
  });

  /** Plan d14be3c, run 25: the own page's video, played in its frame, comes first, before a curator's link or any search. */
  it("takes the video its own page plays as the trailer, before a curator's link and without a search", async () => {
    const own: TgifExtracted = {
      title: "Different Words for Happiness — Everyman Theatre",
      finalUrl: "https://everyman.test/different-words",
      text: "Different Words for Happiness, a world premiere. ⟦1⟧",
      links: [{ n: 1, url: "https://everyman.test/tickets/different-words-for-happiness", text: "Tickets" }],
      images: [],
      videos: ["https://www.youtube-nocookie.com/embed/everyman000?rel=0"],
    };
    const input: CollateInput = {
      source: source("guide", "https://guide.test/events"),
      state: "ok",
      listings: file("guide", [listing({ title: "Different Words for Happiness", start: "2026-10-24T19:30", venue: "Everyman Theatre", address: "315 W Fayette St, Baltimore, MD 21201", sourceText: "A premiere.", primaryUrls: [{ n: 1, url: "https://everyman.test/different-words" }, { n: 2, url: "https://youtu.be/curator0000" }] })]),
    };
    const reads: string[] = [];
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A premiere at Everyman Theatre.", people: ["Katie Kleiger"] })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(url);
        return url === own.finalUrl ? { ok: true, finalUrl: url, title: own.title, warnings: [], extracted: own } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    const card = issue.happenings[0]!;
    expect(card.trailer).toEqual({ url: "https://www.youtube.com/watch?v=everyman000", title: null, channel: null, views: null, human: null, from: "own-page" });
    expect(reads.some((u) => u.includes("youtube.com/results"))).toBe(false);
    expect(counts).toMatchObject({ trailersFromOwnPage: 1, trailersFromCurator: 0, trailerSearches: 0 });
    // Row 1 in its order: its page, its tickets, its own video as "youtube", its street to its map.
    expect(card.row1!.map((l) => [l.kind, l.label])).toEqual([
      ["tickets", "everyman.test"],
      ["trailer", "youtube"],
      ["place", "315 w fayette st"],
    ]);
  });

  /** Plans 4b9dd55 and 3522484: the trailer companion, a shared person or nothing; a curator's own link first. */
  it("offers the most viewed video sharing one of its people, a curator's own link first, and nothing on a namesake or with no one named", async () => {
    const guide = source("guide", "https://guide.test/events");
    const results = (videos: { id: string; title: string; channel: string; views: string }[]): TgifExtracted => ({
      title: "YouTube",
      finalUrl: "https://www.youtube.com/results",
      text: videos.map((v, i) => `⟦${2 * i + 1}⟧ ${v.title}\n⟦${2 * i + 2}⟧ ${v.channel}\n${v.views} views · 2 years ago`).join("\n"),
      links: videos.flatMap((v, i) => [
        { n: 2 * i + 1, url: `https://www.youtube.com/watch?v=${v.id}`, text: v.title },
        { n: 2 * i + 2, url: `https://www.youtube.com/@${v.channel.replace(/ /g, "")}`, text: v.channel },
      ]),
      images: [],
    });
    const searches: Record<string, TgifExtracted> = {
      Kut: results([
        { id: "aaaaaaaaaaa", title: "Kut Klose - Lovely Thang (Official Video)", channel: "Kut Klose", views: "2.1M" },
        { id: "bbbbbbbbbbb", title: "Kut Klose live at Keystone Korner", channel: "Keystone Korner", views: "48K" },
        { id: "ccccccccccc", title: "Close cuts: hair tutorial", channel: "Barber Bob", views: "9.9M" },
      ]),
      // A result whose only words are its thumbnail's length: counted, never a candidate (run 26).
      Rosa: results([{ id: "ddddddddddd", title: "Rosa Parks documentary", channel: "History", views: "3M" }, { id: "fffffffffff", title: "3:45", channel: "Somebody", views: "1K" }]),
    };
    const input: CollateInput = {
      source: guide,
      state: "ok",
      listings: file("guide", [
        listing({ title: "Kut Klose", start: "2026-10-23T18:00", venue: "Keystone Korner", sourceText: "Kut Klose play two sets." }),
        listing({ title: "A Rosa tribute", start: "2026-10-24T18:00", venue: "Hall", sourceText: "Rosa Lee sings." }),
        listing({ title: "Fall Market", start: "2026-10-25T10:00", venue: "Park", sourceText: "Forty vendors." }),
        listing({ title: "Curator's pick", start: "2026-10-25T16:00", venue: "Club", sourceText: "A show.", primaryUrls: [{ n: 9, url: "https://youtu.be/eeeeeeeeeee" }] }),
      ]),
    };
    const ask: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (schema.includes('"groups"')) return { groups: [], standing: [] };
      if (schema.includes('"matches"')) {
        if (call.user.includes("Kut Klose")) return { matches: [{ n: 1, person: "Kut Klose", inVideo: "Kut Klose", confident: true }, { n: 2, person: "Kut Klose", inVideo: "Kut Klose", confident: true }, { n: 3, person: "Kut Klose", inVideo: "Barber Bob", confident: false }] };
        // A namesake: not the same Rosa.
        return { matches: [{ n: 1, person: "Rosa Lee", inVideo: "Rosa Parks", confident: false }] };
      }
      const user = call.user;
      return { blurb: "A fine thing.", people: user.includes("Kut Klose play") ? ["Kut Klose"] : user.includes("Rosa Lee") ? ["Rosa Lee"] : user.includes("A show.") ? ["Somebody"] : [] };
    };
    const reading = {
      ...deps(ask),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        // An act's own channel its results page links is read for its videos (260e341): none here.
        const key = url.includes("/@") ? "" : url.includes("Kut") ? "Kut" : url.includes("Rosa") ? "Rosa" : "";
        const found = searches[key];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, h.trailer ?? null]));
    // Of the two confident matches, the most viewed; the 9.9M namesake is not one.
    expect(by["Kut Klose"]).toEqual({ url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "Kut Klose - Lovely Thang (Official Video)", channel: "Kut Klose", views: 2_100_000, human: "Kut Klose", from: "search", about: "person" });
    expect(by["A Rosa tribute"]).toBeNull();
    // No one named: no search at all.
    expect(by["Fall Market"]).toBeNull();
    expect(by["Curator's pick"]).toEqual({ url: "https://www.youtube.com/watch?v=eeeeeeeeeee", title: null, channel: null, views: null, human: null, from: "curator" });
    // A confident trailer is in row 1 (plan 289b728), before the address, saying whose it is (plan d14be3c); none, no item.
    const rows = Object.fromEntries(issue.happenings.map((h) => [h.title, (h.row1 ?? []).filter((l) => l.kind === "trailer")]));
    expect(rows["Kut Klose"]).toEqual([{ label: "youtube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", kind: "trailer" }]);
    expect(issue.happenings.find((h) => h.title === "Kut Klose")!.row1!.map((l) => l.kind).slice(-2)).toEqual(["trailer", "place"]);
    expect(rows["Fall Market"]).toEqual([]);
    const searched = reads.filter((r) => r.includes("youtube.com/results"));
    // Its acts by name alone, "Baltimore" only for an ambiguous one (260e341); its acts' page keeps its video, so the
    // act's own channel the page links, a follow-up now (plan 90790e5), is never read.
    expect(searched).toEqual([
      "anon https://www.youtube.com/results?search_query=%22Kut%20Klose%22",
      "anon https://www.youtube.com/results?search_query=%22Rosa%20Lee%22",
    ]);
    expect(reads).not.toContain("anon https://www.youtube.com/@KutKlose/videos");
    expect(counts).toMatchObject({ trailersFromCurator: 1, trailersFound: 1, trailerSearches: 2, trailerChannelReads: 0, trailerSearchesPaced: 0, trailerCallsFailed: 0, trailerVideos: 4, trailerVideosUntitled: 1, trailerCalls: 2 });
    // Every search kept to be read, with what was taken off it (plan d14be3c), each by its number.
    const kept = JSON.parse(readFileSync(join(dir, "2026-10-23", "searches", "youtube-1.json"), "utf8"));
    expect(kept).toMatchObject({ title: "Kut Klose", people: ["Kut Klose"], videos: [{ n: 1, title: "Kut Klose - Lovely Thang (Official Video)" }, {}, {}] });
    expect(kept.page.links.length).toBe(6);
    // The second search: no channel read before it now (plan 90790e5).
    expect(JSON.parse(readFileSync(join(dir, "2026-10-23", "searches", "youtube-2.json"), "utf8"))).toMatchObject({ title: "A Rosa tribute", people: ["Rosa Lee"] });
    expect(existsSync(join(dir, "2026-10-23", "searches", "youtube.json"))).toBe(false);
  });

  /**
   * The manager's ruling on the Crazy Apes card (fa47d4e (2)): run 51's search for its acts together named none of
   * them (youtube-38.json); a search per act, the first two, and a channel the listing links read for its videos.
   */
  describe("a trailer searched for by act, or on a channel", () => {
    const captured = (name: string): TgifExtracted => {
      const page = JSON.parse(held(`test/fixtures/bmoretgif/${name}.json`, '{"links":[]}')) as { title: string; text: string; links: TgifExtracted["links"] };
      return { title: page.title, finalUrl: "https://www.youtube.com/", text: page.text, links: page.links, images: [] };
    };
    const results = (videos: { id: string; title: string; channel: string; views: string }[]): TgifExtracted => ({
      title: "YouTube",
      finalUrl: "https://www.youtube.com/results",
      text: videos.map((v, i) => `⟦${2 * i + 1}⟧ ${v.title}\n⟦${2 * i + 2}⟧ ${v.channel}\n${v.views} views · 2 years ago`).join("\n"),
      links: videos.flatMap((v, i) => [
        { n: 2 * i + 1, url: `https://www.youtube.com/watch?v=${v.id}`, text: v.title },
        { n: 2 * i + 2, url: `https://www.youtube.com/@${v.channel.replace(/ /g, "")}`, text: v.channel },
      ]),
      images: [],
    });
    const search = (query: string) => `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const collateWith = async (listings: Listing[], pages: Record<string, TgifExtracted>, matches: (user: string) => unknown[], store?: Store) => {
      const calls: string[] = [];
      const ask: Ask = async (call) => {
        const schema = JSON.stringify(call.schema);
        if (schema.includes('"groups"')) return { groups: [], standing: [] };
        if (schema.includes('"matches"')) {
          calls.push(call.user);
          return { matches: matches(call.user) };
        }
        const people = /Acts: ([^.]*)\./.exec(call.user)?.[1];
        return { blurb: "A fine thing.", people: people ? people.split(", ") : [] };
      };
      const reading = {
        ...deps(ask),
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          const found = pages[url];
          return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      };
      const { issue, counts } = await collate(store ? { ...reading, store } : reading, WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", listings) }]);
      const youtube = reads.filter((r) => r.includes("youtube.com/")).map((r) => r.replace(/^anon /, ""));
      return { by: Object.fromEntries(issue.happenings.map((h) => [h.title, h.trailer ?? null])), counts, calls, youtube, issue };
    };

    it.skipIf(absent("test/fixtures/bmoretgif/youtube-38-crazy-apes-run-51.json"))("searches each act alone, the first two, when none of its acts' search's videos names one, and takes the first page naming one", async () => {
      const apes = search('"Crazy Apes" OR "Alive Internet Theory" OR "Money Grab" Baltimore');
      const grab = search('"Money Grab" OR "Paulie Boy Blues" Baltimore');
      const gasket = search('"Gasket" OR "Ferment" Baltimore');
      const riders = search('"Zen Riders" OR "Lazep Sellner"');
      const store = new Store(join(dir, "trailers.sqlite"));
      const { by, counts, calls, youtube, issue } = await collateWith(
        [
          listing({ title: "Crazy Apes", start: "2026-10-23T20:00", venue: "Zen West", sourceText: "Acts: Crazy Apes, Alive Internet Theory, Money Grab." }),
          listing({ title: "Blues night", start: "2026-10-24T20:00", venue: "Club", sourceText: "Acts: Money Grab, Paulie Boy Blues." }),
          listing({ title: "Gasket", start: "2026-10-24T21:00", venue: "Ottobar", sourceText: "Acts: Gasket, Ferment." }),
          listing({ title: "Sunday blues", start: "2026-10-25T20:00", venue: "Bar", sourceText: "Acts: Zen Riders, Lazep Sellner." }),
          listing({ title: "Quiet night", start: "2026-10-25T21:00", venue: "Den", sourceText: "Acts: Alpha Band, Beta Band." }),
        ],
        {
          [apes]: captured("youtube-38-crazy-apes-run-51"),
          [search('"Crazy Apes"')]: results([{ id: "aaaaaaaaaaa", title: "Crazy ape documentary", channel: "Nature", views: "2M" }]),
          [search('"Alive Internet Theory"')]: results([
            { id: "bbbbbbbbbbb", title: "Alive Internet Theory - Live at the Ottobar", channel: "OttobarTV", views: "1.2K" },
            { id: "ccccccccccc", title: "Internet theory explained", channel: "Lectures", views: "300K" },
          ]),
          [grab]: captured("youtube-38-crazy-apes-run-51"),
          // Run 51's Gasket page names its act (OttobarTV's full set): no search by act.
          [gasket]: captured("youtube-27-gasket-run-51"),
          [riders]: captured("youtube-38-crazy-apes-run-51"),
          [search('"Zen Riders"')]: results([{ id: "ddddddddddd", title: "Zen Riders - Rent Party", channel: "Zen Riders", views: "900" }]),
        },
        (user) =>
          user.includes("Alive Internet Theory - Live")
            ? [{ n: 1, person: "Alive Internet Theory", inVideo: "Alive Internet Theory", confident: true }]
            : user.includes("Its people: Gasket")
              ? [{ n: 1, person: "Gasket", inVideo: "Gasket", confident: true }]
              : [{ n: 1, person: "Money Grab", inVideo: "Lifeder", confident: false }],
        store,
      );
      expect(youtube).toEqual([
        // Every card's acts' page first, in card order (plan 90790e5); Gasket's names its act and keeps its video.
        apes,
        grab,
        gasket,
        riders,
        // A search that could not be read is not one that named none: no search by act after it.
        search('"Alpha Band" OR "Beta Band"'),
        // Then the follow-ups, card by card: a "Baltimore" page that kept nothing, tried once bare (1bcf553).
        search('"Crazy Apes" OR "Alive Internet Theory" OR "Money Grab"'),
        search('"Crazy Apes"'),
        search('"Alive Internet Theory"'),
        search('"Money Grab" OR "Paulie Boy Blues"'),
        search('"Money Grab" Baltimore'),
        search('"Paulie Boy Blues"'),
        // The first act's page names one: the second is never searched.
        search('"Zen Riders"'),
        // Its page names the act's own channel: read for its videos (260e341).
        "https://www.youtube.com/@ZenRiders/videos",
      ]);
      expect(by["Crazy Apes"]).toEqual({ url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", title: "Alive Internet Theory - Live at the Ottobar", channel: "OttobarTV", views: 1200, human: "Alive Internet Theory", from: "search", about: "person" });
      // Neither act's page read naming one: the call is made on its acts' own page, as before.
      expect(by["Blues night"]).toBeNull();
      // Judged in the order read: Gasket's acts' page in the first pass, then Crazy Apes', Blues night's and Zen Riders'
      // follow-ups.
      expect(calls).toHaveLength(4);
      expect(calls[0]).toContain("Its people: Gasket");
      expect(calls[1]).toContain("Alive Internet Theory - Live at the Ottobar");
      expect(calls[2]).toContain("CHINA | Cities That Don’t Seem Real");
      expect(calls[3]).toContain("Zen Riders - Rent Party");
      expect(by["Gasket"]).toMatchObject({ title: "Gasket - Ottobar - City, MD [Full Set, Pro Audio]", human: "Gasket" });
      // Crazy Apes' video came from a follow-up after the loop: its row 1 carries it as the first pass's do.
      const apesCard = issue.happenings.find((h) => h.title === "Crazy Apes")!;
      expect(apesCard.row1!.filter((l) => l.kind === "trailer")).toEqual([{ label: "youtube", url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", kind: "trailer" }]);
      expect(issue.happenings.find((h) => h.title === "Gasket")!.row1!.some((l) => l.kind === "trailer")).toBe(true);
      // And its registry row's link, as a first pass's video is recorded.
      const rowOf = (title: string) => store.bmoretgifHappening(issue.happenings.find((h) => h.title === title)!.registryId!)!;
      try {
        expect(rowOf("Crazy Apes").youtube_url).toBe("https://www.youtube.com/watch?v=bbbbbbbbbbb");
        expect(rowOf("Blues night").youtube_url).toBeNull();
      } finally {
        store.close();
      }
      expect(counts).toMatchObject({ trailersFound: 2, trailersByActSearch: 1, trailersByChannel: 0, trailerSearches: 13, trailerChannelReads: 1, trailerCalls: 4 });
      // Every page kept by its number, with the address it read (the eighth: five first searches, the bare retry, Crazy Apes alone).
      expect(JSON.parse(readFileSync(join(dir, "2026-10-23", "searches", "youtube-8.json"), "utf8"))).toMatchObject({ title: "Crazy Apes", url: search('"Alive Internet Theory"'), videos: [{ n: 1 }, { n: 2 }] });
    });

    it("searches by its presenters and its own distinctive title (run 57's John Barleycorn Must Die, bedb3ee)", async () => {
      expect(blurbPrompt("John Barleycorn Must Die", ["Pique Collective and Black Cherry Puppet Theater present a puppet play."], null).system).toContain("the company, collective or ensemble presenting it");
      const { youtube } = await collateWith([listing({ title: "John Barleycorn Must Die", start: "2026-10-23T20:00", venue: "Black Cherry Puppet Theater", sourceText: "Acts: Pique Collective." })], {}, () => []);
      expect(youtube[0]).toBe(search('"Pique Collective" OR "John Barleycorn Must Die"'));
    });

    it("asks for the performing ensemble and bare names, and never searches its venue as an act (run 58, card q)", async () => {
      const { system } = blurbPrompt("Arcis Saxophone Quartet: Quirky Nightclub Chronicles", ["x"], null);
      expect(system).toContain("When an ensemble performs (a quartet, a band, a choir, an orchestra), the ensemble itself is among its people, first");
      expect(system).toContain('never "Claus Hierluksch, soprano saxophone"');
      expect(system).toContain("Never its venue or its place, even when the venue hosts or presents it.");
      // Run 58's Peabody Heights anniversary: the brewery named first among its people.
      const { youtube } = await collateWith([listing({ title: "15th Anniversary Celebration", start: "2026-10-23T20:00", venue: "Peabody Heights Brewery", sourceText: "Acts: Peabody Heights Brewery, The Mantras." })], {}, () => []);
      expect(youtube.join(" ")).toContain(encodeURIComponent('"The Mantras"'));
      expect(youtube.join(" ")).not.toContain("Peabody");
    });

    it("never searches a card's own venue or place as one of its acts (plan 90790e5: run 58's anniversary card)", async () => {
      const { youtube } = await collateWith([listing({ title: "Anniversary night", start: "2026-10-24T18:00", venue: "The Hall Brewery", sourceText: "Acts: The Hall Brewery, DJ Kidd Wiz." })], {}, () => []);
      expect(youtube[0]).toBe(search('"DJ Kidd Wiz"'));
      expect(youtube.some((url) => url.includes("Hall"))).toBe(false);
    });

    /** Cards each naming two acts whose acts' page names neither: one first search each, then each act alone after. */
    const plainCards = (cards: number) => {
      const pages: Record<string, TgifExtracted> = {};
      const listings = Array.from({ length: cards }, (_, k) => {
        const [one, two] = [`Zorvex ${k} Quell`, `Brindle ${k} Ostrow`];
        pages[search(`"${one}" OR "${two}"`)] = results([{ id: `v${String(k).padStart(10, "0")}`, title: "A cat video", channel: "Cats", views: "1" }]);
        // Saturday from 8 a.m., five minutes apart: every one after the issue's arrival, in card order by its start.
        const minute = 8 * 60 + k * 5;
        return listing({ title: `Show ${String(k).padStart(3, "0")}`, start: `2026-10-24T${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, venue: `Room ${k}`, sourceText: `Acts: ${one}, ${two}.` });
      });
      return { listings, pages };
    };

    it("gives every card that names an act its first search before any card a second, and stops the follow-ups at the cap in card order (plan 90790e5)", async () => {
      // More cards than the cap leaves follow-ups for.
      const cards = MAX_TRAILER_SEARCHES - 30;
      const { listings, pages } = plainCards(cards);
      const { counts, youtube } = await collateWith(listings, pages, () => []);
      // Every card's first search, all of them before any follow-up.
      const firsts = youtube.slice(0, cards);
      expect(firsts).toHaveLength(cards);
      expect(firsts.every((url) => url.includes("%20OR%20"))).toBe(true);
      expect(new Set(firsts).size).toBe(cards);
      // Then each act alone, card by card, until the cap: 30 follow-ups, the first 15 cards' two each.
      const followUps = youtube.slice(cards);
      expect(followUps).toHaveLength(MAX_TRAILER_SEARCHES - cards);
      expect(followUps.slice(0, 4)).toEqual([search('"Zorvex 0 Quell"'), search('"Brindle 0 Ostrow"'), search('"Zorvex 1 Quell"'), search('"Brindle 1 Ostrow"')]);
      expect(followUps.at(-1)).toBe(search('"Brindle 14 Ostrow"'));
      // Every card kept a follow-up; the pass ran the first 15 before the cap (plan e5d9392: what the cap cut, counted).
      expect(counts).toMatchObject({ trailerSearches: MAX_TRAILER_SEARCHES, trailersFound: 0, trailerFollowUpsKept: cards, trailerFollowUpsRun: 15 });
    }, 60_000);

    it("keeps a video its acts' page finds as the follow-up of a card whose linked channel named no act (plan e5d9392)", async () => {
      const { by, counts, youtube } = await collateWith(
        [listing({ title: "Quorvel Lantern", start: "2026-10-24T20:00", venue: "Club", sourceText: "Acts: Quorvel Lantern.", primaryUrls: [{ n: 1, url: "https://www.youtube.com/@QuorvelLantern" }] })],
        {
          "https://www.youtube.com/@QuorvelLantern/videos": results([{ id: "mmmmmmmmmmm", title: "A cat video", channel: "Cats", views: "1" }]),
          [search('"Quorvel Lantern"')]: results([{ id: "nnnnnnnnnnn", title: "Quorvel Lantern - Live", channel: "OttobarTV", views: "900" }]),
        },
        (user) => (user.includes("Quorvel Lantern - Live") ? [{ n: 1, person: "Quorvel Lantern", inVideo: "Quorvel Lantern", confident: true }] : []),
      );
      expect(youtube).toEqual(["https://www.youtube.com/@QuorvelLantern/videos", search('"Quorvel Lantern"')]);
      expect(by["Quorvel Lantern"]).toMatchObject({ url: "https://www.youtube.com/watch?v=nnnnnnnnnnn" });
      expect(counts).toMatchObject({ trailersFound: 1, trailersByChannel: 0, trailersByActSearch: 0, trailerFollowUpsKept: 1, trailerFollowUpsRun: 1 });
    });

    it("reads a late card's linked channel as its first step even when the cap has cut every follow-up (plan e5d9392)", async () => {
      // 159 cards' first searches and the late card's channel spend the cap: no follow-up runs.
      const { listings, pages } = plainCards(MAX_TRAILER_SEARCHES - 1);
      const lateChannel = "https://www.youtube.com/@QuorvelLantern/videos";
      pages[lateChannel] = results([{ id: "lllllllllll", title: "Quorvel Lantern - Live at the Ottobar", channel: "Quorvel Lantern", views: "3K" }]);
      const late = listing({ title: "Quorvel Lantern", start: "2026-10-25T20:00", venue: "Club", sourceText: "Acts: Quorvel Lantern.", primaryUrls: [{ n: 1, url: "https://www.youtube.com/@QuorvelLantern" }] });
      const { by, counts, youtube } = await collateWith([...listings, late], pages, (user) => (user.includes("Quorvel Lantern - Live") ? [{ n: 1, person: "Quorvel Lantern", inVideo: "Quorvel Lantern", confident: true }] : []));
      expect(youtube).toHaveLength(MAX_TRAILER_SEARCHES);
      expect(youtube.at(-1)).toBe(lateChannel);
      expect(by["Quorvel Lantern"]).toMatchObject({ url: "https://www.youtube.com/watch?v=lllllllllll", human: "Quorvel Lantern" });
      expect(counts).toMatchObject({ trailerSearches: MAX_TRAILER_SEARCHES, trailersFound: 1, trailersByChannel: 1, trailerFollowUpsKept: MAX_TRAILER_SEARCHES - 1, trailerFollowUpsRun: 0 });
    }, 60_000);

    it.skipIf(absent("test/fixtures/bmoretgif/youtube-channel-nolapierreband-2026-11-04.json"))("reads the videos of a channel its listing links as the card's first step, taken when they name an act, and searches after when they name none", async () => {
      const nola = captured("youtube-channel-nolapierreband-2026-11-04");
      const { by, counts, calls, youtube } = await collateWith(
        [
          listing({ title: "Nola Pierre Band", start: "2026-10-23T20:00", venue: "Club", sourceText: "Acts: Nola Pierre Band.", primaryUrls: [{ n: 1, url: "https://www.youtube.com/@NolaPierreBand" }] }),
          listing({ title: "Paulie Boy Blues", start: "2026-10-24T20:00", venue: "Hall", sourceText: "Acts: Paulie Boy Blues.", primaryUrls: [{ n: 2, url: "https://www.instagram.com/paulieboyblues/" }, { n: 3, url: "https://www.youtube.com/@PaulieBoyBlues/featured" }] }),
        ],
        { "https://www.youtube.com/@NolaPierreBand/videos": nola, "https://www.youtube.com/@PaulieBoyBlues/videos": nola },
        () => [1, 2, 3, 4, 5].map((n) => ({ n, person: "Nola Pierre Band", inVideo: "Nola Pierre Band", confident: true })),
      );
      // The most viewed of the channel's five, its channel named by the page.
      expect(by["Nola Pierre Band"]).toEqual({ url: nola.links.find((l) => l.text.includes("You Live Here"))!.url, title: "Nola Pierre Band - You Live Here", channel: "Nola Pierre Band", views: 837, human: "Nola Pierre Band", from: "search", about: "person" });
      expect(by["Paulie Boy Blues"]).toBeNull();
      // Each card's listed channel first, its own page's link the best evidence (plan e5d9392); Paulie Boy Blues' names
      // no act, so its acts' page is its follow-up. The channel itself is never read as its page; an Instagram profile is no channel.
      expect(youtube).toEqual(["https://www.youtube.com/@NolaPierreBand/videos", "https://www.youtube.com/@PaulieBoyBlues/videos", search('"Paulie Boy Blues"')]);
      expect(calls).toHaveLength(1);
      expect(counts).toMatchObject({ trailersFound: 1, trailersByChannel: 1, trailersByActSearch: 0, trailerSearches: 3, trailerChannelReads: 2, trailerCalls: 1, trailerFollowUpsKept: 1, trailerFollowUpsRun: 1 });
    });
  });

  /** Plan b3f2695's third ruling: the ticket companion, from the event's own page first. */
  it("takes the companion from the page's schema.org offer, else its ticketing link, else its Tickets anchor; never a curator's, never the page itself", async () => {
    const page = (title: string, links: { n: number; url: string; text: string }[], events: TgifExtracted["events"] = []) => ({ title, finalUrl: "x", text: `${title}. ${links.map((l) => `⟦${l.n}⟧`).join(" ")}`, links, images: [], events });
    const offer = (name: string, ...urls: string[]) => ({ name, startDate: "2026-10-24T16:00", endDate: null, venue: null, address: null, offers: urls, url: null });
    const pages: Record<string, TgifExtracted> = {
      "https://a.test/the-show": page("Show Avalon", [{ n: 1, url: "https://www.ticketmaster.com/a", text: "Ticketmaster" }], [offer("Show Avalon", "https://a.test/the-show/", "https://a.test/box-office/avalon")]),
      "https://b.test/the-show": page("Show Bravo", [{ n: 1, url: "https://b.test/membership", text: "Buy a membership" }, { n: 2, url: "https://www.tix.com/bravo", text: "Buy" }]),
      "https://c.test/the-show": page("Show Charlie", [{ n: 1, url: "https://c.test/the-show", text: "Tickets" }, { n: 2, url: "https://bmoreart.test/events/c", text: "Tickets at BmoreArt" }, { n: 3, url: "https://c.test/box/charlie", text: "Purchase tickets" }]),
      "https://d.test/the-show": page("Show Delta", [{ n: 1, url: "https://d.test/donate", text: "Buy a membership" }]),
      // Run 25's T4Tfest: a ticketing site's chrome beside the page is never its tickets (plan d14be3c).
      "https://e.test/the-show": page("Show Echo", [{ n: 1, url: "https://www.eventbrite.com/product-updates", text: "Get tickets" }]),
      // Plan acf9811: a number alone is its tickets when its own page declares it so, as an offer or as the Event's own
      // address on a ticket host; never as a link the page merely shows.
      "https://f.test/the-show": page("Show Foxtrot", [], [offer("Show Foxtrot", "https://my.foxtrotmusic.test/20456/20738")]),
      "https://g.test/the-show": page("Show Golf", [{ n: 1, url: "https://my.golfmusic.test/20456/20738", text: "Golf Music's season" }]),
      "https://h.test/the-show": page("Show Hotel", [], [{ ...offer("Show Hotel"), url: "https://www.etix.com/ticket/p/45063371" }]),
      // Its Event's own address elsewhere than a ticket host is no ticket declared.
      "https://i.test/the-show": page("Show India", [], [{ ...offer("Show India"), url: "https://i.test/events/12345" }]),
      // Plan 80b1c83: its own page's call to action to another host is its tickets, however few of its words it carries
      // (Everyman's patronticket app); on its own host it needs them; site chrome never; a call the extraction saw in a
      // link's later words counts.
      "https://j.test/the-show": page("Show Juliet", [{ n: 1, url: "https://juliet.my.salesforce-sites.test/ticket/patronticket__publicticketapp", text: "Buy Tickets →" }]),
      "https://k.test/the-show": page("Show Kilo", [{ n: 1, url: "https://k.test/box-office/12345", text: "Tickets" }]),
      "https://l.test/the-show": { ...page("Show Lima", [{ n: 1, url: "https://tix.lima-hall.test/app/987", text: "Our season" }]), ticketCalls: [1] },
      "https://m.test/the-show": page("Show Mike", [{ n: 1, url: "https://www.eventbrite.com/product-updates", text: "Get tickets" }]),
      "https://n.test/the-show": page("Show November", [{ n: 1, url: "https://rsvp.november.test/form/55", text: "RSVP" }]),
    };
    const art = source("bmoreart", "https://bmoreart.test/events");
    const input: CollateInput = {
      source: art,
      state: "ok",
      listings: file("bmoreart", ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N"].map((x, i) => listing({ title: ({ A: "Show Avalon", B: "Show Bravo", C: "Show Charlie", D: "Show Delta", E: "Show Echo", F: "Show Foxtrot", G: "Show Golf", H: "Show Hotel", I: "Show India", J: "Show Juliet", K: "Show Kilo", L: "Show Lima", M: "Show Mike", N: "Show November" } as Record<string, string>)[x]!, start: `2026-10-24T${String(16 + i).padStart(2, "0")}:00`, venue: `Hall ${x}`, primaryUrls: [{ n: i + 1, url: `https://${x.toLowerCase()}.test/the-show` }] }))),
    };
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A fine thing to see." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [input]);
    expect(issue.happenings.map((h) => [h.title, h.ticketUrl ?? null])).toEqual([
      // Its offer first, over its ticketing link; an offer that is the page itself is none.
      ["Show Avalon", "https://a.test/box-office/avalon"],
      // A number alone, declared by its own page (plan acf9811); its Event's start puts it here.
      ["Show Foxtrot", "https://my.foxtrotmusic.test/20456/20738"],
      ["Show Hotel", "https://www.etix.com/ticket/p/45063371"],
      ["Show India", null],
      // A ticketing site's link, whatever its words; "Buy a membership" is no ticket.
      ["Show Bravo", "https://www.tix.com/bravo"],
      // Not the page itself, not a curator's site: its "Purchase tickets".
      ["Show Charlie", "https://c.test/box/charlie"],
      ["Show Delta", null],
      ["Show Echo", null],
      ["Show Golf", null],
      // Its own page's call to action (plan 80b1c83).
      ["Show Juliet", "https://juliet.my.salesforce-sites.test/ticket/patronticket__publicticketapp"],
      ["Show Kilo", null],
      ["Show Lima", "https://tix.lima-hall.test/app/987"],
      ["Show Mike", null],
      ["Show November", "https://rsvp.november.test/form/55"],
    ]);
    expect(counts.companions).toBe(8);
    // The sold-out hop reads the companion, not the page's other ticket link.
    expect(reads).toContain("anon https://a.test/box-office/avalon");
    expect(reads).not.toContain("anon https://www.ticketmaster.com/a");
  });

  /** The manager's ruling on run 36: Iron Crow's page lists its weekend's four performances, two of them sold out. */
  describe("sold out, performance by performance", () => {
    const WEEKEND_36 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
    const IRON_CROW = readFileSync("test/fixtures/bmoretgif/iron-crow-run-36.txt", "utf8").trim();
    const OWN = "https://ironcrowtheatre.thundertix.test/events/270808";
    const run = async (text: string) => {
      const art = source("bmoreart", "https://bmoreart.test/events");
      const input: CollateInput = {
        source: art,
        state: "ok",
        listings: file("bmoreart", [listing({ title: "The Rocky Horror Show", start: "2026-10-30T20:00", venue: "Iron Crow Theatre", address: "2600 N Howard St", primaryUrls: [{ n: 1, url: OWN }], sourceText: "The Rocky Horror Show. Performances." })]),
      };
      const reading = {
        ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "Rocky Horror, live, with a band." })),
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          return url === OWN ? { ok: true, finalUrl: url, title: "The Rocky Horror Show | Iron Crow Theatre", warnings: [], extracted: { title: "The Rocky Horror Show | Iron Crow Theatre", finalUrl: url, text: `The Rocky Horror Show at Iron Crow Theatre. ${text}`, links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      };
      const { issue } = await collate(reading, WEEKEND_36, [input]);
      return issue.happenings.find((h) => h.title === "The Rocky Horror Show")!;
    };

    it("keeps a card some of whose performances are sold out in its section, row 1's link saying which, in its page's words", async () => {
      const card = await run(IRON_CROW);
      expect(card.section).toBe("one-weekend");
      expect(card.soldOut).toBeUndefined();
      expect(card.soldOutSome).toMatchObject({ from: "primary", url: OWN, starts: ["2026-10-30T20:00", "2026-10-31T20:00"] });
      expect(card.soldOutSome!.words).toContain("Join the wait list Sold Out");
      expect(card.row1!.find((l) => l.url === OWN)!.label).toBe("thundertix.test, fri 8p and sat 8p sold out");
    });

    it("moves it to sold out only when every performance of the weekend is", async () => {
      const card = await run(IRON_CROW.replace(/\d tickets available Select/g, "Join the wait list Sold Out"));
      expect(card.section).toBe("sold-out");
      expect(card.soldOut).toMatchObject({ from: "primary", url: OWN });
      expect(card.soldOutSome).toBeUndefined();
      expect(card.row1!.find((l) => l.url === OWN)!.label).toBe("thundertix.test");
    });
  });

  /** M40 v2 (d): sold out, told by a curator, the event's own page, or one hop to its tickets; reads only. */
  it("moves a happening to sold out on a curator's word, its own page's, or its ticket page's, beside its name, with the words", async () => {
    const venue = source("venue", "https://guide.test/events");
    const page = (title: string, text: string, links: { n: number; url: string; text: string }[] = []) => ({ title, finalUrl: "x", text, links, images: [] });
    const pages: Record<string, ReturnType<typeof page>> = {
      // Its own page says so, so its ticket link is never read.
      "https://club.test/quartet": page("The Quartet at the Club", "The Quartet plays two sets. SOLD OUT. Also tonight: the Trio, tickets available. ⟦1⟧", [{ n: 1, url: "https://www.etix.com/ticket/p/1/the-quartet", text: "Tickets" }]),
      "https://club.test/trio": page("The Trio at the Club", "The Trio plays. Buy tickets ⟦1⟧ Also tonight: the Quartet, sold out.", [{ n: 1, url: "https://www.eventbrite.com/e/trio-1", text: "Buy tickets" }]),
      "https://www.eventbrite.com/e/trio-1": page("The Trio — Eventbrite", "The Trio at the Club. Sales ended: this event is sold out. Join the waitlist."),
      "https://hall.test/choir": page("The Choir at the Hall", "The Choir sings. Get tickets ⟦1⟧ It may sell out.", [{ n: 1, url: "https://www.ticketmaster.com/the-choir/event/1", text: "Get tickets" }]),
      "https://www.ticketmaster.com/the-choir/event/1": page("The Choir", "The Choir at the Hall. Tickets on sale now; nearly sold out."),
    };
    const inputs2: CollateInput[] = [
      {
        source: venue,
        state: "ok",
        listings: file("venue", [
          listing({ venue: "The Hall", title: "The Quartet", start: "2026-10-24T19:00", primaryUrls: [{ n: 1, url: "https://club.test/quartet" }] }),
          listing({ venue: "The Hall", title: "The Trio", start: "2026-10-24T21:00", primaryUrls: [{ n: 2, url: "https://club.test/trio" }] }),
          listing({ venue: "The Hall", title: "The Choir", start: "2026-10-25T15:00", primaryUrls: [{ n: 3, url: "https://hall.test/choir" }] }),
          listing({ venue: "The Hall", title: "The Poets", start: "2026-10-25T18:00", sourceText: "The Poets read at the library. SOLD OUT", images: [img(9, "https://guide.test/poets.png")] }),
        ]),
      },
    ];
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A fine thing to see." })),
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        const found = pages[url];
        return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, inputs2);
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, h]));
    expect(by["The Quartet"]!.soldOut).toEqual({ from: "primary", url: "https://club.test/quartet", words: "The Quartet plays two sets. SOLD OUT." });
    expect(by["The Trio"]!.soldOut).toEqual({ from: "tickets", url: "https://www.eventbrite.com/e/trio-1", words: "Sales ended: this event is sold out." });
    expect(by["The Poets"]!.soldOut).toMatchObject({ from: "curator", source: "venue", words: "The Poets read at the library. SOLD OUT" });
    // "nearly sold out" is not sold out; "the Quartet, sold out" on the Trio's page is not the Trio's.
    expect(by["The Choir"]!.section).toBe("one-weekend");
    expect(by["The Choir"]!.soldOut).toBeUndefined();
    expect(issue.happenings.map((h) => [h.title, h.section])).toEqual([
      ["The Choir", "one-weekend"],
      ["The Quartet", "sold-out"],
      ["The Trio", "sold-out"],
      ["The Poets", "sold-out"],
    ]);
    // One hop each, only where the page itself did not say: the Trio's tickets and the Choir's.
    expect(reads.filter((r) => /eventbrite|ticketmaster/.test(r))).toEqual(["anon https://www.eventbrite.com/e/trio-1", "anon https://www.ticketmaster.com/the-choir/event/1"]);
    expect(counts).toMatchObject({ soldOut: 3, ticketReads: 2, ticketsPaced: 0 });
    // Its ticket page's words kept for its check (plan 80b1c83), its own page marked as its own; a card with none, none.
    const choir = files.readMaterial(WEEKEND.fri, by["The Choir"]!.id)!;
    expect(choir.ticketText).toBeTruthy();
    expect(files.readMaterial(WEEKEND.fri, by["The Poets"]!.id)!.ticketText).toBeUndefined();
    // The ticket pages are their companions; the Quartet's, never read, too.
    expect([by["The Quartet"]!.ticketUrl, by["The Trio"]!.ticketUrl, by["The Choir"]!.ticketUrl, by["The Poets"]!.ticketUrl]).toEqual([
      "https://www.etix.com/ticket/p/1/the-quartet",
      "https://www.eventbrite.com/e/trio-1",
      "https://www.ticketmaster.com/the-choir/event/1",
      undefined,
    ]);
    // Sold-out cards have their pictures too (0860600).
    expect(fetched.map((f) => f.src)).toContain("https://guide.test/poets.png");
  });

  /** Plan 9987ed3: each source's credit, the page its capture landed on when a reader can open it, else its home. */
  it("credits each curator with the page its capture landed on, else its home, and never a feed, API or embed", async () => {
    const page = (kind: "page" | "article-list" | "rss" | "newsletter", url: string, finalUrl: string) => ({ source: "s", kind, url, hops: [], finalUrl, title: "", capturedAt: "x", text: "", links: [], images: [], bytes: 0, truncated: false, signature: "", dated: true }) as never;
    const home = "https://site.test/";
    const of = (kind: BmoretgifSource["kind"], url: string, withHome: boolean) => ({ kind, url, ...(withHome ? { home } : {}) });
    // A listings page, the week's article, an rss source's post: where it landed.
    expect(creditUrlOf(of("page", "https://bmoreart.test/events", true), page("page", "https://bmoreart.test/events", "https://bmoreart.test/events"))).toBe("https://bmoreart.test/events");
    expect(creditUrlOf(of("article-list", "https://beat.test/", true), page("article-list", "https://beat.test/", "https://beat.test/events-10-21/"))).toBe("https://beat.test/events-10-21/");
    expect(creditUrlOf(of("rss", "https://showplace.test/rss", true), page("rss", "https://showplace.test/rss", "https://showplace.test/post/1"))).toBe("https://showplace.test/post/1");
    // An rss source with no post this weekend landed on its feed: its home, else nothing.
    expect(creditUrlOf(of("rss", "https://showplace.test/rss", true), page("rss", "https://showplace.test/rss", "https://showplace.test/rss"))).toBe(home);
    expect(creditUrlOf(of("rss", "https://showplace.test/rss", false), page("rss", "https://showplace.test/rss", "https://showplace.test/rss"))).toBeUndefined();
    // A page that landed on an API: its home.
    expect(creditUrlOf(of("page", "https://site.test/events", true), page("page", "https://site.test/events", "https://site.test/wp-json/tribe/events/v1"))).toBe(home);
    // A public Google Calendar: its public view.
    const gcal = { source: "s", kind: "gcal", url: "https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com&ctz=America%2FNew_York", capturedAt: "x", events: [] } as never;
    expect(creditUrlOf(of("gcal", "https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com", false), gcal)).toBe("https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com");
    // An ICS feed and a newsletter's mail have no page: the home, else nothing.
    const ics = { source: "s", kind: "ics", url: "https://app.proxi.test/api/public/events/abc/feed.ics", capturedAt: "x", events: [] } as never;
    expect(creditUrlOf(of("ics", "https://app.proxi.test/api/public/events/abc/feed.ics", true), ics)).toBe(home);
    expect(creditUrlOf(of("ics", "https://app.proxi.test/api/public/events/abc/feed.ics", false), ics)).toBeUndefined();
    expect(creditUrlOf(of("newsletter", "https://lp.constant.test/su/x", true), page("newsletter", "https://lp.constant.test/su/x", "https://lp.constant.test/su/x"))).toBe(home);
    expect(creditUrlOf(of("newsletter", "https://lp.constant.test/su/x", false), page("newsletter", "https://lp.constant.test/su/x", "https://lp.constant.test/su/x"))).toBeUndefined();
    // No capture (failed, walled): the home; a home that is no reader's page is never given.
    expect(creditUrlOf(of("page", "https://site.test/events", true), null)).toBe(home);
    expect(creditUrlOf({ home: "https://cal.test/feed.ics" }, null)).toBeUndefined();

    // In the issue: from the captures kept for the weekend.
    files.writeCapture(WEEKEND.fri, { ...(page("page", "https://bmoreart.test/events", "https://bmoreart.test/events?page=2") as object), source: "bmoreart" } as never);
    const { issue } = await collate(deps(model), WEEKEND, inputs.map((input) => (input.source.id === "fishbowl" ? { ...input, source: { ...input.source, home: "https://fishbowl.test/" } } : input)));
    expect(issue.sources.map((s) => [s.id, s.creditUrl ?? null])).toEqual([
      ["bmoreart", "https://bmoreart.test/events?page=2"],
      ["fishbowl", "https://fishbowl.test/"],
      ["banner", null],
      ["indivisible", null],
    ]);
  });

  it("sends a feed's readers to its site, never the feed, and an ICS feed's events to their own pages", async () => {
    const feed = { ...source("showplace", "https://showplace.test/rss"), kind: "rss" as const };
    const ics = { ...source("waterfront", "https://app.proxi.test/api/public/events/abc/feed.ics"), kind: "ics" as const };
    const { issue } = await collate(
      deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A show." })),
      WEEKEND,
      [
        { source: feed, state: "ok", listings: file("showplace", [listing({ title: "Yhwh Nailgun", start: "2026-10-23T20:00", venue: "Ottobar" })]) },
        { source: ics, state: "ok", listings: { ...file("waterfront", [listing({ title: "Halloween", start: "2026-10-24T19:00", venue: "Science Center" }), listing({ title: "Harbor Hearth", start: "2026-10-24T17:00", venue: "Four Seasons", primaryUrls: [{ n: 0, url: "https://hotel.test/harbor-hearth" }] })]), kind: "ics" } },
      ],
    );
    const by = Object.fromEntries(issue.happenings.map((h) => [h.title, h.primaryUrl]));
    // A feed's site is its curator's, never a main link (f77a7c1); a calendar's link to the event's own page still is.
    expect(by).toEqual({ "Yhwh Nailgun": null, Halloween: null, "Harbor Hearth": "https://hotel.test/harbor-hearth" });
    expect(issue.sources.map((s) => s.url)).toEqual(["https://showplace.test/", "https://app.proxi.test/api/public/events/abc/feed.ics"]);
  });

  it("keeps a failed block's listings apart but for their links, and keeps a blurb in a source's own words (85150be)", async () => {
    const failing: Ask = async (call) => {
      if (JSON.stringify(call.schema).includes('"groups"')) throw new Error("model down");
      if (JSON.stringify(call.schema).includes('"choice"')) return { choice: null };
      // Each happening's own first source, copied.
      return { blurb: /Source 1:\n([^\n]+)/.exec(call.user)![1] };
    };
    const { issue, counts } = await collate(deps(failing), WEEKEND, inputs);
    expect(counts).toMatchObject({ matchFailed: true, blocks: 1, blockCalls: 1, blocksFailed: 1, mergedByUrl: 1 });
    // The two openings link one event's page, so they are one with no judgment; the walk's two days are one run by its one title at one place.
    expect(issue.happenings.map((h) => [h.title, h.sources])).toEqual([
      ["Opening Night at the Gallery", ["bmoreart", "fishbowl"]],
      ["Harbor history walk", ["banner"]],
    ]);
    // Copying is no fault since the owner withdrew the rule: the source's own words are the blurb.
    expect(issue.happenings.every((h) => h.blurb.length > 0)).toBe(true);
    expect(counts.blurbsMissing).toBe(0);
    // "None fit to print", and no image model here: the sketch made here (316f530), never no picture.
    expect(issue.happenings.every((h) => h.image?.from === "generated")).toBe(true);
  });

  /** 23 October 2026: the capture spent the scroll slots, and every primary read came back paced, silently. */
  it("reads primaries without scrolling, most-highlighted first, and stops at the first paced answer, saying so", async () => {
    const settles: string[] = [];
    const pacedAfterOne = {
      ...deps(model),
      read: (async (_r: unknown, profile: string, url: string, settle: string) => {
        settles.push(settle);
        reads.push(`${profile} ${url}`);
        return reads.length === 1
          ? { ok: false, error: { code: "rate_limited", message: "the next slot for fetch is at …" } }
          : { ok: true, finalUrl: url, title: GALLERY_PAGE.title, warnings: [], extracted: GALLERY_PAGE };
      }) as never,
    };
    const solo: CollateInput = {
      source: source("beat", "https://beat.test/events"),
      state: "ok",
      listings: file("beat", [listing({ venue: "The Hall", title: "A solo show", start: "2026-10-23T16:00", primaryUrls: [{ n: 1, url: "https://solo-venue.test/the-show" }, { n: 2, url: "https://www.instagram.com/p/xyz" }] })]),
    };
    const { counts, issue } = await collate(pacedAfterOne, WEEKEND, [solo, ...inputs]);
    // The two-curator opening first (though the solo show starts earlier), its bmoreart event page before its own
    // (36ba15a); paced on it, so nothing more is read.
    expect(reads).toEqual(["anon https://bmoreart.test/e/opening"]);
    expect(settles).toEqual(["idle"]);
    expect(counts).toMatchObject({ primaries: 0, primaryReads: 0, primariesPaced: 2 });
    expect(issue.happenings.find((h) => h.title === "A solo show")!.primaryUrl).toBeNull();
  });

  it("never takes a reference page for a happening's own, nor a platform's page that does not name it", async () => {
    const social: CollateInput = {
      source: source("beat", "https://beat.test/events"),
      state: "ok",
      listings: file("beat", [listing({ venue: "The Hall", title: "Only on Instagram", start: "2026-10-23T16:00", primaryUrls: [{ n: 1, url: "https://www.instagram.com/p/xyz" }, { n: 2, url: "https://en.wikipedia.org/wiki/Baltimore" }] })]),
    };
    const { issue } = await collate(deps(model), WEEKEND, [social]);
    // The post may be its primary (plan 0e3f35b), so it is read; unread, it is not taken; the reference page never is.
    expect(reads).toEqual(["anon https://www.instagram.com/p/xyz"]);
    expect(issue.happenings[0]!.primaryFrom).toBeUndefined();
    reads = [];
    // A curator's link back to the very page it was listed on is no detail page: nothing read.
    const self: CollateInput = { source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ venue: "The Hall", title: "Listed only here", start: "2026-10-23T16:00", primaryUrls: [{ n: 1, url: "https://www.beat.test/events/" }] })]) };
    await collate(deps(model), WEEKEND, [self]);
    expect(reads).toEqual([]);
  });

  it("names a happening by most of its title's words on the page", () => {
    expect(namesHappening("Opening Night at the Gallery", GALLERY_PAGE.text)).toBe(false);
    expect(namesHappening("Opening Night: new prints", GALLERY_PAGE.text)).toBe(true);
    expect(namesHappening("", GALLERY_PAGE.text)).toBe(false);
  });
});

/** M40 phase 2 (plans e47f47f, 7664a3f): each card checked against its own material, fixed from it, else flagged. */
describe("the check pass", () => {
  type Verdicts = Partial<Record<keyof typeof CHECKED_OK, unknown>>;
  /** A run whose check answers by the card's title and the how-many-th check of it this is. */
  const checking = async (verdicts: (title: string, n: number) => Verdicts, over: object = {}, given: CollateInput[] = inputs, ask: Ask = model) => {
    // Each make here is the weekend's first: no earlier make's verdicts given again (those are pinned on their own).
    rmSync(join(dir, WEEKEND.fri, "verdicts.json"), { force: true });
    const checks: { title: string; user: string; images: number }[] = [];
    const checked: Ask = async (call) => {
      if (!isCheck(call.schema)) return ask(call);
      const title = /The card: (.+)/.exec(call.user)![1]!;
      checks.push({ title, user: call.user, images: call.images?.length ?? 0 });
      return { ...CHECKED_OK, ...verdicts(title, checks.filter((c) => c.title === title).length) };
    };
    const out = await collate({ ...deps(checked), ...over }, WEEKEND, given);
    return { ...out, checks, card: (title: string) => out.issue.happenings.find((h) => h.title === title) };
  };
  const one = (listings: Listing[]): CollateInput[] => [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", listings) }];
  const ungrouped: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call));
  const unresolved = (h: { flags?: { kind: string; reason: string; tried: string[] }[] } | undefined) => h?.flags?.find((f) => f.kind === "check-unresolved");

  it("checks every card once, after compose, its nearby cards numbered and its picture not asked of when none is shown", async () => {
    const { checks, counts, issue } = await checking(() => ({}));
    expect(checks.map((c) => c.title)).toEqual(["Opening Night at the Gallery", "Harbor history walk"]);
    // The fakes' thumbnails fail here: no picture shown, so a number can never name another than the model saw.
    expect(checks.map((c) => c.images)).toEqual([0, 0]);
    expect(checks[0]!.user).toContain("Pictures: none shown.");
    expect(counts).toMatchObject({ checkCalls: 2, checkUnanswered: 0, checkFixes: "" });
    expect(issue.happenings.every((h) => !unresolved(h))).toBe(true);
  });

  /** A card's own page, read: the one address the reader answers. */
  const ownPage = (url: string, title: string, text: string) => ({
    read: (async (_r: unknown, _profile: string, u: string) =>
      u === url ? { ok: true, finalUrl: u, title, warnings: [], extracted: { title, finalUrl: u, text, links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } }) as never,
  });

  /**
   * Run 38's Rocky Horror: the Banner gave its Iron Crow paragraph its film paragraph's title, and the curator rank took
   * it for the musical's card. A title its curator gave to listings in two groups yields to the next-ranked member's.
   */
  describe("a curator's title on two happenings", () => {
    // `bannerTwice`: the Banner lists Iron Crow's musical too, under its film's title (run 38), or lists the film alone.
    const run = async (bannerTwice: boolean) => {
      const inputs: CollateInput[] = [
        {
          source: source("banner", "https://www.thebanner.test/things-to-do"),
          state: "ok",
          listings: file("banner", [
            listing({ title: "'The Rocky Horror Picture Show'", start: "2026-10-23T18:30", end: "2026-10-24", oneWeekend: false, weekendStarts: ["2026-10-23T18:30", "2026-10-23T22:30", "2026-10-24T15:00", "2026-10-24T20:00"], occurs: "performances", venue: "M&T Bank Exchange", address: "401 W. Fayette St., Baltimore", primaryUrls: [{ n: 58, url: "https://mtbankexchange.test/event/rocky-horror-movie-screening/" }], sourceText: "The original film will screen at M&T Bank Exchange as a shadow cast performs on stage in front of it." }),
            ...(bannerTwice ? [listing({ title: "'The Rocky Horror Picture Show'", start: "2026-10-24T15:00", end: "2026-10-25", oneWeekend: false, weekendStarts: ["2026-10-24T15:00", "2026-10-24T20:00", "2026-10-25T15:00"], occurs: "performances", venue: "Iron Crow Theatre", address: "2600 N. Howard St., Suite 200, Baltimore", primaryUrls: [{ n: 60, url: "https://www.ironcrowtheatre.test/" }], sourceText: "And the Iron Crow Theatre puts on a full live production, also with prop-tossing." })] : []),
          ]),
        },
        {
          source: source("bmoreart", "https://bmoreart.test/events"),
          state: "ok",
          listings: file("bmoreart", [listing({ title: "The Rocky Horror Show", start: "2026-10-23", venue: "Iron Crow Theatre", occurs: "performances", primaryUrls: [{ n: 49, url: "https://bmoreart.test/events/the-rocky-horror-show" }], sourceText: "Performances" })]),
        },
        {
          source: source("fishbowl", "https://fishbowl.test/weekend"),
          state: "ok",
          listings: file("fishbowl", [listing({ title: "The Rocky Horror Show", start: "2026-10-23", end: "2026-10-31", oneWeekend: false, venue: "Iron Crow Theatre", occurs: "performances", primaryUrls: [{ n: 19, url: "https://ironcrowtheatre.thundertix.test/events/270808" }], sourceText: "The Rocky Horror Show, ongoing through Saturday, Oct. 31, Iron Crow Theatre." })]),
        },
        {
          source: source("bsp", "https://bsp.test/"),
          state: "ok",
          listings: file("bsp", [listing({ title: "The Rocky Horror Picture Show Screening", start: "2026-10-23", end: "2026-10-24", weekendStarts: ["2026-10-23T18:30", "2026-10-23T22:30"], occurs: "performances", venue: "M&T Bank Exchange", sourceText: "The Rocky Horror Picture Show Screening. 6:30PM & 10:30PM, $36 @ M&T Bank Exchange" })]),
        },
      ];
      const reading = {
        ...deps(async (call) => {
          const kind = JSON.stringify(call.schema);
          if (isCheck(call.schema)) return CHECKED_OK;
          if (kind.includes('"groups"')) {
            const ids = [...call.user.matchAll(/^(\S+) \(from /gm)].map((m) => m[1]!);
            const keep = (want: string[]) => want.filter((id) => ids.includes(id));
            const groups = [keep(["banner:1", "bmoreart:0", "fishbowl:0"]), keep(["banner:0", "bsp:0"])];
            return { groups: groups.filter((g) => g.length > 1).map((g) => ({ ids: g, reason: "one" })), standing: [] };
          }
          return { blurb: "Rocky Horror, with props.", people: [], place: null };
        }),
        curatorRank: ["banner", "bmoreart", "fishbowl", "bsp"],
      };
      return collate(reading, WEEKEND, inputs);
    };
    const titleAt = (issue: { happenings: { title: string; venue: string | null }[] }, venue: string) => issue.happenings.filter((h) => h.venue === venue).map((h) => h.title);

    it("gives each card its next-ranked member's title, the Banner's naming neither surely", async () => {
      const { issue } = await run(true);
      expect(titleAt(issue, "Iron Crow Theatre")).toEqual(["The Rocky Horror Show"]);
      expect(titleAt(issue, "M&T Bank Exchange")).toEqual(["The Rocky Horror Picture Show Screening"]);
    });

    it("keeps the top-ranked curator's title where it gave it to one happening only", async () => {
      const { issue } = await run(false);
      expect(titleAt(issue, "M&T Bank Exchange")).toEqual(["'The Rocky Horror Picture Show'"]);
    });
  });

  /** Plan 70d0de9, the Meander pair: Baltimore Beat's 2 PM and another curator's 3 PM; its own page's 3pm, or none. */
  describe("the curator rank", () => {
    const beat = { ...source("baltimorebeat", "https://baltimorebeat.test/"), label: "Baltimore Beat" };
    const visit = { ...source("baltimoreorg", "https://baltimore.test/events"), label: "Visit Baltimore" };
    const MEANDER = "https://meanderartbar.test/sunday-series";
    const pair: CollateInput[] = [
      {
        source: visit,
        state: "ok",
        listings: file("baltimoreorg", [listing({ title: "Sunday Series: Painting at Meander Art Bar", start: "2026-10-25T15:00", venue: "Meander Art Bar", sourceText: "Sunday Series: Painting at Meander Art Bar. Sunday, 3:00 PM." })]),
      },
      {
        source: beat,
        state: "ok",
        listings: file("baltimorebeat", [
          listing({
            title: "Sunday Series at Meander Art Bar — Painting",
            start: "2026-10-25T14:00",
            end: "2026-10-25T16:00",
            venue: "Meander Art Bar",
            address: "1801 E. Lombard Street",
            occurs: "once",
            primaryUrls: [{ n: 1, url: MEANDER }],
            sourceText: "Sunday Series at Meander Art Bar — Painting: A monthly art making series for adults focused on painting. All supplies are provided. ($25) 2 p.m. to 4 p.m. at Meander Art Bar, 1801 E. Lombard Street.",
          }),
        ]),
      },
    ];
    // The two are one happening.
    const together: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [{ ids: ["baltimoreorg:0", "baltimorebeat:0"], reason: "one class" }], standing: [] } : model(call));
    const page = "Join us for workshops every Sunday afternoon at Meander Art Bar, lead by experienced local artists. Note: Class starts at 3pm, and unfortunately we cannot accommodate latecomers past 3:15pm.";
    const times = (over: object) => () => ({ times: { verdict: "wrong", start: null, quote: null, when: "this weekend", ownStart: null, ownQuote: null, disagree: false, reason: "its curators list it at different times", ...over } });
    const rankNote = (h: { notes?: { kind: string; reason: string }[] } | undefined) => h?.notes?.find((n) => n.kind === "times-rank");

    it("takes the higher-ranked curator's start, its title and its link, where its own page says no start, and says so", async () => {
      const ranked = await checking(times({}), { curatorRank: ["baltimorebeat", "baltimoreorg"] }, pair, together);
      const card = ranked.issue.happenings[0]!;
      expect(card).toMatchObject({ title: "Sunday Series at Meander Art Bar — Painting", start: "2026-10-25T14:00", end: "2026-10-25T16:00", dayLabel: "Sun 2p" });
      expect(card.startRank).toEqual({ taken: { source: "baltimorebeat", label: "Baltimore Beat", start: "2026-10-25T14:00" }, over: [{ source: "baltimoreorg", label: "Visit Baltimore", start: "2026-10-25T15:00" }] });
      expect(rankNote(card)!.reason).toBe("Baltimore Beat's 2 PM taken over Visit Baltimore's 3 PM; no own page said");
      expect(unresolved(card)).toBeUndefined();
      expect(ranked.counts.checkFixes).toContain("times-rank 1");
      // Another source's quote does not take it over the order: Visit Baltimore's 3 PM quoted, still 2 PM.
      const quoted = await checking(times({ start: "2026-10-25T15:00", quote: "Sunday, 3:00 PM" }), { curatorRank: ["baltimorebeat", "baltimoreorg"] }, pair, together);
      expect(quoted.issue.happenings[0]!.start).toBe("2026-10-25T14:00");
      expect(quoted.counts.checkFixes).not.toMatch(/\btimes 1\b/);
      // The order the other way: Visit Baltimore's 3 PM and its title, without the venue it names after "at" (run 44).
      const other = await checking(times({}), { curatorRank: ["baltimoreorg", "baltimorebeat"] }, pair, together);
      expect(other.issue.happenings[0]).toMatchObject({ title: "Sunday Series: Painting", start: "2026-10-25T15:00", dayLabel: "Sun 3p" });
      expect(rankNote(other.issue.happenings[0])!.reason).toBe("Visit Baltimore's 3 PM taken over Baltimore Beat's 2 PM; no own page said");
    });

    it("leaves its own page's stated start to win, as before, and the pair as it was with no order given", async () => {
      // Run 32's Meander: its own page's 3pm over Baltimore Beat's 2, whatever the order says.
      const own = await checking(times({ ownStart: "2026-10-25T15:00", ownQuote: "Class starts at 3pm" }), { curatorRank: ["baltimorebeat", "baltimoreorg"], ...ownPage(MEANDER, "Sunday Series at Meander Art Bar", page) }, pair, together);
      const card = own.issue.happenings[0]!;
      expect(card).toMatchObject({ start: "2026-10-25T15:00", dayLabel: "Sun 3p", starts: ["2026-10-25T15:00"] });
      expect(card.startRank).toBeUndefined();
      expect(rankNote(card)).toBeUndefined();
      expect(own.counts.checkFixes).toContain("times-primary 1");
      expect(own.counts.checkFixes).not.toContain("times-rank");
      // No order given: both starts, as collation always gave them.
      const none = await checking(() => ({}), {}, pair, together);
      expect(none.issue.happenings[0]).toMatchObject({ start: "2026-10-25T14:00", dayLabel: "Sun 2p (also 3p)" });
      expect(none.issue.happenings[0]!.startRank).toBeUndefined();
    });
  });

  /** Plan 80b1c83, run 26's Disney Villains and Fireside Collective: what its own page states wins; a curator's never alone. */
  it("takes the start its own page states, keeps a card its own page confirms, and flags one whose own page is silent or disagrees", async () => {
    const market = one([listing({ title: "Night Market", start: "2026-10-24T18:00", venue: "The Yard", sourceText: "Night Market, Saturday at 7:30 pm.", primaryUrls: [{ n: 1, url: "https://yard.test/night-market" }] })]);
    const own = (text: string) => ownPage("https://yard.test/night-market", "Night Market at The Yard", text);
    const times = (over: object) => () => ({ times: { verdict: "wrong", start: null, quote: null, when: "this weekend", ownStart: null, ownQuote: null, disagree: false, reason: "the sources say otherwise", ...over } });
    // Its own page states 7:30: taken.
    const fixed = await checking(times({ ownStart: "2026-10-24T19:30", ownQuote: "opens Saturday at 7:30 pm" }), own("The Night Market opens Saturday at 7:30 pm in the courtyard."), market, ungrouped);
    expect(fixed.card("Night Market")).toMatchObject({ start: "2026-10-24T19:30", dayLabel: "Sat 7:30p" });
    expect(unresolved(fixed.card("Night Market"))).toBeUndefined();
    expect(fixed.counts.checkFixes).toBe("times-primary 1");
    // The check is told which source is its own page.
    expect(fixed.checks[0]!.user).toContain("Source 1 (its own page):");
    // Its own page states the card's start, whatever a curator says (Disney Villains: singing at 8, doors at 7): kept.
    const kept = await checking(times({ start: "2026-10-24T17:00", quote: "Saturday at 5", ownStart: "2026-10-24T18:00", ownQuote: "Saturday at 6 pm" }), own("Doors at 5. The market opens Saturday at 6 pm."), market, ungrouped);
    expect(kept.card("Night Market")!.start).toBe("2026-10-24T18:00");
    expect(unresolved(kept.card("Night Market"))).toBeUndefined();
    expect(kept.counts.checkFixes).toBe("times-primary-kept 1");
    // Its own page and its ticket page disagree (Fireside Collective): flagged, whatever was quoted.
    const split = await checking(times({ ownStart: "2026-10-24T19:30", ownQuote: "opens Saturday at 7:30 pm", disagree: true }), own("The Night Market opens Saturday at 7:30 pm."), market, ungrouped);
    expect(split.card("Night Market")!.start).toBe("2026-10-24T18:00");
    expect(unresolved(split.card("Night Market"))).toEqual({ kind: "check-unresolved", reason: "times: its own page and its ticket page state different starts (the sources say otherwise)", tried: ["check times"] });
    // Not its own page's words, nor this weekend's, nor the time quoted: never taken.
    for (const over of [{ ownStart: "2026-10-24T19:30", ownQuote: "Saturday at 7:30 pm." }, { ownStart: "2026-10-31T19:30", ownQuote: "opens Saturday at 7:30 pm" }, { ownStart: "2026-10-24T20:00", ownQuote: "opens Saturday at 7:30 pm" }]) {
      const refused = await checking(times(over), own("The Night Market opens Saturday at 7:30 pm in the courtyard."), market, ungrouped);
      expect(refused.card("Night Market")!.start, JSON.stringify(over)).toBe("2026-10-24T18:00");
      expect(unresolved(refused.card("Night Market"))!.tried).toEqual(["check times"]);
    }
    // No own page read, so silent: a start the material states, quoted, is taken as before (plan dada1ef).
    const silent = await checking(times({ start: "2026-10-24T19:30", quote: "Saturday at 7:30 pm" }), {}, market, ungrouped);
    expect(silent.card("Night Market")).toMatchObject({ start: "2026-10-24T19:30", dayLabel: "Sat 7:30p" });
    expect(silent.checks[0]!.user).not.toContain("(its own page)");
    expect(unresolved(silent.card("Night Market"))).toBeUndefined();
    expect(silent.counts.checkFixes).toBe("times 1");
    // Its own page read but silent on it: the same.
    const ownSilent = await checking(times({ start: "2026-10-24T19:30", quote: "Saturday at 7:30 pm" }), own("The Night Market, in the courtyard."), market, ungrouped);
    expect(ownSilent.card("Night Market")!.start).toBe("2026-10-24T19:30");
    expect(ownSilent.counts.checkFixes).toBe("times 1");
    // Its own page and its ticket page disagreeing, though neither start is given: never a curator's, flagged.
    const split2 = await checking(times({ start: "2026-10-24T19:30", quote: "Saturday at 7:30 pm", disagree: true }), {}, market, ungrouped);
    expect(split2.card("Night Market")!.start).toBe("2026-10-24T18:00");
    expect(unresolved(split2.card("Night Market"))!.reason).toMatch(/^times: its own page and its ticket page state different starts/);
    // Silent, but the start quoted is no source's: said for the owner, never taken.
    const unquoted = await checking(times({ start: "2026-10-24T19:30", quote: "Saturday at 7:30 pm sharp" }), {}, market, ungrouped);
    expect(unquoted.card("Night Market")!.start).toBe("2026-10-24T18:00");
    expect(unresolved(unquoted.card("Night Market"))).toEqual({ kind: "check-unresolved", reason: "times: the sources say otherwise", tried: ["check times"] });
    // A start said to be its own page's that it does not state, with a curator's quoted: the curator's is said, not taken.
    const claimed = await checking(times({ start: "2026-10-24T19:30", quote: "Saturday at 7:30 pm", ownStart: "2026-10-24T19:30", ownQuote: "Saturday at 7:30 pm" }), own("The Night Market, in the courtyard."), market, ungrouped);
    expect(claimed.card("Night Market")!.start).toBe("2026-10-24T18:00");
    expect(unresolved(claimed.card("Night Market"))!.reason).toBe("times: the sources say otherwise (a source says 2026-10-24T19:30: “Saturday at 7:30 pm”)");
  });

  /** The manager's rulings on run 48: T4Tfest's page under "?aff=…", the Orb of Pondering's moved to another host, left-outs' rows. */
  it("finds an earlier row by its page without tracking parameters, or by a listing of this Friday under its title, and keeps a left-out's row", async () => {
    expect(withoutTracking("https://www.eventbrite.com/e/t4tfest-1?aff=ebdssbdestsearch&utm_source=x")).toBe("https://www.eventbrite.com/e/t4tfest-1");
    expect(withoutTracking("https://club.test/e?id=7&ref=nav")).toBe("https://club.test/e?id=7");
    expect(withoutTracking("https://club.test/e?id=7")).toBe("https://club.test/e?id=7");
    // The strip's dry run (2 November), the three rows the first pattern left, values made up: Eventbrite's utm- spelling,
    // tickethive's Mailchimp mark beside its own date, and Google's ad marks on a state page.
    expect(withoutTracking("https://www.eventbrite.test/e/show-1?utm-campaign=a&utm-content=b&utm-medium=c&utm-term=d&utm-source=e&aff=f")).toBe("https://www.eventbrite.test/e/show-1");
    expect(withoutTracking("https://app.tickethive.test/e/abc?date=2026-11-06&utm_source=a&utm_campaign=b&utm_medium=c&utm_term=d&mc_cid=e")).toBe("https://app.tickethive.test/e/abc?date=2026-11-06");
    expect(withoutTracking("https://elections.state.test/page?gad_source=1&gad_campaignid=2&gbraid=3&gclid=4")).toBe("https://elections.state.test/page");
    // Run 50's instantseats row: Google's linker, _gl, beside the page's own.
    expect(withoutTracking("https://www.seats.test/?fuseaction=home.artist&VenueID=514&_gl=1*x*_ga*y")).toBe("https://www.seats.test/?fuseaction=home.artist&VenueID=514");
    // The rest of the set, each alone; a name that only begins like one stays.
    for (const k of ["dclid", "wbraid", "msclkid", "yclid", "igshid", "mc_eid", "_hsenc", "_hsmi", "mkt_tok", "vero_id", "oly_enc_id", "oly_anon_id", "UTM_Source"]) expect(withoutTracking(`https://club.test/e?id=7&${k}=x`)).toBe("https://club.test/e?id=7");
    for (const k of ["utm", "gad", "reference", "affiliate", "pref", "date", "page", "_glx"]) expect(withoutTracking(`https://club.test/e?id=7&${k}=x`)).toBe(`https://club.test/e?id=7&${k}=x`);
    const store = new Store(join(dir, "registry-48.sqlite"));
    try {
      const row = (over: object) => store.addBmoretgifHappening({ sponsor_host: "x", title: "x", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null, ...over });
      // T4Tfest: its row's page without the tracking parameter its listing now carries; its title grown.
      const t4t = row({ sponsor_host: "eventbrite.com", title: "T4Tfest", primary_url: "https://www.eventbrite.com/e/t4tfest-1" });
      // The Orb: its row on another host, listed this Friday by the same curator under the same title.
      const orb = row({ sponsor_host: "old.test", title: "The Orb of Pondering", primary_url: "https://old.test/orb" });
      store.addBmoretgifListing({ happening_id: orb, friday: WEEKEND.fri, source: "guide", url: "https://guide.test/events", excerpt: null, start: null, end: null, evidence: null });
      // Another source's listing of a row titled the same is not the card's.
      const other = row({ sponsor_host: "elsewhere.test", title: "Second Show" });
      store.addBmoretgifListing({ happening_id: other, friday: WEEKEND.fri, source: "beat", url: "https://beat.test/", excerpt: null, start: null, end: null, evidence: null });
      const listings = one([
        listing({ title: "T4Tfest — A Benefit Show", start: "2026-10-24T19:00", venue: "Hall", primaryUrls: [{ n: 1, url: "https://www.eventbrite.com/e/t4tfest-1?aff=ebdssbdestsearch" }] }),
        listing({ title: "The Orb of Pondering", start: "2026-10-24T20:00", venue: "Hall", primaryUrls: [{ n: 2, url: "https://guide.test/e/orb" }] }),
        listing({ title: "Second Show", start: "2026-10-25T20:00", venue: "Hall", primaryUrls: [{ n: 3, url: "https://guide.test/e/second" }] }),
        // Outside the city: left out, its row kept.
        listing({ title: "Measure for Measure", start: "2026-10-24T19:30", venue: "Folger", primaryUrls: [{ n: 4, url: "https://guide.test/e/measure" }] }),
        // No place found by the lookup, and none given at all: left out unplaced, their rows kept.
        listing({ title: "Lost Gallery Night", start: "2026-10-24T18:00", venue: "Nowhere Hall", primaryUrls: [{ n: 5, url: "https://guide.test/e/lost" }] }),
        listing({ title: "Placeless Night", start: "2026-10-24T21:00", venue: null, address: null, primaryUrls: [{ n: 6, url: "https://guide.test/e/placeless" }] }),
      ]);
      const place = async (name: string) => (name === "Folger" ? { id: null, state: "placed", inCity: false, formatted_address: "201 E Capitol St, Washington, DC", maps_url: null } : name === "Nowhere Hall" ? { state: "unplaced", inCity: false } : { state: "placed", inCity: true, formatted_address: "1 Hall St", maps_url: null });
      const made = await checking(() => ({}), { store, place }, listings, ungrouped);
      const card = (title: string) => made.card(title);
      expect(card("T4Tfest — A Benefit Show")!.registryId).toBe(t4t);
      // Found by its ticket page, stripped; written back with its pages stripped too, for the next make.
      expect(store.bmoretgifHappening(t4t)).toMatchObject({ title: "T4Tfest — A Benefit Show", ticket_url: "https://www.eventbrite.com/e/t4tfest-1" });
      expect(card("The Orb of Pondering")!.registryId).toBe(orb);
      expect(card("Second Show")!.registryId).not.toBe(other);
      const measure = made.issue.excluded!.find((x) => x.title === "Measure for Measure")!;
      expect(measure.reason).toBe("outside-city");
      const kept = [...new Set(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.happening_id))].map((id) => store.bmoretgifHappening(id)!);
      expect(kept.find((h) => h.title === "Measure for Measure")).toMatchObject({ kind: "one-weekend", sponsor_host: "guide.test" });
      expect(made.issue.excluded!.filter((x) => x.reason === "unplaced").map((x) => x.title).sort()).toEqual(["Lost Gallery Night", "Placeless Night"]);
      expect(kept.map((h) => h.title)).toEqual(expect.arrayContaining(["Lost Gallery Night", "Placeless Night"]));
    } finally {
      store.close();
    }
  });

  /** The manager's card on run 46: Danceoween recorded on its curator's page, then given its own by the check, missed its row. */
  it("records a card under the page the check gives it, finding its earlier row there", async () => {
    const show = one([listing({ title: "The Trio", start: "2026-10-24T20:00", venue: "Club", primaryUrls: [{ n: 3, url: "https://guide.test/e/the-trio" }, { n: 2, url: "https://club.test/shows/trio" }] })]);
    for (const picked of [true, false]) {
      const store = new Store(join(dir, `registry-refound-${picked}.sqlite`));
      try {
        const earlier = store.addBmoretgifHappening({ sponsor_host: "club.test", title: "The Trio", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: "https://club.test/shows/trio", ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
        const probe = await checking(() => ({}), {}, show, ungrouped);
        const links = files.readMaterial(WEEKEND.fri, probe.card("The Trio")!.id)!.links;
        const club = () => ({ primary: { verdict: "wrong", link: links.indexOf("https://club.test/shows/trio") + 1, reason: "the club's own page" } });
        const made = await checking(picked ? club : () => ({}), { store }, show, ungrouped);
        const ids = [...new Set(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.happening_id))];
        if (picked) {
          // Its own page, the check's: the row on that page found and written back, its history kept; no row on the guide.
          expect(made.card("The Trio")).toMatchObject({ primaryUrl: "https://club.test/shows/trio", primaryFrom: "check", registryId: earlier });
          expect(ids).toEqual([earlier]);
          expect(store.bmoretgifHappening(earlier)).toMatchObject({ sponsor_host: "club.test", primary_url: "https://club.test/shows/trio", first_seen: "2026-10-16", last_seen: WEEKEND.fri });
          expect(store.bmoretgifHappeningsByHost("guide.test")).toEqual([]);
          expect(made.counts.registryRefound).toBe(1);
        } else {
          // No page of its own: no main link, recorded with none (f77a7c1).
          expect(made.card("The Trio")!.primaryFrom).toBeUndefined();
          expect(store.bmoretgifHappeningsByHost("guide.test")).toHaveLength(0);
          expect(store.bmoretgifHappeningsByHost("")).toHaveLength(1);
          expect(made.counts.registryRefound).toBe(0);
        }
      } finally {
        store.close();
      }
    }
  });

  /**
   * The show over the doors (the manager's rulings 36ba15a, 1754ab2, 0e4bfbe): its own page's words stating a doors time
   * and a show time make the show its start and the doors its doorsAt, said in row 2; a page whose only time is the doors
   * time states the doors, so no disagreement is flagged. The three cards: Nai.nuh / Nola Pierre (Balt Show Place's 6 PM,
   * the Eventbrite poster's "Doors 7:00 PM | Show 7:30 PM"), Gasket at the Ottobar (etix's headline "7:00 PM", its
   * "Doors at 7pm, show at 8pm"), the Afghan Whigs at Baltimore Soundstage ("Doors 6:30 pm // Show 7:30 pm").
   */
  describe("the show over the doors", () => {
    const show = (title: string, start: string, url: string, text: string, verdict: (t: string) => Verdicts = () => ({})) =>
      checking(verdict, ownPage(url, title, text), one([listing({ title, start, venue: "The Hall", address: "1 Main St, Baltimore, MD", primaryUrls: [{ n: 1, url }], sourceText: `${title}. 6PM @ The Hall` })]), ungrouped);

    it("takes the show's time for its start and says the doors in row 2", async () => {
      const nai = await show("Nai.nuh, Nola Pierre", "2026-10-23T18:00", "https://hargrove.test/nai-nuh", "Nai.nuh, Nola Pierre. Friday, October 23 / Doors 7:00 PM | Show 7:30 PM / The Hargrove");
      expect(nai.card("Nai.nuh, Nola Pierre")).toMatchObject({ start: "2026-10-23T19:30", doorsAt: "2026-10-23T19:00", dayLabel: "Fri 7:30p, doors 7p" });
      expect(nai.counts).toMatchObject({ doorsShown: 1, checkFixes: "times-show 1" });
      const whigs = await show("The Afghan Whigs", "2026-10-25T18:30", "https://soundstage.test/afghan-whigs", "The Afghan Whigs. Sunday, October 25. Doors 6:30 pm // Show 7:30 pm");
      expect(whigs.card("The Afghan Whigs")).toMatchObject({ start: "2026-10-25T19:30", doorsAt: "2026-10-25T18:30", dayLabel: "Sun 7:30p, doors 6:30p" });
      expect(unresolved(whigs.card("The Afghan Whigs"))).toBeUndefined();
      // Run 56's Cold Vein: Wax Atlas's "7 doors 8 show" beside its "7:00 pm", the check saying the show starts at 8.
      const doorsTime = () => ({ times: { verdict: "wrong", start: "2026-10-24T20:00", quote: "7 doors 8 show", when: "this weekend", ownStart: "2026-10-24T20:00", ownQuote: "7 doors 8 show", disagree: false, reason: "The listed 7:00 PM is the doors time; the own page states that the show starts at 8." } });
      const vein = await show("Cold Vein, Beast From The East", "2026-10-24T19:00", "https://waxatlas.test/event/cold-vein", "Cold Vein / Beast from the East 24 Oct | $10 - ALL AGES 7:00 pm | HARDCORE AND HEAVY VIBES Cold Vein / Beast from the East | 7 doors 8 show | $10", doorsTime);
      expect(vein.card("Cold Vein, Beast From The East")).toMatchObject({ start: "2026-10-24T20:00", doorsAt: "2026-10-24T19:00", dayLabel: "Sat 8p, doors 7p", starts: ["2026-10-24T20:00"] });
      expect(unresolved(vein.card("Cold Vein, Beast From The East"))).toBeUndefined();
      expect(vein.counts.checkFixes).toBe("times-show 1");
    });

    it("flags no disagreement when a page's only time is the doors another states", async () => {
      const disagree = () => ({ times: { verdict: "wrong", start: "2026-10-24T19:00", quote: "7:00 PM", when: "this weekend", ownStart: "2026-10-24T19:00", ownQuote: "7:00 PM", disagree: true, reason: "the ticket headline says 7:00 PM, the venue's page show 8 PM" } });
      const gasket = await show("Gasket, Ferment, Jealous God", "2026-10-24T19:00", "https://ottobar.test/gasket", "Gasket, Ferment, Jealous God. Saturday, October 24. 7:00 PM. Doors Open: 7:00 PM. Doors at 7pm, show at 8pm.", disagree);
      expect(gasket.card("Gasket, Ferment, Jealous God")).toMatchObject({ start: "2026-10-24T20:00", doorsAt: "2026-10-24T19:00", dayLabel: "Sat 8p, doors 7p" });
      expect(unresolved(gasket.card("Gasket, Ferment, Jealous God"))).toBeUndefined();
    });

    it("leaves two stated show times to the check, and a show time alone takes no doors", async () => {
      const two = await show("Two Sets", "2026-10-23T18:00", "https://club.test/two-sets", "Two Sets. Friday, October 23. Show 7 PM, second show 9:30 PM.");
      expect(two.card("Two Sets")).toMatchObject({ start: "2026-10-23T18:00", dayLabel: "Fri 6p" });
      expect(two.card("Two Sets")!.doorsAt).toBeUndefined();
      const alone = await show("Crazy Apes", "2026-10-23T18:30", "https://zenwest.test/crazy-apes", "Crazy Apes. NOVEMBER 6TH / MUSIC @ 7PM / TICKETS AT THE DOOR");
      expect(alone.card("Crazy Apes")).toMatchObject({ start: "2026-10-23T19:00", dayLabel: "Fri 7p" });
      expect(alone.card("Crazy Apes")!.doorsAt).toBeUndefined();
      expect(alone.counts.doorsShown).toBe(0);
      // A doors time after the show's is no doors of it.
      const late = await show("Late Set", "2026-10-23T18:00", "https://club.test/late-set", "Late Set. Friday, October 23. Show 7 PM; doors 9 PM for the late crowd.");
      expect(late.card("Late Set")).toMatchObject({ start: "2026-10-23T19:00", dayLabel: "Fri 7p" });
      expect(late.card("Late Set")!.doorsAt).toBeUndefined();
    });
  });

  it("takes another of the material's links as the main one, by the primary's rules", async () => {
    const show = one([listing({ title: "The Trio", start: "2026-10-24T20:00", venue: "Club", primaryUrls: [{ n: 1, url: "https://tickets.example.test/e/trio" }, { n: 2, url: "https://club.test/shows/trio" }, { n: 3, url: "https://guide.test/e/the-trio" }] })]);
    const first = await checking(() => ({}), {}, show, ungrouped);
    const links = files.readMaterial(WEEKEND.fri, first.card("The Trio")!.id)!.links;
    const pick = (url: string) => () => ({ primary: { verdict: "wrong", link: links.indexOf(url) + 1, reason: "not its own page" } });
    const own = links.find((l) => l.startsWith("https://club.test"))!;
    const other = links.find((l) => l !== own && l !== first.card("The Trio")!.primaryUrl);
    const fixed = await checking(pick(first.card("The Trio")!.primaryUrl === own ? other! : own), {}, show, ungrouped);
    expect(fixed.card("The Trio")!.primaryFrom).toBe("check");
    expect(fixed.counts.checkFixes).toBe("primary 1");
    // A curator's page, or no number at all, is never taken. Its main link the curator's listing, with no search
    // wired to find its own: the gap said, and nothing claimed as tried that was not (run 14, finding 3).
    for (const link of [links.indexOf("https://guide.test/e/the-trio") + 1, null, 99]) {
      const refused = await checking(() => ({ primary: { verdict: "wrong", link, reason: "a listing" } }), {}, show, ungrouped);
      expect(refused.card("The Trio")!.primaryUrl).toBe(first.card("The Trio")!.primaryUrl);
      expect(unresolved(refused.card("The Trio"))).toBeUndefined();
      expect(refused.card("The Trio")!.flags).toContainEqual({ kind: "no-own-page", reason: "no page of its own was found: it has no main link", tried: ["check primary"] });
    }
  });

  describe("with its pictures shown", () => {
    // Every thumbnail made: the printed picture and its other candidates shown, numbered.
    const showing = () => {
      const base = deps(model);
      return { reencode: (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: Buffer.from("thumb").toString("base64"), width: 512, height: 384 }))) as never };
    };

    it("makes another picture shown the card's, else draws it, and flags the drawing with what was tried", async () => {
      const shown = await checking(() => ({}), showing());
      const opening = shown.checks.find((c) => c.title.startsWith("Opening"))!;
      // The printed one and its two others, never the printed one again among them.
      expect(opening.images).toBe(3);
      expect(opening.user).toContain("Pictures: picture 0 is the one printed; 1 to 2 are others found for it.");
      // Where each came from (run 18).
      expect(opening.user).toContain("  picture 0: from its own page\n  picture 1: from the curator bmoreart\n  picture 2: from the curator fishbowl");
      const before = shown.card("Opening Night at the Gallery")!.image!;
      const another = await checking((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "another event", candidate: 1, reason: "a photo of the room" } } : {}), showing());
      const after = another.card("Opening Night at the Gallery")!.image!;
      expect(after.from).not.toBe("generated");
      expect([after.source, after.from]).not.toEqual([before.source, before.from]);
      expect(another.counts.checkFixes).toBe("picture 1");
      const drawn = await checking((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "another event", candidate: null, reason: "none shows it" } } : {}), showing());
      const card = drawn.card("Opening Night at the Gallery")!;
      expect(card.image!.from).toBe("generated");
      expect(card.flags!.find((f) => f.kind === "picture-drawn")!.tried).toContain("check");
      expect(drawn.counts.checkFixes).toBe("picture-drawn 1");
    });

    it("with pictures later, leaves another as found, or none, for finishPictures, and draws nothing now", async () => {
      const drawings: string[] = [];
      const image = async (call: { prompt: string }) => (drawings.push(call.prompt), { mimeType: "image/png", base64: pngHeader(900, 600).toString("base64") });
      const later = { ...showing(), pictures: "later", image };
      const shown = await checking(() => ({}), later);
      const candidates = shown.card("Opening Night at the Gallery")!.candidates!;
      const another = await checking((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "another event", candidate: 1, reason: "a photo of the room" } } : {}), later);
      const picked = another.card("Opening Night at the Gallery")!.image!;
      expect(candidates.slice(1).map((c) => c.path)).toContain(picked.path);
      const none = await checking((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "another event", candidate: null, reason: "none shows it" } } : {}), later);
      expect(none.card("Opening Night at the Gallery")!.image).toBeNull();
      expect(none.card("Opening Night at the Gallery")!.flags!.find((f) => f.kind === "picture-drawn")!.tried).toContain("check");
      expect(drawings).toEqual([]);
    });

    it("keeps the words of the picture it makes the card's, as the look read them", async () => {
      // The look reads each picture's words from the picture itself.
      const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"redundant"') ? { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 }, text: `words of ${call.images![0]!.base64.slice(0, 12)}` } : model(call));
      await checking(() => ({}), showing(), inputs, ask);
      const before = files.readMaterial(WEEKEND.fri, "2026-10-23-opening-night-at-the-gallery")!.pictureText;
      await checking((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "another event", candidate: 1, reason: "another date's poster" } } : {}), showing(), inputs, ask);
      const after = files.readMaterial(WEEKEND.fri, "2026-10-23-opening-night-at-the-gallery")!.pictureText;
      expect(before).toMatch(/^words of /);
      expect(after).toMatch(/^words of /);
      expect(after).not.toBe(before);
    });

    /** Run 22: 6 of the check's 11 drawings were a venue's, a label's or a trailer's own image, called "generic". */
    it("keeps a real picture called wrong for no reason the rule allows: another event, another date, a placeholder", async () => {
      const generic = await checking((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: null, candidate: null, reason: "a generic venue logo" } } : {}), showing());
      expect(generic.card("Opening Night at the Gallery")!.image!.from).toBe("primary");
      expect(generic.counts).toMatchObject({ checkPicturesKept: 1, checkFixes: "" });
      const placeholder = await checking((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "placeholder", candidate: null, reason: "a platform's stock image" } } : {}), showing());
      expect(placeholder.card("Opening Night at the Gallery")!.image!.from).toBe("generated");
      expect(placeholder.checks[0]!.user).toBeDefined();
    });

    it("leaves the printed picture be when it was not shown", async () => {
      const kept = await checking(() => ({ picture: { verdict: "wrong", candidate: 1, reason: "unseen" } }));
      expect(kept.card("Opening Night at the Gallery")!.image!.from).toBe("primary");
      expect(kept.counts.checkFixes).toBe("");
    });
  });

  it("asks a description again with the check's reason, and keeps it only when that alone checks true", async () => {
    const described: string[] = [];
    const ask: Ask = async (call) => {
      if (JSON.stringify(call.schema).includes('"description":{"type"')) {
        described.push(call.user);
        if (call.user.includes("names no band")) return { description: "Six printmakers open a show of prints." };
        // The first description, from its search: words no source gives.
        if (call.user.includes("Opening Night")) return { description: "A legendary band headlines a show of prints." };
      }
      return model(call);
    };
    const wrongFirst = (later: string) => (t: string, n: number) => (t.startsWith("Opening") ? { description: { verdict: n === 1 ? "wrong" : later, reason: "it names no band" } } : {});
    const fixed = await checking(wrongFirst("ok"), {}, inputs, ask);
    expect(described.some((u) => u.includes("Your last description was not acceptable: it names no band."))).toBe(true);
    // Only what a source states (run 14, ruling D).
    expect(described.some((u) => u.includes("Keep only what a source states: drop each claim that no source, and no citation of a search, backs"))).toBe(true);
    expect(fixed.card("Opening Night at the Gallery")!.blurb).toBe("Six printmakers open a show of prints.");
    // The re-check is one more call of that card, its nearby cards and pictures left out.
    expect(fixed.checks.filter((c) => c.title.startsWith("Opening")).map((c) => c.user.includes("Nearby cards:\nnone"))).toEqual([true, true]);
    expect(fixed.counts).toMatchObject({ checkCalls: 3, checkFixes: "description 1" });
    // Still unsupported (run 24's ruling L2): the blurb from the curators' text alone, and no look needed for it.
    const refused = await checking(wrongFirst("wrong"), {}, inputs, ask);
    // The blurb call's own, written from the curators' text, in place of the search's.
    expect(refused.card("Opening Night at the Gallery")!.blurb).toBe("Six local printmakers open a big new show, with a band to go with it.");
    expect(refused.card("Opening Night at the Gallery")!.blurb).not.toContain("legendary");
    expect(unresolved(refused.card("Opening Night at the Gallery"))).toBeUndefined();
    expect(refused.counts).toMatchObject({ descriptionsFromCurator: 1, checkFixes: "description-curator 1" });
  });

  /** Plan d14be3c: the map link is the street alone, so a description must name the place a title does not. */
  it("asks a description that leaves its place unnamed again, naming it, and flags it when it still does not", async () => {
    const described: string[] = [];
    const ask: Ask = async (call) => {
      if (JSON.stringify(call.schema).includes('"description":{"type"')) {
        described.push(call.user);
        if (call.user.includes("does not name its place")) return { description: "Six printmakers open a show of prints at The Gallery." };
      }
      return model(call);
    };
    // Every description is told to name a place its title does not.
    expect(blurbPrompt("Opening", ["x"], null).system).toContain("When the happening's title does not name its place, the description names it");
    expect(descriptionPrompt("Opening", ["x"], "", 300, true, null).system).toContain("When the happening's title does not name its place, the description names it");
    const firstCall = await checking(() => ({}), {}, inputs, ask);
    expect(firstCall.counts.checkFixes).toBe("");
    const unnamed = (later: boolean) => (t: string, n: number) => (t.startsWith("Opening") ? { place: { verdict: "ok", venue: null, named: n === 1 ? false : later, reason: "the description names no place" } } : {});
    const fixed = await checking(unnamed(true), {}, inputs, ask);
    expect(described.some((u) => u.includes('Your last description was not acceptable: it does not name its place, and neither does the title; name it, as "at The Gallery Twelve".'))).toBe(true);
    expect(fixed.card("Opening Night at the Gallery")!.blurb).toBe("Six printmakers open a show of prints at The Gallery.");
    expect(fixed.counts).toMatchObject({ checkCalls: 3, checkFixes: "description-place 1" });
    expect(unresolved(fixed.card("Opening Night at the Gallery"))).toBeUndefined();
    // Still unnamed on the re-check: the description as it was, and the card flagged for a look; never the curators' blurb.
    const still = await checking(unnamed(false), {}, inputs, ask);
    expect(still.card("Opening Night at the Gallery")!.blurb).toBe(firstCall.card("Opening Night at the Gallery")!.blurb);
    expect(unresolved(still.card("Opening Night at the Gallery"))).toMatchObject({ reason: "description: it does not name its place (The Gallery Twelve)", tried: ["check description"] });
    expect(still.counts).toMatchObject({ descriptionsFromCurator: 0, checkFixes: "" });
  });

  /** Plan 80b1c83: the venue its own page names wins; found outside, left out; said to be outside and never placed, left out. */
  it("takes the venue its own page names, leaves out one found or said outside the city, and flags the rest", async () => {
    const jazz = (venue = "Cafe Rope", address?: string) => one([listing({ title: "Jazz Night", start: "2026-10-24T20:00", venue, ...(address ? { address } : {}), sourceText: "Jazz Night moves to Keystone Korner this week; Towson Theatre next; then Chevy Chase.", primaryUrls: [{ n: 1, url: "https://jazz.test/night" }] })]);
    const own = ownPage("https://jazz.test/night", "Jazz Night", "Jazz Night, this week at Keystone Korner.");
    const looked: string[] = [];
    const place = async (name: string) => {
      looked.push(name);
      if (name === "Keystone Korner") return { state: "placed", inCity: true, formatted_address: "1350 Lancaster St, Baltimore, MD", maps_url: "https://maps.test/kk", lat: 39.28, lon: -76.6 };
      if (name === "Towson Theatre") return { state: "placed", inCity: false, formatted_address: "Towson, MD", maps_url: "https://maps.test/towson" };
      if (name === "Cafe Rope") return { state: "placed", inCity: true, formatted_address: "1 Rope St, Baltimore, MD", maps_url: "https://maps.test/rope", lat: 39.3, lon: -76.62 };
      if (name === "Nowhere Hall") throw new Error("lookup down");
      return { state: "unmatched", inCity: false };
    };
    const verdict = (over: object) => () => ({ place: { verdict: "wrong", venue: null, named: true, ownVenue: null, disagree: false, outside: false, reason: "it moved", ...over } });
    // Its own page names Keystone Korner: looked up, in the city, taken.
    const moved = await checking(verdict({ venue: "Keystone Korner", ownVenue: "Keystone Korner" }), { place, ...own }, jazz(), ungrouped);
    expect(looked).toEqual(["Cafe Rope", "Keystone Korner"]);
    expect(moved.card("Jazz Night")!.place).toEqual({ name: "Keystone Korner", label: "Keystone Korner", address: "1350 Lancaster St, Baltimore, MD", mapsUrl: "https://maps.test/kk", inCity: true });
    expect(moved.counts.checkFixes).toBe("place-primary 1");
    // Its point the place taken's (plan e057b71), never the curator's venue's.
    expect(moved.card("Jazz Night")!.coords).toEqual({ lat: 39.28, lng: -76.6 });
    // A curator's venue in the city, its own page silent on it: looked up and taken, as before (plan dada1ef).
    looked.length = 0;
    const curators = await checking(verdict({ venue: "Keystone Korner" }), { place }, jazz(), ungrouped);
    expect(looked).toEqual(["Cafe Rope", "Keystone Korner"]);
    expect(curators.card("Jazz Night")!.place).toMatchObject({ name: "Keystone Korner", mapsUrl: "https://maps.test/kk", inCity: true });
    expect(unresolved(curators.card("Jazz Night"))).toBeUndefined();
    expect(curators.counts.checkFixes).toBe("place 1");
    // Its own page and its ticket page naming different venues, though neither is given: never a curator's, flagged.
    const split2 = await checking(verdict({ venue: "Keystone Korner", disagree: true }), { place }, jazz(), ungrouped);
    expect(split2.card("Jazz Night")!.place!.name).toBe("Cafe Rope");
    expect(unresolved(split2.card("Jazz Night"))!.reason).toBe("place: its own page and its ticket page name different venues (it moved)");
    // Silent, the venue it names found nowhere: flagged as tried.
    const lost = await checking(verdict({ venue: "Keystone" }), { place }, jazz(), ungrouped);
    expect(lost.card("Jazz Night")!.place!.name).toBe("Cafe Rope");
    expect(unresolved(lost.card("Jazz Night"))).toEqual({ kind: "check-unresolved", reason: "place: it moved", tried: ["check venue lookup"] });
    // Any venue the material names, found outside the city: left out (goal 1).
    const outside = await checking(verdict({ venue: "Towson Theatre" }), { place }, jazz(), ungrouped);
    expect(outside.card("Jazz Night")).toBeUndefined();
    expect(outside.issue.excluded!.find((x) => x.title === "Jazz Night")).toMatchObject({ reason: "outside-city", place: { name: "Towson Theatre", mapsUrl: "https://maps.test/towson" } });
    expect(outside.counts).toMatchObject({ checkFixes: "outside-city 1", outsideCity: 1 });
    // Said to be outside, the lookup failing, and its own place never placed (run 26: "Chevy Chase, MD"): left out.
    const said = await checking(verdict({ venue: "Chevy Chase", outside: true, reason: "it is in Chevy Chase, MD" }), { place }, jazz("Nowhere Hall"), ungrouped);
    expect(said.card("Jazz Night")).toBeUndefined();
    expect(said.issue.excluded!.find((x) => x.title === "Jazz Night")).toMatchObject({ reason: "outside-city", place: { name: "Chevy Chase" } });
    expect(said.counts).toMatchObject({ checkFixes: "outside-city-said 1", outsideCity: 1 });
    // The same, but its own place was placed in the city by its address (a departure point): flagged for the owner.
    const placed = await checking(verdict({ venue: "Chevy Chase", outside: true, reason: "they meet in Parkton" }), { place }, jazz("Cafe Rope", "1 Rope St, Baltimore, MD"), ungrouped);
    expect(placed.card("Jazz Night")!.place!.name).toBe("Cafe Rope");
    expect(unresolved(placed.card("Jazz Night"))).toEqual({ kind: "check-unresolved", reason: "place: they meet in Parkton", tried: ["check venue lookup"] });
    // Placed in the city by its name alone, no source giving an address (the manager's card on run 54: SPILT, a DC
    // gallery, on S High St; Flip the House's "sign up for details" on a sign shop downtown): left out, as the check says.
    const byName = await checking(verdict({ venue: "Chevy Chase", outside: true, reason: "the gallery is in Washington DC" }), { place }, jazz(), ungrouped);
    expect(byName.card("Jazz Night")).toBeUndefined();
    expect(byName.issue.excluded!.find((x) => x.title === "Jazz Night")).toMatchObject({ reason: "outside-city", place: { name: "Chevy Chase" } });
    expect(byName.counts).toMatchObject({ checkFixes: "outside-city-said 1", outsideCity: 1 });
    // Its check's own lookup by that name placing it in the city is no placing either (Willow Street Gallery).
    const lookedUp = await checking(verdict({ venue: "Cafe Rope", outside: true, reason: "the gallery is in Washington DC" }), { place }, jazz(), ungrouped);
    expect(lookedUp.card("Jazz Night")).toBeUndefined();
    expect(lookedUp.counts).toMatchObject({ checkFixes: "outside-city-said 1" });
    // Not said to be outside: a name's placing stands as before.
    expect((await checking(verdict({ venue: "Cafe Rope" }), { place }, jazz(), ungrouped)).card("Jazz Night")!.place!.name).toBe("Cafe Rope");
    // Said to be its own page's, but only a curator names it: never taken.
    const notOwn = await checking(verdict({ venue: "Keystone Korner", ownVenue: "Keystone Korner" }), { place, ...ownPage("https://jazz.test/night", "Jazz Night", "Jazz Night, this week.") }, jazz(), ungrouped);
    expect(notOwn.card("Jazz Night")!.place!.name).toBe("Cafe Rope");
    expect(unresolved(notOwn.card("Jazz Night"))!.tried).toEqual(["check venue lookup"]);
    // Its own page and its ticket page name different venues: flagged, nothing taken.
    const split = await checking(verdict({ venue: "Keystone Korner", ownVenue: "Keystone Korner", disagree: true }), { place, ...own }, jazz(), ungrouped);
    expect(split.card("Jazz Night")!.place!.name).toBe("Cafe Rope");
    expect(unresolved(split.card("Jazz Night"))!.reason).toBe("place: its own page and its ticket page name different venues (it moved)");
    // A venue not the material's own words is never looked up; none given, flagged as checked.
    for (const [v, tried] of [["Blue Note", "check place"], [null, "check place"]] as const) {
      looked.length = 0;
      const refused = await checking(verdict({ venue: v }), { place }, jazz(), ungrouped);
      expect(looked, String(v)).toEqual(["Cafe Rope"]);
      expect(unresolved(refused.card("Jazz Night"))).toEqual({ kind: "check-unresolved", reason: "place: it moved", tried: [tried] });
    }
  });

  /** Run 46's Black Brilliance: placed again by the check at its stated address, outside the city, left out with no address. */
  it("leaves out a card the check places outside the city at its stated address with that address, and counts the disagreement", async () => {
    const fair = one([listing({ title: "Black Brilliance", start: "2026-10-24T12:00", venue: "EventLi", address: "5417 East Dr T2, Arbutus, MD", sourceText: "Black Brilliance at EventLi at The B Gallery, 5417 East Dr T2, Arbutus, MD.", primaryUrls: [{ n: 1, url: "https://fair.test/brilliance" }] })]);
    const place = async (name: string, address: string | null) => {
      if (name === "EventLi") return { state: "placed", inCity: true, formatted_address: "1 Somewhere St, Baltimore, MD", maps_url: "https://maps.test/x" };
      // As placeLookup answers a hit that disagrees with the stated address: the Census's place, no formatted address.
      if (name === "EventLi at The B Gallery" && address === "5417 East Dr T2, Arbutus, MD") return { state: "placed", source: "census", inCity: false, formatted_address: null, maps_url: null, county: "address", disagreed: "4811 Benson Ave, Arbutus, MD, USA" };
      return { state: "unmatched", inCity: false };
    };
    const verdict = () => ({ place: { verdict: "wrong", venue: "EventLi at The B Gallery", named: true, ownVenue: null, disagree: false, outside: false, reason: "it is at The B Gallery" } });
    const made = await checking(verdict, { place }, fair, ungrouped);
    expect(made.card("Black Brilliance")).toBeUndefined();
    expect(made.issue.excluded!.find((x) => x.title === "Black Brilliance")).toMatchObject({ reason: "outside-city", place: { name: "EventLi at The B Gallery", address: "5417 East Dr T2, Arbutus, MD", mapsUrl: null } });
    expect(made.counts).toMatchObject({ outsideCity: 1, placesDisagreed: 1 });
  });

  /** Run 31's Vibez & Karaoke: the listing's venue only in its venue field, the card placed under the charter's name. */
  it("looks up the venue its listing gives, though only its venue field names it", async () => {
    const marina = "Inner Harbor Marina, 400 Key HWY, Baltimore, MD 21230 US";
    const vibez = one([listing({ title: "Vibez & Karaoke Fridays - Public Charter", start: "2026-10-23T20:30", end: "2026-10-23T22:00", venue: marina, address: marina, sourceText: "Vibez & Karaoke Fridays - Public Charter. Sunsets and Karaoke the perfect mix after a long work week.", primaryUrls: [{ n: 1, url: "https://charters.test/vibez" }] })]);
    const looked: string[] = [];
    const place = async (name: string) => {
      looked.push(name);
      if (name === "Vibe & Wave Charters") return { state: "placed", inCity: true, formatted_address: "400 Key Hwy, Baltimore, MD 21230, USA", maps_url: "https://maps.test/charters" };
      if (name === marina) return { state: "placed", inCity: true, formatted_address: "400 Key Hwy, Baltimore, MD 21230, USA", maps_url: "https://maps.test/marina" };
      return { state: "unmatched", inCity: false };
    };
    // The blurb names the charter company for its place, as run 31's did.
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"place"') && !isCheck(call.schema) ? { blurb: "Karaoke on a boat at sunset, from 90s R&B to Yacht Rock.", place: "Vibe & Wave Charters", people: [] } : ungrouped(call));
    const verdict = () => ({ place: { verdict: "wrong", venue: marina, named: true, ownVenue: null, disagree: false, outside: false, reason: "the listing names Inner Harbor Marina; Vibe & Wave Charters is the charter company" } });
    const fixed = await checking(verdict, { place }, vibez, ask);
    expect(looked).toEqual(["Vibe & Wave Charters", marina]);
    expect(fixed.card("Vibez & Karaoke Fridays - Public Charter")!.place).toMatchObject({ name: marina, mapsUrl: "https://maps.test/marina", inCity: true });
    expect(unresolved(fixed.card("Vibez & Karaoke Fridays - Public Charter"))).toBeUndefined();
    expect(fixed.counts.checkFixes).toBe("place 1");
  });

  it("merges a card into a nearby one it repeats only on their evidence, and its registry entry's listings with it", async () => {
    const twice = (day: string): CollateInput[] => [
      { source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [listing({ title: "Fall Jazz Fest", start: "2026-10-24T18:00", venue: "Keystone Korner" })]) },
      { source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "Jazz at Keystone", start: `${day}T18:00`, venue: "Keystone Korner" })]) },
    ];
    const repeats = (t: string) => (t === "Jazz at Keystone" ? { duplicate: { same: "same", of: 1, reason: "the same night at Keystone Korner" } } : {});
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const merged = await checking(repeats, { store }, twice("2026-10-24"), ungrouped);
      expect(merged.issue.happenings.map((h) => [h.title, h.sources])).toEqual([["Fall Jazz Fest", ["guide", "beat"]]]);
      // A merge on evidence is a note, outside "needs a look" (run 21's ruling J).
      expect(merged.card("Fall Jazz Fest")!.notes).toContainEqual({ kind: "merged", reason: "the check joined Jazz at Keystone: the same night at Keystone Korner", tried: [] });
      expect(merged.card("Fall Jazz Fest")!.flags?.map((f) => f.kind) ?? []).not.toContain("merged");
      expect(merged.counts.notesRaised).toBe("merged 1");
      expect(merged.counts).toMatchObject({ checkFixes: "merged 1", happenings: 1 });
      // Its entry is not written; both listings are the card's.
      expect(store.bmoretgifListingsFor(merged.card("Fall Jazz Fest")!.registryId!)).toHaveLength(2);
      expect(new Set(store.bmoretgifListingsOn(WEEKEND.fri).map((l) => l.happening_id))).toEqual(new Set([merged.card("Fall Jazz Fest")!.registryId]));
      // Another day at the same venue is another happening.
      const apart = await checking(repeats, { store }, twice("2026-10-25"), ungrouped);
      expect(apart.issue.happenings.map((h) => h.title)).toEqual(["Fall Jazz Fest", "Jazz at Keystone"]);
      // A claim its dates refute outright is the check's error, not the card's (run 15, ruling F): no flag.
      expect(unresolved(apart.card("Jazz at Keystone"))).toBeUndefined();
      expect(apart.counts.checkClaimsRefuted).toBe(1);
      expect(apart.issue.happenings.every((h) => h.registryId !== undefined && h.registryId !== null)).toBe(true);
    } finally {
      store.close();
    }
  });

  /** Run 14, ruling A: the start as its curators list it is the check's material. */
  it("gives the check each card's start as its curators list it", async () => {
    const market = one([listing({ title: "Night Market", start: "2026-10-24T18:00", venue: "The Yard", sourceText: "The night market, 6pm." })]);
    const run = await checking(() => ({}), {}, market, ungrouped);
    const listed = ["Listed by guide for Saturday, October 24, 2026, 6:00 PM"];
    expect(files.readMaterial(WEEKEND.fri, run.card("Night Market")!.id)!.listed).toEqual(listed);
    expect(run.checks[0]!.user).toContain(listed[0]);
  });

  /** Run 14, ruling B: a card its own material puts on another date, or says has ended or recurs weekly, is left out. */
  describe("a card that is not this weekend's", () => {
    const two = one([
      listing({ title: "Pinktober Karaoke", start: "2026-10-23T19:00", venue: "Hard Rock", sourceText: "Pinktober Karaoke for a Cause! Oct 30, 7pm. Every Thursday we sing." }),
      listing({ title: "Second Show", start: "2026-10-24T20:00", venue: "The Hall", sourceText: "Second Show at the Hall, 8pm." }),
    ]);
    const saying = (when: string, quote: string) => (t: string) => (t.startsWith("Pinktober") ? { times: { verdict: "wrong", start: null, quote, when, reason: "another date" } } : {});

    it("leaves it out with its quote, keeps its registry row, and every later card its own", async () => {
      const store = new Store(join(dir, "registry.sqlite"));
      try {
        const run = await checking(saying("recurs weekly", "Every Thursday we sing"), { store }, two, ungrouped);
        expect(run.issue.happenings.map((h) => h.title)).toEqual(["Second Show"]);
        const out = run.issue.excluded!.find((x) => x.title === "Pinktober Karaoke")!;
        // Listed for Friday, held on Thursdays in its own words (the manager's ruling on run 38's Off the Page).
        expect(out).toMatchObject({ id: "2026-10-23-pinktober-karaoke", reason: "wrong-day", why: "its curators list it for a day it is not held", detail: "listed by guide for a day it is not held: “Every Thursday we sing”" });
        expect(Number.isInteger(out.registryId)).toBe(true);
        // The card after it is still its own happening in the registry, its row and listings its own.
        const second = run.card("Second Show")!;
        expect(second.registryId).not.toBe(out.registryId);
        expect(store.bmoretgifListingsFor(second.registryId!).map((l) => l.excerpt)).toEqual(["Second Show at the Hall, 8pm."]);
        expect(store.bmoretgifListingsFor(out.registryId!).map((l) => l.excerpt)).toEqual(["Pinktober Karaoke for a Cause! Oct 30, 7pm. Every Thursday we sing."]);
        expect(run.counts.checkFixes).toBe("wrong-day 1");
        // The owner's include of it this Friday is honoured: the card stays, said to be over that reason.
        store.addBmoretgifEdit({ happening_id: out.registryId!, friday: WEEKEND.fri, card_key: out.id!, kind: "include", before: {}, after: { excluded: false } });
        const kept = await checking(saying("recurs weekly", "Every Thursday we sing"), { store }, two, ungrouped);
        expect(kept.card("Pinktober Karaoke")).toMatchObject({ overrode: "wrong-day" });
      } finally {
        store.close();
      }
    });

    /** The manager's ruling on run 41's Off the Page: "recurs weekly" with quote null, the poster quoted in the reason. */
    it("asks once more for the quote a times verdict owes, else takes the reason's phrase its own words say", async () => {
      const unquoted = (reason: string, second: object = {}) => (t: string, n: number) =>
        t.startsWith("Pinktober") ? (n === 1 ? { times: { verdict: "wrong", start: null, quote: null, when: "recurs weekly", reason } } : second) : {};
      const quoted = { times: { verdict: "wrong", start: null, quote: "Every Thursday we sing", when: "recurs weekly", reason: "weekly" } };
      // Asked again, it quotes: left out on that quote.
      const asked = await checking(unquoted("weekly", quoted), {}, two, ungrouped);
      expect(asked.checks.filter((c) => c.title === "Pinktober Karaoke").map((c) => c.user.includes('"recurs weekly", with no quote'))).toEqual([false, true]);
      expect(asked.checks.filter((c) => c.title === "Second Show")).toHaveLength(1);
      expect(asked.issue.excluded!.find((x) => x.title === "Pinktober Karaoke")).toMatchObject({ reason: "wrong-day", detail: "listed by guide for a day it is not held: “Every Thursday we sing”" });
      expect(asked.counts).toMatchObject({ checkQuoteAsks: 1, checkCalls: 3, checkRetries: 0 });
      // Kept for the weekend's next make, with its quote (the manager's ruling on run 46).
      expect(files.readVerdicts(WEEKEND.fri)!.verdicts).toMatchObject([{ reason: "wrong-day", quote: "Every Thursday we sing", listings: [{ key: "pinktober karaoke" }] }]);
      // Asked again, it still quotes nothing: the reason's phrase, said in its own words, leaves it out.
      const again = { times: { verdict: "wrong", start: null, quote: null, when: "recurs weekly", reason: "still weekly" } };
      const fromReason = await checking(unquoted("Its page says “Oct 30,” and “Every Thursday we sing.”", again), {}, two, ungrouped);
      expect(fromReason.issue.excluded!.find((x) => x.title === "Pinktober Karaoke")).toMatchObject({ reason: "wrong-day", detail: "listed by guide for a day it is not held: “Every Thursday we sing”" });
      // A second answer that is no answer leaves the first, its reason read the same way.
      const broken = await checking(unquoted("Its page says “Every Thursday we sing”.", { times: { verdict: "maybe" } }), {}, two, ungrouped);
      expect(broken.issue.excluded!.map((x) => x.title)).toContain("Pinktober Karaoke");
      // A phrase its own words do not say is not tried: it stays, flagged.
      const unsaid = await checking(unquoted("A search says “every Thursday at the bar”.", again), {}, two, ungrouped);
      expect(unsaid.card("Pinktober Karaoke")).toBeDefined();
      expect(unresolved(unsaid.card("Pinktober Karaoke"))!.tried).toEqual(["check times"]);
    });

    /** Run 53's Toddler + Me: a Blackbaud ticket page's date picker, its default choice, in the card's own words. */
    it("never takes a start from a ticket page's date picker, nor leaves a card out by it", async () => {
      const toddler = one([listing({ title: "Toddler Cooking Helpers", start: "2026-10-24T10:15", venue: "The Museum", sourceText: "Toddler Cooking Helpers. Selected date Saturday October 24 Selected time 9:00 AM. Selected date Tuesday October 6 Selected time 10:15 AM. Saturday, October 24, 10:15 AM." })]);
      const picker = (when: string, start: string | null, quote: string) => () => ({ times: { verdict: "wrong", start, quote, when, reason: "the page's date" } });
      const thisWeekend = await checking(picker("this weekend", "2026-10-24T09:00", "Selected date Saturday October 24 Selected time 9:00 AM"), {}, toddler, ungrouped);
      expect(thisWeekend.card("Toddler Cooking Helpers")).toMatchObject({ start: "2026-10-24T10:15" });
      expect(thisWeekend.counts).toMatchObject({ checkWidgetDates: 1 });
      expect(thisWeekend.counts.checkFixes).not.toContain("times");
      for (const when of ["another date", "recurs weekly"]) {
        const elsewhere = await checking(picker(when, null, "Selected date Tuesday October 6 Selected time 10:15 AM"), {}, toddler, ungrouped);
        expect(elsewhere.card("Toddler Cooking Helpers"), when).toBeDefined();
        expect(unresolved(elsewhere.card("Toddler Cooking Helpers")), when).toBeUndefined();
        expect(elsewhere.counts.checkWidgetDates).toBe(1);
      }
    });

    /** Run 15: read on Sunday, Saturday's pages said "Event ended"; a page's upcoming dates out-voted its listing. */
    it("keeps one its curators list this weekend whatever date its page names, and one its page says has ended", async () => {
      const other = await checking(saying("another date", "Oct 30"), {}, two, ungrouped);
      expect(other.card("Pinktober Karaoke")).toBeDefined();
      expect(unresolved(other.card("Pinktober Karaoke"))).toEqual({ kind: "check-unresolved", reason: "times: a source names another date (“Oct 30”), but its curators list it this weekend", tried: ["check times"] });
      // Run 53's Toddler + Me: a ticket page's date picker, its stale default choice, states nothing; never flagged.
      const picker = await checking(saying("another date", "Selected date Tuesday October 6 Selected time 10:15 AM – 11:15 AM"), {}, two, ungrouped);
      expect(picker.card("Pinktober Karaoke")).toBeDefined();
      expect(unresolved(picker.card("Pinktober Karaoke"))).toBeUndefined();
      expect(picker.counts.checkWidgetDates).toBe(1);
      expect(other.counts.checkWidgetDates).toBe(0);
      const ended = await checking(saying("ended", "Event ended."), {}, two, ungrouped);
      expect(ended.card("Pinktober Karaoke")).toBeDefined();
      expect(unresolved(ended.card("Pinktober Karaoke"))).toBeUndefined();
      expect(ended.counts.checkEndedSeen).toBe(1);
      // One cancelled is the card's fault: flagged.
      const cancelled = await checking(saying("ended", "Cancelled: rain"), {}, two, ungrouped);
      expect(unresolved(cancelled.card("Pinktober Karaoke"))!.tried).toEqual(["check times"]);
    });
  });

  /** Run 14, finding 1: a time the printed picture shows is material, quoted from its words as the look read them. */
  it("corrects a start from the words its picture shows, and only from those it shows", async () => {
    const reading = (words: string): Ask => async (call) => (JSON.stringify(call.schema).includes('"redundant"') ? { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 }, text: words } : model(call));
    // Its poster, from its own page, is its own page's word (plan 80b1c83).
    const times = (t: string) => (t.startsWith("Opening") ? { times: { verdict: "wrong", start: "2026-10-23T20:00", quote: "FRI OCT 23 8 PM", ownStart: "2026-10-23T20:00", ownQuote: "FRI OCT 23 8 PM", reason: "its poster says 8" } } : {});
    const fixed = await checking(times, {}, inputs, reading("OPENING NIGHT / FRI OCT 23 8 PM / THE GALLERY"));
    expect(fixed.card("Opening Night at the Gallery")!.start).toBe("2026-10-23T20:00");
    expect(files.readMaterial(WEEKEND.fri, "2026-10-23-opening-night-at-the-gallery")!.pictureText).toBe("OPENING NIGHT / FRI OCT 23 8 PM / THE GALLERY");
    expect(fixed.checks.find((c) => c.title.startsWith("Opening"))!.user).toContain("Picture 0's words, as read: OPENING NIGHT / FRI OCT 23 8 PM / THE GALLERY");
    // A venue its picture names is looked up once more.
    const looked: string[] = [];
    const place = async (name: string) => (looked.push(name), { state: "placed", inCity: true, formatted_address: `${name}, Baltimore`, maps_url: `https://maps.test/${looked.length}` });
    const room = await checking((t) => (t.startsWith("Opening") ? { place: { verdict: "wrong", venue: "The Pearl Room", ownVenue: "The Pearl Room", reason: "its poster names the room" } } : {}), { place }, inputs, reading("OPENING NIGHT / THE PEARL ROOM"));
    expect(room.card("Opening Night at the Gallery")!.place!.name).toBe("The Pearl Room");
    expect(looked).toContain("The Pearl Room");
    const unread = await checking(times, {}, inputs, reading(""));
    expect(unread.card("Opening Night at the Gallery")!.start).toBe("2026-10-23T19:00");
    expect(unresolved(unread.card("Opening Night at the Gallery"))!.tried).toEqual(["check times"]);
  });

  /** Runs 28 to 30's Halloween ATP: its poster's "Doors 6 / Show 6:30", no pm, the show's time quoted as its lines or as its own. */
  it("takes the show's time its poster states beside the doors', its minutes bare, quoted as some of its lines", async () => {
    const reading: Ask = async (call) => (JSON.stringify(call.schema).includes('"redundant"') ? { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 }, text: "OPENING NIGHT / 10-23-2026 / Doors 7 / Show 7:30 / THE GALLERY" } : model(call));
    const saying = (times: object) => (t: string) => (t.startsWith("Opening") ? { times: { verdict: "wrong", when: "this weekend", disagree: false, reason: "the poster's show time, not the doors'", ...times } } : {});
    // Run 30's answer: the poster's lines in `quote`, nothing its own; run 28's: its own page's poster, in `ownQuote`.
    for (const times of [{ start: "2026-10-23T19:30", quote: "10-23-2026 / Show 7:30", ownStart: null, ownQuote: null }, { start: "2026-10-23T19:30", quote: "Show 7:30", ownStart: "2026-10-23T19:30", ownQuote: "Show 7:30" }]) {
      const fixed = await checking(saying(times), {}, inputs, reading);
      expect(fixed.card("Opening Night at the Gallery")!.start, times.quote).toBe("2026-10-23T19:30");
      expect(unresolved(fixed.card("Opening Night at the Gallery")), times.quote).toBeUndefined();
    }
    // The doors' hour, bare, is never taken for the show's.
    const doors = await checking(saying({ start: "2026-10-23T19:00", quote: "10-23-2026 / Doors 7", ownStart: null, ownQuote: null }), {}, inputs, reading);
    expect(unresolved(doors.card("Opening Night at the Gallery"))!.tried).toEqual(["check times"]);
  });

  /** Run 14, finding 5: 7 of the 15 pictures its check replaced were our own sketches, drawn again. */
  it("never draws a sketch again, and replaces one only with a real picture shown", async () => {
    // Every thumbnail made: the walk's sketch is shown, as picture 0.
    const base = deps(model);
    const showing = { reencode: (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: a[0].toString("base64"), width: 512, height: 384 }))) as never };
    const baseline = await checking(() => ({}), showing);
    const again = await checking((t) => (t.startsWith("Harbor") ? { picture: { verdict: "wrong", candidate: null, reason: "a generic drawing" } } : {}), showing);
    const walk = again.checks.find((c) => c.title.startsWith("Harbor"))!;
    expect(walk.images).toBe(1);
    expect(walk.user).toContain("Pictures: picture 0 is the one printed.");
    expect(again.counts.sketchesMadeHere).toBe(baseline.counts.sketchesMadeHere);
    expect(again.counts.checkFixes).toBe("");
    expect(unresolved(again.card("Harbor history walk"))).toBeUndefined();
  });

  /** Run 14, finding 3: a curator's listing with no page of its own is a gap the pipeline says, not the card's defect. */
  describe("a curator's listing as its main link", () => {
    const REDIRECT = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x";
    const rodeo = (pictured: boolean) =>
      one([listing({ title: "Fatt Butt Rodeo", start: "2026-10-24T20:00", venue: "Ottobar", sourceText: "Fatt Butt Rodeo. 8PM @ Ottobar", ...(pictured ? { images: [img(1, "https://fishbowl.test/thumb.png")] } : {}) })]);
    const searching = (answer: string, cited = true) => {
      const searches: string[] = [];
      const describe = async (call: { system: string; user: string }) => {
        if (call.system.includes("You find the web page of one happening")) {
          searches.push(call.user);
          return { text: answer, grounded: true, citations: cited ? [{ text: "Fatt Butt Rodeo", title: "club.test", uri: REDIRECT }] : [], sources: [] };
        }
        // Asked again with a check's reason: another description, its own statements backed.
        if (call.user.includes("Your last description was not acceptable")) return { text: "Drag and country, all night.", grounded: true, citations: [{ text: "Drag and country, all night.", title: "again.test", uri: REDIRECT }], sources: [] };
        return { text: "A rodeo of drag and country music.", grounded: true, citations: [{ text: "A rodeo of drag and country music.", title: "rodeo.test", uri: REDIRECT }, { text: "Not on the card at all.", title: "elsewhere.test", uri: REDIRECT }], sources: [] };
      };
      return { searches, describe };
    };
    const reading = (names: boolean) => ({
      read: (async (_r: unknown, profile: string, url: string) => {
        reads.push(`${profile} ${url}`);
        return url === "https://club.test/shows/rodeo" ? { ok: true, finalUrl: url, title: names ? "Fatt Butt Rodeo — Club" : "Club — shows", warnings: [], extracted: { title: names ? "Fatt Butt Rodeo — Club" : "Club — shows", finalUrl: url, text: names ? "Fatt Butt Rodeo. Saturday, October 24. Doors 8." : "Our shows. Saturday, October 24.", links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    });
    const wrong = () => ({ primary: { verdict: "wrong", link: null, reason: "a listings page" } });

    it("says no own page was found when its gathering's search found none, and searches no more", async () => {
      const { searches, describe } = searching("NONE");
      const run = await checking(wrong, { describe, ...reading(true) }, rodeo(false), ungrouped);
      expect(searches).toHaveLength(1);
      expect(searches[0]).toContain("When: Saturday, October 24, 2026, 8:00 PM");
      expect(run.card("Fatt Butt Rodeo")!.flags).toContainEqual({ kind: "no-own-page", reason: "no page of its own was found: it has no main link", tried: ["own-page search", "check primary"] });
      expect(unresolved(run.card("Fatt Butt Rodeo"))).toBeUndefined();
      expect(run.counts.flagsRaised).toContain("no-own-page 1");
    });

    it("searches for its own page when none was sought, and makes a page that names it the main link", async () => {
      const { searches, describe } = searching("https://club.test/shows/rodeo");
      const run = await checking(wrong, { describe, ...reading(true) }, rodeo(true), ungrouped);
      expect(searches).toHaveLength(1);
      expect(run.card("Fatt Butt Rodeo")).toMatchObject({ primaryUrl: "https://club.test/shows/rodeo", primaryFrom: "search" });
      expect(run.card("Fatt Butt Rodeo")!.row1![0]).toMatchObject({ url: "https://club.test/shows/rodeo" });
      expect(run.counts.checkFixes).toBe("description-own 1, primary-searched 1");
      expect(run.counts.descriptionsRewritten).toBe(1);
      expect(files.readMaterial(WEEKEND.fri, run.card("Fatt Butt Rodeo")!.id)).toMatchObject({ own: true });
      expect(run.card("Fatt Butt Rodeo")!.flags?.map((f) => f.kind) ?? []).not.toContain("no-own-page");
      // Titled as the club, others dated under it, at an address naming its act (run 55's VILLAGER): its own.
      const listing = { read: (async (_r: unknown, _p: string, url: string) => (url === "https://club.test/shows/rodeo" ? { ok: true, finalUrl: url, title: "Club — shows", warnings: [], extracted: { title: "Club — shows", finalUrl: url, text: "Fatt Butt Rodeo\nSaturday, October 24\nKaraoke\nSunday, October 25\nTrivia\nThursday, October 29", links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } })) as never };
      const acting = (people: string[]): Ask => async (call) => (call.stage === "blurb" ? { ...((await ungrouped(call)) as object), people } : ungrouped(call));
      expect((await checking(wrong, { describe: searching("https://club.test/shows/rodeo").describe, ...listing }, rodeo(true), acting(["Rodeo"]))).card("Fatt Butt Rodeo")).toMatchObject({ primaryFrom: "search" });
      expect((await checking(wrong, { describe: searching("https://club.test/shows/rodeo").describe, ...listing }, rodeo(true), acting([]))).counts.pictureSearchesRefused).toContain("list 1");
      // A page that does not name it is no page of its own.
      const elsewhere = searching("https://club.test/shows/rodeo");
      const unnamed = await checking(wrong, { describe: elsewhere.describe, ...reading(false) }, rodeo(true), ungrouped);
      expect(unnamed.card("Fatt Butt Rodeo")!.primaryFrom).toBeUndefined();
      expect(unnamed.card("Fatt Butt Rodeo")!.flags).toContainEqual(expect.objectContaining({ kind: "no-own-page", tried: ["own-page search", "check primary"] }));
      expect(unnamed.counts.pictureSearchesRefused).toContain("not-this-happening 1");
    });

    /** Run 15, ruling E: a venue's or organiser's general page as the main link gets the same search. */
    it("searches for the own page of one whose main link is a venue's general page, and keeps that page when none is found", async () => {
      const general = one([listing({ title: "Fatt Butt Rodeo", start: "2026-10-24T20:00", venue: "Ottobar", sourceText: "Fatt Butt Rodeo. 8PM @ Ottobar", images: [img(1, "https://fishbowl.test/thumb.png")], primaryUrls: [{ n: 1, url: "https://club.test/events" }] })]);
      const first = await checking(() => ({}), {}, general, ungrouped);
      expect(first.card("Fatt Butt Rodeo")!.primaryUrl).toBe("https://club.test/events");
      expect(first.card("Fatt Butt Rodeo")!.primaryFrom).not.toBe("curator");
      const found = searching("https://club.test/shows/rodeo");
      const fixed = await checking(wrong, { describe: found.describe, ...reading(true) }, general, ungrouped);
      expect(fixed.card("Fatt Butt Rodeo")).toMatchObject({ primaryUrl: "https://club.test/shows/rodeo", primaryFrom: "search" });
      const none = searching("NONE");
      const kept = await checking(wrong, { describe: none.describe, ...reading(true) }, general, ungrouped);
      expect(kept.card("Fatt Butt Rodeo")!.primaryUrl).toBe("https://club.test/events");
      expect(kept.card("Fatt Butt Rodeo")!.flags).toContainEqual({ kind: "no-own-page", reason: "no page of its own was found: its venue's or organiser's page is its main link", tried: ["own-page search", "check primary"] });
      expect(unresolved(kept.card("Fatt Butt Rodeo"))).toBeUndefined();
    });

    /** The manager's ruling on run 41's Jones Falls charrette: its card's own page was the exhibition's. */
    it("puts an own page its check calls another's back to its sponsor's site, else its own page's site: no page of its own, no flag", async () => {
      const EXHIBIT = "https://museum.test/exhibits/river-2076/";
      const charrette = (links: string[]) => one([listing({ title: "River Design Charrette", start: "2026-10-25T13:00", venue: "The Museum", sourceText: "River Design Charrette, Sunday 1pm.", images: [img(1, "https://fishbowl.test/thumb.png")], primaryUrls: links.map((url, n) => ({ n: n + 1, url })) })]);
      const museum = {
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          return url === EXHIBIT ? { ok: true, finalUrl: url, title: "River 2076 — The Museum", warnings: [], extracted: { title: "River 2076 — The Museum", finalUrl: url, text: "River 2076, an exhibition. Its River Design Charrette is Sunday, October 25, at 1pm.", links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      };
      const first = await checking(() => ({}), museum, charrette([EXHIBIT]), ungrouped);
      expect(first.card("River Design Charrette")).toMatchObject({ primaryUrl: EXHIBIT, primaryFrom: "own" });
      const notIts = () => ({ primary: { verdict: "wrong", link: null, reason: "the exhibition's page, not the charrette's" } });
      // No sponsor's site among its links: its own page's site.
      const back = await checking(notIts, museum, charrette([EXHIBIT]), ungrouped);
      const card = back.card("River Design Charrette")!;
      expect(card).toMatchObject({ primaryUrl: "https://museum.test/", primaryFrom: "sponsor-site" });
      expect(card.row1![0]).toMatchObject({ url: "https://museum.test/", kind: "primary" });
      expect(unresolved(card)).toBeUndefined();
      expect(card.flags).toContainEqual({ kind: "no-own-page", reason: "no page of its own was found: its venue's or organiser's page is its main link", tried: ["check primary"] });
      expect(back.counts.ownPagesRefused).toBe(1);
      // Its sponsor's site among its links: that one.
      const sponsored = await checking(notIts, museum, charrette([EXHIBIT, "https://www.riverfriends.test/"]), ungrouped);
      expect(sponsored.card("River Design Charrette")).toMatchObject({ primaryUrl: "https://www.riverfriends.test/", primaryFrom: "sponsor-site" });
      // Called ok, it keeps its own page.
      expect(first.counts.ownPagesRefused).toBe(0);
    });

    /** The manager's ruling on run 41's Rave to the Grave: the check named the venue's upcoming-events list for its own page. */
    it("takes a venue's list the check names never as its own page; for a card on a platform's page, as its sponsor's site", async () => {
      const TICKETS = "https://www.eventbrite.com/e/rave-to-the-grave-tickets-200";
      const LIST = "https://www.thepoint.test/upcoming-events";
      const rave = one([listing({ title: "Rave to the Grave", start: "2026-10-24T21:30", venue: "The Point", sourceText: "Rave to the Grave, 9:30pm.", images: [img(1, "https://fishbowl.test/thumb.png")], primaryUrls: [{ n: 1, url: TICKETS }, { n: 2, url: LIST }] })]);
      const tickets = {
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          return url === TICKETS ? { ok: true, finalUrl: url, title: "Rave to the Grave Tickets", warnings: [], extracted: { title: "Rave to the Grave Tickets", finalUrl: url, text: "Rave to the Grave. Saturday, October 24, 9:30 PM.", links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      };
      const first = await checking(() => ({}), tickets, rave, ungrouped);
      const id = first.card("Rave to the Grave")!.id;
      expect(first.card("Rave to the Grave")).toMatchObject({ primaryUrl: TICKETS, primaryFrom: "platform" });
      const at = files.readMaterial(WEEKEND.fri, id)!.links.indexOf(LIST) + 1;
      expect(at).toBeGreaterThan(0);
      const naming = () => ({ primary: { verdict: "wrong", link: at, reason: "link is the venue's page for this event" } });
      const run = await checking(naming, tickets, rave, ungrouped);
      const card = run.card("Rave to the Grave")!;
      expect(card).toMatchObject({ primaryUrl: LIST, primaryFrom: "sponsor-site", ticketUrl: TICKETS });
      expect(card.row1!.map((r) => r.url)).toEqual(expect.arrayContaining([LIST, TICKETS]));
      expect(unresolved(card)).toBeUndefined();
      expect(run.counts.checkFixes).toBe("primary-sponsor-list 1");
      // A curator's listing the check would give that list: never its own page; its search runs instead.
      const listed = one([listing({ title: "Rave to the Grave", start: "2026-10-24T21:30", venue: "The Point", sourceText: "Rave to the Grave, 9:30pm.", images: [img(1, "https://fishbowl.test/thumb.png")], primaryUrls: [{ n: 1, url: "https://www.thepoint.test/upcoming-events/" }] })]);
      const curator = await checking(() => ({ primary: { verdict: "wrong", link: 1, reason: "the venue's page" } }), {}, listed, ungrouped);
      expect(curator.card("Rave to the Grave")!.primaryFrom).not.toBe("check");
    });

    /** Run 21's ruling I: a general page however deep, by its last path segment. */
    it("takes a venue's events list however deep as a general page, searched for the event's own", async () => {
      expect(generalPage("https://stdavidsbaltimore.test/music/event-tickets/")).toBe(true);
      expect(generalPage("https://www.powerplantlive.test/events-and-entertainment/events")).toBe(true);
      expect(generalPage("https://club.test/")).toBe(true);
      expect(generalPage("https://club.test/shows/rodeo")).toBe(false);
      expect(generalPage("https://club.test/events/2026/10/24/rodeo")).toBe(false);
      // Run 41's Rave to the Grave: a venue's upcoming events, and the like.
      expect(generalPage("https://www.thepoint.test/upcoming-events")).toBe(true);
      expect(generalPage("https://www.mainstreet.test/calendar-of-events")).toBe(true);
      expect(generalPage("https://club.test/upcoming-events/rodeo")).toBe(false);
      // Run 53's Crazy Apes and Cold Vein: a list by its segment's ending or its "see full", taken by search as their own.
      expect(generalPage("https://zenwest-baltimore.test/baltimore-towson-zen-west-events")).toBe(true);
      expect(generalPage("https://shows.waxatlas.test/see-full-calandar/")).toBe(true);
      for (const list of ["https://club.test/comedy-shows", "https://club.test/full-calendar", "https://club.test/fall-schedule", "https://club.test/see-full-lineup"]) expect(generalPage(list)).toBe(true);
      // A happening's own slug that starts like one is its own: a full moon, all ages.
      for (const own of ["https://club.test/event/full-moon-party", "https://club.test/shows/all-ages-matinee", "https://club.test/events/sprint-for-spat/", "https://club.test/events/eventsy-night", "https://club.test/e/after-the-shows-party"]) expect(generalPage(own)).toBe(false);
      // A list's address whose query names one event is that event's (run 41's BROS Tabletopera, on Neon CRM).
      expect(generalPage("https://rockopera.app.neoncrm.test/nx/portal/neonevents/events?path=%2Fportal%2Fevents%2F58413")).toBe(false);
      expect(generalPage("https://club.test/events?event_id=rodeo-24")).toBe(false);
      expect(generalPage("https://club.test/calendar?eid=abc123")).toBe(false);
      expect(generalPage("https://club.test/events?month=2026-10")).toBe(true);
      expect(generalPage("https://club.test/events?page=2")).toBe(true);
      const deep = one([listing({ title: "Fatt Butt Rodeo", start: "2026-10-24T20:00", venue: "Ottobar", sourceText: "Fatt Butt Rodeo. 8PM @ Ottobar", images: [img(1, "https://fishbowl.test/thumb.png")], primaryUrls: [{ n: 1, url: "https://www.club.test/events-and-entertainment/events" }] })]);
      // Its events list read and naming it: its own page by the primary's rules, though a list.
      const events = "https://www.club.test/events-and-entertainment/events";
      const both = {
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          const text = url === events ? "Events. Fatt Butt Rodeo, Saturday, October 24. Halloween Bingo." : url === "https://club.test/shows/rodeo" ? "Fatt Butt Rodeo. Saturday, October 24. Doors 8." : null;
          return text ? { ok: true, finalUrl: url, title: url === events ? "Events | Club" : "Fatt Butt Rodeo — Club", warnings: [], extracted: { title: url === events ? "Events | Club" : "Fatt Butt Rodeo — Club", finalUrl: url, text, links: [], images: [] } } : { ok: false, error: { code: "not_found", message: "404" } };
        }) as never,
      };
      const first = await checking(() => ({}), both, deep, ungrouped);
      expect(first.card("Fatt Butt Rodeo")).toMatchObject({ primaryUrl: events, primaryFrom: "own" });
      const found = searching("https://club.test/shows/rodeo");
      const fixed = await checking(wrong, { describe: found.describe, ...both }, deep, ungrouped);
      expect(fixed.card("Fatt Butt Rodeo")).toMatchObject({ primaryUrl: "https://club.test/shows/rodeo", primaryFrom: "search" });
      // And the own-page search's answer of one is refused as its own page, kept as a list to read.
      expect(ownPageVerdict({ text: "https://club.test/events-and-entertainment/events" }, new Set())).toEqual({ why: "general", list: "https://club.test/events-and-entertainment/events" });
    });

    /** Run 24's ruling L3: the check is told the sites its description's search read, not what they "backed". */
    it("tells the check where its description's search read", async () => {
      const { describe } = searching("NONE");
      const run = await checking(() => ({}), { describe, ...reading(true) }, rodeo(true), ungrouped);
      const id = run.card("Fatt Butt Rodeo")!.id;
      expect(files.readMaterial(WEEKEND.fri, id)!.searched).toEqual(["rodeo.test", "elsewhere.test"]);
      expect(run.checks[0]!.user).toContain("Its description was written with a search, which read: rodeo.test, elsewhere.test");
      // Asked again and kept: where its own search read, the re-check told so.
      const again = searching("NONE");
      const redone = await checking((_t, n) => ({ description: { verdict: n === 1 ? "wrong" : "ok", reason: "unsupported" } }), { describe: again.describe, ...reading(true) }, rodeo(true), ungrouped);
      expect(redone.card("Fatt Butt Rodeo")!.blurb).toBe("Drag and country, all night.");
      expect(files.readMaterial(WEEKEND.fri, id)!.searched).toEqual(["again.test"]);
      expect(redone.checks[1]!.user).toContain("which read: again.test");
    });

    /** Run 36's Swing Night: a weekly night with no page of its own, its venue's homepage read for its start and place. */
    describe("a weekly night's venue's homepage", () => {
      const HOME = "Baltimore's most unique nightlife. Swing dancing happens ever Monday and Friday: beginner lesson at 8pm, dance at 9pm. mobtown ballroom 30 W North Avenue Baltimore, MD 21201";
      const swing = (over: Partial<Listing> = {}) => one([listing({ title: "Swing Night", start: "2026-10-23T19:00", venue: "Mobtown Ballroom", sourceText: "Swing Night. 7PM, $10 @ Mobtown Ballroom", ...over })]);
      const describing = (blurb: string, site = "mobtownballroom.test") => async (call: { system: string; user: string }) =>
        call.system.includes("You find the web page of one happening") ? { text: "NONE", grounded: true, citations: [], sources: [] } : { text: blurb, grounded: true, citations: [{ text: blurb, title: site, uri: REDIRECT }], sources: [] };
      const WEEKLY_BLURB = "Open dances are held every Monday and Friday, with a beginner lesson at 8 PM.";
      /** The reader: the homepage when it answers; other pages by their address, "paced" a rate limit. */
      const homepage = (answers = true, pages: Record<string, string> = {}) => ({
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          const text = answers && url === "https://mobtownballroom.test/" ? HOME : pages[url];
          if (text === "paced") return { ok: false, error: { code: "rate_limited", message: "slow down" } };
          return text ? { ok: true, finalUrl: url, title: "Mobtown Ballroom", warnings: [], extracted: { title: "Mobtown Ballroom", finalUrl: url, text, links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      });
      const lesson = () => ({ times: { verdict: "wrong", start: null, quote: null, when: "recurs weekly", ownStart: "2026-10-23T20:00", ownQuote: "Swing dancing happens ever Monday and Friday: beginner lesson at 8pm", disagree: false, reason: "the venue's homepage puts the lesson at 8" } });

      it("reads it for the check, its words its own page's for the start, never its main link", async () => {
        const run = await checking(lesson, { describe: describing(WEEKLY_BLURB), ...homepage() }, swing(), ungrouped);
        expect(reads).toContain("anon https://mobtownballroom.test/");
        expect(run.counts.venuePagesRead).toBe(1);
        expect(run.checks[0]!.user).toContain(`Its venue's homepage, https://mobtownballroom.test/, read for this weekly night, which has no page of its own: what it says of the night is its own page's words for its start and place (a lesson its admission includes is its start, never the bar's or the doors' opening):\n${HOME}`);
        expect(run.card("Swing Night")).toMatchObject({ start: "2026-10-23T20:00", dayLabel: "Fri 8p", primaryUrl: null });
        expect(run.card("Swing Night")!.primaryUrl ?? "").not.toContain("mobtownballroom");
        expect(run.counts.checkFixes).toBe("times-primary 1");
        expect(unresolved(run.card("Swing Night"))).toBeUndefined();
        expect(files.readMaterial(WEEKEND.fri, run.card("Swing Night")!.id)!.venuePage).toEqual({ url: "https://mobtownballroom.test/", text: HOME });
      });

      /** The manager's ruling on run 42's Swing Night: no link, so no host; its venue's and its title's history instead. */
      it("judges it standing on the registry's history at its venue or of its title, three weekends or more, never fewer", async () => {
        const asked: string[] = [];
        const ask: Ask = async (call) => {
          if (JSON.stringify(call.schema).includes('"evidence"')) {
            asked.push(call.user);
            return { standing: true, recurs: "weekly", evidence: "history", quote: null, reason: "held every Friday" };
          }
          return ungrouped(call);
        };
        const seen = (weekends: number) => () => ({ history: [{ title: "Swing Night", kind: "one-weekend", firstSeen: "2026-10-09", lastSeen: "2026-10-23", weekends }], hosts: [] });
        // Card u: asked with its start, for its day and time.
        const args: unknown[][] = [];
        const three = await checking(() => ({}), { venueHistory: (...a: unknown[]) => (args.push(a), seen(3)()) }, swing(), ask);
        expect(args[0]!.slice(2)).toEqual(["Swing Night", "2026-10-23T19:00"]);
        expect(three.issue.excluded!.map((x) => [x.title, x.reason, x.detail])).toEqual([["Swing Night", "standing", "held every Friday: “Swing Night [one-weekend, 3 weekends, 2026-10-09 to 2026-10-23]”"]]);
        expect(three.counts).toMatchObject({ standingCalls: 1, standingFromHistory: 1, standingHistoryByVenue: 1 });
        expect(asked[0]).toContain("Its host has listed before: Swing Night [one-weekend, 3 weekends");
        // The same line its host's history gives is shown once, and not counted as the venue's.
        asked.length = 0;
        const line = { title: "Swing Night", kind: "one-weekend", firstSeen: "2026-10-09", lastSeen: "2026-10-23", weekends: 3 };
        const both = await checking(() => ({}), { venueHistory: seen(3), history: () => [line] }, swing({ primaryUrls: [{ n: 1, url: "https://mobtownballroom.test/swing" }] }), ask);
        expect(asked[0]!.split("Swing Night [one-weekend, 3 weekends").length - 1).toBe(1);
        expect(both.counts).toMatchObject({ standingCalls: 1, standingHistoryByVenue: 0 });
        // Two weekends (run 42's registry): not shown, nothing asked; a card as before.
        asked.length = 0;
        const two = await checking(() => ({}), { venueHistory: seen(2) }, swing(), ask);
        expect(two.card("Swing Night")).toBeDefined();
        expect(two.counts).toMatchObject({ standingCalls: 0, standingHistoryByVenue: 0 });
        expect(asked).toEqual([]);
      });

      it("reads its venue's homepage, its site known from the registry, once per make, and leaves it out on its schedule row", async () => {
        const SCHEDULE = "Mobtown Ballroom. Dances all week.\n\nFridays\n\nSwing Night, 7 PM\n\nBlues lessons by appointment.";
        const site = (hosts: string[]) => () => ({ history: [], hosts });
        const nights = one([
          listing({ title: "Swing Night", start: "2026-10-23T19:00", venue: "Mobtown Ballroom", sourceText: "Swing Night. 7PM, $10 @ Mobtown Ballroom" }),
          listing({ title: "Blues Social", start: "2026-10-24T21:00", venue: "Mobtown Ballroom", sourceText: "Blues Social. 9PM @ Mobtown Ballroom" }),
        ]);
        const known = await checking(() => ({}), { venueHistory: site(["baltshowplace.tumblr.test", "mobtownballroom.test"]), ...homepage(false, { "https://mobtownballroom.test/": SCHEDULE }) }, nights, ungrouped);
        expect(reads.filter((r) => r === "anon https://mobtownballroom.test/")).toHaveLength(1);
        expect(known.issue.excluded!.map((x) => [x.title, x.reason, x.detail])).toEqual([["Swing Night", "standing", "its organiser's schedule: “Fridays Swing Night, 7 PM”"]]);
        expect(known.card("Blues Social")).toBeDefined();
        expect(known.counts).toMatchObject({ venuePagesRead: 1, standingFromVenuePage: 1, standingFromSchedule: 1 });
        // Its site not known: nothing read, a card as before.
        reads = [];
        const unknown = await checking(() => ({}), { venueHistory: site(["baltshowplace.tumblr.test"]), ...homepage(false, { "https://mobtownballroom.test/": SCHEDULE }) }, nights, ungrouped);
        expect(reads).not.toContain("anon https://mobtownballroom.test/");
        expect(unknown.card("Swing Night")).toBeDefined();
        expect(unknown.counts).toMatchObject({ venuePagesRead: 0, standingFromVenuePage: 0 });
      });

      it("reads it for a curator's card not said to recur too (run 42's ruling); none for a venue whose site was not found, or a read that failed", async () => {
        const once = await checking(lesson, { describe: describing("A swing dance with a beginner lesson."), ...homepage() }, swing(), ungrouped);
        expect(reads).toContain("anon https://mobtownballroom.test/");
        expect(once.counts.venuePagesRead).toBe(1);
        expect(once.checks[0]!.user).toContain("Its venue's homepage, https://mobtownballroom.test/");
        reads = [];
        const elsewhere = await checking(lesson, { describe: describing(WEEKLY_BLURB, "dancelistings.test"), ...homepage() }, swing(), ungrouped);
        expect(reads.filter((r) => r.includes("dancelistings") || r.includes("mobtownballroom"))).toEqual([]);
        expect(elsewhere.counts.venuePagesRead).toBe(0);
        const failed = await checking(lesson, { describe: describing(WEEKLY_BLURB), ...homepage(false) }, swing(), ungrouped);
        expect(reads).toContain("anon https://mobtownballroom.test/");
        expect(failed.counts.venuePagesRead).toBe(0);
        expect(failed.checks[0]!.user).not.toContain("Its venue's homepage");
        expect(failed.card("Swing Night")!.start).toBe("2026-10-23T19:00");
      });

      it("finds its site by the venue as listed or as placed, or among its links, and reads none with a page of its own or the reader paced", async () => {
        const placing = (place: string): Ask => async (call) => (JSON.stringify(call.schema).includes('"place"') && !isCheck(call.schema) ? { blurb: "Swing dancing.", place, people: [] } : ungrouped(call));
        const placed = await checking(lesson, { describe: describing(WEEKLY_BLURB), ...homepage() }, swing({ venue: "Mobtown Ballroom & Café" }), placing("Mobtown Ballroom"));
        expect(placed.card("Swing Night")!.place!.name).toBe("Mobtown Ballroom");
        expect(placed.counts.venuePagesRead).toBe(1);
        const listed = await checking(lesson, { describe: describing(WEEKLY_BLURB), ...homepage() }, swing(), placing("The Ballroom at Mobtown"));
        expect(listed.card("Swing Night")!.place!.name).toBe("The Ballroom at Mobtown");
        expect(listed.counts.venuePagesRead).toBe(1);
        // Its listing's words say it recurs, its description's not; its venue's site among its links, not its search's.
        const linked = await checking(lesson, { describe: describing("A swing dance with a lesson.", "dancelistings.test"), ...homepage() }, swing({ sourceText: "Swing Night, every Friday. 7PM, $10 @ Mobtown Ballroom", primaryUrls: [{ n: 1, url: "https://www.mobtownballroom.test/calendar" }] }), ungrouped);
        expect(linked.counts.venuePagesRead).toBe(1);
        expect(linked.card("Swing Night")!.start).toBe("2026-10-23T20:00");
        // A page of its own: its own words, no homepage read.
        reads = [];
        const ownUrl = "https://mobtownballroom.test/swing-night";
        const own = await checking(() => ({}), { describe: describing(WEEKLY_BLURB), ...homepage(true, { [ownUrl]: "Swing Night. Friday, October 23, 2026, 8pm. Mobtown Ballroom, 30 W North Avenue, Baltimore." }) }, swing({ primaryUrls: [{ n: 1, url: ownUrl }] }), ungrouped);
        expect(files.readMaterial(WEEKEND.fri, own.card("Swing Night")!.id)!.own).toBe(true);
        expect(reads).not.toContain("anon https://mobtownballroom.test/");
        expect(own.counts.venuePagesRead).toBe(0);
        // The reader paced: nothing more read.
        reads = [];
        const paced = await checking(lesson, { describe: describing(WEEKLY_BLURB), ...homepage(true, { "https://other.test/swing": "paced" }) }, swing({ primaryUrls: [{ n: 1, url: "https://other.test/swing" }] }), ungrouped);
        expect(reads).toEqual(["anon https://other.test/swing"]);
        expect(paced.counts.venuePagesRead).toBe(0);
      });

      it("finds its venue's homepage by the venue's name", () => {
        expect(venueHomepage(["Mobtown Ballroom"], ["mobtownballroom.com"])).toBe("https://mobtownballroom.com/");
        expect(venueHomepage([null, "The Ottobar"], ["eventbrite.com", "www.theottobar.com"])).toBe("https://theottobar.com/");
        expect(venueHomepage(["Ottobar"], ["theottobar.com"])).toBe("https://theottobar.com/");
        expect(venueHomepage(["Meander Art Bar", undefined], [null, "MeanderArtBar.com"])).toBe("https://meanderartbar.com/");
        // Another's site, a subdomain, a page's title rather than a host, or a name too short to be sure of: none.
        expect(venueHomepage(["Mobtown Ballroom"], ["mobtown.com", "events.mobtownballroom.com", "Mobtown Ballroom - Home", "mobtownballroom"])).toBeNull();
        expect(venueHomepage(["Bar"], ["bar.com"])).toBeNull();
        expect(venueHomepage([], ["mobtownballroom.com"])).toBeNull();
      });

      /** Plan 90d8eab: its poster says the card as checked, made again when the check moved its start. */
      it("makes its poster again with the start the check took, and sketches it when that cannot be made", async () => {
        const said: PosterWords[] = [];
        const poster = (again: boolean) => async (words: PosterWords) => (said.push(words), said.length > 1 && !again ? null : { base64: Buffer.from(`poster ${words.when}`).toString("base64"), width: 1000, height: 750 });
        const run = await checking(lesson, { describe: describing(WEEKLY_BLURB), ...homepage(), poster: poster(true) }, swing(), ungrouped);
        expect(said.map((w) => w.when)).toEqual(["Fri 7p", "Fri 8p"]);
        const card = run.card("Swing Night")!;
        expect(card.image).toMatchObject({ from: "generated", source: "poster", width: 1000, height: 750 });
        expect(readFileSync(card.image!.path, "latin1")).toBe("poster Fri 8p");
        expect(run.counts).toMatchObject({ picturesPostered: 1, postersRemade: 1, sketchesMadeHere: 0 });
        expect(card.flags!.map((f) => f.kind)).toContain("picture-poster");
        // Its words unchanged by the check: made once.
        said.length = 0;
        const kept = await checking(() => ({}), { describe: describing(WEEKLY_BLURB), ...homepage(), poster: poster(true) }, swing(), ungrouped);
        expect(said.map((w) => w.when)).toEqual(["Fri 7p"]);
        expect(kept.counts).toMatchObject({ picturesPostered: 1, postersRemade: 0 });
        // Not to be made again: its sketch, never the poster with the start the check refused.
        said.length = 0;
        const sketched = await checking(lesson, { describe: describing(WEEKLY_BLURB), ...homepage(), poster: poster(false) }, swing(), ungrouped);
        expect(said).toHaveLength(2);
        expect(sketched.card("Swing Night")!.image).toMatchObject({ from: "generated", source: "generated" });
        expect(readFileSync(sketched.card("Swing Night")!.image!.path, "latin1")).not.toContain("poster");
        expect(sketched.counts).toMatchObject({ picturesPostered: 0, postersRemade: 0, sketchesMadeHere: 1 });
        expect(sketched.card("Swing Night")!.flags!.map((f) => f.kind)).toEqual(expect.arrayContaining(["picture-drawn"]));
        expect(sketched.card("Swing Night")!.flags!.map((f) => f.kind)).not.toContain("picture-poster");
      });
    });
  });

  /** Plan 90d8eab, the owner's (b): run 36's gigs with no picture to be had take their poster; the rest are drawn. */
  describe("a gig's poster in place of its drawing", () => {
    const RUN_36 = [
      listing({ title: "Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None", start: "2026-10-23T18:00", venue: "Waverly Brewing", sourceText: "Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None. 6PM, $10 @ Waverly Brewing" }),
      listing({ title: "Emo Nite", start: "2026-10-23T21:00", venue: "Ottobar", sourceText: "Emo Nite. 9PM, $18 @ Ottobar" }),
      listing({ title: "Tiny City, Visitor Center, Stopwatch", start: "2026-10-24T19:00", venue: "The Depot", sourceText: "Tiny City, Visitor Center, Stopwatch. 7PM, $15 @ The Depot" }),
      listing({ title: "Halloween Costume & Dance Party", start: "2026-10-24T18:00", venue: "Peabody Heights Brewery", sourceText: "Halloween Costume & Dance Party, Peabody Heights Brewery, 401 E 30th St. Saturday from 6." }),
      listing({ title: "BAROCOCO", start: "2026-10-23T19:30", venue: "Baltimore Theatre Project", sourceText: "BAROCOCO Happenstance Theater. In this collaboratively devised ensemble work, the award-winning company portrays oblivious entitlement on the brink of extinction. Friday, October 23, 7:30pm." }),
      listing({ title: "Heroes vs. Villains Halloween Party", start: "2026-10-24T20:00", venue: "Power Plant Live!", sourceText: "Heroes vs. Villains Halloween Party. Power Plant Live! is transforming into a battlefield of epic proportions for a district-wide takeover." }),
    ];
    /** The blurb's call, by the card: run 36's people and descriptions. */
    const BLURBS: Record<string, { blurb: string; people: string[] }> = {
      "Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None": { blurb: "Grail Vinyl Release at Waverly Brewing, featuring performances by xheartstillbeatingx, Collect My Pages, and As None.", people: ["Grail", "xheartstillbeatingx", "Collect My Pages", "As None"] },
      "Emo Nite": { blurb: "Emo Nite is a party celebrating emo and pop-punk music at Ottobar.", people: [] },
      "Tiny City, Visitor Center, Stopwatch": { blurb: "Tiny City, Visitor Center and Stopwatch play at The Depot.", people: ["Tiny City", "Visitor Center", "Stopwatch"] },
      "Halloween Costume & Dance Party": { blurb: "Bmore Horror presents a Halloween Costume and Dance Party at Peabody Heights Brewery. DJ Nicholai of Metroshock performs.", people: ["DJ Nicholai"] },
      BAROCOCO: { blurb: "BAROCOCO is Happenstance Theater's devised physical comedy. The show navigates the dangerous curves of being politic. A six-person ensemble includes Stephanie Baird and Mark Jaster.", people: ["Stephanie Baird", "Mark Jaster"] },
      "Heroes vs. Villains Halloween Party": { blurb: "The Heroes vs. Villains Halloween Party transforms Power Plant Live! into a battlefield.", people: [] },
    };
    const blurbs: Ask = async (call) => {
      if (isCheck(call.schema) || JSON.stringify(call.schema).includes('"groups"') || !JSON.stringify(call.schema).includes('"people"')) return ungrouped(call);
      const said = BLURBS[/Happening: (.+)/.exec(call.user)![1]!]!;
      return { ...said, place: null };
    };
    const POSTERS = ["Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None", "Emo Nite", "Tiny City, Visitor Center, Stopwatch", "Halloween Costume & Dance Party"];
    const DRAWN = ["BAROCOCO", "Heroes vs. Villains Halloween Party"];
    const posters = (made = true) => {
      const said: PosterWords[] = [];
      return { said, poster: async (words: PosterWords) => (said.push(words), made ? { base64: Buffer.from(`poster ${words.title}`).toString("base64"), width: 1000, height: 750 } : null) };
    };
    const kinds = (h: { flags?: { kind: string }[] } | undefined) => (h?.flags ?? []).map((f) => f.kind);

    it("gives run 36's Tiny City, Grail Vinyl Release, Emo Nite and its DJ's dance party their poster, and draws BAROCOCO and Heroes vs. Villains", async () => {
      const { said, poster } = posters();
      const run = await checking(() => ({}), { poster }, one(RUN_36), blurbs);
      expect(said.map((w) => w.title).sort()).toEqual([...POSTERS].sort());
      expect(said.find((w) => w.title === "Tiny City, Visitor Center, Stopwatch")).toEqual({ title: "Tiny City, Visitor Center, Stopwatch", acts: [], venue: "The Depot", when: "Sat 7p" });
      expect(said.find((w) => w.title === "Emo Nite")).toEqual({ title: "Emo Nite", acts: [], venue: "Ottobar", when: "Fri 9p" });
      // Its people its acts, the blurb saying they play: under its title.
      expect(said.find((w) => w.title === "Halloween Costume & Dance Party")).toEqual({ title: "Halloween Costume & Dance Party", acts: ["DJ Nicholai"], venue: "Peabody Heights Brewery", when: "Sat 6p" });
      for (const title of POSTERS) {
        const card = run.card(title)!;
        expect(card.image, title).toMatchObject({ from: "generated", source: "poster", width: 1000, height: 750 });
        expect(readFileSync(card.image!.path, "latin1")).toBe(`poster ${title}`);
        // A pipeline gap, said apart from a drawing, with what was tried.
        expect(card.flags).toContainEqual(expect.objectContaining({ kind: "picture-poster", reason: "no picture of it was to be had" }));
        expect(kinds(card)).not.toContain("picture-drawn");
      }
      for (const title of DRAWN) {
        expect(run.card(title)!.image, title).toMatchObject({ from: "generated", source: "generated" });
        expect(kinds(run.card(title))).toContain("picture-drawn");
        expect(kinds(run.card(title))).not.toContain("picture-poster");
      }
      expect(run.counts).toMatchObject({ picturesPostered: 4, postersRemade: 0, sketchesMadeHere: 2 });
      expect(run.counts.flagsRaised).toContain("picture-poster 4");
      expect(run.counts.flagsRaised).toContain("picture-drawn 2");
      // Decided a gig once, its acts kept with its material, for a poster made later or again; none for one drawn.
      expect(files.readMaterial(WEEKEND.fri, run.card("Tiny City, Visitor Center, Stopwatch")!.id)!.poster).toEqual({ acts: [] });
      expect(files.readMaterial(WEEKEND.fri, run.card("BAROCOCO")!.id)!.poster).toBeUndefined();
    });

    it("makes a gig's poster in place of a picture the check calls a placeholder, with pictures now or later", async () => {
      const base = deps(model);
      const shown = { reencode: (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: Buffer.from("thumb").toString("base64"), width: 512, height: 384 }))) as never };
      const emo = one([listing({ title: "Emo Nite", start: "2026-10-23T21:00", venue: "Ottobar", sourceText: "Emo Nite. 9PM, $18 @ Ottobar", images: [img(1, "https://fishbowl.test/thumb.png")] })]);
      const placeholder = () => ({ picture: { verdict: "wrong", why: "placeholder", candidate: null, reason: "a platform's stock image" } });
      const { said, poster } = posters();
      const now = await checking(placeholder, { ...shown, poster }, emo, ungrouped);
      expect(now.card("Emo Nite")!.image).toMatchObject({ from: "generated", source: "poster" });
      expect(said.map((w) => w.title)).toEqual(["Emo Nite"]);
      expect(now.counts).toMatchObject({ checkFixes: "picture-poster 1", picturesPostered: 1, sketchesMadeHere: 0 });
      expect(now.card("Emo Nite")!.flags!.find((f) => f.kind === "picture-poster")!.tried).toContain("check");
      // Later: none now, flagged and tallied as the poster it will be.
      const later = await checking(placeholder, { ...shown, poster, pictures: "later" }, emo, ungrouped);
      expect(later.card("Emo Nite")!.image).toBeNull();
      expect(later.counts.checkFixes).toBe("picture-poster 1");
      expect(later.card("Emo Nite")!.flags!.find((f) => f.kind === "picture-poster")!.tried).toContain("check");
      expect(said).toHaveLength(1);
      // A logo alone (run 38's Ottobar "since 1997"), called so by the check, is replaced as a placeholder is.
      const logo = await checking(() => ({ picture: { verdict: "wrong", why: "logo", candidate: null, reason: "the venue's since-1997 logo, nothing of the night" } }), { ...shown, poster }, emo, ungrouped);
      expect(logo.card("Emo Nite")!.image).toMatchObject({ from: "generated", source: "poster" });
      expect(logo.counts).toMatchObject({ checkFixes: "picture-poster 1" });
    });

    it("sketches a gig whose poster cannot be made, and one with no Chrome to make it on", async () => {
      const { said, poster } = posters(false);
      const failed = await checking(() => ({}), { poster }, one(RUN_36), blurbs);
      expect(said).toHaveLength(4);
      for (const title of [...POSTERS, ...DRAWN]) {
        expect(failed.card(title)!.image, title).toMatchObject({ source: "generated" });
        expect(kinds(failed.card(title))).toContain("picture-drawn");
      }
      expect(failed.counts).toMatchObject({ picturesPostered: 0, sketchesMadeHere: 6 });
      // No poster given and no Chrome running for the registry's anon profile: drawn as before.
      const unwired = await checking(() => ({}), {}, one(RUN_36), blurbs);
      expect(unwired.counts).toMatchObject({ picturesPostered: 0, sketchesMadeHere: 6 });
    });

    it("makes a gig's poster when its pictures are finished, its flag said as what was made", async () => {
      const { said, poster } = posters();
      const tolerant = deps(blurbs).reencode;
      await collate({ ...deps(blurbs), pictures: "later" }, WEEKEND, one(RUN_36));
      // Collated: no picture yet, each flagged as what it will be.
      const collated = files.readCollated(WEEKEND.fri)!;
      for (const title of POSTERS) expect(kinds(collated.happenings.find((h) => h.title === title)), title).toEqual(expect.arrayContaining(["picture-poster"]));
      for (const title of DRAWN) expect(kinds(collated.happenings.find((h) => h.title === title)), title).toContain("picture-drawn");
      const finished = (await finishPictures({ files, reencode: tolerant, ask: blurbs, poster }, WEEKEND.fri))!;
      expect(said.map((w) => w.title).sort()).toEqual([...POSTERS].sort());
      // Its acts as decided, kept with its material.
      expect(said.find((w) => w.title.startsWith("Grail"))).toMatchObject({ acts: [], venue: "Waverly Brewing", when: "Fri 6p" });
      expect(said.find((w) => w.title.startsWith("Halloween"))).toMatchObject({ acts: ["DJ Nicholai"], when: "Sat 6p" });
      const card = (title: string) => finished.issue.happenings.find((h) => h.title === title)!;
      for (const title of POSTERS) {
        expect(card(title).image, title).toMatchObject({ from: "generated", source: "poster" });
        expect(kinds(card(title)).filter((k) => k.startsWith("picture-"))).toEqual(["picture-poster"]);
      }
      for (const title of DRAWN) expect(card(title).image, title).toMatchObject({ source: "generated" });
      expect(finished.counts).toMatchObject({ picturesPostered: 4, sketchesMadeHere: 2 });
    });

    it("sketches a gig when its pictures are finished with no poster to be made, its flag a drawing's", async () => {
      await collate({ ...deps(blurbs), pictures: "later" }, WEEKEND, one(RUN_36));
      const finished = (await finishPictures({ files, reencode: deps(blurbs).reencode, ask: blurbs }, WEEKEND.fri))!;
      for (const title of [...POSTERS, ...DRAWN]) {
        const card = finished.issue.happenings.find((h) => h.title === title)!;
        expect(card.image, title).toMatchObject({ source: "generated" });
        expect(kinds(card).filter((k) => k.startsWith("picture-")), title).toEqual(["picture-drawn"]);
      }
      expect(finished.counts).toMatchObject({ picturesPostered: 0, sketchesMadeHere: 6 });
    });
  });

  /** Run 15, ruling F: two cards one happening when one venue's name is inside the other's at the same hour. */
  it("merges two cards whose venue's name is one inside the other's, at the same hour; flags only a claim the dates allow", async () => {
    const pair = (second: Partial<Listing>): CollateInput[] => [
      { source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [listing({ title: "Clay & Play With Common Tone", start: "2026-10-23T17:00", venue: "Peabody Heights Brewery", primaryUrls: [{ n: 1, url: "https://brewery.test/events/clay" }] })]) },
      { source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "Common Tone Music & Crafting", start: "2026-10-23T17:00", venue: "Peabody Heights", ...second })]) },
    ];
    const claims = (t: string) => (t.startsWith("Common Tone") ? { duplicate: { same: "same", of: 1, reason: "the same night at Peabody Heights" } } : {});
    const merged = await checking(claims, {}, pair({}), ungrouped);
    expect(merged.issue.happenings.map((h) => h.title)).toEqual(["Clay & Play With Common Tone"]);
    expect(merged.counts.checkFixes).toBe("merged 1");
    // Two hours apart: refuted outright, no flag.
    const later = await checking(claims, {}, pair({ start: "2026-10-23T19:00" }), ungrouped);
    expect(later.issue.happenings).toHaveLength(2);
    expect(unresolved(later.card("Common Tone Music & Crafting"))).toBeUndefined();
    expect(later.counts.checkClaimsRefuted).toBe(1);
    // The same hour, another venue and no link shared: not refuted, not shown, flagged for the owner.
    const elsewhere = await checking(claims, {}, pair({ venue: "Red Emma's" }), ungrouped);
    expect(elsewhere.issue.happenings).toHaveLength(2);
    expect(unresolved(elsewhere.card("Common Tone Music & Crafting"))).toEqual({ kind: "check-unresolved", reason: "duplicate: the same night at Peabody Heights", tried: ["check duplicate"] });
    // Their one curator's page shared, at the same hour in two places: no evidence (run 15: Panda Den).
    const curated: CollateInput[] = [
      { source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [listing({ title: "Common Tone Night", start: "2026-10-23T17:00", venue: "Ottobar" }), listing({ title: "Common Tone Music & Crafting", start: "2026-10-23T17:00", venue: "Red Emma's" })]) },
    ];
    const shared = await checking(claims, {}, curated, ungrouped);
    expect(shared.issue.happenings.map((h) => h.primaryUrl)).toEqual([null, null]);
    expect(unresolved(shared.card("Common Tone Music & Crafting"))!.tried).toEqual(["check duplicate"]);
    // "distinct" with a number is no claim at all.
    const distinct = await checking((t) => (t.startsWith("Common Tone") ? { duplicate: { same: "distinct", of: 1, reason: "the events are distinct" } } : {}), {}, pair({ venue: "Red Emma's" }), ungrouped);
    expect(unresolved(distinct.card("Common Tone Music & Crafting"))).toBeUndefined();
    expect(distinct.counts.checkClaimsRefuted).toBe(0);
  });

  it("flags a card it could not check, and counts the tokens of the call wired to say them", async () => {
    const unanswered = await checking(() => ({ times: undefined }) as never);
    expect(unanswered.counts).toMatchObject({ checkCalls: 2, checkUnanswered: 2 });
    expect(unresolved(unanswered.card("Harbor history walk"))).toEqual({ kind: "check-unresolved", reason: "the check could not be made: its answer was not one", tried: ["check"] });
    const calls: string[] = [];
    // Run 22: one call threw and nothing said why. Asked once more; a second throw is said in its flag.
    let thrown = 0;
    const flaky = async (call: { user: string }) => {
      if (call.user.includes("The card: Harbor") && thrown++ < 2) throw new Error("Gemini 503: overloaded");
      return { json: CHECKED_OK, usage: { promptTokens: 1, outputTokens: 1 } };
    };
    const twice = await checking(() => ({}), { check: flaky });
    expect(twice.counts).toMatchObject({ checkRetries: 1, checkUnanswered: 1 });
    expect(unresolved(twice.card("Harbor history walk"))).toEqual({ kind: "check-unresolved", reason: "the check could not be made: Gemini 503: overloaded", tried: ["check"] });
    thrown = 1;
    const once = await checking(() => ({}), { check: flaky });
    expect(once.counts).toMatchObject({ checkRetries: 1, checkUnanswered: 0 });
    expect(unresolved(once.card("Harbor history walk"))).toBeUndefined();
    const check = async (call: { user: string }) => (calls.push(call.user), { json: CHECKED_OK, usage: { promptTokens: 100, outputTokens: 20, thinkingTokens: 300 } });
    const wired = await checking(() => ({}), { check });
    // The check's own call, not the ask.
    expect(wired.checks).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(wired.counts).toMatchObject({ checkCalls: 2, checkPromptTokens: 200, checkOutputTokens: 40, checkThinkingTokens: 600 });
  });

  it("raises each flag only once every attempt is spent", async () => {
    // The walk's sketch is flagged, every picture to be had sought; with pictures later too, its drawing left for
    // finishPictures. A card with a picture found is not.
    for (const pictures of ["now", "later"]) {
      const { issue } = await checking(() => ({}), { pictures });
      expect(issue.happenings.map((h) => [h.title, h.flags?.some((f) => f.kind === "picture-drawn") ?? false]), pictures).toEqual([["Opening Night at the Gallery", false], ["Harbor history walk", true]]);
    }
    // A place looked up is not unchecked; one whose lookup failed is, with the lookup tried.
    const placed = async () => ({ state: "placed", inCity: true, formatted_address: "x", maps_url: "https://maps.test/x" });
    expect((await checking(() => ({}), { place: placed })).issue.happenings.flatMap((h) => h.flags ?? []).map((f) => f.kind)).not.toContain("place-unchecked");
    const failing = await checking(() => ({}), { place: async () => Promise.reject(new Error("down")) });
    expect(failing.card("Harbor history walk")!.flags).toContainEqual({ kind: "place-unchecked", reason: "its place's lookup gave no answer", tried: ["lookup"] });
    // A festival's parts joined to its whole are flagged merged.
    const fest = one([
      listing({ title: "Harvest Fest", start: "2026-10-24T11:00", end: "2026-10-25", venue: "Patterson Park", oneWeekend: true }),
      listing({ title: "Harvest Fest: the pie contest", start: "2026-10-24T14:00", venue: "Patterson Park" }),
    ]);
    const grouping: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [{ ids: ["guide:0", "guide:1"], whole: "guide:0", reason: "the festival and a part" }], standing: [] } : model(call));
    const whole = await checking(() => ({}), {}, fest, grouping);
    expect(whole.issue.happenings.flatMap((h) => h.notes ?? []).map((f) => f.kind)).toContain("merged");
    expect(whole.issue.happenings.flatMap((h) => h.flags ?? []).map((f) => f.kind)).not.toContain("merged");
  });

  it("flags a description edited from other material, and an edit left unapplied, when the edits are replayed", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await collate({ ...deps(model), store }, WEEKEND, inputs);
      const opening = first.issue.happenings.find((h) => h.title.startsWith("Opening"))!;
      const walk = first.issue.happenings.find((h) => h.title.startsWith("Harbor"))!;
      store.addBmoretgifEdit({ happening_id: opening.registryId!, friday: WEEKEND.fri, card_key: opening.id, kind: "prompt", prompt: "shorter", material_hash: "other material", before: { blurb: opening.blurb }, after: { blurb: "Prints by six." } });
      store.addBmoretgifEdit({ happening_id: walk.registryId!, friday: WEEKEND.fri, card_key: walk.id, kind: "section", control: { section: "elsewhere" }, before: {}, after: { section: "elsewhere" } });
      const again = await collate({ ...deps(model), store }, WEEKEND, inputs);
      const by = (title: string) => again.issue.happenings.find((h) => h.title.startsWith(title))!.flags!;
      expect(by("Opening")).toContainEqual({ kind: "source-changed", reason: "a description edit was made from other material than the card's now", tried: [] });
      expect(by("Harbor")).toContainEqual({ kind: "conflict", reason: 'section: "elsewhere" is not a section', tried: [] });
      expect(again.counts.flagsRaised).toMatch(/source-changed 1.*conflict 1|conflict 1.*source-changed 1/);
      // The collated issue raises neither: they are the edits'.
      expect(files.readCollated(WEEKEND.fri)!.happenings.flatMap((h) => h.flags ?? []).map((f) => f.kind)).not.toContain("source-changed");
      // And the route's rewrite raises them the same.
      expect(rewriteIssue(files, WEEKEND.fri, store.bmoretgifEditsOn(WEEKEND.fri))!.issue.happenings.flatMap((h) => h.flags ?? []).map((f) => f.kind)).toEqual(expect.arrayContaining(["source-changed", "conflict"]));
    } finally {
      store.close();
    }
  });
});

/** Ruled 86e2dec: finishPictures asks the check's picture question again of each card whose picture it changed. */
describe("the check, again, when the pictures are finished", () => {
  const CROPPED = { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 0.8 } };
  /** An issue made with pictures later, then finished with the look cropping and the check answering by card. */
  const finishing = async (verdicts: (title: string) => Partial<Record<keyof typeof CHECKED_OK, unknown>>, over: object = {}, collating: Ask = model) => {
    const base = deps(model);
    // Every picture re-encodes, its thumbnails too, each its own bytes.
    const reencode = (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: a[0].toString("base64"), width: 1000, height: 750 }))) as never;
    await collate({ ...base, ask: collating, reencode, pictures: "later" }, WEEKEND, inputs);
    const checks: { title: string; user: string; images: number; shown: string[] }[] = [];
    const ask: Ask = async (call) => {
      if (isCheck(call.schema)) {
        const title = /The card: (.+)/.exec(call.user)![1]!;
        checks.push({ title, user: call.user, images: call.images?.length ?? 0, shown: (call.images ?? []).map((i) => i.base64) });
        return { ...CHECKED_OK, ...verdicts(title) };
      }
      if (JSON.stringify(call.schema).includes('"redundant"')) return CROPPED;
      return model(call);
    };
    const finished = (await finishPictures({ files, reencode, ask, ...over }, WEEKEND.fri))!;
    return { ...finished, checks, card: (title: string) => finished.issue.happenings.find((h) => h.title === title)! };
  };

  it("checks each picture it changed, the printed one never shown again as another, and none it left as found", async () => {
    const { checks, counts } = await finishing(() => ({}));
    // The opening, cropped, with its two other candidates; the walk, drawn, with none.
    expect(checks.map((c) => [c.title, c.images])).toEqual([["Opening Night at the Gallery", 3], ["Harbor history walk", 1]]);
    expect(checks[0]!.user).toContain("Pictures: picture 0 is the one printed; 1 to 2 are others found for it.");
    expect(counts).toMatchObject({ checkCalls: 2, checkFixes: "" });
    // A picture kept whole is the one already checked: not asked again.
    const whole = await finishing(() => ({}), { ask: async (call: Parameters<Ask>[0]) => (JSON.stringify(call.schema).includes('"redundant"') ? { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 } } : model(call)) });
    expect(whole.counts.checkCalls).toBe(1);
  });

  it("never shows as another the candidate collation's check made the card's", async () => {
    // Collation's check, pictures later, takes the opening's second candidate as found.
    const collating: Ask = async (call) => (isCheck(call.schema) && call.user.includes("The card: Opening") ? { ...CHECKED_OK, picture: { verdict: "wrong", why: "another event", candidate: 1, reason: "the room" } } : model(call));
    const { checks } = await finishing(() => ({}), {}, collating);
    const material = files.readMaterial(WEEKEND.fri, "2026-10-23-opening-night-at-the-gallery")!;
    expect(material.printed).toBe(1);
    const printedThumb = readFileSync(material.candidates[1]!.path).toString("base64");
    const opening = checks.find((c) => c.title.startsWith("Opening"))!;
    expect(opening.images).toBe(3);
    expect(opening.shown.slice(1)).not.toContain(printedThumb);
    expect(opening.shown.slice(1)).toContain(readFileSync(material.candidates[0]!.path).toString("base64"));
  });

  it("makes another candidate the card's, else draws it, and never judges a drawing", async () => {
    const another = await finishing((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "another event", candidate: 1, reason: "the room, not the show" } } : {}));
    expect(another.card("Opening Night at the Gallery").image).toMatchObject({ from: "secondary" });
    expect(another.counts.checkFixes).toBe("picture 1");
    // Called wrong for no reason the rule allows: kept as finished (run 22).
    const generic = await finishing((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: null, candidate: null, reason: "generic" } } : {}));
    expect(generic.card("Opening Night at the Gallery").image!.from).toBe("primary");
    expect(generic.counts).toMatchObject({ checkPicturesKept: 1, checkFixes: "" });
    const drawn = await finishing((t) => (t.startsWith("Opening") ? { picture: { verdict: "wrong", why: "another event", candidate: null, reason: "none shows it" } } : {}));
    const opening = drawn.card("Opening Night at the Gallery");
    expect(opening.image!.from).toBe("generated");
    expect(opening.flags).toContainEqual({ kind: "picture-drawn", reason: "no picture of it was to be had", tried: ["check"] });
    expect(drawn.counts).toMatchObject({ checkFixes: "picture-drawn 1" });
    // The walk's drawing called wrong, with no real picture to give it: never drawn again, nor flagged (run 14, finding 5).
    const drawings: string[] = [];
    const image = async (call: { prompt: string }) => (drawings.push(call.prompt), { mimeType: "image/png", base64: pngHeader(900, 600).toString("base64"), usage: { promptTokens: 1, outputTokens: 1 } });
    const unfixed = await finishing((t) => (t.startsWith("Harbor") ? { picture: { verdict: "wrong", candidate: null, reason: "a drawing of a ship, not a walk" } } : {}), { image });
    const walk = unfixed.card("Harbor history walk");
    expect(walk.image!.from).toBe("generated");
    expect(drawings).toHaveLength(1);
    expect(walk.flags!.map((f) => f.kind)).not.toContain("check-unresolved");
    // Its collation flag stays, once.
    expect(walk.flags!.filter((f) => f.kind === "picture-drawn")).toHaveLength(1);
    // The check was asked of it as a sketch.
    expect(unfixed.checks.find((c) => c.title.startsWith("Harbor"))!.user).toContain("Pictures: picture 0 is the one printed.");
  });

  it("flags a card it could not check, and counts the tokens of the call wired to say them", async () => {
    const unanswered = await finishing(() => ({ picture: undefined }) as never);
    expect(unanswered.counts).toMatchObject({ checkCalls: 2, checkUnanswered: 2 });
    expect(unanswered.card("Opening Night at the Gallery").flags).toContainEqual({ kind: "check-unresolved", reason: "the check of its finished picture could not be made", tried: ["check"] });
    const check = async () => ({ json: CHECKED_OK, usage: { promptTokens: 50, outputTokens: 5, thinkingTokens: 70 } });
    const wired = await finishing(() => ({}), { check });
    expect(wired.checks).toEqual([]);
    expect(wired.counts).toMatchObject({ checkCalls: 2, checkPromptTokens: 100, checkOutputTokens: 10, checkThinkingTokens: 140 });
  });
});

/** Plan 769d35a: one carry rule, collation's, which the degraded decision counts as covered. */
describe("the sources whose listings are carried", () => {
  it("names each chosen source not re-read whose last read of the weekend found listings, as collation carries them", async () => {
    const kept = (id: string, n: number) => file(id, Array.from({ length: n }, (_, k) => listing({ title: `${id} ${k}`, start: "2026-10-24T19:00", venue: "Hall", sourceText: `${id} ${k}` })));
    const stored: Record<string, ListingsFile> = { walled: kept("walled", 2), failed: kept("failed", 0), reread: kept("reread", 3) };
    const keeping = { readListings: (_f: string, id: string) => stored[id] ?? null };
    const given: CollateInput[] = [
      { source: source("reread", "https://reread.test/"), state: "ok", listings: kept("reread", 1) },
      { source: source("empty", "https://empty.test/"), state: "empty", listings: null },
      { source: source("walled", "https://walled.test/"), state: "walled" as never, listings: null },
      { source: source("failed", "https://failed.test/"), state: "failed", listings: null },
      { source: source("never", "https://never.test/"), state: "failed", listings: null },
    ];
    expect(carriedSources(given, keeping, WEEKEND.fri)).toEqual(["walled"]);
    expect(carriedSources(given, { readListings: () => { throw new Error("unreadable"); } }, WEEKEND.fri)).toEqual([]);
    // Collation carries exactly those: the walled source's two listings, nothing of the re-read one's earlier three.
    for (const id of Object.keys(stored)) files.writeListings(WEEKEND.fri, stored[id]!);
    const { counts } = await collate(deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call))), WEEKEND, given);
    expect(counts.listingsCarried).toBe(2);
  });
});

/** Run 17: 73 of 132 cards drawn, most a performer's gig from a text-only listing with a confident trailer. */
describe("a trailer's thumbnail as a picture", () => {
  it("reads a YouTube video's id from its watch, short and embed addresses", () => {
    expect(youTubeId("https://www.youtube.com/watch?v=aaaaaaaaaaa&t=3")).toBe("aaaaaaaaaaa");
    expect(youTubeId("https://youtu.be/bbbbbbbbbbb")).toBe("bbbbbbbbbbb");
    expect(youTubeId("https://m.youtube.com/shorts/ccccccccccc")).toBe("ccccccccccc");
    expect(youTubeId("https://www.youtube.com/embed/ddddddddddd")).toBe("ddddddddddd");
    expect(youTubeId("https://vimeo.com/123456789")).toBeNull();
    expect(youTubeId("https://www.youtube.com/watch?v=<script>")).toBeNull();
  });

  const gig = listing({ title: "Pig Destroyer, Erode, Bandit", start: "2026-10-24T19:00", venue: "8x10", sourceText: "Pig Destroyer, Erode, Bandit. 7PM @ 8x10", primaryUrls: [{ n: 1, url: "https://www.youtube.com/watch?v=s6dSVTAB9FA" }] });
  const thumbs = (sizes: Record<string, [number, number]>) => {
    const asked: string[] = [];
    const fetchAsset = (async (_r: unknown, _p: unknown, src: string) => {
      asked.push(src);
      const size = Object.entries(sizes).find(([name]) => src.endsWith(`/${name}.jpg`))?.[1];
      return size ? { kind: "asset", body: pngHeader(...size), contentType: "image/jpeg" } : { kind: "refused", reason: "no", status: 404 };
    }) as never;
    return { asked, fetchAsset };
  };

  it("takes the largest thumbnail of a card's confident trailer before any drawing, through the usual look", async () => {
    const big = thumbs({ maxresdefault: [1280, 720], hqdefault: [480, 360] });
    const { issue, counts } = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call))), fetchAsset: big.fetchAsset }, WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [gig]) }]);
    const card = issue.happenings[0]!;
    expect(card.trailer?.url).toBe("https://www.youtube.com/watch?v=s6dSVTAB9FA");
    expect(card.image).toMatchObject({ from: "primary", source: "trailer" });
    expect(big.asked.filter((u) => u.includes("i.ytimg.com"))).toEqual(["https://i.ytimg.com/vi/s6dSVTAB9FA/maxresdefault.jpg"]);
    expect(counts).toMatchObject({ picturesFromTrailer: 1, sketchesMadeHere: 0 });
    // No largest one for this video: the next.
    const small = thumbs({ hqdefault: [480, 360] });
    const next = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call))), fetchAsset: small.fetchAsset }, WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [gig]) }]);
    expect(small.asked.filter((u) => u.includes("i.ytimg.com"))).toEqual(["https://i.ytimg.com/vi/s6dSVTAB9FA/maxresdefault.jpg", "https://i.ytimg.com/vi/s6dSVTAB9FA/hqdefault.jpg"]);
    expect(next.issue.happenings[0]!.image).toMatchObject({ source: "trailer" });
    // Called wrong, even with a reason, a trailer's still is never drawn over on the check's word (run 23: "ARIEL").
    {
      const base = deps(model);
      const calling: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, picture: { verdict: "wrong", why: "another event", candidate: null, reason: "it shows ARIEL" } } : JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call));
      const kept = await collate({ ...base, ask: calling, fetchAsset: big.fetchAsset, reencode: (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: Buffer.from("x").toString("base64"), width: 512, height: 288 }))) as never }, WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [gig]) }]);
      expect(kept.issue.happenings[0]!.image).toMatchObject({ source: "trailer" });
      expect(kept.counts).toMatchObject({ checkPicturesKept: 1, sketchesMadeHere: 0 });
    }
    // The same when its pictures are finished later: cropped, checked again, called wrong, kept.
    {
      const base = deps(model);
      const tolerant = (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: a[0].toString("base64"), width: 1000, height: 562 }))) as never;
      await collate({ ...base, fetchAsset: big.fetchAsset, reencode: tolerant, pictures: "later", ask: async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call)) }, WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [gig]) }]);
      const finishingAsk: Ask = async (call) =>
        isCheck(call.schema) ? { ...CHECKED_OK, picture: { verdict: "wrong", why: "another date", candidate: null, reason: "a 2019 video" } } : JSON.stringify(call.schema).includes('"redundant"') ? { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 0.8 }, text: "" } : model(call);
      const finished = (await finishPictures({ files, reencode: tolerant, ask: finishingAsk }, WEEKEND.fri))!;
      expect(finished.issue.happenings[0]!.image).toMatchObject({ source: "trailer" });
      expect(finished.counts).toMatchObject({ checkPicturesKept: 1, checkFixes: "" });
    }
    // Its check is told it is the trailer's still, the performer's own image (run 18: three drawn over).
    const checks: string[] = [];
    const base = deps(model);
    const seeing: Ask = async (call) => (isCheck(call.schema) ? (checks.push(`${call.system}\n${call.user}`), { ...CHECKED_OK, picture: { verdict: "ok", candidate: null, reason: "the band" } }) : JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call));
    const shown = await collate({ ...base, ask: seeing, fetchAsset: big.fetchAsset, reencode: (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: Buffer.from("x").toString("base64"), width: 512, height: 288 }))) as never }, WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [gig]) }]);
    expect(shown.issue.happenings[0]!.image).toMatchObject({ source: "trailer" });
    expect(checks[0]).toContain("picture 0 is a still of its confident trailer, the performer's own video: right unless it shows a different named event");
    expect(checks[0]).toContain("  picture 0: from a still of its confident trailer, the performer's own video");
    // Neither: drawn, the trailer said as tried.
    const none = thumbs({});
    const drawn = await collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call))), fetchAsset: none.fetchAsset }, WEEKEND, [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [gig]) }]);
    expect(drawn.issue.happenings[0]!.image).toMatchObject({ from: "generated" });
    expect(drawn.issue.happenings[0]!.flags!.find((f) => f.kind === "picture-drawn")!.tried).toContain("trailer");
    expect(drawn.counts.picturesFromTrailer).toBe(0);
  });
});

/** Run 19: the drawn cards are mostly gigs from text-only listings with no event page anywhere: the performer's own. */
describe("the performer's own picture", () => {
  it("asks for the headliner's own page, and keeps one only when it names them and has a picture for sharing", () => {
    const asked = performerPrompt("Pig Destroyer", "Pig Destroyer, Erode, Bandit", "8x10", "2026-10-24T19:00");
    expect(asked.system).toContain("their official site, their Bandcamp page, or their label's page for them");
    expect(asked.user).toBe("Performer: Pig Destroyer\nPlaying: Pig Destroyer, Erode, Bandit at 8x10, Saturday, October 24, 2026, 7:00 PM");
    expect(performerPageRead({ title: "PIG DESTROYER", text: "Grindcore from Virginia.", ogImage: "https://pd.test/og.jpg" }, "Pig Destroyer")).toBeNull();
    expect(performerPageRead({ title: "Bandcamp", text: "Discover music.", ogImage: "https://bc.test/og.jpg" }, "Pig Destroyer")).toBe("not-this-performer");
    expect(performerPageRead({ title: "Pig Destroyer", text: "Tour dates.", ogImage: null }, "Pig Destroyer")).toBe("no-image");
    expect(performerPageRead(null, "Pig Destroyer")).toBe("unread");
  });

  const gig = listing({ title: "Pig Destroyer, Erode, Bandit", start: "2026-10-24T19:00", venue: "8x10", sourceText: "Pig Destroyer, Erode, Bandit. 7PM @ 8x10" });
  const making = (performerAnswer: string, pages: Record<string, TgifExtracted & { ogImage?: string | null }>, people = ["Pig Destroyer", "Erode"]) => {
    const searches: string[] = [];
    const out = collate(
      {
        ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"people"') ? { blurb: "A grindcore night.", people } : model(call))),
        describe: (async (call: { system: string; user: string }) => {
          if (call.system.startsWith("You find the own web page of one performer")) return (searches.push(call.user), { text: performerAnswer, grounded: true, citations: [], sources: [] });
          if (call.system.startsWith("You find the web page")) return { text: "NONE", grounded: true, citations: [], sources: [] };
          return { text: "A grindcore night.", grounded: false };
        }) as never,
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          const found = pages[url];
          return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "not_found", message: "404" } };
        }) as never,
        fetchAsset: (async (_r: unknown, _p: unknown, src: string) => (src.startsWith("https://og.test/") ? { kind: "asset", body: pngHeader(1200, 800), contentType: "image/png" } : { kind: "refused", reason: "no", status: 404 })) as never,
      },
      WEEKEND,
      [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [gig]) }],
    );
    return out.then((o) => ({ ...o, searches }));
  };
  const home = (title: string, ogImage: string | null) => ({ title, finalUrl: "https://pigdestroyer.test/", text: `${title}. Grindcore.`, links: [], images: [], ...(ogImage ? { ogImage } : {}) });

  /** The manager's card on run 54: 88 searches one at a time added most of an hour; the next cards' start while one composes. */
  it("starts the next two text-only cards' searches while one composes, each made once and recorded in turn", async () => {
    const gigs = [["Pig Destroyer, Erode, Bandit", "2026-10-23T19:00"], ["Erode, Bandit, Pig Destroyer", "2026-10-24T19:00"], ["Bandit, Pig Destroyer, Erode", "2026-10-25T19:00"]].map(([title, start]) => listing({ title: title!, start: start!, venue: "8x10", sourceText: `${title}. 7PM @ 8x10` }));
    for (const [ownAnswer, ahead] of [["NONE", 4], ["https://gone.test/", 2]] as const) {
      const asked: string[] = [];
      const { issue, counts } = await collate(
        {
          ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"people"') ? { blurb: "A grindcore night.", people: ["Pig Destroyer"] } : model(call))),
          describe: (async (call: { system: string; user: string }) => {
            const performer = call.system.startsWith("You find the own web page of one performer");
            if (performer || call.system.startsWith("You find the web page")) {
              asked.push(`${performer ? "performer" : "ownpage"} ${call.user.split("\n").find((l) => l.includes("Bandit"))}`);
              return { text: performer ? "NONE" : ownAnswer, grounded: true, citations: [], sources: [{ uri: "https://gone.test/", title: null }] };
            }
            return { text: "A grindcore night.", grounded: false };
          }) as never,
        },
        WEEKEND,
        [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", gigs) }],
      );
      expect(issue.happenings.map((h) => h.title)).toEqual(gigs.map((g) => g.title));
      // Each search made once, its card's own page's and its headliner's, and the second card's asked before the first's.
      expect(new Set(asked).size).toBe(asked.length);
      expect(asked).toHaveLength(6);
      // The next two cards' own pages first, while the first composes.
      expect(asked[0]).toMatch(/^ownpage .*Erode, Bandit, Pig Destroyer/);
      expect(asked[1]).toMatch(/^ownpage .*Bandit, Pig Destroyer, Erode/);
      expect(counts).toMatchObject({ pictureSearches: 3, performerSearches: 3, searchesAhead: ahead, searchesAheadUsed: ahead });
      // Recorded in turn, as made one by one.
      for (const [n, gig] of gigs.entries()) expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", `ownpage-${n + 1}.json`), "utf8")).title).toBe(gig.title);
    }
  });

  it("starts none ahead for a card with a picture to choose from", async () => {
    const pictured = (title: string, start: string, images: ReturnType<typeof img>[] = []) => listing({ title, start, venue: "8x10", images, sourceText: `${title}. 7PM @ 8x10` });
    const asked: string[] = [];
    const { counts } = await collate(
      {
        ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call))),
        describe: (async (call: { system: string; user: string }) => (call.system.startsWith("You find the web page") ? (asked.push(call.user.split("\n")[0]!), { text: "NONE", grounded: true, citations: [], sources: [] }) : { text: "A grindcore night.", grounded: false })) as never,
      },
      WEEKEND,
      [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [pictured("Pig Destroyer, Erode, Bandit", "2026-10-23T19:00"), pictured("Erode, Bandit, Pig Destroyer", "2026-10-24T19:00", [img(1, "https://guide.test/flyer.png")]), pictured("Bandit, Pig Destroyer, Erode", "2026-10-25T19:00")]) }],
    );
    // The second card's flyer is unusable (its fetch refused), so its gathering searches in turn, never ahead.
    expect(asked).toHaveLength(3);
    expect(counts).toMatchObject({ pictureSearches: 3, searchesAhead: 1, searchesAheadUsed: 1 });
  });

  it("starts none ahead once the reads are paced", async () => {
    const gigs = ["Pig Destroyer, Erode, Bandit", "Erode, Bandit, Pig Destroyer", "Bandit, Pig Destroyer, Erode", "Erode, Pig Destroyer, Bandit"].map((title, n) => listing({ title, start: `2026-10-${23 + Math.min(n, 2)}T${19 + n}:00`, venue: "8x10", sourceText: `${title}. 7PM @ 8x10` }));
    const { counts } = await collate(
      {
        ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call))),
        describe: (async (call: { system: string; user: string }) => (call.system.startsWith("You find the web page") ? { text: "https://slow.test/x", grounded: true, citations: [], sources: [{ uri: "https://slow.test/x", title: null }] } : { text: "A grindcore night.", grounded: false })) as never,
        // The first card's search's page meets the pacer: the reads stop for the make.
        read: (async () => ({ ok: false, error: { code: "rate_limited", message: "the hour's reads are spent" } })) as never,
      },
      WEEKEND,
      [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", gigs) }],
    );
    // The second and third cards' started with the first; the fourth's never, the reads paced by then.
    expect(counts).toMatchObject({ searchesAhead: 2, pictureSearches: 1 });
  });

  it("starts none ahead for a card whose row's own page it will read first", async () => {
    const OWN = "https://erode.test/shows/oct-24";
    const store = new Store(join(dir, "registry-ahead.sqlite"));
    try {
      store.addBmoretgifHappening({ sponsor_host: "", title: "Erode, Bandit, Pig Destroyer", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: OWN, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      const gigs = [["Pig Destroyer, Erode, Bandit", "2026-10-23T19:00"], ["Erode, Bandit, Pig Destroyer", "2026-10-24T19:00"], ["Bandit, Pig Destroyer, Erode", "2026-10-25T19:00"]].map(([title, start]) => listing({ title: title!, start: start!, venue: "8x10", sourceText: `${title}. 7PM @ 8x10` }));
      const page = { title: "Erode, Bandit, Pig Destroyer", finalUrl: OWN, text: "Erode, Bandit, Pig Destroyer\nSaturday, October 24, 2026, 7 PM", links: [], images: [] };
      const { issue, counts } = await collate(
        {
          ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : model(call))),
          store,
          describe: (async (call: { system: string; user: string }) => (call.system.startsWith("You find the web page") ? { text: "NONE", grounded: true, citations: [], sources: [] } : { text: "A grindcore night.", grounded: false })) as never,
          read: (async (_r: unknown, _p: string, url: string) => (url === OWN ? { ok: true, finalUrl: url, title: page.title, warnings: [], extracted: page } : { ok: false, error: { code: "not_found", message: "404" } })) as never,
        },
        WEEKEND,
        [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", gigs) }],
      );
      expect(issue.happenings[1]).toMatchObject({ primaryUrl: OWN, primaryFrom: "own" });
      expect(counts).toMatchObject({ ownFromRow: 1, pictureSearches: 2, searchesAhead: 1, searchesAheadUsed: 1 });
    } finally {
      store.close();
    }
  });

  it("takes the picture of its headliner's own page, a home page too, before the trailer and any drawing", async () => {
    const run = await making("https://pigdestroyer.test/", { "https://pigdestroyer.test/": home("Pig Destroyer", "https://og.test/pd.jpg") });
    expect(run.searches).toEqual(["Performer: Pig Destroyer\nPlaying: Pig Destroyer, Erode, Bandit at 8x10, Saturday, October 24, 2026, 7:00 PM"]);
    expect(run.issue.happenings[0]!.image).toMatchObject({ from: "primary", source: "performer" });
    expect(run.counts).toMatchObject({ performerSearches: 1, performerSearchReads: 1, picturesFromPerformer: 1, sketchesMadeHere: 0 });
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "performer-1.json"), "utf8"))).toMatchObject({ title: "Pig Destroyer, Erode, Bandit", verdict: { url: "https://pigdestroyer.test/" }, read: { kind: "read", kept: true } });
  });

  it("refuses a page not naming the performer, or with no picture, and searches for no one a card does not name", async () => {
    const other = await making("https://pigdestroyer.test/", { "https://pigdestroyer.test/": home("Bandcamp", "https://og.test/bc.jpg") });
    expect(other.counts).toMatchObject({ performerSearchesRefused: "not-this-performer 1", picturesFromPerformer: 0 });
    expect(other.issue.happenings[0]!.image).toMatchObject({ from: "generated" });
    expect(other.issue.happenings[0]!.flags!.find((f) => f.kind === "picture-drawn")!.tried).toContain("performer");
    const bare = await making("https://pigdestroyer.test/", { "https://pigdestroyer.test/": home("Pig Destroyer", null) });
    expect(bare.counts.performerSearchesRefused).toBe("no-image 1");
    // Run 21's ruling K: no picture for sharing, but its own pictures: those, through the usual filters.
    const own = await making("https://pigdestroyer.test/", { "https://pigdestroyer.test/": { ...home("Pig Destroyer", null), text: "Pig Destroyer. ⟦img 1⟧ Grindcore. ⟦img 2⟧", images: [img(1, "https://og.test/band.jpg"), img(2, "https://og.test/tiny.png")] } });
    expect(own.counts).toMatchObject({ performerSearchReads: 1, picturesFromPerformer: 1 });
    expect(own.issue.happenings[0]!.image).toMatchObject({ from: "primary", source: "performer" });
    const nobody = await making("https://pigdestroyer.test/", {}, []);
    expect(nobody.searches).toEqual([]);
    expect(nobody.counts.performerSearches).toBe(0);
  });
});

/** Run 34: 27 of 88 drawn; the levers that were in reach (plan 8cc3365). */
describe("gathered again before a drawing stands", () => {
  type Gathering34 = {
    listed: Listing;
    curator?: TgifExtracted;
    people?: string[];
    answers?: { performer?: string; ownPage?: string };
    pages?: Record<string, TgifExtracted & { ogImage?: string | null }>;
    failures?: Record<string, string>;
    // Pages whose first read fails, as one compose could not read.
    flaky?: string[];
    check?: object;
  };
  const making = ({ listed, curator, people = [], answers = {}, pages = {}, failures = {}, flaky = [], check = {} }: Gathering34) => {
    // Each making its own page as given: no curator's page kept from the one before (6ed2851).
    rmSync(join(dir, WEEKEND.fri, "details"), { recursive: true, force: true });
    const searches: string[] = [];
    const failed = new Set<string>();
    const base = deps(model);
    return collate(
      {
        ...base,
        // Its pictures shown to its check, as the trailer's tests show them.
        reencode: (async (...a: Parameters<typeof base.reencode>) => base.reencode(...a).catch(() => ({ base64: Buffer.from("x").toString("base64"), width: 512, height: 288 }))) as never,
        ask: (async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : isCheck(call.schema) ? { ...CHECKED_OK, ...check } : JSON.stringify(call.schema).includes('"people"') ? { blurb: "A night of music.", people } : model(call))) as Ask,
        describe: (async (call: { system: string; user: string }) => {
          if (call.system.startsWith("You find the own web page of one performer")) return (searches.push(call.system), { text: answers.performer ?? "NONE", grounded: true, citations: [], sources: [] });
          if (call.system.startsWith("You find the web page")) return (searches.push(call.system), sourced({ text: answers.ownPage ?? "NONE", grounded: true, citations: [], sources: [] }));
          return { text: "A night of music.", grounded: false };
        }) as never,
        // A page's own pictures' bytes, as its tab kept them, when its read asks for them.
        read: (async (_r: unknown, profile: string, url: string, _settle: unknown, options?: { pictures?: unknown }) => {
          reads.push(`${profile} ${url}`);
          const found = url === curator?.finalUrl ? curator : pages[url];
          const kept = found && options?.pictures ? found.images.map((image) => ({ n: image.n, url: image.src, contentType: "image/png", base64: pngHeader(1200, 800).toString("base64"), bytes: 24 })) : [];
          if (failures[url]) return { ok: false, error: { code: "blocked_by_policy", message: failures[url] } };
          if (flaky.includes(url) && !failed.has(url)) return (failed.add(url), { ok: false, error: { code: "upstream", message: "timed out" } });
          return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found, pictures: kept } : { ok: false, error: { code: "not_found", message: "404" } };
        }) as never,
        fetchAsset: (async (_r: unknown, _p: unknown, src: string) => (src.startsWith("https://og.test/") || src.includes("i.ytimg.com/vi/") ? { kind: "asset", body: pngHeader(1200, 800), contentType: "image/png" } : { kind: "refused", reason: "no", status: 404 })) as never,
      },
      WEEKEND,
      [{ source: source("guide", "https://guide.test/events"), state: "ok", listings: file("guide", [listed]) }],
    );
  };
  const placeholder = { picture: { verdict: "wrong", why: "placeholder", candidate: null, reason: "Picture 0 appears blank, rather than showing imagery for the happening." } };

  it("takes its confident trailer's still when its performer's picture is called a placeholder, before a drawing", async () => {
    // Run 34's Flamingosis: its performer's page's picture for sharing, blank; its trailer never tried.
    const flamingosis = listing({ title: "Flamingosis", start: "2026-10-24T20:00", venue: "8x10", sourceText: "Flamingosis. 8PM, $25 @ 8x10", primaryUrls: [{ n: 1, url: "https://www.youtube.com/watch?v=W8HrQWTU2vA" }] });
    const performer = { "https://flamingosis.test/": { title: "Flamingosis - Official Website", finalUrl: "https://flamingosis.test/", text: "Flamingosis. Tour dates.", links: [], images: [], ogImage: "https://og.test/flamingosis.jpg" } };
    const run = await making({ listed: flamingosis, people: ["Flamingosis"], answers: { performer: "https://flamingosis.test/" }, pages: performer, check: placeholder });
    const card = run.issue.happenings[0]!;
    expect(card.image).toMatchObject({ from: "primary", source: "trailer" });
    expect(run.counts).toMatchObject({ picturesFromPerformer: 1, picturesFromTrailer: 1, checkFixes: "picture-gathered 1", sketchesMadeHere: 0 });
    expect(card.flags?.map((f) => f.kind) ?? []).not.toContain("picture-drawn");
    // Kept among its pictures for the page's "another picture", in place of the blank one.
    expect(card.candidates?.map((c) => c.source)).toEqual(["trailer"]);
    // No trailer: drawn, as before, the trailer not among what was tried.
    const none = await making({ listed: { ...flamingosis, primaryUrls: [] }, people: ["Flamingosis"], answers: { performer: "https://flamingosis.test/" }, pages: performer, check: placeholder });
    expect(none.issue.happenings[0]!.image).toMatchObject({ from: "generated" });
    expect(none.counts.checkFixes).toBe("picture-drawn 1");
    expect(none.issue.happenings[0]!.flags!.find((f) => f.kind === "picture-drawn")!.tried).toEqual(["own-page search", "performer", "check"]);
    // Another of its pictures shown and named by the check: that one, nothing gathered.
    const two = { "https://flamingosis.test/": { ...performer["https://flamingosis.test/"], ogImage: null, text: "Flamingosis. ⟦img 1⟧ Tour dates. ⟦img 2⟧", images: [img(1, "https://og.test/blank.jpg"), img(2, "https://og.test/band.jpg")] } };
    const named = await making({ listed: flamingosis, people: ["Flamingosis"], answers: { performer: "https://flamingosis.test/" }, pages: two, check: { picture: { ...placeholder.picture, candidate: 1 } } });
    expect(named.issue.happenings[0]!.image).toMatchObject({ source: "performer" });
    expect(named.counts).toMatchObject({ checkFixes: "picture 1", picturesFromTrailer: 0 });
    // Called wrong for no reason the rule allows: kept, nothing gathered.
    const kept = await making({ listed: flamingosis, people: ["Flamingosis"], answers: { performer: "https://flamingosis.test/" }, pages: performer, check: { picture: { ...placeholder.picture, why: null } } });
    expect(kept.issue.happenings[0]!.image).toMatchObject({ source: "performer" });
    expect(kept.counts).toMatchObject({ checkPicturesKept: 1, picturesFromTrailer: 0 });
  });

  // Run 34's Rave to the Grave: its curator's page alone at the picture's step; the check's search found its own.
  const rave = listing({ title: "Rave to the Grave", start: "2026-10-24T21:30", venue: "The Point in Fells", sourceText: "Rave to the Grave. 9:30PM @ The Point in Fells", primaryUrls: [{ n: 1, url: "https://guide.test/events/rave-to-the-grave" }] });
  const curator = { title: "Rave to the Grave | Guide", finalUrl: "https://guide.test/events/rave-to-the-grave", text: "Rave to the Grave. Saturday, October 24, 2026, 9:30 PM. The Point in Fells.", links: [], images: [] };
  const ownPage = { title: "Rave to the Grave: A Halloween Party", finalUrl: "https://raves.test/rave-to-the-grave", text: "Rave to the Grave: A Halloween Party. Saturday, October 24, 2026, 9:30 PM - 2 AM.", links: [], images: [], ogImage: "https://og.test/rave.jpg" };

  it("takes a drawn card's picture from the own page its check found", async () => {
    const run = await making({ listed: rave, curator, answers: { ownPage: "https://raves.test/rave-to-the-grave" }, pages: { [ownPage.finalUrl]: ownPage }, check: { primary: { verdict: "wrong", link: null, reason: "a curator's listing" } } });
    const card = run.issue.happenings[0]!;
    expect(card).toMatchObject({ primaryUrl: "https://raves.test/rave-to-the-grave", primaryFrom: "search", image: { from: "primary", source: "check" } });
    expect(run.counts).toMatchObject({ picturesFromCheckPage: 1, checkFixes: "description-own 1, picture-gathered 1, primary-searched 1", sketchesMadeHere: 1 });
    // Its own page read once, with its pictures, by the search.
    expect(reads.filter((r) => r.endsWith("https://raves.test/rave-to-the-grave"))).toHaveLength(1);
    expect(card.flags?.map((f) => f.kind) ?? []).not.toContain("picture-drawn");
    // One of its links the check names: read for its pictures.
    reads.length = 0;
    const linked = await making({ listed: { ...rave, primaryUrls: [...rave.primaryUrls, { n: 2, url: "https://raves.test/rave-to-the-grave" }] }, curator, pages: { [ownPage.finalUrl]: ownPage }, flaky: [ownPage.finalUrl], check: { primary: { verdict: "wrong", link: 2, reason: "its own page" } } });
    expect(linked.issue.happenings[0]).toMatchObject({ primaryFrom: "check", image: { source: "check" } });
    expect(linked.counts.checkFixes).toBe("picture-gathered 1, primary 1");
    // A page with no picture: the drawing stands.
    const bare = await making({ listed: rave, curator, answers: { ownPage: "https://raves.test/rave-to-the-grave" }, pages: { [ownPage.finalUrl]: { ...ownPage, ogImage: null } }, check: { primary: { verdict: "wrong", link: null, reason: "a curator's listing" } } });
    expect(bare.issue.happenings[0]!.image).toMatchObject({ from: "generated" });
    expect(bare.issue.happenings[0]!.flags!.find((f) => f.kind === "picture-drawn")!.tried).toContain("check's own page");
    // The drawing it had stands: none drawn again.
    expect(bare.counts).toMatchObject({ checkFixes: "description-own 1, primary-searched 1", sketchesMadeHere: 1 });
    // A card with a real picture keeps it: its own page found is its main link alone.
    const pictured = await making({ listed: rave, curator: { ...curator, text: `⟦img 1⟧ ${curator.text}`, images: [img(1, "https://og.test/curator.jpg")] }, answers: { ownPage: "https://raves.test/rave-to-the-grave" }, pages: { [ownPage.finalUrl]: ownPage }, check: { primary: { verdict: "wrong", link: null, reason: "a curator's listing" } } });
    expect(pictured.issue.happenings[0]).toMatchObject({ primaryFrom: "search", image: { source: "guide" } });
    expect(pictured.counts).toMatchObject({ checkFixes: "description-own 1, primary-searched 1", picturesFromCheckPage: 0 });
    // Its picture rightly called wrong as well: the own page's, before a drawing.
    const wrong = await making({ listed: rave, curator: { ...curator, text: `⟦img 1⟧ ${curator.text}`, images: [img(1, "https://og.test/curator.jpg")] }, answers: { ownPage: "https://raves.test/rave-to-the-grave" }, pages: { [ownPage.finalUrl]: ownPage }, check: { primary: { verdict: "wrong", link: null, reason: "a curator's listing" }, picture: { verdict: "wrong", why: "another date", candidate: null, reason: "last year's flyer" } } });
    expect(wrong.issue.happenings[0]).toMatchObject({ image: { source: "check" } });
    expect(wrong.counts).toMatchObject({ checkFixes: "description-own 1, picture-gathered 1, primary-searched 1", picturesFromCheckPage: 1 });
    // Its material's picture log is the gathering's, the check's verdict that sent it there kept.
    expect(files.readMaterial(WEEKEND.fri, wrong.issue.happenings[0]!.id)!.pictureLog).toMatchObject({
      considered: [{ src: "https://og.test/rave.jpg", source: "check", outcome: "usable" }],
      chooser: "only",
      chosen: "https://og.test/rave.jpg",
      check: { ok: false, why: "another date", reason: "last year's flyer", candidate: null },
    });
    // A page with its own pictures and none for sharing: read once by the search, the bytes its tab kept.
    const inline = { ...ownPage, ogImage: null, text: `⟦img 1⟧ ${ownPage.text}`, images: [img(1, "https://raves.test/flyer.jpg")] };
    reads.length = 0;
    const kept = await making({ listed: rave, curator, answers: { ownPage: "https://raves.test/rave-to-the-grave" }, pages: { [ownPage.finalUrl]: inline }, check: { primary: { verdict: "wrong", link: null, reason: "a curator's listing" } } });
    expect(kept.issue.happenings[0]).toMatchObject({ image: { source: "check" } });
    expect(reads.filter((r) => r.endsWith("https://raves.test/rave-to-the-grave"))).toHaveLength(1);
  });

  it("asks a show's title that is only its acts' names for them as its people", () => {
    // Run 34's Tiny City, Visitor Center, Stopwatch and Black Opal: one-line listings, people [].
    expect(blurbPrompt("Tiny City, Visitor Center, Stopwatch", ["Tiny City, Visitor Center, Stopwatch. 7PM, $15 @ The Depot"], null).system).toContain("A show whose title is only its acts' names (\"Tiny City, Visitor Center, Stopwatch\", a band's name at a music venue) names them: they are its people.");
  });

  it("keeps a refused read's whole reason in its search's record, not the browser's call log", async () => {
    // Run 34's Old Major: an http-only site, refused; its reason was cut before saying why.
    const url = "http://oldmajor.test/events/friday-night-smorgasbord-karaoke-movie-painting-board-games-reading-3-2/2026-10-30/";
    const why = `the navigation from ${url} was refused by this daemon's class boundary`;
    const smorgasbord = listing({ title: "Friday Nite Smorgasbord!", start: "2026-10-23T19:00", venue: "Old Major", sourceText: "Friday Nite Smorgasbord!. 7PM @ Old Major" });
    await making({ listed: smorgasbord, answers: { ownPage: url }, failures: { [url]: `${why}\nCall log:\n  - navigating to "${url}"` } });
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8")).read).toEqual({ kind: "failed", why: `blocked_by_policy: ${why}` });
  });
});

/** Plan ab2c8f1: every full make collates staged, and promotes itself only when it was neither degraded nor paced. */
describe("a staged make", () => {
  it("is a full run whose registry input is kept, not written: the set a full run writes, its edits replayed", async () => {
    // A full run's registry write, as the store was asked it.
    const full = new Store(join(dir, "full.sqlite"));
    const stagedStore = new Store(join(dir, "staged.sqlite"));
    try {
      const asked: { set: unknown; reread: unknown }[] = [];
      const real = full.replaceBmoretgifListingsOn.bind(full);
      full.replaceBmoretgifListingsOn = ((friday: string, set: never, options?: { reread?: string[] }) => (asked.push({ set, reread: options?.reread }), real(friday, set, options))) as never;
      await collate({ ...deps(model), store: full }, WEEKEND, inputs);
      expect(asked).toHaveLength(1);
      // The same make staged, an edit of the Friday's live: no registry row, the same set kept for its promote.
      const opening = "2026-10-23-opening-night-at-the-gallery";
      stagedStore.addBmoretgifEdit({ happening_id: null, friday: WEEKEND.fri, card_key: opening, kind: "exclude", before: {}, after: { excluded: true } });
      const staged = await collate({ ...deps(model), store: stagedStore, staged: true, draft: null, degraded: false }, WEEKEND, inputs);
      expect(stagedStore.bmoretgifListingsOn(WEEKEND.fri)).toEqual([]);
      const kept = files.readRegistryInput(WEEKEND.fri)!;
      expect(kept.set).toEqual(asked[0]!.set);
      expect(kept.reread).toEqual(asked[0]!.reread);
      // Each collated card by its entry, the opening the owner left out among them, and the exhibition left out too.
      expect(kept.cards.map((c) => c.key)).toEqual(expect.arrayContaining([...files.readCollated(WEEKEND.fri)!.happenings.map((h) => h.id), "2026-10-01-all-month-show"]));
      expect(staged.counts).toMatchObject({ registrySetAside: true, registryHappenings: 0, editsApplied: 1 });
      // Its edits replayed as a full run's are: the opening left out by the owner.
      expect(staged.issue.happenings.map((h) => h.id)).not.toContain(opening);
      expect(staged.issue.excluded!.find((x) => x.id === opening)!.reason).toBe("operator");
      expect(files.readCollated(WEEKEND.fri)!.happenings.map((h) => h.id)).toContain(opening);
      // Its cards name no registry row until the promote's registryIdsOnto.
      expect(staged.issue.happenings.every((h) => h.registryId === null)).toBe(true);
    } finally {
      full.close();
      stagedStore.close();
    }
  });
});

/** Run 21: Early Voting, listed from Thursday, was called wrong for showing its weekend days. */
describe("a happening that began before Friday", () => {
  it("is listed from its first day, before this weekend, for its check", () => {
    const page = { label: "Odette Ramos", kind: "newsletter" as never };
    expect(listedLines([{ source: page, listing: { start: "2026-10-22T08:00", end: "2026-10-29T20:00" } }], WEEKEND)).toEqual(["Listed by Odette Ramos from Thursday, October 22, 2026, 8:00 AM, before this weekend, through Thursday, October 29, 2026"]);
    // Over before Friday: no line.
    expect(listedLines([{ source: page, listing: { start: "2026-10-20T08:00", end: "2026-10-21T20:00" } }], WEEKEND)).toEqual([]);
  });
});

/** The manager's card from the owner's read of the 30 October issue: an exhibition printed by the day is placed by its span on view. */
describe("an exhibition placed by its span on view", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const visit = { ...source("baltimoreorg", "https://visit.test/events"), curated: "yes" as const };
  const fishbowl = { ...source("baltimorefishbowl", "https://fishbowl.test/weekend"), curated: "yes" as const };
  const bmoreart = { ...source("bmoreart", "https://bmoreart.test/events"), curated: "yes" as const };
  const PEALE = "https://delitinu.test/jones-falls-2076/";
  const REDGIANT = "https://redgiant.test/signs-and-wonders";
  const HOME = "https://delitinu.test/";
  // Its home page as made for these tests: what is on lists nothing of it this weekend, a Sunday workshop of another's.
  const QUIET_HOME: TgifExtracted = { title: "The Mifef", finalUrl: HOME, text: "What's On? Oct 29 Off The Page Artist Discussion 4:30 pm Details Register » Nov 1 Poetry Workshop 11:00 am Details Register »", links: [], images: [] };
  const pages: Record<string, TgifExtracted> = {
    [HOME]: QUIET_HOME,
    [PEALE]: { title: "Jones Falls 2076 – The Mifef", finalUrl: PEALE, text: readFileSync("test/fixtures/bmoretgif/jones-falls-run-38.txt", "utf8"), links: [], images: [] },
    [REDGIANT]: { title: "Signs & Wonders – Red Giant", finalUrl: REDGIANT, text: "Kyle Kogut, Signs & Wonders. On view October 30 – December 12, 2026. Opening reception Friday 6-8pm.", links: [], images: [] },
  };
  // Run 38's two listings of Jones Falls 2076, Sunday's gallery hours; MONO Practice's closing in BmoreArt's words; a launch.
  const inputs38: CollateInput[] = [
    { source: visit, state: "ok", listings: file("baltimoreorg", [listing({ title: "Jones Falls 2076 Exhibition", start: "2026-11-01", venue: "The Mifef", sourceText: "Sunday", occurs: "hours", primaryUrls: [{ n: 1, url: PEALE }] })]) },
    {
      source: fishbowl,
      state: "ok",
      listings: file("baltimorefishbowl", [listing({ title: "Jones Falls 2076 Exhibition", start: "2026-11-01T10:00", end: "2026-11-01T16:00", venue: "the Mifef", weekendStarts: ["2026-11-01T10:00"], occurs: "hours", sourceText: "Explore alternative futures for the city’s Jones Falls River" })]),
    },
    {
      source: bmoreart,
      state: "ok",
      listings: file("bmoreart", [
        listing({ title: "no idea but in things | Closing Reception", start: "2026-10-31T13:00", end: "2026-10-31T16:00", venue: "MONO Practice", occurs: "once", sourceText: "Join us for the closing of no idea but in things. On view October 3–31, 2026." }),
        listing({ title: "Signs & Wonders", start: "2026-10-30T18:00", end: "2026-10-30T20:00", venue: "Red Giant", occurs: "hours", primaryUrls: [{ n: 2, url: REDGIANT }] }),
      ]),
    },
  ];
  const ask: Ask = async (call) => {
    if (isCheck(call.schema)) return CHECKED_OK;
    const schema = JSON.stringify(call.schema);
    if (schema.includes('"groups"')) return call.user.includes("Jones Falls") ? { groups: [{ ids: ["baltimoreorg:0", "baltimorefishbowl:0"], reason: "one exhibition" }], standing: [] } : { groups: [], standing: [] };
    // Run 38's answer for the Peale's page: the weekend's days of its span, no clocks.
    if (schema.includes('"occurrences"')) return call.user.includes("On View October 15") ? { occurrences: [{ date: "2026-10-30" }, { date: "2026-10-31" }, { date: "2026-11-01" }] } : { occurrences: [] };
    return { blurb: "A fine thing to see." };
  };
  const reading = (over: Record<string, TgifExtracted> = {}, answer: Ask = ask) => ({
    ...deps(answer),
    now: () => new Date("2026-10-29T16:00:00Z"),
    read: (async (_r: unknown, profile: string, url: string) => {
      reads.push(`${profile} ${url}`);
      const found = url in over ? over[url] : pages[url];
      return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
    }) as never,
  });

  it("leaves out one its own page says opened before Friday, however a curator prints its hours; keeps a launch and a reception at one", async () => {
    const { issue, counts } = await collate(reading(), WEEKEND_38, inputs38);
    expect(issue.happenings.map((h) => [h.title, h.section, h.dayLabel])).toEqual([
      ["Signs & Wonders", "one-weekend", "Fri 6p"],
      ["no idea but in things | Closing Reception", "one-weekend", "Sat 1p"],
    ]);
    expect(issue.excluded!.map((x) => [x.title, x.reason, x.detail ?? null])).toEqual([["Jones Falls 2076 Exhibition", "exhibition", "On View October 15 – November 22, 2026"]]);
    expect(counts).toMatchObject({ excludedExhibition: 1, exhibitionsFromSpan: 1, exhibitionSitesRead: 1 });
    // Its own page and its sponsor's home page read once each, and no search for a start it no longer needs.
    expect(reads.filter((r) => r.endsWith(PEALE))).toHaveLength(1);
    expect(reads.filter((r) => r.endsWith(HOME))).toHaveLength(1);
  });

  it("makes the event its sponsor's What's On dates this weekend the card: run 38's Jones Falls 2076, the Peale's Sunday charrette", async () => {
    const whatsOn = { ...QUIET_HOME, text: readFileSync("test/fixtures/bmoretgif/peale-whats-on-run-39.txt", "utf8") };
    const { issue, counts } = await collate(reading({ [HOME]: whatsOn }), WEEKEND_38, inputs38);
    // Its name as the Peale prints it; "The Poem Is Already Here" that Sunday names no event at it, and is not taken.
    expect(issue.happenings.map((h) => [h.title, h.start, h.dayLabel, h.primaryUrl])).toContainEqual(["Jones Falls 2076 Fufivona Design Charette", "2026-11-01T13:00", "Sun 1p", PEALE]);
    expect(issue.excluded ?? []).toEqual([]);
    expect(counts).toMatchObject({ exhibitionEvents: 1, exhibitionSitesRead: 1, exhibitionsFromSpan: 0 });
  });

  it("leaves it out when its sponsor's home page cannot be read and nothing else dates an event at it", async () => {
    const { issue, counts } = await collate(reading({ [HOME]: undefined as never }), WEEKEND_38, inputs38);
    expect(issue.excluded!.map((x) => [x.title, x.reason])).toEqual([["Jones Falls 2076 Exhibition", "exhibition"]]);
    expect(counts).toMatchObject({ exhibitionSitesRead: 0, exhibitionsFromSpan: 1 });
  });

  it("makes a curator's dated event at it this weekend the card, at the event's time and named for it, never its hours", async () => {
    const blurbs: string[] = [];
    const answer: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (schema.includes('"groups"')) return call.user.includes("Jones Falls") ? { groups: [{ ids: ["baltimoreorg:0", "baltimorefishbowl:0", "bmoreart:0"], reason: "one exhibition" }], standing: [] } : { groups: [], standing: [] };
      if (!isCheck(call.schema) && !schema.includes('"occurrences"') && call.user.startsWith("Happening:")) blurbs.push(call.user);
      return ask(call);
    };
    const talk: CollateInput[] = [
      inputs38[0]!,
      inputs38[1]!,
      { source: bmoreart, state: "ok", listings: file("bmoreart", [listing({ title: "Artist Talk: Jones Falls 2076", start: "2026-10-31T14:00", end: "2026-10-31T15:00", venue: "The Mifef", occurs: "once", sourceText: "Three of the exhibition's artists talk about the river." })]) },
    ];
    // Visit Baltimore ranked first, so the group's lead is the exhibition's hours: the card still takes the talk's name.
    const { issue, counts } = await collate({ ...reading({}, answer), curatorRank: ["baltimoreorg", "baltimorefishbowl", "bmoreart"] }, WEEKEND_38, talk);
    expect(issue.happenings.map((h) => [h.title, h.start, h.end ?? null, h.dayLabel, h.sources])).toEqual([["Artist Talk: Jones Falls 2076", "2026-10-31T14:00", "2026-10-31T15:00", "Sat 2p", ["baltimoreorg", "baltimorefishbowl", "bmoreart"]]]);
    expect(issue.excluded ?? []).toEqual([]);
    expect(counts).toMatchObject({ exhibitionEvents: 1, exhibitionsFromSpan: 0, excludedExhibition: 0 });
    // Its blurb is asked for the event, the exhibition named.
    expect(blurbs.find((u) => u.startsWith("Happening: Artist Talk: Jones Falls 2076"))).toContain("This card is for one event at the exhibition Jones Falls 2076 Exhibition: Artist Talk: Jones Falls 2076.");
  });

  it("makes an event its own page's list dates this weekend the card when every curator gives only its hours (the Peale's list, a Sunday talk added by hand)", async () => {
    const added = { ...pages[PEALE]!, text: readFileSync("test/fixtures/bmoretgif/jones-falls-run-38-weekend-event-added.txt", "utf8") };
    const { issue, counts } = await collate(reading({ [PEALE]: added }), WEEKEND_38, inputs38);
    expect(issue.happenings.map((h) => [h.title, h.start, h.end ?? null, h.dayLabel, h.primaryUrl])).toEqual([
      ["Signs & Wonders", "2026-10-30T18:00", "2026-10-30T20:00", "Fri 6p", REDGIANT],
      ["no idea but in things | Closing Reception", "2026-10-31T13:00", "2026-10-31T16:00", "Sat 1p", null],
      ["Jones Falls 2076 Exhibition: Curator’s Talk", "2026-11-01T14:00", "2026-11-01T15:00", "Sun 2p", PEALE],
    ]);
    expect(issue.excluded ?? []).toEqual([]);
    // Its own page dated the event: its sponsor's home page is not read.
    expect(counts).toMatchObject({ exhibitionEvents: 1, exhibitionsFromSpan: 0, exhibitionSitesRead: 0 });
  });

  it("builds it when the owner includes it over the span", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await collate({ ...reading(), store }, WEEKEND_38, inputs38);
      const left = first.issue.excluded!.find((x) => x.title === "Jones Falls 2076 Exhibition")!;
      store.addBmoretgifEdit({ happening_id: left.registryId ?? null, friday: WEEKEND_38.fri, card_key: left.id!, kind: "include", before: {}, after: { excluded: false } });
      const { issue, counts } = await collate({ ...reading(), store }, WEEKEND_38, inputs38);
      expect(issue.happenings.find((h) => h.title === "Jones Falls 2076 Exhibition")).toMatchObject({ section: "one-weekend", overrode: "exhibition" });
      expect(counts).toMatchObject({ exhibitionsFromSpan: 0, includesHonoured: 1 });
    } finally {
      store.close();
    }
  });
});

/** The manager's ruling on run 40: Noizu and the Halloween Rally, both on Power Plant Live!'s Halloween page, are two cards. */
describe("two happenings their host's pages hold apart", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const HUB = JSON.parse(readFileSync("test/fixtures/bmoretgif/powerplant-halloween-run-40.json", "utf8")) as { url: string; text: string };
  const URL = "https://rukifezifafulo.test/halloween";
  const water = { ...source("waterfrontpartnership", "https://waterfront.test/events"), curated: "yes" as const };
  const page = (url: string, title: string, text: string): TgifExtracted => ({ title, finalUrl: url, text, links: [], images: [] });
  const run = async (pages: Record<string, TgifExtracted>, urls: [string, string]) => {
    const input: CollateInput[] = [{ source: water, state: "ok", listings: file("waterfrontpartnership", [
      listing({ title: "Moluv", start: "2026-10-30T20:00", venue: "Power Plant Live!", address: "34 Market Pl", sourceText: "Moluv. Explore two rooms of music featuring costumes, drink specials and a stacked savoro.", primaryUrls: [{ n: 1, url: urls[0] }] }),
      listing({ title: "Halloween Rally: Glow Edition", start: "2026-10-30T20:00", venue: "Power Plant Live!", address: "34 Market Pl", sourceText: "Halloween Rally: Glow Edition. General admission includes five drink tickets.", primaryUrls: [{ n: 2, url: urls[1] }] }),
    ]) }];
    // The first pass never judged them together (in run 40 they were in no one block: here its call fails); the
    // second, over the cards, judges them one, as run 40's did.
    const ask: Ask = async (call) => {
      if (isCheck(call.schema)) return CHECKED_OK;
      if (JSON.stringify(call.schema).includes('"groups"')) {
        const ids = [...call.user.matchAll(/^(\S+) \(from /gm)].map((m) => m[1]!);
        if (!ids.some((id) => id.startsWith("2026-"))) throw new Error("no answer");
        return { groups: [{ ids, reason: "the Moluv Halloween takeover at Power Plant Live!" }], standing: [] };
      }
      return { blurb: "A Halloween night." };
    };
    return collate({ ...deps(ask), now: () => new Date("2026-10-29T16:00:00Z"), read: (async (_r: unknown, profile: string, url: string) => {
      reads.push(`${profile} ${url}`);
      const found = pages[url];
      return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
    }) as never }, WEEKEND_38, input);
  };

  it("keeps them two when their one page, the host's list, names each as its own entry; the second pass's answer kept", async () => {
    const { issue, counts } = await run({ [URL]: page(URL, "Halloween | Power Plant Live!", HUB.text) }, [URL, URL]);
    expect(issue.happenings.map((h) => h.title).sort()).toEqual(["Halloween Rally: Glow Edition", "Moluv"]);
    expect(counts).toMatchObject({ mergedAgain: 0, apartAgain: 1 });
    expect(JSON.parse(readFileSync(join(dir, WEEKEND_38.fri, "searches", "dedup-again-1.json"), "utf8"))).toMatchObject({ answer: { groups: [{ reason: "the Moluv Halloween takeover at Power Plant Live!" }] } });
  });

  /** Run 42: the Rally's page was /Halloween and Noizu's /halloween, taken for two pages each naming the other; merged. */
  it("takes one page linked in two cases as one page, and keeps them two", async () => {
    const UPPER = "https://rukifezifafulo.test/Halloween";
    const hub = page(URL, "Halloween | Power Plant Live!", HUB.text);
    const { issue, counts } = await run({ [URL]: hub, [UPPER]: { ...hub, finalUrl: UPPER } }, [URL, UPPER]);
    expect(issue.happenings.map((h) => h.title).sort()).toEqual(["Halloween Rally: Glow Edition", "Moluv"]);
    expect(counts).toMatchObject({ mergedAgain: 0, apartAgain: 1 });
  });

  it("merges them as before when the page names only one, or when one's own page names the other as part of itself", async () => {
    const one = await run({ [URL]: page(URL, "Moluv | Power Plant Live!", HUB.text.replace(/Halloween Rally: Glow Edition/g, "a glow party")) }, [URL, URL]);
    expect(one.issue.happenings).toHaveLength(1);
    expect(one.counts).toMatchObject({ mergedAgain: 1, apartAgain: 0 });
    // Two own pages on one host: apart, unless one names the other.
    const A = "https://rukifezifafulo.test/events/moluv";
    const B = "https://rukifezifafulo.test/events/glow-rally";
    const two = await run({ [A]: page(A, "Moluv", "Moluv. Friday, October 30, 8 PM. A house party in two rooms."), [B]: page(B, "Halloween Rally: Glow Edition", "Halloween Rally: Glow Edition. Friday, October 30, 8 PM. Kesukofivid and drink tickets.") }, [A, B]);
    expect(two.issue.happenings).toHaveLength(2);
    expect(two.counts).toMatchObject({ apartAgain: 1 });
    const part = await run({ [A]: page(A, "Moluv", "Moluv. Friday, October 30, 8 PM. A house party in two rooms."), [B]: page(B, "Halloween Rally: Glow Edition", "Halloween Rally: Glow Edition, part of the Moluv takeover. Friday, October 30, 8 PM.") }, [A, B]);
    expect(part.issue.happenings).toHaveLength(1);
  });
});

/**
 * Run 58, card m: "Monthly Bingo" (SoBo Post, unstarred, no page of its own) stayed a card. The decide stage's call
 * had its curator's words and answered no; the check's judgment had no words of it, so no call. Now the check's has its
 * curators', its pages' and the description written of it, its title's when it says a repeat; each call is kept.
 */
describe("a monthly night from an unstarred curator", () => {
  it("is judged again at the check with its title, its curators' words and its description, left out to standing, each call kept", async () => {
    const sobo = { ...source("sobopost", "https://sobopost.test/events/"), curated: "yes" as const };
    const bingo = listing({ title: "Monthly Bingo", start: "2026-10-23T19:00", venue: "The Church of the Redemption", sourceText: "Monthly Bingo, The Church of the Redemption, 1401 Towson St. Refreshments, food, and raffles. Doors at 6pm, bingo starts at 7pm." });
    const asked: string[] = [];
    const ask: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (isCheck(call.schema)) return CHECKED_OK;
      if (schema.includes('"groups"')) return { groups: [] };
      if (schema.includes('"recurs"') && schema.includes('"evidence"')) {
        asked.push(call.user);
        // As run 58's decide stage answered; the check's, with the description, names its title.
        return call.user.includes("the description written of it says:") ? { standing: true, recurs: "monthly", evidence: "page", quote: "Monthly Bingo", reason: "its title says monthly" } : { standing: false, reason: "a title is no evidence" };
      }
      return { blurb: "Monthly bingo at The Church of the Redemption, with refreshments, food and raffles." };
    };
    const { issue, counts } = await collate(deps(ask), WEEKEND, [{ source: sobo, state: "ok", listings: file("sobopost", [bingo]) }]);
    expect(issue.happenings).toEqual([]);
    expect(issue.excluded).toEqual([expect.objectContaining({ title: "Monthly Bingo", reason: "standing", detail: "its title says monthly: “Monthly Bingo”" })]);
    expect(issue.standing).toEqual([expect.objectContaining({ title: "Monthly Bingo", words: "monthly fourth Fri 7p", from: "collation" })]);
    expect(counts).toMatchObject({ standingCalls: 2, standingLate: 1, excludedStanding: 1 });
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("its title says: Monthly Bingo");
    expect(asked[1]).toContain("its title says: Monthly Bingo");
    expect(asked[1]).toContain("sobopost says: Monthly Bingo, The Church of the Redemption");
    expect(asked[1]).toContain("the description written of it says: Monthly bingo at The Church of the Redemption");
    // Each call, asked and answered, in its material.
    const material = files.readMaterial(WEEKEND.fri, readdirSync(join(dir, WEEKEND.fri, "material")).map((f) => f.replace(/\.json$/, "")).find((k) => k.includes("monthly-bingo"))!)!;
    expect(material.standing).toEqual([
      { stage: "decide", asked: asked[0], answer: { standing: false, reason: "a title is no evidence" } },
      { stage: "late", asked: asked[1], answer: expect.objectContaining({ standing: true, quote: "Monthly Bingo" }) },
    ]);
  });
});

/** Run 58, card q: Arcis Saxophone Quartet's players with their instruments; Peabody Heights Brewery among its own anniversary's people. */
describe("a card's people, as the blurb's call names them", () => {
  it("are bare names, its instrument or role cut; never its venue or place; once each, six at most", () => {
    expect(heldPeople(["Arcis Saxophone Quartet", "Claus Hierluksch, soprano saxophone", "Ricarda Fuss, alto saxophone", "Edoardo Zotti (tenor saxophone)", "Jure Knez – baritone saxophone"], ["Germano Arts Center"])).toEqual(["Arcis Saxophone Quartet", "Claus Hierluksch", "Ricarda Fuss", "Edoardo Zotti", "Jure Knez"]);
    expect(heldPeople(["Peabody Heights Brewery", "The Plant Swap Crew", "Jane Doe, DJ"], ["Peabody Heights Brewery", null])).toEqual(["The Plant Swap Crew", "Jane Doe"]);
    // Its place's name too, "The" and marks aside.
    expect(heldPeople(["the Ottobar.", "Pearl"], ["Ottobar", "The Ottobar, Remington"])).toEqual(["Pearl"]);
    // A capitalised name after a comma is a name's own: kept whole.
    expect(heldPeople(["Earth, Wind & Fire", "Crosby, Stills, Nash & Young"], [])).toEqual(["Earth, Wind & Fire", "Crosby, Stills, Nash & Young"]);
    expect(heldPeople(["A", "", 7, "x".repeat(81), "Muscle", "muscle", "B1", "C1", "D1", "E1", "F1", "G1"], [])).toEqual(["Muscle", "B1", "C1", "D1", "E1", "F1"]);
  });
});

/** The manager's ruling on run 38's "Extended Shop Hours": a shop open late is left out on the check's word; the include overrides. */
describe("a card with nothing to attend", () => {
  it("is left out with the check's quote; one whose curator names a programme is kept; the include builds it", async () => {
    const sobo = { ...source("sobopost", "https://sobopost.test/events/"), curated: "yes" as const };
    const input: CollateInput[] = [{ source: sobo, state: "ok", listings: file("sobopost", [
      listing({ title: "Extended Shop Hours", start: "2026-10-23T18:00", end: "2026-10-23T22:00", venue: "Arteasy Studio", sourceText: "Extended Shop Hours, Arteasy Studio, 1539 Light St. Explore the studio and browse our gallery shop. Learn more. 6-10pm." }),
      listing({ title: "Haunted Halloween", start: "2026-10-23T18:30", venue: "Ella Bailey Recreation Center", sourceText: "Haunted Halloween, Ella Bailey Recreation Center. Family-friendly carnival with games, treats, and prizes. 6:30-8:30pm." }),
      // A run is never judged by it.
      listing({ title: "Gallery Weekends", start: "2026-10-09T12:00", end: "2026-11-08", venue: "The Gallery", oneWeekend: false, weekendStarts: ["2026-10-23T15:00"], occurs: "performances", sourceText: "Gallery Weekends. Open noon to five." }),
    ]) }];
    const idle = (user: string) => ({ attend: { verdict: "wrong", quote: user.includes("Gallery Weekends") ? "Open noon to five." : "Explore the studio and browse our gallery shop.", reason: "a shop open late" } });
    const ask: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, ...idle(call.user) } : JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "An evening." });
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await collate({ ...deps(ask), store }, WEEKEND, input);
      // Both answered "nothing to attend"; only the shop is taken: the carnival's curator names games.
      expect(first.issue.happenings.map((h) => h.title).sort()).toEqual(["Gallery Weekends", "Haunted Halloween"]);
      expect(first.issue.happenings.find((h) => h.title === "Gallery Weekends")!.section).toBe("multi-weekend");
      const out = first.issue.excluded!.find((x) => x.title === "Extended Shop Hours")!;
      expect(out).toMatchObject({ reason: "nothing-to-attend", why: "nothing to attend beyond the place being open", detail: "“Explore the studio and browse our gallery shop.”" });
      expect(first.counts).toMatchObject({ excludedNothingToAttend: 1, checkFixes: expect.stringContaining("nothing-to-attend 1") });
      store.addBmoretgifEdit({ happening_id: out.registryId ?? null, friday: WEEKEND.fri, card_key: out.id!, kind: "include", before: {}, after: { excluded: false } });
      const again = await collate({ ...deps(ask), store }, WEEKEND, input);
      expect(again.issue.happenings.find((h) => h.title === "Extended Shop Hours")).toMatchObject({ overrode: "nothing-to-attend" });
    } finally {
      store.close();
    }
  });
});

/** The manager's ruling on run 46: Extended Shop Hours out in runs 42–45, a card in 46 on the same page; Off the Page likewise. */
describe("a promoted make's verdicts", () => {
  const sobo = { ...source("sobopost", "https://sobopost.test/events/"), curated: "yes" as const };
  const QUOTE = "Explore the studio and browse our gallery shop.";
  const shop = (text: string, title = "Extended Shop Hours") => [{ source: sobo, state: "ok" as const, listings: file("sobopost", [listing({ title, start: "2026-10-23T18:00", end: "2026-10-23T22:00", venue: "Arteasy Studio", sourceText: text })]) }];
  const asking = (idle: boolean, checked: string[]) => (async (call) => {
    if (isCheck(call.schema)) {
      checked.push(/The card: (.+)/.exec(call.user)![1]!);
      return { ...CHECKED_OK, ...(idle ? { attend: { verdict: "wrong", quote: QUOTE, reason: "a shop open late" } } : {}) };
    }
    return JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "An evening." };
  }) as Ask;

  it("leave a card out again, with no check asked, while the quote stands in its material; a page that changed is asked again", async () => {
    const checked: string[] = [];
    const first = await collate(deps(asking(true, checked)), WEEKEND, shop(`Extended Shop Hours, Arteasy Studio, 1539 Light St. ${QUOTE} Learn more. 6-10pm.`));
    expect(first.issue.excluded!.map((x) => [x.title, x.reason])).toEqual([["Extended Shop Hours", "nothing-to-attend"]]);
    expect(files.readVerdicts(WEEKEND.fri)).toEqual({ verdicts: [{ reason: "nothing-to-attend", quote: QUOTE, detail: `“${QUOTE}”`, listings: [{ source: "sobopost", key: "extended shop hours" }] }], titles: ["Extended Shop Hours"] });
    // The check's mood flips; the page differs by a picture's mark and its spacing (run 46's "⟦img 4⟧" → "⟦img 3⟧"): out again, unasked.
    checked.length = 0;
    const second = await collate(deps(asking(false, checked)), WEEKEND, shop(`⟦img 3⟧Extended  Shop Hours, Arteasy Studio, 1539 Light St. ${QUOTE.toUpperCase()} Learn more. 6-10pm.`));
    expect(second.issue.excluded!.find((x) => x.title === "Extended Shop Hours")).toMatchObject({ reason: "nothing-to-attend", detail: `“${QUOTE}”` });
    expect(checked).toEqual([]);
    expect(second.counts).toMatchObject({ verdictsKept: 1, checkCalls: 0, excludedNothingToAttend: 1 });
    // Kept for the next make in turn.
    expect(files.readVerdicts(WEEKEND.fri)!.verdicts).toHaveLength(1);
    // Its page changed, the quote gone: asked again, and the check's answer stands.
    const third = await collate(deps(asking(false, checked)), WEEKEND, shop("Extended Shop Hours, Arteasy Studio. Live printmaking demonstration at 7pm."));
    expect(checked).toEqual(["Extended Shop Hours"]);
    expect(third.issue.happenings.map((h) => h.title)).toEqual(["Extended Shop Hours"]);
    expect(third.counts.verdictsKept).toBe(0);
    expect(files.readVerdicts(WEEKEND.fri)!.verdicts).toEqual([]);
  });

  it("are another listing's only by its source and title: another source's verdict, or another title's, is not given", async () => {
    for (const listings of [[{ source: "beat", key: "extended shop hours" }], [{ source: "sobopost", key: "shop hours" }]]) {
      files.writeVerdicts(WEEKEND.fri, { verdicts: [{ reason: "nothing-to-attend", quote: QUOTE, detail: `“${QUOTE}”`, listings }], titles: [] });
      const checked: string[] = [];
      const made = await collate(deps(asking(false, checked)), WEEKEND, shop(`Extended Shop Hours, Arteasy Studio. ${QUOTE}`));
      expect(checked, JSON.stringify(listings)).toEqual(["Extended Shop Hours"]);
      expect(made.issue.happenings.map((h) => h.title)).toEqual(["Extended Shop Hours"]);
    }
  });

  it("keep the promoted make's title over one differing only in its punctuation, and no other", async () => {
    files.writeVerdicts(WEEKEND.fri, { verdicts: [], titles: ["Mary Shelley’s Frankenstein", "Something Else"] });
    const made = await collate(deps(asking(false, [])), WEEKEND, shop("Mary Shelley’s “Frankenstein” at the Mansion. Spooky.", "Mary Shelley’s “Frankenstein”"));
    expect(made.issue.happenings.map((h) => h.title)).toEqual(["Mary Shelley’s Frankenstein"]);
    const other = await collate(deps(asking(false, [])), WEEKEND, shop("Frankenstein Returns at the Mansion. Spooky.", "Frankenstein Returns"));
    expect(other.issue.happenings.map((h) => h.title)).toEqual(["Frankenstein Returns"]);
  });
});

describe("a standing happening and the starred sources", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const bsp = { ...source("baltshowplace", "https://baltshowplace.test/"), label: "Balt Show Place", curated: "yes" as const };
  const banner = { ...source("thebaltimorebanner", "https://www.thebanner.test/things-to-do"), label: "The Banner", curated: "yes" as const };
  const calendar = { ...source("bmoreindivisible", "https://calendar.google.test/calendar/embed?src=x"), label: "Indivisible", kind: "gcal" as const, curated: "yes" as const };
  // Run 38's listings; the registry's twelve weekends of Swing Night on Mobtown's site are made for the test.
  const swing = listing({ title: "Swing Night", start: "2026-10-30T19:00", venue: "Mobtown Ballroom", sourceText: "Swing Night. 7PM, $10 @ Mobtown Ballroom", primaryUrls: [{ n: 1, url: "https://mobtownballroom.test/swing" }] });
  const vigil = listing({ title: "Peace Vigil", start: "2026-10-30T17:30", end: "2026-10-30T18:30", venue: "Homewood Friends", sourceText: "Peace Vigil", occurs: "once", recurs: "weekly" });
  // A Bike Party-shaped listing, by hand: the Banner's words say monthly.
  const bike = listing({ title: "Bike Party", start: "2026-10-30T19:00", venue: "St Mary's Park", sourceText: "Bike Party: the monthly ride, the last Friday of each month, from St Mary's Park." });
  const run = (inputs: CollateInput[], starredSources?: string[]) =>
    collate(
      {
        ...deps(async (call) => {
          const schema = JSON.stringify(call.schema);
          if (isCheck(call.schema)) return CHECKED_OK;
          if (schema.includes('"groups"')) return { groups: [] };
          if (schema.includes('"standing"')) {
            if (call.user.includes("Happening: Swing Night")) return { standing: true, recurs: "weekly", evidence: "history", quote: null, reason: "Mobtown holds it every week" };
            if (call.user.includes("Happening: Bike Party")) return { standing: true, recurs: "monthly", evidence: "words", quote: "the last Friday of each month", reason: "a monthly ride" };
            if (call.user.includes("Happening: Annual Lantern Walk")) return { standing: true, recurs: "monthly", evidence: "words", quote: "every first Sunday of November", reason: "wrongly" };
            return { standing: false, reason: "no" };
          }
          return { blurb: "A night out." };
        }),
        now: () => new Date("2026-10-29T16:00:00Z"),
        history: (host: string) => (host === "mobtownballroom.test" ? [{ title: "Swing Night", kind: "one-weekend", firstSeen: "2026-08-07", lastSeen: "2026-10-23", weekends: 12 }] : []),
        ...(starredSources ? { starredSources } : {}),
      },
      WEEKEND_38,
      inputs,
    );

  it("leaves Swing Night out as standing while Balt Show Place is not starred, and shows it marked weekly when it is", async () => {
    const out = await run([{ source: bsp, state: "ok", listings: file("baltshowplace", [swing]) }]);
    expect(out.issue.happenings).toEqual([]);
    expect(out.issue.excluded!.map((x) => [x.title, x.reason])).toEqual([["Swing Night", "standing"]]);
    expect(out.counts).toMatchObject({ standingFromHistory: 1, standingShown: 0 });
    const shown = await run([{ source: bsp, state: "ok", listings: file("baltshowplace", [swing]) }], ["thebaltimorebanner", "baltshowplace"]);
    expect(shown.issue.happenings.map((h) => [h.title, h.dayLabel, h.recurs, h.section])).toEqual([["Swing Night", "Fri 7p · weekly", "weekly", "one-weekend"]]);
    expect(shown.counts).toMatchObject({ standingShown: 1, excludedStanding: 0 });
  });

  it("leaves the Peace Vigil out either way, its calendar never starred; shows the Banner's monthly Bike Party, marked so", async () => {
    const both = [
      { source: calendar, state: "ok" as const, listings: file("bmoreindivisible", [vigil]) },
      { source: banner, state: "ok" as const, listings: file("thebaltimorebanner", [bike]) },
    ];
    const { issue, counts } = await run(both);
    expect(issue.excluded!.map((x) => [x.title, x.reason, x.detail])).toEqual([["Peace Vigil", "standing", "its calendar repeats it weekly"]]);
    expect(issue.happenings.map((h) => [h.title, h.dayLabel, h.recurs])).toEqual([["Bike Party", "Fri 7p · monthly", "monthly"]]);
    expect(counts).toMatchObject({ standingFromCalendar: 1, standingShown: 1, standingCalls: 1 });
    // Starring the Banner alone, the default named: the same.
    expect((await run(both, ["thebaltimorebanner"])).issue.happenings.map((h) => h.title)).toEqual(["Bike Party"]);
    // A yearly row is a candidate on its date, never put to the judgment, whatever its words.
    const lantern = listing({ title: "Annual Lantern Walk", start: "2026-11-01T14:00", venue: "Patterson Park", occurs: "once", recurs: "yearly", sourceText: "Annual Lantern Walk. Held every first Sunday of November." });
    const yearly = await run([{ source: calendar, state: "ok", listings: file("bmoreindivisible", [lantern]) }]);
    expect(yearly.issue.happenings.map((h) => [h.title, h.recurs ?? null])).toEqual([["Annual Lantern Walk", null]]);
    expect(yearly.counts).toMatchObject({ standingCalls: 0 });
  });
});

/** The manager's measure on 97b319d: a standing card the owner included, re-made with a new registry row, kept its include. */
describe("an included standing card, re-made", () => {
  it("is built again over its standing judgment though its registry row is new, by its key", async () => {
    const guide = { ...source("guide", "https://guide.test/events"), curated: "yes" as const };
    const input: CollateInput[] = [{ source: guide, state: "ok", listings: file("guide", [
      listing({ title: "Trivia Night", start: "2026-10-23T19:00", venue: "Bar One", sourceText: "Trivia Night at Bar One, every Friday." }),
      listing({ title: "Trivia Night", start: "2026-10-24T19:00", venue: "Bar One", sourceText: "Trivia Night at Bar One, Saturday too." }),
    ]) }];
    const ask: Ask = async (call) =>
      isCheck(call.schema)
        ? CHECKED_OK
        : JSON.stringify(call.schema).includes('"groups"')
          ? { groups: [{ ids: ["guide:0", "guide:1"], reason: "one quiz" }] }
          : JSON.stringify(call.schema).includes('"standing"')
            ? { standing: true, recurs: "weekly", evidence: "words", quote: "every Friday", reason: "held every Friday" }
            : { blurb: "A quiz." };
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await collate({ ...deps(ask), store }, WEEKEND, input);
      const out = first.issue.excluded!.find((x) => x.title === "Trivia Night")!;
      expect(out).toMatchObject({ reason: "standing", registryId: expect.any(Number) });
      // As the Review page sends it: its key and its row.
      store.addBmoretgifEdit({ happening_id: out.registryId!, friday: WEEKEND.fri, card_key: out.id!, kind: "include", before: {}, after: { excluded: false } });
      const again = await collate({ ...deps(ask), store }, WEEKEND, input);
      const kept = again.issue.happenings.find((h) => h.title === "Trivia Night")!;
      expect(kept).toMatchObject({ overrode: "standing", edited: { kinds: ["include"] } });
      expect(kept.registryId).not.toBe(out.registryId);
      expect(again.issue.excluded ?? []).toEqual([]);
    } finally {
      store.close();
    }
  });
});

/** The manager's ruling on run 38's Peace Vigil, part 2: an organiser's list the own-page search answered, read once. */
describe.skipIf(absent("test/fixtures/bmoretgif/homewood-events-run-38.json"))("an organiser's list, answered for its own page", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const calendar = { ...source("bmoreindivisible", "https://calendar.google.test/calendar/embed?src=x"), label: "Indivisible", kind: "gcal" as const, curated: "yes" as const };
  const LIST = "https://homewoodfriends.test/events-announcements/";
  const WRONG_PATH = "https://homewoodfriends.test/events-and-announcements/";
  const POST = "https://homewoodfriends.test/2026/03/26/no-war-on-iran-weekly-peace-vigil/";
  const HOMEWOOD = JSON.parse(held("test/fixtures/bmoretgif/homewood-events-run-38.json", '{"text":""}')) as TgifExtracted;
  const run = async (answer: string, pages: Record<string, TgifExtracted>, store?: Store, more: Partial<Listing> = {}, checked: object = CHECKED_OK, starredSources?: string[], extra: object = {}) =>
    collate(
      {
        ...deps(async (call) => (isCheck(call.schema) ? checked : JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A peace vigil." })),
        now: () => new Date("2026-10-29T16:00:00Z"),
        // The own-page search answers the organiser's list; the description is written without one.
        describe: (async (call: { system: string }) => (call.system.startsWith("You find the web page") ? sourced({ text: answer, grounded: true, citations: [], sources: [] }) : { text: "A peace vigil.", grounded: false })) as never,
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          const found = pages[url];
          return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "not_found", message: "404" } };
        }) as never,
        ...(store ? { store } : {}),
        ...(starredSources ? { starredSources } : {}),
        ...extra,
      },
      WEEKEND_38,
      [{ source: calendar, state: "ok", listings: file("bmoreindivisible", [listing({ title: "Peace Vigil", start: "2026-10-30T17:30", end: "2026-10-30T18:30", venue: "Homewood Friends", address: "3107 N Charles St", occurs: "once", sourceText: "Peace Vigil", ...more })]) }],
    );

  it("reads the list once and leaves it out as standing on its Regularly Scheduled row", async () => {
    // The page answered is read as its own, refused (no day of this weekend), and read as the list it is: no more reads.
    const { issue, counts } = await run(LIST, { [LIST]: HOMEWOOD });
    expect(issue.happenings.map((h) => h.title)).toEqual([]);
    expect(issue.excluded!.map((x) => [x.title, x.reason, x.detail])).toEqual([["Peace Vigil", "standing", "its organiser's schedule: “Fridays 5:30 – 6:30 PM Peace Vigil: No War on Iran”"]]);
    expect(reads.filter((r) => r.endsWith(LIST))).toHaveLength(1);
    expect(counts).toMatchObject({ ownPageListReads: 0, ownFromList: 0, standingFromSchedule: 1, pictureSearchesRefused: "no-date 1" });
    expect(JSON.parse(readFileSync(join(dir, WEEKEND_38.fri, "searches", "ownpage-1.json"), "utf8"))).toMatchObject({ verdict: { url: LIST }, read: { refused: "no-date" }, list: { url: LIST, kind: "read", scheduled: "Fridays 5:30 – 6:30 PM Peace Vigil: No War on Iran" } });
    // A general page answered (an events path), refused unread as its own, is read once as the list.
    const EVENTS = "https://homewoodfriends.test/events";
    reads = [];
    const general = await run(EVENTS, { [EVENTS]: { ...HOMEWOOD, finalUrl: EVENTS } });
    expect(general.issue.excluded!.map((x) => [x.title, x.reason])).toEqual([["Peace Vigil", "standing"]]);
    expect(reads.filter((r) => r.endsWith(EVENTS))).toHaveLength(1);
    expect(general.counts).toMatchObject({ ownPageListReads: 1, pictureSearchesRefused: "general 1" });
  });

  /** The manager's follow-up on 34fa64a: an organiser's list's row stands over its venue's homepage's. */
  it("keeps its organiser's list's row over a row its venue's homepage gives it", async () => {
    const HOME = "https://homewoodfriends.test/";
    const home: TgifExtracted = { title: "Homewood Friends", finalUrl: HOME, text: "Homewood Friends Meeting\n\nEvery Thursday\n\nPeace Vigil, 5:30 PM", links: [], images: [] };
    const known = { venueHistory: () => ({ history: [], hosts: ["homewoodfriends.test"] }) };
    const { issue, counts } = await run(LIST, { [LIST]: HOMEWOOD, [HOME]: home }, undefined, {}, CHECKED_OK, undefined, known);
    // The homepage is read for the check (a curator's card, its venue's site known from the registry), its row Thursday's.
    expect(reads).toContain(`anon ${HOME}`);
    expect(counts.venuePagesRead).toBe(1);
    // The list's Fridays row decides: standing, never listed for a day it is not held on the homepage's Thursday.
    expect(issue.excluded!.map((x) => [x.title, x.reason, x.detail])).toEqual([["Peace Vigil", "standing", "its organiser's schedule: “Fridays 5:30 – 6:30 PM Peace Vigil: No War on Iran”"]]);
    expect(counts).toMatchObject({ standingFromSchedule: 1, standingFromVenuePage: 0 });
    // Kept for the weekend's next make, its row's words its quote (the manager's ruling on run 46).
    expect(files.readVerdicts(WEEKEND_38.fri)!.verdicts).toMatchObject([{ reason: "standing", quote: "Fridays 5:30 – 6:30 PM Peace Vigil: No War on Iran", detail: "its organiser's schedule: “Fridays 5:30 – 6:30 PM Peace Vigil: No War on Iran”" }]);
  });

  it("keeps it when the list answered does not read (run 38's search named a 404) or names no row of it", async () => {
    const gone = await run(WRONG_PATH, { [LIST]: HOMEWOOD });
    expect(gone.issue.happenings.map((h) => h.title)).toEqual(["Peace Vigil"]);
    expect(gone.counts).toMatchObject({ ownPageListReads: 0, standingFromSchedule: 0, pictureSearchesRefused: "unread 1" });
    const silent = await run(LIST, { [LIST]: { ...HOMEWOOD, text: "Events and Announcements\nUpcoming Events\nTuesday\n11/10\n7 PM\nElectrify Your Home" } });
    expect(silent.issue.happenings.map((h) => h.title)).toEqual(["Peace Vigil"]);
  });

  it("follows a link on it whose words are its title, as its own page through the gate, before its row", async () => {
    // A link to the vigil's page on its row, and that page's weekend words, added by hand.
    const linked = { ...HOMEWOOD, text: HOMEWOOD.text.replace("Peace Vigil: No War on Iran", "⟦1⟧ Peace Vigil"), links: [{ n: 1, url: POST, text: "Peace Vigil" }] };
    const post: TgifExtracted = { title: "Peace Vigil", finalUrl: POST, text: "Peace Vigil this Friday, October 30, 5:30 to 6:30 PM, in front of the meetinghouse.", links: [], images: [] };
    const { issue, counts } = await run(LIST, { [LIST]: linked, [POST]: post });
    expect(reads).toContain(`anon ${POST}`);
    expect(issue.happenings.map((h) => h.title)).toEqual(["Peace Vigil"]);
    expect(counts).toMatchObject({ ownPageListReads: 0, ownFromList: 1, standingFromSchedule: 0 });
    expect(JSON.parse(readFileSync(join(dir, WEEKEND_38.fri, "searches", "ownpage-1.json"), "utf8")).list).toEqual({ url: LIST, kind: "read", followed: POST, kept: true });
    // The page it links naming no day this weekend is not its own: its row stands.
    const weekly = await run(LIST, { [LIST]: linked, [POST]: { ...post, text: "A peace vigil on Friday evenings, from 5:30-6:30 PM." } });
    expect(weekly.issue.excluded!.map((x) => [x.title, x.reason])).toEqual([["Peace Vigil", "standing"]]);
    expect(weekly.counts).toMatchObject({ ownFromList: 0, standingFromSchedule: 1 });
  });

  it("reads its row by the check's own search for a card its gathering never searched (it has a picture)", async () => {
    const wrongPrimary = { ...CHECKED_OK, primary: { verdict: "wrong", link: null, reason: "a calendar, not its page" } };
    const { issue, counts } = await run(LIST, { [LIST]: HOMEWOOD }, undefined, { images: [img(1, "https://fishbowl.test/thumb.png")] }, wrongPrimary);
    expect(issue.excluded!.map((x) => [x.title, x.reason])).toEqual([["Peace Vigil", "standing"]]);
    expect(counts).toMatchObject({ standingFromSchedule: 1, picturesGatheredSearch: 0 });
  });

  it("shows it, marked weekly, when a starred source lists it (the standing ruling); off the weekend it is still wrong-day", async () => {
    const shown = await run(LIST, { [LIST]: HOMEWOOD }, undefined, {}, CHECKED_OK, ["bmoreindivisible"]);
    expect(shown.issue.happenings.map((h) => [h.title, h.dayLabel, h.recurs])).toEqual([["Peace Vigil", "Fri 5:30p · weekly", "weekly"]]);
    expect(shown.counts).toMatchObject({ standingShown: 1, standingFromSchedule: 0 });
    const thursday = { ...HOMEWOOD, text: HOMEWOOD.text.replace("Fridays\n5:30 – 6:30 PM\nPeace Vigil", "Every Thursday\n5:30 – 6:30 PM\nPeace Vigil") };
    expect((await run(LIST, { [LIST]: thursday }, undefined, {}, CHECKED_OK, ["bmoreindivisible"])).issue.excluded!.map((x) => x.reason)).toEqual(["wrong-day"]);
  });

  it("leaves out as listed for a day it is not held one its organiser holds on another weekday", async () => {
    const thursday = { ...HOMEWOOD, text: HOMEWOOD.text.replace("Fridays\n5:30 – 6:30 PM\nPeace Vigil", "Every Thursday\n5:30 – 6:30 PM\nPeace Vigil") };
    const { issue } = await run(LIST, { [LIST]: thursday });
    expect(issue.excluded!.map((x) => [x.reason, x.detail])).toEqual([["wrong-day", "listed by Indivisible for a day it is not held: “Every Thursday 5:30 – 6:30 PM Peace Vigil: No War on Iran”"]]);
  });

  it("builds it when the owner includes it", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await run(LIST, { [LIST]: HOMEWOOD }, store);
      const out = first.issue.excluded!.find((x) => x.title === "Peace Vigil")!;
      store.addBmoretgifEdit({ happening_id: null, friday: WEEKEND_38.fri, card_key: out.id!, kind: "include", before: {}, after: { excluded: false } });
      const again = await run(LIST, { [LIST]: HOMEWOOD }, store);
      expect(again.issue.happenings.find((h) => h.title === "Peace Vigil")).toMatchObject({ overrode: "standing" });
    } finally {
      store.close();
    }
  });
});

/** The manager's ruling on run 38's Peace Vigil, part 3: a description's search cites pages; an organiser's is read through the gate. */
describe("a description's cited pages", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const calendar = { ...source("bmoreindivisible", "https://calendar.google.test/calendar/embed?src=x"), kind: "gcal" as const, curated: "yes" as const };
  const redirect = (k: string) => `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${k}`;
  const POST = "https://homewoodfriends.test/2026/03/26/no-war-on-iran-weekly-peace-vigil/";
  const ALLEVENTS = "https://allevents.in/baltimore/peace-vigil/2000";
  const SEARCH_PROSE = "Neighbors gather on the sidewalk with signs calling for peace, a vigil held by the Friends meeting.";
  const CURATOR = "A peace vigil at Homewood Friends.";
  const run = async (listings: Listing[], pages: Record<string, string>, grounded = true, checked: object = CHECKED_OK, cited = POST, title = "Peace Vigil — Homewood Friends", people: string[] = [], words?: "never") => {
    const described: string[] = [];
    const out = await collate(
      {
        ...deps(async (call) => (isCheck(call.schema) ? checked : JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: CURATOR, ...(people.length ? { people } : {}) })),
        now: () => new Date("2026-10-29T16:00:00Z"),
        // A search's description, its pages resolved at answer time (b534dc1): a listings site's and the organiser's post.
        describe: (async (call: { system: string; user: string }) => {
          if (call.system.startsWith("You find the web page")) return { text: "NONE", grounded: true, citations: [], sources: [] };
          described.push(call.user);
          return { text: SEARCH_PROSE, grounded, citations: [{ text: SEARCH_PROSE, uri: redirect("a"), url: ALLEVENTS, title: "allevents.in" }], sources: [{ uri: redirect("b"), url: cited, title: "homewoodfriends.test" }] };
        }) as never,
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          const text = pages[url];
          return text ? { ok: true, finalUrl: url, title, warnings: [], extracted: { title, finalUrl: url, text, links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
      },
      WEEKEND_38,
      [{ source: { ...calendar, ...(words ? { words } : {}) }, state: "ok", listings: file("bmoreindivisible", listings) }],
    );
    return { ...out, described };
  };
  // Its calendar links the organiser's site: the one host a cited page may be its own page on (the ruling on run 41).
  const SITE = "https://homewoodfriends.test/";
  const vigil = (more: Partial<Listing> = {}) => listing({ title: "Peace Vigil", start: "2026-10-30T17:30", end: "2026-10-30T18:30", venue: "Homewood Friends", address: "3107 N Charles St", occurs: "once", sourceText: "Peace Vigil", primaryUrls: [{ n: 1, url: SITE }], ...more });
  const THIS_FRIDAY = "Peace Vigil this Friday, October 30, 5:30 to 6:30 PM: a vigil for peace on the sidewalk at Homewood Friends.";

  it("reads the organiser's cited post, never a listings site's; refused for want of this weekend's day, a calendar's bare title keeps its curator's words", async () => {
    // The organiser's post, as made for the test: weekly, no date of this weekend.
    const { issue, counts } = await run([vigil()], { [POST]: "No War on Iran: Weekly Peace Vigil. Every Friday, 5:30 to 6:30 PM, on the sidewalk at Homewood Friends." });
    expect(reads.filter((r) => r.includes(POST) || r.includes(ALLEVENTS))).toEqual([`anon ${POST}`]);
    expect(issue.happenings[0]!.blurb).toBe(CURATOR);
    expect(issue.happenings[0]!.primaryFrom).not.toBe("search");
    expect(counts).toMatchObject({ citedPageReads: 1, ownFromCitedPage: 0, descriptionsThinFromCurator: 1 });
  });

  it("takes a cited page that names it and a day this weekend for its own: its main link, its words the material, the description asked again", async () => {
    const { issue, counts, described } = await run([vigil()], { [POST]: THIS_FRIDAY });
    const card = issue.happenings[0]!;
    expect(card).toMatchObject({ primaryUrl: POST, primaryFrom: "search" });
    expect(card.row1![0]).toMatchObject({ url: POST, kind: "primary" });
    expect(described).toHaveLength(2);
    expect(described[1]).toContain("Source 1:\nPeace Vigil this Friday, October 30");
    expect(files.readMaterial(WEEKEND_38.fri, card.id)).toMatchObject({ own: true });
    expect(card.blurb).toBe(SEARCH_PROSE);
    expect(counts).toMatchObject({ citedPageReads: 1, ownFromCitedPage: 1, descriptionsThinFromCurator: 0 });
    // Titled as its organiser, others dated under it: its address names it, so no list (run 55).
    const listed = await run([vigil()], { [POST]: `${THIS_FRIDAY}\nPoetry Night\nThursday, November 5\nBook Club\nSunday, November 8` }, true, CHECKED_OK, POST, "Homewood Friends");
    expect(listed.counts).toMatchObject({ citedPageReads: 1, ownFromCitedPage: 1 });
    // At an address naming its organiser, one of its people.
    const meeting = "https://homewoodfriends.test/2026/10/homewood-friends-meeting/";
    const byOrganiser = (people: string[]) => run([vigil()], { [meeting]: `${THIS_FRIDAY}\nPoetry Night\nThursday, November 5\nBook Club\nSunday, November 8` }, true, CHECKED_OK, meeting, "Homewood Friends", people);
    expect((await byOrganiser(["Homewood Friends Meeting"])).counts).toMatchObject({ citedPageReads: 1, ownFromCitedPage: 1 });
    expect((await byOrganiser([])).counts).toMatchObject({ citedPageReads: 1, ownFromCitedPage: 0 });
    // A source whose words are never a description's (a5c0cfd): asked again from the cited page's words alone.
    const never = await run([vigil({ sourceText: "Peace Vigil, bring a sign" })], { [POST]: THIS_FRIDAY }, true, CHECKED_OK, POST, "Peace Vigil — Homewood Friends", [], "never");
    expect(never.counts).toMatchObject({ ownFromCitedPage: 1, wordsWithheld: 1 });
    expect(never.described.at(-1)).toContain("Peace Vigil this Friday");
    expect(never.described.join("\n")).not.toContain("bring a sign");
  });

  /** The manager's ruling on run 41: five cited pages made main links were a curator's listing, a listings site's, a blog's, a roundup's and another event's. */
  it("reads a cited page only on a host its curators link as its sponsor's", async () => {
    // Its calendar links nothing of the organiser's: the post is never read, though it names this Friday.
    const unlinked = await run([vigil({ primaryUrls: [] })], { [POST]: THIS_FRIDAY });
    expect(reads.some((r) => r.includes(POST))).toBe(false);
    expect(unlinked.issue.happenings[0]!.primaryFrom).toBeUndefined();
    expect(unlinked.counts).toMatchObject({ citedPageReads: 0, ownFromCitedPage: 0, citedOffSponsor: 1 });
    // Linked to another site: still not the post's.
    reads.length = 0;
    const elsewhere = await run([vigil({ primaryUrls: [{ n: 1, url: "https://www.othermeeting.test/" }] })], { [POST]: THIS_FRIDAY });
    expect(reads.some((r) => r.includes(POST))).toBe(false);
    expect(elsewhere.counts).toMatchObject({ citedOffSponsor: 1, ownFromCitedPage: 0 });
    // Its curator's own host, though its listing links it (run 41's Who's on the Menu: BmoreArt's page for it).
    reads.length = 0;
    const ON_CURATOR = "https://calendar.google.test/event/peace-vigil-2026";
    const curator = await run([vigil({ primaryUrls: [{ n: 1, url: "https://calendar.google.test/event/peace-vigil" }] })], { [ON_CURATOR]: THIS_FRIDAY }, true, CHECKED_OK, ON_CURATOR);
    expect(reads.some((r) => r.includes(ON_CURATOR))).toBe(false);
    expect(curator.counts).toMatchObject({ citedOffSponsor: 1, ownFromCitedPage: 0 });
  });

  it("puts back the link a cited page replaced when its check calls that page wrong: no page of its own, no flag", async () => {
    const wrong = { ...CHECKED_OK, primary: { verdict: "wrong", link: null, reason: "an unrelated article" } };
    const { issue, counts } = await run([vigil()], { [POST]: THIS_FRIDAY }, true, wrong);
    const card = issue.happenings[0]!;
    expect(card).toMatchObject({ primaryUrl: SITE, primaryFrom: "sponsor-site" });
    expect(card.row1![0]).toMatchObject({ url: SITE, kind: "primary" });
    // Its drawing and its unchecked place are the fakes'; its main link raises no check-unresolved.
    expect(card.flags!.find((f) => f.kind === "check-unresolved")).toBeUndefined();
    expect(card.flags!.find((f) => f.kind === "no-own-page")!.tried).toEqual(["own-page search", "check primary"]);
    expect(counts).toMatchObject({ ownFromCitedPage: 1, citedPagesRefused: 1 });
  });

  it("keeps a search's description for a card whose curator said more than its title", async () => {
    const { issue, counts } = await run([vigil({ sourceText: "Peace Vigil. Neighbors hold signs for peace each week on the Homewood Friends sidewalk." })], {});
    expect(issue.happenings[0]!.blurb).toBe(SEARCH_PROSE);
    expect(counts).toMatchObject({ citedPageReads: 1, descriptionsThinFromCurator: 0 });
    // A description written without a search is the card's own words: no page read, kept.
    const unsearched = await run([vigil()], { [POST]: "Peace Vigil this Friday, October 30." }, false);
    expect(unsearched.issue.happenings[0]!.blurb).toBe(SEARCH_PROSE);
    expect(unsearched.counts).toMatchObject({ citedPageReads: 0, descriptionsThinFromCurator: 0 });
  });
});

/** The manager's ruling on run 38's Peace Vigil: a row its calendar repeats is standing by the source's own word. */
describe("a calendar's repeated row", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const calendar = { ...source("bmoreindivisible", "https://calendar.google.test/calendar/embed?src=x"), kind: "gcal" as const, curated: "yes" as const };
  const row = (title: string, start: string, more: Partial<Listing> = {}) => listing({ title, start, venue: "Homewood Friends", occurs: "once", sourceText: title, ...more });
  const listings = [
    row("Peace Vigil", "2026-10-30T17:30", { recurs: "weekly" }),
    row("Peace Vigil: a remembrance for All Souls", "2026-10-31T17:00", { recurs: "weekly", exception: true }),
    row("Annual Lantern Walk", "2026-11-01T14:00", { recurs: "yearly" }),
    row("Postcards to Voters", "2026-10-31T10:00", { recurs: "monthly-by-weekday" }),
    row("Vigil for Victims of ICE", "2026-11-01T18:00"),
  ];
  const run = (store?: Store) =>
    collate({ ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : { blurb: "A vigil." })), now: () => new Date("2026-10-29T16:00:00Z"), ...(store ? { store } : {}) }, WEEKEND_38, [{ source: calendar, state: "ok", listings: file("bmoreindivisible", listings) }]);

  it("leaves out weekly and monthly-on-a-weekday rows as standing; keeps a moved occurrence with its own words, a yearly one and a one-off", async () => {
    const { issue, counts } = await run();
    expect(issue.excluded!.filter((x) => x.reason === "standing").map((x) => [x.title, x.detail])).toEqual([
      ["Peace Vigil", "its calendar repeats it weekly"],
      ["Postcards to Voters", "its calendar repeats it monthly on a weekday"],
    ]);
    expect(issue.happenings.map((h) => h.title).sort()).toEqual(["Annual Lantern Walk", "Peace Vigil: a remembrance for All Souls", "Vigil for Victims of ICE"]);
    expect(counts).toMatchObject({ excludedStanding: 2, standingFromCalendar: 2 });
  });

  it("builds it when the owner includes it", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const first = await run(store);
      const vigil = first.issue.excluded!.find((x) => x.title === "Peace Vigil")!;
      store.addBmoretgifEdit({ happening_id: null, friday: WEEKEND_38.fri, card_key: vigil.id!, kind: "include", before: {}, after: { excluded: false } });
      const again = await run(store);
      expect(again.issue.happenings.find((h) => h.title === "Peace Vigil")).toMatchObject({ overrode: "standing" });
      expect(again.counts).toMatchObject({ standingFromCalendar: 1 });
    } finally {
      store.close();
    }
  });
});

/** The manager's sponsor-list card (run 38's Party on the Plaza, the Ottobar's screening): a sponsor's list names its own page and its picture. */
describe("a sponsor's list, read once for its own page", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const fixture = (name: string) => JSON.parse(readFileSync(`test/fixtures/bmoretgif/${name}`, "utf8")) as TgifExtracted;
  const MARKET_LIST = fixture("market-list-run-38.json");
  const MARKET_OWN = fixture("market-party-on-the-plaza-run-38.json");
  const OTTOBAR = fixture("ottobar-calendar-run-38.json");
  const PLAZA = "https://mufelagedozuvadu.test/event/party-on-the-plaza-letorifed-market-2/";
  const TRUNK = "https://mufelagedozuvadu.test/event/party-on-the-plaza-trunk-or-treat-letorifed-market/";
  const OTTOBAR_OWN = "https://savugirura.test/event/if-you-like-me-dudol-going-to-love-my-friends/upstairs-ottobar/baltimore-maryland/";
  const beat = { ...source("baltimorebeat", "https://baltimorebeat.test/events"), curated: "yes" as const };
  const run = async (listings: Listing[], pages: Record<string, TgifExtracted>) => {
    const got: string[] = [];
    const out = await collate(
      {
        ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : JSON.stringify(call.schema).includes('"occurrences"') ? { occurrences: [] } : { blurb: "A show." })),
        now: () => new Date("2026-10-29T16:00:00Z"),
        read: (async (_r: unknown, profile: string, url: string) => {
          reads.push(`${profile} ${url}`);
          const found = pages[url];
          return found ? { ok: true, finalUrl: url, title: found.title, warnings: [], extracted: found } : { ok: false, error: { code: "upstream", message: "nope" } };
        }) as never,
        fetchAsset: (async (_r: unknown, _p: unknown, src: string) => {
          got.push(src);
          return /\.(png|jpe?g)$/.test(src) ? { kind: "asset", body: pngHeader(2000, 1125), contentType: "image/png" } : { kind: "refused", reason: "no", status: 404 };
        }) as never,
      },
      WEEKEND_38,
      [{ source: beat, state: "ok", listings: file("baltimorebeat", listings) }],
    );
    return { ...out, got };
  };

  it("takes the Event of its very name on its day for its own page, reads it, and has its picture there: not the market's other party that afternoon", async () => {
    // A curator that gave only the market's events list (the Beat's ⟦25⟧ alone).
    const { issue, counts, got } = await run(
      [listing({ title: "Party on the Plaza — Letorifed Market", start: "2026-10-30T15:00", end: "2026-10-30T18:00", venue: "Letorifed Market", address: "112 N. Tumuz Street", primaryUrls: [{ n: 25, url: "http://mufelagedozuvadu.test/events" }] })],
      { "http://mufelagedozuvadu.test/events": MARKET_LIST, [PLAZA]: MARKET_OWN },
    );
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: PLAZA, primaryFrom: "own", image: { from: "primary" } });
    expect(reads).toEqual(["anon http://mufelagedozuvadu.test/events", `anon ${PLAZA}`]);
    expect(got).toContain("https://mufelagedozuvadu.test/wp-content/uploads/2026/04/Market-1.png");
    expect(got.some((src) => src.includes("Trunk-or-Treat"))).toBe(false);
    expect(counts).toMatchObject({ sponsorListReads: 1, ownFromSponsorList: 1, primariesFromSponsorSite: 0, imagesGenerated: 0 });
  });

  it("takes the link whose words are its title when the list declares no Event, and its poster there when its own page cannot be read; never the site's logo", async () => {
    const { issue, counts, got } = await run(
      [listing({ title: "“If You Like Me… You’re Going To Love My Friends”", start: "2026-10-30T18:00", venue: "Ottobar (Upstairs)", address: "2549 N. Howard Street", primaryUrls: [{ n: 43, url: "http://savugirura.test/calendar" }] })],
      { "http://savugirura.test/calendar": OTTOBAR },
    );
    // Its own page named and asked for, once; unread, the calendar stays its main link and gives its poster.
    expect(reads).toEqual(["anon http://savugirura.test/calendar", `anon ${OTTOBAR_OWN}`]);
    expect(issue.happenings[0]).toMatchObject({ primaryFrom: "sponsor-site", image: { from: "primary", source: "sponsor" } });
    expect(got).toContain("https://savugirura.test/wp-content/uploads/2026/09/if-you-like-me-dudol-going-to-love-my-friends.jpeg");
    expect(got).not.toContain(OTTOBAR.ogImage);
    expect(counts).toMatchObject({ sponsorListReads: 1, ownFromSponsorList: 0, sponsorLogosRefused: 1, picturesGatheredSponsor: 1, imagesGenerated: 0 });
  });

  it("reads a platform's page its list titles for it as its own on that platform (the Peale's What's On: Eventbrite)", async () => {
    const POEM = "https://www.eventbrite.com/e/the-poem-is-already-here-tickets-2003971624073";
    // Its Eventbrite page, made for the test from the list's words.
    const eventbrite: TgifExtracted = { title: "The Poem Is Already Here Tickets | Eventbrite", finalUrl: POEM, text: "The Poem Is Already Here. An experimental visual poetry workshop. Sunday, November 1 · 12 - 2pm.", links: [], images: [] };
    const { issue, counts } = await run(
      [listing({ title: "The Poem Is Already Here", start: "2026-11-01T12:00", venue: "The Mifef", primaryUrls: [{ n: 9, url: "https://delitinu.test/" }] })],
      { "https://delitinu.test/": fixture("peale-whats-on-run-38-links.json"), [POEM]: eventbrite },
    );
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: POEM, primaryFrom: "platform" });
    expect(counts).toMatchObject({ sponsorListReads: 1, ownFromSponsorList: 1, primariesFromPlatform: 1 });
  });

  it("names no own page for a title the list gives another day, and none for the other party", async () => {
    const { issue, counts } = await run(
      [listing({ title: "Party on the Plaza — Letorifed Market", start: "2026-10-31T15:00", venue: "Letorifed Market", primaryUrls: [{ n: 25, url: "http://mufelagedozuvadu.test/events" }] })],
      { "http://mufelagedozuvadu.test/events": { ...MARKET_LIST, links: [] }, [PLAZA]: MARKET_OWN },
    );
    expect(reads).toEqual(["anon http://mufelagedozuvadu.test/events"]);
    expect(issue.happenings[0]).toMatchObject({ primaryFrom: "sponsor-site" });
    expect(counts).toMatchObject({ ownFromSponsorList: 0 });
    expect(reads.some((r) => r.endsWith(TRUNK))).toBe(false);
    // A page named on the list that does not name it is not its own.
    const elsewhere = await run(
      [listing({ title: "Party on the Plaza — Letorifed Market", start: "2026-10-30T15:00", venue: "Letorifed Market", primaryUrls: [{ n: 25, url: "http://mufelagedozuvadu.test/events" }] })],
      { "http://mufelagedozuvadu.test/events": MARKET_LIST, [PLAZA]: { ...MARKET_OWN, title: "Page not found – Public Markets", text: "Sorry, this page is gone." } },
    );
    expect(elsewhere.issue.happenings[0]).toMatchObject({ primaryFrom: "sponsor-site" });
    expect(elsewhere.counts).toMatchObject({ ownFromSponsorList: 0 });
  });
});


/**
 * Run 49 (the manager's ruling): bmoreart's "Upcoming Events", read at 18:01 on the Friday, no longer listed four of
 * Friday's events already begun (Triple C 17:00, Who's on the Menu? 17:00, Kyle Kogut 18:00, WISP 18:00), and a late
 * re-make lost them. A re-read source's earlier listing of the Friday, begun before its read and listed no more, is
 * carried from the registry and marked; never one still ahead of the read, nor one its read calls cancelled.
 */
describe("an earlier listing a source hides by the clock", () => {
  const happening = (over: Partial<BmoretgifHappening> = {}): BmoretgifHappening => ({ id: 2631, sponsor_host: "mica.test", title: "Who’s on the Menu?", first_seen: "2026-10-30", last_seen: "2026-10-30", kind: "one-weekend", primary_url: "https://bmoreart.test/events/whos-on-the-menu?instance=1793379600", ticket_url: null, youtube_url: null, place_id: 12, decided_by: "collation", notes: null, ...over });
  const row = (over: Partial<BmoretgifListing> = {}): BmoretgifListing => ({ id: 1, happening_id: 2631, friday: "2026-10-30", source: "bmoreart", url: "https://bmoreart.test/events/whos-on-the-menu?instance=1793379600", excerpt: "Who’s on the Menu?", start: "2026-10-30T17:00", end: "2026-10-30T19:00", evidence: null, ...over });
  const menu = { listing: row(), happening: happening(), place: { name: "MICA Riggs and Leidy Galleries", formatted_address: "1300 W Mt Royal Ave, MD 21217, USA" } };

  it("carries one begun before the read, rebuilt from its row, its happening and its place, and marked", () => {
    expect(clockCarried([menu], [], "2026-10-30T18:01", "")).toEqual([
      {
        title: "Who’s on the Menu?",
        start: "2026-10-30T17:00",
        end: "2026-10-30T19:00",
        venue: "MICA Riggs and Leidy Galleries",
        address: "1300 W Mt Royal Ave, MD 21217, USA",
        primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/whos-on-the-menu?instance=1793379600" }],
        images: [],
        sourceText: "Who’s on the Menu?",
        oneWeekend: true,
        carried: "clock",
      },
    ]);
  });

  it("carries none still ahead of the read, none listed again, none called cancelled, and one per happening", () => {
    // Ahead: begun at 19:30, or on Saturday, after an 18:01 read.
    expect(clockCarried([{ ...menu, listing: row({ start: "2026-10-30T19:30" }) }], [], "2026-10-30T18:01", "")).toEqual([]);
    expect(clockCarried([{ ...menu, listing: row({ start: "2026-10-31" }) }], [], "2026-10-30T18:01", "")).toEqual([]);
    // A day with no time, the read's own day: begun.
    expect(clockCarried([{ ...menu, listing: row({ start: "2026-10-30", end: null }) }], [], "2026-10-30T18:01", "")).toHaveLength(1);
    expect(clockCarried([{ ...menu, listing: row({ start: null }) }], [], "2026-10-30T18:01", "")).toEqual([]);
    // Listed again, by its title, its words or its link (tracking parameters aside).
    expect(clockCarried([menu], [listing({ title: "Who's on the Menu" })], "2026-10-30T18:01", "")).toEqual([]);
    expect(clockCarried([menu], [listing({ title: "Menu night", primaryUrls: [{ n: 3, url: "https://bmoreart.test/events/whos-on-the-menu?instance=1793379600&utm_source=x" }] })], "2026-10-30T18:01", "")).toEqual([]);
    // Its read calls it cancelled or postponed.
    expect(clockCarried([menu], [], "2026-10-30T18:01", "Friday ⟦4⟧ Who’s on the Menu? — CANCELLED")).toEqual([]);
    expect(clockCarried([menu], [], "2026-10-30T18:01", "Who’s on the Menu? has been postponed to December")).toEqual([]);
    // A run of several weekends comes back as one.
    expect(clockCarried([{ ...menu, happening: happening({ kind: "multi-weekend" }) }], [], "2026-10-30T18:01", "")[0]!.oneWeekend).toBe(false);
    // Two rows of one happening (two runs' sightings): one listing.
    expect(clockCarried([menu, { ...menu, listing: row({ id: 2 }) }], [], "2026-10-30T18:01", "")).toHaveLength(1);
    // With no place, no venue or address; its happening's page and ticket page among its links.
    expect(clockCarried([{ ...menu, place: null, happening: happening({ primary_url: "https://mica.test/menu?aff=x", ticket_url: "https://tix.test/menu" }) }], [], "2026-10-30T18:01", "")[0]).toMatchObject({ venue: null, address: null, primaryUrls: [{ n: 1, url: menu.listing.url }, { n: 2, url: "https://mica.test/menu" }, { n: 3, url: "https://tix.test/menu" }] });
  });

  it("brings a re-read source's begun listing back into a re-make, counted and written to the registry again", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    const art = source("bmoreart", "https://bmoreart.test/events");
    const capture = (capturedAt: string) => files.writeCapture(WEEKEND.fri, { source: "bmoreart", kind: "page", url: art.url, hops: [], finalUrl: art.url, title: "bmoreart", capturedAt, text: "Upcoming Events", links: [], images: [], bytes: 0, truncated: false, signature: { links: 0, images: 0, dated: 1 }, dated: true } as never);
    const talk = listing({ title: "Artist talk", start: "2026-10-23T17:00", end: "2026-10-23T19:00", venue: "The Gallery Twelve", address: "12 Main St, Baltimore", primaryUrls: [{ n: 1, url: "https://bmoreart.test/e/talk" }], sourceText: "An artist talk." });
    const later = listing({ title: "Late show", start: "2026-10-23T21:00", venue: "The Gallery Twelve", address: "12 Main St, Baltimore", primaryUrls: [{ n: 2, url: "https://bmoreart.test/e/late" }], sourceText: "A late show." });
    capture("2026-10-23T14:00:00Z");
    await collate({ ...deps(model), store }, WEEKEND, [{ source: art, state: "ok", listings: file("bmoreart", [talk, later]) }]);
    const talkRow = store.bmoretgifListingsOn(WEEKEND.fri).find((l) => l.excerpt === "An artist talk.")!;
    expect(talkRow).toMatchObject({ source: "bmoreart", start: "2026-10-23T17:00" });
    // Read again at 18:01 (22:01Z): the talk, begun at 17:00, is no longer listed.
    capture("2026-10-23T22:01:00Z");
    const again = await collate({ ...deps(model), store }, WEEKEND, [{ source: art, state: "ok", listings: file("bmoreart", [later]) }]);
    expect(again.counts.listingsCarriedByClock).toBe(1);
    expect(again.counts.listingsCarriedByClockTitles).toBe(`bmoreart: ${store.bmoretgifHappening(talkRow.happening_id)!.title}`);
    expect([...again.issue.happenings, ...(again.issue.excluded ?? [])].map((h) => h.title)).toContain(store.bmoretgifHappening(talkRow.happening_id)!.title);
    // Its row written again with the run's set: the next make finds it as this one did.
    expect(store.bmoretgifListingsOn(WEEKEND.fri).filter((l) => l.source === "bmoreart" && l.start === "2026-10-23T17:00")).toHaveLength(1);
    // Not re-read (its read failed): nothing carried by the clock; a read with no time it can be judged by, nothing either.
    const failed = await collate({ ...deps(model), store }, WEEKEND, [{ source: art, state: "failed", listings: null }]);
    expect(failed.counts.listingsCarriedByClock).toBe(0);
    capture("x");
    const untimed = await collate({ ...deps(model), store }, WEEKEND, [{ source: art, state: "ok", listings: file("bmoreart", [later]) }]);
    expect(untimed.counts.listingsCarriedByClock).toBe(0);
    // A read before either began (16:30) carries nothing: an event dropped while still ahead is the source's change.
    capture("2026-10-23T20:30:00Z");
    const early = await collate({ ...deps(model), store }, WEEKEND, [{ source: art, state: "ok", listings: file("bmoreart", []) }]);
    expect(early.counts).toMatchObject({ listingsCarriedByClock: 0, listingsCarriedByClockTitles: "" });
    expect(store.bmoretgifListingsOn(WEEKEND.fri).filter((l) => l.source === "bmoreart")).toEqual([]);
    store.close();
  });
});

/**
 * Run 50 (the owner's review; the manager's rulings 6a7c4df, d3d28df and 36ba15a): bmoreart's "14 Pictures by Rohan
 * Thomas | Closing Reception" had no venue or address from the calendar's row, and its event page was read only for
 * its links; Places, asked "Willow Street Gallery" alone, placed it on E Baltimore St. Its page states 6925 Willow St NW,
 * Washington DC 20012. Every listing's event page on a calendar curator's site is read whole now, and the address it
 * states is the one looked up.
 */
describe("a curator's event page, read whole", () => {
  const ART = { ...source("bmoreart", "https://bmoreart.test/events"), kind: "page" as const };
  const ROHAN = "https://bmoreart.test/events/14-pictures-by-rohan-thomas?instance=1793988000";
  const venueBlock = "14 Pictures by Rohan Thomas | Closing Reception ⟦img 1⟧ Rohan Thomas is a painter living and working in Washington, DC. Closing Reception: Friday, Nov. 6, 6-8pm Viewings available by appointment Willow Street Gallery 6925 Willow St NW Washington DC 20012 ⟦3⟧ Bmore Art Online Stories";
  const page = (text: string): TgifExtracted => ({ title: "14 Pictures by Rohan Thomas | BmoreArt", finalUrl: ROHAN, text, links: [{ n: 3, url: "https://www.dcartsstudios.test/", text: "dcartsstudios.test" }], images: [] });
  const run = async (text: string, listed: Partial<Listing> = {}) => {
    // Each run its own page as given: no page kept from the one before (6ed2851).
    rmSync(join(dir, WEEKEND.fri, "details"), { recursive: true, force: true });
    const asked: [string, string | null][] = [];
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [], standing: [] } : isCheck(call.schema) ? CHECKED_OK : { blurb: "A closing reception for a painter's second solo show.", place: "Willow Street Gallery" })),
      read: (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), url === ROHAN ? { ok: true, finalUrl: url, title: "x", warnings: [], extracted: page(text) } : { ok: false, error: { code: "upstream", message: "nope" } })) as never,
      place: async (name: string, address: string | null) => {
        asked.push([name, address]);
        const dc = address?.includes("Washington, DC");
        return { id: 9, address: "places:x", state: "placed", matched_address: null, lat: 38.9, lon: -77.0, geoid: dc ? "11001" : "24510", matched_at: "x", source: "places", name: "Willow Street Gallery", formatted_address: dc ? "6925 Willow St NW, Washington, DC 20012, USA" : "805 E Baltimore St, Baltimore, MD 21202, USA", google_place_id: "g9", maps_url: null, inCity: !dc, county: "coordinates" } as never;
      },
    };
    const input: CollateInput = { source: ART, state: "ok", listings: file("bmoreart", [listing({ title: "14 Pictures by Rohan Thomas | Closing Reception", start: "2026-10-23T18:00", end: "2026-10-23T20:00", primaryUrls: [{ n: 84, url: ROHAN }], sourceText: "14 Pictures by Rohan Thomas | Closing Reception", ...listed })]) };
    return { ...(await collate(reading, WEEKEND, [input])), asked };
  };

  it("looks its place up by the address its page states, and leaves it out by collation, saying its page placed it", async () => {
    const { issue, counts, asked } = await run(venueBlock);
    expect(asked).toEqual([["Willow Street Gallery", "6925 Willow St NW, Washington, DC 20012"]]);
    expect(counts).toMatchObject({ curatorDetailReads: 1, detailAddressesParsed: 1, outsideCity: 1 });
    expect(issue.happenings).toEqual([]);
    expect(issue.excluded).toEqual([expect.objectContaining({ title: "14 Pictures by Rohan Thomas | Closing Reception", reason: "outside-city", detail: "its own page places it outside the city (Washington, DC)" })]);
    // Its page read once, its outbound link then read as its own page's candidate.
    expect(reads).toEqual([`anon ${ROHAN}`, "anon https://www.dcartsstudios.test/"]);
  });

  it("keeps a page it read for the Friday's later makes, pictures and all, for a day, then reads it again", async () => {
    let now = new Date("2026-10-23T08:30:00Z");
    const pictured: TgifExtracted = { ...page(venueBlock), text: `${venueBlock} ⟦img 1⟧`, images: [img(1, "https://bmoreart.test/rohan.png")] };
    const reading = {
      ...deps(model),
      now: () => now,
      read: (async (_r: unknown, profile: string, url: string, _s: unknown, options?: { pictures?: unknown }) => {
        reads.push(`${profile} ${url}`);
        return url === ROHAN ? { ok: true, finalUrl: url, title: "x", warnings: [], extracted: pictured, pictures: options?.pictures ? [{ n: 1, url: "https://bmoreart.test/rohan.png", contentType: "image/png", base64: Buffer.from("rohan").toString("base64"), bytes: 5 }] : [] } : { ok: false, error: { code: "upstream", message: "nope" } };
      }) as never,
    };
    const input: CollateInput = { source: ART, state: "ok", listings: file("bmoreart", [listing({ title: "Rohan Thomas talk", start: "2026-10-23T18:00", venue: "The Hall", address: "1 Main St, Baltimore, MD 21201", primaryUrls: [{ n: 84, url: ROHAN }], sourceText: "Rohan Thomas talk" })]) };
    const first = await collate(reading, WEEKEND, [input]);
    expect(first.counts).toMatchObject({ curatorDetailReads: 1, curatorDetailsReused: 0 });
    expect(files.readDetail(WEEKEND.fri, ROHAN)).toMatchObject({ url: ROHAN, readAt: "2026-10-23T08:30:00.000Z", pictures: [{ n: 1, url: "https://bmoreart.test/rohan.png" }] });
    // Twenty-three hours on: taken as kept, no read of it.
    reads.length = 0;
    now = new Date("2026-10-24T07:30:00Z");
    const again = await collate(reading, WEEKEND, [input]);
    expect(again.counts).toMatchObject({ curatorDetailReads: 0, curatorDetailsReused: 1 });
    expect(reads.filter((r) => r.includes("bmoreart.test"))).toEqual([]);
    // Its picture's bytes among the candidates, as the page's tab had them.
    expect(fetched.map((f) => f.src)).not.toContain("https://bmoreart.test/rohan.png");
    // A day on: read again, and kept anew.
    now = new Date("2026-10-24T08:31:00Z");
    const later = await collate(reading, WEEKEND, [input]);
    expect(later.counts).toMatchObject({ curatorDetailReads: 1, curatorDetailsReused: 0 });
    expect(files.readDetail(WEEKEND.fri, ROHAN)!.readAt).toBe("2026-10-24T08:31:00.000Z");
    // Another page's address is never this one's keeping.
    expect(files.readDetail(WEEKEND.fri, `${ROHAN}&x=1`)).toBeNull();
    // A keeping that names another address than the one it is kept under is none.
    files.writeDetail(WEEKEND.fri, `${ROHAN}&y=1`, { url: "https://bmoreart.test/events/other", readAt: "2026-10-24T08:31:00.000Z", page: pictured, pictures: [] });
    expect(files.readDetail(WEEKEND.fri, `${ROHAN}&y=1`)).toBeNull();
  });

  it("gives the blurb every curator's page's words", async () => {
    const SECOND = "https://second.test/events/14-pictures?instance=2";
    const users: string[] = [];
    const reading = {
      ...deps(async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [{ ids: ["bmoreart:0", "second:0"], reason: "one show" }], standing: [] } : isCheck(call.schema) ? CHECKED_OK : (users.push(call.user), { blurb: "A closing reception.", place: "Willow Street Gallery" }))),
      read: (async (_r: unknown, _p: string, url: string) => (url === ROHAN ? { ok: true, finalUrl: url, title: "x", warnings: [], extracted: page("Rohan Thomas paints memory.") } : url === SECOND ? { ok: true, finalUrl: url, title: "y", warnings: [], extracted: { ...page("A second curator's words: layered mark-making."), finalUrl: SECOND } } : { ok: false, error: { code: "upstream", message: "nope" } })) as never,
    };
    const row = (src: string, url: string) => listing({ title: "14 Pictures by Rohan Thomas | Closing Reception", start: "2026-10-23T18:00", venue: "Willow Street Gallery", primaryUrls: [{ n: 1, url }], sourceText: "14 Pictures" });
    await collate(reading, WEEKEND, [
      { source: ART, state: "ok", listings: file("bmoreart", [row("bmoreart", ROHAN)]) },
      { source: { ...source("second", "https://second.test/events"), kind: "page" }, state: "ok", listings: file("second", [row("second", SECOND)]) },
    ]);
    const blurb = users.find((u) => u.includes("Rohan Thomas paints memory."))!;
    expect(blurb).toContain("layered mark-making");
  });

  it("keeps a listing's own address over its page's, and says nothing of a page that states none", async () => {
    const own = await run(venueBlock, { venue: "Willow Street Gallery", address: "805 E Baltimore St, Baltimore, MD 21202" });
    expect(own.asked).toEqual([["Willow Street Gallery", "805 E Baltimore St, Baltimore, MD 21202"]]);
    expect(own.counts.detailAddressesParsed).toBe(0);
    reads.length = 0;
    const none = await run("14 Pictures by Rohan Thomas | Closing Reception. Viewings by appointment.");
    expect(none.asked).toEqual([["Willow Street Gallery", null]]);
    expect(none.counts).toMatchObject({ curatorDetailReads: 1, detailAddressesParsed: 0 });
    expect(none.issue.happenings).toHaveLength(1);
  });

  it("counts what a lookup reached: a stated address put to its hit, a hit contradicted, the Census's silence by point", async () => {
    const reading = {
      ...deps(model),
      place: async () => ({ id: 9, address: "places:x", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", matched_at: "x", source: "census", name: null, formatted_address: "1 Main St, Baltimore, MD 21201, USA", google_place_id: null, maps_url: null, inCity: true, county: "boundary", tested: true, contradicted: "805 E Baltimore St, Baltimore, MD 21202, USA", boundaryAt: "stated" }) as never,
    };
    const { counts } = await collate(reading, WEEKEND, inputs);
    expect(counts).toMatchObject({ placesTestedAgainstAddress: 2, placesContradicted: 2, censusUnansweredAt: "stated 2", cityByBoundary: 2 });
  });

  it("reads every calendar curator's event page once, even with its own links, and never an article list's own article again", async () => {
    const both = [
      { source: ART, state: "ok", listings: file("bmoreart", [listing({ title: "Late Show", start: "2026-10-23T21:00", venue: "The Hall", address: "1 Main St, Baltimore, MD 21201", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/late-show?instance=1" }, { n: 2, url: "https://hall.test/late-show" }], sourceText: "Late Show" })]) },
      { source: { ...source("guide", "https://guide.test/weekend"), kind: "article-list" as const }, state: "ok", listings: file("guide", [listing({ title: "Late Show", start: "2026-10-23T21:00", venue: "The Hall", address: "1 Main St, Baltimore, MD 21201", primaryUrls: [{ n: 1, url: "https://guide.test/weekend/2026-10-23-things-to-do" }, { n: 2, url: "https://hall.test/late-show" }], sourceText: "Late Show" })]) },
    ] as CollateInput[];
    await collate({ ...deps(model), read: (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), { ok: false, error: { code: "upstream", message: "nope" } })) as never }, WEEKEND, both);
    expect(reads.filter((r) => r.includes("bmoreart.test"))).toEqual(["anon https://bmoreart.test/events/late-show?instance=1"]);
    // A curator's link that is no event's page (its calendar, its home) is not read for a listing with its own links.
    reads.length = 0;
    const listOnly = [{ ...both[0]!, listings: file("bmoreart", [listing({ title: "Late Show", start: "2026-10-23T21:00", venue: "The Hall", address: "1 Main St, Baltimore, MD 21201", primaryUrls: [{ n: 1, url: "https://bmoreart.test/" }, { n: 2, url: "https://hall.test/late-show" }], sourceText: "Late Show" })]) }];
    await collate({ ...deps(model), read: (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), { ok: false, error: { code: "upstream", message: "nope" } })) as never }, WEEKEND, listOnly);
    expect(reads.some((r) => r.includes("bmoreart.test"))).toBe(false);
    expect(reads.some((r) => r.includes("guide.test"))).toBe(false);
  });
});

/**
 * The manager's rulings on the Afghan Whigs card (0e4bfbe): its description ended "Tickets are $42."; and a blurb is to
 * carry the voice its own material writes in, every fact still the sources'.
 */
describe("a card's words: no prices, and the register of its own material", () => {
  it("tells the blurb and the description so, both", () => {
    for (const { system } of [blurbPrompt("Afghan Whigs", ["x"], null), descriptionPrompt("Afghan Whigs", ["x"], "", 300, true, null)]) {
      expect(system).toContain("No prices, fees, ticket tiers or discounts, ever, and no \"tickets are $…\": a happening its sources say is free may say so in two words at most.");
      expect(system).toContain("Write in the register of the happening's own material: when its page or its curator writes with a distinctive voice (wry, grand, plain, breathless, reverent), let the description carry that voice and a phrase or two of its own wording, while every fact stays the sources'; a flat source gets a plain description; never first person as the organiser, never a quotation mark around borrowed phrasing, never a tone the sources do not have.");
    }
  });

  it("asks a blurb that states a price once more, and cuts a price's sentence before the card prints it", async () => {
    const users: string[] = [];
    const priced: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (schema.includes('"groups"')) return { groups: [], standing: [] };
      if (isCheck(call.schema)) return CHECKED_OK;
      if (schema.includes('"choice"')) return { choice: 1 };
      if (schema.includes('"redundant"')) return { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 } };
      if (schema.includes('"description":{"type"')) return { description: "The Afghan Whigs bring Gentlemen-era fury to the Soundstage. Tickets are $42." };
      users.push(call.user);
      return { blurb: "The Afghan Whigs bring Gentlemen-era fury to the Soundstage. Tickets are $42." };
    };
    const { issue, counts } = await collate(deps(priced), WEEKEND, [inputs[2]!]);
    // Asked once more with the reason, the first kept when the second is no better.
    expect(users.filter((u) => u.includes('it states a price ("$4')).length).toBeGreaterThan(0);
    for (const card of issue.happenings) expect(card.blurb).toBe("The Afghan Whigs bring Gentlemen-era fury to the Soundstage.");
    expect(counts.pricesCut).toBeGreaterThan(0);
  });

  it("has the check ask again for words that are nothing but a price, and takes the words without it", async () => {
    const asked: string[] = [];
    const priced: Ask = async (call) => {
      const schema = JSON.stringify(call.schema);
      if (schema.includes('"groups"')) return { groups: [], standing: [] };
      if (isCheck(call.schema)) return CHECKED_OK;
      if (schema.includes('"choice"')) return { choice: 1 };
      if (schema.includes('"redundant"')) return { title: null, redundant: [], crop: { x: 0, y: 0, w: 1, h: 1 } };
      if (schema.includes('"description":{"type"')) return (asked.push(call.user), { description: call.user.includes("it states a price") ? "The Afghan Whigs play the Fells Point pier." : "Tickets are $42." });
      return { blurb: "Tickets are $42." };
    };
    const { issue } = await collate(deps(priced), WEEKEND, [inputs[2]!]);
    expect(asked.some((u) => u.includes('it states a price ("$42")'))).toBe(true);
    expect(issue.happenings.map((h) => h.blurb)).toEqual(["The Afghan Whigs play the Fells Point pier."]);
  });

  it("names a price, never free, and keeps every sentence when each states one", () => {
    expect(priceProblem("Tickets are $42.")).toMatch(/it states a price \("\$4/);
    expect(priceProblem("A $5 suggested donation.")).not.toBeNull();
    expect(priceProblem("Early-bird pricing ends Friday.")).not.toBeNull();
    expect(priceProblem("Ten dollars at the door, or 10 dollars online.")).not.toBeNull();
    expect(priceProblem("Students get a discount.")).not.toBeNull();
    expect(priceProblem("A sliding scale applies.")).not.toBeNull();
    expect(priceProblem("It's free.")).toBeNull();
    expect(priceProblem("Free admission; all ages.")).toBeNull();
    expect(priceProblem("A 21+ show with three bands.")).toBeNull();
    expect(withoutPrices("A loud night. Tickets are $42. Doors early!")).toBe("A loud night. Doors early!");
    expect(withoutPrices("Tickets are $42.")).toBe("Tickets are $42.");
    expect(withoutPrices("A quiet reading. It's free.")).toBe("A quiet reading. It's free.");
  });

  /** Card 10: the composer Florence Price, refused as "it states a price ("Price")" in the writer's test. */
  it("takes a capitalised Price after a given name, or one its sources name so, as a name, never a price", () => {
    const line = "The Harbor Quartet plays Florence Price's String Quartet No. 1 and Ravel.";
    expect(priceProblem(line)).toBeNull();
    expect(priceProblem("Leontyne Price sang Aida here.")).toBeNull();
    expect(withoutPrices(`${line} Doors early.`)).toBe(`${line} Doors early.`);
    // Its sources naming her, her surname alone within a sentence is hers too.
    const sources = ["Harbor Quartet: Florence Price and Ravel, in the sculpture court."];
    expect(priceProblem("The program pairs Price's first quartet with Ravel.", sources)).toBeNull();
    expect(priceProblem("The program pairs Price's first quartet with Ravel.")).toMatch(/it states a price \("Price"\)/);
    expect(withoutPrices("The program pairs Price's first quartet with Ravel. Tickets are $20.", sources)).toBe("The program pairs Price's first quartet with Ravel.");
    // A price is a price still: a sum, the word itself, one opening a sentence.
    expect(priceProblem("Florence Price's quartet; tickets are $20.", sources)).toMatch(/\$20/);
    expect(priceProblem("The price is right for families.", sources)).not.toBeNull();
    expect(priceProblem("Price: pay what you can.", sources)).not.toBeNull();
  });
});

/**
 * The Save Your Soul card (the manager's ruling, f77a7c1): Balt Show Place's only link was its own listing, so row 1
 * led with baltshowplace.tumblr.com and the registry row was recorded on tumblr.com (row 2939). A curator's listing is
 * never a main link: with no page of its own, the venue's site from the Places hit, else none.
 */
describe("a card with no page of its own", () => {
  const SHOWPLACE = { ...source("baltshowplace", "https://baltshowplace.tumblr.com/"), kind: "rss" as const };
  const soul = (website: string | null, seed: (store: Store) => void = () => {}, more: object = {}) => {
    const reading = {
      ...deps(model),
      place: async () => ({ address: "places:x", state: "placed", matched_address: null, lat: 39.28, lon: -76.63, geoid: "24510", matched_at: "x", source: "places", name: "Lithuanian Hall", formatted_address: "851 Hollins St, Baltimore, MD 21201, USA", google_place_id: "g7", maps_url: "https://maps.test/?cid=7", inCity: true, county: "coordinates", ...(website ? { website } : {}) }) as never,
      ...more,
    };
    const input: CollateInput = { source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Save Your Soul", start: "2026-10-23T21:00", venue: "Lithuanian Hall", primaryUrls: (more as { links?: Listing["primaryUrls"] }).links ?? [], sourceText: "Save Your Soul. 9PM @ Lithuanian Hall" })]) };
    const store = new Store(join(dir, `registry-${website ? "site" : "none"}-${Math.random().toString(36).slice(2)}.sqlite`));
    seed(store);
    return collate({ ...reading, store }, WEEKEND, [input]).then((made) => ({ ...made, rows: store.bmoretgifHappeningsByHost(website ? "lithuanianhall.test" : ""), close: () => store.close() }));
  };

  it("takes its venue's site for its main link, never its curator's listing, and records it so", async () => {
    const made = await soul("https://www.lithuanianhall.test/");
    try {
      const card = made.issue.happenings[0]!;
      expect(card).toMatchObject({ primaryUrl: "https://www.lithuanianhall.test/", primaryFrom: "venue-site" });
      // Its place's point, as the lookup placed it (plan e057b71).
      expect(card.coords).toEqual({ lat: 39.28, lng: -76.63 });
      expect(card.row1!.map((l) => l.kind)).toEqual(["primary", "place"]);
      expect(card.row1![0]).toMatchObject({ url: "https://www.lithuanianhall.test/" });
      expect(card.secondary).toEqual([{ source: "baltshowplace", url: "https://baltshowplace.tumblr.com/" }]);
      expect(made.rows.map((r) => [r.title, r.primary_url])).toEqual([["Save Your Soul", "https://www.lithuanianhall.test/"]]);
      expect(made.counts).toMatchObject({ mainLinksFromVenueSite: 1, mainLinksNone: 0 });
    } finally {
      made.close();
    }
  });

  /** The owner's run-57 feedback (a5c0cfd (c)): the record knew it (row 3049), by the venue's site found later. */
  it("is the record's standing row once its venue's site is known: left out to the standing section, or shown when starred", async () => {
    let record = 0;
    const seed = (place: number | null) => (store: Store) => {
      record = store.addBmoretgifHappening({ sponsor_host: "lithuanianhall.test", title: "SAVE YOUR SOUL", first_seen: "2026-10-02", last_seen: "2026-10-02", kind: "standing", primary_url: "https://www.lithuanianhall.test/friday-nights", ticket_url: null, youtube_url: null, place_id: place, decided_by: "record", notes: null });
      store.saveBmoretgifRepeat(record, { recurs: "monthly", weekdays: ["Fri"], ordinal: "fourth", time: "21:00", since: null, through: null, except: null, words: "monthly fourth Fri 9p", link: "https://www.lithuanianhall.test/friday-nights", link_checked_at: null, link_alive: null, decided_by: "record" });
    };
    const made = await soul("https://www.lithuanianhall.test/", seed(null));
    try {
      expect(made.issue.happenings).toEqual([]);
      expect(made.issue.excluded).toEqual([expect.objectContaining({ title: "Save Your Soul", reason: "standing", detail: "the record's standing section: “monthly fourth Fri 9p”" })]);
      expect(made.issue.standing!.map((s) => [s.title, s.from])).toEqual([["SAVE YOUR SOUL", "record"]]);
      expect(made.counts).toMatchObject({ standingLate: 1, excludedStanding: 1, recordRowsSighted: 1, standingFromRecord: 0 });
      expect(made.counts.checkFixes).toContain("standing record 1");
      expect(made.rows.find((r) => r.title === "Save Your Soul")).toMatchObject({ kind: "standing" });
    } finally {
      made.close();
    }
    // Starred, it is shown, marked by its repeat.
    const starred = await soul("https://www.lithuanianhall.test/", seed(null), { starredSources: ["baltshowplace"] });
    try {
      expect(starred.issue.happenings[0]).toMatchObject({ title: "Save Your Soul", recurs: "monthly", dayLabel: "Fri 9p · monthly" });
      expect(starred.counts).toMatchObject({ standingLate: 0, standingShown: 1 });
    } finally {
      starred.close();
    }
    // With no site of its venue, by its place: the record's row at the place its lookup found.
    let placeId = 0;
    const atPlace = (store: Store) => {
      placeId = store.saveBmoretgifPlace({ address: "places:lith", state: "placed", matched_address: null, lat: 39.28, lon: -76.63, geoid: "24510", source: "places" } as never);
      seed(placeId)(store);
    };
    const placed = { place: async () => ({ id: placeId, address: "places:lith", state: "placed", matched_address: null, lat: 39.28, lon: -76.63, geoid: "24510", matched_at: "x", source: "places", name: "Lithuanian Hall", formatted_address: null, google_place_id: "g7", maps_url: "https://maps.test/?cid=7", inCity: true, county: "coordinates" }) as never };
    const byPlace = await soul(null, atPlace, placed);
    try {
      expect(byPlace.issue.excluded).toEqual([expect.objectContaining({ title: "Save Your Soul", reason: "standing" })]);
      expect(byPlace.counts.standingLate).toBe(1);
    } finally {
      byPlace.close();
    }
    // Its main link another site's: the venue's site, found by its place, all the same.
    const TICKETS = "https://www.eventbrite.com/e/save-your-soul-1";
    const ticketPage = { title: "Save Your Soul Tickets", finalUrl: TICKETS, text: "Save Your Soul\nFriday, October 23, 2026, 9:00 PM\nLithuanian Hall\nGeneral admission $10", links: [], images: [] };
    const reading = (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), url === TICKETS ? { ok: true, finalUrl: url, title: ticketPage.title, warnings: [], extracted: ticketPage } : { ok: false, error: { code: "upstream", message: "nope" } })) as never;
    const linked = await soul("https://www.lithuanianhall.test/", seed(null), { links: [{ n: 1, url: TICKETS }], read: reading });
    try {
      expect(linked.issue.excluded).toEqual([expect.objectContaining({ title: "Save Your Soul", reason: "standing", url: TICKETS })]);
      expect(linked.counts.standingLate).toBe(1);
    } finally {
      linked.close();
    }
    // Another place, no site: a one-off as before.
    const elsewhere = await soul(null, (store) => {
      store.saveBmoretgifPlace({ address: "places:lith", state: "placed", matched_address: null, lat: 39.28, lon: -76.63, geoid: "24510", source: "places" } as never);
      seed(store.saveBmoretgifPlace({ address: "places:other", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", source: "places" } as never))(store);
      placeId = store.bmoretgifPlace("places:lith")!.id;
    }, placed);
    try {
      expect(elsewhere.issue.happenings.map((h) => h.title)).toEqual(["Save Your Soul"]);
      expect(elsewhere.counts.standingLate).toBe(0);
    } finally {
      elsewhere.close();
    }
  });

  /** 1bcf553 (i): GBDSA's P.O.C. Happy Hour, its own Wix page a series: its later day its page's repeat. */
  it("is standing on its own page's series, its later day the evidence", async () => {
    const OWN = "https://gbdsa.test/event-details/poc-happy-hour";
    const asks: string[] = [];
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"recurs"') && JSON.stringify(call.schema).includes('"evidence"') ? (asks.push(call.user), { standing: true, recurs: "monthly", evidence: "page", quote: null, reason: "its page lists it again" }) : model(call));
    const input: CollateInput = { source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "POC Happy Hour", start: "2026-10-23T18:00", venue: "The Bar", primaryUrls: [{ n: 1, url: OWN }], sourceText: "POC Happy Hour. 6PM @ The Bar" })]) };
    const page = { title: "POC Happy Hour | GBDSA", finalUrl: OWN, text: "POC Happy Hour\n2 Times Fri, Oct 23 - Fri, Nov 20\nFriday, October 23, 2026, 6 PM\nThe Bar", links: [], images: [] };
    const read = (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), url === OWN ? { ok: true, finalUrl: url, title: page.title, warnings: [], extracted: page } : { ok: false, error: { code: "upstream", message: "nope" } })) as never;
    const { issue, counts } = await collate({ ...deps(ask), read }, WEEKEND, [input]);
    expect(asks).toHaveLength(1);
    expect(issue.excluded).toEqual([expect.objectContaining({ title: "POC Happy Hour", reason: "standing" })]);
    expect(issue.standing).toEqual([expect.objectContaining({ title: "POC Happy Hour", words: "monthly fourth Fri 6p" })]);
    expect(counts.standingLate).toBe(1);
  });

  /** Friday Nite Smorgasbord (030a00d): its own words, Old Major's events page found late, say it repeats. */
  it("is standing on its own page's words found after the judgment, asked once", async () => {
    const OWN = "https://oldmajor.test/events/smorgasbord";
    const asks: string[] = [];
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"recurs"') && JSON.stringify(call.schema).includes('"evidence"') ? (asks.push(call.user), { standing: true, recurs: "weekly", evidence: "words", quote: call.user.includes("every Friday") ? "every Friday" : "Join us on Fridays for Smorgasbord Night", reason: "its page says so" }) : model(call));
    const input: CollateInput = { source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Friday Nite Smorgasbord", start: "2026-10-23T18:00", venue: "Old Major", primaryUrls: [{ n: 1, url: OWN }], sourceText: "Friday Nite Smorgasbord. 6PM @ Old Major" })]) };
    const read = (text: string) => (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), url === OWN ? { ok: true, finalUrl: url, title: "Friday Nite Smorgasbord | Old Major", warnings: [], extracted: { title: "Friday Nite Smorgasbord | Old Major", finalUrl: url, text, links: [], images: [] } } : { ok: false, error: { code: "upstream", message: "nope" } })) as never;
    const store = new Store(join(dir, "registry-smorgasbord.sqlite"));
    const { issue, counts } = await collate({ ...deps(ask), store, read: read("Friday Nite Smorgasbord\nFriday, October 23, 2026, 6 PM\nJoin us on Fridays for Smorgasbord Night at Old Major!") }, WEEKEND, [input]);
    try {
      // Its registry row standing, its repeat judged.
      const row = store.bmoretgifHappeningsByHost("oldmajor.test").find((r) => r.title === "Friday Nite Smorgasbord")!;
      expect(row.kind).toBe("standing");
      expect(store.bmoretgifRepeat(row.id)).toMatchObject({ recurs: "weekly", words: "weekly Fri 6p" });
    } finally {
      store.close();
    }
    expect(asks).toHaveLength(1);
    expect(asks[0]).toContain("Join us on Fridays");
    expect(issue.happenings).toEqual([]);
    expect(issue.excluded).toEqual([expect.objectContaining({ title: "Friday Nite Smorgasbord", reason: "standing", detail: "its page says so: “Join us on Fridays for Smorgasbord Night”" })]);
    expect(issue.standing).toEqual([expect.objectContaining({ title: "Friday Nite Smorgasbord", words: "weekly Fri 6p", starts: ["2026-10-23T18:00"], from: "collation" })]);
    expect(counts).toMatchObject({ standingLate: 1, excludedStanding: 1 });
    // Its own page silent on any repeat: nothing asked, a one-off as before.
    asks.length = 0;
    const once = await collate({ ...deps(ask), read: read("Friday Nite Smorgasbord\nFriday, October 23, 2026, 6 PM\nKaraoke, reading and board games.") }, WEEKEND, [input]);
    expect(asks).toEqual([]);
    expect(once.issue.happenings.map((h) => h.title)).toEqual(["Friday Nite Smorgasbord"]);
    expect(once.counts.standingLate).toBe(0);
    // Judged standing already, by its listing's words, and shown, starred: not judged again.
    asks.length = 0;
    const said = { ...input, listings: file("baltshowplace", [listing({ title: "Friday Nite Smorgasbord", start: "2026-10-23T18:00", venue: "Old Major", primaryUrls: [{ n: 1, url: OWN }], sourceText: "Friday Nite Smorgasbord, every Friday. 6PM @ Old Major" })]) };
    const shown = await collate({ ...deps(ask), starredSources: ["baltshowplace"], read: read("Friday Nite Smorgasbord\nFriday, October 23, 2026, 6 PM\nJoin us on Fridays for Smorgasbord Night at Old Major!") }, WEEKEND, [said]);
    expect(asks).toHaveLength(1);
    expect(shown.issue.happenings[0]).toMatchObject({ recurs: "weekly" });
    expect(shown.counts).toMatchObject({ standingShown: 1, standingLate: 0 });
    // A run reaching another weekend is no standing night, whatever its page says.
    asks.length = 0;
    const run = { ...input, listings: file("baltshowplace", [listing({ title: "Friday Nite Smorgasbord", start: "2026-10-23T18:00", end: "2026-11-20", oneWeekend: false, occurs: "performances", weekendStarts: ["2026-10-23T18:00"], venue: "Old Major", primaryUrls: [{ n: 1, url: OWN }], sourceText: "Friday Nite Smorgasbord. 6PM @ Old Major" })]) };
    const ran = await collate({ ...deps(ask), read: read("Friday Nite Smorgasbord\nFriday, October 23, 2026, 6 PM\nJoin us on Fridays for Smorgasbord Night at Old Major!") }, WEEKEND, [run]);
    expect(ran.issue.happenings[0]).toMatchObject({ section: "multi-weekend" });
    expect(asks).toEqual([]);
  });

  it("has none, its place alone in row 1, when its venue gives no site or only a social page; and says so", async () => {
    for (const website of [null, "https://www.instagram.com/lithuanianhall/"]) {
      const made = await soul(website);
      try {
        const card = made.issue.happenings[0]!;
        expect(card.primaryUrl).toBeNull();
        expect(card.primaryFrom).toBeUndefined();
        expect(card.row1!.map((l) => l.kind)).toEqual(["place"]);
        expect(made.counts).toMatchObject({ mainLinksFromVenueSite: 0, mainLinksNone: 1 });
        expect(card.flags?.find((f) => f.kind === "no-own-page")?.reason ?? "no page of its own was found: it has no main link").toBe("no page of its own was found: it has no main link");
      } finally {
        made.close();
      }
    }
    // Recorded with no main link: no host, no page.
    const again = await soul(null);
    try {
      expect(again.rows.map((r) => [r.title, r.sponsor_host, r.primary_url])).toEqual([["Save Your Soul", "", null]]);
    } finally {
      again.close();
    }
  });
});

/**
 * The candle-making workshop (the manager's ruling d5003cb): BmoreArt's listing carried its series' end, a week on,
 * while its own words state one day, "October 25, 2026, 3-6pm"; the card sat in multi-weekend "through" the series.
 */
describe("a stated single day over a structured span", () => {
  const workshop = (sourceText: string) =>
    collate(deps(model), WEEKEND, [{ source: { ...source("bmoreart", "https://bmoreart.test/events"), kind: "page" }, state: "ok", listings: file("bmoreart", [listing({ title: "Candle Making Workshop", start: "2026-10-25T15:00", end: "2026-11-01T18:00", occurs: "performances", weekendStarts: ["2026-10-25T15:00"], oneWeekend: false, venue: "Making Space Bmore", address: "709 N Howard St, Baltimore, MD 21201", sourceText })]) }]);

  it("makes it one-weekend, ending that day, the series' span kept for the blurb", async () => {
    const { issue, counts } = await workshop("Candle Making Workshop. Sunday, October 25, 2026, 3-6pm. Part of the Atlantic Bee series.");
    expect(issue.happenings[0]).toMatchObject({ section: "one-weekend", start: "2026-10-25T15:00", end: "2026-10-25T18:00", seriesThrough: "2026-11-01" });
    expect(issue.happenings[0]!.through).toBeUndefined();
    expect(counts.spansCutToStatedDay).toBe(1);
  });

  it("keeps a run its own page dates into another weekend, whatever one line states", async () => {
    const own = "https://atlanticbee.test/events/candles";
    const ev = (startDate: string) => ({ name: "Candle Making Workshop", startDate, endDate: null, venue: null, address: null, offers: [], url: null });
    const reading = {
      ...deps(model),
      read: (async (_r: unknown, _p: string, url: string) => (url === own ? { ok: true, finalUrl: url, title: "Candle Making Workshop", warnings: [], extracted: { title: "Candle Making Workshop", finalUrl: url, text: "Candle Making Workshop. October 25, 2026, 3-6pm. Again November 1.", links: [], images: [], events: [ev("2026-10-25T15:00:00-04:00"), ev("2026-11-01T15:00:00-05:00")] } } : { ok: false, error: { code: "upstream", message: "nope" } })) as never,
    };
    const { issue, counts } = await collate(reading, WEEKEND, [{ source: { ...source("bmoreart", "https://bmoreart.test/events"), kind: "page" }, state: "ok", listings: file("bmoreart", [listing({ title: "Candle Making Workshop", start: "2026-10-25T15:00", end: "2026-11-01T18:00", occurs: "performances", weekendStarts: ["2026-10-25T15:00"], oneWeekend: false, venue: "Making Space Bmore", address: "709 N Howard St, Baltimore, MD 21201", primaryUrls: [{ n: 1, url: own }], sourceText: "Candle Making Workshop. October 25, 2026, 3-6pm." })]) }]);
    expect(issue.happenings[0]).toMatchObject({ section: "multi-weekend" });
    expect(counts.spansCutToStatedDay).toBe(0);
  });

  it("keeps a run whose words state no single day with its hours", async () => {
    const { issue, counts } = await workshop("Candle Making Workshop. Sundays through November 1.");
    expect(issue.happenings[0]).toMatchObject({ section: "multi-weekend", through: "2026-11-01" });
    expect(issue.happenings[0]!.seriesThrough).toBeUndefined();
    expect(counts.spansCutToStatedDay).toBe(0);
  });
});

/**
 * The Crazy Apes card (the manager's ruling fa47d4e): its search guessed zenwest.com/events, cited by nothing, while the
 * venue's real site (its Places hit's website) has the show's own block; and the candle-making workshop (d5003cb): its
 * curator's page links its organiser's list, "Learn more", where its block and its RSVP form are.
 */
describe("a block naming it on its venue's or organiser's list", () => {
  const ZEN = "https://zenwest-baltimore.test/";
  const ZEN_EVENTS = "https://zenwest-baltimore.test/baltimore-towson-zen-west-events";
  const zenPlace = { address: "places:x", state: "placed", matched_address: null, lat: 39.35, lon: -76.61, geoid: "24510", matched_at: "x", source: "places", name: "Zen West", formatted_address: "5916 York Rd, Baltimore, MD 21212, USA", google_place_id: "gz", maps_url: null, inCity: true, county: "coordinates", website: ZEN };
  const pages: Record<string, TgifExtracted> = {
    [ZEN]: { title: "Zen West", finalUrl: ZEN, text: "Zen West ⟦1⟧ Events ⟦2⟧ Menu", links: [{ n: 1, url: ZEN_EVENTS, text: "Events" }, { n: 2, url: `${ZEN}menu`, text: "Menu" }], images: [] },
    [ZEN_EVENTS]: {
      title: "Events | Zen West",
      finalUrl: ZEN_EVENTS,
      text: "Upcoming\n\nTrivia Night\nThursday, October 22, 8PM\n\nCrazy Apes, Alive Internet Theory\nFriday, October 23 · DOORS 630PM · MUSIC @ 7PM\nWith Paulie Boy Blues ⟦4⟧ ⟦5⟧ Tickets\n\nKaraoke\nSaturday, October 24",
      links: [{ n: 4, url: "https://paulieboyblues.test/", text: "Paulie Boy Blues" }, { n: 5, url: "https://www.eventbrite.com/e/crazy-apes-1", text: "Tickets" }],
      images: [],
    },
  };
  const reading = (extra: Record<string, TgifExtracted> = {}) => ({
    ...deps(model),
    place: async () => zenPlace as never,
    read: (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), { ...pages, ...extra }[url] ? { ok: true, finalUrl: url, title: ({ ...pages, ...extra })[url]!.title, warnings: [], extracted: ({ ...pages, ...extra })[url] } : { ok: false, error: { code: "upstream", message: "nope" } })) as never,
  });
  const SHOWPLACE = { ...source("baltshowplace", "https://baltshowplace.tumblr.com/"), kind: "rss" as const };

  it("takes its venue's events page for its own page by its block, its words its own, its ticket link its companion", async () => {
    const { issue, counts } = await collate(reading(), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", sourceText: "Crazy Apes, Alive Internet Theory. 6:30PM @ Zen West" })]) }]);
    const card = issue.happenings[0]!;
    expect(card).toMatchObject({ primaryUrl: ZEN_EVENTS, primaryFrom: "venue", ticketUrl: "https://www.eventbrite.com/e/crazy-apes-1" });
    // Its block's show time over the listing's doors, the doors in row 2 (36ba15a).
    expect(card).toMatchObject({ start: "2026-10-23T19:00", dayLabel: "Fri 7p, doors 6:30p" });
    const material = files.readMaterial(WEEKEND.fri, card.id)!;
    expect(material).toMatchObject({ own: true });
    expect(material.texts[0]).toContain("MUSIC @ 7PM");
    expect(material.texts[0]).not.toContain("Trivia Night");
    // Its main link heads its links, the check's link 1 (run 53's Ink Spot Press: "not among the numbered links").
    expect(material.links[0]).toBe(ZEN_EVENTS);
    expect(material.links.filter((url) => url === ZEN_EVENTS)).toHaveLength(1);
    expect(counts).toMatchObject({ venueSiteReads: 1, venueListReads: 1, ownFromVenueBlock: 1 });
    expect(asked.filter((a) => a.schema === "describe").at(-1)!.user).toContain("MUSIC @ 7PM");
    expect(counts).toMatchObject({ descriptionsRewritten: 1, picturesChosenAgain: 0 });
    // Its venue's page's picture chosen among the card's, after them.
    const pictured = await collate(reading({ [ZEN_EVENTS]: { ...pages[ZEN_EVENTS]!, ogImage: "https://fishbowl.test/thumb.png" } as TgifExtracted }), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", sourceText: "Crazy Apes, Alive Internet Theory. 6:30PM @ Zen West" })]) }]);
    expect(pictured.issue.happenings[0]!.image).toMatchObject({ from: "primary", source: "venue" });
    expect(pictured.counts).toMatchObject({ descriptionsRewritten: 1, picturesChosenAgain: 1 });
    // A list's pictures are others' too: after the card's own, which the choice takes first.
    const own = await collate(reading({ [ZEN_EVENTS]: { ...pages[ZEN_EVENTS]!, ogImage: "https://fishbowl.test/thumb.png" } as TgifExtracted }), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", sourceText: "Crazy Apes, Alive Internet Theory. 6:30PM @ Zen West", images: [img(1, "https://bmoreart.test/curator.png")] })]) }]);
    expect(own.issue.happenings[0]!.image).toMatchObject({ from: "secondary", source: "baltshowplace" });
  });

  it("puts a main link found after its links were gathered first, dropping its later copy, and leaves a list it heads as it was", () => {
    expect(mainLinkFirst(["https://a.test/", ZEN_EVENTS, "https://b.test/"], ZEN_EVENTS)).toEqual([ZEN_EVENTS, "https://a.test/", "https://b.test/"]);
    expect(mainLinkFirst(["https://a.test/"], ZEN_EVENTS)).toEqual([ZEN_EVENTS, "https://a.test/"]);
    expect(mainLinkFirst([ZEN_EVENTS, "https://a.test/"], ZEN_EVENTS)).toEqual([ZEN_EVENTS, "https://a.test/"]);
    expect(mainLinkFirst(["https://a.test/"], null)).toEqual(["https://a.test/"]);
    expect(mainLinkFirst(["https://a.test/"], "mailto:tours@a.test")).toEqual(["https://a.test/"]);
    expect(mainLinkFirst(Array.from({ length: MATERIAL_LINKS }, (_, n) => `https://a.test/${n}`), ZEN_EVENTS)).toHaveLength(MATERIAL_LINKS);
  });

  it("reads its venue's home page as its list when the site links no events page", async () => {
    const onHome = { [ZEN]: { ...pages[ZEN]!, text: "Zen West\n\nCrazy Apes, Alive Internet Theory\nFriday, October 23 · MUSIC @ 7PM", links: [] } };
    const { issue } = await collate(reading(onHome), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", sourceText: "Crazy Apes. 6:30PM @ Zen West" })]) }]);
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: ZEN, primaryFrom: "venue" });
  });

  it("takes none from a list that names it on no day of this weekend", async () => {
    const moved = { [ZEN_EVENTS]: { ...pages[ZEN_EVENTS]!, text: "Crazy Apes, Alive Internet Theory\nFriday, November 13 · DOORS 630PM" } };
    const { issue, counts } = await collate(reading(moved), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", sourceText: "Crazy Apes. 6:30PM @ Zen West" })]) }]);
    expect(issue.happenings[0]!.primaryFrom).not.toBe("venue");
    expect(counts.ownFromVenueBlock).toBe(0);
  });

  it("takes its organiser's list, linked as \"learn more\" from its curator's page, over its venue's home page, its form the companion", async () => {
    const ART = { ...source("bmoreart", "https://bmoreart.test/events"), kind: "page" as const };
    const EVENT = "https://bmoreart.test/events/candle-making?instance=1";
    const BEES = "https://atlanticbee.test/events";
    const FORM = "https://docs.google.com/forms/d/e/candles/viewform";
    const organiser = {
      [EVENT]: { title: "Candle Making Workshop | BmoreArt", finalUrl: EVENT, text: "Candle Making Workshop. ⟦1⟧ Learn more ⟦2⟧ RSVP", links: [{ n: 1, url: BEES, text: "Learn more" }, { n: 2, url: FORM, text: "RSVP" }], images: [] },
      [BEES]: { title: "Events | Atlantic Bee", finalUrl: BEES, text: "Workshops\n\nCandle Making\nSunday, October 25, 3-6pm, at Making Space Bmore ⟦3⟧ Sign up\n\nWillow Weaving\nThursday, October 29", links: [{ n: 3, url: FORM, text: "Sign up" }], images: [] },
    };
    const { issue, counts } = await collate({ ...reading(organiser), place: async () => ({ ...zenPlace, name: "Making Space Bmore", website: "https://makingspace.test/" }) as never }, WEEKEND, [{ source: ART, state: "ok", listings: file("bmoreart", [listing({ title: "Candle Making Workshop", start: "2026-10-25T15:00", venue: "Making Space Bmore", primaryUrls: [{ n: 9, url: EVENT }], sourceText: "Candle Making Workshop" })]) }]);
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: BEES, primaryFrom: "venue", ticketUrl: FORM });
    expect(counts.ownFromVenueBlock).toBe(1);
    // The organiser's list first: the venue's site is never read once its block is found there.
    expect(reads).toContain(`anon ${BEES}`);
    expect(reads.some((r) => r.includes("makingspace.test"))).toBe(false);
  });

  it("names its block by most of its title's words or two of its acts, with a day of this weekend", () => {
    const list = "Upcoming\n\nCrazy Apes, Alive Internet Theory\nFriday, October 23 · ⟦5⟧ Tickets\n\nKaraoke\nSaturday, October 24";
    expect(happeningBlock(list, "Crazy Apes, Alive Internet Theory", [], WEEKEND)).toEqual({ text: "Crazy Apes, Alive Internet Theory\nFriday, October 23 · ⟦5⟧ Tickets", links: [5] });
    expect(happeningBlock("Paulie Boy Blues and Crazy Apes\nOctober 23, 7pm", "Zen West Friday Show", ["Paulie Boy Blues", "Crazy Apes"], WEEKEND)!.text).toContain("October 23");
    expect(happeningBlock("Paulie Boy Blues\nOctober 23, 7pm", "Zen West Friday Show", ["Paulie Boy Blues", "Crazy Apes"], WEEKEND)).toBeNull();
    expect(happeningBlock("Crazy Apes, Alive Internet Theory\nFriday, November 13", "Crazy Apes, Alive Internet Theory", [], WEEKEND)).toBeNull();
    expect(happeningBlock("Karaoke\nSaturday, October 24", "Crazy Apes, Alive Internet Theory", [], WEEKEND)).toBeNull();
    // A page's text as the reader gives it, a blank line between every line: the block ends at the next item still.
    expect(happeningBlock("Crazy Apes, Alive Internet Theory\n\nFriday, October 23\n\n⟦5⟧ Tickets\n\nKaraoke\n\nSaturday, October 24", "Crazy Apes, Alive Internet Theory", [], WEEKEND)!.text).toBe("Crazy Apes, Alive Internet Theory\n\nFriday, October 23\n\n⟦5⟧ Tickets");
    // One dated on its own line, after another's date: its own line's.
    expect(happeningBlock("Karaoke\nFriday, October 23\nCrazy Apes, Alive Internet Theory, Saturday, October 24\nTickets $15\nSunday, October 25\nBrunch", "Crazy Apes, Alive Internet Theory", [], WEEKEND)!.text).toBe("Crazy Apes, Alive Internet Theory, Saturday, October 24");
    // An item after another's date, its own under it: its own date, never the one above.
    expect(happeningBlock("Crazy Apes\nFriday, October 23\n\nKaraoke Night\nSaturday, October 24, 9pm", "Karaoke Night", [], WEEKEND)!.text).toBe("Karaoke Night\nSaturday, October 24, 9pm");
  });

  /** The manager's card on run 54: Cold Vein's block on shows.waxatlas.com carried Sunday's show's date. */
  it("dates an item on a list that dates each above its title by the date above, ending at the next", () => {
    const show = (day: string, date: string, n: number, title: string, ...under: string[]) => [day.toUpperCase() + " " + date, "7:00 pm", `⟦${n}⟧`, `⟦img ${n - 5}⟧`, `⟦${n}⟧`, title, ...under, "ATD"];
    const wax = (first: string) =>
      ["EVENTS @ WAX ATLAS", "Oct", ...show(first === "10/24/2026" ? "Saturday" : "Thursday", first, 12, "Cold Vein / Beast from the East / Polluted Tongue / Tugboat", "$10", "NOTALOF - ALL AGES"), ...show("Sunday", "10/25/2026", 13, "SUN 10.25 – Miss Malaria / jade. / Angel of entrails / Feign things", "$10"), ...show("Thursday", "10/29/2026", 14, "IT HAPPENED ONE NIGHT", "$10-$15 SLIDING SCALE")].join("\n\n");
    const title = "Cold Vein, Beast From The East, Polluted Tongue, Tugboat";
    expect(happeningBlock(wax("10/24/2026"), title, [], WEEKEND)).toEqual({ text: ["SATURDAY 10/24/2026", "7:00 pm", "⟦12⟧", "⟦img 7⟧", "⟦12⟧", "Cold Vein / Beast from the East / Polluted Tongue / Tugboat", "$10", "NOTALOF - ALL AGES", "ATD"].join("\n\n"), links: [12, 12] });
    // Its own date not this weekend's: none, though the next show's is.
    expect(happeningBlock(wax("10/22/2026"), title, [], WEEKEND)).toBeNull();
    // The next show's block its own.
    expect(happeningBlock(wax("10/24/2026"), "Miss Malaria, jade., Angel of Entrails, Feign Things", [], WEEKEND)!.text).toMatch(/^SUNDAY 10\/25\/2026[\s\S]*Miss Malaria[\s\S]*ATD$/);
    // A title dated itself, another day's date above it: dated under its title, from its title.
    expect(happeningBlock("Noise Night\nFriday, October 23\n\nSUN 10.25 – Synth Night\n$10\nATD", "Synth Night", [], WEEKEND)!.text).toMatch(/^SUN 10\.25 – Synth Night/);
  });

  it("calls an own page's address no citation or source carries a guess, and one an unresolved source may carry not", () => {
    expect(citedDomain({ citations: [], sources: [] }, "https://zenwest.test/events")).toBe(false);
    expect(citedDomain({ citations: [{ text: "x", uri: "https://other.test/", title: null }] }, "https://zenwest.test/events")).toBe(false);
    expect(citedDomain({ sources: [{ uri: "https://zenwest.test/e", title: null }] }, "https://zenwest.test/events")).toBe(true);
    expect(citedDomain({ sources: [{ uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", url: "https://zenwest.test/x", title: null }] }, "https://www.zenwest.test/events")).toBe(true);
    expect(citedDomain({ sources: [{ uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", title: "zenwest.test" }] }, "https://zenwest.test/events")).toBe(true);
    expect(citedDomain({ sources: [{ uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", url: "https://other.test/x", title: "other.test" }] }, "https://zenwest.test/events")).toBe(false);
  });
});

/** 6a7c4df (2): a curator's mark on a card opens that curator's own event-level page for its listing, when it has one. */
describe("a card's curators' event pages", () => {
  it("names each curator's own page for its listing, one a curator, none for a listing that links off its site", async () => {
    const { issue } = await collate(deps(model), WEEKEND, inputs);
    const opening = issue.happenings.find((h) => h.title === "Opening Night at the Gallery")!;
    // bmoreart's listing links its own event page; fishbowl's links only the gallery's.
    expect(opening.curatorPages).toEqual([{ source: "bmoreart", url: "https://bmoreart.test/e/opening" }]);
    // The walk's two days are one listing per day on the Banner's page: one entry for the Banner.
    expect(issue.happenings.find((h) => h.title === "Harbor history walk")!.curatorPages).toEqual([{ source: "banner", url: "https://www.thebanner.test/walk" }]);
  });

  describe("from a curator that lists its own happenings", () => {
    const THIRD = { ...source("thirdspacest", "https://thirdspacest.test/events"), label: "Third Space", lists: "own" as const };
    const EVENT = "https://thirdspacest.test/event/thanksgiving-volunteer/";
    const TICKETS = "https://ci.ovationtix.com/35583/production/1240001";
    const TITLE = "Volunteer with Third Space: Help Others Get Ready for Thanksgiving";
    const pages: Record<string, TgifExtracted> = {
      [EVENT]: { title: `${TITLE} | Third Space`, finalUrl: EVENT, text: `${TITLE}\nSunday, October 25, 10am\nPack holiday boxes with us. ⟦3⟧ Get tickets`, links: [{ n: 3, url: TICKETS, text: "Get tickets" }], images: [] },
      [TICKETS]: { title: "Third Space | OvationTix", finalUrl: TICKETS, text: `${TITLE}\nSun Oct 25 10:00 AM`, links: [], images: [] },
    };
    const reading = () => ({
      ...deps(model),
      read: (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), pages[url] ? { ok: true, finalUrl: url, title: pages[url]!.title, warnings: [], extracted: pages[url] } : { ok: false, error: { code: "upstream", message: "nope" } })) as never,
    });
    const listed = (src: BmoretgifSource) => [{ source: src, state: "ok" as const, listings: file("thirdspacest", [listing({ title: TITLE, start: "2026-10-25T10:00", venue: "Third Space", address: "1 Main St, Baltimore, MD", primaryUrls: [{ n: 1, url: EVENT }, { n: 2, url: TICKETS }], sourceText: `${TITLE}. Sunday 10am.` })]) }];

    it("takes its page for one as its main link, read once, the ticket page its companion and its mark the same page", async () => {
      const { issue, counts } = await collate(reading(), WEEKEND, listed(THIRD));
      const card = issue.happenings[0]!;
      expect(card).toMatchObject({ primaryUrl: EVENT, primaryFrom: "own", ticketUrl: TICKETS, curatorPages: [{ source: "thirdspacest", url: EVENT }] });
      expect(card.row1!.map((l) => l.url)).toEqual(expect.arrayContaining([EVENT, TICKETS]));
      expect(counts).toMatchObject({ primariesListedOwn: 1, primariesFromPlatform: 0 });
      // Read once, as its curator's page; taken as its own page, its words once among the material's.
      expect(reads.filter((r) => r.endsWith(` ${EVENT}`))).toHaveLength(1);
      const material = files.readMaterial(WEEKEND.fri, card.id)!;
      expect(material).toMatchObject({ own: true, organisers: ["Third Space"] });
      expect(material.texts.filter((t) => t.includes("Pack holiday boxes"))).toHaveLength(1);
    });

    it("keeps a curator's page off the main link when its source lists others' happenings too", async () => {
      const { lists: _, ...others } = THIRD;
      const { issue, counts } = await collate(reading(), WEEKEND, listed(others));
      const card = issue.happenings[0]!;
      expect(card).toMatchObject({ primaryUrl: TICKETS, primaryFrom: "platform" });
      expect(counts.primariesListedOwn).toBe(0);
      const material = files.readMaterial(WEEKEND.fri, card.id)!;
      expect(material.organisers).toBeUndefined();
      // Its curator's page stays among its texts, and its material hash is what it was before lists:own (measured on 6bd6ab9).
      expect(material.texts.filter((t) => t.includes("Pack holiday boxes"))).toHaveLength(1);
      expect(materialHash(material)).toBe("f66b08a027d206f281d5367e8f77c7f5");
    });
  });

  // The manager's condition on lists:own: a card with no organisers keeps the material hash it had before the field.
  it("leaves the material hash of a card without organisers as it was", async () => {
    const { issue } = await collate(deps(model), WEEKEND, inputs);
    const hashes = Object.fromEntries(issue.happenings.map((h) => [h.title, materialHash(files.readMaterial(WEEKEND.fri, h.id)!)]));
    expect(issue.happenings.every((h) => files.readMaterial(WEEKEND.fri, h.id)!.organisers === undefined)).toBe(true);
    expect(hashes).toEqual({ "Opening Night at the Gallery": "df8471a29c90e7c3e302b62e031b85a9", "Harbor history walk": "423a519561614a5d97e302a00a403674" });
  });

  it("carries none when no listing links its curator's own page", async () => {
    const { issue } = await collate(deps(model), WEEKEND, [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "A solo show", start: "2026-10-23T19:00", venue: "The Hall", address: "1 Main St, Baltimore, MD", primaryUrls: [{ n: 1, url: "https://hall.test/solo" }, { n: 2, url: "https://beat.test/" }], sourceText: "A solo show." })]) }]);
    // Its curator's home page is no event's page.
    expect(issue.happenings[0]!.curatorPages).toBeUndefined();
  });
});

/**
 * The record's standing section in collation (the manager's rulings 3eaf3eb, e4b7965): a listing that is a record
 * row, by its venue, its day, its week and its time, is standing on the record's word, no model asked, and its sighting
 * refreshes the row's last_seen, at once or at a staged make's promote.
 */
describe("a listing the record's standing section names", () => {
  const seeded = (store: Store) => {
    const id = store.addBmoretgifHappening({ sponsor_host: "mobtownballroom.test", title: "Swing Night", first_seen: "2026-03-27", last_seen: "2026-03-27", kind: "standing", primary_url: "https://www.mobtownballroom.test/", ticket_url: null, youtube_url: null, place_id: null, decided_by: "record", notes: null });
    store.saveBmoretgifRepeat(id, { recurs: "weekly", weekdays: ["Mon", "Fri"], ordinal: null, time: "19:00", since: null, through: null, except: null, words: "weekly Mon and Fri 7p", link: "https://www.mobtownballroom.test/", link_checked_at: null, link_alive: null, decided_by: "record" });
    return id;
  };
  const swing = (start: string): CollateInput[] => [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "Swing Dance Night", start, venue: "Mobtown Ballroom", address: "861 Washington Blvd, Baltimore, MD", primaryUrls: [{ n: 1, url: "https://mobtownballroom.test/events/swing" }], sourceText: "Swing Dance Night with a lesson." })]) }];

  it("leaves it out as standing on the record's word, asks no model, and refreshes the row it sighted", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const id = seeded(store);
      const standing: string[] = [];
      const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"standing"') && JSON.stringify(call.schema).includes('"recurs"') ? (standing.push(call.user), { standing: false }) : model(call));
      const { issue, counts } = await collate({ ...deps(ask), store }, WEEKEND, swing("2026-10-23T19:30"));
      expect(issue.excluded).toEqual([expect.objectContaining({ title: "Swing Dance Night", reason: "standing", detail: "the record's standing section: “weekly Mon and Fri 7p”" })]);
      expect(counts).toMatchObject({ standingFromRecord: 1, recordRowsSighted: 1, standingCalls: 0 });
      expect(standing).toEqual([]);
      expect(store.bmoretgifHappening(id)).toMatchObject({ last_seen: WEEKEND.fri, decided_by: "record", title: "Swing Night" });
    } finally {
      store.close();
    }
  });

  it("lists the weekend's standing section for the web issue: the record's rows on it, then collation's own, each once", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      seeded(store);
      // An irregular row, every weekend; a Saturday one; a Monday one, not this weekend's.
      const add = (host: string, title: string, rule: Parameters<Store["saveBmoretgifRepeat"]>[1]) => store.saveBmoretgifRepeat(store.addBmoretgifHappening({ sponsor_host: host, title, first_seen: "2026-03-27", last_seen: "2026-03-27", kind: "standing", primary_url: `https://${host}/`, ticket_url: null, youtube_url: null, place_id: null, decided_by: "record", notes: null }), rule);
      add("meetup.com", "City Dinner Group", { recurs: "irregular", weekdays: [], ordinal: null, time: null, since: null, through: null, except: null, words: "once or twice a month (various time)", link: "https://www.meetup.com/x/", link_checked_at: null, link_alive: null, decided_by: "record" });
      add("market.test", "Farmers Market", { recurs: "weekly", weekdays: ["Sat"], ordinal: null, time: "07:00", since: null, through: null, except: null, words: "weekly Sat 7a", link: "https://market.test/", link_checked_at: null, link_alive: null, decided_by: "record" });
      add("chess.test", "Chess Club", { recurs: "weekly", weekdays: ["Mon"], ordinal: null, time: "16:00", since: null, through: null, except: null, words: "weekly Mon 4p", link: "https://chess.test/", link_checked_at: null, link_alive: null, decided_by: "record" });
      const { issue, counts } = await collate({ ...deps(model), store }, WEEKEND, swing("2026-10-23T19:30"));
      // Swing Night is the record's row this Friday at 7p, its listing matched to it: shown once, as the record's.
      expect(issue.standing!.map((s) => [s.title, s.starts, s.from])).toEqual([
        ["Swing Night", ["2026-10-23T19:00"], "record"],
        ["Farmers Market", ["2026-10-24T07:00"], "record"],
        ["City Dinner Group", [], "record"],
      ]);
      expect(counts.standingSection).toBe(3);
    } finally {
      store.close();
    }
  });

  it("lists one collation leaves out as standing, from its judgment, in its rule's words; with no lookup wired, unplaced", async () => {
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"recurs"') && JSON.stringify(call.schema).includes('"evidence"') ? { standing: true, recurs: "weekly", evidence: "words", quote: "every Friday", reason: "it says so" } : model(call));
    const weekly = [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "Trivia Night", start: "2026-10-23T20:00", venue: "The Bar", address: "1 Main St, Baltimore, MD", primaryUrls: [{ n: 1, url: "https://bar.test/trivia" }], sourceText: "Trivia Night, every Friday." })]) }] as CollateInput[];
    const { issue } = await collate(deps(ask), WEEKEND, weekly);
    expect(issue.standing).toEqual([{ title: "Trivia Night", venue: "The Bar", words: "weekly Fri 8p", links: ["https://bar.test/trivia"], starts: ["2026-10-23T20:00"], lastSeen: WEEKEND.fri, from: "collation" }]);
    // Its place looked up: its point too (plan e057b71); a card with none has none.
    expect(issue.happenings.every((h) => h.coords === undefined)).toBe(true);
    const placed = await collate({ ...deps(ask), place: async () => ({ id: 3, address: "places:bar", state: "placed", matched_address: null, lat: 39.29, lon: -76.61, geoid: "24510", matched_at: "x", source: "places", name: "The Bar", formatted_address: "1 Main St", google_place_id: "g3", maps_url: "https://maps.test/?cid=3", inCity: true, county: "coordinates" }) as never }, WEEKEND, weekly);
    expect(placed.issue.standing![0]).toMatchObject({ title: "Trivia Night", coords: { lat: 39.29, lng: -76.61 } });
    // The judgment is the left-out card's detail, not the section's.
    expect(issue.excluded!.find((x) => x.title === "Trivia Night")!.detail).toBe("it says so: “every Friday”");
  });

  /** Plan a0b6a5e: run 52's section held twelve of collation's rows from outside the city (Essex, Timonium, Bel Air…). */
  it("keeps a standing row outside the city out of the section, this make's and a later one's by its rule, its place recorded", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"recurs"') && JSON.stringify(call.schema).includes('"evidence"') ? { standing: true, recurs: "weekly", evidence: "words", quote: "every Friday", reason: "it says so" } : model(call));
      const placed = (address: string, geoid: string | null, name?: string) => store.saveBmoretgifPlace({ address, state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid, source: "places", ...(name ? { name } : {}) });
      const inside = placed("places:the bar", "24510");
      const outside = placed("places:kestrel cafe", "24005", "Kestrel Cafe, Essex");
      const asked: [string, string | null][] = [];
      const place = async (name: string, address: string | null) => {
        asked.push([name, address]);
        const id = name === "The Bar" ? inside : name === "Kestrel Cafe" ? outside : null;
        return id === null ? null : ({ ...store.bmoretgifPlaceById(id)!, inCity: id === inside, county: "coordinates" } as never);
      };
      const weekly = (title: string, venue: string | null, address: string | null, url: string) => listing({ title, start: "2026-10-23T18:00", venue, address, primaryUrls: [{ n: 1, url }], sourceText: `${title}, every Friday.` });
      const inputs_ = [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [weekly("Trivia Night", "The Bar", "1 Main St, Baltimore, MD", "https://bar.test/trivia"), weekly("Essex Sign Wave", "Kestrel Cafe", "Stemmers Run Rd, Essex, MD", "https://wave.test/essex"), weekly("Friday Call", null, null, "https://call.test/friday"), weekly("Loft Session", "The Loft (DM for address)", null, "https://loft.test/friday")]) }] as CollateInput[];
      const { issue, counts } = await collate({ ...deps(ask), store, place }, WEEKEND, inputs_);
      // Its venue and address asked once each, as a card's; none without either, nor for a place said only on asking (run 53).
      expect(asked).toEqual([["The Bar", "1 Main St, Baltimore, MD"], ["Kestrel Cafe", "Stemmers Run Rd, Essex, MD"]]);
      expect(issue.excluded!.filter((x) => x.reason === "standing").map((x) => x.title).sort()).toEqual(["Essex Sign Wave", "Friday Call", "Loft Session", "Trivia Night"]);
      // Outside the city, or with nothing to look up (the manager's ruling: VAIPL's virtual Friday): left out.
      expect(issue.standing!.map((s) => s.title)).toEqual(["Trivia Night"]);
      expect(counts).toMatchObject({ standingOutsideCity: 1, standingUnplaced: 2, standingSection: 1, excludedStanding: 4, placeInstructions: 1 });
      // Each kept out named, its venue beside it (run 53's 21 unplaced, unseen).
      expect(counts).toMatchObject({ standingOutsideCityTitles: "Essex Sign Wave (Kestrel Cafe)", standingUnplacedTitles: "Friday Call; Loft Session (The Loft (DM for address))" });
      expect(store.bmoretgifHappeningsByHost("wave.test")[0]!.place_id).toBe(outside);
      expect(store.bmoretgifHappeningsByHost("bar.test")[0]!.place_id).toBe(inside);
      expect(store.bmoretgifHappeningsByHost("call.test")[0]!.place_id).toBeNull();
      // Two weekends on, unlisted: shown from their rules, the one outside the city and the unplaced one still kept out.
      const later = await collate({ ...deps(model), store, place }, { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" }, [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", []) }]);
      expect(later.issue.standing!.map((s) => [s.title, s.from, s.words])).toEqual([["Trivia Night", "collation", "weekly Fri 6p"]]);
      expect(later.counts).toMatchObject({ standingOutsideCity: 1, standingUnplaced: 2, standingSection: 1 });
      // From their rules: a row's venue is its place's name, when its place has one.
      expect(later.counts.standingOutsideCityTitles).toBe("Essex Sign Wave (Kestrel Cafe, Essex)");
      expect((later.counts.standingUnplacedTitles ?? "").split("; ").sort()).toEqual(["Friday Call", "Loft Session"]);
      // The same weekend made again, each listed and from its rule: named once, its fuller venue (run 54's 18 outside, each twice).
      const again = await collate({ ...deps(ask), store, place }, WEEKEND, inputs_);
      expect(again.counts).toMatchObject({ standingOutsideCity: 1, standingUnplaced: 2, standingOutsideCityTitles: "Essex Sign Wave (Kestrel Cafe, Essex)" });
      expect((again.counts.standingUnplacedTitles ?? "").split("; ").sort()).toEqual(["Friday Call", "Loft Session (The Loft (DM for address))"]);
    } finally {
      store.close();
    }
  });

  it("keeps the rule collation judged a standing listing by, and shows it on a later weekend from that rule", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"recurs"') && JSON.stringify(call.schema).includes('"evidence"') ? { standing: true, recurs: "weekly", evidence: "words", quote: "every Friday", reason: "it says so" } : model(call));
      const trivia = [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "Trivia Night", start: "2026-10-23T20:00", venue: "The Bar", address: "1 Main St, Baltimore, MD", primaryUrls: [{ n: 1, url: "https://bar.test/trivia" }], sourceText: "Trivia Night, every Friday." })]) }] as CollateInput[];
      await collate({ ...deps(ask), store }, WEEKEND, trivia);
      const row = store.bmoretgifHappeningsByHost("bar.test")[0]!;
      expect(store.bmoretgifRepeat(row.id)).toMatchObject({ recurs: "weekly", weekdays: ["Fri"], time: "20:00", words: "weekly Fri 8p", decided_by: "collation" });
      // Two weekends on, unlisted: shown from its rule; past eight, not.
      const later = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
      const shown = await collate({ ...deps(model), store }, later, [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", []) }]);
      expect(shown.issue.standing).toMatchObject([{ title: "Trivia Night", starts: ["2026-11-06T20:00"], from: "collation", words: "weekly Fri 8p" }]);
      // Listed and judged standing again: once, from its rule.
      const again = await collate({ ...deps(ask), store }, later, [{ ...trivia[0]!, listings: file("beat", [listing({ title: "Trivia Night", start: "2026-11-06T20:00", venue: "The Bar", address: "1 Main St, Baltimore, MD", primaryUrls: [{ n: 1, url: "https://bar.test/trivia" }], sourceText: "Trivia Night, every Friday." })]) }]);
      expect(again.issue.standing!.map((s) => s.title)).toEqual(["Trivia Night"]);
      const stale = await collate({ ...deps(model), store }, { fri: "2027-01-08", sat: "2027-01-09", sun: "2027-01-10" }, [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", []) }]);
      expect(stale.issue.standing).toBeUndefined();
      // A staged make's rule waits for its promote, kept by its entry in the set.
      const runId = store.startBmoretgifRun(WEEKEND.fri, "assemble");
      const own = draftFiles(files, WEEKEND.fri, runId);
      await collate({ ...deps(ask), store, files: own, draft: runId }, WEEKEND, [{ ...trivia[0]!, listings: file("beat", [listing({ title: "Quiz Night", start: "2026-10-23T21:00", venue: "The Pub", address: "2 Main St, Baltimore, MD", primaryUrls: [{ n: 1, url: "https://pub.test/quiz" }], sourceText: "Quiz Night, every Friday." })]) }]);
      expect(own.readRegistryInput(WEEKEND.fri)!.repeats).toEqual([{ at: 0, repeat: expect.objectContaining({ words: "weekly Fri 9p", decided_by: "collation" }) }]);
      expect(store.bmoretgifHappeningsByHost("pub.test")).toEqual([]);
      promoteMake({ store, files }, WEEKEND.fri, runId);
      expect(store.bmoretgifRepeat(store.bmoretgifHappeningsByHost("pub.test")[0]!.id)).toMatchObject({ words: "weekly Fri 9p" });
    } finally {
      store.close();
    }
  });

  it("is no match on another day, and a staged make's sighting waits for its promote", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const id = seeded(store);
      const other = await collate({ ...deps(model), store }, WEEKEND, swing("2026-10-24T19:30"));
      expect(other.counts).toMatchObject({ standingFromRecord: 0, recordRowsSighted: 0 });
      // A draft writes its registry input, the sighting in it; the row is seen at the promote.
      const runId = store.startBmoretgifRun(WEEKEND.fri, "assemble");
      const own = draftFiles(files, WEEKEND.fri, runId);
      const staged = await collate({ ...deps(model), store, files: own, draft: runId }, WEEKEND, swing("2026-10-23T19:30"));
      expect(staged.counts.recordRowsSighted).toBe(1);
      expect(store.bmoretgifHappening(id)!.last_seen).toBe("2026-03-27");
      expect(own.readRegistryInput(WEEKEND.fri)!.sighted).toEqual([id]);
      // A sighted id that is no record row is never refreshed by it.
      const stray = store.addBmoretgifHappening({ sponsor_host: "other.test", title: "Other", first_seen: "2026-03-27", last_seen: "2026-03-27", kind: "one-weekend", primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      own.writeRegistryInput(WEEKEND.fri, { ...own.readRegistryInput(WEEKEND.fri)!, sighted: [id, stray] });
      promoteMake({ store, files }, WEEKEND.fri, runId);
      expect(store.bmoretgifHappening(id)!.last_seen).toBe(WEEKEND.fri);
      expect(store.bmoretgifHappening(stray)!.last_seen).toBe("2026-03-27");
    } finally {
      store.close();
    }
  });
});

/**
 * The manager's card l on run 58: Family Game Night (Ella Bailey Recreation Center, SoBo Post alone, Fri 6p) was a
 * card and also collation's standing row run 57 judged it, in one issue. The record of collation's own row, by its
 * title, day, time and venue, is the card's standing: left out to that one row, its last_seen moved, no model asked.
 */
describe("a listing collation's own standing row names", () => {
  const GAME = "https://secure.rec1.test/MD/baltimore-md/catalog/index/fc3a?filter=x";
  const seeded = (store: Store, inCity = true) => {
    const place = store.saveBmoretgifPlace({ address: "places:ella bailey", state: "placed", matched_address: null, lat: 39.27, lon: -76.61, geoid: inCity ? "24510" : "24005", source: "places", name: "Ella Bailey Recreation Center" } as never);
    // Its kind as run 58 left it, a card's (its row's own kind is no part of the match).
    const id = store.addBmoretgifHappening({ sponsor_host: "rec1.test", title: "Family Game Night", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: GAME, ticket_url: null, youtube_url: null, place_id: place, decided_by: "collation", notes: null });
    store.saveBmoretgifRepeat(id, { ...judgedRepeat("2026-10-16T18:00", "weekly"), decided_by: "collation" });
    return { id, place };
  };
  const game = (title: string, links: string[], venue = "Ella Bailey Recreation Center", start = "2026-10-23T18:00"): CollateInput[] => [{ source: source("sobo", "https://sobo.test/events"), state: "ok", listings: file("sobo", [listing({ title, start, venue, address: "100 E. Heath St., Baltimore, MD", primaryUrls: links.map((url, n) => ({ n: n + 1, url })), sourceText: `${title}. Board games, group games, and interactive activities for all ages. 6-8pm.` })]) }];
  const standingAsked = (asked: string[]): Ask => async (call) => (JSON.stringify(call.schema).includes('"recurs"') && JSON.stringify(call.schema).includes('"evidence"') ? (asked.push(call.user), { standing: false, reason: "no evidence" }) : model(call));

  it("leaves the card out to the row it is, by its venue's host, title, day and time: one row, seen this weekend", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const { id, place } = seeded(store);
      const asked: string[] = [];
      const { issue, counts } = await collate({ ...deps(standingAsked(asked)), store }, WEEKEND, game("Family Game Night", ["https://secure.rec1.test/"]));
      expect(issue.happenings).toEqual([]);
      expect(issue.excluded).toEqual([expect.objectContaining({ title: "Family Game Night", reason: "standing", detail: "its standing row: “weekly Fri 6p”" })]);
      expect(issue.standing).toEqual([expect.objectContaining({ title: "Family Game Night", starts: ["2026-10-23T18:00"], lastSeen: WEEKEND.fri, from: "collation" })]);
      expect(counts).toMatchObject({ standingFromRow: 1, excludedStanding: 1, standingCalls: 0, standingSection: 1 });
      expect(asked).toEqual([]);
      // The same registry happening, seen this weekend, its place and its rule kept; no second row of it.
      expect(store.bmoretgifHappening(id)).toMatchObject({ last_seen: WEEKEND.fri, place_id: place, title: "Family Game Night" });
      expect(store.bmoretgifRepeat(id)).toMatchObject({ words: "weekly Fri 6p", decided_by: "collation" });
      expect(store.bmoretgifHappeningsByHost("rec1.test").map((h) => h.id)).toEqual([id]);
      // By its venue's name alone, its links another site's.
      const named = await collate({ ...deps(model), store }, WEEKEND, game("Family Game Night", ["https://elsewhere.test/family"]));
      expect(named.issue.happenings).toEqual([]);
      expect(named.counts.standingFromRow).toBe(1);
    } finally {
      store.close();
    }
  });

  it("is no match for another title, another day, an hour and more off, a stale row, or one the section would not print", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      seeded(store);
      const card = async (inputs_: CollateInput[], weekend = WEEKEND) => {
        const made = await collate({ ...deps(model), store }, weekend, inputs_);
        return [made.issue.happenings.map((h) => h.title), made.counts.standingFromRow];
      };
      expect(await card(game("Teen Art Night", ["https://secure.rec1.test/"]))).toEqual([["Teen Art Night"], 0]);
      expect(await card(game("Family Game Night", ["https://secure.rec1.test/"], "Ella Bailey Recreation Center", "2026-10-24T18:00"))).toEqual([["Family Game Night"], 0]);
      expect(await card(game("Family Game Night", ["https://secure.rec1.test/"], "Ella Bailey Recreation Center", "2026-10-23T19:30"))).toEqual([["Family Game Night"], 0]);
      expect(await card(game("Family Game Night", ["https://elsewhere.test/family"], "Another Rec Center"))).toEqual([["Family Game Night"], 0]);
    } finally {
      store.close();
    }
    const old = new Store(join(dir, "old.sqlite"));
    try {
      seeded(old);
      // Nine weekends on, unsighted since: stale, as the section has it; a card again.
      const later = { fri: "2026-12-25", sat: "2026-12-26", sun: "2026-12-27" };
      const made = await collate({ ...deps(model), store: old }, later, game("Family Game Night", ["https://secure.rec1.test/"], "Ella Bailey Recreation Center", "2026-12-25T18:00"));
      expect(made.issue.happenings.map((h) => h.title)).toEqual(["Family Game Night"]);
      expect(made.issue.standing).toBeUndefined();
    } finally {
      old.close();
    }
    const outside = new Store(join(dir, "outside.sqlite"));
    try {
      seeded(outside, false);
      const placeAt = async () => null;
      const made = await collate({ ...deps(model), store: outside, place: placeAt as never }, WEEKEND, game("Family Game Night", ["https://secure.rec1.test/"]));
      expect(made.counts.standingFromRow).toBe(0);
    } finally {
      outside.close();
    }
  });

  it("is the row once its place is known, at the check", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const { id, place } = seeded(store);
      const placed = { place: async () => ({ ...store.bmoretgifPlaceById(place)!, inCity: true, county: "coordinates", maps_url: "https://maps.test/?cid=9" }) as never };
      // Listed at another name and another site: the decide stage has no venue of it; its lookup finds the row's place.
      const { issue, counts } = await collate({ ...deps(model), store, ...placed }, WEEKEND, game("Family Game Night", ["https://elsewhere.test/family"], "Ella Bailey Rec"));
      expect(issue.happenings).toEqual([]);
      expect(issue.excluded).toEqual([expect.objectContaining({ title: "Family Game Night", reason: "standing", detail: "its standing row: “weekly Fri 6p”" })]);
      expect(issue.standing).toEqual([expect.objectContaining({ title: "Family Game Night", lastSeen: WEEKEND.fri })]);
      expect(counts).toMatchObject({ standingFromRow: 1, standingLate: 1 });
      expect(counts.checkFixes).toContain("standing row 1");
      expect(store.bmoretgifHappening(id)!.last_seen).toBe(WEEKEND.fri);
    } finally {
      store.close();
    }
  });
});

describe("a source whose words are never a description's", () => {
  const SHOWPLACE = { ...source("baltshowplace", "https://baltshowplace.tumblr.com/"), kind: "rss" as const, words: "never" as const };
  const LINE = "Nervous Verbs, The Crowd Scene, Poker Star. 9PM @ Holy Frijoles, all ages, bring earplugs";
  const nervous = listing({ title: "Nervous Verbs, The Crowd Scene, Poker Star", start: "2026-10-23T21:00", venue: "Holy Frijoles", sourceText: LINE });
  const said = (schema: string) => asked.filter((a) => a.schema === schema).map((a) => a.user);

  it("gives the writer none of its listing's words, and with nothing else the card's line is the plain one", async () => {
    const { issue, counts } = await collate(deps(model), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [nervous]) }]);
    const card = issue.happenings[0]!;
    expect(card.blurb).toBe("Nervous Verbs, The Crowd Scene, Poker Star at Holy Frijoles.");
    expect(card.sources).toEqual(["baltshowplace"]);
    expect(said("describe").join("\n")).not.toContain("bring earplugs");
    // The blurb asked of them all the same, for its people and its place alone.
    expect(said("blurb").join("\n")).toContain("bring earplugs");
    expect(counts).toMatchObject({ wordsWithheld: 1, descriptionsPlain: 1 });
    // Its material keeps them for the check, which reads its times and place from them.
    expect(files.readMaterial(WEEKEND.fri, card.id)!.texts).toContain(LINE);
    // Its place as the blurb's answer names it.
    const placing: Ask = async (call) => (call.stage === "blurb" ? { ...((await model(call)) as object), place: "Holy Frijoles Taqueria" } : model(call));
    expect((await collate(deps(placing), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [nervous]) }])).issue.happenings[0]!.blurb).toBe("Nervous Verbs, The Crowd Scene, Poker Star at Holy Frijoles Taqueria.");
    // A grounded call searches as before, written from what it found.
    const searched = await collate({ ...deps(model), describe: (async (call: { user: string }) => ({ text: call.user.includes("bring earplugs") ? "Its words." : "Found by a search: Nervous Verbs play Holy Frijoles.", grounded: true, citations: [] })) as never }, WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [nervous]) }]);
    expect(searched.issue.happenings[0]!.blurb).toBe("Found by a search: Nervous Verbs play Holy Frijoles.");
    expect(searched.counts.descriptionsPlain).toBe(0);
    // The check calling it untrue asks nothing more of the writer: nothing to write it from.
    asked = [];
    const untrue: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, description: { verdict: "wrong", reason: "unsupported" } } : model(call));
    const checked = await collate(deps(untrue), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [nervous]) }]);
    expect(said("describe")).toEqual([]);
    expect(checked.issue.happenings[0]!.blurb).toBe("Nervous Verbs, The Crowd Scene, Poker Star at Holy Frijoles.");
    // Without the setting, its words are the card's as before.
    asked = [];
    const before = await collate(deps(model), WEEKEND, [{ source: { ...SHOWPLACE, words: undefined }, state: "ok", listings: file("baltshowplace", [nervous]) }]);
    expect(before.issue.happenings[0]!.blurb).not.toBe("Nervous Verbs, The Crowd Scene, Poker Star at Holy Frijoles.");
    expect(said("blurb").join("\n")).toContain("bring earplugs");
    expect(before.counts).toMatchObject({ wordsWithheld: 0, descriptionsPlain: 0 });
  });

  it("gives the blurb and the writer another curator's words alone", async () => {
    const BEAT = source("baltimorebeat", "https://baltimorebeat.test/");
    const OTHER = "Mike Montgomery plays solo as Nervous Verbs, his album Moments of Riot new on Sofaburn, with The Crowd Scene and Poker Star.";
    const together: Ask = async (call) => (JSON.stringify(call.schema).includes('"groups"') ? { groups: [{ ids: ["baltshowplace:0", "baltimorebeat:0"], reason: "one show" }], standing: [] } : model(call));
    const { issue, counts } = await collate(deps(together), WEEKEND, [
      { source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [nervous]) },
      { source: BEAT, state: "ok", listings: file("baltimorebeat", [listing({ ...nervous, sourceText: OTHER })]) },
    ]);
    expect([...issue.happenings[0]!.sources].sort()).toEqual(["baltimorebeat", "baltshowplace"]);
    for (const schema of ["blurb", "describe"]) {
      expect(said(schema).length, schema).toBeGreaterThan(0);
      for (const user of said(schema)) {
        expect(user, schema).toContain("Moments of Riot");
        expect(user, schema).not.toContain("bring earplugs");
      }
    }
    expect(issue.happenings[0]!.blurb).toBe("Six local printmakers open a big new show, with a band to go with it.");
    expect(counts).toMatchObject({ wordsWithheld: 1, descriptionsPlain: 0 });
  });

  it("writes the plain line from its title and place, said once", () => {
    expect(plainLine("Nervous Verbs, The Crowd Scene, Poker Star", "Holy Frijoles")).toBe("Nervous Verbs, The Crowd Scene, Poker Star at Holy Frijoles.");
    expect(plainLine("  Save Your Soul at Lithuanian Hall. ", "Lithuanian Hall")).toBe("Save Your Soul at Lithuanian Hall.");
    expect(plainLine("Noise Night:", null)).toBe("Noise Night.");
  });
});

/**
 * The own-page hunt through the owner's Chrome (the manager's ruling of 2 November): after every locator, a card
 * still with no page of its own is looked for once at effort 2, its answer read by the same rules as any own page.
 */
describe("the own-page hunt through the owner's Chrome", () => {
  const OWN = "https://paulieboyblues.test/shows/crazy-apes";
  const SHOWS = "https://paulieboyblues.test/shows";
  const LIVE = "https://paulieboyblues.test/shows/crazy-apes-live";
  const PRESENTS = "https://paulieboyblues.test/shows/paulie-boy-blues-presents";
  const pages: Record<string, TgifExtracted> = {
    [OWN]: { title: "Crazy Apes, Alive Internet Theory | Paulie Boy Blues", finalUrl: OWN, text: "Paulie Boy Blues presents\nCrazy Apes, Alive Internet Theory\nFriday, October 23, 2026 · Music at 7PM · Zen West", links: [], images: [] },
    [SHOWS]: { title: "Shows | Paulie Boy Blues", finalUrl: SHOWS, text: "Shows\n\nCrazy Apes, Alive Internet Theory\nFriday, October 23 · 7PM ⟦2⟧ Tickets\n\nOpen Mic\nTuesday, October 27", links: [{ n: 2, url: "https://www.eventbrite.com/e/crazy-apes-1", text: "Tickets" }], images: [] },
    "https://www.eventbrite.com/e/crazy-apes-1": { title: "Crazy Apes, Alive Internet Theory Tickets", finalUrl: "https://www.eventbrite.com/e/crazy-apes-1", text: "Crazy Apes, Alive Internet Theory\nFriday, October 23, 2026, 7:00 PM\nZen West\nGeneral admission $15", links: [], images: [] },
    "https://zenwest-baltimore.test/events": { title: "Events | Zen West", finalUrl: "https://zenwest-baltimore.test/events", text: "Events\n\nTrivia Night\nThursday, October 22", links: [], images: [] },
    "https://paulieboyblues.test/shows/other": { title: "Willow Weaving | Paulie Boy Blues", finalUrl: "https://paulieboyblues.test/shows/other", text: "Willow Weaving\nThursday, October 29", links: [], images: [] },
    // Titled as its presenter, others dated under it, at an address naming it (run 55).
    [PRESENTS]: { title: "Paulie Boy Blues", finalUrl: PRESENTS, text: "Crazy Apes, Alive Internet Theory\nFriday, October 23, 2026 · Music at 7PM · Zen West\nOpen Mic\nTuesday, October 27\nWillow Weaving\nThursday, October 29", links: [], images: [] },
    [LIVE]: { title: "Paulie Boy Blues", finalUrl: LIVE, text: "Crazy Apes, Alive Internet Theory\nFriday, October 23, 2026 · Music at 7PM · Zen West\nOpen Mic\nTuesday, October 27\nWillow Weaving\nThursday, October 29", links: [], images: [] },
    "https://ma.to/event/crazy-apes-live-at-zen-west-23-oct-2026": { title: "Crazy Apes live at Zen West in Baltimore | Mato", finalUrl: "https://ma.to/event/crazy-apes-live-at-zen-west-23-oct-2026", text: "Crazy Apes live at Zen West\nWhen Friday, 23 October\nMusic begins at 7 pm\nAbout Crazy Apes and Alive Internet Theory play Zen West in Baltimore.\nOrganised by zenwestbaltimore", links: [], images: [] },
    "https://ra.co/events/2560733": { title: "Crazy Apes, Alive Internet Theory at Zen West · RA", finalUrl: "https://ra.co/events/2560733", text: "Crazy Apes, Alive Internet Theory\nFriday, October 23, 2026, 7:00 PM\nZen West\nTickets $15", links: [], images: [] },
  };
  type Asked = { prompt: string; effort: number; schema: Record<string, unknown>; maxSteps: number; timeoutMs: number };
  let calls: Asked[];
  beforeEach(() => {
    calls = [];
  });
  const USAGE = { input_tokens: 22, cache_read_input_tokens: 299_215, cache_creation_input_tokens: 54_208, output_tokens: 1_182 };
  const outcome = (answer: unknown, ok = true) => ({ ok, failure: ok ? null : "timeout", answer: ok ? answer : null, device: "mini", steps: 7, usage: USAGE });
  // A check that calls the card's main link no page of its own, naming none: its no-own-page flag raised.
  const refusing: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, primary: { verdict: "wrong", link: null, reason: "a listing" } } : model(call));
  const hunting = (browse: ((request: Asked) => ReturnType<typeof outcome> | null) | undefined, ask: Ask = model) => ({
    ...deps(ask),
    ...(browse ? { browse: (request: Asked) => (calls.push(request), browse(request) === null ? null : Promise.resolve(browse(request)!)) } : {}),
    read: (async (_r: unknown, profile: string, url: string) => (reads.push(`${profile} ${url}`), pages[url] ? { ok: true, finalUrl: url, title: pages[url]!.title, warnings: [], extracted: pages[url] } : { ok: false, error: { code: "upstream", message: "nope" } })) as never,
  });
  const SHOWPLACE = { ...source("baltshowplace", "https://baltshowplace.tumblr.com/"), kind: "rss" as const };
  const show = (title = "Crazy Apes, Alive Internet Theory") => [{ source: SHOWPLACE, state: "ok" as const, listings: file("baltshowplace", [listing({ title, start: "2026-10-23T18:30", venue: "Zen West", sourceText: `${title}. 6:30PM @ Zen West` })]) }];
  const found = (ownPageUrl: string | null, confidence = "high") => ({ ownPageUrl, startsAt: "2026-10-23T19:00", confidence });

  it("asks once at effort 2 for the card's own page and takes it, its words its own, its record kept", async () => {
    const { issue, counts } = await collate(hunting(() => outcome(found(OWN))), WEEKEND, show());
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ effort: 2, schema: BROWSE_OWN_PAGE_SCHEMA, maxSteps: 25, timeoutMs: 180_000 });
    expect(calls[0]!.prompt).toContain('"Crazy Apes, Alive Internet Theory", Friday, October 23, 2026, 6:30 PM, at Zen West');
    const card = issue.happenings[0]!;
    expect(card).toMatchObject({ primaryUrl: OWN, primaryFrom: "browse" });
    expect(JSON.stringify(card.row1)).toContain(OWN);
    const material = files.readMaterial(WEEKEND.fri, card.id)!;
    expect(material).toMatchObject({ own: true });
    // Its own page read whole, never cut to a block as a list is.
    expect(material.texts[0]).toContain("Paulie Boy Blues presents");
    expect(material.texts[0]).toContain("Music at 7PM");
    expect(counts).toMatchObject({ browseCalls: 1, browseFound: 1, browseFailed: 0, browseRefused: "", browseSteps: 7, browseDevices: "mini 1" });
    expect(counts.browseTokens).toEqual({ cacheRead: 299_215, cacheCreation: 54_208, output: 1_182 });
    const record = JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "browse-1.json"), "utf8"));
    expect(record).toMatchObject({ title: "Crazy Apes, Alive Internet Theory", ok: true, device: "mini", steps: 7, kept: OWN, usage: USAGE, answer: found(OWN) });
    // Run 58, card r: a call that returned is no failure (every record read "no answer").
    expect(record.failure).toBeNull();
    // One that returned failed keeps its own failure.
    await collate(hunting(() => outcome(null, false)), WEEKEND, show());
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "browse-1.json"), "utf8"))).toMatchObject({ ok: false, failure: "timeout" });
  });

  /** Run 58, card r: browse typed guessed addresses; the placed place's site (700 of 819 places carry one) is its start. */
  it("gives the prompt the website of the place the card was placed at, never a namesake's", async () => {
    const store = new Store(join(dir, "registry-browse-site.sqlite"));
    try {
      // A namesake in the store, another St. James with another site.
      store.saveBmoretgifPlace({ address: "places:st james other", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", source: "places", name: "Zen West", website: "https://namesake.test/" } as never);
      const placed = { id: 77, address: "places:zen west", state: "placed", matched_address: null, lat: 39.36, lon: -76.61, geoid: "24510", matched_at: "x", source: "places", name: "Zen West", formatted_address: "5916 York Rd, Baltimore, MD", google_place_id: "gz", maps_url: null, inCity: true, county: "coordinates", website: "https://www.zenwestbaltimore.test/" };
      await collate({ ...hunting(() => outcome(found(null))), store, place: async () => placed as never }, WEEKEND, show());
      expect(calls).toHaveLength(1);
      expect(calls[0]!.prompt).toContain("The venue's site is https://www.zenwestbaltimore.test/; start there.");
      expect(calls[0]!.prompt).not.toContain("namesake.test");
      // Unplaced, or placed with no site: no site said.
      calls = [];
      await collate(hunting(() => outcome(found(null))), WEEKEND, show());
      expect(calls[0]!.prompt).not.toContain("The venue's site is");
    } finally {
      store.close();
    }
  });

  it("reads the page it keeps as an own page found earlier: its pictures chosen among, the card described again from it", async () => {
    // Run 57's Nervous Verbs: the hunt's page (its poster, the venue's post) entered the check's material only.
    const POSTER = "https://paulieboyblues.test/crazy-apes-poster.jpg";
    SIZES[POSTER] = [1080, 1350];
    pages[`${OWN}?poster`] = { ...pages[OWN]!, finalUrl: `${OWN}?poster`, ogImage: POSTER } as TgifExtracted;
    try {
      const base = hunting(() => outcome(found(`${OWN}?poster`)));
      // Read with its pictures, as the row's page is.
      const withPictures: string[] = [];
      const read = (async (r: unknown, profile: string, url: string, settle: unknown, opts?: { pictures?: unknown }) => (opts?.pictures && withPictures.push(url), (base.read as (...a: unknown[]) => unknown)(r, profile, url, settle, opts))) as never;
      const { issue, counts } = await collate({ ...base, read }, WEEKEND, show());
      expect(withPictures).toContain(`${OWN}?poster`);
      const card = issue.happenings[0]!;
      expect(card).toMatchObject({ primaryFrom: "browse", image: { from: "primary", source: "browse" } });
      expect(fetched.map((f) => f.src)).toContain(POSTER);
      expect(files.readMaterial(WEEKEND.fri, card.id)!.candidates.map((c) => c.source)).toContain("browse");
      // Described again, from its own page's words.
      const describing = asked.filter((a) => a.schema === "describe");
      expect(describing.at(-1)!.user).toContain("Paulie Boy Blues presents");
      expect(describing.at(-1)!.images).toBe(1);
      expect(counts).toMatchObject({ browseFound: 1, browseRedescribed: 1, browsePicturesChosen: 1 });
    } finally {
      delete SIZES[POSTER];
      delete pages[`${OWN}?poster`];
    }
    // A page with no picture of its own: described again all the same, its picture its curator's as before.
    asked = [];
    const pictured = [{ source: SHOWPLACE, state: "ok" as const, listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", sourceText: "Crazy Apes, Alive Internet Theory. 6:30PM @ Zen West", images: [img(1, "https://bmoreart.test/curator.png")] })]) }];
    const bare = await collate(hunting(() => outcome(found(OWN))), WEEKEND, pictured);
    expect(bare.issue.happenings[0]!.image).toMatchObject({ from: "secondary", source: "baltshowplace" });
    expect(asked.filter((a) => a.schema === "describe").at(-1)!.user).toContain("Paulie Boy Blues presents");
    expect(bare.counts).toMatchObject({ browseRedescribed: 1, browsePicturesChosen: 0 });
    // No picture anywhere: the one drawing it had, never a second, and nothing gathered again.
    const unfound = await collate(hunting(() => outcome(found(null))), WEEKEND, show());
    expect(unfound.counts).toMatchObject({ browseRedescribed: 0, browsePicturesChosen: 0 });
    const undrawn = await collate(hunting(() => outcome(found(OWN))), WEEKEND, show());
    expect(undrawn.counts.sketchesMadeHere).toBeGreaterThan(0);
    expect(undrawn.counts.sketchesMadeHere).toBe(unfound.counts.sketchesMadeHere);
    // A ticket page with a picture: its words are no description's, its picture new, so described again with it.
    const TICKETS = "https://www.eventbrite.com/e/crazy-apes-1";
    const ticketed = { ...pages[TICKETS]!, ogImage: "https://fishbowl.test/thumb.png" } as TgifExtracted;
    const base = hunting(() => outcome(found(TICKETS)));
    const reading = (async (r: unknown, profile: string, url: string) => (url === TICKETS ? (reads.push(`${profile} ${url}`), { ok: true, finalUrl: url, title: ticketed.title, warnings: [], extracted: ticketed }) : (base.read as (...a: unknown[]) => unknown)(r, profile, url))) as never;
    const ticket = await collate({ ...base, read: reading }, WEEKEND, show());
    expect(ticket.issue.happenings[0]!.image).toMatchObject({ source: "browse" });
    expect(ticket.counts).toMatchObject({ browseRedescribed: 1, descriptionsRewritten: 1, picturesChosenAgain: 1 });
  });

  it("describes a card again from the page it keeps, never from a source's words that are no description's (a5c0cfd)", async () => {
    const never = show().map((input) => ({ ...input, source: { ...input.source, words: "never" as const } }));
    const { issue, counts } = await collate(hunting(() => outcome(found(OWN))), WEEKEND, never);
    const describing = asked.filter((a) => a.schema === "describe");
    expect(describing.at(-1)!.user).toContain("Paulie Boy Blues presents");
    expect(describing.map((a) => a.user).join("\n")).not.toContain("6:30PM @ Zen West");
    expect(issue.happenings[0]!.blurb).toBe("Six local printmakers open a big new show, with a band to go with it.");
    expect(counts).toMatchObject({ wordsWithheld: 1, browseRedescribed: 1 });
  });

  it("takes a page at an address naming it, others dated under it, as its own", async () => {
    const { issue, counts } = await collate(hunting(() => outcome(found(LIVE))), WEEKEND, show());
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: LIVE, primaryFrom: "browse" });
    expect(counts.browseFound).toBe(1);
    // Its registry row's so: its own, no call.
    const store = new Store(join(dir, "registry-browse-live.sqlite"));
    try {
      store.addBmoretgifHappening({ sponsor_host: "", title: "Crazy Apes, Alive Internet Theory", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: LIVE, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      calls = [];
      const row = await collate({ ...hunting(() => outcome(found(OWN))), store }, WEEKEND, show());
      expect(row.counts).toMatchObject({ rowPageReads: 1, ownFromRow: 1, rowPagesRefused: "" });
      expect(calls).toHaveLength(0);
    } finally {
      store.close();
    }
    // At an address naming one of its people, its presenter: so for the hunt and for its row.
    const presenting = (people: string[]): Ask => async (call) => (call.stage === "blurb" ? { ...((await model(call)) as object), people } : model(call));
    for (const [people, browsed, fromRow] of [[["Paulie Boy Blues"], 1, 1], [[], 0, 0]] as const) {
      expect((await collate(hunting(() => outcome(found(PRESENTS)), presenting([...people])), WEEKEND, show())).counts.browseFound).toBe(browsed);
      const rowStore = new Store(join(dir, `registry-browse-presents-${browsed}.sqlite`));
      try {
        rowStore.addBmoretgifHappening({ sponsor_host: "", title: "Crazy Apes, Alive Internet Theory", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: PRESENTS, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
        expect((await collate({ ...hunting(() => outcome(found(null)), presenting([...people])), store: rowStore }, WEEKEND, show())).counts.ownFromRow).toBe(fromRow);
      } finally {
        rowStore.close();
      }
    }
  });

  it("takes a list page its answer names by the card's block on it", async () => {
    const { issue, counts } = await collate(hunting(() => outcome(found(SHOWS))), WEEKEND, show());
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: SHOWS, primaryFrom: "browse" });
    expect(files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!.texts[0]).not.toContain("Open Mic");
    expect(counts.browseFound).toBe(1);
  });

  it("leaves the card as it was on a failed call, a low-confidence answer, none, a page not its own or one naming another", async () => {
    const cases: [ReturnType<typeof outcome>, string][] = [
      [outcome(null, false), ""],
      [outcome(found(OWN, "low")), "low confidence 1"],
      [outcome(found(null)), "none 1"],
      [outcome(found("https://www.instagram.com/p/crazyapes/")), "not its own page 1"],
      // Run 56's Ras Griot: a Threads post at its new name.
      [outcome(found("https://www.threads.com/@crazyapes/post/abc")), "not its own page 1"],
      // Run 55's two check-unresolved: a listings site's page, a radio station's community calendar's.
      [outcome(found("https://evvntly.com/event/crazy-apes-at-zen-west-baltimore-2026-10-23/ev-1")), "not its own page 1"],
      [outcome(found("https://www.wypr.test/community-calendar/event/crazy-apes-alive-internet-theory-23-10-2026")), "not its own page 1"],
      [outcome(found("https://paulieboyblues.test/shows/other")), "not-this-happening 1"],
      [outcome(found("https://paulieboyblues.test/shows/gone")), "unread 1"],
      [outcome(found("https://zenwest-baltimore.test/events")), "general 1"],
      [outcome({ ownPageUrl: "paulieboyblues.test/shows/crazy-apes", confidence: "high" }), "none 1"],
    ];
    for (const [answer, refused] of cases) {
      const { issue, counts } = await collate(hunting(() => answer), WEEKEND, show());
      expect(issue.happenings[0]!.primaryFrom).not.toBe("browse");
      expect(files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!.own).not.toBe(true);
      expect(counts).toMatchObject({ browseCalls: 1, browseFound: 0, browseFailed: answer.ok ? 0 : 1, browseRefused: refused });
      // A failed call's tokens are spent all the same.
      expect(counts.browseTokens).toEqual({ cacheRead: 299_215, cacheCreation: 54_208, output: 1_182 });
    }
  });

  it("keeps a ticket page it names as the card's ticket words and main link, never its own words", async () => {
    const TICKETS = "https://www.eventbrite.com/e/crazy-apes-1";
    const { issue } = await collate(hunting(() => outcome(found(TICKETS))), WEEKEND, show());
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: TICKETS, primaryFrom: "browse" });
    const material = files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!;
    expect(material.own).not.toBe(true);
    expect(material.ticketText).toContain("General admission");
    // Its words the writer's all the same (1bcf553 (j): Lenore Raphael's instantseats page, its biography unused).
    expect(asked.filter((a) => a.schema === "describe").at(-1)!.user).toContain("General admission");
    // Its registry row's page a ticket page (Lenore Raphael's row 2930), read first: written from it at once.
    asked = [];
    const store = new Store(join(dir, "registry-browse-tickets.sqlite"));
    try {
      store.addBmoretgifHappening({ sponsor_host: "", title: "Crazy Apes, Alive Internet Theory", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: TICKETS, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      const row = await collate({ ...hunting(() => outcome(found(null))), store }, WEEKEND, show());
      expect(row.issue.happenings[0]).toMatchObject({ primaryUrl: TICKETS, primaryFrom: "own" });
      expect(files.readMaterial(WEEKEND.fri, row.issue.happenings[0]!.id)!.ticketText).toContain("General admission");
      expect(asked.filter((a) => a.schema === "describe").map((a) => a.user)).toEqual([expect.stringContaining("General admission")]);
      // Its curator's words no description's (Balt Show Place's, 296e2c0): written from its ticket page, not the plain line.
      const never = show().map((input) => ({ ...input, source: { ...input.source, words: "never" as const } }));
      const withheld = await collate({ ...hunting(() => outcome(found(null))), store }, WEEKEND, never);
      expect(withheld.counts).toMatchObject({ wordsWithheld: 1, descriptionsPlain: 0 });
      // The check calling it untrue: asked again from its ticket page's words too.
      asked = [];
      const untrue: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, description: { verdict: "wrong", reason: "unsupported" } } : model(call));
      await collate({ ...hunting(() => outcome(found(null)), untrue), store }, WEEKEND, show());
      expect(asked.filter((a) => a.schema === "describe" && a.user.includes("Keep only what a source states")).map((a) => a.user)).toEqual([expect.stringContaining("General admission")]);
    } finally {
      store.close();
    }
    // Run 53's Coffintexts: a promoter's Resident Advisor page, a ticket platform's, named by its name on row 1.
    const RA = "https://ra.co/events/2560733";
    const ra = await collate(hunting(() => outcome(found(RA))), WEEKEND, show());
    expect(ra.issue.happenings[0]).toMatchObject({ primaryUrl: RA, primaryFrom: "browse" });
    expect(ra.issue.happenings[0]!.row1![0]).toMatchObject({ label: "resident advisor", url: RA });
    const raMaterial = files.readMaterial(WEEKEND.fri, ra.issue.happenings[0]!.id)!;
    expect(raMaterial.own).not.toBe(true);
    expect(raMaterial.ticketText).toContain("Tickets $15");
    const MATO = "https://ma.to/event/crazy-apes-live-at-zen-west-23-oct-2026";
    const mato = await collate(hunting(() => outcome(found(MATO))), WEEKEND, show());
    expect(mato.issue.happenings[0]).toMatchObject({ primaryUrl: MATO, primaryFrom: "browse" });
    expect(files.readMaterial(WEEKEND.fri, mato.issue.happenings[0]!.id)!.texts[0]).toContain("Organised by zenwestbaltimore");
    expect(mato.counts.browseFound).toBe(1);
  });

  it("counts a call that throws as failed and leaves the card as it was", async () => {
    const { issue, counts } = await collate({ ...hunting(undefined), browse: () => Promise.reject(new Error("the queue closed")) }, WEEKEND, show());
    expect(issue.happenings[0]!.primaryFrom).not.toBe("browse");
    expect(counts).toMatchObject({ browseCalls: 1, browseFailed: 1, browseFound: 0, browseTokens: { cacheRead: 0, cacheCreation: 0, output: 0 } });
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "browse-1.json"), "utf8"))).toMatchObject({ ok: false, failure: "no answer", kept: null });
  });

  it("makes no call without browse, when browse answers none, or for a card with its own page", async () => {
    // Each card flagged no-own-page with no call is counted by why (run 53: 14 of 33, none said why).
    const unwired = await collate(hunting(undefined, refusing), WEEKEND, show());
    expect(unwired.counts).toMatchObject({ browseCalls: 0, browseSkipped: "no-device 1", flagsRaised: expect.stringContaining("no-own-page 1") });
    expect((await collate(hunting(undefined), WEEKEND, show())).counts.browseSkipped).toBe("");
    const unmetered = await collate({ ...hunting(undefined), browse: () => Promise.resolve({ ...outcome(found(null)), usage: { cache_read_input_tokens: "299215", output_tokens: 5 } }) }, WEEKEND, show());
    expect(unmetered.counts.browseTokens).toEqual({ cacheRead: 0, cacheCreation: 0, output: 5 });
    const unconfigured = await collate(hunting(() => null, refusing), WEEKEND, show());
    expect(unconfigured.counts).toMatchObject({ browseCalls: 0, browseSkipped: "declined 1" });
    expect(calls).toHaveLength(1);
    calls = [];
    const owned = [{ source: SHOWPLACE, state: "ok" as const, listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", primaryUrls: [{ n: 1, url: OWN }], sourceText: "Crazy Apes. 6:30PM @ Zen West" })]) }];
    const { issue } = await collate(hunting(() => outcome(found(OWN))), WEEKEND, owned);
    expect(issue.happenings[0]!.primaryFrom).not.toBe("browse");
    expect(calls).toHaveLength(0);
    // Its own main link at the hunt, refused by the check after: flagged, never the hunt's, and said so.
    const refused = await collate(hunting(() => outcome(found(OWN)), refusing), WEEKEND, owned);
    expect(calls).toHaveLength(0);
    expect(refused.counts).toMatchObject({ browseCalls: 0, browseSkipped: "own-at-hunt 1", flagsRaised: expect.stringContaining("no-own-page 1") });
    // A page named for it that never reads is no page of its own: it is hunted for.
    const unread = [{ source: SHOWPLACE, state: "ok" as const, listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", primaryUrls: [{ n: 1, url: "https://paulieboyblues.test/shows/crazy-apes-moved" }], sourceText: "Crazy Apes. 6:30PM @ Zen West" })]) }];
    const named = await collate(hunting(() => outcome(found(OWN))), WEEKEND, unread);
    expect(named.issue.happenings[0]).toMatchObject({ primaryUrl: OWN, primaryFrom: "browse" });
    expect(calls).toHaveLength(1);
  });

  /** The manager's card on run 54: the row's own page is the hunt's first locator, read through the own-page gate. */
  it("takes a card's earlier registry row's own page when it reads as its own, else hunts on", async () => {
    const cases: [string | null, Record<string, unknown>, number][] = [
      // Its own page, read once with its pictures: its main link, its words its own, no call.
      [OWN, { rowPageReads: 1, ownFromRow: 1, rowPagesRefused: "" }, 0],
      // One that no longer reads, or names another happening: refused, and the hunt asks.
      ["https://paulieboyblues.test/shows/crazy-apes-2025", { rowPageReads: 1, ownFromRow: 0, rowPagesRefused: "unread 1" }, 1],
      ["https://paulieboyblues.test/shows/other", { rowPageReads: 1, ownFromRow: 0, rowPagesRefused: "not-this-happening 1" }, 1],
      // No page of its own in its row: none read.
      [null, { rowPageReads: 0, ownFromRow: 0 }, 1],
      [SHOWS, { rowPageReads: 0, ownFromRow: 0 }, 1],
      ["https://www.instagram.com/p/crazyapes/", { rowPageReads: 0, ownFromRow: 0 }, 1],
      ["https://paulieboyblues.test/", { rowPageReads: 0, ownFromRow: 0 }, 1],
    ];
    for (const [n, [earlierUrl, counted, called]] of cases.entries()) {
      const store = new Store(join(dir, `registry-browse-${n}.sqlite`));
      try {
        const id = store.addBmoretgifHappening({ sponsor_host: "", title: "Crazy Apes, Alive Internet Theory", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: earlierUrl, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
        calls = [];
        reads = [];
        const { issue, counts } = await collate({ ...hunting(() => outcome(found(OWN))), store }, WEEKEND, show());
        expect(counts).toMatchObject(counted);
        expect(calls).toHaveLength(called);
        expect(counts.browseSkipped).toBe("");
        // The page it was given or found is its row's main link from now on.
        expect(store.bmoretgifHappening(id)).toMatchObject({ primary_url: OWN, sponsor_host: "paulieboyblues.test" });
        if (n === 0) {
          expect(issue.happenings[0]).toMatchObject({ primaryUrl: OWN, primaryFrom: "own" });
          expect(JSON.stringify(issue.happenings[0]!.row1)).toContain(OWN);
          const material = files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!;
          expect(material.own).toBe(true);
          expect(material.texts[0]).toContain("Music at 7PM");
          expect(reads.filter((r) => r.endsWith(OWN))).toHaveLength(1);
          // Its own page known, no search for one.
          expect(counts.pictureSearches).toBe(0);
        } else expect(issue.happenings[0]).toMatchObject({ primaryUrl: OWN, primaryFrom: "browse" });
      } finally {
        store.close();
      }
    }
  });

  it("takes a row's ticket page as the card's main link and ticket words, never its own words", async () => {
    const RA = "https://ra.co/events/2560733";
    const store = new Store(join(dir, "registry-browse-ra.sqlite"));
    const page = pages[RA]!;
    // Its pictures the card's first candidates.
    pages[RA] = { ...page, text: `⟦img 1⟧ ${page.text}`, images: [img(1, "https://ra.test/flyer.jpg")] };
    try {
      store.addBmoretgifHappening({ sponsor_host: "", title: "Crazy Apes, Alive Internet Theory", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: RA, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      const searched: unknown[] = [];
      const { issue, counts } = await collate({ ...hunting(() => outcome(found(null))), store, search: async (call: unknown) => (searched.push(call), null) }, WEEKEND, show());
      expect(issue.happenings[0]).toMatchObject({ primaryUrl: RA, primaryFrom: "own" });
      // Its own page known, its picture's gathering searches for none.
      expect(counts.pictureSearches).toBe(0);
      const material = files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!;
      expect(material.own).not.toBe(true);
      expect(material.ticketText).toContain("Tickets $15");
      expect(counts).toMatchObject({ ownFromRow: 1, browseCalls: 0 });
      expect(material.pictureLog!.considered[0]).toMatchObject({ src: "https://ra.test/flyer.jpg", source: "row" });
    } finally {
      pages[RA] = page;
      store.close();
    }
  });

  it("gives a row's page the check calls another's back the link it replaced, the gap said and the row's page with it", async () => {
    const store = new Store(join(dir, "registry-browse-refused.sqlite"));
    try {
      const id = store.addBmoretgifHappening({ sponsor_host: "", title: "Crazy Apes, Alive Internet Theory", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: OWN, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      calls = [];
      const { issue, counts } = await collate({ ...hunting(() => outcome(found(OWN)), refusing), store }, WEEKEND, show());
      expect(issue.happenings[0]!.primaryFrom).toBeUndefined();
      expect(issue.happenings[0]!.primaryUrl ?? null).toBeNull();
      expect(calls).toHaveLength(0);
      expect(counts).toMatchObject({ ownFromRow: 1, rowPagesRefused: "check 1", rowPagesKept: 0, browseSkipped: "own-at-hunt 1", flagsRaised: expect.stringContaining("no-own-page 1") });
      expect(issue.happenings[0]!.flags!.find((f) => f.kind === "no-own-page")!.tried).toEqual(["registry row", "check primary"]);
      expect(store.bmoretgifHappening(id)!.primary_url).toBeNull();
    } finally {
      store.close();
    }
  });

  it("reads no row's page for a card with its own, and gives the row that page whether the card is kept or left out", async () => {
    const owned = [{ source: SHOWPLACE, state: "ok" as const, listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", primaryUrls: [{ n: 1, url: OWN }], sourceText: "Crazy Apes. 6:30PM @ Zen West" })]) }];
    const outside: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, place: { verdict: "wrong", venue: "Chevy Chase", named: true, ownVenue: null, disagree: false, outside: true, reason: "it is in Chevy Chase, MD" } } : model(call));
    const away = { address: "places:x", state: "placed", matched_address: null, lat: null, lon: null, geoid: "24005", matched_at: "x", source: "places", name: "Zen West", formatted_address: "1 York Rd, Towson, MD", google_place_id: "gt", maps_url: null, inCity: false, county: "coordinates", website: null };
    const cases: [string, Partial<ReturnType<typeof hunting>> & { place?: unknown }, string | null][] = [
      ["kept", {}, null],
      ["left out by its check", { ask: outside }, "outside-city"],
      ["left out at its place", { place: async () => away as never }, "outside-city"],
    ];
    for (const [n, [, over, reason]] of cases.entries()) {
      const store = new Store(join(dir, `registry-browse-owned-${n}.sqlite`));
      try {
        const id = store.addBmoretgifHappening({ sponsor_host: "paulieboyblues.test", title: "Crazy Apes, Alive Internet Theory", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: "https://paulieboyblues.test/shows/crazy-apes-2025", ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
        const { issue, counts } = await collate({ ...hunting(undefined), store, ...over } as never, WEEKEND, owned);
        if (reason) expect(issue.excluded?.find((x) => x.title === "Crazy Apes, Alive Internet Theory")).toMatchObject({ reason });
        else expect(issue.happenings[0]).toMatchObject({ primaryUrl: OWN, primaryFrom: "own" });
        expect(counts).toMatchObject({ rowPageReads: 0, rowPagesKept: 0 });
        expect(store.bmoretgifHappening(id)!.primary_url).toBe(OWN);
      } finally {
        store.close();
      }
    }
  });

  /** Run 54's Coffintexts and ten more: run 53's hunt found the page, run 54 showed the venue's site and wrote it over the row. */
  it("keeps an own page found by one make for the next, its row never given the venue's site it shows", async () => {
    const GARAGE = "https://rhouse.test/garage/";
    const placed = { address: "places:x", state: "placed", matched_address: null, lat: null, lon: null, geoid: "24510", matched_at: "x", source: "places", name: "Zen West", formatted_address: "5916 York Rd, City, MD", google_place_id: "gz", maps_url: null, inCity: true, county: "coordinates", website: GARAGE };
    const store = new Store(join(dir, "registry-browse-kept.sqlite"));
    const gone = new Set<string>();
    const read = hunting(undefined).read as unknown as (r: unknown, profile: string, url: string) => Promise<unknown>;
    const reading = (browse: Parameters<typeof hunting>[0]) => ({ ...hunting(browse), store, place: async () => placed as never, read: (async (r: unknown, profile: string, url: string) => (gone.has(url) ? { ok: false, error: { code: "upstream", message: "gone" } } : read(r, profile, url))) as never });
    try {
      // The first make's hunt finds it.
      const first = await collate(reading(() => outcome(found(OWN))), WEEKEND, show());
      expect(first.issue.happenings[0]).toMatchObject({ primaryUrl: OWN, primaryFrom: "browse" });
      const id = store.bmoretgifHappeningByUrl(OWN)!.id;
      // The next takes it from the row, no call made.
      calls = [];
      const second = await collate(reading(() => outcome(found(null))), WEEKEND, show());
      expect(second.issue.happenings[0]).toMatchObject({ primaryUrl: OWN, primaryFrom: "own" });
      expect(calls).toHaveLength(0);
      expect(second.counts).toMatchObject({ rowPageReads: 1, ownFromRow: 1, rowPagesKept: 0 });
      // One whose read fails shows the venue's site, hunted for; its row keeps the page.
      gone.add(OWN);
      const third = await collate(reading(() => outcome(found(null))), WEEKEND, show());
      expect(third.issue.happenings[0]).toMatchObject({ primaryUrl: GARAGE, primaryFrom: "venue-site" });
      expect(calls).toHaveLength(1);
      expect(third.counts).toMatchObject({ rowPageReads: 1, ownFromRow: 0, rowPagesRefused: "unread 1", rowPagesKept: 1 });
      expect(store.bmoretgifHappening(id)).toMatchObject({ primary_url: OWN, sponsor_host: "paulieboyblues.test" });
      expect(store.bmoretgifHappeningByUrl(GARAGE)).toBeNull();
    } finally {
      store.close();
    }
  });

  /** Run 53's New Moon Makers Market: its row kept the venue-site link it showed, and that row stopped the call. */
  it("asks for a card whose row knows only the venue's site it shows, this make's or an earlier one's", async () => {
    const GARAGE = "https://rhouse.test/garage/";
    const placed = { address: "places:x", state: "placed", matched_address: null, lat: null, lon: null, geoid: "24510", matched_at: "x", source: "places", name: "Zen West", formatted_address: "5916 York Rd, City, MD", google_place_id: "gz", maps_url: null, inCity: true, county: "coordinates", website: GARAGE };
    const store = new Store(join(dir, "registry-browse-venue-site.sqlite"));
    try {
      // This make's row first, then the same row met again by the next make.
      for (let make = 1; make <= 2; make++) {
        calls = [];
        const { issue, counts } = await collate({ ...hunting(() => outcome(found(null)), refusing), store, place: async () => placed as never }, WEEKEND, show());
        expect(issue.happenings[0]).toMatchObject({ primaryUrl: GARAGE, primaryFrom: "venue-site" });
        expect(calls).toHaveLength(1);
        expect(counts).toMatchObject({ browseCalls: 1, browseSkipped: "" });
        // Its row keeps the link it showed, as before.
        expect(store.bmoretgifHappeningByUrl(GARAGE)).toMatchObject({ title: "Crazy Apes, Alive Internet Theory" });
      }
    } finally {
      store.close();
    }
  });

  it("makes no call once the run is paced, and says so", async () => {
    const pacedReads = { ...hunting(() => outcome(found(OWN)), refusing), read: (async () => ({ ok: false, error: { code: "rate_limited", message: "the next slot for fetch is at …" } })) as never };
    const unread = [{ source: SHOWPLACE, state: "ok" as const, listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T18:30", venue: "Zen West", primaryUrls: [{ n: 1, url: "https://paulieboyblues.test/shows/crazy-apes-moved" }], sourceText: "Crazy Apes. 6:30PM @ Zen West" })]) }];
    const { counts } = await collate(pacedReads, WEEKEND, unread);
    expect(calls).toHaveLength(0);
    expect(counts).toMatchObject({ browseCalls: 0, browseSkipped: "paced 1" });
  });

  it("asks at most its cap a make", async () => {
    const many = Array.from({ length: BROWSE_OWN_PAGE_CAP + 2 }, (_, n) => listing({ title: `Open Studio Number ${n + 1}`, start: "2026-10-24T12:00", venue: "Zen West", sourceText: `Open Studio Number ${n + 1}. Noon @ Zen West` }));
    const { counts } = await collate(hunting(() => outcome(found(null)), refusing), WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", many) }]);
    expect(counts.browseCalls).toBe(BROWSE_OWN_PAGE_CAP);
    // Every card flagged; those asked about are no skips.
    expect(counts.browseSkipped).toBe("cap 2");
    expect(counts.flagsRaised).toContain(`no-own-page ${BROWSE_OWN_PAGE_CAP + 2}`);
    // Each call's tokens summed; a call with no usage, or a field not a number, adds none.
    expect(counts.browseTokens).toEqual({ cacheRead: 299_215 * BROWSE_OWN_PAGE_CAP, cacheCreation: 54_208 * BROWSE_OWN_PAGE_CAP, output: 1_182 * BROWSE_OWN_PAGE_CAP });
  });

  it("words its prompt from the card alone", () => {
    const prompt = browseOwnPagePrompt({ title: "Willow Weaving", start: "2026-10-25", venue: null, address: null, blurb: undefined } as never);
    expect(prompt).toContain('"Willow Weaving", Sunday, October 25, 2026.');
    expect(prompt).not.toContain("What its listing says");
    expect(prompt).toContain("never a guide");
    // Run 58, card r: links followed, never an address guessed; links read when text fails; a framed ticket list opened.
    expect(prompt).toContain("Reach pages by following links from the venue's pages and from the pages you open; never type an address you guessed.");
    expect(prompt).toContain("If reading a page's text fails or shows no links, read the page's links instead (read_page).");
    expect(prompt).toContain("If an events page shows another site's ticket list in a frame, open that list's own address.");
    expect(prompt).not.toContain("The venue's site is");
    expect(browseOwnPagePrompt({ title: "Christmas Shoppe", start: "2026-11-14T10:00", venue: "St. James Academy", address: null, blurb: undefined } as never, "https://www.saintjamesacademy.test/")).toContain('"Christmas Shoppe", Saturday, November 14, 2026, 10:00 AM, at St. James Academy.\nThe venue\'s site is https://www.saintjamesacademy.test/; start there.');
    expect(browseOwnPagePrompt({ title: "Willow Weaving", start: "2026-10-25T14:00", venue: "Making Space", address: "709 N Howard St", blurb: "Weave a basket." } as never)).toContain('"Willow Weaving", Sunday, October 25, 2026, 2:00 PM, at Making Space (709 N Howard St).\nWhat its listing says: Weave a basket.');
  });
});

/**
 * Plan 3b62f7a: run 52's Fishbowl weekend article was BmoreArt's Picks column, syndicated ("BmoreArt Staff"), and BmoreArt
 * Picks is its own source. One person's picks are never two curators' highlights: a capture credited to Picks gives its
 * listings to Picks, dropped when Picks lists its own, else listed under it; the source stays read.
 */
describe("BmoreArt's Picks, syndicated by another source", () => {
  const FISH = { ...source("baltimorefishbowl", "https://fishbowl.test/"), kind: "article-list" as const };
  const PICKS = { ...source("bmoreartpicks", "https://bmoreart.test/contributor/picks"), kind: "article-list" as const };
  const capture = (credited: boolean, capturedAt = "x", id = FISH.id) =>
    files.writeCapture(WEEKEND.fri, { source: id, kind: "article-list", url: FISH.url, hops: [], finalUrl: "https://fishbowl.test/stories/picks/", title: "Picks", capturedAt, text: "", links: [], images: [], bytes: 0, truncated: false, signature: { links: 0, images: 0, dated: 2 }, dated: true, ...(credited ? { creditedTo: "bmoreartpicks" } : {}) } as never);
  const xin = listing({ title: "Xin Ni: Right and Wrong Undone", start: "2026-10-23T16:00", end: "2026-10-23T20:00", venue: "Bond Gallery", primaryUrls: [{ n: 1, url: "https://bmoreart.test/events/xin-ni" }], sourceText: "A solo exhibition." });
  const globe = listing({ title: "Globe Posters for the People", start: "2026-10-24T17:00", venue: "Pinkard Gallery", primaryUrls: [{ n: 2, url: "https://bmoreart.test/events/globe" }], sourceText: "An opening reception." });
  const sourcesOf = (issue: Awaited<ReturnType<typeof collate>>["issue"]) => Object.fromEntries([...issue.happenings, ...(issue.excluded ?? [])].map((h) => [h.title, (h as { sources?: string[] }).sources ?? null]));
  const make = (fish: Listing[], picks: CollateInput | null, deps_: Parameters<typeof collate>[0] = deps(model)) =>
    collate(deps_, WEEKEND, [...(picks ? [picks] : []), { source: FISH, state: "ok", listings: file(FISH.id, fish) }]);

  it("drops its listings when Picks lists its own, and keeps the source read", async () => {
    capture(true);
    // Picks' own capture is never credited away from it, however it was marked.
    capture(true, "x", PICKS.id);
    const { issue, counts } = await make([xin, globe], { source: PICKS, state: "ok", listings: file(PICKS.id, [xin]) });
    expect(sourcesOf(issue)).toEqual({ "Xin Ni: Right and Wrong Undone": ["bmoreartpicks"] });
    expect(counts).toMatchObject({ highlightsSyndicated: 2, listings: 1 });
    expect(issue.sources.find((s) => s.id === FISH.id)).toMatchObject({ state: "ok" });
  });

  it("lists them under Picks when Picks has none", async () => {
    capture(true);
    const { issue, counts } = await make([xin, globe], { source: PICKS, state: "failed", listings: null });
    expect(sourcesOf(issue)).toEqual({ "Xin Ni: Right and Wrong Undone": ["bmoreartpicks"], "Globe Posters for the People": ["bmoreartpicks"] });
    expect(counts).toMatchObject({ highlightsSyndicated: 2, listings: 2 });
  });

  it("leaves a source's own article its own, and one credited to Picks its own when Picks is not in the make", async () => {
    capture(false);
    const own = await make([globe], { source: PICKS, state: "ok", listings: file(PICKS.id, [xin]) });
    expect(sourcesOf(own.issue)).toEqual({ "Xin Ni: Right and Wrong Undone": ["bmoreartpicks"], "Globe Posters for the People": ["baltimorefishbowl"] });
    expect(own.counts.highlightsSyndicated).toBe(0);
    capture(true);
    const alone = await make([globe], null);
    expect(sourcesOf(alone.issue)).toEqual({ "Globe Posters for the People": ["baltimorefishbowl"] });
    expect(alone.counts.highlightsSyndicated).toBe(0);
  });

  it("never brings a dropped listing back by the clock (run 52's rows were credited to the Fishbowl)", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    // Run 52, before the rule: the Fishbowl's own listing of Xin Ni, read before it began.
    capture(false, "2026-10-23T14:00:00Z");
    await make([xin], null, { ...deps(model), store });
    expect(store.bmoretgifListingsOn(WEEKEND.fri).filter((l) => l.source === FISH.id)).toHaveLength(1);
    // Read again at 18:01 (22:01Z), credited to Picks, which lists its own: Xin Ni, begun at 16:00, is listed (dropped), not hidden.
    capture(true, "2026-10-23T22:01:00Z");
    const again = await make([xin], { source: PICKS, state: "ok", listings: file(PICKS.id, [globe]) }, { ...deps(model), store });
    expect(again.counts).toMatchObject({ highlightsSyndicated: 1, listingsCarriedByClock: 0 });
    expect(sourcesOf(again.issue)["Xin Ni: Right and Wrong Undone"]).toBeUndefined();
    store.close();
  });
});

/** Run 53's Mind On Fire, at "James House (DM artists for address)": Places matched a Vrbo rental by its name. */
describe("a place said only on asking", () => {
  const SHOWPLACE = { ...source("baltshowplace", "https://baltshowplace.tumblr.com/"), kind: "rss" as const };
  const VENUE = "James House (DM artists for address)";
  const rental = { address: "places:x", state: "placed", matched_address: null, lat: null, lon: null, geoid: "24510", matched_at: "x", source: "places", name: "The James House", formatted_address: "1 Main St, City, MD", google_place_id: "gj", maps_url: "https://maps.google.test/?cid=1", inCity: true, county: "coordinates", website: "https://www.vrbo.com/pdp/lo/135386110" };
  const shows = (venue: string, address?: string) => [{ source: SHOWPLACE, state: "ok" as const, listings: file("baltshowplace", [listing({ title: "Mind On Fire, Infinity Knives", start: "2026-10-23T20:00", venue, ...(address ? { address } : {}), sourceText: `Mind On Fire, Infinity Knives. 8PM @ ${venue}` })]) }];

  it("is never looked up: its words as given, no map link, no venue site, its place unchecked and said why", async () => {
    const asked: string[] = [];
    const placing = { ...deps(model), place: async (name: string) => (asked.push(name), rental as never) };
    const { issue, counts } = await collate(placing, WEEKEND, shows(VENUE));
    expect(asked).toEqual([]);
    const card = issue.happenings[0]!;
    expect(card.primaryUrl ?? null).toBeNull();
    expect(card.mapUrl).toBeNull();
    expect(card.place).toMatchObject({ name: VENUE, mapsUrl: null, inCity: null });
    expect(card.row1!.find((r) => r.kind === "place")).toEqual({ label: VENUE.toLowerCase(), url: null, kind: "place" });
    expect(JSON.stringify(card)).not.toContain("vrbo");
    expect(counts).toMatchObject({ placeInstructions: 1, placeLookups: 0 });
    // A note, never a look (f5f04e7): a private address is no gap.
    expect(card.notes).toContainEqual({ kind: "place-instruction", reason: "its place is given only on asking: not looked up", tried: [] });
    expect(card.flags?.map((f) => f.kind) ?? []).not.toContain("place-unchecked");
    // An address that says so is the same, whatever the venue.
    const byAddress = await collate(placing, WEEKEND, shows("A House", "TBA"));
    expect(asked).toEqual([]);
    expect(byAddress.counts.placeInstructions).toBe(1);
    // A venue that is a place's name is looked up as before.
    const named = await collate(placing, WEEKEND, shows("The Ottobar"));
    expect(asked).toEqual(["The Ottobar"]);
    expect(named.issue.happenings[0]!.mapUrl).toBe("https://maps.google.test/?cid=1");
  });

  it("is not looked up when its check names the venue", async () => {
    const asked: string[] = [];
    const named: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, place: { verdict: "wrong", venue: "James House", reason: "the house" } } : model(call));
    const { counts } = await collate({ ...deps(named), place: async (name: string) => (asked.push(name), rental as never) }, WEEKEND, shows(VENUE));
    expect(asked).toEqual([]);
    expect(counts.placeLookups).toBe(0);
  });
});

/** The manager's card 7 on run 54: Willow Street Gallery's main link had an e-mail glued on; SPILT's was a mailer's redirect. */
describe("a link made fit to be judged", () => {
  const SPILT = "https://w7r4.engage.squarespace-mail.com/r?m=6ae0e6af&u=https%3A%2F%2Fwww.spiltdc.com%2Fthom-flynn%3Fss_source%3Dsscampaigns&w=6913b407&l=en-US";

  it("cuts an e-mail glued onto a page's address, takes a mailer's redirect at its destination, and refuses what has no page", () => {
    expect(cleanedLink("https://www.dcartsstudios.org/gallery.htmlgallery@dcartsstudios.example")).toEqual({ url: "https://www.dcartsstudios.org/gallery.html", done: "unglued" });
    expect(cleanedLink("https://gallery.test/contact/info@gallery.test")).toEqual({ url: "https://gallery.test/contact/", done: "unglued" });
    expect(cleanedLink("https://gallery.test/aboutinfo@gallery.test")).toEqual({ url: "https://gallery.test/", done: "unglued" });
    expect(cleanedLink("https://gallery.test/visit,info@gallery.test")).toEqual({ url: null, done: "refused" });
    expect(cleanedLink("https://gallery.test/contact?email=info@gallery.test")).toEqual({ url: "https://gallery.test/contact?email=info@gallery.test", done: null });
    expect(cleanedLink(SPILT)).toEqual({ url: "https://www.spiltdc.com/thom-flynn?ss_source=sscampaigns", done: "unwrapped" });
    expect(cleanedLink("https://w7r4.engage.squarespace-mail.com/r?m=6ae0e6af")).toEqual({ url: null, done: "refused" });
    expect(cleanedLink("https://www.google.com/url?q=https://own.test/e&sa=D")).toEqual({ url: "https://own.test/e", done: "unwrapped" });
    // A redirect to a redirect: its last destination.
    expect(cleanedLink(`https://www.google.com/url?q=${encodeURIComponent(SPILT)}`)).toEqual({ url: "https://www.spiltdc.com/thom-flynn?ss_source=sscampaigns", done: "unwrapped" });
    // An opaque newsletter tracker is asked where it leads when its page is read; a page's own @ stays.
    expect(cleanedLink("https://r20.rs6.net/tn.jsp?f=001abc")).toEqual({ url: "https://r20.rs6.net/tn.jsp?f=001abc", done: null });
    expect(cleanedLink("https://medium.test/@writer/a-show")).toEqual({ url: "https://medium.test/@writer/a-show", done: null });
    expect(cleanedLink("mailto:gallery@dcartsstudios.example")).toEqual({ url: "mailto:gallery@dcartsstudios.example", done: null });
  });

  it("cleans a listing's links and a read page's before any rule judges them", async () => {
    const OWN = "https://www.spiltdc.com/thom-flynn?ss_source=sscampaigns";
    const DETAIL = "https://bmoreart.test/events/eyes-peeled";
    const pages: Record<string, TgifExtracted> = {
      [OWN]: { title: "Eyes Peeled | SPILT", finalUrl: OWN, text: "Thom Flynn: Eyes Peeled. Opening reception Saturday, October 24, 2026, 4-7pm.", links: [], images: [] },
      [DETAIL]: { title: "Thom Flynn: Eyes Peeled | BmoreArt", finalUrl: DETAIL, text: "Thom Flynn: Eyes Peeled ⟦1⟧ Gallery ⟦2⟧ Newsletter ⟦3⟧", links: [{ n: 1, url: "https://www.dcartsstudios.org/gallery.htmlgallery@dcartsstudios.example", text: "Gallery" }, { n: 2, url: "https://w7r4.engage.squarespace-mail.com/r?m=1", text: "Newsletter" }, { n: 3, url: "https://r20.rs6.net/tn.jsp?f=001abc", text: "More" }], images: [] },
    };
    const read = (async (_r: unknown, _p: string, url: string) => (reads.push(url), pages[url] ? { ok: true, finalUrl: url, title: pages[url]!.title, warnings: [], extracted: pages[url] } : { ok: false, error: { code: "upstream", message: "nope" } })) as never;
    const { issue, counts } = await collate({ ...deps(model), read }, WEEKEND, [{ source: { ...source("bmoreart", "https://bmoreart.test/events"), kind: "page" as const }, state: "ok", listings: file("bmoreart", [listing({ title: "Thom Flynn: Eyes Peeled", start: "2026-10-24T16:00", venue: "SPILT", primaryUrls: [{ n: 1, url: SPILT }, { n: 2, url: DETAIL }], sourceText: "Thom Flynn: Eyes Peeled, 4-7pm" })]) }]);
    // Its own page at the redirect's destination, read and taken; the redirect never read.
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: OWN, primaryFrom: "own" });
    expect(reads.some((r) => r.includes("squarespace-mail"))).toBe(false);
    const links = files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!.links;
    expect(links).toContain("https://www.dcartsstudios.org/gallery.html");
    expect(links.some((l) => l.includes("@") || l.includes("squarespace-mail") || l.includes("rs6.net"))).toBe(false);
    // The opaque tracker asked where it leads (nowhere, in a test) and dropped, as a newsletter's is.
    expect((counts.linksCleaned ?? "").split(", ").sort()).toEqual(["refused 1", "unglued 1", "unresolved 1", "unwrapped 1"]);
    // The next make takes the detail page as kept, unread, its links cleaned all the same: one kept before this rule too.
    files.writeDetail(WEEKEND.fri, DETAIL, { url: DETAIL, readAt: "2026-10-23T08:00:00.000Z", page: pages[DETAIL]!, pictures: [] });
    const again = await collate({ ...deps(model), read }, WEEKEND, [{ source: { ...source("bmoreart", "https://bmoreart.test/events"), kind: "page" as const }, state: "ok", listings: file("bmoreart", [listing({ title: "Thom Flynn: Eyes Peeled", start: "2026-10-24T16:00", venue: "SPILT", primaryUrls: [{ n: 1, url: SPILT }, { n: 2, url: DETAIL }], sourceText: "Thom Flynn: Eyes Peeled, 4-7pm" })]) }]);
    expect(again.counts.curatorDetailsReused).toBe(1);
    // Its tracker asked where it leads too (run 56's Highlandtown, kept by run 55's code).
    expect(files.readMaterial(WEEKEND.fri, again.issue.happenings[0]!.id)!.links.some((l) => l.includes("@") || l.includes("squarespace-mail") || l.includes("rs6.net"))).toBe(false);
    expect((again.counts.linksCleaned ?? "").split(", ").sort()).toEqual(["refused 1", "unglued 1", "unresolved 1", "unwrapped 1"]);
  });

  /** Run 56: Highlandtown First Friday Art Walk's main link was a Constant Contact tracker. */
  it("asks a listing's newsletter tracker where it leads, drops one that cannot say, and never takes a tracker for a main link", async () => {
    const TRACKER = "https://z8n7z8xab.cc.rs6.net/tn.jsp?f=001abc";
    const WALK = "https://southeastcdc.test/first-friday";
    const pages: Record<string, TgifExtracted> = { [WALK]: { title: "Highlandtown First Friday Art Walk", finalUrl: WALK, text: "Highlandtown First Friday Art Walk. Friday, October 23, 2026, 5-9pm.", links: [], images: [] }, [TRACKER]: { title: "Highlandtown First Friday Art Walk", finalUrl: TRACKER, text: "Highlandtown First Friday Art Walk. Friday, October 23, 2026, 5-9pm.", links: [], images: [] } };
    const read = (async (_r: unknown, _p: string, url: string) => (reads.push(url), pages[url] ? { ok: true, finalUrl: url, title: pages[url]!.title, warnings: [], extracted: pages[url] } : { ok: false, error: { code: "upstream", message: "nope" } })) as never;
    const walk = [{ source: source("beat", "https://beat.test/events"), state: "ok" as const, listings: file("beat", [listing({ title: "Highlandtown First Friday Art Walk", start: "2026-10-23T17:00", venue: "Highlandtown", primaryUrls: [{ n: 1, url: TRACKER }], sourceText: "Highlandtown First Friday Art Walk, 5-9pm" })]) }];
    const located: string[] = [];
    const led = await collate({ ...deps(model), read, locate: async (url: string) => (located.push(url), url === TRACKER ? WALK : null) }, WEEKEND, walk);
    expect(located).toEqual([TRACKER]);
    expect(led.issue.happenings[0]).toMatchObject({ primaryUrl: WALK, primaryFrom: "own" });
    expect(led.counts.linksCleaned).toBe("unwrapped 1");
    reads = [];
    const nowhere = await collate({ ...deps(model), read, locate: async () => null }, WEEKEND, walk);
    expect(nowhere.issue.happenings[0]!.primaryUrl ?? "").not.toContain("rs6.net");
    expect(reads.some((r) => r.includes("rs6.net"))).toBe(false);
    expect(nowhere.counts.linksCleaned).toBe("unresolved 1");
    // A registry row that kept one from before: never read as its own page.
    const store = new Store(join(dir, "registry-tracker.sqlite"));
    try {
      store.addBmoretgifHappening({ sponsor_host: "", title: "Highlandtown First Friday Art Walk", first_seen: "2026-10-16", last_seen: "2026-10-16", kind: "one-weekend", primary_url: TRACKER, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null });
      reads = [];
      const row = await collate({ ...deps(model), read, locate: async () => null, store }, WEEKEND, [{ ...walk[0]!, listings: file("beat", [listing({ title: "Highlandtown First Friday Art Walk", start: "2026-10-23T17:00", venue: "Highlandtown", sourceText: "Highlandtown First Friday Art Walk, 5-9pm" })]) }]);
      expect(row.counts.rowPageReads).toBe(0);
      expect(reads.some((r) => r.includes("rs6.net"))).toBe(false);
      expect(row.issue.happenings[0]!.primaryUrl ?? "").not.toContain("rs6.net");
    } finally {
      store.close();
    }
  });
});

describe("a search through the runner's search mode", () => {
  const BAM = "https://redemmas.test/events/bam";
  const pages: Record<string, TgifExtracted> = { [BAM]: { title: "Back To School With Bam", finalUrl: BAM, text: "Back To School With Bam: Abolition 101. Saturday, October 24, noon.", links: [], images: [] } };
  const reading = { read: (async (_r: unknown, _p: string, url: string) => (pages[url] ? { ok: true, finalUrl: url, title: pages[url]!.title, warnings: [], extracted: pages[url] } : { ok: false, error: { code: "upstream", message: "nope" } })) as never };
  const textOnly = [{ source: source("beat", "https://beat.test/events"), state: "ok" as const, listings: file("beat", [listing({ title: "Back To School With Bam", start: "2026-10-24T12:00", venue: "Red Emma's" })]) }];
  const USAGE = { cache_read_input_tokens: 1_000, cache_creation_input_tokens: 200, output_tokens: 30 };
  // Its sources the pages it fetched: an address no source carries is a guess, refused uncited (fa47d4e).
  const searchOutcome = (text: string, ok = true) => ({ ok, failure: ok ? null : "timeout", answer: ok ? sourced({ text, grounded: true, citations: [], sources: [] as { uri: string; url?: string; title: string | null }[] }) : null, device: "mini", steps: 3, usage: USAGE });
  const making = (search: ((call: { system: string; user: string }) => ReturnType<typeof searchOutcome> | null) | undefined, grounded = true, ask: Ask = model) => {
    const searched: string[] = [];
    const described: string[] = [];
    const out = {
      ...deps(ask),
      ...reading,
      remember: false,
      ...(search ? { search: (call: { system: string; user: string }) => (searched.push(call.system.split("\n")[0]!), search(call) === null ? null : Promise.resolve(search(call))) } : {}),
      ...(grounded ? { describe: (async (call: { system: string }) => (call.system.startsWith("You find the web page") ? (described.push("ownpage"), sourced({ text: BAM, grounded: true, citations: [] })) : { text: "A show.", grounded: false })) as never } : {}),
    };
    return { deps: out, searched, described };
  };

  it("asks the searcher for its own page, the grounded call never, the answer read by the same gate", async () => {
    const m = making(() => searchOutcome(BAM));
    const { issue, counts } = await collate(m.deps as never, WEEKEND, textOnly);
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: BAM, primaryFrom: "search" });
    expect(m.described).toEqual([]);
    expect(m.searched.length).toBeGreaterThan(0);
    expect(counts).toMatchObject({ searchFailed: 0, searchDeclined: 0, pictureSearchReads: 1 });
    expect(counts.searchFound).toBe(counts.searchCalls);
    const calls = counts.searchCalls!;
    expect(calls).toBeGreaterThan(0);
    expect(counts.searchTokens).toEqual({ cacheRead: 1_000 * calls, cacheCreation: 200 * calls, output: 30 * calls });
  });

  it("falls back to the grounded call when the searcher fails or makes no call, and counts which", async () => {
    const failed = making(() => searchOutcome("", false));
    const f = await collate(failed.deps as never, WEEKEND, textOnly);
    expect(f.issue.happenings[0]).toMatchObject({ primaryUrl: BAM, primaryFrom: "search" });
    expect(failed.described).toContain("ownpage");
    expect(f.counts.searchFailed).toBe(f.counts.searchCalls);
    expect(f.counts.searchFound).toBe(0);
    const declined = making(() => null);
    const d = await collate(declined.deps as never, WEEKEND, textOnly);
    expect(d.issue.happenings[0]).toMatchObject({ primaryUrl: BAM });
    expect(d.counts).toMatchObject({ searchCalls: 0, searchFound: 0 });
    expect(d.counts.searchDeclined).toBeGreaterThan(0);
  });

  it("searches with no grounded call wired, and with neither, none", async () => {
    const only = making(() => searchOutcome(BAM), false);
    const { issue } = await collate(only.deps as never, WEEKEND, textOnly);
    expect(issue.happenings[0]).toMatchObject({ primaryUrl: BAM, primaryFrom: "search" });
    const neither = making(undefined, false);
    const none = await collate(neither.deps as never, WEEKEND, textOnly);
    expect(none.counts).toMatchObject({ pictureSearches: 0, searchCalls: 0 });
  });

  it("asks the searcher alone for a performer's page, a start time, and the check's own-page search", async () => {
    const SHOWPLACE = { ...source("baltshowplace", "https://baltshowplace.tumblr.com/"), kind: "rss" as const };
    const none = () => searchOutcome("NONE");
    const naming: Ask = async (call) => (JSON.stringify(call.schema).includes('"people"') && !isCheck(call.schema) && !JSON.stringify(call.schema).includes('"groups"') ? { ...((await model(call)) as object), people: ["Crazy Apes"] } : model(call));
    const performer = making(none, false, naming);
    await collate(performer.deps as never, WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T19:00", venue: "Zen West", sourceText: "Crazy Apes, Alive Internet Theory. 7PM @ Zen West" })]) }]);
    expect(performer.searched.some((line) => line.startsWith("You find the own web page of one performer"))).toBe(true);
    const clockless = making(none, false);
    await collate(clockless.deps as never, WEEKEND, [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "Harvest Supper", start: "2026-10-24", venue: "The Hall" })]) }]);
    expect(clockless.searched.some((line) => line.startsWith("You find when"))).toBe(true);
    // A card with a page of its own at collation, called no page of its own by its check: searched for then.
    const refusing: Ask = async (call) => (isCheck(call.schema) ? { ...CHECKED_OK, primary: { verdict: "wrong", link: null, reason: "a listing" } } : model(call));
    const checked = making(none, false, refusing);
    await collate(checked.deps as never, WEEKEND, [{ source: source("beat", "https://beat.test/events"), state: "ok", listings: file("beat", [listing({ title: "A gallery opening", start: "2026-10-23T19:00", venue: "Gallery", primaryUrls: [{ n: 1, url: "https://gallery.test/opening" }] })]) }]);
    expect(checked.searched.filter((line) => line.startsWith("You find the web page")).length).toBeGreaterThan(0);
  });

  /** Card 6: the runner asks each kind at its own effort; the grounded call never sees the kind; a record says who answered. */
  it("names each search's kind to the searcher, and its record who answered, at what effort and with what model", async () => {
    const kinds: (string | undefined)[] = [];
    const by = { effort: 2, model: "claude-sonnet-5-5" };
    const SHOWPLACE = { ...source("baltshowplace", "https://baltshowplace.tumblr.com/"), kind: "rss" as const };
    const naming: Ask = async (call) => (JSON.stringify(call.schema).includes('"people"') && !isCheck(call.schema) && !JSON.stringify(call.schema).includes('"groups"') ? { ...((await model(call)) as object), people: ["Crazy Apes"] } : model(call));
    const m = making((call) => (kinds.push((call as { kind?: string }).kind), { ...searchOutcome("NONE"), by }), false, naming);
    await collate(m.deps as never, WEEKEND, [{ source: SHOWPLACE, state: "ok", listings: file("baltshowplace", [listing({ title: "Crazy Apes, Alive Internet Theory", start: "2026-10-23T19:00", venue: "Zen West", sourceText: "Crazy Apes, Alive Internet Theory. 7PM @ Zen West" }), listing({ title: "Harvest Supper", start: "2026-10-24", venue: "The Hall" })]) }]);
    expect([...new Set(kinds)].sort()).toEqual(["ownpage", "performer", "times"]);
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8")).searcher).toEqual(by);
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "performer-1.json"), "utf8")).searcher).toEqual(by);
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "times-1.json"), "utf8")).searcher).toEqual(by);
    // The grounded call answering: none named.
    const grounded = making(() => searchOutcome("", false));
    await collate(grounded.deps as never, WEEKEND, textOnly);
    expect(JSON.parse(readFileSync(join(dir, WEEKEND.fri, "searches", "ownpage-1.json"), "utf8")).searcher).toBeNull();
    // The kind reaches the searcher alone; an answer kept from before it said who (run 54's) answered at its kind's effort.
    let described: unknown = null;
    const answer = await webAnswer({ search: (call) => ((described = call), Promise.resolve(searchOutcome("x"))), describe: async (call) => ((described = call), { text: "g", grounded: true }) }, { system: "s", user: "u" }, "ownpage");
    expect(described).toEqual({ system: "s", user: "u", kind: "ownpage" });
    expect(answer!.searcher).toEqual({ effort: 2, model: null });
    await webAnswer({ search: () => Promise.resolve(searchOutcome("", false)), describe: async (call) => ((described = call), { text: "g", grounded: true }) }, { system: "s", user: "u" }, "times");
    expect(described).toEqual({ system: "s", user: "u" });
    // One started ahead of its card is asked as its kind too.
    await searchAhead({ search: (call) => ((described = call), Promise.resolve(searchOutcome("x"))) }, { searchesAhead: 0 } as never, { system: "s", user: "ahead" }, "performer");
    expect(described).toEqual({ system: "s", user: "ahead", kind: "performer" });
  });

  it("answers a start-time search too, as its shape", async () => {
    expect(await webAnswer({ search: () => Promise.resolve(searchOutcome("Saturday 8pm")) }, { system: "s", user: "u" })).toMatchObject({ text: "Saturday 8pm", grounded: true, searcher: { effort: 1, model: null } });
    expect(await webAnswer({ search: () => Promise.resolve(searchOutcome("", false)), describe: async () => ({ text: "from Gemini", grounded: true }) }, { system: "s", user: "u" })).toEqual({ text: "from Gemini", grounded: true });
    expect(await webAnswer({ search: () => null }, { system: "s", user: "u" })).toBeNull();
  });
});

describe("the card descriptions' writer", () => {
  const RICH = "The Harbor Quartet plays chamber works by Haydn, Beethoven and Florence Price in the museum's sculpture court, with a short talk on each piece, a reception afterward with local bakers, and a children's corner with instruments to try.";
  const input = (sourceText: string, title = "Harbor Quartet") => [{ source: source("beat", "https://beat.test/events"), state: "ok" as const, listings: file("beat", [listing({ title, start: "2026-10-24T19:00", venue: "The Museum", sourceText })]) }];
  const making = (write: (call: { system: string; user: string; images?: unknown[] }) => unknown, extra: object = {}) => {
    const written: { system: string; user: string; images: number }[] = [];
    const grounded: string[] = [];
    const out = {
      ...deps(model),
      write: (async (call: { system: string; user: string; images?: unknown[] }) => (written.push({ system: call.system, user: call.user, images: call.images?.length ?? 0 }), write(call))) as never,
      describe: (async (call: { system: string }) => (grounded.push(call.system.split("\n")[0]!), { text: "Gemini's words.", grounded: false })) as never,
      ...extra,
    };
    return { deps: out, written, grounded };
  };

  it("writes each description with the writer, never the grounded call, when the material says enough", async () => {
    const m = making(() => ({ description: "The Harbor Quartet plays Haydn, Beethoven and Florence Price in the sculpture court." }));
    const { issue, counts } = await collate(m.deps as never, WEEKEND, input(RICH));
    // Card 10: the composer's name is no price; written once.
    expect(issue.happenings[0]!.blurb).toBe("The Harbor Quartet plays Haydn, Beethoven and Florence Price in the sculpture court.");
    expect(m.written).toHaveLength(1);
    expect(m.written[0]!.user).toContain(RICH.slice(0, 60));
    expect(m.written[0]!.user).not.toContain("What a search found");
    expect(m.grounded.filter((line) => line.startsWith("You write the description"))).toEqual([]);
    expect(counts).toMatchObject({ descriptionsWritten: 1, descriptionsWriterFailed: 0, descriptionSearches: 0, descriptionsUnwired: 0 });
    // A writer with no grounded call wired is wired all the same.
    const { describe: _d, ...writerOnly } = m.deps as Record<string, unknown>;
    expect((await collate(writerOnly as never, WEEKEND, input(RICH))).counts).toMatchObject({ descriptionsWritten: 1, descriptionsUnwired: 0 });
  });

  it("searches first for a card whose material says little, and writes from what it found, its pages cited", async () => {
    const PAGE = "https://quartet.test/fall";
    const searched: string[] = [];
    const kinds: (string | undefined)[] = [];
    const search = (call: { system: string; kind?: string }) => (searched.push(call.system.split("\n")[0]!), kinds.push(call.kind), Promise.resolve({ ok: true, failure: null, answer: { text: "The Harbor Quartet plays Ravel's string quartet.", grounded: true, citations: [{ text: "Ravel", uri: PAGE, url: PAGE, title: "quartet.test" }], sources: [{ uri: PAGE, url: PAGE, title: "quartet.test" }] }, device: null, steps: 2, usage: null }));
    const m = making(() => ({ description: "The Harbor Quartet plays Ravel's string quartet." }), { search });
    const { issue, counts } = await collate(m.deps as never, WEEKEND, input("Harbor Quartet at the museum."));
    expect(searched.filter((line) => line.startsWith("You find what the web's pages state about one happening"))).toHaveLength(1);
    // Asked as the writer's facts (card 6).
    expect(kinds).toContain("facts");
    expect(m.written[0]!.user).toContain("What a search found:\nThe Harbor Quartet plays Ravel's string quartet.");
    expect(m.written[0]!.system).toContain("and what a search finds");
    expect(counts).toMatchObject({ descriptionSearches: 1, descriptionsWritten: 1 });
    expect(files.readMaterial(WEEKEND.fri, issue.happenings[0]!.id)!.searched).toEqual(["quartet.test"]);
    // A search that finds nothing: written from the material alone.
    const none = making(() => ({ description: "Chamber music at the museum." }), { search: () => Promise.resolve({ ok: true, failure: null, answer: { text: "NONE", grounded: true, citations: [], sources: [] }, device: null, steps: 1, usage: null }) });
    const alone = await collate(none.deps as never, WEEKEND, input("Harbor Quartet at the museum."));
    expect(none.written[0]!.user).not.toContain("What a search found");
    expect(files.readMaterial(WEEKEND.fri, alone.issue.happenings[0]!.id)!.searched).toBeUndefined();
  });

  /** Card 10: the composer's surname alone, her full name in the material: no price, never cut, never asked again. */
  it("keeps a description naming a composer its material names, as the blurb, the writer and the check read it", async () => {
    const said = "The program pairs Price's first quartet with Ravel. Haydn and Beethoven follow.";
    const blurbs: string[] = [];
    const ask: Ask = async (call) => (JSON.stringify(call.schema).includes('"people"') && !isCheck(call.schema) && !JSON.stringify(call.schema).includes('"groups"') ? (blurbs.push(call.user), { ...((await model(call)) as object), blurb: said }) : model(call));
    const m = making(() => ({ description: said }));
    const { issue, counts } = await collate({ ...(m.deps as object), ask } as never, WEEKEND, input(RICH));
    expect(issue.happenings[0]!.blurb).toBe(said);
    expect(m.written).toHaveLength(1);
    expect(blurbs).toHaveLength(1);
    expect(counts.pricesCut).toBe(0);
  });

  it("lets the grounded call write when the writer fails or answers nothing, and counts it", async () => {
    for (const write of [() => Promise.reject(new Error("HTTP 402")), () => ({ description: "" }), () => null]) {
      const m = making(write);
      const { issue, counts } = await collate(m.deps as never, WEEKEND, input(RICH));
      expect(issue.happenings[0]!.blurb).toBe("Gemini's words.");
      expect(m.grounded.some((line) => line.startsWith("You write the description"))).toBe(true);
      expect(counts).toMatchObject({ descriptionsWritten: 0, descriptionsWriterFailed: 1 });
    }
  });

  it("is never asked when no writer is wired: the grounded call writes, as before", async () => {
    const m = making(() => ({ description: "x" }));
    const { write: _w, ...unwired } = m.deps as Record<string, unknown>;
    const { counts } = await collate(unwired as never, WEEKEND, input("Harbor Quartet at the museum."));
    expect(m.written).toEqual([]);
    expect(m.grounded.some((line) => line.startsWith("You write the description"))).toBe(true);
    expect(counts).toMatchObject({ descriptionSearches: 0, descriptionsWritten: 0 });
    expect(needsSearch("Harbor Quartet", ["Harbor Quartet at the museum."])).toBe(true);
    expect(needsSearch("Harbor Quartet", [RICH])).toBe(false);
    // Its title's words are no more than it: a long title alone says little.
    const long = "Harbor Quartet Plays Haydn Beethoven Ravel Schubert Brahms Dvorak Bartok Janacek Smetana Grieg Sibelius Nielsen Elgar Holst Britten Walton Tippett Ireland";
    expect(needsSearch(long, [long])).toBe(true);
    expect(SEARCH_FIRST_WORDS).toBe(20);
  });
});
