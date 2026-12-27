/**
 * Card P3 (contract proposals/multi-node.md §14.1): a site profile is an identity. The install guard lets a second node have its keep-alive, sign-in,
 * library pass and sites under its own hold (never the owner's main Google account by accident); at run time the keep-alive runs on every node
 * with the profile, a sign-in recipe on the holder or on a standby found signed out, and the library pass on the holder alone. The blocks are cut
 * from the mini's (docs/site-profiles.example.yaml), without secrets. Two nodes and the fake Firestore of card R1; no Chrome runs, so a visit or a
 * run that is attempted says so in an event, and one that is not says nothing.
 */
import { HAND_OFF_CLEARED_PARAM, renewalHeld } from "../src/recipes/renewal-hold.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRecipes } from "../src/recipes/index.ts";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState, pacerKeyOf, SIGN_IN_KEY } from "../src/holds/state.ts";
import { HOLD_MS, TAKEOVER_EXTRA_MS, decodeHold, encodeHold, EMPTY_STATE } from "../src/holds/document.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { articleToCheck } from "../src/recipes/entitlement-article.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import { checkGate, ownWalls, waitForWall } from "../src/challenge/check-gate.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const logger = pino({ level: "silent" });
const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const path = (identity: string) => `users/owner/bridge/v1/holds/${identity}`;
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

const secrets = { username: "env:P3_USER", password: "env:P3_PASSWORD" };
const WIRED = { id: "wired", class: "subs", cdp_port: 7715, domains: ["wired.com"], sign_in: { recipe: "condenast" }, secrets, login_urls: ["https://id.condenast.com/*"], keepalive: { every: "5d", url: "https://www.wired.com/" } };
const PGCMLS = { id: "pgcmls", class: "subs", cdp_port: 7711, domains: ["pgcmls.info", "nytimes.com"], refresh: { recipe: "pgcmls-nytimes", margin: "2h" }, secrets };
const IARCHIVE = { id: "iarchive", class: "subs", cdp_port: 7741, domains: ["archive.org"], login: "google", reachable_by_consumers: false };
const TAPESEARCH = { id: "tapesearch", class: "subs", cdp_port: 7713, domains: ["tapesearch.com"], login: "google", keepalive: { every: "5d", url: "https://www.tapesearch.com/search" } };
const GOOGLE = {
  id: "google", class: "subs", cdp_port: 7716, login: "google", domains: ["myaccount.google.com"], grant_sessions: false,
  keepalive: { every: "5d", url: "https://myaccount.google.com/" },
  sites: [{ id: "runpod", domains: ["runpod.io"], keepalive: { every: "5d", url: "https://console.runpod.io/", calibrated: false } }],
};
const GEMINI = { id: "gemini", class: "subs", cdp_port: 7734, login: "google", google_product: "gemini", domains: ["gemini.google.com"] };
const GSEARCH = {
  id: "gsearch", class: "subs", cdp_port: 7739, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false,
  sign_in: { recipe: "google-search-sign-in" }, secrets: { account_email: "env:P3_EMAIL", account_password: "env:P3_PASSWORD" },
};

type Holds_ = Record<string, unknown>;

function docFor(node: string, profiles: object[], holds?: Holds_) {
  const doc = baseConfig() as any;
  doc.node = node;
  doc.profiles = [doc.profiles[0], ...profiles];
  if (holds) doc.holds = holds;
  return doc;
}

/** Holds governing `ids`, each preferring the mini, shared with the other node. */
const holdsFor = (ids: string[], more: Holds_ = {}): Holds_ => ({ enabled: true, identities: ["anon", ...ids], prefer: Object.fromEntries(ids.map((id) => [id, "mini"])), peers: ["mini", "linuxbox"], ...more });

const refusals = (profiles: object[], holds?: Holds_, node = "linuxbox") => nodeCheck(parseConfig(yaml(docFor(node, profiles, holds)))).refusals;

const KEEPALIVE = "a keepalive is a singleton (one node keeps a login alive); leave it out of a node that is not the mini";
const REFRESH = "a sign-in recipe is a singleton and types the owner's credentials; leave it out of a node that is not the mini";
const SIGN_IN = "a sign-in recipe is a singleton; leave it out of a node that is not the mini";
const SITES = "a site's keepalive is a singleton; leave it out of a node that is not the mini";
const GOOGLE_STAYS = "this Google profile stays on the mini; leave it out of this node's config (only the separate search account, `gsearch`, may be signed in on a second node, by the owner's hand, under a hold)";
const UNNAMED = (id: string) => `; ${id} is in holds.identities, but it signs in with the owner's main Google account: name it in holds.main_google_account_profiles only if the owner means to sign that account in on this node`;

describe("the install guard", () => {
  it("refuses an ungoverned profile in exactly the words it always did", () => {
    const expected = [
      `profiles[1] (wired).keepalive: ${KEEPALIVE}`,
      `profiles[1] (wired).sign_in: ${SIGN_IN}`,
      `profiles[2] (pgcmls).refresh: ${REFRESH}`,
      `profiles[3] (google): ${GOOGLE_STAYS}`,
      `profiles[3] (google).keepalive: ${KEEPALIVE}`,
      `profiles[3] (google).sites: ${SITES}`,
    ];
    expect(refusals([WIRED, PGCMLS, GOOGLE])).toEqual(expected);
    // Holds that do not name them (or are off) change nothing.
    expect(refusals([WIRED, PGCMLS, GOOGLE], holdsFor([]))).toEqual(expected);
    expect(refusals([WIRED, PGCMLS, GOOGLE], holdsFor(["wired", "pgcmls", "google"], { enabled: false }))).toEqual(expected);
  });

  it("allows a governed profile its keep-alive, sign_in and refresh, `login: google` ones included", () => {
    expect(refusals([WIRED, PGCMLS, IARCHIVE, TAPESEARCH], holdsFor(["wired", "pgcmls", "iarchive", "tapesearch"]))).toEqual([]);
  });

  it("needs prefer to say where the identity lives, and peers that list it", () => {
    const noPrefer = holdsFor(["wired"], { prefer: {} });
    expect(refusals([WIRED], noPrefer)).toEqual([`profiles[1] (wired).keepalive: ${KEEPALIVE}`, `profiles[1] (wired).sign_in: ${SIGN_IN}`]);
    expect(refusals([WIRED], holdsFor(["wired"], { peers: [] }))).toEqual([expect.stringMatching(/^holds\.peers: is empty/), `profiles[1] (wired).keepalive: ${KEEPALIVE}`, `profiles[1] (wired).sign_in: ${SIGN_IN}`]);
    // A peers map that does not list this identity would leave it to go on alone in an outage.
    expect(refusals([WIRED], holdsFor(["wired"], { peers: { mini: ["anon"] } }))).toEqual([`profiles[1] (wired).keepalive: ${KEEPALIVE}`, `profiles[1] (wired).sign_in: ${SIGN_IN}`]);
  });

  it("keeps his main Google account (google, gemini) off a second node until the second key names it", () => {
    const holds = holdsFor(["google", "gemini"]);
    expect(refusals([GOOGLE, GEMINI], holds)).toEqual([
      `profiles[1] (google): ${GOOGLE_STAYS}${UNNAMED("google")}`,
      `profiles[1] (google).keepalive: ${KEEPALIVE}`,
      `profiles[1] (google).sites: ${SITES}`,
      `profiles[2] (gemini): ${GOOGLE_STAYS}${UNNAMED("gemini")}`,
    ]);
    expect(refusals([GOOGLE, GEMINI], { ...holds, main_google_account_profiles: ["google", "gemini"] })).toEqual([]);
    // Any profile claiming the account page is the account, whatever its id.
    const account = { ...GOOGLE, id: "account" };
    expect(refusals([account], holdsFor(["account"]))[0]).toBe(`profiles[1] (account): ${GOOGLE_STAYS}${UNNAMED("account")}`);
    expect(refusals([account], holdsFor(["account"], { main_google_account_profiles: ["account"] }))).toEqual([]);
  });

  it("the key lifts nothing without a hold, and never a search profile under another id", () => {
    expect(() => parseConfig(yaml(docFor("linuxbox", [GOOGLE], holdsFor([], { main_google_account_profiles: ["google"] }))))).toThrow(/google must also be in holds\.identities and holds\.prefer/);
    expect(() => parseConfig(yaml(docFor("linuxbox", [GOOGLE], holdsFor(["google"], { prefer: {}, main_google_account_profiles: ["google"] }))))).toThrow(/google must also be in holds\.identities and holds\.prefer/);
    const renamed = { ...GSEARCH, id: "search2" };
    expect(refusals([renamed], holdsFor(["search2"], { main_google_account_profiles: ["search2"] }))).toEqual([`profiles[1] (search2): ${GOOGLE_STAYS}`, `profiles[1] (search2).sign_in: ${SIGN_IN}`]);
  });

  it("allows gsearch's sign_in under its own hold (card GS2), and leaves the mini unrefused", () => {
    expect(refusals([GSEARCH], holdsFor(["gsearch"])).filter((line) => line.includes("sign_in"))).toEqual([]);
    expect(refusals([WIRED, PGCMLS, GOOGLE, GEMINI], undefined, "mini")).toEqual([]);
  });
});

