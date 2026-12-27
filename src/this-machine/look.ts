/**
 * Card TH1 (24 December 2026), slice 1: what this machine lacks, as rows. `GET /api/this-machine` (the owner's own route) answers `{node, at, rows}`.
 *
 * Read only, and only from what the daemon already knows: the names against the key store and `.env` (booleans, from the node-keys look), each profile's last visit, each program's
 * last look, the seats' readings, the Payments pages' last codes, the key store's answer, the pairing. Nothing here opens a site, wakes a Chrome, starts a turn or asks a peer, and no
 * row carries a value, an address, a login, a port or a path.
 *
 * A row is `ok`, `missing` (only where a look answered no), `unknown` (no look, a look that came to nothing, or one too old for the thing's own rhythm: never "missing") or
 * `not_needed` (this machine's config does not use it). Each row says when it was last looked at. A thing the dashboard already says (an attention row, a failing item) names it in
 * `seen_in` and speaks in the same words; this module raises nothing and sends nothing.
 *
 * The words of each thing are in the tables of `things.ts`; a test fails when a name, a program, a seat site or a profile of the example config has none.
 */
import { recordsCandidates } from "../keepalive/index.ts";
import { closedHereDomain } from "../policy/closed-here.ts";
import { GOOGLE_ACCOUNT_HOSTS } from "../policy/google-domains.ts";
import { getDomain } from "tldts";
import { parseDuration } from "../config/duration.ts";
import type { ResolvedConfig } from "../config/load.ts";
import { signInLabel, programLabel, siteName } from "../failing/names.ts";
import { configNames, GOG_CLIENT, untickedByDefault } from "../node-keys/names.ts";
import { allPages, pageProvider, providerName } from "../payments/providers.ts";
import { pageAllowed } from "../payments/pages-config.ts";
import { SEAT_SITES, type SeatSite } from "../seats/catalog.ts";
import { SEAT_IDENTITY } from "../holds/seats-reading-job.ts";
import { SITE_NAMES } from "../seats/signed-out.ts";
import type { WindowsLook } from "../chrome/windowless.ts";
import { KEY_FAILS, profileFails, SEAT_FAILS, SURFACE_FAILS, SYSTEM_THINGS } from "./things.ts";

export type Who = "at_machine" | "press" | "manager" | "nobody";
/** `not_here`: this machine does not do it by its config (its site is closed here, its renewal is another's, its sources are refused, its account pages are left out): nothing to do for anybody, and said, with what fails and where it is read instead. */
export type RowState = "ok" | "missing" | "unknown" | "not_needed" | "not_here";
export type RowKind = "key" | "sign-in" | "seat" | "program" | "account" | "system" | "source" | "peer";

type Made = Omit<Row, "for_you" | "needed_when" | "read_instead" | "reason"> & { needed_when?: string | null; read_instead?: string | null; reason?: string | null };

export interface Row {
  id: string;
  kind: RowKind;
  /** The thing, in plain words. */
  what: string;
  /** Who does it: the owner at the machine, the owner by a press (the Keys page), or the manager (a config line). */
  who: Who;
  /** False for a row only the manager can do (a config line): listed after the owner's own, marked "not for you". */
  for_you: boolean;
  /** The node that has this sign-in now (it holds the profile, the mini being away or not): the row is then needed only when that node is off, and keeps its true state. Null: needed here. */
  needed_when: string | null;
  state: RowState;
  /** What stops working without it. */
  fails: string;
  /** For `not_here`: the node that does it instead where it is known (it holds the identity, the config prefers it there, or it is the only other node); else null. */
  read_instead: string | null;
  /** For an `unknown` row: why it cannot say more than that ("opens, sign-in not confirmed", "only a question can tell"); else null. */
  reason: string | null;
  /** Since when it has been so, where something records it; else null. */
  since: string | null;
  /** When it was last looked at; null where it never was. */
  looked_at: string | null;
  /** The dashboard's own words for the same thing (an attention row, a failing item), by id. */
  seen_in: string[];
}

export interface ThisMachine {
  node: string;
  at: string;
  /** What is missing, not known or working; what this machine does not use is counted, not listed. The owner's own rows first, then the manager's. */
  rows: Row[];
  counts: Counts;
  /** Where `needed_when` came from: the holds of the running daemon, or (no daemon, as the sample script) the config's `holds.prefer`. */
  held_basis: "holds" | "config_prefer" | "holds_file";
}

