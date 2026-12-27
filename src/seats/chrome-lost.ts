/**
 * Card SO2 (24 December 2026): when Chrome on a machine loses its sign-ins to several accounts at once, that is said once, as one thing.
 *
 * On 24 December the owner's Chrome on the mini lost nearly all its sign-ins between 05:48Z and 09:16Z. The seats saw it at 09:16Z and 09:19Z (SO1: one notice for ChatGPT and Claude),
 * the Payments pages at 10:31Z to 10:40Z (nothing sent; nine rows and, three days on, a line in QF1's notice). Here the sightings of both are one table of hosts, and three accounts out together are
 * one row and one notice, "Chrome on the mini has lost its sign-ins to N accounts at once (names)". Nothing is opened or read for it: it only listens to what the readings, the turns and the page visits
 * already say.
 *
 * The rules (the manager's, 24 December):
 *  - An account is the provider's id; the seats are mapped onto it (chatgpt.com to openai, claude.ai to anthropic, gemini.google.com to google). It is out while any of its hosts is out.
 *  - A host is out from the first sign-out of an unbroken run (that start is its `runStart`) until an `ok` of any page or seat on that host. Only `ok` proves signed in; `not_on_page`, `refused`,
 *    `scan_failed`, `key_on_page`, `not_opened` say nothing either way, and neither starts a run nor ends one.
 *  - A host counts only if it was `ok` before the run began (Fireworks, signed out since 16 December, begins its run days before the others and is not of the group), and only for 48 hours
 *    after its last sighting (a hand-over, or `payments.pages: []`, would else leave it for ever).
 *  - Three accounts whose runs began within 24 hours of each other, at least one of them a plain sign-out (a page that said `signed_out`, or a seat's sign-in page) and not only redirects, are an episode.
 *  - It is said once the group has stopped growing for ten minutes (the pages are read one after another), or half an hour after it began, through the ordinary ways of a notice: not in quiet hours, once
 *    (`notice_told`), tried again after an hour where it could not be sent.
 *  - An account still out when an episode ends does not count towards a new one until its host has been `ok` in between.
 *  - A machine speaks only about its own Chrome, from its own sightings: nothing is taken from another machine. What it holds decides only **who sends**: a machine that holds neither the pages nor
 *    a seat sends nothing of its own, and the episode stands all the same (losing a hold, for a minute or for a hand-over, says nothing about Chrome) until an `ok` or 48 hours. **It is still
 *    carried by QF1's 14:00Z notice** (`failing/index.ts` `#shown()` takes the machine's `item()` whatever it holds, and `markSaid` tells it): that is the one way the owner hears of an episode whose hold
 *    left before the notice went (test Q3).
 *  - 48 hours without a reading of an account that is still out is not an end: nobody knows it is over. The episode is set aside ("not seen for 48 hours", `chrome.signins_lost_over` without a
 *    "since"), its start is not in `#ended`, and it comes back with the same start (no second `chrome.signins_lost`, no second notice, also after a restart) when a reading finds three accounts out
 *    again. Only "fewer than three accounts are out now" ends it for good (tests G1 to G3).
 *  - An open episode is found again after a restart from its own event (`chrome.signins_lost`: its start and its accounts), never worked out again: the start is what the notice is told under. The accounts the
 *    notice named are in `chrome.signins_lost_told`; a site that joins after it is not "told" and has its own notice.
 *  - A run is looked at by host, then grouped by account: an account's old run on one host (the Anthropic Console, out for days) does not hide a new loss on another (claude.ai).
 *  - SO1's notice for a seat of an account that is out waits while two accounts are out, until the next Payments slot has ended here (three hours at the most); where the episode opens it is the group's
 *    notice instead and the seat's own is marked told.
 */
import type { NotWorking } from "../api/status.ts";
import type { Notification } from "../notify/index.ts";
import { allPages, pageProvider, providerName } from "../payments/providers.ts";
import type { Store } from "../store/index.ts";
import type { SeatSite } from "./catalog.ts";
import { ownZone } from "../config/zone.ts";

