/**
 * Card ST1 (24 December 2026): a daemon that stops gives up all its holds at the same time, a job that owes its state writes it first, and all of it has one
 * limit. The daemon's own hold manager, job states and `leaveHolds`; a fake Firestore with the holds' rule and a line that answers, hangs or fails; a clock that runs.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { handbackCapMs } from "../src/holds/handback-caps.ts";
import { paymentsAdapter } from "../src/holds/job-adapters.ts";
import { JobStates, type JobAdapter } from "../src/holds/job-state.ts";
import { LAST_WRITES_MS, LEAVE_MS, leaveHolds } from "../src/holds/leave.ts";
import { Holds } from "../src/holds/manager.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HoldsStore, type HoldsFirestore } from "../src/holds/store.ts";
import { renderPlist } from "../src/launchd/plist.ts";
import { CarriedPayments } from "../src/payments/carried.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const START = Date.parse("2026-12-24T15:00:00.000Z");
const ACCOUNT = "openrouter-0123abcd";
const NAMES = ["job-payments", "job-feeds", "anon", ...Array.from({ length: 21 }, (_, i) => `id-${String(i).padStart(2, "0")}`)];
const HOLD = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const JOB = (job: string) => `users/owner/bridge/v1/jobs/${job}`;
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** `lands`: no answer in time, and the write reaches the service only then. */
type Line = (path: string, write: boolean) => "ok" | "hang" | "fail" | { takes: number } | { lands: number };
let fs: FakeFirestore;
const running: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  fs = new FakeFirestore();
});
afterEach(() => {
  for (const stop of running.splice(0)) stop();
  vi.useRealTimers();
});

function machine(name: "mini" | "linuxbox", names: string[] = NAMES) {
  const other = name === "mini" ? "linuxbox" : "mini";
  const doc = baseConfig() as any;
  doc.node = name;
  doc.holds = { enabled: true, identities: names, peers: [other] };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const store = registry.store;
  store.insertPaygAccount({ id: ACCOUNT, provider: "openrouter", label: "the account", fingerprint: "0123abcd", shared: true, capPerDayUsd: 5, kind: "inference" }, new Date(START - 86_400_000));
  const line: { is: Line } = { is: () => "ok" };
  const calls: Array<{ at: number; path: string; write: boolean; done: number | null }> = [];
  const refused: string[] = [];
  const raw = fs.client(name);
  const call = async <T,>(path: string, write: boolean, timeoutMs: number | undefined, does: () => Promise<T>): Promise<T> => {
    const one = { at: Date.now(), path, write, done: null as number | null };
    calls.push(one);
    const how = line.is(path, write);
    if (how === "fail") throw new Error("unreachable");
    if (how === "hang") {
      await sleep(timeoutMs ?? 20_000);
      throw new Error("no answer");
    }
    await sleep(typeof how === "object" ? ("takes" in how ? how.takes : how.lands) : 100);
    // bloomwinnow's rule for a job's state (contract multi-node §13.4): written only while the job's hold names the writer and has not run out.
    const job = /\/jobs\/(.+)$/.exec(path);
    const hold = job ? fs.docs.get(HOLD(`job-${job[1]}`))?.data : undefined;
    if (write && job && (hold?.["holder"] !== name || Date.parse(hold["holdUntil"] as string) <= Date.now())) {
      refused.push(path);
      throw new Error("rule denied");
    }
    const answer = await does();
    one.done = Date.now();
    return answer;
  };
  const client: HoldsFirestore = { get: (p, o) => call(p, false, o?.timeoutMs, () => raw.get(p)), commit: (p, d, o) => call(p, true, o?.timeoutMs, () => raw.commit(p, d, o)) };
  const events: { type: string; level: string; msg: string }[] = [];
  const record = (event: { type: string; level: "info" | "warn"; msg: string }) => void events.push(event);
  const feeds = { mark: 1 };
  const feedsAdapter: JobAdapter = { name: "feeds", staleAfterMs: () => 86_400_000, export: () => ({ mark: feeds.mark }), import: (state) => ((feeds.mark = Math.max(feeds.mark, Number(state["mark"]))), { applied: 1, words: "" }) } as JobAdapter;
  const holds = new Holds({ node: name, store: new HoldsStore(() => ({ store: client, owner: "owner" })), state: new RegistryHoldState({ registry, busy: () => false }), identities: () => names, prefer: () => ({}), peers: () => [other], handbackCapMs, ready: () => true, record });
  registry.setHolds(holds);
  const states = new JobStates({ node: name, session: () => ({ store: client, owner: "owner" }), holds: () => holds, enabled: () => true, adapters: () => [paymentsAdapter({ store, carried: new CarriedPayments(null), chat: { record, own: () => name === "mini" } }), feedsAdapter], record });
  const start = () => {
    holds.start();
    states.start();
  };
  running.push(() => (holds.stop(), states.stop()));
  /** The daemon's own order (main.ts's `stopServices`). How long it took, and what was left. */
  const stop = async (restart = false) => {
    states.stop();
    holds.stop();
    const from = Date.now();
    calls.length = 0;
    events.length = 0;
    let done: { unwritten: string[]; unreleased: string[] } | null = null;
    let took = -1;
    void leaveHolds({ holds, jobStates: states, restart, record }).then((left) => ((done = left), (took = Date.now() - from)));
    for (let ms = 0; ms < 30_000 && done === null; ms += 50) await pass(50);
    return { left: done!, took, from };
  };
  return { name, store, holds, states, line, calls, refused, events, feeds, start, stop };
}
const capOf = (n: { store: Store }) => n.store.paygAccount(ACCOUNT)?.capPerDayUsd;
const cap = (n: { store: Store }, usd: number) => void n.store.updatePaygAccount(ACCOUNT, { capPerDayUsd: usd });
const until = (identity: string) => Date.parse(fs.docs.get(HOLD(identity))!.data["holdUntil"] as string);
const jobWrites = (n: ReturnType<typeof machine>) => n.calls.filter((c) => c.write && c.path.includes("/jobs/"));
const settled = async (n: ReturnType<typeof machine>) => {
  n.start();
  await pass(150_000);
  expect(n.holds.heldNow()).toHaveLength(NAMES.length);
  expect(n.states.owes("payments")).toBe(false);
};

