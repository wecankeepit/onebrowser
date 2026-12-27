/**
 * Card TS1 (contract proposals/multi-node.md §14.11, 25 December 2026): a sealed sample of the owner's saved titles goes with `job-front-page`'s state. Made-up titles, made-up
 * nodes with real libsodium key pairs, a fake of bloomwinnow's jobs document; no Drive, no model, no real site. The words checked for in events and errors are made-up titles.
 */
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import sodium from "libsodium-wrappers";
import { describe, expect, it } from "vitest";
import { frontPageSchema, type FrontPageConfig } from "../src/config/schema.ts";
import type { PageEntry } from "../src/front-page/pages.ts";
import type { TasteTitles } from "../src/front-page/one-page.ts";
import { cleanTitles, SAMPLE_MAX, SAMPLE_MAX_AGE_MS, TasteSampler, tasteKeyOf, tasteWithSample, type TasteKey } from "../src/front-page/taste-sample.ts";
import { pageAdapter } from "../src/holds/job-adapters.ts";
import { PAGE_UNREAD_MS } from "../src/holds/jobs.ts";
import { checkState, JobStates } from "../src/holds/job-state.ts";
import { BOX_MAX_CHARS } from "../src/node-keys/box.ts";
import { makePair, type MadePair } from "../src/node-keys/pair.ts";
import { Store } from "../src/store/index.ts";
import type { HoldsFirestore } from "../src/holds/store.ts";
import type { FirestoreDocument } from "../src/seats/bridge/firestore.ts";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const HOUR = 3_600_000;
const MIN = 60_000;

/** A made-up saved title: "<site>-<words>.pdf", unlike any real one. */
const title = (i: number) => `ghostsite${i % 7}-quiet harbour ledger number ${i} (made up).pdf`;
const TITLES = Array.from({ length: 450 }, (_, i) => title(i));

interface Machine {
  name: string;
  pair: MadePair;
}
async function machines(...names: string[]): Promise<Record<string, Machine>> {
  const out: Record<string, Machine> = {};
  for (const name of names) out[name] = { name, pair: await makePair() };
  return out;
}

/** One node's sampler: its own pair, pinned halves for the nodes it has confirmed (the owner compared the codes), on a shared clock. */
function node(me: Machine, confirmed: Machine[], over: { on?: boolean; holds?: boolean; clock?: { now: number }; private?: string | null } = {}) {
  const events: { level: string; type: string; msg: string }[] = [];
  const clock = over.clock ?? { now: NOW };
  const state = { on: over.on ?? true, holds: over.holds ?? true, privateAsked: 0 };
  const sampler = new TasteSampler({
    on: () => state.on,
    node: () => me.name,
    keys: {
      half: () => ({ kid: me.pair.kid, publicKey: me.pair.publicKey }),
      privateHalf: async () => {
        state.privateAsked += 1;
        return over.private === undefined ? me.pair.privateKey : over.private;
      },
      pinned: (n) => {
        const m = confirmed.find((c) => c.name === n);
        return m ? { kid: m.pair.kid, publicKey: m.pair.publicKey, at: NOW } : null;
      },
      confirmed: () => confirmed.map((c) => c.name),
    },
    holdsJob: () => state.holds,
    record: (e) => events.push(e),
    now: () => clock.now,
    pick: (n) => n - 1,
  });
  return { sampler, events, state, clock };
}

/** The key as the state would carry it, through JSON as a document does. */
const through = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const keyOf = (n: ReturnType<typeof node>): TasteKey => through(n.sampler.stateKey()!) as unknown as TasteKey;
const said = (events: { msg: string }[]) => events.map((e) => e.msg).join("\n");

