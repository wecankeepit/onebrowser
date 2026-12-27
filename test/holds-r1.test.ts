/**
 * Card R1 (contract proposals/multi-node.md §11): retrieval holds per identity. Two nodes, one fake of the project's Firestore that enforces
 * bloomwinnow's rule (test/helpers/fake-holds-firestore.ts), so a test fails where the real rule would refuse. Only the `Date` is faked; the
 * tests move it by hand and tick the nodes by hand.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { googleSearchProfileId, loadEngines, setGoogleSearchProfile } from "../src/engines/index.ts";
import { acquireAll, HeldElsewhereError, PacedError } from "../src/policy/pacing.ts";
import { pendingChallengeFor } from "../src/challenge/pending.ts";
import { wallState } from "../src/challenge/ladder.ts";
import { handbackCapMs, ARCHIVE_JOB_HANDBACK_CAP_MS, PAGE_JOB_HANDBACK_CAP_MS, PAYMENTS_JOB_HANDBACK_CAP_MS, SEATS_READING_JOB_HANDBACK_CAP_MS, VIDEO_HANDBACK_CAP_MS } from "../src/holds/handback-caps.ts";
import { jobBlock } from "../src/holds/jobs.ts";
import { HANDBACK_WAIT_MS, Holds, READ_EVERY_MS, SOLO_GRACE_MS } from "../src/holds/manager.ts";
import type { HoldsPeers } from "../src/holds/peers.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { ABCD_VIDEO, RegistryHoldState } from "../src/holds/state.ts";
import { identitiesFor, makeClaimGate } from "../src/holds/gate.ts";
import { CLOCK_MARGIN_MS, decodeHold, HOLD_MS, IDLE_MS, LONG_IDLE_MS, MAX_AHEAD_MS, TAKEOVER_EXTRA_MS, usableAfterTakeover } from "../src/holds/document.ts";
import { BridgeFirestore } from "../src/seats/bridge/firestore.ts";
import Fastify from "fastify";
import { registerHoldsRoute } from "../src/api/holds.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import { startConsumers, type StartedConsumers } from "../src/consumers/googlong/index.ts";
import { catalogFrom } from "../src/seats/catalog.ts";
import { answer as readingAnswer, fromSecondReading } from "./fixtures/seats/legacy.ts";
import { FakeRequestStore } from "./fakes/request-store.ts";
import { FakeFirestore, RuleDenied } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const logger = pino({ level: "silent" });
const BASE = new Date(2026, 11, 21, 12, 0, 0).getTime();
const SEARCH_URL = "https://www.google.com/search?q=a";
const HOLD_PATH = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const IDENTITIES = ["anon", "gsearch", "abcd-video"];

const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));

/** A node's per-node heartbeat as it writes it (only `lastSeen` matters to a hold's preference), as of `ms` after BASE. */
const beat = (node: string, ms: number) => fs.setHeartbeat("owner", node, { lastSeen: new Date(BASE + ms).toISOString() });

const otherNodes = (node: string) => ["mini", "linuxbox"].filter((n) => n !== node);

function configFor(node: string, holdsOn = true, more: (doc: any) => void = () => {}, peers: HoldsPeers = otherNodes(node)) {
  const doc = baseConfig() as any;
  doc.node = node;
  doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
  doc.defaults.google_search_profile = "gsearch";
  doc.holds = { enabled: holdsOn, identities: IDENTITIES, peers };
  more(doc);
  return parseConfig(yaml(doc));
}

interface Node {
  name: string;
  registry: Registry;
  holds: Holds;
  state: RegistryHoldState;
  events: Array<{ type: string; msg: string }>;
  lastStarts: number[];
  prefer: Record<string, string>;
  logs: string[];
  /** Whether the bridge is paired, for a test that unpairs it. */
  paired: { value: boolean };
  /** Card R1j: identities something is running on (what `inUse` asks the registry's `busy` hook). */
  busy: Set<string>;
}

function makeNode(name: string, fs: FakeFirestore, holdsOn = true, identities: string[] = IDENTITIES, peers: HoldsPeers = otherNodes(name), more: (doc: any) => void = () => {}): Node {
  const registry = new Registry({ config: configFor(name, holdsOn, more, peers), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const events: Array<{ type: string; msg: string }> = [];
  const lastStarts: number[] = [];
  const prefer: Record<string, string> = {};
  const logs: string[] = [];
  const paired = { value: true };
  const busy = new Set<string>();
  const state = new RegistryHoldState({ registry, video: () => ({ seedLastStart: (at) => lastStarts.push(at) }), busy: (identity) => busy.has(identity) });
  const store = new HoldsStore(() => ({ store: fs.client(name), owner: "owner" }));
  const holds = new Holds({
    node: name,
    store,
    state,
    identities: () => identities,
    prefer: () => prefer,
    peers: () => peers,
    ready: () => paired.value,
    record: (event) => events.push(event),
    log: (msg) => logs.push(msg),
    handbackCapMs,
  });
  if (holdsOn) registry.setHolds(holds);
  return { name, registry, holds, state, events, lastStarts, prefer, logs, paired, busy };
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
  setGoogleSearchProfile("gsearch");
});

describe("the fake enforces the rule (so the tests below fail where the real rule would)", () => {
  const write = (node: string, holdUntil: number, extra: Record<string, unknown> = {}, options: Record<string, unknown> = { exists: false }) =>
    fs.client(node).commit(HOLD_PATH("gsearch"), { holder: node, holdUntil: new Date(holdUntil), ...extra }, { serverTimestamps: ["updatedAt"], ...options });

  it("allows a hold up to 120 s ahead and refuses 121 s; a lower bound there is none", async () => {
    await expect(write("mini", BASE + MAX_AHEAD_MS)).resolves.not.toBeNull();
    await expect(write("linuxbox", BASE + MAX_AHEAD_MS + 1000)).rejects.toBeInstanceOf(RuleDenied);
    const free = new FakeFirestore();
    await expect(free.client("mini").commit(HOLD_PATH("anon"), { holder: "mini", holdUntil: new Date(BASE - 5 * 60_000) }, { exists: false, serverTimestamps: ["updatedAt"] })).resolves.not.toBeNull();
  });

  it("refuses another node's holder, a missing key, a stray key, a delete, and a takeover in the instant of a release", async () => {
    await expect(fs.client("mini").commit(HOLD_PATH("gsearch"), { holder: "linuxbox", holdUntil: new Date(BASE + 1000) }, { exists: false, serverTimestamps: ["updatedAt"] })).rejects.toThrow(/holder must be/);
    await expect(fs.client("mini").commit(HOLD_PATH("gsearch"), { holder: "mini" }, { exists: false, serverTimestamps: ["updatedAt"] })).rejects.toThrow(/holdUntil is required/);
    await expect(fs.client("mini").commit(HOLD_PATH("gsearch"), { holder: "mini", holdUntil: new Date(BASE + 1000), extra: 1 }, { exists: false, serverTimestamps: ["updatedAt"] })).rejects.toThrow(/not a hold field/);
    await expect(fs.client("mini").commit(HOLD_PATH("gsearch"), { holder: "mini", holdUntil: new Date(BASE + 1000), counts: [] }, { exists: false, serverTimestamps: ["updatedAt"] })).rejects.toThrow(/must be a map/);
    await expect(fs.client("mini").delete()).rejects.toBeInstanceOf(RuleDenied);
    // Released at BASE (holdUntil = now): the other node's takeover in the same instant is refused; one tick later it passes.
    const released = await write("mini", BASE);
    expect(released).not.toBeNull();
    const version = fs.docs.get(HOLD_PATH("gsearch"))!.updateTime;
    await expect(write("linuxbox", BASE + HOLD_MS, {}, { updateTime: version })).rejects.toThrow(/renewal.*takeover/);
    at(1);
    await expect(write("linuxbox", BASE + 1 + HOLD_MS, {}, { updateTime: version })).resolves.not.toBeNull();
  });

  it("answers null (not an error) for a precondition that failed: the compare-and-set", async () => {
    await write("mini", BASE + HOLD_MS);
    await expect(write("mini", BASE + HOLD_MS, {}, { exists: false })).resolves.toBeNull();
    await expect(write("mini", BASE + HOLD_MS, {}, { updateTime: "stale" })).resolves.toBeNull();
  });
});

describe("taking, racing, renewing, losing", () => {
  it("two nodes racing for one absent hold: exactly one holds it, the other reads who", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await Promise.all([mini.holds.tick(), linuxbox.holds.tick()]);
    const holders = [mini, linuxbox].filter((n) => n.holds.held("gsearch"));
    expect(holders).toHaveLength(1);
    const winner = holders[0]!;
    const loser = winner === mini ? linuxbox : mini;
    expect(fs.docs.get(HOLD_PATH("gsearch"))!.data["holder"]).toBe(winner.name);
    // A takeover from nobody waits for nothing; the identity is used at once.
    expect(winner.holds.usable("gsearch")).toBe(true);
    expect(loser.holds.usable("gsearch")).toBe(false);
    // The loser did not write over it: it can only read (after its own 15 s).
    at(READ_EVERY_MS + 1000);
    await loser.holds.tick();
    expect(loser.holds.holder("gsearch")).toBe(winner.name);
    expect(loser.holds.held("gsearch")).toBe(false);
  });

  it("the holder renews every 40 s (45 at most, inside the 115 s hold), with holdUntil = request time + 115 s: 1.5 writes a minute on an idle identity", async () => {
    const mini = makeNode("mini", fs);
    for (let s = 0; s <= 600; s += 5) {
      at(s * 1000);
      await mini.holds.tick();
    }
    const writes = fs.writes.filter((w) => w.path === HOLD_PATH("gsearch") && w.node === "mini").map((w) => w.at - BASE);
    expect(writes[0]).toBe(0);
    for (let i = 1; i < writes.length; i++) {
      expect(writes[i]! - writes[i - 1]!).toBeLessThanOrEqual(45_000);
      expect(writes[i]! - writes[i - 1]!).toBeGreaterThanOrEqual(40_000);
    }
    expect(writes).toHaveLength(16); // t = 0, 40, ..., 600: ten minutes, 15 renewals after the take
    expect(HOLD_MS).toBe(115_000);
    expect(HOLD_MS).toBeLessThanOrEqual(MAX_AHEAD_MS - 5000);
    const until = Date.parse(fs.docs.get(HOLD_PATH("gsearch"))!.data["holdUntil"] as string);
    expect(until).toBe(BASE + writes.at(-1)! + HOLD_MS);
  });

  it("expiry and takeover: the other node takes only once holdUntil has passed, seeds first, and waits the identity's gap plus 30 s from the end of the hold", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    expect(mini.holds.usable("gsearch")).toBe(true);

    // Inside the 115 s, the other node can read and cannot take.
    at(60_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(false);
    expect(fs.docs.get(HOLD_PATH("gsearch"))!.data["holder"]).toBe("mini");

    // The mini stops (no ticks). Just past holdUntil plus the clock margin, the linuxbox takes it.
    at(HOLD_MS + 1000);
    await linuxbox.holds.tick(); // not due to read again yet, or still inside the margin: nothing yet
    at(HOLD_MS + READ_EVERY_MS + 2000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    const gap = linuxbox.state.minGapMs("gsearch");
    expect(gap).toBeGreaterThan(0);
    // Card R1h: counted from the end of the mini's hold, not from the take.
    const over = BASE + HOLD_MS;
    expect(linuxbox.holds.usable("gsearch", Date.now())).toBe(false);
    expect(linuxbox.holds.usable("gsearch", over + gap + TAKEOVER_EXTRA_MS - 1000)).toBe(false);
    expect(linuxbox.holds.usable("gsearch", over + gap + TAKEOVER_EXTRA_MS + 1000)).toBe(true);
    expect(linuxbox.events.some((event) => event.type === "holds.taken" && /from mini/.test(event.msg))).toBe(true);
    // The mini, if it comes back, reads that it lost it, and starts nothing new.
    at(HOLD_MS + 30_000);
    await mini.holds.tick();
    expect(mini.holds.held("gsearch")).toBe(false);
    expect(mini.holds.usable("gsearch")).toBe(false);
  });

  it("a hold released with no use in the last 10 minutes is used at once; one used within them waits as before (card R1h)", async () => {
    for (const [ago, waits] of [[IDLE_MS + 60_000, false], [IDLE_MS - 60_000, true]] as const) {
      const store = new FakeFirestore();
      at(0);
      const mini = makeNode("mini", store);
      const linuxbox = makeNode("linuxbox", store);
      mini.registry.mergeHistory("gsearch", [Date.now() - ago]);
      await mini.holds.tick();
      await linuxbox.holds.tick();
      at(5000);
      await mini.holds.releaseAll();
      at(5000 + READ_EVERY_MS + CLOCK_MARGIN_MS);
      await linuxbox.holds.tick();
      expect(linuxbox.holds.held("gsearch")).toBe(true);
      expect(linuxbox.holds.usable("gsearch")).toBe(!waits);
      expect(linuxbox.holds.usable("gsearch", Date.now() + linuxbox.state.minGapMs("gsearch") + TAKEOVER_EXTRA_MS + 1000)).toBe(true);
      expect(mini.holds.usable("gsearch")).toBe(false);
    }
  });

  it("the wait after a takeover, by what the last holder's document says (card R1h)", () => {
    const now = BASE;
    const gap = 120_000;
    const whole = gap + TAKEOVER_EXTRA_MS;
    const doc = (until: number, written: number | null, counts: unknown) => decodeHold({ holder: "mini", holdUntil: until, updatedAt: written, counts })!;
    const used = (ago: number) => ({ "route:abcd-video": { hour: [now - 3_000_000, now - ago], day: 5, dayStart: now - 43_200_000 } });
    const wait = (d: ReturnType<typeof doc>, identity = "abcd-video", g = gap) => usableAfterTakeover(identity, d, g, now) - now;
    // Released: by a hand-back (at now), or by a restart that did not come back (now + 30 s).
    for (const grace of [0, 30_000]) {
      const at0 = now - 40_000;
      expect(wait(doc(at0 + grace, at0, {}))).toBe(0);
      expect(wait(doc(at0 + grace, at0, used(IDLE_MS)), "anon")).toBe(0);
      expect(wait(doc(at0 + grace, at0, used(IDLE_MS - 1)), "anon")).toBe(whole);
      // A download or a loan started up to an hour ago may still be going on there: only its start is counted.
      for (const long of ["abcd-video", "iarchive"]) {
        expect(wait(doc(at0 + grace, at0, { "route:x": { hour: [now - LONG_IDLE_MS + 1], day: 1, dayStart: now - 43_200_000 } }), long)).toBe(whole);
        expect(wait(doc(at0 + grace, at0, { "route:x": { hour: [now - LONG_IDLE_MS], day: 1, dayStart: now - 43_200_000 } }), long)).toBe(0);
      }
      // Used today, but not within the hour before the write: only counted.
      expect(wait(doc(at0 + grace, at0, { "route:abcd-video": { hour: [], day: 7, dayStart: now - 43_200_000 } }))).toBe(0);
    }
    // A gap longer than 10 minutes is kept whole.
    expect(wait(doc(now - 40_000, now - 40_000, used(IDLE_MS + 60_000)), "anon", 1_200_000)).toBe(1_200_000 + TAKEOVER_EXTRA_MS);
    // Run out, whatever its counts say (they are as of its last write): the whole wait, from the end of the hold.
    const ranOut = doc(now - 20_000, now - 20_000 - HOLD_MS, {});
    expect(wait(ranOut)).toBe(whole - 20_000);
    expect(wait(doc(now - 3_600_000, now - 3_600_000 - HOLD_MS, {}))).toBe(0);
    // Not known whether it was released: as one that ran out.
    expect(wait(doc(now - 20_000, null, {}))).toBe(whole - 20_000);
    // Counts missing or unreadable in any part, and a run-once job: the wait before this card.
    for (const counts of [undefined, "x", { a: 1 }, { a: { day: 1, dayStart: now } }, { a: { hour: [now - 1000, "x"], day: 1, dayStart: now } }]) expect(wait(doc(now - 40_000, now - 40_000, counts))).toBe(whole);
    expect(wait(doc(now - 40_000, now - 40_000, {}), "job-front-page", 0)).toBe(TAKEOVER_EXTRA_MS);
  });

  it("a renewal that cannot be written stops use by holdUntil: acquireAll is refused as a pacing refusal, and says so once", async () => {
    const mini = makeNode("mini", fs);
    await mini.holds.tick();
    const levers = () => mini.registry.leversFor("gsearch", SEARCH_URL);
    await expect(acquireAll(levers(), 3000)).resolves.toBeGreaterThanOrEqual(0);

    fs.down.add("mini");
    for (const s of [40, 80]) {
      at(s * 1000);
      await mini.holds.tick();
    }
    // Still inside the hold written at t=0 + 115 s, less the margin: use goes on.
    expect(mini.holds.usable("gsearch")).toBe(true);
    at(HOLD_MS - 1000);
    // A margin before holdUntil it stops, whatever the service says.
    expect(mini.holds.held("gsearch")).toBe(false);
    const refused = await acquireAll(levers(), 3000).then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(HeldElsewhereError);
    expect(refused).toBeInstanceOf(PacedError);
    at(HOLD_MS + 5000);
    await mini.holds.tick();
    expect(mini.events.filter((event) => event.type === "holds.lost" && event.msg.startsWith("gsearch:"))).toHaveLength(1);
    expect(mini.events.filter((event) => event.type === "holds.error").length).toBeGreaterThan(0);
  });

  it("a node that is told by config to move an identity hands it back once the preferred node has beaten for 60 s (holdUntil = now, never a delete) and never takes it back by itself", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    at(10_000);
    mini.prefer["gsearch"] = "linuxbox";
    beat("linuxbox", 10_000);
    await mini.holds.tick();
    // The preferred node is fresh, but has not beaten for 60 s yet: the mini goes on holding (and renewing).
    expect(mini.holds.held("gsearch")).toBe(true);
    for (let s = 15; s <= 65; s += 5) {
      at(s * 1000);
      beat("linuxbox", s * 1000);
      await mini.holds.tick();
    }
    expect(mini.holds.held("gsearch")).toBe(true);
    at(75_000);
    beat("linuxbox", 75_000);
    await mini.holds.tick();
    const doc = fs.docs.get(HOLD_PATH("gsearch"))!.data;
    expect(doc["holder"]).toBe("mini");
    expect(Date.parse(doc["holdUntil"] as string)).toBe(Date.now());
    expect(mini.holds.held("gsearch")).toBe(false);
    expect(mini.events.some((event) => event.type === "holds.released" && event.msg.includes("handed back"))).toBe(true);

    // The first tick of the other node reads it; once past the release and the margin, it takes.
    at(75_000 + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);

    // With the preference removed, the mini does not take it back: it is not expired.
    delete mini.prefer["gsearch"];
    for (let s = 110; s <= 400; s += 5) {
      at(s * 1000);
      await linuxbox.holds.tick();
      await mini.holds.tick();
    }
    expect(mini.holds.held("gsearch")).toBe(false);
    expect(fs.docs.get(HOLD_PATH("gsearch"))!.data["holder"]).toBe("linuxbox");
  });

  it("a clean stop releases every hold it has", async () => {
    const mini = makeNode("mini", fs);
    await mini.holds.tick();
    at(5000);
    await mini.holds.releaseAll();
    for (const identity of IDENTITIES) {
      expect(Date.parse(fs.docs.get(HOLD_PATH(identity))!.data["holdUntil"] as string)).toBe(Date.now());
    }
  });
});