const MIN = 60_000;
const HOUR = 3_600_000;
/** Accounts whose runs began within this of each other are one episode. */
export const WINDOW_MS = 24 * HOUR;
/** A sighting nobody has renewed for this long no longer counts. */
export const STALE_MS = 48 * HOUR;
/** The group is said when no account has joined for this long, or at the latest this long after it began. */
export const SETTLE_MS = 10 * MIN;
export const ROUND_MS = 30 * MIN;
/** A notice that could not be sent is tried again after this. */
const SEND_AGAIN_MS = HOUR;
/** SO1's notice for an account of a possible group waits at most this long. */
export const WAIT_MS = 3 * HOUR;
/** How far back the events are read to know a host's last good time and the run it is in. */
const REPLAY_MS = 30 * 24 * HOUR;
const MIN_ACCOUNTS = 3;

const SEAT_ACCOUNT: Readonly<Record<SeatSite, string>> = { "chatgpt.com": "openai", "claude.ai": "anthropic", "gemini.google.com": "google" };
const SEAT_NAME: Readonly<Record<SeatSite, string>> = { "chatgpt.com": "ChatGPT", "claude.ai": "Claude", "gemini.google.com": "Gemini" };
/** What a page's label ends in, besides the thing it is (a page "Anthropic Console billing" is "Anthropic Console"). */
const PAGE_WORDS = /\s+(billing|usage|cost|spend|membership|subscription|plan|credits|dashboard)$/i;

const hostOf = (url: string): string => new URL(url).hostname.replace(/^www\./, "");

interface Member {
  id: string;
  host: string;
  account: string;
  stem: string;
  kind: "seat" | "page";
  site?: SeatSite;
}

const PAGE_MEMBERS = new Map<string, Member>(
  allPages().map((page): [string, Member] => [`page:${page.id}`, { id: `page:${page.id}`, host: hostOf(page.url), account: pageProvider(page), stem: page.label.replace(PAGE_WORDS, ""), kind: "page" }]),
);
const SEAT_MEMBERS = new Map<string, Member>(
  (Object.keys(SEAT_ACCOUNT) as SeatSite[]).map((site): [string, Member] => [`seat:${site}`, { id: `seat:${site}`, host: site, account: SEAT_ACCOUNT[site], stem: SEAT_NAME[site], kind: "seat", site }]),
);
const memberOf = (id: string): Member | undefined => PAGE_MEMBERS.get(id) ?? SEAT_MEMBERS.get(id);

interface HostState {
  host: string;
  account: string;
  lastOk: number | null;
  lastOut: number | null;
  runStart: number | null;
  /** Whether the host had been `ok` when the run began. */
  okBefore: boolean;
  plain: boolean;
  /** The members that said out in the run, with the words they are named by. */
  out: Map<string, string>;
  /** The run an ended episode left standing: it does not count again until the host has been `ok`. */
  spent: number | null;
}

interface Episode {
  since: number;
  accounts: Set<string>;
  openedAt: number;
  lastJoinAt: number;
}

/** An account that is out now: each of its hosts' own run (the window is looked at by host), and the words of what is really out. */
interface Cand {
  hosts: { host: string; runStart: number; plain: boolean }[];
  words: string[];
}

export interface ChromeSignInsDeps {
  node: string;
  store: Pick<Store, "eventsOfType" | "noticesTold" | "noteNoticeTold">;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** The one row under "needs you", or null to take it away. */
  note: (row: { since: string; detail: string } | null) => void;
  /** This machine reads the Payments pages (it holds the payments job, or holds are not in play): one of the two things that make it the machine that sends. */
  pagesMine: () => boolean;
  /** This machine holds the seat or the readings of the site: the other. */
  seatMine: (site: SeatSite) => boolean;
  /** When the next Payments slot ends here, or null where this machine has none (a time that is always ahead is not a wait: see `groupHolds`). */
  slotEnd?: (now: number) => number | null;
  quiet: () => Promise<boolean>;
  send: (notice: Notification) => Promise<"sent" | "failed" | "suppressed">;
  url: () => string;
  urgent?: () => void;
  now?: () => number;
}

