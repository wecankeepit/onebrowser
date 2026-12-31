/**
 * Keys between joined computers (docs/joining-ceremony.md, sections 2 and 5): the real `Joining`, `NodeKeys` and `HeldKeys` of three computers over a made-up Tailscale, with
 * made-up keys, made-up key stores and no paired service at all.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerNodeKeysRoutes } from "../src/api/node-keys.ts";
import type { Question } from "../src/api/press.ts";
import { ConfigStore } from "../src/config/store.ts";
import { BOXES_MAX, Post, VISIT_CHARS } from "../src/joining/post.ts";
import { sealBox } from "../src/node-keys/box.ts";
import { HeldKeys } from "../src/node-keys/held.ts";
import { LostComputers } from "../src/node-keys/lost.ts";
import { NodeKeys } from "../src/node-keys/service.ts";
import { KeyStoreError, MemoryKeyStore } from "../src/payments/key-store.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { offerWords, peerWords, rowWords } from "../src/ui/keys-view.js";
import { baseConfig, yaml } from "./helpers.ts";
import { Net, type Computer } from "./helpers/joining-net.ts";

// Each joining works out its slow hashes for real.
vi.setConfig({ testTimeout: 40_000 });

interface Row { name: string; there: string; here: boolean; ticked: boolean; last: { state: string; why: string | null } | null }
interface Peer { node: string; name: string; state: string; code: string; reached: boolean; letIn: { by: string | null; first: boolean }; names: Row[] }
interface View { ready: boolean; peers: Peer[]; offers: { id: string; label: string; from: string }[]; names: { name: string; received: { from: string } | null }[] }

let root: string;
let net: Net;
/** Every request and answer between them, whole. */
let wire: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "joining-keys-"));
  net = new Net();
  wire = [];
  net.there = (_from, _to, _path, body) => (wire.push(JSON.stringify(body)), body);
  net.backAgain = (_from, _to, _path, answer) => (wire.push(JSON.stringify(answer)), answer);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const now = (): number => 1_800_000_000_000 + net.ms;
const NAMES = ["MADEUP_EMAIL", "MADEUP_PASSWORD"];

class Keyed {
  held!: HeldKeys;
  keys!: NodeKeys;
  secrets!: SecretResolver;
  readonly store = new MemoryKeyStore();
  readonly events: string[] = [];
  readonly heard = new Map<string, { name: string; document: Record<string, unknown> }>();
  arrived = 0;
  readonly at: Computer;
  readonly #config: ConfigStore;
  readonly dir: string;
  constructor(at: Computer, config: ConfigStore, dir: string) {
    this.at = at;
    this.#config = config;
    this.dir = dir;
  }
  boot(): void {
    this.held = new HeldKeys({ keys: this.store, file: join(this.dir, "node-keys.json"), filesDir: join(this.dir, "files"), gogClient: () => join(this.dir, "gog.json"), now });
    this.secrets = new SecretResolver({ envFile: join(this.dir, "env"), held: this.held });
    this.keys = new NodeKeys({
      config: () => this.#config.current.config,
      held: this.held,
      known: () => this.at.joining.keyIsKnown,
      secrets: this.secrets,
      gogClient: () => join(this.dir, "gog.json"),
      session: () => null,
      record: ({ msg }) => void this.events.push(msg),
      arrived: () => void this.arrived++,
      joined: new Proxy({} as Computer["joining"]["keys"], { get: (_t, name) => this.at.joining.keys[name as "self"] }),
      heard: (node, name, document) => void this.heard.set(node, { name, document }),
      now,
    });
  }
  async view(): Promise<View> {
    return (await this.keys.view()) as unknown as View;
  }
  async peer(name: string): Promise<Peer> {
    return (await this.view()).peers.find((one) => one.name === name)!;
  }
  async row(to: string, name: string): Promise<Row> {
    return (await this.peer(to)).names.find((row) => row.name === name)!;
  }
  async send(to: string, names = NAMES, replace = false): Promise<string[]> {
    const { node, code } = await this.peer(to);
    return (await this.keys.send(node, { code, names, replace })).map(({ result }) => result);
  }
}

