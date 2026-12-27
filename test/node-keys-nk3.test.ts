/**
 * Card NK3 (contract proposals/node-keys.md): a payment account's key sent from one machine to another. Two machines' accounts, copies, job state and boxes over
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

describe("a payment key sent to another machine", () => {
  it("is asked for by id, offered by label, ticked, and lands under the same account; a check is due there and nothing of the row but the fingerprint moves", async () => {
    const { mini, box, id, send } = await two();
    expect(JSON.stringify(box.service.heartbeat())).toContain(accountName(id));
    expect(JSON.stringify(box.service.heartbeat())).not.toContain("Main");
    expect(await line(mini, id)).toMatchObject({ known: true, here: true, there: "lacks", ticked: true, account: { label: "Main", provider: "openrouter" } });
    expect(box.copies.rows()).toMatchObject([{ id, state: "missing" }]);
    const before = box.store.paygAccount(id)!;
    expect(await send(mini, box)).toEqual([{ name: accountName(id), result: "sent" }]);
    expect(await box.keys.get(id)).toBe(KEY);
    expect(box.store.paygAccount(id)).toEqual({ ...before, fingerprint: fingerprintOf(KEY) });
    expect(box.store.paygAccounts()).toHaveLength(1);
    expect(box.copies.rows()).toMatchObject([{ id, state: "here", from: "mini" }]);
    expect(box.due).toEqual([id]);
    expect(await line(mini, id)).toMatchObject({ there: "has", ticked: false, last: { state: "received" } });
    expect(statSync(box.file).mode & 0o777).toBe(0o600);
  });

  it("no value, box or fingerprint is in an event, a view or a heartbeat; no value in any file", async () => {
    const { mini, box, id, send } = await two();
    await send(mini, box);
    await mini.accounts.replaceKey(id, NEWER);
    await send(mini, box, true);
    const said = JSON.stringify([mini.events, box.events, await mini.service.view(), await box.service.view(), mini.service.heartbeat(), box.service.heartbeat()]);
    for (const no of [KEY, NEWER, fingerprintOf(KEY), fingerprintOf(NEWER)]) expect(said).not.toContain(no);
    for (const n of [mini, box]) for (const f of [n.file, join(root, `${n.name}-node-keys.json`)]) if (existsSync(f)) for (const no of [KEY, NEWER]) expect(readFileSync(f, "utf8")).not.toContain(no);
  });

  it("is refused for an account not in the list, another provider, an older key and a key entered after it was sealed; no account is made", async () => {
    const { mini, box, id, send } = await two();
    const put = async (name: string, account: { provider: string; keyAt: string }, value = NEWER) => {
      clock += 1000;
      const half = (n: Node) => n.held.half()!;
      const sealed = await sealBox({ name, node: "linuxbox", from: "mini", kind: "account", account, sealedAt: clock, press: { id: "abcdef0123456789", of: 1 }, replace: true, content: Buffer.from(value) }, (await mini.held.privateHalf())!, half(box).publicKey);
      await cloud.as("mini").commit(`users/o/bridge/v1/nodeKeys/linuxbox/boxes/${name}~${"a".repeat(16)}${clock % 100000}`, { from: "mini", kid: half(box).kid, ...sealed, expireAt: new Date(clock + 59 * 60_000) }, { exists: false, serverTimestamps: ["sealedAt"] });
      await pass();
      return box.held.refused().at(-1)?.why;
    };
    const at = new Date(clock).toISOString();
    expect(await put("payg.openrouter-00000000", { provider: "openrouter", keyAt: at })).toBe("not_asked");
    expect(await put(accountName(id), { provider: "openai", keyAt: at })).toBe("mismatch");
    expect(await put(accountName(id), { provider: "openrouter", keyAt: "2026-01-01T00:00:00.000Z" })).toBe("old");
    expect(await put(accountName(id), { provider: "openrouter", keyAt: "2027-06-01T00:00:00.000Z" })).toBe("clock");
    expect(await put(accountName(id), { provider: "openrouter", keyAt: at }, "bad key")).toBe("not_kept");
    expect(await box.keys.get(id)).toBeNull();
    expect(box.store.paygAccounts()).toHaveLength(1);
    await send(mini, box);
    expect(await box.keys.get(id)).toBe(KEY);
  });

  it("with a locked key store the box waits, and is taken when it opens", async () => {
    const { mini, box, id, send } = await two();
    box.keys.failWith = new KeyStoreError("locked", "locked");
    await send(mini, box);
    expect(box.store.paygAccount(id)!.fingerprint).toBe("");
    box.keys.failWith = null;
    await pass(5 * 60_000);
    await pass();
    expect(await box.keys.get(id)).toBe(KEY);
  });

  it("one copy can be taken back; the account and the first machine's key stay, and a key typed here is not taken back this way", async () => {
    const { mini, box, id, send } = await two();
    await send(mini, box);
    expect(await box.service.remove(accountName(id))).toBe(true);
    expect([await box.keys.get(id), box.store.paygAccount(id)!.fingerprint, box.copies.rows()[0]!.state]).toEqual([null, "", "missing"]);
    expect(await mini.keys.get(id)).toBe(KEY);
    expect(await mini.service.remove(accountName(id))).toBe(false);
    expect(await mini.keys.get(id)).toBe(KEY);
  });
});

describe("while the key store is slow to answer", () => {
  /** The next answer of one call of the key store waits for `go`, and `reached` says when it is waited for. */
  const slow = (n: Node, op: "put" | "get") => {
    let go!: () => void;
    let there!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const reached = new Promise<void>((r) => (there = r));
    const was = n.keys[op].bind(n.keys) as (...a: string[]) => Promise<never>;
    (n.keys as unknown as Record<string, unknown>)[op] = async (...a: string[]) => {
      const out = await was(...a);
      there();
      await gate;
      return out;
    };
    return { go, reached };
  };
  const box = async (mini: Node, id: string) => ({ id, from: "mini", replace: true, ...(await mini.copies.forBox(id))! });

  for (const op of ["put", "get"] as const) {
    it(`an account whose removal is learned during the ${op}: the value just put is deleted, and the box refused`, async () => {
      const { mini, box: b, id } = await two();
      const sent = await box(mini, id);
      const { go, reached } = slow(b, op);
      const taking = b.copies.take(sent);
      await reached;
      clock += 1000;
      await mini.accounts.remove(id);
      hand(mini, b);
      expect(b.store.paygAccount(id)).toBeNull();
      go();
      expect(await taking).toBe("removed");
      expect(b.keys.has(id)).toBe(false);
      await b.copies.tick();
      expect(readFileSync(b.file, "utf8")).not.toContain(id);
    });
  }

  it("and with a key store that locks just then, it stays due and goes later", async () => {
    const { mini, box: b, id } = await two();
    const sent = await box(mini, id);
    const { go, reached } = slow(b, "get");
    const taking = b.copies.take(sent);
    await reached;
    clock += 1000;
    await mini.accounts.remove(id);
    hand(mini, b);
    b.keys.failWith = new KeyStoreError("locked", "locked");
    go();
    expect(await taking).toBe("removed");
    expect(b.keys.has(id)).toBe(true);
    b.keys.failWith = null;
    clock += DELETE_RETRY_MS;
    await b.copies.tick();
    expect(b.keys.has(id)).toBe(false);
  });

  it("a press here meanwhile waits its turn: a removal leaves nothing behind, a typed key is the one kept", async () => {
    for (const press of ["remove", "type"] as const) {
      nodes = [];
      const { mini, box: b, id } = await two();
      const sent = await box(mini, id);
      const { go, reached } = slow(b, "put");
      const taking = b.copies.take(sent);
      await reached;
      clock += 1000;
      const pressed = press === "remove" ? b.accounts.remove(id) : b.accounts.replaceKey(id, NEWER);
      go();
      expect(await taking).toBeNull();
      await pressed;
      expect(await b.keys.get(id)).toBe(press === "remove" ? null : NEWER);
      expect(b.store.paygAccount(id)?.fingerprint).toBe(press === "remove" ? undefined : fingerprintOf(NEWER));
      expect(b.copies.rows()).toMatchObject(press === "remove" ? [] : [{ state: "here", from: null }]);
      for (const f of ["mini", "linuxbox"].flatMap((n) => [`${n}-payment-keys.json`, `${n}-node-keys.json`, `${n}-carried.json`])) rmSync(join(root, f), { force: true });
      cloud = new FakeNodeKeys(() => clock);
    }
  });

  it("a row with another key than at the start is left alone", async () => {
    const { mini, box: b, id } = await two();
    const sent = await box(mini, id);
    const { go, reached } = slow(b, "put");
    const taking = b.copies.take(sent);
    await reached;
    const typed = b.keys.put(id, NEWER);
    b.store.adoptPaygKey(id, fingerprintOf(NEWER));
    go();
    await typed;
    expect(await taking).toBe("exists");
    expect(b.store.paygAccount(id)!.fingerprint).toBe(fingerprintOf(NEWER));
    expect(await b.keys.get(id)).toBe(NEWER);
  });
});

