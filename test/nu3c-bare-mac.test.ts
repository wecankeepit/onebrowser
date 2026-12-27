/**
 * Card NU3: no install dialogs on a Mac without Apple's developer tools. What is started for real here: `/usr/bin/xcode-select -p` (it only prints a
 * folder), and `scripts/ocr` with DEVELOPER_DIR pointing nowhere and an empty cache, where it must stop before `xcrun`. The stand-ins are only looked
 * at; the runs through the spawn guard use files in a temporary folder.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppleTools, isStandIn, NOT_THERE, type MacTools } from "../src/apple-tools.ts";
import { checkoutAt } from "../src/git-binary.ts";
import { guardedExecFile, guardedExecFileSync, guardedSpawn, lookForMacTools, useMacTools } from "../src/spawn-guard.ts";
import { promisify } from "node:util";
import { buildId } from "../src/build.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nu3c-"));
});
afterEach(() => {
  useMacTools();
  rmSync(dir, { recursive: true, force: true });
});

const bare = (said: string[], folder: () => string | null = () => null): MacTools => ({ platform: "darwin", isStandIn: () => true, toolsFolder: async () => folder(), say: (s) => said.push(s) });

describe("a stand-in on a Mac without the tools", () => {
  it("is not started, is said once per name, and is started once the tools are there", async () => {
    const said: string[] = [];
    let folder: string | null = null;
    const apple = new AppleTools(bare(said, () => folder));
    await apple.look();
    expect(apple.instead("/usr/bin/git", "/usr/bin/git")).toBe(`${NOT_THERE}/git`);
    expect(apple.instead("git", "/usr/bin/git")).toBe(`${NOT_THERE}/git`);
    expect(apple.instead("python3", "/usr/bin/python3")).toBe(`${NOT_THERE}/python3`);
    expect(said).toEqual([
      "git was not run: Apple's developer tools are not installed on this Mac, so what needs git is off",
      "python3 was not run: Apple's developer tools are not installed on this Mac, so what needs python3 is off",
    ]);
    folder = join(dir, "gone"); // xcode-select can name a folder that is not there.
    await apple.look();
    expect(apple.instead("git", "/usr/bin/git")).toBe(`${NOT_THERE}/git`);
    await apple.look(); // The start above asked in the background, and that question still got the old answer.
    folder = dir;
    await apple.look();
    expect(apple.instead("git", "/usr/bin/git")).toBe("git");
  });

  it("is not started while nobody knows yet, says so, and asks by itself, one question at a time", async () => {
    const said: string[] = [];
    const answers: ((folder: string | null) => void)[] = [];
    const apple = new AppleTools({ ...bare(said), toolsFolder: () => new Promise((resolve) => answers.push(resolve)) });
    expect(apple.instead("git", "/usr/bin/git")).toBe(`${NOT_THERE}/git`);
    expect(apple.instead("git", "/usr/bin/git")).toBe(`${NOT_THERE}/git`);
    expect(said).toEqual(["git was not run: this Mac hasn't said yet whether Apple's developer tools are installed, so what needs git is off"]);
    expect(answers).toHaveLength(1);
    answers[0]!(dir);
    await apple.look();
    expect(apple.instead("git", "/usr/bin/git")).toBe("git");
    expect(answers).toHaveLength(1);
  });

  it("is not started where the question gets no answer, which is not taken for a no", async () => {
    const said: string[] = [];
    const apple = new AppleTools({ ...bare(said), toolsFolder: () => Promise.reject(new Error("did not answer")) });
    await expect(apple.look()).resolves.toBeUndefined();
    expect(apple.instead("git", "/usr/bin/git")).toBe(`${NOT_THERE}/git`);
    expect(said).toEqual([expect.stringContaining("hasn't said yet")]);
  });

  it("leaves alone another system, a program of its own, and a name that is nowhere", () => {
    const said: string[] = [];
    expect(new AppleTools({ ...bare(said), platform: "linux" }).instead("git", "/usr/bin/git")).toBe("git");
    expect(new AppleTools({ ...bare(said), isStandIn: () => false }).instead("git", "/opt/homebrew/bin/git")).toBe("git");
    expect(new AppleTools(bare(said)).instead("git", null)).toBe("git");
    expect(said).toEqual([]);
  });

  it("is told apart by being the same file, not by its name", () => {
    writeFileSync(join(dir, "standin"), "x");
    linkSync(join(dir, "standin"), join(dir, "another-name"));
    copyFileSync(join(dir, "standin"), join(dir, "copy"));
    expect(isStandIn(join(dir, "another-name"), [join(dir, "standin")])).toBe(true);
    expect(isStandIn(join(dir, "copy"), [join(dir, "standin")])).toBe(false);
    expect(isStandIn(join(dir, "missing"), [join(dir, "standin")])).toBe(false);
  });

  it.runIf(process.platform === "darwin")("is what macOS's git, python3, swiftc, make and xcrun are, and xattr, curl and shasum are not", () => {
    for (const name of ["git", "python3", "swiftc", "make", "clang", "xcrun"]) expect(isStandIn(`/usr/bin/${name}`), name).toBe(true);
    for (const name of ["xattr", "curl", "shasum", "plutil", "open", "osascript"]) expect(isStandIn(`/usr/bin/${name}`), name).toBe(false);
  });
});

describe("everything the daemon starts goes by it", () => {
  // A file of the test's own, standing where a stand-in would: started if the guard let it through.
  const program = (): string => {
    const file = join(dir, "tool");
    writeFileSync(file, "#!/bin/sh\necho ran\n");
    chmodSync(file, 0o755);
    return file;
  };

  it("in each of the four ways of starting, as a program that is not installed", async () => {
    const file = program();
    const said: string[] = [];
    useMacTools(bare(said));
    await lookForMacTools();
    expect(() => guardedExecFileSync(file, [], { stdio: "pipe" })).toThrow(/ENOENT/);
    await expect(promisify(guardedExecFile)(file, [])).rejects.toMatchObject({ code: "ENOENT" });
    await new Promise<void>((done) => guardedExecFile(file, [], (error) => (expect((error as NodeJS.ErrnoException).code).toBe("ENOENT"), done())));
    await new Promise<void>((done) => guardedSpawn(file, []).on("error", (error: NodeJS.ErrnoException) => (expect(error.code).toBe("ENOENT"), done())));
    expect(said).toHaveLength(1);
    useMacTools(bare(said, () => dir));
    await lookForMacTools();
    expect(String(guardedExecFileSync(file, []))).toBe("ran\n");
  });
});

describe("with stand-ins on an otherwise empty PATH", () => {
  // The only programs there are: a `git` and a `swiftc` that each leave a mark when they run.
  const bin = (): string => {
    for (const name of ["git", "swiftc"]) {
      writeFileSync(join(dir, name), `#!/bin/sh\n: > "${dir}/ran-${name}"\n`);
      chmodSync(join(dir, name), 0o755);
    }
    return dir;
  };

  it("neither is run by name where the tools are not there, and both are where they are", async () => {
    const env = { PATH: bin() };
    const said: string[] = [];
    useMacTools(bare(said));
    await lookForMacTools();
    for (const name of ["git", "swiftc"]) await expect(promisify(guardedExecFile)(name, [], { env })).rejects.toMatchObject({ code: "ENOENT" });
    expect([existsSync(join(dir, "ran-git")), existsSync(join(dir, "ran-swiftc"))]).toEqual([false, false]);
    expect(said).toHaveLength(2);
    useMacTools(bare(said, () => dir));
    await lookForMacTools();
    for (const name of ["git", "swiftc"]) await promisify(guardedExecFile)(name, [], { env, cwd: dir });
    expect([existsSync(join(dir, "ran-git")), existsSync(join(dir, "ran-swiftc"))]).toEqual([true, true]);
  });
});

describe("git and no checkout", () => {
  it("knows a checkout from a folder above it, and a download has none", () => {
    mkdirSync(join(dir, "repo/.git"), { recursive: true });
    mkdirSync(join(dir, "repo/src/deep"), { recursive: true });
    mkdirSync(join(dir, "download"), { recursive: true });
    expect(checkoutAt(join(dir, "repo/src/deep"))).toBe(true);
    expect(checkoutAt(join(dir, "download"))).toBe(false);
  });

  it("asks git nothing about a folder that is none", async () => {
    const said: string[] = [];
    useMacTools(bare(said));
    await lookForMacTools();
    expect(buildId(dir)).toBe("dev");
    expect(said).toEqual([]);
  });
});

describe("the text reader", () => {
  it.runIf(process.platform === "darwin")("stops before xcrun where the tools are not there, and says so in one sentence", () => {
    const ocr = fileURLToPath(new URL("../scripts/ocr", import.meta.url));
    const run = spawnSync("/bin/bash", [ocr, "--build"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: dir, DEVELOPER_DIR: join(dir, "none") } });
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout)).toEqual({ error: "build_failed", message: "Apple's developer tools are not installed on this Mac, so text in scanned pages is not read" });
  });
});
