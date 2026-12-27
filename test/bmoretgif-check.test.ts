import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ATTEND_QUESTION, widgetSelection, CHECK_SCHEMA, checkPrompt, nothingToAttend, datesIn, sameAddress, leftOutBy, leftOutQuoted, nearbyLine, nearbyTitles, ownTexts, pictureOrigin, presentedBy, quotableTexts, quoteAgain, quoteOwed, reasonQuotes, refutes, quotedStart, quotedVenue, saidIn, sharesEvidence, timeWords, validCheck } from "../src/bmoretgif/check.ts";
import { LISTED_STARTS, listedLines, ownPagePrompt, searchedSites } from "../src/bmoretgif/collate.ts";
import type { IssueHappening } from "../src/bmoretgif/issue.ts";

const WEEKEND = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
const card = (over: Partial<IssueHappening>): IssueHappening =>
  ({ id: "c", title: "A show", section: "one-weekend", start: "2026-10-24T20:00", dayLabel: "Sat 8p", venue: null, primaryUrl: "https://club.test/show", secondary: [], sources: ["beat"], blurb: "A show.", ...over }) as IssueHappening;
const ok = { verdict: "ok", reason: "fine" };
const answer = (over: object = {}) => ({ place: { ...ok, venue: null }, times: { ...ok, start: null, quote: null }, primary: { ...ok, link: null }, picture: { ...ok, candidate: null }, description: ok, duplicate: { same: "distinct", of: null, reason: "none" }, ...over });

