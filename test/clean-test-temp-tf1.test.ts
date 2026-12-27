/**
 * Card TF1: the run's own parent folder of the temporary folder (test/tmp-run.ts, test/global-setup.ts) and the clean-up script (scripts/clean-test-temp.mjs). Everything here happens in
 * folders made by the test inside the temporary folder; the script is never pointed at anything else, and `apply` is only ever given such a folder.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error a script, without types
import { apply, kindsToClear, namesFromLsof, namesFromProc, plan, prefixesOfTests, usedElsewhere } from "../scripts/clean-test-temp.mjs";
import { LEFTOVER_MS, newParent, RUN_PREFIX, RUN_SHAPE, sweepLeftovers } from "./tmp-run.ts";

const made: string[] = [];
const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const old = (path: string, hoursAgo = 48): void => {
  const t = new Date(Date.now() - hoursAgo * 3600_000);
  utimesSync(path, t, t);
};

describe("every test runs inside one parent folder of the temporary folder (card TF1)", () => {
  it("has TMPDIR on this run's parent, which is removed whole at the end (global setup)", () => {
    expect(basename(tmpdir())).toMatch(RUN_SHAPE);
    expect(realpathSync(process.env["ONEBROWSER_TEST_TMP_PARENT"] ?? "")).toBe(realpathSync(tmpdir()));
  });

  it("keeps socket paths short: the deepest the tests make (hyprland's two sockets) stays under the Mac's limit of 104", () => {
    // 49 is the Mac's own temporary folder (`getconf DARWIN_USER_TEMP_DIR`); the run's parent is `obt-` and six characters.
    const mac = join("/var/folders/ab/abcdefghijklmnopqrstuvwxyz0123/T", `${RUN_PREFIX}abcdef`, "p7-abcdef", "hypr", "new", ".socket2.sock");
    expect(mac.length).toBeLessThan(104);
    expect(join(tmpdir(), "p7-abcdef", "hypr", "new", ".socket2.sock").length).toBeLessThan(104);
    expect(RUN_PREFIX.length + 6).toBe(10);
  });

  it("makes a parent of the exact shape, and a killed run's parent goes at the next start once it is a day old, and nothing else", () => {
    const base = temp("tf1-base-");
    const parent = newParent(base);
    expect(basename(parent)).toMatch(RUN_SHAPE);
    const stale = join(base, `${RUN_PREFIX}STALE1`);
    const fresh = join(base, `${RUN_PREFIX}FRESH1`);
    const wrongShape = join(base, `${RUN_PREFIX}TOOLONG1`);
    const aFile = join(base, `${RUN_PREFIX}AFILE1`);
    const link = join(base, `${RUN_PREFIX}ALINK1`);
    const target = join(base, "target-folder");
    for (const d of [stale, fresh, wrongShape, target]) mkdirSync(d);
    writeFileSync(join(stale, "x"), "x");
    writeFileSync(aFile, "x");
    symlinkSync(target, link);
    for (const p of [stale, wrongShape, aFile]) old(p, 48);
    old(fresh, 1);
    const removed = sweepLeftovers(base, Date.now());
    expect(removed).toEqual([basename(stale)]);
    expect(existsSync(parent)).toBe(true); // this run's own, new
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(wrongShape)).toBe(true);
    expect(existsSync(aFile)).toBe(true);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(true);
    expect(LEFTOVER_MS).toBe(24 * 3600_000);
  });
});

describe("the clean-up script takes only what is certainly the tests' (card TF1)", () => {
  function fakeRepo(): string {
    const repo = temp("tf1-repo-");
    mkdirSync(join(repo, "test"), { recursive: true });
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "scripts"), { recursive: true });
    writeFileSync(join(repo, "test", "a.test.ts"), [
      'const a = mkdtempSync(join(tmpdir(), "tfa-"));',
      'const b = await mkdtemp(join(os.tmpdir(), "tfb-"));',
      'const c = mkdtempSync(join(tmpdir(), "tfs-"));',
      "const d = mkdtempSync(join(tmpdir(), `tfd-${name}-`));",
      "const e = mkdtempSync(join(tmpdir(), prefixVariable));",
      'const f = mkdtempSync("/some/where/tfp-");',
      'const g = mkdtempSync(join(tmpdir(), "x-"));',
    ].join("\n"));
    writeFileSync(join(repo, "src", "daemon.ts"), 'const dir = mkdtempSync(join(tmpdir(), "tfs-daemon"));\n');
    writeFileSync(join(repo, "scripts", "tool.sh"), "echo hi\n");
    return repo;
  }

  it("reads the prefixes from the tests' mkdtemp calls, leaves out one src/ or scripts/ also uses, and counts the ones it cannot read", () => {
    const repo = fakeRepo();
    const { prefixes, unreadable } = prefixesOfTests(repo);
    expect([...prefixes.keys()].sort()).toEqual(["tfa-", "tfb-", "tfd-*-", "tfp-", "tfs-"]); // the template is a kind with a variable middle; `x-` is too short to be sure of
    expect(unreadable).toBe(2); // the variable, the short one
    expect([...usedElsewhere([...prefixes.keys()], repo)]).toEqual([["tfs-", "src/daemon.ts"]]);
    const { kinds, elsewhere } = kindsToClear(repo);
    expect(kinds).toEqual(["obt-", "tfa-", "tfb-", "tfd-*-", "tfp-"]);
    expect(elsewhere.has("tfs-")).toBe(true);
  });

  it("reads a helper's template argument as a kind (`makeFake(`fake-h4-${surface}`)` is `fake-h4-*-`), a plain one as before, and leaves a variable or a template that starts with one alone", () => {
    const repo = temp("tf1-helper-");
    mkdirSync(join(repo, "test"), { recursive: true });
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "scripts"), { recursive: true });
    writeFileSync(join(repo, "test", "programs-fake.ts"), "export function makeFake(name = \"fake-program\") {\n  const dir = mkdtempSync(join(tmpdir(), `${name}-`));\n}\n");
    writeFileSync(join(repo, "test", "a.test.ts"), [
      "const one = makeFake(`fake-h4-${surface}`);",
      'const two = makeFake("fake-claude");',
      "const three = makeFake(whatever);",
      "const four = makeFake(`${surface}-x`);",
    ].join("\n"));
    const { prefixes } = prefixesOfTests(repo);
    expect([...prefixes.keys()].sort()).toEqual(["fake-claude-", "fake-h4-*-", "fake-program-"]);
    // The folders the test makes then match the kind: the name, a dash, the variable part, a dash and the six characters mkdtemp adds.
    const kinds = kindsToClear(repo).kinds;
    expect(kinds).toContain("fake-h4-*-");
    const base = temp("tf1-h4-");
    for (const name of ["fake-h4-codex-AbC123", "fake-h4-claude-code-xXxx89", "fake-h4-opencode-QwErTy"]) mkdirSync(join(base, name));
    mkdirSync(join(base, "fake-h4-"));
    mkdirSync(join(base, "fake-h4x-codex-AbC123"));
    for (const name of readdirSync(base)) old(join(base, name));
    const chosen = plan(base, { kinds: ["fake-h4-*-"], busy: new Set() });
    expect(chosen.kinds["fake-h4-*-"].entries.sort()).toEqual(["fake-h4-claude-code-xXxx89", "fake-h4-codex-AbC123", "fake-h4-opencode-QwErTy"]);
  });

  it("chooses an entry only if its name is a prefix and six characters, it is a real folder, ours, old enough and not in use", () => {
    const base = temp("tf1-clean-");
    const now = Date.now();
    const dir = (name: string, hoursAgo: number): string => {
      const p = join(base, name);
      mkdirSync(p);
      writeFileSync(join(p, "x"), "x");
      old(p, hoursAgo);
      return p;
    };
    dir("tfa-AbCdEf", 48); // taken
    dir("tfa-GhIjKl", 48); // taken
    dir("tfa-AbCdE", 48); // five characters
    dir("tfa-AbCdEfg", 48); // seven characters
    dir("tfa-NEWNEW", 1); // too new
    dir("tfb-INUSE1", 48); // in use
    dir("tfs-LEFTOU", 48); // a prefix left out of the kinds
    dir("unrelated-123456", 48);
    dir("obt-ABCDEF", 48); // an old run parent: a kind of its own
    writeFileSync(join(base, "tfa-AFILE1"), "x"); // not a folder
    old(join(base, "tfa-AFILE1"));
    const outside = temp("tf1-outside-");
    writeFileSync(join(outside, "keep"), "x");
    symlinkSync(outside, join(base, "tfa-ALINK1")); // a link to a folder
    const chosen = plan(base, { kinds: ["obt-", "tfa-", "tfb-"], busy: new Set(["tfb-INUSE1"]), now });
    expect(chosen.kinds["tfa-"]?.entries.sort()).toEqual(["tfa-AbCdEf", "tfa-GhIjKl"]);
    expect(chosen.kinds["tfa-"]).toMatchObject({ tooNew: 1, notFolder: 2 });
    expect(chosen.kinds["tfb-"]).toMatchObject({ entries: [], busy: 1 });
    expect(chosen.kinds["obt-"]?.entries).toEqual(["obt-ABCDEF"]);
    expect(chosen.other).toBe(4); // five, seven, left-out, unrelated
    // Not ours: a different user's uid is never chosen.
    const notMine = plan(base, { kinds: ["tfa-"], busy: new Set(), now, uid: (process.getuid?.() ?? 0) + 1 });
    expect(notMine.kinds["tfa-"]?.entries).toEqual([]);
    expect(notMine.kinds["tfa-"]?.notOurs).toBeGreaterThan(0);
  });

  it("removes in batches with a pause between, at most `max`, looks again before each, and never follows a link out", async () => {
    const base = temp("tf1-apply-");
    for (const name of ["tfa-AAAAAA", "tfa-BBBBBB", "tfa-CCCCCC", "tfa-DDDDDD", "tfa-EEEEEE"]) {
      mkdirSync(join(base, name));
      writeFileSync(join(base, name, "f"), "12345");
      old(join(base, name));
    }
    const outside = temp("tf1-outside-");
    writeFileSync(join(outside, "keep"), "x");
    const chosen = plan(base, { kinds: ["tfa-"], busy: new Set() });
    expect(chosen.kinds["tfa-"]?.entries).toHaveLength(5);
    // A folder that became a link between the plan and the removal is left alone.
    rmSync(join(base, "tfa-EEEEEE"), { recursive: true });
    symlinkSync(outside, join(base, "tfa-EEEEEE"));
    const said: string[] = [];
    const t0 = Date.now();
    const done = await apply(base, chosen, { batch: 2, pauseMs: 20, max: 3, log: (m: string) => said.push(m) });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(15); // one pause, after the first batch of two
    expect(done["tfa-"]?.removed).toBe(3);
    const left = readdirSync(base);
    expect(left).toHaveLength(2); // the cap stopped it
    expect(left).toContain("tfa-EEEEEE"); // the link was never removed through
    const rest = await apply(base, plan(base, { kinds: ["tfa-"], busy: new Set() }), { batch: 10, pauseMs: 0 });
    expect(rest["tfa-"]?.removed).toBe(1);
    expect(lstatSync(join(base, "tfa-EEEEEE")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(outside, "keep"))).toBe(true);
    expect(said.length).toBeGreaterThan(0);
  });

  it("reads the busy names out of lsof's output and out of a /proc-shaped folder, and takes a kind with a variable middle only as one to six-and-forty characters", () => {
    const base = "/var/tmp-x/run";
    const text = ["p123", "fcwd", `n${base}/tfa-OPENED`, "f4", `n${base}/tfb-DEEPER/sub/file`, "f5", "n/somewhere/else/tfa-OTHER1", `n${base}x/tfa-PREFIX`, ""].join("\n");
    expect([...namesFromLsof(text, base)].sort()).toEqual(["tfa-OPENED", "tfb-DEEPER"]);
    const proc = temp("tf1-proc-");
    mkdirSync(join(proc, "100", "fd"), { recursive: true });
    mkdirSync(join(proc, "self"), { recursive: true });
    const folder = temp("tf1-held-");
    mkdirSync(join(folder, "tfa-HELD11"));
    symlinkSync(join(folder, "tfa-HELD11"), join(proc, "100", "cwd"));
    symlinkSync(join(folder, "tfb-HELD22", "file"), join(proc, "100", "fd", "3"));
    expect([...namesFromProc(folder, proc)].sort()).toEqual(["tfa-HELD11", "tfb-HELD22"]);
  });
});
