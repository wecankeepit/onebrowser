import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HOLD_MS, EMPTY_STATE } from "../src/holds/document.ts";
import { grantedElsewhere } from "../src/recipes/bcpl-wsj.ts";
import { HAND_OFF_CLEARED_PARAM, renewalHeld } from "../src/recipes/renewal-hold.ts";
import { RefreshNotHeldError, RefreshUnavailableError, runRefresh } from "../src/recipes/run.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const logger = pino({ level: "silent" });
const HOUR = 3_600_000;
const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const iso = (ms: number) => new Date(BASE + ms).toISOString();
const secrets = { wsj_email: "env:RF1_EMAIL", wsj_password: "env:RF1_PASSWORD" };
const BCPL = { id: "bcpl", class: "subs", cdp_port: 7721, domains: ["wsj.com"], refresh: { recipe: "bcpl-wsj", margin: "2h" }, secrets };
const TOKEN = "xxxx-token-rf1rf1rf1rf1rf1rf1rf1";

let fs: FakeFirestore;
let dir: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
  dir = mkdtempSync(join(tmpdir(), "rf1-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const docFor = (node: string) => {
  const doc = baseConfig() as any;
  doc.node = node;
  doc.profiles = [doc.profiles[0], BCPL];
  doc.holds = { enabled: true, identities: ["anon", "bcpl"], prefer: { bcpl: "mini" }, peers: ["mini", "linuxbox"] };
  return doc;
};

function makeNode(name: string) {
  const config = parseConfig(yaml(docFor(name)));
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
  registry.setHolds(holds);
  if (name !== "mini") registry.store.noteFirstSignIn("bcpl", "worked");
  return { name, registry, holds, state, store: registry.store };
}
type Node = ReturnType<typeof makeNode>;

async function pair() {
  const mini = makeNode("mini");
  const linuxbox = makeNode("linuxbox");
  await mini.holds.tick();
  await linuxbox.holds.tick();
  return { mini, linuxbox };
}
const refreshOf = (node: Node) => node.state.snapshot("bcpl").refresh as Record<string, any> | undefined;
const good = (node: Node, ranMs: number, nextMs: number, expiresMs: number | null) =>
  node.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(ranMs), last_result: "ok", next_at: iso(nextMs), expires_at: expiresMs === null ? null : iso(expiresMs) });
const failed = (node: Node, atMs: number, nextMs: number | null = null) =>
  node.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(atMs), last_result: "error", next_at: nextMs === null ? null : iso(nextMs), expires_at: null });

