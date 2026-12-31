/**
 * Card P4 (contract proposals/multi-node.md §14.3, §14.4): payments and the daily seats reading as run-once jobs. Fakes only: the shared store
 * is an object in memory that refuses `sealed/` and `profile/` writes of a node not holding `job-payments` (the mini excepted, as bloomwinnow's
 * rule is for now), the key store is in memory and no provider or site is called.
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
import { CarriedPayments, cleanState, WITHHELD } from "../src/payments/carried.ts";
import { fingerprintOf, MemoryKeyStore } from "../src/payments/key-store.ts";
import { planCreditVerdict, takePlanCredit } from "../src/payments/plan-credit.ts";
import { ProgramService } from "../src/programs/service.ts";
import { PageReader } from "../src/payments/pages.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { Sealer, UNUSABLE_FOR_MS } from "../src/payments/seal.ts";
import { Payments } from "../src/payments/service.ts";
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
  dir = mkdtempSync(join(tmpdir(), "p4job-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** One node's payments, wired as main wires it. */
function node(name: string, identities: string[] | null, cloud: FakeCloud) {
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  const clock = { at: NOW };
  const events: { type: string; msg: string }[] = [];
  const record = (e: { type: string; msg: string }) => events.push(e);
  const mine = new Set<string>();
  const cfg = config(identities, (d) => {
    d.node = name;
    d.payments = { seal: true, spend: true, publish: true, pages: true };
  });
  const holds = fakeHolds(name, () => cfg.holds.identities, mine);
  const governedHolds = identities ? holds : null;
  const gate = (job: string) => jobBlock(governedHolds, job, name);
  const job = new PaymentsJob({ config: () => cfg, gate, holds: () => governedHolds });
  const carried = new CarriedPayments(join(dir, `${name}-carried.json`));
  const now = () => clock.at;
  const spend = new Spend({ store, config: () => ({ spend: true }), record, now, job: () => job.role() });
  const sealer = new Sealer({ store, keys, config: () => ({ seal: true }), record, now, blocked: () => job.writeBlocked(), shared: () => job.governed() });
  const ownerActs = paymentsOwnerActs({ job, carried, store, now: () => new Date(clock.at) });
  const accounts = new PaygAccounts({ store, keys, sharedByDefault: () => true, record, now: () => new Date(clock.at), onOwnerAct: (act) => ownerActs.account(act) });
  const subscriptions = new PaygSubscriptions({ store, now: () => new Date(clock.at), onRemoved: (id) => ownerActs.subscription(id) });
  const fetched: string[] = [];
  const payments = new Payments({
    accounts,
    keys,
    secrets: { resolve: async () => "", presence: async () => ({}) },
    config: () => cfg.payments,
    subscriptions,
    readings: () => ({}),
    ledger: new PaygReadings(store),
    spend,
    sealer,
    store,
    carried,
    fetch: async (url) => (fetched.push(url), { status: 401, json: async () => ({}) }),
    now,
    blocked: () => job.blocked(),
    importsConfig: () => !job.governed() || name === "mini",
    travels: () => job.governed(),
    record,
    published: async () => (await cloud.client().get(`${V1}/profile/current`))?.data ?? null,
  });
  const profile = () => (!job.writeBlocked() && !spend.catchingUp() && (name === "mini" || carried.seeded) ? payments.profile() : null);
  const client = cloud.client();
  const beat = new PaymentsBeat({ job, session: () => ({ store: client, owner: OWNER }), spend, sealer, profile, record, now });
  const hold = () => mine.add("job-payments");
  const add = async (label: string, key: string, capPerDayUsd: number | null = null) => accounts.create({ provider: "openrouter", label, key, capPerDayUsd });
  const adapter = () => paymentsAdapter({ store, carried, now: () => new Date(clock.at) });
  /** This node's job states over the fake cloud. */
  const jobStates = () => new JobStates({ node: name, session: () => ({ store: client, owner: OWNER }), holds: () => holds, enabled: () => true, adapters: () => [adapter()], record: (e) => events.push(e), now: () => clock.at });
  return { adapter, jobStates, subscriptions, store, keys, clock, events, mine, cfg, holds, job, carried, spend, sealer, accounts, payments, profile, beat, client, hold, add, fetched };
}

