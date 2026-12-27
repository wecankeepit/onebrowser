/**
 * Granted CDP sessions, plan section 7.
 *
 * A session is what ties a consumer's WebSocket to a profile, so that traffic
 * can be counted, logged, and cut off. It is deliberately in memory: a session
 * cannot outlive the daemon that proxies it, so persisting one would only
 * describe something that no longer exists.
 */

/** Section 7: repeated violations from one session close that session. */
export const VIOLATION_LIMIT = 3;

export interface Session {
  id: string;
  profile: string;
  /** The URL the session was granted for, kept for the event log. */
  url: string;
  /** Address the grant came from, so a denial names who caused it. */
  caller: string;
  created_at: string;
  closed_at: string | null;
  closed_reason: string | null;
  violations: number;
  /** True while a proxy WebSocket is attached. */
  connected: boolean;
}

export function sessionId(at: number = Date.now()): string {
  const time = at.toString(36);
  const random = Math.floor(Math.random() * 36 ** 6)
    .toString(36)
    .padStart(6, "0");
  return `s_${time}${random}`;
}

export class SessionRegistry {
  #sessions = new Map<string, Session>();

  create(input: { profile: string; url: string; caller: string }): Session {
    const session: Session = {
      id: sessionId(),
      profile: input.profile,
      url: input.url,
      caller: input.caller,
      created_at: new Date().toISOString(),
      closed_at: null,
      closed_reason: null,
      violations: 0,
      connected: false,
    };
    this.#sessions.set(session.id, session);
    return session;
  }

  get(id: string): Session | undefined {
    return this.#sessions.get(id);
  }

  /** The session, but only while it is still usable. */
  open(id: string): Session | undefined {
    const session = this.#sessions.get(id);
    return session && !session.closed_at ? session : undefined;
  }

  close(id: string, reason: string): Session | undefined {
    const session = this.#sessions.get(id);
    if (!session || session.closed_at) return undefined;
    session.closed_at = new Date().toISOString();
    session.closed_reason = reason;
    session.connected = false;
    return session;
  }

  openForProfile(profile: string): Session[] {
    return [...this.#sessions.values()].filter((s) => !s.closed_at && s.profile === profile);
  }

  activeCount(profile: string): number {
    return this.openForProfile(profile).length;
  }

  /**
   * The session a profile's current activity most likely belongs to: the newest
   * open one. The daemon's own CDP connection sees a navigation on a profile,
   * not on a session, so this is a guess — and exactly right in the usual case
   * of one consumer at a time.
   */
  currentSession(profile: string): Session | undefined {
    const open = this.openForProfile(profile);
    return open[open.length - 1];
  }

  /**
   * Attribute a violation to the profile's most recent open session.
   *
   * Enforcement sees a navigation on a profile, not on a session: the daemon's
   * own CDP connection cannot tell which consumer moved a tab. The newest open
   * session is the best available guess, and when there is only one — the usual
   * case — it is exactly right.
   */
  recordViolation(profile: string): { session: Session; closed: boolean } | null {
    const session = this.currentSession(profile);
    if (!session) return null;
    session.violations += 1;
    if (session.violations >= VIOLATION_LIMIT) {
      this.close(session.id, "violation_limit");
      return { session, closed: true };
    }
    return { session, closed: false };
  }

  closeAll(reason: string): Session[] {
    const closed: Session[] = [];
    for (const session of this.#sessions.values()) {
      if (session.closed_at) continue;
      this.close(session.id, reason);
      closed.push(session);
    }
    return closed;
  }
}
