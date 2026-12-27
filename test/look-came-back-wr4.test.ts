/**
 * Card WR4 (25 December 2026): (a) the owner's look at the other machine's COPY of a wall met here comes back to the wall (that very wall, later than the row's own look, never from the
 * future; the row stays open); (b) a wall told by the other machine that was detected before this machine's last good page of that site is not taken in as a copy. In memory, reusing
 * the harness of card WL1: documents are handed to `reconcile` as the other node would write them.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { setGoogleSearchProfile, loadEngines } from "../src/engines/index.ts";
import { Holds } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { wallState } from "../src/challenge/ladder.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const BASE = new Date(2026, 11, 26, 15, 0, 0).getTime();
const HOUR = 3_600_000;
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const iso = (ms: number) => new Date(ms).toISOString();
const SHOP = "https://shop.example/";
const WALL = "https://shop.example/__check";

function makeNode(name: string, fs: FakeFirestore) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
  doc.profiles.push({ id: "shopsub", class: "subs", cdp_port: 7770, domains: ["shop.example"], login_urls: ["https://shop.example/login*"], keepalive: { every: "1d", url: SHOP } });
  doc.defaults.google_search_profile = "gsearch";
  const peers = ["mini", "linuxbox"].filter((n) => n !== name);
  doc.holds = { enabled: true, identities: ["gsearch", "shopsub"], peers };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry, busy: () => false });
  const holds = new Holds({ node: name, store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })), state, identities: () => ["gsearch", "shopsub"], prefer: () => ({}), peers: () => peers, ready: () => true, record: () => undefined, log: () => undefined });
  registry.setHolds(holds);
  return { name, registry, holds, state, store: registry.store };
}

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

const docOf = (holder: string, pauses: Record<string, unknown>) =>
  ({ holder, holdUntil: BASE + 100_000, updatedAt: BASE + 30_000, counts: {}, pauses, breaker: { trippedAt: null, interstitials: [] } }) as never;
/** The pause the other node tells for this node's own wall, with its look. */
const pauseOf = (row: { detected_at: string; probes?: number | null }, over: Record<string, unknown> = {}) => ({
  until: null, reason: "captcha on shop.example", ladderStep: 2, kind: "captcha", origin: WALL, metOn: "mini", detectedAt: Date.parse(row.detected_at), probedAt: null, lookedAt: BASE + 10 * 60_000, ...over,
});

