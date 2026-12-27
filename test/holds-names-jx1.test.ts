/**
 * Card JX1: a job or identity this node governs that a living peer's config does not name (or the reverse) makes one warning, `holds.names_differ`,
 * with the names; each node says what it governs in its heartbeat (names only). Nothing is blocked. The same problems the installer refuses are said
 * once at the daemon's start (`holds.node_check`). Two nodes over the fake Firestore of card R1; no Chrome runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);

interface Node {
  name: string;
  registry: Registry;
  holds: Holds;
  names: string[];
}

let fs: FakeFirestore;

function makeNode(name: string, names: string[], peers: unknown = ["mini", "linuxbox"]): Node {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.holds = { enabled: true, identities: names, prefer: Object.fromEntries(names.map((id) => [id, "mini"])), peers };
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state: new RegistryHoldState({ registry }),
    identities: () => config.holds.identities,
    prefer: () => config.holds.prefer,
    peers: () => config.holds.peers,
    record: (event) => registry.record(event),
  });
  registry.setHolds(holds);
  return { name, registry, holds, names };
}

const publish = (node: Node, extra: Record<string, unknown> = {}) => fs.setHeartbeat("owner", node.name, { lastSeen: new Date(), ...node.holds.heartbeatFields(), ...extra });
const said = (node: Node) => node.registry.status().events.filter((event) => event.type === "holds.names_differ");

let clock = 0;
/** Both nodes beat and tick every 15 s for `ms`. */
async function run(nodes: Node[], ms: number, extra: (node: Node) => Record<string, unknown> = () => ({})) {
  for (const end = clock + ms; clock < end; ) {
    clock += 15_000;
    at(clock);
    for (const node of nodes) {
      publish(node, extra(node));
      await node.holds.tick();
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  clock = 0;
  fs = new FakeFirestore();
});
afterEach(() => vi.useRealTimers());

const SAME = ["anon", "job-front-page"];

describe("each node says what it governs, names only", () => {
  it("the heartbeat lists the names, sorted", () => {
    const n = makeNode("mini", ["job-front-page", "anon"]);
    expect(n.holds.heartbeatFields()["governs"]).toEqual(["anon", "job-front-page"]);
  });
});

describe("a name one node governs and a living peer does not", () => {
  it("the same lists say nothing", async () => {
    const [mini, linuxbox] = [makeNode("mini", SAME), makeNode("linuxbox", SAME)];
    await run([mini, linuxbox], 5 * 60_000);
    expect(said(mini)).toEqual([]);
    expect(said(linuxbox)).toEqual([]);
  });

  it("is said once by each node, with the names, however long it lasts", async () => {
    const [mini, linuxbox] = [makeNode("mini", [...SAME, "job-bmoretgif"]), makeNode("linuxbox", SAME)];
    await run([mini, linuxbox], 10 * 60_000);
    expect(said(mini).map((e) => [e.level, e.msg])).toEqual([["warn", expect.stringContaining("mini governs job-bmoretgif that linuxbox's config does not name")]]);
    expect(said(linuxbox).map((e) => e.msg)).toEqual([expect.stringContaining("linuxbox governs nothing that mini's config does not name; mini governs job-bmoretgif that this node's does not")]);
  });

  it("is said again when the difference changes, and again after it was mended and came back", async () => {
    const [mini, linuxbox] = [makeNode("mini", [...SAME, "job-bmoretgif"]), makeNode("linuxbox", SAME)];
    await run([mini, linuxbox], 3 * 60_000);
    expect(said(mini)).toHaveLength(1);
    // linuxbox's config is mended (a new node object with the same name): no difference, nothing said
    const mended = makeNode("linuxbox", [...SAME, "job-bmoretgif"]);
    await run([mini, mended], 3 * 60_000);
    expect(said(mini)).toHaveLength(1);
    const again = makeNode("linuxbox", SAME);
    await run([mini, again], 3 * 60_000);
    expect(said(mini)).toHaveLength(2);
    const other = makeNode("linuxbox", [...SAME, "job-feeds"]);
    await run([mini, other], 3 * 60_000);
    expect(said(mini)).toHaveLength(3);
    expect(said(mini).filter((e) => e.msg.includes("job-feeds"))).toHaveLength(1);
  });

  it("nothing is said of a peer that is not beating, or an older build that does not list its names", async () => {
    const mini = makeNode("mini", [...SAME, "job-bmoretgif"]);
    fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(BASE - 10 * 60_000), governs: SAME });
    await run([mini], 3 * 60_000, () => ({}));
    // (the heartbeat above was written before the run's clock moved: it is old by the time mini looks)
    expect(said(mini)).toEqual([]);
    const old = makeNode("mini", [...SAME, "job-bmoretgif"]);
    for (let i = 0; i < 12; i++) {
      clock += 15_000;
      at(clock);
      fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), standbyUse: {} });
      publish(old);
      await old.holds.tick();
    }
    expect(said(old)).toEqual([]);
  });

  it("only the names the map form of `holds.peers` shares with that peer count", async () => {
    const peers = { linuxbox: ["anon"] };
    const mini = makeNode("mini", ["anon", "job-bmoretgif"], peers);
    const linuxbox = makeNode("linuxbox", SAME, { mini: ["anon"] });
    await run([mini, linuxbox], 5 * 60_000);
    expect(said(mini)).toEqual([]);
    expect(said(linuxbox)).toEqual([]);
  });

  it("but one that both govern and the map leaves out is said, by each: both take it for their own alone (card lw-third-computer)", async () => {
    const [mini, linuxbox] = [makeNode("mini", SAME, { linuxbox: ["anon"] }), makeNode("linuxbox", SAME, { mini: ["anon"] })];
    await run([mini, linuxbox], 10 * 60_000);
    for (const [node, peer] of [[mini, "linuxbox"], [linuxbox, "mini"]] as const) {
      expect(said(node).map((e) => [e.level, e.msg])).toEqual([["warn", expect.stringMatching(new RegExp(`^job-front-page: ${peer} may use it as well`))]]);
    }
  });

  it("blocks nothing: the hold is taken and held as before", async () => {
    const [mini, linuxbox] = [makeNode("mini", [...SAME, "job-bmoretgif"]), makeNode("linuxbox", SAME)];
    await run([mini, linuxbox], 3 * 60_000);
    expect(said(mini)).toHaveLength(1);
    expect(mini.holds.held("anon")).toBe(true);
    expect(mini.holds.held("job-bmoretgif")).toBe(true);
    expect(linuxbox.holds.held("anon")).toBe(false);
  });

  it("is looked at once a minute per peer, not at every tick", async () => {
    const mini = makeNode("mini", [...SAME, "job-bmoretgif"]);
    const reads: string[] = [];
    const client = fs.client("mini");
    const spy = new Holds({
      node: "mini",
      store: new HoldsStore(() => ({ store: { ...client, get: async (p: string) => (reads.push(p), client.get(p)) } as never, owner: "owner" })),
      state: new RegistryHoldState({ registry: mini.registry }),
      identities: () => mini.names,
      prefer: () => ({}),
      peers: () => ["mini", "linuxbox"],
      record: () => {},
    });
    fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), governs: SAME });
    for (let i = 0; i < 12; i++) {
      clock += 5_000;
      at(clock);
      fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), governs: SAME });
      await spy.tick();
    }
    expect(reads.filter((p) => p.includes("status/heartbeat") && p.includes("linuxbox")).length).toBeLessThanOrEqual(4);
  });
});

