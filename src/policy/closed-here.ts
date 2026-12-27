/**
 * Card CS1 (24 December 2026): a site this machine does not open through a profile (`profiles[].sites_closed_here`).
 *
 * The profile's config names registrable domains (`nytimes.com`, its subdomains too, never a look-alike such as `notnytimes.com`). The answer is asked BEFORE anything is
 * woken, paced, counted or opened, wherever this machine would open an address through the profile; a visit that is not made counts as none: no wall, no row, no breaker,
 * nothing in the failing notice, nothing in the profile's hold or the pass's state. The only trace is `policy.closed_here`, an info event at most once an hour for each
 * site and way, with a count and no address.
 */
import { getDomain } from "tldts";

/** The configured domain that covers `url`'s host (the host itself or a subdomain of it), or null. A URL that cannot be read is covered by none. */
export function closedHereDomain(domains: readonly string[] | undefined, url: string): string | null {
  if (!domains || domains.length === 0) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
  return domains.find((domain) => host === domain || host.endsWith(`.${domain}`)) ?? null;
}

/** The registrable domain of an address, for the words (what the owner typed, never more). */
export function siteOfUrl(url: string): string {
  try {
    const host = new URL(url).hostname;
    return getDomain(host) ?? host;
  } catch {
    return "that site";
  }
}

/** The words every refusal that has a node's name uses (the live view says the way out as well). */
export function closedWords(self: string, site: string): string {
  return `${site} is closed on ${self}: this machine's config does not open it through this profile (sites_closed_here)`;
}

/**
 * Where else a site this machine does not read is read, from the other nodes' names (this one left out): "the other machine (mini)" for one, "another machine" for
 * several, null for none. The one function for the front page's note (card NR1) and a tap's page (card CS1).
 */
export function otherMachineWords(others: readonly string[]): string | null {
  return others.length === 0 ? null : others.length === 1 ? `the other machine (${others[0]})` : "another machine";
}

/** What the owner sees on a page. */
export function closedPageWords(self: string, others: readonly string[] = []): string {
  const there = otherMachineWords(others);
  return `This site doesn't let ${self} in. ${there === null ? "Open it directly at the publisher." : `Open it on ${there} when it's on, or directly at the publisher.`}`;
}

/** Card CS1: the page where a living other machine holds the profile: it reads the site now, and the page links to the same story there (card VL1's link). */
export function closedHeldWords(self: string, holder: string): string {
  return `This site doesn't let ${self} in. ${holder} reads it now.`;
}

/** The owner's live view: the way out is named, so that the owner can still try the site himself one day. */
export function closedLiveWords(self: string, site: string): string {
  return `${site} is closed for ${self} in the config (sites_closed_here)`;
}

/** The way a refusal was met, for the event's count. */
export type ClosedWay = "via" | "fetch" | "session" | "live" | "watch" | "lease" | "visit" | "front_page";

/** At most one info event an hour for each site and way, saying how many visits were not made since the last one. */
export class ClosedNotes {
  readonly #seen = new Map<string, { at: number; count: number }>();
  readonly #say: (profile: string, msg: string) => void;
  readonly #now: () => number;
  constructor(say: (profile: string, msg: string) => void, now: () => number = Date.now) {
    this.#say = say;
    this.#now = now;
  }

  note(profile: string, site: string, way: ClosedWay): void {
    const key = `${profile}|${site}|${way}`;
    const at = this.#now();
    const held = this.#seen.get(key);
    if (held && at - held.at < 3_600_000) {
      held.count++;
      return;
    }
    const count = (held?.count ?? 0) + 1;
    this.#seen.set(key, { at, count: 0 });
    this.#say(profile, `${site} was not opened here (${way}): closed on this machine (sites_closed_here); ${count} so far since the last note`);
  }
}
