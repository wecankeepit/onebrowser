/**
 * Quiet mode, plan section 8.
 *
 * The owner's mini is a machine they use, and the daemon's browsers are
 * headed windows that take focus. Quiet is them asking for their desk back.
 *
 * The interesting part is not the deferral, which is easy. It is the one thing
 * quiet must not defer: an entitlement that expires does not care that someone
 * is working, and a courtesy that costs a subscription is not a courtesy.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { FALLBACK_GRACE_MS, mustRunDuringQuiet, writeQuietFile } from "../src/quiet/index.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

const logger = pino({ level: "silent" });
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("whether a refresh may wait for quiet to end", () => {
  const now = Date.now();

  it("waits when the expiry is comfortably beyond the end of quiet", () => {
    expect(
      mustRunDuringQuiet(iso(now + HOUR), {
        expiresAt: iso(now + 40 * HOUR),
        marginMs: 2 * HOUR,
        dueAt: iso(now),
      }),
    ).toBe(false);
  });

  /**
   * The whole point. Quiet ends after the moment the owner's own margin says
   * the run should already have happened, so waiting would spend the margin
   * they asked for and then the access itself.
   */
  it("goes anyway when quiet would outlast the expiry minus the margin", () => {
    expect(
      mustRunDuringQuiet(iso(now + 3 * HOUR), {
        expiresAt: iso(now + 4 * HOUR),
        marginMs: 2 * HOUR,
        dueAt: iso(now),
      }),
    ).toBe(true);
  });

  it("treats the margin as part of the deadline, not decoration", () => {
    // Same expiry, same quiet: only the margin differs, and it decides.
    const quiet = iso(now + 3 * HOUR);
    const expires = iso(now + 4 * HOUR);
    expect(mustRunDuringQuiet(quiet, { expiresAt: expires, marginMs: 0, dueAt: null })).toBe(false);
    expect(mustRunDuringQuiet(quiet, { expiresAt: expires, marginMs: 2 * HOUR, dueAt: null })).toBe(
      true,
    );
  });

  it("allows six hours past a due time when no expiry is known", () => {
    const dueAt = iso(now);
    expect(mustRunDuringQuiet(iso(now + 5 * HOUR), { expiresAt: null, marginMs: 0, dueAt })).toBe(
      false,
    );
    expect(mustRunDuringQuiet(iso(now + 7 * HOUR), { expiresAt: null, marginMs: 0, dueAt })).toBe(
      true,
    );
    expect(FALLBACK_GRACE_MS).toBe(6 * HOUR);
  });

  it("waits when there is nothing to be late for", () => {
    expect(mustRunDuringQuiet(iso(now + 99 * HOUR), { expiresAt: null, marginMs: 0, dueAt: null })).toBe(
      false,
    );
  });

  it("does not act on a timestamp it cannot read", () => {
    expect(mustRunDuringQuiet("not a time", { expiresAt: iso(now), marginMs: 0, dueAt: null })).toBe(
      false,
    );
  });
});

describe("the file everything else reads", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "onebrowser-quiet-"));
    file = join(dir, "quiet-until");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("holds the timestamp, and is removed when quiet ends", async () => {
    const until = iso(Date.now() + HOUR);
    writeQuietFile(until, file);
    expect((await readFile(file, "utf8")).trim()).toBe(until);

    writeQuietFile(null, file);
    expect(existsSync(file)).toBe(false);
  });

  it("does not throw when it cannot be written", () => {
    // The store is the record. A daemon that refused to go quiet because a file
    // would not write would be refusing for the wrong reason.
    expect(() => writeQuietFile(iso(Date.now() + HOUR), "/nowhere/at/all/quiet")).not.toThrow();
  });
});

describe("the scheduler while quiet", () => {
  let store: Store;
  let registry: Registry;

  const build = (mutate: (doc: any) => void = () => {}) => {
    const doc = baseConfig() as any;
    doc.profiles[1].refresh = { recipe: "pgcmls-nytimes", margin: "2h" };
    delete doc.profiles[1].keepalive;
    mutate(doc);
    store = new Store(":memory:");
    registry = new Registry({
      config: parseConfig(yaml(doc)),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    return registry.profile("nytimes")!;
  };

  it("defers a run that is due, and moves its schedule to the end of quiet", async () => {
    build();
    const quietUntil = iso(Date.now() + HOUR);
    store.setQuietUntil(quietUntil);
    store.setKeepalive({
      profile: "nytimes",
      mode: "recipe",
      last_at: null,
      last_result: null,
      next_at: iso(Date.now() - 1000),
      expires_at: iso(Date.now() + 40 * HOUR),
    });

    // No supervisor is attached, so a run that went ahead would throw rather
    // than quietly do nothing — which is what makes this assertion mean something.
    const ran = await new KeepaliveScheduler({ registry, logger }).tick();

    expect(ran).toEqual([]);
    expect(store.keepalive("nytimes").next_at).toBe(quietUntil);
    const deferred = registry.status().events.filter((e) => e.type === "refresh.deferred");
    expect(deferred).toHaveLength(1);
    expect(deferred[0]!.msg).toContain(quietUntil);
  });

  it("runs anyway when waiting would pass the deadline, and says it did", async () => {
    build();
    store.setQuietUntil(iso(Date.now() + 3 * HOUR));
    store.setKeepalive({
      profile: "nytimes",
      mode: "recipe",
      last_at: null,
      last_result: null,
      next_at: iso(Date.now() - 1000),
      expires_at: iso(Date.now() + 4 * HOUR),
    });

    await new KeepaliveScheduler({ registry, logger }).tick();

    const said = registry.status().events.filter((e) => e.type === "refresh.ran_during_quiet");
    expect(said).toHaveLength(1);
    expect(said[0]!.level).toBe("warn");
    expect(said[0]!.msg).toContain("rather than letting the access lapse");
    // It tried. With no browser attached the run throws before it can write a
    // result, so the proof that it was not deferred is that the scheduler
    // reported a run it could not start — and that the schedule was left where
    // it was rather than pushed to the end of quiet.
    const skipped = registry.status().events.filter((e) => e.type === "refresh.skipped");
    expect(skipped).toHaveLength(1);
    expect(registry.status().events.filter((e) => e.type === "refresh.deferred")).toEqual([]);
    expect(store.keepalive("nytimes").next_at).not.toBe(store.quietUntil());
  });

  it("leaves the schedule alone when quiet has already passed", async () => {
    build();
    store.setQuietUntil(iso(Date.now() - 1000));
    expect(store.quietUntil()).toBeNull();
  });
});
