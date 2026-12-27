/**
 * The recorder: what it puts in somebody's page, and what it lets out.
 *
 * Driven by a fake CDP, so the properties that matter — *injected where the
 * page cannot see it*, *scrubbed before stored*, *stopped on every exit* — are
 * asserted without a browser. Whether rrweb records from an isolated world at
 * all is a question about Chrome and was measured in one; this file is about
 * the flow around it.
 */
import { describe, expect, it } from "vitest";
import { MAX_EVENTS, RecorderTimeout, startRecording } from "../src/reading/record.ts";
import { createScrubber } from "../src/reading/scrub.ts";

const OURS = "/api/reading/s/item/";

function session() {
  let n = 0;
  return { scrubber: createScrubber({ rewrite: () => `${OURS}${++n}`, ours: OURS }) };
}

interface Call {
  method: string;
  params: Record<string, unknown>;
}

/** A CDP that records what it was asked and answers plausibly. */
function fakeCdp(options: { emit?: unknown[]; failOn?: string } = {}) {
  const calls: Call[] = [];
  let drained = false;
  const cdp = {
    calls,
    async send(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (options.failOn === method) throw new Error(`${method} refused`);
      if (method === "Target.attachToTarget") return { sessionId: "S1" };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 42 };
      if (method === "Runtime.evaluate") {
        const expression = String(params["expression"] ?? "");
        if (expression.includes("splice(0)")) {
          // One batch, then empty — as a real drain behaves.
          if (drained) return { result: { value: "[]" } };
          drained = true;
          return { result: { value: JSON.stringify(options.emit ?? []) } };
        }
        return { result: { value: "ok" } };
      }
      return {};
    },
  };
  return cdp;
}

const start = (cdp: ReturnType<typeof fakeCdp>, extra: Record<string, unknown> = {}) =>
  startRecording({
    cdp,
    targetId: "T1",
    session: session(),
    bundle: "/* rrweb */",
    drainIntervalMs: 5,
    ...extra,
  });

describe("where the recorder is injected", () => {
  /**
   * **The publisher must not be able to see that it is being recorded.** An
   * isolated world shares the DOM and not the globals, so `window.rrweb` never
   * exists in the page's context. A main-world injection would put a global on
   * their page — observable by looking, and beyond the `MutationObserver` bound
   * this is held to.
   */
  it("creates an isolated world and evaluates only in it", async () => {
    const cdp = fakeCdp();
    const recording = await start(cdp);
    await recording.stop();

    const world = cdp.calls.find((c) => c.method === "Page.createIsolatedWorld");
    expect(world, "no isolated world was created").toBeDefined();
    expect(world!.params["worldName"]).toBe("onebrowser-reading");
    expect(world!.params["grantUniveralAccess"], "no reaching into other origins").toBe(false);

    const evaluations = cdp.calls.filter((c) => c.method === "Runtime.evaluate");
    expect(evaluations.length).toBeGreaterThan(0);
    for (const call of evaluations) {
      expect(
        call.params["contextId"],
        "an evaluation without a contextId runs in the page's own world",
      ).toBe(42);
    }
  });

  it("names the page rather than taking whichever target answers first", async () => {
    const cdp = fakeCdp();
    const recording = await start(cdp);
    await recording.stop();
    const attach = cdp.calls.find((c) => c.method === "Target.attachToTarget");
    expect(attach!.params["targetId"]).toBe("T1");
  });
});

describe("what the recorder lets out", () => {
  /**
   * The assertion that cannot be fooled by a walker which did not look: the
   * stored bytes, not the checker that mirrors the walker.
   */
  it("scrubs every event before it is stored, asserted on the bytes", async () => {
    const cdp = fakeCdp({
      emit: [
        { type: 4, data: { href: "https://publisher.invalid/article", width: 1, height: 1 } },
        {
          type: 2,
          data: {
            node: {
              tagName: "img",
              id: 3,
              attributes: { src: "https://publisher.invalid/pic.png" },
              childNodes: [],
            },
          },
        },
      ],
    });
    const recording = await start(cdp);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await recording.stop();

    const stored = JSON.stringify(recording.events());
    expect(stored, "a publisher address reached the buffer").not.toContain("publisher.invalid");
    expect(stored, "and the assets became ours").toContain(OURS);
    expect(recording.events().length).toBe(2);
  });

  it("offers no way to reach the unscrubbed stream", async () => {
    const cdp = fakeCdp({ emit: [{ type: 4, data: { href: "https://publisher.invalid/a" } }] });
    const recording = await start(cdp);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await recording.stop();
    // The shape of the returned object is the guarantee: one accessor, scrubbed.
    expect(Object.keys(recording).sort()).toEqual(["events", "recording", "stop", "truncated"]);
  });

  it("stops growing rather than holding a tablet's worth of memory", async () => {
    const many = Array.from({ length: MAX_EVENTS + 5 }, () => ({ type: 3, data: { source: 0 } }));
    const cdp = fakeCdp({ emit: many });
    const recording = await start(cdp);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await recording.stop();
    expect(recording.events().length).toBe(MAX_EVENTS);
    expect(recording.truncated, "and says so rather than silently dropping").toBe(true);
  });
});

describe("stopping, on every path", () => {
  it("detaches, and is idempotent", async () => {
    const cdp = fakeCdp();
    const recording = await start(cdp);
    expect(recording.recording).toBe(true);

    await recording.stop();
    await recording.stop();

    expect(recording.recording).toBe(false);
    const detaches = cdp.calls.filter((c) => c.method === "Target.detachFromTarget");
    expect(detaches.length, "stopped twice, detached once").toBe(1);
  });

  /**
   * A failure while starting must not leave a recorder running in somebody's
   * page. The same one-path-out rule the live view now has, for the same
   * reason: the exit somebody adds next has to go through it too.
   */
  it("goes through stop when starting fails, so nothing is left behind", async () => {
    const cdp = fakeCdp({ failOn: "Page.createIsolatedWorld" });
    await expect(start(cdp)).rejects.toThrow();
    const detaches = cdp.calls.filter((c) => c.method === "Target.detachFromTarget");
    expect(detaches.length, "the session was not released").toBe(1);
  });

  it("names the call when one does not answer", async () => {
    const cdp = {
      async send(method: string): Promise<Record<string, unknown>> {
        if (method === "Target.attachToTarget") return { sessionId: "S1" };
        if (method === "Page.enable") return new Promise<Record<string, unknown>>(() => {}); // never answers
        return {};
      },
    };
    await expect(
      startRecording({
        cdp,
        targetId: "T1",
        session: session(),
        bundle: "",
        drainIntervalMs: 5,
        // Bounded small: proving a bound works should not cost the suite the
        // bound itself.
        callTimeoutMs: 40,
      }),
    ).rejects.toThrow(RecorderTimeout);
  });
});
