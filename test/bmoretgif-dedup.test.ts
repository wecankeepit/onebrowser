/**
 * M40 v2 (b): de-duplication, deterministic blocking then judgment inside a
 * block (04b4afd). Pinned:
 *
 * - one event's page links two listings into one; a curator's own site, a
 *   social profile, a list page, and a hub (one curator's link on listings
 *   of different titles) are not keys;
 * - candidates: a shared day and a venue or a sponsor's site, or titles that
 *   agree on any day; a venue named inside another's, or the place lookup's
 *   id, is one venue; on a shared day, one naming no venue, a distinctive
 *   title word (plan 47f3dad, the Preservation pair), and so when one's
 *   venue is the presenter the other's title names (run 30's BROS pair); one
 *   title run together, on any day (run 38's Zoo BOO pair); a part larger
 *   than a block is judged as neighbourhoods;
 * - the model's answer held to its block; standing ones named with why; a
 *   failed block kept apart but for its links, counted; calls bounded;
 * - the registry's history shown for the hosts it knows.
 */
import { describe, expect, it } from "vitest";
import { BLOCK_SCHEMA, blockPrompt, blocksFor, dedupe, historyFromStore, MAX_BLOCK, pageRepeats, runTogether, titlesAgree, urlKey, validateBlock, venueHistoryFromStore, type DedupListing } from "../src/bmoretgif/dedup.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store/index.ts";
import { pageLabels } from "../src/bmoretgif/issue.ts";

const ALL = ["2026-10-23", "2026-10-24", "2026-10-25"];
const l = (id: string, over: Partial<DedupListing> = {}): DedupListing => ({
  id,
  source: id.split(":")[0]!,
  sourceUrl: `https://${id.split(":")[0]}.test/events`,
  title: id,
  start: "2026-10-24T19:00",
  end: null,
  venue: null,
  address: null,
  urls: [],
  days: ["2026-10-24"],
  excerpt: "",
  ...over,
});

describe("a link as a key", () => {
  it("is one event's page, off the curator's site, without tracking", () => {
    expect(urlKey("https://www.Venue.test/events/opening-night/?utm_source=x&id=7", "https://bmoreart.test/events")).toBe("venue.test/events/opening-night?id=7");
    expect(urlKey("https://www.eventbrite.com/e/a-show-123", "https://bmoreart.test/events")).toBe("eventbrite.com/e/a-show-123");
    expect(urlKey("https://www.instagram.com/p/abc/", "https://bmoreart.test/events")).toBe("instagram.com/p/abc");
    expect(urlKey("https://facebook.com/events/42", "https://bmoreart.test/events")).toBe("facebook.com/events/42");
  });

  it("is none for the curator's own site, a social profile, a list page, or not a web page", () => {
    expect(urlKey("https://bmoreart.test/e/opening", "https://bmoreart.test/events")).toBeNull();
    expect(urlKey("https://www.instagram.com/theottobar", "https://bmoreart.test/events")).toBeNull();
    expect(urlKey("https://theottobar.test/events/", "https://bmoreart.test/events")).toBeNull();
    expect(urlKey("https://theottobar.test/", "https://bmoreart.test/events")).toBeNull();
    expect(urlKey("mailto:a@b.test", "https://bmoreart.test/events")).toBeNull();
    expect(urlKey("not a url", "https://bmoreart.test/events")).toBeNull();
  });

  it("titles agree when most of the shorter one's words are in the other", () => {
    expect(titlesAgree("Bmore Horror Film Fest", "Bmore Horror Film Fest 2026: opening night")).toBe(true);
    expect(titlesAgree("Gallery opening", "Opening Night at the Gallery")).toBe(true);
    expect(titlesAgree("Open studio", "Open mic")).toBe(false);
    expect(titlesAgree("Trivia", "Trivia")).toBe(true);
    expect(titlesAgree("Live at the Ottobar", "Live at the Ottobar")).toBe(true);
    expect(titlesAgree("Jazz brunch", "Jazz night")).toBe(false);
  });
});