describe("a refresh is made on the node that holds the profile (1)", () => {
  it("a node that does not hold it is refused by name before anything starts; the holder is not", async () => {
    const { mini, linuxbox } = await pair();
    const profile = linuxbox.registry.profile("bcpl")!;
    const error = await runRefresh(linuxbox.registry, profile, logger).catch((e) => e);
    expect(error).toBeInstanceOf(RefreshNotHeldError);
    expect(error.holder).toBe("mini");
    expect(linuxbox.registry.status().events.filter((e) => e.type.startsWith("refresh."))).toEqual([]);
    // The holder is asked nothing here: with no browser behind it the run reaches the profile's own state.
    const held = await runRefresh(mini.registry, mini.registry.profile("bcpl")!, logger).catch((e) => e);
    expect(held).toBeInstanceOf(RefreshUnavailableError);
  });

  it("a node that holds it but has not passed its take-over wait is refused with no holder named", async () => {
    const { mini, linuxbox } = await pair();
    at(HOLD_MS + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.holds.held("bcpl")).toBe(true);
    expect(linuxbox.holds.usable("bcpl")).toBe(false);
    const error = await runRefresh(linuxbox.registry, linuxbox.registry.profile("bcpl")!, logger).catch((e) => e);
    expect(error).toBeInstanceOf(RefreshNotHeldError);
    expect(error.holder).toBeNull();
    expect(mini.holds.held("bcpl")).toBe(false);
  });

  it("a profile no hold governs, or a node with holds off, is not asked", async () => {
    const config = parseConfig(yaml((() => { const doc = docFor("linuxbox"); doc.holds = { enabled: false }; return doc; })()));
    const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    expect(await runRefresh(registry, registry.profile("bcpl")!, logger).catch((e) => e)).toBeInstanceOf(RefreshUnavailableError);
  });

  it("his first sign-in's recipe (V7's press) still runs on a node that does not hold the profile", async () => {
    const { linuxbox } = await pair();
    const error = await runRefresh(linuxbox.registry, linuxbox.registry.profile("bcpl")!, logger, { recipe: "bcpl-wsj" }).catch((e) => e);
    expect(error).not.toBeInstanceOf(RefreshNotHeldError);
    expect(error).toBeInstanceOf(RefreshUnavailableError);
  });

  it("the route answers 409 not_the_holder with the holder, and starts and reads nothing", async () => {
    const { linuxbox } = await pair();
    const file = join(dir, "profiles.yaml");
    writeFileSync(file, yaml(docFor("linuxbox")));
    const configStore = new ConfigStore(file);
    await configStore.load();
    const app = buildApp({ logger, configStore, registry: linuxbox.registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null });
    await app.ready();
    try {
      const answer = await app.inject({ method: "POST", url: "/api/profiles/bcpl/refresh", headers: { authorization: `Bearer ${TOKEN}` } });
      expect(answer.statusCode).toBe(409);
      expect(answer.json()).toMatchObject({ error: "not_the_holder", profile: "bcpl", holder: "mini" });
      expect(linuxbox.registry.status().events.filter((e) => e.type.startsWith("refresh."))).toEqual([]);
      expect(linuxbox.store.keepalive("bcpl").last_at).toBeNull();
    } finally {
      await app.close();
    }
  });
});

