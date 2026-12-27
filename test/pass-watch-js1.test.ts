/**
 * Card JS1 (24 December 2026): a library pass whose renewal cannot start on the machine that holds it is said in time: one event, a line on the card, one notice when
 * less than twelve hours of the pass are left. Two nodes and the fake Firestore of card R1; the phone, the owner's Chrome and the driver are stand-ins, no run starts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { decodeHold, HOLD_MS } from "../src/holds/document.ts";
import { PassWatch, type PassWatchDeps } from "../src/recipes/pass-watch.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const HOUR = 3_600_000;
const EFFORT = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-sonnet-5-5" }]));
const BASE = Date.parse("2026-12-27T08:00:00.000Z");
/** The pass ends 22:50Z, 5:50 PM in Baltimore: 14 h 50 min after the start. */
const ENDS = Date.parse("2026-12-27T22:50:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const secrets = { library_card: "env:JS1_CARD", library_password: "env:JS1_PASSWORD", wsj_email: "env:JS1_EMAIL", wsj_password: "env:JS1_WSJ" };
const BCPL = { id: "bcpl", class: "subs", cdp_port: 7711, domains: ["bcpl.info", "wsj.com"], refresh: { recipe: "bcpl-wsj", margin: "6h", params: {} }, secrets };
const PGCMLS = { id: "pgcmls", class: "subs", cdp_port: 7712, domains: ["pgcmls.info", "nytimes.com"], refresh: { recipe: "pgcmls-nytimes", margin: "2h" }, secrets: { username: "env:JS1_USER", password: "env:JS1_PASSWORD" } };

let fs: FakeFirestore;
let clock = BASE;
const at = (ms: number) => vi.setSystemTime((clock = ms));

interface Node { registry: Registry; store: Store; holds: Holds; watch: PassWatch; sent: Array<{ title: string; body: string }>; chrome: { open: boolean }; driver: { state: ReturnType<PassWatchDeps["driverState"]> }; phone: { down: boolean } }

function makeNode(name: string, profile: Record<string, any> = BCPL, more: Record<string, unknown> = {}, prefer: Record<string, string> = {}): Node {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles = [doc.profiles[0], profile];
  doc.browse = { devices: ["0b5e0000-0000-4000-8000-00000000b001"], effort: EFFORT };
  doc.holds = { enabled: true, identities: ["anon", profile["id"]], prefer: { [profile["id"]]: "mini" }, peers: ["mini", "linuxbox"] };
  Object.assign(doc, more);
  const config = parseConfig(yaml(doc));
  const store = new Store(":memory:");
  const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Node["sent"] = [];
  const phone = { down: false };
  registry.setNotifier({ name: "ntfy", send: async (n: { title: string; body: string }) => { if (phone.down) throw new Error("no line"); sent.push(n); } } as never);
  const holds = new Holds({ node: name, store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })), state: new RegistryHoldState({ registry }), identities: () => config.holds.identities, prefer: () => prefer, peers: () => config.holds.peers, record: () => {} });
  registry.setHolds(holds);
  const chrome = { open: true };
  const driver: Node["driver"] = { state: { ok: true } };
  const watch = new PassWatch({ registry, chromeRunning: async () => chrome.open, driverState: () => driver.state });
  return { registry, store, holds, watch, sent, chrome, driver, phone };
}

/** The last good run was made `BASE - 6 h`; the next is due `next`. */
const pass = (node: Node, id = "bcpl", next = BASE + 2 * HOUR, ends = ENDS) =>
  node.store.setKeepalive({ profile: id, mode: "recipe", last_at: iso(BASE - 6 * HOUR), last_result: "ok", next_at: iso(next), expires_at: iso(ends) });

async function holding(profile?: Record<string, any>, more?: Record<string, unknown>): Promise<Node> {
  const node = makeNode("mini", profile, more);
  pass(node, profile?.["id"] ?? "bcpl");
  await node.holds.tick();
  return node;
}
async function later(node: Node, ms: number): Promise<void> {
  // Kept held on the way.
  for (let t = clock + HOLD_MS / 3; t < ms; t += HOLD_MS / 3) {
    at(t);
    await node.holds.tick();
  }
  at(ms);
  await node.holds.tick();
  await node.watch.tick();
}
const passedOver = (node: Node, id = "bcpl") => node.store.queryEvents({ profile: id, type: "refresh.passed_over", limit: 20 }).map((e) => e.msg);
const line = (node: Node, id = "bcpl") => node.registry.status().profiles.find((p) => p.id === id)?.renewal_waits;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(BASE);
  fs = new FakeFirestore();
});
afterEach(() => vi.useRealTimers());