/* ---------- run time ---------- */

interface Node {
  name: string;
  registry: Registry;
  holds: Holds;
  state: RegistryHoldState;
}

let fs: FakeFirestore;

function makeNode(name: string, profiles: object[], ids: string[], holdsOn = true, prefer: Record<string, string> = {}): Node {
  const config = parseConfig(yaml(docFor(name, profiles, holdsFor(ids, { enabled: holdsOn }))));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, signInValues: { resolve: async () => "made-up" } });
  const state = new RegistryHoldState({ registry });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => config.holds.identities,
    prefer: () => prefer,
    peers: () => config.holds.peers,
    record: () => {},
  });
  if (holdsOn) registry.setHolds(holds);
  // Card V7: these are nodes the owner has signed in on. One the owner has not waits for the owner's press (test/first-sign-in-v7.test.ts).
  if (name !== "mini") for (const profile of registry.subsProfiles) registry.store.noteFirstSignIn(profile.id, "worked");
  return { name, registry, holds, state };
}

/** The mini holds everything; linuxbox has read it and is the standby. */
async function pair(profiles: object[], ids: string[]) {
  const mini = makeNode("mini", profiles, ids);
  const linuxbox = makeNode("linuxbox", profiles, ids);
  await mini.holds.tick();
  await linuxbox.holds.tick();
  return { mini, linuxbox };
}

/** A standby's heartbeat, as it would publish it. */
const publish = (node: Node) => fs.setHeartbeat("owner", node.name, { lastSeen: new Date(), ...node.holds.heartbeatFields() });

const events = (node: Node, ...types: string[]) => node.registry.status().events.filter((event) => types.includes(event.type)).length;

async function due(node: Node, id: string) {
  const was = node.registry.store.keepalive(id);
  node.registry.store.setKeepalive({ ...was, next_at: new Date(Date.now() - 1000).toISOString() });
  await new KeepaliveScheduler({ registry: node.registry, logger, random: () => 0 }).tick(Date.now());
}

async function signInAttempts(node: Node, id: string, kind: "login" | "captcha" = "login") {
  node.registry.raiseChallenge({ profile: id, kind, url: "https://id.condenast.com/login", reason: "signed out", during: "keepalive" });
  await flush();
  while (node.registry.signInRunning(id)) await flush();
  return events(node, "challenge.sign_in_started");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
});
afterEach(() => vi.useRealTimers());

describe("keep-alive: every node with the profile", () => {
  it("a standby visits, the holder counts it, and a pause stops the visits", async () => {
    const { mini, linuxbox } = await pair([WIRED], ["wired"]);
    await due(linuxbox, "wired");
    expect(events(linuxbox, "keepalive.skipped")).toBe(1); // attempted (no Chrome here)
    const visit = BASE + 30_000;
    at(30_000);
    linuxbox.registry.recordNavigation("wired", "https://www.wired.com/", visit);
    publish(linuxbox);
    at(HOLD_MS / 2);
    await mini.holds.tick();
    expect(mini.registry.pacer("wired").timestamps).toContain(visit);

    mini.registry.raiseChallenge({ profile: "wired", kind: "captcha", url: "https://www.wired.com/", reason: "a check", during: "session" });
    await flush();
    at(HOLD_MS / 2 + 1000);
    await mini.holds.tick();
    at(HOLD_MS / 2 + READ_EVERY_MS + 2000);
    await linuxbox.holds.tick();
    await due(linuxbox, "wired");
    expect(events(linuxbox, "keepalive.skipped")).toBe(1);
  });
});

describe("sign_in: the holder, or a standby signed out with no pause; one attempt", () => {
  it("a standby that has not read the document makes none; one that has makes exactly one, and the holder counts it", async () => {
    const mini = makeNode("mini", [WIRED], ["wired"]);
    const linuxbox = makeNode("linuxbox", [WIRED], ["wired"]);
    await mini.holds.tick();
    expect(linuxbox.registry.signInWillAttempt("wired")).toBe(false);
    await linuxbox.holds.tick();
    expect(linuxbox.registry.signInWillAttempt("wired")).toBe(true);
    expect(await signInAttempts(linuxbox, "wired")).toBe(1);
    expect(await signInAttempts(linuxbox, "wired")).toBe(1); // the same wall again
    publish(linuxbox);
    at(HOLD_MS / 2);
    await mini.holds.tick();
    const counts = fs.docs.get(path("wired"))!.data["counts"] as Record<string, { hour: number[] }>;
    expect(counts[SIGN_IN_KEY]!.hour).toEqual([BASE]);
  });

  it("a standby makes none while a pause is open on the holder or another wall is open here", async () => {
    const { mini, linuxbox } = await pair([WIRED], ["wired"]);
    mini.registry.raiseChallenge({ profile: "wired", kind: "captcha", url: "https://www.wired.com/", reason: "a check", during: "session" });
    await flush();
    at(1000);
    await mini.holds.tick();
    at(READ_EVERY_MS + 2000);
    await linuxbox.holds.tick();
    expect(await signInAttempts(linuxbox, "wired")).toBe(0);

    fs = new FakeFirestore();
    const other = await pair([WIRED], ["wired"]);
    other.linuxbox.registry.raiseChallenge({ profile: "wired", kind: "captcha", url: "https://www.wired.com/", reason: "a check", during: "session" });
    await flush();
    expect(await signInAttempts(other.linuxbox, "wired")).toBe(0);
  });

  it("the holder attempts as before; a recipe's daily cap counts both nodes", async () => {
    const { mini, linuxbox } = await pair([GSEARCH], ["gsearch"]);
    expect(await signInAttempts(mini, "gsearch")).toBe(1);
    await flush();
    at(READ_EVERY_MS + 2000);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.documentTimes("gsearch", SIGN_IN_KEY)).toEqual([BASE]);
    // No pause in the standby's way (the mini's wall cleared and written), so it is the cap alone that stops it.
    for (const wall of mini.registry.store.openChallenges("gsearch")) mini.registry.store.resolveChallenge(wall.id, "cleared" as never);
    at(2 * READ_EVERY_MS + 20_000);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.pauseOpen("gsearch")).toBeNull();
    expect(await signInAttempts(linuxbox, "gsearch")).toBe(0);
  });
});

