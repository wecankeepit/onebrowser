/**
 * Card WL2 (23 December 2026; contract multi-node §11.6c). linuxbox, using `anon`, was refused by four sites the mini reads every morning. The mini took the
 * four walls in, and its own good reads did not close them: the page landed on had the wall's own path. Each used up a step of the ladder, so on the
 * third day the sites would have been shut there. A page source's own try that reads the wall's own page well closes the row, on either machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wallState } from "../src/challenge/ladder.ts";
import { parseConfig } from "../src/config/load.ts";
import { readAsOperator } from "../src/consumers/googlong/fetch-page.ts";
import { loadEngines } from "../src/engines/index.ts";
import { Holds } from "../src/holds/manager.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { HoldsStore } from "../src/holds/store.ts";
import { newChallengeFrom } from "../src/holds/walls.ts";
import { Registry, samePage, WALL_READ_HERE } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { FakeFirestore } from "./helpers/fake-holds-firestore.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const HOUR = 3_600_000;
const BASE = Date.parse("2026-12-23T17:40:00Z");
const PAPER = "https://paper.example/";
const at = (ms: number) => vi.setSystemTime(BASE + ms);
const iso = (ms: number) => new Date(BASE + ms).toISOString();
const wide = { links: [{ n: 1, url: `${PAPER}a/1`, text: "one" }] };
const well = (x: unknown) => Array.isArray((x as { links?: unknown[] } | null)?.links) && (x as { links: unknown[] }).links.length > 0;

let fs: FakeFirestore;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fs = new FakeFirestore();
});
afterEach(() => void vi.useRealTimers());

function makeNode(name: "mini" | "linuxbox", more: (doc: any) => void = () => undefined) {
  const doc = baseConfig() as any;
  const peer = name === "mini" ? "linuxbox" : "mini";
  doc.node = name;
  doc.holds = { enabled: true, identities: ["anon"], peers: [peer] };
  doc.front_page = { enabled: true, hour: 5, api_key: "env:X", sources: [{ id: "paper", label: "Paper", profile: "anon", url: PAPER }] };
  more(doc);
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry });
  const holds = new Holds({
    node: name,
    store: new HoldsStore(() => ({ store: fs.client(name), owner: "owner" })),
    state,
    identities: () => ["anon"],
    prefer: () => ({ anon: "mini" }),
    peers: () => [peer],
    ready: () => true,
    record: () => undefined,
    log: () => undefined,
  });
  return { name, registry, state, holds, store: registry.store };
}
type Node = ReturnType<typeof makeNode>;

/** A Chrome of the test's own: every navigation lands on `to` (the address asked, by default) with `status`. */
function chrome(node: Node, answer: { status: number | null; to?: string; html?: string; title?: string; extracted?: unknown }) {
  const asked: string[] = [];
  let url = "about:blank";
  const session = { send: async (method: string) => (method === "Page.getFrameTree" ? { frameTree: { frame: { id: "f" } } } : method === "Target.createTarget" ? { targetId: "t" } : { targetInfo: { targetId: "t" } }), on: () => undefined, detach: async () => undefined };
  const page = {
    url: () => url,
    title: async () => answer.title ?? "Paper",
    content: async () => answer.html ?? "<html><body><p>News of the day, and plenty of it.</p></body></html>",
    waitForLoadState: async () => undefined,
    waitForTimeout: async () => undefined,
    locator: () => ({ innerText: async () => "News of the day" }),
    evaluate: async (what: unknown) => (what === "EXTRACT" ? (answer.extracted ?? wide) : 1000),
    goto: async (to: string) => {
      asked.push(to);
      url = answer.to ?? to;
      return { status: () => answer.status, headers: () => ({}), serverAddr: async () => null };
    },
    on: () => undefined,
    off: () => undefined,
    isClosed: () => false,
    close: async () => undefined,
  };
  const context = { newCDPSession: async () => session, waitForEvent: async () => page, pages: () => [page], newPage: async () => page };
  const r = node.registry as unknown as Record<string, unknown>;
  r["ensureAwake"] = async () => undefined;
  r["supervisor"] = () => ({ browser: { contexts: () => [context], newBrowserCDPSession: async () => session } });
  r["guardFocus"] = async (_what: string, _profile: string, work: () => Promise<unknown>) => work();
  return asked;
}
const read = (node: Node, url = PAPER, options: Record<string, unknown> = { readWell: well }) =>
  readAsOperator(node.registry, "anon", url, "load", { extract: "EXTRACT", patienceMs: 0, ...options }) as Promise<{ ok?: boolean; error?: { code: string } }>;
