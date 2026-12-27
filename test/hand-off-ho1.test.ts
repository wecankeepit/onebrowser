/**
 * Card HO1 (23 December 2026; contract multi-node §14.1): a hand-off that begins is told before it begins. A machine that stops while a pass's one-time code is being
 * drawn or spent leaves a hold document whose `nextDue` is the usual wait after a failed run, so the machine that takes over is not due at once, nor is the same one
 * after a restart; a hand-off that cannot be told is not begun; and how it ended is written at once.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HOLD_MS } from "../src/holds/document.ts";
import { registerRecipe, type RecipeContext, type RefreshResult } from "../src/recipes/index.ts";
import { beginHandOff, runRefresh, TELL_AGAIN_MS, TELL_TRIES, waitAfterFailure } from "../src/recipes/run.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const logger = pino({ level: "silent" });
const HOUR = 3_600_000;
const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const iso = (ms: number) => new Date(BASE + ms).toISOString();

let during: (context: RecipeContext) => Promise<RefreshResult> = async () => ({ ok: true, detail: "done" });
registerRecipe({ name: "ho1-recipe", run: (context) => during(context) });

let fs: FakeFirestore;
let dir: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
  dir = mkdtempSync(join(tmpdir(), "ho1-"));
  writeFileSync(join(dir, "s"), "fixture");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function makeNode(name: string, governed = true) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles = [doc.profiles[0], { id: "bcpl", class: "subs", cdp_port: 7721, domains: ["wsj.com"], refresh: { recipe: "ho1-recipe", margin: "6h" }, secrets: { wsj_email: `file:${join(dir, "s")}` } }];
  if (governed) doc.holds = { enabled: true, identities: ["anon", "bcpl"], prefer: { bcpl: "mini" }, peers: ["mini", "linuxbox"] };
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => config.holds.identities,
    prefer: () => ({ bcpl: "mini" }),
    peers: () => config.holds.peers,
    record: () => {},
  });
  if (governed) registry.setHolds(holds);
  registry.store.noteFirstSignIn("bcpl", "worked");
  return { name, registry, holds, store: registry.store, profile: registry.profile("bcpl")! };
}
type Node = ReturnType<typeof makeNode>;
const good = (node: Node, ranMs: number, nextMs: number, expiresMs: number | null) =>
  node.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(ranMs), last_result: "ok", next_at: iso(nextMs), expires_at: expiresMs === null ? null : iso(expiresMs) });
const begin = (node: Node, againMs = 0) => beginHandOff(node.registry, node.profile, "bcpl-wsj", waitAfterFailure(node.profile, 9 * 60_000), Date.now, againMs);
/** What the other machine reads: a node of its own on the same documents, taking over once the holder has gone silent. */
async function takeOver(node: Node, from = 0) {
  for (let i = 0; i <= 8; i++) {
    at(from + HOLD_MS + READ_EVERY_MS + i * 40_000);
    await node.holds.tick();
  }
  expect(node.holds.usable("bcpl")).toBe(true);
}
const due = (node: Node) => Date.parse(node.store.keepalive("bcpl").next_at!) <= Date.now();

describe("a machine that dies in the middle of a hand-off", () => {
  it("without a word of it the taker is due at once (the gap); with it, it waits the usual time, and knows the pass's true end", async () => {
    for (const told of [false, true]) {
      fs = new FakeFirestore();
      at(0);
      const mini = makeNode("mini");
      const linuxbox = makeNode("linuxbox");
      good(mini, -80 * HOUR, -HOUR, -2 * HOUR);
      good(linuxbox, -160 * HOUR, -150 * HOUR, -88 * HOUR);
      await mini.holds.tick();
      if (told) expect(await begin(mini)).toBe(true);
      // The mini is gone here: no renewal, no end of the run.
      await takeOver(linuxbox);
      expect(due(linuxbox)).toBe(!told);
      expect(linuxbox.store.keepalive("bcpl").expires_at).toBe(iso(-2 * HOUR));
      if (told) expect(linuxbox.store.keepalive("bcpl").next_at).toBe(iso(6 * HOUR));
    }
  });

  it("a taker whose own row is that same last good run waits too", async () => {
    const mini = makeNode("mini");
    const linuxbox = makeNode("linuxbox");
    // linuxbox made the last good run itself, or took the profile over once since: both know the same one.
    for (const node of [mini, linuxbox]) good(node, -80 * HOUR, -HOUR, -2 * HOUR);
    await mini.holds.tick();
    expect(await begin(mini)).toBe(true);
    await takeOver(linuxbox);
    expect(linuxbox.store.keepalive("bcpl")).toMatchObject({ last_result: "ok", next_at: iso(6 * HOUR), expires_at: iso(-2 * HOUR) });
  });

  it("the same machine after a restart waits by its own row, and says what happened in one event", async () => {
    const mini = makeNode("mini");
    good(mini, -80 * HOUR, -HOUR, -2 * HOUR);
    await mini.holds.tick();
    expect(await begin(mini)).toBe(true);
    expect(mini.store.keepalive("bcpl")).toMatchObject({ last_at: iso(0), last_result: "error", next_at: iso(6 * HOUR), expires_at: iso(-2 * HOUR) });
    // The last good run is kept beside it, for the document.
    expect(mini.store.refreshHold("bcpl")).toMatchObject({ ran_at: iso(-80 * HOUR), held_since: null });
    const events = mini.registry.status().events.filter((e) => e.type === "refresh.hand_off");
    expect(events).toHaveLength(1);
    expect(events[0]!.msg).toContain(iso(6 * HOUR));
  });
});

