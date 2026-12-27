/**
 * Card NU5: the computer's half of the shared page (src/home/) with the page's half (hosting-app/link.js), over a store and a standing
 * connection in memory. No network, no Firebase, no program: the sign-in answers are stand-ins (test/home-kit.ts) and `ask` is a plain
 * object. What the rules allow, and the real connection, are test/home-rules.test.ts's.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloud as pageCloud, NOTICES } from "../hosting-app/cloud.js";
import { kept as keyStore } from "../hosting-app/keep.js";
import { screenOf, sideOf } from "../hosting-app/screens.js";
import { TurnShares, type Kept } from "../src/computers/turns.ts";
import { answeredPing, closeJoin, codeWrites, deleteEverything, grantFor, nextCounts, questionWrites, QUESTIONS_A_DAY, openAnswer, openStatus, questionSlot, readAnswer, removeComputer, sweepJoins, type Cloud } from "../hosting-app/link.js";
import { firstConfigText } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { registerHomeRoutes } from "../src/home/api.ts";
import { Presses, type Question } from "../src/api/press.ts";
import { FROM_THE_PAGE, injectAsOnPort, ONE_ACCOUNT } from "./helpers/own-page.ts";
import { host } from "../src/host/index.ts";
import { belongs, deriveCode, directionKeys, keyName, makePair, newCode, publicOf, QUESTION_KEPT_MS, readCode, seal, showCode, unseal, wordOf, WORDS } from "../src/home/seal.js";
import {
  ADD_WITHIN_MS, CLOCK_MS, defaultName, HomeService, LAST_SEEN_MS, OLD_AGAIN_MS, OLD_MARGIN_MS, RECONNECT_MS, SLEPT_MS, WRONG_TRIES, WRONG_WAIT_MS, YES_WITHIN_MS, type HomeDeps, type HomeEvent,
} from "../src/home/service.ts";
import type { OpenWatch, WatchEvents, WatchQuery } from "../src/home/watch.ts";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { ANSWER, browserOf, NEXT, PAGE, QUESTION, standInAsk, standInFetch } from "./home-kit.ts";

/** Firestore as far as this code uses it, with the one thing its rules do that the code acts on: a computer with no place is refused. */
class Memory {
  docs = new Map<string, { data: Record<string, any>; updateTime: string }>();
  /** What the computer wrote, by path. */
  writes: string[] = [];
  /** The queries it made. */
  reads: string[] = [];
  /** Its looks for the oldest question. */
  looks: string[] = [];
  /** The cloud's clock. */
  now = () => Date.now();
  #stamped = 0;
  /** The cloud's time for one write, whoever makes it: never the same for two, as the computer knows a ring by its time. */
  stamp = () => new Date((this.#stamped = Math.max(Date.now(), this.#stamped + 1))).toISOString();
  refuseDeletes = false;
  reachable = true;
  #n = 0;
  #watches = new Set<{ events: WatchEvents; queries: Map<string, { query: WatchQuery; sent: string | null }> }>();
  opened = 0;
  /** Called after every change, for the page's side of the same database. */
  listeners = new Set<() => void>();

  put(path: string, data: Record<string, unknown>): void {
    this.docs.set(path, { data: structuredClone(data), updateTime: String(++this.#n) });
    this.#tell();
  }
  remove(path: string): void {
    this.docs.delete(path);
    this.#tell();
  }
  data(path: string): Record<string, any> {
    return this.docs.get(path)!.data;
  }

  async get(path: string) {
    this.#online();
    const doc = this.docs.get(path);
    return doc ? { path, data: structuredClone(doc.data), updateTime: doc.updateTime } : null;
  }
  async commit(path: string, data: Record<string, unknown>, options: { mask?: readonly string[]; updateTime?: string; exists?: boolean; serverTimestamps?: readonly string[] } = {}) {
    this.#online();
    const place = /^(users\/[^/]+\/computers\/[^/]+)\//.exec(path)?.[1];
    if (place && !this.docs.has(place)) throw new BridgeError("firestore", 403);
    const held = this.docs.get(path);
    if (options.updateTime && held?.updateTime !== options.updateTime) return null;
    if (options.exists === false && held) return null;
    const next: Record<string, any> = options.mask ? structuredClone(held?.data ?? {}) : { ...data };
    // Only what the mask names; one with no value is taken off, as Firestore does it. A name in backquotes is one inside another.
    for (const field of options.mask ?? []) {
      const [outer, inner] = field.replaceAll("`", "").split(".") as [string, string?];
      const [into, from] = inner ? [(next[outer] ??= {}), (data[outer] ?? {}) as Record<string, unknown>] : [next, data];
      if ((inner ?? outer) in from) into[inner ?? outer] = structuredClone(from[inner ?? outer]);
      else delete into[inner ?? outer];
    }
    const stamp = this.stamp();
    for (const field of options.serverTimestamps ?? []) next[field] = stamp;
    this.writes.push(path);
    this.put(path, next);
    return { updateTime: this.docs.get(path)!.updateTime };
  }
  #online(): void {
    if (!this.reachable) throw new BridgeError("firestore", "unreachable");
  }

  watch: OpenWatch = async (_at, events) => {
    this.#online();
    this.opened += 1;
    const mine = { events, queries: new Map<string, { query: WatchQuery; sent: string | null }>() };
    this.#watches.add(mine);
    return {
      add: (name, query) => {
        mine.queries.set(name, { query, sent: null });
        this.#tell();
      },
      close: () => void this.#watches.delete(mine),
    };
  };
  /** The network goes: every connection ends and nothing more is heard. */
  drop(): void {
    for (const watch of [...this.#watches]) {
      this.#watches.delete(watch);
      watch.events.ended("closed");
    }
  }
  async where(parent: string, collection: string, field: string, value: unknown) {
    this.#online();
    if (!this.docs.has(parent)) throw new BridgeError("firestore", 403);
    this.reads.push(`${parent}/${collection}`);
    return this.matching({ parent, collection, field, value: value as string });
  }
  async oldest(parent: string, collection: string, field: string) {
    this.#online();
    if (!this.docs.has(parent)) throw new BridgeError("firestore", 403);
    this.looks.push(`${parent}/${collection}`);
    const under = `${parent}/${collection}/`;
    const found = [...this.docs].filter(([path, doc]) => path.startsWith(under) && doc.data[field]).sort(([, a], [, b]) => Date.parse(a.data[field]) - Date.parse(b.data[field]))[0];
    return found ? { path: found[0], data: structuredClone(found[1].data), updateTime: found[1].updateTime } : null;
  }
  /** A computer's delete, held to the rules: its place still there, and the question a day old by the cloud's clock. */
  async delete(path: string) {
    this.#online();
    const place = /^(users\/[^/]+\/computers\/[^/]+)\//.exec(path)![1]!;
    // A removal of a browser, which the computer may take back.
    if (path.startsWith(`${place}/gone/`)) return this.docs.has(path) ? (this.remove(path), true) : false;
    const asked = this.docs.get(path)?.data["askedAt"];
    if (this.refuseDeletes || !this.docs.has(place) || !(Date.parse(asked) < this.now() - QUESTION_KEPT_MS)) throw new BridgeError("firestore", 403);
    this.remove(path);
    return true;
  }
  matching(query: WatchQuery) {
    const under = `${query.parent}/${query.collection}/`;
    return [...this.docs]
      .filter(([path, doc]) => path.startsWith(under) && !path.slice(under.length).includes("/") && doc.data[query.field] === query.value)
      .map(([path, doc]) => ({ path, data: structuredClone(doc.data), updateTime: doc.updateTime }));
  }
  /** The page's bell on a computer's place. */
  ring(place: string): void {
    this.put(place, { ...this.data(place), askedAt: `rung-${this.#n}` });
  }
  get connections(): number {
    return this.#watches.size;
  }
  #tell(): void {
    queueMicrotask(() => {
      for (const heard of this.listeners) heard();
      for (const watch of this.#watches) {
        for (const [name, held] of watch.queries) {
          const found = this.matching(held.query);
          const now = JSON.stringify(found.map((d) => [d.path, d.updateTime]));
          if (now === held.sent) continue;
          held.sent = now;
          watch.events.docs(name, found);
        }
      }
    });
  }
}

let dir: string;
const made: HomeService[] = [];
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "ob-home-"))));
afterEach(async () => {
  vi.useRealTimers();
  for (const home of made.splice(0)) await home.stop();
  rmSync(dir, { recursive: true, force: true });
});

function computer(over: Partial<HomeDeps> = {}, store = new Memory(), uid = "computer-a") {
  const net = standInFetch([uid, `${uid}-2`]);
  const fetch = (async (input: any, init?: any) => (String(input).includes("accounts:delete") ? (net.calls.push("accounts:delete"), new Response("{}")) : net.fetch(input, init))) as typeof globalThis.fetch;
  const programs = standInAsk();
  const events: HomeEvent[] = [];
  const clock = { ahead: 0 };
  store.now = () => Date.now() + clock.ahead;
  const home = new HomeService({
    page: () => PAGE,
    ask: programs.ask,
    dir,
    record: (event) => events.push(event),
    now: () => Date.now() + clock.ahead,
    system: "mac",
    fetch,
    store: () => store,
    watch: store.watch,
    retryMs: 5,
    // Its database has no rules to refuse a quick second write; test/home-rules.test.ts keeps the rest.
    statusRestMs: 0,
    ...over,
  });
  made.push(home);
  return { home, store, net, programs, events, clock };
}
type Computer = ReturnType<typeof computer>;
type Browser = Awaited<ReturnType<typeof browserOf>>;

/** Waits for what was set going, without leaning on timers, which a test may hold still. */
async function until(what: () => boolean | Promise<boolean>): Promise<void> {
  const end = performance.now() + 4_000;
  while (!(await what())) {
    if (performance.now() > end) throw new Error("it did not happen");
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const settle = async (c: Computer) => {
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 20; j++) await new Promise((resolve) => setImmediate(resolve));
    await c.home.idle();
  }
};

/** The page's own calls, over the store in memory. */
const cloudOf = (store: Memory, over: Partial<Cloud> = {}): Cloud & { commits: unknown[] } => {
  const commits: unknown[] = [];
  return {
    commits,
    list: async (collection) => [...store.docs].filter(([p]) => p.startsWith(`${collection}/`) && p.split("/").length === collection.split("/").length + 1).map(([p]) => ({ id: p.split("/").at(-1)! })),
    joinsOf: async (uid) => [...store.docs].filter(([p, d]) => p.startsWith("joins/") && d.data["owner"] === uid).map(([p, d]) => ({ id: p.split("/")[1]!, createdAt: (d.data["createdAt"] as number | undefined) ?? null })),
    commit: async (writes) => {
      commits.push(writes);
      for (const write of writes) {
        if ("remove" in write) store.remove(write.remove);
        else if ("merge" in write) {
          const next = structuredClone({ ...store.data(write.merge), ...write.data });
          // A time set inside another field, as the mark on a removed computer's row.
          for (const [outer, inner, last] of write.stamps.map((stamp) => stamp.split(".") as [string, string?, string?])) if (inner && last) next[outer][inner][last] = store.stamp();
          store.put(write.merge, next);
        }
        else store.put(write.set, write.data);
      }
    },
    remove: async (path) => store.remove(path),
    get: async (path) => store.docs.get(path)?.data ?? null,
    time: async () => store.now(),
    deleteAccount: async () => {},
    ...over,
  };
};

/** The page shows a code, it is typed on the computer, yes is said there, and the page gives the computer its place. */
async function joined(c: Computer, browser: Browser, have = { mac: 0, windows: 0, linux: 0 }, held: { id: string; slot: string }[] = []) {
  const pending = await browser.code(have);
  c.store.put(`joins/${pending.join}`, pending.doc);
  expect((await c.home.enter(showCode(pending.code))).state).toBe("confirm");
  await c.home.answer(true);
  const read = await readAnswer(pending, browser.pair, c.store.data(`joins/${pending.join}`), Date.now());
  const grant = grantFor(pending, read.computer, held)!;
  const at = `users/${browser.uid}/computers/${grant.slot}`;
  if (grant.doc) c.store.put(at, grant.doc);
  await settle(c);
  return { pending, computer: read.computer, slot: grant.slot, at };
}
type Joined = Awaited<ReturnType<typeof joined>>;
const put = async (c: Computer, browser: Browser, at: Joined, id: string, text = QUESTION, now = Date.now()) => {
  const path = `${at.at}/questions/${id}`;
  c.store.put(path, { ...(await browser.question(at.computer, id, text, now)), askedAt: new Date().toISOString() });
  c.store.ring(at.at);
  return path;
};
const asked = async (c: Computer, browser: Browser, at: Joined, id: string, text = QUESTION, now = Date.now()) => {
  const path = await put(c, browser, at, id, text, now);
  await until(() => c.store.data(path)["status"] !== "open");
  await c.home.idle();
  return path;
};
const reply = (c: Computer, browser: Browser, at: Joined, id: string) =>
  openAnswer({ browser: browser.pair, computer: at.computer, uid: browser.uid, id, nonce: browser.nonces.get(id)!, doc: c.store.data(`${at.at}/questions/${id}`) });
const status = (c: Computer, browser: Browser, at: Joined) => openStatus({ browser: browser.pair, computer: at.computer, uid: browser.uid, doc: c.store.data(`${at.at}/status/now`) });
const anna = () => browserOf("anna", "anna@example.com");
const kept = () => readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8")).join("\n");

