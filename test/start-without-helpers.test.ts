/**
 * A start goes on where a helper program can't be started (26 December 2026): the awareness panel's helper, and the `ps` of the look for leftover Chrome.
 *
 * What this file starts: small scripts of its own in a temporary folder. `/usr/bin/true` is named and never run: the spawn guard refuses it by throwing at
 * once, which is how a real `spawn` answers some refusals (EPERM), rather than with an `error` event.
 */
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { type AwarenessSettings, startAwarenessPanel } from "../src/api/awareness-panel.ts";
import { sweepStaleAtStart } from "../src/chrome/stale.ts";

const work = mkdtempSync(join(tmpdir(), "swh-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => vi.useRealTimers());

const script = (name: string, text: string): string => {
  const file = join(work, name);
  writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  return file;
};

describe("the awareness panel", () => {
  const settings: AwarenessSettings = { enabled: true, mode: "activity", display: "last", corner: "top-right", width: 360 };
  const start = (helper: string) => {
    const warned: string[] = [];
    const logger = { warn: (_: unknown, msg: string) => void warned.push(msg), info: () => undefined } as unknown as Logger;
    return { warned, panel: startAwarenessPanel({ settings, port: 1, token: "made-up", logger, helper, platform: "darwin" }) };
  };

  it("doesn't end the start where its helper can't be started, and says so once", () => {
    const { panel, warned } = start("/usr/bin/true");
    expect(warned).toEqual(["the awareness panel would not start"]);
    expect(panel.running).toBe(false);
    panel.stop();
  });

  it("doesn't end a running daemon where the helper ended and can't be started again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const helper = script("panel", "exit 0");
    const { panel, warned } = start(helper);
    expect(panel.running).toBe(true);
    while (panel.running) await new Promise((done) => setImmediate(done));
    rmSync(helper);
    symlinkSync("/usr/bin/true", helper);
    vi.advanceTimersByTime(5000);
    expect(warned).toEqual(["the awareness panel would not start"]);
    vi.advanceTimersByTime(60_000);
    expect(warned).toHaveLength(1);
    panel.stop();
  });
});

describe("the look for Chrome left by a previous daemon", () => {
  const sweep = async (ps: string, limitMs?: number) => {
    const unread: string[] = [];
    return { pids: await sweepStaleAtStart((why) => void unread.push(why), join(work, "profiles"), ps, limitMs), unread };
  };

  it("doesn't end the start where the process list can't be read, and gives the reason once, without the list", async () => {
    for (const ps of [script("ps-fails", "echo '1 somebody-elses-program'; exit 1"), join(work, "no-ps"), "/usr/bin/true"]) {
      const { pids, unread } = await sweep(ps);
      expect(pids, ps).toEqual([]);
      expect(unread, ps).toHaveLength(1);
      expect(unread[0], ps).not.toContain("somebody-elses-program");
    }
  });

  it("doesn't hold the start where ps never answers, though it takes no signal", async () => {
    const { pids, unread } = await sweep(script("ps-hangs", "trap '' TERM\nwhile :; do sleep 0.2; done"), 200);
    expect([pids, unread]).toEqual([[], [`${join(work, "ps-hangs")} did not answer in 200 ms`]]);
  }, 8_000);

  it("says nothing where the list can be read", async () => {
    expect(await sweep(script("ps-works", "echo '1 /sbin/launchd'"))).toEqual({ pids: [], unread: [] });
  });

  it("is what the start runs", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain('timing.async("stale chrome sweep", () =>\n    sweepStaleAtStart((why) => {\n      leftoversUnread = true;');
    expect(main).toContain("leftoversUnread: () => leftoversUnread,");
    expect(main).not.toContain("killStaleChrome");
  });
});
