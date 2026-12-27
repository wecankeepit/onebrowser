/**
 * A run asked for from the twin, M40 (plans 289b728 and d4ec37c): the daemon
 * reads `bmoretgifRequests/{id}`, starts the run the request names, and writes
 * its status back. An in-memory store stands in for Firestore; the rules are
 * held by scripts/check-firestore-rules.mjs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { BmoretgifRunner, type AssembleOptions } from "../src/bmoretgif/runner.ts";
import { LEFT_RETRY_MS, REQUEST_FRESH_MS, REQUEST_LOOKBACK_MS, RunRequests, type RequestAnswer, type RunRequest, type RunRequestStore } from "../src/bmoretgif/requests.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const TZ = "America/New_York";
const NOW = new Date("2026-10-21T12:00:00-04:00");
const IDS = ["bmoreart", "banner", "feed"];

let store: Store;
let registry: Registry;
beforeEach(() => {
  store = new Store(":memory:");
  registry = new Registry({ config: parseConfig(configYaml()), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
});
afterEach(() => store.close());

/** The store as Firestore would be: requests pushed in, answers kept by id in order. */
function memory() {
  const answers: Record<string, RequestAnswer[]> = {};
  let push: ((request: RunRequest) => void) | null = null;
  let since: Date | null = null;
  let fail = false;
  const store: RunRequestStore = {
    watch: (from, onRequest) => {
      since = from;
      push = onRequest;
      return () => (push = null);
    },
    answer: async (id, answer) => {
      if (fail) throw new Error("Firestore is unreachable");
      (answers[id] ??= []).push(answer);
    },
  };
  return { store, answers, push: (r: RunRequest) => push!(r), since: () => since, failing: (on: boolean) => (fail = on) };
}

const request = (id: string, over: Partial<RunRequest> = {}): RunRequest => ({
  id,
  friday: "2026-10-23",
  sources: null,
  fresh: false,
  pictures: "now",
  at: new Date(NOW.getTime() - 60_000).toISOString(),
  by: "operator-uid",
  status: null,
  ...over,
});

function harness(options: { resting?: string | null; elsewhere?: (sources: readonly string[]) => string | null; assemble?: (options: AssembleOptions) => Promise<{ counts: Record<string, unknown> }>; jobBlocked?: () => string | null } = {}) {
  const seen: AssembleOptions[] = [];
  const runner = new BmoretgifRunner({
    registry,
    schedule: () => ({ enabled: true, hour: 4, timezone: TZ }),
    now: () => NOW,
    sources: () => IDS,
    resting: () => options.resting ?? null,
    ...(options.elsewhere ? { elsewhere: options.elsewhere } : {}),
    assemble: async (_weekend, o) => (seen.push(o!), (options.assemble ?? (async () => ({ counts: { read: 3 } })))(o!)),
  });
  const m = memory();
  const requests = new RunRequests({ store: m.store, runner, registry, now: () => NOW, ...(options.jobBlocked ? { jobBlocked: options.jobBlocked } : {}) });
  return { runner, requests, seen, ...m };
}

