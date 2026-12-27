/**
 * Card SO1 (24 December 2026): a web seat's site that has signed the owner out is said, once, and not left for QF1's third day.
 *
 * On 24 December the readings of 09:16Z and 09:19Z met chatgpt.com's and claude.ai's sign-in pages: one `seat.read_failed` each, no row, no notice. Here a reading or a turn that ends at
 * a sign-in page is a sighting. A sighting is confirmed by a second one (a reading 15 minutes or more after the first, or a turn and a reading that agree) before anything is said;
 * the second look is itself a reading, at most one a day for a site. A confirmed sign-out has one row under "needs you" and one notice, for all the sites of one round together,
 * not in quiet hours; the next good reading or turn closes it. Nothing here clicks or types anything: it only asks for a reading.
 *
 * Gemini signed out still answers, without "task": it is signed out only where the stored catalog had `task`, the reading finds none and the page showed a sign-in button
 * (`Reading.signInShown`, said by the reading itself). Without that button a missing `task` changes nothing.
 */
import type { Notification } from "../notify/index.ts";
import type { Store } from "../store/index.ts";
import type { Reading, SeatCatalog, SeatSite } from "./catalog.ts";
import { ownZone } from "../config/zone.ts";

/** A second look comes this long after the first sighting, and a reading that agrees with a first reading counts from here. */
export const SECOND_LOOK_MS = 15 * 60_000;
/** One look a day a site is asked for. */
const LOOK_EVERY_MS = 24 * 3_600_000;
/** A notice waits for the sites of its round: until no sighting younger than this is waiting for its second look, or the oldest confirmed one is this old. */
export const ROUND_MS = 30 * 60_000;
/** A notice that could not be sent is tried again after this. */
const SEND_AGAIN_MS = 3_600_000;

export const SITE_NAMES: Readonly<Record<SeatSite, string>> = { "chatgpt.com": "ChatGPT", "gemini.google.com": "Gemini", "claude.ai": "Claude" };
const SITES = Object.keys(SITE_NAMES) as SeatSite[];

export type Sight = "signed_out" | "good";
type Source = "reading" | "turn";

/** The subject a notice is told under (`Store.noteNoticeTold`): one per sign-out of one machine's Chrome. */
export const signedOutSubject = (site: string, node: string, since: number): string => `seat-signed-out:${site}:${node}:${since}`;

interface Episode {
  since: number;
  readings: number[];
  turns: number[];
  confirmedAt: number | null;
  /** Confirmed because this node gave the seat away for the sign-in page: this node speaks for the episode until it closes, whatever the hold does after (it ends in an hour). */
  gaveAway?: boolean;
}

export interface SignedOutDeps {
  node: string;
  store: Pick<Store, "eventsOfType" | "noticesTold" | "noteNoticeTold">;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** The row under "needs you" for a site, or null to take it away. */
  note: (site: SeatSite, row: { since: string; detail: string } | null) => void;
  /** The second look: a reading of the site, through the same path as any other. False where it was turned away (another reading or a make is going): nothing is counted as the day's look. */
  askReading: (site: SeatSite) => boolean | void;
  /** This node has given the site's seat away because of the sign-in page (a `signed_out` hold of the site is in force here and the seat's hold is not usable here): one turn's sighting is enough, and this node speaks. */
  givenAway?: (site: SeatSite) => boolean;
  /** Whether this machine looks and speaks for the site: it holds the seat or the readings job (or holds are not in play). */
  mine: (site: SeatSite) => boolean;
  /** Quiet hours: nothing is sent, and the next look asks again. */
  quiet: () => Promise<boolean>;
  send: (notice: Notification) => Promise<"sent" | "failed" | "suppressed">;
  url: () => string;
  /** The hold's document is written soon after a notice (it carries that it was sent). */
  urgent?: () => void;
  /**
   * Card SO2: whether the notice of a confirmed sign-out is the group's to say. `told`: Chrome's lost sign-ins were said as one thing and this site's own is then marked told;
   * `wait`: they are about to be, or two accounts are out and the next Payments slot has not ended; null: it goes as before.
   */
  groupHolds?: (site: SeatSite, confirmedAt: number, now: number) => "told" | "wait" | null;
  now?: () => number;
}

/**
 * The reading's own verdict on Gemini. `prior`: the stored catalog before this reading (null: none). A reading that reached home with `task` is good; one without it
 * is signed out only with the stored catalog's `task` gone and the sign-in button seen; otherwise nothing is said of it either way.
 */
export function geminiSight(prior: SeatCatalog | null, made: SeatCatalog, reading: Pick<Reading, "signInShown">): Sight | null {
  const task = (catalog: SeatCatalog | null): boolean => catalog?.modes.some((mode) => mode.id === "task") === true;
  if (task(made)) return "good";
  if (task(prior) && reading.signInShown === true) return "signed_out";
  // Without `task` and without the button: a reading that says nothing of whether the account is in.
  return task(prior) ? null : "good";
}

