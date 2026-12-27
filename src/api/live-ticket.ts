/**
 * One-time tickets for the live view's WebSocket.
 *
 * A browser cannot set an Authorization header when opening a WebSocket, so
 * the live socket carried the owner token in its query string. That was
 * defensible while everything stayed on loopback and stopped being defensible
 * the moment `tailscale serve` started fronting the daemon: the URL now travels
 * through a proxy, and nobody here knows what Tailscale records about proxied
 * request paths. A token in a URL is a token in whatever wrote that URL down.
 *
 * So the dashboard, which already holds the token in a header, exchanges it for
 * a ticket: a random value good for thirty seconds, for one profile, for one
 * connection. The socket URL carries the ticket. A log that captures it captures
 * something that was already spent by the time the line was written.
 *
 * The CDP proxy keeps `?token=`, deliberately. Its clients are consumers with
 * their own HTTP libraries, which can set headers on the upgrade and mostly do;
 * changing that would be a contract change for someone else's code to fix a
 * problem the live view has because it runs in a browser.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";

/** Long enough to open a socket, short enough that a logged URL is stale. */
export const TICKET_TTL_MS = 30_000;
/** Nothing needs more than a handful outstanding; this bounds a leak. */
export const MAX_OUTSTANDING = 64;

interface Issued {
  profile: string;
  expiresAt: number;
}

export class TicketStore {
  #tickets = new Map<string, Issued>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A ticket for one profile and one connection. */
  issue(profile: string): { ticket: string; expires_in_ms: number } {
    this.#sweep();
    // Oldest first, so a client that asks in a loop cannot push out a ticket
    // someone is about to use by more than its own share.
    while (this.#tickets.size >= MAX_OUTSTANDING) {
      const oldest = this.#tickets.keys().next();
      if (oldest.done) break;
      this.#tickets.delete(oldest.value);
    }
    const ticket = randomBytes(24).toString("base64url");
    this.#tickets.set(ticket, { profile, expiresAt: this.#now() + TICKET_TTL_MS });
    return { ticket, expires_in_ms: TICKET_TTL_MS };
  }

  /**
   * Spend a ticket. False for one that never existed, has expired, was for a
   * different profile, or has already been used once.
   *
   * Deleted before the profile is checked, so a ticket presented at the wrong
   * profile is spent rather than left to be retried at the right one — a
   * ticket that survives being used wrongly is not one-time.
   */
  consume(presented: string | undefined, profile: string): boolean {
    this.#sweep();
    if (!presented) return false;

    // Constant-time against the stored keys: a Map lookup on the presented
    // value would answer "does this exist" at a speed an attacker can measure.
    let found: string | null = null;
    const given = Buffer.from(presented);
    for (const key of this.#tickets.keys()) {
      const stored = Buffer.from(key);
      if (stored.length !== given.length) continue;
      if (timingSafeEqual(stored, given)) found = key;
    }
    if (found === null) return false;

    const issued = this.#tickets.get(found)!;
    this.#tickets.delete(found);
    if (issued.expiresAt <= this.#now()) return false;
    return issued.profile === profile;
  }

  /** For the tests, and for a status line if one is ever wanted. */
  get outstanding(): number {
    this.#sweep();
    return this.#tickets.size;
  }

  #sweep(): void {
    const now = this.#now();
    for (const [ticket, issued] of this.#tickets) {
      if (issued.expiresAt <= now) this.#tickets.delete(ticket);
    }
  }
}

/** The profile a live-socket path names, or null if it is not one. */
export function liveProfileFromPath(path: string): string | null {
  const match = /^\/api\/live\/([^/]+)$/.exec(path);
  if (!match) return null;
  const profile = decodeURIComponent(match[1]!);
  // `/api/live/ticket` is the issuing route, not a profile.
  return profile === "ticket" ? null : profile;
}
