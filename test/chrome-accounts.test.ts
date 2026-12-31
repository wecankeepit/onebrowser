/**
 * Which accounts each Chrome is in to, and a line of its own for a site the code works (contract proposals/chrome-accounts.md): what is kept and compared, the
 * one look, the holds that follow, the page, and turns side by side. Stand-ins for the extension, the runner's browser and the shared database; no site, no
 * Chrome, no account: the marks and names here are made up.
 */
import Fastify from "fastify";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAccountsRoutes } from "../src/api/accounts.ts";
import { browseSchema, seatsSchema } from "../src/config/schema.ts";
import { AccountsWatch } from "../src/seats/accounts-watch.ts";
import { SeatRequests } from "../src/seats/bridge/requests.ts";
import { ChromeAccounts, LOOK_AGAIN_MS, LOOK_EVERY_MS, OTHER_ACCOUNT, ownAmong, sameAccount, saidAccounts, type Look, type Own } from "../src/seats/chrome-accounts.ts";
import { codeHeartbeat, noteSeatEnding } from "../src/seats/front-door.ts";
import { PageLine, type PageOrder, type PageSaid } from "../src/seats/page-line.ts";
import { SeatRunner, type SeatAnswer, type SeatTurnRequest } from "../src/seats/turn.ts";
import type { SeatSite } from "../src/seats/catalog.ts";
import { Store } from "../src/store/index.ts";
import { shows, table } from "../src/ui/accounts-view.js";

