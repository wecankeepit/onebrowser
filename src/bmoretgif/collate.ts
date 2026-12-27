/**
 * bmoreTGIF's collation, M40 piece 3: the weekend's listings, from every
 * source, into the issue — one entry per happening, the seam to the bridge.
 *
 * v1 filled the one-weekend section: the listings that start and end inside
 * the weekend. v2 (a) takes every listing of the weekend and, after matching,
 * admits a happening only when a curated source highlighted it, then places it
 * by the two-section principle (issue.ts, `placeHappening`): a run with
 * performance times this weekend is multi-weekend, labelled as the archive's
 * runs are ("Fri-Sat 8p, Sun 2p through Nov 8") and given no picture, as the
 * archive's are not; an exhibition is one-weekend on its launch weekend only;
 * a Friday start before 2:30 p.m. counts only when it ends after. What is left
 * out is kept in the issue's `excluded`, with why. For the rest, in order (the
 * manager's rulings of 23 October 2026):
 *
 * 1. **Matching** (v2 b, dedup.ts). Listings that link one event's page are
 *    one happening; the rest are blocked by a shared day and venue or
 *    sponsor's site, or titles that agree, and each block is judged by one
 *    small model call, which also names the standing ones; never one call
 *    over the whole weekend. Then one title at one place is one run.
 * 1b. **The curator's detail page** (plan b3f2695, "Photograph 51"): when a
 *    happening's links are only its curators' own pages (bmoreart's
 *    /events/<slug>), one of them is read, once, pictures too, and what it
 *    links out to becomes its primary candidates; its declared place fills a
 *    missing venue, its text joins the blurb's, its pictures the candidates.
 *    And (36ba15a) every listing's event page on a calendar curator's site is
 *    read whole the same way, its postal address filling a missing one before
 *    the place is looked up (d3d28df). Never a second hop into the curator's site.
 * 2. **The primary URL.** The happening's own page, not a curator's: its
 *    links, off the curators' sites and off any signed-in profile's domain
 *    (those are secondaries by definition), read through the reading path on
 *    anon, at most three; the first whose page names the happening (most of
 *    the title's words on it) is the primary, and gives the primary text and
 *    pictures. None passing, never a curator's own listing (f77a7c1): the venue's site
 *    from its Places hit, else no main link at all.
 * 2b. **Occurrences** (plan b3f2695): the dates and times the event's own
 *    page declares (its schema.org events), else one small model call over
 *    its words, and its ticket page's when that is read; those inside the
 *    weekend, open to a 2:30 p.m. Friday arrival, make its label ("Fri 7p
 *    (also Sat 7p, Sun 3p)") and its place in the order. A listing's own
 *    date is the fallback.
 * 2c. **The ticket companion** (plan b3f2695): the event's own page's
 *    schema.org offer, else its link to a ticketing site, else its
 *    "Tickets" anchor; its curator's detail page's, or a listing's ticketing
 *    link, without one. Shown after the primary, the archive's "host |
 *    companion", and the page the sold-out hop reads.
 * 3. **The picture.** Candidates, the primary page's first, then the
 *    curators': at most six, each from the bytes the tab that showed its page
 *    loaded (the primary read's own, a capture's saved beside it; bmoreart
 *    refuses a picture asked for from anywhere else), else fetched through
 *    via's asset route (`fetchViaAsset`: the profile's cookies, its guard, no
 *    navigation); measured from their bytes, icons and strips left out. The model is shown
 *    them as ≤512 px JPEGs and picks the one for a phone-sized page; the pick
 *    is saved as `<friday>/images/<id>.jpg`, ≤1000 px.
 * 4. **The blurb.** At most sixty words, informative, engaging and truthful,
 *    drawing on all the text retrieved (the owner withdrew the no-copy rule,
 *    85150be); asked once more with the reason if the first is empty, too long
 *    or opens in house style, and left empty, counted, if the second is too.
 * 4b. **Sold out** (v2 d, soldout.ts): a one-weekend happening a curator
 *    marks sold out, or whose own page says so beside its name, or whose
 *    ticket link (one hop, read as a page, at most MAX_TICKET_READS a run)
 *    says so, goes to the sold-out section, with the words as evidence and no
 *    picture, as the archive's have none.
 * 4c. **The place** (plan 73a4bc3): the blurb's call also composes the most
 *    meaningful name for where it happens, room or hall then institution
 *    ("F. Scott Black Theatre at CCBC Essex"), from the listings and what its
 *    page declares; the venue as written without one. Worker one's lookup
 *    (Google Places, then the Census county) gives its place link and the
 *    city test: a place outside Baltimore City (GEOID 24510) is left out, as
 *    is one the map cannot find. Without a lookup (no key yet), nothing is
 *    left out and the search link stays.
 * 4d. **The trailer** (plans 4b9dd55, 3522484): a curator's own YouTube
 *    link; else, when the blurb's call names the people who draw attention
 *    at it, one YouTube results page read on anon and one call naming the
 *    person each video shares with it; kept only when confident and named,
 *    the most viewed (trailer.ts). A YouTube channel the listing or its own
 *    page links is read first, its videos taken when they name an act; a
 *    results page naming none of them falls back to a search per act, the
 *    first two (fa47d4e (2)). At most MAX_TRAILER_SEARCHES pages a run.
 * 5. **The rest.** The start label ("Fri 6p (also Sat noon)"), the Maps
 *    search on venue and address (null with neither), the secondaries, and
 *    the sources that highlighted it.
 */
import type { Registry } from "../registry/index.ts";
import type { BmoretgifEdit, BmoretgifHappening, BmoretgifListing, BmoretgifNote, BmoretgifPlace, BmoretgifPreference, BmoretgifRunHappening, Store } from "../store/index.ts";
import { PictureRefused, type ImageAnswer } from "./image-model.ts";
import { readAsOperator, type PagePicture, type PicturesOption } from "../consumers/googlong/fetch-page.ts";
import { fetchViaAsset } from "../via/fetch.ts";
import { claimants, registrableOf, resolveProfile } from "../policy/resolve.ts";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PICKS_SOURCE, trackerDestination } from "./capture.ts";
import { blankIcon, platformMark, withStar } from "./icon-pixels.ts";
import { isTracker, resolveTrackers } from "./newsletter.ts";
import { type CardMaterial, editedIssue, type PictureLog, materialHash, rewriteIssue, wholeSentences } from "./edits.ts";
import { nothingToAttend, widgetSelection, type CardFlag, CHECK_SCHEMA, type CheckVerdicts, checkPrompt, datesIn, leftOutQuoted, nearbyTitles, ownTexts, presentedBy, quoteAgain, quotableTexts, quotedStart, quotedVenue, quoteOwed, refutes, runOverDays, sharesEvidence, validCheck, WEEKLY } from "./check.ts";
import { EXAMPLES, examplesFrom, guidanceLines, notesFor } from "./guidance.ts";
import { cropOf, type Facts, hostOf, inside, matches, mergeOf, sectionOf, underHost } from "./preferences.ts";
import { cardBudget, CARD_TYPE, CHARS_PER_LINE, CONTENT, IMAGE_MIN_HEIGHT_RATIO, PICTURE_LINE_PT, ROOM } from "./card.ts";
import type { GroundedAnswer } from "./grounded.ts";
import { isTgifExtracted, signatureOf, tgifExtractExpression, finishTgif, ticketCall, type TgifEvent, type TgifExtracted, type TgifImage } from "./extract.ts";
import { imageSize } from "./image-size.ts";
import {
  joinRuns,
  blurbProblem,
  priceProblem,
  withoutPrices,
  clockedStarts,
  dayLabel,
  doorsAndShow,
  statedDayRange,
  EXCLUDED_REASONS,
  fridayOpen,
  placeHappening,
  rankedStart,
  rankedWords,
  type RankedStart,
  withoutVenue,
  withoutLabel,
  pageLabels,
  presents,
  runLabel,
  weekendStarts,
  coordsOf,
  type Coords,
  startLabel,
  venueKey,
  venuesAgree,
  stockOpening,
  happeningIds,
  mapUrlFor,
  titleKey,
  type Issue,
  type ExcludedReason,
  type IssueCandidate,
  type IssueExcluded,
  type IssueStanding,
  type IssueHappening,
  type IssueIcon,
  type IssueImage,
  type IssueLink,
  initialsOf,
  type PoolListing,
} from "./issue.ts";
import type { BmoretgifFiles, KeptVerdict, KeptVerdicts, RegistryInput, SourceCapture } from "./files.ts";
import { linkWords, samePageAs, type Listing, type ListingsFile } from "./listings.ts";
import { type Recurrence, utcToLocal } from "./ics.ts";
import type { Crop, Reencoded, Reencoder } from "./reencode.ts";
import { chromePoster, posterFor, posterWords, type Poster, type PosterWords } from "./poster.ts";
import { admits, calendarIdOf, isCalendarKind, onUgcHost, readerPage, siteOf, UGC_HOSTS, type BmoretgifSource } from "./sources.ts";
import { anotherBusiness, houseAndStreet, instructionAddress, postalAddressIn, streetsIn, type PlaceLookup } from "./places.ts";
import { BALTIMORE_CITY_GEOID } from "./geocode.ts";
import { channelsOn, channelVideos, namesAnAct, pickTrailer, TRAILER_SCHEMA, trailerFirst, trailerLabel, trailerPrompt, videoResults, youtubeVideoUrl, type Trailer, type TrailerFound, type Video } from "./trailer.ts";
import { dedupe, pageRepeats, titlesAgree, urlKey, type DedupListing, type HostHistory, type VenueHistory } from "./dedup.ts";
import { exhibitionEvents, namesExhibition, onViewSpan, openedBefore } from "./onview.ts";
import { scheduledRow, titledOnList, type ScheduledRow } from "./schedule.ts";
import { HISTORY_WEEKENDS, judgedRepeat, recordMatch, repeatIn, rowMatch, seriesRepeats, STANDING_SCHEMA, standingThisWeekend, standingEvidence, standingPrompt, validateStanding, type Repeat, type StandingCase, type StandingVerdict } from "./standing.ts";
import { eventOccurrences, eventsFor, occurrencesPrompt, OCCURRENCES_SCHEMA, validateOccurrences, weekendOccurrences, type Occurrence } from "./occurrences.ts";
import { COMPANION_WORDS, hopAllowed, isFlow, onEventPath, onTicketHost, performancesOn, soldOutWords, ticketLink, ticketLinks, ticketsPage, TICKET_HOSTS, type SoldOutEvidence, type SoldOutSome } from "./soldout.ts";
import type { FrontLink } from "../front-page/files.ts";
import type { Weekend } from "./weekend.ts";
import { SEARCH_EFFORT, type SearchKind } from "./web-search.ts";
import { ownZone } from "../config/zone.ts";

export { wholeSentences };

/** A start given as midnight, "YYYY-MM-DDT00:00", as its day alone: a day with no time is never printed or sorted as midnight. */
export const noMidnight = (start: string): string => (/T00:00(:00)?$/.test(start) ? start.slice(0, 10) : start);

/** At most this many pages read per happening to find its own. */
export const PRIMARY_CANDIDATES = 3;
/** At most this many pictures shown to the model per happening. */
/** fetch-page.ts's answer for a host with a wall already open, not a new one met: "unknown is open on etix.com; not asking again yet". */
const WALL_ALREADY_OPEN = /^\S+ is open on \S+; not asking again yet$/;
/** envelope.ts's statusFailure for a refusal no rule classified: "<url> answered 403". */
const REFUSED = / answered (403|429)$/;
/** fetch-page.ts's answer for a profile its breaker rested: "anon is resting". */
const RESTING = /^\S+ is resting$/;
/** The distinct hosts whose fresh challenges end the run's optional reads (959bf6f): the first stops its host alone. */
export const RUN_STOPPING_CHALLENGES = 2;

export const IMAGE_CANDIDATES = 6;
/** The links a card's material keeps (plan 9e332f5): enough for any page's, few enough to show a model. */
export const MATERIAL_LINKS = 200;
/** The standing rows kept out a run names by title (standingUnplacedTitles): run 53 kept out 21 unplaced, 9 outside. */
export const STANDING_TITLES = 40;
/**
 * Its links with its main link first (run 53's Ink Spot Press and Patterson Park): a hunt that replaces the main
 * link after its links were gathered puts the new one at 1, so the check numbers the link the card shows.
 */
export function mainLinkFirst(links: readonly string[], primaryUrl: string | null | undefined): string[] {
  if (typeof primaryUrl !== "string" || !/^https?:\/\//i.test(primaryUrl)) return [...links];
  return [primaryUrl, ...links.filter((url) => url !== primaryUrl)].slice(0, MATERIAL_LINKS);
}
/** A curator's icon, kept this many pixels on its longer side: printed at card.ts's 12 pt, sharp on a phone. */
export const ICON_SIDE = 64;
/** A picture smaller than this on its longer side is not one for a page. */
export const MIN_IMAGE_SIDE = 300;

/** Two titles on one page this far apart are two of its entries, not one entry's two names (the Noizu ruling). */
const APART_CHARS = 100;

/** At most this many of a description search's cited pages read for its own page (the Peace Vigil ruling). */
const CITED_READS = 2;
/** Of a cited page kept as its own, this many characters are the material. */
const CITED_WORDS = 4_000;
export const AGGREGATOR_HOSTS = ["allevents.in", "todoinbaltimore.com", "baltimore.org", "stubhub.com", "do410.com", "patch.com", "evvntly.com"];

/** A site's calendar of others' happenings (run 55: the browse took Ras Griot's wypr.org/community-calendar/event/… page). */
const LISTING_PATH = /\/community-(?:calendar|events|listings)(?:\/|$)/i;

/** Is this a page on a site's community calendar, its listing of another's happening, never that happening's own page? */
export function onListingPath(url: string): boolean {
  try {
    return LISTING_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** A cited page that may be an organiser's or a venue's own page for it: an event's page, on no listing, ticket or reference site. */
function citedOwnCandidate(url: string): boolean {
  return happeningLevel(url) && !generalPage(url) && !onUgcHost(url) && !onTicketHost(url) && !onDomains(url, new Set([...NOT_PRIMARY_HOSTS, ...AGGREGATOR_HOSTS])) && !isFlow(url);
}

/** A card whose material says no more than its title (a calendar's row, "Peace Vigil"): no word beyond the title's but numbers and clocks. */
export function thinMaterial(title: string, texts: readonly string[]): boolean {
  const own = new Set(contentWords(title));
  return texts.flatMap(contentWords).every((w) => own.has(w) || /^\d/.test(w));
}

/** A card's line with nothing to write it from (a5c0cfd): its title, at its place; its day and time are printed beside it. */
export function plainLine(title: string, place: string | null): string {
  const said = title.replace(/\s+/g, " ").trim().replace(/[.!?:;,]+$/, "");
  return `${said}${place && !said.toLowerCase().includes(place.toLowerCase()) ? ` at ${place.trim()}` : ""}.`;
}

export const DEFAULT_STARRED = ["thebaltimorebanner"];
/** Standing calls at once. */
const STANDING_CONCURRENCY = 6;

/** A standing card's day as its row says it: "Fri 7p · weekly". */
export const withRepeat = (label: string, recurs: Repeat) => (label.endsWith(` · ${recurs}`) ? label : `${label} · ${recurs}`);

/** A calendar's repeat as the standing reason says it. */
const REPEATS: Record<Recurrence, string> = { daily: "daily", weekly: "weekly", monthly: "monthly", "monthly-by-weekday": "monthly on a weekday", yearly: "yearly" };
/** Wider or taller than this, a picture is a strip or a banner. */
export const MAX_ASPECT = 3;
/**
 * A primary page is read without scrolling (settle "idle"): it is one event's
 * page, and a scroll takes one of the reading path's four scroll slots an
 * hour, which the first live run (23 October 2026) found spent by the capture
 * before collation began — every primary read came back paced, silently.
 */
export const PRIMARY_SETTLE = "idle" as const;
export const PRIMARY_BUDGET_MS = 20_000;
/** At most this many YouTube searches read a run (bedb3ee: run 57 spent its 120 exactly, and an act's channel and a bare retry are reads too). */
export const MAX_TRAILER_SEARCHES = 160;
/** At most this many ticket pages read a run, one hop each, to tell sold out. */
export const MAX_TICKET_READS = 40;
/** Pages that are never an event's own: social posts, encyclopedias, link lists (Threads at both its names, run 56). */
export const NOT_PRIMARY_HOSTS = ["instagram.com", "facebook.com", "fb.me", "x.com", "twitter.com", "tiktok.com", "youtube.com", "youtu.be", "wikipedia.org", "linktr.ee", "threads.net", "threads.com", "bsky.app"];

/** A page's numbered pictures, as the tab that read it loaded them. */
export const PAGE_PICTURES: PicturesOption = {
  select: (extracted) => (isTgifExtracted(extracted) ? extracted.images.map((image) => ({ n: image.n, url: image.src })) : []),
};

/**
 * One model call: its words, its answer's shape, any pictures; the JSON answer. `stage` and `happening` say which
 * stage asked it and for which happening's card (plans 0ff3058, 06d3738), kept with the call for the bake-off; never
 * asked, never hashed.
 */
export type Ask = (call: { system: string; user: string; schema: object; images?: { mimeType: string; base64: string }[]; stage?: string; happening?: string | null }) => Promise<unknown>;

export interface CollateDeps {
  /**
   * Plan 70d0de9: the owner's curator order, source ids, highest first (the Make tab's drag). A group's listings
   * are taken in it (its title, place and links the highest-ranked curator's), and curators' differing starts for a
   * one-time happening are settled by it where its own page does not; absent, the config's order stands.
   */
  curatorRank?: readonly string[];
  /** The owner's starred sources, as the make started (3ef3414): a standing happening one of them lists is shown. */
  starredSources?: readonly string[];
  /** Platforms' default marks, nobody's icon, by name and likeness (icon-pixels.ts); absent, PLATFORM_MARKS. */
  platformMarks?: ReadonlyMap<string, string>;
  registry: Registry;
  files: BmoretgifFiles;
  ask: Ask;
  write?: Ask;
  /** Re-encodes to JPEG in a profile's Chrome (reencode.ts). */
  reencode: Reencoder;
  /** The profile pages are read on, and pictures fetched on unless their source names its own: anon. */
  readProfile?: string;
  read?: typeof readAsOperator;
  fetchAsset?: typeof fetchViaAsset;
  /** What the registry has seen from a site, for the standing judgment (dedup.ts, `historyFromStore`). Absent, none is shown. */
  history?: (host: string) => readonly HostHistory[];
  /**
   * What the registry holds by a listing's venue and title (dedup.ts, `venueHistoryFromStore`; the manager's ruling on run
   * 42's Swing Night, a listing with no link): history for the standing judgment, and hosts where its venue's site may be.
   */
  venueHistory?: (venue: string | null, address: string | null | undefined, title: string, start?: string) => VenueHistory;
  /** Worker one's place lookup (places.ts, `placeLookup`): a place's Maps link and the city test; null without a key. Absent, no lookup. */
  place?: (name: string, address: string | null) => Promise<PlaceLookup | null>;
  /**
   * One browse call through the owner's Chrome (POST /api/browse's runner; the manager's ruling of 2 November), for
   * the own-page hunt after every locator. Null when browse is not configured or the day's reads are spent.
   */
  browse?: (request: { prompt: string; effort: 1 | 2 | 3 | 4 | 5; schema: Record<string, unknown>; maxSteps: number; timeoutMs: number }) => Promise<{ ok: boolean; failure: string | null; answer: unknown; device: string | null; steps: number; usage?: Record<string, unknown> | null }> | null;
  search?: (call: { system: string; user: string; kind?: SearchKind }) => Promise<SearchOutcome | null> | null;
  /** The block's time zone, for an event page's dates with an offset. The computer's own where absent. */
  timeZone?: string;
  /**
   * Where the run's canonical set is recorded (plan 0e3f35b, the third ruling): worker one's registry tables.
   * The registry's own store when absent; neither, nothing is recorded.
   */
  store?: Pick<Store, "replaceBmoretgifListingsOn" | "bmoretgifHappeningByUrl" | "bmoretgifHappeningsByHost" | "bmoretgifEditsOn" | "bmoretgifPreferences" | "bmoretgifNotes" | "bmoretgifEditPairs"> & Partial<Pick<Store, "bmoretgifListingsOn" | "bmoretgifHappening" | "bmoretgifPlaceById" | "bmoretgifRepeatsOn" | "updateBmoretgifHappening" | "saveBmoretgifRepeat">>;
  /**
   * The run read fewer sources than the weekend's last ok run (plan 87860cc; worker one's assembly decides it and
   * writes its issue aside): the registry is left alone, and its pictures and search page are set aside too.
   */
  degraded?: boolean;
  /**
   * A draft run (plan d4ec37c), by its run id: its outputs are under the draft's folder (worker one's draftFiles),
   * it never touches the registry, but keeps what a promote writes to it (`writeRegistryInput`); no edit is
   * replayed on it. A draft also rides as `degraded`; its collated issue and material are still kept.
   */
  draft?: number | null;
  /**
   * A full make staged (plan ab2c8f1): exactly a full run, the Friday's live edits read, its includes decided and its
   * edits replayed, but its registry input kept (`writeRegistryInput`) instead of written, as a draft's is; through
   * `files`, the staging folder. Its promote, when it was neither degraded nor paced, writes the registry.
   */
  staged?: boolean;
  /**
   * Pictures now, or later (plans 289b728, d4ec37c): later keeps each card's best real picture as found, with no
   * crop, edit or drawing and no image-model call, until finishPictures. Now when absent.
   */
  pictures?: "now" | "later";
  /** False: no model answer kept or reused (plan 289b728), for tests whose fakes answer a call differently between runs. */
  remember?: boolean;
  /**
   * A recording make (plan ae7e658): only kept answers, a web-grounded one however old, and no model call made
   * without one (counted `outputsUnkept`, thrown as a refused call is). It spends nothing, and keeps each call it
   * reuses, so a bake can ask it again.
   */
  kept?: "only";
  /**
   * The image model the make asks (plans 8413cf9, c12fd91): a picture's call is kept under it, so another model's
   * pictures, and its declines, are never this one's answer.
   */
  imageModel?: string;
  /**
   * The make's progress by stage (plans 316f530, c73c40a): "decide" (the matching and each happening judged, done of
   * the happenings), "compose" (each card's picture and description, done of the cards), "lay out" (the icons and
   * the issue written). Worker one's assembly shows it on GET /api/bmoretgif.
   */
  progress?: (name: "decide" | "compose" | "lay out", done?: number | null, total?: number | null) => void;
  /**
   * The check pass's call (plans e47f47f, 7664a3f): a structured call that also says its tokens, thinking included
   * (worker one's, on the block's model, thinking budget 1024). Absent, the pass asks through `ask` and records no
   * tokens.
   */
  check?: (call: { system: string; user: string; schema: object; images?: { mimeType: string; base64: string }[]; stage?: string; happening?: string | null }) => Promise<{ json: unknown; usage?: { promptTokens: number | null; outputTokens: number | null; thinkingTokens?: number | null } } | null>;
  /** The run reads fresh (plan 289b728): every web-grounded call is asked again, not answered from what was kept. */
  fresh?: boolean;
  /**
   * The image model (0860600; image-model.ts's callGeminiImage, gemini-2.5-flash-image, wired by the assembly):
   * an edit when the picture's redundant text is inside its crop, a drawing when there is no picture. Absent,
   * pictures are cropped only and none is drawn.
   */
  image?: (call: { prompt: string; images?: { mimeType: string; base64: string }[]; aspectRatio?: string }) => Promise<Pick<ImageAnswer, "mimeType" | "base64" | "usage"> | null>;
  /**
   * A gig's poster (plan 90d8eab, poster.ts), made in place of its drawing. Absent, made on the registry's anon Chrome
   * when there is a registry; with neither, a gig is drawn as any card is.
   */
  poster?: Poster;
  /**
   * The description's call with Google Search grounding (c7e5d83; grounded.ts's callGeminiGrounded on
   * gemini-2.5-flash, wired by the assembly): words, not JSON. Absent, the description is asked through `ask`.
   */
  describe?: (call: { system: string; user: string; images?: { mimeType: string; base64: string }[] }) => Promise<Pick<GroundedAnswer, "text" | "grounded" | "citations" | "sources"> | null>;
  now?: () => Date;
  /** Where a search's grounding redirect leads (run 17): capture.ts's trackerDestination, Location only. In tests, a fixture. */
  locate?: (url: string) => Promise<string | null>;
}

export interface CollateInput {
  source: BmoretgifSource;
  /** The capture's state this weekend: ok, walled, failed, skipped, or empty (read, nothing this weekend: no listings). */
  state: string;
  listings: ListingsFile | null;
}

export interface CollateOutcome {
  issue: Issue;
  counts: {
    listings: number;
    happenings: number;
    primaries: number;
    /** Primary pages read, and happenings whose candidates were not read because the reading path was paced. Always set; optional for older fakes. */
    primaryReads?: number;
    primariesPaced?: number;
    images: number;
    /** Picture candidates left out, by why: refused or not an image, too small, a strip, not decodable. Always set. */
    picturesRefused?: number;
    picturesSmall?: number;
    picturesStrip?: number;
    picturesUndecoded?: number;
    /**
     * 820a2ca: pictures whose header the size reader could not read, decoded by the Chrome re-encoder instead (an
     * AVIF, an SVG, a JPEG with an odd header); thumbnails it could not make; and, of those still undecoded, their
     * formats as sniffed ("avif 3, image/svg+xml 2"), "" when none. Always set.
     */
    picturesDecodedByChrome?: number;
    picturesThumbFailed?: number;
    picturesUndecodedFormats?: string;
    /** A curator's pictures refused for words naming another article or a teaser (run 48's Banner thumbnail). Always set. */
    picturesTeaser?: number;
    /**
     * fba954c: cards that would have been drawn given a real picture instead, by where it came from: their
     * sponsor's site (read for it), their own or detail page's picture for sharing, or their own page found by a
     * grounded search; and those reads and searches made. Always set.
     */
    /** 289b728: model calls answered from a kept answer to the very same call, and answers kept now. Always set. */
    outputsReused?: number;
    outputsKept?: number;
    /** daceeb4: kept answers removed at the run's end, unread for OUTPUTS_KEPT_MS. Always set. */
    outputsPruned?: number;
    /** d4ec37c: cards left without a picture for finishPictures to draw (pictures later). Always set. */
    drawingsDeferred?: number;
    /**
     * 316f530: sketch calls asked again after one gave none; the sketch made here when the image model gave none,
     * and why, tallied ("failed 1", "unwired 3"), "" when never. Always set.
     */
    drawingsRetried?: number;
    sketchesMadeHere?: number;
    drawingsFallback?: string;
    /**
     * 90d8eab: gigs given their poster, made here from their words, in place of a drawing; and posters made again
     * when the check changed their words (a poster that could not be is sketched, and not counted postered). Always set.
     */
    picturesPostered?: number;
    postersRemade?: number;
    picturesGatheredSponsor?: number;
    picturesGatheredPage?: number;
    picturesGatheredSearch?: number;
    /**
     * e47f47f: the check pass's calls, those that gave no usable answer, its fixes and the flags raised, each tallied
     * by kind ("times 2, primary 1"), and its tokens (thinking apart) when its call says them. Always set.
     */
    checkCalls?: number;
    checkUnanswered?: number;
    checkFixes?: string;
    flagsRaised?: string;
    /** Run 21's ruling J: the notes put on cards, by kind (merged, time-search-only). Always set. */
    notesRaised?: string;
    checkPromptTokens?: number;
    checkOutputTokens?: number;
    checkThinkingTokens?: number;
    /** Run 15: a check that found a page saying the event had ended (read after it), which is no fault of the card. */
    checkEndedSeen?: number;
    /** A times verdict resting on a ticket page's date picker ("Selected date …", run 53's Toddler + Me): contradicting nothing. Always set. */
    checkWidgetDates?: number;
    /** Run 15, ruling F: a duplicate claim the cards' dates refuted outright, which raises no flag. */
    checkClaimsRefuted?: number;
    /** Run 33's BROS card: a place called wrong only for the venue of the company that presents it, which raises no flag. */
    checkPresenterPlaces?: number;
    /** Run 22: check calls asked once more after throwing, and real pictures called wrong for no reason the rule allows, kept. */
    checkRetries?: number;
    /** The manager's ruling on run 41's Off the Page: checks asked again for the quote a times verdict owed. */
    checkQuoteAsks?: number;
    checkPicturesKept?: number;
    /** Run 24's ruling L2: descriptions still unsupported after their re-ask, printed as the curators' own blurb. */
    descriptionsFromCurator?: number;
    /** c73c40a: listings carried from an earlier make of the weekend, for chosen sources this make did not re-read. Always set. */
    listingsCarried?: number;
    /**
     * Plan 3b62f7a: listings from another source's article that is BmoreArt's Picks syndicated (its capture's
     * `creditedTo`), dropped when Picks lists them itself, else listed under Picks. Always set.
     */
    highlightsSyndicated?: number;
    /**
     * Run 49 (the manager's ruling): a re-read source's earlier listings of this Friday it no longer lists, begun before
     * its read (bmoreart's "Upcoming Events" hides Friday's events once started), carried from the registry; and their
     * titles, "<source>: <title>; …" (the first ten). Always set.
     */
    listingsCarriedByClock?: number;
    listingsCarriedByClockTitles?: string;
    /** f77a7c1: cards with no page of its own whose main link is its venue's site, and those with none. Always set. */
    mainLinksFromVenueSite?: number;
    mainLinksNone?: number;
    /**
     * 36ba15a: own pages a picture's search found, their words taken as its own page's (a ticket page's as its ticket
     * text) before the check; and cards whose own words state a doors time before the show's. Always set.
     */
    primaryReadsFromSearch?: number;
    /** Its block on a list its picture's own-page search found, its words for the material, its main link as it was (run 53). */
    listBlocksFromSearch?: number;
    /**
     * The own-page hunt through the owner's Chrome (2 November): calls made, own pages kept, calls that failed,
     * answers refused by why ("none 3, low confidence 1"), the calls' turns, and each device's calls; and the calls'
     * tokens from the runner's usage (c6f0370: run 51's one call read 299k from the cache). Always set.
     */
    browseCalls?: number;
    browseFound?: number;
    browseFailed?: number;
    browseRefused?: string;
    browseSteps?: number;
    browseDevices?: string;
    browseTokens?: { cacheRead: number; cacheCreation: number; output: number };
    /**
     * Own pages the hunt kept read as one found earlier (the owner's run-57 feedback, a5c0cfd): cards described
     * again from them, and pictures chosen from their pages.
     */
    browseRedescribed?: number;
    browsePicturesChosen?: number;
    descriptionsRewritten?: number;
    picturesChosenAgain?: number;
    /**
     * The searches through the headless runner's search mode (4 November): calls made, answers given, calls failed or
     * unanswered (the grounded call answered instead), none made (no runner, or its reads spent), and their tokens.
     * Always set.
     */
    searchCalls?: number;
    searchFound?: number;
    searchFailed?: number;
    searchDeclined?: number;
    searchTokens?: { cacheRead: number; cacheCreation: number; output: number };
    /**
     * Each card flagged no-own-page that the hunt made no call for, by why (run 53: 14 of its 33, no count saying why):
     * "own-at-hunt" (its main link was its own when the hunt ran, refused by the check after), "own-words" (its
     * material was its own page's words already), "no-device" (no browse wired), "paced", "cap", "declined" (browse
     * made no call: no runner, or the hour's or the day's reads spent). Always set: with the flagged cards that had a call, every no-own-page card once.
     */
    browseSkipped?: string;
    /** fa47d4e, d5003cb: venues' sites read, their or an organiser's lists read, and own pages taken from a block on one. Always set. */
    venueSiteReads?: number;
    venueListReads?: number;
    ownFromVenueBlock?: number;
    /**
     * The manager's card on run 54 (eleven own pages run 53 found came out on a venue's or sponsor's site): a card with
     * no page of its own whose registry row has one, that page read once through the own-page gate before any other
     * locator (rowPageReads); taken as its main link, primaryFrom "own" (ownFromRow); refused, by the gate's why or
     * "check" when the check called it another happening's (rowPagesRefused); and rows whose own page was kept over the
     * venue's, sponsor's or curator's link their card showed (rowPagesKept). Always set.
     */
    rowPageReads?: number;
    ownFromRow?: number;
    rowPagesRefused?: string;
    rowPagesKept?: number;
    /** d5003cb: multi-weekend spans cut to the one day their listing or page states with a time range. Always set. */
    spansCutToStatedDay?: number;
    doorsShown?: number;
    /** fba954c's read of a sponsor's site for its picture; none since the sponsor-list card reads the list at 2a'. Always set (0). */
    sponsorPictureReads?: number;
    /**
     * The manager's sponsor-list card (run 38's Party on the Plaza): sponsors' lists read for a happening with no page
     * of its own read, own pages they named and read, and sponsors' og:images never taken (a site's logo). Always set.
     */
    sponsorListReads?: number;
    ownFromSponsorList?: number;
    sponsorLogosRefused?: number;
    pictureSearches?: number;
    pictureSearchReads?: number;
    /**
     * 0f92a0e: each own-page search that gave no page, why, tallied ("none 9, no-address 4, unread 2"): its answer
     * said NONE, named no web address, or a flow or a curator's page, or its call failed; or the page it named could
     * not be read, did not name the happening, or named no day of this weekend (OwnPageRefusal); "" when none. Always
     * set. Each answer is in searches/ownpage-<n>.json.
     */
    pictureSearchesRefused?: string;
    /** Run 17: answers that were the search's own grounding redirect, resolved by their Location alone. Always set. */
    pictureSearchRedirects?: number;
    /** Run 18, ruling G: pages the search grounded on read when the address it named failed or was refused. Always set. */
    pictureSearchSourceReads?: number;
    /**
     * Run 19: the headliner's own page searched for (a card that names performers, none of its pictures usable), read,
     * refused by why ("not-this-performer 2, no-image 1"), its redirects and grounded sources, and the pictures it
     * gave. Always set; each search in searches/performer-<n>.json.
     */
    performerSearches?: number;
    performerSearchReads?: number;
    performerSearchesRefused?: string;
    performerSearchRedirects?: number;
    performerSearchSourceReads?: number;
    picturesFromPerformer?: number;
    /** Run 17: pictures taken from a card's confident trailer's thumbnail, before a drawing. Always set. */
    picturesFromTrailer?: number;
    /** Run 34's Rave to the Grave: pictures taken from the own page the check set, over a drawing. Always set. */
    picturesFromCheckPage?: number;
    /** Run 36's Swing Night: weekly nights with no page of their own whose venue's homepage was read for the check. Always set. */
    venuePagesRead?: number;
    /**
     * The manager's ruling on run 42's Swing Night: groups the registry's history by their venue or title, three
     * weekends or more, was shown to the standing judgment for; and cards a schedule row on their venue's homepage
     * gave to the standing rule. Always set.
     */
    standingHistoryByVenue?: number;
    standingFromVenuePage?: number;
    /** Pictures had from the bytes their page's tab loaded, and fetched by address instead. Always set. */
    picturesFromPage?: number;
    picturesFetched?: number;
    /** v2: happenings placed in the multi-weekend section, and those left out, by why. Always set. */
    multiWeekend?: number;
    notCurated?: number;
    excludedExhibition?: number;
    excludedEarlyFriday?: number;
    /**
     * The owner's read of the 30 October issue: exhibitions of the above left out by the span their own page or a
     * curator says they are on view; and those already open made the card of an event at them this weekend, a
     * curator's listing or their own page's. Always set.
     */
    exhibitionsFromSpan?: number;
    exhibitionEvents?: number;
    /** Its sponsor's home page read for an exhibition already open with no event at it found otherwise (the Peale's What's On). Always set. */
    exhibitionSitesRead?: number;
    /** v2 (b): listings joined by one event's page; blocks judged, calls made and failed; groups judged standing. Always set. */
    mergedByUrl?: number;
    blocks?: number;
    blockCalls?: number;
    blocksFailed?: number;
    /** Plan 47f3dad: blocking again over the cards, its venues filled: blocks judged, and cards merged on its answer. Always set. */
    blocksAgain?: number;
    mergedAgain?: number;
    /** The manager's ruling on run 40's Noizu and Halloween Rally: pairs the second pass judged one that their own pages hold apart. Always set. */
    apartAgain?: number;
    excludedStanding?: number;
    /** The manager's ruling on run 37: listings shown to the standing judgment with their page's later days, and happenings left out standing with them among their listings. Always set. */
    pageRepeats?: number;
    standingFromPage?: number;
    /** The manager's ruling on run 38's Peace Vigil: happenings left out standing by their calendar's own repeat. Always set. */
    standingFromCalendar?: number;
    standingCalls?: number;
    standingFailed?: number;
    standingFromWords?: number;
    standingFromHistory?: number;
    /** 3eaf3eb: left out as standing by a row of the record's standing section; and the record's rows a make sighted. Always set. */
    standingFromRecord?: number;
    recordRowsSighted?: number;
    /** Card l on run 58: left out as standing by collation's own fresh row of the same title, venue, day and time (rowMatch), at the decide stage or the check's; the row's last_seen moved. Always set. */
    standingFromRow?: number;
    /** 3eaf3eb: happenings in the web issue's standing section. Always set. */
    standingSection?: number;
    /**
     * Plan a0b6a5e: collation's standing rows kept out of the section, their place outside the city, or not placed (a
     * registry row from before the lookup counts here until its next sighting records its place), each once by its title
     * (run 54 counted one twice when its rule and its listing both named it). Always set.
     */
    standingOutsideCity?: number;
    standingUnplaced?: number;
    /** Their titles, "<title> (<venue>); …" (the first STANDING_TITLES), so a run says which places were not placed (run 53: 21 unseen). Always set. */
    standingOutsideCityTitles?: string;
    standingUnplacedTitles?: string;
    standingShown?: number;
    /** v2 (d): happenings placed sold out; ticket pages read, and those the reading path paced. Always set. */
    soldOut?: number;
    ticketReads?: number;
    ticketsPaced?: number;
    /** Assembly 7: happenings linked to their sponsor's site or calendar, not read, for want of their own page. Always set. */
    primariesFromSponsorSite?: number;
    primariesListedOwn?: number;
    /** v2: primaries that are a platform's page for it (an Eventbrite event, an Instagram post), its owner having none. Always set. */
    primariesFromPlatform?: number;
    /** 65eb0a4: ticket hops not made, the page neither a ticketing site's nor its sponsor's own. Always set. */
    ticketHopsRefused?: number;
    /**
     * 65eb0a4: reads that met a challenge (a wall, a captcha, a resting profile), at most one, since the first ends
     * the run's primary, detail, ticket and trailer reads; those not made after it; reads not asked because another
     * profile claims the host; and platform primaries taken without reading for that reason. Always set.
     */
    readsChallenged?: number;
    readsStoppedByChallenge?: number;
    readsClaimedElsewhere?: number;
    /**
     * 2676b84: hosts whose reads end for the run without ending the run's (a known wall on it, or a plain 403 or 429
     * not classified as a challenge), and the reads of them, or of a host that challenged (959bf6f), not made after.
     */
    hostsStopped?: number;
    readsStoppedByHost?: number;
    /**
     * 7edf710: hosts never asked because a wall an earlier run met is still open on them; and each fresh challenge
     * this run met, "host: message; …", "" when none. Always set.
     */
    hostsWalledAlready?: number;
    challengesMet?: string;
    /**
     * Each host whose reads stopped this run, its cause (403, 429, wall, challenge, wall still open) and the reads
     * stopped after it: "dwjazzmusic.com 403 (1 read stopped after), etix.com wall"; "" when none. Always set.
     */
    hostsStoppedBy?: string;
    primariesUnread?: number;
    /** Assembly 7: runs found by their own pages' dates reaching another weekend, where the listings gave no end. Always set. */
    runsFromOccurrences?: number;
    /** b3f2695: curators' own detail pages read, and those the reading path paced. Always set. */
    curatorDetailReads?: number;
    curatorDetailsPaced?: number;
    /** d3d28df: a card's address taken from the postal address one of its curators' event pages states. Always set. */
    detailAddressesParsed?: number;
    /** 6ed2851: curators' event pages an earlier make of the Friday read in the last day, taken from its keeping. Always set. */
    curatorDetailsReused?: number;
    /** b3f2695: happenings whose label came from their own pages' occurrences; those declared in JSON-LD; model calls made and failed. Always set. */
    labelsFromOccurrences?: number;
    occurrencesDeclared?: number;
    occurrenceCalls?: number;
    occurrenceCallsFailed?: number;
    /** b3f2695: happenings given a ticket companion. Always set. */
    companions?: number;
    /** 73a4bc3: lookups made, failed, and found with a Maps link; happenings left out outside the city or unplaced. Always set. */
    placeLookups?: number;
    /** Places said only on asking ("DM artists for address", TBA), cards' and standing rows', never looked up (run 53). */
    placeInstructions?: number;
    /** The manager's ruling on run 40's Red Giant: places found by the venue as listed when its composed name found none. Always set. */
    placesByVenue?: number;
    /** Run 56's SPILT: a hit for a name alone that is another business's (anotherBusiness), not taken. Always set. */
    placesOtherBusiness?: number;
    /** Run 44: a Places hit not taken over the street address stated (places.ts disagrees); an address read on its own page. Always set. */
    /** Run 46: cards left out again by a promoted make's verdict, their quote still standing, no check asked. Always set. */
    verdictsKept?: number;
    placesDisagreed?: number;
    addressesFromPage?: number;
    /** Run 46: a city test made by the city's own boundary, the Census not answering. Always set. */
    cityByBoundary?: number;
    /**
     * The manager's rulings on runs 49 and 50: lookups whose hit a stated address was put to (house number, town or
     * state); hits not taken for being in another town or state than it (places.ts contradicts); and where the
     * Census did not answer, by point ("coordinates 1, stated 1"; "" when it always did). Always set.
     */
    placesTestedAgainstAddress?: number;
    placesContradicted?: number;
    censusUnansweredAt?: string;
    placeLookupsFailed?: number;
    /** Run 37: the first failed lookup's error, so a failure says what failed ("" when none did). Always set. */
    placeLookupFailure?: string;
    placesFound?: number;
    outsideCity?: number;
    unplaced?: number;
    /** 3522484: trailers from a curator's own link and from a search; searches read, paced, and judged in vain. Always set. */
    trailersFromCurator?: number;
    /** Plan d14be3c: trailers its own page plays or links, taken before any search. Always set. */
    trailersFromOwnPage?: number;
    trailersFound?: number;
    trailerSearches?: number;
    trailerSearchesPaced?: number;
    trailerCallsFailed?: number;
    /** Assembly 7's 0 of 73: the videos the searches' pages gave, and the matching calls made on them. Always set. */
    trailerVideos?: number;
    /** Run 26 (plan 80b1c83): videos a results page showed whose title could not be read, so never a candidate. Always set. */
    trailerVideosUntitled?: number;
    trailerCalls?: number;
    /**
     * fa47d4e (2): trailers found on a search for one act alone, the combined page naming none; and on the videos of a
     * channel its listing or own page links. Both among trailersFound; their pages among trailerSearches. Always set.
     */
    trailersByActSearch?: number;
    trailersByChannel?: number;
    /** The manager's ruling at the landing: of trailerSearches, the YouTube pages read as a channel's videos. Always set. */
    trailerChannelReads?: number;
    /**
     * Plan e5d9392: the cards whose trailer search had more to try after its first step (kept at the loop's end), and
     * those of them the pass after the loop ran before the cap; the difference is what the cap cut. Always set.
     */
    trailerFollowUpsKept?: number;
    trailerFollowUpsRun?: number;
    blurbsMissing: number;
    matchFailed: boolean;
    /**
     * 0e3f35b: the run's canonical set as recorded in the registry: its happenings, their listings, the Friday's
     * earlier rows deleted, and happenings left with none; whether the write failed (the issue stands either way).
     */
    registryHappenings?: number;
    registryListings?: number;
    registryDeleted?: number;
    registryOrphans?: number;
    /** Run 46: a card's earlier registry row found again by the page the check gave it (Danceoween's 2734). Always set. */
    registryRefound?: number;
    registryWriteFailed?: boolean;
    /** 87860cc: a degraded run's set, not recorded. */
    registrySetAside?: boolean;
    /**
     * 0860600: pictures cropped for the card, edited to blend redundant text out, edits refused (size or text), and
     * drawn for want of any; the vision and image-model calls made, and the image model's tokens. Always set.
     */
    imagesCropped?: number;
    imagesEdited?: number;
    imagesEditRejected?: number;
    imagesGenerated?: number;
    imageVisionCalls?: number;
    imageModelCalls?: number;
    imageModelPromptTokens?: number;
    imageModelOutputTokens?: number;
    /**
     * c7e5d83: descriptions a search grounded; asked again for being longer than their page holds; pictures cropped
     * shorter to give one room; and descriptions still too long, ended at their last whole sentence that fits.
     */
    descriptionsGrounded?: number;
    descriptionsRetriedForFit?: number;
    imagesShortenedForFit?: number;
    descriptionsCut?: number;
    /** 0e4bfbe: card words with a sentence stating a price cut before printing ("Tickets are $42."). Always set. */
    pricesCut?: number;
    /**
     * 2676b84, why no edit, drawing or grounded description happened: redundant text left in a crop with no image
     * model wired; a picture to draw with none; descriptions asked with no grounded call wired; and grounded calls
     * in which the model did not search.
     */
    imageEditsUnwired?: number;
    drawingsUnwired?: number;
    descriptionsUnwired?: number;
    /** Card 9's writer: descriptions it wrote, its calls failed or empty (the grounded call wrote instead), and its searches first. Always set. */
    descriptionsWritten?: number;
    descriptionsWriterFailed?: number;
    descriptionSearches?: number;
    descriptionsNotSearched?: number;
    /**
     * A source whose words are never a description's (sources.ts `words`, a5c0cfd): cards whose listing text from one
     * was kept from the blurb and the writer, and those of them with nothing else to write from, given the plain line.
     */
    wordsWithheld?: number;
    descriptionsPlain?: number;
    /**
     * The look-ahead (the manager's card on run 54: 88 searches one at a time, most of an extra hour): searches started
     * for the next cards while one composes, and those their cards then asked for. A started one never asked for is a
     * search spent for nothing. Always set.
     */
    searchesAhead?: number;
    searchesAheadUsed?: number;
    /**
     * Card 7 (run 54's Willow Street Gallery and SPILT): links made fit to be judged, by what was done ("unglued 1,
     * unwrapped 1, refused 1, unresolved 1"): an e-mail address glued onto a page's address cut off, a mailer's click
     * redirect taken at its destination, one with no page left refused, and a newsletter tracker on a read page that
     * leads nowhere dropped. Always set.
     */
    linksCleaned?: string;
    /**
     * The manager's ruling on run 38's Peace Vigil: pages a description's search cited read for a card's own page,
     * those kept as its own, and thin cards whose search prose gave way to their curator's words. Always set.
     */
    citedPageReads?: number;
    /** Part 2: organisers' lists a search answered read once, own pages they named by title, and happenings their schedule left out. Always set. */
    ownPageListReads?: number;
    ownFromList?: number;
    standingFromSchedule?: number;
    /**
     * Standing judged again once its venue's site, its place and its own and venue words are known (the owner's
     * run-57 feedback, a5c0cfd (c), widened by 030a00d): cards so found standing, by the record or by its words.
     */
    standingLate?: number;
    /** The manager's ruling on run 38's Arteasy shop hours: cards left out with nothing to attend beyond the place open. Always set. */
    excludedNothingToAttend?: number;
    ownFromCitedPage?: number;
    /**
     * The manager's ruling on run 41's cited pages: those not on a host its curators link as its sponsor's, never read;
     * and cited main links its check called wrong, back to the link they replaced. Always set.
     */
    citedOffSponsor?: number;
    citedPagesRefused?: number;
    /** The manager's ruling on run 41's Jones Falls charrette: own pages its check called another's, back to its sponsor's site. Always set. */
    ownPagesRefused?: number;
    descriptionsThinFromCurator?: number;
    /**
     * 4f4eba7: happenings with no start time after every page read, asked of a grounded search; those it timed with
     * a cited page stating the time; and those left out with none ("no start time"). Always set.
     */
    timeCalls?: number;
    timesGrounded?: number;
    excludedNoTime?: number;
    /**
     * Plan 9e332f5: the Friday's live edits replayed on its collated issue (edits.ts): applied, left unapplied for
     * the binding rules or a picture gone, matching no card, and prompt edits made from other material. Always set.
     */
    editsApplied?: number;
    editsConflicted?: number;
    editsUnmatched?: number;
    editsSourceChanged?: number;
    /** Plan f4b87b1: cards built because the owner included them this Friday over the reason they were left out. */
    includesHonoured?: number;
    /**
     * Plan 589b9a4, item 7: the owner's standing preferences applied: happenings left out, primaries barred,
     * pictures cropped, happenings merged, and sections set by one. Always set.
     */
    preferencesExcluded?: number;
    preferencesNeverPrimary?: number;
    preferencesCropped?: number;
    preferencesMerged?: number;
    preferencesSection?: number;
    /** 0860600: the curators' icons, from the cache, fetched now, and not to be had (initials shown). Always set. */
    iconsCached?: number;
    iconsFetched?: number;
    /** Run 45: of those, the ones taken from the icon its page loaded (picture 0), no fetch made. Always set. */
    iconsFromPage?: number;
    iconsFailed?: number;
    /**
     * The manager's ruling on runs 42–43 (7 of 17 icons failed): for each source left with initials, why its first
     * try failed, its host then the site's status, "empty", "not an image" or "undecodable". Always set.
     */
    iconFailure?: Record<string, string>;
    iconsBlank?: number;
    iconsDuplicated?: string;
    /** Run 58, card n: icons refused as a platform's default mark (WordPress's "W"), a cached one fetched again. Always set. */
    iconsPlatform?: number;
  };
}

const contentWords = (text: string) => (text.toLowerCase().match(/[a-z0-9][a-z0-9'’-]{2,}/g) ?? []).filter((w) => !STOP.has(w));
const STOP = new Set(["the", "and", "for", "with", "from", "at", "of", "a", "an", "in", "on", "to", "by", "night", "day"]);

/** Does this page name the happening: most of its title's words on it? */
export function namesHappening(title: string, pageText: string): boolean {
  const words = [...new Set(contentWords(title))];
  if (words.length === 0) return false;
  const page = new Set(contentWords(pageText));
  return words.filter((w) => page.has(w)).length / words.length >= 0.6;
}

const IMAGE_SCHEMA = { type: "OBJECT", properties: { choice: { type: "INTEGER", nullable: true }, why: { type: "STRING" } }, required: ["choice"] };
const BLURB_SCHEMA = {
  type: "OBJECT",
  properties: {
    blurb: { type: "STRING" },
    people: { type: "ARRAY", items: { type: "STRING" }, description: "the people who will draw attention at it (performers, artists, speakers, hosts, the performing ensemble itself, and the company, collective or ensemble presenting it) as the sources name them, each a bare name with no instrument or role; never its venue or place; empty when they name none" },
    place: { type: "STRING", nullable: true, description: "the most meaningful name for where it happens: the room or hall, then the institution (\"F. Scott Black Theatre at CCBC Essex\"); the venue as written when nothing says more; null with no place" },
    address: { type: "STRING", nullable: true, description: "the street address its own page states for it, as written there; null when it states none" },
  },
  required: ["blurb"],
};

/** The most a card's description holds: a card with no picture (card.ts). */
const MOST_CHARS = cardBudget(null).descriptionChars;

/**
 * The description, for a weekly guide meant to get Baltimoreans out of the house (the owner, 23 October: 85150be,
 * c7e5d83): informative, engaging and truthful, as long as the happening needs within what its page holds.
 */
function descriptionRules(chars: number, grounded: boolean): string[] {
  return [
    `You write the description of one happening in a weekly guide whose purpose is to get Baltimoreans out of the house. It is printed under the happening's picture on one phone-sized page: as long as this happening needs, and at most ${chars} characters.`,
    `Make it informative, engaging and truthful. Draw on all the text retrieved for it below${grounded ? ", its picture, and what a search finds" : " and its picture"}, and state only what they state: no flourish, praise or colour a source does not give, and nothing from memory alone (run 14: the owner's binding rule, truthful).`,
    // Run 24: with little text ahead of the weekend, five descriptions in eight described their picture.
    "Never describe the picture: the reader sees it beside the words.",
    // Plan d14be3c: the card's map link is the street address alone, so the place's name is the words' to give.
    "When the happening's title does not name its place, the description names it, as the sources give it (\"at Everyman Theatre\"): beside it the card prints only the street address.",
    // The manager's rulings on the Afghan Whigs card (0e4bfbe): its description ended "Tickets are $42."
    "No prices, fees, ticket tiers or discounts, ever, and no \"tickets are $…\": a happening its sources say is free may say so in two words at most.",
    "Write in the register of the happening's own material: when its page or its curator writes with a distinctive voice (wry, grand, plain, breathless, reverent), let the description carry that voice and a phrase or two of its own wording, while every fact stays the sources'; a flat source gets a plain description; never first person as the organiser, never a quotation mark around borrowed phrasing, never a tone the sources do not have.",
  ];
}

/** A person's role after its name, as a list gives it: ", soprano saxophone", " (piano)", " – vocals", ", DJ". */
const ROLE_TAIL = /\s*(?:,\s*|\s[–—-]\s+|\s*\()((?:[a-z][a-z'’&/.\s-]*)|dj|mc|emcee|host)\)?\s*$/i;
const placeKey = (name: string) => name.toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Its people as the blurb's call named them, held to the rule (run 58, card q): each a bare name, its instrument or role
 * cut (a lower-case tail, or DJ, MC, emcee, host; never "Earth, Wind & Fire"'s capitalised one); never its venue or
 * its place; once each, six at most.
 */
export function heldPeople(named: readonly unknown[], places: readonly (string | null | undefined)[]): string[] {
  const venues = new Set(places.filter((p): p is string => typeof p === "string" && p.trim() !== "").map(placeKey));
  const out: string[] = [];
  for (const p of named) {
    if (typeof p !== "string" || p.trim().length <= 1 || p.length > 80) continue;
    let name = p.replace(/\s+/g, " ").trim();
    for (let cut = ROLE_TAIL.exec(name); cut && cut.index > 1 && (cut[1] === cut[1]!.toLowerCase() || /^(?:dj|mc|emcee|host)$/i.test(cut[1]!)); cut = ROLE_TAIL.exec(name)) name = name.slice(0, cut.index).trim();
    if (name.length <= 1 || venues.has(placeKey(name)) || out.some((o) => placeKey(o) === placeKey(name))) continue;
    out.push(name);
  }
  return out.slice(0, 6);
}

export function blurbPrompt(title: string, texts: readonly string[], problem: string | null, where = "", chars = MOST_CHARS): { system: string; user: string } {
  return {
    system: [
      ...descriptionRules(chars, false),
      "Lead with the thing itself (who is playing, what is shown, what happens), never a stock opening: no \"Join…\", \"Experience…\", \"Attend…\", \"Enjoy…\", \"Discover…\", \"Explore…\", \"Visit…\", \"Don't miss…\", no order or address to the reader.",
      "Say what it is and why someone might go. Invent nothing. No dates or times; those are printed beside it.",
      "Also list its people: those who will draw attention at it (performers, artists, speakers, hosts, and the company, collective or ensemble presenting it, as \"Pique Collective\" presents a puppet play), as the sources name them, none invented; an empty list for a festival, a market or anything that names no one. A show whose title is only its acts' names (\"Tiny City, Visitor Center, Stopwatch\", a band's name at a music venue) names them: they are its people.",
      // Run 58 (card q): Arcis Saxophone Quartet's people were its four players with their instruments and not the
      // quartet; Peabody Heights' anniversary had the brewery itself first.
      "When an ensemble performs (a quartet, a band, a choir, an orchestra), the ensemble itself is among its people, first, as well as any players the sources name. Each person is a bare name: \"Claus Hierluksch\", never \"Claus Hierluksch, soprano saxophone\". Never its venue or its place, even when the venue hosts or presents it.",
      "Also name its place: the most meaningful name for where it happens, from the room or hall to the institution, as the sources give them (\"F. Scott Black Theatre at CCBC Essex\"); never invent one.",
      "And give the street address its own page states for it, as written there, with its town and state as the page gives them; none when it states none, never one from memory.",
    ].join("\n"),
    user: `Happening: ${title}\n${where ? `${where}\n` : ""}\n${texts.map((text, i) => `Source ${i + 1}:\n${text}`).join("\n\n")}${problem ? `\n\nYour last blurb was not acceptable: ${problem}. Write it again.` : ""}`,
  };
}

/** The curators' own sites. */
function curatorSites(sources: readonly BmoretgifSource[]): Set<string> {
  const out = new Set<string>();
  for (const source of sources) {
    const site = registrableOf(source.url);
    if (site) out.add(site);
  }
  return out;
}

/** The domains a happening's own page is never on: the curators' sites and every signed-in profile's. */
function secondaryDomains(registry: Registry, sources: readonly BmoretgifSource[]): Set<string> {
  const out = curatorSites(sources);
  for (const profile of registry.allProfiles()) {
    if (profile.class === "anon") continue;
    for (const domain of profile.domains ?? []) out.add(domain.toLowerCase());
    for (const site of (profile as unknown as { sites?: readonly { domains: readonly string[] }[] }).sites ?? []) for (const domain of site.domains) out.add(domain.toLowerCase());
  }
  return out;
}

/** One event's page, not a site's home page or a list of its events: what dedup.ts would take as a link key. */
function happeningLevel(url: string): boolean {
  return urlKey(url, "about:blank") !== null;
}

/** A list of a site's events by its last path segment, however deep (run 21's ruling I: /music/event-tickets/). */
const GENERAL_SEGMENT = /^(events?|calendar|shows|event-tickets|tickets|whats-on|upcoming|upcoming-events|calendar-of-events|events-calendar|event-calendar|all-events|schedule)$/i;
/**
 * A list's segment by its ending or its "see full" (run 53: zenwest-baltimore.com/baltimore-towson-zen-west-events and
 * shows.waxatlas.com/see-full-calandar/ were taken as Crazy Apes' and Cold Vein's own pages, by search).
 */
const GENERAL_AFFIX = /-(events|calendar|calandar|shows|schedule)$|^see-full-/i;

/** A venue's or organiser's general page: a home page, or a list of its events (rulings E and I). */
export function generalPage(url: string): boolean {
  if (!happeningLevel(url)) return true;
  try {
    const at = new URL(url);
    const last = at.pathname.split("/").filter(Boolean).pop() ?? "";
    return (GENERAL_SEGMENT.test(last) || GENERAL_AFFIX.test(last)) && !queryNamesEvent(at.search);
  } catch {
    return true;
  }
}

/**
 * A list's address whose query names one event (run 41's BROS Tabletopera: Neon CRM's
 * /neonevents/events?path=%2Fportal%2Fevents%2F58413): that event's page, not the list.
 */
function queryNamesEvent(search: string): boolean {
  let query = search;
  try {
    query = decodeURIComponent(search);
  } catch {
    // As written.
  }
  return /[?&](?:event_?id|eid)=\w+/i.test(query) || /\/events?\/\d{3,}\b/i.test(query);
}

const shiftDays = (day: string, n: number) => {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
};

/** An address as a page: host without www and path without a trailing slash, for "is this the same page". */
function samePage(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url;
  }
}

function onDomains(url: string, domains: ReadonlySet<string>): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  for (const domain of domains) if (host === domain || host.endsWith(`.${domain}`)) return true;
  return false;
}

/** Every count at its start, as a run's outcome always sets them. */
function emptyCounts(): Required<CollateOutcome["counts"]> {
  return {
    listings: 0,
    happenings: 0,
    primaries: 0,
    primaryReads: 0,
    primariesPaced: 0,
    images: 0,
    picturesRefused: 0,
    picturesSmall: 0,
    picturesStrip: 0,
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
    sketchesMadeHere: 0,
    drawingsFallback: "",
    picturesPostered: 0,
    postersRemade: 0,
    picturesGatheredSponsor: 0,
    picturesGatheredPage: 0,
    picturesGatheredSearch: 0,
    checkCalls: 0,
    checkUnanswered: 0,
    checkFixes: "",
    flagsRaised: "",
    notesRaised: "",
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
    listingsCarried: 0,
    highlightsSyndicated: 0,
    listingsCarriedByClock: 0,
    listingsCarriedByClockTitles: "",
    mainLinksFromVenueSite: 0,
    mainLinksNone: 0,
    primaryReadsFromSearch: 0,
    listBlocksFromSearch: 0,
    browseCalls: 0,
    browseFound: 0,
    browseFailed: 0,
    browseRefused: "",
    browseSteps: 0,
    browseDevices: "",
    browseTokens: { cacheRead: 0, cacheCreation: 0, output: 0 },
    browseRedescribed: 0,
    browsePicturesChosen: 0,
    descriptionsRewritten: 0,
    picturesChosenAgain: 0,
    searchCalls: 0,
    searchFound: 0,
    searchFailed: 0,
    searchDeclined: 0,
    searchTokens: { cacheRead: 0, cacheCreation: 0, output: 0 },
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
    picturesFromPage: 0,
    picturesFetched: 0,
    multiWeekend: 0,
    notCurated: 0,
    excludedExhibition: 0,
    excludedEarlyFriday: 0,
    exhibitionsFromSpan: 0,
    exhibitionEvents: 0,
    exhibitionSitesRead: 0,
    mergedByUrl: 0,
    blocks: 0,
    blockCalls: 0,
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
    hostsStopped: 0,
    hostsWalledAlready: 0,
    challengesMet: "",
    hostsStoppedBy: "",
    readsStoppedByHost: 0,
    primariesUnread: 0,
    runsFromOccurrences: 0,
    curatorDetailReads: 0,
    curatorDetailsPaced: 0,
    labelsFromOccurrences: 0,
    occurrencesDeclared: 0,
    occurrenceCalls: 0,
    occurrenceCallsFailed: 0,
    companions: 0,
    placeLookups: 0,
    placeInstructions: 0,
    placesByVenue: 0,
    placesOtherBusiness: 0,
    verdictsKept: 0,
    placesDisagreed: 0,
    addressesFromPage: 0,
    detailAddressesParsed: 0,
    curatorDetailsReused: 0,
    cityByBoundary: 0,
    placesTestedAgainstAddress: 0,
    placesContradicted: 0,
    censusUnansweredAt: "",
    placeLookupsFailed: 0,
    placeLookupFailure: "",
    placesFound: 0,
    outsideCity: 0,
    unplaced: 0,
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
    registryHappenings: 0,
    registryListings: 0,
    registryDeleted: 0,
    registryOrphans: 0,
    registryRefound: 0,
    registryWriteFailed: false,
    registrySetAside: false,
    imagesCropped: 0,
    imagesEdited: 0,
    imagesEditRejected: 0,
    imagesGenerated: 0,
    imageVisionCalls: 0,
    imageModelCalls: 0,
    imageModelPromptTokens: 0,
    imageModelOutputTokens: 0,
    descriptionsGrounded: 0,
    descriptionsRetriedForFit: 0,
    imagesShortenedForFit: 0,
    descriptionsCut: 0,
    pricesCut: 0,
    imageEditsUnwired: 0,
    drawingsUnwired: 0,
    descriptionsUnwired: 0,
    descriptionsWritten: 0,
    descriptionsWriterFailed: 0,
    descriptionSearches: 0,
    wordsWithheld: 0,
    descriptionsPlain: 0,
    searchesAhead: 0,
    searchesAheadUsed: 0,
    linksCleaned: "",
    descriptionsNotSearched: 0,
    citedPageReads: 0,
    ownPageListReads: 0,
    ownFromList: 0,
    standingFromSchedule: 0,
    standingLate: 0,
    excludedNothingToAttend: 0,
    ownFromCitedPage: 0,
    citedOffSponsor: 0,
    citedPagesRefused: 0,
    ownPagesRefused: 0,
    descriptionsThinFromCurator: 0,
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
    iconsCached: 0,
    iconsFetched: 0,
    iconsFromPage: 0,
    iconsFailed: 0,
    iconFailure: {},
    iconsBlank: 0,
    iconsDuplicated: "",
    iconsPlatform: 0,
  };
}

/** How long a web-grounded answer is reused (plan daceeb4), and how long any kept answer lasts unread. */
export const GROUNDED_REUSE_MS = 24 * 60 * 60 * 1000;
export const OUTPUTS_KEPT_MS = 8 * 7 * 24 * 60 * 60 * 1000;

/**
 * A model call's hash: everything it asks, its pictures by their bytes' hash; and, for a picture (plan c12fd91), the
 * image model it was asked of and the frame it asked for, so a kept 2.5 drawing is never another model's answer. A
 * call that names neither hashes as it always has.
 */
export function callHash(kind: string, call: { system?: string; user?: string; prompt?: string; schema?: object; images?: readonly { mimeType: string; base64: string }[]; model?: string; aspectRatio?: string }): string {
  const pictures = (call.images ?? []).map((i) => `${i.mimeType}:${createHash("sha256").update(i.base64).digest("hex")}`);
  const asked = call.model !== undefined || call.aspectRatio !== undefined ? [{ model: call.model ?? null, aspectRatio: call.aspectRatio ?? null }] : [];
  return createHash("sha256")
    .update(JSON.stringify([kind, call.system ?? null, call.user ?? null, call.prompt ?? null, call.schema ?? null, pictures, ...asked]))
    .digest("hex");
}

/** A drawing or an edit the image model declined by its policy, kept in its answer's place (plan 8413cf9). */
type DeclinedPicture = { declined: string; model: string };
const isDeclined = (answer: unknown): answer is DeclinedPicture => typeof (answer as DeclinedPicture | null)?.declined === "string";

/**
 * Collation's model calls, each answered from what was kept when the very same call was answered before (plan
 * 289b728): a re-run over unchanged material repeats no call and gives the same issue. Only an answer is kept,
 * never a failure; the owner's prompt edits are the route's, not these, and never reuse one.
 */
export function remembering(
  deps: CollateDeps,
  counts: Pick<Required<CollateOutcome["counts"]>, "outputsReused" | "outputsKept"> & {
    /** A kept-only make's calls with no kept answer, not made (plan ae7e658); set by one only. */
    outputsUnkept?: number;
    /** Drawings and edits the image model declined before, by its policy, not asked again (plan 8413cf9). */
    picturesDeclined?: number;
  },
): CollateDeps {
  const files = deps.files as Partial<Pick<BmoretgifFiles, "readOutput" | "writeOutput" | "writeOutputCall">>;
  // A kept-only make is never let through to the models, kept answers or none.
  if (deps.kept !== "only" && (deps.remember === false || typeof files.readOutput !== "function" || typeof files.writeOutput !== "function")) return deps;
  const now = deps.now ?? (() => new Date());
  // A web-grounded answer is the web as it stood (plan daceeb4): reused only within a day of it, and never by a fresh run.
  // The call kept beside its answer (plan cd0de70), what a bake asks again: when it is answered, and when it is reused.
  const keepCall = (hash: string, kind: string, asked: Parameters<typeof callHash>[1]) => {
    try {
      files.writeOutputCall?.(hash, kind, asked as Parameters<BmoretgifFiles["writeOutputCall"]>[2], now());
    } catch {
      // Kept or not, the answer stands.
    }
  };
  const kept = async <T>(kind: string, asked: Parameters<typeof callHash>[1], call: () => Promise<T>, grounded = false): Promise<T> => {
    const hash = callHash(kind, asked);
    const found = files.readOutput?.(hash, now()) ?? null;
    const stale = grounded && deps.kept !== "only" && (deps.fresh === true || !found?.at || now().getTime() - Date.parse(found.at) > GROUNDED_REUSE_MS);
    if (found && !stale) {
      counts.outputsReused++;
      keepCall(hash, kind, asked);
      return found.value as T;
    }
    if (deps.kept === "only") {
      counts.outputsUnkept = (counts.outputsUnkept ?? 0) + 1;
      throw new Error(`not kept: a kept-only make asks no model (${kind})`);
    }
    const answer = await call();
    if (answer !== null && answer !== undefined) {
      try {
        files.writeOutput!(hash, answer, now());
        counts.outputsKept++;
      } catch {
        // Kept or not, the answer stands.
      }
      keepCall(hash, kind, asked);
    }
    return answer;
  };
  return {
    ...deps,
    ask: (call) => kept("ask", call, () => deps.ask(call)),
    ...(deps.write ? { write: (call: Parameters<Ask>[0]) => kept("write", call, () => deps.write!(call)) } : {}),
    ...(deps.describe ? { describe: (call: Parameters<NonNullable<CollateDeps["describe"]>>[0]) => kept("describe", call, () => deps.describe!(call), true) } : {}),
    // A search's answer is the web as it stood, reused within a day as a grounded call's is; one asked at another effort
    // than 1 is another call (card 6: run 54's own-page NONE answers, at 1, never reused for run 55's at 2), one at 1
    // kept as run 54 kept it.
    ...(deps.search
      ? {
          search: (call: { system: string; user: string; kind?: SearchKind }) => {
            const effort = searchEffort(call.kind);
            return kept(effort === 1 ? "search" : `search effort ${effort}`, { system: call.system, user: call.user }, () => deps.search!(call) ?? Promise.resolve(null), true);
          },
        }
      : {}),
    // A check answer reused costs nothing either.
    ...(deps.check
      ? {
          check: async (call: Parameters<NonNullable<CollateDeps["check"]>>[0]) => {
            const before = counts.outputsReused;
            const answer = await kept("check", call, () => deps.check!(call));
            return answer && counts.outputsReused > before ? { json: answer.json } : answer;
          },
        }
      : {}),
    // A drawing or an edit reused costs nothing: its tokens are not counted again. One the model declined by its policy
    // (plan 8413cf9: run 29 to run 34 each asked one poster's edit, and each was refused the same way) is kept as
    // declined, and said again without asking; the call is kept under its model, so another model is asked afresh.
    ...(deps.image
      ? {
          image: async (call: Parameters<NonNullable<CollateDeps["image"]>>[0]) => {
            let refused: PictureRefused | null = null;
            const asking = async (): Promise<Awaited<ReturnType<NonNullable<CollateDeps["image"]>>> | DeclinedPicture> => {
              try {
                return await deps.image!(call);
              } catch (error) {
                if (!(error instanceof PictureRefused) || !error.declined) throw error;
                refused = error;
                return { declined: error.reason, model: error.model };
              }
            };
            const before = counts.outputsReused;
            // Kept under the model it is asked of (plan c12fd91).
            const answer = await kept("image", deps.imageModel !== undefined ? { ...call, model: deps.imageModel } : call, asking);
            const reused = counts.outputsReused > before;
            if (isDeclined(answer)) {
              if (refused) throw refused;
              counts.picturesDeclined = (counts.picturesDeclined ?? 0) + 1;
              throw new PictureRefused(`the image model declined this call before (${answer.declined}); not asked again`, answer.declined, answer.model);
            }
            return answer && reused ? { ...answer, usage: { promptTokens: 0, outputTokens: 0 } } : answer;
          },
        }
      : {}),
  };
}

/**
 * Of two cards judged one, which stays: the one with its own main link, then the one with a picture taken, not drawn
 * (run 30's BROS pair: Balt Show Place's card had its listing and a sketch, BmoreArt's its ticket page and poster).
 */
export const mergeStanding = (h: Pick<IssueHappening, "primaryFrom" | "image">): number => (withoutOwnPage(h) && h.primaryFrom !== "sponsor-site" ? 0 : 2) + (h.image && h.image.from !== "generated" ? 1 : 0);

/** A card with no page of its own for its main link: a curator's listing (before f77a7c1), its venue's site, its sponsor's site, or none. */
export const withoutOwnPage = (h: Pick<IssueHappening, "primaryFrom">): boolean => !h.primaryFrom || h.primaryFrom === "curator" || h.primaryFrom === "venue-site" || h.primaryFrom === "sponsor-site";

export async function collate(given: CollateDeps, weekend: Weekend, inputs: readonly CollateInput[]): Promise<CollateOutcome> {
  const counts: Required<CollateOutcome["counts"]> = emptyCounts();
  const deps = remembering(searchCounted(given, counts), counts);
  // What a place lookup reached: the stated address put to its hit, a hit contradicted, the Census's silence by point.
  const placeCounted = (found: PlaceLookup | null) => {
    if (found?.tested) counts.placesTestedAgainstAddress++;
    if (found?.contradicted !== undefined) counts.placesContradicted++;
    if (found?.boundaryAt) counts.censusUnansweredAt = tallied(counts.censusUnansweredAt, found.boundaryAt);
  };
  const now = deps.now ?? (() => new Date());
  const readProfile = deps.readProfile ?? "anon";
  const read = deps.read ?? readAsOperator;
  const fetchAsset = deps.fetchAsset ?? fetchViaAsset;
  const sources = inputs.map((input) => input.source);
  const secondary = secondaryDomains(deps.registry, sources);
  const curators = curatorSites(sources);
  const ownListers = new Set(sources.filter((s) => s.lists === "own").map((s) => registrableOf(s.url)).filter((site): site is string => site !== null));

  // Listings persist across makes (plans 316f530, c73c40a): a source this make re-read and found covering the weekend
  // (ok with its listings, or empty) gives only what it lists now; a chosen one it did not (walled, failed, skipped, or
  // read but not extracted) brings the listings its last read of this weekend found, still in the registry.
  const reread = new Set(inputs.filter(rereadIt).map((i) => i.source.id));
  const carried = carriedListings(inputs, deps.files, weekend.fri);
  const pooled = inputs.map((input) => {
    const kept = carried.get(input.source.id);
    if (!kept) return input;
    counts.listingsCarried += kept.listings.length;
    return { ...input, listings: kept };
  });
  // Plan 3b62f7a: one person's picks are never two curators' highlights. An article another source captured that is
  // BmoreArt's Picks syndicated (run 52's Fishbowl) is credited to Picks: its listings dropped when Picks lists its own
  // (read or carried), else listed under Picks; the source itself stays read. Kept by source, so the clock's carry
  // never brings them back.
  const syndicated = new Map<string, Listing[]>();
  const picks = pooled.find((input) => input.source.id === PICKS_SOURCE);
  const credited = pooled.map((input) => {
    if (input.source.id === PICKS_SOURCE || !input.listings?.listings.length) return input;
    const capture = deps.files.readCapture(weekend.fri, input.source.id);
    if (!capture || !("creditedTo" in capture) || capture.creditedTo !== PICKS_SOURCE || !picks) return input;
    syndicated.set(input.source.id, input.listings.listings);
    counts.highlightsSyndicated += input.listings.listings.length;
    return { ...input, listings: { ...input.listings, listings: [] } };
  });
  if (picks && !picks.listings?.listings.length && syndicated.size > 0) {
    const [from, listings] = [...syndicated][0]!;
    const file = credited.find((input) => input.source.id === from)!.listings!;
    const at = credited.findIndex((input) => input.source.id === PICKS_SOURCE);
    credited[at] = { ...credited[at]!, listings: { ...file, source: PICKS_SOURCE, listings } };
  }
  // A re-read source no longer listing an earlier listing of this Friday begun before its read: carried from the
  // registry, marked (run 49: bmoreart's view at 18:01 had dropped Triple C, Who's on the Menu?, Kogut and WISP).
  const registryStore = deps.store ?? (deps.registry as { store?: CollateDeps["store"] }).store ?? null;
  const earlierRows = registryStore?.bmoretgifListingsOn?.(weekend.fri) ?? [];
  const byClock: string[] = [];
  const reached = earlierRows.length === 0 ? credited : credited.map((input) => {
    if (!reread.has(input.source.id)) return input;
    const capture = deps.files.readCapture(weekend.fri, input.source.id);
    const readAt = capture ? Date.parse(capture.capturedAt) : Number.NaN;
    if (!capture || !Number.isFinite(readAt)) return input;
    const rows = earlierRows.flatMap((listing) => {
      if (listing.source !== input.source.id) return [];
      const happening = registryStore?.bmoretgifHappening?.(listing.happening_id) ?? null;
      if (!happening) return [];
      const place = happening.place_id !== null ? (registryStore?.bmoretgifPlaceById?.(happening.place_id) ?? null) : null;
      return [{ listing, happening, place }];
    });
    const read = utcToLocal(readAt, deps.timeZone ?? ownZone());
    const kept = clockCarried(rows, [...(input.listings?.listings ?? []), ...(syndicated.get(input.source.id) ?? [])], read, "text" in capture ? capture.text : "");
    if (kept.length === 0) return input;
    counts.listingsCarriedByClock += kept.length;
    for (const listing of kept) byClock.push(`${input.source.id}: ${listing.title}`);
    const listings: ListingsFile = input.listings ?? { source: input.source.id, kind: capture.kind, extractedAt: capture.capturedAt, model: null, usage: null, listings: [], dropped: { outsideWeekend: 0, badDate: 0, unknownNumbers: 0, sourceTextReplaced: 0 } };
    return { ...input, listings: { ...listings, listings: [...listings.listings, ...kept] } };
  });
  counts.listingsCarriedByClockTitles = byClock.slice(0, 10).join("; ");

  // The pool: every listing of the weekend, by "<source>:<index>"; placing them comes after matching.
  // Links made fit to be judged (card 7), each counted by what was done; one with no page left dropped.
  const cleanedLinks = <T extends { url: string }>(links: readonly T[]): T[] =>
    links.flatMap((link) => {
      const { url, done } = cleanedLink(link.url);
      if (done) counts.linksCleaned = tallied(counts.linksCleaned, done);
      return url ? [{ ...link, url }] : [];
    });
  // A listing's newsletter trackers asked where they lead, as a read page's are (run 56: Highlandtown's rs6.net link
  // was its main link); one that cannot be, dropped.
  const untracked = async <L extends { n: number; url: string }>(links: L[]): Promise<L[]> => {
    const resolved = await resolveTrackers({ title: "", finalUrl: "", text: "", links: links.map((link) => ({ text: "", ...link })), images: [] }, deps.locate ?? ((url) => trackerDestination(url)));
    for (let k = 0; k < resolved.resolved; k++) counts.linksCleaned = tallied(counts.linksCleaned, "unwrapped");
    for (let k = 0; k < resolved.failed; k++) counts.linksCleaned = tallied(counts.linksCleaned, "unresolved");
    const to = new Map(resolved.page.links.map((link) => [link.n, link.url]));
    return links.flatMap((link) => (to.has(link.n) ? [{ ...link, url: to.get(link.n)! }] : []));
  };
  const byId = new Map<string, { source: BmoretgifSource; listing: Listing }>();
  const pool: PoolListing[] = [];
  // Each listing's later days its own page lists it again under, for the standing judgment.
  const repeatsOf = new Map<string, string[]>();
  for (const input of reached) {
    // The page's own category labels, from its capture this Friday (run 37); none without one.
    const capture = deps.files.readCapture(weekend.fri, input.source.id);
    const text = capture && "text" in capture ? capture.text : "";
    const labels = pageLabels(text);
    for (const [index, given] of (input.listings?.listings ?? []).entries()) {
      const id = `${input.source.id}:${index}`;
      // A day given as midnight is a day with no time (assembly 10: "All Day" read as 00:00), never a midnight; a title
      // without its page's category label or the venue its line repeats after it (run 37).
      const listing = { ...given, title: withoutVenue(withoutLabel(given.title, labels), given.venue), start: noMidnight(given.start), primaryUrls: await untracked(cleanedLinks(given.primaryUrls)), ...(given.weekendStarts ? { weekendStarts: given.weekendStarts.map(noMidnight) } : {}) };
      byId.set(id, { source: input.source, listing });
      const repeats = pageRepeats(text, listing.title, listing.venue, labels, weekend);
      if (repeats.length) repeatsOf.set(id, repeats);
      pool.push({ id, source: input.source.id, title: listing.title, start: listing.start, venue: listing.venue });
    }
  }
  counts.listings = pool.length;
  counts.pageRepeats = repeatsOf.size;

  // 1. Matching: joined by their links, then judged block by block; a failed block keeps its listings apart. Then one title at one place is one run.
  const weekendDays = [weekend.fri, weekend.sat, weekend.sun];
  const daysOf = (listing: Listing) => {
    const days = new Set((listing.weekendStarts ?? []).map((start) => start.slice(0, 10)));
    if (weekendDays.includes(listing.start.slice(0, 10))) days.add(listing.start.slice(0, 10));
    // A run with no times given is on every day of the weekend.
    if (!listing.oneWeekend && days.size === 0) for (const day of weekendDays) days.add(day);
    return [...days].sort();
  };
  const dedupPool: DedupListing[] = pool.map((p) => {
    const { source, listing } = byId.get(p.id)!;
    return { id: p.id, source: source.id, sourceUrl: source.url, title: listing.title, start: listing.start, end: listing.end, venue: listing.venue, address: listing.address, urls: listing.primaryUrls.map((link) => link.url), days: daysOf(listing), excerpt: listing.sourceText };
  });
  const history = new Map<string, readonly HostHistory[]>();
  if (deps.history) {
    for (const l of dedupPool) {
      for (const url of l.urls) {
        const host = registrableOf(url);
        if (host && !history.has(host)) history.set(host, deps.history(host));
      }
    }
  }
  const store = deps.store ?? (deps.registry as { store?: CollateDeps["store"] }).store ?? null;
  // The stages' guidance notes the owner's edits were distilled into (plan 589b9a4, item 8), read once.
  let notes: BmoretgifNote[] = [];
  try {
    notes = store?.bmoretgifNotes() ?? [];
  } catch {
    // None read is none shown.
  }
  const say = (name: "decide" | "compose" | "lay out", done: number | null = null, total: number | null = null) => {
    try {
      deps.progress?.(name, done, total);
    } catch {
      // Progress is said, never a reason to fail the issue.
    }
  };
  say("decide");
  const matched = await dedupe(dedupPool, deps.ask, undefined, null, notesFor(notes, "inclusion"));
  Object.assign(counts, matched.counts);
  counts.matchFailed = matched.counts.blocksFailed > 0;
  // A festival's own listing leads its group, so its card is the festival's and its site its primary (a5091e1). Never
  // a whole of one show's listings: one at another venue than its, that venue the company its title names, is that
  // show's (run 32's BROS card: Balt Show Place's listing named the whole of BmoreArt's two, and the card lost their
  // pages); a festival's part at the park its name names is its part.
  const wholes = new Set<string>();
  const groups = joinRuns(matched.groups, pool).map((group) => {
    const listingOf = (id: string) => byId.get(id)!.listing;
    const oneShow = (whole: string) => group.some((id) => !venuesAgree(listingOf(id), listingOf(whole)) && presents(listingOf(id).venue, listingOf(id).title, listingOf(whole).title));
    const whole = group.find((id) => matched.wholes.has(id) && !oneShow(id));
    if (whole) wholes.add(whole);
    // The rest by the curator order (plan 70d0de9), the config's order among equals.
    const rank = deps.curatorRank ?? [];
    const place = (id: string) => (rank.includes(byId.get(id)!.source.id) ? rank.indexOf(byId.get(id)!.source.id) : rank.length);
    const rest = group.filter((id) => id !== whole).sort((a, b) => place(a) - place(b));
    return whole ? [whole, ...rest] : rest;
  });
  // Each block's answer kept to be read, as the start-time answers are (a5091e1).
  matched.answers.forEach((judged, k) => {
    try {
      deps.files.writeSearch(weekend.fri, searchName(deps, "dedup", k + 1), judged);
    } catch {
      // A record, never a reason to fail the issue.
    }
  });
  // The most highlighted first, so the primary reads the reading path allows go where they matter most.
  const sourcesIn = (group: string[]) => new Set(group.map((id) => byId.get(id)!.source.id)).size;
  const firstStart = (group: string[]) => clockedStarts(group.map((id) => byId.get(id)!.listing.start))[0]!;
  groups.sort((a, b) => sourcesIn(b) - sourcesIn(a) || firstStart(a).localeCompare(firstStart(b)));
  // A title its curator gave to listings now in two groups names neither surely (the manager's ruling on run 38: the
  // Banner's "'The Rocky Horror Picture Show'" on its film paragraph and on Iron Crow's musical): the next-ranked
  // member's differing title is the card's.
  const groupsOfTitle = new Map<string, Set<number>>();
  groups.forEach((group, g) => {
    for (const id of group) {
      const key = `${byId.get(id)!.source.id} ${titleKey(byId.get(id)!.listing.title)}`;
      groupsOfTitle.set(key, (groupsOfTitle.get(key) ?? new Set()).add(g));
    }
  });
  const unsure = (m: { source: { id: string }; listing: { title: string } }) => (groupsOfTitle.get(`${m.source.id} ${titleKey(m.listing.title)}`)?.size ?? 0) > 1;
  const titleOf = (members: readonly { source: { id: string }; listing: { title: string } }[]) => {
    const lead = members[0]!;
    if (!unsure(lead)) return lead.listing.title;
    const next = members.find((m) => !unsure(m) && titleKey(m.listing.title) !== titleKey(lead.listing.title));
    return next ? next.listing.title : lead.listing.title;
  };
  let paced = false;
  // The host whose challenge ended the run's optional reads (plans 65eb0a4, 959bf6f): the second distinct host to
  // challenge, or any when the profile is resting; after it, no further optional read.
  let challenged: string | null = null;
  // The hosts a fresh challenge was met on: each stops its own reads (959bf6f).
  const challengedHosts = new Set<string>();
  // Walls already open on a profile, an earlier run's challenge unresolved (7edf710: run 10's captcha at
  // mortonfineart.com): their hosts are never asked, so the probe fetch-page allows through an old wall is never
  // met as a second fresh challenge that ends the run's reads.
  const walls = new Map<string, Set<string>>();
  const openWalls = (profile: string): Set<string> => {
    let open = walls.get(profile);
    if (!open) {
      open = new Set<string>();
      try {
        for (const c of (deps.registry as unknown as { store?: { openChallenges?: (p: string) => { url: string | null }[] } }).store?.openChallenges?.(profile) ?? []) {
          const site = c.url ? registrableOf(c.url) : null;
          if (site) open.add(site);
        }
      } catch {
        // None known: fetch-page still answers for a wall.
      }
      walls.set(profile, open);
    }
    return open;
  };
  // Hosts whose reads end for the run alone (2676b84): a wall already known on them, or a plain refusal.
  const stoppedHosts = new Set<string>();
  // Each stopped host's cause and the reads stopped after it, said in hostsStoppedBy (the manager's ruling on run 50:
  // hostsStopped 3 could name only one host from the artefacts).
  const stopsBy = new Map<string, { cause: string; after: number }>();
  const stop = (host: string, cause: string) => {
    stoppedHosts.add(host);
    stopsBy.set(host, { cause, after: 0 });
    sayStops();
  };
  const sayStops = () =>
    (counts.hostsStoppedBy = [...stopsBy].map(([host, { cause, after }]) => `${host} ${cause}${after ? ` (${after} read${after === 1 ? "" : "s"} stopped after)` : ""}`).join(", "));
  // A host another switched-on profile claims, as the policy decides it (enforce.ts): never read on this one.
  const claimedElsewhere = (url: string, profile: string): boolean => {
    try {
      const resolution = resolveProfile(url, claimants(deps.registry.allProfiles(), profile));
      return resolution.reason === "claimed" && resolution.profile !== profile;
    } catch {
      return false;
    }
  };
  /**
   * One page read on the reading path: its extraction and its pictures, or why not. A paced answer ends the run's
   * reads. A challenge, the system's answer to being taken for a robot, ends its host's (assembly 10: one reCAPTCHA
   * stopped 54 reads of every host); a second host's, or a resting profile, ends the run's (assembly 8: three of them
   * rested anon for three hours), and no read after it is made ("stopped"). Nothing is solved or bypassed.
   */
  // A page's links so, its newsletter trackers asked where they lead as a newsletter's are, one that cannot be dropped.
  const cleanedPage = async <P extends TgifExtracted>(page: P): Promise<P> => {
    const links = cleanedLinks(page.links);
    if (!links.some((link) => isTracker(link.url))) return links.length === page.links.length && links.every((l, k) => l.url === page.links[k]!.url) ? page : { ...page, links };
    const resolved = await resolveTrackers({ ...page, links }, deps.locate ?? ((url) => trackerDestination(url)));
    for (let k = 0; k < resolved.resolved; k++) counts.linksCleaned = tallied(counts.linksCleaned, "unwrapped");
    for (let k = 0; k < resolved.failed; k++) counts.linksCleaned = tallied(counts.linksCleaned, "unresolved");
    return { ...page, text: resolved.page.text, links: resolved.page.links };
  };
  const readPage = async (url: string, withPictures: boolean, profile = readProfile): Promise<Read> => {
    if (challenged !== null) {
      counts.readsStoppedByChallenge++;
      return { kind: "stopped" };
    }
    const host = registrableOf(url) ?? url;
    if (stoppedHosts.has(host)) {
      counts.readsStoppedByHost++;
      const said = stopsBy.get(host);
      if (said) {
        said.after++;
        sayStops();
      }
      return { kind: "stopped" };
    }
    if (openWalls(profile).has(host)) {
      stop(host, "wall still open");
      counts.hostsWalledAlready++;
      return { kind: "stopped" };
    }
    if (claimedElsewhere(url, profile)) {
      counts.readsClaimedElsewhere++;
      return { kind: "failed", why: "claimed by another profile" };
    }
    const envelope = await read(deps.registry, profile, url, PRIMARY_SETTLE, { extract: tgifExtractExpression(), budgetMs: PRIMARY_BUDGET_MS, ...(withPictures ? { pictures: PAGE_PICTURES } : {}) }).catch(() => null);
    const error = envelope ? (envelope as { error?: { code?: string; message?: string } }).error : undefined;
    const code = error?.code;
    // Why a read failed, as its search's record says it (run 18): the reading path's code and its message's first line
    // whole (run 34: Old Major's refusal was cut before its reason), never a browser's call log after it.
    const why = error ? `${code ?? "error"}: ${(error.message ?? "").split("\n")[0]}` : envelope ? "not extracted" : "no answer";
    if (code === "rate_limited") {
      paced = true;
      return { kind: "paced" };
    }
    // A wall already open on this host (an unclassified 403 the navigation watch recorded), or a plain 403 or 429,
    // ends this host's reads alone (2676b84: an etix 403 would have ended 180).
    if ((code === "challenge" && WALL_ALREADY_OPEN.test(error?.message ?? "")) || (code === "upstream" && REFUSED.test(error?.message ?? ""))) {
      stop(host, code === "challenge" ? "wall" : (REFUSED.exec(error?.message ?? "")?.[1] ?? "refused"));
      counts.hostsStopped++;
      return { kind: "failed", why };
    }
    // What the breaker counts, a captcha or an interstitial met now, ends this host's reads; the second distinct
    // host's, or the profile resting, the run's (959bf6f).
    if (code === "challenge") {
      counts.readsChallenged++;
      // Each one said, so a run's stop can be named from its counts (7edf710).
      counts.challengesMet = `${counts.challengesMet ? `${counts.challengesMet}; ` : ""}${host}: ${(error?.message ?? "").slice(0, 80)}`;
      stop(host, "challenge");
      challengedHosts.add(host);
      if (RESTING.test(error?.message ?? "") || challengedHosts.size >= RUN_STOPPING_CHALLENGES) challenged = host;
      return { kind: "failed", why };
    }
    const extracted = envelope && "ok" in envelope && envelope.ok ? (envelope as unknown as { extracted?: unknown }).extracted : null;
    if (!isTgifExtracted(extracted)) return { kind: "failed", why };
    return { kind: "read", page: await cleanedPage(finishTgif(extracted, 40_000)), pictures: (envelope as unknown as { pictures?: PagePicture[] }).pictures ?? [] };
  };
  const timeZone = deps.timeZone ?? ownZone();
  /** A page's occurrences of this happening: declared, else read by one small call when its words carry dates. */
  const occurrencesOn = async (page: { fullText: string; events: readonly TgifEvent[] }, title: string): Promise<Occurrence[]> =>
    (await occurrencesOnPage(page, title)).map((o) => ({ ...o, start: noMidnight(o.start) }));
  const occurrencesOnPage = async (page: { fullText: string; events: readonly TgifEvent[] }, title: string): Promise<Occurrence[]> => {
    const declared = eventOccurrences(page.events, title, timeZone);
    if (declared.length > 0) {
      counts.occurrencesDeclared++;
      return declared;
    }
    if (signatureOf({ text: page.fullText, links: [], images: [] }).dated === 0) return [];
    counts.occurrenceCalls++;
    try {
      return validateOccurrences(await deps.ask({ ...occurrencesPrompt(title, page.fullText, weekend), schema: OCCURRENCES_SCHEMA }));
    } catch {
      counts.occurrenceCallsFailed++;
      return [];
    }
  };
  const cleanText = (text: string) => text.replace(/⟦(img )?\d+⟧/g, " ").replace(/\s+/g, " ").trim().slice(0, 3_000);

  // A curator's link for it: one on the curator's own site, else the curator's page it was listed on;
  // a calendar's, the event's own link or none, never the calendar's embed.
  const curatorUrl = (m: { source: BmoretgifSource; listing: Listing }): string | null => {
    if (isCalendarKind(m.source.kind)) return m.listing.primaryUrls[0]?.url ?? null;
    // A feed's readers go to its site, not to the feed.
    if (m.source.kind === "rss") return siteOf(m.source);
    const site = registrableOf(m.source.url);
    // Its page for this happening before its home page or a list.
    const onSite = site ? m.listing.primaryUrls.filter((link) => onDomains(link.url, new Set([site]))) : [];
    return (onSite.find((link) => happeningLevel(link.url)) ?? onSite[0])?.url ?? m.source.url;
  };
  // The run's canonical set for the registry: each happening of the issue, and each left out as an exhibition or as
  // standing, with its listings; an earlier run's record of it found by its own page or ticket page, else by its
  // sponsor's host and title. The archive's rows are never patched.
  const runSet: BmoretgifRunHappening[] = [];
  /** An earlier run's record of it, never one record for two of this run's happenings. */
  // A record's title is its card's also when cut of one of the card's venues (the manager's ruling on run 44: 2809,
  // "Halloween Costume and Dance Party at Peabody Heights", is the clean title's record once 42e365e cuts it).
  // This Friday's listings as the registry holds them before this make writes, read once: the rows by the source
  // that listed them (the manager's ruling on run 48: the Orb of Pondering's row 2803, on bmoreart.com, missed when its
  // own page moved it to neoncrm.com).
  let fridayRows: Map<string, number[]> | null = null;
  const rowsListedBy = (source: string): number[] => {
    if (!fridayRows) {
      fridayRows = new Map();
      try {
        for (const l of store?.bmoretgifListingsOn?.(weekend.fri) ?? []) fridayRows.set(l.source, [...(fridayRows.get(l.source) ?? []), l.happening_id]);
      } catch {
        // None read is none found this way, never a failed make.
      }
    }
    return fridayRows.get(source) ?? [];
  };
  // Found by its page (as given, and without its tracking parameters: run 48's T4Tfest under "?aff=…"), else by its
  // sponsor's host, kind and title, else by a row of this Friday one of its sources listed under its title. With no
  // main link (f77a7c1), by kind and title among the rows recorded with none and those its curators' hosts were given
  // before (a curator's listing was its main link until then).
  const earlierRecord = (title: string, kind: BmoretgifHappening["kind"], link: string | null, pages: readonly string[], venues: readonly (string | null)[] = [], sources: readonly string[] = [], curatorHosts: readonly string[] = []): BmoretgifHappening | undefined => {
    const host = (link ? registrableOf(link) : null) ?? "";
    const hosts = host ? [host] : ["", ...curatorHosts];
    const free = (h: BmoretgifHappening | null | undefined): h is BmoretgifHappening => !!h && h.decided_by !== "archive" && !runSet.some((e) => e.id === h.id);
    const key = titleKey(title);
    const titled = (h: BmoretgifHappening) => titleKey(h.title) === key || venues.some((venue) => titleKey(withoutVenue(h.title, venue)) === key);
    const asked = [...new Set(pages.flatMap((url) => [url, withoutTracking(url)]))];
    return (
      asked.map((url) => store?.bmoretgifHappeningByUrl(url)).find(free) ??
      hosts.map((h) => store?.bmoretgifHappeningsByHost(h).find((row) => free(row) && row.kind === kind && titled(row))).find((row) => row !== undefined) ??
      [...new Set(sources.flatMap(rowsListedBy))].map((id) => store?.bmoretgifHappening?.(id)).find((h): h is BmoretgifHappening => free(h) && h.kind === kind && titled(h))
    );
  };
  // The Friday's live edits (plan 9e332f5), read once: its includes decide here, the rest are replayed on the issue.
  // A draft reads none: they replay at its promote, onto the issue it becomes (ed5a58f).
  let liveEdits: ReturnType<Store["bmoretgifEditsOn"]> = [];
  if (!deps.degraded && (deps.draft ?? null) === null) {
    try {
      liveEdits = store?.bmoretgifEditsOn(weekend.fri) ?? [];
    } catch {
      // No edits read is the collated issue, never a failed one.
    }
  }
  const includes = liveEdits.filter((e) => e.kind === "include");
  // The owner's standing preferences (plan 589b9a4, item 7), read once, applied before any model call of a card.
  let preferences: BmoretgifPreference[] = [];
  try {
    preferences = store?.bmoretgifPreferences() ?? [];
  } catch {
    // None read is none applied, never a failed issue.
  }
  /** The registry happenings a title and its links name: by page, else by host and title, else with no host by title. */
  const registryIdsFor = (title: string, urls: readonly string[]): number[] => {
    if (!preferences.some((p) => p.key_kind === "happening")) return [];
    const ids = new Set<number>();
    try {
      for (const url of urls) {
        const byPage = store?.bmoretgifHappeningByUrl(url);
        if (byPage) ids.add(byPage.id);
        const host = registrableOf(url);
        for (const h of host ? (store?.bmoretgifHappeningsByHost(host) ?? []) : []) if (titleKey(h.title) === titleKey(title)) ids.add(h.id);
      }
      // A row recorded with no main link (f77a7c1), by its title.
      for (const h of store?.bmoretgifHappeningsByHost("") ?? []) if (titleKey(h.title) === titleKey(title)) ids.add(h.id);
    } catch {
      // Unknown to the registry.
    }
    return [...ids];
  };
  const factsOf = (members: readonly { source: BmoretgifSource; listing: Listing }[], urls: readonly string[]): Facts => ({
    hosts: urls.map(hostOf).filter((h): h is string => h !== null),
    venues: members.map((m) => m.listing.venue),
    curators: [...new Set(members.map((m) => m.source.id))],
    happenings: registryIdsFor(members[0]!.listing.title, urls),
  });
  const urlsOf = (members: readonly { source: BmoretgifSource; listing: Listing }[]) => [...new Set(members.flatMap((m) => m.listing.primaryUrls.map((l) => l.url)))];
  // "These two are one happening": their groups joined before anything is read of them.
  const mergedBy = new Map<string[], number[]>();
  for (const preference of preferences.filter((p) => p.rule === "merge-with")) {
    const other = mergeOf(preference);
    const at = (id: number) => groups.findIndex((g) => factsOf(g.map((m) => byId.get(m)!), urlsOf(g.map((m) => byId.get(m)!))).happenings.includes(id));
    const [a, b] = [at(Number(preference.key)), other === null ? -1 : at(other)];
    if (a < 0 || b < 0 || a === b) continue;
    const joined = [...groups[a]!, ...groups[b]!];
    mergedBy.set(joined, [...(mergedBy.get(groups[a]!) ?? []), ...(mergedBy.get(groups[b]!) ?? []), preference.id]);
    groups[a] = joined;
    groups.splice(b, 1);
    counts.preferencesMerged++;
  }
  // Never a primary on a host the owner barred, nor a barred curator's link.
  const barred = (url: string) => preferences.some((p) => p.rule === "never-primary" && p.key_kind === "sponsor_host" && underHost(hostOf(url), p.key));
  const barredCurator = (id: string) => preferences.some((p) => p.rule === "never-primary" && p.key_kind === "curator" && p.key === id);
  const record = (
    members: readonly { source: BmoretgifSource; listing: Listing }[],
    title: string,
    kind: BmoretgifHappening["kind"],
    link: string | null,
    pages: readonly string[],
    fields: Pick<BmoretgifHappening, "ticket_url" | "youtube_url" | "place_id">,
    evidence: string | null,
  ): number => {
    const host = (link ? registrableOf(link) : null) ?? "";
    const earlier = earlierRecord(title, kind, link, pages, members.map((m) => m.listing.venue), [...new Set(members.map((m) => m.source.id))], [...new Set(members.map((m) => registrableOf(curatorUrl(m) ?? "")).filter((h): h is string => h !== null))]);
    runSet.push({
      ...(earlier ? { id: earlier.id } : {}),
      // Its page written without tracking parameters, so the next make finds it whatever a link carries (run 48).
      row: { sponsor_host: host, title, first_seen: weekend.fri, last_seen: weekend.fri, kind, primary_url: link ? withoutTracking(link) : link, ...fields, ticket_url: fields.ticket_url ? withoutTracking(fields.ticket_url) : fields.ticket_url, decided_by: "collation", notes: null },
      // Only a re-read source's: a carried one's rows are in the registry already, kept as they are (c73c40a).
      listings: members
        .filter((m) => reread.has(m.source.id))
        .map((m) => ({ friday: weekend.fri, source: m.source.id, url: curatorUrl(m), excerpt: m.listing.sourceText.slice(0, 500) || null, start: m.listing.start, end: m.listing.end ?? null, evidence })),
    });
    return runSet.length - 1;
  };

  const happenings: Omit<IssueHappening, "id" | "image">[] = [];
  // For the check pass and the flags (e47f47f): each happening's starts this weekend, and whether its group had a whole.
  const startsOf: string[][] = [];
  // Each one's curators' differing starts as the curator order settled them (plan 70d0de9), for its check.
  const rankedOf: (RankedStart | null)[] = [];
  const wholeOf: boolean[] = [];
  // Each happening's own-page search (run 14, finding 3), by its index: absent when none was made, null when it found
  // no page of its own, the page when one named it.
  const ownPageAt = new Map<number, string | null>();
  // The page its picture's own-page search read, for its material (36ba15a: a search-found primary is read like one found
  // on the listing, its words its own page's before the check).
  const ownReadAt = new Map<number, Extract<Read, { kind: "read" }>>();
  // Its block on a list its picture's own-page search found instead (run 53's Crazy Apes): its words, never its own page.
  const listBlockAt = new Map<number, string>();
  // The calls a text-only card's picture gathering searches with, its own page's first and its headliner's after, by its
  // index: started ahead of it (SEARCH_AHEAD) when that gathering is sure to ask them.
  const searchesOf = new Map<number, { ownpage: { system: string; user: string }; performer: { system: string; user: string } | null }>();
  // Never a venue's list of events either (the manager's ruling on run 41's Rave to the Grave: thepointfells.com/upcoming-events), as the own-page search refuses one.
  // Nor a curator's page, unless the curator lists only its own happenings (Third Space's card: its event page is the organiser's).
  // Nor a newsletter's tracker, whatever reached it (run 56: Highlandtown's registry row kept its rs6.net link).
  const primaryAllowed = (url: string) => !isTracker(url) && !generalPage(url) && !isFlow(url) && (!onDomains(url, secondary) || onDomains(url, ownListers)) && !onDomains(url, new Set([...NOT_PRIMARY_HOSTS, ...AGGREGATOR_HOSTS])) && !onListingPath(url) && !barred(url);
  // The page of its own a card's registry row already knows, if any: the hunt's first locator (the manager's card on
  // run 54). Never the link the card shows as its venue's, sponsor's or curator's (run 53's New Moon Makers Market: its
  // row kept its venue-site link, r.housebaltimore.com/garage/, which passes primaryAllowed).
  const rowOwnPage = (at: number, shown: string | null | undefined): string | null => {
    const id = runSet[at]?.id;
    const url = id !== undefined ? store?.bmoretgifHappening?.(id)?.primary_url : null;
    return url && primaryAllowed(url) && !(shown && samePageAs(url, withoutTracking(shown))) ? url : null;
  };
  // The main link its row's page replaced, by its index (the one it falls back to when its check calls that page
  // another's); and the runs whose row's page the check so refused, never kept over the card's link.
  const rowOver = new Map<number, Pick<IssueHappening, "primaryUrl" | "primaryFrom" | "row1">>();
  const rowRefusedAt = new Set<number>();
  // Where each run's card's main link came from as it ended, by its run's index (none: a standing row's or an
  // exhibition's, the curator's link): a row's own page is never replaced by a link not its own (rowPagesKept).
  const linkFromAt = new Map<number, IssueHappening["primaryFrom"] | null>();
  // Each card the hunt reached, by its index: why it made no call, or null for a call (browseSkipped).
  const browseSkippedAt = new Map<number, string | null>();
  // The main link a cited page replaced, by its index: the one it falls back to when its check calls that page wrong.
  const citedOver = new Map<number, Pick<IssueHappening, "primaryUrl" | "primaryFrom" | "row1">>();
  // The row an organiser's list gave for a happening's schedule (part 2), by its index.
  const scheduledAt = new Map<number, ScheduledRow>();
  // How each happening's curators list it (run 14, ruling A), for its check.
  const listedOf: string[][] = [];
  // Its curators that list only their own happenings, by label: its organisers, for its check.
  const organisersOf: string[][] = [];
  // Each one's listings, its people as the blurb's call named them, and its place lookup's id: for blocking again and
  // its nearby cards' lines (plan 47f3dad).
  const groupAt: string[][] = [];
  const peopleOf: string[][] = [];
  const placeIdOf: (number | null)[] = [];
  // Each card's venue's own site (its Places hit's website) and the pages its curators' pages link as "learn more", for
  // a block on their events lists naming it (the manager's rulings fa47d4e and d5003cb).
  const websiteOf: (string | null)[] = [];
  // Whether each card's place is said only on asking, never looked up (run 53's Mind On Fire).
  const instructedOf: boolean[] = [];
  const learnMoreOf: string[][] = [];
  // Its Google place, the one place whichever query found it (run 38: the zoo is four places rows, one Google place).
  const googlePlaceOf: (string | null)[] = [];
  const excluded: IssueExcluded[] = [];
  // Each one's entry in the run set, so its card carries its registry row once written (plan 9e332f5).
  const happeningRun: number[] = [];
  const excludedRun = new Map<IssueExcluded, number>();
  const pictures: { candidates: Candidate[]; texts: string[]; where: string; links: string[]; own: boolean; ticketText: string | null; sponsorHosts: ReadonlySet<string>; venueHosts: readonly string[]; fallback: { url: string; from: "sponsor-site" | "curator" } | null; withheld: string[]; preferredCrop: (picture: { from: "primary" | "secondary"; source: string }) => { crop: Crop; id: number } | null; gather: Gathering[] }[] = [];
  const starred = new Set(deps.starredSources ?? DEFAULT_STARRED);
  // A collation row's (kind "row"): its registry happening, and its place, kept.
  const standingOf = new Map<readonly string[], { recurs: Repeat; detail: string; kind: "calendar" | "record" | "row" | StandingVerdict["evidence"]; row?: { id: number; place: number | null } }>();
  // The record's standing section, as seeded (record.ts seedStandingRecord): its rows' rules, matched before any model
  // is asked, and the rows this make sighted, whose last_seen it refreshes (the manager's rulings 3eaf3eb and e4b7965).
  const allRepeats = (() => {
    try {
      return store?.bmoretgifRepeatsOn?.() ?? [];
    } catch {
      return [];
    }
  })();
  const recordRepeats = allRepeats.filter((r) => r.decided_by === "record");
  // The rules collation judges its own standing rows by, saved once their rows are written (845b880), by set entry.
  const judgedRepeats: { at: number; repeat: ReturnType<typeof judgedRepeat> }[] = [];
  const recordSighted = new Set<number>();
  // Collation's own rows a listing is (card l on run 58: Family Game Night was a card and its row in one issue), only
  // those the section prints (a place in the city, as standingThisWeekend's keep below); their last_seen moved as the
  // record's are.
  const rowSighted = new Set<number>();
  const rowPlaceName = (id: number) => store?.bmoretgifPlaceById?.(id)?.name ?? null;
  const rowPrinted = (r: (typeof allRepeats)[number]) => {
    const place = r.happening.place_id === null ? null : (store?.bmoretgifPlaceById?.(r.happening.place_id) ?? null);
    const inCity = place ? place.state === "placed" && place.geoid === BALTIMORE_CITY_GEOID : null;
    return inCity === true || (inCity === null && !deps.place);
  };
  // Those collation leaves out as standing this make, not the record's, for the web issue's section; and whether each
  // one's place is in the city (plan a0b6a5e), null when it could not be placed.
  const standingSeen: IssueStanding[] = [];
  const standingInCity = new Map<IssueStanding, boolean | null>();
  // A standing happening's place (plan a0b6a5e: run 52's section held twelve rows from outside the city): its venue and
  // address looked up once, as a card's are, for the section's city test and its registry row.
  const standingPlaceOf = async (members: readonly { listing: Listing }[]): Promise<{ id: number | null; inCity: boolean | null; coords?: Coords | null }> => {
    const venue = members.map((m) => m.listing.venue).find(Boolean) ?? null;
    const address = members.map((m) => m.listing.address).find(Boolean) ?? null;
    if (!deps.place || !(venue ?? address)) return { id: null, inCity: null };
    if (instructionAddress(venue) || instructionAddress(address)) {
      counts.placeInstructions++;
      return { id: null, inCity: null };
    }
    counts.placeLookups++;
    let found: PlaceLookup | null = null;
    try {
      found = await deps.place((venue ?? address)!, address);
    } catch (error) {
      counts.placeLookupsFailed++;
      counts.placeLookupFailure ||= (error instanceof Error ? error.message : String(error)).slice(0, 200);
    }
    if (found?.county === "boundary") counts.cityByBoundary++;
    placeCounted(found);
    return found?.state === "placed" ? { id: found.id ?? null, inCity: found.inCity, coords: coordsOf(found) } : { id: null, inCity: null };
  };
  const standingAsks: (() => Promise<void>)[] = [];
  // What each group's standing call was asked and answered, kept in its card's material (run 58, card m).
  const standingAskedOf = new Map<readonly string[], NonNullable<CardMaterial["standing"]>[number]>();
  // The registry by each group's venue and title, its hosts kept for the check's read of its venue's homepage.
  const venueHostsOf = new Map<readonly string[], readonly string[]>();
  for (const group of groups) {
    const members = group.map((id) => byId.get(id)!);
    const atVenue = deps.venueHistory ? deps.venueHistory(members[0]!.listing.venue, members[0]!.listing.address, members[0]!.listing.title, members[0]!.listing.start) : null;
    venueHostsOf.set(group, atVenue?.hosts ?? []);
    const repeated = members.find((m) => !m.listing.exception && (m.listing.recurs === "daily" || m.listing.recurs === "weekly" || m.listing.recurs === "monthly-by-weekday"));
    if (repeated) {
      standingOf.set(group, { recurs: repeated.listing.recurs === "monthly-by-weekday" ? "monthly" : "weekly", detail: `its calendar repeats it ${REPEATS[repeated.listing.recurs!]}`, kind: "calendar" });
      continue;
    }
    // A yearly row is a candidate on its date, not standing.
    if (members.some((m) => m.listing.recurs === "yearly")) continue;
    const hosts = [...new Set(members.flatMap((m) => m.listing.primaryUrls.map((l) => registrableOf(l.url))).filter((h): h is string => h !== null))];
    const lead = members[0]!.listing;
    // Its history by its venue and title, only as long as decides alone (a row of this same weekend is no history).
    const byHost = hosts.flatMap((h) => history.get(h) ?? []);
    const seenLine = new Set(byHost.map((h) => `${h.title}|${h.firstSeen}|${h.lastSeen}`));
    const byVenue = (atVenue?.history ?? []).filter((h) => h.weekends >= HISTORY_WEEKENDS && !seenLine.has(`${h.title}|${h.firstSeen}|${h.lastSeen}`));
    if (byVenue.length > 0) counts.standingHistoryByVenue++;
    const asked: StandingCase = {
      title: lead.title,
      start: lead.start,
      venue: lead.venue,
      words: members.map((m) => ({ source: m.source.label, text: m.listing.sourceText })),
      repeats: [...new Set(group.flatMap((id) => repeatsOf.get(id) ?? []))].sort(),
      history: [...byHost, ...byVenue],
    };
    // A row of the record's standing section, by its venue's host or link, its day, its week and its time: standing, the
    // record's words its evidence, no model asked.
    const recorded = recordRepeats.length ? recordMatch(recordRepeats, members.flatMap((m) => m.listing.primaryUrls.map((l) => l.url)), lead.start) : null;
    if (recorded) {
      standingOf.set(group, { recurs: recorded.recurs === "weekly" ? "weekly" : "monthly", detail: `the record's standing section: “${recorded.words}”`, kind: "record" });
      recordSighted.add(recorded.happening_id);
      continue;
    }
    // Collation's own row of it, judged before (card l): standing as it was, no model asked, no second row.
    const links = members.flatMap((m) => m.listing.primaryUrls.map((l) => l.url));
    const row = members.map((m) => rowMatch(allRepeats, { title: m.listing.title, start: m.listing.start, links, venue: m.listing.venue }, weekend, rowPlaceName, rowPrinted)).find((r) => r !== null) ?? null;
    if (row) {
      standingOf.set(group, { recurs: row.recurs === "weekly" ? "weekly" : "monthly", detail: `its standing row: “${row.words}”`, kind: "row", row: { id: row.happening_id, place: row.happening.place_id } });
      rowSighted.add(row.happening_id);
      continue;
    }
    if (!standingEvidence(asked)) continue;
    standingAsks.push(async () => {
      counts.standingCalls++;
      const prompt = standingPrompt(asked, notesFor(notes, "inclusion"));
      standingAskedOf.set(group, { stage: "decide", asked: prompt.user, answer: null });
      try {
        const answer = await deps.ask({ ...prompt, schema: STANDING_SCHEMA, stage: "standing", happening: null });
        standingAskedOf.set(group, { stage: "decide", asked: prompt.user, answer });
        const verdict = validateStanding(answer, asked);
        if (verdict) standingOf.set(group, { recurs: verdict.recurs, detail: verdict.reason ? `${verdict.reason}: “${verdict.quote}”` : `“${verdict.quote}”`, kind: verdict.evidence });
      } catch {
        counts.standingFailed++;
      }
    });
  }
  let nextAsk = 0;
  await Promise.all(Array.from({ length: Math.min(STANDING_CONCURRENCY, standingAsks.length) }, async () => {
    while (nextAsk < standingAsks.length) await standingAsks[nextAsk++]!();
  }));
  // The weekend's promoted make's verdicts and titles (the manager's ruling on run 46): given again while their quote
  // stands, and its title kept over one differing only in punctuation (Mary Shelley's “Frankenstein” and Frankenstein).
  const promoted: KeptVerdicts | null = typeof deps.files.readVerdicts === "function" ? deps.files.readVerdicts(weekend.fri) : null;
  const promotedTitles = new Map((promoted?.titles ?? []).filter((t) => typeof t === "string" && titleKey(t)).map((t) => [titleKey(t), t] as const));
  const keptTitle = (title: string) => promotedTitles.get(titleKey(title)) ?? title;
  // Plan 90790e5: each card's trailer search after its first, by its index, run once every card has had its first.
  const trailerFollowUps: { at: number; run: () => Promise<TrailerFound>; row: (trailer: Trailer) => IssueLink[] }[] = [];
  for (const [g, group] of groups.entries()) {
    say("decide", g, groups.length);
    const members = group.map((id) => byId.get(id)!);
    const lead = members[0]!;
    const title = keptTitle(titleOf(members));
    const groupSources = [...new Set(members.map((m) => m.source.id))];
    // Where the owner judges a left-out one from: the lead curator's link for it, or its own page once found.
    const leadLink = lead.listing.primaryUrls.find((l) => onDomains(l.url, new Set([registrableOf(lead.source.url) ?? ""])))?.url ?? siteOf(lead.source);
    const leaveOut = (reason: IssueExcluded["reason"], detail?: string, extra: Pick<IssueExcluded, "url" | "place"> = {}) =>
      excluded.push({ title, reason, why: EXCLUDED_REASONS[reason], ...(detail ? { detail } : {}), start: clockedStarts(members.map((m) => m.listing.start))[0]!, sources: groupSources, url: leadLink, ...extra, ...(reason === "uncurated" ? { group: "uncurated" as const } : {}) });
    // The owner's include of it this Friday overrides the reason it would be left out (plan f4b87b1), but for
    // want of a start time or of any place; matched by its registry row, else by its card key.
    const keyBase = happeningIds([{ title, start: clockedStarts(members.map((m) => m.listing.start))[0]! }])[0]!;
    let overrode: ExcludedReason | undefined;
    const included = (reason: ExcludedReason, row?: number): boolean => {
      const yes = includes.some((e) => (row !== undefined && e.happening_id === row) || e.card_key === keyBase || new RegExp(`^${keyBase}-\\d+$`).test(e.card_key));
      if (yes && overrode === undefined) {
        overrode = reason;
        counts.includesHonoured++;
      }
      return yes;
    };
    // Standing, as judged above: shown, marked by its repeat, when a starred source lists it; else left out as standing.
    // Then admitted only by a curated source; then placed by the two-section principle and the Friday arrival.
    const judged = standingOf.get(group) ?? null;
    const shown = judged !== null && members.some((m) => starred.has(m.source.id));
    // Why its listings are one happening, as the block's call said.
    const joined = group.map((id) => matched.reasons.get(id)).find(Boolean) ?? null;
    // One left out is recorded by its first link off the curators' sites, the host its history is read by next time.
    const offSite = members.flatMap((m) => m.listing.primaryUrls.map((l) => l.url)).find((url) => /^https?:\/\//i.test(url) && !onDomains(url, secondary) && !onDomains(url, new Set(NOT_PRIMARY_HOSTS))) ?? leadLink;
    // The preferences this happening meets, by its links, venues, curators and registry rows.
    const facts = factsOf(members, [...urlsOf(members), offSite]);
    const applied: number[] = [...(mergedBy.get(group) ?? [])];
    const leftOutAlways = preferences.find((p) => p.rule === "exclude" && matches(p, facts));
    if (leftOutAlways && !included("preference")) {
      leaveOut("preference");
      excluded.at(-1)!.preferences = [leftOutAlways.id];
      counts.preferencesExcluded++;
      continue;
    }
    // The owner's move to standing, always (030a00d (g)): left out to the standing section whatever lists it, its
    // repeat as judged, else as its words say one, else none said.
    const standingAlways = preferences.find((p) => p.rule === "section" && p.value === "standing" && matches(p, facts));
    if (standingAlways) {
      leaveOut("standing", "you moved it to standing");
      excluded.at(-1)!.preferences = [standingAlways.id];
      const standingPlace = await standingPlaceOf(members);
      const starts = clockedStarts(members.map((m) => m.listing.start));
      const recurs = judged?.recurs ?? repeatIn(members.map((m) => m.listing.sourceText).join("\n"));
      const row: IssueStanding = { title, venue: members.map((m) => m.listing.venue).find(Boolean) ?? null, words: recurs ? judgedRepeat(starts[0]!, recurs).words : "", links: [offSite].filter(Boolean), starts, lastSeen: weekend.fri, from: "operator", ...(standingPlace.coords ? { coords: standingPlace.coords } : {}) };
      standingSeen.push(row);
      standingInCity.set(row, standingPlace.inCity);
      const standingAt = record(members, title, "standing", offSite, [], { ticket_url: null, youtube_url: null, place_id: standingPlace.id }, "the owner's move to standing");
      excludedRun.set(excluded.at(-1)!, standingAt);
      if (recurs) judgedRepeats.push({ at: standingAt, repeat: judgedRepeat(starts[0]!, recurs) });
      counts.excludedStanding++;
      counts.preferencesSection++;
      continue;
    }
    if (judged && !shown && !included("standing", earlierRecord(title, "standing", offSite, [])?.id)) {
      leaveOut("standing", judged.detail);
      const standingPlace = judged.kind === "record" ? { id: null, inCity: null } : judged.row ? { id: judged.row.place, inCity: null } : await standingPlaceOf(members);
      if (judged.kind !== "record" && judged.kind !== "row") {
        // Its words its rule's repeat line, as the record's read ("weekly Fri 6p"; worker three's render of run 52: the
        // judgment's sentence ran to 301 characters); the judgment stays on its registry row.
        const starts = clockedStarts(members.map((m) => m.listing.start));
        const row: IssueStanding = { title, venue: members.map((m) => m.listing.venue).find(Boolean) ?? null, words: judgedRepeat(starts[0]!, judged.recurs).words, links: [offSite].filter(Boolean), starts, lastSeen: weekend.fri, from: "collation", ...(standingPlace.coords ? { coords: standingPlace.coords } : {}) };
        standingSeen.push(row);
        standingInCity.set(row, standingPlace.inCity);
      }
      const standingAt = record(members, title, "standing", offSite, [], { ticket_url: null, youtube_url: null, place_id: standingPlace.id }, judged.detail || joined);
      // Its listings are its row's sightings, the row the same registry happening, not a new one.
      if (judged.row && !runSet.some((e) => e.id === judged.row!.id)) runSet[standingAt]!.id = judged.row.id;
      excludedRun.set(excluded.at(-1)!, standingAt);
      if (judged.kind !== "record" && judged.kind !== "row") judgedRepeats.push({ at: standingAt, repeat: judgedRepeat(clockedStarts(members.map((m) => m.listing.start))[0]!, judged.recurs) });
      counts.excludedStanding++;
      if (judged.kind === "page") counts.standingFromPage++;
      if (judged.kind === "calendar") counts.standingFromCalendar++;
      if (judged.kind === "words") counts.standingFromWords++;
      if (judged.kind === "history") counts.standingFromHistory++;
      if (judged.kind === "record") counts.standingFromRecord++;
      if (judged.kind === "row") counts.standingFromRow++;
      continue;
    }
    if (judged && shown) counts.standingShown++;
    const marked: Repeat | null = judged?.recurs ?? null;
    if (!members.some((m) => admits(m.source)) && !included("uncurated")) {
      leaveOut("uncurated");
      counts.notCurated++;
      continue;
    }
    let placement = placeHappening(
      members.map((m) => m.listing),
      weekend,
    );
    // Included over an exhibition or an early Friday: this weekend's own, at its listed times on the weekend, else
    // on its days, which the start-time search below then times.
    if ("excluded" in placement && included(placement.excluded, placement.excluded === "exhibition" ? earlierRecord(title, "exhibition", offSite, [])?.id : undefined)) {
      const listed = [...new Set(members.flatMap((m) => [m.listing.start, ...(m.listing.weekendStarts ?? [])]))].filter((s) => weekendDays.includes(s.slice(0, 10))).sort();
      placement = { section: "one-weekend", starts: listed.length > 0 ? listed : [...weekendDays] };
    }
    if ("excluded" in placement) {
      leaveOut(placement.excluded);
      if (placement.excluded === "exhibition") excludedRun.set(excluded.at(-1)!, record(members, title, "exhibition", offSite, [], { ticket_url: null, youtube_url: null, place_id: null }, joined));
      if (placement.excluded === "exhibition") counts.excludedExhibition++;
      else counts.excludedEarlyFriday++;
      continue;
    }
    let section: IssueHappening["section"] = placement.section;
    let starts = placement.starts;
    // Curators giving a one-time happening different starts (plan 70d0de9): the highest-ranked's, until its own page
    // says otherwise at the check.
    const ranked = section === "one-weekend" && deps.curatorRank ? rankedStart(members.map((m) => ({ source: m.source.id, label: m.source.label, listing: m.listing })), deps.curatorRank, weekend) : null;
    if (ranked) starts = [ranked.taken.start];
    // A run with no times known this weekend sorts and is named by the weekend's Friday.
    let start = clockedStarts(starts)[0] ?? weekend.fri;
    let end = section === "one-weekend" ? (members.find((m) => m.listing.start === start && m.listing.end)?.listing.end ?? undefined) : undefined;
    // Run 33's BROS card: a listing whose venue is the company another's title names, at another venue, gives who
    // presents it, not where (as mergeCard moves it): its venue and address are taken only when no other gives one.
    const presenting = (m: (typeof members)[number]) => members.some((o) => !venuesAgree(m.listing, o.listing) && presents(m.listing.venue, m.listing.title, o.listing.title));
    const placing = [...members.filter((m) => !presenting(m)), ...members.filter(presenting)];
    let venue = placing.map((m) => m.listing.venue).find(Boolean) ?? null;
    let address = placing.map((m) => m.listing.address).find(Boolean) ?? undefined;

    // 2. The primary: the happening's own page, off the curators' and the signed-in sites.
    // A festival's group (a5091e1) takes its primary from the whole's own listing and its detail page alone, never a
    // part's page or a venue's events hub (0f92a0e: Doors Open's came out mdhistory.org/events, a part's link). Every
    // member's links stay in the card's material.
    const leading = wholes.has(group[0]!) ? [members[0]!] : members;
    const links = [...new Set(leading.flatMap((m) => m.listing.primaryUrls.map((link) => link.url)))];
    const everyLink = [...new Set(members.flatMap((m) => m.listing.primaryUrls.map((link) => link.url)))];
    const notPrimary = new Set(NOT_PRIMARY_HOSTS);
    // A happening's own page is one event's page: never a site's home page or its list of events (issue 5: five venues' home pages taken for primaries).
    // Nor a giving, raffle, booking or reservation flow (plan 65eb0a4).
    // A ticketing site's page (Eventive, Eventbrite) is a platform's, not the owner's (1da27e5: OnlyFangs took Eventive's).
    const outbound = (urls: readonly string[]) => urls.filter((url) => !onDomains(url, secondary) && !onDomains(url, notPrimary) && !onUgcHost(url) && !onTicketHost(url) && happeningLevel(url) && !isFlow(url) && !barred(url));
    // A platform's page for it (an Eventbrite event, an Instagram post) is its primary only when its owner has no page
    // of its own (plan 0e3f35b, the first ruling); with one, it is at most the ticket companion. One on a host a
    // signed-in profile claims (Instagram, Facebook) is still a candidate, taken without reading (plan 65eb0a4).
    const onPlatform = (urls: readonly string[]) => urls.filter((url) => (onUgcHost(url) || onTicketHost(url)) && !onDomains(url, curators) && happeningLevel(url) && !isFlow(url) && !barred(url));
    let own = outbound(links).slice(0, PRIMARY_CANDIDATES);
    let platform = onPlatform(links);

    type DetailPage = { url: string; source: BmoretgifSource; title: string; text: string; fullText: string; events: TgifEvent[]; links: FrontLink[]; images: TgifImage[]; pictures: readonly PagePicture[]; og: string | null; videos: string[]; ticketCalls: number[] };
    let detail: DetailPage | null = null;
    const details: DetailPage[] = [];
    const eventPageOf = (m: (typeof members)[number], any: boolean) => {
      const site = registrableOf(m.source.url);
      const link = site ? m.listing.primaryUrls.find((l) => onDomains(l.url, new Set([site])) && samePage(l.url) !== samePage(m.source.url) && (any || happeningLevel(l.url))) : undefined;
      return link ? { source: m.source, url: link.url } : null;
    };
    // Each curator's own event-level page for its listing, for its mark on the card (6a7c4df), one a curator.
    const curatorPages = members
      .map((m) => ({ source: m.source.id, url: eventPageOf(m, false)?.url ?? null }))
      .filter((p, k, all): p is { source: string; url: string } => p.url !== null && all.findIndex((q) => q.source === p.source) === k);
    const listedOwn = leading.map((m) => eventPageOf(m, false)?.url).filter((url): url is string => url !== undefined && primaryAllowed(url));
    own = [...new Set([...listedOwn, ...own])].slice(0, PRIMARY_CANDIDATES);
    const firstOwn = own.length === 0 ? leading.map((m) => eventPageOf(m, true)).find((x) => x !== null) : undefined;
    const pagesToRead = [...(firstOwn ? [firstOwn] : []), ...[...leading, ...members.filter((m) => !leading.includes(m))].filter((m) => m.source.kind === "page").map((m) => eventPageOf(m, false))].filter((x): x is NonNullable<typeof x> => x !== null);
    for (const found of pagesToRead.filter((x, k, all) => all.findIndex((y) => samePage(y.url) === samePage(x.url)) === k)) {
      // Read by an earlier make of this Friday in the last day: taken as it was, pictures and all, no read (6ed2851).
      const kept = deps.files.readDetail?.(weekend.fri, found.url) ?? null;
      if (kept && now().getTime() - Date.parse(kept.readAt) < DETAIL_REUSE_MS) {
        // Cleaned as a page read now is, its trackers asked where they lead: one kept before that rule (run 56's
        // Highlandtown, kept by run 55's code, its "Learn more" an rs6.net link) is no different.
        const page = await cleanedPage(kept.page as TgifExtracted);
        counts.curatorDetailsReused++;
        details.push({ url: found.url, source: found.source, title: page.title, text: cleanText(page.text), fullText: page.text, events: page.events ?? [], links: page.links, images: page.images, pictures: kept.pictures as PagePicture[], og: page.ogImage ?? null, videos: page.videos ?? [], ticketCalls: page.ticketCalls ?? [] });
        continue;
      }
      if (paced) {
        counts.curatorDetailsPaced++;
        continue;
      }
      // On the curator's own profile, as its listing page was read (the Banner's is signed in).
      const got = await readPage(found.url, true, found.source.profile);
      if (got.kind === "paced") counts.curatorDetailsPaced++;
      if (got.kind === "paced" || got.kind === "stopped") continue;
      counts.curatorDetailReads++;
      if (got.kind !== "read") continue;
      deps.files.writeDetail?.(weekend.fri, found.url, { url: found.url, readAt: now().toISOString(), page: got.page, pictures: [...got.pictures] });
      details.push({ url: found.url, source: found.source, title: got.page.title, text: cleanText(got.page.text), fullText: got.page.text, events: got.page.events ?? [], links: got.page.links, images: got.page.images, pictures: got.pictures, og: got.page.ogImage ?? null, videos: got.page.videos ?? [], ticketCalls: got.page.ticketCalls ?? [] });
    }
    detail = details[0] ?? null;
    // Its organiser's page, as its curators' pages link it: "learn more", "more info" (d5003cb: atlanticbeecompany.com/events).
    const learnMore = [...new Set(details.flatMap((d) => d.links.filter((l) => LEARN_MORE.test(l.text) && !onDomains(l.url, secondary) && !isFlow(l.url) && /^https?:\/\//i.test(l.url)).map((l) => l.url)))].slice(0, 2);
    if (details.length > 0) {
      const linked = details.flatMap((d) => d.links.map((l) => l.url));
      own = [...new Set([...own, ...outbound(linked)])].slice(0, PRIMARY_CANDIDATES);
      platform = [...new Set([...platform, ...onPlatform(linked)])];
    }

    let primary: { url: string; title: string; text: string; fullText: string; links: FrontLink[]; images: TgifImage[]; events: TgifEvent[]; pictures: readonly PagePicture[]; og: string | null; videos: string[]; ticketCalls: number[] } | null = null;
    let onItsPlatform = false;
    // A platform's page on a host another profile claims (Instagram), taken without reading (plan 65eb0a4).
    let unreadPlatform: string | null = null;
    if (paced && own.length + platform.length > 0) counts.primariesPaced++;
    // Its owner's pages first; a platform's only when none of those is its page.
    const candidates = [...own.map((url) => ({ url, platform: false })), ...platform.slice(0, PRIMARY_CANDIDATES).map((url) => ({ url, platform: true }))];
    for (const candidate of paced ? [] : candidates) {
      const url = candidate.url;
      if (candidate.platform && claimedElsewhere(url, readProfile)) {
        unreadPlatform = url;
        break;
      }
      // Its curator's page for it, read above as its detail page (a curator that lists its own): taken as read, never read twice.
      const seen = details.find((d) => samePage(d.url) === samePage(url));
      if (seen) {
        if (namesHappening(title, `${seen.title}\n${seen.fullText}`)) {
          primary = { url, title: seen.title, text: seen.text, fullText: seen.fullText, links: seen.links, images: seen.images, events: seen.events, pictures: seen.pictures, og: seen.og, videos: seen.videos, ticketCalls: seen.ticketCalls };
          break;
        }
        continue;
      }
      const got = await readPage(url, true);
      if (got.kind === "stopped") continue;
      // Paced: no more reads this run, and said, not taken for "no primary".
      if (got.kind === "paced") {
        counts.primariesPaced++;
        break;
      }
      counts.primaryReads++;
      if (got.kind !== "read") continue;
      const page = got.page;
      // Its title says so as much as its text does.
      if (namesHappening(title, `${page.title}\n${page.text}`)) {
        primary = { url, title: page.title, text: cleanText(page.text), fullText: page.text, links: page.links, images: page.images, events: page.events ?? [], pictures: got.pictures, og: page.ogImage ?? null, videos: page.videos ?? [], ticketCalls: page.ticketCalls ?? [] };
        onItsPlatform = candidate.platform;
        break;
      }
    }
    // Its sponsor's own site or calendar (assembly 7: the Beat links metrobmore.com/events and the like, the archive's
    // bare hostname): a site's page, never an event's.
    const sponsorSite = [...links, ...(detail?.links.map((l) => l.url) ?? [])].find(
      (url) => /^https?:\/\//i.test(url) && !happeningLevel(url) && !onDomains(url, secondary) && !onDomains(url, notPrimary) && !onUgcHost(url) && !isFlow(url) && !TICKET_HOSTS.some((h) => onDomains(url, new Set([h]))) && !barred(url),
    );
    // The sites its curators link out to as its sponsor's (the manager's ruling on run 41's cited pages): the only hosts
    // a page a search cited may be its own page on; never a curator's, a signed-in profile's, a platform's or a flow's.
    const sponsorHosts = new Set(
      [...everyLink, ...(detail?.links.map((l) => l.url) ?? [])]
        .filter((url) => /^https?:\/\//i.test(url) && !onDomains(url, secondary) && !onDomains(url, notPrimary) && !onDomains(url, new Set(AGGREGATOR_HOSTS)) && !onUgcHost(url) && !onTicketHost(url) && !isFlow(url) && !barred(url))
        .map(registrableOf)
        .filter((site): site is string => site !== null),
    );
    // 2a'. Its sponsor's list (the manager's card from run 38's Party on the Plaza and the Ottobar's screening): with no
    // page of its own read, its sponsor's events list or calendar, read once, names its own page — the schema.org Event
    // of its very name on its day (the market listed a second party that afternoon), else the link whose words are its
    // title — and that page is read as its own. The list's picture for it, the Event's image or a picture whose words
    // are its title, is kept for its gathering; the list's og:image is the site's, never the happening's.
    let sponsorList: { pictures: string[] } | null = null;
    const picturesNamed = (page: TgifExtracted, keys: ReadonlySet<string>, days: ReadonlySet<string>): string[] => [
      ...new Set([
        ...(page.events ?? []).filter((e) => e.image && e.name && keys.has(linkWords(e.name)) && days.has(e.startDate.slice(0, 10))).map((e) => e.image!),
        ...page.images.filter((i) => i.alt && keys.has(linkWords(i.alt))).map((i) => i.src),
      ]),
    ];
    const titleKeys = new Set([title, ...members.map((m) => m.listing.title)].map(linkWords).filter((k) => k.length >= 6));
    const startDays = new Set(starts.map((s) => s.slice(0, 10)));
    if (!primary && !unreadPlatform && sponsorSite && !paced) {
      const got = await readPage(sponsorSite, true);
      if (got.kind === "paced") counts.primariesPaced++;
      // Read once: a list that failed is not asked again for its picture.
      else if (got.kind !== "stopped") sponsorList = { pictures: [] };
      if (got.kind === "read") {
        counts.sponsorListReads++;
        sponsorList = { pictures: picturesNamed(got.page, titleKeys, startDays) };
        if (got.page.ogImage) counts.sponsorLogosRefused++;
        const event = (got.page.events ?? []).find((e) => e.url && e.name && titleKeys.has(linkWords(e.name)) && startDays.has(e.startDate.slice(0, 10)));
        const titled = got.page.links.find((l) => /^https?:\/\//i.test(l.url) && titleKeys.has(linkWords(l.text)));
        const ownUrl = event?.url ?? titled?.url ?? null;
        if (ownUrl && !samePageAs(ownUrl, sponsorSite) && !isFlow(ownUrl) && !barred(ownUrl)) {
          const read = await readPage(ownUrl, true);
          if (read.kind === "read") {
            counts.primaryReads++;
            const page = read.page;
            if (namesHappening(title, `${page.title}\n${page.text}`)) {
              primary = { url: ownUrl, title: page.title, text: cleanText(page.text), fullText: page.text, links: page.links, images: page.images, events: page.events ?? [], pictures: read.pictures, og: page.ogImage ?? null, videos: page.videos ?? [], ticketCalls: page.ticketCalls ?? [] };
              onItsPlatform = onUgcHost(ownUrl) || onTicketHost(ownUrl);
              counts.ownFromSponsorList++;
            }
          }
        }
      }
    }
    if (primary) counts.primaries++;
    if (primary && onDomains(primary.url, ownListers)) counts.primariesListedOwn++;
    if (onItsPlatform || unreadPlatform) counts.primariesFromPlatform++;
    if (unreadPlatform) counts.primariesUnread++;
    // 2a. An exhibition is not a happening; an event at one is (the owner's read of the 30 October issue). One a
    // curator prints by its gallery hours (run 38's Jones Falls 2076: Sunday, 10 to 4) is placed by the span its own
    // page, or a curator's words, say it is on view. Begun before this Friday, it is a card only for a dated event at it
    // this weekend, at that event's time and named for it: a curator's listing of one (a reception, a talk, a closing,
    // a performance), else one its own page's list of events dates on the weekend. With neither it is the exhibition's
    // hours alone, left out as an exhibition. Its launch weekend keeps its opening.
    let cardTitle = title;
    let atEvent: { exhibition: string; name: string; words: string } | null = null;
    const exhibition = members.find((m) => m.listing.occurs === "hours")?.listing.title;
    if (section === "one-weekend" && exhibition !== undefined) {
      const span = [primary?.fullText, detail?.fullText, ...members.map((m) => m.listing.sourceText)].map((text) => (text ? onViewSpan(text, weekend) : null)).find((s) => s !== null) ?? null;
      if (span && openedBefore(span, weekend)) {
        const listed = members.filter((m) => m.listing.occurs === "once" || m.listing.occurs === "performances");
        const listedStarts = listed.flatMap((m) =>
          [m.listing.start, ...(m.listing.occurs === "performances" ? (m.listing.weekendStarts ?? []) : [])].filter((s) => s.includes("T") && weekendDays.includes(s.slice(0, 10)) && fridayOpen(s, m.listing.end, weekend)),
        );
        const paged = [primary?.fullText, detail?.fullText].flatMap((text) => (text ? exhibitionEvents(text, weekend) : [])).filter((e) => fridayOpen(e.start, e.end, weekend));
        // Neither: its sponsor's home page, read once, for what is on there that names it (run 38's Jones Falls 2076:
        // the Peale's own page dated only its October events; its What's On, Sunday's 1 p.m. charrette).
        if (listedStarts.length === 0 && paged.length === 0 && primary && !onItsPlatform && !paced) {
          const home = `https://${hostOf(primary.url)}/`;
          const got = samePage(home) === samePage(primary.url) ? null : await readPage(home, false);
          if (got?.kind === "read") {
            counts.exhibitionSitesRead++;
            paged.push(...exhibitionEvents(got.page.text, weekend).filter((e) => namesExhibition(e.name, exhibition) && fridayOpen(e.start, e.end, weekend)));
          }
        }
        if (listedStarts.length > 0) {
          const first = listed.find((m) => listedStarts.includes(m.listing.start)) ?? listed[0]!;
          starts = [...new Set(listedStarts)].sort();
          start = starts[0]!;
          end = first.listing.start === start ? (first.listing.end ?? undefined) : undefined;
          cardTitle = first.listing.title;
          atEvent = { exhibition, name: first.listing.title, words: span.words };
        } else if (paged.length > 0) {
          const first = paged[0]!;
          starts = [...new Set(paged.map((e) => e.start))].sort();
          start = first.start;
          end = first.end ?? undefined;
          // Named for the event: by its own name when that names the exhibition, else the exhibition's and its.
          cardTitle = namesExhibition(first.name, exhibition) ? first.name : `${exhibition}: ${first.name}`;
          atEvent = { exhibition, name: first.name, words: first.words };
        } else if (!included("exhibition", earlierRecord(title, "exhibition", offSite, [])?.id)) {
          leaveOut("exhibition", span.words);
          excludedRun.set(excluded.at(-1)!, record(members, title, "exhibition", offSite, [], { ticket_url: null, youtube_url: null, place_id: null }, joined));
          counts.excludedExhibition++;
          counts.exhibitionsFromSpan++;
          continue;
        }
        if (atEvent) counts.exhibitionEvents++;
      }
    }
    // 2b. Its occurrences, from its own page, else (assembly 7) its curator's detail page, declared or read; all of them
    // kept, for a run's span, and the weekend's for its label.
    let allOccurrences = atEvent ? [] : primary ? await occurrencesOn(primary, title) : detail ? await occurrencesOn(detail, title) : [];
    let occurrences = weekendOccurrences(allOccurrences, weekend);
    // A place the event's own page or its curator's detail page declares fills one the listings did not name.
    const declared = [...(primary?.events ?? []), ...(detail?.events ?? [])].find((e) => e.venue || e.address);
    if (declared) {
      venue ??= declared.venue;
      address ??= declared.address ?? undefined;
    }
    // Else the postal address one of its curators' pages states, so the place is looked up by it, not by a bare name
    // (run 50's Willow Street Gallery, its page's 6925 Willow St NW, Washington DC 20012, placed on E Baltimore St).
    const pageAddress = address ? null : (details.map((d) => postalAddressIn(d.fullText)).find((a): a is string => a !== null) ?? null);
    if (pageAddress) {
      address = pageAddress;
      counts.detailAddressesParsed++;
    }
    // None found: its sponsor's own site or calendar (2a', read once for its own page), else the curator who listed
    // it first, never a signed-in site's page.
    const curatorLink =
      leading
        .filter((m) => !barredCurator(m.source.id))
        .map(curatorUrl)
        .find((url): url is string => Boolean(url) && !barred(url!)) ?? null;
    // The never-primary preferences this happening met: a barred host among its links, or a barred curator listing it.
    const barring = preferences.filter(
      (p) =>
        p.rule === "never-primary" &&
        ((p.key_kind === "sponsor_host" && [...links, ...(detail?.links.map((l) => l.url) ?? [])].some((url) => underHost(hostOf(url), p.key))) || (p.key_kind === "curator" && groupSources.includes(p.key))),
    );
    if (barring.length > 0) {
      counts.preferencesNeverPrimary++;
      applied.push(...barring.map((p) => p.id));
    }
    const primaryUrl = primary?.url ?? unreadPlatform ?? sponsorSite ?? curatorLink;
    // What its main link falls back to when its check calls its own page another's (the manager's ruling on run 41's
    // Jones Falls charrette, under the exhibition's page): its sponsor's site, else its own page's site (never barred, as
    // its own page is not), else its curator.
    const ownSite = primary ? siteRoot(primary.url) : null;
    const fallback = sponsorSite ? { url: sponsorSite, from: "sponsor-site" as const } : ownSite ? { url: ownSite, from: "sponsor-site" as const } : curatorLink ? { url: curatorLink, from: "curator" as const } : null;
    const primaryFrom: IssueHappening["primaryFrom"] = primary ? (onItsPlatform ? "platform" : "own") : unreadPlatform ? "platform" : sponsorSite ? "sponsor-site" : "curator";
    if (primaryFrom === "sponsor-site") counts.primariesFromSponsorSite++;
    // A curator's own listing page (its site's, or a signed-in site's), never a main link (f77a7c1); a calendar's or a
    // feed's link to the event's own page, off every curator's site, still is, unread.
    const curatorListing = primaryFrom === "curator" && (primaryUrl === null || onDomains(primaryUrl, secondary));
    // 2c. The ticket companion: its own page's offer or ticket link, else its curator's detail page's, else a listing's ticketing link.
    const onTickets = (url: string) => TICKET_HOSTS.some((h) => onDomains(url, new Set([h])));
    // An event's offers, and its own address when a ticket host's (plan acf9811).
    const ticketsDeclared = (page: { events: readonly TgifEvent[] }) => eventsFor(page.events, title).flatMap((e) => [...e.offers, ...(e.url && onTicketHost(e.url) ? [e.url] : [])]);
    // Its own page's own tickets link (plan 80b1c83, Everyman's patronticket app): a link whose words call to buy tickets,
    // reserve or RSVP, on a ticket host or another host than its page's. A curator's page's never is.
    const ticketsCalled = (page: { url: string; links: readonly FrontLink[]; ticketCalls: readonly number[] }) =>
      page.links.filter((l) => (page.ticketCalls.includes(l.n) || ticketCall(l.text)) && (onTicketHost(l.url) || hostOf(l.url) !== hostOf(page.url))).map((l) => l.url);
    const companionsOn = (page: { url: string; links: readonly FrontLink[]; events: readonly TgifEvent[] }) => [...ticketsDeclared(page), ...ticketLinks(page.links, page.url, COMPANION_WORDS)];
    // What its own page declares or calls this event's tickets may carry none of its words: a number, an app.
    const offered = new Set(primary ? [...ticketsDeclared(primary), ...ticketsCalled(primary)] : []);
    const companion =
      [...(primary ? [...ticketsDeclared(primary), ...ticketsCalled(primary), ...companionsOn(primary)] : []), ...(detail ? companionsOn(detail) : []), ...links.filter(onTickets)].find(
        // Never site chrome (plan d14be3c): only a page that carries the happening's own words, or its own page's offer.
        (url) => /^https?:\/\//i.test(url) && happeningLevel(url) && ticketsPage(url, title, offered.has(url)) && !onDomains(url, secondary) && !isFlow(url) && (primaryUrl === null || samePage(url) !== samePage(primaryUrl)),
      ) ?? null;
    if (companion) counts.companions++;
    // 4b. Sold out: a curator's words, its own page, or one hop to its tickets. A page listing the weekend's
    // performances by date says which are (the manager's ruling on run 36): sold out only when every one is, else
    // which ones, said on row 1's tickets link.
    let soldOut: SoldOutEvidence | null = null;
    let soldOutSome: SoldOutSome | null = null;
    const byPerformance = (text: string) => performancesOn(text, weekendDays, starts);
    // Its ticket page, when the hop read it: its pictures are candidates too (0860600).
    let ticketPage: { images: TgifImage[]; pictures: readonly PagePicture[]; text: string } | null = null;
    if (section === "one-weekend") {
      for (const m of members) {
        const words = soldOutWords(m.listing.sourceText, m.listing.title, "", true);
        if (words) {
          soldOut = { from: "curator", source: m.source.id, url: curatorUrl(m), words };
          break;
        }
      }
      if (!soldOut && primary) {
        const listed = byPerformance(primary.fullText);
        if (listed && listed.sold.length === listed.all.length) soldOut = { from: "primary", url: primary.url, words: listed.words };
        else if (listed && listed.sold.length > 0) soldOutSome = { from: "primary", url: primary.url, words: listed.words, starts: listed.sold };
        else if (!listed) {
          const words = soldOutWords(primary.fullText, title, primary.title);
          if (words) soldOut = { from: "primary", url: primary.url, words };
        }
      }
      const tickets = companion ?? (primary ? ticketLink(primary.links, primary.url) : (links.find(onTickets) ?? null));
      // The hop reads only a ticketing site's page or one of its sponsor's own site (plan 65eb0a4), never a flow.
      const sponsor = primaryFrom === "own" ? primaryUrl : primaryFrom === "sponsor-site" ? sponsorSite! : null;
      if (tickets && !soldOut && !hopAllowed(tickets, sponsor)) counts.ticketHopsRefused++;
      if (!soldOut && !soldOutSome && tickets && hopAllowed(tickets, sponsor) && !paced && counts.ticketReads < MAX_TICKET_READS && !onDomains(tickets, secondary)) {
        const got = await readPage(tickets, true);
        if (got.kind === "paced") counts.ticketsPaced++;
        else if (got.kind !== "stopped") {
          counts.ticketReads++;
          if (got.kind === "read") {
            ticketPage = { images: got.page.images, pictures: got.pictures, text: cleanText(got.page.text) };
            const listed = byPerformance(got.page.text);
            if (listed && listed.sold.length === listed.all.length) soldOut = { from: "tickets", url: tickets, words: listed.words };
            else if (listed && listed.sold.length > 0) soldOutSome = { from: "tickets", url: tickets, words: listed.words, starts: listed.sold };
            else if (!listed) {
              const words = soldOutWords(got.page.text, title, got.page.title);
              if (words) soldOut = { from: "tickets", url: tickets, words };
            }
            // Its ticket page's date list, when its own page gave none for the weekend.
            if (!soldOut && occurrences.length === 0 && !atEvent) {
              allOccurrences = await occurrencesOn({ fullText: got.page.text, events: got.page.events ?? [] }, title);
              occurrences = weekendOccurrences(allOccurrences, weekend);
            }
          }
        }
      }
      if (soldOut) {
        section = "sold-out";
        counts.soldOut++;
      }
    }
    // A run of performances whose own pages date it into another weekend is multi-weekend (assembly 7: bmoreart's
    // listings gave no end, so placing them could not see the run), through its last date.
    let through = placement.through;
    const days = allOccurrences.map((o) => o.start.slice(0, 10)).sort();
    const lastSunday = shiftDays(weekend.fri, -5);
    const nextFriday = shiftDays(weekend.fri, 7);
    if (section === "one-weekend" && members.some((m) => m.listing.occurs === "performances") && days.length > 0 && (days[0]! <= lastSunday || days.at(-1)! >= nextFriday)) {
      section = "multi-weekend";
      through = days.at(-1)! > weekend.sun ? days.at(-1)! : weekend.sun;
      counts.runsFromOccurrences++;
    }
    // A stated single day trumps a structured span (the manager's ruling d5003cb: BmoreArt's candle-making workshop
    // carried its series' end, Nov 15, while its page states "November 8, 2026, 3-6pm"): one start this weekend, its
    // date stated with a time range, and no date of its own reaching another weekend make it one-weekend, ending that
    // day; the span is the series', kept for the blurb.
    let seriesThrough: string | undefined;
    const weekendDaysOf = [...new Set(starts.map((s) => s.slice(0, 10)))];
    const otherWeekend = days.length > 0 && (days[0]! <= lastSunday || days.at(-1)! >= nextFriday);
    if (section === "multi-weekend" && weekendDaysOf.length === 1 && !otherWeekend) {
      const endsAt = statedDayRange([...members.map((m) => m.listing.sourceText), ...details.map((d) => d.fullText), ...(primary ? [primary.fullText] : [])], weekendDaysOf[0]!);
      if (endsAt) {
        section = "one-weekend";
        seriesThrough = through;
        through = undefined;
        end = `${weekendDaysOf[0]}T${endsAt}`;
        counts.spansCutToStatedDay++;
      }
    }
    // The owner's section for it, standing (plan 589b9a4, item 7): not one of the binding rules.
    const placedAlways = preferences.find((p) => p.rule === "section" && sectionOf(p) !== null && matches(p, { ...facts, hosts: [...facts.hosts, ...[primaryUrl].map(hostOf).filter((h): h is string => h !== null)] }));
    if (placedAlways) {
      section = sectionOf(placedAlways)!;
      if (section === "multi-weekend") through ??= weekend.sun;
      counts.preferencesSection++;
      applied.push(placedAlways.id);
    }
    // The label and the order from the occurrences open to a 2:30 p.m. Friday arrival; the listings' dates otherwise.
    const open = occurrences.filter((o) => fridayOpen(o.start, o.end, weekend));
    if (open.length > 0 && section !== "sold-out") {
      // A day its page gives without a time takes the times its listings give that day (1da27e5: OnlyFangs read "Fri", its listing 7 p.m.).
      const listed = members.flatMap((m) => [m.listing.start, ...(m.listing.weekendStarts ?? [])]).filter((s) => s.includes("T"));
      const timed = (o: Occurrence) => (o.start.includes("T") ? [o.start] : listed.filter((s) => s.slice(0, 10) === o.start));
      // A day its page leaves out keeps the times its listings give it (run 31's BROS card: BmoreArt's page gave Fri and
      // Sun, Balt Show Place listed Sat 7p too).
      const paged = new Set(open.map((o) => o.start.slice(0, 10)));
      const unpaged = starts.filter((s) => s.includes("T") && !paged.has(s.slice(0, 10)));
      starts = [...new Set([...open.flatMap((o) => (timed(o).length > 0 ? timed(o) : [o.start])), ...unpaged])].sort();
      start = clockedStarts(starts)[0]!;
      end = section === "one-weekend" ? (open.find((o) => o.start === start)?.end ?? undefined) : undefined;
      counts.labelsFromOccurrences++;
    }
    // 2e. Every card has a start time (4f4eba7, the owner's definition), and every start it prints has a clock
    // (820a2ca): a day of its weekend with no clock is asked of a grounded search, its times kept only where a cited
    // page states them; a day still without one is dropped, and with no day left that has one, it is left out.
    let startEvidence: IssueHappening["startEvidence"] | undefined;
    const clocked = starts.filter((s) => s.includes("T"));
    const clockedDays = new Set(clocked.map((s) => s.slice(0, 10)));
    const untimedDays = [...new Set(starts.filter((s) => !s.includes("T")).map((s) => s.slice(0, 10)))].filter((d) => weekendDays.includes(d) && !clockedDays.has(d));
    // A run's untimed performances are never among its starts (placeHappening keeps clocked ones), so with no day at all it asks the weekend.
    const askDays = clocked.length === 0 && untimedDays.length === 0 ? weekendDays : untimedDays;
    if (askDays.length > 0) {
      const hours = members.some((m) => m.listing.occurs === "hours");
      const found = await groundedStarts(deps, counts, title, venue, address ?? null, askDays, hours, weekend.fri);
      const fridayOpenOnes = found.filter((f) => fridayOpen(f.start, null, weekend));
      // The owner's include keeps one over by the Friday arrival at the times found.
      const open = fridayOpenOnes.length === 0 && found.length > 0 && (overrode === "early-friday" || included("early-friday")) ? found : fridayOpenOnes;
      if (clocked.length === 0 && found.length > 0 && open.length === 0) {
        leaveOut("early-friday");
        counts.excludedEarlyFriday++;
        continue;
      }
      if (open.length > 0) {
        startEvidence = open[0]!.evidence;
        counts.timesGrounded++;
      }
      starts = [...new Set([...clocked, ...open.map((f) => f.start)])].sort();
    } else starts = clocked;
    if (starts.length === 0) {
      leaveOut("no-start-time");
      counts.excludedNoTime++;
      continue;
    }
    if (start !== starts[0]) {
      start = starts[0]!;
      end = undefined;
    }
    const secondaries = members
      .map((m) => ({ source: m.source.id, url: curatorUrl(m) }))
      .filter((s): s is { source: string; url: string } => s.url !== null)
      // A curator's listing is never its main link (f77a7c1), so it stays among them.
      .filter((s, i, all) => s.url !== (curatorListing ? null : primaryUrl) && all.findIndex((t) => t.url === s.url) === i);

    // 4. The blurb, from the primary's, the detail page's and the curators' texts.
    const texts = [...(primary ? [primary.text] : []), ...details.filter((d) => !primary || samePage(d.url) !== samePage(primary.url)).map((d) => d.text), ...members.map((m) => m.listing.sourceText)].filter(Boolean);
    // A source whose words are never a description's (a5c0cfd): its listing text kept from the blurb and the writer.
    // With nothing else, the blurb is still asked of every text for its people and its place, and its line is the plain one.
    const withheld = members.filter((m) => m.source.words === "never").map((m) => m.listing.sourceText).filter(Boolean);
    const writerTexts = texts.filter((text) => !withheld.includes(text));
    if (withheld.length > 0) counts.wordsWithheld++;
    let blurb = "";
    let problem: string | null = null;
    let placeName: string | null = null;
    let statedAddress: string | null = null;
    let people: string[] | null = null;
    const where = [
      // An event at an exhibition already open (2a): the card is the event's, the exhibition named in it.
      atEvent ? `This card is for one event at the exhibition ${atEvent.exhibition}: ${atEvent.name}. Write about that event, naming the exhibition; not the exhibition's opening hours.` : "",
      venue ? `Venue as listed: ${venue}` : "",
      address ? `Address as listed: ${address}` : "",
      seriesThrough ? `This card is one session of a series that runs through ${seriesThrough}: write about this session.` : "",
      ...[...(primary?.events ?? []), ...(detail?.events ?? [])].filter((e) => e.venue || e.address).slice(0, 2).map((e) => `Its page declares the place: ${[e.venue, e.address].filter(Boolean).join(", ")}`),
    ].filter(Boolean).join("\n");
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const answer = (await deps.ask({ ...blurbPrompt(cardTitle, writerTexts.length > 0 ? writerTexts : texts, problem, where), schema: BLURB_SCHEMA, stage: "blurb", happening: keyBase })) as { blurb?: unknown; place?: unknown } | null;
        if (!placeName && typeof answer?.place === "string" && answer.place.trim() && answer.place.length <= 160) placeName = answer.place.replace(/\s+/g, " ").trim();
        const given = (answer as { address?: unknown } | null)?.address;
        if (!statedAddress && typeof given === "string" && given.trim() && given.length <= 200) statedAddress = given.replace(/\s+/g, " ").trim();
        const named = (answer as { people?: unknown } | null)?.people;
        if (people === null && Array.isArray(named)) people = heldPeople(named, [venue, placeName]);
        const candidate = typeof answer?.blurb === "string" ? answer.blurb.replace(/\s+/g, " ").trim() : "";
        problem = blurbProblem(candidate);
        if (problem) continue;
        // A stock opening or a price is asked about once more, the first kept if the second is no better.
        blurb ||= candidate;
        problem = stockOpening(candidate) ?? priceProblem(candidate, texts);
        if (!problem) {
          blurb = candidate;
          break;
        }
      } catch {
        break;
      }
    }
    if (withheld.length > 0 && writerTexts.length === 0) blurb = plainLine(cardTitle, placeName ?? venue);

    // 4c. The place: the composed name, else the venue as written; its Maps link and the city test when looked up.
    // The street address is the listing's, else the one its page declares, else the one the model read on its own
    // page, kept only when that page's text holds its house number and street (the manager's ruling on run 44).
    if (!address && statedAddress && primary && statedOn(statedAddress, primary.fullText)) {
      address = withLocality(statedAddress, primary.fullText);
      counts.addressesFromPage++;
    }
    placeName ??= venue ?? streetOf(address ?? null);
    // Goal 1, a mappable place in the city (a73f502): with neither a place's name nor an address there is nothing to
    // map, so it is left out; only a lookup that errors keeps one, its place marked unchecked (inCity null).
    // A card left out for its place keeps its registry row, as one standing or an exhibition does (the manager's ruling
    // on run 48: Measure for Measure, the serpent under't and Black Brilliance lost theirs flipping out of the issue).
    const recordLeftOut = (placeId: number | null) => {
      const at = record(members, title, section === "multi-weekend" ? "multi-weekend" : "one-weekend", primaryUrl ?? offSite, primaryFrom === "own" || primaryFrom === "platform" ? [primaryUrl!] : [], { ticket_url: null, youtube_url: null, place_id: placeId }, joined);
      excludedRun.set(excluded.at(-1)!, at);
      linkFromAt.set(at, primaryFrom);
    };
    if (!placeName) {
      leaveOut("unplaced", "no place or address given");
      recordLeftOut(null);
      counts.unplaced++;
      continue;
    }
    let place: IssueHappening["place"] | undefined;
    let coords: Coords | null = null;
    // The places row it was placed by, for its registry record (plan 590567b).
    let placeId: number | null = null;
    let venueWebsite: string | null = null;
    let googlePlace: string | null = null;
    // A place said only on asking ("DM artists for address", TBA): never looked up, its words shown as given, no map.
    const instructed = instructionAddress(venue) || instructionAddress(address);
    if (instructed) counts.placeInstructions++;
    if (placeName) {
      let found: PlaceLookup | null = null;
      if (deps.place && !instructed) {
        counts.placeLookups++;
        try {
          found = await deps.place(placeName, address ?? null);
        } catch (error) {
          counts.placeLookupsFailed++;
          counts.placeLookupFailure ||= (error instanceof Error ? error.message : String(error)).slice(0, 200);
        }
      }
      // No match for its composed name and no address (run 40's "Main space at Red Giant"): the venue as listed, asked once.
      if (deps.place && found && found.state !== "placed" && !address && venue && venueKey(venue) !== venueKey(placeName)) {
        counts.placeLookups++;
        try {
          const byVenue = await deps.place(venue, null);
          if (byVenue?.state === "placed") {
            found = byVenue;
            placeName = venue;
            counts.placesByVenue++;
          }
        } catch (error) {
          counts.placeLookupsFailed++;
          counts.placeLookupFailure ||= (error instanceof Error ? error.message : String(error)).slice(0, 200);
        }
      }
      // Another business's, by its name alone (run 56: SPILT on a Baltimore street as Simply Sip Tea): no place of it.
      if (found?.state === "placed" && !address && anotherBusiness(placeName, found, primaryUrl ?? null)) {
        found = { ...found, state: "unplaced" };
        counts.placesOtherBusiness++;
      }
      if (found?.disagreed !== undefined) counts.placesDisagreed++;
      if (found?.county === "boundary") counts.cityByBoundary++;
      placeCounted(found);
      if (found && found.state !== "placed" && !included("unplaced")) {
        leaveOut("unplaced", undefined, { url: primaryUrl, place: { name: placeName, address: address ?? null, mapsUrl: null } });
        recordLeftOut(null);
        counts.unplaced++;
        continue;
      }
      if (found && found.state === "placed" && !found.inCity && !included("outside-city")) {
        // Placed by the address its curator's page states: said so, its town and state (the manager's ruling, 6a7c4df).
        const [, town, state] = pageAddress && address === pageAddress ? (pageAddress.split(", ") as [string, string, string]) : [];
        leaveOut("outside-city", town && state ? `its own page places it outside the city (${town}, ${state.split(" ")[0]})` : undefined, { url: primaryUrl, place: { name: placeName, address: found.formatted_address ?? address ?? null, mapsUrl: found.maps_url ?? null } });
        recordLeftOut(found.id ?? null);
        counts.outsideCity++;
        continue;
      }
      if (found?.state === "placed" && found.maps_url) counts.placesFound++;
      placeId = found?.state === "placed" ? (found.id ?? null) : null;
      googlePlace = found?.state === "placed" ? (found.google_place_id ?? null) : null;
      // `label`: the card's place text, as the doc reads it (0860600).
      // One included unplaced has its name alone, and no city test (plan f4b87b1).
      const placed = found?.state === "placed" ? found : null;
      venueWebsite = placed?.website ?? null;
      place = { name: placeName, label: placeName, address: placed?.formatted_address ?? address ?? null, mapsUrl: placed?.maps_url ?? null, inCity: placed ? placed.inCity : null };
      coords = coordsOf(placed);
    }

    // 4d. The trailer: its own page's video (played in its frames, or linked; plan d14be3c), else a curator's own
    // YouTube link, else a channel's videos or a search, kept on the happening itself or a shared person.
    let trailer: Trailer | null = null;
    let trailerRest: (() => Promise<TrailerFound>) | null = null;
    const ownVideo = primary ? [...primary.videos, ...primary.links.map((l) => l.url)].map(youtubeVideoUrl).find((url): url is string => url !== null) : undefined;
    const curatorVideo = [...links, ...(detail?.links.map((l) => l.url) ?? [])].map(youtubeVideoUrl).find((url): url is string => url !== null);
    if (ownVideo) {
      trailer = { url: ownVideo, title: null, channel: null, views: null, human: null, from: "own-page" };
      counts.trailersFromOwnPage++;
    } else if (curatorVideo) {
      trailer = { url: curatorVideo, title: null, channel: null, views: null, human: null, from: "curator" };
      counts.trailersFromCurator++;
    } else if (people && people.length > 0 && counts.trailerSearches < MAX_TRAILER_SEARCHES) {
      if (paced) counts.trailerSearchesPaced++;
      else {
        const acts = people;
        // One YouTube page read on anon: its videos, or null when no read more is made for this happening (paced,
        // stopped, or the run's pages spent).
        const look = async (url: string, channel: boolean): Promise<{ videos: Video[]; read: boolean; links: { url: string; text: string }[] } | null> => {
          if (paced || counts.trailerSearches >= MAX_TRAILER_SEARCHES) return null;
          const got = await readPage(url, false);
          if (got.kind === "paced") counts.trailerSearchesPaced++;
          if (got.kind === "paced" || got.kind === "stopped") return null;
          counts.trailerSearches++;
          if (channel) counts.trailerChannelReads++;
          const results = got.kind === "read" ? (channel ? channelVideos(got.page) : videoResults(got.page)) : { videos: [], untitled: 0 };
          counts.trailerVideosUntitled += results.untitled;
          // Every search page kept, with what was read off it (plan d14be3c), so any card's trailer can be read back.
          if (got.kind === "read") {
            try {
              deps.files.writeSearch(weekend.fri, searchName(deps, "youtube", counts.trailerSearches), { title, people: acts, url, page: { title: got.page.title, text: got.page.text, links: got.page.links }, videos: results.videos });
            } catch {
              // A record, never a reason to fail the issue.
            }
          }
          counts.trailerVideos += results.videos.length;
          return { videos: results.videos, read: got.kind === "read", links: got.kind === "read" ? got.page.links : [] };
        };
        const judge = async (videos: readonly Video[]): Promise<Trailer | null> => {
          if (videos.length === 0) return null;
          counts.trailerCalls++;
          try {
            return pickTrailer(await deps.ask({ ...trailerPrompt(title, acts, videos), schema: TRAILER_SCHEMA, stage: "trailer", happening: keyBase }), videos, acts, title);
          } catch {
            counts.trailerCallsFailed++;
            return null;
          }
        };
        // fa47d4e (2), 300e352's low card: a channel the listing or its own page links is that act's videos, taken when
        // they name an act. The page's own link is the best evidence a card has, so it is the card's first step and the
        // cap never cuts it (plan e5d9392); its acts' page is then its follow-up.
        const channel = channelsOn([...links.map((url) => ({ url })), ...(detail?.links ?? []), ...(primary?.links ?? [])])[0];
        // The owner's method (plans a5c0cfd (d), 260e341, 90790e5): the acts' page, judged when it names an act, never
        // naming the card's venue or place; what follows it once every card has had its first step.
        const search = () => trailerFirst(acts, look, judge, { read: channel ? [channel] : [], title, venue: [venue, placeName] });
        if (channel) {
          const onChannel = await look(channel, true);
          trailer = onChannel && namesAnAct(onChannel.videos, acts) ? await judge(onChannel.videos) : null;
          if (trailer) counts.trailersByChannel++;
          else if (onChannel !== null) {
            trailerRest = async (): Promise<TrailerFound> => {
              const first = await search();
              if (first.trailer) return { trailer: first.trailer, byAct: false, byChannel: false };
              return first.rest ? first.rest() : { trailer: null, byAct: false, byChannel: false };
            };
          }
        } else {
          const first = await search();
          trailer = first.trailer;
          if (!trailer && first.rest) trailerRest = first.rest;
        }
        if (trailer) counts.trailersFound++;
      }
    }

    // Never a curator's listing as its main link (the manager's ruling on the Save Your Soul card, f77a7c1: row 1 led
    // with baltshowplace.tumblr.com): with no page of its own, its venue's site from the Places hit, else none.
    const venueSite = curatorListing && venueWebsite && !onDomains(venueWebsite, secondary) && !onUgcHost(venueWebsite) && !barred(venueWebsite) ? venueWebsite : null;
    const shownUrl = curatorListing ? venueSite : primaryUrl;
    const shownFrom: IssueHappening["primaryFrom"] = curatorListing ? (venueSite ? "venue-site" : undefined) : primaryFrom;
    if (curatorListing) counts[venueSite ? "mainLinksFromVenueSite" : "mainLinksNone"]++;
    happenings.push({
      title: cardTitle,
      ...(marked ? { recurs: marked } : {}),
      start,
      ...(end ? { end } : {}),
      dayLabel: section === "multi-weekend" ? runLabel(starts, through!) : dayLabel(starts),
      starts: weekendStarts(starts, weekend),
      ...(section === "multi-weekend" ? { through: through! } : {}),
      ...(seriesThrough ? { seriesThrough } : {}),
      ...(companion ? { ticketUrl: companion } : {}),
      ...(trailer ? { trailer } : {}),
      ...(soldOut ? { soldOut } : {}),
      ...(soldOutSome ? { soldOutSome } : {}),
      venue,
      ...(address ? { address } : {}),
      // The place link, when the lookup found one; the search otherwise.
      mapUrl: instructed ? null : (place?.mapsUrl ?? mapUrlFor(venue, address)),
      ...(place ? { place } : {}),
      ...(coords ? { coords } : {}),
      primaryUrl: shownUrl,
      ...(shownFrom ? { primaryFrom: shownFrom } : {}),
      ...(startEvidence ? { startEvidence } : {}),
      ...(overrode ? { overrode } : {}),
      ...(applied.length > 0 ? { preferences: [...new Set(applied)] } : {}),
      row1: rowOne(shownUrl, companion, mapLabel(place ?? null, address ?? null, venue), instructed ? null : (place?.mapsUrl ?? mapUrlFor(venue, address)), trailer),
      secondary: secondaries,
      ...(curatorPages.length ? { curatorPages } : {}),
      blurb,
      sources: groupSources,
      // Its card's foot, as the doc reads it (0860600).
      icons: groupSources.map((id) => ({ source: id, questionable: (sources.find((s) => s.id === id)?.curated ?? "yes") !== "yes" })),
      section,
    });
    startsOf.push([...starts]);
    rankedOf.push(ranked);
    wholeOf.push(leading.length === 1 && members.length > 1);
    listedOf.push(listedLines(members, weekend));
    organisersOf.push([...new Set(members.filter((m) => m.source.lists === "own").map((m) => m.source.label))]);
    groupAt.push(group);
    peopleOf.push(people ?? []);
    placeIdOf.push(placeId);
    websiteOf.push(venueWebsite && !onUgcHost(venueWebsite) && !barred(venueWebsite) ? venueWebsite : null);
    instructedOf.push(instructed);
    learnMoreOf.push(learnMore);
    googlePlaceOf.push(googlePlace);
    if (section === "multi-weekend") counts.multiWeekend++;
    if (trailerRest) {
      const rowArgs = [shownUrl, companion, mapLabel(place ?? null, address ?? null, venue), instructed ? null : (place?.mapsUrl ?? mapUrlFor(venue, address))] as const;
      trailerFollowUps.push({ at: happenings.length - 1, run: trailerRest, row: (found) => rowOne(...rowArgs, found) });
    }
    happeningRun.push(record(
      members,
      cardTitle,
      section === "multi-weekend" ? "multi-weekend" : "one-weekend",
      shownUrl,
      [...(primaryFrom === "own" || primaryFrom === "platform" ? [primaryUrl!] : []), ...(companion ? [companion] : [])],
      { ticket_url: companion, youtube_url: trailer?.url ?? null, place_id: placeId },
      soldOut ? `sold out: ${soldOut.words}` : joined,
    ));
    // fba954c: 84 of run 11's 90 drawings had no picture to choose from. Before a drawing, in order, each only while
    // the card still has none: its sponsor's site's own picture (one read, its link); its own or detail page's
    // (already read); for a text-only listing, its own page found by a cited grounded search (one call, one read).
    const sponsorPage = primaryFrom === "sponsor-site" ? primaryUrl : null;
    const ogCandidate = (src: string, from: Candidate["from"], source: string, profile: string): Candidate => ({ image: { n: 0, src, alt: "", width: 0, height: 0 }, from, source, profile });
    const textOnly = !primary && !detail && own.length === 0 && platform.length === 0 && !sponsorSite && !unreadPlatform;
    // This happening's index, for what its gathering finds later.
    const at = happenings.length - 1;
    const words = members.map((m) => m.listing.sourceText).filter(Boolean).join(" ");
    if (textOnly && (deps.describe || deps.search)) searchesOf.set(at, { ownpage: ownPagePrompt(title, venue, address ?? null, weekend, start, words), performer: people && people.length > 0 ? performerPrompt(people[0]!, title, venue, start) : null });
    const gather: Gathering[] = [
      ...(sponsorPage
        ? [{
            count: "picturesGatheredSponsor" as const,
            run: async (): Promise<Candidate[]> => {
              // Its picture on the list read at 2a' (no further read); the site's og:image (run 38's Ottobar: its
              // "since 1997" logo, which every page of it gives) never.
              return (sponsorList?.pictures ?? []).map((src) => ogCandidate(src, "primary", "sponsor", readProfile));
            },
          }]
        : []),
      ...(primary?.og || detail?.og
        ? [{
            count: "picturesGatheredPage" as const,
            run: async (): Promise<Candidate[]> => [
              ...(primary?.og ? [ogCandidate(primary.og, "primary", "primary", readProfile)] : []),
              ...(detail?.og ? [ogCandidate(detail.og, "secondary", detail.source.id, detail.source.profile)] : []),
            ],
          }]
        : []),
      ...(textOnly && (deps.describe || deps.search)
        ? [{
            count: "picturesGatheredSearch" as const,
            run: async (): Promise<Candidate[]> => {
              // None once its row's own page is its main link.
              if (paced || rowOver.has(at)) return [];
              ownPageAt.set(at, null);
              const found = await ownPageBySearch(deps, counts, readPage, title, venue, address ?? null, weekend, secondary, start, words, true, people ?? []);
              if (!found) return [];
              if ("scheduled" in found) {
                scheduledAt.set(at, found.scheduled);
                return [];
              }
              if ("block" in found) {
                listBlockAt.set(at, found.block);
                return [];
              }
              ownPageAt.set(at, found.url);
              ownReadAt.set(at, found.got);
              return pagePictures(found.got, "search", readProfile);
            },
          }]
        : []),
      // Run 19: the headliner's own page, its picture for sharing, before the trailer's still and any drawing.
      ...(people && people.length > 0 && (deps.describe || deps.search)
        ? [{
            count: "picturesFromPerformer" as const,
            run: async (): Promise<Candidate[]> => {
              if (paced) return [];
              const performer = people![0]!;
              const found = await pageBySearch(deps, counts, readPage, { name: "performer", prompt: performerPrompt(performer, title, venue, start), gate: (page) => performerPageRead(page, performer), oneEvent: false, counts: PERFORMER_COUNTS }, title, weekend, secondary, true);
              if (!found || !("got" in found)) return [];
              const { got } = found;
              if (got.page.ogImage) return [ogCandidate(got.page.ogImage, "primary", "performer", readProfile)];
              // No picture for sharing: its own pictures, through the usual filters, choice, look and check; the bytes its tab kept.
              const loaded = (image: TgifImage) => got.pictures.find((p) => p.n === image.n && p.url === image.src);
              return got.page.images.map((image): Candidate => {
                const picture = loaded(image);
                return { image, from: "primary", source: "performer", profile: readProfile, ...(picture ? { loaded: { bytes: Buffer.from(picture.base64, "base64"), contentType: picture.contentType } } : {}) };
              });
            },
          }]
        : []),
      // Run 17: most drawn cards are a performer's gig from a text-only listing, whose confident trailer is the
      // performer's own video: its thumbnail, the largest there is, a candidate like any other (the look, the check).
      ...(trailer && youTubeId(trailer.url)
        ? [{
            count: "picturesFromTrailer" as const,
            run: async (): Promise<Candidate[]> => {
              const id = youTubeId(trailer!.url)!;
              const profile = deps.registry.profile(readProfile);
              if (!profile) return [];
              for (const size of ["maxresdefault", "hqdefault"]) {
                const src = `https://i.ytimg.com/vi/${id}/${size}.jpg`;
                const got = await fetchAsset(deps.registry, profile, src).catch(() => null);
                if (got && got.kind === "asset" && /^image\//i.test(got.contentType)) return [{ image: { n: 0, src, alt: "", width: 0, height: 0 }, from: "primary", source: "trailer", profile: readProfile, loaded: { bytes: got.body, contentType: got.contentType } }];
              }
              return [];
            },
          }]
        : []),
    ];
    pictures.push({
      gather,
      texts,
      where,
      sponsorHosts,
      venueHosts: venueHostsOf.get(group) ?? [],
      fallback,
      // Its own page's words first, when it has one (plan 80b1c83), and its ticket page's: what states its start and place.
      own: primary !== null,
      ticketText: ticketPage?.text ?? null,
      withheld,
      // The owner's crop for pictures of its own page, its tickets' or a curator's (plan 589b9a4, item 7).
      preferredCrop: (picture) => {
        const of: Facts = { ...facts, hosts: picture.source === "primary" ? [hostOf(primaryUrl)].filter((h): h is string => h !== null) : picture.source === "tickets" ? [hostOf(companion)].filter((h): h is string => h !== null) : [], curators: picture.source === "primary" || picture.source === "tickets" ? [] : [picture.source] };
        const p = preferences.find((p) => p.rule === "crop" && cropOf(p) !== null && matches(p, of));
        return p ? { crop: cropOf(p)!, id: p.id } : null;
      },
      // Every link found for it: all a prompt edit may put on its card (plan 9e332f5).
      links: [
        ...new Set(
          [primaryUrl, companion, trailer?.url, ...secondaries.map((s) => s.url), ...everyLink, ...(detail?.links.map((l) => l.url) ?? []), ...(primary?.links.map((l) => l.url) ?? [])].filter(
            (url): url is string => typeof url === "string" && /^https?:\/\//i.test(url),
          ),
        ),
      ].slice(0, MATERIAL_LINKS),
      // Every section's card has its picture (0860600, the owner's eighth answer).
      candidates: [
        ...(primary?.images ?? []).map((image): Candidate => {
          const loaded = primary!.pictures.find((picture) => picture.n === image.n && picture.url === image.src);
          return { image, from: "primary", source: "primary", profile: readProfile, ...(loaded ? { loaded: { bytes: Buffer.from(loaded.base64, "base64"), contentType: loaded.contentType } } : {}) };
        }),
        // The curator's detail page's own, as its tab loaded them.
        ...(detail?.images ?? []).map((image): Candidate => {
          const loaded = detail!.pictures.find((picture) => picture.n === image.n && picture.url === image.src);
          return { image, from: "secondary", source: detail!.source.id, profile: detail!.source.profile, ...(loaded ? { loaded: { bytes: Buffer.from(loaded.base64, "base64"), contentType: loaded.contentType } } : {}) };
        }),
        ...members.flatMap((m) =>
          m.listing.images.map((image): Candidate => {
            const loaded = deps.files.readPicture(weekend.fri, m.source.id, image.n, image.src);
            return { image, from: "secondary", source: m.source.id, profile: m.source.profile, ...(loaded ? { loaded } : {}) };
          }),
        ),
        // Its ticket page's, last: the sponsor's graphic sought along the whole way.
        ...(ticketPage?.images ?? []).map((image): Candidate => {
          const loaded = ticketPage!.pictures.find((picture) => picture.n === image.n && picture.url === image.src);
          return { image, from: "secondary", source: "tickets", profile: readProfile, ...(loaded ? { loaded: { bytes: Buffer.from(loaded.base64, "base64"), contentType: loaded.contentType } } : {}) };
        }),
      ],
    });
  }

  // Plan 90790e5 (run 58: 160 searches spent by 82 cards' follow-ups, 30 cards never searched): every card's first
  // search was made in the loop; the rest now, in card order, until the cap, so the cap cuts a follow-up and never a
  // first search. A card a follow-up finds a video for has its trailer, row 1 and registry row's link patched, before
  // anything after this reads them.
  counts.trailerFollowUpsKept = trailerFollowUps.length;
  for (const followUp of trailerFollowUps) {
    if (paced || counts.trailerSearches >= MAX_TRAILER_SEARCHES) break;
    counts.trailerFollowUpsRun++;
    const found = await followUp.run();
    if (!found.trailer) continue;
    const card = happenings[followUp.at]!;
    card.trailer = found.trailer;
    card.row1 = followUp.row(found.trailer);
    const entry = runSet[happeningRun[followUp.at]!];
    if (entry) entry.row = { ...entry.row, youtube_url: found.trailer.url };
    counts.trailersFound++;
    if (found.byChannel) counts.trailersByChannel++;
    else if (found.byAct) counts.trailersByActSearch++;
  }

  // One-weekend by start, then the runs by their last day; then given their ids.
  const rank = (h: (typeof happenings)[number]) => (h.section === "one-weekend" ? 0 : h.section === "multi-weekend" ? 1 : 2);
  const order = happenings
    .map((_, i) => i)
    .sort((a, b) => {
      const [x, y] = [happenings[a]!, happenings[b]!];
      return rank(x) - rank(y) || (x.through ?? "").localeCompare(y.through ?? "") || x.start.localeCompare(y.start) || x.title.localeCompare(y.title);
    });
  const ids = happeningIds(order.map((i) => happenings[i]!));
  const out: IssueHappening[] = [];
  const outRun: number[] = [];
  const materials: Record<string, CardMaterial> = {};
  const triedOf = new Map<string, string[]>();
  // Each card's printed picture among its candidates, when it is one: never shown to its check as another.
  const printedOf = new Map<string, number>();
  const outFrom: number[] = [];
  const peopleById = new Map<string, readonly string[]>();
  // Each poster's words as made (plan 90d8eab): made again when the check changes them (its time, its place).
  const posteredWith = new Map<string, string>();
  // Each card's listing texts from a source whose words are never a description's (a5c0cfd), by its id.
  const withheldOf = new Map<string, ReadonlySet<string>>();
  // The next cards' searches, started while this one composes (the manager's card on run 54): only a text-only card
  // with no picture to choose from, whose gathering asks its own page's search first and is then sure to make it,
  // unless its row's own page is read first; its headliner's after it only when that search found none (NONE, or no answer), so
  // the gathering is sure to go on to it. The same calls, answers and records as made in turn; the runner queues them.
  const lookAhead = (from: number) => {
    for (const j of order.slice(from, from + SEARCH_AHEAD)) {
      const calls = searchesOf.get(j);
      if (!calls || paced || pictures[j]!.candidates.length > 0) continue;
      if (rowOwnPage(happeningRun[j]!, happenings[j]!.primaryUrl)) continue;
      const own = searchAhead(deps, counts, calls.ownpage, "ownpage");
      if (calls.performer) {
        const performer = calls.performer;
        void own.then((answer) => {
          if (!paced && (!answer || /^\s*NONE\b/i.test(answer.text))) searchAhead(deps, counts, performer, "performer");
        });
      }
    }
  };
  for (const [k, i] of order.entries()) {
    say("compose", k, order.length);
    lookAhead(k + 1);
    const id = ids[k]!;
    // Its registry row's own page, before any other locator (the manager's card on run 54: eleven cards whose own pages
    // run 53's hunt found came out of run 54 on their venue's or sponsor's site, their rows knowing better): read once,
    // with its pictures, through the own-page gate; taken, its main link ("own"), its words its own (a ticket page's
    // its ticket words), its pictures the first candidates. Refused, the other locators look as before.
    const rowPage = withoutOwnPage(happenings[i]!) && !paced ? rowOwnPage(happeningRun[i]!, happenings[i]!.primaryUrl) : null;
    if (rowPage) {
      const h = happenings[i]!;
      const got = await readPage(rowPage, true);
      counts.rowPageReads++;
      const why = got.kind === "read" ? ownPageRead(got.page, h.title, weekend, rowPage, peopleOf[i] ?? []) : "unread";
      if (got.kind !== "read" || why !== null) counts.rowPagesRefused = tallied(counts.rowPagesRefused, why ?? "unread");
      else {
        const p = pictures[i]!;
        rowOver.set(i, { primaryUrl: h.primaryUrl, primaryFrom: h.primaryFrom, row1: h.row1 });
        h.primaryUrl = rowPage;
        h.primaryFrom = "own";
        h.row1 = rowOne(rowPage, h.ticketUrl ?? null, mapLabel(h.place ?? null, h.address ?? null, h.venue), h.place?.mapsUrl ?? h.mapUrl, h.trailer ?? null);
        const words = cleanText(got.page.text).slice(0, CITED_WORDS);
        if (onTicketHost(rowPage)) p.ticketText ??= words;
        else {
          p.texts = [words, ...p.texts];
          p.own = true;
        }
        p.candidates = [...pagePictures(got, "row", readProfile), ...p.candidates];
        const entry = runSet[happeningRun[i]!];
        if (entry) entry.row = { ...entry.row, primary_url: withoutTracking(rowPage), sponsor_host: registrableOf(rowPage) ?? "" };
        counts.ownFromRow++;
      }
    }
    // 3. The picture, chosen by the model from what it is shown.
    const tried: string[] = [];
    triedOf.set(id, tried);
    const words = posterWords(happenings[i]!, peopleOf[i]!, pictures[i]!.texts);
    let { image: chosen, candidates, preferences: cropped, printed, pictureText, log: pictureLog } = await choosePicture(deps, fetchAsset, weekend.fri, id, happenings[i]!.title, happenings[i]!.blurb, pictures[i]!.candidates, counts, pictures[i]!.preferredCrop, notesFor(notes, "image"), pictures[i]!.gather, tried, true, words);
    if (chosen?.source === "poster") posteredWith.set(id, JSON.stringify(words));
    if (printed !== undefined) printedOf.set(id, printed);
    // 4. The description, against the page its picture leaves (c7e5d83), the picture shown and a search allowed.
    // The description's notes, and up to three of the owner's recent corrections of this sponsor's, else any (item 9).
    const sponsor = registrableOf(happenings[i]!.primaryUrl ?? "") ?? undefined;
    let pairs: BmoretgifEdit[] = [];
    try {
      const bySponsor = sponsor ? (store?.bmoretgifEditPairs({ sponsorHost: sponsor, kind: "prompt", limit: EXAMPLES }) ?? []) : [];
      pairs = examplesFrom(bySponsor).length > 0 ? bySponsor : (store?.bmoretgifEditPairs({ kind: "prompt", limit: EXAMPLES }) ?? []);
    } catch {
      // No examples.
    }
    const guidance = guidanceLines(notesFor(notes, "description"), examplesFrom(pairs));
    // A source's words never a description's (a5c0cfd): the writer is given every text but its listing's.
    const unsaid = new Set(pictures[i]!.withheld);
    withheldOf.set(id, unsaid);
    // Its ticket page's words too (the owner's run-57 feedback, 1bcf553 (j): Lenore Raphael's instantseats page, its
    // main link, gave its biography to the check alone): every text found for it, but those no description's.
    const writer = (list: readonly string[], ticket: string | null = null) => [...list.filter((text) => !unsaid.has(text)), ...(ticket ? [ticket] : [])];
    const bare = (list: readonly string[], ticket: string | null = null) => unsaid.size > 0 && writer(list, ticket).length === 0;
    let described = await describeForCard(deps, counts, happenings[i]!.title, writer(pictures[i]!.texts, pictures[i]!.ticketText), pictures[i]!.where, chosen, happenings[i]!.blurb, guidance, deps.pictures !== "later", null, bare(pictures[i]!.texts, pictures[i]!.ticketText));
    // The manager's ruling on run 38's Peace Vigil: a card with no page of its own whose description a search wrote has
    // the pages that search cited on an organiser's or venue's own site read through the own-page gate, two at most;
    // one that names it and a day of this weekend is its own page, its words the material, the description asked again.
    // A thin card (a calendar's title and no more) gets no search prose without that read: its curator's words stand.
    let texts = pictures[i]!.texts;
    let own = pictures[i]!.own === true;
    let ticketText = pictures[i]!.ticketText;
    const describedFrom = texts;
    const describedTicket = ticketText;
    const pagesFirst: Candidate[] = [];
    const pagesLast: Candidate[] = [];
    // Its own page found by its picture's search: its words its own page's (a ticket page's its ticket text), so its
    // stated time trumps a curator's (36ba15a: Nai.nuh / Remy Pierre's Eventbrite page, its 44-character listing line alone).
    const searchedRead = ownReadAt.get(i);
    const searchedUrl = ownPageAt.get(i);
    if (searchedRead && !own && searchedUrl) {
      const words = cleanText(searchedRead.page.text).slice(0, CITED_WORDS);
      if (onTicketHost(searchedUrl)) ticketText ??= words;
      else {
        texts = [words, ...texts];
        own = true;
      }
      counts.primaryReadsFromSearch++;
      // Its main link too, as a cited page's is, when it had none of its own; its registry row follows the link.
      const h = happenings[i]!;
      if (withoutOwnPage(h) && primaryAllowed(searchedUrl)) {
        h.primaryUrl = searchedUrl;
        h.primaryFrom = "search";
        h.row1 = rowOne(searchedUrl, h.ticketUrl ?? null, mapLabel(h.place ?? null, h.address ?? null, h.venue), h.place?.mapsUrl ?? h.mapUrl, h.trailer ?? null);
        const entry = runSet[happeningRun[i]!];
        if (entry) entry.row = { ...entry.row, primary_url: withoutTracking(searchedUrl), sponsor_host: registrableOf(searchedUrl) ?? "" };
      }
    }
    const listBlock = listBlockAt.get(i);
    if (listBlock) {
      texts = [listBlock.slice(0, CITED_WORDS), ...texts];
      counts.listBlocksFromSearch++;
    }
    const noOwnPage = !own && !ownPageAt.get(i) && withoutOwnPage(happenings[i]!);
    if (noOwnPage && described.fromSearch && !paced) {
      const candidates = described.cited.filter(citedOwnCandidate);
      const onSponsor = candidates.filter((url) => pictures[i]!.sponsorHosts.has(registrableOf(url) ?? ""));
      counts.citedOffSponsor += candidates.length - onSponsor.length;
      for (const url of onSponsor.slice(0, CITED_READS)) {
        const got = await readPage(url, false);
        if (got.kind === "paced" || got.kind === "stopped") break;
        counts.citedPageReads++;
        if (got.kind !== "read" || ownPageRead(got.page, happenings[i]!.title, weekend, url, peopleOf[i] ?? []) !== null) continue;
        ownPageAt.set(i, url);
        // Its main link, as the check's search would set it: citations never otherwise reach row 1.
        const h = happenings[i]!;
        citedOver.set(i, { primaryUrl: h.primaryUrl, primaryFrom: h.primaryFrom, row1: h.row1 });
        h.primaryUrl = url;
        h.primaryFrom = "search";
        h.row1 = rowOne(url, h.ticketUrl ?? null, mapLabel(h.place ?? null, h.address ?? null, h.venue), h.place?.mapsUrl ?? h.mapUrl, h.trailer ?? null);
        texts = [cleanText(got.page.text).slice(0, CITED_WORDS), ...texts];
        own = true;
        counts.ownFromCitedPage++;
        pagesFirst.push(...pagePictures(got, "search", readProfile));
        break;
      }
    }
    // Its organiser's list or its venue's events page, read for its own block (fa47d4e, d5003cb): with no page of its
    // own, the pages its curators link as "learn more", then its venue's site's events page; a block there naming it
    // and a day of this weekend is its own page ("venue"), its words its own, its ticket or form link its companion.
    if (!own && withoutOwnPage(happenings[i]!) && !paced) {
      const h = happenings[i]!;
      // Its organiser's pages first, then its venue's events page, found on its site only when they name it nowhere.
      const site = websiteOf[i];
      const venueEvents = async (): Promise<string | null> => {
        if (!site || paced) return null;
        const home = await readPage(site, false);
        if (home.kind !== "read") return null;
        counts.venueSiteReads++;
        return home.page.links.find((l) => sameHost(l.url, site) && EVENTS_LINK.test(`${l.text} ${l.url}`))?.url ?? site;
      };
      const lists: (string | (() => Promise<string | null>))[] = [...learnMoreOf[i]!, venueEvents];
      for (const next of lists) {
        if (paced) break;
        const url = typeof next === "string" ? next : await next();
        if (!url) continue;
        const got = await readPage(url, false);
        if (got.kind !== "read") continue;
        counts.venueListReads++;
        const block = happeningBlock(got.page.text, h.title, peopleOf[i] ?? [], weekend);
        if (!block) continue;
        texts = [block.text.slice(0, CITED_WORDS), ...texts];
        own = true;
        h.primaryUrl = url;
        h.primaryFrom = "venue";
        const companion = block.links.map((n) => got.page.links.find((l) => l.n === n)?.url).find((u): u is string => Boolean(u) && (onTicketHost(u!) || FORM_HOST.test(u!)));
        if (companion && !h.ticketUrl) h.ticketUrl = companion;
        h.row1 = rowOne(url, h.ticketUrl ?? null, mapLabel(h.place ?? null, h.address ?? null, h.venue), h.place?.mapsUrl ?? h.mapUrl, h.trailer ?? null);
        const entry = runSet[happeningRun[i]!];
        if (entry) entry.row = { ...entry.row, primary_url: withoutTracking(url), sponsor_host: registrableOf(url) ?? "", ...(companion ? { ticket_url: withoutTracking(h.ticketUrl!) } : {}) };
        counts.ownFromVenueBlock++;
        pagesLast.push(...pagePictures(got, "venue", readProfile));
        break;
      }
    }
    // The own-page hunt through the owner's Chrome (the manager's ruling of 2 November), after every locator, never
    // instead: a card still with no page of its own (its registry row's page read first, above), one browse call at effort
    // 2, its answer read by the same rules as any own page (primaryAllowed, the own-page gate or a block on a list).
    // A call that fails, or an answer refused, leaves the card as it was, its no-own-page flag with it.
    // A page kept is read with its pictures, as one found earlier is (the owner's run-57 feedback, a5c0cfd).
    let browsed: Extract<Read, { kind: "read" }> | null = null;
    if (withoutOwnPage(happenings[i]!)) {
      const h = happenings[i]!;
      const skipped = own ? "own-words" : !deps.browse ? "no-device" : paced ? "paced" : counts.browseCalls >= BROWSE_OWN_PAGE_CAP ? "cap" : null;
      const running = skipped === null ? deps.browse!({ prompt: browseOwnPagePrompt(h, websiteOf[i] ?? null), effort: 2, schema: BROWSE_OWN_PAGE_SCHEMA, maxSteps: 25, timeoutMs: 180_000 }) : null;
      browseSkippedAt.set(i, running ? null : (skipped ?? "declined"));
      if (running) {
        counts.browseCalls++;
        const outcome = await running.catch(() => null);
        const answer = (outcome?.ok ? outcome.answer : null) as { ownPageUrl?: unknown; startsAt?: unknown; endsAt?: unknown; confidence?: unknown } | null;
        const url = typeof answer?.ownPageUrl === "string" && /^https?:\/\//i.test(answer.ownPageUrl) ? answer.ownPageUrl : null;
        counts.browseSteps += outcome?.steps ?? 0;
        const usage = outcome?.usage ?? {};
        const tokens = (key: string) => (typeof usage[key] === "number" ? (usage[key] as number) : 0);
        counts.browseTokens = {
          cacheRead: counts.browseTokens.cacheRead + tokens("cache_read_input_tokens"),
          cacheCreation: counts.browseTokens.cacheCreation + tokens("cache_creation_input_tokens"),
          output: counts.browseTokens.output + tokens("output_tokens"),
        };
        if (outcome?.device) counts.browseDevices = tallied(counts.browseDevices, outcome.device);
        let kept: string | null = null;
        if (!outcome?.ok) counts.browseFailed++;
        else if (url && answer?.confidence !== "low" && (primaryAllowed(url) || generalPage(url))) {
          const got = await readPage(url, true);
          if (got.kind === "read") {
            const block = generalPage(url) ? happeningBlock(got.page.text, h.title, peopleOf[i] ?? [], weekend) : null;
            const why = block ? null : primaryAllowed(url) ? ownPageRead(got.page, h.title, weekend, url, peopleOf[i] ?? []) : "general";
            if (why === null) {
              const words = block ? block.text : cleanText(got.page.text);
              if (onTicketHost(url)) ticketText ??= words.slice(0, CITED_WORDS);
              else {
                texts = [words.slice(0, CITED_WORDS), ...texts];
                own = true;
              }
              h.primaryUrl = url;
              h.primaryFrom = "browse";
              h.row1 = rowOne(url, h.ticketUrl ?? null, mapLabel(h.place ?? null, h.address ?? null, h.venue), h.place?.mapsUrl ?? h.mapUrl, h.trailer ?? null);
              const entry = runSet[happeningRun[i]!];
              if (entry) entry.row = { ...entry.row, primary_url: withoutTracking(url), sponsor_host: registrableOf(url) ?? "" };
              counts.browseFound++;
              kept = url;
              browsed = got;
            } else counts.browseRefused = tallied(counts.browseRefused, why);
          } else counts.browseRefused = tallied(counts.browseRefused, "unread");
        } else counts.browseRefused = tallied(counts.browseRefused, url ? (answer?.confidence === "low" ? "low confidence" : "not its own page") : "none");
        try {
          deps.files.writeSearch(weekend.fri, searchName(deps, "browse", counts.browseCalls), { title: h.title, ok: outcome?.ok ?? false, failure: outcome ? (outcome.ok ? null : (outcome.failure ?? "failed")) : "no answer", device: outcome?.device ?? null, steps: outcome?.steps ?? 0, usage: outcome?.usage ?? null, answer: outcome?.answer ?? null, kept });
        } catch {
          // Its record is a convenience; the card stands either way.
        }
      }
    }
    // The own page the hunt kept, read as one found earlier (the owner's run-57 feedback, a5c0cfd: Nervous Verbs'
    // MATO page reached the check's material only, its blurb Balt Show Place's line, its poster never shown): its
    // pictures chosen among with the card's, a real one only and nothing gathered again (the check gathers for a drawn
    // card), and the card described again.
    if (browsed) pagesFirst.unshift(...pagePictures(browsed, "browse", readProfile));
    let pictureAgain: IssueImage | null = null;
    if (pagesFirst.length + pagesLast.length > 0) {
      const h = happenings[i]!;
      const again = await choosePicture(deps, fetchAsset, weekend.fri, id, h.title, h.blurb, [...pagesFirst, ...pictures[i]!.candidates, ...pagesLast], counts, pictures[i]!.preferredCrop, notesFor(notes, "image"), [], tried, false);
      if (again.image) {
        ({ image: chosen, candidates, preferences: cropped, printed, pictureText, log: pictureLog } = again);
        pictureAgain = again.image;
        if (printed !== undefined) printedOf.set(id, printed);
        else printedOf.delete(id);
        counts.picturesChosenAgain++;
        if (chosen?.source === "browse") counts.browsePicturesChosen++;
      }
    }
    if (texts !== describedFrom || ticketText !== describedTicket || pictureAgain) {
      const h = happenings[i]!;
      described = await describeForCard(deps, counts, h.title, writer(texts, ticketText), pictures[i]!.where, pictureAgain ?? described.image, h.blurb, guidance, deps.pictures !== "later");
      counts.descriptionsRewritten++;
      if (browsed) counts.browseRedescribed++;
    }
    if (noOwnPage && !own && described.fromSearch && thinMaterial(happenings[i]!.title, texts)) {
      described = { ...described, text: (await fitDescription(deps, counts, happenings[i]!.blurb, described.image, deps.pictures !== "later")).text, fromSearch: false };
      delete described.searched;
      counts.descriptionsThinFromCurator++;
    }
    const { text, image, searched } = described;
    if (image) counts.images++;
    if (!text) counts.blurbsMissing++;
    const kept = [...new Set([...(happenings[i]!.preferences ?? []), ...(cropped ?? [])])];
    out.push({ id, ...happenings[i]!, blurb: text, image, ...(candidates.length > 0 ? { candidates } : {}), ...(kept.length > 0 ? { preferences: kept } : {}) });
    outRun.push(happeningRun[i]!);
    outFrom.push(i);
    peopleById.set(id, peopleOf[i]!);
    materials[id] = {
      title: happenings[i]!.title,
      texts,
      where: pictures[i]!.where,
      links: mainLinkFirst(pictures[i]!.links, happenings[i]!.primaryUrl),
      candidates,
      ...(printed !== undefined ? { printed } : {}),
      ...(pictureText ? { pictureText } : {}),
      ...(searched ? { searched } : {}),
      ...(listedOf[i]!.length ? { listed: listedOf[i]! } : {}),
      ...(organisersOf[i]!.length ? { organisers: organisersOf[i]! } : {}),
      ...(own ? { own: true } : {}),
      ...(ticketText ? { ticketText } : {}),
      ...(words ? { poster: { acts: words.acts } } : {}),
      pictureLog,
      ...(standingAskedOf.has(groupAt[i]!) ? { standing: [standingAskedOf.get(groupAt[i]!)!] } : {}),
    };
  }
  counts.recordRowsSighted = recordSighted.size;
  // The left-out ones' card keys, unique with the cards', so one can be included (plan 9e332f5).
  excluded.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  const keys = happeningIds([...out, ...excluded]);
  excluded.forEach((x, k) => (x.id = keys[out.length + k]!));

  // 5. The check pass (plans e47f47f, 7664a3f): the machine reviews each card against its own material, fixes what
  // it can from it, and flags what it cannot.
  const dropped = new Set<number>();
  const unresolved = new Map<string, { reasons: string[]; tried: string[] }>();
  const mergedInto = new Map<string, string[]>();
  // The ones blocking again joined (plan 47f3dad), noted as its, not the check's.
  const joinedAgain = new Map<string, string[]>();
  // The curator-only cards no page of their own was found for (run 14, finding 3): a gap in the pipeline, not the card.
  const noOwnPage = new Map<string, { tried: string[] }>();
  // Plan 70d0de9: what the curator order settled for a card, said as its note.
  const rankSaid = new Map<string, string>();
  const checked = (call: CheckCall, owed = false) => askCheck(deps, counts, call, owed);
  // A venue's homepage, read once per make however many of its nights ask for it (venuePagesRead).
  const venueReads = new Map<string, Promise<Read>>();
  const venueRead = (site: string): Promise<Read> => {
    if (!venueReads.has(site)) venueReads.set(site, readPage(site, false).then((got) => (got.kind === "read" && counts.venuePagesRead++, got)));
    return venueReads.get(site)!;
  };
  // A main link by the primary's rules: a happening's page, never a flow, a curator's or a listings host's, or barred.
  // A card the check leaves out (outside-city, run 14's not-this-weekend and standing): taken out of the cards and
  // their runs alike, its registry entry kept as a left-out one's is; never one the owner included this Friday.
  const leaveOutChecked = (card: IssueHappening, reason: ExcludedReason, extra: Pick<IssueExcluded, "place" | "detail"> = {}): boolean => {
    if (includes.some((e) => e.card_key === card.id || (card.registryId != null && e.happening_id === card.registryId))) {
      card.overrode ??= reason;
      counts.includesHonoured++;
      return false;
    }
    const at = out.indexOf(card);
    const x: IssueExcluded = { id: card.id, title: card.title, reason, why: EXCLUDED_REASONS[reason], ...(extra.detail ? { detail: extra.detail } : {}), start: card.start, sources: card.sources, url: card.primaryUrl, ...(extra.place ? { place: extra.place } : {}) };
    excluded.push(x);
    excludedRun.set(x, outRun[at]!);
    linkFromAt.set(outRun[at]!, card.primaryFrom ?? null);
    out.splice(at, 1);
    outRun.splice(at, 1);
    outFrom.splice(at, 1);
    return true;
  };
  // A venue's list the check names for a card on a platform's page (what primaryAllowed refuses that this allows is a
  // list): its sponsor's site, never its own page.
  const sponsorListAllowed = (url: string) => !onUgcHost(url) && !onTicketHost(url) && !isFlow(url) && !onDomains(url, secondary) && !onDomains(url, new Set(NOT_PRIMARY_HOSTS)) && !barred(url);
  /** Every listing each card holds, its merged cards' too. */
  const listingsAt = groupAt.map((group) => [...group]);
  /** One card merged into the one it is: its sources, secondaries, icons and registry listings moved, its own entry not written. */
  const mergeCard = (card: IssueHappening, into: IssueHappening, why: string, by = mergedInto) => {
    for (const s of card.sources) if (!into.sources.includes(s)) into.sources.push(s);
    for (const s of card.secondary) if (!into.secondary.some((t) => t.url === s.url)) into.secondary.push(s);
    for (const ic of card.icons ?? []) if (!(into.icons ??= []).some((j) => j.source === ic.source)) into.icons.push(ic);
    // Its registry entry's listings move to the card it is; the entry itself is not written.
    const from = runSet[outRun[out.indexOf(card)]!]!;
    runSet[outRun[out.indexOf(into)]!]!.listings.push(...from.listings);
    dropped.add(outRun[out.indexOf(card)]!);
    // Every performance either listing gave stays (run 30's BROS pair: Balt Show Place's Sat 7p), its label rebuilt.
    const kept = outFrom[out.indexOf(into)]!;
    listingsAt[kept] = [...listingsAt[kept]!, ...listingsAt[outFrom[out.indexOf(card)]!]!];
    const starts = [...new Set([...startsOf[kept]!, ...startsOf[outFrom[out.indexOf(card)]!]!])].sort();
    startsOf[kept] = starts;
    into.start = clockedStarts(starts)[0] ?? into.start;
    into.dayLabel = into.section === "multi-weekend" && into.through ? runLabel(starts, into.through) : dayLabel(starts);
    into.starts = weekendStarts(starts, weekend);
    const at = out.indexOf(card);
    out.splice(at, 1);
    outRun.splice(at, 1);
    outFrom.splice(at, 1);
    by.set(into.id, [...(by.get(into.id) ?? []), `${card.title}: ${why}`]);
    // Run 30's BROS pair: its venue the presenter the other's title names, it takes the other's place.
    if (presentedBy(into, card) && !presentedBy(card, into)) {
      into.venue = card.venue;
      into.mapUrl = card.mapUrl;
      if (card.place) into.place = card.place;
      else delete into.place;
      if (card.coords) into.coords = card.coords;
      else delete into.coords;
      if (card.address) into.address = card.address;
      else delete into.address;
      into.row1 = rowOne(into.primaryUrl, into.ticketUrl ?? null, mapLabel(into.place ?? null, into.address ?? null, into.venue), into.place?.mapsUrl ?? into.mapUrl, into.trailer ?? null);
    }
  };
  // The one that goes and the one that stays, by mergeStanding; a tie keeps the one it was judged a duplicate of.
  const goneAndKept = (card: IssueHappening, into: IssueHappening): [IssueHappening, IssueHappening] => (mergeStanding(card) > mergeStanding(into) ? [into, card] : [card, into]);

  // 4b. Blocking again (plan 47f3dad: the Preservation pair), over the cards, with the venues their curator detail
  // pages and the place lookup filled: only blocks holding two cards whose listings were never judged together, every
  // join judged (none by links), and one judged the same merged only on evidence, as the check merges a duplicate.
  // A block that got no answer was never judged: its pair is judged again here.
  const judgedTogether = new Set(matched.answers.filter((a) => a.answer !== null).flatMap((a) => a.ids.flatMap((x) => a.ids.map((y) => `${x} ${y}`))));
  const listingsOfCard = new Map(out.map((card, k) => [card.id, groupAt[outFrom[k]!]!]));
  const neverJudged = (a: string, b: string) => listingsOfCard.get(a)!.every((x) => listingsOfCard.get(b)!.every((y) => !judgedTogether.has(`${x} ${y}`)));
  // One Google place is one place whichever row placed it: each card's row the first one found for its Google place.
  const rowOfPlace = new Map<string, number | null>();
  const cardPool: DedupListing[] = out.map((card, k) => {
    const i = outFrom[k]!;
    const google = googlePlaceOf[i] ?? null;
    if (google !== null && !rowOfPlace.has(google)) rowOfPlace.set(google, placeIdOf[i] ?? null);
    const days = [...new Set(startsOf[i]!.map((start) => start.slice(0, 10)).filter((day) => weekendDays.includes(day)))];
    return {
      id: card.id,
      source: card.sources[0] ?? "",
      sourceUrl: sources.find((source) => source.id === card.sources[0])?.url ?? "",
      title: card.title,
      start: card.start,
      end: card.end ?? null,
      venue: card.place?.name ?? card.venue,
      address: card.place?.address ?? card.address ?? null,
      urls: [card.primaryUrl, card.ticketUrl].filter((url): url is string => typeof url === "string"),
      days: days.length > 0 ? days : [card.start.slice(0, 10)],
      excerpt: materials[card.id]!.texts[0] ?? "",
      placeId: (google !== null ? rowOfPlace.get(google) : placeIdOf[i]) ?? null,
    };
  });
  const again = await dedupe(cardPool, deps.ask, undefined, { keep: (ids) => ids.some((a, n) => ids.slice(n + 1).some((b) => neverJudged(a, b))) }, notesFor(notes, "inclusion"));
  counts.blocksAgain = again.counts.blockCalls;
  // The evidence a merge needs, or the place lookup's one Google place for both, on a day and within the hour its dates
  // allow; or one run over days at that place (run 38's Zoo BOO), one card's starts holding the other's.
  const googleAt = new Map(out.map((card, k) => [card.id, googlePlaceOf[outFrom[k]!] ?? null]));
  const samePlace = (a: IssueHappening, b: IssueHappening) => googleAt.get(a.id) != null && googleAt.get(a.id) === googleAt.get(b.id);
  const onePlace = (a: IssueHappening, b: IssueHappening) => samePlace(a, b) && !refutes(a, b);
  const startsAt = (card: IssueHappening) => startsOf[outFrom[out.indexOf(card)]!] ?? [card.start];
  const oneRun = (a: IssueHappening, b: IssueHappening) => runOverDays({ start: a.start, starts: startsAt(a) }, { start: b.start, starts: startsAt(b) }, samePlace(a, b));
  // Each block's answer kept beside the first pass's, so a merge can be read later.
  again.answers.forEach((judged, k) => {
    try {
      deps.files.writeSearch(weekend.fri, searchName(deps, "dedup-again", k + 1), judged);
    } catch {
      // A record, never a reason to fail the issue.
    }
  });
  // Two happenings their host's pages hold apart are two (the manager's ruling on run 40: Noizu and the Halloween
  // Rally, both linked to Power Plant Live!'s Halloween page, which lists each as its own entry): their titles unlike,
  // their own pages on one host either two pages neither naming the other, or one page naming each apart.
  const ownWords = (card: IssueHappening) => (materials[card.id]?.own ? (materials[card.id]!.texts[0] ?? "") : "");
  const ownLink = (card: IssueHappening) => (card.primaryFrom === "own" || card.primaryFrom === "platform" ? card.primaryUrl : null);
  const apart = (a: IssueHappening, b: IssueHappening): boolean => {
    if (titlesAgree(a.title, b.title)) return false;
    const [pa, pb] = [ownLink(a), ownLink(b)];
    if (!pa || !pb || hostOf(pa) !== hostOf(pb)) return false;
    if (!samePageAs(pa, pb)) return !namesHappening(b.title, ownWords(a)) && !namesHappening(a.title, ownWords(b));
    const page = (ownWords(a) || ownWords(b)).toLowerCase();
    const [ia, ib] = [page.indexOf(a.title.toLowerCase()), page.indexOf(b.title.toLowerCase())];
    if (ia < 0 || ib < 0) return false;
    const [first, second] = ia < ib ? [{ at: ia, title: a.title }, { at: ib, title: b.title }] : [{ at: ib, title: b.title }, { at: ia, title: a.title }];
    return second.at - (first.at + first.title.length) >= APART_CHARS;
  };
  for (const group of again.groups) {
    const cards = group.map((id) => out.find((c) => c.id === id)).filter((c): c is IssueHappening => c !== undefined);
    if (cards.length < 2) continue;
    // The one that stays, as the check's merge keeps one.
    const into = cards.reduce((a, b) => (mergeStanding(b) > mergeStanding(a) ? b : a));
    for (const card of cards) {
      if (card === into || !(sharesEvidence(card, into, (url) => onDomains(url, secondary)) || onePlace(card, into) || oneRun(card, into))) continue;
      if (apart(card, into)) {
        counts.apartAgain++;
        continue;
      }
      mergeCard(card, into, group.map((g) => again.reasons.get(g)).find(Boolean) ?? "judged one happening", joinedAgain);
      counts.mergedAgain++;
    }
  }

  // The check's verdicts that leave a card out, kept with their quote for the next make (the manager's ruling on run 46).
  const keptNow: KeptVerdict[] = [];
  const listingsOf = (i: number) => listingsAt[i]!.map((id) => ({ source: byId.get(id)!.source.id, key: titleKey(byId.get(id)!.listing.title) }));
  const keep = (i: number, reason: KeptVerdict["reason"], quote: string | null, detail: string) => {
    if (quote && quote.trim()) keptNow.push({ reason, quote: quote.trim(), detail, listings: listingsOf(i) });
  };
  /** A card's standing judged again with its venue's site, its place, and its own and venue words (a5c0cfd (c)). */
  const standingLate = async (card: IssueHappening, i: number, material: CardMaterial): Promise<{ recurs: Repeat; detail: string; quote: string; record: number | null; row?: number } | null> => {
    const links = [websiteOf[i] ?? null, ...material.links].filter((u): u is string => typeof u === "string");
    const recorded = recordRepeats.length ? recordMatch(recordRepeats, links, card.start, placeIdOf[i] ?? null) : null;
    if (recorded) return { recurs: recorded.recurs === "weekly" ? "weekly" : "monthly", detail: `the record's standing section: “${recorded.words}”`, quote: recorded.words, record: recorded.happening_id };
    // Collation's own row of it (card l), by its place and its venue's site now known too.
    const row = rowMatch(allRepeats, { title: card.title, start: card.start, links: [...links, ...(card.primaryUrl ? [card.primaryUrl] : [])], place: placeIdOf[i] ?? null, venue: card.place?.name ?? card.venue }, weekend, rowPlaceName, rowPrinted);
    if (row) return { recurs: row.recurs === "weekly" ? "weekly" : "monthly", detail: `its standing row: “${row.words}”`, quote: row.words, record: null, row: row.happening_id };
    const own = [...(material.own ? [material.texts[0]!] : []), ...(material.venuePage ? [material.venuePage.text] : [])];
    // Its words as it now has them (run 58, card m: Monthly Bingo had no page, so no words, and no call): its curators',
    // its own page's and its venue's, and the description written of it ("A monthly exchange of plants…").
    const members = (listingsAt[i] ?? []).map((id) => byId.get(id)!);
    // A yearly row is a candidate on its date, never put to the judgment (as at the decide stage).
    if (members.some((m) => m.listing.recurs === "yearly")) return null;
    const curators = members.filter((m) => m.listing.sourceText.trim()).map((m) => ({ source: m.source.label, text: m.listing.sourceText.slice(0, CITED_WORDS) }));
    const asked: StandingCase = {
      title: card.title,
      start: card.start,
      venue: card.venue,
      words: [...curators, ...own.map((text) => ({ source: "its own page", text: text.slice(0, CITED_WORDS) })), ...(card.blurb.trim() ? [{ source: "the description written of it", text: card.blurb }] : [])],
      repeats: seriesRepeats(own.join("\n"), weekend),
      history: [],
    };
    if (!standingEvidence(asked)) return null;
    counts.standingCalls++;
    const prompt = standingPrompt(asked, notesFor(notes, "inclusion"));
    const log = { stage: "late" as const, asked: prompt.user, answer: null as unknown };
    material.standing = [...(material.standing ?? []), log];
    try {
      log.answer = await deps.ask({ ...prompt, schema: STANDING_SCHEMA, stage: "standing", happening: null });
      const verdict = validateStanding(log.answer, asked);
      return verdict ? { recurs: verdict.recurs, detail: verdict.reason ? `${verdict.reason}: “${verdict.quote}”` : `“${verdict.quote}”`, quote: verdict.quote, record: null } : null;
    } catch {
      counts.standingFailed++;
      return null;
    }
  };
  for (const card of [...out]) {
    if (!out.includes(card)) continue;
    const k = out.indexOf(card);
    const i = outFrom[k]!;
    const material = materials[card.id]!;
    const fail = (why: string, tried: string) => {
      const u = unresolved.get(card.id) ?? { reasons: [], tried: [] };
      u.reasons.push(why);
      if (!u.tried.includes(tried)) u.tried.push(tried);
      unresolved.set(card.id, u);
    };
    const nearby = nearbyTitles(card, out);
    // A weekly night with no page of its own (run 36's Swing Night: "beginner lesson at 8pm, dance at 9pm" on Mobtown's
    // homepage, its listing's 7PM the bar's): its venue's homepage, read for the check as its own page's words for its
    // start and place, never its main link. And (the manager's ruling on run 42's Swing Night) any curator's card with
    // no page of its own whose venue's site is known, from its searches, its links or the registry's at its place or
    // title, once per make: its schedule row then decides as an organiser's list's does (9b6dcc5).
    if (!material.own && !paced && (withoutOwnPage(card) && card.primaryFrom !== "sponsor-site" || WEEKLY.test([card.blurb, ...material.texts].join(" ")))) {
      const site = venueHomepage([card.venue, card.place?.name], [...(material.searched ?? []), ...material.links.map(hostOf), ...pictures[i]!.venueHosts]);
      const got = site && !barred(site) ? await venueRead(site) : null;
      if (got?.kind === "read") {
        material.venuePage = { url: site!, text: cleanText(got.page.text) };
        const row = scheduledAt.has(i) ? null : scheduledRow(got.page.text, card.title);
        if (row) {
          scheduledAt.set(i, row);
          counts.standingFromVenuePage++;
        }
      }
    }
    // A promoted make's verdict on it, its quote still in its material (marks aside, spaces and case ignored): given
    // again, with no check asked, so a verdict does not flip with the check's mood; a quote no longer there asks again.
    const sharing = new Set(listingsOf(i).map((l) => `${l.source} ${l.key}`));
    const said = [...quotableTexts(card, material), ...(material.venuePage ? [material.venuePage.text] : [])].map(plainWords).join("\n");
    const again = (promoted?.verdicts ?? []).find((v) => v.listings.some((l) => sharing.has(`${l.source} ${l.key}`)) && plainWords(v.quote).length > 0 && said.includes(plainWords(v.quote)));
    if (again && leaveOutChecked(card, again.reason, { detail: again.detail })) {
      keep(i, again.reason, again.quote, again.detail);
      counts.verdictsKept++;
      if (again.reason === "nothing-to-attend") counts.excludedNothingToAttend++;
      continue;
    }
    // Picture 0 the one printed, then up to three of its other candidates, numbered as shown; none at all when the
    // printed one cannot be shown, so a number never names another picture than the model saw.
    const { printed, shown, others } = await picturesShown(deps, card, printedOf.get(card.id));
    const { verdicts, error: unchecked } = await checked({ ...checkPrompt(card, material, nearby, weekend, printed ? others.length : null, others, (id) => peopleById.get(id) ?? []), schema: CHECK_SCHEMA, ...(shown.length ? { images: shown } : {}), stage: "check", happening: card.id }, true);
    if (!verdicts) {
      counts.checkUnanswered++;
      fail(`the check could not be made${unchecked ? `: ${unchecked}` : ""}`, "check");
      continue;
    }
    // What the start and the place may be quoted from: the sources, picture 0's words, a search's for the start.
    const quotable = quotableTexts(card, material);
    // Times (plan 80b1c83): what its own page or its ticket page states plainly wins, quoted from them; the two stating
    // different starts, the owner decides. With them silent (plan dada1ef), a start the material states, quoted, is
    // taken as before. The material's words leave a card out as before.
    // Curators disagreeing (plan 70d0de9): with its own page and its ticket page silent, the curator order's start
    // stands over any other source's; one they state still wins, and the two disagreeing still flags.
    // The show over the doors (the manager's rulings 36ba15a, 1754ab2, 0e4bfbe): when its own page's, its ticket page's or
    // its poster's words state one show time, that is its start, and a doors time they state is its doorsAt; a page whose
    // only time is that doors time states the doors, not another start. Two show times stated still go to the check.
    const firsthandTimes = doorsAndShow(ownTexts(material, card.image));
    const showAt = card.section === "one-weekend" && startsOf[i]!.length === 1 && firsthandTimes.shows.length === 1 ? `${card.start.slice(0, 10)}T${firsthandTimes.shows[0]}` : null;
    if (showAt) {
      if (showAt !== card.start) {
        card.start = showAt;
        delete card.startEvidence;
        startsOf[i] = [showAt];
        counts.checkFixes = tallied(counts.checkFixes, "times-show");
      }
      card.dayLabel = dayLabel([showAt]);
      card.starts = weekendStarts([showAt], weekend);
      const doorsAt = firsthandTimes.doors ? `${showAt.slice(0, 10)}T${firsthandTimes.doors}` : null;
      if (doorsAt && doorsAt < showAt) {
        card.doorsAt = doorsAt;
        card.dayLabel = `${card.dayLabel}, doors ${startLabel(doorsAt).split(" ").slice(1).join(" ")}`;
        counts.doorsShown++;
      }
    }
    const ranked = rankedOf[i] ?? null;
    const rankStands = ranked !== null && verdicts.times.ownStart === null && !verdicts.times.disagree && startsOf[i]!.includes(ranked.taken.start);
    if (!verdicts.times.ok && !showAt) {
      const own = ownTexts(material, card.image);
      const stated = !verdicts.times.disagree && quotedStart(verdicts.times.ownQuote, verdicts.times.ownStart, own, weekend) ? verdicts.times.ownStart! : null;
      const silent = verdicts.times.ownStart === null && !verdicts.times.disagree;
      // A ticket page's date picker states nothing: never a start taken, a card left out, or a flag (run 53's Toddler + Me).
      const widget = widgetSelection(verdicts.times.quote);
      const quoted = silent && !rankStands && !widget && quotedStart(verdicts.times.quote, verdicts.times.start, quotable, weekend) ? verdicts.times.start! : null;
      // Its own page's, its poster's and its curators' words, never a search's, say which days it is held on.
      const firsthand = [...material.texts, ...(material.ticketText ? [material.ticketText] : []), ...(material.pictureText ? [material.pictureText] : [])];
      const { why, quote } = stated || quoted ? { why: null, quote: null } : leftOutQuoted(verdicts.times, quotable, weekend, material.listed ?? [], firsthand);
      if (quoted) {
        const starts = [...startsOf[i]!.filter((s) => s.slice(0, 10) !== quoted.slice(0, 10)), quoted].sort();
        card.start = starts[0]!;
        card.dayLabel = card.section === "multi-weekend" && card.through ? runLabel(starts, card.through) : dayLabel(starts);
        card.starts = weekendStarts(starts, weekend);
        delete card.startEvidence;
        startsOf[i] = starts;
        counts.checkFixes = tallied(counts.checkFixes, "times");
      } else if (stated) {
        if (stated !== card.start) {
          const starts = [...startsOf[i]!.filter((s) => s.slice(0, 10) !== stated.slice(0, 10)), stated].sort();
          card.start = starts[0]!;
          card.dayLabel = card.section === "multi-weekend" && card.through ? runLabel(starts, card.through) : dayLabel(starts);
          card.starts = weekendStarts(starts, weekend);
          delete card.startEvidence;
          startsOf[i] = starts;
          counts.checkFixes = tallied(counts.checkFixes, "times-primary");
        } else counts.checkFixes = tallied(counts.checkFixes, "times-primary-kept");
      } else if (widget) {
        counts.checkWidgetDates++;
      } else if (why && leaveOutChecked(card, why, { detail: why === "wrong-day" ? `listed by ${card.sources.map((id) => sources.find((s) => s.id === id)?.label ?? id).join(" and ")} for a day it is not held: “${quote}”` : `“${quote}”` })) {
        // Not this weekend's at all, in the material's own words (run 14, ruling B): left out, its quote kept.
        if (why === "wrong-day" || why === "standing") keep(i, why, quote, excluded.at(-1)!.detail ?? "");
        counts.checkFixes = tallied(counts.checkFixes, why);
        continue;
      } else if (verdicts.times.when === "ended" && !/\b(cancell?ed|postponed)\b/i.test(verdicts.times.quote ?? "")) {
        // A page read after it saying it has ended is no fault of the card (run 15); one cancelled or postponed is.
        counts.checkEndedSeen++;
      } else if (verdicts.times.disagree) {
        fail(`times: its own page and its ticket page state different starts (${verdicts.times.reason})`, "check times");
      } else if (verdicts.times.when === "another date" && verdicts.times.quote && (material.listed ?? []).length > 0) {
        // Its curators list it this weekend and a source names another date: both said, for the owner (run 15).
        fail(`times: a source names another date (“${verdicts.times.quote}”), but its curators list it this weekend`, "check times");
      } else if (!rankStands) {
        // A start said to be its own page's that they do not state, or one no source states: the owner decides.
        const named = quotedStart(verdicts.times.quote, verdicts.times.start, quotable, weekend) ? ` (a source says ${verdicts.times.start}: “${verdicts.times.quote}”)` : "";
        fail(`times: ${verdicts.times.reason}${named}`, "check times");
      }
    }
    if (ranked && rankStands && !showAt && card.start === ranked.taken.start) {
      card.startRank = ranked;
      rankSaid.set(card.id, `${rankedWords(ranked)}; no own page said`);
      counts.checkFixes = tallied(counts.checkFixes, "times-rank");
    }
    // A drawn card's picture is still to be had: its own page set now is read with its pictures (run 34).
    const drawnNow = !card.image || card.image.from === "generated";
    let setOwn: { url: string; got: Extract<Read, { kind: "read" }> | null } | null = null;
    // Its own page's words found by the check's search, after its description (05cb276): it is asked again.
    let wordsLate = false;
    // The main link: one of the material's own, by the primary's rules.
    if (!verdicts.primary.ok) {
      const url = verdicts.primary.link !== null ? material.links[verdicts.primary.link - 1] : undefined;
      const mainLink = (to: string, from: NonNullable<IssueHappening["primaryFrom"]>) => {
        card.primaryUrl = to;
        card.primaryFrom = from;
        card.row1 = rowOne(to, card.ticketUrl ?? null, mapLabel(card.place ?? null, card.address ?? null, card.venue), card.place?.mapsUrl ?? card.mapUrl, card.trailer ?? null);
        // Its registry entry follows the link (the manager's card on run 46: Danceoween, recorded on the Banner's page
        // before the check took its posh.vip page, missed its row 2734 and made 2830): the row's page and host, and an
        // earlier record of that page asked for again when it had none.
        const at = outRun[out.indexOf(card)];
        const entry = at === undefined ? undefined : runSet[at];
        if (entry) {
          entry.row = { ...entry.row, primary_url: withoutTracking(to), sponsor_host: registrableOf(to) ?? "" };
          if (entry.id === undefined) {
            const earlier = earlierRecord(card.title, entry.row.kind, to, from === "check" || from === "search" ? [to] : [], listingsAt[i]!.map((id) => byId.get(id)!.listing.venue), [...new Set(listingsAt[i]!.map((id) => byId.get(id)!.source.id))]);
            if (earlier) {
              entry.id = earlier.id;
              counts.registryRefound++;
            }
          }
        }
      };
      if (url && primaryAllowed(url)) {
        mainLink(url, "check");
        setOwn = { url, got: null };
        counts.checkFixes = tallied(counts.checkFixes, "primary");
      } else if (url && card.primaryFrom === "platform" && sponsorListAllowed(url)) {
        // The check's choice is its venue's list, the card on a platform's page (run 41's Rave to the Grave: its Eventbrite
        // page, the check naming thepointfells.com/upcoming-events): the list is its sponsor's site, never its own page;
        // the platform's page its ticket companion when it has none.
        if (!card.ticketUrl && card.primaryUrl) card.ticketUrl = card.primaryUrl;
        mainLink(url, "sponsor-site");
        counts.checkFixes = tallied(counts.checkFixes, "primary-sponsor-list");
      } else if (card.primaryFrom === "search" && citedOver.has(i)) {
        // A page a search cited, made its main link before the check (the manager's ruling on run 41): called wrong, the
        // card's link is again the one it replaced, as a curator's is, with no page of its own; no flag for a link the
        // pipeline chose itself.
        const was = citedOver.get(i)!;
        card.primaryUrl = was.primaryUrl;
        card.primaryFrom = was.primaryFrom;
        card.row1 = was.row1;
        noOwnPage.set(card.id, { tried: ["own-page search", "check primary"] });
        counts.citedPagesRefused++;
      } else if (card.primaryFrom === "own" && rowOver.has(i)) {
        // Its registry row's page, made its main link before the check (the manager's card on run 54): called another
        // happening's, the card's link is again the one it replaced, its row's with it, and the gap is said.
        const was = rowOver.get(i)!;
        card.primaryUrl = was.primaryUrl;
        card.primaryFrom = was.primaryFrom;
        card.row1 = was.row1;
        const at = outRun[out.indexOf(card)];
        const entry = at === undefined ? undefined : runSet[at];
        if (at !== undefined) rowRefusedAt.add(at);
        if (entry) entry.row = { ...entry.row, primary_url: was.primaryUrl ? withoutTracking(was.primaryUrl) : null, sponsor_host: (was.primaryUrl ? registrableOf(was.primaryUrl) : null) ?? "" };
        noOwnPage.set(card.id, { tried: ["registry row", "check primary"] });
        counts.rowPagesRefused = tallied(counts.rowPagesRefused, "check");
      } else if (card.primaryFrom === "own" && card.primaryUrl && !generalPage(card.primaryUrl) && pictures[i]!.fallback) {
        // Its own page, one event's, called another happening's, naming none of its own (the manager's ruling on run 41's
        // Jones Falls charrette): no page of its own, its sponsor's site its link, as a curator's would be; no flag. A
        // list taken for its own page is searched below, as before.
        const to = pictures[i]!.fallback!;
        mainLink(to.url, to.from);
        noOwnPage.set(card.id, { tried: ["check primary"] });
        counts.ownPagesRefused++;
      } else if (card.primaryFrom === "curator" || !card.primaryUrl || generalPage(card.primaryUrl)) {
        // A curator's listing, or a venue's or organiser's general page (run 15, ruling E): its own page by the
        // search its picture's gathering made, else one made now; none found, that link is the best to be had and
        // the gap is said (run 14, finding 3).
        let found = ownPageAt.get(i);
        const searched = found !== undefined || Boolean((deps.describe || deps.search) && !paced);
        let fresh: { url: string; got: Extract<Read, { kind: "read" }> } | null = null;
        if (found === undefined && (deps.describe || deps.search) && !paced) {
          const answered = await ownPageBySearch(deps, counts, readPage, card.title, card.place?.name ?? card.venue ?? null, card.address ?? null, weekend, secondary, card.start, material.texts.join(" "), drawnNow, peopleById.get(card.id) ?? []);
          if (answered && "scheduled" in answered) scheduledAt.set(i, answered.scheduled);
          fresh = answered && "got" in answered ? answered : null;
          found = fresh?.url ?? null;
        }
        if (found && primaryAllowed(found)) {
          mainLink(found, "search");
          // Found now, not by its picture's gathering, which took that page's pictures already.
          if (fresh) {
            setOwn = { url: found, got: fresh.got };
            // Its words the card's (05cb276): its own page's, or its ticket page's; asked again below.
            const words = cleanText(fresh.got.page.text).slice(0, CITED_WORDS);
            if (onTicketHost(found)) material.ticketText ??= words;
            else {
              material.texts = [words, ...material.texts];
              material.own = true;
              wordsLate = true;
            }
          }
          counts.checkFixes = tallied(counts.checkFixes, "primary-searched");
        } else noOwnPage.set(card.id, { tried: [...(searched ? ["own-page search"] : []), "check primary"] });
      } else fail(`primary: ${verdicts.primary.reason}`, "check primary");
    }
    // Nothing to attend (the manager's ruling on run 38's "Extended Shop Hours", a shop open late): the check's answer
    // that every word about it is the place open, a browse or an ongoing sale, taken only on its quote, its material's
    // own words, with no word of a programme in it nor in its curators' words; never a thin card's, never a run's.
    const idle = card.section === "one-weekend" ? nothingToAttend(verdicts.attend, material, card.title, thinMaterial(card.title, material.texts)) : null;
    if (idle && leaveOutChecked(card, "nothing-to-attend", { detail: `“${idle}”` })) {
      keep(i, "nothing-to-attend", idle, `“${idle}”`);
      counts.excludedNothingToAttend++;
      counts.checkFixes = tallied(counts.checkFixes, "nothing-to-attend");
      continue;
    }
    // Its organiser's schedule says how often it is held (part 2): week after week, or monthly on a weekday, it is
    // standing; on none of the weekend's days, listed for a day it is not held. The include overrides.
    const row = scheduledAt.get(i);
    // Held on a weekend day and listed by a starred source: shown, marked by its repeat (the standing ruling).
    if (row && row.weekdays.some((d) => d === 5 || d === 6 || d === 0) && card.sources.some((id) => starred.has(id))) {
      card.recurs = row.monthly ? "monthly" : "weekly";
      counts.standingShown++;
    } else if (row) {
      const why = row.weekdays.some((d) => d === 5 || d === 6 || d === 0) ? "standing" : "wrong-day";
      const detail = why === "standing" ? `its organiser's schedule: “${row.words}”` : `listed by ${card.sources.map((id) => sources.find((s) => s.id === id)?.label ?? id).join(" and ")} for a day it is not held: “${row.words}”`;
      if (leaveOutChecked(card, why, { detail })) {
        keep(i, why, row.words, detail);
        counts.standingFromSchedule++;
        counts.checkFixes = tallied(counts.checkFixes, `schedule ${why}`);
        continue;
      }
    }
    // Standing judged again with what it now knows (the owner's run-57 feedback, a5c0cfd (c), widened by 030a00d):
    // the judgment above had its curators' words and links only. The record's row by its main link's or its venue's
    // site's host, or its place (Save Your Soul: the record's, at lithuanianhall.com, the venue's site found later);
    // else the standing call on its own page's and its venue's words (Friday Nite Smorgasbord: Old Major's "Join us on
    // Fridays"). Listed by a starred source: shown, marked; else left out to the standing section, the include overriding.
    if (!card.recurs && card.section === "one-weekend") {
      const late = await standingLate(card, i, material);
      if (late && card.sources.some((id) => starred.has(id))) {
        card.recurs = late.recurs;
        counts.standingShown++;
      } else if (late) {
        const at = outRun[out.indexOf(card)]!;
        if (leaveOutChecked(card, "standing", { detail: late.detail })) {
          keep(i, "standing", late.quote, late.detail);
          const entry = runSet[at];
          if (entry) entry.row = { ...entry.row, kind: "standing" };
          if (late.record !== null) {
            recordSighted.add(late.record);
            counts.recordRowsSighted = recordSighted.size;
          } else if (late.row !== undefined) {
            rowSighted.add(late.row);
            counts.standingFromRow++;
            if (entry && !runSet.some((e) => e.id === late.row)) entry.id = late.row;
          } else {
            const starts = clockedStarts(startsOf[i]!);
            const standingRow: IssueStanding = { title: card.title, venue: card.place?.name ?? card.venue, words: judgedRepeat(starts[0] ?? card.start, late.recurs).words, links: [card.primaryUrl].filter((u): u is string => Boolean(u)), starts, lastSeen: weekend.fri, from: "collation", ...(card.coords ? { coords: card.coords } : {}) };
            standingSeen.push(standingRow);
            standingInCity.set(standingRow, card.place?.inCity ?? null);
            judgedRepeats.push({ at, repeat: judgedRepeat(starts[0] ?? card.start, late.recurs) });
          }
          counts.excludedStanding++;
          counts.standingLate++;
          counts.checkFixes = tallied(counts.checkFixes, late.record !== null ? "standing record" : late.row !== undefined ? "standing row" : "standing words");
          continue;
        }
      }
    }
    // The picture: another shown, made the card's; else its sketch. A sketch is never wrong in itself (run 14,
    // finding 5): only a real picture shown replaces it.
    if (material.pictureLog) material.pictureLog.check = { ok: verdicts.picture.ok, why: verdicts.picture.why, reason: verdicts.picture.reason.slice(0, 500), candidate: verdicts.picture.candidate };
    const pick = verdicts.picture.candidate;
    const other = !verdicts.picture.ok && pick !== null && pick >= 1 && pick <= others.length ? others[pick - 1]! : null;
    // A real picture is wrong only for another event's, another date's or a placeholder (run 22: 6 of 11 drawn over
    // were a venue's, a label's or a trailer's own image): a "wrong" with no such reason keeps it.
    // A sketch, and a confident trailer's still (run 23: 3 of the 5 wrongly drawn over, "ARIEL" called another event),
    // are replaced only by a real picture shown, never drawn over on the check's word.
    const allowed = card.image?.from === "generated" || card.image?.source === "trailer" ? other !== null : verdicts.picture.why !== null;
    // Run 34: with no other shown, gathered again before a drawing stands. A drawn card takes the pictures of the own
    // page the check set (Rave to the Grave's Eventbrite page); a real picture rightly called wrong, those and the
    // gathering its choice never reached (Flamingosis' confident trailer, after its performer's blank picture).
    const gatherAgain = async (steps: Gathering[]): Promise<boolean> => {
      if (steps.length === 0) return false;
      const again = await choosePicture(deps, fetchAsset, weekend.fri, card.id, card.title, card.blurb, [], counts, pictures[i]!.preferredCrop, notesFor(notes, "image"), steps, triedOf.get(card.id), false);
      if (!again.image) return false;
      card.image = again.image;
      if (again.candidates.length > 0) card.candidates = again.candidates;
      else delete card.candidates;
      material.candidates = again.candidates;
      // Gathered again: its picture's log is the new gathering's, the check that sent it there kept.
      material.pictureLog = { ...again.log, ...(material.pictureLog?.check ? { check: material.pictureLog.check } : {}) };
      if (again.printed !== undefined) material.printed = again.printed;
      else delete material.printed;
      if (again.pictureText) material.pictureText = again.pictureText;
      else delete material.pictureText;
      if (deps.pictures !== "later") {
        const fitted = await fitDescription(deps, counts, card.blurb, card.image, true);
        card.blurb = fitted.text;
        card.image = fitted.image;
      }
      counts.checkFixes = tallied(counts.checkFixes, "picture-gathered");
      return true;
    };
    const own = setOwn;
    const ownPage: Gathering[] = own
      ? [{ count: "picturesFromCheckPage", run: async () => { const got = own.got ?? (paced ? null : await readPage(own.url, true)); return got?.kind === "read" ? pagePictures(got, "check", readProfile) : []; } }]
      : [];
    const unreached = () => pictures[i]!.gather.filter((step) => !(triedOf.get(card.id) ?? []).includes(GATHERED[step.count]));
    const gathered = other === null && ((drawnNow && (await gatherAgain(ownPage))) || (!drawnNow && !verdicts.picture.ok && Boolean(printed) && allowed && (await gatherAgain([...ownPage, ...unreached()]))));
    if (!gathered && !verdicts.picture.ok && printed && !allowed) counts.checkPicturesKept++;
    if (!gathered && !verdicts.picture.ok && printed && allowed) {
      // The one printed now, for finishPictures' own check (86e2dec).
      const moved = other ? (card.candidates ?? []).indexOf(other) : -1;
      if (moved >= 0) material.printed = moved;
      else delete material.printed;
      if (deps.pictures === "later") {
        // Pictures later (d4ec37c): the other as found, or none, for finishPictures to refine or draw.
        card.image = other ? { path: other.path, width: other.width, height: other.height, from: other.from, source: other.source } : null;
        delete material.pictureText;
        counts.checkFixes = tallied(counts.checkFixes, other ? "picture" : posterOf(card, material) ? "picture-poster" : "picture-drawn");
        if (!other) triedOf.get(card.id)?.push("check");
      } else {
        const done = other ? await refinePicture(deps, counts, card.title, readFileSync(other.path), "image/jpeg", null) : null;
        const words = done ? null : posterOf(card, material);
        const made = done ? null : await madeFor(deps, counts, card.title, card.blurb, words);
        if (made?.source === "poster") posteredWith.set(card.id, JSON.stringify(words));
        const bytes = done ? done.saved : made?.bytes;
        if (!done) delete material.printed;
        if (done?.text) material.pictureText = done.text;
        else delete material.pictureText;
        if (bytes) {
          const path = deps.files.imagePath(weekend.fri, card.id, deps.degraded && (deps.draft ?? null) === null ? "images.degraded" : "images");
          writeFileSync(path, Buffer.from(bytes.base64, "base64"), { mode: 0o600 });
          card.image = done
            ? { path, width: bytes.width, height: bytes.height, from: other!.from, source: other!.source, ...(done.crop ? { crop: done.crop } : {}), ...(done.edited ? { edited: true } : {}) }
            : { path, width: bytes.width, height: bytes.height, from: "generated", source: made!.source };
          const fitted = await fitDescription(deps, counts, card.blurb, card.image, true);
          card.blurb = fitted.text;
          card.image = fitted.image;
          counts.checkFixes = tallied(counts.checkFixes, done ? "picture" : made!.source === "poster" ? "picture-poster" : "picture-drawn");
          if (!done) triedOf.get(card.id)?.push("check");
        }
      }
    }
    // The description: asked again once with the check's reason, then that alone checked again. One that leaves the
    // place unnamed when the title does too (plan d14be3c) is asked again the same way.
    const unnamed = verdicts.place.ok && !verdicts.place.named;
    // A price in it is a problem to rewrite too (0e4bfbe).
    const priced = priceProblem(card.blurb, material.texts);
    if (!verdicts.description.ok || unnamed || priced || wordsLate) {
      const placeName = card.place?.name ?? card.venue;
      const problem = [
        ...(verdicts.description.ok ? [] : [`${verdicts.description.reason}. Keep only what a source states: drop each claim that no source, and no citation of a search, backs`]),
        ...(priced ? [priced] : []),
        ...(unnamed ? [`it does not name its place, and neither does the title; name it${placeName ? `, as "at ${placeName}"` : ""}`] : []),
      ].join("; and ");
      const unsaid = withheldOf.get(card.id) ?? new Set<string>();
      const said = [...material.texts.filter((text) => !unsaid.has(text)), ...(material.ticketText ? [material.ticketText] : [])];
      const again = await describeForCard(deps, counts, card.title, said, material.where, card.image, card.blurb, [], deps.pictures !== "later", problem, unsaid.size > 0 && said.length === 0);
      const recheck = again.text ? (await checked({ ...checkPrompt({ ...card, blurb: again.text }, { ...material, ...(again.searched ? { searched: again.searched } : { searched: [] }) }, [], weekend, null), schema: CHECK_SCHEMA, stage: "check", happening: card.id })).verdicts : null;
      const curators = happenings[i]!.blurb;
      if (again.text && recheck?.description.ok && recheck.place.named) {
        card.blurb = again.text;
        card.image = again.image;
        if (again.searched) material.searched = again.searched;
        else delete material.searched;
        if (wordsLate) counts.descriptionsRewritten++;
        counts.checkFixes = tallied(counts.checkFixes, !verdicts.description.ok ? "description" : unnamed || priced ? "description-place" : "description-own");
      } else if (!verdicts.description.ok && curators) {
        // Still unsupported (run 24's ruling L2): the blurb written from the curators' text alone, with no search. It
        // says less, and is true; the card needs no look for it.
        const fitted = await fitDescription(deps, counts, curators, card.image, deps.pictures !== "later");
        card.blurb = fitted.text;
        card.image = fitted.image;
        delete material.searched;
        counts.descriptionsFromCurator++;
        counts.checkFixes = tallied(counts.checkFixes, "description-curator");
      } else if (verdicts.description.ok && !unnamed && !priced) {
        // Asked again for its own page's words alone, and not taken: the description as it was, no defect in it.
      } else fail(verdicts.description.ok ? `description: it does not name its place (${placeName ?? "none given"})` : `description: ${verdicts.description.reason}`, "check description");
    }
    // The place (plan 80b1c83): the venue its own page or its ticket page names wins, looked up once more and put to the
    // usual city test (7664a3f); the two naming different venues, the owner decides; with them silent (plan dada1ef),
    // a venue the material names is taken as before. Said to be outside the city with no lookup to place it, a card
    // never placed in the city is left out as outside-city; so is one placed only by a name, no source giving an
    // address (the manager's card on run 54: SPILT and Willow Street Gallery, DC galleries a name-only lookup put on
    // Baltimore streets, flagged where the check said they were outside the city).
    // Run 33's BROS card: a venue that is the company another of its listings' titles names (BmoreArt's "Baltimore Rock
    // Opera Society", at the company's 3304 Greenmount) is who presents it, never a contradiction of its place.
    const listings = listingsAt[i]!.map((id) => byId.get(id)!.listing);
    const presenter = (v: string) => listings.some((l) => venuesAgree(l, { venue: v }) && listings.some((o) => !venuesAgree(l, o) && presents(l.venue, l.title, o.title)));
    const named = [verdicts.place.venue, verdicts.place.ownVenue].filter((v): v is string => v !== null);
    if (!verdicts.place.ok && named.length > 0 && named.every(presenter)) counts.checkPresenterPlaces++;
    else if (!verdicts.place.ok) {
      const own = ownTexts(material, card.image);
      const venue = !verdicts.place.disagree && quotedVenue(verdicts.place.ownVenue, own) ? verdicts.place.ownVenue! : null;
      let found: Awaited<ReturnType<NonNullable<CollateDeps["place"]>>> | null = null;
      // Any venue the material names is looked up, as before: one found outside the city leaves the card out whoever named it.
      // Its listing's venue as listed is the material's words too (run 31's Vibez & Karaoke: "Inner Harbor Marina, 400
      // Key HWY", only in Waterfront Partnership's venue field).
      const lookUp = venue ?? (quotedVenue(verdicts.place.venue, [...quotable, material.where]) ? verdicts.place.venue! : null);
      if (deps.place && lookUp && !instructedOf[i]) {
        counts.placeLookups++;
        found = await deps.place(lookUp, card.address ?? null).catch(() => null);
        if (found?.disagreed !== undefined) counts.placesDisagreed++;
        if (found?.county === "boundary") counts.cityByBoundary++;
        placeCounted(found);
      }
      const leaveOutside = (place: { name: string; address: string | null; mapsUrl: string | null }, tally: string) => {
        if (!leaveOutChecked(card, "outside-city", { place })) return false;
        counts.outsideCity++;
        counts.checkFixes = tallied(counts.checkFixes, tally);
        return true;
      };
      // With them silent (plan dada1ef), a venue the material names, placed in the city, is taken as before.
      const silent = verdicts.place.ownVenue === null && !verdicts.place.disagree;
      // Placed by a name alone: no address in any source, its place's or the check's lookup by name only.
      const byName = verdicts.place.outside && !card.address;
      if ((venue || silent) && lookUp && found?.state === "placed" && found.inCity && !byName) {
        card.place = { name: lookUp, label: lookUp, address: found.formatted_address ?? card.address ?? null, mapsUrl: found.maps_url ?? null, inCity: true };
        const at = coordsOf(found);
        if (at) card.coords = at;
        else delete card.coords;
        card.mapUrl = found.maps_url ?? card.mapUrl;
        card.row1 = rowOne(card.primaryUrl, card.ticketUrl ?? null, mapLabel(card.place, card.address ?? null, card.venue), card.place.mapsUrl, card.trailer ?? null);
        counts.checkFixes = tallied(counts.checkFixes, venue ? "place-primary" : "place");
      } else if (lookUp && found?.state === "placed" && !found.inCity) {
        // Its place, found, is outside the city: left out, as the city test leaves out any other (goal 1).
        // A Census place has no formatted address: the stated one (run 46's Black Brilliance, left out with none).
        if (leaveOutside({ name: lookUp, address: found.formatted_address ?? card.address ?? null, mapsUrl: found.maps_url ?? null }, "outside-city")) continue;
        fail(`place: ${verdicts.place.reason}`, "check venue lookup");
      } else if (byName || (verdicts.place.outside && !(found?.state === "placed") && card.place?.inCity !== true)) {
        // Run 26: "Chevy Chase, MD", its lookup failed and its own never placed it: outside, as the sources say.
        if (leaveOutside({ name: verdicts.place.venue ?? card.place?.name ?? card.venue ?? "", address: card.place?.address ?? card.address ?? null, mapsUrl: null }, "outside-city-said")) continue;
        fail(`place: ${verdicts.place.reason}`, "check place");
      } else if (verdicts.place.disagree) {
        fail(`place: its own page and its ticket page name different venues (${verdicts.place.reason})`, "check place");
      } else fail(`place: ${verdicts.place.reason}`, lookUp ? "check venue lookup" : "check place");
    }
    // A duplicate: merged only on evidence, a start day and a venue or a link's host shared.
    // validCheck gives a number only with "same".
    if (verdicts.duplicate.of !== null) {
      const into = nearby[verdicts.duplicate.of - 1];
      if (into && out.includes(into) && sharesEvidence(card, into, (url) => onDomains(url, secondary))) {
        const [gone, kept] = goneAndKept(card, into);
        mergeCard(gone, kept, verdicts.duplicate.reason);
        counts.checkFixes = tallied(counts.checkFixes, "merged");
      } else if (into && out.includes(into) && !refutes(card, into)) fail(`duplicate: ${verdicts.duplicate.reason}`, "check duplicate");
      // A claim its dates refute outright (another day, an hour apart), or of a card not there: the check's error, no flag.
      else counts.checkClaimsRefuted++;
    }
  }
  excluded.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  // 6. The flags (e47f47f): only what is left once every attempt is spent, each with what was tried.
  for (const [k, card] of out.entries()) {
    const flags: CardFlag[] = [];
    // Run 21's ruling J: what is no defect, a merge on evidence or a festival's whole, a start a search found that the
    // check did not dispute, is a note on the card, outside "N need a look".
    const notes: CardFlag[] = [];
    const disputed = unresolved.get(card.id)?.tried.includes("check times") ?? false;
    // A poster says the card as checked (plan 90d8eab): made again when the check changed its words (Swing Night's 7p to 8p).
    if (card.image?.source === "poster") {
      const words = posterOf(card, materials[card.id]);
      if (JSON.stringify(words) !== posteredWith.get(card.id)) {
        const poster = words ? posterMaker(deps) : null;
        const remade = poster ? await poster(words!).catch(() => null) : null;
        // Not to be made again: its sketch, never a poster saying what the check changed.
        const bytes = remade ?? (await sketchFor(deps, counts, card.title, card.blurb));
        if (bytes) {
          writeFileSync(card.image.path, Buffer.from(bytes.base64, "base64"), { mode: 0o600 });
          card.image = { ...card.image, width: bytes.width, height: bytes.height, source: remade ? "poster" : "generated" };
          if (remade) counts.postersRemade++;
          else counts.picturesPostered--;
        }
      }
    }
    // Pictures later, the sketch or poster is finishPictures', but every picture to be had was sought here: raised now.
    const drawing = card.image ? card.image.from === "generated" : deps.pictures === "later";
    const postered = card.image ? card.image.source === "poster" : posterOf(card, materials[card.id]) !== null;
    if (drawing) flags.push({ kind: postered ? "picture-poster" : "picture-drawn", reason: "no picture of it was to be had", tried: triedOf.get(card.id) ?? [] });
    const rankNote = rankSaid.get(card.id);
    if (rankNote) notes.push({ kind: "times-rank", reason: rankNote, tried: ["own page", "ticket page"] });
    if (card.startEvidence) (disputed ? flags : notes).push({ kind: "time-search-only", reason: `its start was found only by a search, on ${card.startEvidence.url}`, tried: ["pages", "occurrences", "search"] });
    // Some performances sold out, not all: said on row 1's tickets link, once every rebuild of row 1 is done.
    if (card.soldOutSome && card.row1) card.row1 = withSoldOutSome(card.row1, card.soldOutSome);
    // A standing card shown its repeat on its day's label, which every page prints.
    if (card.recurs) card.dayLabel = withRepeat(card.dayLabel, card.recurs);
    // A place given only on asking is a note, never a look (the manager's ruling, f5f04e7): a private address is no gap.
    if (instructedOf[outFrom[k]!]) notes.push({ kind: "place-instruction", reason: "its place is given only on asking: not looked up", tried: [] });
    else if (card.place && card.place.inCity === null) flags.push({ kind: "place-unchecked", reason: deps.place ? "its place's lookup gave no answer" : "no place lookup is wired", tried: deps.place ? ["lookup"] : [] });
    const merged = mergedInto.get(card.id);
    const again = joinedAgain.get(card.id);
    if (wholeOf[outFrom[k]!] || merged || again) {
      const joined = [...(again ? [`matching again joined ${again.join("; ")}`] : []), ...(merged ? [`the check joined ${merged.join("; ")}`] : [])];
      notes.push({ kind: "merged", reason: joined.length ? joined.join("; ") : "a festival's parts are joined to it", tried: [] });
    }
    const gap = noOwnPage.get(card.id);
    if (gap) flags.push({ kind: "no-own-page", reason: `no page of its own was found: ${!card.primaryUrl ? "it has no main link" : card.primaryFrom === "venue-site" ? "its venue's site is its main link" : "its venue's or organiser's page is its main link"}`, tried: gap.tried });
    const skippedWhy = browseSkippedAt.get(outFrom[k]!);
    if (gap && skippedWhy !== null) counts.browseSkipped = tallied(counts.browseSkipped, skippedWhy ?? "own-at-hunt");
    const u = unresolved.get(card.id);
    if (u) flags.push({ kind: "check-unresolved", reason: u.reasons.join("; "), tried: u.tried });
    if (flags.length) card.flags = flags;
    for (const f of flags) counts.flagsRaised = tallied(counts.flagsRaised, f.kind);
    if (notes.length) card.notes = notes;
    for (const n of notes) counts.notesRaised = tallied(counts.notesRaised, n.kind);
  }
  counts.happenings = out.length;

  say("lay out");
  const originOf = (url: string | undefined) => {
    try {
      return url ? new URL(url).origin : null;
    } catch {
      return null;
    }
  };
  const icons: IssueIcon[] = [];
  const iconOf = new Map<string, Buffer>();
  // Each icon kept so far, by its bytes, to the curator it is: a later curator's the same is refused.
  const iconBy = new Map<string, string>();
  for (const { source } of inputs) {
    if (source.id === PICKS_SOURCE) continue;
    let duplicated = false;
    const mark = (png: Buffer) => platformMark(png, deps.platformMarks);
    const another = (png: Buffer): boolean => {
      const first = iconBy.get(png.toString("base64"));
      if (first && !duplicated) counts.iconsDuplicated = [counts.iconsDuplicated, `${first} = ${source.id}`].filter(Boolean).join(", ");
      if (first) duplicated = true;
      return first !== undefined;
    };
    let bytes = deps.files.readIcon(source.id);
    if (bytes && blankIcon(bytes)) {
      counts.iconsBlank++;
      bytes = null;
    } else if (bytes && mark(bytes)) {
      counts.iconsPlatform!++;
      bytes = null;
    } else if (bytes && another(bytes)) bytes = null;
    if (bytes) counts.iconsCached++;
    else if (challenged === null) {
      const profile = deps.registry.profile(source.profile);
      const home = originOf(source.home);
      const site = originOf(siteOf(source));
      const capture = typeof deps.files.latestCapture === "function" ? deps.files.latestCapture(source.id) : null;
      const declared = capture && "icon" in capture && typeof capture.icon === "string" && /^https?:\/\//i.test(capture.icon) ? capture.icon : null;
      // The source's own `icon` in config, for one whose capture declares none (the manager's ruling on run 45).
      const tries = [...new Set([home && `${home}/favicon.ico`, source.icon, declared, site && `${site}/favicon.ico`].filter((url): url is string => !!url))];
      let failure: string | null = null;
      // The declared icon as its page loaded it (picture 0 of this weekend's capture), before any fetch (the manager's
      // ruling on run 45: Cloudflare answers bmoreart's to the asset route 403, never to its own page).
      const loaded = declared && typeof deps.files.readPicture === "function" ? deps.files.readPicture(weekend.fri, source.id, 0, declared) : null;
      if (loaded) {
        const png = await deps.reencode(loaded.bytes, loaded.contentType, ICON_SIDE, 1, undefined, "image/png");
        const blank = png ? blankIcon(Buffer.from(png.base64, "base64")) : false;
        if (blank) counts.iconsBlank++;
        const platform = png && !blank ? mark(Buffer.from(png.base64, "base64")) : null;
        if (platform) counts.iconsPlatform!++;
        const same = png && !blank && !platform ? another(Buffer.from(png.base64, "base64")) : false;
        if (png && !blank && !platform && !same) {
          bytes = Buffer.from(png.base64, "base64");
          counts.iconsFromPage++;
        } else failure = `${hostOf(declared) ?? declared}: its page's icon ${blank ? "blank" : platform ? platform : same ? `${iconBy.get(png!.base64)}'s` : "undecodable"}`;
      }
      for (const url of profile && !bytes ? tries : []) {
        const got = await fetchAsset(deps.registry, profile!, url).catch((error: unknown) => ({ kind: "unavailable" as const, reason: error instanceof Error ? error.message : String(error), status: 0 }));
        const image = got.kind === "asset" && got.body.length > 0 && /^image\//i.test(got.contentType);
        const png = image ? await deps.reencode(got.body, got.contentType, ICON_SIDE, 1, undefined, "image/png") : null;
        const blank = png ? blankIcon(Buffer.from(png.base64, "base64")) : false;
        if (blank) counts.iconsBlank++;
        const platform = png && !blank ? mark(Buffer.from(png.base64, "base64")) : null;
        if (platform) counts.iconsPlatform!++;
        const same = png && !blank && !platform ? another(Buffer.from(png.base64, "base64")) : false;
        if (png && !blank && !platform && !same) {
          bytes = Buffer.from(png.base64, "base64");
          break;
        }
        failure ??= `${hostOf(url) ?? url}: ${got.kind !== "asset" ? got.reason : got.body.length === 0 ? "empty" : !image ? `not an image (${got.contentType})` : blank ? "blank" : platform ? platform : same ? `${iconBy.get(png!.base64)}'s` : "undecodable"}`.slice(0, 200);
      }
      if (bytes) {
        writeFileSync(deps.files.iconPath(source.id), bytes, { mode: 0o600 });
        counts.iconsFetched++;
      } else {
        counts.iconsFailed++;
        counts.iconFailure![source.id] = failure ?? (profile ? "no address to try" : `no profile ${source.profile}`);
      }
    }
    if (bytes) {
      iconOf.set(source.id, bytes);
      iconBy.set(bytes.toString("base64"), source.id);
    }
    icons.push({ source: source.id, label: source.label, initials: initialsOf(source.label), questionable: (source.curated ?? "yes") !== "yes", data: bytes ? `data:image/png;base64,${bytes.toString("base64")}` : null });
  }
  // BmoreArt Picks: the icon of the source on its site, with a star (17b2e19), in its place in the order; never fetched.
  // Read without it, its own kept icon, which was BmoreArt's byte for byte.
  for (const [at, { source }] of inputs.entries()) {
    if (source.id !== PICKS_SOURCE) continue;
    const parent = inputs.find((other) => other.source.id !== PICKS_SOURCE && registrableOf(siteOf(other.source)) === registrableOf(siteOf(source)))?.source.id;
    const own = parent ? (iconOf.get(parent) ?? null) : deps.files.readIcon(source.id);
    const starred = own ? withStar(own) : null;
    icons.splice(at, 0, { source: source.id, label: source.label, initials: initialsOf(source.label), questionable: (source.curated ?? "yes") !== "yes", data: starred ? `data:image/png;base64,${starred.toString("base64")}` : null });
  }

  const issue: Issue = {
    weekend,
    assembledAt: now().toISOString(),
    sources: inputs.map((input) => {
      const creditUrl = creditUrlOf(input.source, typeof deps.files.readCapture === "function" ? deps.files.readCapture(weekend.fri, input.source.id) : null);
      return { id: input.source.id, label: input.source.label, url: siteOf(input.source), state: input.state, ...(input.source.curated ? { curated: input.source.curated } : {}), ...(creditUrl ? { creditUrl } : {}) };
    }),
    happenings: out,
    excluded,
    icons,
    ...(deps.pictures === "later" ? { pictureStage: "later" as const } : {}),
  };
  // The weekend's standing section, the web issue's alone (3eaf3eb): the record's rows on it, then collation's own.
  // Collation's only when its place is in the city, as a card's must be (plan a0b6a5e); the record's are the owner's.
  const placeInCity = (id: number | null): boolean | null => {
    const row = id === null ? null : (store?.bmoretgifPlaceById?.(id) ?? null);
    return row ? row.state === "placed" && row.geoid === BALTIMORE_CITY_GEOID : null;
  };
  // An unplaced one is left out too (the manager's ruling: VAIPL's virtual Friday), but with no lookup wired, when none
  // is placed and nothing is left out, as cards are not.
  // Each once by its title, as its rule and its listing both name it (the manager's card on run 54: its 18 outside the
  // city were each listed twice, by its listing's venue and its place's name), with the fuller venue of the two.
  const keptOut = new Map<string, { title: string; venue: string | null; outside: boolean }>();
  const inSection = (inCity: boolean | null, title: string, venue: string | null) => {
    if (inCity === true || (inCity === null && !deps.place)) return true;
    const was = keptOut.get(titleKey(title));
    if (!was) {
      counts[inCity === false ? "standingOutsideCity" : "standingUnplaced"]++;
      keptOut.set(titleKey(title), { title, venue, outside: inCity === false });
    } else if ((venue ?? "").length > (was.venue ?? "").length) was.venue = venue;
    return false;
  };
  const keptOutTitles = (outside: boolean) =>
    [...keptOut.values()].filter((o) => o.outside === outside).map((o) => (o.venue ? `${o.title} (${o.venue})` : o.title)).slice(0, STANDING_TITLES).join("; ");
  const placeName = (id: number | null) => (id === null ? null : (store?.bmoretgifPlaceById?.(id)?.name ?? null));
  // A row sighted this make is seen this weekend (card l: Family Game Night's row printed run 57's lastSeen).
  const seenNow = new Set([...recordSighted, ...rowSighted]);
  const sightedRepeats = allRepeats.map((r) => (seenNow.has(r.happening_id) && r.happening.last_seen < weekend.fri ? { ...r, happening: { ...r.happening, last_seen: weekend.fri } } : r));
  const fromRules = standingThisWeekend(sightedRepeats, weekend, placeName, (r) => r.decided_by === "record" || inSection(placeInCity(r.happening.place_id), r.happening.title, placeName(r.happening.place_id)));
  const listed = new Set(fromRules.map((s) => titleKey(s.title)));
  const standing = [...fromRules, ...standingSeen.filter((s) => !listed.has(titleKey(s.title)) && inSection(standingInCity.get(s) ?? null, s.title, s.venue))].sort((a, b) => {
    // By its first start, one with none (an irregular row) last; then by title.
    const [x, y] = [a.starts[0] ?? "\uffff", b.starts[0] ?? "\uffff"];
    return x < y ? -1 : x > y ? 1 : a.title.localeCompare(b.title);
  });
  if (standing.length) issue.standing = standing;
  counts.standingSection = standing.length;
  counts.standingOutsideCityTitles = keptOutTitles(true);
  counts.standingUnplacedTitles = keptOutTitles(false);
  // The registry first, so each card names its row (plan 9e332f5): what an edit of it is stored against. A draft's
  // set is kept for its promote instead (plan d4ec37c), each card by the entry it is; a staged make's too (ab2c8f1).
  let registryIds: readonly number[] | null = null;
  const draft = deps.draft ?? null;
  // An entry a check merge emptied is not written (7664a3f): each index mapped to the written set's.
  const writtenAt = new Map<number, number>();
  const writtenSet: BmoretgifRunHappening[] = [];
  out.forEach((h, k) => linkFromAt.set(outRun[k]!, h.primaryFrom ?? null));
  runSet.forEach((entry, at) => {
    if (dropped.has(at)) return;
    // Never a row's own page replaced by the venue's, sponsor's or curator's link its card showed (the manager's card on
    // run 54: Coffintexts' row, the ra.co page run 53's hunt found, read thecompoundbaltimore.com after run 54); one
    // its check called another happening's is replaced.
    const from = linkFromAt.get(at);
    const kept = withoutOwnPage(from ? { primaryFrom: from } : {}) && !rowRefusedAt.has(at) ? rowOwnPage(at, entry.row.primary_url) : null;
    if (kept) {
      entry.row = { ...entry.row, primary_url: kept, sponsor_host: registrableOf(kept) ?? "" };
      counts.rowPagesKept++;
    }
    writtenAt.set(at, writtenSet.length);
    writtenSet.push(entry);
  });
  // The verdicts and titles of this make, the weekend's when it is the issue (a staged make's until its promote).
  if (!deps.degraded && typeof deps.files.writeVerdicts === "function") deps.files.writeVerdicts(weekend.fri, { verdicts: keptNow, titles: [...out.map((h) => h.title), ...excluded.map((x) => x.title)] });
  if (draft !== null || deps.staged) {
    deps.files.writeRegistryInput(weekend.fri, {
      set: writtenSet,
      reread: [...reread],
      cards: [...out.map((h, k) => ({ key: h.id, at: writtenAt.get(outRun[k]!)! })), ...excluded.flatMap((x) => (excludedRun.has(x) ? [{ key: x.id!, at: writtenAt.get(excludedRun.get(x)!)! }] : []))],
      ...(seenNow.size ? { sighted: [...seenNow] } : {}),
      ...(judgedRepeats.some((j) => writtenAt.has(j.at)) ? { repeats: judgedRepeats.filter((j) => writtenAt.has(j.at)).map((j) => ({ at: writtenAt.get(j.at)!, repeat: j.repeat })) } : {}),
    });
    counts.registrySetAside = true;
  } else if (store && deps.degraded) counts.registrySetAside = true;
  else if (store) {
    try {
      const written = store.replaceBmoretgifListingsOn(weekend.fri, writtenSet, { reread: [...reread] });
      registryIds = written.ids;
      counts.registryHappenings = written.ids.length;
      counts.registryListings = written.listings;
      counts.registryDeleted = written.deleted;
      counts.registryOrphans = written.orphans;
      for (const id of seenNow) store.updateBmoretgifHappening?.(id, { last_seen: weekend.fri });
      for (const j of judgedRepeats) {
        const id = writtenAt.has(j.at) ? written.ids[writtenAt.get(j.at)!] : undefined;
        if (id !== undefined) store.saveBmoretgifRepeat?.(id, j.repeat);
      }
    } catch {
      counts.registryWriteFailed = true;
    }
  }
  const rowOf = (at: number | undefined) => {
    const written = at === undefined ? undefined : writtenAt.get(at);
    return registryIds && written !== undefined ? (registryIds[written] ?? null) : null;
  };
  out.forEach((h, k) => (h.registryId = rowOf(outRun[k])));
  for (const x of excluded) x.registryId = rowOf(excludedRun.get(x));
  // The editable stage (plan 9e332f5): the issue as collated and each card's material kept, then the Friday's live
  // edits replayed on it; a degraded run's issue is set aside and never edited.
  let edited = issue;
  // A draft's too, under its own folder: what a promote makes the issue, editable as one.
  if (!deps.degraded || draft !== null) {
    deps.files.writeCollated(weekend.fri, issue);
    for (const [key, material] of Object.entries(materials)) deps.files.writeMaterial(weekend.fri, key, material);
  }
  if (!deps.degraded) {
    if (liveEdits.length > 0) {
      const hashes = Object.fromEntries(Object.entries(materials).map(([key, material]) => [key, materialHash(material)]));
      const replayed = editedIssue(issue, liveEdits, hashes, existsSync);
      edited = replayed.issue;
      counts.editsApplied = replayed.applied;
      counts.editsConflicted = replayed.conflicts;
      counts.editsUnmatched = replayed.unmatched;
      counts.editsSourceChanged = replayed.sourceChanged;
      for (const card of edited.happenings) for (const f of card.flags ?? []) if (f.kind === "source-changed" || f.kind === "conflict") counts.flagsRaised = tallied(counts.flagsRaised, f.kind);
    }
  }
  deps.files.writeIssue(weekend.fri, edited);
  // What no run has asked for in eight weeks is let go (plan daceeb4).
  try {
    if (given.remember !== false && typeof (deps.files as Partial<BmoretgifFiles>).pruneOutputs === "function") counts.outputsPruned = deps.files.pruneOutputs(OUTPUTS_KEPT_MS, now());
  } catch {
    // Pruned next time.
  }
  return { issue: edited, counts };
}

/**
 * A record's name in `searches/`: a draft's prefixed with its run id, so it never replaces the issue's; a degraded
 * run's marked so (plan 87860cc).
 */
function searchName(deps: Pick<CollateDeps, "degraded" | "draft">, name: string, n?: number): string {
  const draft = deps.draft ?? null;
  const marked = draft !== null ? `draft-${draft}-${name}` : deps.degraded ? `${name}-degraded` : name;
  return n === undefined ? marked : `${marked}-${n}`;
}

/**
 * A promoted draft's cards given their registry rows (plan d4ec37c): `ids` are what replaceBmoretgifListingsOn
 * answered for the draft's kept set, in its order; each card, and each one left out that the run recorded, takes the
 * row of the entry it was. The issue is not changed; a new one is returned.
 */
export function registryIdsOnto(issue: Issue, input: RegistryInput, ids: readonly number[]): Issue {
  const at = new Map(input.cards.map((c) => [c.key, c.at]));
  const row = (key: string | undefined) => {
    const k = key === undefined ? undefined : at.get(key);
    return k === undefined ? null : (ids[k] ?? null);
  };
  return {
    ...issue,
    happenings: issue.happenings.map((h) => ({ ...h, registryId: row(h.id) })),
    ...(issue.excluded ? { excluded: issue.excluded.map((x) => ({ ...x, registryId: row(x.id) })) } : {}),
  };
}

/** One way to gather a picture before a drawing (fba954c), and the count it adds to when it gives one. */
interface Gathering {
  count: "picturesGatheredSponsor" | "picturesGatheredPage" | "picturesGatheredSearch" | "picturesFromPerformer" | "picturesFromTrailer" | "picturesFromCheckPage";
  run: () => Promise<Candidate[]>;
}

/** A gathering step as a card's `tried` names it. */
const GATHERED: Record<Gathering["count"], string> = {
  picturesGatheredSponsor: "sponsor",
  picturesGatheredPage: "page og",
  picturesGatheredSearch: "own-page search",
  picturesFromPerformer: "performer",
  picturesFromTrailer: "trailer",
  picturesFromCheckPage: "check's own page",
};

/** A page read's pictures as candidates: its picture for sharing, then its own, with the bytes its tab kept. */
function pagePictures(got: Extract<Read, { kind: "read" }>, source: string, profile: string): Candidate[] {
  const loaded = (image: TgifImage) => got.pictures.find((p) => p.n === image.n && p.url === image.src);
  return [
    ...(got.page.ogImage ? [{ image: { n: 0, src: got.page.ogImage, alt: "", width: 0, height: 0 }, from: "primary" as const, source, profile }] : []),
    ...got.page.images.map((image): Candidate => {
      const picture = loaded(image);
      return { image, from: "primary", source, profile, ...(picture ? { loaded: { bytes: Buffer.from(picture.base64, "base64"), contentType: picture.contentType } } : {}) };
    }),
  ];
}

export function ownPagePrompt(title: string, venue: string | null, address: string | null, weekend: Weekend, start: string | null = null, words = ""): { system: string; user: string } {
  return {
    system: [
      `You find the web page of one happening in Baltimore on the weekend of ${dayName(weekend.fri)}. Search for its organiser's or its venue's page for this event: the venue's calendar entry or event page for that date, the organiser's page for it, or a performer's page announcing this date.`,
      "Search by the venue and the date first, then by the performers the listing names.",
      "Write the page's URL alone on one line: its web address, starting with https://, never a street address, a venue's calendar, events list or home page, or a search's own redirect. Write NONE if no page you find is this happening's own: never a listings site, a ticket checkout, a sign-in page, or another date's page.",
    ].join("\n"),
    user: [
      `Happening: ${title}`,
      ...(venue ? [`Venue: ${venue}`] : []),
      ...(address ? [`Address: ${address}`] : []),
      ...(start ? [`When: ${whenOf(start)}`] : []),
      ...(words ? [`The listing: ${words.replace(/\s+/g, " ").trim().slice(0, 600)}`] : []),
    ].join("\n"),
  };
}

/** The most of one curator's weekend starts said in its "Listed" line. */
export const LISTED_STARTS = 8;

/**
 * How a happening's curators list it (run 14, ruling A): where its day and time came from when the listing's words do
 * not say them, a curator's page by where the listing sits, a calendar by its fields. One line a curator, its weekend
 * starts, and its end when it is the same day.
 */
export function listedLines(members: readonly { source: Pick<BmoretgifSource, "label" | "kind">; listing: Pick<Listing, "start" | "end" | "weekendStarts"> }[], weekend: Weekend): string[] {
  const ours = [weekend.fri, weekend.sat, weekend.sun];
  const lines: string[] = [];
  for (const { source, listing } of members) {
    // Every start this weekend (run 24: a fourth, Sat 8p, cut from the line, was called unlisted); at most LISTED_STARTS.
    const starts = (listing.weekendStarts?.length ? listing.weekendStarts : [listing.start]).filter((s) => ours.includes(s.slice(0, 10))).slice(0, LISTED_STARTS);
    // Run 21: Early Voting, listed from Thursday, was called wrong for showing its weekend days.
    const before = listing.start.slice(0, 10) < weekend.fri && (!listing.end || listing.end.slice(0, 10) >= weekend.fri);
    if (!starts.length && before) {
      const line = `Listed ${source.kind === "ics" ? `in ${source.label}'s calendar` : `by ${source.label}`} from ${whenOf(listing.start)}, before this weekend${listing.end ? `, through ${whenOf(listing.end).split(", ").slice(0, 3).join(", ")}` : ""}`;
      if (!lines.includes(line)) lines.push(line);
      continue;
    }
    if (!starts.length) continue;
    const end = listing.end && listing.end.length >= 16 ? listing.end : null;
    const said = starts.map((s) => `${whenOf(s)}${end && end.slice(0, 10) === s.slice(0, 10) && end > s ? ` to ${whenOf(end).split(", ").pop()}` : ""}`).join("; ");
    const line = `Listed ${source.kind === "ics" ? `in ${source.label}'s calendar` : `by ${source.label}`} for ${said}`;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines.slice(0, 6);
}

/** "Saturday, October 24, 2026, 7:00 PM", or the day alone for a start with no clock. */
function whenOf(start: string): string {
  const day = new Date(`${start.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  if (start.length < 16) return day;
  const [h, m] = start.slice(11, 16).split(":").map(Number) as [number, number];
  return `${day}, ${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** A YouTube video's id, from a watch, short or embed address; null for any other. */
export function youTubeId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^(www|m)\./, "");
    const id = host === "youtu.be" ? u.pathname.slice(1) : host === "youtube.com" ? (u.searchParams.get("v") ?? /^\/(?:shorts|embed|live)\/([^/]+)/.exec(u.pathname)?.[1] ?? null) : null;
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** A site's home page, from any page of it. */
function siteRoot(url: string): string | null {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return null;
  }
}

/** A page read through the reading path, or why not. */
/**
 * Its venue's own site's homepage (run 36's Swing Night: mobtownballroom.com for Mobtown Ballroom), among the hosts its
 * description's search read and its links lead to: the one named as the venue is, a leading "the" aside; else null.
 */
export function venueHomepage(venues: readonly (string | null | undefined)[], hosts: readonly (string | null)[]): string | null {
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^the/, "");
  const names = venues.filter((v): v is string => Boolean(v)).map(squash).filter((n) => n.length >= 4);
  const host = hosts.map((h) => (h ?? "").toLowerCase().replace(/^www\./, "")).find((h) => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(h) && names.includes(squash(h.split(".")[0]!)));
  return host ? `https://${host}/` : null;
}

type Read = { kind: "read"; page: TgifExtracted & { bytes: number; truncated: boolean }; pictures: readonly PagePicture[] } | { kind: "paced" } | { kind: "stopped" } | { kind: "failed"; why?: string };

/** A source this make re-read and found covering the weekend (c73c40a): ok with its listings, or empty. */
/**
 * Where a reader credits a curator for this weekend's leads (plan 9987ed3): the page its capture landed on when that
 * is a reader's page (an article, a listings page, an rss source's post, a public Google Calendar's own view), else
 * its `home`; undefined when neither is. A newsletter's mail and an ICS feed have no page of their own.
 */
export function creditUrlOf(source: Pick<BmoretgifSource, "home">, capture: SourceCapture | null): string | undefined {
  const landed = (() => {
    if (!capture) return null;
    if (!("finalUrl" in capture)) {
      const id = capture.kind === "gcal" ? calendarIdOf(capture.url) : null;
      return id ? `https://calendar.google.com/calendar/embed?src=${encodeURIComponent(id)}` : null;
    }
    // A newsletter's page is its configured address, never read; an rss source with no post landed on its feed.
    return capture.kind === "newsletter" ? null : capture.finalUrl;
  })();
  if (landed && readerPage(landed)) return landed;
  return source.home && readerPage(source.home) ? source.home : undefined;
}

/** How long a curator's event page read by one make is taken by the Friday's later ones without a read (6ed2851). */
export const DETAIL_REUSE_MS = 24 * 60 * 60 * 1000;

const rereadIt = (input: CollateInput): boolean => (input.state === "ok" && input.listings !== null) || input.state === "empty";

/** Each chosen source this make did not re-read whose last read of this weekend found listings, with them. */
function carriedListings(inputs: readonly CollateInput[], files: Pick<BmoretgifFiles, "readListings">, friday: string): Map<string, ListingsFile> {
  const out = new Map<string, ListingsFile>();
  for (const input of inputs) {
    if (rereadIt(input)) continue;
    try {
      const kept = files.readListings(friday, input.source.id);
      if (kept && kept.listings.length > 0) out.set(input.source.id, kept);
    } catch {
      // None carried.
    }
  }
  return out;
}

/** An earlier listing of this Friday, as the registry keeps it: its row, its happening and that happening's place. */
export interface EarlierListing {
  listing: BmoretgifListing;
  happening: BmoretgifHappening;
  place: Pick<BmoretgifPlace, "name" | "formatted_address"> | null;
}

/**
 * A source's earlier listings of this Friday that its read no longer lists, carried (the manager's ruling on run 49):
 * only one begun before the read (`read`, local wall time; a day with no time on or before its day), never one the
 * read's own words call cancelled or postponed, and one per happening. Rebuilt from the registry: the happening's
 * title, the listing's times and words, its place's name and address, and its links (the listing's, the happening's
 * page and ticket page), marked carried by the clock.
 */
export function clockCarried(earlier: readonly EarlierListing[], current: readonly Listing[], read: string, text: string): Listing[] {
  const plain = (s: string) => plainWords(s).replace(/[^\p{L}\p{N} ]/gu, "");
  const listed = new Set(current.flatMap((l) => [plain(l.title), ...l.primaryUrls.map((u) => withoutTracking(u.url))]));
  const said = plainWords(text);
  const out: Listing[] = [];
  const seen = new Set<number>();
  for (const { listing, happening, place } of earlier) {
    if (!listing.start || !(listing.start < read) || seen.has(happening.id)) continue;
    const title = happening.title;
    const links = [...new Set([listing.url, happening.primary_url, happening.ticket_url].filter((u): u is string => Boolean(u)).map(withoutTracking))];
    if (listed.has(plain(title)) || (listing.excerpt && listed.has(plain(listing.excerpt))) || links.some((u) => listed.has(u))) continue;
    const at = said.indexOf(plainWords(title));
    if (at >= 0 && /cancel|postpon/.test(said.slice(at, at + plainWords(title).length + 200))) continue;
    seen.add(happening.id);
    out.push({
      title,
      start: listing.start,
      end: listing.end || null,
      venue: place?.name ?? null,
      address: place?.formatted_address ?? null,
      primaryUrls: links.map((url, k) => ({ n: k + 1, url })),
      images: [],
      sourceText: listing.excerpt ?? title,
      oneWeekend: happening.kind === "one-weekend",
      carried: "clock",
    });
  }
  return out;
}

/**
 * The sources whose earlier listings collation carries into this make (plans c73c40a, 769d35a): the one rule, which
 * the degraded decision (assemble.ts, before collation runs) counts as covered.
 */
export function carriedSources(inputs: readonly CollateInput[], files: Pick<BmoretgifFiles, "readListings">, friday: string): string[] {
  return [...carriedListings(inputs, files, friday).keys()];
}

/** A tally as a run's counts say it, "uncited 2, none 1", with one more of `key`: the most first. */
export function tallied(tally: string, key: string): string {
  const parts = new Map(
    tally
      .split(", ")
      .filter(Boolean)
      .map((part) => [part.slice(0, part.lastIndexOf(" ")), Number(part.slice(part.lastIndexOf(" ") + 1))] as [string, number]),
  );
  parts.set(key, (parts.get(key) ?? 0) + 1);
  return [...parts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([k, n]) => `${k} ${n}`).join(", ");
}

/**
 * Why a searched own page was refused (0f92a0e: 43 of run 12's 44 gave no read, and nothing said why): its answer
 * said NONE or named no web address, or a flow or a curator's page; or, read, it could not be read, or did not name
 * the happening, or named no day of this weekend (run 16's ruling: the read is the gate, not the search's citations).
 */
export type OwnPageRefusal = "none" | "uncited" | "no-address" | "flow" | "curator" | "general" | "redirect-unresolved" | "unread" | "not-this-happening" | "no-date" | "list" | "not-this-performer" | "no-image";

/** The host a grounding chunk's redirect is on: never a site, as a statement's source (backedStatements). */
export const GROUNDING_REDIRECT_HOST = "vertexaisearch.cloud.google.com";

/**
 * The web address a search answer names, to be read, or why none is: any http(s) address that is not a flow (a ticket
 * checkout, a sign-in) or a curator's own page. A made-up one fails at the read (run 16: 44 of 68 good addresses had
 * been refused for want of a citation).
 */
/** The most own-page hunts through the owner's Chrome in one make (the manager's ruling of 2 November). */
export const BROWSE_OWN_PAGE_CAP = 45;

/** What the own-page hunt's answer must be (POST /api/browse's --json-schema). */
export const BROWSE_OWN_PAGE_SCHEMA = {
  type: "object",
  properties: {
    ownPageUrl: { type: ["string", "null"], description: "the address of this one happening's own page, null when none was found" },
    startsAt: { type: ["string", "null"], description: "its start as that page states it, YYYY-MM-DDTHH:MM local time" },
    endsAt: { type: ["string", "null"], description: "its end as that page states it, or null" },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
  },
  required: ["ownPageUrl", "startsAt", "confidence"],
  additionalProperties: false,
};

/** The own-page hunt's words: the happening as its card knows it, and what its own page is. */
export function browseOwnPagePrompt(h: Pick<IssueHappening, "title" | "start" | "venue" | "address" | "blurb">, site: string | null = null): string {
  return [
    `Find the own web page of one happening in Baltimore: "${h.title}", ${whenOf(h.start)}${h.venue ? `, at ${h.venue}` : ""}${h.address ? ` (${h.address})` : ""}.`,
    ...(h.blurb ? [`What its listing says: ${h.blurb}`] : []),
    // Run 58 (card r, worker one's report on its 35 calls): three wrong domains typed before andiemusiklive.com, five
    // guessed paths at saintjamesacademy.org while its home page's menu linked the page; page text reads carry no links.
    ...(site ? [`The venue's site is ${site}; start there.`] : []),
    "Reach pages by following links from the venue's pages and from the pages you open; never type an address you guessed.",
    "If reading a page's text fails or shows no links, read the page's links instead (read_page).",
    "If an events page shows another site's ticket list in a frame, open that list's own address.",
    "Its own page is the organiser's, the venue's or the performer's page for this one event, or its ticket page when that is all there is; never a guide, a calendar of many events, a social media post or a search page.",
    "Open the page and make sure it names this happening on this date before you answer. Answer its address, its start and end as the page states them (YYYY-MM-DDTHH:MM, local time), and how sure you are; null when you find no such page.",
  ].join("\n");
}

/** A curator's link to an organiser's page for it (d5003cb). */
const LEARN_MORE = /\b(learn more|more info(?:rmation)?|event details|details here|organi[sz]er'?s? (?:site|page))\b/i;
/** A site's events list, as its links name it. */
export const EVENTS_LINK = /\b(events?|calendar|shows?|what'?s[ -]on|upcoming|schedule)\b/i;
/** A form taking RSVPs (d5003cb: the candle workshop's Google Form). */
const FORM_HOST = /^https?:\/\/(?:docs\.google\.com\/forms|forms\.gle|airtable\.com\/(?:app|shr)|[a-z0-9-]+\.typeform\.com|tally\.so|jotform\.com)/i;
export const sameHost = (a: string, b: string) => registrableOf(a) !== null && registrableOf(a) === registrableOf(b);

/**
 * A happening's own block on a list page (the manager's rulings fa47d4e and d5003cb: zenwest-baltimore.com's events page,
 * atlanticbeecompany.com/events): a line naming it, by most of its title's words or two of its acts, and the lines
 * after it up to the next item (the next line with a date, less the title line before it; eight lines at most),
 * holding a day of this weekend. On a list that dates each item above its title (the manager's card on run 54:
 * shows.waxatlas.com, "SATURDAY 11/07/2026 · 7:00 pm" over Cold Vein's line, its price and "ATD" under it, then
 * Sunday's show), its date is the one above and it ends at the next date. Its words, and the links it marks (⟦n⟧).
 * Null for none.
 */
export function happeningBlock(text: string, title: string, acts: readonly string[], weekend: Weekend): { text: string; links: number[] } | null {
  const words = contentWords(title);
  const lines = text.split("\n");
  const days = new Set([weekend.fri, weekend.sat, weekend.sun]);
  const year = Number(weekend.fri.slice(0, 4));
  const names = (line: string) => {
    const said = new Set(contentWords(line));
    const titled = words.length > 0 && words.filter((w) => said.has(w)).length >= Math.max(1, Math.ceil(words.length * 0.6));
    const acted = acts.filter((a) => line.toLowerCase().includes(a.toLowerCase())).length >= 2;
    return titled || acted;
  };
  const dateLine = (line: string) => datesIn(line, year).length > 0;
  // Nothing but its marks or a clock time ("7:00 pm"): what lies between an item's date and its title.
  const bare = (line: string) => /^\s*(?:\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)?\s*$/i.test(line.replace(/⟦(img )?\d+⟧/g, " "));
  for (let i = 0; i < lines.length; i++) {
    if (!names(lines[i]!)) continue;
    let dated = dateLine(lines[i]!);
    // Dated above its title: a date over it with only marks and a time between, and words of its own under it before
    // the next date (an item dated under its title has its date there first).
    let above = i - 1;
    while (above >= 0 && bare(lines[above]!) && !dateLine(lines[above]!)) above--;
    let next = i + 1;
    while (next < lines.length && bare(lines[next]!) && !dateLine(lines[next]!)) next++;
    // A title dated itself (Wax Atlas's "SUN 10.25 – Miss Malaria", read since run 55) is so when the date above is its.
    const datedAbove = above >= 0 && dateLine(lines[above]!) && next < lines.length && !dateLine(lines[next]!) && (!dated || datesIn(lines[above]!, year).some((d) => datesIn(lines[i]!, year).includes(d)));
    const block: string[] = datedAbove ? lines.slice(above, i + 1) : [lines[i]!];
    const head = block.length - 1;
    for (let j = i + 1; j < lines.length && block.slice(head).filter((l) => l.trim()).length < 8; j++) {
      const line = lines[j]!;
      if (dateLine(line)) {
        // The next item's date, its title above it.
        if (datedAbove) break;
        if (dated) {
          // The next item's date: its title, the last line kept, is not this one's.
          while (block.length > 1 && !block.at(-1)!.trim()) block.pop();
          if (block.length > 1) block.pop();
          break;
        }
        dated = true;
      }
      block.push(line);
    }
    const said = block.join("\n");
    if (!datesIn(said, year).some((d) => days.has(d))) continue;
    return { text: said.trim(), links: [...said.matchAll(/⟦(\d+)⟧/g)].map((m) => Number(m[1])) };
  }
  return null;
}

export function ownPageVerdict(answer: Pick<GroundedAnswer, "text">, curators: ReadonlySet<string>, oneEvent = true): { url: string } | { why: OwnPageRefusal; list?: string } {
  if (/^\s*NONE\b/i.test(answer.text)) return { why: "none" };
  const url = answerUrl(answer.text);
  if (!url || !registrableOf(url)) return { why: "no-address" };
  if (isFlow(url)) return { why: "flow" };
  if (onDomains(url, curators)) return { why: "curator" };
  // A venue's calendar, events list or home page is never this one event's page (run 17: 11 of 43).
  // Its address kept: read once as the organiser's list (the Peace Vigil ruling, part 2), never as its own page.
  if (oneEvent && generalPage(url)) return { why: "general", list: url };
  return { url };
}

/**
 * Whether a search's citations or sources may carry an address's domain: one does, by its page or its title (a domain,
 * for grounding), or one is a grounding redirect not resolved, whose page is unknown (run 18's fallback reads those).
 */
export function citedDomain(answer: Pick<GroundedAnswer, "citations" | "sources">, url: string): boolean {
  const site = registrableOf(url);
  if (!site) return false;
  const all = [...(answer.citations ?? []), ...(answer.sources ?? [])];
  if (all.some((c) => isGroundingRedirect(c.uri) && !(c.url && !isGroundingRedirect(c.url)))) return true;
  return all.some((c) =>
    [c.url, c.uri, c.title && /^[\w.-]+\.[a-z]{2,}$/i.test(c.title) ? `https://${c.title}` : null].some((u) => u && !isGroundingRedirect(u) && registrableOf(u) === site),
  );
}

/** The first web address an answer names, its trailing punctuation dropped. */
const answerUrl = (text: string): string | undefined => /https?:\/\/[^\s<>"')\]]+/.exec(text)?.[0]?.replace(/[.,;:]+$/, "");

/** At most this many of a search's own source redirects resolved when the address it named fails (run 18, ruling G). */
export const MAX_SOURCE_REDIRECTS = 5;

/** A search's own grounding redirect handed back as its answer (run 17: 14), to be resolved by its Location alone. */
export const isGroundingRedirect = (url: string): boolean => {
  try {
    return new URL(url).hostname.toLowerCase() === GROUNDING_REDIRECT_HOST;
  } catch {
    return false;
  }
};

/**
 * A title of several acts' headliner, its first ("Sleeping With Sirens" of "Sleeping With Sirens, Rain City Drive,
 * Shyeye"; "Cold Vein / Beast From The East"); null for a title of one.
 */
export function headlinerOf(title: string): string | null {
  const acts = title.split(/\s*(?:,|\s\/\s|\bw\/)\s*/).filter((act) => contentWords(act).length > 0);
  return acts.length >= 2 ? acts[0]! : null;
}

/**
 * Does this page's title name the happening (run 55: a title of several acts, its headliner; Nevermore Hall's
 * "Sleeping With Sirens: An Ending In Itself Tour" for the card naming three acts)?
 */
const titledFor = (pageTitle: string, title: string): boolean => {
  const headliner = headlinerOf(title);
  return namesHappening(title, pageTitle) || (headliner !== null && namesHappening(headliner, pageTitle));
};

/**
 * A searched page, read: kept only when it names the happening (or its title its headliner) and a day of this weekend,
 * and is no list; else why not. Its address and the happening's acts, when known, say an event's page is no list.
 */
export function ownPageRead(page: { title: string; text: string } | null, title: string, weekend: Weekend, url: string | null = null, acts: readonly string[] = []): OwnPageRefusal | null {
  if (!page) return "unread";
  const words = `${page.title}\n${page.text}`;
  if (!namesHappening(title, words) && !titledFor(page.title, title)) return "not-this-happening";
  const days = [weekend.fri, weekend.sat, weekend.sun];
  const year = Number(weekend.fri.slice(0, 4));
  const named = [...datesIn(words, year), ...[...words.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => m[1]!)];
  if (!named.some((d) => days.includes(d))) return "no-date";
  return listedPage(page, title, year, url, acts) ? "list" : null;
}

/** The other happenings' entries a list must date to be one, besides this one's own. */
export const LIST_ENTRIES = 2;

/** A heading over other happenings than the page's own ("More events from this organizer", "You may also like"). */
const RELATED = /^(?:(?:related|similar|other|more|upcoming|recommended)\s+(?:events?|shows?|happenings|programs|exhibitions)\b.*|you\s+(?:may|might)\s+also\s+like\b.*|related)$/i;

/**
 * Does this address name the happening: its path (numbers aside) two of its title's words, or all of one act's
 * (run 55: MICA's /details/residual-heat/, Maryland Art Place's /villager-hotel-indigo for VILLAGER's talk)?
 */
export function slugNames(url: string, title: string, acts: readonly string[]): boolean {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return false;
  }
  const slug = new Set(contentWords(path.replace(/[-_/.+]+/g, " ")).filter((w) => !/^\d+$/.test(w)));
  if ([...new Set(contentWords(title))].filter((w) => slug.has(w)).length >= 2) return true;
  return acts.some((act) => {
    const words = contentWords(act);
    return words.length > 0 && words.every((w) => slug.has(w));
  });
}

/**
 * A page that is a list of happenings, not this one's own (run 53's Crazy Apes and Cold Vein): its title names another
 * thing, and it dates at least LIST_ENTRIES other entries, each a short line of words naming another happening right
 * above its date. An own page's dates of its performances, one under another, are no entries. Run 55: four own pages
 * so refused for the related events under them; so none is a list when titled by its headliner, at an event's address
 * on a ticket host (Eventbrite's /e/), or at one naming the happening (slugNames), and below a related heading after
 * the happening is named, nothing more is counted.
 */
export function listedPage(page: { title: string; text: string }, title: string, year: number, url: string | null = null, acts: readonly string[] = []): boolean {
  if (titledFor(page.title, title)) return false;
  if (url && (onEventPath(url) || slugNames(url, title, acts))) return false;
  const lines = page.text.split("\n").map((line) => line.replace(/⟦(img )?\d+⟧/g, " ").trim()).filter(Boolean);
  const entries = new Set<string>();
  let named = namesHappening(title, lines[0] ?? "");
  for (let j = 1; j < lines.length; j++) {
    const heading = lines[j - 1]!;
    if (named && RELATED.test(heading)) break;
    named ||= namesHappening(title, lines[j]!);
    if (datesIn(lines[j]!, year).length === 0 || datesIn(heading, year).length > 0 || heading.length > 120 || namesHappening(title, heading)) continue;
    entries.add(heading.toLowerCase());
  }
  return entries.size >= LIST_ENTRIES;
}

/** One search's answer from the headless runner (POST /api/browse's search mode), its answer a grounded call's shape. */
export interface SearchOutcome {
  ok: boolean;
  failure: string | null;
  answer: Pick<GroundedAnswer, "text" | "grounded" | "citations" | "sources"> | null;
  device: string | null;
  steps: number;
  usage?: Record<string, unknown> | null;
  /** The effort and model that answered (card 6), for a search's record. */
  by?: Searcher;
}

/** Who answered a search: the searcher at its effort and model; a search's record says null when the grounded call did. */
export type Searcher = { effort: number; model: string | null };

/** A search's effort by its kind, 1 with none (as run 54 asked every one). */
const searchEffort = (kind: SearchKind | undefined): number => (kind ? SEARCH_EFFORT[kind] : 1);

/** An answer to a search: the grounded call's shape, with the searcher that gave it (none when the grounded call did). */
export type WebAnswer = Pick<GroundedAnswer, "text" | "grounded" | "citations" | "sources"> & { searcher?: Searcher };

/**
 * The searcher counted, each call made (never one reused): its calls, answers, failures and tokens; a failure or an
 * unanswered call is no answer, so the grounded call answers instead and nothing failed is kept.
 */
export function searchCounted(deps: CollateDeps, counts: Pick<Required<CollateOutcome["counts"]>, "searchCalls" | "searchFound" | "searchFailed" | "searchDeclined" | "searchTokens">): CollateDeps {
  if (!deps.search) return deps;
  const search = deps.search;
  return {
    ...deps,
    search: (call) => {
      const running = search(call);
      if (!running) {
        counts.searchDeclined++;
        return null;
      }
      counts.searchCalls++;
      return running
        .catch(() => null)
        .then((outcome) => {
          const usage = outcome?.usage ?? {};
          const tokens = (key: string) => (typeof usage[key] === "number" ? (usage[key] as number) : 0);
          counts.searchTokens = {
            cacheRead: counts.searchTokens.cacheRead + tokens("cache_read_input_tokens"),
            cacheCreation: counts.searchTokens.cacheCreation + tokens("cache_creation_input_tokens"),
            output: counts.searchTokens.output + tokens("output_tokens"),
          };
          if (!outcome?.ok || !outcome.answer) {
            counts.searchFailed++;
            return null;
          }
          counts.searchFound++;
          return outcome;
        });
    },
  };
}

/** The cards after the one composing whose searches start while it does (the runner runs three at once). */
export const SEARCH_AHEAD = 2;

/** Searches started ahead of their cards, by the deps that make them and their call: each taken by the search it is. */
const AHEAD = new WeakMap<object, Map<string, Promise<Awaited<ReturnType<typeof webAnswer>>>>>();
const aheadKey = (call: { system: string; user: string }) => JSON.stringify([call.system, call.user]);

/** A search's answer started ahead for this call (searchesAheadUsed); none when none was started. */
function takenAhead(deps: object, counts: Required<CollateOutcome["counts"]>, call: { system: string; user: string }): Promise<Awaited<ReturnType<typeof webAnswer>>> | undefined {
  const started = AHEAD.get(deps);
  const answer = started?.get(aheadKey(call));
  if (!answer) return undefined;
  counts.searchesAheadUsed++;
  return answer;
}

/** A search started now for a card yet to compose (searchesAhead), its answer kept for that card's search to take. */
export function searchAhead(deps: Pick<CollateDeps, "search" | "describe">, counts: Required<CollateOutcome["counts"]>, call: { system: string; user: string }, kind: SearchKind): Promise<Awaited<ReturnType<typeof webAnswer>>> {
  let started = AHEAD.get(deps);
  if (!started) AHEAD.set(deps, (started = new Map()));
  const known = started.get(aheadKey(call));
  if (known) return known;
  const answer = webAnswer(deps, call, kind).catch(() => null);
  started.set(aheadKey(call), answer);
  counts.searchesAhead++;
  return answer;
}

/**
 * A search's answer: the searcher's, asked with its kind, else the grounded call's (which never sees the kind). The
 * searcher's carries who answered; one kept from before it said so (run 54's) answered at its kind's effort, its
 * model unknown.
 */
export async function webAnswer(deps: Pick<CollateDeps, "search" | "describe">, call: { system: string; user: string }, kind?: SearchKind): Promise<WebAnswer | null> {
  const searched = deps.search ? await (deps.search(kind ? { ...call, kind } : call) ?? null) : null;
  if (searched?.ok && searched.answer) return { ...searched.answer, searcher: searched.by ?? { effort: searchEffort(kind), model: null } };
  return deps.describe ? deps.describe(call) : null;
}

/** A search's record of who answered it (card 6): the searcher at its effort and model, null for the grounded call. */
const searcherOf = (answer: WebAnswer | null) => ({ searcher: answer?.searcher ?? null });

/** What one kind of grounded page search asks, reads and counts (own pages; run 19's performers). */
interface PageSearch {
  /** Its records' name in searches/: ownpage-<n>, performer-<n>. */
  name: "ownpage" | "performer";
  prompt: { system: string; user: string };
  /** A page read kept, or why not. */
  gate: (page: { title: string; text: string; ogImage?: string | null } | null, url: string) => OwnPageRefusal | null;
  /** A venue's calendar or home page refused unread: so for an event's page, not for a performer's own site. */
  oneEvent: boolean;
  counts: { searches: CountKey; reads: CountKey; refused: TallyKey; redirects: CountKey; sourceReads: CountKey };
}
type CountKey = "pictureSearches" | "pictureSearchReads" | "pictureSearchRedirects" | "pictureSearchSourceReads" | "performerSearches" | "performerSearchReads" | "performerSearchRedirects" | "performerSearchSourceReads";
type TallyKey = "pictureSearchesRefused" | "performerSearchesRefused";

const OWN_PAGE_COUNTS: PageSearch["counts"] = { searches: "pictureSearches", reads: "pictureSearchReads", refused: "pictureSearchesRefused", redirects: "pictureSearchRedirects", sourceReads: "pictureSearchSourceReads" };
const PERFORMER_COUNTS: PageSearch["counts"] = { searches: "performerSearches", reads: "performerSearchReads", refused: "performerSearchesRefused", redirects: "performerSearchRedirects", sourceReads: "performerSearchSourceReads" };

/**
 * One page found by one grounded search, read (run 16's ruling: the read is the gate): the address its answer names,
 * its grounding redirect resolved by its Location alone (run 17), refused when it is a flow or a curator's page (and,
 * for one event, a general one), then read once and kept only by the search's gate; when that address fails or is
 * refused at the read, the first page the search grounded on (ruling G). Each search kept in searches/ with its
 * verdict and what its reads found.
 */
async function pageBySearch(
  deps: CollateDeps,
  counts: Required<CollateOutcome["counts"]>,
  readPage: (url: string, withPictures: boolean) => Promise<Read>,
  search: PageSearch,
  title: string,
  weekend: Weekend,
  curators: ReadonlySet<string>,
  withPictures: boolean,
): Promise<{ url: string; got: Extract<Read, { kind: "read" }> } | { url: string; scheduled: ScheduledRow } | { url: string; block: string } | null> {
  if (!deps.describe && !deps.search) return null;
  const c = search.counts;
  counts[c.searches]++;
  const n = counts[c.searches];
  const judged = (text: string) => ownPageVerdict({ text }, curators, search.oneEvent);
  let answer: WebAnswer | null = null;
  try {
    answer = await (takenAhead(deps, counts, search.prompt) ?? webAnswer(deps, search.prompt, search.name));
  } catch {
    answer = null;
  }
  let verdict: ReturnType<typeof ownPageVerdict> | { why: "failed" } = { why: "failed" };
  let redirect: string | null = null;
  if (answer) {
    const named = answerUrl(answer.text);
    if (named && isGroundingRedirect(named)) {
      redirect = named;
      counts[c.redirects]++;
      const destination = await (deps.locate ?? trackerDestination)(named).catch(() => null);
      verdict = destination ? judged(destination) : { why: "redirect-unresolved" };
    } else verdict = judged(answer.text);
    // An own page's address no citation or source of the search carries is the model's guess of a domain (fa47d4e:
    // zenwest.com/events, cited by nothing, while the venue is zenwest-baltimore.com): none found.
    if (search.oneEvent && named && !isGroundingRedirect(named) && "url" in verdict && !citedDomain(answer, verdict.url)) verdict = { why: "uncited" };
  }
  let got: Read | null = null;
  let refused: OwnPageRefusal | null = "why" in verdict ? (verdict.why === "failed" ? null : verdict.why) : null;
  if ("url" in verdict) {
    got = await readPage(verdict.url, withPictures);
    refused = search.gate(got.kind === "read" ? got.page : null, verdict.url);
  }
  // The manager's ruling on run 38's Peace Vigil, part 2: a page answered for one event that is not its own, read and
  // refused at the gate, or a general one read once now (ownPageListReads), is read as the organiser's list: the link
  // on it whose words are its title is its own page, read through the same gate (ownFromList); else its "Regularly
  // Scheduled" row says how often it is held (Homewood Friends' events page). A page that does not answer (the
  // vigil's search named /events-and-announcements/, a 404) is refused as before.
  let scheduled: { url: string; row: ScheduledRow } | null = null;
  let list: Record<string, unknown> | null = null;
  let listed: { url: string; page: Read } | null = null;
  let block: { url: string; text: string } | null = null;
  if (search.oneEvent && "list" in verdict && verdict.list) {
    listed = { url: verdict.list, page: await readPage(verdict.list, false) };
    counts.ownPageListReads++;
  } else if (search.oneEvent && "url" in verdict && refused && got?.kind === "read") listed = { url: verdict.url, page: got };
  if (listed) {
    const { url: at, page } = listed;
    list = { url: at, kind: page.kind };
    if (page.kind === "read") {
      const own = titledOnList(page.page.links, at, title);
      if (own && happeningLevel(own) && !generalPage(own) && !isFlow(own) && !onDomains(own, curators)) {
        const read = await readPage(own, withPictures);
        const why = search.gate(read.kind === "read" ? read.page : null, own);
        list = { ...list, followed: own, kept: why === null, ...(why ? { refused: why } : {}) };
        if (why === null) {
          got = read;
          refused = null;
          verdict = { url: own };
          counts.ownFromList++;
        }
      }
      const row = refused ? scheduledRow(page.page.text, title) : null;
      if (row) {
        scheduled = { url: at, row };
        list = { ...list, scheduled: row.words };
      }
      // Else its block there, its words for the card's material, its main link left as it was (run 53's Crazy Apes).
      const found = refused && !row ? happeningBlock(page.page.text, title, [], weekend) : null;
      if (found) {
        block = { url: at, text: found.text };
        list = { ...list, block: true };
      }
    }
  }
  if ("why" in verdict && verdict.why === "failed") counts[c.refused] = tallied(counts[c.refused], "failed");
  else if (refused) counts[c.refused] = tallied(counts[c.refused], refused);
  else counts[c.reads]++;
  // The address it named failed or was refused at the read (run 18, ruling G: its slugs are often made up): the
  // pages the search grounded on instead, up to MAX_SOURCE_REDIRECTS of its redirects resolved by their Location
  // alone, the first that passes the address test read through the same gate. One read more.
  let fallback: { url: string; read: Record<string, unknown> } | null = null;
  if (answer && "url" in verdict && refused) {
    for (const source of (answer.sources ?? []).filter((s) => isGroundingRedirect(s.uri)).slice(0, MAX_SOURCE_REDIRECTS)) {
      // Resolved once at answer time (b534dc1): its page as `url`; only one still a redirect is asked again.
      const resolved = source.url && !isGroundingRedirect(source.url) ? source.url : null;
      if (!resolved) counts[c.redirects]++;
      const destination = resolved ?? (await (deps.locate ?? trackerDestination)(source.uri).catch(() => null));
      const next = destination ? judged(destination) : null;
      if (!next || !("url" in next) || next.url === verdict.url) continue;
      counts[c.sourceReads]++;
      const again = await readPage(next.url, withPictures);
      const why = search.gate(again.kind === "read" ? again.page : null, next.url);
      fallback = { url: next.url, read: again.kind === "read" ? { kind: "read", title: again.page.title, kept: why === null, ...(why ? { refused: why } : {}) } : { kind: again.kind, ...(again.kind === "failed" && again.why ? { why: again.why } : {}) } };
      if (why) counts[c.refused] = tallied(counts[c.refused], `source ${why}`);
      else {
        counts[c.reads]++;
        got = again;
        refused = null;
        verdict = { url: next.url };
      }
      break;
    }
  }
  try {
    deps.files.writeSearch(weekend.fri, searchName(deps, search.name, n), {
      title,
      ...searcherOf(answer),
      answer: answer ? { text: answer.text, grounded: answer.grounded, citations: answer.citations ?? [], sources: answer.sources ?? [] } : null,
      ...(redirect ? { redirect } : {}),
      verdict,
      ...(fallback ? { fallback } : {}),
      ...(list ? { list } : {}),
      ...("url" in verdict ? { read: got?.kind === "read" ? { kind: "read", title: got.page.title, kept: refused === null, ...(refused ? { refused } : {}) } : { kind: got?.kind ?? "failed", ...(got?.kind === "failed" && got.why ? { why: got.why } : {}) } } : {}),
    });
  } catch {
    // A record, never a reason to fail the issue.
  }
  if ("url" in verdict && !refused && got?.kind === "read") return { url: verdict.url, got };
  if (scheduled) return { url: scheduled.url, scheduled: scheduled.row };
  return block ? { url: block.url, block: block.text } : null;
}

/** A happening's own page by one grounded search, read: kept when it names the happening and a day of this weekend. */
function ownPageBySearch(
  deps: CollateDeps,
  counts: Required<CollateOutcome["counts"]>,
  readPage: (url: string, withPictures: boolean) => Promise<Read>,
  title: string,
  venue: string | null,
  address: string | null,
  weekend: Weekend,
  curators: ReadonlySet<string>,
  start: string | null,
  words: string,
  withPictures: boolean,
  acts: readonly string[],
) {
  return pageBySearch(deps, counts, readPage, { name: "ownpage", prompt: ownPagePrompt(title, venue, address, weekend, start, words), gate: (page, url) => ownPageRead(page, title, weekend, url, acts), oneEvent: true, counts: OWN_PAGE_COUNTS }, title, weekend, curators, withPictures);
}

/**
 * The headliner's own page (run 19: the drawn cards are mostly gigs from text-only listings with no event page
 * anywhere): one grounded search for their official site, Bandcamp or label page; kept when it names them and has a
 * picture for sharing, which is the card's candidate.
 */
export function performerPrompt(performer: string, title: string, venue: string | null, start: string | null): { system: string; user: string } {
  return {
    system: [
      "You find the own web page of one performer playing in Baltimore: their official site, their Bandcamp page, or their label's page for them. Search for it.",
      "Write the page's URL alone on one line: its web address, starting with https://, never a street address, a ticketing or listings site, or a search's own redirect. Write NONE if no page you find is theirs.",
    ].join("\n"),
    user: [`Performer: ${performer}`, `Playing: ${title}${venue ? ` at ${venue}` : ""}${start ? `, ${whenOf(start)}` : ""}`].join("\n"),
  };
}

/** A performer's page read: kept only when it names them and has a picture for sharing; else why not. */
export function performerPageRead(page: { title: string; text: string; ogImage?: string | null; images?: readonly unknown[] } | null, performer: string): OwnPageRefusal | null {
  if (!page) return "unread";
  if (!namesHappening(performer, `${page.title}\n${page.text}`)) return "not-this-performer";
  // Its picture for sharing, else its own (run 21's ruling K: five performers' own sites set none).
  return page.ogImage || (page.images?.length ?? 0) > 0 ? null : "no-image";
}

/** A picture the issue might print: where it was seen, and its bytes when the tab that showed its page kept them. */
interface Candidate {
  image: TgifImage;
  from: "primary" | "secondary";
  source: string;
  profile: string;
  loaded?: { bytes: Buffer; contentType: string };
}

async function choosePicture(
  deps: CollateDeps,
  fetchAsset: typeof fetchViaAsset,
  friday: string,
  id: string,
  title: string,
  blurb: string,
  candidates: Candidate[],
  counts: Required<CollateOutcome["counts"]>,
  preferredCrop: (picture: { from: "primary" | "secondary"; source: string }) => { crop: Crop; id: number } | null = () => null,
  imageNotes: readonly string[] = [],
  gather: readonly Gathering[] = [],
  tried: string[] = [],
  // False, a real picture or none (the check's gathering again, run 34): never a drawing.
  draw = true,
  // A gig's words (plan 90d8eab): its poster in place of a drawing.
  poster: PosterWords | null = null,
): Promise<{ image: IssueImage | null; candidates: IssueCandidate[]; preferences?: number[]; printed?: number; pictureText?: string; log: PictureLog }> {
  const save = (bytes: Reencoded, image: Omit<IssueImage, "path" | "width" | "height">): IssueImage => {
    const path = deps.files.imagePath(friday, id, deps.degraded ? "images.degraded" : "images");
    writeFileSync(path, Buffer.from(bytes.base64, "base64"), { mode: 0o600 });
    return { path, width: bytes.width, height: bytes.height, ...image };
  };
  const drawn = async (): Promise<IssueImage | null> => {
    if (!draw) return null;
    // Pictures later: none drawn now; finishPictures draws it (d4ec37c).
    if (deps.pictures === "later") {
      counts.drawingsDeferred++;
      return null;
    }
    const made = await madeFor(deps, counts, title, blurb, poster);
    return made ? save(made.bytes, { from: "generated", source: made.source }) : null;
  };
  const seen = new Set<string>();
  const undecoded = undecodedFormats(counts);
  const usable: { bytes: Buffer; contentType: string; width: number; height: number; from: "primary" | "secondary"; source: string; thumb: string; src: string }[] = [];
  // Each candidate's fate, kept on the card's material (the manager's card on run 48's picture measurement).
  const considered: PictureLog["considered"] = [];
  const fate = (candidate: Candidate, outcome: PictureLog["considered"][number]["outcome"]) => void considered.push({ src: candidate.image.src.slice(0, 500), from: candidate.from, source: candidate.source, outcome });
  const collect = async (list: readonly Candidate[]) => {
    for (const candidate of list) {
      if (usable.length >= IMAGE_CANDIDATES) {
        fate(candidate, "over-count");
        continue;
      }
      if (seen.has(candidate.image.src)) {
        fate(candidate, "seen");
        continue;
      }
      seen.add(candidate.image.src);
      // A curator's picture whose words name another article or a teaser is no listing's (run 48: the Banner's
      // BAROCOCO tied to "7 things to do in the capital region…", a related article's thumbnail).
      if (candidate.from === "secondary" && teaserAlt(candidate.image.alt)) {
        counts.picturesTeaser++;
        fate(candidate, "teaser");
        continue;
      }
      let got: { body: Buffer; contentType: string } | null;
      if (candidate.loaded) {
        got = { body: candidate.loaded.bytes, contentType: candidate.loaded.contentType };
        counts.picturesFromPage++;
      } else {
        const profile = deps.registry.profile(candidate.profile);
        if (!profile) {
          fate(candidate, "no-profile");
          continue;
        }
        const fetched = await fetchAsset(deps.registry, profile, candidate.image.src).catch(() => null);
        if (!fetched || fetched.kind !== "asset" || !/^image\//i.test(fetched.contentType)) {
          counts.picturesRefused++;
          fate(candidate, "refused");
          continue;
        }
        got = { body: fetched.body, contentType: fetched.contentType };
        counts.picturesFetched++;
      }
      let size = imageSize(got.body);
      if (!size) {
        // A real picture beats a drawing (820a2ca): Chrome decodes what the header reader cannot, and its JPEG is the picture.
        const decoded = await deps.reencode(got.body, got.contentType, 2000, 0.9).catch(() => null);
        if (!decoded) {
          counts.picturesUndecoded++;
          fate(candidate, "undecoded");
          undecoded.set(formatOf(got.body, got.contentType), (undecoded.get(formatOf(got.body, got.contentType)) ?? 0) + 1);
          counts.picturesUndecodedFormats = [...undecoded].sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} ${n}`).join(", ");
          continue;
        }
        got = { body: Buffer.from(decoded.base64, "base64"), contentType: "image/jpeg" };
        size = { type: "jpeg", width: decoded.width, height: decoded.height };
        counts.picturesDecodedByChrome++;
      }
      if (Math.max(size.width, size.height) < MIN_IMAGE_SIDE) {
        counts.picturesSmall++;
        fate(candidate, "small");
        continue;
      }
      if (Math.max(size.width / size.height, size.height / size.width) > MAX_ASPECT) {
        counts.picturesStrip++;
        fate(candidate, "strip");
        continue;
      }
      const thumb = await deps.reencode(got.body, got.contentType, 512, 0.8);
      if (!thumb) {
        counts.picturesThumbFailed++;
        fate(candidate, "thumb-failed");
        continue;
      }
      fate(candidate, "usable");
      usable.push({ bytes: got.body, contentType: got.contentType, width: size.width, height: size.height, from: candidate.from, source: candidate.source, thumb: thumb.base64, src: candidate.image.src });
    }
  };
  await collect(candidates);
  // None usable: gathered where its owner put one, step by step, before a drawing (fba954c).
  if (candidates.length > 0) tried.push("candidates");
  for (const step of gather) {
    if (usable.length > 0) break;
    tried.push(GATHERED[step.count]);
    await collect(await step.run());
    if (usable.length > 0) counts[step.count]++;
  }
  const log = (chooser: PictureLog["chooser"], chosen: string | null): PictureLog => ({ considered, chooser, chosen: chosen ? chosen.slice(0, 500) : null });
  if (usable.length === 0) return { image: await drawn(), candidates: [], log: log("none-usable", null) };
  // Every usable one kept whole, for the page's "another picture" (plan 9e332f5), named by its bytes: an edit that
  // chose one still finds it after a re-assembly, which never writes another picture under its name.
  const kept: IssueCandidate[] = [];
  // Which kept candidate each usable one is, so the check knows the printed one among them (e47f47f).
  const keptAt = new Map<number, number>();
  for (const [at, u] of usable.entries()) {
    const whole = await deps.reencode(u.bytes, u.contentType, 1000, 0.85);
    if (!whole) continue;
    keptAt.set(at, kept.length);
    const named = createHash("sha256").update(whole.base64).digest("hex").slice(0, 12);
    const path = deps.files.imagePath(friday, `${id}-${named}`, deps.degraded ? "candidates.degraded" : "candidates");
    writeFileSync(path, Buffer.from(whole.base64, "base64"), { mode: 0o600 });
    kept.push({ path, width: whole.width, height: whole.height, from: u.from, source: u.source });
  }

  let choice = 0;
  let chooser: PictureLog["chooser"] = usable.length > 1 ? "unanswered" : "only";
  if (usable.length > 1) {
    try {
      const answer = (await deps.ask({
        system:
          [
            "You choose the one picture for a happening's page in a weekly guide, read on a phone held upright: the picture that shows the happening best and reads well small. Prefer the happening's own page's pictures (from: primary) when they are as good. Answer with the picture's number, or null if none is fit to print.",
            ...guidanceLines(imageNotes, []),
          ].join("\n"),
        user: `Happening: ${title}\n\n${usable.map((u, i) => `Picture ${i + 1}: ${u.width}×${u.height}, from ${u.from === "primary" ? "the happening's own page" : `the curator ${u.source}`}`).join("\n")}`,
        schema: IMAGE_SCHEMA,
        images: usable.map((u) => ({ mimeType: "image/jpeg", base64: u.thumb })),
      })) as { choice?: unknown } | null;
      const n = answer?.choice;
      if (n === null) return { image: await drawn(), candidates: kept, log: log("none-fit", null) };
      if (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= usable.length) {
        choice = n - 1;
        chooser = "picked";
      }
    } catch {
      // The model unanswered: the primary's first, which is what the order already puts first.
    }
  }
  const picked = usable[choice]!;
  const printed = keptAt.has(choice) ? { printed: keptAt.get(choice)! } : {};
  // Pictures later: the picture as found, no crop, look or edit (d4ec37c).
  if (deps.pictures === "later") {
    const whole = await deps.reencode(picked.bytes, picked.contentType, 1000, 0.85);
    return whole ? { image: save(whole, { from: picked.from, source: picked.source }), candidates: kept, ...printed, log: log(chooser, picked.src) } : { image: await drawn(), candidates: kept, log: log(chooser, picked.src) };
  }
  // The owner's crop for its sponsor's or curator's pictures first (plan 589b9a4, item 7): the look sees what it kept.
  const preferred = preferredCrop(picked);
  const done = await refinePicture(deps, counts, title, picked.bytes, picked.contentType, preferred);
  // The picture chosen could not be made the card's: the sketch, so no card is without one (316f530).
  if (!done) return { image: await drawn(), candidates: kept, log: log(chooser, picked.src) };
  return { image: save(done.saved, { from: picked.from, source: picked.source, ...(done.crop ? { crop: done.crop } : {}), ...(done.edited ? { edited: true } : {}) }), candidates: kept, ...printed, ...(done.text ? { pictureText: done.text } : {}), ...(preferred ? { preferences: [preferred.id] } : {}), log: log(chooser, picked.src) };
}

/**
 * A chosen picture made the card's (0860600): the owner's crop first, then its text read once, cropped of the
 * edge's cruft, and redundant text left inside blended out by the image model when the frame stays and a second look
 * finds none. Null when it cannot be re-encoded.
 */
async function refinePicture(
  deps: CollateDeps,
  counts: Required<CollateOutcome["counts"]>,
  title: string,
  bytes: Buffer,
  contentType: string,
  preferred: { crop: Crop; id: number } | null,
): Promise<{ saved: Reencoded; crop: Crop | null; edited: boolean; text: string } | null> {
  const picked = { bytes, contentType };
  const whole = await deps.reencode(picked.bytes, picked.contentType, 1000, 0.85, preferred?.crop);
  if (!whole) return null;
  if (preferred) counts.preferencesCropped++;

  // 3b. Its text, read once: the title, what repeats the card's rows, and the crop that drops the edge's cruft.
  const look = await lookAt(deps, counts, title, whole);
  let saved = whole;
  // The look's crop, of what it was shown; and the card's, of the picture as found.
  let looked: Crop | null = null;
  let crop: Crop | null = preferred?.crop ?? null;
  if (look && !isWhole(look.crop)) {
    const both = preferred ? inside(preferred.crop, look.crop) : look.crop;
    const cropped = await deps.reencode(picked.bytes, picked.contentType, 1000, 0.85, both);
    if (cropped) {
      saved = cropped;
      looked = look.crop;
      crop = both;
      counts.imagesCropped++;
    }
  }
  // 3c. Redundant text still inside the crop: blended out by the image model, kept only if the frame is the same and
  // a second look finds no such text; else the crop alone. Crop before inpaint; never invent.
  const remaining = (look?.redundant ?? []).map((box) => within(box, looked ?? WHOLE)).filter((box): box is Crop => box !== null);
  let edited = false;
  if (remaining.length > 0 && !deps.image) counts.imageEditsUnwired++;
  if (remaining.length > 0 && deps.image) {
    const answer = await imageCall(deps, counts, { prompt: editPrompt(remaining), images: [{ mimeType: "image/jpeg", base64: saved.base64 }] });
    const bytes = answer ? await deps.reencode(Buffer.from(answer.base64, "base64"), answer.mimeType, 1000, 0.85) : null;
    const sameFrame = bytes !== null && Math.abs(bytes.width / bytes.height - saved.width / saved.height) <= 0.02 * (saved.width / saved.height);
    const again = sameFrame ? await lookAt(deps, counts, title, bytes!) : null;
    if (sameFrame && again && again.redundant.length === 0) {
      saved = bytes!;
      edited = true;
      counts.imagesEdited++;
    } else if (answer) counts.imagesEditRejected++;
  }
  return { saved, crop, edited, text: look?.text ?? "" };
}

export interface FinishDeps extends Pick<CollateDeps, "files" | "reencode" | "ask" | "image" | "degraded" | "draft" | "progress" | "check" | "poster"> {
  /** The Friday's live edits, replayed on the finished issue; absent for a draft, which has none. */
  store?: Pick<Store, "bmoretgifEditsOn">;
}

/**
 * The image stage over an issue or a draft assembled with pictures later (plans 289b728, d4ec37c): each card's
 * picture as found is made the card's (the look, its crop, an edit), a card with none is drawn, each description is
 * fitted again to its page, and the collated issue is written "done"; then issue.json, the Friday's live edits
 * replayed on it (rewriteIssue) when `store` is given. Through `files`, so a draft's go under its folder
 * (draftFiles). Null when the Friday has no collated issue, or it is not waiting for its pictures.
 */
export async function finishPictures(deps: FinishDeps, friday: string): Promise<{ issue: Issue; counts: Required<CollateOutcome["counts"]> } | null> {
  const collated = deps.files.readCollated(friday);
  if (!collated || collated.pictureStage !== "later") return null;
  const counts = { ...emptyCounts() };
  const all = deps as CollateDeps;
  const issue: Issue = structuredClone(collated);
  for (const [k, card] of issue.happenings.entries()) {
    try {
      deps.progress?.("compose", k, issue.happenings.length);
    } catch {
      // Said, never a reason to fail.
    }
    const imagePath = deps.files.imagePath(friday, card.id, deps.degraded && deps.draft == null ? "images.degraded" : "images");
    const refined = async (bytes: Buffer, from: Pick<IssueImage, "from" | "source">): Promise<IssueImage | null> => {
      const done = await refinePicture(all, counts, card.title, bytes, "image/jpeg", null);
      if (!done) return null;
      writeFileSync(imagePath, Buffer.from(done.saved.base64, "base64"), { mode: 0o600 });
      return { path: imagePath, width: done.saved.width, height: done.saved.height, from: from.from, source: from.source, ...(done.crop ? { crop: done.crop } : {}), ...(done.edited ? { edited: true } : {}) };
    };
    // A gig's poster (plan 90d8eab), else its sketch.
    const drawn = async (): Promise<IssueImage | null> => {
      const made = await madeFor(all, counts, card.title, card.blurb, posterOf(card, deps.files.readMaterial(friday, card.id)));
      if (!made) return null;
      writeFileSync(imagePath, Buffer.from(made.bytes.base64, "base64"), { mode: 0o600 });
      return { path: imagePath, width: made.bytes.width, height: made.bytes.height, from: "generated", source: made.source };
    };
    let image: IssueImage | null = null;
    if (card.image) image = (await refined(readFileSync(card.image.path), card.image)) ?? card.image;
    else {
      image = await drawn();
      // Flagged at collation as what it would be (plan 90d8eab): said as what it is, a poster that could not be made drawn.
      const kind = image?.source === "poster" ? "picture-poster" : "picture-drawn";
      if (image && card.flags) card.flags = card.flags.map((f) => (f.kind === "picture-drawn" || f.kind === "picture-poster" ? { ...f, kind } : f));
    }
    // The picture changed (cropped, edited or drawn): its check's picture question asked again of it, and fixed or
    // flagged as collation does (ruled 86e2dec).
    const changed = image !== null && (image.from === "generated" || image.crop !== undefined || image.edited === true);
    const material = changed ? deps.files.readMaterial(friday, card.id) : null;
    if (image && changed && material) {
      let now: IssueImage = image;
      const flag = (f: CardFlag) => {
        card.flags = [...(card.flags ?? []), f];
        counts.flagsRaised = tallied(counts.flagsRaised, f.kind);
      };
      const looked = { ...card, image: now };
      const { printed, shown, others } = await picturesShown(all, looked, now.from === "generated" ? undefined : material.printed);
      const { verdicts } = await askCheck(all, counts, { ...checkPrompt(looked, material, [], collated.weekend, printed ? others.length : null, others), schema: CHECK_SCHEMA, ...(shown.length ? { images: shown } : {}), stage: "check", happening: looked.id });
      if (!verdicts) {
        counts.checkUnanswered++;
        flag({ kind: "check-unresolved", reason: "the check of its finished picture could not be made", tried: ["check"] });
      } else if (!verdicts.picture.ok && printed && now.from !== "generated" && (verdicts.picture.why === null || (now.source === "trailer" && verdicts.picture.candidate === null))) {
        counts.checkPicturesKept++;
      } else if (!verdicts.picture.ok && printed) {
        const n = verdicts.picture.candidate;
        const other = n !== null && n >= 1 && n <= others.length ? others[n - 1]! : null;
        const another = other ? await refined(readFileSync(other.path), other) : null;
        if (another) {
          now = another;
          counts.checkFixes = tallied(counts.checkFixes, "picture");
        } else if (now.from !== "generated") {
          now = (await drawn()) ?? now;
          if (now.from === "generated") {
            const kind = now.source === "poster" ? "picture-poster" : "picture-drawn";
            counts.checkFixes = tallied(counts.checkFixes, kind);
            // It had a picture, every one found tried before: what was tried now is the check.
            flag({ kind, reason: "no picture of it was to be had", tried: ["check"] });
          }
        }
        // A sketch with no real picture shown to replace it is never wrong in itself (run 14, finding 5).
      }
      image = now;
    }
    const fitted = await fitDescription(deps, counts, card.blurb, image, true);
    card.image = fitted.image;
    card.blurb = fitted.text;
    if (card.image) counts.images++;
  }
  issue.pictureStage = "done";
  deps.files.writeCollated(friday, issue);
  if (deps.store) {
    const replayed = rewriteIssue(deps.files, friday, deps.store.bmoretgifEditsOn(friday));
    return { issue: replayed?.issue ?? issue, counts };
  }
  deps.files.writeIssue(friday, issue);
  return { issue, counts };
}

type CheckCall = Parameters<NonNullable<CollateDeps["check"]>>[0];

/**
 * One check call, through the call that says its tokens when one is wired: its verdicts, null for no usable answer,
 * with why. A call that throws is asked once more (run 22: Trio Sirènes' one call threw, and nothing said why).
 */
async function askCheck(deps: Pick<CollateDeps, "check" | "ask">, counts: Required<CollateOutcome["counts"]>, call: CheckCall, owed = false): Promise<{ verdicts: CheckVerdicts | null; error?: string }> {
  let error = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) counts.checkRetries++;
    counts.checkCalls++;
    try {
      const answered = deps.check ? await deps.check(call) : { json: await deps.ask(call) };
      counts.checkPromptTokens += answered?.usage?.promptTokens ?? 0;
      counts.checkOutputTokens += answered?.usage?.outputTokens ?? 0;
      counts.checkThinkingTokens += answered?.usage?.thinkingTokens ?? 0;
      const verdicts = validCheck(answered?.json);
      if (!verdicts) return { verdicts: null, error: "its answer was not one" };
      // The quote a times verdict owes (run 41's Off the Page), asked for once as a schema miss is.
      return { verdicts: owed && quoteOwed(verdicts) ? await askQuote(deps, counts, call, verdicts) : verdicts };
    } catch (thrown) {
      error = ((thrown as Error)?.message ?? String(thrown)).replace(/\s+/g, " ").slice(0, 160);
    }
  }
  return { verdicts: null, error };
}

/**
 * A check asked once more for the quote its times verdict owed: the new answer when it is one that no longer owes it;
 * else the first, whose reason's quoted phrases are then tried.
 */
async function askQuote(deps: Pick<CollateDeps, "check" | "ask">, counts: Required<CollateOutcome["counts"]>, call: CheckCall, first: CheckVerdicts): Promise<CheckVerdicts> {
  counts.checkQuoteAsks++;
  counts.checkCalls++;
  try {
    const again = { ...call, user: `${call.user}\n\n${quoteAgain(first)}` };
    const answered = deps.check ? await deps.check(again) : { json: await deps.ask(again) };
    counts.checkPromptTokens += answered?.usage?.promptTokens ?? 0;
    counts.checkOutputTokens += answered?.usage?.outputTokens ?? 0;
    counts.checkThinkingTokens += answered?.usage?.thinkingTokens ?? 0;
    const verdicts = validCheck(answered?.json);
    return verdicts && !quoteOwed(verdicts) ? verdicts : first;
  } catch {
    return first;
  }
}

/**
 * A card's pictures as its check is shown them: picture 0 the one printed, then up to three of its other candidates
 * (never the printed one, by `printedAt`), numbered as shown; none at all when the printed one cannot be shown, so a
 * number never names another picture than the model saw.
 */
async function picturesShown(deps: Pick<CollateDeps, "reencode">, card: IssueHappening, printedAt: number | undefined) {
  const thumbOf = async (path: string) => {
    try {
      const thumb = await deps.reencode(readFileSync(path), "image/jpeg", 512, 0.8);
      return thumb ? { mimeType: "image/jpeg", base64: thumb.base64 } : null;
    } catch {
      return null;
    }
  };
  const printed = card.image ? await thumbOf(card.image.path) : null;
  const shown = printed ? [printed] : [];
  const others: IssueCandidate[] = [];
  for (const c of printed ? (card.candidates ?? []).filter((_, at) => at !== printedAt) : []) {
    if (others.length === 3) break;
    const thumb = await thumbOf(c.path);
    if (thumb) shown.push(thumb), others.push(c);
  }
  return { printed, shown, others };
}

/**
 * The frame a drawing is asked in (plan c12fd91): the card's, 4:3, as the sketch made here is 1000×750, so a drawing
 * fills the card as a real picture does. Asked through the image model's config, not its words; an edit keeps its
 * picture's own frame and asks none.
 */
export const DRAWING_ASPECT = "4:3";

/** How many times the sketch is asked of the image model before the one made here (316f530). */
export const DRAWING_TRIES = 3;

/**
 * A card's black-and-white sketch (0860600), so no card is left without a picture (316f530: run 13's Fatt Butt
 * Rodeo had none when its one drawing call failed): asked of the image model up to DRAWING_TRIES times, else made
 * here, a black page with its ink frame, with why counted (drawingsFallback: "unwired", "failed").
 */
async function sketchFor(deps: CollateDeps, counts: Required<CollateOutcome["counts"]>, title: string, blurb: string): Promise<Reencoded | null> {
  if (!deps.image) counts.drawingsUnwired++;
  for (let attempt = 0; deps.image && attempt < DRAWING_TRIES; attempt++) {
    if (attempt > 0) counts.drawingsRetried++;
    const answer = await imageCall(deps, counts, { prompt: drawingPrompt(title, blurb), aspectRatio: DRAWING_ASPECT });
    const bytes = answer ? await deps.reencode(Buffer.from(answer.base64, "base64"), answer.mimeType, 1000, 0.85).catch(() => null) : null;
    if (bytes) {
      counts.imagesGenerated++;
      return bytes;
    }
  }
  counts.drawingsFallback = tallied(counts.drawingsFallback, deps.image ? "failed" : "unwired");
  const made = await deps.reencode(blankSketch(), "image/png", 1000, 0.85).catch(() => null);
  if (made) counts.sketchesMadeHere++;
  return made;
}

/**
 * What a card with no picture to be had prints (plan 90d8eab): a gig's poster, made from its words, else its sketch.
 * Its source says which: "poster" or "generated", from "generated" either way, so neither is ever judged wrong in itself.
 */
async function madeFor(deps: CollateDeps, counts: Required<CollateOutcome["counts"]>, title: string, blurb: string, words: PosterWords | null): Promise<{ bytes: Reencoded; source: "poster" | "generated" } | null> {
  if (words) {
    const poster = posterMaker(deps);
    const made = poster ? await poster(words).catch(() => null) : null;
    if (made) {
      counts.picturesPostered++;
      return { bytes: made, source: "poster" };
    }
  }
  const bytes = await sketchFor(deps, counts, title, blurb);
  return bytes ? { bytes, source: "generated" } : null;
}

/** Where a poster is made: the one given, else the registry's anon Chrome (as the assembly's re-encoder), else nowhere. */
const posterMaker = (deps: Pick<CollateDeps, "poster"> & { registry?: Registry }): Poster | null => deps.poster ?? (deps.registry ? chromePoster(deps.registry, "anon") : null);

/** A card's poster words as it stands, when it was decided a gig (its material's `poster`). */
const posterOf = (card: IssueHappening, material: Pick<CardMaterial, "poster"> | null | undefined): PosterWords | null => (material?.poster ? posterFor(card, material.poster.acts) : null);

/** The sketch made here: a 1000×750 black page with a white ink frame, as a PNG. */
export function blankSketch(width = 1000, height = 750): Buffer {
  const inset = 36;
  const ink = 3;
  const row = Buffer.alloc(1 + width * 3);
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const line = Buffer.from(row);
    const edge = (y >= inset && y < inset + ink) || (y >= height - inset - ink && y < height - inset);
    for (let x = 0; x < width; x++) {
      const side = (x >= inset && x < inset + ink) || (x >= width - inset - ink && x < width - inset);
      const inside = y >= inset && y < height - inset && x >= inset && x < width - inset;
      if ((edge && x >= inset && x < width - inset) || (side && inside)) line.fill(255, 1 + x * 3, 4 + x * 3);
    }
    rows.push(line);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

/** A picture's format by its first bytes, else as it was served: what the run says it could not decode. */
export function formatOf(bytes: Buffer, contentType: string): string {
  if (bytes.length >= 12 && bytes.toString("latin1", 4, 8) === "ftyp") return bytes.toString("latin1", 8, 12).trim();
  const head = bytes.toString("latin1", 0, 256).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "svg";
  if (head.startsWith("<!doctype") || head.startsWith("<html")) return "html";
  if (bytes.length === 0) return "empty";
  return contentType.toLowerCase().split(";")[0]!.trim() || "unknown";
}

/** The run's tally of undecoded formats so far, read back from its counts. */
function undecodedFormats(counts: { picturesUndecodedFormats: string }): Map<string, number> {
  return new Map(
    counts.picturesUndecodedFormats
      .split(", ")
      .filter(Boolean)
      .map((part) => [part.slice(0, part.lastIndexOf(" ")), Number(part.slice(part.lastIndexOf(" ") + 1))] as [string, number]),
  );
}

/* ---------- 4f4eba7: a start time from a grounded search, with its evidence ---------- */

const dayName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export function startTimePrompt(title: string, venue: string | null, address: string | null, days: readonly string[], hours: boolean): { system: string; user: string } {
  return {
    system: [
      `You find when a happening in Baltimore ${hours ? "opens" : "starts"} on ${days.map(dayName).join(", ")}. Search for it.`,
      `For each of those days on which a page you find states its ${hours ? "opening" : "start"} time, write one line: the date as YYYY-MM-DD, the time as HH:MM (24-hour, local), then the words of that page that state it. Nothing else.`,
      "Write NONE if no page you find states it. Never guess a time, nor take one from another happening or another date.",
    ].join("\n"),
    user: `Happening: ${title}${venue ? `\nVenue: ${venue}` : ""}${address ? `\nAddress: ${address}` : ""}`,
  };
}

/**
 * The times a grounded answer gives for these days, each kept only where a cited page supports the line that states
 * it: a stretch the search grounded is that line, or a part of it, or holds its date and time (assembly 10: none of
 * five kept when a stretch had to hold both). A time is 24-hour, or a 12-hour one with its a.m. or p.m.
 */
export function citedStarts(answer: Pick<GroundedAnswer, "text" | "citations">, days: readonly string[]): { start: string; evidence: { url: string; title: string | null; words: string } }[] {
  const out = new Map<string, { start: string; evidence: { url: string; title: string | null; words: string } }>();
  const lines = answer.text.split(/\r?\n/);
  for (const line of lines) {
    for (const m of line.matchAll(/(\d{4}-\d{2}-\d{2})[ T,]+(?:([01]?\d|2[0-3]):([0-5]\d)(?!\s*[ap]\.?m)|(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\.?)/gi)) {
      const [said, day, hh24, mm24, hh12, mm12, half] = m;
      if (!days.includes(day!)) continue;
      const hour = hh24 !== undefined ? Number(hh24) : (Number(hh12) % 12) + (half!.toLowerCase() === "p" ? 12 : 0);
      const time = `${String(hour).padStart(2, "0")}:${hh24 !== undefined ? mm24 : (mm12 ?? "00")}`;
      const stated = said!.slice(day!.length).replace(/^[ T,]+/, "");
      const cited = (answer.citations ?? []).find((c) => {
        const t = c.text.trim();
        return t.length >= 8 && (line.includes(t) || t.includes(line.trim()) || (t.includes(day!) && (t.includes(time) || t.includes(stated))));
      });
      const start = `${day}T${time}`;
      if (cited && !out.has(start)) out.set(start, { start, evidence: { url: cited.uri, title: cited.title, words: cited.text.slice(0, 300) } });
    }
  }
  return [...out.values()].sort((a, b) => a.start.localeCompare(b.start));
}

/** The start-time answers kept to be read, a run's first ten (assembly 10's five were not): `searches/times-<n>.json`. */
export const TIME_ANSWERS_KEPT = 10;

async function groundedStarts(
  deps: CollateDeps,
  counts: Required<CollateOutcome["counts"]>,
  title: string,
  venue: string | null,
  address: string | null,
  days: readonly string[],
  hours: boolean,
  friday?: string,
): Promise<ReturnType<typeof citedStarts>> {
  if (!deps.describe && !deps.search) return [];
  counts.timeCalls++;
  try {
    const answer = await webAnswer(deps, startTimePrompt(title, venue, address, days, hours), "times");
    const kept = answer ? citedStarts(answer, days) : [];
    if (friday && counts.timeCalls <= TIME_ANSWERS_KEPT) {
      try {
        deps.files.writeSearch(friday, searchName(deps, "times", counts.timeCalls), { title, days, hours, ...searcherOf(answer), answer: answer ? { text: answer.text, grounded: answer.grounded, citations: answer.citations ?? [] } : null, kept });
      } catch {
        // A record, never a reason to fail the issue.
      }
    }
    return kept;
  } catch {
    return [];
  }
}

/* ---------- 0860600: the card's first row ---------- */

const PLATFORM_NAMES: Record<string, string> = {
  "lu.ma": "luma",
  "luma.com": "luma",
  "squareup.com": "square",
  "square.site": "square",
  "squarespacescheduling.com": "squarespace scheduling",
  "seetickets.us": "see tickets",
  "tickettailor.com": "ticket tailor",
  "brownpapertickets.com": "brown paper tickets",
  "audiencerewards.com": "audience rewards",
  "arts-people.com": "arts people",
  "universitytickets.com": "university tickets",
  "bandsintown.com": "bandsintown",
  "linktr.ee": "linktree",
  "ra.co": "resident advisor",
  "residentadvisor.net": "resident advisor",
};
const PLATFORMS = new Set([...TICKET_HOSTS, ...UGC_HOSTS, ...Object.keys(PLATFORM_NAMES)]);

/** A link's label in row 1: a platform's name, else its registrable hostname (57fe758). */
const hostLabel = (url: string): string | null => {
  const site = registrableOf(url);
  if (!site) return null;
  if (!PLATFORMS.has(site)) return site;
  return PLATFORM_NAMES[site] ?? site.split(".")[0]!;
};

/** An address's street, "1 Main St" of "1 Main St, Baltimore, MD 21201": a card never prints a full mailing address. */
/**
 * An address without its tracking parameters: run 48's "?aff=ebdssbdestsearch", and (the manager's ruling on the strip's
 * dry run, 2 November) utm- as utm_, Mailchimp's, Google's ad and linker marks, the other ad networks' click ids and the
 * mailers'. The tracking set, not every parameter: a ticket page's own (tickethive's date) stays.
 */
const TRACKING = /^(utm[_-].+|aff|ref|ocid|fbclid|gclid|dclid|gbraid|wbraid|gad_.+|_gl|msclkid|yclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|vero_id|oly_enc_id|oly_anon_id)$/i;
export function withoutTracking(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const keys = [...parsed.searchParams.keys()];
  const tracking = keys.filter((k) => TRACKING.test(k));
  if (tracking.length === 0) return url;
  for (const k of tracking) parsed.searchParams.delete(k);
  return parsed.toString();
}

/** A mailer's click redirect not among the newsletter's trackers (card 7: SPILT's w7r4.engage.squarespace-mail.com/r). */
const MAIL_REDIRECT_HOSTS = /(^|\.)squarespace-mail\.com$/i;
/** Where a redirector carries its destination, when it does. */
const REDIRECT_PARAMS = ["u", "url", "q", "redirect", "target", "dest", "destination", "link"];
/** A page's own address's end, before an e-mail address glued onto it. */
const PAGE_END = /\.(?:html?|php|aspx?|jsp|cfm)/gi;

/**
 * A link as a main link may be judged (the manager's card 7 on run 54), and what was done to it:
 * - an e-mail address glued onto a page's address (Willow Street Gallery's "…/gallery.htmlgallery@example.org")
 *   is cut off, leaving the page's address when it ends in a page's suffix or a "/" ("unglued"); with none, no link
 *   ("refused"). One in a query ("?email=…") is the page's own;
 * - a mailer's click redirect carrying its destination (squarespace-mail's r?…&u=…, and the newsletter's trackers'
 *   own parameters) is its destination ("unwrapped"); squarespace-mail's with none, no link ("refused"). An opaque
 *   newsletter tracker is left to be asked where it leads, as the newsletter's are.
 */
export function cleanedLink(url: string): { url: string | null; done: "unglued" | "unwrapped" | "refused" | null } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, done: null };
  }
  const mailer = MAIL_REDIRECT_HOSTS.test(parsed.hostname);
  if (mailer || isTracker(url)) {
    for (const name of REDIRECT_PARAMS) {
      const to = parsed.searchParams.get(name);
      if (to && /^https?:\/\//i.test(to)) return { url: cleanedLink(to).url, done: "unwrapped" };
    }
    return mailer ? { url: null, done: "refused" } : { url, done: null };
  }
  const glued = /^(https?:\/\/[^/?#]+\/[^?#]*?)([\w.+-]+)@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.exec(url);
  if (!glued) return { url, done: null };
  const [, before, local] = glued as unknown as [string, string, string];
  const ends = [...local.matchAll(PAGE_END)].at(-1);
  if (ends) return { url: before + local.slice(0, ends.index + ends[0].length), done: "unglued" };
  return before.endsWith("/") ? { url: before, done: "unglued" } : { url: null, done: "refused" };
}

/** Words as a quote is found in them: ⟦…⟧ marks out, spaces collapsed, case ignored (the manager's ruling on run 46). */
export const plainWords = (text: string) => text.replace(/⟦[^⟧]*⟧/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * A stated address with no town, state or zip completed from the page's own words (the manager's ruling on run 48:
 * Black Brilliance's "5417 East Drive #t2", its Location block's first line, its town on the next): the "<Town>, MD"
 * or "Maryland", and a zip, that follow it on the page within 60 characters. As given otherwise.
 */
export function withLocality(address: string, pageText: string): string {
  if (/\b(MD|Maryland)\b/i.test(address) || /\b\d{5}\b/.test(address.replace(/^\s*\d+/, ""))) return address;
  const words = address.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const at = new RegExp(words.join("\\s+"), "i").exec(pageText);
  if (!at) return address;
  const after = pageText.slice(at.index + at[0].length, at.index + at[0].length + 60);
  const town = /^[\s,]*([A-Z][A-Za-z.'’-]*(?:\s+[A-Z][A-Za-z.'’-]*){0,3}),?\s+(MD|Maryland)\b(?:\s+(\d{5}(?:-\d{4})?))?/.exec(after);
  return town ? `${address.trim()}, ${town[1]}, ${town[2]}${town[3] ? ` ${town[3]}` : ""}` : address;
}

/** A street address the model gave as its own page states it: that page's text holds its house number and street's first word. */
export function statedOn(address: string, pageText: string): boolean {
  const street = houseAndStreet(address);
  return street !== null && streetsIn(pageText).some((s) => s.number === street.number && s.word === street.word);
}

export function streetOf(address: string | null): string | null {
  const street = (address ?? "").split(",")[0]!.trim();
  return street || null;
}

/**
 * The map link's words (plan d14be3c): the place's street line, lower case ("315 w fayette st"), the line of its
 * address that starts with a number, else its first; the place's own name only when it has no address.
 */
export function mapLabel(place: { name: string; address: string | null } | null, address: string | null, venue: string | null = null): string | null {
  const lines = (place?.address ?? address ?? "").split(",").map((l) => l.trim()).filter(Boolean);
  const street = lines.find((l) => /^\d+[a-z]?(-\d+)?\s+\S/i.test(l)) ?? lines[0] ?? place?.name ?? venue ?? null;
  return street ? street.replace(/\s+/g, " ").toLowerCase() : null;
}

/**
 * Row 1, navigation, every word lower case (plan d14be3c): its owner's domain | the ticketing domain when it differs
 * | its trailer, when collation kept a confident one (plan 289b728): "youtube", whatever its video is about (be9bba5)
 * | its street address, linked to its Maps place. When the owner's own site sells
 * the tickets, one link, to the ticket page.
 */
export function rowOne(primaryUrl: string | null, ticketUrl: string | null, address: string | null, mapUrl: string | null, trailer: Pick<Trailer, "url" | "human" | "from" | "about"> | null = null): IssueLink[] {
  const row: IssueLink[] = [];
  const primary = primaryUrl ? hostLabel(primaryUrl) : null;
  const tickets = ticketUrl ? hostLabel(ticketUrl) : null;
  if (primary && tickets && registrableOf(primaryUrl!) === registrableOf(ticketUrl!)) row.push({ label: primary, url: ticketUrl, kind: "tickets" });
  else {
    if (primary) row.push({ label: primary, url: primaryUrl, kind: "primary" });
    if (tickets) row.push({ label: tickets, url: ticketUrl, kind: "tickets" });
  }
  if (trailer) row.push({ label: trailerLabel(trailer), url: trailer.url, kind: "trailer" });
  if (address) row.push({ label: address.toLowerCase(), url: mapUrl, kind: "place" });
  return row;
}

/** "fri 8p and sat 8p sold out": the performances its page marks sold out, as row 1 says them (lower case). */
export function soldOutLabel(starts: readonly string[]): string {
  const said = starts.map((start) => startLabel(start).toLowerCase());
  return `${said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said.at(-1)}` : said[0]} sold out`;
}

/**
 * Row 1 with the performances sold out said on the link to the page that says so (the manager's ruling on run 36:
 * "ironcrowtheatre.thundertix.com, fri 8p and sat 8p sold out"): that page's link, else the tickets link, else its own.
 */
export function withSoldOutSome(row: readonly IssueLink[], some: Pick<SoldOutSome, "url" | "starts">): IssueLink[] {
  const at = [row.findIndex((l) => l.url === some.url && l.kind !== "place"), row.findIndex((l) => l.kind === "tickets"), row.findIndex((l) => l.kind === "primary")].find((i) => i >= 0);
  if (at === undefined || some.starts.length === 0) return [...row];
  return row.map((l, i) => (i === at ? { ...l, label: `${l.label}, ${soldOutLabel(some.starts)}` } : l));
}

/* ---------- c7e5d83: the description, fitted to its card's page ---------- */

const DESCRIPTION_SCHEMA = { type: "OBJECT", properties: { description: { type: "STRING" } }, required: ["description"] };

/** A card's material says too little to write from alone: fewer than SEARCH_FIRST_WORDS words beyond its title. */
export const SEARCH_FIRST_WORDS = 20;
export function needsSearch(title: string, texts: readonly string[]): boolean {
  const own = new Set(contentWords(title));
  return new Set(texts.flatMap(contentWords).filter((w) => !own.has(w) && !/^\d/.test(w))).size < SEARCH_FIRST_WORDS;
}

/** The writer's search first (card 9): what the web's pages state about the happening, each claim's page cited. */
export function factsPrompt(title: string, where: string, texts: readonly string[]): { system: string; user: string } {
  return {
    system: [
      "You find what the web's pages state about one happening in Baltimore this weekend: what it is, who is in it, what happens there, where it is. Search for it.",
      "Write only what the pages you find state about this happening, in plain sentences, each from a page you read; never from memory, never another happening's or another date's. Write NONE if no page you find is about it.",
    ].join("\n"),
    user: `Happening: ${title}\n${where ? `${where}\n` : ""}${texts.length ? `\nWhat its listing says:\n${texts.join("\n").slice(0, 1_500)}` : ""}`,
  };
}

/** The description's call: grounded when the assembly wired it, else through `ask`. */
export function descriptionPrompt(title: string, texts: readonly string[], where: string, chars: number, grounded: boolean, problem: string | null, guidance: readonly string[] = []): { system: string; user: string } {
  return {
    system: [
      ...descriptionRules(chars, grounded),
      "Lead with the thing itself (who is playing, what is shown, what happens), never a stock opening: no \"Join…\", \"Experience…\", \"Attend…\", \"Enjoy…\", \"Discover…\", \"Explore…\", \"Visit…\", \"Don't miss…\", no order or address to the reader.",
      "No dates or times; those are printed beside it. Answer with the description alone.",
      ...guidance,
    ].join("\n"),
    user: `Happening: ${title}\n${where ? `${where}\n` : ""}\n${texts.map((text, i) => `Source ${i + 1}:\n${text}`).join("\n\n")}${problem ? `\n\nYour last description was not acceptable: ${problem}. Write it again.` : ""}`,
  };
}

/** Points held back when sizing a picture for room: a pixel's rounding either way, at the page's width. */
const FIT_MARGIN_PT = 2;

/** How tall, as a share of its width, a picture may print and leave a description this long its lines; never under the floor. */
export function heightForDescription(chars: number): number {
  const lines = Math.ceil(chars / CHARS_PER_LINE);
  // A picture's room less its own line, as cardBudget and the print count it (4f1f79b), so a crop is made once.
  const room = ROOM - PICTURE_LINE_PT - lines * CARD_TYPE.descriptionLinePt - FIT_MARGIN_PT;
  return Math.max(IMAGE_MIN_HEIGHT_RATIO, room / CONTENT.width);
}

const charsFor = (image: IssueImage | null) => cardBudget(image ? { width: image.width, height: image.height } : null).descriptionChars;

async function describeForCard(
  deps: CollateDeps,
  counts: Required<CollateOutcome["counts"]>,
  title: string,
  texts: readonly string[],
  where: string,
  chosen: IssueImage | null,
  provisional: string,
  guidance: readonly string[] = [],
  mayCrop = true,
  problem: string | null = null,
  // Nothing to write from but a source's words that are never a description's (a5c0cfd): a search's findings, else
  // the provisional plain line.
  bare = false,
): Promise<{ text: string; image: IssueImage | null; searched?: string[]; cited: string[]; fromSearch: boolean }> {
  let image = chosen;
  // The pages its kept answer's search cited, resolved (b534dc1), and whether its words are a search's.
  let cited: string[] = [];
  let fromSearch = false;
  let chars = charsFor(image);
  // The sites a grounded answer's search read, of the answer kept (run 24's ruling L3: its citations fall on the wrong
  // sentences, so the check is told where it read, not what it "backed").
  let read: string[] = [];
  const picture = image ? [{ mimeType: "image/jpeg", base64: readFileSync(image.path).toString("base64") }] : [];
  const grounded = deps.describe !== undefined;
  // The writer (card 9): a card whose material says little searches first, once, and is written from what it found.
  let found: Pick<GroundedAnswer, "text" | "grounded" | "citations" | "sources"> | null = null;
  if (deps.write && (deps.search || deps.describe) && needsSearch(title, texts)) {
    counts.descriptionSearches++;
    found = await webAnswer(deps, factsPrompt(title, where, texts), "facts").catch(() => null);
    if (found && (!found.text.trim() || /^\s*NONE\b/i.test(found.text))) found = null;
  }
  const ask = async (problem: string | null): Promise<string> => {
    if (bare && !found && (deps.write || !deps.describe)) return "";
    if (deps.write) {
      const sources = found ? [...texts, `What a search found:\n${found.text}`] : texts;
      try {
        const answer = (await deps.write({ ...descriptionPrompt(title, sources, where, chars, found !== null, problem, guidance), schema: DESCRIPTION_SCHEMA, images: picture, stage: "describe" })) as { description?: unknown } | null;
        const said = typeof answer?.description === "string" ? answer.description.replace(/\s+/g, " ").trim() : "";
        if (said) {
          counts.descriptionsWritten++;
          const pages = found ? [...(found.citations ?? []), ...(found.sources ?? [])] : [];
          read = searchedSites(pages);
          cited = [...new Set(pages.map((p) => p.url ?? p.uri).filter((url) => /^https?:\/\//i.test(url) && !isGroundingRedirect(url)))];
          fromSearch = found !== null;
          return said;
        }
      } catch {
        // Refused or failed: the grounded call writes it instead.
      }
      counts.descriptionsWriterFailed++;
    }
    const prompt = descriptionPrompt(title, texts, where, chars, grounded, problem, guidance);
    try {
      if (deps.describe) {
        const answer = await deps.describe({ ...prompt, images: picture });
        if (answer?.grounded) counts.descriptionsGrounded++;
        else if (answer) counts.descriptionsNotSearched++;
        const said = answer?.text.replace(/\s+/g, " ").trim() ?? "";
        if (said) {
          read = searchedSites([...(answer?.citations ?? []), ...(answer?.sources ?? [])]);
          cited = [...new Set([...(answer?.citations ?? []), ...(answer?.sources ?? [])].map((p) => p.url ?? p.uri).filter((url) => /^https?:\/\//i.test(url) && !isGroundingRedirect(url)))];
          fromSearch = answer?.grounded === true;
        }
        return said;
      }
      const answer = (await deps.ask({ ...prompt, schema: DESCRIPTION_SCHEMA, images: picture })) as { description?: unknown } | null;
      return typeof answer?.description === "string" ? answer.description.replace(/\s+/g, " ").trim() : "";
    } catch {
      return "";
    }
  };
  if (!grounded && !deps.write) counts.descriptionsUnwired++;
  // A check's reason the description was not true to its sources (e47f47f), when it is asked again.
  let text = await ask(problem);
  if (text.length > chars) {
    counts.descriptionsRetriedForFit++;
    text = (await ask(`it is ${text.length} characters, and the page holds ${chars}`)) || text;
  }
  // The call failed outright: the provisional one, written with the place and the people.
  if (!text) {
    read = [];
    cited = [];
    fromSearch = false;
    if (bare) counts.descriptionsPlain++;
  }
  text ||= provisional;
  const fitted = await fitDescription(deps, counts, text, image, mayCrop, texts);
  return { ...fitted, ...(read.length ? { searched: read } : {}), cited, fromSearch };
}

/** The sites a grounded answer's search read, each once by its title (its domain), never a redirect's host. */
export function searchedSites(pages: readonly { title?: string | null; uri: string }[]): string[] {
  const out: string[] = [];
  for (const p of pages) {
    const site = ((p.title ?? "").trim() || (p.uri.includes(GROUNDING_REDIRECT_HOST) ? "" : (registrableOf(p.uri) ?? ""))).slice(0, 80);
    // "Current time information in …" is the search's clock, not a page.
    if (!site || /^current time information/i.test(site) || out.includes(site)) continue;
    out.push(site);
    if (out.length === 12) break;
  }
  return out;
}

/**
 * A description fitted to the page its picture leaves: still too long, the picture cropped shorter about its middle,
 * never under its floor (not with pictures later); then cut at a whole sentence.
 */
async function fitDescription(deps: Pick<CollateDeps, "reencode">, counts: Pick<Required<CollateOutcome["counts"]>, "imagesShortenedForFit" | "descriptionsCut" | "pricesCut">, given: string, picture: IssueImage | null, mayCrop: boolean, sources: readonly string[] = []): Promise<{ text: string; image: IssueImage | null }> {
  // A sentence stating a price never reaches the card (0e4bfbe), whatever the model wrote; a Price that is a name does.
  let text = withoutPrices(given, sources);
  if (text !== given) counts.pricesCut++;
  let image = picture;
  let chars = charsFor(image);
  if (text.length > chars && image && mayCrop) {
    const share = heightForDescription(text.length) / (image.height / image.width);
    if (share < 0.999) {
      const inner = { x: 0, y: (1 - share) / 2, w: 1, h: share };
      const shorter = await deps.reencode(readFileSync(image.path), "image/jpeg", 1000, 0.85, inner);
      if (shorter) {
        writeFileSync(image.path, Buffer.from(shorter.base64, "base64"), { mode: 0o600 });
        const outer = image.crop ?? WHOLE;
        image = { ...image, width: shorter.width, height: shorter.height, crop: { x: outer.x, y: outer.y + inner.y * outer.h, w: outer.w, h: inner.h * outer.h } };
        chars = charsFor(image);
        counts.imagesShortenedForFit++;
      }
    }
  }
  if (text.length > chars) {
    text = wholeSentences(text, chars);
    counts.descriptionsCut++;
  }
  return { text, image };
}

/* ---------- 0860600: the card's picture, its text read, cropped, edited, or drawn ---------- */

const WHOLE: Crop = { x: 0, y: 0, w: 1, h: 1 };
const BOX = { type: "OBJECT", properties: { x: { type: "NUMBER" }, y: { type: "NUMBER" }, w: { type: "NUMBER" }, h: { type: "NUMBER" } }, required: ["x", "y", "w", "h"] };
export const PICTURE_TEXT_SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { ...BOX, nullable: true, description: "the happening's title as the owner's graphic sets it; null when it has none" },
    redundant: { type: "ARRAY", items: BOX, description: "each region of text that repeats what the card prints beside it: dates, times, venue, address, prices, sponsor strips, calls to action, web addresses, QR codes" },
    crop: { ...BOX, description: "the card's picture: the owner's graphic with the edge's cruft dropped (borders, blank margins, sponsor strips, text cut off at an edge); the whole picture when nothing needs dropping" },
    text: { type: "STRING", description: "every word the picture shows, as it reads, its lines joined by \" / \"; empty when it shows none" },
  },
  required: ["redundant", "crop", "text"],
};

/** A crop smaller than this on a side is no longer the picture; the whole is kept instead. */
const MIN_CROP_SIDE = 0.35;

/** A box as fractions, clamped into the picture; null when it is not one. */
export function validBox(value: unknown): Crop | null {
  const v = value as Record<string, unknown> | null;
  const nums = ["x", "y", "w", "h"].map((k) => (typeof v?.[k] === "number" && Number.isFinite(v[k]) ? (v[k] as number) : NaN));
  if (nums.some(Number.isNaN)) return null;
  const x = Math.min(1, Math.max(0, nums[0]!));
  const y = Math.min(1, Math.max(0, nums[1]!));
  const w = Math.min(1 - x, nums[2]!);
  const h = Math.min(1 - y, nums[3]!);
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** A picture's words that name another article or a teaser (run 48's Banner thumbnail, "7 things to do in…"). */
const TEASER = /\b(things to do|what to do|to do this weekend|related|read more|more from|you might also like|recommended|sponsored|advertisement)\b/i;
export const teaserAlt = (alt: string | null | undefined): boolean => TEASER.test(alt ?? "");

/** The most of a picture's words kept as its card's material. */
export const PICTURE_TEXT_CHARS = 1500;

export function validLook(answer: unknown): { crop: Crop; redundant: Crop[]; text: string } | null {
  const a = answer as { redundant?: unknown; crop?: unknown; text?: unknown } | null;
  if (!a || !Array.isArray(a.redundant)) return null;
  const crop = validBox(a.crop);
  const text = typeof a.text === "string" ? a.text.replace(/\s+/g, " ").trim().slice(0, PICTURE_TEXT_CHARS) : "";
  return { crop: crop && crop.w >= MIN_CROP_SIDE && crop.h >= MIN_CROP_SIDE ? crop : WHOLE, redundant: a.redundant.map(validBox).filter((b): b is Crop => b !== null), text };
}

const isWhole = (c: Crop) => c.x <= 0.01 && c.y <= 0.01 && c.w >= 0.98 && c.h >= 0.98;

/** A box of the picture as fractions of a crop of it; null when the two do not meet. */
export function within(box: Crop, crop: Crop): Crop | null {
  const x0 = Math.max(box.x, crop.x);
  const y0 = Math.max(box.y, crop.y);
  const x1 = Math.min(box.x + box.w, crop.x + crop.w);
  const y1 = Math.min(box.y + box.h, crop.y + crop.h);
  if (x1 - x0 <= 0.005 || y1 - y0 <= 0.005) return null;
  return { x: (x0 - crop.x) / crop.w, y: (y0 - crop.y) / crop.h, w: (x1 - x0) / crop.w, h: (y1 - y0) / crop.h };
}

async function lookAt(deps: CollateDeps, counts: Required<CollateOutcome["counts"]>, title: string, picture: Reencoded): Promise<{ crop: Crop; redundant: Crop[]; text: string } | null> {
  counts.imageVisionCalls++;
  try {
    return validLook(
      await deps.ask({
        system: [
          "You look at the picture chosen for a happening's card in a weekly guide to Baltimore. The card prints the description, the place and the dates and times beside the picture, so text in the picture that repeats them is redundant: dates, times, the venue, an address, prices, sponsor strips, calls to action (\"Get tickets\"), web addresses, QR codes. The owner's title graphic is not redundant.",
          "Give each region as fractions of the picture's width and height from its top-left corner: the title's region (null when there is none), every redundant text region, and the crop for the card, which drops the edge's cruft (borders, blank margins, sponsor strips, text cut off at an edge) and keeps the owner's graphic and style; the whole picture when nothing needs dropping. Never crop into the main subject.",
          "And write out every word the picture shows, as it reads (its days, dates and times too).",
        ].join("\n"),
        user: `Happening: ${title}`,
        schema: PICTURE_TEXT_SCHEMA,
        images: [{ mimeType: "image/jpeg", base64: picture.base64 }],
      }),
    );
  } catch {
    return null;
  }
}

async function imageCall(deps: CollateDeps, counts: Required<CollateOutcome["counts"]>, call: { prompt: string; images?: { mimeType: string; base64: string }[]; aspectRatio?: string }) {
  if (!deps.image) return null;
  counts.imageModelCalls++;
  const answer = await deps.image(call).catch(() => null);
  counts.imageModelPromptTokens += answer?.usage.promptTokens ?? 0;
  counts.imageModelOutputTokens += answer?.usage.outputTokens ?? 0;
  return answer;
}

const percent = (n: number) => `${Math.round(n * 100)}%`;

/** The edit: blend the named regions out, add nothing, keep the frame. */
export function editPrompt(regions: readonly Crop[]): string {
  return [
    "Remove the text in these regions of the picture, filling each with what surrounds it so that no trace of the text is left. Regions are given from the picture's top-left corner as percentages of its width and height:",
    ...regions.map((r) => `- from ${percent(r.x)} across and ${percent(r.y)} down, ${percent(r.w)} wide and ${percent(r.h)} tall`),
    "Change nothing else. Add nothing: no new text, objects, people or decoration. Keep the picture's size, framing, colours and style exactly.",
  ].join("\n");
}

/** bitsin's drawing (functions/src/generateImage.ts), for a happening with no picture to be had: the last resort. */
export function drawingPrompt(title: string, blurb: string): string {
  return [
    "Create a black and white illustration. Strict requirements:",
    "- ONLY black and white: pure black background with white line work, no colour, no grayscale shading",
    "- Hand-drawn aesthetic: loose, sketchy pen-and-ink style as if drawn by a human illustrator",
    "- Simple and iconic: one or two concrete, recognisable objects or a simple scene related to the happening",
    "- NO text, letters, words, numbers or written symbols of any kind",
    "- NO abstract symbolism: only literal, tangible objects",
    "- Minimal detail: clean line work with occasional cross-hatching, not photorealistic",
    "- It should feel like a quick editorial sketch in a newspaper or zine",
    "",
    "Draw a simple object or scene for this happening in Baltimore:",
    "",
    `Happening: ${title}`,
    ...(blurb ? [``, blurb] : []),
  ].join("\n");
}