describe("what is owed is written before the release", () => {
  it("a cap set 10 s before the stop is on the other machine when it takes over", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 6);
    await pass(20_000);
    // Written just now, so the usual minute between two writes is not over at the stop.
    cap(mini, 7);
    await pass(10_000);
    expect(mini.states.owes("payments")).toBe(true);
    const { left, took } = await mini.stop();
    expect(left).toEqual({ unwritten: [], unreleased: [] });
    expect(took).toBeLessThanOrEqual(300);
    expect(mini.events.filter((e) => e.level === "warn")).toEqual([]);
    const linuxbox = machine("linuxbox");
    linuxbox.start();
    await pass(300_000);
    expect(linuxbox.holds.usable("job-payments")).toBe(true);
    expect(capOf(linuxbox)).toBe(7);
  });

  it("the state goes out before that job's release, and only that job's", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 7);
    const { from } = await mini.stop();
    expect(jobWrites(mini).map((c) => c.path)).toEqual([JOB("payments")]);
    const release = mini.calls.find((c) => c.path === HOLD("job-payments"))!;
    expect(release.at).toBeGreaterThanOrEqual(jobWrites(mini)[0]!.done!);
    for (const c of mini.calls.filter((one) => one.path.includes("/holds/") && one.path !== HOLD("job-payments"))) expect(c.at).toBe(from);
  });

  it("nothing owed: no state is written, and all 24 go at the same time", async () => {
    const mini = machine("mini");
    await settled(mini);
    const { left, took } = await mini.stop();
    expect(jobWrites(mini)).toEqual([]);
    expect(left).toEqual({ unwritten: [], unreleased: [] });
    expect(took).toBeLessThanOrEqual(150);
    for (const name of NAMES) expect(until(name), name).toBeLessThanOrEqual(Date.now());
  });

  it("a state write under way as the stop begins is waited for, and the newest word lands last", async () => {
    const mini = machine("mini");
    await settled(mini);
    mini.line.is = (path, write) => (write && path === JOB("payments") ? { takes: 1_500 } : "ok");
    cap(mini, 6);
    for (let i = 0; i < 200 && !mini.calls.some((c) => c.write && c.path === JOB("payments") && c.done === null && Date.now() - c.at < 200); i++) await pass(100);
    cap(mini, 7);
    mini.line.is = () => "ok";
    const { left, took } = await mini.stop();
    expect(took).toBeGreaterThan(1_000);
    expect(left).toEqual({ unwritten: [], unreleased: [] });
    expect((fs.docs.get(JOB("payments"))!.data["state"] as any).accounts[ACCOUNT].capDayUsd).toBe(7);
  });

  it("not where the hold is another's by now, nor before the last holder's state was read", async () => {
    const mini = machine("mini");
    mini.line.is = (path) => (path.includes("/jobs/") ? "hang" : "ok");
    mini.start();
    await pass(3_000);
    cap(mini, 7);
    const { left, took } = await mini.stop();
    expect(jobWrites(mini)).toEqual([]);
    expect(left.unwritten).toEqual([]);
    expect(took).toBeLessThanOrEqual(300);
  });
});