it("a renewal with nothing in its way is said nowhere, not even in its last hours", async () => {
  const node = await holding();
  pass(node, "bcpl", ENDS + 60_000);
  for (const ms of [BASE + HOUR, ENDS - HOUR, ENDS + 30_000]) {
    await later(node, ms);
    expect([passedOver(node), node.sent, line(node)]).toEqual([[], [], undefined]);
  }
});

it("a renewal a little late, behind other overdue runs, is not said yet", async () => {
  const node = await holding();
  pass(node, "bcpl", ENDS - 2 * HOUR);
  await later(node, ENDS - 1.5 * HOUR);
  expect([passedOver(node), node.sent, line(node)]).toEqual([[], [], undefined]);
});

it("the end of the pass is the last good run's where a failed run's own row has none", async () => {
  const node = await holding();
  node.store.setKeepalive({ ...node.store.keepalive("bcpl"), last_at: iso(BASE), last_result: "error" as never, next_at: iso(ENDS + HOUR), expires_at: null });
  await later(node, ENDS - HOUR);
  expect(node.sent).toHaveLength(1);
});

describe("the Journal never renewed on this machine (card V7), as linuxbox stood", () => {
  /** linuxbox holds it, the mini gone; the mini's document told the pass's times. */
  async function linuxbox(profile: Record<string, any> = BCPL): Promise<Node> {
    const mini = makeNode("mini", profile);
    pass(mini, profile["id"]);
    await mini.holds.tick();
    const node = makeNode("linuxbox", profile);
    await node.holds.tick();
    at(BASE + HOLD_MS + 120_000);
    await node.holds.tick();
    at(BASE + 2 * HOLD_MS + 300_000);
    await node.holds.tick();
    expect(node.holds.usable(profile["id"])).toBe(true);
    return node;
  }

  it("the card says it at once, the event when it is due, the phone with less than twelve hours left, each once", async () => {
    const node = await linuxbox();
    await node.watch.tick();
    expect(line(node)).toEqual({ why: "it has never worked on this machine, so it waits for you to start it once", ends_at: iso(ENDS) });
    expect([passedOver(node), node.sent]).toEqual([[], []]);
    await later(node, BASE + 2 * HOUR + 60_000);
    expect(passedOver(node)).toEqual([`bcpl-wsj does not start here: it has never worked on this machine, so it waits for you to start it once; the pass ends ${iso(ENDS)}`]);
    expect(node.sent).toEqual([]);
    await later(node, ENDS - 12 * HOUR + 60_000);
    await later(node, ENDS - 6 * HOUR);
    await later(node, ENDS + HOUR);
    expect(node.sent).toEqual([
      expect.objectContaining({
        title: "onebrowser: a renewal needs a hand",
        body: "The Wall Street Journal through the library can't start on linuxbox: it has never worked on this machine, so it waits for you to start it once. The access ends December 27 at 5:50 PM. Press Refresh now on its card on the dashboard. Chrome must be open on that machine.",
      }),
    ]);
    // Past the end it is another sentence, once more; the schedule is as it was.
    expect(passedOver(node)).toHaveLength(2);
    expect(node.store.queryEvents({ type: "refresh.completed", limit: 5 })).toEqual([]);
  });

  it("the Times' pass where this machine's config says renews_here: false asks for no press: it says it can't be renewed here and is renewed when the other machine is back; the card says the same", async () => {
    const node = await linuxbox({ ...PGCMLS, refresh: { ...PGCMLS.refresh, renews_here: false } });
    await node.watch.tick();
    expect(line(node, "pgcmls")?.why).toBe("this pass can't be renewed on this machine");
    await later(node, ENDS - HOUR);
    expect(node.sent.map((n) => n.body)).toEqual([
      expect.stringMatching(/^The New York Times through the library can't start on linuxbox: this pass can't be renewed on this machine\. .* It is renewed when the other machine is back\.$/),
    ]);
    expect(node.sent[0]!.body).not.toMatch(/Press|Refresh now|never worked/);
  });

  it.each([undefined, true])("the Times' pass with renews_here %s is asked for as before, with the press and no Chrome sentence", async (renews) => {
    {
      const node = await linuxbox(renews === undefined ? PGCMLS : { ...PGCMLS, refresh: { ...PGCMLS.refresh, renews_here: true } });
      await later(node, ENDS - HOUR);
      expect(node.sent.map((n) => n.body), `renews_here ${renews}`).toEqual([expect.stringMatching(/it has never worked on this machine, so it waits for you to start it once\. .* Press Refresh now on its card on the dashboard\.$/)]);
    }
  });
});

