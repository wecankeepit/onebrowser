/** A command that doesn't end at its time limit: the wait ends all the same (run-within.ts). What is started here: scripts of this test's own, in a temporary folder, and `ps` to ask whether one has ended. */
import { ChildProcess, execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { readScreens } from "../src/chrome/window.ts";
import { execFileWithin, GRACE_MS, letGo, runWithin } from "../src/run-within.ts";
import { hostPasteboard } from "../src/seats/pasteboard.ts";
import { execVersion } from "../src/programs/service.ts";
import { runner as tailscale } from "../src/tailscale/setup.ts";

const dir = mkdtempSync(join(tmpdir(), "onebrowser-within-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const script = (name: string, body: string): string => {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};
const timed = async (file: string, ms: number) => {
  const from = Date.now();
  const error = await runWithin(file, [], { timeout: ms }).then(() => null, (e: Error) => e);
  return { error, s: (Date.now() - from) / 1000 };
};

describe("a command with a time limit", () => {
  it("answers as usual where it ends in time, and keeps the output of one that fails", async () => {
    await expect(runWithin(script("fine", "echo held"), [], { timeout: 5000 })).resolves.toEqual({ stdout: "held\n", stderr: "" });
    await expect(runWithin(script("partly", "echo some; exit 1"), [], { timeout: 5000 })).rejects.toMatchObject({ code: 1, stdout: "some\n" });
  });

  it("is never a success once cut off, though it then ends well: no exit code, and what it printed is kept apart", async () => {
    const file = script("leaves", 'trap "echo half; exit 0" TERM; sleep 8 & wait');
    const got = await new Promise<{ error: (Error & { code?: unknown; killed?: boolean }) | null; stdout: string }>((done) => execFileWithin(file, [], { timeout: 500 }, (error, stdout) => done({ error, stdout })));
    expect(got.error?.message).toContain("did not answer in 500 ms");
    expect(got.error).toMatchObject({ killed: true });
    expect(got.error && "code" in got.error && got.error.code !== undefined).toBe(false);
  });

  /** A program that ends only once it is let: it waits for a file. */
  const waits = (name: string, body: string) => {
    rmSync(join(dir, `${name}.go`), { force: true });
    return script(name, `while [ ! -e "$0.go" ]; do sleep 0.02; done; ${body}`);
  };
  /**
   * Lets the program end and keeps this process busy meanwhile, so that it hears nothing, until the program has ended and `ms` are over since `from`. Begun
   * after the look at what has come in (`setImmediate`), so this process looks at its timers next and hears of the program only then, on a fast machine and
   * a slow one alike.
   */
  const heldUp = (child: ChildProcess, go: string, from: number, ms: number) =>
    new Promise<void>((done, fail) =>
      setImmediate(() => {
        writeFileSync(`${go}.go`, "");
        // An ended program stays in the list, marked Z, until this process has heard of it.
        const ended = () => execFileSync("/bin/ps", ["-o", "stat=", "-p", String(child.pid)], { encoding: "utf8" }).trim().startsWith("Z");
        while (!ended() || performance.now() - from <= ms) if (performance.now() - from > 20_000) return fail(new Error("the program didn't end"));
        done();
      }),
    );

  it.each([
    ["the limit", 1],
    ["the limit and the grace", GRACE_MS],
  ])("is a success where it ended in time and this process, held up past %s, hears of it late", async (_what, past) => {
    const file = waits("prompt", "echo held");
    const from = performance.now();
    let child: ChildProcess | undefined;
    const answer = new Promise((done) => (child = execFileWithin(file, [], { timeout: 1000 }, (error, stdout) => done({ error, stdout }))));
    await heldUp(child!, file, from, 1000 + past + 100);
    expect(await answer).toEqual({ error: null, stdout: "held\n" });
  }, 30_000);

  it("lets go of no program that has ended, though this process hears of it late", async () => {
    const file = waits("over", "exit 0");
    const from = performance.now();
    const child = execFile(file);
    let over = false;
    const off = letGo(child, 0, () => (over = true));
    const code = new Promise((done) => child.on("exit", (got) => (off(), done(got))));
    await heldUp(child, file, from, GRACE_MS + 100);
    expect([await code, over]).toEqual([0, false]);
  }, 30_000);

  it("is waited for no longer than the limit, though it ignores the signal to end", async () => {
    const { error, s } = await timed(script("deaf", 'trap "" TERM; exec sleep 8'), 300);
    expect(error?.message).toContain("did not answer in 300 ms");
    expect(s).toBeLessThan(GRACE_MS / 1000 + 2);
  });

  it("is waited for no longer though nothing can end it, as with a process stuck on a drive", async () => {
    // Every signal is lost, so the script lives on: only the wait can end.
    const lost = vi.spyOn(ChildProcess.prototype, "kill").mockReturnValue(true);
    try {
      const { error, s } = await timed(script("stuck", "exec sleep 8"), 300);
      expect(error?.message).toContain("did not answer in 300 ms");
      expect(s).toBeLessThan(GRACE_MS / 1000 + 2);
      expect(lost).toHaveBeenCalledWith("SIGKILL");
    } finally {
      lost.mockRestore();
    }
  });
});

describe("where a person waits", () => {
  it("answers though the program it asks is stuck: the screens are unknown, and the text is not on the pasteboard", async () => {
    const stuck = script("helper", "exec sleep 12");
    const lost = vi.spyOn(ChildProcess.prototype, "kill").mockReturnValue(true);
    try {
      const from = Date.now();
      await expect(Promise.all([readScreens(stuck), hostPasteboard(stuck).set("made up")])).resolves.toEqual([[], false]);
      expect((Date.now() - from) / 1000).toBeLessThan(5 + GRACE_MS / 1000 + 3);
    } finally {
      lost.mockRestore();
    }
  }, 20_000);

  it("answers though Tailscale or a program is stuck: the card says it isn't there, and the version is not known", async () => {
    const stuck = script("program", "exec sleep 12");
    const lost = vi.spyOn(ChildProcess.prototype, "kill").mockReturnValue(true);
    try {
      const got = await Promise.all([tailscale(stuck, 300)(["status"]), execVersion(stuck, { env: { PATH: "/usr/bin:/bin" }, cwd: dir, timeoutMs: 300 })]);
      expect(got).toEqual([{ ok: false, stdout: "", stderr: "" }, null]);
    } finally {
      lost.mockRestore();
    }
  }, 11_000);
});
