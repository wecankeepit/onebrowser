/**
 * anon may sleep (its idle_after, plans d0132e2 and 9ec7901), so the paths that used its Chrome as they found it wake
 * it first: bmoreTGIF's picture re-encoder and poster maker, and the search route. A wake that fails still answers as
 * before: null, or the refusal.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { chromeReencoder } from "../src/bmoretgif/reencode.ts";
import { chromePoster } from "../src/bmoretgif/poster.ts";
import { runSearch } from "../src/api/search.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** A registry whose anon is asleep: stopped, and started by a wake. `wakes` false makes the start fail. */
function sleepingAnon(wakes = true) {
  const registry = new Registry({
    config: parseConfig(configYaml()),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  let running = false;
  const asked = { pages: 0 };
  registry.attach({
    profile: registry.anon,
    get state() {
      return running ? "running" : "stopped";
    },
    pid: null,
    memMb: null,
    get browser() {
      if (!running) return null;
      return {
        isConnected: () => true,
        contexts: () => [{ pages: () => [], waitForEvent: () => new Promise(() => {}) }],
        // The page the re-encoder and the poster open: asked for, then refused, which ends either in null.
        newBrowserCDPSession: async () => {
          asked.pages += 1;
          throw new Error("no page in a test");
        },
      };
    },
    crashLooped: false,
    on() {},
    async stop() {
      running = false;
    },
    async start() {
      if (!wakes) throw new Error("Chrome would not start");
      running = true;
    },
  } as unknown as ChromeSupervisor);
  return { registry, asked, running: () => running };
}

describe("a sleeping anon is woken by what uses its Chrome", () => {
  it("is woken by the re-encoder, which then asks its Chrome for a page", async () => {
    const { registry, asked, running } = sleepingAnon();
    const { reencode } = chromeReencoder(registry, "anon");
    expect(await reencode(Buffer.from("x"), "image/png", 100, 0.8)).toBeNull();
    expect(running()).toBe(true);
    expect(asked.pages).toBe(1);
    expect(registry.store.counters("anon").wakes_today).toBe(1);
  });

  it("is woken by the poster maker, which then asks its Chrome for a page", async () => {
    const { registry, asked, running } = sleepingAnon();
    expect(await chromePoster(registry, "anon")({ lines: ["a"] } as never)).toBeNull();
    expect(running()).toBe(true);
    expect(asked.pages).toBe(1);
  });

  it("still answers null when the wake fails, touching no browser", async () => {
    const { registry, asked } = sleepingAnon(false);
    const { reencode } = chromeReencoder(registry, "anon");
    expect(await reencode(Buffer.from("x"), "image/png", 100, 0.8)).toBeNull();
    expect(await chromePoster(registry, "anon")({ lines: ["a"] } as never)).toBeNull();
    expect(asked.pages).toBe(0);
  });

  it("is woken by a search, which no longer refuses a sleeping anon as unavailable", async () => {
    const { registry, running } = sleepingAnon();
    const outcome = await runSearch(registry, "baltimore").then(
      () => "answered",
      (error: Error) => error.constructor.name,
    );
    expect(running()).toBe(true);
    expect(outcome).not.toBe("ProfileUnavailableError");
  });

  it("still refuses a search when the wake fails", async () => {
    const { registry } = sleepingAnon(false);
    await expect(runSearch(registry, "baltimore")).rejects.toThrow();
    await runSearch(registry, "baltimore").catch((error: Error) => expect(error.constructor.name).toBe("ProfileUnavailableError"));
  });
});
