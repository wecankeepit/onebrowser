/**
 * Plans 4b9dd55 and 3522484: the trailer companion's parts. Pinned: a video's
 * address made one canonical watch page; views as YouTube writes them; the
 * results page's videos with their channel and views; a video kept only on
 * a confident match naming one of the happening's own people, the most
 * viewed of those.
 */
import { describe, expect, it } from "vitest";
import {
  actChannelsOn,
  actsSearchUrl,
  ambiguousName,
  actName,
  actsNamed,
  byPopularity,
  distinctiveTitle,
  channelsOn,
  channelVideos,
  channelVideosUrl,
  namesAnAct,
  namesTitle,
  parseViews,
  pickTrailer,
  TRAILER_SCHEMA,
  trailerBySearch,
  trailerFirst,
  trailerLabel,
  trailerPrompt,
  titleOwn,
  videoResults,
  videosOn,
  youtubeVideoUrl,
  type Trailer,
  type TrailerLook,
  type Video,
} from "../src/bmoretgif/trailer.ts";
import { absent, held } from "./docs-here.ts";

/** A page as the daemon read it, scrubbed: run 51's searches and a channel's videos tab (each names its capture). */
const captured = (name: string) => JSON.parse(held(`test/fixtures/bmoretgif/${name}.json`, '{"text":"","links":[],"videos":[]}')) as { capture: string; people?: string[]; title: string; text: string; links: { n: number; url: string; text: string }[] };
const query = (url: string) => new URL(url).searchParams.get("search_query");

