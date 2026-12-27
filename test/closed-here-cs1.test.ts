/**
 * Card CS1 (the manager's, 24 December 2026): `sites_closed_here: [nytimes.com]` on a profile says this machine does not open that site through it (the site refuses this
 * machine; another machine's profile reads it). It is asked before anything is woken, paced, counted or opened, wherever this machine would open an address through the
 * profile. A visit not made counts as none: no wall, no row, no count, nothing in a hold. Everything here is in memory: a stand-in supervisor that fails the test if Chrome is
 * woken, a stand-in CDP, example addresses.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { registerViaRoutes } from "../src/api/via.ts";
import { grantSession } from "../src/api/sessions.ts";
import { LiveView } from "../src/api/live-view.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { runFetch } from "../src/consumers/googlong/fetch-page.ts";
import { KeepaliveClosedHereError, KeepaliveScheduler, runKeepalive } from "../src/keepalive/index.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../src/policy/enforce.ts";
import { ClosedNotes, closedHereDomain, closedPageWords, otherMachineWords } from "../src/policy/closed-here.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { COOKIE_NAME, issueDevice } from "../src/via/devices.ts";
import { fetchVia } from "../src/via/fetch.ts";
import { baseConfig, configYaml, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const STORY = "https://www.nytimes.com/2026/12/24/world/a-story.html?a=1&b=2";
const TOKEN = "made-up-xxxxn-for-a-test";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const closed = (doc: any) => {
  doc.node = "linuxbox";
  const nyt = doc.profiles.find((p: any) => p.id === "nytimes");
  nyt.sites_closed_here = ["nytimes.com"];
  nyt.reachable_by_consumers = true;
};

/** linuxbox with nytimes asleep, `sites_closed_here: [nytimes.com]` or not; the supervisor fails the test's `starts` count if it is ever woken. */
async function rig(options: { line?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "onebrowser-cs1-"));
  dirs.push(dir);
  const file = join(dir, "profiles.yaml");
  writeFileSync(file, configYaml((doc) => {
    closed(doc);
    if (options.line === false) delete doc.profiles.find((p: any) => p.id === "nytimes").sites_closed_here;
  }));
  const configStore = new ConfigStore(file);
  await configStore.load();
  const store = new Store(":memory:");
  const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const supervisor = {
    starts: 0,
    state: "stopped",
    profile: registry.profile("nytimes"),
    pid: null,
    memMb: null,
    browser: null,
    crashLooped: false,
    on() {},
    async stop() {},
    async start() {
      this.starts += 1;
      throw new Error("Chrome would not start");
    },
  };
  registry.attach(supervisor as unknown as Parameters<Registry["attach"]>[0]);
  registry.restAtBoot("nytimes", "verified");
  const app = Fastify();
  registerViaRoutes(app, { registry, configStore, token: TOKEN, readerOf: async () => null });
  const cookie = `${COOKIE_NAME}=${issueDevice(store, TOKEN)}`;
  const tap = (path: string) => app.inject({ method: "GET", url: path, headers: { cookie, "sec-fetch-site": "same-origin" } });
  const said = () => registry.events.filter((e) => e.type === "policy.closed_here");
  return { registry, store, supervisor, tap, said, configStore };
}
const q = (url: string) => encodeURIComponent(url);