it("a machine that does not hold the pass says nothing", async () => {
  await holding();
  const linuxbox = makeNode("linuxbox");
  await linuxbox.holds.tick();
  pass(linuxbox);
  at(ENDS - HOUR);
  const mini = makeNode("mini");
  await mini.holds.tick();
  at(ENDS - HOUR + READ_EVERY_MS);
  await linuxbox.holds.tick();
  await linuxbox.watch.tick();
  expect([passedOver(linuxbox), linuxbox.sent, line(linuxbox)]).toEqual([[], [], undefined]);
});

describe("what stands in the way", () => {
  const REASONS: Array<[string, (node: Node) => void, RegExp, Record<string, unknown>?]> = [
    ["the owner's Chrome is closed", (n) => { n.chrome.open = false; }, /your Chrome is not open there.*Open Chrome on that machine/],
    ["Claude is signed out", (n) => { n.driver.state = { ok: false, why: "signed_out" }; }, /Claude in your Chrome is signed out/],
    ["no allowance", (n) => { n.driver.state = { ok: false, why: "allowance", until: "2026-12-28T00:00:00.000Z" }; }, /Claude's allowance is used up until December 27 at 7:00 PM/],
    ["no Chrome is named", () => {}, /no Chrome of yours is set up for it/, { browse: { devices: [], effort: EFFORT } }],
    ["the pass went elsewhere", (n) => n.store.setRefreshHold("bcpl", { held_since: iso(BASE) }), /held until you say what to do/],
    ["the owner stopped the profile", (n) => n.store.markOperatorStop("bcpl"), /you stopped its profile/],
    ["the last try failed", (n) => n.store.setKeepalive({ ...n.store.keepalive("bcpl"), last_at: iso(BASE), last_result: "error" as never, next_at: iso(ENDS + HOUR) }), /its last try did not go through/],
    ["due and not started", (n) => pass(n, "bcpl", ENDS - 2 * HOUR - 60_000), /it was due December 27 at 3:49 PM and has not started/],
  ];
  it.each(REASONS)("%s", async (_name, make, words, more) => {
    const node = await holding(BCPL, more);
    make(node);
    await later(node, ENDS - HOUR);
    await later(node, ENDS - HOUR + 600_000);
    expect(node.sent.map((n) => n.body)).toEqual([expect.stringMatching(words)]);
    expect(passedOver(node)).toHaveLength(1);
    expect(line(node)?.ends_at).toBe(iso(ENDS));
  });

  /** The next run is a check of the pass, two hours before its end; the renewal is made after the end. */
  const spent = async (until: number | null, next = ENDS - 2 * HOUR): Promise<Node> => {
    const node = await holding();
    pass(node, "bcpl", next);
    node.driver.state = { ok: false, why: "allowance", ...(until === null ? {} : { until: iso(until) }) };
    return node;
  };

  it("an allowance that is back before the renewal is made is not one, and a real one two hours later still has its notice (JS1b)", async () => {
    // Back after the check is due, before the pass ends.
    const node = await spent(ENDS - HOUR);
    await later(node, ENDS - 9 * HOUR);
    expect([passedOver(node), node.sent, line(node)]).toEqual([[], [], undefined]);
    node.driver.state = { ok: true };
    node.chrome.open = false;
    await later(node, ENDS - 7 * HOUR);
    expect(node.sent.map((n) => n.body)).toEqual([expect.stringMatching(/your Chrome is not open there/)]);
  });

  it("nor does it hide a closed Chrome while it lasts", async () => {
    const node = await spent(ENDS - HOUR);
    node.chrome.open = false;
    await later(node, ENDS - 9 * HOUR);
    expect(line(node)?.why).toBe("your Chrome is not open there");
    expect(node.sent).toHaveLength(1);
  });

  it.each([
    ["back after the pass has ended", ENDS + 60_000, ENDS - 2 * HOUR, true],
    ["back at an unknown time", null, ENDS - 2 * HOUR, true],
    ["back just as the pass ends", ENDS, ENDS - 2 * HOUR, false],
    ["back after the end, before the run that renews", ENDS + 60_000, ENDS + 120_000, false],
    ["back after the run that renews", ENDS + 180_000, ENDS + 120_000, true],
  ])("an allowance %s", async (_name, until, next, said) => {
    const node = await spent(until, next);
    await later(node, ENDS - 9 * HOUR);
    expect([node.sent.length, line(node) !== undefined]).toEqual([said ? 1 : 0, said]);
  });

  it("an allowance used up when the renewal is overdue is one until it is back", async () => {
    const node = await spent(ENDS + 3 * HOUR, ENDS + 60_000);
    await later(node, ENDS + 0.5 * HOUR);
    expect(node.sent).toHaveLength(1);
    await later(node, ENDS + 3 * HOUR + 60_000);
    expect(line(node)?.why ?? "").not.toMatch(/allowance/);
  });

  it("the Times' pass needs no Chrome of the owner's", async () => {
    const node = await holding(PGCMLS);
    pass(node, "pgcmls", ENDS);
    node.chrome.open = false;
    node.driver.state = { ok: false, why: "signed_out" };
    await later(node, ENDS - HOUR);
    expect(node.sent).toEqual([]);
  });

  it("gone again, the card's line goes too, and the same pass is not told twice", async () => {
    const node = await holding();
    pass(node, "bcpl", ENDS + 60_000);
    node.chrome.open = false;
    await later(node, ENDS - 5 * HOUR);
    node.chrome.open = true;
    await later(node, ENDS - 4 * HOUR);
    expect(line(node)).toBeUndefined();
    node.chrome.open = false;
    await later(node, ENDS - 3 * HOUR);
    expect(node.sent).toHaveLength(1);
    // The next pass is another.
    node.store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: iso(clock), last_result: "ok", next_at: iso(clock + 6 * HOUR), expires_at: iso(clock + 72 * HOUR) });
    await node.watch.tick();
    expect(node.sent).toHaveLength(1);
    await later(node, clock + 61 * HOUR);
    expect(node.sent).toHaveLength(2);
  }, 30_000);

  it("a wall with a card of its own, or a run that told the owner itself, brings no second notice", async () => {
    const walled = await holding();
    walled.registry.raiseChallenge({ profile: "bcpl", kind: "login", url: "https://www.wsj.com/login", reason: "signed out", during: "refresh" });
    await new Promise((resolve) => setImmediate(resolve));
    walled.sent.length = 0;
    // Its notice is older than the last failed try, so only the open card explains it.
    walled.store.setKeepalive({ ...walled.store.keepalive("bcpl"), last_at: iso(BASE + HOUR), last_result: "login_required", next_at: null });
    await later(walled, ENDS - HOUR);
    expect(walled.sent).toEqual([]);

    fs = new FakeFirestore();
    at(BASE);
    const told = await holding();
    told.store.setKeepalive({ ...told.store.keepalive("bcpl"), last_at: iso(BASE), last_result: "error" as never, next_at: iso(ENDS + HOUR) });
    await told.registry.notify("bcpl", { title: "the run's own", body: "", url: "" });
    await later(told, ENDS - HOUR);
    expect(told.sent.map((n) => n.title)).toEqual(["the run's own"]);
    expect(line(told)?.why).toBe("its last try did not go through");
  });
});