describe("the code", () => {
  it("is ten letters without I, L, O and U, and forgives what a person reads them as", () => {
    for (let i = 0; i < 200; i++) expect(newCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(readCode(" abcde-o1il0 ")).toBe("ABCDE01110");
    for (const bad of ["", "ABCDE", "ABCDE-ABCDEF", "UUUUUUUUUU", null]) expect(readCode(bad)).toBeNull();
  });

  it("gives the cloud a name that opens nothing", async () => {
    const one = await deriveCode("ABCDE12345");
    expect(one.join).toMatch(/^[0-9a-f]{32}$/);
    expect((await deriveCode("ABCDE12345")).join).toBe(one.join);
    expect((await deriveCode("ABCDE12346")).join).not.toBe(one.join);
    expect(one.checkKey.extractable).toBe(false);
  });
});

describe("sealing", () => {
  it("opens only for the other side, in its own place and direction", async () => {
    const browser = await makePair();
    const other = await makePair();
    const mine = await makePair(true);
    const where = { uid: "anna", computer: "c1", browser: "b1" };
    const there = await directionKeys(browser.privateKey, await publicOf(mine), where);
    const here = await directionKeys(mine.privateKey, await publicOf(browser), where);
    const at = belongs("anna", "c1", "q1", "question");
    const sealed = await seal(there.question, { text: "hello" }, at);
    expect(await unseal(here.question, sealed, at)).toEqual({ text: "hello" });
    expect(await unseal(here.answer, sealed, at)).toBeNull();
    expect(await unseal(here.question, sealed, belongs("anna", "c1", "q2", "question"))).toBeNull();
    expect(await unseal(here.question, sealed, belongs("anna", "c2", "q1", "question"))).toBeNull();
    const stranger = await directionKeys(other.privateKey, await publicOf(mine), where);
    expect(await unseal(stranger.question, sealed, at)).toBeNull();
    expect(browser.privateKey.extractable).toBe(false);
    // The length says little.
    expect((await seal(there.question, { text: "a" }, at)).box.length).toBe((await seal(there.question, { text: "a".repeat(200) }, at)).box.length);
  });
});

describe("a computer nobody has typed a code on", () => {
  it("calls nothing, connects nowhere and writes nothing", async () => {
    const c = computer();
    await c.home.start();
    await c.home.stop();
    expect(c.home.status()).toEqual({ state: "off", page: PAGE, browsers: 0, dropped: 0 });
    expect(c.net.calls).toEqual([]);
    expect([c.store.opened, c.store.docs.size]).toEqual([0, 0]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("takes no code where no shared page is set up", async () => {
    const c = computer({ page: () => null });
    const said = await c.home.enter("ABCDE12345");
    expect(said.state).toBe("unset");
    expect(said.message).toMatch(/No shared page/);
    expect(c.net.calls).toEqual([]);
  });
});

describe("the yes comes before anything is kept", () => {
  const before = async () => {
    const c = computer();
    const browser = await anna();
    const pending = await browser.code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    const asking = await c.home.enter(pending.code.toLowerCase());
    return { c, browser, pending, asking, join: `joins/${pending.join}` };
  };
  const nothingOfThePerson = (browserKey: string) => {
    expect(existsSync(join(dir, "home.json"))).toBe(false);
    expect(existsSync(join(dir, "home-auth.json"))).toBe(false);
    for (const word of ["anna", browserKey, "private"]) expect(kept()).not.toContain(word);
  };

  it("shows whose account it is and has written nothing yet, here or there", async () => {
    const t = await before();
    expect(t.asking).toMatchObject({ state: "confirm", account: "anna@example.com", browser: "Chrome on Android", again: false, name: "Mac" });
    // The one write before the yes is the claim on the code: the computer's own throwaway account, nothing of the person's.
    expect(t.c.store.writes).toEqual([t.join]);
    expect(t.c.store.data(t.join)).toEqual({ ...t.pending.doc, claim: "computer-a" });
    nothingOfThePerson(t.pending.browserKey);
  });

  it("keeps nothing on no, and closes the account it made for itself", async () => {
    const t = await before();
    await t.c.home.answer(false);
    expect(t.c.store.data(t.join)["answer"]).toBe("no");
    expect(await readAnswer(t.pending, t.browser.pair, t.c.store.data(t.join), Date.now())).toEqual({ declined: true });
    expect(t.c.home.status().state).toBe("off");
    nothingOfThePerson(t.pending.browserKey);
    expect(readdirSync(dir)).toEqual([]);
    expect(t.c.net.calls).toContain("accounts:delete");
  });

  it("ends the joining when nobody presses for ten minutes", async () => {
    const t = await before();
    t.c.clock.ahead += YES_WITHIN_MS;
    const late = await t.c.home.answer(true);
    expect(late.state).toBe("off");
    expect(late.message).toMatch(/within ten minutes/);
    await until(() => readdirSync(dir).length === 0);
    expect(t.c.store.writes).toEqual([t.join]);
    nothingOfThePerson(t.pending.browserKey);
  });

  it("keeps the account on yes, in files only its owner reads", async () => {
    const c = computer();
    await joined(c, await anna());
    expect(c.home.status()).toMatchObject({ state: "joined", account: "anna@example.com", browsers: 1, name: "Mac" });
    for (const name of ["home.json", "home-auth.json"]) expect(statSync(join(dir, name)).mode & 0o777, name).toBe(0o600);
    expect(readdirSync(dir).sort()).toEqual(["home-auth.json", "home.json"]);
  });
});

describe("the computer's name", () => {
  it("is offered as what it is, with a number when the account has one already, never the machine's own name", () => {
    expect([defaultName("mac", 0), defaultName("windows", 0), defaultName("linux", 0), defaultName("mac", 1), defaultName("linux", 2)]).toEqual(["Mac", "Windows PC", "Linux computer", "Mac 2", "Linux computer 3"]);
  });

  it.each([
    [undefined, { mac: 1, windows: 0, linux: 0 }, "Mac 2"],
    ["Study iMac", { mac: 0, windows: 0, linux: 0 }, "Study iMac"],
    ["  a\u0000b\n" + "x".repeat(60), { mac: 0, windows: 0, linux: 0 }, "ab" + "x".repeat(38)],
  ])("is what the person left in the box (%#), and crosses the cloud sealed", async (typed, have, name) => {
    const c = computer();
    const browser = await anna();
    const pending = await browser.code(have);
    c.store.put(`joins/${pending.join}`, pending.doc);
    await c.home.enter(pending.code);
    await c.home.answer(true, typed);
    const doc = c.store.data(`joins/${pending.join}`);
    expect((await readAnswer(pending, browser.pair, doc, Date.now())).computer.name).toBe(name);
    const cloud = JSON.stringify([...c.store.docs.values()]);
    expect(cloud).not.toContain(name);
    expect(cloud).not.toContain(hostname());
    expect(c.home.status().name).toBe(name);
  });
});

describe("joining", () => {
  it.each(["browserKey", "email", "owner", "have", "browser"])("refuses a join whose %s was changed on the way", async (field) => {
    const c = computer();
    const pending = await (await anna()).code();
    const changed = field === "browserKey" ? await publicOf(await makePair()) : field === "have" ? { mac: 3, windows: 0, linux: 0 } : "someone-else@example.com";
    c.store.put(`joins/${pending.join}`, { ...pending.doc, [field]: changed });
    const said = await c.home.enter(pending.code);
    expect(said.state).toBe("off");
    expect(said.message).toMatch(/isn't right/);
  });

  it.each(["computerKey", "sealedName", "system", "computer"])("the page refuses an answer whose %s was changed on the way", async (field) => {
    const c = computer();
    const browser = await anna();
    const pending = await browser.code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    await c.home.enter(pending.code);
    await c.home.answer(true);
    const doc = c.store.data(`joins/${pending.join}`);
    expect((await readAnswer(pending, browser.pair, doc, Date.now())).computer.name).toBe("Mac");
    const changed = field === "computerKey" ? await publicOf(await makePair()) : field === "sealedName" ? { iv: doc["sealedName"].iv, box: doc["sealedName"].iv } : "windows";
    expect(await readAnswer(pending, browser.pair, { ...doc, [field]: changed }, Date.now())).toEqual({ bad: true });
    expect(await readAnswer(pending, browser.pair, doc, pending.expiresAt)).toEqual({ bad: true });
  });

  it("makes a person wait after five wrong codes", async () => {
    const c = computer();
    const pending = await (await anna()).code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    let said = c.home.status();
    for (let i = 0; i < WRONG_TRIES; i++) said = await c.home.enter("0000000000");
    expect(said.message).toMatch(/Too many wrong codes/);
    expect((await c.home.enter(pending.code)).state).toBe("off");
    c.clock.ahead += WRONG_WAIT_MS;
    expect((await c.home.enter(pending.code)).state).toBe("confirm");
  });

  it("takes a code once, and no second account while it has one", async () => {
    const c = computer();
    const first = await joined(c, await anna());
    expect((await c.home.enter(first.pending.code)).message).toMatch(/been used/);
    const ben = await (await browserOf("ben", "ben@example.com")).code();
    c.store.put(`joins/${ben.join}`, ben.doc);
    const said = await c.home.enter(ben.code);
    expect(said.state).toBe("joined");
    expect(said.message).toMatch(/Leave that account first/);
  });

  it("adds a second browser of the same person the same way, in the same place", async () => {
    const c = computer();
    const one = await anna();
    const at = await joined(c, one);
    const two = await anna();
    const also = await joined(c, two, { mac: 1, windows: 0, linux: 0 }, [{ id: at.computer.id, slot: at.slot }]);
    expect([also.slot, also.computer.id, also.computer.name]).toEqual([at.slot, at.computer.id, "Mac"]);
    expect(c.home.status().browsers).toBe(2);
    await asked(c, two, also, "q1");
    expect((await reply(c, two, also, "q1")).answer).toBe(ANSWER);
    // One browser can't open the other's.
    expect(await openAnswer({ browser: one.pair, computer: at.computer, uid: "anna", id: "q1", nonce: two.nonces.get("q1")!, doc: c.store.data(`${at.at}/questions/q1`) })).toBeNull();
    await asked(c, one, at, "q0");
    expect((await reply(c, one, at, "q0")).answer).toBe(ANSWER);
  });

  it("forgets the account when the page never gives it a place", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = computer();
    const pending = await (await anna()).code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    await c.home.enter(pending.code);
    expect((await c.home.answer(true)).state).toBe("adding");
    await settle(c);
    await vi.advanceTimersByTimeAsync(ADD_WITHIN_MS);
    await until(() => c.home.status().state === "off");
    expect(c.home.status().message).toMatch(/didn't finish/);
    expect(c.store.connections).toBe(0);
  });
});

describe("many browsers", () => {
  it("keeps the ten newest, which is as many as a status can be sealed to", async () => {
    const c = computer();
    const browsers: Browser[] = [];
    let at: Joined | undefined;
    for (let i = 0; i < 11; i++) {
      browsers.push(await anna());
      at = await joined(c, browsers[i]!, { mac: at ? 1 : 0, windows: 0, linux: 0 }, at ? [{ id: at.computer.id, slot: at.slot }] : []);
    }
    expect(c.home.status().browsers).toBe(10);
    expect(Object.keys(c.store.data(`${at!.at}/status/now`)["sealed"])).toHaveLength(10);
    expect(await status(c, browsers[0]!, at!)).toBeNull();
    expect(await status(c, browsers[10]!, at!)).toMatchObject({ name: "Mac" });
  }, 30_000);
});

describe("one try", () => {
  it("gives a code to the first computer that types it, and tells the second it has been used", async () => {
    const store = new Memory();
    const other = mkdtempSync(join(tmpdir(), "ob-home-other-"));
    const first = computer({}, store);
    const second = computer({ dir: other }, store, "computer-b");
    const browser = await anna();
    const pending = await browser.code();
    store.put(`joins/${pending.join}`, pending.doc);
    expect((await first.home.enter(pending.code)).state).toBe("confirm");
    const late = await second.home.enter(pending.code);
    expect(late.state).toBe("off");
    expect(late.message).toMatch(/has been used/);
    // The same computer typing it again is the same try.
    expect((await first.home.enter(pending.code)).state).toBe("confirm");
    rmSync(other, { recursive: true, force: true });
  });

  it("shows the word for a further browser too, for as long as the page may be asking", async () => {
    const { c, at } = await two();
    const word = c.home.status().word!;
    expect(WORDS).toContain(word);
    expect(c.home.status()).toMatchObject({ state: "joined", word });
    c.clock.ahead += ADD_WITHIN_MS;
    expect(c.home.status().word).toBeUndefined();
    expect(at.slot).toBe("c0");
  });

  it("makes the word from the two keys, from as many words as a byte can name", async () => {
    expect([WORDS.length, new Set(WORDS).size, WORDS.every((w) => /^[a-z]{3,8}$/.test(w))]).toEqual([256, 256, true]);
    const [a, b] = await Promise.all([makePair(), makePair()].map(async (pair) => publicOf(await pair)));
    expect(await wordOf(a!, b!)).toBe(await wordOf(a!, b!));
    const others = await Promise.all(Array.from({ length: 24 }, async () => wordOf(a!, await publicOf(await makePair()))));
    expect(new Set(others).size).toBeGreaterThan(8);
  });

  it("says what the asking browser calls itself, cut to a name", async () => {
    const c = computer();
    const browser = await browserOf("anna", "anna@example.com", `Chrome\u202e on Android ${"x".repeat(80)}`);
    const pending = await browser.code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    const asking = await c.home.enter(pending.code);
    expect(asking.browser).toBe(`Chrome on Android ${"x".repeat(80)}`.slice(0, 40));
  });
});

/** The page's removal of a browser from one computer: the document, and the ring. */
const removedOnPage = async (c: Computer, browser: Browser, at: Joined) => {
  c.store.put(`${at.at}/gone/${await nameOfKey(browser)}`, { at: new Date().toISOString() });
};
const nameOfKey = async (browser: Browser) => keyName(await publicOf(browser.pair));
const ringThere = async (c: Computer, at: Joined) => {
  c.store.put(at.at, { ...c.store.data(at.at), pingAt: new Date(Date.now() + c.store.docs.size).toISOString() });
  await settle(c);
};

/** Two browsers of one person on one computer. */
const two = async (over: Partial<HomeDeps> = {}) => {
  const c = computer(over);
  const phone = await browserOf("anna", "anna@example.com", "Safari on iPhone");
  const at = await joined(c, phone);
  const laptop = await browserOf("anna", "anna@example.com", "Firefox on Linux");
  await joined(c, laptop, { mac: 1, windows: 0, linux: 0 }, [{ id: at.computer.id, slot: at.slot }]);
  return { c, at, phone, laptop, phoneName: await nameOfKey(phone), laptopName: await nameOfKey(laptop) };
};

describe("who may ask", () => {
  it("is a list with what each browser calls itself, when it was let in and when it last asked", async () => {
    const before = Date.now();
    const t = await two();
    await asked(t.c, t.laptop, t.at, "q0");
    const list = t.c.home.status().list!;
    expect(list.map((b) => [b.id, b.name, b.asked !== null])).toEqual([[t.phoneName, "Safari on iPhone", false], [t.laptopName, "Firefox on Linux", true]]);
    for (const one of list) expect(one.added).toBeGreaterThanOrEqual(before);
    await ringThere(t.c, t.at);
    await vi.waitFor(async () => expect((await status(t.c, t.laptop, t.at)).list).toEqual(t.c.home.status().list), { timeout: 10_000 });
  }, 20_000);

  it("tells the owner when a browser is let in", async () => {
    const said: string[][] = [];
    await two({ notify: (title, body) => void said.push([title, body]) });
    expect(said).toHaveLength(2);
    expect(said[1]![1]).toContain("Firefox on Linux");
    expect(JSON.stringify(said)).not.toContain("anna");
  });

  it("drops a browser removed on the computer, at once, and says nothing to it afterwards", async () => {
    const t = await two();
    const left = await t.c.home.removeBrowser(t.phoneName);
    expect(left.list!.map((b) => b.id)).toEqual([t.laptopName]);
    expect(Object.keys(t.c.store.data(`${t.at.at}/status/now`)["sealed"])).toEqual([t.laptopName]);
    const path = await asked(t.c, t.phone, t.at, "q0");
    expect(t.c.store.data(path)["status"]).toBe("error");
    expect(t.c.store.data(path)["answer"]).toBeUndefined();
    expect(t.c.programs.asked).toEqual([]);
    await asked(t.c, t.laptop, t.at, "q1");
    expect(t.c.programs.asked).toEqual([QUESTION]);
    expect((await t.c.home.removeBrowser("__proto__")).browsers).toBe(1);
  });

  it("drops a browser removed on the page when the page rings", async () => {
    const t = await two();
    await removedOnPage(t.c, t.phone, t.at);
    await ringThere(t.c, t.at);
    await until(() => t.c.home.status().browsers === 1);
    await vi.waitFor(() => expect(Object.keys(t.c.store.data(`${t.at.at}/status/now`)["sealed"])).toEqual([t.laptopName]), { timeout: 10_000 });
  }, 20_000);

  it("refuses its question though the ring never came", async () => {
    const t = await two();
    await removedOnPage(t.c, t.phone, t.at);
    const path = await asked(t.c, t.phone, t.at, "q0");
    expect(t.c.store.data(path)["status"]).toBe("error");
    expect(t.c.store.data(path)["answer"]).toBeUndefined();
    expect(t.c.programs.asked).toEqual([]);
    expect(t.c.home.status().browsers).toBe(1);
  });

  it.each(["on the computer", "on the page"])("gives no words to a question already with the program when its browser is removed %s", async (where) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const started: string[] = [];
    const ask: HomeDeps["ask"] = {
      status: () => ({ ready: "Antigravity", looked: [], not_asked: [], next: null }),
      ask: async (question) => {
        started.push(question);
        await held;
        return { ok: true, answer: ANSWER, links: [], by: { program: "antigravity", name: "Antigravity", model: null }, complete: true, ms: 5 };
      },
    };
    const t = await two({ ask });
    const path = await put(t.c, t.phone, t.at, "q0");
    await until(() => started.length === 1);
    if (where === "on the page") await removedOnPage(t.c, t.phone, t.at);
    else await t.c.home.removeBrowser(t.phoneName);
    release();
    await until(() => t.c.store.data(path)["status"] !== "open");
    expect(t.c.store.data(path)["status"]).toBe("error");
    expect(t.c.store.data(path)["answer"]).toBeUndefined();
  });

  it("lets a removed browser back in with a new code", async () => {
    const t = await two();
    await removedOnPage(t.c, t.phone, t.at);
    await asked(t.c, t.phone, t.at, "q0");
    await joined(t.c, t.phone, { mac: 1, windows: 0, linux: 0 }, [{ id: t.at.computer.id, slot: t.at.slot }]);
    expect(t.c.store.docs.has(`${t.at.at}/gone/${t.phoneName}`)).toBe(false);
    await asked(t.c, t.phone, t.at, "q1");
    expect((await reply(t.c, t.phone, t.at, "q1")).answer).toBe(ANSWER);
  });
});

describe("the join, which holds the person's address", () => {
  const answered = async (yes: boolean) => {
    const c = computer();
    const browser = await anna();
    const pending = await browser.code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    await c.home.enter(pending.code);
    await c.home.answer(yes);
    const where = `joins/${pending.join}`;
    return { c, browser, pending, where, read: await readAnswer(pending, browser.pair, c.store.data(where), Date.now()) };
  };

  it.each([true, false])("no longer holds it once the computer has answered (%s), before the page does anything", async (yes) => {
    const t = await answered(yes);
    expect(t.c.store.data(t.where)).not.toHaveProperty("email");
    expect(JSON.stringify([...t.c.store.docs.values()])).not.toContain("anna@");
    expect(t.read).not.toEqual({ bad: true });
  });

  it("goes in the same write that gives the computer its place", async () => {
    const t = await answered(true);
    const cloud = cloudOf(t.c.store);
    const grant = await closeJoin(cloud, "anna", t.pending, t.read, []);
    expect(cloud.commits).toEqual([[{ set: `users/anna/computers/${grant!.slot}`, data: grant!.doc, stamps: ["addedAt"] }, { remove: t.where }]]);
    expect(t.c.store.docs.has(t.where)).toBe(false);
  });

  it("goes when the computer said no, and when there was never an answer", async () => {
    const t = await answered(false);
    expect(await closeJoin(cloudOf(t.c.store), "anna", t.pending, t.read, [])).toBeNull();
    expect([...t.c.store.docs.keys()]).toEqual([]);
    const unanswered = await t.browser.code();
    t.c.store.put(`joins/${unanswered.join}`, unanswered.doc);
    await closeJoin(cloudOf(t.c.store), "anna", unanswered, null, []);
    expect([...t.c.store.docs.keys()]).toEqual([]);
  });

  it("is swept on the next opening when the page was closed first", async () => {
    const store = new Memory();
    const now = Date.now();
    store.put("joins/old", { owner: "anna", createdAt: now - 10 * 60_000 });
    store.put("joins/fresh", { owner: "anna", createdAt: now - 60_000 });
    store.put("joins/theirs", { owner: "ben", createdAt: 0 });
    // Being written this moment: Firebase's own code lists it already, with no time.
    store.put("joins/writing", { owner: "anna", createdAt: null });
    await sweepJoins(cloudOf(store), "anna", now);
    expect([...store.docs.keys()].sort()).toEqual(["joins/fresh", "joins/theirs", "joins/writing"]);
  });

  it("is left alone by a device whose clock is fast, as it may be on another one's screen", async () => {
    const store = new Memory();
    const now = Date.now();
    store.put("joins/shown", { owner: "anna", createdAt: now - 60_000 });
    store.put("joins/old", { owner: "anna", createdAt: now - 11 * 60_000 });
    let asked = 0;
    const cloud = cloudOf(store, { time: async () => ((asked += 1), now) });
    await sweepJoins(cloud, "anna", now + 11 * 60_000);
    expect([...store.docs.keys()]).toEqual(["joins/shown"]);
    // The cloud is asked for its time only when something looks old.
    await sweepJoins(cloud, "anna", now);
    expect(asked).toBe(1);
  });
});

describe("how often", () => {
  const noon = Date.parse("2026-12-26T12:00:00Z");

  it("counts on from today's tally and starts again on another day, with the other to try near midnight", () => {
    expect(QUESTIONS_A_DAY).toBe(100);
    expect(nextCounts(null, noon)).toEqual([1]);
    expect(nextCounts({ at: noon - 60_000, count: 4 }, noon)).toEqual([5, 1]);
    expect(nextCounts({ at: noon - 86_400_000, count: 4 }, noon)).toEqual([1, 5]);
    expect(nextCounts({ at: noon - 60_000, count: 100 }, noon)).toEqual([1]);
    expect(nextCounts({ at: noon - 86_400_000, count: 100 }, noon)).toEqual([1]);
  });

  it("writes the count with what it counts", () => {
    expect(questionWrites("anna", "c0", "q2", { status: "open" }, 7)).toEqual([
      { set: "users/anna/limits/questions", data: { count: 7, last: "c0/q2" }, stamps: ["at"] },
      { set: "users/anna/computers/c0/questions/q2", data: { status: "open" }, stamps: ["askedAt"] },
      { merge: "users/anna/computers/c0", data: {}, stamps: ["askedAt"] },
    ]);
    expect(codeWrites("anna", { join: "j", doc: { owner: "anna" } })).toEqual([
      { set: "users/anna/limits/code", data: { join: "j" }, stamps: ["at"] },
      { set: "joins/j", data: { owner: "anna" }, stamps: ["createdAt"] },
    ]);
  });

  it("deletes the tallies before the account, and keeps the account when one won't go", async () => {
    const order: string[] = [];
    const run = (fails: boolean) =>
      deleteEverything(
        cloudOf(new Memory(), {
          remove: async (path) => {
            if (fails && path.includes("/limits/")) throw new Error("refused");
            order.push(path);
          },
          deleteAccount: async () => void order.push("account"),
        }),
        "anna",
      );
    await run(false);
    expect(order).toEqual(["users/anna/turns/now", "users/anna/limits/questions", "users/anna/limits/code", "account"]);
    order.length = 0;
    await expect(run(true)).rejects.toThrow();
    expect(order).toEqual(["users/anna/turns/now"]);
  });
});

describe("what to do next, as it travels", () => {
  const said = async (command: string) => {
    const programs = standInAsk();
    const order: string[] = [];
    const c = computer({
      ask: {
        ask: programs.ask.ask,
        fresh: async () => void order.push("fresh"),
        status: () => (order.push("status"), { ready: null, looked: [], not_asked: [], next: { text: "Type the line below.", command } }),
      },
    });
    const browser = await anna();
    const at = await joined(c, browser);
    return { order, status: await status(c, browser, at) };
  };

  it("looks at the sign-ins before it says what is ready, and carries the command sealed", async () => {
    const t = await said("claude /login");
    expect(t.order.slice(0, 2)).toEqual(["fresh", "status"]);
    expect(t.status.next).toEqual({ text: "Type the line below.", command: "claude /login" });
  });

  it("carries a command of two hundred characters", async () => {
    expect((await said("x".repeat(200))).status.next.command).toHaveLength(200);
  });

  it("leaves a longer one off whole", async () => {
    expect((await said("x".repeat(201))).status.next).toEqual({ text: "Type the line below." });
  });
});

describe("questions", () => {
  it("are answered sealed: the cloud holds no word of them, and neither do the logs", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    const path = await asked(c, browser, at, "q0");
    expect(c.programs.asked).toEqual([QUESTION]);
    expect(c.store.data(path)["status"]).toBe("done");
    expect(await reply(c, browser, at, "q0")).toMatchObject({ ok: true, answer: ANSWER, by: "Antigravity", complete: true, links: [{ url: "https://example.org/tides" }] });
    expect(await status(c, browser, at)).toMatchObject({ name: "Mac", ready: "Antigravity", next: { text: NEXT } });
    expect(Object.keys(c.store.data(`${at.at}/status/now`)).sort()).toEqual(["lastSeen", "ready", "sealed", "up"]);
    const cloud = JSON.stringify([...c.store.docs.values()]);
    for (const words of [QUESTION, ANSWER, "example.org", "Antigravity", NEXT, "\"Mac\""]) expect(cloud).not.toContain(words);
    const logged = JSON.stringify(c.events);
    for (const words of [QUESTION, ANSWER, "anna", at.pending.code]) expect(logged).not.toContain(words);
  });

  it("reach Ask as words and nothing else", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await asked(c, browser, at, "q0");
    expect(c.programs.given).toEqual([["cancelled"]]);
  });

  /** What whoever runs the database, or holds a browser's key, might write. */
  const dropped = async (c: Computer, path: string) => {
    await until(() => c.store.data(path)["status"] !== "open");
    await c.home.idle();
    expect(c.store.data(path)["status"]).toBe("error");
    expect(c.programs.asked).toEqual([QUESTION]);
    expect(c.home.status().dropped).toBe(1);
    expect(c.events.filter((e) => e.type === "home.dropped")).toHaveLength(1);
  };
  const oneAnswered = async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    const first = await asked(c, browser, at, "q0");
    return { c, browser, at, first: c.store.data(first) };
  };

  it("sealed by a browser this computer never let in: dropped unread and counted", async () => {
    const t = await oneAnswered();
    const stranger = await anna();
    const path = await put(t.c, stranger, t.at, "q1");
    await dropped(t.c, path);
    expect(t.c.store.data(path)["answer"]).toBeUndefined();
  });

  it("moved to another place: dropped", async () => {
    const t = await oneAnswered();
    const path = `${t.at.at}/questions/q1`;
    t.c.store.put(path, { browser: t.first["browser"], question: t.first["question"], status: "open", askedAt: new Date().toISOString() });
    t.c.store.ring(t.at.at);
    await dropped(t.c, path);
  });

  it.each(["program", "level", "tools", "file", "effort"])("carrying a %s beside the sealed words: dropped", async (field) => {
    const t = await oneAnswered();
    const path = `${t.at.at}/questions/q1`;
    t.c.store.put(path, { ...(await t.browser.question(t.at.computer, "q1")), askedAt: new Date().toISOString(), [field]: "x" });
    t.c.store.ring(t.at.at);
    await dropped(t.c, path);
  });

  it.each(["program", "system", "allow"])("carrying a %s inside the sealed words: dropped", async (field) => {
    const t = await oneAnswered();
    const name = await keyName(await publicOf(t.browser.pair));
    const keys = await directionKeys(t.browser.pair.privateKey, t.at.computer.key, { uid: "anna", computer: t.at.computer.id, browser: name });
    const path = `${t.at.at}/questions/q1`;
    const question = await seal(keys.question, { id: "n1", text: "hello", askedAt: Date.now(), [field]: "x" }, belongs("anna", t.at.computer.id, "q1", "question"));
    t.c.store.put(path, { browser: name, question, status: "open", askedAt: new Date().toISOString() });
    t.c.store.ring(t.at.at);
    await dropped(t.c, path);
  });

  it("played again in its own place: not asked twice, also after a restart", async () => {
    const t = await oneAnswered();
    const path = `${t.at.at}/questions/q0`;
    await t.c.home.stop();
    const again = computer({ fetch: t.c.net.fetch }, t.c.store);
    await again.home.start();
    again.store.put(path, { browser: t.first["browser"], question: t.first["question"], status: "open", askedAt: new Date().toISOString() });
    again.store.ring(t.at.at);
    await until(() => again.store.data(path)["status"] !== "open");
    expect(again.programs.asked).toEqual([]);
    expect((await reply(again, t.browser, t.at, "q0")).message).toMatch(/already taken/);
  });

  it("moved to another of the person's computers: dropped there", async () => {
    const t = await oneAnswered();
    const other = mkdtempSync(join(tmpdir(), "ob-home-other-"));
    const c = computer({ dir: other }, new Memory(), "computer-b");
    const at = await joined(c, t.browser);
    const path = `${at.at}/questions/q0`;
    c.store.put(path, { browser: t.first["browser"], question: t.first["question"], status: "open", askedAt: new Date().toISOString() });
    c.store.ring(at.at);
    await until(() => c.store.data(path)["status"] !== "open");
    await c.home.idle();
    expect(c.programs.asked).toEqual([]);
    expect(c.home.status().dropped).toBe(1);
    rmSync(other, { recursive: true, force: true });
  });

  it("are not answered when more than ten minutes old", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await asked(c, browser, at, "q0", QUESTION, Date.now() - 11 * 60_000);
    expect((await reply(c, browser, at, "q0")).message).toMatch(/ten minutes old/);
    expect(c.programs.asked).toEqual([]);
    expect(c.home.status().dropped).toBe(0);
  });

  it("the page shows only an answer from the computer's own key, to the question it asked", async () => {
    const t = await oneAnswered();
    const good = await reply(t.c, t.browser, t.at, "q0");
    expect(good.answer).toBe(ANSWER);
    const where = { uid: "anna", computer: t.at.computer.id, browser: await keyName(await publicOf(t.browser.pair)) };
    const stranger = await directionKeys((await makePair(true)).privateKey, await publicOf(t.browser.pair), where);
    const open = (answer: unknown, nonce = t.browser.nonces.get("q0")!, id = "q0") => openAnswer({ browser: t.browser.pair, computer: t.at.computer, uid: "anna", id, nonce, doc: { answer } });
    expect(await open(await seal(stranger.answer, { ...good, answer: "forged" }, belongs("anna", t.at.computer.id, "q0", "answer")))).toBeNull();
    expect(await open(t.first["answer"], "another-question")).toBeNull();
    expect(await open(t.first["answer"], t.browser.nonces.get("q0")!, "q1")).toBeNull();
    // Nor the question handed back as an answer.
    expect(await open(t.first["question"])).toBeNull();
  });

  it("get no answer once cancelled while the program is at work", async () => {
    let finish!: () => void;
    let cancelled!: () => boolean;
    const held = standInAsk();
    const c = computer({ ask: { status: held.ask.status, ask: (q, o) => new Promise((resolve) => ((cancelled = o!.cancelled!), (finish = () => void held.ask.ask(q, o).then(resolve)))) } });
    const browser = await anna();
    const at = await joined(c, browser);
    const path = await put(c, browser, at, "q0");
    await until(() => finish !== undefined);
    c.store.put(path, { ...c.store.data(path), status: "cancelled" });
    c.store.ring(at.at);
    await until(() => cancelled());
    finish();
    await c.home.idle();
    expect([c.store.data(path)["status"], c.store.data(path)["answer"]]).toEqual(["cancelled", undefined]);
  });
});

