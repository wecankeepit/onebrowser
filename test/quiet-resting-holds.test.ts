/**
 * Card QM1 on ON1 (24 December 2026, contract multi-node §11.6e): the notice that a profile rests, held back by quiet, goes with the hold like a wall's. Two machines with their own stores
 * and holds over one fake hold store; the notifier of each is a list (nothing is sent anywhere).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { setGoogleSearchProfile, loadEngines } from "../src/engines/index.ts";
import { decodeHold, HOLD_MS } from "../src/holds/document.ts";
import { Holds, READ_EVERY_MS } from "../src/holds/manager.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import type { Notification } from "../src/notify/index.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
pino({ level: "silent" });
const BASE = new Date(2026, 11, 24, 15, 0, 0).getTime();
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));
const MIN = 60_000;
const WALL = "https://www.google.com/sorry/index";
const IDENTITIES = ["gsearch", "anon"];

function makeNode(name: string, fs: FakeFirestore, peers: string[]) {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7712, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false });
  doc.defaults.google_search_profile = "gsearch";
  doc.holds = { enabled: true, identities: IDENTITIES, peers };
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const sent: Notification[] = [];
  const line = { error: null as Error | null };
  registry.setNotifier({
    name: "ntfy",
    async send(n) {
      if (line.error) throw line.error;
      sent.push(n);
    },
  });
  const state = new RegistryHoldState({ registry, busy: () => false });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => IDENTITIES,
    prefer: () => ({}),
    peers: () => peers,
    ready: () => true,
    record: () => undefined,
    log: () => undefined,
  });
  registry.setHolds(holds);
  const rest = async (profile: string) => {
    for (const site of ["a", "b", "c", "d"]) registry.recordInterstitial({ profile, kind: "rate_limit", url: `https://www.${site}.example/`, reason: "429", during: "session" });
    await flush();
    expect(registry.breaker(profile).status().state).toBe("open");
  };
  const wall = async (profile: string, url: string, kind: "captcha" | "login" = "captcha") => {
    const { id } = registry.raiseChallenge({ profile, kind, url, reason: "a check", during: "session" });
    await flush();
    return id;
  };
  const events = (type: string) => registry.store.queryEvents({ type, limit: 100 });
  return { name, registry, holds, state, store: registry.store, sent, line, wall, events, rest, flushNotices: () => registry.flushDeferredNotifications(Date.now()) };
}
type Node = ReturnType<typeof makeNode>;

let fs: FakeFirestore;
beforeAll(() => setGoogleSearchProfile("gsearch"));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
});
afterEach(() => {
  vi.useRealTimers();
  setGoogleSearchProfile("gsearch");
});

const both = () => ({ mini: makeNode("mini", fs, ["linuxbox"]), linuxbox: makeNode("linuxbox", fs, ["mini"]) });
const quietOn = (n: Node, minutes = 60) => n.store.setQuietUntil(new Date(BASE + minutes * MIN).toISOString(), new Date(BASE));
const docOf = (identity: string) => decodeHold(fs.docs.get(`users/owner/bridge/v1/holds/${identity}`)!.data as never)!;
const rows = (n: Node, identity = "gsearch") => n.store.openChallenges(identity);
const owing = (n: Node) => n.store.deferredNotifications().map((r) => r.challenge_id);

/** The mini holds both identities and meets a wall on gsearch in quiet hours; it writes its document. */
async function miniMeetsInQuiet() {
  const { mini, linuxbox } = both();
  quietOn(mini);
  await mini.holds.tick();
  const id = await mini.wall("gsearch", `${WALL}?continue=x`);
  at(1000);
  await mini.holds.tick();
  expect(owing(mini)).toEqual([id]);
  expect(mini.sent).toEqual([]);
  return { mini, linuxbox, id };
}
/** The mini is off from here; linuxbox reads its document, and after the hold has run out takes the identities over. */
async function linuxboxTakesOver(linuxbox: Node, from = 1000) {
  let t = from + READ_EVERY_MS + 2000;
  at(t);
  await linuxbox.holds.tick();
  t = from + HOLD_MS + 20_000;
  at(t);
  await linuxbox.holds.tick();
  expect(linuxbox.holds.held("gsearch")).toBe(true);
  return t;
}


