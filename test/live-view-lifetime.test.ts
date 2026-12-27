/**
 * **Whose lifetime the live-view count belongs to.**
 *
 * `Registry.liveViewAttached` does two things: it counts, and it begins an
 * activity line. `busyForSleep` refuses to sleep a profile with a line
 * running, and `#parkProfile` returns early while a view is open. So a count
 * that is incremented once too often is not a wrong number on a panel — it is
 * **a profile that can never be slept again**, on the machine whose entire
 * memory strategy is sleeping profiles. It would show up as the mini getting
 * slower over a week with nothing in the log to explain it.
 *
 * The window is inside `start()`: the socket's `close` handler is registered
 * first, then the tab list and the attach are awaited. A viewer who goes
 * during those awaits gets `stop()` — which decrements and latches `#closed` —
 * and then `start()` resumes and increments, with `stop()` now idempotent and
 * nobody left to call it.
 *
 * **This is a unit test because the race cannot be reached from outside.** I
 * wrote the e2e version first: open a real socket, close it the instant it
 * opens, assert the profile is still sleepable. **It passed against the
 * unfixed daemon**, because a client's close frame round-trips long after
 * `start()` has finished awaiting a local CDP call. A test that cannot fail on
 * the broken code is a claim about a test, so it was replaced by this one,
 * which holds the tab list open and drops the socket inside it — the window
 * itself, made deterministic rather than hoped for.
 */
import { describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { CDP_CALL_TIMEOUT_MS, CLEANUP_TIMEOUT_MS, LiveView, type LiveSocket } from "../src/api/live-view.ts";
import type { CdpClient } from "../src/chrome/cdp-client.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

const PROFILE = "nytimes";

/** A CDP client whose tab list does not answer until the test says so. */
class HeldCdp {
  release!: () => void;
  readonly #gate = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  async send(method: string): Promise<unknown> {
    if (method === "Target.getTargets") {
      await this.#gate;
      // No pages: the view goes down its "nothing open" path, which is the
      // shortest way through `start()` and touches no tab.
      return { targetInfos: [] };
    }
    return {};
  }

  on(): void {}
  off(): void {}
}

/** A socket that can be dropped mid-flight, the way a tablet going to sleep does. */
class FakeSocket implements LiveSocket {
  readyState = 1;
  readonly sent: string[] = [];
  readonly #listeners = new Map<string, Array<() => void>>();

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.drop();
  }

  on(event: string, listener: (...args: never[]) => void): unknown {
    const existing = this.#listeners.get(event) ?? [];
    existing.push(listener as () => void);
    this.#listeners.set(event, existing);
    return this;
  }

  /** The viewer goes: state changes **and** the event fires, as a real one does. */
  drop(): void {
    this.readyState = 3;
    for (const listener of this.#listeners.get("close") ?? []) listener();
  }
}