describe("blocking", () => {
  it("joins two curators' listings that link one event's page, and judges nothing further for them", () => {
    const { merged, mergedByUrl, blocks } = blocksFor([
      l("bmoreart:0", { title: "Opening night", urls: ["https://gallery.test/opening"] }),
      l("fishbowl:0", { title: "A new show of prints", urls: ["https://www.gallery.test/opening/"] }),
    ]);
    expect(mergedByUrl).toBe(1);
    expect(merged.find("fishbowl:0")).toBe(merged.find("bmoreart:0"));
    expect(blocks).toEqual([]);
  });

  it("takes a link one curator gives to listings of different titles for a hub, not a key", () => {
    const { mergedByUrl, blocks } = blocksFor([
      l("beat:0", { title: "Band A", urls: ["https://ottobar.test/calendar/october"] }),
      l("beat:1", { title: "Band B", urls: ["https://ottobar.test/calendar/october"] }),
    ]);
    expect(mergedByUrl).toBe(0);
    // Still candidates by their sponsor's site on one day: judged, not joined.
    expect(blocks).toEqual([["beat:0", "beat:1"]]);
  });

  it("makes candidates of a shared day and venue or site, or titles that agree on any day, and nothing else", () => {
    const { blocks } = blocksFor([
      l("a:0", { title: "Puppet slam", venue: "The Black Cherry Puppet Theater", days: ["2026-10-24"] }),
      l("b:0", { title: "An evening of puppets", venue: "Black Cherry Puppet Theater", days: ["2026-10-24"] }),
      // The same festival on another day, at another venue: by its title.
      l("c:0", { title: "Bmore Horror Film Fest", venue: "2640 Space", days: ["2026-10-23"] }),
      l("d:0", { title: "Bmore Horror Film Fest: puppets", venue: "Black Cherry Puppet Theater", days: ["2026-10-25"] }),
      // The same venue on another day, a different title: not a candidate.
      l("e:0", { title: "Brunch", venue: "2640 Space", days: ["2026-10-25"] }),
    ]);
    expect(blocks.map((b) => [...b].sort())).toEqual([["a:0", "b:0"], ["c:0", "d:0"]]);
  });

  // Plan 47f3dad: run 28's two listings of one happening, never judged; its curators' words as run 28 holds them.
  const PRESERVATION = {
    baltshowplace: l("baltshowplace:26", {
      sourceUrl: "https://baltshowplace.tumblr.com/",
      title: "Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop",
      start: "2026-10-30T19:30",
      venue: "Lovely Lane",
      address: "2200 St. Paul",
      urls: ["https://baltshowplace.tumblr.com/"],
      days: ["2026-10-30"],
      excerpt: "Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop. 7:30PM, $15-$30 ($0-$5 for students) @ Lovely Lane (2200 St. Paul)",
    }),
    bmoreart: l("bmoreart:30", {
      sourceUrl: "https://bmoreart.com/events",
      title: "Saving Time: Preservation",
      start: "2026-10-30T20:00",
      end: "2026-10-30T21:30",
      urls: ["https://bmoreart.com/events/saving-time-preservation?instance=1793390400"],
      days: ["2026-10-30"],
      excerpt: "Performances Friday, October 30, 2026 8-9:30pm Saving Time: Preservation",
    }),
  };

  it("makes candidates of a shared day when one names no venue and a distinctive title word is shared (the Preservation pair)", () => {
    const { baltshowplace, bmoreart } = PRESERVATION;
    expect(titlesAgree(baltshowplace.title, bmoreart.title)).toBe(false);
    expect(blocksFor([baltshowplace, bmoreart]).blocks.map((b) => [...b].sort())).toEqual([["baltshowplace:26", "bmoreart:30"]]);
    // Another day, or both naming venues that differ: not by that word.
    expect(blocksFor([baltshowplace, { ...bmoreart, days: ["2026-10-31"], start: "2026-10-31T20:00" }]).blocks).toEqual([]);
    expect(blocksFor([baltshowplace, { ...bmoreart, venue: "Ottobar" }]).blocks).toEqual([]);
    // A word half the weekend's titles have is no evidence: "halloween" on the 31st.
    const halloween = ["Halloween brunch", "Halloween party", "Halloween karaoke", "Halloween dance"].map((title, i) =>
      l(`h:${i}`, { title, start: "2026-10-31T20:00", days: ["2026-10-31"], ...(i % 2 ? { venue: `Hall ${i}` } : {}) }),
    );
    expect(blocksFor(halloween).blocks).toEqual([]);
  });

  // Run 37: SoBo Post's line for a show and Balt Show Place's, one word of title in common and the venue written two ways.
  it("makes candidates of a shared day at the 8×10 written as \"8x10\" (the Flamingosis pair)", () => {
    const sobopost = l("sobopost:10", {
      sourceUrl: "https://sobopost.org/events/",
      title: "Music: Flamingosis, The 8×10",
      start: "2026-10-31T19:00",
      venue: "The 8×10",
      address: "10 E. Cross St.",
      urls: ["https://www.tixr.com/groups/the8x10/events/flamingosis-204084"],
      days: ["2026-10-31"],
      excerpt: "Music: Flamingosis, The 8×10, 10 E. Cross St. ⟦19⟧ Learn more. Doors at 7pm. $",
    });
    const baltshowplace = l("baltshowplace:40", { sourceUrl: "https://baltshowplace.tumblr.com/", title: "Flamingosis", start: "2026-10-31T19:00", venue: "8x10", days: ["2026-10-31"] });
    expect(titlesAgree(sobopost.title, baltshowplace.title)).toBe(false);
    expect(blocksFor([sobopost, baltshowplace]).blocks.map((b) => [...b].sort())).toEqual([["baltshowplace:40", "sobopost:10"]]);
  });

  // Run 30's two listings of the BROS show, never judged together: BmoreArt gives the company for its venue.
  const BROS = {
    baltshowplace: l("baltshowplace:4", {
      sourceUrl: "https://baltshowplace.tumblr.com/",
      title: "Baltimore Rock Opera Society: The Orb of Pondering",
      start: "2026-10-30T19:00",
      end: "2026-10-31",
      venue: "Zion Church",
      address: "400 E Lexington St",
      days: ["2026-10-30", "2026-10-31"],
      excerpt: "Baltimore Rock Opera Society: The Orb of Pondering. 7PM, $25 @ Zion Church (400 E Lexington St)",
    }),
    bmoreart: l("bmoreart:82", {
      sourceUrl: "https://bmoreart.com/events",
      title: "The Orb of Pondering: A BROS Tabletopera",
      start: "2026-10-30",
      venue: "Baltimore Rock Opera Society",
      urls: ["https://bmoreart.com/events/the-orb-of-pondering-a-bros-tabletopera?instance=1793318400", "https://baltimorerockopera.org/"],
      days: ["2026-10-30", "2026-10-31"],
      excerpt: "Performances Friday, October 30, 2026 All Day The Orb of Pondering: A BROS Tabletopera Baltimore Rock Opera Society",
    }),
  };

  it("makes candidates of a shared day when one's venue is the presenter the other's title names, and a distinctive title word is shared (the BROS pair)", () => {
    const { baltshowplace, bmoreart } = BROS;
    expect(titlesAgree(baltshowplace.title, bmoreart.title)).toBe(false);
    expect(blocksFor([baltshowplace, bmoreart]).blocks.map((b) => [...b].sort())).toEqual([["baltshowplace:4", "bmoreart:82"]]);
    // As the second pass sees them, the company placed by the lookup under its own name: the same.
    expect(blocksFor([{ ...baltshowplace, venue: "Zion Church", placeId: 1 }, { ...bmoreart, urls: [], placeId: 2 }], MAX_BLOCK, false).blocks).toHaveLength(1);
    // Another day; a venue the other's title does not name; nothing shared but the company's name: not by that.
    expect(blocksFor([baltshowplace, { ...bmoreart, days: ["2026-11-01"] }]).blocks).toEqual([]);
    expect(blocksFor([baltshowplace, { ...bmoreart, venue: "Ottobar" }]).blocks).toEqual([]);
    expect(blocksFor([baltshowplace, { ...bmoreart, title: "Tabletop Night: A BROS Benefit" }]).blocks).toEqual([]);
  });

  // Run 38: BmoreArt's Friday listing and the Banner's Saturday one, the title run together and its venue after "at".
  const ZOO = {
    bmoreart: l("bmoreart:10", { title: "Zoo BOO!", start: "2026-10-30T10:00", end: "2026-10-31T16:00", days: ["2026-10-30"], urls: ["https://bmoreart.com/events/zoo-boo?instance=1793354400"], sourceUrl: "https://bmoreart.com/events" }),
    banner: l("thebaltimorebanner:19", { title: "ZooBOO! at the Maryland Zoo", start: "2026-10-31T10:00", end: "2026-10-31T16:00", venue: "Maryland Zoo", address: "1 Safari Place, Baltimore", days: ["2026-10-31"], urls: ["https://www.marylandzoo.org/special_events/zoobooo/"], sourceUrl: "https://www.thebanner.com/culture/things-to-do/" }),
  };

  it("makes candidates of one title run together, on any day, its own venue after \"at\" cut (the Zoo BOO pair)", () => {
    const { bmoreart, banner } = ZOO;
    expect(titlesAgree(bmoreart.title, banner.title)).toBe(false);
    expect([runTogether(bmoreart.title, bmoreart.venue), runTogether(banner.title, banner.venue)]).toEqual(["zooboo", "zooboo"]);
    expect(blocksFor([bmoreart, banner]).blocks.map((b) => [...b].sort())).toEqual([["bmoreart:10", "thebaltimorebanner:19"]]);
    // An "at" that is not its own venue stays, and so the key differs; a key too short to say much is none.
    expect(runTogether("Brunch at Ottobar", "Metro Gallery")).toBe("brunchatottobar");
    expect(blocksFor([l("a:1", { title: "Brunch" }), l("b:1", { title: "Brunch at Ottobar", venue: "Metro Gallery", days: ["2026-10-25"] })]).blocks).toEqual([]);
    expect(blocksFor([l("a:1", { title: "D J" }), l("b:1", { title: "DJ", days: ["2026-10-25"] })]).blocks).toEqual([]);
  });

  it("takes a venue named inside another's, or the place lookup's id, for one venue", () => {
    const { baltshowplace, bmoreart } = PRESERVATION;
    const other = { ...bmoreart, title: "Saving Time", venue: "Lovely Lane Church" };
    expect(blocksFor([baltshowplace, other]).blocks.map((b) => [...b].sort())).toEqual([["baltshowplace:26", "bmoreart:30"]]);
    expect(blocksFor([{ ...baltshowplace, placeId: 7 }, { ...other, venue: "2200 St Paul St", placeId: 7 }]).blocks).toHaveLength(1);
    expect(blocksFor([{ ...baltshowplace, placeId: 7 }, { ...other, venue: "2200 St Paul St", placeId: 8 }]).blocks).toEqual([]);
    // Word-bounded: "lane" is not inside "lovely lanes".
    expect(blocksFor([{ ...baltshowplace, venue: "Lane" }, { ...other, venue: "Lovely Lanes" }]).blocks).toEqual([]);
  });

  it("judges a part too large for one block as each listing's own neighbourhood", () => {
    // One hall, one evening, an act an hour from 6 p.m.: too many for one call.
    const many = Array.from({ length: MAX_BLOCK + 3 }, (_, i) => l(`v:${i}`, { title: `Act ${i}`, venue: "One Big Hall", start: `2026-10-24T${String(6 + i).padStart(2, "0")}:00` }));
    const { blocks } = blocksFor(many);
    expect(blocks.length).toBeGreaterThan(1);
    expect(Math.max(...blocks.map((b) => b.length))).toBe(MAX_BLOCK);
    // Every listing judged, each beside its nearest in time.
    expect(new Set(blocks.flat())).toEqual(new Set(many.map((m) => m.id)));
    const withLast = blocks.filter((b) => b.includes(`v:${MAX_BLOCK + 2}`));
    expect(withLast.every((b) => b.includes(`v:${MAX_BLOCK + 1}`) && !b.includes("v:0"))).toBe(true);
  });
});

