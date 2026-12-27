/**
 * The check pass, M40 phase 2 (plans 40e2dc3, e47f47f, 7664a3f): the machine
 * reviews first. After compose and before lay out, each card is checked by one
 * model call against its own material: its place (and the city), its times,
 * its main link, its picture (shown it), its description, and whether it
 * repeats a nearby card. Every verdict is binary, so the model decides; a fix
 * is chosen only from the material (another link by its number, another
 * candidate, a time with the quote that states it, a venue quoted for one more
 * place lookup), and code applies it after checking it against the material
 * and the binding rules. What cannot be fixed is a flag, which carries what was
 * tried; a flag is raised only once those attempts are spent.
 *
 * This file is the pure part: the schema, the answer held to it, the nearby
 * titles, the prompt, and the tests a fix must pass. Collation applies them.
 */
import type { CardMaterial } from "./edits.ts";
import { normaliseAddress } from "./geocode.ts";
import { type IssueCandidate, type IssueHappening, presents, venueKey, venuesAgree } from "./issue.ts";
import type { Weekend } from "./weekend.ts";

const VERDICT = { type: "STRING", enum: ["ok", "wrong"] };

export const CHECK_SCHEMA = {
  type: "OBJECT",
  properties: {
    place: {
      type: "OBJECT",
      properties: {
        verdict: VERDICT,
        venue: { type: "STRING", nullable: true, description: "when wrong: the happening's venue as the material names it, quoted exactly; else null" },
        named: { type: "BOOLEAN", description: "false only when neither the title nor the description names the place; else true" },
        ownVenue: { type: "STRING", nullable: true, description: "the venue its own page or its ticket page names, quoted exactly; null when they name none" },
        disagree: { type: "BOOLEAN", description: "true only when its own page and its ticket page name different venues" },
        outside: { type: "BOOLEAN", description: "true only when the sources put the happening outside Baltimore City" },
        reason: { type: "STRING" },
      },
      required: ["verdict", "venue", "named", "ownVenue", "disagree", "outside", "reason"],
    },
    times: {
      type: "OBJECT",
      properties: {
        verdict: VERDICT,
        start: { type: "STRING", nullable: true, description: "when wrong: its start this weekend, YYYY-MM-DDTHH:MM, as the material states it; else null" },
        quote: { type: "STRING", nullable: true, description: "when wrong: the material's own words stating that day and time, or, when `when` is not this weekend, saying so (the other date, the weekly days, that it ended), quoted exactly; required then; else null" },
        when: { type: "STRING", enum: ["this weekend", "another date", "ended", "recurs weekly"], description: "when the sources say: this weekend, or only another date, or that it has ended, or that it recurs week after week; with the quote saying so" },
        ownStart: { type: "STRING", nullable: true, description: "the start this weekend its own page or its ticket page states plainly (the show's, never the doors'), YYYY-MM-DDTHH:MM; null when they are silent" },
        ownQuote: { type: "STRING", nullable: true, description: "with ownStart: those pages' own words stating it, quoted exactly; else null" },
        disagree: { type: "BOOLEAN", description: "true only when its own page and its ticket page state different starts" },
        reason: { type: "STRING" },
      },
      required: ["verdict", "start", "quote", "when", "ownStart", "ownQuote", "disagree", "reason"],
    },
    primary: {
      type: "OBJECT",
      properties: {
        verdict: VERDICT,
        link: { type: "INTEGER", nullable: true, description: "when wrong: the number of its own page among the material's links; else null" },
        reason: { type: "STRING" },
      },
      required: ["verdict", "link", "reason"],
    },
    picture: {
      type: "OBJECT",
      properties: {
        verdict: VERDICT,
        candidate: { type: "INTEGER", nullable: true, description: "when wrong: the number of a picture shown (1 to 3) that is this happening's own; else null" },
        why: { type: "STRING", enum: ["another event", "another date", "placeholder", "logo"], nullable: true, description: "when wrong: what picture 0 is, another event's, another date's edition of this one, a placeholder, or a logo alone; else null" },
        reason: { type: "STRING" },
      },
      required: ["verdict", "candidate", "reason"],
    },
    description: { type: "OBJECT", properties: { verdict: VERDICT, reason: { type: "STRING" } }, required: ["verdict", "reason"] },
    duplicate: {
      type: "OBJECT",
      properties: {
        same: { type: "STRING", enum: ["same", "distinct"], description: "same when a nearby card is this same happening; else distinct" },
        of: { type: "INTEGER", nullable: true, description: "when same: the number of the nearby card it is; else null" },
        reason: { type: "STRING", description: "what the two share, when one is named: the day, the venue, the link" },
      },
      required: ["same", "of", "reason"],
    },
    // The ruling on run 38's "Extended Shop Hours": a shop open late is no happening.
    attend: {
      type: "OBJECT",
      properties: {
        verdict: { type: "STRING", enum: ["ok", "wrong"], description: "ok when there is something to attend; wrong when the words describe only the place being open, a browse or an ongoing sale" },
        quote: { type: "STRING", nullable: true, description: "when wrong: the material's own words describing only the place open, a browse or a sale, quoted exactly; else null" },
        reason: { type: "STRING" },
      },
      required: ["verdict", "quote", "reason"],
    },
  },
  required: ["place", "times", "primary", "picture", "description", "duplicate", "attend"],
};