describe("(a) his look at the other machine's copy comes back to the wall met here", () => {
  async function met() {
    const mini = makeNode("mini", fs);
    at(0);
    mini.registry.raiseChallenge({ profile: "shopsub", kind: "captcha", url: WALL, reason: "a check", during: "keepalive" });
    const row = mini.store.openChallenges("shopsub")[0]!;
    mini.store.noteWallProbe(row.id, 2, new Date(BASE + 7 * HOUR));
    return { mini, row };
  }

  it("that very wall: the look is noted on the row, which stays open, and the ladder takes one try at once", async () => {
    const { mini, row } = await met();
    at(8 * HOUR);
    expect(wallState(mini.store.challenge(row.id)!, Date.now())).toMatchObject({ take: false, ownerMustLook: true });
    const look = BASE + 7 * HOUR + 600_000;
    mini.state.reconcile("shopsub", docOf("linuxbox", { "domain:shop.example": pauseOf(row, { lookedAt: look }) }));
    const after = mini.store.challenge(row.id)!;
    expect(after.resolved_at).toBeNull();
    expect(Date.parse(after.looked_at!)).toBe(look);
    expect(wallState(after, Date.now())).toMatchObject({ take: true, afterLook: true });
    expect(mini.registry.status().events.filter((e) => e.type === "holds.look_came_back")).toHaveLength(1);
    // Told again, it is the same look: nothing more happens.
    mini.state.reconcile("shopsub", docOf("linuxbox", { "domain:shop.example": pauseOf(row, { lookedAt: look }) }));
    expect(mini.registry.status().events.filter((e) => e.type === "holds.look_came_back")).toHaveLength(1);
  });

  it("the same through a standby's heartbeat (the holder's reading of the other machine's pauses)", async () => {
    const { mini, row } = await met();
    at(8 * HOUR);
    mini.state.mergeStandby("shopsub", {}, { "domain:shop.example": pauseOf(row, { lookedAt: BASE + 7 * HOUR + 600_000 }) } as never, Date.now(), "linuxbox");
    expect(Date.parse(mini.store.challenge(row.id)!.looked_at!)).toBe(BASE + 7 * HOUR + 600_000);
  });

  it("not another wall's: a look at a copy of an older wall (another detectedAt) is not put on this one", async () => {
    const { mini, row } = await met();
    at(8 * HOUR);
    mini.state.reconcile("shopsub", docOf("linuxbox", { "domain:shop.example": pauseOf(row, { detectedAt: Date.parse(row.detected_at) - 5 * HOUR }) }));
    expect(mini.store.challenge(row.id)!.looked_at ?? null).toBeNull();
  });

  it("not an earlier look than the row's own", async () => {
    const { mini, row } = await met();
    at(8 * HOUR);
    mini.store.noteOwnerLooked(row.id, new Date(BASE + 7 * HOUR + 3_000_000));
    mini.state.reconcile("shopsub", docOf("linuxbox", { "domain:shop.example": pauseOf(row, { lookedAt: BASE + 7 * HOUR }) }));
    expect(Date.parse(mini.store.challenge(row.id)!.looked_at!)).toBe(BASE + 7 * HOUR + 3_000_000);
  });

  it("a look 60 s ahead (the other machine's clock) waits for its time, then counts once with its own time: three documents and a refused try in between let exactly one try go", async () => {
    const { wallGateAfterPacing } = await import("../src/challenge/recipe-wall.ts");
    const { mini, row } = await met();
    at(8 * HOUR);
    const ahead = Date.now() + 60_000;
    const doc = () => mini.state.reconcile("shopsub", docOf("linuxbox", { "domain:shop.example": pauseOf(row, { lookedAt: ahead }) }));
    const gate = () => wallGateAfterPacing(mini.registry, "shopsub", "https://shop.example/page", Date.now());
    doc();
    expect(mini.store.challenge(row.id)!.looked_at ?? null).toBeNull();
    expect(gate().refused).not.toBeNull();
    at(8 * HOUR + 20_000);
    doc();
    expect(gate().refused).not.toBeNull();
    at(8 * HOUR + 61_000);
    doc();
    expect(Date.parse(mini.store.challenge(row.id)!.looked_at!)).toBe(ahead);
    const tries: boolean[] = [];
    tries.push(gate().refused === null);
    at(8 * HOUR + 75_000);
    doc();
    tries.push(gate().refused === null);
    at(8 * HOUR + 95_000);
    doc();
    tries.push(gate().refused === null);
    expect(tries).toEqual([true, false, false]);
    expect(mini.registry.status().events.filter((e) => e.type === "holds.look_came_back")).toHaveLength(1);
  });

  it("the check and the visits the gate put off come at the next tick", async () => {
    const { mini, row } = await met();
    at(8 * HOUR);
    const later = iso(BASE + 32 * HOUR);
    mini.store.setKeepalive({ profile: "shopsub", mode: "interval", last_at: iso(BASE - 30 * HOUR), last_result: "ok", next_at: later, expires_at: null });
    mini.store.noteNoticeTold("wall-visit-next:shopsub/-", new Date(BASE + 32 * HOUR));
    mini.state.reconcile("shopsub", docOf("linuxbox", { "domain:shop.example": pauseOf(row, { lookedAt: BASE + 7 * HOUR + 600_000 }) }));
    expect(mini.store.keepalive("shopsub").next_at).toBe(iso(Date.now()));
  });
});

describe("(b) a wall detected before this machine's last good page of that site is not taken in", () => {
  const copyPause = (detectedAt: number) => ({ until: null, reason: "captcha on shop.example", ladderStep: 0, kind: "captcha", origin: WALL, metOn: "linuxbox", detectedAt, probedAt: null, lookedAt: null });

  it("a good visit since closed it: the next document does not bring it back; a wall detected after the good visit is taken in", async () => {
    const mini = makeNode("mini", fs);
    at(10 * HOUR);
    mini.store.setKeepalive({ profile: "shopsub", mode: "interval", last_at: iso(BASE + 9 * HOUR), last_result: "ok", next_at: iso(BASE + 33 * HOUR), expires_at: null });
    mini.state.mergeStandby("shopsub", {}, { "domain:shop.example": copyPause(BASE + 5 * HOUR) } as never, Date.now(), "linuxbox");
    mini.state.mergeStandby("shopsub", {}, { "domain:shop.example": copyPause(BASE + 5 * HOUR) } as never, Date.now(), "linuxbox");
    expect(mini.store.openChallenges("shopsub")).toEqual([]);
    mini.state.mergeStandby("shopsub", {}, { "domain:shop.example": copyPause(BASE + 9 * HOUR + 60_000) } as never, Date.now(), "linuxbox");
    expect(mini.store.openChallenges("shopsub")).toHaveLength(1);
    expect(mini.store.openChallenges("shopsub")[0]).toMatchObject({ copied_from: "linuxbox" });
  });

  it("with no good page known here, it is taken in as before", async () => {
    const mini = makeNode("mini", fs);
    at(10 * HOUR);
    mini.state.mergeStandby("shopsub", {}, { "domain:shop.example": copyPause(BASE + 5 * HOUR) } as never, Date.now(), "linuxbox");
    expect(mini.store.openChallenges("shopsub")).toHaveLength(1);
  });
});
