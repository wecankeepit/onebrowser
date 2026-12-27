/**
 * Card PU4: the Hermes round (src/programs/hermes-round.ts), over stand-ins for github, git, the installer and the checks: nothing real starts and nothing is fetched. The installer's rule for
 * "stable", the three numbers and the migration steps are read from text in the shape of the real files.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import {
  AFTER_STAGES_RESERVE_MS, commitOfTag, compareNumbers, folderName, guardedStep, HERMES_ENTRY, highestStable, isStableTag, judgeSignInLook, LOCK_MAX_MS, LOOK_AGAIN_MS, MIGRATIONS_FILE, NUMBER_FILES, readMigrationSteps, readNumber,
  runHermesRound, STAGES_AFTER_GATE, STAGES_BEFORE_GATE, tagFromApi, tagFromLocation, versionOfTag, type HermesRoundDeps, type SignInLook, type StepResult,
} from "../src/programs/hermes-round.ts";
import { ProgramService, VERSION_IN_WORDS } from "../src/programs/service.ts";
import { parseConfig } from "../src/config/load.ts";
import { Store } from "../src/store/index.ts";
import { configYaml } from "./helpers.ts";
import { exposeOffIn, hermesDeps, HERMES_HOLD, rootOfBinary, watchedFingerprint, type RuntimeOptions } from "../src/programs/update-runtime.ts";
import { endGroup, runInGroup } from "../src/programs/group-run.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const COMMIT = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const OTHER = "ffffffffffffffffffffffffffffffffffffffff";

describe("the installer's rule for stable, as text (card PU4)", () => {
  it("takes a tag that is v and three numbers, never a date tag", () => {
    for (const ok of ["v1.0.4", "v0.23.5", "v10.20.30", "v999.0.0"]) expect(isStableTag(ok), ok).toBe(true);
    for (const no of ["v2026.9.24", "v1.0", "1.0.4", "v1.0.4-rc1", "v01.0.0", "rc.1-v0.23.5", "v0.0.1+channel.20261116T092601Z.43839687721", "", null, 5]) expect(isStableTag(no), String(no)).toBe(false);
    expect(versionOfTag("v1.0.4")).toBe("1.0.4");
    expect(folderName("1.0.4", COMMIT)).toBe("1.0.4-a1b2c3d4");
  });

  it("reads the API's tag_name, the redirect's tag, and the highest vX.Y.Z of the tag list; each only where valid", () => {
    expect(tagFromApi('{"tag_name":"v1.2.0","name":"x"}')).toBe("v1.2.0");
    expect(tagFromApi('{"tag_name":"v2026.9.24"}')).toBeNull();
    expect(tagFromApi("not json")).toBeNull();
    expect(tagFromApi("{}")).toBeNull();
    expect(tagFromLocation("https://github.com/NousResearch/hermes-agent/releases/tag/v1.2.0")).toBe("v1.2.0");
    expect(tagFromLocation("/NousResearch/hermes-agent/releases/tag/v1.2.0")).toBe("v1.2.0");
    expect(tagFromLocation("https://github.com/NousResearch/hermes-agent/releases/tag/v2026.9.24")).toBeNull();
    expect(tagFromLocation(null)).toBeNull();
    const list = ["x\trefs/tags/v1.0.4", "x\trefs/tags/v1.10.0", "x\trefs/tags/v1.9.9", "x\trefs/tags/v2026.9.24", "x\trefs/tags/rc.1-v0.23.5", "x\trefs/tags/v0.0.1+channel.20261116T092601Z.43839687721"].join("\n");
    expect(highestStable(list)).toBe("v1.10.0"); // sort -V, not text order
    expect(highestStable("x\trefs/tags/v2026.9.24")).toBeNull();
  });

  it("takes the peeled commit of an annotated tag, else the plain one", () => {
    const text = `${OTHER}\trefs/tags/v1.0.4\n${COMMIT}\trefs/tags/v1.0.4^{}\n`;
    expect(commitOfTag(text, "v1.0.4")).toBe(COMMIT);
    expect(commitOfTag(`${COMMIT}\trefs/tags/v1.0.4\n`, "v1.0.4")).toBe(COMMIT);
    expect(commitOfTag(`${COMMIT}\trefs/tags/v1.0.5\n`, "v1.0.4")).toBeNull();
  });
});

const CONFIG = (n: number) => `DEFAULT = {\n    "_config_version": ${n},\n}\n`;
const MIGRATIONS = `
def _helper(config):
    config["x"] = 1


def _migrate_to_60(config, results, quiet):
    config["voice"] = {}
    _helper(config)


def _migrate_to_61(config, results, quiet):
    # 60 -> 61: the stt provider moves
    config["stt"]["provider"] = "nous"


def _migrate_to_63(config, results, quiet):
    config["display"] = {"x": 1}


MIGRATIONS: tuple[tuple[int, Callable[[dict[str, Any], dict[str, Any], bool], None]], ...] = (
    (60, _migrate_to_60),
    (61, _migrate_to_61),
    # 62 has no step
    (63, _migrate_to_63),
)
`;

describe("the three numbers and the migration steps (card PU4)", () => {
  it("reads each number by its pattern and says null where it is not there", () => {
    expect(readNumber(CONFIG(59), "config")).toBe(59);
    expect(readNumber("AUTH_STORE_VERSION = 1\n", "auth")).toBe(1);
    expect(readNumber("# a\nSCHEMA_VERSION = 35  # the store\n", "store")).toBe(35);
    expect(readNumber("SCHEMA_VERSION_OLD = 3\n", "store")).toBeNull();
    expect(readNumber(null, "config")).toBeNull();
    expect(NUMBER_FILES.store.file).toBe("persistence/sqlite/_schema_ddl.py");
  });

  it("reads the steps above the running number, with the helpers they call, and says unreadable where the table or a function is missing", () => {
    const read = readMigrationSteps(MIGRATIONS, 59, 63);
    expect("steps" in read && read.steps.map((s) => s.n)).toEqual([60, 61, 63]);
    expect("steps" in read && read.steps[0]!.text).toContain('config["x"] = 1'); // the helper's text is included
    const only = readMigrationSteps(MIGRATIONS, 61, 63);
    expect("steps" in only && only.steps.map((s) => s.n)).toEqual([63]);
    expect(readMigrationSteps(MIGRATIONS, 63, 63)).toEqual({ steps: [] });
    expect(readMigrationSteps(null, 59, 60)).toMatchObject({ unreadable: expect.stringContaining(MIGRATIONS_FILE) });
    expect(readMigrationSteps("def _migrate_to_60(c):\n    pass\n", 59, 60)).toMatchObject({ unreadable: "no MIGRATIONS table in it" });
    expect(readMigrationSteps(MIGRATIONS.replace("def _migrate_to_63", "def _renamed_63"), 59, 63)).toMatchObject({ unreadable: expect.stringContaining("_migrate_to_63") });
  });

  it("holds on a step that names what the daemon writes, the .env, SOUL.md or the sign-in", () => {
    const read = readMigrationSteps(MIGRATIONS, 59, 63);
    expect("steps" in read && guardedStep(read)).toMatch(/step 61 mentions "stt"/);
    const harmless = readMigrationSteps(MIGRATIONS, 61, 63);
    expect("steps" in harmless && guardedStep(harmless)).toBeNull();
    for (const word of ["api_server", "platform_toolsets", "SOUL", "auth.json", "nous"]) expect(guardedStep({ steps: [{ n: 70, text: `x = config["${word}"]` }] }), word).not.toBeNull();
  });

  it("compares: auth and store equal and found; the config equal, higher with harmless steps, or held", () => {
    const run = { config: 59, auth: 1, store: 35 };
    const steps = (a: number, b: number) => readMigrationSteps(MIGRATIONS, a, b);
    expect(compareNumbers(run, { ...run }, steps)).toEqual({ proceed: true, migrates: false });
    expect(compareNumbers(run, { ...run, config: 63 }, (a, b) => readMigrationSteps(MIGRATIONS.replace(/config\["stt"\]\["provider"\] = "nous"/, 'config["y"] = 2').replace("the stt provider", "something"), a, b))).toEqual({ proceed: true, migrates: true });
    expect(compareNumbers(run, { ...run, config: 63 }, steps)).toMatchObject({ proceed: false, why: expect.stringContaining("touches what the daemon writes") });
    expect(compareNumbers(run, { ...run, config: 58 }, steps)).toMatchObject({ proceed: false, why: expect.stringContaining("lower") });
    expect(compareNumbers(run, { ...run, store: 36 }, steps)).toMatchObject({ proceed: false, why: expect.stringContaining("store number differs") });
    expect(compareNumbers(run, { ...run, auth: 2 }, steps)).toMatchObject({ proceed: false, why: expect.stringContaining("auth number differs") });
    for (const missing of [{ ...run, store: null }, { ...run, auth: null }, { ...run, config: null }]) expect(compareNumbers(run, missing, steps), JSON.stringify(missing)).toMatchObject({ proceed: false, why: expect.stringContaining("cannot be found") });
    expect(compareNumbers({ ...run, store: null }, { ...run }, steps)).toMatchObject({ proceed: false }); // missing on the running side too
    expect(compareNumbers(run, { ...run, config: 63 }, () => ({ unreadable: "x" }))).toMatchObject({ proceed: false, why: expect.stringContaining("could not be read") });
  });
});

interface Harness {
  deps: HermesRoundDeps;
  calls: string[];
  events: { level: string; type: string; msg: string }[];
  notices: string[];
  files: Map<string, string>;
  state: { turns: number; safe: boolean; now: number; held: Map<string, number>; out: boolean; looks: SignInLook[]; locked: boolean; lockedNow: boolean; heldNumbers: Set<string>; slept: number[]; takes: Record<string, number>; exposeFails: boolean; postFails: boolean; postStuck: boolean; installerTouches: boolean; failTouches: boolean; checkTouches: boolean; stuckStage: string | null; postStdout: string; keptFor: number | null; watched: string; touchWatched: boolean; timeouts: number[]; check: { ok: boolean; unchecked?: boolean; stage?: string; detail?: string }; headAfter: string; broken: string[]; stageFails: string | null; folders: Set<string> };
  folder: string;
}

function harness(over: { running?: { config: number; auth: number; store: number }; fresh?: { config: number; auth: number; store: number }; migrations?: string } = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), "pu4-"));
  made.push(dir);
  const programsDir = join(dir, "programs");
  const root = join(programsDir, "hermes");
  mkdirSync(root, { recursive: true });
  const name = folderName("1.1.0", COMMIT);
  const folder = join(root, name);
  const calls: string[] = [];
  const events: Harness["events"] = [];
  const notices: string[] = [];
  const running = over.running ?? { config: 59, auth: 1, store: 35 };
  const fresh = over.fresh ?? running;
  const files = new Map<string, string>();
  const put = (at: string, n: { config: number; auth: number; store: number }) => {
    files.set(join(at, NUMBER_FILES.config.file), CONFIG(n.config));
    files.set(join(at, NUMBER_FILES.auth.file), `AUTH_STORE_VERSION = ${n.auth}\n`);
    files.set(join(at, NUMBER_FILES.store.file), `SCHEMA_VERSION = ${n.store}\n`);
  };
  put("/old/hermes", running);
  put(folder, fresh);
  files.set(join(folder, MIGRATIONS_FILE), over.migrations ?? MIGRATIONS);
  const state: Harness["state"] = { turns: 0, safe: true, now: Date.UTC(2026, 11, 24, 13, 0), held: new Map(), out: false, looks: [{ state: "in", detail: "logged in" }], locked: false, lockedNow: false, heldNumbers: new Set(), slept: [], takes: {}, exposeFails: false, postFails: false, postStuck: false, installerTouches: false, failTouches: false, checkTouches: false, stuckStage: null, postStdout: "", keptFor: null, watched: "launcher: as it was", touchWatched: false, timeouts: [], check: { ok: true }, headAfter: COMMIT, broken: [], stageFails: null, folders: new Set() };
  const ok = (stdout = ""): StepResult => ({ ok: true, stdout, detail: "" });
  const deps: HermesRoundDeps = {
    now: () => state.now,
    startedAt: state.now - 3_600_000,
    programsDir,
    configBinary: () => undefined,
    freeBytes: () => 100 * 1024 ** 3,
    lastRoundAt: () => null,
    restartSafe: () => state.safe,
    turnsRunning: () => state.turns,
    lock: () => {
      if (state.locked) return null;
      state.locked = true;
      calls.push("lock");
      return (keep, remainingMs) => {
        if (keep) {
          state.keptFor = remainingMs ?? null;
          calls.push("keep");
          return; // the lock stays until its own time is over
        }
        state.locked = false;
        calls.push("unlock");
      };
    },
    sleep: async (ms) => void state.slept.push(ms),
    heldForNumbers: (n, running) => state.heldNumbers.has(`${n}|${running}`),
    httpGet: async (url) => {
      calls.push(`get ${url.includes("api.github") ? "api" : "page"}`);
      return url.includes("api.github") ? { status: 200, body: '{"tag_name":"v1.1.0"}' } : null;
    },
    git: async (args) => {
      calls.push(`git ${args[0]}`);
      if (args[0] === "ls-remote") return ok(`${COMMIT}\trefs/tags/v1.1.0^{}\n`);
      if (args[0] === "rev-parse") return ok(`${calls.filter((c) => c === "stage repository").length > 0 ? state.headAfter : COMMIT}\n`);
      return ok();
    },
    installer: async (_folder, stage, timeoutMs) => {
      calls.push(`stage ${stage}`);
      if (timeoutMs !== undefined) state.timeouts.push(timeoutMs);
      state.now += state.takes[stage] ?? 0;
      if (state.installerTouches && stage === "python-deps") state.watched = "launcher: repointed by the installer";
      if (state.failTouches && state.stageFails === stage) state.watched = "launcher: repointed by a stage that then failed";
      if (state.stuckStage === stage) return { ok: false, stdout: "", detail: `timeout and could not be ended: ${stage}`, stuck: true };
      return state.stageFails === stage ? { ok: false, stdout: "", detail: `exit 1: ${stage} broke` } : ok();
    },
    exposeOff: () => {
      calls.push("expose off");
      return state.exposeFails ? { ok: false, stdout: "", detail: "config.yaml has a `cli` section without `expose_on_path: false`" } : ok();
    },
    watched: () => {
      calls.push("watched");
      return state.watched;
    },
    postUpdate: async (_folder, timeoutMs) => {
      calls.push("post-update");
      if (state.postStuck) return { ok: false, stdout: "", detail: "timeout (what it had started was ended) and could not be ended: x", stuck: true };
      state.timeouts.push(timeoutMs);
      state.now += state.takes["post-update"] ?? 0;
      if (state.touchWatched) state.watched = "launcher: repointed";
      return state.postFails ? { ok: false, stdout: "", detail: "exit 1: post-update sync_skills: FAILED" } : state.postStdout ? { ok: true, stdout: state.postStdout, detail: "" } : ok();
    },
    readText: (path) => files.get(path) ?? null,
    names: () => state.broken,
    exists: (path) => state.folders.has(path),
    removeFolder: (f) => {
      calls.push("remove");
      state.folders.delete(f);
    },
    runningRoot: () => "/old/hermes",
    runningFile: () => "/old/hermes/.hermes/bin/hermes",
    runningVersion: async () => "1.0.4",
    settle: async () => void calls.push("settle"),
    check: async (file) => {
      calls.push(`check ${file.endsWith(HERMES_ENTRY) ? "entry" : file}`);
      if (state.checkTouches) state.watched = "launcher: repointed by the check's first start";
      return state.check;
    },
    signInLook: async (file) => {
      calls.push(`look ${file.startsWith("/old/") ? "old" : "new"}`);
      state.lockedNow = state.locked;
      const at = calls.filter((c) => c.startsWith("look ")).length - 1;
      return state.looks[Math.min(at, state.looks.length - 1)]!;
    },
    heldAt: (n) => state.held.get(n) ?? null,
    stoppedForGood: () => state.out,
    mark: () => void calls.push("mark"),
    switchTo: () => (calls.push("switch"), "1.0.4"),
    tidy: () => (calls.push("tidy"), []),
    sweepUnmarked: () => [],
    record: (event) => events.push(event),
    notify: (key) => notices.push(key),
  };
  return { deps, calls, events, notices, files, state, folder };
}

const order = (calls: string[], ...names: string[]): boolean => {
  let at = -1;
  for (const n of names) {
    const i = calls.indexOf(n, at + 1);
    if (i < 0) return false;
    at = i;
  }
  return true;
};

describe("the Hermes round (card PU4)", () => {
  it("runs the stages before the gate, settles, runs the stages that touch the home, checks the new, settles, proves the old, then marks, switches and prunes", async () => {
    const h = harness();
    const out = await runHermesRound(h.deps);
    expect(out).toEqual({ did: "updated", version: "1.1.0", from: "1.0.4" });
    expect(order(h.calls, "get api", "git ls-remote", "git clone", "git fetch", "git checkout", "git rev-parse", ...STAGES_BEFORE_GATE.map((s) => `stage ${s}`), "git rev-parse", "settle", ...STAGES_AFTER_GATE.map((s) => `stage ${s}`), "expose off", "post-update", "watched", "check entry", "settle", "look old", "mark", "switch", "tidy")).toBe(true);
    expect(h.calls.filter((c) => c === "settle")).toHaveLength(2);
    expect(h.calls.indexOf("stage config")).toBeGreaterThan(h.calls.indexOf("settle")); // nothing touches the home before the gateway is settled
    expect(h.events.at(-1)).toMatchObject({ type: "program.updated" });
  });

  it("is no round, and one notice, where no place names a valid stable tag", async () => {
    const h = harness();
    h.deps.httpGet = async () => ({ status: 200, body: '{"tag_name":"v2026.9.24"}', location: "https://github.com/x/y/releases/tag/v2026.9.24" });
    h.deps.git = async () => ({ ok: true, stdout: "x\trefs/tags/v2026.9.24\n", detail: "" });
    const out = await runHermesRound(h.deps);
    expect(out).toMatchObject({ did: "skipped", why: "no_release" });
    expect(h.notices).toEqual(["hermes:release"]);
    expect(h.calls).not.toContain("stage prerequisites");
  });

  it("does nothing where the release is the version that runs", async () => {
    const h = harness();
    h.deps.runningVersion = async () => "1.1.0";
    expect(await runHermesRound(h.deps)).toEqual({ did: "unchanged", version: "1.1.0" });
    expect(h.calls.some((c) => c.startsWith("git clone"))).toBe(false);
  });

  it("does not look at a version that failed or was held within a day, and looks again after it", async () => {
    const h = harness();
    h.state.held.set(folderName("1.1.0", COMMIT), h.state.now - 3_600_000);
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "held", version: "1.1.0" });
    expect(h.calls.some((c) => c.startsWith("git clone"))).toBe(false);
    h.state.held.set(folderName("1.1.0", COMMIT), h.state.now - 25 * 3_600_000);
    expect((await runHermesRound(h.deps)).did).toBe("updated");
  });

  it("gates: the quiet window, a config binary, a recent start, no room, the round stopped for good", async () => {
    let h = harness();
    h.state.now = Date.UTC(2026, 11, 24, 23, 0);
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "skipped", why: "quiet_window" });
    h = harness();
    h.deps.configBinary = () => "/usr/local/bin/hermes";
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "skipped", why: "config_binary" });
    h = harness();
    h.deps.freeBytes = () => 1024 ** 3;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "skipped", why: "room" });
    h = harness();
    h.state.out = true;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "skipped", why: "out" });
    expect(h.calls).toEqual([]);
  });

  it("holds, with the folder removed and no installer stage, where the store or sign-in number differs or cannot be found", async () => {
    for (const fresh of [{ config: 59, auth: 1, store: 36 }, { config: 59, auth: 2, store: 35 }]) {
      const h = harness({ fresh });
      expect(await runHermesRound(h.deps)).toMatchObject({ did: "held" });
      expect(h.calls.some((c) => c.startsWith("stage "))).toBe(false);
      expect(h.calls).toContain("remove");
      expect(h.events.at(-1)).toMatchObject({ type: "program.update_held" });
      expect(h.notices).toEqual([`hermes:held:${folderName("1.1.0", COMMIT)}`]);
    }
    const h = harness();
    h.files.delete(join(h.folder, NUMBER_FILES.store.file));
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "held", why: expect.stringContaining("cannot be found") });
  });

  it("holds before any stage where a migration step touches what the daemon writes, or the steps cannot be read; proceeds where they are harmless", async () => {
    let h = harness({ fresh: { config: 63, auth: 1, store: 35 } });
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "held", why: expect.stringContaining("touches what the daemon writes") });
    expect(h.calls.some((c) => c.startsWith("stage "))).toBe(false);
    h = harness({ fresh: { config: 63, auth: 1, store: 35 }, migrations: MIGRATIONS.replace('config["stt"]["provider"] = "nous"', 'config["y"] = 2').replace("the stt provider", "a thing") });
    expect((await runHermesRound(h.deps)).did).toBe("updated");
    h = harness({ fresh: { config: 63, auth: 1, store: 35 } });
    h.files.delete(join(h.folder, MIGRATIONS_FILE));
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "held", why: expect.stringContaining("could not be read") });
  });

  it("stops where the installer's own HEAD is not our commit, or it moved a checkout aside, before anything touches the home", async () => {
    let h = harness();
    h.state.headAfter = OTHER;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "repository", detail: expect.stringContaining("another commit than the rule we read") });
    expect(h.calls).not.toContain("stage config");
    expect(h.calls).not.toContain("settle");
    h = harness();
    h.state.broken = [`${folderName("1.1.0", COMMIT)}.broken-20261224-130000`];
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "repository", detail: expect.stringContaining("moved the checkout aside") });
    expect(h.calls).not.toContain("stage config");
  });

  it("does not touch the home with a turn running, restart-safety not safe, or the quiet window begun, and removes the unchecked folder", async () => {
    for (const set of [(s: Harness["state"]) => { s.turns = 1; }, (s: Harness["state"]) => { s.safe = false; }]) {
      const h = harness();
      set(h.state);
      expect((await runHermesRound(h.deps)).did).toBe("skipped");
      expect(h.calls).not.toContain("stage config");
      expect(h.calls).not.toContain("settle");
      expect(h.calls).toContain("remove");
    }
  });

  it("names the stage that failed, removes the folder, tells once, and leaves the old Hermes", async () => {
    for (const stage of ["venv", "config"]) {
      const h = harness();
      h.state.stageFails = stage;
      expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: `installer stage ${stage}` });
      expect(h.calls).toContain("remove");
      expect(h.calls).not.toContain("switch");
      expect(h.notices).toEqual([`hermes:failed:${folderName("1.1.0", COMMIT)}`]);
    }
  });

  it("a failed check still settles the gateway and proves the old one, then removes the folder and does not switch", async () => {
    const h = harness();
    h.state.check = { ok: false, stage: "question", detail: "it answered nothing" };
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "check (question)" });
    expect(order(h.calls, "check entry", "settle", "look old", "remove")).toBe(true);
    expect(h.calls).not.toContain("switch");
    expect(h.calls).not.toContain("mark");
  });

  it("an unchecked question (a limit) is not a failure and not switched; it is tried again", async () => {
    const h = harness();
    h.state.check = { ok: false, unchecked: true, detail: "the plan credit is spent" };
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "unchecked" });
    expect(h.calls).not.toContain("switch");
    expect(h.events.at(-1)).toMatchObject({ type: "program.update_unchecked" });
  });

  it("a look that says the sign-in is dead is `out` at once: nothing switches, one notice says Hermes may be out, and no round follows", async () => {
    const h = harness();
    h.state.looks = [{ state: "out", detail: "logged out (relogin required)" }];
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "out" });
    expect(h.calls.filter((c) => c === "look old")).toHaveLength(1);
    expect(h.state.slept).toEqual([]);
    expect(h.calls).not.toContain("switch");
    expect(h.calls).not.toContain("mark");
    expect(h.events.at(-1)).toMatchObject({ type: "program.update_held", msg: expect.stringContaining("hermes out:") });
    expect(h.events.at(-1)!.msg).toContain("may already be at config 59");
    expect(h.notices).toEqual([`hermes:out:${folderName("1.1.0", COMMIT)}`]);
  });

  it("a look that came to nothing is looked at again a few minutes later: signed in then, it switches; dead then, `out`; nothing again, a failure (not out, not switched), tried again after a day", async () => {
    const unknown: SignInLook = { state: "unknown", detail: "the look did not answer" };
    let h = harness();
    h.state.looks = [unknown, { state: "in", detail: "logged in" }];
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "updated" });
    expect(h.state.slept).toEqual([LOOK_AGAIN_MS]);
    h = harness();
    h.state.looks = [unknown, { state: "out", detail: "logged out (no reason given)" }];
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "out" });
    expect(h.events.at(-1)!.msg).toContain("looked at twice");
    h = harness();
    h.state.looks = [unknown, unknown];
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "sign-in look" });
    expect(h.state.slept).toEqual([LOOK_AGAIN_MS]);
    expect(h.calls).not.toContain("switch");
    expect(h.events.at(-1)).toMatchObject({ type: "program.update_failed", msg: expect.stringContaining("may already be at config 59") });
    expect(h.events.at(-1)!.msg).not.toContain("hermes out:");
    expect(h.notices).toEqual([`hermes:failed:${folderName("1.1.0", COMMIT)}`]);
  });

  it("holds the surface from before the gateway is settled to the switch or the stop, and lets go on every way out", async () => {
    let h = harness();
    expect((await runHermesRound(h.deps)).did).toBe("updated");
    expect(order(h.calls, "lock", "settle", "stage config", "expose off", "post-update", "check entry", "look old", "switch", "tidy", "unlock")).toBe(true);
    expect(h.state.lockedNow).toBe(true); // the look was made under the lock
    expect(h.calls.indexOf("lock")).toBeLessThan(h.calls.indexOf("settle"));
    expect(h.calls.indexOf("lock")).toBeGreaterThan(h.calls.indexOf("stage python-deps")); // not held through the stages that touch nothing
    for (const mutate of [
      (x: ReturnType<typeof harness>) => { x.state.postFails = true; },
      (x: ReturnType<typeof harness>) => { x.state.check = { ok: false, stage: "question", detail: "no answer" }; },
      (x: ReturnType<typeof harness>) => { x.state.check = { ok: false, unchecked: true, detail: "limit" }; },
      (x: ReturnType<typeof harness>) => { x.state.looks = [{ state: "out", detail: "logged out (no reason given)" }]; },
      (x: ReturnType<typeof harness>) => { x.deps.check = async () => { throw new Error("boom"); }; },
      (x: ReturnType<typeof harness>) => { x.deps.settle = async () => { throw new Error("settle broke"); }; },
    ]) {
      h = harness();
      mutate(h);
      await runHermesRound(h.deps).catch(() => undefined);
      expect(h.state.locked).toBe(false);
      expect(h.calls.filter((c) => c === "lock")).toHaveLength(1);
      expect(h.calls.filter((c) => c === "unlock")).toHaveLength(1);
    }
  });

  it("ends itself before the lock does: each stage after the gate gets what is left minus the reserve for the check and the look, and none is started with less than a minute of that", async () => {
    let h = harness();
    expect((await runHermesRound(h.deps)).did).toBe("updated");
    expect(h.state.timeouts).toHaveLength(STAGES_AFTER_GATE.length + 1); // the stage and the program's own home step
    for (const ms of h.state.timeouts) expect(ms).toBeLessThanOrEqual(LOCK_MAX_MS - AFTER_STAGES_RESERVE_MS);
    h = harness();
    h.state.takes["config"] = 50 * 60_000; // the stage that takes long (its own limit is the share, so a real one would have been killed at 45 minutes)
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "post-update", detail: expect.stringContaining("no time left under the lock") });
    expect(h.calls).not.toContain("check entry");
    expect(h.calls.filter((c) => c === "unlock")).toHaveLength(1);
    expect(h.calls).not.toContain("switch");
  });

  it("does not take the lock where a turn is taken in (counted before it starts) or the lock is held already, and does not touch the home", async () => {
    let h = harness();
    h.state.turns = 1;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "skipped", why: "busy" });
    expect(h.state.locked).toBe(false);
    expect(h.calls).toContain("unlock");
    expect(h.calls).not.toContain("settle");
    h = harness();
    h.state.locked = true; // an earlier round's
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "skipped", why: "busy" });
    expect(h.calls).not.toContain("settle");
    expect(h.state.locked).toBe(true);
  });

  it("a version held for its numbers stays held, with no fetch, while the running version is the same; another running version, or only a failure, looks again", async () => {
    let h = harness({ fresh: { config: 59, auth: 1, store: 36 } });
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "held" });
    expect(h.events.at(-1)!.msg).toContain(`hermes ${folderName("1.1.0", COMMIT)}: numbers (running 1.0.4):`);
    h = harness();
    h.state.heldNumbers.add(`${folderName("1.1.0", COMMIT)}|1.0.4`);
    h.state.held.set(folderName("1.1.0", COMMIT), h.state.now - 400 * 3_600_000);
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "held", why: expect.stringContaining("numbers") });
    expect(h.calls.some((c) => c.startsWith("git clone"))).toBe(false);
    h.deps.runningVersion = async () => "1.0.5";
    expect((await runHermesRound(h.deps)).did).toBe("updated");
  });

  it("says in the event of a stop past the gate that the home may already be migrated, and not of a stop before it", async () => {
    let h = harness({ fresh: { config: 59, auth: 1, store: 35 } });
    h.state.stageFails = "config";
    await runHermesRound(h.deps);
    expect(h.events.at(-1)!.msg).toContain("may already be at config 59");
    h = harness();
    h.state.stageFails = "venv";
    await runHermesRound(h.deps);
    expect(h.events.at(-1)!.msg).not.toContain("already be at config");
  });
});

describe("the sign-in look's words (card PU4, from hermes_cli/auth_commands.py)", () => {
  it("is in only for `nous: logged in`", () => {
    expect(judgeSignInLook("nous: logged in\n  auth_type: oauth\n", "").state).toBe("in");
  });
  it("is out for a logged out with no reason, or a reason that asks for a new sign-in", () => {
    expect(judgeSignInLook("nous: logged out\n", "").state).toBe("out");
    expect(judgeSignInLook("nous: logged out (Refresh session has been revoked: invalid_grant; re-login required)\n", "").state).toBe("out");
    expect(judgeSignInLook("nous: logged out (nous_auth_missing_refresh_token)\n", "").state).toBe("out");
  });
  it("is unknown for a server error, a 429, the firewall, no answer, or a reason it does not know", () => {
    for (const reason of ["Nous Portal is temporarily unavailable (HTTP 503).", "Nous Portal rate-limited the token refresh (HTTP 429). Credentials kept; try again shortly.", "Nous Portal's edge firewall challenged the token refresh (HTTP 403, x-vercel-mitigated=deny). Credentials kept; try again shortly.", "something odd"]) {
      expect(judgeSignInLook(`nous: logged out (${reason})\n`, "").state, reason).toBe("unknown");
    }
    expect(judgeSignInLook("", "Traceback ...").state).toBe("unknown");
  });
});

describe("the version in a program's words (card PU4, L1)", () => {
  const first = (words: string): string | null => VERSION_IN_WORDS.exec(words)?.[1] ?? null;
  it("reads Hermes' line with its v, its date and its suffix, and the other programs' lines as before", () => {
    expect(first("Hermes Agent v1.1.0 (2026.12.20)")).toBe("1.1.0");
    expect(first("Hermes Agent v1.1.0 (2026.12.20) · stable · local a1b2c3d4e5f6")).toBe("1.1.0");
    expect(first("Hermes Agent v1.1.0+3.gabcdef1 (2026.12.20)")).toBe("1.1.0+3.gabcdef1");
    expect(first("2.1.314 (Claude Code)")).toBe("2.1.314");
    expect(first("codex-cli 0.12.3")).toBe("0.12.3");
    expect(first("1.2.3")).toBe("1.2.3");
    expect(first("agy version 0.9.1-beta.2")).toBe("0.9.1-beta.2");
    expect(first("no number here")).toBeNull();
  });
});

describe("the owner's checkout behind his start script (card PU4)", () => {
  it("is the folder before /.hermes/bin/hermes, in the file's own path or in the script's exec line", () => {
    expect(rootOfBinary("/Users/x/hermes-agent/.hermes/bin/hermes", () => null)).toBe("/Users/x/hermes-agent");
    expect(rootOfBinary("/nonexistent/hermes", () => '#!/bin/sh\nexec "/Users/x/hermes-agent/.hermes/bin/hermes" "$@"\n')).toBe("/Users/x/hermes-agent");
    expect(rootOfBinary("/nonexistent/hermes", () => "#!/bin/sh\necho hi\n")).toBeNull();
    expect(rootOfBinary("/nonexistent/hermes", () => null)).toBeNull();
  });
});

describe("the surface lock in the service (card PU4, M1)", () => {
  function service() {
    const home = mkdtempSync(join(tmpdir(), "pu4l-"));
    made.push(home);
    const events: { level: string; type: string; msg: string }[] = [];
    const config = parseConfig(`${configYaml()}\nprograms:\n  enabled: true\n`).programs;
    let at = Date.parse("2026-12-24T12:00:00Z");
    const svc = new ProgramService({
      config: () => config,
      store: new Store(":memory:"),
      root: join(home, "program-work"),
      env: () => ({ PATH: process.env["PATH"], HOME: home }),
      home,
      record: (e: { level: string; type: string; msg: string }) => events.push(e),
      now: () => new Date(at),
      executable: () => true,
    } as never);
    return { svc, events, advance: (ms: number) => void (at += ms) };
  }
  const ask = { requestId: "r1", surface: "hermes", tools: [], input: [{ role: "user", content: "hi" }], files: [] } as never;

  it("refuses a turn as out for update (kind crash) while it is held, and takes a turn again once it is let go", async () => {
    const h = service();
    const unlock = h.svc.lockForUpdate("hermes")!;
    expect(unlock).toBeTypeOf("function");
    expect(h.svc.updating("hermes")).toBe(true);
    expect(h.svc.updating("claude-code")).toBe(false);
    const refused = await h.svc.turn(ask);
    expect(refused).toMatchObject({ ok: false, error: "unavailable", kind: "crash", detail: expect.stringContaining("out for update") });
    expect(h.svc.running("hermes")).toBe(0); // a refused turn is not left counted
    unlock();
    expect(h.svc.updating("hermes")).toBe(false);
    expect(await h.svc.turn(ask)).not.toMatchObject({ detail: expect.stringContaining("out for update") });
  });

  it("is held by one at a time; a release lets go only of its own lock; a lock past its longest time is let go by itself, with an event", () => {
    const h = service();
    const first = h.svc.lockForUpdate("hermes")!;
    expect(h.svc.lockForUpdate("hermes")).toBeNull();
    h.advance(LOCK_MAX_MS + 1000);
    expect(h.svc.updating("hermes")).toBe(false);
    expect(h.events.at(-1)).toMatchObject({ type: "program.update_held", msg: expect.stringContaining("let go after") });
    const second = h.svc.lockForUpdate("hermes")!;
    first(); // the old round's late release does not let go of the new lock
    expect(h.svc.updating("hermes")).toBe(true);
    second();
    expect(h.svc.updating("hermes")).toBe(false);
  });

  it("a new service has no lock: a restart in the middle of a round leaves none", () => {
    expect(service().svc.updating("hermes")).toBe(false);
  });
});

describe("the round without `products` and `complete`, with the program's own home step (PU4, Linux worker's reading of 6db74ac2)", () => {
  it("never runs `products` or `complete`: the installer's stages after the gate are `config` alone", async () => {
    expect([...STAGES_AFTER_GATE]).toEqual(["config"]);
    const h = harness();
    await runHermesRound(h.deps);
    expect(h.calls).not.toContain("stage products");
    expect(h.calls).not.toContain("stage complete");
  });

  it("sets the expose switch off before the program's home step, and the home step comes before the check", async () => {
    const h = harness();
    await runHermesRound(h.deps);
    expect(order(h.calls, "watched", "git clone", "stage config", "expose off", "post-update", "watched", "check entry")).toBe(true);
  });

  it("stops at once, with the folder removed and the old Hermes going on, where the switch cannot be set off (the home step is then not run)", async () => {
    const h = harness();
    h.state.exposeFails = true;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "expose off" });
    expect(h.calls).not.toContain("post-update");
    expect(h.calls).not.toContain("check entry");
    expect(h.calls.filter((c) => c === "unlock")).toHaveLength(1);
  });

  it("fails at the home step when it fails, and says the home may be migrated", async () => {
    const h = harness();
    h.state.postFails = true;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "post-update" });
    expect(h.events.at(-1)!.msg).toContain("may already be at config");
    expect(h.calls).not.toContain("check entry");
    expect(h.calls).not.toContain("switch");
  });

  it("keeps the lock to its end where something the home step started could not be ended, and says so once", async () => {
    const h = harness();
    h.state.postStuck = true;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "post-update", detail: expect.stringContaining("stays out for update") });
    expect(h.calls).toContain("keep");
    expect(h.calls).not.toContain("unlock");
    expect(h.state.locked).toBe(true); // the surface goes on refusing turns
    expect(h.events.filter((e) => e.level === "error")).toHaveLength(1);
    expect(h.notices).toHaveLength(1);
    expect(h.calls).not.toContain("check entry");
    // The hold on restart-safety ends with what is left of the lock's time, not a whole lock's time from now; and the folder (which a process may still write to) is left to the sweep.
    expect(h.state.keptFor).toBeLessThanOrEqual(LOCK_MAX_MS);
    expect(h.state.keptFor).toBeGreaterThan(0);
    expect(h.calls).not.toContain("remove");
  });

  it("a long first stage uses up the lock's time: what the stuck step keeps is only what was left", async () => {
    const h = harness();
    h.state.takes["python-deps"] = 0;
    h.state.takes["post-update"] = 20 * 60_000;
    h.state.postStuck = true;
    // postStuck returns before the time is taken; a stage after the gate takes the time instead.
    h.state.takes[STAGES_AFTER_GATE[0]!] = 20 * 60_000;
    await runHermesRound(h.deps);
    expect(h.state.keptFor).toBeLessThanOrEqual(LOCK_MAX_MS - 20 * 60_000);
    expect(h.state.keptFor).toBeGreaterThan(0);
  });

  it("a stuck stage before the gate leaves its folder to the sweep, says so, and takes no lock", async () => {
    const h = harness();
    h.state.stuckStage = STAGES_BEFORE_GATE[0]!;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", detail: expect.stringContaining("left to the sweep") });
    expect(h.calls).not.toContain("remove");
    expect(h.calls).not.toContain("lock");
  });

  it("looks at the owner's files before the first step, at the gate and at the end: the installer touching one stops the round before the home is touched", async () => {
    const h = harness();
    h.state.installerTouches = true;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "owner's files", detail: expect.stringContaining("while the installer ran") });
    expect(h.calls).not.toContain("settle");
    expect(h.calls).not.toContain("post-update");
    expect(h.calls.indexOf("watched")).toBeLessThan(h.calls.findIndex((c) => c.startsWith("stage ")));
  });

  it("a stage that changed one of the owner's files and then ended badly says so too, beside its own failure", async () => {
    const h = harness();
    h.state.stageFails = STAGES_AFTER_GATE[0]!;
    h.state.failTouches = true;
    const outcome = await runHermesRound(h.deps);
    expect(outcome).toMatchObject({ did: "failed", step: `installer stage ${STAGES_AFTER_GATE[0]}` });
    expect((outcome as { detail: string }).detail).toContain("broke");
    expect((outcome as { detail: string }).detail).toContain("a shell file changed while it ran");
    const plain = harness();
    plain.state.stageFails = STAGES_AFTER_GATE[0]!;
    expect((await runHermesRound(plain.deps) as { detail: string }).detail).not.toContain("shell file changed");
  });

  it("looks at the owner's files once more right before the switch: the check question is the new version's first start; changed, nothing is switched and it is said", async () => {
    const h = harness();
    h.state.checkTouches = true;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "owner's files", detail: expect.stringContaining("while the new version was checked") });
    expect(h.calls).not.toContain("switch");
    expect(h.calls).not.toContain("mark");
    expect(h.calls.filter((c) => c === "unlock")).toHaveLength(1);
  });

  it("puts the home step's own migrate_config line into the event; a skip (a config without a number) is no failure", async () => {
    const h = harness();
    h.state.postStdout = "  post-update adopt_blessed_checkout: ok\n  post-update migrate_config: skipped (below-support-floor)\n  post-update sync_skills: ok\n";
    expect((await runHermesRound(h.deps)).did).toBe("updated");
    const said = h.events.find((e) => e.type === "program.updated")!.msg;
    expect(said).toContain("migrate_config skipped (below-support-floor)");
    expect(said).toContain("a skip is no failure");
    const plain = harness();
    plain.state.postStdout = "  post-update migrate_config: ok\n";
    await runHermesRound(plain.deps);
    expect(plain.events.find((e) => e.type === "program.updated")!.msg).toContain("migrate_config ok");
    expect(plain.events.find((e) => e.type === "program.updated")!.msg).not.toContain("a skip is no failure");
  });

  it("fails, and does not switch, where the owner's launcher or a shell file changed while the home step ran", async () => {
    const h = harness();
    h.state.touchWatched = true;
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "owner's files" });
    expect(h.calls).not.toContain("switch");
    expect(h.calls.filter((c) => c === "unlock")).toHaveLength(1);
  });
});

describe("the look's words, the six dead sign-ins of the Linux worker's list (PU4)", () => {
  const dead = [
    "nous: logged out (No access token found for Nous Portal login.)\n",
    "nous: logged out (Session expired and no refresh token is available.)\n",
    "nous: logged out (agent key is not a usable inference JWT (expired at 2026-12-01) and no refresh token is available. Re-authenticate with: hermes auth add nous)\n",
    "nous: logged out (agent key is not a usable inference JWT (malformed\n  header) and no refresh token is available.\n  Re-authenticate with: hermes login)\nother: logged in (x)\n",
    "nous: logged out (Refresh session has been revoked: invalid_grant; re-login required)\n",
    "nous: logged out (HTTP 400 invalid_grant)\n",
  ];
  it("calls each of them out", () => {
    for (const words of dead) expect(judgeSignInLook(words, "").state, words).toBe("out");
  });
  it("does not call out Hermes' default sentence for any refused refresh (`Refresh token exchange failed`, auth_nous.py): the credentials are kept, so it is unknown", () => {
    for (const words of ["nous: logged out (Refresh token exchange failed)\n", "nous: logged out (refresh token exchange failed)\nother: logged in (x)\n"]) expect(judgeSignInLook(words, "").state, words).toBe("unknown");
  });
  it("a look that says it twice is a failure (not out, not switched) and is tried again after a day", async () => {
    const said = judgeSignInLook("nous: logged out (Refresh token exchange failed)\n", "");
    const h = harness();
    h.state.looks = [said, said];
    expect(await runHermesRound(h.deps)).toMatchObject({ did: "failed", step: "sign-in look" });
    expect(h.calls).not.toContain("switch");
    expect(h.events.at(-1)!.msg).not.toContain("hermes out:");
  });
  it("does not call out the server failing, a rate limit or a firewall, with the sign-in intact, nested brackets and lines or not", () => {
    for (const words of [
      "nous: logged out (HTTP 503: service temporarily unavailable)\n",
      "nous: logged out (HTTP 429 rate limit (retry later))\n",
      "nous: logged out (blocked by a firewall (edge))\n",
      "nous: logged out (the server answered 502\n  Bad Gateway)\n",
      "nous: logged out (Refresh token exchange failed: HTTP 503)\n",
    ]) expect(judgeSignInLook(words, "").state, words).toBe("unknown");
  });
  it("reads a word that holds \"edge\" (acknowledge) as no server failing", () => {
    expect(judgeSignInLook("nous: logged out (no refresh token; acknowledge: re-authenticate)\n", "").state).toBe("out");
  });
});

describe("the files the round touches (PU4)", () => {
  const folder = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "pu4x-"));
    made.push(dir);
    return dir;
  };

  it("sets `cli.expose_on_path: false` through the YAML document: a missing file is made, other keys stay, an off key is left, and the four faults of a pattern are read as what they are", () => {
    const home = folder();
    const file = join(home, "config.yaml");
    const text = () => readFileSync(file, "utf8");
    expect(exposeOffIn(home)).toMatchObject({ ok: true, detail: "set" });
    expect(text()).toBe("cli:\n  expose_on_path: false\n");
    expect(exposeOffIn(home)).toMatchObject({ ok: true, detail: "already off" });
    writeFileSync(file, "# mine\nmodel: x\nterminal:\n  a: 1\n");
    expect(exposeOffIn(home)).toMatchObject({ ok: true, detail: "set" });
    expect(text()).toContain("# mine\nmodel: x\nterminal:\n  a: 1\n");
    expect(parseDocument(text()).getIn(["cli", "expose_on_path"])).toBe(false);
    // 1. `{}` is a mapping: the result still parses.
    writeFileSync(file, "{}");
    expect(exposeOffIn(home)).toMatchObject({ ok: true, detail: "set" });
    expect(parseDocument(text()).errors).toEqual([]);
    expect(parseDocument(text()).getIn(["cli", "expose_on_path"])).toBe(false);
    // 2. A quoted `"cli":` is the same key: no second `cli` is made.
    writeFileSync(file, '"cli":\n  other: 1\n');
    expect(exposeOffIn(home)).toMatchObject({ ok: true, detail: "set" });
    expect(parseDocument(text()).errors).toEqual([]);
    expect(text().match(/cli/g)).toHaveLength(1);
    expect(parseDocument(text()).toJS()).toEqual({ cli: { other: 1, expose_on_path: false } });
    // 3. `expose_on_path: false` under another section is not this key.
    writeFileSync(file, "terminal:\n  expose_on_path: false\n");
    expect(exposeOffIn(home)).toMatchObject({ ok: true, detail: "set" });
    expect(parseDocument(text()).toJS()).toEqual({ terminal: { expose_on_path: false }, cli: { expose_on_path: false } });
    // 4. A `cli` section without the key gets it (it does not stop every round); an on key is turned off.
    writeFileSync(file, "cli:\n  other: 1\n");
    expect(exposeOffIn(home)).toMatchObject({ ok: true });
    expect(parseDocument(text()).toJS()).toEqual({ cli: { other: 1, expose_on_path: false } });
    writeFileSync(file, "cli:\n  expose_on_path: true\n");
    expect(exposeOffIn(home)).toMatchObject({ ok: true, detail: "set" });
    expect(parseDocument(text()).toJS()).toEqual({ cli: { expose_on_path: false } });
    // A file that does not parse, or a `cli` that is no mapping, is left as it was and the step says so.
    writeFileSync(file, "cli: [unclosed\n");
    expect(exposeOffIn(home)).toMatchObject({ ok: false, detail: expect.stringContaining("does not parse") });
    expect(text()).toBe("cli: [unclosed\n");
    writeFileSync(file, "cli: yes\n");
    expect(exposeOffIn(home)).toMatchObject({ ok: false, detail: expect.stringContaining("not a mapping") });
    expect(text()).toBe("cli: yes\n");
  });

  it("fingerprints the owner's launcher and shell files by what lstat says, never by what is in them: a repointed link, a new, a removed, a replaced or a rewritten file shows", async () => {
    const home = folder();
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    symlinkSync("/somewhere/hermes", join(home, ".local", "bin", "hermes"));
    writeFileSync(join(home, ".bashrc"), "export A=1\n");
    const before = watchedFingerprint(home);
    expect(watchedFingerprint(home)).toBe(before);
    expect(before).toContain(".local/bin/hermes: link to /somewhere/hermes");
    expect(before).not.toContain("export"); // no content of a file is in it
    await new Promise((r) => setTimeout(r, 15));
    writeFileSync(join(home, ".bashrc"), "export A=1\nexport PATH=x\n");
    expect(watchedFingerprint(home)).not.toBe(before);
    rmSync(join(home, ".local", "bin", "hermes"));
    symlinkSync("/elsewhere/hermes", join(home, ".local", "bin", "hermes"));
    expect(watchedFingerprint(home)).toContain("link to /elsewhere/hermes");
    writeFileSync(join(home, ".zshrc"), "x\n");
    expect(watchedFingerprint(home)).not.toContain(".zshrc: absent");
    expect(watchedFingerprint(undefined)).toBe("no HOME");
  });
});

describe("a step that is cut off ends with everything it started, before the answer (PU4, finding 1)", () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const stand = (body: string): { script: string; dir: string } => {
    const dir = mkdtempSync(join(tmpdir(), "pu4g-"));
    made.push(dir);
    const script = join(dir, "step.mjs");
    writeFileSync(script, body);
    return { script, dir };
  };
  // A stand-in step: a shell-like parent that starts a child (which writes its own pid to a file, and a tick every 50 ms) and waits.
  const SPAWNER = (ignoreTerm: boolean, parentExits: boolean) => `
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
const dir = process.argv[2];
const child = spawn(process.execPath, ["-e", ${JSON.stringify(`${ignoreTerm ? "process.on('SIGTERM',()=>{});" : ""}require('fs').writeFileSync(process.argv[1]+'/child.pid', String(process.pid)); setInterval(()=>require('fs').appendFileSync(process.argv[1]+'/ticks','x'),50);`)}, dir], { stdio: "ignore" });
writeFileSync(dir + "/parent.pid", String(process.pid));
${parentExits ? "setTimeout(()=>process.exit(0), 300);" : "setInterval(()=>{}, 1000);"}
`;

  it("on the time's end, ends the file and the child it started (TERM), and answers only after both are gone; nothing writes afterwards", async () => {
    const { script, dir } = stand(SPAWNER(false, false));
    const done = await runInGroup(process.execPath, [script, dir], { timeout: 700, graceMs: 1000, goneMaxMs: 3000 });
    expect(done).toMatchObject({ ok: false, timedOut: true, stillRunning: false });
    expect(done.detail).toContain("timeout");
    const childPid = Number(readFileSync(join(dir, "child.pid"), "utf8"));
    expect(alive(childPid)).toBe(false);
    const size = statSync(join(dir, "ticks")).size;
    await new Promise((r) => setTimeout(r, 300));
    expect(statSync(join(dir, "ticks")).size).toBe(size);
  });

  it("kills what ignores TERM, after the grace", async () => {
    const { script, dir } = stand(SPAWNER(true, false));
    const done = await runInGroup(process.execPath, [script, dir], { timeout: 700, graceMs: 400, goneMaxMs: 3000 });
    expect(done).toMatchObject({ timedOut: true, stillRunning: false });
    expect(alive(Number(readFileSync(join(dir, "child.pid"), "utf8")))).toBe(false);
  });

  it("ends what a step that exited by itself left running, and says so", async () => {
    const { script, dir } = stand(SPAWNER(false, true));
    const done = await runInGroup(process.execPath, [script, dir], { timeout: 5000, graceMs: 1000, goneMaxMs: 3000 });
    // The step itself ended well (exit 0): what it left running is ended and said (leftBehind), and the step is not a failure for it.
    expect(done).toMatchObject({ ok: true, leftBehind: true, stillRunning: false });
    expect(alive(Number(readFileSync(join(dir, "child.pid"), "utf8")))).toBe(false);
  });

  it("answers ok with the tail of its words for a step that ends clean, and not ok with its exit for one that fails", async () => {
    const good = stand('console.log("all done");');
    expect(await runInGroup(process.execPath, [good.script], { timeout: 5000 })).toMatchObject({ ok: true, timedOut: false, leftBehind: false, detail: "all done" });
    const bad = stand('console.error("broke"); process.exit(3);');
    expect(await runInGroup(process.execPath, [bad.script], { timeout: 5000 })).toMatchObject({ ok: false, detail: expect.stringContaining("exit 3") });
  });

  it("endGroup says true for a group that is not there", async () => {
    expect(await endGroup(2 ** 24, 10, 10)).toBe(true);
  });
});

describe("a hermes round holds restart-safety while it has the surface's lock (PU4, gap 6)", () => {
  it("takes a hold with the lock and releases it with the lock, and the round's own check does not count its own hold", () => {
    const events: string[] = [];
    let locked = false;
    const options = {
      programs: {
        lockForUpdate: () => {
          if (locked) return null;
          locked = true;
          events.push("lock");
          return () => {
            locked = false;
            events.push("unlock");
          };
        },
      },
      hold: (label: string) => {
        events.push(`hold ${label}`);
        return () => events.push("release");
      },
      restartSafe: (ignoring?: string) => {
        events.push(`safe? ${ignoring ?? "-"}`);
        return true;
      },
      programsDir: "/nonexistent/programs",
      env: () => ({}),
      configBinary: () => undefined,
    } as unknown as RuntimeOptions;
    const deps = hermesDeps(options);
    const release = deps.lock()!;
    expect(deps.lock()).toBeNull(); // held already: no second hold
    expect(deps.restartSafe()).toBe(true);
    release();
    expect(events).toEqual(["lock", `hold ${HERMES_HOLD}`, "safe? hermes update round", "release", "unlock"]);
  });
});
