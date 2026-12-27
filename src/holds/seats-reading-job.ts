/**
 * Card P4 (contract multi-node §14.4): the daily seats reading as the run-once job `job-seats-reading`, run by its holder and only for the
 * sites whose seat identity that node also holds. It wraps the reader where main passes it on: the slot's `due` is narrowed, and nothing in
 * `src/seats` changes. On the mini with neither the job nor a `seat-*` identity named, `due` answers as before.
 * Card V5: every automatic start asks too, not only the slot's: each site is asked again just before it is read (a turn's two missed
 * selections start a reading of their own). A reading asked for by hand is not asked.
 */
import type { ResolvedConfig } from "../config/load.ts";
import { SEAT_SITES, type SeatSite } from "../seats/catalog.ts";
import type { SeatReader } from "../seats/read.ts";
import type { Holds } from "./manager.ts";
import { jobIdentity, type JobGate } from "./jobs.ts";
import { doesUnshared } from "./mini.ts";

export const SEATS_READING_JOB = "seats-reading";
/** Card BT1: how long the daily reading waits, at most, for the state the last holder left where it can't be read. */
export const SEATS_READING_UNREAD_MS = 3_600_000;
export const SEAT_IDENTITY: Readonly<Record<SeatSite, string>> = { "chatgpt.com": "seat-chatgpt", "gemini.google.com": "seat-gemini", "claude.ai": "seat-claude" };

export interface SeatsReadingDeps {
  node: string;
  config: () => ResolvedConfig;
  gate: JobGate;
  holds: () => (Pick<Holds, "usable"> & Partial<Pick<Holds, "handingOver">>) | null | undefined;
  /** Card SR1: when the reading was made that this node's catalog of a site shows (`shownByCatalog`), or null where it has none. Unset: another node's reading always counts. */
  catalogReadAt?: (site: SeatSite) => string | null;
  /** Card CT1: a turn here found the page otherwise than the catalog taken from another node says: then no reading made elsewhere counts. */
  pageDiffers?: (site: SeatSite) => boolean;
  now?: () => number;
}

export const SEATS_READING_ELSEWHERE = "another machine reads this site now";

/** The newest reading a stored catalog tells of: this node's own (the row's time), or the other node's that it has taken over. */
export function shownByCatalog(stored: { readAt: string; taken?: { readAt: string } | null } | null): string | null {
  if (!stored) return null;
  const taken = stored.taken?.readAt;
  return taken !== undefined && Date.parse(taken) > Date.parse(stored.readAt) ? taken : stored.readAt;
}

export class SeatsReadingGate {
  readonly #deps: SeatsReadingDeps;
  /** When each site's reading was last started here while the job was held, ISO. Exported; it never narrows this node's own slot. */
  readonly #started = new Map<SeatSite, string>();
  /** When each site was last read by the job's state, on an earlier holder (or this node before a restart). */
  readonly #elsewhere = new Map<SeatSite, string>();
  /** Card V5: the readings running now were not asked for by hand, so each site is asked before it is read. */
  #automatic = false;

  constructor(deps: SeatsReadingDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** Card V5: why a site's automatic reading, or its test turn, is not this node's now (the words the reading says); null when it is. One place, so the test turn and the reading say the same. */
  blockWhy(site: SeatSite): string | null {
    return this.allows(site) ? null : SEATS_READING_ELSEWHERE;
  }

  allows(site: SeatSite): boolean {
    const holds = this.#deps.config().holds;
    const governs = (identity: string) => holds.enabled && holds.identities.includes(identity);
    const job = governs(jobIdentity(SEATS_READING_JOB));
    // Card V4: not named on a node other than the mini, the job is the mini's, and its gate says so there too.
    if ((job && !this.#deps.holds()) || this.#deps.gate(SEATS_READING_JOB) !== null) return false;
    // While a hand-back of the job or the seat waits for what is under way, nothing new starts here (card R1j).
    const leaving = (identity: string) => this.#deps.holds()?.handingOver?.(identity) === true;
    if (job && leaving(jobIdentity(SEATS_READING_JOB))) return false;
    if (governs(SEAT_IDENTITY[site])) return !leaving(SEAT_IDENTITY[site]) && (this.#deps.holds()?.usable(SEAT_IDENTITY[site]) ?? false);
    // No identity for the site (card V4: whether the job is named or not): only the mini, whose sign-ins these are, is taken to hold it.
    return doesUnshared({ node: this.#deps.node, only_computer: this.#deps.config().only_computer });
  }

  /** Each site's latest reading as far as this gate knows, for the job's state. */
  marks(): ReadonlyMap<SeatSite, string> {
    const out = new Map(this.#elsewhere);
    for (const [site, at] of this.#started) if (at > (out.get(site) ?? "")) out.set(site, at);
    return out;
  }

  /** A reading the job's state tells of; forward only. */
  mark(site: SeatSite, at: string): boolean {
    if ((this.#elsewhere.get(site) ?? "") >= at) return false;
    this.#elsewhere.set(site, at);
    return true;
  }

  /**
   * Whether the job's state says this slot's reading was made: younger than the days a reading stands, less half a day. Card SR1: it does not count where
   * that reading never reached the catalog here (refused as of another plan, or worse, or not carried), seen by the catalog showing nothing younger than two such
   * periods: this node then reads for itself. Where there is no catalog it counts: a site's first reading on a machine is the owner's to ask for.
   */
  #readAlready(site: SeatSite, at: Date): boolean {
    if (this.#deps.pageDiffers?.(site)) return false;
    const mark = this.#elsewhere.get(site);
    const days = this.#deps.config().seats?.read_every_days ?? 1;
    if (mark === undefined || at.getTime() - Date.parse(mark) >= (days * 24 - 12) * 3_600_000) return false;
    if (!this.#deps.catalogReadAt) return true;
    const here = this.#deps.catalogReadAt(site);
    return here === null || at.getTime() - Date.parse(here) <= 2 * days * 86_400_000;
  }

  wrap(reader: Pick<SeatReader, "due" | "start"> & Partial<Pick<SeatReader, "read">>): void {
    const due = reader.due.bind(reader);
    const start = reader.start.bind(reader);
    reader.due = (at) => due(at).filter((site) => this.allows(site) && !this.#readAlready(site, at));
    const read = reader.read?.bind(reader);
    const started = (site: SeatSite) => void this.#started.set(site, new Date(this.#now()).toISOString());
    if (read) {
      // Card V5: asked here, site by site, so a job or a seat lost while an earlier site was read stops the later ones; a site not read is not marked.
      reader.read = (site) => {
        if (this.#automatic && !this.allows(site)) return Promise.resolve({ site, ok: false as const, why: SEATS_READING_ELSEWHERE });
        started(site);
        return read(site);
      };
    }
    reader.start = (sites = SEAT_SITES, byHand = false) => {
      if (!byHand && sites.length > 0 && !sites.some((site) => this.allows(site))) return { refused: "elsewhere" };
      // Set before the start: the first site is read inside it.
      const was = this.#automatic;
      this.#automatic = !byHand;
      const begun = start(sites, byHand);
      if (!("started" in begun)) this.#automatic = was;
      else if (!read) sites.forEach(started);
      return begun;
    };
  }
}
