/**
 * Card P3b (the manager's ruling on card P3): a holder signed out of a site profile for more than 5 minutes releases it to a signed-in live peer,
 * and otherwise keeps it. "Signed in" is said, never assumed: a peer's heartbeat names the identity in `signedIn`. Two nodes and the fake Firestore
 * of card R1; no Chrome runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds, RELEASE_WAIT_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { awarenessDocument } from "../src/api/awareness.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";
import { pendingChallengeFor } from "../src/challenge/pending.ts";
import { refusalOf } from "../src/iarchive/cdp-reader.ts";

const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const MIN = 60_000;
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const LOGIN = "https://www.tapesearch.com/auth/login";

const TAPESEARCH = {
  id: "tapesearch", class: "subs", cdp_port: 7713, domains: ["tapesearch.com"], login: "google",
  keepalive: { every: "5d", url: "https://www.tapesearch.com/search", signed_in_when: "text=Sign out", calibrated: true },
};
const IARCHIVE = { id: "iarchive", class: "subs", cdp_port: 7741, domains: ["archive.org"], login: "google", reachable_by_consumers: false };
const GSEARCH = { id: "gsearch", class: "subs", cdp_port: 7739, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };

interface Node {
  name: string;
  registry: Registry;
  holds: Holds;
  state: RegistryHoldState;
  /** What the runner the registry does not see says. */
  runner: { busy: boolean };
}

let fs: FakeFirestore;

function makeNode(name: string, ids: string[] = ["tapesearch"], prefer: Record<string, string> = {}, profiles: object[] = [TAPESEARCH]): Node {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles = [doc.profiles[0], ...profiles];
  doc.holds = { enabled: true, identities: ["anon", ...ids], prefer: Object.fromEntries(ids.map((id) => [id, "mini"])), peers: ["mini", "linuxbox"] };
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const runner = { busy: false };
  const state = new RegistryHoldState({ registry, busy: () => runner.busy });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => config.holds.identities,
    prefer: () => prefer,
    peers: () => config.holds.peers,
    record: (event) => registry.record(event),
  });
  registry.setHolds(holds);
  return { name, registry, holds, state, runner };
}

/** The last keep-alive on the profile saw the session work, now. */
const sawIt = (node: Node, id = "tapesearch", result: "ok" | "login_required" = "ok") =>
  node.registry.store.setKeepalive({ profile: id, mode: "interval", last_at: new Date().toISOString(), last_result: result, next_at: null, expires_at: null });
const signOut = (node: Node, id = "tapesearch") => {
  node.registry.raiseChallenge({ profile: id, kind: "login", url: LOGIN, reason: "signed out", during: "keepalive" });
};
/** The owner signs in, and the next keep-alive (a second later) sees it. */
const signIn = (node: Node, id = "tapesearch") => {
  for (const row of node.registry.store.openChallenges(id)) if (row.kind === "login") node.registry.store.resolveChallenge(row.id, "cleared" as never);
  vi.setSystemTime(Date.now() + 1000);
  sawIt(node, id);
};

const publish = (node: Node) => fs.setHeartbeat("owner", node.name, { lastSeen: new Date(), ...node.holds.heartbeatFields() });

let clock = 0;
/** Both nodes beat and tick every 15 s for `ms`. */
async function run(nodes: Node[], ms: number) {
  for (const end = clock + ms; clock < end; ) {
    clock += 15_000;
    at(clock);
    for (const node of nodes) {
      publish(node);
      await node.holds.tick();
    }
  }
}

const doc = (id = "tapesearch") => fs.docs.get(`users/owner/bridge/v1/holds/${id}`)?.data;
const holder = (id = "tapesearch") => doc(id)?.["holder"] ?? null;
const releases = (node: Node) => node.registry.status().events.filter((event) => event.type === "holds.released_signed_out");

/** The mini holds, linuxbox stands by signed in; a minute has passed. */
async function pair(prefer: Record<string, string> = {}) {
  const mini = makeNode("mini", ["tapesearch"], prefer);
  const linuxbox = makeNode("linuxbox", ["tapesearch"], prefer);
  sawIt(mini);
  sawIt(linuxbox);
  publish(linuxbox);
  await run([mini, linuxbox], MIN);
  return { mini, linuxbox };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  clock = 0;
  fs = new FakeFirestore();
});
afterEach(() => vi.useRealTimers());

