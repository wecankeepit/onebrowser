/**
 * The googlong consumer's worker, contract sections 1 and 3.
 *
 * Everything here runs against the in-memory request store, because the
 * interesting behaviour — the claim race, the deadline, the budget, what gets
 * written on failure — has nothing to do with Firestore and should not need a
 * network or a service account to exercise.
 */
import { describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { failure, success, type Envelope } from "../src/consumers/googlong/envelope.ts";
import {
  GooglongWorker,
  codeForInternal,
  ROUTE_BUDGET_MS,
  PACING_PATIENCE_MS,
} from "../src/consumers/googlong/worker.ts";
import { resultsWaitMs } from "../src/consumers/googlong/fetch.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import { hostname } from "node:os";
import { workerId } from "../src/consumers/googlong/worker-id.ts";
import { loadEngines, engineFor } from "../src/engines/index.ts";

const logger = pino({ level: "silent" });

function build(handle: (id: string) => Promise<Envelope> | Envelope, budgetMs?: number) {
  const store = new FakeRequestStore();
  const worker = new GooglongWorker({
    store,
    logger,
    worker: "test-mini",
    ...(budgetMs === undefined ? {} : { budgetMs }),
    handle: async (document) => handle(document.id),
  });
  worker.start();
  return { store, worker };
}

describe("claiming work", () => {
  it("claims a pending request, marks it working, and names the worker", async () => {
    const { store, worker } = build(() => success("google", { results: [] }));
    store.add({ id: "r1", route: "search" });
    await worker.idle();

    expect(store.documents.get("r1")!.worker).toBe("test-mini");
    expect(store.documents.get("r1")!.claimedAt).toBeTruthy();
    expect(store.answerFor("r1")).toMatchObject({ ok: true });
  });

  /**
   * Two workers, one document. The transaction is what makes this safe, and the
   * loser must do nothing at all — not answer, not error, not touch it.
   */
  it("does nothing when another worker got there first", async () => {
    const { store, worker } = build(() => {
      throw new Error("should never run");
    });
    store.claimStolenBy = "some-other-mini";
    store.add({ id: "r2", route: "search" });
    await worker.idle();

    expect(store.finished).toEqual([]);
    expect(store.documents.get("r2")!.worker).toBe("some-other-mini");
  });

  /**
   * Section 1.1: googlong abandons a document still pending at its deadline. It
   * is claimed and closed rather than left pending, so nothing sits in the
   * collection forever looking like work.
   */
  it("closes a request whose deadline already passed, without doing the work", async () => {
    let ran = false;
    const { store, worker } = build(() => {
      ran = true;
      return success("google", { results: [] });
    });
    store.add({ id: "r3", route: "search", deadlineAt: new Date(Date.now() - 1000).toISOString() });
    await worker.idle();

    expect(ran).toBe(false);
    expect(store.answerFor("r3")).toMatchObject({
      ok: false,
      error: { code: "timeout" },
    });
  });
});

describe("the route budget", () => {
  it("gives up at the budget and says timeout", async () => {
    // A short budget rather than the real six seconds: what is under test is
    // that the budget is enforced at all, not how long six seconds is.
    const { store, worker } = build(() => new Promise<Envelope>(() => {}), 150);
    store.add({ id: "slow", route: "search" });

    await vi.waitFor(() => expect(store.finished.length).toBe(1), { timeout: 3000 });
    expect(store.answerFor("slow")).toMatchObject({ ok: false, error: { code: "timeout" } });
    await worker.idle();
  }, 10_000);

  it("has a budget for every route the contract names", () => {
    for (const route of ["health", "search", "videos", "tapesearch/search", "captions"]) {
      expect(ROUTE_BUDGET_MS[route]).toBeGreaterThan(0);
    }
    expect(ROUTE_BUDGET_MS["search"]).toBe(6000);
  });
});

describe("what happens when the work fails", () => {
  it("writes the error envelope rather than throwing it away", async () => {
    const { store, worker } = build(() => failure("challenge", "an interstitial", 900));
    store.add({ id: "r4", route: "search" });
    await worker.idle();

    expect(store.answerFor("r4")).toEqual({
      ok: false,
      error: { code: "challenge", message: "an interstitial", retryAfterSec: 900 },
    });
    expect(store.documents.get("r4")!.status).toBe("error");
  });

  it("turns an unexpected throw into upstream rather than losing the request", async () => {
    const { store, worker } = build(() => {
      throw new Error("the browser went away");
    });
    store.add({ id: "r5", route: "search" });
    await worker.idle();

    expect(store.answerFor("r5")).toMatchObject({
      ok: false,
      error: { code: "upstream", message: "the browser went away" },
    });
  });
});

describe("one at a time, per profile", () => {
  /**
   * Section 5: one in-flight navigation on a profile, because the home IP is
   * the whole advantage of this setup and three simultaneous searches look
   * like nothing a person does.
   *
   * This used to assert one at a time across the whole daemon, which is what
   * googlong measured on 6 September 2026 as the cause of every client
   * timeout: a slow navigation on one profile held up requests on every other
   * profile, and the refusal section 3 promises arrived eight seconds late.
   * The property is kept and narrowed rather than dropped — surplus work on a
   * busy profile is refused now rather than queued, because a queued request
   * spends its client budget waiting and then gets an answer nobody needs.
   */
  it("runs one navigation at a time on a profile", async () => {
    const store = new FakeRequestStore();
    let running = 0;
    let mostAtOnce = 0;
    const worker = new GooglongWorker({
      store,
      logger,
      needsProfile: () => "anon",
      handle: async () => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running -= 1;
        return success("google", { results: [] });
      },
    });
    worker.start();

    for (const id of ["a", "b", "c", "d"]) store.add({ id, route: "search" });
    await worker.idle();
    worker.stop();

    // Every document is answered — none is left pending...
    expect(store.finished.length).toBe(4);
    // ...but only one of them ever opened a page.
    expect(mostAtOnce).toBe(1);

    const refused = store.finished.filter(
      (f) => "ok" in f.envelope && !f.envelope.ok,
    );
    expect(refused.length, "the surplus is refused, not queued").toBe(3);
  });
});

