/**
 * Card TS1: setting Tailscale up from the computer's own page (docs/tailscale.md). Every Tailscale here is a stand-in: a function, or a shell script in
 * a temporary folder. The real program is never started.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { parseConfig } from "../src/config/load.ts";
import { withOwner, writeOwner } from "../src/config/set-owner.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { ARGS, findTailscale, on443, runner, TailscaleSetup, type Run } from "../src/tailscale/setup.ts";
import { refusalView, view } from "../src/ui/phone-view.js";
import { qrMatrix } from "../src/ui/qr.js";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const OWNER = "person@example.com";
const HOST = "computer.example-name.ts.net";
const PORT = 7700;
const OURS = { TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORT}` } } } } };
const RUNNING = {
  BackendState: "Running",
  Self: { DNSName: `${HOST}.`, UserID: 7 },
  User: { "7": { LoginName: OWNER } },
  CurrentTailnet: { MagicDNSEnabled: true },
  CertDomains: [HOST],
};

/** A tailnet in memory that behaves as the commands do, and remembers every command line. */
function tailnet(over: { status?: unknown; serving?: unknown; refuse?: string } = {}) {
  const state = { status: "status" in over ? over.status : RUNNING, serving: (over.serving ?? {}) as Record<string, unknown>, refuse: over.refuse };
  const ran: string[][] = [];
  const run: Run = async (args) => {
    ran.push([...args]);
    const line = args.join(" ");
    if (line === ARGS.status.join(" ")) return { ok: state.status !== null, stdout: JSON.stringify(state.status), stderr: "" };
    if (line === ARGS.serving.join(" ")) return { ok: true, stdout: JSON.stringify(state.serving), stderr: "" };
    if (state.refuse) return { ok: false, stdout: "", stderr: state.refuse };
    if (line === ARGS.serve(PORT).join(" ")) state.serving = structuredClone(OURS);
    else if (line === ARGS.stopAll.join(" ")) state.serving = {};
    else if (line === ARGS.stopOurs.join(" ")) delete (state.serving as { Web: Record<string, { Handlers: Record<string, unknown> }> }).Web[`${HOST}:443`]!.Handlers["/"];
    else return { ok: false, stdout: "", stderr: `unknown command ${line}` };
    return { ok: true, stdout: "", stderr: "" };
  };
  return { state, ran, run };
}

/** `made`: the store already remembers that this page set the serving up. */
function setup(net: ReturnType<typeof tailnet>, over: { owner?: string; binary?: string | null; made?: boolean } = {}) {
  const wrote: string[] = [];
  const events: string[] = [];
  let owner = over.owner;
  const stored: { type: string; msg: string; at: string }[] = over.made ? [{ type: "tailscale.on", msg: `set up (port ${PORT})`, at: "2026-01-01T00:00:00.000Z" }] : [];
  let tick = 0;
  const it = new TailscaleSetup({
    port: () => PORT,
    owner: () => owner,
    writeOwner: async (login) => void (wrote.push(login), (owner = login)),
    record: (event) => {
      events.push(`${event.type} ${event.msg}`);
      stored.push({ ...event, at: new Date(Date.now() + tick++).toISOString() });
    },
    newest: (type) => stored.filter((event) => event.type === type).at(-1) ?? null,
    find: () => (over.binary === undefined ? "/stand-in/tailscale" : over.binary),
    run: () => net.run,
  });
  return { setup: it, wrote, events };
}

const changing = (ran: string[][]) => ran.filter((args) => !args.includes("status"));

