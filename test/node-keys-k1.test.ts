/**
 * Card K1 (24 December 2026, the second reader's RV5 finding), on NK3's scaffold: a payment account's key sent from one machine to another. Two machines' accounts, copies, job state and boxes over
 * one fake of the project's documents. Every key here is made up; no key store of this machine is touched and no provider is called.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { paymentsAdapter } from "../src/holds/job-adapters.ts";
import { paymentsOwnerActs, type PaymentsJob } from "../src/holds/payments-job.ts";
import { sealBox } from "../src/node-keys/box.ts";
import { HeldKeys } from "../src/node-keys/held.ts";
import { accountIdOf, accountName } from "../src/node-keys/names.ts";
import { NodeKeys } from "../src/node-keys/service.ts";
import { PaygAccounts } from "../src/payments/accounts.ts";
import { CarriedPayments, cleanState, type PaymentsState } from "../src/payments/carried.ts";
import { DELETE_RETRY_MS, KeyCopies, LEARN_EVERY_MS } from "../src/payments/key-copies.ts";
import { fingerprintOf, KeyStoreError, MemoryKeyStore } from "../src/payments/key-store.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { Store } from "../src/store/index.ts";
import { accountWords, nameOf, rowWords, type KeyRow, type PeerRow } from "../src/ui/keys-view.js";
import { baseConfig, yaml } from "./helpers.ts";
import { FakeNodeKeys } from "./helpers/fake-node-keys-firestore.ts";

const KEY = "MADEUP-payment-key-0001";
const NEWER = "MADEUP-payment-key-0002";
let root: string;
let clock: number;
let cloud: FakeNodeKeys;
let nodes: Machine[];
/** The payments job's state document, as its holder last wrote it. */
let doc: unknown;
let unreachable: boolean;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nk3-"));
  clock = Date.parse("2026-12-24T10:00:00Z");
  cloud = new FakeNodeKeys(() => clock);
  nodes = [];
  doc = null;
  unreachable = false;
});
afterEach(() => {
  for (const n of nodes) n.store.close();
  rmSync(root, { recursive: true, force: true });
});

interface Machine {
  name: string;
  store: Store;
  keys: MemoryKeyStore;
  events: string[];
  due: string[];
  file: string;
  role: { holds: boolean };
  copies: KeyCopies;
  service: NodeKeys;
  accounts: PaygAccounts;
  held: HeldKeys;
  start: () => void;
  beat: () => void;
  adapter: ReturnType<typeof paymentsAdapter>;
}
type Node = Machine;
function node(name: string, peer: string): Machine {
  const config = parseConfig(yaml({ ...baseConfig(), node: name, holds: { peers: [peer] } } as never));
  const store = new Store(":memory:");
  const keys = new MemoryKeyStore();
  const events: string[] = [];
  const record = (e: { type: string; msg: string }) => void events.push(`${e.type} ${e.msg}`);
  const due: string[] = [];
  const file = join(root, `${name}-payment-keys.json`);
  const now = () => clock;
  const role = { holds: false };
  const self = { name, store, keys, events, due, file, role } as unknown as Machine;
  const carried = new CarriedPayments(join(root, `${name}-carried.json`), now);
  self.start = () => {
    self.copies = new KeyCopies({
      file, store, keys, record, now,
      onKey: (id) => void due.push(id),
      jobState: async () => {
        if (role.holds) return null;
        if (unreachable) throw new Error("unreachable");
        return doc ? cleanState(doc, clock) : null;
      },
    });
    const acts = paymentsOwnerActs({ job: { governed: () => true } as PaymentsJob, carried, store, now: () => new Date(clock), everywhere: name });
    self.accounts = new PaygAccounts({ store, keys, copies: self.copies, record, now: () => new Date(clock), onOwnerAct: (act) => acts.account(act) });
    self.adapter = paymentsAdapter({ store, carried, copies: self.copies, now: () => new Date(clock) } as never);
    self.held = new HeldKeys({ keys: new MemoryKeyStore(), file: join(root, `${name}-node-keys.json`), filesDir: join(root, name), gogClient: () => join(root, name, "gog"), now });
    self.service = new NodeKeys({
      config: () => config, held: self.held, secrets: new SecretResolver({ envFile: join(root, "none") }), gogClient: () => join(root, name, "gog"),
      session: () => ({ store: cloud.as(name), owner: "o" }), record, arrived: () => undefined, accounts: self.copies, now,
    });
  };
  self.start();
  self.beat = () => cloud.set(`users/o/bridge/v1/nodes/${name}/status/heartbeat`, { lastSeen: new Date(clock), ...self.service.heartbeat() });
  nodes.push(self);
  return self;
}