describe("a hold about this node's own session (2)", () => {
  it("keeps apart from the carried hold, ends only at this node's good run or his word, and a later good run adopted from the other node does not end it", async () => {
    const { mini } = await pair();
    good(mini, -10 * HOUR, -4 * HOUR, 62 * HOUR);
    mini.store.setLocalRefreshHold("bcpl", iso(-HOUR));
    const hold = () => ({ ...mini.store.refreshHold("bcpl") });
    expect(hold()).toMatchObject({ held_since: null, local_held_since: iso(-HOUR) });
    expect(renewalHeld(hold(), undefined)).toBe(true);
    // The other node's good run, later than the hold, is adopted into `ran_at` and does not lift it.
    mini.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 10 * 60_000, nextDue: BASE + 5 * HOUR, expiresAt: BASE + 62 * HOUR } });
    expect(hold().ran_at).toBe(iso(-10 * 60_000));
    expect(hold().local_held_since).toBe(iso(-HOUR));
    expect(renewalHeld(hold(), undefined)).toBe(true);
    expect(renewalHeld(hold(), iso(-2 * HOUR))).toBe(true);
    expect(renewalHeld(hold(), iso(-30 * 60_000))).toBe(false);
    // This node's own good run ends it.
    mini.store.clearLocalRefreshHold("bcpl");
    expect(renewalHeld(hold(), undefined)).toBe(false);
  });

  it("is told to nobody: the document carries three times of the last good run and no heldSince, whatever the last run was", async () => {
    const { mini } = await pair();
    good(mini, -10 * HOUR, -4 * HOUR, 62 * HOUR);
    failed(mini, -HOUR);
    mini.store.setLocalRefreshHold("bcpl", iso(-HOUR));
    expect(refreshOf(mini)).toEqual({ ranAt: BASE - 10 * HOUR, nextDue: BASE - 4 * HOUR, expiresAt: BASE + 62 * HOUR });
    expect(Object.keys(refreshOf(mini)!)).not.toContain("heldSince");
  });

  it("a take-over during it: the taker, with an older expiry and a failed run of its own, takes the pass's true end, so there is no hand-off inside the pass", async () => {
    const mini = makeNode("mini");
    const linuxbox = makeNode("linuxbox");
    good(mini, -10 * HOUR, 5 * HOUR, 62 * HOUR);
    failed(mini, -HOUR, 5 * HOUR);
    mini.store.setLocalRefreshHold("bcpl", iso(-HOUR));
    await mini.holds.tick();
    // linuxbox: an older pass, then a failed run of its own, later than the mini's good one.
    good(linuxbox, -90 * HOUR, -20 * HOUR, -18 * HOUR);
    failed(linuxbox, -30 * 60_000);
    at(HOLD_MS + READ_EVERY_MS);
    await linuxbox.holds.tick();
    expect(linuxbox.store.refreshHold("bcpl")).toMatchObject({ ran_at: iso(-10 * HOUR), expires_at: iso(62 * HOUR), held_since: null, local_held_since: null });
    // What a recipe is given as the pass's end (`previous.expires_at`) is the document's, though its own last run failed.
    expect(linuxbox.store.keepalive("bcpl")).toMatchObject({ last_result: "error", expires_at: iso(62 * HOUR) });
    // A later expiry of its own is not lowered.
    linuxbox.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(-HOUR), last_result: "ok", next_at: iso(HOUR), expires_at: iso(70 * HOUR) });
    linuxbox.store.raiseKeepaliveTimes("bcpl", iso(HOUR), iso(62 * HOUR));
    expect(linuxbox.store.keepalive("bcpl").expires_at).toBe(iso(70 * HOUR));
  });

  it("another failed run, with no hold at all, tells the last good run's ranAt and expiresAt, and the later of the two next tries as nextDue, without heldSince (the related question)", async () => {
    const { mini } = await pair();
    good(mini, -10 * HOUR, -4 * HOUR, 62 * HOUR);
    // Failed: its own planned next try (6 h) is ahead of the good run's, which is past.
    failed(mini, -HOUR, 5 * HOUR);
    expect(refreshOf(mini)).toEqual({ ranAt: BASE - 10 * HOUR, nextDue: BASE + 5 * HOUR, expiresAt: BASE + 62 * HOUR });
    // No planned next try: the good run's stands. An earlier one never brings the time back.
    failed(mini, -HOUR);
    expect(refreshOf(mini)).toEqual({ ranAt: BASE - 10 * HOUR, nextDue: BASE - 4 * HOUR, expiresAt: BASE + 62 * HOUR });
    failed(mini, -HOUR, -8 * HOUR);
    expect(refreshOf(mini)!.nextDue).toBe(BASE - 4 * HOUR);
  });

  it("a failed hand-off, and a take-over ten minutes later: the taker waits for the planned time, with no second hand-off before it", async () => {
    const mini = makeNode("mini");
    const linuxbox = makeNode("linuxbox");
    good(mini, -80 * HOUR, -74 * HOUR, 0);
    // The hand-off failed 10 minutes ago and planned its next try in 6 h (card LC3's once-more is 15 minutes: the same shape).
    failed(mini, -10 * 60_000, 6 * HOUR);
    await mini.holds.tick();
    const told = mini.state.snapshot("bcpl").refresh!;
    expect(told).toMatchObject({ ranAt: BASE - 80 * HOUR, nextDue: BASE + 6 * HOUR, expiresAt: BASE });
    expect(told).not.toHaveProperty("heldSince");
    good(linuxbox, -90 * HOUR, -84 * HOUR, -18 * HOUR);
    at(HOLD_MS + READ_EVERY_MS);
    await linuxbox.holds.tick();
    // The taker is due at the planned time, not at once: the scheduler's own row says so.
    expect(linuxbox.store.keepalive("bcpl")).toMatchObject({ next_at: iso(6 * HOUR), expires_at: iso(0) });
    expect(Date.parse(linuxbox.store.keepalive("bcpl").next_at!)).toBeGreaterThan(Date.now());
  });

  it("a new pass made by the other node ends it; that node's checks of the same pass, or a pass with no end told, do not", () => {
    const mini = makeNode("mini");
    good(mini, -10 * HOUR, -4 * HOUR, 20 * HOUR);
    mini.store.setLocalRefreshHold("bcpl", iso(-HOUR));
    const told = (ran: number, end: number | null) => {
      mini.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE + ran, nextDue: BASE + ran + 6 * HOUR, expiresAt: end === null ? null : BASE + end } });
      return renewalHeld(mini.store.refreshHold("bcpl"), undefined);
    };
    at(30 * HOUR);
    expect(told(2 * HOUR, 20 * HOUR)).toBe(true);
    expect(told(-2 * HOUR, 92 * HOUR)).toBe(true);
    good(mini, -10 * HOUR, -4 * HOUR, 20 * HOUR);
    mini.store.setRefreshGood("bcpl", iso(3 * HOUR), iso(9 * HOUR), iso(20 * HOUR));
    expect(told(21 * HOUR, 93 * HOUR)).toBe(false);
  });

  /** The holder goes silent at 0; the other node takes the profile and is past its take-over wait. */
  const taken = async (from: Node, to: Node) => {
    await from.holds.tick();
    for (let i = 0; i <= 8; i++) {
      at(HOLD_MS + READ_EVERY_MS + i * 40_000);
      await to.holds.tick();
    }
    expect(to.holds.usable("bcpl")).toBe(true);
  };

  it("a take-over soon after a failed hand-off: a taker whose own last run failed too, later than the last good one, also waits for the planned time", async () => {
    const mini = makeNode("mini");
    const linuxbox = makeNode("linuxbox");
    for (const node of [mini, linuxbox]) good(node, -80 * HOUR, -74 * HOUR, 0);
    failed(linuxbox, -7 * HOUR, -HOUR);
    failed(mini, -10 * 60_000, 6 * HOUR);
    await taken(mini, linuxbox);
    expect(linuxbox.store.keepalive("bcpl")).toMatchObject({ last_result: "error", last_at: iso(-7 * HOUR), next_at: iso(6 * HOUR) });
  });

  it.each(["local", "carried"])("the word has ended a %s hold and the hand-off it allowed failed: the taker waits for that run's planned time", async (which) => {
    const mini = makeNode("mini");
    const linuxbox = makeNode("linuxbox");
    good(mini, -80 * HOUR, -74 * HOUR, -8 * HOUR);
    if (which === "local") mini.store.setLocalRefreshHold("bcpl", iso(-20 * HOUR));
    else mini.store.setRefreshHold("bcpl", { held_since: iso(-20 * HOUR) });
    mini.store.setRefreshHold("bcpl", { cleared_at: iso(-HOUR) });
    failed(mini, -10 * 60_000, 6 * HOUR);
    await taken(mini, linuxbox);
    expect(renewalHeld(linuxbox.store.refreshHold("bcpl"), undefined)).toBe(false);
    expect(linuxbox.store.keepalive("bcpl").next_at).toBe(iso(6 * HOUR));
  });

  it("an older document does not give an end to this node's own later good run that knows none", () => {
    const mini = makeNode("mini");
    good(mini, -HOUR, 5 * HOUR, null);
    mini.state.seed("bcpl", { ...EMPTY_STATE(), refresh: { ranAt: BASE - 80 * HOUR, nextDue: BASE - 74 * HOUR, expiresAt: BASE - 8 * HOUR } });
    expect(mini.store.keepalive("bcpl")).toMatchObject({ last_at: iso(-HOUR), next_at: iso(5 * HOUR), expires_at: null });
  });

  it("a carried hold is still told, with heldSince, as before (B unchanged)", async () => {
    const { mini } = await pair();
    good(mini, -10 * HOUR, -4 * HOUR, 62 * HOUR);
    failed(mini, -HOUR);
    mini.store.setRefreshHold("bcpl", { held_since: iso(-2 * HOUR) });
    expect(refreshOf(mini)).toEqual({ ranAt: BASE - 10 * HOUR, nextDue: BASE - 4 * HOUR, expiresAt: BASE + 62 * HOUR, heldSince: BASE - 2 * HOUR });
  });

  it("a store from before the column keeps its carried hold, and reads it as held", () => {
    const db = new DatabaseSync(":memory:");
    const upTo = MIGRATIONS.findIndex((m) => m.name === "089-refresh-hold-local");
    for (const migration of MIGRATIONS.slice(0, upTo)) db.exec(migration.sql);
    db.prepare("INSERT INTO refresh_hold (profile, ran_at, next_due, held_since) VALUES ('bcpl', ?, ?, ?)").run(iso(-20 * HOUR), iso(-14 * HOUR), iso(-12 * HOUR));
    db.exec(MIGRATIONS[upTo]!.sql);
    const row = db.prepare("SELECT ran_at, next_due, expires_at, held_since, local_held_since, cleared_at FROM refresh_hold WHERE profile = 'bcpl'").get() as any;
    expect(row).toMatchObject({ held_since: iso(-12 * HOUR), local_held_since: null });
    expect(renewalHeld({ ...row }, undefined)).toBe(true);
    expect(renewalHeld({ ...row }, iso(-6 * HOUR))).toBe(false);
  });
});