describe("the line", () => {
  it("D1: a registrable domain, its subdomains too, and never a look-alike", () => {
    expect(closedHereDomain(["nytimes.com"], "https://nytimes.com/a")).toBe("nytimes.com");
    expect(closedHereDomain(["nytimes.com"], "https://www.nytimes.com/a")).toBe("nytimes.com");
    expect(closedHereDomain(["nytimes.com"], "https://cooking.nytimes.com/a")).toBe("nytimes.com");
    expect(closedHereDomain(["nytimes.com"], "https://notnytimes.com/a")).toBeNull();
    expect(closedHereDomain(["nytimes.com"], "https://nytimes.com.example.test/a")).toBeNull();
    expect(closedHereDomain(undefined, STORY)).toBeNull();
    expect(closedHereDomain([], STORY)).toBeNull();
    expect(closedHereDomain(["nytimes.com"], "not a url")).toBeNull();
  });

  it("D2: the profile block keeps the line, refuses a non-domain, and is strict (a build from before it refuses the line)", () => {
    const parse = (value: unknown) => parseConfig(yaml((() => { const doc = baseConfig() as any; doc.profiles[1].sites_closed_here = value; return doc; })()));
    expect((parse(["nytimes.com"]).profiles[1] as any).sites_closed_here).toEqual(["nytimes.com"]);
    expect((parse(undefined).profiles[1] as any).sites_closed_here).toBeUndefined();
    expect((parse([]).profiles[1] as any).sites_closed_here).toBeUndefined();
    expect(() => parse(["https://nytimes.com/"])).toThrow();
  });

  it("D3: a front-page source on a closed site is `refuses_here`, from the line alone; another profile's source and an open site are not", () => {
    const parsed = parseConfig(yaml((() => {
      const doc = baseConfig() as any;
      closed(doc);
      doc.front_page = { enabled: false, hour: 5, api_key: "env:GEMINI_API_KEY", sources: [
        { id: "t", label: "T", profile: "nytimes", url: "https://www.nytimes.com/" },
        { id: "o", label: "O", profile: "anon", url: "https://www.example.test/" },
        { id: "a", label: "A", profile: "anon", url: "https://www.nytimes.com/" },
      ] };
      doc.pages = [{ id: "p", path: "/p", label: "P", sources: [{ id: "t2", label: "T2", profile: "nytimes", url: "https://cooking.nytimes.com/" }] }];
      return doc;
    })()));
    expect(parsed.front_page!.sources.map((s) => s.refuses_here === true)).toEqual([true, false, false]);
    expect(parsed.pages[0]!.sources[0]!.refuses_here).toBe(true);
  });

  it("D4: the decision is the same wherever the address came from, and only for the profile that has the line", () => {
    const config = parseConfig(configYaml(closed));
    const profiles = config.profiles;
    const nyt = profiles.find((p) => p.id === "nytimes")!;
    const decision = decideNavigation(STORY, nyt, profiles, NO_DAEMON_ORIGIN);
    expect(decision).toMatchObject({ allowed: false, reason: "closed_here", domain: "nytimes.com" });
    expect(decideNavigation("https://cooking.nytimes.com/x", nyt, profiles, NO_DAEMON_ORIGIN)).toMatchObject({ allowed: false, reason: "closed_here" });
    expect(decideNavigation("https://notnytimes.com/x", nyt, profiles, NO_DAEMON_ORIGIN).allowed).toBe(true);
    const open = parseConfig(configYaml((doc) => (doc.node = "linuxbox"))).profiles;
    expect(decideNavigation(STORY, open.find((p) => p.id === "nytimes")!, open, NO_DAEMON_ORIGIN).allowed).toBe(true);
  });
});