const refused = (node: Node, url = PAPER) => node.registry.raiseChallenge({ profile: "anon", kind: "unknown", url, reason: "HTTP 403", during: "session" });
const open = (node: Node) => node.store.openChallenges("anon");
const beat = (node: Node, ms: number) => fs.setHeartbeat("owner", node.name, { lastSeen: iso(ms), standbyPauses: {}, ...node.holds.heartbeatFields() });
/** The holder's life at `ms`: it takes or keeps the hold, then renews it, which is when it reads the other's fresh heartbeat. */
async function renewed(holder: Node, standby: Node, ms: number) {
  for (const before of [80_000, 40_000, 0]) {
    at(ms - before);
    beat(standby, ms - before);
    await holder.holds.tick();
  }
  expect(holder.holds.held("anon")).toBe(true);
}
const words = (node: Node, type: string) => node.store.queryEvents({ type }).map((e) => e.msg);

/** linuxbox, the standby, is refused; the mini, which holds `anon`, has taken the wall in from its heartbeat. */
async function carried() {
  const mini = makeNode("mini");
  const linuxbox = makeNode("linuxbox");
  await mini.holds.tick();
  const own = refused(linuxbox);
  at(60_000);
  beat(linuxbox, 60_000);
  await mini.holds.tick();
  expect(open(mini)).toMatchObject([{ kind: "unknown", copied_from: "linuxbox" }]);
  return { mini, linuxbox, own, copy: open(mini)[0]! };
}

describe("a wall another node met, whose page reads well here", () => {
  it("closes at the page source's own try, is said once, and is recorded nowhere for the other node", async () => {
    const { mini, linuxbox, copy } = await carried();
    chrome(mini, { status: 200 });
    at(16.5 * HOUR);
    expect(await read(mini)).toMatchObject({ ok: true });
    expect(mini.store.challenge(copy.id)).toMatchObject({ resolution: "auto", copied_from: "linuxbox", probes: 1 });
    expect(words(mini, WALL_READ_HERE)).toHaveLength(1);
    expect(words(mini, WALL_READ_HERE)[0]).toMatch(new RegExp(`^${copy.id}: unknown on paper.example, met on linuxbox`));
    expect(mini.store.wallClearings("anon", 0)).toEqual([]);
    expect(mini.state.snapshot("anon", Date.now()).counts["cleared"]).toBeUndefined();
    expect(open(linuxbox)).toHaveLength(1);
  });

  it("is not taken in again: neither from the heartbeat nor from the hold document, day after day; and the page is read every morning", async () => {
    const { mini, linuxbox } = await carried();
    const asked = chrome(mini, { status: 200 });
    for (let day = 1; day <= 5; day++) {
      const t = (16.5 + 24 * (day - 1)) * HOUR;
      await renewed(mini, linuxbox, t);
      expect(await read(mini), `day ${day}`).toMatchObject({ ok: true });
      expect(open(mini), `day ${day}`).toEqual([]);
    }
    expect(asked).toHaveLength(5);
    // And when linuxbox held the identity and hands it back: its document lists the same wall.
    mini.state.seed("anon", { ...linuxbox.state.snapshot("anon", Date.now()), holder: "linuxbox", holdUntil: 0, updatedAt: Date.now() } as never, Date.now());
    expect(open(mini)).toEqual([]);
  });

  it("another wall on that site, met there later, is taken in as before", async () => {
    const { mini, linuxbox, own } = await carried();
    chrome(mini, { status: 200 });
    at(16.5 * HOUR);
    await read(mini);
    linuxbox.registry.resolveChallengeAs(own.id, "auto");
    const again = refused(linuxbox);
    expect(again.detected_at).not.toBe(own.detected_at);
    await renewed(mini, linuxbox, 16.5 * HOUR + 120_000);
    expect(open(mini)).toMatchObject([{ detected_at: again.detected_at, copied_from: "linuxbox", probes: 0 }]);
  });
});

