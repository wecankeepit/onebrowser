/**
 * Card m2: pbpaste reads the pasteboard in its locale's encoding; under launchd (PATH only) that was the C encoding,
 * and an en dash came back as U+FFFD (turn 181). The read's own spawn must carry a UTF-8 locale.
 */
import { describe, expect, it, vi } from "vitest";

const calls: { file: string; options: { env?: Record<string, string> } }[] = [];
// The read goes through the spawn guard's runner (the guard refuses `pbpaste` for real in a test, and its list is not widened for this): the stand-in is that runner, so what the
// test sees is the options the read hands it, the environment among them. Nothing is started.
vi.mock("../src/spawn-guard.ts", async (original) => {
  const real = await original<typeof import("../src/spawn-guard.ts")>();
  return {
    ...real,
    guardedExecFile: (file: string, _args: string[], options: { env?: Record<string, string> }, done: (error: Error | null, stdout: string) => void) => {
      calls.push({ file, options });
      done(null, "3.54.1 – October 16, 2026");
      return {} as never;
    },
  };
});

describe("the pasteboard's text read (card m2)", () => {
  it("runs pbpaste with a UTF-8 locale of its own, whatever the daemon's environment", async () => {
    const { hostPasteboard } = await import("../src/seats/pasteboard.ts");
    const saved = { LANG: process.env["LANG"], LC_ALL: process.env["LC_ALL"] };
    delete process.env["LANG"];
    delete process.env["LC_ALL"];
    try {
      expect(await hostPasteboard("/nonexistent").read!()).toBe("3.54.1 – October 16, 2026");
    } finally {
      if (saved.LANG !== undefined) process.env["LANG"] = saved.LANG;
      if (saved.LC_ALL !== undefined) process.env["LC_ALL"] = saved.LC_ALL;
    }
    const read = calls.find((c) => c.file === "/usr/bin/pbpaste")!;
    expect(read.options.env).toMatchObject({ LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" });
    // The daemon's own environment is left as it was.
    expect(process.env["LC_ALL"]).toBe(saved.LC_ALL);
  });
});
