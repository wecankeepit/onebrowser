/**
 * Card J1a (contract multi-node §12.1): a run-once job is held as the identity `job-<name>`, and only the holder runs it. The gate every
 * job asks, the feeds' tick, and a standby's make refused with the node that holds it. The front page's, the twin's and the guard's
 * cases are in front-page-pages.test.ts, bmoretgif-requests.test.ts, bmoretgif-source-settings.test.ts and holds-r1.test.ts.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import type { FeedPoller } from "../src/feeds/poll.ts";
import { FeedScheduler } from "../src/feeds/schedule.ts";
import { FRONT_PAGE_JOB, jobBlock, jobIdentity, pageJobName } from "../src/holds/jobs.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

type Holds = NonNullable<Parameters<typeof jobBlock>[0]>;
/** A hold manager's answers, by hand: what it governs, what it holds and who holds the rest. */
function holds(over: { governs?: string[]; usable?: string[]; held?: string[]; holders?: Record<string, string> } = {}): Holds {
  return {
    node: "linuxbox",
    governs: (id) => (over.governs ?? []).includes(id),
    usable: (id) => (over.usable ?? []).includes(id),
    held: (id) => (over.held ?? []).includes(id),
    holder: (id) => over.holders?.[id] ?? null,
  };
}

describe("the job gate (card J1a)", () => {
  it("names a job's identity, the front page's and a page's", () => {
    expect(jobIdentity("feeds")).toBe("job-feeds");
    expect(pageJobName("front")).toBe(FRONT_PAGE_JOB);
    expect(jobIdentity(pageJobName("front"))).toBe("job-front-page");
    expect(jobIdentity(pageJobName("localnews"))).toBe("job-localnews");
  });

  it("under no hold (no holds, or no `job-*` named) it is the mini's alone (card V4)", () => {
    for (const none of [null, undefined, holds({ governs: ["anon", "gsearch"] }), holds({ governs: ["anon"], holders: { "job-feeds": "mini" } })]) {
      expect(jobBlock(none, "feeds", "mini")).toBeNull();
      expect(jobBlock(none, "feeds", "linuxbox")).toBe("job-feeds: not named in this node's holds, so it is the mini's to run");
    }
  });

  it("lets the holder run it, and blocks a standby with the node that holds it", () => {
    expect(jobBlock(holds({ governs: ["job-feeds"], usable: ["job-feeds"], held: ["job-feeds"] }), "feeds", "linuxbox")).toBeNull();
    expect(jobBlock(holds({ governs: ["job-feeds"], holders: { "job-feeds": "mini" } }), "feeds", "linuxbox")).toBe("job-feeds: held by mini");
    expect(jobBlock(holds({ governs: ["job-feeds"] }), "feeds", "linuxbox")).toBe("job-feeds: not held by this node");
    expect(jobBlock(holds({ governs: ["job-feeds"], holders: { "job-feeds": "linuxbox" } }), "feeds", "linuxbox")).toBe("job-feeds: not held by this node");
  });

  it("waits out a takeover: held here, not yet usable", () => {
    expect(jobBlock(holds({ governs: ["job-feeds"], held: ["job-feeds"] }), "feeds", "linuxbox")).toBe("job-feeds: this node holds it and is waiting out the takeover");
  });
});

describe("the feeds' tick on two nodes (card J1a)", () => {
  let db: DatabaseSync;
  const clock = { now: () => Date.parse("2026-12-22T12:00:00Z") };
  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    for (const migration of MIGRATIONS) db.exec(migration.sql);
  });
  afterEach(() => db.close());
  const config = () => parseConfig(readFileSync(new URL("../config/profiles.example.yaml", import.meta.url), "utf8"));
  const poller = (asked: number[]) => ({ pollDue: async (feeds: readonly unknown[]) => (asked.push(feeds.length), []) }) as unknown as FeedPoller;

  it("polls nothing on a standby and polls on the holder, and the same scheduler polls once the hold comes", async () => {
    const asked: number[] = [];
    let blocked: string | null = "job-feeds: held by mini";
    const scheduler = new FeedScheduler({ db, config, clock, poller: poller(asked), blocked: () => blocked });
    expect(await scheduler.tick()).toEqual([]);
    expect(asked).toEqual([]);
    blocked = null;
    await scheduler.tick();
    expect(asked).toHaveLength(1);
  });

  it("with no gate given, polls as before", async () => {
    const asked: number[] = [];
    await new FeedScheduler({ db, config, clock, poller: poller(asked) }).tick();
    expect(asked).toHaveLength(1);
  });
});

describe("a make on a node that does not hold `job-bmoretgif` (card J1a)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "j1a-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function post(jobBlocked: (() => string | null) | undefined): Promise<{ status: number; body: Record<string, unknown>; ran: number }> {
    const store = new Store(":memory:");
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml());
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: false, hour: 4, timezone: "America/New_York" });
    let ran = 0;
    const runner = new BmoretgifRunner({ registry, schedule, now: () => new Date("2026-11-05T12:00:00-05:00"), assemble: async () => (ran++, { counts: {} }) });
    const app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: "test-token-examplesssssssssssssssss",
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir, ...(jobBlocked ? { jobBlocked } : {}) },
    });
    await app.ready();
    try {
      const got = await app.inject({ method: "POST", url: "/api/bmoretgif/assemble", headers: { authorization: "Bearer test-token-examplesssssssssssssssss", "content-type": "application/json" }, payload: "{}" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { status: got.statusCode, body: got.json() as Record<string, unknown>, ran };
    } finally {
      await app.close();
      store.close();
    }
  }

  it("is refused with a clear answer naming the holder, and nothing runs", async () => {
    const refused = await post(() => "job-bmoretgif: held by mini");
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "held_elsewhere", message: "this node does not run bmoreTGIF: job-bmoretgif: held by mini" });
    expect(refused.ran).toBe(0);
  });

  it("starts as before where this node holds it, or the job is not held at all", async () => {
    for (const gate of [() => null, undefined]) {
      const started = await post(gate);
      expect(started.status).toBe(202);
      expect(started.ran).toBe(1);
    }
  });
});
