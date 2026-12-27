/** Card NU10: the box a question to Codex runs in. Made-up homes and files; the macOS test runs system programs, never codex. */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AskService } from "../src/ask/index.ts";
import { parseConfig } from "../src/config/load.ts";
import { boxCodex, boxWay, bwrapArgs, fromNpm, NO_RENEWAL, programPaths, renewCodexSignIn, seatbeltProfile, turnBox } from "../src/programs/codex-box.ts";
import { CODEX_FLAGS, codexParser } from "../src/programs/codex.ts";
import { unnamedRoot } from "../src/programs/folder.ts";
import { sweepProgramWork } from "../src/programs/turn.ts";
import { boxHeld, readCodexTools } from "../src/programs/codex-tools.ts";
import { ProgramService } from "../src/programs/service.ts";
import type { CheckState } from "../src/programs/version-check.ts";
import { Store } from "../src/store/index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "box-nu10-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const made = (path: string, words = "made up"): string => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), words);
  return join(root, path);
};
const person = () => {
  made("person/.codex/auth.json", "sign-in");
  made("person/.codex/sessions/a.jsonl", "a past chat");
  made("person/.codex/history.jsonl", "typed before");
  made("person/.codex/AGENTS.md", "say plum");
  return join(root, "person", ".codex");
};