/**
 * The headline is the first three numbers: what is missing for the owner, what is missing for the manager, what is not known. `on_dashboard` is how many of those rows the dashboard already
 * says (a fourth number, not subtracted from the others). `ok` and `not_needed` are counted for the fold.
 */
export interface Counts {
  for_you: number;
  for_manager: number;
  not_known: number;
  /** Rows missing or not known that this machine needs only when another node is off (`needed_when`): counted by themselves, in none of the three above. */
  only_if_other_off: number;
  /** Rows this machine does not do by its own config (`not_here`): listed, counted by themselves. */
  not_here: number;
  on_dashboard: number;
  ok: number;
  not_needed: number;
}

/** What the look needs, taken from memory and the store by the caller; a field that is null or absent is a thing nobody could look at (so `unknown`). */
export interface Facts {
  now: number;
  config: ResolvedConfig;
  /** The names this node holds, from its last look (node-keys), and when; null before the first. */
  keys: { here: Record<string, boolean>; at: number | null; store: "locked" | "unavailable" | "failed" | "state" | null } | null;
  /** Whether the file `gog-client` is in place. */
  gogClient: boolean | null;
  /**
   * `auth` and `checkedAt` are this machine's own visit's (a profile with `refresh`: only where an own run wrote the row, see `own.ts`). `expiresAt`: where the pass's end is known (a refresh profile: the end its
   * own newest good run reported). `own`: a refresh profile's newest good run of this machine.
   */
  profiles: { id: string; auth: "n/a" | "signed_in" | "login_required" | "unknown"; checkedAt: string | null; expiresAt?: string | null; own?: { at: string; expiresAt: string | null } | null }[];
  /** `proofAt`: the newest good sign of the sign-in from elsewhere than a look at the program (Claude Code: a browse or search call that completed; Codex: a plan-limits reading), else null. */
  programs: { surface: string; found: boolean; signedOut: boolean | null; lookedAt: string | null; since: string | null; proofAt?: string | null }[];
  /** Whether this node has web seats at all (card R1f). */
  webSeats: boolean;
  /** `signedOut`: a confirmed sign-out here, with when it began and when the newest sighting said so; `readAt`: this machine's own newest good reading (its store); `refused`: its newest reading was refused. */
  seats: { site: SeatSite; signedOut: boolean; since: string | null; lastAt: string | null; readAt: string | null; refused: boolean }[];
  /** The Payments pages' last visit by page id: when and the code. */
  pages: { pageId: string; lastAt: string; code: string; node: string | null }[];
  /** Pay-per-use accounts of this node's own list and whether their key is here. */
  accounts: { id: string; label: string; state: "here" | "older" | "missing" }[];
  /** Whether the pairing with bloomwinnow is there now (null: not asked). */
  paired: boolean | null;
  chromeFound: boolean | null;
  /** Card DH1: whether this daemon's Chromes have windows, by the config or by itself, and whether a desktop is there; null where only a running daemon knows. */
  windows: WindowsLook | null;
  /** The last time a call did, and the last time one did not, reach the extension's browser on this machine (a seat reading counts as reaching); null where none was made. */
  extension: { reachedAt: string | null; lostAt: string | null; lostSince: string | null };
  /**
   * What another node has now, by the name of the hold: a profile's id, `seat-<chatgpt|gemini|claude>`, `job-payments`; the node's name. From the running daemon's holds; the sample script, with
   * none, reads a file of `GET /api/holds` (`holds_file`) or, with no file, the config's `holds.prefer` (`config_prefer`).
   */
  heldBy: Record<string, string>;
  heldBasis: "holds" | "config_prefer" | "holds_file";
  attention: { id: string; profile: string; since: string }[];
  failing: { kind: string; name: string }[];
  /** The profiles that a route of this daemon opens (the engines whose recipe names one: Tapesearch's search and its `tapesearch/episode`), so a profile no keep-alive keeps is still wanted. */
  routeProfiles?: string[];
  /** The other nodes, each with the names its heartbeat last said it governs (null: never read one); absent: not asked (the sample script). */
  peers?: { node: string; names: string[] | null; at: string | null }[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A look older than this much of the thing's own rhythm no longer says anything. */
/** What the daemon does not let the owner set: a program's sign-in has no daily rhythm, only turns and looks when someone asks it, so a good one stands 14 days; the Payments pages' daily pass is 36 h (a day and its slack); the names' look is every few minutes. The seats' rhythm is the config's own: `seatLimit`. */
const RHYTHMS = { program: 14 * DAY, page: 36 * HOUR, keys: 10 * 60_000 };

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const ms = (at: string | null): number | null => {
  if (at === null) return null;
  const value = Date.parse(at);
  return Number.isNaN(value) ? null : value;
};
/** A look older than `limit`, or one that was never made. */
const stale = (now: number, at: number | null, limit: number): boolean => at === null || now - at > limit;

/** Every row, `not_needed` ones included, in the order the owner reads them (the test reads this; the route lists `lookAtMachine`'s). */
export function allRows(facts: Facts): Row[] {
  const rows: Row[] = [...keyRows(facts), ...profileRows(facts), ...seatRows(facts), ...programRows(facts), ...sourceRows(facts), ...accountRows(facts), ...systemRows(facts), ...peerRows(facts)].map((row) => ({
    ...row,
    for_you: row.who !== "manager" && row.who !== "nobody",
    needed_when: row.needed_when ?? null,
    read_instead: row.state === "not_here" ? (row.read_instead ?? null) : null,
    reason: row.state === "unknown" ? (row.reason ?? null) : null,
  }));
  const rank: Record<RowState, number> = { missing: 0, unknown: 1, ok: 2, not_here: 3, not_needed: 4 };
  // The owner's own first; then what the owner needs only when another node is off; then the manager's; then what is not done here by the config.
  const group = (row: Row): number => (row.who === "nobody" ? 3 : !row.for_you ? 2 : row.needed_when !== null ? 1 : 0);
  rows.sort((a, b) => group(a) - group(b) || rank[a.state] - rank[b.state] || (a.id < b.id ? -1 : 1));
  return rows;
}

/** What this machine lacks: the owner's own rows first (missing, then not known, then working), then the manager's; what it does not use is counted and left out. */
export function lookAtMachine(facts: Facts): ThisMachine {
  const all = allRows(facts);
  const counts: Counts = { for_you: 0, for_manager: 0, not_known: 0, only_if_other_off: 0, not_here: 0, on_dashboard: 0, ok: 0, not_needed: 0 };
  for (const row of all) {
    if (row.state === "ok") counts.ok += 1;
    else if (row.state === "not_needed") counts.not_needed += 1;
    else if (row.state === "not_here") counts.not_here += 1;
    else {
      if (row.needed_when !== null) counts.only_if_other_off += 1;
      else if (row.state === "unknown") counts.not_known += 1;
      else if (row.for_you) counts.for_you += 1;
      else counts.for_manager += 1;
      if (row.seen_in.length > 0) counts.on_dashboard += 1;
    }
  }
  return { node: facts.config.node, at: new Date(facts.now).toISOString(), rows: all.filter((row) => row.state !== "not_needed"), counts, held_basis: facts.heldBasis };
}

/** The pieces a made row must not carry (an address, a login, a home path, a port, a value): the test and the sample script ask this of what they print. */
export function privacyLeaks(text: string): string[] {
  const found: string[] = [];
  for (const bad of ["://", "@", "/Users/", "/home/", "/Volumes/"]) if (text.includes(bad)) found.push(bad);
  if (/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(text)) found.push("an IP address");
  if (/:\d{4,5}\b/.test(text)) found.push("a port");
  return found;
}

function keyRows(facts: Facts): Made[] {
  const { keys, config, now } = facts;
  return configNames(config).map((name): Made => {
    const here = name.name === GOG_CLIENT ? facts.gogClient : keys === null || keys.at === null ? null : keys.here[name.name] === undefined ? null : keys.here[name.name]!;
    const fresh = name.name === GOG_CLIENT ? facts.gogClient !== null : keys !== null && !stale(now, keys.at, RHYTHMS.keys);
    const state: RowState = name.need === "optional" ? "not_needed" : here === null || !fresh ? "unknown" : here ? "ok" : "missing";
    return {
      id: `key:${name.name}`,
      kind: "key",
      what: `The ${name.kind === "file" ? "file" : "key"} ${name.name}, used by ${name.usedBy.join(", ")}`,
      who: untickedByDefault(name.name) ? "at_machine" : "press",
      state,
      fails: KEY_FAILS[name.name] ?? `${name.usedBy.join(" and ")} cannot run here without it.`,
      since: null,
      looked_at: name.name === GOG_CLIENT ? iso(now) : iso(keys?.at ?? null),
      seen_in: [],
    };
  });
}

/** Whether the config itself names the profile for something: a front-page source, the Google search profile, the main Google accounts' list; `iarchive` is the loans' own (code, not config). */
/** What the config reads through a profile, in words: each source of the front page or of a further page (Local news) that names it. */
function sourcesThrough(config: ResolvedConfig, id: string): string[] {
  const front = (config.front_page?.sources ?? []).filter((source) => source.profile === id).map((source) => `${source.label} stories on the front page`);
  const further = config.pages.flatMap((page) => page.sources.filter((source) => source.profile === id).map((source) => `${source.label} stories on ${page.label}`));
  return [...front, ...further];
}

function profileUsed(config: ResolvedConfig, id: string, routeProfiles: readonly string[]): boolean {
  return (
    id === "iarchive" ||
    routeProfiles.includes(id) ||
    config.front_page?.sources.some((source) => source.profile === id) === true ||
    config.google_search_profile === id ||
    config.holds.main_google_account_profiles.includes(id)
  );
}

/** The node that does it instead where this machine does not: the one that holds it, the one the config prefers it on, else the only other node; null where none is known. */
function readInstead(facts: Facts, identity: string | null): string | null {
  const { config } = facts;
  const held = identity === null ? undefined : facts.heldBy[identity];
  if (held) return held;
  const prefer = identity === null ? undefined : config.holds.prefer[identity];
  if (prefer && prefer !== config.node) return prefer;
  const others = (Array.isArray(config.holds.peers) ? config.holds.peers : Object.keys(config.holds.peers)).filter((node) => node !== config.node);
  return others.length === 1 ? others[0]! : null;
}

/** Whether the address is one that Google sends a signed-out visitor away from, to its sign-in page: the account page. */
function leadsToSignIn(url: string): boolean {
  try {
    return GOOGLE_ACCOUNT_HOSTS.includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Whether this machine's config leaves the profile's sign-in to another: its renewal is another's, or every site it opens is closed here. */
function profileNotHere(profile: Extract<ResolvedConfig["profiles"][number], { class: "subs" }>): boolean {
  return (
    (profile.refresh != null && !profile.refresh.renews_here) ||
    (profile.domains.length > 0 && profile.domains.every((domain) => closedHereDomain(profile.sites_closed_here, `https://${domain}/`) !== null))
  );
}

function profileRows(facts: Facts): Made[] {
  const { config, now } = facts;
  const out: Made[] = [];
  for (const profile of config.profiles) {
    if (profile.class !== "subs") continue;
    const seen = facts.profiles.find((p) => p.id === profile.id);
    const fails = profileFails(profile.id, siteName(profile.id, config) ?? profile.id, sourcesThrough(config, profile.id));
    const base = { id: `sign-in:${profile.id}`, kind: "sign-in" as const, what: `${signInLabel(profile.id, config)} on ${config.node}`, who: "at_machine" as const, fails, since: null, seen_in: [] as string[] };
    // A profile nothing keeps alive, nothing has visited and nothing in the config uses (the sign-in profiles `chatgpt`, `claude`, `gemini` that the web seats replaced) has no sign-in to list: counted, not listed.
    if (profile.keepalive == null && profile.refresh == null && seen?.checkedAt == null && !profileUsed(config, profile.id, facts.routeProfiles ?? [])) {
      out.push({ ...base, state: "not_needed", looked_at: null });
      continue;
    }
    if (!profile.enabled) {
      out.push({ ...base, state: "not_needed", looked_at: seen?.checkedAt ?? null });
      continue;
    }
    // A sign-in this machine is not meant to have (its renewal is another's, its site is closed here) is no work for anybody and does not vanish: `not_here`, with what fails and where it is read instead.
    // One another node holds is not that: it keeps its true state and says `needed_when`, for on the day that node is off it is what fails.
    if (profileNotHere(profile)) {
      out.push({ ...base, who: "nobody", state: "not_here", looked_at: null, read_instead: readInstead(facts, profile.id) });
      continue;
    }
    const checked = ms(seen?.checkedAt ?? null);
    const every = profile.keepalive ? parseDuration(profile.keepalive.every) : null;
    // Two of its own rounds, and never less than two days: a profile visited every five days is not unknown after one.
    const limit = Math.max(2 * DAY, (every ?? 0) * 2);
    const old = stale(now, checked, limit);
    // A pass whose end has passed is never `ok`. A profile with `refresh` has no rhythm of its own: its pass is good until the end its own newest good run reported (that run's event, not the row the other node can write).
    const ownGood = ms(seen?.own?.at ?? null);
    const expires = ms(seen?.own ? seen.own.expiresAt : (seen?.expiresAt ?? null));
    const ended = expires !== null && expires <= now;
    const laterFailure = ownGood !== null && checked !== null && checked > ownGood + 60_000 && seen?.auth !== "signed_in";
    // A keep-alive with nothing to look for (`calibrated: false`, or no `signed_in_when`) proves that the page opened, never the sign-in: the page can show "log in" and still read as signed in (nobody sees a wall).
    // Decided by the config, not by an event; a pass has its own proof (the run), the search profile its fixed selectors (`recordsCandidates` leaves it out).
    // The one exception by what makes it so: the visited address is Google's account page, which signed out sends the visit to Google's sign-in page (`SIGN_IN_LANDINGS`): that is how `google` reads `missing`. Not
    // a site that merely shows "log in" on its page, such as Tapesearch.
    const unconfirmed = profile.refresh == null && profile.keepalive != null && recordsCandidates(profile.keepalive, profile) && !leadsToSignIn(profile.keepalive.url);
    const state: RowState =
      seen?.auth === "login_required" && !old
        ? "missing"
        : ended
          ? "unknown"
          : profile.refresh != null
            ? ownGood !== null && !laterFailure && (expires !== null || !stale(now, ownGood, limit))
              ? "ok"
              : "unknown"
            : seen?.auth === "signed_in" && !old && !unconfirmed
              ? "ok"
              : "unknown";
    const open = facts.attention.find((item) => item.profile === profile.id);
    const failing = facts.failing.filter((item) => item.kind === "sign-in" && (item.name === profile.id || item.name.startsWith(`${profile.id}/`)));
    const looked = profile.refresh != null ? [seen?.checkedAt ?? null, seen?.own?.at ?? null].filter((at): at is string => at !== null).sort().at(-1) ?? null : (seen?.checkedAt ?? null);
    out.push({
      ...base,
      state,
      needed_when: facts.heldBy[profile.id] ?? null,
      since: state === "missing" ? (open?.since ?? null) : null,
      reason: state === "unknown" && seen?.auth === "signed_in" && !old && !ended && unconfirmed ? "opens, sign-in not confirmed" : null,
      looked_at: looked,
      seen_in: [...(open ? [`attention:${open.id}`] : []), ...failing.map((item) => `failing:sign-in:${item.name}`)],
    });
  }
  return out;
}

/** The sources of the front page and of the further pages this machine does not read (`refuses_here`, by its own line or by a closed site), one row each, unless the profile's own row already says it. */
function sourceRows(facts: Facts): Made[] {
  const { config } = facts;
  const covered = new Set(config.profiles.filter((profile) => profile.class === "subs" && profile.enabled && profileNotHere(profile)).map((profile) => profile.id));
  const places = [
    { key: "front", label: "the front page", sources: config.front_page?.sources ?? [] },
    ...config.pages.map((page) => ({ key: page.id, label: page.label, sources: page.sources })),
  ];
  return places.flatMap((place) =>
    place.sources
      .filter((source) => source.refuses_here === true && !covered.has(source.profile))
      .map(
        (source): Made => ({
          id: `source:${place.key}:${source.id}`,
          kind: "source",
          what: `${source.label} stories on ${place.label}`,
          who: "nobody",
          state: "not_here",
          fails: `${source.label} stories on ${place.label} are not read on this machine.`,
          read_instead: readInstead(facts, source.profile),
          since: null,
          looked_at: null,
          seen_in: [],
        }),
      ),
  );
}

/** How old a seat reading or a sign-out sighting may be: two of the reading's own rounds (`seats.read_every_days`, 1 where there is no `seats` block), never under two days. */
const seatLimit = (config: ResolvedConfig): number => 2 * (config.seats?.read_every_days ?? 1) * DAY;

function seatRows(facts: Facts): Made[] {
  const { now, config } = facts;
  // The seats' own rhythm: a reading stands for `read_every_days` (default as the daemon takes it, 1 where there is no `seats` block); two of them, as the reading job itself reckons, and never under two days.
  const limit = seatLimit(config);
  return SEAT_SITES.map((site): Made => {
    const seen = facts.seats.find((s) => s.site === site);
    const read = ms(seen?.readAt ?? null);
    const sighted = ms(seen?.lastAt ?? null);
    // A look too old says nothing either way, the sign-out's as much as a good reading's: unknown.
    const state: RowState = !facts.webSeats
      ? "not_needed"
      : seen?.signedOut === true && sighted !== null && !stale(now, sighted, limit)
        ? "missing"
        : seen?.signedOut !== true && seen?.refused !== true && read !== null && !stale(now, read, limit)
          ? "ok"
          : "unknown";
    const open = facts.attention.find((item) => item.id === `seat:signedout:${site}`);
    return {
      id: `seat:${site}`,
      kind: "seat",
      what: `${SITE_NAMES[site]} signed in, in Chrome on ${config.node}`,
      who: "at_machine",
      state,
      needed_when: state === "not_needed" ? null : (facts.heldBy[SEAT_IDENTITY[site]] ?? null),
      fails: SEAT_FAILS[site],
      since: state === "missing" ? (seen?.since ?? open?.since ?? null) : null,
      looked_at: seen?.signedOut === true ? (seen.lastAt ?? null) : (seen?.readAt ?? null),
      seen_in: open ? [`attention:${open.id}`] : [],
    };
  });
}

function programRows(facts: Facts): Made[] {
  const { now, config } = facts;
  const out: Made[] = [];
  for (const program of facts.programs) {
    const label = programLabel(program.surface);
    const failing = facts.failing.filter((item) => item.kind === "program" && item.name.includes(program.surface));
    const surfaceFails = SURFACE_FAILS[program.surface as keyof typeof SURFACE_FAILS] ?? "Its turns on this machine are refused.";
    out.push({
      id: `program:${program.surface}:found`,
      kind: "program",
      what: `${label} installed on ${config.node}`,
      who: "at_machine",
      state: program.found ? "ok" : "missing",
      fails: surfaceFails,
      since: null,
      looked_at: iso(now),
      seen_in: [],
    });
    // The newest sign of it: the program's own look, or a good use of it that says the same (a browse or search call for Claude Code, a plan-limits reading for Codex).
    const looked = [ms(program.lookedAt), ms(program.proofAt ?? null)].filter((at): at is number => at !== null).sort((a, b) => b - a)[0] ?? null;
    const proven = ms(program.proofAt ?? null) !== null && !stale(now, ms(program.proofAt ?? null), RHYTHMS.program);
    // The newest that says anything decides: a good use (the proof) later than the look that found it signed out says it is signed in again; an older one says nothing against that look.
    const look = ms(program.lookedAt);
    const proof = ms(program.proofAt ?? null);
    const signedOut = program.signedOut === true && !(proof !== null && look !== null && proof > look);
    const state: RowState = !program.found
      ? "unknown"
      : signedOut
        ? stale(now, look, RHYTHMS.program)
          ? "unknown"
          : "missing"
        : program.signedOut === null && !proven
          ? "unknown"
          : stale(now, looked, RHYTHMS.program)
            ? "unknown"
            : "ok";
    out.push({
      id: `program:${program.surface}:signed_in`,
      kind: "program",
      what: `${label} signed in on ${config.node}`,
      who: "at_machine",
      state,
      fails: surfaceFails,
      since: state === "missing" ? program.since : null,
      reason: state === "unknown" && program.surface === "hermes" ? "only a question can tell" : null,
      looked_at: iso(looked),
      seen_in: failing.map((item) => `failing:program:${item.name}`),
    });
  }
  return out;
}

/** The Payments accounts of the owner's own Chrome, one row for each sign-in (a provider's pages on one site are one sign-in: OpenAI's ChatGPT and its platform are two), and the pay-per-use keys of this node's own list. */
function accountRows(facts: Facts): Made[] {
  const { now, config } = facts;
  const out: Made[] = [];
  const signIns = new Map<string, { provider: string; domain: string; ids: string[] }>();
  for (const page of allPages()) {
    if (!pageAllowed(config.payments?.pages, page.id)) continue;
    const domain = getDomain(new URL(page.url).hostname) ?? new URL(page.url).hostname;
    const key = `${pageProvider(page)}:${domain}`;
    const known = signIns.get(key);
    if (known) known.ids.push(page.id);
    else signIns.set(key, { provider: pageProvider(page), domain, ids: [page.id] });
  }
  for (const [key, signIn] of signIns) {
    // Only this machine's own visits, and of them the newest that said anything about the sign-in (`ok` or `signed_out`) decides: an older sign-out never beats a newer good page.
    const said = facts.pages
      .filter((p) => signIn.ids.includes(p.pageId) && p.node === config.node && (p.code === "ok" || p.code === "signed_out"))
      .sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
    const newest = said[0];
    const fresh = newest !== undefined && !stale(now, ms(newest.lastAt), RHYTHMS.page);
    const visited = facts.pages.filter((p) => signIn.ids.includes(p.pageId) && p.node === config.node).map((p) => p.lastAt).sort().at(-1) ?? null;
    out.push({
      id: `account:${key}`,
      kind: "account",
      what: `${providerName(signIn.provider)} signed in at ${signIn.domain}, in Chrome on ${config.node}`,
      who: "at_machine",
      state: !fresh ? "unknown" : newest.code === "signed_out" ? "missing" : "ok",
      needed_when: facts.heldBy["job-payments"] ?? null,
      fails: "That account's plan and balance figures stand still on this machine and only get older.",
      since: null,
      looked_at: newest?.lastAt ?? visited,
      seen_in: facts.attention.filter((item) => item.id === "chrome:lost").map((item) => `attention:${item.id}`),
    });
  }
  // The pages this machine's config leaves out (`payments.pages` empty or short): one row for the manager, not one for each and not none.
  const leftOut = allPages().filter((page) => !pageAllowed(config.payments?.pages, page.id)).length;
  if (leftOut > 0) {
    out.push({
      id: "account:pages_left_out",
      kind: "account",
      what: `${leftOut} account page${leftOut === 1 ? " is" : "s are"} not read on this machine`,
      who: "manager",
      state: "not_here",
      fails: ((): string => {
        const node = readInstead(facts, "job-payments");
        return node === null ? "Those accounts' plan and balance figures are not read on this machine." : `Those accounts' plan and balance figures are read on ${node} while it is on; with it off they stand still.`;
      })(),
      read_instead: readInstead(facts, "job-payments"),
      since: null,
      looked_at: null,
      seen_in: [],
    });
  }
  for (const account of facts.accounts) {
    out.push({
      id: `account-key:${account.id}`,
      kind: "key",
      what: `The pay-per-use key of ${account.label}`,
      who: "press",
      state: account.state === "missing" ? "missing" : "ok",
      fails: "That account's checks and figures stand still on this machine.",
      since: null,
      looked_at: iso(now),
      seen_in: [],
    });
  }
  return out;
}

function systemRows(facts: Facts): Made[] {
  const { now, config } = facts;
  const store = facts.keys?.store ?? null;
  const looked = iso(facts.keys?.at ?? null);
  const paired = facts.paired;
  const needsBridge = config.seats?.bridge !== undefined && config.seats?.bridge !== null;
  const lost = facts.attention.find((item) => item.id === "bridge:lost");
  const rows: Made[] = [
    {
      ...SYSTEM_THINGS.key_store,
      id: "system:key_store",
      kind: "system",
      state: facts.keys === null || facts.keys.at === null ? "unknown" : store === null ? "ok" : "missing",
      since: null,
      looked_at: looked,
      seen_in: [],
    },
    {
      ...SYSTEM_THINGS.bridge,
      id: "system:bridge",
      kind: "system",
      state: !needsBridge ? "not_needed" : paired === null ? "unknown" : paired ? "ok" : "missing",
      since: !needsBridge || paired !== false ? null : (lost?.since ?? null),
      looked_at: paired === null ? null : iso(now),
      seen_in: lost ? [`attention:${lost.id}`] : [],
    },
    extensionRow(facts),
    {
      ...SYSTEM_THINGS.node_named,
      id: "system:node_named",
      kind: "system",
      state: config.nodeNamed === false && !config.only_computer ? "missing" : "ok",
      since: null,
      looked_at: iso(now),
      seen_in: facts.attention.filter((item) => item.id === "config:node_missing").map((item) => `attention:${item.id}`),
    },
    {
      ...SYSTEM_THINGS.chrome,
      id: "system:chrome",
      kind: "system",
      state: facts.chromeFound === null ? "unknown" : facts.chromeFound ? "ok" : "missing",
      since: null,
      looked_at: facts.chromeFound === null ? null : iso(now),
      seen_in: [],
    },
    {
      // Card DH1. Headless by the config's word, or with no desktop here, is meant.
      ...SYSTEM_THINGS.windows,
      id: "system:windows",
      kind: "system",
      state: facts.windows === null ? "unknown" : !facts.windows.headless ? "ok" : facts.windows.configured || !facts.windows.desktop ? "not_needed" : "missing",
      since: facts.windows?.since ?? null,
      looked_at: facts.windows === null ? null : iso(now),
      seen_in: [],
    },
  ];
  return rows;
}

/** Every site a row's words name, for the test that asks each one has a plain name. */
export const namedSite = (id: string, config: Pick<ResolvedConfig, "front_page">): string | null => siteName(id, config);

/** The Claude in Chrome extension's connection: not looked at for its own sake. The last call on this machine (a browse call's list of browsers, a seat reading) that did or did not reach it, with its time. */
function extensionRow(facts: Facts): Made {
  const { reachedAt, lostAt, lostSince } = facts.extension;
  const reached = ms(reachedAt);
  const lost = ms(lostAt);
  const last = Math.max(reached ?? -Infinity, lost ?? -Infinity);
  const lastAt = Number.isFinite(last) ? last : null;
  const needed = facts.webSeats || facts.config.browse !== null;
  const state: RowState = !needed ? "not_needed" : lastAt === null || stale(facts.now, lastAt, seatLimit(facts.config)) ? "unknown" : lost !== null && lost >= (reached ?? -Infinity) ? "missing" : "ok";
  return {
    ...SYSTEM_THINGS.extension,
    id: "system:extension",
    kind: "system",
    state,
    since: state === "missing" ? lostSince : null,
    looked_at: iso(lastAt),
    seen_in: facts.attention.filter((item) => item.id === "browse:device").map((item) => `attention:${item.id}`),
  };
}

/** The plain words for a name a node governs: a profile (by its sign-in's words), a `seat-<site>`, a `job-<name>`. */
function identityWords(name: string, config: ResolvedConfig): string {
  if (name.startsWith("job-")) return `The ${name.slice(4)} job`;
  if (name.startsWith("seat-")) return `The ${name.slice(5)} seat`;
  return signInLabel(name, config);
}

/**
 * What another node governs that this machine's config does not name at all: one row for the manager each, "only <node> can run this", from the heartbeat's last list this daemon read (a silent peer keeps its last one);
 * a peer whose list was never read is one row "not known". A name that is a profile of this machine's own config has its own row and is not repeated here.
 */
function peerRows(facts: Facts): Made[] {
  const { config } = facts;
  const mine = new Set([...config.holds.identities, ...config.profiles.map((profile) => profile.id)]);
  return (facts.peers ?? []).flatMap((peer): Made[] => {
    if (peer.names === null) {
      return [
        {
          id: `peer:${peer.node}:not_known`,
          kind: "peer",
          what: `What ${peer.node} can run that this machine cannot`,
          who: "manager",
          state: "unknown",
          fails: `Whether there is something only ${peer.node} can run is not known: its list of what it governs has not been read.`,
          since: null,
          looked_at: null,
          seen_in: [],
        },
      ];
    }
    return peer.names
      .filter((name) => !mine.has(name))
      .map(
        (name): Made => ({
          id: `peer:${peer.node}:${name}`,
          kind: "peer",
          what: `${identityWords(name, config)}: only ${peer.node} can run this`,
          who: "manager",
          state: "missing",
          fails: `It runs only on ${peer.node}; with ${peer.node} off it does not run.`,
          since: null,
          looked_at: peer.at,
          seen_in: [],
        }),
      );
  });
}