describe("what a takeover carries", () => {
  it("seeds the counts: the hour's navigations and today's number, so the same figure is spent, not a second one", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    for (let i = 0; i < 7; i++) mini.registry.recordNavigation("gsearch", SEARCH_URL, BASE - 3 * 3_600_000 + i * 1000);
    for (let i = 0; i < 5; i++) mini.registry.recordNavigation("gsearch", SEARCH_URL, BASE - 10 * 60_000 + i * 1000);
    await mini.holds.tick();
    const counts = fs.docs.get(HOLD_PATH("gsearch"))!.data["counts"] as Record<string, { hour: number[]; day: number }>;
    expect(counts["profile"]!.hour).toHaveLength(5);
    expect(counts["profile"]!.day).toBe(12);
    expect(counts["domain:google.com"]!.day).toBe(12);

    at(HOLD_MS + 20_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    const pacer = linuxbox.registry.pacer("gsearch");
    expect(pacer.navigationsThisHour).toBe(5);
    expect(pacer.navigationsToday).toBe(12);
    expect(linuxbox.registry.domainPacer("gsearch", SEARCH_URL)!.navigationsToday).toBe(12);
    // Seeding twice (a second takeover reading the same document) adds nothing.
    linuxbox.state.seed("gsearch", { counts: counts as never, pauses: {}, breaker: { trippedAt: null, interstitials: [] } }, Date.now());
    expect(linuxbox.registry.pacer("gsearch").navigationsToday).toBe(12);
  });

  it("a figure that is reached on one node is reached on the other: the hourly cap of the profile's own pacer", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    const cap = mini.registry.profile("gsearch")!.pacing.max_per_hour;
    for (let i = 0; i < cap; i++) mini.registry.recordNavigation("gsearch", `https://www.google.com/search?q=${i}`, BASE - 20 * 60_000 + i);
    await mini.holds.tick();
    at(HOLD_MS + 20_000);
    await linuxbox.holds.tick();
    expect(linuxbox.registry.pacer("gsearch").nextAllowedAtIso()).not.toBeNull();
  });

  it("a challenge on one node pauses the identity for both: the stop is written at once, without its query, and the next holder has it open", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/index?continue=https://www.google.com/search?q=secretterms", reason: "a check", during: "session" });
    await flush();
    at(1000);
    await mini.holds.tick();
    const written = fs.docs.get(HOLD_PATH("gsearch"))!;
    const pause = (written.data["pauses"] as Record<string, Record<string, unknown>>)["domain:google.com"]!;
    expect(pause).toMatchObject({ kind: "captcha", origin: "https://www.google.com/sorry/index", ladderStep: 0 });
    expect(JSON.stringify(written.data)).not.toContain("secretterms");

    // The other node, reading, sees the open stop (a standby makes no keep-alive visit); then takes the hold and has the same wall open.
    at(READ_EVERY_MS + 2000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.pauseOpen("gsearch")).toBe("domain:google.com");
    at(HOLD_MS + 20_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    expect(pendingChallengeFor(linuxbox.registry, "gsearch", SEARCH_URL)).not.toBeNull();
    expect(linuxbox.events.some((event) => event.type === "holds.pause_adopted")).toBe(false); // events are the registry's; the row is the proof
    expect(linuxbox.registry.status().events.some((event) => event.type === "holds.pause_adopted")).toBe(true);
  });

  it("'until he looks' travels as it is: two probes met the wall, the next holder's ladder says the owner must look", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    const wall = mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/index", reason: "a check", during: "session" });
    mini.registry.store.noteWallProbe(wall.id, 2, new Date(BASE + 6 * 3_600_000));
    at(1000);
    await flush();
    await mini.holds.tick();
    const pause = (fs.docs.get(HOLD_PATH("gsearch"))!.data["pauses"] as Record<string, Record<string, unknown>>)["domain:google.com"]!;
    expect(pause["until"]).toBeNull();
    expect(pause["ladderStep"]).toBe(2);

    at(HOLD_MS + 20_000);
    await linuxbox.holds.tick();
    const row = pendingChallengeFor(linuxbox.registry, "gsearch", SEARCH_URL)!;
    expect(row.probes).toBe(2);
    expect(wallState(row, Date.now())).toMatchObject({ take: false, ownerMustLook: true });
  });

  it("the breaker is adopted and only ever stricter", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    const breaker = mini.registry.breaker("gsearch");
    for (let i = 0; i < 3; i++) breaker.record(BASE + i);
    expect(mini.registry.breakerState("gsearch").state).toBe("open");
    await mini.holds.tick();
    const doc = fs.docs.get(HOLD_PATH("gsearch"))!.data["breaker"] as { trippedAt: number | null; interstitials: number[] };
    expect(doc.trippedAt).toBe(BASE + 2);
    expect(doc.interstitials).toHaveLength(3);

    at(HOLD_MS + 20_000);
    await linuxbox.holds.tick();
    expect(linuxbox.registry.breakerState("gsearch").state).toBe("open");
    // Adopting an older, closed state changes nothing that was open.
    linuxbox.registry.breaker("gsearch").adopt({ openUntil: null, interstitials: [] });
    expect(linuxbox.registry.breakerState("gsearch").state).toBe("open");
  });

  it("abcd-video: the day's count and the last start cross, and YouTube's stop for today with them", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    mini.registry.store.increment("video:abcd", "sessions_today", 4);
    mini.registry.store.increment("video:youtube", "interstitials_today", 1);
    mini.registry.record({ level: "info", type: "video.started", msg: "abcd video r1: started" });
    await mini.holds.tick();
    const doc = fs.docs.get(HOLD_PATH(ABCD_VIDEO))!.data;
    expect((doc["counts"] as Record<string, { day: number }>)["route:abcd-video"]!.day).toBe(4);
    expect(Object.keys(doc["pauses"] as object)).toContain("domain:youtube.com");

    at(HOLD_MS + 20_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held(ABCD_VIDEO)).toBe(true);
    expect(linuxbox.registry.store.counters("video:abcd").sessions_today).toBe(4);
    expect(linuxbox.registry.store.counters("video:youtube").interstitials_today).toBe(1);
    expect(linuxbox.lastStarts.length).toBeGreaterThan(0);
    expect(linuxbox.state.minGapMs(ABCD_VIDEO)).toBe(120_000);
  });
});

describe("a standby's keep-alive: used, counted by the holder, and never during an open pause", () => {
  it("does not visit before it has read the document, may visit after, and counts the visit for the holder through its heartbeat", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    expect(linuxbox.holds.keepaliveBlocked("gsearch")).toBe(true); // never read
    await linuxbox.holds.tick();
    expect(linuxbox.holds.keepaliveBlocked("gsearch")).toBe(false);
    expect(mini.holds.keepaliveBlocked("gsearch")).toBe(false); // the holder visits as always

    // The standby's visit: the watch counts it (the registry), and it is kept for the heartbeat.
    const visit = BASE + 30_000;
    at(30_000);
    linuxbox.registry.recordNavigation("gsearch", "https://www.google.com/", visit);
    const fields = linuxbox.holds.heartbeatFields() as { standbyUse: Record<string, Record<string, number[]>> };
    expect(fields.standbyUse["gsearch"]).toMatchObject({ profile: [visit], "domain:google.com": [visit] });
    // The holder is not given it by the standby's own tick: it reads the heartbeat at its renewal.
    fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), ...fields });
    expect(mini.registry.pacer("gsearch").timestamps).not.toContain(visit);
    at(HOLD_MS / 2);
    await mini.holds.tick();
    expect(mini.registry.pacer("gsearch").timestamps).toContain(visit);
    expect(mini.registry.domainPacer("gsearch", SEARCH_URL)!.timestamps).toContain(visit);
    // Counted once however often it is read.
    at(HOLD_MS / 2 + 25_000);
    await mini.holds.tick();
    expect(mini.registry.pacer("gsearch").timestamps.filter((t) => t === visit)).toHaveLength(1);
    // And it is in the document the holder wrote, so the next holder starts from it.
    const counts = fs.docs.get(HOLD_PATH("gsearch"))!.data["counts"] as Record<string, { hour: number[] }>;
    expect(counts["profile"]!.hour).toContain(visit);
  });

  it("makes no visit while the document shows an open pause, and visits again when it is gone", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/index", reason: "a check", during: "session" });
    await flush();
    at(1000);
    await mini.holds.tick();
    at(READ_EVERY_MS + 2000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.keepaliveBlocked("gsearch")).toBe(true);
    // A keep-alive tick on the standby skips the profile: nothing is navigated, nothing is counted.
    const before = linuxbox.registry.store.standbyUse("gsearch", 0);
    expect(before).toEqual({});

    // The wall closes on the holder (resolved); the next document read by the standby shows no stop.
    const wall = mini.registry.store.openChallenges("gsearch")[0]!;
    mini.registry.store.resolveChallenge(wall.id, "cleared" as never);
    at(2 * READ_EVERY_MS + 5000);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.keepaliveBlocked("gsearch")).toBe(false);
  });

  it("a standby's own wall is published in its heartbeat for the holder to share", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    linuxbox.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/index", reason: "a check", during: "session" });
    await flush();
    const fields = linuxbox.holds.heartbeatFields() as { standbyPauses: Record<string, Record<string, unknown>> };
    expect(Object.keys(fields.standbyPauses["gsearch"]!)).toEqual(["domain:google.com"]);
    at(HOLD_MS / 2);
    // A heartbeat as the bridge writes it, with the time it was written (card WL1: a peer that is not beating is not read for its pauses).
    fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(Date.now()).toISOString(), ...fields });
    await mini.holds.tick();
    expect(pendingChallengeFor(mini.registry, "gsearch", SEARCH_URL)).not.toBeNull();
    // And the holder's document now says so, for both.
    expect(Object.keys(fs.docs.get(HOLD_PATH("gsearch"))!.data["pauses"] as object)).toContain("domain:google.com");
  });
});