describe("refresh: the holder only, and after a takeover only if due", () => {
  const runs = (node: Node) => events(node, "refresh.skipped", "refresh.completed", "refresh.deferred");

  it("a standby never runs the pass", async () => {
    const { mini, linuxbox } = await pair([PGCMLS], ["pgcmls"]);
    await due(linuxbox, "pgcmls");
    expect(runs(linuxbox)).toBe(0);
    await due(mini, "pgcmls");
    expect(runs(mini)).toBe(1);
  });

  it("the new holder adopts the last pass's state and waits until it is due", async () => {
    const mini = makeNode("mini", [PGCMLS], ["pgcmls"]);
    const linuxbox = makeNode("linuxbox", [PGCMLS], ["pgcmls"]);
    const next = BASE + 10 * 3_600_000;
    mini.registry.store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: new Date(BASE - 60_000).toISOString(), last_result: "ok", next_at: new Date(next).toISOString(), expires_at: new Date(next + 7_200_000).toISOString() });
    // The standby's own row says overdue; without the mini's state it would run at once.
    linuxbox.registry.store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: new Date(BASE - 100 * 3_600_000).toISOString(), last_result: "ok", next_at: new Date(BASE - 3_600_000).toISOString(), expires_at: null });
    await mini.holds.tick();
    expect((fs.docs.get(path("pgcmls"))!.data["counts"] as Record<string, unknown>)["refresh"]).toEqual({ ranAt: BASE - 60_000, nextDue: next, expiresAt: next + 7_200_000 });
    at(HOLD_MS + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("pgcmls")).toBe(true);
    expect(linuxbox.registry.store.keepalive("pgcmls")).toMatchObject({ last_result: "ok", next_at: new Date(next).toISOString() });
    const scheduler = new KeepaliveScheduler({ registry: linuxbox.registry, logger, random: () => 0 });
    at(HOLD_MS + READ_EVERY_MS + 20 * 60_000);
    await linuxbox.holds.tick(); // renewed and past the takeover wait
    await linuxbox.holds.tick();
    expect(linuxbox.holds.usable("pgcmls")).toBe(true);
    await scheduler.tick(Date.now());
    expect(runs(linuxbox)).toBe(0);
    // Due: it runs.
    at(10 * 3_600_000 + 1000);
    await linuxbox.holds.tick();
    await scheduler.tick(Date.now());
    expect(runs(linuxbox)).toBe(1);
  });
});

describe("a config with no new identities behaves as before", () => {
  const profiles = [WIRED, PGCMLS];

  it("makes the same attempts, and reads and writes no hold document for those profiles", async () => {
    const run = async (holdsOn: boolean) => {
      fs = new FakeFirestore();
      const mini = makeNode("mini", profiles, [], holdsOn);
      if (holdsOn) await mini.holds.tick();
      await due(mini, "wired");
      await due(mini, "pgcmls");
      await signInAttempts(mini, "wired");
      if (holdsOn) await mini.holds.tick();
      return { mini, calls: mini.registry.status().events.map((event) => `${event.type} ${event.profile ?? ""}`).sort() };
    };
    const without = await run(false);
    expect(fs.attempts).toEqual([]);
    const governing = await run(true);
    expect(governing.calls).toEqual(without.calls);
    expect([...fs.reads, ...fs.writes].map((call) => call.path).filter((p) => !p.endsWith("/anon") && !p.endsWith("/status/heartbeat"))).toEqual([]); // card JX1: a peer's heartbeat is read, once a minute, for the names it governs
    expect(governing.mini.registry.store.standbyUse("wired", 0)).toEqual({});
  });
});

/* ---------- login walls are each node's own (site profiles) ---------- */

const SITE = "https://www.tapesearch.com/search";
const LOGIN = "https://www.tapesearch.com/auth/login";

const wall = async (node: Node, id: string, kind: "login" | "captcha" = "login", url = LOGIN) => {
  node.registry.raiseChallenge({ profile: id, kind, url, reason: kind === "login" ? "signed out" : "a check", during: "keepalive" });
  await flush();
};
const signIn = (node: Node, id: string) => {
  for (const row of node.registry.store.openChallenges(id)) if (row.kind === "login") node.registry.store.resolveChallenge(row.id, "cleared" as never);
};
const open = (node: Node, id: string) => node.registry.store.openChallenges(id).map((row) => row.kind).sort();
const pausesOf = (identity: string) => Object.keys((fs.docs.get(path(identity))?.data["pauses"] ?? {}) as object);

/** Both nodes beat and tick every 15 s from `from` to `to` (ms after BASE). */
async function live(nodes: Node[], from: number, to: number) {
  for (let t = from; t <= to; t += 15_000) {
    at(t);
    for (const node of nodes) {
      publish(node);
      await node.holds.tick();
    }
  }
}

describe("a login wall belongs to the node whose session is signed out", () => {
  it("A: the standby found signed out does not pause the holder", async () => {
    const { mini, linuxbox } = await pair([TAPESEARCH], ["tapesearch"]);
    await wall(linuxbox, "tapesearch");
    expect(linuxbox.holds.heartbeatFields()).toMatchObject({ standbyPauses: {}, signedOut: ["tapesearch"] });
    await live([linuxbox, mini], 15_000, 120_000);
    expect(open(mini, "tapesearch")).toEqual([]);
    expect(pausesOf("tapesearch")).toEqual([]);
    expect(mini.holds.usable("tapesearch")).toBe(true);
    // Its own wall is still its own to wait on.
    expect(open(linuxbox, "tapesearch")).toEqual(["login"]);
  });

  it("A, from an older build: a login pause in a heartbeat or in the document is not adopted and is no open pause", async () => {
    const { mini, linuxbox } = await pair([TAPESEARCH], ["tapesearch"]);
    const old = { until: null, reason: "login on tapesearch.com", ladderStep: 0, kind: "login", origin: LOGIN };
    fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), standbyPauses: { tapesearch: { "domain:tapesearch.com": old } } });
    at(HOLD_MS / 2);
    await mini.holds.tick();
    expect(open(mini, "tapesearch")).toEqual([]);
    const stored = fs.docs.get(path("tapesearch"))!;
    fs.docs.set(path("tapesearch"), { data: { ...stored.data, pauses: { "domain:tapesearch.com": old } }, updateTime: "v-old-build" });
    at(HOLD_MS / 2 + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.pauseOpen("tapesearch")).toBeNull();
    expect(linuxbox.holds.keepaliveBlocked("tapesearch")).toBe(false);
  });

  it("B: the standby signed in again leaves nothing open on the holder", async () => {
    const { mini, linuxbox } = await pair([TAPESEARCH], ["tapesearch"]);
    await wall(linuxbox, "tapesearch");
    await live([linuxbox, mini], 15_000, 90_000);
    signIn(linuxbox, "tapesearch");
    await live([linuxbox, mini], 105_000, 180_000);
    expect(open(mini, "tapesearch")).toEqual([]);
    expect(open(linuxbox, "tapesearch")).toEqual([]);
    expect(pausesOf("tapesearch")).toEqual([]);
  });

  it("C: the holder signed out then gone: the new holder, signed in, has no wall and may use the profile after the takeover wait", async () => {
    const { mini, linuxbox } = await pair([TAPESEARCH], ["tapesearch"]);
    await wall(mini, "tapesearch");
    at(1000);
    await mini.holds.tick();
    expect(pausesOf("tapesearch")).toEqual([]);
    at(HOLD_MS + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("tapesearch")).toBe(true);
    expect(open(linuxbox, "tapesearch")).toEqual([]);
    expect(linuxbox.holds.usable("tapesearch", Date.now() + linuxbox.state.minGapMs("tapesearch") + TAKEOVER_EXTRA_MS)).toBe(true);
  });

  it("a captcha on either node still pauses both, also where the other node has its own login wall on that site", async () => {
    const { mini, linuxbox } = await pair([TAPESEARCH], ["tapesearch"]);
    await wall(mini, "tapesearch"); // the holder is signed out
    await wall(linuxbox, "tapesearch", "captcha", SITE); // the standby meets a check
    await live([linuxbox, mini], 15_000, 90_000);
    expect(open(mini, "tapesearch")).toEqual(["captcha", "login"]);
    expect(pausesOf("tapesearch")).toEqual(["domain:tapesearch.com"]);

    fs = new FakeFirestore();
    at(0);
    const other = await pair([TAPESEARCH], ["tapesearch"]);
    await wall(other.linuxbox, "tapesearch"); // the standby is signed out
    await wall(other.mini, "tapesearch", "captcha", SITE); // the holder meets a check
    await live([other.mini, other.linuxbox], 15_000, 90_000);
    expect(other.linuxbox.holds.pauseOpen("tapesearch")).toBe("domain:tapesearch.com");
    at(HOLD_MS + 120_000);
    await other.linuxbox.holds.tick();
    expect(open(other.linuxbox, "tapesearch")).toEqual(["captcha", "login"]);
  });

  it("gsearch's login wall is its own node's too: the signed-in holder keeps searching, and a captcha still pauses both", async () => {
    // Seen 23 December 2026: linuxbox, never signed in to it, carried it while the mini was down; the mini took over its `login` wall on return.
    const { mini, linuxbox } = await pair([GSEARCH], ["gsearch"]);
    await wall(linuxbox, "gsearch", "login", "https://accounts.google.com/signin");
    expect(linuxbox.holds.heartbeatFields()).toMatchObject({ standbyPauses: {}, signedOut: ["gsearch"] });
    await live([linuxbox, mini], 15_000, 90_000);
    expect(open(mini, "gsearch")).toEqual([]);
    for (const row of linuxbox.registry.store.openChallenges("gsearch")) linuxbox.registry.store.resolveChallenge(row.id, "auto");
    await wall(linuxbox, "gsearch", "captcha", "https://www.google.com/sorry/index");
    await live([linuxbox, mini], 105_000, 180_000);
    expect(open(mini, "gsearch")).toEqual(["captcha"]);
  });
});

