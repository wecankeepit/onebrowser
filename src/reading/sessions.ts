/**
 * M27: one reading of one page, and the capability that addresses it.
 *
 * **A client can ask for an item only with a session id it was given**, and the
 * id is random. That is the same reasoning as the item ids one level up: the
 * wire carries what the daemon decided to hand over, never an address a caller
 * composed. A consuming project holds the owner token and could reach the
 * route; it has no session id and no item id, so there is nothing for it to
 * name. **That is the door** — not a second authentication dimension invented
 * for the occasion.
 */
import { randomBytes } from "node:crypto";
import { createItemStore, type ItemStore } from "./items.ts";
import type { Recording } from "./record.ts";
import { createScrubber, type Scrubber } from "./scrub.ts";

export interface ReadingSession {
  readonly id: string;
  /** Whose browser is doing the reading, and therefore whose session fetches. */
  readonly profile: string;
  readonly items: ItemStore;
  readonly scrubber: Scrubber;
  readonly openedAt: number;
  /** Said once: a non-text asset carried a publisher URL. See the route. */
  notedOpaqueUrl: boolean;
  /**
   * The recorder attached to this session's page, if one is running.
   *
   * **Held here because the session owns its lifetime.** A recording that
   * outlives the session it belongs to is a recorder still attached to a
   * publisher's page with nobody reading it — *a borrowed room not put back* —
   * so `close()` stops it, and there is one path out rather than a caller
   * remembering to.
   */
  recording: Recording | null;
  /**
   * When this session last showed a sign of life — a heartbeat, or a request
   * for its events. **The sweep reads this and nothing else**, so a reader who
   * is quietly reading keeps their session and one whose tablet went in a bag
   * loses it.
   */
  lastSeenAt: number;
  /**
   * The tab this session is reading, named rather than guessed.
   *
   * **The asset fetch has to go through the page that referenced the asset**,
   * and "whichever target answers `type === "page"` first" is a fact about tab
   * order — which cost a live view an unexplained failure when the first page
   * target turned out to be `about:blank`, whose opaque origin fails the load
   * outright. The session knows which page it opened on; nothing else has to
   * work it out again.
   */
  targetId: string | null;
  /**
   * **A second secret, and deliberately not the session id.**
   *
   * The mirror's `<img>` elements cannot send a header, so the browser has to
   * authorise itself — and the obvious answer, treating the id in the URL as
   * the capability, would mean **anyone who learns a session id can fetch that
   * session's assets.** Ids travel in the mirror's own DOM, in a tablet's
   * history and in any proxy's log.
   *
   * So the URL names the session and the **cookie proves entitlement to it**.
   * A request to a known session id with no cookie is refused, which is the
   * property a capability URL cannot offer.
   */
  readonly secret: string;
}

export interface ReadingSessions {
  open(profile: string): ReadingSession;
  /**
   * Attach a recorder to an open session. Separate from `open` because
   * starting one needs a browser and opening a session does not: a session is
   * a scrubber and an item store, and it is testable without Chrome.
   */
  attachRecording(id: string, recording: Recording): void;
  /** Mark a session alive: a heartbeat, or a request for its events. */
  touch(id: string): void;
  /**
   * The session already recording `targetId`, if any.
   *
   * One recorder per tab: rrweb tags the DOM nodes it has seen, so a second
   * recorder on the same page emits no usable snapshot and the session would
   * show nothing while reporting that it was recording.
   */
  readingTab(targetId: string): ReadingSession | null;
  /**
   * Close every session unseen for `idleMs`, and return how many.
   *
   * **The layer that depends on no client behaving.** A beacon can be lost, a
   * heartbeat stops when a tablet sleeps, and neither is a promise. This one
   * cannot be wrong, only late — and late by minutes is acceptable where
   * indefinite is not, because what is left attached is a recorder in a
   * publisher's page on a machine that swaps.
   */
  sweep(idleMs: number, now?: number): Promise<number>;
  /** Null for an id that was never issued **and** for one that has closed. */
  get(id: string): ReadingSession | null;
  /**
   * Stops the session's recorder and forgets the session. **Async because
   * stopping is**, and a close that returned before the recorder had let go
   * would be the same "it was true when it returned" mistake in a smaller
   * place.
   */
  close(id: string): Promise<void>;
  readonly size: number;
}

/** Where a session's assets live, and the prefix the scrub treats as ours. */
export function itemPathFor(sessionId: string): string {
  return `/api/reading/${sessionId}/item/`;
}

export function createReadingSessions(): ReadingSessions {
  const open = new Map<string, ReadingSession>();

  return {
    open(profile: string): ReadingSession {
      const id = randomBytes(12).toString("base64url");
      const items = createItemStore();
      const ours = itemPathFor(id);
      const session: ReadingSession = {
        id,
        profile,
        items,
        /**
         * The scrubber and the item store are the same mechanism seen from two
         * sides: the scrubber asks for an id, the store issues it, and the
         * route resolves it. **Built together so they cannot disagree about
         * what `ours` means** — a prefix mismatch would make the pass rewrite
         * its own output for ever.
         */
        scrubber: createScrubber({
          ours,
          rewrite: (url) => {
            const item = items.idFor(url);
            /**
             * Past the cap there is no id to give. The reference is replaced
             * with one that resolves to nothing rather than left pointing at
             * the publisher — **the asset fails to load, which is visible, and
             * the containment holds, which is the property.**
             */
            return item === null ? `${ours}over-cap` : `${ours}${item}`;
          },
        }),
        openedAt: Date.now(),
        notedOpaqueUrl: false,
        recording: null,
        lastSeenAt: Date.now(),
        targetId: null,
        // 32 bytes: this is a bearer secret for one session's assets, and it is
        // never typed by a person, so there is no reason for it to be short.
        secret: randomBytes(32).toString("base64url"),
      };
      open.set(id, session);
      return session;
    },
    get(id: string): ReadingSession | null {
      return open.get(id) ?? null;
    },
    attachRecording(id: string, recording: Recording): void {
      const session = open.get(id);
      if (session) session.recording = recording;
    },
    readingTab(targetId: string): ReadingSession | null {
      for (const session of open.values()) {
        if (session.targetId === targetId && session.recording?.recording) return session;
      }
      return null;
    },
    touch(id: string): void {
      const session = open.get(id);
      if (session) session.lastSeenAt = Date.now();
    },
    async sweep(idleMs: number, now = Date.now()): Promise<number> {
      const stale = [...open.values()].filter((session) => now - session.lastSeenAt >= idleMs);
      for (const session of stale) await this.close(session.id);
      return stale.length;
    },
    async close(id: string): Promise<void> {
      const session = open.get(id);
      // Forgotten first, so a second close cannot double-stop and so a caller
      // racing this one cannot find a session whose recorder is going away.
      open.delete(id);
      await session?.recording?.stop().catch(() => undefined);
    },
    get size() {
      return open.size;
    },
  };
}