describe("what it looks at before it speaks", () => {
  const step = async (over: Parameters<typeof tailnet>[0], extra: Parameters<typeof setup>[1] = {}) => (await setup(tailnet(over), extra).setup.look()).step;

  it("names one next step for each state", async () => {
    expect(await step({}, { binary: null })).toBe("install");
    expect(await step({ status: null })).toBe("start");
    for (const [BackendState, want] of [["NeedsLogin", "sign-in"], ["NoState", "sign-in"], ["NeedsMachineAuth", "approve"], ["Stopped", "connect"], ["Starting", "wait"]]) {
      expect(await step({ status: { BackendState } }), BackendState).toBe(want);
    }
    expect(await step({ status: { ...RUNNING, Self: { ...RUNNING.Self, Tags: ["tag:server"] } } })).toBe("tagged");
    expect(await step({ status: { ...RUNNING, CertDomains: null } })).toBe("https");
    expect(await step({ status: { ...RUNNING, CurrentTailnet: { MagicDNSEnabled: false } } })).toBe("https");
    expect(await step({})).toBe("ready");
    expect(await step({}, { owner: "other@example.com" })).toBe("account");
    expect(await step({ serving: OURS }, { owner: OWNER })).toBe("on");
    expect(await step({ serving: OURS }, { owner: "Person@Example.com" })).toBe("on");
    expect(await step({ serving: OURS })).toBe("ready");
  });

  it("sees what else is served on 443, and public access", async () => {
    const web = (proxy: string) => ({ TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: proxy } } } } });
    expect(await setup(tailnet({ serving: web("http://127.0.0.1:3000") })).setup.look()).toMatchObject({ step: "taken", ours: false, detail: "http://127.0.0.1:3000" });
    expect(await step({ serving: { TCP: { "443": { TCPForward: "127.0.0.1:22" } } } })).toBe("taken");
    expect(await step({ serving: { Foreground: { abc: web(`http://127.0.0.1:${PORT}`) } } })).toBe("taken");
    expect(await step({ serving: { TCP: { "8443": { HTTPS: true } }, Web: { [`${HOST}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } } })).toBe("ready");
    expect(await setup(tailnet({ serving: { ...OURS, AllowFunnel: { [`${HOST}:443`]: true } } }), { owner: OWNER }).setup.look()).toMatchObject({ step: "public", ours: true });
    expect(await step({ serving: { AllowFunnel: { [`${HOST}:443`]: true } } })).toBe("public");
    expect(on443(web(`http://localhost:${PORT}`), PORT)).toMatchObject({ ours: true, alone: true, other: null });
  });
});

describe("the press", () => {
  const confirmed = { host: HOST, account: OWNER };

  it("serves this port to the tailnet, then writes the owner, and records neither name nor account", async () => {
    const net = tailnet();
    const { setup: it, wrote, events } = setup(net);
    expect(await it.switchOn(confirmed)).toMatchObject({ ok: true, look: { step: "on", address: `https://${HOST}/ui/` } });
    expect(changing(net.ran)).toEqual([["serve", "--bg", "--https=443", "http://127.0.0.1:7700"]]);
    expect(wrote).toEqual([OWNER]);
    expect(events.map((line) => line.split(" ")[0])).toEqual(["tailscale.on", "tailscale.account"]);
    expect(events.join()).not.toMatch(/example/);
  });

  it("does nothing when what was shown is no longer so, or something else is there", async () => {
    for (const [net, asked] of [
      [tailnet(), { host: "another.example-name.ts.net", account: OWNER }],
      [tailnet(), { host: HOST, account: "other@example.com" }],
      [tailnet({ serving: { TCP: { "443": { TCPForward: "127.0.0.1:22" } } } }), confirmed],
      [tailnet({ serving: { AllowFunnel: { [`${HOST}:443`]: true } } }), confirmed],
    ] as const) {
      const { setup: it, wrote } = setup(net);
      expect(await it.switchOn(asked)).toMatchObject({ ok: false, error: "changed" });
      expect(changing(net.ran)).toEqual([]);
      expect(wrote).toEqual([]);
    }
  });

  it("leaves the settings alone when Tailscale refuses, and says what the person has to do", async () => {
    const cases = [
      ["Serve is not enabled on your tailnet. To enable, visit: https://login.tailscale.com/f/serve?node=abc", { error: "not_allowed_yet", page: "https://login.tailscale.com/f/serve?node=abc" }],
      ["sending serve config: Access denied: serve config denied", { error: "needs_operator", command: "sudo tailscale set --operator=$USER" }],
      ["something else went wrong", { error: "failed" }],
    ] as const;
    for (const [refuse, want] of cases) {
      const { setup: it, wrote } = setup(tailnet({ refuse }));
      expect(await it.switchOn(confirmed)).toMatchObject({ ok: false, ...want });
      expect(wrote).toEqual([]);
    }
  });

  it("ends only what is ours, whole or just its own path, and nothing else", async () => {
    const alone = tailnet({ serving: structuredClone(OURS) });
    expect(await setup(alone, { owner: OWNER, made: true }).setup.switchOff()).toMatchObject({ ok: true, look: { step: "ready" } });
    expect(changing(alone.ran)).toEqual([["serve", "--https=443", "off"]]);

    const beside = structuredClone(OURS) as { TCP: unknown; Web: Record<string, { Handlers: Record<string, unknown> }> };
    beside.Web[`${HOST}:443`]!.Handlers["/other"] = { Proxy: "http://127.0.0.1:3000" };
    const shared = tailnet({ serving: beside });
    expect(await setup(shared, { owner: OWNER, made: true }).setup.switchOff()).toMatchObject({ ok: true });
    expect(changing(shared.ran)).toEqual([["serve", "--https=443", "--set-path=/", "off"]]);
    expect(Object.keys((shared.state.serving as typeof beside).Web[`${HOST}:443`]!.Handlers)).toEqual(["/other"]);

    const theirs = tailnet({ serving: { TCP: { "443": { TCPForward: "127.0.0.1:22" } } } });
    expect(await setup(theirs).setup.switchOff()).toMatchObject({ ok: false, error: "changed" });
    expect(changing(theirs.ran)).toEqual([]);
  });

  it("ends nothing it did not set up, on this port, and says it was set up outside", async () => {
    const byHand = tailnet({ serving: structuredClone(OURS) });
    const { setup: it } = setup(byHand, { owner: OWNER });
    expect(await it.look()).toMatchObject({ step: "on", ours: true, made: false, address: `https://${HOST}/ui/` });
    expect(await it.switchOff()).toMatchObject({ ok: false, error: "not_made_here" });
    expect(changing(byHand.ran)).toEqual([]);

    // Letting the account in on serving somebody else set up does not make it this page's.
    const theirs = tailnet({ serving: structuredClone(OURS) });
    const second = setup(theirs);
    expect(await second.setup.look()).toMatchObject({ step: "ready", ours: true, made: false, address: `https://${HOST}/ui/` });
    expect(await second.setup.switchOn({ host: HOST, account: OWNER })).toMatchObject({ ok: true, look: { step: "on", made: false } });
    expect(await second.setup.switchOff()).toMatchObject({ ok: false, error: "not_made_here" });
    expect(changing(theirs.ran)).toEqual([]);
  });

  it("forgets what it set up once that is gone, so a later one by hand is not taken for it", async () => {
    const net = tailnet();
    const { setup: it, events } = setup(net);
    expect(await it.switchOn({ host: HOST, account: OWNER })).toMatchObject({ ok: true, look: { made: true } });
    net.state.serving = {};
    expect(await it.look()).toMatchObject({ made: false });
    expect(events.at(-1)).toMatch(/^tailscale\.off .*found ended/);
    net.state.serving = structuredClone(OURS);
    expect(await it.look()).toMatchObject({ step: "on", made: false });
  });

  it("keeps its way back while Tailscale is on another account or tailnet, which serves nothing", async () => {
    const net = tailnet();
    const { setup: it, events } = setup(net);
    expect(await it.switchOn({ host: HOST, account: OWNER })).toMatchObject({ ok: true, look: { made: true } });
    const ours = net.state.serving;
    for (const elsewhere of [
      { ...RUNNING, User: { "7": { LoginName: "other@example.com" } } },
      { ...RUNNING, Self: { ...RUNNING.Self, DNSName: "computer.another-name.ts.net." } },
    ]) {
      net.state.status = elsewhere;
      net.state.serving = {};
      expect(await it.look()).toMatchObject({ made: false });
      net.state.status = RUNNING;
      net.state.serving = ours;
      expect(await it.look()).toMatchObject({ step: "on", made: true });
    }
    // A machine that was renamed is the same account on the same tailnet.
    net.state.status = { ...RUNNING, Self: { ...RUNNING.Self, DNSName: "renamed.example-name.ts.net." } };
    expect(await it.look()).toMatchObject({ made: true });
    net.state.status = RUNNING;
    expect(events.join()).not.toMatch(/example|found ended/);
    expect(await it.switchOff()).toMatchObject({ ok: true });
  });

  it("says when Funnel opens this daemon on another port, and switches off only what it set up", async () => {
    const funnelled = (handlers: object, tcp: object = { HTTPS: true }) => ({
      TCP: { "443": { HTTPS: true }, "8443": tcp },
      Web: { ...OURS.Web, [`${HOST}:8443`]: { Handlers: handlers } },
      AllowFunnel: { [`${HOST}:8443`]: true },
    });
    for (const serving of [funnelled({ "/": { Proxy: `http://127.0.0.1:${PORT}` } }), funnelled({ "/x": { Proxy: `http://localhost:${PORT}/x` } }), funnelled({}, { TCPForward: `127.0.0.1:${PORT}` })]) {
      const net = tailnet({ serving });
      const { setup: it, wrote } = setup(net, { owner: OWNER, made: true });
      expect(await it.look()).toMatchObject({ step: "public", detail: "8443", made: true });
      expect(await it.switchOn({ host: HOST, account: OWNER })).toMatchObject({ ok: false, error: "changed" });
      expect(changing(net.ran)).toEqual([]);
      expect(wrote).toEqual([]);
    }
    // Something else's Funnel is not this daemon's business.
    expect((await setup(tailnet({ serving: funnelled({ "/": { Proxy: "http://127.0.0.1:3000" } }) }), { owner: OWNER }).setup.look()).step).toBe("on");
    expect(view({ step: "public", ours: true, made: true, detail: "8443" }, "")).toMatchObject({ stop: true, text: expect.stringContaining("on port 8443") });
  });

  it("has no path to funnel or reset: Tailscale is only ever started with the listed lines", () => {
    const lines = [ARGS.status, ARGS.serving, ARGS.serve(PORT), ARGS.stopAll, ARGS.stopOurs].flat();
    expect(lines.filter((word) => /funnel|reset/i.test(word))).toEqual([]);
    const source = readFileSync("src/tailscale/setup.ts", "utf8");
    const starts = [...source.matchAll(/(?<![#.\w])run\(([^)]*)/g)].map((m) => m[1]!);
    expect(starts.length).toBeGreaterThanOrEqual(4);
    expect(starts.filter((arg) => !/^(ARGS\.|there\.alone \? ARGS\.)/.test(arg))).toEqual([]);
  });
});

describe("finding and starting the program", () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "ts1-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("takes the one it is told, else the usual places", () => {
    expect(findTailscale({ ONEBROWSER_TAILSCALE: "/named/tailscale" }, (p) => p === "/named/tailscale")).toBe("/named/tailscale");
    expect(findTailscale({ ONEBROWSER_TAILSCALE: "/named/tailscale", PATH: "/usr/local/bin" }, (p) => p === "/usr/local/bin/tailscale")).toBeNull();
    expect(findTailscale({ PATH: "/a:/b" }, (p) => p === "/b/tailscale")).toBe("/b/tailscale");
    expect(findTailscale({ PATH: "" }, (p) => p.startsWith("/Applications/"))).toBe("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    expect(findTailscale({ PATH: "/a" }, () => false)).toBeNull();
  });

  it("starts a stand-in script and reads both of its outputs, ok or not", async () => {
    const script = join(dir, "tailscale");
    writeFileSync(script, `#!/bin/sh\n[ "$1" = status ] && { echo '{"BackendState":"Stopped"}'; exit 0; }\necho "Access denied" >&2; exit 1\n`);
    chmodSync(script, 0o755);
    expect(await runner(script)(ARGS.status)).toMatchObject({ ok: true, stdout: '{"BackendState":"Stopped"}\n' });
    expect(await runner(script)(ARGS.stopAll)).toMatchObject({ ok: false, stderr: "Access denied\n" });
  });
});

describe("the one setting it writes", () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "ts1-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the rest of the file, its comments and its mode, and applies at once", async () => {
    const file = join(dir, "profiles.yaml");
    const before = `# the person's own note\n${configYaml()}`;
    writeFileSync(file, before, { mode: 0o600 });
    const store = new ConfigStore(file);
    await store.load();
    await writeOwner(store, OWNER);
    const after = readFileSync(file, "utf8");
    expect(after).toContain("# the person's own note");
    expect(parseConfig(after).daemon.ui_identity.tailscale_user).toBe(OWNER);
    expect(store.current.config.daemon.ui_identity.tailscale_user).toBe(OWNER);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.new`)).toBe(false);
    expect({ ...parseConfig(after).daemon, ui_identity: undefined }).toEqual({ ...parseConfig(before).daemon, ui_identity: undefined });
  });

  it("adds the block where there is none, and refuses a file it can't read as written", () => {
    expect(withOwner("version: 1\n", OWNER)).toContain(`daemon:\n  ui_identity:\n    tailscale_user: ${OWNER}\n`);
    expect(withOwner("daemon:\n  port: 7700\n  ui_identity:\n", OWNER)).toContain(`ui_identity:\n    tailscale_user: ${OWNER}`);
    expect(() => withOwner("daemon: [unclosed\n", OWNER)).toThrow(/can't be read/);
  });
});

describe("the routes", () => {
  const TOKEN = "test-token-exampleddddddddddddddddd";
  let store: Store;
  let app: ReturnType<typeof buildApp>;
  let net: ReturnType<typeof tailnet>;

  beforeEach(async () => {
    store = new Store(":memory:");
    const config = parseConfig(configYaml((doc) => void (doc.daemon.ui_identity = { tailscale_user: OWNER })));
    const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: PORT, quietFile: TEST_QUIET_FILE });
    net = tailnet();
    app = buildApp({ logger: pino({ level: "silent" }), configStore: { current: { config } } as never, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => ({ user: OWNER, machine: "phone" }), tailscale: setup(net, { owner: OWNER }).setup });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    store.close();
  });

  const call = (method: "GET" | "POST", url: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }, remoteAddress = "127.0.0.1", payload?: object) =>
    app.inject({ method, url, headers, remoteAddress, ...(payload ? { payload } : {}) });

  it("answer the computer itself with the token", async () => {
    expect((await call("GET", "/api/tailscale")).json()).toMatchObject({ step: "ready", host: HOST, account: OWNER });
    expect((await call("POST", "/api/tailscale/on", undefined, undefined, { host: HOST, account: OWNER })).json()).toMatchObject({ ok: true, look: { step: "on" } });
    expect((await call("POST", "/api/tailscale/off", undefined, undefined, {})).json()).toMatchObject({ ok: true, look: { made: false } });
    expect((await call("POST", "/api/tailscale/on", undefined, undefined, {})).statusCode).toBe(400);
  });

  it("refuse the owner's own phone, through serve or straight from the tailnet, and anyone without the token", async () => {
    const relayed = { "x-forwarded-for": "100.64.0.9", "tailscale-user-login": OWNER };
    for (const [headers, from] of [[relayed, "127.0.0.1"], [{}, "100.64.0.9"], [{ authorization: `Bearer ${TOKEN}`, ...relayed }, "127.0.0.1"]] as const) {
      for (const [method, url] of [["GET", "/api/tailscale"], ["POST", "/api/tailscale/on"], ["POST", "/api/tailscale/off"]] as const) {
        expect((await call(method, url, headers, from, method === "POST" ? { host: HOST, account: OWNER } : undefined)).statusCode, `${method} ${url} ${from}`).toBe(403);
      }
    }
    expect((await call("GET", "/api/tailscale", {})).statusCode).toBe(401);
    expect(net.ran).toEqual([]);
  });
});

describe("the card on the page", () => {
  it("shows the name before HTTPS and before the press, one step at a time", () => {
    const ready = { step: "ready", ours: false, host: HOST, account: OWNER };
    for (const look of [ready, { ...ready, step: "https" }]) {
      expect(view(look, "")).toMatchObject({ press: { action: "confirm" }, text: expect.stringContaining(`called ${HOST}`) });
      expect(view(look, "").text).toContain("for good");
    }
    expect(view({ ...ready, step: "https" }, HOST)).not.toHaveProperty("press");
    expect(view(ready, HOST)).toMatchObject({ press: { action: "on" }, text: expect.stringContaining(OWNER) });
    expect(view({ step: "install", ours: false }, "")).toEqual({ text: expect.any(String), link: "https://tailscale.com/download" });
    const on = { ...ready, step: "on", ours: true, address: `https://${HOST}/ui/` };
    expect(view({ ...on, made: true }, "")).toMatchObject({ address: `https://${HOST}/ui/`, stop: true });
    // Set up outside onebrowser: the address, and no way to end it from here, in any step.
    expect(view(on, "")).toEqual({ text: expect.stringContaining("Already on, set up outside onebrowser"), address: `https://${HOST}/ui/` });
    for (const step of ["ready", "account", "public", "https"]) expect(view({ ...on, step, made: false }, HOST), step).not.toHaveProperty("stop");
    expect(view({ ...ready, step: "taken", detail: "http://127.0.0.1:3000" }, "")).not.toHaveProperty("press");
    expect(refusalView({ error: "needs_operator", command: "sudo tailscale set --operator=$USER" }).text).toContain("sudo tailscale set");
  });

  async function page(url: string, look: object) {
    const dom = new JSDOM(readFileSync("src/ui/index.html", "utf8"), { url, pretendToBeVisual: true });
    const calls: string[] = [];
    const globals = globalThis as unknown as Record<string, unknown>;
    const before = ["window", "document", "location", "localStorage", "fetch"].map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)] as const);
    const set = (name: string, value: unknown) => Object.defineProperty(globals, name, { configurable: true, writable: true, value });
    const confirms: string[] = [];
    const answer = { confirm: true };
    set("window", { confirm: (said: string) => (confirms.push(said), answer.confirm) });
    set("document", dom.window.document);
    set("location", dom.window.location);
    set("localStorage", dom.window.localStorage);
    set("fetch", async (path: string, init: { method: string; body?: string }) => {
      calls.push(`${init.method} ${path} ${init.body ?? ""}`.trim());
      return { status: 200, json: async () => (init.method === "GET" ? look : { ok: true, look: { step: "on", ours: true, made: true, account: OWNER, address: `https://${HOST}/ui/` } }) };
    });
    // A fresh copy of the module for each page.
    vi.resetModules();
    await import("../src/ui/phone.js");
    const $ = (id: string) => dom.window.document.getElementById(id)!;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    const close = () => {
      dom.window.close();
      for (const [name, descriptor] of before) if (descriptor) Object.defineProperty(globals, name, descriptor);
      else delete globals[name];
    };
    return { $, calls, confirms, answer, settle, close };
  }

  it("is not offered away from the computer", async () => {
    const away = await page(`https://${HOST}/ui/`, {});
    expect(away.$("phone-section").hidden).toBe(true);
    away.close();
  });

  it("asks nothing until opened, then walks from the name to the address", async () => {
    const here = await page("http://127.0.0.1:7700/ui/", { step: "ready", ours: false, host: HOST, account: OWNER });
    expect(here.$("phone-section").hidden).toBe(false);
    expect(here.calls).toEqual([]);
    here.$("ts-open").click();
    await here.settle();
    expect(here.calls).toEqual(["GET /api/tailscale"]);
    here.$("ts-press").click();
    expect(here.calls).toHaveLength(1);
    expect(here.$("ts-press").textContent).toBe("Switch it on");
    // Card W5: switching on is asked once more by the browser itself, and a no there sends nothing.
    here.answer.confirm = false;
    here.$("ts-press").click();
    await here.settle();
    expect(here.calls).toHaveLength(1);
    expect(here.confirms).toEqual([expect.stringMatching(new RegExp(`${OWNER}.*${HOST}`))]);
    here.answer.confirm = true;
    here.$("ts-press").click();
    await here.settle();
    expect(here.calls[1]).toBe(`POST /api/tailscale/on {"host":"${HOST}","account":"${OWNER}"}`);
    expect(here.$("ts-address").textContent).toBe(`https://${HOST}/ui/`);
    expect(here.$("ts-qr").querySelector("svg")).not.toBeNull();
    expect(here.$("ts-stop").hidden).toBe(false);
    here.close();
  });
});

describe("the QR code", () => {
  it("is the one macOS's barcode reader read back on 25 December 2026, and nothing past 213 bytes", () => {
    const drawn = qrMatrix(`https://${HOST}/ui/`)!.map((row) => row.map(Number).join("")).join("\n");
    expect(createHash("sha256").update(drawn).digest("hex")).toBe("1b548c2cae1091f8c843c8820a8221d38747dbda2c046e67d031158944901bd2");
    expect(qrMatrix("u".repeat(213))).toHaveLength(57);
    expect(qrMatrix("u".repeat(214))).toBeNull();
  });
});
