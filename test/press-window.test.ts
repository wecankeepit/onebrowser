/**
 * The window a press waits for (src/api/press-window.ts). What this file starts: small shell scripts of its own, in a temporary folder, in place of `zenity`;
 * no window opens and no real osascript, zenity or kdialog runs.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { pressWindow, systemsOwn, type PressWindowDeps, type Ran } from "../src/api/press-window.ts";

const dir = mkdtempSync(join(tmpdir(), "ob-press-window-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const QUESTION = { what: "sending keys", text: 'Send "3" keys to $(linux) <b>4b1c</b>?', yes: "Send" };
const signal = () => new AbortController().signal;

const made = (answer: Ran, over: PressWindowDeps = {}) => {
  const ran: { file: string; args: string[] }[] = [];
  const shown = pressWindow({ uid: 501, run: async (file, args) => (ran.push({ file, args }), answer), ...over });
  return { ran, shown };
};

describe("on a Mac", () => {
  const mac = (answer: Ran, at = 501) => made(answer, { platform: "darwin", atScreen: () => at });

  it("asks with the system's dialog, on Cancel at first and for a minute, with the words as arguments and no part of the script", async () => {
    const { ran, shown } = mac({ code: 0, stdout: "button returned:Send, gave up:false\n" });
    expect(await shown.ask(QUESTION, signal())).toBe(true);
    expect(ran).toHaveLength(1);
    expect(ran[0]!.file).toBe("/usr/bin/osascript");
    expect(ran[0]!.args.slice(-2)).toEqual([QUESTION.text, "Send"]);
    const script = ran[0]!.args.slice(0, -2).join("\n");
    // In front first, or it opens behind the browser.
    expect(script).toMatch(/^-e\non run argv\n-e\ntell current application to activate\n-e\ndisplay dialog /);
    expect(script).toContain('default button "Cancel" cancel button "Cancel" giving up after 60');
    expect(script).not.toContain("linux");
  });

  it.each<[string, Ran]>([
    ["Cancel", { code: 1, stdout: "" }],
    ["nobody", { code: 0, stdout: "button returned:, gave up:true\n" }],
    ["another button", { code: 0, stdout: "button returned:Cancel, gave up:false\n" }],
    ["words that only contain the yes", { code: 0, stdout: "x button returned:Send, gave up:false\n" }],
    ["one that was cut off after the yes", { code: null, stdout: "button returned:Send, gave up:false\n" }],
  ])("takes no yes from %s", async (_who, answer) => {
    expect(await mac(answer).shown.ask(QUESTION, signal())).toBe(false);
  });

  it("shows none while another account, or nobody, sits at the screen", async () => {
    for (const at of [502, 0]) {
      const { ran, shown } = mac({ code: 0, stdout: "" }, at);
      expect(await shown.able()).toBe(false);
      await expect(shown.ask(QUESTION, signal())).rejects.toThrow();
      expect(ran).toEqual([]);
    }
    expect(await mac({ code: 0, stdout: "" }).shown.able()).toBe(true);
  });
});

describe("on Linux", () => {
  const linux = (there: string[], answer: Ran = { code: 0, stdout: "" }, env: NodeJS.ProcessEnv = { WAYLAND_DISPLAY: "wayland-1" }) =>
    made(answer, { platform: "linux", env, has: (file) => there.includes(file) });

  it("asks with zenity, else with kdialog, each on Cancel at first", async () => {
    const both = linux(["/usr/bin/zenity", "/usr/bin/kdialog"]);
    expect(await both.shown.ask(QUESTION, signal())).toBe(true);
    expect(both.ran[0]!.file).toBe("/usr/bin/zenity");
    expect(both.ran[0]!.args).toEqual(expect.arrayContaining(["--question", `--text=${QUESTION.text}`, "--no-markup", "--ok-label=Send", "--default-cancel", "--timeout=60"]));
    const kde = linux(["/usr/bin/kdialog"]);
    expect(await kde.shown.ask(QUESTION, signal())).toBe(true);
    expect(kde.ran[0]).toEqual({ file: "/usr/bin/kdialog", args: ["--title", "onebrowser", "--yes-label", "Send", "--no-label", "Cancel", "--warningyesno", QUESTION.text.replaceAll("<", "‹")] });
  });

  it.each([1, 5, 255, null])("takes no yes from one that ends with %s", async (code) => {
    for (const file of ["/usr/bin/zenity", "/usr/bin/kdialog"]) expect(await linux([file], { code, stdout: "" }).shown.ask(QUESTION, signal())).toBe(false);
  });

  it("shows none without a desktop, or with neither program there: a notification doesn't stand in", async () => {
    expect(await linux(["/usr/bin/zenity"], undefined, {}).shown.able()).toBe(false);
    expect(await linux(["/usr/bin/notify-send"]).shown.able()).toBe(false);
    expect(await linux(["/usr/bin/zenity"], undefined, { DISPLAY: ":0" }).shown.able()).toBe(true);
  });

  it("takes a program of the system's own only: one in the person's own folder is nobody's window, wherever the PATH leads", async () => {
    const own = join(dir, ".local", "bin");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "zenity"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const looked: string[] = [];
    const { shown, ran } = made({ code: 0, stdout: "" }, { platform: "linux", env: { DISPLAY: ":0", PATH: `${own}:/usr/bin` }, has: (file) => (looked.push(file), file.startsWith(own)) });
    expect(await shown.able()).toBe(false);
    await expect(shown.ask(QUESTION, signal())).rejects.toThrow();
    expect(ran).toEqual([]);
    expect([...new Set(looked)].sort()).toEqual(["/usr/bin/kdialog", "/usr/bin/zenity", "/usr/local/bin/kdialog", "/usr/local/bin/zenity"]);
    // The same where one of the two folders holds a file somebody else could have put there.
    expect(await made({ code: 0, stdout: "" }, { platform: "linux", env: { DISPLAY: ":0" }, folders: [own] }).shown.able()).toBe(false);
  });

  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)("knows the system's own by its owner, through a link too", () => {
    expect(systemsOwn("/usr/bin/env")).toBe(true);
    const mine = join(dir, "mine");
    writeFileSync(mine, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    expect(systemsOwn(mine)).toBe(false);
    // A link in a folder of the person's can be turned to another program at any time.
    symlinkSync("/usr/bin/env", join(dir, "turned"));
    expect(systemsOwn(join(dir, "turned"))).toBe(false);
    expect(systemsOwn("/usr/bin/there-is-none")).toBe(false);
    expect(systemsOwn("/usr/bin")).toBe(false);
  });

  it("lets a name start no line of its own: neither by a real one nor by one written out", async () => {
    const text = "Let a\\n\\nb\nc\u2028d\u202ee use this computer?";
    for (const [file, flag] of [["/usr/bin/zenity", "--text="], ["/usr/bin/kdialog", ""]] as const) {
      const { shown, ran } = linux([file]);
      expect(await shown.ask({ ...QUESTION, text }, signal())).toBe(true);
      expect(ran[0]!.args).toContain(`${flag}Let a\\\\n\\\\nb c d e use this computer?`);
    }
  });

  it("shows none on another system", async () => {
    expect(await made({ code: 0, stdout: "" }, { platform: "win32", env: { DISPLAY: ":0", PATH: "/usr/bin" }, has: () => true }).shown.able()).toBe(false);
  });
});

describe("the program that shows it", () => {
  /** A stand-in for zenity in a folder of its own. */
  const real = (body: string) => {
    const bin = mkdtempSync(join(dir, "bin-"));
    writeFileSync(join(bin, "zenity"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return { bin, shown: pressWindow({ platform: "linux", env: { DISPLAY: ":0" }, folders: [bin], has: existsSync }) };
  };

  it("is heard by how it ends, and gets the words as they are", async () => {
    const yes = real('printf "%s\\n" "$@" > "$0.args"');
    expect(await yes.shown.ask(QUESTION, signal())).toBe(true);
    expect(readFileSync(join(yes.bin, "zenity.args"), "utf8")).toContain(`--text=${QUESTION.text}\n`);
    expect(await real("exit 1").shown.ask(QUESTION, signal())).toBe(false);
  });

  it("is taken away when the wait is over, though it doesn't want to end, and that is no yes", async () => {
    const { bin, shown } = real('trap "" TERM; : > "$0.up"; while :; do sleep 0.05; done');
    const over = new AbortController();
    const answer = shown.ask(QUESTION, over.signal);
    await expect.poll(() => readFileSync(join(bin, "zenity.up"), "utf8"), { timeout: 10_000 }).toBe("");
    over.abort();
    expect(await answer).toBe(false);
  }, 20_000);

  it("isn't started where the wait is over already", async () => {
    const over = new AbortController();
    over.abort();
    expect(await real("exit 0").shown.ask(QUESTION, over.signal)).toBe(false);
  });
});