describe("a hand-off that cannot be told is not begun", () => {
  it("tries the document three times inside a hold's length, then says no; an outage that ends in between does not stop it", async () => {
    expect(TELL_TRIES * TELL_AGAIN_MS).toBeLessThan(HOLD_MS);
    const mini = makeNode("mini");
    good(mini, -80 * HOUR, -HOUR, -2 * HOUR);
    await mini.holds.tick();
    fs.down.add("mini");
    expect(await begin(mini)).toBe(false);
    expect(mini.registry.status().events.filter((e) => e.type === "refresh.hand_off")).toEqual([]);
    const later = begin(mini, 20);
    setTimeout(() => fs.down.delete("mini"), 5);
    expect(await later).toBe(true);
  });

  it("nor on a node that does not hold the profile; a profile no hold governs is not asked", async () => {
    const mini = makeNode("mini");
    const linuxbox = makeNode("linuxbox");
    await mini.holds.tick();
    await linuxbox.holds.tick();
    expect(await begin(linuxbox)).toBe(false);
    expect(await begin(makeNode("alone", false))).toBe(true);
  });

  it("the Journal's recipe asks before the library is asked for its code, and stops on a no", () => {
    const source = readFileSync(new URL("../src/recipes/bcpl-wsj.ts", import.meta.url), "utf8");
    const renew = source.slice(source.indexOf("async function renewThroughTheOperator"));
    const order = ["renewalHeld(", "context.beginsHandOff())) {", "detail: `${HAND_OFF_NOT_TOLD}", "captureHandOff(", "context.browse!("].map((s) => renew.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe("the Times pass", () => {
  it("is told before the news page, whose link carries the code, is opened, and stops on a no", () => {
    const source = readFileSync(new URL("../src/recipes/pgcmls-nytimes.ts", import.meta.url), "utf8");
    const marks = ['context.step("catalog-login")', "context.beginsHandOff())) {", "detail: `${HAND_OFF_NOT_TOLD}", 'context.step("news-suite")', "visit(context, newsSuiteUrl", "redeemButton.click("];
    const order = marks.map((s) => source.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(source.indexOf("newsSuiteUrl, \"news-suite\"")).toBeGreaterThan(order[2]!);
  });
});

describe("a whole run (a stub browser)", () => {
  function supervise(node: Node) {
    const open: unknown[] = [];
    const page = { isClosed: () => false, url: () => "about:blank", on() {}, evaluate: async () => ({ links: [], buttons: [], region: "", body: "" }), locator: () => ({ count: async () => 0 }), close: async () => { open.splice(0); } };
    const context = { pages: () => [...open], newCDPSession: async () => ({ send: async () => ({ targetInfo: { targetId: "T" } }), detach: async () => {} }), waitForEvent: () => new Promise(() => {}) };
    const newBrowserCDPSession = async () => ({ send: async (method: string) => (method === "Target.createTarget" ? (open.push(page), { targetId: "T" }) : {}), detach: async () => {} });
    node.registry.attach({ profile: node.profile, state: "running", pid: null, memMb: 1, crashLooped: false, on() {}, browser: { isConnected: () => true, contexts: () => [context], newBrowserCDPSession } } as unknown as ChromeSupervisor);
  }
  const told = async () => {
    const reader = makeNode("linuxbox");
    await takeOver(reader, Date.now() - BASE);
    return reader.store.keepalive("bcpl");
  };
  const resolver = () => new SecretResolver({ allowFile: true });

  it("a good end is in the document at once, and the taker has the new pass; a failed one keeps the wait that was told", async () => {
    for (const ok of [true, false]) {
      fs = new FakeFirestore();
      at(0);
      const mini = makeNode("mini");
      supervise(mini);
      good(mini, -80 * HOUR, -HOUR, -2 * HOUR);
      await mini.holds.tick();
      during = async (context) => {
        expect(await context.beginsHandOff!()).toBe(true);
        at(60_000);
        return ok ? { ok: true, detail: "renewed", expires_at: iso(72 * HOUR) } : { ok: false, reason: "step_failed", step: "hand-off", detail: "no", quiet: true };
      };
      const run = await runRefresh(mini.registry, mini.profile, logger, { resolver: resolver() });
      expect(run.ok).toBe(ok);
      // No renewal of the hold after the run: what the taker reads is what the run's end wrote.
      expect(await told()).toMatchObject(ok ? { expires_at: iso(72 * HOUR), next_at: iso(66 * HOUR) } : { expires_at: iso(-2 * HOUR), next_at: iso(6 * HOUR) });
    }
  });

  it("a run with no hand-off writes nothing of its own; a sign-in recipe is not given the word at all", async () => {
    const mini = makeNode("mini");
    supervise(mini);
    await mini.holds.tick();
    const write = vi.spyOn(mini.holds, "writeNow");
    during = async () => ({ ok: true, detail: "the pass holds" });
    await runRefresh(mini.registry, mini.profile, logger, { resolver: resolver() });
    expect(write).not.toHaveBeenCalled();
    let given: unknown = "unset";
    during = async (context) => { given = context.beginsHandOff; return { ok: true, detail: "signed in" }; };
    await runRefresh(mini.registry, mini.profile, logger, { resolver: resolver(), recipe: "ho1-recipe" });
    expect(given).toBeUndefined();
  });
});
