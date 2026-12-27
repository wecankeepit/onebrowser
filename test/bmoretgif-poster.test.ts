/**
 * Plan 90d8eab, the owner's (b): a gig with no picture to be had takes a poster made from its words, set in the
 * issue's type; every other card without one keeps its drawing. The cards are run 36's.
 */
import { describe, expect, it } from "vitest";
import { POSTER_HEIGHT, POSTER_WIDTH, posterLayout, posterWords, type PosterWords } from "../src/bmoretgif/poster.ts";

const card = (title: string, blurb: string, venue: string | null, dayLabel: string, place?: string) => ({ title, blurb, venue, dayLabel, ...(place ? { place: { name: place } } : {}) });

describe("which card is a gig (plan 90d8eab)", () => {
  it("takes run 36's Tiny City, Grail Vinyl Release and Emo Nite as gigs, their words its poster's", () => {
    // Its title is its acts: none under it again.
    expect(posterWords(card("Tiny City, Visitor Center, Stopwatch", "Tiny City, Visitor Center and Stopwatch play at The Depot.", "The Depot", "Sat 7p"), ["Tiny City", "Visitor Center", "Stopwatch"], ["Tiny City, Visitor Center, Stopwatch. 7PM, $15 @ The Depot"])).toEqual({
      title: "Tiny City, Visitor Center, Stopwatch",
      acts: [],
      venue: "The Depot",
      when: "Sat 7p",
    });
    // Its title names its acts, whatever else it says.
    const grail = posterWords(card("Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None", "Grail Vinyl Release at Waverly Brewing, featuring performances by xheartstillbeatingx, Collect My Pages, and As None.", "Waverly Brewing", "Fri 6p", "Waverly Brewing"), ["Grail", "xheartstillbeatingx", "Collect My Pages", "As None"], []);
    expect(grail).toEqual({ title: "Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None", acts: [], venue: "Waverly Brewing", when: "Fri 6p" });
    // No one named: its curator lists it as a gig.
    expect(posterWords(card("Emo Nite", "Emo Nite is a party celebrating emo and pop-punk music at Ottobar. DJs play anthems from the 2000s and today.", "Ottobar", "Fri 9p"), [], ["Emo Nite. 9PM, $18 @ Ottobar"])).toEqual({ title: "Emo Nite", acts: [], venue: "Ottobar", when: "Fri 9p" });
  });

  it("keeps run 36's BAROCOCO and Heroes vs. Villains drawn: a cast is no act, a party with no one named no gig", () => {
    const barococo = card("BAROCOCO", "BAROCOCO at Baltimore Theatre Project is Happenstance Theater's collaboratively devised physical comedy. The show navigates the dangerous curves of being politic. A six-person ensemble includes Stephanie Baird, Gwen Grastorf and Mark Jaster.", "Baltimore Theatre Project", "Fri 7:30p (also Sat 2p, Sat 7:30p)");
    expect(posterWords(barococo, ["Stephanie Baird", "Gwen Grastorf", "Mark Jaster"], ["BAROCOCO Happenstance Theater In this collaboratively devised ensemble work, the award-winning company portrays oblivious entitlement.", "PerformancesFriday, October 30, 20267:30pm BAROCOCO Baltimore Theatre Project"])).toBeNull();
    const heroes = card("Heroes vs. Villains Halloween Party", "The Heroes vs. Villains Halloween Party at Power Plant Live! transforms the district into a battlefield.", "Power Plant Live!, 34 Market Pl, Baltimore, MD 21202 US", "Sat 8p", "Power Plant Live!");
    expect(posterWords(heroes, [], ["Events and Entertainment Heroes vs. Villains Halloween Party October 31, 2026 8:00 PM Buy Tickets Power Plant Live! is transforming. Follow us @powerplantlive"])).toBeNull();
  });

  it("takes people the blurb says play as its acts, under the title, and a title of live music", () => {
    const party = posterWords(card("Halloween Costume & Dance Party", "Bmore Horror presents a Halloween Costume and Dance Party at Peabody Heights Brewery. DJ Nicholai of Metroshock performs.", "Peabody Heights Brewery", "Sat 6p"), ["DJ Nicholai"], []);
    expect(party).toMatchObject({ acts: ["DJ Nicholai"] });
    const cello = posterWords(card("Live Music | Eyeglasses String Music", "Eyeglasses String Music, the musical project of cellist and songwriter Iain S. Forrest, performs at Pitango.", "Pitango Gelato & Coffee", "Sat 7p"), ["Iain S. Forrest"], []);
    expect(cello).toMatchObject({ acts: ["Iain S. Forrest"] });
    // A title of live music with no one named.
    expect(posterWords(card("Live music on the patio", "Tunes all evening.", "The Yard", "Sat 5p"), [], [])).toMatchObject({ acts: [] });
    // People who do not play, at something that is no gig: drawn.
    expect(posterWords(card("CURSED — A Coven Couture Halloween", "A Halloween party hosted by Stealya Manz Blue at The Club Car.", "The Club Car", "Sat 9p"), ["Stealya Manz Blue"], [])).toBeNull();
  });

  it("never takes a screening or a festival, whatever its listing, and reads a listing only whole", () => {
    expect(posterWords(card("Fright Night Screening (“Night of the Living Dead”)", "A screening.", "Old Major", "Fri 6:30p"), [], ["Fright Night Screening (“Night of the Living Dead”). 6:30PM, $FREE @ Old Major"])).toBeNull();
    expect(posterWords(card("Hampden Halloweenfest", "A festival.", "Hampden", "Sat 5p"), [], ["Hampden Halloweenfest. 5PM-8PM, $FREE @ Hampden"])).toBeNull();
    expect(posterWords(card("Film night with Jo Printer", "Jo Printer's band plays.", "Club", "Sat 8p"), ["Jo Printer"], [])).toBeNull();
    // Its listing a.m. or p.m. spelled out, a range and no price.
    expect(posterWords(card("Black Opal", "Black Opal is at The Hargrove.", "The Hargrove", "Sat 6:30p"), [], ["Black Opal. 6:30 p.m. @ The Hargrove"])).not.toBeNull();
    // A page that has a time and an @ somewhere is no listing: its whole is not the shape.
    expect(posterWords(card("Pumpkin Smash", "Smash pumpkins.", "Maryland Science Center", "Sun 10a"), [], ["Pumpkin Smash. 10AM to 1PM at the Center. Tickets on sale now.\nFollow us @mdsci"])).toBeNull();
    expect(posterWords(card("Pumpkin Smash", "Smash pumpkins.", "Maryland Science Center", "Sun 10a"), [], ["Pumpkin Smash. 10AM to 1PM @ Maryland Science Center. Then a long page of everything else the center does all year, its exhibits, its hours, its parking, its café"])).toBeNull();
  });

  it("says its place by the place's name before the venue as listed, and nothing it has not", () => {
    expect(posterWords(card("Emo Nite", "", "Ottobar, 2549 N Howard St", "Fri 9p", "Ottobar"), [], ["Emo Nite. 9PM, $18 @ Ottobar"])).toMatchObject({ venue: "Ottobar" });
    expect(posterWords(card("Emo Nite", "", null, ""), [], ["Emo Nite. 9PM, $18 @ Ottobar"])).toMatchObject({ venue: null, when: null });
  });
});

