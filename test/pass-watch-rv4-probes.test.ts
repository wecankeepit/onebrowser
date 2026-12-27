/**
 * Card RV4 (second reader of JS1): a library pass whose renewal cannot start on the machine that holds it is said in time: one event, a line on the card, one notice when
 * less than twelve hours of the pass are left. Two nodes and the fake Firestore of card R1; the phone, the owner's Chrome and the driver are stand-ins, no run starts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { decodeHold, HOLD_MS } from "../src/holds/document.ts";
import { PassWatch, type PassWatchDeps } from "../src/recipes/pass-watch.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const HOUR = 3_600_000;
const EFFORT = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-sonnet-5-5" }]));
const BASE = Date.parse("2026-12-27T08:00:00.000Z");
/** The pass ends 22:50Z, 5:50 PM in Baltimore: 14 h 50 min after the start. */
const ENDS = Date.parse("2026-12-27T22:50:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const secrets = { library_card: "env:JS1_CARD", library_password: "env:JS1_PASSWORD", wsj_email: "env:JS1_EMAIL", wsj_password: "env:JS1_WSJ" };
const BCPL = { id: "bcpl", class: "subs", cdp_port: 7711, domains: ["bcpl.info", "wsj.com"], refresh: { recipe: "bcpl-wsj", margin: "6h", params: {} }, secrets };
const PGCMLS = { id: "pgcmls", class: "subs", cdp_port: 7712, domains: ["pgcmls.info", "nytimes.com"], refresh: { recipe: "pgcmls-nytimes", margin: "2h" }, secrets: { username: "env:JS1_USER", password: "env:JS1_PASSWORD" } };

let fs: FakeFirestore;
let clock = BASE;
const at = (ms: number) => vi.setSystemTime((clock = ms));

interface Node { registry: Registry; store: Store; holds: Holds; watch: PassWatch; sent: Array<{ title: string; body: string }>; chrome: { open: boolean }; driver: { state: ReturnType<PassWatchDeps["driverState"]> }; phone: { down: boolean } }

function makeNode(name: string, profile: Record<string, any> = BCPL, more: Record<string, unknown> = {}, prefer: Record<string, string> = {}): Node {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles = [doc.profiles[0], profile];
  doc.browse = { devices: ["0b5e0000-0000-4000-8000-00000000b001"], effort: EFFORT };
  doc.holds = { enabled: true, identities: ["anon", profile["id"]], prefer: { [profile["id"]]: "mini" }, peers: ["mini", "linuxbox"] };
  Object.assign(doc, more);
  const config = parseConfig(yaml(doc));
  const store = new Store(":memory:");
  const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Node["sent"] = [];
  const phone = { down: false };
  registry.setNotifier({ name: "ntfy", send: async (n: { title: string; body: string }) => { if (phone.down) throw new Error("no line"); sent.push(n); } } as never);
  const holds = new Holds({ node: name, store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })), state: new RegistryHoldState({ registry }), identities: () => config.holds.identities, prefer: () => prefer, peers: () => config.holds.peers, record: () => {} });
  registry.setHolds(holds);
  const chrome = { open: true };
  const driver: Node["driver"] = { state: { ok: true } };
  const watch = new PassWatch({ registry, chromeRunning: async () => chrome.open, driverState: () => driver.state });
  return { registry, store, holds, watch, sent, chrome, driver, phone };
}

/** The last good run was made `BASE - 6 h`; the next is due `next`. */
const pass = (node: Node, id = "bcpl", next = BASE + 2 * HOUR, ends = ENDS) =>
  node.store.setKeepalive({ profile: id, mode: "recipe", last_at: iso(BASE - 6 * HOUR), last_result: "ok", next_at: iso(next), expires_at: iso(ends) });

async function holding(profile?: Record<string, any>, more?: Record<string, unknown>): Promise<Node> {
  const node = makeNode("mini", profile, more);
  pass(node, profile?.["id"] ?? "bcpl");
  await node.holds.tick();
  return node;
}
async function later(node: Node, ms: number): Promise<void> {
  // Kept held on the way.
  for (let t = clock + HOLD_MS / 3; t < ms; t += HOLD_MS / 3) {
    at(t);
    await node.holds.tick();
  }
  at(ms);
  await node.holds.tick();
  await node.watch.tick();
}
const passedOver = (node: Node, id = "bcpl") => node.store.queryEvents({ profile: id, type: "refresh.passed_over", limit: 20 }).map((e) => e.msg);
const line = (node: Node, id = "bcpl") => node.registry.status().profiles.find((p) => p.id === id)?.renewal_waits;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(BASE);
  fs = new FakeFirestore();
});
afterEach(() => vi.useRealTimers());


