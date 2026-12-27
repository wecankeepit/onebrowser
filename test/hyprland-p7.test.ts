/** Card P7: the daemon's Chrome windows on a Hyprland desktop. A fake compositor throughout; the last block is one on real sockets. */
import { createServer, type Server, type Socket } from "node:net";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { buildScratchConfig } from "../src/config/scratch.ts";
import { checksDrawing, framesDrawn, notDrawing } from "../src/chrome/frames.ts";
import { chromeArgs } from "../src/chrome/flags.ts";
import { eventLines, focusCommand, hyprlandDir, moveCommand, ruleCommand, WindowKeeper, type Workspace } from "../src/chrome/hyprland.ts";

const OURS = 500;
const HIS = 900;

interface Win {
  address: string;
  pid: number;
  workspace: { id: number; name?: string };
}

function desktop(options: { workspace?: Workspace | null; stuck?: boolean; refuses?: boolean } = {}) {
  const windows: Win[] = [];
  const state = { active: null as string | null, workspace: options.workspace === undefined ? 9 : options.workspace };
  const commands: string[] = [];
  const rules: string[] = [];
  const events: string[] = [];
  const answer = (command: string): string => {
    if (command === "j/clients") return JSON.stringify(windows);
    if (command === "j/activewindow") return JSON.stringify(state.active ? { address: state.active } : {});
    if (command.startsWith("eval ")) {
      rules.push(command);
      return options.refuses ? "error: no such field" : "ok";
    }
    commands.push(command);
    const address = /address:(0x[0-9a-f]+)/.exec(command)![1]!;
    if (command.includes("window.move") && !options.stuck) {
      const to = /workspace = (?:(\d+)|"([^"]+)")/.exec(command)!;
      windows.find((w) => w.address === address)!.workspace = to[1] ? { id: Number(to[1]) } : { id: -98, name: to[2]! };
    }
    if (command.includes("hl.dsp.focus")) state.active = address;
    return "ok";
  };
  const keeper = new WindowKeeper({
    workspace: () => state.workspace,
    pids: () => new Set([OURS]),
    dir: () => "d",
    request: async (_dir, command) => answer(command),
    record: (event) => events.push(event.type),
  });
  const open = async (address: string, pid: number, focus = true) => {
    windows.push({ address: `0x${address}`, pid, workspace: { id: 1 } });
    if (focus) state.active = `0x${address}`;
    // The focus is said before the window: the order the keeper must bear.
    if (focus) await keeper.handle("d", "activewindowv2", address);
    await keeper.handle("d", "openwindow", `${address},1,google-chrome,a title, with commas`);
  };
  return { keeper, windows, state, commands, rules, events, open, answer };
}

describe("a window of the daemon's own Chrome", () => {
  it("goes to the workspace without being followed, and the focus goes back to the owner's window", async () => {
    const d = desktop();
    await d.open("aa", HIS);
    await d.open("bb", OURS);
    expect(d.commands).toEqual([moveCommand(9, "0xbb"), focusCommand("0xaa")]);
    expect(moveCommand(9, "0xbb")).toContain("follow = false");
    expect(d.windows.map((w) => w.workspace.id)).toEqual([1, 9]);
    expect(d.state.active).toBe("0xaa");
  });

  it("that did not take the focus is moved and nothing is focused", async () => {
    const d = desktop();
    await d.open("aa", HIS);
    await d.open("bb", OURS, false);
    expect(d.commands).toEqual([moveCommand(9, "0xbb")]);
  });

  it("gives the focus to no window that has closed", async () => {
    const d = desktop();
    await d.open("aa", HIS);
    await d.keeper.handle("d", "closewindow", "aa");
    await d.open("bb", OURS);
    expect(d.commands).toEqual([moveCommand(9, "0xbb")]);
  });

  it("is not moved again once he has put it elsewhere", async () => {
    const d = desktop();
    await d.open("bb", OURS);
    d.windows[0]!.workspace.id = 2;
    await d.keeper.handle("d", "activewindowv2", "bb");
    await d.keeper.handle("d", "movewindowv2", "bb,2,2");
    expect(d.commands).toHaveLength(1);
    expect(d.windows[0]!.workspace.id).toBe(2);
  });
});

