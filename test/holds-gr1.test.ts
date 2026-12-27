/**
 * Card GR1: what a restarting node knows of its holds. `Holds.decided(identity)` is false from a start until the identity's document has been read
 * (and any take of its own has landed), so the seat catalogs can say nothing instead of "not drivable" for a hold the node is about to take back
 * (23 December 2026: three web catalogs said false for 36 s, and bloomwinnow refused three seats for 53 s). It is true at once where nothing could
 * hold the identity but this node, and where the document has said who holds it, this node or another. Two nodes, the fake Firestore with
 * bloomwinnow's rule; only the `Date` is faked.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines, setGoogleSearchProfile } from "../src/engines/index.ts";
import { Holds } from "../src/holds/manager.ts";
import type { HoldsPeers } from "../src/holds/peers.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
pino({ level: "silent" });
const BASE = new Date(2026, 11, 23, 20, 55, 0).getTime();
const HOLD_PATH = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
// A plain identity: a web seat is taken only by a node signed in to its site (card P1c), which these tests do not set up; `decided` does not depend on it.
const SEAT = "anon";
const IDENTITIES = [SEAT];
const at = (ms: number) => vi.setSystemTime(BASE + ms);

function makeNode(name: string, fs: FakeFirestore, peers: HoldsPeers | null) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.holds = { enabled: true, identities: IDENTITIES, peers: peers ?? [] };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const events: Array<{ type: string; msg: string }> = [];
  const state = new RegistryHoldState({ registry, video: () => ({ seedLastStart: () => {} }), busy: () => false });
  const store = new HoldsStore(() => ({ store: fs.client(name), owner: "owner" }));
  const holds = new Holds({
    node: name,
    store,
    state,
    identities: () => IDENTITIES,
    prefer: () => ({}),
    peers: () => peers ?? [],
    ready: () => true,
    record: (event) => events.push(event),
  });
  registry.setHolds(holds);
  return { name, holds, events };
}

let fs: FakeFirestore;
beforeAll(() => {
  setGoogleSearchProfile("gsearch");
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("decided: whether a seat's hold is known, for a catalog's `drivable` (card GR1)", () => {
  it("is false in a new process until the identity's first tick has read it; true as the hold is taken again inside the restart's 30 s, with no wait", async () => {
    const first = makeNode("mini", fs, ["linuxbox"]);
    await first.holds.tick();
    at(10_000);
    await first.holds.releaseAll({ restart: true });
    // The restarted daemon, 8 s on: a new process that has read nothing.
    at(18_000);
    const back = makeNode("mini", fs, ["linuxbox"]);
    for (const identity of IDENTITIES) {
      expect(back.holds.decided(identity)).toBe(false);
      expect(back.holds.usable(identity)).toBe(false);
    }
    await back.holds.tick();
    for (const identity of IDENTITIES) {
      expect(back.holds.decided(identity)).toBe(true);
      expect(back.holds.usable(identity)).toBe(true);
    }
  });

  it("is true, and usable false, where the document names the other node (it took over in the restart): the answer is false, and known", async () => {
    const mini = makeNode("mini", fs, ["linuxbox"]);
    const linuxbox = makeNode("linuxbox", fs, ["mini"]);
    await mini.holds.tick();
    at(10_000);
    await mini.holds.releaseAll();
    at(20_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(SEAT)).toBe(true);
    at(30_000);
    const back = makeNode("mini", fs, ["linuxbox"]);
    expect(back.holds.decided(SEAT)).toBe(false);
    await back.holds.tick();
    expect(back.holds.decided(SEAT)).toBe(true);
    expect(back.holds.usable(SEAT)).toBe(false);
    expect(fs.docs.get(HOLD_PATH(SEAT))!.data["holder"]).toBe("linuxbox");
  });

  it("stays false while the document cannot be read (Firestore unreachable), and becomes true at the first read after", async () => {
    const node = makeNode("mini", fs, ["linuxbox"]);
    fs.down.add("mini");
    await node.holds.tick();
    at(5_000);
    await node.holds.tick();
    for (const identity of IDENTITIES) expect(node.holds.decided(identity)).toBe(false);
    fs.down.delete("mini");
    at(10_000);
    await node.holds.tick();
    for (const identity of IDENTITIES) expect(node.holds.decided(identity)).toBe(true);
  });

  it("is true at once where nothing could hold the identity but this node (no peers: it goes on as before holds), and for an identity it does not govern", async () => {
    const alone = makeNode("mini", fs, null);
    for (const identity of IDENTITIES) expect(alone.holds.decided(identity)).toBe(true);
    const node = makeNode("mini", fs, ["linuxbox"]);
    expect(node.holds.decided("not-governed")).toBe(true);
    expect(node.holds.decided(SEAT)).toBe(false);
  });
});