describe("the check pass's pure part (plans e47f47f, 7664a3f)", () => {
  it("holds an answer to the schema: every verdict ok or wrong, the fix's fields typed, else no answer", () => {
    expect(Object.keys(CHECK_SCHEMA.properties)).toEqual(["place", "times", "primary", "picture", "description", "duplicate", "attend"]);
    // The attend answer (run 38's shop hours): wrong only when said so, its quote kept; an answer from before it, ok.
    expect(validCheck(answer())!.attend).toEqual({ ok: true, quote: null, reason: "" });
    expect(validCheck(answer({ attend: { verdict: "wrong", quote: " browse our\ngallery shop ", reason: "a shop open late" } }))!.attend).toEqual({ ok: false, quote: "browse our gallery shop", reason: "a shop open late" });
    expect(validCheck(answer())).toMatchObject({ place: { ok: true, venue: null }, times: { ok: true, start: null }, duplicate: { same: false, of: null } });
    // A number given with "distinct" is no claim (run 15: Freakness); "same" with it is.
    expect(validCheck(answer({ duplicate: { same: "distinct", of: 1, reason: "the events are distinct" } }))!.duplicate).toEqual({ same: false, of: null, reason: "the events are distinct" });
    expect(validCheck(answer({ duplicate: { same: "same", of: 1, reason: "one show" } }))!.duplicate).toEqual({ same: true, of: 1, reason: "one show" });
    const wrong = validCheck(answer({ times: { verdict: "wrong", start: "2026-10-24T19:30", quote: "  Saturday at\n7:30 pm ", reason: "r" }, primary: { verdict: "wrong", link: 2.5, reason: "r" } }))!;
    // An answer that does not say `when` is this weekend's: it leaves nothing out.
    expect(wrong.times).toEqual({ ok: false, start: "2026-10-24T19:30", quote: "Saturday at 7:30 pm", when: "this weekend", ownStart: null, ownQuote: null, disagree: false, reason: "r" });
    expect(validCheck(answer({ times: { verdict: "wrong", start: null, quote: "Oct 30", when: "another date", reason: "r" } }))!.times.when).toBe("another date");
    expect(validCheck(answer({ times: { verdict: "wrong", start: null, quote: "Oct 30", when: "someday", reason: "r" } }))!.times.when).toBe("this weekend");
    // A link that is not a whole number is no link; a start not in the form is no start.
    expect(wrong.primary.link).toBeNull();
    expect(validCheck(answer({ times: { verdict: "wrong", start: "Saturday 7:30", quote: "q", reason: "r" } }))!.times.start).toBeNull();
    // Plan d14be3c: `named`, false only when said so; an answer from before it is named.
    expect(validCheck(answer())!.place.named).toBe(true);
    expect(validCheck(answer({ place: { verdict: "ok", venue: null, named: false, reason: "r" } }))!.place.named).toBe(false);
    expect(validCheck(answer({ place: { verdict: "ok", venue: null, named: "no", reason: "r" } }))!.place.named).toBe(true);
    expect(CHECK_SCHEMA.properties.place.required).toContain("named");
    // Plan 80b1c83: what its own page or its ticket page states, typed; a disagreement or "outside" only when said true.
    const own = validCheck(answer({ times: { verdict: "wrong", start: null, quote: null, ownStart: "2026-10-24T20:00", ownQuote: " Singing starts\nat 8pm ", disagree: "yes", reason: "r" }, place: { verdict: "wrong", venue: "X", ownVenue: "Mobtown Ballroom", disagree: true, outside: "true", reason: "r" } }))!;
    expect(own.times).toMatchObject({ ownStart: "2026-10-24T20:00", ownQuote: "Singing starts at 8pm", disagree: false });
    expect(own.place).toMatchObject({ ownVenue: "Mobtown Ballroom", disagree: true, outside: false });
    expect(validCheck(answer({ times: { verdict: "ok", ownStart: "Saturday 8pm", reason: "r" } }))!.times.ownStart).toBeNull();
    expect(validCheck(answer())!.place).toMatchObject({ ownVenue: null, disagree: false, outside: false });
    for (const field of ["ownStart", "ownQuote", "disagree"]) expect(CHECK_SCHEMA.properties.times.required).toContain(field);
    for (const field of ["ownVenue", "disagree", "outside"]) expect(CHECK_SCHEMA.properties.place.required).toContain(field);
    // There is no unsure.
    for (const bad of [null, {}, answer({ place: { verdict: "unsure", reason: "r" } }), answer({ description: undefined }), answer({ duplicate: "none" })]) expect(validCheck(bad)).toBeNull();
  });

  it("numbers only the cards a card could repeat, never the weekend's whole list", () => {
    const me = card({ id: "a", title: "Jazz at Keystone", venue: "Keystone Korner" });
    const all = [
      me,
      card({ id: "b", title: "Fall Jazz Fest", start: "2026-10-24T18:00", venue: "Keystone Korner" }),
      card({ id: "c", title: "Pottery sale", start: "2026-10-24T10:00", venue: "Clay Works" }),
      card({ id: "d", title: "Keystone Jazz brunch", start: "2026-10-25T11:00", venue: "Cafe" }),
      card({ id: "e", title: "A Show of Prints", start: "2026-10-24T19:00", venue: "Gallery" }),
    ];
    // The festival at its venue that night first, then the brunch by its title's words; a card that only shares its
    // day is not near it.
    expect(nearbyTitles(me, all).map((n) => n.id)).toEqual(["b", "d"]);
    expect(nearbyTitles(me, all, 1).map((n) => n.id)).toEqual(["b"]);
  });

  it("shows a nearby card's address and people, and takes a doors time and a performance time for one happening (plan 47f3dad)", () => {
    // Run 28's Preservation pair, as its two checks were shown each other.
    const bsp = card({ id: "p1", title: "Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop", start: "2026-10-30T19:30", dayLabel: "Fri 7:30p", venue: "Lovely Lane", address: "2200 St. Paul", primaryUrl: "https://baltshowplace.tumblr.com/" });
    const art = card({ id: "p2", title: "Saving Time: Preservation", start: "2026-10-30T20:00", dayLabel: "Fri 8p", venue: null, place: { name: "Lovely Lane Church", label: "Lovely Lane Church", address: "2200 St Paul St, Baltimore, MD 21218, USA", mapsUrl: null, inCity: true }, primaryUrl: "https://www.rachelbeetz.com/saving-time/preservation" });
    expect(nearbyLine(art, ["Heidi Ross", "Rachel Beetz"])).toBe("Saving Time: Preservation: Fri 8p, Lovely Lane Church (2200 St Paul St, Baltimore, MD 21218, USA); with Heidi Ross, Rachel Beetz, https://www.rachelbeetz.com/saving-time/preservation");
    expect(nearbyLine(bsp)).toBe("Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop: Fri 7:30p, Lovely Lane (2200 St. Paul), https://baltshowplace.tumblr.com/");
    const people = new Map([["p2", ["Heidi Ross", "Rachel Beetz"]]]);
    const asked = checkPrompt(bsp, { title: bsp.title, texts: ["7:30PM @ Lovely Lane"], where: "Venue as listed: Lovely Lane", links: [], candidates: [] }, [art], WEEKEND, null, [], (id) => people.get(id) ?? []);
    expect(asked.user).toContain("Nearby cards:\n1. Saving Time: Preservation: Fri 8p, Lovely Lane Church (2200 St Paul St, Baltimore, MD 21218, USA); with Heidi Ross, Rachel Beetz,");
    expect(asked.system).toContain("a doors time and a performance time within an hour of each other, with the same people at the same address, are one happening");
    // Each is near the other by its shared word and its venue, one named inside the other; and they merge on that venue.
    expect(nearbyTitles(bsp, [bsp, art]).map((n) => n.id)).toEqual(["p2"]);
    expect(nearbyTitles(card({ id: "x", title: "Unrelated", venue: "Lovely Lane Church" }), [bsp]).map((n) => n.id)).toEqual(["p1"]);
    expect(sharesEvidence(bsp, art)).toBe(true);
  });

  it("merges a card whose venue is the presenter the other's title names, on its day and hour (run 30's BROS pair)", () => {
    // As run 30's check of BmoreArt's card had them: the company placed at its office, Balt Show Place's at the church.
    const bsp = card({ id: "b1", title: "Baltimore Rock Opera Society: The Orb of Pondering", start: "2026-10-30T19:00", venue: "Zion Church", address: "400 E Lexington St", place: { name: "Zion Church", label: "Zion Church", address: "400 E Lexington St, Baltimore, MD 21202, USA", mapsUrl: null, inCity: true }, primaryUrl: "https://baltshowplace.tumblr.com/" });
    const art = card({ id: "b2", title: "The Orb of Pondering: A BROS Tabletopera", start: "2026-10-30T19:00", venue: "Baltimore Rock Opera Society", place: { name: "3304 Greenmount Avenue", label: "3304 Greenmount Avenue", address: "3304 Greenmount Ave, Baltimore, MD 21218, USA", mapsUrl: null, inCity: true }, primaryUrl: "https://baltimorerockopera.app.neoncrm.com/nx/portal/neonevents/events?path=%2Fportal%2Fevents%2F58413", secondary: [{ source: "bmoreart", url: "https://bmoreart.com/events/the-orb-of-pondering-a-bros-tabletopera?instance=1793318400" }] as never });
    const curator = (url: string) => /baltshowplace|bmoreart/.test(url);
    expect(sameAddress(bsp, art)).toBe(false);
    expect([presentedBy(art, bsp), presentedBy(bsp, art)]).toEqual([true, false]);
    expect(sharesEvidence(art, bsp, curator)).toBe(true);
    expect(sharesEvidence(bsp, art, curator)).toBe(true);
    // An hour and more apart, another day; the company's name and nothing else shared; the company not in the title.
    expect(sharesEvidence(art, { ...bsp, start: "2026-10-30T21:00" }, curator)).toBe(false);
    expect(sharesEvidence(art, { ...bsp, start: "2026-10-31T19:00" }, curator)).toBe(false);
    expect(sharesEvidence({ ...art, title: "Tabletop Night: A BROS Benefit" }, bsp, curator)).toBe(false);
    expect(sharesEvidence(art, { ...bsp, title: "The Orb of Pondering" }, curator)).toBe(false);
    const asked = checkPrompt(art, { title: art.title, texts: ["All Day"], where: "Venue as listed: Baltimore Rock Opera Society", links: [], candidates: [] }, [bsp], WEEKEND, null);
    expect(asked.system).toContain("A place that is the company or presenter the other's title names is who presents it, no other place.");
    // Run 33: in the place rule too, the company at its own address.
    expect(asked.system).toContain("A venue that is the company or presenter its title or a listing's title names, given with the company's address, is who presents it, no other place: it never contradicts the place printed.");
  });

  it("asks of a card what its own material can settle, its pictures numbered as shown", () => {
    const material = { title: "A show", texts: ["Doors at 8 pm."], where: "Venue as listed: Club", links: ["https://club.test/show", "https://beat.test/e"], candidates: [] };
    const near = [card({ id: "b", title: "Another show", place: { name: "Club", label: "Club", address: null, mapsUrl: null, inCity: true } })];
    const shown = checkPrompt(card({ startEvidence: { url: "https://venue.test", title: "venue.test", words: "8 pm" } }), material, near, WEEKEND, 2);
    expect(shown.system).toMatch(/There is no unsure/);
    expect(shown.system).toContain("give the number of another picture shown that is (1 to 2), or null when none is");
    expect(shown.user).toContain("Pictures: picture 0 is the one printed; 1 to 2 are others found for it.");
    expect(shown.user).toContain("1. https://club.test/show\n2. https://beat.test/e");
    // Run 53's Ink Spot Press: its main link numbered when it heads the links, never when it does not.
    expect(shown.user).toContain("  main link: https://club.test/show (link 1)\n");
    expect(shown.system).toContain('The main link is link 1 among the links when the card says "(link 1)" beside it: it is among them.');
    expect(checkPrompt(card({ primaryUrl: "https://beat.test/e" }), material, [], WEEKEND, 0).user).toContain("  main link: https://beat.test/e\n");
    expect(shown.user).toContain("1. Another show: Sat 8p, Club");
    expect(shown.user).toContain('its start was found by a search, on https://venue.test: "8 pm"');
    expect(shown.user).toContain("Source 1:\nDoors at 8 pm.");
    expect(checkPrompt(card({}), material, [], WEEKEND, 0).system).toContain("give null: no other picture is shown");
    // The printed picture not shown: its picture is not asked about.
    const none = checkPrompt(card({}), material, [], WEEKEND, null);
    expect(none.system).toContain("picture: no picture is shown; answer ok");
    expect(none.user).toContain("Pictures: none shown.");
    expect(none.user).toContain("Nearby cards:\nnone");
    const organised = checkPrompt(card({}), { ...material, listed: ["Listed by Third Space for Sunday, October 25, 2026, 10:00 AM"], organisers: ["Third Space"] }, [], WEEKEND, null).user;
    expect(organised).toContain("Listed by Third Space for Sunday, October 25, 2026, 10:00 AM\nThird Space lists only its own happenings: it is this one's organiser, and its page for this event is the organiser's own page.\nSource 1:");
    expect(none.user).not.toContain("lists only its own happenings");
  });

  it("takes a start only with the material's own words stating it, on the weekend", () => {
    for (const [time, words] of [
      ["19:30", "7:30 pm"],
      ["19:30", "7:30pm"],
      ["19:30", "7:30 p.m."],
      ["19:30", "19:30"],
      ["19:00", "7 pm"],
      ["19:00", "7pm"],
      ["12:00", "noon"],
      ["09:00", "9 a.m."],
    ] as const)
      expect(timeWords(time).test(`starts ${words}`), `${time} ${words}`).toBe(true);
    // An evening's minutes bare, as a morning's always were (run 30's Halloween ATP poster, "Show 6:30"); never marked
    // the other half, never a bare hour.
    for (const [time, words] of [["18:30", "Show 6:30"], ["18:30", "show at 6:30"], ["09:30", "9:30"], ["12:30", "12:30"]] as const) expect(timeWords(time).test(words), `${time} ${words}`).toBe(true);
    for (const [time, words] of [["19:30", "7 pm"], ["19:00", "17:00"], ["09:00", "9 pm"], ["19:00", "doors at 7"], ["18:30", "6:30 am"], ["18:30", "6:30a.m."], ["18:30", "16:30"], ["09:30", "9:30 pm"]] as const) expect(timeWords(time).test(words), `${time} ${words}`).toBe(false);
    const texts = ["The market opens Saturday at 7:30 pm in the courtyard."];
    expect(quotedStart("Saturday at 7:30 pm", "2026-10-24T19:30", texts, WEEKEND)).toBe(true);
    expect(quotedStart("saturday  at 7:30 PM", "2026-10-24T19:30", texts, WEEKEND)).toBe(true);
    // Not its words, not the time its words state, not this weekend, or too little to be a quote.
    expect(quotedStart("Saturday at 7:30 pm sharp", "2026-10-24T19:30", texts, WEEKEND)).toBe(false);
    expect(quotedStart("Saturday at 7:30 pm", "2026-10-24T20:00", texts, WEEKEND)).toBe(false);
    expect(quotedStart("Saturday at 7:30 pm", "2026-10-31T19:30", texts, WEEKEND)).toBe(false);
    expect(quotedStart("7:30", "2026-10-24T19:30", texts, WEEKEND)).toBe(false);
    expect(quotedStart(null, "2026-10-24T19:30", texts, WEEKEND)).toBe(false);
    // A picture's words are its lines joined by " / ": some of them, in order, are its words (run 30's Halloween ATP).
    const poster = ["Halloween ATP / A-Ten-minute-one-time-only-band / Production / 10-30-2026 / Doors 6 / Show 6:30 / MC Lexie / Mountain / CURRENT / SPACE"];
    const fall = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
    expect(quotedStart("10-30-2026 / Show 6:30", "2026-10-30T18:30", poster, fall)).toBe(true);
    expect(quotedStart("Show 6:30", "2026-10-30T18:30", poster, fall)).toBe(true);
    // Out of order, a line it lacks, or one line's words across two: not its words.
    expect(quotedStart("Show 6:30 / 10-30-2026", "2026-10-30T18:30", poster, fall)).toBe(false);
    expect(quotedStart("10-30-2026 / Show 6:30 sharp", "2026-10-30T18:30", poster, fall)).toBe(false);
    expect(quotedStart("Doors 6 Show 6:30", "2026-10-30T18:30", poster, fall)).toBe(false);
    // The doors' time, its hour bare, is never the show's 6 p.m.
    expect(quotedStart("10-30-2026 / Doors 6", "2026-10-30T18:00", poster, fall)).toBe(false);
    // Sentences of it, each in quotation marks, in order: its words (run 31's Meander Art Bar).
    const page = ["Join us for workshops every Sunday afternoon at Meander Art Bar, lead by experienced local artists. Note: Class starts at 3pm, and unfortunately we cannot accommodate latecomers past 3:15pm."];
    expect(quotedStart('"Join us for workshops every Sunday afternoon at Meander Art Bar"; "Class starts at 3pm"', "2026-11-01T15:00", page, fall)).toBe(true);
    expect(quotedStart("“Join us for workshops every Sunday afternoon at Meander Art Bar” and “Note: Class starts at 3pm”", "2026-11-01T15:00", page, fall)).toBe(true);
    expect(quotedStart("“Note: Class starts at 3pm”", "2026-11-01T15:00", page, fall)).toBe(true);
    // Out of order, a sentence it lacks, or words outside the quotation marks: not its words.
    expect(quotedStart('"Class starts at 3pm"; "Join us for workshops every Sunday afternoon"', "2026-11-01T15:00", page, fall)).toBe(false);
    expect(quotedStart('"Join us for workshops"; "Class starts at 3pm sharp"', "2026-11-01T15:00", page, fall)).toBe(false);
    expect(quotedStart('"Join us for workshops" at 3pm; "Class starts at 3pm"', "2026-11-01T15:00", page, fall)).toBe(false);
    expect(quotedStart('" "; "Class starts at 3pm"', "2026-11-01T15:00", page, fall)).toBe(false);
    // Sentences of it, or their first words, run together unquoted, in order: its words (runs 33, 34 and 36's).
    expect(quotedStart("Join us for workshops every Sunday afternoon at Meander Art Bar, lead by experienced local artists. Note: Class starts at 3pm", "2026-11-01T15:00", page, fall)).toBe(true);
    expect(quotedStart("Join us for workshops every Sunday afternoon at Meander Art Bar. Note: Class starts at 3pm", "2026-11-01T15:00", page, fall)).toBe(true);
    expect(quotedStart("Join us for workshops every Sunday afternoon; Class starts at 3pm.", "2026-11-01T15:00", page, fall)).toBe(true);
    // Out of order, a sentence it lacks, words run together without a full stop, an empty sentence, or one twice: not its words.
    expect(quotedStart("Note: Class starts at 3pm. Join us for workshops every Sunday afternoon", "2026-11-01T15:00", page, fall)).toBe(false);
    expect(quotedStart("Join us for workshops every Sunday afternoon. Class starts at 3pm sharp", "2026-11-01T15:00", page, fall)).toBe(false);
    expect(quotedStart("Join us for workshops every Sunday afternoon at Meander Art Bar, Class starts at 3pm", "2026-11-01T15:00", page, fall)).toBe(false);
    expect(quotedStart("Join us for workshops every Sunday afternoon. ; Class starts at 3pm", "2026-11-01T15:00", page, fall)).toBe(false);
    expect(quotedStart("Class starts at 3pm. Class starts at 3pm", "2026-11-01T15:00", page, fall)).toBe(false);
  });

  it("looks a venue up again only when the material names it", () => {
    const texts = ["Jazz Night moves to Keystone  Korner this week."];
    expect(quotedVenue("keystone korner", texts)).toBe(true);
    expect(quotedVenue("Keystone Korner Baltimore", texts)).toBe(false);
    expect(quotedVenue("Ke", texts)).toBe(false);
    expect(quotedVenue(null, texts)).toBe(false);
  });

  it("merges two cards only on a shared day, starts within an hour, and a venue or a link's host no curator's", () => {
    const a = card({ venue: "Keystone Korner", primaryUrl: "https://kk.test/a" });
    expect(sharesEvidence(a, card({ start: "2026-10-24T19:00", venue: "keystone korner", primaryUrl: "https://other.test/b" }))).toBe(true);
    // Run 15's two pairs: one venue's name inside the other's, word by word, at the same hour.
    const brewery = card({ start: "2026-10-23T17:00", venue: "Peabody Heights Brewery", primaryUrl: "http://peabodyheightsbrewery.test/events" });
    expect(sharesEvidence(brewery, card({ start: "2026-10-23T17:00", venue: "Peabody Heights", primaryUrl: "https://baltshowplace.test/" }))).toBe(true);
    expect(sharesEvidence(card({ venue: "The Hall", primaryUrl: "https://hall.test/a" }), card({ venue: "Music Hallway", primaryUrl: "https://hallway.test/b" }))).toBe(false);
    // Starts two hours apart: two shows; a curator's own page shared is no evidence (run 15: Panda Den, Fatt Butt Rodeo).
    expect(sharesEvidence(a, card({ start: "2026-10-24T22:00", venue: "Keystone Korner" }))).toBe(false);
    const curator = (url: string) => url.includes("baltshowplace.test");
    expect(sharesEvidence(card({ venue: "Ottobar", primaryUrl: "https://baltshowplace.test/" }), card({ venue: "Cafe", primaryUrl: "https://baltshowplace.test/" }), curator)).toBe(false);
    expect(sharesEvidence(card({ venue: "Ottobar", primaryUrl: "https://baltshowplace.test/" }), card({ venue: "Cafe", primaryUrl: "https://baltshowplace.test/" }))).toBe(true);
    // No clock on one: no evidence.
    expect(sharesEvidence(a, card({ start: "2026-10-24", venue: "Keystone Korner" }))).toBe(false);
    // What refutes a claim outright: another day, or an hour and more apart; not a day with no clock.
    expect(refutes(a, card({ start: "2026-10-25T20:00" }))).toBe(true);
    expect(refutes(a, card({ start: "2026-10-24T21:01" }))).toBe(true);
    expect(refutes(a, card({ start: "2026-10-24T21:00" }))).toBe(false);
    expect(refutes(a, card({ start: "2026-10-24" }))).toBe(false);
    expect(sharesEvidence(a, card({ venue: "Cafe", primaryUrl: "https://www.kk.test/b" }))).toBe(true);
    expect(sharesEvidence(a, card({ venue: "Cafe", primaryUrl: "https://other.test/b", secondary: [{ url: "https://kk.test/c", source: "beat" }] as never }))).toBe(true);
    expect(sharesEvidence(a, card({ venue: "Cafe", primaryUrl: "https://other.test/b" }))).toBe(false);
    // The same venue on another day is another happening.
    expect(sharesEvidence(a, card({ start: "2026-10-25T20:00", venue: "Keystone Korner", primaryUrl: "https://kk.test/a" }))).toBe(false);
  });

  /** Run 14's findings 1, 2, 4 and 5: what the check is given, and what it is asked. */
  it("gives the check the picture's words, a search's for the start and the description's backed statements, and quotes from them", () => {
    const material = { title: "The Quiet Type", texts: ["A silent read party."], where: "", links: [], candidates: [], pictureText: "FOURTH SUNDAYS 3:30 PM", searched: ["quiettype.test", "eventbrite.com"] };
    const evidence = { url: "https://venue.test", title: "venue.test", words: "Saturday, October 24 at 2:00 PM" };
    expect(quotableTexts({ startEvidence: evidence }, material)).toEqual(["A silent read party.", "FOURTH SUNDAYS 3:30 PM", "Saturday, October 24 at 2:00 PM"]);
    expect(quotableTexts({}, { texts: ["x"] })).toEqual(["x"]);
    expect(quotedStart("FOURTH SUNDAYS 3:30 PM", "2026-10-25T15:30", quotableTexts({}, material), WEEKEND)).toBe(true);
    expect(quotedStart("FOURTH SUNDAYS 3:30 PM", "2026-10-25T15:30", material.texts, WEEKEND)).toBe(false);
    const asked = checkPrompt(card({}), material, [], WEEKEND, 0);
    expect(asked.user).toContain("Picture 0's words, as read: FOURTH SUNDAYS 3:30 PM");
    // Run 24's ruling L3: where its description's search read, not what it "backed".
    expect(asked.user).toContain("Its description was written with a search, which read: quiettype.test, eventbrite.com");
    expect(asked.system).toContain("The words picture 0 shows, and a search's that found the start, are sources too.");
    expect(asked.system).toContain("A happening that began before Friday and runs through the weekend is right to show its weekend days.");
    expect(asked.system).not.toContain("a search backed");
    expect(checkPrompt(card({}), { ...material, pictureText: undefined, searched: [] }, [], WEEKEND, 0).user).not.toMatch(/Picture 0's words|written with a search/);
  });

  it("calls a picture wrong only for another happening's or a placeholder, and never a sketch in itself", () => {
    const material = { title: "x", texts: [], where: "", links: [], candidates: [] };
    const real = checkPrompt(card({ image: { path: "/p.jpg", width: 1, height: 1, from: "primary", source: "primary" } }), material, [], WEEKEND, 2).system;
    expect(real).toContain("It is wrong only when it shows a different happening (another event, or another date's edition of this one), is a ticketing platform's placeholder, or is a logo alone.");
    // The manager's card on run 38's Ottobar logo: a logo alone is wrong, by any route; the venue's photo of its room stays right.
    expect(real).toContain(`A logo alone is a site's or venue's identity, its wordmark or a "since <year>" badge, with nothing of this happening: no performer, no poster, no scene: wrong, why "logo"`);
    expect(real).toContain("Its venue's, organiser's or performer's own image (a photo of the room, a graphic) is right");
    expect(real).not.toContain("(a logo, a photo of the room, a graphic) is right");
    expect(real).toContain("Nothing else makes it wrong: not being generic, nor showing something other than the event itself.");
    expect(real).toContain("When wrong, say why (another event, another date, a placeholder, or a logo)");
    expect(validCheck(answer({ picture: { verdict: "wrong", why: "placeholder", candidate: null, reason: "r" } }))!.picture.why).toBe("placeholder");
    expect(validCheck(answer({ picture: { verdict: "wrong", why: "logo", candidate: null, reason: "the venue's since-1997 logo" } }))!.picture.why).toBe("logo");
    expect(JSON.stringify(CHECK_SCHEMA)).toContain('"enum":["another event","another date","placeholder","logo"]');
    expect(validCheck(answer({ picture: { verdict: "wrong", why: "generic", candidate: null, reason: "r" } }))!.picture.why).toBeNull();
    const sketch = checkPrompt(card({ image: { path: "/p.jpg", width: 1, height: 1, from: "generated", source: "generated" } }), material, [], WEEKEND, 1).system;
    expect(sketch).toContain("picture 0 is a sketch drawn for the card, never wrong in itself. Answer wrong only when another picture shown is this happening's own");
    expect(sketch).toContain("(1 to 1)");
    // Plan 90d8eab: a gig's poster is its own words, never another event's nor a placeholder.
    const poster = checkPrompt(card({ image: { path: "/p.jpg", width: 1, height: 1, from: "generated", source: "poster" } }), material, [], WEEKEND, 0).system;
    expect(poster).toContain("picture: picture 0 is a poster made for the card from its own words (its title, its acts, its venue and time), never wrong in itself: never another event's, nor a placeholder. Answer wrong only when another picture shown is this happening's own");
    expect(poster).toContain("give null: no other picture is shown");
    expect(poster).not.toContain("a sketch drawn for the card");
    expect(sketch).not.toContain("a poster made for the card");
  });
});

describe("the own-page search and a grounded description's statements (run 14, findings 3 and 4)", () => {
  it("asks for the organiser's or the venue's page for that date, with the listing's words", () => {
    const asked = ownPagePrompt("Pig Destroyer, Erode, Bandit", "8x10", null, WEEKEND, "2026-10-24T19:00", "Pig Destroyer, Erode, Bandit.   7PM, $45–74 @ 8x10");
    expect(asked.system).toContain("Search for its organiser's or its venue's page for this event");
    expect(asked.system).toContain("Search by the venue and the date first, then by the performers the listing names.");
    expect(asked.user).toBe("Happening: Pig Destroyer, Erode, Bandit\nVenue: 8x10\nWhen: Saturday, October 24, 2026, 7:00 PM\nThe listing: Pig Destroyer, Erode, Bandit. 7PM, $45–74 @ 8x10");
    expect(ownPagePrompt("A fair", null, null, WEEKEND, "2026-10-25").user).toBe("Happening: A fair\nWhen: Sunday, October 25, 2026");
    expect(ownPagePrompt("A fair", null, null, WEEKEND).user).toBe("Happening: A fair");
  });

  it("names each site a search read once, never a redirect's host nor the search's clock", () => {
    const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x";
    expect(
      searchedSites([
        { title: "stereogum.com", uri: redirect },
        { title: "stereogum.com", uri: redirect },
        { title: "", uri: redirect },
        { title: null, uri: "https://www.fadensonnen.test/e" },
        { title: "Current time information in Baltimore, MD, US.", uri: redirect },
      ]),
    ).toEqual(["stereogum.com", "fadensonnen.test"]);
  });
});

/** Run 14's rulings A to C: how a card is listed, a card not this weekend's, a platform's page for the event. */
describe("the check's rulings after run 14", () => {
  it("says how each curator lists a card: its weekend starts, and its end the same day", () => {
    const page = { label: "baltshowplace", kind: "page" as const };
    const ics = { label: "waterfrontpartnership", kind: "ics" as const };
    expect(
      listedLines(
        [
          { source: page, listing: { start: "2026-10-24T19:00", end: null, weekendStarts: ["2026-10-24T19:00", "2026-10-25T19:00"] } },
          { source: ics, listing: { start: "2026-10-24T14:00", end: "2026-10-24T17:00" } },
          { source: page, listing: { start: "2026-10-24T19:00", end: null, weekendStarts: ["2026-10-24T19:00", "2026-10-25T19:00"] } },
          // None of its starts this weekend: no line.
          { source: page, listing: { start: "2026-10-30T19:00", end: null } },
          // A page's end too, and none another day's.
          { source: { label: "the beat", kind: "page" as const }, listing: { start: "2026-10-23T21:00", end: "2026-10-23T23:30" } },
          { source: { label: "the fishbowl", kind: "page" as const }, listing: { start: "2026-10-23T21:00", end: "2026-10-24T01:00" } },
        ],
        WEEKEND,
      ),
    ).toEqual([
      "Listed by baltshowplace for Saturday, October 24, 2026, 7:00 PM; Sunday, October 25, 2026, 7:00 PM",
      "Listed in waterfrontpartnership's calendar for Saturday, October 24, 2026, 2:00 PM to 5:00 PM",
      "Listed by the beat for Friday, October 23, 2026, 9:00 PM to 11:30 PM",
      "Listed by the fishbowl for Friday, October 23, 2026, 9:00 PM",
    ]);
    const asked = checkPrompt(card({}), { title: "x", texts: ["UFC 333 takes over Rally's."], where: "Venue as listed: Rally's", links: [], candidates: [], listed: ["Listed in waterfrontpartnership's calendar for Saturday, October 24, 2026, 2:00 PM to 5:00 PM"] }, [], WEEKEND, 0);
    expect(asked.user).toContain("Venue as listed: Rally's\nListed in waterfrontpartnership's calendar for Saturday, October 24, 2026, 2:00 PM to 5:00 PM\nSource 1:");
    expect(asked.system).toContain('A start that agrees with how its curators list it (the "Listed" lines) is right unless a source contradicts it; a page that does not mention the event, or lists other events, does not contradict its listing.');
    // Its days this weekend, never when a run began (run 21: Early Voting).
    expect(asked.user).toContain("  this weekend: Sat 8p (first 2026-10-24T20:00)");
    expect(asked.system).toContain("A page read after the event that says it has ended, or that lists its other or upcoming dates, does not contradict its listing.");
    // Run 53's Toddler + Me: a ticket page's date picker.
    expect(asked.system).toContain('A ticket page\'s "Selected date" and "Selected time" are its date picker\'s current choice on a page selling several dates, never a statement of when this listing is: they contradict nothing.');
    expect(widgetSelection("Selected date Tuesday October 6 Selected time 10:15 AM – 11:15 AM")).toBe(true);
    expect(widgetSelection("selected time 8pm")).toBe(true);
    for (const quote of ["Tuesday October 6, 10:15 AM", "Selected works on view", null]) expect(widgetSelection(quote)).toBe(false);
    // Run 53's Coffintexts: its promoter's Resident Advisor page called "a listings page".
    expect(asked.system).toContain("or, when the links hold none of those, its own page on a ticketing platform (an Eventbrite, Posh, TicketSpice, Resident Advisor or MATO page for this event)");
  });

  /** Run 24: Rocky Horror's fourth start, Sat 8p, was cut from its line and called unlisted. */
  it("says every start a curator lists this weekend, up to LISTED_STARTS", () => {
    const starts = ["2026-10-23T18:30", "2026-10-23T22:30", "2026-10-24T15:00", "2026-10-24T20:00"];
    expect(listedLines([{ source: { label: "Balt Show Place", kind: "page" as const }, listing: { start: starts[0]!, end: null, weekendStarts: starts } }], WEEKEND)[0]).toBe(
      "Listed by Balt Show Place for Friday, October 23, 2026, 6:30 PM; Friday, October 23, 2026, 10:30 PM; Saturday, October 24, 2026, 3:00 PM; Saturday, October 24, 2026, 8:00 PM",
    );
    const many = Array.from({ length: 12 }, (_, k) => `2026-10-24T${String(10 + k).padStart(2, "0")}:00`);
    expect(listedLines([{ source: { label: "x", kind: "page" as const }, listing: { start: many[0]!, end: null, weekendStarts: many } }], WEEKEND)[0]!.split("; ")).toHaveLength(LISTED_STARTS);
  });

  it("reads the dates a quote names, in the weekend's year", () => {
    expect(datesIn("Oct 30", 2026)).toEqual(["2026-10-30"]);
    expect(datesIn("Saturday, October 31st and Sept 4", 2026)).toEqual(["2026-10-31", "2026-09-04"]);
    expect(datesIn("SUN JUNE 21", 2026)).toEqual(["2026-06-21"]);
    expect(datesIn("on 10/30 or 10/23/2026", 2026)).toEqual(["2026-10-30", "2026-10-23"]);
    expect(datesIn("13/40, Mayhem 5", 2026)).toEqual([]);
    // Run 55's Wax Atlas pages: a day before its month, and a dotted date after its weekday or with its year.
    expect(datesIn("07 Nov | $10 - ALL AGES", 2026)).toEqual(["2026-11-07"]);
    expect(datesIn("Saturday 7th November", 2026)).toEqual(["2026-11-07"]);
    expect(datesIn("SUN 11.08 – Miss Malaria", 2026)).toEqual(["2026-11-08"]);
    expect(datesIn("Saturday, 11.07.26", 2026)).toEqual(["2026-11-07"]);
    expect(datesIn("Fri. 11.6", 2026)).toEqual(["2026-11-06"]);
    expect(datesIn("doors 11.08.2026", 2026)).toEqual(["2026-11-08"]);
    // A dotted pair alone is a price or a time.
    expect(datesIn("$11.08 at 8.30pm, doors at 8.30 pm", 2026)).toEqual([]);
    expect(datesIn("SUN 13.40", 2026)).toEqual([]);
  });

  it("leaves a card out only on its material's own words: another date with none this weekend and no listing this weekend, or weekly", () => {
    const texts = ["Pinktober Karaoke for a Cause! Oct 30, 7pm.", "Event ended.", "The talk happens EVERY THURSDAY 4:30-7 PM.", "Doors Oct 24 and Oct 31.", "FOURTH SUNDAYS 3:30 PM"];
    expect(leftOutBy("another date", "Oct 30", texts, WEEKEND, [], texts)).toBe("not-this-weekend");
    // A date on the weekend among them: it may be this weekend's.
    expect(leftOutBy("another date", "Doors Oct 24 and Oct 31", texts, WEEKEND, [], texts)).toBeNull();
    // Not the material's words, or no date in them.
    expect(leftOutBy("another date", "Nov 6", texts, WEEKEND, [], texts)).toBeNull();
    expect(leftOutBy("another date", "Pinktober Karaoke", texts, WEEKEND, [], texts)).toBeNull();
    // Run 15: a curator listing it this weekend outweighs a page's other date; a page read on Sunday says it ended.
    expect(leftOutBy("another date", "Oct 30", texts, WEEKEND, ["Listed by guide for Friday, October 23, 2026, 6:00 PM"], texts)).toBeNull();
    expect(leftOutBy("ended", "Event ended.", texts, WEEKEND, [], texts)).toBeNull();
    expect(leftOutBy("ended", "Event ended. Every Thursday we sing", ["Event ended. Every Thursday we sing."], WEEKEND, [], ["Event ended. Every Thursday we sing."])).toBeNull();
    // Weekly on a day of the weekend: standing. On none of its days: listed for a day it is not held (run 38's Off the Page).
    expect(leftOutBy("recurs weekly", "Every Friday we sing", ["Every Friday we sing."], WEEKEND, [], ["Every Friday we sing."])).toBe("standing");
    expect(leftOutBy("recurs weekly", "EVERY THURSDAY 4:30-7 PM", texts, WEEKEND, [], texts)).toBe("wrong-day");
    // A monthly one that falls this weekend is no standing one.
    expect(leftOutBy("recurs weekly", "FOURTH SUNDAYS 3:30 PM", texts, WEEKEND, [], texts)).toBeNull();
    expect(leftOutBy("this weekend", "Oct 30", texts, WEEKEND, [], texts)).toBeNull();
    expect(leftOutBy("another date", null, texts, WEEKEND, [], texts)).toBeNull();
  });

  /** The manager's ruling on run 38's Off the Page: listed for Friday, held on Thursdays, its poster says so. */
  it("leaves out one its own words hold only on other days, however its curators list it, never on a search's words", () => {
    const OFF = JSON.parse(readFileSync("test/fixtures/bmoretgif/off-the-page-run-38.json", "utf8")) as { texts: string[]; pictureText: string; listed: string[]; times: { when: "recurs weekly"; quote: string } };
    const W38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
    const firsthand = [...OFF.texts, OFF.pictureText];
    // The check's kept answer: "EVERY THURSDAY 4:30 - 7PM", found in the poster's words across their line breaks.
    expect(leftOutBy(OFF.times.when, OFF.times.quote, firsthand, W38, OFF.listed, firsthand)).toBe("wrong-day");
    // Run 38's gap: a whitespace match of the quote against the poster's " / "-joined words found nothing.
    expect(OFF.pictureText.toLowerCase().includes(OFF.times.quote.toLowerCase())).toBe(false);
    // A list of its dates, none on the weekend: so too, though BmoreArt lists it Friday.
    expect(leftOutBy("another date", "OCT 1 / OCT 8 / OCT 15 / OCT 22 / OCT 29 / NOV 5", firsthand, W38, OFF.listed, firsthand)).toBe("wrong-day");
    // One other date while a curator lists it this weekend: still the owner's (run 15).
    expect(leftOutBy("another date", "OCT 29", firsthand, W38, OFF.listed, firsthand)).toBeNull();
    // Only a search's words say it: no.
    expect(leftOutBy(OFF.times.when, OFF.times.quote, [...firsthand, "every thursday 4:30 - 7pm"], W38, OFF.listed, OFF.texts)).not.toBe("wrong-day");
    // Every Thursday and Saturday: held this weekend.
    expect(leftOutBy("recurs weekly", "every Thursday and every Saturday", ["Open every Thursday and every Saturday."], W38, [], ["Open every Thursday and every Saturday."])).toBe("standing");
    expect(leftOutBy("recurs weekly", "each Sunday at noon", ["Brunch each Sunday at noon."], W38, [], ["Brunch each Sunday at noon."])).toBe("standing");
    // Every day of its list is read (run 38's Swing Night: "every Monday and Friday" is held on a Friday).
    const swing = ["Open dances are held every Monday and Friday, with a beginner lesson at 8pm."];
    expect(leftOutBy("recurs weekly", "held every Monday and Friday", swing, W38, [], swing)).toBe("standing");
    const weekdays = ["Classes each Tue, Wed & Thurs."];
    expect(leftOutBy("recurs weekly", "each Tue, Wed & Thurs", weekdays, W38, [], weekdays)).toBe("wrong-day");
    // A weekday in a quote that names another date is no weekly series: a curator listing it this weekend keeps it.
    expect(leftOutBy("another date", "every Thursday", firsthand, W38, OFF.listed, firsthand)).toBeNull();
  });

  /** The manager's ruling on run 41's Off the Page: its check said "recurs weekly" and quoted the poster only in its reason. */
  it("owes a quote for a times verdict wrong but for this weekend, and takes it from the reason's quoted phrases its own words say", () => {
    const OFF = JSON.parse(readFileSync("test/fixtures/bmoretgif/off-the-page-run-41.json", "utf8")) as { pictureText: string; listed: string[]; times: Record<string, unknown> & { when: "recurs weekly"; reason: string } };
    const W41 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
    const firsthand = [OFF.pictureText];
    const ok = { verdict: "ok", reason: "" };
    const answer = (times: Record<string, unknown>) => validCheck({ place: ok, primary: ok, picture: ok, description: ok, duplicate: { same: "distinct", reason: "" }, times })!;
    // The kept answer owes its quote, and is told so when asked again.
    const kept = answer(OFF.times);
    expect(kept.times.quote).toBeNull();
    expect(quoteOwed(kept)).toBe(true);
    expect(quoteAgain(kept)).toContain('"recurs weekly", with no quote');
    expect(quoteOwed(answer({ ...OFF.times, quote: "EVERY THURSDAY" }))).toBe(false);
    expect(quoteOwed(answer({ ...OFF.times, when: "this weekend" }))).toBe(false);
    expect(quoteOwed(answer({ ...OFF.times, verdict: "ok" }))).toBe(false);
    // Run 41: with no quote the rule had nothing to read.
    expect(leftOutBy(OFF.times.when, null, firsthand, W41, OFF.listed, firsthand)).toBeNull();
    // The reason's phrases, a closing comma aside; each its own words say is tried, and the first leaves it out.
    const phrases = reasonQuotes(OFF.times.reason);
    expect(phrases).toEqual(["EVERY THURSDAY", "OCT 29", "NOV 5"]);
    expect(phrases.filter((q) => saidIn(q, firsthand))).toEqual(phrases);
    expect(leftOutBy(OFF.times.when, phrases[0]!, firsthand, W41, OFF.listed, firsthand)).toBe("wrong-day");
    // A phrase its own words do not say is not tried: the homepage's, or only a search's.
    expect(saidIn("the next discussion on Nov 5 at 4:30 pm", firsthand)).toBe(false);
    expect(leftOutQuoted(kept.times, firsthand, W41, OFF.listed, firsthand)).toEqual({ why: "wrong-day", quote: "EVERY THURSDAY" });
    // The first phrase that leaves it out, not the last: "OCT 29" alone leaves nothing out.
    const first = answer({ ...OFF.times, reason: "It names “OCT 29”, “EVERY THURSDAY” and “NOV 5”." });
    expect(leftOutQuoted(first.times, firsthand, W41, OFF.listed, firsthand)).toEqual({ why: "wrong-day", quote: "EVERY THURSDAY" });
    // A phrase only a search's words say (its start's evidence) is never tried, though those words could call it standing.
    const searched = [...firsthand, "Open every Saturday at noon."];
    const bySearch = answer({ ...OFF.times, reason: "A search says “every Saturday at noon”." });
    expect(leftOutBy(OFF.times.when, "every Saturday at noon", searched, W41, OFF.listed, firsthand)).toBe("standing");
    expect(leftOutQuoted(bySearch.times, searched, W41, OFF.listed, firsthand)).toEqual({ why: null, quote: null });
    // Its quote, when it gave one, is the only words tried.
    expect(leftOutQuoted(answer({ ...OFF.times, quote: "OCT 29" }).times, firsthand, W41, OFF.listed, firsthand)).toEqual({ why: null, quote: "OCT 29" });
    expect(reasonQuotes('Its page says "Every Thursday", and no more.')).toEqual(["Every Thursday"]);
    expect(reasonQuotes("No quote here.")).toEqual([]);
  });
});

/** Run 18: three trailer stills judged and drawn over; the check is told where each picture came from. */
describe("where the check's pictures came from", () => {
  it("names each picture's origin, and holds a trailer's still right unless it shows a different named event", () => {
    expect(pictureOrigin({ from: "primary", source: "trailer" })).toBe("a still of its confident trailer, the performer's own video");
    expect(pictureOrigin({ from: "primary", source: "primary" })).toBe("its own page");
    expect(pictureOrigin({ from: "primary", source: "search" })).toBe("its own page, found by a search");
    expect(pictureOrigin({ from: "primary", source: "sponsor" })).toBe("its sponsor's or venue's site");
    expect(pictureOrigin({ from: "secondary", source: "tickets" })).toBe("its ticket page");
    expect(pictureOrigin({ from: "secondary", source: "bmoreart" })).toBe("the curator bmoreart");
    expect(pictureOrigin({ from: "generated", source: "generated" })).toBe("a sketch drawn for the card");
    expect(pictureOrigin({ from: "primary", source: "performer" })).toBe("the performer's own page");
    const theirs = card({ image: { path: "/p.jpg", width: 1200, height: 800, from: "primary", source: "performer" } });
    expect(checkPrompt(theirs, { title: "x", texts: [], where: "", links: [], candidates: [] }, [], WEEKEND, 0).system).toContain(`picture: picture 0 is the picture of the performer's own page: right unless it shows a different named event, or is a logo alone (a site's or venue's identity, its wordmark or a "since <year>" badge, with nothing of this happening: no performer, no poster, no scene). When wrong, say why (another event, another date, a placeholder, or a logo)`);
    const material = { title: "x", texts: [], where: "", links: [], candidates: [] };
    const still = card({ image: { path: "/p.jpg", width: 1280, height: 720, from: "primary", source: "trailer" } });
    const asked = checkPrompt(still, material, [], WEEKEND, 1, [{ from: "secondary", source: "beat" }]);
    expect(asked.system).toContain("picture: picture 0 is a still of its confident trailer, the performer's own video: right unless it shows a different named event, or is a logo alone (");
    expect(asked.user).toContain("  picture 0: from a still of its confident trailer, the performer's own video\n  picture 1: from the curator beat");
    // A picture of its own page is asked as any other.
    expect(checkPrompt(card({ image: { path: "/p.jpg", width: 1, height: 1, from: "primary", source: "primary" } }), material, [], WEEKEND, 0).system).toContain("It is wrong only when it shows a different happening");
    expect(checkPrompt(card({}), material, [], WEEKEND, null).user).not.toContain("picture 0: from");
  });
});

/** Run 24's ruling M: two cards at one place by their addresses, as listed or as Places found them. */
describe("a venue by its address", () => {
  const at = (venue: string, address: string | null, placeAddress: string | null = null) =>
    card({ venue, address: address ?? undefined, place: { name: venue, label: venue, address: placeAddress, mapsUrl: null, inCity: true }, primaryUrl: `https://${venue.replace(/\W+/g, "").toLowerCase()}.test/e` });
  it("merges two cards at one street address, or one whose address line names the other's place", () => {
    // The Orb of Pondering's two listings, made to share an address: "Zion Church" and BROS at 3304 Greenmount.
    expect(sameAddress(at("Zion Church", "3304 Greenmount Avenue"), at("Baltimore Rock Opera Society", null, "3304 Greenmount Ave, Baltimore, MD 21218, USA"))).toBe(true);
    expect(sharesEvidence(at("Zion Church", "3304 Greenmount Avenue"), at("Baltimore Rock Opera Society", null, "3304 Greenmount Ave, Baltimore, MD 21218, USA"))).toBe(true);
    // An address line that names the other's place.
    expect(sameAddress(at("BROS Theater", "Zion Church, 400 E Lexington St"), at("Zion Church", null))).toBe(true);
    // The real pair: Zion Church at 400 E Lexington, BROS at Greenmount and Loch Raven: not one place.
    expect(sameAddress(at("Zion Church", "400 E Lexington St", "400 E Lexington St, Baltimore, MD 21202, USA"), at("Baltimore Rock Opera Society 3304 Greenmount Avenue Baltimore, MD 21218", null, "2950 Loch Raven Rd, Baltimore, MD 21218, USA"))).toBe(false);
    // No street number: no evidence; a short name is never matched inside a line.
    expect(sameAddress(at("Hall", "Greenmount Ave"), at("Club", "Greenmount Ave"))).toBe(false);
    expect(sameAddress(at("Bar", "The Bar Room, 1 Main St"), at("Bar", null))).toBe(false);
  });
});

describe("what its own page and its ticket page say (plan 80b1c83)", () => {
  it("are its own page's text, its ticket page's, and its printed picture's words when the picture is theirs", () => {
    const material = { texts: ["OWN", "CURATOR"], own: true, ticketText: "TICKETS", pictureText: "POSTER" };
    expect(ownTexts(material, { from: "primary", source: "primary" })).toEqual(["OWN", "TICKETS", "POSTER"]);
    expect(ownTexts(material, { from: "primary", source: "tickets" })).toEqual(["OWN", "TICKETS", "POSTER"]);
    // A trailer's still, a performer's or a sponsor's picture, a curator's, a sketch: not theirs.
    for (const picture of [{ from: "primary", source: "trailer" }, { from: "primary", source: "performer" }, { from: "primary", source: "sponsor" }, { from: "secondary", source: "bmoreart" }, { from: "generated", source: "generated" }] as const) expect(ownTexts(material, picture)).toEqual(["OWN", "TICKETS"]);
    // No own page read: its first text is a curator's.
    expect(ownTexts({ texts: ["CURATOR"], own: false }, null)).toEqual([]);
    expect(ownTexts({ texts: ["CURATOR"] })).toEqual([]);
    // The check is told which source is its own page, and shown its ticket page's words.
    const material2 = { title: "A show", texts: ["Show at 8 pm.", "A curator's line."], where: "", links: [], candidates: [], own: true, ticketText: "Tickets: Saturday 8:00 PM" };
    const asked = checkPrompt(card({}), material2, [], WEEKEND, null).user;
    expect(asked).toContain("Source 1 (its own page):\nShow at 8 pm.");
    expect(asked).toContain("Source 2:\nA curator's line.");
    expect(asked).toContain("Its ticket page:\nTickets: Saturday 8:00 PM");
    expect(checkPrompt(card({}), { ...material2, own: false, ticketText: undefined }, [], WEEKEND, null).user).not.toMatch(/its own page\)|Its ticket page/);
    // Its ticket page's words are quotable as any source's.
    expect(quotableTexts({}, { texts: ["A"], ticketText: "T" })).toEqual(["A", "T"]);
  });
});