describe("the taste sample's making and reading (card TS1)", () => {
  it("cleanTitles: strings only, no line break, cut at 200 characters, none empty", () => {
    const got = cleanTitles(["a\nb\r\nc", "x".repeat(250), "", "   ", 5, null, "ok"]);
    expect(got).toEqual(["a b c", "x".repeat(200), "ok"]);
    expect(cleanTitles(["😀".repeat(150)])[0]!.length).toBeLessThanOrEqual(200);
  });

  it("T1: the mini seals at most 300 titles for the one node the owner confirmed with it, and linuxbox, which has taken the job, reads exactly them", async () => {
    const { mini, linuxbox, macbook } = await machines("mini", "linuxbox", "macbook");
    const m = node(mini!, [linuxbox!]);
    await m.sampler.maybeMake(TITLES);
    const key = keyOf(m);
    expect(key).toMatchObject({ v: 1, from: "mini", at: NOW });
    expect(key.count).toBeLessThanOrEqual(SAMPLE_MAX);
    expect(key.count).toBeGreaterThan(0);
    // One box, for a confirmed node only: nothing for the macbook the owner has not confirmed.
    expect(Object.keys(key.to)).toEqual(["linuxbox"]);
    expect(Object.keys(key.to)).not.toContain(macbook!.name);
    expect(key.to["linuxbox"]!.kid).toBe(linuxbox!.pair.kid);
    expect(key.to["linuxbox"]!.box.length).toBeLessThanOrEqual(BOX_MAX_CHARS);
    // A title is never in the clear: not in the key as the document holds it.
    const doc = JSON.stringify(key);
    for (const t of TITLES) expect(doc.includes(t.slice(0, 20) + " ")).toBe(false);
    expect(doc).not.toContain("harbour");

    const l = node(linuxbox!, [mini!]);
    l.sampler.received(key);
    const got = await l.sampler.read();
    if (!("titles" in got)) throw new Error(`no sample: ${got.none}`);
    expect(got.from).toBe("mini");
    expect(got.ageHours).toBe(0);
    expect(got.titles).toHaveLength(key.count);
    expect(got.titles.every((t) => TITLES.includes(t))).toBe(true);
    expect(new Set(got.titles).size).toBe(got.titles.length);
  });

  it("T2: nothing is made for a node not confirmed, or when no node is; and a node that is not the holder makes nothing", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const none = node(mini!, []);
    await none.sampler.maybeMake(TITLES);
    expect(none.sampler.stateKey()).toBeNull();
    expect(none.events.at(-1)!.msg).toMatch(/no other node is confirmed/);
    const notHolder = node(mini!, [linuxbox!], { holds: false });
    await notHolder.sampler.maybeMake(TITLES);
    expect(notHolder.sampler.stateKey()).toBeNull();
    const noPair = node(mini!, [linuxbox!], { private: null });
    await noPair.sampler.maybeMake(TITLES);
    expect(noPair.sampler.stateKey()).toBeNull();
    // A node confirmed only with a name it cannot be (the key rule's name shape) gets no box.
    const odd = node(mini!, [{ name: "Not A Node", pair: linuxbox!.pair }]);
    await odd.sampler.maybeMake(TITLES);
    expect(odd.sampler.stateKey()).toBeNull();
  });

  it("T3: three nodes: one box each, each opened by its own node only; the box is cut until it fits, never split", async () => {
    const { mini, linuxbox, macbook } = await machines("mini", "linuxbox", "macbook");
    // Titles that do not compress: random letters, 200 long.
    const hard = Array.from({ length: 400 }, () => randomBytes(100).toString("hex"));
    const m = node(mini!, [linuxbox!, macbook!]);
    await m.sampler.maybeMake(hard);
    const key = keyOf(m);
    expect(Object.keys(key.to).sort()).toEqual(["linuxbox", "macbook"]);
    for (const b of Object.values(key.to)) expect(b.box.length).toBeLessThanOrEqual(BOX_MAX_CHARS);
    expect(key.count).toBeLessThan(300);
    expect(key.count).toBeGreaterThan(20);
    const l = node(linuxbox!, [mini!]);
    l.sampler.received(key);
    const a = await l.sampler.read();
    const w = node(macbook!, [mini!]);
    w.sampler.received(key);
    const b = await w.sampler.read();
    if (!("titles" in a) || !("titles" in b)) throw new Error("no sample");
    expect(a.titles).toHaveLength(key.count);
    expect(b.titles).toEqual(a.titles);
    // linuxbox's own private half does not open the macbook's box: swap them and nothing opens.
    const swapped: TasteKey = { ...key, to: { linuxbox: { ...key.to["macbook"]!, kid: key.to["linuxbox"]!.kid }, macbook: key.to["linuxbox"]! } };
    const x = node(linuxbox!, [mini!]);
    x.sampler.received(swapped);
    expect(await x.sampler.read()).toEqual({ none: "unopened" });
  });

  it("T4: the reading's rules: not before the job is taken (no private half is even asked for), not an unconfirmed sender, not a box that does not open, not 7 days old, not more than 10 minutes ahead", async () => {
    const { mini, linuxbox, macbook } = await machines("mini", "linuxbox", "macbook");
    const clock = { now: NOW };
    const m = node(mini!, [linuxbox!], { clock });
    await m.sampler.maybeMake(TITLES);
    const key = keyOf(m);

    const notTaken = node(linuxbox!, [mini!], { holds: false });
    notTaken.sampler.received(key);
    expect(await notTaken.sampler.read()).toEqual({ none: "not_taken" });
    expect(notTaken.state.privateAsked).toBe(0);

    const stranger = node(linuxbox!, [macbook!]);
    stranger.sampler.received(key);
    expect(await stranger.sampler.read()).toEqual({ none: "unconfirmed" });

    const mismatch = node(linuxbox!, [{ name: "mini", pair: macbook!.pair }]);
    mismatch.sampler.received(key);
    expect(await mismatch.sampler.read()).toEqual({ none: "unopened" });

    const damaged = through(key);
    damaged.to["linuxbox"]!.box = damaged.to["linuxbox"]!.box.slice(0, -8) + "AAAAAAAA";
    const bad = node(linuxbox!, [mini!]);
    bad.sampler.received(damaged);
    expect(await bad.sampler.read()).toEqual({ none: "unopened" });

    const other = node(linuxbox!, [mini!]);
    other.sampler.received({ ...key, to: { macbook: key.to["linuxbox"]! } });
    expect(await other.sampler.read()).toEqual({ none: "not_for_me" });
    const own = node(mini!, [linuxbox!]);
    own.sampler.received(key);
    expect(await own.sampler.read()).toEqual({ none: "own" });

    // Ages, by the reader's clock: at 7 days it is read, past it not; 9 minutes ahead is read, 11 not.
    const at = (ms: number) => {
      const r = node(linuxbox!, [mini!], { clock: { now: NOW + ms } });
      r.sampler.received(key);
      return r.sampler.read();
    };
    expect(await at(SAMPLE_MAX_AGE_MS)).toMatchObject({ from: "mini", ageHours: 168 });
    expect(await at(SAMPLE_MAX_AGE_MS + 1)).toEqual({ none: "stale" });
    expect(await at(-9 * MIN)).toMatchObject({ from: "mini", ageHours: 0 });
    expect(await at(-11 * MIN)).toEqual({ none: "ahead" });

    // The time inside the box is checked against the one outside it: a key with another `at` than the one sealed does not read.
    const rebadged = node(linuxbox!, [mini!]);
    rebadged.sampler.received({ ...key, at: key.at + 1000 });
    expect(await rebadged.sampler.read()).toEqual({ none: "unreadable" });
    const renamed = node(linuxbox!, [mini!]);
    renamed.sampler.received({ ...key, from: "macbook" });
    expect(await renamed.sampler.read()).toEqual({ none: "unconfirmed" });
  });

  it("T5: a box that opens and does not parse says only that: no title, no box, no key in any event or error", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    await sodium.ready;
    const planted = "plantedtitle-zebra-quartz";
    const sealRaw = (inside: unknown) => {
      const nonce = sodium.randombytes_buf(sodium.crypto_box_NONCEBYTES);
      const plain = sodium.pad(new Uint8Array(gzipSync(Buffer.from(typeof inside === "string" ? inside : JSON.stringify(inside)))), 512);
      const box = sodium.crypto_box_easy(plain, nonce, Buffer.from(linuxbox!.pair.publicKey, "base64"), Buffer.from(mini!.pair.privateKey, "base64url"));
      return { kid: linuxbox!.pair.kid, nonce: Buffer.from(nonce).toString("base64"), box: Buffer.from(box).toString("base64") };
    };
    const good = { v: 1, node: "linuxbox", from: "mini", kind: "taste", sealedAt: NOW };
    const cases: unknown[] = [
      { ...good, titles: planted },
      { ...good, titles: [planted, 5] },
      { ...good, titles: Array.from({ length: 301 }, () => planted) },
      { ...good, titles: [planted.repeat(20)] },
      { ...good, kind: "other", titles: [planted] },
      { ...good, from: "macbook", titles: [planted] },
      `{"titles": ["${planted}"`,
    ];
    for (const inside of cases) {
      const l = node(linuxbox!, [mini!]);
      l.sampler.received({ v: 1, from: "mini", at: NOW, count: 1, to: { linuxbox: sealRaw(inside) } });
      expect(await l.sampler.read(), JSON.stringify(inside).slice(0, 60)).toEqual({ none: "unreadable" });
      expect(said(l.events)).not.toContain(planted);
      expect(said(l.events)).not.toMatch(/titles"|zebra|quartz/);
    }
    // and the one made properly reads, so the cases above fail for their own reasons
    const ok = node(linuxbox!, [mini!]);
    ok.sampler.received({ v: 1, from: "mini", at: NOW, count: 1, to: { linuxbox: sealRaw({ ...good, titles: [planted] }) } });
    expect(await ok.sampler.read()).toMatchObject({ titles: [planted] });
    // what is said of a good one is counts, an age and a node's name
    expect(said(ok.events)).toMatch(/1 titles from mini, 0 h old/);
    expect(said(ok.events)).not.toContain(planted);
  });

  it("T6: events carry counts, ages and names only: no title, no box, no key", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const m = node(mini!, [linuxbox!]);
    await m.sampler.maybeMake(TITLES);
    const key = keyOf(m);
    const l = node(linuxbox!, [mini!]);
    l.sampler.received(key);
    await l.sampler.read();
    l.sampler.received("junk");
    const all = said(m.events) + said(l.events);
    expect(all).toMatch(/taste sample was made: \d+ titles, sealed for linuxbox/);
    expect(all).toMatch(/taste sample was read: \d+ titles from mini, 0 h old/);
    for (const t of TITLES) expect(all).not.toContain(t.slice(0, 30));
    expect(all).not.toContain(key.to["linuxbox"]!.box.slice(0, 40));
    expect(all).not.toContain(key.to["linuxbox"]!.nonce);
    expect(all).not.toContain("harbour");
  });

  it("T7: the switch: off (the default) makes no sample, reads none, carries no key, and takes one out of the state at the next write", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const m = node(mini!, [linuxbox!], { on: false });
    await m.sampler.maybeMake(TITLES);
    expect(m.sampler.stateKey()).toBeNull();
    const on = node(mini!, [linuxbox!]);
    await on.sampler.maybeMake(TITLES);
    const key = keyOf(on);
    const l = node(linuxbox!, [mini!]);
    l.sampler.received(key);
    expect(l.sampler.stateKey()).not.toBeNull();
    l.state.on = false;
    expect(l.sampler.stateKey()).toBeNull();
    expect(await l.sampler.read()).toEqual({ none: "off" });
    // turned off, then on again: the key it held before is not brought back by a state that carries none
    l.sampler.received(through(key));
    expect(l.sampler.stateKey()).toBeNull();
    l.state.on = true;
    expect(l.sampler.stateKey()).toBeNull();
    // the switch in the config is optional and a boolean
    expect(frontPageSchema.shape.taste_sample.safeParse(undefined).success).toBe(true);
    expect(frontPageSchema.shape.taste_sample.safeParse(true).success).toBe(true);
    expect(frontPageSchema.shape.taste_sample.safeParse("yes").success).toBe(false);
  });

  it("T8: tasteKeyOf takes only a key in the agreed form (so junk is neither read nor carried on)", () => {
    const ok = { v: 1, from: "mini", at: NOW, count: 2, to: { linuxbox: { kid: "k1", nonce: "AAAA", box: "BBBB" } } };
    expect(tasteKeyOf(ok)).toEqual(ok);
    for (const bad of [null, "x", 5, [], { ...ok, v: 2 }, { ...ok, from: "Mini!" }, { ...ok, at: "now" }, { ...ok, count: 301 }, { ...ok, count: -1 }, { ...ok, to: [] }, { ...ok, to: { "No Good": ok.to.linuxbox } }, { ...ok, to: { linuxbox: { kid: "k1", nonce: "A", box: 7 } } }, { ...ok, to: { linuxbox: { kid: "k1", nonce: "A", box: "x".repeat(BOX_MAX_CHARS + 1) } } }]) {
      expect(tasteKeyOf(bad), JSON.stringify(bad).slice(0, 50)).toBeNull();
    }
  });
});

