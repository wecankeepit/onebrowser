/**
 * Card WL3 (24 December 2026, contract multi-node §11.6b): a page that came through on one machine ends that machine's copy of a wall, and nothing of the node that met it.
 * The wall ends there by its own ladder, by the owner's look, or by its day. Reusing WL1's harness.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { setGoogleSearchProfile, loadEngines } from "../src/engines/index.ts";
import { CLOCK_MARGIN_MS, HOLD_MS } from "../src/holds/document.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { wallGateAfterPacing } from "../src/challenge/recipe-wall.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
pino({ level: "silent" });
const BASE = new Date(2026, 11, 23, 15, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const beat = (fs: FakeFirestore, node: string, ms: number, extra: Record<string, unknown> = {}) =>
  fs.setHeartbeat("owner", node, { lastSeen: new Date(BASE + ms).toISOString(), standbyPauses: {}, ...extra });
const WALL = "https://www.google.com/sorry/index";

function makeNode(name: string, fs: FakeFirestore, nodes: string[] = ["mini", "linuxbox"]) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
  doc.defaults.google_search_profile = "gsearch";
  const peers = nodes.filter((n) => n !== name);
  doc.holds = { enabled: true, identities: ["gsearch"], peers };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry, busy: () => false });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => ["gsearch"],
    prefer: () => ({}),
    peers: () => peers,
    ready: () => true,
    record: () => undefined,
    log: () => undefined,
  });
  registry.setHolds(holds);
  return { name, registry, holds, state, store: registry.store };
}
type Node = ReturnType<typeof makeNode>;

let fs: FakeFirestore;
beforeAll(() => setGoogleSearchProfile("gsearch"));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
});
afterEach(() => {
  vi.useRealTimers();
  setGoogleSearchProfile("gsearch");
});

/** The mini meets a check, linuxbox takes the hold and has it as a copy (card R1's takeover); returns both nodes with the mini now a standby. */
async function copied(): Promise<{ mini: Node; linuxbox: Node; id: string; mine: string; detected: number }> {
  const mini = makeNode("mini", fs);
  const linuxbox = makeNode("linuxbox", fs);
  await mini.holds.tick();
  mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: `${WALL}?continue=x`, reason: "a check", during: "session" });
  await flush();
  at(1000);
  await mini.holds.tick();
  at(READ_EVERY_MS + 2000);
  await linuxbox.holds.tick();
  at(HOLD_MS + 20_000);
  await linuxbox.holds.tick();
  expect(linuxbox.holds.held("gsearch")).toBe(true);
  const [row] = linuxbox.store.openChallenges("gsearch");
  expect(row).toMatchObject({ kind: "captcha", copied_from: "mini" });
  const mine = mini.store.openChallenges("gsearch")[0]!;
  return { mini, linuxbox, id: row!.id, mine: mine.id, detected: Date.parse(mine.detected_at) };
}
async function renew(node: Node, ms: number) {
  at(ms);
  await node.holds.tick();
}
const OTHER_PAGE = "https://www.google.com/search?q=a";
const docText = () => JSON.stringify(fs.docs.get("users/owner/bridge/v1/holds/gsearch")?.data["counts"] ?? {});

describe("a page that came through on the machine that holds the copy", () => {
  it("a navigation closes the copy and records nothing; the node that met the wall keeps its wall and its ladder", async () => {
    const { mini, linuxbox, id, mine } = await copied();
    at(HOLD_MS + 40_000);
    expect(linuxbox.registry.autoResolve("gsearch", OTHER_PAGE, 200)?.id).toBe(id);
    expect(linuxbox.store.challenge(id)!.resolution).toBe("auto");
    expect(linuxbox.store.wallClearings("gsearch", 0)).toEqual([]);
    await renew(linuxbox, HOLD_MS + 40_000 + 5 * 60_000);
    expect(docText()).not.toContain('"how":"probe"');
    at(HOLD_MS + 40_000 + 5 * 60_000 + READ_EVERY_MS + 1_000);
    await mini.holds.tick();
    const own = mini.store.challenge(mine)!;
    expect(own.resolved_at).toBeNull();
    expect(own.probes ?? 0).toBe(0);
    expect(own.probed_at ?? null).toBeNull();
  });

  it("a keep-alive read of the wall's own page does the same", async () => {
    const { mini, linuxbox, id, mine } = await copied();
    at(HOLD_MS + 40_000);
    expect(linuxbox.registry.resolveIfNoLongerWalled("gsearch", WALL, 200, WALL)?.id).toBe(id);
    expect(linuxbox.store.wallClearings("gsearch", 0)).toEqual([]);
    await renew(linuxbox, HOLD_MS + 40_000 + 5 * 60_000);
    at(HOLD_MS + 40_000 + 5 * 60_000 + READ_EVERY_MS + 1_000);
    await mini.holds.tick();
    expect(mini.store.challenge(mine)!.resolved_at).toBeNull();
  });

  it("the copy closed that way is not taken in again from the node that still lists it, at the renewals that follow (as after WL2's clean read)", async () => {
    const { mini, linuxbox, id } = await copied();
    at(HOLD_MS + 40_000);
    linuxbox.registry.autoResolve("gsearch", OTHER_PAGE, 200);
    expect(linuxbox.store.recentEvents(50).map((e) => e.msg).join("\n")).toMatch(new RegExp(`${id}: captcha on google.com, met on mini, is not here: a page of its site came through here`));
    let t = HOLD_MS + 40_000;
    for (let i = 0; i < 6; i++) {
      t += READ_EVERY_MS + 1_000;
      beat(fs, "mini", t, mini.holds.heartbeatFields());
      await renew(linuxbox, t);
    }
    expect(Object.keys((mini.holds.heartbeatFields() as any).standbyPauses["gsearch"])).toEqual(["domain:google.com"]);
    expect(linuxbox.store.openChallenges("gsearch")).toEqual([]);
  });

  it("an older build's `probe` record is read, kept and carried on, and closes nothing of the node's own wall; with ladder steps left or used up", async () => {
    const { mini, linuxbox, mine, detected } = await copied();
    const old = { metOn: "mini", wall: "domain:google.com", detectedAt: detected, at: detected + 120_000, how: "probe" as const, by: "macbook" };
    // The holder (linuxbox) reads a document that carries it, and writes it on.
    at(HOLD_MS + 40_000);
    linuxbox.state.reconcile("gsearch", { holder: "macbook", holdUntil: BASE + 10_000_000, updatedAt: BASE + HOLD_MS + 39_000, counts: {}, cleared: [old], pauses: {}, breaker: { trippedAt: null, interstitials: [] } } as never);
    await renew(linuxbox, HOLD_MS + 40_000 + 5 * 60_000);
    expect(docText()).toContain('"how":"probe"');
    // The mini, with steps left, then with its ladder used up: neither closes on it.
    mini.state.reconcile("gsearch", { holder: "linuxbox", holdUntil: BASE + 10_000_000, updatedAt: BASE + HOLD_MS + 41_000, counts: {}, cleared: [{ ...old, by: "linuxbox" }], pauses: {}, breaker: { trippedAt: null, interstitials: [] } } as never);
    expect(mini.store.challenge(mine)!.resolved_at).toBeNull();
    mini.store.noteWallProbe(mine, 2, new Date(detected + 1_000));
    mini.state.reconcile("gsearch", { holder: "linuxbox", holdUntil: BASE + 10_000_000, updatedAt: BASE + HOLD_MS + 42_000, counts: {}, cleared: [{ ...old, by: "linuxbox" }], pauses: {}, breaker: { trippedAt: null, interstitials: [] } } as never);
    expect(mini.store.challenge(mine)!.resolved_at).toBeNull();
  });
});