describe("a signed-out node does not take a site profile's hold while a signed-in peer is alive to take it", () => {
  const nodes = (prefer: Record<string, string> = {}) => [makeNode("mini", [TAPESEARCH], ["tapesearch"], true, prefer), makeNode("linuxbox", [TAPESEARCH], ["tapesearch"], true, prefer)] as const;
  const holder = () => fs.docs.get(path("tapesearch"))?.data["holder"] ?? null;

  it("leaves a free hold to the signed-in peer, which takes it", async () => {
    const [mini, linuxbox] = nodes();
    await wall(mini, "tapesearch");
    publish(linuxbox);
    await mini.holds.tick();
    expect(holder()).toBeNull();
    publish(mini);
    await linuxbox.holds.tick();
    expect(holder()).toBe("linuxbox");
  });

  it("takes as any node does when the peer is stale, silent, unreadable or of an older build", async () => {
    for (const heartbeat of [{ lastSeen: new Date(BASE - 121_000), signedOut: [] }, null, { lastSeen: new Date(BASE) }]) {
      fs = new FakeFirestore();
      const [mini] = nodes();
      await wall(mini, "tapesearch");
      if (heartbeat) fs.setHeartbeat("owner", "linuxbox", heartbeat);
      await mini.holds.tick();
      expect(holder()).toBe("mini");
    }
    fs = new FakeFirestore();
    const [mini] = nodes();
    await wall(mini, "tapesearch");
    fs.setHeartbeat("owner", "linuxbox", { lastSeen: new Date(), signedOut: [] });
    const client = fs.docs.get.bind(fs.docs);
    vi.spyOn(fs.docs, "get").mockImplementation((key: string) => {
      if (key.endsWith("/heartbeat")) throw new Error("unreadable");
      return client(key);
    });
    await mini.holds.tick();
    expect(holder()).toBe("mini");
  });

  it("the trap: the preferred node alive but signed out does not leave the hold to nobody, and gets it back 60 s after it has signed in", async () => {
    const [mini, linuxbox] = nodes({ tapesearch: "mini" });
    await wall(mini, "tapesearch");
    publish(mini);
    publish(linuxbox);
    await mini.holds.tick();
    expect(holder()).toBeNull();
    await linuxbox.holds.tick();
    expect(holder()).toBe("linuxbox");
    await live([mini, linuxbox], 15_000, 600_000);
    expect(holder()).toBe("linuxbox");
    expect(linuxbox.holds.held("tapesearch")).toBe(true);
    signIn(mini, "tapesearch");
    await live([mini, linuxbox], 615_000, 660_000);
    expect(holder()).toBe("linuxbox"); // not yet 60 s of signed-in beats
    await live([mini, linuxbox], 675_000, 780_000);
    expect(holder()).toBe("mini");
    expect(mini.holds.held("tapesearch")).toBe(true);
    expect(linuxbox.holds.held("tapesearch")).toBe(false);
  });

  it("two signed-in nodes do not flap", async () => {
    for (const prefer of [{}, { tapesearch: "mini" }] as Record<string, string>[]) {
      fs = new FakeFirestore();
      at(0);
      const [mini, linuxbox] = nodes(prefer);
      publish(linuxbox);
      await live([mini, linuxbox], 0, 900_000);
      expect(holder()).toBe("mini");
      expect([mini.holds.status().identities["tapesearch"]!.takeovers, linuxbox.holds.status().identities["tapesearch"]!.takeovers]).toEqual([1, 0]);
    }
  });

  it("two signed-out nodes do not deadlock, with or without a preference", async () => {
    for (const prefer of [{}, { tapesearch: "mini" }, { tapesearch: "linuxbox" }] as Record<string, string>[]) {
      fs = new FakeFirestore();
      at(0);
      const [mini, linuxbox] = nodes(prefer);
      await wall(mini, "tapesearch");
      await wall(linuxbox, "tapesearch");
      publish(mini);
      publish(linuxbox);
      await live([mini, linuxbox], 0, 300_000);
      expect(holder()).toBe(prefer["tapesearch"] ?? "mini");
      expect([mini, linuxbox].filter((node) => node.holds.held("tapesearch"))).toHaveLength(1);
    }
  });

  it("never takes a live hold; a holder that becomes signed out keeps renewing; a restart's own document is ours still", async () => {
    const [mini, linuxbox] = nodes();
    publish(linuxbox);
    await mini.holds.tick();
    await wall(mini, "tapesearch");
    await live([mini, linuxbox], 15_000, 600_000);
    expect(holder()).toBe("mini");
    expect(mini.holds.held("tapesearch")).toBe(true);
    const restarted = makeNode("mini", [TAPESEARCH], ["tapesearch"]);
    await wall(restarted, "tapesearch");
    publish(linuxbox);
    await restarted.holds.tick();
    expect(restarted.holds.held("tapesearch")).toBe(true);
  });
});

/* ---------- the refresh key against the reader before this card ---------- */

/**
 * The `counts` handling of `decodeHold` (src/holds/document.ts) and of `RegistryHoldState.#adoptCounts` (src/holds/state.ts) as they are at
 * commit 8479719e, before this card; `numbers` and `at` are that file's helpers.
 */
function oldDecodeCounts(data: Record<string, unknown>): Record<string, { hour: number[]; day: number; dayStart: number }> {
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const numbers = (value: unknown): number[] => (Array.isArray(value) ? value.filter((n): n is number => typeof n === "number" && Number.isFinite(n)) : []);
  const time = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);
  const counts: Record<string, { hour: number[]; day: number; dayStart: number }> = {};
  if (isObject(data["counts"])) {
    for (const [key, raw] of Object.entries(data["counts"])) {
      if (!isObject(raw)) continue;
      const dayStart = time(raw["dayStart"]);
      counts[key] = { hour: numbers(raw["hour"]), day: typeof raw["day"] === "number" ? raw["day"] : 0, dayStart: dayStart ?? 0 };
    }
  }
  return counts;
}

describe("the refresh key", () => {
  const refresh = { ranAt: BASE - 60_000, nextDue: BASE + 3_600_000, expiresAt: null };
  const written = encodeHold({ holder: "mini", holdUntil: BASE + HOLD_MS, ...EMPTY_STATE(), refresh });

  it("is its own object under counts, carried through typed", () => {
    expect(written["counts"]).toEqual({ refresh });
    // As the bridge's client reads it back: a timestamp is an ISO string.
    const read = decodeHold({ ...written, holdUntil: new Date(BASE + HOLD_MS).toISOString() })!;
    expect(read.refresh).toEqual(refresh);
    expect(read.counts).toEqual({});
  });

  it("is decoded by the reader before this card as an empty count, which it adopts without effect", () => {
    const counts = oldDecodeCounts(written);
    expect(counts).toEqual({ refresh: { hour: [], day: 0, dayStart: 0 } });
    expect(pacerKeyOf("pgcmls", "refresh")).toBeNull();
  });
});

/* ---------- card LS2: the WSJ pass's article travels with its state (contract §14.1) ---------- */

const BCPL = { id: "bcpl", class: "subs", cdp_port: 7721, domains: ["wsj.com"], refresh: { recipe: "bcpl-wsj", margin: "2h" }, secrets };
const ARTICLE = "https://www.wsj.com/politics/elections/the-story-6a42c706";
const DAY = "2026-12-23";
// Card WR1 (repair 12): the recipes name their pass's length, so a wrong end can be told from a true one.
await loadRecipes();

const HOUR = 3_600_000;

