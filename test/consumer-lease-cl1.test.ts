/**
 * Card CL1 (contract §1.1, 23 December 2026): a claim has a lease, and one whose machine died is closed `node_lost` instead of staying `working` for ever.
 * The worker against the in-memory queue, two machines with clocks of their own; then the Firestore side, with firebase-admin stood in for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";

/** One collection, as firebase-admin's transactions and one-field queries see it. */
const db = vi.hoisted(() => ({ docs: new Map<string, Record<string, unknown>>(), queries: [] as unknown[][] }));
vi.mock("firebase-admin/app", () => ({ cert: () => ({}), initializeApp: (_o: unknown, name: string) => ({ name }) }));
vi.mock("firebase-admin/firestore", () => {
  const ref = (id: string) => ({ id, get: async () => ({ exists: db.docs.has(id), data: () => db.docs.get(id) }) });
  const merge = (id: string, fields: Record<string, unknown>) => void db.docs.set(id, { ...db.docs.get(id), ...fields });
  const store = () => ({
    settings: () => undefined,
    collection: () => ({
      doc: (id: string) => ({ ...ref(id), set: async (fields: Record<string, unknown>) => merge(id, fields) }),
      where: (...asked: unknown[]) => {
        db.queries.push(asked);
        return { limit: () => ({ get: async () => ({ docs: [...db.docs].filter(([, d]) => (asked[2] as string[]).includes(String(d["status"]))).map(([id, d]) => ({ id, data: () => d })) }) }) };
      },
    }),
    runTransaction: async (run: (t: unknown) => Promise<unknown>) => run({ get: (r: { get: () => unknown }) => r.get(), update: (r: { id: string }, fields: Record<string, unknown>) => merge(r.id, fields) }),
  });
  return {
    Timestamp: { fromDate: (d: Date) => ({ toDate: () => d }) },
    getFirestore: store,
    // Reads and writes go over HTTP/1.1 (src/net/firestore-rest.ts).
    initializeFirestore: store,
  };
});

const { failure, success } = await import("../src/consumers/googlong/envelope.ts");
const { CLAIM_LEASE_MS, CLAIM_LOST_AFTER_MS, GooglongWorker, nodeLostWords } = await import("../src/consumers/googlong/worker.ts");
const { FirestoreRequests } = await import("../src/consumers/googlong/firestore.ts");
const { FakeRequestStore } = await import("./fakes/request-store.ts");
type Envelope = import("../src/consumers/googlong/envelope.ts").Envelope;

const logger = pino({ level: "silent" });
const T0 = Date.parse("2026-12-23T23:00:00Z");
const S = 1_000;

beforeEach(() => vi.useFakeTimers({ now: T0 }));
afterEach(() => vi.useRealTimers());

/** A machine on the queue: its own clock (`ahead`), and work that ends when the test says so. */
function machine(store: InstanceType<typeof FakeRequestStore>, name: string, ahead = 0) {
  const lost: string[] = [];
  const answered: string[] = [];
  const work: { signal: AbortSignal; end: (e: Envelope) => void }[] = [];
  const worker = new GooglongWorker({
    store,
    logger,
    worker: name,
    budgetMs: 3 * 3_600_000,
    now: () => Date.now() + ahead,
    handle: (_document, signal) => new Promise<Envelope>((end) => void work.push({ signal, end })),
    onLost: (what, request) => void lost.push(`${what} ${request.id}`),
    onFinished: (document) => void answered.push(document.id),
  });
  return { worker, work, lost, answered };
}
const long = (id: string, route = "seat") => ({ id, route, deadlineAt: new Date(T0 + 6 * 3_600_000).toISOString() });
const done = () => success("google", { results: [] });

