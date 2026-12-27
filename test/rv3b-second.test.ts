/** Second reading of card RV3b (24 December 2026), on its own scaffold: a count that reaches the hold document after the attempt was given back. All pass on d0f957d7. */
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

/** Commits of the mini held up: `before` they land, or `after`, the answer alone. */
const slow: { where: "before" | "after" | null; p: Promise<void> } = { where: null, p: Promise.resolve() };
function slowed<T extends { commit: (...a: never[]) => Promise<unknown> }>(client: T): T {
  const commit = client.commit.bind(client) as (...a: never[]) => Promise<unknown>;
  return Object.assign(Object.create(client) as T, {
    commit: async (...a: never[]) => {
      const { where, p } = slow;
      if (where === "before") await p;
      const done = await commit(...a);
      if (where === "after") await p;
      return done;
    },
  });
}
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
  const holds = new Holds({ node: name, store: new HoldsStore(() => ({ store: name === "mini" ? slowed(fs.client(name)) : fs.client(name), owner: "owner" })), state: new RegistryHoldState({ registry }), identities: () => config.holds.identities, prefer: () => ({}), peers: () => config.holds.peers, record: () => {} });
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
  for (const where of ["before", "after"] as const) {
    it(`L1 (${where}): the count lands after the attempt was given back: gone again with the mini's next write, and the other machine types once`, async () => {
      const { mini, linuxbox } = await pair();
      let land = () => {};
      beforeKeystroke = async () => { slow.where = where; slow.p = new Promise((r) => { land = r; }); };
      mini.registry.raiseChallenge(wallInput("keepalive"));
      await flush();
      while (mini.registry.signInRunning("gsearch")) await new Promise((r) => setTimeout(r, 5));
      beforeKeystroke = null;
      slow.where = null;
      expect([typed, said(mini, "challenge.sign_in_refunded").length, mini.registry.store.standbyUse("gsearch", 0)[SIGN_IN_KEY] ?? []]).toEqual([[], 1, []]);
      land();
      await new Promise((r) => setTimeout(r, 20));
      // It is in the document now.
      expect(mini.holds.documentTimes("gsearch", SIGN_IN_KEY)).toHaveLength(1);
      at(45_000);
      await mini.holds.tick();
      expect(mini.holds.documentTimes("gsearch", SIGN_IN_KEY)).toHaveLength(0);
      at(HOLD_MS + 200_000);
      await linuxbox.holds.tick();
      await mini.holds.tick();
      linuxbox.registry.raiseChallenge(wallInput("keepalive"));
      await flush();
      while (linuxbox.registry.signInRunning("gsearch")) await new Promise((r) => setTimeout(r, 5));
      expect(typed).toEqual(["linuxbox"]);
    });
  }

  it("L2: the mini stops right after the late landing: the other machine takes the count over and types nothing that day", async () => {
    const { mini, linuxbox } = await pair();
    let land = () => {};
    beforeKeystroke = async () => { slow.where = "before"; slow.p = new Promise((r) => { land = r; }); };
    mini.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (mini.registry.signInRunning("gsearch")) await new Promise((r) => setTimeout(r, 5));
    beforeKeystroke = null;
    slow.where = null;
    land();
    await new Promise((r) => setTimeout(r, 20));
    at(HOLD_MS + 200_000);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("gsearch")).toBe(true);
    linuxbox.registry.raiseChallenge(wallInput("keepalive"));
    await flush();
    while (linuxbox.registry.signInRunning("gsearch")) await new Promise((r) => setTimeout(r, 5));
    expect(typed).toEqual([]);
    expect(told.mock.calls.length).toBeGreaterThan(0);
  });
});
