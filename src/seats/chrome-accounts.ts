/**
 * Which accounts each of the owner's Chromes on this computer is signed in to (contract proposals/chrome-accounts.md).
 *
 * A computer gives an AI site's seat away once a question has met the sign-in page there. That is late, and it says nothing of a Chrome signed in to another
 * account. Here onebrowser's extension looks: before a turn of the code types anything, and about once a day in a tab of its own, which types nothing,
 * clicks nothing and is closed again. No AI model has a part in it.
 *
 * What the page shows of the account (its address, or only a name) is made into a mark inside the page (extension/page.js, `who`), with a key made from the
 * owner's own bloomwinnow id. So the same account has the same mark on each computer, and no address or name reaches this program, a file, a log or the
 * heartbeat. The first account read is taken for the owner's own; on the page they can say that another is.
 *
 * A Chrome that is signed out, or in to another account, takes no question for the site; where every Chrome here is, the site is held as after a sign-in
 * page (`seat_site_holds`, signed_out), so that another computer has it. What can't be read changes nothing.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { SEAT_SITES, type SeatSite } from "./catalog.ts";
import type { ChromeName, PageLine, PageOrder, PageRecipe, PageSaid } from "./page-line.ts";
import { SITE_NAMES } from "./signed-out.ts";

export const ACCOUNTS_FIELD = "accounts";
/** A look that found the owner's account is good for a day. */
export const LOOK_EVERY_MS = 24 * 3_600_000;
/** After any other, sooner: this long, then three times as long each time, up to a day. */
export const LOOK_AGAIN_MS = 20 * 60_000;
/** A mark made from a name only counts as another account once two looks this far apart have read it: the controls it is read from are guesses on some sites. */
export const APART_MS = 5 * 60_000;
/** A Chrome not heard of for this long is forgotten. */
const FORGET_MS = 30 * 24 * 3_600_000;
/** One look: from the tab's opening to its end. */
export const LOOK_WITHIN_MS = 40_000;
const ORDER_MS = 15_000;
const TAKE_MS = 5_000;
const CLOSE_MS = 10_000;
const EVERY_MS = 1_000;
/** Looks in a row that say the same before it is believed: a page shows its sign-in button for a moment while it loads. */
const STILL = 4;
/** With the prompt box there and no account to be read, this many. */
const STILL_UNREAD = 8;

export type Is = "in" | "out" | "unread";
/** What one look at a site said. */
export interface Look {
  is: Is;
  mark?: string;
  by?: "address" | "name";
}
export interface Seen extends Look {
  at: string;
  /** Looks in a row that didn't find the owner's account. */
  misses: number;
  /** Since when every look has read this one account, which isn't the owner's; absent where the last one read the owner's, or none. */
  since?: string;
}
export interface Own {
  mark: string;
  by: "address" | "name";
  how: "seen" | "chosen";
  at: string;
}
type Sites = Partial<Record<SeatSite, Seen>>;
interface KeptChrome {
  id: string;
  first: string;
  seen: string;
  version: string;
  sites: Sites;
}
interface Kept {
  key: string | null;
  chromes: KeptChrome[];
  own: Partial<Record<SeatSite, Own>>;
}
export interface SaidChrome {
  n: number;
  version: string;
  seen: string;
  sites: Partial<Record<SeatSite, Look & { at: string }>>;
}
export interface SaidAccounts {
  chromes: SaidChrome[];
  own: Partial<Record<SeatSite, Own>>;
}

const MARK = /^[ul]:[0-9a-f]{12}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is string => typeof v === "string" && v.length <= 30 && Number.isFinite(Date.parse(v));
const bySite = <T>(from: unknown, read: (value: unknown) => T | null): Partial<Record<SeatSite, T>> => {
  const out: Partial<Record<SeatSite, T>> = {};
  if (isObject(from))
    for (const site of SEAT_SITES) {
      const value = read(from[site]);
      if (value !== null) out[site] = value;
    }
  return out;
};
const account = (v: Record<string, unknown>): { mark: string; by: "address" | "name" } | null =>
  typeof v["mark"] === "string" && MARK.test(v["mark"]) && (v["by"] === "address" || v["by"] === "name") ? { mark: v["mark"], by: v["by"] } : null;
