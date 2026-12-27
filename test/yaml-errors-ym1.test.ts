/**
 * Card YM1 (25 December 2026): a YAML error's text carries a frame of the file (the lines around the error), an unresolved alias names the alias, and a warning carries a frame too. The config file
 * holds private lines (`daemon.notify`, `dashboard_url`, `seats.bridge`, `secrets:`), so none of it may reach an event, a log, a terminal or a message: only the error's code and its line and column.
 * A marker word stands for a private value in every file here; it must be nowhere in what comes out.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { ConfigError, configRejection } from "../src/config/errors.ts";
import { parseConfig } from "../src/config/load.ts";
import { readIdentity } from "../src/seats/bridge/auth.ts";
import { policyFrom, loadTaskPolicy } from "../src/tasks/policy.ts";
import { scriptEnv } from "./script-env.ts";

const MARK = "QQMARKERQQ";
/** Each is broken in its own way, and carries the marker on a line of its own and next to the error. */
const BROKEN: Record<string, string> = {
  "bad indentation": `version: 1\ndaemon:\n  notify: ${MARK}\n bind: ${MARK}\n`,
  "an open quote": `version: 1\ndaemon:\n  dashboard_url: "https://${MARK}.example/\n  bind: x\n`,
  "a duplicate key": `version: 1\ndaemon:\n  notify: ${MARK}\n  notify: ${MARK}\n`,
  "an alias with no anchor": `version: 1\ndaemon:\n  notify: *${MARK}\n`,
  "a tab": `version: 1\ndaemon:\n\tnotify: ${MARK}\n`,
  "a flow map left open": `version: 1\nseats: { bridge: { api_key: ${MARK}\n`,
  "a block scalar with a bad indent": `version: 1\nsecrets:\n  a: |\n${MARK}\n`,
};

const dirs: string[] = [];
function fileOf(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "ym1-"));
  dirs.push(dir);
  const file = join(dir, "profiles.yaml");
  writeFileSync(file, text);
  return file;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const refusal = (text: string): ConfigError => {
  try {
    parseConfig(text, "profiles.yaml");
  } catch (error) {
    return error as ConfigError;
  }
  throw new Error("expected a refusal");
};

describe("a YAML error says its code and where, never the text (card YM1)", () => {
  for (const [what, text] of Object.entries(BROKEN)) {
    it(`${what}: parseConfig and the rejection event carry no word of the file`, () => {
      const error = refusal(text);
      expect(error).toBeInstanceOf(ConfigError);
      expect(error.message).not.toContain(MARK);
      expect(error.message).toMatch(/not valid YAML \(/);
      expect(configRejection(error.problems)).not.toContain(MARK);
      expect(JSON.stringify(error.problems)).not.toContain(MARK);
    });

    it(`${what}: scripts/check-node-config.mjs --start prints no word of the file`, () => {
      const run = spawnSync(process.execPath, [resolve("scripts/check-node-config.mjs"), "--start", fileOf(text)], { env: scriptEnv(), encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).not.toContain(MARK);
      expect(`${run.stdout}${run.stderr}`).toMatch(/not valid YAML \(/);
    });
  }

  it("the position is there where the library has one, in words: a code, a line and a column", () => {
    expect(refusal(BROKEN["a tab"]!).message).toMatch(/not valid YAML \([A-Z_]+ at line \d+, column \d+\)/);
  });

  it("a warning (an unresolved tag, which the library hands to process.emitWarning with a frame of the file) is not emitted, and the file still loads or is refused for its own reasons", () => {
    const emitted: string[] = [];
    vi.spyOn(process, "emitWarning").mockImplementation(((warning: unknown) => void emitted.push(String((warning as Error)?.message ?? warning))) as never);
    try {
      parseConfig(`version: 1\ndaemon:\n  notify: !${MARK} value\n`, "profiles.yaml");
    } catch {
      // refused for what it lacks: not the point
    }
    expect(emitted.join("\n")).not.toContain(MARK);
    expect(emitted).toEqual([]);
  });

  it("a YAML error in a task policy file is said the same way", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ym1-policy-"));
    dirs.push(dir);
    writeFileSync(join(dir, "anon.yaml"), BROKEN["bad indentation"]!);
    const message = await loadTaskPolicy("anon", dir).then(() => "", (error) => String((error as Error).message));
    expect(message).not.toBe("");
    expect(message).not.toContain(MARK);
    expect(policyFrom).toBeTypeOf("function");
  });
});

describe("a JSON error in a file that holds a credential says what file, never a piece of it (card YM1)", () => {
  it("the bridge's identity file, damaged next to a token, says only that it is not valid JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "ym1-id-"));
    dirs.push(dir);
    const file = join(dir, "identity.json");
    writeFileSync(file, `{"uid":"u","refreshToken":"t", "x": ${MARK}-0123456789}`, { mode: 0o600 });
    let message = "";
    try {
      readIdentity(file);
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).not.toBe("");
    // V8 quotes the text around the error (a few characters of it): not even the start of the marker.
    expect(message).not.toContain("QQMARK");
    expect(message).not.toMatch(/Unexpected token/);
  });
});

describe("the loader's own messages do not echo a private value (card YM1)", () => {
  /** The example config with the sections that hold the private lines added: readers, bitsin, the bridge, holds. Every string in it is replaced, one at a time, by a marker in three shapes. */
  const rich = (): any => {
    const doc: any = parse(readFileSync("config/profiles.example.yaml", "utf8"));
    doc.node = "mini";
    doc.readers = ["someone@example.com"];
    doc.bitsin = { url: "env:BITSIN_URL", secret: "env:BITSIN_SECRET", readers: ["someone@example.com"] };
    doc.seats = { bridge: { project_id: "bloomwinnow", api_key: "AIzaExAMPLEPMADEUPMADEUPMADEUPMADEUP12", storage_bucket: "bloomwinnow.appspot.com" } };
    doc.holds = { enabled: true, identities: ["anon"], prefer: { anon: "mini" }, peers: ["linuxbox"] };
    return doc;
  };
  function* leaves(node: any, path: (string | number)[] = []): Generator<(string | number)[]> {
    if (typeof node === "string") yield path;
    else if (Array.isArray(node)) for (let i = 0; i < node.length; i++) yield* leaves(node[i], [...path, i]);
    else if (node && typeof node === "object") for (const key of Object.keys(node)) yield* leaves(node[key], [...path, key]);
  }

  it("a marker put into any string of the config comes back only from a front-page source's profile or host (a site's name), never from a private key", () => {
    parseConfig(stringify(rich()));
    const echoed = new Set<string>();
    for (const path of leaves(rich())) {
      for (const variant of [MARK, `https://${MARK}.example/x?k=${MARK}`, `env:${MARK}`]) {
        const doc = rich();
        let at = doc;
        for (const part of path.slice(0, -1)) at = at[part];
        at[path.at(-1)!] = variant;
        try {
          parseConfig(stringify(doc));
        } catch (error) {
          if (String((error as Error).message).toLowerCase().includes(MARK.toLowerCase())) echoed.add(path.filter((p) => typeof p === "string").join("."));
        }
      }
    }
    expect([...echoed].sort()).toEqual(["front_page.sources.profile", "front_page.sources.url"]);
  }, 60_000);
});