/** The jobs document, as bloomwinnow's rule has it for this test: the writer holds `job-front-page`; a whole `state` map, at most 100 keys, no secret-named key. */
class FakeJobs {
  doc: { node: string; state: Record<string, unknown> } | null = null;
  /** Nodes whose reads fail. */
  down = new Set<string>();
  holder = "";
  writes: { node: string; state: Record<string, unknown> }[] = [];
  client(me: string): HoldsFirestore {
    const self = this;
    return {
      async get(path: string): Promise<FirestoreDocument | null> {
        if (self.down.has(me)) throw new Error("unreachable");
        return self.doc ? { path, data: { node: self.doc.node, state: structuredClone(self.doc.state), updatedAt: new Date(NOW).toISOString() }, updateTime: "v" } : null;
      },
      async commit(_path, data) {
        if (self.holder !== me || data["node"] !== me) throw new Error("rule");
        const state = through(data["state"] as Record<string, unknown>);
        if (checkState(state) !== null) throw new Error("rule");
        self.doc = { node: me, state };
        self.writes.push({ node: me, state });
        return { updateTime: "v" };
      },
    };
  }
}

const BLOCK = { hour: 5, timezone: "America/New_York", enabled: true, sources: [{ id: "alpha", label: "A", profile: "anon", url: "https://a.example.test/" }] } as unknown as FrontPageConfig;
const entry: PageEntry = { id: "front", path: "/frontpage", label: "Front page", block: BLOCK };