const writes = (cloud: FakeCloud) => cloud.ops.filter((o) => /^(patch|delete) .*\/(sealed|profile)\//.test(o));
const seeded = () => {
  const cloud = new FakeCloud();
  cloud.docs.set(`${V1}/seal/current`, { kid: "seal-1", publicKey: PUBLIC_KEY });
  return cloud;
};

describe("payments on `job-payments`' holder alone", () => {
  for (const name of ["mini", "linuxbox"]) {
    it(`${name}, standing by, makes no proof, check, seal, delete, spend read or profile`, async () => {
      const cloud = seeded();
      const n = node(name, ["job-payments"], cloud);
      const a = await n.add("one", "MADEUP-key-one-0001");
      n.store.setPaygSealed(a.id, "seal-0", "old", new Date(NOW - 3_600_000).toISOString());
      n.store.updatePaygAccount(a.id, { shared: false });
      await n.payments.proveAll();
      await n.payments.sweep();
      await n.payments.check(a.id);
      expect(await n.payments.probe("openrouter", "MADEUP-x")).toEqual({ word: "unchecked" });
      await n.sealer.pass(n.client, OWNER);
      await n.spend.pass(n.client, OWNER);
      await n.beat.tick();
      expect(n.profile()).toBeNull();
      expect(n.fetched).toEqual([]);
      expect(cloud.ops).toEqual([]);
    });
  }

  it("the mini holding it seals and may publish; losing it, writes nothing", async () => {
    const cloud = seeded();
    const n = node("mini", ["job-payments"], cloud);
    const a = await n.add("one", "MADEUP-key-one-0001");
    n.hold();
    await n.sealer.pass(n.client, OWNER);
    expect(writes(cloud)).toEqual([`patch ${V1}/sealed/${a.id}`]);
    n.mine.clear();
    n.store.updatePaygAccount(a.id, { shared: false });
    await n.sealer.pass(n.client, OWNER);
    expect(writes(cloud)).toHaveLength(1);
    expect(n.profile()).toBeNull();
  });

  it("a hold this node only goes on alone with, not named in the document, writes nothing", async () => {
    const cloud = seeded();
    const n = node("mini", ["job-payments"], cloud);
    await n.add("one", "MADEUP-key-one-0001");
    n.hold();
    n.holds.holdsDocument = () => false;
    await n.sealer.pass(n.client, OWNER);
    expect(writes(cloud)).toEqual([]);
    expect(n.profile()).toBeNull();
  });

  it("with the job not named, the mini seals, deletes, reads spend and publishes as before, and keeps no file", async () => {
    const cloud = seeded();
    const n = node("mini", null, cloud);
    const a = await n.add("one", "MADEUP-key-one-0001");
    await n.sealer.pass(n.client, OWNER);
    await n.spend.pass(n.client, OWNER);
    expect(n.job.blocked()).toBeNull();
    expect(n.job.writeBlocked()).toBeNull();
    expect(n.spend.catchingUp()).toBe(false);
    expect(await n.profile()).not.toBeNull();
    // As before the rule on ended days: every figure, at any hour.
    n.clock.at = Date.parse("2026-12-24T00:01:00.000Z");
    expect(((await n.profile())!.payg[0] as any).cap).toEqual({ perDayUsd: null, spentTodayUsd: 0, perMonthUsd: null, spentMonthUsd: 0 });
    n.clock.at = NOW;
    // The first read goes back three days, as before, not to the month's start.
    expect(cloud.ops).toContain(`since spend ${new Date(NOW - 3 * 86_400_000).toISOString()}`);
    n.store.updatePaygAccount(a.id, { shared: false });
    await n.sealer.pass(n.client, OWNER);
    expect(writes(cloud)).toEqual([`patch ${V1}/sealed/${a.id}`, `delete ${V1}/sealed/${a.id}`]);
    await n.beat.tick();
    const states = new JobStates({ node: "mini", session: () => ({ store: n.client, owner: OWNER }), holds: () => n.holds, enabled: () => true, adapters: () => [paymentsAdapter({ store: n.store, carried: n.carried })], record: () => {}, now: () => NOW });
    expect(states.pending("payments")).toBeNull();
    await states.tick();
    expect(cloud.ops.filter((o) => o.includes("/jobs/") || o.includes("/holds/"))).toEqual([]);
    expect(existsSync(join(dir, "mini-carried.json"))).toBe(false);
  });

  it("the page reader refuses on a standby and its schedule visits nothing", async () => {
    const n = node("mini", ["job-payments"], seeded());
    const reader = new PageReader({
      store: n.store,
      config: () => n.cfg.payments,
      seats: () => null,
      browse: () => {
        throw new Error("a standby opened a page");
      },
      makeRunning: () => false,
      driver: () => ({ ok: true }),
      subscriptions: () => [],
      accounts: async () => [{ id: "a", provider: "fireworks" }],
      ledger: new PaygReadings(n.store),
      record: () => {},
      blocked: () => n.job.blocked(),
    });
    const page = (await reader.pages()).find((p) => p.applies)!;
    expect(await reader.refusal(page.id, { manual: true })).toBe("held_elsewhere");
    await reader.tick(new Date("2026-12-23T10:00:00Z"));
    n.hold();
    expect(await reader.refusal(page.id, { manual: true })).toBeNull();
  });

  it("a new holder that is not the mini reads the month's spend, seals its own keys and publishes a profile at once", async () => {
    const cloud = seeded();
    const n = node("linuxbox", ["job-payments"], cloud);
    const a = await n.add("two", "MADEUP-key-two-0002");
    n.hold();
    n.adapter().import({}, { node: "mini", updatedAt: NOW });
    await n.beat.tick();
    expect(cloud.ops).toContain("since spend 2026-12-01T00:00:00.000Z");
    expect(writes(cloud)).toEqual([`patch ${V1}/sealed/${a.id}`, `patch ${V1}/profile/current`]);
    await n.beat.tick();
    expect(writes(cloud)).toHaveLength(2);
  });
});

const MINI = "MADEUP-key-mini-0001";

/** The mini holds the job, does its work and writes `jobs/payments`; the next node then takes over and reads it. */
async function takeover(prepare: (mini: ReturnType<typeof node>) => Promise<void> | void, before: (next: ReturnType<typeof node>) => Promise<void> | void = () => {}) {
  const cloud = seeded();
  const mini = node("mini", ["job-payments"], cloud);
  await prepare(mini);
  mini.hold();
  await mini.beat.tick();
  await mini.jobStates().tick();
  const next = node("linuxbox", ["job-payments"], cloud);
  await before(next);
  mini.mine.clear();
  next.hold();
  await next.jobStates().tick();
  return { cloud, mini, next };
}

/** The job goes to another node: the holder writes its state (a minute on), the other reads it. */
async function hand(from: ReturnType<typeof node>, to: ReturnType<typeof node>) {
  from.clock.at += 61_000;
  to.clock.at = from.clock.at + 1_000;
  await from.jobStates().tick();
  from.mine.clear();
  to.hold();
  await to.jobStates().tick();
}

const stateOf = (cloud: FakeCloud) => cloud.docs.get(`${V1}/jobs/payments`)!["state"] as any;

describe("one account, one id on every node", () => {
  const setUp = async (mini: ReturnType<typeof node>) => {
    mini.store.insertPaygSubscription({ id: "claude-max", provider: "anthropic", plan: "Claude Max", priceUsd: 200, interval: "month", renewDay: 3, surfaces: ["claude.ai"], note: "" }, new Date(NOW - 3 * 86_400_000));
    const a = await mini.add("first", MINI, 2);
    const b = await mini.accounts.create({ provider: "fireworks", label: "second", key: "MADEUP-key-mini-0002", shared: false });
    mini.store.setPaygCheck(a.id, { ok: true, code: null, creditLeftUsd: 7 }, new Date(NOW));
    mini.store.setPaygCheck(b.id, { ok: true, code: null, creditLeftUsd: null }, new Date(NOW));
    mini.store.savePaymentsScheme({ tiers: [{ kind: "sub", plans: ["claude-max"] }, { kind: "paid", entry: a.id }], crowdMax: 2 }, { [a.id]: 30 }, new Date(NOW).toISOString());
    mini.store.addPaygSpend({ docId: "d1", at: new Date(NOW).toISOString(), day: "2026-12-23", accountId: a.id, provider: "openrouter", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 1.5, costFrom: "provider", requestId: "r", step: "s" }, new Date(NOW).toISOString());
  };

  it("the mini's profile and the new holder's are the same document for the same facts", async () => {
    const { cloud, mini, next } = await takeover(setUp);
    const of = async (n: ReturnType<typeof node>) => JSON.parse(JSON.stringify(await n.payments.profile()));
    const theirs = await of(mini);
    const mine = await of(next);
    // `first` comes whole from the state (its copy was sealed); `second` was never sealed, so its published entry is left as it is.
    expect(mine).toEqual(theirs);
    expect(mine.payg.map((p: any) => p.fingerprint)).toEqual(mini.accounts.list().map((x) => x.fingerprint));
    expect(mine.payg[0]).toMatchObject({ label: "first", usable: true, cap: { perDayUsd: 2, spentTodayUsd: 1.5, perMonthUsd: 30, spentMonthUsd: 1.5 } });
    expect(mine.scheme.tiers).toHaveLength(2);
    expect(Object.keys(stateOf(cloud).accounts)).toEqual(theirs.payg.map((p: any) => p.id));
    await next.beat.tick();
    expect((cloud.docs.get(`${V1}/profile/current`) as any).payg).toHaveLength(2);
  });

  it("an account with no key here is never checked, sealed or deleted, and says so", async () => {
    const { cloud, mini, next } = await takeover(setUp);
    const [a] = mini.accounts.list();
    const before = writes(cloud).filter((o) => o.includes("/sealed/"));
    next.clock.at += 2 * UNUSABLE_FOR_MS;
    next.store.setPaygCheck(a!.id, { ok: false, code: "unauthorized", creditLeftUsd: null }, new Date(NOW));
    next.store.setPaygUnusableSince(a!.id, new Date(NOW - 2 * UNUSABLE_FOR_MS).toISOString());
    await next.payments.sweep();
    await next.payments.check(a!.id);
    await next.sealer.pass(next.client, OWNER);
    await next.beat.tick();
    expect(next.fetched).toEqual([]);
    expect(writes(cloud).filter((o) => o.includes("/sealed/"))).toEqual(before);
    const view = (await next.payments.accounts())[0]!;
    expect(view).toMatchObject({ noKey: true, sealed: { state: "no_key" } });
    const overview = await next.payments.overview();
    expect(overview.payg[0]!.channel).toMatchObject({ reason: "no_key", move: "you" });
  });

  it("with a record of its own from before, a keyless account's copy still is not deleted by `shared off` or `unusable` from elsewhere", async () => {
    const { cloud, mini, next } = await takeover(setUp);
    const id = mini.accounts.list()[0]!.id;
    next.store.setPaygSealed(id, "seal-1", "f", new Date(NOW - 5 * 86_400_000).toISOString());
    next.store.updatePaygAccount(id, { shared: false }, new Date(next.clock.at));
    await next.sealer.pass(next.client, OWNER);
    expect(cloud.ops.filter((o) => o.startsWith("delete"))).toEqual([]);
    expect(cloud.docs.has(`${V1}/sealed/${id}`)).toBe(true);
  });

  for (const what of ["removes it", "turns sharing off"] as const) {
    it(`when he ${what} on the node without the key, the copy is deleted: it is his act`, async () => {
      const { cloud, mini, next } = await takeover(setUp);
      const id = mini.accounts.list()[0]!.id;
      expect(cloud.docs.has(`${V1}/sealed/${id}`)).toBe(true);
      if (what === "removes it") await next.accounts.remove(id);
      else next.accounts.update(id, { shared: false });
      await next.sealer.pass(next.client, OWNER);
      expect(cloud.docs.has(`${V1}/sealed/${id}`)).toBe(false);
    });
  }

  it("sharing turned off and on again before the copy was deleted leaves it", async () => {
    const { cloud, mini, next } = await takeover(setUp);
    const id = mini.accounts.list()[0]!.id;
    next.accounts.update(id, { shared: false });
    next.accounts.update(id, { shared: true });
    await next.sealer.pass(next.client, OWNER);
    expect(cloud.docs.has(`${V1}/sealed/${id}`)).toBe(true);
  });

  it("entering the key attaches to the existing id, and is then checked and sealed under it", async () => {
    const { cloud, mini, next } = await takeover(setUp);
    const id = mini.accounts.list()[0]!.id;
    await expect(next.accounts.create({ provider: "openrouter", label: "again", key: MINI })).rejects.toMatchObject({ status: 409, code: "no_key_here" });
    const updatedAt = next.store.paygAccount(id)!.updatedAt;
    next.clock.at += 1_000;
    const attached = await next.accounts.replaceKey(id, MINI);
    expect(attached).toMatchObject({ id, updatedAt, label: "first", capPerDayUsd: 2 });
    expect(attached.noKey).toBeUndefined();
    cloud.ops.length = 0;
    await next.sealer.pass(next.client, OWNER);
    expect(writes(cloud)).toEqual([`patch ${V1}/sealed/${id}`]);
    await next.payments.check(id);
    expect(next.fetched.length).toBeGreaterThan(0);
    const third = await next.accounts.create({ provider: "fireworks", label: "another", key: "MADEUP-key-linux-0009", separate: true });
    expect(third.id).not.toBe(mini.accounts.list()[1]!.id);
  });

  it("accounts entered separately on both nodes are not merged: each keeps its own id, cap and spend", async () => {
    const { next, mini } = await takeover(setUp, async (n) => {
      n.clock.at += 60_000;
      await n.add("entered here", MINI, 9);
    });
    const rows = next.accounts.list().filter((a) => a.provider === "openrouter");
    expect(rows.map((a) => [a.label, a.capPerDayUsd, !!a.noKey])).toEqual([["first", 2, true], ["entered here", 9, false]]);
    expect(rows[1]!.id).not.toBe(mini.accounts.list()[0]!.id);
    expect((await next.payments.accounts()).find((a) => a.id === rows[1]!.id)!.spentTodayUsd).toBe(0);
  });

  it("edits and removals go forward to the next holder and no older state brings them back", async () => {
    const { cloud, mini, next } = await takeover(setUp);
    const [a, b] = mini.accounts.list().map((x) => x.id);
    const old = structuredClone(stateOf(cloud));
    next.clock.at += 3_600_000;
    next.accounts.update(a!, { label: "renamed", capPerDayUsd: 1, shared: false });
    await next.accounts.remove(b!);
    new PaygSubscriptions({ store: next.store, onRemoved: (id) => paymentsOwnerActs({ job: next.job, carried: next.carried, store: next.store, now: () => new Date(next.clock.at) }).subscription(id) }).remove("claude-max");
    await hand(next, mini);
    expect(mini.accounts.list()).toMatchObject([{ id: a, label: "renamed", capPerDayUsd: 1, shared: false }]);
    expect(mini.store.paygSubscriptions()).toEqual([]);
    // The older state, read again, changes nothing: here and on a node that only has the file.
    mini.adapter().import(old, { node: "linuxbox", updatedAt: NOW });
    expect(mini.accounts.list()).toMatchObject([{ id: a, label: "renamed", capPerDayUsd: 1, shared: false }]);
    expect(mini.store.paygSubscriptions()).toEqual([]);
    expect(mini.adapter().export()["accounts"]).toMatchObject({ [b!]: { removedAt: expect.any(String) } });
    next.adapter().import(old, { node: "mini", updatedAt: NOW });
    expect(next.accounts.list().map((x) => x.id)).toEqual([a]);
  });

  it("the mini holds a cap and the spend towards it after the job comes back", async () => {
    const { mini, next } = await takeover(setUp);
    const id = mini.accounts.list()[0]!.id;
    next.store.addPaygSpend({ docId: "d2", at: new Date(NOW).toISOString(), day: "2026-12-23", accountId: id, provider: "openrouter", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 2.25, costFrom: "provider", requestId: "r2", step: "s" }, new Date(NOW).toISOString());
    await hand(next, mini);
    expect((await mini.payments.accounts())[0]).toMatchObject({ spentTodayUsd: 2.25, capped: true, usable: false });
    mini.clock.at += 86_400_000;
    expect((await mini.payments.accounts())[0]).toMatchObject({ capped: false });
  });

  it("takes the plans of its own config in on the mini and where the job is not named, never on a node standing in for it", () => {
    const plansOf = (name: string, identities: string[] | null) => {
      const n = node(name, identities, seeded());
      n.cfg.payments!.subscriptions = [{ id: "a-plan", provider: "openai", plan: "Plus", surfaces: ["codex"] }] as never;
      n.payments.start();
      n.payments.stop();
      return n.subscriptions.list().map((r) => r.id);
    };
    expect(plansOf("mini", ["job-payments"])).toEqual(["a-plan"]);
    expect(plansOf("mini", null)).toEqual(["a-plan"]);
    expect(plansOf("linuxbox", ["job-payments"])).toEqual([]);
  });

  it("a node that has read no earlier holder's state publishes no profile", async () => {
    const cloud = seeded();
    const n = node("linuxbox", ["job-payments"], cloud);
    await n.add("only mine", MINI);
    n.hold();
    await n.jobStates().tick();
    await n.beat.tick();
    expect(cloud.docs.has(`${V1}/profile/current`)).toBe(false);
  });
});

describe("the profile from a holder without the keys", () => {
  const at = (iso: string) => Date.parse(iso);
  const spend = (n: ReturnType<typeof node>, accountId: string, iso: string, day: string, costUsd: number) =>
    n.store.addPaygSpend({ docId: `${accountId}-${iso}`, at: iso, day, accountId, provider: "openrouter", model: "m", inputTokens: 1, outputTokens: 1, costUsd, costFrom: "provider", requestId: "r", step: "s" }, iso);
  const published = (cloud: FakeCloud) => cloud.docs.get(`${V1}/profile/current`) as any;
  const shared = async (mini: ReturnType<typeof node>) => {
    for (const [label, key] of [["one", MINI], ["two", "MADEUP-key-mini-0002"], ["three", "MADEUP-key-mini-0003"]] as const) {
      const a = await mini.add(label, key, 5);
      mini.store.setPaygCheck(a.id, { ok: true, code: null, creditLeftUsd: null }, new Date(NOW));
    }
  };

  it("publishes the same accounts, fingerprints and order as before the takeover", async () => {
    const { cloud, mini, next } = await takeover(shared);
    const before = structuredClone(published(cloud).payg);
    await next.beat.tick();
    expect(published(cloud).payg).toEqual(before);
    expect(before.map((p: any) => p.fingerprint)).toEqual(mini.accounts.list().map((a) => a.fingerprint));
    expect(before.every((p: any) => p.shared && p.usable && p.cap.perDayUsd === 5)).toBe(true);
    expect(next.events.filter((e) => e.type === "payments.profile_entry_kept")).toEqual([]);
  });

  it("a changed key is published together with its copy, never ahead of it, and an older state does not bring the old one back", async () => {
    const cloud = seeded();
    const mini = node("mini", ["job-payments"], cloud);
    await shared(mini);
    mini.hold();
    await mini.beat.tick();
    await mini.jobStates().tick();
    const old = structuredClone(stateOf(cloud));
    const id = mini.accounts.list()[0]!.id;
    const [was, will] = [fingerprintOf(MINI), fingerprintOf("MADEUP-key-mini-new1")];
    const pair = () => [published(cloud).payg[0].fingerprint, (cloud.docs.get(`${V1}/sealed/${id}`) as any).fingerprint];
    expect(pair()).toEqual([was, was]);
    mini.clock.at += 61_000;
    await mini.accounts.replaceKey(id, "MADEUP-key-mini-new1");
    // The profile written before the copy still says the key that is sealed.
    expect(((await mini.payments.profile()).payg[0] as any).fingerprint).toBe(was);
    await mini.beat.tick();
    expect(pair()).toEqual([will, will]);
    const next = node("linuxbox", ["job-payments"], cloud);
    await hand(mini, next);
    next.adapter().import(old, { node: "mini", updatedAt: NOW });
    await next.beat.tick();
    expect(pair()).toEqual([will, will]);
    expect((next.adapter().export() as any).accounts[id].fingerprint).toBe(will);
  });

  it("a state without a fingerprint removes nothing: the published entry is left, only ever tightened, and said once", async () => {
    const { cloud, mini, next } = await takeover(async (mini) => {
      await shared(mini);
      mini.accounts.update(mini.accounts.list()[1]!.id, { shared: false });
    });
    const [, id] = mini.accounts.list().map((a) => a.id);
    const before = structuredClone(published(cloud).payg);
    await next.beat.tick();
    next.clock.at += 13 * 3_600_000;
    await next.beat.tick();
    expect(published(cloud).payg.map((p: any) => [p.id, p.fingerprint])).toEqual(before.map((p: any) => [p.id, p.fingerprint]));
    expect(published(cloud).payg[1].shared).toBe(false);
    const said = next.events.filter((e) => e.type === "payments.profile_entry_kept");
    expect(said).toHaveLength(1);
    expect(said[0]!.msg).toContain(id!);
    expect(said[0]!.msg).not.toContain("two");
  });

  it("writes no profile without the account where the published one cannot be read", async () => {
    const { cloud, mini, next } = await takeover(async (mini) => {
      await shared(mini);
      mini.accounts.update(mini.accounts.list()[1]!.id, { shared: false });
    });
    const before = structuredClone(published(cloud));
    cloud.down = true;
    for (let i = 0; i < 3; i++) await next.beat.tick().catch(() => undefined);
    await expect(next.payments.profile()).rejects.toThrow("cannot be read");
    cloud.down = false;
    expect(published(cloud)).toEqual(before);
    expect(next.events.filter((e) => e.type === "payments.profile_entry_kept")).toHaveLength(1);
    expect(mini.accounts.list()).toHaveLength(3);
  });

  it("is published again within a day with nothing changed, `readAt` new and the readings' own times as they were", async () => {
    const { cloud, next } = await takeover(shared);
    await next.beat.tick();
    const first = structuredClone(published(cloud));
    next.clock.at += 60_000;
    const count = writes(cloud).length;
    await next.beat.tick();
    expect(writes(cloud)).toHaveLength(count);
    next.clock.at += 12 * 3_600_000;
    await next.beat.tick();
    expect(published(cloud).readAt).toEqual(new Date(next.clock.at));
    expect(published(cloud).payg.map((p: any) => p.verifiedAt)).toEqual(first.payg.map((p: any) => p.verifiedAt));
  });

  for (const [edge, before, after, day, gone] of [
    ["UTC day", "2026-12-23T23:59:00.000Z", "2026-12-24T00:01:00.000Z", "2026-12-23", ["spentTodayUsd"]],
    ["UTC month", "2026-12-31T23:59:00.000Z", "2027-01-01T00:01:00.000Z", "2026-12-31", ["spentTodayUsd", "spentMonthUsd"]],
  ] as const) {
    it(`leaves a spend figure out once the ${edge} it was read in has ended, on the holder and on the next, and stays capped`, async () => {
      const cloud = seeded();
      const mini = node("mini", ["job-payments"], cloud);
      mini.clock.at = at(before);
      const a = await mini.add("one", MINI, 2);
      mini.store.setPaygCheck(a.id, { ok: true, code: null, creditLeftUsd: null }, new Date(at(before)));
      spend(mini, a.id, before, day, 2.5);
      mini.hold();
      await mini.sealer.pass(mini.client, OWNER);
      await mini.jobStates().tick();
      const next = node("linuxbox", ["job-payments"], cloud);
      next.clock.at = at(before);
      next.hold();
      await next.jobStates().tick();
      const cap = async (n: ReturnType<typeof node>) => ((await n.payments.profile()).payg[0] as any);
      for (const n of [mini, next]) {
        n.clock.at = at(before);
        expect((await cap(n)).cap).toMatchObject({ perDayUsd: 2, spentTodayUsd: 2.5, spentMonthUsd: 2.5 });
        n.clock.at = at(after);
        const entry = await cap(n);
        for (const field of ["spentTodayUsd", "spentMonthUsd"] as const) expect(field in entry.cap).toBe(!(gone as readonly string[]).includes(field));
        expect(entry.cap.perDayUsd).toBe(2);
        // New York's day has not ended: still capped here, and published as not usable.
        expect(entry.usable).toBe(false);
      }
      // A report dated after UTC midnight counts alone: yesterday's is not carried with it.
      spend(mini, a.id, after, day, 0.25);
      expect((await cap(mini)).cap.spentTodayUsd).toBe(0.25);
    });
  }
});

describe("`jobs/payments` security", () => {
  const PLANT = { key: "sk-or-v1-PLANTEDk" + "ey0123456789xxxxef", print: "PLANTEDfingerprintxxxx7d", box: "PLANTEDbox" + "A1b2C3d4".repeat(8), kid: "PLANTEDkid-7Qx2Lm9Zp4Rt", address: "planted.person@example.com" };
  const NOTE = "PLANTEDnote do not carry";
  const ACCOUNT_FIELDS = ["capDayUsd", "checkAt", "code", "createdAt", "creditUsd", "day", "dayUsd", "fingerprint", "kind", "label", "month", "monthUsd", "ok", "provider", "reading", "sealedAt", "shared", "updatedAt", "usable", "utcDayAt", "utcDayUsd", "utcMonthAt", "utcMonthUsd"];

  it("of a key only the 8-hex fingerprint of a sealed one is in the state: no key, box, kid, address or note, from rows that contain them", () => {
    const n = node("mini", ["job-payments"], seeded());
    const id = "openrouter-0123abcd";
    n.store.insertPaygAccount({ id, provider: "other:sk-PLANTED0123abcdEF", label: PLANT.address, fingerprint: PLANT.print, shared: true, capPerDayUsd: 5, kind: "inference" }, new Date(NOW));
    n.store.setPaygCheck(id, { ok: false, code: PLANT.kid, creditLeftUsd: 1 }, new Date(NOW));
    n.store.addPaygReading({ accountId: id, at: new Date(NOW).toISOString(), balanceUsd: 1, spentUsd: 1, period: "month", spentTodayUsd: 1, usageNote: NOTE, meters: [{ window: PLANT.kid, percent: 1, resetsAt: PLANT.print }], source: "api", ok: false, code: PLANT.address });
    n.store.setPaygSealed(id, PLANT.kid, PLANT.print, new Date(NOW).toISOString());
    n.store.notePaygPageVisit("nous:billing", new Date(NOW).toISOString(), PLANT.key, PLANT.address);
    n.store.insertPaygSubscription({ id: "sub-openai-0a1b2c", provider: "openai", plan: `Plus ${PLANT.address}`, priceUsd: 1, interval: "month", renewDay: 1, surfaces: [PLANT.key], note: NOTE }, new Date(NOW));
    n.store.savePaymentsScheme({ tiers: [{ kind: "sub", plans: [PLANT.address] }], crowdMax: 1 }, { [PLANT.key]: 5 }, new Date(NOW).toISOString());
    const state = n.adapter().export() as any;
    const text = JSON.stringify(state).toLowerCase();
    for (const value of [...Object.values(PLANT), NOTE]) expect(text).not.toContain(value.toLowerCase().slice(0, 12));
    expect(text).not.toContain("planted");
    expect(checkState(state)).toBeNull();
    expect(state.accounts[id]).toMatchObject({ provider: "other", label: WITHHELD });
    expect(Object.keys(state.accounts[id]).sort()).toEqual(ACCOUNT_FIELDS);
    // A sealed record whose fingerprint is not eight hex gives none, and neither does the row's own.
    expect(state.accounts[id]).toMatchObject({ fingerprint: null, sealedAt: null });
    const key = "sk-or-v1-" + "MADEUP0123456789abcdef";
    n.store.insertPaygAccount({ id: "openrouter-0123abce", provider: "openrouter", label: "sealed one", fingerprint: fingerprintOf(key), shared: true, capPerDayUsd: null, kind: "inference" }, new Date(NOW));
    n.store.setPaygSealed("openrouter-0123abce", PLANT.kid, fingerprintOf(key), new Date(NOW).toISOString());
    const after = n.adapter().export() as any;
    expect(after.accounts["openrouter-0123abce"].fingerprint).toMatch(/^[0-9a-f]{8}$/);
    const whole = JSON.stringify(after);
    expect(whole).not.toContain(key.slice(0, 12));
    expect(whole).not.toContain(key.slice(-8));
    expect(whole).not.toContain("PLANTED");
    expect(state.subscriptions["sub-openai-0a1b2c"]).toMatchObject({ plan: WITHHELD, surfaces: [] });
  });

  it("a hostile state document cannot create a field, a provider or a cap looser than this node's own", async () => {
    const n = node("mini", ["job-payments"], seeded());
    const mine = await n.add("mine", MINI, 2);
    const at = new Date(NOW).toISOString();
    const older = new Date(NOW - 86_400_000).toISOString();
    const row = { provider: "openrouter", label: "theirs", kind: "inference", shared: true, capDayUsd: 2, createdAt: older, updatedAt: at };
    n.adapter().import(
      {
        extra: PLANT.key,
        accounts: {
          [mine.id]: { ...row, capDayUsd: 1000, updatedAt: older },
          "openrouter-00000001": { ...row, provider: "nonsuch" },
          "openrouter-00000002": { ...row, provider: PLANT.address },
          "openrouter-00000003": { ...row, capDayUsd: -1 },
          "openrouter-00000004": { ...row, capDayUsd: "none" },
          "openrouter-00000005": { ...row, shared: "yes" },
          "openrouter-00000006": { ...row, updatedAt: "2099-01-01T00:00:00.000Z" },
          "nonsuch-00000007": row,
          [PLANT.key]: row,
          "openrouter-00000008": { ...row, fingerprint: PLANT.print, sealedAt: at, key: PLANT.key, box: PLANT.box },
          "openrouter-00000009": { ...row, fingerprint: "ABCDEF12", sealedAt: at },
          "openrouter-0000000a": { ...row, fingerprint: "abcdef123", sealedAt: at },
          "openrouter-0000000b": { ...row, fingerprint: "abcdef12" },
        },
        scheme: { tiers: [{ kind: "shell", run: "x" }], crowdMax: 99, setAt: at, caps: {} },
      },
      { node: "linuxbox", updatedAt: NOW },
    );
    const taken = ["openrouter-00000008", "openrouter-00000009", "openrouter-0000000a", "openrouter-0000000b"];
    expect(n.accounts.list().map((a) => a.id).sort()).toEqual([mine.id, ...taken].sort());
    // Not eight lower-case hex, or with no time of its seal: no fingerprint.
    for (const id of taken) expect((n.adapter().export() as any).accounts[id]).toMatchObject({ fingerprint: null, sealedAt: null });
    expect(n.store.paygAccount(mine.id)!.capPerDayUsd).toBe(2);
    expect(n.store.paygAccount("openrouter-00000008")!.fingerprint).toBe("");
    expect(n.store.paymentsScheme()).toBeNull();
    const text = JSON.stringify(n.adapter().export());
    expect(text).not.toContain("PLANTED");
    expect(readFileSync(join(dir, "mini-carried.json"), "utf8")).not.toContain("PLANTED");
    // Of two edits made at the same moment the tighter cap stands.
    n.adapter().import({ accounts: { [mine.id]: { ...row, capDayUsd: 50, updatedAt: n.store.paygAccount(mine.id)!.updatedAt } } }, { node: "linuxbox", updatedAt: NOW });
    expect((n.adapter().export() as any).accounts[mine.id].capDayUsd).toBe(2);
  });

  it("an unreadable `jobs/payments` keeps the job shut and is warned of once", async () => {
    for (const broken of ["unreachable", "no state"] as const) {
      const cloud = seeded();
      const n = node("linuxbox", ["job-payments"], cloud);
      n.hold();
      if (broken === "unreachable") cloud.down = true;
      else cloud.docs.set(`${V1}/jobs/payments`, { node: "mini", state: "garbage", updatedAt: new Date(NOW).toISOString() });
      const job = n.jobStates();
      for (let i = 0; i < 10; i++) {
        await job.tick();
        n.clock.at += 61_000;
      }
      expect(job.pending("payments")).not.toBeNull();
      expect(n.events.filter((e) => e.type === "job.state_unreachable")).toHaveLength(1);
      expect(cloud.ops.filter((o) => o.startsWith("commit"))).toEqual([]);
    }
  });

  it("keeps the job shut while the last holder's state cannot be read, and writes nothing over it", async () => {
    const cloud = seeded();
    const n = node("linuxbox", ["job-payments"], cloud);
    n.hold();
    cloud.down = true;
    const job = n.jobStates();
    await job.tick();
    expect(job.pending("payments")).not.toBeNull();
    cloud.down = false;
    await job.tick();
    expect(cloud.ops.filter((o) => o.startsWith("get"))).toHaveLength(1);
    n.clock.at += 61_000;
    await job.tick();
    expect(job.pending("payments")).toBeNull();
  });

  it("carries a held page and a choice forward, and never releases a hold", () => {
    const n = node("linuxbox", ["job-payments"], seeded());
    const adapter = n.adapter();
    const at = new Date(NOW).toISOString();
    adapter.import({ pages: { "nous:billing": { at, code: "key_on_page", heldAt: at } }, choices: { google: { choice: "export", at } } }, { node: "mini", updatedAt: NOW });
    expect(n.store.paygPageState("nous:billing")).toMatchObject({ lastAt: at, heldWhy: "keys on the page" });
    adapter.import({ pages: { "nous:billing": { at, code: "ok", heldAt: null } } }, { node: "mini", updatedAt: NOW });
    expect(n.store.paygPageState("nous:billing")!.heldAt).not.toBeNull();
    expect(n.store.paygChoices()["google"]).toEqual({ choice: "export", at });
  });

  it("card NC1: a taken-in page state keeps the name of the node that made the visit; one without a name, or a bad one, is nobody's; an older state never takes the name of a newer own visit", () => {
    const n = node("linuxbox", ["job-payments"], seeded());
    const adapter = n.adapter();
    const at = new Date(NOW).toISOString();
    adapter.import({ pages: { "nous:billing": { at, code: "signed_out", heldAt: null, node: "mini" } } }, { node: "mini", updatedAt: NOW });
    expect(n.store.paygPageState("nous:billing")).toMatchObject({ code: "signed_out", node: "mini" });
    const later = new Date(NOW + 60_000).toISOString();
    adapter.import({ pages: { "nous:billing": { at: later, code: "redirected", heldAt: null } } }, { node: "mini", updatedAt: NOW });
    expect(n.store.paygPageState("nous:billing")).toMatchObject({ code: "redirected", node: null });
    adapter.import({ pages: { "nous:billing": { at: later, code: "signed_out", heldAt: null, node: "has a space; and more" } } }, { node: "mini", updatedAt: NOW });
    expect(n.store.paygPageState("nous:billing")!.node).toBeNull();
    // A visit of this node's own, newer than what another node says, keeps its name.
    n.store.notePaygPageVisit("nous:billing", new Date(NOW + 120_000).toISOString(), "ok", null, "linuxbox");
    adapter.import({ pages: { "nous:billing": { at, code: "signed_out", heldAt: null, node: "mini" } } }, { node: "mini", updatedAt: NOW });
    expect(n.store.paygPageState("nous:billing")).toMatchObject({ code: "ok", node: "linuxbox" });
  });
});

describe("the daily seats reading", () => {
  const setup = (name: string, identities: string[] | null, mine: string[]) => {
    const cfg = config(identities, (d) => {
      d.node = name;
      d.seats = { read_every_days: 1 };
    });
    const holds = fakeHolds(name, () => cfg.holds.identities, new Set(mine));
    const gate = new SeatsReadingGate({ node: name, config: () => cfg, gate: (job) => jobBlock(identities ? holds : null, job, name), holds: () => (identities ? holds : null), now: () => NOW });
    const started: (readonly SeatSite[])[] = [];
    const reader = {
      due: (_at: Date): SeatSite[] => [...SEAT_SITES],
      start: (sites: readonly SeatSite[] = SEAT_SITES) => (started.push(sites), { started: Promise.resolve([]) }),
    };
    gate.wrap(reader);
    return { gate, reader, started };
  };
  const at = new Date(NOW);

  it("on the mini with nothing named reads every due site, after an on-demand read too", () => {
    const { reader } = setup("mini", null, []);
    reader.start();
    expect(reader.due(at)).toEqual([...SEAT_SITES]);
  });

  it("runs on its holder only, and for the sites whose seat identity is held", () => {
    expect(setup("mini", ["job-seats-reading"], []).reader.due(at)).toEqual([]);
    expect(setup("mini", ["job-seats-reading"], ["job-seats-reading"]).reader.due(at)).toEqual([...SEAT_SITES]);
    const ids = ["job-seats-reading", "seat-chatgpt", "seat-claude"];
    expect(setup("linuxbox", ids, ["job-seats-reading", "seat-claude"]).reader.due(at)).toEqual(["claude.ai"]);
    expect(setup("linuxbox", ["job-seats-reading"], ["job-seats-reading"]).reader.due(at)).toEqual([]);
  });

  it("does not read again what an earlier holder read for this slot", () => {
    const a = setup("mini", ["job-seats-reading"], ["job-seats-reading"]);
    a.reader.start(["claude.ai"]);
    const state = seatsReadingAdapter({ store: { seatCatalog: () => null }, gate: a.gate }).export();
    expect(state).toEqual({ read: { "claude.ai": at.toISOString() } });
    const b = setup("mini", ["job-seats-reading"], ["job-seats-reading"]);
    seatsReadingAdapter({ store: { seatCatalog: () => null }, gate: b.gate }).import(state, { node: "linuxbox", updatedAt: NOW });
    expect(b.reader.due(new Date(NOW + 60_000))).toEqual(["chatgpt.com", "gemini.google.com"]);
    expect(b.reader.due(new Date(NOW + 86_400_000))).toEqual([...SEAT_SITES]);
  });
});

describe("the node check", () => {
  const check = (identities: string[], prefer: Record<string, string>) =>
    nodeCheck(
      config(identities.length ? identities : null, (d) => {
        d.node = "linuxbox";
        d.payments = {};
        d.seats = { scheduled_readings: true };
        if (d.holds) Object.assign(d.holds, { prefer, peers: ["mini"] });
      }),
    ).refusals.join("\n");

  it("allows payments and the seats reading only under their jobs, with a prefer line", () => {
    expect(check([], {})).toMatch(/payments: .*job-payments[\s\S]*seats\.scheduled_readings: .*job-seats-reading/);
    expect(check(["anon", "job-payments", "job-seats-reading"], {})).toMatch(/holds\.prefer does not say/);
    const both = check(["anon", "job-payments", "job-seats-reading"], { "job-payments": "mini", "job-seats-reading": "mini" });
    expect(both).not.toMatch(/payments|scheduled_readings/);
  });
});

describe("hermes's plan credit on a node without `job-payments`", () => {
  const HOUR = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  /** linuxbox: a hermes surface gated as main gates it, the follower, and no payments of any kind. */
  function linux(cloud: FakeCloud, clock = { at: NOW }) {
    const store = new Store(":memory:");
    const spawned: string[] = [];
    const events: { type: string; msg: string }[] = [];
    const programs = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    hermes:\n      enabled: true\n      binary: /bin/true\n      models:\n        - { id: google/gemini-3.8-flash }\n`).programs;
    const service = new ProgramService({
      config: () => programs,
      store,
      root: join(dir, "program-work"),
      env: () => ({ PATH: process.env["PATH"], HOME: dir }),
      home: dir,
      record: () => {},
      executable: () => true,
      spawn: ((bin: string) => {
        spawned.push(bin);
        throw new Error("no program starts in this test");
      }) as never,
      look: async () => ({ code: 0, stdout: "nous", stderr: "" }),
      pressure: () => 1,
      gateway: { alive: () => false, command: async () => null, signal: () => undefined, sleep: async () => undefined },
      planCredit: (surface) => (surface === "hermes" ? planCreditVerdict(store.latestPlanCredit("nous"), clock.at) : null),
      lastTurnAt: () => null,
      now: () => clock.at,
    });
    const client = cloud.client();
    const follower = new PlanCreditFollower({ wanted: () => true, session: () => ({ store: client, owner: OWNER }), store, record: (e) => events.push(e), now: () => clock.at });
    const turn = () => service.turn({ requestId: "r1", surface: "hermes", model: "google/gemini-3.8-flash", tools: [], input: [{ role: "user", content: "x" }], files: [] });
    return { store, service, follower, turn, spawned, events, clock };
  }
  const left = (cloud: FakeCloud, planCredit: unknown) => cloud.docs.set(`${V1}/jobs/payments`, { node: "mini", state: { planCredit }, updatedAt: iso(NOW) });
  const reading = (ageMs: number, planCredit = 28.40) => ({ plan: "nous", at: iso(NOW - ageMs), planCredit, topUp: 4.25 });

  for (const [name, row] of [
    ["no reading", null],
    ["a reading 2 h 1 min old", reading(2 * HOUR + 60_000)],
    ["a reading that says plan credit is used up", reading(60_000, 0)],
    ["a future-dated reading", reading(-60_000)],
    ["a reading of something else", { ...reading(60_000), plan: "other" }],
    ["a reading with no figure", { ...reading(60_000), planCredit: "lots" }],
  ] as const) {
    it(`no hermes turn starts with ${name}`, async () => {
      const cloud = seeded();
      if (row) left(cloud, row);
      const n = linux(cloud);
      await n.follower.tick();
      expect(await n.turn()).toMatchObject({ ok: false, error: "unavailable", kind: "allowance" });
      expect(n.spawned).toEqual([]);
    });
  }

  it("takes a good reading with the visit's time, and it runs out two hours after the visit", async () => {
    const cloud = seeded();
    left(cloud, reading(HOUR));
    const n = linux(cloud);
    await n.follower.tick();
    expect(n.store.latestPlanCredit("nous")).toMatchObject({ at: iso(NOW - HOUR), subscriptionUsd: 28.40, topupUsd: 4.25 });
    expect(planCreditVerdict(n.store.latestPlanCredit("nous"), NOW)).toEqual({ out: false });
    expect(planCreditVerdict(n.store.latestPlanCredit("nous"), NOW + HOUR + 1).out).toBe(true);
  });

  it("never stores a future-dated reading, nor replaces a newer one with an older, and takes nothing else from the document", async () => {
    const cloud = seeded();
    const n = linux(cloud);
    n.store.addPlanCreditReading({ provider: "nous", at: iso(NOW - 60_000), subscriptionUsd: 1, topupUsd: 3, spentPeriodUsd: null });
    cloud.docs.set(`${V1}/jobs/payments`, { node: "mini", state: { planCredit: reading(HOUR), accounts: { "openrouter-00000001": { provider: "openrouter", label: "theirs", kind: "inference", shared: true, capDayUsd: null, createdAt: iso(NOW), updatedAt: iso(NOW) } }, choices: { google: { choice: "export", at: iso(NOW) } } } });
    await n.follower.tick();
    expect(n.store.latestPlanCredit("nous")!.subscriptionUsd).toBe(1);
    expect(n.store.paygAccounts()).toEqual([]);
    expect(n.store.paygChoices()).toEqual({});
    left(cloud, reading(-HOUR));
    n.clock.at += 11 * 60_000;
    await n.follower.tick();
    expect(n.store.latestPlanCredit("nous")!.at).toBe(iso(NOW - 60_000));
  });

  it("reads at most every ten minutes, and an unreadable document leaves hermes to the two-hour rule", async () => {
    const cloud = seeded();
    const n = linux(cloud);
    cloud.down = true;
    for (let i = 0; i < 25; i++) {
      await n.follower.tick();
      n.clock.at += 60_000;
    }
    expect(cloud.ops.filter((o) => o.startsWith("get"))).toHaveLength(3);
    expect(n.events).toHaveLength(1);
    expect(await n.turn()).toMatchObject({ ok: false, kind: "allowance" });
    expect(n.spawned).toEqual([]);
  });

  it("the holder writes its last reading with the visit's time and no account name", async () => {
    const cloud = seeded();
    const mini = node("mini", ["job-payments"], cloud);
    await mini.add("a private name", MINI);
    mini.store.addPlanCreditReading({ provider: "nous", at: iso(NOW - HOUR), subscriptionUsd: 8, topupUsd: 2, spentPeriodUsd: 14 });
    mini.hold();
    await mini.jobStates().tick();
    expect(stateOf(cloud).planCredit).toEqual({ plan: "nous", at: iso(NOW - HOUR), planCredit: 8, topUp: 2, spent: 14 });
  });

  describe("the plan's month, read by the other computer", () => {
    const renews = (n: { store: Store }, renewsOn: string) => n.store.addPaygPlanReading({ pageId: "nous:billing", subscriptionId: null, at: iso(NOW - 3 * HOUR), plan: null, renewsOn, usage: null, ok: true, code: "ok" });
    const day = (ms: number) => iso(ms).slice(0, 10);
    const known = (n: { store: Store }) => n.store.addPlanCreditReading({ provider: "nous", at: iso(NOW - 2 * HOUR), subscriptionUsd: 0, topupUsd: 9, spentPeriodUsd: 50, grantedUsd: 30 });

    it("goes through the state whole, from one node's store to the other's, by the job and by the follower", async () => {
      const cloud = seeded();
      const mini = node("mini", ["job-payments"], cloud);
      mini.store.addPlanCreditReading({ provider: "nous", at: iso(NOW - HOUR), subscriptionUsd: 0, topupUsd: 9, spentPeriodUsd: 50, grantedUsd: 30 });
      mini.hold();
      await mini.jobStates().tick();
      expect(stateOf(cloud).planCredit).toEqual({ plan: "nous", at: iso(NOW - HOUR), planCredit: 0, topUp: 9, spent: 50, granted: 30 });
      const whole = { provider: "nous", at: iso(NOW - HOUR), subscriptionUsd: 0, topupUsd: 9, spentPeriodUsd: 50, grantedUsd: 30 };
      const n = linux(cloud);
      await n.follower.tick();
      expect(n.store.latestPlanCredit("nous")).toEqual(whole);
      const store = new Store(":memory:");
      paymentsAdapter({ store, carried: new CarriedPayments(null, () => NOW), now: () => new Date(NOW) }).import({ planCredit: stateOf(cloud).planCredit }, { node: "mini", updatedAt: NOW });
      expect(store.latestPlanCredit("nous")).toEqual(whole);
    });

    it("a copy that doesn't say what the plan gave keeps it for the same period, with the new balances", async () => {
      const cloud = seeded();
      left(cloud, { ...reading(HOUR, 0), topUp: 7 });
      const n = linux(cloud);
      renews(n, day(NOW - 20 * 24 * HOUR));
      renews(n, day(NOW + 10 * 24 * HOUR));
      known(n);
      await n.follower.tick();
      expect(n.store.latestPlanCredit("nous")).toMatchObject({ at: iso(NOW - HOUR), topupUsd: 7, spentPeriodUsd: null, grantedUsd: 30 });
    });

    for (const [name, renewsOn] of [["the renewal day has passed since", day(NOW - 24 * HOUR)], ["no renewal day is known", null]] as const) {
      it(`does not keep it where ${name}`, async () => {
        const cloud = seeded();
        left(cloud, reading(HOUR, 0));
        const n = linux(cloud);
        if (renewsOn) renews(n, renewsOn);
        known(n);
        await n.follower.tick();
        expect(n.store.latestPlanCredit("nous")).toMatchObject({ at: iso(NOW - HOUR), grantedUsd: null });
      });
    }

    it("a fuller copy of the same visit fills in a short one, never the reverse", async () => {
      const store = new Store(":memory:");
      const split = { plan: "nous" as const, at: iso(NOW - HOUR), planCredit: 0, topUp: 9 };
      expect(takePlanCredit(store, split)).toBe(true);
      expect(takePlanCredit(store, split)).toBe(false);
      expect(takePlanCredit(store, { ...split, spent: 50, granted: 30 })).toBe(true);
      expect(takePlanCredit(store, split)).toBe(false);
      expect(store.latestPlanCredit("nous")).toMatchObject({ spentPeriodUsd: 50, grantedUsd: 30 });
    });

    it("takes no figure that isn't an amount", () => {
      expect(cleanState({ planCredit: { ...reading(HOUR), spent: "50", granted: -1 } }, NOW).planCredit).toEqual(reading(HOUR));
    });
  });

  it("counts hermes use on any node: the latest of its own and a peer's heartbeat, a future time taken as no later than now", async () => {
    const beats: Record<string, Record<string, unknown>> = { linuxbox: { [HERMES_BEAT_FIELD]: iso(NOW - HOUR) }, other: { [HERMES_BEAT_FIELD]: iso(NOW + 24 * HOUR) } };
    let peers = ["linuxbox", "other"];
    const clock = { at: NOW };
    const peer = new PeerHermes({ peers: () => peers, heartbeat: async (name) => beats[name] ?? null, now: () => clock.at });
    await peer.tick();
    expect(peer.latest()).toBe(NOW - HOUR);
    expect(latestUse(NOW - 2 * HOUR, peer.latest())).toBe(NOW - HOUR);
    expect(latestUse(null, null)).toBeNull();
    beats["linuxbox"] = { [HERMES_BEAT_FIELD]: iso(NOW + 60_000) };
    peers = ["linuxbox"];
    clock.at += 11 * 60_000;
    await peer.tick();
    expect(peer.latest()).toBe(NOW + 60_000);
  });
});
