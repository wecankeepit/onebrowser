/** One request to the Archive while its stop is on (src/home-archive/one-look.ts): that it is one, and that the stop stays. Nothing here reaches the Archive. */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { LOOK_AFTER_ANY_MS, LOOK_AGAIN_MS, LOOK_NOW_AFTER_MS, LOOK_AS, LOOK_AT, LOOKED, makeOneLook, saidIn, type OneLookDeps } from "../src/home-archive/one-look.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, configYaml, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const TOKEN = "test-token";
const STOP = "2099-01-01T00:00:00.000Z";
let store: Store;
let registry: Registry;
beforeEach(() => {
  store = new Store(":memory:");
  const doc = { ...(baseConfig() as Record<string, unknown>), home_archive: { archive_not_before: STOP } };
  registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
});
afterEach(() => store.close());

type Reply = (response: ServerResponse) => void;
let server: Server;
let url: string;
let reply: Reply;
/** What reached the server: a real one, since a client that sends again by itself shows nowhere else. */
let asked: { url: string | undefined; agent: string | undefined }[];
beforeEach(async () => {
  asked = [];
  server = createServer((request, response) => {
    asked.push({ url: request.url, agent: request.headers["user-agent"] });
    reply(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/one`;
});
afterEach(() => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done()))));

const says = (status: number, body = "", headers: Record<string, string> = {}): Reply => (response) => void response.writeHead(status, headers).end(body);
function look(more: Partial<OneLookDeps> = {}) {
  return makeOneLook({
    archive: registry.homeArchive,
    worker: () => true,
    lookedSince: (since) => store.eventsOfType(LOOKED, { since, limit: 1 }).length > 0,
    record: (event) => registry.record(event),
    url,
    ...more,
  });
}

describe("one request past the stop", () => {
  it("asks once under the worker's name, is counted, and leaves the stop", async () => {
    reply = says(200, "<p>saved</p>");
    const before = registry.homeArchive.base().timestamps.length;
    expect(await look()()).toMatchObject({ sent: true, status: 200, said: null, bytes: 12, stoppedUntil: STOP });
    expect(asked).toEqual([{ url: "/one", agent: LOOK_AS }]);
    expect(registry.homeArchive.base().timestamps.length).toBe(before + 1);
    expect(await registry.homeArchive.ask("replay", { cdx: 0 })).toMatchObject({ go: false, until: STOP });
    expect(LOOK_AT).toMatch(/^https:\/\/web\.archive\.org\/web\/\d{14}id_\/http:\/\/www\.fda\.gov\/cdrh\/pdf\/k\d{6}\.pdf$/);
  });

  it.each([301, 302, 307, 401, 407, 408, 421, 425, 429, 500, 503])("sends one, whatever the answer: %i", async (status) => {
    reply = says(status, "no", { location: "/two", "retry-after": "0", "www-authenticate": "Basic" });
    expect(await look()()).toMatchObject({ sent: true, status, said: "no", moved: status < 400 ? "/two" : null, stoppedUntil: STOP });
    await new Promise((done) => setTimeout(done, 50));
    expect(asked).toHaveLength(1);
  });

  it("sends one where the line is dropped, and says whether there was an answer", async () => {
    reply = (response) => void response.destroy();
    expect(await look()()).toMatchObject({ sent: true, status: null, said: "no answer (ECONNRESET)" });
    expect(asked).toHaveLength(1);
    reply = (response) => {
      response.writeHead(200, { "content-length": "100" });
      response.write("half", () => response.destroy());
    };
    expect(await look({ lookedSince: () => false, now: () => Date.now() + 2 * LOOK_AGAIN_MS })()).toMatchObject({ sent: true, status: 200, said: "the page broke off (ECONNRESET)" });
    expect(asked).toHaveLength(2);
  });

  it("comes to an end where the answer wants the connection for something else (101), and only once however an answer ends", async () => {
    reply = (response) => void response.socket!.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n");
    const go = look({ lookedSince: () => false, now: () => Date.now() + 2 * LOOK_AGAIN_MS });
    expect(await go()).toMatchObject({ sent: true, status: null, said: "no answer (closed)" });
    expect(asked).toHaveLength(1);
    // More than is read of a page: cut there, and not called broken off for it.
    reply = says(200, "x".repeat(300_000));
    expect(await look({ lookedSince: () => false, now: () => Date.now() + 4 * LOOK_AGAIN_MS })()).toMatchObject({ sent: true, status: 200, said: null, bytes: 200_000 });
    expect(asked).toHaveLength(2);
  });

  it("gives a refusal's words without anybody's address, and its Retry-After", async () => {
    const page = "<style>x{}</style><h1>Too Many Requests</h1><p>From 203.0.113.9 or 2001:db8::7, write to info@example.test at 12:08</p>";
    reply = says(429, page, { "retry-after": "120" });
    expect(await look()()).toMatchObject({ status: 429, retryAfterMs: 120_000, said: "Too Many Requests From [address] or [address], write to [e-mail] at 12:08" });
    const kept = JSON.stringify(store.eventsOfType("home_archive.look_answered", { since: "2000" }));
    expect(kept).not.toMatch(/203\.0|2001:db8/);
    expect(kept).toContain("Retry-After 120 s");
  });

  it("does not go again within a day, nor within twelve hours of anybody's request to the Archive", async () => {
    reply = says(200);
    const at = Date.now();
    expect(await look()()).toMatchObject({ sent: true });
    expect(await look({ now: () => at + LOOK_AFTER_ANY_MS + 60_000 })()).toMatchObject({ sent: false, why: expect.stringContaining("a day ago") });
    // The hold's counts came from another computer, whose events are not here.
    expect(await look({ lookedSince: () => false })()).toMatchObject({ sent: false, why: expect.stringContaining("twelve hours") });
    expect(asked).toHaveLength(1);
    expect(await look({ now: () => at + LOOK_AGAIN_MS + 60_000 })()).toMatchObject({ sent: true });
    expect(asked).toHaveLength(2);
  });

  it("goes ten minutes after the worker's request on the owner's \"now\", and once: not within twelve hours of another look", async () => {
    reply = says(429, "no");
    const at = Date.now();
    registry.homeArchive.base().record(at);
    expect(await look()()).toMatchObject({ sent: false, why: expect.stringContaining("twelve hours") });
    expect(await look({ now: () => at + LOOK_NOW_AFTER_MS - 1000 })({ now: true })).toMatchObject({ sent: false, why: expect.stringContaining("ten minutes") });
    // The events' own times are the real clock's, so what was looked at is said here.
    let last: number | null = null;
    const seen = (ms: number) => look({ now: () => ms, lookedSince: (since) => last !== null && last >= Date.parse(since) });
    const first = at + LOOK_NOW_AFTER_MS + 1000;
    expect(await seen(first)({ now: true })).toMatchObject({ sent: true, status: 429, stoppedUntil: STOP });
    last = first;
    expect(await seen(first + LOOK_NOW_AFTER_MS + 1000)({ now: true })).toMatchObject({ sent: false, why: expect.stringContaining("twelve hours") });
    expect(asked).toHaveLength(1);
  });

  it("sends one of two asked at once, and none where another computer holds the budget or no worker runs", async () => {
    reply = says(200);
    const go = look();
    expect((await Promise.all([go(), go()])).filter((one) => one.sent)).toHaveLength(1);
    expect(asked).toHaveLength(1);
    const elsewhere = { base: () => ({ blockedUntil: () => Date.now() + 1000 }) } as never;
    expect(await look({ archive: elsewhere })()).toMatchObject({ sent: false, why: expect.stringContaining("another computer") });
    expect(await look({ worker: () => false })()).toMatchObject({ sent: false, why: expect.stringContaining("no Archive worker") });
    expect(asked).toHaveLength(1);
  });

  it("reads a long page's words quickly", () => {
    for (const piece of ["<", "<script", "a@", "a", "1:", "&nbsp;"]) {
      const from = performance.now();
      saidIn(piece.repeat(200_000 / piece.length));
      expect(performance.now() - from).toBeLessThan(500);
    }
  });

  it("leaves a time of day alone and says nothing of an empty page", () => {
    expect(saidIn("<b>at 12:08:31 today</b>")).toBe("at 12:08:31 today");
    expect(saidIn("<html></html>")).toBeNull();
  });

  it("answers the token on this machine alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "one-look-"));
    try {
      const file = join(dir, "profiles.yaml");
      writeFileSync(file, configYaml());
      const configStore = new ConfigStore(file);
      await configStore.load();
      let ran = 0;
      const said: unknown[] = [];
      const app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, archiveLook: async (asked) => (ran++, said.push(asked), { sent: false, why: "test" }) });
      await app.ready();
      const ask = async (remoteAddress: string, headers: Record<string, string>) => (await app.inject({ method: "POST", url: "/api/home-archive/look", remoteAddress, headers })).statusCode;
      const bearer = { authorization: `Bearer ${TOKEN}` };
      expect(await ask("127.0.0.1", {})).toBe(401);
      expect(await ask("100.64.0.9", bearer)).toBe(403);
      expect(await ask("127.0.0.1", { ...bearer, "x-forwarded-for": "100.64.0.9" })).toBe(403);
      expect(ran).toBe(0);
      expect(await ask("127.0.0.1", bearer)).toBe(200);
      expect(ran).toBe(1);
      for (const payload of [{ now: true }, { now: "yes" }]) await app.inject({ method: "POST", url: "/api/home-archive/look", remoteAddress: "127.0.0.1", headers: bearer, payload });
      expect(said).toEqual([{ now: false }, { now: true }, { now: false }]);
      await app.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
