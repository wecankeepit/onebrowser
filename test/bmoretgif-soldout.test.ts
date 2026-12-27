/**
 * M40 v2 (d): telling sold out from the words a page shows, and which link
 * is the first step of buying. Pinned: a marker counts only in a sentence
 * about the happening (or a bare one after it, or "this event" on its own
 * page); the words that turn it ("nearly sold out", "may sell out", "not sold
 * out") do not count; the ticket link is a ticketing site's first, else one
 * that says tickets, never the page itself. A page listing the weekend's
 * performances by date marks each by its own entry (run 36's Iron Crow page).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hopAllowed, isFlow, onEventPath, onTicketHost, performancesOn, soldOutWords, ticketLink, ticketsPage } from "../src/bmoretgif/soldout.ts";
import { ticketCall } from "../src/bmoretgif/extract.ts";

describe("sold out, from a page's words", () => {
  it("counts a marker in a sentence that names the happening, and gives that sentence", () => {
    expect(soldOutWords("Kut Klose at Keystone Korner is sold out. Other shows remain.", "Kut Klose")).toBe("Kut Klose at Keystone Korner is sold out.");
    expect(soldOutWords("Doors 7. No tickets available for Shrek Rave tonight.", "Shrek Rave (18+)")).toBe("No tickets available for Shrek Rave tonight.");
    expect(soldOutWords("The Lantern Parade: registration is closed", "Lantern Parade")).toBe("The Lantern Parade: registration is closed");
    // Run 57's Botanical Bliss (55178ff (h)): its own page's "Registration has closed."; and the like.
    expect(soldOutWords("Botanical Bliss: A Plant Workshop\nREGISTRATION HAS CLOSED.", "Botanical Bliss")).toBe("Botanical Bliss: A Plant Workshop REGISTRATION HAS CLOSED.");
    for (const said of ["registration is now closed", "registration has now closed", "registration is full", "registrations closed", "registrations are now closed"]) expect(soldOutWords(`Botanical Bliss: ${said}`, "Botanical Bliss"), said).toBe(`Botanical Bliss: ${said}`);
    // Not yet: a closing to come, or a warning.
    for (const said of ["registration will close Friday", "registration closes Friday", "registration may be closed early", "registration has not closed"]) expect(soldOutWords(`Botanical Bliss: ${said}`, "Botanical Bliss"), said).toBeNull();
  });

  it('counts a bare marker after a sentence that names it, and "this event" on a page whose title names it', () => {
    expect(soldOutWords("The Quartet plays two sets.\nSOLD OUT\nThe Trio plays later.", "The Quartet")).toBe("The Quartet plays two sets. SOLD OUT");
    expect(soldOutWords("Sales ended. This event is sold out. Join the waitlist.", "The Trio", "The Trio — Eventbrite")).toBe("This event is sold out.");
    // The same words on a page about something else: not this one's.
    expect(soldOutWords("Sales ended. This event is sold out.", "The Trio", "The Choir — Eventbrite")).toBeNull();
  });

  /** Assembly 7: Balt Show Place's four "$SOLD OUT" lines did not count, the names ending a sentence before the mark. */
  it("counts a marker anywhere in a curator's own words for the listing, when they name it", () => {
    const line = "Earl Sweatshirt, Mike, Surf Gang, Lerado Khalil. 7PM, $SOLD OUT @ Nevermore Hall";
    expect(soldOutWords(line, "Earl Sweatshirt, Mike, Surf Gang, Lerado Khalil.", "", true)).toBe(line);
    // As a page's words, the sentence with the mark names no one: not counted.
    expect(soldOutWords(line, "Earl Sweatshirt, Mike, Surf Gang, Lerado Khalil.")).toBeNull();
    // A curator's own words still turn on "nearly", and must name it.
    expect(soldOutWords("Kut Klose. 6PM, nearly sold out @ Keystone", "Kut Klose", "", true)).toBeNull();
    expect(soldOutWords("Another band. $SOLD OUT", "Kut Klose", "", true)).toBeNull();
  });

  it("does not count another happening's marker, a warning, or a denial", () => {
    expect(soldOutWords("The Trio plays. Also tonight: the Quartet, sold out.", "The Trio")).toBeNull();
    expect(soldOutWords("The Choir sings Sunday; it is nearly sold out.", "The Choir")).toBeNull();
    expect(soldOutWords("The Choir sings Sunday. Buy before it sold out last year.", "The Choir")).toBeNull();
    expect(soldOutWords("The Choir is not sold out yet!", "The Choir")).toBeNull();
    expect(soldOutWords("The Choir may sell out.", "The Choir")).toBeNull();
    expect(soldOutWords("SOLD OUT", "")).toBeNull();
  });
});