describe("a refusal met here later, while the other node still lists the wall read clean here", () => {
  /** The mini read the page clean; linuxbox has since asked its own wall twice in vain; then the mini is refused itself. */
  async function refusedLater() {
    const { mini, linuxbox, own } = await carried();
    chrome(mini, { status: 200 });
    at(16.5 * HOUR);
    await read(mini);
    linuxbox.store.noteWallProbe(own.id, 2, new Date(BASE + 20 * HOUR));
    linuxbox.store.noteOwnerLooked(own.id, new Date(BASE + 21 * HOUR));
    at(40 * HOUR);
    return { mini, linuxbox, met: refused(mini) };
  }
  const fromTheStart = (mini: Node, id: string) => {
    expect(open(mini)).toHaveLength(1);
    expect(mini.store.challenge(id)).toMatchObject({ probes: 0, probed_at: null, looked_at: null, copied_from: null });
  };

  it("starts its own ladder: the other's heartbeat gives it no step and no look", async () => {
    const { mini, linuxbox, met } = await refusedLater();
    await renewed(mini, linuxbox, 40 * HOUR + 120_000);
    fromTheStart(mini, met.id);
  });

  it("nor does its hold document", async () => {
    const { mini, linuxbox, met } = await refusedLater();
    mini.state.seed("anon", { ...linuxbox.state.snapshot("anon", Date.now()), holder: "linuxbox", holdUntil: 0, updatedAt: Date.now() } as never, Date.now());
    fromTheStart(mini, met.id);
  });

  it("a real copy still open takes the stricter step, as before", async () => {
    const { mini, linuxbox, own, copy } = await carried();
    linuxbox.store.noteWallProbe(own.id, 2, new Date(BASE + 20 * HOUR));
    await renewed(mini, linuxbox, 21 * HOUR);
    expect(mini.store.challenge(copy.id)).toMatchObject({ probes: 2, probed_at: iso(20 * HOUR) });
  });
});