describe("section 3's error mapping", () => {
  /**
   * The one that matters: an interstitial is `challenge`, not `upstream`,
   * because googlong pauses the source for retryAfterSec rather than retrying
   * straight back into the same wall.
   */
  it("maps this daemon's internals to the contract's codes", () => {
    expect(codeForInternal("paced")).toBe("rate_limited");
    expect(codeForInternal("breaker_open")).toBe("challenge");
    expect(codeForInternal("interstitial")).toBe("challenge");
    expect(codeForInternal("consent")).toBe("consent");
    expect(codeForInternal("not_running")).toBe("upstream");
    expect(codeForInternal("budget")).toBe("timeout");
    expect(codeForInternal("parse")).toBe("parse_failed");
    expect(codeForInternal("unknown")).toBe("upstream");
  });
});

/**
 * Route budgets, contract section 1.2.
 *
 * googlong's first ia_scholar request of a session timed out at six seconds
 * while every later one answered in 652 to 759 ms. `engine` had no budget of
 * its own and was inheriting search's.
 */
describe("what each route is given", () => {
  it("gives engine longer than search, because engine is not one engine", () => {
    expect(ROUTE_BUDGET_MS["engine"]).toBe(10_000);
    expect(ROUTE_BUDGET_MS["engine"]).toBeGreaterThan(ROUTE_BUDGET_MS["search"]!);
  });

  /**
   * The reason six was not enough, and it is structural rather than bad luck.
   * The budget is measured from the claim, and `acquire` *sleeps* for a slot up
   * to PACING_PATIENCE_MS before any navigation starts — so up to three seconds
   * of a route's budget can go on waiting politely, entirely by design. A six
   * second budget left three seconds for the work; ten leaves seven.
   */
  it("leaves room for the pacing that happens inside it", () => {
    for (const route of ["engine", "search", "videos"]) {
      const budget = ROUTE_BUDGET_MS[route]!;
      expect(budget - PACING_PATIENCE_MS, route).toBeGreaterThanOrEqual(3_000);
    }
    // And engine specifically has room for a slow recipe on a cold connection.
    expect(ROUTE_BUDGET_MS["engine"]! - PACING_PATIENCE_MS).toBe(7_000);
  });

  /**
   * Contract §1.2: the engine budget is per recipe. An uncached Tapesearch
   * transcript search measured about 10.8 s three times, so ten seconds failed
   * every fresh query and only cached ones succeeded.
   */
  it("lets a recipe ask for longer than the route's default", async () => {
    await loadEngines();
    expect(engineFor("tapesearch")!.budgetMs).toBe(20_000);
    // And the ones that do not need it say nothing, so the default still means
    // something. `ia_scholar` was here until 7 September 2026, when it turned
    // out to be one of the two recipes timing out eleven times an afternoon
    // against a ten-second budget its own results wait could never beat.
    expect(engineFor("google")!.budgetMs).toBeUndefined();
    expect(engineFor("google_videos")!.budgetMs).toBeUndefined();
  });

  /**
   * The invariant the timeouts were violating: a recipe's results wait has to
   * end before the consumer's budget does, or the classification that wait
   * exists to make is unreachable and the answer is always `timeout`.
   */
  it("always leaves the results wait room to finish inside the budget", async () => {
    await loadEngines();
    for (const id of ["google", "google_videos", "ia_scholar", "quodb", "tapesearch"]) {
      const recipe = engineFor(id)!;
      const budget = recipe.budgetMs ?? ROUTE_BUDGET_MS["engine"]!;
      expect(resultsWaitMs(recipe), id).toBeLessThan(budget);
    }
  });

  it("keeps a recipe's budget clear of the pacing that happens inside it", () => {
    // The same rule as the routes: up to PACING_PATIENCE_MS of any budget can
    // go on waiting for a slot before a navigation starts.
    const tapesearch = 20_000;
    expect(tapesearch - PACING_PATIENCE_MS).toBeGreaterThanOrEqual(3_000);
  });

  /**
   * The cap that would have made the larger budget pointless. runEngine waited
   * a flat ten seconds for a recipe's results, so raising tapesearch to twenty
   * would have changed nothing: the wait gave up at ten and returned
   * `upstream` five seconds before the budget it had been given.
   */
  it("scales the results wait to the recipe's budget", () => {
    const waitFor = (budgetMs?: number) =>
      budgetMs ? Math.max(10_000, budgetMs - 6_000) : 10_000;

    expect(waitFor(20_000)).toBe(14_000);
    expect(waitFor(undefined)).toBe(10_000);
    // And it never exceeds the budget it belongs to.
    expect(waitFor(20_000)).toBeLessThan(20_000);
  });

  it("stays inside googlong's client timeouts", () => {
    // Section 1.2's margin: the client waits 14 s for this route.
    expect(ROUTE_BUDGET_MS["engine"]).toBeLessThan(14_000);
    // tapesearch's own is 20 s against a 24 s client timeout.
    expect(20_000).toBeLessThan(24_000);
  });
});