describe("one standing connection, and no heartbeat", () => {
  const connected = async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    const statusWrites = () => c.store.writes.filter((path) => path.endsWith("/status/now")).length;
    return { c, browser, at, statusWrites };
  };

  it("writes nothing while nothing happens, and says it is still there a few times a day", async () => {
    const t = await connected();
    expect([t.statusWrites(), t.c.store.connections]).toEqual([1, 1]);
    const writes = t.c.store.writes.length;
    await vi.advanceTimersByTimeAsync(RECONNECT_MS - 1_000);
    await settle(t.c);
    expect([t.c.store.writes.length, t.c.store.reads]).toEqual([writes, []]);
    expect(LAST_SEEN_MS).toBeGreaterThanOrEqual(3 * 3_600_000);
  });

  it("reads the questions only when the bell has rung, not on each new connection", async () => {
    const t = await connected();
    await asked(t.c, t.browser, t.at, "q0");
    expect(t.c.store.reads).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      const opened = t.c.store.opened;
      await vi.advanceTimersByTimeAsync(RECONNECT_MS);
      await until(() => t.c.store.opened === opened + 1);
      await settle(t.c);
    }
    expect(t.c.store.reads).toHaveLength(1);
    // A ping is not the bell.
    t.c.store.put(t.at.at, { ...t.c.store.data(t.at.at), pingAt: "now" });
    await settle(t.c);
    expect(t.c.store.reads).toHaveLength(1);
  });

  it("makes the connection again when the questions can't be read, and then reads them", async () => {
    const t = await connected();
    const real = t.c.store.where.bind(t.c.store);
    let fail = true;
    t.c.store.where = async (...args) => {
      if (fail) throw new BridgeError("firestore", "unreachable");
      return real(...args);
    };
    const path = await put(t.c, t.browser, t.at, "q0");
    await until(() => t.c.store.connections === 0);
    fail = false;
    await vi.advanceTimersByTimeAsync(60_000);
    await until(() => t.c.store.data(path)["status"] === "done");
  });

  it("replaces the connection before its token's hour is out", async () => {
    const t = await connected();
    const opened = t.c.store.opened;
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    await until(() => t.c.store.opened === opened + 1);
    expect(t.c.store.connections).toBe(1);
  });

  it("answers the page's are-you-there, at most once in a few seconds", async () => {
    const t = await connected();
    t.c.clock.ahead += 60_000;
    const ping = new Date().toISOString();
    t.c.store.put(t.at.at, { ...t.c.store.data(t.at.at), pingAt: ping });
    await until(() => t.statusWrites() === 2);
    expect(answeredPing(ping, t.c.store.data(`${t.at.at}/status/now`))).toBe(true);
    for (let i = 0; i < 5; i++) t.c.store.put(t.at.at, { ...t.c.store.data(t.at.at), pingAt: `${ping}${i}` });
    await settle(t.c);
    expect(t.statusWrites()).toBe(2);
    await vi.advanceTimersByTimeAsync(5_000);
    await until(() => t.statusWrites() === 3);
  });

  it("loses no question to a network that went and came back", async () => {
    const t = await connected();
    t.c.store.reachable = false;
    t.c.store.drop();
    const path = await put(t.c, t.browser, t.at, "q0");
    await vi.advanceTimersByTimeAsync(60_000);
    await settle(t.c);
    expect([t.c.store.data(path)["status"], t.c.store.connections]).toEqual(["open", 0]);
    t.c.store.reachable = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await until(() => t.c.store.data(path)["status"] === "done");
    expect(t.c.programs.asked).toEqual([QUESTION]);
    // One line in the log for the whole outage.
    expect(t.c.events.filter((e) => e.msg.includes("connection"))).toHaveLength(1);
  });

  it("makes the connection anew after sleeping, and finds what was asked meanwhile", async () => {
    const t = await connected();
    // A laptop asleep: the connection is dead without saying so.
    const dead = t.c.store.opened;
    const path = `${t.at.at}/questions/q0`;
    const doc = { ...(await t.browser.question(t.at.computer, "q0")), askedAt: new Date().toISOString() };
    t.c.store.docs.set(path, { data: doc, updateTime: "while-asleep" });
    t.c.store.docs.set(t.at.at, { data: { ...t.c.store.data(t.at.at), askedAt: "rung-while-asleep" }, updateTime: "rung" });
    t.c.clock.ahead += SLEPT_MS + CLOCK_MS;
    await vi.advanceTimersByTimeAsync(CLOCK_MS);
    await until(() => t.c.store.data(path)["status"] === "done");
    expect(t.c.store.opened).toBe(dead + 1);
  });

  it("writes an answer it could not deliver once the cloud is back, and does not ask again", async () => {
    let finish!: () => void;
    const held = standInAsk();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const c = computer({ ask: { status: held.ask.status, ask: (q, o) => new Promise((resolve) => (finish = () => void held.ask.ask(q, o).then(resolve))) } });
    const browser = await anna();
    const at = await joined(c, browser);
    const path = await put(c, browser, at, "q0");
    await until(() => finish !== undefined);
    c.store.reachable = false;
    c.store.drop();
    finish();
    await c.home.idle();
    expect(c.store.data(path)["status"]).toBe("open");
    c.store.reachable = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await until(() => c.store.data(path)["status"] === "done");
    expect(held.asked).toEqual([QUESTION]);
    expect((await reply(c, browser, at, "q0")).answer).toBe(ANSWER);
  });

  it("says it is closing when it stops", async () => {
    const t = await connected();
    await t.c.home.stop();
    expect(t.c.store.data(`${t.at.at}/status/now`)).toMatchObject({ up: false, ready: false });
    expect(t.c.store.connections).toBe(0);
  });
});