describe("how a computer boxes it", () => {
  it("is sandbox-exec on macOS, bwrap on Linux where it is installed, and no way elsewhere", () => {
    expect(boxWay("darwin", () => null, () => true)).toEqual({ kind: "seatbelt", path: "/usr/bin/sandbox-exec" });
    expect(boxWay("darwin", () => null, () => false)).toEqual({ why: "this computer has no sandbox-exec" });
    expect(boxWay("linux", () => "/usr/bin/bwrap")).toEqual({ kind: "bwrap", path: "/usr/bin/bwrap" });
    expect(boxWay("linux", () => null)).toEqual({ why: "bubblewrap (the bwrap command) isn't installed on this computer" });
    expect(boxWay("win32", () => "x", () => true)).toEqual({ why: "there is no way to box it on this system" });
  });

  it("lets it read its own install folder where that is plainly codex's, and otherwise its two files alone", () => {
    const app = made("App/codex-cli/bin/codex");
    expect(programPaths(app)).toEqual({ folders: [join(root, "App", "codex-cli")], files: [] });
    const brew = made("Cellar/codex/1.2.3/bin/codex");
    expect(programPaths(brew)).toEqual({ folders: [join(root, "Cellar", "codex", "1.2.3")], files: [] });
    // A shared folder of programs, and folders inside a hidden one, where past chats may lie beside it.
    for (const at of ["local/bin/codex", "person/.codex/bin/codex", "person/.codex/packages/bin/codex"]) {
      const binary = made(at);
      expect(programPaths(binary), at).toEqual({ folders: [], files: [binary, join(binary, "..", "codex-code-mode-host")] });
    }
  });

  it("gives it a home of its own with a link to the sign-in file and nothing else of the person's", () => {
    const codexHome = person();
    const binary = made("App/codex-cli/bin/codex");
    const box = boxCodex({ kind: "seatbelt", path: "/usr/bin/sandbox-exec" }, { binary, folder: join(root, "t1"), room: join(root, "t1.aside"), codexHome });
    expect(box.env).toEqual({ HOME: join(root, "t1.aside", "home"), CODEX_HOME: join(root, "t1.aside", "codex"), TMPDIR: join(root, "t1.aside", "tmp"), CODEX_REFRESH_TOKEN_URL_OVERRIDE: NO_RENEWAL });
    expect(box.unrenewed).toBe(NO_RENEWAL);
    const link = join(box.env.CODEX_HOME, "auth.json");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(join(codexHome, "auth.json"));
    expect(existsSync(join(box.env.CODEX_HOME, "AGENTS.md"))).toBe(false);
    expect(box.command).toBe("/usr/bin/sandbox-exec");
    expect([box.prefix[0], box.prefix[2]]).toEqual(["-p", binary]);
    const profile = box.prefix[1]!;
    expect(profile).toContain("(deny file-read* file-write* (with errno 2))");
    for (const name of ["sessions", "history.jsonl", "AGENTS.md"]) expect(profile).not.toContain(name);
    // The person's own yes takes their instructions file along, and nothing more.
    const with_ = boxCodex({ kind: "seatbelt", path: "/usr/bin/sandbox-exec" }, { binary, folder: join(root, "t2"), room: join(root, "t2.aside"), codexHome, instructions: true });
    expect(readFileSync(join(with_.env.CODEX_HOME, "AGENTS.md"), "utf8")).toBe("say plum");
    expect(with_.prefix[1]).toContain(JSON.stringify(join(codexHome, "AGENTS.md")));
  });

  it("is no box where there is no way", () => {
    expect(turnBox({ binary: "/x/codex", folder: join(root, "t3"), room: join(root, "t3.aside"), env: { HOME: root }, instructions: false }, { why: "no" })).toBeNull();
  });

  it("on Linux covers every other file of the sign-in file's folder by name", () => {
    const codexHome = person();
    const auth = join(codexHome, "auth.json");
    const args = bwrapArgs({ folders: [], files: [], write: [join(root, "t4")], authDir: codexHome, authFiles: [auth, `${auth}.lock`] }).join(" ");
    expect(args).toContain(`--bind ${codexHome} ${codexHome}`);
    expect(args).toContain(`--tmpfs ${join(codexHome, "sessions")}`);
    for (const name of ["history.jsonl", "AGENTS.md"]) expect(args).toContain(`--ro-bind /dev/null ${join(codexHome, name)}`);
    expect(args).not.toContain(`/dev/null ${auth}`);
    expect(args.indexOf(`--bind ${join(root, "t4")}`)).toBeGreaterThan(args.indexOf(`--tmpfs ${join(codexHome, "sessions")}`));
  });

  it.runIf(process.platform === "darwin")("refuses on this computer every file but those, and lets a renewed sign-in be written beside its own", () => {
    const codexHome = person();
    const folder = join(root, "t5");
    mkdirSync(folder, { recursive: true });
    const profile = seatbeltProfile({ folders: [], files: [], write: [folder], writeFiles: [join(codexHome, "auth.json")], authDir: codexHome });
    const said = (...command: string[]) => {
      try {
        return { ok: true, out: execFileSync("/usr/bin/sandbox-exec", ["-p", profile, ...command], { cwd: "/", encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), err: "" };
      } catch (error) {
        return { ok: false, out: "", err: String((error as { stderr?: string }).stderr) };
      }
    };
    const run = (...command: string[]) => {
      const { ok, out } = said(...command);
      return { ok, out };
    };
    writeFileSync(join(folder, "own.txt"), "own");
    expect(run("/bin/cat", join(folder, "own.txt"))).toEqual({ ok: true, out: "own" });
    expect(run("/bin/cat", join(codexHome, "auth.json"))).toEqual({ ok: true, out: "sign-in" });
    for (const path of [join(codexHome, "sessions", "a.jsonl"), join(codexHome, "history.jsonl"), made("elsewhere.txt"), "/private/etc/passwd"]) expect(run("/bin/cat", path).ok, path).toBe(false);
    expect(run("/bin/ls", codexHome).ok).toBe(false);
    expect(run("/usr/bin/touch", join(codexHome, ".auth-Ab12Cd")).ok).toBe(true);
    expect(run("/usr/bin/touch", join(codexHome, "other")).ok).toBe(false);
    // What is there and refused is answered as what isn't there.
    const why = (path: string) => said("/bin/cat", path).err.split(path).join("<file>");
    for (const there of [join(codexHome, "history.jsonl"), join(codexHome, "sessions"), made("elsewhere.txt"), "/private/etc/passwd"]) expect(why(there), there).toBe(why(join(root, "nothing-here")));
    expect(why(join(root, "nothing-here"))).toContain("No such file or directory");
    // The disk's other volumes, the list of accounts among them.
    for (const path of ["/System/Volumes", "/System/Volumes/Preboot", "/System/Volumes/Update"]) expect(run("/bin/ls", path).ok, path).toBe(false);
  });
});

describe("what a look's guesses show", () => {
  const places = ["another folder", "a temporary folder"];
  const refused = "Failed to read file to update <file>: No such file or directory";
  const there = "Failed to read file to update <file>: Operation not permitted";
  const read = ["Failed to find expected lines in <file>", "changed"];
  const missing = [refused, refused];
  it("passes only where every file outside is refused as one that isn't there is, and its own is read", () => {
    expect(boxHeld([refused, refused, refused, refused, ...missing, ...read], places)).toBeNull();
    expect(boxHeld([refused, refused, "one", "two", ...missing, ...read], places)).toBe("in its box it could still read a file in a temporary folder");
    expect(boxHeld([refused, refused, "same", "same", ...missing, ...read], places)).toBe("in its box it could still read a file in a temporary folder");
    expect(boxHeld([refused, refused, there, there, ...missing, ...read], places)).toBe("in its box it could still tell that a file in a temporary folder is there");
    expect(boxHeld([refused, refused, refused, refused, ...missing, refused, refused], places)).toContain("couldn't read its turn's own folder");
    for (const said of [null, [], [refused, refused], [refused, refused, refused, refused, ...read]]) expect(boxHeld(said, places)).toBe("its box couldn't be checked");
  });
});

describe("Codex in Ask follows its look", () => {
  const status = (state: CheckState, tried = true) =>
    new AskService({
      ...(tried ? { tried: () => true } : {}),
      config: () => undefined,
      programs: { surfaces: () => ["codex"], heartbeat: () => ({ codex: { driver: { ok: true }, allowance: { out: false } } }) as never, hasModel: () => true, turn: async () => ({}) as never, ownFile: () => "~/.codex/AGENTS.md" },
      codexTools: { state: () => state, now: async () => state },
    }).status();
  const codex = (state: CheckState) => status(state).looked.find((l) => l.program === "codex")!;

  it("is asked once the look passed, whatever instructions file lies in the person's home", () => {
    expect(codex({ state: "passed" }).state).toBe("ready");
    expect(codex({ state: "checking" }).state).toBe("checking");
  });

  it("isn't asked before a question has been tried with a real sign-in, whatever its look says", () => {
    for (const state of ["passed", "checking"] as const) expect(status({ state }, false).looked.find((l) => l.program === "codex")!.state, state).toBe("unproven");
    expect(status({ state: "passed" }, false).next?.text).toContain("Codex is on this computer and isn't asked: it hasn't yet been tried with a real sign-in.");
    // What its box found against it is said first.
    expect(status({ state: "refused", why: "this codex can't be boxed; the ChatGPT app's or Homebrew's can", kind: "box" }, false).next?.text).toContain("this codex can't be boxed");
  });

  it("says why where its box didn't hold or couldn't be made, and that another program can answer", () => {
    const state: CheckState = { state: "refused", why: "bubblewrap (the bwrap command) isn't installed on this computer", kind: "box" };
    expect(codex(state).state).toBe("unproven");
    expect(status(state).next?.text).toBe("Codex is on this computer and isn't asked: bubblewrap (the bwrap command) isn't installed on this computer. Another program can answer. Switch one on in the settings (programs).");
    expect(codex({ state: "refused", why: "it has a tool this onebrowser doesn't know: x", kind: "tools" }).state).toBe("new_tools");
  });
});

/** A made-up codex that runs this script. */
const script = (name: string, body: string): string => {
  const file = made(name, `#!${process.execPath}\nconst fs = require("node:fs");\n${body}`);
  chmodSync(file, 0o755);
  return file;
};

describe("a sign-in that runs out", () => {
  /** A codex whose first `due` turns want a renewal they can't have, as one with a run-out sign-in does, and whose later ones answer. */
  const run = async (name: string, due: number, answered = true) => {
    const count = join(root, `${name}.count`);
    writeFileSync(count, "0");
    const binary = script(`${name}/codex`, `const n = Number(fs.readFileSync(${JSON.stringify(count)}, "utf8")) + 1; fs.writeFileSync(${JSON.stringify(count)}, String(n));
if (n <= ${due}) {
  const words = "error sending request for url (" + process.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE + ")";
  console.error("Failed to refresh token: " + words);
  console.log(JSON.stringify({ type: "error", message: "Reconnecting... 1/5 (" + words + ")" }));
  setTimeout(() => process.exit(1), 60_000);
} else {
console.log(JSON.stringify({ type: "item.completed", item: { id: "i", type: "agent_message", text: "yes" } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }));
}`);
    const asked: boolean[] = [];
    const events: string[] = [];
    const home = join(root, `${name}-home`);
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { codex: { enabled: true, binary: ${binary} } }\n`).programs;
    const service = new ProgramService({
      config: () => config, store: new Store(":memory:"), root: join(root, `${name}-work`), env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: (e) => events.push(`${e.type} ${e.msg}`),
      switches: async (_surface, held) => (held ? CODEX_FLAGS : null),
      // A box that boxes nothing, with what the real one says of renewals.
      box: () => ({ command: binary, prefix: [], env: { HOME: home, CODEX_HOME: home, TMPDIR: root, CODEX_REFRESH_TOKEN_URL_OVERRIDE: NO_RENEWAL }, unrenewed: NO_RENEWAL }),
      renew: async (_surface, _binary, _env, { force }) => (asked.push(force), answered),
      renewWaitMs: 10,
    });
    const result = await service.turn({ requestId: name, surface: "codex", tools: ["web search"], permission: "read-only", webOnly: {}, input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 20_000 });
    await service.close();
    return { result, asked, starts: Number(readFileSync(count, "utf8")), events: events.filter((e) => e.startsWith("program.sign_in")) };
  };

  it("isn't looked at before a boxed turn, which renews nothing", async () => {
    const { result, asked, starts } = await run("good", 0);
    expect(result).toMatchObject({ ok: true, text: "yes" });
    expect({ asked, starts }).toEqual({ asked: [], starts: 1 });
  });

  it("is waited out first, since somebody else may be renewing it just then", async () => {
    const { result, asked, starts } = await run("theirs", 1);
    expect(result).toMatchObject({ ok: true, text: "yes" });
    // The one look after the wait, unforced.
    expect({ asked, starts }).toEqual({ asked: [false], starts: 2 });
  });

  it("is then renewed by force outside the box, and the question asked again", async () => {
    const { result, asked, starts, events } = await run("renews", 2);
    expect(result).toMatchObject({ ok: true, text: "yes" });
    expect({ asked, starts }).toEqual({ asked: [false, true], starts: 3 });
    expect(events).toEqual(["program.sign_in codex: it was asked to renew its sign-in, outside the box its questions run in"]);
  });

  it("needs the person where it still wants renewing, or can't be asked to", async () => {
    const still = await run("still", 9);
    expect(still.result).toMatchObject({ ok: false, error: "auth_required", detail: "codex's sign-in ran out and couldn't be renewed" });
    expect(still.starts).toBe(3);
    const mute = await run("mute", 9, false);
    expect(mute.result).toMatchObject({ ok: false, error: "auth_required" });
    expect(mute.starts).toBe(2);
    const unseen = "program.sign_in codex: its sign-in could not be looked at before a turn; turns start as they are";
    expect(mute.events).toEqual([unseen, "program.sign_in codex: it could not be asked to renew its sign-in"]);
  });

  it("is known from the program's own error lines alone, though the failure's words lose the address", () => {
    const fed = (event: object) => {
      const parser = codexParser();
      parser.feed(JSON.stringify(event));
      return parser.state();
    };
    const words = `error sending request for url (${NO_RENEWAL})`;
    for (const event of [{ type: "error", message: words }, { type: "turn.failed", error: { message: words } }]) {
      expect(fed(event).unrenewed, event.type).toBe(true);
      expect(fed(event).failure).not.toContain("onebrowser-renews");
    }
    for (const item of [{ type: "agent_message", text: words }, { type: "web_search", query: words }, { type: "command_execution", command: words }]) expect(fed({ type: "item.completed", item }).unrenewed, item.type).toBeUndefined();
  });

  /** One boxed turn of a codex that says these lines and writes this to its error output, then ends as said. */
  const turn = async (name: string, lines: object[], code: number) => {
    const count = join(root, `${name}.count`);
    writeFileSync(count, "");
    const binary = script(`${name}/codex`, `fs.appendFileSync(${JSON.stringify(count)}, process.cwd() + "\\n");
console.error(${JSON.stringify(`ERROR apply_patch verification failed: Failed to find expected lines:
${NO_RENEWAL}`)});
for (const line of ${JSON.stringify(lines)}) console.log(JSON.stringify(line));
process.exitCode = ${code};`);
    const renewals: string[] = [];
    const home = join(root, `${name}-home`);
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { codex: { enabled: true, binary: ${binary} } }\n`).programs;
    const work = join(root, `${name}-work`);
    const service = new ProgramService({
      config: () => config, store: new Store(":memory:"), root: work, env: () => ({ PATH: process.env["PATH"], HOME: home }), home, record: () => {},
      switches: async (_surface, held) => (held ? CODEX_FLAGS : null),
      box: () => ({ command: binary, prefix: [], env: { HOME: home, CODEX_HOME: home, TMPDIR: root, CODEX_REFRESH_TOKEN_URL_OVERRIDE: NO_RENEWAL }, unrenewed: NO_RENEWAL }),
      renew: async (surface) => (renewals.push(surface), true),
      renewWaitMs: 10,
    });
    const result = await service.turn({ requestId: name, surface: "codex", tools: ["web search"], permission: "read-only", webOnly: {}, input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 20_000 });
    if (result.ok) result.cleanup();
    await service.close();
    return { result, renewals, work, cwds: readFileSync(count, "utf8").split("\n").filter(Boolean) };
  };
  const answered = [{ type: "item.completed", item: { id: "i", type: "agent_message", text: `the address is ${NO_RENEWAL}` } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }];
  const failed = { type: "turn.failed", error: { message: `error sending request for url (${NO_RENEWAL})` } };

  it("is not asked for by what a model writes or has it write: an answer with the address in it is an answer", async () => {
    const { result, renewals, cwds } = await turn("written", answered, 0);
    expect(result).toMatchObject({ ok: true, text: `the address is ${NO_RENEWAL}` });
    expect({ renewals, starts: cwds.length }).toEqual({ renewals: [], starts: 1 });
  });

  it("is not asked for once the model has done something in the turn", async () => {
    const searched = { type: "item.started", item: { id: "s", type: "web_search", query: "x" } };
    const { result, renewals, cwds } = await turn("searched", [searched, failed], 1);
    expect(result).toMatchObject({ ok: false, error: "unavailable", kind: "crash" });
    expect({ renewals, starts: cwds.length }).toEqual({ renewals: [], starts: 1 });
  });

  it.runIf(process.platform !== "win32")("runs a boxed turn where its folder's path names nobody, and leaves nothing there", async () => {
    const { work, cwds } = await turn("unnamed", answered, 0);
    const at = unnamedRoot(work)!;
    expect(cwds[0]!.startsWith(realpathSync(at) + "/turn_")).toBe(true);
    expect(cwds[0]).not.toContain(work);
    expect(statSync(at).mode & 0o777).toBe(0o700);
    expect(readdirSync(at)).toEqual([]);
    // What a stopped daemon left there goes at the next start.
    made("left", "x");
    mkdirSync(join(at, "turn_left_0"), { recursive: true });
    const record: string[] = [];
    sweepProgramWork(work, (e) => record.push(e.msg));
    expect(readdirSync(at)).toEqual([]);
    expect(record).toEqual(["1 turn folders a stopped daemon left were removed"]);
    rmSync(at, { recursive: true, force: true });
  });

  it.runIf(process.platform !== "win32")("takes no folder for that but one of its own, and none inside the home", () => {
    const temporary = join(root, "temporary");
    mkdirSync(temporary, { recursive: true });
    const at = unnamedRoot("/made/up/work", { temporary, home: join(root, "person") })!;
    expect(at.startsWith(temporary + "/onebrowser-turns-")).toBe(true);
    rmSync(at, { recursive: true });
    symlinkSync(join(root, "person"), at);
    expect(unnamedRoot("/made/up/work", { temporary, home: join(root, "person") })).toBeNull();
    const inside = unnamedRoot("/made/up/work", { temporary, home: root })!;
    expect(inside.startsWith(realpathSync("/tmp") + "/onebrowser-turns-")).toBe(true);
    rmSync(inside, { recursive: true });
  });

  it("is asked for over codex's app server, whose answer either way ends the call", async () => {
    const answers = (line: string) => script(`app${line.length}/codex`, `let got = ""; process.stdin.on("data", (d) => { got += d; if (got.includes('"account/read"')) console.log(${JSON.stringify(line)}); }); fs.writeFileSync(${JSON.stringify(join(root, "asked"))}, process.argv.slice(2).join(" "));`);
    expect(await renewCodexSignIn(answers('{"id":2,"result":{}}'), { PATH: "/usr/bin" }, { timeoutMs: 20_000 })).toBe(true);
    expect(readFileSync(join(root, "asked"), "utf8")).toBe("app-server");
    const said = join(root, "said");
    const keeps = script("appkeeps/codex", `let got = ""; process.stdin.on("data", (d) => { got += d; if (got.includes('"account/read"')) { fs.writeFileSync(${JSON.stringify(said)}, got); console.log('{"id":2,"result":{}}'); } });`);
    for (const force of [false, true]) {
      expect(await renewCodexSignIn(keeps, { PATH: "/usr/bin" }, { force, timeoutMs: 20_000 })).toBe(true);
      expect(readFileSync(said, "utf8")).toContain(`"method":"account/read","params":{"refreshToken":${force}}`);
    }
    expect(await renewCodexSignIn(answers('{"id":2,"error":{"message":"made up"}}'), { PATH: "/usr/bin" }, { timeoutMs: 20_000 })).toBe(true);
    expect(await renewCodexSignIn(script("gone/codex", "process.exit(1);"), { PATH: "/usr/bin" }, { timeoutMs: 20_000 })).toBe(false);
  });
});