describe("which stop begins which hold (A and B)", () => {
  const reading = { characters: 800, paragraphs: 2, url: "https://www.wsj.com/articles/x" } as any;
  it("a stop begins a local hold only when called so; a held one begins none", () => {
    expect(grantedElsewhere(reading, false, true)).toMatchObject({ ok: false, beginsHold: "local" });
    expect(grantedElsewhere(reading, false)).toMatchObject({ ok: false, beginsHold: true });
    expect(grantedElsewhere(reading, true)).not.toHaveProperty("beginsHold");
    expect(grantedElsewhere(reading, true, true)).not.toHaveProperty("beginsHold");
  });

  it("only the two stops inside the pass (no hand-off run in that run) are local; the one after a hand-off is carried", async () => {
    const source = (await import("node:fs")).readFileSync(new URL("../src/recipes/bcpl-wsj.ts", import.meta.url), "utf8");
    const calls = [...source.matchAll(/return grantedElsewhere\(([^)]*)\)/g)].map((m) => m[1]!.replace(/\s/g, ""));
    expect(calls).toEqual(["before,true", "again,false,true", "before,false,true"]);
    // Card WR1: the one after the redemption is marked with the end it made (`redeemed`), still the named, held stop.
    expect(source).toContain("return marked(grantedElsewhere(after, false));");
    expect(source.indexOf("grantedElsewhere(after,false)".replace(",", ", "))).toBeGreaterThan(source.indexOf("context.step(\"hand-off\")"));
  });

  it("a good sign-in recipe does not end the hold; the pass's own good refresh does", () => {
    const source = readFileSync(new URL("../src/recipes/run.ts", import.meta.url), "utf8");
    // Card WR1: a failure that carries `redeemed` is no good run and ends no hold; `finish` is told of the wall that stood (`wallTry`).
    expect(source).toContain("if (result.ok && !signIn) registry.store.clearLocalRefreshHold(profile.id);");
    expect(source).toContain("Boolean(options.recipe), wallTry);");
  });

  it("this node's good run, in `finish`, clears its local hold, and a stop beginning one writes it apart from the carried hold", async () => {
    const source = (await import("node:fs")).readFileSync(new URL("../src/recipes/run.ts", import.meta.url), "utf8");
    expect(source).toContain('result.beginsHold === "local"');
    expect(source).toContain("clearLocalRefreshHold(profile.id)");
    expect(HAND_OFF_CLEARED_PARAM).toBe("hand_off_cleared_at");
  });
});
