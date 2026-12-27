/**
 * Card RV3b (24 December 2026), on card GS2's scaffold: the Google search profile's sign-in recipe on a second node. Only the machine that holds `gsearch` starts it, the one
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
/** Card RV3b: what happens on the machine between the attempt's start and the recipe's first keystroke (import, queue, Chrome's start). */
let beforeKeystroke: (() => Promise<void>) | null = null;
vi.mock("../src/recipes/run.ts", async (original) => ({
  ...(await original<typeof import("../src/recipes/run.ts")>()),
  runRefresh: async (registry: Registry, profile: { id: string }, _logger: unknown, options: { beforeTyping?: () => Promise<boolean> } = {}) => {
    runs.push(`${registry.config.node}:${profile.id}`);
    if (beforeKeystroke) await beforeKeystroke();
    // As run.ts does: the recipe asks before its first keystroke, and a "no" ends the run before any.
    if (options.beforeTyping && !(await options.beforeTyping())) return { ok: false, heldBack: true, result: { ok: false, reason: "step_failed", step: "email", detail: "this machine no longer holds the profile, so nothing was typed" } };
    typed.push(registry.config.node);
    return { ok: false, result: { ok: false, reason: "login_required", step: "answer", detail: "Google asked for more than the password" } };
  },
}));
const typed: string[] = [];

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
    config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => 1000, signInWriteWaitMs: 50,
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
  typed.length = 0;
  beforeKeystroke = null;
  told = vi.spyOn(handlerFor("notify")!, "handle").mockResolvedValue(undefined as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});


const wallInput = (during: "keepalive" | "operator") => ({ profile: "gsearch", kind: "login" as const, url: "https://accounts.google.com/signin", reason: "signed out", during });

describe("card RV3b: the hold asked once more, directly, before the first keystroke", () => {
  it("B1: the hold goes in the gap between the start and the first keystroke: nothing typed, nothing counted or published, the day's attempt whole for the new holder", async () => {
    const { mini, linuxbox } = await pair();
    beforeKeystroke = async () => {
      at(HOLD_MS + 120_000);
      await linuxbox.holds.tick();
      await mini.holds.tick();
      expect(mini.holds.held("gsearch")).toBe(false);
    };
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    beforeKeystroke = null;
    expect(runs).toEqual(["mini:gsearch"]);
    expect(typed).toEqual([]);
    expect(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).toEqual([]);
    expect(mini.registry.store.signInAttempt("gsearch")).toBeNull();
    expect(said(mini, "challenge.sign_in_refunded")).toHaveLength(1);
    expect(said(mini, "challenge.sign_in_waits")).toEqual([expect.stringMatching(/^waits for the hold: .*the hold went after it was chosen and before anything was typed/)]);
    expect(told).toHaveBeenCalledTimes(1);
    // The document the mini wrote carries no attempt: the new holder starts its own, once.
    linuxbox.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (linuxbox.registry.signInRunning("gsearch")) await flush();
    expect(typed).toEqual(["linuxbox"]);
  });

  it("B2: the hold still there: the first keystroke goes and the attempt is counted for both, once, at that moment", async () => {
    const { mini } = await pair();
    let during = -1;
    beforeKeystroke = async () => {
      during = (mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).length;
    };
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    expect(during).toBe(0);
    expect(typed).toEqual(["mini"]);
    expect(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).toHaveLength(1);
    expect(started(mini)).toBe(1);
  });

  it("B3: a renewal that was only late: one round of the holds first, and the keystroke goes", async () => {
    const { mini } = await pair();
    beforeKeystroke = async () => {
      // The hold's time ran out locally with nobody else having taken it.
      at(HOLD_MS + 20_000);
      expect(mini.holds.held("gsearch")).toBe(false);
    };
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    expect(typed).toEqual(["mini"]);
  });

  it("B5: a run that ends before it reaches the keystroke (Chrome would not start) is counted for both, as it always was", async () => {
    const { mini } = await pair();
    beforeKeystroke = async () => {
      throw new Error("Chrome would not start");
    };
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    expect(typed).toEqual([]);
    expect(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).toHaveLength(1);
    expect(started(mini)).toBe(1);
  });

  it("B4: a hold lost before the first keystroke does not count against the day's cap here either", async () => {
    const { mini, linuxbox } = await pair();
    beforeKeystroke = async () => {
      at(HOLD_MS + 120_000);
      await linuxbox.holds.tick();
      await mini.holds.tick();
    };
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    beforeKeystroke = null;
    expect(said(mini, "challenge.sign_in_refunded")).toHaveLength(1);
    // The linuxbox goes quiet and the hold comes back to the mini within the day: the cap is one a day, and nothing of it was spent.
    let t = HOLD_MS + 120_000;
    for (let i = 0; i < 12 && !mini.holds.usable("gsearch"); i++) {
      t += HOLD_MS;
      at(t);
      await mini.holds.tick();
    }
    expect(mini.holds.usable("gsearch")).toBe(true);
    mini.registry.raiseChallenge({ ...wallInput("keepalive"), url: "https://accounts.google.com/signin?again" });
    await flush();
    while (mini.registry.signInRunning("gsearch")) await flush();
    expect(typed).toEqual(["mini"]);
  });

  it("B6: the count is written in the hold document and confirmed before the keystroke, however slowly", async () => {
    const { mini } = await pair();
    const order: string[] = [];
    const write = mini.holds.writeNow.bind(mini.holds);
    vi.spyOn(mini.holds, "writeNow").mockImplementation(async (id: string) => {
      order.push(`write starts, counted ${(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).length}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const done = await write(id);
      order.push("write confirmed");
      return done;
    });
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(order).toEqual(["write starts, counted 1", "write confirmed"]);
    expect(typed).toEqual(["mini"]);
    expect(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).toHaveLength(1);
    // The document the other machine reads has the count.
    expect(mini.holds.documentTimes("gsearch", SIGN_IN_KEY)).toHaveLength(1);
  });

  it.each([
    ["is refused", async () => false],
    ["throws", async () => Promise.reject(new Error("the line is down"))],
    ["never answers", () => new Promise<boolean>(() => undefined)],
  ])("B7: a write that %s: nothing typed, the count taken back, the wall waits, and the other machine may type once", async (_name, how) => {
    const { mini, linuxbox } = await pair();
    vi.spyOn(mini.holds, "writeNow").mockImplementation(how as never);
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(typed).toEqual([]);
    expect(mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []).toEqual([]);
    expect(mini.registry.store.signInAttempt("gsearch")).toBeNull();
    expect(said(mini, "challenge.sign_in_refunded")).toHaveLength(1);
    expect(said(mini, "challenge.sign_in_waits")).toEqual([expect.stringMatching(/could not be written in the hold document in time, so nothing was typed/)]);
    // The day's figure stays at one for both: the other machine types once, and no second attempt follows on either.
    at(HOLD_MS + 120_000);
    await linuxbox.holds.tick();
    await mini.holds.tick();
    linuxbox.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (linuxbox.registry.signInRunning("gsearch")) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(typed).toEqual(["linuxbox"]);
    linuxbox.registry.raiseChallenge({ ...wallInput("keepalive"), url: "https://accounts.google.com/signin?again" });
    mini.registry.raiseChallenge({ ...wallInput("keepalive"), url: "https://accounts.google.com/signin?again" });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(typed).toEqual(["linuxbox"]);
  });
});