describe("the twin's run requests on two nodes (card J1a)", () => {
  it("are the holder's alone: a node that does not hold `job-bmoretgif` neither answers nor runs one, and the holder does", async () => {
    let held: string | null = "job-bmoretgif: held by mini";
    const standby = harness({ jobBlocked: () => held });
    const holder = harness();
    // The same request reaches both listeners, as Firestore delivers it to each.
    await standby.requests.handle(request("r1"));
    await holder.requests.handle(request("r1"));
    expect(standby.answers.r1).toBeUndefined();
    expect(standby.seen).toEqual([]);
    expect(holder.answers.r1!.at(-1)).toMatchObject({ status: "done" });
    expect(holder.seen).toHaveLength(1);
    // Not even marked seen: when the hold comes to the standby, the same request is still its to take (within its 15 minutes).
    held = null;
    await standby.requests.handle(request("r1"));
    expect(standby.answers.r1!.at(-1)).toMatchObject({ status: "done" });
  });

  it("offers a request left while no node could use the job again, and drops one another node answered (card V5)", async () => {
    let held: string | null = "job-bmoretgif: not held by this node";
    const h = harness({ jobBlocked: () => held });
    await h.requests.handle(request("r1"));
    await h.requests.handle(request("r2"));
    await h.requests.handle(request("r2", { status: "done" }));
    h.requests.reoffer();
    expect(h.seen).toEqual([]);
    held = null;
    h.requests.reoffer();
    await vi.waitFor(() => expect(h.answers.r1!.at(-1)).toMatchObject({ status: "done" }));
    expect(h.answers.r2).toBeUndefined();
    h.requests.stop();
  });

  it("asks again by itself, on a timer (card V5)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let held: string | null = "job-bmoretgif: not held by this node";
      const h = harness({ jobBlocked: () => held });
      await h.requests.handle(request("r1"));
      held = null;
      await vi.advanceTimersByTimeAsync(LEFT_RETRY_MS);
      await vi.waitFor(() => expect(h.answers.r1!.at(-1)).toMatchObject({ status: "done" }));
      h.requests.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("with no hold named, run exactly as before", async () => {
    const h = harness({ jobBlocked: () => null });
    await h.requests.handle(request("r1"));
    expect(h.answers.r1!.at(-1)).toMatchObject({ status: "done" });
  });
});

describe("the twin's run requests", () => {
  it("listens from a day back, and starts the run asked for: queued, running with its id, done", async () => {
    const h = harness();
    h.requests.start();
    expect(h.since()!.getTime()).toBe(NOW.getTime() - REQUEST_LOOKBACK_MS);
    await h.requests.handle(request("r1", { sources: ["feed"], fresh: true, pictures: "later" }));
    // A `fresh` the twin still writes is ignored: every make re-reads.
    expect(h.seen).toEqual([{ sources: ["feed"], pictures: "later", draft: 1, progress: expect.any(Function), runId: expect.any(Number) }]);
    expect(h.answers.r1).toEqual([{ status: "queued" }, { status: "running", runId: 1 }, { status: "done", runId: 1, message: "draft" }]);
    expect(store.latestBmoretgifRun("2026-10-23")).toMatchObject({ id: 1, why: "twin", state: "draft", started_by: "operator:twin" });
    expect(store.recentEvents(10).find((e) => e.type === "bmoretgif.requested")!.msg).toBe("request r1: started as run 1 (2026-10-23, feed)");
    // A full run is done as ok.
    await h.requests.handle(request("r2"));
    expect(h.answers.r2!.at(-1)).toEqual({ status: "done", runId: 2, message: "ok" });
    h.requests.stop();
  });

  it("answers a run that fails as failed, with its reason", async () => {
    const h = harness({ assemble: async () => Promise.reject(new Error("the model did not answer")) });
    await h.requests.handle(request("r1"));
    expect(h.answers.r1!.at(-1)).toEqual({ status: "failed", runId: 1, message: "the model did not answer" });
  });

  it("refuses, with why and no run: expired, unchecked, a resting profile", async () => {
    const h = harness();
    await h.requests.handle(request("old", { at: new Date(NOW.getTime() - REQUEST_FRESH_MS - 1000).toISOString() }));
    await h.requests.handle(request("timeless", { at: null }));
    await h.requests.handle(request("tuesday", { friday: "2026-10-20" }));
    await h.requests.handle(request("unknown", { sources: ["nowhere"] }));
    expect(h.answers.old).toEqual([{ status: "refused", message: expect.stringMatching(/^expired: asked .*, more than 15 min before the daemon read it$/) }]);
    expect(h.answers.timeless![0]!.message).toMatch(/^expired: asked at no time/);
    expect(h.answers.tuesday).toEqual([{ status: "refused", message: "2026-10-20 is not a Friday" }]);
    expect(h.answers.unknown).toEqual([{ status: "refused", message: "not sources of the block: nowhere" }]);
    const resting = harness({ resting: "anon is resting until 21:37Z" });
    await resting.requests.handle(request("rest"));
    expect(resting.answers.rest).toEqual([{ status: "refused", message: "anon is resting until 21:37Z" }]);
    expect(h.seen).toEqual([]);
    expect(store.latestBmoretgifRun()).toBeNull();
  });

  it("refuses a make whose sources sit on an identity another node holds, naming it (card BT1a), and runs one that asks other sources", async () => {
    const asked: string[][] = [];
    const h = harness({ elsewhere: (ids) => (asked.push([...ids]), ids.includes(IDS[0]!) ? `identity_elsewhere: anon is not usable on this node (linuxbox holds it) for ${IDS[0]}` : null) });
    await h.requests.handle(request("held"));
    expect(h.answers.held).toEqual([{ status: "refused", message: `identity_elsewhere: anon is not usable on this node (linuxbox holds it) for ${IDS[0]}` }]);
    expect(h.seen).toEqual([]);
    expect(store.latestBmoretgifRun()).toBeNull();
    await h.requests.handle(request("other", { sources: [IDS[1]!] }));
    expect(h.answers.other![0]).toEqual({ status: "queued" });
    // Asked when the request is decided, and again as the run begins.
    expect(asked).toEqual([IDS, [IDS[1]], [IDS[1]]]);
  });

  it("refuses a full make the day's read budget cannot carry, with the same words (plan 769d35a)", async () => {
    const h = harness();
    (h.runner as unknown as { budget: (sources: readonly string[] | null) => unknown }).budget = (sources) => (sources ? null : { message: "the day's read budget has 10 reads left, fewer than the last full make's 220 (run 7); it frees at 2026-10-22T04:00:00.000Z", freesAt: "2026-10-22T04:00:00.000Z" });
    await h.requests.handle(request("full"));
    expect(h.answers.full).toEqual([{ status: "refused", message: "the day's read budget has 10 reads left, fewer than the last full make's 220 (run 7); it frees at 2026-10-22T04:00:00.000Z" }]);
    await h.requests.handle(request("draft", { sources: ["feed"] }));
    expect(h.answers.draft!.at(-1)).toMatchObject({ status: "done" });
  });

  it("refuses a request while a run is going, rather than queueing it behind", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = harness({ assemble: async () => (await gate, { counts: {} }) });
    const first = h.requests.handle(request("first"));
    const second = h.requests.handle(request("second"));
    await second;
    expect(h.answers.second).toEqual([{ status: "refused", message: "an assembly of 2026-10-23 is already running" }]);
    expect(h.answers.first).toEqual([{ status: "queued" }, { status: "running", runId: 1 }]);
    release();
    await first;
    expect(h.answers.first!.at(-1)).toEqual({ status: "done", runId: 1, message: "ok" });
    expect(h.seen).toHaveLength(1);
  });

  it("handles a request once: not one already answered, not one read twice", async () => {
    const h = harness();
    await h.requests.handle(request("answered", { status: "done" }));
    await Promise.all([h.requests.handle(request("twice")), h.requests.handle(request("twice"))]);
    expect(h.answers.answered).toBeUndefined();
    expect(h.answers.twice!.filter((a) => a.status === "queued")).toHaveLength(1);
    expect(h.seen).toHaveLength(1);
  });

  it("goes on when a status cannot be written, and says so", async () => {
    const h = harness();
    h.failing(true);
    await h.requests.handle(request("r1"));
    expect(store.latestBmoretgifRun("2026-10-23")).toMatchObject({ state: "ok", why: "twin" });
    expect(store.recentEvents(10).filter((e) => e.type === "bmoretgif.request_failed").map((e) => e.msg)).toContain("request r1: its status (done) was not written: Firestore is unreachable");
  });
});
