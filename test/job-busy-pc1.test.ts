/**
 * Card PC1, the second reading (24 December 2026): what the owner said or set in the last minute before a hand-back of `job-payments` goes along. Two machines
 * with the daemon's own hold manager, job states and payments adapter, and the join `main.ts` uses (`jobBusyHook`); a fake Firestore, a fake clock, no network.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { PAYMENTS_JOB_HANDBACK_CAP_MS, handbackCapMs } from "../src/holds/handback-caps.ts";
import { paymentsAdapter } from "../src/holds/job-adapters.ts";
import { JobStates } from "../src/holds/job-state.ts";
import { jobBusyHook } from "../src/holds/job-wiring.ts";
import { Holds } from "../src/holds/manager.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { CarriedPayments } from "../src/payments/carried.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const START = Date.parse("2026-12-24T15:00:00.000Z");
const JOB = "job-payments";
const ACCOUNT = "openrouter-0123abcd";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => void vi.useRealTimers());

function pair() {
  const fs = new FakeFirestore();
  const make = (name: "mini" | "linuxbox") => {
    const doc = baseConfig() as any;
    doc.node = name;
    const other = name === "mini" ? "linuxbox" : "mini";
    doc.holds = { enabled: true, identities: [JOB], peers: [other] };
    const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const store = registry.store;
    store.insertPaygAccount({ id: ACCOUNT, provider: "openrouter", label: "the account", fingerprint: "0123abcd", shared: true, capPerDayUsd: 5, kind: "inference" }, new Date(START - 86_400_000));
    const prefer: Record<string, string> = { [JOB]: "linuxbox" };
    const at = { reading: false, answering: false };
    const carried = new CarriedPayments(null);
    let states: JobStates | null = null;
    const state = new RegistryHoldState({ registry, busy: jobBusyHook({ states: () => states, pages: { jobBusy: () => false }, paymentsReading: () => at.reading, paymentsAnswering: () => at.answering, batteryRunning: () => null }) });
    const holds = new Holds({ node: name, store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })), state, identities: () => [JOB], prefer: () => prefer, peers: () => [other], handbackCapMs, ready: () => true, record: () => undefined });
    registry.setHolds(holds);
    states = new JobStates({ node: name, session: () => ({ store: fs.client(name), owner: "owner" }), holds: () => holds, enabled: () => true, adapters: () => [paymentsAdapter({ store, carried, chat: { record: () => undefined, own: () => name === "mini" } })], record: () => undefined });
    return { name, store, holds, states, prefer, at, beatAt: -Infinity };
  };
  const mini = make("mini");
  const linuxbox = make("linuxbox");
  const step = async (seconds: number, each: () => void = () => undefined) => {
    for (let s = 0; s < seconds; s += 5) {
      vi.setSystemTime(Date.now() + 5_000);
      for (const n of [mini, linuxbox]) {
        if (Date.now() - n.beatAt >= 30_000) {
          n.beatAt = Date.now();
          fs.setHeartbeat("owner", n.name, { lastSeen: new Date().toISOString(), ...n.holds.heartbeatFields() });
        }
        await n.holds.tick();
        await n.states.tick();
      }
      each();
    }
  };
  /** Linuxbox runs payments; then the job is wanted back on the mini. */
  const running = async () => {
    await step(300);
    expect(linuxbox.holds.usable(JOB)).toBe(true);
    mini.prefer[JOB] = "mini";
    linuxbox.prefer[JOB] = "mini";
  };
  return { mini, linuxbox, step, running };
}
const capOf = (n: { store: Store }) => n.store.paygAccount(ACCOUNT)?.capPerDayUsd;