describe("the article the WSJ pass is checked with (card LS2)", () => {
  /** The mini has run the pass (its state is in the document) and has read the front page at `readAt` (epoch ms), which linked `links`. */
  async function miniWithRead(links: string[], readAt = BASE - HOUR, onlyMini = false) {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    mini.registry.store.indexFrontPageCapture(DAY, "wsj", links.map((url, i) => ({ n: i + 1, url })), new Date(readAt).toISOString());
    mini.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: new Date(BASE - 60_000).toISOString(), last_result: "ok", next_at: new Date(BASE + 10 * HOUR).toISOString(), expires_at: null });
    await mini.holds.tick();
    if (!onlyMini) await linuxbox.holds.tick();
    return { mini, linuxbox };
  }
  const refreshOf = () => (fs.docs.get(path("bcpl"))!.data["counts"] as Record<string, any>)["refresh"];

  it("the holder writes the one address of its own latest read, without the query, with when it was read", async () => {
    await miniWithRead(["https://www.wsj.com/market-data/quotes", `${ARTICLE}?mod=hp_lead_pos1&st=abc#top`, "https://www.wsj.com/articles/second-story"]);
    expect(refreshOf().article).toEqual({ url: ARTICLE, at: BASE - HOUR });
    expect(Object.keys(refreshOf()).sort()).toEqual(["article", "expiresAt", "nextDue", "ranAt"]);
  });

  it("the holder writes none for a read that is more than 7 days old, one of another host, or a pass that is not the WSJ's", async () => {
    await miniWithRead([ARTICLE], BASE - 8 * 24 * HOUR, true);
    expect(refreshOf().article).toBeUndefined();
    fs = new FakeFirestore();
    await miniWithRead(["https://www.evil.example/politics/the-story-6a42c706"], BASE - HOUR, true);
    expect(refreshOf().article).toBeUndefined();
    fs = new FakeFirestore();
    const mini = makeNode("mini", [PGCMLS], ["pgcmls"]);
    mini.registry.store.indexFrontPageCapture(DAY, "wsj", [{ n: 1, url: ARTICLE }], new Date(BASE - HOUR).toISOString());
    mini.registry.store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: new Date(BASE - 60_000).toISOString(), last_result: "ok", next_at: new Date(BASE + 10 * HOUR).toISOString(), expires_at: null });
    await mini.holds.tick();
    expect((fs.docs.get(path("pgcmls"))!.data["counts"] as Record<string, any>)["refresh"].article).toBeUndefined();
  });

  it("a node with no read of its own takes it from the document it adopts, and its recipe's context carries it; the first node's own read is never overwritten by an older one", async () => {
    const { mini, linuxbox } = await miniWithRead([ARTICLE]);
    expect(linuxbox.registry.store.frontPageIndexDays("wsj")).toEqual([]);
    at(HOLD_MS + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.registry.store.refreshArticle("bcpl", BASE - 7 * 24 * HOUR)).toEqual({ url: ARTICLE, seenAt: BASE - HOUR });
    // It writes it on in its own document when it holds.
    at(HOLD_MS + READ_EVERY_MS + 20 * 60_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("bcpl")).toBe(true);
    expect(refreshOf().article).toEqual({ url: ARTICLE, at: BASE - HOUR });
    // An older address of the document does not replace a newer one the node has.
    linuxbox.registry.store.setRefreshArticle("bcpl", "https://www.wsj.com/articles/newer-one", BASE - 60_000);
    linuxbox.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE, nextDue: BASE + HOUR, expiresAt: null, article: { url: ARTICLE, at: BASE - HOUR } } });
    expect(linuxbox.registry.store.refreshArticle("bcpl", 0)?.url).toBe("https://www.wsj.com/articles/newer-one");
    expect(mini.holds.held("bcpl")).toBe(false);
  });

  it("is adopted only if it is the site's own, recent, and for a WSJ pass; and left out where it is not an address that may be carried", () => {
    const lx = makeNode("linuxbox", [BCPL, PGCMLS], ["bcpl", "pgcmls"]);
    const refresh = (article: unknown) => ({ ...EMPTY_STATE(), refresh: { ranAt: BASE, nextDue: BASE + HOUR, expiresAt: null, article: article as never } });
    const adopted = (id: string) => lx.registry.store.refreshArticle(id, 0);
    lx.state.seed("bcpl", refresh({ url: "https://www.evil.example/politics/the-story-6a42c706", at: BASE - HOUR }));
    expect(adopted("bcpl")).toBeNull();
    lx.state.seed("bcpl", refresh({ url: ARTICLE, at: BASE - 8 * 24 * HOUR }));
    expect(adopted("bcpl")).toBeNull();
    lx.state.seed("bcpl", refresh({ url: ARTICLE, at: BASE + 5 * HOUR }));
    expect(adopted("bcpl")).toBeNull();
    lx.state.seed("pgcmls", refresh({ url: "https://www.nytimes.com/2026/12/23/us/a-story.html", at: BASE - HOUR }));
    expect(adopted("pgcmls")).toBeNull();
    lx.state.seed("bcpl", refresh({ url: ARTICLE, at: BASE - 6 * 24 * HOUR }));
    expect(adopted("bcpl")).toEqual({ url: ARTICLE, seenAt: BASE - 6 * 24 * HOUR });
  });

  it("the document says an address only as one that may be carried: https, a dotted name, no query, fragment, port, credentials or address literal, at most 300 characters", () => {
    const refresh = { ranAt: BASE, nextDue: BASE + HOUR, expiresAt: null };
    const wrote = (article: unknown) => encodeHold({ holder: "mini", holdUntil: BASE + HOLD_MS, ...EMPTY_STATE(), refresh: { ...refresh, article: article as never } });
    const read = (article: unknown) => decodeHold({ holder: "mini", holdUntil: new Date(BASE + HOLD_MS).toISOString(), counts: { refresh: { ...refresh, article } }, pauses: {}, breaker: {} })!.refresh;
    const good = { url: ARTICLE, at: BASE - HOUR };
    expect((wrote(good)["counts"] as any).refresh.article).toEqual(good);
    expect(read(good)).toEqual({ ...refresh, article: good });
    const bad: unknown[] = [
      { url: `${ARTICLE}?mod=x`, at: BASE },
      { url: `${ARTICLE}?`, at: BASE },
      { url: `${ARTICLE}#top`, at: BASE },
      { url: "http://www.wsj.com/politics/the-story-6a42c706", at: BASE },
      { url: "https://www.wsj.com:8443/politics/the-xxxxy-6a42c706", at: BASE },
      { url: "https://user:xxxx@www.wsj.com/politics/the-story-6a42c706", at: BASE },
      { url: "https://127.0.0.1/politics/the-story-6a42c706", at: BASE },
      { url: "https://localhost/politics/the-story-6a42c706", at: BASE },
      { url: `https://www.wsj.com/${"a".repeat(300)}`, at: BASE },
      { url: ARTICLE, at: "yesterday" },
      { url: ARTICLE },
      { at: BASE },
      "https://www.wsj.com/x-6a42c706",
      null,
      42,
    ];
    for (const article of bad) {
      expect((wrote(article)["counts"] as any).refresh.article, JSON.stringify(article)).toBeUndefined();
      expect(read(article), JSON.stringify(article)).toEqual(refresh);
    }
  });

  it("an older reader ignores the field: a document without it reads and writes as before", () => {
    const refresh = { ranAt: BASE, nextDue: BASE + HOUR, expiresAt: null };
    const written = encodeHold({ holder: "mini", holdUntil: BASE + HOLD_MS, ...EMPTY_STATE(), refresh });
    expect((written["counts"] as any).refresh).toEqual(refresh);
    expect(decodeHold({ ...written, holdUntil: new Date(BASE + HOLD_MS).toISOString() })!.refresh).toEqual(refresh);
  });

  it("the check reads this node's own article first, and with none the carried one, and an address that is no article not at all", () => {
    expect(articleToCheck([ARTICLE], "https://www.wsj.com/articles/carried")).toBe(ARTICLE);
    expect(articleToCheck(["https://www.wsj.com/market-data/quotes"], "https://www.wsj.com/articles/carried")).toBe("https://www.wsj.com/articles/carried");
    expect(articleToCheck([], "https://www.wsj.com/articles/carried")).toBe("https://www.wsj.com/articles/carried");
    expect(articleToCheck([], null)).toBeNull();
    expect(articleToCheck([], "https://www.wsj.com/market-data/quotes")).toBeNull();
  });
});