describe("the words on the page", () => {
  it("W2: the other machine by name when there is one, `another machine` when there are several, only the publisher when none; one function with the front page's note", () => {
    expect(closedPageWords("linuxbox", ["mini"])).toBe("This site doesn't let linuxbox in. Open it on the other machine (mini) when it's on, or directly at the publisher.");
    expect(closedPageWords("linuxbox", ["mini", "macbook"])).toBe("This site doesn't let linuxbox in. Open it on another machine when it's on, or directly at the publisher.");
    expect(closedPageWords("linuxbox", [])).toBe("This site doesn't let linuxbox in. Open it directly at the publisher.");
    expect(closedPageWords("linuxbox")).toBe(closedPageWords("linuxbox", []));
    expect([otherMachineWords([]), otherMachineWords(["mini"]), otherMachineWords(["a", "b"])]).toEqual([null, "the other machine (mini)", "another machine"]);
  });

  it("W3: a tap names the other machine from `holds.peers`, this node left out", async () => {
    const r = await rig();
    const config = parseConfig(configYaml((doc) => {
      closed(doc);
      doc.holds = { enabled: true, identities: ["anon", "nytimes"], prefer: { nytimes: "mini" }, peers: ["mini", "linuxbox"] };
    }));
    const configStore = { current: { config } } as unknown as ConfigStore;
    const app = Fastify();
    registerViaRoutes(app, { registry: r.registry, configStore, token: TOKEN, readerOf: async () => null });
    const cookie = `${COOKIE_NAME}=${issueDevice(r.store, TOKEN)}`;
    const answer = await app.inject({ method: "GET", url: `/via/nytimes?url=${q(STORY)}`, headers: { cookie, "sec-fetch-site": "same-origin" } });
    expect(answer.statusCode).toBe(403);
    expect(answer.body).toContain("Open it on the other machine (mini) when it's on, or directly at the publisher.");
  });
});

describe("a tap where a living peer holds the profile (card VL1's link)", () => {
  const THERE = "https://mini.example.test";
  const mini = (alive: boolean, url: string | null = `${THERE}/ui/`) => ({ node: "mini", alive, lastSeen: "2026-12-24T15:00:00.000Z", url });
  async function tapWith(options: { holder: string | null; peers: ReturnType<typeof mini>[] }) {
    const r = await rig();
    const until = Date.now() + 90_000;
    r.registry.setHolds({ governs: (id: string) => id === "nytimes", blockedUntil: () => until, livingHolderDocument: () => (options.holder === null ? null : { holder: options.holder, holdUntil: until }) } as never);
    const app = Fastify();
    registerViaRoutes(app, { registry: r.registry, configStore: r.configStore, token: TOKEN, readerOf: async () => null, peerNodes: { list: async () => options.peers as never } });
    const cookie = `${COOKIE_NAME}=${issueDevice(r.store, TOKEN)}`;
    const answer = await app.inject({ method: "GET", url: `/via/nytimes?url=${q(STORY)}&view=reader`, headers: { cookie, "sec-fetch-site": "same-origin" } });
    return { r, answer };
  }
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));

  it("V1: peer alive and holding: the same story there, in place of `when it's on`, and the publisher's link; nothing is woken", async () => {
    const { r, answer } = await tapWith({ holder: "mini", peers: [mini(true)] });
    expect(answer.statusCode).toBe(403);
    expect(answer.body).toContain("This site doesn't let linuxbox in. mini reads it now.");
    expect(answer.body).not.toContain("when it's on");
    expect(answer.body).toContain("Open this story on mini");
    const links = hrefs(answer.body);
    expect(links).toHaveLength(2);
    const there = new URL(links[0]!);
    expect(there.origin).toBe(THERE);
    expect(there.pathname).toBe("/via/nytimes");
    expect(there.searchParams.get("url")).toBe(STORY);
    expect(there.searchParams.get("view")).toBe("reader");
    expect(links[1]).toBe(STORY);
    expect(r.supervisor.starts).toBe(0);
    expect(answer.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.said().map((e) => e.msg).join(" ")).not.toContain(THERE);
  });

  it("V2: peer gone (not alive), or alive with no address to show: no link, the words as before", async () => {
    for (const peer of [mini(false), mini(true, null)]) {
      const { r, answer } = await tapWith({ holder: "mini", peers: [peer] });
      expect(answer.statusCode).toBe(403);
      expect(answer.body).not.toContain("Open this story on");
      expect(answer.body).not.toContain(THERE);
      expect(hrefs(answer.body)).toEqual([STORY]);
      expect(r.supervisor.starts).toBe(0);
    }
  });

  it("V3: peer alive but not holding the profile: no link, the words as before", async () => {
    const { r, answer } = await tapWith({ holder: null, peers: [mini(true)] });
    expect(answer.statusCode).toBe(403);
    expect(answer.body).not.toContain("Open this story on");
    expect(answer.body).not.toContain(THERE);
    expect(hrefs(answer.body)).toEqual([STORY]);
    expect(r.supervisor.starts).toBe(0);
  });

  it("V4: a reader this machine does not recognise gets no other machine's address", async () => {
    const r = await rig();
    const until = Date.now() + 90_000;
    r.registry.setHolds({ governs: () => true, blockedUntil: () => until, livingHolderDocument: () => ({ holder: "mini", holdUntil: until }) } as never);
    const app = Fastify();
    registerViaRoutes(app, { registry: r.registry, configStore: r.configStore, token: TOKEN, readerOf: async () => null, peerNodes: { list: async () => [mini(true)] as never } });
    const answer = await app.inject({ method: "GET", url: `/via/nytimes?url=${q(STORY)}`, headers: { "sec-fetch-site": "same-origin" } });
    expect(answer.body).not.toContain(THERE);
  });
});

