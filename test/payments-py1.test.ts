/**
 * Card PY1: a new holder of `job-payments` publishes nothing until it can publish what the last one did. Two services over one fake Firestore,
 * the mini with every `.env` key, the other holding Gemini alone; the job goes there and back; the published accounts are the same at every
 * write except `readAt` and a real new check, and the provider calls are counted. Made-up keys only; no value is read from anywhere.
 */
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import sodium from "libsodium-wrappers";
import { parseConfig } from "../src/config/load.ts";
import { paymentsAdapter, seatsReadingAdapter } from "../src/holds/job-adapters.ts";
import { checkState, JobStates, type JobAdapter } from "../src/holds/job-state.ts";
import { jobBlock } from "../src/holds/jobs.ts";
import { HERMES_BEAT_FIELD, latestUse, PeerHermes, PlanCreditFollower } from "../src/holds/plan-credit-follower.ts";
import { PaymentsBeat, PaymentsJob, paymentsOwnerActs } from "../src/holds/payments-job.ts";
import { SeatsReadingGate } from "../src/holds/seats-reading-job.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { CarriedPayments, WITHHELD } from "../src/payments/carried.ts";
import { fingerprintOf, MemoryKeyStore } from "../src/payments/key-store.ts";
import { planCreditVerdict } from "../src/payments/plan-credit.ts";
import { ProgramService } from "../src/programs/service.ts";
import { PageReader } from "../src/payments/pages.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Sealer, UNUSABLE_FOR_MS } from "../src/payments/seal.ts";
import { allowanceOf, Payments, readAtOf } from "../src/payments/service.ts";
import { Spend } from "../src/payments/spend.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { SEAT_SITES, type SeatSite } from "../src/seats/catalog.ts";
import { Store } from "../src/store/index.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { baseConfig, configYaml, yaml } from "./helpers.ts";

const NOW = Date.parse("2026-12-23T20:00:00.000Z");
const OWNER = "ownerUID9";
const V1 = `users/${OWNER}/bridge/v1`;

/** A hold manager's answers for one node. */
function fakeHolds(node: string, governs: () => string[], mine: Set<string>) {
  return {
    node,
    governs: (id: string) => governs().includes(id),
    usable: (id: string) => mine.has(id),
    held: (id: string) => mine.has(id),
    holder: (id: string) => (mine.has(id) ? node : "other"),
    holdsDocument: (id: string) => mine.has(id),
  };
}

const config = (identities: string[] | null, more: (d: any) => void = () => {}) => {
  const doc: any = baseConfig();
  if (identities) doc.holds = { enabled: true, identities };
  more(doc);
  return parseConfig(yaml(doc));
};

/** The shared store: every read, write and delete is noted. */
class FakeCloud {
  readonly docs = new Map<string, Record<string, unknown>>();
  readonly ops: string[] = [];
  down = false;
  client() {
    const self = this;
    return {
      async get(path: string) {
        self.ops.push(`get ${path}`);
        if (self.down) throw new Error("unreachable");
        const data = self.docs.get(path);
        return data ? { path, data: structuredClone(data), updateTime: "v" } : null;
      },
      async patch(path: string, data: Record<string, unknown>) {
        self.ops.push(`patch ${path}`);
        self.docs.set(path, data);
      },
      async delete(path: string) {
        self.ops.push(`delete ${path}`);
        return self.docs.delete(path);
      },
      async commit(path: string, data: Record<string, unknown>) {
        self.ops.push(`commit ${path}`);
        self.docs.set(path, { ...structuredClone(data), updatedAt: new Date(NOW).toISOString() });
        return { updateTime: "v" };
      },
      async since(parent: string, collection: string, _field: string, from: Date, limit: number) {
        self.ops.push(`since ${collection} ${from.toISOString()}`);
        return [...self.docs.entries()]
          .filter(([p, d]) => p.startsWith(`${parent}/${collection}/`) && Date.parse(d["at"] as string) >= from.getTime())
          .slice(0, limit)
          .map(([path, data]) => ({ path, data }));
      },
    };
  }
}