describe("the notice", () => {
  it("waits for quiet to end, and is sent then", async () => {
    const node = await holding();
    node.chrome.open = false;
    at(ENDS - 5 * HOUR - 60_000);
    node.registry.setQuiet(60);
    await later(node, ENDS - 5 * HOUR);
    expect(node.sent).toEqual([]);
    await later(node, ENDS - 3 * HOUR);
    expect(node.sent).toHaveLength(1);
  });

  it("that could not be sent is tried again an hour later, and says so once", async () => {
    const node = await holding();
    node.chrome.open = false;
    node.phone.down = true;
    await later(node, ENDS - 5 * HOUR);
    await later(node, ENDS - 5 * HOUR + 600_000);
    await later(node, ENDS - 3.9 * HOUR);
    expect(node.store.queryEvents({ type: "notify.failed", limit: 10 })).toHaveLength(1);
    node.phone.down = false;
    await later(node, ENDS - 3.8 * HOUR);
    expect(node.sent).toEqual([]);
    await later(node, ENDS - 2.8 * HOUR);
    expect(node.sent).toHaveLength(1);
  });

  it("goes with the hold: the next holder does not send it again for this pass, and does for the next", async () => {
    const mini = await holding();
    mini.chrome.open = false;
    await later(mini, ENDS - 5 * HOUR);
    await mini.holds.tick();
    expect(mini.sent).toHaveLength(1);
    const document = decodeHold(fs.docs.get("users/owner/bridge/v1/holds/bcpl")!.data as never);
    expect(document?.refresh).toMatchObject({ expiresAt: ENDS, toldAt: ENDS - 5 * HOUR });

    const linuxbox = makeNode("linuxbox");
    await linuxbox.holds.tick();
    at(clock + HOLD_MS + 120_000);
    await linuxbox.holds.tick();
    await later(linuxbox, ENDS - 3 * HOUR);
    expect(linuxbox.holds.usable("bcpl")).toBe(true);
    expect(line(linuxbox)?.why).toMatch(/^it has never worked on this machine/);
    expect(linuxbox.sent).toEqual([]);
  });
});

