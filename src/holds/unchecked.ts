/**
 * Card KB1 (contract multi-node §14.1): a node back after a long absence checks its sign-ins before it is handed anything. Its store's word on a site profile
 * is as old as its last beat; more than 12 hours later that word may be wrong, and the first to notice would be a client's request.
 *
 * This keeps, in a small file, when this node last beat and which of its site profiles it has not visited since it came back. They are listed in its heartbeat
 * (`unchecked`), the keep-alive scheduler visits them whatever their schedule says, and the holder hands none of them back while it is listed. An id leaves the
 * list when a visit has ended, signed in or not (this node's own keep-alive row); one that failed says nothing of the sign-in and keeps it there. A first start,
 * or a file that cannot be read, lists nothing.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const AWAY_MS = 12 * 3_600_000;
/** After a visit that failed or could not start: the wait before the next, doubled each time up to half a day. */
export const RETRY_MS = 30 * 60_000;
const RETRY_MAX_MS = 12 * 3_600_000;
/** How often the time of the last beat is written; 12 hours do not need it finer. */
const SAVE_EVERY_MS = 5 * 60_000;

interface Entry {
  since: number;
  tries: number;
  triedAt: number;
}

export interface UncheckedDeps {
  file: string;
  /** The site profiles this applies to now: governed, with a keep-alive, no library pass, signed in here at least once. */
  candidates: () => string[];
  /** This node's own last keep-alive of the profile. */
  visited: (id: string) => { at: number | null; result: string | null };
  /** Why the profile cannot be visited now, or null. */
  blocked: (id: string, now: number) => string | null;
  record: (event: { level: "info" | "warn"; type: string; msg: string; profile?: string }) => void;
  now?: () => number;
}

export class Unchecked {
  readonly #deps: UncheckedDeps;
  #at: number | null = null;
  #savedAt = 0;
  #list = new Map<string, Entry>();
  /** The reason last said for each id, so that it is said once. */
  #said = new Map<string, string>();

  constructor(deps: UncheckedDeps) {
    this.#deps = deps;
    this.#load();
    this.#look(this.#now());
  }

  /** The heartbeat was written. */
  beaten(): void {
    const now = this.#now();
    this.#look(now);
    this.#at = now;
    if (now - this.#savedAt >= SAVE_EVERY_MS || now < this.#savedAt) this.#save();
  }

  /** The ids not yet checked, for the heartbeat. */
  ids(): string[] {
    const now = this.#now();
    this.#look(now);
    this.#settle();
    return [...this.#list.keys()].sort();
  }

  /** Whether the profile is to be visited now for this, whatever its schedule says. */
  due(id: string): boolean {
    const now = this.#now();
    this.#settle();
    const entry = this.#list.get(id);
    if (!entry) return false;
    const why = this.#deps.blocked(id, now);
    if (why !== null) {
      this.#say(id, why);
      return false;
    }
    return entry.tries === 0 || now - entry.triedAt >= Math.min(RETRY_MS * 2 ** (entry.tries - 1), RETRY_MAX_MS);
  }

  /** A visit for this could not start. */
  failed(id: string, why: string): void {
    const entry = this.#list.get(id);
    if (!entry) return;
    entry.tries += 1;
    entry.triedAt = this.#now();
    this.#save();
    this.#say(id, why);
  }

  /** For the dashboard: null when the profile is not on the list; `why` null when nothing stands in the way. */
  state(id: string): { why: string | null } | null {
    this.#settle();
    if (!this.#list.has(id)) return null;
    return { why: this.#deps.blocked(id, this.#now()) ?? this.#said.get(id) ?? null };
  }

  /** Back after more than 12 hours: everything is unchecked again. */
  #look(now: number): void {
    if (this.#at === null || now - this.#at <= AWAY_MS) return;
    const away = now - this.#at;
    const ids = this.#deps.candidates();
    this.#at = now;
    this.#list = new Map(ids.map((id) => [id, { since: now, tries: 0, triedAt: 0 }]));
    this.#said.clear();
    this.#save();
    if (ids.length > 0) this.#deps.record({ level: "info", type: "keepalive.back", msg: `back after ${Math.round(away / 3_600_000)} hours: ${ids.length} sign-in(s) are checked here, one by one, before they are handed back` });
  }

  /** Takes off what a visit has answered since, and what the config no longer has. */
  #settle(): void {
    if (this.#list.size === 0) return;
    const candidates = new Set(this.#deps.candidates());
    let changed = false;
    for (const [id, entry] of this.#list) {
      const { at, result } = this.#deps.visited(id);
      const after = at !== null && at >= entry.since;
      if (!candidates.has(id) || (after && result !== null && result !== "error")) {
        this.#list.delete(id);
        this.#said.delete(id);
        changed = true;
      } else if (after && at > entry.triedAt) {
        entry.tries += 1;
        entry.triedAt = at;
        changed = true;
        this.#say(id, "the last visit failed, which says nothing of the sign-in");
      }
    }
    if (changed) this.#save();
  }

  #say(id: string, why: string): void {
    if (this.#said.get(id) === why) return;
    this.#said.set(id, why);
    this.#deps.record({ level: "warn", profile: id, type: "keepalive.check_waits", msg: `${id}: not checked since this node came back: ${why}` });
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #load(): void {
    if (!existsSync(this.#deps.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.#deps.file, "utf8")) as { at?: unknown; list?: unknown };
      const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
      if (!time(raw.at)) throw new Error("no time");
      this.#at = raw.at;
      for (const [id, entry] of Object.entries((raw.list ?? {}) as Record<string, Partial<Entry> | null>)) {
        if (entry && time(entry.since) && time(entry.tries) && time(entry.triedAt)) this.#list.set(id, { since: entry.since, tries: entry.tries, triedAt: entry.triedAt });
      }
    } catch {
      this.#at = null;
      this.#list.clear();
      this.#deps.record({ level: "warn", type: "keepalive.last_beat_unreadable", msg: "the record of this node's last beat could not be read: no sign-in is checked for a long absence this time" });
    }
  }

  #save(): void {
    if (this.#at === null) return;
    const next = `${this.#deps.file}.next`;
    try {
      writeFileSync(next, JSON.stringify({ at: this.#at, list: Object.fromEntries(this.#list) }), { mode: 0o600 });
      renameSync(next, this.#deps.file);
      this.#savedAt = this.#now();
    } catch {
      // Tried again at the next beat; without it a long absence is not noticed, as before this card.
    }
  }
}