describe("a page job's read of a listing on an identity another node holds, as a standby's visit (card RS1)", () => {
  it("is no case for the holder, nor before the document is read; once read it may visit, and names the holder", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    expect(mini.holds.standbyRead("gsearch")).toBeNull();
    expect(linuxbox.holds.standbyRead("gsearch")).toBeNull(); // never read: the document is not known
    await linuxbox.holds.tick();
    expect(linuxbox.holds.standbyRead("gsearch")).toEqual({ kind: "visit", holder: "mini" });
    expect(linuxbox.holds.standbyRead("an-identity-nobody-governs")).toBeNull();
  });

  it("waits while a pause is open in the document, and may visit again when it is gone", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/index", reason: "a check", during: "session" });
    await flush();
    at(1000);
    await mini.holds.tick();
    at(READ_EVERY_MS + 2000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.standbyRead("gsearch")).toMatchObject({ kind: "wait", until: null, why: expect.stringContaining("pause is open in the hold document") });
    const wall = mini.registry.store.openChallenges("gsearch")[0]!;
    mini.registry.store.resolveChallenge(wall.id, "cleared" as never);
    at(2 * READ_EVERY_MS + 5000);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.standbyRead("gsearch")).toMatchObject({ kind: "visit" });
  });

  it("waits while a pause is open here, whatever the document says", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.standbyRead("gsearch")).toMatchObject({ kind: "visit" });
    linuxbox.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/index", reason: "a check", during: "session" });
    await flush();
    expect(linuxbox.holds.standbyRead("gsearch")).toMatchObject({ kind: "wait", until: null, why: expect.stringContaining("pause is open here") });
  });

  it("waits out the identity's gap since the holder's last use, as the document counts it, and says until when", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    const used = BASE + 10_000;
    at(10_000);
    mini.registry.recordNavigation("gsearch", "https://www.google.com/", used);
    mini.holds.urgent("gsearch");
    await mini.holds.tick();
    await linuxbox.holds.tick();
    const gap = linuxbox.state.minGapMs("gsearch");
    expect(gap).toBeGreaterThan(0);
    expect(linuxbox.holds.standbyRead("gsearch")).toEqual({ kind: "wait", why: "the holder used the identity a moment ago", until: used + gap });
    vi.setSystemTime(used + gap + 1);
    expect(linuxbox.holds.standbyRead("gsearch")).toMatchObject({ kind: "visit" });
  });

  it("waits when the holder's counts could not be read, and, for a site's identity, does not count the holder's own `login` wall as a stop", async () => {
    const ids = [...IDENTITIES, "nytimes"];
    const linuxbox = makeNode("linuxbox", fs, true, ids);
    const doc = (extra: Record<string, unknown>) => ({
      data: { holder: "mini", holdUntil: new Date(BASE + HOLD_MS).toISOString(), updatedAt: new Date(BASE).toISOString(), counts: {}, ...extra },
      updateTime: "v1",
    });
    fs.docs.set(HOLD_PATH("abcd-video"), doc({ counts: 5 }));
    fs.docs.set(HOLD_PATH("nytimes"), doc({ pauses: { "domain:nytimes.com": { until: null, reason: "signed out", kind: "login", ladderStep: 0 } } }));
    fs.docs.set(HOLD_PATH("anon"), doc({ pauses: { "domain:example.test": { until: null, reason: "signed out", kind: "login", ladderStep: 0 } } }));
    await linuxbox.holds.tick();
    expect(linuxbox.holds.standbyRead("abcd-video")).toMatchObject({ kind: "wait", why: "the holder's counts could not be read", until: null });
    // A site profile's `login` wall is its holder's own session: the listing is read signed out. The shared identities' walls are everyone's.
    expect(linuxbox.state.siteProfile("nytimes")).toBe(true);
    expect(linuxbox.holds.standbyRead("nytimes")).toMatchObject({ kind: "visit" });
    expect(linuxbox.state.siteProfile("anon")).toBe(false);
    expect(linuxbox.holds.standbyRead("anon")).toMatchObject({ kind: "wait", why: expect.stringContaining("pause is open in the hold document") });
  });

  it("is let past the hold's refusal by `standby` and by nothing else; the pacers still space it, and the navigation is counted for the holder", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    const levers = () => linuxbox.registry.leversFor("gsearch", SEARCH_URL);
    await expect(acquireAll(levers(), 3000)).rejects.toBeInstanceOf(HeldElsewhereError);
    await expect(acquireAll(levers(), 3000, { standby: true })).resolves.toBeGreaterThanOrEqual(0);
    // The second visit meets the profile's own spacing: not at once, and not past the patience it is given.
    await expect(acquireAll(levers(), 1, { standby: true })).rejects.toBeInstanceOf(PacedError);
    // Given the patience, it sleeps the spacing out and is not refused when it wakes (the hold is still the other node's).
    const waiting = acquireAll(levers(), 600_000, { standby: true });
    await vi.advanceTimersByTimeAsync(600_000);
    await expect(waiting).resolves.toBeGreaterThan(0);
    const visit = BASE + 40_000;
    at(40_000);
    linuxbox.registry.recordNavigation("gsearch", "https://www.google.com/", visit);
    const fields = linuxbox.holds.heartbeatFields() as { standbyUse: Record<string, Record<string, number[]>> };
    expect(fields.standbyUse["gsearch"]).toMatchObject({ profile: [visit] });
  });
});

describe("the keep-alive scheduler honours the hold (a profile it visits on its own schedule)", () => {
  // nytimes is a profile with a keep-alive in the base config; here it is governed like the search account, so the scheduler's rule is the one a
  // standby's gsearch keep-alive meets. No Chrome is running, so a visit that is attempted says `keepalive.skipped`, and one that is not says nothing.
  const attempts = (node: Node) => node.registry.status().events.filter((event) => event.type === "keepalive.skipped" || event.type === "keepalive.deferred").length;

  async function dueScheduler(node: Node) {
    node.registry.store.setKeepalive({ profile: "nytimes", mode: "interval", last_at: null, last_result: null, next_at: new Date(Date.now() - 1000).toISOString(), expires_at: null } as never);
    const scheduler = new KeepaliveScheduler({ registry: node.registry, logger, random: () => 0 });
    await scheduler.tick(Date.now());
    return scheduler;
  }

  it("the holder visits on its schedule; a standby that has not read the document does not; one that has, does, unless a stop is open", async () => {
    const ids = [...IDENTITIES, "nytimes"];
    const mini = makeNode("mini", fs, true, ids);
    const linuxbox = makeNode("linuxbox", fs, true, ids);
    await mini.holds.tick();
    await dueScheduler(mini);
    expect(attempts(mini)).toBe(1);

    await dueScheduler(linuxbox); // has not read the document yet
    expect(attempts(linuxbox)).toBe(0);
    await linuxbox.holds.tick();
    await dueScheduler(linuxbox);
    expect(attempts(linuxbox)).toBe(1);

    // A stop open on the holder: the standby's next due visit is not made.
    mini.registry.raiseChallenge({ profile: "nytimes", kind: "captcha", url: "https://www.nytimes.com/account", reason: "a check", during: "session" });
    await flush();
    at(1000);
    await mini.holds.tick();
    at(READ_EVERY_MS + 2000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.pauseOpen("nytimes")).toBe("domain:nytimes.com");
    await dueScheduler(linuxbox);
    expect(attempts(linuxbox)).toBe(1);
  });
});

describe("write cadence (bloomwinnow's free allowance: about 1.5 writes a minute on an idle identity)", () => {
  const writesAt = (node: string) => fs.writes.filter((w) => w.path === HOLD_PATH("gsearch") && w.node === node).map((w) => (w.at - BASE) / 1000);
  const hourCount = () => ((fs.docs.get(HOLD_PATH("gsearch"))!.data["counts"] as Record<string, { hour: number[] }> | undefined)?.["profile"]?.hour ?? []).length;
  const run = async (mini: Node, from: number, to: number) => {
    for (let t = from; t <= to; t += 5) {
      at(t * 1000);
      await mini.holds.tick();
    }
  };

  it("a changed count waits for the next renewal unless that is over 15 s away, and is written no more than every 15 s; a wall is written at once", async () => {
    const mini = makeNode("mini", fs);
    await run(mini, 0, 0);
    // t=26: the renewal is 14 s away, so a change waits for it.
    await run(mini, 5, 25);
    mini.registry.recordNavigation("gsearch", SEARCH_URL, BASE + 26_000);
    await run(mini, 30, 35);
    expect(writesAt("mini")).toEqual([0]);
    await run(mini, 40, 40);
    expect(writesAt("mini")).toEqual([0, 40]);
    expect(hourCount()).toBe(1);
    // t=45: a change with the renewal 35 s away is written once 15 s have passed since the last state write (t=55), not before.
    mini.registry.recordNavigation("gsearch", SEARCH_URL, BASE + 45_000);
    await run(mini, 45, 50);
    expect(writesAt("mini")).toEqual([0, 40]);
    await run(mini, 55, 55);
    expect(writesAt("mini")).toEqual([0, 40, 55]);
    expect(hourCount()).toBe(2);
    // A wall is not waited for.
    at(56_000);
    mini.registry.raiseChallenge({ profile: "gsearch", kind: "captcha", url: "https://www.google.com/sorry/index", reason: "a check", during: "session" });
    await flush();
    expect(writesAt("mini").at(-1)).toBe(56);
  });

  it("an idle hold of ten minutes is 16 writes (1.5 a minute); a standby reads once every 30 s, never writes", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    for (let t = 0; t <= 600; t += 5) {
      at(t * 1000);
      await mini.holds.tick();
      await linuxbox.holds.tick();
    }
    expect(writesAt("mini")).toHaveLength(16);
    expect(writesAt("linuxbox")).toHaveLength(0);
    expect(fs.reads.filter((r) => r.node === "linuxbox" && r.path === HOLD_PATH("gsearch")).length).toBeLessThanOrEqual(21);
  });
});

describe("the solo rule (card R1b): a node with no peers that has seen no other holder goes on alone when the hold document is out of reach", () => {
  const solo = (name = "mini") => makeNode(name, fs, true, IDENTITIES, []);
  const levers = (node: Node) => node.registry.leversFor("gsearch", SEARCH_URL);

  it("before it has read the document, and while the bridge is not paired, it is used as it was before holds", async () => {
    const alone = solo();
    expect(alone.holds.solo()).toBe(true);
    expect(alone.holds.usable("gsearch")).toBe(true);
    await expect(acquireAll(levers(alone), 3000)).resolves.toBeGreaterThanOrEqual(0);
    alone.paired.value = false;
    await alone.holds.tick();
    expect(alone.holds.usable("anon")).toBe(true);
    // Said only once it has lasted 60 s (R1c): a start's seconds before the pairing resumes are not an outage.
    expect(alone.events.filter((e) => e.type === "holds.solo")).toHaveLength(0);
    at(SOLO_GRACE_MS + 1000);
    await alone.holds.tick();
    expect(alone.events.filter((e) => e.type === "holds.solo")).toHaveLength(3); // once per identity
    at(SOLO_GRACE_MS + 6000);
    await alone.holds.tick();
    expect(alone.events.filter((e) => e.type === "holds.solo")).toHaveLength(3);
    expect(alone.logs).toEqual(Array(3).fill("holds: solo, the hold could not be renewed; going on alone"));
    // A node that names a peer has no such leave.
    const peered = makeNode("mini", fs);
    expect(peered.holds.solo()).toBe(false);
    expect(peered.holds.usable("gsearch")).toBe(false);
    peered.paired.value = false;
    expect(peered.holds.usable("gsearch")).toBe(false);
  });

  it("goes on through an outage past holdUntil, says so once per identity, keeps trying, and writes its state again when the document answers", async () => {
    const alone = solo();
    await alone.holds.tick();
    expect(alone.holds.held("gsearch")).toBe(true);
    fs.down.add("mini");
    for (let t = 5; t <= 300; t += 5) {
      at(t * 1000);
      await alone.holds.tick();
      if (t === 60) alone.registry.recordNavigation("gsearch", SEARCH_URL, Date.now());
      expect(alone.holds.usable("gsearch"), `t=${t}`).toBe(true);
    }
    await expect(acquireAll(levers(alone), 3000)).resolves.toBeGreaterThanOrEqual(0);
    expect(alone.events.filter((e) => e.type === "holds.solo" && e.msg.startsWith("gsearch:"))).toHaveLength(1);
    expect(alone.logs.filter((l) => /solo/.test(l))).toHaveLength(3);
    const attempts = fs.attempts.filter((a) => a.node === "mini").length;
    expect(attempts).toBeGreaterThan(10); // it kept retrying on its tick

    // The document answers: it takes the hold back (its own name is on it: no wait), and the state it kept goes in.
    fs.down.delete("mini");
    at(305_000);
    await alone.holds.tick();
    expect(alone.holds.held("gsearch")).toBe(true);
    expect(fs.docs.get(HOLD_PATH("gsearch"))!.data["holder"]).toBe("mini");
    expect(((fs.docs.get(HOLD_PATH("gsearch"))!.data["counts"] as any).profile.hour as number[]).length).toBe(1);
    // A second outage is said again.
    fs.down.add("mini");
    for (let t = 310; t <= 520; t += 5) {
      at(t * 1000);
      await alone.holds.tick();
    }
    expect(alone.events.filter((e) => e.type === "holds.solo" && e.msg.startsWith("gsearch:"))).toHaveLength(2);
  });

  it("an outage that is not total is not solo's leave either way: a node that simply does not hold it, having read the document, is refused", async () => {
    const holder = makeNode("linuxbox", fs); // peers: [mini]
    await holder.holds.tick();
    const alone = solo(); // misconfigured: the mini with no peers, but it reads the linuxbox's name and is not solo from then on
    at(1000);
    await alone.holds.tick();
    expect(alone.holds.solo()).toBe(false);
    expect(alone.holds.usable("gsearch")).toBe(false);
  });

  it("ends the moment another node is read as holder: from then on the full rule applies, outage or not", async () => {
    const alone = solo();
    await alone.holds.tick();
    const other = makeNode("linuxbox", fs);
    // The mini goes quiet (down), the linuxbox takes the hold once it has run out.
    fs.down.add("mini");
    at(HOLD_MS + READ_EVERY_MS + 5000);
    await other.holds.tick();
    at(HOLD_MS + 2 * READ_EVERY_MS + 8000);
    await other.holds.tick();
    expect(other.holds.held("gsearch")).toBe(true);
    // The mini is still cut off: solo, so it goes on.
    await alone.holds.tick();
    expect(alone.holds.usable("gsearch")).toBe(true);
    // The service answers: it reads the linuxbox as holder, and is no longer solo.
    fs.down.delete("mini");
    at(HOLD_MS + 3 * READ_EVERY_MS + 12_000);
    await alone.holds.tick();
    expect(alone.holds.holder("gsearch")).toBe("linuxbox");
    expect(alone.holds.solo()).toBe(false);
    expect(alone.holds.usable("gsearch")).toBe(false);
    // And a later outage no longer lets it use anything.
    fs.down.add("mini");
    at(HOLD_MS + 4 * READ_EVERY_MS + 15_000);
    await alone.holds.tick();
    expect(alone.holds.usable("gsearch")).toBe(false);
    await expect(acquireAll(levers(alone), 3000).then(() => null, (e: unknown) => e)).resolves.toBeInstanceOf(HeldElsewhereError);
  });

  it("is off the moment holds.peers names anyone", async () => {
    let peers: string[] = [];
    const alone = makeNode("mini", fs, true, IDENTITIES, peers);
    // `peers` is read live: the array given is the one the node holds.
    await alone.holds.tick();
    fs.down.add("mini");
    at(HOLD_MS + 10_000);
    await alone.holds.tick();
    expect(alone.holds.usable("gsearch")).toBe(true);
    peers.push("linuxbox");
    expect(alone.holds.solo()).toBe(false);
    expect(alone.holds.usable("gsearch")).toBe(false);
  });
});