describe("a claim's lease", () => {
  it("is written with the claim, and a request answered within 30 s costs no further write", async () => {
    const store = new FakeRequestStore();
    const a = machine(store, "a");
    a.worker.start();
    store.add(long("r1"));
    await vi.advanceTimersByTimeAsync(20 * S);
    expect(store.documents.get("r1")!.leaseUntil).toBe(new Date(T0 + CLAIM_LEASE_MS).toISOString());
    a.work[0]!.end(done());
    await vi.advanceTimersByTimeAsync(300 * S);
    expect(store.answerFor("r1")).toMatchObject({ ok: true });
    expect(store.renewals).toEqual([]);
    expect(a.answered).toEqual(["r1"]);
  });

  it("is moved on every 30 s for as long as the work takes, so no machine closes it, even one whose clock is 30 s ahead", async () => {
    const store = new FakeRequestStore();
    const a = machine(store, "a");
    const b = machine(store, "b", 30 * S);
    a.worker.start();
    store.add(long("r1", "home_job"));
    await vi.advanceTimersByTimeAsync(0);
    b.worker.start();
    await vi.advanceTimersByTimeAsync(2 * 3_600 * S);
    expect(store.renewals).toHaveLength(240);
    expect([a.lost, b.lost]).toEqual([[], []]);
    a.work[0]!.end(done());
    await vi.advanceTimersByTimeAsync(0);
    expect(store.answerFor("r1")).toMatchObject({ ok: true });
  });

  it("ends with its machine: another closes the request `node_lost` 150 s to 210 s after the last word, runs nothing, and never puts it back to pending", async () => {
    for (const ahead of [0, 30 * S, -30 * S]) {
      vi.setSystemTime(T0);
      const store = new FakeRequestStore();
      const a = machine(store, "a");
      const b = machine(store, "b", ahead);
      a.worker.start();
      store.add(long("r1"));
      await vi.advanceTimersByTimeAsync(0);
      store.documents.get("r1")!.status = "running";
      b.worker.start();
      // The machine dies: it says nothing more, and its work never ends.
      vi.spyOn(store, "renew").mockImplementation(() => new Promise(() => {}));
      a.worker.stop();
      const least = CLAIM_LEASE_MS + CLAIM_LOST_AFTER_MS - Math.max(0, ahead);
      await vi.advanceTimersByTimeAsync(least - 1);
      expect(store.finished, String(ahead)).toEqual([]);
      await vi.advanceTimersByTimeAsync(60 * S + Math.abs(ahead) + 1);
      expect(store.finished).toHaveLength(1);
      expect(store.answerFor("r1")).toMatchObject({ ok: false, error: { code: "node_lost" } });
      expect(store.documents.get("r1")!.status).toBe("error");
      expect(b.work).toEqual([]);
      expect(b.lost).toEqual(["closed r1"]);
      b.worker.stop();
    }
  });

  it("a machine that was cut off and finds its request closed stops the work and writes nothing over the answer", async () => {
    const store = new FakeRequestStore();
    const a = machine(store, "a");
    a.worker.start();
    store.add(long("r1"));
    await vi.advanceTimersByTimeAsync(0);
    store.cut = true;
    await vi.advanceTimersByTimeAsync(200 * S);
    expect(a.work[0]!.signal.aborted).toBe(false);
    await machine(store, "b").worker.closeLapsed();
    store.cut = false;
    await vi.advanceTimersByTimeAsync(30 * S);
    expect(a.work[0]!.signal.aborted).toBe(true);
    a.work[0]!.end(done());
    await vi.advanceTimersByTimeAsync(60 * S);
    expect(store.finished).toHaveLength(1);
    expect(store.answerFor("r1")).toMatchObject({ error: { code: "node_lost" } });
    expect([a.lost, a.answered]).toEqual([["lost r1"], []]);
  });

  it("the same where the work ends before the machine could ask; and where nobody closed it, the late answer is written", async () => {
    for (const closed of [true, false]) {
      vi.setSystemTime(T0);
      const store = new FakeRequestStore();
      const a = machine(store, "a");
      a.worker.start();
      store.add(long("r1"));
      await vi.advanceTimersByTimeAsync(0);
      store.cut = true;
      await vi.advanceTimersByTimeAsync(200 * S);
      if (closed) await machine(store, "b").worker.closeLapsed();
      a.work[0]!.end(done());
      await vi.advanceTimersByTimeAsync(0);
      expect(store.finished).toHaveLength(1);
      expect(store.answerFor("r1")!.ok).toBe(!closed);
      expect(a.answered).toEqual(closed ? [] : ["r1"]);
      a.worker.stop();
    }
  });

  it("this machine closes what it left itself before a restart, and never what it is working on, though its own words do not get through", async () => {
    const store = new FakeRequestStore();
    store.add({ ...long("old"), status: "working", worker: "before", leaseUntil: new Date(T0 - 100 * S).toISOString() });
    const a = machine(store, "a");
    a.worker.start();
    store.add(long("mine"));
    vi.spyOn(store, "renew").mockRejectedValue(new Error("refused"));
    await vi.advanceTimersByTimeAsync(600 * S);
    expect(a.lost).toEqual(["closed old"]);
    expect(store.documents.get("mine")!.status).toBe("working");
  });

  it("a claim with no lease (made before the card) is never closed, and a queue that gives none works as before", async () => {
    const store = new FakeRequestStore();
    store.add({ ...long("old"), status: "working", worker: "before" });
    const a = machine(store, "a");
    a.worker.start();
    await vi.advanceTimersByTimeAsync(3_600 * S);
    expect(store.finished).toEqual([]);
    a.worker.stop();
    const plain = new FakeRequestStore();
    Object.assign(plain, { renew: undefined, lapsed: undefined, closeLapsed: undefined, finishIfOurs: undefined });
    const b = machine(plain, "b");
    b.worker.start();
    plain.add(long("r2"));
    await vi.advanceTimersByTimeAsync(300 * S);
    b.work[0]!.end(done());
    await vi.advanceTimersByTimeAsync(0);
    expect(plain.documents.get("r2")!.leaseUntil).toBeUndefined();
    expect(plain.answerFor("r2")).toMatchObject({ ok: true });
  });
});