describe("a renewal held for the owner goes over with the hold (card LC4)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const refreshOf = () => (fs.docs.get(path("bcpl"))!.data["counts"] as Record<string, any>)["refresh"];
  const cleared = (word?: number) => (word === undefined ? BCPL : { ...BCPL, refresh: { ...BCPL.refresh, params: { [HAND_OFF_CLEARED_PARAM]: iso(word) } } });
  /** What the pass's next run on this node would decide. */
  const heldOn = (node: Node) => renewalHeld(node.registry.store.refreshHold("bcpl"), (node.registry.profile("bcpl") as unknown as { refresh: { params: Record<string, string> } }).refresh.params[HAND_OFF_CLEARED_PARAM]);
  const good = { profile: "bcpl", mode: "recipe" as const, last_at: iso(BASE - 6 * HOUR), last_result: "ok" as const, next_at: iso(BASE - 60_000), expires_at: iso(BASE + HOUR) };
  const failed = { ...good, last_at: iso(BASE - 1000), last_result: "error" as const, next_at: null };

  /** The mini's pass was good, then granted elsewhere 40 minutes ago, then a run failed; linuxbox takes over. */
  async function takeOver(word?: number, more: (mini: Node, linuxbox: Node) => void = () => {}) {
    const mini = makeNode("mini", [cleared(word)], ["bcpl"]);
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive(good);
    mini.registry.store.setRefreshHold("bcpl", { held_since: iso(BASE - 40 * 60_000) });
    mini.registry.store.setKeepalive(failed);
    more(mini, linuxbox);
    await mini.holds.tick();
    at(HOLD_MS + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("bcpl")).toBe(true);
    return { mini, linuxbox };
  }

  it("a stop on one node holds the other's next run, though the pass's last run there failed since", async () => {
    const { linuxbox } = await takeOver();
    expect(refreshOf()).toMatchObject({ ranAt: BASE - 6 * HOUR, nextDue: BASE - 60_000, expiresAt: BASE + HOUR, heldSince: BASE - 40 * 60_000 });
    expect(heldOn(linuxbox)).toBe(true);
  });

  it("holds a node whose own last run is newer than the document's good one", async () => {
    const { linuxbox } = await takeOver(undefined, (_mini, lx) => lx.registry.store.setKeepalive({ ...failed, last_at: iso(BASE - 500) }));
    expect(heldOn(linuxbox)).toBe(true);
  });

  it("the owner's word on the first node alone lets the other go on; one from before the stop does not", async () => {
    const { linuxbox } = await takeOver(BASE - 20 * 60_000);
    // Linuxbox holds the document now and keeps both times in it.
    expect(refreshOf()).toMatchObject({ heldSince: BASE - 40 * 60_000, heldClearedAt: BASE - 20 * 60_000 });
    expect(heldOn(linuxbox)).toBe(false);
  });

  it("a word from before the stop, or from the future, is none", async () => {
    expect(heldOn((await takeOver(BASE - 50 * 60_000)).linuxbox)).toBe(true);
    const lx = makeNode("linuxbox", [BCPL], ["bcpl"]);
    lx.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - HOUR, nextDue: BASE, expiresAt: null, heldSince: BASE - 60_000, heldClearedAt: BASE + 5 * HOUR } });
    expect(heldOn(lx)).toBe(true);
  });

  it("a good run after the stop ends it on both, and the document no longer names it", async () => {
    const { mini, linuxbox } = await takeOver();
    linuxbox.registry.store.setKeepalive({ ...good, last_at: iso(Date.now()), next_at: iso(Date.now() + 6 * HOUR) });
    const said = linuxbox.state.snapshot("bcpl");
    expect(Object.keys(said.refresh!).sort()).toEqual(["expiresAt", "nextDue", "ranAt"]);
    expect(heldOn(mini)).toBe(true);
    mini.state.seed("bcpl", said);
    expect(heldOn(mini)).toBe(false);
  });

  it("an old document, and a hold with no good run known, are as before; a failed run with no hold tells the last good run's ranAt and expiresAt, not heldSince (card RF1)", async () => {
    const lx = makeNode("linuxbox", [BCPL], ["bcpl"]);
    lx.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - HOUR, nextDue: BASE + HOUR, expiresAt: null } });
    expect(lx.registry.store.keepalive("bcpl")).toMatchObject({ last_result: "ok", next_at: iso(BASE + HOUR) });
    expect(heldOn(lx)).toBe(false);
    lx.registry.store.setKeepalive(failed);
    // The failed run planned no next try: the good run's own stands.
    expect(lx.state.snapshot("bcpl").refresh).toEqual({ ranAt: BASE - HOUR, nextDue: BASE + HOUR, expiresAt: null });
    const fresh = makeNode("linuxbox", [BCPL], ["bcpl"]);
    fresh.registry.store.setRefreshHold("bcpl", { held_since: iso(BASE - 1000) });
    fresh.registry.store.setKeepalive(failed);
    expect(fresh.state.snapshot("bcpl").refresh).toBeUndefined();
    expect(heldOn(fresh)).toBe(true);
  });

  it("is read back as written, by this build and by one that does not know it; a stop with no readable time is still a stop", () => {
    const refresh = { ranAt: BASE - HOUR, nextDue: BASE, expiresAt: null, heldSince: BASE - 60_000, heldClearedAt: BASE - 30_000 };
    const written = encodeHold({ holder: "mini", holdUntil: BASE + HOLD_MS, ...EMPTY_STATE(), refresh });
    const read = { ...written, holdUntil: new Date(BASE + HOLD_MS).toISOString() };
    expect(decodeHold(read)!.refresh).toEqual(refresh);
    expect(oldDecodeCounts(written)).toEqual({ refresh: { hour: [], day: 0, dayStart: 0 } });
    const spoilt = decodeHold({ ...read, counts: { refresh: { ...refresh, heldSince: "soon", heldClearedAt: "later" } } })!.refresh!;
    expect(spoilt.heldSince).toBe(refresh.ranAt);
    expect(spoilt.heldClearedAt).toBeUndefined();
  });
});