describe("a holder signed out for more than 5 minutes releases to a signed-in live peer", () => {
  it("not before; then once, with one event, by the ordinary release, the counts going with it", async () => {
    const { mini, linuxbox } = await pair();
    const visit = Date.now();
    mini.registry.recordNavigation("tapesearch", "https://www.tapesearch.com/search", visit);
    signOut(mini);
    await run([mini, linuxbox], 5 * MIN);
    expect(holder()).toBe("mini");
    expect(releases(mini)).toEqual([]);
    await run([mini, linuxbox], MIN);
    expect(holder()).toBe("linuxbox");
    expect(releases(mini).map((event) => event.msg)).toEqual(["tapesearch: signed out here for 5 minutes and linuxbox is signed in; released to it; this node no longer uses it"]);
    expect(mini.holds.held("tapesearch")).toBe(false);
    expect(Object.keys(doc()!).sort()).toEqual(["breaker", "counts", "holdUntil", "holder", "pauses", "updatedAt"]);
    expect(linuxbox.registry.pacer("tapesearch").timestamps).toContain(visit);
    await run([mini, linuxbox], 20 * MIN);
    expect(holder()).toBe("linuxbox");
    expect(releases(mini)).toHaveLength(1);
  });

  it("the heartbeat names in signedIn only what the node has seen work", async () => {
    const node = makeNode("linuxbox");
    const signedIn = () => node.holds.heartbeatFields()["signedIn"];
    expect(signedIn()).toEqual([]); // never looked: no wall, and no claim
    sawIt(node, "tapesearch", "login_required");
    expect(signedIn()).toEqual([]);
    sawIt(node);
    expect(signedIn()).toEqual(["tapesearch"]);
    at(10 * 24 * 60 * MIN + 1000);
    expect(signedIn()).toEqual([]); // older than two keep-alive intervals
    sawIt(node);
    vi.setSystemTime(Date.now() + 1000);
    signOut(node);
    expect(signedIn()).toEqual([]);
    // A wall the sweep abandoned leaves no open wall, and still is not a sign-in: only a later `ok` is found signed in.
    for (const row of node.registry.store.openChallenges("tapesearch")) node.registry.store.resolveChallenge(row.id, "abandoned" as never);
    // Card SO1: and it is still signed out here, which the node says (it did not before: the knowledge went with the card).
    expect(node.holds.heartbeatFields()).toMatchObject({ signedOut: ["tapesearch"], signedIn: [] });

    // No calibrated marker: never claimed.
    const unmarked = makeNode("linuxbox", ["iarchive"], {}, [IARCHIVE]);
    sawIt(unmarked, "iarchive");
    expect(unmarked.holds.heartbeatFields()["signedIn"]).toEqual([]);
    const loose = makeNode("linuxbox", ["tapesearch"], {}, [{ ...TAPESEARCH, keepalive: { ...TAPESEARCH.keepalive, calibrated: false } }]);
    sawIt(loose);
    expect(loose.holds.heartbeatFields()["signedIn"]).toEqual([]);
  });

  it("doubt keeps the hold: never signed in, an older build, stale, silent, or both lists naming it", async () => {
    const doubts: Array<Record<string, unknown> | "never" | null> = [
      "never",
      { signedOut: [] },
      { signedOut: [], signedIn: [] },
      { signedIn: ["tapesearch"] },
      { signedOut: ["tapesearch"], signedIn: ["tapesearch"] },
      { lastSeen: new Date(BASE - 121_000), signedOut: [], signedIn: ["tapesearch"] },
      null,
    ];
    for (const doubt of doubts) {
      fs = new FakeFirestore();
      at(0);
      clock = 0;
      const mini = makeNode("mini");
      const linuxbox = makeNode("linuxbox");
      await run([mini], MIN);
      signOut(mini);
      for (let i = 0; i < 40; i++) {
        at(clock + 15_000);
        if (doubt === "never") publish(linuxbox);
        else if (doubt) fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), ...doubt });
        await run([mini], 15_000);
      }
      expect(holder(), JSON.stringify(doubt)).toBe("mini");
      expect(mini.holds.held("tapesearch")).toBe(true);
      expect(releases(mini)).toEqual([]);
    }
  });

  it("the preferred node does not take it straight back, gets it back once signed in, and the two do not flap", async () => {
    const { mini, linuxbox } = await pair({ tapesearch: "mini" });
    const takeovers = () => [mini, linuxbox].map((node) => node.holds.status().identities["tapesearch"]!.takeovers);
    signOut(mini);
    await run([mini, linuxbox], 6 * MIN);
    expect(holder()).toBe("linuxbox");
    await run([mini, linuxbox], 20 * MIN);
    expect(holder()).toBe("linuxbox");
    expect(takeovers()).toEqual([1, 1]);

    signIn(mini);
    await run([mini, linuxbox], 3 * MIN);
    expect(holder()).toBe("mini");

    signOut(linuxbox); // the standby: nothing moves
    await run([mini, linuxbox], 20 * MIN);
    expect(holder()).toBe("mini");
    signOut(mini); // both: nobody releases
    await run([mini, linuxbox], 20 * MIN);
    expect(holder()).toBe("mini");
    expect(mini.holds.held("tapesearch")).toBe(true);
    expect(releases(mini)).toHaveLength(1);

    signIn(linuxbox); // the holder has been out for long already
    await run([mini, linuxbox], 2 * MIN);
    expect(holder()).toBe("linuxbox");
    signIn(mini);
    await run([mini, linuxbox], 3 * MIN);
    expect(holder()).toBe("mini");
    await run([mini, linuxbox], 20 * MIN);
    expect(takeovers()).toEqual([3, 2]);
    expect([releases(mini).length, releases(linuxbox).length]).toEqual([2, 0]);
  });

  it("5 minutes without a break: a sign-in starts them again", async () => {
    const { mini, linuxbox } = await pair();
    signOut(mini);
    await run([mini, linuxbox], 4 * MIN);
    signIn(mini);
    await run([mini, linuxbox], MIN);
    signOut(mini);
    await run([mini, linuxbox], 4 * MIN);
    expect(holder()).toBe("mini");
    await run([mini, linuxbox], 2 * MIN);
    expect(holder()).toBe("linuxbox");
  });

  it("waits for a request in flight, a live view, his hand-off, a sign-in and the runner", async () => {
    const holds: Array<[string, (node: Node) => () => void]> = [
      ["a request", (node) => { const work = node.registry.activity.begin("fetch", "tapesearch"); return () => node.registry.activity.end(work); }],
      ["a live view", (node) => { node.registry.liveViewAttached("tapesearch"); return () => node.registry.liveViewDetached("tapesearch"); }],
      ["a hand-off", (node) => { const spy = vi.spyOn(node.registry, "handoff").mockReturnValue({} as never); return () => spy.mockRestore(); }],
      ["a sign-in", (node) => { const spy = vi.spyOn(node.registry, "signInRunning").mockReturnValue(true); return () => spy.mockRestore(); }],
      ["the runner", (node) => { node.runner.busy = true; return () => { node.runner.busy = false; }; }],
    ];
    for (const [what, start] of holds) {
      fs = new FakeFirestore();
      at(0);
      clock = 0;
      const { mini, linuxbox } = await pair();
      signOut(mini);
      const end = start(mini);
      await run([mini, linuxbox], 15 * MIN);
      expect(holder(), what).toBe("mini");
      expect(mini.holds.held("tapesearch"), what).toBe(true);
      end();
      await run([mini, linuxbox], 3 * MIN);
      expect(holder(), what).toBe("linuxbox");
    }
  });

  it("a request that starts while the peer is being asked stops the release", async () => {
    const { mini, linuxbox } = await pair();
    signOut(mini);
    await run([mini, linuxbox], 5 * MIN);
    const read = fs.docs.get.bind(fs.docs);
    const spy = vi.spyOn(fs.docs, "get").mockImplementation((key: string) => {
      if (key.endsWith("/heartbeat")) mini.runner.busy = true;
      return read(key);
    });
    await run([mini, linuxbox], 2 * MIN);
    expect(holder()).toBe("mini");
    expect(releases(mini)).toEqual([]);
    spy.mockRestore();
  });

  /** Released, and the peer is not there to take it after all. */
  async function released() {
    const nodes = await pair({ tapesearch: "mini" });
    signOut(nodes.mini);
    publish(nodes.linuxbox);
    while (releases(nodes.mini).length === 0) {
      at((clock += 15_000));
      publish(nodes.linuxbox);
      publish(nodes.mini);
      await nodes.mini.holds.tick();
    }
    expect(nodes.mini.holds.held("tapesearch")).toBe(false);
    return nodes;
  }

  it("the peer signs out after the release: whoever reads next takes it, and somebody holds it", async () => {
    const { mini, linuxbox } = await released();
    signOut(linuxbox);
    await run([mini, linuxbox], MIN);
    expect([mini, linuxbox].filter((node) => node.holds.held("tapesearch"))).toHaveLength(1);
  });

  it("the peer goes away after the release: the node that released takes it back within two minutes, and tries again 5 minutes later", async () => {
    const { mini } = await released();
    const gone = clock;
    await run([mini], RELEASE_WAIT_MS - 30_000);
    expect(mini.holds.held("tapesearch")).toBe(false); // its last heartbeat still says signed in
    while (!mini.holds.held("tapesearch")) await run([mini], 15_000);
    expect(clock - gone).toBeLessThanOrEqual(RELEASE_WAIT_MS + 30_000);
    await run([mini], 10 * MIN);
    expect(releases(mini)).toHaveLength(1);
  });

  it("gsearch goes to a signed-in peer as a site profile does, and a config without a site profile publishes no signedIn", async () => {
    const mini = makeNode("mini", ["gsearch"], {}, [GSEARCH]);
    await run([mini], MIN);
    signOut(mini, "gsearch");
    for (let i = 0; i < 40; i++) {
      at(clock + 15_000);
      fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), signedOut: [], signedIn: ["gsearch", "anon"] });
      await run([mini], 15_000);
    }
    expect(releases(mini)).toHaveLength(1);
    const bare = makeNode("linuxbox", ["anon"], {}, []);
    expect(Object.keys(bare.holds.heartbeatFields()).sort()).toEqual(["governs", "prefer", "signedOut", "standbyPauses", "standbyUse"]);
  });
});