describe("the ticket link", () => {
  const link = (n: number, url: string, text: string) => ({ n, url, text });

  it("is a ticketing site's first, else a link that says tickets, never the page itself or a non-web link", () => {
    expect(
      ticketLink(
        [link(1, "https://club.test/trio#tickets", "Tickets"), link(2, "https://club.test/about", "Buy a membership"), link(3, "https://www.eventbrite.com/e/trio-1", "Eventbrite")],
        "https://club.test/trio",
      ),
    ).toBe("https://www.eventbrite.com/e/trio-1");
    expect(ticketLink([link(1, "https://club.test/trio", "Buy tickets"), link(2, "https://club.test/box-office/trio", "Get tickets")], "https://club.test/trio/")).toBe("https://club.test/box-office/trio");
    expect(ticketLink([link(1, "mailto:box@club.test", "Tickets"), link(2, "https://club.test/menu", "Menu")], "https://club.test/trio")).toBeNull();
  });

  /** Plan 65eb0a4: assembly 7's three reCAPTCHA pages, a giving form, a raffle shop and a booking flow. */
  it("is never a giving, raffle, auction, booking or reservation flow, whatever its link says", () => {
    expect(isFlow("https://onrealm.org/church/form/give/October")).toBe(true);
    expect(isFlow("https://my.onecause.com/event/organizations/x/events/y/shop/raffle")).toBe(true);
    expect(isFlow("https://www.opentable.com/booking/experiences-availability?rid=1")).toBe(true);
    // On any host, a path that names the flow.
    expect(isFlow("https://club.test/donate")).toBe(true);
    expect(isFlow("https://club.test/shop/cart")).toBe(true);
    expect(isFlow("https://club.test/events/trio-checkout")).toBe(true);
    expect(isFlow("https://club.test/events/trio")).toBe(false);
    // Their hosts, whatever the path.
    expect(isFlow("https://www.opentable.com/r/club-baltimore")).toBe(true);
    expect(isFlow("https://www.givebutter.com/iron-crow")).toBe(true);
    // Assembly 9's reCAPTCHA: Ticketmaster's Account Manager, and any page naming a sign-in or an account.
    expect(isFlow("https://am.ticketmaster.com/baabal")).toBe(true);
    expect(isFlow("https://www.ticketmaster.com/event/1500650DBC98CFA9")).toBe(false);
    expect(isFlow("https://tickets.venue.test/account/login")).toBe(true);
    expect(isFlow("https://venue.test/signin?next=/show")).toBe(true);
    expect(isFlow("https://www.eventbrite.com/e/trio-tickets-1")).toBe(false);
    expect(ticketLink([link(1, "https://onrealm.org/church/form/give/October", "Tickets"), link(2, "https://www.opentable.com/booking/x", "Book now")], "https://club.test/trio")).toBeNull();
  });

  it("is read only on a ticketing site or its sponsor's own site, never a flow", () => {
    expect(hopAllowed("https://www.eventbrite.com/e/trio-tickets-1", null)).toBe(true);
    expect(hopAllowed("https://club.test/box-office/trio", "https://www.club.test/trio")).toBe(true);
    expect(hopAllowed("https://other.test/tickets/trio", "https://club.test/trio")).toBe(false);
    expect(hopAllowed("https://club.test/box-office/trio", null)).toBe(false);
    expect(hopAllowed("https://club.test/checkout/trio", "https://club.test/trio")).toBe(false);
    expect(hopAllowed("https://www.opentable.com/r/club", "https://club.test/trio")).toBe(false);
  });

  /** Run 55: Crazy Apes' own Eventbrite page refused as a list for the events under it. */
  it("knows one event's page on a site with event pages", () => {
    expect(onEventPath("https://www.eventbrite.com/e/crazy-apes-tickets-1000000000001")).toBe(true);
    expect(onEventPath("https://dice.fm/event/abc-noise-night")).toBe(true);
    expect(onEventPath("https://www.eventbrite.com/o/zen-west-123")).toBe(false);
    // Not a site with event pages, or no address at all.
    expect(onEventPath("https://club.test/e/crazy-apes")).toBe(false);
    expect(onEventPath("not a url")).toBe(false);
  });

  /** Plan d14be3c, run 25: T4Tfest's tickets were Eventbrite's /product-updates, its own /e/ page beside it. */
  it("takes a tickets page only when it is one event's and carries the happening's own words", () => {
    const t4t = "T4Tfest — A Benefit Show for Trans Rights";
    expect(ticketsPage("https://www.eventbrite.com/product-updates", t4t)).toBe(false);
    expect(ticketsPage("https://www.eventbrite.com/e/t4tfest-a-benefit-show-tickets-1999309684085", t4t)).toBe(true);
    // Eventbrite's other pages, whatever their words: an organiser's, a directory, the root.
    for (const url of ["https://www.eventbrite.com/o/t4tfest-123", "https://www.eventbrite.com/d/md--baltimore/t4tfest/", "https://www.eventbrite.com/"]) expect(ticketsPage(url, t4t), url).toBe(false);
    // Run 25's others: a login, a venue's page, an artist's, another event's.
    expect(ticketsPage("https://www.instantseats.com/index.cfm?fuseaction=account.login", "The Sun Ra Arkestra Halloween Spectacular")).toBe(false);
    expect(ticketsPage("https://www.axs.com/venues/125555/power-plant-live-baltimore-tickets", "Noizu")).toBe(false);
    expect(ticketsPage("https://www.ticketmaster.com/artist/2725025?venueId=172363", "Six The Musical")).toBe(false);
    // Run 53's Coffintexts: a promoter's Resident Advisor event page is a ticket platform's; its clubs and promoters are not.
    for (const url of ["https://ra.co/events/2560733", "https://www.residentadvisor.net/events/2560733"]) expect(onTicketHost(url), url).toBe(true);
    expect(ticketsPage("https://ra.co/events/2560733", "Coffintexts, Ilusm, Zuan, Alucarda", true)).toBe(true);
    for (const url of ["https://ra.co/clubs/12345", "https://ra.co/promoters/678", "https://www.residentadvisor.net/clubs/12345"]) expect(ticketsPage(url, "Coffintexts", true), url).toBe(false);
    expect(ticketsPage("https://www.eventbrite.com/e/carmina-burana-songs-of-fortune-glory-tickets-2000456893419", "Halloween One Night Choir: Disney Villains")).toBe(false);
    // One of its own words is enough: a slug is often the title's head alone.
    expect(ticketsPage("https://ccbctickets.universitytickets.test/w/event.aspx?name=photograph-51", "“Photograph 51” by Anna Ziegler")).toBe(true);
    expect(ticketsPage("https://www.ticketmaster.com/the-choir-baltimore/event/1A005F", "The Choir")).toBe(true);
    // A number alone is its tickets only when its own page declares it so (plan acf9811), and still only an event page.
    expect(ticketsPage("https://my.bsomusic.org/20456/20738", "Nicholas Hersh conducts", true)).toBe(true);
    expect(ticketsPage("https://my.bsomusic.org/20456/20738", "Nicholas Hersh conducts")).toBe(false);
    expect(ticketsPage("https://www.eventbrite.com/product-updates", "T4Tfest", true)).toBe(false);
    // A number alone names nothing; nor does a broken address.
    expect(ticketsPage("https://app.arts-people.com/index.php?performance=907670", "Sweeney Todd")).toBe(false);
    expect(ticketsPage("not a url", "Sweeney Todd")).toBe(false);
  });

  /** Plan 80b1c83: a link's words that call to buy tickets, reserve or RSVP, and only those. */
  it("reads a tickets call to action in a link's whole words, arrows aside", () => {
    for (const words of ["Tickets", "TICKETS", "Buy Tickets →", "Get tickets", "» Buy tickets now", "Reserve", "Reserve a seat", "RSVP", "RSVP here", "Ticket"]) expect(ticketCall(words), words).toBe(true);
    for (const words of ["Tickets & group sales info", "Our season", "Donate", "Subscribe and save on tickets", "Reservations at our restaurant", "", "Box office hours"]) expect(ticketCall(words), words).toBe(false);
  });
});