describe("a video's address", () => {
  it("is one canonical watch page for every form of it, and null for anything else", () => {
    for (const url of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", "https://youtu.be/dQw4w9WgXcQ?si=x", "https://m.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/embed/dQw4w9WgXcQ"]) {
      expect(youtubeVideoUrl(url)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    }
    expect(youtubeVideoUrl("https://www.youtube.com/@kutklose")).toBeNull();
    expect(youtubeVideoUrl("https://www.youtube.com/watch?v=<script>")).toBeNull();
    expect(youtubeVideoUrl("https://vimeo.com/123")).toBeNull();
  });
});

/**
 * The manager's ruling on the Crazy Apes card (fa47d4e (2)): run 51's search for it (youtube-38.json) joined the first
 * two acts and the venue, "Crazy Apes Alive Internet Theory Zen West", and found none of the five acts; the owner's
 * query, each act quoted and OR'd with "baltimore", found Paulie Boy Blues at once.
 */
describe.skipIf(absent("test/fixtures/bmoretgif/youtube-38-crazy-apes-run-51.json"))("the search for a happening's acts", () => {
  const apes = captured("youtube-38-crazy-apes-run-51");

  it("quotes each act, joins them with OR, up to five, never the venue; Baltimore when one is ambiguous (Money Grab)", () => {
    expect(apes.capture).toMatch(/youtube-38\.json \(run 51/);
    expect(apes.title).toBe("Crazy Apes Alive Internet Theory Zen West - YouTube");
    expect(query(actsSearchUrl(apes.people!, "Crazy Apes")!)).toBe('"Crazy Apes" OR "Alive Internet Theory" OR "Money Grab" OR "Jacob Sellner & The Optimists" OR "Paulie Boy Blues" Baltimore');
    // A sixth act is left out; an act's own quotation marks and spacing are not the query's; an empty name is none; "Two" is ordinary.
    expect(query(actsSearchUrl([...apes.people!, "A Sixth"])!)).not.toContain("A Sixth");
    expect(query(actsSearchUrl(['  The  "Real"  Act ', "", "Two"])!)).toBe('"The Real Act" OR "Two" Baltimore');
    expect(query(actsSearchUrl(['  The  "Real"  Act ', "", "Nervous Verbs"])!)).toBe('"The Real Act" OR "Nervous Verbs"');
  });

  it("knows the combined page named none of them, so each of the first two acts is searched alone", () => {
    const { videos } = videoResults(apes);
    expect(videos.length).toBeGreaterThan(0);
    expect(namesAnAct(videos, apes.people!)).toBe(false);
  });

  it("knows a page names an act by a video's title or channel, the name's whole words", () => {
    const people = ["Nai.nuh", "Nola Pierre"];
    expect(namesAnAct([{ title: 'Nola Pierre Band - "E.D.W."', channel: null }], people)).toBe(true);
    expect(namesAnAct([{ title: "Walk in the Park", channel: "Nola Pierre" }], people)).toBe(true);
    expect(namesAnAct([{ title: "Nai nuh live", channel: null }], people)).toBe(true);
    expect(namesAnAct([{ title: "Nola Pierrepont's ark", channel: "Deen Academy" }], people)).toBe(false);
    expect(namesAnAct([{ title: "Nola Pierre", channel: null }], [])).toBe(false);
  });
});

/**
 * Run 51's search for the Gasket show at the Ottobar (youtube-27.json, plan 1754ab2): its ads link Google's ad host,
 * not a video, so an ad's "Sponsored" fell inside the video before it — the 11.7.23 Ottobar set and a short were
 * dropped as ads — and the Fios ad's own "Watch" button was taken for a video.
 */
describe.skipIf(absent("test/fixtures/bmoretgif/youtube-27-gasket-run-51.json"))("a results page with advertisements among its videos", () => {
  const gasket = captured("youtube-27-gasket-run-51");

  it("takes every Gasket set with its channel and views, OttobarTV's the most viewed, and no ad's button", () => {
    expect(gasket.capture).toMatch(/youtube-27\.json \(run 51/);
    const { videos, untitled } = videoResults(gasket);
    const sets = videos.filter((v) => /^Gasket\b/.test(v.title));
    expect(sets.map((v) => [v.url, v.channel, v.views])).toEqual([
      ["https://www.youtube.com/watch?v=fmlF8ifLP2Y", "OttobarTV", 639],
      ["https://www.youtube.com/watch?v=HOga9RyMJSQ", "Clarence Braxton", 167],
      ["https://www.youtube.com/watch?v=usqt5ZYxKtk", "Harbor Discussions", 595],
    ]);
    expect(videos.slice(0, 2)).toEqual(sets.slice(0, 2).map((v, i) => ({ ...v, n: i + 1 })));
    expect(sets.reduce((a, b) => ((b.views ?? -1) > (a.views ?? -1) ? b : a)).channel).toBe("OttobarTV");
    // The short before the Fios ad is a result; the ad's "Watch" (watch?v=YdAkLfTxIb4) is not.
    expect(videos.map((v) => v.title)).toContain("Wrong Gasket Stops This Model T Engine Build #Shorts");
    expect(videos.map((v) => v.url)).not.toContain("https://www.youtube.com/watch?v=YdAkLfTxIb4");
    expect(videos.map((v) => v.title)).not.toContain("Watch");
    expect(untitled).toBe(0);
    expect(namesAnAct(videos, gasket.people!)).toBe(true);
  });
});

/** Plan 300e352's low card and fa47d4e (2): a channel linked from an act's own page or a venue's block is read directly. */
describe("an act's YouTube channel", () => {
  it("is its videos tab, from a link to it in any form; anything else is none", () => {
    for (const url of ["https://www.youtube.com/@NolaPierreBand", "https://m.youtube.com/@NolaPierreBand/featured", "http://youtube.com/@NolaPierreBand/videos/", "https://www.youtube.com/@NolaPierreBand?si=x"]) {
      expect(channelVideosUrl(url), url).toBe("https://www.youtube.com/@NolaPierreBand/videos");
    }
    expect(channelVideosUrl("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv")).toBe("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/videos");
    expect(channelVideosUrl("https://www.youtube.com/c/OttobarTV/about")).toBe("https://www.youtube.com/c/OttobarTV/videos");
    expect(channelVideosUrl("https://www.youtube.com/user/kutklose")).toBe("https://www.youtube.com/user/kutklose/videos");
    for (const url of ["https://www.instagram.com/paulieboyblues/", "https://www.youtube.com/watch?v=Iv09NWbBNzI", "https://www.youtube.com/results?search_query=x", "https://www.youtube.com/channel/UCshort", "https://www.youtube.com/@x", "https://www.youtube.com/@NolaPierreBand/videos/extra", "https://notyoutube.com/@NolaPierreBand", "ftp://www.youtube.com/@NolaPierreBand", "not a url"]) {
      expect(channelVideosUrl(url), url).toBeNull();
    }
  });

  it.skipIf(absent("test/fixtures/bmoretgif/youtube-27-gasket-run-51.json"))("is found among a page's links once each, in its order", () => {
    const links = [{ url: "https://www.instagram.com/paulieboyblues/" }, { url: "https://www.youtube.com/@PaulieBoyBlues" }, { url: "https://www.youtube.com/watch?v=Iv09NWbBNzI" }, { url: "https://www.youtube.com/@PaulieBoyBlues/featured" }, { url: "https://www.youtube.com/@crazyapesband" }];
    expect(channelsOn(links)).toEqual(["https://www.youtube.com/@PaulieBoyBlues/videos", "https://www.youtube.com/@crazyapesband/videos"]);
    // Run 51's Gasket search links the band's own channel among its results.
    expect(channelsOn(captured("youtube-27-gasket-run-51").links)).toContain("https://www.youtube.com/@GasketMusic/videos");
  });

  it.skipIf(absent("test/fixtures/bmoretgif/youtube-channel-nolapierreband-2026-11-04.json") || absent("test/fixtures/bmoretgif/youtube-27-gasket-run-51.json"))("is read as a results page, each video the channel's (the Nola Pierre Band's tab, captured 4 Nov)", () => {
    const tab = captured("youtube-channel-nolapierreband-2026-11-04");
    expect(tab.capture).toMatch(/^https:\/\/www\.youtube\.com\/@NolaPierreBand\/videos on anon by scripts\/capture-page\.mjs, 2026-11-04/);
    const { videos, untitled } = channelVideos(tab);
    expect(untitled).toBe(0);
    expect(videos.map((v) => [v.title, v.channel, v.views, v.age])).toEqual([
      ['Nola Pierre Band - "E.D.W. (Empathize Don\'t Weaponize)" (Live at Stages Music Arts)', "Nola Pierre Band", 168, "7mo ago"],
      ['Nola Pierre Band - "Chess" (Live at Stages Music Arts)', "Nola Pierre Band", 217, "9mo ago"],
      ["Nola Pierre Band - The Past", "Nola Pierre Band", 61, "2y ago"],
      ["Nola Pierre Band - See You Soon", "Nola Pierre Band", 227, "2y ago"],
      ["Nola Pierre Band - You Live Here", "Nola Pierre Band", 837, "2y ago"],
    ]);
    expect(videos.every((v) => youtubeVideoUrl(v.url) === v.url)).toBe(true);
    // A results page's own channel stays its own; a page with no title names none.
    expect(channelVideos({ ...tab, title: "" }).videos[0]!.channel).toBeNull();
    expect(channelVideos(captured("youtube-27-gasket-run-51")).videos[0]!.channel).toBe("OttobarTV");
  });
});

describe("a results page", () => {
  it("reads views as YouTube writes them", () => {
    expect(parseViews("2.1M views · 2 years ago")).toBe(2_100_000);
    expect(parseViews("48K views")).toBe(48_000);
    expect(parseViews("3,401 views")).toBe(3401);
    expect(parseViews("No views")).toBe(0);
    expect(parseViews("Streamed live")).toBeNull();
    // Run 26: the short form, the count before the age, and a stream's; never a playlist's "View full playlist".
    expect(parseViews("Director Laura Kepley\n\n38 10d ago")).toBe(38);
    expect(parseViews("x\n10K 5mo ago")).toBe(10_000);
    expect(parseViews("x\n267 Streamed 2w ago")).toBe(267);
    expect(parseViews("x\n4 26 min ago")).toBe(4);
    expect(parseViews("DECEIVED · 0:39\n\n View full playlist")).toBeNull();
    expect(parseViews("x\n125 watching")).toBeNull();
  });

  it("gives each video once, with its channel, views and age, in the page's order", () => {
    const page = {
      text: "⟦1⟧ Lovely Thang\n⟦2⟧ Kut Klose\n2.1M views · 2 years ago\n⟦3⟧ Lovely Thang\n⟦4⟧ Shorts ⟦5⟧ Live at Keystone\n⟦6⟧ Keystone Korner\n48K views · 3 weeks ago",
      links: [
        { n: 1, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", text: "Lovely Thang" },
        { n: 2, url: "https://www.youtube.com/@KutKlose", text: "Kut Klose" },
        { n: 3, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa&pp=x", text: "Lovely Thang" },
        { n: 4, url: "https://www.youtube.com/feed/shorts", text: "Shorts" },
        { n: 5, url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", text: "Live at Keystone" },
        { n: 6, url: "https://www.youtube.com/channel/UC123", text: "Keystone Korner" },
      ],
    };
    expect(videosOn(page)).toEqual([
      { n: 1, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "Lovely Thang", channel: "Kut Klose", views: 2_100_000, age: "2 years ago" },
      { n: 2, url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", title: "Live at Keystone", channel: "Keystone Korner", views: 48_000, age: "3 weeks ago" },
    ]);
  });
});

describe("a results page as YouTube draws it", () => {
  /** Assembly 7: 73 searches, no trailer. A video's thumbnail link comes before its title link, the thumbnail's words its length. */
  it("takes a video's title from its title link, not its thumbnail's \"3:45\", and its channel and views from its block", () => {
    const page = {
      text: "⟦1⟧ 3:45\n⟦1⟧ Kut Klose - Lovely Thang\n2.1M views · 2 years ago\n⟦2⟧ Kut Klose\nA video description.\n⟦3⟧ 12:01\n⟦3⟧ Live at Keystone Korner\n48K views · 3 weeks ago\n⟦4⟧ Keystone Korner",
      links: [
        { n: 1, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa&pp=x", text: "Kut Klose - Lovely Thang" },
        { n: 2, url: "https://www.youtube.com/@KutKlose", text: "Kut Klose" },
        { n: 3, url: "https://www.youtube.com/watch?v=bbbbbbbbbbb&pp=y", text: "12:01" },
        { n: 4, url: "https://www.youtube.com/@KeystoneKorner", text: "Keystone Korner" },
      ],
    };
    expect(videosOn(page)).toEqual([
      { n: 1, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "Kut Klose - Lovely Thang", channel: "Kut Klose", views: 2_100_000, age: "2 years ago" },
      // Its link kept only the thumbnail's words; its title is the words after its second marker (run 26).
      { n: 2, url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", title: "Live at Keystone Korner", channel: "Keystone Korner", views: 48_000, age: "3 weeks ago" },
    ]);
  });

  /**
   * Run 26, youtube-11.json (Everyman), its structure as read: shorts first, then results whose links kept a thumbnail's
   * "1:05 Now playing" or "true", a channel's "Go to channel …", playlists ("7 videos"), an advertisement; 304 of the
   * run's 382 titles were such words, and the director's video was never a candidate.
   */
  it("takes every result's title from the words after its markers, its views in the short form, and no playlist or advertisement", () => {
    const page = {
      text: [
        "⟦1⟧ Skip navigation",
        "Shorts",
        "⟦7⟧ ⟦img 1⟧",
        "⟦7⟧ DECEIVED | Katie Kleiger",
        "546 views",
        "⟦8⟧ ⟦img 2⟧",
        "⟦8⟧ Meet Playwright Katie Kleiger | DIFFERENT WORDS FOR HAPPINESS",
        "78 views",
        "⟦11⟧ ⟦img 5⟧",
        "1:05",
        "⟦11⟧ Director Laura Kepley on the World Premiere of DIFFERENT WORDS FOR HAPPINESS | Everyman Theatre",
        "38 10d ago",
        "⟦12⟧",
        "⟦12⟧ Everyman Theatre",
        "DIFFERENT WORDS FOR HAPPINESS is a fresh, funny, and thrilling examination ...",
        "⟦13⟧",
        "⟦13⟧ EMMA | Interview with Director Laura Kepley",
        "10K 5mo ago",
        "⟦12⟧ Everyman Theatre",
        "⟦16⟧",
        "⟦16⟧ Everyman Theatre Presents Different Words for Happiness",
        "134 5d ago",
        "⟦18⟧",
        "7 videos",
        "⟦18⟧ DECEIVED",
        "⟦12⟧ Everyman Theatre ⟦12⟧ Playlist",
        "⟦18⟧ Secret of the Set | Episode 6 | DECEIVED · 5:17",
        "⟦19⟧ DECEIVED | Katie Kleiger · 0:39",
        "⟦20⟧ View full playlist",
        "⟦30⟧",
        "0:18",
        "⟦30⟧ Bundle your home and auto policies.",
        "Sponsored",
        "⟦31⟧",
        "⟦31⟧ A cabaret series this month",
        "242 Streamed 2y ago",
        "⟦25⟧ WJZ",
        "⟦32⟧",
        "1:05 Now playing",
      ].join("\n"),
      links: [
        { n: 1, url: "https://www.youtube.com/", text: "YouTube Home" },
        { n: 7, url: "https://www.youtube.com/shorts/E_AJjOsCwh0", text: "DECEIVED | Katie Kleiger" },
        { n: 8, url: "https://www.youtube.com/shorts/RRcm6SnaN78", text: "Meet Playwright Katie Kleiger | DIFFERENT WORDS FOR HAPPINESS" },
        { n: 11, url: "https://www.youtube.com/watch?v=8KBmOl7rCVk&pp=x", text: "1:05 Now playing" },
        { n: 12, url: "https://www.youtube.com/@EverymanTheatre", text: "Go to channel Everyman Theatre" },
        { n: 13, url: "https://www.youtube.com/watch?v=c8YHrLOhX3w&pp=x", text: "true" },
        { n: 16, url: "https://www.youtube.com/watch?v=Pd8N8BmKQiw&pp=x", text: "true" },
        { n: 18, url: "https://www.youtube.com/watch?v=w30VEtTN_-g&list=PLx", text: "7 videos" },
        { n: 19, url: "https://www.youtube.com/watch?v=E_AJjOsCwh0&list=PLx", text: "DECEIVED | Katie Kleiger · 0:39" },
        { n: 20, url: "https://www.youtube.com/playlist?list=PLx", text: "View full playlist" },
        { n: 25, url: "https://www.youtube.com/@WJZ13TV", text: "Go to channel WJZ" },
        { n: 30, url: "https://www.youtube.com/watch?v=adadadadada", text: "0:18" },
        { n: 31, url: "https://www.youtube.com/watch?v=MR4JYPBqLLc&pp=x", text: "true" },
        { n: 32, url: "https://www.youtube.com/watch?v=notitle0000&pp=x", text: "true" },
      ],
    };
    const { videos, untitled } = videoResults(page);
    expect(videos.map((v) => [v.title, v.channel, v.views, v.age])).toEqual([
      ["DECEIVED | Katie Kleiger", null, 546, null],
      ["Meet Playwright Katie Kleiger | DIFFERENT WORDS FOR HAPPINESS", null, 78, null],
      ["Director Laura Kepley on the World Premiere of DIFFERENT WORDS FOR HAPPINESS | Everyman Theatre", "Everyman Theatre", 38, "10d ago"],
      ["EMMA | Interview with Director Laura Kepley", "Everyman Theatre", 10_000, "5mo ago"],
      // Its views its own, not the playlist's after it ("· 0:39 … View full playlist"); no channel shown, never the playlist's.
      ["Everyman Theatre Presents Different Words for Happiness", null, 134, "5d ago"],
      ["A cabaret series this month", "WJZ", 242, "2y ago"],
    ]);
    expect(videos.map((v) => v.url)).toContain("https://www.youtube.com/watch?v=8KBmOl7rCVk");
    // Its thumbnail's words alone: counted, never shown to the model as a title.
    expect(untitled).toBe(1);
  });
});

/**
 * Run 50 (the manager's ruling, plan 300e352): the Nai.nuh / Nola Pierre card's search (searches/youtube-35.json) led
 * with the Nola Pierre Band's three videos, each linked watch?v=<id>&list=RD<id>&start_radio=1, YouTube's radio mix,
 * and all three were dropped as playlists. The page's shape as captured, ids made up; its playlist row (list=PL…,
 * "13 videos", "View full playlist") is still no video.
 */
describe("a results page whose leading videos carry a radio mix", () => {
  it("takes them as videos, first, with their channels and views; a playlist's row and an advertisement are still none", () => {
    const page = {
      text: [
        "⟦7⟧ ⟦img 1⟧", "8:13", '⟦7⟧ Nola Pierre Band - "E.D.W. (Empathize Don\'t Weaponize)" (Live at Stages Music Arts)', "165 7mo ago", "⟦8⟧", "⟦8⟧ Nola Pierre Band",
        "⟦9⟧ ⟦img 2⟧", "7:21", "⟦9⟧ Nola Pierre Band - Walk in the Park", "467 4y ago", "⟦10⟧", "⟦10⟧ Nola Pierre",
        "⟦11⟧ ⟦img 3⟧", "1:25", "⟦11⟧ Purple Haze cover by Nola Pierre Band", "455 4y ago", "⟦12⟧", "⟦12⟧ Oliver Unger Bassist",
        "⟦2⟧ ⟦13⟧ Get insights ⟦2⟧ ⟦14⟧ Dive into your data for insights and answers with Intuit Intelligence.", "Sponsored", "Intuit QuickBooks",
        "⟦25⟧", "13 videos", "⟦25⟧ Gina Filly songs", "⟦26⟧ Gina Filly", "⟦27⟧ A Man Can Cry · 3:32", "⟦29⟧ View full playlist",
        "⟦15⟧", "⟦15⟧ How did Nola fit EVERY animal on the Ark? The Islamic Truth", "17K 4mo ago", "⟦16⟧", "⟦16⟧ Deen Academy",
      ].join("\n"),
      links: [
        { n: 7, url: "https://www.youtube.com/watch?v=edwedwedw01&list=RDedwedwedw01&start_radio=1&pp=x", text: "8:13 Now playing" },
        { n: 8, url: "https://www.youtube.com/@NolaPierreBand", text: "Go to channel Nola Pierre Band" },
        { n: 9, url: "https://www.youtube.com/watch?v=walkwalkw02&list=RDwalkwalkw02&start_radio=1&pp=x", text: "7:21 Now playing" },
        { n: 10, url: "https://www.youtube.com/@NolaPierre", text: "Go to channel Nola Pierre" },
        { n: 11, url: "https://www.youtube.com/watch?v=purplepur03&list=RDpurplepur03&start_radio=1&pp=x", text: "1:25 Now playing" },
        { n: 12, url: "https://www.youtube.com/@oliverungerbassist9850", text: "Go to channel Oliver Unger Bassist" },
        { n: 13, url: "https://www.youtube.com/watch?v=intuitad004", text: "Get insights" },
        { n: 25, url: "https://www.youtube.com/watch?v=playlist005&list=PLXv1FCH5Wxh8", text: "13 videos" },
        { n: 26, url: "https://www.youtube.com/@ginafilly9264", text: "Gina Filly" },
        { n: 27, url: "https://www.youtube.com/watch?v=playlist006&list=PLXv1FCH5Wxh8&pp=x", text: "A Man Can Cry · 3:32" },
        { n: 29, url: "https://www.youtube.com/playlist?list=PLXv1FCH5Wxh8", text: "View full playlist" },
        { n: 15, url: "https://www.youtube.com/watch?v=nolasarkk07&pp=x", text: "true" },
        { n: 16, url: "https://www.youtube.com/@deenacademyofficial", text: "Go to channel Deen Academy" },
      ],
    };
    const { videos } = videoResults(page);
    expect(videos.map((v) => [v.url, v.title, v.channel, v.views])).toEqual([
      ["https://www.youtube.com/watch?v=edwedwedw01", 'Nola Pierre Band - "E.D.W. (Empathize Don\'t Weaponize)" (Live at Stages Music Arts)', "Nola Pierre Band", 165],
      ["https://www.youtube.com/watch?v=walkwalkw02", "Nola Pierre Band - Walk in the Park", "Nola Pierre", 467],
      ["https://www.youtube.com/watch?v=purplepur03", "Purple Haze cover by Nola Pierre Band", "Oliver Unger Bassist", 455],
      ["https://www.youtube.com/watch?v=nolasarkk07", "How did Nola fit EVERY animal on the Ark? The Islamic Truth", "Deen Academy", 17_000],
    ]);
  });
});

describe("the pick", () => {
  const videos = [
    { n: 1, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "A", channel: null, views: 1000, age: null },
    { n: 2, url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", title: "B", channel: null, views: 50_000, age: null },
    { n: 3, url: "https://www.youtube.com/watch?v=ccccccccccc", title: "C", channel: null, views: 9_000_000, age: null },
  ];

  it("keeps the most viewed of the confident matches naming one of the happening's own people", () => {
    const answer = {
      matches: [
        { n: 1, person: "Rosa Lee", inVideo: "Rosa Lee", confident: true },
        { n: 2, person: "rosa lee", inVideo: "Rosa Lee (soprano)", confident: true },
        // Not confident; not one of its people; no one named in the video; not a video it was shown.
        { n: 3, person: "Rosa Lee", inVideo: "Rosa Parks", confident: false },
        { n: 3, person: "Someone Else", inVideo: "Someone Else", confident: true },
        { n: 3, person: "Rosa Lee", inVideo: "", confident: true },
        { n: 9, person: "Rosa Lee", inVideo: "Rosa Lee", confident: true },
      ],
    };
    expect(pickTrailer(answer, videos, ["Rosa Lee"], "Rosa Lee sings")).toEqual({ url: videos[1]!.url, title: "B", channel: null, views: 50_000, human: "rosa lee", from: "search", about: "person" });
  });

  it("keeps nothing without a confident, named match", () => {
    expect(pickTrailer({ matches: [{ n: 3, person: "Rosa Lee", inVideo: "Rosa Parks", confident: false }] }, videos, ["Rosa Lee"], "Rosa Lee sings")).toBeNull();
    expect(pickTrailer(null, videos, ["Rosa Lee"], "Rosa Lee sings")).toBeNull();
  });

  /** Plan d14be3c, run 25: "DECEIVED | Katie Kleiger" (the playwright, another play) taken over Everyman's own video. */
  it("keeps a confident video about the happening itself over a person's, whatever their views, and only one that names it", () => {
    const run25 = [
      { n: 1, url: "https://www.youtube.com/watch?v=deceived000", title: "DECEIVED | Katie Kleiger", channel: "Short Films", views: 90_000, age: null },
      { n: 2, url: "https://www.youtube.com/watch?v=everyman000", title: "Director Laura Kepley on the World Premiere of DIFFERENT WORDS FOR HAPPINESS", channel: "Everyman Theatre", views: 800, age: null },
      { n: 3, url: "https://www.youtube.com/watch?v=otherplay00", title: "Everyman Theatre season trailer", channel: "Everyman Theatre", views: 5_000, age: null },
    ];
    const title = "Different Words for Happiness";
    const answer = {
      matches: [
        { n: 1, about: "person", person: "Katie Kleiger", inVideo: "Katie Kleiger", confident: true },
        { n: 2, about: "happening", person: null, inVideo: null, confident: true },
        // Said to be the happening's, but it does not name it: not kept.
        { n: 3, about: "happening", person: null, inVideo: null, confident: true },
      ],
    };
    expect(pickTrailer(answer, run25, ["Katie Kleiger"], title)).toEqual({ url: run25[1]!.url, title: run25[1]!.title, channel: "Everyman Theatre", views: 800, human: null, from: "search", about: "happening" });
    // Without it, the person's video, its link "youtube" as every trailer's (be9bba5).
    const persons = pickTrailer({ matches: [answer.matches[0], answer.matches[2]] }, run25, ["Katie Kleiger"], title)!;
    expect(persons).toMatchObject({ url: run25[0]!.url, human: "Katie Kleiger", about: "person" });
    expect(trailerLabel(persons)).toBe("youtube");
    // Not confident: nothing.
    expect(pickTrailer({ matches: [{ ...answer.matches[1], confident: false }] }, run25, [], title)).toBeNull();
    // The prompt ranks the happening's own first, and the schema asks which kind each is.
    const prompt = trailerPrompt(title, ["Katie Kleiger"], run25);
    expect(prompt.system.indexOf("about: happening")).toBeLessThan(prompt.system.indexOf("about: person"));
    expect(JSON.stringify(TRAILER_SCHEMA)).toContain('"enum":["happening","person"]');
  });

  it("says a trailer's link words: youtube, whatever the video is about (the owner's ruling, be9bba5)", () => {
    expect(trailerLabel({ human: null, from: "own-page" })).toBe("youtube");
    expect(trailerLabel({ human: null, from: "curator" })).toBe("youtube");
    expect(trailerLabel({ human: null, from: "search", about: "happening" })).toBe("youtube");
    expect(trailerLabel({ human: "Bloody  Crying Twinks", from: "search", about: "person" })).toBe("youtube");
    expect(trailerLabel({ human: "Kut Klose", from: "search" })).toBe("youtube");
  });

  it("names a title by its own words, run together or apart", () => {
    expect(namesTitle("T4Tfest — A Benefit Show for Trans Rights", "/e/t4tfest-a-benefit-tickets-1999309684085", 1)).toBe(true);
    expect(namesTitle("Different Words for Happiness", "DIFFERENT WORDS FOR HAPPINESS premiere")).toBe(true);
    expect(namesTitle("Different Words for Happiness", "words of wisdom")).toBe(false);
    expect(namesTitle("Different Words for Happiness", "words of wisdom", 1)).toBe(true);
    // Nothing of its own to name it by: never named.
    expect(namesTitle("The Show", "the show")).toBe(false);
  });

  it("reads a privacy-mode embed as the same video", () => {
    expect(youtubeVideoUrl("https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
    expect(youtubeVideoUrl("https://www.youtube.com/embed/abcdefghijk")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
  });
});

/**
 * The owner's own method (plan 260e341) and card (d) of plan a5c0cfd, on run 57's Nervous Verbs: its acts' search
 * (searches/youtube-77.json, its videos' titles and channels kept as the fixture) named an act by a 2010 clip titled
 * "Poker star", the judge kept none, and no act's own page was read.
 */
describe.skipIf(absent("test/fixtures/bmoretgif/youtube-77-nervous-verbs-run-57.json") || absent("test/fixtures/bmoretgif/youtube-run-58.json"))("the search by the owner's method", () => {
  const run57 = JSON.parse(held("test/fixtures/bmoretgif/youtube-77-nervous-verbs-run-57.json", '{"videos":[],"people":[]}')) as { capture: string; people: string[]; videos: { title: string; channel: string; views: number | null; age: string | null }[] };
  const ids = "abcdefghijklmnopqrstuvwxyz";
  /** A results page drawn as YouTube draws one: each video's title link, then its channel's link. */
  const resultsPage = (videos: { title: string; channel: string; views: number | null }[], at = 0) => {
    const id = (i: number) => `${ids[(at + i) % 26]!.repeat(6)}${String(at + i).padStart(5, "0")}`;
    return {
      text: videos.map((v, i) => `⟦${2 * i + 1}⟧ ${v.title}\n⟦${2 * i + 2}⟧ ${v.channel}\n${v.views ?? 0} views · 2 years ago`).join("\n"),
      links: videos.flatMap((v, i) => [
        { n: 2 * i + 1, url: `https://www.youtube.com/watch?v=${id(i)}`, text: v.title },
        { n: 2 * i + 2, url: `https://www.youtube.com/@${v.channel.replace(/[^A-Za-z0-9]/g, "")}`, text: v.channel },
      ]),
    };
  };
  type Page = Awaited<ReturnType<TrailerLook>>;
  const read = (page: ReturnType<typeof resultsPage>): Page => ({ videos: videoResults(page).videos, read: true, links: page.links });
  const q = (query: string) => `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  /** Run 57's query for the three, as searches/youtube-77.json's address has it. */
  const RUN57 = q('"Nervous Verbs" OR "The Crowd Scene" OR "Poker Star" Baltimore');
  const RUN57_BARE = q('"Nervous Verbs" OR "The Crowd Scene" OR "Poker Star"');
  const NERVOUS = q('"Nervous Verbs"');
  const CHANNEL = "https://www.youtube.com/@NervousVerbs/videos";
  /** run 57's pages, the act's own search and channel as 6 November's views-sorted search showed them. */
  const pages: Record<string, Page> = {
    [RUN57]: read(resultsPage(run57.videos)),
    [NERVOUS]: read(resultsPage([
      { title: 'Nervous Verbs - "I Am of Tremelo" | Music Video', channel: "Don Giovanni", views: 10571 },
      { title: "Nervous Verbs - Will You Bring This Body Home (Official Video)", channel: "Nervous Verbs", views: 65 },
    ], 12)),
    [CHANNEL]: read(resultsPage([
      { title: "Nervous Verbs - Will You Bring This Body Home (Official Video)", channel: "Nervous Verbs", views: 65 },
      { title: "I Have Seen Ruins", channel: "Nervous Verbs", views: 174 },
    ], 14)),
  };
  const run = async (acts: string[], keep: (videos: readonly Video[]) => Trailer | null, more: Record<string, Page> = {}, already: string[] = []) => {
    const looked: [string, boolean][] = [];
    const judged: string[][] = [];
    const look: TrailerLook = async (url, channel) => {
      looked.push([url, channel]);
      const all = { ...pages, ...more };
      return url in all ? all[url]! : { videos: [], read: true, links: [] };
    };
    const result = await trailerBySearch(acts, look, async (videos) => (judged.push(videos.map((v) => v.title)), keep(videos)), already);
    return { result, looked, judged };
  };
  const trailerOf = (video: Video): Trailer => ({ url: video.url, title: video.title, channel: video.channel, views: video.views, human: "Nervous Verbs", from: "search", about: "person" });
  /** The judge as run 57's: nothing on the acts' page; on another, the first video by the act. */
  const judgeLike57 = (videos: readonly Video[]) => {
    const own = videos.find((v) => v.channel === "Nervous Verbs");
    return videos.some((v) => v.title === "Poker star") || !own ? null : trailerOf(own);
  };

  it("adds Baltimore only for an ambiguous name, by run 57's acts", () => {
    expect(run57.capture).toMatch(/youtube-77\.json \(run 57/);
    for (const name of ["Poker Star", "The Crowd Scene", "Gasket", "Friends", "TEN", "Wolf & Bear", "Brittany", "Ron", "Arbouretum", "Muscle", "Boats!", "Pearl", "The Wrecks"]) expect([name, ambiguousName(name)]).toEqual([name, true]);
    for (const name of ["Nervous Verbs", "Alive Internet Theory", "Stinking Lizaveta", "Lola5", "@dagmmusic", "Hiro Hubbard", "Jacob Sellner & The Optimists", "A Sound Of Thunder", "Big Red Machine", "@friends", "White Ron", "Kid Taylor", "Kid Sistr", "Ron White", "Chris Ferguson", "Lenore Raphael", "Hilliard Greene", ""]) expect([name, ambiguousName(name)]).toEqual([name, false]);
    // Run 57's query, as it was: Poker Star and The Crowd Scene want Baltimore, so the three together have it.
    expect(actsSearchUrl(run57.people)).toBe(RUN57);
    expect(actsSearchUrl(["Nervous Verbs"])).toBe(NERVOUS);
    expect(actsSearchUrl(["Poker Star"])).toBe(q('"Poker Star" Baltimore'));
    expect(actsSearchUrl(['  "Nervous"  Verbs ', "", "a", "b", "c", "d", "e"])).toBe(q('"Nervous Verbs" OR "a" OR "b" OR "c" OR "d" Baltimore'));
    expect(actsSearchUrl(["", " "])).toBeNull();
  });

  it("finds an act's own channel among a page's channel links, and orders its videos by popularity", () => {
    const links = [
      { url: "https://www.youtube.com/@DonGiovanniRecords", text: "Don Giovanni" },
      { url: "https://www.youtube.com/@NervousVerbs", text: "Go to channel Nervous Verbs" },
      { url: "https://www.youtube.com/@NervousVerbsLive/featured", text: "Nervous Verbs Live" },
      { url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", text: "Nervous Verbs" },
    ];
    expect(actChannelsOn(links, ["Nervous Verbs", "Poker Star"])).toEqual([CHANNEL]);
    expect(actChannelsOn(links, ["Poker Star"])).toEqual([]);
    const v = (n: number, views: number | null) => ({ n, url: `u${n}`, title: `t${n}`, channel: "c", views, age: null });
    expect(byPopularity([v(1, 168), v(2, 218), v(3, null), v(4, 837)]).map((x) => [x.n, x.url])).toEqual([[1, "u4"], [2, "u2"], [3, "u1"], [4, "u3"]]);
  });

  it("searches each act alone when the acts' page names one but keeps nothing, and reads the act's channel there, by popularity", async () => {
    const { result, looked, judged } = await run(run57.people, judgeLike57);
    // Run 57's page with "Baltimore" kept nothing: tried once bare, then the first act alone.
    expect(looked).toEqual([[RUN57, false], [RUN57_BARE, false], [NERVOUS, false], [CHANNEL, true]]);
    // The acts' page judged once; then the act's channel, its most viewed first; its own search's page is not judged.
    expect(judged).toEqual([run57.videos.map((v) => v.title), ["I Have Seen Ruins", "Nervous Verbs - Will You Bring This Body Home (Official Video)"]]);
    expect(result).toMatchObject({ byAct: true, byChannel: true, trailer: { title: "I Have Seen Ruins", views: 174 } });
  });

  it("stops at the first kept: an act's channel on the acts' page before the page; the listing's channel never read again", async () => {
    const together = q('"Nervous Verbs" OR "Kid Sistr"');
    const onIt = { [together]: read(resultsPage([{ title: "Kid Sistr live", channel: "Someone", views: 5 }, { title: "Ruins", channel: "Nervous Verbs", views: 9 }])) };
    const first = await run(["Nervous Verbs", "Kid Sistr"], judgeLike57, onIt);
    expect(first.looked).toEqual([[together, false], [CHANNEL, true]]);
    expect(first.result).toMatchObject({ byAct: false, byChannel: true });
    // The channel the listing linked, read already: the page judged instead, and kept.
    const listed = await run(["Nervous Verbs", "Kid Sistr"], judgeLike57, onIt, [CHANNEL]);
    expect(listed.looked).toEqual([[together, false]]);
    expect(listed.result).toMatchObject({ byAct: false, byChannel: false, trailer: { title: "Ruins" } });
  });

  it("reads a channel once, judges a channel only when its videos name an act, and the acts' page once", async () => {
    const together = q('"Nervous Verbs" OR "Kid Sistr"');
    const withChannel = read(resultsPage([{ title: "Poker star", channel: "alliodoido", views: 55 }, { title: "Ruins", channel: "Nervous Verbs", views: 9 }]));
    // The channel kept nothing on the acts' page; the act's own search shows it again: not read again, its page judged.
    const again = await run(["Nervous Verbs", "Kid Sistr"], () => null, { [together]: withChannel, [NERVOUS]: withChannel });
    expect(again.looked).toEqual([[together, false], [CHANNEL, true], [NERVOUS, false]]);
    expect(again.judged).toHaveLength(3);
    expect(again.result).toEqual({ trailer: null, byAct: false, byChannel: false });
    // A channel whose videos name no act is not judged; reads stopped on a channel: nothing more read or judged.
    const stranger = await run(["Nervous Verbs", "Kid Sistr"], () => null, { [together]: withChannel, [NERVOUS]: withChannel, [CHANNEL]: read(resultsPage([{ title: "A cat video", channel: "Cats", views: 3 }])) });
    expect(stranger.judged.flat()).not.toContain("A cat video");
    const stops = await run(["Nervous Verbs", "Kid Sistr"], () => null, { [together]: withChannel, [CHANNEL]: null });
    expect(stops.looked).toEqual([[together, false], [CHANNEL, true]]);
    expect(stops.judged).toEqual([]);
    // The acts' page named one and kept nothing, and no act's page names one: it is not judged a second time.
    const nothing = read(resultsPage([{ title: "A cat video", channel: "Cats", views: 1 }]));
    const named = read(resultsPage([{ title: "Poker star", channel: "alliodoido", views: 55 }]));
    const once = await run(["Poker Star", "Kid Sistr"], () => null, { [q('"Poker Star" OR "Kid Sistr" Baltimore')]: named, [q('"Poker Star" Baltimore')]: nothing, [q('"Kid Sistr"')]: nothing });
    expect(once.judged).toEqual([["Poker star"]]);
    // Only the first two acts are searched alone; a page never read is never judged.
    const three = await run(["Nervous Verbs", "Kid Sistr", "Stinking Lizaveta"], () => null, { [NERVOUS]: nothing, [q('"Kid Sistr"')]: nothing });
    expect(three.looked.map(([url]) => url)).toEqual([q('"Nervous Verbs" OR "Kid Sistr" OR "Stinking Lizaveta"'), NERVOUS, q('"Kid Sistr"')]);
    const gone = await run(["Nervous Verbs"], () => null, { [NERVOUS]: null });
    expect(gone.judged).toEqual([]);
  });

  it("keeps the old ways: an act's page judged when the acts' names none; the acts' page judged when no page names one", async () => {
    const together = q('"Nervous Verbs" OR "Kid Sistr"');
    const nothing = read(resultsPage([{ title: "A cat video", channel: "Cats", views: 1 }]));
    const page = read(resultsPage([{ title: "Kid Sistr - live at the Ottobar", channel: "OttobarTV", views: 900 }], 3));
    const kept = (videos: readonly Video[]) => (videos[0]!.title.startsWith("Kid Sistr") ? trailerOf(videos[0]!) : null);
    // The first act's search names none; the second's does, and is judged (Kid Sistr is searched bare: no ambiguity).
    const byAct = await run(["Nervous Verbs", "Kid Sistr"], kept, { [together]: nothing, [NERVOUS]: nothing, [q('"Kid Sistr"')]: page });
    expect(byAct.looked.map(([url]) => url)).toEqual([together, NERVOUS, q('"Kid Sistr"')]);
    expect(byAct.result).toMatchObject({ byAct: true, byChannel: false, trailer: { title: "Kid Sistr - live at the Ottobar" } });
    // No page names one: the acts' page judged as it is, once.
    const none = await run(["Nervous Verbs", "Kid Sistr"], () => null, { [together]: nothing, [NERVOUS]: nothing, [q('"Kid Sistr"')]: nothing });
    expect(none.judged).toEqual([["A cat video"]]);
    expect(none.result).toEqual({ trailer: null, byAct: false, byChannel: false });
    // One act: its own search is the acts' page, never read twice.
    const one = await run(["Nervous Verbs"], () => null, { [NERVOUS]: nothing });
    expect(one.looked).toEqual([[NERVOUS, false]]);
  });

  it("reads nothing more once reads stop, and searches no act after a page that could not be read", async () => {
    const stopped = await run(run57.people, judgeLike57, { [NERVOUS]: null });
    expect(stopped.looked).toEqual([[RUN57, false], [RUN57_BARE, false], [NERVOUS, false]]);
    expect(stopped.result).toEqual({ trailer: null, byAct: false, byChannel: false });
    const channelStopped = await run(run57.people, judgeLike57, { [CHANNEL]: null });
    expect(channelStopped.looked.at(-1)).toEqual([CHANNEL, true]);
    expect(channelStopped.result.trailer).toBeNull();
    const unread = await run(run57.people, judgeLike57, { [RUN57]: { videos: [], read: false } });
    expect(unread.looked).toEqual([[RUN57, false]]);
    expect(await run([], judgeLike57)).toMatchObject({ looked: [], result: { trailer: null } });
  });

  it("searches a full name bare, and tries a \"Baltimore\" search that keeps nothing once bare (plan 1bcf553)", async () => {
    // Run 57's Lenore Raphael and Hilliard Greene: three searches with Baltimore found nothing; bare finds Hilliard Greene's channel.
    expect(actsSearchUrl(["Lenore Raphael", "Hilliard Greene"])).toBe(q('"Lenore Raphael" OR "Hilliard Greene"'));
    const nothing = read(resultsPage([{ title: "A cat video", channel: "Cats", views: 1 }]));
    const live = read(resultsPage([{ title: "Poker Star live at the Ottobar", channel: "OttobarTV", views: 900 }], 5));
    const kept = (videos: readonly Video[]) => (videos[0]?.title.includes("live") ? trailerOf(videos[0]) : null);
    const twoAmbiguous = ["Poker Star", "Gasket"];
    const B = q('"Poker Star" OR "Gasket" Baltimore');
    const bare = await run(twoAmbiguous, kept, { [B]: nothing, [q('"Poker Star" OR "Gasket"')]: live });
    expect(bare.looked.map(([url]) => url)).toEqual([B, q('"Poker Star" OR "Gasket"')]);
    expect(bare.result).toMatchObject({ byAct: false, byChannel: false, trailer: { title: "Poker Star live at the Ottobar" } });
    // Once in all: the acts' bare page keeps nothing too, and each act's own "Baltimore" page is not tried bare again.
    const once = await run(twoAmbiguous, kept, { [B]: nothing, [q('"Poker Star" OR "Gasket"')]: nothing, [q('"Poker Star" Baltimore')]: nothing, [q('"Gasket" Baltimore')]: nothing });
    expect(once.looked.map(([url]) => url)).toEqual([B, q('"Poker Star" OR "Gasket"'), q('"Poker Star" Baltimore'), q('"Gasket" Baltimore')]);
    expect(once.judged).toEqual([["A cat video"]]);
    // A "Baltimore" page that keeps its video is not tried bare; a bare page naming an act and keeping none means the acts'
    // page, which named none, is not judged at the end.
    const first = await run(twoAmbiguous, kept, { [B]: live });
    expect(first.looked.map(([url]) => url)).toEqual([B]);
    const namedBare = await run(twoAmbiguous, () => null, { [B]: nothing, [q('"Poker Star" OR "Gasket"')]: live, [q('"Poker Star" Baltimore')]: nothing, [q('"Gasket" Baltimore')]: nothing });
    expect(namedBare.judged).toEqual([["Poker Star live at the Ottobar"]]);
    // A bare search is never tried again; nor a page that could not be read.
    const distinct = await run(["Nervous Verbs"], kept, { [NERVOUS]: nothing });
    expect(distinct.looked).toEqual([[NERVOUS, false]]);
    const unread = await run(twoAmbiguous, kept, { [B]: { videos: [], read: false } });
    expect(unread.looked.map(([url]) => url)).toEqual([B]);
  });

  it("quotes a happening's distinctive title beside its acts, and takes a video that names it (plan 1bcf553)", async () => {
    // Run 57's John Barleycorn Must Die: the owner's "Pique Collective" OR "John Barleycorn Must Die" found the company's channel.
    for (const title of ["John Barleycorn Must Die", "Read With Pride: Awakened"]) expect([title, distinctiveTitle(title)]).toEqual([title, true]);
    for (const title of ["Opening Reception", "Industry Night", "The Pink Social Mixer", "Fall Fest", "Ron White", "Jazz Brunch", ""]) expect([title, distinctiveTitle(title)]).toEqual([title, false]);
    expect(actsSearchUrl(["Pique Collective"], "John Barleycorn Must Die")).toBe(q('"Pique Collective" OR "John Barleycorn Must Die"'));
    expect(titleOwn("John Barleycorn Must Die", ["Pique Collective"])).toBe("John Barleycorn Must Die");
    // A title that is its acts' names says nothing more; an ambiguous act still brings Baltimore, the title none of its own.
    expect(actsSearchUrl(run57.people, "Nervous Verbs, The Crowd Scene, Poker Star")).toBe(RUN57);
    expect(actsSearchUrl(["Poker Star"], "John Barleycorn Must Die", true)).toBe(q('"Poker Star" OR "John Barleycorn Must Die"'));
    const PIQUE = q('"Pique Collective" OR "John Barleycorn Must Die"');
    const play = read(resultsPage([{ title: "JOHN BARLEYCORN MUST DIE - a puppet show", channel: "Black Cherry Puppet Theater", views: 300 }], 7));
    const keepPlay = (videos: readonly Video[]) => (videos[0]!.title.startsWith("JOHN") ? { ...trailerOf(videos[0]!), human: null, about: "happening" as const } : null);
    const found = await trailerBySearch(["Pique Collective"], async (url) => (url === PIQUE ? play : { videos: [], read: true, links: [] }), async (videos) => keepPlay(videos), [], "John Barleycorn Must Die");
    expect(found).toMatchObject({ byAct: false, byChannel: false, trailer: { title: "JOHN BARLEYCORN MUST DIE - a puppet show" } });
    // Kept on the acts' page itself, as naming the title: no act searched alone.
    const looked: string[] = [];
    await trailerBySearch(["Pique Collective"], async (url) => (looked.push(url), url === PIQUE ? play : { videos: [], read: true, links: [] }), async (videos) => keepPlay(videos), [], "John Barleycorn Must Die");
    expect(looked).toEqual([PIQUE]);
    // A title that is not distinctive is never quoted, beside any act.
    expect(titleOwn("Opening Reception", ["Pique Collective"])).toBe("");
    expect(actsSearchUrl(["Pique Collective"], "Opening Reception")).toBe(q('"Pique Collective"'));
    // Without the title, that page names no act and is judged only as the last resort, after each act alone.
    const judged: string[] = [];
    await trailerBySearch(["Pique Collective"], async (url) => (url === q('"Pique Collective"') ? play : { videos: [], read: true, links: [] }), async (videos) => (judged.push(videos[0]?.title ?? "none"), null));
    expect(judged).toEqual(["JOHN BARLEYCORN MUST DIE - a puppet show"]);
  });

  describe("on run 58's own pages (plan 90790e5)", () => {
    const run58 = JSON.parse(held("test/fixtures/bmoretgif/youtube-run-58.json", '{"searches":[]}')) as { capture: string; searches: { file: string; card: string; people: string[]; videos: { title: string; channel: string | null; views: number | null }[] }[] };
    const page58 = (file: string) => {
      const found = run58.searches.find((s) => s.file === file)!;
      return { ...found, page: read(resultsPage(found.videos.map((v) => ({ title: v.title, channel: v.channel ?? "Somebody", views: v.views })), Number(file.match(/\d+/)![0]))) };
    };
    const refuseAll = () => null;

    it("cuts a player's instrument from the name, and names an act whatever its ensemble's size", () => {
      expect(run58.capture).toMatch(/run 58/);
      const arcis = page58("youtube-21.json");
      expect(arcis.people.map(actName)).toEqual(["Claus Hierluksch", "Bernardo Pereira", "Sonia Tcherepanov", "Jure Knez"]);
      for (const kept of ["Father Sokka & T.A.T.", "Smith, Jr.", "Boats!", "Gasket, Ferment"]) expect(actName(kept)).toBe(kept);
      // Liam Herbie Quintet's page (youtube-96) leads with the Liam Herbie Quartet: the act's own, by its words.
      const liam = page58("youtube-96.json");
      expect(namesAnAct(liam.page!.videos, ["Liam Herbie Quintet"])).toBe(true);
      expect(actsNamed(liam.page!.videos, ["Liam Herbie Quintet", "Arcis Saxophone Quartet"])).toEqual(["Liam Herbie Quintet"]);
      // An ensemble's word alone, or with an article, is still the whole name.
      expect(actsNamed([{ title: "The Band - The Weight", channel: null }], ["The Band"])).toEqual(["The Band"]);
      expect(actsNamed([{ title: "the weight", channel: null }], ["The Band"])).toEqual([]);
    });

    it("searches a one-word act with Baltimore, and goes on to the next act when only an ambiguous one was named", async () => {
      // Muscle, Lackey, Rearranged Face: run 58 searched them bare; its pages (youtube-145, 146) named "Muscle" by anatomy lessons.
      const muscle = page58("youtube-145.json");
      const acts = muscle.people;
      expect(actsSearchUrl(acts)).toBe(q('"Muscle" OR "Lackey" OR "Rearranged Face" Baltimore'));
      const lackey = read(resultsPage([{ title: "Lackey - live at the Ottobar", channel: "Lackey", views: 400 }], 30));
      const keepLive = (videos: readonly Video[]) => {
        const live = videos.find((v) => v.title.startsWith("Lackey - live"));
        return live ? trailerOf(live) : null;
      };
      const { result, looked, judged } = await run(acts, keepLive, {
        [q('"Muscle" OR "Lackey" OR "Rearranged Face" Baltimore')]: muscle.page,
        [q('"Muscle" OR "Lackey" OR "Rearranged Face"')]: muscle.page,
        [q('"Muscle" Baltimore')]: page58("youtube-146.json").page,
        [q('"Lackey" Baltimore')]: lackey,
      });
      expect(looked.map(([url]) => url)).toEqual([
        q('"Muscle" OR "Lackey" OR "Rearranged Face" Baltimore'),
        q('"Muscle" OR "Lackey" OR "Rearranged Face"'),
        q('"Muscle" Baltimore'),
        q('"Lackey" Baltimore'),
        // The act's own channel on its page.
        "https://www.youtube.com/@Lackey/videos",
      ]);
      // Judged: the acts' page, its bare twin, Muscle's own and Lackey's (its channel, read, named nothing).
      expect(judged).toHaveLength(4);
      expect(result).toMatchObject({ byAct: true, byChannel: false, trailer: { title: "Lackey - live at the Ottobar" } });
      // Boats! and Pearl likewise ambiguous; a two-word act of ordinary words is not.
      expect(actsSearchUrl(page58("youtube-141.json").people.slice(0, 1))).toBe(q('"Boats!" Baltimore'));
      expect(actsSearchUrl(["Pearl"])).toBe(q('"Pearl" Baltimore'));
      // A page naming a distinctive act and keeping none still ends the acts' own searches.
      const pearl = page58("youtube-68.json");
      const distinct = await run(["Liam Herbie Quintet", "Stinking Lizaveta"], refuseAll, { [q('"Liam Herbie Quintet" OR "Stinking Lizaveta"')]: read(resultsPage([{ title: "A cat", channel: "Cats", views: 1 }])), [q('"Liam Herbie Quintet"')]: page58("youtube-96.json").page });
      expect(distinct.looked.map(([url]) => url).at(-1)).toBe(q('"Liam Herbie Quintet"'));
      expect(pearl.page!.videos.length).toBe(12);
    });

    it("drops an act that is the card's venue or place, and takes a player by name", async () => {
      // Run 58's anniversary card listed its own brewery first among its people (its file is not kept: see the fixture).
      const looked: string[] = [];
      const look: TrailerLook = async (url) => (looked.push(url), { videos: [], read: true, links: [] });
      await trailerBySearch(["The Hall Brewery", "DJ Kidd Wiz"], look, async () => null, [], "", ["The Hall Brewery", null]);
      expect(looked[0]).toBe(q('"DJ Kidd Wiz"'));
      looked.length = 0;
      await trailerFirst(["  the hall  brewery ", "DJ Kidd Wiz"], look, async () => null, { venue: ["The Hall Brewery"] });
      expect(looked).toEqual([q('"DJ Kidd Wiz"')]);
      // Only the venue: no search at all.
      looked.length = 0;
      expect(await trailerBySearch(["The Hall Brewery"], look, async () => null, [], "", ["the hall brewery"])).toEqual({ trailer: null, byAct: false, byChannel: false });
      expect(looked).toEqual([]);
      // The quartet's players by name, their instruments cut, the title beside them (youtube-21's query, cleaned).
      const arcis = page58("youtube-21.json");
      expect(actsSearchUrl(arcis.people.map(actName), arcis.card)).toBe(q('"Claus Hierluksch" OR "Bernardo Pereira" OR "Sonia Tcherepanov" OR "Jure Knez" OR "Arcis Saxophone Quartet: Quirky Nightclub Chronicles"'));
    });

    it("takes each act once, and ends where reads stop or an ambiguous name was all a page named", async () => {
      const cat = read(resultsPage([{ title: "A cat video", channel: "Cats", views: 1 }]));
      // The same act twice, as a listing may give it: one name in the OR.
      const looked: string[] = [];
      await trailerBySearch(["Nervous Verbs", " nervous  verbs ", "Kid Sistr"], async (url) => (looked.push(url), { videos: [], read: true, links: [] }), async () => null);
      expect(looked[0]).toBe(q('"Nervous Verbs" OR "Kid Sistr"'));
      // Reads stop at an act's own page: nothing more, not even the acts' page judged at the last.
      const stopsAtAct = await run(["Nervous Verbs", "Kid Sistr"], () => null, { [q('"Nervous Verbs" OR "Kid Sistr"')]: cat, [NERVOUS]: null });
      expect(stopsAtAct.judged).toEqual([]);
      // Reads stop at the bare retry: no act searched alone.
      const B = q('"Muscle" OR "Gasket" Baltimore');
      const stopsAtBare = await run(["Muscle", "Gasket"], () => null, { [B]: cat, [q('"Muscle" OR "Gasket"')]: null });
      expect(stopsAtBare.looked.map(([url]) => url)).toEqual([B, q('"Muscle" OR "Gasket"')]);
      // An act's page named only an ambiguous act and kept nothing, the next named none: the acts' page, which named
      // none, is not judged at the last, as a page named one.
      const muscle = page58("youtube-146.json").page;
      const ambiguousOnly = await run(["Muscle", "Gasket"], () => null, { [B]: cat, [q('"Muscle" OR "Gasket"')]: cat, [q('"Muscle" Baltimore')]: muscle, [q('"Gasket" Baltimore')]: cat });
      expect(ambiguousOnly.judged).toHaveLength(1);
      expect(ambiguousOnly.judged[0]).toContain("Muscles, Part 1 - Muscle Cells: Crash Course Anatomy & Physiology #21");
    });

    it("splits the search: the acts' page judged first, the rest only when asked, in the order as before", async () => {
      const together = q('"Nervous Verbs" OR "Kid Sistr"');
      const both = read(resultsPage([{ title: "Kid Sistr live", channel: "Someone", views: 5 }, { title: "Ruins", channel: "Nervous Verbs", views: 9 }]));
      const looked: [string, boolean][] = [];
      const pages: Record<string, Page> = { [together]: both };
      const look: TrailerLook = async (url, channel) => (looked.push([url, channel]), url in pages ? pages[url]! : { videos: [], read: true, links: [] });
      // Kept on the acts' page: no continuation, and its act's channel never read.
      const kept = await trailerFirst(["Nervous Verbs", "Kid Sistr"], look, async (videos) => judgeLike57(videos));
      expect([kept.trailer?.title, kept.rest]).toEqual(["Ruins", null]);
      expect(looked).toEqual([[together, false]]);
      // Kept nothing: one page read, then the rest when asked: the act's channel first.
      looked.length = 0;
      const first = await trailerFirst(["Nervous Verbs", "Kid Sistr"], look, async () => null);
      expect([first.trailer, looked]).toEqual([null, [[together, false]]]);
      const later = await first.rest!();
      expect(looked.slice(1)[0]).toEqual([CHANNEL, true]);
      expect(later).toEqual({ trailer: null, byAct: false, byChannel: false });
      // Reads stopped at the first page: nothing more to ask.
      const stopped = await trailerFirst(["Nervous Verbs"], async () => null, async () => null);
      expect(stopped).toEqual({ trailer: null, byAct: false, byChannel: false, rest: null });
      // The whole search at once reads the act's channel before judging the acts' page, as collation has it today.
      looked.length = 0;
      await trailerBySearch(["Nervous Verbs", "Kid Sistr"], look, async () => null);
      expect(looked.slice(0, 2)).toEqual([[together, false], [CHANNEL, true]]);
    });
  });

  it("tells the judge the goal: one video representative of going, a performance over an interview or a still", () => {
    const { system } = trailerPrompt("Nervous Verbs", ["Nervous Verbs"], []);
    expect(system).toContain("The goal is one video representative of what going would be like: a performance, a set, a reading, the show itself.");
    expect(system).toMatch(/Prefer one over an interview, a talk about them, or a still picture/);
  });
});
