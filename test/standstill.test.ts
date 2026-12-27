/** The daemon ends itself only when it stands still and holds too much memory (src/standstill.ts). Each case is a process of its own. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { limitBytes, stoodStill } from "../src/standstill.ts";

const file = pathToFileURL(join(import.meta.dirname, "..", "src", "standstill.ts")).href;

/** Runs `then` with the thread beside it: how the process ended, and what it said. */
const run = (then: string, note?: string): Promise<{ signal: string | null; code: number | null; out: string; err: string }> =>
  new Promise((done) => {
    const script = `const { endAtStandstill } = await import(${JSON.stringify(file)});
      endAtStandstill({ countMs: 50, stillMs: 500, limit: 250e6, note: ${JSON.stringify(note)} }, (e) => console.log("failed", e.message));
      const spin = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
      const held = []; const hold = (mb) => { for (let i = 0; i < mb / 10; i++) held.push(Buffer.alloc(10e6, i + 1)); };
      await new Promise((r) => setTimeout(r, 400));
      ${then}
      console.log("still here");`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env: { PATH: process.env["PATH"] }, timeout: 20_000 });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += String(chunk)));
    child.stderr.on("data", (chunk) => (err += String(chunk)));
    child.on("close", (code, signal) => done({ signal, code, out: out.trim(), err }));
  });

describe("a daemon that stands still", () => {
  it("is ended when it also holds too much memory, with one line that says so", { timeout: 20_000 }, async () => {
    const { signal, out, err } = await run("hold(400); spin(8000);");
    expect(out).toBe("");
    expect(signal).toBe("SIGKILL");
    expect(err).toMatch(/^\d{4}-\S+ onebrowser stood still for \d+ s and held 0\.\d GB of memory; it ends itself to be started again$/m);
  });

  it("leaves word for the next start, which says it once", { timeout: 20_000 }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "standstill-"));
    const note = join(folder, "stood-still.json");
    try {
      const { signal } = await run("hold(400); spin(8000);", note);
      expect(signal).toBe("SIGKILL");
      expect(stoodStill(note)).toMatchObject({
        level: "warn",
        type: "daemon.stood_still",
        msg: expect.stringMatching(/^onebrowser ended itself at \d{4}-\S+Z: it had stood still for \d+ s and held 0\.\d GB of memory, and was started again$/),
      });
      expect(existsSync(note)).toBe(false);
      expect(stoodStill(note)).toBeNull();
      // Cut off by a full disk, or not ours: said without figures, and nothing of what is in it.
      writeFileSync(note, '{"at":"2026-');
      expect(stoodStill(note)?.msg).toBe("onebrowser ended itself: it had stood still and held too much memory, and was started again");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("where the word can't be written, is ended all the same", { timeout: 20_000 }, async () => {
    expect((await run("hold(400); spin(8000);", "/nowhere/at/all.json")).signal).toBe("SIGKILL");
  });

  it("is left alone with little memory, however long it works; and with much memory while it still counts", { timeout: 20_000 }, async () => {
    const [little, much] = await Promise.all([run("spin(2000);"), run("hold(400); await new Promise((r) => setTimeout(r, 2000));")]);
    expect(little).toMatchObject({ code: 0, signal: null, out: "still here" });
    expect(much).toMatchObject({ code: 0, signal: null, out: "still here" });
  });

  it("holds a quarter of the computer's memory for too much, between 1.5 and 3 GB", () => {
    expect([4e9, 8e9, 16e9, 64e9].map((total) => limitBytes(total, 0))).toEqual([1.5e9, 2e9, 3e9, 3e9]);
    // A limit set for the daemon itself counts where it is the smaller one.
    expect([limitBytes(32e9, 8e9), limitBytes(8e9, 2 ** 64)]).toEqual([2e9, 2e9]);
  });
});