async function computer(name: string, env: Record<string, string> = {}): Promise<Keyed> {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "env"), Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"), { mode: 0o600 });
  const doc = baseConfig() as unknown as Record<string, unknown>;
  doc["node"] = name.toLowerCase();
  doc["node_keys"] = { names: NAMES };
  writeFileSync(join(dir, "profiles.yaml"), yaml(doc as never));
  const config = new ConfigStore(join(dir, "profiles.yaml"));
  await config.load();
  const at = await net.add(name);
  const made = new Keyed(at, config, dir);
  made.boot();
  await made.held.ensurePair();
  const half = made.held.half()!;
  at.pair = { ...half, privateKey: (await made.held.privateHalf())! };
  return made;
}
const all: Keyed[] = [];
async function three(): Promise<{ mini: Keyed; lap: Keyed; study: Keyed }> {
  const [mini, lap, study] = [await computer("Mini"), await computer("Laptop", { MADEUP_EMAIL: "madeup@example.test", MADEUP_PASSWORD: "MADEUP-one" }), await computer("Study")];
  all.splice(0, all.length, mini, lap, study);
  await lap.at.joins(mini.at);
  await study.at.joins(mini.at);
  // Laptop hears of Study at its next look at the list.
  await net.pass(80);
  // Each says which names it has at one look, and hears of the others at the next.
  await pass();
  await pass();
  return { mini, lap, study };
}
/** A good minute, and each looks. */
async function pass(ms = 61_000): Promise<void> {
  net.ms += ms;
  for (const one of all) if (one.at.on) await one.keys.tick();
}

