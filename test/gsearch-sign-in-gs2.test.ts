/**
 * Card GS2 (24 December 2026): the Google search profile's sign-in recipe on a second node. Only the machine that holds `gsearch` starts it, the one
 * attempt a day is one figure across both and over a hand-over, and it does not start while a value it needs is missing. Two nodes and the fake
 * Firestore of card R1; the run itself is a stand-in, so nothing here opens a page. What the recipe types is google-search-sign-in.e2e.test.ts's.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { challengeAsk } from "../src/api/attention-ask.ts";
import { handlerFor } from "../src/challenge/handler.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState, SIGN_IN_KEY } from "../src/holds/state.ts";
import { HOLD_MS } from "../src/holds/document.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

/** The profiles whose run was started, in order; each run hands over, having typed nothing the test knows of. */
let runs: string[] = [];
vi.mock("../src/recipes/run.ts", async (original) => ({
  ...(await original<typeof import("../src/recipes/run.ts")>()),
  runRefresh: async (registry: Registry, profile: { id: string }) => {
    runs.push(`${registry.config.node}:${profile.id}`);
    return { ok: false, result: { ok: false, reason: "login_required", step: "answer", detail: "Google asked for more than the password" } };
  },
}));

const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const DAY = 86_400_000;
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};
const secrets = { account_email: "env:GS2_EMAIL", account_password: "env:GS2_PASSWORD" };
const GSEARCH = { id: "gsearch", class: "subs", cdp_port: 7739, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false, sign_in: { recipe: "google-search-sign-in" }, secrets };
const LINKEDIN = { id: "social-linkedin", class: "subs", cdp_port: 7714, domains: ["linkedin.com"], sign_in: { recipe: "linkedin" }, secrets };

const holdsFor = (ids: string[], more = {}) => ({ enabled: true, identities: ["anon", ...ids], prefer: Object.fromEntries(ids.map((id) => [id, "mini"])), peers: ["mini", "linuxbox"], ...more });
function configFor(node: string, profiles: object[], holds?: object) {
  const doc = baseConfig() as any;
  doc.node = node;
  doc.profiles = [doc.profiles[0], ...profiles];
  if (holds) doc.holds = holds;
  return parseConfig(yaml(doc));
}

interface Node { name: string; registry: Registry; holds: Holds; has: Set<string>; asked: string[] }
let fs: FakeFirestore;

function makeNode(name: string, profile: object = GSEARCH, has = ["GS2_EMAIL", "GS2_PASSWORD"]): Node {
  const id = (profile as { id: string }).id;
  const config = configFor(name, [profile], holdsFor([id]));
  const values = new Set(has);
  const asked: string[] = [];
  const registry = new Registry({
    config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => 1000,
    signInValues: {
      resolve: async (ref: string) => {
        asked.push(ref);
        if (!values.has(ref.slice("env:".length))) throw new Error("not here");
        return "made-up";
      },
    },
  });
  const holds = new Holds({ node: name, store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })), state: new RegistryHoldState({ registry }), identities: () => config.holds.identities, prefer: () => ({}), peers: () => config.holds.peers, record: () => {} });
  registry.setHolds(holds);
  if (name !== "mini") registry.store.noteFirstSignIn(id, "worked");
  return { name, registry, holds, has: values, asked };
}

/** The mini holds; linuxbox has read that and stands by. */
async function pair(profile: object = GSEARCH, has?: string[]) {
  const mini = makeNode("mini", profile, has);
  const linuxbox = makeNode("linuxbox", profile, has);
  await mini.holds.tick();
  await linuxbox.holds.tick();
  return { mini, linuxbox };
}

async function lapse(node: Node, id = "gsearch") {
  const wall = node.registry.raiseChallenge({ profile: id, kind: "login", url: id === "gsearch" ? "https://accounts.google.com/signin" : "https://www.linkedin.com/login", reason: "signed out", during: "keepalive" });
  await flush();
  while (node.registry.signInRunning(id)) await flush();
  return wall;
}
const said = (node: Node, type: string, id = "gsearch") => node.registry.store.queryEvents({ profile: id, type, limit: 50 }).map((e) => e.msg);
const started = (node: Node) => said(node, "challenge.sign_in_started").length;
const card = (node: Node) => node.registry.status().attention.find((row) => row.type === "challenge" && row.profile === "gsearch")?.ask ?? "";