await sodium.ready;
const PUBLIC_KEY = sodium.to_base64(sodium.crypto_box_keypair().publicKey, sodium.base64_variants.ORIGINAL);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "py1-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The cloud, noting each profile as it was written (without `readAt`). */
class NotingCloud extends FakeCloud {
  readonly profiles: { at: number; by: string; doc: any }[] = [];
  override client() {
    const c = super.client();
    return {
      ...c,
      patch: async (path: string, data: Record<string, unknown>) => {
        await c.patch(path, data);
        if (path === `${V1}/profile/current`) {
          const { readAt: _readAt, ...rest } = structuredClone(data) as any;
          this.profiles.push({ at: NOW, by: "", doc: rest });
        }
      },
    };
  }
}

/** One node's payments, wired as main wires it, with the `.env` keys it holds. */
function node(name: string, env: string[], cloud: FakeCloud, startAt = NOW) {
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  const clock = { at: startAt };
  const events: { type: string; msg: string }[] = [];
  const record = (e: { type: string; msg: string }) => events.push(e);
  const mine = new Set<string>();
  const cfg = config(["job-payments"], (d) => {
    d.node = name;
    d.payments = { seal: true, spend: true, publish: true, pages: true };
  });
  const holds = fakeHolds(name, () => cfg.holds.identities, mine);
  const job = new PaymentsJob({ config: () => cfg, gate: (j: string) => jobBlock(holds, j, name), holds: () => holds });
  const carried = new CarriedPayments(join(dir, `${name}-carried.json`));
  const now = () => clock.at;
  const spend = new Spend({ store, config: () => ({ spend: true }), record, now, job: () => job.role() });
  const sealer = new Sealer({ store, keys, config: () => ({ seal: true }), record, now, blocked: () => job.writeBlocked(), shared: () => job.governed() });
  const ownerActs = paymentsOwnerActs({ job, carried, store, now: () => new Date(clock.at) });
  const accounts = new PaygAccounts({ store, keys, sharedByDefault: () => true, record, now: () => new Date(clock.at), onOwnerAct: (act) => ownerActs.account(act) });
  const subscriptions = new PaygSubscriptions({ store, now: () => new Date(clock.at), onRemoved: (id) => ownerActs.subscription(id) });
  /** Every provider call this node makes: the url and whose key (by the made-up value the header carried). */
  const calls: string[] = [];
  const values = new Map(env.map((n) => [n, `MADEUP-${n}-0001`]));
  const payments: Payments = new Payments({
    accounts,
    keys,
    secrets: {
      resolve: async (ref: string) => {
        const n = ref.replace(/^env:/, "");
        if (!values.has(n)) throw new Error("no such key");
        return values.get(n)!;
      },
      presence: async (names: string[]) => Object.fromEntries(names.map((n) => [n, values.has(n)])),
    } as never,
    config: () => cfg.payments,
    subscriptions,
    readings: () => ({}),
    ledger: new PaygReadings(store),
    spend,
    sealer,
    store,
    carried,
    // A made-up key from the daemon's own proof is refused; the test keys are accepted.
    fetch: async (url, init) => {
      const key = Object.values(init.headers).join(" ");
      calls.push(url);
      return { status: key.includes("MADEUP-") ? 200 : 401, json: async () => ({}) };
    },
    now,
    blocked: () => job.blocked(),
    importsConfig: () => name === "mini",
    travels: () => job.governed(),
    record,
    published: async () => (await cloud.client().get(`${V1}/profile/current`))?.data ?? null,
  });
  const profile = () => (!job.writeBlocked() && !spend.catchingUp() && (name === "mini" || carried.seeded) ? payments.profile() : null);
  const client = cloud.client();
  const beat = new PaymentsBeat({ job, session: () => ({ store: client, owner: OWNER }), spend, sealer, profile, record, now });
  const adapter = () => paymentsAdapter({ store, carried, envChecks: () => payments.envChecks(), now: () => new Date(clock.at) });
  const jobStates = () => new JobStates({ node: name, session: () => ({ store: client, owner: OWNER }), holds: () => holds, enabled: () => true, adapters: () => [adapter()], record: (e) => events.push(e), now: () => clock.at });
  const setKey = (name: string, value: string) => values.set(name, value);
  return { jobStates, store, clock, mine, payments, beat, calls, carried, job, accounts, setKey, hold: () => mine.add("job-payments") };
}
type Node = ReturnType<typeof node>;