describe("deleted after a day", () => {
  const HOUR = 3_600_000;
  const old = (c: Computer, at: Joined, id: string, ago: number, status = "done") => {
    const path = `${at.at}/questions/${id}`;
    c.store.put(path, { status, askedAt: new Date(Date.now() - ago).toISOString() });
    return path;
  };
  const there = (c: Computer, ...paths: string[]) => paths.map((path) => c.store.docs.has(path));
  const hold = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pass = async (c: Computer, ms: number) => {
    c.clock.ahead += ms;
    await vi.advanceTimersByTimeAsync(ms);
    await settle(c);
  };

  it("on a start, deletes what became due while it was off, whatever became of it, and keeps what is younger", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await c.home.stop();
    const gone = [old(c, at, "q0", 25 * HOUR, "open"), old(c, at, "q1", 49 * HOUR), old(c, at, "q2", 30 * HOUR, "cancelled")];
    const young = old(c, at, "q3", 23 * HOUR);
    await c.home.start();
    await settle(c);
    expect(there(c, ...gone, young)).toEqual([false, false, false, true]);
  });

  it("deletes the next one when its day is over, on one timer, and looks at nothing before", async () => {
    hold();
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await c.home.stop();
    const path = old(c, at, "q0", QUESTION_KEPT_MS - 10_000);
    await c.home.start();
    await settle(c);
    const looked = c.store.looks.length;
    await pass(c, 10_000 + OLD_MARGIN_MS - 1_000);
    expect(there(c, path)).toEqual([true]);
    expect(c.store.looks).toHaveLength(looked);
    await pass(c, 2_000);
    expect(there(c, path)).toEqual([false]);
    // The look that found it, and one that found nothing more.
    expect(c.store.looks).toHaveLength(looked + 2);
  });

  it("sets the timer by the bell, and keeps it through the new connections in between", async () => {
    hold();
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    const path = await asked(c, browser, at, "q0");
    const opened = c.store.opened;
    c.clock.ahead = QUESTION_KEPT_MS + 2 * OLD_MARGIN_MS;
    await vi.advanceTimersByTimeAsync(QUESTION_KEPT_MS + 2 * OLD_MARGIN_MS);
    await settle(c);
    expect(c.store.opened).toBeGreaterThan(opened);
    expect(there(c, path)).toEqual([false]);
  });

  it("looks again after a lost connection, and not for the planned new one", async () => {
    hold();
    const c = computer();
    const browser = await anna();
    await joined(c, browser);
    expect(c.store.looks).toHaveLength(1);
    await pass(c, RECONNECT_MS);
    expect(c.store.opened).toBe(2);
    expect(c.store.looks).toHaveLength(1);
    c.store.drop();
    await pass(c, 1_000);
    expect(c.store.opened).toBe(3);
    expect(c.store.looks).toHaveLength(2);
  });

  it("tries again ten minutes after a deletion the cloud refused", async () => {
    hold();
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await c.home.stop();
    const path = old(c, at, "q0", 25 * HOUR);
    c.store.refuseDeletes = true;
    await c.home.start();
    await settle(c);
    expect(there(c, path)).toEqual([true]);
    c.store.refuseDeletes = false;
    await pass(c, OLD_AGAIN_MS);
    expect(there(c, path)).toEqual([false]);
  });
});

describe("the turns' document on the shared page", () => {
  const PATH = "users/anna/turns/now";
  const NAMES = ["mini", "study"];
  /** Two joined computers, each with the real rule over the real service. */
  async function two() {
    const store = new Memory();
    const browser = await anna();
    const clock = { ms: 0 };
    const sides: { c: Computer; turns: TurnShares; at: { at: string } }[] = [];
    for (const [no, name] of NAMES.entries()) {
      const folder = join(dir, name);
      mkdirSync(folder);
      const c = computer({ dir: folder, leaving: () => turns.giveBack() }, store, `computer-${no}`);
      let kept: Kept | null = null;
      const turns: TurnShares = new TurnShares({ self: () => name, list: () => NAMES, taking: () => ({ codex: 3 }), running: () => ({}), store: c.home.turns, load: () => kept, save: (next) => void (kept = next), record: () => undefined, steady: () => clock.ms, random: () => 1 });
      expect(turns.limit("codex")).toBe(0);
      const at = await joined(c, browser, undefined, sides.map((one, i) => ({ id: `computer-${i}`, slot: one.at.at.split("/").at(-1)! })));
      sides.push({ c, turns, at });
    }
    const minutes = async (n: number) => {
      for (let i = 0; i < n * 12; i++) {
        clock.ms += 5_000;
        for (const { turns } of sides) await turns.tick();
      }
    };
    return { store, browser, sides, minutes, now: () => sides.map(({ turns }) => turns.limit("codex")) };
  }

  it("divides the turns of two joined computers, and names nobody in it", async () => {
    const { store, minutes, now } = await two();
    await minutes(4);
    expect(now()).toEqual([0, 0]);
    await minutes(12);
    expect(now()).toEqual([2, 1]);
    const doc = store.data(PATH);
    expect(Object.keys(doc).sort()).toEqual(["lost", "n", "rows"]);
    expect(doc["rows"]).toMatchObject({ "computer-0": { place: "c0", no: 0, has: { codex: 2 } }, "computer-1": { place: "c1", no: 1, has: { codex: 1 } } });
    for (const name of [...NAMES, "Mini", "Study"]) expect(JSON.stringify(doc)).not.toContain(name);
    const { n } = doc;
    await minutes(60);
    expect(store.data(PATH)["n"]).toBe(n);
  });

  it("gives a computer's turns back as it leaves", async () => {
    const { store, sides, minutes, now } = await two();
    await minutes(16);
    await sides[1]!.c.home.leave();
    expect(Object.keys(store.data(PATH)["rows"])).toEqual(["computer-0"]);
    await minutes(6);
    expect(now()).toEqual([3, 0]);
  });

  it("gives them back two hours after a computer was removed on the page", async () => {
    const again = await two();
    await again.minutes(16);
    await removeComputer(cloudOf(again.store), "anna", "c1");
    await until(() => again.sides[1]!.c.home.status().state === "off");
    await again.minutes(110);
    expect(again.now()).toEqual([2, 0]);
    await again.minutes(25);
    expect(again.now()).toEqual([3, 0]);
    expect(Object.keys(again.store.data(PATH)["rows"])).toEqual(["computer-0"]);
  });

  it("reads again after writes the rules refused, stays joined, and says so when it goes on", async () => {
    const { store, sides, minutes, now } = await two();
    const commit = store.commit.bind(store);
    let refused = 0;
    store.commit = async (path, ...rest) => {
      if (path !== PATH || refused >= 12) return commit(path, ...rest);
      refused++;
      throw new BridgeError("firestore", 403);
    };
    await minutes(3);
    expect(sides.map(({ turns }) => turns.now()!.fits)).toEqual([false, false]);
    await minutes(37);
    expect(refused).toBe(12);
    expect(now()).toEqual([2, 1]);
    expect(sides.map(({ turns }) => turns.now()!.fits)).toEqual([true, true]);
    expect(sides.map(({ c }) => c.home.status().state)).toEqual(["joined", "joined"]);
  });

  it("knows its own account again after a restart, and a write on an old reading is refused", async () => {
    const { store, sides, minutes } = await two();
    await minutes(16);
    const { home } = sides[0]!.c;
    const me = home.turns.me();
    expect(me).toEqual({ id: "computer-0", place: "c0" });
    const read = (await home.turns.read())!;
    const mine = { place: "c0", no: 0, at: 99, has: {}, wants: {}, hand: [] };
    expect(await home.turns.write(read.version, { id: me!.id, n: 99, lost: 0, mine, strike: null })).toMatch(/./);
    expect(await home.turns.write(read.version, { id: me!.id, n: 100, lost: 0, mine, strike: null })).toBe(false);
    expect(await home.turns.write(null, { id: me!.id, n: 100, lost: 0, mine, strike: null })).toBe(false);
    expect(store.data(PATH)["n"]).toBe(99);
    await home.stop();
    const next = computer({ dir: join(dir, "mini") }, store, "computer-0");
    await next.home.start();
    expect(next.home.turns.me()).toEqual(me);
  });
});