describe("the end a redemption made travels though the run that made it failed (card WR1)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const OLD_END = BASE - HOUR;
  const NEW_END = BASE + 72 * HOUR;
  /** The pass's good run, its end past; then a run that redeemed the code and failed after it, as `finish` writes it. */
  const redeemedOnMini = () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    const store = mini.registry.store;
    store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 70 * HOUR), last_result: "ok", next_at: iso(BASE - 60_000), expires_at: iso(OLD_END) });
    store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 1000), last_result: "error", next_at: iso(BASE + 6 * HOUR), expires_at: iso(NEW_END) });
    store.raiseRefreshEnd("bcpl", iso(NEW_END));
    return mini;
  };

  it("the document tells the new end, with the good run's own times, and no good run is claimed", () => {
    const mini = redeemedOnMini();
    expect(mini.state.snapshot("bcpl").refresh).toMatchObject({ ranAt: BASE - 70 * HOUR, expiresAt: NEW_END });
    expect(mini.registry.store.keepalive("bcpl").last_result).toBe("error");
    expect(mini.registry.store.refreshHold("bcpl").ran_at).toBe(iso(BASE - 70 * HOUR));
  });

  it("the node that takes over adopts it, and its next run is handed the end, so it is inside the pass and draws no code", async () => {
    const mini = redeemedOnMini();
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    linuxbox.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 70 * HOUR), last_result: "ok", next_at: iso(BASE - 60_000), expires_at: iso(OLD_END) });
    linuxbox.state.seed("bcpl", mini.state.snapshot("bcpl"));
    expect(linuxbox.registry.store.keepalive("bcpl").expires_at).toBe(iso(NEW_END));
    expect(linuxbox.registry.store.refreshHold("bcpl").expires_at).toBe(iso(NEW_END));
  });

  it("the other node's document, with the old end and the same good run, does not lower the raised end (row, hold and document)", () => {
    const mini = redeemedOnMini();
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    linuxbox.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 70 * HOUR), last_result: "ok", next_at: iso(BASE - 60_000), expires_at: iso(OLD_END) });
    // linuxbox tells the mini the good run it knows, with the end it knows.
    mini.state.seed("bcpl", linuxbox.state.snapshot("bcpl"));
    expect(mini.registry.store.refreshHold("bcpl").expires_at).toBe(iso(NEW_END));
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(NEW_END));
    expect(mini.state.snapshot("bcpl").refresh).toMatchObject({ expiresAt: NEW_END });
  });

  it("a good check made elsewhere, later than ours, with the old end: the pass holds, the end does not fall (row and document)", () => {
    const mini = redeemedOnMini();
    mini.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 500, nextDue: BASE + 6 * HOUR, expiresAt: BASE + HOUR } });
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(NEW_END));
    expect(mini.registry.store.refreshHold("bcpl").expires_at).toBe(iso(NEW_END));
    expect(mini.state.snapshot("bcpl").refresh).toMatchObject({ expiresAt: NEW_END });
    // A node with no row of its own for the pass still takes the document's end as it is.
    const fresh = makeNode("linuxbox", [BCPL], ["bcpl"]);
    fresh.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 500, nextDue: BASE + 6 * HOUR, expiresAt: BASE + HOUR } });
    expect(fresh.registry.store.keepalive("bcpl").expires_at).toBe(iso(BASE + HOUR));
  });

  it("a good check elsewhere that tells no end leaves a later end known here that is still ahead, on both rows and in the document", () => {
    const mini = redeemedOnMini();
    mini.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 500, nextDue: BASE + 6 * HOUR, expiresAt: null } });
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(NEW_END));
    expect(mini.registry.store.refreshHold("bcpl").expires_at).toBe(iso(NEW_END));
    expect(mini.state.snapshot("bcpl").refresh).toMatchObject({ expiresAt: NEW_END });
  });

  it("a known end that has passed does not hold a later check's end down, and a later end in the document is taken", () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 70 * HOUR), last_result: "ok", next_at: iso(BASE - 60_000), expires_at: iso(BASE - HOUR) });
    mini.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 500, nextDue: BASE + HOUR, expiresAt: BASE + 30 * HOUR } });
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(BASE + 30 * HOUR));
    mini.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 400, nextDue: BASE + HOUR, expiresAt: BASE + 72 * HOUR } });
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(BASE + 72 * HOUR));
  });

  it("a failure that redeemed nothing leaves the document's end where it was", () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 70 * HOUR), last_result: "ok", next_at: iso(BASE - 60_000), expires_at: iso(OLD_END) });
    mini.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - 1000), last_result: "error", next_at: iso(BASE + 6 * HOUR), expires_at: iso(OLD_END) });
    expect(mini.state.snapshot("bcpl").refresh).toMatchObject({ expiresAt: OLD_END });
  });
});

describe("a redeem pressed and not answered goes over with the hold (card WR3)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const good = { profile: "bcpl", mode: "recipe" as const, last_at: iso(BASE - 70 * HOUR), last_result: "ok" as const, next_at: iso(BASE - 60_000), expires_at: iso(BASE - HOUR) };
  const failed = { ...good, last_at: iso(BASE - 1000), last_result: "error" as const, next_at: iso(BASE + 6 * HOUR) };
  const pressedMini = () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive(good);
    mini.registry.store.setRedeemPressed("bcpl", iso(BASE - 5000));
    mini.registry.store.setKeepalive(failed);
    return mini;
  };

  it("the document tells it with the good run's times, though the last run failed; the node that takes over reads the access before it asks for a code", () => {
    const mini = pressedMini();
    const said = mini.state.snapshot("bcpl");
    expect(said.refresh).toMatchObject({ ranAt: BASE - 70 * HOUR, redeemPressedAt: BASE - 5000 });
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    linuxbox.registry.store.setKeepalive(good);
    linuxbox.state.seed("bcpl", said);
    expect(linuxbox.registry.store.redeemPressedAt("bcpl")).toBe(iso(BASE - 5000));
  });

  it("is told only while it is later than the last good run, and a good run after it clears it on the node that adopts the document", () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive({ ...good, last_at: iso(BASE - 2000) });
    mini.registry.store.setRedeemPressed("bcpl", iso(BASE - 5000));
    expect(mini.state.snapshot("bcpl").refresh!.redeemPressedAt).toBeUndefined();
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    linuxbox.registry.store.setKeepalive(good);
    linuxbox.registry.store.setRedeemPressed("bcpl", iso(BASE - 5000));
    linuxbox.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 2000, nextDue: BASE + HOUR, expiresAt: BASE + 72 * HOUR } });
    expect(linuxbox.registry.store.redeemPressedAt("bcpl")).toBeNull();
  });

  it("an end that has moved clears it; a document older than this node's own good run does not bring it back", () => {
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    linuxbox.registry.store.setKeepalive(good);
    linuxbox.registry.store.setRedeemPressed("bcpl", iso(BASE - 5000));
    linuxbox.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 70 * HOUR, nextDue: BASE + HOUR, expiresAt: BASE + 72 * HOUR, redeemPressedAt: BASE - 5000 } });
    expect(linuxbox.registry.store.redeemPressedAt("bcpl")).toBeNull();
    const other = makeNode("linuxbox", [BCPL], ["bcpl"]);
    other.registry.store.setKeepalive({ ...good, last_at: iso(BASE - 1000) });
    other.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 70 * HOUR, nextDue: BASE + HOUR, expiresAt: BASE - HOUR, redeemPressedAt: BASE - 5000 } });
    expect(other.registry.store.redeemPressedAt("bcpl")).toBeNull();
  });

  it("is read back as written, a time that is not later than the good run is passed over, and an older build ignores it", () => {
    const refresh = { ranAt: BASE - HOUR, nextDue: BASE, expiresAt: null, redeemPressedAt: BASE - 60_000 };
    const written = encodeHold({ holder: "mini", holdUntil: BASE + HOLD_MS, ...EMPTY_STATE(), refresh });
    const read = { ...written, holdUntil: new Date(BASE + HOLD_MS).toISOString() };
    expect(decodeHold(read)!.refresh).toEqual(refresh);
    expect(oldDecodeCounts(written)).toEqual({ refresh: { hour: [], day: 0, dayStart: 0 } });
    expect(decodeHold({ ...read, counts: { refresh: { ...refresh, redeemPressedAt: BASE - 2 * HOUR } } })!.refresh!.redeemPressedAt).toBeUndefined();
    expect(decodeHold({ ...read, counts: { refresh: { ...refresh, redeemPressedAt: "soon" } } })!.refresh!.redeemPressedAt).toBeUndefined();
  });
});

describe("this node's own hold survives a new pass told in two steps (card WR1, repair 6)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const E0 = BASE + HOUR;
  const NEW_END = BASE + 72 * HOUR;
  const good = { profile: "bcpl", mode: "recipe" as const, last_at: iso(BASE - 6 * HOUR), last_result: "ok" as const, next_at: iso(BASE - 60_000), expires_at: iso(E0) };
  const held = () => {
    const node = makeNode("linuxbox", [BCPL], ["bcpl"]);
    node.registry.store.setKeepalive(good);
    node.registry.store.setLocalRefreshHold("bcpl", iso(BASE - 30 * 60_000), iso(E0));
    return node;
  };

  it("first the new end with the old good run's time, then the good run: the hold ends at the second", () => {
    const node = held();
    node.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 6 * HOUR, nextDue: BASE + HOUR, expiresAt: NEW_END } });
    expect(node.registry.store.refreshHold("bcpl").local_held_since).not.toBeNull();
    expect(node.registry.store.keepalive("bcpl").expires_at).toBe(iso(NEW_END));
    node.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 100, nextDue: BASE + 6 * HOUR, expiresAt: NEW_END } });
    expect(node.registry.store.refreshHold("bcpl").local_held_since).toBeNull();
    expect(node.registry.store.localHeldEnd("bcpl")).toBeNull();
  });

  it("a hold begun before the end was kept compares with the end known now, as before; a check of the same pass ends nothing", () => {
    const node = makeNode("linuxbox", [BCPL], ["bcpl"]);
    node.registry.store.setKeepalive(good);
    node.registry.store.setLocalRefreshHold("bcpl", iso(BASE - 30 * 60_000));
    node.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 100, nextDue: BASE + HOUR, expiresAt: E0 } });
    expect(node.registry.store.refreshHold("bcpl").local_held_since).not.toBeNull();
    node.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 50, nextDue: BASE + HOUR, expiresAt: NEW_END } });
    expect(node.registry.store.refreshHold("bcpl").local_held_since).toBeNull();
  });
});

