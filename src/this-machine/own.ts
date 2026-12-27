/**
 * Card TH1b: what a pass's profile has seen on this machine itself.
 *
 * A profile with `refresh` has its keep-alive row written by two hands: this machine's own run (`runRefresh`, which records a `refresh.completed` event right after) and the other
 * node's good renewal told through the hold document (`#adoptRefresh`, which writes the row and records nothing). A row says `ok` from this machine's own word only; so the row is this
 * machine's own when an own `refresh.completed` event follows it closely, and a good own run is the newest such event at level `info`. No migration: both are already stored.
 */

import type { ResolvedConfig } from "../config/load.ts";
import { engineFor, engineIds } from "../engines/index.ts";
import type { Facts } from "./look.ts";

export interface KeepaliveRow {
  last_at: string | null;
  last_result: string | null;
  expires_at: string | null;
}

/** A `refresh.completed` event of this machine, newest first (the store's own events: nothing copies them from a peer). */
export interface RunEvent {
  at: string;
  level: string;
  msg: string;
}

export interface OwnRefreshLook {
  /** The keep-alive row was written by this machine's own run, not adopted from the hold document. */
  rowIsOwn: boolean;
  /** This machine's newest good run, and the end of the pass that run reported. */
  good: { at: string; expiresAt: string | null } | null;
}

/** The row's `last_at` is followed by the run's own event within this long. */
const EVENT_AFTER_MS = 5 * 60_000;

const time = (at: string | null): number | null => {
  if (at === null) return null;
  const value = Date.parse(at);
  return Number.isNaN(value) ? null : value;
};

/**
 * A sign-in recipe's run (`profile.sign_in`) goes through the same `finish()`: the same keep-alive row and the same `refresh.completed` event, told apart only by the recipe's name that the event's
 * words begin with (`<recipe>: …` or `<recipe> stopped at …`). A sign-in is no good pass: only the events of the profile's own refresh recipe count here.
 */
const ofRecipe = (event: RunEvent, recipe: string): boolean => event.msg.startsWith(`${recipe}: `) || event.msg.startsWith(`${recipe} stopped at `);

export function ownRefreshLook(row: KeepaliveRow, allEvents: readonly RunEvent[], recipe: string): OwnRefreshLook {
  const events = allEvents.filter((event) => ofRecipe(event, recipe));
  const last = time(row.last_at);
  const rowIsOwn = last !== null && events.some((event) => {
    const at = time(event.at);
    return at !== null && at >= last - 1000 && at - last <= EVENT_AFTER_MS;
  });
  const newest = events.find((event) => event.level === "info");
  if (!newest) return { rowIsOwn, good: null };
  const expires = /, expires (\d{4}-\d\d-\d\dT[0-9:.]+Z)/.exec(newest.msg)?.[1] ?? null;
  return { rowIsOwn, good: { at: newest.at, expiresAt: expires } };
}

/** What the status says of each profile: its `auth` from the keep-alive row, and when that row was written. */
interface StatusProfile {
  id: string;
  auth: "n/a" | "signed_in" | "login_required" | "unknown";
  auth_checked_at: string | null;
}

/**
 * The profiles' part of the look's facts. A profile with `refresh` is this machine's own visit only where its own run wrote the row (the other node's good renewal is told into the same row by the hold
 * document); its pass is good until the end its own newest good run reported. Any other profile's row is its own (nothing copies one into it) and `expiresAt` is the row's.
 */
export function profileFacts(
  config: ResolvedConfig,
  status: readonly StatusProfile[],
  store: { keepalive(id: string): KeepaliveRow; queryEvents(query: { profile: string; type: string; limit: number }): RunEvent[] },
): Facts["profiles"] {
  return status.map((p) => {
    const row = store.keepalive(p.id);
    const found = config.profiles.find((c) => c.id === p.id);
    const recipe = found?.class === "subs" ? found.refresh?.recipe : undefined;
    if (recipe === undefined) return { id: p.id, auth: p.auth, checkedAt: p.auth_checked_at, expiresAt: row.expires_at };
    const own = ownRefreshLook(row, store.queryEvents({ profile: p.id, type: "refresh.completed", limit: 50 }), recipe);
    return { id: p.id, auth: own.rowIsOwn ? p.auth : ("unknown" as const), checkedAt: own.rowIsOwn ? p.auth_checked_at : null, expiresAt: own.good?.expiresAt ?? null, own: own.good };
  });
}

/** What the store can say of the newest event of a type: the one store method this needs. */
interface EventLook {
  newestEvent(type: string, options: { since: string; like?: string }): { at: string; msg: string } | null;
}
const EPOCH = "1970-01-01T00:00:00.000Z";

/**
 * Card TH1c: the newest good sign of a program's sign-in from elsewhere than a look at the program. Claude Code is used by the browse and the search calls (a completed one went through its plan login), Codex by the
 * plan-limits reading that succeeded (`payments.program_limits`: "codex: 2 windows read from the program …"; a failed one is written as "codex: not read (…)" with the same type and is no proof). The others have no such use here (opencode and antigravity have a look of their own, hermes has none: only a question can tell).
 */
export function programProofAt(store: EventLook, surface: string): string | null {
  const newest = (events: ({ at: string } | null)[]): string | null => events.filter((e): e is { at: string } => e !== null).map((e) => e.at).sort().at(-1) ?? null;
  if (surface === "claude-code") return newest([store.newestEvent("browse.completed", { since: EPOCH }), store.newestEvent("websearch.completed", { since: EPOCH })]);
  if (surface === "codex") return newest([store.newestEvent("payments.program_limits", { since: EPOCH, like: "codex: % read from the program%" })]);
  return null;
}

/** The profiles a route of this daemon opens: an engine whose recipe names a profile other than the anonymous one (Tapesearch's search and `tapesearch/episode`). Needs the engines loaded (`loadEngines()`). */
export function routeProfiles(): string[] {
  return [...new Set(engineIds().map((id) => engineFor(id)?.profile).filter((profile): profile is string => profile !== undefined && profile !== "anon"))].sort();
}