const ALL = ["GEMINI_API_KEY", "NOUS_API_KEY", "MAPS_API_KEY"];
const seeded = () => {
  const cloud = new NotingCloud();
  cloud.docs.set(`${V1}/seal/current`, { kid: "seal-1", publicKey: PUBLIC_KEY });
  return cloud;
};

/** The job goes to another node: the holder writes its state (a minute on), the other reads it. */
async function hand(from: Node, to: Node) {
  from.clock.at += 61_000;
  to.clock.at = from.clock.at + 1_000;
  await from.jobStates().tick();
  from.mine.clear();
  to.hold();
  await to.jobStates().tick();
}

describe("card PY2: when a figure was read (payments-profile §13)", () => {
  it("a spend figure carries the time it was read, today's where there is one, else the month's; none where nothing was read", async () => {
    const cloud = seeded();
    const n = node("mini", ALL, cloud);
    n.hold();
    await n.payments.sweep();
    const entry = async (id: string) => (JSON.parse(JSON.stringify((await n.payments.profile()).payg)) as { id: string; cap: Record<string, unknown> }[]).find((e) => e.id === id)!;
    const id = (await published(n))[0]!.id;
    expect((await entry(id)).cap).not.toHaveProperty("spentAt");
    // Later than what the check itself read.
    n.clock.at = NOW + 1_860_000;
    const at = new Date(NOW + 1_800_000).toISOString();
    n.store.addPaygReading({ accountId: id, at, balanceUsd: 9, spentUsd: 4, period: "month", spentTodayUsd: 1, usageNote: null, source: "api", ok: true, code: null } as never);
    expect((await entry(id)).cap).toMatchObject({ spentMonthUsd: 4, spentAt: at });
    // The next day: the day's figure is of an ended day and is left out; the month's stands, with its own time.
    n.clock.at = NOW + 86_400_000;
    const cap = (await entry(id)).cap;
    expect(cap).toMatchObject({ spentMonthUsd: 4, spentAt: at });
    expect(cap).not.toHaveProperty("spentTodayUsd");
  });

  it("a plan's allowance carries its newest reading's time: a window's, or the refusal's that marked it out; none where neither is known", () => {
    const w = (readAt: string) => ({ readAt });
    expect(readAtOf({ out: false, windows: [w("2026-12-23T10:00:00Z"), w("2026-12-23T12:00:00Z")] }, "2026-12-23T15:00:00Z")).toEqual({ readAt: "2026-12-23T12:00:00.000Z" });
    expect(readAtOf({ out: true, windows: [w("2026-12-23T12:00:00Z")] }, "2026-12-23T15:00:00Z")).toEqual({ readAt: "2026-12-23T15:00:00.000Z" });
    expect(readAtOf({ out: false }, "2026-12-23T15:00:00Z")).toEqual({});
    expect(allowanceOf(["a", "b"], { a: { out: false, readAt: "2026-12-23T10:00:00.000Z" }, b: { out: false, readAt: "2026-12-23T11:00:00.000Z" } })).toMatchObject({ readAt: "2026-12-23T11:00:00.000Z" });
    expect(allowanceOf(["a"], { a: { out: false } })).not.toHaveProperty("readAt");
  });
});

/** The published accounts of a node, as its profile gives them. */
const published = async (n: Node) => JSON.parse(JSON.stringify((await n.payments.profile()).payg)) as { id: string; usable: boolean; verifiedAt: string | null }[];
const envEntry = <T extends { id: string }>(payg: T[], id: string) => payg.find((p) => p.id === id);

