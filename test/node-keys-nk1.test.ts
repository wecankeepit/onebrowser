/**
 * Card NK1 (contract proposals/node-keys.md): keys entered once, used on every node. Two daemons' worth of it over one fake of the project's
 * documents, which refuses what the live rule refuses. Every value here is made up; no key store of this machine and no real `.env` is touched.
 */
import { request as httpRequest } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { openBox, sealBox, type BoxInside } from "../src/node-keys/box.ts";
import { HeldKeys } from "../src/node-keys/held.ts";
import { configNames, GOG_CLIENT, NOTIFY_URL, TEST_NAME } from "../src/node-keys/names.ts";
import { AddressNotice, createNotifier } from "../src/notify/index.ts";
import { makePair, pairingCode } from "../src/node-keys/pair.ts";
import type { PressWindow, Question } from "../src/api/press.ts";
import { NodeKeys, PRESS_WAIT_MS, REFUSALS, STORE_RETRY_MS } from "../src/node-keys/service.ts";
import { KeyStoreError, MemoryKeyStore } from "../src/payments/key-store.ts";
import { Registry } from "../src/registry/index.ts";
import { assertCredentialFileSafe, envFileMtimeMs, SecretResolver, setHeldSecrets } from "../src/secrets/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";
import { ONE_ACCOUNT } from "./helpers/own-page.ts";
import { FakeNodeKeys } from "./helpers/fake-node-keys-firestore.ts";

const TOKEN = "test-token-examplekkkkkkkkkkkkkkkkk";
const HIM = "him@example.com";
/** With what a real password has and a key store's entry cannot carry as it is. */
const PASSWORD = `MADEUP pass"word\\ 'ü' ${"x".repeat(900)}`;
const SHORT = "MADE1";
const FILE_TEXT = JSON.stringify({ madeup: "MADEUP-FILE-CONTENT-778899" });

type Doc = { profiles: Record<string, unknown>[] } & Record<string, unknown>;

interface Node {
  name: string;
  dir: string;
  keys: MemoryKeyStore;
  held: HeldKeys;
  service: NodeKeys;
  secrets: SecretResolver;
  registry: Registry;
  store: Store;
  app: ReturnType<typeof buildApp>;
  lines: string[];
  events: string[];
  answers: string[];
  arrived: number;
  configFile: string;
  configStore: ConfigStore;
  beat: () => void;
  /** The owner's own press on this node's page, or what the arguments say instead. */
  press: (method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: Record<string, any> }>;
  view: () => Promise<Record<string, any>>;
  restart: () => void;
  /** Card NT2: what this node does when a name arrives (the daemon's `received` hook). */
  onReceived?: (name: string) => void;
}

let root: string;
/** The computer's own window, a stand-in: what it was asked, and what the person answers. */
let screen: PressWindow & { asked: Question[]; yes: boolean; there: boolean };
let clock: number;
let cloud: FakeNodeKeys;
let nodes: Node[];

beforeEach(() => {
  screen = { asked: [], yes: true, there: true, able: async () => screen.there, ask: async (question) => (screen.asked.push(question), screen.yes) };
  root = mkdtempSync(join(tmpdir(), "node-keys-"));
  clock = Date.parse("2026-12-23T14:00:00Z");
  cloud = new FakeNodeKeys(() => clock);
  nodes = [];
});
afterEach(async () => {
  setHeldSecrets(null);
  for (const node of nodes) {
    await node.app.close();
    node.store.close();
  }
  rmSync(root, { recursive: true, force: true });
});

function document(name: string, peer: string, extra: Record<string, unknown> = {}): Doc {
  const doc = baseConfig() as unknown as Doc;
  doc["node"] = name;
  doc["daemon"] = { ...(doc["daemon"] as object | undefined), ui_identity: { tailscale_user: HIM } };
  doc["holds"] = { peers: [peer] };
  doc["node_keys"] = { names: ["MADEUP_EMAIL", "MADEUP_PASSWORD", "MADEUP_SHORT"], files: ["gog-client"] };
  return Object.assign(doc, extra);
}