describe("what the installer refuses, said at the start (`holds.node_check`)", () => {
  const linux = (more: (d: any) => void) => {
    const doc: any = baseConfig();
    doc.node = "linuxbox";
    doc.holds = { enabled: true, identities: ["anon"], prefer: { anon: "mini" }, peers: ["mini"] };
    more(doc);
    return parseConfig(yaml(doc));
  };

  it("a node that is not the mini with a singleton section it does not govern has a problem each, the same ones the installer gives", () => {
    const config = linux((d) => (d.front_page = { enabled: false, hour: 5, api_key: "env:GEMINI_API_KEY", sources: [{ id: "a", label: "A", profile: "anon", url: "https://example.org/" }] }));
    const running = nodeCheck(config, { running: true });
    expect(running.refusals.length).toBeGreaterThan(0);
    expect(running.refusals).toEqual(nodeCheck(config).refusals);
  });

  it("`take_requests: true` is the install's posture, not a problem of a running node", () => {
    const config = linux((d) => (d.seats = { bridge: { project_id: "p", api_key: "AIzaXXXX-not-a-real-key-0123456789", storage_bucket: "x.appspot.com", take_requests: true } }));
    expect(nodeCheck(config).refusals.some((r) => r.includes("take_requests"))).toBe(true);
    expect(nodeCheck(config, { running: true }).refusals.some((r) => r.includes("take_requests"))).toBe(false);
  });
});

describe("card TH1b: what a peer last said it governs is kept in memory for the owner's look at this machine", () => {
  it("is none until a list has been read, is the beating peer's list after, and stays when the peer falls silent", async () => {
    const [mini, linuxbox] = [makeNode("mini", [...SAME, "job-bmoretgif"]), makeNode("linuxbox", SAME)];
    expect(linuxbox.holds.peerGoverns()).toEqual([{ node: "mini", names: null, at: null }]);
    await run([mini, linuxbox], 3 * 60_000);
    const theirs = ["anon", "job-bmoretgif", "job-front-page"];
    expect(linuxbox.holds.peerGoverns()).toEqual([{ node: "mini", names: theirs, at: expect.any(Number) }]);
    expect(mini.holds.peerGoverns()).toEqual([{ node: "linuxbox", names: SAME, at: expect.any(Number) }]);
    // The mini goes quiet (its last beat still counts for a short while): its last list is still there, and is not newer.
    await run([linuxbox], 5 * 60_000);
    const said = linuxbox.holds.peerGoverns()[0]!.at;
    await run([linuxbox], 10 * 60_000);
    expect(linuxbox.holds.peerGoverns()).toEqual([{ node: "mini", names: theirs, at: said }]);
  });
});