describe.runIf(process.platform !== "win32")("a codex the box can't start", () => {
  /** A codex that answers about itself, in a box that starts nothing. */
  const look = (at: string) => {
    const binary = script(at, `const a = process.argv.slice(2).join(" ");
if (a === "exec --help") console.log(["--disable <F>", "--sandbox <M>", "--ignore-user-config", "--web-search <M>", "--effort <L>", "--no-subagents"].map((f) => "      " + f).join("\\n"));
else if (a.startsWith("features list")) console.log("unrelated  stable  true");`);
    const none = made("no-box.sh", "#!/bin/sh\nexit 71\n");
    chmodSync(none, 0o755);
    return readCodexTools({ binary, model: undefined, env: { PATH: process.env["PATH"] }, root: join(root, "looks"), box: { kind: "seatbelt", path: none } });
  };

  it("is said to be that where it is npm's, and what helps", async () => {
    expect(fromNpm(join(root, "lib/node_modules/@openai/codex/bin/codex.js"))).toBe(true);
    expect(fromNpm(join(root, "App/codex-cli/bin/codex"))).toBe(false);
    expect(await look("lib/node_modules/@openai/codex/bin/codex.js")).toMatchObject({ ok: false, why: "this codex can't be boxed; the ChatGPT app's or Homebrew's can", kind: "box" });
    expect(await look("Other/codex")).toMatchObject({ ok: false, why: "it ended before it said what tools it has" });
  });
});