function build(): { registry: Registry; store: Store } {
  const store = new Store(":memory:");
  const registry = new Registry({
    config: parseConfig(yaml(baseConfig())),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  return { registry, store };
}

describe("a viewer that goes while the daemon is still choosing a tab", () => {
  it("leaves no live view counted, and no activity line behind", async () => {
    const { registry, store } = build();
    const cdp = new HeldCdp();
    const socket = new FakeSocket();

    const view = new LiveView({
      registry,
      logger: pino({ level: "silent" }),
      client: cdp as unknown as CdpClient,
      socket,
      profile: PROFILE,
      readOnly: false,
    });

    const started = view.start();
    // Let `start()` reach the awaited tab list. The close handler is registered
    // by now; the tab list is not going to answer yet.
    await Promise.resolve();

    socket.drop();
    cdp.release();
    await started;

    expect(
      registry.activity.lines(PROFILE).map((line) => line.label),
      "the view was counted after it had already stopped, so its activity line never ends",
    ).toEqual([]);
    expect(registry.hasLiveView(PROFILE)).toBe(false);
    // The consequence, asserted rather than left to be inferred from the cause:
    // a leaked line is what makes this sentence non-null for ever.
    expect(registry.busyForSleep(PROFILE)).toBeNull();

    store.close();
  });

  it("still counts a viewer that stays, so the fix did not simply stop counting", async () => {
    const { registry, store } = build();
    const cdp = new HeldCdp();
    const socket = new FakeSocket();

    const view = new LiveView({
      registry,
      logger: pino({ level: "silent" }),
      client: cdp as unknown as CdpClient,
      socket,
      profile: PROFILE,
      readOnly: false,
    });

    const started = view.start();
    cdp.release();
    await started;

    expect(registry.hasLiveView(PROFILE)).toBe(true);
    expect(registry.busyForSleep(PROFILE)).toContain(PROFILE);

    await view.stop("done");
    expect(registry.hasLiveView(PROFILE)).toBe(false);
    expect(registry.busyForSleep(PROFILE)).toBeNull();

    store.close();
  });
});

/**
 * **A CDP call that never answers.**
 *
 * `CdpClient.send` parks its promise in `#pending` and settles it only when
 * Chrome replies; `#pending` drains on socket close and nowhere else. So an
 * unanswered id on an open socket waits for ever, and `start()` — a chain of
 * such calls — could leave a viewer connected, holding the driver claim, told
 * nothing, indefinitely. On a tablet: a page that says connecting and never
 * moves, and a second attempt told somebody else is driving.
 *
 * This is the case the e2e could only produce by accident, at load, two runs in
 * five. Here the tab list simply never answers, which is the same thing said on
 * purpose.
 */
describe("a CDP call that never answers", () => {
  it("gives up, and the reason names the call and how long it waited", async () => {
    vi.useFakeTimers();
    try {
      const { registry, store } = build();
      const socket = new FakeSocket();
      const view = new LiveView({
        registry,
        logger: pino({ level: "silent" }),
        // Constructed and never released: the tab list does not answer, ever.
        client: new HeldCdp() as unknown as CdpClient,
        socket,
        profile: PROFILE,
        readOnly: false,
      });

      const failure = view.start().then(
        () => null,
        (error: unknown) => error as Error,
      );
      await vi.advanceTimersByTimeAsync(CDP_CALL_TIMEOUT_MS + 100);
      const error = await failure;

      expect(error, "start() resolved; an unanswered CDP call did not fail it").not.toBeNull();
      /**
       * **Named, not merely bounded.** A bounded wait that fails anonymously
       * replaces one silence with a quieter one — we still could not tell a
       * wedged reply from a slow one, which is exactly the distinction that was
       * unavailable while chasing this. The method and the elapsed time are
       * what make the next occurrence self-diagnosing.
       */
      expect(error!.message).toContain("Target.getTargets");
      expect(error!.message).toMatch(/in \d+ms/);

      // And the view lets go of everything, through the one exit.
      await view.stop(error!.message);
      expect(registry.activity.lines(PROFILE)).toEqual([]);
      expect(registry.hasLiveView(PROFILE)).toBe(false);
      expect(registry.busyForSleep(PROFILE)).toBeNull();

      store.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * **A reply that will never come, told apart from one that is late.**
 *
 * `CdpClient.#pending` is keyed by message id with no record of which session a
 * call belongs to, and nothing handles `Target.detachedFromTarget`. So when a
 * target is destroyed with a call to its session in flight, Chrome never sends
 * that id a response and nothing can match the detach to the outstanding call:
 * it waits for ever on a browser socket that stays open. **That is not a slow
 * Chrome — it is a reply that does not exist.**
 *
 * A timeout alone cannot say which, and "busy" and "gone" want different
 * repairs: one is a bound, the other is rejecting a detached session's pending
 * calls. So the failure asks.
 */
describe("a call whose target has been destroyed", () => {
  it("says the target is gone, rather than only how long it waited", async () => {
    vi.useFakeTimers();
    try {
      const { registry, store } = build();
      /**
       * The tab list answers — and answers that the tab is not there any more —
       * while the attach to it never will. That is the shape of the race: the
       * browser is fine, this target is not.
       */
      /**
       * The tab list answers; the attach to it never will. The browser is fine
       * — this target is not, which is the shape of the race.
       *
       * A closure counts the calls rather than `this`: an object literal's
       * `this` types as `{}`, and `vitest` would have run this happily while
       * `tsc` refused it. **A fake that only the runner accepts is a fake the
       * next person cannot typecheck.**
       */
      let tabListCalls = 0;
      const client = {
        on(): void {},
        off(): void {},
        async send(method: string): Promise<unknown> {
          if (method === "Target.getTargets") {
            tabListCalls += 1;
            // Chosen on the first look; gone by the time the failure asks.
            return tabListCalls === 1
              ? { targetInfos: [{ targetId: "T1", type: "page", title: "", url: "https://example.test/" }] }
              : { targetInfos: [] };
          }
          if (method === "Target.attachToTarget") return new Promise(() => {});
          return {};
        },
      };

      const view = new LiveView({
        registry,
        logger: pino({ level: "silent" }),
        client: client as unknown as CdpClient,
        socket: new FakeSocket(),
        profile: PROFILE,
        readOnly: false,
      });

      const failure = view.start().then(
        () => null,
        (error: unknown) => error as Error,
      );
      // Past the call bound, and past the two seconds the diagnosis is allowed.
      await vi.advanceTimersByTimeAsync(CDP_CALL_TIMEOUT_MS + 2_500);
      const error = await failure;

      expect(error, "start() resolved; an unanswered CDP call did not fail it").not.toBeNull();
      /**
       * **Named, not merely bounded.** A bounded wait that fails anonymously
       * replaces one silence with a quieter one — we still could not tell a
       * wedged reply from a slow one, which is exactly the distinction that was
       * unavailable while chasing this. The method and the elapsed time are
       * what make the next occurrence self-diagnosing.
       */
      expect(error!.message).toContain("Target.attachToTarget");
      /**
       * **The discriminating half.** Without it the message says only how long
       * it waited, and "Chrome is busy" and "the reply does not exist" read
       * identically — the distinction that cost this evening several detours,
       * and which wants two different repairs.
       */
      expect(error!.message).toContain("(target id gone)");

      store.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * **A close the browser cannot swallow.**
 *
 * `stop()` used to run three CDP calls before it recorded `live.closed` and
 * closed the socket — on a client whose not answering is very often *why*
 * `stop()` was called. Measured on 16 September: `#openView` wedged on
 * `Page.enable` for its full 8s bound, `start()` rejected, the route's catch
 * called `stop()`, and `stop()` wedged in the same client. No `live.closed` was
 * written and the socket was never closed. The viewer sat open and silent for
 * ever — on the tablet, a live view that dies with a spinner and no word.
 *
 * A unit test because the trigger is a browser that stops answering mid-attach,
 * which no e2e run can be asked to produce on demand. The fake produces exactly
 * it: the attach succeeds, so there is a session to clean up, and everything
 * after it hangs.
 */
describe("a close the browser cannot swallow", () => {
  /** Attaches, then never answers again — the shape the 8s `Page.enable` had. */
  class DeadAfterAttach {
    async send(method: string): Promise<unknown> {
      if (method === "Target.getTargets") {
        return { targetInfos: [{ targetId: "T1", type: "page", url: "https://example.org/", title: "t" }] };
      }
      if (method === "Target.attachToTarget") return { sessionId: "S1" };
      // Fails fast so `start()` rejects without waiting out its own bound; the
      // session is already set by then, which is what gives `stop()` work to do.
      if (method === "Page.enable") throw new Error("the session for Page.enable was detached");
      return new Promise(() => {
        /* never answers, exactly as the wedged client did */
      });
    }

    on(): void {}
    off(): void {}
  }

  class TimedSocket extends FakeSocket {
    closedAt: number | null = null;
    override close(): void {
      this.closedAt ??= Date.now();
      super.close();
    }
  }

  it("tells the viewer and the log before it touches the browser", async () => {
    const { registry, store } = build();
    const socket = new TimedSocket();
    const view = new LiveView({
      registry,
      logger: pino({ level: "silent" }),
      client: new DeadAfterAttach() as unknown as CdpClient,
      socket,
      profile: PROFILE,
      readOnly: false,
    });

    await view.start().catch(() => undefined);
    const began = Date.now();
    await view.stop("no answer to Page.enable in 8001ms");
    const took = Date.now() - began;

    const closed = registry.store
      .recentEvents(50)
      .filter((event) => event.type === "live.closed" && event.profile === PROFILE);
    expect(closed.length, "the close was never recorded, so the log has a view that never ended").toBe(1);
    expect(closed[0]!.msg).toContain("no answer to Page.enable");

    expect(socket.closedAt, "the viewer was never told; it is still sitting there").not.toBeNull();
    expect(
      socket.closedAt! - began,
      "the viewer waited on the browser before being told, which is the defect",
    ).toBeLessThan(500);

    // And the tidy-up cannot hold the close open: three bounded steps, not a hang.
    expect(took, "a client that does not answer held stop() open").toBeLessThan(
      CLEANUP_TIMEOUT_MS * 3 + 2_000,
    );

    store.close();
  });
});