describe("the limits", () => {
  it("Firestore silent: the stop ends at the limit, with one warning that names everything", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 7);
    mini.line.is = () => "hang";
    const { left, took } = await mini.stop();
    expect(took).toBeLessThanOrEqual(LEAVE_MS + 50);
    expect(left).toEqual({ unwritten: ["job-payments"], unreleased: [...NAMES].sort() });
    const warned = mini.events.filter((e) => e.type === "holds.stop_unfinished");
    expect(warned).toHaveLength(1);
    expect(warned[0]!.msg).toContain("the last state of job-payments was not written");
    for (const name of NAMES) expect(warned[0]!.msg).toContain(name);
    expect(LAST_WRITES_MS + 1_000).toBeLessThan(LEAVE_MS);
  });

  it("Firestore refusing at once: it ends at once, and says so", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 7);
    mini.line.is = () => "fail";
    const { left, took } = await mini.stop();
    expect(took).toBeLessThanOrEqual(100);
    expect(left).toEqual({ unwritten: ["job-payments"], unreleased: [...NAMES].sort() });
  });

  it("one job's write hanging holds up no other release, and that job is released right after its limit", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 7);
    mini.feeds.mark = 9;
    mini.line.is = (path) => (path === JOB("payments") ? "hang" : "ok");
    const { left, took, from } = await mini.stop();
    expect(left).toEqual({ unwritten: ["job-payments"], unreleased: [] });
    expect(took).toBeGreaterThanOrEqual(LAST_WRITES_MS);
    expect(took).toBeLessThanOrEqual(LAST_WRITES_MS + 200);
    for (const name of NAMES.filter((n) => n !== "job-payments")) expect(until(name) - from, name).toBeLessThanOrEqual(200);
    expect((fs.docs.get(JOB("feeds"))!.data["state"] as any).mark).toBe(9);
  });

  it("a state write that has hung since before the stop does not make it longer", async () => {
    const mini = machine("mini");
    await settled(mini);
    mini.line.is = (path, write) => (write && path === JOB("payments") ? "hang" : "ok");
    cap(mini, 6);
    for (let i = 0; i < 200 && !mini.calls.some((c) => c.write && c.path === JOB("payments") && c.done === null && Date.now() - c.at < 200); i++) await pass(100);
    const { left, took } = await mini.stop();
    expect(left).toEqual({ unwritten: ["job-payments"], unreleased: [] });
    expect(took).toBeLessThanOrEqual(LAST_WRITES_MS + 200);
  });

  it("a last write that reaches the service only after the release is refused: before the other machine has taken the job, and after it has written", async () => {
    for (const lands of [6_000, 400_000]) {
      fs = new FakeFirestore();
      const mini = machine("mini");
      await settled(mini);
      cap(mini, 7);
      mini.line.is = (path, write) => (write && path === JOB("payments") ? { lands } : "ok");
      const { left } = await mini.stop();
      expect(left).toEqual({ unwritten: ["job-payments"], unreleased: [] });
      const before = fs.docs.get(JOB("payments"))!.updateTime;
      const linuxbox = machine("linuxbox");
      if (lands > 60_000) {
        linuxbox.start();
        await pass(200_000);
        cap(linuxbox, 9);
        await pass(100_000);
        expect(fs.docs.get(JOB("payments"))!.data["node"]).toBe("linuxbox");
      }
      const standing = fs.docs.get(JOB("payments"))!.updateTime;
      if (lands < 60_000) expect(standing).toBe(before);
      expect(mini.refused).toEqual([]);
      await pass(lands);
      expect(mini.refused, `${lands}`).toEqual([JOB("payments")]);
      expect((fs.docs.get(JOB("payments"))!.data["state"] as any).accounts[ACCOUNT].capDayUsd).toBe(lands > 60_000 ? 9 : 5);
      linuxbox.holds.stop();
      linuxbox.states.stop();
    }
  });

  it("killed after 5 s, as launchd did until its plist said 30: only the job whose write hangs is left to run out", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 7);
    mini.line.is = (path) => (path === JOB("payments") ? "hang" : "ok");
    mini.states.stop();
    mini.holds.stop();
    void leaveHolds({ holds: mini.holds, jobStates: mini.states, restart: false, record: () => undefined });
    await pass(4_900);
    expect(NAMES.filter((name) => until(name) > Date.now())).toEqual(["job-payments"]);
    expect(until("job-payments") - Date.now()).toBeLessThanOrEqual(115_000);
  });
});