describe("the identity comes back to the node that met the wall", () => {
  it("within the hour its ladder says not yet; after it, one try is let through (not every request), and a page that comes through ends the wall", async () => {
    const { mini, linuxbox, mine, detected } = await copied();
    at(HOLD_MS + 40_000);
    linuxbox.registry.autoResolve("gsearch", OTHER_PAGE, 200);
    // Within the hour.
    const early = detected + 10 * 60_000;
    const refused = wallGateAfterPacing(mini.registry, "gsearch", OTHER_PAGE, early);
    expect(refused.refused).not.toBeNull();
    expect(JSON.stringify(refused.refused)).toContain("challenge");
    expect(mini.store.challenge(mine)!.probes ?? 0).toBe(0);
    // After it: the first request is the try; the ones behind it are refused.
    const later = detected + 3_600_000 + 1_000;
    const first = wallGateAfterPacing(mini.registry, "gsearch", OTHER_PAGE, later);
    expect(first).toMatchObject({ refused: null, probing: true, tried: mine });
    for (let i = 0; i < 3; i++) expect(wallGateAfterPacing(mini.registry, "gsearch", OTHER_PAGE, later + 1_000 + i).refused).not.toBeNull();
    expect(mini.store.challenge(mine)!.probes).toBe(1);
    // The try's page came through (a search engine's site is not closed by a clean read of its page, WL2; a navigation closes it).
    expect(mini.registry.autoResolve("gsearch", OTHER_PAGE, 200)?.id).toBe(mine);
    expect(wallGateAfterPacing(mini.registry, "gsearch", OTHER_PAGE, later + 5_000)).toMatchObject({ refused: null, probing: false });
  });
});

describe("a row that waits for his look", () => {
  it("is not ended by a page that came through on the copy's machine", async () => {
    const { mini, linuxbox, mine, detected } = await copied();
    mini.store.noteWallProbe(mine, 2, new Date(detected + 1_000));
    at(HOLD_MS + 40_000);
    linuxbox.registry.autoResolve("gsearch", OTHER_PAGE, 200);
    await renew(linuxbox, HOLD_MS + 40_000 + 5 * 60_000);
    at(HOLD_MS + 40_000 + 5 * 60_000 + READ_EVERY_MS + 1_000);
    await mini.holds.tick();
    expect(mini.store.challenge(mine)!.resolved_at).toBeNull();
  });

  it("is ended by his look on the copy, as before", async () => {
    const { mini, linuxbox, id, mine, detected } = await copied();
    mini.store.noteWallProbe(mine, 2, new Date(detected + 1_000));
    at(HOLD_MS + 40_000);
    linuxbox.registry.resolveChallengeAs(id, "human", undefined, { record: "look" });
    expect(linuxbox.store.wallClearings("gsearch", 0)).toMatchObject([{ how: "look", by: "linuxbox", metOn: "mini" }]);
    await renew(linuxbox, HOLD_MS + 40_000 + 5 * 60_000);
    at(HOLD_MS + 40_000 + 5 * 60_000 + READ_EVERY_MS + 1_000);
    await mini.holds.tick();
    expect(mini.store.challenge(mine)!.resolution).toBe("auto");
  });
});
