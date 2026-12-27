/**
 * What a caller without a token could make the daemon hold. What this file starts: the API in this process without listening, an empty store in memory and a
 * made-up token; the DNS responder on a loopback port of its own with a made-up name; no browser, nothing off this machine.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forgetIdentities, identify } from "../src/api/identity.ts";
import { buildApp, REFUSAL_LINES } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { startResponder } from "../src/dns/responder.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "token-less-"));
const store = new Store(":memory:");
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  writeFileSync(join(dir, "profiles.yaml"), configYaml());
  const configStore = new ConfigStore(join(dir, "profiles.yaml"));
  await configStore.load();
  const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: "MADEUP-xxxxn", version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("refused requests, each to a path of the caller's choosing", () => {
  it("write only so many lines a minute, each path cut short", async () => {
    for (let i = 0; i < REFUSAL_LINES * 3; i++) {
      const answer = await app.inject({ method: "GET", url: `/api/nothing-${i}-${"x".repeat(i === 0 ? 4_000 : 1)}` });
      expect(answer.statusCode).toBe(401);
    }
    const lines = store.recentEvents(1_000).filter((event) => event.type === "auth.refused");
    expect(lines).toHaveLength(REFUSAL_LINES + 1);
    expect(lines.filter((event) => event.msg === "more refusals this minute are not listed")).toHaveLength(1);
    expect(Math.max(...lines.map((event) => event.msg.length))).toBeLessThan(500);
  });
});

describe("requests that arrive together from one tailnet address", () => {
  it("start one lookup of who is there", async () => {
    forgetIdentities();
    let lookups = 0;
    const whois = async () => {
      lookups += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { machine: "tab.example.ts.net", user: "someone@example.test" };
    };
    const all = await Promise.all(Array.from({ length: 40 }, () => identify({ ip: "100.84.65.35", headers: {}, method: "GET" }, whois)));
    expect(lookups).toBe(1);
    expect(new Set(all.map((identity) => identity?.user))).toEqual(new Set(["someone@example.test"]));
    forgetIdentities();
  });
});

describe("a TCP caller of the DNS responder who goes on sending", () => {
  it("is asked about once", async () => {
    let questions = 0;
    const responder = await startResponder(
      {
        domains: () => ["example.com"],
        modeFor: () => {
          questions += 1;
          return "via";
        },
        selfAddress: () => "100.64.0.1",
        logger: pino({ level: "silent" }),
      },
      { port: 0, address: "127.0.0.1" },
    );
    try {
      const name = Buffer.from("\x07example\x03com\x00", "latin1");
      const query = Buffer.concat([Buffer.from([0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), name, Buffer.from([0, 1, 0, 1])]);
      const framed = Buffer.concat([Buffer.from([0, query.length]), query]);
      await new Promise<void>((done) => {
        const socket = connect({ port: responder.port, host: "127.0.0.1", allowHalfOpen: true }, () => {
          let sent = 0;
          const more = () => {
            if (sent++ === 5) return socket.end(done);
            socket.write(framed, () => setTimeout(more, 20));
          };
          more();
        });
        socket.on("data", () => {});
        socket.on("error", () => done());
      });
      expect(questions).toBe(1);
    } finally {
      await responder.stop();
    }
  });
});