describe("what a client is told", () => {
  it("plain words under 240 characters; that it may have acted for a seat, a save or a loan; never `retry`, `sent` or a machine's name", async () => {
    for (const route of ["seat", "ia_save", "ia_borrow", "search", "captions", "home_job"]) {
      const store = new FakeRequestStore();
      store.add({ ...long("r", route), status: "working", worker: "linuxbox:7f", leaseUntil: new Date(T0 - 100 * S).toISOString() });
      await machine(store, "b").worker.closeLapsed();
      expect(store.answerFor("r")).toEqual({ ok: false, error: { code: "node_lost", message: nodeLostWords(route) } });
      expect(nodeLostWords(route).length).toBeLessThan(240);
      expect(nodeLostWords(route).includes("may already have been carried out"), route).toBe(["seat", "ia_save", "ia_borrow"].includes(route));
    }
  });
});

describe("the Firestore side", () => {
  const at = (ms: number) => ({ toDate: () => new Date(ms) });
  const store = () => new FirestoreRequests({ projectId: "p", credential: {}, collection: "q", logger });
  beforeEach(() => {
    db.docs.clear();
    db.queries.length = 0;
  });

  it("asks by status alone, which needs no index of a client's, and compares the lease here", async () => {
    db.docs.set("late", { route: "seat", status: "running", worker: "x", leaseUntil: at(T0 - 1) });
    db.docs.set("fresh", { route: "seat", status: "working", worker: "x", leaseUntil: at(T0 + 1) });
    db.docs.set("none", { route: "seat", status: "working", worker: "x" });
    db.docs.set("over", { route: "seat", status: "done", worker: "x", leaseUntil: at(T0 - 1) });
    expect(await store().lapsed(new Date(T0))).toEqual([{ id: "late", route: "seat", leaseUntil: new Date(T0 - 1).toISOString() }]);
    expect(db.queries).toEqual([["status", "in", ["working", "running"]]]);
  });

  it("a lease renewed between the look and the close wins", async () => {
    db.docs.set("r", { route: "seat", status: "working", worker: "x", leaseUntil: at(T0 - 1) });
    const [claim] = await store().lapsed(new Date(T0));
    expect(await store().renew("r", "x", new Date(T0 + 90 * S))).toBe(true);
    expect(await store().closeLapsed(claim!, failure("node_lost", "m"), new Date(T0))).toBe(false);
    expect(db.docs.get("r")!["status"]).toBe("working");
    const [again] = await store().lapsed(new Date(T0 + 200 * S));
    expect(await store().closeLapsed(again!, failure("node_lost", "m"), new Date(T0 + 200 * S))).toBe(true);
    expect(db.docs.get("r")).toMatchObject({ status: "error", response: { ok: false, error: { code: "node_lost" } } });
  });

  it("nothing of the late machine's is written over a closed request: no lease, no answer, no `running`", async () => {
    db.docs.set("r", { route: "seat", status: "error", worker: "x", response: "closed" });
    expect(await store().renew("r", "x", new Date(T0))).toBe(false);
    expect(await store().finishIfOurs("r", "x", done(), new Date(T0))).toBe(false);
    await store().markRunning("r", new Date(T0));
    expect(db.docs.get("r")).toEqual({ route: "seat", status: "error", worker: "x", response: "closed" });
    db.docs.set("q", { route: "seat", status: "working", worker: "other" });
    expect(await store().finishIfOurs("q", "x", done(), new Date(T0))).toBe(false);
    await store().markRunning("q", new Date(T0));
    expect(db.docs.get("q")).toMatchObject({ status: "running" });
  });

  it("the claim carries the lease it was given", async () => {
    db.docs.set("r", { route: "seat", status: "pending" });
    expect(await store().claim("r", "x", new Date(T0), new Date(T0 + CLAIM_LEASE_MS))).toMatchObject({ status: "working", worker: "x", leaseUntil: new Date(T0 + CLAIM_LEASE_MS).toISOString() });
    expect((db.docs.get("r")!["leaseUntil"] as { toDate: () => Date }).toDate().getTime()).toBe(T0 + CLAIM_LEASE_MS);
  });
});
