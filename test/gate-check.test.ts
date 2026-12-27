/** The gate check run by the daemon: a stand-in script, made-up values, no request to anyone. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { makeGateCheck } from "../src/home-archive/gate-check.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const VALUES = { ARCHIVE_CREDENTIALS: "/made/up/key.json", ARCHIVE_GATE_URL: "https://made-up.example.invalid/gate" };
const TOKEN = "test-token-exampleggggggggggggggggg";
let dir: string;
let worker: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gate-check-"));
  worker = join(dir, "functions-corpus", "lib", "archive", "main.js");
  mkdirSync(join(dir, "functions-corpus", "mini"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const script = (text: string) => writeFileSync(join(dir, "functions-corpus", "mini", "check-gate.mjs"), text);
const check = (values: Record<string, string> = VALUES, timeoutMs?: number) => makeGateCheck({ worker: () => worker, secrets: async () => values, ...(timeoutMs ? { timeoutMs } : {}) });

describe("the gate check", () => {
  it("gives the script two names and nothing of the daemon's own, and repeats its sentence", async () => {
    script(`const names = Object.keys(process.env).filter((n) => !["PATH", "ARCHIVE_CREDENTIALS", "ARCHIVE_GATE_URL"].includes(n) && !n.startsWith("__")); console.log(names.length || !process.env.ARCHIVE_GATE_URL ? "wrong names" : "OK: the gate lets this key in"); `);
    expect(await check()()).toEqual({ ok: true, says: "OK: the gate lets this key in" });
    script(`console.log("not set: ARCHIVE_GATE_URL"); process.exit(1);`);
    expect(await check({})()).toEqual({ ok: false, says: "not set: ARCHIVE_GATE_URL" });
  });

  it("repeats no value, address or second line", async () => {
    for (const text of ["process.env.ARCHIVE_GATE_URL", "process.env.ARCHIVE_CREDENTIALS", "'see https://x.example'", "'me@x.example'", "'one\\ntwo'", "'x'.repeat(60)", "''"]) {
      script(`console.log(${text}); process.exit(1);`);
      expect(await check()()).toEqual({ ok: false, says: "the gate check said something that is not repeated here" });
    }
  });

  it("ends one that hangs, runs one at a time, and says when there is none", async () => {
    script("setInterval(() => {}, 1000);");
    expect((await check(VALUES, 300)()).says).toContain("did not finish");
    script(`console.log("fine")`);
    const one = check();
    expect(one()).toBe(one());
    await one();
    rmSync(join(dir, "functions-corpus", "mini", "check-gate.mjs"));
    expect((await check()()).says).toContain("has no gate check");
    expect((await makeGateCheck({ worker: () => null, secrets: async () => ({}) })()).ok).toBe(false);
  });

  it("answers the token on this machine alone", async () => {
    const file = join(dir, "profiles.yaml");
    writeFileSync(file, configYaml());
    const configStore = new ConfigStore(file);
    await configStore.load();
    const store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    let ran = 0;
    const app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, gateCheck: async () => (ran++, { ok: true, says: "OK" }) });
    await app.ready();
    const ask = async (remoteAddress: string, headers: Record<string, string>) => (await app.inject({ method: "POST", url: "/api/home-archive/gate-check", remoteAddress, headers })).statusCode;
    const bearer = { authorization: `Bearer ${TOKEN}` };
    expect(await ask("127.0.0.1", {})).toBe(401);
    expect(await ask("100.64.0.9", bearer)).toBe(403);
    expect(await ask("127.0.0.1", { ...bearer, "x-forwarded-for": "100.64.0.9" })).toBe(403);
    expect(ran).toBe(0);
    expect(await ask("127.0.0.1", bearer)).toBe(200);
    expect(ran).toBe(1);
    await app.close();
    store.close();
  });
});