/* ---------- card SO1: signed out stays known after its card is abandoned ---------- */

const DAY = 24 * 60 * MIN;
let port = 7750;
const profileBlock = (id: string, extra: object) => ({ id, class: "subs", cdp_port: port++, domains: [`${id}-site.org`], login_urls: [`https://${id}-site.org/login*`], ...extra });
const SIGN_IN = { secrets: { account_email: "env:SO1_EMAIL", account_password: "env:SO1_PASSWORD" } };
const SO1_PROFILES = [
  profileBlock("google", { login: "google", keepalive: { every: "5d", url: "https://myaccount.google.com/" }, sites: [{ id: "runpod", domains: ["runpod.io"], keepalive: { every: "5d", url: "https://console.runpod.io/", calibrated: false } }] }),
  profileBlock("social-linkedin", { sign_in: { recipe: "linkedin" }, ...SIGN_IN, keepalive: { every: "3d", url: "https://www.linkedin.com/feed/", signed_in_when: 'role=button[name="Me"]', calibrated: true } }),
  profileBlock("social-instagram", { sign_in: { recipe: "instagram" }, ...SIGN_IN, keepalive: { every: "3d", url: "https://www.instagram.com/", signed_in_when: "text=Home", calibrated: true } }),
  profileBlock("newyorker", { sign_in: { recipe: "condenast", params: { home: "https://www.newyorker.com/" } }, keepalive: { every: "5d", url: "https://www.newyorker.com/" } }),
  profileBlock("wired", { sign_in: { recipe: "condenast" }, keepalive: { every: "5d", url: "https://www.wired.com/" } }),
];
const SO1_IDS = SO1_PROFILES.map((p) => p.id);

