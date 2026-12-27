/**
 * A small raw CDP client for the daemon's own connection.
 *
 * Playwright is comfortable and is what the keep-alive and search paths use,
 * but it will not do for enforcement. Enforcement has to be attached to a tab
 * *before* the tab's first navigation leaves, and the only way to guarantee
 * that is `Target.setAutoAttach` with `waitForDebuggerOnStart`, which pauses a
 * new target until the daemon has said it is ready. That needs flat sessions
 * and the ability to address a child session by id, which Playwright's CDPSession
 * does not expose.
 *
 * So the security boundary talks to Chrome directly, and everything else keeps
 * using Playwright.
 */
import { EventEmitter } from "node:events";
import { WebSocket } from "ws";

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  /** Present for events from an attached child session. */
  sessionId?: string;
}

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  /** Named in the failure, because *which call* is the whole diagnosis. */
  method: string;
  /**
   * Which session this call went to, so a detach can reject it.
   *
   * **Not recorded until now**, which is why nothing could match a
   * `Target.detachedFromTarget` to the calls it had just orphaned.
   */
  sessionId: string | undefined;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * How long any CDP call may wait before it is given up on.
 *
 * **Generous on purpose.** This is not a latency budget — callers that need a
 * tighter one bound themselves, as the live view and the recorder do with their
 * own eight seconds. This is the backstop that stops *for ever* being one of
 * the possible durations, and a real CDP call on a loaded machine can take
 * seconds, so a tight default here would turn slowness into failure.
 */
export const CDP_DEFAULT_TIMEOUT_MS = 30_000;

/** Thrown when a CDP call is given up on. Named so callers can tell it apart. */
export class CdpTimeout extends Error {}

type Events = {
  event: [CdpEvent];
  /** The connection is gone, however it went: a socket error ends in this too. */
  close: [];
};

/**
 * Which session a `Target.detachFromTarget` is about.
 *
 * It names its subject in `params`, not in the message's own `sessionId` —
 * the detach is a browser-level call about a child session, which is why a rule
 * written against the message's `sessionId` would have matched nothing.
 */
function sessionOf(params: Record<string, unknown>): string | null {
  const named = params["sessionId"];
  return typeof named === "string" && named ? named : null;
}

/** A detach held back until the navigation on its session is finished. */
interface Held {
  send: () => void;
  drop: () => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * How long a detach may be held back waiting for a navigation to finish.
 *
 * **A deferral with no bound is the same hang in a new coat** — the whole
 * defect being repaired is a wait that could not fail. When this fires the
 * detach is *sent anyway*: a session held open for ever is worse than a
 * navigation orphaned late, and sending is what the client did before this rule
 * existed, so the bound degrades to the old behaviour rather than to something
 * new.
 *
 * Equal to the default call timeout on purpose. A navigation Chrome has not
 * answered in thirty seconds has already failed its own caller, so nothing is
 * still waiting on it to succeed.
 */
export const DETACH_DEFERRAL_MS = CDP_DEFAULT_TIMEOUT_MS;

export class CdpClient extends EventEmitter<Events> {
  #socket: WebSocket | null = null;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #closed = false;
  #lost: string | null = null;
  #timeoutMs = CDP_DEFAULT_TIMEOUT_MS;

  /**
   * Which sessions have a `Page.navigate` Chrome has not answered yet, and the
   * detaches waiting on them. See `#deferDetach`.
   */
  #navigating = new Map<string, Set<number>>();
  #waitingToDetach = new Map<string, Held[]>();

  /**
   * **A wait that cannot fail is a hang, and every bounded wait in this daemon
   * ran on a client that bounded nothing.**
   *
   * The rule was written twice in this repository — in the reading fetch's read
   * loop and in the live view's own guard — and both of them, and the other
   * forty-three call sites, parked their promise here where it settled only
   * when Chrome answered. `#pending` drained on socket close and nowhere else,
   * so **an unanswered id on an open socket waited for ever.**
   *
   * Measured rather than argued, by worker two: `Page.enable` is deferred until
   * a navigation commits, and **if the navigation never commits it never
   * answers** — no error, no detach, the session simply held. That is the eight
   * second wedge a live view met, and it is the call M28 will make on every
   * address the owner types.
   */
  constructor(options: { timeoutMs?: number } = {}) {
    super();
    if (options.timeoutMs !== undefined) this.#timeoutMs = options.timeoutMs;
  }