describe("a pass whose own site is closed", () => {
  const pass = (mutate: (profile: any) => void) => {
    const doc = baseConfig() as any;
    doc.node = "linuxbox";
    const profile: any = { id: "pgcmls", class: "subs", cdp_port: 7711, domains: ["pgcmls.info", "nytimes.com"], refresh: { recipe: "pgcmls-nytimes", margin: "2h" }, secrets: { username: "env:CS1_USER", password: "env:CS1_PASSWORD" }, sites_closed_here: ["nytimes.com"] };
    mutate(profile);
    doc.profiles = [doc.profiles[0], profile];
    return yaml(doc);
  };

  it("P1: is refused by the loader without `refresh.renews_here: false`, with the cure in the message", () => {
    expect(() => parseConfig(pass(() => {}))).toThrow(/profiles\[1\]\.refresh\.renews_here.*"pgcmls" renews a pass, and claims nytimes\.com.*Set refresh\.renews_here: false/s);
    expect(() => parseConfig(pass((p) => (p.refresh.renews_here = true)))).toThrow(/renews_here/);
  });

  it("P2: a claim by a site of the profile counts as well, and a subdomain claim", () => {
    expect(() => parseConfig(pass((p) => { p.domains = ["pgcmls.info"]; p.sites = [{ id: "cooking", domains: ["cooking.nytimes.com"] }]; }))).toThrow(/claims cooking\.nytimes\.com/);
  });

  it("P3: is accepted with both lines, with no `refresh` at all, and where the closed site is not one it claims", () => {
    expect((parseConfig(pass((p) => (p.refresh.renews_here = false))).profiles[1] as any).sites_closed_here).toEqual(["nytimes.com"]);
    expect(() => parseConfig(pass((p) => delete p.refresh))).not.toThrow();
    expect(() => parseConfig(pass((p) => { p.domains = ["pgcmls.info", "notnytimes.com"]; }))).not.toThrow();
  });

  it("P4: without the line the config is as it was: a pass that renews is accepted", () => {
    expect(() => parseConfig(pass((p) => delete p.sites_closed_here))).not.toThrow();
  });
});

