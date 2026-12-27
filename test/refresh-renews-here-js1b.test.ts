/**
 * Card JS1b (24 December 2026): `refresh.renews_here: false` says in this machine's own config that it makes no renewal of the pass. The schedule starts none, a pressed Refresh is
 * refused by name, the card waits for no first press, and the config keeps its key through a round of parsing. Absent and true are as before.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { buildApp } from "../src/api/server.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parseConfig } from "../src/config/load.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadRecipes } from "../src/recipes/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const runs: string[] = [];
vi.mock("../src/recipes/run.ts", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    runRefresh: async (registry: Registry, profile: { id: string }, ...rest: unknown[]) => {
      runs.push(profile.id);
      return (real["runRefresh"] as (...a: unknown[]) => Promise<unknown>)(registry, profile, ...rest);
    },
  };
});

await loadRecipes();

const TOKEN = "xxxx-token-js1bjs1bjs1bjs1bjs1b";
const logger = pino({ level: "silent" });
const NEVER = "2026-01-01T00:00:00.000Z";
let dir = "";
beforeEach(() => {
  runs.length = 0;
  dir = mkdtempSync(join(tmpdir(), "js1b-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function docFor(name: string, renews?: boolean, holds = false): any {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles = [
    doc.profiles[0],
    {
      id: "pgcmls",
      class: "subs",
      cdp_port: 7711,
      domains: ["pgcmls.info", "nytimes.com"],
      refresh: { recipe: "pgcmls-nytimes", margin: "2h", ...(renews === undefined ? {} : { renews_here: renews }) },
      secrets: { username: "env:JS1B_USER", password: "env:JS1B_PASSWORD" },
    },
  ];
  if (holds) doc.holds = { enabled: true, identities: ["anon", "pgcmls"], prefer: { pgcmls: "mini" }, peers: ["mini", "linuxbox"] };
  return doc;
}
function node(name: string, renews?: boolean, holds = false): { registry: Registry; store: Store } {
  const store = new Store(":memory:");
  const registry = new Registry({ config: parseConfig(yaml(docFor(name, renews, holds))), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => null });
  return { registry, store };
}
const tick = (registry: Registry) => new KeepaliveScheduler({ registry, logger: { info() {}, warn() {}, error() {}, debug() {}, child: () => ({}) } as never }).tick();
const due = (store: Store) => store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: null, last_result: null, next_at: NEVER, expires_at: null });

describe("the key", () => {
  it.each([
    [undefined, true],
    [true, true],
    [false, false],
  ])("renews_here %s is read as %s", (given, read) => {
    expect((node("mini", given as boolean | undefined).registry.profile("pgcmls") as any).refresh.renews_here).toBe(read);
  });

  it("is a strict block: a key that is not one of its own is refused, so a build from before it refuses the line (docs/operations.md says to take it out before going back)", () => {
    const doc = docFor("mini", false);
    doc.profiles[1].refresh.not_a_key = true;
    expect(() => parseConfig(yaml(doc))).toThrow();
  });
});

describe("the schedule", () => {
  it("starts the pass's recipe where it is absent or true, and none where it is false; the due time is left as it was", async () => {
    for (const renews of [undefined, true]) {
      runs.length = 0;
      const { registry, store } = node("mini", renews);
      due(store);
      await tick(registry);
      expect(runs, `renews_here ${renews}`).toEqual(["pgcmls"]);
    }
    runs.length = 0;
    const { registry, store } = node("mini", false);
    due(store);
    await tick(registry);
    expect(runs).toEqual([]);
    expect(store.keepalive("pgcmls").next_at).toBe(NEVER);
  });
});

describe("a pressed Refresh", () => {
  async function press(renews: boolean | undefined): Promise<{ status: number; body: any; events: string[] }> {
    const file = join(dir, "profiles.yaml");
    writeFileSync(file, yaml(docFor("mini", renews)));
    const configStore = new ConfigStore(file);
    await configStore.load();
    const { registry } = node("mini", renews);
    const app = buildApp({ logger, configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null });
    await app.ready();
    try {
      const answer = await app.inject({ method: "POST", url: "/api/profiles/pgcmls/refresh", headers: { authorization: `Bearer ${TOKEN}` } });
      return { status: answer.statusCode, body: answer.json(), events: registry.status().events.filter((e) => e.type.startsWith("refresh.")).map((e) => e.type) };
    } finally {
      await app.close();
    }
  }

  it("is refused by name where it is false, and starts and reads nothing", async () => {
    const answer = await press(false);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ error: "not_renewed_here", profile: "pgcmls" });
    expect(answer.events).toEqual([]);
    expect(runs).toEqual(["pgcmls"]); // the route called it, and it threw before anything was read
  });

  it("is not that answer where it is true or absent", async () => {
    for (const renews of [true, undefined]) expect((await press(renews)).body, `renews_here ${renews}`).not.toMatchObject({ error: "not_renewed_here" });
  });
});

describe("the card", () => {
  const first = (registry: Registry) => (registry.status().profiles.find((p) => p.id === "pgcmls") as { first_sign_in?: string }).first_sign_in;

  it("waits for a first press where it is absent or true (V7), and does not where it is false", () => {
    expect(first(node("linuxbox", undefined, true).registry)).toBe("waiting");
    expect(first(node("linuxbox", true, true).registry)).toBe("waiting");
    expect(first(node("linuxbox", false, true).registry)).toBeUndefined();
  });
});

describe("the card's hover", () => {
  it("says the access is renewed on the other machine where the sentence is the one renews_here: false gives, and keeps the old words for every other obstacle", () => {
    const app = readFileSync(join(import.meta.dirname, "..", "src", "ui", "app.js"), "utf8");
    expect(app).toContain("This access is renewed on the other machine. Nothing to press here.");
    expect(app).toContain("This machine renews this access, and something stands in the way.");
    expect(app).toContain(`why === "this pass can't be renewed on this machine"`);
  });
});