describe("what does not count as a clean read", () => {
  const cases: [string, Parameters<typeof chrome>[1], Record<string, unknown>?][] = [
    ["an unknown status", { status: null }],
    ["an error status", { status: 503 }],
    ["the same refusal", { status: 403 }],
    ["a landing on another page of the site (a check page, 13 September)", { status: 200, to: `${PAPER}verify?next=x` }],
    ["the same path with another query", { status: 200, to: `${PAPER}?check=1` }],
    ["another host", { status: 200, to: "https://www.paper.example/" }],
    ["a page with no stories", { status: 200, extracted: { links: [] } }],
    ["a reader that says nothing of its read (a client's fetch, bmoreTGIF)", { status: 200 }, {}],
  ];
  for (const [what, answer, options] of cases) {
    it(what, async () => {
      const { mini, copy } = await carried();
      chrome(mini, answer);
      at(16.5 * HOUR);
      await read(mini, PAPER, options ?? { readWell: well });
      expect(mini.store.challenge(copy.id)!.resolved_at).toBeNull();
      expect(words(mini, WALL_READ_HERE)).toEqual([]);
    });
  }

  it("a read that was not the ladder's try: a wall another request met while this one was reading stays", async () => {
    const node = makeNode("mini");
    chrome(node, {
      status: 200,
      get extracted() {
        refused(node);
        return wide;
      },
    });
    expect(await read(node)).toMatchObject({ ok: true });
    expect(open(node)).toHaveLength(1);
  });

  /** A wall of this node's own: met at `ms`, asked `probes` times in vain, last at `probedMs`. */
  const own = (node: Node, url: string, ms: number, probes = 0, probedMs = 0) => {
    const row = { ...newChallengeFrom("anon", { until: null, reason: "x", ladderStep: 0, kind: "captcha", origin: url, detectedAt: BASE + ms } as never, ["captcha"]), copied_from: null };
    node.store.insertChallenge(row as never);
    if (probes > 0) node.store.noteWallProbe(row.id, probes, new Date(BASE + probedMs));
    return row.id;
  };
  const standing = (node: Node, id: string) => node.store.challenge(id)!.resolved_at === null;

  it("a wall of this page that waits for the owner's look, when the site's one try was taken on another page's wall", async () => {
    const node = makeNode("mini");
    const other = own(node, `${PAPER}verify`, 0);
    const waiting = own(node, PAPER, 60_000, 2, 8 * HOUR);
    chrome(node, { status: 200 });
    at(16.5 * HOUR);
    expect(wallState(node.store.challenge(waiting)!, Date.now())).toMatchObject({ take: false, ownerMustLook: true });
    expect(await read(node)).toMatchObject({ ok: true });
    expect(node.store.challenge(other)).toMatchObject({ probes: 1, resolved_at: null });
    expect(standing(node, waiting)).toBe(true);
  });

  it("but the wall tried closes at its own second try, which brings it to that look; and another of this page not waiting closes with it", async () => {
    const node = makeNode("mini");
    const tried = own(node, PAPER, 0, 1, 2 * HOUR);
    const beside = own(node, PAPER, 60_000);
    chrome(node, { status: 200 });
    at(16.5 * HOUR);
    expect(await read(node)).toMatchObject({ ok: true });
    expect(node.store.challenge(tried)).toMatchObject({ probes: 2, resolution: "auto" });
    expect(standing(node, beside)).toBe(false);
  });

  it("a wall of this page met while the ladder's own try was reading", async () => {
    const node = makeNode("mini");
    const tried = own(node, PAPER, 0);
    let met = "";
    chrome(node, {
      status: 200,
      get extracted() {
        if (!met) met = own(node, PAPER, 16.5 * HOUR + 5_000);
        return wide;
      },
    });
    at(16.5 * HOUR);
    expect(await read(node)).toMatchObject({ ok: true });
    expect(standing(node, tried)).toBe(false);
    expect(standing(node, met)).toBe(true);
  });

  it("a check served in the page's own place: the classifier finds it", async () => {
    const { mini, copy } = await carried();
    chrome(mini, { status: 200, title: "Just a moment..." });
    at(16.5 * HOUR);
    await read(mini);
    expect(mini.store.challenge(copy.id)!.resolved_at).toBeNull();
  });

  it("a wall of another page, a `login` wall, a rehearsal, an engine's site and archive.org", () => {
    const node = makeNode("mini");
    const add = (url: string, over: Record<string, unknown> = {}) => {
      const row = { ...newChallengeFrom("anon", { until: null, reason: "x", ladderStep: 0, kind: "captcha", origin: url, detectedAt: BASE }, ["captcha"], "linuxbox"), ...over } as never as { id: string };
      node.store.insertChallenge(row as never);
      return row.id;
    };
    const tried = refused(node, "https://tried.example/");
    node.registry.takeWallProbe(tried, BASE + 2 * HOUR);
    const clean = (url: string) => node.registry.wallPageReadClean({ profile: "anon", tried: tried.id, asked: url, landed: url, status: 200, classified: false });
    add(`${PAPER}verify`);
    add("https://b.example/", { kind: "login" });
    add("https://c.example/", { detected_during: "rehearsal" });
    add("https://www.google.com/search");
    add("https://archive.org/details/x");
    for (const url of [PAPER, "https://b.example/", "https://c.example/", "https://www.google.com/search", "https://archive.org/details/x"]) expect(clean(url), url).toEqual([]);
    expect(open(node).filter((row) => row.id !== tried.id)).toHaveLength(5);
    // The one beside them that does.
    add("https://d.example/news");
    expect(clean("https://d.example/news/")).toHaveLength(1);
  });

  it("`samePage`: the host and path, a closing slash apart, and the query", () => {
    expect(samePage("https://a.example/x", "https://a.example/x/")).toBe(true);
    expect(samePage("https://a.example/x?p=1", "https://a.example/x")).toBe(false);
    expect(samePage("https://a.example/x", "https://a.example/x?p=1", { query: false })).toBe(true);
    expect(samePage("https://a.example/x", "https://b.example/x")).toBe(false);
    expect(samePage("", "")).toBe(false);
  });
});