let told: MockInstance;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
  runs = [];
  told = vi.spyOn(handlerFor("notify")!, "handle").mockResolvedValue(undefined as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the node check", () => {
  const lines = (profiles: object[], holds?: object) => nodeCheck(configFor("linuxbox", profiles, holds)).refusals.filter((line) => line.includes("sign_in"));
  it("allows the search profile's recipe under gsearch's own hold", () => {
    expect(lines([GSEARCH], holdsFor(["gsearch"]))).toEqual([]);
  });
  it("still refuses it without that hold, and any other profile's as before", () => {
    const words = "a sign-in recipe is a singleton; leave it out of a node that is not the mini";
    expect(lines([GSEARCH])).toEqual([`profiles[1] (gsearch).sign_in: ${words}`]);
    expect(lines([GSEARCH], holdsFor([]))).toEqual([`profiles[1] (gsearch).sign_in: ${words}`]);
    expect(lines([GSEARCH], holdsFor(["gsearch"], { enabled: false }))).toEqual([`profiles[1] (gsearch).sign_in: ${words}`]);
    expect(lines([LINKEDIN], holdsFor(["gsearch"]))).toEqual([`profiles[1] (social-linkedin).sign_in: ${words}`]);
  });
});

describe("only the machine that holds gsearch starts it", () => {
  it("the holder tries; a standby signed out does not, says why once, and asks the owner", async () => {
    const { mini, linuxbox } = await pair();
    await lapse(linuxbox);
    await lapse(linuxbox);
    expect(runs).toEqual([]);
    expect(started(linuxbox)).toBe(0);
    expect(linuxbox.registry.signInWillAttempt("gsearch")).toBe(false);
    expect(said(linuxbox, "challenge.sign_in_waits")).toEqual([expect.stringMatching(/^waits for the hold: google-search-sign-in runs only on the machine that holds gsearch/)]);
    expect(told).toHaveBeenCalledTimes(1);
    expect(card(linuxbox)).toMatch(/runs only on the machine that holds this profile, and that is another one now/);
    await lapse(mini);
    expect(runs).toEqual(["mini:gsearch"]);
    expect(said(mini, "challenge.sign_in_waits")).toEqual([]);
  });

  it("the wall still open when the hold comes gets its attempt then, and only one", async () => {
    const { linuxbox } = await pair();
    await lapse(linuxbox);
    at(HOLD_MS + 120_000); // the mini has gone
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    await lapse(linuxbox);
    expect(runs).toEqual(["linuxbox:gsearch"]);
    await lapse(linuxbox);
    expect(runs).toHaveLength(1);
  });

  it("not while the owner is at the page himself", async () => {
    const { linuxbox } = await pair();
    await lapse(linuxbox);
    at(HOLD_MS + 120_000);
    await linuxbox.holds.tick();
    vi.spyOn(linuxbox.registry, "hasLiveView").mockReturnValue(true);
    await lapse(linuxbox);
    expect(runs).toEqual([]);
  });

  it("another site's recipe on a standby signed out tries as before", async () => {
    const { linuxbox } = await pair(LINKEDIN);
    await lapse(linuxbox, "social-linkedin");
    expect(runs).toEqual(["linuxbox:social-linkedin"]);
    expect(said(linuxbox, "challenge.sign_in_waits", "social-linkedin")).toEqual([]);
    expect(linuxbox.asked).toEqual([]);
  });
});

