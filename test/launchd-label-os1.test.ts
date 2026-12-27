/**
 * Card OS1: the LaunchAgent's label is the config's, and the shell scripts and the daemon read it alike.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { launchdLabel } from "../src/paths.ts";
import { configYaml } from "./helpers.ts";
import { scriptEnv } from "./script-env.ts";

const SCRIPTS = ["scripts/install.sh", "scripts/uninstall.sh", "scripts/safe-restart.sh"];

/** The script's own two lines, run by bash against a home of its own. `next`: a settings file that is to take the live one's place (safe-restart.sh --config). */
function shellLabel(script: string, home: string, next = ""): string {
  const lines = readFileSync(script, "utf8").split("\n").filter((line) => line.startsWith("LABEL="));
  expect(lines, script).toHaveLength(2);
  return execFileSync("bash", ["-euo", "pipefail", "-c", `NEW_CONFIG="${next}"\n${lines.join("\n")}\nprintf '%s' "$LABEL"`], { env: scriptEnv({ HOME: home }), encoding: "utf8" });
}

describe("the launchd label (card OS1)", () => {
  it.each([
    [null, "local.onebrowser"],
    ["version: 1\n", "local.onebrowser"],
    ["version: 1\nlaunchd_label: org.example.onebrowser\n", "org.example.onebrowser"],
    ['launchd_label: "org.example.ob_2"   # mine\n', "org.example.ob_2"],
    ["daemon:\n  launchd_label: nested.name\n", "local.onebrowser"],
    ["launchd_label: a b\n", "local.onebrowser"],
  ])("is read alike by the daemon and each script: %j", (text, expected) => {
    const home = mkdtempSync(join(tmpdir(), "label-os1-"));
    if (text !== null) {
      mkdirSync(join(home, ".config", "onebrowser"), { recursive: true });
      writeFileSync(join(home, ".config", "onebrowser", "profiles.yaml"), text);
    }
    expect(launchdLabel(home)).toBe(expected);
    for (const script of SCRIPTS) expect(shellLabel(script, home), script).toBe(expected);
  });

  it("is the one of the settings a restart puts in place", () => {
    const home = mkdtempSync(join(tmpdir(), "label-os1-"));
    mkdirSync(join(home, ".config", "onebrowser"), { recursive: true });
    writeFileSync(join(home, ".config", "onebrowser", "profiles.yaml"), "version: 1\n");
    const next = join(home, "next.yaml");
    writeFileSync(next, "version: 1\nlaunchd_label: org.example.next\n");
    expect(shellLabel("scripts/safe-restart.sh", home, next)).toBe("org.example.next");
    expect(shellLabel("scripts/safe-restart.sh", home)).toBe("local.onebrowser");
  });

  it("is a key the config takes", () => {
    expect(() => parseConfig(configYaml((doc: any) => (doc.launchd_label = "org.example.onebrowser")))).not.toThrow();
    expect(() => parseConfig(configYaml((doc: any) => (doc.launchd_label = "a b")))).toThrow();
  });
});