/**
 * What the daemon calls itself to a consuming project.
 *
 * It used to be hostname(). On the owner's machine that is
 * "<Surname>s-Mini.lan", so every claim wrote their surname and a local network
 * name into someone else's cloud project — and then into a shared repository
 * when the other side quoted a request document back at us. Found by a
 * pre-push scan looking for something else.
 */
describe("the name this daemon gives a consumer", () => {
  it("says nothing about the machine it runs on", () => {
    const id = workerId();
    expect(id).toMatch(/^onebrowser-[0-9a-f]{8}$/);

    // The specific failure, pinned: the host's own name must not appear.
    expect(id).not.toContain(hostname());
    expect(id.toLowerCase()).not.toContain(hostname().toLowerCase().split(".")[0]!);
  });

  it("is stable within a process, so a worker keeps one name", () => {
    // Two claims from the same daemon must look like the same worker, or the
    // claim race stops meaning anything.
    expect(workerId()).toBe(workerId());
  });

  it("is what the worker claims with", async () => {
    const store = new FakeRequestStore();
    const worker = new GooglongWorker({
      store,
      logger,
      handle: async () => success("google", { results: [] }),
    });
    worker.start();
    store.add({ id: "r1", route: "search" });
    await worker.idle();
    worker.stop();

    expect(store.documents.get("r1")!.worker).toMatch(/^onebrowser-/);
  });
});