describe("keys between joined computers", () => {
  it("go from one that isn't the keeper to another, without comparing, sealed for that one alone", async () => {
    const { mini, lap, study } = await three();
    const before = await lap.peer("Study");
    expect(before).toMatchObject({ state: "joined", letIn: { by: "Mini", first: true } });
    expect(await lap.peer("Mini")).toMatchObject({ state: "joined", letIn: { by: null } });
    // Both screens would show the same characters.
    expect((await study.peer("Laptop")).code).toBe(before.code);
    expect(await lap.row("Study", "MADEUP_EMAIL")).toMatchObject({ here: true, there: "lacks", ticked: true, last: null });
    wire = [];
    expect(await lap.send("Study")).toEqual(["sent", "sent"]);
    expect((await lap.row("Study", "MADEUP_EMAIL")).last?.state).toBe("waiting");
    await pass();
    await pass();
    expect(await study.secrets.resolve("env:MADEUP_EMAIL")).toBe("madeup@example.test");
    expect(await study.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-one");
    expect(study.arrived).toBe(1);
    expect((await study.view()).names.find(({ name }) => name === "MADEUP_EMAIL")?.received?.from).toBe("Laptop");
    expect((await lap.row("Study", "MADEUP_EMAIL"))).toMatchObject({ there: "has", last: { state: "received" } });
    expect((await lap.peer("Study")).letIn.first).toBe(false);
    // The keeper passed it on and has neither key; no value is in a request, an event, a file or a page.
    expect(await mini.secrets.presence(NAMES)).toEqual({ MADEUP_EMAIL: false, MADEUP_PASSWORD: false });
    const said = [...wire, ...all.flatMap((one) => [...one.events, readFileSync(join(one.dir, "node-keys.json"), "utf8"), one.at.disk!]), JSON.stringify([await lap.view(), await study.view(), await mini.view()])].join("\n");
    for (const value of ["madeup@example.test", "MADEUP-one", Buffer.from("MADEUP-one").toString("base64")]) expect(said).not.toContain(value);
  });

  it("go to the keeper and from it", async () => {
    const { mini, lap, study } = await three();
    expect(await lap.send("Mini")).toEqual(["sent", "sent"]);
    await pass();
    expect(await mini.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-one");
    expect(await mini.send("Study", ["MADEUP_PASSWORD"])).toEqual(["sent"]);
    await pass();
    expect(await study.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-one");
  });

  it("wait an hour for one that is off, and say when it is over", async () => {
    const { lap, study } = await three();
    study.at.on = false;
    await lap.send("Study", ["MADEUP_EMAIL"]);
    await pass(30 * 60_000);
    study.at.on = true;
    await pass();
    expect(await study.secrets.resolve("env:MADEUP_EMAIL")).toBe("madeup@example.test");
    study.at.on = false;
    await lap.send("Study", ["MADEUP_PASSWORD"]);
    await pass(66 * 60_000);
    expect((await lap.row("Study", "MADEUP_PASSWORD")).last?.state).toBe("expired");
    study.at.on = true;
    await pass();
    await pass();
    expect(await study.secrets.presence(["MADEUP_PASSWORD"])).toEqual({ MADEUP_PASSWORD: false });
  });

  it("are not sent while the keeper is off, and the page says so", async () => {
    const { mini, lap } = await three();
    mini.at.on = false;
    await pass();
    expect(await lap.send("Study", ["MADEUP_EMAIL"])).toEqual(["failed"]);
    const peer = await lap.peer("Study");
    expect(peer.reached).toBe(false);
    expect(peerWords("laptop", { ...peer, node: peer.name } as never).state).toContain("didn't answer");
    mini.at.on = true;
    await pass();
    expect(await lap.send("Study", ["MADEUP_EMAIL"])).toEqual(["sent"]);
  });

  it("are lost where the keeper starts anew meanwhile, and nothing arrives half", async () => {
    const { mini, lap, study } = await three();
    study.at.on = false;
    await lap.send("Study", ["MADEUP_EMAIL"]);
    mini.at.boot();
    study.at.on = true;
    await pass();
    await pass();
    expect(await study.secrets.presence(["MADEUP_EMAIL"])).toEqual({ MADEUP_EMAIL: false });
    expect(await lap.send("Study", ["MADEUP_EMAIL"])).toEqual(["sent"]);
    await pass();
    expect(await study.secrets.presence(["MADEUP_EMAIL"])).toEqual({ MADEUP_EMAIL: true });
  });
});

describe("another key for a name that is there", () => {
  async function offered(): Promise<{ mini: Keyed; lap: Keyed; study: Keyed }> {
    const made = await three();
    await made.lap.send("Study");
    await pass();
    writeFileSync(join(made.lap.dir, "env"), "MADEUP_PASSWORD=MADEUP-two\n", { mode: 0o600 });
    made.lap.boot();
    return made;
  }
  it("is refused without the tick, and with it waits for a press there", async () => {
    const { lap, study } = await offered();
    await lap.send("Study", ["MADEUP_PASSWORD"]);
    await pass();
    await pass();
    expect((await lap.row("Study", "MADEUP_PASSWORD")).last).toMatchObject({ state: "refused" });
    await lap.send("Study", ["MADEUP_PASSWORD"], true);
    await pass();
    await pass();
    expect(await study.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-one");
    const { offers } = await study.view();
    expect(offers).toMatchObject([{ label: "MADEUP_PASSWORD", from: "Laptop" }]);
    expect(offerWords(offers[0]!)).toBe("Laptop sends another key for MADEUP_PASSWORD. Take it in place of yours?");
    await pass();
    const row = await lap.row("Study", "MADEUP_PASSWORD");
    expect(row.last?.state).toBe("asks");
    expect(rowWords("Study", row as never).text).toContain("Keys page");
    // A start anew there asks again.
    study.boot();
    await pass();
    const again = (await study.view()).offers;
    expect(again).toHaveLength(1);
    expect(await study.keys.answerOffer(again[0]!.id, true)).toEqual({ taken: true });
    expect(await study.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-two");
    await pass();
    await pass();
    expect((await lap.row("Study", "MADEUP_PASSWORD")).last?.state).toBe("received");
    expect((await study.view()).offers).toEqual([]);
  });

  it("is kept out by \"Keep mine\", and the sender hears so", async () => {
    const { lap, study } = await offered();
    await lap.send("Study", ["MADEUP_PASSWORD"], true);
    await pass();
    const [offer] = (await study.view()).offers;
    expect(await study.keys.answerOffer(offer!.id, false)).toEqual({ taken: false });
    await expect(study.keys.answerOffer(offer!.id, true)).rejects.toMatchObject({ status: 404 });
    await pass();
    await pass();
    expect(await study.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-one");
    expect((await lap.row("Study", "MADEUP_PASSWORD")).last).toMatchObject({ state: "refused", why: expect.stringContaining("keep") });
  });

  it("isn't taken any more once its sender was taken away, and the same key again asks nothing", async () => {
    const { mini, lap, study } = await offered();
    await lap.send("Study", ["MADEUP_EMAIL"], true).catch(() => undefined);
    await lap.send("Study", ["MADEUP_PASSWORD"], true);
    await pass();
    const { offers } = await study.view();
    expect(offers).toHaveLength(1);
    const id = (mini.at.joining.view()["computers"] as { id: string; name: string }[]).find(({ name }) => name === "Laptop")!.id;
    mini.at.joining.takeAway(id);
    await net.pass(80);
    await expect(study.keys.answerOffer(offers[0]!.id, true)).rejects.toMatchObject({ status: expect.any(Number) });
    expect(await study.secrets.resolve("env:MADEUP_PASSWORD")).toBe("MADEUP-one");
  });

  it("goes on waiting while the key store is locked", async () => {
    const { lap, study } = await offered();
    await lap.send("Study", ["MADEUP_PASSWORD"], true);
    await pass();
    const [offer] = (await study.view()).offers;
    study.store.failWith = new KeyStoreError("locked", "the keyring is locked");
    await expect(study.keys.answerOffer(offer!.id, true)).rejects.toMatchObject({ code: "locked" });
    study.store.failWith = null;
    expect(await study.keys.answerOffer(offer!.id, true)).toEqual({ taken: true });
  });
});

describe("whom a key may go to", () => {
  it("is nobody who was taken away, from their next visit on", async () => {
    const { mini, lap, study } = await three();
    const { node, code } = await lap.peer("Study");
    const id = (mini.at.joining.view()["computers"] as { id: string; name: string }[]).find(({ name }) => name === "Study")!.id;
    mini.at.joining.takeAway(id);
    await net.pass(80);
    await expect(lap.keys.send(node, { code, names: ["MADEUP_EMAIL"], replace: false })).rejects.toMatchObject({ status: 404 });
    await pass();
    expect((await study.view()).peers).toEqual([]);
  });

  it("is not another computer under a name that had a key, until its characters were compared", async () => {
    const { mini, lap, study } = await three();
    const id = (mini.at.joining.view()["computers"] as { id: string; name: string }[]).find(({ name }) => name === "Study")!.id;
    mini.at.joining.takeAway(id);
    await net.pass(80);
    // Another computer, by the same name.
    study.at.disk = null;
    study.at.kept = null;
    rmSync(join(study.dir, "node-keys.json"));
    study.boot();
    await study.held.ensurePair();
    study.at.pair = { ...study.held.half()!, privateKey: (await study.held.privateHalf())! };
    study.at.boot();
    await study.at.joins(mini.at);
    await net.pass(80);
    await pass();
    const peer = await lap.peer("Study");
    expect(peer.state).toBe("another");
    expect(peerWords("laptop", { ...peer, node: peer.name } as never)).toMatchObject({ kind: "bad", showCode: true });
    await expect(lap.send("Study", ["MADEUP_EMAIL"])).rejects.toMatchObject({ code: "another" });
    // The keeper's person typed its code, so there nothing is asked.
    expect((await mini.peer("Study")).state).toBe("joined");
    // After a start too.
    lap.at.boot();
    await net.pass(2);
    expect((await lap.peer("Study")).state).toBe("another");
    await expect(lap.keys.confirm(peer.node, "0000-0000-0000-0000")).rejects.toMatchObject({ code: "code_changed" });
    expect((await study.peer("Laptop")).code).toBe(peer.code);
    await lap.keys.confirm(peer.node, peer.code);
    expect((await lap.peer("Study")).state).toBe("joined");
    expect(await lap.send("Study", ["MADEUP_EMAIL"])).toEqual(["sent"]);
  });

  it("is refused with a code that isn't the page's, and to nobody by a name", async () => {
    const { lap } = await three();
    const { node } = await lap.peer("Study");
    await expect(lap.keys.send(node, { code: "0000-0000-0000-0000", names: ["MADEUP_EMAIL"], replace: false })).rejects.toMatchObject({ code: "code_changed" });
    await expect(lap.keys.send("Study", { code: "", names: ["MADEUP_EMAIL"], replace: false })).rejects.toMatchObject({ status: 404 });
    await expect(lap.keys.unconfirm(node)).rejects.toMatchObject({ code: "joined" });
  });
});

describe("a joined computer that means ill", () => {
  it("can't bring a box in another's name, read another's, or fill in what the list doesn't hold", async () => {
    const { mini, lap, study } = await three();
    const ids = Object.fromEntries((await mini.view()).peers.map(({ name, node }) => [name, node]));
    // Sealed by Study, said to be from Laptop inside: it opens under no key but Study's, and then its inside doesn't agree.
    const forged = await sealBox({ name: "MADEUP_EMAIL", node: mini.at.joining.keys.self()!, from: ids["Laptop"]!, kind: "value", sealedAt: now(), press: { id: "aaaaaaaa", of: 1 }, replace: false, content: Buffer.from("evil") }, study.at.pair.privateKey, mini.at.pair.publicKey);
    expect(await study.at.joining.keys.put([{ to: mini.at.joining.keys.self()!, name: "MADEUP_EMAIL", ...forged }, { to: "k00000000000000000000", name: "MADEUP_EMAIL", ...forged }, { to: study.at.joining.keys.self()!, name: "MADEUP_EMAIL", ...forged }])).toEqual([true, false, false]);
    await pass();
    expect(await mini.secrets.presence(["MADEUP_EMAIL"])).toEqual({ MADEUP_EMAIL: false });
    expect(mini.events.join()).toContain("MADEUP_EMAIL from Study was not taken: mismatch");
    // A look brings its own boxes and nobody else's.
    await lap.send("Mini", ["MADEUP_EMAIL"]);
    expect((await study.at.joining.keys.look({ says: {}, done: [], have: [], all: true })).boxes).toEqual([]);
  });

  it("gets nothing passed on by an older copy of the list until its owner has looked it through", async () => {
    const { mini, lap } = await three();
    const old = mini.at.disk!;
    const id = (mini.at.joining.view()["computers"] as { id: string; name: string }[]).find(({ name }) => name === "Study")!.id;
    mini.at.joining.takeAway(id);
    await net.pass(80);
    mini.at.disk = old;
    mini.at.boot();
    await lap.at.joining.keys.look({ says: {}, done: [], have: [], all: false }).catch(() => undefined);
    expect(mini.at.joining.view()["old"]).toBe(true);
    expect(await lap.send("Mini", ["MADEUP_EMAIL"])).toEqual(["failed"]);
    mini.at.joining.lookedThrough();
    expect(await lap.send("Mini", ["MADEUP_EMAIL"])).toEqual(["sent"]);
  });

  it("fills up no more than the figure, and what is large comes in several looks", () => {
    let ms = 0;
    const post = new Post(() => ms, () => 5);
    const box = (name: string, size = 100) => ({ to: "b", name, nonce: "AAAA", box: "A".repeat(size) });
    for (let i = 0; i < BOXES_MAX; i++) expect(post.put("a", box(`N${i}`))).toBe(true);
    expect(post.put("c", box("ONE_MORE"))).toBe(false);
    // Newer under the same name from the same computer: in its place.
    expect(post.put("a", box("N3"))).toBe(true);
    expect(post.waiting("b", []).boxes).toHaveLength(BOXES_MAX);
    ms += 60 * 60_000;
    post.only(new Set(["a", "b", "c"]));
    expect(post.waiting("b", []).boxes).toEqual([]);
    for (const name of ["X", "Y", "Z"]) post.put("a", box(name, 30_000));
    const first = post.waiting("b", []);
    expect(first.boxes.reduce((sum, one) => sum + one.box.length, 0)).toBeLessThanOrEqual(VISIT_CHARS);
    expect(first.more).toBe(true);
    post.empty("b", first.boxes.map(({ id }) => id));
    expect(post.waiting("b", []).boxes.map(({ name }) => name)).toEqual(["Y"]);
    post.only(new Set(["b", "c"]));
    expect(post.waiting("b", []).boxes).toEqual([]);
  });
});

describe("the window's words, and the day a computer is lost", () => {
  it("names who let a new one in, says a key would be asked about there, and takes no key without a press", async () => {
    const { lap, study } = await three();
    const asked: string[] = [];
    let yes = true;
    const app = Fastify();
    const press = async (_request: unknown, question: Question | (() => Promise<Question>) | null) => {
      if (question) asked.push((typeof question === "function" ? await question() : question).text);
      return yes ? ({ ok: true, by: "here" } as const) : ({ ok: false, why: "declined" } as const);
    };
    registerNodeKeysRoutes(app, lap.keys, { may: async () => ({ ok: true, by: "here" }), press });
    const { node, code } = await lap.peer("Study");
    yes = false;
    const send = () => app.inject({ method: "POST", url: `/api/node-keys/peers/${node}/send`, payload: { code, names: ["MADEUP_EMAIL"], replace: true } });
    expect((await send()).statusCode).toBe(403);
    expect(asked[0]).toMatch(/^Send 1 key to Study\? MADEUP_EMAIL\. New: let in by Mini on \w+ \d+\. Nothing has been sent to it from here yet\. Where Study already has another, it asks there first\.$/);
    await pass();
    expect(await study.secrets.presence(["MADEUP_EMAIL"])).toEqual({ MADEUP_EMAIL: false });
    yes = true;
    expect((await send()).json()).toEqual({ results: [{ name: "MADEUP_EMAIL", result: "sent" }] });
    expect((await app.inject({ method: "POST", url: "/api/node-keys/offers/000000000000000000000000", payload: { take: true } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/node-keys/offers/x", payload: {} })).statusCode).toBe(400);
    await pass();
    await send();
    expect(asked.at(-1)).not.toContain("New:");
    await app.close();
  });

  it("keeps what each had, under its name", async () => {
    const { lap, study } = await three();
    await lap.send("Study");
    await pass();
    await lap.view();
    const heard = [...study.heard, ...lap.heard].map(([, { name }]) => name);
    expect(heard).toEqual(expect.arrayContaining(["Study", "Laptop", "Mini"]));
    const lost = new LostComputers({ file: join(root, "lost.json"), self: () => "laptop", peers: () => lap.keys.everyPeer(), heartbeat: async (node) => lap.keys.saidBy(node), names: () => [], accounts: () => [], now });
    for (const [node, { name, document }] of lap.heard) lost.saw(node, document, name);
    await pass();
    await lap.view();
    const { computers } = await lost.view();
    expect(computers.find(({ name }) => name === "Study")?.keys.map(({ name }) => name)).toEqual(expect.arrayContaining(NAMES));
  });
});
