/**
 * Card SW1 (24 December 2026): `scripts/sweep-check.mjs --imports-of BASE` runs every test file whose imports reach a file changed since BASE, so that a head's final check covers
 * what a changed source touches, not only the list of tests that read the tree (`cloud-lookup-dn1` read `src/main.ts` through a variable and was in neither); and the criteria of the
 * list itself, which found 11 more files than the first ones. A made-up tree; nothing real is run.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain script, no types
import { importsOf, sweepers } from "../scripts/sweep-check.mjs";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** A repository of the given files (path: text). */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sweep-imports-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("the files a changed source reaches (card SW1)", () => {
  const root = () =>
    tree({
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": 'import { a } from "./a.ts";\nexport const b = a;\n',
      "src/deep/c.ts": 'export { b } from "../b.ts";\n',
      "src/lonely.ts": "export const x = 1;\n",
      "scripts/s.mjs": "export const s = 1;\n",
      "test/direct.test.ts": 'import { a } from "../src/a.ts";\n',
      "test/through.test.ts": 'import { b } from "../src/deep/c.ts";\n',
      "test/dynamic.test.ts": 'it("x", async () => { await import("../src/a.ts"); });\n',
      "test/mocked.test.ts": 'vi.mock("../src/a.ts", () => ({}));\n',
      "test/script.test.ts": 'import { s } from "../scripts/s.mjs";\n',
      "test/own-fixtures.test.ts": 'import { f } from "./fixtures/f.ts";\n',
      "test/fixtures/f.ts": "export const f = 1;\n",
      "test/browser.e2e.test.ts": 'import { a } from "../src/a.ts";\n',
      "test/other.test.ts": 'import { x } from "../src/lonely.ts";\n',
    });

  it("W1: a changed source reaches the tests that import it, through other modules, by `import()` and `vi.mock`; never an end-to-end file or a test of another source", () => {
    expect(importsOf(["src/a.ts"], root())).toEqual(["direct", "dynamic", "mocked", "through"]);
    expect(importsOf(["src/b.ts"], root())).toEqual(["through"]);
    expect(importsOf(["src/lonely.ts"], root())).toEqual(["other"]);
  });

  it("W2: a script is reached the same way; a changed test file is itself in; a file nothing imports reaches nothing", () => {
    expect(importsOf(["scripts/s.mjs"], root())).toEqual(["script"]);
    expect(importsOf(["test/own-fixtures.test.ts"], root())).toEqual(["own-fixtures"]);
    expect(importsOf(["test/fixtures/f.ts"], root())).toEqual(["own-fixtures"]);
    expect(importsOf(["docs/nothing.md", "src/nowhere.ts"], root())).toEqual([]);
    expect(importsOf([], root())).toEqual([]);
  });

  it("W3: in the real tree, a changed src file reaches its own test, and the option answers without running anything", () => {
    expect(importsOf(["src/net/cloud-lookup.ts"])).toContain("cloud-lookup-dn1");
    expect(importsOf(["scripts/sweep-check.mjs"])).toEqual(expect.arrayContaining(["sweep-list", "sweep-imports"]));
    const nothing = spawnSync(process.execPath, ["scripts/sweep-check.mjs", "--print-imports", "HEAD"], { encoding: "utf8" });
    expect(nothing.status).toBe(0);
    expect(nothing.stdout.trim()).toBe("");
  });
});

describe("the criteria of the list (card SW1)", () => {
  const found = (files: Record<string, string>) => sweepers(join(tree(files), "test"));
  it("W4: a test that reads, copies, resolves or starts a file of the tree is a test of the tree; one that reads only its own fixtures or a temporary folder is not", () => {
    expect(
      found({
        "test/variable.test.ts": 'for (const file of ["src/main.ts"]) readFileSync(file, "utf8");\n',
        "test/copy.test.ts": 'copyFileSync("config/profiles.example.yaml", out);\n',
        "test/start.test.ts": 'spawnSync(process.execPath, ["scripts/thing.mjs"]);\n',
        "test/resolved.test.ts": 'const s = resolve("scripts/install.sh");\n',
        "test/fixtures-only.test.ts": 'readFileSync(`test/fixtures/a.json`, "utf8");\n',
        "test/temporary.test.ts": 'readFileSync(join(dir, "issue.json"), "utf8");\n',
        "test/comment.test.ts": '// `docs/feeds/findings.md` is where this was recorded\nreadFileSync(join(dir, "x"), "utf8");\n',
        "test/imports-only.test.ts": 'import { a } from "../src/a.ts";\nawait import("../src/b.ts");\nreadFileSync(join(dir, "x"), "utf8");\n',
      }),
    ).toEqual(["copy", "resolved", "start", "variable"]);
  });
});