async function pass(ms = 61_000): Promise<void> {
  clock += ms;
  for (const n of nodes) {
    await n.service.tick();
    n.beat();
  }
}
/** The job goes to `to`: it reads what the last holder left, then writes its own. */
function hand(from: Node, to: Node): void {
  doc = JSON.parse(JSON.stringify(from.adapter.export()));
  from.role.holds = false;
  to.role.holds = true;
  to.adapter.import(doc as never, { node: from.name, updatedAt: clock });
}
const wrote = (n: Node) => void (doc = JSON.parse(JSON.stringify(n.adapter.export())));

/** The mini with one account, linuxbox with the same account and no key, and the two confirmed. */
async function two() {
  const mini = node("mini", "linuxbox");
  const box = node("linuxbox", "mini");
  mini.role.holds = true;
  const { id } = await mini.accounts.create({ provider: "openrouter", label: "Main", key: KEY, capPerDayUsd: 5 });
  clock += 1000;
  hand(mini, box);
  hand(box, mini);
  await pass();
  let code = "";
  for (const [a, b] of [[mini, "linuxbox"], [box, "mini"]] as const) {
    code = ((await a.service.view())["peers"] as { code: string }[])[0]!.code;
    await a.service.confirm(b, code);
  }
  await pass();
  const send = async (from: Node, to: Node, replace = false) => {
    const out = await from.service.send(to.name, { code, names: [accountName(id)], replace });
    await pass();
    return out;
  };
  return { mini, box, id, code, send };
}
const line = async (n: Node, id: string) => ((await n.service.view())["peers"] as { names: (KeyRow & { account: unknown })[] }[])[0]!.names.find((r) => r.name === accountName(id))!;


describe("card K1: a value put whose read-back failed is not left on the machine", () => {
  /** The next read of the store fails as a locked store does; `after` says what the store does from then on. */
  function lockOnRead(n: Node, after: "answers" | "stays locked") {
    const get = n.keys.get.bind(n.keys);
    let first = true;
    n.keys.get = async (...a: [string]) => {
      if (first) {
        first = false;
        if (after === "stays locked") n.keys.failWith = new KeyStoreError("locked", "locked");
        throw new KeyStoreError("locked", "locked");
      }
      return get(...a);
    };
  }
  const sent = async (mini: Node, id: string) => ({ id, from: "mini", replace: true, ...(await mini.copies.forBox(id))! });

  it("K1: the store answers the put and fails the read; the account is then removed elsewhere: no value of it is left", async () => {
    const { mini, box: b, id } = await two();
    const s = await sent(mini, id);
    lockOnRead(b, "answers");
    await expect(b.copies.take(s)).rejects.toThrow();
    expect(b.keys.has(id)).toBe(false);
    clock += 1000;
    await mini.accounts.remove(id);
    hand(mini, b);
    clock += 3_600_000;
    await b.copies.tick();
    expect(b.keys.has(id)).toBe(false);
  });

  it("K2: the delete fails as well, the store being still locked: the value stays due, and goes when the store answers, over a restart too", async () => {
    const { mini, box: b, id } = await two();
    const s = await sent(mini, id);
    lockOnRead(b, "stays locked");
    await expect(b.copies.take(s)).rejects.toThrow();
    expect(b.keys.has(id)).toBe(true);
    clock += 1000;
    await mini.accounts.remove(id);
    hand(mini, b);
    clock += 3_600_000;
    await b.copies.tick();
    expect(b.keys.has(id)).toBe(true);
    // A restart: the file says it is due.
    b.start();
    b.keys.failWith = null;
    clock += DELETE_RETRY_MS;
    await b.copies.tick();
    expect(b.keys.has(id)).toBe(false);
    expect(readFileSync(b.file, "utf8")).not.toContain(id);
  });

  it("K3: where the box is taken after all (the store answers on the next try), the value is the account's key and is not deleted", async () => {
    const { mini, box: b, id } = await two();
    const s = await sent(mini, id);
    lockOnRead(b, "stays locked");
    await expect(b.copies.take(s)).rejects.toThrow();
    b.keys.failWith = null;
    expect(await b.copies.take(s)).toBeNull();
    clock += DELETE_RETRY_MS;
    await b.copies.tick();
    expect(b.keys.has(id)).toBe(true);
    expect(b.copies.rows()).toMatchObject([{ state: "here", from: "mini" }]);
  });
});