describe("one attempt a day, over a hand-over too", () => {
  /** The mini tried at BASE and has gone; linuxbox holds, signed out, `after` ms later. */
  async function handedOver(after: number) {
    const { mini, linuxbox } = await pair();
    await lapse(mini);
    await flush();
    at(READ_EVERY_MS + 2000);
    await mini.holds.tick();
    // The wall was cleared, so it is the day's figure alone that is asked.
    for (const wall of mini.registry.store.openChallenges("gsearch")) mini.registry.store.resolveChallenge(wall.id, "cleared" as never);
    at(2 * READ_EVERY_MS + 20_000);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    at(HOLD_MS + 240_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    for (let t = HOLD_MS + 240_000; t < after; t += HOLD_MS / 2) {
      at(t);
      await linuxbox.holds.tick();
    }
    at(after);
    await linuxbox.holds.tick();
    runs = [];
    await lapse(linuxbox);
    return linuxbox;
  }
  it("the new holder does not try again hours later: the first machine's attempt was the day's", async () => {
    const linuxbox = await handedOver(5 * 3_600_000);
    expect(linuxbox.registry.store.standbyUse("gsearch", BASE - 1)[SIGN_IN_KEY]).toEqual([BASE]);
    expect(runs).toEqual([]);
    expect(told).toHaveBeenCalled();
  });
  it("and may once the day has passed", async () => {
    await handedOver(DAY + 60_000);
    expect(runs).toEqual(["linuxbox:gsearch"]);
  });
});

describe("while a value is missing", () => {
  it.each([
    { has: [], names: "GS2_EMAIL and GS2_PASSWORD have no value" },
    { has: ["GS2_EMAIL"], names: "GS2_PASSWORD has no value" },
    { has: ["GS2_PASSWORD"], names: "GS2_EMAIL has no value" },
  ])("does not start, says $names once, and asks the owner once", async ({ has, names }) => {
    const { mini, linuxbox } = await pair(GSEARCH, has);
    // The press on Sign in opens the page itself, since no recipe will.
    expect(mini.registry.signInWillAttempt("gsearch")).toBe(true);
    expect(await mini.registry.signInWillOpenPage("gsearch")).toBe(false);
    await lapse(mini);
    await lapse(mini);
    expect(runs).toEqual([]);
    expect(started(mini)).toBe(0);
    expect(said(mini, "challenge.sign_in_waits")).toEqual([`google-search-sign-in did not start: ${names} on this machine; no page was opened and the day's attempt is unspent`]);
    expect(told).toHaveBeenCalledTimes(1);
    expect(card(mini)).toMatch(/did not start: a value it needs is not on this machine; the Keys page says which\)\. Take over/);
    // Nothing is counted on either machine.
    at(READ_EVERY_MS + 2000);
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(linuxbox.holds.documentTimes("gsearch", SIGN_IN_KEY)).toEqual([]);
    expect(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).toEqual([]);
  });

  it("a name the config does not give counts as missing, and is said so", async () => {
    const { mini } = await pair({ ...GSEARCH, secrets: { account_email: "env:GS2_EMAIL" } });
    await lapse(mini);
    expect(runs).toEqual([]);
    expect(said(mini, "challenge.sign_in_waits")[0]).toContain("account_password (not named in profiles.yaml) has no value");
  });

  it("once both have come, the open wall gets the day's attempt; one of two is said, and nobody is asked again", async () => {
    const { mini } = await pair(GSEARCH, []);
    await lapse(mini);
    mini.has.add("GS2_EMAIL");
    mini.registry.secretsArrived();
    await lapse(mini);
    expect(runs).toEqual([]);
    expect(said(mini, "challenge.sign_in_waits")).toHaveLength(2);
    // Other names came: the same is not said twice.
    mini.registry.secretsArrived();
    await lapse(mini);
    expect(said(mini, "challenge.sign_in_waits")).toHaveLength(2);
    expect(told).toHaveBeenCalledTimes(1);
    mini.has.add("GS2_PASSWORD");
    mini.registry.secretsArrived();
    await lapse(mini);
    expect(runs).toEqual(["mini:gsearch"]);
    expect(started(mini)).toBe(1);
    // That attempt failed, so the owner is asked for what it left; and there is no other.
    expect(told).toHaveBeenCalledTimes(2);
    await lapse(mini);
    expect(runs).toHaveLength(1);
  });

  it("the owner's press once the values have come starts the recipe on the open wall: asking first whether it will must not use up the chance", async () => {
    const { mini } = await pair(GSEARCH, []);
    await lapse(mini);
    for (const name of ["GS2_EMAIL", "GS2_PASSWORD"]) mini.has.add(name);
    mini.registry.secretsArrived();
    // As the sign-in route does it: it asks, opens no tab of its own on a yes, then raises the wall.
    expect(await mini.registry.signInWillOpenPage("gsearch")).toBe(true);
    mini.registry.raiseChallenge({ profile: "gsearch", kind: "login", url: "https://accounts.google.com/signin", reason: "the owner asked to sign in to gsearch", during: "operator" });
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    expect(runs).toEqual(["mini:gsearch"]);
  });

  it("a wall that waited for the hold and then finds no values asks nobody a second time", async () => {
    const { linuxbox } = await pair(GSEARCH, []);
    await lapse(linuxbox);
    at(HOLD_MS + 120_000);
    await linuxbox.holds.tick();
    await lapse(linuxbox);
    expect(runs).toEqual([]);
    expect(said(linuxbox, "challenge.sign_in_waits")).toHaveLength(2);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("with both here the press leaves the page to the recipe, and no value is in any event", async () => {
    const { mini } = await pair();
    expect(await mini.registry.signInWillOpenPage("gsearch")).toBe(true);
    await lapse(mini);
    expect(JSON.stringify(mini.registry.store.queryEvents({ limit: 500 }))).not.toContain("made-up");
    expect(card(mini)).toMatch(/tried once and could not/);
  });
});

it("a card for a recipe that waits for nothing reads as before", () => {
  const facts = { challenge: { kind: "login", url: "https://www.example.org/", detected_at: "2026-12-23T12:00:00.000Z", detected_during: "keepalive", resolved_at: null, resolution: null } as never, profileClass: "subs" as const, recipe: "linkedin", attempt: null };
  const item = { profile: "x", action: "resolve" } as never;
  expect(challengeAsk(item, { ...facts, recipeWaits: null })).toBe(challengeAsk(item, facts));
  expect(challengeAsk(item, facts)).toContain("tries once by itself first");
});