/** What the mini's store holds for a profile whose session lapsed `ago` ago: the keep-alive that said login_required, its login card, closed as abandoned a day later, and the sign-in attempt that failed. */
function lapsed(node: Node, id: string, ago = 3 * DAY) {
  const store = node.registry.store;
  const now = Date.now();
  // The rows are written on a clock set back: a card asks its hold's tick at once (`urgent`), which must not run on that clock.
  const urgent = vi.spyOn(node.holds, "urgent").mockImplementation(() => undefined);
  vi.setSystemTime(now - ago);
  store.setKeepalive({ profile: id, mode: "interval", last_at: new Date().toISOString(), last_result: "login_required", next_at: null, expires_at: null });
  const card = node.registry.raiseChallenge({ profile: id, kind: "login", url: `https://${id}.example.com/login`, reason: "signed out", during: "keepalive" });
  if (id !== "google") {
    store.recordSignInAttempt(id, null);
    store.noteSignInFailure(id, "the sign-in needs a code");
  }
  vi.setSystemTime(now - ago + DAY);
  store.resolveChallenge(card.id, "abandoned");
  vi.setSystemTime(now);
  urgent.mockRestore();
  return card;
}

describe("a profile whose card was abandoned is still signed out here (card SO1)", () => {
  const so1 = () => makeNode("mini", SO1_IDS, {}, SO1_PROFILES);

  it("the five as they stand in the mini's store: signed out, named in the heartbeat, on the card with the date, and nothing new raised", async () => {
    const mini = so1();
    const cards = Object.fromEntries(SO1_IDS.map((id) => [id, lapsed(mini, id)]));
    for (const id of SO1_IDS) {
      expect(mini.registry.store.openChallenges(id), id).toEqual([]);
      expect(mini.state.signedOut(id), id).toBe(true);
      expect(mini.state.signedIn(id), id).toBe(false);
      const status = mini.registry.status().profiles.find((profile) => profile.id === id)!;
      expect(status.signed_out, id).toEqual({ since: new Date(cards[id]!.detected_at).toISOString() });
    }
    expect((mini.holds.heartbeatFields()["signedOut"] as string[]).sort()).toEqual([...SO1_IDS].sort());
    expect(mini.registry.store.openChallenges()).toEqual([]);
  });

  it("is found signed in again by a good keep-alive, a card closed by his hand or by a recipe's success, and a later wall is a new lapse", () => {
    const mini = so1();
    for (const id of SO1_IDS) lapsed(mini, id);
    // A good keep-alive.
    sawIt(mini, "wired");
    expect(mini.state.signedOut("wired")).toBe(false);
    // The owner's hand-off, closed as signed in: the keep-alive row still says login_required (from before), the card's resolution is later.
    const card = mini.registry.raiseChallenge({ profile: "social-linkedin", kind: "login", url: "https://x/login", reason: "again", during: "keepalive" });
    expect(mini.state.signedOut("social-linkedin")).toBe(true);
    vi.setSystemTime(Date.now() + 1000);
    mini.registry.store.resolveChallenge(card.id, "human");
    expect(mini.state.signedOut("social-linkedin")).toBe(false);
    // A recipe's success closes its card as auto.
    const second = mini.registry.raiseChallenge({ profile: "newyorker", kind: "login", url: "https://x/login", reason: "again", during: "keepalive" });
    vi.setSystemTime(Date.now() + 1000);
    mini.registry.store.resolveChallenge(second.id, "auto");
    expect(mini.state.signedOut("newyorker")).toBe(false);
    // Signed out again later: a keep-alive that says so after the hand-off is a new lapse.
    vi.setSystemTime(Date.now() + 1000);
    sawIt(mini, "social-linkedin", "login_required");
    expect(mini.state.signedOut("social-linkedin")).toBe(true);
    // Still lapsed: the two nobody touched.
    expect(mini.state.signedOut("google")).toBe(true);
    expect(mini.state.signedOut("social-instagram")).toBe(true);
  });

  it("is only this node's own rows about a site profile: a library pass's row, a node that never signed in, the search account and anon are not", () => {
    const pass = { id: "bcpl", class: "subs", cdp_port: 7770, domains: ["wsj.com"], refresh: { recipe: "bcpl-wsj", margin: "2h" } };
    const mini = makeNode("mini", ["bcpl", "tapesearch"], {}, [pass, TAPESEARCH]);
    expect(mini.state.signedOut("tapesearch")).toBe(false);
    // The pass's state, adopted from the other node, never counts (its row is the pass's).
    mini.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: new Date().toISOString(), last_result: "login_required", next_at: null, expires_at: null });
    expect(mini.state.signedOut("bcpl")).toBe(false);
    const card = mini.registry.raiseChallenge({ profile: "bcpl", kind: "login", url: "https://x/login", reason: "a", during: "keepalive" });
    mini.registry.store.resolveChallenge(card.id, "abandoned");
    expect(mini.state.signedOut("bcpl")).toBe(false);
    expect(mini.state.signedOut("anon")).toBe(false);
    // A captcha card abandoned is not a sign-in lapse.
    const wall = mini.registry.raiseChallenge({ profile: "tapesearch", kind: "captcha", url: "https://x/c", reason: "a", during: "keepalive" });
    mini.registry.store.resolveChallenge(wall.id, "abandoned");
    expect(mini.state.signedOut("tapesearch")).toBe(false);
  });

  it("says since the earlier of the abandoned card and the keep-alive that said so, and a card closed by a handler is not a sign-in", () => {
    const mini = so1();
    const card = lapsed(mini, "wired", 3 * DAY);
    // The keep-alive says login_required again later (it keeps running); the lapse is known from the card.
    sawIt(mini, "wired", "login_required");
    expect(mini.registry.status().profiles.find((profile) => profile.id === "wired")!.signed_out).toEqual({ since: new Date(card.detected_at).toISOString() });
    // A card the handler closed after the keep-alive said login_required finds nobody signed in.
    const handled = so1();
    sawIt(handled, "wired", "login_required");
    const open = handled.registry.raiseChallenge({ profile: "wired", kind: "login", url: "https://x/login", reason: "a", during: "keepalive" });
    vi.setSystemTime(Date.now() + 1000);
    handled.registry.store.resolveChallenge(open.id, "handler");
    expect(handled.state.signedOut("wired")).toBe(true);
  });

  it("the awareness panel's row says it too, above the quiet rows, with no new notice raised", () => {
    const mini = so1();
    const before = mini.registry.store.openChallenges().length;
    const card = lapsed(mini, "wired", 3 * DAY);
    const rows = awarenessDocument(mini.registry).rows;
    expect(rows.find((row) => row.profile === "wired")!.challenge).toBe(`signed out since ${new Date(card.detected_at).toISOString().slice(0, 10)}; no attempt is open`);
    expect(rows.find((row) => row.profile === "newyorker")!.challenge).toBeNull();
    expect(rows[0]!.profile).toBe("wired");
    expect(mini.registry.store.openChallenges()).toHaveLength(before);
  });

  it("the card says it only with no card open, and an open one still says it as before", () => {
    const mini = so1();
    lapsed(mini, "wired");
    expect(mini.registry.status().profiles.find((profile) => profile.id === "wired")!.signed_out).toBeDefined();
    mini.registry.raiseChallenge({ profile: "wired", kind: "login", url: "https://x/login", reason: "again", during: "keepalive" });
    const status = mini.registry.status().profiles.find((profile) => profile.id === "wired")!;
    expect(status.signed_out).toBeUndefined();
    expect(mini.state.signedOut("wired")).toBe(true);
  });

  it("a signed-in peer gets the hold after 5 minutes, and gives it back once this node is signed in again and preferred", async () => {
    const mini = makeNode("mini", ["tapesearch"], { tapesearch: "mini" });
    const linuxbox = makeNode("linuxbox", ["tapesearch"], { tapesearch: "mini" });
    sawIt(mini);
    sawIt(linuxbox);
    publish(linuxbox);
    await run([mini, linuxbox], MIN);
    expect(holder()).toBe("mini");
    // The mini's session lapses and its card is closed as abandoned a day later: nothing is open, and nothing else says so.
    lapsed(mini, "tapesearch");
    // (the clock of the run is the test's own; the rows above only fix what the store holds)
    at(clock);
    expect(mini.registry.store.openChallenges("tapesearch")).toEqual([]);
    expect(mini.state.signedOut("tapesearch")).toBe(true);
    sawIt(linuxbox);
    await run([mini, linuxbox], 5 * MIN);
    expect(releases(mini)).toEqual([]);
    await run([mini, linuxbox], 2 * MIN);
    expect(holder()).toBe("linuxbox");
    expect(releases(mini)).toHaveLength(1);
    // Signed in again on the mini (a keep-alive that works), preferred: linuxbox hands it back after the usual minute and the mini takes it.
    await run([mini, linuxbox], MIN);
    sawIt(mini);
    expect(mini.state.signedIn("tapesearch")).toBe(true);
    await run([mini, linuxbox], 5 * MIN);
    expect(holder()).toBe("mini");
    expect(mini.holds.held("tapesearch")).toBe(true);
    expect(linuxbox.holds.held("tapesearch")).toBe(false);
  });
});