async function node(name: string, peer: string, env: Record<string, string> = {}, extra: Record<string, unknown> = {}): Promise<Node> {
  const dir = join(root, name);
  mkdirSync(dir);
  const configFile = join(dir, "profiles.yaml");
  writeFileSync(configFile, yaml(document(name, peer, extra)));
  const configStore = new ConfigStore(configFile);
  await configStore.load();
  const envFile = join(dir, "env");
  writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"), { mode: 0o600 });
  const store = new Store(join(dir, "store.sqlite"));
  const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const keys = new MemoryKeyStore();
  const lines: string[] = [];
  const logger = pino({ level: "trace" }, new Writable({ write: (chunk, _enc, done) => (lines.push(String(chunk)), done()) }));
  const gogClient = () => join(dir, "gog", "credentials.json");
  const self = { name, dir, keys, registry, store, lines, events: [] as string[], answers: [] as string[], arrived: 0, configFile, configStore } as unknown as Node;
  self.restart = () => {
    self.held = new HeldKeys({ keys, file: join(dir, "node-keys.json"), filesDir: join(dir, "node-files"), gogClient, now: () => clock });
    self.secrets = new SecretResolver({ envFile, held: self.held });
    self.service = new NodeKeys({
      config: () => configStore.current.config,
      held: self.held,
      secrets: self.secrets,
      gogClient,
      session: () => ({ store: cloud.as(name), owner: "o" }),
      record: (event) => (self.events.push(JSON.stringify(event)), registry.record(event)),
      arrived: () => (self.arrived++, registry.secretsArrived()),
      received: (name) => self.onReceived?.(name),
      now: () => clock,
    });
  };
  self.restart();
  // The routes always reach the service of the moment.
  const current = new Proxy({} as NodeKeys, { get: (_t, key) => { const value = (self.service as any)[key]; return typeof value === "function" ? value.bind(self.service) : value; } });
  self.app = buildApp({ logger, configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async (ip) => (ip === "100.64.0.9" ? { machine: "phone", user: HIM } : ip === "100.64.0.8" ? { machine: "other", user: "someone@example.com" } : null), nodeKeys: current, pressWindow: screen, farEnd: ONE_ACCOUNT });
  await self.app.ready();
  self.press = async (method, url, body, headers) => {
    const answer = await self.app.inject({
      method: method as "GET",
      url: `/api/node-keys${url}`,
      remoteAddress: headers?.["x-test-ip"] ?? "100.64.0.9",
      headers: { host: "100.64.0.1:7700", ...(headers ?? { origin: "http://100.64.0.1:7700" }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    self.answers.push(answer.body);
    return { status: answer.statusCode, body: answer.json() };
  };
  self.view = async () => (await self.press("GET", "")).body;
  self.beat = () => cloud.set(`users/o/bridge/v1/nodes/${name}/status/heartbeat`, { lastSeen: new Date(clock), ...self.service.heartbeat() });
  nodes.push(self);
  return self;
}

/** Time passes, and each node does its upkeep and its heartbeat. */
async function pass(ms = 61_000): Promise<void> {
  clock += ms;
  for (const one of nodes) {
    await one.service.tick();
    one.beat();
  }
}

async function pair(a: Node, b: Node): Promise<string> {
  await pass();
  const seen = (await a.view())["peers"][0];
  expect((await a.press("POST", `/peers/${b.name}/confirm`, { code: seen.code })).status).toBe(200);
  expect((await b.press("POST", `/peers/${a.name}/confirm`, { code: (await b.view())["peers"][0].code })).status).toBe(200);
  await pass();
  return seen.code;
}

const FULL = { MADEUP_EMAIL: "madeup@example.test", MADEUP_PASSWORD: PASSWORD, MADEUP_SHORT: SHORT, OTHER_SECRET: "MADEUP-NOT-IN-XXXXIG-1" };
async function two(): Promise<{ mini: Node; box: Node; code: string }> {
  const mini = await node("mini", "linuxbox", FULL);
  mkdirSync(join(mini.dir, "gog"));
  writeFileSync(join(mini.dir, "gog", "credentials.json"), FILE_TEXT);
  const box = await node("linuxbox", "mini");
  return { mini, box, code: await pair(mini, box) };
}
const line = (view: Record<string, any>, name: string): Record<string, any> => view["peers"][0].names.find((row: { name: string }) => row.name === name);
const ALL = ["MADEUP_EMAIL", "MADEUP_PASSWORD", "MADEUP_SHORT", GOG_CLIENT];

describe("the code", () => {
  it("is 16 characters in groups, the same from either side, and another for any other key or node", async () => {
    const [a, b, c] = [await makePair(), await makePair(), await makePair()];
    const code = await pairingCode({ node: "mini", publicKey: a.publicKey }, { node: "linuxbox", publicKey: b.publicKey });
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(await pairingCode({ node: "linuxbox", publicKey: b.publicKey }, { node: "mini", publicKey: a.publicKey })).toBe(code);
    expect(await pairingCode({ node: "mini", publicKey: a.publicKey }, { node: "linuxbox", publicKey: c.publicKey })).not.toBe(code);
    expect(await pairingCode({ node: "mini", publicKey: a.publicKey }, { node: "macbook", publicKey: b.publicKey })).not.toBe(code);
  });
});

describe("what this node last looked at (card TH1)", () => {
  it("is null before the first look, then the names it holds as booleans and when, with the key store's answer; never a value", async () => {
    const a = await node("mini", "linuxbox", { MADEUP_EMAIL: "an-example-value-that-is-never-shown" });
    expect(a.service.look()).toEqual({ here: {}, at: null, store: null });
    await pass();
    const look = a.service.look();
    expect(look.at).toBe(clock);
    expect(look.store).toBeNull();
    expect(look.here["MADEUP_EMAIL"]).toBe(true);
    expect(look.here["MADEUP_PASSWORD"]).toBe(false);
    expect(JSON.stringify(look)).not.toContain("an-example-value-that-is-never-shown");
  });
});

describe("a machine without peers (card TH1)", () => {
  it("still looks at which names it holds, as booleans and when, though it has no upkeep: a single machine's list of what it lacks is not all 'not known'", async () => {
    const a = await node("mini", "linuxbox", { MADEUP_EMAIL: "an-example-value-that-is-never-shown" }, { holds: { peers: [] } });
    expect(a.service.peers()).toEqual([]);
    expect(a.service.look()).toEqual({ here: {}, at: null, store: null });
    await pass();
    const look = a.service.look();
    expect(look.at).toBe(clock);
    expect(look.here["MADEUP_EMAIL"]).toBe(true);
    expect(look.here["MADEUP_PASSWORD"]).toBe(false);
    expect(JSON.stringify(look)).not.toContain("an-example-value-that-is-never-shown");
    // Nothing else happened: no box, no heartbeat of names, no event.
    expect(a.events).toEqual([]);
  });
});

describe("a press between two paired machines", () => {
  it("puts each value and file on the other machine as it was, and tells the registry once", async () => {
    const { mini, box, code } = await two();
    const before = await mini.view();
    expect(line(before, "MADEUP_PASSWORD")).toMatchObject({ known: true, here: true, there: "lacks", ticked: true, last: null });
    const sent = await mini.press("POST", "/peers/linuxbox/send", { code, names: ALL, replace: false });
    expect(sent.body["results"]).toEqual(ALL.map((name) => ({ name, result: "sent" })));
    expect(line(await mini.view(), "MADEUP_EMAIL")).toMatchObject({ ticked: false, last: { state: "waiting" } });

    await pass();
    expect(await box.secrets.resolve("env:MADEUP_EMAIL")).toBe(FULL.MADEUP_EMAIL);
    expect(await box.secrets.resolve("env:MADEUP_PASSWORD")).toBe(PASSWORD);
    expect(await box.secrets.resolve("env:MADEUP_SHORT")).toBe(SHORT);
    const file = join(box.dir, "gog", "credentials.json");
    expect(readFileSync(file, "utf8")).toBe(FILE_TEXT);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(box.arrived).toBe(1);
    for (const row of cloud.boxes("linuxbox")) expect(row.data).toMatchObject({ box: "", takenAt: expect.any(String) });

    const after = await mini.view();
    for (const name of ALL) expect(line(after, name)).toMatchObject({ there: "has", ticked: false, last: { state: "received" } });
    expect((await box.view())["names"].find((row: { name: string }) => row.name === "MADEUP_SHORT")).toMatchObject({ here: true, received: { from: "mini" } });
    await pass();
    expect(box.arrived).toBe(1);
  });

  it("shows no value, box or public half anywhere: not in a log, an event, the store, an answer, the index or, but for the box itself, the cloud", async () => {
    const { mini, box, code } = await two();
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ALL, replace: false });
    const boxes = cloud.boxes("linuxbox").map((row) => String(row.data["box"]));
    await pass();
    // And the ways it goes wrong: taken already, refused, a store that will not keep it.
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ALL, replace: false });
    await pass();
    box.keys.failWith = new KeyStoreError("failed", "the key store refused");
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ALL, replace: true });
    await pass();
    box.keys.failWith = null;
    const values = [FULL.MADEUP_EMAIL, PASSWORD, "MADEUP pass", SHORT, FILE_TEXT, "MADEUP-FILE-CONTENT", FULL.OTHER_SECRET];
    const needles = [...values, ...values.map((v) => Buffer.from(v).toString("base64")), ...values.map((v) => Buffer.from(v).toString("base64url"))].map((v) => v.slice(0, 40));
    const halves = [mini, box].map((one) => one.held.half()!.publicKey);
    for (const one of [mini, box]) {
      const db = new DatabaseSync(join(one.dir, "store.sqlite"), { readOnly: true });
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
      const stored = rows.map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())).join("\n");
      db.close();
      const index = readFileSync(join(one.dir, "node-keys.json"), "utf8");
      expect(one.events.length).toBeGreaterThan(2);
      expect(stored).toContain("node_keys.");
      const said = [one.lines.join("\n"), one.events.join("\n"), one.answers.join("\n"), stored];
      for (const text of [...said, index]) for (const needle of needles) expect(text).not.toContain(needle);
      for (const text of said) for (const secret of [...boxes, ...halves]) expect(text).not.toContain(secret);
    }
    for (const needle of needles) expect(cloud.written.join("\n")).not.toContain(needle);
    expect(statSync(join(box.dir, "node-keys.json")).mode & 0o777).toBe(0o600);
  });

  it("never sends a name this machine's config does not name, whatever the peer asks for", async () => {
    const { mini, box, code } = await two();
    const beat = `users/o/bridge/v1/nodes/linuxbox/status/heartbeat`;
    const said = structuredClone(cloud.docs.get(beat)!.data) as { nodeKeys: { asks: string[] } };
    said.nodeKeys.asks.push("OTHER_SECRET");
    cloud.set(beat, said);
    expect(line(await mini.view(), "OTHER_SECRET")).toMatchObject({ known: false, here: false, ticked: false });
    const answer = await mini.press("POST", "/peers/linuxbox/send", { code, names: ["OTHER_SECRET", "MADEUP_SHORT"], replace: false });
    expect(answer.body["results"]).toEqual([{ name: "OTHER_SECRET", result: "unknown_here" }, { name: "MADEUP_SHORT", result: "sent" }]);
    await pass();
    expect(box.held.has("OTHER_SECRET")).toBe(false);
    expect(box.arrived).toBe(1);
  });

  it("does not write over what is there unless he says replace, and a newer one replaces it whole", async () => {
    const { mini, box, code } = await two();
    const other = join(box.dir, "gog", "credentials.json");
    mkdirSync(join(box.dir, "gog"));
    writeFileSync(other, "his own");
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_PASSWORD", GOG_CLIENT], replace: false });
    await pass();
    expect(readFileSync(other, "utf8")).toBe("his own");
    expect(line(await mini.view(), GOG_CLIENT).last).toMatchObject({ state: "refused", why: REFUSALS.exists });
    writeFileSync(join(mini.dir, "env"), "MADEUP_PASSWORD=MADEUP-second-one\n");
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_PASSWORD"], replace: false });
    await pass();
    expect(await box.secrets.resolve("env:MADEUP_PASSWORD")).toBe(PASSWORD);
    const pieces = box.keys.size;
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_PASSWORD", GOG_CLIENT], replace: true });
    await pass();
    expect(await box.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-second-one");
    expect(readFileSync(other, "utf8")).toBe(FILE_TEXT);
    expect(box.keys.size).toBeLessThan(pieces);
    expect(readdirSync(join(box.dir, "gog"))).toEqual(["credentials.json"]);
  });

  it("does not store a name the receiver's .env answers, nor one it does not ask for", async () => {
    const mini = await node("mini", "linuxbox", FULL);
    const box = await node("linuxbox", "mini", { MADEUP_EMAIL: "its own" }, { node_keys: { names: ["MADEUP_EMAIL"] } });
    const code = await pair(mini, box);
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL", "MADEUP_SHORT"], replace: true });
    await pass();
    expect(box.held.rows()).toEqual({});
    expect(await box.secrets.resolve("env:MADEUP_EMAIL")).toBe("its own");
    const view = await mini.view();
    expect(line(view, "MADEUP_EMAIL").last.why).toBe(REFUSALS.in_env);
    expect(line(view, "MADEUP_SHORT").last.why).toBe(REFUSALS.not_asked);
    expect(box.arrived).toBe(0);
  });

  it("uses the names that came a minute after the first, when the rest of a press never does", async () => {
    const { mini, box, code } = await two();
    cloud.failNext = "boxes/MADEUP_SHORT";
    const put = cloud.boxes.length;
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL", "MADEUP_SHORT"], replace: false });
    expect(put).toBe(1);
    expect(cloud.boxes("linuxbox")).toHaveLength(1);
    await pass(11_000);
    expect(box.held.has("MADEUP_EMAIL")).toBe(true);
    expect(box.arrived).toBe(0);
    await pass(PRESS_WAIT_MS);
    expect(box.arrived).toBe(1);
  });

  it("waits with a locked keyring, says so, and takes the box when it opens", async () => {
    const { mini, box, code } = await two();
    box.keys.failWith = new KeyStoreError("locked", "locked");
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"], replace: false });
    await pass();
    expect(String(cloud.boxes("linuxbox")[0]!.data["box"]).length).toBeGreaterThan(24);
    expect(box.events.join()).toContain("the keyring is locked");
    box.keys.failWith = null;
    await pass(STORE_RETRY_MS);
    await pass();
    expect(await box.secrets.resolve("env:MADEUP_EMAIL")).toBe(FULL.MADEUP_EMAIL);
    box.keys.failWith = new KeyStoreError("locked", "the keyring is locked");
    await expect(box.secrets.resolve("env:MADEUP_EMAIL")).rejects.toThrow(/could not be read: the keyring is locked/);
    box.keys.failWith = null;
  });

  it("only empties a box it had already taken when it stopped, and tells the registry after the restart", async () => {
    const { mini, box, code } = await two();
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"], replace: false });
    cloud.failNext = "nodeKeys/linuxbox";
    await pass();
    expect(box.held.has("MADEUP_EMAIL")).toBe(true);
    const at = box.held.row("MADEUP_EMAIL")!.gen;
    box.restart();
    await pass();
    expect(cloud.boxes("linuxbox")[0]!.data["box"]).toBe("");
    expect(box.held.row("MADEUP_EMAIL")!.gen).toBe(at);
    expect(box.arrived).toBeGreaterThanOrEqual(1);
    expect(box.held.untold).toBe(false);
  });
});