describe("the solo notice waits out a start (card R1c)", () => {
  const soloEvents = (node: Node) => node.events.filter((e) => e.type === "holds.solo");

  it("a normal start says nothing: the pairing resumes within seconds, the holds are taken, and use never stopped", async () => {
    const alone = makeNode("mini", fs, true, IDENTITIES, []);
    alone.paired.value = false;
    for (let t = 0; t <= 20; t += 5) {
      at(t * 1000);
      await alone.holds.tick();
      expect(alone.holds.usable("gsearch"), `t=${t}`).toBe(true);
    }
    alone.paired.value = true;
    at(25_000);
    await alone.holds.tick();
    expect(alone.holds.status().identities["gsearch"]!.holdsDocument).toBe(true);
    for (let t = 30; t <= 200; t += 5) {
      at(t * 1000);
      await alone.holds.tick();
    }
    expect(soloEvents(alone)).toHaveLength(0);
    expect(alone.logs).toEqual([]);
  });

  it("an unreachable document that lasts over 60 s is said once per identity, and a recovery starts the grace again", async () => {
    const alone = makeNode("mini", fs, true, IDENTITIES, []);
    const run = async (from: number, to: number) => {
      for (let t = from; t <= to; t += 5) {
        at(t * 1000);
        await alone.holds.tick();
      }
    };
    await run(0, 0);
    fs.down.add("mini");
    // Nothing is due until the renewal at 40 s, which fails: that is when the document is first found out of reach.
    await run(5, 95);
    expect(soloEvents(alone)).toHaveLength(0);
    expect(alone.holds.usable("gsearch")).toBe(true);
    await run(100, 105);
    expect(soloEvents(alone)).toHaveLength(3);
    // It answers again (a renewal inside the hold), then goes out of reach again: the new stretch has its own grace.
    fs.down.delete("mini");
    await run(110, 110);
    expect(alone.holds.status().identities["gsearch"]!.goingOnAlone).toBe(false);
    fs.down.add("mini");
    await run(115, 200);
    expect(soloEvents(alone)).toHaveLength(3);
    await run(205, 215);
    expect(soloEvents(alone)).toHaveLength(6);
  });

  it("a node that names peers is never solo, so never says it, whatever the outage", async () => {
    const peered = makeNode("mini", fs);
    await peered.holds.tick();
    fs.down.add("mini");
    for (let t = 5; t <= 300; t += 5) {
      at(t * 1000);
      await peered.holds.tick();
    }
    expect(soloEvents(peered)).toHaveLength(0);
  });
});

describe("the hold's status (card R1c): GET /api/holds", () => {
  const ask = async (registry: Registry) => {
    const app = Fastify();
    registerHoldsRoute(app, { registry });
    await app.ready();
    const answer = await app.inject({ method: "GET", url: "/api/holds" });
    await app.close();
    return { status: answer.statusCode, body: answer.json() as any, raw: answer.body, headers: answer.headers };
  };

  it("holds off: {enabled: false}", async () => {
    const off = makeNode("mini", fs, false);
    const answer = await ask(off.registry);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ enabled: false });
  });

  it("a holder: holder, hold length, keys, write and take counts, read age; nothing secret", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    for (let t = 0; t <= 600; t += 5) {
      at(t * 1000);
      await mini.holds.tick();
      await linuxbox.holds.tick();
    }
    const held = (await ask(mini.registry)).body;
    expect(held).toMatchObject({ enabled: true, node: "mini", solo: false, seenOther: false, peers: ["linuxbox"] });
    const gsearch = held.identities.gsearch;
    expect(Object.keys(held.identities).sort()).toEqual(["abcd-video", "anon", "gsearch"]);
    expect(gsearch).toMatchObject({ held: true, usable: true, holdsDocument: true, goingOnAlone: false, holder: "mini", writes: 16, takeovers: 1 });
    expect(gsearch.keys).toEqual(["breaker", "counts", "holdUntil", "holder", "pauses", "updatedAt"]);
    expect(Date.parse(gsearch.holdUntil) - Date.parse(gsearch.updatedAt)).toBe(HOLD_MS);
    expect(Date.parse(gsearch.lastWriteAt)).toBe(BASE + 600_000);
    expect(gsearch.usableFrom).toBe(new Date(BASE).toISOString()); // a take from nobody waits for nothing
    // The standby: reads, never writes, and says who has it and how long ago it looked.
    const standby = (await ask(linuxbox.registry)).body.identities.gsearch;
    expect(standby).toMatchObject({ held: false, usable: false, holdsDocument: false, holder: "mini", writes: 0, takeovers: 0 });
    expect(standby.keys).toEqual(["breaker", "counts", "holdUntil", "holder", "pauses", "updatedAt"]);
    expect(standby.lastReadAgeMs).toBeGreaterThanOrEqual(0);
    expect(standby.lastReadAgeMs).toBeLessThanOrEqual(READ_EVERY_MS);
    // Nothing that is a uid, a token, a path to the document, or a count's or a pause's contents.
    const raw = (await ask(mini.registry)).raw;
    expect(raw).not.toMatch(/owner|users\/|token|reason|secretterms/i);
    expect((await ask(mini.registry)).headers["cache-control"]).toBe("no-store");
  });

  it("a solo node going on alone says so, and `seenOther` turns when it reads another holder", async () => {
    const alone = makeNode("mini", fs, true, IDENTITIES, []);
    alone.paired.value = false;
    await alone.holds.tick();
    const early = (await ask(alone.registry)).body;
    expect(early).toMatchObject({ solo: true, seenOther: false, peers: [] });
    expect(early.identities.anon).toMatchObject({ held: true, usable: true, holdsDocument: false, goingOnAlone: true, holder: null, writes: 0, lastReadAt: null, lastReadAgeMs: null, keys: [] });
    const other = makeNode("linuxbox", fs);
    await other.holds.tick();
    alone.paired.value = true;
    at(1000);
    await alone.holds.tick();
    const later = (await ask(alone.registry)).body;
    expect(later).toMatchObject({ solo: false, seenOther: true });
    expect(later.identities.anon).toMatchObject({ held: false, usable: false, goingOnAlone: false, holder: "linuxbox" });
  });
});

describe("peers as a map: solo per identity (card R1d)", () => {
  const MAP = { linuxbox: ["anon"] };
  const soloEvents = (node: Node) => node.events.filter((e) => e.type === "holds.solo").map((e) => e.msg.split(":")[0]);

  it("the mini with {linuxbox: [anon]} through an outage: anon stops by holdUntil, gsearch and abcd-video go on, and only they say so", async () => {
    const mini = makeNode("mini", fs, true, IDENTITIES, MAP);
    await mini.holds.tick();
    const status = mini.holds.status();
    expect(status.identities["anon"]).toMatchObject({ solo: false, peers: ["linuxbox"] });
    expect(status.identities["gsearch"]).toMatchObject({ solo: true, peers: [] });
    expect(status.identities["abcd-video"]).toMatchObject({ solo: true, peers: [] });
    expect(status).toMatchObject({ solo: false, peers: ["linuxbox"] });

    fs.down.add("mini");
    for (let t = 5; t <= 240; t += 5) {
      at(t * 1000);
      await mini.holds.tick();
    }
    expect(mini.holds.usable("anon")).toBe(false);
    expect(mini.holds.usable("gsearch")).toBe(true);
    expect(mini.holds.usable("abcd-video")).toBe(true);
    await expect(acquireAll(mini.registry.leversFor("gsearch", SEARCH_URL), 3000)).resolves.toBeGreaterThanOrEqual(0);
    const refused = await acquireAll(mini.registry.leversFor("anon", "https://example.org/"), 3000).then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(HeldElsewhereError);
    expect(soloEvents(mini).sort()).toEqual(["abcd-video", "gsearch"]);
    const after = mini.holds.status().identities;
    expect(after["anon"]).toMatchObject({ goingOnAlone: false, usable: false, held: false });
    expect(after["gsearch"]).toMatchObject({ goingOnAlone: true, usable: true, held: true });
  });

  it("the list form means every identity, as before: all three stop", async () => {
    const mini = makeNode("mini", fs, true, IDENTITIES, ["linuxbox"]);
    await mini.holds.tick();
    expect(IDENTITIES.map((id) => mini.holds.solo(id))).toEqual([false, false, false]);
    fs.down.add("mini");
    for (let t = 5; t <= 240; t += 5) {
      at(t * 1000);
      await mini.holds.tick();
    }
    expect(IDENTITIES.map((id) => mini.holds.usable(id))).toEqual([false, false, false]);
    expect(soloEvents(mini)).toEqual([]);
  });

  it("an empty map is solo for every identity, as an empty list is", async () => {
    const mini = makeNode("mini", fs, true, IDENTITIES, {});
    expect(mini.holds.solo()).toBe(true);
    expect(mini.holds.status().peers).toEqual([]);
  });

  it("seeing another holder ends solo for that identity only", async () => {
    const other = makeNode("linuxbox", fs, true, ["anon"], ["mini"]);
    await other.holds.tick();
    const mini = makeNode("mini", fs, true, IDENTITIES, []);
    at(1000);
    await mini.holds.tick();
    expect(mini.holds.status().identities["anon"]).toMatchObject({ solo: false, seenOther: true, holder: "linuxbox" });
    expect(mini.holds.status().identities["gsearch"]).toMatchObject({ solo: true, seenOther: false });
    expect(mini.holds.status()).toMatchObject({ solo: false, seenOther: true });
    fs.down.add("mini");
    for (let t = 10; t <= 240; t += 5) {
      at(t * 1000);
      await mini.holds.tick();
    }
    expect(mini.holds.usable("anon")).toBe(false);
    expect(mini.holds.usable("gsearch")).toBe(true);
  });

  it("the holder reads standby use only from the peers that list the identity", async () => {
    const mini = makeNode("mini", fs, true, IDENTITIES, MAP);
    await mini.holds.tick();
    const visit = BASE + 30_000;
    fs.setHeartbeat("owner", "linuxbox", {
      lastSeen: new Date(),
      standbyUse: { anon: { profile: [visit] }, gsearch: { profile: [visit] } },
    });
    at(HOLD_MS / 2);
    await mini.holds.tick();
    expect(mini.registry.pacer("anon").timestamps).toContain(visit);
    expect(mini.registry.pacer("gsearch").timestamps).not.toContain(visit);
  });

  it("the config takes the map, the list and nothing else; an identity not governed is refused; the guard counts a map's nodes", () => {
    const parsed = (peers: unknown, more: (doc: any) => void = () => {}) => parseConfig(yaml((() => { const doc = baseConfig() as any; doc.node = "mini"; doc.holds = { enabled: true, peers }; more(doc); return doc; })()));
    expect(parsed({ linuxbox: ["anon"] }).holds.peers).toEqual({ linuxbox: ["anon"] });
    expect(parsed(["linuxbox"]).holds.peers).toEqual(["linuxbox"]);
    expect(() => parsed({ linuxbox: "anon" })).toThrow();
    expect(() => parsed({ linuxbox: ["nytimes"] })).toThrow(/nytimes is not in holds.identities/);
    const guard = (peers: unknown) => {
      const doc = baseConfig() as any;
      doc.node = "linuxbox";
      doc.profiles = doc.profiles.filter((p: any) => p.id === "anon");
      doc.holds = { enabled: true, identities: ["anon"], peers };
      return nodeCheck(parseConfig(yaml(doc))).refusals;
    };
    expect(guard({ mini: ["anon"] })).toEqual([]);
    expect(guard(["mini"])).toEqual([]);
    expect(guard({})).toEqual([expect.stringMatching(/^holds\.peers: is empty/)]);
  });
});

