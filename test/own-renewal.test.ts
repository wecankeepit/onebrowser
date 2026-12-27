/**
 * Card lw-own-renewal (26 December 2026): a finished answer was thrown away because this node's own renewal of the request landed between the answer's read and
 * its write. The three queues that use the lease, over one fake store with real preconditions and set delays; no program, no network, no account.
 */
import { describe, expect, it } from "vitest";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { uploadLimitMs } from "../src/seats/bridge/index.ts";
import { ANSWER_LOOKS, LEASE_MS } from "../src/seats/bridge/lease.ts";
import { QUEUES, real, T0, taken } from "./helpers/one-request.ts";

describe.each(QUEUES)("an answer and this node's own renewal: %s", (queue) => {
  it("is written though a renewal was under way as the turn ended (seen on the mini, 26 December 12:29:10Z)", async () => {
    const q = await taken(queue);
    // The renewal lands after the answer's read and before its write.
    q.store.delay = { renewal: 30, answer: 60 };
    q.clock.now = T0 + 21_000;
    q.reread();
    await real(5);
    expect(q.store.renewals).toBe(1);
    q.finish();
    await real(200);
    expect(q.store.doc!.data["status"]).toBe("done");
    expect(q.types()).toContain("bridge.request_done");
    expect(q.types()).not.toContain("bridge.lease_lost");
    // The renewal was waited for, not run into.
    expect(q.store.answers).toHaveLength(1);
  });

  it("begins no renewal once the answer has begun", async () => {
    const q = await taken(queue);
    q.store.delay = { renewal: 0, answer: 60 };
    q.clock.now = T0 + 21_000;
    // The re-read's own look is out as the turn ends, and answered only after the answer has begun.
    const get = q.store.get.bind(q.store);
    let first = true;
    q.store.get = async (path) => {
      const read = await get(path);
      if (first) (first = false), await real(20);
      return read;
    };
    q.reread();
    q.finish();
    await real(150);
    expect(q.store.renewals).toBe(0);
    expect(q.store.doc!.data["status"]).toBe("done");
    expect(q.store.answers).toHaveLength(1);
  });

  it("is written on a second look where the request changed in between and is still ours", async () => {
    const q = await taken(queue);
    q.store.onAnswer = () => {
      q.store.onAnswer = undefined;
      q.store.set({ note: "the sender's own" });
    };
    q.finish();
    await real(50);
    expect(q.store.doc!.data).toMatchObject({ status: "done", note: "the sender's own" });
    expect(q.store.answers).toHaveLength(2);
    expect(q.slept).toEqual([]);
    expect(q.types()).not.toContain("bridge.lease_lost");
  });

  it("is given up after three looks where it changes each time, and said once", async () => {
    const q = await taken(queue);
    q.store.onAnswer = () => q.store.set({ n: Math.random() });
    q.finish();
    await real(50);
    expect(q.store.answers).toHaveLength(ANSWER_LOOKS);
    expect(q.store.doc!.data["status"]).toBe("working");
    expect(q.events.filter((e) => e.type === "bridge.lease_lost").map((e) => e.msg)).toEqual([expect.stringContaining("the request changed before its answer was written")]);
  });

  it.each([
    ["cancelled", { status: "cancelled" }, "bridge.request_closed"],
    ["expired", { status: "expired" }, "bridge.request_closed"],
    ["answered node_lost by another machine", { status: "error", error: { code: "node_lost" } }, "bridge.lease_lost"],
    ["another machine's", { worker: "linuxbox" }, "bridge.lease_lost"],
  ])("leaves a request untouched that was %s between the read and the write", async (_words, change, type) => {
    const q = await taken(queue);
    q.store.onAnswer = () => {
      q.store.onAnswer = undefined;
      q.store.set(change);
    };
    q.finish();
    await real(50);
    expect(q.store.doc!.data).toMatchObject(change);
    expect(q.store.doc!.data).not.toHaveProperty("finishedAt");
    expect(q.store.answers).toHaveLength(1);
    expect(q.types()).toContain(type);
    expect(q.types()).not.toContain("bridge.request_done");
  });

  it.each([503, 400])("is written on the next try where the read before it failed once (%i)", async (status) => {
    const q = await taken(queue);
    q.store.onGet = () => {
      q.store.onGet = undefined;
      throw new BridgeError("firestore", status);
    };
    q.finish();
    await real(50);
    expect(q.store.doc!.data["status"]).toBe("done");
    expect(q.slept).toHaveLength(1);
    expect(q.types()).not.toContain("bridge.lease_lost");
  });

  it("is not written once the lease has run out while the reads failed", async () => {
    const q = await taken(queue);
    q.store.onGet = () => {
      q.clock.now += LEASE_MS / 2;
      throw new BridgeError("firestore", 503);
    };
    q.finish();
    await real(50);
    expect(q.store.answers).toEqual([]);
    expect(q.store.doc!.data["status"]).toBe("working");
    expect(q.events.filter((e) => e.type === "bridge.lease_lost")).toHaveLength(1);
  });

  it.each([["at once", 0], ["after the lease ran out", LEASE_MS]])("counts as written where its write failed on the way and had landed, read %s", async (_words, later) => {
    const q = await taken(queue);
    q.store.onLanded = () => {
      q.store.onLanded = undefined;
      q.clock.now += later;
      throw new BridgeError("firestore", "unreachable");
    };
    q.finish();
    await real(50);
    expect(q.store.doc!.data["status"]).toBe("done");
    expect(q.store.answers).toHaveLength(1);
    expect(q.types()).toContain("bridge.request_done");
    expect(q.types()).not.toContain("bridge.lease_lost");
  });
});

describe.each(["programs", "seats"] as const)("a turn whose files take long to upload: %s", (queue) => {
  it("keeps its request until they are up, and is answered with them", async () => {
    const ups: ((path: string) => void)[] = [];
    const q = await taken(queue, () => new Promise((done) => ups.push(done)));
    q.finish();
    await real(10);
    for (const n of [1, 2]) {
      // A minute and a half for each file, re-read every 10 s: longer than one lease.
      for (let i = 0; i < 9; i++) {
        q.clock.now += 10_000;
        q.reread();
        await real(3);
      }
      ups.shift()!(`bridge-inbox/o/r1/${n}`);
      await real(10);
    }
    expect(q.store.renewals).toBeGreaterThan(5);
    expect(q.store.doc!.data).toMatchObject({ status: "done", response: { artifacts: [{ path: "bridge-inbox/o/r1/1" }, { path: "bridge-inbox/o/r1/2" }] } });
    expect(q.types()).not.toContain("bridge.lease_lost");
  });

  it("uploads nothing more and writes nothing where the sender cancelled meanwhile, said once", async () => {
    const ups: number[] = [];
    let up!: () => void;
    const q = await taken(queue, (n) => (ups.push(n), new Promise((done) => (up = () => done("p")))));
    q.finish();
    await real(10);
    q.store.set({ status: "cancelled" });
    q.clock.now += 10_000;
    q.reread();
    await real(5);
    up();
    await real(20);
    expect(ups).toEqual([1]);
    expect(q.store.answers).toEqual([]);
    expect(q.store.doc!.data["status"]).toBe("cancelled");
    expect(q.events.filter((e) => e.type === "bridge.request_closed")).toHaveLength(1);
  });
});

it("an upload's time limit goes by its size: half a minute, and about four minutes for the largest file", () => {
  expect(uploadLimitMs(0)).toBe(30_000);
  expect(uploadLimitMs(1_000_000)).toBe(40_000);
  expect(uploadLimitMs(20 * 1024 * 1024)).toBe(240_000);
});
