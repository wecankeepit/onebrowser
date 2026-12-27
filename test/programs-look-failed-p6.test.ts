/** Card P6: a program whose sign-in look comes to nothing says why, once, and says when it answers again. */
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { antigravityLook } from "../src/programs/antigravity.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { makeFakeAcp } from "./programs-fake-acp.ts";

const program = (body: string): string => {
  const bin = join(mkdtempSync(join(tmpdir(), "p6-")), "agy");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
};

const look = async (binary: string, timeoutMs = 10_000) => {
  const why: string[] = [];
  const ok = await antigravityLook({ binary, env: { PATH: process.env["PATH"] ?? "", HOME: tmpdir() }, cwd: tmpdir(), spawn, timeoutMs, onFailed: (w) => why.push(w) });
  return { ok, why };
};

describe("why a look came to nothing", () => {
  it("is the program's exit and its last words, with no path, address or e-mail in them", async () => {
    const { ok, why } = await look(program(`echo 'mkdir /home/someone/.gemini/onebrowser-agy: file exists, see https://x.example/a?k=1 or a@b.example' >&2\nexit 3`));
    expect(ok).toBeNull();
    expect(why).toHaveLength(1);
    expect(why[0]).toMatch(/^the program exited 3 before it made a session: mkdir <path>/);
    expect(why[0]).not.toMatch(/someone|x\.example|b\.example/);
  });

  it("is that it could not be started, or did not answer in time", async () => {
    expect(await look("/nonexistent/agy")).toEqual({ ok: null, why: ["the program could not be started (ENOENT)"] });
    expect(await look(program("exec sleep 20"), 1_000)).toEqual({ ok: null, why: ["no session in 1 s"] });
  });

  it("is nothing where the look answers, signed in or signed out", async () => {
    for (const scenario of [{}, { authError: true }]) {
      const fake = makeFakeAcp();
      fake.scenario(scenario);
      expect((await look(fake.bin)).why).toEqual([]);
    }
  });
});

describe("the program service", () => {
  it("says it once while it lasts, and says when it is over", async () => {
    const good = makeFakeAcp("fake-agy-p6");
    good.scenario({ steps: [{ text: "hello" }] });
    // Fails while `broken` stands beside it; then it is the fake.
    const flag = join(mkdtempSync(join(tmpdir(), "p6-flag-")), "broken");
    writeFileSync(flag, "");
    const bin = program(`[ -e '${flag}' ] && { echo 'no app data folder' >&2; exit 1; }\nexec '${good.bin}' "$@"`);
    const home = mkdtempSync(join(tmpdir(), "p6-home-"));
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    antigravity:\n      enabled: true\n      binary: ${bin}\n`).programs;
    const events: { level: string; type: string; msg: string }[] = [];
    let now = Date.now();
    const svc = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: (e) => events.push(e), pressure: () => 1, now: () => now });
    const looks = () => events.filter((e) => e.type.startsWith("program.look_")).map((e) => `${e.level} ${e.type}`);
    const turn = (id: string) => svc.turn({ requestId: id, surface: "antigravity", tools: [], input: [{ role: "user", content: "hello" }], files: [] });
    const driver = () => svc.heartbeat()["antigravity"]!.driver;
    await turn("a");
    // One bad look says nothing in the heartbeat; two in a row do.
    expect(driver()).toEqual({ ok: true });
    now += 20_000;
    await turn("b");
    expect(driver()).toEqual({ ok: false, why: "crash" });
    expect(looks()).toEqual(["warn program.look_failed"]);
    expect(events.find((e) => e.type === "program.look_failed")!.msg).toContain("no app data folder");
    rmSync(flag);
    now += 20_000;
    // Nobody has to ask for a turn: the heartbeat's own look ends it.
    driver();
    await expect.poll(() => driver(), { timeout: 8_000 }).toEqual({ ok: true });
    expect(looks()).toEqual(["warn program.look_failed", "info program.look_recovered"]);
  }, 30_000);

  it("says at once that a program cannot be started, and that one not executable or a dead link is missing", async () => {
    const at = (bin: string) => {
      const home = mkdtempSync(join(tmpdir(), "p6-home-"));
      const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n  surfaces:\n    antigravity:\n      enabled: true\n      binary: ${bin}\n`).programs;
      return new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(home, "program-work"), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => undefined, pressure: () => 1 });
    };
    // Its interpreter does not exist: the file is there and executable, and the system refuses to start it.
    const broken = program("exit 0");
    writeFileSync(broken, "#!/nonexistent/interpreter\n");
    const svc = at(broken);
    expect(svc.heartbeat()["antigravity"]!.driver).toEqual({ ok: true });
    await expect.poll(() => svc.heartbeat()["antigravity"]!.driver, { timeout: 5_000 }).toEqual({ ok: false, why: "crash" });
    const plain = program("exit 0");
    chmodSync(plain, 0o644);
    expect(at(plain).heartbeat()["antigravity"]!.driver).toEqual({ ok: false, why: "missing" });
    const dead = join(mkdtempSync(join(tmpdir(), "p6-")), "agy");
    symlinkSync("/nonexistent/agy", dead);
    expect(at(dead).heartbeat()["antigravity"]!.driver).toEqual({ ok: false, why: "missing" });
  });
});