describe("the claim gate (§11.4)", () => {
  const document = (route: string, body: Record<string, unknown> = {}) => ({ id: "r", route, body, status: "pending" as const, createdAt: new Date().toISOString(), deadlineAt: null });

  function gateFor(node: Node, publishes: (route: string) => boolean = () => true) {
    return makeClaimGate({ holds: node.holds, registry: node.registry, publishes: (doc) => publishes(doc.route) });
  }

  it("a request is taken only by the node that holds every identity it may use; the other leaves it", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    const onMini = gateFor(mini);
    const onLinux = gateFor(linuxbox);
    for (const doc of [document("search", { q: "x" }), document("videos", { q: "x" }), document("engine", { engine: "google_images", q: "x" }), document("engine", { engine: "ia_scholar", q: "x" }), document("fetch", { url: "https://example.com/" }), document("video", { url: "x" })]) {
      expect(onMini(doc), `${doc.route} on the holder`).toBe(true);
      expect(onLinux(doc), `${doc.route} on a node that holds nothing`).toBe(false);
    }
    // `health` uses no identity: either node takes it.
    expect(onMini(document("health"))).toBe(true);
    expect(onLinux(document("health"))).toBe(true);
  });

  it("holding some but not all of what a request may use is not enough", async () => {
    const mini = makeNode("mini", fs);
    fs.docs.set(HOLD_PATH("abcd-video"), { data: { holder: "linuxbox", holdUntil: new Date(BASE + 80_000).toISOString(), updatedAt: new Date(BASE).toISOString() }, updateTime: "v0" });
    await mini.holds.tick();
    expect(mini.holds.usable("anon")).toBe(true);
    expect(mini.holds.usable(ABCD_VIDEO)).toBe(false);
    const gate = gateFor(mini);
    expect(gate(document("search", { q: "x" }))).toBe(true);
    expect(gate(document("video", { url: "x" }))).toBe(false);
  });

  it("an identity a node does not govern is its own only where the profile is configured there; a route it does not publish is never taken", async () => {
    const mini = makeNode("mini", fs);
    await mini.holds.tick();
    const gate = gateFor(mini, (route) => route !== "seat");
    // nytimes is configured on this node and ungoverned: taken. A profile this node has not: left for the node that has it.
    expect(gate(document("fetch", { url: "https://www.nytimes.com/", profile: "nytimes" }))).toBe(true);
    expect(gate(document("fetch", { url: "https://x.example/", profile: "pgcmls" }))).toBe(false);
    expect(gate(document("tapesearch/episode", { id: "1" }))).toBe(false);
    expect(gate(document("seat", { site: "chatgpt.com" }))).toBe(false);
  });

  it("a resolve is taken only by the node that issued its tokens (§11.7), and an unknown token is answered by a node that holds what one could come from", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    const first = mini.registry.store.mintResolveToken({ profile: "gsearch", engine: "google", target: "https://example.com/" }, 3_600_000);
    const body = { tokens: [first] };
    expect(gateFor(mini)(document("resolve", body))).toBe(true);
    expect(gateFor(linuxbox)(document("resolve", body))).toBe(false);
    // The linuxbox takes the hold over: the token is still the mini's, not its own. A token it does not know is answered `not_found` as the daemon
    // always answered one, by a node that holds what one could have come from.
    at(HOLD_MS + 20_000);
    await linuxbox.holds.tick();
    at(HOLD_MS + 20_000 + 60_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.usable("gsearch") && linuxbox.holds.usable("anon")).toBe(true);
    expect(gateFor(linuxbox)(document("resolve", body))).toBe(true);
    // A mix of a token this node minted and one it did not is the issuing node's alone.
    const second = mini.registry.store.mintResolveToken({ profile: "gsearch", engine: "google", target: "https://example.org/" }, 3_600_000);
    expect(gateFor(mini)(document("resolve", { tokens: [second, "not-a-token-here"] }))).toBe(false);
  });
});

describe("Google under holds needs gsearch, whatever the config line says (card R1h)", () => {
  const document = (route: string, body: Record<string, unknown> = {}) => ({ id: "r", route, body, status: "pending" as const, createdAt: new Date().toISOString(), deadlineAt: null });
  /** linuxbox as the owner has it: holds anon only, no search profile and no google_search_profile line, consumers googlong and vtour. */
  const linuxboxAnonOnly = (store: FakeFirestore = fs) =>
    makeNode("linuxbox", store, true, ["anon"], ["mini"], (doc) => {
      doc.profiles = doc.profiles.filter((p: any) => p.id !== "gsearch");
      delete doc.defaults.google_search_profile;
      doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" }, vtour: { enabled: true, project_id: "b-project", credentials: "file:/nowhere/key2.json" } };
    });

  it("a node holding anon only leaves search, videos, the Google engines and a Google-token resolve; it takes fetch on anon and a non-Google engine", async () => {
    const linuxbox = linuxboxAnonOnly();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.usable("anon")).toBe(true);
    // The config line is unset here, so the Google recipes would run on anon: that is what the gate must not let it claim.
    setGoogleSearchProfile("anon");
    expect(googleSearchProfileId()).toBe("anon");
    const gate = makeClaimGate({ holds: linuxbox.holds, registry: linuxbox.registry, publishes: () => true });
    expect(gate(document("search", { q: "x" }))).toBe(false);
    expect(gate(document("videos", { q: "x" }))).toBe(false);
    for (const engine of ["google", "google_videos", "google_images"]) expect(gate(document("engine", { engine, q: "x" })), engine).toBe(false);
    const minted = linuxbox.registry.store.mintResolveToken({ profile: "anon", engine: "google", target: "https://example.com/" }, 3_600_000);
    expect(gate(document("resolve", { tokens: [minted] }))).toBe(false);
    // A token it does not know could be Google's: it needs gsearch too, so it is left.
    expect(gate(document("resolve", { tokens: ["not-a-token-here"] }))).toBe(false);
    // What is on anon and not Google's is taken.
    expect(gate(document("fetch", { url: "https://x.example/" }))).toBe(true);
    expect(gate(document("fetch", { url: "https://x.example/", profile: "anonymous" }))).toBe(true);
    // Card V4: the Archive's budget is under no hold here, so it is the mini's.
    expect(gate(document("engine", { engine: "ia_scholar", q: "x" }))).toBe(false);
    const other = linuxbox.registry.store.mintResolveToken({ profile: "anon", engine: "ia_scholar", target: "https://example.com/" }, 3_600_000);
    expect(gate(document("resolve", { tokens: [other] }))).toBe(true);
  });

  it("the node that holds gsearch (the mini) is unchanged: it claims them", async () => {
    const mini = makeNode("mini", fs);
    await mini.holds.tick();
    const gate = makeClaimGate({ holds: mini.holds, registry: mini.registry, publishes: () => true });
    for (const doc of [document("search", { q: "x" }), document("videos", { q: "x" }), document("engine", { engine: "google", q: "x" }), document("engine", { engine: "google_images", q: "x" }), document("fetch", { url: "https://x.example/" })]) {
      expect(gate(doc), doc.route).toBe(true);
    }
    const minted = mini.registry.store.mintResolveToken({ profile: "gsearch", engine: "google", target: "https://example.com/" }, 3_600_000);
    expect(gate(document("resolve", { tokens: [minted] }))).toBe(true);
  });

  it("with the config line pointing at anon, a node that governs gsearch is still asked for gsearch (holds on); with holds off there is no gate at all", async () => {
    const mini = makeNode("mini", fs, true, IDENTITIES, ["linuxbox"], (doc) => void (doc.defaults.google_search_profile = "anon"));
    await mini.holds.tick();
    const gate = makeClaimGate({ holds: mini.holds, registry: mini.registry, publishes: () => true });
    setGoogleSearchProfile("anon");
    expect(googleSearchProfileId()).toBe("anon");
    expect(identitiesFor(document("search", { q: "x" }), { registry: mini.registry, now: Date.now() })).toEqual(["gsearch"]);
    expect(gate(document("search", { q: "x" }))).toBe(true);
  });

  it("a limit of his that no hold shares is the mini's: video, the Archive, a chat turn and the catalogs are left for it (card V4)", async () => {
    const requests = [
      document("video", { url: "https://x.example/v" }),
      document("engine", { engine: "ia_scholar", q: "x" }),
      document("home_job", { kind: "googlong-archive" }),
      document("seat", { site: "claude.ai", prompt: "x" }),
      document("seat_catalog"),
    ];
    for (const name of ["mini", "linuxbox"]) {
      const cloud = new FakeFirestore();
      const node = makeNode(name, cloud, true, ["anon"], [name === "mini" ? "linuxbox" : "mini"]);
      await node.holds.tick();
      expect(node.holds.usable("anon")).toBe(true);
      const gate = makeClaimGate({ holds: node.holds, registry: node.registry, publishes: () => true });
      for (const request of requests) expect(gate(request), `${request.route} on ${name}`).toBe(name === "mini");
    }
  });

  /** Card P1c: a seat's hold is taken only by a node whose Chrome has been read on the site with its controls found. */
  const signedInTo = (node: Node, sites: Array<"chatgpt.com" | "gemini.google.com" | "claude.ai">) => {
    for (const site of sites) {
      const catalog = catalogFrom(fromSecondReading(readingAnswer(`second-${site}`)), "2026-11-10T23:45:00Z", { openrouter: [{ site: "claude.ai", names: "Haiku 5.5", openrouter: "test/claude-haiku-5.5" }], levels: {} })!.catalog;
      node.registry.store.putSeatCatalog({ site, readAt: "2026-11-10T23:45:00Z", catalog, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: { box: true, send: true, modelButton: true, temporaryOn: false } });
    }
  };

  it("a chat turn goes to the node that holds its site, and the catalogs to one that holds any of the three (card P1c, §14.2)", async () => {
    const node = makeNode("linuxbox", fs, true, ["anon", "seat-claude"], ["mini"]);
    signedInTo(node, ["claude.ai"]);
    await node.holds.tick();
    const gate = makeClaimGate({ holds: node.holds, registry: node.registry, publishes: () => true });
    expect(gate(document("seat", { site: "claude.ai" }))).toBe(true);
    expect(gate(document("seat", { site: "chatgpt.com" }))).toBe(false);
    expect(gate(document("seat_catalog"))).toBe(true);
    const none = makeNode("linuxbox", new FakeFirestore(), true, ["anon"], ["mini"]);
    await none.holds.tick();
    expect(makeClaimGate({ holds: none.holds, registry: none.registry, publishes: () => true })(document("seat_catalog"))).toBe(false);
    const all = makeNode("linuxbox", new FakeFirestore(), true, ["seat-claude", "seat-chatgpt", "seat-gemini"], ["mini"]);
    signedInTo(all, ["chatgpt.com", "gemini.google.com", "claude.ai"]);
    await all.holds.tick();
    expect(makeClaimGate({ holds: all.holds, registry: all.registry, publishes: () => true })(document("seat_catalog"))).toBe(true);
    // No site: answered `invalid` by whoever takes it.
    expect(gate(document("seat", {}))).toBe(true);
  });

  it("the guard: a node with the search profile must set defaults.google_search_profile: gsearch; one without the profile is fine; holds off changes nothing", () => {
    const guard = (more: (doc: any) => void, holdsOn = true) => {
      const doc = baseConfig() as any;
      doc.node = "linuxbox";
      doc.profiles = doc.profiles.filter((p: any) => p.id === "anon");
      doc.holds = { enabled: holdsOn, identities: ["anon", "gsearch", "home-archive"], peers: ["mini"] };
      doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" } };
      more(doc);
      return nodeCheck(parseConfig(yaml(doc))).refusals;
    };
    const withSearch = (doc: any) => doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
    expect(guard(() => {})).toEqual([]);
    expect(guard(withSearch)).toEqual([expect.stringMatching(/^defaults\.google_search_profile: must be `gsearch`/)]);
    expect(guard((doc) => { withSearch(doc); doc.defaults.google_search_profile = "gsearch"; })).toEqual([]);
  });
});