describe("leaving", () => {
  const forgotten = (computerKey: string) => {
    const file = readFileSync(join(dir, "home.json"), "utf8");
    for (const word of ["anna", "private", computerKey]) expect(file).not.toContain(word);
    expect(existsSync(join(dir, "home-auth.json"))).toBe(false);
  };

  it("forgets the account and every key when the page removed the computer", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    c.store.remove(at.at);
    await until(() => c.home.status().state === "off");
    expect(c.home.status()).toMatchObject({ browsers: 0 });
    expect(c.home.status().message).toMatch(/removed/);
    await settle(c);
    forgotten(at.computer.key);
    expect(c.net.calls).toContain("accounts:delete");
    expect(c.store.connections).toBe(0);
  });

  it("does the same when the person deletes everything about themselves", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await asked(c, browser, at, "q0");
    let account = true;
    const cloud = cloudOf(c.store, { deleteAccount: async () => void (account = false) });
    await deleteEverything(cloud, "anna");
    expect([...c.store.docs.keys()]).toEqual([]);
    expect(account).toBe(false);
    await until(() => c.home.status().state === "off");
    await settle(c);
    forgotten(at.computer.key);
    expect([...c.store.docs.keys()]).toEqual([]);
  });

  /** The page's calls, with a computer at work that writes its status whenever it still may: before each of them. */
  const meanwhile = (store: Memory, over: Partial<Cloud> = {}) => {
    const cloud = cloudOf(store, over);
    const says = () => store.docs.has("users/anna/computers/c0") && store.put("users/anna/computers/c0/status/now", { up: true });
    const { commit, remove } = cloud;
    cloud.commit = async (writes) => (says(), commit(writes));
    cloud.remove = async (path) => (says(), remove(path));
    return cloud;
  };
  const filled = () => {
    const store = new Memory();
    store.put("users/anna/computers/c0", { account: "computer-1" });
    for (const path of ["status/now", "questions/q0", "questions/q4", "gone/b1"]) store.put(`users/anna/computers/c0/${path}`, {});
    return store;
  };

  it.each([
    ["removing one computer", (cloud: Cloud) => removeComputer(cloud, "anna", "c0")],
    ["deleting everything", (cloud: Cloud) => deleteEverything(cloud, "anna")],
  ])("%s leaves nothing of a computer that writes in between", async (_what, run) => {
    const store = filled();
    await run(meanwhile(store));
    expect([...store.docs.keys()]).toEqual([]);
  });

  it("deletes the removals too when a run broke off before them, and never says it is done while they are there", async () => {
    const store = filled();
    let broken = true;
    let account = true;
    const cloud = cloudOf(store, {
      deleteAccount: async () => void (account = false),
      remove: async (path) => {
        if (broken) throw new Error("the network went");
        store.remove(path);
      },
    });
    await expect(deleteEverything(cloud, "anna")).rejects.toThrow();
    expect([[...store.docs.keys()], account]).toEqual([["users/anna/computers/c0/gone/b1"], true]);
    broken = false;
    await deleteEverything(cloud, "anna");
    expect([[...store.docs.keys()], account]).toEqual([[], false]);
  });

  it("marks a removed computer's row among the turns in the write that takes its place, also one that came in between", async () => {
    const store = filled();
    const row = { place: "c0", no: 0, at: 1, has: { codex: 2 }, wants: { codex: 2 }, hand: [] };
    const cloud = cloudOf(store);
    const { commit } = cloud;
    let tries = 0;
    cloud.commit = async (writes) => {
      // As the rules do it: the place doesn't go while its row stands unmarked.
      if (tries++ === 0) store.put("users/anna/turns/now", { n: 1, lost: 0, rows: { "computer-1": row } });
      const rows = store.docs.get("users/anna/turns/now")?.data["rows"] ?? {};
      if (rows["computer-1"] && !rows["computer-1"].gone && !writes.some((w) => "merge" in w && w.stamps.includes("rows.computer-1.gone"))) throw Object.assign(new Error("refused"), { code: "permission-denied" });
      return commit(writes);
    };
    await removeComputer(cloud, "anna", "c0");
    expect(tries).toBe(2);
    expect([...store.docs.keys()]).toEqual(["users/anna/turns/now"]);
    expect(store.data("users/anna/turns/now")).toMatchObject({ left: "computer-1", rows: { "computer-1": { ...row, gone: expect.any(String) } } });
    await deleteEverything(cloud, "anna");
    expect([...store.docs.keys()]).toEqual([]);
  });

  it("gives a place to the next computer without the last one's removals", async () => {
    const c = computer();
    const browser = await anna();
    const pending = await browser.code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    c.store.put("users/anna/computers/c0/gone/b1", {});
    await c.home.enter(pending.code);
    await c.home.answer(true);
    const read = await readAnswer(pending, browser.pair, c.store.data(`joins/${pending.join}`), Date.now());
    expect(await closeJoin(cloudOf(c.store), "anna", pending, read, [])).toMatchObject({ slot: "c0" });
    expect([...c.store.docs.keys()].filter((path) => path.includes("/gone/"))).toEqual([]);
  });

  it("does the same on the computer's own Leave, and stays joined across a restart until then", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await c.home.stop();
    const again = computer({ fetch: c.net.fetch }, c.store);
    await again.home.start();
    expect(again.home.status()).toMatchObject({ state: "joined", account: "anna@example.com" });
    await asked(again, browser, at, "q0");
    expect(again.programs.asked).toEqual([QUESTION]);
    expect(await again.home.leave()).toMatchObject({ state: "off", browsers: 0 });
    forgotten(at.computer.key);
    expect(c.store.data(`${at.at}/status/now`)["up"]).toBe(false);
  });

  it("stays with the project it joined, whatever the page's address serves afterwards", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    await c.home.stop();
    // The address has gone to somebody else, or the setting names another: it serves their project, and must not be asked.
    const read: string[] = [];
    const theirs = (async (input: any, init?: any) => {
      if (!String(input).endsWith("/__/firebase/init.json")) return c.net.fetch(input, init);
      read.push(String(input));
      return new Response(JSON.stringify({ apiKey: "their-key", projectId: "their-project" }), { headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch;
    for (const page of [PAGE, "https://somewhere-else.example"]) {
      const again = computer({ fetch: theirs, page: () => page }, c.store);
      await again.home.start();
      await asked(again, browser, at, page === PAGE ? "q0" : "q1");
      expect(again.programs.asked).toEqual([QUESTION]);
      await again.home.stop();
    }
    expect(read).toEqual([]);
  });
});

describe("the page's places", () => {
  it("has ten computers and five questions", () => {
    const pending = { join: "j" };
    const held = Array.from({ length: 10 }, (_, i) => ({ id: `x${i}`, slot: `c${i}` }));
    expect(grantFor(pending, { id: "new", system: "mac" }, held)).toBeNull();
    expect(grantFor(pending, { id: "new", system: "mac" }, held.slice(1))!.slot).toBe("c0");
    const now = 1_000_000_000;
    const full = (status: string, age: number) => Array.from({ length: 5 }, (_, i) => ({ id: `q${i}`, status, askedAt: now - age + i }));
    expect(questionSlot([], now)).toBe("q0");
    expect(questionSlot(full("open", 60_000), now)).toBeNull();
    expect(questionSlot(full("done", 60_000), now)).toBe("q0");
    expect(questionSlot(full("open", 11 * 60_000), now)).toBe("q0");
  });
});

describe("/api/home", () => {
  const app = (operator: boolean, c = computer()) => {
    const server = Fastify();
    registerHomeRoutes(server, c.home, async () => operator);
    return server;
  };

  it("answers the owner of this machine only", async () => {
    const server = app(false);
    for (const [method, url] of [["GET", "/api/home"], ["POST", "/api/home/code"], ["POST", "/api/home/answer"], ["POST", "/api/home/leave"]] as const) {
      expect((await server.inject({ method, url, ...(method === "POST" ? { payload: {} } : {}) })).statusCode, url).toBe(403);
    }
  });

  it("takes JSON only, so a form elsewhere can't post a code here", async () => {
    const server = app(true);
    for (const url of ["/api/home/code", "/api/home/answer", "/api/home/leave"]) {
      expect((await server.inject({ method: "POST", url, headers: { "content-type": "text/plain" }, payload: "code=ABCDE12345" })).statusCode, url).toBe(415);
    }
    expect((await server.inject({ method: "POST", url: "/api/home/code", payload: { code: 5 } })).statusCode).toBe(400);
    for (const payload of [{ yes: "true" }, { yes: true, name: 5 }, { yes: true, name: "x".repeat(41) }]) {
      expect((await server.inject({ method: "POST", url: "/api/home/answer", payload })).statusCode).toBe(400);
    }
  });

  it("joins after a yes in the computer's own window, which names who asks; where none can be shown, the page's own press is enough", async () => {
    const asked: Question[] = [];
    let answer = async () => false;
    let there = true;
    const kept: string[] = [];
    const presses = new Presses({ record: (event) => kept.push(event.msg), token: "MADEUP-token", owner: async () => false, farEnd: ONE_ACCOUNT, window: { able: async () => there, ask: (question) => (asked.push(question), answer()) } });
    const c = computer();
    const server = Fastify();
    registerHomeRoutes(server, c.home, async () => true, (request, question, gone) => presses.press(request, question, gone));
    injectAsOnPort(server);
    const post = (url: string, payload: object, headers: object = FROM_THE_PAGE) => server.inject({ method: "POST", url: `/api/home/${url}`, headers: { ...headers, authorization: "Bearer MADEUP-token" }, payload });
    const ask = async () => {
      const pending = await (await anna()).code();
      c.store.put(`joins/${pending.join}`, pending.doc);
      return post("code", { code: showCode(pending.code) });
    };
    for (const url of ["code", "answer", "remove", "leave"]) expect((await post(url, { code: "x", yes: true, browser: "x" }, {})).json(), url).toMatchObject({ no: "page" });
    expect((await ask()).json()).toMatchObject({ state: "confirm" });
    expect((await post("answer", { yes: true, asked: c.home.status().asked })).json()).toMatchObject({ error: "forbidden", no: "declined" });
    expect(asked).toEqual([{ what: "the shared page's account", text: expect.stringMatching(/^Let anna@example\.com use this computer from the shared page\? It was asked by .+\.$/), yes: "Allow", orWithout: true }]);
    expect(c.home.status().state).toBe("confirm");
    expect(kept.join()).toMatch(/not agreed \(declined\)/);
    expect(kept.join()).not.toContain("anna");
    // Taken back while the window waits: the yes was for something that is gone.
    answer = async () => (await c.home.answer(false), true);
    expect((await post("answer", { yes: true, asked: c.home.status().asked })).statusCode).toBe(409);
    expect(c.home.status().state).toBe("off");
    // Another asking of the same account and browser slipped in while the window waits: the yes was for the first.
    await ask();
    const first = c.home.status().asked;
    answer = async () => (await c.home.answer(false), await ask(), true);
    expect((await post("answer", { yes: true, asked: first })).json()).toMatchObject({ error: "changed" });
    expect(c.home.status().state).toBe("confirm");
    expect(c.home.status().asked).not.toBe(first);
    // And before the press: the page still showed the first, or names none. No window opens for that.
    const before = asked.length;
    for (const said of [first, undefined]) expect((await post("answer", { yes: true, asked: said })).json()).toMatchObject({ error: "changed" });
    expect(asked).toHaveLength(before);
    // A no needs no press at all, and a yes no window on a computer that can show none.
    there = false;
    await ask();
    expect((await post("answer", { yes: false }, {})).json()).toMatchObject({ state: "off" });
    expect((await ask()).json()).toMatchObject({ state: "confirm" });
    expect((await post("answer", { yes: true, asked: c.home.status().asked })).json()).toMatchObject({ state: "adding" });
    expect(asked).toHaveLength(before);
    await server.close();
  });

  it("goes from a code to joining, with the name", async () => {
    const c = computer();
    const server = app(true, c);
    const pending = await (await anna()).code();
    c.store.put(`joins/${pending.join}`, pending.doc);
    const code = await server.inject({ method: "POST", url: "/api/home/code", payload: { code: showCode(pending.code) } });
    expect(code.json()).toMatchObject({ state: "confirm", account: "anna@example.com", name: "Mac" });
    const yes = await server.inject({ method: "POST", url: "/api/home/answer", payload: { yes: true, name: "Desk" } });
    expect(yes.json()).toMatchObject({ state: "adding", name: "Desk" });
    expect(yes.headers["cache-control"]).toBe("no-store");
    expect((await server.inject({ method: "POST", url: "/api/home/leave", payload: {} })).json()).toMatchObject({ state: "off" });
  });
});

describe("the setting", () => {
  it("is https only, and a new computer has none", () => {
    expect(parseConfig(firstConfigText("this-computer")).home).toBeUndefined();
    expect(parseConfig(`${firstConfigText("this-computer")}home:\n  page: https://page.test\n`).home).toEqual({ page: "https://page.test" });
    expect(() => parseConfig(`${firstConfigText("this-computer")}home:\n  page: http://page.test\n`)).toThrow();
  });
});

/** The page's calls (sdk.js) over the same database in memory, holding the two rules this code acts on: a count, and a code's rest. */
function pageOf(store: Memory, uid: string) {
  let told: (user: { uid: string; email: string } | null) => void = () => {};
  const rows = (collection: string) =>
    [...store.docs].filter(([p]) => p.startsWith(`${collection}/`) && p.split("/").length === collection.split("/").length + 1).map(([p, d]) => ({ id: p.split("/").at(-1)!, ...structuredClone(d.data) }));
  const listen = <T>(read: () => T, next: (value: T) => void) => {
    let sent: string | undefined;
    const heard = () => {
      const value = read();
      const now = JSON.stringify(value);
      if (now === sent) return;
      sent = now;
      next(value);
    };
    store.listeners.add(heard);
    queueMicrotask(heard);
    return () => void store.listeners.delete(heard);
  };
  const state = { reauths: 0, deleted: false, refuseCodes: false, looks: [] as string[] };
  return {
    state,
    onUser: (next: typeof told) => {
      told = next;
      queueMicrotask(() => next({ uid, email: `${uid}@example.com` }));
      return () => {};
    },
    signIn: async () => told({ uid, email: `${uid}@example.com` }),
    signOut: async () => told(null),
    reauth: async () => void (state.reauths += 1),
    deleteUser: async () => {
      state.deleted = true;
      told(null);
    },
    get: async (path: string) => structuredClone(store.docs.get(path)?.data ?? null),
    list: async (path: string) => rows(path),
    oldest: async (path: string) => (state.looks.push(path), rows(path).sort((a: any, b: any) => Date.parse(a.askedAt) - Date.parse(b.askedAt))[0] ?? null),
    joinsOf: async (owner: string) => rows("joins").filter((join: any) => join.owner === owner),
    watchDoc: (path: string, next: (doc: any) => void) => listen(() => structuredClone(store.docs.get(path)?.data ?? null), next),
    watch: (path: string, next: (docs: any[]) => void) => listen(() => rows(path), next),
    commit: async (writes: any[]) => {
      const refused = () => Object.assign(new Error("refused"), { code: "permission-denied" });
      if (state.refuseCodes && writes.some((w) => w.set?.endsWith("/limits/code"))) throw refused();
      // Only what is there can be changed, and only a question that is open can be cancelled.
      if (writes.some((w) => w.merge && (!store.docs.has(w.merge) || (w.data.status === "cancelled" && (store.data(w.merge)["status"] !== "open" || store.data(w.merge)["question"].iv !== w.data["question.iv"]))))) throw refused();
      const stamp = store.stamp();
      for (const write of writes) {
        if ("remove" in write) {
          store.remove(write.remove);
          continue;
        }
        const path = write.set ?? write.merge;
        // The cancelled question's name is there already, and stays.
        const { "question.iv": _named, ...written } = write.data;
        const fields = { ...(write.merge ? store.data(path) : {}), ...written };
        for (const field of write.stamps) fields[field] = stamp;
        store.put(path, fields);
      }
    },
    remove: async (path: string) => store.remove(path),
    time: async () => store.now(),
  };
}

/** A tab's worth of the browser's own store. */
const mapStore = () => {
  const held = new Map<string, unknown>();
  return { get: async (key: string) => held.get(key), set: async (key: string, value: unknown) => void held.set(key, value), del: async (key: string) => void held.delete(key) };
};

describe("the page's own connection with this computer's half", () => {
  const open = async () => {
    const c = computer();
    const fb = pageOf(c.store, "anna");
    const store = mapStore();
    const page = pageCloud({ fb, kept: keyStore(store), data: { system: "mac", canSeal: true, packages: {} }, later: () => {} });
    await page.ready;
    const screen = () => screenOf(page.data, page.ui, page.now());
    const see = (name: string) => until(() => screen() === name);
    return { c, fb, store, page, screen, see };
  };
  const join = async (t: Awaited<ReturnType<typeof open>>) => {
    await t.page.do("newCode");
    expect(t.screen()).toBe("code");
    expect((await t.c.home.enter(t.page.data.join.code)).state).toBe("confirm");
    await t.c.home.answer(true);
    await t.see("word");
    expect(t.page.data.join.ask.word).toBe(t.c.home.status().word);
    await t.page.do("sameWord");
    // The computer answers "are you there" at most every five seconds, so this may take that long.
    await vi.waitFor(() => expect(t.page.data.computers[0]?.there).toBe("yes"), { timeout: 10_000 });
    await t.see("connected");
  };

  it("goes from a code to an answer and to nothing left", async () => {
    const t = await open();
    await t.see("add-computer");
    await join(t);
    expect(t.page.data.computers).toMatchObject([{ slot: "c0", known: true, name: "Mac", ready: "Antigravity" }]);
    expect([...t.c.store.docs.keys()].filter((p) => p.startsWith("joins/"))).toEqual([]);

    await t.page.do("ask", { text: QUESTION });
    await t.see("answer");
    expect(t.page.data.question).toMatchObject({ text: QUESTION, answer: ANSWER, by: "Antigravity" });
    expect(t.c.programs.asked).toEqual([QUESTION]);
    expect(t.c.store.data("users/anna/limits/questions")).toMatchObject({ count: 1, last: "c0/q0" });
    expect(JSON.stringify([...t.c.store.docs.values()])).not.toMatch(/high tide|harbour|anna@/);

    await t.page.do("clear");
    await t.page.do("ask", { text: QUESTION });
    await t.see("answer");
    expect(t.c.store.data("users/anna/limits/questions")).toMatchObject({ count: 2, last: "c0/q1" });

    await t.page.do("deleteAll");
    expect([t.fb.state.reauths, t.fb.state.deleted]).toEqual([1, true]);
    await t.see("signed-out");
    expect([...t.c.store.docs.keys()]).toEqual([]);
    await until(() => t.c.home.status().state === "off");
    expect(await t.store.get("computers anna")).toBeUndefined();
  }, 30_000);

  it("lists who may ask and removes one by itself, and a browser removed on the computer is told it can't ask", async () => {
    const t = await open();
    await join(t);
    const [held] = t.page.data.computers;
    const phone = await browserOf("anna", "anna@example.com", "Safari on iPhone");
    await joined(t.c, phone, { mac: 1, windows: 0, linux: 0 }, [{ id: held!.id, slot: held!.slot }]);
    await vi.waitFor(() => expect(t.page.data.browsers).toHaveLength(2), { timeout: 10_000 });
    expect(t.page.data.browsers.map((b: any) => [b.name, b.mine])).toEqual([["A browser", true], ["Safari on iPhone", false]]);

    t.page.ui.page = "computers";
    t.page.ui.removingBrowser = 1;
    expect(t.screen()).toBe("remove-browser");
    await t.page.do("confirmRemoveBrowser");
    expect(t.page.data.browsers.map((b: any) => b.name)).toEqual(["A browser"]);
    expect(t.screen()).toBe("computers");
    await until(() => t.c.home.status().browsers === 1);
    expect(t.c.home.status().list!.map((b) => b.name)).toEqual(["A browser"]);

    t.page.ui.page = "home";
    await t.c.home.removeBrowser(t.c.home.status().list![0]!.id);
    await t.see("new-browser");

    // Loaded again, in either half, it knows that before it shows anything: otherwise each half would send it to the other, without end.
    const fb = pageOf(t.c.store, "anna");
    const { watchDoc } = fb;
    // A computer's own word comes a moment after the list of computers, as it does from a real database.
    fb.watchDoc = (path, next) => {
      let stop = () => {};
      const timer = setTimeout(() => (stop = watchDoc(path, next)), 50);
      return () => void (clearTimeout(timer), stop());
    };
    const again = pageCloud({ fb, kept: keyStore(t.store), data: { system: "mac", canSeal: true, packages: {} }, later: () => {} });
    await again.ready;
    expect(screenOf(again.data, again.ui, again.now())).toBe("new-browser");
    again.stop();
    // A computer taken out of the list before it said a word holds nothing up.
    fb.watchDoc = () => () => void 0;
    const last = pageCloud({ fb, kept: keyStore(t.store), data: { system: "mac", canSeal: true, packages: {} }, later: () => {} });
    await until(() => last.data.computers.length === 1);
    t.page.ui.removing = 0;
    await t.page.do("confirmRemove");
    await last.ready;
    expect(last.data.computers).toEqual([]);
    last.stop();
  }, 40_000);

  it("asks about the word after the computer's yes, and until then keeps nothing, adds nothing and can ask nothing", async () => {
    const t = await open();
    await t.page.do("newCode");
    await t.c.home.enter(t.page.data.join.code);
    expect(t.c.home.status().word).toBeUndefined();
    await t.c.home.answer(true);
    await t.see("word");
    const { name, word } = t.page.data.join.ask;
    expect([name, WORDS.includes(word), t.c.home.status()]).toEqual(["Mac", true, expect.objectContaining({ state: "adding", word })]);
    await t.page.do("ask", { text: QUESTION });
    expect([...t.c.store.docs.keys()].filter((p) => p.startsWith("users/anna/computers/"))).toEqual([]);
    expect(await t.store.get("computers anna")).toBeUndefined();

    await t.page.do("sameWord");
    expect([...t.c.store.docs.keys()].filter((p) => p.startsWith("joins/"))).toEqual([]);
    await until(() => t.c.home.status().state === "joined");
    expect(t.c.home.status().word).toBeUndefined();
  }, 30_000);

  it("adds nothing of a computer somebody else typed the code on: the person's own shows no word, and they say no", async () => {
    const t = await open();
    const other = mkdtempSync(`${tmpdir()}/ob-home-other-`);
    const theirs = computer({ dir: other }, t.c.store, "computer-b");
    await t.page.do("newCode");
    const code = t.page.data.join.code;
    await theirs.home.enter(code);
    await theirs.home.answer(true);
    await t.see("word");
    expect((await t.c.home.enter(code)).message).toMatch(/has been used/);
    expect(t.c.home.status().word).toBeUndefined();

    await t.page.do("otherWord");
    expect([t.screen(), t.page.data.join.answer]).toEqual(["not-added", "word"]);
    expect([t.page.data.computers, [...t.c.store.docs.keys()].filter((p) => p.startsWith("users/anna/computers/") || p.startsWith("joins/"))]).toEqual([[], []]);
    expect(await t.store.get("computers anna")).toBeUndefined();
    await theirs.home.stop();
    rmSync(other, { recursive: true, force: true });
  }, 30_000);

  it("takes a new browser off a computer already in the list when it says no to the word", async () => {
    const t = await open();
    await join(t);
    const phone = pageCloud({ fb: pageOf(t.c.store, "anna"), kept: keyStore(mapStore()), data: { system: "phone", canSeal: true, packages: {} }, later: () => {} });
    await phone.ready;
    await until(() => phone.data.computers.length === 1);
    await phone.do("newCode");
    await t.c.home.enter(phone.data.join.code);
    await t.c.home.answer(true);
    await until(() => !!phone.data.join?.ask);
    // The computer's own yes let it in already.
    expect(t.c.home.status().browsers).toBe(2);
    await phone.do("otherWord");
    expect(phone.data.join).toMatchObject({ answer: "word", listed: "taken" });
    await until(() => t.c.home.status().browsers === 1);
    expect([...t.c.store.docs.keys()].filter((p) => p.startsWith("joins/"))).toEqual([]);
    phone.stop();
  }, 30_000);

  /** A second browser at the point of being asked about the word of a computer that is in the list already. */
  const secondAsked = async (t: Awaited<ReturnType<typeof open>>, over: Partial<{ commit: (writes: any[]) => Promise<void> }> = {}) => {
    const fb = pageOf(t.c.store, "anna");
    const commit = fb.commit.bind(fb);
    if (over.commit) fb.commit = (async (writes: any[]) => (writes.some((w) => String(w.set ?? "").includes("/gone/")) ? over.commit!(writes) : commit(writes))) as typeof fb.commit;
    const clock = { ahead: 0 };
    const phone = pageCloud({ fb, kept: keyStore(mapStore()), data: { system: "phone", canSeal: true, packages: {} }, clock: () => Date.now() + clock.ahead, later: () => {} });
    await phone.ready;
    await until(() => phone.data.computers.length === 1);
    await phone.do("newCode");
    await t.c.home.enter(phone.data.join.code);
    await t.c.home.answer(true);
    await until(() => !!phone.data.join?.ask);
    return { phone, clock };
  };

  it("still takes a no for a computer in the list when the time to add is over", async () => {
    const t = await open();
    await join(t);
    const { phone, clock } = await secondAsked(t);
    clock.ahead = ADD_WITHIN_MS;
    phone.tick();
    await until(() => ![...t.c.store.docs.keys()].some((p) => p.startsWith("joins/")));
    expect(screenOf(phone.data, phone.ui, phone.now())).toBe("word-late");
    phone.tick();
    await phone.do("otherWord");
    expect(phone.data.join).toMatchObject({ answer: "word", listed: "taken" });
    expect(phone.data.notice).toBeNull();
    await until(() => t.c.home.status().browsers === 1);
    phone.stop();
  }, 30_000);

  it("says a browser was taken off only once that is written, and says when it was refused", async () => {
    const t = await open();
    await join(t);
    let refuse: () => void = () => {};
    const held = new Promise<void>((_, reject) => (refuse = () => reject(Object.assign(new Error("no"), { code: "permission-denied" }))));
    const { phone } = await secondAsked(t, { commit: () => held });
    const pressed = phone.do("otherWord");
    expect(phone.data.join).toMatchObject({ answer: "word", listed: "taking" });
    refuse();
    await pressed;
    expect(phone.data.join).toMatchObject({ answer: "word", listed: "refused" });
    expect(t.c.home.status().browsers).toBe(2);
    phone.stop();
  }, 30_000);

  it("stops asking about the word when the computer has stopped waiting, and takes no yes after that", async () => {
    const c = computer();
    const fb = pageOf(c.store, "anna");
    const clock = { ahead: 0 };
    const page = pageCloud({ fb, kept: keyStore(mapStore()), data: { system: "mac", canSeal: true, packages: {} }, clock: () => Date.now() + clock.ahead, later: () => {} });
    await page.ready;
    await page.do("newCode");
    await c.home.enter(page.data.join.code);
    await c.home.answer(true);
    await until(() => !!page.data.join?.ask);
    clock.ahead = ADD_WITHIN_MS;
    expect(screenOf(page.data, page.ui, page.now())).toBe("code-expired");
    await page.do("sameWord");
    expect([...c.store.docs.keys()].filter((p) => p.startsWith("users/anna/computers/"))).toEqual([]);
    page.tick();
    await until(() => ![...c.store.docs.keys()].some((p) => p.startsWith("joins/")));
    expect(page.data.join.ask).toBeDefined();
    page.stop();
  }, 30_000);

  it("says to wait when a code was asked for too soon, and shows none", async () => {
    const t = await open();
    t.fb.state.refuseCodes = true;
    await t.page.do("newCode");
    expect(t.page.data.notice).toBe(NOTICES.codeSoon);
    expect(t.page.data.join).toBeNull();
  }, 30_000);

  it("stays on its own half until the sign-out is done: the other half's page would cut it off", async () => {
    const t = await open();
    await join(t);
    t.page.ui.page = "computers";
    const halves: string[] = [];
    t.page.subscribe(() => halves.push(sideOf(t.screen())));
    const signOut = t.fb.signOut;
    t.fb.signOut = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await signOut();
    };
    await t.page.do("signOut");
    expect(t.screen()).toBe("signed-out");
    expect(halves.length).toBeGreaterThan(1);
    expect(halves).not.toContain("ask");
  }, 30_000);

  it("leaves nothing one person typed in the tab for whoever signs in there next", async () => {
    const c = computer();
    const tab = new Map<string, string>();
    const session = { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => void tab.set(k, v) };
    const opened = async (uid: string) => {
      const fb = pageOf(c.store, uid);
      const page = pageCloud({ fb, kept: keyStore(mapStore()), session, data: { system: "mac", canSeal: true, packages: {} }, later: () => {} });
      await page.ready;
      return page;
    };
    // Signed out: what was typed goes with the person.
    const anna = await opened("anna");
    anna.ui.draft = "what anna was about to ask";
    anna.keep();
    expect(tab.get("onebrowser")).toContain("about to ask");
    await anna.do("signOut");
    expect(anna.ui.draft).toBe("");
    expect(tab.get("onebrowser")).not.toContain("anna");
    anna.stop();
    // Never signed out in this tab, and somebody else is signed in when it is loaded again.
    tab.set("onebrowser", JSON.stringify({ uid: "anna", ui: { page: "home", draft: "what anna was about to ask", asked: true }, asked: { slot: "c0", id: "q0", nonce: "n", text: "what anna asked", at: Date.now() }, downloadedAt: 5 }));
    const ben = await opened("ben");
    expect([ben.ui.draft, ben.ui.asked, ben.data.question, ben.data.downloadedAt]).toEqual(["", false, null, null]);
    expect(tab.get("onebrowser")).not.toContain("anna");
    ben.stop();
    // The same person loading it again keeps what was theirs.
    tab.set("onebrowser", JSON.stringify({ uid: "ben", ui: { page: "home", draft: "ben's own" }, asked: null, downloadedAt: null }));
    const again = await opened("ben");
    expect(again.ui.draft).toBe("ben's own");
    again.stop();
  }, 30_000);

  it("takes the join away when the code is cancelled", async () => {
    const t = await open();
    await t.page.do("newCode");
    expect([...t.c.store.docs.keys()].filter((p) => p.startsWith("joins/"))).toHaveLength(1);
    await t.page.do("stopCode");
    expect([...t.c.store.docs.keys()].filter((p) => p.startsWith("joins/"))).toEqual([]);
  }, 30_000);
});