describe("a tap on a story (/via)", () => {
  it.each([
    ["the page", ""],
    ["the reader view", "&view=reader"],
  ])("T1: %s answers 403 with the words and the publisher's link; nothing is woken", async (_name, view) => {
    const r = await rig();
    const answer = await r.tap(`/via/nytimes?url=${q(STORY)}${view}`);
    expect(answer.statusCode).toBe(403);
    expect(answer.headers["content-type"]).toContain("text/html");
    expect(answer.body).toContain("This site doesn&#39;t let linuxbox in. Open it directly at the publisher.".replace("&#39;", "'"));
    expect(answer.body).toContain("nytimes.com is closed here");
    expect([...answer.body.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"))).toContain(STORY);
    expect(answer.body).not.toMatch(/live view|wants something first|<script/i);
    expect(r.supervisor.starts).toBe(0);
    expect(r.registry.events.filter((e) => /policy\.denied|challenge/.test(e.type))).toEqual([]);
  });

  it("T1b: bitsin's print (the view the route needs a reader for) is refused the same way, by the same function", async () => {
    const r = await rig();
    const outcome = await fetchVia(r.registry, r.registry.profile("nytimes")!, STORY, { view: "bitsin" });
    expect(outcome).toMatchObject({ kind: "refused", status: 403, closed: { site: "nytimes.com" } });
    expect(r.supervisor.starts).toBe(0);
  });

  it("T2: a subdomain is closed as well, a look-alike is not (it goes on to wake the profile as ever)", async () => {
    const r = await rig();
    const sub = await r.tap(`/via/nytimes?url=${q("https://cooking.nytimes.com/recipes/1")}`);
    expect(sub.statusCode).toBe(403);
    expect(sub.body).toContain("is closed here");
    expect(r.supervisor.starts).toBe(0);
    const outcome = await fetchVia(r.registry, r.registry.profile("nytimes")!, "https://notnytimes.com/a");
    expect(outcome.kind === "refused" && outcome.closed).toBeFalsy();
    expect(r.supervisor.starts).toBeGreaterThan(0);
  });

  it("T3: no row, no wall and no count: the profile's counters, challenges and holds are as they were; one info note for any number of taps", async () => {
    const r = await rig();
    const before = JSON.stringify(r.registry.status().profiles.find((p) => p.id === "nytimes"));
    for (let i = 0; i < 4; i++) await r.tap(`/via/nytimes?url=${q(STORY)}`);
    expect(JSON.stringify(r.registry.status().profiles.find((p) => p.id === "nytimes"))).toBe(before);
    expect(r.said()).toHaveLength(1);
    expect(r.said()[0]!.msg).toMatch(/^nytimes\.com was not opened here \(via\)/);
    expect(r.said()[0]!.msg).not.toMatch(/https?:|a-story|\?a=1/);
  });

  it("T4: without the line everything is as before: the tap wakes the profile", async () => {
    const r = await rig({ line: false });
    const answer = await r.tap(`/via/nytimes?url=${q(STORY)}`);
    expect(answer.body).not.toContain("is closed here");
    expect(r.supervisor.starts).toBeGreaterThan(0);
    expect(r.said()).toEqual([]);
  });
});

describe("a client's fetch", () => {
  it("F1: refused as `blocked_by_policy` with the words, before anything is woken; without the line it goes on to wake", async () => {
    const r = await rig();
    const envelope = (await runFetch(r.registry, { url: STORY, profile: "nytimes" })) as any;
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("blocked_by_policy");
    expect(envelope.error.message).toMatch(/nytimes\.com is closed on this machine/);
    expect(r.supervisor.starts).toBe(0);
    expect(r.said()).toHaveLength(1);
    const open = await rig({ line: false });
    await runFetch(open.registry, { url: STORY, profile: "nytimes" });
    expect(open.supervisor.starts).toBeGreaterThan(0);
  });
});

describe("a session", () => {
  const ADDRESS = { bindAddress: "100.101.102.103", port: 7700 };
  it("S1: 403 `class_boundary` with the detail, before the grant; no count against the profile, no session; without the line it is granted", async () => {
    const r = await rig();
    r.registry.attach({ profile: r.registry.profile("nytimes"), state: "running", pid: 1, memMb: 1, browser: { isConnected: () => true }, crashLooped: false, on() {} } as never);
    const before = r.registry.status().profiles.find((p) => p.id === "nytimes")!.denials_today;
    const outcome = grantSession(r.registry, { url: STORY, caller: "100.101.102.150" }, ADDRESS);
    expect(outcome.status).toBe(403);
    expect(outcome.body).toMatchObject({ error: "class_boundary" });
    expect((outcome.body as any).detail).toMatch(/nytimes\.com is closed on this machine/);
    expect(r.registry.status().profiles.find((p) => p.id === "nytimes")!.denials_today).toBe(before);
    const open = await rig({ line: false });
    open.registry.attach({ profile: open.registry.profile("nytimes"), state: "running", pid: 1, memMb: 1, browser: { isConnected: () => true }, crashLooped: false, on() {} } as never);
    expect(grantSession(open.registry, { url: STORY, caller: "100.101.102.150" }, ADDRESS).status).toBe(200);
  });
});

describe("the live view's address", () => {
  it("L1: the message names the way out, nothing is opened", async () => {
    const r = await rig();
    const sent: any[] = [];
    const calls: string[] = [];
    const client = { on() {}, off() {}, async send(method: string) { calls.push(method); return method === "Target.attachToTarget" ? { sessionId: "S1" } : method === "Target.getTargets" ? { targetInfos: [{ targetId: "T1", type: "page", title: "t", url: "about:blank" }] } : {}; } };
    const view = new LiveView({ registry: r.registry, logger: pino({ level: "silent" }), client: client as never, socket: { readyState: 1, send: (m: string) => void sent.push(JSON.parse(m)), close() {}, on() {} } as never, profile: "nytimes", readOnly: false, forChallenge: null });
    await view.attach("T1");
    calls.length = 0;
    await view.handleClientMessage(JSON.stringify({ type: "open", url: "https://www.nytimes.com/account" }));
    expect(sent.find((m) => m.type === "error")?.message).toBe("nytimes.com is closed for linuxbox in the config (sites_closed_here)");
    expect(calls.includes("Page.navigate")).toBe(false);
    expect(r.supervisor.starts).toBe(0);
  });
});

describe("the watch, on a redirect or a link in the middle of something", () => {
  it("W1: the request is failed, the tab goes back to nothing, and it is no denial, no violation and no wall; one note an hour", async () => {
    const r = await rig();
    const sent: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
    const handlers: ((e: unknown) => void)[] = [];
    const client = {
      on(_name: string, fn: (e: unknown) => void) { handlers.push(fn); },
      async send(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
        sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });
        return method === "Page.getFrameTree" ? { frameTree: { frame: { id: "root-own" } } } : {};
      },
    };
    const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => handlers.forEach((fn) => fn({ method, params, sessionId }));
    const watcher = new NavigationWatcher({ registry: r.registry, profile: r.registry.profile("nytimes")!, logger: pino({ level: "silent" }), daemonOrigin: () => r.registry.daemonOriginFor("nytimes") });
    await watcher.start(client as never);
    emit("Target.attachedToTarget", { sessionId: "own", targetInfo: { type: "page", targetId: "tab-1" }, waitingForDebugger: false });
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    const before = r.registry.status().profiles.find((p) => p.id === "nytimes")!.denials_today;
    for (const url of ["https://www.nytimes.com/a", "https://cooking.nytimes.com/b"]) {
      emit("Fetch.requestPaused", { requestId: url, frameId: "root-own", request: { url } }, "own");
      emit("Page.frameNavigated", { frame: { id: "root-own", url } }, "own");
    }
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent.filter((s) => s.method === "Fetch.failRequest")).toHaveLength(2);
    expect(sent.filter((s) => s.method === "Page.navigate" && s.params["url"] === "about:blank").length).toBeGreaterThanOrEqual(2);
    expect(sent.some((s) => s.method === "Fetch.continueRequest" && /nytimes/.test(String((s.params as any).url ?? "")))).toBe(false);
    expect(r.registry.status().profiles.find((p) => p.id === "nytimes")!.denials_today).toBe(before);
    expect(r.registry.events.filter((e) => e.type === "policy.denied")).toEqual([]);
    expect(r.registry.events.filter((e) => /challenge|wall/.test(e.type))).toEqual([]);
    expect(r.said()).toHaveLength(1);
    watcher.stop?.();
  });
});