describe("a key replaced on one machine", () => {
  it("ends the use of the other's copy within the hour, and the new one takes its place", async () => {
    const { mini, box, id, send } = await two();
    await send(mini, box);
    await box.copies.tick();
    await mini.accounts.replaceKey(id, NEWER);
    wrote(mini);
    await box.copies.tick();
    expect(box.copies.rows()).toMatchObject([{ state: "here" }]);
    clock += LEARN_EVERY_MS;
    await box.copies.tick();
    expect(box.copies.rows()).toMatchObject([{ state: "older", from: "mini" }]);
    expect(box.store.paygAccount(id)).toMatchObject({ fingerprint: "", verifiedAt: null });
    expect(await box.copies.forBox(id)).toBeNull();
    await pass();
    await send(mini, box);
    expect(await box.keys.get(id)).toBe(NEWER);
    expect(box.copies.rows()).toMatchObject([{ state: "here" }]);
  });

  it("is learned at a take-over too; the later of two entered keys counts, on either side; the same key typed on both stays in use on both", async () => {
    const { mini, box, id } = await two();
    clock += 1000;
    await box.accounts.replaceKey(id, KEY);
    hand(mini, box);
    hand(box, mini);
    expect([mini.copies.rows()[0]!.state, box.copies.rows()[0]!.state]).toEqual(["here", "here"]);
    clock += 1000;
    await box.accounts.replaceKey(id, NEWER);
    hand(mini, box);
    expect(box.copies.rows()[0]!.state).toBe("here");
    hand(box, mini);
    expect(mini.copies.rows()[0]!.state).toBe("older");
    expect(await mini.keys.get(id)).toBe(KEY);
  });
});