describe("a new holder publishes what the last one did (PY1)", () => {
  /** The mini has every key and has made the sweep's checks; the other node holds Gemini alone. */
  async function setUp() {
    const cloud = seeded();
    const mini = node("mini", ALL, cloud);
    const linux = node("linuxbox", ["GEMINI_API_KEY"], cloud);
    mini.hold();
    await mini.payments.proveAll();
    await mini.payments.sweep();
    await mini.beat.tick();
    return { cloud, mini, linux };
  }

  it("the mini publishes the three keys, Maps unchecked", async () => {
    const { mini } = await setUp();
    const payg = await published(mini);
    expect(payg.filter((p) => p.id.startsWith("env-")).map((p) => p.id)).toEqual(["env-gemini", "env-nous", "env-maps"]);
    expect(envEntry(payg, "env-gemini")).toMatchObject({ usable: true });
    expect(envEntry(payg, "env-maps")).toMatchObject({ usable: false, verifiedAt: null });
  });

  it("which `.env` keys exist travels with or without a check: Maps is carried and listed by the node that lacks it", async () => {
    const { cloud, mini, linux } = await setUp();
    await hand(mini, linux);
    const state = cloud.docs.get(`${V1}/jobs/payments`)!["state"] as any;
    expect(Object.keys(state.env).sort()).toEqual(["env-gemini", "env-maps", "env-nous"]);
    expect(state.env["env-maps"]).toMatchObject({ checkAt: null, ok: null });
    const payg = await published(linux);
    expect(payg.filter((p) => p.id.startsWith("env-")).map((p) => p.id)).toEqual(["env-gemini", "env-nous", "env-maps"]);
  });

  it("the key it holds is published with the carried check until its own is made, the carried one counts as the last, and no call is made", async () => {
    const { cloud, mini, linux } = await setUp();
    const mineBefore = await published(mini);
    await hand(mini, linux);
    const gemini = envEntry(await published(linux), "env-gemini")!;
    expect(gemini).toEqual(envEntry(mineBefore, "env-gemini"));
    expect(gemini).toMatchObject({ usable: true });
    expect(gemini.verifiedAt).not.toBeNull();
    await linux.payments.sweep();
    await linux.beat.tick();
    expect(linux.calls).toEqual([]);
    expect(cloud.docs.has(`${V1}/profile/current`)).toBe(true);
  });

  it("there and back: the published accounts are the same at every write except `readAt`, and no call was made that was not due", async () => {
    const { cloud, mini, linux } = await setUp();
    const miniCalls = mini.calls.length;
    const base = await published(mini);
    await hand(mini, linux);
    await linux.beat.tick();
    await linux.payments.sweep();
    await hand(linux, mini);
    await mini.beat.tick();
    await mini.payments.sweep();
    // the profile is the same document each time it was written (the written ones, then the ones each node would write now)
    const docs = cloud.profiles.map((p) => p.doc.payg);
    expect(docs.length).toBeGreaterThanOrEqual(2);
    for (const d of docs) expect(d).toEqual(docs[0]);
    expect(await published(linux)).toEqual(base);
    expect(await published(mini)).toEqual(base);
    expect(linux.calls).toEqual([]);
    expect(mini.calls.length).toBe(miniCalls);
  });

  it("a check that is due is made, once, and its answer replaces the carried one: the newer of the two stands", async () => {
    const { mini, linux } = await setUp();
    await hand(mini, linux);
    linux.clock.at += 3_600_000 + 5_000;
    await linux.payments.sweep();
    // one proof of the provider's check and one check of the one key it holds
    expect(linux.calls).toHaveLength(2);
    const gemini = envEntry(await published(linux), "env-gemini")!;
    expect(Date.parse(gemini.verifiedAt!)).toBe(linux.clock.at);
  });

  it("a carried check older than this node's own never replaces it", async () => {
    const { mini, linux } = await setUp();
    await hand(mini, linux);
    linux.clock.at += 3_600_000 + 5_000;
    await linux.payments.sweep();
    const own = envEntry(await published(linux), "env-gemini")!.verifiedAt;
    // the mini's older state is read again (a second take)
    await hand(linux, mini);
    await hand(mini, linux);
    expect(envEntry(await published(linux), "env-gemini")!.verifiedAt).toBe(own);
  });
});