describe("the poster laid out (plan 90d8eab)", () => {
  /** A width table near Arial's at 100 px: narrow and wide letters, bold a little wider. */
  const width = (word: string, bold: boolean) => [...word].reduce((sum, ch) => sum + (ch === " " ? 28 : /[iljtf.,'!|]/.test(ch) ? 28 : /[mwMW@]/.test(ch) ? 86 : /[A-Z]/.test(ch) ? 70 : 56) * (bold ? 1.08 : 1), 0);
  const at = (text: string, size: number, bold: boolean) => (text.split(" ").reduce((sum, w) => sum + width(w, bold), 0) + (text.split(" ").length - 1) * width(" ", bold)) * (size / 100);
  const grail: PosterWords = { title: "Grail Vinyl Release w/ xheartstillbeatingx, Collect My Pages, As None", acts: [], venue: "Waverly Brewing", when: "Fri 6p" };
  const emo: PosterWords = { title: "Emo Nite", acts: [], venue: "Ottobar", when: "Fri 9p" };
  const party: PosterWords = { title: "Halloween Costume & Dance Party", acts: ["DJ Nicholai"], venue: "Peabody Heights Brewery", when: "Sat 6p" };

  /** Every line inside the margins, across and down, and each block's words all there in order: never cut. */
  const fits = (words: PosterWords) => {
    const lines = posterLayout(words, width)!;
    expect(lines).not.toBeNull();
    for (const l of lines) {
      expect(l.x).toBe(64);
      expect(l.x + at(l.text, l.size, l.bold)).toBeLessThanOrEqual(POSTER_WIDTH - 64);
      expect(l.y - l.size * 0.905).toBeGreaterThanOrEqual(64 - 0.001);
      expect(l.y + l.size * 0.212).toBeLessThanOrEqual(POSTER_HEIGHT - 64 + 0.001);
    }
    const said = (pick: (l: (typeof lines)[number]) => boolean) => lines.filter(pick).map((l) => l.text).join(" ");
    expect(said((l) => l.bold)).toBe(words.title);
    expect(said((l) => !l.bold && l.color === "#ffffff")).toBe(words.acts.join(" · "));
    expect(said((l) => l.color === "#808080")).toBe([words.venue, words.when].filter(Boolean).join(" · "));
    // Down the page in order: a block's lines a size apart at least, each block clear of the one above.
    for (let k = 1; k < lines.length; k++) {
      const [above, line] = [lines[k - 1]!, lines[k]!];
      if (above.size === line.size && above.color === line.color && above.bold === line.bold) expect(line.y - above.y).toBeGreaterThanOrEqual(line.size);
      else expect(line.y - line.size * 0.905).toBeGreaterThanOrEqual(above.y + above.size * 0.212 - 0.001);
    }
    return lines;
  };

  it("sets the title large and bold, the acts under it, the venue and time small at the foot in the accent", () => {
    const lines = fits(party);
    const title = lines.filter((l) => l.bold);
    const acts = lines.find((l) => l.text === "DJ Nicholai")!;
    const foot = lines.find((l) => l.color === "#808080")!;
    expect(title[0]!.color).toBe("#ffffff");
    expect(acts.size).toBeLessThan(title[0]!.size);
    expect(acts.size).toBeGreaterThanOrEqual(24);
    expect(foot.size).toBeLessThan(acts.size);
    expect(foot.text).toBe("Peabody Heights Brewery · Sat 6p");
    // The foot at the foot: its baseline its descent above the bottom margin.
    expect(foot.y).toBeCloseTo(POSTER_HEIGHT - 64 - foot.size * 0.212, 5);
  });

  it("wraps a long title at its spaces, smaller than a short one, never cut", () => {
    const long = fits(grail);
    const short = fits(emo);
    expect(long.filter((l) => l.bold).length).toBeGreaterThan(1);
    expect(long[0]!.size).toBeLessThan(short[0]!.size);
    expect(short[0]!.size).toBe(150);
    // A title, acts and a foot each long: still all there.
    fits({ title: "Sema, Spiral Generation, Tromac, Starship Truth and a Very Long Supporting Bill of Friends", acts: ["Uncle Kunkel’s One Gram Band", "Eyeglasses String Music", "Visitor Center", "Collect My Pages", "Stopwatch", "As None"], venue: "Ottobar Upstairs at the Corner of Howard and 25th", when: "Sat 10:30p (also Sun 9p)" });
  });

  it("lays out a title alone, and nothing when a word cannot fit even at its smallest", () => {
    const alone = fits({ title: "Scum Dungeon", acts: [], venue: null, when: null });
    // At its largest, over two lines: nothing but the title.
    expect(alone.map((l) => [l.text, l.size, l.bold])).toEqual([["Scum", 150, true], ["Dungeon", 150, true]]);
    expect(posterLayout({ title: "x".repeat(120), acts: [], venue: null, when: null }, width)).toBeNull();
    expect(posterLayout({ title: "Fine", acts: ["y".repeat(120)], venue: null, when: null }, width)).toBeNull();
    // Too many words for the page even at its smallest: nothing, never a cut.
    expect(posterLayout({ title: Array(400).fill("word").join(" "), acts: [], venue: null, when: null }, width)).toBeNull();
  });
});