function jobNode(fs: FakeJobs, name: string, n: ReturnType<typeof node>, clock: { now: number }) {
  const store = new Store(":memory:");
  const a = pageAdapter({ entry: () => entry, parts: () => ({ runner: { noteScheduled: () => {} }, publisher: { publishedThrough: () => "2026-12-24" } }), store, now: () => new Date(clock.now), taste: n.sampler })!;
  const events: { level: string; type: string; msg: string }[] = [];
  const held = { value: true };
  const s = new JobStates({
    node: name,
    session: () => ({ store: fs.client(name), owner: "o" }),
    holds: () => ({ governs: () => true, usable: () => held.value, holdsDocument: () => held.value }),
    enabled: () => true,
    adapters: () => [a],
    record: (e) => events.push(e),
    now: () => clock.now,
  });
  return { a, s, events, held, store };
}

describe("the key in the job's state (card TS1)", () => {
  it("T9: the state carries `tasteBoxes` only where the switch is on, under a name the rule lets through, one key of a few KB (three nodes: tens of KB), and the page's other keys are as before", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const m = node(mini!, [linuxbox!]);
    const clock = { now: NOW };
    const store = new Store(":memory:");
    const a = pageAdapter({ entry: () => entry, parts: () => ({ runner: { noteScheduled: () => {} }, publisher: { publishedThrough: () => "2026-12-24" } }), store, now: () => new Date(clock.now), taste: m.sampler })!;
    const before = a.export();
    expect(before).not.toHaveProperty("tasteBoxes");
    await m.sampler.maybeMake(TITLES);
    const after = a.export();
    expect(after["tasteBoxes"]).toEqual(m.sampler.stateKey());
    expect(checkState(after)).toBeNull();
    const { tasteBoxes: _t, ...rest } = after;
    expect(rest).toEqual(before);
    m.state.on = false;
    expect(a.export()).toEqual(before);
    // only the front page's own job carries it
    const other = pageAdapter({ entry: () => ({ ...entry, id: "localnews" }), parts: () => null, store, taste: node(mini!, [linuxbox!]).sampler })!;
    expect(other.export()).not.toHaveProperty("tasteBoxes");
  });

  it("T10: linuxbox holds the job while the mini is off: its own state writes (in between, and at its hand-back) leave the key exactly as the mini left it, and the mini finds it again", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const clock = { now: NOW };
    const fs = new FakeJobs();
    const m = node(mini!, [linuxbox!], { clock });
    const l = node(linuxbox!, [mini!], { clock });
    const mJob = jobNode(fs, "mini", m, clock);
    const lJob = jobNode(fs, "linuxbox", l, clock);
    // The mini holds the job, makes the day's sample, and writes the state.
    fs.holder = "mini";
    await mJob.s.tick();
    await m.sampler.maybeMake(TITLES);
    clock.now += 61_000;
    await mJob.s.tick();
    const made = fs.writes.at(-1)!;
    expect(made.node).toBe("mini");
    const key = through(made.state["tasteBoxes"] as TasteKey);
    expect(key.from).toBe("mini");

    // The mini is off. linuxbox takes the job: it reads the state once, and then writes it, a few times, with other things changed in between.
    fs.holder = "linuxbox";
    await lJob.s.tick();
    expect(l.sampler.stateKey()).toEqual(key);
    for (let i = 0; i < 3; i++) {
      clock.now += 61_000;
      lJob.store.finishFrontPageRun(lJob.store.startFrontPageRun("alpha", "2026-12-25", new Date(clock.now).toISOString(), "m"), { state: "ok", reason: null, woke: false, finished_at: new Date(clock.now).toISOString() });
      await lJob.s.tick();
    }
    const theirs = fs.writes.filter((w) => w.node === "linuxbox");
    expect(theirs.length).toBeGreaterThan(0);
    for (const w of theirs) expect(w.state["tasteBoxes"]).toEqual(key);
    // It reads its own box for the page, and the page is made with the taste; no box is made of what it read, and the key is not remade.
    const taste = tasteWithSample(async () => ({ error: "no_credentials" }), l.sampler);
    const got = await taste();
    if (!("titles" in got)) throw new Error("no taste");
    expect(got.titles).toHaveLength(key.count);
    expect(got).toMatchObject({ sample: true });
    expect(l.sampler.stateKey()).toEqual(key);
    expect(fs.writes.at(-1)!.state["tasteBoxes"]).toEqual(key);

    // The mini is back and takes the job: it takes its own key from the state, does not remake one inside the day, and what it writes next carries it still.
    fs.holder = "mini";
    const m2 = node(mini!, [linuxbox!], { clock });
    const m2Job = jobNode(fs, "mini", m2, clock);
    await m2Job.s.tick();
    expect(m2.sampler.stateKey()).toEqual(key);
    clock.now += 2 * HOUR;
    await m2.sampler.maybeMake(TITLES);
    expect(m2.sampler.stateKey()).toEqual(key);
    // a day later the mini makes a new one
    clock.now += 23 * HOUR;
    await m2.sampler.maybeMake(TITLES);
    expect(m2.sampler.stateKey()!.at).toBe(clock.now);
    expect(m2.sampler.stateKey()!.at).toBeGreaterThan(key.at);
  });

  it("T11: the page's taste: titles read here win and make the sample; a node with none reads its box; a box there that gives none is `not_readable_here`; no box at all leaves the reason as it was; off changes nothing", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const ok: TasteTitles = { titles: TITLES.slice(0, 5) };
    const m = node(mini!, [linuxbox!]);
    expect(await tasteWithSample(async () => ok, m.sampler)()).toBe(ok);
    expect(m.sampler.stateKey()).not.toBeNull();
    const key = keyOf(m);

    const l = node(linuxbox!, [mini!]);
    const noKey = await tasteWithSample(async () => ({ error: "no_credentials" }), l.sampler)();
    expect(noKey).toEqual({ error: "no_credentials" });
    l.sampler.received(key);
    expect(await tasteWithSample(async () => ({ error: "no_credentials" }), l.sampler)()).toMatchObject({ titles: expect.any(Array) });
    // a linuxbox that CAN read the titles reads them and does not use the sample
    const own = await tasteWithSample(async () => ok, l.sampler)();
    expect(own).toBe(ok);

    const old = node(linuxbox!, [mini!], { clock: { now: NOW + 8 * 24 * HOUR } });
    old.sampler.received(key);
    expect(await tasteWithSample(async () => ({ error: "list_failed" }), old.sampler)()).toEqual({ error: "not_readable_here" });
    const off = node(linuxbox!, [mini!], { on: false });
    off.sampler.received(key);
    expect(await tasteWithSample(async () => ({ error: "no_credentials" }), off.sampler)()).toEqual({ error: "no_credentials" });
    const notTaken = node(linuxbox!, [mini!], { holds: false });
    notTaken.sampler.received(key);
    expect(await tasteWithSample(async () => ({ error: "no_credentials" }), notTaken.sampler)()).toEqual({ error: "no_credentials" });
  });
});