describe("the rule that lets a hidden window draw (23 December 2026)", () => {
  it("is given before the first window, once, by the class the daemon's Chromes carry and no other", async () => {
    const d = desktop();
    await d.keeper.prepare();
    await d.keeper.prepare();
    expect(d.rules).toEqual([ruleCommand(9)]);
    for (const part of ['class = "^onebrowser$"', 'workspace = "9 silent"', "no_initial_focus = true", "focus_on_activate = false", "render_unfocused = true"]) expect(ruleCommand(9)).toContain(part);
  });

  it("is given again after Hyprland reads its config again, which drops it", async () => {
    const d = desktop();
    await d.keeper.prepare();
    await d.keeper.handle("d", "configreloaded", "");
    expect(d.rules).toHaveLength(2);
  });

  it("follows a workspace changed in the config, from the next window on", async () => {
    const d = desktop();
    await d.keeper.prepare();
    d.state.workspace = "special:onebrowser";
    await d.open("bb", OURS);
    expect(d.rules).toEqual([ruleCommand(9), ruleCommand("special:onebrowser")]);
    expect(d.commands[0]).toBe(moveCommand("special:onebrowser", "0xbb"));
    expect(d.windows[0]!.workspace.name).toBe("special:onebrowser");
    expect(d.events).toEqual([]);
  });

  it("leaves nothing to move when it placed the window, and still gives back a focus the window took", async () => {
    const d = desktop();
    await d.open("aa", HIS);
    d.windows.push({ address: "0xbb", pid: OURS, workspace: { id: 9 } });
    await d.keeper.handle("d", "openwindow", "bb,9,onebrowser,t");
    expect(d.commands).toEqual([]);
    d.state.active = "0xbb";
    await d.keeper.handle("d", "openwindow", "bb,9,onebrowser,t");
    expect(d.commands).toEqual([focusCommand("0xaa")]);
  });

  it("is not given with no workspace configured, and a refusal is said once", async () => {
    const none = desktop({ workspace: null });
    await none.keeper.prepare();
    expect(none.rules).toEqual([]);
    const d = desktop({ refuses: true });
    await d.keeper.prepare();
    await d.keeper.prepare();
    expect(d.events).toEqual(["chrome.window_rule_refused"]);
  });
});

describe("whether a window draws", () => {
  const IDLE = "http://127.0.0.1:7700/ui/idle?profile=anon";
  const cdp = (value: unknown, urls: string[] = [IDLE]) => {
    const sent: string[] = [];
    const attached: unknown[] = [];
    const send = async (method: string, params?: Record<string, unknown>) => {
      sent.push(method);
      if (method === "Target.attachToTarget") attached.push(params?.["targetId"]);
      if (method === "Target.getTargets") return { targetInfos: urls.map((url, i) => ({ targetId: `t${i}`, type: "page", url })) };
      if (method === "Target.attachToTarget") return { sessionId: "s" };
      if (method === "Runtime.evaluate") {
        if (value instanceof Error) throw value;
        return { result: { value } };
      }
      return {};
    };
    return { sent, attached, client: { send } as unknown as Parameters<typeof framesDrawn>[0] };
  };

  it("is counted on the daemon's own idle page and on no other: with none there, nothing is attached to and it is not known", async () => {
    const both = cdp(60, ["https://accounts.google.com/", IDLE]);
    expect(await framesDrawn(both.client, IDLE)).toBe(60);
    expect(both.attached).toEqual(["t1"]);
    const restored = cdp(60, ["https://accounts.google.com/", "about:blank"]);
    expect(await framesDrawn(restored.client, IDLE)).toBeNull();
    expect(restored.sent).toEqual(["Target.getTargets"]);
  });

  it("is looked at on Linux with a window, never on a Mac, whose sleeping display stops frames too", () => {
    expect(checksDrawing("linux", false)).toBe(true);
    expect(checksDrawing("linux", true)).toBe(false);
    expect(checksDrawing("darwin", false)).toBe(false);
  });

  it("lets go of the page, also when the tab went elsewhere meanwhile", async () => {
    const ok = cdp(60);
    expect(await framesDrawn(ok.client, IDLE)).toBe(60);
    expect(ok.sent.at(-1)).toBe("Target.detachFromTarget");
    const gone = cdp(new Error("context destroyed"));
    expect(await framesDrawn(gone.client, IDLE)).toBeNull();
    expect(gone.sent.at(-1)).toBe("Target.detachFromTarget");
  });

  it("warns after two still looks, and never on one, on a slow start or on not knowing", async () => {
    const said = (looks: (number | null)[]) => notDrawing(async () => looks.shift() ?? null, async () => undefined);
    expect(await said([0, 1])).toMatch(/does not draw.*click will hang/);
    expect(await said([0, 60])).toBeNull();
    expect(await said([0, null])).toBeNull();
    expect(await said([null])).toBeNull();
    expect(await said([60])).toBeNull();
  });
});

describe("what is left alone", () => {
  it("the owner's own windows, whatever their class", async () => {
    const d = desktop();
    await d.open("aa", HIS);
    expect(d.commands).toEqual([]);
  });

  it("every window, when no workspace is configured", async () => {
    const d = desktop({ workspace: null });
    await d.open("bb", OURS);
    expect(d.commands).toEqual([]);
  });

  it("an address that is not one, which never reaches a command", async () => {
    const d = desktop();
    await d.keeper.handle("d", "openwindow", `bb" }) os.execute("x,1,google-chrome,t`);
    expect(d.commands).toEqual([]);
  });
});