/* ---------- card SI1: a sign-in seen closes the card; an abandoned card alone is no mark for a profile with no keep-alive ---------- */

describe("a sign-in made by hand that no keep-alive reads (card SI1)", () => {
  const NO_KEEPALIVE = { id: "iarchive", class: "subs", cdp_port: 7770, domains: ["iarchive-site.org"], login_urls: ["https://iarchive-site.org/login*"] };
  const WITH_KEEPALIVE = { id: "kept", class: "subs", cdp_port: 7771, domains: ["kept-site.org"], login_urls: ["https://kept-site.org/login*"], keepalive: { every: "5d", url: "https://kept-site.org/" } };
  const node = () => makeNode("mini", ["iarchive", "kept"], {}, [NO_KEEPALIVE, WITH_KEEPALIVE]);
  const GOOGLE_PAGE = "https://accounts.google.com/v3/signin/identifier";
  const abandoned = (n: Node, id: string, url = `https://${id}-site.org/login`) => {
    const card = n.registry.raiseChallenge({ profile: id, kind: "login", url, reason: "signed out", during: "live" as never });
    n.registry.store.resolveChallenge(card.id, "abandoned");
    return card;
  };

  it("a card abandoned alone says nothing of a profile with no keep-alive; the same card still says it where a keep-alive reads the profile (card SO1 as it was)", () => {
    const n = node();
    abandoned(n, "iarchive");
    abandoned(n, "kept");
    expect(n.state.signedOut("iarchive")).toBe(false);
    expect(n.state.signedOut("kept")).toBe(true);
  });

  it("a keep-alive that read `login_required` is still a mark for a profile that has one, and a later `ok` cancels it", () => {
    const n = node();
    n.registry.store.setKeepalive({ profile: "kept", mode: "interval", last_at: new Date().toISOString(), last_result: "login_required", next_at: null, expires_at: null });
    expect(n.state.signedOut("kept")).toBe(true);
    n.registry.store.setKeepalive({ profile: "kept", mode: "interval", last_at: new Date(Date.now() + 1000).toISOString(), last_result: "ok", next_at: null, expires_at: null });
    expect(n.state.signedOut("kept")).toBe(false);
  });

  it("the Archive reader's page showing the profile signed in closes the login card raised on Google's page (closeLoginCardsAfterProof), as auto, and the profile is not signed out", () => {
    const n = node();
    const since = Date.now();
    const card = n.registry.raiseChallenge({ profile: "iarchive", kind: "login", url: GOOGLE_PAGE, reason: "a password field", during: "live" as never });
    expect(n.state.signedOut("iarchive")).toBe(true);
    // A card raised after the visit began is a later sighting of a page, and stays.
    expect(n.registry.closeLoginCardsAfterProof("iarchive", "the Archive reader's page showed the profile signed in", since - 10_000)).toEqual([]);
    expect(n.registry.closeLoginCardsAfterProof("iarchive", "the Archive reader's page showed the profile signed in", since + 10_000)).toEqual([card.id]);
    expect(n.registry.store.latestLoginChallenge("iarchive")?.resolution).toBe("auto");
    expect(n.state.signedOut("iarchive")).toBe(false);
  });

  it("an open login card on Google's page does not stand between the profile and archive.org, so the reader can run and give that proof; one on archive.org does", () => {
    const n = node();
    n.registry.raiseChallenge({ profile: "iarchive", kind: "login", url: GOOGLE_PAGE, reason: "a password field", during: "live" as never });
    expect(pendingChallengeFor(n.registry, "iarchive", "https://archive.org/")).toBeNull();
    expect(refusalOf({ hasOpenChallenge: (profile, url) => pendingChallengeFor(n.registry, profile, url) !== null, breakerOpen: () => false, holdBlocked: () => false })()).toBeNull();
    n.registry.raiseChallenge({ profile: "iarchive", kind: "captcha", url: "https://archive.org/details/x", reason: "a check", during: "live" as never });
    expect(pendingChallengeFor(n.registry, "iarchive", "https://archive.org/")).not.toBeNull();
  });
});
