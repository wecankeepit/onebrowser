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
const gate: { p: Promise<void> | null } = { p: null };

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
        if (gate.p) await gate.p;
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


const wallInput = (during: "keepalive" | "operator") => ({ profile: "gsearch", kind: "login" as const, url: "https://accounts.google.com/signin", reason: "signed out", during });

describe("card RV3: after the values are read, the attempt is asked about its hold and its wall again", () => {
  it("P1: a wall and the owner's press at the same moment, with the values slow to read, start one attempt", async () => {
    const { mini } = await pair();
    let open!: () => void;
    gate.p = new Promise<void>((resolve) => (open = resolve));
    mini.registry.raiseChallenge(wallInput("keepalive"));
    mini.registry.raiseChallenge(wallInput("operator"));
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    open();
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    gate.p = null;
    expect(runs).toEqual(["mini:gsearch"]);
    expect(started(mini)).toBe(1);
  });

  it("P2: the press asks whether the recipe will open the page, and the wall comes while it is still reading: still one attempt, and no tab left to the recipe twice", async () => {
    const { mini } = await pair();
    let open!: () => void;
    gate.p = new Promise<void>((resolve) => (open = resolve));
    const asking = mini.registry.signInWillOpenPage("gsearch");
    mini.registry.raiseChallenge(wallInput("operator"));
    await flush();
    open();
    expect(await asking).toBe(true);
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    gate.p = null;
    expect(runs).toHaveLength(1);
  });

  it("P3: both values here and the hold kept: the attempt is made and counted", async () => {
    const { mini } = await pair();
    // The check finds both; the run itself (mocked) is the stand-in, so what is asked is the day's figure afterwards.
    await lapse(mini);
    expect(runs).toEqual(["mini:gsearch"]);
    // The stand-in run said login_required at step answer: that is a real attempt and counts.
    expect(started(mini)).toBe(1);
  });

  it("P4: the hold moves while the values are being read: the old holder makes and counts no attempt, says it waits for the hold once, and the new holder tries once", async () => {
    const { mini, linuxbox } = await pair();
    let open!: () => void;
    gate.p = new Promise<void>((resolve) => (open = resolve));
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    // The hold moves while the mini is reading its values, and the mini hears of it at its next tick.
    at(HOLD_MS + 120_000);
    await linuxbox.holds.tick();
    await mini.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    expect(mini.holds.held("gsearch")).toBe(false);
    open();
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    gate.p = null;
    expect(runs).toEqual([]);
    expect(started(mini)).toBe(0);
    expect(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).toEqual([]);
    expect(mini.registry.store.signInAttempt("gsearch")).toBeNull();
    expect(said(mini, "challenge.sign_in_waits")).toEqual([expect.stringMatching(/^waits for the hold: google-search-sign-in runs only on the machine that holds gsearch; the hold moved while this machine was reading its values/)]);
    expect(told).toHaveBeenCalledTimes(1);
    // The new holder has its own wall and its day's attempt is whole.
    linuxbox.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (linuxbox.registry.signInRunning("gsearch")) await flush();
    expect(runs).toEqual(["linuxbox:gsearch"]);
    // A second look at the same wall does not say it again.
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    expect(said(mini, "challenge.sign_in_waits")).toHaveLength(1);
  });

  it("P5: the owner signs in by hand while the values are being read: the wall is resolved, so no attempt is made or counted", async () => {
    const { mini } = await pair();
    let open!: () => void;
    gate.p = new Promise<void>((resolve) => (open = resolve));
    const wall = mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    mini.registry.store.resolveChallenge(wall.id, "signed_in" as never);
    open();
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    gate.p = null;
    expect(runs).toEqual([]);
    expect(started(mini)).toBe(0);
    expect(mini.registry.store.signInAttempt("gsearch")).toBeNull();
    expect(told).not.toHaveBeenCalled();
  });

  it("P6: the same holder, wall still open: unchanged, one attempt", async () => {
    const { mini } = await pair();
    await lapse(mini);
    expect(runs).toEqual(["mini:gsearch"]);
    expect(started(mini)).toBe(1);
  });
});