describe("what the repairs of the Linux worker's reading hold (card TS1)", () => {
  it("R1: after a take-over whose first read fails nothing is written until a read has succeeded, the page goes on after five minutes, and the key is still there when the read comes", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const clock = { now: NOW };
    const fs = new FakeJobs();
    const m = node(mini!, [linuxbox!], { clock });
    const mJob = jobNode(fs, "mini", m, clock);
    fs.holder = "mini";
    await mJob.s.tick();
    await m.sampler.maybeMake(TITLES);
    clock.now += 61_000;
    await mJob.s.tick();
    const key = through(fs.doc!.state["tasteBoxes"] as Record<string, unknown>);

    fs.holder = "linuxbox";
    fs.down.add("linuxbox");
    const l = node(linuxbox!, [mini!], { clock });
    const lJob = jobNode(fs, "linuxbox", l, clock);
    const before = fs.writes.length;
    for (let i = 0; i < 4; i++) {
      clock.now += 61_000;
      lJob.store.finishFrontPageRun(lJob.store.startFrontPageRun("alpha", "2026-12-25", new Date(clock.now).toISOString(), "m"), { state: "ok", reason: null, woke: false, finished_at: new Date(clock.now).toISOString() });
      await lJob.s.tick();
    }
    expect(fs.writes.length).toBe(before);
    expect(lJob.s.pending("front-page", PAGE_UNREAD_MS)).toMatch(/reading the state the last holder left/);
    clock.now += 2 * MIN;
    await lJob.s.tick();
    expect(lJob.s.pending("front-page", PAGE_UNREAD_MS)).toBeNull();
    expect(lJob.s.pending("front-page")).not.toBeNull();
    expect(fs.writes.length).toBe(before);
    // the read comes: the key is taken in and the next write carries it as the mini left it
    fs.down.delete("linuxbox");
    clock.now += 61_000;
    await lJob.s.tick();
    clock.now += 61_000;
    lJob.store.finishFrontPageRun(lJob.store.startFrontPageRun("alpha", "2026-12-25", new Date(clock.now).toISOString(), "m"), { state: "ok", reason: null, woke: false, finished_at: new Date(clock.now).toISOString() });
    await lJob.s.tick();
    expect(fs.writes.length).toBeGreaterThan(before);
    expect(fs.writes.at(-1)!.node).toBe("linuxbox");
    expect(fs.writes.at(-1)!.state["tasteBoxes"]).toEqual(key);
    expect(lJob.events.some((e) => e.type === "job.state_unreachable")).toBe(true);
    expect(lJob.events.map((e) => e.msg).join("\n")).not.toContain("harbour");
  });

  it("R2: at a take-over the state's word counts, \"no key\" included, unless this node made a newer one itself; a key dated far ahead blocks nothing", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const clock = { now: NOW };
    const m = node(mini!, [linuxbox!], { clock });
    await m.sampler.maybeMake(TITLES);
    const made = keyOf(m);
    // handed back, the key taken out by someone, and taken over again: the state has none, so none stays
    m.sampler.received(undefined);
    expect(m.sampler.stateKey()).toBeNull();
    // a state with an older key than the one this node made: this node's own stands
    const m2 = node(mini!, [linuxbox!], { clock });
    await m2.sampler.maybeMake(TITLES);
    const own = keyOf(m2);
    m2.sampler.received({ ...made, at: made.at - HOUR });
    expect(m2.sampler.stateKey()).toEqual(own);
    // a state with a newer one (another holder's, say): the state's
    m2.sampler.received({ ...made, at: made.at + HOUR });
    expect((m2.sampler.stateKey() as { at: number }).at).toBe(made.at + HOUR);
    // dated a year ahead, then a normal one at the next take-over: the later word replaces it, no restart needed
    const l = node(linuxbox!, [mini!], { clock });
    l.sampler.received({ ...made, at: NOW + 365 * 24 * HOUR });
    expect(await l.sampler.read()).toEqual({ none: "ahead" });
    l.sampler.received(made);
    expect(await l.sampler.read()).toMatchObject({ from: "mini" });
  });

  it("R2b: an own newer key stands only against an older one this node can read: against no key, or one of a version it does not read, it is dropped as well", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const m = node(mini!, [linuxbox!]);
    await m.sampler.maybeMake(TITLES);
    const made = keyOf(m);
    for (const state of [undefined, null, { v: 2, from: "linuxbox", at: made.at - HOUR, boxes: ["a"] }]) {
      const n = node(mini!, [linuxbox!]);
      await n.sampler.maybeMake(TITLES);
      expect(n.sampler.stateKey()).not.toBeNull();
      n.sampler.received(state === undefined ? undefined : through(state as never));
      if (state === undefined || state === null) expect(n.sampler.stateKey()).toBeNull();
      else expect(n.sampler.stateKey()).toEqual(state);
    }
    const o = node(mini!, [linuxbox!]);
    await o.sampler.maybeMake(TITLES);
    const own = keyOf(o);
    o.sampler.received(through({ ...made, at: made.at - HOUR }));
    expect(o.sampler.stateKey()).toEqual(own);
  });

  it("R3: the key is carried as received: unknown fields and another version included, read only at version 1; junk is neither read nor carried", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const m = node(mini!, [linuxbox!]);
    await m.sampler.maybeMake(TITLES);
    const made = keyOf(m);
    const richer = { ...made, extra: { later: [1, 2, 3] }, to: { ...made.to, linuxbox: { ...made.to["linuxbox"]!, more: "x" } } };
    const l = node(linuxbox!, [mini!]);
    l.sampler.received(through(richer));
    expect(l.sampler.stateKey()).toEqual(richer);
    expect(await l.sampler.read()).toMatchObject({ from: "mini" });
    const v2 = { v: 2, from: "mini", at: NOW, kind: "whatever", boxes: ["a", "b"] };
    const x = node(linuxbox!, [mini!]);
    x.sampler.received(through(v2));
    expect(x.sampler.stateKey()).toEqual(v2);
    expect(await x.sampler.read()).toEqual({ none: "no_key" });
    for (const junk of ["text", 5, [], [made], { v: "1" }, { ...made, count: 999 }, { v: 3, blob: "x".repeat(250_000) }]) {
      const j = node(linuxbox!, [mini!]);
      j.sampler.received(junk);
      expect(j.sampler.stateKey(), JSON.stringify(junk).slice(0, 40)).toBeNull();
    }
  });

  it("R4: not again within 20 hours; after 20 hours a new one", async () => {
    const { mini, linuxbox } = await machines("mini", "linuxbox");
    const clock = { now: NOW };
    const m = node(mini!, [linuxbox!], { clock });
    await m.sampler.maybeMake(TITLES);
    const first = keyOf(m);
    clock.now = NOW + 20 * HOUR - 1;
    await m.sampler.maybeMake(TITLES);
    expect(keyOf(m).at).toBe(first.at);
    clock.now = NOW + 20 * HOUR;
    await m.sampler.maybeMake(TITLES);
    expect(keyOf(m).at).toBe(NOW + 20 * HOUR);
  });

  it("R5: a node whose confirmation is withdrawn loses its box at the next write; the others' boxes stay as they were; with none left there is no key", async () => {
    const { mini, linuxbox, macbook } = await machines("mini", "linuxbox", "macbook");
    const confirmed = [linuxbox!, macbook!];
    const m = node(mini!, confirmed);
    await m.sampler.maybeMake(TITLES);
    const both = keyOf(m);
    expect(Object.keys(both.to).sort()).toEqual(["linuxbox", "macbook"]);
    confirmed.splice(1, 1);
    const after = m.sampler.stateKey() as unknown as TasteKey;
    expect(Object.keys(after.to)).toEqual(["linuxbox"]);
    expect(after.to["linuxbox"]).toEqual(both.to["linuxbox"]);
    expect(after.at).toBe(both.at);
    // and it stays gone
    expect(Object.keys((m.sampler.stateKey() as unknown as TasteKey).to)).toEqual(["linuxbox"]);
    confirmed.splice(0, 1);
    expect(m.sampler.stateKey()).toBeNull();
    // a key this node only carries is not cut by what it has confirmed
    const l = node(linuxbox!, [mini!]);
    l.sampler.received(through(both));
    expect(l.sampler.stateKey()).toEqual(both);
  });
});