describe("who is believed", () => {
  it("sends nothing before both machines have confirmed, and nothing on a code the page did not show", async () => {
    const mini = await node("mini", "linuxbox", FULL);
    const box = await node("linuxbox", "mini");
    await pass();
    const code = (await mini.view())["peers"][0].code;
    expect((await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"] })).body["error"]).toBe("unconfirmed");
    expect((await mini.press("POST", "/peers/linuxbox/confirm", { code: "0000-0000-0000-0000" })).body["error"]).toBe("code_changed");
    expect((await mini.press("POST", "/peers/linuxbox/confirm", { code })).status).toBe(200);
    await pass();
    expect((await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"] })).body["error"]).toBe("unconfirmed_there");
    expect((await box.press("POST", "/peers/mini/confirm", { code })).status).toBe(200);
    await pass();
    expect((await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"] })).status).toBe(200);
    expect((await mini.press("POST", "/peers/elsewhere/confirm", { code })).status).toBe(404);
  });

  it("stops at a public half that is not the one he confirmed", async () => {
    const { mini, box, code } = await two();
    const put = await makePair();
    cloud.set("users/o/bridge/v1/nodes/linuxbox/status/key", { kid: put.kid, publicKey: put.publicKey });
    expect((await mini.view())["peers"][0].state).toBe("changed");
    expect((await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"] })).body["error"]).toBe("key_changed");
    expect(cloud.boxes("linuxbox")).toHaveLength(0);
    expect(box.held.rows()).toEqual({});
  });

  /** A box as an attacker with the project's documents, or a paired machine gone wrong, could file it. */
  async function file(to: Node, from: Node, change: Partial<BoxInside>, options: { as?: string; key?: string } = {}): Promise<void> {
    const mine = options.key ?? (await from.held.privateHalf())!;
    const inside: BoxInside = { name: "MADEUP_EMAIL", node: to.name, from: from.name, kind: "value", sealedAt: clock, press: { id: "abcdef0123456789", of: 1 }, replace: false, content: Buffer.from("MADEUP-attack"), ...change };
    const sealed = await sealBox(inside, mine, to.held.half()!.publicKey);
    cloud.set(`users/o/bridge/v1/nodeKeys/${to.name}/boxes/${options.as ?? inside.name}~${Math.random().toString(16).slice(2).padEnd(16, "0").slice(0, 16)}`, { from: from.name, kid: "k1", ...sealed, sealedAt: new Date(clock), expireAt: new Date(clock + 3_000_000) });
  }
  const why = (one: Node): string[] => one.held.refused().map((row) => row.why);

  it("refuses a box from another key, under another name, for another machine, of another kind, too old, or older than the last", async () => {
    const { mini, box } = await two();
    await file(box, mini, {}, { key: (await makePair()).privateKey });
    await pass();
    expect(why(box)).toEqual(["unreadable"]);
    await file(box, mini, { name: "MADEUP_SHORT" }, { as: "MADEUP_EMAIL" });
    await pass();
    await file(box, mini, { node: "macbook" });
    await pass();
    await file(box, mini, { from: "macbook" });
    await pass();
    expect(why(box).slice(1)).toEqual(["mismatch", "mismatch", "mismatch"]);
    await file(box, mini, { kind: "file" });
    await pass();
    expect(why(box).at(-1)).toBe("kind");
    await file(box, mini, { sealedAt: clock - 10 * 60_000 });
    await pass();
    expect(["clock", "old"]).toContain(why(box).at(-1));
    expect(box.held.rows()).toEqual({});
    await file(box, mini, { sealedAt: clock });
    const first = clock;
    await pass();
    expect(await box.secrets.resolve("env:MADEUP_EMAIL")).toBe("MADEUP-attack");
    await file(box, mini, { sealedAt: first - 1, replace: true, content: Buffer.from("MADEUP-older") });
    await pass();
    expect(why(box).at(-1)).toBe("old");
    expect(await box.secrets.resolve("env:MADEUP_EMAIL")).toBe("MADEUP-attack");
    for (const row of cloud.boxes("linuxbox")) expect(row.data["box"]).toBe("");
  });

  it("takes the newest of several and empties the rest", async () => {
    const { mini, box } = await two();
    await file(box, mini, { sealedAt: clock - 2_000, content: Buffer.from("MADEUP-1") });
    await file(box, mini, { sealedAt: clock - 1_000, content: Buffer.from("MADEUP-3") });
    await file(box, mini, { sealedAt: clock - 1_500, content: Buffer.from("MADEUP-2") });
    await pass();
    expect(await box.secrets.resolve("env:MADEUP_EMAIL")).toBe("MADEUP-3");
    for (const row of cloud.boxes("linuxbox")) expect(row.data["box"]).toBe("");
  });

  it("takes nothing from a machine whose confirmation he took away, and keeps what came before", async () => {
    const { mini, box, code } = await two();
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_SHORT"] });
    await pass();
    expect((await box.press("DELETE", "/peers/mini")).body).toEqual({ unconfirmed: true });
    await file(box, mini, {});
    await pass();
    expect(box.held.has("MADEUP_EMAIL")).toBe(false);
    expect(await box.secrets.resolve("env:MADEUP_SHORT")).toBe(SHORT);
  });

  it("does not make a new pair by itself when the private half is gone, and a new one undoes every confirmation", async () => {
    const { mini } = await two();
    const kid = mini.held.half()!.kid;
    await mini.keys.delete(`pair-${kid}`);
    mini.restart();
    await pass();
    expect(await mini.view()).toMatchObject({ ready: false, pairLost: true });
    expect(mini.held.half()!.kid).toBe(kid);
    expect((await mini.press("POST", "/pair", {})).body).toEqual({ made: true });
    expect(mini.held.half()!.kid).not.toBe(kid);
    expect(mini.held.confirmed()).toEqual([]);
  });

  it("writes nothing over an index it cannot read", async () => {
    const { mini } = await two();
    const file = join(mini.dir, "node-keys.json");
    writeFileSync(file, "{ cut off");
    mini.restart();
    await pass();
    expect(readFileSync(file, "utf8")).toBe("{ cut off");
    expect((await mini.view())["ready"]).toBe(false);
  });
});

describe("whose press it is", () => {
  const bearer = { authorization: `Bearer ${TOKEN}` };
  it("takes his Tailscale login on the machine's own page, and nothing else", async () => {
    const { mini, code } = await two();
    const ways: Record<string, string>[] = [
      { ...bearer, "x-test-ip": "127.0.0.1", origin: "http://100.64.0.1:7700" },
      { ...bearer, "x-test-ip": "100.64.0.8", origin: "http://100.64.0.1:7700" },
      { ...bearer, origin: "https://elsewhere.example" },
      { ...bearer, origin: "http://100.64.0.1:7700", "sec-fetch-site": "cross-site" },
      { origin: "http://100.64.0.1:7700", "sec-fetch-site": "none" },
      { ...bearer },
    ];
    for (const headers of ways) {
      expect((await mini.press("POST", "/peers/linuxbox/confirm", { code }, headers)).status).toBe(403);
      expect((await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"] }, headers)).status).toBe(403);
      expect((await mini.press("DELETE", "/peers/linuxbox", undefined, headers)).status).toBe(403);
      expect((await mini.press("DELETE", "/held/MADEUP_EMAIL", undefined, headers)).status).toBe(403);
      expect((await mini.press("POST", "/pair", {}, headers)).status).toBe(403);
    }
    expect(cloud.boxes("linuxbox")).toHaveLength(0);
    expect(mini.held.confirmed()).toEqual(["linuxbox"]);
    // The token may look.
    const seen = await mini.press("GET", "", undefined, { ...bearer, "x-test-ip": "127.0.0.1" });
    expect(seen.body["you"].mayPress).toBe(false);
    expect((await mini.view())["you"].mayPress).toBe(true);
  });

  /** The page on this computer itself, over a real connection: what the browser sends with a press there. */
  const here = async (node: Node) => {
    const port = Number(new URL(await node.app.listen({ port: 0, host: "127.0.0.1" })).port);
    return (method: string, url: string, body?: unknown, over: Record<string, string> = {}) =>
      new Promise<{ status: number; body: Record<string, any> }>((done, fail) => {
        const headers = { ...bearer, host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { origin: `http://127.0.0.1:${port}` }), ...(body === undefined ? {} : { "content-type": "application/json" }), ...over };
        const sent = httpRequest({ host: "127.0.0.1", port, method, path: `/api/node-keys${url}`, headers, agent: false }, (answer) => {
          let text = "";
          answer.on("data", (chunk) => (text += chunk)).on("end", () => done({ status: answer.statusCode!, body: JSON.parse(text) }));
        });
        sent.on("error", fail);
        sent.end(body === undefined ? undefined : JSON.stringify(body));
      });
  };

  it("takes a press on the computer's own page once the window there got a yes, which says what will be sent and where", async () => {
    const { mini, code } = await two();
    const press = await here(mini);
    expect((await press("GET", "/press")).body).toEqual({ mayPress: true, why: null, no: null, window: true });
    expect((await press("GET", "")).body["you"]).toEqual({ mayPress: true, why: null, no: null, window: true });
    expect(screen.asked).toEqual([]);
    const sent = await press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL", "MADEUP_SHORT"], replace: true });
    expect(sent).toEqual({ status: 200, body: { results: [{ name: "MADEUP_EMAIL", result: "sent" }, { name: "MADEUP_SHORT", result: "sent" }] } });
    expect(screen.asked).toEqual([{ what: "sending keys to linuxbox", text: "Send 2 keys to linuxbox? MADEUP_EMAIL, MADEUP_SHORT. What linuxbox already has is replaced.", yes: "Send" }]);
    expect((await press("POST", "/peers/linuxbox/confirm", { code })).status).toBe(200);
    expect(screen.asked[1]).toEqual({ what: "confirming linuxbox", text: `Trust linuxbox with keys from this computer? Only if the Keys page on linuxbox shows this same code: ${code}`, yes: "Confirm" });
    // The code was in the window's words, and is in no event.
    expect(mini.events.join("\n") + mini.lines.join("\n")).not.toContain(code);
    // Taking a comparison back only makes it safer.
    expect((await press("DELETE", "/peers/linuxbox")).status).toBe(200);
    expect(screen.asked).toHaveLength(2);
    expect(mini.held.confirmed()).toEqual([]);
  });

  it("does nothing on a no in the window, without one, or for a program that names no page, and says which it was", async () => {
    const { mini, code } = await two();
    const press = await here(mini);
    const send = (over = {}) => press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"] }, over);
    screen.yes = false;
    expect(await send()).toMatchObject({ status: 403, body: { error: "forbidden", no: "declined" } });
    expect((await press("POST", "/pair", {})).body["no"]).toBe("declined");
    expect(screen.asked).toHaveLength(2);
    screen.yes = true;
    expect((await send({ "sec-fetch-site": "none" })).body["no"]).toBe("page");
    expect((await send({ origin: "https://elsewhere.example" })).status).toBeGreaterThanOrEqual(401);
    screen.there = false;
    expect((await send()).body["no"]).toBe("window");
    expect((await press("GET", "/press")).body).toMatchObject({ mayPress: false, no: "window", window: false });
    expect(screen.asked).toHaveLength(2);
    expect(cloud.boxes("linuxbox")).toHaveLength(0);
    expect(mini.held.confirmed()).toEqual(["linuxbox"]);
  });

  it("asks nothing about a computer, a code or a key that isn't on the page", async () => {
    const { mini, code } = await two();
    const press = await here(mini);
    expect((await press("POST", "/peers/elsewhere/send", { code, names: ["MADEUP_EMAIL"] })).status).toBe(404);
    expect((await press("POST", "/peers/linuxbox/send", { code: "0000-0000-0000-0000", names: ["MADEUP_EMAIL"] })).status).toBe(409);
    expect((await press("POST", "/peers/linuxbox/confirm", { code: "0000-0000-0000-0000" })).status).toBe(409);
    expect((await press("POST", "/peers/linuxbox/send", { code, names: ["Send 1 harmless key"] })).status).toBe(400);
    expect((await press("DELETE", "/held/MADEUP_EMAIL")).status).toBe(404);
    expect((await press("DELETE", "/removed/madeup")).status).toBe(404);
    expect(screen.asked).toEqual([]);
  });

  it("does not take a name that was made to lead to this machine for its own page", async () => {
    const { mini, code } = await two();
    const send = (host: string, more: Record<string, string> = {}) => mini.press("POST", "/peers/linuxbox/confirm", { code }, { host, origin: `http://${host}`, ...more });
    for (const host of ["rebound.example:7700", "mini:7700", "ts.net.example:7700", "100.64.0.1.example:7700", "localhost.example", "xts.net"]) {
      // 401 where the guard before it already gives nothing for the name (own-page.ts), 403 where only this route refuses it.
      const refused = host === "mini:7700" ? 403 : 401;
      expect((await send(host)).status, host).toBe(refused);
      expect((await send(host, { "sec-fetch-site": "same-origin" })).status, host).toBe(refused);
      expect((await send(host, { "x-forwarded-host": "100.64.0.1:7700" })).status, host).toBe(refused);
    }
    for (const host of ["100.64.0.1:7700", "localhost:7700", "[fd7a:115c:a1e0::1]:7700", "mini.tail0000.ts.net"]) {
      expect((await send(host)).status).toBe(200);
      expect((await send(host, { "sec-fetch-site": "same-origin" })).status).toBe(200);
    }
  });

  it("reads no form another site could post", async () => {
    const { mini } = await two();
    const answer = await mini.app.inject({ method: "POST", url: "/api/node-keys/pair", remoteAddress: "100.64.0.9", headers: { host: "100.64.0.1:7700", origin: "http://100.64.0.1:7700", "content-type": "text/plain" }, payload: "{}" });
    expect(answer.statusCode).toBe(415);
  });
});

describe("the made-up name", () => {
  const bearer = { authorization: `Bearer ${TOKEN}`, "x-test-ip": "127.0.0.1" };
  const asked = { node_keys: { names: [TEST_NAME, "MADEUP_EMAIL", `${TEST_NAME}2`] } };

  it("goes both ways on the token with no confirmation, answers no env: name, tells nobody, and goes again", async () => {
    const mini = await node("mini", "linuxbox", {}, asked);
    const box = await node("linuxbox", "mini", {}, asked);
    await pass();
    await pass();
    for (const [a, b] of [[mini, box], [box, mini]] as const) {
      expect((await a.press("POST", `/peers/${b.name}/send`, { names: [TEST_NAME] }, bearer)).body).toEqual({ results: [{ name: TEST_NAME, result: "sent" }] });
      await pass();
      expect(b.held.row(TEST_NAME)).toMatchObject({ from: a.name });
      expect(line(await a.view(), TEST_NAME).last.state).toBe("received");
      expect(b.held.has(TEST_NAME)).toBe(false);
      await expect(b.secrets.resolve(`env:${TEST_NAME}`)).rejects.toThrow();
      expect(b.arrived).toBe(0);
      expect(b.held.confirmed()).toEqual([]);
      expect((await b.press("DELETE", `/held/${TEST_NAME}`, undefined, bearer)).body).toEqual({ removed: true });
      expect(b.held.row(TEST_NAME)).toBeNull();
    }
  });

  it("lets no other name through its door", async () => {
    const mini = await node("mini", "linuxbox", { MADEUP_EMAIL: "x", [`${TEST_NAME}2`]: "y" }, asked);
    const box = await node("linuxbox", "mini", {}, asked);
    await pass();
    await pass();
    const lists: unknown[] = [["MADEUP_EMAIL"], [TEST_NAME, "MADEUP_EMAIL"], [TEST_NAME, TEST_NAME], [TEST_NAME.toLowerCase()], [`${TEST_NAME}2`], [`${TEST_NAME} `], [`${TEST_NAME}~x`], [[TEST_NAME]], TEST_NAME, []];
    for (const names of lists) expect((await mini.press("POST", "/peers/linuxbox/send", { names, code: "x" }, bearer)).status).toBe(403);
    for (const name of [`${TEST_NAME}2`, TEST_NAME.toLowerCase(), `${TEST_NAME}%20`, "MADEUP_EMAIL"]) expect((await box.press("DELETE", `/held/${name}`, undefined, bearer)).status).toBe(403);
    expect(cloud.boxes("linuxbox")).toHaveLength(0);
    // Nor does a box of another name from a machine the owner has not confirmed get in beside it.
    const sealed = await sealBox({ name: `${TEST_NAME}2`, node: "linuxbox", from: "mini", kind: "value", sealedAt: clock, press: { id: "abcdef0123456789", of: 1 }, replace: true, content: Buffer.from("z") }, (await mini.held.privateHalf())!, box.held.half()!.publicKey);
    cloud.set(`users/o/bridge/v1/nodeKeys/linuxbox/boxes/${TEST_NAME}2~0123456789abcdef`, { from: "mini", kid: "k1", ...sealed, sealedAt: new Date(clock), expireAt: new Date(clock + 3_000_000) });
    await pass();
    expect(box.held.rows()).toEqual({});
    expect(box.held.refused()[0]!.why).toBe("unconfirmed");
  });

  it("is sent only while both configs ask for it, and is removed when this one stops asking", async () => {
    const mini = await node("mini", "linuxbox", {}, asked);
    const box = await node("linuxbox", "mini");
    await pass();
    await pass();
    expect((await mini.press("POST", "/peers/linuxbox/send", { names: [TEST_NAME] }, bearer)).body["error"]).toBe("test_not_asked");
    expect((await box.press("POST", "/peers/mini/send", { names: [TEST_NAME] }, bearer)).body["error"]).toBe("test_not_asked");
    writeFileSync(box.configFile, yaml(document("linuxbox", "mini", asked)));
    await box.configStore.load();
    await pass();
    expect((await mini.press("POST", "/peers/linuxbox/send", { names: [TEST_NAME] }, bearer)).status).toBe(200);
    await pass();
    expect(box.held.row(TEST_NAME)).not.toBeNull();
    writeFileSync(box.configFile, yaml(document("linuxbox", "mini")));
    await box.configStore.load();
    await pass();
    expect(box.held.row(TEST_NAME)).toBeNull();
    expect(box.keys.size).toBe(1);
  });
});

describe("the rest of the daemon", () => {
  it("lists its own boxes once on every node, before anything is confirmed, and then not again until something is", async () => {
    const mini = await node("mini", "linuxbox", FULL);
    await pass();
    expect((await mini.view())["listing"]).toMatchObject({ ok: true, status: "ok" });
    const real = cloud.as;
    let lists = 0;
    cloud.as = (name) => ({ ...real.call(cloud, name), since: async () => (lists++, []) });
    await pass();
    await pass();
    expect(lists).toBe(0);
  });

  it("does nothing at all on a node with no peers", async () => {
    const alone = await node("mini", "linuxbox", FULL, { holds: { peers: [] } });
    await pass();
    expect(alone.keys.size).toBe(0);
    expect(existsSync(join(alone.dir, "node-keys.json"))).toBe(false);
    expect(alone.service.heartbeat()).toEqual({});
  });

  it("answers an env: name from .env first, and a press counts as a change of the credentials", async () => {
    const { mini, box, code } = await two();
    setHeldSecrets(box.held);
    const before = envFileMtimeMs(join(box.dir, "env"));
    await mini.press("POST", "/peers/linuxbox/send", { code, names: ["MADEUP_EMAIL"] });
    await pass();
    expect(envFileMtimeMs()).toBeGreaterThanOrEqual(clock);
    expect(envFileMtimeMs(join(box.dir, "env"))).toBe(before);
    expect(await box.secrets.presence(["MADEUP_EMAIL", "MADEUP_SHORT"])).toEqual({ MADEUP_EMAIL: true, MADEUP_SHORT: false });
    writeFileSync(join(box.dir, "env"), "MADEUP_EMAIL=now-in-env\n");
    expect(await box.secrets.resolve("env:MADEUP_EMAIL")).toBe("now-in-env");
    // A resolver of a file of its own, as every test and script has, sees none of it.
    expect(await new SecretResolver({ envFile: join(box.dir, "none") }).presence(["MADEUP_EMAIL"])).toEqual({ MADEUP_EMAIL: false });
  });

  it("collects the names each block refers to, and takes the publishing key as a file", () => {
    const doc = document("linuxbox", "mini");
    doc.profiles.push(
      { id: "social-linkedin", class: "subs", cdp_port: 7714, domains: ["linkedin.com"], login_urls: ["https://www.linkedin.com/login*"], sign_in: { recipe: "linkedin" }, secrets: { account_email: "env:LINKEDIN_EMAIL", account_password: "env:LINKEDIN_PASSWORD" } },
      { id: "off", enabled: false, class: "subs", cdp_port: 7715, domains: ["off.example"], login_urls: ["https://off.example/login*"], secrets: { account_email: "env:OFF_EMAIL" } },
    );
    const names = configNames(parseConfig(yaml(doc)));
    expect(names.map((row) => row.name)).toEqual(expect.arrayContaining(["LINKEDIN_EMAIL", "LINKEDIN_PASSWORD", "MADEUP_EMAIL", GOG_CLIENT]));
    expect(names.map((row) => row.name)).not.toContain("OFF_EMAIL");
    expect(names.find((row) => row.name === GOG_CLIENT)?.kind).toBe("file");
  });

  it("carries the front page's publishing key as a file, and the name then leads to this machine's own copy", async () => {
    const publish = { front_page: { api_key: "env:MADEUP_SHORT", sources: [{ id: "one", label: "One", profile: "anon", url: "https://one.example/" }], publish: { enabled: true, project: "onebrowser", key_file: "env:FIREBASE_SERVICE_ACCOUNT_FILE" } } };
    const theirs = join(root, "publish-key.json");
    writeFileSync(theirs, FILE_TEXT, { mode: 0o600 });
    const mini = await node("mini", "linuxbox", { ...FULL, FIREBASE_SERVICE_ACCOUNT_FILE: theirs }, publish);
    const box = await node("linuxbox", "mini", {}, publish);
    const code = await pair(mini, box);
    expect(line(await mini.view(), "FIREBASE_SERVICE_ACCOUNT_FILE")).toMatchObject({ known: true, here: true, there: "lacks", kind: "file" });
    const sent = await mini.press("POST", "/peers/linuxbox/send", { code, names: ["FIREBASE_SERVICE_ACCOUNT_FILE"] });
    expect(sent.body["results"]).toEqual([{ name: "FIREBASE_SERVICE_ACCOUNT_FILE", result: "sent" }]);
    await pass();
    const path = await box.secrets.resolve("env:FIREBASE_SERVICE_ACCOUNT_FILE");
    expect(path).not.toBe(theirs);
    expect(path.startsWith(box.dir)).toBe(true);
    // What the publisher does with it: the check a service account's file gets, then the read.
    expect(await assertCredentialFileSafe(`file:${path}`)).not.toBe("missing");
    expect(readFileSync(path, "utf8")).toBe(FILE_TEXT);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("opens a box only with the right halves", async () => {
    const [a, b, c] = [await makePair(), await makePair(), await makePair()];
    const inside: BoxInside = { name: "MADEUP", node: "b", from: "a", kind: "value", sealedAt: clock, press: { id: "abcdef0123456789", of: 1 }, replace: false, content: Buffer.from("v") };
    const sealed = await sealBox(inside, a.privateKey, b.publicKey);
    expect(await openBox(sealed, b.privateKey, a.publicKey)).toEqual(inside);
    expect(await openBox(sealed, b.privateKey, c.publicKey)).toBeNull();
    expect(await openBox(sealed, c.privateKey, a.publicKey)).toBeNull();
    expect(await openBox({ ...sealed, box: `${sealed.box.slice(0, -8)}AAAAAAA=` }, b.privateKey, a.publicKey)).toBeNull();
  });
});

describe("the address of notices to the phone (card NT1)", () => {
  const ADDRESS = "https://ntfy.example.invalid/MADEUP-TOPIC-0001";
  const daemon = (notify: Record<string, unknown>) => ({ ...(baseConfig() as unknown as { daemon: object }).daemon, ui_identity: { tailscale_user: HIM }, notify });
  const pair2 = async (miniNotify: Record<string, unknown>, boxNotify: Record<string, unknown>) => {
    const mini = await node("mini", "linuxbox", {}, { daemon: daemon(miniNotify) });
    const box = await node("linuxbox", "mini", {}, { daemon: daemon(boxNotify) });
    return { mini, box, code: await pair(mini, box) };
  };
  const LITERAL = { kind: "ntfy", enabled: true, url: ADDRESS };
  const REFERENCE = { kind: "ntfy", enabled: true, url: "env:NOTIFY_URL" };

  it("is one more item on the Keys page of the machine that has it, ticked for the machine that lacks it, and there where its config asks for it", async () => {
    const { mini, box } = await pair2(LITERAL, REFERENCE);
    const view = await mini.view();
    expect(line(view, NOTIFY_URL)).toMatchObject({ known: true, here: true, need: "needed", there: "lacks", ticked: true });
    // The machine that lacks it lists it as needed, from its reference, and does not have it.
    const names = (await box.view())["names"].find((row: { name: string }) => row.name === NOTIFY_URL);
    expect(names).toMatchObject({ here: false, need: "needed" });
    expect(configNames(box.configStore.current.config).find((row) => row.name === NOTIFY_URL)?.usedBy).toEqual(expect.arrayContaining(["daemon.notify"]));
  });

  it("is sent from the mini's config as it is written there, kept with the held keys, and read by `env:NOTIFY_URL`; it is in no log, event, answer or plain table", async () => {
    const { mini, box, code } = await pair2(LITERAL, REFERENCE);
    const sent = await mini.press("POST", "/peers/linuxbox/send", { code, names: [NOTIFY_URL], replace: false });
    expect(sent.body["results"]).toEqual([{ name: NOTIFY_URL, result: "sent" }]);
    await pass();
    expect(await box.secrets.resolve("env:NOTIFY_URL")).toBe(ADDRESS);
    expect(line(await mini.view(), NOTIFY_URL)).toMatchObject({ there: "has", ticked: false, last: { state: "received" } });
    for (const one of [mini, box]) {
      expect([...one.lines, ...one.events, ...one.answers].join("\n")).not.toContain("MADEUP-TOPIC-0001");
      const plain = new DatabaseSync(join(one.dir, "store.sqlite"), { readOnly: true });
      const tables = (plain.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((row) => row.name);
      for (const table of tables) expect(JSON.stringify(plain.prepare(`select * from "${table}"`).all())).not.toContain("MADEUP-TOPIC-0001");
      plain.close();
    }
  });

  it("makes a notifier on the receiving machine that sends to it, once it holds it, and says nothing of the address", async () => {
    const { mini, box, code } = await pair2(LITERAL, REFERENCE);
    const posted: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => (posted.push(String(input)), new Response("ok"))) as typeof fetch;
    try {
      const warned: string[] = [];
      const notifier = createNotifier(box.configStore.current.config.daemon, { resolve: (ref) => box.secrets.resolve(ref), warn: (message) => warned.push(message) });
      const note = { title: "t", body: "b", url: "http://100.64.0.2:7700/ui" };
      // Before it is held: nothing is sent, nothing throws, one warning (and only one) names the key and not an address.
      await notifier.send(note);
      await notifier.send(note);
      expect(posted).toEqual([]);
      expect(warned).toEqual(["notices to the phone are off here: NOTIFY_URL is not held on this machine (send it from the Keys page of the machine that has it)"]);
      await mini.press("POST", "/peers/linuxbox/send", { code, names: [NOTIFY_URL], replace: false });
      await pass();
      await notifier.send(note);
      expect(posted).toEqual([ADDRESS]);
      expect(warned).toHaveLength(1);
    } finally {
      globalThis.fetch = original;
    }
  });

  describe("one notice that it reaches the phone (card NT2)", () => {
    const withFetch = async (run: (posted: string[]) => Promise<void>, answer: () => Response | Promise<Response> = () => new Response("ok")) => {
      const posted: string[] = [];
      const original = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => (posted.push(String(input)), answer())) as typeof fetch;
      try {
        await run(posted);
      } finally {
        globalThis.fetch = original;
      }
    };
    /** The daemon's wiring on one node: a notice that remembers beside the held keys, started by an arrival or a check. */
    const wire = (box: Node, after: (ms: number, run: () => void) => void = () => {}) => {
      const notice = new AddressNotice({
        node: box.name,
        daemon: () => box.configStore.current.config.daemon,
        notifier: () => createNotifier(box.configStore.current.config.daemon, { resolve: (ref) => box.secrets.resolve(ref) }),
        resolve: (ref) => box.secrets.resolve(ref),
        remembered: () => box.held.noticed(),
        remember: (hash) => box.held.noteNoticed(hash),
        record: (event) => box.events.push(JSON.stringify(event)),
        after,
      });
      box.onReceived = (name) => {
        if (name === NOTIFY_URL) void notice.check(true);
      };
      return notice;
    };
    const notices = (box: Node) => box.events.filter((e) => e.includes("notify.address_notice"));
    const later = () => new Promise((resolve) => setTimeout(resolve, 10));

    it("sends one when the address arrives, none at a restart, and none for the same address sent again; the index keeps a hash, not the address", async () => {
      const { mini, box, code } = await pair2(LITERAL, REFERENCE);
      wire(box);
      await withFetch(async (posted) => {
        await mini.press("POST", "/peers/linuxbox/send", { code, names: [NOTIFY_URL], replace: false });
        await pass();
        await later();
        expect(posted).toEqual([ADDRESS]);
        expect(notices(box)).toHaveLength(1);
        box.restart();
        const again = wire(box);
        await again.check();
        await pass();
        await later();
        await mini.press("POST", "/peers/linuxbox/send", { code, names: [NOTIFY_URL], replace: true });
        await pass();
        await later();
        expect(posted).toHaveLength(1);
        const index = readFileSync(join(box.dir, "node-keys.json"), "utf8");
        expect(index).toMatch(/"noticed": "[0-9a-f]{32}"/);
        expect(index).not.toContain("MADEUP-TOPIC-0001");
      });
      for (const one of [mini, box]) expect([...one.lines, ...one.events, ...one.answers].join("\n")).not.toContain("MADEUP-TOPIC-0001");
    });

    it("sends one at the first start with the address, for a press made before this was live", async () => {
      const { mini, box, code } = await pair2(LITERAL, REFERENCE);
      await withFetch(async (posted) => {
        await mini.press("POST", "/peers/linuxbox/send", { code, names: [NOTIFY_URL], replace: false });
        await pass();
        await later();
        expect(posted).toEqual([]);
        const started = wire(box);
        await started.check();
        expect(posted).toEqual([ADDRESS]);
        await started.check();
        expect(posted).toHaveLength(1);
      });
    });

    it("tries a failed send again after 10 minutes and says one warning without the address", async () => {
      const { mini, box, code } = await pair2(LITERAL, REFERENCE);
      const timers: { ms: number; run: () => void }[] = [];
      wire(box, (ms, run) => timers.push({ ms, run }));
      let failing = true;
      await withFetch(
        async (posted) => {
          await mini.press("POST", "/peers/linuxbox/send", { code, names: [NOTIFY_URL], replace: false });
          await pass();
          await later();
          expect(posted).toHaveLength(1);
          expect(timers.map((t) => t.ms)).toEqual([600_000]);
          expect(notices(box)).toHaveLength(1);
          expect(notices(box)[0]).toContain('"level":"warn"');
          expect(notices(box)[0]).not.toContain("MADEUP-TOPIC-0001");
          failing = false;
          timers.shift()!.run();
          await later();
          expect(posted).toHaveLength(2);
          expect(notices(box)).toHaveLength(2);
          expect(box.held.noticed()).not.toBeNull();
        },
        () => (failing ? new Response("no", { status: 500 }) : new Response("ok")),
      );
    });

    it("is not asked of a node whose config writes its own address", async () => {
      const { mini, box, code } = await pair2(LITERAL, { kind: "ntfy", enabled: true, url: "https://ntfy.example.invalid/MADEUP-OWN" });
      const own = wire(box);
      await withFetch(async (posted) => {
        await mini.press("POST", "/peers/linuxbox/send", { code, names: [NOTIFY_URL], replace: false });
        await pass();
        await later();
        await own.check();
        expect(posted).toEqual([]);
        expect(box.held.noticed()).toBeNull();
      });
    });
  });
});