describe("nothing said or set in the last minute before the hand-back stays behind", () => {
  it("a cap and a message, at whatever moment of the hand-over they come", async () => {
    for (let wait = 0; wait <= 90; wait += 5) {
      const { mini, linuxbox, step, running } = pair();
      await running();
      await step(wait);
      // What is set once the job has gone is refused by the page (409); here it is the last thing set while it was still held.
      if (!linuxbox.holds.usable(JOB)) break;
      linuxbox.store.updatePaygAccount(ACCOUNT, { capPerDayUsd: 7 });
      linuxbox.store.addPaymentsChat({ at: new Date(), role: "user", text: `said ${wait} s into it` });
      await step(400);
      expect(mini.holds.usable(JOB), `${wait} s`).toBe(true);
      expect(capOf(mini), `${wait} s`).toBe(7);
      expect(mini.store.paymentsChat().map((m) => m.text), `${wait} s`).toEqual([`said ${wait} s into it`]);
    }
  });

  it("an answer still being made: the job stays until it is there and written, then goes", async () => {
    const { mini, linuxbox, step, running } = pair();
    await running();
    linuxbox.at.answering = true;
    linuxbox.store.addPaymentsChat({ at: new Date(), role: "user", text: "the question" });
    await step(200);
    expect(linuxbox.holds.usable(JOB)).toBe(true);
    linuxbox.store.addPaymentsChat({ at: new Date(), role: "assistant", text: "the answer" });
    linuxbox.at.answering = false;
    await step(300);
    expect(mini.holds.usable(JOB)).toBe(true);
    expect(mini.store.paymentsChat().map((m) => m.text)).toEqual(["the question", "the answer"]);
  });

  it("a page being read holds it as before; with nothing owed it goes at once; at most the 30 minutes", async () => {
    const idle = pair();
    await idle.running();
    await idle.step(200);
    expect(idle.mini.holds.usable(JOB)).toBe(true);
    const reading = pair();
    await reading.running();
    reading.linuxbox.at.reading = true;
    await reading.step(PAYMENTS_JOB_HANDBACK_CAP_MS / 1000 - 60);
    expect(reading.linuxbox.holds.usable(JOB)).toBe(true);
    await reading.step(400);
    expect(reading.mini.holds.usable(JOB)).toBe(true);
  });
});

describe("the join itself", () => {
  const hook = (over: { owes?: string; pages?: string; reading?: boolean; answering?: boolean; battery?: string } = {}) =>
    jobBusyHook({ states: () => ({ owes: (job) => job === over.owes }), pages: { jobBusy: (job) => job === over.pages }, paymentsReading: () => over.reading === true, paymentsAnswering: () => over.answering === true, batteryRunning: () => over.battery ?? null });
  const all = ["job-payments", "job-seats-reading", "job-front-page", "job-localnews", "job-feeds", "anon", "seat-chatgpt"];
  const busy = (over: Parameters<typeof hook>[0]) => all.filter(hook(over));

  it("each part keeps its own job, and no other", () => {
    expect(busy({})).toEqual([]);
    expect(busy({ reading: true })).toEqual(["job-payments"]);
    expect(busy({ answering: true })).toEqual(["job-payments"]);
    expect(busy({ owes: "payments" })).toEqual(["job-payments"]);
    expect(busy({ battery: "m/x" })).toEqual(["job-seats-reading"]);
    expect(busy({ owes: "seats-reading" })).toEqual(["job-seats-reading"]);
    expect(busy({ pages: "front-page" })).toEqual(["job-front-page"]);
    expect(busy({ owes: "localnews" })).toEqual(["job-localnews"]);
    expect(all.filter(jobBusyHook({ states: () => null, pages: { jobBusy: () => false }, paymentsReading: () => false, paymentsAnswering: () => false, batteryRunning: () => null }))).toEqual([]);
  });

  it("main.ts gives it its parts, and the hold state asks it", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("const jobBusy = jobBusyHook({ states: () => jobStates, pages: frontPages, paymentsReading: () => paygPages.busy, paymentsAnswering: () => paymentsChat.busy, readingSite: () => seatReader.reading, batteryRunning: () => battery.running });");
    expect(main).toMatch(/new RegistryHoldState\(\{[^\n]*\|\| jobBusy\(identity\) \}\);/);
    expect(main).toMatch(/const paymentsChat = new Chat\(/);
    expect(main).toContain("chat: paymentsChat }");
    expect(main.match(/new Chat\(/g)).toHaveLength(1);
  });
});