describe("a wall this node met itself", () => {
  it("closes at its own ladder's try; asked too early, or waiting for the owner's look, the site is not asked and nothing closes", async () => {
    const node = makeNode("linuxbox");
    const own = refused(node);
    const asked = chrome(node, { status: 200 });
    at(30 * 60_000);
    expect((await read(node)).error?.code).toBe("challenge");
    node.store.noteWallProbe(own.id, 2, new Date(BASE));
    at(500 * HOUR);
    expect(wallState(node.store.challenge(own.id)!, Date.now())).toMatchObject({ take: false, ownerMustLook: true });
    expect((await read(node)).error?.code).toBe("challenge");
    expect(asked).toEqual([]);
    expect(node.store.challenge(own.id)!.resolved_at).toBeNull();
    node.store.noteWallProbe(own.id, 1, new Date(BASE));
    expect(await read(node)).toMatchObject({ ok: true });
    expect(node.store.challenge(own.id)).toMatchObject({ resolution: "auto", probes: 2 });
    // It is this node's own word; the event that keeps another node's wall out is not written for it.
    expect(words(node, WALL_READ_HERE)).toEqual([]);
  });

  it("refused again later is a new wall with its own ladder from the start", async () => {
    const node = makeNode("linuxbox");
    const own = refused(node);
    chrome(node, { status: 200 });
    at(2 * HOUR);
    await read(node);
    at(3 * HOUR);
    const next = refused(node);
    expect(next.id).not.toBe(own.id);
    expect(wallState(node.store.challenge(next.id)!, Date.now())).toMatchObject({ take: false, retryAfterSec: 3600 });
  });
});

/** The mini's own case: a wall taken in on 23 December before migration 085, so with no mark. `tried`: how often it was tried here since, and how the run ended. */
async function oldRow(over: { tried?: number; run?: "ok" | "failed"; adopted?: number; own?: boolean; peers?: string[] } = {}) {
  at(0);
  const linuxbox = makeNode("linuxbox");
  const mini = makeNode("mini", (doc) => over.peers && (doc.holds.peers = over.peers));
  const own = refused(linuxbox);
  const row = newChallengeFrom("anon", { until: null, reason: "unknown on paper.example", ladderStep: 0, kind: "unknown", origin: PAPER, detectedAt: Date.parse(own.detected_at) }, ["unknown"]);
  mini.store.insertChallenge(row);
  const event = (ms: number, type: string, msg: string) => mini.store.appendEvent({ at: iso(ms), level: "warn", profile: "anon", type, msg });
  event(over.adopted ?? 7 * 60_000, "holds.pause_adopted", "anon: unknown on paper.example was open on the other node and is open here too (domain:paper.example)");
  if (over.own) event(100, "challenge.detected", `unknown: HTTP 403, not otherwise classified (${PAPER})`);
  (mini.store as any).migrationAppliedAt = () => iso(20 * 60_000);
  if (over.tried) {
    mini.store.noteWallProbe(row.id, over.tried, new Date(BASE + 16.5 * HOUR));
    const id = mini.store.startFrontPageRun("paper", "2026-12-24", iso(16.5 * HOUR - 5_000), null);
    mini.store.finishFrontPageRun(id, { state: over.run ?? "ok", reason: null, woke: false, finished_at: iso(16.5 * HOUR + 20_000) });
  }
  at(20 * HOUR);
  return { mini, linuxbox, own, id: row.id, mark: () => mini.state.markOldCopies(), from: () => mini.store.challenge(row.id)!.copied_from ?? null };
}