/** The status write answered with the cloud's time, as the real database answers every write. */
const tellsTime = (store: Memory) => {
  const real = store.commit.bind(store);
  store.commit = async (path, data, options) => {
    const written = await real(path, data, options);
    return written && path.endsWith("/status/now") ? { updateTime: new Date().toISOString() } : written;
  };
};

describe("the page where this device's clock is off", () => {
  const open = async (off: number) => {
    const c = computer();
    tellsTime(c.store);
    const store = mapStore();
    const clock = { ahead: off };
    const page = pageCloud({ fb: pageOf(c.store, "anna"), kept: keyStore(store), data: { system: "mac", canSeal: true, packages: {} }, clock: () => Date.now() + clock.ahead, later: () => {} });
    await page.ready;
    await page.do("newCode");
    await c.home.enter(page.data.join.code);
    await c.home.answer(true);
    await until(() => !!page.data.join?.ask);
    await page.do("sameWord");
    await vi.waitFor(() => expect(page.data.computers[0]?.there).toBe("yes"), { timeout: 10_000 });
    return { c, store, page };
  };
  const done = (page: any) => vi.waitFor(() => expect(page.data.question?.status).not.toBe("open"), { timeout: 10_000 });

  it.each([[-20 * 60_000], [20 * 60_000]])("seals the first question by the cloud's stamp on the pairing (%i ms off)", async (off) => {
    const t = await open(off);
    await t.page.do("ask", { text: QUESTION });
    await done(t.page);
    expect(t.page.data.question?.answer).toBe(ANSWER);
  }, 30_000);

  it.each([[-2 * 86_400_000], [2 * 86_400_000]])("takes no correction of over a day, and says its clock is off (%i ms)", async (off) => {
    const t = await open(off);
    await t.page.do("ask", { text: QUESTION });
    await done(t.page);
    expect(t.page.data.question?.message).toBe("This device's clock seems to be off. Set it to the right time and ask again.");
    expect(t.c.programs.asked).toEqual([]);
  }, 30_000);

  it("knowing no stamp yet, is told its clock is off, and the next try is sealed right", async () => {
    const t = await open(-20 * 60_000);
    await t.store.del("ahead anna");
    await t.page.do("ask", { text: QUESTION });
    await done(t.page);
    expect(t.page.data.question?.message).toBe("This device's clock seems to be off. Set it to the right time and ask again.");
    expect(t.c.programs.asked).toEqual([]);
    await t.page.do("retry");
    await done(t.page);
    expect(t.page.data.question?.answer).toBe(ANSWER);
  }, 30_000);
});