describe("the whole profile, with his accounts, plans and order as well (PY1)", () => {
  async function withAccounts() {
    const cloud = seeded();
    const mini = node("mini", ALL, cloud);
    const linux = node("linuxbox", ["GEMINI_API_KEY"], cloud);
    mini.store.insertPaygSubscription({ id: "claude-max", provider: "anthropic", plan: "Claude Max", priceUsd: 200, interval: "month", renewDay: 3, surfaces: ["claude.ai"], note: "" }, new Date(NOW - 3 * 86_400_000));
    const a = await mini.accounts.create({ provider: "openrouter", label: "first", key: "MADEUP-key-mini-0001", capPerDayUsd: 2 });
    await mini.accounts.create({ provider: "fireworks", label: "second", key: "MADEUP-key-mini-0002", shared: false });
    mini.store.savePaymentsScheme({ tiers: [{ kind: "sub", plans: ["claude-max"] }, { kind: "paid", entry: a.id }], crowdMax: 2 }, { [a.id]: 30 }, new Date(NOW).toISOString());
    mini.store.addPaygSpend({ docId: "d1", at: new Date(NOW).toISOString(), day: "2026-12-23", accountId: a.id, provider: "openrouter", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 1.5, costFrom: "provider", requestId: "r", step: "s" }, new Date(NOW).toISOString());
    mini.hold();
    await mini.payments.proveAll();
    await mini.payments.sweep();
    await mini.beat.tick();
    return { cloud, mini, linux };
  }
  const whole = async (n: Node) => JSON.parse(JSON.stringify(await n.payments.profile()));

  it("there and back, the document is the same at every write, and the sweep after each take calls no provider", async () => {
    const { cloud, mini, linux } = await withAccounts();
    const base = await whole(mini);
    const accounts = base.payg.filter((p: any) => !p.id.startsWith("env-"));
    expect(accounts.length).toBe(2);
    expect(accounts[0]).toMatchObject({ label: "first", usable: true });
    const called = mini.calls.length;
    await hand(mini, linux);
    await linux.beat.tick();
    await linux.payments.sweep();
    expect(await whole(linux)).toEqual(base);
    await hand(linux, mini);
    await mini.beat.tick();
    await mini.payments.sweep();
    expect(await whole(mini)).toEqual(base);
    for (const w of cloud.profiles) expect(w.doc).toEqual(base);
    expect(cloud.profiles.length).toBeGreaterThanOrEqual(2);
    expect(linux.calls).toEqual([]);
    expect(mini.calls.length).toBe(called);
  });
});

describe("a key he entered on the standing-by node before it took the job (PY1, measured)", () => {
  it("is published with the check the last holder made of the same key, not as unchecked", async () => {
    const cloud = seeded();
    const mini = node("mini", ALL, cloud);
    const linux = node("linuxbox", ["GEMINI_API_KEY"], cloud);
    const a = await mini.accounts.create({ provider: "openrouter", label: "first", key: "MADEUP-key-mini-0001", capPerDayUsd: 2 });
    mini.hold();
    await mini.payments.proveAll();
    await mini.payments.sweep();
    await mini.beat.tick();
    const base = await published(mini);
    await mini.jobStates().tick();
    // the standing-by node is given the same key for the same account (the owner's press, after it read the state once), then takes the job
    linux.clock.at = mini.clock.at + 1_000;
    linux.mine.add("job-payments");
    await linux.jobStates().tick();
    linux.mine.clear();
    linux.clock.at += 1_000;
    await linux.accounts.replaceKey(a.id, "MADEUP-key-mini-0001");
    await hand(mini, linux);
    await linux.beat.tick();
    const atTake = await published(linux);
    expect(atTake).toEqual(base);
    await linux.payments.sweep();
    expect(linux.calls).toEqual([]);
  });

  /** The mini's account, checked and sealed; the other node is given a key for it while standing by; then it takes the job. */
  async function given(key: string, afterCheck: (mini: Node, id: string) => Promise<void> | void = () => {}) {
    const cloud = seeded();
    const mini = node("mini", ALL, cloud);
    const linux = node("linuxbox", ["GEMINI_API_KEY"], cloud);
    const a = await mini.accounts.create({ provider: "openrouter", label: "first", key: "MADEUP-key-mini-0001", capPerDayUsd: 2 });
    mini.hold();
    await mini.payments.proveAll();
    await mini.payments.sweep();
    await mini.beat.tick();
    mini.clock.at += 5_000;
    await afterCheck(mini, a.id);
    await mini.jobStates().tick();
    linux.clock.at = mini.clock.at + 1_000;
    linux.mine.add("job-payments");
    await linux.jobStates().tick();
    linux.mine.clear();
    linux.clock.at += 1_000;
    await linux.accounts.replaceKey(a.id, key);
    await hand(mini, linux);
    await linux.beat.tick();
    return { linux, id: a.id };
  }

  it("a different key is not given the check made of another: it is unchecked until its own", async () => {
    const { linux, id } = await given("MADEUP-key-linux-0007");
    expect(envEntry(await published(linux), id)).toMatchObject({ usable: false, verifiedAt: null });
  });

  it("a check made before the last holder's own change of the account does not stand for the key", async () => {
    const { linux, id } = await given("MADEUP-key-mini-0001", (mini, id) => {
      mini.accounts.update(id, { capPerDayUsd: 3 });
    });
    expect(envEntry(await published(linux), id)).toMatchObject({ usable: false, verifiedAt: null });
  });
});