describe("a stop takes nothing more", () => {
  it("a take that is out is given up as it lands, and those that wait their turn are not begun", async () => {
    const mini = machine("mini");
    mini.line.is = (_path, write) => (write ? { takes: 1_000 } : "ok");
    mini.start();
    await pass(300);
    const out = mini.calls.filter((c) => c.write).length;
    expect(out).toBeGreaterThan(0);
    expect(out).toBeLessThan(NAMES.length);
    const { left } = await mini.stop();
    await pass(30_000);
    expect(left).toEqual({ unwritten: [], unreleased: [] });
    expect([...fs.docs.keys()].filter((path) => path.includes("/holds/"))).toHaveLength(out);
    for (const name of NAMES) if (fs.docs.has(HOLD(name))) expect(until(name), name).toBeLessThanOrEqual(Date.now() - 20_000);
  });

  it("a look that is out as the stop begins takes nothing when it is answered, and no other look is begun", async () => {
    const mini = machine("mini");
    mini.line.is = (_path, write) => (write ? "ok" : { takes: 1_000 });
    mini.start();
    await pass(300);
    const { left, took } = await mini.stop();
    await pass(30_000);
    expect(left).toEqual({ unwritten: [], unreleased: [] });
    expect(took).toBeLessThanOrEqual(1_000);
    expect(mini.calls.filter((c) => c.path.includes("/holds/"))).toEqual([]);
    expect([...fs.docs.keys()].filter((path) => path.includes("/holds/"))).toEqual([]);
  });

  it("a pass over the jobs goes on to no further one", async () => {
    const mini = machine("mini");
    mini.line.is = (path) => (path.includes("/jobs/") ? { takes: 2_000 } : "ok");
    mini.start();
    for (let i = 0; i < 200 && !mini.calls.some((c) => c.path.includes("/jobs/")); i++) await pass(100);
    mini.states.stop();
    await pass(10_000);
    expect(mini.calls.filter((c) => c.path === JOB("feeds"))).toEqual([]);
  });

  it("nothing is written for a job given up already", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 7);
    const released = mini.holds.release("job-payments");
    await pass(200);
    await released;
    mini.calls.length = 0;
    const written = mini.states.writeOwed("payments");
    await pass(200);
    expect(await written).toBe(true);
    expect(jobWrites(mini)).toEqual([]);
  });

  it("a restart still keeps its names for 30 s, with what was owed written", async () => {
    const mini = machine("mini");
    await settled(mini);
    cap(mini, 7);
    const { left, from } = await mini.stop(true);
    expect(left).toEqual({ unwritten: [], unreleased: [] });
    for (const name of NAMES) {
      expect(until(name) - from, name).toBeGreaterThanOrEqual(30_000);
      expect(until(name) - from, name).toBeLessThanOrEqual(30_300);
    }
    expect((fs.docs.get(JOB("payments"))!.data["state"] as any).accounts[ACCOUNT].capDayUsd).toBe(7);
  });
});

describe("the wiring", () => {
  it("main.ts stops by it, after the services, and launchd gives it 30 s as systemd does", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toMatch(/jobStates\?\.stop\(\);[\s\S]*holds\?\.stop\(\);[\s\S]*await leaveHolds\(\{ holds, jobStates, restart: takeRestartMark\(restartMarkFile\(DATA_DIR\)\), record: /);
    expect(main).not.toContain("releaseAll");
    expect(renderPlist({ node: "/opt/homebrew/bin/node" })).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>30<\/integer>/);
    expect(readFileSync(new URL("../systemd/onebrowser.service", import.meta.url), "utf8")).toMatch(/^TimeoutStopSec=30$/m);
  });
});