describe("the second reader's findings (card RV4)", () => {
  const failed = (node: Node, lastAt: number, next: number | null, ends: number | null = ENDS) =>
    node.store.setKeepalive({ ...node.store.keepalive("bcpl"), last_at: iso(lastAt), last_result: "error" as never, next_at: next === null ? null : iso(next), expires_at: ends === null ? null : iso(ends) });

  it("a failed try is said when the try after it was due before the end and has not come for an hour", async () => {
    const node = await holding();
    failed(node, ENDS - 8 * HOUR, ENDS - 4 * HOUR);
    await later(node, ENDS - 3.5 * HOUR);
    expect(node.sent).toEqual([]);
    await later(node, ENDS - 2.9 * HOUR);
    expect(node.sent.map((n) => n.body)).toEqual([expect.stringMatching(/its last try did not go through/)]);
  });

  it("a failed try with no next one is said, and so is a renewal that failed after the end", async () => {
    const node = await holding();
    failed(node, ENDS - 8 * HOUR, null);
    await later(node, ENDS - 7 * HOUR);
    expect(node.sent).toHaveLength(1);
    fs = new FakeFirestore();
    at(BASE);
    const after = await holding();
    failed(after, ENDS + 60_000, ENDS + 6 * HOUR);
    await later(after, ENDS + 120_000);
    expect(after.sent.map((n) => n.body)).toEqual([expect.stringMatching(/its last try did not go through. The access ended/)]);
  });

  it("after a restart an overdue renewal has an hour, and is said after it", async () => {
    const node = makeNode("mini");
    pass(node, "bcpl", BASE - 3 * HOUR, BASE + 8 * HOUR);
    await node.holds.tick();
    await later(node, BASE + 50 * 60_000);
    expect(node.sent).toEqual([]);
    await later(node, BASE + 70 * 60_000);
    expect(node.sent.map((n) => n.body)).toEqual([expect.stringMatching(/has not started/)]);
  });

  it("a pass with no known end is said once, after an hour, and says that the end is not known", async () => {
    const node = makeNode("mini");
    node.chrome.open = false;
    await node.holds.tick();
    await later(node, BASE + 10 * 60_000);
    await later(node, BASE + 60 * 60_000);
    expect([node.sent, line(node)?.ends_at]).toEqual([[], null]);
    // Gone for a moment, the hour begins again.
    node.chrome.open = true;
    await node.watch.tick();
    node.chrome.open = false;
    await later(node, BASE + 65 * 60_000);
    await later(node, BASE + 100 * 60_000);
    expect(node.sent).toEqual([]);
    await later(node, BASE + 126 * 60_000);
    await later(node, BASE + 48 * HOUR);
    expect(node.sent.map((n) => n.body)).toEqual([
      "The Wall Street Journal through the library can't start on mini: your Chrome is not open there. When the access ends is not known there. Open Chrome on that machine and leave it open.",
    ]);
  });

  it("a profile switched off says nothing whatever stands in the way; switched on, the same is said", async () => {
    for (const [enabled, told] of [[false, 0], [true, 1]] as const) {
      fs = new FakeFirestore();
      at(BASE);
      const node = await holding({ ...BCPL, enabled });
      node.chrome.open = false;
      await later(node, ENDS - 2 * HOUR);
      expect([enabled, node.sent.length, line(node) !== undefined]).toEqual([enabled, told, told === 1]);
    }
  });

  it("nothing known of the pass: an allowance that says when it is back is no obstacle", async () => {
    const node = makeNode("mini");
    node.driver.state = { ok: false, why: "allowance", until: iso(BASE + 5 * HOUR) };
    await node.holds.tick();
    await later(node, BASE + 3 * HOUR);
    expect([node.sent, line(node)]).toEqual([[], undefined]);
  });
});