describe("a key replaced on the node that holds it (PY1)", () => {
  /** There and back, the mini holding again; its Gemini key then replaced. */
  async function replaced() {
    const cloud = seeded();
    const mini = node("mini", ALL, cloud);
    const linux = node("linuxbox", ["GEMINI_API_KEY"], cloud);
    mini.hold();
    await mini.payments.proveAll();
    await mini.payments.sweep();
    await mini.beat.tick();
    await hand(mini, linux);
    await linux.beat.tick();
    await linux.payments.sweep();
    await hand(linux, mini);
    await mini.beat.tick();
    await mini.payments.sweep();
    expect(envEntry(await published(mini), "env-gemini")).toMatchObject({ usable: true });
    mini.calls.length = 0;
    // The owner replaces the key here; this node looks at it a minute on.
    mini.setKey("GEMINI_API_KEY", "MADEUP-GEMINI_API_KEY-0002");
    mini.clock.at += 61_000;
    return { cloud, mini, linux };
  }

  it("is not claimed usable from the check of the old key (the other node's, carried): unchecked until its own check", async () => {
    const { mini } = await replaced();
    expect(envEntry(await published(mini), "env-gemini")).toMatchObject({ usable: false, verifiedAt: null });
    await mini.beat.tick();
    expect(envEntry(await published(mini), "env-gemini")).toMatchObject({ usable: false, verifiedAt: null });
  });

  it("is checked once, at the next sweep, and then stands on its own check", async () => {
    const { mini } = await replaced();
    await published(mini);
    await mini.payments.sweep();
    expect(mini.calls).toHaveLength(1);
    expect(envEntry(await published(mini), "env-gemini")).toMatchObject({ usable: true });
    expect(Date.parse(envEntry(await published(mini), "env-gemini")!.verifiedAt!)).toBe(mini.clock.at);
    await mini.payments.sweep();
    expect(mini.calls).toHaveLength(1);
  });

  it("a key whose change cannot be told (this process's first sight of it) counts a carried check only if it was made since the process began", async () => {
    const cloud = seeded();
    const mini = node("mini", ALL, cloud);
    mini.hold();
    await mini.payments.proveAll();
    await mini.payments.sweep();
    await mini.beat.tick();
    await mini.jobStates().tick();
    // The other node starts later than the mini's check: its Gemini key may have been changed while it was down.
    const late = node("linuxbox", ["GEMINI_API_KEY"], cloud, mini.clock.at + 3_600_000);
    mini.mine.clear();
    late.hold();
    await late.jobStates().tick();
    await late.beat.tick();
    expect(envEntry(await published(late), "env-gemini")).toMatchObject({ usable: false, verifiedAt: null });
    await late.payments.sweep();
    expect(late.calls.length).toBeGreaterThan(0);
  });
});