/** The manager's ruling on run 38's "Extended Shop Hours": nothing to attend beyond the place open, taken on the check's word only so far. */
describe("nothing to attend", () => {
  type Card = { key: string; title: string; own: boolean; texts: string[] };
  const FIX = JSON.parse(readFileSync("test/fixtures/bmoretgif/attend-run-38.json", "utf8")) as { cards: Card[] };
  const at = (key: string) => FIX.cards.find((c) => c.key === key)!;
  const wrong = (quote: string) => ({ ok: false, quote, reason: "only the place open" });
  const judged = (key: string, quote: string, thin = false) => nothingToAttend(wrong(quote), { texts: at(key).texts, own: at(key).own }, at(key).title, thin);

  it("takes Arteasy's shop hours as nothing to attend on its own words, its site's menu ('Class Registration') aside", () => {
    expect(at("extended-shop-hours").texts[0]).toContain("Class Registration");
    expect(judged("extended-shop-hours", "Explore the studio and browse our gallery shop.")).toBe("Explore the studio and browse our gallery shop.");
    expect(judged("extended-shop-hours", "Join us every Friday evening in October from 6-10 pm to explore our studio and browse our gallery shop.")).not.toBeNull();
  });

  it("keeps the five borderline cards, each on its programme word, whatever the check says", () => {
    // Zoo BOO's curators: a festival; Harbor East's and Fell's Point's: trick-or-treating; Hampden's own page: a DJ, a contest.
    expect(judged("zoo-boo", "Zoo BOO!")).toBeNull();
    expect(judged("harbor-east", "A Hauntingly Good Halloween.")).toBeNull();
    expect(judged("fells-point", "Fell's Point Main Street")).toBeNull();
    expect(judged("balemim", "Balemim Dudenolilekok.")).toBeNull();
    // The watch party: its curator says only "SUNDAY WATCH SPECIALS"; its own page, after its title, a watch party.
    expect(at("watch-party").texts[1]).toBe("Sports Watch Ravens at Bills. SUNDAY WATCH SPECIALS");
    expect(judged("watch-party", "SUNDAY WATCH SPECIALS")).toBeNull();
  });

  it("takes it only on the material's own words, with no programme word in the quote, never a thin card's nor the check's ok", () => {
    expect(judged("extended-shop-hours", "Browse our vast warehouse of antiques.")).toBeNull();
    expect(judged("extended-shop-hours", "Explore the studio and browse our gallery shop. ⟦14⟧ Learn more. 6-10pm.".replace("browse our gallery shop", "browse our gallery shop with live music"))).toBeNull();
    expect(judged("extended-shop-hours", "Explore the studio and browse our gallery shop.", true)).toBeNull();
    // The picture's words are quotable too, and a programme in the quote keeps it.
    const poster = { texts: at("extended-shop-hours").texts, own: true, pictureText: "SHOP OPEN LATE / LIVE MUSIC ON THE PORCH" };
    expect(nothingToAttend(wrong("SHOP OPEN LATE / LIVE MUSIC ON THE PORCH"), poster, at("extended-shop-hours").title, false)).toBeNull();
    expect(nothingToAttend(wrong("SHOP OPEN LATE"), poster, at("extended-shop-hours").title, false)).toBe("SHOP OPEN LATE");
    expect(nothingToAttend({ ok: true, quote: null, reason: "a show" }, { texts: at("extended-shop-hours").texts, own: true }, "Extended Shop Hours", false)).toBeNull();
  });

  it("asks it of the check in the ruling's words", () => {
    expect(ATTEND_QUESTION).toContain("Answer wrong only when every word about it, its curators' and its own page's, describes the place being open, a browse or an ongoing sale");
    expect(checkPrompt(card({}), { title: "x", texts: [], where: "", links: [], candidates: [] }, [], WEEKEND, 0).system).toContain(ATTEND_QUESTION);
  });
});

describe("the check's times rule, the primary over a minimal listing (36ba15a)", () => {
  it("says the primary's stated detail trumps a listing's, its poster is its statement, and the doors are never the start", () => {
    const { system } = checkPrompt(card({}), { title: "x", texts: ["x"], where: "", links: [], candidates: [] }, [], WEEKEND, null);
    expect(system).toContain("Its own page's plainly stated detail trumps a minimal listing: a curator's time stands only when its own page, its ticket page and its own page's poster are silent.");
    expect(system).toContain("The words picture 0 shows, when it is its own page's or its ticket page's picture (its poster), are that page's own statement: give its show start in ownStart.");
    expect(system).toContain('A "Show" or "Music" time is the start; a "Doors" time is never the start, and a page whose only time is the doors time another states does not disagree.');
  });
});