/**
 * Run 36's Iron Crow Theatre page as read (thundertix), its performance list hand-cut from the material; the later
 * weekend's Friday added by hand, sold out, to show it is not this weekend's.
 */
const IRON_CROW = readFileSync("test/fixtures/bmoretgif/iron-crow-run-36.txt", "utf8").trim();
const DAYS = ["2026-10-30", "2026-10-31", "2026-11-01"];

describe("sold out, performance by performance", () => {
  it("marks each of the weekend's performances a dated list gives by its own entry, the card's starts among them", () => {
    const listed = performancesOn(IRON_CROW, DAYS, ["2026-10-30T20:00"])!;
    expect(listed.sold).toEqual(["2026-10-30T20:00", "2026-10-31T20:00"]);
    expect(listed.all).toEqual(["2026-10-30T20:00", "2026-10-31T15:00", "2026-10-31T20:00", "2026-11-01T15:00"]);
    expect(listed.words).toContain("October 30, 2026 - 8:00 PM GEK Join the wait list Sold Out");
    expect(listed.words).not.toContain("November 6");
  });

  it("is all sold out only when every one is, a card's start the page does not list never among them", () => {
    const full = IRON_CROW.replace(/\d tickets available Select/g, "Join the wait list Sold Out");
    const every = performancesOn(full, DAYS, ["2026-10-30T20:00"])!;
    expect(every.sold).toEqual(every.all);
    // A curator's Sunday 7 PM the page does not list: a performance none can call sold out.
    const unlisted = performancesOn(full, DAYS, ["2026-10-30T20:00", "2026-11-01T19:00"])!;
    expect(unlisted.all).toContain("2026-11-01T19:00");
    expect(unlisted.sold).not.toContain("2026-11-01T19:00");
  });

  it("does not count the words that turn a marker, and is none for a page that is no list of dates", () => {
    const nearly = performancesOn(IRON_CROW.replace("Join the wait list Sold Out The Rocky Horror Show Saturday", "Nearly sold out The Rocky Horror Show Saturday"), DAYS, [])!;
    expect(nearly.sold).toEqual(["2026-10-31T20:00"]);
    expect(performancesOn("The Quartet plays Saturday, October 31 at 8pm. SOLD OUT.", DAYS, ["2026-10-31T20:00"])).toBeNull();
    expect(performancesOn("Dates: November 13, 8pm, sold out; November 14, 8pm.", DAYS, [])).toBeNull();
  });
});
