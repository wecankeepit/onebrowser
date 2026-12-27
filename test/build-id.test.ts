/**
 * Which commit is running, from a snapshot or from the repository.
 *
 * A snapshot (scripts/snapshot.sh, 4 October 2026) has no `.git`; it says what
 * it is in `BUILD`. And the repository's `.env` is found through the agent's
 * ONEBROWSER_REPO, because a snapshot holds none.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildId } from "../src/build.ts";
import { dependencyEvent, dependencyState } from "../src/dependencies.ts";
import { scriptEnv } from "./script-env.ts";

let scratch: string | null = null;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = null;
});

describe("the build a snapshot reports", () => {
  it("is the commit in its BUILD file, shortened", () => {
    scratch = mkdtempSync(join(tmpdir(), "build-id-"));
    writeFileSync(join(scratch, "BUILD"), "25458c2a7aa337ebc6016a13385c554936ef8b68\n");
    expect(buildId(scratch)).toBe("25458c2");
  });

  it("is dev for a directory with neither BUILD nor git, and ignores a BUILD that is not a hash", () => {
    scratch = mkdtempSync(join(tmpdir(), "build-id-"));
    expect(buildId(scratch)).toBe("dev");
    writeFileSync(join(scratch, "BUILD"), "not a commit\n");
    expect(buildId(scratch)).toBe("dev");
  });
});

/**
 * A fresh process each, because REPO_ROOT is fixed when the module loads. The
 * module comes in through the environment rather than as a literal, which the
 * pre-commit hook's import scan would read as a path relative to test/.
 */
const SECRETS_MODULE = pathToFileURL(resolve("src/secrets/index.ts")).href;
const PRINT_ENV_FILE = "const m = await import(process.env.SECRETS_MODULE); console.log(m.ENV_FILE);";

describe("where .env is read from", () => {
  const envFile = (env: Record<string, string>) =>
    execFileSync(
      process.execPath,
      ["--input-type=module", "-e", PRINT_ENV_FILE],
      { env: scriptEnv({ SECRETS_MODULE, ...env }) },
    )
      .toString()
      .trim();

  it("is the repository the agent names, not the snapshot running", () => {
    expect(envFile({ ONEBROWSER_REPO: "/tmp/the-repo" })).toBe("/tmp/the-repo/.env");
  });

  it("is beside the code, as before, when nothing names one", () => {
    const file = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", PRINT_ENV_FILE],
      { env: scriptEnv({ SECRETS_MODULE }) },
    )
      .toString()
      .trim();
    expect(file).toBe(join(resolve("."), ".env"));
  });
});

describe("whether the installed dependencies are this commit's", () => {
  const withLocks = (committed: string | null, installed: string | null): string => {
    scratch = mkdtempSync(join(tmpdir(), "deps-"));
    if (committed !== null) writeFileSync(join(scratch, "pnpm-lock.yaml"), committed);
    if (installed !== null) {
      mkdirSync(join(scratch, "node_modules", ".pnpm"), { recursive: true });
      writeFileSync(join(scratch, "node_modules", ".pnpm", "lock.yaml"), installed);
    }
    return scratch;
  };

  it("match when pnpm installed from the same lockfile", () => {
    expect(dependencyState(withLocks("lockfileVersion: '9.0'\n", "lockfileVersion: '9.0'\n"))).toBe("match");
  });

  it("differ after an install from another lockfile, which the daemon says and runs anyway", () => {
    expect(dependencyState(withLocks("a: 1\n", "a: 2\n"))).toBe("differ");
  });

  it("match after an install without the development packages, and differ where one that is used isn't this commit's", () => {
    const lock = (over: { version?: string; dev?: boolean } = {}) =>
      ["lockfileVersion: '9.0'", "importers:", "  .:", "    dependencies:", `      a: { specifier: ^1.0.0, version: ${over.version ?? "1.0.0"} }`, ...(over.dev ? ["    devDependencies:", "      b: { specifier: ^2.0.0, version: 2.0.0 }"] : []),
        "packages:", `  a@${over.version ?? "1.0.0"}: { resolution: { integrity: x } }`, ...(over.dev ? ["  b@2.0.0: { resolution: { integrity: y } }"] : []), "snapshots:", `  a@${over.version ?? "1.0.0"}: {}`, ...(over.dev ? ["  b@2.0.0: {}"] : []), ""].join("\n");
    expect(dependencyState(withLocks(lock({ dev: true }), lock()))).toBe("match");
    expect(dependencyState(withLocks(lock({ dev: true }), lock({ version: "1.0.1" })))).toBe("differ");
    expect(dependencyState(withLocks(lock({ dev: true }), lock().replace("integrity: x", "integrity: z")))).toBe("differ");
    expect(dependencyState(withLocks(lock(), lock({ dev: true })))).toBe("differ");
  });

  it("are unknown when either side is missing", () => {
    expect(dependencyState(withLocks("a: 1\n", null))).toBe("unknown");
    expect(dependencyState(withLocks(null, "a: 1\n"))).toBe("unknown");
  });

  it("match in this repository as it is installed now", () => {
    expect(dependencyState(resolve("."))).toBe("match");
  });
});

describe("what a start records about them", () => {
  it("is a warn event when they differ, saying a restart snapshots them", () => {
    expect(dependencyEvent("differ")).toMatchObject({
      level: "warn",
      profile: null,
      type: "daemon.dependencies_changed",
      msg: expect.stringContaining("dependencies changed since this snapshot; restart to snapshot them"),
    });
  });

  it("is nothing when they match, or when there is nothing to compare", () => {
    expect(dependencyEvent("match")).toBeNull();
    expect(dependencyEvent("unknown")).toBeNull();
  });
});