const readOwn = (v: unknown): Own | null => {
  const who = isObject(v) ? account(v) : null;
  return who && isObject(v) && isTime(v["at"]) ? { ...who, how: v["how"] === "chosen" ? "chosen" : "seen", at: v["at"] } : null;
};
const readLook = (v: unknown): (Look & { at: string }) | null => {
  if (!isObject(v) || !isTime(v["at"]) || (v["is"] !== "in" && v["is"] !== "out" && v["is"] !== "unread")) return null;
  return { is: v["is"], at: v["at"], ...(v["is"] === "in" ? account(v) : null) };
};

/** Another computer's `accounts`, read field by field; null where it has none (an older version, or no Chrome with the extension). */
export function saidAccounts(heartbeat: Record<string, unknown> | null | undefined): SaidAccounts | null {
  const field = heartbeat?.[ACCOUNTS_FIELD];
  if (!isObject(field)) return null;
  const chromes = (Array.isArray(field["chromes"]) ? field["chromes"] : []).slice(0, 8).flatMap((c: unknown): SaidChrome[] =>
    isObject(c) && Number.isSafeInteger(c["n"]) && isTime(c["seen"]) ? [{ n: c["n"] as number, version: typeof c["version"] === "string" ? c["version"].slice(0, 20) : "", seen: c["seen"], sites: bySite(c["sites"], readLook) }] : [],
  );
  return { chromes, own: bySite(field["own"], readOwn) };
}

/** The owner's own account of a site among what the computers say: a chosen one before one only seen, the newest choice, the oldest sight. */
export function ownAmong(all: readonly (Own | undefined)[]): Own | null {
  return (
    all
      .filter((own): own is Own => own !== undefined)
      .sort((a, b) => (a.how !== b.how ? (a.how === "chosen" ? -1 : 1) : (Date.parse(a.at) - Date.parse(b.at)) * (a.how === "chosen" ? -1 : 1)))[0] ?? null
  );
}

/** Whether two marks are of one account; null where that can't be told (nothing read, or marks made in different ways). */
export function sameAccount(a: Look | null | undefined, own: Own | null): boolean | null {
  if (!a?.mark || !own || a.by !== own.by || a.mark[0] !== own.mark[0]) return null;
  return a.mark === own.mark;
}

export interface AccountsDeps {
  file: string;
  node: () => string;
  /** The owner's bloomwinnow id, for the key; null while this computer isn't paired or not yet signed in there. */
  owner: () => string | null;
  /** The Chromes that are there now. */
  present: () => readonly string[];
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  now?: () => number;
}

export class ChromeAccounts {
  readonly #deps: AccountsDeps;
  #kept: Kept;
  #peers = new Map<string, SaidAccounts>();
  #asked = new Set<string>();