describe("a desktop that does not do as asked", () => {
  it("is said once, although it answers ok, and the focus is not touched", async () => {
    const d = desktop({ stuck: true });
    await d.open("aa", HIS);
    await d.open("bb", OURS);
    await d.open("cc", OURS);
    expect(d.events).toEqual(["chrome.window_not_moved"]);
    expect(d.commands.some((c) => c.includes("focus"))).toBe(false);
  });

  it("throws nothing when it does not answer, and the next window is still dealt with", async () => {
    let fail = true;
    const d = desktop();
    const keeper = new WindowKeeper({
      workspace: () => 9,
      pids: () => new Set([OURS]),
      dir: () => null,
      request: async (_dir, command) => {
        if (fail) throw new Error("gone");
        return d.answer(command);
      },
      record: () => undefined,
    });
    d.windows.push({ address: "0xbb", pid: OURS, workspace: { id: 1 } });
    await keeper.handle("d", "openwindow", "bb,1,c,t");
    fail = false;
    await keeper.handle("d", "openwindow", "bb,1,c,t");
    expect(d.commands).toEqual([moveCommand(9, "0xbb")]);
  });
});

describe("the stream and the socket", () => {
  const servers: Server[] = [];
  const open: Socket[] = [];
  afterEach(() => {
    for (const socket of open.splice(0)) socket.destroy();
    for (const server of servers.splice(0)) server.close();
  });

  it("reads lines cut anywhere", () => {
    const seen: string[] = [];
    const feed = eventLines((name, data) => seen.push(`${name}|${data}`));
    feed("openwin");
    feed("dow>>aa,1,c,a>>b\nclosewindow>>a");
    feed("a\n");
    expect(seen).toEqual(["openwindow|aa,1,c,a>>b", "closewindow|aa"]);
  });

  it("is nothing where Hyprland is not running, and the newest folder where a stale one is left", async () => {
    const root = mkdtempSync(join(tmpdir(), "p7-"));
    expect(hyprlandDir(undefined)).toBeNull();
    expect(hyprlandDir(root)).toBeNull();
    const make = async (name: string, at: number) => {
      const dir = join(root, "hypr", name);
      mkdirSync(dir, { recursive: true });
      for (const file of [".socket.sock", ".socket2.sock"]) {
        const server = createServer();
        servers.push(server);
        await new Promise<void>((done) => server.listen(join(dir, file), done));
      }
      utimesSync(dir, at, at);
      return dir;
    };
    await make("old", 1_000);
    const live = await make("new", 2_000);
    const files = join(root, "hypr", "files");
    mkdirSync(files);
    writeFileSync(join(files, ".socket.sock"), "");
    expect(hyprlandDir(root)).toBe(live);
  });

  it("works over real sockets, from the event to the move", async () => {
    const d = desktop();
    const dir = mkdtempSync(join(tmpdir(), "p7-"));
    const requests = createServer((socket) => {
      open.push(socket);
      socket.on("data", (chunk) => socket.end(d.answer(chunk.toString())));
    });
    let say: (line: string) => void = () => undefined;
    const connected = new Promise<void>((resolve) => {
      const stream = createServer((socket) => {
        open.push(socket);
        say = (line) => socket.write(line);
        resolve();
      });
      servers.push(stream);
      stream.listen(join(dir, ".socket2.sock"));
    });
    servers.push(requests);
    await new Promise<void>((done) => requests.listen(join(dir, ".socket.sock"), done));
    const keeper = new WindowKeeper({ workspace: () => 9, pids: () => new Set([OURS]), dir: () => dir, record: () => undefined });
    keeper.start();
    await connected;
    d.windows.push({ address: "0xbb", pid: OURS, workspace: { id: 1 } });
    say("openwindow>>bb,1,google-chrome,t\n");
    await expect.poll(() => d.windows[0]!.workspace.id, { timeout: 3_000 }).toBe(9);
    keeper.stop();
  });
});

describe("the config key", () => {
  it("is absent by default, and a whole number from 1", () => {
    const base = buildScratchConfig({ port: 7711, cdpPort: 7710, headless: false });
    expect(parseConfig(JSON.stringify(base)).chrome_workspace).toBeNull();
    expect(parseConfig(JSON.stringify({ ...base, chrome_workspace: 9 })).chrome_workspace).toBe(9);
    expect(() => parseConfig(JSON.stringify({ ...base, chrome_workspace: 0 }))).toThrow(/chrome_workspace/);
    expect(parseConfig(JSON.stringify({ ...base, chrome_workspace: "special:onebrowser" })).chrome_workspace).toBe("special:onebrowser");
    for (const bad of ['special:a" })', "onebrowser", "special:"]) expect(() => parseConfig(JSON.stringify({ ...base, chrome_workspace: bad }))).toThrow(/chrome_workspace/);
  });

  it("the class is on a headed Chrome only when asked, and never on a headless one", () => {
    const options = { userDataDir: "/d", cdpPort: 9301 };
    expect(chromeArgs(options).join(" ")).not.toContain("--class");
    expect(chromeArgs({ ...options, windowClass: "onebrowser" })).toContain("--class=onebrowser");
    expect(chromeArgs({ ...options, windowClass: "onebrowser", headless: true }).join(" ")).not.toContain("--class");
  });
});