// Probes of the second reader. Each says what should hold; a failing one is a finding.
const HOLD_MS_ = HOLD_MS;
void HOLD_MS_;

describe("RV4: notices and lines where the renewal would run", () => {
  it("N1 (the mini's newyorker row of 24 Dec): a failed sign-in whose wall was given up and whose next try is days off says nothing to the card", async () => {
    // keepalive_state: last 2026-12-21 login_required, next_at +5 days, expires_at null; its wall is resolved ('abandoned').
    const node = makeNode("mini", PGCMLS);
    node.store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: iso(BASE - 3 * 24 * HOUR), last_result: "login_required", next_at: iso(BASE + 2 * 24 * HOUR), expires_at: null });
    await node.holds.tick();
    expect(node.holds.usable("pgcmls")).toBe(true);
    await node.watch.tick();
    expect(line(node, "pgcmls")).toBeUndefined();
  });

  it("N2: a try that failed in the last twelve hours, with the next try still to come before the end, is not told to the phone yet", async () => {
    const node = await holding();
    node.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(ENDS - 11 * HOUR), last_result: "error", next_at: iso(ENDS - 5 * HOUR), expires_at: iso(ENDS) });
    await later(node, ENDS - 10.5 * HOUR);
    expect(node.sent).toEqual([]);
  });

  it("N4: a restart in the last hours: the run that was due while the machine was down has had no time yet, so the first looks say nothing", async () => {
    // The watch is new (its first look is five minutes after the start); the renewal was due three hours ago, the machine was down.
    const node = makeNode("mini");
    pass(node, "bcpl", BASE - 3 * HOUR, BASE + 8 * HOUR);
    await node.holds.tick();
    at(BASE + 5 * 60_000);
    await node.holds.tick();
    await node.watch.tick();
    expect(node.sent).toEqual([]);
  });

  it("N5: a profile the owner has switched off (enabled: false) is not renewed, and is not told as a renewal that cannot start", async () => {
    const node = makeNode("mini", { ...BCPL, enabled: false });
    pass(node, "bcpl", BASE - 3 * HOUR, BASE + 8 * HOUR);
    await node.holds.tick();
    at(BASE + HOUR);
    await node.holds.tick();
    await node.watch.tick();
    expect([node.sent, passedOver(node), line(node)]).toEqual([[], [], undefined]);
  });

  it("N3: a try that failed with no next try before the end is told", async () => {
    const node = await holding();
    node.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(ENDS - 11 * HOUR), last_result: "error", next_at: iso(ENDS + HOUR), expires_at: iso(ENDS) });
    await later(node, ENDS - 10.5 * HOUR);
    expect(node.sent).toHaveLength(1);
  });
});

describe("RV4: silence where it should speak", () => {
  it("S1: a pass whose end is not known, behind a first sign-in that never came, is said to the phone in the end", async () => {
    const node = makeNode("linuxbox");
    await node.holds.tick();
    at(BASE + HOLD_MS + 120_000);
    await node.holds.tick();
    at(BASE + 2 * HOLD_MS + 300_000);
    await node.holds.tick();
    expect(node.holds.usable("bcpl")).toBe(true);
    for (const days of [1, 2, 3]) await later(node, BASE + days * 24 * HOUR);
    expect(line(node)?.ends_at).toBeNull();
    expect(node.sent.length).toBeGreaterThan(0);
  });

  it("S2: the notice goes once even where the keepalive row and the hold's document name ends a little apart", async () => {
    const mini = await holding();
    mini.chrome.open = false;
    mini.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 6 * HOUR), last_result: "ok", next_at: iso(BASE + 2 * HOUR), expires_at: iso(ENDS + 1_000) });
    await later(mini, ENDS - 5 * HOUR);
    await mini.holds.tick();
    expect(mini.sent).toHaveLength(1);
    const document = decodeHold(fs.docs.get("users/owner/bridge/v1/holds/bcpl")!.data as never);
    expect(document?.refresh?.toldAt).toBeDefined();
  });
});