  async connect(url: string, timeoutMs = 10_000): Promise<void> {
    const socket = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
    this.#socket = socket;
    // Listened to from the first moment: an error nothing hears ends the process. A Chrome that sends a bad frame or resets ends this connection
    // alone, and at once (`ws` would wait half a minute for a closing frame it no longer reads); the "close" that follows says it is gone.
    socket.on("message", (data) => this.#onMessage(String(data)));
    socket.on("close", () => {
      this.#closed = true;
      for (const [, pending] of this.#pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error("the CDP connection closed"));
      }
      this.#pending.clear();
      /**
       * A held detach on a dead socket has nowhere to go, and a session on a
       * dead connection is gone by definition — so they are dropped rather than
       * left to fire their bound into a closed socket half a minute later.
       */
      for (const sessionId of [...this.#waitingToDetach.keys()]) this.#sessionGone(sessionId);
      this.#navigating.clear();
      this.emit("close");
    });
    socket.on("error", (error) => {
      this.#lost = error.message;
      socket.terminate();
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP connect to ${url} timed out`)), timeoutMs);
      socket.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  get connected(): boolean {
    return !this.#closed && this.#socket?.readyState === WebSocket.OPEN;
  }

  /** The socket's own words for the error that ended the connection, or null. */
  get lost(): string | null {
    return this.#lost;
  }

  close(): void {
    this.#closed = true;
    try {
      this.#socket?.close();
    } catch {
      /* already gone */
    }
    this.#socket = null;
  }

  /** Send a command, optionally to an attached child session. */
  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    if (!this.connected) return Promise.reject(new Error("the CDP connection is not open"));
    const id = this.#nextId++;
    const message: Record<string, unknown> = { id, method, params };
    if (sessionId) message["sessionId"] = sessionId;

    const began = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // Dropped from the map first: a timed-out call must not also be settled
        // by a reply that arrives afterwards.
        this.#pending.delete(id);
        reject(new CdpTimeout(`no answer to ${method} in ${Date.now() - began}ms`));
      }, this.#timeoutMs);
      // Node must not be held awake by a call nobody is waiting on any more.
      timer.unref?.();

      const transmit = () => {
        // A held detach can be let go after `close()` has dropped the socket.
        if (!this.#socket) return reject(new Error("the CDP connection closed"));
        this.#pending.set(id, { resolve, reject, method, sessionId, timer });
        if (method === "Page.navigate" && sessionId) this.#noteNavigating(sessionId, id);
        this.#socket.send(JSON.stringify(message), (error) => {
          if (!error) return;
          clearTimeout(timer);
          this.#pending.delete(id);
          if (sessionId) this.#doneNavigating(sessionId, id);
          reject(error);
        });
      };

      /**
       * **A detach must follow the navigation, not the caller.**
       *
       * `Target.detachFromTarget` on a session with a `Page.navigate` Chrome
       * has not answered tears the navigation down mid-flight: the caller's
       * promise is rejected here and the navigation goes on running there, on a
       * session that no longer exists. Afterwards a fresh attach to that target
       * can be handed a session that never answers — eight seconds of nothing,
       * target still alive, which is the failure this repairs.
       *
       * Held here rather than at the seven call sites because one of them is
       * **concurrent**: the owner types an address and puts the tablet down,
       * and the navigate and the close are two separate socket events. No
       * `finally` can order those. `#pending` already knows which session every
       * call belongs to, so this is the one place that can.
       *
       * The caller's own bound still rejects the caller on its own schedule —
       * that contract does not change. What changes is when the bytes go out.
       */
      const detaching = method === "Target.detachFromTarget" ? sessionOf(params) : null;
      if (detaching && this.#navigating.has(detaching)) {
        this.#deferDetach(detaching, transmit, () => {
          clearTimeout(timer);
          resolve({});
        });
        return;
      }

      transmit();
    });
  }

  /** Remember that Chrome owes us an answer for a navigation on this session. */
  #noteNavigating(sessionId: string, id: number): void {
    const ids = this.#navigating.get(sessionId) ?? new Set<number>();
    ids.add(id);
    this.#navigating.set(sessionId, ids);
  }