describe("the judgment", () => {
  const block = [l("a:0", { title: "Trivia night", urls: ["https://bar.test/trivia"] }), l("b:0", { title: "Pub quiz" }), l("c:0", { title: "Karaoke" })];

  it("is held to its block: its ids, each once; a group of one is no group; standing is no longer its question", () => {
    expect(
      validateBlock(
        {
          groups: [
            { ids: ["a:0", "b:0", "z:9"], reason: "one quiz" },
            { ids: ["b:0", "c:0"], reason: "again" },
            { ids: ["c:0"], reason: "alone" },
            "nonsense",
          ],
          standing: [{ id: "a:0", reason: "every Tuesday" }],
        },
        block,
      ),
    ).toEqual({ groups: [{ ids: ["a:0", "b:0"], reason: "one quiz" }] });
    expect(validateBlock(null, block)).toEqual({ groups: [] });
    // The listing naming the whole of it is kept only when it is one of the group's (a5091e1).
    expect(validateBlock({ groups: [{ ids: ["a:0", "b:0"], reason: "one", whole: "b:0" }], standing: [] }, block).groups).toEqual([{ ids: ["a:0", "b:0"], reason: "one", whole: "b:0" }]);
    expect(validateBlock({ groups: [{ ids: ["a:0", "b:0"], reason: "one", whole: "c:0" }], standing: [] }, block).groups).toEqual([{ ids: ["a:0", "b:0"], reason: "one" }]);
  });

  it("is shown each listing's words and sites, and asks which are one happening alone (standing is judged apart)", () => {
    const prompt = blockPrompt(block);
    expect(prompt.system).not.toMatch(/standing/i);
    expect(JSON.stringify(BLOCK_SCHEMA)).not.toContain('"standing"');
    // a5091e1: a venue's part of a festival is one happening with it, the festival's listing its whole.
    expect(prompt.system).toMatch(/A venue's or a site's part of a festival, an open-house weekend, a crawl or a tour .* is one happening with it/);
    // 0f92a0e: a party around an event is its own happening, never a part of it.
    expect(prompt.system).toMatch(/A party, pregame, tailgate, watch party or after-party held around another event is its own happening, never a part of it/);
    // 47f3dad: one curator's doors time beside another's performance time, the same people at one address, is one.
    expect(prompt.system).toContain("A doors time and a performance time within an hour of each other, with the same people at the same address, are one happening, whatever its titles.");
    // Run 30: the BROS pair, one curator giving the company for its venue.
    expect(prompt.system).toContain("A venue that is the company or presenter another listing's title names is who presents it, no other place.");
    expect(JSON.stringify(BLOCK_SCHEMA)).toContain('"whole"');
    expect(prompt.user).toContain("a:0 (from a)\n  title: Trivia night");
    expect(prompt.user).toContain("links to: bar.test");
    expect(JSON.stringify(BLOCK_SCHEMA)).toContain('"groups"');
  });

  it("groups the weekend from its links and its blocks, and keeps a failed block apart, counted", async () => {
    const pool = [
      l("a:0", { title: "Puppet slam", venue: "Black Cherry" }),
      l("b:0", { title: "An evening of puppets", venue: "Black Cherry" }),
      l("c:0", { title: "Weekly open mic", venue: "Cafe" }),
      l("d:0", { title: "Open mic", venue: "Cafe" }),
      l("e:0", { title: "Opening", urls: ["https://gallery.test/opening"] }),
      l("f:0", { title: "Prints open", urls: ["https://gallery.test/opening"], days: ALL }),
      l("g:0", { title: "Quilts", venue: "Hall" }),
      l("h:0", { title: "Kilns", venue: "Hall" }),
    ];
    let inFlight = 0;
    let most = 0;
    const ask = async (call: { user: string }) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      if (call.user.includes("Puppet slam")) return { groups: [{ ids: ["a:0", "b:0"], reason: "one slam" }], standing: [] };
      if (call.user.includes("open mic")) return { groups: [{ ids: ["c:0", "d:0"], reason: "one mic" }] };
      throw new Error("model down");
    };
    const out = await dedupe(pool, ask, 2);
    expect(out.groups.map((g) => [...g].sort())).toEqual([["a:0", "b:0"], ["c:0", "d:0"], ["e:0", "f:0"], ["g:0"], ["h:0"]]);
    expect(out.reasons.get("a:0")).toBe("one slam");
    expect(out.counts).toEqual({ mergedByUrl: 1, blocks: 3, blockCalls: 3, blocksFailed: 1 });
    // Each block as judged, kept to be read, a failed one with why.
    expect(out.answers).toHaveLength(3);
    expect(out.answers.find((a) => a.ids.includes("a:0"))!.answer!.groups).toEqual([{ ids: ["a:0", "b:0"], reason: "one slam" }]);
    expect(out.answers.find((a) => a.answer === null)).toMatchObject({ failed: "model down" });
    expect([...out.wholes]).toEqual([]);
    expect(most).toBeLessThanOrEqual(2);
  });

  it("blocks again over the cards (plan 47f3dad): every join judged, only the blocks it keeps", async () => {
    const pool = [
      l("p1", { title: "Preservation (Heidi Ross + Rachel Beetz)", venue: "Lovely Lane", start: "2026-10-30T19:30", days: ["2026-10-30"] }),
      l("p2", { title: "Saving Time: Preservation", venue: "Lovely Lane Church", start: "2026-10-30T20:00", days: ["2026-10-30"] }),
      // One link, no judgment wanted: not joined by it.
      l("e1", { title: "Opening", urls: ["https://gallery.test/opening"] }),
      l("e2", { title: "Prints open", urls: ["https://gallery.test/opening"] }),
      // Judged already: not judged again.
      l("q1", { title: "Puppet slam", venue: "Black Cherry" }),
      l("q2", { title: "An evening of puppets", venue: "Black Cherry" }),
    ];
    const asked: string[][] = [];
    const ask = async (call: { user: string }) => {
      const ids = pool.filter((p) => call.user.includes(`${p.id} (from`)).map((p) => p.id);
      asked.push(ids);
      return { groups: [{ ids, reason: "one" }], standing: [] };
    };
    const out = await dedupe(pool, ask, 2, { keep: (ids) => !ids.includes("q1") });
    const sorted = (blocks: string[][]) => blocks.map((ids) => [...ids].sort()).sort((a, b) => a[0]!.localeCompare(b[0]!));
    // The two at one venue, its name inside the other's; the two of one link, judged; never the block it drops.
    expect(sorted(asked)).toEqual([["e1", "e2"], ["p1", "p2"]]);
    expect(sorted(out.groups.filter((g) => g.length > 1))).toEqual([["e1", "e2"], ["p1", "p2"]]);
    expect(out.counts).toEqual({ mergedByUrl: 0, blocks: 2, blockCalls: 2, blocksFailed: 0 });
  });
});

