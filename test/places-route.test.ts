/** Adding a place over the daemon's own API: the key and this computer, both, and what the answers say. No browser, nothing off this machine. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { firstConfigText } from "../src/config/first.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Places, type PlacesDeps } from "../src/places/service.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { TEST_QUIET_FILE } from "./helpers.ts";

const TOKEN = "MADEUP-places-key";
const KEY = { authorization: `Bearer ${TOKEN}` };
let dir: string;
let file: string;
let app: ReturnType<typeof buildApp>;
let settled: string[];
let open: Set<string>;
let over: Partial<PlacesDeps>;

async function start(): Promise<void> {
  const store = new ConfigStore(file);
  await store.load();
  const registry = new Registry({ config: store.current.config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  store.on("change", (next) => registry.updateConfig(next.config));
  const places = new Places({ store, chrome: () => true, screen: () => true, windowOpen: (id) => open.has(id), settle: (id) => void settled.push(id), record: () => undefined, portBusy: async () => false,
    running: () => true, used: () => false, dataDir: (id) => `/made-up/data/${id}`, visit: async () => null, openWindow: async () => true, waiting: () => null, proven: () => false, lastVisit: () => null, pressure: async () => 1,
    saw: () => null, byWord: () => null, handClosed: () => false, done: async () => ({ status: 200, body: { auth: "ok" } }), settleByWord: (id) => void settled.push(id), ...over });
  app = buildApp({ logger: pino({ level: "silent" }), configStore: store, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, places });
  await app.ready();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "onebrowser-places-route-"));
  file = join(dir, "profiles.yaml");
  writeFileSync(file, firstConfigText("new-mac"), { mode: 0o600 });
  settled = [];
  open = new Set();
  over = {};
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const post = (url: string, payload?: object, headers: Record<string, string> = KEY, remoteAddress = "127.0.0.1") =>
  app.inject({ method: "POST", url, headers, remoteAddress, ...(payload ? { payload } : {}) });
const ADD = { address: "https://www.example.com/account" };

describe("adding and taking away a place", () => {
  it("adds it and takes it away, the file as it was", async () => {
    over = { visit: async () => ({ result: "ok", url: ADD.address, form: null, box: false }) };
    await start();
    const before = readFileSync(file, "utf8");
    const added = await post("/api/places", ADD);
    expect(added.statusCode).toBe(200);
    expect(added.json()).toEqual({ id: "place-example-com", domain: "example.com", window: true });
    expect(readFileSync(file, "utf8")).toContain("domains: [example.com]");
    const removed = await post("/api/places/place-example-com/remove");
    expect(removed.statusCode).toBe(200);
    expect(settled).toEqual(["place-example-com"]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("says at Add that the first look failed, and still opens the window", async () => {
    await start();
    expect((await post("/api/places", ADD)).json()).toEqual({ id: "place-example-com", domain: "example.com", window: true, look: "failed" });
  });

  it.each([
    ["no key", {}, "127.0.0.1", 401],
    ["another computer", KEY, "192.168.1.20", 403],
    ["the tailnet", KEY, "100.101.102.103", 403],
    ["passed on by Tailscale", { ...KEY, "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.101.102.103" }, "127.0.0.1", 403],
    ["passed on by a proxy", { ...KEY, "x-forwarded-for": "100.101.102.103" }, "127.0.0.1", 403],
  ])("is refused with %s, and writes nothing", async (_name, headers, address, status) => {
    await start();
    const before = readFileSync(file, "utf8");
    for (const url of ["/api/places", "/api/places/place-example-com/remove"]) {
      expect((await post(url, ADD, headers as Record<string, string>, address)).statusCode, url).toBe(status);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it.each([
    ["a bad address", { address: "http://example.com/" }, 400, "bad_address"],
    ["Google", { address: "https://mail.google.com/" }, 400, "google"],
    ["no address", {}, 400, "bad_address"],
  ])("answers %s in words", async (_name, body, status, error) => {
    await start();
    const answer = await post("/api/places", body);
    expect([answer.statusCode, answer.json().error]).toEqual([status, error]);
    expect(answer.json().message).toEqual(expect.any(String));
  });

  it.each([
    ["no Chrome", { chrome: () => false }, "no_chrome"],
    ["no screen", { screen: () => false }, "no_screen"],
  ])("refuses with %s before it writes", async (_name, deps, error) => {
    over = deps;
    await start();
    const before = readFileSync(file, "utf8");
    const answer = await post("/api/places", ADD);
    expect([answer.statusCode, answer.json().error]).toEqual([409, error]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("neither lists nor takes away a sign-in written by hand, whatever it is called", async () => {
    const theirs = `${firstConfigText("new-mac")}  - { id: place-theirs-org, class: subs, cdp_port: 7712, domains: [theirs.org] }\n`;
    writeFileSync(file, theirs, { mode: 0o600 });
    await start();
    const listed = await app.inject({ method: "GET", url: "/api/places", headers: KEY, remoteAddress: "127.0.0.1" });
    expect(listed.json().places).toEqual([]);
    for (const url of ["/api/places/place-theirs-org/remove", "/api/places/place-theirs-org/signin"]) expect((await post(url)).statusCode, url).toBe(404);
    expect(readFileSync(file, "utf8")).toBe(theirs);
  });

  it("takes nothing away that was written by hand, and nothing with its window open", async () => {
    await start();
    expect((await post("/api/places/anon/remove")).statusCode).toBe(404);
    expect((await post("/api/places/place-nothing/remove")).statusCode).toBe(404);
    await post("/api/places", ADD);
    open.add("place-example-com");
    const answer = await post("/api/places/place-example-com/remove");
    expect([answer.statusCode, answer.json().error]).toEqual([409, "window_open"]);
    expect(readFileSync(file, "utf8")).toContain("place-example-com");
  });
});

describe("Done and the person's word", () => {
  const OURS = { ...KEY, host: "127.0.0.1:7700", origin: "http://127.0.0.1:7700" };
  const ROUTES = ["/api/places/place-example-com/done", "/api/places/place-example-com/by-word"];
  const SAW = "You pressed Done, and the sign-in form was still there.";

  it.each([
    ["no key", { host: OURS.host, origin: OURS.origin }, "127.0.0.1", 401],
    ["another computer", OURS, "192.168.1.20", 403],
    ["passed on by a proxy", { ...OURS, "x-forwarded-for": "100.101.102.103" }, "127.0.0.1", 403],
    ["a program, which sends no Origin", { ...KEY, host: OURS.host }, "127.0.0.1", 403],
    ["a page on another port", { ...OURS, origin: "http://127.0.0.1:9000" }, "127.0.0.1", 403],
    ["a name pointed at this computer", { ...KEY, host: "example.com:7700", origin: "http://example.com:7700" }, "127.0.0.1", 403],
  ])("are refused with %s", async (_name, headers, address, status) => {
    over = { saw: () => SAW, windowOpen: () => false };
    await start();
    await post("/api/places", ADD);
    const before = readFileSync(file, "utf8");
    for (const url of ROUTES) expect((await post(url, {}, headers as Record<string, string>, address)).statusCode, url).toBe(status);
    expect([readFileSync(file, "utf8"), settled]).toEqual([before, []]);
  });

  it("add, sign in and remove refuse another page, and take a program or our own page", async () => {
    await start();
    const before = readFileSync(file, "utf8");
    const urls = ["/api/places", "/api/places/place-example-com/signin", "/api/places/place-example-com/remove"];
    for (const origin of ["http://127.0.0.1:9000", "https://example.com", "null"]) {
      for (const url of urls) expect((await post(url, ADD, { ...OURS, origin })).statusCode, `${url} ${origin}`).toBe(403);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
    // Our own page adds it; a program, which sends no Origin, takes it away.
    expect((await post(urls[0]!, ADD, OURS)).statusCode).toBe(200);
    expect((await post(urls[2]!)).statusCode).toBe(200);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("are answered to the page at either name of this computer", async () => {
    over = { saw: () => SAW };
    await start();
    await post("/api/places", ADD);
    const answer = await post(ROUTES[1]!, {}, { ...KEY, host: "localhost:7700", origin: "http://localhost:7700" });
    expect([answer.statusCode, answer.json()]).toEqual([200, { by_your_word: true }]);
    expect(settled).toEqual(["place-example-com"]);
  });

  it("refuses a word nothing asked for, and a Done with no window, in words", async () => {
    await start();
    await post("/api/places", ADD);
    const word = await post(ROUTES[1]!, {}, OURS);
    expect([word.statusCode, word.json().error]).toEqual([409, "no_look"]);
    expect(word.json().message).toContain("press Done");
    const done = await post(ROUTES[0]!, {}, OURS);
    expect([done.statusCode, done.json().error]).toEqual([409, "no_window"]);
    expect(settled).toEqual([]);
  });
});
