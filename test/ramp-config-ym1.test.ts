/**
 * Card YM1 (25 December 2026), the leftover: scripts/concurrency-ramp.mjs reads the live config's `programs.surfaces` with the yaml library directly, and an unknown tag in the file makes the library
 * hand a warning with a frame of the file to process.emitWarning, which prints on stderr. The marker word stands for a private line; it must be nowhere in the script's output. Run here with a made-up
 * config and a surface that does not exist, so the script stops (status 64) right after it has read the file and before anything runs.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scriptEnv } from "./script-env.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("scripts/concurrency-ramp.mjs reading the live config (card YM1)", () => {
  // The warning for an unknown tag is handed to process.emitWarning on the next tick, and the script stops with process.exit(64) before that on every path a test can take without running a real ramp:
  // so what is proved here is that the script parses only through the safe helper (whose warning and error behaviour is test/yaml-errors-ym1.test.ts), not through the library directly.
  it("reads the config through parseYamlSafely and imports nothing from the yaml library", () => {
    const script = readFileSync(resolve("scripts/concurrency-ramp.mjs"), "utf8");
    expect(script).not.toMatch(/from "yaml"/);
    expect(script).toMatch(/import \{ parseYamlSafely \} from "\.\.\/src\/config\/safe-parse\.ts"/);
    expect(script).toMatch(/parseYamlSafely\(readFileSync\(configPath/);
  });

  for (const [what, text] of Object.entries({
    "an unknown tag (a warning with a frame of the file)": "daemon:\n  notify: !QQMARKERQQ QQMARKERQQ\nprograms:\n  enabled: true\n",
    "a tab (an error with a frame)": "daemon:\n\tnotify: QQMARKERQQ\n",
    "an alias with no anchor": "daemon:\n  notify: *QQMARKERQQ\n",
  })) {
    it(`${what}: nothing of the file reaches the terminal`, () => {
      const dir = mkdtempSync(join(tmpdir(), "ramp-ym1-"));
      dirs.push(dir);
      const config = join(dir, "profiles.yaml");
      writeFileSync(config, text);
      const run = spawnSync("node", [resolve("scripts/concurrency-ramp.mjs"), join(dir, "out"), "--config", config, "--surfaces", "no-such-surface"], { env: scriptEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
      expect(run.status).toBe(64);
      expect(`${run.stdout}${run.stderr}`).toContain("unknown surface no-such-surface");
      expect(`${run.stdout}${run.stderr}`).not.toContain("QQMARKER");
    });
  }
});