describe("the registry's history", () => {
  it("is each host's happenings, the newest first, with the weekends each was seen", () => {
    const store = {
      bmoretgifHappeningsByHost: (host: string) =>
        host === "bar.test"
          ? [
              { id: 1, sponsor_host: "bar.test", title: "", first_seen: "2025-01-03", last_seen: "2026-10-16", kind: "one-weekend" as const, primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "archive", notes: null },
            ]
          : [],
      bmoretgifListingsFor: () => [
        { id: 1, happening_id: 1, friday: "2025-01-03", source: "archive", url: null, excerpt: null, start: null, end: null, evidence: null },
        { id: 2, happening_id: 1, friday: "2025-01-03", source: "beat", url: null, excerpt: null, start: null, end: null, evidence: null },
        { id: 3, happening_id: 1, friday: "2026-10-16", source: "archive", url: null, excerpt: null, start: null, end: null, evidence: null },
      ],
    };
    expect(historyFromStore(store)("bar.test")).toEqual([{ title: "", kind: "one-weekend", firstSeen: "2025-01-03", lastSeen: "2026-10-16", weekends: 2 }]);
    expect(historyFromStore(store)("none.test")).toEqual([]);
  });
});

// The manager's ruling on run 37: SoBo Post's page as its capture holds it, its later weeks included.
describe("a page's later weeks", () => {
  const SOBO_WEEKEND = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const SOBO = [
    "THURSDAY, OCT. 29",
    "Here for the Boo-ze Cocktail Class, Sagamore Spirit, 301 E. Cromwell St. Learn to craft festive cocktails and enjoy seasonal flavors. ⟦11⟧ Learn more. 6:30pm. $",
    "Music: Kendall Street Company with Mallow Hill, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
    "SATURDAY, OCT. 31",
    "Farmers’ Market, Baltimore Museum of Industry pavilion, 1415 Key Hwy. Produce, flowers, baked goods, ready-to-eat treats, and more. ⟦16⟧ Learn more. 9am-1pm.",
    "Music: Flamingosis, The 8×10, 10 E. Cross St. ⟦19⟧ Learn more. Doors at 7pm. $",
    "SUNDAY, NOV. 1",
    "Craft Your Own Brunch Cocktail Class, Sagamore Spirit Distillery, 301 E. Cromwell St. Make two brunch-inspired whiskey cocktails. ⟦22⟧ Learn more. 10:30am. $",
    "FRIDAY, NOV. 6",
    "Craft Your Own Cocktail Class, Sagamore Spirit Distillery, 301 E. Cromwell St. Craft two signature cocktails. ⟦11⟧ Learn more. 6:30pm. $",
    "Music: Wolf & Bear with Coletta and Origami Button, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
    "SATURDAY, NOV. 7",
    "Farmers’ Market, Baltimore Museum of Industry pavilion, 1415 Key Hwy. Produce, flowers, baked goods, ready-to-eat treats, and more. ⟦16⟧ Learn more. 9am-1pm.",
    "Music: Millington, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
    "SUNDAY, NOV. 8",
    "Craft Your Own Brunch Cocktail Class, Sagamore Spirit Distillery, 301 E. Cromwell St. Make two brunch-inspired whiskey cocktails. ⟦22⟧ Learn more. 10:30am. $",
    "SATURDAY, NOV. 14",
    "Farmers’ Market, Baltimore Museum of Industry pavilion, 1415 Key Hwy. Produce, flowers, baked goods, ready-to-eat treats, and more. ⟦16⟧ Learn more. 9am-1pm.",
    "Music: Dan Deacon, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
    "SUNDAY, NOV. 15",
    "Craft Your Own Brunch Cocktail Class, Sagamore Spirit Distillery, 301 E. Cromwell St. Make two brunch-inspired whiskey cocktails. ⟦22⟧ Learn more. 10:30am. $",
    "Music: Dan Deacon, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
  ];
  const text = SOBO.join("\n");
  const labels = pageLabels(text);

  it("are the later days a page lists the same title at the same venue under, two or more of them", () => {
    expect(pageRepeats(text, "Farmers’ Market", "Baltimore Museum of Industry pavilion", labels, SOBO_WEEKEND)).toEqual(["2026-11-07", "2026-11-14"]);
    // Not "Craft Your Own Cocktail Class" on the 6th: another title.
    expect(pageRepeats(text, "Craft Your Own Brunch Cocktail Class", "Sagamore Spirit Distillery", labels, SOBO_WEEKEND)).toEqual(["2026-11-08", "2026-11-15"]);
    // Its category label cut from the page's lines too; Dan Deacon on two later days, Flamingosis on none.
    expect(pageRepeats(text, "Dan Deacon", "The 8×10", labels, SOBO_WEEKEND)).toEqual(["2026-11-14", "2026-11-15"]);
    expect(pageRepeats(text, "Flamingosis", "The 8×10", labels, SOBO_WEEKEND)).toEqual([]);
    // One later day is no pattern; a day before the weekend, or another venue, is not a repeat.
    const once = SOBO.filter((line, k) => !(k > SOBO.indexOf("SATURDAY, NOV. 14") && line.startsWith("Farmers"))).join("\n");
    expect(pageRepeats(once, "Farmers’ Market", "Baltimore Museum of Industry pavilion", labels, SOBO_WEEKEND)).toEqual([]);
    expect(pageRepeats(text, "Here for the Boo-ze Cocktail Class", "Sagamore Spirit", labels, SOBO_WEEKEND)).toEqual([]);
    expect(pageRepeats(text, "Farmers’ Market", "Waverly", labels, SOBO_WEEKEND)).toEqual([]);
    // A heading in January after a December weekend is the next year's.
    const winter = ["FRIDAY, JAN. 1", "Farmers’ Market, Waverly. 7am-noon.", "FRIDAY, JAN. 8", "Farmers’ Market, Waverly. 7am-noon."].join("\n");
    expect(pageRepeats(winter, "Farmers’ Market", "Waverly", new Set(), { fri: "2026-12-25", sat: "2026-12-26", sun: "2026-12-27" })).toEqual(["2027-01-01", "2027-01-08"]);
  });

  // A page's own later days go to the standing judgment now (standing.ts), never to the block's call.
});

