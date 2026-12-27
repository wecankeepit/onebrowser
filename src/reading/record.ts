/**
 * M27: recording a page the profile is already showing.
 *
 * **A recording is a borrowed page in somebody's room.** The daemon injects a
 * recorder into a tab the owner may be looking at, on a site that did not
 * ask to be recorded, and the rules follow from that rather than from
 * convenience: observe, never alter; stop on every exit; and be invisible to
 * the page while doing it.
 *
 * ## Why an isolated world, measured rather than assumed
 *
 * `Page.createIsolatedWorld` gives a JavaScript context that **shares the DOM
 * and not the globals**. Measured on rrweb 2.1.4 in Chrome:
 *
 * ```
 * rrweb in the isolated world: object      visible to the PAGE: undefined
 * events: Meta, FullSnapshot, Mutation(source 0)
 * incremental sources seen: [0]            <- no 13 (StyleSheetRule)
 * ```
 *
 * **The publisher cannot see that it is being recorded by looking**, because
 * `window.rrweb` does not exist in its world. A main-world injection would put
 * a global on the page — observable, and beyond the "nothing more than a
 * `MutationObserver`" bound this is held to.
 *
 * **And the cost is real and is stated rather than discovered later.** rrweb
 * patches `CSSStyleSheet.prototype.insertRule` to catch stylesheet changes, and
 * a patch applied in the isolated world does not reach the page's prototype. So
 * **CSS inserted by script after load does not mirror** — the same shape as
 * canvas in Decision 3: a capability given up on purpose, named here, rather
 * than a gap found by somebody in six weeks.
 *
 * DOM mutations are unaffected: `MutationObserver` watches the shared DOM, so
 * text changes, lazily-assigned `src` attributes and appended nodes all arrive.
 *
 * ## Nothing leaves without going through the scrub
 *
 * Every event is scrubbed **as it is drained**, before it is stored anywhere,
 * and the buffer holds only scrubbed events. There is deliberately no accessor
 * for the raw ones: a second path to the unscrubbed stream is a second thing
 * that has to be got right for ever.
 */
import type { ReadingSession } from "./sessions.ts";

/** The slice of CDP this needs, so the flow can be tested without a browser. */
export interface CdpLike {
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
}

/**
 * How long any one CDP call in this path may take before it is given up on.
 *
 * `CdpClient.send` parks a promise until Chrome answers and drains only on
 * socket close, so an unanswered id waits for ever — the defect that made a
 * live view hold a profile in silence. Every call here is bounded and the
 * failure names the call, for the same reason it does there.
 */
export const RECORD_CALL_TIMEOUT_MS = 8_000;

/** How often the isolated world's buffer is drained. */
export const DRAIN_INTERVAL_MS = 1_000;

/**
 * The most events one session will hold.
 *
 * A reading session is one article. A page that produces more than this is
 * either hostile or is not an article, and either way the answer is to stop
 * growing rather than to keep a tablet's worth of memory on a machine that
 * swaps.
 */
export const MAX_EVENTS = 20_000;

export interface Recording {
  /** Scrubbed events, oldest first. Never the raw ones — there is no accessor. */
  events(): readonly unknown[];
  /** True until `stop()` has run. */
  readonly recording: boolean;
  /** Idempotent, and every exit path goes through it. */
  stop(): Promise<void>;
  /** Set when the page produced more than `MAX_EVENTS` and recording halted. */
  readonly truncated: boolean;
}

/** Thrown when a CDP call in the recording path does not answer. */
export class RecorderTimeout extends Error {}

const TIMED_OUT = Symbol("the bound fired");