  constructor(deps: AccountsDeps) {
    this.#deps = deps;
    this.#kept = this.#read();
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #read(): Kept {
    const none: Kept = { key: null, chromes: [], own: {} };
    let kept: unknown;
    try {
      kept = JSON.parse(readFileSync(this.#deps.file, "utf8"));
    } catch {
      return none;
    }
    if (!isObject(kept)) return none;
    const chromes = (Array.isArray(kept["chromes"]) ? kept["chromes"] : []).flatMap((c: unknown): KeptChrome[] => {
      if (!isObject(c) || typeof c["id"] !== "string" || !isTime(c["first"]) || !isTime(c["seen"])) return [];
      const sites = bySite(c["sites"], (v): Seen | null => {
        const look = readLook(v);
        return look && { ...look, misses: isObject(v) && Number.isSafeInteger(v["misses"]) ? (v["misses"] as number) : 0, ...(isObject(v) && isTime(v["since"]) ? { since: v["since"] } : {}) };
      });
      return [{ id: c["id"], first: c["first"], seen: c["seen"], version: String(c["version"] ?? ""), sites }];
    });
    return { key: typeof kept["key"] === "string" && /^[ul]:[0-9a-f]{64}$/.test(kept["key"]) ? kept["key"] : null, chromes, own: bySite(kept["own"], readOwn) };
  }

  #write(): void {
    const old = new Date(this.#now() - FORGET_MS).toISOString();
    this.#kept.chromes = this.#kept.chromes.filter((c) => c.seen > old);
    const beside = `${this.#deps.file}.new`;
    try {
      writeFileSync(beside, JSON.stringify(this.#kept), { mode: 0o600 });
      renameSync(beside, this.#deps.file);
    } catch (error) {
      this.#deps.record({ level: "warn", type: "seat.accounts_unsaved", msg: `which accounts Chrome is signed in to could not be written down (${(error as NodeJS.ErrnoException).code ?? "unknown"})` });
    }
  }

  /** The key the page makes its marks with; one made here alone until the computer is paired, and its marks are then never compared with another computer's. */
  key(): string {
    const owner = this.#deps.owner();
    const wanted = owner ? `u:${createHash("sha256").update(`onebrowser accounts ${owner}`).digest("hex")}` : null;
    if ((wanted && wanted !== this.#kept.key) || !this.#kept.key) {
      this.#kept.key = wanted ?? `l:${randomBytes(32).toString("hex")}`;
      this.#write();
    }
    return this.#kept.key!;
  }

  #chrome(id: string): KeptChrome | undefined {
    return this.#kept.chromes.find((c) => c.id === id);
  }

  /** A Chrome asked for work. */
  heard({ id, version }: ChromeName): void {
    const at = new Date(this.#now()).toISOString();
    const known = this.#chrome(id);
    if (!known) this.#kept.chromes.push({ id, first: at, seen: at, version, sites: {} });
    else {
      // Written down once an hour and not twice a minute; what is said of it is as new as the last look.
      const write = known.version !== version || Date.parse(at) - Date.parse(known.seen) > 3_600_000;
      known.version = version;
      if (!write) return;
      known.seen = at;
    }
    this.#write();
  }

  /** What the other computers' heartbeats say, by their names. */
  peers(said: ReadonlyMap<string, SaidAccounts>): void {
    this.#peers = new Map(said);
  }

  own(site: SeatSite): Own | null {
    return ownAmong([this.#kept.own[site], ...[...this.#peers.values()].map((p) => p.own[site])]);
  }

  /** A Chrome that is signed in to an account that isn't the owner's own. */
  #other(site: SeatSite, look: Seen | undefined): boolean {
    if (look?.is !== "in" || sameAccount(look, this.own(site)) !== false) return false;
    return look.by === "address" || (look.since !== undefined && Date.parse(look.at) - Date.parse(look.since) >= APART_MS);
  }

  /** What is said of a look: an account that only one look by name found to be another isn't named yet. */
  #settled(site: SeatSite, look: Seen): boolean {
    return look.is !== "in" || sameAccount(look, this.own(site)) !== false || this.#other(site, look);
  }

  /** Whether a Chrome may take a question for a site. */
  takes(id: string, site: string): boolean {
    const look = this.#chrome(id)?.sites[site as SeatSite];
    return !(look && ((look.is === "out" && look.misses > 1) || this.#other(site as SeatSite, look)));
  }

  /** Whether the account was read there before, so that one not read now is worth another second. */
  reads(id: string | null, site: SeatSite): boolean {
    return id !== null && this.#chrome(id)?.sites[site]?.mark !== undefined;
  }

  /** What stops every Chrome that is here from taking the site's questions; null where one can, or none has said its name. */
  shut(site: SeatSite): { why: "out" | "other"; words: string } | null {
    const here = this.#deps.present();
    if (here.length === 0 || here.some((id) => this.takes(id, site))) return null;
    const other = here.some((id) => this.#other(site, this.#chrome(id)?.sites[site]));
    return { why: other ? "other" : "out", words: `the owner's Chrome here is ${other ? `signed in to ${OTHER_ACCOUNT}` : "signed out"} on ${site}` };
  }

  /** Whether a Chrome that is here was seen signed in, to the owner's account where that could be read, since `after`. */
  sure(site: SeatSite, after = 0): boolean {
    return this.#deps.present().some((id) => {
      const look = this.#chrome(id)?.sites[site];
      return look?.is === "in" && look.misses === 0 && Date.parse(look.at) > after;
    });
  }

  /** What a look said, kept; why the Chrome takes no question for the site, or null where nothing stands against it. */
  saw(id: string | null, site: SeatSite, look: Look): "out" | "other" | null {
    const chrome = id === null ? undefined : this.#chrome(id);
    if (!chrome) return null;
    const at = new Date(this.#now()).toISOString();
    const before = chrome.sites[site];
    if (look.is === "in" && look.mark && look.by && !this.own(site)) this.#kept.own[site] = { mark: look.mark, by: look.by, how: "seen", at };
    const differs = look.is === "in" && sameAccount(look, this.own(site)) === false;
    const seen: Seen = { ...look, at, misses: look.is === "in" && !differs ? 0 : (before?.misses ?? 0) + 1, ...(differs ? { since: (before?.mark === look.mark ? before?.since : undefined) ?? at } : {}) };
    const other = this.#other(site, seen);
    const good = look.is === "in" && !other;
    chrome.sites[site] = seen;
    chrome.seen = at;
    this.#asked.delete(`${id} ${site}`);
    this.#write();
    const now = other ? "in to another account" : look.is;
    const was = before && (this.#other(site, before) ? "in to another account" : before.is);
    if (now !== was) this.#deps.record({ level: good || look.is === "unread" ? "info" : "warn", type: "seat.account_seen", msg: `${site}: ${this.#name(id!)} is ${now === "unread" ? "not known to be signed in or out" : `signed ${now}`}${good && !look.mark ? "; which account it is could not be read" : ""}` });
    return other ? "other" : look.is === "out" ? "out" : null;
  }

  /** The site answered a question here: whatever said that it is signed out is over. */
  answered(site: SeatSite): void {
    let any = false;
    for (const chrome of this.#kept.chromes) {
      const look = chrome.sites[site];
      if (look?.is !== "out") continue;
      chrome.sites[site] = { is: "unread", at: look.at, misses: 1 };
      any = true;
    }
    if (any) this.#write();
  }

  #name(id: string): string {
    const n = this.#kept.chromes.findIndex((c) => c.id === id) + 1;
    return `${n === 1 ? "Chrome" : `Chrome ${n}`} on ${this.#deps.node()}`;
  }

  choose(n: number, site: SeatSite): boolean {
    const look = this.#kept.chromes[n - 1]?.sites[site];
    if (look?.is !== "in" || !look.mark || !look.by) return false;
    this.#kept.own[site] = { mark: look.mark, by: look.by, how: "chosen", at: new Date(this.#now()).toISOString() };
    for (const chrome of this.#kept.chromes) if (chrome.sites[site] && sameAccount(chrome.sites[site], this.own(site))) chrome.sites[site]!.misses = 0;
    this.#write();
    this.#deps.record({ level: "info", type: "seat.account_chosen", msg: `${site}: the owner says that the account ${this.#name(this.#kept.chromes[n - 1]!.id)} is signed in to is theirs` });
    return true;
  }

  /** The owner asks for a look now: at every site, by each Chrome that is there. */
  askNow(looks: (site: SeatSite) => boolean = () => true): void {
    for (const id of this.#deps.present()) for (const site of SEAT_SITES.filter(looks)) this.#asked.add(`${id} ${site}`);
  }

  /** Looks the owner asked for are still to come: the extension then asks for work twice a minute. */
  get asking(): boolean {
    return this.#asked.size > 0;
  }

  /** The site a Chrome is due to look at; without `byItself`, only one the owner asked for. */
  due(id: string, looks: (site: SeatSite) => boolean = () => true, byItself = true): SeatSite | null {
    const sites = this.#chrome(id)?.sites ?? {};
    const now = this.#now();
    return (
      SEAT_SITES.find((site) => {
        if (!looks(site)) return false;
        const look = sites[site];
        if (this.#asked.has(`${id} ${site}`)) return true;
        if (!byItself) return false;
        if (!look) return true;
        const wait = look.misses === 0 ? LOOK_EVERY_MS : Math.min(LOOK_EVERY_MS, LOOK_AGAIN_MS * 3 ** (look.misses - 1));
        return now - Date.parse(look.at) >= wait;
      }) ?? null
    );
  }

  /** For the heartbeat: nothing where no Chrome here has named itself. */
  heartbeat(): { accounts?: SaidAccounts } {
    return this.#kept.chromes.length ? { [ACCOUNTS_FIELD]: this.said() } : {};
  }

  said(): SaidAccounts {
    const there = this.#deps.present();
    const now = new Date(this.#now()).toISOString();
    // Marks made with this computer's own key mean nothing to another.
    const shown = <T extends { mark?: string }>(v: T): boolean => v.mark === undefined || v.mark.startsWith("u:");
    return {
      chromes: this.#kept.chromes.map((c, i) => ({
        n: i + 1,
        version: c.version,
        seen: there.includes(c.id) ? now : c.seen,
        sites: Object.fromEntries(Object.entries(c.sites).map(([site, { misses: _m, since: _s, ...look }]) => [site, shown(look) && this.#settled(site as SeatSite, c.sites[site as SeatSite]!) ? look : { is: look.is, at: look.at }])),
      })),
      own: Object.fromEntries(Object.entries(this.#kept.own).filter(([, own]) => shown(own))),
    };
  }

  /** This computer's own sites with their marks, whatever key those were made with. */
  #mine(sites: Sites): Sites {
    return Object.fromEntries(Object.entries(sites).map(([site, look]) => [site, this.#settled(site as SeatSite, look) ? look : { is: look.is, at: look.at, misses: look.misses }]));
  }

  /** For the owner's page: this computer's Chromes and the others', each site in one word. */
  view(nodes: readonly { node: string; alive: boolean | null }[]): AccountsView {
    const now = this.#now();
    const chromes = (said: SaidAccounts | null) =>
      (said?.chromes ?? []).map((c) => ({
        n: c.n,
        version: c.version,
        seen: c.seen,
        there: now - Date.parse(c.seen) < 15 * 60_000,
        sites: Object.fromEntries(
          SEAT_SITES.map((site) => {
            const look = c.sites[site];
            const same = look?.is === "in" ? sameAccount(look, this.own(site)) : null;
            return [site, { is: !look ? "never" : look.is !== "in" ? look.is : same === null ? "in" : same ? "own" : "other", at: look?.at ?? null }];
          }),
        ),
      }));
    const mine: SaidAccounts = { chromes: this.said().chromes.map((c, i) => ({ ...c, sites: this.#mine(this.#kept.chromes[i]!.sites) })), own: {} };
    return {
      sites: SEAT_SITES.map((id) => ({ id, name: SITE_NAMES[id] })),
      looking: this.asking,
      computers: [
        { node: this.#deps.node(), self: true, alive: true, chromes: chromes(mine) },
        ...nodes.map(({ node, alive }) => ({ node, self: false, alive, chromes: chromes(this.#peers.get(node) ?? null) })),
      ],
    };
  }
}

export interface AccountsView {
  sites: { id: SeatSite; name: string }[];
  looking: boolean;
  computers: { node: string; self: boolean; alive: boolean | null; chromes: { n: number; version: string; seen: string; there: boolean; sites: Record<string, { is: string; at: string | null }> }[] }[];
}

/** Said where a Chrome is in to an account that isn't the owner's; `noteSeatEnding` knows a turn's ending by it. */
export const OTHER_ACCOUNT = "another account than the owner's";

/** The page's answer to `who`: a mark with the letter of the key it was made with, or none. */
export function readWho(said: PageSaid | null, key: string): Pick<Look, "mark" | "by"> {
  const who = said && typeof said["mark"] === "string" ? account({ mark: `${key[0]}:${said["mark"]}`, by: said["by"] }) : null;
  return who ?? {};
}

/** The one look: the site's own new-chat page opened, read until it says the same a few times, and closed. Null where no tab was opened. */
export async function lookAtAccount(line: PageLine, job: { site: SeatSite; chrome: string; url: string; page: PageRecipe; key: string; hurry?: number }): Promise<Look | null> {
  const { site, chrome, url, page, key } = job;
  const quick = (ms: number) => Math.max(1, ms / (job.hurry ?? 1));
  const tab = line.offer(site, chrome);
  const ask = async (order: PageOrder, ms = ORDER_MS): Promise<PageSaid | null> => (await tab.ask(order, quick(ms))).said;
  try {
    if ((await ask({ do: "open", url }, TAKE_MS))?.["opened"] !== true) return null;
    let asks = 0;
    let there = 0;
    let mark = "";
    for (const until = Date.now() + quick(LOOK_WITHIN_MS); Date.now() < until; ) {
      await new Promise((done) => setTimeout(done, quick(EVERY_MS)));
      const said = await ask({ do: "read", page });
      if (!said || said["gone"] === "closed" || said["chk"] === true) return { is: "unread" };
      if (said["gone"] !== undefined || said["broke"] !== undefined) continue;
      const who = readWho(await ask({ do: "who", page, key }), key);
      // The same account twice running.
      if (who.mark && who.mark === mark) return { is: "in", ...who };
      mark = who.mark ?? "";
      asks = !who.mark && said["ask"] === true ? asks + 1 : 0;
      there = !who.mark && said["box"] === true && said["ask"] !== true ? there + 1 : 0;
      if (asks >= STILL) return { is: "out" };
      if (there >= STILL_UNREAD) return { is: "in" };
    }
    return { is: "unread" };
  } finally {
    await line.end(tab, quick(CLOSE_MS));
  }
}
