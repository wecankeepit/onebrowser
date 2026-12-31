/**
 * When the owner's Chromes are looked at for their accounts, and what follows (chrome-accounts.ts keeps what was seen).
 *
 * A look begins as a Chrome asks for work, about once a day a site and sooner after one that didn't find the owner's account. It takes the site's own line,
 * so it is never beside a question there, and it counts as no turn: nothing is typed or sent. Where no Chrome here can take the site's questions, the
 * site is held as after a sign-in page, for as long as that stands, and the hold ends with the look that finds the account again.
 */
import type { EventLevel } from "../api/status.ts";
import { SEAT_SITES, type SeatSite } from "./catalog.ts";
import { lookAtAccount, LOOK_WITHIN_MS, saidAccounts, type AccountsView, type ChromeAccounts } from "./chrome-accounts.ts";
import type { ChromeName, PageLine } from "./page-line.ts";
import { recipeOf } from "./page-turn.ts";
import { SITE_NAMES } from "./signed-out.ts";
import { SITE_DRIVERS } from "./sites.ts";

/** How often the other computers' heartbeats are read for this. */
export const PEERS_EVERY_MS = 10 * 60_000;
/** How long a hold stands without being renewed; the tick renews it once half of it is over. */
export const HOLD_FOR_MS = 60 * 60_000;

export interface AccountsWatchDeps {
  accounts: ChromeAccounts;
  line: PageLine;
  store: {
    seatSiteHolds(now?: Date): { site: string; kind: string; heldAt: string; until: string | null }[];
    holdSeatSite(site: string, kind: "signed_out", until: Date | null, at?: Date): void;
    clearSeatSiteHold(site: string, kind: "signed_out", at?: Date): boolean;
  };
  /** Whether this computer looks at a site at all: it has web seats, and the site stands under no check or usage limit. */
  looks: (site: SeatSite) => boolean;
  /** Whether anything here asks the AI sites questions: until then no site is opened by itself, only at the owner's press. */
  used?: () => boolean;
  /** The site's own line, until the function given back is called; null where a turn is on the site. */
  takeLane: (site: SeatSite, until: number) => (() => void) | null;
  sawSignIn: (site: SeatSite, sight: "signed_out" | "good") => void;
  /** The row under "needs you" for a Chrome in to another account, or null to take it away. */
  note: (site: SeatSite, row: { since: string; detail: string } | null) => void;
  /** The other computers' heartbeats, by name. */
  peers: () => Promise<ReadonlyMap<string, Record<string, unknown> | null>>;
  node: () => string;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
  hurry?: number;
}

export class AccountsWatch {
  readonly #deps: AccountsWatchDeps;
  #looking: Promise<void> | null = null;
  #peersAt = -Infinity;
  /** The sites whose hold is this watch's own: one a question set at a sign-in page is left to end as it does. */
  readonly #held = new Set<SeatSite>();
  readonly #noted = new Map<SeatSite, string>();

  constructor(deps: AccountsWatchDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** The look that runs, for a test. */
  get looking(): Promise<void> | null {
    return this.#looking;
  }

  /** A Chrome asked for work: a look that is due is offered to it in the same breath. */
  looks(chrome: ChromeName): void {
    const { accounts, line } = this.#deps;
    accounts.heard(chrome);
    // An older extension beside it works one tab at a time, and can't look.
    if (this.#looking || !line.lanes) return;
    const site = accounts.due(chrome.id, this.#deps.looks, this.#deps.used?.() ?? true);
    const leave = site && this.#deps.takeLane(site, this.#now() + LOOK_WITHIN_MS);
    if (!site || !leave) return;
    const driver = SITE_DRIVERS[site];
    this.#looking = lookAtAccount(line, { site, chrome: chrome.id, url: driver.home, page: recipeOf(driver), key: accounts.key(), ...(this.#deps.hurry ? { hurry: this.#deps.hurry } : {}) })
      .then((look) => {
        if (!look) return;
        const against = accounts.saw(chrome.id, site, look);
        if (against === "out") this.#deps.sawSignIn(site, "signed_out");
        else if (against === null && look.is === "in") this.#deps.sawSignIn(site, "good");
        this.settle();
      })
      .catch((error: Error) => this.#deps.record({ level: "warn", type: "seat.account_look", msg: `${site}: the look at its account broke: ${error.name}` }))
      .finally(() => {
        leave();
        this.#looking = null;
      });
  }

  /** The holds and rows as what was seen asks for them. */
  settle(): void {
    const { accounts, store } = this.#deps;
    const now = this.#now();
    // With Chrome closed nothing new is known, and what stands goes on standing.
    if (!this.#deps.line.lanes) return;
    for (const site of SEAT_SITES) {
      const shut = accounts.shut(site);
      const hold = store.seatSiteHolds(new Date(now)).find((h) => h.site === site && h.kind === "signed_out");
      if (shut) {
        if (!hold?.until || Date.parse(hold.until) - now < HOLD_FOR_MS / 2) store.holdSeatSite(site, "signed_out", new Date(now + HOLD_FOR_MS), new Date(now));
        this.#held.add(site);
      } else if (accounts.sure(site) || this.#held.has(site)) {
        // Seen signed in to the owner's own account since the hold began, or this watch's own hold with nothing left behind it.
        if (hold && (this.#held.has(site) || accounts.sure(site, Date.parse(hold.heldAt)))) store.clearSeatSiteHold(site, "signed_out", new Date(now));
        this.#held.delete(site);
      }
      this.#row(site, shut?.why === "other");
    }
  }

  #row(site: SeatSite, other: boolean): void {
    const since = this.#noted.get(site);
    if (other === (since !== undefined)) return;
    if (!other) {
      this.#noted.delete(site);
      return this.#deps.note(site, null);
    }
    const at = new Date(this.#now()).toISOString();
    this.#noted.set(site, at);
    this.#deps.note(site, {
      since: at,
      detail: `Chrome on ${this.#deps.node()} is signed in to a different ${SITE_NAMES[site]} account than before. Until it is back on yours, that Chrome takes no questions to ${SITE_NAMES[site]}. If the new account is yours too, press "This is my account" under "Accounts in Chrome" on the dashboard.`,
    });
  }

  async tick(): Promise<void> {
    if (this.#now() - this.#peersAt >= PEERS_EVERY_MS) await this.#readPeers();
    this.settle();
  }

  async #readPeers(): Promise<void> {
    this.#peersAt = this.#now();
    try {
      const said = [...(await this.#deps.peers())].flatMap(([node, heartbeat]) => {
        const accounts = saidAccounts(heartbeat);
        return accounts ? [[node, accounts] as const] : [];
      });
      this.#deps.accounts.peers(new Map(said));
    } catch {
      // What they said last stands.
    }
  }

  async view(nodes: readonly { node: string; alive: boolean | null }[]): Promise<AccountsView> {
    if (this.#now() - this.#peersAt >= 60_000) await this.#readPeers();
    return this.#deps.accounts.view(nodes);
  }

  /** The owner's press: a look at every site as soon as Chrome next asks. False where no Chrome is there to do it. */
  askNow(): boolean {
    if (!this.#deps.line.lanes) return false;
    this.#deps.accounts.askNow(this.#deps.looks);
    return true;
  }

  choose(n: number, site: SeatSite): boolean {
    const chosen = this.#deps.accounts.choose(n, site);
    if (chosen) this.settle();
    return chosen;
  }
}