describe("an account removed on one machine", () => {
  it("takes the copy that came in a box with it, within the hour or at a take-over, and says so without a value", async () => {
    for (const how of ["hour", "takeover"]) {
      nodes = [];
      const { mini, box, id, send } = await two();
      await send(mini, box);
      clock += 1000;
      await mini.accounts.remove(id);
      if (how === "hour") {
        wrote(mini);
        clock += LEARN_EVERY_MS;
      } else hand(mini, box);
      await box.copies.tick();
      expect(await box.keys.get(id), how).toBeNull();
      expect(box.events.filter((e) => e.startsWith("payments.key_copy_deleted"))).toHaveLength(1);
      // Not listed and not asked for again, whether its row has gone (the take-over) or not yet (the hour).
      expect(box.copies.rows()).toEqual([]);
      expect(JSON.stringify(box.service.heartbeat())).not.toContain(id);
      expect(box.store.paygAccount(id) === null, how).toBe(how === "takeover");
      for (const f of ["mini", "linuxbox"].flatMap((n) => [`${n}-payment-keys.json`, `${n}-node-keys.json`, `${n}-carried.json`])) rmSync(join(root, f), { force: true });
      cloud = new FakeNodeKeys(() => clock);
    }
  });

  it("leaves a key typed there: no longer used, and deleted only by a press there", async () => {
    const { mini, box, id } = await two();
    await box.accounts.replaceKey(id, KEY);
    hand(mini, box);
    hand(box, mini);
    clock += 1000;
    await mini.accounts.remove(id);
    hand(mini, box);
    clock += DELETE_RETRY_MS;
    await box.copies.tick();
    expect(await box.keys.get(id)).toBe(KEY);
    expect((await box.service.view())["removedElsewhere"]).toEqual([{ id, label: "Main", provider: "openrouter", by: "mini" }]);
    expect(await box.service.deleteAsked(id)).toBe(true);
    expect(await box.keys.get(id)).toBeNull();
    expect(box.copies.asks()).toEqual([]);
  });

  it("deletes nothing on a removal from before the card, a missing account, an empty state, or one that can't be read", async () => {
    const { mini, box, id, send } = await two();
    await send(mini, box);
    const state = (accounts: unknown): Partial<PaymentsState> => ({ ...(doc as PaymentsState), accounts: accounts as never });
    for (const next of [state({}), {}, null, "x"]) {
      doc = next;
      clock += LEARN_EVERY_MS;
      await box.copies.tick();
    }
    unreachable = true;
    clock += LEARN_EVERY_MS;
    await box.copies.tick();
    unreachable = false;
    expect(box.copies.rows()).toMatchObject([{ state: "here" }]);
    doc = state({ [id]: { removedAt: new Date(clock).toISOString() } });
    clock += LEARN_EVERY_MS;
    await box.copies.tick();
    clock += DELETE_RETRY_MS;
    await box.copies.tick();
    expect(await box.keys.get(id)).toBe(KEY);
    expect(box.copies.asks()).toMatchObject([{ id, by: null }]);
  });

  it("one whose key was never here is no longer asked for, and nothing is deleted", async () => {
    const { mini, box, id } = await two();
    clock += 1000;
    await mini.accounts.remove(id);
    wrote(mini);
    clock += LEARN_EVERY_MS;
    await box.copies.tick();
    expect([box.copies.rows(), box.copies.asks(), box.keys.calls.filter((c) => c.op === "delete")]).toEqual([[], [], []]);
    hand(mini, box);
    await box.copies.tick();
    expect(readFileSync(box.file, "utf8")).not.toContain(id);
  });

  it("an account changed here after the removal stands, with its key", async () => {
    const { mini, box, id, send } = await two();
    await send(mini, box);
    await mini.accounts.remove(id);
    wrote(mini);
    clock += 1000;
    box.accounts.update(id, { capPerDayUsd: 1 });
    clock += LEARN_EVERY_MS;
    await box.copies.tick();
    expect([await box.keys.get(id), box.copies.rows()[0]!.state]).toEqual([KEY, "here"]);
  });

  it("with a locked key store stays due, over a restart too, said once; a box for it is refused", async () => {
    const { mini, box, id, send } = await two();
    await send(mini, box);
    clock += 1000;
    const late = await mini.copies.forBox(id);
    await mini.accounts.remove(id);
    wrote(mini);
    box.keys.failWith = new KeyStoreError("locked", "locked");
    clock += LEARN_EVERY_MS;
    for (let i = 0; i < 3; i++) {
      await box.copies.tick();
      clock += DELETE_RETRY_MS;
    }
    expect(box.events.filter((e) => e.startsWith("payments.key_copy_delete_failed"))).toHaveLength(1);
    expect(await box.copies.take({ id, from: "mini", replace: true, ...late! })).toBe("removed");
    box.start();
    box.keys.failWith = null;
    await box.copies.tick();
    expect(await box.keys.get(id)).toBeNull();
  });

  it("with the file of copies missing every key counts as typed here, and with one that can't be read nothing is done", async () => {
    for (const how of ["missing", "unreadable"]) {
      nodes = [];
      const { mini, box, id, send } = await two();
      await send(mini, box);
      if (how === "missing") rmSync(box.file);
      else writeFileSync(box.file, "{");
      box.start();
      expect(box.copies.unreadable).toBe(how === "unreadable");
      clock += 1000;
      await mini.accounts.remove(id);
      wrote(mini);
      clock += LEARN_EVERY_MS;
      await box.copies.tick();
      expect(await box.keys.get(id), how).toBe(KEY);
      for (const f of ["mini", "linuxbox"].flatMap((n) => [`${n}-payment-keys.json`, `${n}-node-keys.json`, `${n}-carried.json`])) rmSync(join(root, f), { force: true });
      cloud = new FakeNodeKeys(() => clock);
    }
  });
});

describe("names and words", () => {
  it("an account's name fits the rule and goes back to its id", () => {
    expect(accountIdOf(accountName("openrouter-1a2b3c4d"))).toBe("openrouter-1a2b3c4d");
    for (const no of ["openrouter-1a2b3c4d", "payg.", "payg.A", "payg.a/b", "GEMINI_API_KEY"]) expect(accountIdOf(no)).toBeNull();
  });
  it("says what he agrees to only where the other machine lacks a key that is here", () => {
    const row = (over: Partial<KeyRow>): KeyRow => ({ name: "payg.x-1", kind: null, known: true, here: true, there: "lacks", ticked: true, last: null, account: { label: "Main", provider: "openrouter" }, ...over });
    const peer = (...names: KeyRow[]): PeerRow => ({ node: "linuxbox", state: "confirmed", names });
    expect(accountWords("mini", peer(row({})))).toContain("The keys then lie on both machines; you can remove them there again.");
    expect(accountWords("mini", peer(row({ there: "has" }), row({ here: false }), row({ account: null })))).toBe("");
    expect(nameOf(row({}))).toBe("Main (openrouter)");
    expect(rowWords("linuxbox", row({ known: false, account: null })).text).not.toContain("config");
  });
});