describe("the page and what is a day old", () => {
  const HOUR = 3_600_000;
  const session = () => {
    const held = new Map<string, string>();
    return { held, getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value) };
  };
  const open = async () => {
    const c = computer();
    const fb = pageOf(c.store, "anna");
    const store = mapStore();
    const tab = session();
    const clock = { ahead: 0 };
    const look = async () => {
      const page = pageCloud({ fb, kept: keyStore(store), session: tab, data: { system: "mac", canSeal: true, packages: {} }, clock: () => Date.now() + clock.ahead, later: () => {} });
      await page.ready;
      return page;
    };
    const page = await look();
    await page.do("newCode");
    await c.home.enter(page.data.join.code);
    await c.home.answer(true);
    await until(() => !!page.data.join?.ask);
    await page.do("sameWord");
    await vi.waitFor(() => expect(page.data.computers[0]?.there).toBe("yes"), { timeout: 10_000 });
    return { c, fb, tab, clock, page, look, place: `users/anna/computers/${page.data.computers[0].slot}` };
  };

  it("deletes it on every computer when the page is opened, also one that is off", async () => {
    const t = await open();
    t.page.stop();
    await t.c.home.stop();
    const paths = [25 * HOUR, 23 * HOUR].map((ago, i) => {
      const path = `${t.place}/questions/q${i}`;
      t.c.store.put(path, { status: "open", askedAt: new Date(Date.now() - ago).toISOString() });
      return path;
    });
    await t.look();
    await until(() => !t.c.store.docs.has(paths[0]!));
    expect(t.c.store.docs.has(paths[1]!)).toBe(true);
  });

  it("looks again only when something can have become due, and remembers nothing it couldn't delete", async () => {
    const t = await open();
    t.page.stop();
    await t.c.home.stop();
    const path = `${t.place}/questions/q0`;
    t.c.store.put(path, { status: "done", askedAt: new Date(Date.now() - 23 * HOUR).toISOString() });
    const looks = () => t.fb.state.looks.length;
    const visit = async (after: number) => {
      t.clock.ahead = after;
      const page = await t.look();
      for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
      page.stop();
    };
    await visit(0);
    expect(looks()).toBe(1);
    await visit(HOUR / 2);
    expect(looks()).toBe(1);
    const remove = t.fb.remove;
    t.fb.remove = async () => {
      throw new Error("no");
    };
    await visit(2 * HOUR);
    expect([looks(), t.c.store.docs.has(path)]).toEqual([2, true]);
    t.fb.remove = remove;
    await visit(2 * HOUR);
    expect(t.c.store.docs.has(path)).toBe(false);
    // Nothing left: not before a day from now.
    const after = looks();
    await visit(20 * HOUR);
    expect(looks()).toBe(after);
    await visit(27 * HOUR);
    expect(looks()).toBe(after + 1);
  });

  it("shows and keeps nothing a day old, even when it can't be deleted", async () => {
    const t = await open();
    await t.page.do("ask", { text: QUESTION });
    await vi.waitFor(() => expect(t.page.data.question?.status).toBe("done"), { timeout: 10_000 });
    t.fb.remove = async () => {
      throw new Error("no");
    };
    t.clock.ahead = QUESTION_KEPT_MS - HOUR;
    t.page.tick();
    expect(t.page.data.question?.answer).toBe(ANSWER);
    // The same tab, come back to after the day is over.
    t.page.stop();
    t.clock.ahead = QUESTION_KEPT_MS;
    const again = await t.look();
    again.tick();
    expect(again.data.question).toBeNull();
    expect([...t.tab.held.values()].join()).not.toContain(QUESTION);
  });

  it("takes it out of the box it was typed in too", async () => {
    const t = await open();
    t.page.ui.draft = ` ${QUESTION}`;
    await t.page.do("ask", { text: QUESTION });
    t.clock.ahead = QUESTION_KEPT_MS;
    t.page.tick();
    expect([...t.tab.held.values()].join()).not.toContain(QUESTION);
  });
});