describe("a node must not hold an identity its clients cannot use (card R1i)", () => {
  const guard = (more: (doc: any) => void) => {
    const doc = baseConfig() as any;
    doc.node = "linuxbox";
    doc.profiles = doc.profiles.filter((p: any) => p.id === "anon");
    doc.profiles[0].reachable_by_consumers = false;
    doc.holds = { enabled: true, identities: ["anon", "home-archive"], peers: ["mini"] };
    doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" } };
    more(doc);
    return nodeCheck(parseConfig(yaml(doc))).refusals;
  };

  it("refuses anon held with consumers and reachable_by_consumers false, in words that say what would happen", () => {
    const refusals = guard(() => {});
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/^profiles\[0\] \(anon\)\.reachable_by_consumers: this node could hold anon/);
    expect(refusals[0]).toMatch(/googlong/);
    expect(refusals[0]).toMatch(/refuse every one/);
  });

  it("is satisfied by reachable_by_consumers: true, and by anon not being held, or no consumers, or holds off", () => {
    expect(guard((doc) => void (doc.profiles[0].reachable_by_consumers = true))).toEqual([]);
    // anon out of holds.identities is another rule's (a queue's identity ungoverned), not this one's.
    expect(guard((doc) => void (doc.holds.identities = ["gsearch", "home-archive"]))).toEqual(["holds.identities: anon is missing: this node's consumers would use it without a hold"]);
    expect(guard((doc) => void (doc.consumers = {}))).toEqual([]);
    expect(guard((doc) => void (doc.holds.enabled = false))).toEqual([expect.stringMatching(/^consumers: /)]);
  });

  it("counts a consumer that lists the profile, and does not count one whose list leaves it out, or abcd", () => {
    expect(guard((doc) => void (doc.consumers.googlong.profiles = ["anon"]))).toHaveLength(1);
    // A list that leaves anon out names only the subscription profile, which this node does not hold: nothing to refuse.
    const subs = (doc: any) => {
      doc.profiles.push({ id: "nytimes", class: "subs", cdp_port: 7713, login: "site", domains: ["www.nytimes.com"], reachable_by_consumers: true });
      doc.consumers.googlong.profiles = ["nytimes"];
    };
    expect(guard(subs)).toEqual([]);
    expect(guard((doc) => { doc.holds.identities = ["anon", "abcd-video"]; doc.consumers = { abcd: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json", routes: ["video"] } }; })).toEqual([]);
    expect(guard((doc) => void (doc.consumers.vtour = { enabled: true, project_id: "b-project", credentials: "file:/nowhere/key2.json" }))).toEqual([expect.stringMatching(/googlong, vtour/)]);
  });

  // Card CF1 (24 December 2026): vtour lists `gsearch` for its Google searches; the loader refuses `reachable_by_consumers: true` on that profile, so the
  // check asked for a switch that can't be set, and warned at every start.
  it("does not count the Google search profile a queue lists: its searches name no profile, and the switch can't be set on it", () => {
    const search = (reachable: boolean) => (doc: any) => {
      doc.profiles[0].reachable_by_consumers = true;
      doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false, reachable_by_consumers: reachable });
      doc.defaults = { ...doc.defaults, google_search_profile: "gsearch" };
      doc.holds.identities = ["anon", "gsearch", "home-archive"];
      doc.consumers.vtour = { enabled: true, project_id: "b-project", credentials: "file:/nowhere/key2.json", profiles: ["anon", "gsearch"] };
    };
    expect(guard(search(false))).toEqual([]);
    expect(() => guard(search(true))).toThrow(/no consumer names it/);
  });

  it("is not the mini's: the same check applies there, and the mini's own live shape (reachable true) passes", () => {
    const mini = (reachable: boolean) => {
      const doc = baseConfig() as any;
      doc.node = "mini";
      doc.profiles[0].reachable_by_consumers = reachable;
      doc.holds = { enabled: true, identities: ["anon", "gsearch"] };
      doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" } };
      return nodeCheck(parseConfig(yaml(doc))).refusals;
    };
    expect(mini(true)).toEqual([]);
    expect(mini(false)).toHaveLength(1);
  });
});

describe("a queue request a node leaves is left untouched (worker and queue, end to end on the fake queue)", () => {
  const running: StartedConsumers[] = [];
  afterEach(() => {
    for (const one of running.splice(0)) one.stop();
  });

  async function queueOn(node: Node) {
    const config = configFor(node.name, true, (doc) => (doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" } }));
    const store = new FakeRequestStore();
    const consumers = await startConsumers({ registry: node.registry, config, logger, version: "1.1.0", storeFor: () => store });
    running.push(consumers);
    return store;
  }

  it("the non-holder does not claim (no write, status stays pending); the holder claims; health goes to either", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    const holderQueue = await queueOn(mini);
    const standbyQueue = await queueOn(linuxbox);
    for (const queue of [holderQueue, standbyQueue]) {
      queue.add({ id: "s1", route: "search", body: { q: "river barges" }, deadlineAt: new Date(Date.now() + 60_000).toISOString() });
      queue.add({ id: "h1", route: "health" });
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(standbyQueue.documents.get("s1")!.status).toBe("pending");
    expect(standbyQueue.documents.get("s1")!.worker).toBeUndefined();
    expect(holderQueue.documents.get("s1")!.status).not.toBe("pending");
    expect(standbyQueue.finished.map((f) => f.id)).toEqual(["h1"]);
    expect(holderQueue.finished.map((f) => f.id)).toContain("h1");
    // Card W1a: the consumer.started line names the worker id the queue stamps on what it claims, so a client's `worker` field is matched to a node by it.
    const started = mini.registry.store.recentEvents(200).find((e) => e.type === "consumer.started" && e.msg.startsWith("googlong:"))!;
    const worker = holderQueue.documents.get("s1")!.worker!;
    expect(worker).toMatch(/^onebrowser-[0-9a-f]{8}$/);
    expect(started.msg).toMatch(new RegExp(`, worker ${worker}$`));
  });

  /** The hand-over's gap (card R1i): the mini released at once, the other node's take is not usable for the takeover wait. */
  async function handOver() {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    // Used just before (card R1h: an identity nobody has used for 10 minutes has no wait, so there would be no gap).
    for (const profile of ["anon", "gsearch"]) mini.registry.mergeHistory(profile, [Date.now()]);
    const queue = await queueOn(linuxbox);
    return { mini, linuxbox, queue };
  }
  const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Tick the standby every 5 s until its hold is usable; the second it is, the worker is told (card R1i). */
  async function untilUsable(linuxbox: Node, from: number) {
    for (let s = from; s <= from + 200_000; s += 5000) {
      at(s);
      await linuxbox.holds.tick();
      if (linuxbox.holds.usable("anon") && linuxbox.holds.usable("gsearch")) return s;
    }
    throw new Error("never usable");
  }

  it("a request written in the gap, after the other node released and before this node's take is usable, is claimed once it is usable (card R1i)", async () => {
    const { mini, linuxbox, queue } = await handOver();
    at(10_000);
    await mini.holds.releaseAll();
    // Written during the gap: the node does not hold, so it leaves it, and keeps it.
    queue.add({ id: "gap", route: "search", body: { q: "river barges" }, deadlineAt: new Date(Date.now() + 600_000).toISOString() });
    await nap(60);
    expect(queue.documents.get("gap")!.status).toBe("pending");
    const usableAt = await untilUsable(linuxbox, 15_000);
    expect(usableAt).toBeGreaterThan(60_000);
    await nap(150);
    expect(queue.documents.get("gap")!.status).not.toBe("pending");
    expect(queue.documents.get("gap")!.worker).toBeTruthy();
    expect(queue.finished.map((f) => f.id)).toContain("gap");
  });

  it("one the other node claimed meanwhile is dropped, not claimed or answered here (card R1i)", async () => {
    const { mini, linuxbox, queue } = await handOver();
    at(10_000);
    await mini.holds.releaseAll();
    queue.add({ id: "theirs", route: "search", body: { q: "x" }, deadlineAt: new Date(Date.now() + 600_000).toISOString() });
    await nap(60);
    const claim = vi.spyOn(queue, "claim");
    queue.documents.get("theirs")!.status = "working";
    queue.documents.get("theirs")!.worker = "mini";
    await untilUsable(linuxbox, 15_000);
    await nap(150);
    expect(claim).not.toHaveBeenCalled();
    expect(queue.finished.map((f) => f.id)).not.toContain("theirs");
    expect(queue.documents.get("theirs")!.worker).toBe("mini");
  });

  it("one past its deadline when the offer comes again is answered timeout, not left forever (card R1i)", async () => {
    const { mini, linuxbox, queue } = await handOver();
    at(10_000);
    await mini.holds.releaseAll();
    queue.add({ id: "short", route: "search", body: { q: "x" }, deadlineAt: new Date(Date.now() + 20_000).toISOString() });
    await nap(60);
    expect(queue.documents.get("short")!.status).toBe("pending");
    await untilUsable(linuxbox, 15_000);
    await nap(150);
    expect(queue.answerFor("short")).toMatchObject({ ok: false, error: { code: "timeout" } });
  });

  it("a request past its deadline is still closed by whichever node sees it, as before", async () => {
    const linuxbox = makeNode("linuxbox", fs);
    await linuxbox.holds.tick();
    const queue = await queueOn(linuxbox);
    // Held by nobody useful here: make the node a standby by taking the hold away.
    fs.docs.set(HOLD_PATH("gsearch"), { data: { holder: "mini", holdUntil: new Date(BASE + 80_000).toISOString(), updatedAt: new Date(BASE).toISOString() }, updateTime: "vx" });
    queue.add({ id: "late", route: "search", body: { q: "x" }, deadlineAt: new Date(Date.now() - 5000).toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(queue.finished.map((f) => f.id)).toContain("late");
  });
});

describe("with holds off, nothing changes", () => {
  it("no pacer has a gate, no gate is on the queue, and the registry has no hold", async () => {
    const node = makeNode("mini", fs, false);
    expect(node.registry.holds).toBeNull();
    await expect(acquireAll(node.registry.leversFor("gsearch", SEARCH_URL), 3000)).resolves.toBeGreaterThanOrEqual(0);
    expect(node.registry.pacer("gsearch").blockedUntil(Date.now())).toBeNull();
    const store = new FakeRequestStore();
    const config = configFor("mini", false, (doc) => (doc.consumers = { googlong: { enabled: true, project_id: "a-project", credentials: "file:/nowhere/key.json" } }));
    const consumers = await startConsumers({ registry: node.registry, config, logger, version: "1.1.0", storeFor: () => store });
    try {
      store.add({ id: "s1", route: "health" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(store.finished.map((f) => f.id)).toEqual(["s1"]);
    } finally {
      consumers.stop();
    }
    expect(fs.writes).toEqual([]);
  });

  it("holds.enabled is false by default in the config", () => {
    const doc = baseConfig() as any;
    expect(parseConfig(yaml(doc)).holds).toEqual({ enabled: false, groups_shared: false, jobs_state: false, identities: ["anon", "gsearch", "abcd-video"], main_google_account_profiles: [], prefer: {}, peers: [] });
  });
});

describe("the install guard, with and without holds (src/systemd/guard.ts)", () => {
  const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };
  const check = (mutate: (doc: any) => void, node = "linuxbox") => {
    const doc = baseConfig() as any;
    doc.node = node;
    doc.profiles = doc.profiles.filter((p: any) => p.id === "anon");
    mutate(doc);
    return nodeCheck(parseConfig(yaml(doc))).refusals;
  };
  const holds = (identities: string[] = ["anon", "gsearch", "abcd-video", "home-archive"]) => ({ enabled: true, identities, peers: ["mini"] });
  const withSearch = (doc: any, more: Record<string, unknown> = {}) => {
    doc.profiles.push({ ...SEARCH, ...more });
    doc.defaults.google_search_profile = "gsearch";
  };
  const queue = { googlong: { enabled: false, project_id: "p", credentials: "file:/x", collection: "c/d/e" } };

  it("the search account is allowed off the mini only under a hold that names it, with its keep-alive and without its sign-in", () => {
    expect(check((d) => withSearch(d))).toEqual([expect.stringMatching(/profiles\[1\] \(gsearch\): the separate Google search account may be signed in on a second node only under a hold/)]);
    expect(check((d) => { withSearch(d); d.holds = holds(["anon"]); })).toEqual([expect.stringMatching(/only under a hold/)]);
    expect(check((d) => { withSearch(d); d.holds = holds(); })).toEqual([]);
    expect(check((d) => { withSearch(d, { keepalive: { every: "3d", url: "https://www.google.com/" } }); d.holds = holds(); })).toEqual([]);
    expect(check((d) => { withSearch(d, { keepalive: { every: "3d", url: "https://www.google.com/" } }); d.holds = holds(); }, "mini")).toEqual([]);
    // Without a hold the keep-alive is refused as any other keep-alive is.
    expect(check((d) => withSearch(d, { keepalive: { every: "3d", url: "https://www.google.com/" } })).join("\n")).toMatch(/\.keepalive: a keepalive is a singleton/);
  });

  describe("a run-once job on a node that is not the mini (card J1a)", () => {
    const FEEDS = [{ url: "https://example.test/feed.xml", source: "declared", every: "8h" }];
    const withFeeds = (doc: any) => doc.profiles.push({ id: "wire", class: "subs", cdp_port: 7715, domains: ["example.test"], feeds: FEEDS });
    const jobHolds = (identities: string[], prefer: Record<string, string> = {}) => ({ enabled: true, identities, prefer, peers: ["mini"] });
    const front = (doc: any) => (doc.front_page = { enabled: true, api_key: "env:K", sources: [{ id: "a", label: "A", profile: "anon", url: "https://a.example.test/" }] });

    it("is refused as before with no `job-*` identity, in the old words, and the mini is never asked", () => {
      expect(check((d) => withFeeds(d)).join("\n")).toMatch(/feeds: feed polling is a singleton; leave it out of a node that is not the mini/);
      expect(check((d) => front(d)).join("\n")).toMatch(/front_page: the front page and its mirror are the mini's alone/);
      expect(check((d) => { withFeeds(d); d.holds = holds(); }).join("\n")).toMatch(/feed polling is a singleton/);
      expect(check((d) => { withFeeds(d); front(d); }, "mini")).toEqual([]);
    });

    it("is allowed when `job-<name>` is in holds.identities and holds.prefer says where it lives", () => {
      expect(check((d) => { withFeeds(d); d.holds = jobHolds(["anon", "job-feeds"], { "job-feeds": "mini" }); })).toEqual([]);
      expect(check((d) => { front(d); d.holds = jobHolds(["anon", "job-front-page"], { "job-front-page": "mini" }); })).toEqual([]);
    });

    it("is refused, saying what is missing, when the identity has no `prefer`, and a page needs its own job", () => {
      expect(check((d) => { withFeeds(d); d.holds = jobHolds(["anon", "job-feeds"]); })).toEqual([expect.stringMatching(/job-feeds is in holds\.identities but holds\.prefer does not say which node it lives on/)]);
      const withPage = (identities: string[], prefer: Record<string, string>) => (d: any) => {
        front(d);
        d.pages = [{ id: "localnews", path: "/localnews", label: "Local", sources: [{ id: "b", label: "B", profile: "anon", url: "https://b.example.test/" }] }];
        d.holds = jobHolds(identities, prefer);
      };
      expect(check(withPage(["anon", "job-front-page"], { "job-front-page": "mini" }))).toEqual([expect.stringMatching(/^pages: page localnews \(pages\[0\]\): .*job-localnews/)]);
      expect(check(withPage(["anon", "job-front-page", "job-localnews"], { "job-front-page": "mini", "job-localnews": "mini" }))).toEqual([]);
    });

    it("does not lift anything else: payments, a keepalive and a sign-in stay the mini's, whatever is held", () => {
      const all = jobHolds(["anon", "job-feeds"], { "job-feeds": "mini" });
      expect(check((d) => { d.holds = all; d.payments = { pages: false }; }).join("\n")).toMatch(/payments: the proofs/);
    });
  });

  it("allows the search account's sign-in recipe under its hold alone (card GS2), and keeps refusing a keep-alive on any other profile, hold or no hold", () => {
    const signIn = { sign_in: { recipe: "google-search-sign-in" }, secrets: { account_email: "env:A", account_password: "env:B" } };
    expect(check((d) => { withSearch(d, signIn); d.holds = holds(); })).toEqual([]);
    expect(check((d) => { withSearch(d, signIn); d.holds = holds(["anon"]); })).toContainEqual(expect.stringMatching(/gsearch\)\.sign_in: a sign-in recipe is a singleton/));
    const other = check((d) => { d.profiles.push({ id: "nytimes", class: "subs", cdp_port: 7711, domains: ["nytimes.com"], keepalive: { every: "3d", url: "https://www.nytimes.com/account" } }); d.holds = holds(["anon", "nytimes"]); });
    expect(other).toEqual([expect.stringMatching(/nytimes\)\.keepalive: a keepalive is a singleton/)]);
  });

  it("keeps refusing every other Google profile and `google`, under a hold", () => {
    const gemini = check((d) => { d.profiles.push({ id: "gemini", class: "subs", cdp_port: 7713, login: "google", google_product: "gemini", domains: ["gemini.google.com"] }); d.holds = holds(["anon", "gemini"]); });
    expect(gemini).toEqual([expect.stringMatching(/profiles\[1\] \(gemini\): this Google profile stays on the mini/)]);
    const main = check((d) => { d.profiles.push({ id: "google", class: "subs", cdp_port: 7714, login: "google", domains: ["myaccount.google.com"] }); d.holds = holds(["anon", "google"]); });
    expect(main).toEqual([expect.stringMatching(/profiles\[1\] \(google\): this Google profile stays on the mini/)]);
    // The search product under another id is not the separate account either.
    const renamed = check((d) => { d.profiles.push({ ...SEARCH, id: "search2" }); d.holds = holds(); });
    expect(renamed).toEqual([expect.stringMatching(/\(search2\): this Google profile stays on the mini/)]);
  });

  it("a client queue is allowed off the mini only under a hold, and only when every identity it uses is held by name", () => {
    expect(check((d) => (d.consumers = queue))).toEqual([expect.stringMatching(/^consumers: .*set `holds.enabled: true`/)]);
    expect(check((d) => { d.consumers = queue; d.holds = holds(); })).toEqual([]);
    expect(check((d) => { d.consumers = queue; d.holds = holds(["gsearch", "home-archive"]); })).toEqual([expect.stringMatching(/holds\.identities: anon is missing/)]);
    expect(check((d) => { withSearch(d); d.consumers = queue; d.holds = holds(["anon"]); }).join("\n")).toMatch(/holds\.identities: gsearch is missing/);
    expect(check((d) => { d.consumers = { abcd: { ...queue.googlong, routes: ["video", "health"] } }; d.holds = holds(["anon"]); }).join("\n")).toMatch(/holds\.identities: abcd-video is missing/);
    expect(check((d) => { d.consumers = { abcd: queue.googlong }; d.holds = holds(); })).toEqual([]);
  });

  it("keeps refusing bmoretgif, front_page, pages and payments, with holds enabled", () => {
    const source = { id: "a", label: "A", profile: "anon", url: "https://example.test/" };
    const cases: [string, (doc: any) => void, RegExp][] = [
      ["bmoretgif", (d) => (d.bmoretgif = { site: { origin: "https://example.test" }, sources: [] }), /^bmoretgif: /],
      ["front_page", (d) => (d.front_page = { enabled: false, hour: 5, api_key: "env:GEMINI_API_KEY", sources: [source] }), /^front_page: /],
      ["pages", (d) => { d.front_page = { enabled: false, hour: 5, api_key: "env:GEMINI_API_KEY", sources: [source] }; d.pages = [{ id: "localnews", path: "/localnews", label: "Local", sources: [{ ...source, id: "b", url: "https://example.test/b" }] }]; }, /^pages: /],
      ["payments", (d) => (d.payments = {}), /^payments: /],
    ];
    for (const [label, change, words] of cases) {
      const refusals = check((d) => { change(d); d.consumers = queue; d.holds = holds(); });
      expect(refusals.some((line) => words.test(line)), `${label}: ${refusals.join(" | ")}`).toBe(true);
      // Card J1a: a section's own refusal now also says where its job's identity would go; that sentence is not a consumers or an identity problem.
      expect(refusals.filter((line) => !/ job-[a-z-]+ in holds\.identities/.test(line) && /^consumers: |holds\.identities/.test(line)), label).toEqual([]);
    }
  });

  it("a node that is not the mini must name its peers (card R1b): empty `holds.peers` is refused, with and without consumers; the mini needs none", () => {
    const empty = { enabled: true, identities: ["anon", "gsearch", "abcd-video", "home-archive"], peers: [] };
    expect(check((d) => { d.holds = empty; })).toEqual([expect.stringMatching(/^holds\.peers: is empty/)]);
    expect(check((d) => { d.consumers = queue; d.holds = empty; })).toEqual([expect.stringMatching(/^holds\.peers: is empty/)]);
    expect(check((d) => { withSearch(d); d.holds = empty; })).toEqual([expect.stringMatching(/^holds\.peers: is empty/)]);
    expect(check((d) => { d.consumers = queue; d.holds = holds(); })).toEqual([]);
    expect(check((d) => { d.consumers = queue; d.holds = empty; }, "mini")).toEqual([]);
  });

  it("on the mini nothing is refused whatever the holds say", () => {
    expect(check((d) => { withSearch(d); d.consumers = queue; d.bmoretgif = { site: { origin: "https://example.test" }, sources: [] }; }, "mini")).toEqual([]);
  });
});

describe("BridgeFirestore.commit: the write that can say the server's time", () => {
  const client = (answer: (url: string, init: RequestInit) => { status: number; body: unknown }) => {
    const calls: Array<{ url: string; body: any }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      const { status, body } = answer(url, init);
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { store: new BridgeFirestore({ projectId: "p", region: "r", idToken: async () => "t", fetch: fetcher, endpoints: { firestore: "https://fs.test/v1" } }), calls };
  };

  it("sends one write: the fields, a mask, the precondition and the server-time transform for updatedAt, and answers the write's update time", async () => {
    const { store, calls } = client(() => ({ status: 200, body: { writeResults: [{ updateTime: "2026-12-21T12:00:00.5Z" }] } }));
    const wrote = await store.commit("users/u/bridge/v1/holds/gsearch", { holder: "mini", holdUntil: new Date(BASE) }, { mask: ["holder", "holdUntil"], updateTime: "2026-12-21T11:59:00Z", serverTimestamps: ["updatedAt"] });
    expect(wrote).toEqual({ updateTime: "2026-12-21T12:00:00.5Z" });
    expect(calls[0]!.url).toBe("https://fs.test/v1/projects/p/databases/(default)/documents:commit");
    expect(calls[0]!.body.writes).toEqual([
      {
        update: { name: "projects/p/databases/(default)/documents/users/u/bridge/v1/holds/gsearch", fields: { holder: { stringValue: "mini" }, holdUntil: { timestampValue: new Date(BASE).toISOString() } } },
        updateMask: { fieldPaths: ["holder", "holdUntil"] },
        currentDocument: { updateTime: "2026-12-21T11:59:00Z" },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
      },
    ]);
  });

  it("a precondition that failed is null, for the update time and for 'must not exist'; any other refusal is an error", async () => {
    const failed = client(() => ({ status: 400, body: { error: { status: "FAILED_PRECONDITION" } } }));
    await expect(failed.store.commit("a/b", { x: 1 }, { exists: false })).resolves.toBeNull();
    expect(failed.calls[0]!.body.writes[0].currentDocument).toEqual({ exists: false });
    const aborted = client(() => ({ status: 409, body: { error: { status: "ABORTED" } } }));
    await expect(aborted.store.commit("a/b", { x: 1 }, { updateTime: "t" })).resolves.toBeNull();
    const denied = client(() => ({ status: 403, body: { error: { status: "PERMISSION_DENIED" } } }));
    await expect(denied.store.commit("a/b", { x: 1 }, { exists: false })).rejects.toThrow();
  });
});

describe("where an identity lives while its preferred node is alive, and a restart's release (card R1g)", () => {
  const docOf = (identity: string) => fs.docs.get(HOLD_PATH(identity))!.data;
  const holdUntilOf = (identity: string) => Date.parse(docOf(identity)["holdUntil"] as string);
  /** Run `who` every 5 s from `from` to `to` (seconds after BASE), each beating as it goes when `beats` names it. */
  async function run(from: number, to: number, nodes: Node[], beats: string[] = []) {
    for (let s = from; s <= to; s += 5) {
      at(s * 1000);
      for (const node of beats) beat(node, s * 1000);
      for (const node of nodes) await node.holds.tick();
    }
  }

  it("a restart writes holdUntil = now + 30 s, a real stop writes now", async () => {
    const mini = makeNode("mini", fs);
    await mini.holds.tick();
    at(10_000);
    await mini.holds.releaseAll({ restart: true });
    for (const identity of IDENTITIES) expect(holdUntilOf(identity)).toBe(Date.now() + 30_000);
    expect(mini.events.filter((event) => event.type === "holds.released").every((event) => event.msg.includes("for a restart"))).toBe(true);

    const second = new FakeFirestore();
    const stopper = makeNode("mini", second);
    await stopper.holds.tick();
    at(20_000);
    await stopper.holds.releaseAll();
    expect(Date.parse(second.docs.get(HOLD_PATH("anon"))!.data["holdUntil"] as string)).toBe(Date.now());
  });

  it("a mini restart with linuxbox standing by and prefer {anon: mini}: the mini comes back inside the 30 s and keeps anon, with no wait; linuxbox never takes it", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    linuxbox.prefer["anon"] = "mini";
    beat("mini", 0);
    await run(0, 10, [mini, linuxbox]);
    expect(mini.holds.usable("anon")).toBe(true);
    // The restart: released for 30 s, the mini's heartbeat last seen at 10 s.
    beat("mini", 10_000);
    await mini.holds.releaseAll({ restart: true });
    // linuxbox looks over the next 40 s: the mini's heartbeat is fresh, the hold is not yet over, and it takes nothing.
    await run(15, 50, [linuxbox]);
    expect(linuxbox.holds.held("anon")).toBe(false);
    expect(docOf("anon")["holder"]).toBe("mini");
    // The restarted daemon (a new process, no memory) is back at 40 s and takes its own name at once.
    at(40_000);
    const back = makeNode("mini", fs);
    await back.holds.tick();
    expect(back.holds.held("anon")).toBe(true);
    expect(back.holds.usable("anon")).toBe(true);
    expect(back.events.find((event) => event.type === "holds.taken" && event.msg.startsWith("anon:"))?.msg).toContain("again");
    await run(45, 200, [back, linuxbox], ["mini"]);
    expect(linuxbox.holds.held("anon")).toBe(false);
    expect(docOf("anon")["holder"]).toBe("mini");
  });

  it("without a preference, a restart's 30 s still keeps a fresh standby from taking, and a real stop does not", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    await run(0, 10, [mini, linuxbox]);
    await mini.holds.releaseAll({ restart: true });
    await run(15, 36, [linuxbox]);
    expect(linuxbox.holds.held("anon")).toBe(false);
    const back = makeNode("mini", fs);
    at(37_000);
    await back.holds.tick();
    expect(back.holds.usable("anon")).toBe(true);

    const other = new FakeFirestore();
    fs = other;
    const stopped = makeNode("mini", other);
    const waiting = makeNode("linuxbox", other);
    await run(0, 10, [stopped, waiting]);
    await stopped.holds.releaseAll();
    await run(15, 50, [waiting]);
    expect(waiting.holds.held("anon")).toBe(true);
  });

  it("the mini dead for 3 minutes: linuxbox takes anon once the mini's heartbeat is older than 120 s, and not before", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    linuxbox.prefer["anon"] = "mini";
    beat("mini", 0);
    await run(0, 5, [mini, linuxbox]);
    expect(mini.holds.held("anon")).toBe(true);
    // The mini dies at 5 s: no more ticks, no more beats. Its hold ends at about 120 s; its heartbeat is stale after 125 s.
    let tookAt: number | null = null;
    for (let s = 10; s <= 200; s += 5) {
      at(s * 1000);
      await linuxbox.holds.tick();
      if (tookAt === null && linuxbox.holds.held("anon")) tookAt = s;
    }
    expect(tookAt).not.toBeNull();
    expect(tookAt!).toBeGreaterThan(125);
    expect(tookAt!).toBeLessThanOrEqual(160);
    expect(docOf("anon")["holder"]).toBe("linuxbox");
    expect(linuxbox.events.find((event) => event.type === "holds.taken")?.msg).toContain("from mini");
  });

  it("the mini back fresh: linuxbox hands anon back after 60 s of its beats, the mini takes it, and nothing flaps", async () => {
    const mini = makeNode("mini", fs);
    const linuxbox = makeNode("linuxbox", fs);
    linuxbox.prefer["anon"] = "mini";
    mini.prefer["anon"] = "mini";
    beat("mini", 0);
    await run(0, 5, [mini, linuxbox]);
    for (let s = 10; s <= 200; s += 5) {
      at(s * 1000);
      await linuxbox.holds.tick();
    }
    expect(linuxbox.holds.held("anon")).toBe(true);
    // The mini is back and beating from 200 s. linuxbox hands back no sooner than 60 s of beats.
    let handedAt: number | null = null;
    for (let s = 205; s <= 420; s += 5) {
      at(s * 1000);
      beat("mini", s * 1000);
      await mini.holds.tick();
      await linuxbox.holds.tick();
      if (handedAt === null && linuxbox.events.some((event) => event.type === "holds.released" && event.msg.includes("handed back"))) handedAt = s;
    }
    expect(handedAt).not.toBeNull();
    expect(handedAt!).toBeGreaterThanOrEqual(200 + 60);
    expect(handedAt!).toBeLessThanOrEqual(200 + 60 + 40);
    // The mini holds it now, and linuxbox, which looks at the mini's fresh heartbeat, does not take it again over the next minutes.
    expect(mini.holds.held("anon")).toBe(true);
    expect(docOf("anon")["holder"]).toBe("mini");
    for (let s = 425; s <= 700; s += 5) {
      at(s * 1000);
      beat("mini", s * 1000);
      await mini.holds.tick();
      await linuxbox.holds.tick();
    }
    expect(docOf("anon")["holder"]).toBe("mini");
    expect(linuxbox.holds.held("anon")).toBe(false);
    expect(linuxbox.events.filter((event) => event.type === "holds.taken" && event.msg.startsWith("anon:"))).toHaveLength(1);
    expect(linuxbox.events.filter((event) => event.type === "holds.released" && event.msg.startsWith("anon:"))).toHaveLength(1);
    expect(mini.events.filter((event) => event.type === "holds.taken" && event.msg.startsWith("anon:")).length).toBe(2);
  });

  it("a preferred node that is fresh but not holding keeps linuxbox from taking, and the status says what the preference is and whether it is alive", async () => {
    const linuxbox = makeNode("linuxbox", fs);
    linuxbox.prefer["anon"] = "mini";
    await run(0, 60, [linuxbox], ["mini"]);
    expect(linuxbox.holds.held("anon")).toBe(false);
    expect(linuxbox.holds.status().identities["anon"]).toMatchObject({ prefer: "mini", preferredAlive: true, held: false });
    expect(linuxbox.holds.status().identities["gsearch"]).toMatchObject({ prefer: null, preferredAlive: null, held: true });
  });
});

describe("a hand-back waits while the identity is in use, and starts nothing new meanwhile (card R1j, contract §11.5)", () => {
  const docOf = (identity: string) => fs.docs.get(HOLD_PATH(identity))!.data;
  const gateFor = (node: Node) => makeClaimGate({ holds: node.holds, registry: node.registry, publishes: () => true });
  const fetchDoc = { id: "r1", route: "fetch", body: { url: "https://example.com/" } } as never;
  const waiting = (node: Node, identity = "anon") => node.events.filter((event) => event.type === "holds.handback_waiting" && event.msg.startsWith(`${identity}:`));
  const given = (node: Node, identity = "anon") => node.events.filter((event) => event.type === "holds.handback_given" && event.msg.startsWith(`${identity}:`));
  const released = (node: Node, identity = "anon") => node.events.filter((event) => event.type === "holds.released" && event.msg.includes("handed back") && event.msg.startsWith(`${identity}:`));

  /** linuxbox holds `identities` from 0 s; the mini, preferred, beats from 200 s. Returns after 200 s. */
  async function backAt200(identities: string[] = IDENTITIES, preferred: string[] = identities) {
    const mini = makeNode("mini", fs, true, identities);
    const linuxbox = makeNode("linuxbox", fs, true, identities);
    for (const identity of preferred) {
      linuxbox.prefer[identity] = "mini";
      mini.prefer[identity] = "mini";
    }
    for (let s = 0; s <= 200; s += 5) {
      at(s * 1000);
      await linuxbox.holds.tick();
    }
    for (const identity of identities) expect(linuxbox.holds.held(identity)).toBe(true);
    return { mini, linuxbox };
  }
  /** From `from` to `to` seconds, the mini beating and both ticking every 5 s. */
  async function run(from: number, to: number, nodes: Node[]) {
    for (let s = from; s <= to; s += 5) {
      at(s * 1000);
      beat("mini", s * 1000);
      for (const node of nodes) await node.holds.tick();
    }
  }

  it("waits while something runs on it, says so once, claims nothing new on it, and gives it in the tick after it is idle, with the minutes", async () => {
    const { mini, linuxbox } = await backAt200(IDENTITIES, ["anon"]);
    expect(gateFor(linuxbox)(fetchDoc)).toBe(true);
    linuxbox.busy.add("anon");
    await run(205, 400, [mini, linuxbox]);
    // Past the 60 s of beats and well before 10 minutes: not handed back, still held, still renewing.
    expect(released(linuxbox)).toEqual([]);
    expect(linuxbox.holds.held("anon")).toBe(true);
    expect(docOf("anon")["holder"]).toBe("linuxbox");
    expect(waiting(linuxbox)).toHaveLength(1);
    expect(waiting(linuxbox)[0]!.msg).toMatch(/^anon: mini is back/);
    // Nothing new is claimed on it (a request using it stays for the preferred node); a request that uses another identity still is.
    expect(linuxbox.holds.handingOver("anon")).toBe(true);
    expect(gateFor(linuxbox)(fetchDoc)).toBe(false);
    expect(linuxbox.holds.handingOver("gsearch")).toBe(false);
    expect(gateFor(linuxbox)({ id: "r2", route: "search", body: { q: "x" } } as never)).toBe(true);
    // Idle now: the next tick gives it, once, and the event says how long it waited.
    linuxbox.busy.delete("anon");
    await run(405, 410, [mini, linuxbox]);
    expect(released(linuxbox)).toHaveLength(1);
    expect(given(linuxbox)).toHaveLength(1);
    expect(given(linuxbox)[0]!.msg).toMatch(/after waiting 2 minute\(s\)/);
    expect(linuxbox.holds.handingOver("anon")).toBe(false);
    expect(docOf("anon")["holder"]).toBe("linuxbox");
    await run(415, 460, [mini, linuxbox]);
    expect(mini.holds.held("anon")).toBe(true);
    expect(waiting(linuxbox)).toHaveLength(1);
  });

  it("a hand-back that finds the identity idle is as before: no waiting, no `given` event", async () => {
    const { mini, linuxbox } = await backAt200();
    await run(205, 300, [mini, linuxbox]);
    expect(released(linuxbox)).toHaveLength(1);
    expect(waiting(linuxbox)).toEqual([]);
    expect(given(linuxbox)).toEqual([]);
  });

  it("is given after 10 minutes however busy it still is, and the events say so", async () => {
    const { mini, linuxbox } = await backAt200();
    linuxbox.busy.add("anon");
    const start = 205;
    await run(start, 200 + 60 + HANDBACK_WAIT_MS / 1000 - 10, [mini, linuxbox]);
    expect(released(linuxbox)).toEqual([]);
    await run(200 + 60 + HANDBACK_WAIT_MS / 1000 - 5, 200 + 60 + HANDBACK_WAIT_MS / 1000 + 30, [mini, linuxbox]);
    expect(released(linuxbox)).toHaveLength(1);
    expect(given(linuxbox)[0]!.msg).toMatch(/after waiting 10 minute\(s\)/);
  });

  /** Card HB2: the mini beating, both ticking every `step` seconds, from `from` to `to`. */
  async function runBy(from: number, to: number, step: number, nodes: Node[]) {
    for (let s = from; s <= to; s += step) {
      at(s * 1000);
      beat("mini", s * 1000);
      for (const node of nodes) await node.holds.tick();
    }
  }

  it("HB2: a page job's hand-back waits for the run well past 10 minutes, the mini does not start the page meanwhile, and it is given when the run ends", async () => {
    const { mini, linuxbox } = await backAt200(["job-front-page"]);
    linuxbox.busy.add("job-front-page");
    await runBy(205, 200 + 60 + 30 * 60, 15, [mini, linuxbox]);
    expect(released(linuxbox, "job-front-page")).toEqual([]);
    expect(linuxbox.holds.held("job-front-page")).toBe(true);
    // Whole time: the mini's gate for the page says another node holds it (its runner starts nothing), linuxbox's lets its own run go on.
    expect(jobBlock(mini.holds, "front-page", "mini", Date.now())).toMatch(/held by linuxbox/);
    expect(jobBlock(linuxbox.holds, "front-page", "linuxbox", Date.now())).toBeNull();
    linuxbox.busy.delete("job-front-page");
    await runBy(200 + 60 + 30 * 60 + 15, 200 + 60 + 30 * 60 + 60, 15, [mini, linuxbox]);
    expect(released(linuxbox, "job-front-page")).toHaveLength(1);
    expect(given(linuxbox, "job-front-page")[0]!.msg).toMatch(/after waiting (29|30) minute\(s\)/);
    expect(mini.holds.held("job-front-page")).toBe(true);
    // The mini waits out a job's takeover (30 s more), then the page is its own again.
    await runBy(200 + 60 + 30 * 60 + 75, 200 + 60 + 30 * 60 + 150, 15, [mini, linuxbox]);
    expect(jobBlock(mini.holds, "front-page", "mini", Date.now())).toBeNull();
    expect(jobBlock(linuxbox.holds, "front-page", "linuxbox", Date.now())).toMatch(/held by mini/);
  });

  it("HB4: a preferred node whose heartbeat flaps doesn't start the 45 minutes again; one that was away for more than ten does", async () => {
    for (const [awayS, givenAtMin] of [[240, 45], [900, null]] as const) {
      fs = new FakeFirestore();
      const { mini, linuxbox } = await backAt200(["job-front-page"]);
      linuxbox.busy.add("job-front-page");
      await run(205, 1_400, [mini, linuxbox]);
      expect(waiting(linuxbox, "job-front-page")).toHaveLength(1);
      // Nothing is waited for while it is away; then it is back.
      for (let s = 1_405; s < 1_400 + awayS; s += 5) {
        at(s * 1000);
        await linuxbox.holds.tick();
      }
      expect(linuxbox.holds.handingOver("job-front-page")).toBe(false);
      await run(1_400 + awayS, 265 + 45 * 60 + 30, [mini, linuxbox]);
      expect(given(linuxbox, "job-front-page").map((e) => Number(/after waiting (\d+)/.exec(e.msg)![1]))).toEqual(givenAtMin === null ? [] : [givenAtMin]);
    }
  });

  it("HB2: a page job that never ends is given at its own bound (45 minutes), so the mini is never left without its work", async () => {
    const { mini, linuxbox } = await backAt200(["job-localnews"]);
    linuxbox.busy.add("job-localnews");
    const bound = PAGE_JOB_HANDBACK_CAP_MS / 1000;
    await runBy(205, 200 + 60 + bound - 30, 15, [mini, linuxbox]);
    expect(released(linuxbox, "job-localnews")).toEqual([]);
    await runBy(200 + 60 + bound - 15, 200 + 60 + bound + 60, 15, [mini, linuxbox]);
    expect(released(linuxbox, "job-localnews")).toHaveLength(1);
    expect(given(linuxbox, "job-localnews")[0]!.msg).toMatch(/after waiting 4[5-6] minute\(s\)/);
  });

  it("HB2: a download's hand-back waits for the route past 10 minutes and is given at abcd's own deadline, not before", async () => {
    const { mini, linuxbox } = await backAt200(["abcd-video"]);
    linuxbox.busy.add("abcd-video");
    const bound = VIDEO_HANDBACK_CAP_MS / 1000;
    await runBy(205, 200 + 60 + bound - 60, 30, [mini, linuxbox]);
    expect(released(linuxbox, "abcd-video")).toEqual([]);
    expect(linuxbox.holds.held("abcd-video")).toBe(true);
    await runBy(200 + 60 + bound - 30, 200 + 60 + bound + 90, 30, [mini, linuxbox]);
    expect(released(linuxbox, "abcd-video")).toHaveLength(1);
  });

  it("HB2: each kind's bound, and the common one for the rest", () => {
    expect(handbackCapMs("job-front-page")).toBe(PAGE_JOB_HANDBACK_CAP_MS);
    expect(handbackCapMs("job-localnews")).toBe(PAGE_JOB_HANDBACK_CAP_MS);
    expect(handbackCapMs("job-payments")).toBe(PAYMENTS_JOB_HANDBACK_CAP_MS);
    // Card BT1: the readings job carries the hermes battery's runs (23.1 minutes at the longest).
    expect(handbackCapMs("job-seats-reading")).toBe(SEATS_READING_JOB_HANDBACK_CAP_MS);
    expect(handbackCapMs("abcd-video")).toBe(VIDEO_HANDBACK_CAP_MS);
    expect(handbackCapMs("home-archive")).toBe(ARCHIVE_JOB_HANDBACK_CAP_MS);
    for (const identity of ["anon", "gsearch", "iarchive", "seat-chatgpt", "job-feeds", "job-bmoretgif"]) expect(handbackCapMs(identity)).toBe(HANDBACK_WAIT_MS);
    // 60 min deadline + the route's slack + 2; 6 h run + the child's stop + the slack + 2.
    expect(VIDEO_HANDBACK_CAP_MS).toBe(60 * 60_000 + 90_000 + 120_000);
    expect(ARCHIVE_JOB_HANDBACK_CAP_MS).toBe(6 * 3600_000 + 70_000 + 90_000 + 120_000);
  });

  it("is not given while a book is lent on the Archive's account, however long, and is given when it is closed", async () => {
    const { mini, linuxbox } = await backAt200(["anon", "iarchive"]);
    const loan = linuxbox.registry.store.addIaLoan("someitem", "r", BASE + 200_000, BASE + 200_000 + 3_600_000);
    await run(205, 200 + 60 + HANDBACK_WAIT_MS / 1000 + 600, [mini, linuxbox]);
    expect(released(linuxbox, "iarchive")).toEqual([]);
    expect(linuxbox.holds.held("iarchive")).toBe(true);
    expect(linuxbox.holds.handingOver("iarchive")).toBe(true);
    expect(waiting(linuxbox, "iarchive")).toHaveLength(1);
    // The other identity was not in use: it went back at once.
    expect(released(linuxbox)).toHaveLength(1);
    linuxbox.registry.store.updateIaLoan(loan, { state: "returned", endedAt: BASE + 1_500_000 });
    await run(1_295, 1_310, [mini, linuxbox]);
    expect(released(linuxbox, "iarchive")).toHaveLength(1);
    expect(given(linuxbox, "iarchive")).toHaveLength(1);
  });

  it("the wait ends if the preferred node goes quiet, and its clock begins again with the next hand-back", async () => {
    const { mini, linuxbox } = await backAt200();
    linuxbox.busy.add("anon");
    await run(205, 300, [mini, linuxbox]);
    expect(linuxbox.holds.handingOver("anon")).toBe(true);
    // The mini's heartbeat stops: after 120 s it is not alive, nothing is waiting, and linuxbox goes on as the holder.
    for (let s = 305; s <= 480; s += 5) {
      at(s * 1000);
      await linuxbox.holds.tick();
    }
    expect(linuxbox.holds.handingOver("anon")).toBe(false);
    expect(gateFor(linuxbox)(fetchDoc)).toBe(true);
    expect(linuxbox.holds.held("anon")).toBe(true);
    expect(given(linuxbox)).toEqual([]);
  });
});
