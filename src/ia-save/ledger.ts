/**
 * Card SP1c (contract proposals/ia-save.md): what the `ia_save` route remembers, kept in the store so a restart does not forget it (the day's
 * bandwidth stop, a blocked host, a host's 20 s, an address's captures today; a rejected key is not kept: a restart is when new keys are read). The rows are `ia_save_memory`; an address is kept only as a hash.
 * Read once at start, written through at each change; an elapsed row is simply never read as a stop.
 */
import { createHash } from "node:crypto";
import { BLOCKED_HOST_MS, type SaveLedger } from "./route.ts";

export interface IaSaveRows {
  iaSaveMemory(): Array<{ kind: string; key: string; until: number; n: number; day: string }>;
  setIaSaveMemory(kind: string, key: string, until: number, n: number, day: string): void;
}

const hash = (address: string) => createHash("sha256").update(address).digest("hex").slice(0, 32);
const dayOf = (now: number) => new Date(now).toDateString();

export function storeLedger(rows: IaSaveRows): SaveLedger {
  const blocked = new Map<string, number>();
  const paused = new Map<string, number>();
  const urls = new Map<string, { day: string; n: number }>();
  let stop = 0;
  let rejected = false;
  for (const row of rows.iaSaveMemory()) {
    if (row.kind === "blocked_host") blocked.set(row.key, row.until);
    else if (row.kind === "host_pause") paused.set(row.key, row.until);
    else if (row.kind === "url_day") urls.set(row.key, { day: row.day, n: row.n });
    else if (row.kind === "route_stop") stop = row.until;
  }
  return {
    blockedHost: (host, now) => (blocked.get(host) ?? 0) > now,
    rememberBlocked: (host, now) => {
      const until = now + BLOCKED_HOST_MS;
      blocked.set(host, until);
      rows.setIaSaveMemory("blocked_host", host, until, 0, "");
    },
    hostPausedUntil: (host, now) => ((paused.get(host) ?? 0) > now ? paused.get(host)! : 0),
    pauseHost: (host, until) => {
      paused.set(host, until);
      rows.setIaSaveMemory("host_pause", host, until, 0, "");
    },
    urlToday: (key, now) => {
      const row = urls.get(hash(key));
      return row && row.day === dayOf(now) ? row.n : 0;
    },
    noteUrl: (key, now) => {
      const id = hash(key);
      const row = urls.get(id);
      const n = (row && row.day === dayOf(now) ? row.n : 0) + 1;
      urls.set(id, { day: dayOf(now), n });
      rows.setIaSaveMemory("url_day", id, 0, n, dayOf(now));
    },
    stoppedUntil: (now) => (stop > now ? stop : 0),
    stopUntil: (until) => {
      stop = Math.max(stop, until);
      rows.setIaSaveMemory("route_stop", "", stop, 0, "");
    },
    keysRejected: () => rejected,
    // Not kept: the keys are read from the `.env` at a restart, so a restart is when the owner has entered new ones, and the rejection must not outlive it.
    rejectKeys: () => {
      rejected = true;
    },
  };
}
