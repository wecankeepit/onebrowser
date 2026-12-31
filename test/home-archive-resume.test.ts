import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.ts";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { ARCHIVE_PAUSE_MS, ARCHIVE_REPEAT_PAUSE_MS, HomeArchive } from "../src/home-archive/index.ts";
import { makeResume, RESUMED } from "../src/home-archive/resume.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, configYaml, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const TOKEN = "test-token";
const BY_HAND = "archive_not_before 2099-01-01T00:00:00.000Z";
const FAR = Date.parse("2099-01-01T00:00:00Z");
let store: Store;
let registry: Registry;
let now: number;
/** `archive_not_before` as the config has it, and how often the hold was asked to be written at once. */
let notBefore: number;
let urgent: number;
beforeEach(() => {
  store = new Store(":memory:");
  registry = new Registry({ config: parseConfig(yaml(baseConfig() as Record<string, unknown>)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  now = Date.now();
  notBefore = now - 60_000;
  urgent = 0;
});
afterEach(() => store.close());

/** A daemon's view of the stop on the same store: made anew, it is what a restart leaves. */
const archive = () =>
  new HomeArchive({
    now: () => now,
    pacer: (key: string, limits: never) => registry.identityPacer(key, limits),
    record: (event: never) => registry.record(event),
    urgent: () => void (urgent += 1),
    readPause: () => store.homeArchivePause(),
    writePause: (until: number, reason: string, at: number) => store.setHomeArchivePause(until, reason, at),
    readHandStop: () => store.homeArchiveHandStop(),
    writeHandStop: (until: number, reason: string, at: number) => store.setHomeArchiveHandStop(until, reason, at),
    notBefore: () => notBefore,
  } as never);
const resumer = (one: HomeArchive) => makeResume({ archive: one, resumedSince: (since) => store.eventsOfType(RESUMED, { since, limit: 1 }).length > 0, record: (event) => registry.record(event), now: () => now });

describe("the Archive's own stop ended early", () => {
  it("ends the day's stop, writes the hold at once, sends nothing, and stops for a day again at the first refusal", () => {
    const one = archive();
    const until = one.pause("429 on a replay (the first request after a stop; stopped for a day)", ARCHIVE_REPEAT_PAUSE_MS);
    urgent = 0;
    const before = one.base().timestamps.length;
    expect(resumer(one)()).toEqual({ resumed: true, was: new Date(until).toISOString() });
    expect(one.pausedUntil()).toBe(0);
    expect(urgent).toBe(1);
    expect(one.base().timestamps.length).toBe(before);
    expect(one.memory()?.until).toBe(now);
    now += 10_000;
    one.told(429, "replay");
    expect(one.pausedUntil()).toBe(now + ARCHIVE_REPEAT_PAUSE_MS);
  });

  it("remembers it over a restart, and an answer ends that memory", () => {
    const one = archive();
    one.pause("429", ARCHIVE_PAUSE_MS);
    resumer(one)();
    now += 1000;
    const again = archive();
    expect(again.pausedUntil()).toBe(0);
    expect(again.memory()?.until).toBe(now - 1000);
    again.told(200, "replay");
    again.told(429, "replay");
    expect(again.pausedUntil()).toBe(now + ARCHIVE_PAUSE_MS);
  });

  it("isn't undone by another computer's copy of the same stop, but a later one is taken in", () => {
    const one = archive();
    const until = one.pause("429 on a replay", ARCHIVE_REPEAT_PAUSE_MS);
    resumer(one)();
    one.adoptPause(until, "429 on a replay");
    one.adoptPause(FAR, BY_HAND);
    expect(one.pausedUntil()).toBe(0);
    one.adoptPause(until + 1000, "429 on a cdx");
    expect(one.pausedUntil()).toBe(until + 1000);
  });

  it("refuses under a stop set by hand, where the Archive named its own wait, and where nothing is stopped", () => {
    const one = archive();
    expect(resumer(one)()).toMatchObject({ resumed: false, why: "the Archive isn't stopped" });
    const until = one.pause("429 on a replay (Retry-After 7200 s)", 2 * ARCHIVE_PAUSE_MS);
    expect(resumer(one)()).toMatchObject({ resumed: false, why: "the Archive itself said how long to wait" });
    notBefore = FAR;
    expect(resumer(one)()).toMatchObject({ resumed: false, why: expect.stringContaining("set by hand") });
    notBefore = now - 1;
    expect(one.pausedUntil()).toBe(until);
    expect(urgent).toBe(1);
  });

  it("goes once within a day, a restart between or not", () => {
    const one = archive();
    one.pause("429", ARCHIVE_PAUSE_MS);
    expect(resumer(one)().resumed).toBe(true);
    one.told(429, "replay");
    expect(resumer(one)()).toMatchObject({ resumed: false, why: expect.stringContaining("less than a day ago") });
    expect(resumer(archive())().resumed).toBe(false);
    expect(one.pausedUntil()).toBeGreaterThan(now);
  });
});

it("answers this machine with the token and the owner's word, and nobody else", async () => {
  const dir = mkdtempSync(join(tmpdir(), "resume-"));
  try {
    const file = join(dir, "profiles.yaml");
    writeFileSync(file, configYaml());
    const configStore = new ConfigStore(file);
    await configStore.load();
    let ran = 0;
    const app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, archiveResume: () => (ran++, { resumed: false, why: "test" }) } as never);
    await app.ready();
    const bearer = { authorization: `Bearer ${TOKEN}` };
    const ask = async (remoteAddress: string, headers: Record<string, string>, payload?: object) => (await app.inject({ method: "POST", url: "/api/home-archive/resume", remoteAddress, headers, ...(payload ? { payload } : {}) })).statusCode;
    const word = { owner_said: true };
    expect(await ask("127.0.0.1", {}, word)).toBe(401);
    expect(await ask("100.64.0.9", bearer, word)).toBe(403);
    expect(await ask("127.0.0.1", { ...bearer, "x-forwarded-for": "100.64.0.9" }, word)).toBe(403);
    expect(await ask("127.0.0.1", bearer)).toBe(400);
    expect(await ask("127.0.0.1", bearer, { owner_said: "yes" })).toBe(400);
    expect(ran).toBe(0);
    expect(await ask("127.0.0.1", bearer, word)).toBe(200);
    expect(ran).toBe(1);
    await app.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