const breakerOf = (identity = "gsearch") => docOf(identity).breaker;
const resting = (n: Node) => n.store.quietResting().map((r) => r.profile);
/** The mini holds, and gsearch begins resting there in quiet hours; its document says so. The rest is long enough for every step here. */
async function miniRestsInQuiet() {
  const { mini, linuxbox } = both();
  for (const n of [mini, linuxbox]) for (const id of IDENTITIES) n.registry.breaker(id).update({ ...n.registry.breaker(id).config, cooldown_minutes: 600 });
  quietOn(mini);
  quietOn(linuxbox);
  await mini.holds.tick();
  await mini.rest("gsearch");
  // The walls behind the rest have notices of their own; only the rest's is looked at here.
  for (const n of [mini, linuxbox]) for (const row of n.store.openChallenges("gsearch")) n.store.resolveChallenge(row.id, "auto", new Date());
  at(1000);
  await mini.holds.tick();
  await mini.holds.writeNow("gsearch");
  return { mini, linuxbox };
}

describe("the notice that a profile rests goes with the hold", () => {
  it("the document says owedSince, then toldAt; a rest told at once has neither", async () => {
    const { mini } = await miniRestsInQuiet();
    expect(resting(mini)).toEqual(["gsearch"]);
    expect(breakerOf().owedSince).toBe(BASE);
    expect(breakerOf().toldAt).toBeUndefined();
    await mini.rest("anon");
    mini.store.setQuietUntil(null, new Date());
    at(2 * MIN);
    await mini.holds.tick();
    at(2 * MIN + 10_000);
    await mini.flushNotices();
    expect(mini.sent.filter((n) => n.title.includes("is resting"))).toHaveLength(1);
    for (const id of IDENTITIES) {
      expect(breakerOf(id).owedSince).toBeUndefined();
      expect(breakerOf(id).toldAt).toBe(BASE + 2 * MIN + 10_000);
    }
    expect(resting(mini)).toEqual([]);
  });

  it("told at once: neither field, and a taker says nothing", async () => {
    const { mini, linuxbox } = both();
    for (const n of [mini, linuxbox]) n.registry.breaker("gsearch").update({ ...n.registry.breaker("gsearch").config, cooldown_minutes: 600 });
    await mini.holds.tick();
    await mini.rest("gsearch");
    expect(mini.sent.filter((n) => n.title.includes("is resting"))).toHaveLength(1);
    await mini.holds.writeNow("gsearch");
    expect(breakerOf()).not.toHaveProperty("owedSince");
    expect(breakerOf()).not.toHaveProperty("toldAt");
    await linuxboxTakesOver(linuxbox);
    expect(resting(linuxbox)).toEqual([]);
  });

  it("the mini goes off: linuxbox owes it, with the time it was first owed, and sends it once; the mini back sends none", async () => {
    const { mini, linuxbox } = await miniRestsInQuiet();
    let t = await linuxboxTakesOver(linuxbox);
    expect(linuxbox.registry.breaker("gsearch").status().state).toBe("open");
    expect(linuxbox.store.quietResting()).toMatchObject([{ profile: "gsearch", at: new Date(BASE).toISOString(), tries: 0 }]);
    expect(linuxbox.events("notify.owed_taken")).toHaveLength(1);
    await linuxbox.holds.writeNow("gsearch");
    expect(breakerOf().owedSince).toBe(BASE);
    for (; t < 61 * MIN; t += 30_000) { at(t); await linuxbox.holds.tick(); }
    t += 10_000;
    at(t);
    // The mini is back and quiet has ended there first: the holder's document says owed, so it leaves it.
    await mini.holds.tick();
    await mini.flushNotices();
    expect(mini.sent).toEqual([]);
    expect(resting(mini)).toEqual(["gsearch"]);
    await linuxbox.flushNotices();
    expect(linuxbox.sent).toMatchObject([{ title: "onebrowser: gsearch is resting" }]);
    expect(breakerOf().toldAt).toBe(BASE + t);
    // It reads the document again at its own pace, and the row goes with the reading.
    for (let k = 0; k < 4; k++) { t += 20_000; at(t); await linuxbox.holds.tick(); await mini.holds.tick(); }
    expect(resting(mini)).toEqual([]);
    expect(mini.events("notify.told_elsewhere")).toHaveLength(1);
    await mini.flushNotices();
    await linuxbox.flushNotices();
    expect([mini.sent.length, linuxbox.sent.length]).toEqual([0, 1]);
  });

  it("sent on the mini, then the hold moves: linuxbox owes nothing and writes toldAt on", async () => {
    const { mini, linuxbox } = await miniRestsInQuiet();
    mini.store.setQuietUntil(null, new Date());
    at(10_000);
    await mini.flushNotices();
    expect(mini.sent).toHaveLength(1);
    await linuxboxTakesOver(linuxbox, 10_000);
    expect(resting(linuxbox)).toEqual([]);
    await linuxbox.holds.writeNow("gsearch");
    expect(breakerOf().toldAt).toBe(BASE + 10_000);
    linuxbox.store.setQuietUntil(null, new Date());
    await linuxbox.flushNotices();
    expect(linuxbox.sent).toEqual([]);
  });

  it("the send lands and the document isn't read before the flush: the duty itself reads toldAt", async () => {
    const { mini, linuxbox } = await miniRestsInQuiet();
    await linuxbox.holds.tick(); // It has read who holds.
    const until = Date.parse(mini.registry.breaker("gsearch").state().openUntil!);
    linuxbox.registry.breaker("gsearch").adopt({ openUntil: new Date(until).toISOString(), interstitials: [] });
    linuxbox.store.oweResting("gsearch", 0, null, new Date(BASE));
    linuxbox.store.setQuietUntil(null, new Date());
    const say = (breaker: Record<string, unknown> | null) => {
      (linuxbox.holds as { livingHolderDocument: unknown }).livingHolderDocument = () => (breaker ? { breaker: { interstitials: [], trippedAt: null, openUntil: until, ...breaker } } : null);
    };
    say({ owedSince: BASE });
    await linuxbox.flushNotices();
    expect([linuxbox.sent.length, resting(linuxbox).length]).toEqual([0, 1]);
    say({ toldAt: BASE });
    await linuxbox.flushNotices();
    expect([linuxbox.sent.length, resting(linuxbox).length]).toEqual([0, 0]);
    // An older build's document (neither field), a rest that ends at another moment, and no living holder: it is this machine's to send.
    for (const breaker of [{}, { openUntil: until + 1, toldAt: BASE }, null]) {
      linuxbox.sent.length = 0;
      linuxbox.store.oweResting("gsearch", 0, null, new Date(BASE));
      say(breaker);
      await linuxbox.flushNotices();
      expect(linuxbox.sent).toHaveLength(1);
    }
  });

  it("a failed send of the taker keeps its count when the document is read again", async () => {
    const { linuxbox } = await miniRestsInQuiet();
    const t = await linuxboxTakesOver(linuxbox);
    linuxbox.store.setQuietUntil(null, new Date());
    linuxbox.line.error = new Error("down");
    await linuxbox.flushNotices();
    expect(linuxbox.store.quietResting()).toMatchObject([{ tries: 1 }]);
    at(t + 30_000);
    linuxbox.state.seed("gsearch", { ...docOf("gsearch"), breaker: { ...docOf("gsearch").breaker, owedSince: BASE } });
    expect(linuxbox.store.quietResting()).toMatchObject([{ tries: 1 }]);
  });

  it("a rest that is over by then, a time from the future, and a rest of this machine's own that ends later: nothing is taken in", async () => {
    const { mini, linuxbox } = await miniRestsInQuiet();
    const doc = docOf("gsearch");
    const seed = (breaker: Record<string, unknown>) => linuxbox.state.seed("gsearch", { ...doc, breaker: { ...doc.breaker, ...breaker } } as never);
    seed({ openUntil: Date.now() - 1 });
    expect(resting(linuxbox)).toEqual([]);
    seed({ owedSince: Date.now() + HOLD_MS * 10 });
    expect(resting(linuxbox)).toEqual([]);
    linuxbox.registry.breaker("gsearch").adopt({ openUntil: new Date(doc.breaker.openUntil! + MIN).toISOString(), interstitials: [] });
    seed({});
    expect(resting(linuxbox)).toEqual([]);
    expect(resting(mini)).toEqual(["gsearch"]);
  });

  it("a machine that only stands by takes no notice on; one that has told it takes none back from an older document", async () => {
    const { linuxbox } = await miniRestsInQuiet();
    const doc = docOf("gsearch");
    linuxbox.registry.breaker("gsearch").adopt({ openUntil: new Date(doc.breaker.openUntil!).toISOString(), interstitials: [] });
    linuxbox.state.reconcile("gsearch", doc);
    expect(resting(linuxbox)).toEqual([]);
    linuxbox.state.reconcile("gsearch", { ...doc, breaker: { ...doc.breaker, toldAt: BASE } });
    linuxbox.state.seed("gsearch", doc);
    expect(resting(linuxbox)).toEqual([]);
  });

  it("a machine just started waits until it has read who holds; a rest that has run out sends nothing", async () => {
    const { mini, linuxbox } = await miniRestsInQuiet();
    const until = docOf("gsearch").breaker.openUntil!;
    linuxbox.registry.breaker("gsearch").adopt({ openUntil: new Date(until).toISOString(), interstitials: [] });
    linuxbox.store.oweResting("gsearch");
    linuxbox.store.setQuietUntil(null, new Date());
    await linuxbox.flushNotices();
    expect([linuxbox.sent.length, resting(linuxbox).length]).toEqual([0, 1]);
    mini.store.setQuietUntil(null, new Date());
    vi.setSystemTime(until + 1000);
    expect(mini.registry.breaker("gsearch").state().openUntil).not.toBeNull(); // Nothing has closed it yet.
    await mini.flushNotices();
    expect([mini.sent.length, resting(mini).length]).toEqual([0, 0]);
  });

  it("two notices owed, the first goes and the second fails: the first one's toldAt is in the document, and no resting notice goes out on a line that is down", async () => {
    const { mini } = both();
    for (const id of IDENTITIES) mini.registry.breaker(id).update({ ...mini.registry.breaker(id).config, cooldown_minutes: 600 });
    await mini.holds.tick();
    // Two walls of two profiles whose own sends failed, and a profile that began resting in quiet.
    mini.line.error = new Error("down");
    await mini.wall("gsearch", WALL);
    await mini.wall("anon", "https://example.org/x");
    mini.store.oweResting("anon", 0, null, new Date());
    await mini.rest("anon");
    expect(owing(mini).length).toBeGreaterThanOrEqual(2);
    const titles = mini.sent.length;
    // The line takes one notice and is down again.
    mini.registry.setNotifier({ name: "ntfy", async send(n) { if (mini.sent.length > titles) throw new Error("down"); mini.sent.push(n); } });
    at(3 * 60 * MIN);
    await mini.holds.tick();
    at(3 * 60 * MIN + 10_000);
    const went = await mini.flushNotices();
    expect(went).toHaveLength(1);
    expect(mini.sent).toHaveLength(titles + 1);
    const first = mini.store.challenge(went[0]!)!;
    expect(Object.values(docOf(first.profile).pauses).some((pause) => pause.toldAt === BASE + 3 * 60 * MIN + 10_000)).toBe(true);
    expect(mini.sent.some((n) => n.title.includes("is resting"))).toBe(false);
    expect(resting(mini)).toEqual(["anon"]);
  });
});