async function bounded<T>(what: string, work: Promise<T>, withinMs = RECORD_CALL_TIMEOUT_MS): Promise<T> {
  const began = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(TIMED_OUT), withinMs);
      }),
    ]);
  } catch (error) {
    if (error !== TIMED_OUT) throw error;
    throw new RecorderTimeout(`no answer to ${what} in ${Date.now() - began}ms`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The name the recorder's buffer takes **in the isolated world only**.
 *
 * It is not on the page's `window` and a publisher cannot read it. The name is
 * still deliberately ours rather than something generic, so anybody who does
 * find it in a debugger knows whose it is and what it is for.
 */
export const BUFFER = "__onebrowserReading";

/** The script that starts rrweb, evaluated in the isolated world. */
function startScript(): string {
  return `
    globalThis.${BUFFER} = { events: [], stop: null };
    globalThis.${BUFFER}.stop = rrweb.record({
      emit: (event) => { globalThis.${BUFFER}.events.push(event); },
      /**
       * Inlined so a stylesheet is one fetch the tablet does not make, and the
       * CSS lands where the scrub can see it.
       */
      inlineStylesheet: true,
      /** Deliberately off: canvas does not mirror. See Decision 3. */
      recordCanvas: false,
      /** We are not the page's error reporter; a throw here must not surface to it. */
      errorHandler: () => true,
    });
    "started"
  `;
}

/** Drain and clear, in one evaluation, so nothing is seen twice or lost between calls. */
function drainScript(): string {
  return `JSON.stringify((globalThis.${BUFFER}?.events ?? []).splice(0))`;
}

export interface StartRecordingOptions {
  cdp: CdpLike;
  /** The page being read, named by the caller — never guessed from tab order. */
  targetId: string;
  /** Supplies the scrubber, and is where the item ids come from. */
  session: Pick<ReadingSession, "scrubber">;
  /** rrweb's browser bundle, read once by the caller rather than per recording. */
  bundle: string;
  /**
   * Told when a drain fails.
   *
   * **The first version swallowed them** — `void drain().catch(() => {})`, with
   * a comment saying the next one retries. If every drain fails, every one is
   * silent, and a session records nothing while reporting `recording: true`.
   * That is the shape this codebase keeps meeting, written by the person who
   * had spent the day naming it.
   */
  onDrainError?: (error: unknown) => void;
  /** Injected so a test does not wait a real second. */
  drainIntervalMs?: number;
  /**
   * The per-call bound, injected for the same reason — a suite that waits out
   * a real eight-second timeout to prove a timeout works is a suite people
   * start skipping.
   */
  callTimeoutMs?: number;
}

/**
 * Start recording `targetId`, scrubbing everything on the way out.
 *
 * Throws rather than returning null: unlike fetching one asset, a reading
 * session that cannot record has nothing to show, and the caller needs to know
 * why rather than meeting an empty page.
 */
export async function startRecording(options: StartRecordingOptions): Promise<Recording> {
  const { cdp, targetId, session, bundle } = options;
  const within = options.callTimeoutMs ?? RECORD_CALL_TIMEOUT_MS;
  const attached = (await bounded(
    "Target.attachToTarget",
    cdp.send("Target.attachToTarget", { targetId, flatten: true }),
    within,
  )) as { sessionId?: string };
  const sessionId = attached.sessionId;
  if (!sessionId) throw new RecorderTimeout(`could not attach to ${targetId}`);

  const events: unknown[] = [];
  let recording = true;
  let truncated = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const evaluate = async (what: string, expression: string, contextId?: number) => {
    const result = (await bounded(
      what,
      cdp.send(
        "Runtime.evaluate",
        {
          expression,
          returnByValue: true,
          awaitPromise: true,
          ...(contextId === undefined ? {} : { contextId }),
        },
        sessionId,
      ),
      within,
    )) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } };
    if (result.exceptionDetails) {
      throw new RecorderTimeout(`${what} threw in the page: ${result.exceptionDetails.text}`);
    }
    return result.result?.value;
  };

  /** One way out, so the page is never left with a recorder running. */
  const stop = async (): Promise<void> => {
    if (!recording) return;
    recording = false;
    if (timer) clearInterval(timer);
    timer = undefined;
    try {
      // A last drain before the recorder goes, or the final mutations are lost.
      await drain();
      await evaluate("stopping the recorder", `globalThis.${BUFFER}?.stop?.(); "stopped"`, context);
    } catch {
      /* the page may already be gone; the detach below is what matters */
    } finally {
      await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
    }
  };

  let context: number | undefined;

  async function drain(): Promise<void> {
    const raw = await evaluate("draining the recorder", drainScript(), context);
    if (typeof raw !== "string" || raw === "[]") return;
    const batch = JSON.parse(raw) as unknown[];
    for (const event of batch) {
      if (events.length >= MAX_EVENTS) {
        truncated = true;
        return;
      }
      // Scrubbed here and nowhere else, so nothing unscrubbed is ever stored.
      events.push(session.scrubber.scrub(event));
    }
  }

  try {
    await bounded("Page.enable", cdp.send("Page.enable", {}, sessionId), within);
    const tree = (await bounded(
      "Page.getFrameTree",
      cdp.send("Page.getFrameTree", {}, sessionId),
      within,
    )) as {
      frameTree?: { frame?: { id?: string } };
    };
    const frameId = tree.frameTree?.frame?.id;
    if (!frameId) throw new RecorderTimeout("the page has no frame to record");

    const world = (await bounded(
      "Page.createIsolatedWorld",
      cdp.send(
        "Page.createIsolatedWorld",
        { frameId, worldName: "onebrowser-reading", grantUniveralAccess: false },
        sessionId,
      ),
      within,
    )) as { executionContextId?: number };
    context = world.executionContextId;
    if (context === undefined) throw new RecorderTimeout("no isolated world to record in");

    await evaluate("injecting the recorder", bundle, context);
    await evaluate("starting the recorder", startScript(), context);

    timer = setInterval(() => {
      // Must not throw into a timer — but must not be silent either.
      void drain().catch((error: unknown) => options.onDrainError?.(error));
    }, options.drainIntervalMs ?? DRAIN_INTERVAL_MS);
    // Node should not be held awake by a recording nobody is reading.
    timer.unref?.();
  } catch (error) {
    // Every exit through `stop`, including this one.
    await stop();
    throw error;
  }

  return {
    events: () => events,
    get recording() {
      return recording;
    },
    get truncated() {
      return truncated;
    },
    stop,
  };
}