describe("a copy of the document never changes the press here by accident (card WR3)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const good = { profile: "bcpl", mode: "recipe" as const, last_at: iso(BASE - 70 * HOUR), last_result: "ok" as const, next_at: iso(BASE - 60_000), expires_at: iso(BASE - HOUR) };

  it("an older press, or none, leaves a newer one here; a newer one replaces an older", () => {
    const node = makeNode("linuxbox", [BCPL], ["bcpl"]);
    node.registry.store.setKeepalive(good);
    node.registry.store.setRedeemPressed("bcpl", iso(BASE - 1000));
    node.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 70 * HOUR, nextDue: BASE + HOUR, expiresAt: BASE - HOUR, redeemPressedAt: BASE - 5000 } });
    expect(node.registry.store.redeemPressedAt("bcpl")).toBe(iso(BASE - 1000));
    node.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 70 * HOUR, nextDue: BASE + HOUR, expiresAt: BASE - HOUR } });
    expect(node.registry.store.redeemPressedAt("bcpl")).toBe(iso(BASE - 1000));
    node.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 70 * HOUR, nextDue: BASE + HOUR, expiresAt: BASE - HOUR, redeemPressedAt: BASE - 500 } });
    expect(node.registry.store.redeemPressedAt("bcpl")).toBe(iso(BASE - 500));
  });
});

describe("the gate's own next time is not the pass's next try on the machine that takes over (card WR1, repair 7)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const good = { profile: "bcpl", mode: "recipe" as const, last_at: iso(BASE - 6 * HOUR), last_result: "ok" as const, next_at: iso(BASE + HOUR), expires_at: iso(BASE + 5 * HOUR) };
  /** A wall of the mini's own, its two tries used, the pass ends in 5 h: the gate stops the check and sets its own next time. */
  async function stopped() {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive({ ...good, next_at: iso(BASE - 60_000) });
    vi.setSystemTime(BASE - 30 * HOUR);
    const wall = mini.registry.raiseChallenge({ profile: "bcpl", kind: "captcha", url: "https://www.wsj.com/articles/x", reason: "a bot check", during: "refresh" });
    vi.setSystemTime(BASE);
    mini.registry.store.noteWallProbe(wall.id, 2, new Date(BASE - 7 * HOUR));
    const profile = mini.registry.profile("bcpl")!;
    const gate = checkGate(ownWalls(mini.registry, "bcpl"), BASE, false);
    expect(gate).toMatchObject({ go: false, stop: true });
    await waitForWall(mini.registry, profile, mini.registry.store.keepalive("bcpl"), gate as never, BASE);
    return mini;
  }

  it("the document tells the time the gate replaced, not the gate's day, and the taker's next check is not 19 hours after the end", async () => {
    const mini = await stopped();
    expect(mini.registry.store.keepalive("bcpl").next_at).toBe(iso(BASE + 24 * HOUR));
    const said = mini.state.snapshot("bcpl").refresh!;
    expect(said.nextDue).toBe(BASE - 60_000);
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    linuxbox.registry.store.setKeepalive({ ...good, next_at: iso(BASE - 60_000), last_at: iso(BASE - 6 * HOUR) });
    linuxbox.state.seed("bcpl", { ...EMPTY_STATE(), refresh: said });
    expect(Date.parse(linuxbox.registry.store.keepalive("bcpl").next_at!)).toBeLessThanOrEqual(BASE + 4 * HOUR);
  });

  it("never later than the end less an hour, and where the gate waited several times the first replaced time stays", async () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive({ ...good, next_at: iso(BASE + 30 * HOUR), expires_at: iso(BASE + 5 * HOUR) });
    vi.setSystemTime(BASE - 30 * HOUR);
    const wall = mini.registry.raiseChallenge({ profile: "bcpl", kind: "captcha", url: "https://www.wsj.com/articles/x", reason: "a bot check", during: "refresh" });
    vi.setSystemTime(BASE);
    const profile = mini.registry.profile("bcpl")!;
    const wait = (until: number) => waitForWall(mini.registry, profile, mini.registry.store.keepalive("bcpl"), { go: false, stop: false, untilMs: until, wall } as never, BASE);
    await wait(BASE + 40 * 60_000);
    await wait(BASE + 90 * 60_000);
    expect(mini.registry.store.keepalive("bcpl").next_at).toBe(iso(BASE + 90 * 60_000));
    // The first replaced time (+30 h, the schedule's own) is told, but never later than the end less an hour; the second wait replaced the first wait's time, not the schedule's.
    expect(mini.state.snapshot("bcpl").refresh!.nextDue).toBe(BASE + 4 * HOUR);
    // A next time something else has set is told as it is.
    mini.registry.store.setKeepalive({ ...mini.registry.store.keepalive("bcpl"), next_at: iso(BASE + 3 * HOUR) });
    expect(mini.state.snapshot("bcpl").refresh!.nextDue).toBe(BASE + 3 * HOUR);
  });
});

describe("an end that cannot be true is not kept, told or adopted (card WR1, repair 12)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const TRUE_END = BASE + 72 * HOUR;
  const WRONG = BASE + 8_760 * HOUR;
  const say = (ranAt: number, expiresAt: number | null) => ({ ...EMPTY_STATE(), refresh: { ranAt, nextDue: ranAt + 6 * HOUR, expiresAt } });
  const wrongEvents = (node: ReturnType<typeof makeNode>) => node.registry.store.recentEvents(200).filter((e) => e.type === "refresh.wrong_end");

  it("told a year ahead once, then the true end: the true end is the one kept, on two stores (8,760 h do not stay)", () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    const linuxbox = makeNode("linuxbox", [BCPL], ["bcpl"]);
    for (const node of [mini, linuxbox]) {
      node.state.seed("bcpl", say(BASE - HOUR, WRONG));
      expect(node.registry.store.keepalive("bcpl").expires_at).toBeNull();
      expect(node.registry.store.refreshHold("bcpl").expires_at).toBeNull();
      node.state.seed("bcpl", say(BASE - 60_000, TRUE_END));
      expect(node.registry.store.keepalive("bcpl").expires_at).toBe(iso(TRUE_END));
      expect(node.registry.store.refreshHold("bcpl").expires_at).toBe(iso(TRUE_END));
      expect(node.state.snapshot("bcpl").refresh).toMatchObject({ expiresAt: TRUE_END });
    }
    expect(wrongEvents(linuxbox)).toHaveLength(1);
    expect(wrongEvents(linuxbox)[0]!.msg).toContain(iso(WRONG));
  });

  it("a wrong end already stored (the site said it in a run) is never told, and a true end told later replaces it", () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.registry.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(BASE - HOUR), last_result: "ok", next_at: iso(BASE + 6 * HOUR), expires_at: iso(WRONG) });
    mini.registry.store.setRefreshGood("bcpl", iso(BASE - HOUR), iso(BASE + 6 * HOUR), iso(WRONG));
    expect(mini.state.snapshot("bcpl").refresh).toMatchObject({ ranAt: BASE - HOUR, expiresAt: null });
    mini.state.seed("bcpl", say(BASE - HOUR, TRUE_END));
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(TRUE_END));
    expect(mini.registry.store.refreshHold("bcpl").expires_at).toBe(iso(TRUE_END));
  });

  it("a true end still ahead is kept against a nearer one told, as before; one a day and a bit past the length is the limit", () => {
    const mini = makeNode("mini", [BCPL], ["bcpl"]);
    mini.state.seed("bcpl", say(BASE - HOUR, BASE + 95 * HOUR));
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(BASE + 95 * HOUR));
    expect(wrongEvents(mini)).toHaveLength(0);
    mini.state.seed("bcpl", say(BASE - HOUR, BASE + 70 * HOUR));
    expect(mini.registry.store.keepalive("bcpl").expires_at).toBe(iso(BASE + 95 * HOUR));
    mini.state.seed("bcpl", say(BASE - HOUR, BASE + 97 * HOUR));
    expect(wrongEvents(mini)).toHaveLength(1);
  });
});

