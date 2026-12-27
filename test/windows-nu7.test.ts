/** Card NU7: Windows on the way from a question to an answer, by stand-ins for the system's own programs. What only a real Windows can show is docs/windows-check.md's. */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findChrome } from "../src/chrome/binary.ts";
import { hostFor } from "../src/host/index.ts";
import { NOT_ON_WINDOWS, notYetWords } from "../src/host/not-yet.ts";
import { othersIn, realTools, windowsHostWith, type WindowsTools } from "../src/host/windows.ts";
import { addToLogin, askToStop, listen, pipeName, removeFromLogin, RUN_MAX, runValue, startCommand } from "../src/host/windows-login.ts";
import { defaultDirs } from "../src/paths.ts";
import { defaultKeyStore } from "../src/payments/default-store.ts";
import { buildChildEnv } from "../src/programs/env.ts";
import { windowsPressure } from "../src/programs/pressure.ts";
import { scriptEnv } from "./script-env.ts";

const ME = "S-1-5-21-111-222-333-1001";
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "nu7-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Ran = { file: string; args: string[]; env?: Record<string, string> };
function machine(answer: (ran: Ran) => { status: number | null; stdout: string } = () => ({ status: 0, stdout: "" }), files: string[] = [], texts: string[] = []) {
  const ran: Ran[] = [];
  let at = 0;
  const tools: WindowsTools = {
    run: (file, args, env) => {
      const one = { file, args, ...(env ? { env } : {}) };
      ran.push(one);
      return answer(one);
    },
    isFile: (path) => files.includes(path) || texts.includes(path),
    isProgram: (path) => files.includes(path),
    mustExist: () => undefined,
    env: () => ({ SystemRoot: "C:\\Windows", Path: "C:\\Windows\\system32;\"D:\\My Tools\";relative;C:\\npm", LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" }),
    now: () => at,
  };
  return { host: windowsHostWith(tools), tools, ran, later: (ms: number) => (at += ms) };
}

describe("ending a program with everything it started", () => {
  it("asks taskkill by its full path, for the tree and by force, and starts programs with no window and no group", () => {
    const { host, ran } = machine();
    host.endTree(4321, "SIGTERM");
    expect(ran).toEqual([{ file: "C:\\Windows\\System32\\taskkill.exe", args: ["/PID", "4321", "/T", "/F"] }]);
    expect(host.ownTree).toEqual({ detached: false, windowsHide: true });
  });

  it("leaves a number alone once its program was ended, since it may be another's by then; asks again where it wasn't", () => {
    const { host, ran, later } = machine();
    host.endTree(4321, "SIGTERM");
    later(3_000);
    host.endTree(4321, "SIGKILL");
    expect(ran).toHaveLength(1);
    later(60_000);
    host.endTree(4321, "SIGTERM");
    expect(ran).toHaveLength(2);
    const failing = machine(() => ({ status: 128, stdout: "" }));
    failing.host.endTree(9, "SIGTERM");
    failing.host.endTree(9, "SIGKILL");
    expect(failing.ran).toHaveLength(2);
  });

  it("never names no program, or one of the system's", () => {
    const { host, ran } = machine();
    for (const pid of [undefined, 0, 4]) host.endTree(pid, "SIGKILL");
    expect(ran).toEqual([]);
  });
});

describe("whether a file is only its owner's", () => {
  const file = (entries: string, rest = "") => `O:${ME}G:S-1-5-21-111-222-333-513D:${entries}${rest}`;

  it.each([
    ["a file in the person's own folder", file(`(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${ME})`), []],
    ["cut off from its folder's list", file(`PAI(A;;FA;;;${ME})`), []],
    ["Everyone", file(`AI(A;;FR;;;WD)(A;ID;FA;;;${ME})`), ["Everyone"]],
    ["the computer's other people", file(`AI(A;ID;0x1200a9;;;BU)(A;ID;0x1301bf;;;AU)(A;ID;FA;;;SY)`), ["Users", "Authenticated Users"]],
    ["another person", file(`(A;;FR;;;S-1-5-21-111-222-333-1002)(A;;FA;;;${ME})`), ["another account"]],
    ["only for files made later", file(`(A;OICIIO;FA;;;WD)(A;;FA;;;${ME})`), []],
    ["Everyone, passed down", file(`(A;OICIID;FR;;;WD)(A;;FA;;;${ME})`), ["Everyone"]],
    ["one that denies opens nothing", file(`(D;;FA;;;WD)(A;;FA;;;${ME})`), []],
    ["a condition inside the entry", file(`(XA;;FR;;;WD;(@User.Title == "x"))(A;;FA;;;${ME})`), ["Everyone"]],
    ["with an audit list behind", file(`(A;;FA;;;${ME})`, "S:AI(AU;SA;FA;;;WD)"), []],
    ["no list at all", `O:${ME}G:SY`, ["Everyone"]],
    ["a list that is open", `O:${ME}G:SYD:NO_ACCESS_CONTROL`, ["Everyone"]],
    ["one it can't read", file(`(A;;FA;;;${ME})(A;;FR;;;WD`), ["another account"]],
  ])("%s", (_name, sddl, others) => expect(othersIn(sddl, ME)).toEqual(others));

  it("asks Windows once, the path in a variable and never in the command, and says how to close it", () => {
    const { host, ran } = machine(() => ({ status: 0, stdout: `${ME}\r\n${file("(A;;FR;;;WD)")}\r\n` }));
    expect(host.openToOthers("C:\\Users\\ada\\it's; mine\\.env")).toEqual({
      how: "readable by Everyone",
      fix: 'icacls "C:\\Users\\ada\\it\'s; mine\\.env" /inheritance:r /grant:r "%USERNAME%:F" (in a Command Prompt)',
    });
    expect(ran).toHaveLength(1);
    expect(ran[0]!.file).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(ran[0]!.args.join(" ")).not.toContain("mine");
    expect(ran[0]!.env).toEqual({ ONEBROWSER_LOOK_AT: "C:\\Users\\ada\\it's; mine\\.env" });
  });

  it("takes no answer for an answer nowhere", () => {
    for (const [status, stdout] of [[1, ""], [null, ""], [0, ""], [0, `${ME}\r\n`], [0, "ada\r\nD:(A;;FA;;;SY)"]] as const) {
      expect(() => machine(() => ({ status, stdout })).host.openToOthers("x")).toThrow("Windows didn't say who can read x");
    }
  });
});

describe("finding a program", () => {
  it("takes an .exe from the PATH, however that is spelled, and then from where the makers put it; never a .cmd", () => {
    const tools = "D:\\My Tools\\claude.exe";
    const own = "C:\\Users\\ada\\.local\\bin\\claude.exe";
    const home = { home: "C:\\Users\\ada" };
    expect(machine(undefined, [tools, own]).host.findProgram("claude", home)).toBe(tools);
    expect(machine(undefined, [own, "C:\\npm\\claude.cmd"]).host.findProgram("claude", home)).toBe(own);
    expect(machine(undefined, ["C:\\npm\\codex.cmd", "relative\\codex.exe"]).host.findProgram("codex", home)).toBeNull();
    expect(machine(undefined, ["C:\\Users\\ada\\AppData\\Local\\agy\\bin\\agy.exe"]).host.findProgram("agy", home)).toBe("C:\\Users\\ada\\AppData\\Local\\agy\\bin\\agy.exe");
    expect(machine(undefined, ["C:\\npm\\..\\x.exe"]).host.findProgram("..\\x", home)).toBeNull();
  });

  it("takes npm's program itself, not its .cmd: from npm's folder on the PATH, or where npm usually is", () => {
    const home = { home: "C:\\Users\\ada" };
    const usual = "C:\\Users\\ada\\AppData\\Roaming\\npm";
    const claude = (folder: string) => `${folder}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
    const opencode = `${usual}\\node_modules\\opencode-ai\\bin\\opencode.exe`;
    const own = "C:\\Users\\ada\\.local\\bin\\claude.exe";
    expect(machine(undefined, ["C:\\npm\\claude.cmd", claude("C:\\npm"), own]).host.findProgram("claude", home)).toBe(claude("C:\\npm"));
    expect(machine(undefined, [`${usual}\\claude.cmd`, claude(usual), opencode]).host.findProgram("claude", home)).toBe(claude(usual));
    expect(machine(undefined, [opencode]).host.findProgram("opencode", home)).toBe(opencode);
    // The maker's own comes before npm's usual folder when neither is on the PATH.
    expect(machine(undefined, [claude(usual), own]).host.findProgram("claude", home)).toBe(own);
    // A Claude Code from before npm's package held a program, as seen on a real Windows: a script, and nothing to start.
    expect(machine(undefined, [`${usual}\\claude.cmd`, `${usual}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`]).host.findProgram("claude", home)).toBeNull();
    // npm's package before its install step ran: a text under the program's name. Never taken, and it hides no good one.
    expect(machine(undefined, [], [claude("C:\\npm"), claude(usual), opencode]).host.findProgram("claude", home)).toBeNull();
    expect(machine(undefined, [], [opencode]).host.findProgram("opencode", home)).toBeNull();
    expect(machine(undefined, [own], [claude("C:\\npm")]).host.findProgram("claude", home)).toBe(own);
    // A name that every object has is no program.
    expect(machine(undefined, []).host.findProgram("constructor", home)).toBeNull();
  });
});

describe("what begins as a Windows program", () => {
  it("is told by its first two letters; a text, an empty file, a folder or nothing isn't one", () => {
    const file = (name: string, text: string) => (writeFileSync(join(root, name), text), join(root, name));
    expect(realTools.isProgram(file("a.exe", "MZ\u0000rest"))).toBe(true);
    expect(realTools.isProgram(file("b.exe", "echo the install step didn't run"))).toBe(false);
    expect(realTools.isProgram(file("c.exe", "M"))).toBe(false);
    expect(realTools.isProgram(file("d.exe", ""))).toBe(false);
    expect(realTools.isProgram(root)).toBe(false);
    expect(realTools.isProgram(join(root, "none.exe"))).toBe(false);
  });
});

describe("what a program is given, and where things are kept", () => {
  it("passes on what Windows programs need, in the spelling it has, and still no key", () => {
    const { env, dropped } = buildChildEnv({ Path: "C:\\x", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\ada", LocalAppData: "L", ANTHROPIC_API_KEY: "k", codex_home: "C:\\c", NODE_OPTIONS: "--x" }, ["CODEX_HOME"], "win32");
    expect(env).toEqual({ Path: "C:\\x", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\ada", LocalAppData: "L", codex_home: "C:\\c", LANG: "en_US.UTF-8", TERM: "dumb" });
    expect(dropped).toBe(2);
  });

  it("keeps everything under the person's local folder", () => {
    const own = "C:\\Users\\ada\\AppData\\Local\\onebrowser";
    const dirs = { data: own, cache: `${own}\\Cache`, log: `${own}\\Logs` };
    expect(defaultDirs("win32", { LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" }, "C:\\Users\\ada")).toEqual(dirs);
    expect(defaultDirs("win32", {}, "C:\\Users\\ada")).toEqual(dirs);
  });

  it("reads the memory from what is free", () => {
    expect([windowsPressure(8, 16), windowsPressure(2, 16), windowsPressure(1, 16), windowsPressure(0, 0)]).toEqual([1, 2, 4, 3]);
  });
});

describe("starting at login", () => {
  const NODE = "C:\\Program Files\\nodejs\\node.exe";
  const SCRIPT = "C:\\Users\\ada\\it's here\\scripts\\windows-start.mjs";

  it("is one value for this person, short enough for Windows, with each path held together", () => {
    expect(startCommand(NODE, SCRIPT)).toBe(`Start-Process -WindowStyle Hidden '${NODE}' '"C:\\Users\\ada\\it''s here\\scripts\\windows-start.mjs"'`);
    const value = runValue(NODE, SCRIPT);
    expect(value).toBe(`powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden '${NODE}' '\\"C:\\Users\\ada\\it''s here\\scripts\\windows-start.mjs\\"'"`);
    expect(value.length).toBeLessThanOrEqual(RUN_MAX);
    expect(() => runValue(NODE, `C:\\${"long\\".repeat(30)}windows-start.mjs`)).toThrow(/too long for Windows' start list .* Move onebrowser to a shorter path/);
  });

  it("is written, read back and removed through PowerShell, the value in a variable", () => {
    const held = machine(({ args, env }) => ({ status: 0, stdout: args.at(-1)!.includes("New-ItemProperty") ? `${env!["ONEBROWSER_RUN"]}\r\n` : "\r\n" }));
    addToLogin(held.tools, "the value");
    removeFromLogin(held.tools);
    expect(held.ran.map((r) => r.args.at(-1))).toEqual([expect.stringMatching(/New-ItemProperty -Path 'HKCU:.*CurrentVersion\\Run' -Name 'onebrowser' -Value \$env:ONEBROWSER_RUN/), expect.stringMatching(/Remove-ItemProperty/)]);
    expect(() => addToLogin(machine(() => ({ status: 0, stdout: "something else" })).tools, "the value")).toThrow("didn't take the entry");
    expect(() => removeFromLogin(machine(() => ({ status: 0, stdout: "still there" })).tools)).toThrow("couldn't be removed");
  });

  it("the keeper is there once, stops when it's asked in the right word, and not otherwise", async () => {
    const pipe = pipeName(root, "linux");
    expect(pipeName("C:\\Users\\Ada", "win32")).toMatch(/^\\\\\.\\pipe\\onebrowser-[0-9a-f]{16}$/);
    expect(pipeName("C:\\Users\\Ada", "win32")).toBe(pipeName("c:\\users\\ada", "win32"));
    expect(await askToStop(pipe)).toBe(false);
    let stops = 0;
    const server = await listen(pipe, () => stops++);
    expect(await listen(pipe, () => undefined)).toBeNull();
    expect(await askToStop(pipe)).toBe(true);
    expect(stops).toBe(1);
    await new Promise((done) => server!.close(done));
  });

  it("the keeper starts the daemon again when it ends, writes what it says to the log, and ends it with itself", async () => {
    const daemon = join(root, "daemon.mjs");
    writeFileSync(daemon, `import { appendFileSync } from "node:fs"; console.log("said"); appendFileSync(${JSON.stringify(join(root, "pids"))}, process.pid + "\\n"); setTimeout(() => {}, 60_000); process.on("SIGUSR2", () => process.exit(1));`);
    const env = scriptEnv({ ONEBROWSER_DATA_DIR: join(root, "data"), ONEBROWSER_LOG_DIR: join(root, "logs"), ONEBROWSER_CACHE_DIR: join(root, "cache") });
    const keeper = spawn(process.execPath, [fileURLToPath(new URL("../scripts/windows-start.mjs", import.meta.url)), daemon, "20"], { env, stdio: "ignore" });
    const over = new Promise((done) => keeper.once("exit", done));
    const pids = () => (existsSync(join(root, "pids")) ? readFileSync(join(root, "pids"), "utf8").trim().split("\n").map(Number) : []);
    await vi.waitFor(() => expect(pids()).toHaveLength(1), 10_000);
    await vi.waitFor(() => { process.kill(pids()[0]!, "SIGUSR2"); expect(pids()).toHaveLength(2); }, { timeout: 10_000, interval: 200 }).catch(() => expect(pids()).toHaveLength(2));
    expect(readFileSync(join(root, "logs", "daemon.log"), "utf8")).toBe("said\nsaid\n");
    expect(await askToStop(pipeName(join(root, "data")))).toBe(true);
    expect(await over).toBe(0);
    await vi.waitFor(() => expect(() => process.kill(pids()[1]!, 0)).toThrow(/ESRCH/), 5_000);
  }, 30_000);
});

it("the installer says Windows isn't supported yet and why, and stops before it changes anything", () => {
  const asWindows = join(root, "as-windows.mjs");
  writeFileSync(asWindows, 'Object.defineProperty(process, "platform", { value: "win32" });\n');
  const script = fileURLToPath(new URL("../scripts/install-windows.mjs", import.meta.url));
  const run = spawnSync(process.execPath, ["--import", pathToFileURL(asWindows).href, script], { env: scriptEnv({ HOME: join(root, "home") }), cwd: root, encoding: "utf8" });
  expect([run.status, run.stdout]).toEqual([1, ""]);
  expect(run.stderr).toBe("install-windows: Windows isn't supported yet, because onebrowser can't tell there whether somebody else has an account on this computer and could get at it, so nothing was changed.\n");
  expect(readdirSync(root)).toEqual(["as-windows.mjs"]);
});

it("what Windows doesn't have yet says so in a sentence, and nothing of it is tried", async () => {
  expect(notYetWords("win32")).toBe(`${Object.values(NOT_ON_WINDOWS).join(" ")} Questions are answered without them.`);
  expect([notYetWords("linux"), notYetWords("darwin")]).toEqual([null, null]);
  expect(() => findChrome("C:\\chrome.exe", { platform: "win32", executable: () => true })).toThrow(NOT_ON_WINDOWS.chrome);
  await expect(defaultKeyStore("win32").get("a")).rejects.toThrow(NOT_ON_WINDOWS.keys);
  expect(hostFor("win32").startAtLogin).toBe("scripts/install-windows.mjs");
});