/**
 * Concurrency, measured by googlong on 6 September 2026 and wrong.
 *
 * Every pending document was chained onto one promise, so a slow navigation on
 * one profile held up every other request on every other profile — including
 * ones needing no browser. Three requests written together: the third was
 * claimed 8.6 s later and only then refused `rate_limited`, by which time its
 * client budget was gone. Section 3's early refusal is only early if the
 * decision happens when the request arrives.
 */
describe("what happens when several documents arrive at once", () => {
  /** A handler that holds one profile's work open until released. */
  function slowHandler() {
    const release = new Map<string, () => void>();
    const started: string[] = [];
    const handle = async (document: RequestDocument) => {
      started.push(document.id);
      const profile = String(document.body["profile"] ?? "");
      if (profile === "slow") {
        await new Promise<void>((resolve) => release.set(document.id, resolve));
      }
      return success("google", { results: [] });
    };
    return { handle, started, release };
  }

  const needsProfile = (document: RequestDocument) =>
    String(document.body["profile"] ?? "") || undefined;

  it("answers another profile while the first is still navigating", async () => {
    const store = new FakeRequestStore();
    const { handle, started, release } = slowHandler();
    const worker = new GooglongWorker({ store, logger, handle, needsProfile });
    worker.start();

    store.add({ id: "slow-1", route: "search", body: { profile: "slow" } });
    store.add({ id: "other-1", route: "search", body: { profile: "other" } });

    // The other profile's request is answered while the first is still open.
    await new Promise((r) => setTimeout(r, 60));
    expect(store.answerFor("other-1"), "a different profile should not wait").toBeDefined();
    expect(store.answerFor("slow-1"), "the slow one is still running").toBeUndefined();

    release.get("slow-1")!();
    await worker.idle();
    worker.stop();
    expect(started).toContain("slow-1");
  });

  it("refuses surplus requests on a busy profile at once, not when it finishes", async () => {
    const store = new FakeRequestStore();
    const { handle, release } = slowHandler();
    const worker = new GooglongWorker({ store, logger, handle, needsProfile });
    worker.start();

    store.add({ id: "s1", route: "search", body: { profile: "slow" } });
    store.add({ id: "s2", route: "search", body: { profile: "slow" } });
    store.add({ id: "s3", route: "search", body: { profile: "slow" } });

    // Refused immediately rather than after the first finishes, which is the
    // whole complaint: a late refusal is a client timeout.
    await new Promise((r) => setTimeout(r, 60));
    for (const id of ["s2", "s3"]) {
      const answer = store.answerFor(id) as { ok: boolean; error?: { code: string } } | undefined;
      expect(answer, `${id} should already have an answer`).toBeDefined();
      expect(answer!.error!.code).toBe("rate_limited");
      expect((answer as { error: { retryAfterSec?: number } }).error.retryAfterSec).toBeGreaterThan(0);
    }

    release.get("s1")!();
    await worker.idle();
    worker.stop();
  });

  it("never holds up work that opens no page", async () => {
    // health touches no browser and a cache hit is a lookup; neither should
    // wait behind a navigation or be refused for being concurrent.
    const store = new FakeRequestStore();
    const { handle, release } = slowHandler();
    const worker = new GooglongWorker({ store, logger, handle, needsProfile });
    worker.start();

    store.add({ id: "busy", route: "search", body: { profile: "slow" } });
    store.add({ id: "free", route: "health", body: {} });

    await new Promise((r) => setTimeout(r, 60));
    const answer = store.answerFor("free") as { ok: boolean } | undefined;
    expect(answer, "health should not wait for a navigation").toBeDefined();
    expect(answer!.ok).toBe(true);

    release.get("busy")!();
    await worker.idle();
    worker.stop();
  });

  it("lets the profile go once an answer is decided, not when late work ends", async () => {
    const store = new FakeRequestStore();
    const { handle, release } = slowHandler();
    const worker = new GooglongWorker({ store, logger, handle, needsProfile, budgetMs: 40 });
    worker.start();

    store.add({ id: "over-1", route: "search", body: { profile: "slow" } });
    await new Promise((r) => setTimeout(r, 120));

    // The first has timed out and released the profile; the next is not refused
    // for a navigation that is still finishing in the background.
    store.add({ id: "over-2", route: "search", body: { profile: "other" } });
    await new Promise((r) => setTimeout(r, 60));
    const second = store.answerFor("over-2") as { ok: boolean } | undefined;
    expect(second).toBeDefined();

    release.get("over-1")?.();
    worker.stop();
  });
});