export const lostSubject = (node: string, since: number): string => `chrome-lost:${node}:${new Date(since).toISOString()}`;

const when = (ms: number): string =>
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: ownZone() }).format(new Date(ms));

/** The accounts an event of this card names (`accounts openai,anthropic`), or null. */
const accountsOf = (msg: string): Set<string> | null => {
  const m = /; accounts ([a-z0-9_,-]+)/.exec(msg);
  return m ? new Set(m[1]!.split(",")) : null;
};

const list = (words: readonly string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

export class ChromeSignIns {
  readonly #deps: ChromeSignInsDeps;
  readonly #hosts = new Map<string, HostState>();
  #episode: Episode | null = null;
  /** The episodes that have been opened and ended before, by their start (read from the events, so that a restart does not open one twice). */
  readonly #opened = new Set<number>();
  readonly #ended = new Set<number>();
  #failedAt = 0;
  #told: number | null = null;
  /** The accounts the notice of the open episode named (null: none has gone). A site that joined later is not among them. */
  #toldAccounts: Set<string> | null = null;
  #ticking = false;

  constructor(deps: ChromeSignInsDeps) {
    this.#deps = deps;
    this.#restore();
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  #host(member: Member): HostState {
    let state = this.#hosts.get(member.host);
    if (!state) {
      state = { host: member.host, account: member.account, lastOk: null, lastOut: null, runStart: null, okBefore: false, plain: false, out: new Map(), spent: null };
      this.#hosts.set(member.host, state);
    }
    return state;
  }

  /** One sighting, in time order. */
  #observe(member: Member, state: "in" | "out" | "redirect", at: number): void {
    const host = this.#host(member);
    if (state === "in") {
      host.lastOk = Math.max(host.lastOk ?? 0, at);
      host.runStart = null;
      host.okBefore = false;
      host.plain = false;
      host.out.clear();
      host.spent = null;
      return;
    }
    if (host.runStart === null) {
      host.runStart = at;
      host.okBefore = host.lastOk !== null;
      host.plain = false;
    }
    host.lastOut = Math.max(host.lastOut ?? 0, at);
    host.out.set(member.id, member.stem);
    if (state === "out") host.plain = true;
  }

  /** A Payments page visit ended with `code` (called by the page reader; only visits this machine made). */
  sawPage(pageId: string, code: string, at: number = this.#now()): void {
    const member = PAGE_MEMBERS.get(`page:${pageId}`);
    if (!member) return;
    if (code === "ok") this.#observe(member, "in", at);
    else if (code === "signed_out") this.#observe(member, "out", at);
    else if (code === "redirected") this.#observe(member, "redirect", at);
  }

  /** A seat's reading or turn ended as far as it says whether the account is in (SO1's sight). */
  sawSeat(site: SeatSite, sight: "signed_out" | "good", at: number = this.#now()): void {
    const member = SEAT_MEMBERS.get(`seat:${site}`);
    if (!member) return;
    this.#observe(member, sight === "good" ? "in" : "out", at);
  }

  /** What this machine's own events say: the order of the sightings is the order of the events. */
  #restore(): void {
    const { store } = this.#deps;
    const now = this.#now();
    const since = new Date(now - REPLAY_MS).toISOString();
    const rows: { at: number; id: string; state: "in" | "out" | "redirect" }[] = [];
    for (const event of store.eventsOfType("payments.page", { since, limit: 20_000 })) {
      const m = /^([a-z0-9]+:[a-z0-9-]+): ([a-z_]+)/.exec(event.msg);
      if (!m || !PAGE_MEMBERS.has(`page:${m[1]}`)) continue;
      const state = m[2] === "ok" ? "in" : m[2] === "signed_out" ? "out" : m[2] === "redirected" ? "redirect" : null;
      if (state) rows.push({ at: Date.parse(event.at), id: `page:${m[1]}`, state });
    }
    const site = (msg: string): SeatSite | null => (Object.keys(SEAT_ACCOUNT) as SeatSite[]).find((s) => msg.startsWith(`${s}:`) || msg.startsWith(`${s} `)) ?? null;
    const seat = (type: string, state: "in" | "out", only?: (msg: string) => boolean): void => {
      for (const event of store.eventsOfType(type, { since, limit: 20_000 })) {
        const s = site(event.msg);
        if (s && (!only || only(event.msg))) rows.push({ at: Date.parse(event.at), id: `seat:${s}`, state });
      }
    };
    seat("seat.read", "in");
    seat("seat.completed", "in");
    seat("seat.signed_out_over", "in");
    seat("seat.signed_out", "out");
    seat("seat.read_failed", "out", (msg) => msg.includes("(sign-in)"));
    rows.sort((a, b) => a.at - b.at);
    for (const row of rows) {
      const member = memberOf(row.id);
      if (member) this.#observe(member, row.state, row.at);
    }
    const lost = store.eventsOfType("chrome.signins_lost", { since, limit: 200 });
    for (const event of lost) {
      const at = /since (\S+Z)/.exec(event.msg)?.[1];
      if (at) this.#opened.add(Date.parse(at));
    }
    // Card SO2 (second reading): an episode that only went stale ("not seen for 48 hours": nobody knows it is over) is not ended: it is set aside, and comes back with its own start.
    const stale = new Set<number>();
    for (const event of store.eventsOfType("chrome.signins_lost_over", { since, limit: 200 })) {
      const set = /set aside; it began (\S+Z)/.exec(event.msg)?.[1];
      if (set) {
        stale.add(Date.parse(set));
        continue;
      }
      const at = /since (\S+Z)/.exec(event.msg)?.[1];
      if (at) this.#ended.add(Date.parse(at));
      for (const m of event.msg.matchAll(/spent ([^\s=]+)=(\S+Z)/g)) {
        const host = this.#hosts.get(m[1]!);
        if (host && host.runStart === Date.parse(m[2]!)) host.spent = host.runStart;
      }
    }
    // The newest episode that was opened and not ended is the open one, as its own event says (newest first): its start and its accounts are not worked out again.
    for (const event of lost) {
      const at = /since (\S+Z)/.exec(event.msg)?.[1];
      const accounts = accountsOf(event.msg);
      if (!at || accounts === null || this.#ended.has(Date.parse(at)) || stale.has(Date.parse(at))) continue;
      const since0 = Date.parse(at);
      const opened = Date.parse(event.at);
      this.#episode = { since: since0, accounts, openedAt: opened, lastJoinAt: opened };
      this.#restoreTold(since0);
      break;
    }
  }

  /** The notice of an episode (by its start), as its own event says: when it went and which accounts it named. */
  #restoreTold(since0: number): void {
    const at = new Date(since0).toISOString();
    for (const told of this.#deps.store.eventsOfType("chrome.signins_lost_told", { since: new Date(this.#now() - REPLAY_MS).toISOString(), limit: 200 })) {
      if (told.msg.includes(`since ${at}`) && accountsOf(told.msg)) {
        this.#toldAccounts = accountsOf(told.msg);
        this.#told = Date.parse(told.at);
        return;
      }
    }
  }

  /** Whether this machine is one that sends: it holds the pages or a seat. Never a reason for an account to be out or not. */
  #sends(): boolean {
    return this.#deps.pagesMine() || (Object.keys(SEAT_ACCOUNT) as SeatSite[]).some((site) => this.#deps.seatMine(site));
  }

  /** The accounts out now that count: out, good before the run, fresh, and not left over from an ended episode. Whether this machine holds anything is not asked: it decides who sends, not who is out. */
  #candidates(now: number, withStale = false): Map<string, Cand> {
    const out = new Map<string, Cand>();
    for (const host of this.#hosts.values()) {
      if (host.runStart === null || host.lastOut === null || (host.lastOk !== null && host.lastOk >= host.lastOut)) continue;
      if (!host.okBefore || (!withStale && now - host.lastOut > STALE_MS) || host.spent === host.runStart) continue;
      const entry = out.get(host.account) ?? { hosts: [], words: [] };
      for (const word of host.out.values()) if (!entry.words.includes(word)) entry.words.push(word);
      entry.hosts.push({ host: host.host, runStart: host.runStart, plain: host.plain });
      out.set(host.account, entry);
    }
    return out;
  }

  /**
   * The best set of accounts that has a host run began within a day of the newest of them (by host, then by account): its accounts, its start (the earliest of the runs it counts) and whether
   * one of those runs is a plain sign-out. Largest first, the latest on a tie.
   */
  #window(cands: Map<string, Cand>): { accounts: string[]; since: number; plain: boolean } | null {
    let best: { accounts: string[]; since: number; plain: boolean } | null = null;
    for (const [, anchorCand] of cands) {
      for (const anchor of anchorCand.hosts) {
        const accounts: string[] = [];
        let since = anchor.runStart;
        let plain = false;
        for (const [account, cand] of cands) {
          const within = cand.hosts.filter((h) => h.runStart <= anchor.runStart && anchor.runStart - h.runStart <= WINDOW_MS);
          if (within.length === 0) continue;
          accounts.push(account);
          for (const h of within) {
            since = Math.min(since, h.runStart);
            plain ||= h.plain;
          }
        }
        if (best === null || accounts.length > best.accounts.length || (accounts.length === best.accounts.length && anchor.runStart >= best.since)) best = { accounts, since, plain };
      }
    }
    return best;
  }

  /** The words of an account: what is really out in it. */
  #words(cands: Map<string, Cand>, accounts: Iterable<string>): string {
    return list([...accounts].map((account) => cands.get(account)?.words.join(" + ") ?? providerName(account)));
  }

  async tick(): Promise<void> {
    // One tick at a time: a tick that waits for quiet or for a send is not overtaken by the next minute's.
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      await this.#tick();
    } finally {
      this.#ticking = false;
    }
  }

  async #tick(): Promise<void> {
    const now = this.#now();
    const cands = this.#candidates(now);
    const episode = this.#episode;
    if (episode) {
      // Accounts stay in it while they stay out, and those with a host run that began within a day after its start join.
      const joins = (account: string): boolean => cands.get(account)!.hosts.some((h) => h.runStart >= episode.since && h.runStart - episode.since <= WINDOW_MS);
      const members = new Set([...cands.keys()].filter((account) => episode.accounts.has(account) || joins(account)));
      if (members.size < MIN_ACCOUNTS) {
        // Card SO2 (second reading): what is out by its last sighting only, none seen for 48 hours, is not known to be over: the episode is set aside, not ended.
        const all = this.#candidates(now, true);
        const heldBy = (account: string): boolean => all.get(account)!.hosts.some((h) => h.runStart >= episode.since && h.runStart - episode.since <= WINDOW_MS);
        const still = [...all.keys()].filter((account) => episode.accounts.has(account) || heldBy(account));
        if (still.length >= MIN_ACCOUNTS) return this.#setAside(episode);
        return this.#end(episode, cands);
      }
      for (const account of members) if (!episode.accounts.has(account)) episode.lastJoinAt = now;
      episode.accounts = members;
    } else {
      const group = this.#window(cands);
      if (group && group.accounts.length >= MIN_ACCOUNTS && group.plain) {
        // An episode that was opened and ended before (a restart finds it again in the sightings) is not opened a second time.
        if (this.#ended.has(group.since)) return;
        this.#episode = { since: group.since, accounts: new Set(group.accounts), openedAt: now, lastJoinAt: now };
        // An episode that was set aside as stale comes back with its own start (and its notice, if it went, is not sent again: the subject is the start).
        if (this.#opened.has(group.since)) this.#restoreTold(group.since);
        if (!this.#opened.has(group.since)) {
          this.#opened.add(group.since);
          this.#deps.record({ level: "warn", type: "chrome.signins_lost", msg: `Chrome on ${this.#deps.node} has lost its sign-ins to ${group.accounts.length} accounts at once since ${new Date(group.since).toISOString()} (${this.#words(cands, group.accounts)}); accounts ${[...group.accounts].sort().join(",")}; said once as one thing` });
        }
      }
    }
    const open = this.#episode;
    if (!open) return this.#deps.note(null);
    this.#row(open, cands);
    await this.#say(open, cands, now);
  }

  /** Nothing has been seen of it for 48 hours: it is not said to be over, and its start stays free, so that a reading that finds the accounts still out brings it back. */
  #setAside(episode: Episode): void {
    this.#episode = null;
    this.#told = null;
    this.#toldAccounts = null;
    this.#deps.note(null);
    this.#deps.record({ level: "info", type: "chrome.signins_lost_over", msg: `Chrome on ${this.#deps.node}: not seen for 48 hours; the episode is set aside; it began ${new Date(episode.since).toISOString()} and comes back if a reading finds the accounts still out` });
  }

  #end(episode: Episode, cands: Map<string, Cand>): void {
    // What is still out stays out of the next episode until it has been `ok`.
    const spent: string[] = [];
    for (const host of this.#hosts.values()) {
      if (host.runStart !== null && host.lastOut !== null && (host.lastOk === null || host.lastOk < host.lastOut) && cands.get(host.account)?.hosts.some((h) => h.host === host.host && h.runStart === host.runStart)) {
        host.spent = host.runStart;
        spent.push(`spent ${host.host}=${new Date(host.runStart).toISOString()}`);
      }
    }
    this.#episode = null;
    this.#ended.add(episode.since);
    this.#told = null;
    this.#toldAccounts = null;
    this.#deps.note(null);
    this.#deps.record({ level: "info", type: "chrome.signins_lost_over", msg: `Chrome on ${this.#deps.node}: fewer than three accounts are out now; the episode since ${new Date(episode.since).toISOString()} is over${spent.length ? `; ${spent.join(" ")}` : ""}` });
  }

  #row(episode: Episode, cands: Map<string, Cand>): void {
    this.#deps.note({
      since: new Date(episode.since).toISOString(),
      detail: `Chrome on ${this.#deps.node} has lost its sign-ins to ${episode.accounts.size} accounts at once (${this.#words(cands, episode.accounts)}), since ${when(episode.since)}. Please sign in there again. This closes by itself when fewer than three are out.`,
    });
  }

  #subject(episode: Episode): string {
    return lostSubject(this.#deps.node, episode.since);
  }

  async #say(episode: Episode, cands: Map<string, Cand>, now: number): Promise<void> {
    const subject = this.#subject(episode);
    if (this.#deps.store.noticesTold().has(subject)) return;
    // Who sends: the machine that holds the pages or a seat. Without it nothing is sent and the episode stands.
    if (!this.#sends()) return;
    // The pages are read one after another: it waits for the group to stop growing.
    if (now - episode.lastJoinAt < SETTLE_MS && now - episode.openedAt < ROUND_MS) return;
    if (now - this.#failedAt < SEND_AGAIN_MS) return;
    if (await this.#deps.quiet()) return;
    const sent = await this.#deps.send({
      title: `Chrome on ${this.#deps.node} has lost its sign-ins to ${episode.accounts.size} accounts at once`,
      body: `${this.#words(cands, episode.accounts)}. Signing in again there fixes it.`,
      url: this.#deps.url(),
    });
    if (sent !== "sent") {
      this.#failedAt = now;
      return;
    }
    this.#failedAt = 0;
    this.#deps.store.noteNoticeTold(subject, new Date(now));
    this.#told = now;
    this.#toldAccounts = new Set(episode.accounts);
    this.#deps.record({ level: "info", type: "chrome.signins_lost_told", msg: `the notice that Chrome on ${this.#deps.node} has lost its sign-ins to ${episode.accounts.size} accounts at once was sent; since ${new Date(episode.since).toISOString()}; accounts ${[...episode.accounts].sort().join(",")}` });
    this.#deps.urgent?.();
  }

  /**
   * SO1's question for a confirmed seat sign-out that is owed a notice. `told`: the group's notice has gone and named the seat's account (the seat's own is marked told). `wait`: the episode includes the
   * account and its notice has not gone yet; or two accounts are out and the next Payments slot here ends within three hours of the seat's confirmation (and has not ended). Null: the seat's notice goes
   * as before: no episode, or an account that joined after the notice and was not in it, or a slot that is not within three hours (a slot that is always ahead, tomorrow's too, is no reason to wait).
   */
  groupHolds(site: SeatSite, confirmedAt: number, now: number = this.#now()): "told" | "wait" | null {
    const account = SEAT_ACCOUNT[site];
    const episode = this.#episode;
    if (episode?.accounts.has(account)) {
      const told = this.#deps.store.noticesTold().get(this.#subject(episode));
      if (told === undefined) return "wait";
      // "Told" needs that the notice named the account and that the seat's own run began before it went: a site that was `ok` after the notice and is out again is a new loss nobody has heard of.
      const run = this.#hosts.get(site)?.runStart ?? null;
      return this.#toldAccounts?.has(account) && run !== null && run <= (this.#told ?? told) ? "told" : null;
    }
    const cands = this.#candidates(now);
    const group = this.#window(cands);
    if (!cands.has(account) || !group || !group.accounts.includes(account) || group.accounts.length < MIN_ACCOUNTS - 1) return null;
    const slot = this.#deps.slotEnd?.(now) ?? null;
    if (slot === null || now >= slot || slot - confirmedAt > WAIT_MS || now - confirmedAt >= WAIT_MS) return null;
    return "wait";
  }

  /** Whether the episode stands for a thing of QF1's list: a seat, a seat's reading list or a Payments page of an account that is out in it. */
  covers(kind: string, name: string): boolean {
    const episode = this.#episode;
    if (!episode) return false;
    if (kind === "seat" || kind === "seat-reading") return episode.accounts.has(SEAT_ACCOUNT[name as SeatSite] ?? "");
    if (kind === "account-page") return PAGE_MEMBERS.has(`page:${name}`) && episode.accounts.has(PAGE_MEMBERS.get(`page:${name}`)!.account) && this.#outNow(`page:${name}`);
    return false;
  }

  #outNow(id: string): boolean {
    const member = memberOf(id)!;
    const host = this.#hosts.get(member.host);
    return !!host && host.out.has(id) && host.lastOut !== null && (host.lastOk === null || host.lastOk < host.lastOut);
  }

  /** QF1's one line while an episode stands. */
  item(): NotWorking | null {
    const episode = this.#episode;
    if (!episode) return null;
    const cands = this.#candidates(this.#now());
    const told = this.#deps.store.noticesTold().get(this.#subject(episode));
    return {
      kind: "chrome",
      name: this.#deps.node,
      label: `Chrome on ${this.#deps.node}`,
      good_at: null,
      first_at: new Date(episode.since).toISOString(),
      began_at: new Date(episode.since).toISOString(),
      said_at: told === undefined ? null : new Date(told).toISOString(),
      why: `${episode.accounts.size} accounts (${this.#words(cands, episode.accounts)})`,
      unconfirmed: false,
      challenge: null,
    };
  }

  /** QF1's notice carried the line: it is told, and the group's own notice is not sent after it. */
  markSaid(now: number = this.#now()): void {
    const episode = this.#episode;
    if (!episode || this.#deps.store.noticesTold().has(this.#subject(episode))) return;
    this.#deps.store.noteNoticeTold(this.#subject(episode), new Date(now));
    this.#told = now;
    this.#toldAccounts = new Set(episode.accounts);
    this.#deps.record({ level: "info", type: "chrome.signins_lost_told", msg: `the failing notice carried the line that Chrome on ${this.#deps.node} has lost its sign-ins to ${episode.accounts.size} accounts at once; since ${new Date(episode.since).toISOString()}; accounts ${[...episode.accounts].sort().join(",")}` });
  }

  get open(): boolean {
    return this.#episode !== null;
  }

  /** For the tests: the accounts of the standing episode. */
  get accounts(): readonly string[] {
    return [...(this.#episode?.accounts ?? [])];
  }

  get toldAt(): number | null {
    return this.#told;
  }
}
