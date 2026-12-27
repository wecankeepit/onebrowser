/**
 * The helpers are found from a directory with a space in its path.
 *
 * 4 October 2026: the first daemon run from a snapshot, under
 * `~/Library/Application Support/onebrowser/run/`, looked for its focus helper
 * at `…/Application%20Support/…` — `new URL(…, import.meta.url).pathname` keeps
 * a URL's percent-encoding — and spawned nothing: no focus guard, no window
 * parking, no awareness panel. The repository's path has no space, so every
 * test and every earlier run had passed. The switch was rolled back.
 *
 * So the modules are loaded from a copy of `src` under a directory named like
 * the real one, which is the only place the seam shows.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scriptEnv } from "./script-env.ts";

let root: string;
let copy: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "helper-paths-"));
  copy = join(root, "Application Support", "onebrowser", "run", "abc123");
  mkdirSync(copy, { recursive: true });
  cpSync(resolve("src"), join(copy, "src"), { recursive: true });
  cpSync(resolve("package.json"), join(copy, "package.json"));
  symlinkSync(resolve("node_modules"), join(copy, "node_modules"));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A fresh node, importing the module through the environment (see build-id.test.ts). */
function exported(file: string, name: string): string {
  const module = pathToFileURL(join(copy, file)).href;
  return execFileSync(
    process.execPath,
    ["--input-type=module", "-e", "const m = await import(process.env.MODULE); console.log(m[process.env.NAME]);"],
    { env: scriptEnv({ MODULE: module, NAME: name }) },
  )
    .toString()
    .trim();
}

describe("a helper's path, from a snapshot under Application Support", () => {
  for (const [file, name, helper] of [
    ["src/policy/focus.ts", "FOCUS_HELPER", "focus"],
    ["src/chrome/window.ts", "SCREENS_HELPER", "screens"],
    ["src/api/awareness-panel.ts", "PANEL_HELPER", "awareness"],
  ] as const) {
    it(`${name} is a filesystem path, space and all`, () => {
      const path = exported(file, name);
      expect(path).not.toContain("%20");
      // Node resolves a module to its real path: /var is /private/var on macOS.
      expect(path).toBe(join(realpathSync(copy), "tools", helper, helper));
    });
  }
});

describe("the pattern that caused it", () => {
  it("appears nowhere in src: no .pathname taken from a module URL", () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|js|mjs)$/.test(entry) && /import\.meta\.url\)\.pathname/.test(readFileSync(path, "utf8"))) {
          offenders.push(path);
        }
      }
    };
    walk(resolve("src"));
    expect(offenders).toEqual([]);
  });
});