const when = (ms: number): string =>
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: ownZone() }).format(new Date(ms));

const names = (sites: readonly SeatSite[]): string => {
  const list = sites.map((site) => SITE_NAMES[site]);
  return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
};

export class SignedOutWatch {
  readonly #deps: SignedOutDeps;
  readonly #open = new Map<SeatSite, Episode>();
  readonly #askedAt = new Map<SeatSite, number>();
  readonly #failedAt = new Map<string, number>();

  constructor(deps: SignedOutDeps) {
    this.#deps = deps;
    this.#restore();
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  /** What the events say stands open (a restart forgets nothing): the newest of a site's began and over, and its confirmation and look. */
  #restore(): void {
    const { store } = this.#deps;
    const since = new Date(this.#now() - 14 * 24 * 3_600_000).toISOString();
    const own = ` on ${this.#deps.node} `;
    for (const site of SITES) {
      const like = `${site}:%`;
      const began = store.eventsOfType("seat.signed_out", { since, like, limit: 1 }).find((e) => e.msg.includes(own));
      const over = store.eventsOfType("seat.signed_out_over", { since, like, limit: 1 })[0];
      if (!began || (over && over.at >= began.at)) continue;
      const at = Date.parse(began.at);
      const confirmed = store.eventsOfType("seat.signed_out_confirmed", { since: began.at, like, limit: 1 })[0];
      const look = store.eventsOfType("seat.signed_out_second_look", { since, like, limit: 1 })[0];
      // What began it, as the event says: a turn's sighting is not a reading's (one kind within a quarter of an hour confirms nothing).
      const byTurn = began.msg.includes("; a turn ended");
      this.#open.set(site, { since: at, readings: byTurn ? [] : [at], turns: byTurn ? [at] : [], confirmedAt: confirmed ? Date.parse(confirmed.at) : null, ...(confirmed?.msg.includes("the seat was given away for it") ? { gaveAway: true } : {}) });
      if (look) this.#askedAt.set(site, Date.parse(look.at));
      if (confirmed) this.#row(site);
    }
  }

  #row(site: SeatSite): void {
    const episode = this.#open.get(site);
    if (!episode || episode.confirmedAt === null) return this.#deps.note(site, null);
    this.#deps.note(site, {
      since: new Date(episode.since).toISOString(),
      detail: `${SITE_NAMES[site]} is signed out. In Chrome on ${this.#deps.node}, since ${when(episode.since)}. Please sign in there again. Until then, questions to it can't be answered on that machine. This closes by itself once it works again.`,
    });
  }

  /** Whether a site is signed out here, confirmed: QF1 leaves what is the same thing to this. */
  signedOut(site: string): boolean {
    return this.#open.get(site as SeatSite)?.confirmedAt != null;
  }

  /** Card TH1: a confirmed sign-out here, with when it began and when the newest reading or turn said so; null where none is open or it is not confirmed. A time only, nothing of the page. */
  look(site: string): { since: number; lastAt: number } | null {
    const episode = this.#open.get(site as SeatSite);
    if (!episode || episode.confirmedAt === null) return null;
    return { since: episode.since, lastAt: Math.max(episode.since, ...episode.readings, ...episode.turns) };
  }

  /** A reading's or a turn's end, as far as it says whether the account is in. */
  sight(site: SeatSite, kind: Sight, source: Source): void {
    const now = this.#now();
    const episode = this.#open.get(site);
    if (kind === "good") {
      if (!episode) return;
      this.#open.delete(site);
      this.#askedAt.delete(site);
      this.#deps.note(site, null);
      this.#deps.record({ level: "info", type: "seat.signed_out_over", msg: `${site}: signed in again; a good ${source} on ${this.#deps.node}` });
      return;
    }
    if (!episode) {
      this.#open.set(site, { since: now, readings: source === "reading" ? [now] : [], turns: source === "turn" ? [now] : [], confirmedAt: null });
      this.#deps.record({ level: "warn", type: "seat.signed_out", msg: `${site}: signed out on ${this.#deps.node} since ${new Date(now).toISOString()}; a ${source} ended at the sign-in page, not said until a second look agrees` });
      // A turn met it and this node has already given the seat away for it: that is the evidence, no second look.
      if (source === "turn") this.#confirmIfGivenAway(site, now);
      return;
    }
    (source === "reading" ? episode.readings : episode.turns).push(now);
    if (episode.confirmedAt !== null) return;
    if (source === "turn" && this.#confirmIfGivenAway(site, now)) return;
    const spaced = (list: number[]): boolean => list.length > 1 && list.at(-1)! - list[0]! >= SECOND_LOOK_MS;
    if ((episode.readings.length > 0 && episode.turns.length > 0) || spaced(episode.readings) || spaced(episode.turns)) {
      episode.confirmedAt = now;
      this.#deps.record({ level: "warn", type: "seat.signed_out_confirmed", msg: `${site}: signed out on ${this.#deps.node}, confirmed by a second look` });
      this.#row(site);
    }
  }

  /** This node looks and speaks for a site it holds, or one whose seat it gave away for the sign-in page. */
  #mine(site: SeatSite): boolean {
    return this.#deps.mine(site) || this.#deps.givenAway?.(site) === true || this.#open.get(site)?.gaveAway === true;
  }

  /** One turn's sighting is enough where this node has given the seat away for it. */
  #confirmIfGivenAway(site: SeatSite, now: number): boolean {
    const episode = this.#open.get(site);
    if (!episode || episode.confirmedAt !== null || episode.turns.length === 0 || this.#deps.givenAway?.(site) !== true) return false;
    episode.confirmedAt = now;
    episode.gaveAway = true;
    this.#deps.record({ level: "warn", type: "seat.signed_out_confirmed", msg: `${site}: signed out on ${this.#deps.node}, confirmed: a turn met the sign-in page and the seat was given away for it` });
    this.#row(site);
    return true;
  }

  /** From the maintenance tick: second looks, and the round's notice. */
  async tick(): Promise<void> {
    const now = this.#now();
    for (const [site, episode] of this.#open) {
      // The hold that gives the seat away can come a moment after the turn's own sighting.
      if (this.#confirmIfGivenAway(site, now)) continue;
      if (episode.confirmedAt !== null || !this.#mine(site)) continue;
      const last = Math.max(...episode.readings, ...episode.turns);
      const asked = this.#askedAt.get(site);
      if (now - last < SECOND_LOOK_MS || (asked !== undefined && now - asked < LOOK_EVERY_MS)) continue;
      // Turned away (another reading or a make is going): not the day's look, asked again at the next tick.
      if (this.#deps.askReading(site) === false) continue;
      this.#askedAt.set(site, now);
      this.#deps.record({ level: "info", type: "seat.signed_out_second_look", msg: `${site}: a second look at the sign-in, as a reading` });
    }
    await this.#say(now);
  }

  async #say(now: number): Promise<void> {
    const told = this.#deps.store.noticesTold();
    let owed = [...this.#open].filter(([site, e]) => e.confirmedAt !== null && this.#mine(site) && !told.has(signedOutSubject(site, this.#deps.node, e.since)));
    if (this.#deps.groupHolds) {
      const mine: typeof owed = [];
      for (const [site, episode] of owed) {
        const verdict = this.#deps.groupHolds(site, episode.confirmedAt!, now);
        if (verdict === "told") {
          this.#deps.store.noteNoticeTold(signedOutSubject(site, this.#deps.node, episode.since), new Date(now));
          this.#deps.record({ level: "info", type: "seat.signed_out_told", msg: `${site}: the notice that it is signed out on ${this.#deps.node} is the one of Chrome's lost sign-ins, sent already` });
        } else if (verdict === null) mine.push([site, episode]);
      }
      owed = mine;
    }
    if (owed.length === 0) return;
    // The round: sites sighted a moment ago are still waiting for their second look, and go in the same notice.
    const waiting = [...this.#open].some(([, e]) => e.confirmedAt === null && now - e.since < ROUND_MS);
    const oldest = Math.min(...owed.map(([, e]) => e.confirmedAt!));
    if (waiting && now - oldest < ROUND_MS) return;
    const subject = owed.map(([site, e]) => signedOutSubject(site, this.#deps.node, e.since)).join(" ");
    if (now - (this.#failedAt.get(subject) ?? 0) < SEND_AGAIN_MS) return;
    if (await this.#deps.quiet()) return;
    const sites = owed.map(([site]) => site);
    const sent = await this.#deps.send({
      title: `${names(sites)} ${sites.length === 1 ? "is" : "are"} signed out`,
      body: `In Chrome on ${this.#deps.node}. Please sign in there again. Until then, questions to ${sites.length === 1 ? "it" : "them"} can't be answered on that machine.`,
      url: this.#deps.url(),
    });
    if (sent !== "sent") {
      this.#failedAt.set(subject, now);
      return;
    }
    this.#failedAt.delete(subject);
    for (const [site, episode] of owed) {
      this.#deps.store.noteNoticeTold(signedOutSubject(site, this.#deps.node, episode.since), new Date(now));
      this.#deps.record({ level: "info", type: "seat.signed_out_told", msg: `${site}: the notice that it is signed out on ${this.#deps.node} was sent` });
    }
    this.#deps.urgent?.();
  }
}