export interface CheckVerdicts {
  /** `named`, plan d14be3c: false when neither its title nor its description names its place (the card prints only the street). */
  place: { ok: boolean; venue: string | null; named: boolean; ownVenue: string | null; disagree: boolean; outside: boolean; reason: string };
  /** ownStart, ownQuote and disagree (plan 80b1c83): what its own page or its ticket page states, which wins over a curator's. */
  times: { ok: boolean; start: string | null; quote: string | null; when: "this weekend" | "another date" | "ended" | "recurs weekly"; ownStart: string | null; ownQuote: string | null; disagree: boolean; reason: string };
  primary: { ok: boolean; link: number | null; reason: string };
  picture: { ok: boolean; candidate: number | null; why: "another event" | "another date" | "placeholder" | "logo" | null; reason: string };
  description: { ok: boolean; reason: string };
  duplicate: { same: boolean; of: number | null; reason: string };
  /** Something to attend, or only the place open, a browse or a sale (`quote` its words); an answer from before it, ok. */
  attend: { ok: boolean; quote: string | null; reason: string };
}

const START = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const text = (v: unknown, max = 300): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

/** The answer held to the schema; null when it is not one (the card is then unchecked, and flagged so). */
export function validCheck(answer: unknown): CheckVerdicts | null {
  const a = (answer ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const part = (key: string) => a[key];
  const verdict = (key: string) => {
    const v = part(key)?.verdict;
    return v === "ok" ? true : v === "wrong" ? false : null;
  };
  const keys = ["place", "times", "primary", "picture", "description"] as const;
  if (keys.some((k) => verdict(k) === null) || typeof part("duplicate") !== "object") return null;
  return {
    // An answer from before `named`, or anything but false: named, which asks for nothing.
    // Plan 80b1c83's fields: absent or not true, no claim.
    place: { ok: verdict("place")!, venue: text(part("place")!.venue, 160) || null, named: part("place")!.named !== false, ownVenue: text(part("place")!.ownVenue, 160) || null, disagree: part("place")!.disagree === true, outside: part("place")!.outside === true, reason: text(part("place")!.reason) },
    times: {
      ok: verdict("times")!,
      start: START.test(String(part("times")!.start)) ? String(part("times")!.start) : null,
      quote: text(part("times")!.quote, 400) || null,
      // An answer from before the field, or not one of its words: this weekend, which leaves nothing out.
      when: (["another date", "ended", "recurs weekly"] as const).find((w) => w === part("times")!.when) ?? "this weekend",
      ownStart: START.test(String(part("times")!.ownStart)) ? String(part("times")!.ownStart) : null,
      ownQuote: text(part("times")!.ownQuote, 400) || null,
      disagree: part("times")!.disagree === true,
      reason: text(part("times")!.reason),
    },
    primary: { ok: verdict("primary")!, link: int(part("primary")!.link), reason: text(part("primary")!.reason) },
    picture: { ok: verdict("picture")!, candidate: int(part("picture")!.candidate), why: (["another event", "another date", "placeholder", "logo"] as const).find((w) => w === part("picture")!.why) ?? null, reason: text(part("picture")!.reason) },
    description: { ok: verdict("description")!, reason: text(part("description")!.reason) },
    // A number given with "distinct", or with no verdict at all, is no claim (run 15: Freakness, "the events are distinct").
    duplicate: { same: part("duplicate")!.same === "same", of: part("duplicate")!.same === "same" ? int(part("duplicate")!.of) : null, reason: text(part("duplicate")!.reason) },
    attend: { ok: part("attend")?.verdict !== "wrong", quote: text(part("attend")?.quote, 400) || null, reason: text(part("attend")?.reason) },
  };
}

const STOP = new Set(["the", "and", "with", "from", "night", "show", "live", "music", "baltimore", "event", "party", "festival", "presents", "featuring", "special", "annual", "tour", "open", "free"]);
const words = (title: string) => new Set((title.toLowerCase().match(/[a-z0-9']{4,}/g) ?? []).filter((w) => !STOP.has(w)));
const day = (start: string) => start.slice(0, 10);

/**
 * The cards a card could repeat, numbered for its check (7664a3f: never the weekend's whole list, which would make
 * every check new when any card changed): those on its start day, or at its venue, or sharing a word of its title
 * that is not a common one; at most `max`, nearest first.
 */
export function nearbyTitles(card: IssueHappening, all: readonly IssueHappening[], max = 8): IssueHappening[] {
  const mine = words(card.title);
  const venue = { venue: card.place?.name ?? card.venue };
  return all
    .filter((other) => other.id !== card.id)
    .map((other) => {
      const shared = [...words(other.title)].filter((w) => mine.has(w)).length;
      const sameDay = day(other.start) === day(card.start);
      const sameVenue = venuesAgree(venue, { venue: other.place?.name ?? other.venue });
      return { other, score: shared * 2 + (sameVenue ? 3 : 0) + (sameDay ? 1 : 0), shared, sameDay, sameVenue };
    })
    .filter((n) => (n.sameDay && (n.shared > 0 || n.sameVenue)) || n.shared > 0 || n.sameVenue)
    .sort((a, b) => b.score - a.score || a.other.id.localeCompare(b.other.id))
    .slice(0, max)
    .map((n) => n.other);
}

/**
 * What a card's start, place and description may be held to beyond its sources' texts (run 14, findings 1 and 4):
 * the words its printed picture shows, as the look read them, and the words of a search that found its start.
 */
export function quotableTexts(card: Pick<IssueHappening, "startEvidence">, material: Pick<CardMaterial, "texts" | "pictureText" | "ticketText">): string[] {
  return [...material.texts, ...(material.ticketText ? [material.ticketText] : []), ...(material.pictureText ? [material.pictureText] : []), ...(card.startEvidence?.words ? [card.startEvidence.words] : [])];
}

/**
 * What its own page and its ticket page say (plan 80b1c83): the texts whose start and place win over a curator's. The
 * printed picture's words are theirs when it is their picture (its poster on its own page, run 14's finding 1).
 */
export function ownTexts(material: Pick<CardMaterial, "texts" | "own" | "ticketText" | "pictureText" | "venuePage">, picture: Pick<IssueCandidate, "from" | "source"> | { from: "generated"; source: string } | null = null): string[] {
  const theirs = picture !== null && picture.from === "primary" && !["trailer", "performer", "sponsor"].includes(picture.source);
  return [...(material.own && material.texts[0] ? [material.texts[0]] : []), ...(material.ticketText ? [material.ticketText] : []), ...(theirs && material.pictureText ? [material.pictureText] : []), ...(material.venuePage ? [material.venuePage.text] : [])];
}

/** Where a picture came from, as the check is told it (run 18): a trailer's still is the performer's own image. */
export function pictureOrigin(picture: { from: IssueCandidate["from"] | "generated"; source: string }): string {
  if (picture.from === "generated") return picture.source === "poster" ? "a poster made for the card from its own words" : "a sketch drawn for the card";
  if (picture.source === "trailer") return "a still of its confident trailer, the performer's own video";
  if (picture.source === "performer") return "the performer's own page";
  if (picture.source === "sponsor") return "its sponsor's or venue's site";
  if (picture.source === "search") return "its own page, found by a search";
  if (picture.source === "tickets") return "its ticket page";
  if (picture.from === "primary") return "its own page";
  return `the curator ${picture.source}`;
}

/** The attend question (the manager's ruling on run 38's "Extended Shop Hours"). */
export const ATTEND_QUESTION =
  "attend: is there something to attend at this time beyond the place being open: a performer, a DJ, a class, a tour, a screening, a talk, a contest, trick-or-treating, a meal, a market, a ceremony, a game? Answer wrong only when every word about it, its curators' and its own page's, describes the place being open, a browse or an ongoing sale, with no such thing; quote those words. Any one of them makes it ok. Never judge it by the site's menus.";

/**
 * Words of a programme, any one of which keeps a card (the manager's ruling): what is held there, never the hours.
 * A curator's words or the check's quote holding one, the check's "nothing to attend" is not taken.
 */
export const PROGRAMME = /\b(perform\w*|band|dj|music\w*|concert|show|class(es)?|workshop|lesson|tour|screening|film|movie|talk|lecture|reading|panel|contest|competition|trick[- ]or[- ]treat\w*|meal|brunch|dinner|breakfast|lunch|tasting|market|fair|festival|ceremon\w*|vigil|game|trivia|bingo|karaoke|party|watch party|danc\w*|parade|demo\w*|meet[- ]and[- ]greet\w*|crafts?|activit\w*|reception|opening|celebrat\w*)\b/i;

/** Of its own page, the words after its title this long are its own description: never the site's menus before it. */
const OWN_WINDOW = 400;

/**
 * The check's "nothing to attend", taken (the manager's ruling on run 38's "Extended Shop Hours"): its quote is the
 * material's own words, and no word of a programme is in the quote, in its curators' words, or in its own page's
 * words about it (from its title on; the whole page when its title is not found). Never a thin card's. The quote, or
 * null when it is not taken.
 */
export function nothingToAttend(attend: CheckVerdicts["attend"], material: Pick<CardMaterial, "texts" | "own" | "pictureText">, title: string, thin: boolean): string | null {
  if (attend.ok || !attend.quote || thin) return null;
  const quote = attend.quote;
  if (!saidIn(quote, [...material.texts, ...(material.pictureText ? [material.pictureText] : [])]) || PROGRAMME.test(quote)) return null;
  const curators = material.own ? material.texts.slice(1) : material.texts;
  if (curators.some((t) => PROGRAMME.test(t))) return null;
  if (material.own && material.texts[0]) {
    const page = material.texts[0];
    const at = page.toLowerCase().indexOf(title.toLowerCase());
    if (PROGRAMME.test(at >= 0 ? page.slice(at, at + title.length + OWN_WINDOW) : page)) return null;
  }
  return quote;
}

/** A logo as the picture question says it (the manager's card on run 38's Ottobar logo): an identity, nothing of the happening. */
const LOGO = "a site's or venue's identity, its wordmark or a \"since <year>\" badge, with nothing of this happening: no performer, no poster, no scene";

/** The picture question (run 14, finding 5): wrong only for another happening's picture, a placeholder or a logo alone; a sketch is never judged. */
function pictureQuestion(card: IssueHappening, others: number | null): string {
  const another = (n: number) => (n > 0 ? `give the number of another picture shown that is (1 to ${n}), or null when none is` : "give null: no other picture is shown");
  if (others === null) return "picture: no picture is shown; answer ok, with the reason none was shown.";
  if (card.image?.source === "poster") {
    // Plan 90d8eab: a gig's poster, its title, acts, venue and time set in the issue's type, is never another event's or a placeholder.
    return `picture: picture 0 is a poster made for the card from its own words (its title, its acts, its venue and time), never wrong in itself: never another event's, nor a placeholder. Answer wrong only when another picture shown is this happening's own (its poster, its performers, its place), and ${another(others)}; else ok.`;
  }
  if (card.image?.from === "generated") {
    return `picture: picture 0 is a sketch drawn for the card, never wrong in itself. Answer wrong only when another picture shown is this happening's own (its poster, its performers, its place), and ${another(others)}; else ok.`;
  }
  if (card.image?.source === "trailer" || card.image?.source === "performer") {
    // Run 18: three trailer stills judged and drawn over; run 19: a performer's own page's picture is theirs too.
    return `picture: picture 0 is ${card.image.source === "trailer" ? "a still of its confident trailer, the performer's own video" : "the picture of the performer's own page"}: right unless it shows a different named event, or is a logo alone (${LOGO}). When wrong, say why (another event, another date, a placeholder, or a logo) and ${another(others)}.`;
  }
  return [
    "picture: is picture 0 wrong for this happening? It is wrong only when it shows a different happening (another event, or another date's edition of this one), is a ticketing platform's placeholder, or is a logo alone.",
    `A logo alone is ${LOGO}: wrong, why "logo" (run 38's Ottobar card printed the venue's "since 1997" logo).`,
    "Its venue's, organiser's or performer's own image (a photo of the room, a graphic) is right; so is a poster that leaves details out. Nothing else makes it wrong: not being generic, nor showing something other than the event itself.",
    `When wrong, say why (another event, another date, a placeholder, or a logo) and ${another(others)}.`,
  ].join(" ");
}

/** A nearby card as the check is shown it: title, days, place and address, its people, its main link. */
export function nearbyLine(n: IssueHappening, people: readonly string[] = []): string {
  const address = n.place?.address ?? n.address;
  return `${n.title}: ${n.dayLabel}, ${n.place?.name ?? n.venue ?? "no place"}${address ? ` (${address})` : ""}${people.length ? `; with ${people.join(", ")}` : ""}${n.primaryUrl ? `, ${n.primaryUrl}` : ""}`;
}

/**
 * One card's check. `others` is how many of its other candidates are shown after the printed one, which is picture 0;
 * null when the printed one is not shown (none printed, or its thumbnail failed), and its picture is then not checked.
 */
export function checkPrompt(
  card: IssueHappening,
  material: CardMaterial,
  nearby: readonly IssueHappening[],
  weekend: Weekend,
  others: number | null,
  shownOthers: readonly Pick<IssueCandidate, "from" | "source">[] = [],
  peopleOf: (id: string) => readonly string[] = () => [],
): { system: string; user: string } {
  const place = card.place;
  return {
    system: [
      "You check one card of a weekly guide to Baltimore's happenings against its own sources, and decide each question: ok or wrong. There is no unsure: decide from the sources as given.",
      "place: is the place printed the happening's own, and in Baltimore City? Its own page and its ticket page, when they name its venue, are right over a curator or a listing: quote that venue in ownVenue, and say disagree when the two name different venues. When wrong, quote the venue the sources name, exactly, and say outside when they put it outside Baltimore City. Also say whether the title or the description names the place (the card prints only its street address beside them): named is false only when neither does. A venue that is the company or presenter its title or a listing's title names, given with the company's address, is who presents it, no other place: it never contradicts the place printed.",
      "times: do the sources state the start printed for this weekend? Its own page and its ticket page, when they state the start plainly (the show's start, never the doors'), are right over a curator or a listing: give that start in ownStart with their exact words in ownQuote, and say disagree when the two state different starts. Its own page's plainly stated detail trumps a minimal listing: a curator's time stands only when its own page, its ticket page and its own page's poster are silent. The words picture 0 shows, when it is its own page's or its ticket page's picture (its poster), are that page's own statement: give its show start in ownStart. A \"Show\" or \"Music\" time is the start; a \"Doors\" time is never the start, and a page whose only time is the doors time another states does not disagree. A start that agrees with how its curators list it (the \"Listed\" lines) is right unless a source contradicts it; a page that does not mention the event, or lists other events, does not contradict its listing. The words picture 0 shows, and a search's that found the start, are sources too. A happening that began before Friday and runs through the weekend is right to show its weekend days. A page read after the event that says it has ended, or that lists its other or upcoming dates, does not contradict its listing. A ticket page's \"Selected date\" and \"Selected time\" are its date picker's current choice on a page selling several dates, never a statement of when this listing is: they contradict nothing. When wrong, give the start they state (YYYY-MM-DDTHH:MM) and quote their exact words stating that day and time; or, when they put it only on another date, say it has ended, or say it recurs week after week, say so in `when` and quote those words.",
      "primary: is the main link the happening's own page: its organiser's, venue's or performer's page for it, or, when the links hold none of those, its own page on a ticketing platform (an Eventbrite, Posh, TicketSpice, Resident Advisor or MATO page for this event)? Never a listings site, a venue's general events page, a homepage or a checkout. The main link is link 1 among the links when the card says \"(link 1)\" beside it: it is among them. When wrong, give the number of its own page among the links, or null when none is.",
      pictureQuestion(card, others),
      "description: is every claim in it supported by the sources? It must fit its card; length is checked by code.",
      "duplicate: is it the same happening as one of the nearby cards (the same event on the same day at the same place)? Answer same, with that card's number and what the two share, or distinct, with null. A party or a talk around an event is not that event; two shows at one venue on one night are two. But a doors time and a performance time within an hour of each other, with the same people at the same address, are one happening, whatever its titles. A place that is the company or presenter the other's title names is who presents it, no other place.",
      ATTEND_QUESTION,
    ].join("\n"),
    user: [
      `The weekend: ${weekend.fri} to ${weekend.sun}.`,
      `The card: ${card.title}`,
      // Its days this weekend, never when a run began (run 21: Early Voting, from Thursday, called wrong).
      `  this weekend: ${card.dayLabel} (first ${card.start})`,
      `  place: ${place?.name ?? card.venue ?? "none"}${place?.address ? `, ${place.address}` : card.address ? `, ${card.address}` : ""}; the map lookup: ${place ? (place.inCity === true ? "in Baltimore City" : place.inCity === false ? "outside Baltimore City" : "not looked up") : "not looked up"}`,
      // Its main link numbered when it heads the links (run 53: a page the hunt found, "not among the links").
      `  main link: ${card.primaryUrl ?? "none"}${card.primaryUrl && material.links[0] === card.primaryUrl ? " (link 1)" : ""}`,
      `  description: ${card.blurb}`,
      ...(card.startEvidence ? [`  its start was found by a search, on ${card.startEvidence.url}: "${card.startEvidence.words}"`] : []),
      "",
      "Links found:",
      ...material.links.map((url, i) => `${i + 1}. ${url}`),
      "",
      others === null ? "Pictures: none shown." : `Pictures: picture 0 is the one printed${others > 0 ? `; ${others === 1 ? "1 is another" : `1 to ${others} are others`} found for it` : ""}.`,
      ...(others !== null && card.image ? [`  picture 0: from ${pictureOrigin(card.image)}`, ...shownOthers.slice(0, others).map((c, i) => `  picture ${i + 1}: from ${pictureOrigin(c)}`)] : []),
      "",
      "Nearby cards:",
      // Its address and its people too (plan 47f3dad): the Preservation pair's two titles hid that they were one.
      ...(nearby.length ? nearby.map((n, i) => `${i + 1}. ${nearbyLine(n, peopleOf(n.id))}`) : ["none"]),
      "",
      material.where,
      ...(material.listed ?? []),
      ...(material.organisers ?? []).map((label) => `${label} lists only its own happenings: it is this one's organiser, and its page for this event is the organiser's own page.`),
      ...material.texts.map((t, i) => `Source ${i + 1}${i === 0 && material.own ? " (its own page)" : ""}:\n${t}`),
      ...(material.ticketText ? ["", `Its ticket page:\n${material.ticketText}`] : []),
      // Its venue's homepage, for a weekly night with no page of its own (run 36's Swing Night), told here alone so no other card's check is asked again.
      ...(material.venuePage ? ["", `Its venue's homepage, ${material.venuePage.url}, read for this weekly night, which has no page of its own: what it says of the night is its own page's words for its start and place (a lesson its admission includes is its start, never the bar's or the doors' opening):\n${material.venuePage.text}`] : []),
      ...(material.pictureText ? ["", `Picture 0's words, as read: ${material.pictureText}`] : []),
      ...(material.searched?.length ? ["", `Its description was written with a search, which read: ${material.searched.join(", ")}`] : []),
    ].join("\n"),
  };
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The ways a quote may state a time, 19:30 as "19:30", "7:30 pm", "7:30pm", "7:30 p.m."; 19:00 also "7 pm", "7pm".
 * An afternoon's or evening's minutes also bare, "7:30" not marked am (run 30's Halloween ATP poster, "Show 6:30"),
 * as a morning's "9:30" always was, now not marked pm; never a bare hour ("doors at 7").
 */
export function timeWords(time: string): RegExp {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const twelve = h % 12 === 0 ? 12 : h % 12;
  const half = h < 12 ? "a" : "p";
  const minutes = m === 0 ? `(?::00)?` : `:${String(m).padStart(2, "0")}`;
  const noon = h === 12 && m === 0 ? "|noon" : h === 0 && m === 0 ? "|midnight" : "";
  const bare = h > 12 ? `|\\b${twelve}:${String(m).padStart(2, "0")}\\b(?!\\s*a\\.?\\s*m\\b)` : "";
  const morning = h < 12 ? `(?!\\s*p\\.?\\s*m\\b)` : "";
  return new RegExp(`(?:\\b${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}\\b|\\b${h}:${String(m).padStart(2, "0")}\\b${morning}|\\b${twelve}${minutes}\\s*${half}\\.?\\s*m\\b\\.?${noon}${bare})`, "i");
}

const QUOTED = /["“”]([^"“”]+)["“”]/g;
/** A quote that is only quoted sentences, joined ("“…”; “…”", "“…” and “…”"): those sentences; else null. */
function quotedSentences(q: string): string[] | null {
  const sentences = [...q.matchAll(QUOTED)].map((m) => m[1]!.trim());
  return sentences.length > 0 && /^(?:[\s;,.]|\band\b)*$/.test(q.replace(QUOTED, "")) ? sentences : null;
}

/** Each of the parts in the text, in order. */
function inOrder(parts: readonly string[], t: string): boolean {
  let from = 0;
  for (const part of parts) {
    const i = part === "" ? -1 : t.indexOf(part, from);
    if (i < 0) return false;
    from = i + part.length;
  }
  return true;
}

/**
 * Its quote the text's own words: in it as one; or sentences of it, each in quotation marks, in order (run 31's
 * Meander Art Bar: "“Join us for workshops every Sunday afternoon at Meander Art Bar”; “Class starts at 3pm”"); or
 * sentences of it, or their first words, run together unquoted after a full stop or a semicolon, in order (run 36's:
 * "Join us for workshops every Sunday afternoon at Meander Art Bar, lead by experienced local artists. Note: Class
 * starts at 3pm"); or, a picture's words being its lines joined by " / ", some of its lines in order (run 30's
 * Halloween ATP: "10-30-2026 / Show 6:30" of "10-30-2026 / Doors 6 / Show 6:30").
 */
function quotedIn(q: string, text: string): boolean {
  const t = norm(text);
  if (t.includes(q)) return true;
  const sentences = quotedSentences(q);
  if (sentences) return inOrder(sentences, t);
  const parts = q.split(/(?<=[.!?])\s+|\s*;\s*/).map((part) => part.replace(/[.!?]+$/, ""));
  if (parts.length > 1 && inOrder(parts, t)) return true;
  const lines = t.split(" / ");
  let at = 0;
  for (const part of q.split(" / ")) {
    while (at < lines.length && (part === "" || !lines[at]!.includes(part))) at++;
    if (at++ >= lines.length) return false;
  }
  return true;
}

/** A corrected start is applied only when its quote is the material's own words and states its time. */
export function quotedStart(quote: string | null, start: string | null, texts: readonly string[], weekend: Weekend): boolean {
  if (!quote || !start) return false;
  if (![weekend.fri, weekend.sat, weekend.sun].includes(start.slice(0, 10))) return false;
  const q = norm(quote);
  if (q.length < 6 || !texts.some((t) => quotedIn(q, t))) return false;
  return timeWords(start.slice(11, 16)).test(quote);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * The dates a quote names ("Oct 30", "Saturday, October 31st", "SUN JUNE 21", "10/30"; run 55's Wax Atlas pages, "07 Nov"
 * and "SUN 11.08": a day before its month, and a dotted date after a weekday or with its year, "11.08.2026"), in the
 * weekend's year. A dotted pair alone ("$11.08", "8.30pm") is no date.
 */
export function datesIn(quote: string, year: number): string[] {
  const out: string[] = [];
  const at = (m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null);
  for (const hit of quote.matchAll(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi)) {
    const day = at(MONTHS.indexOf(hit[1]!.slice(0, 3).toLowerCase()) + 1, Number(hit[2]));
    if (day) out.push(day);
  }
  for (const hit of quote.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi)) {
    const day = at(MONTHS.indexOf(hit[2]!.slice(0, 3).toLowerCase()) + 1, Number(hit[1]));
    if (day) out.push(day);
  }
  for (const hit of quote.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g)) {
    const day = at(Number(hit[1]), Number(hit[2]));
    if (day) out.push(day);
  }
  for (const hit of quote.matchAll(/(?:\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|nesday|sday|urday)?\.?,?\s+(\d{1,2})\.(\d{1,2})|\b(\d{1,2})\.(\d{1,2})\.\d{4})\b/gi)) {
    const day = at(Number(hit[1] ?? hit[3]), Number(hit[2] ?? hit[4]));
    if (day) out.push(day);
  }
  return [...new Set(out)];
}

/** Words that say a happening recurs week after week: "every Friday", "each Sunday", "weekly". */
export const WEEKLY = /\b(every|each)\s+(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?s?\b|\bweekly\b/i;

/** A text as its words alone, so a quote is found across a poster's line breaks ("EVERY / THURSDAY / 4:30 - 7PM"). */
const wordsOnly = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

const WEEKDAY = "(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?s?";
/** "every Monday and Friday", "each Tue, Thu & Sat": a weekly quote's days, each of the list. */
const WEEKDAYS = new RegExp(`\\b(?:every|each)\\s+${WEEKDAY}(?:\\s*(?:,|and|&|or)\\s*(?:every\\s+)?${WEEKDAY})*\\b`, "gi");

/**
 * The manager's ruling on run 41's Off the Page: a times verdict "wrong" for a reason other than this weekend owes its
 * quote. Run 41's check answered "recurs weekly" with quote null, the poster quoted only in its reason.
 */
export const quoteOwed = (v: CheckVerdicts): boolean => !v.times.ok && v.times.when !== "this weekend" && v.times.quote === null;

/**
 * A ticket page's date picker, quoted: its current choice on a page selling several dates, never when this listing is
 * (run 53's Toddler + Me: Blackbaud's "Selected date Tuesday October 6 Selected time 10:15 AM", its curators' Sat Nov 7).
 */
export const widgetSelection = (quote: string | null): boolean => quote !== null && /\bselected\s+(?:date|time)\b/i.test(quote);

/** What the check is told when it owes its quote, so it is asked again with what was missing. */
export const quoteAgain = (v: CheckVerdicts): string =>
  `Your answer gave times "wrong", the sources saying "${v.times.when}", with no quote. Answer again, with times.quote the material's own words saying so, quoted exactly.`;

/** The phrases a check's reason quotes (“EVERY THURSDAY”, "OCT 29"), their closing comma or stop aside. */
export function reasonQuotes(reason: string): string[] {
  return [...reason.matchAll(/[“"]([^“”"]{2,200})[”"]/g)].map((m) => m[1]!.trim().replace(/[,.;:]+$/, "")).filter(Boolean);
}

/** Is a quote the material's own words, by its words alone (a poster's line breaks, a page's punctuation aside). */
export const saidIn = (quote: string, texts: readonly string[]): boolean => wordsOnly(quote).trim().length >= 4 && texts.some((t) => wordsOnly(t).includes(wordsOnly(quote)));

/** The weekdays a weekly quote names, "every Thursday", "every Monday and Friday": 0 Sunday to 6 Saturday. */
function weekdaysIn(quote: string): number[] {
  const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return [...quote.matchAll(WEEKDAYS)].flatMap((m) => [...m[0].matchAll(new RegExp(`\\b${WEEKDAY}\\b`, "gi"))].map((d) => names.indexOf(d[0].toLowerCase().slice(0, 3))));
}

/**
 * Why a card is left out by its check (run 14, ruling B; run 15's amendment), when its quote is the material's own
 * words and says so: a date it names, none of them on the weekend, when no curator lists it this weekend (`listed`);
 * that it recurs week after week. Never that it has ended: a page read on Sunday says Saturday's event ended.
 * The manager's ruling on run 38's Off the Page ("EVERY THURSDAY 4:30 - 7PM" on the poster, listed for Friday): a
 * quote from its own page, its poster or its curators' words (`firsthand`, never a search's) that holds it only on
 * other days — a weekly series on weekdays none of which is Friday to Sunday, or a list of dates none of them on the
 * weekend — is "wrong-day", however its curators list it.
 */
export function leftOutBy(when: CheckVerdicts["times"]["when"], quote: string | null, texts: readonly string[], weekend: Weekend, listed: readonly string[], firsthand: readonly string[]): "not-this-weekend" | "standing" | "wrong-day" | null {
  if (when === "this weekend" || when === "ended" || !quote) return null;
  const q = wordsOnly(quote);
  if (q.trim().length < 4) return null;
  const said = (among: readonly string[]) => among.some((t) => wordsOnly(t).includes(q));
  const ours = [weekend.fri, weekend.sat, weekend.sun];
  if (said(firsthand)) {
    const weekdays = weekdaysIn(quote);
    if (when === "recurs weekly" && weekdays.length > 0 && !weekdays.some((d) => d === 5 || d === 6 || d === 0)) return "wrong-day";
    const days = when === "another date" ? datesIn(quote, Number(weekend.fri.slice(0, 4))) : [];
    if (new Set(days).size >= 2 && !days.some((d) => ours.includes(d))) return "wrong-day";
  }
  if (when === "another date" && listed.length > 0) return null;
  if (!said(texts)) return null;
  if (when === "another date") {
    const days = datesIn(quote, Number(weekend.fri.slice(0, 4)));
    return days.length > 0 && !days.some((d) => ours.includes(d)) ? "not-this-weekend" : null;
  }
  return WEEKLY.test(quote) ? "standing" : null;
}

/**
 * Why a card is left out, and on which words: its check's quote; else (run 41's Off the Page, the poster quoted only in
 * the reason) each phrase its reason quotes that its own words say (`firsthand`), the first that leaves it out.
 */
export function leftOutQuoted(times: CheckVerdicts["times"], texts: readonly string[], weekend: Weekend, listed: readonly string[], firsthand: readonly string[]): { why: ReturnType<typeof leftOutBy>; quote: string | null } {
  const tries = times.quote !== null ? [times.quote] : reasonQuotes(times.reason).filter((q) => saidIn(q, firsthand));
  for (const quote of tries) {
    const why = leftOutBy(times.when, quote, texts, weekend, listed, firsthand);
    if (why) return { why, quote };
  }
  return { why: null, quote: times.quote };
}

/** A venue quoted for one more lookup only when it is the material's own words. */
export function quotedVenue(venue: string | null, texts: readonly string[]): boolean {
  if (!venue || venue.length < 3) return false;
  const v = norm(venue);
  return texts.some((t) => norm(t).includes(v));
}

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

const minutesOf = (start: string): number | null => (start.length >= 16 ? Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16)) : null);

/** Its venue as a key, one word-bounded inside the other's ("peabody heights" in "peabody heights brewery"). */
const sameVenue = (a: IssueHappening, b: IssueHappening): boolean =>
  venuesAgree({ venue: a.place?.name ?? a.venue }, { venue: b.place?.name ?? b.venue }) || sameAddress(a, b);

/**
 * Its street addresses, from its listing and its Places result only (run 24's ruling M): each address's first part,
 * a number and a street, normalised ("3304 greenmount ave"); and its whole address line, for naming the other's place.
 */
function addressesOf(h: IssueHappening): { streets: string[]; lines: string[] } {
  const lines = [h.address, h.place?.address].filter((x): x is string => typeof x === "string" && x.trim() !== "").map(normaliseAddress);
  const streets = lines.map((l) => l.split(/\s+(?:baltimore|md)\b/)[0]!.trim()).filter((s) => /^\d+[a-z]?\s+\S+/.test(s));
  return { streets: streets.map((s) => s.replace(/\b(avenue)\b/g, "ave").replace(/\b(street)\b/g, "st").replace(/\b(road)\b/g, "rd")), lines };
}

/** Two cards at one place by their addresses: the same street address, or one's address line naming the other's place. */
export function sameAddress(a: IssueHappening, b: IssueHappening): boolean {
  const [x, y] = [addressesOf(a), addressesOf(b)];
  if (x.streets.some((s) => y.streets.includes(s))) return true;
  const names = (h: IssueHappening) => [venueKey(h.place?.name ?? h.venue)].filter((k) => k.length >= 6);
  return names(b).some((n) => x.lines.some((l) => ` ${l} `.includes(` ${n} `))) || names(a).some((n) => y.lines.some((l) => ` ${l} `.includes(` ${n} `)));
}

/** Its venue, as listed or as placed, the presenter the other's title names (run 30's BROS pair). */
export const presentedBy = (a: IssueHappening, b: IssueHappening): boolean => [a.venue, a.place?.name ?? null].some((v) => presents(v, a.title, b.title));

/**
 * Two cards merged only on evidence (7664a3f; run 15's ruling F): the same day, starts within an hour, and a venue
 * (one key equal to or inside the other, or one's the presenter the other's title names) or a link's host shared
 * that is no curator's (`isCurator`).
 */
export function sharesEvidence(a: IssueHappening, b: IssueHappening, isCurator: (url: string) => boolean = () => false): boolean {
  if (refutes(a, b)) return false;
  if (minutesOf(a.start) === null || minutesOf(b.start) === null) return false;
  if (sameVenue(a, b) || presentedBy(a, b) || presentedBy(b, a)) return true;
  const hosts = (h: IssueHappening) => new Set([h.primaryUrl, h.ticketUrl, ...h.secondary.map((s) => s.url)].filter((u): u is string => typeof u === "string" && !isCurator(u)).map(hostOf).filter((x): x is string => x !== null));
  const hb = hosts(b);
  return [...hosts(a)].some((h) => hb.has(h));
}

/** A claim of two cards being one that their dates refute outright: another day, or starts over an hour apart. */
export function refutes(a: IssueHappening, b: IssueHappening): boolean {
  if (day(a.start) !== day(b.start)) return true;
  const [ma, mb] = [minutesOf(a.start), minutesOf(b.start)];
  return ma !== null && mb !== null && Math.abs(ma - mb) > 60;
}

/**
 * One happening run over days, not a duplicate (the manager's ruling on run 38's Zoo BOO: BmoreArt's Friday and
 * Saturday, the Banner's Saturday): two cards whose first starts fall on different days, at one place, one card's
 * starts holding the other's first start within the hour. `refutes` keeps its job for the same day.
 */
export function runOverDays(a: { start: string; starts: readonly string[] }, b: { start: string; starts: readonly string[] }, samePlace: boolean): boolean {
  if (!samePlace || day(a.start) === day(b.start)) return false;
  const holds = (starts: readonly string[], start: string) => {
    const m = minutesOf(start);
    return m !== null && starts.some((s) => day(s) === day(start) && minutesOf(s) !== null && Math.abs(minutesOf(s)! - m) <= 60);
  };
  return holds(a.starts, b.start) || holds(b.starts, a.start);
}

/** What Review shows (plans 40e2dc3, e47f47f): only what the machine could not resolve, with what it tried. */
export const FLAG_KINDS = ["picture-drawn", "picture-poster", "time-search-only", "times-rank", "place-unchecked", "place-instruction", "merged", "no-own-page", "source-changed", "check-unresolved", "conflict"] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];
export interface CardFlag {
  kind: FlagKind;
  reason: string;
  tried: string[];
}