describe("a wall taken in before copies were marked", () => {
  it("the migration it asks about is a real one", () => {
    expect(new Store(":memory:").migrationAppliedAt("085-challenge-copied-from")).not.toBeNull();
  });

  it("gets its mark: not tried here, or tried once in a page run that ended `ok`", async () => {
    for (const over of [{}, { tried: 1 }]) {
      const old = await oldRow(over);
      expect(old.mark()).toBe(1);
      expect(old.from()).toBe("linuxbox");
      expect(words(old.mini, "holds.wall_marked")[0]).toMatch(new RegExp(`^${old.id}: `));
    }
  });

  it("does not where it is in doubt", async () => {
    const doubts: [string, Parameters<typeof oldRow>[0]][] = [
      ["the one try did not end well", { tried: 1, run: "failed" }],
      ["two tries", { tried: 2 }],
      ["taken in after the migration: it lost its mark by being met here", { adopted: 30 * 60_000 }],
      ["met here at that very moment", { own: true }],
      ["two peers", { peers: ["linuxbox", "third"] }],
    ];
    for (const [why, over] of doubts) {
      const old = await oldRow(over);
      expect(old.mark(), why).toBe(0);
      expect(old.from(), why).toBeNull();
    }
  });

  it("once only: met here afterwards it stays this node's own", async () => {
    const old = await oldRow();
    old.mark();
    refused(old.mini);
    expect(old.from()).toBeNull();
    expect(old.mark()).toBe(0);
    expect(old.from()).toBeNull();
  });

  it("linuxbox's own four stay its own", async () => {
    const linuxbox = makeNode("linuxbox");
    for (const host of ["a", "b", "c", "d"]) refused(linuxbox, `https://${host}.example/`);
    (linuxbox.store as any).migrationAppliedAt = () => iso(20 * 60_000);
    // The other node lists the same four, with the same times: that proves nothing.
    linuxbox.state.mergeStandby("anon", {}, makeNodeCopy(linuxbox), Date.now());
    expect(linuxbox.state.markOldCopies()).toBe(0);
    expect(open(linuxbox).map((row) => row.copied_from ?? null)).toEqual([null, null, null, null]);
  });
});
/** What another node with copies of this one's walls would list. */
const makeNodeCopy = (node: Node) => node.state.snapshot("anon", Date.now()).pauses;

describe("the whole path of 24 December", () => {
  it("linuxbox reads clean at its own try, its heartbeat stops listing the wall, and the mini's marked copy closes", async () => {
    const old = await oldRow({ tried: 1 });
    const { mini, linuxbox, own } = old;
    expect(old.mark()).toBe(1);
    await renewed(mini, linuxbox, 20 * HOUR);
    expect(mini.store.challenge(old.id)!.resolved_at).toBeNull();
    chrome(linuxbox, { status: 200 });
    at(20 * HOUR + 60_000);
    expect(await read(linuxbox, PAPER, { readWell: well, standby: true })).toMatchObject({ ok: true });
    expect(linuxbox.store.challenge(own.id)!.resolution).toBe("auto");
    await renewed(mini, linuxbox, 20 * HOUR + 180_000);
    expect(mini.store.challenge(old.id)).toMatchObject({ resolution: "auto" });
    expect(open(mini)).toEqual([]);
  });

  it("linuxbox is refused again: both rows stay, and the mini's own good read closes its copy alone", async () => {
    const old = await oldRow({ tried: 1 });
    const { mini, linuxbox, own } = old;
    old.mark();
    refused(linuxbox);
    chrome(mini, { status: 200 });
    at(64.5 * HOUR);
    expect(await read(mini)).toMatchObject({ ok: true });
    expect(mini.store.challenge(old.id)!.resolution).toBe("auto");
    expect(linuxbox.store.challenge(own.id)!.resolved_at).toBeNull();
    await renewed(mini, linuxbox, 64.5 * HOUR + 120_000);
    expect(open(mini)).toEqual([]);
  });
});