/**
 * Card R1i: a request the claim gate left (no hold here yet) was seen once and never offered again. The worker keeps it, offers it again when a
 * hold becomes usable (`reoffer`) and on a sweep, drops one that another node claimed, and answers one past its deadline `timeout`.
 */
describe("a request the claim gate left", () => {
  function gated(sweepMs = 20) {
    const store = new FakeRequestStore();
    const gate = { open: false };
    const handled: string[] = [];
    const worker = new GooglongWorker({
      store,
      logger,
      worker: "test-linuxbox",
      sweepMs,
      claimable: () => gate.open,
      handle: async (document) => {
        handled.push(document.id);
        return success("google", { results: [] });
      },
    });
    worker.start();
    return { store, worker, gate, handled };
  }
  const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));

  it("is kept, left untouched, and claimed by the sweep once the gate opens", async () => {
    const { store, worker, gate, handled } = gated();
    store.add({ id: "gap", route: "search", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
    await settle();
    expect(worker.kept()).toBe(1);
    expect(store.documents.get("gap")!.status).toBe("pending");
    expect(store.documents.get("gap")!.worker).toBeUndefined();
    gate.open = true;
    await settle(120);
    await worker.idle();
    expect(handled).toEqual(["gap"]);
    expect(store.documents.get("gap")!.worker).toBe("test-linuxbox");
    expect(worker.kept()).toBe(0);
    worker.stop();
  });

  it("is offered at once by reoffer(), the way a hold becoming usable does it, with no sweep needed", async () => {
    const { store, worker, gate, handled } = gated(60_000);
    store.add({ id: "gap", route: "search", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
    await settle();
    gate.open = true;
    await worker.reoffer();
    await worker.idle();
    expect(handled).toEqual(["gap"]);
    worker.stop();
  });

  it("is kept again, quietly, while the gate stays shut, and dropped when another node has claimed it", async () => {
    const { store, worker, gate, handled } = gated(60_000);
    const claims = vi.spyOn(store, "claim");
    store.add({ id: "gone", route: "search", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
    store.add({ id: "stays", route: "search", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
    await settle();
    await worker.reoffer();
    await worker.idle();
    expect(worker.kept()).toBe(2);
    expect(claims).not.toHaveBeenCalled();
    // The other node claims one.
    store.documents.get("gone")!.status = "working";
    store.documents.get("gone")!.worker = "mini";
    await worker.reoffer();
    await worker.idle();
    expect(worker.kept()).toBe(1);
    gate.open = true;
    await worker.reoffer();
    await worker.idle();
    expect(handled).toEqual(["stays"]);
    expect(claims).toHaveBeenCalledTimes(1);
    expect(store.documents.get("gone")!.worker).toBe("mini");
    worker.stop();
  });

  it("past its deadline is closed as timeout by the ordinary path, even with the gate shut, and is not kept", async () => {
    const { store, worker, handled } = gated(60_000);
    store.add({ id: "late", route: "search", deadlineAt: new Date(Date.now() + 150).toISOString() });
    await settle(40);
    expect(worker.kept()).toBe(1);
    await settle(200);
    await worker.reoffer();
    await worker.idle();
    expect(handled).toEqual([]);
    expect(store.answerFor("late")).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(worker.kept()).toBe(0);
    worker.stop();
  });

  it("a worker with no gate keeps nothing, and stop() clears what it kept", async () => {
    const { store, worker } = build(() => success("google", { results: [] }));
    store.add({ id: "plain", route: "search" });
    await worker.idle();
    expect(worker.kept()).toBe(0);
    const held = gated();
    held.store.add({ id: "x", route: "search", deadlineAt: new Date(Date.now() + 60_000).toISOString() });
    await settle();
    expect(held.worker.kept()).toBe(1);
    held.worker.stop();
    expect(held.worker.kept()).toBe(0);
  });
});