const T0 = Date.parse("2026-12-31T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const [A, B] = ["a".repeat(32), "b".repeat(32)];
const chrome = (id = A, version = "0.7.0") => ({ id, version });
const inTo = (mark: string, by: "address" | "name" = "address"): Look => ({ is: "in", mark: `u:${mark.repeat(12)}`, by });
const [ONE, TWO] = [inTo("1"), inTo("2")];
const G: SeatSite = "gemini.google.com";
const C: SeatSite = "chatgpt.com";
const HURRY = 200;

const stores: Store[] = [];
afterEach(() => stores.splice(0).forEach((s) => s.close()));
const newStore = () => (stores.push(new Store(":memory:")), stores.at(-1)!);

function accounts(over: { file?: string; owner?: string | null; there?: string[]; node?: string } = {}) {
  const clock = { now: T0 };
  const events: { type: string; msg: string }[] = [];
  const file = over.file ?? join(mkdtempSync(join(tmpdir(), "ob-accounts-")), "chrome-accounts.json");
  const there = over.there ?? [A];
  const said = { owner: over.owner === undefined ? "made-up-owner" : over.owner };
  const kept = new ChromeAccounts({ file, node: () => over.node ?? "mini", owner: () => said.owner, present: () => there, record: (e) => events.push(e), now: () => clock.now });
  return { kept, clock, events, file, there, said };
}

describe("what is kept", () => {
  it("takes the first account for the owner's own, tells another by its mark, and forgets nothing at a restart", () => {
    const a = accounts();
    a.kept.heard(chrome());
    expect(a.kept.takes(A, G)).toBe(true);
    expect(a.kept.saw(A, G, ONE)).toBeNull();
    expect(a.kept.saw(A, G, TWO)).toBe("other");
    expect(a.kept.takes(A, G)).toBe(false);
    expect(a.kept.shut(G)).toEqual({ why: "other", words: `the owner's Chrome here is signed in to ${OTHER_ACCOUNT} on ${G}` });
    const again = accounts({ file: a.file });
    expect(again.kept.takes(A, G)).toBe(false);
    expect(statSync(a.file).mode & 0o777).toBe(0o600);
    // No account that was never written down is made up, and the other sites are untouched.
    expect(again.kept.takes(A, C)).toBe(true);
    expect(a.events.map((e) => e.msg)).toEqual([`${G}: Chrome on mini is signed in`, `${G}: Chrome on mini is signed in to another account`]);
  });

  it("changes nothing by what it couldn't read, nor by one look at a sign-in page", () => {
    const { kept } = accounts();
    kept.heard(chrome());
    kept.saw(A, G, ONE);
    for (const look of [{ is: "unread" }, { is: "in" }, { is: "unread" }] as Look[]) {
      expect(kept.saw(A, G, look)).toBeNull();
      expect(kept.takes(A, G)).toBe(true);
    }
    kept.answered(G);
    kept.saw(A, G, ONE);
    expect(kept.saw(A, G, { is: "out" })).toBe("out");
    expect(kept.takes(A, G)).toBe(true);
    kept.saw(A, G, { is: "out" });
    expect(kept.shut(G)?.why).toBe("out");
    // The site answered: it is not signed out, whatever the look said.
    kept.answered(G);
    expect(kept.shut(G)).toBeNull();
  });

  it("compares marks made alike alone", () => {
    const own: Own = { mark: ONE.mark!, by: "address", how: "seen", at: iso(T0) };
    expect(sameAccount(ONE, own)).toBe(true);
    expect(sameAccount(TWO, own)).toBe(false);
    for (const look of [{ ...TWO, by: "name" as const }, { ...TWO, mark: TWO.mark!.replace("u", "l") }, { is: "in" as const }]) expect(sameAccount(look, own)).toBeNull();
  });

  it("lets another Chrome here take what one can't", () => {
    const { kept } = accounts({ there: [A, B] });
    kept.heard(chrome(A));
    kept.heard(chrome(B));
    kept.saw(A, G, ONE);
    kept.saw(B, G, TWO);
    expect([kept.takes(A, G), kept.takes(B, G)]).toEqual([true, false]);
    expect(kept.shut(G)).toBeNull();
  });

  it("makes its key from the owner's id, the same on each computer, and a key of its own until it knows that", () => {
    const [mini, box] = [accounts(), accounts({ node: "box" })];
    expect(mini.kept.key()).toMatch(/^u:[0-9a-f]{64}$/);
    expect(mini.kept.key()).toBe(box.kept.key());
    expect(readFileSync(mini.file, "utf8")).not.toContain("made-up-owner");
    const alone = accounts({ owner: null });
    const own = alone.kept.key();
    expect(own).toMatch(/^l:/);
    expect(alone.kept.key()).toBe(own);
    alone.said.owner = "made-up-owner";
    expect(alone.kept.key()).toBe(mini.kept.key());
    // Signed out of the bridge for a while, it keeps the one it had.
    alone.said.owner = null;
    expect(alone.kept.key()).toBe(mini.kept.key());
  });

  it("is due once a day, sooner after a miss and then less often, and at once where the owner asks", () => {
    const { kept, clock } = accounts();
    kept.heard(chrome());
    for (const site of ["chatgpt.com", "gemini.google.com", "claude.ai"] as const) {
      expect(kept.due(A)).toBe(site);
      kept.saw(A, site, ONE);
    }
    expect(kept.due(A)).toBeNull();
    kept.askNow();
    expect(kept.due(A, (site) => site !== C)).toBe(G);
    for (const site of ["chatgpt.com", "gemini.google.com", "claude.ai"] as const) kept.saw(A, site, ONE);
    expect(kept.asking).toBe(false);
    kept.saw(A, G, { is: "out" });
    clock.now += LOOK_AGAIN_MS;
    expect(kept.due(A)).toBe(G);
    kept.saw(A, G, { is: "out" });
    clock.now += LOOK_AGAIN_MS;
    expect(kept.due(A)).toBeNull();
    clock.now = T0 + LOOK_EVERY_MS;
    expect(kept.due(A)).toBe(C);
  });
});

describe("between computers", () => {
  const own = (mark: string, how: "seen" | "chosen", at: number): Own => ({ mark: `u:${mark.repeat(12)}`, by: "address", how, at: iso(at) });
  it("counts the owner's newest word first, then the oldest sight", () => {
    expect(ownAmong([])).toBeNull();
    expect(ownAmong([own("2", "seen", T0 + 1), undefined, own("1", "seen", T0)])!.mark).toBe(ONE.mark);
    expect(ownAmong([own("1", "seen", T0), own("2", "chosen", T0 + 1), own("3", "chosen", T0 + 2)])!.mark).toBe(`u:${"3".repeat(12)}`);
  });

  it("says in the heartbeat no name of a Chrome, no key and no mark another can't compare; and reads it back", () => {
    const a = accounts();
    expect(a.kept.heartbeat()).toEqual({});
    a.kept.heard(chrome());
    a.kept.saw(A, G, ONE);
    a.kept.saw(A, C, { is: "in", mark: `l:${"9".repeat(12)}`, by: "name" });
    const beat = a.kept.heartbeat() as Record<string, unknown>;
    expect(JSON.stringify(beat)).not.toMatch(new RegExp(`${A}|l:|made-up`));
    expect(beat).toEqual({ accounts: { chromes: [{ n: 1, version: "0.7.0", seen: iso(T0), sites: { [G]: { ...ONE, at: iso(T0) }, [C]: { is: "in", at: iso(T0) } } }], own: { [G]: { mark: ONE.mark, by: "address", how: "seen", at: iso(T0) } } } });
    expect(saidAccounts(beat)).toEqual(beat["accounts"]);
    // A missing or broken field is "not known".
    for (const other of [null, {}, { accounts: 3 }]) expect(saidAccounts(other)).toBeNull();
    expect(saidAccounts({ accounts: { chromes: [{ n: "1" }, null, { n: 1, seen: iso(T0), sites: { [G]: { is: "in", mark: "someone@example.com", by: "address", at: iso(T0) } } }], own: { [G]: { mark: "x" } } } })).toEqual({ chromes: [{ n: 1, version: "", seen: iso(T0), sites: { [G]: { is: "in", at: iso(T0) } } }], own: {} });
  });

  it("takes an account told by a name for another one only after two looks apart, and says nothing of it before", () => {
    const named = (d: string): Look => ({ is: "in", mark: `u:${d.repeat(12)}`, by: "name" });
    const a = accounts();
    a.kept.heard(chrome());
    a.kept.saw(A, C, named("1"));
    expect(a.kept.saw(A, C, named("2"))).toBeNull();
    const cell = () => a.kept.view([]).computers[0]!.chromes[0]!.sites[C]!.is;
    expect([a.kept.takes(A, C), a.kept.shut(C), cell()]).toEqual([true, null, "in"]);
    expect(a.kept.said().chromes[0]!.sites[C]).toEqual({ is: "in", at: iso(T0) });
    // Looked at again soon, by itself; a second look in the same breath changes nothing, a restart neither.
    a.clock.now += 1_000;
    expect(a.kept.saw(A, C, named("2"))).toBeNull();
    const again = accounts({ file: a.file });
    again.clock.now = T0 + 6 * 60_000;
    // Another name in between starts anew.
    expect(again.kept.saw(A, C, named("3"))).toBeNull();
    again.clock.now += 6 * 60_000;
    expect(again.kept.saw(A, C, named("3"))).toBe("other");
    expect([again.kept.takes(A, C), again.kept.shut(C)?.why]).toEqual([false, "other"]);
    expect(again.kept.saw(A, C, named("1"))).toBeNull();
    expect(again.kept.takes(A, C)).toBe(true);
  });

  it("knows the wrong account by what another computer saw first, until the owner says it is theirs", () => {
    const a = accounts({ node: "box" });
    a.kept.heard(chrome());
    a.kept.peers(new Map([["mini", { chromes: [], own: { [G]: own("1", "seen", T0 - 1) } }]]));
    expect(a.kept.saw(A, G, TWO)).toBe("other");
    expect(a.kept.choose(2, G)).toBe(false);
    expect(a.kept.choose(1, C)).toBe(false);
    expect(a.kept.choose(1, G)).toBe(true);
    expect(a.kept.takes(A, G)).toBe(true);
  });
});

/** The extension as 0.7.0: named, and working all it is given at once. */
function extension(line: PageLine, answer: (order: PageOrder, ref: string) => PageSaid | null, name = chrome()) {
  const did: string[] = [];
  let on = true;
  const work = async (ref: string) => {
    let n = 0;
    let said: PageSaid = {};
    for (;;) {
      const next = line.next(ref, n, said);
      const order = next && (await next);
      if (!order || (order.do === "close" && order.n === 0)) return;
      if (order.do !== "wait") did.push(order.do);
      const got = answer(order, ref);
      if (got === null) return;
      ({ n } = order);
      said = got;
    }
  };
  void (async () => {
    while (on) {
      for (const ref of line.look(name).refs ?? []) void work(ref);
      await new Promise((done) => setTimeout(done, 2));
    }
  })();
  return { did, stop: () => void (on = false) };
}

describe("the look and what follows", () => {
  function watch(page: () => PageSaid, who: () => PageSaid, opts: { looks?: (site: SeatSite) => boolean; lane?: () => (() => void) | null; used?: () => boolean } = {}) {
    const store = newStore();
    const line = new PageLine(() => true);
    const a = accounts();
    const saw: string[] = [];
    const rows = new Map<SeatSite, string>();
    let left = 0;
    const w = new AccountsWatch({
      accounts: a.kept,
      line,
      store,
      looks: opts.looks ?? ((site) => site === G),
      ...(opts.used ? { used: opts.used } : {}),
      takeLane: opts.lane ?? (() => () => void left++),
      sawSignIn: (site, sight) => saw.push(`${site} ${sight}`),
      note: (site, row) => void (row ? rows.set(site, row.detail) : rows.delete(site)),
      peers: async () => new Map(),
      node: () => "mini",
      record: (e) => a.events.push(e),
      now: () => a.clock.now,
      hurry: HURRY,
    });
    line.watch = { looks: (c) => w.looks(c), takes: (id, lane) => a.kept.takes(id, lane) };
    const did: string[] = [];
    const answer = (order: PageOrder): PageSaid => {
      did.push(order.do);
      return order.do === "open" ? { opened: true } : order.do === "read" ? page() : order.do === "who" ? who() : order.do === "close" ? { closed: true } : {};
    };
    const once = async () => {
      const { refs } = line.look(chrome());
      expect(refs).toHaveLength(1);
      let n = 0;
      let said: PageSaid = {};
      for (;;) {
        const next = line.next(refs![0]!, n, said);
        const order = next && (await next);
        if (!order || (order.do === "close" && order.n === 0)) break;
        n = order.n;
        said = answer(order);
      }
      await w.looking;
    };
    return { ...a, w, store, line, saw, rows, did, once, left: () => left };
  }
  const HOME = { box: true, ask: false };

  it("opens no AI site by itself where nothing asks them questions, and does at the owner's press", async () => {
    const h = watch(() => HOME, () => ({ by: "address", mark: "1".repeat(12) }), { used: () => false });
    expect(h.line.look(chrome()).refs).toBeUndefined();
    expect(h.w.askNow()).toBe(true);
    await h.once();
    expect(h.did).toContain("who");
    expect(h.line.look(chrome()).refs).toBeUndefined();
  });

  it("opens, reads, asks whose page it is twice, closes, and types nothing", async () => {
    const h = watch(() => HOME, () => ({ by: "address", mark: "1".repeat(12) }));
    await h.once();
    expect(h.did).toEqual(["open", "read", "who", "read", "who", "close"]);
    expect(h.kept.own(G)).toMatchObject({ mark: ONE.mark, how: "seen" });
    expect(h.saw).toEqual([`${G} good`]);
    expect(h.left()).toBe(1);
    // Nothing more is due today.
    expect(h.line.look(chrome())).toEqual({ every: 0.5 });
  });

  it("holds the site where the account is another, says so in a row, and lets it go when the account is back", async () => {
    let mark = "1".repeat(12);
    const h = watch(() => HOME, () => ({ by: "address", mark }));
    await h.once();
    mark = "2".repeat(12);
    h.kept.askNow((site) => site === G);
    await h.once();
    expect(h.store.seatSiteHolds(new Date(T0))).toMatchObject([{ site: G, kind: "signed_out" }]);
    expect(h.rows.get(G)).toContain("Chrome on mini is signed in to a different Gemini account than before.");
    // It isn't a sign-out, so nobody is told that it is one.
    expect(h.saw).toEqual([`${G} good`]);
    // It stands for as long as that is so.
    h.clock.now += 50 * 60_000;
    await h.w.tick();
    expect(h.store.seatSiteHolds(new Date(T0 + 70 * 60_000))).toHaveLength(1);
    mark = "1".repeat(12);
    await h.once();
    expect(h.store.seatSiteHolds(new Date(h.clock.now))).toEqual([]);
    expect(h.rows.size).toBe(0);
  });

  it("believes a sign-in page at the second look alone", async () => {
    const h = watch(() => ({ box: true, ask: true }), () => ({ by: null }));
    await h.once();
    expect(h.saw).toEqual([`${G} signed_out`]);
    expect(h.store.seatSiteHolds(new Date(T0))).toEqual([]);
    h.clock.now += LOOK_AGAIN_MS;
    await h.once();
    expect(h.store.seatSiteHolds(new Date(h.clock.now))).toHaveLength(1);
  });

  it("ends a hold a question left at a sign-in page, once it has seen the owner's account there", async () => {
    const h = watch(() => HOME, () => ({ by: "address", mark: "1".repeat(12) }));
    h.store.holdSeatSite(G, "signed_out", new Date(T0 + 3_600_000), new Date(T0 - 60_000));
    await h.once();
    expect(h.store.seatSiteHolds(new Date(T0))).toEqual([]);
  });

  it("says unread of a check, a closed tab and a page it doesn't know, and signs nobody out for it", async () => {
    for (const page of [{ ...HOME, chk: true }, { gone: "closed" }]) {
      const h = watch(() => page, () => ({ by: null }));
      await h.once();
      expect(h.saw).toEqual([]);
      expect(h.kept.said().chromes[0]!.sites[G]).toMatchObject({ is: "unread" });
      expect(h.store.seatSiteHolds(new Date(T0))).toEqual([]);
    }
    // Signed in, with an account control it doesn't know: as today.
    const h = watch(() => HOME, () => ({ broke: "silent" }));
    await h.once();
    expect(h.kept.said().chromes[0]!.sites[G]).toMatchObject({ is: "in" });
    expect(h.kept.takes(A, G)).toBe(true);
  });

  it("begins none beside a question on the site, beside an older extension, or where the site is left alone", () => {
    const busy = watch(() => HOME, () => ({}), { lane: () => null });
    expect(busy.line.look(chrome())).toEqual({ every: 0.5 });
    const alone = watch(() => HOME, () => ({}), { looks: () => false });
    expect(alone.line.look(chrome())).toEqual({ every: 0.5 });
    const older = watch(() => HOME, () => ({}));
    older.line.look();
    expect(older.line.look(chrome())).toEqual({ every: 0.5 });
    expect(older.w.askNow()).toBe(false);
  });
});

describe("the page", () => {
  const app = (page: Parameters<typeof registerAccountsRoutes>[1]["page"], here = true) => {
    const server = Fastify();
    registerAccountsRoutes(server, { page, nodes: async () => [{ node: "box", alive: true }, { node: "book", alive: true }], operatorHere: async () => here });
    return server;
  };

  it("shows computers against sites in words, with the button only where it can be pressed, and says which extension needs a reload", async () => {
    const a = accounts();
    a.kept.heard(chrome());
    a.kept.saw(A, G, ONE);
    a.kept.saw(A, G, TWO);
    a.kept.saw(A, C, ONE);
    const box = accounts({ node: "box" });
    box.kept.heard(chrome(B, "0.8.0"));
    box.kept.saw(B, C, ONE);
    a.kept.peers(new Map([["box", saidAccounts(box.kept.heartbeat() as Record<string, unknown>)!]]));
    const server = app({ view: async (nodes) => a.kept.view(nodes), askNow: () => false, choose: (n, site) => a.kept.choose(n, site) });
    const got = (await server.inject("/api/accounts")).json();
    expect(JSON.stringify(got)).not.toMatch(/u:|aaaa|bbbb/);
    expect(shows(got)).toBe(true);
    const { rows } = table(got, new Date(T0));
    expect(rows.map((r) => [r.name, ...r.cells.map((c) => c.words)])).toEqual([
      ["mini (this one)", "Yes", "A different account", "Not looked at yet"],
      ["box", "Yes", "Not looked at yet", "Not looked at yet"],
      ["book"],
    ]);
    expect(rows[0]!.note).toBe("Extension 0.7.0: needs a reload for 0.8.0");
    expect(rows[2]!.note).toContain("fine for a computer that only runs AI programs");
    expect(rows.flatMap((r) => r.cells).filter((c) => c.mine)).toMatchObject([{ mine: { n: 1, site: G } }]);
    expect(shows({ computers: [{ node: "mini", chromes: [] }] })).toBe(false);
    expect((await server.inject({ method: "POST", url: "/api/accounts/look", payload: {} })).statusCode).toBe(409);
    expect((await server.inject({ method: "POST", url: "/api/accounts/mine", payload: { n: 1, site: "example.com" } })).statusCode).toBe(400);
    expect((await server.inject({ method: "POST", url: "/api/accounts/mine", payload: { n: 1, site: G } })).statusCode).toBe(200);
    expect(a.kept.takes(A, G)).toBe(true);
  });

  it("has its own place on the dashboard: no two parts of the page answer to one id", () => {
    const html = readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf8");
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    const used = [...readFileSync(new URL("../src/ui/accounts.js", import.meta.url), "utf8").matchAll(/"(chromes-[a-z]+)"/g)].map((m) => m[1]!);
    expect(used).toHaveLength(4);
    for (const id of used) expect(ids).toContain(id);
  });

  it("is the owner's alone, and pressed on our own page alone", async () => {
    const page = { view: async () => accounts().kept.view([]), askNow: () => true, choose: () => true };
    expect((await app(page, false).inject("/api/accounts")).statusCode).toBe(403);
    const elsewhere = await app(page).inject({ method: "POST", url: "/api/accounts/look", payload: {}, headers: { origin: "https://example.com", "sec-fetch-site": "cross-site" } });
    expect(elsewhere.statusCode).toBe(403);
  });
});

describe("the line, for more than one", () => {
  it("gives a named Chrome all that waits, an older one a turn at a time, and none what it may not take", () => {
    let n = 0;
    const l = new PageLine(() => true, Date.now, () => String(n++).padStart(32, "0"));
    l.watch = { takes: (id, lane) => !(id === B && lane === G) };
    l.look(chrome());
    expect(l.lanes).toBe(true);
    const [one, two] = [l.offer(G), l.offer(C)];
    expect(l.look(chrome(B)).refs).toEqual([two.ref]);
    expect([two.chrome, one.taken]).toEqual([B, false]);
    // One there that can't say its name works one at a time, so nothing runs beside the runner.
    expect(l.look()).toEqual({ every: 0.5, ref: one.ref });
    expect(l.lanes).toBe(false);
    expect(l.present).toBe(true);
  });
});

describe("side by side", () => {
  const INPUT = [{ role: "user" as const, content: "Say one." }];
  const NEW = { box: true, model: "Hydrogen", form: true, other: 0, home: true };
  const MODE = { id: "chat", label: "Chat", via: ["Chat"], effort: null, tools: [], address: null, models: [{ label: "All-around help", path: [], names: null, openrouter: null, state: null }] };
  const catalog = (site: SeatSite) => ({ site, readAt: iso(T0), plan: null, temporaryChat: { label: "Temporary" }, memory: null, levels: {}, modes: [MODE] });

  function harness(opts: { who?: PageSaid; dialog?: boolean; least?: number; named?: boolean; deadlineS?: number; daily?: number } = {}) {
    const store = newStore();
    for (const site of [G, C, "claude.ai"] as SeatSite[]) store.putSeatCatalog({ site, readAt: iso(T0), catalog: catalog(site) as never, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: { box: true, send: true, modelButton: true, temporaryOn: false } } as never);
    const line = new PageLine(() => true);
    line.look(opts.named === false ? null : chrome());
    const a = accounts({ there: [A] });
    a.kept.heard(chrome());
    a.kept.saw(A, G, ONE);
    line.watch = { takes: (id, lane) => a.kept.takes(id, lane) };
    const events: { type: string; msg: string }[] = [];
    const sent = new Set<string>();
    const gates: (() => void)[] = [];
    let hold = false;
    const ext = extension(line, (order, ref) => {
      if (order.do === "open") return { opened: true };
      if (order.do === "read") return sent.has(ref) ? { ...NEW, pressed: true, replies: 1, len: hold ? 0 : 4, sum: 1, bar: !hold, stop: hold } : { ...NEW, temp: true, dlg: opts.dialog === true };
      if (order.do === "who") return opts.who ?? { by: "address", mark: "1".repeat(12) };
      if (order.do === "put") return { put: true, taken: true };
      if (order.do === "box") return { text: "Say one.", send: true };
      if (order.do === "send") return sent.add(ref), { pressed: true };
      if (order.do === "reply") return { text: "One.", counts: {}, len: 4, sum: 1, model: "Hydrogen" };
      return { closed: true };
    }, chrome());
    // Claude's driver's queue: a job of it stands until it is let go.
    let claude = 0;
    let tail: Promise<unknown> = Promise.resolve();
    const config = browseSchema.parse({ devices: ["0b5e0000-0000-4000-8000-00000000b001"], binary: "claude", effort: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-sonnet-5-5" }])) });
    const runner: SeatRunner = new SeatRunner({
      store,
      config: () => seatsSchema.parse({ page_driver: [G, C], daily_turns: opts.daily ?? 30 }),
      exclusive: (_job) => {
        claude++;
        const turn = tail.then(() => new Promise<void>((done) => gates.push(done))).then(() => Promise.reject(new Error("Claude's stand-in ends here")));
        tail = turn.catch(() => undefined);
        void config;
        return turn as never;
      },
      makeRunning: () => false,
      pasteboard: { available: () => true, set: async () => true, clear: async () => undefined },
      record: (event) => events.push(event),
      ended: (request, answer) => noteSeatEnding(store, (event) => events.push(event), request, answer),
      noteRestore: () => undefined,
      putBackRetry: false,
      leastMs: () => opts.least ?? 10,
      pageLine: line,
      pageHurry: HURRY,
      accounts: a.kept,
    });
    const ask = (site: SeatSite, over: Partial<SeatTurnRequest> = {}): SeatTurnRequest => ({ site, mode: "chat", input: INPUT, requestId: `r-${site}`, acceptSiteSearch: true, ...over }) as SeatTurnRequest;
    return { store, runner, ext, events, accounts: a.kept, line, ask, claude: () => claude, letGo: () => gates.splice(0).forEach((g) => g()), slow: (on: boolean) => void (hold = on) };
  }
  const soon = () => new Promise((done) => setTimeout(done, 30));

  it("answers Gemini and ChatGPT by code while Claude's driver is at work on claude.ai, and one question a site at a time", async () => {
    const h = harness();
    const claudes = h.runner.turn(h.ask("claude.ai"));
    await soon();
    expect([h.runner.busy, h.claude()]).toEqual([true, 1]);
    h.slow(true);
    const [gemini, chatgpt] = [h.runner.turn(h.ask(G)), h.runner.turn(h.ask(C))];
    await soon();
    expect([h.runner.siteBusy(G), h.runner.siteBusy(C), h.runner.siteBusy("claude.ai")]).toEqual([true, true, true]);
    expect(await h.runner.turn(h.ask(G, { requestId: "r2" }))).toMatchObject({ ok: false, error: "rate_limited", kind: "busy" });
    h.slow(false);
    for (const answer of await Promise.all([gemini, chatgpt])) expect(answer).toMatchObject({ ok: true, response: { text: "One.", by: { driver: "code" } } });
    // Claude's turn stood all the while, and none of the two waited for it.
    expect([h.runner.busy, h.claude(), h.runner.siteBusy(G)]).toEqual([true, 1, false]);
    h.letGo();
    expect(await claudes).toMatchObject({ ok: false });
    expect(h.runner.busy).toBe(false);
    expect(h.runner.turnsToday()?.count).toBe(3);
    h.ext.stop();
  });

  it("keeps the day's number exact when two questions start side by side on two sites", async () => {
    const h = harness({ daily: 1 });
    // Both past the check at the same moment: the first is still putting a switch back, its turn not yet in the store.
    let back = (_: boolean) => undefined as void;
    vi.spyOn(h.store, "seatSwitchMarks").mockReturnValue([{ site: G }] as never);
    vi.spyOn(h.runner, "restoreSwitches").mockReturnValue(new Promise<boolean>((done) => (back = done)));
    const first = h.runner.turn(h.ask(G));
    await soon();
    expect(h.store.countSeatTurnsSince(new Date(0))).toBe(0);
    expect(h.runner.turnsToday()?.count).toBe(1);
    expect([h.runner.turnsToday("r-")?.count, h.runner.turnsToday("googlong:")?.count]).toEqual([1, 0]);
    expect(await h.runner.turn(h.ask(C))).toMatchObject({ ok: false, error: "rate_limited", detail: "the day's seat budget is spent" });
    // One that never starts gives its place back.
    back(false);
    expect(await first).toMatchObject({ ok: false, turnId: null });
    expect(h.runner.turnsToday()?.count).toBe(0);
    vi.restoreAllMocks();
    expect(await h.runner.turn(h.ask(C))).toMatchObject({ ok: true });
    expect(h.runner.turnsToday()?.count).toBe(1);
    h.ext.stop();
  });

  it("has one of the bridge's wait for its own site's turn, not for the runner's", async () => {
    const h = harness();
    h.slow(true);
    const first = h.runner.turn(h.ask(G));
    await soon();
    const second = h.runner.turn(h.ask(G, { requestId: "r2", fromBridge: true }));
    await soon();
    h.slow(false);
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    h.ext.stop();
  });

  it("waits for Claude's driver where the code passes a question on, and leaves it where the time is short", async () => {
    const h = harness({ dialog: true });
    const claudes = h.runner.turn(h.ask("claude.ai"));
    await soon();
    const passed = h.runner.turn(h.ask(G));
    await soon();
    // Not in Claude's queue while another turn has the runner.
    expect(h.claude()).toBe(1);
    h.letGo();
    await claudes;
    await soon();
    expect(h.claude()).toBe(2);
    expect(h.events.map((e) => e.type)).toContain("seat.page_passed");
    h.letGo();
    await passed;
    expect([h.runner.busy, h.runner.siteBusy(G)]).toEqual([false, false]);
    h.ext.stop();

    const short = harness({ dialog: true, least: 1_000 });
    const held = short.runner.turn(short.ask("claude.ai"));
    await soon();
    expect(await short.runner.turn(short.ask(G, { deadlineMs: Date.now() + 1_200 }))).toMatchObject({ ok: false, error: "failed", sent: false });
    expect(short.claude()).toBe(1);
    expect(short.runner.siteBusy(G)).toBe(false);
    short.letGo();
    await held;
    short.ext.stop();
  });

  it("types nothing where the account is another, gives the seat away, and refuses the next one unopened", async () => {
    const h = harness({ who: { by: "address", mark: "2".repeat(12) } });
    const answer = (await h.runner.turn(h.ask(G))) as SeatAnswer & { ok: false };
    expect(answer).toMatchObject({ ok: false, error: "auth_required", sent: false });
    expect(answer.message).toContain(OTHER_ACCOUNT);
    expect(h.ext.did).not.toContain("put");
    expect(h.claude()).toBe(0);
    expect(h.store.seatSiteHolds()).toMatchObject([{ site: G, kind: "signed_out" }]);
    expect(h.events.find((e) => e.type === "seat.held")!.msg).toContain(`is signed in to ${OTHER_ACCOUNT}`);
    const opened = h.ext.did.length;
    expect(await h.runner.turn(h.ask(G, { requestId: "r2" }))).toMatchObject({ ok: false, error: "auth_required" });
    expect(h.ext.did.length).toBe(opened);
    // Nor by Claude's driver, which works the same Chrome.
    expect(await h.runner.turn(h.ask(G, { requestId: "r3", tools: ["Canvas"] }))).toMatchObject({ ok: false, error: "auth_required" });
    expect(h.runner.codeOk(G)).toBe(false);
    // ChatGPT has nothing to do with it.
    expect(await h.runner.turn(h.ask(C))).toMatchObject({ ok: true });
    h.ext.stop();
  });

  it("goes on where the account can't be read", async () => {
    const h = harness({ who: { broke: "silent" } });
    expect(await h.runner.turn(h.ask(G))).toMatchObject({ ok: true });
    h.ext.stop();
  });

  it("says a line of its own in the heartbeat for the two sites alone, and only with an extension that can", () => {
    const h = harness();
    const says = () => Object.fromEntries(Object.entries(codeHeartbeat(h.runner, true)).map(([site, c]) => [site, c.lane]));
    expect(says()).toEqual({ [G]: true, [C]: true, "claude.ai": undefined });
    expect(codeHeartbeat(h.runner, false)[G]).not.toHaveProperty("lane");
    h.line.look();
    expect(says()).toEqual({ [G]: undefined, [C]: undefined, "claude.ai": undefined });
    h.ext.stop();
  });

  it("takes an open request for a site's own line while the runner's is held, and no second one for the site", async () => {
    const docs = new Map<string, Record<string, unknown>>();
    const add = (id: string, site: string, more: object = {}) => docs.set(`users/o/bridge/v1/requests/${id}`, { status: "open", route: "seat", openedAt: iso(T0), body: { site, mode: "chat", input: INPUT, ...more } });
    const store = {
      where: async () => [...docs].filter(([, d]) => d["status"] === "open").map(([path, data]) => ({ path, data, updateTime: "u" })),
      get: async (path: string) => ({ path, data: docs.get(path)!, updateTime: "u" }),
      patch: async (path: string, data: Record<string, unknown>) => (docs.has(path) && docs.set(path, { ...docs.get(path)!, ...data }), { path, data, updateTime: "u" }),
    };
    const running: { site: string; done: () => void }[] = [];
    let lanes = true;
    const requests = new SeatRequests({
      session: () => ({ store: store as never, owner: "o" }),
      taking: () => true,
      chromeRunning: async () => true,
      turn: (request) => new Promise((done) => running.push({ site: request.site, done: () => done({ ok: false, turnId: null, error: "unavailable", detail: "x", message: "X.", sent: false, trace: [] } as never) })),
      record: () => undefined,
      now: () => T0,
      setTimeout: () => ({}),
      sleep: async () => undefined,
      lanes: () => lanes,
      laneOf: (request) => (request.site === G && !request.tools?.length ? G : null),
    });
    const poll = () => (void requests.poll(), soon());
    add("1", "claude.ai");
    await poll();
    add("2", C);
    add("3", G, { tools: ["Canvas"] });
    add("4", G);
    add("5", G);
    await poll();
    await poll();
    expect(running.map((r) => r.site)).toEqual(["claude.ai", G]);
    expect([...docs.values()].map((d) => d["status"])).toEqual(["working", "open", "open", "working", "open"]);
    running[1]!.done();
    await soon();
    await poll();
    expect(running.map((r) => r.site)).toEqual(["claude.ai", G, G]);
    // Without lines of their own: one at a time, as before.
    lanes = false;
    running.forEach((r) => r.done());
    await soon();
    await poll();
    await poll();
    expect(running).toHaveLength(4);
    running.forEach((r) => r.done());
    await soon();
  });
});