/** The manager's ruling on run 42's Swing Night: a listing with no link has no host; its venue and title are asked. */
describe("the registry by a listing's venue", () => {
  it("is the happenings at its place, every row its Google place is, and of its title: theirs whose titles agree, and every one's hosts", () => {
    const dir = mkdtempSync(join(tmpdir(), "venue-history-"));
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const place = (address: string, google: string | null) => store.saveBmoretgifPlace({ address, state: "placed", matched_address: null, lat: null, lon: null, geoid: "24510", source: "places", name: "Mobtown Ballroom", formatted_address: null, google_place_id: google, maps_url: null });
      // Run 42: four places rows, one Google place.
      const bare = place("places:mobtown ballroom", "g-mobtown");
      const cafe = place("places:mobtown ballroom cafe 30 w north avenue", "g-mobtown");
      place("places:the 8x10", "g-8x10");
      const row = (title: string, place_id: number | null, primary_url: string | null, fridays: string[]) => {
        const id = store.addBmoretgifHappening({ sponsor_host: "tumblr.com", title, first_seen: fridays[0]!, last_seen: fridays.at(-1)!, kind: "one-weekend", primary_url, ticket_url: null, youtube_url: null, place_id, decided_by: "collation", notes: null });
        for (const friday of fridays) store.addBmoretgifListing({ happening_id: id, friday, source: "showplace", url: null, excerpt: null, start: null, end: null, evidence: null });
        return id;
      };
      row("Swing Night", bare, "https://baltshowplace.tumblr.com/", ["2026-10-16", "2026-10-23", "2026-10-30"]);
      row("Chicago Steppin' Set", cafe, "https://www.mobtownballroom.test/steppin", ["2026-10-23"]);
      row("swing night", null, null, ["2026-09-04"]);
      row("Swing Night", null, "https://elsewhere.test/swing", ["2026-08-07"]);
      const asked = venueHistoryFromStore(store)("Mobtown Ballroom", null, "Swing Night");
      expect(asked.history.map((h) => [h.title, h.weekends, h.lastSeen])).toEqual([
        ["Swing Night", 3, "2026-10-30"],
        ["swing night", 1, "2026-09-04"],
        ["Swing Night", 1, "2026-08-07"],
      ]);
      expect(asked.hosts.sort()).toEqual(["baltshowplace.tumblr.com", "elsewhere.test", "mobtownballroom.test"]);
      // No place asked for it, no venue: its title alone.
      expect(venueHistoryFromStore(store)("Nowhere Hall", null, "Swing Night").hosts.sort()).toEqual(["baltshowplace.tumblr.com", "elsewhere.test"]);
      expect(venueHistoryFromStore(store)(null, null, "Bingo").history).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** The manager's card u on run 58: Players Ball at Old Major, three of four Saturdays at 6:30, in two rows. */
  it("counts rows at its place whose titles agree, on its day and within the hour, as one happening's weekends", () => {
    const dir = mkdtempSync(join(tmpdir(), "venue-history-"));
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const oldMajor = store.saveBmoretgifPlace({ address: "places:old major", state: "placed", matched_address: null, lat: null, lon: null, geoid: "24510", source: "places", name: "Old Major", formatted_address: null, google_place_id: "g-om", maps_url: null });
      const elsewhere = store.saveBmoretgifPlace({ address: "places:elsewhere", state: "placed", matched_address: null, lat: null, lon: null, geoid: "24510", source: "places", name: "Elsewhere", formatted_address: null, google_place_id: "g-else", maps_url: null });
      const row = (title: string, place_id: number, starts: string[]) => {
        const fridays = starts.map((start) => { const d = new Date(`${start.slice(0, 10)}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 2) % 7)); return d.toISOString().slice(0, 10); });
        const id = store.addBmoretgifHappening({ sponsor_host: "oldmajorbaltimore.test", title, first_seen: fridays[0]!, last_seen: fridays.at(-1)!, kind: "one-weekend", primary_url: null, ticket_url: null, youtube_url: null, place_id, decided_by: "collation", notes: null });
        starts.forEach((start, k) => store.addBmoretgifListing({ happening_id: id, friday: fridays[k]!, source: "baltshowplace", url: null, excerpt: null, start, end: null, evidence: null }));
        return id;
      };
      const TITLE = "Players Ball Chess & Classic Board Game Night & Karaoke";
      row("Players Ball Chess & Classic Board Games & Karaoke", oldMajor, ["2026-10-24T18:30"]);
      const later = row(TITLE, oldMajor, ["2026-11-07T18:30"]);
      const asked = (start?: string) => venueHistoryFromStore(store)("Old Major", null, TITLE, start).history;
      // As at run 58's first make: two weekends, one line, the newer row's title; each row's own line after it.
      expect(asked("2026-11-14T18:30").map((h) => [h.title, h.weekends, h.firstSeen, h.lastSeen])).toEqual([
        [TITLE, 2, "2026-10-23", "2026-11-06"],
        [TITLE, 1, "2026-11-06", "2026-11-06"],
        ["Players Ball Chess & Classic Board Games & Karaoke", 1, "2026-10-23", "2026-10-23"],
      ]);
      // With 14 November's listing: three, as HISTORY_WEEKENDS asks.
      store.addBmoretgifListing({ happening_id: later, friday: "2026-11-13", source: "baltshowplace", url: null, excerpt: null, start: "2026-11-14T18:30", end: null, evidence: null });
      expect(asked("2026-11-14T18:30")[0]).toMatchObject({ title: TITLE, weekends: 3 });
      // Within the hour, the same; on another day, two hours off, or with no start: no line of the two.
      expect(asked("2026-11-14T19:15")[0]!.weekends).toBe(3);
      expect(asked("2026-11-13T18:30").map((h) => h.weekends)).toEqual([2, 1]);
      expect(asked("2026-11-14T20:45").map((h) => h.weekends)).toEqual([2, 1]);
      expect(asked().map((h) => h.weekends)).toEqual([2, 1]);
      // A row at another place, its title agreeing: never summed with these.
      row(TITLE, elsewhere, ["2026-10-31T18:30"]);
      expect(asked("2026-11-14T18:30")[0]!.weekends).toBe(3);
      // Another title at its place: not this happening's.
      row("Saturday Sip & Create Arts & Crafts Night", oldMajor, ["2026-10-31T18:30"]);
      expect(asked("2026-11-14T18:30")[0]!.weekends).toBe(3);
      // One row alone on its day is its own line, never a second of it.
      row(TITLE, oldMajor, ["2026-10-30T18:30"]);
      expect(asked("2026-11-13T18:30")).toHaveLength(4);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** The manager's card on 7af2508: run 43 wrote "Swing Night." into 2417; its title is one title with "Swing Night". */
  it("is of its title with punctuation aside, as the registry's record is found: a row \"Swing Night.\" at another place", () => {
    const dir = mkdtempSync(join(tmpdir(), "venue-history-"));
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const place = (address: string, google: string) => store.saveBmoretgifPlace({ address, state: "placed", matched_address: null, lat: null, lon: null, geoid: "24510", source: "places", name: null, formatted_address: null, google_place_id: google, maps_url: null });
      const mobtown = place("places:mobtown ballroom", "g-mobtown");
      const other = place("places:the 8x10", "g-8x10");
      const row = (title: string, place_id: number, primary_url: string, fridays: string[]) => {
        const id = store.addBmoretgifHappening({ sponsor_host: "tumblr.com", title, first_seen: fridays[0]!, last_seen: fridays.at(-1)!, kind: "one-weekend", primary_url, ticket_url: null, youtube_url: null, place_id, decided_by: "collation", notes: null });
        for (const friday of fridays) store.addBmoretgifListing({ happening_id: id, friday, source: "showplace", url: null, excerpt: null, start: null, end: null, evidence: null });
        return id;
      };
      row("Swing Night.", other, "https://baltshowplace.tumblr.com/", ["2026-10-23", "2026-10-30"]);
      row("“Swing” Night!", other, "https://quoted.test/swing", ["2026-10-02"]);
      // The key's words in order, but not its key: never its history.
      row("Swing Night Afterparty", other, "https://after.test/party", ["2026-10-09"]);
      row("Swing into the Night", other, "https://into.test/night", ["2026-10-09"]);
      const asked = venueHistoryFromStore(store)("Mobtown Ballroom", null, "Swing Night");
      expect(store.bmoretgifHappeningsAtPlaces([mobtown])).toEqual([]);
      expect(asked.history.map((h) => [h.title, h.weekends, h.firstSeen])).toEqual([
        ["Swing Night.", 2, "2026-10-23"],
        ["“Swing” Night!", 1, "2026-10-02"],
      ]);
      expect(asked.hosts.sort()).toEqual(["baltshowplace.tumblr.com", "quoted.test"]);
      // And the other way: a listing that kept the stop finds the clean row.
      row("Bike Party", other, "https://bike.test/party", ["2026-10-16"]);
      expect(venueHistoryFromStore(store)(null, null, "Bike Party.").history.map((h) => h.title)).toEqual(["Bike Party"]);
      // A title with no key is no one's: never the archive's untitled rows, nor their hosts.
      store.addBmoretgifHappening({ sponsor_host: "archive.test", title: "", first_seen: "2025-10-24", last_seen: "2025-10-24", kind: "one-weekend", primary_url: "https://archive.test/opening", ticket_url: null, youtube_url: null, place_id: null, decided_by: "archive", notes: null });
      expect(venueHistoryFromStore(store)(null, null, "...")).toEqual({ history: [], hosts: [] });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