describe("a question, when the page is left or it is cancelled early", () => {
  const NEVER = new Promise<never>(() => {});
  const QUESTIONS = "users/anna/computers/c0/questions";
  /** One tab of one browser that has joined; `load` is that tab loaded again, which ends whatever the page before was doing. */
  const open = async () => {
    const c = computer();
    const tab = new Map<string, string>();
    const session = { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => void tab.set(key, value) };
    const store = mapStore();
    const load = async () => {
      const fb = pageOf(c.store, "anna");
      const page = pageCloud({ fb, kept: keyStore(store), session, data: { system: "mac", canSeal: true, packages: {} }, later: () => {} });
      await page.ready;
      return { fb, page, screen: () => screenOf(page.data, page.ui, page.now()) };
    };
    const t = await load();
    await t.page.do("newCode");
    await c.home.enter(t.page.data.join.code);
    await c.home.answer(true);
    await until(() => !!t.page.data.join?.ask);
    await t.page.do("sameWord");
    await vi.waitFor(() => expect(t.page.data.computers[0]?.there).toBe("yes"), { timeout: 10_000 });
    return { c, load, ...t };
  };
  const isQuestion = (writes: any[]) => writes.some((w) => w.set?.includes("/questions/"));

  it("shows the answer though the page was left before it heard that the question was written", async () => {
    const t = await open();
    const { commit } = t.fb;
    t.fb.commit = async (writes) => (await commit(writes), isQuestion(writes) ? NEVER : undefined);
    void t.page.do("ask", { text: QUESTION });
    await until(() => t.c.store.docs.get(`${QUESTIONS}/q0`)?.data["status"] === "done");
    t.page.stop();
    const again = await t.load();
    await until(() => again.screen() === "answer");
    expect(again.page.data.question).toMatchObject({ text: QUESTION, answer: ANSWER });
    again.page.stop();
  }, 30_000);

  it.each([
    ["before it was sealed", (fb: any) => void (fb.list = () => NEVER)],
    ["before it was written", (fb: any) => void (fb.commit = () => NEVER)],
  ])("says that it didn't get out when the page was left %s, and sends it on Try again", async (_when, hold) => {
    const t = await open();
    hold(t.fb);
    void t.page.do("ask", { text: QUESTION });
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(t.screen()).toBe("asking");
    t.page.stop();
    const again = await t.load();
    await until(() => again.screen() === "no-answer");
    expect(again.page.data.question).toMatchObject({ text: QUESTION, message: "Your question didn't get out. Try again." });
    expect(t.c.programs.asked).toEqual([]);
    await again.page.do("retry");
    await until(() => again.screen() === "answer");
    expect(t.c.programs.asked).toEqual([QUESTION]);
    again.page.stop();
  }, 30_000);

  it("takes that back when the question turns up a moment later", async () => {
    const t = await open();
    const { commit } = t.fb;
    let late: (() => Promise<void>) | undefined;
    t.fb.commit = (writes) => (isQuestion(writes) ? ((late = () => commit(writes)), NEVER) : commit(writes));
    void t.page.do("ask", { text: QUESTION });
    await until(() => late !== undefined);
    t.page.stop();
    const again = await t.load();
    await until(() => again.screen() === "no-answer");
    await late!();
    await until(() => again.screen() === "answer");
    again.page.stop();
  }, 30_000);

  it("says so too when the database fails it, and doesn't go on as if it were being answered", async () => {
    const t = await open();
    t.fb.commit = async () => {
      throw new Error("no");
    };
    await t.page.do("ask", { text: QUESTION });
    expect([t.screen(), t.page.data.question?.message]).toEqual(["no-answer", "Your question didn't get out. Try again."]);
    t.page.stop();
  }, 30_000);

  /** The database's own order: one page's writes go out one after another, each once the last is through; the first waits for `through`. `asked` ends once a question is on its way. */
  const inOrder = (fb: any) => {
    const { commit } = fb;
    let through = () => {};
    let questions = 0;
    let last: Promise<unknown> = new Promise<void>((resolve) => (through = resolve));
    fb.commit = (writes: any[]) => {
      if (isQuestion(writes)) questions += 1;
      const done = last.then(() => commit(writes));
      last = done.catch(() => {});
      return done;
    };
    return { through: () => through(), asked: () => until(() => questions > 0) };
  };

  it("stays cancelled when that was pressed before the write was through, and the computer is told", async () => {
    const t = await open();
    const { through, asked } = inOrder(t.fb);
    const asking = t.page.do("ask", { text: QUESTION });
    await asked();
    const cancelling = t.page.do("cancel");
    expect(t.screen()).toBe("connected");
    through();
    await Promise.all([asking, cancelling]);
    expect([t.screen(), t.page.data.question, t.page.data.notice]).toEqual(["connected", null, null]);
    expect(t.c.store.data(`${QUESTIONS}/q0`)["status"]).toBe("cancelled");
    expect(t.c.store.data("users/anna/computers/c0")["stopped"]).toBe("q0");
    t.page.stop();
  }, 30_000);

  it("doesn't take the next one with it, asked in the same place before the first was through", async () => {
    const t = await open();
    const { through, asked } = inOrder(t.fb);
    const all = [t.page.do("ask", { text: "the first" })];
    await asked();
    all.push(t.page.do("cancel"), t.page.do("ask", { text: QUESTION }));
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    through();
    await Promise.all(all);
    await until(() => t.screen() === "answer");
    expect(t.page.data.question).toMatchObject({ text: QUESTION, answer: ANSWER });
    expect(t.c.store.data("users/anna/limits/questions")["last"]).toBe("c0/q0");
    t.page.stop();
  }, 30_000);

  it("is asked once when the line went before the confirmation and its own repeat was refused", async () => {
    const t = await open();
    const { commit } = t.fb;
    let refusals = 0;
    t.fb.commit = async (writes) => {
      await commit(writes);
      if (!isQuestion(writes)) return;
      refusals += 1;
      throw Object.assign(new Error("refused"), { code: "permission-denied" });
    };
    await t.page.do("ask", { text: QUESTION });
    await until(() => t.screen() === "answer");
    expect([refusals, t.c.programs.asked]).toEqual([1, [QUESTION]]);
    expect([...t.c.store.docs.keys()].filter((path) => path.startsWith(QUESTIONS))).toEqual([`${QUESTIONS}/q0`]);
    t.page.stop();
  }, 30_000);

  it("is never written when it was cancelled first", async () => {
    const t = await open();
    const { list } = t.fb;
    let look = () => {};
    t.fb.list = async (path) => (await new Promise<void>((resolve) => (look = resolve)), list(path));
    const asking = t.page.do("ask", { text: QUESTION });
    for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
    await t.page.do("cancel");
    look();
    await asking;
    expect([t.screen(), t.page.data.notice, t.c.store.docs.has(`${QUESTIONS}/q0`)]).toEqual(["connected", null, false]);
    t.page.stop();
  }, 30_000);

  it("takes an empty place, else the oldest finished one, whichever browser asked there", async () => {
    const t = await open();
    const other = (id: string, minutes: number) => t.c.store.put(`${QUESTIONS}/${id}`, { browser: "b", question: { iv: id, box: "b" }, status: "done", askedAt: new Date(Date.now() - minutes * 60_000).toISOString() });
    other("q0", 5);
    await t.page.do("ask", { text: QUESTION });
    await until(() => t.screen() === "answer");
    expect([t.c.store.data(`${QUESTIONS}/q0`)["question"].iv, t.c.store.data("users/anna/limits/questions")["last"]]).toEqual(["q0", "c0/q1"]);
    for (const [id, minutes] of [["q2", 4], ["q3", 9], ["q4", 3]] as const) other(id, minutes);
    await t.page.do("ask", { text: QUESTION });
    await until(() => t.screen() === "answer");
    expect(t.c.store.data("users/anna/limits/questions")["last"]).toBe("c0/q3");
    // Its place given to another question since: this one's answer is gone, and that is what it says.
    t.page.stop();
    other("q3", 0);
    const again = await t.load();
    await until(() => again.screen() === "no-answer");
    expect(again.page.data.question?.message).toBe("That question has made way for newer ones. Try again.");
    again.page.stop();
  }, 30_000);
});

/** The five repairs from the second reading of src/home/service.ts. */
describe("after a second reading", () => {
  const MINUTE = 60_000;
  const statusWrites = (store: Memory) => store.writes.filter((path) => path.endsWith("/status/now")).length;
  const errors = (c: Computer) => c.events.filter((event) => event.type === "home.error");

  it("says it is still here through a whole day, in which its connection is made anew 26 times", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    const before = statusWrites(c.store);
    for (let minutes = 0; minutes < 24 * 60; minutes += 5) {
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      await settle(c);
    }
    expect(c.store.opened).toBeGreaterThan(20);
    // Three or four more: each is a write of the day's allowance.
    expect(statusWrites(c.store) - before).toBeGreaterThanOrEqual(3);
    expect(statusWrites(c.store) - before).toBeLessThanOrEqual(4);
    expect(Date.now() - Date.parse(c.store.data(`${at.at}/status/now`)["lastSeen"])).toBeLessThanOrEqual(LAST_SEEN_MS + 5 * MINUTE);
  });

  it.each([
    ["is no JSON", "{ not json"],
    ["holds something else", JSON.stringify({ v: 1, account: "anna", browsers: null })],
  ])("starts without an account when what it kept %s, sets the file aside and says so once", async (_what, text) => {
    writeFileSync(join(dir, "home.json"), text, { mode: 0o600 });
    const c = computer();
    await c.home.start();
    expect(c.home.status()).toMatchObject({ state: "off", message: expect.stringContaining("Add this computer again") });
    expect(c.store.opened).toBe(0);
    expect(errors(c)).toHaveLength(1);
    expect(errors(c)[0]!.msg).not.toContain(dir);
    const aside = readdirSync(dir).filter((name) => name.startsWith("home.json.damaged-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0]!), "utf8")).toBe(text);
  });

  it("answers a question whose handling throws that it failed, and names the kind of failure, not the cloud", async () => {
    const held = standInAsk();
    let broken = true;
    const c = computer({
      ask: {
        status: held.ask.status,
        ask: async (question, options) => {
          if (broken) throw new TypeError(`cannot make sense of ${question}`);
          return held.ask.ask(question, options);
        },
      },
    });
    const browser = await anna();
    const at = await joined(c, browser);
    const path = await asked(c, browser, at, "q0");
    expect(c.store.data(path)["status"]).toBe("error");
    expect(await reply(c, browser, at, "q0")).toMatchObject({ ok: false, failure: "failed", message: expect.stringContaining("something went wrong") });
    const said = errors(c).map((event) => event.msg).join("\n");
    expect(said).toContain("TypeError");
    expect(said).not.toContain("cloud");
    // An error's text can quote the question, so it is not said.
    expect(said).not.toContain("Annapolis");
    broken = false;
    await asked(c, browser, at, "q1");
    expect((await reply(c, browser, at, "q1")).answer).toBe(ANSWER);
  });

  it.each([
    [20, "20 minutes ahead"],
    [-20, "20 minutes behind"],
  ])("says that its own clock is wrong, and by how much (%i minutes)", async (off, words) => {
    const c = computer();
    tellsTime(c.store);
    const browser = await anna();
    const at = await joined(c, browser);
    c.clock.ahead = off * MINUTE;
    await asked(c, browser, at, "q0");
    const message = (await reply(c, browser, at, "q0")).message as string;
    expect(message).toContain(`The clock on Mac is about ${words}`);
    expect(c.programs.asked).toEqual([]);
    expect(errors(c).map((event) => event.msg).join("\n")).toContain("clock");
  });

  /** A question the cloud itself stamped that long ago, by a device whose clock agrees. */
  const oldInTheCloud = async (c: Computer, browser: Browser, at: Joined, id: string, ago: number) => {
    const path = `${at.at}/questions/${id}`;
    c.store.put(path, { ...(await browser.question(at.computer, id, QUESTION, Date.now() - ago)), askedAt: new Date(Date.now() - ago).toISOString() });
    c.store.ring(at.at);
    await until(() => c.store.data(path)["status"] !== "open");
    await c.home.idle();
  };

  it("does not blame its clock for a question that is old", async () => {
    const c = computer();
    tellsTime(c.store);
    const browser = await anna();
    const at = await joined(c, browser);
    await oldInTheCloud(c, browser, at, "q0", 20 * MINUTE);
    expect((await reply(c, browser, at, "q0")).message).toContain("more than ten minutes old");
    expect(c.programs.asked).toEqual([]);
  });

  it.each([[-20], [20]])("says the asking device's clock is off, and takes nothing, where the cloud saw it just asked (%i minutes)", async (off) => {
    const c = computer();
    tellsTime(c.store);
    const browser = await anna();
    const at = await joined(c, browser);
    await asked(c, browser, at, "q0", QUESTION, Date.now() + off * MINUTE);
    expect((await reply(c, browser, at, "q0")).message).toBe("This device's clock seems to be off. Set it to the right time and ask again.");
    expect(c.programs.asked).toEqual([]);
  });

  it("refuses an old question put back under a fresh stamp, though nothing remembers it was taken", async () => {
    const c = computer();
    tellsTime(c.store);
    const browser = await anna();
    const at = await joined(c, browser);
    // As a question long off the list of those taken would be, were it written again by whoever can write the database.
    const path = await asked(c, browser, at, "q0", QUESTION, Date.now() - 20 * MINUTE);
    expect(c.store.data(path)["status"]).toBe("error");
    expect(c.programs.asked).toEqual([]);
  });

  it("does not run later a question it refused as sealed for a time still to come", async () => {
    const c = computer();
    tellsTime(c.store);
    const browser = await anna();
    const at = await joined(c, browser);
    const path = `${at.at}/questions/q0`;
    // What a browser seals after a false stamp of the cloud's: a time half an hour on.
    const sealed = await browser.question(at.computer, "q0", QUESTION, Date.now() + 30 * MINUTE);
    const put = async () => {
      c.store.put(path, { ...sealed, askedAt: new Date(Date.now() + c.clock.ahead).toISOString() });
      c.store.ring(at.at);
      await until(() => c.store.data(path)["status"] !== "open");
      await c.home.idle();
    };
    await put();
    expect(c.store.data(path)["status"]).toBe("error");
    // Half an hour later the same one is put back, and its sealed time is now.
    c.clock.ahead = 30 * MINUTE;
    await put();
    expect((await reply(c, browser, at, "q0")).message).toContain("had already taken that question");
    expect(c.programs.asked).toEqual([]);
  });

  it.each([
    ["no check of who may read a file is written", () => vi.spyOn(host, "openToOthers").mockImplementation(() => { throw new Error("not written for this system"); })],
  ])("keeps a good home.json where %s", async (_what, broken) => {
    const first = computer();
    const browser = await anna();
    await joined(first, browser);
    await first.home.stop();
    const spy = broken();
    try {
      const again = computer({}, first.store);
      expect(again.home.status()).toMatchObject({ state: "joined", account: "anna@example.com" });
      expect(readdirSync(dir).filter((name) => name.startsWith("home.json."))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("writes an answer though the sign-in could not be renewed just then, without waiting for a new connection", async () => {
    const c = computer();
    const browser = await anna();
    const at = await joined(c, browser);
    const real = c.store.commit.bind(c.store);
    let failures = 2;
    c.store.commit = async (path, data, options) => {
      if (path.includes("/questions/") && failures > 0) {
        failures -= 1;
        // What a refresh of the token answers when it is refused for the moment: not the database's word on the question.
        throw new BridgeError("securetoken", 403);
      }
      return real(path, data, options);
    };
    const opened = c.store.opened;
    const path = await put(c, browser, at, "q0");
    await until(async () => (await new Promise((r) => setTimeout(r, 5)), c.store.data(path)["status"] === "done"));
    expect(c.store.opened).toBe(opened);
    expect(c.programs.asked).toEqual([QUESTION]);
  });

  it("takes a question up again where signing in failed before it was taken", async () => {
    let failures = 0;
    const store = new Memory();
    const c = computer({ store: () => { if (failures > 0) { failures -= 1; throw new BridgeError("securetoken", "unreachable"); } return store; } }, store);
    const browser = await anna();
    const at = await joined(c, browser);
    const real = c.store.where.bind(c.store);
    // The look for open questions gets through; the sign-in right after it, for the first question, does not.
    c.store.where = async (...args) => {
      const found = await real(...args);
      failures = 1;
      return found;
    };
    const path = await put(c, browser, at, "q0");
    await until(async () => (await new Promise((r) => setTimeout(r, 5)), c.store.data(path)["status"] === "done"));
    expect(c.programs.asked).toEqual([QUESTION]);
  });

  it("keeps the folders of this computer out of the log", async () => {
    const c = computer();
    const browser = await anna();
    await joined(c, browser);
    await c.home.stop();
    chmodSync(join(dir, "home-auth.json"), 0o644);
    const again = computer({}, c.store);
    await again.home.start();
    await settle(again);
    const said = errors(again).map((event) => event.msg).join("\n");
    expect(said).toContain("home-auth.json may be read by others");
    expect(said).not.toContain(dir);
  });

  it("does not use a home.json that others may read, leaves it for its owner to close, and never writes over it", async () => {
    const c = computer();
    const browser = await anna();
    await joined(c, browser);
    await c.home.stop();
    const file = join(dir, "home.json");
    const was = readFileSync(file, "utf8");
    chmodSync(file, 0o644);
    const again = computer({}, c.store, "computer-b");
    await again.home.start();
    expect(again.home.status()).toMatchObject({ state: "off", message: expect.stringContaining("chmod 600") });
    expect(errors(again)[0]!.msg).toContain("home.json may be read by others (mode 644)");
    expect(c.store.connections).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(was);
    // Added anew instead: the old file is set aside first.
    await joined(again, browser);
    const aside = readdirSync(dir).filter((name) => name.startsWith("home.json.refused-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0]!), "utf8")).toBe(was);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
