/**
 * scripts/program-turn.mjs, the measured turn (plan 6 December 2026), against the fake program: it runs the real turn path,
 * taps the program's stream, writes its own store and removes the turn folder, and refuses an outdir inside the repository.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeFake } from "./programs-fake.ts";
import { scriptEnv } from "./script-env.ts";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "program-turn.mjs");

describe("the measured turn script", () => {
  it("runs one turn through the real path and reports the row, the events and the removed folder", () => {
    const fake = makeFake("fake-measure");
    fake.scenario({ lines: [{ type: "system", subtype: "init", model: "claude-opus-5-5", apiKeySource: "none", mcp_servers: [] }, { type: "result", is_error: false, result: "fine" }] });
    const out = mkdtempSync(join(tmpdir(), "measure-out-"));
    const stdout = execFileSync("node", [SCRIPT, "claude-code", out, "--effort", "low", "--binary", fake.bin, "--deadline-s", "30", "--pressure", "1"], { encoding: "utf8", env: scriptEnv({ SECRET_API_KEY: "must-not-reach-the-program" }) });
    const summary = JSON.parse(stdout);
    expect(summary).toMatchObject({ surface: "claude-code", result: { ok: true, text: "fine", by: { effort: "low", permissions: "default" } }, turnFolders: { afterCleanup: 0 } });
    expect(summary.turnFolders.beforeCleanup).toBeGreaterThan(0);
    expect(summary.programTurns).toHaveLength(1);
    expect(summary.programTurns[0]).toMatchObject({ outcome: "ok", env: { droppedSecretShaped: expect.any(Number) } });
    expect(summary.events.map((e: { type: string }) => e.type)).toEqual(["program.started", "program.finished"]);
    const stream = join(out, "claude-code.stream.jsonl");
    expect(readFileSync(stream, "utf8")).toContain('"apiKeySource":"none"');
    expect(statSync(stream).mode & 0o777).toBe(0o600);
    expect(existsSync(join(out, "claude-code.db"))).toBe(true);
    expect(stdout).not.toContain("must-not-reach-the-program");
  });

  it("a turn held by memory pressure waits for its deadline and is refused busy, not an exit with no answer", () => {
    // The flaky failure: on a loaded machine the real pressure reading is above normal, the pool's unref'd recheck timer was
    // the script's only pending work, and node ended with an unsettled await (status 13, no output).
    const fake = makeFake("fake-measure-held");
    fake.scenario({ lines: [{ type: "result", is_error: false, result: "never run" }] });
    const out = mkdtempSync(join(tmpdir(), "measure-out-"));
    const run = spawnSync("node", [SCRIPT, "claude-code", out, "--effort", "low", "--binary", fake.bin, "--deadline-s", "1", "--pressure", "2"], { env: scriptEnv(), encoding: "utf8", timeout: 60_000 });
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ result: { ok: false } });
    expect(fake.runs()).toBe(0);
  }, 90_000);

  it("refuses an outdir inside the repository, and a surface it does not know", () => {
    const inside = spawnSync("node", [SCRIPT, "codex", join(import.meta.dirname, "..", "test", "measure-out-inside")], { env: scriptEnv(), encoding: "utf8" });
    expect(inside.status).toBe(65);
    expect(existsSync(join(import.meta.dirname, "measure-out-inside"))).toBe(false);
    expect(spawnSync("node", [SCRIPT, "nothing", tmpdir()], { env: scriptEnv(), encoding: "utf8" }).status).toBe(64);
  });

  it("takes --home for hermes only, and only an existing folder, so a typo never makes a fresh signed-out home (card H2)", () => {
    const out = mkdtempSync(join(tmpdir(), "measure-out-"));
    const other = spawnSync("node", [SCRIPT, "claude-code", out, "--home", tmpdir()], { env: scriptEnv(), encoding: "utf8" });
    expect(other.status).toBe(64);
    expect(other.stderr).toContain("hermes surface only");
    const missing = spawnSync("node", [SCRIPT, "hermes", out, "--home", join(tmpdir(), "no-such-hermes-home-h2")], { env: scriptEnv(), encoding: "utf8" });
    expect(missing.status).toBe(65);
    expect(missing.stderr).toContain("not an existing directory");
    expect(existsSync(join(tmpdir(), "no-such-hermes-home-h2"))).toBe(false);
  });

  it("takes --cloud-audio owner/name for codex only (card C1), before anything is made", () => {
    const out = mkdtempSync(join(tmpdir(), "measure-out-"));
    for (const [surface, repo] of [["claude-code", "a/b"], ["codex", "not a repo"]] as const) {
      const got = spawnSync("node", [SCRIPT, surface, out, "--cloud-audio", repo], { env: scriptEnv(), encoding: "utf8" });
      expect(got.status).toBe(64);
      expect(got.stderr).toContain("--cloud-audio owner/name is for the codex surface only");
    }
  });
});