  /**
   * That navigation is finished — answered, refused, or timed out — so any
   * detach held for this session may go.
   */
  #doneNavigating(sessionId: string, id: number): void {
    const ids = this.#navigating.get(sessionId);
    if (!ids?.delete(id)) return;
    if (ids.size > 0) return;
    this.#navigating.delete(sessionId);
    for (const held of this.#waitingToDetach.get(sessionId) ?? []) {
      clearTimeout(held.timer);
      held.send();
    }
    this.#waitingToDetach.delete(sessionId);
  }

  /** The session itself is gone, so a detach for it has nothing left to do. */
  #sessionGone(sessionId: string): void {
    this.#navigating.delete(sessionId);
    for (const held of this.#waitingToDetach.get(sessionId) ?? []) {
      clearTimeout(held.timer);
      held.drop();
    }
    this.#waitingToDetach.delete(sessionId);
  }

  #deferDetach(sessionId: string, send: () => void, drop: () => void): void {
    const timer = setTimeout(() => {
      // Bounded, and the bound sends: see DETACH_DEFERRAL_MS.
      this.#waitingToDetach.set(
        sessionId,
        (this.#waitingToDetach.get(sessionId) ?? []).filter((h) => h.send !== send),
      );
      send();
    }, DETACH_DEFERRAL_MS);
    timer.unref?.();
    this.#waitingToDetach.set(sessionId, [
      ...(this.#waitingToDetach.get(sessionId) ?? []),
      { send, drop, timer },
    ]);
  }

  #onMessage(raw: string): void {
    let message: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
      result?: Record<string, unknown>;
      error?: { message: string; code?: number };
    };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;

    if (typeof message.id === "number") {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.#pending.delete(message.id);
      if (pending.sessionId) {
        /**
         * **"Session with given id not found" means gone, not merely failed.**
         * A detach waiting on that session has nothing left to detach, so it is
         * dropped rather than sent — sending it would earn the same error.
         */
        if (message.error && /not found/i.test(message.error.message)) this.#sessionGone(pending.sessionId);
        else this.#doneNavigating(pending.sessionId, message.id);
      }
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result ?? {});
      return;
    }

    /**
     * **A detached session's outstanding calls are known dead, not merely
     * late.**
     *
     * Chrome sends no reply for them, ever, so without this they sit until the
     * bound above gives up — correct, but thirty seconds later and reported as
     * a timeout, which is a different and less useful sentence than *the
     * session went away.*
     *
     * The bound is the primary repair and this is the belt: worker two measured
     * that the wedge we actually met came with **no detach at all**, so this
     * covers a case that is real and was not the one biting us.
     */
    if (message.method === "Target.detachedFromTarget") {
      const gone = (message.params ?? {})["sessionId"];
      if (typeof gone === "string") {
        this.#sessionGone(gone);
        for (const [id, pending] of [...this.#pending]) {
          if (pending.sessionId !== gone) continue;
          clearTimeout(pending.timer);
          this.#pending.delete(id);
          /**
           * **The id, because "a session" is not identifying.** The record has
           * carried `sessionId` since it was added to reject on detach; not
           * printing it meant a detach here and an attach a tenth of a second
           * later could not be told apart from a detach of *the same session*
           * the attach then handed back. That is the question, and the answer
           * was already in hand.
           */
          pending.reject(new CdpTimeout(`the session for ${pending.method} was detached (session ${gone})`));
        }
      }
    }

    if (message.method) {
      this.emit("event", {
        method: message.method,
        params: message.params ?? {},
        ...(message.sessionId ? { sessionId: message.sessionId } : {}),
      });
    }
  }
}