describe("the daemon's own visits", () => {
  it("K1: a keep-alive visit to a closed site is refused by name before anything is woken", async () => {
    const r = await rig();
    await expect(runKeepalive(r.registry, r.registry.profile("nytimes")!)).rejects.toBeInstanceOf(KeepaliveClosedHereError);
    expect(r.supervisor.starts).toBe(0);
  });

  it("K2: the scheduler starts none that is due, and leaves the due time and every count as they were; without the line it does visit", async () => {
    const r = await rig();
    const due = "2026-01-01T00:00:00.000Z";
    r.store.setKeepalive({ profile: "nytimes", mode: "interval", last_at: null, last_result: null, next_at: due, expires_at: null });
    const logger = { info() {}, warn() {}, error() {}, debug() {}, child: () => ({}) } as never;
    await new KeepaliveScheduler({ registry: r.registry, logger }).tick();
    expect(r.supervisor.starts).toBe(0);
    expect(r.store.keepalive("nytimes").next_at).toBe(due);
    expect(r.registry.events.filter((e) => /keepalive/.test(e.type))).toEqual([]);

    const open = await rig({ line: false });
    open.store.setKeepalive({ profile: "nytimes", mode: "interval", last_at: null, last_result: null, next_at: due, expires_at: null });
    await new KeepaliveScheduler({ registry: open.registry, logger }).tick();
    expect(open.supervisor.starts).toBeGreaterThan(0);
  });

  it("K3: a pass's renewal stays `refresh.renews_here: false`; with both lines it starts none, as with that line alone", async () => {
    const doc = (extra: Record<string, unknown>) => {
      const d = baseConfig() as any;
      d.node = "linuxbox";
      d.profiles = [d.profiles[0], { id: "pgcmls", class: "subs", cdp_port: 7711, domains: ["pgcmls.info", "nytimes.com"], refresh: { recipe: "pgcmls-nytimes", margin: "2h", renews_here: false }, secrets: { username: "env:CS1_USER", password: "env:CS1_PASSWORD" }, ...extra }];
      return d;
    };
    for (const extra of [{}, { sites_closed_here: ["nytimes.com"] }]) {
      const store = new Store(":memory:");
      const registry = new Registry({ config: parseConfig(yaml(doc(extra))), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
      const sup = { starts: 0, state: "stopped", profile: registry.profile("pgcmls"), pid: null, memMb: null, browser: null, crashLooped: false, on() {}, async stop() {}, async start() { this.starts += 1; throw new Error("no"); } };
      registry.attach(sup as never);
      store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: null, last_result: null, next_at: "2026-01-01T00:00:00.000Z", expires_at: null });
      await new KeepaliveScheduler({ registry, logger: { info() {}, warn() {}, error() {}, debug() {}, child: () => ({}) } as never }).tick();
      expect(sup.starts).toBe(0);
      expect(store.keepalive("pgcmls").next_at).toBe("2026-01-01T00:00:00.000Z");
    }
  });
});

describe("the note", () => {
  it("N1: at most once an hour for each profile, site and way, with a count and no address", () => {
    let now = 1_000_000;
    const said: string[] = [];
    const notes = new ClosedNotes((profile, msg) => void said.push(`${profile}: ${msg}`), () => now);
    for (let i = 0; i < 5; i++) notes.note("nytimes", "nytimes.com", "via");
    notes.note("nytimes", "nytimes.com", "fetch");
    expect(said).toHaveLength(2);
    now += 3_599_000;
    notes.note("nytimes", "nytimes.com", "via");
    expect(said).toHaveLength(2);
    now += 2_000;
    notes.note("nytimes", "nytimes.com", "via");
    expect(said).toHaveLength(3);
    expect(said[2]).toContain("6 so far since the last note");
    expect(said.join(" ")).not.toMatch(/https?:/);
  });
});
